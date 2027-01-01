import type { Locale } from './locale'
import type { LeftoverScanDepth } from './uninstaller'

export type DisplaySizeUnit = 'auto' | 'gb' | 'mb'
export type DisplaySizeBasis = 'logical' | 'allocated'
export type WindowStartupBehavior = 'normal' | 'maximized' | 'fullscreen'
export type ListSortOrder = 'size-desc' | 'size-asc' | 'name-asc' | 'name-desc'
export type TreemapDepthPreference = 'auto' | 1 | 2 | 3 | 4 | 5 | 6
export type LargeFileThresholdMb = 100 | 250 | 500 | 1024 | 2048

export interface AppSettings {
  displaySizeUnit: DisplaySizeUnit
  displaySizeBasis: DisplaySizeBasis
  showAdvancedDetails: boolean
  listSortOrder: ListSortOrder
  includeHiddenSystem: boolean
  largeFileThresholdMb: LargeFileThresholdMb
  scanDepthLimit: number
  treemapMinBoxPercent: number
  treemapDepth: TreemapDepthPreference
  excludedFolders: string[]
  notifyScanComplete: boolean
  defaultLeftoverScanDepth: LeftoverScanDepth
  backupRegistryBeforeUninstall: boolean
  preferQuarantine: boolean
  quarantineRetentionDays: 0 | 30 | 90
  windowStartupBehavior: WindowStartupBehavior
  checkForUpdatesAutomatically: boolean
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  displaySizeUnit: 'auto',
  displaySizeBasis: 'logical',
  showAdvancedDetails: false,
  listSortOrder: 'size-desc',
  includeHiddenSystem: false,
  largeFileThresholdMb: 500,
  scanDepthLimit: 0,
  treemapMinBoxPercent: 0.4,
  treemapDepth: 'auto',
  excludedFolders: [],
  notifyScanComplete: true,
  defaultLeftoverScanDepth: 'safe',
  backupRegistryBeforeUninstall: true,
  preferQuarantine: true,
  quarantineRetentionDays: 0,
  windowStartupBehavior: 'normal',
  checkForUpdatesAutomatically: true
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
  setLocale?: (locale: Locale) => Promise<void>
  quarantine: QuarantineApi
}
