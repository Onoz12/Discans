import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { mt } from './i18n.ts'

export interface DuplicateFileSource {
  path: string
  sizeBytes: number
}

export interface DuplicateFileGroup {
  id: string
  sizeBytes: number
  files: string[]
}

export interface DuplicateScanResult {
  groups: DuplicateFileGroup[]
  totalWastedBytes: number
  scannedFiles: number
  skippedCount: number
}

export const MIN_DUPLICATE_SIZE_BYTES = 1024 * 1024
const PARTIAL_HASH_BYTES = 512 * 1024
const MAX_DUPLICATE_GROUPS = 100

async function quickFileSignature(
  filePath: string,
  sizeBytes: number
): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(filePath, 'r')
    const hash = createHash('sha256')
    hash.update(String(sizeBytes))
    const headLength = Math.min(PARTIAL_HASH_BYTES, sizeBytes)
    const head = Buffer.alloc(headLength)
    const headRead = await handle.read(head, 0, headLength, 0)
    hash.update(head.subarray(0, headRead.bytesRead))
    if (sizeBytes > headLength) {
      const tailLength = Math.min(PARTIAL_HASH_BYTES, sizeBytes - headLength)
      const tail = Buffer.alloc(tailLength)
      const tailRead = await handle.read(tail, 0, tailLength, sizeBytes - tailLength)
      hash.update(tail.subarray(0, tailRead.bytesRead))
    }
    return hash.digest('hex')
  } catch {
    return null
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
}

export async function findDuplicateFiles(
  files: readonly DuplicateFileSource[],
  options: { minSizeBytes?: number; isCancelled?: () => boolean } = {}
): Promise<DuplicateScanResult> {
  const minSizeBytes = options.minSizeBytes ?? MIN_DUPLICATE_SIZE_BYTES
  const pathsBySize = new Map<number, string[]>()
  let scannedFiles = 0
  for (const file of files) {
    if (file.sizeBytes < minSizeBytes) continue
    scannedFiles += 1
    const existing = pathsBySize.get(file.sizeBytes)
    if (existing) existing.push(file.path)
    else pathsBySize.set(file.sizeBytes, [file.path])
  }

  const buckets = new Map<string, { sizeBytes: number; files: string[] }>()
  let skippedCount = 0
  for (const [sizeBytes, paths] of pathsBySize) {
    if (paths.length < 2) continue
    for (const filePath of paths) {
      if (options.isCancelled?.()) throw new Error(mt('Yinelenen dosya taraması iptal edildi.'))
      const signature = await quickFileSignature(filePath, sizeBytes)
      if (!signature) {
        skippedCount += 1
        continue
      }
      const key = `${sizeBytes}:${signature}`
      const bucket = buckets.get(key)
      if (bucket) bucket.files.push(filePath)
      else buckets.set(key, { sizeBytes, files: [filePath] })
    }
  }

  const groups: DuplicateFileGroup[] = []
  let totalWastedBytes = 0
  for (const [key, bucket] of buckets) {
    if (bucket.files.length < 2) continue
    totalWastedBytes += bucket.sizeBytes * (bucket.files.length - 1)
    groups.push({
      id: createHash('sha256').update(key).digest('hex'),
      sizeBytes: bucket.sizeBytes,
      files: bucket.files
    })
  }
  groups.sort(
    (left, right) =>
      right.sizeBytes * (right.files.length - 1) -
        left.sizeBytes * (left.files.length - 1) ||
      left.files[0].localeCompare(right.files[0])
  )

  return {
    groups: groups.slice(0, MAX_DUPLICATE_GROUPS),
    totalWastedBytes,
    scannedFiles,
    skippedCount
  }
}
