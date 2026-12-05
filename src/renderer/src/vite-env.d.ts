/// <reference types="vite/client" />

import type { QuickCleanerApi } from '../../shared/quick-cleaner'
import type { DiskStorageAnalyzerApi } from '../../shared/disk-storage-analyzer'
import type { UninstallerApi } from '../../shared/uninstaller'
import type { MigratorApi } from '../../shared/migrator'
import type { AppSettingsApi } from '../../shared/app-settings'
import type { FeedbackApi } from '../../shared/feedback'
import type { AutoUpdaterApi } from '../../shared/auto-updater'
import type { NativeContextMenuApi } from '../../shared/native-context-menu'

declare global {
  interface Window {
    quickCleaner: QuickCleanerApi
    diskStorageAnalyzer?: DiskStorageAnalyzerApi
    uninstaller: UninstallerApi
    migrator?: MigratorApi
    appSettings: AppSettingsApi
    feedback?: FeedbackApi
    autoUpdater?: AutoUpdaterApi
    nativeContextMenu?: NativeContextMenuApi
    appInfo?: { getVersion: () => Promise<string> }
  }
}
