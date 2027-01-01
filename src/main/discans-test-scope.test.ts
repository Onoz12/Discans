import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  assertDiscansTestPath,
  getDiscansTestRoot,
  isWithinDiscansTestRoot
} from './discans-test-scope.ts'
import { getMainLocale, setMainLocale } from './i18n.ts'

test('DISCANS_TEST_ROOT confines paths to its temporary directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-test-scope-'))
  const previousRoot = process.env.DISCANS_TEST_ROOT
  const previousLocale = getMainLocale()
  process.env.DISCANS_TEST_ROOT = root

  try {
    setMainLocale('en')
    const resolvedRoot = getDiscansTestRoot()
    assert.ok(resolvedRoot)
    assert.equal(isWithinDiscansTestRoot(path.join(root, 'fixture.txt'), resolvedRoot), true)
    assert.equal(isWithinDiscansTestRoot(path.dirname(root), resolvedRoot), false)
    await assert.rejects(
      assertDiscansTestPath(path.join(path.dirname(root), 'outside.txt'), 'Test path', resolvedRoot),
      /outside DISCANS_TEST_ROOT/
    )
    setMainLocale('tr')
    await assert.rejects(
      assertDiscansTestPath(path.join(path.dirname(root), 'outside.txt'), 'Test path', resolvedRoot),
      /DISCANS_TEST_ROOT dışında/
    )
  } finally {
    setMainLocale(previousLocale)
    if (previousRoot === undefined) delete process.env.DISCANS_TEST_ROOT
    else process.env.DISCANS_TEST_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
})
