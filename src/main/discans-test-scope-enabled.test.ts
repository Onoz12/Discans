import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getDiscansTestRoot, setDiscansTestScopeEnabled } from './discans-test-scope.ts'

test('paketli uygulamada DISCANS_TEST_ROOT yok sayilir', () => {
  const previous = process.env.DISCANS_TEST_ROOT
  const root = mkdtempSync(path.join(os.tmpdir(), 'discans-scope-'))
  process.env.DISCANS_TEST_ROOT = root
  try {
    setDiscansTestScopeEnabled(false)
    assert.equal(getDiscansTestRoot(), null)
    setDiscansTestScopeEnabled(true)
    assert.notEqual(getDiscansTestRoot(), null)
  } finally {
    setDiscansTestScopeEnabled(true)
    if (previous === undefined) delete process.env.DISCANS_TEST_ROOT
    else process.env.DISCANS_TEST_ROOT = previous
    rmSync(root, { recursive: true, force: true })
  }
})