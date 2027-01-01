import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type DisplaySizeBasis,
  type DisplaySizeUnit,
  type LargeFileThresholdMb,
  type ListSortOrder,
  type TreemapDepthPreference,
  type WindowStartupBehavior
} from '../shared/app-settings.ts'
import type { LeftoverScanDepth } from '../shared/uninstaller.ts'
import { mt } from './i18n.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeAppSettings(value: unknown): AppSettings {
  if (!isRecord(value)) throw new Error(mt('Ayarlar biçimi geçersiz.'))
  const merged = { ...DEFAULT_APP_SETTINGS, ...value }
  const validSizeUnits: DisplaySizeUnit[] = ['auto', 'gb', 'mb']
  const validSizeBases: DisplaySizeBasis[] = ['logical', 'allocated']
  const validLargeFileThresholds: LargeFileThresholdMb[] = [100, 250, 500, 1024, 2048]
  const validTreemapDepths: TreemapDepthPreference[] = ['auto', 1, 2, 3, 4, 5, 6]
  const validDepths: LeftoverScanDepth[] = ['safe', 'medium', 'advanced']
  const validStartupBehaviors: WindowStartupBehavior[] = ['normal', 'maximized', 'fullscreen']
  const validListSortOrders: ListSortOrder[] = [
    'size-desc',
    'size-asc',
    'name-asc',
    'name-desc'
  ]

  if (
    !validSizeUnits.includes(merged.displaySizeUnit as DisplaySizeUnit) ||
    !validSizeBases.includes(merged.displaySizeBasis as DisplaySizeBasis) ||
    typeof merged.includeHiddenSystem !== 'boolean' ||
    typeof merged.showAdvancedDetails !== 'boolean' ||
    !validListSortOrders.includes(merged.listSortOrder as ListSortOrder) ||
    !validLargeFileThresholds.includes(merged.largeFileThresholdMb as LargeFileThresholdMb) ||
    !Number.isInteger(merged.scanDepthLimit) ||
    (merged.scanDepthLimit as number) < 0 ||
    (merged.scanDepthLimit as number) > 256 ||
    typeof merged.treemapMinBoxPercent !== 'number' ||
    !Number.isFinite(merged.treemapMinBoxPercent) ||
    merged.treemapMinBoxPercent < 0.05 ||
    merged.treemapMinBoxPercent > 5 ||
    !validTreemapDepths.includes(merged.treemapDepth as TreemapDepthPreference) ||
    !Array.isArray(merged.excludedFolders) ||
    merged.excludedFolders.length > 100 ||
    !merged.excludedFolders.every(
      (entry) => typeof entry === 'string' && entry.trim().length <= 1024
    ) ||
    typeof merged.notifyScanComplete !== 'boolean' ||
    !validDepths.includes(merged.defaultLeftoverScanDepth as LeftoverScanDepth) ||
    typeof merged.backupRegistryBeforeUninstall !== 'boolean' ||
    typeof merged.preferQuarantine !== 'boolean' ||
    typeof merged.checkForUpdatesAutomatically !== 'boolean' ||
    ![0, 30, 90].includes(merged.quarantineRetentionDays as number) ||
    !validStartupBehaviors.includes(merged.windowStartupBehavior as WindowStartupBehavior)
  ) {
    throw new Error(mt('Ayarlar içeriği geçersiz veya kapsam dışında.'))
  }

  return {
    displaySizeUnit: merged.displaySizeUnit as DisplaySizeUnit,
    displaySizeBasis: merged.displaySizeBasis as DisplaySizeBasis,
    showAdvancedDetails: merged.showAdvancedDetails as boolean,
    listSortOrder: merged.listSortOrder as ListSortOrder,
    includeHiddenSystem: merged.includeHiddenSystem as boolean,
    largeFileThresholdMb: merged.largeFileThresholdMb as LargeFileThresholdMb,
    scanDepthLimit: merged.scanDepthLimit as number,
    treemapMinBoxPercent: merged.treemapMinBoxPercent as number,
    treemapDepth: merged.treemapDepth as TreemapDepthPreference,
    excludedFolders: (merged.excludedFolders as string[])
      .map((entry) => entry.trim())
      .filter(Boolean),
    notifyScanComplete: merged.notifyScanComplete as boolean,
    defaultLeftoverScanDepth: merged.defaultLeftoverScanDepth as LeftoverScanDepth,
    backupRegistryBeforeUninstall: merged.backupRegistryBeforeUninstall as boolean,
    preferQuarantine: merged.preferQuarantine as boolean,
    quarantineRetentionDays: merged.quarantineRetentionDays as AppSettings['quarantineRetentionDays'],
    windowStartupBehavior: merged.windowStartupBehavior as WindowStartupBehavior,
    checkForUpdatesAutomatically: merged.checkForUpdatesAutomatically as boolean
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
