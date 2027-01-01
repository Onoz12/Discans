import type { TreemapDepthPreference } from './app-settings.ts'
import type { DiskStorageNode } from './disk-storage-analyzer.ts'

export interface VisibleDepthOptions {
  preference: TreemapDepthPreference
  depth: number
  visualDepth: number
  sizeBasis: 'logical' | 'allocated'
}

export interface VisibleDepth {
  canDescend: boolean
  nextDepth: number
  wrapper: boolean
}

const TERMINAL_CATEGORIES = new Set(['game', 'application', 'mod-tool', 'developer'])
const SYSTEM_FOLDER_NAMES = new Set(['appdata', 'windows', 'programdata', 'users'])
const CONTAINER_FOLDER_NAMES = new Set([
  'program files',
  'program files (x86)',
  'steam',
  'steamapps',
  'common',
  'epic games',
  'riot games',
  'gog galaxy',
  'games',
  'origin games',
  'ubisoft game launcher'
])

function pathParts(value: string): string[] {
  return value
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((part) => part.toLocaleLowerCase('en-US'))
}

function isKnownContainer(node: DiskStorageNode): boolean {
  const parts = pathParts(node.path)
  const name = parts[parts.length - 1]
  return name !== undefined && CONTAINER_FOLDER_NAMES.has(name)
}

function isDirectContainerChild(node: DiskStorageNode): boolean {
  const parentParts = pathParts(node.path).slice(0, -1)
  const parentName = parentParts[parentParts.length - 1]
  return parentName !== undefined && CONTAINER_FOLDER_NAMES.has(parentName) && !isKnownContainer(node)
}

function isWithinShallowSystemFolder(node: DiskStorageNode): boolean {
  const parts = pathParts(node.path)
  let systemFolderIndex = -1
  for (let index = 0; index < parts.length; index += 1) {
    if (SYSTEM_FOLDER_NAMES.has(parts[index])) systemFolderIndex = index
  }
  return systemFolderIndex >= 0 && parts.length - systemFolderIndex - 1 >= 2
}

function isDominantWrapper(node: DiskStorageNode, sizeBasis: VisibleDepthOptions['sizeBasis']): boolean {
  const size = sizeBasis === 'allocated' ? node.allocatedSizeBytes : node.sizeBytes
  if (size <= 0) return false
  const largestDirectory = node.children.reduce((largest, child) => {
    if (child.type !== 'directory') return largest
    const childSize = sizeBasis === 'allocated' ? child.allocatedSizeBytes : child.sizeBytes
    return Math.max(largest, childSize)
  }, 0)
  return largestDirectory / size > 0.7
}

export function computeVisibleDepth(
  node: DiskStorageNode,
  options: VisibleDepthOptions
): VisibleDepth {
  if (options.preference !== 'auto') {
    return {
      canDescend: options.visualDepth < options.preference,
      nextDepth: options.depth + 1,
      wrapper: false
    }
  }

  const wrapper = isDominantWrapper(node, options.sizeBasis)
  const canDescendByVisualLimit = options.visualDepth < 7
  const directory = node.type === 'directory'
  const opensAsKnownContainer = directory && isKnownContainer(node)
  const isDirectLibraryItem = directory && isDirectContainerChild(node)
  const blockedBySystemDepth = directory && isWithinShallowSystemFolder(node)
  const opensByCategoryOrWrapper =
    directory &&
    !isDirectLibraryItem &&
    !blockedBySystemDepth &&
    (wrapper || !TERMINAL_CATEGORIES.has(node.category))

  return {
    canDescend:
      canDescendByVisualLimit && (opensAsKnownContainer || opensByCategoryOrWrapper),
    nextDepth: options.depth + (wrapper ? 0 : 1),
    wrapper
  }
}
