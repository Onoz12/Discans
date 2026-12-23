import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isTemporaryFilePath } from './quick-cleaner.ts'

test('isTemporaryFilePath accepts temporary extensions', () => {
  assert.equal(isTemporaryFilePath('download.tmp'), true)
  assert.equal(isTemporaryFilePath('nested/file.TEMP'), true)
  assert.equal(isTemporaryFilePath('archive.bak'), true)
  assert.equal(isTemporaryFilePath('old.old'), true)
  assert.equal(isTemporaryFilePath('crash.dmp'), true)
})

test('isTemporaryFilePath accepts temporary folders and name patterns', () => {
  assert.equal(isTemporaryFilePath('Temp/anything.dat'), true)
  assert.equal(isTemporaryFilePath('nested/cache/data.bin'), true)
  assert.equal(isTemporaryFilePath('~$report.docx'), true)
  assert.equal(isTemporaryFilePath('backup~'), true)
})

test('isTemporaryFilePath rejects regular user files', () => {
  assert.equal(isTemporaryFilePath('photo.jpg'), false)
  assert.equal(isTemporaryFilePath('archive.zip'), false)
  assert.equal(isTemporaryFilePath('nested/document.pdf'), false)
  assert.equal(isTemporaryFilePath(''), false)
})
