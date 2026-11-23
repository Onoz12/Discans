import { execFile } from 'node:child_process'
import { cp, lstat, mkdir, readdir, rename, rm, writeFile, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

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
}

const quarantineRecords = new Map<string, QuarantineRecord>()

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
    if (code !== 'ENOENT') return
  }
}

async function writeQuarantineRecord(record: QuarantineRecord): Promise<void> {
  const root = getQuarantineRoot()
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, `${record.id}.json`), JSON.stringify(record), { mode: 0o600 })
}

export async function quarantineItems(
  items: Array<{ path: string; type: 'directory' | 'file' }>
): Promise<QuarantineRecord> {
  await loadQuarantineRecords()
  const record: QuarantineRecord = {
    id: randomUUID(),
    createdAt: Date.now(),
    entries: []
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
  for (const entry of [...record.entries].reverse()) {
    try {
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
