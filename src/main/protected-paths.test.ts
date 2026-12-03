import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isProtectedPath } from './protected-paths.ts'

const ctx = {
  systemRoot: 'C:\\Windows',
  userData: 'C:\\Users\\me\\AppData\\Roaming\\Discans',
  quarantineRoot: 'C:\\Users\\me\\AppData\\Local\\Discans\\Quarantine',
  userProfile: 'C:\\Users\\me',
  programFiles: ['C:\\Program Files', 'C:\\Program Files (x86)'],
  programData: 'C:\\ProgramData'
}

test('drive roots are protected without protecting other paths on the drive', () => {
  assert.equal(isProtectedPath('D:\\Games\\SomeGame', ctx), false)
  assert.equal(isProtectedPath('D:\\', ctx), true)
})

test('system root and its descendants are protected', () => {
  assert.equal(isProtectedPath('C:\\Windows\\System32', ctx), true)
})

test('the user profile is protected but its descendants can be removed', () => {
  assert.equal(isProtectedPath('C:\\Users\\me', ctx), true)
  assert.equal(isProtectedPath('C:\\Users\\me\\Downloads\\x.iso', ctx), false)
})

test('path comparisons ignore case and trailing backslashes', () => {
  assert.equal(isProtectedPath('c:\\windows\\system32\\', ctx), true)
  assert.equal(isProtectedPath('c:\\users\\ME\\', ctx), true)
})

test('user data, quarantine, Program Files, and ProgramData follow their protection scopes', () => {
  assert.equal(isProtectedPath('C:\\Users\\me\\AppData\\Roaming\\Discans\\settings.json', ctx), true)
  assert.equal(isProtectedPath('C:\\Users\\me\\AppData\\Local\\Discans\\Quarantine\\item', ctx), true)
  assert.equal(isProtectedPath('C:\\Program Files', ctx), true)
  assert.equal(isProtectedPath('C:\\Program Files\\Example', ctx), false)
  assert.equal(isProtectedPath('C:\\ProgramData', ctx), true)
  assert.equal(isProtectedPath('C:\\ProgramData\\Example', ctx), false)
})

test('per-drive quarantine paths are protected', () => {
  assert.equal(isProtectedPath('D:\\.discans-quarantine\\record\\item.bin', ctx), true)
})
