import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  captureDiskStorageBaseline,
  removeDiskStoragePathsLocally,
  summarizeDiskStorageFiles,
  type DiskStorageLocation,
  type DiskStorageResult,
  type DiskStorageScanSummary,
  type StorageCategoryFileSummaries
} from '../../shared/disk-storage-analyzer'
import type { TempCleanResult } from '../../shared/quick-cleaner'
import type { SafeCacheCleanResult } from '../../shared/cache-cleaner'
import {
  hasDiskStorageFolderStateChanged,
  type DiskStorageFolderState
} from '../../shared/disk-storage-folder-state'
import type { UpdateStatus } from '../../shared/auto-updater'
import type { NativeContextMenuAction } from '../../shared/native-context-menu'
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../../shared/app-settings'
import DiskStorageAnalyzerView from './DiskStorageAnalyzerView'
import AutoUpdateWidget from './AutoUpdateWidget'
import {
  clearDiskStorageCache,
  estimateDiskStorageCacheBytes,
  loadDiskStorageSnapshot,
  saveDiskStorageSnapshot,
  type CachedDiskSnapshot,
  type LocalRemovalUpdate
} from './disk-storage-cache'
import MigratorSection from './MigratorSection'
import ModuleErrorBoundary from './ModuleErrorBoundary'
import UninstallerSection from './UninstallerSection'
import QuarantineSection from './QuarantineSection'
import SafeCacheCleanerModal from './SafeCacheCleanerModal'
import SettingsSection from './SettingsSection'
import FeedbackWidget, { ReportableError } from './FeedbackWidget'
import ActivityIndicator from './ActivityIndicator'
import {
  endActivity,
  startActivity,
  updateActivity
} from './activity-store'
import {
  announceQuarantineChanged,
  formatQuarantineBytes,
  QUARANTINE_CHANGED_EVENT
} from './quarantine-events'
import { announceToast, subscribeToToasts, type ToastMessage } from './toast-events'
import { getIntlLocale, t, useI18n } from './i18n'

type AppPage = 'dashboard' | 'uninstaller' | 'quarantine' | 'settings' | 'migrator'

const GITHUB_URL = 'https://github.com/Onoz12/Discans'
const DONATE_URL = 'https://buymeacoffee.com/onoz12'

function getDiskCacheKey(diskPath: string): string {
  return `discans:last-disk-scan:${diskPath.toLocaleLowerCase('en-US')}`
}

function normalizeFolderPath(value: string): string {
  return value.replace(/[\\/]+$/, '').toLocaleLowerCase('en-US')
}

function formatBytes(bytes: number, unit: AppSettings['displaySizeUnit'] = 'auto'): string {
  if (unit === 'mb') return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (unit === 'gb') return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t('Beklenmeyen bir hata oluştu.')
}

export default function App() {
  const { setLocale, locale } = useI18n()
  useEffect(() => {
    const element = document.documentElement
    element.lang = locale
    if (typeof window !== 'undefined') {
      void window.appSettings?.setLocale?.(locale)
    }
  }, [locale])
  const desktopAvailable =
    typeof window !== 'undefined' &&
    typeof window.diskStorageAnalyzer?.listLocations === 'function' &&
    typeof window.diskStorageAnalyzer?.scan === 'function'
  const [page, setPage] = useState<AppPage>('dashboard')
  const [locations, setLocations] = useState<DiskStorageLocation[]>([])
  const [selectedDisk, setSelectedDisk] = useState('')
  const [folderResetKey, setFolderResetKey] = useState(0)
  const [scanTrigger, setScanTrigger] = useState(0)
  const [scanBusy, setScanBusy] = useState(false)
  const [preparingResults, setPreparingResults] = useState(false)
  const [dashboardResult, setDashboardResult] = useState<DiskStorageResult | null>(null)
  const [cachedSnapshot, setCachedSnapshot] = useState<CachedDiskSnapshot | null>(null)
  const [quickActionBusy, setQuickActionBusy] = useState(false)
  const [safeCachesOpen, setSafeCachesOpen] = useState(false)
  const [tempUndoId, setTempUndoId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [cacheBytes, setCacheBytes] = useState<number | null>(null)
  const [cacheLoading, setCacheLoading] = useState(false)
  const [quarantineCount, setQuarantineCount] = useState(0)
  const [quarantineBytes, setQuarantineBytes] = useState(0)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [pendingApplicationContextAction, setPendingApplicationContextAction] = useState<{
    requestId: number
    appId: string
    action: Extract<NativeContextMenuAction, 'uninstall' | 'scan-leftovers'>
  } | null>(null)
  const [pendingMigrationSourcePath, setPendingMigrationSourcePath] = useState<string | null>(null)
  const contextActionSequence = useRef(0)
  const selectedDiskRef = useRef(selectedDisk)
  const previousSnapshotRef = useRef<CachedDiskSnapshot | null>(null)

  useEffect(() => {
    selectedDiskRef.current = selectedDisk
  }, [selectedDisk])

  useEffect(() => {
    if (cachedSnapshot) previousSnapshotRef.current = cachedSnapshot
  }, [cachedSnapshot])

  useEffect(() => {
    const updater = window.autoUpdater
    if (!updater) return
    let active = true
    let receivedStatusEvent = false
    const unsubscribe = updater.onStatus((status) => {
      receivedStatusEvent = true
      if (active) setUpdateStatus(status)
      if (status.phase === 'downloading' || status.phase === 'retrying') {
        startActivity(
          'update-download',
          status.phase === 'retrying'
            ? t('İndirme yeniden denenecek.')
            : t('Güncelleme indiriliyor: {percent}%', {
                percent: Math.floor(status.percent ?? 0)
              })
        )
      } else {
        endActivity('update-download')
      }
    })
    void updater.getStatus().then((status) => {
      if (active && !receivedStatusEvent) setUpdateStatus(status)
    }).catch(() => {
      if (active) setError(t('Güncelleme durumu alınamadı.'))
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const refreshQuarantineSummary = useCallback(async () => {
    try {
      const summary = await window.appSettings.quarantine.list()
      setQuarantineCount(summary.records.length)
      setQuarantineBytes(summary.totalBytes)
      setError((current) =>
        current.startsWith(t('Karantina özeti yüklenemedi:')) ? '' : current
      )
    } catch (cause) {
      setError(t('Karantina özeti yüklenemedi: {error}', { error: getErrorMessage(cause) }))
    }
  }, [])

  useEffect(() => {
    let active = true
    void window.appSettings.get().then((value) => {
      if (active) setSettings(value)
    }).catch((cause: unknown) => {
      if (active) setError(t('Ayarlar yüklenemedi: {error}', { error: getErrorMessage(cause) }))
    })
    return () => {
      active = false
    }
  }, [])

  const refreshLocations = useCallback(async () => {
    const api = window.diskStorageAnalyzer
    if (!desktopAvailable || !api) return
    try {
      const availableLocations = await api.listLocations()
      setLocations(availableLocations)
      setSelectedDisk((current) =>
        availableLocations.some((location) => location.path === current)
          ? current
          : availableLocations[0]?.path ?? current
      )
    } catch {
      // Keep the current drive list when a background refresh fails.
    }
  }, [desktopAvailable])

  useEffect(() => {
    const refresh = () => {
      void refreshQuarantineSummary()
      void refreshLocations()
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener(QUARANTINE_CHANGED_EVENT, refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener(QUARANTINE_CHANGED_EVENT, refresh)
    }
  }, [refreshLocations, refreshQuarantineSummary])

  useEffect(() => {
    const timers = new Map<number, number>()
    const unsubscribe = subscribeToToasts((toast) => {
      setToasts((current) => [...current.slice(-3), toast])
      const duration = toast.kind === 'error' ? 7000 : 4500
      timers.set(
        toast.id,
        window.setTimeout(() => {
          timers.delete(toast.id)
          setToasts((current) => current.filter((item) => item.id !== toast.id))
        }, duration)
      )
    })
    return () => {
      unsubscribe()
      for (const timer of timers.values()) window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    if (page !== 'settings') return
    let active = true
    setCacheLoading(true)
    void estimateDiskStorageCacheBytes().then((value) => {
      if (active) setCacheBytes(value)
    }).catch((cause: unknown) => {
      if (active) {
        setError(t('Tarama önbelleği kullanımı yüklenemedi: {error}', {
          error: getErrorMessage(cause)
        }))
      }
    }).finally(() => {
      if (active) setCacheLoading(false)
    })
    return () => {
      active = false
    }
  }, [page])

  useEffect(() => {
    let active = true
    async function loadLocations() {
      const api = window.diskStorageAnalyzer
      if (!desktopAvailable || !api) return
      try {
        const availableLocations = await api.listLocations()
        if (!active) return
        setLocations(availableLocations)
        setSelectedDisk((current) =>
          availableLocations.some((location) => location.path === current)
            ? current
            : availableLocations[0]?.path ?? ''
        )
      } catch (cause) {
        if (active) setError(t('Disk listesi yüklenemedi: {error}', { error: getErrorMessage(cause) }))
      }
    }
    void loadLocations()
    return () => {
      active = false
    }
  }, [desktopAvailable])

  useEffect(() => {
    let active = true
    if (!selectedDisk) {
      setCachedSnapshot(null)
      setDashboardResult(null)
      return () => {
        active = false
      }
    }

    setCachedSnapshot(null)
    setDashboardResult(null)
    async function loadCachedScan() {
      const cacheKey = getDiskCacheKey(selectedDisk)
      const applySnapshot = async (snapshot: CachedDiskSnapshot, migrate: boolean) => {
        let stale = snapshot.isStale === true || !snapshot.folderState
        if (
          !stale &&
          snapshot.folderState &&
          typeof window.diskStorageAnalyzer?.probeFolderState === 'function'
        ) {
          try {
            const current = await window.diskStorageAnalyzer.probeFolderState(snapshot.result.rootPath)
            if (!active) return
            stale = hasDiskStorageFolderStateChanged(snapshot.folderState, current)
          } catch {
            stale = true
          }
        }
        if (!active) return
        const nextSnapshot: CachedDiskSnapshot = stale ? { ...snapshot, isStale: true } : snapshot
        setCachedSnapshot(nextSnapshot)
        setDashboardResult(nextSnapshot.result)
        if (migrate || (stale && snapshot.isStale !== true)) {
          void saveDiskStorageSnapshot(cacheKey, nextSnapshot).catch((error: unknown) => {
            if (migrate) console.warn('Eski disk tarama önbelleği taşınamadı.', error)
            else console.warn('Disk tarama önbelleği kaydedilemedi.', error)
          })
        }
      }

      try {
        const snapshot = await loadDiskStorageSnapshot(cacheKey)
        if (!active) return
        if (
          snapshot?.result.rootPath === selectedDisk &&
          snapshot.result.inventoryClassificationVersion === 3
        ) {
          await applySnapshot(snapshot, false)
          return
        }
      } catch {
        // Continue with the legacy localStorage cache when IndexedDB is unavailable.
      }

      try {
        const raw = window.localStorage.getItem(cacheKey)
        if (!raw) return
        const snapshot = JSON.parse(raw) as CachedDiskSnapshot
        if (
          snapshot.result.rootPath !== selectedDisk ||
          snapshot.result.inventoryClassificationVersion !== 3 ||
          !active
        ) return
        await applySnapshot(snapshot, true)
      } catch {
        if (active) {
          setCachedSnapshot(null)
          setDashboardResult(null)
        }
      }
    }

    void loadCachedScan()
    return () => {
      active = false
    }
  }, [selectedDisk])

  const selectedLocation = useMemo(
    () => locations.find((location) => location.path === selectedDisk) ?? null,
    [locations, selectedDisk]
  )
  const usedBytes =
    selectedLocation?.totalBytes !== null && selectedLocation?.totalBytes !== undefined
      ? Math.max(0, selectedLocation.totalBytes - (selectedLocation.freeBytes ?? 0))
      : 0
  const usedPercent =
    selectedLocation?.totalBytes && selectedLocation.totalBytes > 0
      ? Math.min(100, (usedBytes / selectedLocation.totalBytes) * 100)
      : 0

  useEffect(() => {
    async function checkForFolderChanges() {
      if (!selectedDisk || scanBusy || !cachedSnapshot) return
      if (cachedSnapshot.result.rootPath !== selectedDisk) return
      if (typeof window.diskStorageAnalyzer?.probeFolderState !== 'function') return
      if (!cachedSnapshot.folderState) return
      try {
        const current = await window.diskStorageAnalyzer.probeFolderState(
          cachedSnapshot.result.rootPath
        )
        if (selectedDiskRef.current !== selectedDisk) return
        if (
          cachedSnapshot.isStale !== true &&
          hasDiskStorageFolderStateChanged(cachedSnapshot.folderState, current)
        ) {
          const nextSnapshot: CachedDiskSnapshot = { ...cachedSnapshot, isStale: true }
          setCachedSnapshot(nextSnapshot)
          void saveDiskStorageSnapshot(
            getDiskCacheKey(cachedSnapshot.result.rootPath),
            nextSnapshot
          ).catch((error: unknown) => {
            console.warn('Disk tarama önbelleği kaydedilemedi.', error)
          })
        }
      } catch {
        // Ignore transient folder probes; the next focus or startup check retries.
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void checkForFolderChanges()
    }
    window.addEventListener('focus', checkForFolderChanges)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('focus', checkForFolderChanges)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [cachedSnapshot, scanBusy, selectedDisk])

  const selectedFolderScanned = Boolean(
    dashboardResult &&
    normalizeFolderPath(dashboardResult.rootPath) === normalizeFolderPath(selectedDisk)
  )

  const handleScanResult = useCallback((
    result: DiskStorageResult | null,
    fileSummaries?: StorageCategoryFileSummaries,
    modFolders?: DiskStorageScanSummary['modFolders'],
    isStale = false,
    scanMeta?: { scannedAt: number; folderState?: DiskStorageFolderState },
    localUpdate?: LocalRemovalUpdate | null
  ) => {
    setDashboardResult(result)
    if (!result) {
      setMessage('')
      setCachedSnapshot(null)
      return
    }
    if (isStale) {
      const snapshot =
        cachedSnapshot?.result.rootPath === result.rootPath
          ? { ...cachedSnapshot, result, isStale: true, lastLocalUpdate: undefined }
          : null
      if (snapshot) {
        setCachedSnapshot(snapshot)
        void saveDiskStorageSnapshot(getDiskCacheKey(result.rootPath), snapshot).catch(
          (error: unknown) => {
            console.warn('Yerel disk tarama sonucu önbelleğe kaydedilemedi.', error)
          }
        )
      }
      return
    }
    const resolvedFileSummaries = fileSummaries ?? (
      cachedSnapshot?.result.rootPath === result.rootPath
        ? cachedSnapshot.fileSummaries
        : undefined
    )
    const resolvedModFolders = modFolders ?? (
      cachedSnapshot?.result.rootPath === result.rootPath
        ? cachedSnapshot.modFolders
        : undefined
    )
    if (resolvedFileSummaries && resolvedModFolders) {
      const prior =
        cachedSnapshot &&
        normalizeFolderPath(cachedSnapshot.result.rootPath) === normalizeFolderPath(result.rootPath)
          ? cachedSnapshot
          : previousSnapshotRef.current &&
              normalizeFolderPath(previousSnapshotRef.current.result.rootPath) ===
                normalizeFolderPath(result.rootPath)
            ? previousSnapshotRef.current
            : null
      const nextScannedAt = scanMeta?.scannedAt ?? prior?.scannedAt ?? Date.now()
      const priorScannedAt = prior?.scannedAt ?? prior?.cachedAt ?? 0
      const isFreshFullScan =
        !localUpdate &&
        prior !== null &&
        scanMeta?.scannedAt !== undefined &&
        scanMeta.scannedAt > priorScannedAt
      const previousBaseline = isFreshFullScan && prior
        ? captureDiskStorageBaseline(prior.result, priorScannedAt || prior.cachedAt)
        : prior?.previousBaseline
      const snapshot: CachedDiskSnapshot = {
        result,
        fileSummaries: resolvedFileSummaries,
        modFolders: resolvedModFolders,
        cachedAt: Date.now(),
        scannedAt: nextScannedAt,
        folderState: scanMeta?.folderState ?? prior?.folderState,
        isStale: false,
        lastLocalUpdate:
          localUpdate === null
            ? undefined
            : localUpdate ?? cachedSnapshot?.lastLocalUpdate,
        previousBaseline
      }
      previousSnapshotRef.current = snapshot
      setCachedSnapshot(snapshot)
      void saveDiskStorageSnapshot(getDiskCacheKey(result.rootPath), snapshot).catch(
        (error: unknown) => {
          console.warn('Disk tarama önbelleği kaydedilemedi.', error)
        }
      )
    }
  }, [cachedSnapshot])

  const handleScanBusy = useCallback((busy: boolean) => setScanBusy(busy), [])
  const handlePreparingResults = useCallback(
    (preparing: boolean) => setPreparingResults(preparing),
    []
  )

  function handleSelectedDiskChange(nextDisk: string) {
    selectedDiskRef.current = nextDisk
    setSelectedDisk(nextDisk)
    setFolderResetKey((current) => current + 1)
    setDashboardResult(null)
    setCachedSnapshot(null)
    previousSnapshotRef.current = null
    setScanTrigger(0)
    setError('')
    setMessage('')
    setTempUndoId(null)
    void window.quickCleaner?.discardTempScan?.()?.catch(() => {})
  }

  async function handleChooseScanFolder() {
    setError('')
    try {
      const folder = await window.diskStorageAnalyzer?.chooseFolder()
      if (!folder) return
      handleSelectedDiskChange(folder)
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  async function handleTempCleanup() {
    const targetFolder = selectedDisk
    if (!targetFolder) return
    if (!selectedFolderScanned) {
      setError('')
      setMessage(t('Önce seçili klasörü tarayın.'))
      return
    }
    const activityId = 'temporary-cleanup'
    startActivity(activityId, t('Geçici dosyalar temizleniyor…'))
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const scan = await window.quickCleaner.scanTemp(targetFolder)
      if (selectedDiskRef.current !== targetFolder) {
        void window.quickCleaner.discardTempScan?.()?.catch(() => {})
        setMessage(t('Klasör değişti; temizlik iptal edildi.'))
        return
      }
      if (scan.fileCount === 0) {
        void window.quickCleaner.discardTempScan?.()?.catch(() => {})
        setMessage(t('Bu klasörde temizlenecek geçici dosya bulunamadı.'))
        return
      }
      const result: TempCleanResult = await window.quickCleaner.cleanTemp(scan.scanId)
      if (result.undoId) announceQuarantineChanged()
      setTempUndoId(result.undoId ?? null)
      if (
        result.status === 'completed' &&
        result.removedPaths &&
        result.removedPaths.length > 0 &&
        cachedSnapshot &&
        normalizeFolderPath(cachedSnapshot.result.rootPath) === normalizeFolderPath(targetFolder)
      ) {
        const applications = await window.uninstaller
          ?.listInstalledApplications()
          .then((response) => response.applications)
          .catch(() => [])
        const batchUpdate = removeDiskStoragePathsLocally(
          cachedSnapshot.result,
          result.removedPaths,
          applications
        )
        if (batchUpdate.removedNodes.length > 0 && batchUpdate.missedPaths.length === 0) {
          const nextFileSummaries = summarizeDiskStorageFiles(batchUpdate.result.children)
          const [probedState, driveSpace] = await Promise.all([
            window.diskStorageAnalyzer
              ?.probeFolderState?.(batchUpdate.result.rootPath)
              .catch(() => undefined),
            window.diskStorageAnalyzer
              ?.getDriveSpace?.(batchUpdate.result.rootPath)
              .catch(() => undefined)
          ])
          const syncedResult: DiskStorageResult = driveSpace
            ? {
                ...batchUpdate.result,
                driveTotalBytes: driveSpace.driveTotalBytes,
                driveFreeBytes: driveSpace.driveFreeBytes
              }
            : batchUpdate.result
          const localUpdate: LocalRemovalUpdate = {
            itemName: batchUpdate.removedNodes[0].name,
            itemCount: batchUpdate.removedNodes.length,
            sizeBytes: batchUpdate.removedNodes.reduce((sum, node) => sum + node.sizeBytes, 0),
            action: result.undoId ? 'quarantined' : 'deleted',
            updatedAt: Date.now()
          }
          const nextFolderState: DiskStorageFolderState | undefined = probedState
            ? {
                ...probedState,
                totalBytes: syncedResult.totalBytes,
                fileCount: syncedResult.fileCount,
                folderCount: syncedResult.folderCount
              }
            : cachedSnapshot.folderState
          if (selectedDiskRef.current === targetFolder) {
            handleScanResult(
              syncedResult,
              nextFileSummaries,
              cachedSnapshot.modFolders,
              false,
              {
                scannedAt: cachedSnapshot.scannedAt ?? cachedSnapshot.cachedAt,
                folderState: nextFolderState
              },
              localUpdate
            )
          }
        }
      }
      if (result.status === 'completed') void refreshLocations()
      if (result.deletedFiles > 0) {
        const toast =
          result.undoId
            ? t('{count} öğe karantinaya alındı ({size})', {
                count: result.deletedFiles,
                size: formatBytes(result.deletedBytes)
              })
            : t('{count} öğe silindi ({size})', {
                count: result.deletedFiles,
                size: formatBytes(result.deletedBytes)
              })
        announceToast(toast)
      }
      setMessage(
        result.status === 'cancelled'
          ? t('Temp temizliği iptal edildi.')
          : t('{count} temporary files cleaned · {size}', {
              count: result.deletedFiles,
              size: formatBytes(result.deletedBytes)
            })
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
      announceToast(t('Hata: {error}', { error: getErrorMessage(cause) }), 'error')
    } finally {
      endActivity(activityId)
      setQuickActionBusy(false)
    }
  }

  async function handleSafeCachesCleaned(result: SafeCacheCleanResult) {
    announceQuarantineChanged()
    if (result.undoId) setTempUndoId(result.undoId)
    if (result.cleanedPaths.length > 0 && cachedSnapshot) {
      const applications = await window.uninstaller
        ?.listInstalledApplications()
        .then((response) => response.applications)
        .catch(() => [])
      const batchUpdate = removeDiskStoragePathsLocally(
        cachedSnapshot.result,
        result.cleanedPaths,
        applications
      )
      if (batchUpdate.removedNodes.length > 0) {
        const nextFileSummaries = summarizeDiskStorageFiles(batchUpdate.result.children)
        const [probedState, driveSpace] = await Promise.all([
          window.diskStorageAnalyzer
            ?.probeFolderState?.(batchUpdate.result.rootPath)
            .catch(() => undefined),
          window.diskStorageAnalyzer
            ?.getDriveSpace?.(batchUpdate.result.rootPath)
            .catch(() => undefined)
        ])
        const syncedResult: DiskStorageResult = driveSpace
          ? {
              ...batchUpdate.result,
              driveTotalBytes: driveSpace.driveTotalBytes,
              driveFreeBytes: driveSpace.driveFreeBytes
            }
          : batchUpdate.result
        const localUpdate: LocalRemovalUpdate = {
          itemName: batchUpdate.removedNodes[0].name,
          itemCount: batchUpdate.removedNodes.length,
          sizeBytes: batchUpdate.removedNodes.reduce((sum, node) => sum + node.sizeBytes, 0),
          action: 'quarantined',
          updatedAt: Date.now()
        }
        const nextFolderState: DiskStorageFolderState | undefined = probedState
          ? {
              ...probedState,
              totalBytes: syncedResult.totalBytes,
              fileCount: syncedResult.fileCount,
              folderCount: syncedResult.folderCount
            }
          : cachedSnapshot.folderState
        if (selectedDiskRef.current === cachedSnapshot.result.rootPath) {
          handleScanResult(
            syncedResult,
            nextFileSummaries,
            cachedSnapshot.modFolders,
            false,
            {
              scannedAt: cachedSnapshot.scannedAt ?? cachedSnapshot.cachedAt,
              folderState: nextFolderState
            },
            localUpdate
          )
        }
      }
    }
    void refreshLocations()
    if (result.cleanedCount > 0) {
      const text = t('{count} öğe karantinaya alındı ({size})', {
        count: result.cleanedCount,
        size: formatBytes(result.cleanedBytes, settings.displaySizeUnit)
      })
      announceToast(text)
      setMessage(text)
    }
  }

  async function handleRecycleBin() {
    const activityId = 'recycle-bin-cleanup'
    startActivity(activityId, t('Çöp Kutusu boşaltılıyor…'))
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.quickCleaner.emptyRecycleBin()
      if (result === 'completed') {
        announceToast(t('Çöp Kutusu boşaltıldı.'))
        void refreshLocations()
      }
      setMessage(result === 'completed' ? t('Çöp Kutusu boşaltıldı.') : t('İşlem iptal edildi.'))
    } catch (cause) {
      setError(getErrorMessage(cause))
      announceToast(t('Hata: {error}', { error: getErrorMessage(cause) }), 'error')
    } finally {
      endActivity(activityId)
      setQuickActionBusy(false)
    }
  }

  async function handleUndoTempCleanup() {
    if (!tempUndoId) return
    const activityId = 'temporary-cleanup-restore'
    startActivity(activityId, t('Geri yükleniyor…'))
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.quickCleaner.undoTempCleanup(tempUndoId)
      announceQuarantineChanged()
      void refreshLocations()
      setTempUndoId(null)
      setMessage(
        t('{count} files restored.', { count: result.restoredFiles ?? 0 }) +
          (result.skippedFiles > 0
            ? ` ${t('{count} files could not be restored.', { count: result.skippedFiles })}`
            : '')
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      endActivity(activityId)
      setQuickActionBusy(false)
    }
  }

  function navigate(nextPage: AppPage) {
    setPage(nextPage)
    void refreshQuarantineSummary()
    if (nextPage !== 'dashboard') setScanTrigger(0)
  }

  function handleMoveToDrive(folderPath: string) {
    setPendingMigrationSourcePath(folderPath)
    navigate('migrator')
  }

  function handleOverviewApplicationContextAction(
    appId: string,
    action: Extract<NativeContextMenuAction, 'uninstall' | 'scan-leftovers'>
  ) {
    setPendingApplicationContextAction({
      requestId: ++contextActionSequence.current,
      appId,
      action
    })
    navigate('uninstaller')
  }

  function handleApplicationContextActionHandled(requestId: number) {
    setPendingApplicationContextAction((current) =>
      current?.requestId === requestId ? null : current
    )
  }

  async function updateSettings(nextSettings: AppSettings) {
    setSettingsBusy(true)
    setError('')
    try {
      const saved = await window.appSettings.update(nextSettings)
      setSettings(saved)
      setMessage(t('Ayarlar kaydedildi.'))
    } catch (cause) {
      setError(t('Ayarlar kaydedilemedi: {error}', { error: getErrorMessage(cause) }))
    } finally {
      setSettingsBusy(false)
    }
  }

  async function checkForUpdates() {
    try {
      await window.autoUpdater?.checkNow()
    } catch {
      setError(t('Güncellemeler denetlenemedi. Ağ bağlantınızı kontrol edip yeniden deneyin.'))
    }
  }

  async function downloadUpdate() {
    startActivity('update-download', t('Güncelleme indiriliyor: {percent}%', { percent: 0 }))
    try {
      await window.autoUpdater?.download()
    } catch {
      endActivity('update-download')
      setError(t('Güncelleme indirilemedi; otomatik olarak yeniden denenecek.'))
    } finally {
      try {
        const status = await window.autoUpdater?.getStatus()
        if (status?.phase === 'downloading' || status?.phase === 'retrying') {
          updateActivity(
            'update-download',
            status.phase === 'retrying'
              ? t('İndirme yeniden denenecek.')
              : t('Güncelleme indiriliyor: {percent}%', {
                  percent: Math.floor(status.percent ?? 0)
                })
          )
        } else {
          endActivity('update-download')
        }
      } catch {
        endActivity('update-download')
      }
    }
  }

  async function installUpdate() {
    try {
      await window.autoUpdater?.install()
    } catch {
      setError(t('Kurulum için devam eden tarama veya taşımanın bitmesini bekleyin.'))
    }
  }

  async function handleClearScanCache() {
    setSettingsBusy(true)
    setError('')
    setMessage('')
    try {
      await clearDiskStorageCache()
      setCachedSnapshot(null)
      previousSnapshotRef.current = null
      setDashboardResult(null)
      setCacheBytes(await estimateDiskStorageCacheBytes())
      setMessage(t('Disk tarama önbelleği temizlendi.'))
    } catch (cause) {
      setError(t('Tarama önbelleği temizlenemedi: {error}', { error: getErrorMessage(cause) }))
    } finally {
      setSettingsBusy(false)
    }
  }

  return (
    <>
    <main className="app-shell min-h-screen text-ink">
      <div className="app-content mx-auto w-full px-6 pb-24 pt-6">
        <header className="dashboard-header mb-4">
          <div className="header-primary-row flex min-w-0 items-center gap-4">
            <button className="brand-title" onClick={() => navigate('dashboard')}>
              Discans
            </button>
            <div className="header-divider" />
            <label className="sr-only" htmlFor="header-disk-select">
              {t('Disk seçin')}
            </label>
            <select
              id="header-disk-select"
              className="disk-select"
              value={selectedDisk}
              disabled={!desktopAvailable || scanBusy || locations.length === 0}
              onChange={(event) => handleSelectedDiskChange(event.target.value)}
            >
              {locations.length === 0 ? (
                <option value="">
                  {desktopAvailable ? t('Diskler aranıyor…') : t('Masaüstü uygulaması')}
                </option>
              ) : (
                locations.map((location) => (
                  <option key={location.path} value={location.path}>
                    {location.label}
                  </option>
                ))
              )}
              {selectedDisk &&
                !locations.some((location) => location.path === selectedDisk) && (
                  <option value={selectedDisk}>{selectedDisk}</option>
                )}
            </select>
            <button
              className="button-secondary quick-action"
              disabled={
                !desktopAvailable ||
                scanBusy ||
                page !== 'dashboard' ||
                !window.diskStorageAnalyzer?.chooseFolder
              }
              onClick={() => void handleChooseScanFolder()}
            >
              {t('Klasör Seç…')}
            </button>
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || !selectedDisk || scanBusy || page !== 'dashboard'}
              onClick={() => {
                setDashboardResult(null)
                setError('')
                setScanTrigger((current) => current + 1)
              }}
            >
              {scanBusy ? t('Taranıyor…') : dashboardResult ? t('Yeniden Tara') : t('Taramayı Başlat')}
            </button>
            {scanBusy && !preparingResults && (
              <span className="header-scan-indicator">{t('Taranıyor')}</span>
            )}
            {preparingResults && (
              <span className="header-preparing-indicator" role="status" aria-live="polite">
                <span className="loading-spinner" aria-hidden="true" />
                {t('Sonuçlar hazırlanıyor…')}
              </span>
            )}
            {!scanBusy && dashboardResult && (
              <span className="header-scan-summary">
                {dashboardResult.fileCount.toLocaleString(getIntlLocale())} {t('dosya')}
              </span>
            )}
            <a
              className="header-support-link"
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('→🎁Destek Olmak İçin Tıklayınız🎁←')}
            </a>
            <AutoUpdateWidget
              status={updateStatus}
              onDownload={() => void downloadUpdate()}
              onInstall={() => void installUpdate()}
            />
          </div>

          <div className={`header-actions${selectedLocation?.totalBytes ? ' has-storage' : ''}`}>
            {selectedLocation?.totalBytes ? (
              <div className="header-storage">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-muted">{t('Kullanılan alan')}</span>
                  <span className="font-semibold text-ink">
                          {usedPercent.toFixed(0)}% · {formatBytes(usedBytes, settings.displaySizeUnit)}
                  </span>
                </div>
                <div className="header-storage-track">
                  <div className="header-storage-fill" style={{ width: `${usedPercent}%` }} />
                </div>
                <p className="mt-1 text-right text-[10px] text-muted">
                  {t('{size} boş', { size: formatBytes(selectedLocation.freeBytes ?? 0, settings.displaySizeUnit) })}
                </p>
              </div>
            ) : null}
            <button
              className="button-secondary quick-action"
              disabled={
                !desktopAvailable || quickActionBusy || scanBusy || !selectedFolderScanned
              }
              title={
                selectedFolderScanned ? undefined : t('Önce seçili klasörü tarayın.')
              }
              onClick={() => void handleTempCleanup()}
            >
              {quickActionBusy ? t('İşleniyor…') : t('Geçici Dosyaları Temizle')}
            </button>
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || quickActionBusy || scanBusy}
              onClick={() => setSafeCachesOpen(true)}
            >
              {t('Güvenli Önbellekler')}
            </button>
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || quickActionBusy}
              onClick={() => void handleRecycleBin()}
            >
              {t('Çöp Kutusunu Boşalt')}
            </button>
          </div>
        </header>

        <nav className="top-navigation mb-6" aria-label={t('Ana gezinme')}>
          {([
            ['dashboard', t('Genel Bakış / Disk Analizi')],
            ['uninstaller', t('Uygulama Kaldırıcı')],
            ['quarantine', t('Karantina / Geri Alma')],
            ['migrator', t('Disk Taşıma')],
            ['settings', t('Ayarlar')]
          ] as const).map(([target, label]) => (
            <button
              key={target}
              className={`top-navigation-tab ${page === target ? 'is-active' : ''} ${
                target === 'quarantine' && quarantineCount > 0 ? 'has-quarantine' : ''
              }`}
              aria-current={page === target ? 'page' : undefined}
              aria-label={
                target === 'quarantine' && quarantineCount > 0
                  ? t('{label}: {count} records, {size}', {
                      label,
                      count: quarantineCount,
                      size: formatQuarantineBytes(quarantineBytes, settings.displaySizeUnit)
                    })
                  : label
              }
              onClick={() => navigate(target)}
            >
              {label}
              {target === 'quarantine' && quarantineCount > 0 && (
                <span className="quarantine-nav-summary">
                  {quarantineCount} · {formatQuarantineBytes(
                    quarantineBytes,
                    settings.displaySizeUnit
                  )}
                </span>
              )}
            </button>
          ))}
          <div className="ml-auto flex shrink-0 items-center gap-3 pl-2">
            <span className="nav-developer-credit">{t('Developed by Onoz12')}</span>
            <a
              className="header-github-link"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('GitHub: Onoz12/Discans')}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 fill-current">
                <path d="M12 .9a11.1 11.1 0 0 0-3.51 21.63c.56.1.76-.24.76-.54v-2.1c-3.1.68-3.76-1.32-3.76-1.32-.5-1.3-1.24-1.65-1.24-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 .1.75 2.67 3.64 1.9.1-.73.39-1.22.7-1.5-2.48-.28-5.09-1.24-5.09-5.52 0-1.22.44-2.22 1.16-3-.12-.28-.5-1.42.11-2.96 0 0 .95-.3 3.06 1.15a10.64 10.64 0 0 1 5.57 0c2.12-1.45 3.06-1.15 3.06-1.15.61 1.54.23 2.68.11 2.96.72.78 1.16 1.78 1.16 3 0 4.29-2.62 5.24-5.11 5.51.4.35.75 1.02.75 2.06v3.05c0 .3.2.65.77.54A11.1 11.1 0 0 0 12 .9Z" />
              </svg>
              Onoz12/Discans
            </a>
          </div>
        </nav>

        {error && (
          <div className="mb-4 flex items-start justify-between gap-4 rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
            <button aria-label={t('Uyarıyı kapat')} onClick={() => setError('')}>×</button>
          </div>
        )}
        {message && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-accent/20 bg-accent/5 px-4 py-3 text-sm text-accent" role="status">
            <span>{message}</span>
            {tempUndoId && (
              <button
                className="button-secondary shrink-0"
                disabled={quickActionBusy}
                onClick={() => void handleUndoTempCleanup()}
              >
                {t('Geri Al')}
              </button>
            )}
          </div>
        )}

        {page === 'dashboard' ? (
          <ModuleErrorBoundary key="dashboard"           moduleName={t('Ana Sayfa')}>
            <DiskStorageAnalyzerView
              key={`${selectedDisk}:${folderResetKey}`}
              selectedPath={selectedDisk}
              scanTrigger={scanTrigger}
              cachedSnapshot={cachedSnapshot}
              settings={settings}
              onResult={handleScanResult}
              onRefreshLocations={refreshLocations}
              onBusyChange={handleScanBusy}
              onPreparingChange={handlePreparingResults}
              onSettingsChange={(nextSettings) => void updateSettings(nextSettings)}
              onApplicationMenuAction={handleOverviewApplicationContextAction}
              onMoveToDrive={handleMoveToDrive}
            />
          </ModuleErrorBoundary>
        ) : page === 'uninstaller' ? (
          <ModuleErrorBoundary key="uninstaller" moduleName={t('Uygulama Kaldırıcı')}>
            <UninstallerSection
              defaultScanDepth={settings.defaultLeftoverScanDepth}
              preferQuarantine={settings.preferQuarantine}
              sizeUnit={settings.displaySizeUnit}
              sortOrder={settings.listSortOrder}
              contextMenuAction={pendingApplicationContextAction}
              onContextMenuActionHandled={handleApplicationContextActionHandled}
              onSortOrderChange={(listSortOrder) =>
                void updateSettings({ ...settings, listSortOrder })
              }
              onMoveToDrive={handleMoveToDrive}
            />
          </ModuleErrorBoundary>
        ) : page === 'quarantine' ? (
          <ModuleErrorBoundary key="quarantine" moduleName={t('Karantina')}>
            <QuarantineSection
              retentionDays={settings.quarantineRetentionDays}
              sizeUnit={settings.displaySizeUnit}
            />
          </ModuleErrorBoundary>
        ) : page === 'migrator' ? (
          <ModuleErrorBoundary key="migrator" moduleName={t('Disk Migrator')}>
            <MigratorSection
              initialSourcePath={pendingMigrationSourcePath}
              onConsumeInitialSourcePath={() => setPendingMigrationSourcePath(null)}
              scanResult={dashboardResult}
              sizeUnit={settings.displaySizeUnit}
            />
          </ModuleErrorBoundary>
        ) : (
          <SettingsSection
            settings={settings}
            cacheBytes={cacheBytes}
            cacheLoading={cacheLoading}
            busy={settingsBusy}
            updateStatus={updateStatus}
            onLanguageChange={(locale) => {
              try {
                setLocale(locale)
              } catch (cause) {
                setError(t('Dil tercihi kaydedilemedi: {error}', { error: getErrorMessage(cause) }))
              }
            }}
            onUpdate={(nextSettings) => void updateSettings(nextSettings)}
            onClearCache={() => void handleClearScanCache()}
            onCheckUpdates={() => void checkForUpdates()}
          />
        )}
      </div>
    </main>
    {safeCachesOpen && (
      <SafeCacheCleanerModal
        sizeUnit={settings.displaySizeUnit}
        onClose={() => setSafeCachesOpen(false)}
        onCleaned={(result) => void handleSafeCachesCleaned(result)}
      />
    )}
    <FeedbackWidget />
    <ActivityIndicator />
    {toasts.length > 0 && (
      <div className="fixed bottom-5 right-5 z-[100] flex w-[min(24rem,calc(100vw-2.5rem))] flex-col gap-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`rounded-xl border px-4 py-3 text-sm shadow-xl ${
              toast.kind === 'error'
                ? 'border-red-400/30 bg-[#241517] text-red-200'
                : 'border-accent/30 bg-panel text-ink'
            }`}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
          >
            {toast.message}
          </div>
        ))}
      </div>
    )}
    </>
  )
}
