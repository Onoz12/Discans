import assert from 'node:assert/strict'
import test from 'node:test'
import { isKnownScanPath, normalizeWindowsPath } from './native-context-menu-paths.ts'

test('known scan paths compare case-insensitively and normalize separators', () => {
  const knownPaths = {
    scanId: 'scan-current',
    paths: new Set([normalizeWindowsPath('C:\\Games\\Example\\Data')])
  }

  assert.equal(isKnownScanPath(knownPaths, 'scan-current', 'c:/games/example/data/'), true)
  assert.equal(isKnownScanPath(knownPaths, 'scan-old', 'C:\\Games\\Example\\Data'), false)
  assert.equal(isKnownScanPath(knownPaths, 'scan-current', 'C:\\Games\\Example\\Database'), false)
})
