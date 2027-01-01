import type { SafeCacheCleanResult, SafeCacheEntry } from './cache-cleaner'

export interface TempFilePreview {
  name: string
  size: number
  modifiedAt: number
}

export interface TempScanResult {
  scanId: string
  rootPath: string
  fileCount: number
  totalBytes: number
  skippedCount: number
  preview: TempFilePreview[]
}

export interface TempCleanResult {
  status: 'completed' | 'cancelled'
  deletedFiles: number
  deletedBytes: number
  skippedFiles: number
  undoId?: string
  restoredFiles?: number
  removedPaths?: string[]
}

export interface QuickCleanerApi {
  scanTemp(rootPath: string): Promise<TempScanResult>
  cleanTemp(scanId: string): Promise<TempCleanResult>
  discardTempScan(): Promise<void>
  undoTempCleanup(undoId: string): Promise<TempCleanResult>
  emptyRecycleBin(): Promise<'completed' | 'cancelled'>
  scanSafeCaches?: () => Promise<SafeCacheEntry[]>
  cleanSafeCaches?: (selectedIds: string[]) => Promise<SafeCacheCleanResult>
}
