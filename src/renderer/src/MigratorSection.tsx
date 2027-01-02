import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  MigrationDrive,
  MigrationProgress,
  MigrationResult
} from '../../shared/migrator'
import type { DiskStorageResult } from '../../shared/disk-storage-analyzer'
import type { InstalledApplication } from '../../shared/uninstaller'
import type { AppSettings } from '../../shared/app-settings'
import {
  buildMigrationSuggestions,
  pickBestTargetDrive
} from '../../shared/migration-suggestions'
import DesktopOnlyNotice from './DesktopOnlyNotice'
import { ReportableError } from './FeedbackWidget'
import LoadingStatus from './LoadingStatus'
import { endActivity, startActivity, updateActivity } from './activity-store'
import { t } from './i18n'
import { useDelayedLoading } from './use-delayed-loading'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t('Beklenmeyen bir hata oluştu.')
}

const INITIAL_PROGRESS: MigrationProgress = {
  status: 'idle',
  progress: 0,
  copiedBytes: 0,
  totalBytes: 0,
  currentPath: '',
  message: ''
}

export default function MigratorSection({
  initialSourcePath = null,
  onConsumeInitialSourcePath,
  scanResult = null,
  sizeUnit = 'auto'
}: {
  initialSourcePath?: string | null
  onConsumeInitialSourcePath?: () => void
  scanResult?: DiskStorageResult | null
  sizeUnit?: AppSettings['displaySizeUnit']
} = {}) {
  const desktopAvailable =
    typeof window !== 'undefined' &&
    typeof window.migrator?.listDrives === 'function' &&
    typeof window.migrator?.chooseSourceFolder === 'function' &&
    typeof window.migrator?.chooseTargetDirectory === 'function' &&
    typeof window.migrator?.migrate === 'function' &&
    typeof window.migrator?.onProgress === 'function'
  const [drives, setDrives] = useState<MigrationDrive[]>([])
  const [applications, setApplications] = useState<InstalledApplication[]>([])
  const [sourcePath, setSourcePath] = useState('')
  const [targetDirectory, setTargetDirectory] = useState('')
  const [selectedTargetDrive, setSelectedTargetDrive] = useState('')
  const [progress, setProgress] = useState(INITIAL_PROGRESS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<MigrationResult | null>(null)
  const [loadingDrives, setLoadingDrives] = useState(true)
  const migrationActive = useRef(false)
  const showLoading = useDelayedLoading(loadingDrives || busy)

  useEffect(() => {
    let active = true
    let unsubscribe = () => {}
    async function initialize() {
      if (!desktopAvailable) {
        setLoadingDrives(false)
        return
      }
      setLoadingDrives(true)
      try {
        const api = window.migrator
        if (
          !api ||
          typeof api.onProgress !== 'function' ||
          typeof api.listDrives !== 'function'
        ) {
          throw new Error(t('Disk Migrator IPC bağlantısı yüklenemedi. Uygulamayı yeniden başlatın.'))
        }
        unsubscribe = api.onProgress((nextProgress) => {
          if (active) {
            setProgress(nextProgress)
            const label =
              nextProgress.status === 'copying'
                ? t('Disk taşınıyor… ({percent}%)', {
                    percent: Math.floor(nextProgress.progress)
                  })
                : nextProgress.status === 'verifying'
                  ? t('Taşınan veriler doğrulanıyor…')
                  : nextProgress.status === 'switching'
                    ? t('Disk bağlantısı güncelleniyor…')
                    : t('Disk taşıma hazırlanıyor…')
            updateActivity('disk-migration', label)
          }
        })
        const availableDrives = await api.listDrives()
        if (!active) return
        setDrives(availableDrives)
        setSelectedTargetDrive((current) =>
          availableDrives.some((drive) => drive.path === current)
            ? current
            : availableDrives[0]?.path ?? ''
        )
      } catch (cause) {
        if (active) setError(getErrorMessage(cause))
      } finally {
        if (active) setLoadingDrives(false)
      }
    }
    void initialize()

    return () => {
      active = false
      unsubscribe()
    }
  }, [desktopAvailable])

  useEffect(() => {
    let active = true
    if (!desktopAvailable || !window.uninstaller?.listInstalledApplications) return
    void window.uninstaller
      .listInstalledApplications()
      .then((inventory) => {
        if (active) setApplications(inventory.applications)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [desktopAvailable])

  useEffect(() => {
    if (!initialSourcePath || loadingDrives) return
    setSourcePath(initialSourcePath)
    const best = pickBestTargetDrive(initialSourcePath, drives)
    if (best) {
      setSelectedTargetDrive(best.path)
      setTargetDirectory(best.path)
    }
    onConsumeInitialSourcePath?.()
  }, [drives, initialSourcePath, loadingDrives, onConsumeInitialSourcePath])

  const suggestions = useMemo(
    () =>
      buildMigrationSuggestions({
        scanResult,
        applications,
        availableDrives: drives
      }),
    [applications, drives, scanResult]
  )

  async function handleChooseSource() {
    setError('')
    try {
      const api = window.migrator
      if (!api || typeof api.chooseSourceFolder !== 'function') {
        throw new Error(t('Kaynak klasör seçimi IPC bağlantısı yüklenemedi.'))
      }
      const selectedPath = await api.chooseSourceFolder()
      if (selectedPath) setSourcePath(selectedPath)
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  async function handleChooseTargetDirectory() {
    setError('')
    try {
      const api = window.migrator
      if (!api || typeof api.chooseTargetDirectory !== 'function') {
        throw new Error(t('Hedef klasör seçimi IPC bağlantısı yüklenemedi.'))
      }
      const selectedPath = await api.chooseTargetDirectory()
      if (selectedPath) {
        setTargetDirectory(selectedPath)
        const driveRoot = /^[a-z]:\\/i.exec(selectedPath)?.[0]
        if (driveRoot) setSelectedTargetDrive(driveRoot)
      }
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  function handleDriveChange(drivePath: string) {
    setSelectedTargetDrive(drivePath)
    setTargetDirectory(drivePath)
  }

  async function handleMigrate() {
    if (!sourcePath || !targetDirectory || migrationActive.current) return
    migrationActive.current = true
    startActivity('disk-migration', t('Disk taşıma hazırlanıyor…'), async () => {
      updateActivity('disk-migration', t('İptal ediliyor…'))
      await window.migrator?.cancelMigration()
    })
    setBusy(true)
    setError('')
    setResult(null)
    setProgress({ ...INITIAL_PROGRESS, status: 'validating', message: t('Taşıma başlatılıyor…') })
    try {
      const api = window.migrator
      if (!api || typeof api.migrate !== 'function') {
        throw new Error(t('Taşıma IPC bağlantısı yüklenemedi.'))
      }
      const migrationResult = await api.migrate({ sourcePath, targetDirectory })
      setResult(migrationResult)
      if (migrationResult.status === 'cancelled') {
        setProgress({ ...INITIAL_PROGRESS, status: 'cancelled', message: t('Taşıma iptal edildi.') })
      } else {
        setProgress((current) => ({ ...current, status: 'completed', progress: 100 }))
      }
    } catch (cause) {
      setError(getErrorMessage(cause))
      setProgress((current) => ({
        ...current,
        status: 'failed',
        message: getErrorMessage(cause)
      }))
    } finally {
      endActivity('disk-migration')
      migrationActive.current = false
      setBusy(false)
    }
  }

  async function handleCancelMigration() {
    try {
      await window.migrator?.cancelMigration()
      setProgress((current) => ({
        ...current,
        status: 'cancelled',
        message: t('Taşıma iptali gönderildi. Kaynak ve staging güvenli şekilde kontrol ediliyor…')
      }))
    } catch (cause) {
      setError(getErrorMessage(cause))
    }
  }

  async function handleRecoverMigration() {
    if (!sourcePath || !targetDirectory) return
    const activityId = 'disk-migration-recovery'
    startActivity(activityId, t('Taşıma kurtarılıyor…'))
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const recoveryResult = await window.migrator?.recoverMigration({
        sourcePath,
        targetDirectory
      })
      if (recoveryResult) setResult(recoveryResult)
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      endActivity(activityId)
      setBusy(false)
    }
  }

  const canStart = Boolean(sourcePath && targetDirectory && !busy)
  const isActive = ['validating', 'copying', 'verifying', 'switching'].includes(progress.status)
  const sourceDrive = /^[a-z]:\\/i.exec(sourcePath)?.[0].toLocaleLowerCase('en-US')

  return (
    <section>
      <header className="mb-8">
        <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">
          {t('Modül 04')}
        </p>
        <h1 className="text-4xl font-semibold tracking-tight">{t('Dosyaları Başka Sürücüye Taşı')}</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
          {t('Büyük bir klasörü başka diske taşıyın. İçerikler güvenli biçimde doğrulanır ve eski konum oyuncu uygulamaları için çalışmaya devam eder.')}
        </p>
      </header>

      {!desktopAvailable && <DesktopOnlyNotice moduleName="Disk Migrator" />}
      {showLoading && <LoadingStatus label={t('Yükleniyor…')} />}

      {suggestions.length > 0 && (
        <section className="mb-5 rounded-2xl border border-white/10 bg-panel p-5">
          <div className="mb-3">
            <h2 className="text-sm font-semibold">{t('Önerilen büyük klasörler')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('Başka sürücüye taşımak için bir öğe seçin; en çok boş alanı olan sürücü otomatik seçilir.')}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {suggestions.map((suggestion) => {
              const categoryLabel =
                suggestion.category === 'game'
                  ? t('Oyun')
                  : suggestion.category === 'developer'
                    ? t('Kodlama / Geliştirici')
                    : t('Uygulama')
              const sizeText =
                sizeUnit === 'mb'
                  ? `${(suggestion.sizeBytes / 1024 ** 2).toFixed(1)} MB`
                  : sizeUnit === 'gb'
                    ? `${(suggestion.sizeBytes / 1024 ** 3).toFixed(2)} GB`
                    : formatBytes(suggestion.sizeBytes)
              return (
                <button
                  key={suggestion.id}
                  type="button"
                  disabled={busy}
                  className="category-detail-row flex flex-col items-start rounded-xl border border-white/10 bg-canvas/50 p-3 text-left"
                  onClick={() => {
                    setSourcePath(suggestion.path)
                    const best = pickBestTargetDrive(suggestion.path, drives)
                    if (best) {
                      setSelectedTargetDrive(best.path)
                      setTargetDirectory(best.path)
                    }
                  }}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{suggestion.name}</span>
                    <span className="shrink-0 text-xs font-semibold text-accent tabular-nums">
                      {sizeText}
                    </span>
                  </div>
                  <span className="mt-1 text-[11px] text-muted">
                    {suggestion.toolName ?? categoryLabel} · {suggestion.sourceDrive}
                  </span>
                  <span
                    className="mt-1 w-full truncate text-[10px] text-muted"
                    title={suggestion.path}
                  >
                    {suggestion.path}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <article className="rounded-2xl border border-white/10 bg-panel p-5">
          <label className="text-sm font-medium" htmlFor="migrator-source">
            {t('Kaynak klasör')}
          </label>
          <div className="mt-3 flex gap-2">
            <input
              id="migrator-source"
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-canvas px-3 py-2 text-sm"
              value={sourcePath}
              placeholder={t('Taşınacak klasörü seçin')}
              readOnly
            />
            <button
              className="button-secondary"
              disabled={!desktopAvailable || busy}
              onClick={handleChooseSource}
            >
              {t('Gözat…')}
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-muted">
            {t('Gerçek bir oyun veya program klasörü seçin. Özel bağlantılı klasörler güvenlik için taşınmaz.')}
          </p>
        </article>

        <article className="rounded-2xl border border-white/10 bg-panel p-5">
          <label className="text-sm font-medium" htmlFor="migrator-drive">
            {t('Hedef sürücü')}
          </label>
          <select
            id="migrator-drive"
            className="mt-3 min-h-10 w-full rounded-lg border border-white/10 bg-canvas px-3 text-sm text-ink"
            value={selectedTargetDrive}
            disabled={!desktopAvailable || busy || loadingDrives || drives.length === 0}
            onChange={(event) => handleDriveChange(event.target.value)}
          >
            {drives.length === 0 ? (
              <option value="">{loadingDrives ? t('Diskler yükleniyor…') : t('Sürücü bulunamadı')}</option>
            ) : (
              drives.map((drive) => (
                <option
                  key={drive.path}
                  value={drive.path}
                  disabled={drive.path.toLocaleLowerCase('en-US') === sourceDrive}
                >
                  {drive.label}
                  {drive.totalBytes !== null
                    ? ` · ${t('{free} boş / {total}', { free: formatBytes(drive.freeBytes ?? 0), total: formatBytes(drive.totalBytes) })}`
                    : ''}
                </option>
              ))
            )}
          </select>
          <label className="mt-4 block text-sm font-medium" htmlFor="migrator-target-directory">
            {t('Hedef üst klasör')}
          </label>
          <div className="mt-2 flex gap-2">
            <input
              id="migrator-target-directory"
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-canvas px-3 py-2 text-sm"
              value={targetDirectory}
              placeholder={t('Sürücü kökü veya hedef klasör')}
              readOnly
            />
            <button
              className="button-secondary"
              disabled={!desktopAvailable || busy}
              onClick={handleChooseTargetDirectory}
            >
              {t('Klasör Seç…')}
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-muted">
            {t('Seçilen klasörün içine kaynak klasör adıyla yeni bir klasör oluşturulur. Hedef sürücü kaynaktan farklı olmalıdır.')}
          </p>
        </article>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          className="button-primary"
          disabled={!desktopAvailable || !canStart || loadingDrives}
          onClick={() => void handleMigrate()}
        >
          {busy ? t('Taşınıyor…') : t('Taşımayı Başlat')}
        </button>
        {busy && (
          <button
            className="button-secondary"
            onClick={() => void handleCancelMigration()}
          >
            {t('Taşımayı İptal Et')}
          </button>
        )}
        <button
          className="button-secondary"
          disabled={!desktopAvailable || busy || !sourcePath || !targetDirectory}
          onClick={() => void handleRecoverMigration()}
        >
          {t('Kesintili Taşımayı Kurtar')}
        </button>
        <span className="text-sm text-muted">
          {isActive ? progress.message : t('Kaynak dosyalar kopyalanır, SHA-256 ile doğrulanır.')}
        </span>
      </div>

      {(isActive || progress.status === 'completed' || progress.status === 'failed') && (
        <section className="mt-5 rounded-2xl border border-white/10 bg-panel p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{progress.message}</span>
            <span className="tabular-nums">
              {progress.progress.toFixed(0)}% · {formatBytes(progress.copiedBytes)} /{' '}
              {formatBytes(progress.totalBytes)}
            </span>
          </div>
          <progress
            className="migrator-progress w-full"
            max={100}
            value={progress.progress}
            aria-label={t('Taşıma ilerlemesi')}
          />
          {progress.currentPath && (
            <p className="mt-3 break-all text-xs text-muted">{progress.currentPath}</p>
          )}
        </section>
      )}

      {result?.status === 'completed' && (
        <div className="mt-5 rounded-xl border border-accent/20 bg-accent/5 px-4 py-3 text-sm text-accent">
          {t('Taşıma tamamlandı. Eski konumdan uygulamalar aynı şekilde açılmaya devam edecek.')}
          {result.warning && <p className="mt-2 whitespace-pre-wrap text-yellow-200">{result.warning}</p>}
        </div>
      )}

      {error && (
        <div
          className="mt-5 whitespace-pre-wrap rounded-xl border border-red-400/20 bg-red-400/5 px-4 py-3 text-sm text-red-300"
          role="alert"
        >
          <ReportableError message={error} />
        </div>
      )}

      <footer className="mt-8 border-t border-white/10 pt-5 text-xs leading-5 text-muted">
        {t('Taşıma başlamadan önce dosyalar kontrol edilir. Bir sorun olursa orijinal klasör korunmaya çalışılır. İşlem sırasında uygulamayı kapatmamanız önerilir.')}
      </footer>
    </section>
  )
}
