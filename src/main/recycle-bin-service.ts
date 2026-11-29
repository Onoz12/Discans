import { execFile } from 'node:child_process'
import { cp, lstat, mkdir, readdir, rename, rm, writeFile, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { QuarantineRecordSummary } from '../shared/app-settings'

const execFileAsync = promisify(execFile)
const EMPTY_RECYCLE_BIN_MARKER = 'DISCANS_RECYCLE_BIN_EMPTY'

export interface QuarantineEntry {
  originalPath: string
  quarantinePath: string
  type: 'directory' | 'file'
}

export interface QuarantineRecord {
  id: string
  createdAt: number
  entries: QuarantineEntry[]
  registryBackups?: Array<{ registryPath: string; backupPath: string }>
}

const quarantineRecords = new Map<string, QuarantineRecord>()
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
  const appData = process.env.LOCALAPPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(appData, 'Discans', 'Quarantine')
}

async function loadQuarantineRecords(): Promise<void> {
  if (quarantineRecords.size > 0) return
  const root = getQuarantineRoot()
  try {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const record = JSON.parse(await readFile(path.join(root, entry.name), 'utf8')) as QuarantineRecord
        if (typeof record.id === 'string' && Array.isArray(record.entries)) {
          quarantineRecords.set(record.id, record)
        }
      } catch {
        // Corrupt or partial manifests are ignored instead of risking a restore.
      }
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      throw new Error(
        `Karantina kayıtları okunamadı: ${
          error instanceof Error ? error.message : 'Bilinmeyen dosya sistemi hatası.'
        }`
      )
    }
  }
}

async function writeQuarantineRecord(record: QuarantineRecord): Promise<void> {
  const root = getQuarantineRoot()
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, `${record.id}.json`), JSON.stringify(record), { mode: 0o600 })
}

function getRecordDirectory(record: QuarantineRecord): string {
  if (!/^[\da-f-]{36}$/i.test(record.id)) throw new Error('Karantina kaydı kimliği geçersiz.')
  const root = path.resolve(getQuarantineRoot())
  const directory = path.resolve(root, record.id)
  if (!directory.startsWith(`${root}${path.sep}`)) {
    throw new Error('Karantina kaydı izin verilen konumun dışında.')
  }
  return directory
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

export async function listQuarantineRecords(): Promise<{
  records: QuarantineRecordSummary[]
  totalBytes: number
}> {
  await loadQuarantineRecords()
  const records = await Promise.all(
    [...quarantineRecords.values()].map(async (record) => {
      const directory = getRecordDirectory(record)
      const entries = await Promise.all(
        record.entries.map(async (entry) => {
          const entryPath = path.resolve(entry.quarantinePath)
          if (!entryPath.startsWith(`${directory}${path.sep}`)) {
            throw new Error('Karantina öğesi kayıt klasörünün dışında.')
          }
          return getQuarantineEntrySize(entryPath)
        })
      )
      return {
        id: record.id,
        createdAt: record.createdAt,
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

export async function permanentlyDeleteQuarantineRecord(recordId: unknown): Promise<number> {
  if (typeof recordId !== 'string') throw new Error('Karantina kaydı seçimi geçersiz.')
  await loadQuarantineRecords()
  const record = quarantineRecords.get(recordId)
  if (!record) throw new Error('Karantina kaydı bulunamadı.')
  const directory = getRecordDirectory(record)
  let removedBytes = 0
  for (const entry of record.entries) {
    const entryPath = path.resolve(entry.quarantinePath)
    if (!entryPath.startsWith(`${directory}${path.sep}`)) {
      throw new Error('Karantina öğesi kayıt klasörünün dışında.')
    }
    removedBytes += await getQuarantineEntrySize(entryPath)
    await rm(entryPath, { recursive: true, force: true })
  }
  await rm(directory, { recursive: true, force: true })
  await rm(path.join(getQuarantineRoot(), `${record.id}.json`), { force: true })
  quarantineRecords.delete(record.id)
  return removedBytes
}

export async function cleanExpiredQuarantineRecords(
  retentionDays: 30 | 90
): Promise<{ removedRecords: number; removedBytes: number }> {
  const { records } = await listQuarantineRecords()
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
  const expired = records.filter((record) => record.createdAt < cutoff)
  let removedBytes = 0
  for (const record of expired) {
    removedBytes += await permanentlyDeleteQuarantineRecord(record.id)
  }
  return { removedRecords: expired.length, removedBytes }
}

export async function clearQuarantineRecords(): Promise<{
  removedRecords: number
  removedBytes: number
}> {
  const { records } = await listQuarantineRecords()
  let removedBytes = 0
  for (const record of records) {
    removedBytes += await permanentlyDeleteQuarantineRecord(record.id)
  }
  return { removedRecords: records.length, removedBytes }
}

export async function quarantineItems(
  items: Array<{ path: string; type: 'directory' | 'file' }>,
  registryBackups: Array<{ registryPath: string; backupPath: string }> = []
): Promise<QuarantineRecord> {
  await loadQuarantineRecords()
  for (const backup of registryBackups) {
    if (
      !isRestorableRegistryPath(backup.registryPath) ||
      !items.some((item) => item.path === backup.backupPath && item.type === 'file')
    ) {
      throw new Error('Kayıt defteri yedekleme kaydı geçersiz.')
    }
  }
  const record: QuarantineRecord = {
    id: randomUUID(),
    createdAt: Date.now(),
    entries: [],
    ...(registryBackups.length > 0 ? { registryBackups } : {})
  }
  const root = getQuarantineRoot()
  await mkdir(root, { recursive: true })

  for (const item of items) {
    const quarantinePath = path.join(root, record.id, path.basename(item.path) || 'item')
    try {
      const info = await lstat(item.path)
      if (info.isSymbolicLink()) throw new Error(`Sembolik bağlantı karantinaya alınamaz: ${item.path}`)
      if (item.type === 'directory' ? !info.isDirectory() : !info.isFile()) {
        throw new Error(`Öğe türü değişti: ${item.path}`)
      }
      await mkdir(path.dirname(quarantinePath), { recursive: true })
      try {
        await rename(item.path, quarantinePath)
      } catch (error) {
        await cp(item.path, quarantinePath, {
          recursive: item.type === 'directory',
          force: false,
          errorOnExist: true,
          preserveTimestamps: true
        })
        await rm(item.path, { recursive: item.type === 'directory', force: false })
      }
      record.entries.push({ originalPath: item.path, quarantinePath, type: item.type })
    } catch (error) {
      for (const moved of [...record.entries].reverse()) {
        try {
          await mkdir(path.dirname(moved.originalPath), { recursive: true })
          await rename(moved.quarantinePath, moved.originalPath)
        } catch {
          // The original quarantine manifest is still retained for manual recovery.
        }
      }
      throw error
    }
  }

  await writeQuarantineRecord(record)
  quarantineRecords.set(record.id, record)
  return record
}

export async function restoreQuarantineRecord(recordId: unknown): Promise<{ restoredCount: number; failures: Array<{ path: string; message: string }> }> {
  if (typeof recordId !== 'string') throw new Error('Geri alma kaydı geçersiz.')
  await loadQuarantineRecords()
  const record = quarantineRecords.get(recordId)
  if (!record) throw new Error('Geri alma kaydı bulunamadı veya süresi dolmuş.')

  let restoredCount = 0
  const failures: Array<{ path: string; message: string }> = []
  const failedRegistryBackups = new Set<string>()
  for (const backup of record.registryBackups ?? []) {
    const backupEntry = record.entries.find(
      (entry) => entry.originalPath === backup.backupPath && entry.type === 'file'
    )
    if (!isRestorableRegistryPath(backup.registryPath) || !backupEntry) {
      failedRegistryBackups.add(backup.backupPath)
      failures.push({ path: backup.registryPath, message: 'Kayıt defteri yedeği doğrulanamadı.' })
      continue
    }
    try {
      await lstat(backupEntry.quarantinePath)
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
          message: 'Kayıt girdisi zaten mevcut; üzerine yazılmadı ve yedek karantinada korundu.'
        })
        continue
      }
      await execFileAsync('reg.exe', ['import', backupEntry.quarantinePath], {
        timeout: 15_000,
        windowsHide: true
      })
    } catch (error) {
      failedRegistryBackups.add(backup.backupPath)
      failures.push({
        path: backup.registryPath,
        message: error instanceof Error ? error.message : 'Kayıt defteri geri yüklenemedi.'
      })
    }
  }

  const backupPaths = new Set((record.registryBackups ?? []).map((backup) => backup.backupPath))
  for (const entry of [...record.entries].reverse()) {
    try {
      if (backupPaths.has(entry.originalPath)) {
        if (failedRegistryBackups.has(entry.originalPath)) continue
        await rm(entry.quarantinePath, { force: true })
        restoredCount += 1
        continue
      }
      try {
        await lstat(entry.quarantinePath)
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
          await lstat(entry.originalPath)
          restoredCount += 1
          continue
        }
        throw error
      }
      const quarantineInfo = await lstat(entry.quarantinePath)
      if (entry.type === 'directory' ? !quarantineInfo.isDirectory() : !quarantineInfo.isFile()) {
        throw new Error('Karantinadaki öğe beklenen türde değil.')
      }
      try {
        await lstat(entry.originalPath)
        throw new Error(`Orijinal konum tekrar dolmuş: ${entry.originalPath}`)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      }
      await mkdir(path.dirname(entry.originalPath), { recursive: true })
      await rename(entry.quarantinePath, entry.originalPath)
      restoredCount += 1
    } catch (error) {
      failures.push({
        path: entry.originalPath,
        message: error instanceof Error ? error.message : 'Geri alma sırasında bilinmeyen hata.'
      })
    }
  }

  if (failures.length === 0) {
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
          : 'Bilinmeyen hata'
    throw new Error(`Çöp Kutusu boyutu hesaplanamadı: ${detail}`)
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
          : 'Bilinmeyen bir hata oluştu.'
    throw new Error(`Çöp Kutusu boşaltılamadı: ${detail}`)
  }
}
