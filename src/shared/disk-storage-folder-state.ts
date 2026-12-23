export interface DiskStorageFolderState {
  rootPath: string
  totalBytes: number | null
  fileCount: number | null
  folderCount: number | null
  modifiedAt: number | null
  topLevelEntryCount: number
  topLevelLatestModifiedAt: number | null
  fingerprint: string
}

export interface DiskStorageFolderEntrySample {
  name: string
  type: 'file' | 'directory' | 'other'
  sizeBytes: number
  modifiedAt: number
}

export function createDiskStorageFolderFingerprint(
  rootPath: string,
  modifiedAt: number | null,
  entries: readonly DiskStorageFolderEntrySample[]
): string {
  const sortedEntries = [...entries].sort((left, right) =>
    left.name.localeCompare(right.name, 'en-US')
  )
  const payload = [
    rootPath.replace(/[\\/]+$/, '').toLocaleLowerCase('en-US'),
    modifiedAt === null ? 'none' : Math.round(modifiedAt),
    ...sortedEntries.map((entry) =>
      [
        entry.name.toLocaleLowerCase('en-US'),
        entry.type,
        entry.sizeBytes,
        Math.round(entry.modifiedAt)
      ].join(':')
    )
  ].join('|')
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < payload.length; index += 1) {
    const code = payload.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ (code + index), 0x85ebca6b)
  }
  return `${(first >>> 0).toString(16)}-${(second >>> 0).toString(16)}-${sortedEntries.length}`
}

export function hasDiskStorageFolderStateChanged(
  saved: DiskStorageFolderState,
  current: DiskStorageFolderState
): boolean {
  if (
    saved.rootPath.replace(/[\\/]+$/, '').toLocaleLowerCase('en-US') !==
    current.rootPath.replace(/[\\/]+$/, '').toLocaleLowerCase('en-US')
  ) {
    return true
  }
  return saved.fingerprint !== current.fingerprint || saved.modifiedAt !== current.modifiedAt
}
