import type { InstalledApplication } from './uninstaller'
import type { LargeFileThresholdMb } from './app-settings'
import type {
  DiskStorageItemReference,
  NativeContextMenuLabels,
  RemoveCategoryItemAction
} from './native-context-menu'
import type { DiskStorageFolderState } from './disk-storage-folder-state'

export type StorageCategory =
  | 'game'
  | 'application'
  | 'microsoft'
  | 'mod-tool'
  | 'document'
  | 'media'
  | 'other'

export type BreakdownCategory = 'game' | 'application' | 'document' | 'media' | 'other'

export interface DiskStorageNode {
  name: string
  path: string
  type: 'directory' | 'file'
  sizeBytes: number
  modifiedAt?: number
  allocatedSizeBytes: number
  sparse: boolean
  compressed: boolean | null
  hardlink: boolean
  fileCount: number
  folderCount: number
  category: StorageCategory
  children: DiskStorageNode[]
}

export interface StorageCategoryTotals {
  game: number
  application: number
  microsoft: number
  modTool: number
  document: number
  media: number
  other: number
}

export interface DiskStorageResult {
  rootPath: string
  totalBytes: number
  allocatedTotalBytes: number
  fileCount: number
  folderCount: number
  skippedCount: number
  skippedItems: DiskStorageSkippedItem[]
  truncated: boolean
  inventoryClassificationVersion?: 2
  largeFileThresholdMb?: LargeFileThresholdMb
  largeFiles?: LargeFileItem[]
  categoryBytes: StorageCategoryTotals
  applicationSizes?: Record<string, number>
  applicationAllocatedSizes?: Record<string, number>
  unknownFolders?: StorageFolderSummary[]
  driveTotalBytes: number | null
  driveFreeBytes: number | null
  children: DiskStorageNode[]
}

export interface DiskStorageSkippedItem {
  path: string
  code: string | null
  message: string
}

export interface DiskStorageFileSummary {
  count: number
  largeFileBytes: number
  topFiles: Array<Pick<DiskStorageNode, 'name' | 'path' | 'sizeBytes' | 'category'>>
}

export interface LargeFileItem {
  name: string
  path: string
  folderPath: string
  sizeBytes: number
  allocatedSizeBytes?: number
  modifiedAt: number
}

export interface StorageFolderSummary {
  name: string
  path: string
  sizeBytes: number
  allocatedSizeBytes?: number
  confidence: 'high' | 'medium'
  reason: string
}

export type StorageCategoryFileSummaries = Record<StorageCategory, DiskStorageFileSummary>

export type DiskStorageScanSummary = Omit<DiskStorageResult, 'children'> & {
  scanId: string
  nodeCount: number
  fileSummaries: StorageCategoryFileSummaries
  modFolders: StorageFolderSummary[]
  largeFiles: LargeFileItem[]
  scannedAt: number
  folderState: DiskStorageFolderState
}

export type DiskStorageNodeRecord = Omit<DiskStorageNode, 'children'> & {
  parentPath: string | null
}

export interface DiskStorageLocation {
  path: string
  label: string
  totalBytes: number | null
  freeBytes: number | null
}

export interface DiskStorageProgress {
  stage: 'scanning' | 'classifying' | 'preparing' | 'done'
  scannedEntries: number
  scannedFiles: number
  scannedBytes: number
  currentPath: string
  estimatedTotalBytes: number | null
  startedAt: number
}

const DOCUMENT_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.odt', '.rtf', '.txt', '.md', '.csv', '.xls', '.xlsx',
  '.ppt', '.pptx', '.json', '.xml', '.yaml', '.yml', '.log'
])
const LARGE_FILE_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm',
  '.rar', '.zip', '.7z', '.tar', '.gz',
  '.iso', '.img', '.vhd', '.vhdx',
  '.exe', '.msi',
  '.bak', '.dmp', '.vmdk'
])
const GAME_ASSET_EXTENSIONS = new Set([
  '.ucas', '.utoc', '.pak', '.wad', '.vpk', '.bsa', '.forge', '.dat'
])
const LARGE_FILE_EXCLUDED_SEGMENTS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'node_modules',
  '.discans-quarantine'
])
const UNKNOWN_FOLDER_THRESHOLD_BYTES = 1024 ** 3
const CONTAINER_DIRECTORY_NAMES = new Set([
  'appdata', 'local', 'roaming', 'program files', 'program files (x86)', 'programdata',
  'users', 'windows', 'system volume information', '$recycle.bin'
])

export interface StorageFileClassification {
  category: StorageCategory
  applicationId: string | null
}

export interface StorageInventoryClassification {
  categoriesByPath: Map<string, StorageCategory>
  categoryBytes: StorageCategoryTotals
  applicationSizes: Record<string, number>
  applicationAllocatedSizes: Record<string, number>
  unknownFolders: StorageFolderSummary[]
}

function normalizeLargeFilePath(filePath: string): string {
  return filePath.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

function isWithinPath(root: string, candidate: string): boolean {
  const normalizedRoot = normalizeLargeFilePath(root)
  const normalizedCandidate = normalizeLargeFilePath(candidate)
  return Boolean(normalizedRoot) &&
    (normalizedCandidate === normalizedRoot ||
      normalizedCandidate.startsWith(`${normalizedRoot}\\`))
}

function hasDownloadedInstallerLocation(filePath: string): boolean {
  const segments = normalizeLargeFilePath(filePath).split('\\')
  return segments.some((segment) => {
    const folded = segment.normalize('NFD').replace(/\p{Diacritic}/gu, '')
    return ['download', 'downloads', 'indirilenler'].includes(folded)
  })
}

function isLargeFileExtensionAllowed(name: string, filePath: string): boolean {
  const extensionIndex = name.lastIndexOf('.')
  const extension = extensionIndex < 0 ? '' : name.slice(extensionIndex).toLocaleLowerCase('en-US')
  if (GAME_ASSET_EXTENSIONS.has(extension) || !LARGE_FILE_EXTENSIONS.has(extension)) return false
  if (extension === '.exe' || extension === '.msi') {
    return /(?:setup|install)/i.test(name) || hasDownloadedInstallerLocation(filePath)
  }
  return true
}

export function filterLargeFiles(
  files: readonly Pick<
    DiskStorageNode,
    'name' | 'path' | 'type' | 'sizeBytes' | 'allocatedSizeBytes' | 'modifiedAt'
  >[],
  thresholdBytes: number,
  applications: readonly InstalledApplication[],
  excludedRoots: readonly string[] = []
): LargeFileItem[] {
  const applicationIndex = createApplicationPathIndex(applications)
  const candidates: LargeFileItem[] = []
  for (const file of files) {
    if (
      file.type !== 'file' ||
      file.sizeBytes < thresholdBytes ||
      !isLargeFileExtensionAllowed(file.name, file.path) ||
      classifyStorageFileWithIndex(file.path, applicationIndex).applicationId !== null
    ) {
      continue
    }

    const normalizedPath = normalizeLargeFilePath(file.path)
    const segments = normalizedPath.split('\\')
    if (
      segments.some((segment) => LARGE_FILE_EXCLUDED_SEGMENTS.has(segment)) ||
      segments.some(
        (segment, index) => segment === 'discans' && segments[index + 1] === 'quarantine'
      ) ||
      excludedRoots.some((root) => isWithinPath(root, file.path))
    ) {
      continue
    }

    const separatorIndex = Math.max(file.path.lastIndexOf('\\'), file.path.lastIndexOf('/'))
    candidates.push({
      name: file.name,
      path: file.path,
      folderPath: separatorIndex < 0 ? '' : file.path.slice(0, separatorIndex),
      sizeBytes: file.sizeBytes,
      allocatedSizeBytes: file.allocatedSizeBytes,
      modifiedAt: file.modifiedAt ?? 0
    })
  }
  return candidates
    .sort((left, right) => right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name))
    .slice(0, 100)
}

function comparablePath(value: string): string {
  return value.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

function applicationCategory(category: InstalledApplication['category']): StorageCategory {
  switch (category) {
    case 'game':
      return 'game'
    case 'mod':
      return 'mod-tool'
    case 'microsoft':
      return 'microsoft'
    case 'desktop-application':
      return 'application'
  }
}

interface ApplicationPathIndex {
  installRoots: Array<{ application: InstalledApplication; installPath: string }>
  appDataNames: Map<string, InstalledApplication>
}

function createApplicationPathIndex(
  applications: readonly InstalledApplication[]
): ApplicationPathIndex {
  const installedApplications = applications.filter(
    (application) => application.installationState === 'installed'
  )
  return {
    installRoots: installedApplications
      .filter((application) => application.installLocation)
      .map((application) => ({
        application,
        installPath: comparablePath(application.installLocation)
      }))
      .sort((left, right) => right.installPath.length - left.installPath.length),
    appDataNames: new Map(
      installedApplications.map((application) => [
        application.name.replace(/[^\p{L}\p{N}]/gu, '').toLocaleLowerCase('en-US'),
        application
      ])
    )
  }
}

function matchApplicationDataPath(
  filePath: string,
  appDataNames: ReadonlyMap<string, InstalledApplication>
): InstalledApplication | undefined {
  const segments = comparablePath(filePath).split('\\')
  const appDataIndex = segments.findIndex((segment) => segment === 'appdata')
  if (
    appDataIndex < 0 ||
    !['local', 'roaming'].includes(segments[appDataIndex + 1] ?? '')
  ) {
    return undefined
  }
  for (const segment of segments.slice(appDataIndex + 2)) {
    const application = appDataNames.get(segment.replace(/[^\p{L}\p{N}]/gu, ''))
    if (application) return application
  }
  return undefined
}

function classifyStorageFileWithIndex(
  filePath: string,
  index: ApplicationPathIndex,
  largeFilePaths: ReadonlySet<string> = new Set()
): StorageFileClassification {
  const normalizedPath = comparablePath(filePath)
  const matchingInstallation = index.installRoots.find(
    ({ installPath }) =>
      normalizedPath === installPath || normalizedPath.startsWith(`${installPath}\\`)
  )?.application
  const application =
    matchingInstallation ?? matchApplicationDataPath(filePath, index.appDataNames)
  if (application) {
    return { category: applicationCategory(application.category), applicationId: application.id }
  }

  if (largeFilePaths.has(normalizeLargeFilePath(filePath))) {
    return { category: 'media', applicationId: null }
  }
  const fileName = normalizedPath.split('\\').at(-1) ?? ''
  const extensionIndex = fileName.lastIndexOf('.')
  const extension = extensionIndex < 0 ? '' : fileName.slice(extensionIndex)
  if (DOCUMENT_EXTENSIONS.has(extension)) return { category: 'document', applicationId: null }
  return { category: 'other', applicationId: null }
}

export function classifyStorageFile(
  filePath: string,
  _sizeBytes: number,
  applications: readonly InstalledApplication[]
): StorageFileClassification {
  return classifyStorageFileWithIndex(filePath, createApplicationPathIndex(applications))
}

export function classifyStorageInventory(
  nodes: readonly DiskStorageNode[],
  applications: readonly InstalledApplication[],
  largeFilePaths: ReadonlySet<string> = new Set()
): StorageInventoryClassification {
  const categoriesByPath = new Map<string, StorageCategory>()
  const categoryBytes: StorageCategoryTotals = {
    game: 0,
    application: 0,
    microsoft: 0,
    modTool: 0,
    document: 0,
    media: 0,
    other: 0
  }
  const applicationSizes: Record<string, number> = {}
  const applicationAllocatedSizes: Record<string, number> = {}
  const applicationIndex = createApplicationPathIndex(applications)
  const normalizedLargeFilePaths = new Set(
    [...largeFilePaths].map((filePath) => normalizeLargeFilePath(filePath))
  )
  const directoryTotals = new Map<DiskStorageNode, StorageCategoryTotals>()
  const directoryHasApplication = new Map<DiskStorageNode, boolean>()
  const ordered: DiskStorageNode[] = []
  const pending = [...nodes]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) continue
    ordered.push(node)
    pending.push(...node.children)
  }
  for (const node of ordered.reverse()) {
    if (node.type === 'file') {
      const classification = classifyStorageFileWithIndex(
        node.path,
        applicationIndex,
        normalizedLargeFilePaths
      )
      categoriesByPath.set(node.path, classification.category)
      directoryHasApplication.set(node, classification.applicationId !== null)
      const key = classification.category === 'mod-tool' ? 'modTool' : classification.category
      categoryBytes[key] += node.sizeBytes
      if (classification.applicationId) {
        applicationSizes[classification.applicationId] =
          (applicationSizes[classification.applicationId] ?? 0) + node.sizeBytes
        applicationAllocatedSizes[classification.applicationId] =
          (applicationAllocatedSizes[classification.applicationId] ?? 0) + node.allocatedSizeBytes
      }
      continue
    }

    const totals: StorageCategoryTotals = {
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      document: 0,
      media: 0,
      other: 0
    }
    for (const child of node.children) {
      if (child.type === 'file') {
        const category = categoriesByPath.get(child.path) ?? 'other'
        totals[category === 'mod-tool' ? 'modTool' : category] += child.sizeBytes
      } else {
        const childTotals = directoryTotals.get(child)
        if (childTotals) {
          for (const key of Object.keys(totals) as Array<keyof StorageCategoryTotals>) {
            totals[key] += childTotals[key]
          }
        }
      }
    }
    directoryTotals.set(node, totals)
    directoryHasApplication.set(
      node,
      node.children.some((child) => directoryHasApplication.get(child) === true)
    )
    let dominantCategory: keyof StorageCategoryTotals = 'other'
    for (const [category, size] of Object.entries(totals) as Array<
      [keyof StorageCategoryTotals, number]
    >) {
      if (size > totals[dominantCategory]) dominantCategory = category
    }
    categoriesByPath.set(node.path, dominantCategory === 'modTool' ? 'mod-tool' : dominantCategory)
  }

  const unknownFolders: StorageFolderSummary[] = []
  const unknownPending = [...nodes]
  while (unknownPending.length > 0) {
    const node = unknownPending.pop()
    if (!node || node.type !== 'directory') continue
    const owned =
      classifyStorageFileWithIndex(node.path, applicationIndex).applicationId !== null
    const segments = comparablePath(node.path).split('\\')
    const isUserProfile = segments.at(-2) === 'users'
    if (
      !owned &&
      !directoryHasApplication.get(node) &&
      !isUserProfile &&
      node.sizeBytes > UNKNOWN_FOLDER_THRESHOLD_BYTES &&
      !CONTAINER_DIRECTORY_NAMES.has(node.name.toLocaleLowerCase('en-US'))
    ) {
      unknownFolders.push({
        name: node.name,
        path: node.path,
        sizeBytes: node.sizeBytes,
        allocatedSizeBytes: node.allocatedSizeBytes,
        confidence: 'medium',
        reason: 'Did not match any installed application; unrecognized folder over 1 GB.'
      })
      continue
    }
    unknownPending.push(...node.children)
  }

  return {
    categoriesByPath,
    categoryBytes,
    applicationSizes,
    applicationAllocatedSizes,
    unknownFolders: unknownFolders.sort((left, right) => right.sizeBytes - left.sizeBytes)
  }
}

export function summarizeDiskStorageFiles(
  nodes: readonly DiskStorageNode[]
): StorageCategoryFileSummaries {
  const createSummary = (): DiskStorageFileSummary => ({
    count: 0,
    largeFileBytes: 0,
    topFiles: []
  })
  const summaries: StorageCategoryFileSummaries = {
    game: createSummary(),
    application: createSummary(),
    microsoft: createSummary(),
    'mod-tool': createSummary(),
    document: createSummary(),
    media: createSummary(),
    other: createSummary()
  }
  const recordLargestFile = (
    topFiles: DiskStorageFileSummary['topFiles'],
    node: DiskStorageNode
  ) => {
    const index = topFiles.findIndex(
      (file) =>
        node.sizeBytes > file.sizeBytes ||
        (node.sizeBytes === file.sizeBytes && node.name.localeCompare(file.name) < 0)
    )
    if (index === -1) {
      if (topFiles.length < 4) {
        topFiles.push({
          name: node.name,
          path: node.path,
          sizeBytes: node.sizeBytes,
          category: node.category
        })
      }
      return
    }
    topFiles.splice(index, 0, {
      name: node.name,
      path: node.path,
      sizeBytes: node.sizeBytes,
      category: node.category
    })
    if (topFiles.length > 4) topFiles.pop()
  }

  const pending = [...nodes]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) continue
    if (node.type === 'file') {
      summaries[node.category].count += 1
      recordLargestFile(summaries[node.category].topFiles, node)
      if (node.category === 'media') {
        summaries.media.largeFileBytes += node.sizeBytes
      }
    } else {
      pending.push(...node.children)
    }
  }
  return summaries
}

export function removeDiskStoragePathsLocally(
  result: DiskStorageResult,
  targetPaths: readonly string[],
  applications: readonly InstalledApplication[]
): {
  result: DiskStorageResult
  removedNodes: DiskStorageNode[]
  missedPaths: string[]
} {
  const uniqueTargets: Array<{ original: string; normalized: string }> = []
  const seen = new Set<string>()
  for (const targetPath of targetPaths) {
    const normalized = comparablePath(targetPath)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    uniqueTargets.push({ original: targetPath, normalized })
  }
  uniqueTargets.sort((left, right) => left.normalized.length - right.normalized.length)

  const minimalTargets: Array<{ original: string; normalized: string }> = []
  for (const target of uniqueTargets) {
    if (minimalTargets.some((parent) => isSameOrDescendantPath(parent.normalized, target.normalized))) {
      continue
    }
    minimalTargets.push(target)
  }

  let currentResult = result
  const removedNodes: DiskStorageNode[] = []
  const missedPaths: string[] = []
  for (const target of minimalTargets) {
    const update = removeDiskStoragePathLocally(currentResult, target.original, applications)
    if (update) {
      currentResult = update.result
      removedNodes.push(update.removedNode)
    } else {
      missedPaths.push(target.original)
    }
  }
  return { result: currentResult, removedNodes, missedPaths }
}

export function removeDiskStoragePathLocally(
  result: DiskStorageResult,
  targetPath: string,
  applications: readonly InstalledApplication[]
): { result: DiskStorageResult; removedNode: DiskStorageNode } | null {
  const normalizedTarget = comparablePath(targetPath)

  function removeFromNodes(nodes: DiskStorageNode[]): {
    nodes: DiskStorageNode[]
    removedNode: DiskStorageNode | null
  } {
    const remaining: DiskStorageNode[] = []
    let changed = false
    let removedNode: DiskStorageNode | null = null
    for (const node of nodes) {
      if (comparablePath(node.path) === normalizedTarget) {
        removedNode = node
        changed = true
        continue
      }

      const childResult =
        node.type === 'directory'
          ? removeFromNodes(node.children)
          : { nodes: node.children, removedNode: null }
      if (childResult.removedNode) {
        changed = true
        removedNode = childResult.removedNode
        remaining.push({
          ...node,
          children: childResult.nodes,
          sizeBytes: Math.max(0, node.sizeBytes - removedNode.sizeBytes),
          allocatedSizeBytes: Math.max(0, node.allocatedSizeBytes - removedNode.allocatedSizeBytes),
          fileCount: Math.max(0, node.fileCount - removedNode.fileCount),
          folderCount: Math.max(
            0,
            node.folderCount -
              removedNode.folderCount -
              (removedNode.type === 'directory' ? 1 : 0)
          )
        })
      } else {
        remaining.push(node)
      }
    }
    return {
      nodes: changed ? remaining : nodes,
      removedNode
    }
  }

  const removal = removeFromNodes(result.children)
  const { nodes: children, removedNode } = removal
  if (!removedNode) return null

  const largeFiles = result.largeFiles?.filter(
    (file) =>
      !isSameOrDescendantPath(normalizedTarget, comparablePath(file.path))
  )
  const classification = classifyStorageInventory(
    children,
    applications,
    new Set(largeFiles?.map((file) => file.path) ?? [])
  )
  function updateDirectoryCategories(nodes: DiskStorageNode[]): DiskStorageNode[] {
    return nodes.map((node) => ({
      ...node,
      category: classification.categoriesByPath.get(node.path) ?? node.category,
      children: node.type === 'directory' ? updateDirectoryCategories(node.children) : node.children
    }))
  }

  return {
    removedNode,
    result: {
      ...result,
      children: updateDirectoryCategories(children),
      totalBytes: Math.max(0, result.totalBytes - removedNode.sizeBytes),
      allocatedTotalBytes: Math.max(
        0,
        result.allocatedTotalBytes - removedNode.allocatedSizeBytes
      ),
      fileCount: Math.max(0, result.fileCount - removedNode.fileCount),
      folderCount: Math.max(
        0,
        result.folderCount - removedNode.folderCount - (removedNode.type === 'directory' ? 1 : 0)
      ),
      categoryBytes: classification.categoryBytes,
      applicationSizes: classification.applicationSizes,
      applicationAllocatedSizes: classification.applicationAllocatedSizes,
      unknownFolders: classification.unknownFolders,
      largeFiles
    }
  }
}

function isSameOrDescendantPath(parentPath: string, candidatePath: string): boolean {
  return candidatePath === parentPath || candidatePath.startsWith(`${parentPath}\\`)
}

export interface DiskStorageScanOptions {
  includeHiddenSystem: boolean
  maxDepth: number
  excludedFolders: string[]
}

export interface DuplicateFileGroup {
  id: string
  sizeBytes: number
  files: string[]
}

export interface DuplicateScanResult {
  scanId: string
  groups: DuplicateFileGroup[]
  totalWastedBytes: number
  scannedFiles: number
  skippedCount: number
}

export interface DiskStorageAnalyzerApi {
  listLocations(): Promise<DiskStorageLocation[]>
  chooseFolder(): Promise<string | null>
  openInExplorer(target: DiskStorageItemReference): Promise<void>
  quarantineLargeFile(target: Extract<DiskStorageItemReference, { kind: 'scan-item' }>): Promise<{
    status: 'cancelled' | 'quarantined'
    recordId?: string
  }>
  removeCategoryItem(
    target: DiskStorageItemReference,
    action?: RemoveCategoryItemAction,
    labels?: NativeContextMenuLabels
  ): Promise<{
    status: 'cancelled' | 'quarantined' | 'deleted'
    recordId?: string
  }>
  scan(path: string, options?: DiskStorageScanOptions): Promise<DiskStorageScanSummary>
  probeFolderState(folderPath: string): Promise<DiskStorageFolderState>
  getDriveSpace?: (folderPath: string) => Promise<{
    driveTotalBytes: number | null
    driveFreeBytes: number | null
  }>
  findDuplicates(scanId: string): Promise<DuplicateScanResult>
  getResultChunk(scanId: string, offset: number, limit: number): Promise<DiskStorageNodeRecord[]>
  releaseResult(scanId: string): Promise<void>
  pauseScan(): Promise<void>
  resumeScan(): Promise<void>
  cancelScan(): Promise<void>
  onProgress(callback: (progress: DiskStorageProgress) => void): () => void
}
