import { useState, useSyncExternalStore } from 'react'
import {
  getActivitiesSnapshot,
  getEmptyActivitiesSnapshot,
  subscribeToActivities,
  type ActivityEntry
} from './activity-store'
import { t } from './i18n'

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t('Beklenmeyen bir hata oluştu.')
}

export default function ActivityIndicator() {
  const activities = useSyncExternalStore(
    subscribeToActivities,
    getActivitiesSnapshot,
    getEmptyActivitiesSnapshot
  )
  const [open, setOpen] = useState(false)
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [cancelError, setCancelError] = useState('')

  if (activities.length === 0) return null

  async function cancelActivity(activity: ActivityEntry) {
    if (!activity.cancel || cancellingId) return
    setCancellingId(activity.id)
    setCancelError('')
    try {
      await activity.cancel()
    } catch (error) {
      setCancelError(getErrorMessage(error))
    } finally {
      setCancellingId(null)
    }
  }

  return (
    <div className="fixed bottom-5 left-5 z-50 w-[min(22rem,calc(100vw-2.5rem))]">
      {open && (
        <section
          id="activity-panel"
          className="mb-2 rounded-xl border border-white/10 bg-slate-950/95 p-3 text-ink shadow-2xl backdrop-blur"
          aria-label={t('Etkinlikler')}
        >
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
            {t('Etkinlikler')}
          </h2>
          <ul className="space-y-2">
            {activities.map((activity) => (
              <li key={activity.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 break-words">{activity.label}</span>
                {activity.cancel && (
                  <button
                    className="button-secondary shrink-0 px-2 py-1 text-xs"
                    disabled={cancellingId !== null}
                    onClick={() => void cancelActivity(activity)}
                  >
                    {cancellingId === activity.id ? t('İptal ediliyor…') : t('İptal')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {cancelError && (
            <p className="mt-2 text-xs text-red-300" role="alert">
              {cancelError}
            </p>
          )}
        </section>
      )}
      <button
        className="flex min-h-11 w-full items-center gap-3 rounded-full border border-white/15 bg-slate-800/95 px-4 py-2 text-left text-sm text-slate-100 shadow-xl backdrop-blur transition hover:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-300"
        aria-expanded={open}
        aria-controls="activity-panel"
        aria-label={t('Etkinlikler')}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-lime-300" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{activities[0]?.label}</span>
        {activities.length > 1 && (
          <span className="shrink-0 rounded-full bg-lime-300/15 px-2 py-0.5 text-xs font-semibold text-lime-200">
            {activities.length}
          </span>
        )}
      </button>
    </div>
  )
}
