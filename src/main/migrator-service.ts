import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  symlink,
  utimes
} from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { MigrationProgress, MigrationRequest, MigrationResult } from '../shared/migrator'
import { getMainIntlLocale, mt } from './i18n.ts'

interface MigrationEntry {
  relativePath: string
  type: 'directory' | 'file'
  sizeBytes: number
  modifiedAt: number
}

type ProgressReporter = (progress: MigrationProgress) => void
type Confirmation = (details: {
  sourcePath: string
  targetPath: string
  totalBytes: number
}) => Promise<boolean>

export interface MigrationControls {
  isCancelled: () => boolean
}

export class MigrationCancelledError extends Error {
  constructor() {
    super(mt('Taşıma işlemi kullanıcı tarafından durduruldu.'))
    this.name = 'MigrationCancelledError'
  }
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function formatBytes(bytes: number): string {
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

export function validateMigrationPaths(
  sourcePath: string,
  targetDirectory: string,
  platform: NodeJS.Platform = process.platform
): { sourcePath: string; targetDirectory: string; targetPath: string } {
  if (platform !== 'win32') {
    throw new Error(mt('Sürücü taşıma ve Directory Junction şu anda yalnızca Windows üzerinde destekleniyor.'))
  }
  if (
    typeof sourcePath !== 'string' ||
    typeof targetDirectory !== 'string' ||
    !sourcePath.trim() ||
    !targetDirectory.trim()
  ) {
    throw new Error(mt('Kaynak klasör ve hedef konum seçilmelidir.'))
  }
  if (!path.win32.isAbsolute(sourcePath) || !path.win32.isAbsolute(targetDirectory)) {
    throw new Error(mt('Kaynak ve hedef yolları mutlak klasör yolları olmalıdır.'))
  }

  const normalizedSource = path.win32.resolve(sourcePath)
  const normalizedTargetDirectory = path.win32.resolve(targetDirectory)
  const sourceRoot = path.win32.parse(normalizedSource).root
  const targetRoot = path.win32.parse(normalizedTargetDirectory).root
  if (
    normalizedSource === sourceRoot ||
    !/^[a-z]:\\$/i.test(sourceRoot) ||
    !/^[a-z]:\\$/i.test(targetRoot)
  ) {
    throw new Error(mt('Kaynak ve hedef, sürücü kökü değil geçerli bir yerel sürücü klasörü olmalıdır.'))
  }
  if (sourceRoot.toLocaleLowerCase('en-US') === targetRoot.toLocaleLowerCase('en-US')) {
    throw new Error(mt('Hedef sürücü kaynak sürücüden farklı olmalıdır.'))
  }

  const targetPath = path.win32.join(normalizedTargetDirectory, path.win32.basename(normalizedSource))
  if (
    targetPath.toLocaleLowerCase('en-US') === normalizedSource.toLocaleLowerCase('en-US') ||
    isWithinRoot(normalizedSource, targetPath) ||
    isWithinRoot(targetPath, normalizedSource)
  ) {
    throw new Error(mt('Kaynak ve hedef klasörler birbiriyle çakışamaz.'))
  }
  return {
    sourcePath: normalizedSource,
    targetDirectory: normalizedTargetDirectory,
    targetPath
  }
}

async function collectMigrationEntries(root: string): Promise<{
  entries: MigrationEntry[]
  totalBytes: number
}> {
  const entries: MigrationEntry[] = []
  const pending = [root]
  let totalBytes = 0

  while (pending.length > 0) {
    const directory = pending.pop()
    if (!directory) continue
    const items = await readdir(directory, { withFileTypes: true })
    for (const item of items) {
      if (item.isSymbolicLink()) {
        throw new Error(
          mt('Junction veya sembolik bağlantı içeren klasör taşınamaz: {path}', {
            path: path.join(directory, item.name)
          })
        )
      }

      const absolutePath = path.join(directory, item.name)
      const info = await lstat(absolutePath)
      if (info.isSymbolicLink()) {
        throw new Error(mt('Tarama sırasında bağlantı tespit edildi: {path}', { path: absolutePath }))
      }
      if (info.isDirectory()) {
        entries.push({
          relativePath: path.relative(root, absolutePath),
          type: 'directory',
          sizeBytes: 0,
          modifiedAt: info.mtimeMs
        })
        pending.push(absolutePath)
      } else if (info.isFile()) {
        entries.push({
          relativePath: path.relative(root, absolutePath),
          type: 'file',
          sizeBytes: info.size,
          modifiedAt: info.mtimeMs
        })
        totalBytes += info.size
      } else {
        throw new Error(mt('Desteklenmeyen dosya türü bulundu: {path}', { path: absolutePath }))
      }
    }
  }

  return { entries, totalBytes }
}

function hasSameInventory(
  left: MigrationEntry[],
  right: MigrationEntry[],
  options: { roundModifiedAtToSeconds?: boolean } = {}
): boolean {
  if (left.length !== right.length) return false
  const keys = (entries: MigrationEntry[]) =>
    entries
      .map(
        (entry) =>
          `${entry.type}\0${entry.relativePath}\0${entry.sizeBytes}\0${
            options.roundModifiedAtToSeconds
              ? Math.round(entry.modifiedAt / 1000)
              : entry.modifiedAt
          }`
      )
      .sort()
  const leftKeys = keys(left)
  const rightKeys = keys(right)
  return leftKeys.every((key, index) => key === rightKeys[index])
}

function getMigrationErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'ENOSPC') return mt('Hedef sürücüde yeterli boş alan kalmadı.')
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return mt('Kaynak veya hedef konum için erişim izni yetersiz.')
    }
    if (error.code === 'EEXIST') {
      return mt('Hedef klasör taşıma sırasında başka bir işlem tarafından oluşturuldu.')
    }
    if (error.code === 'EBUSY') {
      return mt('Dosya veya klasör kullanımda. İlgili uygulamaları kapatıp tekrar deneyin.')
    }
    if (error.code === 'EXDEV') {
      return mt('Sürücüler arası işlem beklenmedik biçimde başarısız oldu.')
    }
  }
  return error instanceof Error ? error.message : mt('Taşıma sırasında beklenmeyen hata.')
}

async function copyAndVerifyFile(
  sourcePath: string,
  targetPath: string,
  expected: MigrationEntry,
  onBytes: (bytes: number) => void
): Promise<void> {
  const sourceBefore = await lstat(sourcePath)
  if (
    !sourceBefore.isFile() ||
    sourceBefore.isSymbolicLink() ||
    sourceBefore.size !== expected.sizeBytes ||
    sourceBefore.mtimeMs !== expected.modifiedAt
  ) {
    throw new Error(mt('Kaynak dosya taramadan sonra değişti: {path}', { path: sourcePath }))
  }

  const hash = createHash('sha256')
  await pipeline(
    createReadStream(sourcePath),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk)
        onBytes(chunk.length)
        callback(null, chunk)
      }
    }),
    createWriteStream(targetPath, { flags: 'wx' })
  )

  const sourceAfter = await lstat(sourcePath)
  const targetInfo = await lstat(targetPath)
  if (
    sourceAfter.size !== expected.sizeBytes ||
    sourceAfter.mtimeMs !== expected.modifiedAt ||
    targetInfo.size !== expected.sizeBytes
  ) {
    throw new Error(mt('Dosya kopyalama doğrulaması başarısız: {path}', { path: sourcePath }))
  }

  const expectedHash = hash.digest('hex')
  const targetHash = await new Promise<string>((resolve, reject) => {
    const hasher = createHash('sha256')
    const stream = createReadStream(targetPath)
    stream.on('data', (chunk) => hasher.update(chunk))
    stream.once('error', reject)
    stream.once('end', () => resolve(hasher.digest('hex')))
  })
  if (targetHash !== expectedHash) {
    throw new Error(mt('Kopyalanan dosyanın SHA-256 doğrulaması başarısız: {path}', { path: sourcePath }))
  }
  await utimes(targetPath, new Date(), new Date(expected.modifiedAt))
}

type JunctionCreator = (targetPath: string, sourcePath: string) => Promise<void>

function validateMigrationPathsForRuntime(
  sourcePath: string,
  targetDirectory: string,
  platform: NodeJS.Platform
): { sourcePath: string; targetDirectory: string; targetPath: string } {
  if (process.platform === 'win32' || platform !== 'win32') {
    return validateMigrationPaths(sourcePath, targetDirectory, platform)
  }

  if (
    typeof sourcePath !== 'string' ||
    typeof targetDirectory !== 'string' ||
    !path.isAbsolute(sourcePath) ||
    !path.isAbsolute(targetDirectory)
  ) {
    throw new Error(mt('Kaynak ve hedef yolları mutlak klasör yolları olmalıdır.'))
  }

  const normalizedSource = path.resolve(sourcePath)
  const normalizedTargetDirectory = path.resolve(targetDirectory)
  if (normalizedSource === path.parse(normalizedSource).root) {
    throw new Error(mt('Kaynak ve hedef, sürücü kökü değil geçerli bir yerel sürücü klasörü olmalıdır.'))
  }

  const targetPath = path.join(normalizedTargetDirectory, path.basename(normalizedSource))
  if (
    targetPath === normalizedSource ||
    isWithinRoot(normalizedSource, targetPath) ||
    isWithinRoot(targetPath, normalizedSource)
  ) {
    throw new Error(mt('Kaynak ve hedef klasörler birbiriyle çakışamaz.'))
  }
  return { sourcePath: normalizedSource, targetDirectory: normalizedTargetDirectory, targetPath }
}

export async function migrateDirectory(
  request: MigrationRequest,
  reportProgress: ProgressReporter,
  confirm: Confirmation,
  controls?: MigrationControls,
  platform: NodeJS.Platform = process.platform,
  createJunction: JunctionCreator = (targetPath, sourcePath) =>
    symlink(targetPath, sourcePath, 'junction')
): Promise<MigrationResult> {
  if (platform !== 'win32') {
    throw new Error(mt('Sürücü taşıma ve Directory Junction şu anda yalnızca Windows üzerinde destekleniyor.'))
  }

  reportProgress({
    status: 'validating',
    progress: 0,
    copiedBytes: 0,
    totalBytes: 0,
    currentPath: request.sourcePath,
    message: mt('Kaynak ve hedef doğrulanıyor…')
  })

  const initialPaths = validateMigrationPathsForRuntime(
    request.sourcePath,
    request.targetDirectory,
    platform
  )
  const sourceInfo = await lstat(initialPaths.sourcePath)
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
    throw new Error(mt('Kaynak yolu junction olmayan gerçek bir klasör olmalıdır.'))
  }
  const sourcePath = await realpath(initialPaths.sourcePath)
  if (sourcePath.toLocaleLowerCase('en-US') !== initialPaths.sourcePath.toLocaleLowerCase('en-US')) {
    throw new Error(mt('Kaynak klasör bir junction veya sembolik bağlantı üzerinden seçilmiş.'))
  }

  const targetDirectoryInfo = await lstat(initialPaths.targetDirectory)
  if (!targetDirectoryInfo.isDirectory() || targetDirectoryInfo.isSymbolicLink()) {
    throw new Error(mt('Hedef konum erişilebilir, gerçek bir klasör olmalıdır.'))
  }
  const targetDirectory = await realpath(initialPaths.targetDirectory)
  const paths = validateMigrationPathsForRuntime(sourcePath, targetDirectory, platform)
  const sourceParent = path.dirname(sourcePath)
  const sourceParentInfo = await lstat(sourceParent)
  if (!sourceParentInfo.isDirectory() || sourceParentInfo.isSymbolicLink()) {
    throw new Error(mt('Kaynak klasörün üst dizini güvenli şekilde doğrulanamadı.'))
  }
  if (await realpath(sourceParent) !== sourceParent) {
    throw new Error(mt('Kaynak klasörün üst dizini bir bağlantı üzerinden seçilmiş.'))
  }

  try {
    await lstat(paths.targetPath)
    throw new Error(mt('Hedefte aynı adlı klasör zaten var: {path}', { path: paths.targetPath }))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      // The target path is clear.
    } else {
      throw error
    }
  }

  const { entries, totalBytes } = await collectMigrationEntries(sourcePath)
  const targetFileSystem = await statfs(targetDirectory)
  const freeBytes = Number(targetFileSystem.bavail) * Number(targetFileSystem.bsize)
  if (!Number.isFinite(freeBytes) || freeBytes < totalBytes) {
    throw new Error(
      mt('Hedef sürücüde yeterli alan yok. Gerekli: {required}, kullanılabilir: {available}.', {
        required: formatBytes(totalBytes),
        available: formatBytes(Number.isFinite(freeBytes) ? freeBytes : 0)
      })
    )
  }

  reportProgress({
    status: 'validating',
    progress: 0,
    copiedBytes: 0,
    totalBytes,
    currentPath: sourcePath,
    message: mt('{count} öğe, {size} doğrulandı.', {
      count: entries.length.toLocaleString(getMainIntlLocale()),
      size: formatBytes(totalBytes)
    })
  })

  if (!(await confirm({ sourcePath, targetPath: paths.targetPath, totalBytes }))) {
    return {
      status: 'cancelled',
      sourcePath,
      targetPath: paths.targetPath,
      movedBytes: 0
    }
  }

  const checkCancellation = () => {
    if (controls?.isCancelled()) throw new MigrationCancelledError()
  }
  checkCancellation()

  const stagingPath = path.join(
    targetDirectory,
    `.${path.basename(sourcePath)}.discans-migrating-${randomUUID()}`
  )
  const backupPath = path.join(
    sourceParent,
    `.${path.basename(sourcePath)}.discans-backup-${randomUUID()}`
  )
  let stagingCreated = false
  let sourceMovedToBackup = false
  let targetPublished = false
  let junctionCreated = false
  let copiedBytes = 0
  let lastProgressAt = 0

  try {
    await mkdir(stagingPath)
    stagingCreated = true
    const directories = entries.filter((entry) => entry.type === 'directory')
    for (const entry of directories) {
      checkCancellation()
      const directoryPath = path.join(stagingPath, entry.relativePath)
      await mkdir(directoryPath, { recursive: true })
    }

    const files = entries.filter((entry) => entry.type === 'file')
    for (const entry of files) {
      checkCancellation()
      const sourceFile = path.join(sourcePath, entry.relativePath)
      const targetFile = path.join(stagingPath, entry.relativePath)
      await mkdir(path.dirname(targetFile), { recursive: true })
      await copyAndVerifyFile(sourceFile, targetFile, entry, (bytes) => {
        copiedBytes += bytes
        if (Date.now() - lastProgressAt >= 100 || copiedBytes >= totalBytes) {
          lastProgressAt = Date.now()
          reportProgress({
            status: 'copying',
            progress: totalBytes === 0 ? 100 : Math.min((copiedBytes / totalBytes) * 100, 100),
            copiedBytes,
            totalBytes,
            currentPath: sourceFile,
            message: mt('Kopyalanıyor: {name}', { name: path.basename(sourceFile) })
          })
        }
      })
    }

    for (const entry of [...directories].sort(
      (left, right) => right.relativePath.length - left.relativePath.length
    )) {
      await utimes(path.join(stagingPath, entry.relativePath), new Date(), new Date(entry.modifiedAt))
    }

    reportProgress({
      status: 'verifying',
      progress: 100,
      copiedBytes,
      totalBytes,
      currentPath: stagingPath,
      message: mt('Kopya doğrulandı. Junction hazırlanıyor…')
    })

    const stagedInventory = await collectMigrationEntries(stagingPath)
    if (
      stagedInventory.totalBytes !== totalBytes ||
      !hasSameInventory(entries, stagedInventory.entries, { roundModifiedAtToSeconds: true })
    ) {
      throw new Error(mt('Hedef kopya kaynak klasörle aynı değil; kaynak korunarak işlem durduruldu.'))
    }
    const currentSourceInventory = await collectMigrationEntries(sourcePath)
    if (
      currentSourceInventory.totalBytes !== totalBytes ||
      !hasSameInventory(entries, currentSourceInventory.entries)
    ) {
      throw new Error(
        mt('Kaynak klasör kopyalama sırasında değişti. Kaynak korunarak işlem durduruldu; yeniden tarayıp deneyin.')
      )
    }

    reportProgress({
      status: 'switching',
      progress: 100,
      copiedBytes,
      totalBytes,
      currentPath: sourcePath,
      message: mt('Kaynak klasör korunarak Directory Junction oluşturuluyor…')
    })
    checkCancellation()
    await rename(sourcePath, backupPath)
    sourceMovedToBackup = true
    try {
      await rename(stagingPath, paths.targetPath)
      stagingCreated = false
      targetPublished = true
      await createJunction(paths.targetPath, sourcePath)
      junctionCreated = true
      const resolvedJunctionTarget = await realpath(sourcePath)
      if (resolvedJunctionTarget.toLocaleLowerCase('en-US') !== paths.targetPath.toLocaleLowerCase('en-US')) {
        throw new Error(mt('Oluşturulan junction hedef doğrulamasından geçmedi.'))
      }
    } catch (error) {
      if (junctionCreated) {
        await rm(sourcePath, { force: true })
        junctionCreated = false
      }
      if (sourceMovedToBackup) {
        await rename(backupPath, sourcePath)
        sourceMovedToBackup = false
      }
      throw error
    }

    let warning: string | undefined
    try {
      await rm(backupPath, { recursive: true, force: false })
      sourceMovedToBackup = false
    } catch (error) {
      warning = mt('Taşıma tamamlandı, ancak eski kaynak kopyası kaldırılamadı: {error}. Eski kopya: {backupPath}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen hata.'),
        backupPath
      })
    }

    reportProgress({
      status: 'completed',
      progress: 100,
      copiedBytes: totalBytes,
      totalBytes,
      currentPath: sourcePath,
      message: warning ? mt('Taşıma tamamlandı; eski kopya için uyarı var.') : mt('Taşıma tamamlandı.')
    })
    return {
      status: 'completed',
      sourcePath,
      targetPath: paths.targetPath,
      movedBytes: totalBytes,
      warning
    }
  } catch (error) {
    const errorMessage = getMigrationErrorMessage(error)
    const cancelled = error instanceof MigrationCancelledError
    reportProgress({
      status: cancelled ? 'cancelled' : 'failed',
      progress: totalBytes > 0 ? Math.min((copiedBytes / totalBytes) * 100, 99) : 0,
      copiedBytes,
      totalBytes,
      currentPath: sourcePath,
      message: errorMessage
    })

    if (junctionCreated) {
      try {
        await rm(sourcePath, { force: true })
      } catch {
        // Keep the verified destination copy and report the primary operation error.
      }
    }
    if (sourceMovedToBackup) {
      try {
        await rename(backupPath, sourcePath)
        sourceMovedToBackup = false
      } catch (restoreError) {
        throw new Error(
          mt('{errorMessage} Kaynak geri yüklenemedi; yedek burada korunuyor: {backupPath}. {restoreError}', {
            errorMessage,
            backupPath,
            restoreError: getMigrationErrorMessage(restoreError)
          })
        )
      }
    }
    if (stagingCreated) {
      try {
        await rm(stagingPath, { recursive: true, force: true })
      } catch (cleanupError) {
        throw new Error(
          mt('{errorMessage} Geçici hedef kopya temizlenemedi: {stagingPath}. {cleanupError}', {
            errorMessage,
            stagingPath,
            cleanupError: getMigrationErrorMessage(cleanupError)
          })
        )
      }
    }
    if (targetPublished && !junctionCreated) {
      reportProgress({
        status: 'failed',
        progress: 0,
        copiedBytes,
        totalBytes,
        currentPath: paths.targetPath,
        message: mt('Kaynak geri yüklendi; doğrulanmış kopya hedefte bırakıldı.')
      })
      throw new Error(
        mt('{errorMessage} Kaynak geri yüklendi; doğrulanmış kopya hedefte bırakıldı: {targetPath}', {
          errorMessage,
          targetPath: paths.targetPath
        })
      )
    }
    throw error
  }
}

export interface MigrationRecoveryStatus {
  hasBackup: boolean
  hasStaging: boolean
  backupPaths: string[]
  stagingPaths: string[]
  sourcePath: string
  targetDirectory: string
}

export async function scanInterruptedMigrations(
  request: MigrationRequest
): Promise<MigrationRecoveryStatus> {
  const paths = validateMigrationPaths(request.sourcePath, request.targetDirectory)
  const sourceParent = path.dirname(paths.sourcePath)
  const backupPaths: string[] = []
  const stagingPaths: string[] = []
  try {
    const sourceEntries = await readdir(sourceParent, { withFileTypes: true })
    const prefix = `.${path.win32.basename(paths.sourcePath)}.discans-backup-`
    for (const entry of sourceEntries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        backupPaths.push(path.join(sourceParent, entry.name))
      }
    }
  } catch {
    // Source parent is unreadable; no backup recovery is inferred.
  }
  try {
    const targetEntries = await readdir(paths.targetDirectory, { withFileTypes: true })
    const prefix = `.${path.win32.basename(paths.sourcePath)}.discans-migrating-`
    for (const entry of targetEntries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        stagingPaths.push(path.join(paths.targetDirectory, entry.name))
      }
    }
  } catch {
    // Target is unreadable; no staging recovery is inferred.
  }
  return {
    hasBackup: backupPaths.length > 0,
    hasStaging: stagingPaths.length > 0,
    backupPaths,
    stagingPaths,
    sourcePath: paths.sourcePath,
    targetDirectory: paths.targetDirectory
  }
}

export async function recoverInterruptedMigration(
  request: MigrationRequest,
  confirm: Confirmation
): Promise<MigrationResult> {
  const status = await scanInterruptedMigrations(request)
  if (!status.hasBackup && !status.hasStaging) {
    throw new Error(mt('Bu taşıma isteği için kurtarılacak staging veya backup bulunamadı.'))
  }
  const approved = await confirm({
    sourcePath: status.sourcePath,
    targetPath: path.join(status.targetDirectory, path.basename(status.sourcePath)),
    totalBytes: 0
  })
  if (!approved) {
    return {
      status: 'cancelled',
      sourcePath: status.sourcePath,
      targetPath: path.join(status.targetDirectory, path.basename(status.sourcePath)),
      movedBytes: 0
    }
  }

  let restoredBackup = false
  for (const backupPath of status.backupPaths) {
    const sourceInfo = await lstat(status.sourcePath).catch(() => null)
    if (!sourceInfo) {
      await rename(backupPath, status.sourcePath)
      restoredBackup = true
    }
  }
  for (const stagingPath of status.stagingPaths) {
    await rm(stagingPath, { recursive: true, force: false })
  }

  return {
    status: 'completed',
    sourcePath: status.sourcePath,
    targetPath: path.join(status.targetDirectory, path.basename(status.sourcePath)),
    movedBytes: 0,
    warning: restoredBackup
      ? mt('Kesintiye uğrayan taşımanın backup klasörü kaynak konumuna geri yüklendi.')
      : mt('Kısmi staging temizlendi. Kaynak klasör korunmuş olabilir; içerikleri yeniden doğrulayın.')
  }
}
