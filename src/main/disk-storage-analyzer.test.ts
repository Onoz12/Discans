import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  classifyStoragePath,
  isExcludedSystemDirectory,
  isSkippableTraversalError,
  listDiskStorageLocations,
  scanDiskStorage
} from './disk-storage-analyzer.ts'
import {
  normalizeCategoryPath,
  shouldListCategoryStorageNode
} from '../shared/disk-storage-analyzer.ts'
import { classifyInstalledSoftware } from './uninstaller-registry.ts'

test('permission and disappearing-entry errors are skipped during traversal', () => {
  for (const code of ['EPERM', 'EACCES', 'ENOENT', 'ENOTDIR', 'EBUSY', 'EINVAL']) {
    assert.equal(isSkippableTraversalError({ code }), true, `${code} should be skipped`)
  }
  for (const code of ['EIO', 'EMFILE', 'UNKNOWN']) {
    assert.equal(isSkippableTraversalError({ code }), false, `${code} should be surfaced`)
  }
})

test('system cache and protected directories are excluded only at system locations', () => {
  assert.equal(isExcludedSystemDirectory('C:\\', 'System Volume Information'), true)
  assert.equal(isExcludedSystemDirectory('C:\\', '$Recycle.Bin'), true)
  assert.equal(isExcludedSystemDirectory('C:\\', 'Config.Msi'), true)
  assert.equal(isExcludedSystemDirectory('C:\\Windows', 'WinSxS'), true)
  assert.equal(isExcludedSystemDirectory('C:\\Games', '$Recycle.Bin'), false)
  assert.equal(isExcludedSystemDirectory('C:\\Windows', 'System32'), false)
})

test('scanDiskStorage scans beyond the former 25,000-entry limit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-large-scan-'))
  const entryCount = 25_010
  try {
    for (let index = 0; index < entryCount; index += 1) {
      await writeFile(path.join(root, `entry-${index}.bin`), Buffer.alloc(index % 17))
    }

    const result = await scanDiskStorage(root)

    assert.equal(result.fileCount, entryCount)
    const expectedBytes = Array.from({ length: entryCount }, (_, index) => index % 17).reduce(
      (sum, size) => sum + size,
      0
    )
    assert.equal(result.totalBytes, expectedBytes)
    assert.equal(result.truncated, false)
    assert.equal(result.children[0].sizeBytes, 16)
    assert.ok(
      result.children.every(
        (node, index, nodes) => index === 0 || nodes[index - 1].sizeBytes >= node.sizeBytes
      )
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanDiskStorage skips directory junction cycles', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-junction-scan-'))
  try {
    await writeFile(path.join(root, 'readme.txt'), 'ok')
    await symlink(root, path.join(root, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir')

    const result = await scanDiskStorage(root)

    assert.equal(result.fileCount, 1)
    assert.equal(result.totalBytes, 2)
    assert.equal(result.skippedCount, 1)
    assert.equal(result.skippedItems.length, 1)
    assert.match(result.skippedItems[0].path, /cycle$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanDiskStorage traverses directories beyond the former depth limit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-depth-scan-'))
  try {
    const deepDirectory = path.join(root, ...Array.from({ length: 31 }, () => 'd'))
    await mkdir(deepDirectory, { recursive: true })
    await writeFile(path.join(deepDirectory, 'deep.txt'), 'too deep')

    const result = await scanDiskStorage(root)

    assert.equal(result.fileCount, 1)
    assert.equal(result.truncated, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanDiskStorage applies configured depth, hidden-entry and exclusion options', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-scan-options-'))
  try {
    await mkdir(path.join(root, 'nested', 'deeper'), { recursive: true })
    await mkdir(path.join(root, 'skip-me'), { recursive: true })
    await writeFile(path.join(root, 'visible.txt'), 'visible')
    await writeFile(path.join(root, '.hidden.txt'), 'hidden')
    await writeFile(path.join(root, 'nested', 'deeper', 'deep.txt'), 'depth')
    await writeFile(path.join(root, 'skip-me', 'excluded.txt'), 'excluded')

    const limited = await scanDiskStorage(root, undefined, {
      maxDepth: 1,
      excludedFolders: ['skip-me']
    })
    assert.equal(limited.truncated, true)
    assert.equal(limited.fileCount, 1)
    assert.ok(limited.skippedItems.some((item) => item.path.endsWith('skip-me')))

    const inclusive = await scanDiskStorage(root, undefined, {
      includeHiddenSystem: true,
      excludedFolders: ['skip-me']
    })
    assert.equal(inclusive.fileCount, 3)
    assert.equal(inclusive.children.some((node) => node.name === '.hidden.txt'), true)
    assert.equal(inclusive.children.some((node) => node.name === 'skip-me'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanDiskStorage supports cancel and pause controls', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-scan-controls-'))
  try {
    await writeFile(path.join(root, 'file.txt'), 'content')

    await assert.rejects(
      scanDiskStorage(root, undefined, { isCancelled: () => true }),
      /kullanıcı tarafından durduruldu/
    )

    let resume = false
    let resumeSeen = false
    const resultPromise = scanDiskStorage(root, undefined, {
      waitWhilePaused: async () => {
        if (!resumeSeen) {
          resumeSeen = true
          await new Promise<void>((resolve) => {
            const timer = setInterval(() => {
              if (resume) {
                clearInterval(timer)
                resolve()
              }
            }, 5)
          })
        }
      }
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    resume = true
    const result = await resultPromise
    assert.equal(result.fileCount, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('classifyInstalledSoftware groups registry entries into requested categories', () => {
  assert.equal(classifyInstalledSoftware('Example Game', 'Example Studio', 'D:\\Games\\Example'), 'game')
  assert.equal(classifyInstalledSoftware('Mod Manager', 'Example', 'C:\\Tools\\Mod Manager'), 'mod')
  assert.equal(classifyInstalledSoftware('Microsoft Runtime', 'Microsoft Corporation', ''), 'microsoft')
  assert.equal(classifyInstalledSoftware('Riot Client', 'Riot Games', 'C:\\Riot Games'), 'game')
  assert.equal(classifyInstalledSoftware('Desktop Editor', 'Example Inc.', 'C:\\Apps\\Editor'), 'desktop-application')
})

test('listDiskStorageLocations returns usable disk locations with capacity data', async () => {
  const locations = await listDiskStorageLocations()

  assert.ok(locations.length > 0)
  for (const location of locations) {
    assert.ok(location.path)
    assert.ok(location.label)
    assert.ok(location.totalBytes === null || location.totalBytes > 0)
    assert.ok(location.freeBytes === null || location.freeBytes >= 0)
  }
})

test('scanDiskStorage aggregates nested sizes and sorts children largest first', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-storage-scan-'))
  try {
    await mkdir(path.join(root, 'small'))
    await mkdir(path.join(root, 'large', 'nested'), { recursive: true })
    await writeFile(path.join(root, 'small', 'small.dat'), Buffer.alloc(3))
    await writeFile(path.join(root, 'large', 'large.dat'), Buffer.alloc(8))
    await writeFile(path.join(root, 'large', 'nested', 'nested.dat'), Buffer.alloc(5))
    await writeFile(path.join(root, 'root.dat'), Buffer.alloc(2))

    const result = await scanDiskStorage(root)

    assert.equal(result.rootPath, await realpath(root))
    assert.equal(result.totalBytes, 18)
    assert.ok(result.allocatedTotalBytes >= 0)
    assert.ok(result.allocatedTotalBytes <= result.totalBytes)
    assert.equal(result.fileCount, 4)
    assert.equal(result.folderCount, 3)
    assert.equal(result.categoryBytes.other, 18)
    assert.equal(result.truncated, false)
    assert.deepEqual(
      result.children.map((child) => [child.name, child.sizeBytes]),
      [
        ['large', 13],
        ['small', 3],
        ['root.dat', 2]
      ]
    )
    assert.deepEqual(
      result.children[0].children.map((child) => [child.name, child.sizeBytes]),
      [
        ['large.dat', 8],
        ['nested', 5]
      ]
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanDiskStorage reports live file, byte, and path progress', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-progress-scan-'))
  try {
    await mkdir(path.join(root, 'nested'))
    await writeFile(path.join(root, 'root.txt'), Buffer.alloc(5))
    await writeFile(path.join(root, 'nested', 'nested.txt'), Buffer.alloc(7))
    const progress: Array<{
      scannedEntries: number
      scannedFiles: number
      scannedBytes: number
      currentPath: string
    }> = []

    const result = await scanDiskStorage(root, (nextProgress) => progress.push(nextProgress))

    assert.ok(progress.length >= 1)
    assert.equal(progress[0].currentPath, await realpath(root))
    assert.ok(progress.some((item) => item.scannedFiles > 0 && item.scannedBytes > 0))
    assert.equal(result.fileCount, 2)
    assert.equal(result.totalBytes, 12)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('classifyStoragePath recognizes games, apps, Microsoft files, mods, documents, and media', () => {
  assert.equal(
    classifyStoragePath('D:\\SteamLibrary\\steamapps\\common\\Example\\game.exe'),
    'game'
  )
  assert.equal(classifyStoragePath('C:\\Program Files\\Example\\uninstall.exe'), 'application')
  assert.equal(classifyStoragePath('C:\\Windows\\System32\\kernel.dll'), 'microsoft')
  assert.equal(classifyStoragePath('C:\\Riot Games\\League of Legends\\Game.exe'), 'game')
  assert.equal(classifyStoragePath('D:\\Games\\Example\\Mods\\Turkish Patch\\yama.txt'), 'mod-tool')
  assert.equal(classifyStoragePath('C:\\Users\\User\\Documents\\report.pdf'), 'document')
  assert.equal(classifyStoragePath('C:\\Users\\User\\Pictures\\photo.jpg'), 'media')
})

test('category storage filters hide game infrastructure and show meaningful install folders', () => {
  const installedGamePaths = new Set([
    normalizeCategoryPath('D:\\SteamLibrary\\steamapps\\common\\Counter-Strike 2')
  ])
  const noModPaths = new Set<string>()
  const directory = (name: string, parent: string): Parameters<typeof shouldListCategoryStorageNode>[1] => ({
    name,
    path: `${parent}\\${name}`,
    type: 'directory',
    sizeBytes: 10,
    allocatedSizeBytes: 10,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 1,
    folderCount: 0,
    category: 'game',
    children: []
  })

  for (const name of [
    'Program Files (x86)',
    'Steam',
    'steamapps',
    'common',
    'game',
    'csgo',
    'Riot Games'
  ]) {
    assert.equal(
      shouldListCategoryStorageNode(
        'game',
        directory(name, 'D:\\SteamLibrary'),
        installedGamePaths,
        noModPaths
      ),
      false,
      `${name} is infrastructure, not a game name`
    )
  }
  assert.equal(
    shouldListCategoryStorageNode(
      'game',
      directory('Counter-Strike 2', 'D:\\SteamLibrary\\steamapps\\common'),
      installedGamePaths,
      noModPaths
    ),
    true
  )
  assert.equal(
    shouldListCategoryStorageNode(
      'game',
      directory('League of Legends', 'C:\\Riot Games'),
      installedGamePaths,
      noModPaths
    ),
    true
  )
  for (const name of ['pakchunk0-Windows.pak', 'level.wad']) {
    assert.equal(
      shouldListCategoryStorageNode(
        'game',
        {
          ...directory(name, 'D:\\SteamLibrary\\steamapps\\common\\Counter-Strike 2'),
          type: 'file'
        },
        installedGamePaths,
        noModPaths
      ),
      false,
      `${name} is raw game data, not a meaningful game entry`
    )
  }
})

test('category storage filters keep curated mod folders and limit app noise', () => {
  const largeFile: Parameters<typeof shouldListCategoryStorageNode>[1] = {
    name: 'runtime.dll',
    path: 'C:\\Program Files\\Example\\runtime.dll',
    type: 'file',
    sizeBytes: 150 * 1024 * 1024,
    allocatedSizeBytes: 150 * 1024 * 1024,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 1,
    folderCount: 0,
    category: 'application',
    children: []
  }
  const modFolder: Parameters<typeof shouldListCategoryStorageNode>[1] = {
    ...largeFile,
    name: 'Mods',
    path: 'D:\\Games\\Example\\Mods',
    type: 'directory',
    category: 'mod-tool',
    children: []
  }
  const curatedModPaths = new Set([normalizeCategoryPath(modFolder.path)])
  const noGamePaths = new Set<string>()

  assert.equal(
    shouldListCategoryStorageNode('mod-tool', modFolder, noGamePaths, curatedModPaths),
    true
  )
  assert.equal(
    shouldListCategoryStorageNode(
      'mod-tool',
      { ...modFolder, name: 'Random', path: 'D:\\Games\\Example\\Random' },
      noGamePaths,
      curatedModPaths
    ),
    false
  )
  assert.equal(
    shouldListCategoryStorageNode('application', { ...largeFile, sizeBytes: 5 }, noGamePaths, curatedModPaths),
    false
  )
  assert.equal(
    shouldListCategoryStorageNode('application', largeFile, noGamePaths, curatedModPaths),
    true
  )
})

test('scanDiskStorage aggregates category byte totals for breakdown bar', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-category-scan-'))
  try {
    await mkdir(path.join(root, 'SteamLibrary', 'steamapps', 'common', 'Game'), {
      recursive: true
    })
    await mkdir(path.join(root, 'Program Files', 'Example App'), { recursive: true })
    await mkdir(path.join(root, 'Documents'))
    await mkdir(path.join(root, 'Pictures'))
    await writeFile(
      path.join(root, 'SteamLibrary', 'steamapps', 'common', 'Game', 'game.exe'),
      Buffer.alloc(7)
    )
    await writeFile(path.join(root, 'Program Files', 'Example App', 'setup.exe'), Buffer.alloc(5))
    await writeFile(path.join(root, 'Documents', 'notes.pdf'), Buffer.alloc(3))
    await writeFile(path.join(root, 'Pictures', 'cover.jpg'), Buffer.alloc(2))
    await writeFile(path.join(root, 'unknown.bin'), Buffer.alloc(1))

    const result = await scanDiskStorage(root)

    assert.deepEqual(result.categoryBytes, {
      game: 7,
      application: 5,
      microsoft: 0,
      modTool: 0,
      document: 3,
      media: 2,
      other: 1
    })
    assert.equal(result.totalBytes, 18)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
