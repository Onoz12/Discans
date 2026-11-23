import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  isMissingRecycleBinError,
  quarantineItems,
  restoreQuarantineRecord
} from './recycle-bin-service.ts'

test('empty or missing recycle-bin paths are recognized as successful no-op errors', () => {
  assert.equal(isMissingRecycleBinError({ nativeErrorCode: 2 }), true)
  assert.equal(isMissingRecycleBinError({ nativeErrorCode: 3 }), true)
  assert.equal(
    isMissingRecycleBinError({
      stderr: 'Cannot find path C:\\$Recycle.Bin because it does not exist.'
    }),
    true
  )
})

test('unrelated recycle-bin failures remain actionable errors', () => {
  assert.equal(isMissingRecycleBinError({ nativeErrorCode: 5 }), false)
  assert.equal(isMissingRecycleBinError({ stderr: 'Access is denied.' }), false)
  assert.equal(isMissingRecycleBinError(new Error('PowerShell could not be started.')), false)
})

test('quarantine moves files into recoverable storage and restores them', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-test-'))
  const original = path.join(root, 'recover-me.txt')
  await writeFile(original, 'safe restore data')
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'app-data')
  try {
    const record = await quarantineItems([{ path: original, type: 'file' }])
    await assert.rejects(readFile(original, 'utf8'))
    const restored = await restoreQuarantineRecord(record.id)
    assert.equal(restored.restoredCount, 1)
    assert.equal(await readFile(original, 'utf8'), 'safe restore data')
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
})
