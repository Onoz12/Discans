import { useEffect, useMemo, useRef, useState } from 'react'
import type { DiagnosticLogEvent, FeedbackType } from '../../shared/feedback'
import { buildFeedbackReport, maskWindowsUsernames } from '../../shared/feedback-report'
import { getIntlLocale, t, useI18n } from './i18n'

const OPEN_FEEDBACK_EVENT = 'discans:open-feedback'

interface OpenFeedbackEvent extends CustomEvent<string> {}

function formatEvents(events: DiagnosticLogEvent[]): string {
  return events
    .map((event) => `[${event.timestamp}] ${event.level.toUpperCase()} ${event.source}: ${event.message}`)
    .join('\n')
}

function formatReport(title: string, body: string): string {
  return `# ${title}\n\n${body}`
}

export function ReportableError({ message }: { message: string }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="min-w-0 flex-1">{message}</span>
      <button
        className="shrink-0 underline decoration-red-300/50 underline-offset-2 hover:text-red-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-200"
        type="button"
        onClick={() =>
          window.dispatchEvent(new CustomEvent(OPEN_FEEDBACK_EVENT, { detail: message }))
        }
      >
        {t('Bunu bildir')}
      </button>
    </span>
  )
}

export default function FeedbackWidget() {
  const { locale } = useI18n()
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<FeedbackType>('bug')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [diagnostics, setDiagnostics] = useState<{
    appVersion: string
    windowsVersion: string
    events: DiagnosticLogEvent[]
  } | null>(null)
  const [loadingDiagnostics, setLoadingDiagnostics] = useState(false)
  const [actionMessage, setActionMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  const openForError = (errorMessage: string) => {
    setType('bug')
    setTitle(t('Hata bildirimi'))
    setDescription(maskWindowsUsernames(errorMessage))
    setIncludeDiagnostics(true)
    setActionMessage('')
    setActionError('')
    setOpen(true)
  }

  const openBlank = () => {
    setType('bug')
    setTitle('')
    setDescription('')
    setIncludeDiagnostics(true)
    setActionMessage('')
    setActionError('')
    setOpen(true)
  }

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const feedbackEvent = event as OpenFeedbackEvent
      openForError(typeof feedbackEvent.detail === 'string' ? feedbackEvent.detail : '')
    }
    window.addEventListener(OPEN_FEEDBACK_EVENT, handleOpen)
    return () => window.removeEventListener(OPEN_FEEDBACK_EVENT, handleOpen)
  }, [])

  useEffect(() => {
    if (!open) return
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusTimer = window.setTimeout(() => titleRef.current?.focus(), 0)
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.clearTimeout(focusTimer)
      document.removeEventListener('keydown', handleKeyDown)
      returnFocusRef.current?.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    setLoadingDiagnostics(true)
    setDiagnostics(null)
    setActionError('')
    if (!window.feedback) {
      setLoadingDiagnostics(false)
      setActionError(t('Geri bildirim hizmeti kullanılamıyor.'))
      return
    }
    void window.feedback.getDiagnostics(locale).then((value) => {
      if (active) {
        setDiagnostics({
          appVersion: value.appVersion,
          windowsVersion: value.windowsVersion,
          events: value.events
        })
      }
    }).catch(() => {
      if (active) setActionError(t('Tanılama bilgisi alınamadı.'))
    }).finally(() => {
      if (active) setLoadingDiagnostics(false)
    })
    return () => {
      active = false
    }
  }, [open, locale])

  const typeLabel = {
    bug: t('Hata'),
    suggestion: t('Öneri'),
    complaint: t('Şikâyet')
  }[type]
  const issueLabels = {
    bug: 'bug',
    suggestion: 'enhancement',
    complaint: 'feedback'
  }[type]
  const logText = useMemo(
    () => formatEvents(diagnostics?.events ?? []),
    [diagnostics?.events]
  )
  const report = useMemo(
    () =>
      buildFeedbackReport({
        typeLabel,
        title,
        description,
        appVersion: diagnostics?.appVersion ?? '—',
        windowsVersion: diagnostics?.windowsVersion ?? '—',
        locale: getIntlLocale(locale),
        diagnostics: logText,
        includeDiagnostics,
        labels: issueLabels,
        headings: {
          type: t('Tür'),
          description: t('Açıklama'),
          environment: t('Ortam'),
          appVersion: t('Uygulama sürümü'),
          windowsVersion: t('Windows sürümü'),
          language: t('Arayüz dili'),
          diagnostics: t('Tanılama'),
          diagnosticsNotIncluded: t('Tanılama eklenmedi.'),
          truncated: t('Önceki {count} karakter kısaltıldı; tam günlüğü panoya kopyalayabilirsiniz.')
        }
      }),
    [
      description,
      diagnostics?.appVersion,
      diagnostics?.windowsVersion,
      includeDiagnostics,
      issueLabels,
      locale,
      logText,
      title,
      typeLabel
    ]
  )

  const close = () => setOpen(false)
  const saveReport = async () => {
    setActionMessage('')
    setActionError('')
    if (!window.feedback) {
      setActionError(t('Geri bildirim hizmeti kullanılamıyor.'))
      return
    }
    try {
      const saved = await window.feedback.saveReport(
        formatReport(report.title, report.fullBody),
        t('Tanılama raporunu kaydet'),
        t('Metin dosyaları')
      )
      setActionMessage(saved ? t('Rapor dosyaya kaydedildi.') : t('Kaydetme iptal edildi.'))
    } catch {
      setActionError(t('Rapor dosyaya kaydedilemedi.'))
    }
  }
  const copyReport = async (value: string, successMessage: string) => {
    setActionMessage('')
    setActionError('')
    if (!window.feedback) {
      setActionError(t('Geri bildirim hizmeti kullanılamıyor.'))
      return
    }
    try {
      await window.feedback.copyText(value)
      setActionMessage(successMessage)
    } catch {
      setActionError(t('Panoya kopyalanamadı.'))
    }
  }
  const openGitHubIssue = async () => {
    setActionMessage('')
    setActionError('')
    if (!report.issueUrl) {
      setActionError(t('GitHub bağlantısı çok uzun. Başlığı veya açıklamayı kısaltın.'))
      return
    }
    if (!window.feedback) {
      setActionError(t('Geri bildirim hizmeti kullanılamıyor.'))
      return
    }
    try {
      await window.feedback.openIssue({
        title: report.title,
        body: report.body,
        labels: issueLabels
      })
      setActionMessage(t('GitHub taslağı açıldı. Göndermek için GitHub sayfasında onaylayın.'))
    } catch {
      setActionError(t('GitHub issue sayfası açılamadı.'))
    }
  }

  return (
    <>
      <button
        aria-label={t('Hata veya geri bildirim bildir')}
        className="fixed bottom-4 right-4 z-40 flex h-11 items-center gap-2 rounded-full border border-white/15 bg-slate-800/75 px-4 text-sm text-slate-100 shadow-lg backdrop-blur transition hover:bg-slate-700/95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-300"
        onClick={openBlank}
        type="button"
      >
        <span aria-hidden="true">⚑</span>
        <span>{t('Geri bildirim')}</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close()
          }}
        >
          <div
            aria-labelledby="feedback-dialog-title"
            aria-modal="true"
            className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-white/10 bg-slate-950 p-5 text-ink shadow-2xl sm:p-7"
            ref={dialogRef}
            role="dialog"
            tabIndex={-1}
          >
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold" id="feedback-dialog-title">
                  {t('Hata / geri bildirim bildir')}
                </h2>
                <p className="mt-1 text-sm text-muted">{t('Hiçbir rapor otomatik gönderilmez.')}</p>
              </div>
              <button
                aria-label={t('Kapat')}
                className="rounded-lg px-3 py-2 text-muted hover:bg-white/10 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                onClick={close}
                type="button"
              >
                ×
              </button>
            </div>

            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                void openGitHubIssue()
              }}
            >
              <label className="block text-sm font-medium">
                {t('Tür')}
                <select
                  className="mt-1 block w-full rounded-lg border border-white/10 bg-panel px-3 py-2 text-ink"
                  onChange={(event) => setType(event.target.value as FeedbackType)}
                  value={type}
                >
                  <option value="bug">{t('Hata')}</option>
                  <option value="suggestion">{t('Öneri')}</option>
                  <option value="complaint">{t('Şikâyet')}</option>
                </select>
              </label>
              <label className="block text-sm font-medium">
                {t('Kısa başlık')}
                <input
                  className="mt-1 block w-full rounded-lg border border-white/10 bg-panel px-3 py-2 text-ink"
                  maxLength={120}
                  onChange={(event) => setTitle(event.target.value)}
                  ref={titleRef}
                  required
                  value={title}
                />
              </label>
              <label className="block text-sm font-medium">
                {t('Açıklama')}
                <textarea
                  className="mt-1 block min-h-28 w-full resize-y rounded-lg border border-white/10 bg-panel px-3 py-2 text-ink"
                  maxLength={4000}
                  onChange={(event) => setDescription(event.target.value)}
                  required
                  value={description}
                />
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  checked={includeDiagnostics}
                  className="mt-1 accent-lime-400"
                  onChange={(event) => setIncludeDiagnostics(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  {t('Tanılama bilgisini ekle')}
                  <span className="mt-1 block text-xs text-muted">
                    {t('Dosya yollarındaki Windows kullanıcı adı raporda gizlenir.')}
                  </span>
                </span>
              </label>

              <section aria-labelledby="feedback-preview-title">
                <h3 className="mb-2 text-sm font-semibold" id="feedback-preview-title">
                  {t('Gönderilecek metnin önizlemesi')}
                </h3>
                {loadingDiagnostics ? (
                  <p className="text-sm text-muted">{t('Tanılama bilgisi yükleniyor…')}</p>
                ) : (
                  <div className="rounded-lg border border-white/10 bg-black/30 p-3">
                    <p className="mb-2 break-words font-semibold">{report.title || t('Kısa başlık')}</p>
                    <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-slate-300">
                      {report.body}
                    </pre>
                  </div>
                )}
              </section>

              {!loadingDiagnostics && title.trim() && description.trim() && !report.issueUrl && (
                <p className="text-sm text-amber-200" role="alert">
                  {t('GitHub bağlantısı çok uzun. Başlığı veya açıklamayı kısaltın.')}
                </p>
              )}
              {report.diagnosticsTruncated && (
                <button
                  className="text-sm text-accent underline underline-offset-2"
                  onClick={() =>
                    void copyReport(
                      report.fullDiagnostics,
                      t('Tam günlük panoya kopyalandı.')
                    )
                  }
                  type="button"
                >
                  {t('Tam günlüğü panoya kopyala')}
                </button>
              )}
              {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
              {actionMessage && <p className="text-sm text-accent" role="status">{actionMessage}</p>}

              <div className="flex flex-wrap justify-end gap-2 border-t border-white/10 pt-4">
                <button className="button-secondary" onClick={close} type="button">
                  {t('Kapat')}
                </button>
                <button className="button-secondary" onClick={() => void saveReport()} type="button">
                  {t('Tanılama raporunu dosyaya kaydet')}
                </button>
                <button
                  className="button-secondary"
                  onClick={() =>
                    void copyReport(
                      formatReport(report.title, report.fullBody),
                      t('Rapor panoya kopyalandı.')
                    )
                  }
                  type="button"
                >
                  {t('Panoya kopyala')}
                </button>
                <button
                  className="button-primary"
                  disabled={
                    loadingDiagnostics ||
                    !diagnostics ||
                    !title.trim() ||
                    !description.trim() ||
                    !report.issueUrl
                  }
                  type="submit"
                >
                  {t('GitHub taslağını aç')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  )
}
