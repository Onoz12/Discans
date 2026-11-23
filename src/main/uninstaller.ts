import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dialog, shell, type BrowserWindow } from 'electron'
import type {
  DeepCleanCandidate,
  DeepCleanResult,
  DeepCleanScanResult,
  CandidateConfidence,
  InstalledApplication,
  InstalledSoftwareCategory,
  OrphanCandidate,
  OrphanCleanResult,
  OrphanScanResult
} from '../shared/uninstaller'
import { quarantineItems, restoreQuarantineRecord } from './recycle-bin-service'
import { getApplicationIconDataUrl } from './application-icon'
import { parseUninstallCommand, type ParsedUninstallCommand } from './uninstaller-command'
import {
  classifyInstalledSoftware,
  queryApplicationSoftwareKeys,
  queryInstalledRegistryApplications,
  type RegistryApplicationRecord
} from './uninstaller-registry'
import { discoverInstalledStoreGames } from './game-discovery'

const execFileAsync = (file: string, args: string[], options: Parameters<typeof execFile>[2]) =>
  new Promise<void>((resolve, reject) => {
    execFile(file, args, options, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })

const REGISTRY_ROOTS = [
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
]
const SOFTWARE_REGISTRY_ROOTS = [
  'HKEY_LOCAL_MACHINE\\SOFTWARE',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node',
  'HKEY_CURRENT_USER\\SOFTWARE',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node'
]
interface StoredApplication extends InstalledApplication {
  registryPath?: string
}

interface StoredCandidate extends DeepCleanCandidate {
  realPath: string
  safeRoot: string
  registryPath?: string
  storeInstallLocation?: string
}

interface StoredScan {
  appId: string
  candidates: Map<string, StoredCandidate>
}

const installedApplications = new Map<string, StoredApplication>()
const deepCleanScans = new Map<string, StoredScan>()
interface StoredOrphanScan {
  candidates: Map<string, OrphanCandidate>
}
const orphanScans = new Map<string, StoredOrphanScan>()

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function normalizeComparablePath(filePath: string): string {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32'
    ? resolved.toLocaleLowerCase('en-US')
    : resolved
}

function normalizeName(value: string): string {
  return value.toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]/gu, '')
}

function toInstalledApplication(record: RegistryApplicationRecord): StoredApplication {
  const estimatedKb = Number(record.EstimatedSizeKb)
  const installLocation = record.InstallLocation?.trim() ?? ''
  return {
    id: randomUUID(),
    name: record.Name.trim(),
    publisher: record.Publisher?.trim() ?? '',
    version: record.Version?.trim() ?? '',
    installLocation,
    uninstallCommand: record.UninstallCommand?.trim() ?? '',
    sizeBytes:
      Number.isFinite(estimatedKb) && estimatedKb > 0 ? Math.round(estimatedKb * 1024) : null,
    kind:
      classifyInstalledSoftware(record.Name, record.Publisher ?? '', installLocation) === 'game'
        ? 'game'
        : 'application',
    category: classifyInstalledSoftware(record.Name, record.Publisher ?? '', installLocation),
    source: 'registry',
    installationState: 'installed',
    registryPath: record.RegistryPath
  }
}

export async function listInstalledApplications(): Promise<{
  applications: InstalledApplication[]
  skippedCount: number
}> {
  const [query, storeDiscovery] = await Promise.all([
    queryInstalledRegistryApplications(),
    discoverInstalledStoreGames()
  ])
  const previousIdsByPath = new Map(
    [...installedApplications.values()].map((application) => [
      application.registryPath?.toLocaleLowerCase('en-US') ?? '',
      application.id
    ])
  )
  const applications = query.records
    .map((record) => {
      const application = toInstalledApplication(record)
      const previousId = previousIdsByPath.get(record.RegistryPath.toLocaleLowerCase('en-US'))
      if (previousId) application.id = previousId
      return application
    })
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name) || left.publisher.localeCompare(right.publisher)
    )

  const pathsAlreadyRegistered = new Set(
    applications
      .map((application) => application.installLocation.trim())
      .filter(Boolean)
      .map((installLocation) => path.resolve(installLocation).toLocaleLowerCase('en-US'))
  )
  const storeApplications: StoredApplication[] = storeDiscovery.games
    .filter(
      (game) =>
        !pathsAlreadyRegistered.has(path.resolve(game.installLocation).toLocaleLowerCase('en-US'))
    )
    .map((game) => ({
      ...game,
      version: '',
      uninstallCommand: '',
      sizeBytes: null,
      kind: 'game',
      category: 'game',
      registryPath: undefined
    }))
  const allApplications = [...applications, ...storeApplications].sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.publisher.localeCompare(right.publisher)
  )

  const deduplicatedApplications: StoredApplication[] = []
  const seenApplicationKeys = new Set<string>()
  for (const application of allApplications) {
    const nameKey = normalizeName(application.name)
    const pathKey = application.installLocation
      ? path.resolve(application.installLocation).toLocaleLowerCase('en-US')
      : ''
    const key = nameKey.length >= 4 ? `name:${nameKey}` : pathKey ? `path:${pathKey}` : `id:${application.id}`
    if (
      seenApplicationKeys.has(key) ||
      (pathKey && seenApplicationKeys.has(`path:${pathKey}`))
    ) {
      continue
    }
    seenApplicationKeys.add(key)
    if (pathKey) seenApplicationKeys.add(`path:${pathKey}`)
    deduplicatedApplications.push(application)
  }

  installedApplications.clear()
  for (const application of deduplicatedApplications) installedApplications.set(application.id, application)

  return {
    applications: deduplicatedApplications.map(
      ({ registryPath: _registryPath, ...application }) => application
    ),
    skippedCount: query.skippedCount + storeDiscovery.skippedCount
  }
}

export async function openApplicationInstallLocation(appId: unknown): Promise<void> {
  if (typeof appId !== 'string') throw new Error('Uygulama seçimi geçersiz.')
  const application = installedApplications.get(appId)
  if (!application) throw new Error('Uygulama listesi yenilenmiş. Listeyi yenileyip tekrar seçin.')
  if (!application.installLocation) throw new Error('Bu öğe için yükleme yolu kayıtlı değil.')

  let installInfo
  try {
    installInfo = await stat(application.installLocation)
  } catch (error) {
    throw new Error(
      `Yükleme klasörü bulunamadı veya erişilemiyor: ${
        error instanceof Error ? error.message : 'Bilinmeyen hata'
      }`
    )
  }
  if (!installInfo.isDirectory()) throw new Error('Kayıtlı yükleme yolu bir klasör değil.')
  const failure = await shell.openPath(await realpath(application.installLocation))
  if (failure) throw new Error(`Yükleme klasörü açılamadı: ${failure}`)
}

export async function getInstalledApplicationIcon(appId: unknown): Promise<string | null> {
  if (typeof appId !== 'string') return null
  const application = installedApplications.get(appId)
  if (!application) return null

  const candidates: string[] = []
  if (application.uninstallCommand) {
    try {
      const parsed = await resolveUninstallExecutable(application.uninstallCommand)
      candidates.push(parsed.executable)
    } catch {
      // Icon extraction is optional and never affects application discovery.
    }
  }

  if (application.installLocation) {
    try {
      const entries = await readdir(application.installLocation, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const fileName = entry.name.toLocaleLowerCase('en-US')
        if (fileName.endsWith('.ico') || fileName.endsWith('.exe')) {
          candidates.push(path.join(application.installLocation, entry.name))
        }
      }
    } catch {
      // Missing or inaccessible install locations are handled with renderer fallbacks.
    }
  }

  for (const candidate of candidates) {
    const icon = await getApplicationIconDataUrl(candidate)
    if (icon) return icon
  }
  return null
}

async function resolveUninstallExecutable(
  command: string
): Promise<ParsedUninstallCommand> {
  const parsed = parseUninstallCommand(command)
  try {
    const executableInfo = await stat(parsed.executable)
    if (!executableInfo.isFile()) throw new Error('Kaldırma yolu bir dosya değil.')
  } catch (error) {
    throw new Error(
      `Kaldırma programı bulunamadı veya erişilemiyor: ${
        error instanceof Error ? error.message : 'Bilinmeyen hata'
      }`
    )
  }
  return parsed
}

export async function launchApplicationUninstaller(
  appId: unknown,
  window: BrowserWindow
): Promise<'launched' | 'cancelled'> {
  if (typeof appId !== 'string') throw new Error('Uygulama seçimi geçersiz.')
  const application = installedApplications.get(appId)
  if (!application) throw new Error('Uygulama listesi yenilenmiş. Lütfen uygulamayı yeniden seçin.')
  if (!application.uninstallCommand) {
    throw new Error('Bu uygulama için kayıt defterinde kaldırma komutu bulunamadı.')
  }

  const parsed = await resolveUninstallExecutable(application.uninstallCommand)
  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Uygulamayı kaldır',
    message: `${application.name} için kaldırıcı başlatılsın mı?`,
    detail: `Kayıt defterinden alınan komut: ${application.uninstallCommand}\n\nKomut shell üzerinden çalıştırılmaz; yalnızca doğrudan yürütülebilir dosyalar desteklenir.`,
    buttons: ['Kaldırıcıyı Başlat', 'Vazgeç'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (confirmation.response !== 0) return 'cancelled'

  return new Promise((resolve, reject) => {
    const child = spawn(parsed.executable, parsed.args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })
    child.once('error', (error) => reject(new Error(`Kaldırıcı başlatılamadı: ${error.message}`)))
    child.once('spawn', () => {
      child.unref()
      resolve('launched')
    })
  })
}

function getAllowedRoots(): string[] {
  const home = os.homedir()
  return [
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    path.join(home, 'AppData', 'LocalLow'),
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)']
  ]
    .filter((root): root is string => Boolean(root))
    .map((root) => path.resolve(root))
}

function isLikelyApplicationFolder(folderName: string, applicationName: string): boolean {
  const folder = normalizeName(folderName)
  const application = normalizeName(applicationName)
  return (
    folder.length >= 4 &&
    application.length >= 4 &&
    (folder === application ||
      folder.startsWith(application) ||
      (folder.length >= 8 &&
        application.startsWith(folder) &&
        application.length - folder.length <= 4))
  )
}

function getDirectoryCandidateConfidence(
  folderName: string,
  applicationName: string,
  installLocation: string
): { confidence: CandidateConfidence; reason: string } {
  const folder = normalizeName(folderName)
  const application = normalizeName(applicationName)
  if (folder === application) {
    return { confidence: 'high', reason: 'Klasör adı uygulama adına tam eşleşiyor.' }
  }
  if (installLocation && normalizeName(path.basename(installLocation)) === application) {
    return { confidence: 'high', reason: 'Kayıtlı yükleme klasörü uygulama ile eşleşiyor.' }
  }
  if (folder.length >= 8 && application.startsWith(folder)) {
    return { confidence: 'medium', reason: 'Klasör adı uygulama adına benzer; kullanıcı kontrolü gerekli.' }
  }
  return { confidence: 'low', reason: 'Klasör adı yalnızca genel bir benzerlik gösteriyor.' }
}

async function scanApplicationDirectories(
  application: StoredApplication
): Promise<{ candidates: StoredCandidate[]; skippedCount: number }> {
  const candidates: StoredCandidate[] = []
  const seenPaths = new Set<string>()
  let skippedCount = 0

  for (const requestedRoot of getAllowedRoots()) {
    let root: string
    try {
      const info = await lstat(requestedRoot)
      if (!info.isDirectory() || info.isSymbolicLink()) continue
      root = await realpath(requestedRoot)
    } catch {
      continue
    }

    const pending = [{ directory: root, depth: 0 }]
    let inspected = 0
    while (pending.length > 0 && inspected < 20_000) {
      const current = pending.pop()
      if (!current) continue
      let entries
      try {
        entries = await readdir(current.directory, { withFileTypes: true })
      } catch {
        skippedCount += 1
        continue
      }

      for (const entry of entries) {
        inspected += 1
        if (inspected >= 20_000) {
          skippedCount += 1
          break
        }
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        const candidatePath = path.join(current.directory, entry.name)
        try {
          const info = await lstat(candidatePath)
          if (!info.isDirectory() || info.isSymbolicLink()) {
            skippedCount += 1
            continue
          }
          const resolvedCandidate = await realpath(candidatePath)
          if (!isWithinRoot(root, resolvedCandidate)) {
            skippedCount += 1
            continue
          }

          const isApplicationFolder = isLikelyApplicationFolder(entry.name, application.name)
          if (isApplicationFolder && !seenPaths.has(resolvedCandidate.toLocaleLowerCase('en-US'))) {
            seenPaths.add(resolvedCandidate.toLocaleLowerCase('en-US'))
            const candidateConfidence = getDirectoryCandidateConfidence(
              entry.name,
              application.name,
              application.installLocation
            )
            candidates.push({
              id: randomUUID(),
              type: 'directory',
              path: candidatePath,
              sizeBytes: null,
              realPath: resolvedCandidate,
              safeRoot: root,
              confidence: candidateConfidence.confidence,
              reason: candidateConfidence.reason
            })
          }

          if (current.depth < 3 && !isApplicationFolder) {
            pending.push({ directory: resolvedCandidate, depth: current.depth + 1 })
          }
        } catch {
          skippedCount += 1
        }
      }
    }

    if (inspected >= 20_000) skippedCount += 1

    const installLocation = application.installLocation
    if (
      !installLocation ||
      !isLikelyApplicationFolder(path.basename(installLocation), application.name)
    ) {
      continue
    }
    try {
      const installInfo = await lstat(installLocation)
      if (!installInfo.isDirectory() || installInfo.isSymbolicLink()) continue
      const resolvedInstall = await realpath(installLocation)
      if (
        isWithinRoot(root, resolvedInstall) &&
        !seenPaths.has(resolvedInstall.toLocaleLowerCase('en-US'))
      ) {
        seenPaths.add(resolvedInstall.toLocaleLowerCase('en-US'))
        const candidateConfidence = getDirectoryCandidateConfidence(
          path.basename(installLocation),
          application.name,
          installLocation
        )
        candidates.push({
          id: randomUUID(),
          type: 'directory',
          path: installLocation,
          sizeBytes: null,
          realPath: resolvedInstall,
          safeRoot: root,
          confidence: candidateConfidence.confidence,
          reason: candidateConfidence.reason
        })
      }
    } catch {
      // The uninstaller may already have removed the installation directory.
    }
  }

  return { candidates, skippedCount }
}

function isAllowedRegistryPath(registryPath: string): boolean {
  const normalizedPath = registryPath.toLocaleLowerCase('en-US')
  return [...REGISTRY_ROOTS, ...SOFTWARE_REGISTRY_ROOTS].some((root) =>
    normalizedPath.startsWith(`${root.toLocaleLowerCase('en-US')}\\`)
  )
}

function isApplicationSoftwareKey(registryPath: string, applicationName: string): boolean {
  const parts = registryPath.split('\\').map(normalizeName)
  const normalizedName = normalizeName(applicationName)
  if (normalizedName === 'windows') return false
  const lastPart = parts.at(-1) ?? ''
  const lastTwoParts = parts.slice(-2).join('')
  return lastPart === normalizedName || lastTwoParts === normalizedName
}

export async function scanApplicationLeftovers(appId: unknown): Promise<DeepCleanScanResult> {
  if (typeof appId !== 'string') throw new Error('Uygulama seçimi geçersiz.')
  const application = installedApplications.get(appId)
  if (!application) throw new Error('Uygulama listesi yenilenmiş. Listeyi yenileyip tekrar seçin.')
  if (!application.registryPath) {
    if (application.installationState !== 'orphaned') {
      throw new Error(
        'Oyunu mağaza uygulamasından kaldırın, ardından listeyi yenileyip klasör kalıntılarını tarayın.'
      )
    }

    const discovery = await discoverInstalledStoreGames()
    if (discovery.skippedCount > 0) {
      throw new Error(
        'Mağaza kayıtlarının tamamı doğrulanamadı. Silme riski almamak için kalıntı taraması durduruldu.'
      )
    }
    const installPath = path.resolve(application.installLocation)
    const matchingInstalledGame = discovery.games.some(
      (game) =>
        game.installationState === 'installed' &&
        path.resolve(game.installLocation).toLocaleLowerCase('en-US') ===
          installPath.toLocaleLowerCase('en-US')
    )
    if (matchingInstalledGame) {
      throw new Error('Bu oyun hâlâ mağaza kaydında yüklü görünüyor; klasör silinmeyecek.')
    }

    let candidate: StoredCandidate | null = null
    try {
      const info = await lstat(installPath)
      const realInstallPath = await realpath(installPath)
      const safeRoot = path.dirname(realInstallPath)
      if (
        info.isDirectory() &&
        !info.isSymbolicLink() &&
        path.basename(realInstallPath) !== '' &&
        isWithinRoot(safeRoot, realInstallPath)
      ) {
        candidate = {
          id: randomUUID(),
          type: 'directory',
          path: installPath,
          sizeBytes: null,
          realPath: realInstallPath,
          safeRoot,
          storeInstallLocation: realInstallPath,
          confidence: 'high',
          reason: 'Steam mağazasından yetim bırakıldığı doğrulanmış oyun klasörü.'
        }
      }
    } catch {
      candidate = null
    }

    const candidates = candidate ? [candidate] : []
    const scanId = randomUUID()
    deepCleanScans.set(scanId, {
      appId,
      candidates: new Map(candidates.map((item) => [item.id, item]))
    })
    if (deepCleanScans.size > 10) {
      const oldestScanId = deepCleanScans.keys().next().value
      if (oldestScanId) deepCleanScans.delete(oldestScanId)
    }
    return {
      scanId,
      appId,
      appName: application.name,
      candidates: candidates.map(({ id, type, path: candidatePath, sizeBytes }) => ({
        id,
        type,
        path: candidatePath,
        sizeBytes,
        confidence: candidates.find((candidate) => candidate.id === id)?.confidence ?? 'low',
        reason: candidates.find((candidate) => candidate.id === id)?.reason ?? 'Güven eşleşmesi bulunamadı.'
      })),
      skippedCount: 0,
      warning:
        'Bu Steam klasörünün kurulum manifesti bulunamadı. Yalnızca seçtiğiniz oyun klasörü silinebilir; içeriği kontrol edin. Silme geri alınamaz.'
    }
  }
  const registryPath = application.registryPath

  const registry = await queryInstalledRegistryApplications()
  const sourceKeyStillExists = registry.records.some(
    (record) =>
      record.RegistryPath.toLocaleLowerCase('en-US') === registryPath.toLocaleLowerCase('en-US')
  )
  if (sourceKeyStillExists) {
    throw new Error(
      'Uygulamanın kayıt defteri girdisi hâlâ mevcut. Kaldırma işleminin tamamlanmasını bekleyip yeniden tarayın.'
    )
  }

  const directoryScan = await scanApplicationDirectories(application)
  const candidates = directoryScan.candidates
  const applicationName = normalizeName(application.name)
  const publisher = normalizeName(application.publisher)
  const softwareKeys = await queryApplicationSoftwareKeys()
  const currentApplicationKeyStillExists = registry.records.some((record) => {
    const sameName = normalizeName(record.Name) === applicationName
    const samePublisher = !publisher || normalizeName(record.Publisher ?? '') === publisher
    return sameName && samePublisher
  })
  if (!currentApplicationKeyStillExists && applicationName.length >= 4) {
    for (const registryPath of softwareKeys.paths) {
      if (
        !isAllowedRegistryPath(registryPath) ||
        !isApplicationSoftwareKey(registryPath, application.name)
      ) {
        continue
      }
      candidates.push({
        id: randomUUID(),
        type: 'registry-key',
        path: registryPath,
        sizeBytes: null,
        realPath: '',
        safeRoot: '',
        registryPath,
        confidence: 'medium',
        reason: 'Uygulama adına benzer, kaldırılmış kalıntı kayıt anahtarı.'
      })
    }
  }

  const scanId = randomUUID()
  deepCleanScans.set(scanId, {
    appId,
    candidates: new Map(candidates.map((candidate) => [candidate.id, candidate]))
  })
  if (deepCleanScans.size > 10) {
    const oldestScanId = deepCleanScans.keys().next().value
    if (oldestScanId) deepCleanScans.delete(oldestScanId)
  }
  return {
    scanId,
    appId,
    appName: application.name,
    candidates: candidates.map(({ id, type, path: candidatePath, sizeBytes }) => ({
      id,
      type,
      path: candidatePath,
      sizeBytes,
      confidence: candidates.find((candidate) => candidate.id === id)?.confidence ?? 'low',
      reason: candidates.find((candidate) => candidate.id === id)?.reason ?? 'Güven eşleşmesi bulunamadı.'
    })),
    skippedCount: directoryScan.skippedCount + registry.skippedCount + softwareKeys.skippedCount,
    warning:
      'Kalıntı klasörleri ayar veya kullanıcı verisi içerebilir. Yalnızca tanıdığınız öğeleri seçin; silme işlemi geri alınamaz.'
  }
}

async function removeRegistryKey(registryPath: string): Promise<void> {
  if (!isAllowedRegistryPath(registryPath)) {
    throw new Error('Kayıt defteri yolu izin verilen kaldırma alanlarında değil.')
  }
  await execFileAsync('reg.exe', ['delete', registryPath, '/f'], {
    timeout: 15_000,
    windowsHide: true
  })
}

export async function cleanApplicationLeftovers(
  scanId: unknown,
  candidateIds: unknown,
  window: BrowserWindow
): Promise<DeepCleanResult> {
  if (
    typeof scanId !== 'string' ||
    !Array.isArray(candidateIds) ||
    candidateIds.some((id) => typeof id !== 'string')
  ) {
    throw new Error('Temizlik seçimi geçersiz.')
  }

  const scan = deepCleanScans.get(scanId)
  if (!scan) throw new Error('Tarama sonucu süresi dolmuş. Kalıntıları yeniden tarayın.')
  const uniqueIds = [...new Set(candidateIds as string[])]
  if (uniqueIds.length === 0) throw new Error('Temizlemek için en az bir kalıntı seçin.')
  const selected = uniqueIds.map((id) => {
    const candidate = scan.candidates.get(id)
    if (!candidate) throw new Error('Seçilen kalıntılardan biri geçersiz.')
    return candidate
  })

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Seçilen dosyaları temizle',
    message: `${selected.length} seçili dosya temizlenmek üzere hazır.`,
    detail: selected.map((candidate) => candidate.path).join('\n').slice(0, 3000),
    buttons: ['Dosyaları Güvenle Temizle', 'Vazgeç'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (confirmation.response !== 0) {
    return { removedCount: 0, skippedCount: 0, failures: [] }
  }

  let removedCount = 0
  let skippedCount = 0
  const failures: DeepCleanResult['failures'] = []
  const directoryItems: Array<{ path: string; type: 'directory' }> = []
  const currentRegistry = selected.some((candidate) => candidate.type === 'registry-key')
    ? await queryInstalledRegistryApplications()
    : null
  const currentSoftwareKeys = selected.some((candidate) => {
    if (candidate.type !== 'registry-key') return false
    return SOFTWARE_REGISTRY_ROOTS.some((root) =>
      candidate.registryPath
        ?.toLocaleLowerCase('en-US')
        .startsWith(`${root.toLocaleLowerCase('en-US')}\\`)
    )
  })
    ? await queryApplicationSoftwareKeys()
    : null

  const storeInstallLocations = selected
    .map((candidate) => candidate.storeInstallLocation)
    .filter((installLocation): installLocation is string => Boolean(installLocation))
  if (storeInstallLocations.length > 0) {
    const currentStoreDiscovery = await discoverInstalledStoreGames()
    if (currentStoreDiscovery.skippedCount > 0) {
      throw new Error(
        'Mağaza kayıtları silme öncesi doğrulanamadı. Kalıntı silme işlemi güvenlik için durduruldu.'
      )
    }
    const currentInstalledLocations = new Set(
      currentStoreDiscovery.games
        .filter((game) => game.installationState === 'installed')
        .map((game) => path.resolve(game.installLocation).toLocaleLowerCase('en-US'))
    )
    if (
      storeInstallLocations.some((installLocation) =>
        currentInstalledLocations.has(path.resolve(installLocation).toLocaleLowerCase('en-US'))
      )
    ) {
      throw new Error('Oyun mağazada yeniden kurulu görünüyor. Seçilen klasör silinmedi.')
    }
  }

  for (const candidate of selected) {
    try {
      if (candidate.type === 'directory') {
        if (candidate.confidence === 'low') {
          skippedCount += 1
          failures.push({
            path: candidate.path,
            message: 'Düşük güvenli eşleşme güvenlik nedeniyle otomatik silinmedi.'
          })
          continue
        }
        const root = await realpath(candidate.safeRoot)
        const currentPath = await realpath(candidate.path)
        const info = await lstat(candidate.path)
        if (
          !info.isDirectory() ||
          info.isSymbolicLink() ||
          normalizeComparablePath(currentPath) !== normalizeComparablePath(candidate.realPath) ||
          !isWithinRoot(root, currentPath)
        ) {
          skippedCount += 1
          continue
        }
        directoryItems.push({ path: currentPath, type: 'directory' })
        removedCount += 1
        continue
      }

      if (!candidate.registryPath || !isAllowedRegistryPath(candidate.registryPath)) {
        skippedCount += 1
        continue
      }
      const stillExists =
        currentRegistry?.records.some(
          (record) =>
            record.RegistryPath.toLocaleLowerCase('en-US') ===
            candidate.registryPath?.toLocaleLowerCase('en-US')
        ) ||
        (currentSoftwareKeys?.paths.some(
          (registryPath) =>
            registryPath.toLocaleLowerCase('en-US') ===
            candidate.registryPath?.toLocaleLowerCase('en-US')
        ) ??
          false)
      if (!stillExists) {
        skippedCount += 1
        continue
      }
      await removeRegistryKey(candidate.registryPath)
      removedCount += 1
    } catch (error) {
      failures.push({
        path: candidate.path,
        message: error instanceof Error ? error.message : 'Bilinmeyen bir hata oluştu.'
      })
    }
  }

  let undoId: string | undefined
  if (directoryItems.length > 0) {
    try {
      const record = await quarantineItems(directoryItems)
      undoId = record.id
    } catch (error) {
      removedCount = Math.max(0, removedCount - directoryItems.length)
      failures.push({
        path: directoryItems.map((item) => item.path).join(', '),
        message: `Klasörler güvenli karantinaya alınamadı: ${
          error instanceof Error ? error.message : 'Bilinmeyen hata'
        }`
      })
    }
  }

  deepCleanScans.delete(scanId)
  return { removedCount, skippedCount, undoId, failures }
}

export async function undoApplicationLeftoverCleanup(
  undoId: unknown
): Promise<DeepCleanResult> {
  if (typeof undoId !== 'string') throw new Error('Geri alma kaydı geçersiz.')
  const result = await restoreQuarantineRecord(undoId)
  return {
    removedCount: 0,
    skippedCount: result.failures.length,
    restoredCount: result.restoredCount,
    failures: result.failures
  }
}

async function estimateDirectorySize(root: string): Promise<number | null> {
  try {
    const info = await lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink()) return null
  } catch {
    return null
  }
  let total = 0
  let inspected = 0
  const pending = [root]
  while (pending.length > 0 && inspected < 5000) {
    const directory = pending.pop()
    if (!directory) continue
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      inspected += 1
      if (inspected >= 5000) break
      if (entry.isSymbolicLink()) continue
      const entryPath = path.join(directory, entry.name)
      try {
        const entryInfo = await lstat(entryPath)
        if (entryInfo.isDirectory()) pending.push(entryPath)
        else if (entryInfo.isFile()) total += entryInfo.size
      } catch {
        // Keep scanning other entries.
      }
    }
  }
  return total
}

function getOrphanDirectoryConfidence(folderName: string): {
  confidence: 'high' | 'medium' | 'low'
  reason: string
} {
  const name = folderName.toLocaleLowerCase('en-US')
  if (/(crashdump|crashreport|leftover|oldinstall|_old|\.old)/i.test(name)) {
    return {
      confidence: 'high',
      reason: 'Klasör adı kaldırılmış yazılım kalıntısı göstergesi taşıyor.'
    }
  }
  if (/(cache|log|logs|temp|backup)/i.test(name)) {
    return {
      confidence: 'medium',
      reason: 'Geçici veya önbellek adı taşıyor; paylaşılmış veriler içerebilir.'
    }
  }
  return {
    confidence: 'low',
    reason: 'Aday yalnızca genel klasör benzerliğiyle bulundu.'
  }
}

export async function scanOrphanLeftovers(): Promise<OrphanScanResult> {
  if (process.platform !== 'win32') {
    return {
      scanId: randomUUID(),
      candidates: [],
      skippedCount: 0,
      warning: 'Bağımsız kalıntı taraması şu anda yalnızca Windows üzerinde kullanılabilir.'
    }
  }

  const registry = await queryInstalledRegistryApplications()
  const softwareKeys = await queryApplicationSoftwareKeys()
  const installedNames = new Set(
    registry.records
      .map((record) => normalizeName(record.Name))
      .filter((name) => name.length >= 4)
  )
  const candidates: OrphanCandidate[] = []
  let skippedCount = registry.skippedCount + softwareKeys.skippedCount
  const seen = new Set<string>()

  const directoryRoots = [
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    process.env.PROGRAMDATA,
    path.join(os.homedir(), 'AppData', 'LocalLow')
  ].filter((root): root is string => Boolean(root))

  for (const root of directoryRoots) {
    let entries
    try {
      const rootInfo = await lstat(root)
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) continue
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      skippedCount += 1
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const normalizedName = normalizeName(entry.name)
      if (normalizedName.length < 4 || installedNames.has(normalizedName)) continue
      const confidence = getOrphanDirectoryConfidence(entry.name)
      if (confidence.confidence === 'low') continue
      const candidatePath = path.join(root, entry.name)
      const key = candidatePath.toLocaleLowerCase('en-US')
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({
        id: randomUUID(),
        type: 'directory',
        path: candidatePath,
        sizeBytes: await estimateDirectorySize(candidatePath),
        confidence: confidence.confidence,
        reason: confidence.reason,
        origin: `Kullanıcı veya uygulama verisi klasörü: ${root}`
      })
    }
  }

  const startupRoots = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : '',
    process.env.ProgramData ? path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : '',
    process.env.PROGRAMDATA ? path.join(process.env.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : ''
  ].filter(Boolean)
  for (const root of startupRoots) {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code !== 'ENOENT') skippedCount += 1
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const candidatePath = path.join(root, entry.name)
      const key = candidatePath.toLocaleLowerCase('en-US')
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({
        id: randomUUID(),
        type: 'startup',
        path: candidatePath,
        sizeBytes: null,
        confidence: 'medium',
        reason: 'Başlangıç klasöründe artık uygulama başlatma bağlantısı olabilir.',
        origin: 'Windows Startup klasörü'
      })
    }
  }

  for (const registryPath of softwareKeys.paths) {
    const name = path.win32.basename(registryPath)
    const normalizedName = normalizeName(name)
    if (
      normalizedName.length < 4 ||
      installedNames.has(normalizedName) ||
      !/(cache|log|leftover|old|temp|crash)/i.test(name)
    ) {
      continue
    }
    candidates.push({
      id: randomUUID(),
      type: 'registry-key',
      path: registryPath,
      sizeBytes: null,
      confidence: 'medium',
      reason: 'Yüklü uygulama kaydıyla eşleşmeyen olası kalıntı kayıt anahtarı.',
      origin: 'Windows SOFTWARE kayıt anahtarları'
    })
  }

  const scanId = randomUUID()
  orphanScans.set(scanId, {
    candidates: new Map(candidates.map((candidate) => [candidate.id, candidate]))
  })
  if (orphanScans.size > 10) {
    const oldestScanId = orphanScans.keys().next().value
    if (oldestScanId) orphanScans.delete(oldestScanId)
  }
  return {
    scanId,
    candidates,
    skippedCount,
    warning:
      'Bağımsız tarama olasılık üretir. Hizmetler otomatik temizlenmez; düşük ve orta güvenli adayları silmeden önce konum ve origin bilgisini doğrulayın.'
  }
}

export async function cleanOrphanLeftovers(
  scanId: unknown,
  candidateIds: unknown,
  window: BrowserWindow
): Promise<OrphanCleanResult> {
  if (
    typeof scanId !== 'string' ||
    !Array.isArray(candidateIds) ||
    candidateIds.some((id) => typeof id !== 'string')
  ) {
    throw new Error('Yetim kalıntı seçimi geçersiz.')
  }
  const scan = orphanScans.get(scanId)
  if (!scan) throw new Error('Yetim kalıntı tarama sonucu süresi dolmuş. Yeniden tarayın.')
  const uniqueIds = [...new Set(candidateIds as string[])]
  if (uniqueIds.length === 0) throw new Error('Temizlemek için en az bir aday seçin.')
  const selected = uniqueIds.map((id) => {
    const candidate = scan.candidates.get(id)
    if (!candidate) throw new Error('Seçilen aday geçersiz.')
    return candidate
  })

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Kalan dosyaları temizle',
    message: `${selected.length} dosya veya kayıt incelenmek üzere hazır.`,
    detail:
      selected.map((candidate) => `${candidate.confidence.toUpperCase()} · ${candidate.path}`).join('\n').slice(0, 3000),
    buttons: ['Seçili Dosyaları Güvenle Temizle', 'Vazgeç'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  if (confirmation.response !== 0) {
    return { removedCount: 0, skippedCount: 0, failures: [] }
  }

  let removedCount = 0
  let skippedCount = 0
  const failures: OrphanCleanResult['failures'] = []
  const directoryItems: Array<{ path: string; type: 'directory' }> = []

  for (const candidate of selected) {
    if (candidate.confidence === 'low') {
      skippedCount += 1
      failures.push({
        path: candidate.path,
        message: 'Düşük güvenli aday güvenlik nedeniyle temizlenmedi.'
      })
      continue
    }
    if (candidate.type === 'startup' || candidate.type === 'service') {
      skippedCount += 1
      failures.push({
        path: candidate.path,
        message: 'Başlangıç veya servis girdisi otomatik kaldırılmadı; Windows araçlarından kontrol edin.'
      })
      continue
    }
    if (candidate.type === 'directory') {
      try {
        const info = await lstat(candidate.path)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Aday artık güvenli bir klasör değil.')
        directoryItems.push({ path: await realpath(candidate.path), type: 'directory' })
      } catch (error) {
        failures.push({
          path: candidate.path,
          message: error instanceof Error ? error.message : 'Klasör doğrulanamadı.'
        })
      }
      continue
    }
    if (candidate.type === 'registry-key' && isAllowedRegistryPath(candidate.path)) {
      try {
        await removeRegistryKey(candidate.path)
        removedCount += 1
      } catch (error) {
        failures.push({
          path: candidate.path,
          message: error instanceof Error ? error.message : 'Kayıt anahtarı kaldırılmadı.'
        })
      }
    } else {
      skippedCount += 1
    }
  }

  let undoId: string | undefined
  if (directoryItems.length > 0) {
    try {
      const record = await quarantineItems(directoryItems)
      undoId = record.id
      removedCount += directoryItems.length
    } catch (error) {
      failures.push({
        path: directoryItems.map((item) => item.path).join(', '),
        message: `Yetim klasörler karantinaya alınamadı: ${
          error instanceof Error ? error.message : 'Bilinmeyen hata'
        }`
      })
    }
  }

  orphanScans.delete(scanId)
  return { removedCount, skippedCount, undoId, failures }
}

export async function undoOrphanCleanup(undoId: unknown): Promise<OrphanCleanResult> {
  if (typeof undoId !== 'string') throw new Error('Geri alma kaydı geçersiz.')
  const result = await restoreQuarantineRecord(undoId)
  return {
    removedCount: 0,
    skippedCount: result.failures.length,
    undoId,
    failures: result.failures
  }
}
