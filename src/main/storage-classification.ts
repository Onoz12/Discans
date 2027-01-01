import { Worker } from 'node:worker_threads'
import type {
  DeveloperStorageItem,
  DiskStorageNode,
  LargeFileItem,
  StorageCategory,
  StorageCategoryTotals,
  StorageFolderSummary,
  StorageInventoryClassification
} from '../shared/disk-storage-analyzer'
import type { InstalledApplication } from '../shared/uninstaller'

const WORKER_BATCH_SIZE = 5_000

interface WorkerNodeRecord extends Omit<DiskStorageNode, 'children'> {
  parentPath: string
  childIndex: number
}

interface WorkerClassificationResult {
  largeFiles: LargeFileItem[]
  classification: StorageInventoryClassification
}

interface WorkerMessage {
  type: string
  [key: string]: unknown
}

function setImmediatePromise(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function waitForWorkerMessage(worker: Worker, expectedType: string): Promise<WorkerMessage> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.off('message', onMessage)
      worker.off('error', onError)
      worker.off('exit', onExit)
    }
    const onMessage = (message: WorkerMessage) => {
      if (message.type === 'error') {
        cleanup()
        reject(new Error(String(message.message)))
      } else if (message.type === expectedType) {
        cleanup()
        resolve(message)
      }
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const onExit = (code: number) => {
      cleanup()
      reject(new Error(`Classification worker exited before ${expectedType} (code ${code}).`))
    }
    worker.on('message', onMessage)
    worker.once('error', onError)
    worker.once('exit', onExit)
  })
}

function waitForWorkerResult(
  worker: Worker,
  categoriesByPath: Map<string, StorageCategory>
): Promise<WorkerMessage> {
  return new Promise((resolve, reject) => {
    let handlingCategoryBatch = false
    const cleanup = () => {
      worker.off('message', onMessage)
      worker.off('error', onError)
      worker.off('exit', onExit)
    }
    const onMessage = async (message: WorkerMessage) => {
      if (message.type === 'error') {
        cleanup()
        reject(new Error(String(message.message)))
        return
      }
      if (message.type === 'categories') {
        if (handlingCategoryBatch || !Array.isArray(message.entries)) {
          cleanup()
          reject(new Error('Classification worker sent an invalid category batch.'))
          return
        }
        handlingCategoryBatch = true
        for (const entry of message.entries as Array<[string, StorageCategory]>) {
          categoriesByPath.set(entry[0], entry[1])
        }
        await setImmediatePromise()
        worker.postMessage({ type: 'ack-categories' })
        handlingCategoryBatch = false
        return
      }
      if (message.type === 'result') {
        cleanup()
        resolve(message)
      }
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const onExit = (code: number) => {
      cleanup()
      reject(new Error(`Classification worker exited before returning its result (code ${code}).`))
    }
    worker.on('message', onMessage)
    worker.once('error', onError)
    worker.once('exit', onExit)
  })
}

function toWorkerRecord(
  node: DiskStorageNode,
  parentPath: string,
  childIndex: number
): WorkerNodeRecord {
  return {
    name: node.name,
    path: node.path,
    parentPath,
    childIndex,
    type: node.type,
    sizeBytes: node.sizeBytes,
    modifiedAt: node.modifiedAt,
    allocatedSizeBytes: node.allocatedSizeBytes,
    sparse: node.sparse,
    compressed: node.compressed,
    hardlink: node.hardlink,
    fileCount: node.fileCount,
    folderCount: node.folderCount,
    category: node.category
  }
}

export async function classifyStorageInWorker(
  roots: readonly DiskStorageNode[],
  rootPath: string,
  applications: readonly InstalledApplication[],
  thresholdBytes: number,
  excludedRoots: readonly string[]
): Promise<WorkerClassificationResult> {
  const workerEntry = import.meta.url.endsWith('.ts')
    ? './workers/storage-classification-worker.ts'
    : './workers/storage-classification-worker.js'
  const worker = new Worker(new URL(workerEntry, import.meta.url), {
    execArgv: workerEntry.endsWith('.ts')
      ? process.execArgv.filter((argument) => argument === '--experimental-strip-types')
      : []
  })
  const categoriesByPath = new Map<string, StorageCategory>()

  try {
    await waitForWorkerMessage(worker, 'ready')
    const started = waitForWorkerMessage(worker, 'started')
    worker.postMessage({
      type: 'start',
      rootPath,
      applications,
      thresholdBytes,
      excludedRoots
    })
    await started

    const pending = roots.map((node, childIndex) => ({ node, parentPath: rootPath, childIndex }))
    let batch: WorkerNodeRecord[] = []
    let visited = 0
    const sendBatch = async () => {
      const currentBatch = batch
      batch = []
      const acknowledged = waitForWorkerMessage(worker, 'ack')
      worker.postMessage({ type: 'nodes', records: currentBatch })
      await acknowledged
      await setImmediatePromise()
    }

    while (pending.length > 0) {
      const current = pending.pop()
      if (!current) continue
      batch.push(toWorkerRecord(current.node, current.parentPath, current.childIndex))
      for (let start = 0; start < current.node.children.length; start += WORKER_BATCH_SIZE) {
        const end = Math.min(start + WORKER_BATCH_SIZE, current.node.children.length)
        for (let index = start; index < end; index += 1) {
          const child = current.node.children[index]
          if (child) {
            pending.push({
              node: child,
              parentPath: current.node.path,
              childIndex: index
            })
          }
        }
        if (end < current.node.children.length) await setImmediatePromise()
      }
      visited += 1
      if (batch.length >= WORKER_BATCH_SIZE) await sendBatch()
      if (visited % WORKER_BATCH_SIZE === 0) await setImmediatePromise()
    }
    if (batch.length > 0) await sendBatch()

    const resultPromise = waitForWorkerResult(worker, categoriesByPath)
    worker.postMessage({ type: 'finish' })
    const message = await resultPromise
    const categoryBytes = message.categoryBytes as StorageCategoryTotals
    const applicationSizes = message.applicationSizes as Record<string, number>
    const applicationAllocatedSizes = message.applicationAllocatedSizes as Record<string, number>
    const unknownFolders = message.unknownFolders as StorageFolderSummary[]
    const developerItems = (message.developerItems as DeveloperStorageItem[] | undefined) ?? []
    const largeFiles = message.largeFiles as LargeFileItem[]

    return {
      largeFiles,
      classification: {
        categoriesByPath,
        categoryBytes,
        applicationSizes,
        applicationAllocatedSizes,
        unknownFolders,
        developerItems
      }
    }
  } finally {
    await worker.terminate()
  }
}
