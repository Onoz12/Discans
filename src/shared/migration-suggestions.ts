import type { DiskStorageResult } from './disk-storage-analyzer'
import type { InstalledApplication } from './uninstaller'
import type { MigrationDrive } from './migrator'

export interface MigrationSuggestion {
  id: string
  name: string
  path: string
  sizeBytes: number
  category: 'game' | 'developer' | 'application'
  toolName?: string
  sourceDrive: string
}

const MOVABLE_DEV_KINDS = new Set([
  'android-mobile',
  'ai-model-cache',
  'sdk-toolchain',
  'ide-editor',
  'coding-agent'
])

function normalizeSuggestionPath(value: string): string {
  return value.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

function getDrivePrefix(filePath: string): string | null {
  const match = /^([a-z]:)\\?/i.exec(filePath.replace(/\//g, '\\'))
  return match ? `${match[1]}\\`.toLocaleLowerCase('en-US') : null
}

function isDriveRoot(filePath: string): boolean {
  return /^[a-z]:\\?$/i.test(filePath.replace(/\//g, '\\').trim())
}

export function pickBestTargetDrive(
  sourcePath: string,
  drives: readonly MigrationDrive[]
): MigrationDrive | null {
  const sourceDrive = getDrivePrefix(sourcePath)
  if (!sourceDrive) return null
  const candidates = drives.filter((drive) => {
    const drivePrefix = getDrivePrefix(drive.path)
    return drivePrefix !== null && drivePrefix !== sourceDrive
  })
  if (candidates.length === 0) return null
  return [...candidates].sort(
    (left, right) => (right.freeBytes ?? -1) - (left.freeBytes ?? -1)
  )[0]
}

export function buildMigrationSuggestions({
  scanResult,
  applications,
  availableDrives,
  minBytes = 100 * 1024 ** 2,
  limit = 8
}: {
  scanResult: DiskStorageResult | null
  applications: readonly InstalledApplication[]
  availableDrives: readonly MigrationDrive[]
  minBytes?: number
  limit?: number
}): MigrationSuggestion[] {
  const byPath = new Map<string, MigrationSuggestion>()

  const upsert = (suggestion: MigrationSuggestion) => {
    if (!suggestion.path || isDriveRoot(suggestion.path)) return
    if (suggestion.sizeBytes < minBytes) return
    if (!pickBestTargetDrive(suggestion.path, availableDrives)) return
    const key = normalizeSuggestionPath(suggestion.path)
    const existing = byPath.get(key)
    if (!existing || suggestion.sizeBytes > existing.sizeBytes) {
      byPath.set(key, suggestion)
    }
  }

  for (const app of applications) {
    if (app.installationState !== 'installed' || !app.installLocation) continue
    const sourceDrive = getDrivePrefix(app.installLocation)
    if (!sourceDrive) continue
    const sizeBytes = scanResult?.applicationSizes?.[app.id] ?? 0
    upsert({
      id: `app:${app.id}`,
      name: app.name,
      path: app.installLocation,
      sizeBytes,
      category:
        app.category === 'game'
          ? 'game'
          : app.category === 'developer'
            ? 'developer'
            : 'application',
      sourceDrive: sourceDrive.slice(0, 2).toUpperCase()
    })
  }

  for (const item of scanResult?.developerItems ?? []) {
    if (!MOVABLE_DEV_KINDS.has(item.kind)) continue
    const sourceDrive = getDrivePrefix(item.path)
    if (!sourceDrive) continue
    upsert({
      id: item.id,
      name: item.name,
      path: item.path,
      sizeBytes: item.sizeBytes,
      category: 'developer',
      toolName: item.toolName,
      sourceDrive: sourceDrive.slice(0, 2).toUpperCase()
    })
  }

  return [...byPath.values()]
    .sort((left, right) => right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name))
    .slice(0, Math.max(1, limit))
}
