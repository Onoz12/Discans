import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { parseUninstallCommand } from './uninstaller-command.ts'
import {
  hasRegistryInstallation,
  queryApplicationSoftwareKeys,
  queryInstalledRegistryApplications
} from './uninstaller-registry.ts'

test('parseUninstallCommand supports quoted executable paths and quoted arguments', () => {
  assert.deepEqual(
    parseUninstallCommand('"C:\\Program Files\\Example App\\uninstall.exe" /S /log="C:\\App Data\\remove.log"'),
    {
      executable: 'C:\\Program Files\\Example App\\uninstall.exe',
      args: ['/S', '/log=C:\\App Data\\remove.log']
    }
  )
})

test('parseUninstallCommand supports MSI command paths without invoking a shell', () => {
  const parsed = parseUninstallCommand('MsiExec.exe /X {12345678-1234-1234-1234-123456789012}')
  assert.match(parsed.executable, /\\System32\\msiexec\.exe$/i)
  assert.deepEqual(parsed.args, ['/X', '{12345678-1234-1234-1234-123456789012}'])
})

test('parseUninstallCommand rejects shell commands and scripts', () => {
  assert.throws(() => parseUninstallCommand('cmd.exe /c del C:\\important'))
  assert.throws(() => parseUninstallCommand('C:\\Program Files\\Example\\remove.bat'))
  assert.throws(() => parseUninstallCommand('"C:\\Program Files\\broken.exe /S'))
})

test('registry applications with missing or empty install data are identified as orphaned', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'discans-registry-install-check-'))
  const existingInstall = path.join(root, 'Example')
  await mkdir(existingInstall)
  const record = {
    RegistryPath: 'HKEY_CURRENT_USER\\SOFTWARE\\Example\\Uninstall',
    Name: 'Example',
    Publisher: 'Example Inc.',
    Version: '1.0',
    InstallLocation: existingInstall,
    UninstallCommand: '',
    EstimatedSizeKb: null
  }
  try {
    assert.equal(await hasRegistryInstallation(record), true)
    assert.equal(
      await hasRegistryInstallation({
        ...record,
        InstallLocation: path.join(root, 'removed')
      }),
      false
    )
    assert.equal(
      await hasRegistryInstallation({
        ...record,
        InstallLocation: '',
        UninstallCommand: ''
      }),
      false
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('registry query returns structured installed application records on Windows', async (context) => {
  if (process.platform !== 'win32') {
    context.skip('Windows registry query is only available on Windows.')
    return
  }

  const result = await queryInstalledRegistryApplications()
  assert.ok(Array.isArray(result.records))
  assert.ok(Number.isInteger(result.skippedCount))
  for (const record of result.records) {
    assert.equal(typeof record.Name, 'string')
    assert.equal(typeof record.RegistryPath, 'string')
    assert.match(record.RegistryPath, /^HKEY_(LOCAL_MACHINE|CURRENT_USER)\\/i)
  }

  const softwareKeys = await queryApplicationSoftwareKeys()
  assert.ok(Array.isArray(softwareKeys.paths))
  assert.ok(Number.isInteger(softwareKeys.skippedCount))
  for (const registryPath of softwareKeys.paths) {
    assert.match(registryPath, /^HKEY_(LOCAL_MACHINE|CURRENT_USER)\\/i)
  }
})
