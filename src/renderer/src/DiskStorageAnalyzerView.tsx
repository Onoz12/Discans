import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  normalizeCategoryPath,
  shouldListCategoryStorageNode,
  type DiskStorageNode,
  type DiskStorageProgress,
  type DiskStorageResult,
  type DiskStorageScanSummary,
  type StorageCategoryFileSummaries
} from '../../shared/disk-storage-analyzer'
import type { InstalledApplication } from '../../shared/uninstaller'
import type { AppSettings } from '../../shared/app-settings'
import DesktopOnlyNotice from './DesktopOnlyNotice'
import { ApplicationIcon } from './UninstallerSection'
import { announceQuarantineChanged } from './quarantine-events'

function formatBytes(bytes: number | null, unit: AppSettings['displaySizeUnit'] = 'auto'): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (unit === 'mb') return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (unit === 'gb') return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let value = bytes
  let unitIndex = -1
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

const registryGroups = [
  { key: 'game', label: 'Oyunlar', category: 'game', color: '#a3e635' },
  { key: 'mod-tool', label: 'Oyun modları ve araçları', category: 'mod-tool', color: '#c084fc' },
  { key: 'microsoft', label: 'Microsoft uygulamaları', category: 'microsoft', color: '#38bdf8' },
  { key: 'application', label: 'Uygulamalar', category: 'application', color: '#34d399' },
  { key: 'media', label: 'Büyük dosyalar ve medya', category: 'media', color: '#fb923c' }
] as const

type RegistryGroupKey = (typeof registryGroups)[number]['key']
type ApplicationsByCategory = Record<InstalledApplication['category'], InstalledApplication[]>

interface CategoryDetailsItem {
  id: string
  name: string
  sizeBytes: number | null
  typeLabel: string
  path: string | null
  isDirectory: boolean
  application?: InstalledApplication
}

interface CategoryDetailsData {
  items: CategoryDetailsItem[]
  hasMoreStorageItems: boolean
}

function getApplicationsForGroup(
  key: RegistryGroupKey,
  applicationsByCategory: ApplicationsByCategory
): InstalledApplication[] {
  switch (key) {
    case 'game':
      return applicationsByCategory.game
    case 'mod-tool':
      return applicationsByCategory.mod
    case 'microsoft':
      return applicationsByCategory.microsoft
    case 'application':
      return applicationsByCategory['desktop-application']
    case 'media':
      return []
  }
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
  settings: AppSettings
  onResult: (
    result: DiskStorageResult | null,
    fileSummaries?: StorageCategoryFileSummaries,
    modFolders?: DiskStorageScanSummary['modFolders']
  ) => void
  onBusyChange: (busy: boolean) => void
}

export default function DiskStorageAnalyzerView({
  selectedPath,
  scanTrigger,
  cachedSnapshot,
  settings,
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
  const [treemapDepth, setTreemapDepth] = useState(3)
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [activeCategory, setActiveCategory] = useState<RegistryGroupKey | null>(null)
  const requestId = useRef(0)
  const lastStartedScan = useRef<string | null>(null)

  const handleTreemapDrillDown = useCallback((node: DiskStorageNode) => {
    setAncestors((current) => [...current, node])
  }, [])
  const closeCategoryModal = useCallback(() => setActiveCategory(null), [])

  useEffect(() => {
    setActiveCategory(null)
  }, [selectedPath])

  useEffect(() => {
    if (!cachedSnapshot || cachedSnapshot.result.rootPath !== selectedPath) return
    setResult(cachedSnapshot.result)
    setFileSummaries(cachedSnapshot.fileSummaries)
    setModFolders(cachedSnapshot.modFolders)
  }, [cachedSnapshot, selectedPath])

  useEffect(() => {
    let active = true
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
    const refreshApplications = () => void loadApplications()
    const unsubscribe = window.uninstaller?.onUninstallComplete(refreshApplications)
    window.addEventListener('focus', refreshApplications)

    return () => {
      active = false
      unsubscribe?.()
      window.removeEventListener('focus', refreshApplications)
    }
  }, [desktopAvailable])

  useEffect(() => {
    if (!selectedPath || scanTrigger === 0) return
    const scanKey = `${selectedPath}\0${scanTrigger}`
    if (lastStartedScan.current === scanKey) return
    lastStartedScan.current = scanKey
    void handleScan()
  }, [selectedPath, scanTrigger])

  async function handleScan(): Promise<boolean> {
    if (!selectedPath) return false
    const activeRequest = ++requestId.current
    setNotice('')
    setBusy(true)
    setPaused(false)
    onBusyChange(true)
    setResult(null)
    setFileSummaries(null)
    setModFolders([])
    onResult(null)
    setError('')
    setAncestors([])
    setActiveCategory(null)
    try {
      const api = window.diskStorageAnalyzer
      if (!api || typeof api.scan !== 'function') {
        throw new Error('Disk tarama IPC bağlantısı yüklenemedi.')
      }
      const scanSummary: DiskStorageScanSummary = await api.scan(selectedPath)
      let scanResult: DiskStorageResult
      try {
        if (activeRequest !== requestId.current) return false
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
      if (activeRequest !== requestId.current) return false
      setResult(scanResult)
      setFileSummaries(scanSummary.fileSummaries)
      setModFolders(scanSummary.modFolders)
      onResult(scanResult, scanSummary.fileSummaries, scanSummary.modFolders)
      return true
    } catch (cause) {
      if (activeRequest !== requestId.current) return false
      setResult(null)
      onResult(null)
      setError(getErrorMessage(cause))
      return false
    } finally {
      if (activeRequest === requestId.current) {
        setBusy(false)
        onBusyChange(false)
      }
    }
  }

  async function refreshAfterCategoryRemoval(status: 'quarantined' | 'deleted') {
    const refreshed = await handleScan()
    setNotice(
      status === 'quarantined'
        ? `Öğe karantinaya alındı.${refreshed ? ' Disk sonuçları yenilendi.' : ' Tarama yenilenemedi; yeniden tarayın.'}`
        : `Öğe kalıcı olarak silindi.${refreshed ? ' Disk sonuçları yenilendi.' : ' Tarama yenilenemedi; yeniden tarayın.'}`
    )
  }

  const handlePauseScan = useCallback(async () => {
    try {
      await window.diskStorageAnalyzer?.pauseScan()
      setPaused(true)
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }, [])

  const handleResumeScan = useCallback(async () => {
    try {
      await window.diskStorageAnalyzer?.resumeScan()
      setPaused(false)
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }, [])

  const handleCancelScan = useCallback(async () => {
    try {
      await window.diskStorageAnalyzer?.cancelScan()
      setPaused(false)
      setError('Disk taraması durduruldu.')
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }, [])

  const categoryBytesForDisplay = useMemo(() => {
    if (!result) return null
    if (settings.displaySizeBasis === 'logical') return result.categoryBytes
    const totals = {
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      document: 0,
      media: 0,
      other: 0
    }
    const pending = [...result.children]
    while (pending.length > 0) {
      const node = pending.pop()
      if (!node) continue
      if (node.type === 'directory') {
        pending.push(...node.children)
        continue
      }
      const key =
        node.category === 'mod-tool'
          ? 'modTool'
          : node.category === 'game' ||
              node.category === 'application' ||
              node.category === 'microsoft' ||
              node.category === 'document' ||
              node.category === 'media'
            ? node.category
            : 'other'
      totals[key] += node.allocatedSizeBytes
    }
    return totals
  }, [result, settings.displaySizeBasis])
  const displayedTotalBytes =
    settings.displaySizeBasis === 'allocated'
      ? result?.allocatedTotalBytes ?? 0
      : result?.totalBytes ?? 0

  const breakdown = useMemo(() => {
    if (!result) return []
    const categoryBytes = categoryBytesForDisplay ?? result.categoryBytes
    const categories = [
      {
        key: 'game',
        label: 'Oyunlar',
        bytes: categoryBytes.game,
        color: '#a3e635'
      },
      {
        key: 'application',
        label: 'Uygulamalar ve oyun araçları',
        bytes:
          categoryBytes.application +
          categoryBytes.microsoft +
          categoryBytes.modTool,
        color: '#38bdf8'
      },
      {
        key: 'document',
        label: 'Belgeler',
        bytes: categoryBytes.document,
        color: '#c084fc'
      },
      {
        key: 'media',
        label: 'Fotoğraf / Video',
        bytes: categoryBytes.media,
        color: '#fb923c'
      },
      {
        key: 'other',
        label: 'Diğer dosyalar',
        bytes: categoryBytes.other,
        color: '#64748b'
      }
    ]
    return categories.map((category) => ({
      ...category,
      percent: displayedTotalBytes > 0 ? (category.bytes / displayedTotalBytes) * 100 : 0
    }))
  }, [categoryBytesForDisplay, displayedTotalBytes, result])

  const currentNode = ancestors[ancestors.length - 1]
  const children = currentNode?.children ?? result?.children ?? []
  const getNodeSize = useCallback(
    (node: DiskStorageNode) =>
      settings.displaySizeBasis === 'allocated' ? node.allocatedSizeBytes : node.sizeBytes,
    [settings.displaySizeBasis]
  )
  const sortedChildren = useMemo(
    () => [...children].sort((left, right) => getNodeSize(right) - getNodeSize(left)),
    [children, getNodeSize]
  )
  const childrenTotalBytes = useMemo(
    () => sortedChildren.reduce((sum, node) => sum + getNodeSize(node), 0),
    [getNodeSize, sortedChildren]
  )
  const applicationsByCategory = useMemo(() => {
    const groups: Record<InstalledApplication['category'], InstalledApplication[]> = {
      game: [],
      mod: [],
      microsoft: [],
      'desktop-application': []
    }
    for (const application of applications) {
      if (application.installationState === 'installed') {
        groups[application.category].push(application)
      }
    }
    return groups
  }, [applications])
  const categoryItemCounts = useMemo<Record<RegistryGroupKey, number>>(() => {
    const categoryStates = registryGroups.map((group) => {
      const categoryApplications = getApplicationsForGroup(group.key, applicationsByCategory)
      const knownPaths = new Set(
        categoryApplications
          .map((application) => application.installLocation.toLocaleLowerCase('en-US'))
          .filter(Boolean)
      )
      let additionalItems = 0
      const matchingModFolders = group.key === 'mod-tool' ? modFolders : []
      for (const folder of matchingModFolders) {
        const key = folder.path.toLocaleLowerCase('en-US')
        if (knownPaths.has(key)) continue
        knownPaths.add(key)
        additionalItems += 1
      }
      return {
        key: group.key,
        knownPaths,
        installedGamePaths: new Set(
          (group.key === 'game' ? categoryApplications : [])
            .map((application) => normalizeCategoryPath(application.installLocation))
            .filter(Boolean)
        ),
        discoveredModPaths: new Set(
          matchingModFolders.map((folder) => normalizeCategoryPath(folder.path))
        ),
        count: categoryApplications.length + additionalItems,
        storageCount: 0
      }
    })
    const pending = result ? [...result.children] : []
    while (pending.length > 0) {
      const node = pending.pop()
      if (!node) continue
      for (const child of node.children) pending.push(child)
      const key = node.path.toLocaleLowerCase('en-US')
      for (const state of categoryStates) {
        if (
          node.type === 'directory' &&
          state.key !== 'game' &&
          state.key !== 'mod-tool' &&
          state.key !== 'media'
        ) {
          continue
        }
        if (
          node.type === 'file' &&
          state.key !== 'media' &&
          node.category !== state.key
        ) {
          continue
        }
        if (
          state.knownPaths.has(key) ||
          !shouldListCategoryStorageNode(
            state.key,
            node,
            state.installedGamePaths,
            state.discoveredModPaths
          )
        ) {
          continue
        }
        state.storageCount += 1
      }
    }
    const counts: Record<RegistryGroupKey, number> = {
      game: 0,
      'mod-tool': 0,
      microsoft: 0,
      application: 0,
      media: 0
    }
    for (const state of categoryStates) {
      counts[state.key] = state.count + Math.min(state.storageCount, 100)
    }
    return counts
  }, [applicationsByCategory, modFolders, result])
  const categoryDetails = useMemo<CategoryDetailsData>(() => {
    if (!activeCategory || !result) return { items: [], hasMoreStorageItems: false }
    const group = registryGroups.find((item) => item.key === activeCategory)
    if (!group) return { items: [], hasMoreStorageItems: false }

    const categoryApplications = getApplicationsForGroup(activeCategory, applicationsByCategory)
    const items: CategoryDetailsItem[] = categoryApplications.map((application) => ({
      id: `application:${application.id}`,
      name: application.name,
      sizeBytes: application.sizeBytes,
      typeLabel: `${application.kind === 'game' ? 'Oyun' : 'Uygulama'} · ${
        application.installationState === 'orphaned' ? 'Kalıntı' : 'Yüklü'
      } · ${getApplicationSourceLabel(application.source)}`,
      path: application.installLocation || null,
      isDirectory: true,
      application
    }))
    const installedGamePaths = new Set(
      (activeCategory === 'game' ? categoryApplications : [])
        .map((application) => normalizeCategoryPath(application.installLocation))
        .filter(Boolean)
    )
    const discoveredModPaths = new Set(
      (activeCategory === 'mod-tool' ? modFolders : []).map((folder) =>
        normalizeCategoryPath(folder.path)
      )
    )
    const knownPaths = new Set(
      items
        .map((item) => item.path?.toLocaleLowerCase('en-US'))
        .filter((itemPath): itemPath is string => Boolean(itemPath))
    )

    if (activeCategory === 'mod-tool') {
      for (const folder of modFolders) {
        const key = folder.path.toLocaleLowerCase('en-US')
        if (knownPaths.has(key)) continue
        knownPaths.add(key)
        items.push({
          id: `mod-folder:${folder.path}`,
          name: folder.name,
          sizeBytes: folder.sizeBytes,
          typeLabel: 'Mod klasörü',
          path: folder.path,
          isDirectory: true
        })
      }
    }

    const storageItems: CategoryDetailsItem[] = []
    let matchingStorageCount = 0
    const pending = [...result.children]
    while (pending.length > 0) {
      const node = pending.pop()
      if (!node) continue
      for (const child of node.children) pending.push(child)

      if (
        !shouldListCategoryStorageNode(
          activeCategory,
          node,
          installedGamePaths,
          discoveredModPaths
        )
      ) {
        continue
      }

      const key = node.path.toLocaleLowerCase('en-US')
      if (knownPaths.has(key)) continue
      matchingStorageCount += 1
      const sizeBytes = node.sizeBytes
      let low = 0
      let high = storageItems.length
      while (low < high) {
        const middle = Math.floor((low + high) / 2)
        if ((storageItems[middle].sizeBytes ?? 0) >= sizeBytes) low = middle + 1
        else high = middle
      }
      if (low >= 100 && storageItems.length >= 100) continue
      storageItems.splice(low, 0, {
        id: `storage:${node.path}`,
        name: node.name,
        sizeBytes,
        typeLabel:
          activeCategory === 'game'
            ? node.type === 'directory'
              ? 'Oyun klasörü · Disk kırılımı'
              : 'Oyun dosyası · Disk kırılımı'
            : activeCategory === 'mod-tool'
              ? node.type === 'directory'
                ? 'Mod klasörü · Disk kırılımı'
                : 'Mod dosyası'
              : activeCategory === 'media'
                ? node.type === 'directory'
                  ? 'Medya klasörü'
                  : 'Medya / büyük dosya'
                : activeCategory === 'microsoft'
                  ? 'Büyük Microsoft dosyası'
                  : 'Büyük uygulama dosyası',
        path: node.path,
        isDirectory: node.type === 'directory'
      })
      if (storageItems.length > 100) storageItems.pop()
    }

    const hasMoreStorageItems = matchingStorageCount > 100
    items.push(...storageItems)
    items.sort((left, right) => (right.sizeBytes ?? -1) - (left.sizeBytes ?? -1))
    return { items, hasMoreStorageItems }
  }, [activeCategory, applicationsByCategory, modFolders, result])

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

      <ScanProgressCard
        active={busy}
        selectedPath={selectedPath}
        paused={paused}
        onPause={handlePauseScan}
        onResume={handleResumeScan}
        onCancel={handleCancelScan}
      />

      {error && (
        <div
          className="mb-5 rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300"
          role="alert"
        >
          {error}
        </div>
      )}
      {notice && (
        <p className="mb-5 rounded-xl border border-accent/20 bg-accent/5 px-4 py-3 text-sm text-accent" role="status">
          {notice}
        </p>
      )}

      {result ? (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <span>
              {result.fileCount.toLocaleString('tr-TR')} dosya · {result.folderCount.toLocaleString('tr-TR')} klasör ·{' '}
              {formatBytes(displayedTotalBytes, settings.displaySizeUnit)}{' '}
              {settings.displaySizeBasis === 'allocated' ? 'ayrılmış alan' : 'mantıksal boyut'} ·{' '}
              {settings.displaySizeBasis === 'allocated'
                ? formatBytes(result.totalBytes, settings.displaySizeUnit) + ' mantıksal'
                : formatBytes(result.allocatedTotalBytes, settings.displaySizeUnit) + ' ayrılmış'}
            </span>
            <span>{result.skippedCount.toLocaleString('tr-TR')} öğe okunamadı</span>
          </div>
          {result.truncated && (
            <p className="mb-4 text-xs text-yellow-200">
              Tarama, ayarlardaki maksimum klasör derinliğinde durduruldu; bazı boyutlar eksik olabilir.
            </p>
          )}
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
              const apps =
                group.key === 'game'
                  ? applicationsByCategory.game
                  : group.key === 'mod-tool'
                    ? applicationsByCategory.mod
                    : group.key === 'microsoft'
                      ? applicationsByCategory.microsoft
                      : group.key === 'application'
                        ? applicationsByCategory['desktop-application']
                        : []
              const fileSummary = fileSummaries?.[group.category]
              const categoryTotals = categoryBytesForDisplay ?? result.categoryBytes
              const fileBytes =
                group.key === 'media'
                  ? categoryTotals.media + (fileSummary?.largeFileBytes ?? 0)
                  : group.key === 'mod-tool'
                    ? categoryTotals.modTool
                    : categoryTotals[group.key]
              const matchingModFolders = group.key === 'mod-tool' ? modFolders : []
              const labels = [
                ...matchingModFolders.map(
                  (folder) =>
                    `${folder.path} · ${formatBytes(folder.sizeBytes, settings.displaySizeUnit)} · ${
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
                  .filter((file) => group.key !== 'game' || !/\.(?:wad|pak)$/i.test(file.name))
                  .slice(0, Math.max(0, 4 - apps.slice(0, 3).length))
                  .map((file) => file.name)
              ].slice(0, 4)
              return (
                <article
                  key={group.key}
                  className="dashboard-category-card cursor-pointer rounded-2xl border border-white/10 bg-panel p-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                  role="button"
                  tabIndex={0}
                  aria-haspopup="dialog"
                  onClick={() => setActiveCategory(group.key)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setActiveCategory(group.key)
                    }
                  }}
                >
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <h2 className="text-sm font-semibold leading-5">{group.label}</h2>
                    <span className="shrink-0 text-xs font-semibold" style={{ color: group.color }}>
                      {formatBytes(fileBytes, settings.displaySizeUnit)}
                    </span>
                  </div>
                  <p className="mb-2 text-[11px] text-muted">
                    {categoryItemCounts[group.key].toLocaleString('tr-TR')} öğe listeleniyor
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
                  ? `${formatBytes(result.driveFreeBytes ?? 0, settings.displaySizeUnit)} boş / ${formatBytes(result.driveTotalBytes, settings.displaySizeUnit)}`
                  : `${formatBytes(result.totalBytes, settings.displaySizeUnit)} taranan`}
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
                Microsoft: {formatBytes((categoryBytesForDisplay ?? result.categoryBytes).microsoft, settings.displaySizeUnit)}
              </span>
              <span>
                Oyun modları / üçüncü parti araçlar: {formatBytes((categoryBytesForDisplay ?? result.categoryBytes).modTool, settings.displaySizeUnit)}
              </span>
            </div>
          </section>
          <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard label="Ne kadar yer kaplıyor" value={formatBytes(displayedTotalBytes, settings.displaySizeUnit)} />
            <SummaryCard label="Dosya" value={result.fileCount.toLocaleString('tr-TR')} />
            <SummaryCard label="Klasör" value={result.folderCount.toLocaleString('tr-TR')} />
            <SummaryCard label="Okunamayan öğe" value={result.skippedCount.toLocaleString('tr-TR')} />
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/10 bg-panel">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                {ancestors.length > 0 && (
                  <button
                    className="button-secondary px-3 py-1.5 text-xs"
                    onClick={() => {
                      setAncestors(ancestors.slice(0, -1))
                    }}
                  >
                    ← Üst klasör
                  </button>
                )}
                <button
                  className="truncate text-accent hover:text-lime-200"
                  onClick={() => {
                    setAncestors([])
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
                      }}
                    >
                      {node.name}
                    </button>
                  </span>
                ))}
              </div>
              <span className="shrink-0 text-xs text-muted">
                {sortedChildren.length} öğe · {formatBytes(childrenTotalBytes, settings.displaySizeUnit)} · {settings.displaySizeBasis === 'allocated' ? 'ayrılmış alan' : 'mantıksal boyut'}
              </span>
            </div>
            {sortedChildren.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-muted">Bu konumda öğe bulunamadı.</p>
            ) : (
              <>
                <Treemap
                  nodes={sortedChildren}
                  totalBytes={childrenTotalBytes}
                  sizeBasis={settings.displaySizeBasis}
                  sizeUnit={settings.displaySizeUnit}
                  minimumBoxPercent={settings.treemapMinBoxPercent}
                  maxDepth={treemapDepth}
                  onDepthChange={setTreemapDepth}
                  onDrillDown={handleTreemapDrillDown}
                />
              </>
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
      {activeCategory && (
        <CategoryDetailsModal
          group={registryGroups.find((group) => group.key === activeCategory) ?? registryGroups[0]}
          items={categoryDetails.items}
          hasMoreStorageItems={categoryDetails.hasMoreStorageItems}
          sizeUnit={settings.displaySizeUnit}
          onClose={closeCategoryModal}
          onItemRemoved={(status) => void refreshAfterCategoryRemoval(status)}
        />
      )}
    </section>
  )
}

const CATEGORY_DETAIL_ROW_HEIGHT = 76
const CATEGORY_DETAIL_VIEWPORT_HEIGHT = 500
const CATEGORY_DETAIL_OVERSCAN = 3
const CATEGORY_ICON_BATCH_SIZE = 4
const CATEGORY_ICON_IDLE_DELAY_MS = 100

const CategoryDetailsModal = memo(function CategoryDetailsModal({
  group,
  items,
  hasMoreStorageItems,
  sizeUnit,
  onClose,
  onItemRemoved
}: {
  group: (typeof registryGroups)[number]
  items: CategoryDetailsItem[]
  hasMoreStorageItems: boolean
  sizeUnit: AppSettings['displaySizeUnit']
  onClose: () => void
  onItemRemoved: (status: 'quarantined' | 'deleted') => void
}) {
  const [firstVisibleRow, setFirstVisibleRow] = useState(0)
  const [iconMap, setIconMap] = useState<Record<string, string | null>>({})
  const [openingItemId, setOpeningItemId] = useState<string | null>(null)
  const [removingItemId, setRemovingItemId] = useState<string | null>(null)
  const [selectedDetailItem, setSelectedDetailItem] = useState<CategoryDetailsItem | null>(null)
  const [error, setError] = useState('')
  const iconQueue = useRef<InstalledApplication[]>([])
  const requestedIcons = useRef(new Set<string>())
  const iconQueueRunning = useRef(false)
  const iconRequestTimer = useRef<number | null>(null)
  const mounted = useRef(false)

  const startVisibleIconRequests = useCallback(async (visibleApplications: InstalledApplication[]) => {
    for (const application of visibleApplications) {
      if (requestedIcons.current.has(application.id)) continue
      requestedIcons.current.add(application.id)
      iconQueue.current.push(application)
    }
    if (iconQueueRunning.current) return
    iconQueueRunning.current = true
    try {
      while (iconQueue.current.length > 0) {
        const batch = iconQueue.current.splice(0, CATEGORY_ICON_BATCH_SIZE)
        const entries = await Promise.all(
          batch.map(async (application) => {
            try {
              const icon = await window.uninstaller?.getApplicationIcon(application.id)
              return [application.id, icon ?? null] as const
            } catch {
              return [application.id, null] as const
            }
          })
        )
        if (mounted.current) {
          setIconMap((current) => {
            const next = { ...current }
            for (const [id, icon] of entries) next[id] = icon
            return next
          })
        }
      }
    } finally {
      iconQueueRunning.current = false
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (selectedDetailItem) setSelectedDetailItem(null)
        else onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      mounted.current = false
      iconQueue.current = []
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose, selectedDetailItem])

  const totalHeight = items.length * CATEGORY_DETAIL_ROW_HEIGHT
  const startIndex = Math.max(0, firstVisibleRow - CATEGORY_DETAIL_OVERSCAN)
  const endIndex = Math.min(
    items.length,
    firstVisibleRow +
      Math.ceil(CATEGORY_DETAIL_VIEWPORT_HEIGHT / CATEGORY_DETAIL_ROW_HEIGHT) +
      CATEGORY_DETAIL_OVERSCAN
  )
  const visibleItems = useMemo(
    () => items.slice(startIndex, endIndex),
    [endIndex, items, startIndex]
  )
  const visibleApplications = useMemo(() => {
    const result: InstalledApplication[] = []
    for (const item of visibleItems) {
      if (item.application) result.push(item.application)
    }
    return result
  }, [visibleItems])

  useEffect(() => {
    iconRequestTimer.current = window.setTimeout(() => {
      iconRequestTimer.current = null
      void startVisibleIconRequests(visibleApplications)
    }, CATEGORY_ICON_IDLE_DELAY_MS)
    return () => {
      if (iconRequestTimer.current !== null) {
        window.clearTimeout(iconRequestTimer.current)
        iconRequestTimer.current = null
      }
    }
  }, [startVisibleIconRequests, visibleApplications])

  async function handleOpenItem(item: CategoryDetailsItem) {
    if (!item.path) return
    setOpeningItemId(item.id)
    setError('')
    try {
      if (item.application) {
        if (!window.uninstaller?.openInstallLocation) {
          throw new Error('Uygulama konumunu açma özelliği kullanılamıyor.')
        }
        await window.uninstaller.openInstallLocation(item.application.id)
      } else {
        const api = window.diskStorageAnalyzer
        if (!api?.openInExplorer) throw new Error('Dosya Gezgini bağlantısı kullanılamıyor.')
        await api.openInExplorer(item.path)
      }
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setOpeningItemId(null)
    }
  }

  async function handleRemoveItem(item: CategoryDetailsItem) {
    if (!item.path) return
    setRemovingItemId(item.id)
    setError('')
    try {
      const result = await window.diskStorageAnalyzer?.removeCategoryItem(item.path)
      if (!result) throw new Error('Öğe kaldırma özelliği kullanılamıyor.')
      if (result.status === 'cancelled') return
      if (result.status === 'quarantined') announceQuarantineChanged()
      onItemRemoved(result.status)
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setRemovingItemId(null)
    }
  }

  function renderItemActions(item: CategoryDetailsItem) {
    return (
      <div className="flex shrink-0 gap-2">
        <button
          className="button-secondary shrink-0 px-3 text-xs"
          disabled={
            !item.path ||
            openingItemId === item.id ||
            (item.application
              ? item.application.installationState === 'orphaned' ||
                !window.uninstaller?.openInstallLocation
              : !window.diskStorageAnalyzer?.openInExplorer)
          }
          onClick={(event) => {
            event.stopPropagation()
            void handleOpenItem(item)
          }}
        >
          {openingItemId === item.id ? 'Açılıyor…' : 'Dosya Gezgininde Aç'}
        </button>
        <button
          className="button-danger shrink-0 px-3 text-xs"
          disabled={!item.path || removingItemId === item.id}
          onClick={(event) => {
            event.stopPropagation()
            void handleRemoveItem(item)
          }}
        >
          {removingItemId === item.id ? 'İşleniyor…' : 'Sil / Kaldır'}
        </button>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${group.label} kategorisi`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{group.label}</h2>
            <p className="mt-1 text-xs text-muted">
              {items.length.toLocaleString('tr-TR')} öğe · boyuta göre sıralandı
            </p>
            {hasMoreStorageItems && (
              <p className="mt-1 text-xs text-muted">
                Diskteki en büyük 100 dosya/klasör gösteriliyor; yüklü uygulamalar tam listeleniyor.
              </p>
            )}
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label="Kapat" onClick={onClose}>
            ×
          </button>
        </header>

        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            {error}
          </p>
        )}

        {items.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">Bu kategoride listelenecek öğe yok.</p>
        ) : (
          <div
            className="category-details-list max-h-[65vh] flex-1 overflow-y-auto p-3"
            role="list"
            aria-label={`${group.label} öğeleri`}
            style={{ height: Math.min(CATEGORY_DETAIL_VIEWPORT_HEIGHT, totalHeight) }}
            onScroll={(event) =>
              setFirstVisibleRow(
                Math.floor(event.currentTarget.scrollTop / CATEGORY_DETAIL_ROW_HEIGHT)
              )
            }
          >
            <div className="relative w-full" style={{ height: totalHeight }}>
              {visibleItems.map((item, index) => {
                const itemIndex = startIndex + index
                const sizeText =
                  item.application && (item.sizeBytes === null || item.sizeBytes <= 0)
                    ? item.application.sizeNote ?? 'Boyut bilinmiyor'
                    : item.sizeBytes === null
                      ? 'Boyut bilinmiyor'
                      : formatBytes(item.sizeBytes, sizeUnit)
                return (
                  <div
                    key={item.id}
                    className="category-detail-row absolute left-0 flex w-full items-center gap-3 rounded-xl border border-transparent pr-2"
                    role="listitem"
                    aria-posinset={itemIndex + 1}
                    aria-setsize={items.length}
                    tabIndex={0}
                    aria-label={`${item.name} ayrıntılarını aç`}
                    onClick={() => setSelectedDetailItem(item)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setSelectedDetailItem(item)
                      }
                    }}
                    style={{
                      top: itemIndex * CATEGORY_DETAIL_ROW_HEIGHT,
                      height: CATEGORY_DETAIL_ROW_HEIGHT - 8
                    }}
                  >
                    {item.application ? (
                      <ApplicationIcon
                        name={item.application.name}
                        category={item.application.category}
                        source={item.application.source}
                        dataUrl={iconMap[item.application.id]}
                      />
                    ) : (
                      <span
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-canvas text-accent"
                        aria-label={item.isDirectory ? 'Klasör ikonu' : 'Dosya ikonu'}
                      >
                        <svg
                          className="h-5 w-5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          aria-hidden="true"
                        >
                          {item.isDirectory ? (
                            <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
                          ) : (
                            <>
                              <path d="M7 3.5h7l5 5v12h-12z" />
                              <path d="M14 3.5v5h5M10 13h6M10 16h6" />
                            </>
                          )}
                        </svg>
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{item.name}</p>
                      <p className="mt-0.5 truncate text-xs text-muted">
                        {sizeText} · {item.typeLabel}
                      </p>
                      {item.path && (
                        <p className="mt-0.5 truncate text-[10px] text-muted" title={item.path}>
                          {item.path}
                        </p>
                      )}
                    </div>
                    {renderItemActions(item)}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
      {selectedDetailItem && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="category-item-detail-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedDetailItem(null)
          }}
        >
          <article className="application-detail-modal max-h-[85vh] w-full max-w-2xl overflow-auto rounded-2xl border border-white/10 p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wider text-accent">{group.label}</p>
                <h3 id="category-item-detail-title" className="mt-2 break-words text-xl font-semibold">
                  {selectedDetailItem.name}
                </h3>
                <p className="mt-1 text-sm text-muted">{selectedDetailItem.typeLabel}</p>
              </div>
              <button
                className="button-secondary shrink-0 px-3"
                aria-label="Ayrıntıları kapat"
                onClick={() => setSelectedDetailItem(null)}
              >
                ×
              </button>
            </div>
            <dl className="mt-5 grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted">Boyut</dt>
                <dd className="mt-1 text-sm">{formatBytes(selectedDetailItem.sizeBytes, sizeUnit)}</dd>
              </div>
              {selectedDetailItem.application && (
                <>
                  <div>
                    <dt className="text-xs text-muted">Yayıncı</dt>
                    <dd className="mt-1 text-sm">
                      {selectedDetailItem.application.publisher || 'Bilinmiyor'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Sürüm</dt>
                    <dd className="mt-1 text-sm">
                      {selectedDetailItem.application.version || 'Bilinmiyor'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Kaynak</dt>
                    <dd className="mt-1 text-sm">
                      {getApplicationSourceLabel(selectedDetailItem.application.source)}
                    </dd>
                  </div>
                </>
              )}
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">Konum</dt>
                <dd className="mt-1 break-all text-sm">
                  {selectedDetailItem.path ?? 'Konum bilgisi yok'}
                </dd>
              </div>
            </dl>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              {renderItemActions(selectedDetailItem)}
            </div>
          </article>
        </div>
      )}
    </div>
  )
})

interface TreemapRect {
  node: DiskStorageNode
  x: number
  y: number
  width: number
  height: number
}

interface TreemapDisplayRect extends TreemapRect {
  pixelWidth: number
  pixelHeight: number
  sizeLabel: string
  percentLabel: string
  showLabel: boolean
  showSize: boolean
  contentWidth: number
  contentHeight: number
  color: string
}

function getCategoryColor(category: DiskStorageNode['category']): string {
  const colors: Record<DiskStorageNode['category'], string> = {
    game: '#a3e635',
    application: '#34d399',
    microsoft: '#38bdf8',
    'mod-tool': '#c084fc',
    document: '#c084fc',
    media: '#fb923c',
    other: '#64748b'
  }
  return colors[category]
}

function getCategoryLabelForNode(category: DiskStorageNode['category']): string {
  const labels: Record<DiskStorageNode['category'], string> = {
    game: 'Oyun',
    application: 'Uygulama',
    microsoft: 'Microsoft',
    'mod-tool': 'Mod / Araç',
    document: 'Belge',
    media: 'Büyük dosya / Medya',
    other: 'Diğer'
  }
  return labels[category]
}

function layoutSortedTreemap(
  nodes: DiskStorageNode[],
  x: number,
  y: number,
  width: number,
  height: number,
  sizeBasis: AppSettings['displaySizeBasis'],
  total = nodes.reduce((sum, node) => sum + getTreemapSize(node, sizeBasis), 0)
): TreemapRect[] {
  if (nodes.length === 0) return []
  if (nodes.length === 1) {
    return [{ node: nodes[0], x, y, width, height }]
  }

  let splitIndex = 1
  let firstTotal = 0
  let bestFirstTotal = 0
  let bestDifference = Number.POSITIVE_INFINITY
  for (let index = 0; index < nodes.length - 1; index += 1) {
    firstTotal += getTreemapSize(nodes[index], sizeBasis)
    const difference = Math.abs(total / 2 - firstTotal)
    if (difference < bestDifference) {
      bestDifference = difference
      splitIndex = index + 1
      bestFirstTotal = firstTotal
    }
  }
  const firstNodes = nodes.slice(0, splitIndex)
  const secondNodes = nodes.slice(splitIndex)
  const firstRatio = total > 0 ? bestFirstTotal / total : 0.5

  if (width >= height) {
    const firstWidth = width * firstRatio
    return [
      ...layoutSortedTreemap(firstNodes, x, y, firstWidth, height, sizeBasis, bestFirstTotal),
      ...layoutSortedTreemap(
        secondNodes,
        x + firstWidth,
        y,
        width - firstWidth,
        height,
        sizeBasis,
        total - bestFirstTotal
      )
    ]
  }
  const firstHeight = height * firstRatio
  return [
    ...layoutSortedTreemap(firstNodes, x, y, width, firstHeight, sizeBasis, bestFirstTotal),
    ...layoutSortedTreemap(
      secondNodes,
      x,
      y + firstHeight,
      width,
      height - firstHeight,
      sizeBasis,
      total - bestFirstTotal
    )
  ]
}

function getTreemapSize(
  node: DiskStorageNode,
  sizeBasis: AppSettings['displaySizeBasis']
): number {
  return sizeBasis === 'allocated' ? node.allocatedSizeBytes : node.sizeBytes
}

const Treemap = memo(function Treemap({
  nodes,
  totalBytes,
  sizeBasis,
  sizeUnit,
  minimumBoxPercent,
  maxDepth,
  onDepthChange,
  onDrillDown
}: {
  nodes: DiskStorageNode[]
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
  minimumBoxPercent: number
  maxDepth: number
  onDepthChange: (depth: number) => void
  onDrillDown: (node: DiskStorageNode) => void
}) {
  const [selectedNode, setSelectedNode] = useState<DiskStorageNode | null>(null)
  const handleSelect = useCallback((node: DiskStorageNode) => setSelectedNode(node), [])

  useEffect(() => {
    setSelectedNode(null)
  }, [nodes])

  return (
    <>
      <div className="relative">
        <div className="absolute right-3 top-3 z-20 flex items-center gap-2 rounded-xl border border-white/10 bg-panel px-3 py-2">
          <label htmlFor="treemap-depth" className="text-[11px] text-muted">İç içe seviye</label>
          <select
            id="treemap-depth"
            className="min-h-7 rounded-md px-2 text-xs"
            value={maxDepth}
            onChange={(event) => onDepthChange(Number(event.target.value))}
          >
            {[1, 2, 3, 4].map((depth) => (
              <option key={depth} value={depth}>{depth}</option>
            ))}
          </select>
        </div>
        <TreemapCanvas
          nodes={nodes}
          totalBytes={totalBytes}
          sizeBasis={sizeBasis}
          sizeUnit={sizeUnit}
          minimumBoxPercent={minimumBoxPercent}
          maxDepth={maxDepth}
          onDrillDown={onDrillDown}
          onSelect={handleSelect}
        />
      </div>
      <div className="min-h-[58px] border-t border-white/10 px-5 py-3 text-xs text-muted">
        {selectedNode ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="font-medium text-ink">{selectedNode.name}</span>
            <span>{formatBytes(getTreemapSize(selectedNode, sizeBasis), sizeUnit)}</span>
            <span>{getCategoryLabelForNode(selectedNode.category)}</span>
            <span>
              {totalBytes > 0
                ? `${((getTreemapSize(selectedNode, sizeBasis) / totalBytes) * 100).toFixed(2)}% of scan`
                : '—'}
            </span>
            <span>
              {selectedNode.fileCount.toLocaleString('tr-TR')} dosya ·{' '}
              {selectedNode.folderCount.toLocaleString('tr-TR')} alt klasör
            </span>
            <span className="break-all">{selectedNode.path}</span>
          </div>
        ) : (
          'Kutuların üzerine gelin veya seçin; boyut, kategori ve tam yol burada görünür.'
        )}
      </div>
    </>
  )
})

const TreemapCanvas = memo(function TreemapCanvas({
  nodes,
  totalBytes,
  sizeBasis,
  sizeUnit,
  minimumBoxPercent,
  maxDepth,
  onDrillDown,
  onSelect
}: {
  nodes: DiskStorageNode[]
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
  minimumBoxPercent: number
  maxDepth: number
  onDrillDown: (node: DiskStorageNode) => void
  onSelect: (node: DiskStorageNode) => void
}) {
  const budget = { remaining: 500 }
  const containerRef = useRef<HTMLDivElement>(null)
  const [canvasSize, setCanvasSize] = useState({ width: 1200, height: 520 })

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const { width, height } = entry.contentRect
      setCanvasSize((current) =>
        Math.abs(current.width - width) > 1 || Math.abs(current.height - height) > 1
          ? { width, height }
          : current
      )
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={containerRef} className="treemap relative h-[520px] overflow-hidden bg-canvas/50 p-1">
      <TreemapLayer
        nodes={nodes}
        depth={1}
        maxDepth={maxDepth}
        totalBytes={totalBytes}
        sizeBasis={sizeBasis}
        sizeUnit={sizeUnit}
        minimumBoxPercent={minimumBoxPercent}
        scaleWidth={100}
        scaleHeight={100}
        canvasWidth={canvasSize.width}
        canvasHeight={canvasSize.height}
        budget={budget}
        onDrillDown={onDrillDown}
        onSelect={onSelect}
      />
    </div>
  )
})

function TreemapLayer({
  nodes,
  depth,
  maxDepth,
  totalBytes,
  sizeBasis,
  sizeUnit,
  minimumBoxPercent,
  scaleWidth,
  scaleHeight,
  canvasWidth,
  canvasHeight,
  budget,
  onDrillDown,
  onSelect
}: {
  nodes: DiskStorageNode[]
  depth: number
  maxDepth: number
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
  minimumBoxPercent: number
  scaleWidth: number
  scaleHeight: number
  canvasWidth: number
  canvasHeight: number
  budget: { remaining: number }
  onDrillDown: (node: DiskStorageNode) => void
  onSelect: (node: DiskStorageNode) => void
}) {
  const rects = useMemo(() => {
    const candidates = nodes
      .filter((node) => getTreemapSize(node, sizeBasis) > 0)
      .sort((left, right) => getTreemapSize(right, sizeBasis) - getTreemapSize(left, sizeBasis))
      .slice(0, 100)
    if (candidates.length === 0) return []

    const total = candidates.reduce((sum, node) => sum + getTreemapSize(node, sizeBasis), 0)
    let visibleNodes = candidates.filter(
      (node) => total <= 0 || getTreemapSize(node, sizeBasis) / total >= minimumBoxPercent / 100
    )
    if (visibleNodes.length === 0) visibleNodes = [candidates[0]]

    let rects = layoutSortedTreemap(visibleNodes, 0, 0, 100, 100, sizeBasis)
    for (let iteration = 0; iteration < 6; iteration += 1) {
      const largeEnough = rects.filter((rect) => {
        const pixelWidth = canvasWidth * (scaleWidth / 100) * (rect.width / 100)
        const pixelHeight = canvasHeight * (scaleHeight / 100) * (rect.height / 100)
        return pixelWidth >= 38 && pixelHeight >= 26
      })
      if (largeEnough.length === rects.length) return rects
      visibleNodes =
        largeEnough.length > 0
          ? largeEnough
              .map((rect) => rect.node)
              .sort((left, right) => getTreemapSize(right, sizeBasis) - getTreemapSize(left, sizeBasis))
          : [visibleNodes[0]]
      rects = layoutSortedTreemap(visibleNodes, 0, 0, 100, 100, sizeBasis)
    }
    const finalRects = rects.filter((rect) => {
      const pixelWidth = canvasWidth * (scaleWidth / 100) * (rect.width / 100)
      const pixelHeight = canvasHeight * (scaleHeight / 100) * (rect.height / 100)
      return pixelWidth >= 38 && pixelHeight >= 26
    })
    return finalRects.length > 0
      ? finalRects
      : layoutSortedTreemap([visibleNodes[0]], 0, 0, 100, 100, sizeBasis)
  }, [canvasHeight, canvasWidth, minimumBoxPercent, nodes, scaleHeight, scaleWidth, sizeBasis])

  const displayRects = useMemo(
    () =>
      rects.map((rect): TreemapDisplayRect => {
        const pixelWidth = canvasWidth * (scaleWidth / 100) * (rect.width / 100)
        const pixelHeight = canvasHeight * (scaleHeight / 100) * (rect.height / 100)
        const areaPercent =
          totalBytes > 0 ? (getTreemapSize(rect.node, sizeBasis) / totalBytes) * 100 : 0
        const showLabel = pixelWidth >= 36 && pixelHeight >= 22
        const showSize = pixelWidth >= 170 && pixelHeight >= 58
        const labelHeight = showSize
          ? depth === 1
            ? 47
            : 42
          : showLabel
            ? depth === 1
              ? 35
              : 25
            : 0
        return {
          ...rect,
          pixelWidth,
          pixelHeight,
          sizeLabel: formatBytes(getTreemapSize(rect.node, sizeBasis), sizeUnit),
          percentLabel: `${areaPercent.toFixed(2)}%`,
          showLabel,
          showSize,
          contentWidth: Math.max(0, pixelWidth - 6),
          contentHeight: Math.max(0, pixelHeight - labelHeight - 6),
          color: getCategoryColor(rect.node.category)
        }
      }),
    [canvasHeight, canvasWidth, depth, rects, scaleHeight, scaleWidth, sizeBasis, sizeUnit, totalBytes]
  )

  return (
    <>
      {displayRects.map((rect) => {
        if (budget.remaining <= 0) return null
        budget.remaining -= 1
        const node = rect.node
        const isDirectory = node.type === 'directory'
        const effectiveWidth = scaleWidth * rect.width / 100
        const effectiveHeight = scaleHeight * rect.height / 100
        const canNest =
          isDirectory &&
          depth < maxDepth &&
          rect.contentWidth >= 110 &&
          rect.contentHeight >= 80 &&
          node.children.length > 0 &&
          budget.remaining > 0
        return (
          <div
            key={node.path}
            className={`treemap-node ${depth === 1 ? 'treemap-node-root' : 'treemap-node-nested'} absolute`}
            style={{
              left: `${rect.x}%`,
              top: `${rect.y}%`,
              width: `${rect.width}%`,
              height: `${rect.height}%`,
              '--treemap-color': rect.color
            } as CSSProperties & { '--treemap-color': string }}
            onMouseEnter={() => onSelect(node)}
          >
            {rect.showLabel && (
              <button
                type="button"
                className={`treemap-node-label ${rect.showSize ? 'has-size' : 'compact'} ${isDirectory ? 'is-directory' : ''}`}
                onFocus={() => onSelect(node)}
                onClick={() => {
                  onSelect(node)
                  if (isDirectory) onDrillDown(node)
                }}
              >
                <span className="block truncate">{node.name}</span>
                {rect.showSize && (
                  <span className="treemap-node-size block truncate">
                    {rect.sizeLabel} · {rect.percentLabel}
                  </span>
                )}
              </button>
            )}
            {canNest && (
              <div
                className={`treemap-children absolute ${rect.showLabel ? '' : 'compact'} ${rect.showSize ? 'after-size' : ''}`}
              >
                <TreemapLayer
                  nodes={node.children}
                  depth={depth + 1}
                  maxDepth={maxDepth}
                  totalBytes={totalBytes}
                  sizeBasis={sizeBasis}
                  sizeUnit={sizeUnit}
                  minimumBoxPercent={minimumBoxPercent}
                  scaleWidth={
                    effectiveWidth *
                    (rect.pixelWidth > 0 ? rect.contentWidth / rect.pixelWidth : 0)
                  }
                  scaleHeight={
                    effectiveHeight *
                    (rect.pixelHeight > 0 ? rect.contentHeight / rect.pixelHeight : 0)
                  }
                  canvasWidth={canvasWidth}
                  canvasHeight={canvasHeight}
                  budget={budget}
                  onDrillDown={onDrillDown}
                  onSelect={onSelect}
                />
              </div>
            )}
          </div>
        )
      })}
    </>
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
    case 'riot':
      return 'Riot Games'
    case 'registry':
      return 'Windows'
  }
}

const ScanProgressCard = memo(function ScanProgressCard({
  active,
  selectedPath,
  paused,
  onPause,
  onResume,
  onCancel
}: {
  active: boolean
  selectedPath: string
  paused: boolean
  onPause: () => Promise<void>
  onResume: () => Promise<void>
  onCancel: () => Promise<void>
}) {
  const [progress, setProgress] = useState<DiskStorageProgress | null>(null)

  useEffect(() => {
    if (!active) {
      setProgress(null)
      return
    }

    setProgress({
      scannedEntries: 0,
      scannedFiles: 0,
      scannedBytes: 0,
      currentPath: selectedPath,
      estimatedTotalBytes: null,
      startedAt: Date.now()
    })
    return window.diskStorageAnalyzer?.onProgress(setProgress)
  }, [active, selectedPath])

  if (!active || !progress) return null

  const percent =
    progress.estimatedTotalBytes && progress.estimatedTotalBytes > 0
      ? Math.min(99, Math.floor((progress.scannedBytes / progress.estimatedTotalBytes) * 100))
      : null
  const elapsedSeconds = Math.max(0.1, (Date.now() - progress.startedAt) / 1000)
  const bytesPerSecond = progress.scannedBytes / elapsedSeconds
  const remainingSeconds =
    progress.estimatedTotalBytes && bytesPerSecond > 0
      ? Math.max(0, (progress.estimatedTotalBytes - progress.scannedBytes) / bytesPerSecond)
      : null

  return (
    <section
      className="scan-progress-card mb-5 rounded-2xl border border-accent/20 bg-panel p-5"
      aria-live="polite"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="scan-status-dot is-active" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold">
              {paused ? 'Tarama duraklatıldı' : 'Disk inceleniyor'}
            </h2>
            <p className="mt-1 text-xs text-muted">
              {percent === null ? 'Yaklaşık ilerleme hesaplanıyor' : `Yaklaşık tamamlanma: ${percent}%`}
            </p>
          </div>
        </div>
        <span className="rounded-full bg-accent/10 px-3 py-1 text-xs font-semibold text-accent">
          {percent === null ? 'CANLI' : `${percent}%`}
        </span>
      </div>
      <div className="scan-controls mb-4 flex flex-wrap items-center gap-3">
        <button
          className="button-secondary"
          onClick={() => void (paused ? onResume() : onPause())}
        >
          {paused ? 'Devam Et' : 'Duraklat'}
        </button>
        <span className="scan-controls-divider" aria-hidden="true" />
        <div className="flex items-center gap-2">
          <button className="button-secondary scan-cancel-button" onClick={() => void onCancel()}>
            Taramayı İptal Et
          </button>
          <span className="text-xs text-muted">İptal edilen tarama sonucu kaydedilmez.</span>
        </div>
      </div>
      <div
        className="scan-progress-track is-indeterminate"
        role="progressbar"
        aria-label="Disk tarama ilerlemesi"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div className="scan-progress-fill" style={{ width: percent === null ? undefined : `${percent}%` }} />
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <ProgressMetric label="Taranan öğe" value={progress.scannedEntries.toLocaleString('tr-TR')} />
        <ProgressMetric label="Dosya" value={progress.scannedFiles.toLocaleString('tr-TR')} />
        <ProgressMetric label="Okunan boyut" value={formatBytes(progress.scannedBytes)} />
        <ProgressMetric
          label="Tahmini kalan"
          value={remainingSeconds === null ? 'Hesaplanıyor…' : formatDuration(remainingSeconds)}
        />
      </div>
      <p
        className="mt-3 truncate rounded-lg bg-canvas/70 px-3 py-2 font-mono text-xs text-muted"
        title={progress.currentPath}
      >
        {progress.currentPath}
      </p>
    </section>
  )
})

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
