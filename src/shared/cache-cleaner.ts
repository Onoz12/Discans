export type CacheTargetGroup = 'gpu-shaders' | 'game-launchers' | 'apps-windows'

export interface SafeCacheEntry {
  id: string
  name: string
  group: CacheTargetGroup
  path: string
  sizeBytes: number
  fileCount: number
}

export interface SafeCacheCleanResult {
  status: 'cancelled' | 'completed'
  cleanedCount: number
  cleanedBytes: number
  skippedCount: number
  undoId?: string
  cleanedPaths: string[]
}
