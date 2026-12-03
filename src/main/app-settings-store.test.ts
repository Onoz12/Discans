import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DEFAULT_APP_SETTINGS } from '../shared/app-settings.ts'
import { loadAppSettings, normalizeAppSettings, saveAppSettings } from './app-settings-store.ts'

test('settings validation normalizes exclusions and rejects out-of-range scan depth', () => {
  const settings = normalizeAppSettings({
    ...DEFAULT_APP_SETTINGS,
    excludedFolders: ['  C:\\Games\\Archive  ', '', 'node_modules']
  })

  assert.deepEqual(settings.excludedFolders, ['C:\\Games\\Archive', 'node_modules'])
  assert.equal(settings.largeFileThresholdMb, 500)
  assert.equal(settings.treemapDepth, 'auto')
  assert.equal(settings.showAdvancedDetails, false)
  assert.equal(settings.listSortOrder, 'size-desc')
  assert.equal(normalizeAppSettings({}).showAdvancedDetails, false)
  assert.equal(normalizeAppSettings({}).listSortOrder, 'size-desc')
  assert.throws(() =>
    normalizeAppSettings({ ...DEFAULT_APP_SETTINGS, scanDepthLimit: 257 })
  )
  assert.throws(() =>
    normalizeAppSettings({ ...DEFAULT_APP_SETTINGS, treemapDepth: 7 })
  )
  assert.throws(() =>
    normalizeAppSettings({ ...DEFAULT_APP_SETTINGS, listSortOrder: 'unknown' })
  )
  assert.equal(
    normalizeAppSettings({ ...DEFAULT_APP_SETTINGS, largeFileThresholdMb: 1024 })
      .largeFileThresholdMb,
    1024
  )
  assert.throws(() =>
    normalizeAppSettings({ ...DEFAULT_APP_SETTINGS, largeFileThresholdMb: 300 })
  )
})

test('settings persistence writes and reloads the validated preferences', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-settings-test-'))
  const settingsPath = path.join(root, 'settings.json')
  try {
    const updated = await saveAppSettings(settingsPath, {
      ...DEFAULT_APP_SETTINGS,
      windowStartupBehavior: 'maximized',
      notifyScanComplete: false,
      treemapDepth: 6,
      showAdvancedDetails: true,
      listSortOrder: 'name-asc'
    })
    const loaded = await loadAppSettings(settingsPath)

    assert.equal(updated.windowStartupBehavior, 'maximized')
    assert.equal(loaded.notifyScanComplete, false)
    assert.equal(loaded.treemapDepth, 6)
    assert.equal(loaded.showAdvancedDetails, true)
    assert.equal(loaded.listSortOrder, 'name-asc')
    assert.equal(loaded.checkForUpdatesAutomatically, true)
    assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), loaded)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
