import assert from 'node:assert/strict'
import test from 'node:test'
import {
  findAncestorChain,
  searchScannedNodes,
  summarizeFileExtensions,
  type DiskStorageNode
} from '../shared/disk-storage-analyzer.ts'

const DAY_MS = 24 * 60 * 60 * 1000

function makeFile(
  name: string,
  filePath: string,
  sizeBytes: number,
  modifiedAt?: number,
  category: DiskStorageNode['category'] = 'other'
): DiskStorageNode {
  return {
    name,
    path: filePath,
    type: 'file',
    sizeBytes,
    allocatedSizeBytes: sizeBytes,
    modifiedAt,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 1,
    folderCount: 0,
    category,
    children: []
  }
}

function makeDir(
  name: string,
  dirPath: string,
  children: DiskStorageNode[],
  modifiedAt?: number
): DiskStorageNode {
  return {
    name,
    path: dirPath,
    type: 'directory',
    sizeBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0),
    allocatedSizeBytes: children.reduce((sum, child) => sum + child.allocatedSizeBytes, 0),
    modifiedAt,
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

test('searchScannedNodes filters by query, extension, extensionless, age, and caps limit', () => {
  const now = 1_800_000_000_000
  const tree = [
    makeDir('Media', 'C:\\Media', [
      makeFile('clip_old.MP4', 'C:\\Media\\clip_old.MP4', 500, now - 400 * DAY_MS, 'media'),
      makeFile('clip_6m.mp4', 'C:\\Media\\clip_6m.mp4', 300, now - 200 * DAY_MS, 'media'),
      makeFile('clip_new.mp4', 'C:\\Media\\clip_new.mp4', 200, now - 10 * DAY_MS, 'media'),
      makeFile('clip_no_date.mp4', 'C:\\Media\\clip_no_date.mp4', 900, undefined, 'media'),
      makeFile('README', 'C:\\Media\\README', 50, now - 500 * DAY_MS, 'document'),
      makeFile('.gitignore', 'C:\\Media\\.gitignore', 25, now - 500 * DAY_MS, 'document')
    ])
  ]

  const mp4All = searchScannedNodes(tree, { extension: '.mp4', nowMs: now })
  assert.equal(mp4All.totalMatched, 4)
  assert.deepEqual(
    mp4All.hits.map((hit) => hit.name),
    ['clip_no_date.mp4', 'clip_old.MP4', 'clip_6m.mp4', 'clip_new.mp4']
  )

  const mp4Limited = searchScannedNodes(tree, { extension: '.mp4', nowMs: now, limit: 2 })
  assert.equal(mp4Limited.totalMatched, 4)
  assert.equal(mp4Limited.hits.length, 2)

  const sixMonths = searchScannedNodes(tree, { extension: '.mp4', ageFilter: '6m', nowMs: now })
  assert.deepEqual(
    sixMonths.hits.map((hit) => hit.name),
    ['clip_old.MP4', 'clip_6m.mp4']
  )

  const oneYear = searchScannedNodes(tree, { extension: '.mp4', ageFilter: '1y', nowMs: now })
  assert.deepEqual(
    oneYear.hits.map((hit) => hit.name),
    ['clip_old.MP4']
  )

  const extensionless = searchScannedNodes(tree, { extension: '(none)', nowMs: now })
  assert.deepEqual(
    extensionless.hits.map((hit) => hit.name),
    ['README', '.gitignore']
  )

  const pathQuery = searchScannedNodes(tree, { query: 'media\\clip_6m', nowMs: now })
  assert.equal(pathQuery.totalMatched, 1)
  assert.equal(pathQuery.hits[0]?.folderPath, 'C:\\Media')
})

test('summarizeFileExtensions aggregates case-insensitively and sorts by totalBytes desc', () => {
  const tree = [
    makeDir('Root', 'C:\\Root', [
      makeFile('a.ZIP', 'C:\\Root\\a.ZIP', 400),
      makeFile('b.zip', 'C:\\Root\\b.zip', 600),
      makeFile('movie.mp4', 'C:\\Root\\movie.mp4', 700),
      makeFile('LICENSE', 'C:\\Root\\LICENSE', 100),
      makeFile('small.txt', 'C:\\Root\\small.txt', 10)
    ])
  ]

  const summary = summarizeFileExtensions(tree, 3)
  assert.deepEqual(summary, [
    { extension: '.zip', fileCount: 2, totalBytes: 1000, allocatedBytes: 1000 },
    { extension: '.mp4', fileCount: 1, totalBytes: 700, allocatedBytes: 700 },
    { extension: '(none)', fileCount: 1, totalBytes: 100, allocatedBytes: 100 }
  ])
})

test('findAncestorChain handles directories, files, missing paths, and slash/case normalization', () => {
  const file = makeFile('archive.iso', 'C:\\Games\\Backups\\archive.iso', 100)
  const backups = makeDir('Backups', 'C:\\Games\\Backups', [file])
  const games = makeDir('Games', 'C:\\Games', [backups])

  const dirChain = findAncestorChain([games], 'c:/games/backups/')
  assert.deepEqual(
    dirChain?.map((node) => node.path),
    ['C:\\Games', 'C:\\Games\\Backups']
  )

  const fileParentChain = findAncestorChain([games], 'C:\\games\\backups\\ARCHIVE.ISO')
  assert.deepEqual(
    fileParentChain?.map((node) => node.path),
    ['C:\\Games', 'C:\\Games\\Backups']
  )

  assert.equal(findAncestorChain([games], 'C:\\Missing\\Folder'), null)
})
