import { parentPort } from 'node:worker_threads'
import {
  classifyStorageInventory,
  filterLargeFiles,
  type DiskStorageNode,
  type StorageCategory
} from '../../shared/disk-storage-analyzer.ts'
import type { InstalledApplication } from '../../shared/uninstaller'

if (!parentPort) throw new Error('Storage classification worker requires a parent port.')

const port = parentPort
const CATEGORY_BATCH_SIZE = 5_000

interface WorkerNodeRecord {
  name: string
  path: string
  parentPath: string
  childIndex: number
  type: DiskStorageNode['type']
  sizeBytes: number
  modifiedAt?: number
  allocatedSizeBytes: number
  sparse: boolean
  compressed: boolean | null
  hardlink: boolean
  fileCount: number
  folderCount: number
  category: StorageCategory
}

interface StartMessage {
  type: 'start'
  rootPath: string
  applications: InstalledApplication[]
  thresholdBytes: number
  excludedRoots: string[]
}

interface NodesMessage {
  type: 'nodes'
  records: WorkerNodeRecord[]
}

let rootPath = ''
let applications: InstalledApplication[] = []
let thresholdBytes = 0
let excludedRoots: string[] = []
let readyForNodes = false
let categoryBatchAcknowledged: (() => void) | null = null
const nodesByPath = new Map<string, DiskStorageNode>()
const roots: DiskStorageNode[] = []
const files: DiskStorageNode[] = []

function createNode(record: WorkerNodeRecord): DiskStorageNode {
  return {
    name: record.name,
    path: record.path,
    type: record.type,
    sizeBytes: record.sizeBytes,
    modifiedAt: record.modifiedAt,
    allocatedSizeBytes: record.allocatedSizeBytes,
    sparse: record.sparse,
    compressed: record.compressed,
    hardlink: record.hardlink,
    fileCount: record.fileCount,
    folderCount: record.folderCount,
    category: record.category,
    children: []
  }
}

async function waitForCategoryAck(): Promise<void> {
  await new Promise<void>((resolve) => {
    categoryBatchAcknowledged = resolve
  })
}

async function sendResult(): Promise<void> {
  const largeFiles = filterLargeFiles(files, thresholdBytes, applications, excludedRoots)
  const classification = classifyStorageInventory(
    roots,
    applications,
    new Set(largeFiles.map((file) => file.path))
  )
  const entries = [...classification.categoriesByPath.entries()]
  for (let offset = 0; offset < entries.length; offset += CATEGORY_BATCH_SIZE) {
    const acknowledged = waitForCategoryAck()
    port.postMessage({
      type: 'categories',
      entries: entries.slice(offset, offset + CATEGORY_BATCH_SIZE)
    })
    await acknowledged
  }
  port.postMessage({
    type: 'result',
    largeFiles,
    categoryBytes: classification.categoryBytes,
    applicationSizes: classification.applicationSizes,
    applicationAllocatedSizes: classification.applicationAllocatedSizes,
    unknownFolders: classification.unknownFolders,
    developerItems: classification.developerItems
  })
}

port.on('message', (message: StartMessage | NodesMessage | { type: string }) => {
  if (message.type === 'ack-categories') {
    categoryBatchAcknowledged?.()
    categoryBatchAcknowledged = null
    return
  }
  try {
    if (message.type === 'start') {
      if (readyForNodes) throw new Error('Storage classification worker was already started.')
      const start = message as StartMessage
      rootPath = start.rootPath
      applications = start.applications
      thresholdBytes = start.thresholdBytes
      excludedRoots = start.excludedRoots
      readyForNodes = true
      port.postMessage({ type: 'started' })
      return
    }
    if (message.type === 'nodes') {
      if (!readyForNodes) throw new Error('Storage classification worker has not started.')
      const { records } = message as NodesMessage
      for (const record of records) {
        const node = createNode(record)
        nodesByPath.set(node.path, node)
        if (record.parentPath === rootPath) {
          roots[record.childIndex] = node
        } else {
          const parent = nodesByPath.get(record.parentPath)
          if (!parent) throw new Error(`Missing parent node for ${record.path}.`)
          parent.children[record.childIndex] = node
        }
        if (node.type === 'file') files.push(node)
      }
      port.postMessage({ type: 'ack' })
      return
    }
    if (message.type === 'finish') {
      void sendResult().catch((error: unknown) => {
        port.postMessage({
          type: 'error',
          message: error instanceof Error ? error.stack ?? error.message : String(error)
        })
      })
    }
  } catch (error) {
    port.postMessage({
      type: 'error',
      message: error instanceof Error ? error.stack ?? error.message : String(error)
    })
  }
})

port.postMessage({ type: 'ready' })
