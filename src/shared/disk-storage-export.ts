import type { DiskStorageNode, DiskStorageResult } from './disk-storage-analyzer'

export type ScanExportFormat = 'csv' | 'json'

interface FlattenedEntry {
  type: 'directory' | 'file'
  category: DiskStorageNode['category']
  name: string
  path: string
  sizeBytes: number
  allocatedSizeBytes: number
  fileCount: number
  folderCount: number
  modifiedAt: number
}

function collectTopEntries(
  nodes: readonly DiskStorageNode[],
  maxEntries: number
): FlattenedEntry[] {
  const entries: FlattenedEntry[] = []
  const stack: DiskStorageNode[] = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    entries.push({
      type: node.type,
      category: node.category,
      name: node.name,
      path: node.path,
      sizeBytes: node.sizeBytes,
      allocatedSizeBytes: node.allocatedSizeBytes,
      fileCount: node.fileCount,
      folderCount: node.folderCount,
      modifiedAt: node.modifiedAt ?? 0
    })
    if (node.type === 'directory') {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index])
      }
    }
  }
  entries.sort(
    (left, right) => right.sizeBytes - left.sizeBytes || left.path.localeCompare(right.path)
  )
  return entries.slice(0, Math.max(1, maxEntries))
}

function escapeCsvCell(value: string | number): string {
  const text = String(value)
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

export function formatScanReportCsv(
  result: DiskStorageResult,
  scannedAt = Date.now(),
  maxRows = 5000
): string {
  void scannedAt
  const header = [
    'type',
    'category',
    'name',
    'path',
    'sizeBytes',
    'allocatedSizeBytes',
    'fileCount',
    'folderCount',
    'modifiedAt'
  ].join(',')
  const entries = collectTopEntries(result.children, maxRows)
  const lines = entries.map((entry) =>
    [
      entry.type,
      entry.category,
      entry.name,
      entry.path,
      entry.sizeBytes,
      entry.allocatedSizeBytes,
      entry.fileCount,
      entry.folderCount,
      entry.modifiedAt > 0 ? new Date(entry.modifiedAt).toISOString() : ''
    ]
      .map(escapeCsvCell)
      .join(',')
  )
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`
}

export function formatScanReportJson(
  result: DiskStorageResult,
  scannedAt = Date.now(),
  maxNodes = 5000
): string {
  const payload = {
    rootPath: result.rootPath,
    scannedAt: new Date(scannedAt).toISOString(),
    totalBytes: result.totalBytes,
    allocatedTotalBytes: result.allocatedTotalBytes,
    fileCount: result.fileCount,
    folderCount: result.folderCount,
    driveTotalBytes: result.driveTotalBytes,
    driveFreeBytes: result.driveFreeBytes,
    categoryBytes: result.categoryBytes,
    developerItems: result.developerItems ?? [],
    largeFiles: result.largeFiles ?? [],
    unknownFolders: result.unknownFolders ?? [],
    topEntries: collectTopEntries(result.children, maxNodes)
  }
  return JSON.stringify(payload, null, 2)
}
