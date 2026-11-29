import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type DisplaySizeBasis,
  type DisplaySizeUnit,
  type WindowStartupBehavior
} from '../shared/app-settings.ts'
import type { LeftoverScanDepth } from '../shared/uninstaller.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeAppSettings(value: unknown): AppSettings {
  if (!isRecord(value)) throw new Error('Ayarlar biçimi geçersiz.')
  const merged = { ...DEFAULT_APP_SETTINGS, ...value }
  const validSizeUnits: DisplaySizeUnit[] = ['auto', 'gb', 'mb']
  const validSizeBases: DisplaySizeBasis[] = ['logical', 'allocated']
  const validDepths: LeftoverScanDepth[] = ['safe', 'medium', 'advanced']
  const validStartupBehaviors: WindowStartupBehavior[] = ['normal', 'maximized', 'fullscreen']

  if (
    !validSizeUnits.includes(merged.displaySizeUnit as DisplaySizeUnit) ||
    !validSizeBases.includes(merged.displaySizeBasis as DisplaySizeBasis) ||
    typeof merged.includeHiddenSystem !== 'boolean' ||
    !Number.isInteger(merged.scanDepthLimit) ||
    (merged.scanDepthLimit as number) < 0 ||
    (merged.scanDepthLimit as number) > 256 ||
    typeof merged.treemapMinBoxPercent !== 'number' ||
    !Number.isFinite(merged.treemapMinBoxPercent) ||
    merged.treemapMinBoxPercent < 0.05 ||
    merged.treemapMinBoxPercent > 5 ||
    !Array.isArray(merged.excludedFolders) ||
    merged.excludedFolders.length > 100 ||
    !merged.excludedFolders.every(
      (entry) => typeof entry === 'string' && entry.trim().length <= 1024
    ) ||
    typeof merged.notifyScanComplete !== 'boolean' ||
    !validDepths.includes(merged.defaultLeftoverScanDepth as LeftoverScanDepth) ||
    typeof merged.backupRegistryBeforeUninstall !== 'boolean' ||
    typeof merged.preferQuarantine !== 'boolean' ||
    ![0, 30, 90].includes(merged.quarantineRetentionDays as number) ||
    !validStartupBehaviors.includes(merged.windowStartupBehavior as WindowStartupBehavior)
  ) {
    throw new Error('Ayarlar içeriği geçersiz veya kapsam dışında.')
  }

  return {
    displaySizeUnit: merged.displaySizeUnit as DisplaySizeUnit,
    displaySizeBasis: merged.displaySizeBasis as DisplaySizeBasis,
    includeHiddenSystem: merged.includeHiddenSystem as boolean,
    scanDepthLimit: merged.scanDepthLimit as number,
    treemapMinBoxPercent: merged.treemapMinBoxPercent as number,
    excludedFolders: (merged.excludedFolders as string[])
      .map((entry) => entry.trim())
      .filter(Boolean),
    notifyScanComplete: merged.notifyScanComplete as boolean,
    defaultLeftoverScanDepth: merged.defaultLeftoverScanDepth as LeftoverScanDepth,
    backupRegistryBeforeUninstall: merged.backupRegistryBeforeUninstall as boolean,
    preferQuarantine: merged.preferQuarantine as boolean,
    quarantineRetentionDays: merged.quarantineRetentionDays as AppSettings['quarantineRetentionDays'],
    windowStartupBehavior: merged.windowStartupBehavior as WindowStartupBehavior
  }
}

export async function loadAppSettings(filePath: string): Promise<AppSettings> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return normalizeAppSettings(JSON.parse(raw) as unknown)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return DEFAULT_APP_SETTINGS
    }
    throw error
  }
}

export async function saveAppSettings(filePath: string, value: unknown): Promise<AppSettings> {
  const settings = normalizeAppSettings(value)
  const operation = pendingSave.then(async () => {
    const directory = path.dirname(filePath)
    await mkdir(directory, { recursive: true })
    const temporaryPath = `${filePath}.tmp`
    await writeFile(temporaryPath, JSON.stringify(settings, null, 2), 'utf8')
    await rename(temporaryPath, filePath)
    return settings
  })
  pendingSave = operation.then(
    () => undefined,
    () => undefined
  )
  return operation
}

let pendingSave: Promise<void> = Promise.resolve()
