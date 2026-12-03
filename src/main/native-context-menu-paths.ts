import path from 'node:path'

export interface KnownScanPaths {
  scanId: string
  paths: ReadonlySet<string>
}

export function normalizeWindowsPath(value: string): string {
  const resolved = path.win32.resolve(value)
  const root = path.win32.parse(resolved).root
  const withoutTrailingSeparators =
    resolved.length > root.length ? resolved.replace(/[\\]+$/, '') : resolved
  return withoutTrailingSeparators.toLocaleLowerCase('en-US')
}

export function isKnownScanPath(
  knownPaths: KnownScanPaths | undefined,
  scanId: string,
  value: string
): boolean {
  return Boolean(
    knownPaths &&
      knownPaths.scanId === scanId &&
      knownPaths.paths.has(normalizeWindowsPath(value))
  )
}
