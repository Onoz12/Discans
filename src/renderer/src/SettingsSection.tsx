import { useEffect, useState, type ReactNode } from 'react'
import type { AppSettings } from '../../shared/app-settings'

function formatBytes(bytes: number | null, unit: 'auto' | 'gb' | 'mb'): string {
  if (bytes === null) return 'Kullanım bilgisi alınamıyor'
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
  busy,
  onUpdate,
  onClearCache
}: {
  settings: AppSettings
  cacheBytes: number | null
  busy: boolean
  onUpdate: (settings: AppSettings) => void
  onClearCache: () => void
}) {
  const [excludedText, setExcludedText] = useState(settings.excludedFolders.join('\n'))
  const [minimumBoxPercent, setMinimumBoxPercent] = useState(settings.treemapMinBoxPercent)
  useEffect(() => setExcludedText(settings.excludedFolders.join('\n')), [settings.excludedFolders])
  useEffect(() => setMinimumBoxPercent(settings.treemapMinBoxPercent), [settings.treemapMinBoxPercent])

  function update(patch: Partial<AppSettings>) {
    onUpdate({ ...settings, ...patch })
  }

  return (
    <section className="settings-page">
      <p className="mb-2 text-sm font-medium uppercase tracking-[0.2em] text-accent">Tercihler</p>
      <h1 className="text-4xl font-semibold tracking-tight">Ayarlar</h1>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-muted">
        Tarama görünümünü, uygulama kaldırma güvenliğini ve açılış davranışını kişiselleştirin.
      </p>

      <div className="settings-grid mt-6">
        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">▦</span>
            <div>
              <h2>Tarama &amp; Performans</h2>
              <p>Disk boyutlarının gösterimi ve tarama kapsamı</p>
            </div>
          </div>
          <SettingRow title="Varsayılan boyut birimi" description="Otomatik birim veya sabit GB / MB gösterimi.">
            <select
              className="settings-control"
              value={settings.displaySizeUnit}
              onChange={(event) => update({ displaySizeUnit: event.target.value as AppSettings['displaySizeUnit'] })}
            >
              <option value="auto">Otomatik</option>
              <option value="gb">GB</option>
              <option value="mb">MB</option>
            </select>
          </SettingRow>
          <SettingRow title="Boyut hesabı" description="Mantıksal dosya boyutu veya diskte ayrılan alan.">
            <select
              className="settings-control"
              value={settings.displaySizeBasis}
              onChange={(event) => update({ displaySizeBasis: event.target.value as AppSettings['displaySizeBasis'] })}
            >
              <option value="logical">Mantıksal boyut</option>
              <option value="allocated">Ayrılmış alan</option>
            </select>
          </SettingRow>
          <SettingRow
            title="Gizli / sistem öğelerini dahil et"
            description="Nokta ile başlayan gizli öğeleri ve korumalı Windows klasörlerini tarar; erişim kısıtları yine uygulanır."
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.includeHiddenSystem}
              onChange={(event) => update({ includeHiddenSystem: event.target.checked })}
              aria-label="Gizli ve sistem öğelerini dahil et"
            />
          </SettingRow>
          <SettingRow title="Maksimum tarama derinliği" description="0 seçeneği sınırsız derinlikte tarar.">
            <select
              className="settings-control"
              value={settings.scanDepthLimit}
              onChange={(event) => update({ scanDepthLimit: Number(event.target.value) })}
            >
              <option value={0}>Sınırsız</option>
              <option value={8}>8 seviye</option>
              <option value={16}>16 seviye</option>
              <option value={32}>32 seviye</option>
            </select>
          </SettingRow>
          <SettingRow title="Treemap minimum kutu eşiği" description="Yüzde eşiğini artırmak küçük kutuları azaltır ve görünümü sadeleştirir.">
            <div className="settings-range">
              <input
                type="range"
                min="0.05"
                max="5"
                step="0.05"
                value={minimumBoxPercent}
                aria-label="Treemap minimum kutu eşiği"
                onChange={(event) => setMinimumBoxPercent(Number(event.target.value))}
                onPointerUp={() => update({ treemapMinBoxPercent: minimumBoxPercent })}
                onKeyUp={() => update({ treemapMinBoxPercent: minimumBoxPercent })}
              />
              <span>{minimumBoxPercent.toFixed(2)}%</span>
            </div>
          </SettingRow>
          <div className="settings-row settings-row-stacked">
            <div>
              <h3 className="text-sm font-semibold">Hariç tutulan klasörler</h3>
              <p className="mt-1 text-xs leading-5 text-muted">Her satıra tam yol veya klasör adı yazın.</p>
            </div>
            <textarea
              className="settings-textarea"
              rows={4}
              value={excludedText}
              onChange={(event) => setExcludedText(event.target.value)}
              placeholder={'C:\\Games\\Archive\nnode_modules'}
              aria-label="Hariç tutulan klasör listesi"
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
              Hariç tutma listesini kaydet
            </button>
          </div>
          <SettingRow title="Tarama tamamlanma bildirimi" description="Tamamlandığında masaüstü bildirimi ve kısa sistem sesi.">
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.notifyScanComplete}
              onChange={(event) => update({ notifyScanComplete: event.target.checked })}
              aria-label="Tarama tamamlanma bildirimlerini etkinleştir"
            />
          </SettingRow>
        </article>

        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">↻</span>
            <div>
              <h2>Kaldırma &amp; Kalıntı Temizliği</h2>
              <p>Geri alınabilir ve kontrollü temizlik ayarları</p>
            </div>
          </div>
          <SettingRow title="Varsayılan kalıntı tarama derinliği" description="Her taramada daha sonra değiştirilebilir.">
            <select
              className="settings-control"
              value={settings.defaultLeftoverScanDepth}
              onChange={(event) =>
                update({
                  defaultLeftoverScanDepth: event.target.value as AppSettings['defaultLeftoverScanDepth']
                })
              }
            >
              <option value="safe">Güvenli</option>
              <option value="medium">Orta</option>
              <option value="advanced">Gelişmiş</option>
            </select>
          </SettingRow>
          <SettingRow
            title="Kaldırma öncesi kayıt defteri yedeği"
            description="Kaldırıcı başlatılmadan önce uygulamanın Uninstall kayıt girdisini karantinaya yedekler."
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.backupRegistryBeforeUninstall}
              onChange={(event) => update({ backupRegistryBeforeUninstall: event.target.checked })}
              aria-label="Kaldırma öncesi kayıt defteri yedeği al"
            />
          </SettingRow>
          <SettingRow
            title="Silinen öğeleri karantinaya gönder"
            description="Kapalıysa onaylanan temizlik kalıcıdır ve geri alınamaz."
          >
            <input
              className="settings-toggle"
              type="checkbox"
              checked={settings.preferQuarantine}
              onChange={(event) => update({ preferQuarantine: event.target.checked })}
              aria-label="Temizlenen öğeleri karantinaya gönder"
            />
          </SettingRow>
          <SettingRow title="Karantina saklama süresi" description="Eski kayıtlar otomatik silinmez; Karantina sayfasından istenince temizlenir.">
            <select
              className="settings-control"
              value={settings.quarantineRetentionDays}
              onChange={(event) =>
                update({ quarantineRetentionDays: Number(event.target.value) as AppSettings['quarantineRetentionDays'] })
              }
            >
              <option value={0}>Süresiz</option>
              <option value={30}>30 gün</option>
              <option value={90}>90 gün</option>
            </select>
          </SettingRow>
        </article>

        <article className="settings-card">
          <div className="settings-card-heading">
            <span className="settings-icon" aria-hidden="true">◉</span>
            <div>
              <h2>Genel &amp; Görünüm</h2>
              <p>Pencere davranışı ve tarama önbelleği</p>
            </div>
          </div>
          <SettingRow title="Uygulama başlangıç penceresi" description="Seçim hem sonraki açılışta hem hemen uygulanır.">
            <select
              className="settings-control"
              value={settings.windowStartupBehavior}
              onChange={(event) =>
                update({ windowStartupBehavior: event.target.value as AppSettings['windowStartupBehavior'] })
              }
            >
              <option value="normal">Büyük pencere</option>
              <option value="maximized">Büyütülmüş</option>
              <option value="fullscreen">Tam ekran</option>
            </select>
          </SettingRow>
          <SettingRow title="Tarama önbelleği kullanımı" description="Uygulamanın yerel web depolama alanı için yaklaşık kullanım.">
            <span className="settings-value">
              {formatBytes(cacheBytes, settings.displaySizeUnit)}
            </span>
          </SettingRow>
          <div className="settings-actions">
            <button className="button-secondary" disabled={busy} onClick={onClearCache}>
              Tarama Önbelleğini Temizle
            </button>
          </div>
        </article>
      </div>
    </section>
  )
}
