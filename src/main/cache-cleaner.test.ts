import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { cleanSafeCaches, scanSafeCaches, type ProtectedPathContext } from './cache-cleaner.ts'
import { restoreQuarantineRecord } from './recycle-bin-service.ts'
import { selectDuplicateRemovals } from '../shared/disk-storage-analyzer.ts'

function testProtectedContext(root: string): ProtectedPathContext {
  return {
    systemRoot: path.join(root, 'Windows'),
    userData: path.join(root, 'DiscansUserData'),
    quarantineRoot: path.join(root, 'Quarantine'),
    userProfile: path.join(root, 'UserProfile'),
    programFiles: [path.join(root, 'Program Files')],
    programData: path.join(root, 'ProgramData')
  }
}

test('scanSafeCaches discovers non-empty safe directories and skips empty, missing, protected, and symlinks', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'discans-safe-cache-scan-')))
  try {
    const validCache = path.join(root, 'DXCache')
    const emptyCache = path.join(root, 'EmptyCache')
    const protectedCache = path.join(root, 'Windows', 'SystemCache')
    const symlinkTarget = path.join(root, 'RealTarget')
    const symlinkCache = path.join(root, 'LinkedCache')
    await mkdir(validCache, { recursive: true })
    await mkdir(emptyCache, { recursive: true })
    await mkdir(protectedCache, { recursive: true })
    await mkdir(symlinkTarget, { recursive: true })
    await writeFile(path.join(validCache, 'shader.bin'), Buffer.alloc(128))
    await writeFile(path.join(protectedCache, 'sys.bin'), Buffer.alloc(64))
    await writeFile(path.join(symlinkTarget, 'link.bin'), Buffer.alloc(64))
    await symlink(symlinkTarget, symlinkCache, 'junction')

    const found = await scanSafeCaches({
      protectedContext: testProtectedContext(root),
      targets: [
        { id: 'valid', name: 'Valid Cache', group: 'gpu-shaders', path: validCache },
        { id: 'empty', name: 'Empty Cache', group: 'gpu-shaders', path: emptyCache },
        { id: 'missing', name: 'Missing Cache', group: 'game-launchers', path: path.join(root, 'Missing') },
        { id: 'protected', name: 'Protected Cache', group: 'apps-windows', path: protectedCache },
        { id: 'linked', name: 'Linked Cache', group: 'apps-windows', path: symlinkCache }
      ]
    })

    assert.equal(found.length, 1)
    assert.equal(found[0]?.id, 'valid')
    assert.equal(found[0]?.sizeBytes, 128)
    assert.equal(found[0]?.fileCount, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cleanSafeCaches quarantines selected cache children and restores cleanly', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'discans-safe-cache-clean-')))
  const previousTestRoot = process.env.DISCANS_TEST_ROOT
  process.env.DISCANS_TEST_ROOT = root
  try {
    const cacheDir = path.join(root, 'DiscordCache')
    const cachedFile = path.join(cacheDir, 'blob.dat')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(cachedFile, 'rebuildable cache bytes')

    let confirmed = false
    const cleanResult = await cleanSafeCaches(['discord-test'], {
      protectedContext: testProtectedContext(root),
      targets: [{ id: 'discord-test', name: 'Discord Test', group: 'apps-windows', path: cacheDir }],
      confirm: async (entries, count) => {
        confirmed = entries.length === 1 && count === 1
        return true
      }
    })

    assert.equal(confirmed, true)
    assert.equal(cleanResult.status, 'completed')
    assert.equal(cleanResult.cleanedCount, 1)
    assert.ok(cleanResult.undoId)

    const restoreResult = await restoreQuarantineRecord(cleanResult.undoId)
    assert.equal(restoreResult.restoredCount, 1)
    assert.equal(await readFile(cachedFile, 'utf8'), 'rebuildable cache bytes')
  } finally {
    if (previousTestRoot === undefined) delete process.env.DISCANS_TEST_ROOT
    else process.env.DISCANS_TEST_ROOT = previousTestRoot
    await rm(root, { recursive: true, force: true })
  }
})

test('selectDuplicateRemovals keeps newest or oldest and always retains at least one copy', () => {
  const groups = [
    {
      id: 'g1',
      sizeBytes: 100,
      files: ['C:\\A\\one.bin', 'C:\\B\\two.bin', 'C:\\C\\three.bin']
    },
    {
      id: 'g2',
      sizeBytes: 50,
      files: ['C:\\Same\\b.bin', 'C:\\Same\\a.bin']
    }
  ]
  const modifiedByPath = new Map<string, number>([
    ['c:\\a\\one.bin', 100],
    ['c:\\b\\two.bin', 300],
    ['c:\\c\\three.bin', 200]
  ])

  const removeWhenKeepingNewest = selectDuplicateRemovals(groups, modifiedByPath, 'keep-newest')
  assert.ok(!removeWhenKeepingNewest.includes('C:\\B\\two.bin'))
  assert.ok(removeWhenKeepingNewest.includes('C:\\A\\one.bin'))
  assert.ok(removeWhenKeepingNewest.includes('C:\\C\\three.bin'))
  assert.equal(
    removeWhenKeepingNewest.filter((file) => groups[1].files.includes(file)).length,
    1
  )

  const removeWhenKeepingOldest = selectDuplicateRemovals(groups, modifiedByPath, 'keep-oldest')
  assert.ok(!removeWhenKeepingOldest.includes('C:\\A\\one.bin'))
  assert.ok(removeWhenKeepingOldest.includes('C:\\B\\two.bin'))
  assert.ok(removeWhenKeepingOldest.includes('C:\\C\\three.bin'))
  assert.equal(
    removeWhenKeepingOldest.filter((file) => groups[1].files.includes(file)).length,
    1
  )
})
