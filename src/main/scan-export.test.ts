import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
  formatScanReportCsv,
  formatScanReportJson
} from '../shared/disk-storage-export.ts'
import { listQuickScanPresets } from './disk-storage-analyzer.ts'
import type { DiskStorageNode, DiskStorageResult } from '../shared/disk-storage-analyzer.ts'

function makeFile(name: string, filePath: string, sizeBytes: number, modifiedAt?: number): DiskStorageNode {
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
    category: 'document',
    children: []
  }
}

function makeResult(children: DiskStorageNode[]): DiskStorageResult {
  return {
    rootPath: 'C:\\Test',
    totalBytes: children.reduce((sum, node) => sum + node.sizeBytes, 0),
    allocatedTotalBytes: children.reduce((sum, node) => sum + node.allocatedSizeBytes, 0),
    fileCount: children.reduce((sum, node) => sum + node.fileCount, 0),
    folderCount: children.reduce((sum, node) => sum + node.folderCount + (node.type === 'directory' ? 1 : 0), 0),
    skippedCount: 0,
    skippedItems: [],
    truncated: false,
    categoryBytes: {
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      developer: 0,
      document: children.reduce((sum, node) => sum + node.sizeBytes, 0),
      media: 0,
      other: 0
    },
    driveTotalBytes: 1000,
    driveFreeBytes: 500,
    children
  }
}

test('formatScanReportCsv emits UTF-8 BOM, RFC-4180 escaping, sorting, and row cap', () => {
  const result = makeResult([
    makeFile('small.txt', 'C:\\Test\\small.txt', 10),
    makeFile('comma, "quote".txt', 'C:\\Test\\comma, "quote"\nline.txt', 500, 1_700_000_000_000),
    makeFile('mid.txt', 'C:\\Test\\mid.txt', 100)
  ])

  const csv = formatScanReportCsv(result, 1_700_000_000_000, 2)
  assert.ok(csv.startsWith('\uFEFFtype,category,name,path,sizeBytes,allocatedSizeBytes,fileCount,folderCount,modifiedAt\r\n'))
  assert.ok(csv.includes('"comma, ""quote"".txt"'))
  assert.ok(csv.includes('"C:\\Test\\comma, ""quote""\nline.txt"'))
  assert.ok(csv.includes('mid.txt'))
  assert.ok(!csv.includes('small.txt'))
})

test('formatScanReportJson includes metadata, categoryBytes, and capped sorted topEntries', () => {
  const result = makeResult([
    makeFile('a.txt', 'C:\\Test\\a.txt', 20),
    makeFile('b.txt', 'C:\\Test\\b.txt', 200),
    makeFile('c.txt', 'C:\\Test\\c.txt', 50)
  ])

  const parsed = JSON.parse(formatScanReportJson(result, 1_700_000_000_000, 2)) as {
    rootPath: string
    totalBytes: number
    categoryBytes: { document: number }
    topEntries: Array<{ name: string; sizeBytes: number }>
  }
  assert.equal(parsed.rootPath, 'C:\\Test')
  assert.equal(parsed.totalBytes, 270)
  assert.equal(parsed.categoryBytes.document, 270)
  assert.deepEqual(
    parsed.topEntries.map((entry) => entry.name),
    ['b.txt', 'c.txt']
  )
})

test('listQuickScanPresets returns existing unique absolute directories with valid ids', async () => {
  const validIds = new Set(['user-profile', 'appdata-local', 'appdata-roaming', 'downloads'])
  const presets = await listQuickScanPresets()
  const seenPaths = new Set<string>()
  for (const preset of presets) {
    assert.ok(validIds.has(preset.id))
    assert.ok(path.isAbsolute(preset.path))
    const key = preset.path.toLocaleLowerCase('en-US')
    assert.ok(!seenPaths.has(key))
    seenPaths.add(key)
  }
})
