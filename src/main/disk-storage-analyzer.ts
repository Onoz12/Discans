import { lstat, opendir, realpath, stat, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  DiskStorageLocation,
  DiskStorageNode,
  DiskStorageProgress,
  DiskStorageResult,
  DiskStorageSkippedItem,
  QuickScanPreset,
  QuickScanPresetId,
  StorageCategory,
  StorageCategoryTotals
} from '../shared/disk-storage-analyzer'
import { mt } from './i18n.ts'
const DOCUMENT_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.odt', '.rtf', '.txt', '.md', '.csv', '.xls', '.xlsx',
  '.ppt', '.pptx', '.json', '.xml', '.yaml', '.yml', '.log'
])
const MEDIA_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg', '.tif', '.tiff', '.heic',
  '.mp4', '.mkv', '.mov', '.avi', '.wmv', '.webm', '.mp3', '.wav', '.flac', '.aac', '.ogg'
])

interface DirectoryToScan {
  path: string
  node: DiskStorageNode
  depth: number
}

const PROGRESS_INTERVAL_MS = 250

function compareNodesBySize(left: DiskStorageNode, right: DiskStorageNode): number {
  return right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name)
}

async function sortNodesBySize(
  nodes: DiskStorageNode[],
  onYield: () => void
): Promise<void> {
  if (nodes.length <= 8192) {
    nodes.sort(compareNodesBySize)
    return
  }

  let source = nodes.slice()
  let target = new Array<DiskStorageNode>(nodes.length)
  let comparisonsSinceYield = 0
  for (let width = 1; width < nodes.length; width *= 2) {
    for (let start = 0; start < nodes.length; start += width * 2) {
      const middle = Math.min(start + width, nodes.length)
      const end = Math.min(start + width * 2, nodes.length)
      let left = start
      let right = middle
      let output = start
      while (left < middle && right < end) {
        target[output++] =
          compareNodesBySize(source[left], source[right]) <= 0 ? source[left++] : source[right++]
        comparisonsSinceYield += 1
        if (comparisonsSinceYield >= 65_536) {
          comparisonsSinceYield = 0
          onYield()
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }
      while (left < middle) target[output++] = source[left++]
      while (right < end) target[output++] = source[right++]
    }
    ;[source, target] = [target, source]
  }
  for (let index = 0; index < nodes.length; index += 1) nodes[index] = source[index]
}

export function classifyStoragePath(filePath: string): StorageCategory {
  const extension = path.extname(filePath).toLocaleLowerCase('en-US')
  if (DOCUMENT_EXTENSIONS.has(extension)) return 'document'
  if (MEDIA_EXTENSIONS.has(extension)) return 'media'
  return 'other'
}

function emptyCategoryTotals(): DiskStorageResult['categoryBytes'] {
  return {
    game: 0,
    application: 0,
    microsoft: 0,
    modTool: 0,
    developer: 0,
    document: 0,
    media: 0,
    other: 0
  }
}

function categoryKey(category: StorageCategory): keyof DiskStorageResult['categoryBytes'] {
  return category === 'mod-tool' ? 'modTool' : category
}

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  return undefined
}

export function isSkippableTraversalError(error: unknown): boolean {
  const code = getErrorCode(error)
  return (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'ENOENT' ||
    code === 'ENOTDIR' ||
    code === 'EBUSY' ||
    code === 'EINVAL'
  )
}

function getScanErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : mt('Bilinmeyen dosya sistemi hatası.')
}

function getUserFacingSkipMessage(code: string | null): string {
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return mt('Erişim izni reddedildi.')
    case 'EBUSY':
      return mt('Dosya veya klasör başka bir işlem tarafından kullanılıyor.')
    case 'ENOENT':
      return mt('Öğe tarama sırasında kaldırıldı veya bulunamadı.')
    case 'ENOTDIR':
      return mt('Öğe beklenen klasör değil; tarama sırasında değişmiş olabilir.')
    case 'EINVAL':
      return mt('Dosya sistemi bu öğeyi bu işlem için kabul etmedi.')
    default:
      return mt('Öğe geçici veya güvenlik nedeniyle atlandı.')
  }
}

export function isExcludedSystemDirectory(parentPath: string, directoryName: string): boolean {
  const name = directoryName.toLocaleLowerCase('en-US')
  const parent = path.win32.resolve(parentPath)
  const driveRoot = path.win32.parse(parent).root
  const isDriveRoot = parent.toLocaleLowerCase('en-US') === driveRoot.toLocaleLowerCase('en-US')

  if (
    isDriveRoot &&
    (name === 'system volume information' ||
      name === '$recycle.bin' ||
      name === 'config.msi' ||
      name === '.discans-quarantine')
  ) {
    return true
  }

  return (
    name === 'winsxs' &&
    path.win32.basename(parent).toLocaleLowerCase('en-US') === 'windows' &&
    path.win32.dirname(parent).toLocaleLowerCase('en-US') === driveRoot.toLocaleLowerCase('en-US')
  )
}

export async function readDriveSpace(
  targetPath: string
): Promise<{ driveTotalBytes: number | null; driveFreeBytes: number | null }> {
  const fileSystem = await statfs(targetPath)
  const total = Number(fileSystem.blocks) * Number(fileSystem.bsize)
  const free = Number(fileSystem.bavail) * Number(fileSystem.bsize)
  return {
    driveTotalBytes: Number.isFinite(total) ? total : null,
    driveFreeBytes: Number.isFinite(free) ? free : null
  }
}

export async function listQuickScanPresets(): Promise<QuickScanPreset[]> {
  const home = os.homedir()
  const candidates: Array<{ id: QuickScanPresetId; candidatePath: string | undefined }> = [
    { id: 'user-profile', candidatePath: home },
    { id: 'appdata-local', candidatePath: process.env.LOCALAPPDATA },
    { id: 'appdata-roaming', candidatePath: process.env.APPDATA },
    { id: 'downloads', candidatePath: home ? path.join(home, 'Downloads') : undefined }
  ]
  const presets: QuickScanPreset[] = []
  const seen = new Set<string>()
  for (const { id, candidatePath } of candidates) {
    if (!candidatePath || !path.isAbsolute(candidatePath)) continue
    const resolved = path.resolve(candidatePath)
    const key = resolved.toLocaleLowerCase('en-US')
    if (seen.has(key)) continue
    try {
      const info = await stat(resolved)
      if (!info.isDirectory()) continue
      seen.add(key)
      presets.push({ id, path: resolved })
    } catch {
      continue
    }
  }
  return presets
}

export async function listDiskStorageLocations(): Promise<DiskStorageLocation[]> {
  if (process.platform !== 'win32') {
    const root = path.parse(process.cwd()).root || '/'
    try {
      const fileSystem = await statfs(root)
      const totalBytes = Number(fileSystem.blocks) * Number(fileSystem.bsize)
      const freeBytes = Number(fileSystem.bavail) * Number(fileSystem.bsize)
      return [{ path: root, label: root, totalBytes, freeBytes }]
    } catch (error) {
      throw new Error(
        mt('Disk bilgisi alınamadı: {error}', {
          error: error instanceof Error ? error.message : mt('Bilinmeyen hata.')
        })
      )
    }
  }

  const locations: DiskStorageLocation[] = []
  for (let code = 65; code <= 90; code += 1) {
    const drive = `${String.fromCharCode(code)}:\\`
    try {
      const info = await stat(drive)
      if (!info.isDirectory()) continue
      const fileSystem = await statfs(drive)
      const totalBytes = Number(fileSystem.blocks) * Number(fileSystem.bsize)
      const freeBytes = Number(fileSystem.bavail) * Number(fileSystem.bsize)
      locations.push({
        path: drive,
        label: `${drive[0]}:`,
        totalBytes: Number.isFinite(totalBytes) ? totalBytes : null,
        freeBytes: Number.isFinite(freeBytes) ? freeBytes : null
      })
    } catch (error) {
      const code = getErrorCode(error)
      if (
        code === 'ENOENT' ||
        code === 'ENODEV' ||
        code === 'EACCES' ||
        code === 'EPERM' ||
        code === 'EINVAL'
      ) {
        continue
      }
      throw new Error(
        mt('{drive} sürücüsü bilgisi alınamadı: {error}', {
          drive,
          error: error instanceof Error ? error.message : mt('Bilinmeyen hata.')
        })
      )
    }
  }
  return locations
}

export async function scanDiskStorage(
  requestedPath: string,
  reportProgress?: (progress: DiskStorageProgress) => void,
  controls?: {
    isCancelled?: () => boolean
    waitWhilePaused?: () => Promise<void>
    includeHiddenSystem?: boolean
    maxDepth?: number
    excludedFolders?: string[]
  }
): Promise<DiskStorageResult> {
  if (typeof requestedPath !== 'string' || requestedPath.trim() === '') {
    throw new Error(mt('Tarama için geçerli bir klasör seçin.'))
  }

  const rootPath = await realpath(path.resolve(requestedPath))
  const rootInfo = await lstat(rootPath)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error(mt('Seçilen yol erişilebilir bir klasör değil.'))
  }

  const root: DiskStorageNode = {
    name: path.basename(rootPath) || rootPath,
    path: rootPath,
    type: 'directory',
    sizeBytes: 0,
    allocatedSizeBytes: 0,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 0,
    folderCount: 0,
    category: 'other',
    children: []
  }
  const pending: DirectoryToScan[] = [{ path: rootPath, node: root, depth: 0 }]
  const excludedPaths = (controls?.excludedFolders ?? [])
    .map((entry) => entry.trim())
    .filter(Boolean)
  let truncated = false
  const visitedPaths = new Set([normalizeVisitedPath(rootPath)])
  const seenHardlinks = new Set<string>()
  const nodesInTraversalOrder = [root]
  const categoryTotalsByNode = new Map<DiskStorageNode, DiskStorageResult['categoryBytes']>()
  let scannedEntries = 0
  let scannedFiles = 0
  let scannedBytes = 0
  let lastProgressAt = 0
  let skippedCount = 0
  const skippedItems: DiskStorageSkippedItem[] = []
  let estimatedTotalBytes: number | null = null
  const volumeRoot = path.parse(rootPath).root || rootPath
  try {
    const fileSystem = await statfs(volumeRoot)
    const usedBytes =
      (Number(fileSystem.blocks) - Number(fileSystem.bavail)) * Number(fileSystem.bsize)
    estimatedTotalBytes = Number.isFinite(usedBytes) && usedBytes > 0 ? usedBytes : null
  } catch {
    estimatedTotalBytes = null
  }

  const notifyProgress = (currentPath: string, force = false) => {
    const now = Date.now()
    if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return
    lastProgressAt = now
    reportProgress?.({
      stage: 'scanning',
      scannedEntries,
      scannedFiles,
      scannedBytes,
      currentPath,
      estimatedTotalBytes,
      startedAt
    })
  }

  const startedAt = Date.now()
  notifyProgress(rootPath, true)
  const checkControls = async () => {
    if (controls?.isCancelled?.()) {
      throw new Error(mt('Disk taraması kullanıcı tarafından durduruldu.'))
    }
    await controls?.waitWhilePaused?.()
  }
  const recordSkippedItem = (itemPath: string, error?: unknown) => {
    skippedCount += 1
    if (skippedItems.length < 200) {
      const code = error ? getErrorCode(error) ?? null : null
      skippedItems.push({
        path: itemPath,
        code,
        message: code ? getUserFacingSkipMessage(code) : mt('Öğe tarama sırasında atlandı.')
      })
    }
  }

  while (pending.length > 0) {
    await checkControls()
    const current = pending.pop()
    if (!current) continue

    let directory
    try {
      directory = await opendir(current.path)
    } catch (error) {
      if (isSkippableTraversalError(error)) {
        recordSkippedItem(current.path, error)
        continue
      }
      throw new Error(
        mt('Klasör okunamadı ({path}): {error}', {
          path: current.path,
          error: getScanErrorMessage(error)
        })
      )
    }

    try {
      for await (const entry of directory) {
        await checkControls()
        scannedEntries += 1
        notifyProgress(path.join(current.path, entry.name))

        const entryPath = path.join(current.path, entry.name)
        if (entry.isSymbolicLink()) {
          recordSkippedItem(path.join(current.path, entry.name))
          continue
        }

        if (
          !controls?.includeHiddenSystem &&
          (entry.name.startsWith('.') ||
            (entry.isDirectory() && isExcludedSystemDirectory(current.path, entry.name)))
        ) {
          recordSkippedItem(entryPath)
          continue
        }

        const normalizedEntryPath = normalizeVisitedPath(entryPath)
        const excluded = excludedPaths.some((excludedFolder) => {
          const normalized = normalizeVisitedPath(path.resolve(excludedFolder))
          return (
            normalizedEntryPath === normalized ||
            normalizedEntryPath.startsWith(`${normalized}${path.sep}`) ||
            (!path.isAbsolute(excludedFolder) &&
              entry.name.toLocaleLowerCase('en-US') === excludedFolder.toLocaleLowerCase('en-US'))
          )
        })
        if (excluded) {
          recordSkippedItem(entryPath)
          continue
        }

        try {
          const info = await lstat(entryPath)
          if (info.isSymbolicLink()) {
            recordSkippedItem(entryPath)
            continue
          }

          if (info.isDirectory()) {
            const canonicalPath = await realpath(entryPath)
          const visitedPath = normalizeVisitedPath(canonicalPath)
          if (visitedPaths.has(visitedPath)) {
            recordSkippedItem(entryPath)
            continue
          }
          visitedPaths.add(visitedPath)

          const directoryNode: DiskStorageNode = {
            name: entry.name,
            path: entryPath,
            type: 'directory',
            sizeBytes: 0,
            allocatedSizeBytes: 0,
            sparse: false,
            compressed: null,
            hardlink: false,
            fileCount: 0,
            folderCount: 0,
            category: 'other',
            children: []
          }
          current.node.children.push(directoryNode)
          nodesInTraversalOrder.push(directoryNode)
          if (controls?.maxDepth && current.depth >= controls.maxDepth) {
            truncated = true
            recordSkippedItem(entryPath)
          } else {
            pending.push({ path: canonicalPath, node: directoryNode, depth: current.depth + 1 })
          }
        } else if (info.isFile()) {
          scannedFiles += 1
          scannedBytes += info.size
          const statWithBlocks = info as typeof info & {
            blocks?: number
            blksize?: number
            ino?: number | bigint
            dev?: number | bigint
          }
          const reportedAllocated =
            typeof statWithBlocks.blocks === 'number' &&
            typeof statWithBlocks.blksize === 'number' &&
            statWithBlocks.blocks > 0
              ? statWithBlocks.blocks * statWithBlocks.blksize
              : info.size
          const hardlink = typeof info.nlink === 'number' && info.nlink > 1
          let allocatedSizeBytes = Math.min(info.size, Math.max(0, reportedAllocated))
          if (hardlink) {
            const identity =
              statWithBlocks.ino !== undefined && statWithBlocks.dev !== undefined
                ? `${String(statWithBlocks.dev)}:${String(statWithBlocks.ino)}`
                : `${entryPath.toLocaleLowerCase('en-US')}:${info.nlink}`
            if (seenHardlinks.has(identity)) {
              allocatedSizeBytes = 0
            } else {
              seenHardlinks.add(identity)
            }
          }
          const file: DiskStorageNode = {
            name: entry.name,
            path: entryPath,
            type: 'file',
            sizeBytes: info.size,
            modifiedAt: info.mtimeMs,
            allocatedSizeBytes,
            sparse: !hardlink && allocatedSizeBytes < info.size,
            compressed: null,
            hardlink,
            fileCount: 1,
            folderCount: 0,
            category: classifyStoragePath(entryPath),
            children: []
          }
          current.node.children.push(file)
          nodesInTraversalOrder.push(file)
        } else {
          recordSkippedItem(entryPath)
        }
        } catch (error) {
          if (isSkippableTraversalError(error)) {
            recordSkippedItem(entryPath, error)
            continue
          }
          throw new Error(
            mt('Öğe bilgisi alınamadı ({path}): {error}', {
              path: entryPath,
              error: getScanErrorMessage(error)
            })
          )
        }
      }
    } catch (error) {
      if (isSkippableTraversalError(error)) {
        recordSkippedItem(current.path, error)
        continue
      }
      throw new Error(
        mt('Klasör taranamadı ({path}): {error}', {
          path: current.path,
          error: getScanErrorMessage(error)
        })
      )
    }
  }

  const reverseTraversal = nodesInTraversalOrder.reverse()
  let finalizedNodes = 0
  for (const node of reverseTraversal) {
    await checkControls()
    if (node.type !== 'directory') continue
    await sortNodesBySize(node.children, () => notifyProgress(node.path))
    node.sizeBytes = 0
    node.allocatedSizeBytes = 0
    node.sparse = false
    node.compressed = null
    node.hardlink = false
    node.fileCount = 0
    node.folderCount = 0
    const childCategoryTotals = emptyCategoryTotals()
    for (const child of node.children) {
      node.sizeBytes += child.sizeBytes
      node.allocatedSizeBytes += child.allocatedSizeBytes
      node.sparse ||= child.sparse
      if (node.compressed === null && child.compressed !== null) node.compressed = child.compressed
      node.fileCount += child.fileCount
      node.folderCount += child.folderCount + (child.type === 'directory' ? 1 : 0)
      if (child.type === 'file') {
        childCategoryTotals[categoryKey(child.category)] += child.sizeBytes
      } else {
        const nestedTotals = categoryTotalsByNode.get(child)
        if (nestedTotals) {
          for (const key of Object.keys(childCategoryTotals) as Array<
            keyof typeof childCategoryTotals
          >) {
            childCategoryTotals[key] += nestedTotals[key]
          }
        }
      }
      node.allocatedSizeBytes = Math.min(node.sizeBytes, node.allocatedSizeBytes)
    }
    categoryTotalsByNode.set(node, childCategoryTotals)
    const dominantCategory = (Object.entries(childCategoryTotals) as Array<
      [keyof StorageCategoryTotals, number]
    >).sort((left, right) => right[1] - left[1])[0]?.[0] ?? 'other'
    node.category = dominantCategory === 'modTool' ? 'mod-tool' : dominantCategory
    finalizedNodes += 1
    if (finalizedNodes % 256 === 0) {
      notifyProgress(node.path)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  const categoryBytes = categoryTotalsByNode.get(root) ?? emptyCategoryTotals()
  let driveTotalBytes: number | null = null
  let driveFreeBytes: number | null = null
  try {
    const driveSpace = await readDriveSpace(rootPath)
    driveTotalBytes = driveSpace.driveTotalBytes
    driveFreeBytes = driveSpace.driveFreeBytes
  } catch {
    if (path.parse(rootPath).root === rootPath) {
      throw new Error(mt('Seçilen sürücünün kapasite bilgisi alınamadı.'))
    }
  }

  notifyProgress(rootPath, true)

  return {
    rootPath,
    totalBytes: root.sizeBytes,
    allocatedTotalBytes: Math.min(root.sizeBytes, root.allocatedSizeBytes),
    fileCount: root.fileCount,
    folderCount: root.folderCount,
    skippedCount,
    skippedItems,
    truncated,
    categoryBytes,
    driveTotalBytes,
    driveFreeBytes,
    children: root.children
  }
}

function normalizeVisitedPath(filePath: string): string {
  const normalizedPath = path.normalize(filePath)
  return process.platform === 'win32' ? normalizedPath.toLocaleLowerCase('en-US') : normalizedPath
}
