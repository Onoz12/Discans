import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { inspect, promisify } from 'node:util'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  Notification,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import type { TempCleanResult, TempScanResult } from '../shared/quick-cleaner'
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../shared/app-settings'
import type { FeedbackIssuePayload } from '../shared/feedback'
import {
  createGitHubIssueUrl,
  GITHUB_ISSUE_URL,
  MAX_GITHUB_ISSUE_URL_LENGTH,
  maskWindowsUsernames
} from '../shared/feedback-report'
import type {
  DiskStorageNode,
  DiskStorageNodeRecord,
  DiskStorageProgress,
  DiskStorageScanSummary,
  StorageCategory,
  StorageCategoryFileSummaries
} from '../shared/disk-storage-analyzer'
import type {
  NativeContextMenuLabels,
  NativeContextMenuAction,
  NativeContextMenuTarget,
  RemoveCategoryItemAction
} from '../shared/native-context-menu'
import { classifyStorageInventory, filterLargeFiles } from '../shared/disk-storage-analyzer'
import {
  listDiskStorageLocations,
  readDriveSpace,
  scanDiskStorage
} from './disk-storage-analyzer'
import { probeDiskStorageFolderState } from './folder-state'
import { isTemporaryFilePath } from './quick-cleaner'
import {
  cleanSafeCaches,
  scanSafeCaches
} from './cache-cleaner'
import { findDuplicateFiles } from './duplicate-files'
import { classifyStorageInWorker } from './storage-classification'
import { isProtectedPath } from './protected-paths'
import { isKnownScanPath, normalizeWindowsPath } from './native-context-menu-paths'
import {
  migrateDirectory,
  MigrationCancelledError,
  recoverInterruptedMigration,
  scanInterruptedMigrations
} from './migrator-service'
import type { MigrationProgress, MigrationRequest } from '../shared/migrator'
import {
  clearRecycleBin,
  estimateRecycleBinBytes,
  quarantineItems,
  restoreQuarantineRecord,
  listQuarantineRecords,
  permanentlyDeleteQuarantineRecord,
  cleanExpiredQuarantineRecords,
  clearQuarantineRecords
} from './recycle-bin-service'
import { loadAppSettings, saveAppSettings } from './app-settings-store'
import { initializeAutoUpdater, type AutoUpdaterController } from './auto-updater'
import {
  cleanApplicationLeftovers,
  getInstalledApplicationIcon,
  launchApplicationUninstaller,
  listInstalledApplications,
  openApplicationInstallLocation,
  scanApplicationLeftovers,
  undoApplicationLeftoverCleanup,
  scanOrphanLeftovers,
  cleanOrphanLeftovers,
  undoOrphanCleanup,
  getKnownInstalledApplication
} from './uninstaller'
import { errorLog } from './error-log'
import {
  assertDiscansTestPath,
  getDiscansTestRoot,
  recordDiscansTestEvent,
  setDiscansTestScopeEnabled
} from './discans-test-scope.ts'
import { isLocale, resolveLocaleFromTag } from '../shared/locale.ts'
import { mt, setMainLocale } from './i18n.ts'
setDiscansTestScopeEnabled(!app.isPackaged)

const execFileAsync = promisify(execFile)
const RECENT_FILE_AGE_MS = 24 * 60 * 60 * 1000
const PREVIEW_LIMIT = 8
const DISK_SCAN_CHUNK_SIZE = 8192
const DISK_SCAN_YIELD_INTERVAL = 5_000
const DISK_PROGRESS_SEND_INTERVAL_MS = 400
const FEEDBACK_LABELS = new Set(['bug', 'enhancement', 'feedback'])

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function formatLogArguments(args: unknown[]): string {
  return args
    .map((value) => {
      if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`
      if (typeof value === 'string') return value
      return inspect(value, { depth: 3, maxArrayLength: 30, maxStringLength: 2000 })
    })
    .join(' ')
    .slice(0, 12_000)
}

function installErrorCapture(): void {
  const originalError = console.error.bind(console)
  const originalWarn = console.warn.bind(console)
  console.error = (...args: unknown[]) => {
    errorLog.add('error', 'console.error', formatLogArguments(args))
    originalError(...args)
  }
  console.warn = (...args: unknown[]) => {
    errorLog.add('warning', 'console.warn', formatLogArguments(args))
    originalWarn(...args)
  }

  process.on('uncaughtExceptionMonitor', (error, origin) => {
    errorLog.add('error', `uncaught exception (${origin})`, formatLogArguments([error]))
  })
}

installErrorCapture()

function registerInvokeHandler(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    try {
      return await handler(event, ...args)
    } catch (error) {
      errorLog.add('error', `ipc:${channel}`, formatLogArguments([error]))
      throw error
    }
  })
}

function formatByteEstimate(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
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

interface ScannedFile {
  absolutePath: string
  size: number
  modifiedAt: number
}

interface TempScanSnapshot {
  root: string
  files: ScannedFile[]
}

let currentSnapshot: { id: string; scan: TempScanSnapshot } | undefined
let migrationRunning = false
let migrationCancelled = false
let diskScanRunning = false
let diskScanPaused = false
let diskScanCancelled = false
let activeScanOperations = 0
const leftoverScanCancellations = new Map<string, () => void>()
let mainWindow: BrowserWindow | undefined
let autoUpdaterController: AutoUpdaterController | undefined
let appSettings: AppSettings = DEFAULT_APP_SETTINGS
let diskScanCache:
  | { scanId: string; summary: DiskStorageScanSummary; nodes: DiskStorageNode[] }
  | undefined
let latestDiskScanPaths:
  | { scanId: string; paths: Set<string> }
  | undefined
let latestDiskScanFiles:
  | { scanId: string; files: Array<{ path: string; sizeBytes: number }> }
  | undefined

function notifyDiskScan(status: 'completed' | 'cancelled' | 'failed'): void {
  if (!appSettings.notifyScanComplete) return
  const body =
    status === 'completed'
      ? mt('Disk taraması tamamlandı.')
      : status === 'cancelled'
        ? mt('Disk taraması durduruldu.')
        : mt('Disk taraması tamamlanamadı.')

  try {
    if (Notification.isSupported()) {
      new Notification({ title: 'Discans', body, silent: true }).show()
    } else {
      console.warn('Bu sistem masaüstü bildirimlerini desteklemiyor.')
    }
  } catch (error) {
    console.warn('Disk taraması bildirimi gösterilemedi.', error)
  }

  if (process.platform === 'win32') {
    void execFileAsync(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[System.Media.SystemSounds]::Asterisk.Play()'
      ],
      { timeout: 5000, windowsHide: true }
    ).catch((error: unknown) => {
      console.warn('Disk taraması tamamlanma sesi çalınamadı.', error)
    })
  }
}

function createFileSummaries(): StorageCategoryFileSummaries {
  const createSummary = () => ({ count: 0, largeFileBytes: 0, topFiles: [] })
  return {
    game: createSummary(),
    application: createSummary(),
    microsoft: createSummary(),
    'mod-tool': createSummary(),
    developer: createSummary(),
    document: createSummary(),
    media: createSummary(),
    other: createSummary()
  }
}

function recordLargestFile(
  files: StorageCategoryFileSummaries[StorageCategory]['topFiles'],
  node: DiskStorageNode
): void {
  const index = files.findIndex(
    (file) =>
      node.sizeBytes > file.sizeBytes ||
      (node.sizeBytes === file.sizeBytes && node.name.localeCompare(file.name) < 0)
  )
  if (index === -1) {
    if (files.length < 4) {
      files.push({ name: node.name, path: node.path, sizeBytes: node.sizeBytes, category: node.category })
    }
    return
  }
  files.splice(index, 0, {
    name: node.name,
    path: node.path,
    sizeBytes: node.sizeBytes,
    category: node.category
  })
  if (files.length > 4) files.pop()
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function scanTemp(folderPath: unknown): Promise<TempScanResult> {
  if (typeof folderPath !== 'string' || folderPath.trim() === '') {
    throw new Error(mt('Geçici dosya taraması için geçerli bir klasör yolu gerekli.'))
  }
  const testRoot = getDiscansTestRoot()
  let requestedRoot: string
  if (testRoot) {
    const resolvedFolder = await assertDiscansTestPath(
      folderPath,
      mt('Geçici dosya tarama yolu'),
      testRoot,
      true
    )
    requestedRoot = resolvedFolder === testRoot ? path.join(testRoot, 'Temp') : resolvedFolder
  } else {
    requestedRoot = path.resolve(folderPath)
  }
  const root = await realpath(requestedRoot)
  if (testRoot) await assertDiscansTestPath(root, mt('Geçici dosya tarama yolu'), testRoot)
  const rootInfo = await lstat(root)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error(mt('Kullanıcı geçici dosya klasörü güvenli bir dizin değil.'))
  }

  const pendingDirectories = [root]
  const files: ScannedFile[] = []
  let skippedCount = 0
  const cutoff = Date.now() - RECENT_FILE_AGE_MS

  while (pendingDirectories.length > 0) {
    const directory = pendingDirectories.pop()
    if (!directory) continue

    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      skippedCount += 1
      continue
    }

    for (const entry of entries) {
      const absolutePath = path.resolve(directory, entry.name)
      if (!isWithinRoot(root, absolutePath) || entry.isSymbolicLink()) {
        skippedCount += 1
        continue
      }

      if (entry.isDirectory()) {
        pendingDirectories.push(absolutePath)
        continue
      }

      if (!entry.isFile()) {
        skippedCount += 1
        continue
      }

      try {
        const info = await lstat(absolutePath)
        if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs > cutoff) {
          skippedCount += 1
          continue
        }
        if (!isTemporaryFilePath(path.relative(root, absolutePath))) {
          continue
        }
        files.push({
          absolutePath,
          size: info.size,
          modifiedAt: info.mtimeMs
        })
      } catch {
        skippedCount += 1
      }
    }
  }

  const scanId = randomUUID()
  currentSnapshot = { id: scanId, scan: { root, files } }

  return {
    scanId,
    rootPath: root,
    fileCount: files.length,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
    skippedCount,
    preview: files.slice(0, PREVIEW_LIMIT).map((file) => ({
      name: path.basename(file.absolutePath),
      size: file.size,
      modifiedAt: file.modifiedAt
    }))
  }
}

async function cleanTemp(scanId: unknown, window: BrowserWindow): Promise<TempCleanResult> {
  if (typeof scanId !== 'string' || !currentSnapshot || scanId !== currentSnapshot.id) {
    throw new Error(mt('Tarama sonucu geçersiz veya süresi dolmuş. Lütfen yeniden tarayın.'))
  }

  const { root, files } = currentSnapshot.scan
  const totalBytes = files.reduce((total, file) => total + file.size, 0)
  const useQuarantine = appSettings.preferQuarantine
  const confirmation = getDiscansTestRoot()
    ? { response: 0 }
    : await dialog.showMessageBox(window, {
    type: 'warning',
    title: mt('Geçici dosyaları temizle'),
    message: mt('{count} dosya silinecek.', { count: files.length }),
    detail: mt('Yaklaşık boyut: {size}. Son 24 saatte değiştirilen dosyalar ve klasörler korunur. {modeDetail}', {
      size: formatByteEstimate(totalBytes),
      modeDetail: useQuarantine
        ? mt('Dosyalar karantinaya alınır ve geri yüklenebilir.')
        : mt('Karantina kapalı olduğu için dosyalar kalıcı olarak silinir ve geri alınamaz.')
    }),
    buttons: [useQuarantine ? mt('Karantinaya Al') : mt('Kalıcı Olarak Sil'), mt('Vazgeç')],
    defaultId: 1,
    cancelId: 1,
    noLink: true
      })

  if (confirmation.response !== 0) {
    return { status: 'cancelled', deletedFiles: 0, deletedBytes: 0, skippedFiles: 0 }
  }

  let deletedFiles = 0
  let deletedBytes = 0
  let skippedFiles = 0
  const itemsToQuarantine: Array<{ path: string; type: 'file' }> = []

  for (const file of files) {
    if (!isWithinRoot(root, file.absolutePath)) {
      skippedFiles += 1
      continue
    }

    try {
      const currentRoot = await realpath(root)
      const resolvedPath = await realpath(file.absolutePath)
      if (path.relative(root, currentRoot) !== '' || !isWithinRoot(root, resolvedPath)) {
        skippedFiles += 1
        continue
      }

      const info = await lstat(file.absolutePath)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size !== file.size ||
        info.mtimeMs !== file.modifiedAt
      ) {
        skippedFiles += 1
        continue
      }
      itemsToQuarantine.push({ path: file.absolutePath, type: 'file' })
    } catch {
      skippedFiles += 1
    }
  }

  currentSnapshot = undefined
  if (itemsToQuarantine.length === 0) {
    return { status: 'completed', deletedFiles: 0, deletedBytes: 0, skippedFiles }
  }
  if (!useQuarantine) {
    const removedPaths: string[] = []
    for (const item of itemsToQuarantine) {
      try {
        await rm(item.path, { force: false })
        deletedFiles += 1
        deletedBytes += files.find((file) => file.absolutePath === item.path)?.size ?? 0
        removedPaths.push(item.path)
        invalidateKnownScanPath(item.path)
      } catch {
        skippedFiles += 1
      }
    }
    return { status: 'completed', deletedFiles, deletedBytes, skippedFiles, removedPaths }
  }
  try {
    const record = await quarantineItems(itemsToQuarantine)
    const removedPaths = record.entries.map((entry) => entry.originalPath)
    for (const removedPath of removedPaths) invalidateKnownScanPath(removedPath)
    deletedFiles = record.entries.length
    deletedBytes = record.entries.reduce((total, entry) => {
      const file = files.find((item) => item.absolutePath === entry.originalPath)
      return total + (file?.size ?? 0)
    }, 0)
    return {
      status: 'completed',
      deletedFiles,
      deletedBytes,
      skippedFiles,
      undoId: record.id,
      removedPaths
    }
  } catch (error) {
    throw new Error(
      mt('Geçici dosyalar güvenli karantinaya alınamadı: {error}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen hata.')
      })
    )
  }
}

async function undoTempCleanup(undoId: unknown): Promise<TempCleanResult> {
  if (typeof undoId !== 'string') throw new Error(mt('Geri alma kaydı geçersiz.'))
  const result = await restoreQuarantineRecord(undoId)
  return {
    status: 'completed',
    deletedFiles: 0,
    deletedBytes: 0,
    skippedFiles: result.failures.length,
    restoredFiles: result.restoredCount
  }
}

async function quarantineBatchScanItems(
  scanIdValue: unknown,
  pathsValue: unknown,
  window: BrowserWindow,
  labels?: NativeContextMenuLabels
): Promise<{
  status: 'cancelled' | 'quarantined'
  recordId?: string
  removedPaths: string[]
  skippedCount: number
}> {
  if (typeof scanIdValue !== 'string' || !scanIdValue.trim() || !Array.isArray(pathsValue)) {
    throw new Error(mt('Toplu karantina seçimi geçersiz.'))
  }
  const uniquePaths = [
    ...new Set(
      pathsValue.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    )
  ]
  if (uniquePaths.length === 0) {
    return { status: 'quarantined', removedPaths: [], skippedCount: 0 }
  }

  const resolvedTargets: Array<{ path: string; type: 'directory' | 'file' }> = []
  let skippedCount = 0
  for (const requestedPath of uniquePaths) {
    try {
      const item = await resolveKnownContextItem({
        kind: 'scan-item',
        path: requestedPath,
        scanId: scanIdValue
      })
      if (!item || item.isSymbolicLink || isContextItemProtected(item.path)) {
        skippedCount += 1
        continue
      }
      if (getDiscansTestRoot()) {
        await assertDiscansTestPath(item.path, mt('Kaldırılacak öğe'))
      }
      resolvedTargets.push({ path: item.path, type: item.type })
    } catch {
      skippedCount += 1
    }
  }

  if (resolvedTargets.length === 0) {
    return { status: 'quarantined', removedPaths: [], skippedCount }
  }

  const detailLines = [
    resolvedTargets
      .slice(0, 8)
      .map((entry) => entry.path)
      .join('\n')
  ]
  if (resolvedTargets.length > 8) {
    detailLines.push(`… (+${resolvedTargets.length - 8})`)
  }
  if (skippedCount > 0) {
    detailLines.push(
      mt('{skipped} öğe güvenlik veya erişim nedeniyle atlanacak.', { skipped: skippedCount })
    )
  }

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: labels?.confirmTitle ?? mt('Seçilen öğeleri karantinaya al'),
    message: mt('{count} öğe geri alınabilir şekilde karantinaya taşınacak.', {
      count: resolvedTargets.length
    }),
    detail: detailLines.join('\n\n'),
    buttons: [labels?.quarantineConfirm ?? mt('Karantinaya Al'), labels?.cancel ?? mt('Vazgeç')],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (confirmation.response !== 0) {
    return { status: 'cancelled', removedPaths: [], skippedCount }
  }

  const verifiedItems: Array<{ path: string; type: 'directory' | 'file' }> = []
  for (const candidate of resolvedTargets) {
    try {
      const current = await resolveKnownContextItem({
        kind: 'scan-item',
        path: candidate.path,
        scanId: scanIdValue
      })
      if (!current || current.isSymbolicLink || isContextItemProtected(current.path)) {
        skippedCount += 1
        continue
      }
      verifiedItems.push({ path: current.path, type: current.type })
    } catch {
      skippedCount += 1
    }
  }
  if (verifiedItems.length === 0) {
    return { status: 'quarantined', removedPaths: [], skippedCount }
  }

  const record = await quarantineItems(verifiedItems)
  const removedPaths = record.entries.map((entry) => entry.originalPath)
  for (const removedPath of removedPaths) invalidateKnownScanPath(removedPath)
  return {
    status: 'quarantined',
    recordId: record.id,
    removedPaths,
    skippedCount
  }
}

async function emptyRecycleBin(window: BrowserWindow): Promise<'completed' | 'cancelled'> {
  if (getDiscansTestRoot()) {
    throw new Error(mt('Windows Çöp Kutusu test kipinde kullanılamaz.'))
  }
  if (process.platform !== 'win32') {
    throw new Error(mt('Çöp Kutusu temizliği şu anda yalnızca Windows üzerinde destekleniyor.'))
  }

  let estimatedBytes: number | null = null
  try {
    estimatedBytes = await estimateRecycleBinBytes()
  } catch (error) {
    console.warn('Çöp Kutusu boyut tahmini alınamadı.', error)
  }
  const sizeDetail =
    estimatedBytes === null
      ? mt('Tahmini boyut hesaplanamadı.')
      : estimatedBytes === 0
        ? mt('Tahmini boyut: 0 B (Çöp Kutusu boş görünüyor).')
        : mt('Tahmini boyut: {size}.', { size: formatByteEstimate(estimatedBytes) })

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: mt('Çöp Kutusunu boşalt'),
    message: mt('Windows Çöp Kutusu kalıcı olarak boşaltılacak.'),
    detail: mt('{sizeDetail} Bu işlem geri alınamaz. Devam etmek istiyor musunuz?', { sizeDetail }),
    buttons: [mt('Çöp Kutusunu Boşalt'), mt('Vazgeç')],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })

  if (confirmation.response !== 0) return 'cancelled'

  await clearRecycleBin()
  return 'completed'
}

interface ResolvedContextItem {
  path: string
  type: 'directory' | 'file'
  sizeBytes: number | null
  isSymbolicLink: boolean
}

function parseNativeContextMenuTarget(value: unknown): NativeContextMenuTarget {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    throw new Error(mt('Bağlam menüsü hedefi geçersiz.'))
  }
  if (
    value.kind === 'scan-item' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'scanId' in value &&
    typeof value.scanId === 'string'
  ) {
    return { kind: 'scan-item', path: value.path, scanId: value.scanId }
  }
  if (
    value.kind === 'application' &&
    'appId' in value &&
    typeof value.appId === 'string'
  ) {
    return { kind: 'application', appId: value.appId }
  }
  throw new Error(mt('Bağlam menüsü hedefi geçersiz.'))
}

function readNativeContextMenuLabels(value: unknown): NativeContextMenuLabels {
  if (typeof value !== 'object' || value === null) {
    throw new Error(mt('Bağlam menüsü metinleri geçersiz.'))
  }
  const read = (key: keyof NativeContextMenuLabels): string => {
    const text = Object.getOwnPropertyDescriptor(value, key)?.value
    if (typeof text !== 'string' || !text.trim() || text.length > 160) {
      throw new Error(mt('Bağlam menüsü metinleri geçersiz.'))
    }
    return text
  }
  return {
    openLocation: read('openLocation'),
    copyPath: read('copyPath'),
    moveToDrive: read('moveToDrive'),
    quarantine: read('quarantine'),
    permanentlyDelete: read('permanentlyDelete'),
    uninstall: read('uninstall'),
    scanLeftovers: read('scanLeftovers'),
    confirmTitle: read('confirmTitle'),
    quarantineMessage: read('quarantineMessage'),
    quarantineConfirm: read('quarantineConfirm'),
    deleteMessage: read('deleteMessage'),
    deleteConfirm: read('deleteConfirm'),
    cancel: read('cancel')
  }
}

function getKnownApplication(target: NativeContextMenuTarget) {
  if (target.kind !== 'application') return null
  const application = getKnownInstalledApplication(target.appId)
  if (!application) {
    throw new Error(mt('Uygulama listesi yenilenmiş. Listeyi yenileyip tekrar deneyin.'))
  }
  return application
}

async function resolveKnownContextItem(
  target: NativeContextMenuTarget
): Promise<ResolvedContextItem | null> {
  if (process.platform !== 'win32') {
    throw new Error(mt('Bu işlem yalnızca Windows üzerinde kullanılabilir.'))
  }

  let requestedPath: string
  if (target.kind === 'scan-item') {
    if (
      !target.path.trim() ||
      target.path.length > 32_767 ||
      !path.win32.isAbsolute(target.path) ||
      !isKnownScanPath(latestDiskScanPaths, target.scanId, target.path)
    ) {
      throw new Error(mt('Yol son disk taramasındaki bilinen öğelerden biri değil.'))
    }
    requestedPath = path.win32.resolve(target.path)
  } else {
    const application = getKnownApplication(target)
    if (!application?.installLocation) return null
    if (
      application.installLocation.length > 32_767 ||
      !path.win32.isAbsolute(application.installLocation)
    ) {
      throw new Error(mt('Uygulamanın kayıtlı yükleme yolu geçersiz.'))
    }
    requestedPath = path.win32.resolve(application.installLocation)
  }

  try {
    const requestedInfo = await lstat(requestedPath)
    const resolvedPath = await realpath(requestedPath)
    if (
      target.kind === 'scan-item' &&
      !isKnownScanPath(latestDiskScanPaths, target.scanId, resolvedPath)
    ) {
      throw new Error(mt('Yolun gerçek hedefi son disk taramasındaki bilinen öğelerden biri değil.'))
    }
    const resolvedInfo = await lstat(resolvedPath)
    if (!resolvedInfo.isDirectory() && !resolvedInfo.isFile()) {
      throw new Error(mt('Yol bir dosya veya klasör değil.'))
    }
    return {
      path: resolvedPath,
      type: resolvedInfo.isDirectory() ? 'directory' : 'file',
      sizeBytes: resolvedInfo.isFile() ? resolvedInfo.size : null,
      isSymbolicLink: requestedInfo.isSymbolicLink()
    }
  } catch (error) {
    throw new Error(
      mt('Dosya veya klasör doğrulanamadı: {error}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen dosya sistemi hatası.')
      })
    )
  }
}

function isContextItemProtected(resolvedPath: string): boolean {
  const driveRoot = path.win32.parse(resolvedPath).root
  const localAppData =
    process.env.LOCALAPPDATA ||
    process.env.APPDATA ||
    path.join(os.homedir(), 'AppData', 'Local')
  const systemRoot = process.env.SystemRoot || path.win32.join(driveRoot, 'Windows')
  const systemDrive = path.win32.parse(systemRoot).root || driveRoot
  return isProtectedPath(resolvedPath, {
    systemRoot,
    userData: app.getPath('userData'),
    quarantineRoot: path.join(localAppData, 'Discans', 'Quarantine'),
    userProfile: process.env.USERPROFILE || os.homedir(),
    programFiles: [
      process.env.ProgramFiles || path.win32.join(systemDrive, 'Program Files'),
      process.env['ProgramFiles(x86)'] ||
        path.win32.join(systemDrive, 'Program Files (x86)')
    ],
    programData: process.env.ProgramData || path.win32.join(systemDrive, 'ProgramData')
  })
}

function invalidateKnownScanPath(targetPath: string): void {
  const pathKey = normalizeWindowsPath(targetPath)
  const descendantPrefix = pathKey.endsWith('\\') ? pathKey : `${pathKey}\\`
  if (latestDiskScanPaths) {
    for (const knownPath of latestDiskScanPaths.paths) {
      if (knownPath === pathKey || knownPath.startsWith(descendantPrefix)) {
        latestDiskScanPaths.paths.delete(knownPath)
      }
    }
  }
  if (latestDiskScanFiles) {
    latestDiskScanFiles.files = latestDiskScanFiles.files.filter((file) => {
      const fileKey = normalizeWindowsPath(file.path)
      return fileKey !== pathKey && !fileKey.startsWith(descendantPrefix)
    })
  }
}

async function openDiskItemInExplorer(targetValue: unknown): Promise<void> {
  const target = parseNativeContextMenuTarget(targetValue)
  const item = await resolveKnownContextItem(target)
  if (!item) throw new Error(mt('Bu uygulama için yükleme yolu kayıtlı değil.'))
  shell.showItemInFolder(item.path)
}

async function copyKnownContextPath(targetValue: unknown): Promise<void> {
  const target = parseNativeContextMenuTarget(targetValue)
  const item = await resolveKnownContextItem(target)
  if (!item) throw new Error(mt('Bu uygulama için yükleme yolu kayıtlı değil.'))
  clipboard.writeText(item.path)
}

function getLargeFileExcludedRoots(): string[] {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const systemDrive = path.parse(systemRoot).root || 'C:\\'
  return [
    systemRoot,
    process.env.ProgramFiles || path.join(systemDrive, 'Program Files'),
    process.env['ProgramFiles(x86)'] || path.join(systemDrive, 'Program Files (x86)'),
    process.env.ProgramData || path.join(systemDrive, 'ProgramData')
  ]
}

async function quarantineLargeFile(
  targetValue: unknown,
  window: BrowserWindow
): Promise<{ status: 'cancelled' | 'quarantined'; recordId?: string }> {
  const target = parseNativeContextMenuTarget(targetValue)
  if (target.kind !== 'scan-item') {
    throw new Error(mt('Büyük dosya seçimi geçersiz.'))
  }
  const item = await resolveKnownContextItem(target)
  if (!item || item.isSymbolicLink || item.type !== 'file') {
    throw new Error(mt('Yalnızca normal dosyalar karantinaya alınabilir.'))
  }
  const resolvedPath = item.path
  if (getDiscansTestRoot()) await assertDiscansTestPath(resolvedPath, mt('Büyük dosya'))
  const fileInfo = await lstat(resolvedPath)
  const installedApplications = (await listInstalledApplications()).applications.filter(
    (application) => application.installationState === 'installed'
  )
  const candidate = {
    name: path.basename(resolvedPath),
    path: resolvedPath,
    type: 'file' as const,
    sizeBytes: fileInfo.size,
    allocatedSizeBytes: fileInfo.size,
    modifiedAt: fileInfo.mtimeMs
  }
  const isEligible = () =>
    filterLargeFiles(
      [candidate],
      appSettings.largeFileThresholdMb * 1024 ** 2,
      installedApplications,
      getLargeFileExcludedRoots()
    ).length === 1
  if (!isEligible()) {
    throw new Error(mt('Dosya artık büyük dosya kurallarına uymuyor; lütfen taramayı yenileyin.'))
  }

  if (isContextItemProtected(resolvedPath)) {
    throw new Error(mt('Sistem, uygulama ve karantina yolları büyük dosya listesinden kaldırılamaz.'))
  }

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: mt('Dosyayı karantinaya al'),
    message: mt('Bu dosya geri alınabilir şekilde karantinaya taşınacak.'),
    detail: mt('{path}\n\nKalıcı silme bu işlemde kullanılamaz.', { path: resolvedPath }),
    buttons: [mt('Karantinaya Al'), mt('Vazgeç')],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (confirmation.response !== 0) return { status: 'cancelled' }

  const currentItem = await resolveKnownContextItem(target)
  if (!currentItem) throw new Error(mt('Dosya tarama sırasında kaldırıldı.'))
  const currentInfo = await lstat(currentItem.path)
  if (
    currentItem.isSymbolicLink ||
    !currentInfo.isFile() ||
    currentItem.path !== resolvedPath ||
    currentInfo.size !== fileInfo.size ||
    currentInfo.mtimeMs !== fileInfo.mtimeMs
  ) {
    throw new Error(mt('Dosya onay sırasında değişti; lütfen taramayı yenileyin.'))
  }
  if (!isEligible()) {
    throw new Error(mt('Dosya artık büyük dosya kurallarına uymuyor; lütfen taramayı yenileyin.'))
  }

  const record = await quarantineItems([{ path: resolvedPath, type: 'file' }])
  invalidateKnownScanPath(resolvedPath)
  return { status: 'quarantined', recordId: record.id }
}

async function removeCategoryItem(
  targetValue: unknown,
  window: BrowserWindow,
  actionValue: unknown = 'choose',
  labels?: NativeContextMenuLabels
): Promise<{ status: 'cancelled' | 'quarantined' | 'deleted'; recordId?: string }> {
  const target = parseNativeContextMenuTarget(targetValue)
  const action: RemoveCategoryItemAction =
    actionValue === 'quarantine' || actionValue === 'delete' ? actionValue : 'choose'
  if (actionValue !== 'choose' && actionValue !== 'quarantine' && actionValue !== 'delete') {
    throw new Error(mt('Öğe kaldırma işlemi geçersiz.'))
  }
  const item = await resolveKnownContextItem(target)
  if (!item) throw new Error(mt('Bu uygulama için yükleme yolu kayıtlı değil.'))
  if (item.isSymbolicLink) {
    throw new Error(mt('Sembolik bağlantılar buradan kaldırılamaz.'))
  }
  const resolvedPath = item.path
  if (getDiscansTestRoot()) await assertDiscansTestPath(resolvedPath, mt('Kaldırılacak öğe'))
  const itemType = item.type
  if (isContextItemProtected(resolvedPath)) {
    throw new Error(mt('Sistem, uygulama veya karantina klasörleri kategori penceresinden kaldırılamaz.'))
  }

  const useQuarantineFirst = appSettings.preferQuarantine
  const quarantineConfirmLabel = labels?.quarantineConfirm ?? mt('Karantinaya Al')
  const deleteConfirmLabel = labels?.deleteConfirm ?? mt('Kalıcı Olarak Sil')
  const cancelLabel = labels?.cancel ?? mt('Vazgeç')
  const buttons =
    action === 'quarantine'
      ? [quarantineConfirmLabel, cancelLabel]
      : action === 'delete'
        ? [deleteConfirmLabel, cancelLabel]
        : useQuarantineFirst
          ? [quarantineConfirmLabel, deleteConfirmLabel, cancelLabel]
          : [deleteConfirmLabel, quarantineConfirmLabel, cancelLabel]
  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: labels?.confirmTitle ?? mt('Öğe kaldırma onayı'),
    message:
      action === 'quarantine'
        ? labels?.quarantineMessage ?? mt('Bu öğe geri alınabilir şekilde karantinaya taşınacak.')
        : action === 'delete'
          ? labels?.deleteMessage ?? mt('Bu öğe kalıcı olarak silinecek. Bu işlem geri alınamaz.')
          : itemType === 'directory'
            ? mt('Klasör kaldırılacak')
            : mt('Dosya kaldırılacak'),
    detail:
      itemType === 'directory'
        ? `${resolvedPath}\n\n${mt('Klasör içeriği de işlenir.')}`
        : resolvedPath,
    buttons,
    defaultId: buttons.length - 1,
    cancelId: buttons.length - 1,
    noLink: true
  })

  if (confirmation.response === buttons.length - 1) return { status: 'cancelled' }
  const quarantineSelected =
    action === 'quarantine' ||
    (action === 'choose' &&
      (useQuarantineFirst ? confirmation.response === 0 : confirmation.response === 1))

  const currentItem = await resolveKnownContextItem(target)
  if (!currentItem) throw new Error(mt('Öğe onay sırasında kaldırıldı.'))
  const currentInfo = await lstat(currentItem.path)
  if (
    currentItem.isSymbolicLink ||
    currentItem.path !== resolvedPath ||
    (itemType === 'directory' ? !currentInfo.isDirectory() : !currentInfo.isFile()) ||
    isContextItemProtected(currentItem.path)
  ) {
    throw new Error(mt('Öğe onay sırasında değişti; lütfen kategoriyi yeniden tarayın.'))
  }

  if (quarantineSelected) {
    const record = await quarantineItems([{ path: resolvedPath, type: itemType }])
    invalidateKnownScanPath(resolvedPath)
    return { status: 'quarantined', recordId: record.id }
  }

  await rm(resolvedPath, { recursive: itemType === 'directory', force: false })
  invalidateKnownScanPath(resolvedPath)
  return { status: 'deleted' }
}

async function showNativeContextMenu(
  targetValue: unknown,
  labelsValue: unknown,
  window: BrowserWindow
): Promise<NativeContextMenuAction | null> {
  const target = parseNativeContextMenuTarget(targetValue)
  const labels = readNativeContextMenuLabels(labelsValue)
  const application = getKnownApplication(target)
  const item = await resolveKnownContextItem(target)
  let selectedAction: NativeContextMenuAction | null = null
  const canRemove =
    item !== null &&
    !item.isSymbolicLink &&
    !isContextItemProtected(item.path)
  const template: Electron.MenuItemConstructorOptions[] = []
  if (item) {
    template.push(
      { label: labels.openLocation, click: () => { selectedAction = 'open' } },
      { label: labels.copyPath, click: () => { selectedAction = 'copy' } }
    )
    if (canRemove) {
      template.push({ type: 'separator' })
      if (item.type === 'directory') {
        template.push({
          label: labels.moveToDrive,
          click: () => { selectedAction = 'move-to-drive' }
        })
      }
      template.push(
        { label: labels.quarantine, click: () => { selectedAction = 'quarantine' } },
        { label: labels.permanentlyDelete, click: () => { selectedAction = 'delete' } }
      )
    }
  }
  if (application) {
    if (template.length > 0) template.push({ type: 'separator' })
    template.push(
      { label: labels.uninstall, click: () => { selectedAction = 'uninstall' } },
      { label: labels.scanLeftovers, click: () => { selectedAction = 'scan-leftovers' } }
    )
  }
  if (template.length === 0) return null

  const menu = Menu.buildFromTemplate(template)
  const action = await new Promise<NativeContextMenuAction | null>((resolve) => {
    menu.popup({
      window,
      callback: () => resolve(selectedAction)
    })
  })
  return action
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1366,
    minHeight: 720,
    backgroundColor: '#0d1117',
    title: 'Discans',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const externalUrl = new URL(url)
      if (externalUrl.protocol === 'https:') {
        void shell.openExternal(externalUrl.href).catch((error: unknown) => {
          console.error('Dış bağlantı varsayılan tarayıcıda açılamadı.', error)
        })
      }
    } catch (error) {
      console.error('Dış bağlantı geçerli bir URL değil.', error)
    }
    return { action: 'deny' }
  })

  applyWindowStartupBehavior(window, appSettings.windowStartupBehavior)

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow = window
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = undefined
  })
  return window
}

function applyWindowStartupBehavior(
  window: BrowserWindow,
  behavior: AppSettings['windowStartupBehavior']
): void {
  if (behavior === 'fullscreen') {
    window.setFullScreen(true)
    return
  }
  window.setFullScreen(false)
  if (behavior === 'maximized') window.maximize()
  else window.unmaximize()
}

function getMainWindow(): BrowserWindow {
  const window = mainWindow ?? BrowserWindow.getAllWindows()[0]
  if (!window || window.isDestroyed()) {
    throw new Error(mt('Uygulama penceresi kullanılabilir değil.'))
  }
  return window
}

function requireTrustedInvoke(event: IpcMainInvokeEvent): BrowserWindow {
  const window = getMainWindow()
  if (
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame
  ) {
    throw new Error(mt('İstek güvenilir uygulama penceresinden gelmedi.'))
  }
  return window
}

async function trackScan<T>(operation: () => Promise<T>): Promise<T> {
  activeScanOperations += 1
  autoUpdaterController?.notifyActivityChanged()
  try {
    return await operation()
  } finally {
    activeScanOperations -= 1
    autoUpdaterController?.notifyActivityChanged()
  }
}

app.whenReady().then(async () => {
  setMainLocale(resolveLocaleFromTag(app.getLocale()))
  const settingsPath = path.join(app.getPath('userData'), 'settings.json')
  try {
    appSettings = await loadAppSettings(settingsPath)
  } catch (error) {
    console.error('Discans ayarları yüklenemedi; varsayılan ayarlar kullanılacak.', error)
    appSettings = DEFAULT_APP_SETTINGS
  }
  if (process.platform === 'win32') app.setAppUserModelId('com.discans.desktop')
  createWindow()
  if (!getDiscansTestRoot()) {
    autoUpdaterController = initializeAutoUpdater({
      isPackaged: app.isPackaged,
      automaticChecksEnabled: appSettings.checkForUpdatesAutomatically,
      getWindow: () => mainWindow,
      isBusy: () => activeScanOperations > 0 || migrationRunning
    })
  }

  registerInvokeHandler('app-settings:get', (event) => {
    requireTrustedInvoke(event)
    return appSettings
  })
  registerInvokeHandler('app-settings:update', async (event, settings: unknown) => {
    const window = requireTrustedInvoke(event)
    appSettings = await saveAppSettings(settingsPath, settings)
    autoUpdaterController?.setAutomaticChecksEnabled(appSettings.checkForUpdatesAutomatically)
    applyWindowStartupBehavior(window, appSettings.windowStartupBehavior)
    return appSettings
  })
  registerInvokeHandler('app-settings:set-locale', (event, locale: unknown) => {
    requireTrustedInvoke(event)
    if (!isLocale(locale)) return
    setMainLocale(locale)
  })
  registerInvokeHandler('auto-updater:get-status', (event) => {
    requireTrustedInvoke(event)
    return autoUpdaterController?.getStatus()
  })
  registerInvokeHandler('auto-updater:check-now', (event) => {
    requireTrustedInvoke(event)
    return autoUpdaterController?.checkNow()
  })
  registerInvokeHandler('auto-updater:download', (event) => {
    requireTrustedInvoke(event)
    return autoUpdaterController?.download()
  })
  registerInvokeHandler('auto-updater:install', (event) => {
    requireTrustedInvoke(event)
    autoUpdaterController?.install()
  })
  registerInvokeHandler('feedback:get-diagnostics', (event, locale: unknown) => {
    requireTrustedInvoke(event)
    const supportedLocale = ['tr', 'en', 'de', 'es', 'fr', 'ru'].includes(String(locale))
      ? String(locale)
      : 'en'
    return {
      appVersion: app.getVersion(),
      windowsVersion: `${os.version()} (${os.release()})`,
      locale: supportedLocale,
      events: errorLog.getRecent().map((entry) => ({
        ...entry,
        source: maskWindowsUsernames(entry.source),
        message: maskWindowsUsernames(entry.message)
      }))
    }
  })
  registerInvokeHandler('feedback:open-issue', async (event, value: unknown) => {
    requireTrustedInvoke(event)
    if (
      typeof value !== 'object' ||
      value === null ||
      !('title' in value) ||
      typeof value.title !== 'string' ||
      !('body' in value) ||
      typeof value.body !== 'string' ||
      !('labels' in value) ||
      typeof value.labels !== 'string' ||
      value.title.length > 200 ||
      value.body.length > 250_000 ||
      !FEEDBACK_LABELS.has(value.labels)
    ) {
      throw new Error('Feedback issue details are invalid.')
    }
    const issueUrl = new URL(createGitHubIssueUrl(value.title, value.body, value.labels))
    if (
      issueUrl.protocol !== 'https:' ||
      issueUrl.hostname !== 'github.com' ||
      issueUrl.pathname !== '/Onoz12/Discans/issues/new' ||
      issueUrl.username ||
      issueUrl.password ||
      issueUrl.href.length > MAX_GITHUB_ISSUE_URL_LENGTH
    ) {
      throw new Error('Feedback issue URL is not allowed or exceeds the size limit.')
    }
    await shell.openExternal(issueUrl.href)
  })
  registerInvokeHandler('app:get-version', (event) => {
    requireTrustedInvoke(event)
    return app.getVersion()
  })
  registerInvokeHandler(
    'feedback:save-report',
    async (event, contents: unknown, dialogTitle: unknown, textFileLabel: unknown) => {
      const window = requireTrustedInvoke(event)
      if (
        typeof contents !== 'string' ||
        contents.length > 3_000_000 ||
        typeof dialogTitle !== 'string' ||
        dialogTitle.length > 120 ||
        typeof textFileLabel !== 'string' ||
        textFileLabel.length > 80
      ) {
        throw new Error('Feedback report content is invalid.')
      }
      const selection = await dialog.showSaveDialog(window, {
        title: dialogTitle,
        defaultPath: path.join(app.getPath('documents'), 'Discans-feedback-report.txt'),
        filters: [{ name: textFileLabel, extensions: ['txt'] }]
      })
      if (selection.canceled || !selection.filePath) return false
      await writeFile(selection.filePath, contents, 'utf8')
      return true
    }
  )
  registerInvokeHandler('feedback:copy-text', (event, value: unknown) => {
    requireTrustedInvoke(event)
    if (typeof value !== 'string' || value.length > 3_000_000) {
      throw new Error('Clipboard text is invalid.')
    }
    clipboard.writeText(value)
  })
  registerInvokeHandler('quarantine:list', (event) => {
    requireTrustedInvoke(event)
    return listQuarantineRecords()
  })
  registerInvokeHandler('quarantine:restore', (event, recordId: unknown) => {
    requireTrustedInvoke(event)
    return restoreQuarantineRecord(recordId)
  })
  registerInvokeHandler('quarantine:delete', (event, recordId: unknown) => {
    requireTrustedInvoke(event)
    return permanentlyDeleteQuarantineRecord(recordId)
  })
  registerInvokeHandler('quarantine:clean-expired', (event, retentionDays: unknown) => {
    requireTrustedInvoke(event)
    if (retentionDays !== 30 && retentionDays !== 90) {
      throw new Error(mt('Karantina saklama süresi geçersiz.'))
    }
    return cleanExpiredQuarantineRecords(retentionDays)
  })
  registerInvokeHandler('quarantine:clear', (event) => {
    requireTrustedInvoke(event)
    return clearQuarantineRecords()
  })

  registerInvokeHandler('quick-cleaner:scan-temp', (event, rootPath: unknown) => {
    requireTrustedInvoke(event)
    return trackScan(() => scanTemp(rootPath))
  })
  registerInvokeHandler('quick-cleaner:clean-temp', (event, scanId: unknown) =>
    cleanTemp(scanId, requireTrustedInvoke(event))
  )
  registerInvokeHandler('quick-cleaner:discard-temp-scan', (event) => {
    requireTrustedInvoke(event)
    currentSnapshot = undefined
  })
  registerInvokeHandler('quick-cleaner:undo-temp-cleanup', (event, undoId: unknown) => {
    requireTrustedInvoke(event)
    return undoTempCleanup(undoId)
  })
  registerInvokeHandler('quick-cleaner:empty-recycle-bin', (event) =>
    emptyRecycleBin(requireTrustedInvoke(event))
  )
  registerInvokeHandler('quick-cleaner:scan-safe-caches', (event) => {
    requireTrustedInvoke(event)
    return scanSafeCaches()
  })
  registerInvokeHandler('quick-cleaner:clean-safe-caches', (event, selectedIds: unknown) => {
    const window = requireTrustedInvoke(event)
    if (!Array.isArray(selectedIds)) {
      throw new Error(mt('Toplu karantina seçimi geçersiz.'))
    }
    return cleanSafeCaches(
      selectedIds.filter((id): id is string => typeof id === 'string'),
      {
        confirm: async (entries, itemCount, totalBytes) => {
          const confirmation = await dialog.showMessageBox(window, {
            type: 'warning',
            title: mt('Güvenli önbellekleri karantinaya al'),
            message: mt(
              '{caches} önbelleğinden {count} öğe ({size}) geri alınabilir şekilde karantinaya taşınacak.',
              {
                caches: entries.length,
                count: itemCount,
                size: formatByteEstimate(totalBytes)
              }
            ),
            detail: mt(
              'Bu klasörlerdeki içerikler uygulamalar tarafından gerektiğinde yeniden oluşturulur.'
            ),
            buttons: [mt('Karantinaya Al'), mt('Vazgeç')],
            defaultId: 1,
            cancelId: 1,
            noLink: true
          })
          return confirmation.response === 0
        }
      }
    )
  })
  registerInvokeHandler('disk-storage-analyzer:list-locations', (event) => {
    requireTrustedInvoke(event)
    const testRoot = getDiscansTestRoot()
    if (testRoot) {
      return [{ path: testRoot, label: 'Test root', totalBytes: null, freeBytes: null }]
    }
    return listDiskStorageLocations()
  })
  registerInvokeHandler('disk-storage-analyzer:open-in-explorer', (event, itemPath: unknown) => {
    requireTrustedInvoke(event)
    return openDiskItemInExplorer(itemPath)
  })
  registerInvokeHandler(
    'disk-storage-analyzer:quarantine-large-file',
    (event, itemPath: unknown) => quarantineLargeFile(itemPath, requireTrustedInvoke(event))
  )
  registerInvokeHandler(
    'disk-storage-analyzer:quarantine-batch',
    (event, scanId: unknown, paths: unknown, labels: unknown) =>
      quarantineBatchScanItems(
        scanId,
        paths,
        requireTrustedInvoke(event),
        labels === undefined ? undefined : readNativeContextMenuLabels(labels)
      )
  )
  registerInvokeHandler(
    'disk-storage-analyzer:remove-category-item',
    (event, target: unknown, action: unknown, labels: unknown) =>
      removeCategoryItem(
        target,
        requireTrustedInvoke(event),
        action,
        labels === undefined ? undefined : readNativeContextMenuLabels(labels)
      )
  )
  registerInvokeHandler(
    'native-context-menu:show',
    (event, target: unknown, labels: unknown) =>
      showNativeContextMenu(target, labels, requireTrustedInvoke(event))
  )
  registerInvokeHandler('native-context-menu:copy-path', (event, target: unknown) => {
    requireTrustedInvoke(event)
    return copyKnownContextPath(target)
  })
  registerInvokeHandler('disk-storage-analyzer:choose-folder', async (event) => {
    const testRoot = getDiscansTestRoot()
    if (testRoot) {
      requireTrustedInvoke(event)
      return testRoot
    }
    const selection = await dialog.showOpenDialog(requireTrustedInvoke(event), {
      title: mt('Taranacak klasörü seçin'),
      properties: ['openDirectory']
    })
    const selectedFolder = selection.canceled ? null : selection.filePaths[0] ?? null
    if (selectedFolder) currentSnapshot = undefined
    return selectedFolder
  })
  registerInvokeHandler(
    'disk-storage-analyzer:probe-folder-state',
    async (event, folderPath: unknown) => {
      requireTrustedInvoke(event)
      if (typeof folderPath !== 'string' || folderPath.trim() === '') {
        throw new Error(mt('Klasör durumu için geçerli bir klasör yolu gerekli.'))
      }
      return probeDiskStorageFolderState(folderPath)
    }
  )
  registerInvokeHandler(
    'disk-storage-analyzer:get-drive-space',
    async (event, folderPath: unknown) => {
      requireTrustedInvoke(event)
      if (typeof folderPath !== 'string' || folderPath.trim() === '') {
        throw new Error(mt('Klasör durumu için geçerli bir klasör yolu gerekli.'))
      }
      return readDriveSpace(folderPath)
    }
  )
  registerInvokeHandler('disk-storage-analyzer:scan', async (event, folderPath: unknown) => {
    if (typeof folderPath !== 'string') {
      throw new Error(mt('Tarama yolu metin biçiminde olmalıdır.'))
    }
    requireTrustedInvoke(event)
    if (getDiscansTestRoot()) {
      await assertDiscansTestPath(folderPath, mt('Disk tarama yolu'), getDiscansTestRoot(), true)
    }
    if (diskScanRunning) throw new Error(mt('Başka bir disk taraması devam ediyor.'))
    await recordDiscansTestEvent('disk-scan-started')
    diskScanRunning = true
    activeScanOperations += 1
    autoUpdaterController?.notifyActivityChanged()
    diskScanPaused = false
    diskScanCancelled = false
    diskScanCache = undefined
    latestDiskScanPaths = undefined
    latestDiskScanFiles = undefined
    let outcome: 'completed' | 'cancelled' | 'failed' = 'failed'
    const totalStartedAt = performance.now()
    const stageDurations: Partial<Record<DiskStorageProgress['stage'], number>> = {}
    let activeStage: DiskStorageProgress['stage'] = 'scanning'
    let stageStartedAt = totalStartedAt
    let latestProgress: DiskStorageProgress = {
      stage: 'scanning',
      scannedEntries: 0,
      scannedFiles: 0,
      scannedBytes: 0,
      currentPath: folderPath,
      estimatedTotalBytes: null,
      startedAt: Date.now()
    }
    const reportStage = (stage: DiskStorageProgress['stage']) => {
      const now = performance.now()
      if (stage !== activeStage) {
        stageDurations[activeStage] = now - stageStartedAt
        activeStage = stage
        stageStartedAt = now
      }
      latestProgress = { ...latestProgress, stage }
      if (!event.sender.isDestroyed()) {
        event.sender.send('disk-storage-analyzer:progress', latestProgress)
      }
    }
    try {
      reportStage('scanning')
      const largeFileThresholdMb = appSettings.largeFileThresholdMb
      const inventory = await listInstalledApplications()
      const installedApplications = inventory.applications.filter(
        (application) => application.installationState === 'installed'
      )
      let lastProgressSentAt = 0
      const result = await scanDiskStorage(folderPath, (progress) => {
        latestProgress = progress
        const now = Date.now()
        if (
          (lastProgressSentAt === 0 || now - lastProgressSentAt >= DISK_PROGRESS_SEND_INTERVAL_MS) &&
          !event.sender.isDestroyed()
        ) {
          lastProgressSentAt = now
          event.sender.send('disk-storage-analyzer:progress', progress)
        }
      }, {
        isCancelled: () => diskScanCancelled,
        includeHiddenSystem: appSettings.includeHiddenSystem,
        maxDepth: appSettings.scanDepthLimit,
        excludedFolders: appSettings.excludedFolders,
        waitWhilePaused: async () => {
          while (diskScanPaused && !diskScanCancelled) {
            await new Promise<void>((resolve) => setTimeout(resolve, 100))
          }
        }
      })
      reportStage('classifying')
      let largeFiles: ReturnType<typeof filterLargeFiles>
      let classification: ReturnType<typeof classifyStorageInventory>
      try {
        const workerResult = await classifyStorageInWorker(
          result.children,
          result.rootPath,
          installedApplications,
          largeFileThresholdMb * 1024 ** 2,
          getLargeFileExcludedRoots()
        )
        largeFiles = workerResult.largeFiles
        classification = workerResult.classification
      } catch (error) {
        errorLog.add(
          'error',
          'disk-storage-classification-worker',
          formatLogArguments([error])
        )
        const files: DiskStorageNode[] = []
        const pendingFiles = [...result.children]
        let visitedFiles = 0
        while (pendingFiles.length > 0) {
          const node = pendingFiles.pop()
          if (!node) continue
          if (node.type === 'file') files.push(node)
          else {
            for (
              let start = 0;
              start < node.children.length;
              start += DISK_SCAN_YIELD_INTERVAL
            ) {
              const end = Math.min(start + DISK_SCAN_YIELD_INTERVAL, node.children.length)
              for (let index = start; index < end; index += 1) {
                const child = node.children[index]
                if (child) pendingFiles.push(child)
              }
              if (end < node.children.length) await yieldToEventLoop()
            }
          }
          visitedFiles += 1
          if (visitedFiles % DISK_SCAN_YIELD_INTERVAL === 0) await yieldToEventLoop()
        }
        largeFiles = filterLargeFiles(
          files,
          largeFileThresholdMb * 1024 ** 2,
          installedApplications,
          getLargeFileExcludedRoots()
        )
        classification = classifyStorageInventory(
          result.children,
          installedApplications,
          new Set(largeFiles.map((file) => file.path))
        )
      }
      reportStage('preparing')
      const pendingClassifications = [...result.children]
      let classifiedNodeCount = 0
      while (pendingClassifications.length > 0) {
        const node = pendingClassifications.pop()
        if (!node) continue
        node.category = classification.categoriesByPath.get(node.path) ?? 'other'
        for (
          let end = node.children.length;
          end > 0;
          end -= DISK_SCAN_YIELD_INTERVAL
        ) {
          const start = Math.max(0, end - DISK_SCAN_YIELD_INTERVAL)
          for (let index = end - 1; index >= start; index -= 1) {
            const child = node.children[index]
            if (child) pendingClassifications.push(child)
          }
          if (start > 0) await yieldToEventLoop()
        }
        classifiedNodeCount += 1
        if (classifiedNodeCount % DISK_SCAN_YIELD_INTERVAL === 0) {
          await yieldToEventLoop()
        }
      }
      result.categoryBytes = classification.categoryBytes
      result.inventoryClassificationVersion = 3
      result.largeFileThresholdMb = largeFileThresholdMb
      result.largeFiles = largeFiles
      result.developerItems = classification.developerItems
      result.applicationSizes = classification.applicationSizes
      result.applicationAllocatedSizes = classification.applicationAllocatedSizes
      result.unknownFolders = classification.unknownFolders
      const rootNode: DiskStorageNode = {
        name: path.basename(result.rootPath) || result.rootPath,
        path: result.rootPath,
        type: 'directory',
        sizeBytes: result.totalBytes,
        allocatedSizeBytes: result.allocatedTotalBytes,
        sparse: false,
        compressed: null,
        hardlink: false,
        fileCount: result.fileCount,
        folderCount: result.folderCount,
        category: 'other',
        children: result.children
      }
      const nodes: DiskStorageNode[] = []
      const pendingNodes = [rootNode]
      const fileSummaries = createFileSummaries()
      while (pendingNodes.length > 0) {
        const node = pendingNodes.pop()
        if (!node) continue
        nodes.push(node)
        if (node.type === 'file') {
          fileSummaries[node.category].count += 1
          recordLargestFile(fileSummaries[node.category].topFiles, node)
          if (node.category === 'media') {
            fileSummaries.media.largeFileBytes += node.sizeBytes
          }
        }
        for (
          let end = node.children.length;
          end > 0;
          end -= DISK_SCAN_YIELD_INTERVAL
        ) {
          const start = Math.max(0, end - DISK_SCAN_YIELD_INTERVAL)
          for (let index = end - 1; index >= start; index -= 1) {
            const child = node.children[index]
            if (child) pendingNodes.push(child)
          }
          if (start > 0) await yieldToEventLoop()
        }
        if (nodes.length % DISK_SCAN_YIELD_INTERVAL === 0) {
          await yieldToEventLoop()
        }
      }
      const scanId = randomUUID()
      const { children: _children, ...summary } = result
      const scanSummary: DiskStorageScanSummary = {
        ...summary,
        scanId,
        nodeCount: nodes.length,
        fileSummaries,
        modFolders: [],
        largeFiles,
        scannedAt: Date.now(),
        folderState: await probeDiskStorageFolderState(result.rootPath, {
          totalBytes: result.totalBytes,
          fileCount: result.fileCount,
          folderCount: result.folderCount
        })
      }
      diskScanCache = { scanId, summary: scanSummary, nodes }
      latestDiskScanPaths = {
        scanId,
        paths: new Set(nodes.map((node) => normalizeWindowsPath(node.path)))
      }
      latestDiskScanFiles = {
        scanId,
        files: nodes
          .filter((node) => node.type === 'file')
          .map((node) => ({ path: node.path, sizeBytes: node.sizeBytes }))
      }
      reportStage('done')
      if (!app.isPackaged) {
        stageDurations.done = performance.now() - stageStartedAt
        console.info('[Disk scan performance]', {
          rootPath: result.rootPath,
          stagesMs: Object.fromEntries(
            Object.entries(stageDurations).map(([stage, duration]) => [
              stage,
              Number((duration ?? 0).toFixed(1))
            ])
          ),
          totalMs: Number((performance.now() - totalStartedAt).toFixed(1)),
          files: result.fileCount,
          folders: result.folderCount
        })
      }
      outcome = 'completed'
      return scanSummary
    } catch (error) {
      if (diskScanCancelled) outcome = 'cancelled'
      throw error
    } finally {
      diskScanRunning = false
      activeScanOperations -= 1
      autoUpdaterController?.notifyActivityChanged()
      notifyDiskScan(outcome)
    }
  })
  registerInvokeHandler(
    'disk-storage-analyzer:get-result-chunk',
    (event, scanId: unknown, offset: unknown, limit: unknown): DiskStorageNodeRecord[] => {
      requireTrustedInvoke(event)
      if (
        typeof scanId !== 'string' ||
        !diskScanCache ||
        scanId !== diskScanCache.scanId ||
        typeof offset !== 'number' ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        typeof limit !== 'number' ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > DISK_SCAN_CHUNK_SIZE
      ) {
        throw new Error(mt('Tarama sonucu parçası isteği geçersiz veya süresi dolmuş.'))
      }

      return diskScanCache.nodes.slice(offset, offset + limit).map((node) => ({
        name: node.name,
        path: node.path,
        parentPath: node.path === diskScanCache?.summary.rootPath ? null : path.dirname(node.path),
        type: node.type,
        sizeBytes: node.sizeBytes,
        modifiedAt: node.modifiedAt,
        allocatedSizeBytes: node.allocatedSizeBytes,
        sparse: node.sparse,
        compressed: node.compressed,
        hardlink: node.hardlink,
        fileCount: node.fileCount,
        folderCount: node.folderCount,
        category: node.category
      }))
    }
  )
  registerInvokeHandler('disk-storage-analyzer:find-duplicates', async (event, scanId: unknown) => {
    requireTrustedInvoke(event)
    if (typeof scanId !== 'string' || !latestDiskScanFiles || latestDiskScanFiles.scanId !== scanId) {
      throw new Error(mt('Tarama sonucu süresi dolmuş. Lütfen yeniden tarayın.'))
    }
    const files = latestDiskScanFiles.files
    return trackScan(async () => ({
      scanId,
      ...(await findDuplicateFiles(files))
    }))
  })
  registerInvokeHandler('disk-storage-analyzer:release-result', (event, scanId: unknown) => {
    requireTrustedInvoke(event)
    if (typeof scanId === 'string' && diskScanCache?.scanId === scanId) {
      diskScanCache = undefined
    }
  })
  registerInvokeHandler('disk-storage-analyzer:pause', (event) => {
    requireTrustedInvoke(event)
    if (diskScanRunning) diskScanPaused = true
  })
  registerInvokeHandler('disk-storage-analyzer:resume', (event) => {
    requireTrustedInvoke(event)
    diskScanPaused = false
  })
  registerInvokeHandler('disk-storage-analyzer:cancel', (event) => {
    requireTrustedInvoke(event)
    if (diskScanRunning) {
      diskScanCancelled = true
      diskScanPaused = false
    }
  })
  registerInvokeHandler('uninstaller:list-applications', (event) => {
    requireTrustedInvoke(event)
    return listInstalledApplications()
  })
  registerInvokeHandler('uninstaller:open-install-location', (event, appId: unknown) => {
    requireTrustedInvoke(event)
    return openApplicationInstallLocation(appId)
  })
  registerInvokeHandler('uninstaller:get-icon', (event, appId: unknown) => {
    requireTrustedInvoke(event)
    return getInstalledApplicationIcon(appId)
  })
  registerInvokeHandler('uninstaller:launch', (event, appId: unknown) =>
    launchApplicationUninstaller(
      appId,
      requireTrustedInvoke(event),
      appSettings.backupRegistryBeforeUninstall
    )
  )
  registerInvokeHandler(
    'uninstaller:scan-leftovers',
    async (event, appId: unknown, depth: unknown, requestId: unknown) => {
      const window = requireTrustedInvoke(event)
      if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 160) {
        throw new Error(mt('Kalıntı tarama isteği geçersiz.'))
      }
      if (leftoverScanCancellations.has(requestId)) {
        throw new Error(mt('Bu kalıntı taraması zaten devam ediyor.'))
      }
      let cancelled = false
      leftoverScanCancellations.set(requestId, () => {
        cancelled = true
      })
      try {
        return await trackScan(() =>
          scanApplicationLeftovers(appId, depth, {
            isCancelled: () => cancelled,
            onProgress: (progress) => {
              if (!window.webContents.isDestroyed()) {
                window.webContents.send('uninstaller:leftover-scan-progress', {
                  requestId,
                  progress
                })
              }
            }
          })
        )
      } finally {
        leftoverScanCancellations.delete(requestId)
      }
    }
  )
  registerInvokeHandler('uninstaller:cancel-leftover-scan', (event, requestId: unknown) => {
    requireTrustedInvoke(event)
    if (typeof requestId !== 'string') throw new Error(mt('Kalıntı tarama isteği geçersiz.'))
    leftoverScanCancellations.get(requestId)?.()
  })
  registerInvokeHandler(
    'uninstaller:clean-leftovers',
    (event, scanId: unknown, candidateIds: unknown) =>
      cleanApplicationLeftovers(
        scanId,
        candidateIds,
        requireTrustedInvoke(event)
      )
  )
  registerInvokeHandler('uninstaller:undo-cleanup', (event, undoId: unknown) => {
    requireTrustedInvoke(event)
    return undoApplicationLeftoverCleanup(undoId)
  })
  registerInvokeHandler('uninstaller:scan-orphans', async (event, requestId: unknown) => {
    const window = requireTrustedInvoke(event)
    if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 160) {
      throw new Error(mt('Yetim kalıntı tarama isteği geçersiz.'))
    }
    if (leftoverScanCancellations.has(requestId)) {
      throw new Error(mt('Bu kalıntı taraması zaten devam ediyor.'))
    }
    let cancelled = false
    leftoverScanCancellations.set(requestId, () => {
      cancelled = true
    })
    try {
      return await trackScan(() =>
        scanOrphanLeftovers({
          isCancelled: () => cancelled,
          onProgress: (progress) => {
            if (!window.webContents.isDestroyed()) {
              window.webContents.send('uninstaller:leftover-scan-progress', {
                requestId,
                progress
              })
            }
          }
        })
      )
    } finally {
      leftoverScanCancellations.delete(requestId)
    }
  })
  registerInvokeHandler('uninstaller:cancel-orphan-scan', (event, requestId: unknown) => {
    requireTrustedInvoke(event)
    if (typeof requestId !== 'string') throw new Error(mt('Yetim kalıntı tarama isteği geçersiz.'))
    leftoverScanCancellations.get(requestId)?.()
  })
  registerInvokeHandler('uninstaller:clean-orphans', (event, scanId: unknown, candidateIds: unknown) =>
    cleanOrphanLeftovers(
      scanId,
      candidateIds,
      requireTrustedInvoke(event),
      appSettings.preferQuarantine
    )
  )
  registerInvokeHandler('uninstaller:undo-orphan-cleanup', (event, undoId: unknown) => {
    requireTrustedInvoke(event)
    return undoOrphanCleanup(undoId)
  })
  registerInvokeHandler('migrator:list-drives', (event) => {
    requireTrustedInvoke(event)
    return listDiskStorageLocations()
  })
  registerInvokeHandler('migrator:choose-source-folder', async (event) => {
    const selection = await dialog.showOpenDialog(requireTrustedInvoke(event), {
      title: mt('Taşınacak kaynak klasörü seçin'),
      properties: ['openDirectory']
    })
    return selection.canceled ? null : selection.filePaths[0] ?? null
  })
  registerInvokeHandler('migrator:choose-target-directory', async (event) => {
    const selection = await dialog.showOpenDialog(requireTrustedInvoke(event), {
      title: mt('Hedef sürücüdeki klasörü seçin'),
      properties: ['openDirectory', 'createDirectory']
    })
    return selection.canceled ? null : selection.filePaths[0] ?? null
  })
  registerInvokeHandler('migrator:start', async (event, request: unknown) => {
    const window = requireTrustedInvoke(event)
    if (getDiscansTestRoot()) throw new Error(mt('Klasör taşıma test kipinde kullanılamaz.'))
    if (migrationRunning) throw new Error(mt('Başka bir klasör taşıma işlemi devam ediyor.'))
    if (
      !request ||
      typeof request !== 'object' ||
      !('sourcePath' in request) ||
      !('targetDirectory' in request) ||
      typeof request.sourcePath !== 'string' ||
      typeof request.targetDirectory !== 'string'
    ) {
      throw new Error(mt('Taşıma isteğinin kaynak veya hedef yolu geçersiz.'))
    }

    const reportProgress = (progress: MigrationProgress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('migrator:progress', progress)
      }
    }
    const migrationRequest: MigrationRequest = {
      sourcePath: request.sourcePath,
      targetDirectory: request.targetDirectory
    }
    const recovery = await scanInterruptedMigrations(migrationRequest)
    if (recovery.hasBackup || recovery.hasStaging) {
      throw new Error(
        mt('Bu klasör için yarıda kalmış staging veya backup bulundu. Taşıma başlamadan önce Kurtarımı çalıştırın.')
      )
    }
    migrationRunning = true
    autoUpdaterController?.notifyActivityChanged()
    migrationCancelled = false
    try {
      return await migrateDirectory(migrationRequest, reportProgress, async (details) => {
        const answer = await dialog.showMessageBox(window, {
          type: 'warning',
          title: mt('Klasörü taşı ve junction oluştur'),
          message: mt('Taşıma işlemi başlatılsın mı?'),
          detail: mt('Kaynak: {source}\nHedef: {target}\nBoyut: {size} GB\n\nDosyalar taşındıktan sonra doğrulanacak ve uygulamaların eski yolu güvenli biçimde kullanılmaya devam edecek. İşlem sırasında uygulamayı kapatmayın.', {
            source: details.sourcePath,
            target: details.targetPath,
            size: (details.totalBytes / (1024 ** 3)).toFixed(2)
          }),
          buttons: [mt('Taşıma İşlemini Başlat'), mt('Vazgeç')],
          defaultId: 1,
          cancelId: 1,
          noLink: true
        })
        return answer.response === 0
      }, { isCancelled: () => migrationCancelled })
    } catch (error) {
      if (error instanceof MigrationCancelledError) {
        return {
          status: 'cancelled',
          sourcePath: migrationRequest.sourcePath,
          targetPath: path.join(migrationRequest.targetDirectory, path.basename(migrationRequest.sourcePath)),
          movedBytes: 0,
          warning: mt('Taşıma durduruldu; staging temizlendi ve kaynak klasör korundu.')
        }
      }
      throw error
    } finally {
      migrationRunning = false
      autoUpdaterController?.notifyActivityChanged()
    }
  })
  registerInvokeHandler('migrator:cancel', (event) => {
    requireTrustedInvoke(event)
    if (migrationRunning) migrationCancelled = true
  })
  registerInvokeHandler('migrator:recover', async (event, request: unknown) => {
    const window = requireTrustedInvoke(event)
    if (getDiscansTestRoot()) throw new Error(mt('Taşıma kurtarma test kipinde kullanılamaz.'))
    if (
      !request ||
      typeof request !== 'object' ||
      !('sourcePath' in request) ||
      !('targetDirectory' in request) ||
      typeof request.sourcePath !== 'string' ||
      typeof request.targetDirectory !== 'string'
    ) {
      throw new Error(mt('Kurtarma isteğinin kaynak veya hedef yolu geçersiz.'))
    }
    const migrationRequest: MigrationRequest = {
      sourcePath: request.sourcePath,
      targetDirectory: request.targetDirectory
    }
    return await recoverInterruptedMigration(migrationRequest, async (details) => {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning',
        title: mt('Kesintili taşıma kurtarması'),
        message: mt('Backup ve staging öğeleri kurtarılsın mı?'),
        detail: mt('Kaynak: {source}\nHedef: {target}\nBackup geri yüklenecek ve staging temizlenecek.', {
          source: details.sourcePath,
          target: details.targetPath
        }),
        buttons: [mt('Güvenli Kurtarmayı Başlat'), mt('Vazgeç')],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      return answer.response === 0
    })
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
