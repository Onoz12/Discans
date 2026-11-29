/// <reference types="vite/client" />

import type { QuickCleanerApi } from '../../shared/quick-cleaner'
import type { DiskStorageAnalyzerApi } from '../../shared/disk-storage-analyzer'
import type { UninstallerApi } from '../../shared/uninstaller'
import type { MigratorApi } from '../../shared/migrator'
import type { AppSettingsApi } from '../../shared/app-settings'

declare global {
  interface Window {
    quickCleaner: QuickCleanerApi
    diskStorageAnalyzer?: DiskStorageAnalyzerApi
    uninstaller: UninstallerApi
    migrator?: MigratorApi
    appSettings: AppSettingsApi
  }
}
