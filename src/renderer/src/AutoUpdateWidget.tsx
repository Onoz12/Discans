import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../shared/auto-updater'
import { t } from './i18n'

let announcedVersion: string | null = null

function playUpdateChime(): void {
  try {
    const audio = new AudioContext()
    const notes = [659.25, 880, 1318.5]
    notes.forEach((frequency, index) => {
      const start = audio.currentTime + index * 0.12
      const oscillator = audio.createOscillator()
      const gain = audio.createGain()
      oscillator.type = 'triangle'
      oscillator.frequency.value = frequency
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3)
      oscillator.connect(gain).connect(audio.destination)
      oscillator.start(start)
      oscillator.stop(start + 0.32)
    })
    window.setTimeout(() => void audio.close(), 1000)
  } catch (error) {
    console.warn('Could not play the update sound.', error)
  }
}

export default function AutoUpdateWidget({
  status,
  onDownload,
  onInstall
}: {
  status: UpdateStatus | null
  onDownload: () => void
  onInstall: () => void
}) {
  const [open, setOpen] = useState(false)
  const availableVersion =
    status?.supported && status.phase === 'available' ? (status.version ?? '') : null

  useEffect(() => {
    if (availableVersion === null || announcedVersion === availableVersion) return
    announcedVersion = availableVersion
    playUpdateChime()
  }, [availableVersion])

  if (
    !status?.supported ||
    !['available', 'downloading', 'retrying', 'downloaded'].includes(status.phase)
  ) {
    return null
  }

  const version = status.version ?? ''

  return (
    <div className="relative shrink-0">
      <button
        className={`min-h-9 max-w-64 truncate px-3 py-2 text-xs ${
          availableVersion === null ? 'button-secondary' : 'button-primary update-attention'
        }`}
        aria-expanded={open}
        aria-controls="auto-update-panel"
        onClick={() => setOpen((current) => !current)}
      >
        {t('Güncelleme mevcut (v{version})', { version })}
      </button>
      {open && (
        <section
          id="auto-update-panel"
          className="absolute right-0 top-full z-50 mt-2 w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-white/10 bg-slate-950 p-4 shadow-2xl"
          aria-label={t('Uygulama güncellemesi')}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-semibold">{t('Sürüm {version} güncellemesi', { version })}</h2>
              <p className="mt-1 text-xs text-muted">
                {status.phase === 'downloaded'
                  ? t('Güncelleme indirildi.')
                  : t('Yayın notları')}
              </p>
            </div>
            <button
              className="button-secondary shrink-0 px-2 py-1"
              aria-label={t('Daha sonra')}
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>

          {status.releaseNotes ? (
            <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white/5 p-3 text-xs leading-5 text-slate-200">
              {status.releaseNotes}
            </pre>
          ) : (
            <p className="mt-3 text-xs text-muted">{t('Bu sürüm için yayın notu yok.')}</p>
          )}

          {status.phase === 'available' && (
            <button className="button-primary mt-4 w-full" onClick={onDownload}>
              {t('İndir')}
            </button>
          )}
          {(status.phase === 'downloading' || status.phase === 'retrying') && (
            <div className="mt-4" role="status" aria-live="polite">
              <div className="flex justify-between gap-3 text-xs">
                <span>{status.phase === 'retrying' ? t('İndirme yeniden denenecek.') : t('İndiriliyor…')}</span>
                {status.percent !== null && <span>{Math.floor(status.percent)}%</span>}
              </div>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-label={t('Güncelleme indirme ilerlemesi')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.floor(status.percent ?? 0)}
              >
                <div
                  className="h-full rounded-full bg-lime-400 transition-[width]"
                  style={{ width: `${Math.min(100, Math.max(0, status.percent ?? 0))}%` }}
                />
              </div>
              {status.busy && (
                <p className="mt-3 text-xs text-amber-200">
                  {t('Tarama veya taşıma sürerken kurulum sunulmaz.')}
                </p>
              )}
            </div>
          )}
          {status.phase === 'downloaded' && (
            <div className="mt-4">
              {status.busy && (
                <p className="mb-3 text-xs text-amber-200" role="status">
                  {t('Kurulum için devam eden tarama veya taşımanın bitmesini bekleyin.')}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  className="button-primary flex-1"
                  disabled={status.busy}
                  onClick={onInstall}
                >
                  {t('Şimdi yeniden başlat ve kur')}
                </button>
                <button className="button-secondary" onClick={() => setOpen(false)}>
                  {t('Sonra')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
