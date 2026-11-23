/// <reference types="vite/client" />

import type { QuickCleanerApi } from '../../shared/quick-cleaner'
import type { DiskStorageAnalyzerApi } from '../../shared/disk-storage-analyzer'
import type { UninstallerApi } from '../../shared/uninstaller'
import type { MigratorApi } from '../../shared/migrator'

declare global {
  interface Window {
    quickCleaner: QuickCleanerApi
    diskStorageAnalyzer?: DiskStorageAnalyzerApi
    uninstaller: UninstallerApi
    migrator?: MigratorApi
  }
}
