import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  DiskStorageNode,
  DiskStorageProgress,
  DiskStorageResult,
  DiskStorageScanSummary,
  StorageCategoryFileSummaries
} from '../../shared/disk-storage-analyzer'
import type { InstalledApplication } from '../../shared/uninstaller'
import DesktopOnlyNotice from './DesktopOnlyNotice'
import UninstallerSection from './UninstallerSection'

const DIRECTORY_PAGE_SIZE = 200

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—'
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

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'Hesaplanıyor…'
  if (seconds < 60) return `${Math.ceil(seconds)} sn`
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `${minutes} dk`
  return `${Math.floor(minutes / 60)} sa ${minutes % 60} dk`
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu.'
}

function getDiskCacheKey(diskPath: string): string {
  return `discans:last-disk-scan:${diskPath.toLocaleLowerCase('en-US')}`
}

interface DiskStorageAnalyzerViewProps {
  selectedPath: string
  scanTrigger: number
  cachedSnapshot?: {
    result: DiskStorageResult
    fileSummaries: DiskStorageScanSummary['fileSummaries']
    modFolders: DiskStorageScanSummary['modFolders']
    cachedAt: number
  } | null
  onResult: (result: DiskStorageResult | null) => void
  onBusyChange: (busy: boolean) => void
}

export default function DiskStorageAnalyzerView({
  selectedPath,
  scanTrigger,
  cachedSnapshot,
  onResult,
  onBusyChange
}: DiskStorageAnalyzerViewProps) {
  const desktopAvailable =
    typeof window !== 'undefined' &&
    typeof window.diskStorageAnalyzer?.listLocations === 'function' &&
    typeof window.diskStorageAnalyzer?.scan === 'function' &&
    typeof window.diskStorageAnalyzer?.onProgress === 'function'
  const [result, setResult] = useState<DiskStorageResult | null>(null)
  const [fileSummaries, setFileSummaries] = useState<StorageCategoryFileSummaries | null>(null)
  const [modFolders, setModFolders] = useState<DiskStorageScanSummary['modFolders']>([])
  const [applications, setApplications] = useState<InstalledApplication[]>([])
  const [ancestors, setAncestors] = useState<DiskStorageNode[]>([])
  const [listingPage, setListingPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [scanProgress, setScanProgress] = useState<
    (DiskStorageProgress & { status: 'scanning' | 'completed'; percent: number | null }) | null
  >(null)
  const requestId = useRef(0)
  const lastStartedScan = useRef<string | null>(null)

  useEffect(() => {
    if (!cachedSnapshot || cachedSnapshot.result.rootPath !== selectedPath) return
    setResult(cachedSnapshot.result)
    setFileSummaries(cachedSnapshot.fileSummaries)
    setModFolders(cachedSnapshot.modFolders)
    onResult(cachedSnapshot.result)
  }, [cachedSnapshot, selectedPath, onResult])

  useEffect(() => {
    let active = true
    const unsubscribe = desktopAvailable
      ? window.diskStorageAnalyzer?.onProgress((progress) => {
          if (active) setScanProgress({ ...progress, status: 'scanning', percent: null })
        })
      : undefined

    async function loadApplications() {
      if (!desktopAvailable) {
        return
      }
      try {
        const inventory = await window.uninstaller.listInstalledApplications()
        if (!active) return
        setApplications(inventory.applications)
      } catch (cause) {
        if (active) setError(`Yüklü uygulamalar listelenemedi: ${getErrorMessage(cause)}`)
      }
    }
    void loadApplications()

    return () => {
      active = false
      unsubscribe?.()
    }
  }, [desktopAvailable])

  useEffect(() => {
    if (!selectedPath || scanTrigger === 0) return
    const scanKey = `${selectedPath}\0${scanTrigger}`
    if (lastStartedScan.current === scanKey) return
    lastStartedScan.current = scanKey
    void handleScan()
  }, [selectedPath, scanTrigger])

  async function handleScan() {
    if (!selectedPath) return
    const activeRequest = ++requestId.current
    setBusy(true)
    setPaused(false)
    onBusyChange(true)
    setResult(null)
    setFileSummaries(null)
    setModFolders([])
    onResult(null)
    setError('')
    setAncestors([])
    setListingPage(0)
    setScanProgress({
      scannedEntries: 0,
      scannedFiles: 0,
      scannedBytes: 0,
      currentPath: selectedPath,
      estimatedTotalBytes: null,
      startedAt: Date.now(),
      status: 'scanning',
      percent: null
    })
    try {
      const api = window.diskStorageAnalyzer
      if (!api || typeof api.scan !== 'function') {
        throw new Error('Disk tarama IPC bağlantısı yüklenemedi.')
      }
      const scanSummary: DiskStorageScanSummary = await api.scan(selectedPath)
      let scanResult: DiskStorageResult
      try {
        if (activeRequest !== requestId.current) return
        const nodesByPath = new Map<string, DiskStorageNode>()
        const chunkSize = 8192
        for (let offset = 0; offset < scanSummary.nodeCount; offset += chunkSize) {
          const records = await api.getResultChunk(
            scanSummary.scanId,
            offset,
            Math.min(chunkSize, scanSummary.nodeCount - offset)
          )
          for (const { parentPath, ...record } of records) {
            const node: DiskStorageNode = { ...record, children: [] }
            nodesByPath.set(node.path, node)
            if (parentPath !== null) {
              const parent = nodesByPath.get(parentPath)
              if (!parent) {
                throw new Error('Tarama sonucu parçaları beklenmeyen sırada alındı.')
              }
              parent.children.push(node)
            }
          }

        }
        const rootNode = nodesByPath.get(scanSummary.rootPath)
        if (!rootNode || nodesByPath.size !== scanSummary.nodeCount) {
          throw new Error('Tarama sonucu eksik alındı. Lütfen yeniden tarayın.')
        }
        const { scanId: _scanId, nodeCount: _nodeCount, ...resultSummary } = scanSummary
        scanResult = { ...resultSummary, children: rootNode.children }
      } finally {
        await api.releaseResult(scanSummary.scanId)
      }
      if (activeRequest !== requestId.current) return
      setResult(scanResult)
      setFileSummaries(scanSummary.fileSummaries)
      setModFolders(scanSummary.modFolders)
      onResult(scanResult)
      try {
        const cacheResult: DiskStorageResult = {
          ...scanResult,
          children: scanResult.children.slice(0, 200)
        }
        window.localStorage.setItem(
          getDiskCacheKey(scanResult.rootPath),
          JSON.stringify({
            result: cacheResult,
            fileSummaries: scanSummary.fileSummaries,
            modFolders: scanSummary.modFolders,
            cachedAt: Date.now()
          })
        )
      } catch {
        // Storage quota or privacy mode should not invalidate a successful scan.
      }
      setScanProgress({
        scannedEntries: scanResult.fileCount + scanResult.folderCount,
        scannedFiles: scanResult.fileCount,
        scannedBytes: scanResult.totalBytes,
        currentPath: scanResult.rootPath,
        estimatedTotalBytes: scanResult.totalBytes,
        startedAt: Date.now(),
        status: 'completed',
        percent: 100
      })
    } catch (cause) {
      if (activeRequest !== requestId.current) return
      setResult(null)
      onResult(null)
      setScanProgress(null)
      setError(getErrorMessage(cause))
    } finally {
      if (activeRequest === requestId.current) {
        setBusy(false)
        onBusyChange(false)
      }
    }
  }

  async function handlePauseScan() {
    try {
      await window.diskStorageAnalyzer?.pauseScan()
      setPaused(true)
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  async function handleResumeScan() {
    try {
      await window.diskStorageAnalyzer?.resumeScan()
      setPaused(false)
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  async function handleCancelScan() {
    try {
      await window.diskStorageAnalyzer?.cancelScan()
      setPaused(false)
      setError('Disk taraması durduruldu.')
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  async function handleRestartScan() {
    await handleCancelScan()
    await new Promise<void>((resolve) => setTimeout(resolve, 150))
    setError('')
    await handleScan()
  }

  const breakdown = useMemo(() => {
    if (!result) return []
    const categories = [
      {
        key: 'game',
        label: 'Oyunlar',
        bytes: result.categoryBytes.game,
        color: '#a3e635'
      },
      {
        key: 'application',
        label: 'Uygulamalar ve oyun araçları',
        bytes:
          result.categoryBytes.application +
          result.categoryBytes.microsoft +
          result.categoryBytes.modTool,
        color: '#38bdf8'
      },
      {
        key: 'document',
        label: 'Belgeler',
        bytes: result.categoryBytes.document,
        color: '#c084fc'
      },
      {
        key: 'media',
        label: 'Fotoğraf / Video',
        bytes: result.categoryBytes.media,
        color: '#fb923c'
      },
      {
        key: 'other',
        label: 'Diğer dosyalar',
        bytes: result.categoryBytes.other,
        color: '#64748b'
      }
    ]
    return categories.map((category) => ({
      ...category,
      percent: result.totalBytes > 0 ? (category.bytes / result.totalBytes) * 100 : 0
    }))
  }, [result])

  const currentNode = ancestors[ancestors.length - 1]
  const children = currentNode?.children ?? result?.children ?? []
  const sortedChildren = children
  const visibleChildren = sortedChildren.slice(
    listingPage * DIRECTORY_PAGE_SIZE,
    (listingPage + 1) * DIRECTORY_PAGE_SIZE
  )
  const largestSize = sortedChildren[0]?.sizeBytes ?? 0
  const scanPercent =
    scanProgress?.status === 'completed'
      ? 100
      : scanProgress?.estimatedTotalBytes && scanProgress.estimatedTotalBytes > 0
        ? Math.min(
            99,
            Math.floor((scanProgress.scannedBytes / scanProgress.estimatedTotalBytes) * 100)
          )
        : null
  const scanRate =
    scanProgress && scanProgress.startedAt < Date.now()
      ? scanProgress.scannedBytes / ((Date.now() - scanProgress.startedAt) / 1000)
      : 0
  const etaSeconds =
    scanProgress?.estimatedTotalBytes && scanRate > 0
      ? Math.max(0, (scanProgress.estimatedTotalBytes - scanProgress.scannedBytes) / scanRate)
      : null
  const registryGroups = [
    { key: 'game', label: 'Oyunlar', category: 'game' as const, color: '#a3e635' },
    { key: 'mod-tool', label: 'Oyun modları ve araçları', category: 'mod-tool' as const, color: '#c084fc' },
    { key: 'microsoft', label: 'Microsoft uygulamaları', category: 'microsoft' as const, color: '#38bdf8' },
    { key: 'application', label: 'Uygulamalar', category: 'application' as const, color: '#34d399' },
    { key: 'media', label: 'Büyük dosyalar ve medya', category: 'media' as const, color: '#fb923c' }
  ] as const

  return (
    <section>
      <div className="mb-8">
        <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">
          Genel bakış
        </p>
        <h1 className="text-4xl font-semibold tracking-tight">Neler disk alanınızı kullanıyor?</h1>
        <p className="mt-3 max-w-2xl text-muted">
          {selectedPath
            ? `${selectedPath} üzerindeki büyük alanlar ve uygulamalar burada özetlenir.`
            : 'Diskteki büyük alanları ve uygulamaları sade bir özetle görün.'}
        </p>
      </div>

      {!desktopAvailable && <DesktopOnlyNotice moduleName="Disk Storage Analyzer" />}

      {scanProgress && (
        <section
          className="scan-progress-card mb-5 rounded-2xl border border-accent/20 bg-panel p-5"
          aria-live="polite"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className={`scan-status-dot ${busy ? 'is-active' : ''}`} aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold">
                  {busy ? 'Disk inceleniyor' : 'İnceleme tamamlandı'}
                </h2>
                <p className="mt-1 text-xs text-muted">
                  {scanPercent === null
                    ? 'Tam disk kapasitesine göre yaklaşık ilerleme'
                    : `Yaklaşık tamamlanma: ${scanPercent}%`}
                </p>
              </div>
            </div>
            <span className="rounded-full bg-accent/10 px-3 py-1 text-xs font-semibold text-accent">
              {scanPercent === null ? 'CANLI' : `${scanPercent}%`}
            </span>
          </div>
          {busy && (
            <div className="mb-4 flex flex-wrap gap-2">
              {paused ? (
                <button className="button-secondary" onClick={() => void handleResumeScan()}>
                  Devam Et
                </button>
              ) : (
                <button className="button-secondary" onClick={() => void handlePauseScan()}>
                  Duraklat
                </button>
              )}
              <button className="button-secondary" onClick={() => void handleCancelScan()}>
                Durdur
              </button>
              <button
                className="button-secondary"
                onClick={() => void handleRestartScan()}
              >
                Yeniden Başlat
              </button>
            </div>
          )}
          <div
            className={`scan-progress-track ${busy ? 'is-indeterminate' : ''}`}
            role="progressbar"
            aria-label="Disk tarama ilerlemesi"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={scanPercent ?? undefined}
          >
            <div
              className="scan-progress-fill"
              style={{ width: scanPercent === null ? undefined : `${scanPercent}%` }}
            />
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-4">
            <ProgressMetric label="Taranan öğe" value={scanProgress.scannedEntries.toLocaleString('tr-TR')} />
            <ProgressMetric label="Dosya" value={scanProgress.scannedFiles.toLocaleString('tr-TR')} />
            <ProgressMetric label="Okunan boyut" value={formatBytes(scanProgress.scannedBytes)} />
            <ProgressMetric label="Tahmini kalan" value={etaSeconds === null ? 'Hesaplanıyor…' : formatDuration(etaSeconds)} />
          </div>
          <p className="mt-3 truncate rounded-lg bg-canvas/70 px-3 py-2 font-mono text-xs text-muted" title={scanProgress.currentPath}>
            {scanProgress.currentPath}
          </p>
        </section>
      )}

      {error && (
        <div
          className="mb-5 rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300"
          role="alert"
        >
          {error}
        </div>
      )}

      {result ? (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <span>
              {result.fileCount.toLocaleString('tr-TR')} dosya · {result.folderCount.toLocaleString('tr-TR')} klasör ·{' '}
              {formatBytes(result.totalBytes)} mantıksal · {formatBytes(result.allocatedTotalBytes)} disk tüketimi
            </span>
            <span>{result.skippedCount.toLocaleString('tr-TR')} öğe okunamadı</span>
          </div>
          {result.skippedItems && result.skippedItems.length > 0 && (
            <details className="mb-5 rounded-2xl border border-white/10 bg-panel px-5 py-4">
              <summary className="cursor-pointer text-sm font-medium text-ink">
                Okunamayan öğelerin ayrıntıları ({result.skippedItems.length.toLocaleString('tr-TR')})
              </summary>
              <p className="mt-2 text-xs text-muted">
                Bu öğeler tarama dışında bırakıldı. Dosya veya klasörler silinmedi.
              </p>
              <div className="mt-3 max-h-64 overflow-auto rounded-lg border border-white/5">
                {result.skippedItems.map((item, index) => (
                  <div
                    key={`${item.path}-${index}`}
                    className="grid gap-1 border-b border-white/5 px-3 py-2 last:border-0"
                  >
                    <span className="break-all text-xs text-ink">{item.path}</span>
                    <span className="text-xs text-muted">
                      {item.code ? `${item.code} · ` : ''}{item.message}
                    </span>
                  </div>
                ))}
              </div>
            </details>
          )}
          <section className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            {registryGroups.map((group) => {
              const apps = applications.filter((app) =>
                group.key === 'media'
                  ? false
                  : group.key === 'application'
                    ? app.category === 'desktop-application'
                    : app.category === group.category
              )
              const fileSummary = fileSummaries?.[group.category]
              const fileBytes =
                group.key === 'media'
                  ? result.categoryBytes.media + (fileSummary?.largeFileBytes ?? 0)
                  : group.key === 'mod-tool'
                    ? result.categoryBytes.modTool
                    : result.categoryBytes[group.key]
              const matchingModFolders = group.key === 'mod-tool' ? modFolders : []
              const labels = [
                ...matchingModFolders.map(
                  (folder) =>
                    `${folder.path} · ${formatBytes(folder.sizeBytes)} · ${
                      folder.confidence === 'high' ? 'Doğrulanmış mod kurulum yolu' : 'Olası mod klasörü'
                    }`
                ),
                ...apps.slice(0, 3).map((app) =>
                  app.installationState === 'orphaned'
                    ? `${app.name} · klasör kalıntısı`
                    : app.source === 'registry'
                      ? app.name
                      : `${app.name} · ${getApplicationSourceLabel(app.source)}`
                ),
                ...(fileSummary?.topFiles ?? [])
                  .slice(0, Math.max(0, 4 - apps.slice(0, 3).length))
                  .map((file) => file.name)
              ].slice(0, 4)
              return (
                <article key={group.key} className="dashboard-category-card rounded-2xl border border-white/10 bg-panel p-4">
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <h2 className="text-sm font-semibold leading-5">{group.label}</h2>
                    <span className="shrink-0 text-xs font-semibold" style={{ color: group.color }}>
                      {formatBytes(fileBytes)}
                    </span>
                  </div>
                  <p className="mb-2 text-[11px] text-muted">
                    {apps.length.toLocaleString('tr-TR')} kayıtlı uygulama
                    {group.key === 'mod-tool' &&
                      ` · ${matchingModFolders.length.toLocaleString('tr-TR')} mod klasörü`}
                    {` · ${(fileSummary?.count ?? 0).toLocaleString('tr-TR')} dosya`}
                  </p>
                  {labels.length > 0 ? (
                    <ul className="space-y-1.5">
                      {labels.map((label, index) => (
                        <li key={`${label}-${index}`} className="truncate text-xs text-muted" title={label}>
                          <span className="mr-2 text-accent">•</span>{label}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted">Bu kategoride öğe bulunamadı.</p>
                  )}
                </article>
              )
            })}
          </section>
          <UninstallerSection compact />

          <section className="mb-5 rounded-2xl border border-white/10 bg-panel p-5">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">Disk alanı dağılımı</h2>
                <p className="mt-1 text-xs text-muted">
                  Sınıflandırma, taranan dosyaların uzantı ve yol bilgilerine göre tahminidir.
                </p>
              </div>
              <span className="text-sm text-muted">
                {result.driveTotalBytes !== null
                  ? `${formatBytes(result.driveFreeBytes ?? 0)} boş / ${formatBytes(result.driveTotalBytes)}`
                  : `${formatBytes(result.totalBytes)} taranan`}
              </span>
            </div>
            <div
              className="flex h-4 overflow-hidden rounded-full bg-white/5"
              role="img"
              aria-label={breakdown
                .map((item) => `${item.label} ${item.percent.toFixed(1)}%`)
                .join(', ')}
            >
              {breakdown.map(
                (item) =>
                  item.percent > 0 && (
                    <div
                      key={item.key}
                      style={{ width: `${item.percent}%`, backgroundColor: item.color }}
                      title={`${item.label}: ${item.percent.toFixed(1)}%`}
                    />
                  )
              )}
            </div>
            <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
              {breakdown.map((item) => (
                <div key={item.key} className="flex items-center gap-2 text-xs">
                  <span
                    className="h-2.5 w-2.5 rounded-sm"
                    style={{ backgroundColor: item.color }}
                  />
                  <span className="text-muted">{item.label}</span>
                  <span className="tabular-nums">{item.percent.toFixed(1)}%</span>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted">
              <span>
                Microsoft: {formatBytes(result.categoryBytes.microsoft)}
              </span>
              <span>
                Oyun modları / üçüncü parti araçlar: {formatBytes(result.categoryBytes.modTool)}
              </span>
            </div>
          </section>
          <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard label="Ne kadar yer kaplıyor" value={formatBytes(result.totalBytes)} />
            <SummaryCard label="Dosya" value={result.fileCount.toLocaleString('tr-TR')} />
            <SummaryCard label="Klasör" value={result.folderCount.toLocaleString('tr-TR')} />
            <SummaryCard label="Okunamayan öğe" value={result.skippedCount.toLocaleString('tr-TR')} />
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/10 bg-panel">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <button
                  className="truncate text-accent hover:text-lime-200"
                  onClick={() => {
                    setAncestors([])
                    setListingPage(0)
                  }}
                  title={result.rootPath}
                >
                  {result.rootPath}
                </button>
                {ancestors.map((node, index) => (
                  <span key={node.path} className="flex min-w-0 items-center gap-2">
                    <span className="text-muted">/</span>
                    <button
                      className="truncate text-accent hover:text-lime-200"
                      onClick={() => {
                        setAncestors(ancestors.slice(0, index + 1))
                        setListingPage(0)
                      }}
                    >
                      {node.name}
                    </button>
                  </span>
                ))}
              </div>
              <span className="shrink-0 text-xs text-muted">
                {sortedChildren.length} öğe · boyuta göre azalan
              </span>
            </div>

            {sortedChildren.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-muted">Bu konumda öğe bulunamadı.</p>
            ) : (
              <div className="max-h-[460px] overflow-auto">
                <div className="grid grid-cols-[minmax(0,1fr)_100px_minmax(100px,0.7fr)] gap-4 border-b border-white/5 px-5 py-3 text-xs uppercase tracking-wide text-muted">
                  <span>Ad</span>
                  <span className="text-right">Boyut</span>
                  <span>Alan oranı</span>
                </div>
                {visibleChildren.map((node) => {
                  const percentage =
                    largestSize > 0 ? Math.max((node.sizeBytes / largestSize) * 100, 1) : 0
                  const isDirectory = node.type === 'directory'
                  return (
                    <div
                      key={node.path}
                      className="grid grid-cols-[minmax(0,1fr)_100px_minmax(100px,0.7fr)] items-center gap-4 border-b border-white/5 px-5 py-3 last:border-0"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={isDirectory ? 'text-accent' : 'text-muted'}>
                          {isDirectory ? '▰' : '·'}
                        </span>
                        {isDirectory ? (
                          <button
                            className="truncate text-left text-sm hover:text-accent"
                            onClick={() => {
                              setAncestors([...ancestors, node])
                              setListingPage(0)
                            }}
                            title={node.path}
                          >
                            {node.name}
                          </button>
                        ) : (
                          <span className="truncate text-sm text-muted" title={node.path}>
                            {node.name}
                          </span>
                        )}
                        <CategoryBadge category={node.category} />
                        {(node.sparse || node.hardlink) && (
                          <span className="shrink-0 rounded bg-yellow-400/10 px-1.5 py-0.5 text-[10px] text-yellow-200">
                            {node.sparse ? 'Özel dosya' : ''}{node.sparse && node.hardlink ? ' · ' : ''}{node.hardlink ? 'Birden fazla bağlantı' : ''}
                          </span>
                        )}
                      </div>
                      <span className="text-right text-sm tabular-nums">
                        {formatBytes(node.sizeBytes)}
                      </span>
                      <div
                        className="h-2 overflow-hidden rounded-full bg-white/5"
                        aria-label={`${node.name}: ${percentage.toFixed(1)}%`}
                      >
                        <div
                          className={`h-full rounded-full ${
                            isDirectory ? 'bg-accent' : 'bg-sky-400'
                          }`}
                          style={{ width: `${percentage}%` }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {sortedChildren.length > DIRECTORY_PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-white/10 px-5 py-3 text-xs text-muted">
                <span>
                  {listingPage * DIRECTORY_PAGE_SIZE + 1}–
                  {Math.min((listingPage + 1) * DIRECTORY_PAGE_SIZE, sortedChildren.length)} /{' '}
                  {sortedChildren.length} öğe
                </span>
                <div className="flex gap-2">
                  <button
                    className="button-secondary px-3 py-1.5"
                    disabled={listingPage === 0}
                    onClick={() => setListingPage((page) => page - 1)}
                  >
                    Önceki
                  </button>
                  <button
                    className="button-secondary px-3 py-1.5"
                    disabled={(listingPage + 1) * DIRECTORY_PAGE_SIZE >= sortedChildren.length}
                    onClick={() => setListingPage((page) => page + 1)}
                  >
                    Sonraki
                  </button>
                </div>
              </div>
            )}
          </div>
          {result.skippedCount > 0 && (
            <p className="mt-3 text-xs text-muted">
              Erişim izni olmayan, tarama sırasında değişen veya bağlantı olan {result.skippedCount}{' '}
              öğe atlandı.
            </p>
          )}
        </>
      ) : (
        <div className="rounded-2xl border border-dashed border-white/10 bg-panel/50 px-6 py-12 text-center">
          <p className="text-lg font-medium">İnceleme hazır</p>
          <p className="mt-2 text-sm text-muted">
            Sürücü veya klasör seçip taramayı başlatın. Dosyalar silinmez ya da değiştirilmez.
          </p>
        </div>
      )}
    </section>
  )
}

function CategoryBadge({ category }: { category: DiskStorageNode['category'] }) {
  const labels: Record<DiskStorageNode['category'], string> = {
    game: 'Oyun',
    application: 'Uygulama',
    microsoft: 'Microsoft',
    'mod-tool': 'Mod / Araç',
    document: 'Belge',
    media: 'Medya',
    other: 'Diğer'
  }
  return (
    <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-muted">
      {labels[category]}
    </span>
  )
}

function getApplicationSourceLabel(source: InstalledApplication['source']): string {
  switch (source) {
    case 'steam':
      return 'Steam'
    case 'epic':
      return 'Epic'
    case 'gog':
      return 'GOG'
    case 'xbox':
      return 'Xbox'
    case 'ea':
      return 'EA'
    case 'ubisoft':
      return 'Ubisoft'
    case 'battle-net':
      return 'Battle.net'
    case 'registry':
      return 'Windows'
  }
}

function SummaryCard({ label, value }: { label: string; value: string }) {
  return (
    <article className="rounded-xl border border-white/10 bg-panel px-4 py-4">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-2 text-xl font-semibold tabular-nums">{value}</p>
    </article>
  )
}

function ProgressMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-canvas/60 px-3 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-sm font-semibold tabular-nums text-ink">{value}</p>
    </div>
  )
}
