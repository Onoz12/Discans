import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { lstat, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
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
  LeftoverScanDepth,
  OrphanCandidate,
  OrphanCleanResult,
  OrphanScanResult
} from '../shared/uninstaller'
import { quarantineItems, restoreQuarantineRecord } from './recycle-bin-service'
import { getApplicationIconDataUrl } from './application-icon'
import { parseUninstallCommand, type ParsedUninstallCommand } from './uninstaller-command'
import {
  classifyInstalledSoftware,
  hasRegistryInstallation,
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
const SHARED_APPLICATION_FOLDER_NAMES = new Set([
  'steam',
  'riotgames',
  'electronicarts',
  'ea',
  'valve',
  'epicgames',
  'ubisoft',
  'blizzardentertainment',
  'microsoft',
  'xbox',
  'nvidia',
  'intel',
  'adobe'
])
interface StoredApplication extends InstalledApplication {
  registryPath?: string
}

function getDisplayIconCandidate(record: RegistryApplicationRecord): string {
  const displayIcon = record.DisplayIcon?.trim()
  if (!displayIcon) return ''
  let candidate = displayIcon.replace(/^["']|["']$/g, '')
  candidate = candidate.replace(/%([^%]+)%/g, (_match, variable: string) => {
    return process.env[variable] ?? process.env[variable.toUpperCase()] ?? _match
  })
  return candidate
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
  depth: LeftoverScanDepth
}

const installedApplications = new Map<string, StoredApplication>()
const recentlyRemovedApplications = new Map<string, StoredApplication>()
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

async function calculateDirectorySize(directoryPath: string): Promise<number | null> {
  try {
    const root = await realpath(directoryPath)
    const pending = [root]
    const visited = new Set([normalizeComparablePath(root)])
    let totalBytes = 0
    let inspectedEntries = 0
    while (pending.length > 0 && inspectedEntries < 250_000) {
      const current = pending.pop()
      if (!current) continue
      const entries = await readdir(current, { withFileTypes: true })
      for (const entry of entries) {
        if (++inspectedEntries > 250_000) break
        if (entry.isSymbolicLink()) continue
        const candidate = path.join(current, entry.name)
        if (entry.isDirectory()) {
          const realCandidate = await realpath(candidate).catch(() => null)
          if (!realCandidate) continue
          const key = normalizeComparablePath(realCandidate)
          if (visited.has(key)) continue
          visited.add(key)
          pending.push(realCandidate)
          continue
        }
        if (!entry.isFile()) continue
        try {
          const info = await lstat(candidate)
          if (info.isFile()) totalBytes += info.size
        } catch {
          // Missing files are ignored while an approximate install size is calculated.
        }
      }
    }
    return totalBytes > 0 ? totalBytes : null
  } catch {
    return null
  }
}

function toInstalledApplication(record: RegistryApplicationRecord): StoredApplication {
  const estimatedKb = Number(record.EstimatedSizeKb)
  const installLocation = (record.InstallLocation?.trim() ?? '').replace(
    /%([^%]+)%/g,
    (_match, variable: string) => process.env[variable] ?? process.env[variable.toUpperCase()] ?? _match
  )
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
    registryPath: record.RegistryPath,
    iconCandidate: getDisplayIconCandidate(record)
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
  const applications = (
    await Promise.all(
      query.records.map(async (record) => {
      const application = toInstalledApplication(record)
      const previousId = previousIdsByPath.get(record.RegistryPath.toLocaleLowerCase('en-US'))
      if (previousId) application.id = previousId
      application.installationState = (await hasRegistryInstallation(record))
        ? 'installed'
        : 'orphaned'
      return application
      })
    )
  )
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
      sizeBytes: game.sizeBytes ?? null,
      kind: 'game',
      category: 'game',
      registryPath: undefined,
      sizeNote: game.sizeBytes && game.sizeBytes > 0
        ? 'Mağaza boyut bilgisi'
        : undefined
    }))
  const allApplications = [...applications, ...storeApplications].sort(
    (left, right) =>
      (left.source === 'registry' ? 0 : 1) - (right.source === 'registry' ? 0 : 1) ||
      left.name.localeCompare(right.name) ||
      left.publisher.localeCompare(right.publisher)
  )

  const deduplicatedApplications: StoredApplication[] = []
  const seenApplicationKeys = new Set<string>()
  for (const application of allApplications) {
    const nameKey = normalizeName(application.name)
    const pathKey = application.installLocation
      ? path.resolve(application.installLocation).toLocaleLowerCase('en-US')
      : ''
    const key = pathKey ? `path:${pathKey}` : nameKey ? `name:${nameKey}` : `id:${application.id}`
    if (seenApplicationKeys.has(key)) continue
    seenApplicationKeys.add(key)
    if (nameKey && !pathKey) seenApplicationKeys.add(`name:${nameKey}`)
    deduplicatedApplications.push(application)
  }

  const normalizedSizeMap = new Map<string, number>()
  for (const application of deduplicatedApplications) {
    if (!application.sizeBytes || application.sizeBytes <= 0) continue
    const nameKey = normalizeName(application.name)
    if (nameKey.length >= 4) normalizedSizeMap.set(nameKey, application.sizeBytes)
  }

  await Promise.all(
    deduplicatedApplications.map(async (application) => {
      if (application.sizeBytes && application.sizeBytes > 0) return
      const nameMatch = normalizedSizeMap.get(normalizeName(application.name))
      if (nameMatch && nameMatch > 0) {
        application.sizeBytes = nameMatch
        application.sizeNote = 'Benzer oyun veya klasör adıyla eşleştirildi'
        return
      }
      if (!application.installLocation) {
        application.sizeNote = 'Boyut verisi kayıtlı değil'
        return
      }
      const calculatedSize = await calculateDirectorySize(application.installLocation)
      if (calculatedSize && calculatedSize > 0) {
        application.sizeBytes = calculatedSize
        application.sizeNote = 'Yükleme klasöründen hesaplandı'
      } else {
        application.sizeNote = 'Boyut verisi mevcut değil'
      }
    })
  )

  const nextApplicationIds = new Set(deduplicatedApplications.map((application) => application.id))
  for (const previous of installedApplications.values()) {
    if (!nextApplicationIds.has(previous.id)) {
      recentlyRemovedApplications.set(previous.id, previous)
    }
  }
  for (const application of deduplicatedApplications) {
    recentlyRemovedApplications.delete(application.id)
  }
  while (recentlyRemovedApplications.size > 50) {
    const oldestId = recentlyRemovedApplications.keys().next().value
    if (oldestId) recentlyRemovedApplications.delete(oldestId)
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
  if (application.iconCandidate) candidates.push(application.iconCandidate)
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
      const iconEntries: string[] = []
      const executableEntries: string[] = []
      const shortcutEntries: string[] = []
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const fileName = entry.name.toLocaleLowerCase('en-US')
        const candidate = path.join(application.installLocation, entry.name)
        if (fileName.endsWith('.ico') || fileName.endsWith('.png') || fileName.endsWith('.jpg')) iconEntries.push(candidate)
        else if (fileName.endsWith('.exe') || fileName.endsWith('.dll')) executableEntries.push(candidate)
        else if (fileName.endsWith('.lnk') || fileName.endsWith('.url')) shortcutEntries.push(candidate)
      }
      candidates.push(...iconEntries, ...shortcutEntries, ...executableEntries)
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
  window: BrowserWindow,
  backupRegistryBeforeUninstall = true
): Promise<{ status: 'launched' | 'cancelled'; registryBackupCreated: boolean }> {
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
  if (confirmation.response !== 0) {
    return { status: 'cancelled', registryBackupCreated: false }
  }

  let registryBackupCreated = false
  if (backupRegistryBeforeUninstall && application.registryPath) {
    if (!isAllowedRegistryPath(application.registryPath)) {
      throw new Error('Uygulama kayıt defteri yedeği izin verilen alanın dışında.')
    }
    const backupDirectory = await mkdtemp(path.join(os.tmpdir(), 'discans-pre-uninstall-'))
    const backupPath = path.join(backupDirectory, 'uninstall-entry.reg')
    try {
      await execFileAsync('reg.exe', ['export', application.registryPath, backupPath, '/y'], {
        timeout: 15_000,
        windowsHide: true
      })
      if (!(await stat(backupPath)).isFile()) {
        throw new Error('Kayıt defteri yedeği oluşturulamadı.')
      }
      await quarantineItems(
        [{ path: backupPath, type: 'file' }],
        [{ registryPath: application.registryPath, backupPath }]
      )
      registryBackupCreated = true
    } finally {
      await rm(backupDirectory, { recursive: true, force: true })
    }
  }

  return new Promise((resolve, reject) => {
    const child = spawn(parsed.executable, parsed.args, {
      detached: false,
      stdio: 'ignore',
      windowsHide: false
    })
    let started = false
    child.once('error', (error) => reject(new Error(`Kaldırıcı başlatılamadı: ${error.message}`)))
    child.once('spawn', () => {
      started = true
      resolve({ status: 'launched', registryBackupCreated })
    })
    child.once('close', () => {
      if (started && !window.isDestroyed()) {
        window.webContents.send('uninstaller:completed', appId)
      }
    })
  })
}

interface ApplicationSearchRoot {
  path: string
  maxDepth: number
  includesShortcuts?: boolean
}

function getAllowedRoots(
  application: StoredApplication,
  depth: LeftoverScanDepth
): ApplicationSearchRoot[] {
  const home = os.homedir()
  const maximumDepth = depth === 'safe' ? 2 : depth === 'medium' ? 4 : 6
  const roots: ApplicationSearchRoot[] = [
    { path: process.env.LOCALAPPDATA ?? '', maxDepth: maximumDepth },
    { path: process.env.APPDATA ?? '', maxDepth: maximumDepth },
    { path: path.join(home, 'AppData', 'LocalLow'), maxDepth: maximumDepth },
    { path: process.env.PROGRAMDATA ?? process.env.ProgramData ?? '', maxDepth: maximumDepth },
    {
      path: path.join(home, 'Documents', 'My Games'),
      maxDepth: depth === 'safe' ? 1 : depth === 'medium' ? 3 : 5
    },
    {
      path: path.join(home, 'Documents', 'Saved Games'),
      maxDepth: depth === 'safe' ? 1 : depth === 'medium' ? 3 : 5
    },
    {
      path: path.join(home, 'Saved Games'),
      maxDepth: depth === 'safe' ? 1 : depth === 'medium' ? 3 : 5
    },
    {
      path: process.env.ProgramFiles ?? '',
      maxDepth: depth === 'safe' ? 1 : depth === 'medium' ? 2 : 3
    },
    {
      path: process.env['ProgramFiles(x86)'] ?? '',
      maxDepth: depth === 'safe' ? 1 : depth === 'medium' ? 2 : 3
    },
    {
      path: process.env.APPDATA
        ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
        : '',
      maxDepth: 2,
      includesShortcuts: true
    },
    {
      path: process.env.PROGRAMDATA
        ? path.join(process.env.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
        : '',
      maxDepth: 2,
      includesShortcuts: true
    },
    { path: path.join(home, 'Desktop'), maxDepth: 1, includesShortcuts: true },
    {
      path: process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Desktop') : '',
      maxDepth: 1,
      includesShortcuts: true
    }
  ]
  if (application.installLocation) {
    const installParent = path.dirname(path.resolve(application.installLocation))
    if (
      path.parse(installParent).root.toLocaleLowerCase('en-US') !==
      installParent.toLocaleLowerCase('en-US')
    ) {
      roots.push({
        path: installParent,
        maxDepth: 1
      })
    }
  }
  const uniqueRoots = new Map<string, ApplicationSearchRoot>()
  for (const root of roots) {
    if (!root.path) continue
    const resolved = path.resolve(root.path)
    const key = normalizeComparablePath(resolved)
    const previous = uniqueRoots.get(key)
    if (!previous || root.maxDepth > previous.maxDepth) {
      uniqueRoots.set(key, { ...root, path: resolved })
    } else if (root.includesShortcuts) {
      previous.includesShortcuts = true
    }
  }
  return [...uniqueRoots.values()]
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
  if (folder.length > application.length && folder.startsWith(application)) {
    return {
      confidence: 'medium',
      reason: 'Klasör adı uygulama adını içeriyor; kullanıcı kontrolü gerekli.'
    }
  }
  if (folder.length >= 8 && application.startsWith(folder)) {
    return { confidence: 'medium', reason: 'Klasör adı uygulama adına benzer; kullanıcı kontrolü gerekli.' }
  }
  return { confidence: 'low', reason: 'Klasör adı yalnızca genel bir benzerlik gösteriyor.' }
}

async function scanApplicationDirectories(
  application: StoredApplication,
  depth: LeftoverScanDepth
): Promise<{ candidates: StoredCandidate[]; skippedCount: number }> {
  const candidates: StoredCandidate[] = []
  const seenPaths = new Set<string>()
  let skippedCount = 0
  const publisherName = normalizeName(application.publisher)
  const inspectedLimit = depth === 'advanced' ? 40_000 : 20_000

  for (const searchRoot of getAllowedRoots(application, depth)) {
    const requestedRoot = searchRoot.path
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
    while (pending.length > 0 && inspected < inspectedLimit) {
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
        if (inspected >= inspectedLimit) {
          skippedCount += 1
          break
        }
        const candidatePath = path.join(current.directory, entry.name)
        const isShortcut =
          searchRoot.includesShortcuts &&
          entry.isFile() &&
          /\.(?:lnk|url)$/i.test(entry.name)
        if (isShortcut) {
          const shortcutName = path.basename(entry.name, path.extname(entry.name))
          if (!isApplicationShortcutName(shortcutName, application.name)) continue
          try {
            const info = await lstat(candidatePath)
            if (!info.isFile() || info.isSymbolicLink()) continue
            const resolvedCandidate = await realpath(candidatePath)
            if (!isWithinRoot(root, resolvedCandidate)) continue
            const key = normalizeComparablePath(resolvedCandidate)
            if (seenPaths.has(key)) continue
            seenPaths.add(key)
            const candidateConfidence = getDirectoryCandidateConfidence(
              shortcutName,
              application.name,
              application.installLocation
            )
            candidates.push({
              id: randomUUID(),
              type: 'file',
              path: candidatePath,
              sizeBytes: info.size,
              realPath: resolvedCandidate,
              safeRoot: root,
              confidence: candidateConfidence.confidence,
              reason: `Kaldırılan uygulamayla eşleşen kısayol. ${candidateConfidence.reason}`
            })
          } catch {
            skippedCount += 1
          }
          continue
        }
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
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
          const isSharedPublisherFolder =
            (publisherName.length >= 4 && normalizeName(entry.name) === publisherName) ||
            SHARED_APPLICATION_FOLDER_NAMES.has(normalizeName(entry.name))
          if (
            (isApplicationFolder || isSharedPublisherFolder) &&
            !seenPaths.has(normalizeComparablePath(resolvedCandidate))
          ) {
            seenPaths.add(normalizeComparablePath(resolvedCandidate))
            const candidateConfidence = getDirectoryCandidateConfidence(
              entry.name,
              application.name,
              application.installLocation
            )
            candidates.push({
              id: randomUUID(),
              type: 'directory',
              path: candidatePath,
              sizeBytes: await calculateDirectorySize(resolvedCandidate),
              realPath: resolvedCandidate,
              safeRoot: root,
              confidence: isSharedPublisherFolder ? 'medium' : candidateConfidence.confidence,
              reason: isSharedPublisherFolder
                ? `Ortak yayıncı klasörü; başka uygulama veya paylaşılan veri içerebilir. Manuel inceleme gerekir.`
                : candidateConfidence.reason
            })
          }

          if (current.depth < searchRoot.maxDepth && !isApplicationFolder) {
            pending.push({ directory: resolvedCandidate, depth: current.depth + 1 })
          }
        } catch {
          skippedCount += 1
        }
      }
    }

    if (inspected >= inspectedLimit) skippedCount += 1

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
          sizeBytes: await calculateDirectorySize(resolvedInstall),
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

function isApplicationShortcutName(name: string, applicationName: string): boolean {
  const normalizedName = normalizeName(name)
  const normalizedApplicationName = normalizeName(applicationName)
  return (
    normalizedName.length >= 4 &&
    normalizedApplicationName.length >= 4 &&
    (normalizedName === normalizedApplicationName ||
      normalizedName.startsWith(normalizedApplicationName))
  )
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

function getApplicationForCleanup(appId: string): StoredApplication | undefined {
  return installedApplications.get(appId) ?? recentlyRemovedApplications.get(appId)
}

function getRegistryKeyConfidence(registryPath: string, applicationName: string): CandidateConfidence {
  const parts = registryPath.split('\\').map(normalizeName)
  const normalizedName = normalizeName(applicationName)
  if ((parts.at(-1) ?? '') === normalizedName) return 'high'
  if (parts.slice(-2).join('') === normalizedName) return 'medium'
  return 'low'
}

function getStoredCandidateKey(candidate: StoredCandidate): string {
  return candidate.registryPath
    ? `registry:${candidate.registryPath.toLocaleLowerCase('en-US')}`
    : `path:${normalizeComparablePath(candidate.realPath)}`
}

function isLeftoverScanDepth(value: unknown): value is LeftoverScanDepth {
  return value === 'safe' || value === 'medium' || value === 'advanced'
}

export async function scanApplicationLeftovers(
  appId: unknown,
  requestedDepth: unknown = 'safe'
): Promise<DeepCleanScanResult> {
  if (typeof appId !== 'string') throw new Error('Uygulama seçimi geçersiz.')
  if (!isLeftoverScanDepth(requestedDepth)) throw new Error('Tarama derinliği geçersiz.')
  const depth = requestedDepth
  const application = getApplicationForCleanup(appId)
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
          sizeBytes: await calculateDirectorySize(realInstallPath),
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
      candidates: new Map(candidates.map((item) => [item.id, item])),
      depth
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
      depth,
      warning:
        'Bu Steam klasörünün kurulum manifesti bulunamadı. Yalnızca seçtiğiniz oyun klasörü karantinaya alınır ve geri alınabilir; içeriği kontrol edin.'
    }
  }
  const registryPath = application.registryPath

  const [registry, softwareKeys] = await Promise.all([
    queryInstalledRegistryApplications(),
    queryApplicationSoftwareKeys()
  ])
  const normalizedRegistryPath = registryPath.toLocaleLowerCase('en-US')
  const sourceKeyStillExists =
    registry.records.some(
      (record) => record.RegistryPath.toLocaleLowerCase('en-US') === normalizedRegistryPath
    ) ||
    softwareKeys.paths.some(
      (key) => key.toLocaleLowerCase('en-US') === normalizedRegistryPath
    )
  if (sourceKeyStillExists && application.installationState !== 'orphaned') {
    throw new Error(
      'Uygulamanın kayıt defteri girdisi hâlâ mevcut. Kaldırma işleminin tamamlanmasını bekleyip yeniden tarayın.'
    )
  }

  const applicationName = normalizeName(application.name)
  const publisher = normalizeName(application.publisher)
  if (
    application.installationState === 'installed' &&
    registry.records.some(
      (record) =>
        normalizeName(record.Name) === applicationName &&
        (!publisher || normalizeName(record.Publisher ?? '') === publisher)
    )
  ) {
    throw new Error('Aynı uygulama yeniden kayıtlı görünüyor; kalıntı taraması güvenlik için durduruldu.')
  }

  const directoryScan = await scanApplicationDirectories(application, depth)
  const candidates = directoryScan.candidates
  const shortcuts = candidates.filter((candidate) => candidate.type === 'file')
  const directories = candidates.filter((candidate) => candidate.type === 'directory')
  const deduplicated = new Map<string, StoredCandidate>()
  for (const candidate of [...directories, ...shortcuts]) {
    deduplicated.set(getStoredCandidateKey(candidate), candidate)
  }
  const currentSoftwareKeys = softwareKeys
  if (sourceKeyStillExists && application.installationState === 'orphaned') {
    deduplicated.set(`registry:${normalizedRegistryPath}`, {
      id: randomUUID(),
      type: 'registry-key',
      path: registryPath,
      sizeBytes: null,
      realPath: '',
      safeRoot: '',
      registryPath,
      confidence: 'high',
      reason: 'Yükleme klasörü bulunamadı; uygulamanın kendi kaldırma kayıt girdisi.'
    })
  }
  const currentNamedApplication = registry.records.find((record) => {
    const sameName = normalizeName(record.Name) === applicationName
    const samePublisher = !publisher || normalizeName(record.Publisher ?? '') === publisher
    return sameName && samePublisher
  })
  if (currentNamedApplication && (await hasRegistryInstallation(currentNamedApplication))) {
    throw new Error(
      'Aynı uygulama yeniden yüklü görünüyor; kalıntı taraması güvenlik için durduruldu.'
    )
  }
  if (!currentNamedApplication && applicationName.length >= 4) {
    for (const candidateRegistryPath of currentSoftwareKeys.paths) {
      if (
        !isAllowedRegistryPath(candidateRegistryPath) ||
        !isApplicationSoftwareKey(candidateRegistryPath, application.name)
      ) {
        continue
      }
      const confidence = getRegistryKeyConfidence(candidateRegistryPath, application.name)
      const registryKeyName = normalizeName(path.win32.basename(candidateRegistryPath))
      const safeConfidence =
        confidence === 'high' && SHARED_APPLICATION_FOLDER_NAMES.has(registryKeyName)
          ? 'medium'
          : confidence
      deduplicated.set(`registry:${candidateRegistryPath.toLocaleLowerCase('en-US')}`, {
        id: randomUUID(),
        type: 'registry-key',
        path: candidateRegistryPath,
        sizeBytes: null,
        realPath: '',
        safeRoot: '',
        registryPath: candidateRegistryPath,
        confidence: safeConfidence,
        reason:
          safeConfidence === 'high'
            ? 'Kayıt anahtarı uygulama adıyla tam eşleşiyor.'
            : SHARED_APPLICATION_FOLDER_NAMES.has(registryKeyName)
              ? 'Paylaşılan yayıncı veya bileşen anahtarı; başka uygulama ayarları içerebilir ve yalnızca elle seçilebilir.'
              : 'Kayıt anahtarı uygulama adıyla eşleşiyor; ortak ayar veya bileşen içerebilir.'
      })
    }
  }

  const allCandidates = [...deduplicated.values()]
  const scanId = randomUUID()
  deepCleanScans.set(scanId, {
    appId,
    candidates: new Map(allCandidates.map((candidate) => [candidate.id, candidate])),
    depth
  })
  if (deepCleanScans.size > 10) {
    const oldestScanId = deepCleanScans.keys().next().value
    if (oldestScanId) deepCleanScans.delete(oldestScanId)
  }
  return {
    scanId,
    appId,
    appName: application.name,
    candidates: allCandidates.map(({ id, type, path: candidatePath, sizeBytes, confidence, reason }) => ({
      id,
      type,
      path: candidatePath,
      sizeBytes,
      confidence,
      reason
    })),
    skippedCount: directoryScan.skippedCount + registry.skippedCount + softwareKeys.skippedCount,
    depth,
    warning:
      `Tarama derinliği: ${depth === 'safe' ? 'Güvenli' : depth === 'medium' ? 'Orta' : 'Gelişmiş'}. Ortak yayıncı klasörleri ve kayıt anahtarları başka uygulama verileri içerebilir; yalnızca yüksek güvenli adaylar otomatik seçilir. Seçilen klasör ve dosyalar karantinaya alınabilir; kayıt girdileri de yedeklenerek geri alınabilir.`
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

async function quarantineSelectedItems(
  items: Array<{ path: string; type: 'directory' | 'file' }>,
  registryPaths: string[]
): Promise<string | undefined> {
  const uniqueRegistryPaths = [...new Set(registryPaths)]
  if (items.length === 0 && uniqueRegistryPaths.length === 0) return undefined

  const backupDirectory = await mkdtemp(path.join(os.tmpdir(), 'discans-registry-backup-'))
  try {
    const registryBackups: Array<{ registryPath: string; backupPath: string }> = []
    const backupItems: Array<{ path: string; type: 'file' }> = []
    for (let index = 0; index < uniqueRegistryPaths.length; index += 1) {
      const registryPath = uniqueRegistryPaths[index]
      if (!isAllowedRegistryPath(registryPath)) {
        throw new Error('Kayıt defteri yolu izin verilen kaldırma alanlarında değil.')
      }
      const backupPath = path.join(backupDirectory, `registry-${index}.reg`)
      await execFileAsync('reg.exe', ['export', registryPath, backupPath, '/y'], {
        timeout: 15_000,
        windowsHide: true
      })
      if (!(await stat(backupPath)).isFile()) {
        throw new Error(`Kayıt defteri yedeği oluşturulamadı: ${registryPath}`)
      }
      registryBackups.push({ registryPath, backupPath })
      backupItems.push({ path: backupPath, type: 'file' })
    }

    const record = await quarantineItems([...items, ...backupItems], registryBackups)
    try {
      for (const registryPath of uniqueRegistryPaths) await removeRegistryKey(registryPath)
    } catch (error) {
      const rollback = await restoreQuarantineRecord(record.id)
      const rollbackDetail =
        rollback.failures.length > 0
          ? ` Geri alma sırasında: ${rollback.failures.map((failure) => failure.message).join('; ')}`
          : ''
      throw new Error(
        `Kayıt defteri temizliği tamamlanamadı; karantinaya alınan öğeler geri yüklendi.${rollbackDetail} ${
          error instanceof Error ? error.message : 'Bilinmeyen hata'
        }`
      )
    }
    return record.id
  } finally {
    await rm(backupDirectory, { recursive: true, force: true })
  }
}

export async function cleanApplicationLeftovers(
  scanId: unknown,
  candidateIds: unknown,
  window: BrowserWindow,
  preferQuarantine = true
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
    detail: `${selected.map((candidate) => candidate.path).join('\n').slice(0, 2800)}\n\n${
      preferQuarantine
        ? 'Seçilen dosyalar ve kayıt girdileri geri alınabilir karantinaya alınacak.'
        : 'Karantina kapalı. Seçilenler kalıcı olarak silinecek ve geri alınamayacak.'
    }`,
    buttons: [preferQuarantine ? 'Karantinaya Al' : 'Kalıcı Olarak Sil', 'Vazgeç'],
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
  const quarantineItemsToMove: Array<{ path: string; type: 'directory' | 'file' }> = []
  const registryPathsToQuarantine: string[] = []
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
      if (candidate.confidence === 'low') {
        skippedCount += 1
        failures.push({
          path: candidate.path,
          message: 'Düşük güvenli eşleşme güvenlik nedeniyle temizlenmedi.'
        })
        continue
      }
      if (candidate.type === 'directory' || candidate.type === 'file') {
        const root = await realpath(candidate.safeRoot)
        const currentPath = await realpath(candidate.path)
        const info = await lstat(candidate.path)
        if (
          (candidate.type === 'directory' ? !info.isDirectory() : !info.isFile()) ||
          info.isSymbolicLink() ||
          normalizeComparablePath(currentPath) !== normalizeComparablePath(candidate.realPath) ||
          !isWithinRoot(root, currentPath)
        ) {
          skippedCount += 1
          continue
        }
        quarantineItemsToMove.push({ path: currentPath, type: candidate.type })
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
      const application = getApplicationForCleanup(scan.appId)
      const sourceRecord = currentRegistry?.records.find(
        (record) =>
          record.RegistryPath.toLocaleLowerCase('en-US') ===
          candidate.registryPath?.toLocaleLowerCase('en-US')
      )
      if (
        sourceRecord &&
        application?.installationState === 'installed' &&
        (await hasRegistryInstallation(sourceRecord))
      ) {
        skippedCount += 1
        failures.push({
          path: candidate.path,
          message: 'Uygulama yeniden yüklü görünüyor; kayıt girdisi temizlenmedi.'
        })
        continue
      }
      registryPathsToQuarantine.push(candidate.registryPath)
    } catch (error) {
      failures.push({
        path: candidate.path,
        message: error instanceof Error ? error.message : 'Bilinmeyen bir hata oluştu.'
      })
    }
  }

  let undoId: string | undefined
  if (preferQuarantine) {
    try {
      undoId = await quarantineSelectedItems(quarantineItemsToMove, registryPathsToQuarantine)
      removedCount = quarantineItemsToMove.length + registryPathsToQuarantine.length
    } catch (error) {
      failures.push({
        path: [
          ...quarantineItemsToMove.map((item) => item.path),
          ...registryPathsToQuarantine
        ].join(', '),
        message: `Seçilen kalıntılar güvenli karantinaya alınamadı: ${
          error instanceof Error ? error.message : 'Bilinmeyen hata'
        }`
      })
    }
  } else {
    for (const item of quarantineItemsToMove) {
      try {
        await rm(item.path, { recursive: item.type === 'directory', force: false })
        removedCount += 1
      } catch (error) {
        skippedCount += 1
        failures.push({
          path: item.path,
          message: error instanceof Error ? error.message : 'Dosya kalıcı olarak silinemedi.'
        })
      }
    }
    for (const registryPath of registryPathsToQuarantine) {
      try {
        await removeRegistryKey(registryPath)
        removedCount += 1
      } catch (error) {
        skippedCount += 1
        failures.push({
          path: registryPath,
          message: error instanceof Error ? error.message : 'Kayıt girdisi silinemedi.'
        })
      }
    }
  }

  deepCleanScans.delete(scanId)
  recentlyRemovedApplications.delete(scan.appId)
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
  window: BrowserWindow,
  preferQuarantine = true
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
    detail: `${selected
      .map((candidate) => `${candidate.confidence.toUpperCase()} · ${candidate.path}`)
      .join('\n')
      .slice(0, 2800)}\n\n${
      preferQuarantine
        ? 'Seçilen klasör ve kayıt girdileri karantinaya alınarak geri alınabilir.'
        : 'Karantina kapalı. Seçilenler kalıcı olarak silinecek ve geri alınamayacak.'
    }`,
    buttons: [preferQuarantine ? 'Karantinaya Al' : 'Kalıcı Olarak Sil', 'Vazgeç'],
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
  const registryPaths: string[] = []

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
      registryPaths.push(candidate.path)
    } else {
      skippedCount += 1
    }
  }

  let undoId: string | undefined
  if (preferQuarantine && (directoryItems.length > 0 || registryPaths.length > 0)) {
    try {
      undoId = await quarantineSelectedItems(directoryItems, registryPaths)
      removedCount += directoryItems.length + registryPaths.length
    } catch (error) {
      failures.push({
        path: [...directoryItems.map((item) => item.path), ...registryPaths].join(', '),
        message: `Yetim kalıntılar karantinaya alınamadı: ${
          error instanceof Error ? error.message : 'Bilinmeyen hata'
        }`
      })
    }
  } else {
    for (const item of directoryItems) {
      try {
        await rm(item.path, { recursive: true, force: false })
        removedCount += 1
      } catch (error) {
        skippedCount += 1
        failures.push({
          path: item.path,
          message: error instanceof Error ? error.message : 'Klasör kalıcı olarak silinemedi.'
        })
      }
    }
    for (const registryPath of registryPaths) {
      try {
        await removeRegistryKey(registryPath)
        removedCount += 1
      } catch (error) {
        skippedCount += 1
        failures.push({
          path: registryPath,
          message: error instanceof Error ? error.message : 'Kayıt anahtarı silinemedi.'
        })
      }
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
