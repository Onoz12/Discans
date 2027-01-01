export type InstalledSoftwareCategory =
  | 'game'
  | 'desktop-application'
  | 'microsoft'
  | 'mod'
  | 'developer'
export type InstalledItemKind = 'game' | 'application'
export type InstalledApplicationSource =
  | 'registry'
  | 'steam'
  | 'epic'
  | 'gog'
  | 'xbox'
  | 'ea'
  | 'ubisoft'
  | 'battle-net'
  | 'riot'
export type InstallationState = 'installed' | 'orphaned'
export type CandidateConfidence = 'high' | 'medium' | 'low'
export type LeftoverScanDepth = 'safe' | 'medium' | 'advanced'

export interface InstalledApplication {
  id: string
  name: string
  publisher: string
  version: string
  installLocation: string
  uninstallCommand: string
  sizeBytes: number | null
  kind: InstalledItemKind
  category: InstalledSoftwareCategory
  source: InstalledApplicationSource
  installationState: InstallationState
  iconCandidate?: string
  sizeNote?: string
}

export interface InstalledApplicationsResult {
  applications: InstalledApplication[]
  skippedCount: number
}

export interface DeepCleanCandidate {
  id: string
  type: 'file' | 'directory' | 'registry-key'
  path: string
  sizeBytes: number | null
  confidence: CandidateConfidence
  reason: string
}

export interface DeepCleanScanResult {
  scanId: string
  appId: string
  appName: string
  candidates: DeepCleanCandidate[]
  skippedCount: number
  warning: string
  depth: LeftoverScanDepth
}

export interface LeftoverScanProgress {
  stage: 'verifying' | 'directories' | 'sizing' | 'done'
  scannedEntries: number
  currentPath: string
}

export interface DeepCleanResult {
  removedCount: number
  skippedCount: number
  undoId?: string
  restoredCount?: number
  failures: Array<{ path: string; message: string }>
}

export interface UninstallerApi {
  listInstalledApplications(): Promise<InstalledApplicationsResult>
  openInstallLocation(appId: string): Promise<void>
  getApplicationIcon(appId: string): Promise<string | null>
  launchUninstaller(appId: string): Promise<{
    status: 'removed' | 'still-registered' | 'cancelled' | 'store-launched'
    registryBackupCreated: boolean
  }>
  scanLeftovers(
    appId: string,
    depth: LeftoverScanDepth | undefined,
    requestId: string
  ): Promise<DeepCleanScanResult>
  cancelLeftoverScan(requestId: string): Promise<void>
  onLeftoverScanProgress(
    callback: (requestId: string, progress: LeftoverScanProgress) => void
  ): () => void
  cleanLeftovers(scanId: string, candidateIds: string[]): Promise<DeepCleanResult>
  undoCleanup(undoId: string): Promise<DeepCleanResult>
  scanOrphans(requestId: string): Promise<OrphanScanResult>
  cancelOrphanScan(requestId: string): Promise<void>
  cleanOrphans(scanId: string, candidateIds: string[]): Promise<OrphanCleanResult>
  undoOrphanCleanup(undoId: string): Promise<OrphanCleanResult>
}

export type OrphanCandidateType =
  | 'directory'
  | 'registry-key'
  | 'startup'
  | 'service'

export type OrphanCandidateConfidence = 'high' | 'medium' | 'low'

export interface OrphanCandidate {
  id: string
  type: OrphanCandidateType
  path: string
  sizeBytes: number | null
  confidence: OrphanCandidateConfidence
  reason: string
  origin: string
}

export interface OrphanScanResult {
  scanId: string
  candidates: OrphanCandidate[]
  skippedCount: number
  warning: string
}

export interface OrphanCleanResult {
  removedCount: number
  skippedCount: number
  undoId?: string
  failures: Array<{ path: string; message: string }>
}
