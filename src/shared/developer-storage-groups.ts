import type {
  DeveloperItemKind,
  DeveloperItemSafety,
  DeveloperStorageItem
} from './disk-storage-analyzer'

export interface DeveloperStorageGroup {
  id: string
  name: string
  path: null
  kind: DeveloperItemKind
  safety: DeveloperItemSafety
  toolName: string
  reasonKey: string
  folderCount: number
  sizeBytes: number
  allocatedSizeBytes: number
  items: DeveloperStorageItem[]
}

function normalizeGroupPath(value: string): string {
  return value.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

export function groupDeveloperStorageItems(
  items: readonly DeveloperStorageItem[]
): DeveloperStorageGroup[] {
  const groups = new Map<string, DeveloperStorageGroup>()
  const seenPaths = new Set<string>()
  for (const item of items) {
    const normalizedPath = normalizeGroupPath(item.path)
    if (!normalizedPath || seenPaths.has(normalizedPath)) continue
    seenPaths.add(normalizedPath)
    const toolKey = item.toolName.toLocaleLowerCase('en-US')
    const key = `${item.kind}|${item.safety}|${toolKey}|${item.reasonKey}`
    let group = groups.get(key)
    if (!group) {
      group = {
        id: `dev-group:${key}`,
        name: item.toolName,
        path: null,
        kind: item.kind,
        safety: item.safety,
        toolName: item.toolName,
        reasonKey: item.reasonKey,
        folderCount: 0,
        sizeBytes: 0,
        allocatedSizeBytes: 0,
        items: []
      }
      groups.set(key, group)
    }
    group.items.push(item)
    group.folderCount += 1
    group.sizeBytes += item.sizeBytes
    group.allocatedSizeBytes += item.allocatedSizeBytes ?? item.sizeBytes
  }
  const sortedGroups = [...groups.values()]
  for (const group of sortedGroups) {
    group.items.sort(
      (left, right) => right.sizeBytes - left.sizeBytes || left.path.localeCompare(right.path)
    )
  }
  sortedGroups.sort(
    (left, right) =>
      right.sizeBytes - left.sizeBytes || left.toolName.localeCompare(right.toolName)
  )
  return sortedGroups
}
