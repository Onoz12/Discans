import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMigrationSuggestions,
  pickBestTargetDrive
} from '../shared/migration-suggestions.ts'
import type { DiskStorageResult } from '../shared/disk-storage-analyzer.ts'
import type { InstalledApplication } from '../shared/uninstaller.ts'
import type { MigrationDrive } from '../shared/migrator.ts'

const MB = 1024 ** 2

function makeApp(overrides: Partial<InstalledApplication>): InstalledApplication {
  return {
    id: 'app-1',
    name: 'Example App',
    publisher: 'Example',
    version: '1.0',
    installLocation: 'C:\\Games\\Example',
    uninstallCommand: '',
    sizeBytes: null,
    source: 'steam',
    kind: 'game',
    category: 'game',
    installationState: 'installed',
    ...overrides
  }
}

function makeResult(overrides: Partial<DiskStorageResult>): DiskStorageResult {
  return {
    rootPath: 'C:\\',
    totalBytes: 0,
    allocatedTotalBytes: 0,
    fileCount: 0,
    folderCount: 0,
    skippedCount: 0,
    skippedItems: [],
    truncated: false,
    categoryBytes: {
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      developer: 0,
      document: 0,
      media: 0,
      other: 0
    },
    driveTotalBytes: null,
    driveFreeBytes: null,
    children: [],
    ...overrides
  }
}

test('pickBestTargetDrive chooses the alternate drive with the most free space', () => {
  const drives: MigrationDrive[] = [
    { path: 'C:\\', label: 'C:', totalBytes: 500, freeBytes: 400 },
    { path: 'D:\\', label: 'D:', totalBytes: 1000, freeBytes: 200 },
    { path: 'E:\\', label: 'E:', totalBytes: 1000, freeBytes: 700 },
    { path: 'F:\\', label: 'F:', totalBytes: 1000, freeBytes: null }
  ]

  assert.equal(pickBestTargetDrive('C:\\Games\\Game', drives)?.path, 'E:\\')
  assert.equal(pickBestTargetDrive('e:/Models/Ollama', drives)?.path, 'C:\\')
  assert.equal(pickBestTargetDrive('C:\\Games\\Game', [drives[0]]), null)
})

test('buildMigrationSuggestions ranks heavy games and movable dev folders while filtering caches and roots', () => {
  const drives: MigrationDrive[] = [
    { path: 'C:\\', label: 'C:', totalBytes: 500 * MB, freeBytes: 100 * MB },
    { path: 'D:\\', label: 'D:', totalBytes: 2000 * MB, freeBytes: 1500 * MB }
  ]
  const apps: InstalledApplication[] = [
    makeApp({ id: 'game-big', name: 'Big Game', installLocation: 'C:\\Games\\BigGame' }),
    makeApp({ id: 'root-app', name: 'Root App', installLocation: 'C:\\' }),
    makeApp({ id: 'tiny-app', name: 'Tiny App', installLocation: 'C:\\Games\\Tiny' })
  ]
  const scanResult = makeResult({
    applicationSizes: {
      'game-big': 400 * MB,
      'root-app': 900 * MB,
      'tiny-app': 50 * MB
    },
    developerItems: [
      {
        id: 'dev:sdk',
        name: 'Sdk',
        path: 'C:\\Users\\Dev\\AppData\\Local\\Android\\Sdk',
        sizeBytes: 600 * MB,
        kind: 'android-mobile',
        safety: 'review-data',
        toolName: 'Android SDK',
        reasonKey: 'r'
      },
      {
        id: 'dev:ollama',
        name: 'models',
        path: 'C:\\Users\\Dev\\.ollama\\models',
        sizeBytes: 500 * MB,
        kind: 'ai-model-cache',
        safety: 'review-data',
        toolName: 'Ollama Models',
        reasonKey: 'r'
      },
      {
        id: 'dev:node',
        name: 'node_modules',
        path: 'C:\\Projects\\app\\node_modules',
        sizeBytes: 700 * MB,
        kind: 'build-cache',
        safety: 'safe-cache',
        toolName: 'Node.js Modules',
        reasonKey: 'r'
      },
      {
        id: 'dev:dup-game',
        name: 'BigGame',
        path: 'c:/games/biggame/',
        sizeBytes: 350 * MB,
        kind: 'ide-editor',
        safety: 'review-data',
        toolName: 'Dup',
        reasonKey: 'r'
      }
    ]
  })

  const suggestions = buildMigrationSuggestions({
    scanResult,
    applications: apps,
    availableDrives: drives,
    minBytes: 100 * MB,
    limit: 5
  })

  assert.deepEqual(
    suggestions.map((item) => item.name),
    ['Sdk', 'models', 'Big Game']
  )
  assert.equal(
    buildMigrationSuggestions({
      scanResult,
      applications: apps,
      availableDrives: [drives[0]]
    }).length,
    0
  )
})
