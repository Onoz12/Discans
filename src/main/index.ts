import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import type { TempCleanResult, TempScanResult } from '../shared/quick-cleaner'
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../shared/app-settings'
import type {
  DiskStorageNode,
  DiskStorageNodeRecord,
  DiskStorageScanSummary,
  StorageCategory,
  StorageCategoryFileSummaries
} from '../shared/disk-storage-analyzer'
import { listDiskStorageLocations, scanDiskStorage } from './disk-storage-analyzer'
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
  undoOrphanCleanup
} from './uninstaller'
import { discoverModFolders } from './game-discovery'

const execFileAsync = promisify(execFile)
const RECENT_FILE_AGE_MS = 24 * 60 * 60 * 1000
const PREVIEW_LIMIT = 8
const DISK_SCAN_CHUNK_SIZE = 8192
const DISK_PROGRESS_SEND_INTERVAL_MS = 400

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
let mainWindow: BrowserWindow | undefined
let appSettings: AppSettings = DEFAULT_APP_SETTINGS
let diskScanCache:
  | { scanId: string; summary: DiskStorageScanSummary; nodes: DiskStorageNode[] }
  | undefined

function notifyDiskScan(status: 'completed' | 'cancelled' | 'failed'): void {
  if (!appSettings.notifyScanComplete) return
  const body =
    status === 'completed'
      ? 'Disk taraması tamamlandı.'
      : status === 'cancelled'
        ? 'Disk taraması durduruldu.'
        : 'Disk taraması tamamlanamadı.'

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

async function scanTemp(): Promise<TempScanResult> {
  const requestedRoot = path.resolve(os.tmpdir())
  const root = await realpath(requestedRoot)
  const rootInfo = await lstat(root)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error('Kullanıcı geçici dosya klasörü güvenli bir dizin değil.')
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
    throw new Error('Tarama sonucu geçersiz veya süresi dolmuş. Lütfen yeniden tarayın.')
  }

  const { root, files } = currentSnapshot.scan
  const totalBytes = files.reduce((total, file) => total + file.size, 0)
  const useQuarantine = appSettings.preferQuarantine
  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Geçici dosyaları temizle',
    message: `${files.length} dosya silinecek.`,
    detail: `Yaklaşık boyut: ${formatByteEstimate(totalBytes)}. Son 24 saatte değiştirilen dosyalar ve klasörler korunur. ${
      useQuarantine
        ? 'Dosyalar karantinaya alınır ve geri yüklenebilir.'
        : 'Karantina kapalı olduğu için dosyalar kalıcı olarak silinir ve geri alınamaz.'
    }`,
    buttons: [useQuarantine ? 'Karantinaya Al' : 'Kalıcı Olarak Sil', 'Vazgeç'],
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
    for (const item of itemsToQuarantine) {
      try {
        await rm(item.path, { force: false })
        deletedFiles += 1
        deletedBytes += files.find((file) => file.absolutePath === item.path)?.size ?? 0
      } catch {
        skippedFiles += 1
      }
    }
    return { status: 'completed', deletedFiles, deletedBytes, skippedFiles }
  }
  try {
    const record = await quarantineItems(itemsToQuarantine)
    deletedFiles = record.entries.length
    deletedBytes = record.entries.reduce((total, entry) => {
      const file = files.find((item) => item.absolutePath === entry.originalPath)
      return total + (file?.size ?? 0)
    }, 0)
    return { status: 'completed', deletedFiles, deletedBytes, skippedFiles, undoId: record.id }
  } catch (error) {
    throw new Error(
      `Geçici dosyalar güvenli karantinaya alınamadı: ${
        error instanceof Error ? error.message : 'Bilinmeyen hata'
      }`
    )
  }
}

async function undoTempCleanup(undoId: unknown): Promise<TempCleanResult> {
  if (typeof undoId !== 'string') throw new Error('Geri alma kaydı geçersiz.')
  const result = await restoreQuarantineRecord(undoId)
  return {
    status: 'completed',
    deletedFiles: 0,
    deletedBytes: 0,
    skippedFiles: result.failures.length,
    restoredFiles: result.restoredCount
  }
}

async function emptyRecycleBin(window: BrowserWindow): Promise<'completed' | 'cancelled'> {
  if (process.platform !== 'win32') {
    throw new Error('Çöp Kutusu temizliği şu anda yalnızca Windows üzerinde destekleniyor.')
  }

  let estimatedBytes: number | null = null
  try {
    estimatedBytes = await estimateRecycleBinBytes()
  } catch (error) {
    console.warn('Çöp Kutusu boyut tahmini alınamadı.', error)
  }
  const sizeDetail =
    estimatedBytes === null
      ? 'Tahmini boyut hesaplanamadı.'
      : estimatedBytes === 0
        ? 'Tahmini boyut: 0 B (Çöp Kutusu boş görünüyor).'
        : `Tahmini boyut: ${formatByteEstimate(estimatedBytes)}.`

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Çöp Kutusunu boşalt',
    message: 'Windows Çöp Kutusu kalıcı olarak boşaltılacak.',
    detail: `${sizeDetail} Bu işlem geri alınamaz. Devam etmek istiyor musunuz?`,
    buttons: ['Çöp Kutusunu Boşalt', 'Vazgeç'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })

  if (confirmation.response !== 0) return 'cancelled'

  await clearRecycleBin()
  return 'completed'
}

async function openDiskItemInExplorer(value: unknown): Promise<void> {
  if (
    process.platform !== 'win32' ||
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 32_767 ||
    !path.isAbsolute(value)
  ) {
    throw new Error('Dosya Gezgini için yol geçersiz.')
  }

  let resolvedPath: string
  let itemInfo
  try {
    const requestedInfo = await lstat(value)
    if (requestedInfo.isSymbolicLink()) throw new Error('Sembolik bağlantı açılamaz.')
    resolvedPath = await realpath(value)
    itemInfo = await lstat(resolvedPath)
  } catch (error) {
    throw new Error(
      `Dosya veya klasör açılamadı: ${
        error instanceof Error ? error.message : 'Bilinmeyen hata'
      }`
    )
  }

  if (itemInfo.isDirectory()) {
    const failure = await shell.openPath(resolvedPath)
    if (failure) throw new Error(`Klasör Dosya Gezgini'nde açılamadı: ${failure}`)
    return
  }
  if (!itemInfo.isFile()) throw new Error('Yol bir dosya veya klasör değil.')
  shell.showItemInFolder(resolvedPath)
}

function isWithinOrEqual(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

async function removeCategoryItem(
  value: unknown,
  window: BrowserWindow
): Promise<{ status: 'cancelled' | 'quarantined' | 'deleted'; recordId?: string }> {
  if (
    process.platform !== 'win32' ||
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 32_767 ||
    !path.isAbsolute(value)
  ) {
    throw new Error('Silinecek kategori öğesinin yolu geçersiz.')
  }

  const requestedPath = path.resolve(value)
  let resolvedPath: string
  let itemType: 'directory' | 'file'
  try {
    const info = await lstat(requestedPath)
    if (info.isSymbolicLink()) throw new Error('Sembolik bağlantılar buradan kaldırılamaz.')
    if (!info.isDirectory() && !info.isFile()) {
      throw new Error('Yol bir dosya veya klasör değil.')
    }
    resolvedPath = await realpath(requestedPath)
    itemType = info.isDirectory() ? 'directory' : 'file'
  } catch (error) {
    throw new Error(
      `Kategori öğesi doğrulanamadı: ${
        error instanceof Error ? error.message : 'Bilinmeyen dosya sistemi hatası.'
      }`
    )
  }

  const driveRoot = path.parse(resolvedPath).root
  const localAppData =
    process.env.LOCALAPPDATA ||
    process.env.APPDATA ||
    path.join(os.homedir(), 'AppData', 'Local')
  const protectedRoots = [
    driveRoot,
    process.env.SystemRoot || path.join(driveRoot, 'Windows'),
    app.getPath('userData'),
    path.join(localAppData, 'Discans', 'Quarantine')
  ]
  if (protectedRoots.some((root) => isWithinOrEqual(path.resolve(root), resolvedPath))) {
    throw new Error('Sistem, uygulama veya karantina klasörleri kategori penceresinden kaldırılamaz.')
  }

  const useQuarantineFirst = appSettings.preferQuarantine
  const buttons = useQuarantineFirst
    ? ['Karantinaya Al', 'Kalıcı Olarak Sil', 'Vazgeç']
    : ['Kalıcı Olarak Sil', 'Karantinaya Al', 'Vazgeç']
  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Öğe kaldırma onayı',
    message: `${itemType === 'directory' ? 'Klasör' : 'Dosya'} kaldırılacak`,
    detail:
      `${resolvedPath}\n\n` +
      'Klasör seçildiyse içeriğiyle birlikte işlenir. Karantina geri alınabilir; kalıcı silme geri alınamaz. ' +
      'Paylaşılan oyun veya uygulama bileşenlerini kaldırmadığınızdan emin olun.',
    buttons,
    defaultId: buttons.length - 1,
    cancelId: 2,
    noLink: true
  })

  if (confirmation.response === 2) return { status: 'cancelled' }
  const quarantineSelected = useQuarantineFirst
    ? confirmation.response === 0
    : confirmation.response === 1

  const currentInfo = await lstat(requestedPath)
  if (
    currentInfo.isSymbolicLink() ||
    (itemType === 'directory' ? !currentInfo.isDirectory() : !currentInfo.isFile()) ||
    (await realpath(requestedPath)) !== resolvedPath
  ) {
    throw new Error('Öğe onay sırasında değişti; lütfen kategoriyi yeniden tarayın.')
  }

  if (quarantineSelected) {
    const record = await quarantineItems([{ path: resolvedPath, type: itemType }])
    return { status: 'quarantined', recordId: record.id }
  }

  await rm(resolvedPath, { recursive: itemType === 'directory', force: false })
  return { status: 'deleted' }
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
    throw new Error('Uygulama penceresi kullanılabilir değil.')
  }
  return window
}

function requireTrustedInvoke(event: IpcMainInvokeEvent): BrowserWindow {
  const window = getMainWindow()
  if (
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame
  ) {
    throw new Error('İstek güvenilir uygulama penceresinden gelmedi.')
  }
  return window
}

app.whenReady().then(async () => {
  const settingsPath = path.join(app.getPath('userData'), 'settings.json')
  try {
    appSettings = await loadAppSettings(settingsPath)
  } catch (error) {
    console.error('Discans ayarları yüklenemedi; varsayılan ayarlar kullanılacak.', error)
    appSettings = DEFAULT_APP_SETTINGS
  }
  if (process.platform === 'win32') app.setAppUserModelId('com.discans.desktop')
  createWindow()

  ipcMain.handle('app-settings:get', (event) => {
    requireTrustedInvoke(event)
    return appSettings
  })
  ipcMain.handle('app-settings:update', async (event, settings: unknown) => {
    const window = requireTrustedInvoke(event)
    appSettings = await saveAppSettings(settingsPath, settings)
    applyWindowStartupBehavior(window, appSettings.windowStartupBehavior)
    return appSettings
  })
  ipcMain.handle('quarantine:list', (event) => {
    requireTrustedInvoke(event)
    return listQuarantineRecords()
  })
  ipcMain.handle('quarantine:restore', (event, recordId: unknown) => {
    requireTrustedInvoke(event)
    return restoreQuarantineRecord(recordId)
  })
  ipcMain.handle('quarantine:delete', (event, recordId: unknown) => {
    requireTrustedInvoke(event)
    return permanentlyDeleteQuarantineRecord(recordId)
  })
  ipcMain.handle('quarantine:clean-expired', (event, retentionDays: unknown) => {
    requireTrustedInvoke(event)
    if (retentionDays !== 30 && retentionDays !== 90) {
      throw new Error('Karantina saklama süresi geçersiz.')
    }
    return cleanExpiredQuarantineRecords(retentionDays)
  })
  ipcMain.handle('quarantine:clear', (event) => {
    requireTrustedInvoke(event)
    return clearQuarantineRecords()
  })

  ipcMain.handle('quick-cleaner:scan-temp', (event) => {
    requireTrustedInvoke(event)
    return scanTemp()
  })
  ipcMain.handle('quick-cleaner:clean-temp', (event, scanId: unknown) =>
    cleanTemp(scanId, requireTrustedInvoke(event))
  )
  ipcMain.handle('quick-cleaner:undo-temp-cleanup', (event, undoId: unknown) => {
    requireTrustedInvoke(event)
    return undoTempCleanup(undoId)
  })
  ipcMain.handle('quick-cleaner:empty-recycle-bin', (event) =>
    emptyRecycleBin(requireTrustedInvoke(event))
  )
  ipcMain.handle('disk-storage-analyzer:list-locations', (event) => {
    requireTrustedInvoke(event)
    return listDiskStorageLocations()
  })
  ipcMain.handle('disk-storage-analyzer:open-in-explorer', (event, itemPath: unknown) => {
    requireTrustedInvoke(event)
    return openDiskItemInExplorer(itemPath)
  })
  ipcMain.handle('disk-storage-analyzer:remove-category-item', (event, itemPath: unknown) =>
    removeCategoryItem(itemPath, requireTrustedInvoke(event))
  )
  ipcMain.handle('disk-storage-analyzer:choose-folder', async (event) => {
    const selection = await dialog.showOpenDialog(requireTrustedInvoke(event), {
      title: 'Taranacak klasörü seçin',
      properties: ['openDirectory']
    })
    return selection.canceled ? null : selection.filePaths[0] ?? null
  })
  ipcMain.handle('disk-storage-analyzer:scan', async (event, folderPath: unknown) => {
    if (typeof folderPath !== 'string') {
      throw new Error('Tarama yolu metin biçiminde olmalıdır.')
    }
    requireTrustedInvoke(event)
    if (diskScanRunning) throw new Error('Başka bir disk taraması devam ediyor.')
    diskScanRunning = true
    diskScanPaused = false
    diskScanCancelled = false
    diskScanCache = undefined
    let outcome: 'completed' | 'cancelled' | 'failed' = 'failed'
    try {
      let lastProgressSentAt = 0
      const result = await scanDiskStorage(folderPath, (progress) => {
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
      const pendingNodes: Array<{ node: DiskStorageNode; parentCategory: DiskStorageNode['category'] | null }> = [
        { node: rootNode, parentCategory: null }
      ]
      const fileSummaries = createFileSummaries()
      const modFolders: DiskStorageScanSummary['modFolders'] = []
      while (pendingNodes.length > 0) {
        const current = pendingNodes.pop()
        if (!current) continue
        const { node, parentCategory } = current
        nodes.push(node)
        if (
          node.type === 'directory' &&
          node.category === 'mod-tool' &&
          parentCategory !== 'mod-tool'
        ) {
          modFolders.push({
            name: node.name,
            path: node.path,
            sizeBytes: node.sizeBytes,
            confidence: 'medium',
            reason: 'Dosya yolu mod/patch kalıbıyla eşleşti; uygulama bağlantısı doğrulanmadı.'
          })
        }
        if (node.type === 'file') {
          fileSummaries[node.category].count += 1
          recordLargestFile(fileSummaries[node.category].topFiles, node)
          if (node.category !== 'media' && node.sizeBytes >= 100 * 1024 * 1024) {
            const mediaSummary = fileSummaries.media
            mediaSummary.count += 1
            mediaSummary.largeFileBytes += node.sizeBytes
            recordLargestFile(mediaSummary.topFiles, node)
          }
        }
        for (let index = node.children.length - 1; index >= 0; index -= 1) {
          pendingNodes.push({ node: node.children[index], parentCategory: node.category })
        }
        if (nodes.length % DISK_SCAN_CHUNK_SIZE === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }
      try {
        const modDiscovery = await discoverModFolders()
        for (const folder of modDiscovery.folders) {
          if (modFolders.some((existing) => existing.path === folder.path)) continue
          const matchingNode = nodes.find(
            (node) =>
              node.type === 'directory' &&
              node.path.toLocaleLowerCase('en-US') === folder.path.toLocaleLowerCase('en-US')
          )
          modFolders.push({
            name: folder.name,
            path: folder.path,
            sizeBytes: matchingNode?.sizeBytes ?? 0,
            confidence: folder.confidence,
            reason: folder.reason
          })
        }
      } catch {
        // Mod Manager discovery is optional; the disk scan remains usable.
      }
      const scanId = randomUUID()
      const { children: _children, ...summary } = result
      const scanSummary: DiskStorageScanSummary = {
        ...summary,
        scanId,
        nodeCount: nodes.length,
        fileSummaries,
        modFolders: modFolders
          .sort((left, right) => right.sizeBytes - left.sizeBytes)
          .slice(0, 20)
      }
      diskScanCache = { scanId, summary: scanSummary, nodes }
      outcome = 'completed'
      return scanSummary
    } catch (error) {
      if (diskScanCancelled) outcome = 'cancelled'
      throw error
    } finally {
      diskScanRunning = false
      notifyDiskScan(outcome)
    }
  })
  ipcMain.handle(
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
        throw new Error('Tarama sonucu parçası isteği geçersiz veya süresi dolmuş.')
      }

      return diskScanCache.nodes.slice(offset, offset + limit).map((node) => ({
        name: node.name,
        path: node.path,
        parentPath: node.path === diskScanCache?.summary.rootPath ? null : path.dirname(node.path),
        type: node.type,
        sizeBytes: node.sizeBytes,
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
  ipcMain.handle('disk-storage-analyzer:release-result', (event, scanId: unknown) => {
    requireTrustedInvoke(event)
    if (typeof scanId === 'string' && diskScanCache?.scanId === scanId) {
      diskScanCache = undefined
    }
  })
  ipcMain.handle('disk-storage-analyzer:pause', (event) => {
    requireTrustedInvoke(event)
    if (diskScanRunning) diskScanPaused = true
  })
  ipcMain.handle('disk-storage-analyzer:resume', (event) => {
    requireTrustedInvoke(event)
    diskScanPaused = false
  })
  ipcMain.handle('disk-storage-analyzer:cancel', (event) => {
    requireTrustedInvoke(event)
    if (diskScanRunning) {
      diskScanCancelled = true
      diskScanPaused = false
    }
  })
  ipcMain.handle('uninstaller:list-applications', (event) => {
    requireTrustedInvoke(event)
    return listInstalledApplications()
  })
  ipcMain.handle('uninstaller:open-install-location', (event, appId: unknown) => {
    requireTrustedInvoke(event)
    return openApplicationInstallLocation(appId)
  })
  ipcMain.handle('uninstaller:get-icon', (event, appId: unknown) => {
    requireTrustedInvoke(event)
    return getInstalledApplicationIcon(appId)
  })
  ipcMain.handle('uninstaller:launch', (event, appId: unknown) =>
    launchApplicationUninstaller(
      appId,
      requireTrustedInvoke(event),
      appSettings.backupRegistryBeforeUninstall
    )
  )
  ipcMain.handle('uninstaller:scan-leftovers', (event, appId: unknown, depth: unknown) => {
    requireTrustedInvoke(event)
    return scanApplicationLeftovers(appId, depth)
  })
  ipcMain.handle(
    'uninstaller:clean-leftovers',
    (event, scanId: unknown, candidateIds: unknown) =>
      cleanApplicationLeftovers(
        scanId,
        candidateIds,
        requireTrustedInvoke(event),
        appSettings.preferQuarantine
      )
  )
  ipcMain.handle('uninstaller:undo-cleanup', (event, undoId: unknown) => {
    requireTrustedInvoke(event)
    return undoApplicationLeftoverCleanup(undoId)
  })
  ipcMain.handle('uninstaller:scan-orphans', (event) => {
    requireTrustedInvoke(event)
    return scanOrphanLeftovers()
  })
  ipcMain.handle('uninstaller:clean-orphans', (event, scanId: unknown, candidateIds: unknown) =>
    cleanOrphanLeftovers(
      scanId,
      candidateIds,
      requireTrustedInvoke(event),
      appSettings.preferQuarantine
    )
  )
  ipcMain.handle('uninstaller:undo-orphan-cleanup', (event, undoId: unknown) => {
    requireTrustedInvoke(event)
    return undoOrphanCleanup(undoId)
  })
  ipcMain.handle('migrator:list-drives', (event) => {
    requireTrustedInvoke(event)
    return listDiskStorageLocations()
  })
  ipcMain.handle('migrator:choose-source-folder', async (event) => {
    const selection = await dialog.showOpenDialog(requireTrustedInvoke(event), {
      title: 'Taşınacak kaynak klasörü seçin',
      properties: ['openDirectory']
    })
    return selection.canceled ? null : selection.filePaths[0] ?? null
  })
  ipcMain.handle('migrator:choose-target-directory', async (event) => {
    const selection = await dialog.showOpenDialog(requireTrustedInvoke(event), {
      title: 'Hedef sürücüdeki klasörü seçin',
      properties: ['openDirectory', 'createDirectory']
    })
    return selection.canceled ? null : selection.filePaths[0] ?? null
  })
  ipcMain.handle('migrator:start', async (event, request: unknown) => {
    const window = requireTrustedInvoke(event)
    if (migrationRunning) throw new Error('Başka bir klasör taşıma işlemi devam ediyor.')
    if (
      !request ||
      typeof request !== 'object' ||
      !('sourcePath' in request) ||
      !('targetDirectory' in request) ||
      typeof request.sourcePath !== 'string' ||
      typeof request.targetDirectory !== 'string'
    ) {
      throw new Error('Taşıma isteğinin kaynak veya hedef yolu geçersiz.')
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
        'Bu klasör için yarıda kalmış staging veya backup bulundu. Taşıma başlamadan önce Kurtarımı çalıştırın.'
      )
    }
    migrationRunning = true
    migrationCancelled = false
    try {
      return await migrateDirectory(migrationRequest, reportProgress, async (details) => {
        const answer = await dialog.showMessageBox(window, {
          type: 'warning',
          title: 'Klasörü taşı ve junction oluştur',
          message: 'Taşıma işlemi başlatılsın mı?',
          detail: `Kaynak: ${details.sourcePath}\nHedef: ${details.targetPath}\nBoyut: ${(details.totalBytes / (1024 ** 3)).toFixed(2)} GB\n\nDosyalar taşındıktan sonra doğrulanacak ve uygulamaların eski yolu güvenli biçimde kullanılmaya devam edecek. İşlem sırasında uygulamayı kapatmayın.`,
          buttons: ['Taşıma İşlemini Başlat', 'Vazgeç'],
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
          warning: 'Taşıma durduruldu; staging temizlendi ve kaynak klasör korundu.'
        }
      }
      throw error
    } finally {
      migrationRunning = false
    }
  })
  ipcMain.handle('migrator:cancel', (event) => {
    requireTrustedInvoke(event)
    if (migrationRunning) migrationCancelled = true
  })
  ipcMain.handle('migrator:recover', async (event, request: unknown) => {
    const window = requireTrustedInvoke(event)
    if (
      !request ||
      typeof request !== 'object' ||
      !('sourcePath' in request) ||
      !('targetDirectory' in request) ||
      typeof request.sourcePath !== 'string' ||
      typeof request.targetDirectory !== 'string'
    ) {
      throw new Error('Kurtarma isteğinin kaynak veya hedef yolu geçersiz.')
    }
    const migrationRequest: MigrationRequest = {
      sourcePath: request.sourcePath,
      targetDirectory: request.targetDirectory
    }
    return await recoverInterruptedMigration(migrationRequest, async (details) => {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Kesintili taşıma kurtarması',
        message: 'Backup ve staging öğeleri kurtarılsın mı?',
        detail: `Kaynak: ${details.sourcePath}\nHedef: ${details.targetPath}\nBackup geri yüklenecek ve staging temizlenecek.`,
        buttons: ['Güvenli Kurtarmayı Başlat', 'Vazgeç'],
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
