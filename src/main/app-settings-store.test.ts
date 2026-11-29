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
  assert.throws(() =>
    normalizeAppSettings({ ...DEFAULT_APP_SETTINGS, scanDepthLimit: 257 })
  )
})

test('settings persistence writes and reloads the validated preferences', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-settings-test-'))
  const settingsPath = path.join(root, 'settings.json')
  try {
    const updated = await saveAppSettings(settingsPath, {
      ...DEFAULT_APP_SETTINGS,
      windowStartupBehavior: 'maximized',
      notifyScanComplete: false
    })
    const loaded = await loadAppSettings(settingsPath)

    assert.equal(updated.windowStartupBehavior, 'maximized')
    assert.equal(loaded.notifyScanComplete, false)
    assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), loaded)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
