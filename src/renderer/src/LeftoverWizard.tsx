import type {
  DeepCleanCandidate,
  DeepCleanScanResult,
  LeftoverScanDepth,
  LeftoverScanProgress
} from '../../shared/uninstaller'
import { getIntlLocale, t } from './i18n'

export type LeftoverWizardStep = 'scanning' | 'results' | 'cleaning' | 'cleaned' | 'error'

export interface LeftoverCleanupSummary {
  appName: string
  removedCount: number
  skippedCount: number
  cleanedBytes: number
  knownBytes: boolean
  undoId: string | null
  failures: Array<{ path: string; message: string }>
}

interface LeftoverWizardProps {
  step: LeftoverWizardStep
  appName: string
  progress: LeftoverScanProgress | null
  scan: DeepCleanScanResult | null
  selectedCandidates: string[]
  scanDepth: LeftoverScanDepth
  preferQuarantine: boolean
  busy: boolean
  error: string
  cleanupSummary: LeftoverCleanupSummary | null
  sizeUnit: 'auto' | 'gb' | 'mb'
  onDepthChange: (depth: LeftoverScanDepth) => void
  onRescan: () => void
  onCancelScan: () => void
  onToggleCandidate: (candidateId: string) => void
  onSelectAll: () => void
  onClearSelection: () => void
  onClean: () => void
  onUndoCleanup: () => void
  onClose: () => void
}

function formatSize(bytes: number, unit: 'auto' | 'gb' | 'mb'): string {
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

function getScanStageLabel(progress: LeftoverScanProgress | null): string {
  const count = (progress?.scannedEntries ?? 0).toLocaleString(getIntlLocale())
  if (!progress || progress.stage === 'verifying') return t('Kalıntılar doğrulanıyor…')
  if (progress.stage === 'sizing') return t('Kalıntı boyutu hesaplanıyor… ({count})', { count })
  if (progress.stage === 'done') return t('Kalıntı taraması tamamlandı')
  return t('Kalıntılar taranıyor… ({count})', { count })
}

function getCandidateTypeLabel(candidate: DeepCleanCandidate): string {
  if (candidate.type === 'directory') return t('Klasör')
  if (candidate.type === 'file') return t('Dosya / kısayol')
  return t('Kayıt defteri girdisi')
}

function getConfidenceLabel(candidate: DeepCleanCandidate): string {
  if (candidate.confidence === 'high') return t('Yüksek güven')
  if (candidate.confidence === 'medium') return t('Orta güven')
  return t('Düşük güven')
}

export default function LeftoverWizard({
  step,
  appName,
  progress,
  scan,
  selectedCandidates,
  scanDepth,
  preferQuarantine,
  busy,
  error,
  cleanupSummary,
  sizeUnit,
  onDepthChange,
  onRescan,
  onCancelScan,
  onToggleCandidate,
  onSelectAll,
  onClearSelection,
  onClean,
  onUndoCleanup,
  onClose
}: LeftoverWizardProps) {
  const candidates = scan?.candidates ?? []
  const selectableCount = candidates.filter((candidate) => candidate.confidence !== 'low').length
  const knownSizeCandidates = candidates.filter((candidate) => candidate.sizeBytes !== null)
  const totalKnownBytes = knownSizeCandidates.reduce(
    (total, candidate) => total + (candidate.sizeBytes ?? 0),
    0
  )
  const knownBytesSelected =
    selectedCandidates.length > 0 &&
    selectedCandidates.every((id) => {
      const candidate = candidates.find((item) => item.id === id)
      return candidate?.sizeBytes !== null && candidate?.sizeBytes !== undefined
    })
  const selectedKnownBytes = candidates
    .filter((candidate) => selectedCandidates.includes(candidate.id))
    .reduce((total, candidate) => total + (candidate.sizeBytes ?? 0), 0)
  const closeAllowed = step !== 'scanning' && step !== 'cleaning'
  const steps = [t('Kaldırıldı'), t('Artakalanları Tara'), t('Temizle')]
  const activeStepIndex = step === 'cleaning' || step === 'cleaned' ? 2 : 1

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('Artakalan temizliği')}
      onMouseDown={(event) => {
        if (closeAllowed && event.target === event.currentTarget) onClose()
      }}
    >
      <article className="application-detail-modal leftover-wizard max-h-[90vh] w-full max-w-3xl overflow-auto rounded-2xl border border-white/10 bg-panel p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
              {t('Artakalan temizliği')}
            </p>
            <h2 className="mt-1 break-words text-2xl font-semibold">{appName}</h2>
          </div>
          {closeAllowed && (
            <button
              className="drawer-close shrink-0"
              aria-label={t('Kapat')}
              onClick={onClose}
            >
              ×
            </button>
          )}
        </div>

        <ol
          className="leftover-wizard-steps mt-4 flex flex-wrap items-center gap-x-2 gap-y-2 text-[11px] text-muted"
          aria-label={t('Temizlik adımları')}
        >
          {steps.map((label, index) => {
            const done = index < activeStepIndex || step === 'cleaned'
            const current = index === activeStepIndex && step !== 'cleaned'
            return (
              <li key={label} className="flex items-center gap-2">
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-bold ${
                    done
                      ? 'border-accent/40 bg-accent/15 text-accent'
                      : current
                        ? 'border-accent/60 bg-accent/10 text-accent'
                        : 'border-white/10 text-muted'
                  }`}
                >
                  {done ? '✓' : index + 1}
                </span>
                <span className={current || done ? 'text-ink' : undefined}>{label}</span>
                {index < steps.length - 1 && <span className="h-px w-5 bg-white/10" />}
              </li>
            )
          })}
        </ol>

        {step === 'scanning' && (
          <div className="py-7">
            <div className="flex items-center gap-4">
              <span className="loading-spinner shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="text-lg font-semibold">
                  {t('{name} için artakalanlar taranıyor…', { name: appName })}
                </h3>
                <p className="mt-1 text-sm text-muted">{getScanStageLabel(progress)}</p>
              </div>
            </div>
            <div
              className="scan-progress-track is-indeterminate mt-6"
              role="progressbar"
              aria-label={t('Kalıntı tarama ilerlemesi')}
            >
              <div className="scan-progress-fill" />
            </div>
            <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
              <span>
                {t('Taranan öğe: {count}', {
                  count: (progress?.scannedEntries ?? 0).toLocaleString(getIntlLocale())
                })}
              </span>
              {progress?.currentPath && (
                <span className="min-w-0 truncate" title={progress.currentPath}>
                  {progress.currentPath}
                </span>
              )}
            </div>
            <p className="mt-5 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-xs leading-5 text-muted">
              {t('Tarama sırasında hiçbir dosya silinmez. Sonuçları siz inceleyip onaylarsınız.')}
            </p>
            <div className="mt-5 flex justify-end">
              <button className="button-secondary" onClick={onCancelScan}>
                {t('Taramayı İptal Et')}
              </button>
            </div>
          </div>
        )}

        {step === 'error' && (
          <div className="py-7">
            <h3 className="text-lg font-semibold">{t('Tarama tamamlanamadı')}</h3>
            <p
              className="mt-3 whitespace-pre-wrap rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300"
              role="alert"
            >
              {error || t('Beklenmeyen bir hata oluştu.')}
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <button className="button-secondary" onClick={onClose}>
                {t('Kapat')}
              </button>
              <button className="button-primary" disabled={busy} onClick={onRescan}>
                {t('Yeniden Dene')}
              </button>
            </div>
          </div>
        )}

        {step === 'results' && scan && candidates.length === 0 && (
          <div className="py-8 text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border border-accent/30 bg-accent/10 text-2xl text-accent">
              ✓
            </div>
            <h3 className="mt-4 text-xl font-semibold">{t('Temiz görünüyor')}</h3>
            <p className="mt-2 text-sm text-muted">
              {t('Bu uygulamadan geriye dosya veya kayıt kalmadı.')}
            </p>
            {scan.skippedCount > 0 && (
              <p className="mt-2 text-xs text-muted">
                {t('Erişilemeyen veya değişmiş {count} öğe atlandı.', {
                  count: scan.skippedCount
                })}
              </p>
            )}
            <button className="button-primary mt-6" onClick={onClose}>
              {t('Kapat')}
            </button>
          </div>
        )}

        {step === 'results' && scan && candidates.length > 0 && (
          <div className="pt-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-lg font-semibold">{t('Artakalanlar bulundu')}</h3>
                <p className="mt-1 text-sm text-muted">
                  {t('Kaldırılan uygulamadan geriye kalan dosyalar. Silmek istediklerinizi seçin.')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-xs text-muted">
                  {t('Kalıntı tarama derinliği')}
                  <select
                    className="min-h-9 rounded-lg border border-white/10 bg-canvas px-2 text-ink"
                    value={scanDepth}
                    disabled={busy}
                    onChange={(event) =>
                      onDepthChange(event.target.value as LeftoverScanDepth)
                    }
                  >
                    <option value="safe">{t('Güvenli')}</option>
                    <option value="medium">{t('Orta')}</option>
                    <option value="advanced">{t('Gelişmiş')}</option>
                  </select>
                </label>
                <button className="button-secondary" disabled={busy} onClick={onRescan}>
                  {t('Yeniden Tara')}
                </button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-3">
                <p className="text-[11px] uppercase tracking-wide text-muted">
                  {t('Bulunan artakalan')}
                </p>
                <p className="mt-1 text-xl font-semibold">{candidates.length}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-3">
                <p className="text-[11px] uppercase tracking-wide text-muted">
                  {t('Tahmini alan')}
                </p>
                <p className="mt-1 text-xl font-semibold">
                  {knownSizeCandidates.length > 0
                    ? formatSize(totalKnownBytes, sizeUnit)
                    : t('Boyut bilinmiyor')}
                </p>
              </div>
              <div className="rounded-xl border border-accent/20 bg-accent/[0.04] px-3 py-3">
                <p className="text-[11px] uppercase tracking-wide text-muted">{t('Seçili')}</p>
                <p className="mt-1 text-xl font-semibold text-accent">
                  {selectedCandidates.length}
                </p>
              </div>
            </div>

            {error && (
              <p
                className="mt-4 whitespace-pre-wrap rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300"
                role="alert"
              >
                {error}
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                className="button-secondary"
                disabled={busy || selectableCount === 0}
                onClick={onSelectAll}
              >
                {t('Tümünü Seç')}
              </button>
              <button
                className="button-secondary"
                disabled={busy || selectedCandidates.length === 0}
                onClick={onClearSelection}
              >
                {t('Seçimi Kaldır')}
              </button>
              <span className="ml-auto text-xs text-muted">
                {t('Yüksek güvenli öğeler baştan seçilidir.')}
              </span>
            </div>

            <div className="mt-3 max-h-[42vh] overflow-auto rounded-xl border border-white/10">
              {candidates.map((candidate) => (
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
                    disabled={candidate.confidence === 'low' || busy}
                    checked={selectedCandidates.includes(candidate.id)}
                    onChange={() => onToggleCandidate(candidate.id)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-xs uppercase text-muted">
                        {getCandidateTypeLabel(candidate)} · {getConfidenceLabel(candidate)}
                      </span>
                      {candidate.confidence === 'high' && (
                        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
                          {t('Güvenli seçim')}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block break-all text-sm">{candidate.path}</span>
                    <span className="mt-1 block text-xs text-muted">{candidate.reason}</span>
                  </span>
                  {candidate.sizeBytes !== null && (
                    <span className="shrink-0 text-xs text-muted">
                      {formatSize(candidate.sizeBytes, sizeUnit)}
                    </span>
                  )}
                </label>
              ))}
            </div>

            {scan.skippedCount > 0 && (
              <p className="mt-2 text-xs text-muted">
                {t('Erişilemeyen veya değişmiş {count} öğe atlandı.', {
                  count: scan.skippedCount
                })}
              </p>
            )}

            <p
              className={`mt-4 rounded-xl border px-4 py-3 text-xs leading-5 ${
                preferQuarantine
                  ? 'border-accent/20 bg-accent/5 text-accent'
                  : 'border-yellow-400/20 bg-yellow-400/5 text-yellow-200'
              }`}
            >
              {preferQuarantine
                ? selectedCandidates.length > 0
                  ? t(
                      'Seçilenler önce karantinaya alınır. Bir sorun olursa Temizliği Geri Al ile geri yükleyebilirsiniz.'
                    )
                  : t('Temizlemek için listeden öğe seçin. Hiçbir şey otomatik silinmez.')
                : t('{count} öğe kalıcı olarak silinecek. Bu işlem geri alınamaz.', {
                    count: selectedCandidates.length
                  })}
              {preferQuarantine && knownBytesSelected && selectedKnownBytes > 0 && (
                <span className="ml-1 font-medium">
                  ({formatSize(selectedKnownBytes, sizeUnit)})
                </span>
              )}
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
              <button className="button-secondary" disabled={busy} onClick={onClose}>
                {t('Şimdi Değil')}
              </button>
              <button
                className="button-primary"
                disabled={busy || selectedCandidates.length === 0}
                onClick={onClean}
              >
                {preferQuarantine
                  ? t('Seçilenleri Temizle (Karantinaya Al)')
                  : t('Seçilenleri Kalıcı Olarak Sil')}{' '}
                ({selectedCandidates.length})
              </button>
            </div>
          </div>
        )}

        {step === 'cleaning' && (
          <div className="py-10 text-center">
            <span className="loading-spinner mx-auto" aria-hidden="true" />
            <h3 className="mt-4 text-lg font-semibold">{t('Kalıntılar temizleniyor…')}</h3>
            <p className="mt-2 text-sm text-muted">
              {t('{count} öğe işleniyor…', { count: selectedCandidates.length })}
            </p>
            <div className="scan-progress-track is-indeterminate mx-auto mt-5 max-w-sm">
              <div className="scan-progress-fill" />
            </div>
          </div>
        )}

        {step === 'cleaned' && cleanupSummary && (
          <div className="py-6">
            <div className="text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border border-accent/30 bg-accent/10 text-2xl text-accent">
                ✓
              </div>
              <h3 className="mt-4 text-xl font-semibold">{t('Artakalanlar temizlendi')}</h3>
              <p className="mt-2 text-sm text-muted">
                {cleanupSummary.undoId
                  ? t('{count} öğe karantinaya alındı. İsterseniz geri alabilirsiniz.', {
                      count: cleanupSummary.removedCount
                    })
                  : t('{count} öğe silindi.', { count: cleanupSummary.removedCount })}
              </p>
              {cleanupSummary.knownBytes && cleanupSummary.cleanedBytes > 0 && (
                <p className="mt-1 text-sm font-medium text-accent">
                  {t('{size} disk alanı boşaltıldı', {
                    size: formatSize(cleanupSummary.cleanedBytes, sizeUnit)
                  })}
                </p>
              )}
              {cleanupSummary.skippedCount > 0 && (
                <p className="mt-2 text-xs text-muted">
                  {t('{count} öğe atlandı.', { count: cleanupSummary.skippedCount })}
                </p>
              )}
            </div>
            {cleanupSummary.failures.length > 0 && (
              <div className="mt-4 max-h-32 overflow-auto rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-xs text-red-300">
                <p className="font-semibold">{t('Tamamlanamayanlar:')}</p>
                <ul className="mt-1 space-y-1">
                  {cleanupSummary.failures.map((failure) => (
                    <li key={failure.path} className="break-all">
                      {failure.path}: {failure.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {error && (
              <p
                className="mt-4 whitespace-pre-wrap rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-xs text-red-300"
                role="alert"
              >
                {error}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              {cleanupSummary.undoId && (
                <button className="button-secondary" disabled={busy} onClick={onUndoCleanup}>
                  {t('Temizliği Geri Al')}
                </button>
              )}
              <button className="button-primary" disabled={busy} onClick={onClose}>
                {t('Tamam')}
              </button>
            </div>
          </div>
        )}
      </article>
    </div>
  )
}
