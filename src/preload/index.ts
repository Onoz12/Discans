import { contextBridge, ipcRenderer } from 'electron'
import type { QuickCleanerApi } from '../shared/quick-cleaner'
import type {
  DiskStorageAnalyzerApi,
  DiskStorageNodeRecord,
  DiskStorageProgress
} from '../shared/disk-storage-analyzer'
import type { UninstallerApi } from '../shared/uninstaller'
import type { MigratorApi, MigrationProgress } from '../shared/migrator'
import type { AppSettingsApi } from '../shared/app-settings'
import type { FeedbackApi } from '../shared/feedback'
import type { AutoUpdaterApi, UpdateStatus } from '../shared/auto-updater'
import type { NativeContextMenuApi } from '../shared/native-context-menu'

const quickCleanerApi: QuickCleanerApi = {
  scanTemp: () => ipcRenderer.invoke('quick-cleaner:scan-temp'),
  cleanTemp: (scanId) => ipcRenderer.invoke('quick-cleaner:clean-temp', scanId),
  undoTempCleanup: (undoId) => ipcRenderer.invoke('quick-cleaner:undo-temp-cleanup', undoId),
  emptyRecycleBin: () => ipcRenderer.invoke('quick-cleaner:empty-recycle-bin')
}

contextBridge.exposeInMainWorld('quickCleaner', quickCleanerApi)

const diskStorageAnalyzerApi: DiskStorageAnalyzerApi = {
  listLocations: () => ipcRenderer.invoke('disk-storage-analyzer:list-locations'),
  chooseFolder: () => ipcRenderer.invoke('disk-storage-analyzer:choose-folder'),
  openInExplorer: (itemPath) =>
    ipcRenderer.invoke('disk-storage-analyzer:open-in-explorer', itemPath),
  removeCategoryItem: (itemPath) =>
    ipcRenderer.invoke('disk-storage-analyzer:remove-category-item', itemPath),
  scan: (folderPath) => ipcRenderer.invoke('disk-storage-analyzer:scan', folderPath),
  getResultChunk: (scanId, offset, limit): Promise<DiskStorageNodeRecord[]> =>
    ipcRenderer.invoke('disk-storage-analyzer:get-result-chunk', scanId, offset, limit),
  releaseResult: (scanId) => ipcRenderer.invoke('disk-storage-analyzer:release-result', scanId),
  pauseScan: () => ipcRenderer.invoke('disk-storage-analyzer:pause'),
  resumeScan: () => ipcRenderer.invoke('disk-storage-analyzer:resume'),
  cancelScan: () => ipcRenderer.invoke('disk-storage-analyzer:cancel'),
  onProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: DiskStorageProgress) =>
      callback(progress)
    ipcRenderer.on('disk-storage-analyzer:progress', listener)
    return () => ipcRenderer.removeListener('disk-storage-analyzer:progress', listener)
  }
}

contextBridge.exposeInMainWorld('diskStorageAnalyzer', diskStorageAnalyzerApi)

const uninstallerApi: UninstallerApi = {
  listInstalledApplications: () => ipcRenderer.invoke('uninstaller:list-applications'),
  openInstallLocation: (appId) =>
    ipcRenderer.invoke('uninstaller:open-install-location', appId),
  getApplicationIcon: (appId) =>
    ipcRenderer.invoke('uninstaller:get-icon', appId),
  launchUninstaller: (appId) => ipcRenderer.invoke('uninstaller:launch', appId),
  scanLeftovers: (appId, depth) =>
    ipcRenderer.invoke('uninstaller:scan-leftovers', appId, depth),
  onUninstallComplete: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, appId: string) => callback(appId)
    ipcRenderer.on('uninstaller:completed', listener)
    return () => ipcRenderer.removeListener('uninstaller:completed', listener)
  },
  cleanLeftovers: (scanId, candidateIds) =>
    ipcRenderer.invoke('uninstaller:clean-leftovers', scanId, candidateIds),
  undoCleanup: (undoId) => ipcRenderer.invoke('uninstaller:undo-cleanup', undoId),
  scanOrphans: () => ipcRenderer.invoke('uninstaller:scan-orphans'),
  cleanOrphans: (scanId, candidateIds) =>
    ipcRenderer.invoke('uninstaller:clean-orphans', scanId, candidateIds),
  undoOrphanCleanup: (undoId) =>
    ipcRenderer.invoke('uninstaller:undo-orphan-cleanup', undoId)
}

contextBridge.exposeInMainWorld('uninstaller', uninstallerApi)

const migratorApi: MigratorApi = {
  listDrives: () => ipcRenderer.invoke('migrator:list-drives'),
  chooseSourceFolder: () => ipcRenderer.invoke('migrator:choose-source-folder'),
  chooseTargetDirectory: () => ipcRenderer.invoke('migrator:choose-target-directory'),
  migrate: (request) => ipcRenderer.invoke('migrator:start', request),
  cancelMigration: () => ipcRenderer.invoke('migrator:cancel'),
  recoverMigration: (request) => ipcRenderer.invoke('migrator:recover', request),
  onProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: MigrationProgress) =>
      callback(progress)
    ipcRenderer.on('migrator:progress', listener)
    return () => ipcRenderer.removeListener('migrator:progress', listener)
  }
}

contextBridge.exposeInMainWorld('migrator', migratorApi)

const appSettingsApi: AppSettingsApi = {
  get: () => ipcRenderer.invoke('app-settings:get'),
  update: (settings) => ipcRenderer.invoke('app-settings:update', settings),
  quarantine: {
    list: () => ipcRenderer.invoke('quarantine:list'),
    restore: (recordId) => ipcRenderer.invoke('quarantine:restore', recordId),
    delete: async (recordId) => {
      await ipcRenderer.invoke('quarantine:delete', recordId)
    },
    cleanOlderThan: (retentionDays) =>
      ipcRenderer.invoke('quarantine:clean-expired', retentionDays),
    clear: () => ipcRenderer.invoke('quarantine:clear')
  }
}

contextBridge.exposeInMainWorld('appSettings', appSettingsApi)

const feedbackApi: FeedbackApi = {
  getDiagnostics: (locale) => ipcRenderer.invoke('feedback:get-diagnostics', locale),
  openIssue: (payload) => ipcRenderer.invoke('feedback:open-issue', payload),
  saveReport: (contents, dialogTitle, textFileLabel) =>
    ipcRenderer.invoke('feedback:save-report', contents, dialogTitle, textFileLabel),
  copyText: (text) => ipcRenderer.invoke('feedback:copy-text', text)
}

contextBridge.exposeInMainWorld('feedback', feedbackApi)

const autoUpdaterApi: AutoUpdaterApi = {
  getStatus: () => ipcRenderer.invoke('auto-updater:get-status'),
  checkNow: () => ipcRenderer.invoke('auto-updater:check-now'),
  download: () => ipcRenderer.invoke('auto-updater:download'),
  install: () => ipcRenderer.invoke('auto-updater:install'),
  onStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: UpdateStatus) =>
      callback(status)
    ipcRenderer.on('auto-updater:status', listener)
    return () => ipcRenderer.removeListener('auto-updater:status', listener)
  }
}

contextBridge.exposeInMainWorld('autoUpdater', autoUpdaterApi)

const nativeContextMenuApi: NativeContextMenuApi = {
  show: (target, labels) => ipcRenderer.invoke('native-context-menu:show', target, labels),
  copyPath: (target) => ipcRenderer.invoke('native-context-menu:copy-path', target)
}

contextBridge.exposeInMainWorld('nativeContextMenu', nativeContextMenuApi)
