import type { ListSortOrder } from '../../shared/app-settings'
import { t } from './i18n'

export default function ListSortControl({
  value,
  onChange
}: {
  value: ListSortOrder
  onChange: (value: ListSortOrder) => void
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted">
      <span>{t('Sıralama')}</span>
      <select
        className="min-h-9 rounded-lg border border-white/10 bg-panel px-2 text-ink"
        value={value}
        aria-label={t('Sıralama')}
        onChange={(event) => onChange(event.target.value as ListSortOrder)}
      >
        <option value="size-desc">{t('Boyut (büyükten küçüğe)')}</option>
        <option value="size-asc">{t('Boyut (küçükten büyüğe)')}</option>
        <option value="name-asc">{t('Ad (A-Z)')}</option>
        <option value="name-desc">{t('Ad (Z-A)')}</option>
      </select>
    </label>
  )
}
