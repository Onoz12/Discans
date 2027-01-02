import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureDiskStorageBaseline,
  computeDiskStorageGrowthDiff,
  findAncestorChain,
  type DiskStorageNode,
  type DiskStorageResult
} from '../shared/disk-storage-analyzer.ts'

const MB = 1024 ** 2

function makeFile(name: string, filePath: string, sizeBytes: number): DiskStorageNode {
  return {
    name,
    path: filePath,
    type: 'file',
    sizeBytes,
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

function makeDir(name: string, dirPath: string, children: DiskStorageNode[]): DiskStorageNode {
  return {
    name,
    path: dirPath,
    type: 'directory',
    sizeBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0),
    allocatedSizeBytes: children.reduce((sum, child) => sum + child.allocatedSizeBytes, 0),
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: children.reduce((sum, child) => sum + child.fileCount, 0),
    folderCount: children.reduce(
      (sum, child) => sum + child.folderCount + (child.type === 'directory' ? 1 : 0),
      0
    ),
    category: 'other',
    children
  }
}

function makeResult(children: DiskStorageNode[]): DiskStorageResult {
  return {
    rootPath: 'C:\\',
    totalBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0),
    allocatedTotalBytes: children.reduce((sum, child) => sum + child.allocatedSizeBytes, 0),
    fileCount: children.reduce((sum, child) => sum + child.fileCount, 0),
    folderCount: children.reduce(
      (sum, child) => sum + child.folderCount + (child.type === 'directory' ? 1 : 0),
      0
    ),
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
    children
  }
}

test('captureDiskStorageBaseline respects maxDepth 4, minEntryBytes, and maxEntries', () => {
  const depth5 = makeDir('D5', 'C:\\D1\\D2\\D3\\D4\\D5', [makeFile('a', 'C:\\D1\\D2\\D3\\D4\\D5\\a', 10 * MB)])
  const depth4 = makeDir('D4', 'C:\\D1\\D2\\D3\\D4', [depth5])
  const depth3 = makeDir('D3', 'C:\\D1\\D2\\D3', [depth4])
  const depth2 = makeDir('D2', 'C:\\D1\\D2', [depth3])
  const depth1 = makeDir('D1', 'C:\\D1', [depth2])
  const tiny = makeDir('Tiny', 'C:\\Tiny', [makeFile('t', 'C:\\Tiny\\t', 100)])

  const baseline = captureDiskStorageBaseline(makeResult([depth1, tiny]), 1000, 3, MB)
  assert.equal(baseline.entries.length, 3)
  assert.ok(!baseline.entries.some((entry) => entry.name === 'D5'))
  assert.ok(!baseline.entries.some((entry) => entry.name === 'Tiny'))
})

test('computeDiskStorageGrowthDiff tracks grew, shrank, new, removed, shrink-below-min, and ancestor pruning', () => {
  const prevSdk = makeDir('Sdk', 'C:\\Users\\AppData\\Local\\Sdk', [
    makeFile('s', 'C:\\Users\\AppData\\Local\\Sdk\\s', 10 * MB)
  ])
  const prevLocal = makeDir('Local', 'C:\\Users\\AppData\\Local', [prevSdk])
  const prevAppData = makeDir('AppData', 'C:\\Users\\AppData', [prevLocal])
  const prevUsers = makeDir('Users', 'C:\\Users', [prevAppData])
  const prevShrunkSmall = makeDir('ShrinkSmall', 'C:\\ShrinkSmall', [
    makeFile('s', 'C:\\ShrinkSmall\\s', 20 * MB)
  ])
  const prevRemoved = makeDir('Gone', 'C:\\Gone', [makeFile('g', 'C:\\Gone\\g', 15 * MB)])
  const prevSplit = makeDir('Split', 'C:\\Split', [
    makeDir('A', 'C:\\Split\\A', [makeFile('a', 'C:\\Split\\A\\a', 10 * MB)]),
    makeDir('B', 'C:\\Split\\B', [makeFile('b', 'C:\\Split\\B\\b', 10 * MB)])
  ])
  const baseline = captureDiskStorageBaseline(
    makeResult([prevUsers, prevShrunkSmall, prevRemoved, prevSplit]),
    1000
  )

  const currSdk = makeDir('Sdk', 'C:\\Users\\AppData\\Local\\Sdk', [
    makeFile('s', 'C:\\Users\\AppData\\Local\\Sdk\\s', 60 * MB)
  ])
  const currLocal = makeDir('Local', 'C:\\Users\\AppData\\Local', [currSdk])
  const currAppData = makeDir('AppData', 'C:\\Users\\AppData', [currLocal])
  const currUsers = makeDir('Users', 'C:\\Users', [currAppData])
  const currShrunkSmall = makeDir('ShrinkSmall', 'C:\\ShrinkSmall', [
    makeFile('s', 'C:\\ShrinkSmall\\s', 200 * 1024) // below 1 MB baseline floor, still exists
  ])
  const currNew = makeDir('NewFolder', 'C:\\NewFolder', [
    makeFile('n', 'C:\\NewFolder\\n', 30 * MB)
  ])
  const currSplit = makeDir('Split', 'C:\\Split', [
    makeDir('A', 'C:\\Split\\A', [makeFile('a', 'C:\\Split\\A\\a', 20 * MB)]),
    makeDir('B', 'C:\\Split\\B', [makeFile('b', 'C:\\Split\\B\\b', 20 * MB)])
  ])

  const diff = computeDiskStorageGrowthDiff(
    baseline,
    makeResult([currUsers, currShrunkSmall, currNew, currSplit]),
    2000
  )

  // Single-child >=95% ancestor chain pruned so Sdk surfaces without Users/AppData/Local.
  assert.ok(diff.growing.some((entry) => entry.name === 'Sdk' && entry.change === 'grew' && entry.deltaBytes === 50 * MB))
  assert.ok(!diff.growing.some((entry) => entry.name === 'AppData'))
  assert.ok(!diff.growing.some((entry) => entry.name === 'Local'))
  assert.ok(diff.growing.some((entry) => entry.name === 'NewFolder' && entry.change === 'new'))
  // Split growth (50%/50%) keeps the parent folder alongside its children.
  assert.ok(diff.growing.some((entry) => entry.name === 'Split' && entry.deltaBytes === 20 * MB))

  // Shrink below 1 MB must stay 'shrank' (not falsely 'removed').
  const shrunk = diff.shrinking.find((entry) => entry.name === 'ShrinkSmall')
  assert.equal(shrunk?.change, 'shrank')
  assert.equal(shrunk?.currentBytes, 200 * 1024)

  const removed = diff.shrinking.find((entry) => entry.name === 'Gone')
  assert.equal(removed?.change, 'removed')
})

test('findAncestorChain resolves nested directories with slash/case normalization', () => {
  const sdk = makeDir('Sdk', 'C:\\Users\\AppData\\Local\\Sdk', [])
  const users = makeDir('Users', 'C:\\Users', [sdk])
  assert.deepEqual(
    findAncestorChain([users], 'c:/users/appdata/local/sdk/')?.map((node) => node.path),
    ['C:\\Users', 'C:\\Users\\AppData\\Local\\Sdk']
  )
  assert.equal(findAncestorChain([users], 'C:\\Missing'), null)
})
