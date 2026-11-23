import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DiskStorageLocation,
  DiskStorageResult,
  DiskStorageScanSummary
} from '../../shared/disk-storage-analyzer'
import type { TempCleanResult } from '../../shared/quick-cleaner'
import DiskStorageAnalyzerView from './DiskStorageAnalyzerView'
import MigratorSection from './MigratorSection'
import ModuleErrorBoundary from './ModuleErrorBoundary'

type AppPage = 'dashboard' | 'settings' | 'migrator'

interface CachedDiskSnapshot {
  result: DiskStorageResult
  fileSummaries: DiskStorageScanSummary['fileSummaries']
  modFolders: DiskStorageScanSummary['modFolders']
  cachedAt: number
}

function getDiskCacheKey(diskPath: string): string {
  return `discans:last-disk-scan:${diskPath.toLocaleLowerCase('en-US')}`
}

function formatBytes(bytes: number): string {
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
  const [drawerOpen, setDrawerOpen] = useState(false)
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
  const [autoScan, setAutoScan] = useState(true)
  const lastAutoScanDisk = useRef<string | null>(null)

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
    if (!selectedDisk) {
      setCachedSnapshot(null)
      setDashboardResult(null)
      return
    }
    try {
      const raw = window.localStorage.getItem(getDiskCacheKey(selectedDisk))
      if (!raw) {
        setCachedSnapshot(null)
        setDashboardResult(null)
        return
      }
      const snapshot = JSON.parse(raw) as CachedDiskSnapshot
      if (snapshot.result.rootPath !== selectedDisk) {
        setCachedSnapshot(null)
        setDashboardResult(null)
        return
      }
      setCachedSnapshot(snapshot)
      setDashboardResult(snapshot.result)
    } catch {
      setCachedSnapshot(null)
      setDashboardResult(null)
    }
  }, [selectedDisk])

  useEffect(() => {
    if (!selectedDisk || !autoScan) {
      if (!autoScan) lastAutoScanDisk.current = null
      return
    }
    if (lastAutoScanDisk.current === selectedDisk) return
    lastAutoScanDisk.current = selectedDisk
    try {
      const raw = window.localStorage.getItem(getDiskCacheKey(selectedDisk))
      if (raw) {
        const snapshot = JSON.parse(raw) as CachedDiskSnapshot
        if (snapshot.result.rootPath === selectedDisk) {
          setCachedSnapshot(snapshot)
          setDashboardResult(snapshot.result)
          return
        }
      }
    } catch {
      // Missing or invalid cache falls through to an explicitly allowed full scan.
    }
    setScanTrigger((current) => current + 1)
  }, [selectedDisk, autoScan])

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

  const handleScanResult = useCallback((result: DiskStorageResult | null) => {
    setDashboardResult(result)
    if (!result) setMessage('')
  }, [])

  const handleScanBusy = useCallback((busy: boolean) => setScanBusy(busy), [])

  async function handleTempCleanup() {
    setQuickActionBusy(true)
    setError('')
    setMessage('')
    try {
      const scan = await window.quickCleaner.scanTemp()
      const result: TempCleanResult = await window.quickCleaner.cleanTemp(scan.scanId)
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
    setDrawerOpen(false)
  }

  return (
    <main className="app-shell min-h-screen text-ink">
      <div className="mx-auto max-w-[1440px] px-8 py-6">
        <header className="dashboard-header mb-6">
          <div className="flex min-w-0 items-center gap-4">
            <button
              className={`hamburger-button ${drawerOpen ? 'is-open' : ''}`}
              aria-label={drawerOpen ? 'Menüyü kapat' : 'Menüyü aç'}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((open) => !open)}
            >
              <span />
              <span />
              <span />
            </button>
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
              disabled={!desktopAvailable || !selectedDisk || scanBusy}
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
          </div>

          <div className="header-actions">
            {selectedLocation?.totalBytes ? (
              <div className="header-storage">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-muted">Kullanılan alan</span>
                  <span className="font-semibold text-ink">
                    {usedPercent.toFixed(0)}% · {formatBytes(usedBytes)}
                  </span>
                </div>
                <div className="header-storage-track">
                  <div className="header-storage-fill" style={{ width: `${usedPercent}%` }} />
                </div>
                <p className="mt-1 text-right text-[10px] text-muted">
                  {formatBytes(selectedLocation.freeBytes ?? 0)} boş
                </p>
              </div>
            ) : null}
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || quickActionBusy}
              onClick={() => void handleTempCleanup()}
            >
              {quickActionBusy ? 'İşleniyor…' : 'Temp Temizliği'}
            </button>
            <button
              className="button-secondary quick-action"
              disabled={!desktopAvailable || quickActionBusy}
              onClick={() => void handleRecycleBin()}
            >
              Çöp Kutusu Boşaltma
            </button>
          </div>
        </header>

        {drawerOpen && (
          <>
            <button
              className="drawer-backdrop"
              aria-label="Menüyü kapat"
              onClick={() => setDrawerOpen(false)}
            />
            <aside className="app-drawer" aria-label="Ana menü">
              <div className="mb-6 flex items-center justify-between">
                <span className="text-lg font-semibold text-accent">Discans</span>
                <button className="drawer-close" aria-label="Menüyü kapat" onClick={() => setDrawerOpen(false)}>
                  ×
                </button>
              </div>
              <button
                className={`drawer-link ${page === 'dashboard' ? 'is-active' : ''}`}
                onClick={() => navigate('dashboard')}
              >
                <span aria-hidden="true">⌂</span> Ana Sayfa
              </button>
              <button
                className={`drawer-link ${page === 'settings' ? 'is-active' : ''}`}
                onClick={() => navigate('settings')}
              >
                <span aria-hidden="true">⚙</span> Ayarlar
              </button>
              <button
                className={`drawer-link ${page === 'migrator' ? 'is-active' : ''}`}
                onClick={() => navigate('migrator')}
              >
                <span aria-hidden="true">↗</span> Disk Migrator
              </button>
              <p className="mt-auto border-t border-white/10 pt-5 text-xs leading-5 text-muted">
                Disk taraması salt okunurdur. Temizlik ve taşıma işlemleri ayrıca onay ister.
              </p>
            </aside>
          </>
        )}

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
              onResult={handleScanResult}
              onBusyChange={handleScanBusy}
            />
          </ModuleErrorBoundary>
        ) : page === 'migrator' ? (
          <ModuleErrorBoundary key="migrator" moduleName="Disk Migrator">
            <MigratorSection />
          </ModuleErrorBoundary>
        ) : (
          <section className="settings-page">
            <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">Tercihler</p>
            <h1 className="text-4xl font-semibold tracking-tight">Ayarlar</h1>
            <article className="mt-6 max-w-2xl rounded-2xl border border-white/10 bg-panel p-6">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  className="mt-1 accent-lime-400"
                  checked={autoScan}
                  onChange={(event) => setAutoScan(event.target.checked)}
                />
                <span>
                  <span className="block text-sm font-semibold">Disk seçildiğinde otomatik tara</span>
                  <span className="mt-1 block text-xs leading-5 text-muted">
                    Kapalıyken disk seçimi yalnızca üst bardaki alan göstergesini değiştirir.
                  </span>
                </span>
              </label>
              <p className="mt-5 border-t border-white/10 pt-4 text-xs leading-5 text-muted">
                Korunan Windows sistem klasörleri ve erişilemeyen öğeler taramaya dahil edilmez.
                Tarama sınırlandırılmaz; tamamlanma süresi diskteki dosya sayısına bağlıdır.
              </p>
            </article>
          </section>
        )}
      </div>
    </main>
  )
}
