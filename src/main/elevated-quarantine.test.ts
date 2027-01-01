import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  describeFileOperationError,
  pathNeedsElevation,
  registryPathNeedsElevation,
  runElevatedCleanup,
  runElevatedRestore
} from './elevated-quarantine.ts'
import { getMainLocale, setMainLocale } from './i18n.ts'

test('elevation checks detect protected Windows locations and HKLM keys', () => {
  if (process.platform !== 'win32') return
  const systemDrive = (process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '')
  assert.equal(pathNeedsElevation(`${systemDrive}\\Program Files\\Epic Pen`), true)
  assert.equal(pathNeedsElevation(`${systemDrive}\\Program Files (x86)\\Epic Pen`), true)
  assert.equal(pathNeedsElevation(`${systemDrive}\\ProgramData\\Epic Pen`), true)
  assert.equal(pathNeedsElevation(path.join(os.homedir(), 'AppData', 'Roaming', 'Epic Pen')), false)
  assert.equal(registryPathNeedsElevation('HKEY_LOCAL_MACHINE\\SOFTWARE\\Test'), true)
  assert.equal(registryPathNeedsElevation('HKLM\\SOFTWARE\\Test'), true)
  assert.equal(registryPathNeedsElevation('HKEY_CURRENT_USER\\SOFTWARE\\Test'), false)
})

test('cleanup errors are translated into short user messages', () => {
  const previousLocale = getMainLocale()
  try {
    setMainLocale('en')
    assert.match(
      describeFileOperationError("EPERM: operation not permitted, mkdir 'C:\\Program Files (x86)\\Epic Pen'"),
      /Access denied/
    )
    assert.match(describeFileOperationError('EACCES: access is denied'), /Access denied/)
    assert.match(describeFileOperationError('ENOENT: no such file'), /no longer be found/)
    assert.match(describeFileOperationError('DISCANS_ERR_SYMLINK'), /symbolic link|linked item/i)
    assert.equal(describeFileOperationError('Unexpected error'), 'Unexpected error')

    setMainLocale('tr')
    assert.match(
      describeFileOperationError("EPERM: operation not permitted, mkdir 'C:\\Program Files (x86)\\Epic Pen'"),
      /Erişim reddedildi/
    )
    assert.match(describeFileOperationError('EACCES: access is denied'), /Erişim reddedildi/)
    assert.match(describeFileOperationError('ENOENT: no such file'), /bulunamadı/)
    assert.equal(describeFileOperationError('Beklenmeyen hata'), 'Beklenmeyen hata')
  } finally {
    setMainLocale(previousLocale)
  }
})

test(
  'elevated cleanup script moves a directory into quarantine and restore brings it back',
  { skip: process.platform !== 'win32' },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'discans-elevated-script-'))
    const sourceDirectory = path.join(root, 'Epic Pen')
    const sourceFile = path.join(sourceDirectory, 'settings.ini')
    const quarantineDirectory = path.join(root, 'quarantine')
    const quarantinedDirectory = path.join(quarantineDirectory, '0-Epic Pen')
    const resultPath = path.join(root, 'cleanup-result.json')
    const restoreResultPath = path.join(root, 'restore-result.json')
    try {
      await mkdir(sourceDirectory, { recursive: true })
      await writeFile(sourceFile, 'setting=1', 'utf8')
      const cleanup = await runElevatedCleanup(
        [
          {
            index: 0,
            source: sourceDirectory,
            destination: quarantinedDirectory,
            type: 'directory'
          }
        ],
        [],
        resultPath,
        false
      )
      assert.equal(cleanup.items[0]?.success, true)
      assert.equal(await readFile(path.join(quarantinedDirectory, 'settings.ini'), 'utf8'), 'setting=1')
      await assert.rejects(readFile(sourceFile, 'utf8'))

      const restore = await runElevatedRestore(
        [
          {
            index: 0,
            originalPath: sourceDirectory,
            quarantinePath: quarantinedDirectory,
            type: 'directory'
          }
        ],
        [],
        restoreResultPath,
        false
      )
      assert.equal(restore.items[0]?.success, true)
      assert.equal(await readFile(sourceFile, 'utf8'), 'setting=1')
      await assert.rejects(readFile(path.join(quarantinedDirectory, 'settings.ini'), 'utf8'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

test(
  'elevated cleanup script backs up and deletes a registry key, restore imports it',
  { skip: process.platform !== 'win32' },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'discans-elevated-registry-'))
    const registryPath = `HKEY_CURRENT_USER\\Software\\DiscansElevatedTest-${randomUUID()}`
    const backupPath = path.join(root, 'quarantine', 'registry-0.reg')
    const runReg = (args: string[]) =>
      execFileSync('reg.exe', args, { windowsHide: true, stdio: 'ignore' })
    try {
      runReg(['add', registryPath, '/v', 'Marker', '/d', 'kept', '/f'])
      const cleanup = await runElevatedCleanup(
        [],
        [{ index: 0, registryPath, backupPath }],
        path.join(root, 'cleanup-result.json'),
        false
      )
      assert.equal(cleanup.registry[0]?.success, true)
      assert.ok((await readFile(backupPath)).length > 0)
      assert.throws(() => runReg(['query', registryPath]))

      const restore = await runElevatedRestore(
        [],
        [{ index: 0, registryPath, backupPath }],
        path.join(root, 'restore-result.json'),
        false
      )
      assert.equal(restore.registry[0]?.success, true)
      const query = execFileSync('reg.exe', ['query', registryPath, '/v', 'Marker'], {
        windowsHide: true,
        encoding: 'utf8'
      })
      assert.match(query, /kept/)
    } finally {
      try {
        runReg(['delete', registryPath, '/f'])
      } catch {
        // The test key may already be absent.
      }
      await rm(root, { recursive: true, force: true })
    }
  }
)
