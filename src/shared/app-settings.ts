import type { LeftoverScanDepth } from './uninstaller'

export type DisplaySizeUnit = 'auto' | 'gb' | 'mb'
export type DisplaySizeBasis = 'logical' | 'allocated'
export type WindowStartupBehavior = 'normal' | 'maximized' | 'fullscreen'

export interface AppSettings {
  displaySizeUnit: DisplaySizeUnit
  displaySizeBasis: DisplaySizeBasis
  includeHiddenSystem: boolean
  scanDepthLimit: number
  treemapMinBoxPercent: number
  excludedFolders: string[]
  notifyScanComplete: boolean
  defaultLeftoverScanDepth: LeftoverScanDepth
  backupRegistryBeforeUninstall: boolean
  preferQuarantine: boolean
  quarantineRetentionDays: 0 | 30 | 90
  windowStartupBehavior: WindowStartupBehavior
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  displaySizeUnit: 'auto',
  displaySizeBasis: 'logical',
  includeHiddenSystem: false,
  scanDepthLimit: 0,
  treemapMinBoxPercent: 0.4,
  excludedFolders: [],
  notifyScanComplete: true,
  defaultLeftoverScanDepth: 'safe',
  backupRegistryBeforeUninstall: true,
  preferQuarantine: true,
  quarantineRetentionDays: 0,
  windowStartupBehavior: 'normal'
}

export interface QuarantineRecordSummary {
  id: string
  createdAt: number
  status: 'pending' | 'committed'
  itemCount: number
  sizeBytes: number
  paths: string[]
}

export interface QuarantineApi {
  list(): Promise<{ records: QuarantineRecordSummary[]; totalBytes: number }>
  restore(recordId: string): Promise<{ restoredCount: number; failures: Array<{ path: string; message: string }> }>
  delete(recordId: string): Promise<void>
  cleanOlderThan(retentionDays: 30 | 90): Promise<{ removedRecords: number; removedBytes: number }>
  clear(): Promise<{ removedRecords: number; removedBytes: number }>
}

export interface AppSettingsApi {
  get(): Promise<AppSettings>
  update(settings: AppSettings): Promise<AppSettings>
  quarantine: QuarantineApi
}
