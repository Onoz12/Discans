import type { ListSortOrder } from './app-settings.ts'

export interface SortableListItem {
  name: string
  sizeBytes: number | null
}

function getKnownSize(item: SortableListItem): number | null {
  return item.sizeBytes !== null && Number.isFinite(item.sizeBytes) && item.sizeBytes > 0
    ? item.sizeBytes
    : null
}

function compareNames(left: SortableListItem, right: SortableListItem): number {
  return left.name.localeCompare(right.name, 'tr', { sensitivity: 'base' })
}

export function sortListItems<T extends SortableListItem>(
  items: readonly T[],
  order: ListSortOrder
): T[] {
  return [...items].sort((left, right) => {
    const leftSize = getKnownSize(left)
    const rightSize = getKnownSize(right)
    const leftKnown = leftSize !== null
    const rightKnown = rightSize !== null
    if (leftKnown !== rightKnown) return leftKnown ? -1 : 1

    if (order === 'size-desc' || order === 'size-asc') {
      if (leftSize !== null && rightSize !== null && leftSize !== rightSize) {
        return order === 'size-desc'
          ? rightSize - leftSize
          : leftSize - rightSize
      }
      return compareNames(left, right)
    }

    const nameOrder = compareNames(left, right)
    return order === 'name-desc' ? -nameOrder : nameOrder
  })
}
