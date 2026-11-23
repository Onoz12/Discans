export type StorageCategory =
  | 'game'
  | 'application'
  | 'microsoft'
  | 'mod-tool'
  | 'document'
  | 'media'
  | 'other'

export type BreakdownCategory = 'game' | 'application' | 'document' | 'media' | 'other'

export interface DiskStorageNode {
  name: string
  path: string
  type: 'directory' | 'file'
  sizeBytes: number
  allocatedSizeBytes: number
  sparse: boolean
  compressed: boolean | null
  hardlink: boolean
  fileCount: number
  folderCount: number
  category: StorageCategory
  children: DiskStorageNode[]
}

export interface StorageCategoryTotals {
  game: number
  application: number
  microsoft: number
  modTool: number
  document: number
  media: number
  other: number
}

export interface DiskStorageResult {
  rootPath: string
  totalBytes: number
  allocatedTotalBytes: number
  fileCount: number
  folderCount: number
  skippedCount: number
  skippedItems: DiskStorageSkippedItem[]
  truncated: boolean
  categoryBytes: StorageCategoryTotals
  driveTotalBytes: number | null
  driveFreeBytes: number | null
  children: DiskStorageNode[]
}

export interface DiskStorageSkippedItem {
  path: string
  code: string | null
  message: string
}

export interface DiskStorageFileSummary {
  count: number
  largeFileBytes: number
  topFiles: Array<Pick<DiskStorageNode, 'name' | 'path' | 'sizeBytes' | 'category'>>
}

export interface StorageFolderSummary {
  name: string
  path: string
  sizeBytes: number
  confidence: 'high' | 'medium'
  reason: string
}

export type StorageCategoryFileSummaries = Record<StorageCategory, DiskStorageFileSummary>

export type DiskStorageScanSummary = Omit<DiskStorageResult, 'children'> & {
  scanId: string
  nodeCount: number
  fileSummaries: StorageCategoryFileSummaries
  modFolders: StorageFolderSummary[]
}

export type DiskStorageNodeRecord = Omit<DiskStorageNode, 'children'> & {
  parentPath: string | null
}

export interface DiskStorageLocation {
  path: string
  label: string
  totalBytes: number | null
  freeBytes: number | null
}

export interface DiskStorageProgress {
  scannedEntries: number
  scannedFiles: number
  scannedBytes: number
  currentPath: string
  estimatedTotalBytes: number | null
  startedAt: number
}

export interface DiskStorageAnalyzerApi {
  listLocations(): Promise<DiskStorageLocation[]>
  chooseFolder(): Promise<string | null>
  scan(path: string): Promise<DiskStorageScanSummary>
  getResultChunk(scanId: string, offset: number, limit: number): Promise<DiskStorageNodeRecord[]>
  releaseResult(scanId: string): Promise<void>
  pauseScan(): Promise<void>
  resumeScan(): Promise<void>
  cancelScan(): Promise<void>
  onProgress(callback: (progress: DiskStorageProgress) => void): () => void
}
