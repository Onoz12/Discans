import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename as fsRename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  parseRecycleBinSize,
  isMissingRecycleBinError,
  quarantineItems,
  listQuarantineRecords,
  clearQuarantineRecords,
  restoreQuarantineRecord
} from './recycle-bin-service.ts'
import { getMainLocale, setMainLocale } from './i18n.ts'

test('parseRecycleBinSize accepts only finite non-negative byte counts', () => {
  assert.equal(parseRecycleBinSize('123456\r\n'), 123456)
  assert.equal(parseRecycleBinSize('0'), 0)
  assert.equal(parseRecycleBinSize(''), null)
  assert.equal(parseRecycleBinSize('unknown'), null)
  assert.equal(parseRecycleBinSize('9007199254740992'), null)
})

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
  const quarantineRoot = path.join(root, 'volume', '.discans-quarantine')
  const manifestRoot = path.join(process.env.LOCALAPPDATA, 'Discans', 'Quarantine')
  let observedPendingManifest = false
  const options = {
    getDriveQuarantineRoot: () => quarantineRoot,
    rename: async (sourcePath: string, destinationPath: string) => {
      if (!observedPendingManifest) {
        const recordId = path.basename(path.dirname(destinationPath))
        const manifest = JSON.parse(
          await readFile(path.join(manifestRoot, `${recordId}.json`), 'utf8')
        ) as { status: string; entries: Array<{ moved: boolean }> }
        observedPendingManifest =
          manifest.status === 'pending' && manifest.entries[0]?.moved === false
      }
      await fsRename(sourcePath, destinationPath)
    }
  }
  try {
    const record = await quarantineItems([{ path: original, type: 'file' }], [], options)
    assert.equal(record.status, 'committed')
    assert.equal(observedPendingManifest, true)
    const entry = record.entries[0]
    assert.ok(entry)
    assert.equal(
      entry.quarantinePath,
      path.join(quarantineRoot, record.id, '0-recover-me.txt')
    )
    const persistedRecord = JSON.parse(
      await readFile(path.join(manifestRoot, `${record.id}.json`), 'utf8')
    ) as { status: string }
    assert.equal(persistedRecord.status, 'committed')
    await assert.rejects(readFile(original, 'utf8'))
    const listing = await listQuarantineRecords(options)
    assert.equal(listing.records.some((entry) => entry.id === record.id), true)
    assert.equal(listing.records.find((entry) => entry.id === record.id)?.sizeBytes, 17)
    assert.equal(listing.totalBytes, 17)
    const restored = await restoreQuarantineRecord(record.id, options)
    assert.equal(restored.restoredCount, 1)
    assert.equal(await readFile(original, 'utf8'), 'safe restore data')
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
})

test('DISCANS_TEST_ROOT rejects quarantine targets outside the test directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-scope-'))
  const outsideRoot = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-outside-'))
  const outsideFile = path.join(outsideRoot, 'keep-me.txt')
  const previousTestRoot = process.env.DISCANS_TEST_ROOT
  const previousLocale = getMainLocale()
  process.env.DISCANS_TEST_ROOT = root

  try {
    setMainLocale('en')
    await writeFile(outsideFile, 'must remain untouched')
    await assert.rejects(
      quarantineItems([{ path: outsideFile, type: 'file' }]),
      /outside DISCANS_TEST_ROOT/
    )
    setMainLocale('tr')
    await assert.rejects(
      quarantineItems([{ path: outsideFile, type: 'file' }]),
      /DISCANS_TEST_ROOT dışında/
    )
    assert.equal(await readFile(outsideFile, 'utf8'), 'must remain untouched')
  } finally {
    setMainLocale(previousLocale)
    if (previousTestRoot === undefined) delete process.env.DISCANS_TEST_ROOT
    else process.env.DISCANS_TEST_ROOT = previousTestRoot
    await rm(root, { recursive: true, force: true })
    await rm(outsideRoot, { recursive: true, force: true })
  }
})

test('clearing quarantine permanently removes stored copies but leaves originals absent', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-clear-test-'))
  const original = path.join(root, 'discard-me.txt')
  await writeFile(original, 'old')
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'app-data')
  const quarantineRoot = path.join(root, 'volume', '.discans-quarantine')
  const options = { getDriveQuarantineRoot: () => quarantineRoot }
  try {
    await quarantineItems([{ path: original, type: 'file' }], [], options)
    const result = await clearQuarantineRecords(options)
    assert.equal(result.removedRecords, 1)
    assert.equal(result.removedBytes, 3)
    const listing = await listQuarantineRecords(options)
    assert.equal(listing.records.length, 0)
    await assert.rejects(readFile(original))
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
})

test('pending quarantine records can be listed and restored after startup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-pending-test-'))
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'app-data')
  const recordId = randomUUID()
  const original = path.join(root, 'original', 'restore-me.txt')
  const notMovedOriginal = path.join(root, 'original', 'not-moved.txt')
  const quarantineRoot = path.join(root, 'volume', '.discans-quarantine')
  const quarantinePath = path.join(quarantineRoot, recordId, '0-restore-me.txt')
  const manifestRoot = path.join(process.env.LOCALAPPDATA, 'Discans', 'Quarantine')
  const options = { getDriveQuarantineRoot: () => quarantineRoot }

  try {
    await mkdir(path.dirname(quarantinePath), { recursive: true })
    await mkdir(path.dirname(notMovedOriginal), { recursive: true })
    await writeFile(quarantinePath, 'pending restore data')
    await writeFile(notMovedOriginal, 'not moved yet')
    await mkdir(manifestRoot, { recursive: true })
    await writeFile(
      path.join(manifestRoot, `${recordId}.json`),
      JSON.stringify({
        id: recordId,
        createdAt: Date.now(),
        status: 'pending',
        entries: [
          {
            originalPath: original,
            quarantinePath,
            type: 'file',
            moved: true
          },
          {
            originalPath: notMovedOriginal,
            quarantinePath: path.join(quarantineRoot, recordId, '1-not-moved.txt'),
            type: 'file',
            moved: false
          }
        ]
      })
    )
    const legacyId = randomUUID()
    await writeFile(
      path.join(manifestRoot, `${legacyId}.json`),
      JSON.stringify({ id: legacyId, createdAt: Date.now(), entries: [] })
    )

    const listing = await listQuarantineRecords(options)
    assert.equal(listing.records.find((record) => record.id === recordId)?.status, 'pending')
    assert.equal(listing.records.find((record) => record.id === legacyId)?.status, 'committed')

    const restored = await restoreQuarantineRecord(recordId, options)
    assert.equal(restored.restoredCount, 1)
    assert.deepEqual(restored.failures, [])
    assert.equal(await readFile(original, 'utf8'), 'pending restore data')
    assert.equal(await readFile(notMovedOriginal, 'utf8'), 'not moved yet')
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
})

test('restore falls back to copy, size verification, and removal when rename fails', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-rename-test-'))
  const original = path.join(root, 'restore-me.txt')
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'app-data')
  const quarantineRoot = path.join(root, 'volume', '.discans-quarantine')
  const options = { getDriveQuarantineRoot: () => quarantineRoot }

  try {
    await writeFile(original, 'copy fallback data')
    const record = await quarantineItems([{ path: original, type: 'file' }], [], options)
    const entry = record.entries[0]
    assert.ok(entry)
    let renameCalls = 0

    const result = await restoreQuarantineRecord(record.id, {
      ...options,
      rename: async () => {
        renameCalls += 1
        throw Object.assign(new Error('simulated cross-device rename'), { code: 'EXDEV' })
      }
    })

    assert.equal(renameCalls, 1)
    assert.equal(result.restoredCount, 1)
    assert.deepEqual(result.failures, [])
    assert.equal(await readFile(original, 'utf8'), 'copy fallback data')
    await assert.rejects(readFile(entry.quarantinePath))
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
})

test('failed fallback copy is cleaned up without removing the quarantined source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-quarantine-partial-copy-test-'))
  const original = path.join(root, 'restore-me.txt')
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'app-data')
  const quarantineRoot = path.join(root, 'volume', '.discans-quarantine')
  const options = { getDriveQuarantineRoot: () => quarantineRoot }

  try {
    await writeFile(original, 'preserve source data')
    const record = await quarantineItems([{ path: original, type: 'file' }], [], options)
    const entry = record.entries[0]
    assert.ok(entry)

    const result = await restoreQuarantineRecord(record.id, {
      ...options,
      rename: async () => {
        throw Object.assign(new Error('simulated cross-device rename'), { code: 'EXDEV' })
      },
      copy: async (_sourcePath, destinationPath) => {
        await writeFile(destinationPath, 'partial')
        throw new Error('simulated interrupted copy')
      }
    })

    assert.equal(result.restoredCount, 0)
    assert.equal(result.failures.length, 1)
    assert.equal(await readFile(entry.quarantinePath, 'utf8'), 'preserve source data')
    await assert.rejects(readFile(original))
    assert.deepEqual(await readdir(path.dirname(entry.quarantinePath)), [
      path.basename(entry.quarantinePath)
    ])
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
})

async function withTamperedRecord(
  prefix: string,
  entryOriginalPath: (root: string) => string,
  run: (context: {
    root: string
    recordId: string
    quarantinePath: string
    options: { getDriveQuarantineRoot: () => string }
  }) => Promise<void>
): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix))
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'app-data')
  const recordId = randomUUID()
  const quarantineRoot = path.join(root, 'volume', '.discans-quarantine')
  const quarantinePath = path.join(quarantineRoot, recordId, '0-restore-me.txt')
  const manifestRoot = path.join(process.env.LOCALAPPDATA, 'Discans', 'Quarantine')
  try {
    await mkdir(path.dirname(quarantinePath), { recursive: true })
    await mkdir(manifestRoot, { recursive: true })
    await writeFile(quarantinePath, 'tampered record data')
    await writeFile(
      path.join(manifestRoot, `${recordId}.json`),
      JSON.stringify({
        id: recordId,
        createdAt: Date.now(),
        entries: [{ originalPath: entryOriginalPath(root), quarantinePath, type: 'file' }]
      })
    )
    await run({
      root,
      recordId,
      quarantinePath,
      options: { getDriveQuarantineRoot: () => quarantineRoot }
    })
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
    await rm(root, { recursive: true, force: true })
  }
}

test('restore refuses relative and parent-traversal original paths from a record', async () => {
  for (const [prefix, makePath] of [
    ['discans-restore-relative-', () => 'relative-restore-target.txt'],
    [
      'discans-restore-traversal-',
      (root: string) => `${path.join(root, 'original')}${path.sep}..${path.sep}escaped.txt`
    ]
  ] as const) {
    await withTamperedRecord(prefix, makePath, async ({ root, recordId, quarantinePath, options }) => {
      const restored = await restoreQuarantineRecord(recordId, options)
      assert.equal(restored.restoredCount, 0)
      assert.equal(restored.failures.length, 1)
      assert.equal((await readFile(quarantinePath, 'utf8')).length > 0, true)
      await assert.rejects(stat(path.join(root, 'escaped.txt')))
    })
  }
})

test('restore refuses to write through a symlink or junction parent folder', async () => {
  const previousLocale = getMainLocale()
  let linkTarget = ''
  try {
    setMainLocale('en')
    await withTamperedRecord(
      'discans-restore-link-',
      (root) => path.join(root, 'link', 'restore-me.txt'),
      async ({ root, recordId, quarantinePath, options }) => {
        linkTarget = path.join(root, 'real-target')
        await mkdir(linkTarget, { recursive: true })
        await symlink(linkTarget, path.join(root, 'link'), 'junction')
        const restored = await restoreQuarantineRecord(recordId, options)
        assert.equal(restored.restoredCount, 0)
        assert.equal(restored.failures.length, 1)
        assert.match(restored.failures[0].message, /symlink\/junction/i)
        assert.equal((await readFile(quarantinePath, 'utf8')).length > 0, true)
        await assert.rejects(stat(path.join(linkTarget, 'restore-me.txt')))
      }
    )
  } finally {
    setMainLocale(previousLocale)
  }
})

test(
  'restore refuses protected system locations',
  { skip: process.platform !== 'win32' },
  async () => {
    const previousSystemRoot = process.env.SystemRoot
    const previousLocale = getMainLocale()
    await withTamperedRecord(
      'discans-restore-protected-',
      (root) => path.join(root, 'fake-windows', 'System32', 'restore-me.txt'),
      async ({ root, recordId, quarantinePath, options }) => {
        // SystemRoot points into the temp folder so a broken guard can never touch the real C:\Windows.
        process.env.SystemRoot = path.join(root, 'fake-windows')
        setMainLocale('en')
        try {
          const restored = await restoreQuarantineRecord(recordId, options)
          assert.equal(restored.restoredCount, 0)
          assert.equal(restored.failures.length, 1)
          assert.match(restored.failures[0].message, /protected location/i)
          assert.equal((await readFile(quarantinePath, 'utf8')).length > 0, true)
          await assert.rejects(stat(path.join(root, 'fake-windows', 'System32', 'restore-me.txt')))
        } finally {
          setMainLocale(previousLocale)
          if (previousSystemRoot === undefined) delete process.env.SystemRoot
          else process.env.SystemRoot = previousSystemRoot
        }
      }
    )
  }
)
