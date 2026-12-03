import { t } from './i18n'

interface DesktopOnlyNoticeProps {
  moduleName: string
}

export default function DesktopOnlyNotice({ moduleName }: DesktopOnlyNoticeProps) {
  return (
    <aside
      className="mb-5 flex items-start gap-3 rounded-2xl border border-sky-300/20 bg-sky-300/5 p-4 text-sm"
      role="status"
    >
      <span
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sky-300/10 text-sky-200"
        aria-hidden="true"
      >
        i
      </span>
      <div>
        <p className="font-medium text-sky-100">
          {t('Bu özellik yalnızca masaüstü uygulamasında çalışır.')}
        </p>
        <p className="mt-1 text-sky-100/70">
          {t('{module} için güvenli Electron IPC köprüsü bu tarayıcı önizlemesinde kullanılamıyor. Disk ve klasör bilgileri yüklenmedi.', { module: t(moduleName) })}
        </p>
      </div>
    </aside>
  )
}
