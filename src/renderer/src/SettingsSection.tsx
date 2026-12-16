import { useEffect, useState, type ReactNode } from 'react'
import type { AppSettings } from '../../shared/app-settings'
import type { UpdateStatus } from '../../shared/auto-updater'
import { LOCALE_NAMES, SUPPORTED_LOCALES, t, useI18n, type Locale } from './i18n'
import { useDelayedLoading } from './use-delayed-loading'

function formatBytes(bytes: number | null, unit: 'auto' | 'gb' | 'mb'): string {
  if (bytes === null) return t('Kullanım bilgisi alınamıyor')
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

function SettingRow({
  title,
  description,
  children
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <div className="settings-row">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-muted">{description}</p>
      </div>
      {children}
    </div>
  )
}

export default function SettingsSection({
  settings,
  cacheBytes,
  cacheLoading,
  busy,
  updateStatus,
  onLanguageChange,
  onUpdate,
  onClearCache,
  onCheckUpdates
}: {
  settings: AppSettings
  cacheBytes: number | null
  cacheLoading: boolean
  busy: boolean
  updateStatus: UpdateStatus | null
  onLanguageChange: (locale: Locale) => void
  onUpdate: (settings: AppSettings) => void
  onClearCache: () => void
  onCheckUpdates: () => void
}) {
  const { locale } = useI18n()
  const [excludedText, setExcludedText] = useState(settings.excludedFolders.join('\n'))
  const [minimumBoxPercent, setMinimumBoxPercent] = useState(settings.treemapMinBoxPercent)
  const showCacheLoading = useDelayedLoading(cacheLoading)
  const [appVersion, setAppVersion] = useState<string | null>(null)
  useEffect(() => {
    window.appInfo
      ?.getVersion()
      .then(setAppVersion)
      .catch((error) => console.warn('Could not read the app version.', error))
  }, [])
  useEffect(() => setExcludedText(settings.excludedFolders.join('\n')), [settings.excludedFolders])
  useEffect(() => setMinimumBoxPercent(settings.treemapMinBoxPercent), [settings.treemapMinBoxPercent])

  const updateStatusLabel = !updateStatus
    ? t('Güncelleme durumu yükleniyor…')
    : updateStatus.error === 'check-failed'
      ? t('Güncellemeler denetlenemedi. Ağ bağlantınızı kontrol edip yeniden deneyin.')
      : updateStatus.phase === 'checking'
        ? t('Güncellemeler denetleniyor…')
        : updateStatus.phase === 'up-to-date'
          ? t('Uygulama güncel.')
          : updateStatus.phase === 'available'
            ? t('Güncelleme mevcut (v{version})', { version: updateStatus.version ?? '' })
            : updateStatus.phase === 'downloading'
              ? t('Güncelleme indiriliyor: {percent}%', {
                  percent: Math.floor(updateStatus.percent ?? 0)
                })
              : updateStatus.phase === 'retrying'
                ? t('İndirme yeniden denenecek.')
                : updateStatus.phase === 'downloaded'
                  ? t('Güncelleme indirildi.')
                  : !updateStatus.supported
                    ? t('Güncellemeler yalnızca kurulu Windows uygulamasında kullanılabilir.')
                    : settings.checkForUpdatesAutomatically
                      ? t('Güncellemeler otomatik olarak denetlenecek.')
                      : t('Otomatik güncelleme denetimi kapalı.')

  function update(patch: Partial<AppSettings>) {
    onUpdate({ ...settings, ...patch })
  }

  return (
    <section className="settings-page">
      <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">{t('Tercihler')}</p>
      <h1 className="text-4xl font-semibold tracking-tight">{t('Ayarlar')}</h1>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
        {t('Tarama görünümünü, uygulama kaldırma güvenliğini ve açılış davranışını kişiselleştirin.')}
      </p>
      {appVersion && (
        <p className="mt-2 text-xs text-muted">
          {t('Sürüm')} v{appVersion}
        </p>
      )}

      <div className="settings-grid mt-6">
        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">文</span>
            <div>
              <h2>{t('Dil')}</h2>
              <p>{t('Uygulama arayüzü dili. İlk açılışta sistem dili kullanılır; seçiminiz bu cihazda saklanır.')}</p>
            </div>
          </div>
          <SettingRow
            title={t('Dil')}
            description={t('Desteklenen dillerden birini seçin.')}
          >
            <select
              className="settings-control"
              value={locale}
              onChange={(event) => onLanguageChange(event.target.value as Locale)}
              aria-label={t('Dil')}
            >
              {SUPPORTED_LOCALES.map((supportedLocale) => (
                <option key={supportedLocale} value={supportedLocale}>
                  {LOCALE_NAMES[supportedLocale]}
                </option>
              ))}
            </select>
          </SettingRow>
        </article>
        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">▦</span>
            <div>
              <h2>{t('Tarama & Performans')}</h2>
              <p>{t('Disk boyutlarının gösterimi ve tarama kapsamı')}</p>
            </div>
          </div>
          <SettingRow title={t('Varsayılan boyut birimi')} description={t('Otomatik birim veya sabit GB / MB gösterimi.')}>
            <select
              className="settings-control"
              value={settings.displaySizeUnit}
              onChange={(event) => update({ displaySizeUnit: event.target.value as AppSettings['displaySizeUnit'] })}
            >
              <option value="auto">{t('Otomatik')}</option>
              <option value="gb">GB</option>
              <option value="mb">MB</option>
            </select>
          </SettingRow>
          <SettingRow title={t('Boyut hesabı')} description={t('Mantıksal dosya boyutu veya diskte ayrılan alan.')}>
            <select
              className="settings-control"
              value={settings.displaySizeBasis}
              onChange={(event) => update({ displaySizeBasis: event.target.value as AppSettings['displaySizeBasis'] })}
            >
              <option value="logical">{t('Mantıksal boyut')}</option>
              <option value="allocated">{t('Ayrılmış alan')}</option>
            </select>
          </SettingRow>
          <SettingRow
            title={t('Büyük dosya eşiği')}
            description={t('Büyük dosyalar kartında listelenecek dosyaların en küçük boyutu.')}
          >
            <select
              className="settings-control"
              value={settings.largeFileThresholdMb}
              onChange={(event) =>
                update({
                  largeFileThresholdMb: Number(
                    event.target.value
                  ) as AppSettings['largeFileThresholdMb']
                })
              }
            >
              <option value={100}>100 MB</option>
              <option value={250}>250 MB</option>
              <option value={500}>500 MB</option>
              <option value={1024}>1 GB</option>
              <option value={2048}>2 GB</option>
            </select>
          </SettingRow>
          <SettingRow
            title={t('Gizli / sistem öğelerini dahil et')}
            description={t('Nokta ile başlayan gizli öğeleri ve korumalı Windows klasörlerini tarar; erişim kısıtları yine uygulanır.')}
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.includeHiddenSystem}
              onChange={(event) => update({ includeHiddenSystem: event.target.checked })}
              aria-label={t('Gizli ve sistem öğelerini dahil et')}
            />
          </SettingRow>
          <SettingRow
            title={t('Gelişmiş ayrıntıları göster (tanınmayan ve okunamayan öğeler)')}
            description={t('Tanınmayan büyük klasörleri ve okunamayan öğeleri Genel Bakış’ın en altında gösterir.')}
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.showAdvancedDetails}
              onChange={(event) => update({ showAdvancedDetails: event.target.checked })}
              aria-label={t('Gelişmiş ayrıntıları göster (tanınmayan ve okunamayan öğeler)')}
            />
          </SettingRow>
          <SettingRow title={t('Maksimum tarama derinliği')} description={t('0 seçeneği sınırsız derinlikte tarar.')}>
            <select
              className="settings-control"
              value={settings.scanDepthLimit}
              onChange={(event) => update({ scanDepthLimit: Number(event.target.value) })}
            >
              <option value={0}>{t('Sınırsız')}</option>
              <option value={8}>8 {t('seviye')}</option>
              <option value={16}>16 {t('seviye')}</option>
              <option value={32}>32 {t('seviye')}</option>
            </select>
          </SettingRow>
          <SettingRow           title={t('Treemap minimum kutu eşiği')} description={t('Yüzde eşiğini artırmak küçük kutuları azaltır ve görünümü sadeleştirir.')}>
            <div className="settings-range">
              <input
                type="range"
                min="0.05"
                max="5"
                step="0.05"
                value={minimumBoxPercent}
                aria-label={t('Treemap minimum kutu eşiği')}
                onChange={(event) => setMinimumBoxPercent(Number(event.target.value))}
                onPointerUp={() => update({ treemapMinBoxPercent: minimumBoxPercent })}
                onKeyUp={() => update({ treemapMinBoxPercent: minimumBoxPercent })}
              />
              <span>{minimumBoxPercent.toFixed(2)}%</span>
            </div>
          </SettingRow>
          <div className="settings-row settings-row-stacked">
            <div>
              <h3 className="text-sm font-semibold">{t('Hariç tutulan klasörler')}</h3>
              <p className="mt-1 text-xs leading-5 text-muted">{t('Her satıra tam yol veya klasör adı yazın.')}</p>
            </div>
            <textarea
              className="settings-textarea"
              rows={4}
              value={excludedText}
              onChange={(event) => setExcludedText(event.target.value)}
              placeholder={'C:\\Games\\Archive\nnode_modules'}
              aria-label={t('Hariç tutulan klasör listesi')}
            />
            <button
              className="button-secondary justify-self-start"
              disabled={busy}
              onClick={() =>
                update({
                  excludedFolders: excludedText
                    .split(/\r?\n/)
                    .map((entry) => entry.trim())
                    .filter(Boolean)
                })
              }
            >
              {t('Hariç tutma listesini kaydet')}
            </button>
          </div>
          <SettingRow title={t('Tarama tamamlanma bildirimi')} description={t('Tamamlandığında masaüstü bildirimi ve kısa sistem sesi.')}>
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.notifyScanComplete}
              onChange={(event) => update({ notifyScanComplete: event.target.checked })}
              aria-label={t('Tarama tamamlanma bildirimlerini etkinleştir')}
            />
          </SettingRow>
        </article>

        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">↻</span>
            <div>
              <h2>{t('Kaldırma & Kalıntı Temizliği')}</h2>
              <p>{t('Geri alınabilir ve kontrollü temizlik ayarları')}</p>
            </div>
          </div>
          <SettingRow title={t('Varsayılan kalıntı tarama derinliği')} description={t('Her taramada daha sonra değiştirilebilir.')}>
            <select
              className="settings-control"
              value={settings.defaultLeftoverScanDepth}
              onChange={(event) =>
                update({
                  defaultLeftoverScanDepth: event.target.value as AppSettings['defaultLeftoverScanDepth']
                })
              }
            >
              <option value="safe">{t('Güvenli')}</option>
              <option value="medium">{t('Orta')}</option>
              <option value="advanced">{t('Gelişmiş')}</option>
            </select>
          </SettingRow>
          <SettingRow
            title={t('Kaldırma öncesi kayıt defteri yedeği')}
            description={t('Kaldırıcı başlatılmadan önce uygulamanın Uninstall kayıt girdisini karantinaya yedekler.')}
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.backupRegistryBeforeUninstall}
              onChange={(event) => update({ backupRegistryBeforeUninstall: event.target.checked })}
              aria-label={t('Kaldırma öncesi kayıt defteri yedeği al')}
            />
          </SettingRow>
          <SettingRow
            title={t('Silinen öğeleri karantinaya gönder')}
            description={t('Kapalıysa onaylanan temizlik kalıcıdır ve geri alınamaz.')}
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.preferQuarantine}
              onChange={(event) => update({ preferQuarantine: event.target.checked })}
              aria-label={t('Temizlenen öğeleri karantinaya gönder')}
            />
          </SettingRow>
          <SettingRow title={t('Karantina saklama süresi')} description={t('Eski kayıtlar otomatik silinmez; Karantina sayfasından istenince temizlenir.')}>
            <select
              className="settings-control"
              value={settings.quarantineRetentionDays}
              onChange={(event) =>
                update({ quarantineRetentionDays: Number(event.target.value) as AppSettings['quarantineRetentionDays'] })
              }
            >
              <option value={0}>{t('Süresiz')}</option>
              <option value={30}>30 {t('gün')}</option>
              <option value={90}>90 {t('gün')}</option>
            </select>
          </SettingRow>
        </article>

        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">↻</span>
            <div>
              <h2>{t('Güncellemeler')}</h2>
              <p>{t('Discans güncellemelerini GitHub Releases üzerinden denetleyin.')}</p>
            </div>
          </div>
          <SettingRow
            title={t('Güncellemeleri otomatik denetle')}
            description={t('Uygulama açıldıktan 10 saniye sonra ve altı saatte bir güncelleme aranır.')}
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.checkForUpdatesAutomatically}
              onChange={(event) => update({ checkForUpdatesAutomatically: event.target.checked })}
              aria-label={t('Güncellemeleri otomatik denetle')}
            />
          </SettingRow>
          <p className="mt-4 text-sm text-muted" role="status" aria-live="polite">
            {updateStatusLabel}
          </p>
          <div className="settings-actions">
            <button
              className="button-secondary"
              disabled={
                !updateStatus?.supported ||
                updateStatus.phase === 'checking' ||
                updateStatus.phase === 'downloading' ||
                updateStatus.phase === 'retrying' ||
                updateStatus.phase === 'downloaded'
              }
              onClick={onCheckUpdates}
            >
              {t('Şimdi denetle')}
            </button>
          </div>
        </article>

        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">◉</span>
            <div>
              <h2>{t('Genel & Görünüm')}</h2>
              <p>{t('Pencere davranışı ve tarama önbelleği')}</p>
            </div>
          </div>
          <SettingRow title={t('Uygulama başlangıç penceresi')} description={t('Seçim hem sonraki açılışta hem hemen uygulanır.')}>
            <select
              className="settings-control"
              value={settings.windowStartupBehavior}
              onChange={(event) =>
                update({ windowStartupBehavior: event.target.value as AppSettings['windowStartupBehavior'] })
              }
            >
              <option value="normal">{t('Büyük pencere')}</option>
              <option value="maximized">{t('Büyütülmüş')}</option>
              <option value="fullscreen">{t('Tam ekran')}</option>
            </select>
          </SettingRow>
          <SettingRow title={t('Tarama önbelleği kullanımı')} description={t('Uygulamanın yerel web depolama alanı için yaklaşık kullanım.')}>
            <span className="settings-value">
              {showCacheLoading ? (
                <span className="flex items-center gap-2">
                  <span className="loading-spinner" aria-hidden="true" />
                  {t('Yükleniyor…')}
                </span>
              ) : (
                formatBytes(cacheBytes, settings.displaySizeUnit)
              )}
            </span>
          </SettingRow>
          <div className="settings-actions">
            <button className="button-secondary" disabled={busy} onClick={onClearCache}>
              {t('Tarama Önbelleğini Temizle')}
            </button>
          </div>
        </article>
      </div>
    </section>
  )
}
