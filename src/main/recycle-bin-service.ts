import { execFile } from 'node:child_process'
import {
  cp,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  statfs,
  writeFile,
  readFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { QuarantineRecordSummary } from '../shared/app-settings'
import { assertDiscansTestPath, getDiscansTestRoot } from './discans-test-scope.ts'
import {
  describeFileOperationError,
  isProcessElevated,
  runElevatedCleanup,
  runElevatedRestore,
  type ElevatedRestoreItemPlan,
  type ElevatedRestoreRegistryPlan
} from './elevated-quarantine.ts'
import { isProtectedPath } from './protected-paths.ts'
import { mt } from './i18n.ts'

const execFileAsync = promisify(execFile)
const EMPTY_RECYCLE_BIN_MARKER = 'DISCANS_RECYCLE_BIN_EMPTY'

export interface QuarantineEntry {
  originalPath: string
  quarantinePath: string
  type: 'directory' | 'file'
  moved?: boolean
}

export interface QuarantineRecord {
  id: string
  createdAt: number
  entries: QuarantineEntry[]
  status?: 'pending' | 'committed'
  registryBackups?: Array<{ registryPath: string; backupPath: string }>
  elevated?: boolean
}

export interface QuarantineOptions {
  rename?: (sourcePath: string, destinationPath: string) => Promise<void>
  copy?: (
    sourcePath: string,
    destinationPath: string,
    options: {
      recursive: boolean
      force: false
      errorOnExist: true
      preserveTimestamps: true
    }
  ) => Promise<void>
  getDriveQuarantineRoot?: (originalPath: string) => string
}

const quarantineRecords = new Map<string, QuarantineRecord>()
let loadedQuarantineRoot: string | undefined
const RESTORABLE_REGISTRY_ROOTS = [
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_LOCAL_MACHINE\\SOFTWARE',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node',
  'HKEY_CURRENT_USER\\SOFTWARE',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node'
]

function isRestorableRegistryPath(registryPath: string): boolean {
  const normalizedPath = registryPath.toLocaleLowerCase('en-US')
  return RESTORABLE_REGISTRY_ROOTS.some((root) =>
    normalizedPath.startsWith(`${root.toLocaleLowerCase('en-US')}\\`)
  )
}

function getQuarantineRoot(): string {
  const testRoot = getDiscansTestRoot()
  if (testRoot) return path.join(testRoot, '.discans-test-quarantine')
  const appData = process.env.LOCALAPPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(appData, 'Discans', 'Quarantine')
}

function getDriveQuarantineRoot(originalPath: string, options: QuarantineOptions = {}): string {
  if (options.getDriveQuarantineRoot) {
    return options.getDriveQuarantineRoot(originalPath)
  }
  const testRoot = getDiscansTestRoot()
  if (testRoot) return path.join(testRoot, '.discans-test-quarantine')
  const driveRoot = path.parse(path.resolve(originalPath)).root
  return path.join(driveRoot, '.discans-quarantine')
}

function getRecordDirectory(record: QuarantineRecord): string {
  return getRecordDirectoryById(record.id)
}

function getRecordDirectoryById(recordId: string): string {
  if (!/^[\da-f-]{36}$/i.test(recordId)) throw new Error(mt('Karantina kaydı kimliği geçersiz.'))
  return path.resolve(getQuarantineRoot(), recordId)
}

function isWithinDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function getRecordEntryDirectory(
  record: QuarantineRecord,
  entry: QuarantineEntry,
  options: QuarantineOptions = {}
): string {
  const centralDirectory = getRecordDirectory(record)
  const entryPath = path.resolve(entry.quarantinePath)
  if (isWithinDirectory(centralDirectory, entryPath)) return centralDirectory
  const driveDirectory = path.resolve(getDriveQuarantineRoot(entry.originalPath, options), record.id)
  if (isWithinDirectory(driveDirectory, entryPath)) return driveDirectory
  throw new Error(mt('Karantina öğesi kayıt klasörünün dışında.'))
}

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await lstat(candidate)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

async function loadQuarantineRecords(): Promise<void> {
  const root = getQuarantineRoot()
  if (loadedQuarantineRoot !== root) {
    quarantineRecords.clear()
    loadedQuarantineRoot = root
  } else if (quarantineRecords.size > 0) {
    return
  }
  try {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const record = JSON.parse(await readFile(path.join(root, entry.name), 'utf8')) as QuarantineRecord
        if (typeof record.id === 'string' && Array.isArray(record.entries)) {
          quarantineRecords.set(record.id, {
            ...record,
            status: record.status === 'pending' ? 'pending' : 'committed'
          })
        }
      } catch {
        // Corrupt or partial manifests are ignored instead of risking a restore.
      }
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      throw new Error(
        mt('Karantina kayıtları okunamadı: {error}', {
          error: error instanceof Error ? error.message : mt('Bilinmeyen dosya sistemi hatası.')
        })
      )
    }
  }
}

async function writeQuarantineRecord(record: QuarantineRecord): Promise<void> {
  const root = getQuarantineRoot()
  await mkdir(root, { recursive: true })
  const recordPath = path.join(root, `${record.id}.json`)
  const temporaryPath = `${recordPath}.tmp-${randomUUID()}`
  try {
    await writeFile(temporaryPath, JSON.stringify(record), { mode: 0o600 })
    await rename(temporaryPath, recordPath)
  } catch (error) {
    try {
      await rm(temporaryPath, { force: true })
    } catch (cleanupError) {
      throw new Error(
        mt('Karantina kaydı yazılamadı: {error} Geçici kayıt temizlenemedi: {cleanupError}', {
          error: error instanceof Error ? error.message : mt('Bilinmeyen hata.'),
          cleanupError: cleanupError instanceof Error ? cleanupError.message : mt('Bilinmeyen hata.')
        })
      )
    }
    throw error
  }
}

async function getQuarantineEntrySize(entryPath: string): Promise<number> {
  let info
  try {
    info = await lstat(entryPath)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return 0
    throw error
  }
  if (info.isSymbolicLink()) return 0
  if (info.isFile()) return info.size
  if (!info.isDirectory()) return 0
  const entries = await readdir(entryPath, { withFileTypes: true })
  const sizes = await Promise.all(
    entries.map((entry) => getQuarantineEntrySize(path.join(entryPath, entry.name)))
  )
  return sizes.reduce((total, size) => total + size, 0)
}

async function assertDestinationHasSpace(sourcePath: string, destinationDirectory: string): Promise<void> {
  const requiredBytes = await getQuarantineEntrySize(sourcePath)
  let freeBytes: number
  try {
    const fileSystem = await statfs(destinationDirectory)
    freeBytes = Number(fileSystem.bavail) * Number(fileSystem.bsize)
  } catch (error) {
    throw new Error(
      mt('Hedef konumun boş alanı kontrol edilemedi: {error}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen dosya sistemi hatası.')
      })
    )
  }
  if (!Number.isFinite(freeBytes) || freeBytes < requiredBytes) {
    throw new Error(
      mt('Hedef konumda yeterli boş alan yok. Gerekli: {required} bayt, kullanılabilir: {available} bayt.', {
        required: requiredBytes,
        available: Number.isFinite(freeBytes) ? freeBytes : 0
      })
    )
  }
}

async function moveWithFallback(
  sourcePath: string,
  destinationPath: string,
  type: QuarantineEntry['type'],
  options: QuarantineOptions = {}
): Promise<void> {
  if (await pathExists(destinationPath)) {
    throw new Error(mt('Hedef konum tekrar dolmuş: {path}', { path: destinationPath }))
  }
  const move = options.rename ?? rename
  try {
    await move(sourcePath, destinationPath)
    return
  } catch {
    const temporaryPath = path.join(
      path.dirname(destinationPath),
      `.${path.basename(destinationPath)}.discans-copy-${randomUUID()}`
    )
    await assertDestinationHasSpace(sourcePath, path.dirname(destinationPath))
    try {
      await (options.copy ?? cp)(sourcePath, temporaryPath, {
        recursive: type === 'directory',
        force: false,
        errorOnExist: true,
        preserveTimestamps: true
      })
      const sourceSize = await getQuarantineEntrySize(sourcePath)
      const copiedSize = await getQuarantineEntrySize(temporaryPath)
      if (sourceSize !== copiedSize) {
        throw new Error(
          mt('Kopyalama boyut doğrulaması başarısız: {sourceSize} bayt kaynak, {copiedSize} bayt kopya.', {
            sourceSize,
            copiedSize
          })
        )
      }
      await rename(temporaryPath, destinationPath)
    } catch (error) {
      try {
        await rm(temporaryPath, { recursive: type === 'directory', force: true })
      } catch (cleanupError) {
        throw new Error(
          mt('{error} Kısmi kopya temizlenemedi ({path}): {cleanupError}', {
            error: error instanceof Error ? error.message : mt('Kopyalama başarısız.'),
            path: temporaryPath,
            cleanupError: cleanupError instanceof Error ? cleanupError.message : mt('Bilinmeyen hata.')
          })
        )
      }
      throw error
    }

    await rm(sourcePath, { recursive: type === 'directory', force: false })
  }
}

export async function listQuarantineRecords(options: QuarantineOptions = {}): Promise<{
  records: QuarantineRecordSummary[]
  totalBytes: number
}> {
  await loadQuarantineRecords()
  const records = await Promise.all(
    [...quarantineRecords.values()].map(async (record) => {
      const entries = await Promise.all(
        record.entries.map(async (entry) => {
          const entryPath = path.resolve(entry.quarantinePath)
          getRecordEntryDirectory(record, entry, options)
          return getQuarantineEntrySize(entryPath)
        })
      )
      return {
        id: record.id,
        createdAt: record.createdAt,
        status: record.status ?? 'committed',
        itemCount: record.entries.length,
        sizeBytes: entries.reduce((total, size) => total + size, 0),
        paths: record.entries.map(
          (entry) =>
            record.registryBackups?.find((backup) => backup.backupPath === entry.originalPath)
              ?.registryPath ?? entry.originalPath
        )
      }
    })
  )
  records.sort((left, right) => right.createdAt - left.createdAt)
  return {
    records,
    totalBytes: records.reduce((total, record) => total + record.sizeBytes, 0)
  }
}

export async function permanentlyDeleteQuarantineRecord(
  recordId: unknown,
  options: QuarantineOptions = {}
): Promise<number> {
  if (typeof recordId !== 'string') throw new Error(mt('Karantina kaydı seçimi geçersiz.'))
  await loadQuarantineRecords()
  const record = quarantineRecords.get(recordId)
  if (!record) throw new Error(mt('Karantina kaydı bulunamadı.'))
  const directory = getRecordDirectory(record)
  let removedBytes = 0
  const entryDirectories = new Set<string>()
  for (const entry of record.entries) {
    const entryPath = path.resolve(entry.quarantinePath)
    entryDirectories.add(getRecordEntryDirectory(record, entry, options))
    removedBytes += await getQuarantineEntrySize(entryPath)
    await rm(entryPath, { recursive: true, force: true })
  }
  for (const entryDirectory of entryDirectories) {
    await rm(entryDirectory, { recursive: true, force: true })
  }
  await rm(directory, { recursive: true, force: true })
  await rm(path.join(getQuarantineRoot(), `${record.id}.json`), { force: true })
  quarantineRecords.delete(record.id)
  return removedBytes
}

export async function cleanExpiredQuarantineRecords(
  retentionDays: 30 | 90,
  options: QuarantineOptions = {}
): Promise<{ removedRecords: number; removedBytes: number }> {
  const { records } = await listQuarantineRecords(options)
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
  const expired = records.filter((record) => record.createdAt < cutoff)
  let removedBytes = 0
  for (const record of expired) {
    removedBytes += await permanentlyDeleteQuarantineRecord(record.id, options)
  }
  return { removedRecords: expired.length, removedBytes }
}

export async function clearQuarantineRecords(options: QuarantineOptions = {}): Promise<{
  removedRecords: number
  removedBytes: number
}> {
  const { records } = await listQuarantineRecords(options)
  let removedBytes = 0
  for (const record of records) {
    removedBytes += await permanentlyDeleteQuarantineRecord(record.id, options)
  }
  return { removedRecords: records.length, removedBytes }
}

async function prepareQuarantineDirectory(
  originalPath: string,
  recordId: string,
  options: QuarantineOptions
): Promise<string> {
  const driveDirectory = path.resolve(getDriveQuarantineRoot(originalPath, options), recordId)
  try {
    await mkdir(driveDirectory, { recursive: true })
    return driveDirectory
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (!['EACCES', 'EPERM', 'EROFS', 'ENOSPC'].includes(String(code))) throw error
    const centralDirectory = getRecordDirectoryById(recordId)
    await mkdir(centralDirectory, { recursive: true })
    return centralDirectory
  }
}

export async function quarantineItems(
  items: Array<{ path: string; type: 'directory' | 'file' }>,
  registryBackups: Array<{ registryPath: string; backupPath: string }> = [],
  options: QuarantineOptions = {}
): Promise<QuarantineRecord> {
  if (getDiscansTestRoot()) {
    if (registryBackups.length > 0) {
      throw new Error(mt('Test kipinde kayıt defteri yedeklemesi kullanılamaz.'))
    }
    for (const item of items) {
      await assertDiscansTestPath(item.path, mt('Karantinaya alınacak öğe'))
    }
  }
  await loadQuarantineRecords()
  for (const backup of registryBackups) {
    if (
      !isRestorableRegistryPath(backup.registryPath) ||
      !items.some((item) => item.path === backup.backupPath && item.type === 'file')
    ) {
      throw new Error(mt('Kayıt defteri yedekleme kaydı geçersiz.'))
    }
  }
  const record: QuarantineRecord = {
    id: randomUUID(),
    createdAt: Date.now(),
    entries: [],
    status: 'pending',
    ...(registryBackups.length > 0 ? { registryBackups } : {})
  }
  const entryDirectories = new Set<string>()
  try {
    for (const item of items) {
      const info = await lstat(item.path)
      if (info.isSymbolicLink()) throw new Error(mt('Sembolik bağlantı karantinaya alınamaz: {path}', { path: item.path }))
      if (item.type === 'directory' ? !info.isDirectory() : !info.isFile()) {
        throw new Error(mt('Öğe türü değişti: {path}', { path: item.path }))
      }
      const directory = await prepareQuarantineDirectory(item.path, record.id, options)
      entryDirectories.add(directory)
      record.entries.push({
        originalPath: item.path,
        quarantinePath: path.join(
          directory,
          `${record.entries.length}-${path.basename(item.path) || 'item'}`
        ),
        type: item.type,
        moved: false
      })
    }
  } catch (error) {
    await Promise.all(
      [...entryDirectories].map((directory) =>
        rm(directory, { recursive: true, force: true })
      )
    )
    throw error
  }

  let manifestWritten = false
  try {
    await writeQuarantineRecord(record)
    manifestWritten = true
    quarantineRecords.set(record.id, record)
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      const entry = record.entries[index]
      if (!item || !entry) continue
      const info = await lstat(item.path)
      if (
        info.isSymbolicLink() ||
        (item.type === 'directory' ? !info.isDirectory() : !info.isFile())
      ) {
        throw new Error(mt('Öğe türü değişti: {path}', { path: item.path }))
      }
      await moveWithFallback(item.path, entry.quarantinePath, entry.type, options)
      entry.moved = true
      await writeQuarantineRecord(record)
    }

    record.status = 'committed'
    await writeQuarantineRecord(record)
    quarantineRecords.set(record.id, record)
    return record
  } catch (error) {
    record.status = 'pending'
    const rollbackFailures: string[] = []
    for (const entry of [...record.entries].reverse()) {
      try {
        const quarantineCopyExists = await pathExists(entry.quarantinePath)
        if (!entry.moved && !quarantineCopyExists) continue
        if (!quarantineCopyExists && (await pathExists(entry.originalPath))) {
          entry.moved = false
          continue
        }
        if (await pathExists(entry.originalPath)) {
          try {
            const originalSize = await getQuarantineEntrySize(entry.originalPath)
            const copySize = await getQuarantineEntrySize(entry.quarantinePath)
            if (originalSize === copySize) {
              await rm(entry.quarantinePath, { recursive: entry.type === 'directory', force: true })
              entry.moved = false
              await writeQuarantineRecord(record)
              continue
            }
          } catch {
            // Fall through and keep both copies when the comparison fails.
          }
          rollbackFailures.push(mt('Orijinal ve karantina kopyası birlikte bulundu: {path}', { path: entry.originalPath }))
          continue
        }
        await mkdir(path.dirname(entry.originalPath), { recursive: true })
        await moveWithFallback(entry.quarantinePath, entry.originalPath, entry.type, options)
        entry.moved = false
        await writeQuarantineRecord(record)
      } catch (rollbackError) {
        rollbackFailures.push(
          rollbackError instanceof Error ? rollbackError.message : mt('Bilinmeyen geri alma hatası.')
        )
      }
    }

    if (rollbackFailures.length === 0) {
      quarantineRecords.delete(record.id)
      if (manifestWritten) {
        await rm(path.join(getQuarantineRoot(), `${record.id}.json`), { force: true })
      }
      await Promise.all(
        [...entryDirectories].map((directory) =>
          rm(directory, { recursive: true, force: true })
        )
      )
    } else {
      try {
        await writeQuarantineRecord(record)
      } catch (manifestError) {
        rollbackFailures.push(
          mt('Yarım kalan işlem kaydedilemedi: {error}', {
            error: manifestError instanceof Error ? manifestError.message : mt('Bilinmeyen hata.')
          })
        )
      }
      quarantineRecords.set(record.id, record)
      throw new Error(
        mt('{error} Yarım kalan öğeler kurtarma için korundu: {details}', {
          error: error instanceof Error ? error.message : mt('Karantina işlemi başarısız.'),
          details: rollbackFailures.join(' ')
        })
      )
    }
    throw error
  }
}

export async function quarantineLeftoversElevated(
  items: Array<{ path: string; type: 'directory' | 'file' }>,
  registryPaths: string[]
): Promise<{
  record: QuarantineRecord | null
  failures: Array<{ path: string; message: string }>
}> {
  if (process.platform !== 'win32') {
    throw new Error(mt('Yönetici izniyle temizlik yalnızca Windows üzerinde kullanılabilir.'))
  }
  const invalidRegistryPath = registryPaths.find(
    (registryPath) => !isRestorableRegistryPath(registryPath)
  )
  if (invalidRegistryPath) {
    throw new Error(mt('Kayıt defteri yolu izin verilen kaldırma alanlarında değil.'))
  }
  await loadQuarantineRecords()
  const recordId = randomUUID()
  const recordDirectory = getRecordDirectoryById(recordId)
  const itemPlans = items.map((item, index) => ({
    index,
    source: path.resolve(item.path),
    destination: path.join(recordDirectory, `${index}-${path.basename(item.path) || 'item'}`),
    type: item.type
  }))
  const registryPlans = registryPaths.map((registryPath, index) => ({
    index,
    registryPath,
    backupPath: path.join(recordDirectory, `registry-${index}.reg`)
  }))
  const resultPath = path.join(recordDirectory, '.elevated-result.json')
  await mkdir(recordDirectory, { recursive: true })
  const failures: Array<{ path: string; message: string }> = []
  let runResult
  try {
    runResult = await runElevatedCleanup(itemPlans, registryPlans, resultPath)
  } catch (error) {
    await rm(recordDirectory, { recursive: true, force: true }).catch(() => {})
    failures.push({
      path: [...items.map((item) => item.path), ...registryPaths].join(', '),
      message: describeFileOperationError(
        error instanceof Error ? error.message : mt('Yönetici izniyle temizlik başlatılamadı.')
      )
    })
    return { record: null, failures }
  }
  await rm(resultPath, { force: true }).catch(() => {})
  const entries: QuarantineEntry[] = []
  const registryBackups: Array<{ registryPath: string; backupPath: string }> = []
  for (const entry of runResult.items) {
    const plan = itemPlans[entry.index]
    if (!plan) continue
    if (entry.success) {
      entries.push({
        originalPath: plan.source,
        quarantinePath: plan.destination,
        type: plan.type,
        moved: true
      })
    } else {
      failures.push({
        path: plan.source,
        message: describeFileOperationError(entry.error ?? mt('Öğe karantinaya taşınamadı.'))
      })
    }
  }
  for (const entry of runResult.registry) {
    const plan = registryPlans[entry.index]
    if (!plan) continue
    if (entry.success) {
      const backupOriginalPath = path.join(recordDirectory, `.registry-${entry.index}.source`)
      registryBackups.push({ registryPath: plan.registryPath, backupPath: backupOriginalPath })
      entries.push({
        originalPath: backupOriginalPath,
        quarantinePath: plan.backupPath,
        type: 'file',
        moved: true
      })
    } else {
      failures.push({
        path: plan.registryPath,
        message: describeFileOperationError(entry.error ?? mt('Kayıt defteri girdisi silinemedi.'))
      })
    }
  }
  if (entries.length === 0) {
    await rm(recordDirectory, { recursive: true, force: true }).catch(() => {})
    return { record: null, failures }
  }
  const record: QuarantineRecord = {
    id: recordId,
    createdAt: Date.now(),
    entries,
    status: 'committed',
    elevated: true,
    ...(registryBackups.length > 0 ? { registryBackups } : {})
  }
  try {
    await writeQuarantineRecord(record)
  } catch (error) {
    failures.push({
      path: recordDirectory,
      message: mt('Karantina kaydı yazılamadı; taşınan öğeler korundu: {error}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen hata.')
      })
    })
    return { record: null, failures }
  }
  quarantineRecords.set(record.id, record)
  return { record, failures }
}

function isProtectedRestoreTarget(resolvedPath: string): boolean {
  const driveRoot = path.win32.parse(resolvedPath).root
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  const systemRoot = process.env.SystemRoot || path.win32.join(driveRoot, 'Windows')
  const systemDrive = path.win32.parse(systemRoot).root || driveRoot
  const baseContext = {
    systemRoot,
    quarantineRoot: getQuarantineRoot(),
    userProfile: process.env.USERPROFILE || os.homedir(),
    programFiles: [
      process.env.ProgramFiles || path.win32.join(systemDrive, 'Program Files'),
      process.env['ProgramFiles(x86)'] || path.win32.join(systemDrive, 'Program Files (x86)')
    ],
    programData: process.env.ProgramData || path.win32.join(systemDrive, 'ProgramData')
  }
  return ['Discans', 'game-system-cleaner'].some((appName) =>
    isProtectedPath(resolvedPath, { ...baseContext, userData: path.join(appData, appName) })
  )
}

// A quarantine record is a plain JSON file on disk, so its stored original path is
// not trusted: restore only goes where a delete would also have been allowed.
async function assertRestoreTargetAllowed(originalPath: unknown): Promise<void> {
  if (typeof originalPath !== 'string' || originalPath.length === 0 || originalPath.includes('\0')) {
    throw new Error(mt('Geri yükleme yolu geçersiz.'))
  }
  if (!path.isAbsolute(originalPath)) {
    throw new Error(mt('Geri yükleme yolu mutlak bir yol değil.'))
  }
  if (originalPath.split(/[\\/]+/).includes('..')) {
    throw new Error(mt('Geri yükleme yolu üst klasör (..) bölümü içeriyor.'))
  }
  if (process.platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(originalPath)) {
      throw new Error(mt('Geri yükleme yolu yerel bir sürücü yolu olmalı.'))
    }
    if (isProtectedRestoreTarget(path.win32.normalize(originalPath))) {
      throw new Error(mt('Korunan bir konuma geri yükleme reddedildi: {path}', { path: originalPath }))
    }
  }

  const ancestors: string[] = []
  for (let current = path.dirname(path.resolve(originalPath)); ; ) {
    ancestors.unshift(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  for (const ancestor of ancestors) {
    let isLink = false
    try {
      isLink = (await lstat(ancestor)).isSymbolicLink()
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') break
      throw error
    }
    if (isLink) {
      throw new Error(
        mt('Geri yükleme hedefinin üst klasörü bir bağlantı (symlink/junction) içeriyor: {path}', {
          path: ancestor
        })
      )
    }
  }
}

async function restoreElevatedQuarantineRecord(
  record: QuarantineRecord
): Promise<{ restoredCount: number; failures: Array<{ path: string; message: string }> }> {
  const failures: Array<{ path: string; message: string }> = []
  const itemPlans: ElevatedRestoreItemPlan[] = []
  const registryPlans: ElevatedRestoreRegistryPlan[] = []
  const backupByPath = new Map(
    (record.registryBackups ?? []).map((backup) => [backup.backupPath, backup] as const)
  )
  for (const entry of record.entries) {
    const backup = backupByPath.get(entry.originalPath)
    if (backup) {
      if (!isRestorableRegistryPath(backup.registryPath)) {
        failures.push({ path: backup.registryPath, message: mt('Kayıt defteri yedeği doğrulanamadı.') })
        continue
      }
      registryPlans.push({
        index: registryPlans.length,
        registryPath: backup.registryPath,
        backupPath: entry.quarantinePath
      })
      continue
    }
    try {
      getRecordEntryDirectory(record, entry)
      await assertRestoreTargetAllowed(entry.originalPath)
    } catch (error) {
      failures.push({
        path: entry.originalPath,
        message: error instanceof Error ? error.message : mt('Geri yükleme yolu doğrulanamadı.')
      })
      continue
    }
    itemPlans.push({
      index: itemPlans.length,
      originalPath: entry.originalPath,
      quarantinePath: entry.quarantinePath,
      type: entry.type
    })
  }
  let restoredCount = 0
  const recordDirectory = getRecordDirectory(record)
  const resultPath = path.join(recordDirectory, '.elevated-restore-result.json')
  if (itemPlans.length > 0 || registryPlans.length > 0) {
    try {
      const runResult = await runElevatedRestore(itemPlans, registryPlans, resultPath)
      for (const entry of runResult.items) {
        const plan = itemPlans[entry.index]
        if (!plan) continue
        if (entry.success) restoredCount += 1
        else {
          failures.push({
            path: plan.originalPath,
            message: describeFileOperationError(entry.error ?? mt('Öğe geri yüklenemedi.'))
          })
        }
      }
      for (const entry of runResult.registry) {
        const plan = registryPlans[entry.index]
        if (!plan) continue
        if (entry.success) {
          restoredCount += 1
          await rm(plan.backupPath, { force: true }).catch(() => {})
        } else {
          failures.push({
            path: plan.registryPath,
            message: describeFileOperationError(entry.error ?? mt('Kayıt defteri girdisi geri yüklenemedi.'))
          })
        }
      }
    } catch (error) {
      const message = describeFileOperationError(
        error instanceof Error ? error.message : mt('Geri yükleme başlatılamadı.')
      )
      for (const plan of itemPlans) failures.push({ path: plan.originalPath, message })
      for (const plan of registryPlans) failures.push({ path: plan.registryPath, message })
    }
  }
  await rm(resultPath, { force: true }).catch(() => {})
  if (failures.length === 0) {
    const entryDirectories = new Set<string>()
    for (const entry of record.entries) {
      try {
        entryDirectories.add(getRecordEntryDirectory(record, entry))
      } catch {
        // Entries with invalid paths were already reported as failures above.
      }
    }
    for (const directory of entryDirectories) {
      await rm(directory, { recursive: true, force: true })
    }
    await rm(recordDirectory, { recursive: true, force: true })
    quarantineRecords.delete(record.id)
    await rm(path.join(getQuarantineRoot(), `${record.id}.json`), { force: true })
  }
  return { restoredCount, failures }
}

export async function restoreQuarantineRecord(
  recordId: unknown,
  options: QuarantineOptions = {}
): Promise<{ restoredCount: number; failures: Array<{ path: string; message: string }> }> {
  if (typeof recordId !== 'string') throw new Error(mt('Geri alma kaydı geçersiz.'))
  await loadQuarantineRecords()
  const record = quarantineRecords.get(recordId)
  if (!record) throw new Error(mt('Geri alma kaydı bulunamadı veya süresi dolmuş.'))
  if (getDiscansTestRoot()) {
    for (const entry of record.entries) {
      await assertDiscansTestPath(entry.originalPath, mt('Geri yüklenecek öğe'))
      await assertDiscansTestPath(entry.quarantinePath, mt('Karantina öğesi'))
    }
    if ((record.registryBackups ?? []).length > 0) {
      throw new Error(mt('Test kipinde kayıt defteri yedeği geri yüklenemez.'))
    }
  }
  if (process.platform === 'win32' && record.elevated && !(await isProcessElevated())) {
    return restoreElevatedQuarantineRecord(record)
  }

  let restoredCount = 0
  const failures: Array<{ path: string; message: string }> = []
  const failedRegistryBackups = new Set<string>()
  const importedRegistryBackupPaths = new Map<string, string>()
  for (const backup of record.registryBackups ?? []) {
    const backupEntry = record.entries.find(
      (entry) => entry.originalPath === backup.backupPath && entry.type === 'file'
    )
    if (!isRestorableRegistryPath(backup.registryPath) || !backupEntry) {
      failedRegistryBackups.add(backup.backupPath)
      failures.push({ path: backup.registryPath, message: mt('Kayıt defteri yedeği doğrulanamadı.') })
      continue
    }
    try {
      getRecordEntryDirectory(record, backupEntry, options)
      let registryBackupPath = backupEntry.quarantinePath
      if (!(await pathExists(registryBackupPath))) {
        if (record.status !== 'pending' || !(await pathExists(backupEntry.originalPath))) {
          throw new Error(mt('Kayıt defteri yedeği karantinada bulunamadı.'))
        }
        registryBackupPath = backupEntry.originalPath
      }
      let registryKeyExists = false
      try {
        await execFileAsync('reg.exe', ['query', backup.registryPath], {
          timeout: 15_000,
          windowsHide: true
        })
        registryKeyExists = true
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error ? error.code : undefined
        const detail =
          error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
            ? error.stderr
            : error instanceof Error
              ? error.message
              : ''
        if (code !== 1 || /access is denied|access denied/i.test(detail)) {
          throw error
        }
      }
      if (registryKeyExists) {
        failedRegistryBackups.add(backup.backupPath)
        failures.push({
          path: backup.registryPath,
          message: mt('Kayıt girdisi zaten mevcut; üzerine yazılmadı ve yedek karantinada korundu.')
        })
        continue
      }
      await execFileAsync('reg.exe', ['import', registryBackupPath], {
        timeout: 15_000,
        windowsHide: true
      })
      importedRegistryBackupPaths.set(backup.backupPath, registryBackupPath)
    } catch (error) {
      failedRegistryBackups.add(backup.backupPath)
      failures.push({
        path: backup.registryPath,
        message: error instanceof Error ? error.message : mt('Kayıt defteri geri yüklenemedi.')
      })
    }
  }

  const backupPaths = new Set((record.registryBackups ?? []).map((backup) => backup.backupPath))
  for (const entry of [...record.entries].reverse()) {
    try {
      if (backupPaths.has(entry.originalPath)) {
        if (failedRegistryBackups.has(entry.originalPath)) continue
        await rm(
          importedRegistryBackupPaths.get(entry.originalPath) ?? entry.quarantinePath,
          { force: true }
        )
        restoredCount += 1
        continue
      }
      getRecordEntryDirectory(record, entry, options)
      await assertRestoreTargetAllowed(entry.originalPath)
      try {
        await lstat(entry.quarantinePath)
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
          await lstat(entry.originalPath)
          if (record.status !== 'pending' || entry.moved !== false) restoredCount += 1
          continue
        }
        throw error
      }
      const quarantineInfo = await lstat(entry.quarantinePath)
      if (entry.type === 'directory' ? !quarantineInfo.isDirectory() : !quarantineInfo.isFile()) {
        throw new Error(mt('Karantinadaki öğe beklenen türde değil.'))
      }
      try {
        await lstat(entry.originalPath)
        throw new Error(mt('Orijinal konum tekrar dolmuş: {path}', { path: entry.originalPath }))
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      }
      await mkdir(path.dirname(entry.originalPath), { recursive: true })
      await moveWithFallback(entry.quarantinePath, entry.originalPath, entry.type, options)
      restoredCount += 1
    } catch (error) {
      failures.push({
        path: entry.originalPath,
        message: error instanceof Error ? error.message : mt('Geri alma sırasında bilinmeyen hata.')
      })
    }
  }

  if (failures.length === 0) {
    const entryDirectories = new Set(
      record.entries.map((entry) => getRecordEntryDirectory(record, entry, options))
    )
    for (const entryDirectory of entryDirectories) {
      await rm(entryDirectory, { recursive: true, force: true })
    }
    quarantineRecords.delete(recordId)
    await rm(path.join(getQuarantineRoot(), `${recordId}.json`), { force: true })
  }
  return { restoredCount, failures }
}

export function isMissingRecycleBinError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false

  const nativeErrorCode =
    'nativeErrorCode' in error && typeof error.nativeErrorCode === 'number'
      ? error.nativeErrorCode
      : undefined
  if (nativeErrorCode === 2 || nativeErrorCode === 3) return true

  const message = [
    'message' in error && typeof error.message === 'string' ? error.message : '',
    'stderr' in error && typeof error.stderr === 'string' ? error.stderr : ''
  ].join('\n')
  return (
    message.includes(EMPTY_RECYCLE_BIN_MARKER) ||
    /cannot find path .*\\\$Recycle\.Bin.*does not exist/i.test(message)
  )
}

export function parseRecycleBinSize(output: string): number | null {
  const value = output.trim()
  if (!/^\d+$/.test(value)) return null
  const bytes = Number(value)
  return Number.isSafeInteger(bytes) ? bytes : null
}

export async function estimateRecycleBinBytes(): Promise<number> {
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$totalBytes = [long]0',
    '$estimateComplete = $true',
    '$scanErrors = @()',
    'foreach ($drive in [System.IO.DriveInfo]::GetDrives()) {',
    '  if (-not $drive.IsReady -or ($drive.DriveType -ne [System.IO.DriveType]::Fixed -and $drive.DriveType -ne [System.IO.DriveType]::Removable)) { continue }',
    "  $binPath = Join-Path $drive.RootDirectory.FullName '$Recycle.Bin'",
    '  if (Test-Path -LiteralPath $binPath -PathType Container) {',
    '    $users = Get-ChildItem -LiteralPath $binPath -Directory -Force -ErrorAction SilentlyContinue -ErrorVariable +scanErrors',
    '    foreach ($user in $users) {',
    "      $metadataFiles = Get-ChildItem -LiteralPath $user.FullName -Filter '$I*' -File -Force -ErrorAction SilentlyContinue -ErrorVariable +scanErrors",
    '      foreach ($metadataFile in $metadataFiles) {',
    '        try {',
    '          $metadata = [System.IO.File]::ReadAllBytes($metadataFile.FullName)',
    '          if ($metadata.Length -ge 16) { $totalBytes += [BitConverter]::ToInt64($metadata, 8) }',
    '        } catch { $estimateComplete = $false }',
    '      }',
    '    }',
    '  }',
    '}',
    'if ($scanErrors.Count -gt 0) { $estimateComplete = $false }',
    'if ($estimateComplete) { [Console]::Out.Write($totalBytes) } else { [Console]::Out.Write("unknown") }'
  ].join(' ')

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 30_000, windowsHide: true }
    )
    const bytes = parseRecycleBinSize(stdout)
    if (bytes === null) throw new Error('PowerShell returned an invalid size.')
    return bytes
  } catch (error) {
    const detail =
      error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : error instanceof Error
          ? error.message
          : mt('Bilinmeyen hata.')
    throw new Error(mt('Çöp Kutusu boyutu hesaplanamadı: {detail}', { detail }))
  }
}

export async function clearRecycleBin(): Promise<void> {
  const script = [
    'try {',
    '  Clear-RecycleBin -Force -ErrorAction Stop',
    '} catch {',
    '  $exception = $_.Exception',
    '  $nativeException = $exception',
    '  while ($nativeException.InnerException) { $nativeException = $nativeException.InnerException }',
    '  if ($exception -is [System.Management.Automation.ItemNotFoundException] -or',
    '      $nativeException -is [System.IO.DirectoryNotFoundException] -or',
    '      ($nativeException -is [System.ComponentModel.Win32Exception] -and $nativeException.NativeErrorCode -in @(2, 3)) -or',
    "      $_.FullyQualifiedErrorId -match 'PathNotFound|ItemNotFound') {",
    `    Write-Output '${EMPTY_RECYCLE_BIN_MARKER}'`,
    '    exit 0',
    '  }',
    '  [Console]::Error.WriteLine($exception.Message)',
    '  exit 1',
    '}'
  ].join(' ')

  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 30_000,
      windowsHide: true
    })
  } catch (error) {
    if (isMissingRecycleBinError(error)) return

    const detail =
      error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : error instanceof Error
          ? error.message
          : mt('Bilinmeyen bir hata oluştu.')
    throw new Error(mt('Çöp Kutusu boşaltılamadı: {detail}', { detail }))
  }
}
