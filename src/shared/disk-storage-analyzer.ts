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

export interface DiskStorageScanOptions {
  includeHiddenSystem: boolean
  maxDepth: number
  excludedFolders: string[]
}

export interface DiskStorageAnalyzerApi {
  listLocations(): Promise<DiskStorageLocation[]>
  chooseFolder(): Promise<string | null>
  openInExplorer(path: string): Promise<void>
  removeCategoryItem(path: string): Promise<{
    status: 'cancelled' | 'quarantined' | 'deleted'
    recordId?: string
  }>
  scan(path: string, options?: DiskStorageScanOptions): Promise<DiskStorageScanSummary>
  getResultChunk(scanId: string, offset: number, limit: number): Promise<DiskStorageNodeRecord[]>
  releaseResult(scanId: string): Promise<void>
  pauseScan(): Promise<void>
  resumeScan(): Promise<void>
  cancelScan(): Promise<void>
  onProgress(callback: (progress: DiskStorageProgress) => void): () => void
}

const GAME_INFRASTRUCTURE_NAMES = new Set([
  'program files',
  'program files (x86)',
  'steam',
  'steamapps',
  'common',
  'game',
  'csgo',
  'riot games',
  'games',
  'game library',
  'game libraries',
  'epic games',
  'ea games',
  'xboxgames',
  'battle.net',
  'ubisoft',
  'gog games'
])

const GAME_INSTALL_PARENT_NAMES = new Set([
  'games',
  'game library',
  'game libraries',
  'common',
  'riot games',
  'epic games',
  'ea games',
  'xboxgames',
  'battle.net',
  'ubisoft',
  'gog games'
])

const LARGE_FILE_THRESHOLD_BYTES = 100 * 1024 * 1024
const RAW_GAME_ASSET_EXTENSIONS = new Set(['.wad', '.pak'])

export function normalizeCategoryPath(value: string): string {
  return value.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

export function shouldListCategoryStorageNode(
  category: StorageCategory,
  node: DiskStorageNode,
  installedGamePaths: ReadonlySet<string>,
  discoveredModPaths: ReadonlySet<string>
): boolean {
  if (node.type === 'directory') {
    const normalizedPath = normalizeCategoryPath(node.path)
    if (category === 'game') {
      const name = node.name.trim().toLocaleLowerCase('en-US')
      if (GAME_INFRASTRUCTURE_NAMES.has(name)) return false
      if (installedGamePaths.has(normalizedPath)) return true
      const parentName = node.path
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .at(-2)
        ?.toLocaleLowerCase('en-US')
      return parentName !== undefined && GAME_INSTALL_PARENT_NAMES.has(parentName)
    }
    if (category === 'mod-tool') return discoveredModPaths.has(normalizedPath)
    if (category === 'media') {
      return (
        node.category === 'media' &&
        !node.children.some(
          (child) => child.type === 'directory' && child.category === 'media'
        )
      )
    }
    return false
  }

  switch (category) {
    case 'game':
      return (
        node.category === 'game' &&
        !RAW_GAME_ASSET_EXTENSIONS.has(pathExtension(node.name))
      )
    case 'mod-tool':
      return node.category === category
    case 'application':
    case 'microsoft':
      return node.category === category && node.sizeBytes >= LARGE_FILE_THRESHOLD_BYTES
    case 'media':
      return node.category === 'media' || node.sizeBytes >= LARGE_FILE_THRESHOLD_BYTES
    default:
      return false
  }
}

function pathExtension(name: string): string {
  const extensionIndex = name.lastIndexOf('.')
  return extensionIndex < 0 ? '' : name.slice(extensionIndex).toLocaleLowerCase('en-US')
}
