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
  readDriveSpace,
  scanDiskStorage
} from './disk-storage-analyzer.ts'
import {
  classifyStorageFile,
  classifyStorageInventory,
  filterLargeFiles,
  removeDiskStoragePathLocally,
  removeDiskStoragePathsLocally,
  summarizeDiskStorageFiles,
  type DiskStorageResult,
  type DiskStorageNode
} from '../shared/disk-storage-analyzer.ts'
import type { InstalledApplication } from '../shared/uninstaller.ts'
import { classifyInstalledSoftware } from './uninstaller-registry.ts'
import { classifyStorageInWorker } from './storage-classification.ts'
import { getMainLocale, setMainLocale } from './i18n.ts'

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
  assert.equal(isExcludedSystemDirectory('C:\\', '.discans-quarantine'), true)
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
  const previousLocale = getMainLocale()
  try {
    await writeFile(path.join(root, 'file.txt'), 'content')

    setMainLocale('en')
    await assert.rejects(
      scanDiskStorage(root, undefined, { isCancelled: () => true }),
      /stopped by the user/
    )
    setMainLocale('tr')
    await assert.rejects(
      scanDiskStorage(root, undefined, { isCancelled: () => true }),
      /kullanıcı tarafından durduruldu/
    )
    setMainLocale(previousLocale)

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
    setMainLocale(previousLocale)
    await rm(root, { recursive: true, force: true })
  }
})

test('classifyInstalledSoftware groups registry entries into requested categories', () => {
  assert.equal(classifyInstalledSoftware('Example Game', 'Example Studio', 'D:\\Games\\Example'), 'game')
  assert.equal(classifyInstalledSoftware('Blitz', 'Example', 'C:\\Tools\\Blitz'), 'mod')
  assert.equal(classifyInstalledSoftware('Microsoft Runtime', 'Microsoft Corporation', ''), 'microsoft')
  assert.equal(classifyInstalledSoftware('Riot Client', 'Riot Games', 'C:\\Riot Games'), 'game')
  assert.equal(classifyInstalledSoftware('Desktop Editor', 'Example Inc.', 'C:\\Apps\\Editor'), 'desktop-application')
  assert.equal(classifyInstalledSoftware('Discord', 'Discord Inc.', 'C:\\Program Files\\Discord'), 'desktop-application')
  assert.equal(classifyInstalledSoftware('Intel Graphics Driver', 'Intel Corporation', 'C:\\Program Files\\Intel Corporation'), 'desktop-application')
  assert.equal(classifyInstalledSoftware('T3 Code', 'T3', 'C:\\Users\\User\\AppData\\Local\\Programs\\t3code'), 'developer')
  assert.equal(classifyInstalledSoftware('Duskbot', 'Dusk', 'C:\\Users\\User\\AppData\\Local\\duskbot'), 'developer')
  assert.equal(classifyInstalledSoftware('Grokbot', 'xAI', 'C:\\Users\\User\\AppData\\Local\\grokbot'), 'developer')
  assert.equal(classifyInstalledSoftware('Grok Build', 'xAI', 'C:\\Users\\User\\.grok'), 'developer')
  assert.equal(classifyInstalledSoftware('Claude Code', 'Anthropic', 'C:\\Users\\User\\.claude'), 'developer')
  assert.equal(classifyInstalledSoftware('Cursor', 'Anysphere', 'C:\\Users\\User\\AppData\\Local\\Programs\\Cursor'), 'developer')
  assert.equal(classifyInstalledSoftware('Windsurf', 'Codeium', 'C:\\Users\\User\\AppData\\Local\\Programs\\Windsurf'), 'developer')
  assert.equal(classifyInstalledSoftware('Android Studio', 'Google LLC', 'C:\\Program Files\\Android\\Android Studio'), 'developer')
  assert.equal(classifyInstalledSoftware('Microsoft Visual Studio Code', 'Microsoft Corporation', 'C:\\Users\\User\\AppData\\Local\\Programs\\Microsoft VS Code'), 'developer')
  assert.equal(classifyInstalledSoftware('Visual Studio Community 2022', 'Microsoft Corporation', 'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community'), 'developer')
  assert.equal(classifyInstalledSoftware('Microsoft Visual C++ 2015-2022 Redistributable', 'Microsoft Corporation', ''), 'microsoft')
  assert.equal(classifyInstalledSoftware('Ollama', 'Ollama Inc.', 'C:\\Users\\User\\AppData\\Local\\Programs\\Ollama'), 'developer')
  assert.equal(classifyInstalledSoftware('PyCharm 2025.1', 'JetBrains s.r.o.', 'C:\\Program Files\\JetBrains\\PyCharm'), 'developer')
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

test('classifyStoragePath does not infer applications from paths or executable extensions', () => {
  assert.equal(
    classifyStoragePath('D:\\SteamLibrary\\steamapps\\common\\Example\\game.exe'),
    'other'
  )
  assert.equal(classifyStoragePath('C:\\Program Files\\Example\\uninstall.exe'), 'other')
  assert.equal(classifyStoragePath('C:\\Windows\\System32\\kernel.dll'), 'other')
  assert.equal(classifyStoragePath('C:\\Riot Games\\League of Legends\\Game.exe'), 'other')
  assert.equal(classifyStoragePath('D:\\Games\\Example\\Mods\\Turkish Patch\\yama.txt'), 'document')
  assert.equal(classifyStoragePath('C:\\Users\\User\\Documents\\report.pdf'), 'document')
  assert.equal(classifyStoragePath('C:\\Users\\User\\Pictures\\photo.jpg'), 'media')
})

function makeInstalledApplication(
  overrides: Partial<InstalledApplication> & Pick<InstalledApplication, 'id' | 'name'>
): InstalledApplication {
  return {
    publisher: '',
    version: '',
    installLocation: '',
    uninstallCommand: '',
    sizeBytes: null,
    kind: 'application',
    category: 'desktop-application',
    source: 'registry',
    installationState: 'installed',
    ...overrides,
    id: overrides.id,
    name: overrides.name
  }
}

function makeFile(
  name: string,
  path: string,
  sizeBytes: number,
  modifiedAt = 1
): DiskStorageNode {
  return {
    name,
    path,
    type: 'file',
    sizeBytes,
    modifiedAt,
    allocatedSizeBytes: sizeBytes,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 1,
    folderCount: 0,
    category: 'other',
    children: []
  }
}

function makeDirectory(name: string, path: string, children: DiskStorageNode[]): DiskStorageNode {
  return {
    name,
    path,
    type: 'directory',
    sizeBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0),
    allocatedSizeBytes: children.reduce((sum, child) => sum + child.allocatedSizeBytes, 0),
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: children.reduce((sum, child) => sum + child.fileCount, 0),
    folderCount: children.length,
    category: 'other',
    children
  }
}

test('inventory classification groups game assets and League AppData under the installed game', () => {
  const league = makeInstalledApplication({
    id: 'league',
    name: 'League of Legends',
    installLocation: 'C:\\Riot Games\\League of Legends',
    kind: 'game',
    category: 'game',
    source: 'riot'
  })
  const gameAssets = makeDirectory('League of Legends', league.installLocation, [
    makeFile('pakchunk1-WindowsClient.ucas', `${league.installLocation}\\pakchunk1-WindowsClient.ucas`, 20),
    makeFile('content.vpk', `${league.installLocation}\\content.vpk`, 10)
  ])
  const leagueAppData = makeDirectory('League of Legends', 'C:\\Users\\User\\AppData\\Local\\League of Legends', [
    makeFile('cache.bin', 'C:\\Users\\User\\AppData\\Local\\League of Legends\\cache.bin', 7)
  ])
  const classification = classifyStorageInventory([gameAssets, leagueAppData], [league])

  assert.equal(classification.applicationSizes.league, 37)
  assert.equal(classification.categoryBytes.game, 37)
  assert.equal(classification.categoriesByPath.get(`${league.installLocation}\\pakchunk1-WindowsClient.ucas`), 'game')
  assert.equal(classification.categoriesByPath.get(`${league.installLocation}\\content.vpk`), 'game')
  assert.equal(classification.unknownFolders.length, 0)
})

test('inventory classification excludes Intel folders and reports large unmatched folders as unknown', () => {
  const intelFolder = makeDirectory('Intel Corporation', 'C:\\Program Files\\Intel Corporation', [
    makeFile('cache.bin', 'C:\\Program Files\\Intel Corporation\\cache.bin', 1024 ** 3 + 1)
  ])
  const classification = classifyStorageInventory([intelFolder], [])

  assert.notEqual(classification.categoriesByPath.get(intelFolder.path), 'game')
  assert.equal(classification.unknownFolders.length, 1)
  assert.equal(classification.unknownFolders[0].name, 'Intel Corporation')
})

test('inventory classification assigns Discord to applications', () => {
  const discord = makeInstalledApplication({
    id: 'discord',
    name: 'Discord',
    installLocation: 'C:\\Users\\User\\AppData\\Local\\Discord',
    category: 'desktop-application'
  })
  const discordPath = `${discord.installLocation}\\app-1.0\\Discord.exe`
  assert.deepEqual(classifyStorageFile(discordPath, 50, [discord]), {
    category: 'application',
    applicationId: 'discord'
  })
})

test('local removal updates tree sizes, counts, and category totals without rescanning', () => {
  const game = makeInstalledApplication({
    id: 'brawlhalla',
    name: 'Brawlhalla',
    installLocation: 'C:\\Games\\Brawlhalla',
    kind: 'game',
    category: 'game',
    source: 'steam'
  })
  const gameFolder = {
    ...makeDirectory(game.name, game.installLocation, [
      makeFile('game.exe', `${game.installLocation}\\game.exe`, 100)
    ]),
    folderCount: 0
  }
  const gamesFolder = {
    ...makeDirectory('Games', 'C:\\Games', [gameFolder]),
    folderCount: 1
  }
  const document = makeFile('notes.txt', 'C:\\Users\\User\\notes.txt', 50)
  const children = [gamesFolder, document]
  const classification = classifyStorageInventory(children, [game])
  const result: DiskStorageResult = {
    rootPath: 'C:\\',
    totalBytes: 150,
    allocatedTotalBytes: 150,
    fileCount: 2,
    folderCount: 2,
    skippedCount: 0,
    skippedItems: [],
    truncated: false,
    categoryBytes: classification.categoryBytes,
    applicationSizes: classification.applicationSizes,
    applicationAllocatedSizes: classification.applicationAllocatedSizes,
    driveTotalBytes: null,
    driveFreeBytes: null,
    children
  }

  const update = removeDiskStoragePathLocally(result, game.installLocation, [game])

  assert.ok(update)
  assert.equal(update.result.children.length, 2)
  assert.equal(update.result.children[0]?.path, gamesFolder.path)
  assert.equal(update.result.children[0]?.sizeBytes, 0)
  assert.equal(update.result.children[0]?.folderCount, 0)
  assert.equal(update.result.children[0]?.children.length, 0)
  assert.equal(update.result.children[1]?.path, document.path)
  assert.equal(update.result.totalBytes, 50)
  assert.equal(update.result.allocatedTotalBytes, 50)
  assert.equal(update.result.fileCount, 1)
  assert.equal(update.result.folderCount, 1)
  assert.equal(update.result.categoryBytes.game, 0)
  assert.equal(update.result.categoryBytes.document, 50)
  assert.equal(update.result.applicationSizes?.brawlhalla, undefined)
  assert.equal(update.removedNode.path, game.installLocation)
  assert.equal(removeDiskStoragePathLocally(update.result, game.installLocation, [game]), null)
})

test('batch local removal deduplicates nested paths and updates file summaries', () => {
  const nestedFile = makeFile('nested.tmp', 'C:\\Cache\\Sub\\nested.tmp', 40)
  const subFolder = { ...makeDirectory('Sub', 'C:\\Cache\\Sub', [nestedFile]), folderCount: 0 }
  const siblingFile = makeFile('keep.pdf', 'C:\\Cache\\keep.pdf', 60)
  const cacheFolder = { ...makeDirectory('Cache', 'C:\\Cache', [subFolder, siblingFile]), folderCount: 1 }
  const children = [cacheFolder]
  const classification = classifyStorageInventory(children, [])
  const result: DiskStorageResult = {
    rootPath: 'C:\\',
    totalBytes: 100,
    allocatedTotalBytes: 100,
    fileCount: 2,
    folderCount: 2,
    skippedCount: 0,
    skippedItems: [],
    truncated: false,
    categoryBytes: classification.categoryBytes,
    driveTotalBytes: null,
    driveFreeBytes: null,
    children
  }

  const update = removeDiskStoragePathsLocally(
    result,
    ['C:\\Cache\\Sub', 'C:\\Cache\\Sub\\nested.tmp', 'C:\\Missing\\item.tmp'],
    []
  )
  assert.equal(update.removedNodes.length, 1)
  assert.equal(update.missedPaths.length, 1)
  assert.equal(update.result.totalBytes, 60)
  assert.equal(update.result.fileCount, 1)
  assert.equal(update.result.folderCount, 1)

  const summaries = summarizeDiskStorageFiles(update.result.children)
  assert.equal(summaries.document.count, 1)
  assert.equal(summaries.document.topFiles[0]?.name, 'keep.pdf')
  assert.equal(summaries.other.count, 0)
})

test('readDriveSpace returns finite OS drive capacity metrics', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-drive-space-'))
  try {
    const space = await readDriveSpace(root)
    assert.ok(space.driveTotalBytes !== null && space.driveTotalBytes > 0)
    assert.ok(space.driveFreeBytes !== null && space.driveFreeBytes >= 0)
    assert.ok(space.driveFreeBytes <= space.driveTotalBytes)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('large-file filter applies the threshold, allowed extensions, and protected-path exclusions', () => {
  const threshold = 500 * 1024 ** 2
  const installedApp = makeInstalledApplication({
    id: 'sample',
    name: 'Sample Game',
    installLocation: 'C:\\Games\\Sample Game',
    kind: 'game',
    category: 'game'
  })
  const files = [
    makeFile('exactly-500.mp4', 'C:\\Users\\User\\Videos\\exactly-500.mp4', threshold),
    makeFile('below.zip', 'C:\\Users\\User\\Downloads\\below.zip', threshold - 1),
    makeFile('backup.rar', 'C:\\Users\\User\\Downloads\\backup.rar', threshold + 10),
    makeFile('OllamaSetup.exe', 'C:\\Users\\User\\Downloads\\OllamaSetup.exe', threshold + 20),
    makeFile('disk.img', 'C:\\Users\\User\\Downloads\\disk.img', threshold + 30),
    makeFile('sample.vhdx', 'C:\\Games\\Sample Game\\sample.vhdx', threshold + 40),
    makeFile('sample.mp4', 'C:\\Users\\User\\AppData\\Local\\Sample Game\\sample.mp4', threshold + 50),
    makeFile('package.ucas', 'C:\\Users\\User\\Downloads\\package.ucas', threshold + 60),
    makeFile('patch.wad', 'C:\\Users\\User\\Downloads\\patch.wad', threshold + 70),
    makeFile('container.vpk', 'C:\\Users\\User\\Downloads\\container.vpk', threshold + 75),
    makeFile('ordinary.exe', 'C:\\Temp\\ordinary.exe', threshold + 80),
    makeFile('setup.msi', 'C:\\Temp\\setup.msi', threshold + 90),
    makeFile('installer.exe', 'C:\\Temp\\installer.exe', threshold + 100),
    makeFile('system.iso', 'C:\\Windows\\Temp\\system.iso', threshold + 110),
    makeFile('program.mkv', 'C:\\Program Files\\Example\\program.mkv', threshold + 120),
    makeFile('data.tar', 'C:\\ProgramData\\Example\\data.tar', threshold + 130),
    makeFile('dependency.zip', 'C:\\Users\\User\\node_modules\\dependency.zip', threshold + 140),
    makeFile('quarantined.iso', 'C:\\Users\\User\\AppData\\Local\\Discans\\Quarantine\\quarantined.iso', threshold + 150),
    makeFile('private.zip', 'C:\\Users\\User\\.discans-quarantine\\private.zip', threshold + 160)
  ]

  const filtered = filterLargeFiles(
    files,
    threshold,
    [installedApp],
    ['C:\\Windows', 'C:\\Program Files', 'C:\\ProgramData']
  )

  assert.deepEqual(filtered.map((file) => file.name), [
    'installer.exe',
    'setup.msi',
    'disk.img',
    'OllamaSetup.exe',
    'backup.rar',
    'exactly-500.mp4'
  ])
  assert.equal(filtered[0].folderPath, 'C:\\Temp')
  assert.equal(filtered[0].modifiedAt, 1)
})

test('large-file filter accepts only supported formats and sorts/caps at 100 results', () => {
  const extensions = [
    '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm',
    '.rar', '.zip', '.7z', '.tar', '.gz',
    '.iso', '.img', '.vhd', '.vhdx',
    '.bak', '.dmp', '.vmdk'
  ]
  const files = extensions.map((extension, index) =>
    makeFile(
      `allowed-${index}${extension}`,
      `C:\\Users\\User\\Downloads\\allowed-${index}${extension}`,
      500 * 1024 ** 2
    )
  )
  for (let index = 0; index < 105; index += 1) {
    files.push(
      makeFile(
        `large-${index}.zip`,
        `C:\\Users\\User\\Downloads\\large-${index}.zip`,
        500 * 1024 ** 2 + index
      )
    )
  }

  const filtered = filterLargeFiles(files, 500 * 1024 ** 2, [])

  assert.equal(filtered.length, 100)
  assert.equal(filtered[0].name, 'large-104.zip')
  assert.ok(filtered.every((file, index) => index === 0 || filtered[index - 1].sizeBytes >= file.sizeBytes))
})

test('worker classification matches synchronous large-file and inventory results', async () => {
  const game = makeInstalledApplication({
    id: 'game',
    name: 'Example Game',
    installLocation: 'C:\\Games\\Example Game',
    kind: 'game',
    category: 'game',
    source: 'steam'
  })
  const gameFolder = makeDirectory('Example Game', game.installLocation, [
    makeFile('content.vpk', `${game.installLocation}\\content.vpk`, 12),
    makeFile('payload.bin', `${game.installLocation}\\payload.bin`, 8)
  ])
  const downloads = makeDirectory('Downloads', 'C:\\Users\\User\\Downloads', [
    makeFile('archive.zip', 'C:\\Users\\User\\Downloads\\archive.zip', 20),
    makeFile('installer.exe', 'C:\\Users\\User\\Downloads\\installer.exe', 4)
  ])
  const tiedFiles = makeDirectory('Tied files', 'C:\\Users\\User\\Tied files', [
    makeFile('duplicate.zip', 'C:\\Users\\User\\Tied files\\first\\duplicate.zip', 20),
    makeFile('duplicate.zip', 'C:\\Users\\User\\Tied files\\second\\duplicate.zip', 20)
  ])
  const roots = [gameFolder, downloads, tiedFiles]
  const threshold = 10
  const files: DiskStorageNode[] = []
  const pending = [...roots]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) continue
    if (node.type === 'file') files.push(node)
    else pending.push(...node.children)
  }
  const expectedLargeFiles = filterLargeFiles(
    files,
    threshold,
    [game]
  )
  const expectedClassification = classifyStorageInventory(
    roots,
    [game],
    new Set(expectedLargeFiles.map((file) => file.path))
  )

  const actual = await classifyStorageInWorker(roots, 'C:\\', [game], threshold, [])

  assert.deepEqual(actual, {
    largeFiles: expectedLargeFiles,
    classification: expectedClassification
  })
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
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      developer: 0,
      document: 3,
      media: 2,
      other: 13
    })
    assert.equal(result.totalBytes, 18)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
