import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  CacheTargetGroup,
  SafeCacheCleanResult,
  SafeCacheEntry
} from '../../shared/cache-cleaner'
import type { AppSettings } from '../../shared/app-settings'
import { ReportableError } from './FeedbackWidget'
import LoadingStatus from './LoadingStatus'
import { getIntlLocale, t } from './i18n'

function formatBytes(bytes: number, unit: AppSettings['displaySizeUnit']): string {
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

function getGroupTitle(group: CacheTargetGroup): string {
  switch (group) {
    case 'gpu-shaders':
      return t('GPU ve gölgelendirici önbellekleri')
    case 'game-launchers':
      return t('Oyun başlatıcı önbellekleri')
    case 'apps-windows':
      return t('Uygulama ve Windows önbellekleri')
  }
}

const GROUP_ORDER: CacheTargetGroup[] = ['gpu-shaders', 'game-launchers', 'apps-windows']

export default function SafeCacheCleanerModal({
  sizeUnit,
  onClose,
  onCleaned
}: {
  sizeUnit: AppSettings['displaySizeUnit']
  onClose: () => void
  onCleaned: (result: SafeCacheCleanResult) => void
}) {
  const [entries, setEntries] = useState<SafeCacheEntry[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [cleaning, setCleaning] = useState(false)
  const [error, setError] = useState('')

  const loadCaches = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const scan = window.quickCleaner?.scanSafeCaches
      if (!scan) throw new Error(t('Güvenli önbellek tarayıcısı kullanılamıyor.'))
      const found = await scan()
      setEntries(found)
      setSelectedIds(new Set(found.map((entry) => entry.id)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('Beklenmeyen bir hata oluştu.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadCaches()
  }, [loadCaches])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const grouped = useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        items: entries.filter((entry) => entry.group === group)
      })).filter((section) => section.items.length > 0),
    [entries]
  )

  const selectedBytes = useMemo(
    () =>
      entries
        .filter((entry) => selectedIds.has(entry.id))
        .reduce((sum, entry) => sum + entry.sizeBytes, 0),
    [entries, selectedIds]
  )

  function toggleEntry(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleClean() {
    if (selectedIds.size === 0 || cleaning) return
    setCleaning(true)
    setError('')
    try {
      const clean = window.quickCleaner?.cleanSafeCaches
      if (!clean) throw new Error(t('Güvenli önbellek tarayıcısı kullanılamıyor.'))
      const result = await clean([...selectedIds])
      if (result.status === 'cancelled') return
      onCleaned(result)
      await loadCaches()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('Beklenmeyen bir hata oluştu.'))
    } finally {
      setCleaning(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('Güvenli Önbellekler')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="category-details-modal flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{t('Güvenli Önbellekler')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('Oyunlar, GPU sürücüleri ve uygulamalar tarafından gerektiğinde yeniden oluşturulan önbellekler. Öğeler önce karantinaya alınır.')}
            </p>
          </div>
          <button className="button-secondary shrink-0 px-3" aria-label={t('Kapat')} onClick={onClose}>
            ×
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-3">
          <button
            className="button-secondary px-3 text-xs"
            type="button"
            disabled={loading || cleaning || entries.length === 0}
            onClick={() => setSelectedIds(new Set(entries.map((entry) => entry.id)))}
          >
            {t('Tümünü seç')}
          </button>
          <button
            className="button-secondary px-3 text-xs"
            type="button"
            disabled={loading || cleaning || selectedIds.size === 0}
            onClick={() => setSelectedIds(new Set())}
          >
            {t('Seçimi temizle')}
          </button>
          <button
            className="button-danger ml-auto px-3 text-xs"
            type="button"
            disabled={loading || cleaning || selectedIds.size === 0}
            onClick={() => void handleClean()}
          >
            {cleaning
              ? t('İşleniyor…')
              : t('Seçilenleri karantinaya al ({count} · {size})', {
                  count: selectedIds.size.toLocaleString(getIntlLocale()),
                  size: formatBytes(selectedBytes, sizeUnit)
                })}
          </button>
        </div>

        {error && (
          <p className="mx-5 mt-4 rounded-lg border border-red-400/20 bg-red-400/5 px-3 py-2 text-sm text-red-300" role="alert">
            <ReportableError message={error} />
          </p>
        )}

        <div className="category-details-list max-h-[60vh] flex-1 overflow-y-auto p-5">
          {loading ? (
            <LoadingStatus label={t('Güvenli önbellekler taranıyor…')} />
          ) : grouped.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">
              {t('Temizlenecek güvenli önbellek bulunamadı.')}
            </p>
          ) : (
            <div className="space-y-5">
              {grouped.map(({ group, items }) => (
                <section key={group}>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                    {getGroupTitle(group)}
                  </h3>
                  <div className="space-y-2">
                    {items.map((entry) => {
                      const checked = selectedIds.has(entry.id)
                      return (
                        <label
                          key={entry.id}
                          className="category-detail-row flex cursor-pointer items-center gap-3 rounded-xl border border-white/10 bg-canvas/40 px-4 py-3"
                        >
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-lime-400"
                            checked={checked}
                            onChange={() => toggleEntry(entry.id)}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{entry.name}</p>
                            <p className="mt-0.5 truncate text-[10px] text-muted" title={entry.path}>
                              {entry.path}
                            </p>
                          </div>
                          <span className="shrink-0 text-right text-xs tabular-nums">
                            <span className="block font-semibold text-accent">
                              {formatBytes(entry.sizeBytes, sizeUnit)}
                            </span>
                            <span className="text-[10px] text-muted">
                              {t('{count} dosya', { count: entry.fileCount.toLocaleString(getIntlLocale()) })}
                            </span>
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
