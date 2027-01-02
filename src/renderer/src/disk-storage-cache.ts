import type {
  DiskStorageBaseline,
  DiskStorageScanSummary,
  DiskStorageResult
} from '../../shared/disk-storage-analyzer'
import type { DiskStorageFolderState } from '../../shared/disk-storage-folder-state'
import { t } from './i18n'

export interface LocalRemovalUpdate {
  itemName: string
  itemCount: number
  sizeBytes: number
  action: 'quarantined' | 'deleted'
  updatedAt: number
}

export interface CachedDiskSnapshot {
  result: DiskStorageResult
  fileSummaries: DiskStorageScanSummary['fileSummaries']
  modFolders: DiskStorageScanSummary['modFolders']
  cachedAt: number
  scannedAt?: number
  folderState?: DiskStorageFolderState
  isStale?: boolean
  lastLocalUpdate?: LocalRemovalUpdate
  previousBaseline?: DiskStorageBaseline
}

const DATABASE_NAME = 'discans-cache'
const OBJECT_STORE_NAME = 'disk-scans'
const DATABASE_VERSION = 1

function openCacheDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error(t('IndexedDB bu ortamda kullanılamıyor.')))
      return
    }

    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(OBJECT_STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error(t('Tarama önbelleği açılamadı.')))
    request.onblocked = () => reject(new Error(t('Tarama önbelleği başka bir bağlantı tarafından kilitlendi.')))
  })
}

export async function loadDiskStorageSnapshot(key: string): Promise<CachedDiskSnapshot | null> {
  const database = await openCacheDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(OBJECT_STORE_NAME, 'readonly')
      const request = transaction.objectStore(OBJECT_STORE_NAME).get(key)
      request.onsuccess = () => resolve((request.result as CachedDiskSnapshot | undefined) ?? null)
      request.onerror = () => reject(request.error ?? new Error(t('Tarama önbelleği okunamadı.')))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error(t('Tarama önbelleği okuma işlemi iptal edildi.')))
    })
  } finally {
    database.close()
  }
}

export async function saveDiskStorageSnapshot(
  key: string,
  snapshot: CachedDiskSnapshot
): Promise<void> {
  const database = await openCacheDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(OBJECT_STORE_NAME, 'readwrite')
      transaction.objectStore(OBJECT_STORE_NAME).put(snapshot, key)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error(t('Tarama önbelleği kaydedilemedi.')))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error(t('Tarama önbelleği kaydetme işlemi iptal edildi.')))
    })
  } finally {
    database.close()
  }
}

export async function clearDiskStorageCache(): Promise<void> {
  let database: IDBDatabase | undefined
  let databaseError: unknown
  try {
    database = await openCacheDatabase()
    await new Promise<void>((resolve, reject) => {
      const transaction = database?.transaction(OBJECT_STORE_NAME, 'readwrite')
      if (!transaction) {
        reject(new Error(t('Tarama önbelleği temizleme işlemi başlatılamadı.')))
        return
      }
      transaction.objectStore(OBJECT_STORE_NAME).clear()
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error(t('Tarama önbelleği temizlenemedi.')))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error(t('Tarama önbelleği temizleme işlemi iptal edildi.')))
    })
  } catch (error) {
    databaseError = error
  } finally {
    database?.close()
  }

  const legacyKeys: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key?.startsWith('discans:last-disk-scan:')) legacyKeys.push(key)
  }
  for (const key of legacyKeys) localStorage.removeItem(key)
  if (databaseError) throw databaseError
}

export async function estimateDiskStorageCacheBytes(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate()
    return typeof estimate?.usage === 'number' ? estimate.usage : null
  } catch {
    return null
  }
}
