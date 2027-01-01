import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import {
  createDiskStorageFolderFingerprint,
  type DiskStorageFolderEntrySample,
  type DiskStorageFolderState
} from '../shared/disk-storage-folder-state.ts'
import { mt } from './i18n.ts'

export interface DiskStorageFolderTotals {
  totalBytes: number
  fileCount: number
  folderCount: number
}

export async function probeDiskStorageFolderState(
  folderPath: string,
  totals?: DiskStorageFolderTotals
): Promise<DiskStorageFolderState> {
  let resolvedPath = path.resolve(folderPath)
  try {
    resolvedPath = await realpath(resolvedPath)
  } catch {
    // Keep the resolved path so an unavailable folder still produces a usable state.
  }

  try {
    const info = await lstat(resolvedPath)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw Object.assign(new Error(mt('Klasör değil.')), { code: 'ENOTDIR' })
    }
    const directoryEntries = await readdir(resolvedPath, { withFileTypes: true })
    const samples: DiskStorageFolderEntrySample[] = []
    let latestModifiedAt: number | null = null
    for (const entry of directoryEntries) {
      try {
        const entryInfo = await lstat(path.join(resolvedPath, entry.name))
        const type: DiskStorageFolderEntrySample['type'] = entryInfo.isSymbolicLink()
          ? 'other'
          : entryInfo.isFile()
            ? 'file'
            : entryInfo.isDirectory()
              ? 'directory'
              : 'other'
        samples.push({
          name: entry.name,
          type,
          sizeBytes: entryInfo.size,
          modifiedAt: entryInfo.mtimeMs
        })
        if (latestModifiedAt === null || entryInfo.mtimeMs > latestModifiedAt) {
          latestModifiedAt = entryInfo.mtimeMs
        }
      } catch {
        // The entry disappeared while it was inspected; the directory mtime still changes.
      }
    }
    return {
      rootPath: resolvedPath,
      totalBytes: totals?.totalBytes ?? null,
      fileCount: totals?.fileCount ?? null,
      folderCount: totals?.folderCount ?? null,
      modifiedAt: info.mtimeMs,
      topLevelEntryCount: samples.length,
      topLevelLatestModifiedAt: latestModifiedAt,
      fingerprint: createDiskStorageFolderFingerprint(resolvedPath, info.mtimeMs, samples)
    }
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'unavailable'
    return {
      rootPath: resolvedPath,
      totalBytes: totals?.totalBytes ?? null,
      fileCount: totals?.fileCount ?? null,
      folderCount: totals?.folderCount ?? null,
      modifiedAt: null,
      topLevelEntryCount: 0,
      topLevelLatestModifiedAt: null,
      fingerprint: `unavailable:${code}`
    }
  }
}
