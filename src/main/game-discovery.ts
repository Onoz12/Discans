import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { mt } from './i18n.ts'

const execFileAsync = promisify(execFile)
export interface DiscoveredStoreGame {
  id: string
  name: string
  publisher: string
  installLocation: string
  source: 'steam' | 'epic' | 'gog' | 'xbox' | 'ea' | 'ubisoft' | 'battle-net' | 'riot'
  installationState: 'installed' | 'orphaned'
  iconCandidate?: string
  sizeBytes?: number
}

interface DiscoveryResult {
  games: DiscoveredStoreGame[]
  skippedCount: number
}

export interface DiscoveredModFolder {
  name: string
  path: string
  source: 'mod-manager' | 'game-folder'
  confidence: 'high' | 'medium'
  reason: string
}

function decodeVdfValue(value: string): string {
  return value.replace(/\\\\/g, '\\').replace(/\\"/g, '"')
}

export function readVdfStringValues(contents: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const [key, value] of readVdfStringPairs(contents)) values.set(key, value)
  return values
}

export function readVdfStringPairs(contents: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  const pairPattern = /"([^"\\]*(?:\\.[^"\\]*)*)"\s*"((?:\\.|[^"\\])*)"/g
  for (const match of contents.matchAll(pairPattern)) {
    pairs.push([decodeVdfValue(match[1]), decodeVdfValue(match[2])])
  }
  return pairs
}

function uniquePaths(paths: string[]): string[] {
  const unique = new Map<string, string>()
  for (const candidate of paths) {
    const resolved = path.resolve(candidate)
    unique.set(resolved.toLocaleLowerCase('en-US'), resolved)
  }
  return [...unique.values()]
}

function defaultSteamRoots(): string[] {
  const home = os.homedir()
  return uniquePaths(
    [
      process.env['ProgramFiles(x86)']
        ? path.join(process.env['ProgramFiles(x86)'], 'Steam')
        : '',
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Steam') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Steam') : '',
      path.join(home, '.steam', 'steam'),
      path.join(home, '.local', 'share', 'Steam')
    ].filter(Boolean)
  )
}

async function findSteamRoots(): Promise<{ roots: string[]; skippedCount: number }> {
  const roots = defaultSteamRoots()
  let skippedCount = 0
  try {
    const { stdout } = await execFileAsync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024 }
    )
    const registeredRoot = /^\s*SteamPath\s+REG_\w+\s+(.+?)\s*$/im.exec(stdout)?.[1]
    if (registeredRoot && path.isAbsolute(registeredRoot)) roots.push(registeredRoot)
  } catch {
    // Steam is optional, and its per-user install location may not be registered.
  }
  for (const steamRoot of [...roots]) {
    const libraryConfig = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf')
    try {
      const contents = await readFile(libraryConfig, 'utf8')
      const pairs = readVdfStringPairs(contents)
      for (const [key, value] of pairs) {
        if ((key === 'path' || /^\d+$/.test(key)) && value && path.isAbsolute(value)) {
          roots.push(value)
        }
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      skippedCount += 1
    }
  }
  return { roots: uniquePaths(roots), skippedCount }
}

async function existingDirectory(directoryPath: string): Promise<string | null> {
  try {
    const info = await lstat(directoryPath)
    return info.isDirectory() && !info.isSymbolicLink() ? await realpath(directoryPath) : null
  } catch {
    return null
  }
}

async function existingFile(filePath: string): Promise<string | null> {
  try {
    const info = await lstat(filePath)
    return info.isFile() && !info.isSymbolicLink() ? filePath : null
  } catch {
    return null
  }
}

const SKIPPED_ICON_DIRECTORIES = new Set([
  'redist',
  '_commonredist',
  'directx',
  'vcredist',
  'dotnet',
  'installers',
  '__installer',
  'locales',
  'logs',
  'crashreports',
  'crashreport'
])

async function findLocalIconCandidate(directoryPath: string): Promise<string | undefined> {
  try {
    const icons: Array<{ file: string; depth: number }> = []
    const shortcuts: string[] = []
    const executables: Array<{ file: string; depth: number }> = []
    const pending = [{ directory: directoryPath, depth: 0 }]
    let inspected = 0
    while (pending.length > 0 && inspected < 200) {
      const current = pending.shift()
      if (!current) break
      let entries
      try {
        entries = await readdir(current.directory, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        inspected += 1
        if (inspected > 200) break
        const candidate = path.join(current.directory, entry.name)
        if (entry.isDirectory()) {
          if (
            current.depth < 2 &&
            !SKIPPED_ICON_DIRECTORIES.has(entry.name.toLocaleLowerCase('en-US'))
          ) {
            pending.push({ directory: candidate, depth: current.depth + 1 })
          }
          continue
        }
        if (!entry.isFile()) continue
        const lowerName = entry.name.toLocaleLowerCase('en-US')
        if (/\.(?:ico|png|jpg|jpeg)$/.test(lowerName)) {
          icons.push({ file: candidate, depth: current.depth })
        } else if (/\.(?:lnk|url)$/.test(lowerName)) {
          shortcuts.push(candidate)
        } else if (/\.(?:exe|dll)$/.test(lowerName)) {
          executables.push({ file: candidate, depth: current.depth })
        }
      }
    }
    const score = (entry: { file: string; depth: number }) => {
      const base = path
        .basename(entry.file, path.extname(entry.file))
        .toLocaleLowerCase('en-US')
      let value = -entry.depth * 4
      if (/unins|uninstall|setup|update|crash|report|helper|redist/.test(base)) value -= 30
      if (/^(?:game|launcher)$/.test(base)) value += 10
      return value
    }
    executables.sort((left, right) => score(right) - score(left))
    icons.sort((left, right) => score(right) - score(left))
    return [
      ...executables.map((entry) => entry.file),
      ...shortcuts,
      ...icons.map((entry) => entry.file)
    ][0]
  } catch {
    return undefined
  }
}

async function discoverSteamGames(): Promise<DiscoveryResult> {
  const { roots, skippedCount: initialSkippedCount } = await findSteamRoots()
  let skippedCount = initialSkippedCount
  const games: DiscoveredStoreGame[] = []
  for (const root of roots) {
    const steamApps = path.join(root, 'steamapps')
    let entries
    try {
      entries = await readdir(steamApps, { withFileTypes: true })
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      skippedCount += 1
      continue
    }

    const installedDirectories = new Set<string>()
    let hasUnreadableManifest = false
    for (const entry of entries) {
      const appMatch = /^appmanifest_(\d+)\.acf$/i.exec(entry.name)
      if (!entry.isFile() || !appMatch) continue
      try {
        const manifest = readVdfStringValues(
          await readFile(path.join(steamApps, entry.name), 'utf8')
        )
        const gameName = manifest.get('name')?.trim()
        const installDirectory = manifest.get('installdir')?.trim()
        const appId = manifest.get('appid')?.trim() || appMatch[1]
        const sizeOnDisk = Number(manifest.get('SizeOnDisk') ?? 0)
        if (!gameName || !installDirectory || path.basename(installDirectory) !== installDirectory) {
          skippedCount += 1
          hasUnreadableManifest = true
          continue
        }
        installedDirectories.add(installDirectory.toLocaleLowerCase('en-US'))
        const installLocation = await existingDirectory(
          path.join(steamApps, 'common', installDirectory)
        )
        if (!installLocation) {
          skippedCount += 1
          continue
        }
        const libraryCacheIcon =
          (await existingFile(path.join(root, 'appcache', 'librarycache', `${appId}_icon.jpg`))) ??
          (await existingFile(path.join(root, 'appcache', 'librarycache', `${appId}_logo.png`)))
        games.push({
          id: `store:steam:${appId}`,
          name: gameName,
          publisher: 'Steam',
          installLocation,
          source: 'steam',
          installationState: 'installed',
          iconCandidate: libraryCacheIcon ?? (await findLocalIconCandidate(installLocation)),
          sizeBytes: Number.isFinite(sizeOnDisk) && sizeOnDisk > 0 ? sizeOnDisk : undefined
        })
      } catch {
        skippedCount += 1
        hasUnreadableManifest = true
      }
    }

    if (hasUnreadableManifest) continue
    const commonDirectory = path.join(steamApps, 'common')
    let installedFolders
    try {
      installedFolders = await readdir(commonDirectory, { withFileTypes: true })
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      skippedCount += 1
      continue
    }
    const canonicalCommonDirectory = await realpath(commonDirectory).catch(() => null)
    for (const entry of installedFolders) {
      if (
        !entry.isDirectory() ||
        entry.isSymbolicLink() ||
        installedDirectories.has(entry.name.toLocaleLowerCase('en-US'))
      ) {
        continue
      }
      const installLocation = await existingDirectory(path.join(commonDirectory, entry.name))
      if (
        !installLocation ||
        !canonicalCommonDirectory ||
        path.dirname(installLocation) !== canonicalCommonDirectory
      ) {
        skippedCount += 1
        continue
      }
      const orphanId = createHash('sha256')
        .update(installLocation.toLocaleLowerCase('en-US'))
        .digest('hex')
      games.push({
        id: `store:steam:orphan:${orphanId}`,
        name: entry.name,
        publisher: 'Steam library',
        installLocation,
        source: 'steam',
        installationState: 'orphaned'
      })
    }
  }
  return { games, skippedCount }
}

async function discoverEpicGames(): Promise<DiscoveryResult> {
  const programData = process.env.ProgramData || process.env.PROGRAMDATA || 'C:\\ProgramData'
  const manifestDirectory = path.join(
    programData,
    'Epic',
    'EpicGamesLauncher',
    'Data',
    'Manifests'
  )
  let entries
  try {
    entries = await readdir(manifestDirectory, { withFileTypes: true })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { games: [], skippedCount: 0 }
    }
    return { games: [], skippedCount: 1 }
  }

  const games: DiscoveredStoreGame[] = []
  let skippedCount = 0
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLocaleLowerCase('en-US').endsWith('.item')) continue
    try {
      const manifest: unknown = JSON.parse(
        await readFile(path.join(manifestDirectory, entry.name), 'utf8')
      )
      if (!manifest || typeof manifest !== 'object') {
        skippedCount += 1
        continue
      }
      const record = manifest as Record<string, unknown>
      const name = typeof record.DisplayName === 'string' ? record.DisplayName.trim() : ''
      const appName = typeof record.AppName === 'string' ? record.AppName.trim() : ''
      const installPath =
        typeof record.InstallLocation === 'string' ? record.InstallLocation.trim() : ''
      if (!name || !appName || !installPath) {
        skippedCount += 1
        continue
      }
      const installLocation = await existingDirectory(installPath)
      if (!installLocation) {
        skippedCount += 1
        continue
      }
      const launchExecutable =
        typeof record.LaunchExecutable === 'string' ? record.LaunchExecutable.trim() : ''
      const launchExecutablePath = launchExecutable
        ? await existingFile(path.resolve(installLocation, launchExecutable))
        : null
      games.push({
        id: `store:epic:${appName}`,
        name,
        publisher: 'Epic Games',
        installLocation,
        source: 'epic',
        installationState: 'installed',
        iconCandidate:
          launchExecutablePath ?? (await findLocalIconCandidate(installLocation))
      })
    } catch {
      skippedCount += 1
    }
  }
  return { games, skippedCount }
}

function uniqueGames(games: DiscoveredStoreGame[]): DiscoveredStoreGame[] {
  const unique = new Map<string, DiscoveredStoreGame>()
  for (const game of games) {
    unique.set(`${game.source}:${path.resolve(game.installLocation).toLocaleLowerCase('en-US')}`, game)
  }
  return [...unique.values()]
}

async function discoverKnownLauncherGames(
  source: 'gog' | 'xbox' | 'ea' | 'ubisoft' | 'battle-net' | 'riot',
  publisher: string,
  roots: string[]
): Promise<DiscoveryResult> {
  const games: DiscoveredStoreGame[] = []
  let skippedCount = 0
  for (const root of roots.filter(Boolean)) {
    try {
      const entries = await readdir(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        const installLocation = await existingDirectory(path.join(root, entry.name))
        if (!installLocation) {
          skippedCount += 1
          continue
        }
        const slug = createHash('sha256')
          .update(installLocation.toLocaleLowerCase('en-US'))
          .digest('hex')
        games.push({
          id: `store:${source}:folder:${slug}`,
          name: entry.name,
          publisher,
          installLocation,
          source,
          installationState: 'installed',
          iconCandidate: await findLocalIconCandidate(installLocation)
        })
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') continue
      skippedCount += 1
    }
  }
  return { games: uniqueGames(games), skippedCount }
}

async function discoverOtherStoreGames(): Promise<DiscoveryResult> {
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const programData = process.env.ProgramData || process.env.PROGRAMDATA || 'C:\\ProgramData'
  const roots: Record<'gog' | 'xbox' | 'ea' | 'ubisoft' | 'battle-net' | 'riot', { publisher: string; roots: string[] }> = {
    gog: {
      publisher: 'GOG',
      roots: [
        path.join(programFilesX86 || 'C:\\Program Files (x86)', 'GOG Galaxy', 'Games'),
        path.join(programData, 'GOG.com', 'Galaxy', 'games'),
        path.join(programFilesX86 || 'C:\\Program Files (x86)', 'GOG Games')
      ]
    },
    xbox: {
      publisher: 'Xbox / Microsoft',
      roots: ['C:\\XboxGames']
    },
    ea: {
      publisher: 'Electronic Arts',
      roots: [
        path.join(programFilesX86 || 'C:\\Program Files (x86)', 'EA Games'),
        path.join(programFiles || 'C:\\Program Files', 'EA Games'),
        path.join(programFilesX86 || 'C:\\Program Files (x86)', 'Electronic Arts', 'EA Games')
      ]
    },
    ubisoft: {
      publisher: 'Ubisoft',
      roots: [
        path.join(programFilesX86 || 'C:\\Program Files (x86)', 'Ubisoft', 'Ubisoft Game Launcher', 'games'),
        path.join(programFiles || 'C:\\Program Files', 'Ubisoft')
      ]
    },
    'battle-net': {
      publisher: 'Blizzard / Battle.net',
      roots: [
        path.join(programFilesX86 || 'C:\\Program Files (x86)', 'Battle.net'),
        path.join(programFiles || 'C:\\Program Files', 'Battle.net')
      ]
    },
    riot: {
      publisher: 'Riot Games',
      roots: ['C:\\Riot Games']
    }
  }

  const results = await Promise.all(
    (Object.keys(roots) as Array<keyof typeof roots>).map((source) =>
      discoverKnownLauncherGames(source, roots[source].publisher, roots[source].roots)
    )
  )
  return {
    games: uniqueGames(results.flatMap((result) => result.games)),
    skippedCount: results.reduce((total, result) => total + result.skippedCount, 0)
  }
}

export async function discoverModFolders(): Promise<{ folders: DiscoveredModFolder[]; skippedCount: number }> {
 if (process.platform !== 'win32') return { folders: [], skippedCount: 0 }
 const appData = process.env.APPDATA
 const localAppData = process.env.LOCALAPPDATA
 const home = os.homedir()
 const managerRoots = [
   appData ? path.join(appData, 'Vortex') : '',
   appData ? path.join(appData, 'r2modman') : '',
   appData ? path.join(appData, 'ModOrganizer2') : '',
   appData ? path.join(appData, 'Mod Organizer') : '',
   appData ? path.join(appData, 'PrismLauncher') : '',
   appData ? path.join(appData, 'PolyMC') : '',
   localAppData ? path.join(localAppData, 'Overwolf') : '',
   path.join(home, 'Documents', 'My Games')
 ].filter(Boolean)

 const folders: DiscoveredModFolder[] = []
 let skippedCount = 0
 for (const root of managerRoots) {
   try {
     const info = await lstat(root)
     if (!info.isDirectory() || info.isSymbolicLink()) continue
     const realRoot = await realpath(root)
     if (realRoot !== path.resolve(root) && process.platform === 'win32') continue
     const candidates = new Set<string>()
     candidates.add(realRoot)
     const entries = await readdir(realRoot, { withFileTypes: true })
     for (const entry of entries) {
       if (!entry.isDirectory() || entry.isSymbolicLink()) continue
       const name = entry.name.toLocaleLowerCase('en-US')
       if (
         name.includes('mod') ||
         name.includes('addon') ||
         name.includes('plugins') ||
         name.includes('instances') ||
         name.includes('profiles')
       ) {
         candidates.add(path.join(realRoot, entry.name))
       }
     }
     for (const candidate of candidates) {
       folders.push({
         name: path.basename(candidate) || path.basename(root),
         path: candidate,
         source: 'mod-manager',
         confidence: 'high',
         reason: mt('Tanımlı Mod Manager veya mod çalışma klasörü.')
       })
     }
   } catch (error) {
     const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
     if (code !== 'ENOENT') skippedCount += 1
   }
 }

 return { folders: uniqueModFolders(folders), skippedCount }
}

function uniqueModFolders(folders: DiscoveredModFolder[]): DiscoveredModFolder[] {
 const unique = new Map<string, DiscoveredModFolder>()
 for (const folder of folders) {
   unique.set(path.resolve(folder.path).toLocaleLowerCase('en-US'), folder)
 }
 return [...unique.values()]
}

export async function discoverInstalledStoreGames(): Promise<DiscoveryResult> {
  if (process.platform !== 'win32') {
    return { games: [], skippedCount: 0 }
  }
  const results = await Promise.all([
    discoverSteamGames(),
    discoverEpicGames(),
    discoverOtherStoreGames()
  ])
  return {
    games: results.flatMap((result) => result.games),
    skippedCount: results.reduce((total, result) => total + result.skippedCount, 0)
  }
}
