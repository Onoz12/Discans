import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MigrationCancelledError, validateMigrationPaths } from './migrator-service.ts'

test('validateMigrationPaths builds a destination with the source folder name', () => {
  const paths = validateMigrationPaths('C:\\Games\\Example Game', 'D:\\Library', 'win32')

  assert.deepEqual(paths, {
    sourcePath: 'C:\\Games\\Example Game',
    targetDirectory: 'D:\\Library',
    targetPath: 'D:\\Library\\Example Game'
  })
})

test('validateMigrationPaths rejects same-drive moves', () => {
  assert.throws(
    () => validateMigrationPaths('C:\\Games\\Example', 'C:\\Library', 'win32'),
    /farklı olmalıdır/
  )
})

test('validateMigrationPaths rejects drive roots and network paths', () => {
  assert.throws(() => validateMigrationPaths('C:\\', 'D:\\Library', 'win32'), /sürücü kökü/)
  assert.throws(
    () => validateMigrationPaths('\\\\server\\share\\Example', 'D:\\Library', 'win32'),
    /yerel sürücü/
  )
})

test('validateMigrationPaths rejects relative source or target paths', () => {
  assert.throws(
    () => validateMigrationPaths('Games\\Example', 'D:\\Library', 'win32'),
    /mutlak/
  )
})

test('validateMigrationPaths rejects non-Windows operation', () => {
  assert.throws(
    () => validateMigrationPaths('/home/user/game', '/mnt/disk', 'linux'),
    /yalnızca Windows/
  )
})

test('migration cancellation has a dedicated cancellation error', () => {
  const error = new MigrationCancelledError()
  assert.equal(error.name, 'MigrationCancelledError')
  assert.match(error.message, /kullanıcı tarafından durduruldu/)
})
