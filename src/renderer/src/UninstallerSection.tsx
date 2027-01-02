import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent
} from 'react'
import type {
  DeepCleanScanResult,
  InstalledApplication,
  LeftoverScanDepth,
  LeftoverScanProgress,
  OrphanCandidate,
  OrphanScanResult
} from '../../shared/uninstaller'
import { ReportableError } from './FeedbackWidget'
import LeftoverWizard, {
  type LeftoverCleanupSummary,
  type LeftoverWizardStep
} from './LeftoverWizard'
import ListSortControl from './ListSortControl'
import LoadingStatus from './LoadingStatus'
import { announceQuarantineChanged } from './quarantine-events'
import { announceToast } from './toast-events'
import { createActivityId, endActivity, startActivity, updateActivity } from './activity-store'
import { getIntlLocale, t, useI18n } from './i18n'
import { sortListItems } from '../../shared/list-sorting'
import type { ListSortOrder } from '../../shared/app-settings'
import type { NativeContextMenuAction } from '../../shared/native-context-menu'
import { useDelayedLoading } from './use-delayed-loading'
import { getNativeContextMenuLabels, showNativeContextMenu } from './native-context-menu-labels'

function formatBytes(bytes: number | null, unit: 'auto' | 'gb' | 'mb' = 'auto'): string {
  if (bytes === null || bytes <= 0) return t('Boyut verisi bekleniyor')
  if (unit === 'mb') return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (unit === 'gb') return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(1)} ${units[index]}`
}

function formatApplicationSize(
  application: InstalledApplication,
  unit: 'auto' | 'gb' | 'mb' = 'auto'
): string {
  if (application.sizeBytes && application.sizeBytes > 0) return formatBytes(application.sizeBytes, unit)
  return application.sizeNote ?? t('Boyut verisi bekleniyor')
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t('Beklenmeyen bir hata oluştu.')
}

const ICON_BATCH_SIZE = 4
const APPLICATION_ROW_HEIGHT = 76
const APPLICATION_CARD_HEIGHT = 68
const APPLICATION_OVERSCAN = 3
const ICON_REQUEST_IDLE_DELAY_MS = 100
const SCAN_AFTER_UNINSTALL_STORAGE_KEY = 'discans:scan-leftovers-after-uninstall'

function readScanAfterUninstallPreference(): boolean {
  try {
    return window.localStorage.getItem(SCAN_AFTER_UNINSTALL_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

export default function UninstallerSection({
  compact = false,
  defaultScanDepth = 'safe',
  preferQuarantine = true,
  sizeUnit = 'auto',
  sortOrder = 'size-desc',
  onSortOrderChange = () => {},
  contextMenuAction = null,
  onContextMenuActionHandled = () => {},
  onMoveToDrive
}: {
  compact?: boolean
  defaultScanDepth?: LeftoverScanDepth
  preferQuarantine?: boolean
  sizeUnit?: 'auto' | 'gb' | 'mb'
  sortOrder?: ListSortOrder
  onSortOrderChange?: (value: ListSortOrder) => void
  onMoveToDrive?: (folderPath: string) => void
  contextMenuAction?: {
    requestId: number
    appId: string
    action: Extract<NativeContextMenuAction, 'uninstall' | 'scan-leftovers'>
  } | null
  onContextMenuActionHandled?: (requestId: number) => void
}) {
  const { locale } = useI18n()
  const [applications, setApplications] = useState<InstalledApplication[]>([])
  const [selectedApp, setSelectedApp] = useState<InstalledApplication | null>(null)
  const [selectedCleanupApp, setSelectedCleanupApp] = useState<InstalledApplication | null>(null)
  const [deepClean, setDeepClean] = useState<DeepCleanScanResult | null>(null)
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([])
  const [scanDepth, setScanDepth] = useState<LeftoverScanDepth>(defaultScanDepth)
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<InstalledApplication['category'] | 'all'>(
    'all'
  )
  const [skippedCount, setSkippedCount] = useState(0)
  const [listLoading, setListLoading] = useState(false)
  const [applicationsLoaded, setApplicationsLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [cleanupUndoId, setCleanupUndoId] = useState<string | null>(null)
  const [orphanScan, setOrphanScan] = useState<OrphanScanResult | null>(null)
  const [selectedOrphanCandidates, setSelectedOrphanCandidates] = useState<string[]>([])
  const [orphanUndoId, setOrphanUndoId] = useState<string | null>(null)
  const [scanAfterUninstall, setScanAfterUninstall] = useState(
    readScanAfterUninstallPreference
  )
  const [wizardStep, setWizardStep] = useState<LeftoverWizardStep | 'idle'>('idle')
  const [wizardAppName, setWizardAppName] = useState('')
  const [leftoverProgress, setLeftoverProgress] = useState<LeftoverScanProgress | null>(null)
  const [wizardError, setWizardError] = useState('')
  const [cleanupSummary, setCleanupSummary] = useState<LeftoverCleanupSummary | null>(null)
  const [lastRemovedApp, setLastRemovedApp] = useState<InstalledApplication | null>(null)
  const activeLeftoverScanId = useRef<string | null>(null)
  const leftoverScanCancelled = useRef(false)
  const [iconMap, setIconMap] = useState<Record<string, string | null>>({})
  const iconQueue = useRef<InstalledApplication[]>([])
  const requestedIcons = useRef(new Set<string>())
  const iconQueueRunning = useRef(false)
  const listRequestId = useRef(0)
  const handledContextActionId = useRef<number | null>(null)
  const showListLoading = useDelayedLoading(listLoading)

  useEffect(() => setScanDepth(defaultScanDepth), [defaultScanDepth])

  const loadApplicationIcons = useCallback(async (visibleApplications: InstalledApplication[]) => {
    for (const application of visibleApplications) {
      if (requestedIcons.current.has(application.id)) continue
      requestedIcons.current.add(application.id)
      iconQueue.current.push(application)
    }
    if (iconQueueRunning.current) return
    iconQueueRunning.current = true
    try {
      while (iconQueue.current.length > 0) {
        const batch = iconQueue.current.splice(0, ICON_BATCH_SIZE)
        const entries = await Promise.all(
          batch.map(async (application) => {
            try {
              const icon = await window.uninstaller.getApplicationIcon(application.id)
              return [application.id, icon] as const
            } catch {
              return [application.id, null] as const
            }
          })
        )
        setIconMap((current) => {
          const next = { ...current }
          for (const [id, icon] of entries) next[id] = icon
          return next
        })
      }
    } finally {
      iconQueueRunning.current = false
    }
  }, [])

  async function loadApplications(preserveDetails = false) {
    const requestId = ++listRequestId.current
    const activityId = createActivityId('uninstaller-list')
    startActivity(activityId, t('Uygulama listesi yenileniyor…'))
    setBusy(true)
    setListLoading(true)
    setError('')
    if (!preserveDetails) setMessage('')
    try {
      const result = await window.uninstaller.listInstalledApplications()
      if (requestId !== listRequestId.current) return
      setApplicationsLoaded(true)
      setApplications(result.applications)
      requestedIcons.current.clear()
      iconQueue.current = []
      setIconMap({})
      setSkippedCount(result.skippedCount)
      setSelectedApp((current) => {
        if (!current) return null
        return (
          result.applications.find((application) => application.id === current.id) ?? {
            ...current,
            installationState: 'orphaned'
          }
        )
      })
      if (!preserveDetails) {
        setDeepClean(null)
        setSelectedCandidates([])
      }
    } catch (cause) {
      if (requestId === listRequestId.current) {
        setApplicationsLoaded(true)
        setError(getErrorMessage(cause))
      }
    } finally {
      endActivity(activityId)
      if (requestId === listRequestId.current) {
        setBusy(false)
        setListLoading(false)
      }
    }
  }

  useEffect(() => {
    void loadApplications()
    return () => {
      listRequestId.current += 1
    }
  }, [])

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void loadApplications(true)
    }
    window.addEventListener('focus', refreshIfVisible)
    return () => {
      window.removeEventListener('focus', refreshIfVisible)
    }
  }, [])

  useEffect(() => {
    return window.uninstaller?.onLeftoverScanProgress((requestId, progress) => {
      const isOrphanScan = requestId.startsWith('orphan-scan-')
      if (activeLeftoverScanId.current === requestId) setLeftoverProgress(progress)
      const count = progress.scannedEntries.toLocaleString(getIntlLocale())
      let label: string
      if (progress.stage === 'verifying') {
        label = isOrphanScan
          ? t('Yetim kalıntılar doğrulanıyor…')
          : t('Kalıntılar doğrulanıyor…')
      } else if (progress.stage === 'sizing') {
        label = t('Kalıntı boyutu hesaplanıyor… ({count})', { count })
      } else if (progress.stage === 'done') {
        label = isOrphanScan
          ? t('Yetim kalıntı taraması tamamlandı')
          : t('Kalıntı taraması tamamlandı')
      } else {
        label = isOrphanScan
          ? t('Yetim kalıntılar taranıyor… ({count})', { count })
          : t('Kalıntılar taranıyor… ({count})', { count })
      }
      updateActivity(requestId, label)
    })
  }, [])

  useEffect(() => {
    if (!selectedApp) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedApp(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selectedApp])

  const deferredSearch = useDeferredValue(search)
  const installedApplications = useMemo(
    () => applications.filter((application) => application.installationState === 'installed'),
    [applications]
  )
  const orphanedApplications = useMemo(
    () => applications.filter((application) => application.installationState === 'orphaned'),
    [applications]
  )
  const searchableApplications = useMemo(
    () =>
      installedApplications.map((application) => ({
        application,
        searchText: `${application.name} ${application.publisher} ${application.version}`
          .toLocaleLowerCase(getIntlLocale())
      })),
    [installedApplications]
  )
  const filteredApplications = useMemo(() => {
    const query = deferredSearch.trim().toLocaleLowerCase(getIntlLocale())
    const matched = searchableApplications
      .filter(({ application, searchText }) => {
        const matchesCategory =
          categoryFilter === 'all' || application.category === categoryFilter
        return matchesCategory && (!query || searchText.includes(query))
      })
      .map(({ application }) => application)
    return sortListItems(matched, sortOrder)
  }, [categoryFilter, deferredSearch, searchableApplications, sortOrder])

  const applicationSections = useMemo(() => {
    const sections: Array<{
      key: string
      label: string
      applications: InstalledApplication[]
      color: string
    }> = [
      { key: 'game', label: t('Oyunlar'), applications: [], color: '#a3e635' },
      { key: 'mod', label: t('Modlar ve araçlar'), applications: [], color: '#c084fc' },
      { key: 'developer', label: t('Kodlama ve geliştirici araçları'), applications: [], color: '#22d3ee' },
      { key: 'microsoft', label: t('Microsoft bileşenleri'), applications: [], color: '#38bdf8' },
      { key: 'desktop-application', label: t('Uygulamalar'), applications: [], color: '#34d399' },
      { key: 'large', label: t('Büyük öğeler'), applications: [], color: '#fb923c' }
    ]
    for (const application of filteredApplications) {
      const section = sections.find((item) => item.key === application.category)
      if (section) section.applications.push(application)
    }
    return sections
  }, [filteredApplications, locale])

  const chooseApplication = useCallback((application: InstalledApplication) => {
    setSelectedApp(application)
    setSelectedCleanupApp(
      application.installationState === 'orphaned' ? application : null
    )
    setDeepClean(null)
    setSelectedCandidates([])
    setError('')
    setMessage('')
    setLastRemovedApp(null)
  }, [])

  useEffect(() => {
    if (wizardStep === 'idle' || wizardStep === 'scanning' || wizardStep === 'cleaning') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeLeftoverWizard()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [wizardStep])

  useEffect(() => {
    if (selectedApp?.installationState === 'orphaned') {
      setSelectedCleanupApp(selectedApp)
    }
  }, [selectedApp])

  async function handleUninstall(application = selectedApp) {
    if (!application) return
    const scanAfter = scanAfterUninstall
    const activityId = createActivityId('uninstall')
    startActivity(activityId, t('Uygulama kaldırılıyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    setDeepClean(null)
    setLastRemovedApp(null)
    try {
      const result = await window.uninstaller.launchUninstaller(application.id)
      if (result.registryBackupCreated) announceQuarantineChanged()
      if (result.status === 'store-launched') {
        const message = `${t('Mağaza kaldırma penceresi açıldı.')} ${t('İşlemi mağaza uygulamasında tamamlayıp listeyi yenileyin.')}`
        setMessage(message)
        announceToast(t('Mağaza kaldırma penceresi açıldı.'))
        return
      }
      await loadApplications(true)
      const statusMessage =
        result.status === 'removed'
          ? t('Kaldırıldı')
          : result.status === 'still-registered'
            ? t('Kaldırıcı başlatıldı ama kayıt hâlâ duruyor (iptal edilmiş olabilir)')
            : t('Kaldırma işlemi iptal edildi.')
      setMessage(statusMessage)
      if (result.status !== 'cancelled') announceToast(statusMessage)
      if (result.registryBackupCreated) {
        announceToast(t('Kaldırma öncesi kayıt defteri yedeği Karantina sayfasında saklandı.'))
      }
      if (result.status === 'removed') {
        setSelectedApp(null)
        if (scanAfter) {
          await handleScanLeftovers(application)
        } else {
          setLastRemovedApp(application)
        }
      }
    } catch (cause) {
      const message = t('Hata: {error}', { error: getErrorMessage(cause) })
      setError(message)
      announceToast(message, 'error')
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function handleOpenInstallLocation() {
    if (!selectedApp) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await window.uninstaller.openInstallLocation(selectedApp.id)
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function handleScanLeftovers(application = selectedApp) {
    if (!application) return
    const activityId = createActivityId('leftover-scan')
    leftoverScanCancelled.current = false
    activeLeftoverScanId.current = activityId
    startActivity(activityId, t('Kalıntılar taranıyor…'), async () => {
      leftoverScanCancelled.current = true
      await window.uninstaller.cancelLeftoverScan(activityId)
    })
    setBusy(true)
    setError('')
    setMessage('')
    setDeepClean(null)
    setSelectedCandidates([])
    setCleanupUndoId(null)
    setCleanupSummary(null)
    setWizardError('')
    setWizardAppName(application.name)
    setWizardStep('scanning')
    setLeftoverProgress({
      stage: 'verifying',
      scannedEntries: 0,
      currentPath: application.installLocation || ''
    })
    setSelectedCleanupApp(application)
    setSelectedApp(null)
    setLastRemovedApp(null)
    try {
      const result = await window.uninstaller.scanLeftovers(
        application.id,
        scanDepth,
        activityId
      )
      setDeepClean(result)
      setSelectedCandidates(
        result.candidates
          .filter((candidate) => candidate.confidence === 'high')
          .map((candidate) => candidate.id)
      )
      setSelectedCleanupApp(application)
      setLeftoverProgress(null)
      setWizardStep('results')
      setMessage(
        result.candidates.length > 0
          ? t('{count} olası kalıntı bulundu. Silmek istediklerinizi seçin.', { count: result.candidates.length })
          : t('Bu uygulamayla eşleşen kalıntı bulunamadı.')
      )
    } catch (cause) {
      if (leftoverScanCancelled.current) {
        setWizardStep('idle')
        setLeftoverProgress(null)
        setMessage(t('Tarama iptal edildi.'))
      } else {
        setWizardError(getErrorMessage(cause))
        setLeftoverProgress(null)
        setWizardStep('error')
      }
    } finally {
      if (activeLeftoverScanId.current === activityId) activeLeftoverScanId.current = null
      endActivity(activityId)
      setBusy(false)
    }
  }

  function closeLeftoverWizard() {
    if (wizardStep === 'scanning' || wizardStep === 'cleaning') return
    setWizardStep('idle')
    setLeftoverProgress(null)
    setWizardError('')
    setCleanupSummary(null)
  }

  function handleCancelLeftoverScan() {
    const requestId = activeLeftoverScanId.current
    if (!requestId) return
    leftoverScanCancelled.current = true
    void window.uninstaller.cancelLeftoverScan(requestId)
  }

  function updateScanAfterUninstall(checked: boolean) {
    setScanAfterUninstall(checked)
    try {
      window.localStorage.setItem(SCAN_AFTER_UNINSTALL_STORAGE_KEY, checked ? '1' : '0')
    } catch {
      // The preference stays active for this session when storage is unavailable.
    }
  }

  async function handleApplicationContextMenu(
    application: InstalledApplication,
    event: MouseEvent
  ) {
    event.preventDefault()
    event.stopPropagation()
    try {
      const action = await showNativeContextMenu({
        kind: 'application',
        appId: application.id
      })
      if (!action) return
      if (action === 'open') {
        await window.uninstaller.openInstallLocation(application.id)
        return
      }
      if (action === 'copy') {
        const api = window.nativeContextMenu
        if (!api) throw new Error(t('Bağlam menüsü kullanılamıyor.'))
        await api.copyPath({ kind: 'application', appId: application.id })
        return
      }
      if (action === 'move-to-drive') {
        if (application.installLocation) onMoveToDrive?.(application.installLocation)
        return
      }
      if (action === 'uninstall') {
        await handleUninstall(application)
        return
      }
      if (action === 'scan-leftovers') {
        await handleScanLeftovers(application)
        return
      }

      const activityId = createActivityId('context-menu-remove')
      startActivity(activityId, t('Öğe kaldırılıyor…'))
      try {
        const result = await window.diskStorageAnalyzer?.removeCategoryItem(
          { kind: 'application', appId: application.id },
          action,
          getNativeContextMenuLabels()
        )
        if (!result) throw new Error(t('Öğe kaldırma özelliği kullanılamıyor.'))
        if (result.status === 'cancelled') return
        if (result.status === 'quarantined') {
          announceQuarantineChanged()
          announceToast(
            application.sizeBytes
              ? t('{count} öğe karantinaya alındı ({size})', {
                  count: 1,
                  size: formatBytes(application.sizeBytes, sizeUnit)
                })
              : t('{count} öğe karantinaya alındı.', { count: 1 })
          )
        } else {
          announceToast(
            application.sizeBytes
              ? t('{count} öğe silindi ({size})', {
                  count: 1,
                  size: formatBytes(application.sizeBytes, sizeUnit)
                })
              : t('{count} öğe silindi.', { count: 1 })
          )
        }
        await loadApplications(true)
      } finally {
        endActivity(activityId)
      }
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    }
  }

  useEffect(() => {
    if (
      !contextMenuAction ||
      !applicationsLoaded ||
      listLoading ||
      handledContextActionId.current === contextMenuAction.requestId
    ) {
      return
    }

    handledContextActionId.current = contextMenuAction.requestId
    const application = applications.find((item) => item.id === contextMenuAction.appId)
    if (!application) {
      setError(t('Uygulama artık listede değil. Listeyi yenileyin ve yeniden deneyin.'))
    } else if (contextMenuAction.action === 'uninstall') {
      void handleUninstall(application)
    } else {
      void handleScanLeftovers(application)
    }
    onContextMenuActionHandled(contextMenuAction.requestId)
  }, [applications, applicationsLoaded, contextMenuAction, listLoading])

  function toggleCandidate(candidateId: string) {
    setSelectedCandidates((current) =>
      current.includes(candidateId)
        ? current.filter((id) => id !== candidateId)
        : [...current, candidateId]
    )
  }

  async function handleCleanLeftovers() {
    if (!deepClean || selectedCandidates.length === 0) return
    const scan = deepClean
    const candidateIds = [...selectedCandidates]
    const activityId = createActivityId('leftover-cleanup')
    startActivity(activityId, t('Kalıntılar temizleniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    setWizardError('')
    setWizardAppName(scan.appName)
    setWizardStep('cleaning')
    try {
      const result = await window.uninstaller.cleanLeftovers(scan.scanId, candidateIds)
      const cleanedCandidates = scan.candidates.filter((candidate) =>
        candidateIds.includes(candidate.id)
      )
      const knownBytes =
        cleanedCandidates.length === result.removedCount &&
        cleanedCandidates.every((candidate) => candidate.sizeBytes !== null)
      const cleanedBytes = cleanedCandidates.reduce(
        (total, candidate) => total + (candidate.sizeBytes ?? 0),
        0
      )
      if (result.undoId) announceQuarantineChanged()
      if (result.removedCount > 0) {
        const count = result.removedCount
        const size = formatBytes(cleanedBytes, sizeUnit)
        const message = result.undoId
          ? knownBytes
            ? t('{count} öğe karantinaya alındı ({size})', { count, size })
            : t('{count} öğe karantinaya alındı.', { count })
          : knownBytes
            ? t('{count} öğe silindi ({size})', { count, size })
            : t('{count} öğe silindi.', { count })
        announceToast(message)
      }
      if (result.failures.length > 0) {
        announceToast(
          t('Hata: {error}', { error: result.failures[0]?.message ?? t('Beklenmeyen bir hata oluştu.') }),
          'error'
        )
      }
      if (result.removedCount === 0 && result.failures.length > 0) {
        setWizardError(
          result.failures.map((failure) => `${failure.path}: ${failure.message}`).join('\n')
        )
        setWizardStep('results')
        return
      }
      setCleanupUndoId(result.undoId ?? null)
      setCleanupSummary({
        appName: scan.appName,
        removedCount: result.removedCount,
        skippedCount: result.skippedCount,
        cleanedBytes,
        knownBytes,
        undoId: result.undoId ?? null,
        failures: result.failures
      })
      const failureDetails = result.failures
        .map((failure) => `${failure.path}: ${failure.message}`)
        .join('\n')
      setDeepClean(null)
      setSelectedCandidates([])
      setSelectedCleanupApp(null)
      await loadApplications()
      setMessage(
        `${t('{removed} öğe kaldırıldı, {skipped} öğe atlandı.', { removed: result.removedCount, skipped: result.skippedCount })}${
          failureDetails ? `\n${t('Tamamlanamayanlar:')}\n${failureDetails}` : ''
        }`
      )
      setWizardStep('cleaned')
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
      setWizardError(message)
      setWizardStep('results')
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function handleUndoCleanup() {
    if (!cleanupUndoId) return
    const activityId = createActivityId('leftover-restore')
    startActivity(activityId, t('Geri yükleniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    setWizardError('')
    try {
      const result = await window.uninstaller.undoCleanup(cleanupUndoId)
      announceQuarantineChanged()
      if (result.failures.length > 0 && (result.restoredCount ?? 0) === 0) {
        const failureMessage = result.failures
          .map((failure) => `${failure.path}: ${failure.message}`)
          .join('\n')
        setWizardError(failureMessage)
        setError(
          t('Hata: {error}', {
            error: result.failures[0]?.message ?? t('Beklenmeyen bir hata oluştu.')
          })
        )
        announceToast(
          t('Hata: {error}', {
            error: result.failures[0]?.message ?? t('Beklenmeyen bir hata oluştu.')
          }),
          'error'
        )
        await loadApplications()
        return
      }
      setCleanupUndoId(null)
      setCleanupSummary(null)
      if (wizardStep === 'cleaned') setWizardStep('idle')
      await loadApplications()
      setMessage(
        `${t('{count} öğe geri alındı.', { count: result.restoredCount ?? 0 })}${
          result.failures.length > 0
            ? ` ${t('{count} öğe geri alınamadı.', { count: result.failures.length })}`
            : ''
        }`
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function handleScanOrphans() {
    const activityId = createActivityId('orphan-scan')
    let cancellationRequested = false
    startActivity(activityId, t('Yetim kalıntılar taranıyor…'), async () => {
      cancellationRequested = true
      await window.uninstaller.cancelOrphanScan(activityId)
    })
    setBusy(true)
    setError('')
    setMessage('')
    setOrphanScan(null)
    setSelectedOrphanCandidates([])
    try {
      const result = await window.uninstaller.scanOrphans(activityId)
      setOrphanScan(result)
      setMessage(
        result.candidates.length > 0
          ? t('{count} olası yetim kalıntı bulundu.', { count: result.candidates.length })
          : t('Bağımsız taramada güvenli bir yetim aday bulunmadı.')
      )
    } catch (cause) {
      if (cancellationRequested) {
        setMessage(t('Tarama iptal edildi.'))
      } else {
        setError(getErrorMessage(cause))
      }
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function handleCleanOrphans() {
    if (!orphanScan || selectedOrphanCandidates.length === 0) return
    const activityId = createActivityId('orphan-cleanup')
    startActivity(activityId, t('Kalıntılar temizleniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.uninstaller.cleanOrphans(
        orphanScan.scanId,
        selectedOrphanCandidates
      )
      const selectedOrphans = orphanScan.candidates.filter((candidate) =>
        selectedOrphanCandidates.includes(candidate.id)
      )
      const knownBytes =
        selectedOrphans.length === result.removedCount &&
        selectedOrphans.every((candidate) => candidate.sizeBytes !== null)
      const cleanedBytes = selectedOrphans.reduce(
        (total, candidate) => total + (candidate.sizeBytes ?? 0),
        0
      )
      if (result.undoId) announceQuarantineChanged()
      if (result.removedCount > 0) {
        const count = result.removedCount
        const size = formatBytes(cleanedBytes, sizeUnit)
        const message = result.undoId
          ? knownBytes
            ? t('{count} öğe karantinaya alındı ({size})', { count, size })
            : t('{count} öğe karantinaya alındı.', { count })
          : knownBytes
            ? t('{count} öğe silindi ({size})', { count, size })
            : t('{count} öğe silindi.', { count })
        announceToast(message)
      }
      if (result.failures.length > 0) {
        announceToast(
          t('Hata: {error}', { error: result.failures[0]?.message ?? t('Beklenmeyen bir hata oluştu.') }),
          'error'
        )
      }
      setOrphanUndoId(result.undoId ?? null)
      setOrphanScan(null)
      setSelectedOrphanCandidates([])
      setMessage(
        `${t('{removed} güvenli aday işlendi, {skipped} aday atlandı.', { removed: result.removedCount, skipped: result.skippedCount })}${
          result.failures.length > 0
            ? `\n${t('Tamamlanamayanlar:')}\n${result.failures
                .map((failure) => `${failure.path}: ${failure.message}`)
                .join('\n')}`
            : ''
        }`
      )
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function handleUndoOrphanCleanup() {
    if (!orphanUndoId) return
    const activityId = createActivityId('orphan-restore')
    startActivity(activityId, t('Geri yükleniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await window.uninstaller.undoOrphanCleanup(orphanUndoId)
      announceQuarantineChanged()
      setOrphanUndoId(null)
      setMessage(t('Yetim kalıntı temizliği geri alındı.'))
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  return (
    <section>
      {!compact && <header className="mb-8">
        <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">
          {t('Modül 03')}
        </p>
        <h1 className="text-4xl font-semibold tracking-tight">{t('App & Game Uninstaller')}</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
          {t('Windows kaldırma kayıtlarını inceleyin. Kaldırıcı, kayıt defterindeki komut olduğu gibi onayınıza sunularak shell kullanmadan başlatılır. Kalan dosyaları silmek için ayrıca tarama, öğe seçimi ve onay gerekir.')}
        </p>
      </header>}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <input
          className="min-h-10 min-w-64 flex-1 rounded-lg border border-white/10 bg-panel px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-accent/60"
          type="search"
          placeholder={t('Uygulama, yayıncı veya sürüm ara')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={t('Yüklü uygulamalarda ara')}
        />
        <button className="button-secondary" disabled={busy} onClick={() => void loadApplications()}>
          {t('Listeyi Yenile')}
        </button>
        <ListSortControl value={sortOrder} onChange={onSortOrderChange} />
        {!compact && (
          <button className="button-secondary" disabled={busy} onClick={() => void handleScanOrphans()}>
            {t('Kalan Dosyaları Bul')}
          </button>
        )}
      </div>

      {lastRemovedApp && wizardStep === 'idle' && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/25 bg-accent/5 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {t('{name} kaldırıldı.', { name: lastRemovedApp.name })}
            </p>
            <p className="mt-0.5 text-xs leading-5 text-muted">
              {t('Artakalan dosya ve kayıtları taramak ister misiniz? Hiçbir şey otomatik silinmez.')}
            </p>
          </div>
          <button
            className="button-primary shrink-0"
            disabled={busy}
            onClick={() => void handleScanLeftovers(lastRemovedApp)}
          >
            {t('Artakalanları Tara')}
          </button>
        </div>
      )}

      <div className="mb-5 flex flex-wrap gap-3" aria-label={t('Yüklü yazılım kategorileri')}>
        {(
          [
            ['all', t('Tümü')],
            ['game', t('Oyunlar')],
            ['developer', t('Kodlama ve geliştirici araçları')],
            ['desktop-application', t('Masaüstü uygulamaları')],
            ['microsoft', t('Microsoft bileşenleri')],
            ['mod', t('Modlar / araçlar')]
          ] as const
        ).map(([category, label]) => {
          const count =
            category === 'all'
              ? installedApplications.length
              : installedApplications.filter((application) => application.category === category)
                  .length
          return (
            <button
              key={category}
              className={`rounded-full border px-3 py-1.5 text-xs ${
                categoryFilter === category
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-white/10 text-muted hover:text-ink'
              }`}
              aria-pressed={categoryFilter === category}
              onClick={() => setCategoryFilter(category)}
            >
              {label} · {count.toLocaleString(getIntlLocale())}
            </button>
          )
        })}
      </div>

      <div className="w-full">
        {showListLoading && <LoadingStatus label={t('Liste yükleniyor…')} />}
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-panel">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 text-xs text-muted">
            <span>
              {t('{count} yüklü öğe ·', { count: installedApplications.length.toLocaleString(getIntlLocale()) })}{' '}
              {installedApplications.filter((application) => application.source !== 'registry').length}{' '}
              {t('mağaza oyunu ·')}{' '}
              {orphanedApplications.length} {t('kayıt/klasör kalıntısı')}
            </span>
            <span>
              {t('{count} gösteriliyor', { count: filteredApplications.length.toLocaleString(getIntlLocale()) })}
              {skippedCount > 0 ? ` · ${t('{count} kayıt okunamadı', { count: skippedCount })}` : ''}
            </span>
          </div>
          {filteredApplications.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted">
              {busy ? t('Yüklü uygulamalar okunuyor…') : t('Eşleşen uygulama bulunamadı.')}
            </p>
          ) : (
            <div className="application-category-strip flex gap-4 overflow-x-auto p-4">
              {applicationSections.map((section) => (
                <section
                  key={section.key}
                  className="application-category-column min-w-[280px] max-w-[280px] rounded-xl border border-white/10 bg-canvas/40 p-3"
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{section.label}</h3>
                    <span
                      className="rounded-full px-2 py-1 text-[10px]"
                      style={{ backgroundColor: `${section.color}18`, color: section.color }}
                    >
                      {section.applications.length}
                    </span>
                  </div>
                  {section.applications.length > 0 ? (
                    <VirtualizedApplicationList
                      applications={section.applications}
                      iconMap={iconMap}
                      selectedAppId={selectedApp?.id ?? null}
                      onSelect={chooseApplication}
                      onVisibleApplications={loadApplicationIcons}
                      onContextMenu={(application, event) =>
                        void handleApplicationContextMenu(application, event)
                      }
                      sizeUnit={sizeUnit}
                    />
                  ) : (
                    <p className="py-8 text-center text-xs text-muted">{t('Bu bölüm boş.')}</p>
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {orphanScan && (
        <section className="mt-5 rounded-2xl border border-yellow-400/20 bg-panel p-5">
          <h2 className="text-lg font-semibold">{t('Geriye Kalan Dosyalar')}</h2>
          <p className="mt-2 text-sm text-muted">{orphanScan.warning}</p>
          {orphanScan.skippedCount > 0 && (
            <p className="mt-1 text-xs text-muted">
              {t('{count} öğe erişilemedi veya tarama dışında kaldı.', { count: orphanScan.skippedCount })}
            </p>
          )}
          {orphanScan.candidates.length === 0 ? (
            <p className="mt-4 text-sm text-muted">{t('Güvenli seviyede aday bulunmadı.')}</p>
          ) : (
            <div className="mt-4 max-h-72 overflow-auto rounded-lg border border-white/10">
              {orphanScan.candidates.map((candidate) => (
                <label
                  key={candidate.id}
                  className={`flex items-start gap-3 border-b border-white/5 px-3 py-3 last:border-0 ${
                    candidate.confidence === 'low'
                      ? 'cursor-not-allowed opacity-60'
                      : 'cursor-pointer hover:bg-white/[0.03]'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-1 accent-lime-400"
                    disabled={candidate.confidence === 'low'}
                    checked={selectedOrphanCandidates.includes(candidate.id)}
                    onChange={() =>
                      setSelectedOrphanCandidates((current) =>
                        current.includes(candidate.id)
                          ? current.filter((id) => id !== candidate.id)
                          : [...current, candidate.id]
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="block text-xs uppercase text-muted">
                      {getOrphanTypeLabel(candidate.type)} · {candidate.confidence === 'high'
                        ? t('Yüksek güven')
                        : candidate.confidence === 'medium'
                          ? t('Orta güven')
                          : t('Düşük güven')}
                    </span>
                    <span className="mt-1 block break-all text-sm">{candidate.path}</span>
                    <span className="mt-1 block text-xs text-muted">{t('Kaynak')}: {candidate.origin}</span>
                    <span className="mt-1 block text-xs text-muted">{candidate.reason}</span>
                    {candidate.sizeBytes !== null && (
                      <span className="mt-1 block text-xs text-muted">
                        {t('Boyut')}: {formatBytes(candidate.sizeBytes, sizeUnit)}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}
          {orphanScan.candidates.length > 0 && (
            <button
              className="button-primary mt-4"
              disabled={busy || selectedOrphanCandidates.length === 0}
              onClick={() => void handleCleanOrphans()}
            >
              {t('Seçili Dosyaları İncele ve Temizle ({count})', { count: selectedOrphanCandidates.length })}
            </button>
          )}
        </section>
      )}

      <div className="leftover-columns mt-5">
        <section className="leftover-panel">
          <div className="border-b border-white/10 p-4">
            <h2 className="text-sm font-semibold">{t('Eksik Kurulum / Kayıt Kalıntıları')}</h2>
            <p className="mt-1 text-xs leading-5 text-muted">
              {t('Kayıt defteri veya mağaza girdisi bulunan, ancak kurulum yolu eksik öğeler. Kurulu uygulama sayısına dahil edilmez.')}
            </p>
          </div>
          <div className="leftover-panel-list p-3">
            {orphanedApplications.length > 0 ? (
              <VirtualizedApplicationList
                applications={orphanedApplications}
                iconMap={iconMap}
                selectedAppId={selectedApp?.id ?? null}
                onSelect={chooseApplication}
                onVisibleApplications={loadApplicationIcons}
                onContextMenu={(application, event) =>
                  void handleApplicationContextMenu(application, event)
                }
                sizeUnit={sizeUnit}
              />
            ) : (
              <p className="py-8 text-center text-xs text-muted">
                {t('Eksik kurulum veya kayıt kalıntısı bulunmuyor.')}
              </p>
            )}
          </div>
        </section>

        <section className="leftover-panel leftover-panel-results p-4">
          <div className="mb-4 border-b border-white/10 pb-4">
            <h2 className="text-sm font-semibold">
              {t('Kullanılmayan Dosyalar')}{deepClean ? ` · ${deepClean.appName}` : ''}
            </h2>
            <p className="mt-1 text-xs leading-5 text-muted">
              {t('İlişkili adayları inceleyin; seçilenler ayardaki karantina tercihiyle temizlenir.')}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-muted">
                {t('Kalıntı tarama derinliği')}
                <select
                  className="min-h-9 rounded-lg border border-white/10 bg-canvas px-2 text-ink"
                  value={scanDepth}
                  disabled={busy}
                  onChange={(event) => setScanDepth(event.target.value as LeftoverScanDepth)}
                >
                  <option value="safe">{t('Güvenli')}</option>
                  <option value="medium">{t('Orta')}</option>
                  <option value="advanced">{t('Gelişmiş')}</option>
                </select>
              </label>
              <button
                className="button-secondary"
                disabled={busy || selectedCleanupApp?.installationState !== 'orphaned'}
                onClick={() => void handleScanLeftovers(selectedCleanupApp)}
              >
                {t('Artakalanları Tara')}
              </button>
            </div>
            {selectedCleanupApp && !deepClean && (
              <p className="mt-3 break-all text-xs text-muted">
                {t('Seçili öğe:')} <span className="text-ink">{selectedCleanupApp.name}</span> ·{' '}
                {selectedCleanupApp.installLocation || selectedCleanupApp.publisher || t('Kayıt girdisi')}
              </p>
            )}
          </div>
          {!deepClean ? (
            <p className="py-8 text-center text-sm text-muted">
              {t('Soldan bir eksik kurulum seçip tarama başlatın. Yüksek güvenli eşleşmeler varsayılan seçilir.')}
            </p>
          ) : (
            <>
              <p className="mb-3 text-xs leading-5 text-muted">{deepClean.warning}</p>
              <p className="mb-3 text-xs text-muted">
                {t('Güvenli: doğrudan eşleşmeler · Orta: ek kullanıcı verileri · Gelişmiş: derin klasör ve kısayol taraması')}
              </p>
              {deepClean.skippedCount > 0 && (
                <p className="mb-3 text-xs text-muted">
                  {t('Erişilemeyen veya değişmiş {count} öğe atlandı.', { count: deepClean.skippedCount })}
                </p>
              )}
              {deepClean.candidates.length === 0 ? (
                <p className="py-5 text-sm text-muted">{t('Seçilebilir artık klasör veya kayıt girdisi yok.')}</p>
              ) : (
                <>
                  <div className="mb-3 flex flex-wrap gap-2">
                    <button
                      className="button-secondary"
                      disabled={busy}
                      onClick={() =>
                        setSelectedCandidates(
                          deepClean.candidates
                            .filter((candidate) => candidate.confidence !== 'low')
                            .map((candidate) => candidate.id)
                        )
                      }
                    >
                      {t('Tümünü Seç')}
                    </button>
                    <button
                      className="button-secondary"
                      disabled={busy || selectedCandidates.length === 0}
                      onClick={() => setSelectedCandidates([])}
                    >
                      {t('Seçimi Kaldır')}
                    </button>
                  </div>
                  <div className="mb-4 max-h-[28rem] overflow-auto rounded-lg border border-white/10">
                    {deepClean.candidates.map((candidate) => (
                      <label
                        key={candidate.id}
                        className={`flex items-start gap-3 border-b border-white/5 px-3 py-3 last:border-0 ${
                          candidate.confidence === 'low'
                            ? 'cursor-not-allowed opacity-60'
                            : 'cursor-pointer hover:bg-white/[0.03]'
                        }`}
                      >
                        <input
                          className="mt-1 accent-lime-400"
                          type="checkbox"
                          disabled={candidate.confidence === 'low'}
                          checked={selectedCandidates.includes(candidate.id)}
                          onChange={() => toggleCandidate(candidate.id)}
                        />
                        <span className="min-w-0">
                          <span className="block text-xs uppercase text-muted">
                            {candidate.type === 'directory'
                              ? t('Klasör')
                              : candidate.type === 'file'
                                ? t('Dosya / kısayol')
                                : t('Kayıt defteri girdisi')} · {candidate.confidence === 'high'
                              ? t('Yüksek güven')
                              : candidate.confidence === 'medium'
                                ? t('Emin değilim')
                                : t('Düşük güven')}
                          </span>
                          <span className="mt-1 block break-all text-sm">{candidate.path}</span>
                          <span className="mt-1 block text-xs text-muted">{candidate.reason}</span>
                          {candidate.sizeBytes !== null && (
                            <span className="mt-1 block text-xs text-muted">
                              {formatBytes(candidate.sizeBytes, sizeUnit)}
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                  <button
                    className="button-primary"
                    disabled={busy || selectedCandidates.length === 0}
                    onClick={() => void handleCleanLeftovers()}
                  >
                    {preferQuarantine
                      ? t('Seçilenleri Temizle (Karantinaya Al)')
                      : t('Seçilenleri Kalıcı Olarak Sil')} ({selectedCandidates.length})
                  </button>
                  {selectedCandidates.length > 0 && (
                    <p className="mt-3 text-xs leading-5 text-yellow-200">
                      {preferQuarantine
                        ? t('{count} öğe karantinaya alınacak ve geri alınabilir.', {
                            count: selectedCandidates.length
                          })
                        : t('{count} öğe kalıcı olarak silinecek. Bu işlem geri alınamaz.', {
                            count: selectedCandidates.length
                          })}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>

      {selectedApp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-5 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('{name} ayrıntıları', { name: selectedApp.name })}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedApp(null)
          }}
        >
          <article className="application-detail-modal max-h-[88vh] w-full max-w-3xl overflow-auto rounded-2xl border border-white/10 bg-panel p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-5">
              <div className="flex min-w-0 items-center gap-4">
                <ApplicationIcon
                  name={selectedApp.name}
                  category={selectedApp.category}
                  source={selectedApp.source}
                  dataUrl={iconMap[selectedApp.id]}
                  large
                />
                <div className="min-w-0">
                  <span className="text-xs uppercase tracking-wide text-accent">
                    {getCategoryLabel(selectedApp.category)}
                  </span>
                  <h2 className="mt-1 break-words text-2xl font-semibold">{selectedApp.name}</h2>
                </div>
              </div>
              <button
                className="drawer-close shrink-0"
                aria-label={t('Ayrıntıları kapat')}
                onClick={() => setSelectedApp(null)}
              >
                ×
              </button>
            </div>
            <dl className="mt-5 grid gap-4 sm:grid-cols-2">
              <Detail label={t('Yayıncı')} value={selectedApp.publisher || t('Bilinmiyor')} />
              <Detail label={t('Sürüm')} value={selectedApp.version || t('Bilinmiyor')} />
              <Detail label={t('Kaynak')} value={getSourceLabel(selectedApp.source)} />
              <Detail
                label={t('Durum')}
                value={
                  selectedApp.installationState === 'orphaned'
                    ? selectedApp.source === 'registry'
                      ? t('Kurulum bulunamadı · kayıt kalıntısı')
                      : t('Kullanılmayan oyun klasörü')
                    : t('Yüklü')
                }
              />
              <Detail label={t('Boyut')} value={formatApplicationSize(selectedApp, sizeUnit)} />
              <Detail label={t('Yükleme yolu')} value={selectedApp.installLocation || t('Bilinmiyor')} />
              <Detail
                label={t('Kaldırma komutu')}
                value={
                  selectedApp.uninstallCommand ||
                  (isStoreSource(selectedApp)
                    ? t('Mağaza uygulaması üzerinden kaldırılır')
                    : t('Kullanılamıyor'))
                }
              />
            </dl>
            {selectedApp.installationState === 'installed' &&
              selectedApp.source === 'registry' &&
              selectedApp.uninstallCommand && (
                <label className="mt-6 flex cursor-pointer items-start gap-3 rounded-xl border border-accent/25 bg-accent/[0.05] p-4">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 accent-lime-400"
                    checked={scanAfterUninstall}
                    disabled={busy}
                    onChange={(event) => updateScanAfterUninstall(event.target.checked)}
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      {t('Kaldır ve artakalanları tara')}
                      <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent">
                        {t('Önerilen')}
                      </span>
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-muted">
                      {t('Kaldırma bittikten sonra kalan dosya ve kayıtlar taranır; sonuçları siz onaylarsınız. Hiçbir şey otomatik silinmez.')}
                    </span>
                  </span>
                </label>
              )}
            <div className="mt-4 flex flex-wrap gap-3 border-t border-white/10 pt-5">
              {(selectedApp.source === 'registry' || isStoreUninstallable(selectedApp)) && (
                <button
                  className="button-primary"
                  disabled={
                    busy ||
                    selectedApp.installationState !== 'installed' ||
                    (!isStoreSource(selectedApp) && !selectedApp.uninstallCommand)
                  }
                  onClick={() => void handleUninstall()}
                >
                  {isStoreSource(selectedApp)
                    ? t('Mağaza Kaldırıcısını Aç')
                    : t('Kaldırıcıyı Başlat')}
                </button>
              )}
              <button
                className={selectedApp.source === 'registry' ? 'button-secondary' : 'button-primary'}
                disabled={
                  busy ||
                  !selectedApp.installLocation ||
                  selectedApp.installationState !== 'installed'
                }
                onClick={() => void handleOpenInstallLocation()}
              >
                {t('Yükleme klasörünü aç')}
              </button>
              <label className="flex items-center gap-2 text-xs text-muted">
                {t('Kalıntı tarama derinliği')}
                <select
                  className="min-h-9 rounded-lg border border-white/10 bg-canvas px-2 text-ink"
                  value={scanDepth}
                  disabled={busy}
                  onChange={(event) => setScanDepth(event.target.value as LeftoverScanDepth)}
                >
                  <option value="safe">{t('Güvenli')}</option>
                  <option value="medium">{t('Orta')}</option>
                  <option value="advanced">{t('Gelişmiş')}</option>
                </select>
              </label>
              <button
                className="button-secondary"
                disabled={busy || selectedApp.installationState !== 'orphaned'}
                onClick={() => void handleScanLeftovers()}
              >
                {selectedApp.installationState === 'orphaned'
                  ? t('Artakalanları Tara')
                  : t('Önce bu oyun veya uygulamayı kaldırın')}
              </button>
            </div>
          </article>
        </div>
      )}

      {wizardStep !== 'idle' && (
        <LeftoverWizard
          step={wizardStep}
          appName={wizardAppName}
          progress={leftoverProgress}
          scan={deepClean}
          selectedCandidates={selectedCandidates}
          scanDepth={scanDepth}
          preferQuarantine={preferQuarantine}
          busy={busy}
          error={wizardError}
          cleanupSummary={cleanupSummary}
          sizeUnit={sizeUnit}
          onDepthChange={setScanDepth}
          onRescan={() => {
            if (selectedCleanupApp) void handleScanLeftovers(selectedCleanupApp)
          }}
          onCancelScan={handleCancelLeftoverScan}
          onToggleCandidate={toggleCandidate}
          onSelectAll={() => {
            if (!deepClean) return
            setSelectedCandidates(
              deepClean.candidates
                .filter((candidate) => candidate.confidence !== 'low')
                .map((candidate) => candidate.id)
            )
          }}
          onClearSelection={() => setSelectedCandidates([])}
          onClean={() => void handleCleanLeftovers()}
          onUndoCleanup={() => void handleUndoCleanup()}
          onClose={closeLeftoverWizard}
        />
      )}

      {(error || message) && (
        <div
          className={`mt-5 flex items-start justify-between gap-3 whitespace-pre-wrap rounded-xl border px-4 py-3 text-sm ${
            error
              ? 'border-red-400/20 bg-red-400/5 text-red-300'
              : 'border-accent/20 bg-accent/5 text-accent'
          }`}
          role={error ? 'alert' : 'status'}
        >
          {error ? <ReportableError message={error} /> : <span>{message}</span>}
          {!error && cleanupUndoId && (
            <button
              className="button-secondary shrink-0"
              disabled={busy}
              onClick={() => void handleUndoCleanup()}
            >
              {t('Temizliği Geri Al')}
            </button>
          )}
          {!error && orphanUndoId && (
            <button
              className="button-secondary shrink-0"
              disabled={busy}
              onClick={() => void handleUndoOrphanCleanup()}
            >
              {t('Kalan Dosyaları Geri Getir')}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function getCategoryLabel(category: InstalledApplication['category']): string {
  switch (category) {
    case 'game':
      return t('Oyun')
    case 'microsoft':
      return 'Microsoft'
    case 'mod':
      return t('Mod / Araç')
    case 'developer':
      return t('Kodlama / Geliştirici')
    case 'desktop-application':
      return t('Masaüstü uygulaması')
  }
}

function isStoreSource(application: InstalledApplication): boolean {
  return application.source === 'steam' || application.source === 'epic'
}

function isStoreUninstallable(application: InstalledApplication): boolean {
  return isStoreSource(application) && application.installationState === 'installed'
}

function getOrphanTypeLabel(type: OrphanCandidate['type']): string {
  switch (type) {
    case 'directory':
      return t('Klasör')
    case 'registry-key':
      return t('Kayıt defteri girdisi')
    case 'startup':
      return t('Başlangıç öğesi')
    case 'service':
      return t('Hizmet')
  }
}

const ApplicationCard = memo(function ApplicationCard({
  application,
  dataUrl,
  top,
  position,
  setSize,
  selected,
  onSelect,
  onContextMenu,
  sizeUnit
}: {
  application: InstalledApplication
  dataUrl: string | null | undefined
  top: number
  position: number
  setSize: number
  selected: boolean
  onSelect: (application: InstalledApplication) => void
  onContextMenu: (application: InstalledApplication, event: MouseEvent<HTMLButtonElement>) => void
  sizeUnit: 'auto' | 'gb' | 'mb'
}) {
  return (
    <button
      className={`application-card absolute left-0 grid w-full grid-cols-[40px_minmax(0,1fr)] items-center gap-3 rounded-xl border px-3 py-1 text-left ${
        selected
          ? 'border-accent/35 bg-accent/10'
          : 'border-white/[0.07] bg-panel hover:border-white/15'
      }`}
      style={{
        top,
        height: APPLICATION_CARD_HEIGHT
      }}
      aria-pressed={selected}
      aria-posinset={position}
      aria-setsize={setSize}
      onClick={() => onSelect(application)}
      onContextMenu={(event) => {
        if (application.installationState !== 'installed') return
        onContextMenu(application, event)
      }}
    >
      <ApplicationIcon
        name={application.name}
        category={application.category}
        source={application.source}
        dataUrl={dataUrl}
      />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{application.name}</span>
        <span className="mt-1 block truncate text-xs text-muted">
          {formatApplicationSize(application, sizeUnit)}
        </span>
        <span className="mt-1 block truncate text-[11px] text-accent">
          {application.source !== 'registry'
            ? getSourceLabel(application.source)
            : getCategoryLabel(application.category)}
        </span>
      </span>
    </button>
  )
})

const VirtualizedApplicationList = memo(function VirtualizedApplicationList({
  applications,
  iconMap,
  selectedAppId,
  onSelect,
  onVisibleApplications,
  onContextMenu,
  sizeUnit
}: {
  applications: InstalledApplication[]
  iconMap: Record<string, string | null>
  selectedAppId: string | null
  onSelect: (application: InstalledApplication) => void
  onVisibleApplications: (applications: InstalledApplication[]) => void
  onContextMenu: (application: InstalledApplication, event: MouseEvent<HTMLButtonElement>) => void
  sizeUnit: 'auto' | 'gb' | 'mb'
}) {
  const scrollContainer = useRef<HTMLDivElement>(null)
  const iconRequestTimer = useRef<number | null>(null)
  const [firstVisibleRow, setFirstVisibleRow] = useState(0)
  const viewportHeight = 500
  const totalHeight = applications.length * APPLICATION_ROW_HEIGHT
  const startIndex = Math.max(
    0,
    firstVisibleRow - APPLICATION_OVERSCAN
  )
  const endIndex = Math.min(
    applications.length,
    firstVisibleRow +
      Math.ceil(viewportHeight / APPLICATION_ROW_HEIGHT) +
      APPLICATION_OVERSCAN
  )
  const visibleApplications = useMemo(
    () => applications.slice(startIndex, endIndex),
    [applications, endIndex, startIndex]
  )

  useEffect(() => {
    if (scrollContainer.current) scrollContainer.current.scrollTop = 0
    setFirstVisibleRow(0)
  }, [applications])

  useEffect(() => {
    iconRequestTimer.current = window.setTimeout(() => {
      iconRequestTimer.current = null
      void onVisibleApplications(visibleApplications)
    }, ICON_REQUEST_IDLE_DELAY_MS)
    return () => {
      if (iconRequestTimer.current !== null) {
        window.clearTimeout(iconRequestTimer.current)
        iconRequestTimer.current = null
      }
    }
  }, [onVisibleApplications, visibleApplications])

  return (
    <div
      ref={scrollContainer}
      className="application-virtual-scroll overflow-y-auto pr-1"
      style={{ height: Math.min(500, totalHeight) }}
      onScroll={(event) =>
        setFirstVisibleRow(Math.floor(event.currentTarget.scrollTop / APPLICATION_ROW_HEIGHT))
      }
      role="list"
      aria-label={t('Uygulamalar')}
    >
      <div className="relative w-full" style={{ height: totalHeight }}>
        {visibleApplications.map((application, index) => {
          const itemIndex = startIndex + index
          return (
            <ApplicationCard
              key={application.id}
              application={application}
              dataUrl={iconMap[application.id]}
              top={itemIndex * APPLICATION_ROW_HEIGHT}
              position={itemIndex + 1}
              setSize={applications.length}
              selected={selectedAppId === application.id}
              onSelect={onSelect}
              onContextMenu={onContextMenu}
              sizeUnit={sizeUnit}
            />
          )
        })}
      </div>
    </div>
  )
})

function getSourceLabel(source: InstalledApplication['source']): string {
  switch (source) {
    case 'steam':
      return t('Steam kitaplığı')
    case 'epic':
      return t('Epic Games')
    case 'gog':
      return t('GOG Galaxy')
    case 'xbox':
      return t('Xbox / Microsoft')
    case 'ea':
      return 'EA'
    case 'ubisoft':
      return 'Ubisoft'
    case 'battle-net':
      return 'Battle.net'
    case 'riot':
      return 'Riot Games'
    case 'registry':
      return t('Windows uygulama kaydı')
  }
}

export const ApplicationIcon = memo(function ApplicationIcon({
  name,
  category,
  source,
  dataUrl,
  large = false
}: {
  name: string
  category: InstalledApplication['category']
  source: InstalledApplication['source']
  dataUrl?: string | null
  large?: boolean
}) {
  const [failed, setFailed] = useState(false)
  const sizeClass = large ? 'h-14 w-14 text-base' : 'h-10 w-10 text-xs'
  const sourceBadge: Partial<Record<InstalledApplication['source'], string>> = {
    steam: 'ST',
    epic: 'EP',
    gog: 'GO',
    xbox: 'XB',
    ea: 'EA',
    ubisoft: 'UB',
    'battle-net': 'BN',
    riot: 'RI'
  }
  const fallback =
    source !== 'registry' && sourceBadge[source]
      ? sourceBadge[source]
      : category === 'game'
        ? t('OY')
        : category === 'microsoft'
          ? 'MS'
          : category === 'mod'
            ? t('MOD')
            : category === 'developer'
              ? 'DEV'
              : name.trim().slice(0, 2).toLocaleUpperCase(getIntlLocale()) || t('UY')
  return (
    <span
      className={`${sizeClass} relative shrink-0 overflow-hidden rounded-xl border border-white/10 bg-canvas shadow-sm`}
      aria-label={t('{name} uygulama ikonu', { name })}
    >
      {dataUrl && !failed ? (
        <img
          className="h-full w-full object-contain p-1"
          src={dataUrl}
          alt=""
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-accent/20 to-sky-400/10 font-bold text-accent">
          {fallback}
        </span>
      )}
    </span>
  )
})

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 break-all text-sm">{value}</dd>
    </div>
  )
}
