import { useCallback, useEffect, useState } from 'react'
import type { QuarantineRecordSummary } from '../../shared/app-settings'
import { ReportableError } from './FeedbackWidget'
import LoadingStatus from './LoadingStatus'
import { announceQuarantineChanged, formatQuarantineBytes } from './quarantine-events'
import { announceToast } from './toast-events'
import { createActivityId, endActivity, startActivity } from './activity-store'
import { getIntlLocale, t } from './i18n'
import { useDelayedLoading } from './use-delayed-loading'

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t('Beklenmeyen bir hata oluştu.')
}

export default function QuarantineSection({
  retentionDays,
  sizeUnit
}: {
  retentionDays: 0 | 30 | 90
  sizeUnit: 'auto' | 'gb' | 'mb'
}) {
  const [records, setRecords] = useState<QuarantineRecordSummary[]>([])
  const [totalBytes, setTotalBytes] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const showLoading = useDelayedLoading(busy)

  const loadRecords = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const result = await window.appSettings.quarantine.list()
      setRecords(result.records)
      setTotalBytes(result.totalBytes)
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void loadRecords()
  }, [loadRecords])

  async function restoreRecord(recordId: string) {
    const activityId = createActivityId('quarantine-restore')
    startActivity(activityId, t('Geri yükleniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.appSettings.quarantine.restore(recordId)
      announceQuarantineChanged()
      setMessage(
        t('{count} öğe geri yüklendi.', { count: result.restoredCount }) +
          (result.failures.length > 0
            ? ` ${t('{count} öğe geri yüklenemedi.', { count: result.failures.length })}`
            : '')
      )
      await loadRecords()
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function deleteRecord(recordId: string) {
    if (!window.confirm(t('Bu karantina kaydındaki öğeler kalıcı olarak silinsin mi?'))) return
    const activityId = createActivityId('quarantine-delete')
    startActivity(activityId, t('Karantina kayıtları siliniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const record = records.find((item) => item.id === recordId)
      await window.appSettings.quarantine.delete(recordId)
      announceQuarantineChanged()
      const message = record
        ? t('{count} öğe kalıcı olarak silindi ({size})', {
            count: record.itemCount,
            size: formatQuarantineBytes(record.sizeBytes, sizeUnit)
          })
        : t('Karantina kaydı kalıcı olarak silindi.')
      setMessage(message)
      announceToast(message)
      await loadRecords()
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function cleanExpired() {
    if (retentionDays === 0) return
    if (!window.confirm(t('{days} günden eski karantina kayıtları kalıcı olarak silinsin mi?', { days: retentionDays }))) {
      return
    }
    const activityId = createActivityId('quarantine-expired-cleanup')
    startActivity(activityId, t('Karantina kayıtları siliniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.appSettings.quarantine.cleanOlderThan(retentionDays)
      announceQuarantineChanged()
      const message = t('{count} eski kayıt temizlendi · {size}', {
        count: result.removedRecords,
        size: formatQuarantineBytes(result.removedBytes, sizeUnit)
      })
      setMessage(message)
      if (result.removedRecords > 0) announceToast(message)
      await loadRecords()
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  async function clearAll() {
    if (!window.confirm(t('Karantinadaki tüm kayıtlar kalıcı olarak silinsin mi? Bu işlem geri alınamaz.'))) {
      return
    }
    const activityId = createActivityId('quarantine-clear')
    startActivity(activityId, t('Karantina kayıtları siliniyor…'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.appSettings.quarantine.clear()
      announceQuarantineChanged()
      const message = t('{count} kayıt kalıcı olarak silindi · {size}', {
        count: result.removedRecords,
        size: formatQuarantineBytes(result.removedBytes, sizeUnit)
      })
      setMessage(message)
      if (result.removedRecords > 0) announceToast(message)
      await loadRecords()
    } catch (cause) {
      const message = getErrorMessage(cause)
      setError(message)
      announceToast(t('Hata: {error}', { error: message }), 'error')
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  return (
    <section className="settings-page">
      <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">{t('Geri alınabilir temizlik')}</p>
      <h1 className="text-4xl font-semibold tracking-tight">{t('Karantina / Geri Alma')}</h1>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
        {t('Karantinaya alınan dosyaları geri yükleyin veya artık ihtiyaç duyulmayan kayıtları kalıcı olarak temizleyin.')}
      </p>
      {showLoading && <LoadingStatus label={t('Yükleniyor…')} />}
      <div
        className={`quarantine-summary-card mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-panel p-4 ${
          records.length > 0 ? 'has-items' : ''
        }`}
      >
        <div>
          <p className="text-sm font-semibold">
            {t('{count} kayıt · {size}', { count: records.length, size: formatQuarantineBytes(totalBytes, sizeUnit) })}
          </p>
          <p className="mt-1 text-xs text-muted">
            {retentionDays === 0
              ? t('Otomatik saklama süresi kapalı; kayıtlar siz temizleyene kadar korunur.')
              : t('{days} günden eski kayıtlar yalnızca aşağıdaki işlemle temizlenir.', { days: retentionDays })}
          </p>
        </div>
        {records.length > 0 && (
          <p className="w-full rounded-xl border border-yellow-300/15 bg-yellow-300/[0.04] px-4 py-3 text-sm text-yellow-100">
            {t('Karantinada {count} kayıt ve {size} bekliyor. Kayıtları gözden geçirin; gerekli olanları geri alın, diğerlerini güvenle temizleyin.', {
              count: records.length,
              size: formatQuarantineBytes(totalBytes, sizeUnit)
            })}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button className="button-secondary" disabled={busy} onClick={() => void loadRecords()}>
            {t('Yenile')}
          </button>
          <button
            className="button-secondary"
            disabled={busy || retentionDays === 0}
            onClick={() => void cleanExpired()}
          >
            {t('Eski kayıtları temizle')}
          </button>
          <button
            className="button-danger"
            disabled={busy || records.length === 0}
            onClick={() => void clearAll()}
          >
            {t('Tüm karantinayı boşalt')}
          </button>
        </div>
      </div>
      {error && <p className="mt-4 text-sm text-red-300" role="alert"><ReportableError message={error} /></p>}
      {message && <p className="mt-4 text-sm text-accent" role="status">{message}</p>}
      <div className="mt-5 grid gap-3">
        {records.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/10 bg-panel/50 px-6 py-10 text-center text-sm text-muted">
            {busy ? t('Karantina kayıtları yükleniyor…') : t('Karantinada kayıt bulunmuyor.')}
          </p>
        ) : (
          records.map((record) => (
            <article key={record.id} className="rounded-2xl border border-white/10 bg-panel p-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {t('{count} öğe · {size}', { count: record.itemCount, size: formatQuarantineBytes(record.sizeBytes, sizeUnit) })}
                  </p>
                  {record.status === 'pending' && (
                    <p className="mt-1 text-xs font-medium text-yellow-200">
                      {t('Yarım kalmış işlem')}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted">
                    {new Date(record.createdAt).toLocaleString(getIntlLocale())}
                  </p>
                  <ul className="mt-3 max-h-28 space-y-1 overflow-auto">
                    {record.paths.slice(0, 8).map((itemPath) => (
                      <li key={itemPath} className="break-all text-xs text-muted">{itemPath}</li>
                    ))}
                    {record.paths.length > 8 && (
                      <li className="text-xs text-muted">{t('+{count} öğe daha', { count: record.paths.length - 8 })}</li>
                    )}
                  </ul>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button className="button-secondary" disabled={busy} onClick={() => void restoreRecord(record.id)}>
                    {t('Geri Al')}
                  </button>
                  <button className="button-danger" disabled={busy} onClick={() => void deleteRecord(record.id)}>
                    {t('Kalıcı Sil')}
                  </button>
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  )
}
