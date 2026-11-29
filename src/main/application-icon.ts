import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app, nativeImage } from 'electron'

const execFileAsync = promisify(execFile)
const iconCache = new Map<string, string | null>()

function getIconCacheRoot(): string {
  try {
    return path.join(app.getPath('userData'), 'icons')
  } catch {
    return path.join(os.tmpdir(), 'discans-icons')
  }
}

function getCandidateKey(candidate: string): string {
  return createHash('sha256')
    .update(path.resolve(candidate).toLocaleLowerCase('en-US'))
    .digest('hex')
}

async function extractExeIcon(executablePath: string, outputPath: string): Promise<boolean> {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Drawing',
    '$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($args[0])',
    'if ($null -eq $icon) { exit 2 }',
    '$bitmap = $icon.ToBitmap()',
    '$bitmap.Save($args[1], [System.Drawing.Imaging.ImageFormat]::Png)',
    '$bitmap.Dispose()',
    '$icon.Dispose()'
  ].join('; ')
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script, executablePath, outputPath],
      { timeout: 10_000, windowsHide: true }
    )
    return true
  } catch {
    return false
  }
}

function normalizeCandidatePath(candidatePath: string): string {
  let normalized = candidatePath.trim().replace(/^["']|["']$/g, '')
  normalized = normalized.replace(/%([^%]+)%/g, (_match, variable: string) => {
    const value = process.env[variable] ?? process.env[variable.toUpperCase()]
    return value ?? _match
  })
  const iconIndex = /,-?\d+$/.exec(normalized)
  if (iconIndex) normalized = normalized.slice(0, iconIndex.index)
  return path.resolve(normalized)
}

async function resolveShortcutCandidate(candidatePath: string): Promise<string | null> {
  if (candidatePath.toLocaleLowerCase('en-US').endsWith('.lnk')) {
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$shell = New-Object -ComObject WScript.Shell',
      '$shortcut = $shell.CreateShortcut($args[0])',
      '[pscustomobject]@{ target=$shortcut.TargetPath; icon=$shortcut.IconLocation } | ConvertTo-Json -Compress'
    ].join('; ')
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script, candidatePath],
        { timeout: 10_000, windowsHide: true, maxBuffer: 1024 * 1024 }
      )
      const resolved = JSON.parse(stdout.trim()) as { target?: string; icon?: string }
      for (const candidate of [resolved.icon, resolved.target]) {
        if (!candidate?.trim()) continue
        const normalized = normalizeCandidatePath(candidate)
        try {
          if ((await lstat(normalized)).isFile()) return normalized
        } catch {
          // Try the next shortcut field.
        }
      }
    } catch {
      return null
    }
  }

  if (candidatePath.toLocaleLowerCase('en-US').endsWith('.url')) {
    try {
      const contents = await readFile(candidatePath, 'utf8')
      const match = /^IconFile=(.+)$/im.exec(contents)
      if (match) {
        const normalized = normalizeCandidatePath(match[1])
        if ((await lstat(normalized)).isFile()) return normalized
      }
    } catch {
      return null
    }
  }
  return null
}

export async function getApplicationIconDataUrl(candidatePath: string): Promise<string | null> {
  if (process.platform !== 'win32' || !candidatePath.trim()) return null
  let resolvedCandidate = normalizeCandidatePath(candidatePath)
  const key = getCandidateKey(resolvedCandidate)
  if (iconCache.has(key)) return iconCache.get(key) ?? null

  const extension = path.extname(resolvedCandidate).toLocaleLowerCase('en-US')
  if (extension === '.lnk' || extension === '.url') {
    const shortcutCandidate = await resolveShortcutCandidate(resolvedCandidate)
    if (!shortcutCandidate) {
      iconCache.set(key, null)
      return null
    }
    resolvedCandidate = shortcutCandidate
  }

  try {
    const info = await lstat(resolvedCandidate)
    if (!info.isFile()) {
      iconCache.set(key, null)
      return null
    }
  } catch {
    iconCache.set(key, null)
    return null
  }

  const resolvedExtension = path.extname(resolvedCandidate).toLocaleLowerCase('en-US')
  if (['.ico', '.png', '.jpg', '.jpeg', '.bmp'].includes(resolvedExtension)) {
    const image = nativeImage.createFromPath(resolvedCandidate)
    if (!image.isEmpty()) {
      const dataUrl = image.resize({ width: 64, height: 64, quality: 'good' }).toDataURL()
      iconCache.set(key, dataUrl)
      return dataUrl
    }
  }

  if (['.exe', '.dll', '.cpl'].includes(resolvedExtension)) {
    const nativeImageResult = nativeImage.createFromPath(resolvedCandidate)
    if (!nativeImageResult.isEmpty()) {
      const dataUrl = nativeImageResult.resize({ width: 64, height: 64, quality: 'good' }).toDataURL()
      iconCache.set(key, dataUrl)
      return dataUrl
    }
  }

  if (resolvedExtension === '.exe') {
    const cacheRoot = getIconCacheRoot()
    await mkdir(cacheRoot, { recursive: true })
    const outputPath = path.join(cacheRoot, `${key}.png`)
    if (await extractExeIcon(resolvedCandidate, outputPath)) {
      const image = nativeImage.createFromPath(outputPath)
      if (!image.isEmpty()) {
        const dataUrl = image.resize({ width: 64, height: 64, quality: 'good' }).toDataURL()
        iconCache.set(key, dataUrl)
        return dataUrl
      }
    }
  }

  iconCache.set(key, null)
  return null
}
