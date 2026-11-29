import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type {
  DeepCleanScanResult,
  InstalledApplication,
  LeftoverScanDepth,
  OrphanScanResult
} from '../../shared/uninstaller'
import { announceQuarantineChanged } from './quarantine-events'

function formatBytes(bytes: number | null, unit: 'auto' | 'gb' | 'mb' = 'auto'): string {
  if (bytes === null || bytes <= 0) return 'Boyut verisi bekleniyor'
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
  return application.sizeNote ?? 'Boyut verisi bekleniyor'
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu.'
}

const ICON_BATCH_SIZE = 4
const APPLICATION_ROW_HEIGHT = 76
const APPLICATION_CARD_HEIGHT = 68
const APPLICATION_OVERSCAN = 3
const ICON_REQUEST_IDLE_DELAY_MS = 100

export default function UninstallerSection({
  compact = false,
  defaultScanDepth = 'safe',
  preferQuarantine = true,
  sizeUnit = 'auto'
}: {
  compact?: boolean
  defaultScanDepth?: LeftoverScanDepth
  preferQuarantine?: boolean
  sizeUnit?: 'auto' | 'gb' | 'mb'
}) {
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [cleanupUndoId, setCleanupUndoId] = useState<string | null>(null)
  const [orphanScan, setOrphanScan] = useState<OrphanScanResult | null>(null)
  const [selectedOrphanCandidates, setSelectedOrphanCandidates] = useState<string[]>([])
  const [orphanUndoId, setOrphanUndoId] = useState<string | null>(null)
  const [iconMap, setIconMap] = useState<Record<string, string | null>>({})
  const iconQueue = useRef<InstalledApplication[]>([])
  const requestedIcons = useRef(new Set<string>())
  const iconQueueRunning = useRef(false)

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
    setBusy(true)
    setError('')
    if (!preserveDetails) setMessage('')
    try {
      const result = await window.uninstaller.listInstalledApplications()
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
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void loadApplications()
  }, [])

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void loadApplications(true)
    }
    const unsubscribe = window.uninstaller.onUninstallComplete((appId) => {
      void loadApplications(true).then(() => {
        setMessage('Kaldırıcı kapandı ve uygulama listesi yeniden doğrulandı. Artakalanları tarayabilirsiniz.')
      })
    })
    window.addEventListener('focus', refreshIfVisible)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', refreshIfVisible)
    }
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
          .toLocaleLowerCase('tr-TR')
      })),
    [installedApplications]
  )
  const filteredApplications = useMemo(() => {
    const query = deferredSearch.trim().toLocaleLowerCase('tr-TR')
    return searchableApplications
      .filter(({ application, searchText }) => {
        const matchesCategory =
          categoryFilter === 'all' || application.category === categoryFilter
        return matchesCategory && (!query || searchText.includes(query))
      })
      .map(({ application }) => application)
  }, [categoryFilter, deferredSearch, searchableApplications])

  const applicationSections = useMemo(() => {
    const sections: Array<{
      key: string
      label: string
      applications: InstalledApplication[]
      color: string
    }> = [
      { key: 'game', label: 'Oyunlar', applications: [], color: '#a3e635' },
      { key: 'mod', label: 'Modlar ve araçlar', applications: [], color: '#c084fc' },
      { key: 'microsoft', label: 'Microsoft bileşenleri', applications: [], color: '#38bdf8' },
      { key: 'desktop-application', label: 'Uygulamalar', applications: [], color: '#34d399' },
      { key: 'large', label: 'Büyük öğeler', applications: [], color: '#fb923c' }
    ]
    for (const application of filteredApplications) {
      const section = sections.find((item) => item.key === application.category)
      if (section) section.applications.push(application)
    }
    return sections
  }, [filteredApplications])

  const chooseApplication = useCallback((application: InstalledApplication) => {
    setSelectedApp(application)
    setSelectedCleanupApp(
      application.installationState === 'orphaned' ? application : null
    )
    setDeepClean(null)
    setSelectedCandidates([])
    setError('')
    setMessage('')
  }, [])

  useEffect(() => {
    if (selectedApp?.installationState === 'orphaned') {
      setSelectedCleanupApp(selectedApp)
    }
  }, [selectedApp])

  async function handleUninstall() {
    if (!selectedApp) return
    setBusy(true)
    setError('')
    setMessage('')
    setDeepClean(null)
    try {
      const result = await window.uninstaller.launchUninstaller(selectedApp.id)
      if (result.registryBackupCreated) announceQuarantineChanged()
      setMessage(
        result.status === 'launched'
          ? `Kaldırıcı başlatıldı. Kaldırma penceresindeki işlemin tamamlanmasını bekleyin; ardından kalıntı taraması yapın.${
              result.registryBackupCreated ? ' Kaldırma öncesi kayıt defteri yedeği Karantina sayfasında saklandı.' : ''
            }`
          : 'Kaldırma işlemi iptal edildi.'
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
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
    setBusy(true)
    setError('')
    setMessage('')
    setDeepClean(null)
    setSelectedCandidates([])
    try {
      const result = await window.uninstaller.scanLeftovers(application.id, scanDepth)
      setDeepClean(result)
      setSelectedCandidates(
        result.candidates
          .filter((candidate) => candidate.confidence === 'high')
          .map((candidate) => candidate.id)
      )
      setSelectedApp(null)
      setSelectedCleanupApp(application)
      setMessage(
        result.candidates.length > 0
          ? `${result.candidates.length} olası kalıntı bulundu. Silmek istediklerinizi seçin.`
          : 'Bu uygulamayla eşleşen kalıntı bulunamadı.'
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function toggleCandidate(candidateId: string) {
    setSelectedCandidates((current) =>
      current.includes(candidateId)
        ? current.filter((id) => id !== candidateId)
        : [...current, candidateId]
    )
  }

  async function handleCleanLeftovers() {
    if (!deepClean || selectedCandidates.length === 0) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.uninstaller.cleanLeftovers(
        deepClean.scanId,
        selectedCandidates
      )
      if (result.undoId) announceQuarantineChanged()
      setCleanupUndoId(result.undoId ?? null)
      const failureDetails = result.failures
        .map((failure) => `${failure.path}: ${failure.message}`)
        .join('\n')
      setDeepClean(null)
      setSelectedCandidates([])
      setSelectedCleanupApp(null)
      await loadApplications()
      setMessage(
        `${result.removedCount} öğe kaldırıldı, ${result.skippedCount} öğe atlandı.${
          failureDetails ? `\nTamamlanamayanlar:\n${failureDetails}` : ''
        }`
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function handleUndoCleanup() {
    if (!cleanupUndoId) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.uninstaller.undoCleanup(cleanupUndoId)
      announceQuarantineChanged()
      setCleanupUndoId(null)
      await loadApplications()
      setMessage(
        `${result.restoredCount ?? 0} öğe geri alındı.${
          result.failures.length > 0
            ? ` ${result.failures.length} öğe geri alınamadı.`
            : ''
        }`
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function handleScanOrphans() {
    setBusy(true)
    setError('')
    setMessage('')
    setOrphanScan(null)
    setSelectedOrphanCandidates([])
    try {
      const result = await window.uninstaller.scanOrphans()
      setOrphanScan(result)
      setMessage(
        result.candidates.length > 0
          ? `${result.candidates.length} olası yetim kalıntı bulundu.`
          : 'Bağımsız taramada güvenli bir yetim aday bulunmadı.'
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function handleCleanOrphans() {
    if (!orphanScan || selectedOrphanCandidates.length === 0) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.uninstaller.cleanOrphans(
        orphanScan.scanId,
        selectedOrphanCandidates
      )
      if (result.undoId) announceQuarantineChanged()
      setOrphanUndoId(result.undoId ?? null)
      setOrphanScan(null)
      setSelectedOrphanCandidates([])
      setMessage(
        `${result.removedCount} güvenli aday işlendi, ${result.skippedCount} aday atlandı.${
          result.failures.length > 0
            ? `\nTamamlanamayanlar:\n${result.failures
                .map((failure) => `${failure.path}: ${failure.message}`)
                .join('\n')}`
            : ''
        }`
      )
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function handleUndoOrphanCleanup() {
    if (!orphanUndoId) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await window.uninstaller.undoOrphanCleanup(orphanUndoId)
      announceQuarantineChanged()
      setOrphanUndoId(null)
      setMessage('Yetim kalıntı temizliği geri alındı.')
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      {!compact && <header className="mb-8">
        <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">
          Modül 03
        </p>
        <h1 className="text-4xl font-semibold tracking-tight">App &amp; Game Uninstaller</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
          Windows kaldırma kayıtlarını inceleyin. Kaldırıcı, kayıt defterindeki komut olduğu gibi
          onayınıza sunularak shell kullanmadan başlatılır. Kalan dosyaları silmek için ayrıca
          tarama, öğe seçimi ve onay gerekir.
        </p>
      </header>}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <input
          className="min-h-10 min-w-64 flex-1 rounded-lg border border-white/10 bg-panel px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-accent/60"
          type="search"
          placeholder="Uygulama, yayıncı veya sürüm ara"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label="Yüklü uygulamalarda ara"
        />
        <button className="button-secondary" disabled={busy} onClick={() => void loadApplications()}>
          Listeyi Yenile
        </button>
        {!compact && (
          <button className="button-secondary" disabled={busy} onClick={() => void handleScanOrphans()}>
            Kalan Dosyaları Bul
          </button>
        )}
      </div>

      <div className="mb-5 flex flex-wrap gap-3" aria-label="Yüklü yazılım kategorileri">
        {(
          [
            ['all', 'Tümü'],
            ['game', 'Oyunlar'],
            ['desktop-application', 'Masaüstü uygulamaları'],
            ['microsoft', 'Microsoft bileşenleri'],
            ['mod', 'Modlar / araçlar']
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
              {label} · {count.toLocaleString('tr-TR')}
            </button>
          )
        })}
      </div>

      <div className="w-full">
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-panel">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 text-xs text-muted">
            <span>
              {installedApplications.length.toLocaleString('tr-TR')} yüklü öğe ·{' '}
              {installedApplications.filter((application) => application.source !== 'registry').length}{' '}
              mağaza oyunu ·{' '}
              {orphanedApplications.length} kayıt/klasör kalıntısı
            </span>
            <span>
              {filteredApplications.length.toLocaleString('tr-TR')} gösteriliyor
              {skippedCount > 0 ? ` · ${skippedCount} kayıt okunamadı` : ''}
            </span>
          </div>
          {filteredApplications.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted">
              {busy ? 'Yüklü uygulamalar okunuyor…' : 'Eşleşen uygulama bulunamadı.'}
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
                      sizeUnit={sizeUnit}
                    />
                  ) : (
                    <p className="py-8 text-center text-xs text-muted">Bu bölüm boş.</p>
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {orphanScan && (
        <section className="mt-5 rounded-2xl border border-yellow-400/20 bg-panel p-5">
          <h2 className="text-lg font-semibold">Geriye Kalan Dosyalar</h2>
          <p className="mt-2 text-sm text-muted">{orphanScan.warning}</p>
          {orphanScan.skippedCount > 0 && (
            <p className="mt-1 text-xs text-muted">
              {orphanScan.skippedCount} öğe erişilemedi veya tarama dışında kaldı.
            </p>
          )}
          {orphanScan.candidates.length === 0 ? (
            <p className="mt-4 text-sm text-muted">Güvenli seviyede aday bulunmadı.</p>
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
                      {candidate.type} · {candidate.confidence === 'high'
                        ? 'Yüksek güven'
                        : candidate.confidence === 'medium'
                          ? 'Orta güven'
                          : 'Düşük güven'}
                    </span>
                    <span className="mt-1 block break-all text-sm">{candidate.path}</span>
                    <span className="mt-1 block text-xs text-muted">Origin: {candidate.origin}</span>
                    <span className="mt-1 block text-xs text-muted">{candidate.reason}</span>
                    {candidate.sizeBytes !== null && (
                      <span className="mt-1 block text-xs text-muted">
                        Boyut: {formatBytes(candidate.sizeBytes, sizeUnit)}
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
              Seçili Dosyaları İncele ve Temizle ({selectedOrphanCandidates.length})
            </button>
          )}
        </section>
      )}

      <div className="leftover-columns mt-5">
        <section className="leftover-panel">
          <div className="border-b border-white/10 p-4">
            <h2 className="text-sm font-semibold">Eksik Kurulum / Kayıt Kalıntıları</h2>
            <p className="mt-1 text-xs leading-5 text-muted">
              Kayıt defteri veya mağaza girdisi bulunan, ancak kurulum yolu eksik öğeler. Kurulu uygulama sayısına dahil edilmez.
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
                sizeUnit={sizeUnit}
              />
            ) : (
              <p className="py-8 text-center text-xs text-muted">
                Eksik kurulum veya kayıt kalıntısı bulunmuyor.
              </p>
            )}
          </div>
        </section>

        <section className="leftover-panel leftover-panel-results p-4">
          <div className="mb-4 border-b border-white/10 pb-4">
            <h2 className="text-sm font-semibold">
              Kullanılmayan Dosyalar{deepClean ? ` · ${deepClean.appName}` : ''}
            </h2>
            <p className="mt-1 text-xs leading-5 text-muted">
              İlişkili adayları inceleyin; seçilenler ayardaki karantina tercihiyle temizlenir.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-muted">
                Kalıntı tarama derinliği
                <select
                  className="min-h-9 rounded-lg border border-white/10 bg-canvas px-2 text-ink"
                  value={scanDepth}
                  disabled={busy}
                  onChange={(event) => setScanDepth(event.target.value as LeftoverScanDepth)}
                >
                  <option value="safe">Güvenli</option>
                  <option value="medium">Orta</option>
                  <option value="advanced">Gelişmiş</option>
                </select>
              </label>
              <button
                className="button-secondary"
                disabled={busy || selectedCleanupApp?.installationState !== 'orphaned'}
                onClick={() => void handleScanLeftovers(selectedCleanupApp)}
              >
                Artakalanları Tara
              </button>
            </div>
            {selectedCleanupApp && !deepClean && (
              <p className="mt-3 break-all text-xs text-muted">
                Seçili öğe: <span className="text-ink">{selectedCleanupApp.name}</span> ·{' '}
                {selectedCleanupApp.installLocation || selectedCleanupApp.publisher || 'Kayıt girdisi'}
              </p>
            )}
          </div>
          {!deepClean ? (
            <p className="py-8 text-center text-sm text-muted">
              Soldan bir eksik kurulum seçip tarama başlatın. Yüksek güvenli eşleşmeler varsayılan seçilir.
            </p>
          ) : (
            <>
              <p className="mb-3 text-xs leading-5 text-muted">{deepClean.warning}</p>
              <p className="mb-3 text-xs text-muted">
                Güvenli: doğrudan eşleşmeler · Orta: ek kullanıcı verileri · Gelişmiş: derin klasör ve kısayol taraması
              </p>
              {deepClean.skippedCount > 0 && (
                <p className="mb-3 text-xs text-muted">
                  Erişilemeyen veya değişmiş {deepClean.skippedCount} öğe atlandı.
                </p>
              )}
              {deepClean.candidates.length === 0 ? (
                <p className="py-5 text-sm text-muted">Seçilebilir artık klasör veya kayıt girdisi yok.</p>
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
                      Tümünü Seç
                    </button>
                    <button
                      className="button-secondary"
                      disabled={busy || selectedCandidates.length === 0}
                      onClick={() => setSelectedCandidates([])}
                    >
                      Seçimi Kaldır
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
                              ? 'Klasör'
                              : candidate.type === 'file'
                                ? 'Dosya / kısayol'
                                : 'Kayıt defteri girdisi'} · {candidate.confidence === 'high'
                              ? 'Yüksek güven'
                              : candidate.confidence === 'medium'
                                ? 'Orta güven'
                                : 'Düşük güven'}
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
                    {preferQuarantine ? 'Seçilenleri Temizle (Karantinaya Al)' : 'Seçilenleri Kalıcı Sil'} ({selectedCandidates.length})
                  </button>
                  {selectedCandidates.length > 0 && (
                    <p className="mt-3 text-xs leading-5 text-yellow-200">
                      {preferQuarantine
                        ? `${selectedCandidates.length} öğe karantinaya alınacak ve geri alınabilir.`
                        : `${selectedCandidates.length} öğe kalıcı silinecek; bu işlem geri alınamaz.`}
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
          aria-label={`${selectedApp.name} ayrıntıları`}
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
                aria-label="Ayrıntıları kapat"
                onClick={() => setSelectedApp(null)}
              >
                ×
              </button>
            </div>
            <dl className="mt-5 grid gap-4 sm:grid-cols-2">
              <Detail label="Yayıncı" value={selectedApp.publisher || 'Bilinmiyor'} />
              <Detail label="Sürüm" value={selectedApp.version || 'Bilinmiyor'} />
              <Detail label="Kaynak" value={getSourceLabel(selectedApp.source)} />
              <Detail
                label="Durum"
                value={
                  selectedApp.installationState === 'orphaned'
                    ? selectedApp.source === 'registry'
                      ? 'Kurulum bulunamadı · kayıt kalıntısı'
                      : 'Kullanılmayan oyun klasörü'
                    : 'Yüklü'
                }
              />
              <Detail label="Boyut" value={formatApplicationSize(selectedApp, sizeUnit)} />
              <Detail label="Yükleme yolu" value={selectedApp.installLocation || 'Bilinmiyor'} />
              <Detail
                label="Kaldırma komutu"
                value={selectedApp.uninstallCommand || 'Kullanılamıyor'}
              />
            </dl>
            <div className="mt-6 flex flex-wrap gap-3 border-t border-white/10 pt-5">
              {selectedApp.source === 'registry' && (
                <button
                  className="button-primary"
                  disabled={
                    busy ||
                    selectedApp.installationState !== 'installed' ||
                    !selectedApp.uninstallCommand
                  }
                  onClick={() => void handleUninstall()}
                >
                  Kaldırıcıyı Başlat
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
                Yükleme klasörünü aç
              </button>
              <label className="flex items-center gap-2 text-xs text-muted">
                Kalıntı tarama derinliği
                <select
                  className="min-h-9 rounded-lg border border-white/10 bg-canvas px-2 text-ink"
                  value={scanDepth}
                  disabled={busy}
                  onChange={(event) => setScanDepth(event.target.value as LeftoverScanDepth)}
                >
                  <option value="safe">Güvenli</option>
                  <option value="medium">Orta</option>
                  <option value="advanced">Gelişmiş</option>
                </select>
              </label>
              <button
                className="button-secondary"
                disabled={busy || selectedApp.installationState !== 'orphaned'}
                onClick={() => void handleScanLeftovers()}
              >
                {selectedApp.installationState === 'orphaned'
                  ? 'Artakalanları Tara'
                  : 'Önce bu oyun veya uygulamayı kaldırın'}
              </button>
            </div>
          </article>
        </div>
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
          <span>{error || message}</span>
          {!error && cleanupUndoId && (
            <button
              className="button-secondary shrink-0"
              disabled={busy}
              onClick={() => void handleUndoCleanup()}
            >
              Temizliği Geri Al
            </button>
          )}
          {!error && orphanUndoId && (
            <button
              className="button-secondary shrink-0"
              disabled={busy}
              onClick={() => void handleUndoOrphanCleanup()}
            >
              Kalan Dosyaları Geri Getir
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
      return 'Oyun'
    case 'microsoft':
      return 'Microsoft'
    case 'mod':
      return 'Mod / Araç'
    case 'desktop-application':
      return 'Masaüstü uygulaması'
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
  sizeUnit
}: {
  application: InstalledApplication
  dataUrl: string | null | undefined
  top: number
  position: number
  setSize: number
  selected: boolean
  onSelect: (application: InstalledApplication) => void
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
  sizeUnit
}: {
  applications: InstalledApplication[]
  iconMap: Record<string, string | null>
  selectedAppId: string | null
  onSelect: (application: InstalledApplication) => void
  onVisibleApplications: (applications: InstalledApplication[]) => void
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
      aria-label="Uygulamalar"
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
      return 'Steam kitaplığı'
    case 'epic':
      return 'Epic Games'
    case 'gog':
      return 'GOG Galaxy'
    case 'xbox':
      return 'Xbox / Microsoft'
    case 'ea':
      return 'EA'
    case 'ubisoft':
      return 'Ubisoft'
    case 'battle-net':
      return 'Battle.net'
    case 'riot':
      return 'Riot Games'
    case 'registry':
      return 'Windows uygulama kaydı'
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
        ? 'OY'
        : category === 'microsoft'
          ? 'MS'
          : category === 'mod'
            ? 'MOD'
            : name.trim().slice(0, 2).toLocaleUpperCase('tr-TR') || 'UY'
  return (
    <span
      className={`${sizeClass} relative shrink-0 overflow-hidden rounded-xl border border-white/10 bg-canvas shadow-sm`}
      aria-label={`${name} uygulama ikonu`}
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
