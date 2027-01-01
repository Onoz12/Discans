import { appendFile, realpath } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { mt } from './i18n.ts'

let discansTestScopeEnabled = true

export function setDiscansTestScopeEnabled(enabled: boolean): void {
  discansTestScopeEnabled = enabled
}

export function getDiscansTestRoot(): string | null {
  if (!discansTestScopeEnabled) return null
  const configuredRoot = process.env.DISCANS_TEST_ROOT?.trim()
  if (!configuredRoot) return null
  if (!path.isAbsolute(configuredRoot)) {
    throw new Error(mt('DISCANS_TEST_ROOT mutlak bir klasör yolu olmalıdır.'))
  }

  let root: string
  try {
    root = realpathSync(configuredRoot)
  } catch (error) {
    throw new Error(
      mt('DISCANS_TEST_ROOT klasörü doğrulanamadı: {error}', {
        error: error instanceof Error ? error.message : mt('Bilinmeyen dosya sistemi hatası.')
      })
    )
  }
  if (root === path.parse(root).root) {
    throw new Error(mt('DISCANS_TEST_ROOT bir sürücü veya dosya sistemi kökü olamaz.'))
  }
  return root
}

export function isWithinDiscansTestRoot(
  candidate: string,
  root = getDiscansTestRoot(),
  allowRoot = false
): boolean {
  if (!root) return true
  const relative = path.relative(root, path.resolve(candidate))
  return (
    (allowRoot && relative === '') ||
    (relative !== '' &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

export async function assertDiscansTestPath(
  candidate: string,
  description: string,
  root = getDiscansTestRoot(),
  allowRoot = false
): Promise<string> {
  if (!root) return path.resolve(candidate)
  if (!isWithinDiscansTestRoot(candidate, root, allowRoot)) {
    throw new Error(mt('{description} DISCANS_TEST_ROOT dışında olamaz.', { description }))
  }

  let resolved = path.resolve(candidate)
  try {
    resolved = await realpath(candidate)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
  if (!isWithinDiscansTestRoot(resolved, root, allowRoot)) {
    throw new Error(mt('{description} DISCANS_TEST_ROOT dışına yönlenemez.', { description }))
  }
  return resolved
}

export async function recordDiscansTestEvent(event: string): Promise<void> {
  const root = getDiscansTestRoot()
  if (!root) return
  await appendFile(path.join(root, '.discans-test-events.jsonl'), `${JSON.stringify({ event })}\n`, 'utf8')
}
