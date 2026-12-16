import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { findDuplicateFiles } from './duplicate-files.ts'

test('findDuplicateFiles groups files with equal size and content signature', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-duplicates-'))
  try {
    const size = 128 * 1024
    const first = path.join(root, 'first.bin')
    const second = path.join(root, 'second.bin')
    const different = path.join(root, 'different.bin')
    const otherSize = path.join(root, 'other-size.bin')
    const content = Buffer.alloc(size, 7)
    const changed = Buffer.alloc(size, 7)
    changed[size - 1] = 8
    await writeFile(first, content)
    await writeFile(second, content)
    await writeFile(different, changed)
    await writeFile(otherSize, Buffer.alloc(size + 1, 7))

    const result = await findDuplicateFiles(
      [
        { path: first, sizeBytes: size },
        { path: second, sizeBytes: size },
        { path: different, sizeBytes: size },
        { path: otherSize, sizeBytes: size + 1 }
      ],
      { minSizeBytes: 1024 }
    )
    assert.equal(result.groups.length, 1)
    assert.deepEqual([...result.groups[0].files].sort(), [first, second].sort())
    assert.equal(result.groups[0].sizeBytes, size)
    assert.equal(result.totalWastedBytes, size)
    assert.equal(result.scannedFiles, 4)
    assert.equal(result.skippedCount, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('findDuplicateFiles skips small files and missing paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-duplicates-'))
  try {
    const smallA = path.join(root, 'small-a.txt')
    const smallB = path.join(root, 'small-b.txt')
    await writeFile(smallA, 'abc')
    await writeFile(smallB, 'abc')
    const missing = path.join(root, 'missing.bin')
    const present = path.join(root, 'present.bin')
    await writeFile(present, Buffer.alloc(2048, 1))

    const smallResult = await findDuplicateFiles(
      [
        { path: smallA, sizeBytes: 3 },
        { path: smallB, sizeBytes: 3 }
      ],
      { minSizeBytes: 1024 }
    )
    assert.equal(smallResult.groups.length, 0)

    const missingResult = await findDuplicateFiles(
      [
        { path: missing, sizeBytes: 2048 },
        { path: present, sizeBytes: 2048 }
      ],
      { minSizeBytes: 1024 }
    )
    assert.equal(missingResult.groups.length, 0)
    assert.equal(missingResult.skippedCount, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
