import { useCallback, useEffect, useState } from 'react'
import type { QuarantineRecordSummary } from '../../shared/app-settings'
import { announceQuarantineChanged, formatQuarantineBytes } from './quarantine-events'

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu.'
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
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.appSettings.quarantine.restore(recordId)
      announceQuarantineChanged()
      setMessage(
        `${result.restoredCount} öğe geri yüklendi.${
          result.failures.length > 0 ? ` ${result.failures.length} öğe geri yüklenemedi.` : ''
        }`
      )
      await loadRecords()
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function deleteRecord(recordId: string) {
    if (!window.confirm('Bu karantina kaydındaki öğeler kalıcı olarak silinsin mi?')) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await window.appSettings.quarantine.delete(recordId)
      announceQuarantineChanged()
      setMessage('Karantina kaydı kalıcı olarak silindi.')
      await loadRecords()
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function cleanExpired() {
    if (retentionDays === 0) return
    if (!window.confirm(`${retentionDays} günden eski karantina kayıtları kalıcı olarak silinsin mi?`)) {
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.appSettings.quarantine.cleanOlderThan(retentionDays)
      announceQuarantineChanged()
      setMessage(
        `${result.removedRecords} eski kayıt temizlendi · ${formatQuarantineBytes(result.removedBytes, sizeUnit)}`
      )
      await loadRecords()
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function clearAll() {
    if (!window.confirm('Karantinadaki tüm kayıtlar kalıcı olarak silinsin mi? Bu işlem geri alınamaz.')) {
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await window.appSettings.quarantine.clear()
      announceQuarantineChanged()
      setMessage(
        `${result.removedRecords} kayıt kalıcı olarak silindi · ${formatQuarantineBytes(result.removedBytes, sizeUnit)}`
      )
      await loadRecords()
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-page">
      <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">Geri alınabilir temizlik</p>
      <h1 className="text-4xl font-semibold tracking-tight">Karantina / Geri Alma</h1>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
        Karantinaya alınan dosyaları geri yükleyin veya artık ihtiyaç duyulmayan kayıtları kalıcı olarak temizleyin.
      </p>
      <div
        className={`quarantine-summary-card mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-panel p-4 ${
          records.length > 0 ? 'has-items' : ''
        }`}
      >
        <div>
          <p className="text-sm font-semibold">
            {records.length} kayıt · {formatQuarantineBytes(totalBytes, sizeUnit)}
          </p>
          <p className="mt-1 text-xs text-muted">
            {retentionDays === 0
              ? 'Otomatik saklama süresi kapalı; kayıtlar siz temizleyene kadar korunur.'
              : `${retentionDays} günden eski kayıtlar yalnızca aşağıdaki işlemle temizlenir.`}
          </p>
        </div>
        {records.length > 0 && (
          <p className="w-full rounded-xl border border-yellow-300/15 bg-yellow-300/[0.04] px-4 py-3 text-sm text-yellow-100">
            Karantinada {records.length} kayıt ve {formatQuarantineBytes(totalBytes, sizeUnit)} bekliyor.
            Kayıtları gözden geçirin; gerekli olanları geri alın, diğerlerini güvenle temizleyin.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button className="button-secondary" disabled={busy} onClick={() => void loadRecords()}>
            Yenile
          </button>
          <button
            className="button-secondary"
            disabled={busy || retentionDays === 0}
            onClick={() => void cleanExpired()}
          >
            Eski kayıtları temizle
          </button>
          <button
            className="button-danger"
            disabled={busy || records.length === 0}
            onClick={() => void clearAll()}
          >
            Tüm karantinayı boşalt
          </button>
        </div>
      </div>
      {error && <p className="mt-4 text-sm text-red-300" role="alert">{error}</p>}
      {message && <p className="mt-4 text-sm text-accent" role="status">{message}</p>}
      <div className="mt-5 grid gap-3">
        {records.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/10 bg-panel/50 px-6 py-10 text-center text-sm text-muted">
            {busy ? 'Karantina kayıtları yükleniyor…' : 'Karantinada kayıt bulunmuyor.'}
          </p>
        ) : (
          records.map((record) => (
            <article key={record.id} className="rounded-2xl border border-white/10 bg-panel p-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {record.itemCount} öğe · {formatQuarantineBytes(record.sizeBytes, sizeUnit)}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {new Date(record.createdAt).toLocaleString('tr-TR')}
                  </p>
                  <ul className="mt-3 max-h-28 space-y-1 overflow-auto">
                    {record.paths.slice(0, 8).map((itemPath) => (
                      <li key={itemPath} className="break-all text-xs text-muted">{itemPath}</li>
                    ))}
                    {record.paths.length > 8 && (
                      <li className="text-xs text-muted">+{record.paths.length - 8} öğe daha</li>
                    )}
                  </ul>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button className="button-secondary" disabled={busy} onClick={() => void restoreRecord(record.id)}>
                    Geri Al
                  </button>
                  <button className="button-danger" disabled={busy} onClick={() => void deleteRecord(record.id)}>
                    Kalıcı Sil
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
