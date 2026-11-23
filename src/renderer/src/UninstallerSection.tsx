import { useEffect, useMemo, useState } from 'react'
import type {
  DeepCleanScanResult,
  InstalledApplication,
  OrphanScanResult
} from '../../shared/uninstaller'

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return 'Bilinmiyor'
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

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu.'
}

export default function UninstallerSection({ compact = false }: { compact?: boolean }) {
  const [applications, setApplications] = useState<InstalledApplication[]>([])
  const [selectedApp, setSelectedApp] = useState<InstalledApplication | null>(null)
  const [deepClean, setDeepClean] = useState<DeepCleanScanResult | null>(null)
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([])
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

  async function loadApplicationIcons(applications: InstalledApplication[]) {
    const limited = applications.slice(0, 24)
    for (let index = 0; index < limited.length; index += 4) {
      const batch = limited.slice(index, index + 4)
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
  }

  async function loadApplications() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.uninstaller.listInstalledApplications()
      setApplications(result.applications)
      void loadApplicationIcons(result.applications)
      setSkippedCount(result.skippedCount)
      setSelectedApp((current) =>
        current ? result.applications.find((application) => application.id === current.id) ?? current : null
      )
      setDeepClean(null)
      setSelectedCandidates([])
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void loadApplications()
  }, [])

  const filteredApplications = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('tr-TR')
    return applications.filter((application) => {
      const matchesCategory =
        categoryFilter === 'all' || application.category === categoryFilter
      const matchesSearch =
        !query ||
        `${application.name} ${application.publisher} ${application.version}`
          .toLocaleLowerCase('tr-TR')
          .includes(query)
      return matchesCategory && matchesSearch
    })
  }, [applications, categoryFilter, search])

  function chooseApplication(application: InstalledApplication) {
    setSelectedApp(application)
    setDeepClean(null)
    setSelectedCandidates([])
    setError('')
    setMessage('')
  }

  async function handleUninstall() {
    if (!selectedApp) return
    setBusy(true)
    setError('')
    setMessage('')
    setDeepClean(null)
    try {
      const result = await window.uninstaller.launchUninstaller(selectedApp.id)
      setMessage(
        result === 'launched'
          ? 'Kaldırıcı başlatıldı. Kaldırma penceresindeki işlemin tamamlanmasını bekleyin; ardından kalıntı taraması yapın.'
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

  async function handleScanLeftovers() {
    if (!selectedApp) return
    setBusy(true)
    setError('')
    setMessage('')
    setDeepClean(null)
    setSelectedCandidates([])
    try {
      const result = await window.uninstaller.scanLeftovers(selectedApp.id)
      setDeepClean(result)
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
      setCleanupUndoId(result.undoId ?? null)
      const failureDetails = result.failures
        .map((failure) => `${failure.path}: ${failure.message}`)
        .join('\n')
      setMessage(
        `${result.removedCount} öğe kaldırıldı, ${result.skippedCount} öğe atlandı.${
          failureDetails ? `\nTamamlanamayanlar:\n${failureDetails}` : ''
        }`
      )
      setDeepClean(null)
      setSelectedCandidates([])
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
      setCleanupUndoId(null)
      setMessage(
        `${result.restoredCount ?? 0} klasör geri alındı.${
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

      <div className="mb-5 flex flex-wrap gap-2" aria-label="Yüklü yazılım kategorileri">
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
              ? applications.length
              : applications.filter((application) => application.category === category).length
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

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.8fr)]">
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-panel">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 text-xs text-muted">
            <span>
              {applications.length.toLocaleString('tr-TR')} öğe ·{' '}
              {applications.filter((application) => application.source !== 'registry' && application.installationState === 'installed').length}{' '}
              mağaza oyunu ·{' '}
              {applications.filter((application) => application.installationState === 'orphaned').length}{' '}
              kullanılmayan klasör
            </span>
            <span>
              {filteredApplications.length.toLocaleString('tr-TR')} gösteriliyor
              {skippedCount > 0 ? ` · ${skippedCount} kayıt okunamadı` : ''}
            </span>
          </div>
          <div className="max-h-[560px] overflow-auto">
            {filteredApplications.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted">
                {busy ? 'Yüklü uygulamalar okunuyor…' : 'Eşleşen uygulama bulunamadı.'}
              </p>
            ) : (
              filteredApplications.map((application) => (
                <button
                  key={application.id}
                  className={`application-row grid w-full grid-cols-[minmax(0,1fr)_90px] gap-3 border-b border-white/5 px-4 py-3 text-left last:border-0 ${
                    selectedApp?.id === application.id
                      ? 'bg-accent/10'
                      : 'hover:bg-white/[0.03]'
                  }`}
                  aria-pressed={selectedApp?.id === application.id}
                  onClick={() => chooseApplication(application)}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <ApplicationIcon
                      name={application.name}
                      category={application.category}
                      source={application.source}
                      dataUrl={iconMap[application.id]}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{application.name}</span>
                      <span className="mt-1 block truncate text-xs text-muted">
                        {application.publisher || 'Yayıncı bilinmiyor'}
                        {application.version ? ` · ${application.version}` : ''}
                        {application.source !== 'registry' ? ` · ${getSourceLabel(application.source)}` : ''}
                        {application.installationState === 'orphaned' ? ' · Mağaza kaydı yok' : ''}
                      </span>
                    </span>
                  </span>
                  <span className="self-center text-right text-xs text-muted">
                    {getCategoryLabel(application.category)}
                    <span className="mt-1 block">{formatBytes(application.sizeBytes)}</span>
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        <aside className="rounded-2xl border border-white/10 bg-panel p-5">
          {selectedApp ? (
            <>
              <div className="mb-5 border-b border-white/10 pb-4">
                <span className="text-xs uppercase tracking-wide text-accent">
                  {getCategoryLabel(selectedApp.category)}
                </span>
                <div className="mt-3 flex items-center gap-3">
                  <ApplicationIcon
                    name={selectedApp.name}
                    category={selectedApp.category}
                    source={selectedApp.source}
                    dataUrl={iconMap[selectedApp.id]}
                    large
                  />
                  <h2 className="break-words text-xl font-semibold">{selectedApp.name}</h2>
                </div>
              </div>
              <dl className="space-y-3 text-sm">
                <Detail label="Yayıncı" value={selectedApp.publisher || 'Bilinmiyor'} />
                <Detail label="Sürüm" value={selectedApp.version || 'Bilinmiyor'} />
                <Detail label="Kaynak" value={getSourceLabel(selectedApp.source)} />
                <Detail
                  label="Durum"
                  value={
                    selectedApp.installationState === 'orphaned'
                      ? 'Kullanılmayan oyun klasörü'
                      : 'Yüklü'
                  }
                />
                <Detail label="Boyut" value={formatBytes(selectedApp.sizeBytes)} />
                <Detail label="Yükleme yolu" value={selectedApp.installLocation || 'Bilinmiyor'} />
                <Detail
                  label="Kaldırma komutu"
                  value={selectedApp.uninstallCommand || 'Kullanılamıyor'}
                />
              </dl>
              <div className="mt-6 flex flex-wrap gap-2">
                {selectedApp.source === 'registry' && (
                  <button
                    className="button-primary"
                    disabled={busy || !selectedApp.uninstallCommand}
                    onClick={() => void handleUninstall()}
                  >
                    Kaldırıcıyı Başlat
                  </button>
                )}
                <button
                  className={selectedApp.source === 'registry' ? 'button-secondary' : 'button-primary'}
                  disabled={busy || !selectedApp.installLocation}
                  onClick={() => void handleOpenInstallLocation()}
                >
                  Yükleme klasörünü aç
                </button>
                <button
                  className="button-secondary"
                  disabled={
                    busy ||
                    (selectedApp.source !== 'registry' &&
                      selectedApp.installationState !== 'orphaned')
                  }
                  onClick={() => void handleScanLeftovers()}
                >
                  {selectedApp.source === 'registry'
                    ? 'Kullanılmayan Dosyaları Bul'
                    : selectedApp.installationState === 'orphaned'
                      ? 'Bu klasörün kalan dosyalarını bul'
                      : 'Önce bu oyun veya uygulamayı kaldırın'}
                </button>
              </div>
            </>
          ) : (
            <p className="py-8 text-center text-sm text-muted">Ayrıntıları görmek için bir öğe seçin.</p>
          )}
        </aside>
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
                    <span className="mt-1 block text-xs text-muted">
                      Origin: {candidate.origin}
                    </span>
                    <span className="mt-1 block text-xs text-muted">{candidate.reason}</span>
                    {candidate.sizeBytes !== null && (
                      <span className="mt-1 block text-xs text-muted">
                        Boyut: {formatBytes(candidate.sizeBytes)}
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

      {deepClean && (
        <section className="mt-5 rounded-2xl border border-white/10 bg-panel p-5">
          <div className="mb-4">
            <h2 className="text-lg font-semibold">Kullanılmayan Dosyalar · {deepClean.appName}</h2>
            <p className="mt-1 text-sm text-muted">{deepClean.warning}</p>
            {deepClean.skippedCount > 0 && (
              <p className="mt-1 text-xs text-muted">
                Erişilemeyen veya değişmiş {deepClean.skippedCount} öğe tarama dışında kaldı.
              </p>
            )}
          </div>
          {deepClean.candidates.length === 0 ? (
            <p className="text-sm text-muted">Seçilebilir artık klasör veya kayıt girdisi yok.</p>
          ) : (
            <>
              <div className="mb-4 max-h-72 overflow-auto rounded-lg border border-white/10">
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
                        {candidate.type === 'directory' ? 'Klasör' : 'Kayıt defteri girdisi'} ·{' '}
                        {candidate.confidence === 'high'
                          ? 'Yüksek güven'
                          : candidate.confidence === 'medium'
                            ? 'Orta güven'
                            : 'Düşük güven'}
                      </span>
                      <span className="mt-1 block break-all text-sm">{candidate.path}</span>
                      <span className="mt-1 block text-xs text-muted">{candidate.reason}</span>
                      {candidate.sizeBytes !== null && (
                        <span className="mt-1 block text-xs text-muted">
                          {formatBytes(candidate.sizeBytes)}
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
                Seçilen Dosyaları Temizle ({selectedCandidates.length})
              </button>
              {selectedCandidates.length > 0 && (
                <p className="mt-3 text-xs leading-5 text-yellow-200">
                  Güvenli önizleme: {selectedCandidates.length} öğe seçildi. Klasörler kalıcı
                  silinmeden otomatik karantinaya alınacak ve geri alınabilir. Yalnızca kayıt
                  defteri adayları kalıcı olarak kaldırılabilir.
                </p>
              )}
            </>
          )}
        </section>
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
    case 'registry':
      return 'Windows uygulama kaydı'
  }
}

function ApplicationIcon({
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
    'battle-net': 'BN'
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
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 break-all text-sm">{value}</dd>
    </div>
  )
}
