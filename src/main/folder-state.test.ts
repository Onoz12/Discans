import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { hasDiskStorageFolderStateChanged } from '../shared/disk-storage-folder-state.ts'
import { probeDiskStorageFolderState } from './folder-state.ts'

test('folder state detects added and removed entries', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-folder-state-'))
  try {
    await writeFile(path.join(root, 'first.txt'), 'one')
    const saved = await probeDiskStorageFolderState(root, {
      totalBytes: 3,
      fileCount: 1,
      folderCount: 0
    })
    assert.equal(saved.rootPath, await realpath(root))
    assert.equal(saved.totalBytes, 3)
    assert.equal(saved.fileCount, 1)

    const unchanged = await probeDiskStorageFolderState(root)
    assert.equal(hasDiskStorageFolderStateChanged(saved, unchanged), false)

    await writeFile(path.join(root, 'second.txt'), 'two')
    const added = await probeDiskStorageFolderState(root)
    assert.equal(hasDiskStorageFolderStateChanged(saved, added), true)

    const savedAfterAdd = added
    await unlink(path.join(root, 'first.txt'))
    await unlink(path.join(root, 'second.txt'))
    const removed = await probeDiskStorageFolderState(root)
    assert.equal(hasDiskStorageFolderStateChanged(savedAfterAdd, removed), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('folder state detects a different root path and missing folders', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-folder-state-'))
  try {
    const saved = await probeDiskStorageFolderState(root)
    const different = { ...saved, rootPath: `${root}-other` }
    assert.equal(hasDiskStorageFolderStateChanged(saved, different), true)

    const missing = await probeDiskStorageFolderState(path.join(root, 'missing'))
    assert.match(missing.fingerprint, /^unavailable:/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
