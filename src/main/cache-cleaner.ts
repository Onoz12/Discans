import { lstat, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  CacheTargetGroup,
  SafeCacheCleanResult,
  SafeCacheEntry
} from '../shared/cache-cleaner'
import { getDiscansTestRoot } from './discans-test-scope.ts'
import { isProtectedPath } from './protected-paths.ts'
import { quarantineItems, type QuarantineRecord } from './recycle-bin-service.ts'
import { mt } from './i18n.ts'

export interface SafeCacheTargetSpec {
  id: string
  name: string
  group: CacheTargetGroup
  path: string
}

export interface ProtectedPathContext {
  systemRoot: string
  userData: string
  quarantineRoot: string
  userProfile: string
  programFiles: string[]
  programData: string
}

export interface SafeCacheCleanerOptions {
  targets?: readonly SafeCacheTargetSpec[]
  protectedContext?: ProtectedPathContext
  confirm?: (entries: readonly SafeCacheEntry[], itemCount: number, totalBytes: number) => Promise<boolean>
  quarantine?: (items: Array<{ path: string; type: 'directory' | 'file' }>) => Promise<QuarantineRecord>
}

export function getDefaultProtectedContext(userData = ''): ProtectedPathContext {
  const localAppData =
    process.env.LOCALAPPDATA ||
    process.env.APPDATA ||
    path.join(os.homedir(), 'AppData', 'Local')
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const systemDrive = path.win32.parse(systemRoot).root || 'C:\\'
  return {
    systemRoot,
    userData,
    quarantineRoot: path.join(localAppData, 'Discans', 'Quarantine'),
    userProfile: process.env.USERPROFILE || os.homedir(),
    programFiles: [
      process.env.ProgramFiles || path.win32.join(systemDrive, 'Program Files'),
      process.env['ProgramFiles(x86)'] || path.win32.join(systemDrive, 'Program Files (x86)')
    ],
    programData: process.env.ProgramData || path.win32.join(systemDrive, 'ProgramData')
  }
}

export function getDefaultSafeCacheTargets(): SafeCacheTargetSpec[] {
  const localAppData = process.env.LOCALAPPDATA
  const appData = process.env.APPDATA
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const programFiles = process.env.ProgramFiles
  const candidates: SafeCacheTargetSpec[] = []

  if (localAppData) {
    candidates.push(
      { id: 'nvidia-dxcache', name: 'NVIDIA DXCache', group: 'gpu-shaders', path: path.join(localAppData, 'NVIDIA', 'DXCache') },
      { id: 'nvidia-glcache', name: 'NVIDIA GLCache', group: 'gpu-shaders', path: path.join(localAppData, 'NVIDIA', 'GLCache') },
      { id: 'nvidia-optixcache', name: 'NVIDIA OptixCache', group: 'gpu-shaders', path: path.join(localAppData, 'NVIDIA', 'OptixCache') },
      { id: 'nvidia-nv-cache', name: 'NVIDIA NV_Cache', group: 'gpu-shaders', path: path.join(localAppData, 'NVIDIA Corporation', 'NV_Cache') },
      { id: 'amd-dxcache', name: 'AMD DxCache', group: 'gpu-shaders', path: path.join(localAppData, 'AMD', 'DxCache') },
      { id: 'amd-vkcache', name: 'AMD VkCache', group: 'gpu-shaders', path: path.join(localAppData, 'AMD', 'VkCache') },
      { id: 'directx-d3dscache', name: 'DirectX D3DSCache', group: 'gpu-shaders', path: path.join(localAppData, 'D3DSCache') },
      { id: 'steam-htmlcache', name: 'Steam htmlcache', group: 'game-launchers', path: path.join(localAppData, 'Steam', 'htmlcache') },
      { id: 'epic-webcache', name: 'Epic Games webcache', group: 'game-launchers', path: path.join(localAppData, 'EpicGamesLauncher', 'Saved', 'webcache') },
      { id: 'epic-webcache-4430', name: 'Epic Games webcache_4430', group: 'game-launchers', path: path.join(localAppData, 'EpicGamesLauncher', 'Saved', 'webcache_4430') },
      { id: 'windows-crashdumps', name: 'Windows CrashDumps', group: 'apps-windows', path: path.join(localAppData, 'CrashDumps') },
      { id: 'windows-inetcache', name: 'Windows INetCache', group: 'apps-windows', path: path.join(localAppData, 'Microsoft', 'Windows', 'INetCache') }
    )
  }

  for (const base of [programFilesX86, programFiles]) {
    if (!base) continue
    const suffix = base === programFilesX86 ? 'x86' : 'x64'
    candidates.push(
      { id: `steam-httpcache-${suffix}`, name: 'Steam httpcache', group: 'game-launchers', path: path.join(base, 'Steam', 'appcache', 'httpcache') },
      { id: `steam-depotcache-${suffix}`, name: 'Steam depotcache', group: 'game-launchers', path: path.join(base, 'Steam', 'depotcache') },
      { id: `steam-shadercache-${suffix}`, name: 'Steam shadercache', group: 'game-launchers', path: path.join(base, 'Steam', 'steamapps', 'shadercache') }
    )
  }

  if (appData) {
    candidates.push(
      { id: 'discord-cache', name: 'Discord Cache', group: 'apps-windows', path: path.join(appData, 'discord', 'Cache') },
      { id: 'discord-code-cache', name: 'Discord Code Cache', group: 'apps-windows', path: path.join(appData, 'discord', 'Code Cache') },
      { id: 'discord-gpucache', name: 'Discord GPUCache', group: 'apps-windows', path: path.join(appData, 'discord', 'GPUCache') }
    )
  }

  return candidates
}

async function measureDirectory(rootPath: string): Promise<{ sizeBytes: number; fileCount: number }> {
  let sizeBytes = 0
  let fileCount = 0
  const stack: string[] = [rootPath]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) continue
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name)
      try {
        const info = await lstat(fullPath)
        if (info.isSymbolicLink()) continue
        if (info.isDirectory()) stack.push(fullPath)
        else if (info.isFile()) {
          sizeBytes += info.size
          fileCount += 1
        }
      } catch {
        continue
      }
    }
  }
  return { sizeBytes, fileCount }
}

export async function scanSafeCaches(
  options: SafeCacheCleanerOptions = {}
): Promise<SafeCacheEntry[]> {
  if (getDiscansTestRoot() && !options.targets) return []
  const targets = options.targets ?? getDefaultSafeCacheTargets()
  const protectedContext = options.protectedContext ?? getDefaultProtectedContext()
  const discovered: SafeCacheEntry[] = []
  const seenPaths = new Set<string>()

  for (const target of targets) {
    const resolved = path.resolve(target.path)
    const key = resolved.toLocaleLowerCase('en-US')
    if (seenPaths.has(key)) continue
    seenPaths.add(key)

    let info
    try {
      info = await lstat(resolved)
    } catch {
      continue
    }
    if (!info.isDirectory() || info.isSymbolicLink()) continue
    if (isProtectedPath(resolved, protectedContext)) continue

    const measured = await measureDirectory(resolved)
    if (measured.sizeBytes <= 0 || measured.fileCount <= 0) continue

    discovered.push({
      id: target.id,
      name: target.name,
      group: target.group,
      path: resolved,
      sizeBytes: measured.sizeBytes,
      fileCount: measured.fileCount
    })
  }

  return discovered.sort((left, right) => right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name))
}

export async function cleanSafeCaches(
  selectedIds: readonly string[],
  options: SafeCacheCleanerOptions = {}
): Promise<SafeCacheCleanResult> {
  const uniqueIds = new Set(
    selectedIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
  )
  if (uniqueIds.size === 0) {
    return { status: 'completed', cleanedCount: 0, cleanedBytes: 0, skippedCount: 0, cleanedPaths: [] }
  }

  const protectedContext = options.protectedContext ?? getDefaultProtectedContext()
  const discovered = await scanSafeCaches(options)
  const selectedEntries = discovered.filter((entry) => uniqueIds.has(entry.id))
  if (selectedEntries.length === 0) {
    return { status: 'completed', cleanedCount: 0, cleanedBytes: 0, skippedCount: 0, cleanedPaths: [] }
  }

  const itemsToQuarantine: Array<{ path: string; type: 'directory' | 'file' }> = []
  let skippedCount = 0
  let totalBytes = 0

  for (const cache of selectedEntries) {
    let entries
    try {
      entries = await readdir(cache.path, { withFileTypes: true })
    } catch {
      skippedCount += 1
      continue
    }
    for (const entry of entries) {
      const childPath = path.join(cache.path, entry.name)
      try {
        const info = await lstat(childPath)
        if (info.isSymbolicLink() || isProtectedPath(childPath, protectedContext)) {
          skippedCount += 1
          continue
        }
        if (info.isDirectory()) {
          const measured = await measureDirectory(childPath)
          totalBytes += measured.sizeBytes
          itemsToQuarantine.push({ path: childPath, type: 'directory' })
        } else if (info.isFile()) {
          totalBytes += info.size
          itemsToQuarantine.push({ path: childPath, type: 'file' })
        }
      } catch {
        skippedCount += 1
      }
    }
  }

  if (itemsToQuarantine.length === 0) {
    return { status: 'completed', cleanedCount: 0, cleanedBytes: 0, skippedCount, cleanedPaths: [] }
  }

  if (options.confirm) {
    const allowed = await options.confirm(selectedEntries, itemsToQuarantine.length, totalBytes)
    if (!allowed) {
      return { status: 'cancelled', cleanedCount: 0, cleanedBytes: 0, skippedCount, cleanedPaths: [] }
    }
  }

  const quarantineFn = options.quarantine ?? ((items) => quarantineItems(items))
  try {
    const record = await quarantineFn(itemsToQuarantine)
    return {
      status: 'completed',
      cleanedCount: record.entries.length,
      cleanedBytes: totalBytes,
      skippedCount,
      undoId: record.id,
      cleanedPaths: record.entries.map((entry) => entry.originalPath)
    }
  } catch (error) {
    throw new Error(
      mt('Güvenli önbellekler karantinaya alınamadı: {error}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen hata.')
      })
    )
  }
}
