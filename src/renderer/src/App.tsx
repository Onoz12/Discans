import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  DiskStorageLocation,
  DiskStorageResult,
  DiskStorageScanSummary,
  StorageCategoryFileSummaries
} from '../../shared/disk-storage-analyzer'
import type { TempCleanResult } from '../../shared/quick-cleaner'
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../../shared/app-settings'
import DiskStorageAnalyzerView from './DiskStorageAnalyzerView'
import {
  clearDiskStorageCache,
  estimateDiskStorageCacheBytes,
  loadDiskStorageSnapshot,
  saveDiskStorageSnapshot,
  type CachedDiskSnapshot
} from './disk-storage-cache'
import MigratorSection from './MigratorSection'
import ModuleErrorBoundary from './ModuleErrorBoundary'
import UninstallerSection from './UninstallerSection'
import QuarantineSection from './QuarantineSection'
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
  return error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu.'
}

export default function App() {
  const desktopAvailable =
    typeof window !== 'undefined' &&
    typeof window.diskStorageAnalyzer?.listLocations === 'function' &&
    typeof window.diskStorageAnalyzer?.scan === 'function'
  const [page, setPage] = useState<AppPage>('dashboard')
  const [locations, setLocations] = useState<DiskStorageLocation[]>([])
  const [selectedDisk, setSelectedDisk] = useState('')
  const [scanTrigger, setScanTrigger] = useState(0)
  const [scanBusy, setScanBusy] = useState(false)
  const [dashboardResult, setDashboardResult] = useState<DiskStorageResult | null>(null)
  const [cachedSnapshot, setCachedSnapshot] = useState<CachedDiskSnapshot | null>(null)
  const [quickActionBusy, setQuickActionBusy] = useState(false)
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
  const contextActionSequence = useRef(0)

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
        current.startsWith('Karantina özeti yüklenemedi:') ? '' : current
      )
    } catch (cause) {
      setError(`Karantina özeti yüklenemedi: ${getErrorMessage(cause)}`)
    }
  }, [])

  useEffect(() => {
    let active = true
    void window.appSettings.get().then((value) => {
      if (active) setSettings(value)
    }).catch((cause: unknown) => {
      if (active) setError(`Ayarlar yüklenemedi: ${getErrorMessage(cause)}`)
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const refresh = () => void refreshQuarantineSummary()
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener(QUARANTINE_CHANGED_EVENT, refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener(QUARANTINE_CHANGED_EVENT, refresh)
    }
  }, [refreshQuarantineSummary])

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
        if (active) setError(`Disk listesi yüklenemedi: ${getErrorMessage(cause)}`)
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
      try {
        const snapshot = await loadDiskStorageSnapshot(cacheKey)
        if (!active) return
        if (snapshot?.result.rootPath === selectedDisk) {
          setCachedSnapshot(snapshot)
          setDashboardResult(snapshot.result)
          return
        }
      } catch {
        // Continue with the legacy localStorage cache when IndexedDB is unavailable.
      }

      try {
        const raw = window.localStorage.getItem(cacheKey)
        if (!raw) return
        const snapshot = JSON.parse(raw) as CachedDiskSnapshot
        if (snapshot.result.rootPath !== selectedDisk || !active) return
        setCachedSnapshot(null)
        setCachedSnapshot(snapshot)
        setDashboardResult(snapshot.result)
        void saveDiskStorageSnapshot(cacheKey, snapshot).catch((error: unknown) => {
          console.warn('Eski disk tarama önbelleği taşınamadı.', error)
        })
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

  const handleScanResult = useCallback((
    result: DiskStorageResult | null,
    fileSummaries?: StorageCategoryFileSummaries,
    modFolders?: DiskStorageScanSummary['modFolders']
  ) => {
    setDashboardResult(result)
    if (!result) {
      setMessage('')
      setCachedSnapshot(null)
      return
    }
    if (fileSummaries && modFolders) {
      const snapshot: CachedDiskSnapshot = {
        result,
        fileSummaries,
        modFolders,
        cachedAt: Date.now()
      }
      setCachedSnapshot(snapshot)
      void saveDiskStorageSnapshot(getDiskCacheKey(result.rootPath), snapshot).catch(
        (error: unknown) => {
          console.warn('Disk tarama önbelleği kaydedilemedi.', error)
        }
      )
    }
  }, [])

  const handleScanBusy = useCallback((busy: boolean) => setScanBusy(busy), [])

  async function handleTempCleanup() {
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const scan = await window.quickCleaner.scanTemp()
      const result: TempCleanResult = await window.quickCleaner.cleanTemp(scan.scanId)
      if (result.undoId) announceQuarantineChanged()
      setTempUndoId(result.undoId ?? null)
      setMessage(
        result.status === 'cancelled'
          ? 'Temp temizliği iptal edildi.'
          : `${result.deletedFiles} geçici dosya temizlendi · ${formatBytes(result.deletedBytes)}`
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setQuickActionBusy(false)
    }
  }

  async function handleRecycleBin() {
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.quickCleaner.emptyRecycleBin()
      setMessage(result === 'completed' ? 'Çöp Kutusu boşaltıldı.' : 'İşlem iptal edildi.')
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setQuickActionBusy(false)
    }
  }

  async function handleUndoTempCleanup() {
    if (!tempUndoId) return
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.quickCleaner.undoTempCleanup(tempUndoId)
      announceQuarantineChanged()
      setTempUndoId(null)
      setMessage(
        `${result.restoredFiles ?? 0} dosya geri alındı.${
          result.skippedFiles > 0 ? ` ${result.skippedFiles} dosya geri alınamadı.` : ''
        }`
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setQuickActionBusy(false)
    }
  }

  function navigate(nextPage: AppPage) {
    setPage(nextPage)
    void refreshQuarantineSummary()
    if (nextPage !== 'dashboard') setScanTrigger(0)
  }

  async function updateSettings(nextSettings: AppSettings) {
    setSettingsBusy(true)
    setError('')
    try {
      const saved = await window.appSettings.update(nextSettings)
      setSettings(saved)
      setMessage('Ayarlar kaydedildi.')
    } catch (cause) {
      setError(`Ayarlar kaydedilemedi: ${getErrorMessage(cause)}`)
    } finally {
      setSettingsBusy(false)
    }
  }

  async function handleClearScanCache() {
    setSettingsBusy(true)
    setError('')
    setMessage('')
    try {
      await clearDiskStorageCache()
      setCachedSnapshot(null)
      setDashboardResult(null)
      setCacheBytes(await estimateDiskStorageCacheBytes())
      setMessage('Disk tarama önbelleği temizlendi.')
    } catch (cause) {
      setError(`Tarama önbelleği temizlenemedi: ${getErrorMessage(cause)}`)
    } finally {
      setSettingsBusy(false)
    }
  }

  return (
    <main className="app-shell min-h-screen text-ink">
      <div className="app-content mx-auto w-full px-6 py-6">
        <header className="dashboard-header mb-4">
          <div className="header-primary-row flex min-w-0 items-center gap-4">
            <button className="brand-title" onClick={() => navigate('dashboard')}>
              Discans
            </button>
            <div className="header-divider" />
            <label className="sr-only" htmlFor="header-disk-select">
              Disk seçin
            </label>
            <select
              id="header-disk-select"
              className="disk-select"
              value={selectedDisk}
              disabled={!desktopAvailable || scanBusy || locations.length === 0}
              onChange={(event) => {
                setSelectedDisk(event.target.value)
                setDashboardResult(null)
                setCachedSnapshot(null)
                setScanTrigger(0)
                setError('')
              }}
            >
              {locations.length === 0 ? (
                <option value="">
                  {desktopAvailable ? 'Diskler aranıyor…' : 'Masaüstü uygulaması'}
                </option>
              ) : (
                locations.map((location) => (
                  <option key={location.path} value={location.path}>
                    {location.label}
                  </option>
                ))
              )}
            </select>
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || !selectedDisk || scanBusy || page !== 'dashboard'}
              onClick={() => {
                setDashboardResult(null)
                setError('')
                setScanTrigger((current) => current + 1)
              }}
            >
              {scanBusy ? 'Taranıyor…' : dashboardResult ? 'Yeniden Tara' : 'Taramayı Başlat'}
            </button>
            {scanBusy && <span className="header-scan-indicator">Taranıyor</span>}
            {!scanBusy && dashboardResult && (
              <span className="header-scan-summary">
                {dashboardResult.fileCount.toLocaleString('tr-TR')} dosya
              </span>
            )}
            <a
              className="header-support-link"
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              →🎁Destek Olmak İçin Tıklayınız🎁←
            </a>
          </div>

          <div className="header-actions">
            {selectedLocation?.totalBytes ? (
              <div className="header-storage">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-muted">Kullanılan alan</span>
                  <span className="font-semibold text-ink">
                          {usedPercent.toFixed(0)}% · {formatBytes(usedBytes, settings.displaySizeUnit)}
                  </span>
                </div>
                <div className="header-storage-track">
                  <div className="header-storage-fill" style={{ width: `${usedPercent}%` }} />
                </div>
                <p className="mt-1 text-right text-[10px] text-muted">
                  {formatBytes(selectedLocation.freeBytes ?? 0, settings.displaySizeUnit)} boş
                </p>
              </div>
            ) : null}
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || quickActionBusy}
              onClick={() => void handleTempCleanup()}
            >
              {quickActionBusy ? 'İşleniyor…' : 'Geçici Dosyaları Temizle'}
            </button>
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || quickActionBusy}
              onClick={() => void handleRecycleBin()}
            >
              Çöp Kutusunu Boşalt
            </button>
          </div>
        </header>

        <nav className="top-navigation mb-6" aria-label="Ana gezinme">
          {([
            ['dashboard', 'Genel Bakış / Disk Analizi'],
            ['uninstaller', 'Uygulama Kaldırıcı'],
            ['quarantine', 'Karantina / Geri Alma'],
            ['migrator', 'Disk Taşıma'],
            ['settings', 'Ayarlar']
          ] as const).map(([target, label]) => (
            <button
              key={target}
              className={`top-navigation-tab ${page === target ? 'is-active' : ''} ${
                target === 'quarantine' && quarantineCount > 0 ? 'has-quarantine' : ''
              }`}
              aria-current={page === target ? 'page' : undefined}
              aria-label={
                target === 'quarantine' && quarantineCount > 0
                  ? `${label}: ${quarantineCount} kayıt, ${formatQuarantineBytes(
                      quarantineBytes,
                      settings.displaySizeUnit
                    )}`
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
            <span className="nav-developer-credit">Developed by Hecapra</span>
            <a
              className="header-github-link"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="GitHub: github/discans"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 fill-current">
                <path d="M12 .9a11.1 11.1 0 0 0-3.51 21.63c.56.1.76-.24.76-.54v-2.1c-3.1.68-3.76-1.32-3.76-1.32-.5-1.3-1.24-1.65-1.24-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 .1.75 2.67 3.64 1.9.1-.73.39-1.22.7-1.5-2.48-.28-5.09-1.24-5.09-5.52 0-1.22.44-2.22 1.16-3-.12-.28-.5-1.42.11-2.96 0 0 .95-.3 3.06 1.15a10.64 10.64 0 0 1 5.57 0c2.12-1.45 3.06-1.15 3.06-1.15.61 1.54.23 2.68.11 2.96.72.78 1.16 1.78 1.16 3 0 4.29-2.62 5.24-5.11 5.51.4.35.75 1.02.75 2.06v3.05c0 .3.2.65.77.54A11.1 11.1 0 0 0 12 .9Z" />
              </svg>
              github/discans
            </a>
          </div>
        </nav>

        {error && (
          <div className="mb-4 flex items-start justify-between gap-4 rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300" role="alert">
            <span>{error}</span>
            <button aria-label="Uyarıyı kapat" onClick={() => setError('')}>×</button>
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
                Geri Al
              </button>
            )}
          </div>
        )}

        {page === 'dashboard' ? (
          <ModuleErrorBoundary key="dashboard" moduleName="Ana Sayfa">
            <DiskStorageAnalyzerView
              selectedPath={selectedDisk}
              scanTrigger={scanTrigger}
              cachedSnapshot={cachedSnapshot}
              settings={settings}
              onResult={handleScanResult}
              onBusyChange={handleScanBusy}
            />
          </ModuleErrorBoundary>
        ) : page === 'uninstaller' ? (
          <ModuleErrorBoundary key="uninstaller" moduleName="Uygulama Kaldırıcı">
            <UninstallerSection
              defaultScanDepth={settings.defaultLeftoverScanDepth}
              preferQuarantine={settings.preferQuarantine}
              sizeUnit={settings.displaySizeUnit}
            />
          </ModuleErrorBoundary>
        ) : page === 'quarantine' ? (
          <ModuleErrorBoundary key="quarantine" moduleName="Karantina">
            <QuarantineSection
              retentionDays={settings.quarantineRetentionDays}
              sizeUnit={settings.displaySizeUnit}
            />
          </ModuleErrorBoundary>
        ) : page === 'migrator' ? (
          <ModuleErrorBoundary key="migrator" moduleName="Disk Migrator">
            <MigratorSection />
          </ModuleErrorBoundary>
        ) : (
          <SettingsSection
            settings={settings}
            cacheBytes={cacheBytes}
            busy={settingsBusy}
            onUpdate={(nextSettings) => void updateSettings(nextSettings)}
            onClearCache={() => void handleClearScanCache()}
          />
        )}
      </div>
    </main>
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
