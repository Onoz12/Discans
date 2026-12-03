import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  MigrationCancelledError,
  migrateDirectory,
  validateMigrationPaths
} from './migrator-service.ts'

async function createMigrationFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-migration-test-'))
  const sourcePath = path.join(root, 'source', 'Example Game')
  const targetDirectory = path.join(root, 'target')
  const files = [
    { relativePath: 'game.exe', content: 'game binary contents' },
    { relativePath: path.join('data', 'config.ini'), content: '[game]\nquality=high\n' },
    { relativePath: path.join('data', 'nested', 'save.dat'), content: 'saved game data' }
  ]
  const oldTime = new Date('2024-06-15T12:30:45.000Z')

  await mkdir(path.dirname(sourcePath), { recursive: true })
  await mkdir(targetDirectory)
  await mkdir(sourcePath)
  for (const file of files) {
    const filePath = path.join(sourcePath, file.relativePath)
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(filePath, file.content)
    await utimes(filePath, oldTime, oldTime)
  }
  await utimes(path.join(sourcePath, 'data'), oldTime, oldTime)
  await utimes(path.join(sourcePath, 'data', 'nested'), oldTime, oldTime)

  return { root, sourcePath, targetDirectory, files, oldTime }
}

test('validateMigrationPaths builds a destination with the source folder name', () => {
  const paths = validateMigrationPaths('C:\\Games\\Example Game', 'D:\\Library', 'win32')

  assert.deepEqual(paths, {
    sourcePath: 'C:\\Games\\Example Game',
    targetDirectory: 'D:\\Library',
    targetPath: 'D:\\Library\\Example Game'
  })
})

test('validateMigrationPaths rejects same-drive moves', () => {
  assert.throws(
    () => validateMigrationPaths('C:\\Games\\Example', 'C:\\Library', 'win32'),
    /farklı olmalıdır/
  )
})

test('validateMigrationPaths rejects drive roots and network paths', () => {
  assert.throws(() => validateMigrationPaths('C:\\', 'D:\\Library', 'win32'), /sürücü kökü/)
  assert.throws(
    () => validateMigrationPaths('\\\\server\\share\\Example', 'D:\\Library', 'win32'),
    /yerel sürücü/
  )
})

test('validateMigrationPaths rejects relative source or target paths', () => {
  assert.throws(
    () => validateMigrationPaths('Games\\Example', 'D:\\Library', 'win32'),
    /mutlak/
  )
})

test('validateMigrationPaths rejects non-Windows operation', () => {
  assert.throws(
    () => validateMigrationPaths('/home/user/game', '/mnt/disk', 'linux'),
    /yalnızca Windows/
  )
})

test('migration cancellation has a dedicated cancellation error', () => {
  const error = new MigrationCancelledError()
  assert.equal(error.name, 'MigrationCancelledError')
  assert.match(error.message, /kullanıcı tarafından durduruldu/)
})

test('migrateDirectory copies file contents, hashes, and historical modification times', async (context) => {
  if (process.platform === 'win32') {
    context.skip('Uses same-volume temporary paths; run on Linux to test the injected Windows runtime.')
    return
  }

  const fixture = await createMigrationFixture()
  try {
    const sourceHashes = new Map<string, string>()
    for (const file of fixture.files) {
      const sourceContent = await readFile(path.join(fixture.sourcePath, file.relativePath))
      sourceHashes.set(file.relativePath, createHash('sha256').update(sourceContent).digest('hex'))
    }

    const result = await migrateDirectory(
      { sourcePath: fixture.sourcePath, targetDirectory: fixture.targetDirectory },
      () => {},
      async () => true,
      undefined,
      'win32',
      (targetPath, sourcePath) => symlink(targetPath, sourcePath, 'dir')
    )

    assert.equal(result.status, 'completed')
    for (const file of fixture.files) {
      const targetFile = path.join(result.targetPath, file.relativePath)
      const content = await readFile(targetFile, 'utf8')
      assert.equal(content, file.content)
      assert.equal(
        createHash('sha256').update(content).digest('hex'),
        sourceHashes.get(file.relativePath)
      )
      const info = await lstat(targetFile)
      assert.equal(Math.round(info.mtimeMs / 1000), Math.round(fixture.oldTime.getTime() / 1000))
    }

    const sourceInfo = await lstat(fixture.sourcePath)
    assert.equal(sourceInfo.isSymbolicLink(), true)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('migrateDirectory restores the source when junction creation fails', async (context) => {
  if (process.platform === 'win32') {
    context.skip('Uses same-volume temporary paths; run on Linux to test the injected Windows runtime.')
    return
  }

  const fixture = await createMigrationFixture()
  try {
    await assert.rejects(
      migrateDirectory(
        { sourcePath: fixture.sourcePath, targetDirectory: fixture.targetDirectory },
        () => {},
        async () => true,
        undefined,
        'win32',
        async () => {
          throw new Error('injected junction failure')
        }
      ),
      /Kaynak geri yüklendi/
    )

    const sourceInfo = await lstat(fixture.sourcePath)
    assert.equal(sourceInfo.isDirectory(), true)
    assert.equal(sourceInfo.isSymbolicLink(), false)
    for (const file of fixture.files) {
      assert.equal(
        await readFile(path.join(fixture.sourcePath, file.relativePath), 'utf8'),
        file.content
      )
    }
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})
