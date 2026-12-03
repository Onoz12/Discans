import path from 'node:path'

type ProtectedPathContext = {
  systemRoot: string
  userData: string
  quarantineRoot: string
  userProfile: string
  programFiles: string[]
  programData: string
}

function normalizeWindowsPath(value: string): string {
  const normalized = path.win32.normalize(path.win32.resolve(value))
  const root = path.win32.parse(normalized).root
  return normalized.length > root.length ? normalized.replace(/\\+$/, '') : normalized
}

function pathsEqual(left: string, right: string): boolean {
  return normalizeWindowsPath(left).toLowerCase() === normalizeWindowsPath(right).toLowerCase()
}

function isWithinOrEqual(root: string, candidate: string): boolean {
  const normalizedRoot = normalizeWindowsPath(root).toLowerCase()
  const normalizedCandidate = normalizeWindowsPath(candidate).toLowerCase()
  const relative = path.win32.relative(normalizedRoot, normalizedCandidate)
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith('..\\') &&
      !path.win32.isAbsolute(relative))
  )
}

export function isProtectedPath(resolvedPath: string, ctx: ProtectedPathContext): boolean {
  const candidate = normalizeWindowsPath(resolvedPath)
  const driveRoot = path.win32.parse(candidate).root

  if (driveRoot && pathsEqual(candidate, driveRoot)) return true

  const protectedTrees = [
    ctx.systemRoot,
    ctx.userData,
    ctx.quarantineRoot,
    path.win32.join(driveRoot, '.discans-quarantine')
  ]
  if (protectedTrees.some((root) => isWithinOrEqual(root, candidate))) return true

  const protectedDirectories = [ctx.userProfile, ...ctx.programFiles, ctx.programData]
  return protectedDirectories.some((directory) => pathsEqual(directory, candidate))
}
