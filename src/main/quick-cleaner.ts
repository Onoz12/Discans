const TEMP_EXTENSIONS = new Set(['.tmp', '.temp', '.bak', '.old', '.dmp'])
const TEMP_DIRECTORY_NAMES = new Set([
  'temp',
  'tmp',
  'cache',
  '.cache',
  'temporary',
  'temporary internet files'
])

export function isTemporaryFilePath(relativePath: string): boolean {
  const segments = relativePath
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((segment) => segment.toLocaleLowerCase('en-US'))
  if (segments.length === 0) return false
  const name = segments[segments.length - 1] ?? ''
  if (segments.slice(0, -1).some((segment) => TEMP_DIRECTORY_NAMES.has(segment))) return true
  if (name.startsWith('~$') || name.endsWith('~')) return true
  const dotIndex = name.lastIndexOf('.')
  if (dotIndex < 0) return false
  return TEMP_EXTENSIONS.has(name.slice(dotIndex))
}
