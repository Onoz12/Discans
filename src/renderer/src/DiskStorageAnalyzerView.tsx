import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { FixedSizeList, type ListChildComponentProps } from 'react-window'
import {
  computeDiskStorageGrowthDiff,
  findAncestorChain,
  removeDiskStoragePathLocally,
  removeDiskStoragePathsLocally,
  selectDuplicateRemovals,
searchScannedNodes,
  summarizeDiskStorageFiles,
  summarizeFileExtensions,
  type DeveloperItemKind,
  type DeveloperItemSafety,
  type DiskStorageBaseline,
  type DiskStorageGrowthDiff,
  type DiskStorageNode,
  type DiskStorageProgress,
  type DiskStorageResult,
  type DiskStorageScanSummary,
  type DuplicateScanResult,
  type FileAgeFilter,
  type LargeFileItem,
  type StorageCategoryFileSummaries
} from '../../shared/disk-storage-analyzer'
import {
  groupDeveloperStorageItems,
  type DeveloperStorageGroup
} from '../../shared/developer-storage-groups'
import type { InstalledApplication } from '../../shared/uninstaller'
import type { DiskStorageFolderState } from '../../shared/disk-storage-folder-state'
import type { LocalRemovalUpdate } from './disk-storage-cache'
import type { AppSettings, ListSortOrder } from '../../shared/app-settings'
import type {
  NativeContextMenuAction,
  NativeContextMenuTarget
} from '../../shared/native-context-menu'
import { sortListItems } from '../../shared/list-sorting'
import { computeVisibleDepth } from '../../shared/treemap-depth'
import DesktopOnlyNotice from './DesktopOnlyNotice'
import { ReportableError } from './FeedbackWidget'
import ListSortControl from './ListSortControl'
import LoadingStatus from './LoadingStatus'
import { ApplicationIcon } from './UninstallerSection'
import { announceQuarantineChanged } from './quarantine-events'
import { announceToast } from './toast-events'
import { createActivityId, endActivity, startActivity, updateActivity } from './activity-store'
import { getIntlLocale, t } from './i18n'
import { useDelayedLoading } from './use-delayed-loading'
import { getNativeContextMenuLabels, showNativeContextMenu } from './native-context-menu-labels'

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

function formatItemCount(count: number): string {
  const formatted = count.toLocaleString(getIntlLocale())
  return count === 1 ? t('1 öğe') : t('{count} öğe', { count: formatted })
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return t('Hesaplanıyor…')
  if (seconds < 60) return t('{count} sn', { count: Math.ceil(seconds) })
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return t('{count} dk', { count: minutes })
  return t('{hours} sa {minutes} dk', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t('Beklenmeyen bir hata oluştu.')
}

const registryGroups = [
  { key: 'game', label: 'Oyunlar', color: '#a3e635' },
  { key: 'mod-tool', label: 'Oyun modları ve araçları', color: '#c084fc' },
  { key: 'developer', label: 'Kodlama ve geliştirici araçları', color: '#22d3ee' },
  { key: 'microsoft', label: 'Microsoft uygulamaları', color: '#38bdf8' },
  { key: 'application', label: 'Uygulamalar', color: '#34d399' },
  { key: 'media', label: 'Büyük dosyalar ve medya', color: '#fb923c' }
] as const

type RegistryGroupKey = (typeof registryGroups)[number]['key']
type ApplicationsByCategory = Record<InstalledApplication['category'], InstalledApplication[]>

interface DeveloperModalItem {
  id: string
  name: string
  path: string | null
  sizeBytes: number | null
  kind: DeveloperItemKind
  safety: DeveloperItemSafety
  toolName: string
  reason: string
  application?: InstalledApplication
}

function normalizeDeveloperPath(filePath: string): string {
  return filePath.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

function getDeveloperItemReasonLabel(reasonKey: string): string {
  switch (reasonKey) {
    case 'Kodlama ajanı verisi, oturum kayıtları veya önbellek.':
      return t('Kodlama ajanı verisi, oturum kayıtları veya önbellek.')
    case 'Yerel yapay zeka model ağırlıkları veya önbelleği.':
      return t('Yerel yapay zeka model ağırlıkları veya önbelleği.')
    case 'Android SDK veya emülatör imaj dosyaları.':
      return t('Android SDK veya emülatör imaj dosyaları.')
    case 'Yeniden oluşturulabilir Android, Gradle veya mobil derleme önbelleği.':
      return t('Yeniden oluşturulabilir Android, Gradle veya mobil derleme önbelleği.')
    case 'Kod editörü veya IDE yapılandırma ve önbellek klasörü.':
      return t('Kod editörü veya IDE yapılandırma ve önbellek klasörü.')
    case 'Yeniden oluşturulabilir proje derleme veya paket önbelleği.':
      return t('Yeniden oluşturulabilir proje derleme veya paket önbelleği.')
    case 'Geliştirici araç zinciri, SDK veya konteyner disk alanı.':
      return t('Geliştirici araç zinciri, SDK veya konteyner disk alanı.')
    default:
      return t('Geliştirici araç zinciri, SDK veya konteyner disk alanı.')
  }
}

function getDeveloperSafetyLabel(safety: DeveloperItemSafety): string {
  switch (safety) {
    case 'safe-cache':
      return t('Güvenli önbellek')
    case 'review-data':
      return t('Veriyi kontrol et')
    case 'caution-runtime':
      return t('Dikkat: araç zinciri')
  }
}

function getDeveloperSafetyBadgeClass(safety: DeveloperItemSafety): string {
  switch (safety) {
    case 'safe-cache':
      return 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
    case 'review-data':
      return 'border-amber-400/30 bg-amber-400/10 text-amber-200'
    case 'caution-runtime':
      return 'border-rose-400/30 bg-rose-400/10 text-rose-200'
  }
}

function getDeveloperToolLabel(toolName: string): string {
  switch (toolName) {
    case 'Node.js Modules':
      return t('Node.js Modules')
    case 'Next.js Build Cache':
      return t('Next.js Build Cache')
    case 'Nuxt Build Cache':
      return t('Nuxt Build Cache')
    case 'Turborepo Cache':
      return t('Turborepo Cache')
    case 'SvelteKit Build Cache':
      return t('SvelteKit Build Cache')
    case 'Angular Cache':
      return t('Angular Cache')
    case 'Parcel Cache':
      return t('Parcel Cache')
    case 'Vite Cache':
      return t('Vite Cache')
    case 'Python Bytecode Cache':
      return t('Python Bytecode Cache')
    case 'Pytest Cache':
      return t('Pytest Cache')
    case 'Mypy Cache':
      return t('Mypy Cache')
    case 'Ruff Cache':
      return t('Ruff Cache')
    case 'Rust Build Target':
      return t('Rust Build Target')
    case '.NET Build Output':
      return t('.NET Build Output')
    case 'Python Virtualenv':
      return t('Python Virtualenv')
    case 'Android / Gradle Build Output':
      return t('Android / Gradle Build Output')
    case 'Android Native Build (.cxx)':
      return t('Android Native Build (.cxx)')
    case 'Dart / Flutter Cache':
      return t('Dart / Flutter Cache')
    case 'Expo Cache':
      return t('Expo Cache')
    default:
      return toolName
  }
}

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
    case 'developer':
      return applicationsByCategory.developer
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
    scannedAt?: number
    folderState?: DiskStorageFolderState
    isStale?: boolean
    lastLocalUpdate?: LocalRemovalUpdate
    previousBaseline?: DiskStorageBaseline
  } | null
  settings: AppSettings
  onResult: (
    result: DiskStorageResult | null,
    fileSummaries?: StorageCategoryFileSummaries,
    modFolders?: DiskStorageScanSummary['modFolders'],
    isStale?: boolean,
    scanMeta?: { scannedAt: number; folderState?: DiskStorageFolderState },
    localUpdate?: LocalRemovalUpdate | null
  ) => void
  onRefreshLocations?: () => Promise<void> | void
  onBusyChange: (busy: boolean) => void
  onPreparingChange: (preparing: boolean) => void
  onSettingsChange: (settings: AppSettings) => void
  onApplicationMenuAction?: (
    appId: string,
    action: Extract<NativeContextMenuAction, 'uninstall' | 'scan-leftovers'>
  ) => void
  onMoveToDrive?: (folderPath: string) => void
}

export default function DiskStorageAnalyzerView({
  selectedPath,
  scanTrigger,
  cachedSnapshot,
  settings,
  onResult,
  onRefreshLocations,
  onBusyChange,
  onPreparingChange,
  onSettingsChange,
  onApplicationMenuAction,
  onMoveToDrive
}: DiskStorageAnalyzerViewProps) {
  const desktopAvailable =
    typeof window !== 'undefined' &&
    typeof window.diskStorageAnalyzer?.listLocations === 'function' &&
    typeof window.diskStorageAnalyzer?.scan === 'function' &&
    typeof window.diskStorageAnalyzer?.onProgress === 'function'
  const [result, setResult] = useState<DiskStorageResult | null>(null)
  const [applications, setApplications] = useState<InstalledApplication[]>([])
  const [applicationsLoading, setApplicationsLoading] = useState(true)
  const [ancestors, setAncestors] = useState<DiskStorageNode[]>([])
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dataStale, setDataStale] = useState(false)
  const [lastLocalUpdate, setLastLocalUpdate] = useState<LocalRemovalUpdate | null>(null)
  const [scanId, setScanId] = useState<string | null>(null)
  const [duplicateResult, setDuplicateResult] = useState<DuplicateScanResult | null>(null)
  const [duplicatesOpen, setDuplicatesOpen] = useState(false)
  const [duplicatesBusy, setDuplicatesBusy] = useState(false)
  const [duplicateRemovingPath, setDuplicateRemovingPath] = useState<string | null>(null)
  const [scanExplorerTab, setScanExplorerTab] = useState<'search' | 'types' | 'unmatched' | null>(null)
  const [growthDiffOpen, setGrowthDiffOpen] = useState(false)
  const [growthDiffDismissedAt, setGrowthDiffDismissedAt] = useState<number | null>(null)
  const [activeCategory, setActiveCategory] = useState<RegistryGroupKey | null>(null)
  const requestId = useRef(0)
  const localUpdateSequence = useRef(0)
  const applicationLoadRequest = useRef(0)
  const lastStartedScan = useRef<string | null>(null)
  const showApplicationsLoading = useDelayedLoading(applicationsLoading)

  const handleTreemapDrillDown = useCallback((node: DiskStorageNode) => {
    setAncestors((current) => [...current, node])
  }, [])
  const handleJumpToTreemap = useCallback(
    (targetPath: string) => {
      if (!result) return
      const chain = findAncestorChain(result.children, targetPath)
      if (chain) setAncestors(chain)
      setScanExplorerTab(null)
    },
    [result]
  )
  const closeCategoryModal = useCallback(() => setActiveCategory(null), [])

  useEffect(() => {
    setActiveCategory(null)
    setScanExplorerTab(null)
setGrowthDiffOpen(false)
    setGrowthDiffDismissedAt(null)
    setScanId(null)
    setLastLocalUpdate(null)
  }, [selectedPath])

  useEffect(() => {
    if (!cachedSnapshot || cachedSnapshot.result.rootPath !== selectedPath) return
    setResult(cachedSnapshot.result)
    setDataStale(cachedSnapshot.isStale === true)
    setLastLocalUpdate(cachedSnapshot.lastLocalUpdate ?? null)
  }, [cachedSnapshot, selectedPath])

  useEffect(() => {
    let active = true
    async function loadApplications() {
      const currentRequest = ++applicationLoadRequest.current
      if (!desktopAvailable) {
        if (active && currentRequest === applicationLoadRequest.current) {
          setApplicationsLoading(false)
        }
        return
      }
      const activityId = createActivityId('disk-app-list')
      startActivity(activityId, t('Uygulama listesi yenileniyor…'))
      setApplicationsLoading(true)
      try {
        const inventory = await window.uninstaller.listInstalledApplications()
        if (!active || currentRequest !== applicationLoadRequest.current) return
        setApplications(inventory.applications)
      } catch (cause) {
        if (active && currentRequest === applicationLoadRequest.current) {
          setError(t('Yüklü uygulamalar listelenemedi: {error}', {
            error: getErrorMessage(cause)
          }))
        }
      } finally {
        endActivity(activityId)
        if (active && currentRequest === applicationLoadRequest.current) {
          setApplicationsLoading(false)
        }
      }
    }
    void loadApplications()
    return () => {
      active = false
    }
  }, [desktopAvailable])

  useEffect(() => {
    return window.diskStorageAnalyzer?.onProgress((progress) => {
      const label =
        progress.stage === 'classifying'
          ? t('Dosyalar sınıflandırılıyor')
          : progress.stage === 'preparing'
            ? t('Tarama sonuçları hazırlanıyor')
            : progress.stage === 'done'
              ? t('Tarama tamamlandı')
              : t('Disk inceleniyor')
      updateActivity('disk-scan', label)
    })
  }, [])

  useEffect(() => {
    if (!selectedPath || scanTrigger === 0) return
    const scanKey = `${selectedPath}\0${scanTrigger}`
    if (lastStartedScan.current === scanKey) return
    lastStartedScan.current = scanKey
    void handleScan()
  }, [selectedPath, scanTrigger])

  useEffect(() => {
    if (
      !result ||
      busy ||
      result.largeFileThresholdMb === settings.largeFileThresholdMb
    ) {
      return
    }
    void handleScan()
  }, [busy, result, settings.largeFileThresholdMb])

  async function handleScan(): Promise<boolean> {
    if (!selectedPath) return false
    const activeRequest = ++requestId.current
    setNotice('')
    onPreparingChange(false)
    setBusy(true)
    setPaused(false)
    onBusyChange(true)
    setScanId(null)
    setResult(null)
    onResult(null)
    setError('')
    setAncestors([])
    setActiveCategory(null)
    setDuplicateResult(null)
    setDuplicatesOpen(false)
    startActivity('disk-scan', t('Disk inceleniyor'), async () => {
      try {
        await window.diskStorageAnalyzer?.cancelScan()
      } catch (cause) {
        setError(getErrorMessage(cause))
      }
    })
    try {
      const api = window.diskStorageAnalyzer
      if (!api || typeof api.scan !== 'function') {
        throw new Error(t('Disk tarama IPC bağlantısı yüklenemedi.'))
      }
      const scanSummary: DiskStorageScanSummary = await api.scan(selectedPath)
      if (activeRequest !== requestId.current) return false
      updateActivity('disk-scan', t('Tarama sonuçları hazırlanıyor'))
      onPreparingChange(true)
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
                throw new Error(t('Tarama sonucu parçaları beklenmeyen sırada alındı.'))
              }
              parent.children.push(node)
            }
          }

        }
        const rootNode = nodesByPath.get(scanSummary.rootPath)
        if (!rootNode || nodesByPath.size !== scanSummary.nodeCount) {
          throw new Error(t('Tarama sonucu eksik alındı. Lütfen yeniden tarayın.'))
        }
        const {
          scanId: _scanId,
          nodeCount: _nodeCount,
          scannedAt: _scannedAt,
          folderState: _folderState,
          ...resultSummary
        } = scanSummary
        scanResult = { ...resultSummary, children: rootNode.children }
      } finally {
        await api.releaseResult(scanSummary.scanId)
      }
      if (activeRequest !== requestId.current) return false
      setResult(scanResult)
      setScanId(scanSummary.scanId)
      setDataStale(false)
      setLastLocalUpdate(null)
      onResult(scanResult, scanSummary.fileSummaries, scanSummary.modFolders, false, {
        scannedAt: scanSummary.scannedAt,
        folderState: scanSummary.folderState
      }, null)
      return true
    } catch (cause) {
      if (activeRequest !== requestId.current) return false
      setResult(null)
      onResult(null)
      setError(getErrorMessage(cause))
      return false
    } finally {
      if (activeRequest === requestId.current) {
        onPreparingChange(false)
        setBusy(false)
        onBusyChange(false)
        endActivity('disk-scan')
      }
    }
  }

  function applyLocalRemoval(
    itemPath: string,
    status: 'quarantined' | 'deleted',
    fallbackBytes: number | null
  ): void {
    let removedBytes = fallbackBytes
    let updatedLocally = false
    if (result) {
      const update = removeDiskStoragePathLocally(result, itemPath, applications)
      if (update) {
        updatedLocally = true
        removedBytes = update.removedNode.sizeBytes
        const nextResult = update.result
        const nextFileSummaries = summarizeDiskStorageFiles(nextResult.children)
        const localUpdate: LocalRemovalUpdate = {
          itemName: update.removedNode.name,
          itemCount: 1,
          sizeBytes: update.removedNode.sizeBytes,
          action: status,
          updatedAt: Date.now()
        }
        const scannedAt = cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt ?? Date.now()
        const syncSequence = ++localUpdateSequence.current
        const activeRootPath = nextResult.rootPath

        setResult(nextResult)
        setDataStale(false)
        setLastLocalUpdate(localUpdate)
        setAncestors((current) => {
          let children = nextResult.children
          const next: DiskStorageNode[] = []
          for (const ancestor of current) {
            const replacement = children.find((node) => node.path === ancestor.path)
            if (!replacement) break
            next.push(replacement)
            children = replacement.children
          }
          return next
        })

        void (async () => {
          const [probedState, driveSpace] = await Promise.all([
            window.diskStorageAnalyzer?.probeFolderState?.(activeRootPath).catch(() => undefined),
            window.diskStorageAnalyzer?.getDriveSpace?.(activeRootPath).catch(() => undefined)
          ])
          if (syncSequence !== localUpdateSequence.current) return
          const syncedResult: DiskStorageResult = driveSpace
            ? {
                ...nextResult,
                driveTotalBytes: driveSpace.driveTotalBytes,
                driveFreeBytes: driveSpace.driveFreeBytes
              }
            : nextResult
          const nextFolderState: DiskStorageFolderState | undefined = probedState
            ? {
                ...probedState,
                totalBytes: syncedResult.totalBytes,
                fileCount: syncedResult.fileCount,
                folderCount: syncedResult.folderCount
              }
            : undefined
          setResult(syncedResult)
          onResult(
            syncedResult,
            nextFileSummaries,
            undefined,
            false,
            { scannedAt, folderState: nextFolderState },
            localUpdate
          )
          void onRefreshLocations?.()
        })()
      } else {
        onResult(result, undefined, undefined, true)
        void onRefreshLocations?.()
      }
    }
    if (!updatedLocally) {
      setDataStale(true)
      setLastLocalUpdate(null)
    }
    const count = 1
    const size = removedBytes === null ? '' : formatBytes(removedBytes, settings.displaySizeUnit)
    if (status === 'quarantined') {
      announceToast(
        removedBytes === null
          ? t('{count} öğe karantinaya alındı.', { count })
          : t('{count} öğe karantinaya alındı ({size})', { count, size })
      )
    } else {
      announceToast(
        removedBytes === null
          ? t('{count} öğe silindi.', { count })
          : t('{count} öğe silindi ({size})', { count, size })
      )
    }
  }

  function applyBatchLocalRemoval(
    itemPaths: string[],
    status: 'quarantined' | 'deleted',
    fallbackBytes: number
  ): void {
    if (itemPaths.length === 0) return
    let removedCount = itemPaths.length
    let removedBytes = fallbackBytes
    let updatedLocally = false
    if (result) {
      const batchUpdate = removeDiskStoragePathsLocally(result, itemPaths, applications)
      if (batchUpdate.removedNodes.length > 0 && batchUpdate.missedPaths.length === 0) {
        updatedLocally = true
        removedCount = batchUpdate.removedNodes.length
        removedBytes = batchUpdate.removedNodes.reduce((sum, node) => sum + node.sizeBytes, 0)
        const nextResult = batchUpdate.result
        const nextFileSummaries = summarizeDiskStorageFiles(nextResult.children)
        const localUpdate: LocalRemovalUpdate = {
          itemName: batchUpdate.removedNodes[0].name,
          itemCount: batchUpdate.removedNodes.length,
          sizeBytes: removedBytes,
          action: status,
          updatedAt: Date.now()
        }
        const scannedAt = cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt ?? Date.now()
        const syncSequence = ++localUpdateSequence.current
        const activeRootPath = nextResult.rootPath

        setResult(nextResult)
        setDataStale(false)
        setLastLocalUpdate(localUpdate)
        setAncestors((current) => {
          let children = nextResult.children
          const next: DiskStorageNode[] = []
          for (const ancestor of current) {
            const replacement = children.find((node) => node.path === ancestor.path)
            if (!replacement) break
            next.push(replacement)
            children = replacement.children
          }
          return next
        })

        void (async () => {
          const [probedState, driveSpace] = await Promise.all([
            window.diskStorageAnalyzer?.probeFolderState?.(activeRootPath).catch(() => undefined),
            window.diskStorageAnalyzer?.getDriveSpace?.(activeRootPath).catch(() => undefined)
          ])
          if (syncSequence !== localUpdateSequence.current) return
          const syncedResult: DiskStorageResult = driveSpace
            ? {
                ...nextResult,
                driveTotalBytes: driveSpace.driveTotalBytes,
                driveFreeBytes: driveSpace.driveFreeBytes
              }
            : nextResult
          const nextFolderState: DiskStorageFolderState | undefined = probedState
            ? {
                ...probedState,
                totalBytes: syncedResult.totalBytes,
                fileCount: syncedResult.fileCount,
                folderCount: syncedResult.folderCount
              }
            : undefined
          setResult(syncedResult)
          onResult(
            syncedResult,
            nextFileSummaries,
            undefined,
            false,
            { scannedAt, folderState: nextFolderState },
            localUpdate
          )
          void onRefreshLocations?.()
        })()
      } else {
        onResult(result, undefined, undefined, true)
        void onRefreshLocations?.()
      }
    }
    if (!updatedLocally) {
      setDataStale(true)
      setLastLocalUpdate(null)
    }
    const size = formatBytes(removedBytes, settings.displaySizeUnit)
    announceToast(
      status === 'quarantined'
        ? t('{count} öğe karantinaya alındı ({size})', { count: removedCount, size })
        : t('{count} öğe silindi ({size})', { count: removedCount, size })
    )
  }

  async function handleFindDuplicates() {
    const api = window.diskStorageAnalyzer
    if (!api?.findDuplicates) {
      setError(t('Bu işlem için yeniden tarama gerekiyor.'))
      return
    }
    if (!scanId) {
      setError(t('Bu işlem için yeniden tarama gerekiyor.'))
      return
    }
    const activityId = createActivityId('duplicate-scan')
    startActivity(activityId, t('Yinelenen dosyalar taranıyor…'))
    setDuplicatesBusy(true)
    setError('')
    try {
      const result = await api.findDuplicates(scanId)
      setDuplicateResult(result)
      setDuplicatesOpen(true)
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setDuplicatesBusy(false)
    }
  }

  async function handleQuarantineDuplicate(filePath: string, sizeBytes: number) {
    if (!scanId) return
    const activityId = createActivityId('duplicate-quarantine')
    startActivity(activityId, t('Öğe kaldırılıyor…'))
    setDuplicateRemovingPath(filePath)
    try {
      const api = window.diskStorageAnalyzer
      if (!api?.removeCategoryItem) throw new Error(t('Öğe kaldırma özelliği kullanılamıyor.'))
      const result = await api.removeCategoryItem(
        { kind: 'scan-item', path: filePath, scanId },
        'quarantine',
        getNativeContextMenuLabels()
      )
      if (result.status === 'cancelled') return
      if (result.status === 'quarantined') announceQuarantineChanged()
      applyLocalRemoval(filePath, result.status, sizeBytes)
      setDuplicateResult((current) => {
        if (!current) return current
        const groups = current.groups
          .map((group) => ({
            ...group,
            files: group.files.filter((file) => file !== filePath)
          }))
          .filter((group) => group.files.length >= 2)
        const totalWastedBytes = groups.reduce(
          (total, group) => total + group.sizeBytes * (group.files.length - 1),
          0
        )
        return { ...current, groups, totalWastedBytes }
      })
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setDuplicateRemovingPath(null)
    }
  }

  async function handleNativeContextMenu(
    target: NativeContextMenuTarget,
    fallbackPath: string,
    fallbackBytes: number | null
  ): Promise<void> {
    try {
      const action = await showNativeContextMenu(target)
      if (!action) return
      if (action === 'open') {
        if (target.kind === 'application') {
          await window.uninstaller.openInstallLocation(target.appId)
        } else {
          const api = window.diskStorageAnalyzer
          if (!api?.openInExplorer) throw new Error(t('Dosya Gezgini bağlantısı kullanılamıyor.'))
          await api.openInExplorer(target)
        }
        return
      }
      if (action === 'copy') {
        const api = window.nativeContextMenu
        if (!api) throw new Error(t('Bağlam menüsü kullanılamıyor.'))
        await api.copyPath(target)
        return
      }
      if (action === 'move-to-drive') {
        onMoveToDrive?.(fallbackPath)
        return
      }
      if (action === 'uninstall' || action === 'scan-leftovers') {
        if (target.kind === 'application') {
          onApplicationMenuAction?.(target.appId, action)
        }
        return
      }

      const activityId = createActivityId('context-menu-remove')
      startActivity(activityId, t('Öğe kaldırılıyor…'))
      try {
        const api = window.diskStorageAnalyzer
        if (!api?.removeCategoryItem) throw new Error(t('Öğe kaldırma özelliği kullanılamıyor.'))
        const result = await api.removeCategoryItem(target, action, getNativeContextMenuLabels())
        if (result.status === 'cancelled') return
        if (result.status === 'quarantined') announceQuarantineChanged()
        applyLocalRemoval(fallbackPath, result.status, fallbackBytes)
      } finally {
        endActivity(activityId)
      }
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    }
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
      setError(t('Disk taraması durduruldu.'))
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }, [])

  const growthDiff = useMemo<DiskStorageGrowthDiff | null>(() => {
    const baseline = cachedSnapshot?.previousBaseline
    if (!result || !baseline) return null
    const normalize = (value: string) =>
      value.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
    if (normalize(baseline.rootPath) !== normalize(result.rootPath)) return null
    const currentScannedAt = cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt ?? Date.now()
    const diff = computeDiskStorageGrowthDiff(baseline, result, currentScannedAt)
    if (diff.growing.length === 0 && diff.shrinking.length === 0) return null
    return diff
  }, [cachedSnapshot, result])
  const showGrowthDiffStrip =
    growthDiff !== null && growthDiffDismissedAt !== growthDiff.currentScannedAt

  const handleJumpToGrowthFolder = useCallback(
    (targetPath: string) => {
      if (!result) return
      const chain = findAncestorChain(result.children, targetPath)
      if (chain) setAncestors(chain)
      setGrowthDiffOpen(false)
    },
    [result]
  )

  const categoryBytesForDisplay = useMemo(() => {
    if (!result) return null
    if (settings.displaySizeBasis === 'logical') return result.categoryBytes
    const totals = {
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      developer: 0,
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
              node.category === 'developer' ||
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
        label: t('Oyunlar'),
        bytes: categoryBytes.game,
        color: '#a3e635'
      },
      {
        key: 'application',
        label: t('Uygulamalar ve oyun araçları'),
        bytes:
          categoryBytes.application +
          categoryBytes.microsoft +
          categoryBytes.modTool,
        color: '#38bdf8'
      },
      {
        key: 'developer',
        label: t('Kodlama ve geliştirici araçları'),
        bytes: categoryBytes.developer,
        color: '#22d3ee'
      },
      {
        key: 'document',
        label: t('Belgeler'),
        bytes: categoryBytes.document,
        color: '#c084fc'
      },
      {
        key: 'media',
        label: t('Büyük dosyalar ve medya'),
        bytes: categoryBytes.media,
        color: '#fb923c'
      },
      {
        key: 'other',
        label: t('Diğer dosyalar'),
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
  const childrenTotalBytes = useMemo(
    () => children.reduce((sum, node) => sum + getNodeSize(node), 0),
    [children, getNodeSize]
  )
  const applicationsByCategory = useMemo(() => {
    const groups: Record<InstalledApplication['category'], InstalledApplication[]> = {
      game: [],
      mod: [],
      developer: [],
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
  const getApplicationScanSize = useCallback(
    (application: InstalledApplication) =>
      settings.displaySizeBasis === 'allocated'
        ? result?.applicationAllocatedSizes?.[application.id] ?? null
        : result?.applicationSizes?.[application.id] ?? null,
    [result, settings.displaySizeBasis]
  )
  const developerAppItems = useMemo<DeveloperModalItem[]>(() => {
    const items: DeveloperModalItem[] = []
    for (const application of applicationsByCategory.developer) {
      items.push({
        id: `application:${application.id}`,
        name: application.name,
        path: application.installLocation || null,
        sizeBytes: getApplicationScanSize(application),
        kind: 'ide-editor',
        safety: 'review-data',
        toolName: application.name,
        reason: t('Kurulu geliştirici yazılımı'),
        application
      })
    }
    return items
  }, [applicationsByCategory.developer, getApplicationScanSize])
  const developerFolderGroups = useMemo(() => {
    const seenPaths = new Set<string>()
    for (const application of applicationsByCategory.developer) {
      if (application.installLocation) {
        seenPaths.add(normalizeDeveloperPath(application.installLocation))
      }
    }
    const items = (result?.developerItems ?? []).filter(
      (item) => !seenPaths.has(normalizeDeveloperPath(item.path))
    )
    return groupDeveloperStorageItems(items)
  }, [applicationsByCategory.developer, result])
  const developerFolderCount = useMemo(
    () => developerFolderGroups.reduce((sum, group) => sum + group.folderCount, 0),
    [developerFolderGroups]
  )
  const categoryItemCounts = useMemo<Record<RegistryGroupKey, number>>(() => ({
    game: applicationsByCategory.game.length,
    'mod-tool': applicationsByCategory.mod.length,
    developer: developerFolderGroups.length + developerAppItems.length,
    microsoft: applicationsByCategory.microsoft.length,
    application: applicationsByCategory['desktop-application'].length,
    media: result?.largeFiles?.length ?? 0
  }), [applicationsByCategory, developerAppItems.length, developerFolderGroups.length, result])
  const categoryDetails = useMemo<CategoryDetailsData>(() => {
    if (!activeCategory || !result) return { items: [], hasMoreStorageItems: false }
    const categoryApplications = getApplicationsForGroup(activeCategory, applicationsByCategory)
    if (activeCategory !== 'media' && activeCategory !== 'developer') {
      return {
        items: categoryApplications.map((application) => ({
          id: `application:${application.id}`,
          name: application.name,
          sizeBytes: getApplicationScanSize(application),
          typeLabel: `${application.kind === 'game' ? t('Oyun') : t('Uygulama')} · ${t('Yüklü')} · ${getApplicationSourceLabel(application.source)}`,
          path: application.installLocation || null,
          isDirectory: true,
          application
        })),
        hasMoreStorageItems: false
      }
    }

    return { items: [], hasMoreStorageItems: false }
  }, [activeCategory, applicationsByCategory, getApplicationScanSize, result])

  return (
    <section>
      <div className="mb-8">
        <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">
          {t('Genel bakış')}
        </p>
        <h1 className="text-4xl font-semibold tracking-tight">{t('Neler disk alanınızı kullanıyor?')}</h1>
        <p className="mt-3 max-w-2xl text-muted">
          {selectedPath
            ? t('{path} üzerindeki büyük alanlar ve uygulamalar burada özetlenir.', { path: selectedPath })
            : t('Diskteki büyük alanları ve uygulamaları sade bir özetle görün.')}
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
          <ReportableError message={error} />
        </div>
      )}
      {!dataStale && lastLocalUpdate && result && (
        <div
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/25 bg-accent/5 px-4 py-2.5 text-xs text-ink"
          role="status"
        >
          <div className="min-w-0">
            <p>
              {lastLocalUpdate.itemCount === 1
                ? t('Öğe kaldırıldıktan sonra boyutlar otomatik güncellendi: {name} (-{size})', {
                    name: lastLocalUpdate.itemName,
                    size: formatBytes(lastLocalUpdate.sizeBytes, settings.displaySizeUnit)
                  })
                : t('{count} geçici dosya temizlendikten sonra boyutlar otomatik güncellendi (-{size})', {
                    count: lastLocalUpdate.itemCount.toLocaleString(getIntlLocale()),
                    size: formatBytes(lastLocalUpdate.sizeBytes, settings.displaySizeUnit)
                  })}
            </p>
            {(cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt) && (
              <p className="mt-0.5 text-[11px] text-muted">
                {t('Tam tarama: {time}', {
                  time: new Date(
                    cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt ?? Date.now()
                  ).toLocaleString(getIntlLocale())
                })}
              </p>
            )}
          </div>
          <button
            className="shrink-0 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-muted transition hover:text-ink"
            type="button"
            onClick={() => setLastLocalUpdate(null)}
          >
            {t('Kapat')}
          </button>
        </div>
      )}
      {dataStale && result && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-yellow-400/30 bg-yellow-400/10 px-4 py-3 text-sm text-yellow-100" role="alert">
          <div className="min-w-0">
            <p className="font-semibold">{t('Veriler eskimiş olabilir.')}</p>
            <p className="mt-1 text-yellow-100/90">
              {t('Son taramadan sonra klasörde değişiklikler olmuş olabilir. Sonuçlar güncel olmayabilir; yeniden tarama önerilir.')}
            </p>
            {(cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt) && (
              <p className="mt-1 text-xs text-yellow-100/75">
                {t('Son tarama: {time}', {
                  time: new Date(
                    cachedSnapshot?.scannedAt ?? cachedSnapshot?.cachedAt ?? Date.now()
                  ).toLocaleString(getIntlLocale())
                })}
              </p>
            )}
          </div>
          <button className="button-secondary shrink-0" disabled={busy} onClick={() => void handleScan()}>
            {t('Yeniden Tara')}
          </button>
        </div>
      )}
      {notice && (
        <p className="mb-5 rounded-xl border border-accent/20 bg-accent/5 px-4 py-3 text-sm text-accent" role="status">
          {notice}
        </p>
      )}

      {result ? (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3 text-xs text-muted">
            <span>
              {result.fileCount.toLocaleString(getIntlLocale())} {t('dosya')} · {result.folderCount.toLocaleString(getIntlLocale())} {t('klasör')} ·{' '}
              {formatBytes(displayedTotalBytes, settings.displaySizeUnit)}{' '}
              {settings.displaySizeBasis === 'allocated' ? t('ayrılmış alan') : t('mantıksal boyut')} ·{' '}
              {settings.displaySizeBasis === 'allocated'
                ? formatBytes(result.totalBytes, settings.displaySizeUnit) + ` ${t('mantıksal')}`
                : formatBytes(result.allocatedTotalBytes, settings.displaySizeUnit) + ` ${t('ayrılmış')}`}
            </span>
          </div>
          {result.truncated && (
            <p className="mb-4 text-xs text-yellow-200">
              {t('Tarama, ayarlardaki maksimum klasör derinliğinde durduruldu; bazı boyutlar eksik olabilir.')}
            </p>
          )}
          {showApplicationsLoading && (
            <LoadingStatus label={t('Yüklü uygulamalar okunuyor…')} />
          )}
          <section className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {registryGroups.map((group) => {
              const categoryTotals = categoryBytesForDisplay ?? result.categoryBytes
              const fileBytes =
                group.key === 'media'
                  ? categoryTotals.media
                  : group.key === 'mod-tool'
                    ? categoryTotals.modTool
                    : categoryTotals[group.key]
              const sharePercent =
                displayedTotalBytes > 0
                  ? Math.min(100, Math.max(0, (fileBytes / displayedTotalBytes) * 100))
                  : 0
              const sizeLabel = formatBytes(fileBytes, settings.displaySizeUnit)
              const itemCountLabel = formatItemCount(categoryItemCounts[group.key])
              return (
                <article
                  key={group.key}
                  className="dashboard-category-card cursor-pointer rounded-2xl border border-white/10 bg-panel p-3.5"
                  role="button"
                  tabIndex={0}
                  aria-haspopup="dialog"
                  aria-label={t('{name} ayrıntılarını aç', {
                    name: `${t(group.label)} · ${sizeLabel} · ${itemCountLabel}`
                  })}
                  onClick={() => setActiveCategory(group.key)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setActiveCategory(group.key)
                    }
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-sm font-semibold leading-5">{t(group.label)}</h2>
                    <svg
                      className="dashboard-category-chevron h-4 w-4 shrink-0"
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M7.5 5l5 5-5 5" />
                    </svg>
                  </div>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold tabular-nums" style={{ color: group.color }}>
                      {sizeLabel}
                    </span>
                    <span className="dashboard-category-count truncate text-[11px] text-muted tabular-nums">
                      {itemCountLabel}
                    </span>
                  </div>
                  <div
                    className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/5"
                    role="img"
                    aria-label={`${t(group.label)} ${sharePercent.toFixed(1)}%`}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${sharePercent}%`, backgroundColor: group.color }}
                    />
                  </div>
                </article>
              )
            })}
          </section>
          {showGrowthDiffStrip && growthDiff && (
            <section
              className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-panel px-4 py-3 text-xs"
              role="status"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink">{t('Son taramadan beri değişiklikler')}</span>
                  <span
                    className={`rounded-md border px-2 py-0.5 font-semibold tabular-nums ${
                      growthDiff.netDeltaBytes > 0
                        ? 'border-amber-400/30 bg-amber-400/10 text-amber-200'
                        : growthDiff.netDeltaBytes < 0
                          ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                          : 'border-white/10 bg-canvas text-muted'
                    }`}
                  >
                    {growthDiff.netDeltaBytes > 0 ? '+' : growthDiff.netDeltaBytes < 0 ? '-' : ''}
                    {formatBytes(Math.abs(growthDiff.netDeltaBytes), settings.displaySizeUnit)}
                  </span>
                  <span className="text-[11px] text-muted">
                    {t('Önceki tarama: {time}', {
                      time: new Date(growthDiff.previousScannedAt).toLocaleString(getIntlLocale())
                    })}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {[...growthDiff.growing.slice(0, 2), ...growthDiff.shrinking.slice(0, growthDiff.growing.length > 0 ? 1 : 2)]
                    .slice(0, 2)
                    .map((entry) => (
                      <span
                        key={entry.path}
                        className="rounded-full border border-white/10 bg-canvas/70 px-2.5 py-0.5 text-[11px] text-muted tabular-nums"
                        title={entry.path}
                      >
                        {entry.name} {entry.deltaBytes > 0 ? '+' : '-'}
                        {formatBytes(Math.abs(entry.deltaBytes), settings.displaySizeUnit)}
                      </span>
                    ))}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  className="button-secondary px-3 text-xs"
                  type="button"
                  onClick={() => setGrowthDiffOpen(true)}
                >
                  {t('Değişiklikleri gör')}
                </button>
                <button
                  className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-muted transition hover:text-ink"
                  type="button"
                  aria-label={t('Kapat')}
                  onClick={() => setGrowthDiffDismissedAt(growthDiff.currentScannedAt)}
                >
                  ×
                </button>
              </div>
            </section>
          )}
          <section className="mb-5 rounded-2xl border border-white/10 bg-panel p-5">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">{t('Disk alanı dağılımı')}</h2>
                <p className="mt-1 text-xs text-muted">
                  {t('Sınıflandırma, kurulu uygulama kayıtları ve dosya yollarına göre yapılır.')}
                </p>
              </div>
              <span className="text-sm text-muted">
                {result.driveTotalBytes !== null
                  ? t('{free} boş / {total}', { free: formatBytes(result.driveFreeBytes ?? 0, settings.displaySizeUnit), total: formatBytes(result.driveTotalBytes, settings.displaySizeUnit) })
                  : t('{size} taranan', { size: formatBytes(result.totalBytes, settings.displaySizeUnit) })}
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
                {t('Microsoft')}: {formatBytes((categoryBytesForDisplay ?? result.categoryBytes).microsoft, settings.displaySizeUnit)}
              </span>
              <span>
                {t('Oyun modları / üçüncü parti araçlar')}: {formatBytes((categoryBytesForDisplay ?? result.categoryBytes).modTool, settings.displaySizeUnit)}
              </span>
            </div>
          </section>
          <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard label={t('Ne kadar yer kaplıyor')} value={formatBytes(displayedTotalBytes, settings.displaySizeUnit)} />
            <SummaryCard label={t('Dosya')} value={result.fileCount.toLocaleString(getIntlLocale())} />
            <SummaryCard label={t('Klasör')} value={result.folderCount.toLocaleString(getIntlLocale())} />
          </div>
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <button
              className="button-secondary"
              disabled={busy || duplicatesBusy || !scanId}
              onClick={() => void handleFindDuplicates()}
            >
              {duplicatesBusy ? t('Yinelenen dosyalar taranıyor…') : t('Yinelenen dosyaları bul')}
            </button>
            {duplicateResult && (
              <button
                className="button-secondary"
                disabled={busy || duplicatesBusy}
                onClick={() => setDuplicatesOpen(true)}
              >
                {t('Yinelenen dosyalar')} ({duplicateResult.groups.length})
              </button>
            )}
            <button
              className="button-secondary"
              disabled={busy || !result}
              onClick={() => setScanExplorerTab('search')}
            >
              {t('Ara ve dosya türleri')}
            </button>
            {(result.unknownFolders?.length ?? 0) > 0 && (
              <button
                className="button-secondary"
                disabled={busy}
                onClick={() => setScanExplorerTab('unmatched')}
              >
                {t('Tanınmayan büyük klasörler ({count})', {
                  count: (result.unknownFolders?.length ?? 0).toLocaleString(getIntlLocale())
                })}
              </button>
            )}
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
                    {t('← Üst klasör')}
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
                {t('{count} öğe', { count: children.length })} · {formatBytes(childrenTotalBytes, settings.displaySizeUnit)} · {settings.displaySizeBasis === 'allocated' ? t('ayrılmış alan') : t('mantıksal boyut')}
              </span>
            </div>
            {children.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-muted">{t('Bu konumda öğe bulunamadı.')}</p>
            ) : (
              <>
                <Treemap
                  nodes={children}
                  scanId={scanId}
                  totalBytes={childrenTotalBytes}
                  sizeBasis={settings.displaySizeBasis}
                  sizeUnit={settings.displaySizeUnit}
                  minimumBoxPercent={settings.treemapMinBoxPercent}
                  depthPreference={settings.treemapDepth}
                  onDepthChange={(treemapDepth) =>
                    onSettingsChange({ ...settings, treemapDepth })
                  }
                  locationLabel={
                    ancestors.length > 0 ? ancestors[ancestors.length - 1].path : result.rootPath
                  }
                  onNavigateUp={
                    ancestors.length > 0
                      ? () => setAncestors((current) => current.slice(0, -1))
                      : undefined
                  }
                  onDrillDown={handleTreemapDrillDown}
                  onContextMenu={(node) => {
                    if (scanId) {
                      void handleNativeContextMenu(
                        { kind: 'scan-item', path: node.path, scanId },
                        node.path,
                        node.sizeBytes
                      )
                    }
                  }}
                />
              </>
            )}
          </div>
          {settings.showAdvancedDetails &&
            ((result.unknownFolders?.length ?? 0) > 0 || result.skippedCount > 0) && (
              <section className="mt-5 space-y-3">
                {(result.unknownFolders?.length ?? 0) > 0 && (
                  <details className="rounded-2xl border border-white/10 bg-panel px-5 py-4">
                    <summary className="cursor-pointer text-sm font-semibold text-ink">
                      {t('Tanınmayan büyük klasörler')}
                    </summary>
                    <p className="mt-2 text-xs text-muted">
                      {t('Kurulu uygulama kaydıyla eşleşmeyen, 1 GB üzerindeki klasörler.')}
                    </p>
                    <ul className="mt-3 space-y-2">
                      {result.unknownFolders?.map((folder) => (
                        <li
                          key={folder.path}
                          className="flex flex-wrap justify-between gap-2 text-xs"
                          title={folder.path}
                          onContextMenu={(event) => {
                            if (!scanId) return
                            event.preventDefault()
                            event.stopPropagation()
                            void handleNativeContextMenu(
                              { kind: 'scan-item', path: folder.path, scanId },
                              folder.path,
                              folder.sizeBytes
                            )
                          }}
                        >
                          <span className="break-all text-muted">{folder.path}</span>
                          <span className="shrink-0 text-ink">
                            {formatBytes(
                              settings.displaySizeBasis === 'allocated'
                                ? folder.allocatedSizeBytes ?? folder.sizeBytes
                                : folder.sizeBytes,
                              settings.displaySizeUnit
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {result.skippedCount > 0 && (
                  <details className="rounded-2xl border border-white/10 bg-panel px-5 py-4">
                    <summary className="cursor-pointer text-sm font-semibold text-ink">
                      {t('Okunamayan öğelerin ayrıntıları ({count})', {
                        count: result.skippedItems?.length.toLocaleString(getIntlLocale()) ?? '0'
                      })}
                      <span className="ml-2 text-xs font-normal text-muted">
                        {t('{count} öğe okunamadı', {
                          count: result.skippedCount.toLocaleString(getIntlLocale())
                        })}
                      </span>
                    </summary>
                    <p className="mt-2 text-xs text-muted">
                      {t('Bu öğeler tarama dışında bırakıldı. Dosya veya klasörler silinmedi.')}
                    </p>
                    {result.skippedItems && result.skippedItems.length > 0 && (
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
                    )}
                  </details>
                )}
              </section>
            )}
        </>
      ) : (
        <div className="rounded-2xl border border-dashed border-white/10 bg-panel/50 px-6 py-12 text-center">
          <p className="text-lg font-medium">{t('İnceleme hazır')}</p>
          <p className="mt-2 text-sm text-muted">
            {t('Sürücü veya klasör seçip taramayı başlatın. Dosyalar silinmez ya da değiştirilmez.')}
          </p>
        </div>
      )}
      {activeCategory === 'media' && (
        <LargeFilesModal
          files={result?.largeFiles ?? []}
          scanId={scanId}
          sizeUnit={settings.displaySizeUnit}
          sizeBasis={settings.displaySizeBasis}
          sortOrder={settings.listSortOrder}
          onSortOrderChange={(listSortOrder) =>
            onSettingsChange({ ...settings, listSortOrder })
          }
          onClose={closeCategoryModal}
          onContextMenu={(file) => {
            if (scanId) {
              void handleNativeContextMenu(
                { kind: 'scan-item', path: file.path, scanId },
                file.path,
                file.sizeBytes
              )
            }
          }}
          onQuarantined={(file) =>
            applyLocalRemoval(file.path, 'quarantined', file.sizeBytes)
          }
          onBatchQuarantined={(paths, totalBytes) =>
            applyBatchLocalRemoval(paths, 'quarantined', totalBytes)
          }
        />
      )}
      {scanExplorerTab && result && (
        <ScanExplorerModal
          result={result}
          initialTab={scanExplorerTab}
          scanId={scanId}
          sizeUnit={settings.displaySizeUnit}
          sizeBasis={settings.displaySizeBasis}
          sortOrder={settings.listSortOrder}
          onSortOrderChange={(listSortOrder) =>
            onSettingsChange({ ...settings, listSortOrder })
          }
          onJumpToTreemap={handleJumpToTreemap}
          onClose={() => setScanExplorerTab(null)}
          onContextMenu={(targetPath, sizeBytes) => {
            if (scanId) {
              void handleNativeContextMenu(
                { kind: 'scan-item', path: targetPath, scanId },
                targetPath,
                sizeBytes
              )
            }
          }}
          onItemRemoved={(targetPath, status, sizeBytes) =>
            applyLocalRemoval(targetPath, status, sizeBytes)
          }
        />
      )}
      {growthDiffOpen && growthDiff && (
        <GrowthDiffModal
          diff={growthDiff}
          scanId={scanId}
          sizeUnit={settings.displaySizeUnit}
          onJumpToFolder={handleJumpToGrowthFolder}
          onClose={() => setGrowthDiffOpen(false)}
        />
      )}
      {duplicatesOpen && duplicateResult && (
        <DuplicatesModal
          result={duplicateResult}
          scanId={scanId}
          nodes={result?.children ?? []}
          sizeUnit={settings.displaySizeUnit}
          removingPath={duplicateRemovingPath}
          onQuarantine={(filePath, sizeBytes) =>
            void handleQuarantineDuplicate(filePath, sizeBytes)
          }
          onBatchQuarantined={(removedPaths, totalBytes) => {
            const removedSet = new Set(removedPaths.map((p) => p.toLocaleLowerCase('en-US')))
            applyBatchLocalRemoval(removedPaths, 'quarantined', totalBytes)
            setDuplicateResult((current) => {
              if (!current) return current
              const groups = current.groups
                .map((group) => ({
                  ...group,
                  files: group.files.filter(
                    (file) => !removedSet.has(file.toLocaleLowerCase('en-US'))
                  )
                }))
                .filter((group) => group.files.length >= 2)
              const totalWastedBytes = groups.reduce(
                (total, group) => total + group.sizeBytes * (group.files.length - 1),
                0
              )
              return { ...current, groups, totalWastedBytes }
            })
          }}
          onClose={() => setDuplicatesOpen(false)}
        />
      )}
      {activeCategory === 'developer' && (
        <DeveloperToolsModal
          items={developerAppItems}
          groups={developerFolderGroups}
          sizeBasis={settings.displaySizeBasis}
          scanId={scanId}
          sizeUnit={settings.displaySizeUnit}
          sortOrder={settings.listSortOrder}
          onSortOrderChange={(listSortOrder) =>
            onSettingsChange({ ...settings, listSortOrder })
          }
          onClose={closeCategoryModal}
          onContextMenu={(item) => {
            if (item.application) {
              void handleNativeContextMenu(
                { kind: 'application', appId: item.application.id },
                item.path ?? item.application.installLocation,
                item.sizeBytes
              )
            } else if (item.path && scanId) {
              void handleNativeContextMenu(
                { kind: 'scan-item', path: item.path, scanId },
                item.path,
                item.sizeBytes
              )
            }
          }}
          onItemRemoved={(item, status) =>
            item.path && applyLocalRemoval(item.path, status, item.sizeBytes)
          }
          onBatchRemoved={(paths, totalBytes) =>
            applyBatchLocalRemoval(paths, 'quarantined', totalBytes)
          }
          onMoveToDrive={onMoveToDrive}
        />
      )}
      {activeCategory && activeCategory !== 'media' && activeCategory !== 'developer' && (
        <CategoryDetailsModal
          group={registryGroups.find((group) => group.key === activeCategory) ?? registryGroups[0]}
          items={categoryDetails.items}
          scanId={scanId}
          hasMoreStorageItems={categoryDetails.hasMoreStorageItems}
          sizeUnit={settings.displaySizeUnit}
          sortOrder={settings.listSortOrder}
          onSortOrderChange={(listSortOrder) =>
            onSettingsChange({ ...settings, listSortOrder })
          }
          onClose={closeCategoryModal}
          onContextMenu={(item) => {
            if (item.application) {
              void handleNativeContextMenu(
                { kind: 'application', appId: item.application.id },
                item.path ?? item.application.installLocation,
                item.sizeBytes
              )
            } else if (item.path && scanId) {
              void handleNativeContextMenu(
                { kind: 'scan-item', path: item.path, scanId },
                item.path,
                item.sizeBytes
              )
            }
          }}
          onItemRemoved={(item, status) =>
            item.path && applyLocalRemoval(item.path, status, item.sizeBytes)
          }
          onMoveToDrive={onMoveToDrive}
        />
      )}
    </section>
  )
}

function buildModifiedByPath(nodes: readonly DiskStorageNode[]): Map<string, number> {
  const map = new Map<string, number>()
  const stack: DiskStorageNode[] = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (node.type === 'directory') {
      for (const child of node.children) stack.push(child)
    } else if (node.modifiedAt && node.modifiedAt > 0) {
      map.set(node.path.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US'), node.modifiedAt)
    }
  }
  return map
}

type ScanExplorerTab = 'search' | 'types' | 'unmatched'

function ScanExplorerModal({
  result,
  initialTab,
  scanId,
  sizeUnit,
  sizeBasis,
  sortOrder,
  onSortOrderChange,
  onJumpToTreemap,
  onClose,
  onContextMenu,
  onItemRemoved
}: {
  result: DiskStorageResult
  initialTab: ScanExplorerTab
  scanId: string | null
  sizeUnit: AppSettings['displaySizeUnit']
  sizeBasis: AppSettings['displaySizeBasis']
  sortOrder: ListSortOrder
  onSortOrderChange: (value: ListSortOrder) => void
  onJumpToTreemap: (targetPath: string) => void
  onClose: () => void
  onContextMenu: (targetPath: string, sizeBytes: number) => void
  onItemRemoved: (
    targetPath: string,
    status: 'quarantined' | 'deleted',
    sizeBytes: number
  ) => void
}) {
  const [tab, setTab] = useState<ScanExplorerTab>(initialTab)
  const [query, setQuery] = useState('')
  const [extensionFilter, setExtensionFilter] = useState<string | null>(null)
  const [ageFilter, setAgeFilter] = useState<FileAgeFilter>('all')
  const [pendingPath, setPendingPath] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const searchData = useMemo(
    () =>
      searchScannedNodes(result.children, {
        query,
        extension: extensionFilter,
        ageFilter,
        limit: 200
      }),
    [ageFilter, extensionFilter, query, result.children]
  )

  const visibleHits = useMemo(
    () =>
      sortListItems(
        searchData.hits.map((hit) => ({
          ...hit,
          displaySizeBytes: sizeBasis === 'allocated' ? hit.allocatedSizeBytes : hit.sizeBytes
        })),
        sortOrder
      ),
    [searchData.hits, sizeBasis, sortOrder]
  )

  const extensionSummaries = useMemo(
    () => summarizeFileExtensions(result.children, 30),
    [result.children]
  )
  const maxExtensionBytes = useMemo(
    () =>
      extensionSummaries.reduce(
        (max, entry) =>
          Math.max(max, sizeBasis === 'allocated' ? entry.allocatedBytes : entry.totalBytes),
        0
      ),
    [extensionSummaries, sizeBasis]
  )

  const unmatchedFolders = useMemo(
    () =>
      sortListItems(
        (result.unknownFolders ?? []).map((folder) => ({
          ...folder,
          displaySizeBytes:
            sizeBasis === 'allocated'
              ? folder.allocatedSizeBytes ?? folder.sizeBytes
              : folder.sizeBytes
        })),
        sortOrder
      ),
    [result.unknownFolders, sizeBasis, sortOrder]
  )

  async function handleOpen(targetPath: string) {
    setPendingPath(targetPath)
    setError('')
    try {
      const api = window.diskStorageAnalyzer
      if (!api?.openInExplorer) throw new Error(t('Dosya Gezgini bağlantısı kullanılamıyor.'))
      if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      await api.openInExplorer({ kind: 'scan-item', path: targetPath, scanId })
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setPendingPath(null)
    }
  }

  async function handleRemove(targetPath: string, sizeBytes: number) {
    const activityId = createActivityId('scan-explorer-remove')
    startActivity(activityId, t('Öğe kaldırılıyor…'))
    setPendingPath(targetPath)
    setError('')
    try {
      if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      const response = await window.diskStorageAnalyzer?.removeCategoryItem(
        { kind: 'scan-item', path: targetPath, scanId },
        'choose',
        getNativeContextMenuLabels()
      )
      if (!response) throw new Error(t('Öğe kaldırma özelliği kullanılamıyor.'))
      if (response.status === 'cancelled') return
      if (response.status === 'quarantined') announceQuarantineChanged()
      onItemRemoved(targetPath, response.status, sizeBytes)
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setPendingPath(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('Tarama gezgini')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t('Tarama gezgini')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('Dosya adına, yola veya türe göre tüm taramada anında arama yapın.')}
            </p>
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>

        <div className="flex flex-wrap gap-2 border-b border-white/10 px-5 py-3">
          {(
            [
              ['search', t('Ara')],
              ['types', t('Dosya türüne göre')],
              ['unmatched', t('Tanınmayan > 1 GB')]
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`rounded-full border px-3 py-1 text-xs ${
                tab === key
                  ? 'border-accent/50 bg-accent/15 text-accent'
                  : 'border-white/10 bg-canvas text-muted hover:border-white/25 hover:text-ink'
              }`}
              onClick={() => setTab(key)}
            >
              {label}
              {key === 'unmatched' ? ` (${result.unknownFolders?.length ?? 0})` : ''}
            </button>
          ))}
        </div>

        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}

        {tab === 'search' && (
          <>
            <div className="flex flex-wrap items-center gap-3 border-b border-white/10 px-5 py-3">
              <input
                className="min-h-9 min-w-52 flex-1 rounded-lg border border-white/10 bg-canvas px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-accent/60"
                type="search"
                placeholder={t('Dosya adı veya yol ara…')}
                aria-label={t('Dosya adı veya yol ara…')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <ListSortControl value={sortOrder} onChange={onSortOrderChange} />
            </div>
            <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-2.5">
              {(
                [
                  ['all', t('Tümü')],
                  ['6m', t('6+ ay')],
                  ['1y', t('1+ yıl')]
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`rounded-full border px-3 py-1 text-xs ${
                    ageFilter === key
                      ? 'border-accent/50 bg-accent/15 text-accent'
                      : 'border-white/10 bg-canvas text-muted hover:border-white/25 hover:text-ink'
                  }`}
                  onClick={() => setAgeFilter(key)}
                >
                  {label}
                </button>
              ))}
              {extensionFilter && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/40 bg-sky-400/10 px-3 py-1 text-xs text-sky-200 hover:bg-sky-400/20"
                  onClick={() => setExtensionFilter(null)}
                >
                  <span>{extensionFilter === '(none)' ? t('Uzantısız') : extensionFilter}</span>
                  <span aria-hidden="true">×</span>
                  <span className="sr-only">{t('Bu filtreyi temizle')}</span>
                </button>
              )}
              <span className="ml-auto text-xs text-muted tabular-nums">
                {t('{shown} / {total} eşleşme gösteriliyor', {
                  shown: visibleHits.length.toLocaleString(getIntlLocale()),
                  total: searchData.totalMatched.toLocaleString(getIntlLocale())
                })}
              </span>
            </div>
            {visibleHits.length === 0 ? (
              <p className="px-5 py-12 text-center text-sm text-muted">
                {t('Filtreyle eşleşen öğe bulunamadı.')}
              </p>
            ) : (
              <div className="category-details-list max-h-[60vh] flex-1 overflow-y-auto p-3" role="list">
                <div className="space-y-2">
                  {visibleHits.map((hit) => {
                    const size = sizeBasis === 'allocated' ? hit.allocatedSizeBytes : hit.sizeBytes
                    const pending = pendingPath === hit.path
                    return (
                      <div
                        key={hit.path}
                        className="category-detail-row flex flex-wrap items-center gap-3 rounded-xl border border-transparent px-3 py-2.5"
                        role="listitem"
                        onContextMenu={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          onContextMenu(hit.path, hit.sizeBytes)
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="truncate text-sm font-medium">{hit.name}</p>
                            <CategoryBadge category={hit.category} />
                          </div>
                          <p className="mt-0.5 truncate text-xs text-muted">
                            {formatBytes(size, sizeUnit)}
                            {hit.modifiedAt > 0
                              ? ` · ${new Date(hit.modifiedAt).toLocaleDateString(getIntlLocale())}`
                              : ''}
                          </p>
                          <p className="mt-0.5 truncate text-[10px] text-muted" title={hit.path}>
                            {hit.path}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-2">
                          <button
                            className="button-secondary px-3 text-xs"
                            onClick={() => onJumpToTreemap(hit.path)}
                          >
                            {t("Treemap'te Aç")}
                          </button>
                          <button
                            className="button-secondary px-3 text-xs"
                            disabled={pending || !scanId || !window.diskStorageAnalyzer?.openInExplorer}
                            onClick={() => void handleOpen(hit.path)}
                          >
                            {pending ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
                          </button>
                          <button
                            className="button-danger px-3 text-xs"
                            disabled={pending || !scanId}
                            onClick={() => void handleRemove(hit.path, hit.sizeBytes)}
                          >
                            {pending ? t('İşleniyor…') : t('Sil / Kaldır')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'types' && (
          <div className="category-details-list max-h-[65vh] flex-1 overflow-y-auto p-5">
            <h3 className="text-sm font-semibold">{t('En çok yer kaplayan dosya türleri')}</h3>
            <p className="mt-1 text-xs text-muted">
              {t('Bir satıra tıklayarak o uzantıdaki dosyaları arayın.')}
            </p>
            {extensionSummaries.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted">
                {t('Dosya türü özeti oluşturulamadı.')}
              </p>
            ) : (
              <div className="mt-4 space-y-2.5" role="list">
                {extensionSummaries.map((entry) => {
                  const bytes = sizeBasis === 'allocated' ? entry.allocatedBytes : entry.totalBytes
                  const percent = maxExtensionBytes > 0 ? Math.max(2, (bytes / maxExtensionBytes) * 100) : 0
                  const label = entry.extension === '(none)' ? t('Uzantısız') : entry.extension
                  return (
                    <button
                      key={entry.extension}
                      type="button"
                      className="category-detail-row block w-full rounded-xl border border-white/10 bg-canvas/40 px-4 py-3 text-left"
                      role="listitem"
                      onClick={() => {
                        setExtensionFilter(entry.extension)
                        setTab('search')
                      }}
                    >
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="font-mono font-semibold text-ink">{label}</span>
                        <span className="text-xs text-muted tabular-nums">
                          {t('{count} dosya · {size}', {
                            count: entry.fileCount.toLocaleString(getIntlLocale()),
                            size: formatBytes(bytes, sizeUnit)
                          })}
                        </span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/5">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'unmatched' && (
          unmatchedFolders.length === 0 ? (
            <p className="px-5 py-12 text-center text-sm text-muted">
              {t('Tanınmayan büyük klasör bulunamadı.')}
            </p>
          ) : (
            <div className="category-details-list max-h-[65vh] flex-1 overflow-y-auto p-3" role="list">
              <div className="space-y-2">
                {unmatchedFolders.map((folder) => {
                  const pending = pendingPath === folder.path
                  return (
                    <div
                      key={folder.path}
                      className="category-detail-row flex flex-wrap items-center gap-3 rounded-xl border border-transparent px-3 py-2.5"
                      role="listitem"
                      onContextMenu={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onContextMenu(folder.path, folder.sizeBytes)
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{folder.name}</p>
                        <p className="mt-0.5 text-xs text-muted tabular-nums">
                          {formatBytes(folder.displaySizeBytes, sizeUnit)}
                        </p>
                        <p className="mt-0.5 truncate text-[10px] text-muted" title={folder.path}>
                          {folder.path}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <button
                          className="button-secondary px-3 text-xs"
                          onClick={() => onJumpToTreemap(folder.path)}
                        >
                          {t("Treemap'te Aç")}
                        </button>
                        <button
                          className="button-secondary px-3 text-xs"
                          disabled={pending || !scanId || !window.diskStorageAnalyzer?.openInExplorer}
                          onClick={() => void handleOpen(folder.path)}
                        >
                          {pending ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
                        </button>
                        <button
                          className="button-danger px-3 text-xs"
                          disabled={pending || !scanId}
                          onClick={() => void handleRemove(folder.path, folder.sizeBytes)}
                        >
                          {pending ? t('İşleniyor…') : t('Sil / Kaldır')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        )}
      </div>
    </div>
  )
}

function GrowthDiffModal({
  diff,
  scanId,
  sizeUnit,
  onJumpToFolder,
  onClose
}: {
  diff: DiskStorageGrowthDiff
  scanId: string | null
  sizeUnit: AppSettings['displaySizeUnit']
  onJumpToFolder: (targetPath: string) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<'growing' | 'shrinking'>(
    diff.growing.length > 0 ? 'growing' : 'shrinking'
  )
  const [openingPath, setOpeningPath] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const entries = tab === 'growing' ? diff.growing : diff.shrinking

  async function handleOpen(targetPath: string) {
    setOpeningPath(targetPath)
    setError('')
    try {
      const api = window.diskStorageAnalyzer
      if (!api?.openInExplorer) throw new Error(t('Dosya Gezgini bağlantısı kullanılamıyor.'))
      if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      await api.openInExplorer({ kind: 'scan-item', path: targetPath, scanId })
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setOpeningPath(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('Son taramadan beri değişiklikler')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t('Son taramadan beri değişiklikler')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('Önceki tarama: {time}', {
                time: new Date(diff.previousScannedAt).toLocaleString(getIntlLocale())
              })}{' '}
              · {formatBytes(diff.previousTotalBytes, sizeUnit)} →{' '}
              {formatBytes(diff.currentTotalBytes, sizeUnit)}
            </p>
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="flex flex-wrap gap-2 border-b border-white/10 px-5 py-3">
          <button
            type="button"
            className={`rounded-full border px-3 py-1 text-xs ${
              tab === 'growing'
                ? 'border-amber-400/50 bg-amber-400/15 text-amber-100'
                : 'border-white/10 bg-canvas text-muted hover:border-white/25 hover:text-ink'
            }`}
            onClick={() => setTab('growing')}
          >
            {t('Büyüyenler')} ({diff.growing.length})
          </button>
          <button
            type="button"
            className={`rounded-full border px-3 py-1 text-xs ${
              tab === 'shrinking'
                ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-100'
                : 'border-white/10 bg-canvas text-muted hover:border-white/25 hover:text-ink'
            }`}
            onClick={() => setTab('shrinking')}
          >
            {t('Küçülenler')} ({diff.shrinking.length})
          </button>
        </div>
        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}
        {entries.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">
            {t('Bu sekmede gösterilecek klasör değişikliği yok.')}
          </p>
        ) : (
          <div className="category-details-list max-h-[65vh] flex-1 overflow-y-auto p-3" role="list">
            <div className="space-y-2">
              {entries.map((entry) => {
                const isGrowing = entry.deltaBytes > 0
                const exists = entry.change !== 'removed'
                return (
                  <div
                    key={entry.path}
                    className="category-detail-row flex flex-wrap items-center gap-3 rounded-xl border border-transparent px-3 py-2.5"
                    role="listitem"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium">{entry.name}</p>
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                            isGrowing
                              ? 'border-amber-400/30 bg-amber-400/10 text-amber-200'
                              : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                          }`}
                        >
                          {isGrowing ? '+' : '-'}
                          {formatBytes(Math.abs(entry.deltaBytes), sizeUnit)}
                        </span>
                        {entry.change === 'new' && (
                          <span className="rounded-md border border-sky-400/30 bg-sky-400/10 px-1.5 py-0.5 text-[10px] text-sky-200">
                            {t('Yeni')}
                          </span>
                        )}
                        {entry.change === 'removed' && (
                          <span className="rounded-md border border-white/15 bg-canvas px-1.5 py-0.5 text-[10px] text-muted">
                            {t('Kaldırıldı')}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted tabular-nums">
                        {formatBytes(entry.previousBytes, sizeUnit)} →{' '}
                        {formatBytes(entry.currentBytes, sizeUnit)}
                      </p>
                      <p className="mt-0.5 truncate text-[10px] text-muted" title={entry.path}>
                        {entry.path}
                      </p>
                    </div>
                    {exists && (
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <button
                          className="button-secondary px-3 text-xs"
                          onClick={() => onJumpToFolder(entry.path)}
                        >
                          {t("Treemap'te Aç")}
                        </button>
                        <button
                          className="button-secondary px-3 text-xs"
                          disabled={openingPath === entry.path || !scanId || !window.diskStorageAnalyzer?.openInExplorer}
                          onClick={() => void handleOpen(entry.path)}
                        >
                          {openingPath === entry.path ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function DuplicatesModal({
  result,
  scanId,
  nodes,
  sizeUnit,
  removingPath,
  onQuarantine,
  onBatchQuarantined,
  onClose
}: {
  result: DuplicateScanResult
  scanId: string | null
  nodes: readonly DiskStorageNode[]
  sizeUnit: AppSettings['displaySizeUnit']
  removingPath: string | null
  onQuarantine: (filePath: string, sizeBytes: number) => void
  onBatchQuarantined: (removedPaths: string[], totalBytes: number) => void
  onClose: () => void
}) {
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [error, setError] = useState('')

  const modifiedByPath = useMemo(() => buildModifiedByPath(nodes), [nodes])
  const sizeByPath = useMemo(() => {
    const map = new Map<string, number>()
    for (const group of result.groups) {
      for (const file of group.files) map.set(file, group.sizeBytes)
    }
    return map
  }, [result.groups])

  const selectedBytes = useMemo(
    () => [...selectedPaths].reduce((sum, filePath) => sum + (sizeByPath.get(filePath) ?? 0), 0),
    [selectedPaths, sizeByPath]
  )

  function togglePath(filePath: string) {
    setSelectedPaths((current) => {
      const next = new Set(current)
      if (next.has(filePath)) next.delete(filePath)
      else next.add(filePath)
      return next
    })
  }

  function autoSelect(strategy: 'keep-newest' | 'keep-oldest') {
    setSelectedPaths(new Set(selectDuplicateRemovals(result.groups, modifiedByPath, strategy)))
  }

  async function handleQuarantineSelected() {
    if (!scanId || selectedPaths.size === 0 || batchBusy) return
    const api = window.diskStorageAnalyzer
    if (!api?.quarantineBatch) {
      setError(t('Toplu karantina özelliği kullanılamıyor.'))
      return
    }
    const activityId = createActivityId('duplicate-batch-quarantine')
    startActivity(activityId, t('Öğe kaldırılıyor…'))
    setBatchBusy(true)
    setError('')
    try {
      const targets = [...selectedPaths]
      const response = await api.quarantineBatch(scanId, targets, getNativeContextMenuLabels())
      if (response.status === 'cancelled') return
      if (response.removedPaths.length > 0) {
        announceQuarantineChanged()
        const removedBytes = response.removedPaths.reduce(
          (sum, filePath) => sum + (sizeByPath.get(filePath) ?? 0),
          0
        )
        onBatchQuarantined(response.removedPaths, removedBytes)
        setSelectedPaths(new Set())
      }
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBatchBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('Yinelenen dosyalar')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t('Yinelenen dosyalar')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('{size} boş alan geri kazanılabilir', {
                size: formatBytes(result.totalWastedBytes, sizeUnit)
              })}
            </p>
            <p className="mt-1 text-xs text-muted">
              {t('Aynı boyut ve içerik imzasına sahip dosyalar. Silmeden önce yolları kontrol edin.')}
            </p>
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>
        {result.groups.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-3">
            <button
              className="button-secondary px-3 text-xs"
              type="button"
              disabled={batchBusy}
              onClick={() => autoSelect('keep-newest')}
            >
              {t('En yeniyi tut')}
            </button>
            <button
              className="button-secondary px-3 text-xs"
              type="button"
              disabled={batchBusy}
              onClick={() => autoSelect('keep-oldest')}
            >
              {t('En eskiyi tut')}
            </button>
            <button
              className="button-secondary px-3 text-xs"
              type="button"
              disabled={batchBusy || selectedPaths.size === 0}
              onClick={() => setSelectedPaths(new Set())}
            >
              {t('Seçimi temizle')}
            </button>
            <button
              className="button-danger ml-auto px-3 text-xs"
              type="button"
              disabled={batchBusy || selectedPaths.size === 0 || !scanId}
              onClick={() => void handleQuarantineSelected()}
            >
              {batchBusy
                ? t('İşleniyor…')
                : t('Seçilenleri karantinaya al ({count} · {size})', {
                    count: selectedPaths.size.toLocaleString(getIntlLocale()),
                    size: formatBytes(selectedBytes, sizeUnit)
                  })}
            </button>
          </div>
        )}
        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}
        {result.groups.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">
            {t('Yinelenen dosya bulunamadı.')}
          </p>
        ) : (
          <div className="flex-1 overflow-y-auto p-4">
            {result.groups.map((group) => (
              <section
                key={group.id}
                className="mb-4 rounded-xl border border-white/10 bg-canvas/40 p-3"
              >
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-accent">
                  {formatBytes(group.sizeBytes, sizeUnit)} ·{' '}
                  {t('{count} dosya', { count: group.files.length })}
                </h3>
                <ul className="space-y-2">
                  {group.files.map((filePath) => (
                    <li key={filePath} className="flex items-center justify-between gap-3">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                        <input
                          type="checkbox"
                          className="h-4 w-4 shrink-0 accent-lime-400"
                          checked={selectedPaths.has(filePath)}
                          onChange={() => togglePath(filePath)}
                        />
                        <span className="min-w-0 break-all text-xs">{filePath}</span>
                      </label>
                      <button
                        className="button-secondary shrink-0 px-3 text-xs"
                        disabled={removingPath === filePath || batchBusy}
                        onClick={() => onQuarantine(filePath, group.sizeBytes)}
                      >
                        {removingPath === filePath ? t('İşleniyor…') : t('Karantinaya Al')}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

interface LargeFilesRowData {
  files: LargeFileItem[]
  sizeUnit: AppSettings['displaySizeUnit']
  sizeBasis: AppSettings['displaySizeBasis']
  pendingPath: string | null
  selectedPaths: ReadonlySet<string>
  onToggleSelect: (filePath: string) => void
  onOpen: (file: LargeFileItem) => void
  onQuarantine: (file: LargeFileItem) => void
  onContextMenu: (file: LargeFileItem) => void
}

const LARGE_FILE_ROW_HEIGHT = 112

function LargeFilesRow({
  index,
  style,
  data
}: ListChildComponentProps<LargeFilesRowData>) {
  const file = data.files[index]
  if (!file) return null
  const pending = data.pendingPath === file.path
  const size =
    data.sizeBasis === 'allocated'
      ? file.allocatedSizeBytes ?? file.sizeBytes
      : file.sizeBytes
  const modifiedAt =
    file.modifiedAt > 0
      ? new Date(file.modifiedAt).toLocaleString(getIntlLocale())
      : '—'

  return (
    <div
      style={{ ...style, padding: '7px 8px' }}
      className="border-b border-white/5"
      role="listitem"
      onContextMenu={(event) => {
        event.preventDefault()
        data.onContextMenu(file)
      }}
    >
      <div className="flex h-full flex-col justify-center gap-1.5 rounded-lg px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0 accent-lime-400"
            checked={data.selectedPaths.has(file.path)}
            aria-label={file.name}
            onChange={() => data.onToggleSelect(file.path)}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={file.name}>{file.name}</p>
            <p className="truncate text-xs text-muted" title={file.folderPath}>
              {t('Konum')}: {file.folderPath}
            </p>
            <p className="text-xs text-muted">
              {formatBytes(size, data.sizeUnit)} · {t('Son değiştirilme')}: {modifiedAt}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            className="button-secondary px-3 text-xs"
            disabled={data.pendingPath !== null || !window.diskStorageAnalyzer?.openInExplorer}
            onClick={() => data.onOpen(file)}
          >
            {pending ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
          </button>
          <button
            className="button-danger px-3 text-xs"
            disabled={data.pendingPath !== null || !window.diskStorageAnalyzer?.quarantineLargeFile}
            onClick={() => data.onQuarantine(file)}
          >
            {pending ? t('İşleniyor…') : t('Karantinaya Al')}
          </button>
        </div>
      </div>
    </div>
  )
}

function LargeFilesModal({
  files,
  scanId,
  sizeUnit,
  sizeBasis,
  sortOrder,
  onSortOrderChange,
  onClose,
  onQuarantined,
  onBatchQuarantined,
  onContextMenu
}: {
  files: LargeFileItem[]
  scanId: string | null
  sizeUnit: AppSettings['displaySizeUnit']
  sizeBasis: AppSettings['displaySizeBasis']
  sortOrder: ListSortOrder
  onSortOrderChange: (value: ListSortOrder) => void
  onClose: () => void
  onQuarantined: (file: LargeFileItem) => void
  onBatchQuarantined: (removedPaths: string[], totalBytes: number) => void
  onContextMenu: (file: LargeFileItem) => void
}) {
  const [pendingPath, setPendingPath] = useState<string | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')

  async function handleOpen(file: LargeFileItem) {
    setPendingPath(file.path)
    setError('')
    try {
      const api = window.diskStorageAnalyzer
      if (!api?.openInExplorer) {
        throw new Error(t('Dosya Gezgini bağlantısı kullanılamıyor.'))
      }
      if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      await api.openInExplorer({ kind: 'scan-item', path: file.path, scanId })
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setPendingPath(null)
    }
  }

  async function handleQuarantine(file: LargeFileItem) {
    const activityId = createActivityId('large-file-quarantine')
    startActivity(activityId, t('Karantinaya alınıyor…'))
    setPendingPath(file.path)
    setError('')
    try {
      if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      const response = await window.diskStorageAnalyzer?.quarantineLargeFile({
        kind: 'scan-item',
        path: file.path,
        scanId
      })
      if (!response) throw new Error(t('Karantina bağlantısı kullanılamıyor.'))
      if (response.status === 'cancelled') return
      announceQuarantineChanged()
      onQuarantined(file)
    } catch (cause) {
      setError(getErrorMessage(cause))
      announceToast(t('Hata: {error}', { error: getErrorMessage(cause) }), 'error')
    } finally {
      endActivity(activityId)
      setPendingPath(null)
    }
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const visibleFiles = useMemo(() => {
    const locale = getIntlLocale()
    const query = search.trim().toLocaleLowerCase(locale)
    return sortListItems(
      files.map((file) => ({
        file,
        name: file.name,
        sizeBytes:
          sizeBasis === 'allocated'
            ? file.allocatedSizeBytes ?? file.sizeBytes
            : file.sizeBytes
      })),
      sortOrder
    )
      .map(({ file }) => file)
      .filter(
        (file) =>
          !query ||
          file.name.toLocaleLowerCase(locale).includes(query) ||
          file.folderPath.toLocaleLowerCase(locale).includes(query)
      )
  }, [files, search, sizeBasis, sortOrder])
  const selectedBytes = useMemo(
    () =>
      files
        .filter((file) => selectedPaths.has(file.path))
        .reduce(
          (sum, file) =>
            sum + (sizeBasis === 'allocated' ? file.allocatedSizeBytes ?? file.sizeBytes : file.sizeBytes),
          0
        ),
    [files, selectedPaths, sizeBasis]
  )
  function toggleLargeFileSelection(filePath: string) {
    setSelectedPaths((current) => {
      const next = new Set(current)
      if (next.has(filePath)) next.delete(filePath)
      else next.add(filePath)
      return next
    })
  }
  async function handleBatchQuarantineLargeFiles() {
    if (!scanId || selectedPaths.size === 0 || batchBusy) return
    const api = window.diskStorageAnalyzer
    if (!api?.quarantineBatch) {
      setError(t('Toplu karantina özelliği kullanılamıyor.'))
      return
    }
    const activityId = createActivityId('large-files-batch-quarantine')
    startActivity(activityId, t('Karantinaya alınıyor…'))
    setBatchBusy(true)
    setError('')
    try {
      const response = await api.quarantineBatch(
        scanId,
        [...selectedPaths],
        getNativeContextMenuLabels()
      )
      if (response.status === 'cancelled') return
      if (response.removedPaths.length > 0) {
        announceQuarantineChanged()
        const removedSet = new Set(response.removedPaths.map((p) => p.toLocaleLowerCase('en-US')))
        const totalBytes = files
          .filter((file) => removedSet.has(file.path.toLocaleLowerCase('en-US')))
          .reduce((sum, file) => sum + file.sizeBytes, 0)
        onBatchQuarantined(response.removedPaths, totalBytes)
        setSelectedPaths(new Set())
      }
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBatchBusy(false)
    }
  }
  const listData: LargeFilesRowData = {
    files: visibleFiles,
    sizeUnit,
    sizeBasis,
    pendingPath,
    selectedPaths,
    onToggleSelect: toggleLargeFileSelection,
    onOpen: (file) => void handleOpen(file),
    onQuarantine: (file) => void handleQuarantine(file),
    onContextMenu
  }
  const listHeight = Math.min(520, visibleFiles.length * LARGE_FILE_ROW_HEIGHT)

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('Büyük dosyalar ve medya')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t('Büyük dosyalar ve medya')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('{count} öğe · boyuta göre sıralandı', { count: visibleFiles.length.toLocaleString(getIntlLocale()) })}
            </p>
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-3">
          <ListSortControl value={sortOrder} onChange={onSortOrderChange} />
          {files.length > 1 && (
            <input
              className="min-h-9 min-w-48 flex-1 rounded-lg border border-white/10 bg-canvas px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-accent/60"
              type="search"
              placeholder={t('Öğe ara')}
              aria-label={t('Listede ara')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          )}
          <button
            className="button-secondary px-3 text-xs"
            type="button"
            disabled={batchBusy || visibleFiles.length === 0}
            onClick={() => setSelectedPaths(new Set(visibleFiles.map((file) => file.path)))}
          >
            {t('Tümünü seç')}
          </button>
          <button
            className="button-secondary px-3 text-xs"
            type="button"
            disabled={batchBusy || selectedPaths.size === 0}
            onClick={() => setSelectedPaths(new Set())}
          >
            {t('Seçimi temizle')}
          </button>
          <button
            className="button-danger px-3 text-xs"
            type="button"
            disabled={batchBusy || selectedPaths.size === 0 || !scanId}
            onClick={() => void handleBatchQuarantineLargeFiles()}
          >
            {batchBusy
              ? t('İşleniyor…')
              : t('Seçilenleri karantinaya al ({count} · {size})', {
                  count: selectedPaths.size.toLocaleString(getIntlLocale()),
                  size: formatBytes(selectedBytes, sizeUnit)
                })}
          </button>
        </div>
        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}
        {visibleFiles.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">{t('Bu kategoride listelenecek öğe yok.')}</p>
        ) : (
          <div className="category-details-list flex-1 overflow-hidden p-3" role="list" aria-label={t('Büyük dosyalar ve medya')}>
            <FixedSizeList
              height={listHeight}
              width="100%"
              itemCount={visibleFiles.length}
              itemSize={LARGE_FILE_ROW_HEIGHT}
              itemData={listData}
              overscanCount={3}
            >
              {LargeFilesRow}
            </FixedSizeList>
          </div>
        )}
      </div>
    </div>
  )
}

const CATEGORY_DETAIL_ROW_HEIGHT = 76
const CATEGORY_DETAIL_VIEWPORT_HEIGHT = 500
const CATEGORY_DETAIL_OVERSCAN = 3
const CATEGORY_ICON_BATCH_SIZE = 4
const CATEGORY_ICON_IDLE_DELAY_MS = 100

type DeveloperFilterKey =
  | 'all'
  | 'coding-agent'
  | 'android-mobile'
  | 'build-cache'
  | 'ide-editor'
  | 'models-sdks'

function DeveloperToolsModal({
  items,
  groups,
  scanId,
  sizeUnit,
  sizeBasis,
  sortOrder,
  onSortOrderChange,
  onClose,
  onContextMenu,
  onItemRemoved,
  onBatchRemoved,
  onMoveToDrive
}: {
  items: DeveloperModalItem[]
  groups: DeveloperStorageGroup[]
  scanId: string | null
  sizeUnit: AppSettings['displaySizeUnit']
  sizeBasis: AppSettings['displaySizeBasis']
  sortOrder: ListSortOrder
  onSortOrderChange: (value: ListSortOrder) => void
  onClose: () => void
  onContextMenu: (item: DeveloperModalItem) => void
  onItemRemoved: (
    item: DeveloperModalItem,
    status: 'quarantined' | 'deleted'
  ) => void
  onBatchRemoved: (paths: string[], totalBytes: number) => void
  onMoveToDrive?: (folderPath: string) => void
}) {
  const [filter, setFilter] = useState<DeveloperFilterKey>('all')
  const [search, setSearch] = useState('')
  const [openingItemId, setOpeningItemId] = useState<string | null>(null)
  const [removingItemId, setRemovingItemId] = useState<string | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [error, setError] = useState('')
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const matchesFilter = useCallback(
    (item: { kind: DeveloperItemKind }, key: DeveloperFilterKey) => {
      if (key === 'all') return true
      if (key === 'models-sdks') {
        return item.kind === 'ai-model-cache' || item.kind === 'sdk-toolchain'
      }
      return item.kind === key
    },
    []
  )

  const filterOptions = useMemo<Array<{ key: DeveloperFilterKey; label: string }>>(
    () => [
      { key: 'all', label: t('Tümü') },
      { key: 'coding-agent', label: t('Kodlama ajanları') },
      { key: 'android-mobile', label: t('Android ve mobil') },
      { key: 'build-cache', label: t('Derleme önbellekleri') },
      { key: 'ide-editor', label: t('IDE ve uygulamalar') },
      { key: 'models-sdks', label: t('Yapay zeka modelleri ve SDK') }
    ],
    []
  )

  const getGroupSize = useCallback(
    (group: DeveloperStorageGroup) =>
      sizeBasis === 'allocated' ? group.allocatedSizeBytes : group.sizeBytes,
    [sizeBasis]
  )

  const toModalItem = useCallback(
    (item: DeveloperStorageGroup['items'][number]): DeveloperModalItem => ({
      id: item.id,
      name: item.name,
      path: item.path,
      sizeBytes:
        sizeBasis === 'allocated' ? item.allocatedSizeBytes ?? item.sizeBytes : item.sizeBytes,
      kind: item.kind,
      safety: item.safety,
      toolName: item.toolName,
      reason: getDeveloperItemReasonLabel(item.reasonKey)
    }),
    [sizeBasis]
  )

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroupIds((current) => {
      const next = new Set(current)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const visibleApps = useMemo(() => {
    const locale = getIntlLocale()
    const query = search.trim().toLocaleLowerCase(locale)
    return sortListItems(
      items.filter(
        (item) =>
          matchesFilter(item, filter) &&
          (!query ||
            item.name.toLocaleLowerCase(locale).includes(query) ||
            item.toolName.toLocaleLowerCase(locale).includes(query) ||
            (item.path ?? '').toLocaleLowerCase(locale).includes(query))
      ),
      sortOrder
    )
  }, [filter, items, matchesFilter, search, sortOrder])

  const visibleGroups = useMemo(() => {
    const locale = getIntlLocale()
    const query = search.trim().toLocaleLowerCase(locale)
    const entries = groups
      .filter((group) => matchesFilter(group, filter))
      .filter(
        (group) =>
          !query ||
          getDeveloperToolLabel(group.toolName).toLocaleLowerCase(locale).includes(query) ||
          group.toolName.toLocaleLowerCase(locale).includes(query) ||
          group.items.some(
            (item) =>
              item.name.toLocaleLowerCase(locale).includes(query) ||
              item.path.toLocaleLowerCase(locale).includes(query)
          )
      )
      .map((group) => ({
        group,
        name: getDeveloperToolLabel(group.toolName),
        sizeBytes: getGroupSize(group)
      }))
    return sortListItems(entries, sortOrder)
  }, [filter, getGroupSize, groups, matchesFilter, search, sortOrder])

  const visibleFolderCount = useMemo(
    () => visibleGroups.reduce((sum, entry) => sum + entry.group.folderCount, 0),
    [visibleGroups]
  )

  const folderSizeByPath = useMemo(() => {
    const map = new Map<string, number>()
    for (const group of groups) {
      for (const item of group.items) {
        map.set(
          item.path,
          sizeBasis === 'allocated' ? item.allocatedSizeBytes ?? item.sizeBytes : item.sizeBytes
        )
      }
    }
    return map
  }, [groups, sizeBasis])

  const selectedBytes = useMemo(
    () => [...selectedPaths].reduce((sum, p) => sum + (folderSizeByPath.get(p) ?? 0), 0),
    [folderSizeByPath, selectedPaths]
  )

  function toggleFolderSelection(folderPath: string) {
    setSelectedPaths((current) => {
      const next = new Set(current)
      if (next.has(folderPath)) next.delete(folderPath)
      else next.add(folderPath)
      return next
    })
  }

  function toggleGroupSelection(group: DeveloperStorageGroup) {
    const groupPaths = group.items.map((item) => item.path)
    const allSelected = groupPaths.length > 0 && groupPaths.every((p) => selectedPaths.has(p))
    setSelectedPaths((current) => {
      const next = new Set(current)
      for (const p of groupPaths) {
        if (allSelected) next.delete(p)
        else next.add(p)
      }
      return next
    })
  }

  function selectSafeCachesOnly() {
    const safePaths = new Set<string>()
    for (const { group } of visibleGroups) {
      if (group.safety !== 'safe-cache') continue
      for (const item of group.items) {
        if (item.safety === 'safe-cache') safePaths.add(item.path)
      }
    }
    setSelectedPaths(safePaths)
  }

  async function handleQuarantineSelectedFolders() {
    if (!scanId || selectedPaths.size === 0 || batchBusy) return
    const api = window.diskStorageAnalyzer
    if (!api?.quarantineBatch) {
      setError(t('Toplu karantina özelliği kullanılamıyor.'))
      return
    }
    const activityId = createActivityId('developer-batch-quarantine')
    startActivity(activityId, t('Karantinaya alınıyor…'))
    setBatchBusy(true)
    setError('')
    try {
      const response = await api.quarantineBatch(
        scanId,
        [...selectedPaths],
        getNativeContextMenuLabels()
      )
      if (response.status === 'cancelled') return
      if (response.removedPaths.length > 0) {
        announceQuarantineChanged()
        const totalBytes = response.removedPaths.reduce(
          (sum, p) => sum + (folderSizeByPath.get(p) ?? 0),
          0
        )
        onBatchRemoved(response.removedPaths, totalBytes)
        setSelectedPaths(new Set())
      }
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBatchBusy(false)
    }
  }

  async function handleOpenItem(item: DeveloperModalItem) {
    if (!item.path) return
    setOpeningItemId(item.id)
    setError('')
    try {
      if (item.application) {
        if (!window.uninstaller?.openInstallLocation) {
          throw new Error(t('Uygulama konumunu açma özelliği kullanılamıyor.'))
        }
        await window.uninstaller.openInstallLocation(item.application.id)
      } else {
        const api = window.diskStorageAnalyzer
        if (!api?.openInExplorer) {
          throw new Error(t('Dosya Gezgini bağlantısı kullanılamıyor.'))
        }
        if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
        await api.openInExplorer({ kind: 'scan-item', path: item.path, scanId })
      }
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setOpeningItemId(null)
    }
  }

  async function handleRemoveItem(item: DeveloperModalItem) {
    if (!item.path) return
    const activityId = createActivityId('developer-item-remove')
    startActivity(activityId, t('Öğe kaldırılıyor…'))
    setRemovingItemId(item.id)
    setError('')
    try {
      const target = item.application
        ? { kind: 'application' as const, appId: item.application.id }
        : scanId
          ? { kind: 'scan-item' as const, path: item.path, scanId }
          : null
      if (!target) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      const result = await window.diskStorageAnalyzer?.removeCategoryItem(
        target,
        'choose',
        getNativeContextMenuLabels()
      )
      if (!result) throw new Error(t('Öğe kaldırma özelliği kullanılamıyor.'))
      if (result.status === 'cancelled') return
      if (result.status === 'quarantined') announceQuarantineChanged()
      onItemRemoved(item, result.status)
    } catch (cause) {
      setError(getErrorMessage(cause))
      announceToast(t('Hata: {error}', { error: getErrorMessage(cause) }), 'error')
    } finally {
      endActivity(activityId)
      setRemovingItemId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('Kodlama ve geliştirici araçları')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t('Kodlama ve geliştirici araçları')}</h2>
            <p className="mt-1 text-xs text-muted">
              {[
                t('{groups} grup, {folders} klasör', {
                  groups: visibleGroups.length.toLocaleString(getIntlLocale()),
                  folders: visibleFolderCount.toLocaleString(getIntlLocale())
                }),
                ...(visibleApps.length > 0
                  ? [
                      t('{count} kurulu program', {
                        count: visibleApps.length.toLocaleString(getIntlLocale())
                      })
                    ]
                  : [])
              ].join(' · ')}
            </p>
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="flex flex-wrap gap-2 border-b border-white/10 px-5 py-3">
          {filterOptions.map((option) => {
            const count =
              items.filter((item) => matchesFilter(item, option.key)).length +
              groups.filter((group) => matchesFilter(group, option.key)).length
            return (
              <button
                key={option.key}
                type="button"
                className={`rounded-full border px-3 py-1 text-xs ${
                  filter === option.key
                    ? 'border-cyan-400/50 bg-cyan-400/15 text-cyan-100'
                    : 'border-white/10 bg-canvas text-muted hover:border-white/25 hover:text-ink'
                }`}
                onClick={() => setFilter(option.key)}
              >
                {option.label} ({count})
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-3">
          <ListSortControl value={sortOrder} onChange={onSortOrderChange} />
          {items.length + groups.length > 1 && (
            <input
              className="min-h-9 min-w-48 flex-1 rounded-lg border border-white/10 bg-canvas px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-accent/60"
              type="search"
              placeholder={t('Öğe ara')}
              aria-label={t('Listede ara')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          )}
          {visibleGroups.length > 0 && (
            <>
              <button
                className="button-secondary px-3 text-xs"
                type="button"
                disabled={batchBusy}
                onClick={selectSafeCachesOnly}
              >
                {t('Güvenli önbellekleri seç')}
              </button>
              <button
                className="button-secondary px-3 text-xs"
                type="button"
                disabled={batchBusy || selectedPaths.size === 0}
                onClick={() => setSelectedPaths(new Set())}
              >
                {t('Seçimi temizle')}
              </button>
              <button
                className="button-danger px-3 text-xs"
                type="button"
                disabled={batchBusy || selectedPaths.size === 0 || !scanId}
                onClick={() => void handleQuarantineSelectedFolders()}
              >
                {batchBusy
                  ? t('İşleniyor…')
                  : t('Seçilenleri karantinaya al ({count} · {size})', {
                      count: selectedPaths.size.toLocaleString(getIntlLocale()),
                      size: formatBytes(selectedBytes, sizeUnit)
                    })}
              </button>
            </>
          )}
        </div>
        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}
        {visibleApps.length === 0 && visibleGroups.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">
            {t('Bu filtrede gösterilecek geliştirici öğesi yok.')}
          </p>
        ) : (
          <div className="category-details-list max-h-[65vh] flex-1 overflow-y-auto p-3" role="list">
            {visibleApps.length > 0 && (
              <section className="mb-4">
                <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted">
                  {t('Kurulu programlar')} ({visibleApps.length.toLocaleString(getIntlLocale())})
                </h3>
                <div className="space-y-2">
                  {visibleApps.map((item) => (
                    <div
                      key={item.id}
                      className="category-detail-row flex items-center gap-3 rounded-xl border border-transparent px-3 py-2.5"
                      role="listitem"
                      onContextMenu={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onContextMenu(item)
                      }}
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/20 bg-canvas text-[11px] font-bold text-cyan-300">
                        DEV
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-medium">{item.name}</p>
                          <span className="rounded-md border border-white/10 bg-canvas px-1.5 py-0.5 text-[10px] text-muted">
                            {item.toolName}
                          </span>
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${getDeveloperSafetyBadgeClass(item.safety)}`}
                          >
                            {getDeveloperSafetyLabel(item.safety)}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted">
                          {item.sizeBytes === null
                            ? t('Boyut bilinmiyor')
                            : formatBytes(item.sizeBytes, sizeUnit)}{' '}
                          · {item.reason}
                        </p>
                        {item.path && (
                          <p className="mt-0.5 truncate text-[10px] text-muted" title={item.path}>
                            {item.path}
                          </p>
                        )}
                      </div>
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
                          {openingItemId === item.id ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
                        </button>
                        <button
                          className="button-danger shrink-0 px-3 text-xs"
                          disabled={!item.path || removingItemId === item.id}
                          onClick={(event) => {
                            event.stopPropagation()
                            void handleRemoveItem(item)
                          }}
                        >
                          {removingItemId === item.id ? t('İşleniyor…') : t('Sil / Kaldır')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {visibleGroups.length > 0 && (
              <section>
                <h3 className="mb-2 flex flex-wrap items-center gap-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted">
                  <span>{t('Toplanan klasörler')}</span>
                  <span className="font-normal normal-case">
                    {t('{count} klasör', {
                      count: visibleFolderCount.toLocaleString(getIntlLocale())
                    })}
                  </span>
                </h3>
                <div className="space-y-2">
                  {visibleGroups.map(({ group, name }) => {
                    const expanded = expandedGroupIds.has(group.id)
                    const allGroupSelected =
                      group.items.length > 0 &&
                      group.items.every((item) => selectedPaths.has(item.path))
                    return (
                      <div
                        key={group.id}
                        className="rounded-xl border border-white/10"
                        role="listitem"
                      >
                        <div className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 transition hover:bg-white/5">
                          <input
                            type="checkbox"
                            className="h-4 w-4 shrink-0 accent-lime-400"
                            checked={allGroupSelected}
                            aria-label={name}
                            onChange={() => toggleGroupSelection(group)}
                          />
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            aria-expanded={expanded}
                            onClick={() => toggleGroup(group.id)}
                          >
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/20 bg-canvas text-[11px] font-bold text-cyan-300">
                              DIR
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="truncate text-sm font-medium">{name}</p>
                                <span
                                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${getDeveloperSafetyBadgeClass(group.safety)}`}
                                >
                                  {getDeveloperSafetyLabel(group.safety)}
                                </span>
                              </div>
                              <p className="mt-0.5 truncate text-xs text-muted">
                                {t('{count} klasör · {size}', {
                                  count: group.folderCount.toLocaleString(getIntlLocale()),
                                  size: formatBytes(getGroupSize(group), sizeUnit)
                                })}{' '}
                                · {getDeveloperItemReasonLabel(group.reasonKey)}
                              </p>
                            </div>
                            <span className="shrink-0 text-xs text-muted" aria-hidden="true">
                              {expanded ? '▾' : '▸'}
                            </span>
                            <span className="sr-only">
                              {expanded ? t('Klasörleri gizle') : t('Klasörleri göster')}
                            </span>
                          </button>
                        </div>
                        {expanded && (
                          <ul className="space-y-2 border-t border-white/10 p-3">
                            {group.items.map((rawItem) => {
                              const item = toModalItem(rawItem)
                              return (
                                <li
                                  key={item.id}
                                  className="category-detail-row flex items-center gap-3 rounded-xl border border-transparent px-3 py-2"
                                  onContextMenu={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    onContextMenu(item)
                                  }}
                                >
                                  {item.path && (
                                    <input
                                      type="checkbox"
                                      className="h-4 w-4 shrink-0 accent-lime-400"
                                      checked={selectedPaths.has(item.path)}
                                      aria-label={item.name}
                                      onChange={() => toggleFolderSelection(item.path!)}
                                    />
                                  )}
                                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-canvas text-[10px] font-bold text-cyan-300">
                                    DIR
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm font-medium">{item.name}</p>
                                    {item.path && (
                                      <p className="mt-0.5 truncate text-[10px] text-muted" title={item.path}>
                                        {item.path}
                                      </p>
                                    )}
                                    <p className="mt-0.5 text-xs text-muted">
                                      {item.sizeBytes === null
                                        ? t('Boyut bilinmiyor')
                                        : formatBytes(item.sizeBytes, sizeUnit)}
                                    </p>
                                  </div>
                                  <div className="flex shrink-0 gap-2">
                                    {onMoveToDrive && item.path && (
                                      <button
                                        className="button-secondary shrink-0 px-3 text-xs"
                                        onClick={(event) => {
                                          event.stopPropagation()
                                          onClose()
                                          onMoveToDrive(item.path!)
                                        }}
                                      >
                                        {t('Taşı')}
                                      </button>
                                    )}
                                    <button
                                      className="button-secondary shrink-0 px-3 text-xs"
                                      disabled={
                                        !item.path ||
                                        openingItemId === item.id ||
                                        !window.diskStorageAnalyzer?.openInExplorer
                                      }
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        void handleOpenItem(item)
                                      }}
                                    >
                                      {openingItemId === item.id ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
                                    </button>
                                    <button
                                      className="button-danger shrink-0 px-3 text-xs"
                                      disabled={!item.path || removingItemId === item.id}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        void handleRemoveItem(item)
                                      }}
                                    >
                                      {removingItemId === item.id ? t('İşleniyor…') : t('Sil / Kaldır')}
                                    </button>
                                  </div>
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const CategoryDetailsModal = memo(function CategoryDetailsModal({
  group,
  items,
  scanId,
  hasMoreStorageItems,
  sizeUnit,
  sortOrder,
  onSortOrderChange,
  onClose,
  onContextMenu,
  onItemRemoved,
  onMoveToDrive
}: {
  group: (typeof registryGroups)[number]
  items: CategoryDetailsItem[]
  scanId: string | null
  hasMoreStorageItems: boolean
  sizeUnit: AppSettings['displaySizeUnit']
  sortOrder: ListSortOrder
  onSortOrderChange: (value: ListSortOrder) => void
  onClose: () => void
  onContextMenu: (item: CategoryDetailsItem) => void
  onItemRemoved: (
    item: CategoryDetailsItem,
    status: 'quarantined' | 'deleted'
  ) => void
  onMoveToDrive?: (folderPath: string) => void
}) {
  const [firstVisibleRow, setFirstVisibleRow] = useState(0)
  const [iconMap, setIconMap] = useState<Record<string, string | null>>({})
  const [openingItemId, setOpeningItemId] = useState<string | null>(null)
  const [removingItemId, setRemovingItemId] = useState<string | null>(null)
  const [selectedDetailItem, setSelectedDetailItem] = useState<CategoryDetailsItem | null>(null)
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const iconQueue = useRef<InstalledApplication[]>([])
  const requestedIcons = useRef(new Set<string>())
  const iconQueueRunning = useRef(false)
  const iconRequestTimer = useRef<number | null>(null)
  const mounted = useRef(false)
  const listContainer = useRef<HTMLDivElement | null>(null)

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

  const visibleSortedItems = useMemo(() => {
    const locale = getIntlLocale()
    const query = search.trim().toLocaleLowerCase(locale)
    return sortListItems(items, sortOrder).filter(
      (item) =>
        !query ||
        item.name.toLocaleLowerCase(locale).includes(query) ||
        (item.path ?? '').toLocaleLowerCase(locale).includes(query)
    )
  }, [items, search, sortOrder])
  useEffect(() => {
    setFirstVisibleRow(0)
    if (listContainer.current) listContainer.current.scrollTop = 0
  }, [items, search, sortOrder])
  const totalHeight = visibleSortedItems.length * CATEGORY_DETAIL_ROW_HEIGHT
  const startIndex = Math.max(0, firstVisibleRow - CATEGORY_DETAIL_OVERSCAN)
  const endIndex = Math.min(
    visibleSortedItems.length,
    firstVisibleRow +
      Math.ceil(CATEGORY_DETAIL_VIEWPORT_HEIGHT / CATEGORY_DETAIL_ROW_HEIGHT) +
      CATEGORY_DETAIL_OVERSCAN
  )
  const visibleItems = useMemo(
    () => visibleSortedItems.slice(startIndex, endIndex),
    [endIndex, startIndex, visibleSortedItems]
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
          throw new Error(t('Uygulama konumunu açma özelliği kullanılamıyor.'))
        }
        await window.uninstaller.openInstallLocation(item.application.id)
      } else {
        const api = window.diskStorageAnalyzer
        if (!api?.openInExplorer) {
          throw new Error(t('Dosya Gezgini bağlantısı kullanılamıyor.'))
        }
        if (!scanId) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
        await api.openInExplorer({ kind: 'scan-item', path: item.path, scanId })
      }
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setOpeningItemId(null)
    }
  }

  async function handleRemoveItem(item: CategoryDetailsItem) {
    if (!item.path) return
    const activityId = createActivityId('category-item-remove')
    startActivity(activityId, t('Öğe kaldırılıyor…'))
    setRemovingItemId(item.id)
    setError('')
    try {
      const target = item.application
        ? { kind: 'application' as const, appId: item.application.id }
        : scanId
          ? { kind: 'scan-item' as const, path: item.path, scanId }
          : null
      if (!target) throw new Error(t('Bu işlem için yeniden tarama gerekiyor.'))
      const result = await window.diskStorageAnalyzer?.removeCategoryItem(
        target,
        'choose',
        getNativeContextMenuLabels()
      )
      if (!result) throw new Error(t('Öğe kaldırma özelliği kullanılamıyor.'))
      if (result.status === 'cancelled') return
      if (result.status === 'quarantined') announceQuarantineChanged()
      onItemRemoved(item, result.status)
    } catch (cause) {
      setError(getErrorMessage(cause))
      announceToast(t('Hata: {error}', { error: getErrorMessage(cause) }), 'error')
    } finally {
      endActivity(activityId)
      setRemovingItemId(null)
    }
  }

  function renderItemActions(item: CategoryDetailsItem) {
    return (
      <div className="flex shrink-0 gap-2">
        {onMoveToDrive && item.isDirectory && item.path && (
          <button
            className="button-secondary shrink-0 px-3 text-xs"
            onClick={(event) => {
              event.stopPropagation()
              onClose()
              onMoveToDrive(item.path!)
            }}
          >
            {t('Taşı')}
          </button>
        )}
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
          {openingItemId === item.id ? t('Açılıyor…') : t('Dosya Gezgininde Aç')}
        </button>
        <button
          className="button-danger shrink-0 px-3 text-xs"
          disabled={!item.path || removingItemId === item.id}
          onClick={(event) => {
            event.stopPropagation()
            void handleRemoveItem(item)
          }}
        >
          {removingItemId === item.id ? t('İşleniyor…') : t('Sil / Kaldır')}
        </button>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('{category} kategorisi', { category: t(group.label) })}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t(group.label)}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('{count} öğe · boyuta göre sıralandı', { count: visibleSortedItems.length.toLocaleString(getIntlLocale()) })}
            </p>
            {hasMoreStorageItems && (
              <p className="mt-1 text-xs text-muted">
                {t('Diskteki en büyük 100 dosya/klasör gösteriliyor; yüklü uygulamalar tam listeleniyor.')}
              </p>
            )}
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="flex flex-wrap items-center gap-3 border-b border-white/10 px-5 py-3">
          <ListSortControl value={sortOrder} onChange={onSortOrderChange} />
          {items.length > 1 && (
            <input
              className="min-h-9 min-w-48 flex-1 rounded-lg border border-white/10 bg-canvas px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-accent/60"
              type="search"
              placeholder={t('Öğe ara')}
              aria-label={t('Listede ara')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          )}
        </div>

        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}

        {visibleSortedItems.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">{t('Bu kategoride listelenecek öğe yok.')}</p>
        ) : (
          <div
            ref={listContainer}
            className="category-details-list max-h-[65vh] flex-1 overflow-y-auto p-3"
            role="list"
            aria-label={t('{category} öğeleri', { category: t(group.label) })}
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
                    ? item.application.sizeNote ?? t('Boyut bilinmiyor')
                    : item.sizeBytes === null
                      ? t('Boyut bilinmiyor')
                      : formatBytes(item.sizeBytes, sizeUnit)
                return (
                  <div
                    key={item.id}
                    className="category-detail-row absolute left-0 flex w-full items-center gap-3 rounded-xl border border-transparent pr-2"
                    role="listitem"
                    aria-posinset={itemIndex + 1}
                    aria-setsize={visibleSortedItems.length}
                    tabIndex={0}
                    aria-label={t('{name} ayrıntılarını aç', { name: item.name })}
                    onClick={() => setSelectedDetailItem(item)}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      onContextMenu(item)
                    }}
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
                        aria-label={item.isDirectory ? t('Klasör ikonu') : t('Dosya ikonu')}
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
                <p className="text-xs uppercase tracking-wider text-accent">{t(group.label)}</p>
                <h3 id="category-item-detail-title" className="mt-2 break-words text-xl font-semibold">
                  {selectedDetailItem.name}
                </h3>
                <p className="mt-1 text-sm text-muted">{selectedDetailItem.typeLabel}</p>
              </div>
              <button
                className="button-secondary shrink-0 px-3"
                aria-label={t('Ayrıntıları kapat')}
                onClick={() => setSelectedDetailItem(null)}
              >
                ×
              </button>
            </div>
            <dl className="mt-5 grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted">{t('Boyut')}</dt>
                <dd className="mt-1 text-sm">{formatBytes(selectedDetailItem.sizeBytes, sizeUnit)}</dd>
              </div>
              {selectedDetailItem.application && (
                <>
                  <div>
                    <dt className="text-xs text-muted">{t('Yayıncı')}</dt>
                    <dd className="mt-1 text-sm">
                      {selectedDetailItem.application.publisher || t('Bilinmiyor')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t('Sürüm')}</dt>
                    <dd className="mt-1 text-sm">
                      {selectedDetailItem.application.version || t('Bilinmiyor')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t('Kaynak')}</dt>
                    <dd className="mt-1 text-sm">
                      {getApplicationSourceLabel(selectedDetailItem.application.source)}
                    </dd>
                  </div>
                </>
              )}
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">{t('Konum')}</dt>
                <dd className="mt-1 break-all text-sm">
                  {selectedDetailItem.path ?? t('Konum bilgisi yok')}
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
    developer: '#22d3ee',
    document: '#c084fc',
    media: '#fb923c',
    other: '#64748b'
  }
  return colors[category]
}

function getCategoryLabelForNode(category: DiskStorageNode['category']): string {
  const labels: Record<DiskStorageNode['category'], string> = {
    game: t('Oyun'),
    application: t('Uygulama'),
    microsoft: 'Microsoft',
    'mod-tool': t('Mod / Araç'),
    developer: t('Kodlama / Geliştirici'),
    document: t('Belge'),
    media: t('Büyük dosya / Medya'),
    other: t('Diğer')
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

function TreemapDepthControl({
  idPrefix,
  depthPreference,
  onDepthChange
}: {
  idPrefix: string
  depthPreference: AppSettings['treemapDepth']
  onDepthChange: (depth: AppSettings['treemapDepth']) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={`${idPrefix}-depth`} className="text-[11px] text-muted">{t('İç içe seviye')}</label>
      <select
        id={`${idPrefix}-depth`}
        className="min-h-7 rounded-md px-2 text-xs"
        value={depthPreference}
        onChange={(event) => {
          const value = event.target.value
          if (value === 'auto') {
            onDepthChange('auto')
            return
          }
          const selectedDepth = ([1, 2, 3, 4, 5, 6] as const).find(
            (depth) => String(depth) === value
          )
          if (selectedDepth) onDepthChange(selectedDepth)
        }}
      >
        <option value="auto">{t('Otomatik')}</option>
        {[1, 2, 3, 4, 5, 6].map((depth) => (
          <option key={depth} value={depth}>{depth}</option>
        ))}
      </select>
    </div>
  )
}

function TreemapDetails({
  selectedNode,
  totalBytes,
  sizeBasis,
  sizeUnit
}: {
  selectedNode: DiskStorageNode | null
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
}) {
  return (
    <div className="min-h-[58px] border-t border-white/10 px-5 py-3 text-xs text-muted">
      {selectedNode ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-medium text-ink">{selectedNode.name}</span>
          <span>{formatBytes(getTreemapSize(selectedNode, sizeBasis), sizeUnit)}</span>
          <span>{getCategoryLabelForNode(selectedNode.category)}</span>
          <span>
            {totalBytes > 0
              ? `${((getTreemapSize(selectedNode, sizeBasis) / totalBytes) * 100).toFixed(2)}% ${t('of scan')}`
              : '—'}
          </span>
          <span>
            {selectedNode.fileCount.toLocaleString(getIntlLocale())} {t('dosya')} ·{' '}
            {selectedNode.folderCount.toLocaleString(getIntlLocale())} {t('alt klasör')}
          </span>
          <span className="break-all">{selectedNode.path}</span>
        </div>
      ) : (
        t('Kutuların üzerine gelin veya seçin; boyut, kategori ve tam yol burada görünür.')
      )}
    </div>
  )
}

const Treemap = memo(function Treemap({
  nodes,
  scanId,
  totalBytes,
  sizeBasis,
  sizeUnit,
  minimumBoxPercent,
  depthPreference,
  onDepthChange,
  locationLabel,
  onNavigateUp,
  onDrillDown,
  onContextMenu
}: {
  nodes: DiskStorageNode[]
  scanId: string | null
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
  minimumBoxPercent: number
  depthPreference: AppSettings['treemapDepth']
  onDepthChange: (depth: AppSettings['treemapDepth']) => void
  locationLabel: string
  onNavigateUp?: () => void
  onDrillDown: (node: DiskStorageNode) => void
  onContextMenu: (node: DiskStorageNode) => void
}) {
  const [selectedNode, setSelectedNode] = useState<DiskStorageNode | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const openButtonRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const handleSelect = useCallback((node: DiskStorageNode) => setSelectedNode(node), [])

  useEffect(() => {
    setSelectedNode(null)
  }, [nodes])

  useEffect(() => {
    if (!fullscreen) return undefined
    const opener = openButtonRef.current
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setFullscreen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      opener?.focus()
    }
  }, [fullscreen])

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-white/10 px-4 py-2">
        <p id="treemap-depth-description" className="min-w-0 flex-1 text-[11px] leading-tight text-muted">
          {t('Otomatik derinlik açıklaması')}
        </p>
        <div className="flex items-center gap-2">
            <TreemapDepthControl
              idPrefix="treemap"
              depthPreference={depthPreference}
              onDepthChange={onDepthChange}
            />
            <button
              ref={openButtonRef}
              type="button"
              className="button-secondary inline-flex min-h-7 items-center gap-1 px-2 text-xs"
              onClick={() => setFullscreen(true)}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
              </svg>
              {t('Tam ekran')}
            </button>
        </div>
      </div>
      <div className="relative">
        {fullscreen ? (
          <div className="h-[520px]" aria-hidden="true" />
        ) : (
          <TreemapCanvas
            nodes={nodes}
            scanId={scanId}
            totalBytes={totalBytes}
            sizeBasis={sizeBasis}
            sizeUnit={sizeUnit}
            minimumBoxPercent={minimumBoxPercent}
            depthPreference={depthPreference}
            onDrillDown={onDrillDown}
            onSelect={handleSelect}
            onContextMenu={onContextMenu}
          />
        )}
      </div>
      <TreemapDetails
        selectedNode={selectedNode}
        totalBytes={totalBytes}
        sizeBasis={sizeBasis}
        sizeUnit={sizeUnit}
      />
      {fullscreen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('Treemap tam ekran görünümü')}
            className="fixed inset-0 z-[60] flex flex-col bg-canvas text-ink"
          >
            <div className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-3">
              {onNavigateUp && (
                <button type="button" className="button-secondary px-3 py-1.5 text-xs" onClick={onNavigateUp}>
                  {t('← Üst klasör')}
                </button>
              )}
              <span className="min-w-0 flex-1 truncate text-sm text-accent" title={locationLabel}>
                {locationLabel}
              </span>
              <TreemapDepthControl
                idPrefix="treemap-fullscreen"
                depthPreference={depthPreference}
                onDepthChange={onDepthChange}
              />
              <button
                ref={closeButtonRef}
                type="button"
                className="button-secondary px-3 py-1.5 text-xs"
                onClick={() => setFullscreen(false)}
              >
                {t('Tam ekrandan çık')}
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <TreemapCanvas
                nodes={nodes}
                scanId={scanId}
                totalBytes={totalBytes}
                sizeBasis={sizeBasis}
                sizeUnit={sizeUnit}
                minimumBoxPercent={minimumBoxPercent}
                depthPreference={depthPreference}
                detailed
                onDrillDown={onDrillDown}
                onSelect={handleSelect}
                onContextMenu={onContextMenu}
              />
            </div>
            <TreemapDetails
              selectedNode={selectedNode}
              totalBytes={totalBytes}
              sizeBasis={sizeBasis}
              sizeUnit={sizeUnit}
            />
          </div>,
          document.body
        )}
    </>
  )
})

const TreemapCanvas = memo(function TreemapCanvas({
  nodes,
  scanId,
  totalBytes,
  sizeBasis,
  sizeUnit,
  minimumBoxPercent,
  depthPreference,
  detailed = false,
  onDrillDown,
  onSelect,
  onContextMenu
}: {
  nodes: DiskStorageNode[]
  scanId: string | null
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
  minimumBoxPercent: number
  depthPreference: AppSettings['treemapDepth']
  onDrillDown: (node: DiskStorageNode) => void
  detailed?: boolean
  onSelect: (node: DiskStorageNode) => void
  onContextMenu: (node: DiskStorageNode) => void
}) {
  const budget = { remaining: detailed ? 2500 : 500 }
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
    <div ref={containerRef} className={`treemap relative ${detailed ? 'h-full' : 'h-[520px]'} overflow-hidden bg-canvas/50 p-1`}>
      <TreemapLayer
        nodes={nodes}
        scanId={scanId}
        depth={1}
        countedDepth={1}
        depthPreference={depthPreference}
        totalBytes={totalBytes}
        sizeBasis={sizeBasis}
        sizeUnit={sizeUnit}
        minimumBoxPercent={minimumBoxPercent}
        scaleWidth={100}
        scaleHeight={100}
        detailed={detailed}
        canvasWidth={canvasSize.width}
        canvasHeight={canvasSize.height}
        budget={budget}
        onDrillDown={onDrillDown}
        onSelect={onSelect}
        onContextMenu={onContextMenu}
      />
    </div>
  )
})

function getLargestTreemapNodes(
  nodes: DiskStorageNode[],
  limit: number,
  sizeBasis: AppSettings['displaySizeBasis']
): DiskStorageNode[] {
  const heap: Array<{ node: DiskStorageNode; size: number }> = []
  for (const node of nodes) {
    const size = getTreemapSize(node, sizeBasis)
    if (size <= 0) continue
    if (heap.length < limit) {
      heap.push({ node, size })
      let index = heap.length - 1
      while (index > 0) {
        const parentIndex = Math.floor((index - 1) / 2)
        if (heap[parentIndex].size <= heap[index].size) break
        const current = heap[index]
        heap[index] = heap[parentIndex]
        heap[parentIndex] = current
        index = parentIndex
      }
      continue
    }
    if (size <= heap[0].size) continue
    heap[0] = { node, size }
    let index = 0
    while (true) {
      const left = index * 2 + 1
      const right = left + 1
      let smallest = index
      if (left < heap.length && heap[left].size < heap[smallest].size) smallest = left
      if (right < heap.length && heap[right].size < heap[smallest].size) smallest = right
      if (smallest === index) break
      const current = heap[index]
      heap[index] = heap[smallest]
      heap[smallest] = current
      index = smallest
    }
  }
  return heap
    .sort((left, right) => right.size - left.size)
    .map(({ node }) => node)
}

function TreemapLayer({
  nodes,
  scanId,
  depth,
  countedDepth,
  depthPreference,
  totalBytes,
  sizeBasis,
  sizeUnit,
  minimumBoxPercent,
  scaleWidth,
  scaleHeight,
  canvasWidth,
  canvasHeight,
  budget,
  detailed = false,
  onDrillDown,
  onSelect,
  onContextMenu
}: {
  nodes: DiskStorageNode[]
  scanId: string | null
  depth: number
  countedDepth: number
  depthPreference: AppSettings['treemapDepth']
  totalBytes: number
  sizeBasis: AppSettings['displaySizeBasis']
  sizeUnit: AppSettings['displaySizeUnit']
  minimumBoxPercent: number
  scaleWidth: number
  scaleHeight: number
  canvasWidth: number
  canvasHeight: number
  budget: { remaining: number }
  detailed?: boolean
  onDrillDown: (node: DiskStorageNode) => void
  onSelect: (node: DiskStorageNode) => void
  onContextMenu: (node: DiskStorageNode) => void
}) {
  const rects = useMemo(() => {
    const candidates = getLargestTreemapNodes(nodes, detailed ? 200 : 100, sizeBasis)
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
  }, [canvasHeight, canvasWidth, detailed, minimumBoxPercent, nodes, scaleHeight, scaleWidth, sizeBasis])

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
        const depthDecision = computeVisibleDepth(node, {
          preference: depthPreference,
          depth: countedDepth,
          visualDepth: depth,
          sizeBasis
        })
        const effectiveWidth = scaleWidth * rect.width / 100
        const effectiveHeight = scaleHeight * rect.height / 100
        const canNest =
          isDirectory &&
          depthDecision.canDescend &&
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
            title={
              detailed
                ? `${node.name} · ${rect.sizeLabel} · ${rect.percentLabel} · ${node.path}`
                : undefined
            }
            onMouseEnter={() => onSelect(node)}
            onContextMenu={(event) => {
              if (!scanId) return
              event.preventDefault()
              event.stopPropagation()
              onContextMenu(node)
            }}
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
                  scanId={scanId}
                  depth={depth + 1}
                  countedDepth={depthDecision.nextDepth}
                  depthPreference={depthPreference}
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
                  detailed={detailed}
                  onDrillDown={onDrillDown}
                  onSelect={onSelect}
                  onContextMenu={onContextMenu}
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
    game: t('Oyun'),
    application: t('Uygulama'),
    microsoft: 'Microsoft',
    'mod-tool': t('Mod / Araç'),
    developer: t('Kodlama / Geliştirici'),
    document: t('Belge'),
    media: t('Medya'),
    other: t('Diğer')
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
      stage: 'scanning',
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
  const stageLabel =
    progress.stage === 'classifying'
      ? t('Dosyalar sınıflandırılıyor')
      : progress.stage === 'preparing'
        ? t('Tarama sonuçları hazırlanıyor')
        : progress.stage === 'done'
          ? t('Tarama tamamlandı')
          : t('Disk inceleniyor')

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
              {paused && progress.stage === 'scanning' ? t('Tarama duraklatıldı') : stageLabel}
            </h2>
            <p className="mt-1 text-xs text-muted">
              {percent === null ? t('Yaklaşık ilerleme hesaplanıyor') : t('Yaklaşık tamamlanma: {percent}%', { percent })}
            </p>
          </div>
        </div>
        <span className="rounded-full bg-accent/10 px-3 py-1 text-xs font-semibold text-accent">
          {percent === null ? t('CANLI') : `${percent}%`}
        </span>
      </div>
      <div className="scan-controls mb-4 flex flex-wrap items-center gap-3">
        <button
          className="button-secondary"
          onClick={() => void (paused ? onResume() : onPause())}
        >
          {paused ? t('Devam Et') : t('Duraklat')}
        </button>
        <span className="scan-controls-divider" aria-hidden="true" />
        <div className="flex items-center gap-2">
          <button className="button-secondary scan-cancel-button" onClick={() => void onCancel()}>
            {t('Taramayı İptal Et')}
          </button>
          <span className="text-xs text-muted">{t('İptal edilen tarama sonucu kaydedilmez.')}</span>
        </div>
      </div>
      <div
        className="scan-progress-track is-indeterminate"
        role="progressbar"
        aria-label={t('Disk tarama ilerlemesi')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div className="scan-progress-fill" style={{ width: percent === null ? undefined : `${percent}%` }} />
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <ProgressMetric label={t('Taranan öğe')} value={progress.scannedEntries.toLocaleString(getIntlLocale())} />
        <ProgressMetric label={t('Dosya')} value={progress.scannedFiles.toLocaleString(getIntlLocale())} />
        <ProgressMetric label={t('Okunan boyut')} value={formatBytes(progress.scannedBytes)} />
        <ProgressMetric
          label={t('Tahmini kalan')}
          value={remainingSeconds === null ? t('Hesaplanıyor…') : formatDuration(remainingSeconds)}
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
