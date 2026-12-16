import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app, nativeImage, type NativeImage } from 'electron'

const execFileAsync = promisify(execFile)
const iconCache = new Map<string, string | null>()

const EXTRACTION_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Drawing',
  'if (-not ("DiscansNativeIcon" -as [type])) {',
  'Add-Type -TypeDefinition @\'',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class DiscansNativeIcon {',
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
  '  public static extern int SHDefExtractIcon(string pszIconFile, int iIndex, uint uFlags, out IntPtr phiconLarge, out IntPtr phiconSmall, uint nIconSize);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool DestroyIcon(IntPtr hIcon);',
  '}',
  '\'@',
  '}',
  '$source = $env:DISCANS_ICON_SOURCE',
  '$output = $env:DISCANS_ICON_OUTPUT',
  '$index = 0',
  'if ($env:DISCANS_ICON_INDEX) { [void][int]::TryParse($env:DISCANS_ICON_INDEX, [ref]$index) }',
  '$large = [IntPtr]::Zero',
  '$small = [IntPtr]::Zero',
  '$hr = [DiscansNativeIcon]::SHDefExtractIcon($source, $index, 0, [ref]$large, [ref]$small, [uint32]4194560)',
  'if ($small -ne [IntPtr]::Zero) { [void][DiscansNativeIcon]::DestroyIcon($small) }',
  'if ($hr -ge 0 -and $large -ne [IntPtr]::Zero) {',
  '  $icon = [System.Drawing.Icon]::FromHandle($large)',
  '  $bitmap = $icon.ToBitmap()',
  '  $bitmap.Save($output, [System.Drawing.Imaging.ImageFormat]::Png)',
  '  $bitmap.Dispose()',
  '  [void][DiscansNativeIcon]::DestroyIcon($large)',
  '  exit 0',
  '}',
  '$fallback = [System.Drawing.Icon]::ExtractAssociatedIcon($source)',
  'if ($null -eq $fallback) { exit 2 }',
  '$fallbackBitmap = $fallback.ToBitmap()',
  '$fallbackBitmap.Save($output, [System.Drawing.Imaging.ImageFormat]::Png)',
  '$fallbackBitmap.Dispose()',
  '$fallback.Dispose()',
  'exit 0'
].join('\n')

function getIconCacheRoot(): string {
  try {
    return path.join(app.getPath('userData'), 'icons')
  } catch {
    return path.join(os.tmpdir(), 'discans-icons')
  }
}

function getCandidateKey(filePath: string, iconIndex: number): string {
  return createHash('sha256')
    .update(`${path.resolve(filePath).toLocaleLowerCase('en-US')},${iconIndex}`)
    .digest('hex')
}

function expandEnvironmentVariables(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, variable: string) => {
    const resolved = process.env[variable] ?? process.env[variable.toUpperCase()]
    return resolved ?? match
  })
}

function parseIconCandidate(
  candidatePath: string
): { filePath: string; iconIndex: number } | null {
  let normalized = candidatePath.trim().replace(/^["']|["']$/g, '')
  if (!normalized) return null
  normalized = expandEnvironmentVariables(normalized)
  let iconIndex = 0
  const indexMatch = /^(.*?),\s*(-?\d+)\s*$/.exec(normalized)
  if (indexMatch && indexMatch[1].trim()) {
    normalized = indexMatch[1]
    const parsedIndex = Number.parseInt(indexMatch[2], 10)
    if (Number.isFinite(parsedIndex)) iconIndex = parsedIndex
  }
  if (!normalized.trim()) return null
  return { filePath: path.resolve(normalized), iconIndex }
}

function toDataUrl(image: NativeImage): string | null {
  if (image.isEmpty()) return null
  const width = image.getSize().width
  if (width >= 128) return image.resize({ width: 128, quality: 'good' }).toDataURL()
  return image.toDataURL()
}

async function extractFileIcon(
  filePath: string,
  iconIndex: number,
  outputPath: string
): Promise<boolean> {
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', EXTRACTION_SCRIPT],
      {
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          DISCANS_ICON_SOURCE: filePath,
          DISCANS_ICON_OUTPUT: outputPath,
          DISCANS_ICON_INDEX: String(iconIndex)
        }
      }
    )
    return true
  } catch {
    return false
  }
}

async function resolveLnkCandidate(
  shortcutPath: string
): Promise<{ filePath: string; iconIndex: number } | null> {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$shell = New-Object -ComObject WScript.Shell',
    '$shortcut = $shell.CreateShortcut($env:DISCANS_SHORTCUT_PATH)',
    '[pscustomobject]@{ target=$shortcut.TargetPath; icon=$shortcut.IconLocation } | ConvertTo-Json -Compress'
  ].join('; ')
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        script
      ],
      {
        timeout: 10_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, DISCANS_SHORTCUT_PATH: shortcutPath }
      }
    )
    const text = stdout.trim()
    if (!text) return null
    const resolved = JSON.parse(text) as { target?: string; icon?: string }
    for (const candidate of [resolved.icon, resolved.target]) {
      if (!candidate?.trim()) continue
      const parsed = parseIconCandidate(candidate)
      if (!parsed) continue
      try {
        if ((await lstat(parsed.filePath)).isFile()) return parsed
      } catch {
        // Try the next shortcut field.
      }
    }
  } catch {
    return null
  }
  return null
}

async function resolveShortcutCandidate(
  candidatePath: string
): Promise<{ filePath: string; iconIndex: number } | null> {
  if (candidatePath.toLocaleLowerCase('en-US').endsWith('.lnk')) {
    return resolveLnkCandidate(candidatePath)
  }

  if (candidatePath.toLocaleLowerCase('en-US').endsWith('.url')) {
    try {
      const contents = await readFile(candidatePath, 'utf8')
      const match = /^IconFile=(.+)$/im.exec(contents)
      if (match) {
        const parsed = parseIconCandidate(match[1])
        if (parsed) {
          try {
            if ((await lstat(parsed.filePath)).isFile()) return parsed
          } catch {
            // Fall through to the default shortcut icon.
          }
        }
      }
    } catch {
      return null
    }
  }
  return null
}

async function getShellFileIcon(filePath: string): Promise<string | null> {
  try {
    const image = await app.getFileIcon(filePath, { size: 'large' })
    return toDataUrl(image)
  } catch {
    return null
  }
}

async function getCachedExtractedIcon(
  filePath: string,
  iconIndex: number,
  outputPath: string
): Promise<string | null> {
  try {
    const [cacheInfo, sourceInfo] = await Promise.all([lstat(outputPath), lstat(filePath)])
    if (!cacheInfo.isFile() || cacheInfo.size === 0) return null
    if (cacheInfo.mtimeMs + 1000 < sourceInfo.mtimeMs) return null
    const image = nativeImage.createFromPath(outputPath)
    return toDataUrl(image)
  } catch {
    return null
  }
}

export async function getApplicationIconDataUrl(candidatePath: string): Promise<string | null> {
  if (process.platform !== 'win32' || !candidatePath.trim()) return null
  const initial = parseIconCandidate(candidatePath)
  if (!initial) return null
  const initialKey = getCandidateKey(initial.filePath, initial.iconIndex)
  if (iconCache.has(initialKey)) return iconCache.get(initialKey) ?? null

  let target = initial
  const extension = path.extname(initial.filePath).toLocaleLowerCase('en-US')
  if (extension === '.lnk' || extension === '.url') {
    const shortcutCandidate = await resolveShortcutCandidate(initial.filePath)
    if (shortcutCandidate) {
      target = shortcutCandidate
    } else {
      const fallback = await getShellFileIcon(initial.filePath)
      iconCache.set(initialKey, fallback)
      return fallback
    }
  }

  const key = getCandidateKey(target.filePath, target.iconIndex)
  if (iconCache.has(key)) {
    const cached = iconCache.get(key) ?? null
    iconCache.set(initialKey, cached)
    return cached
  }

  try {
    const info = await lstat(target.filePath)
    if (!info.isFile()) {
      iconCache.set(initialKey, null)
      iconCache.set(key, null)
      return null
    }
  } catch {
    iconCache.set(initialKey, null)
    iconCache.set(key, null)
    return null
  }

  const resolvedExtension = path.extname(target.filePath).toLocaleLowerCase('en-US')
  let dataUrl: string | null = null

  if (['.ico', '.png', '.jpg', '.jpeg', '.bmp'].includes(resolvedExtension)) {
    dataUrl = toDataUrl(nativeImage.createFromPath(target.filePath))
  }

  if (!dataUrl && ['.exe', '.dll', '.cpl'].includes(resolvedExtension)) {
    try {
      const cacheRoot = getIconCacheRoot()
      await mkdir(cacheRoot, { recursive: true })
      const outputPath = path.join(cacheRoot, `${key}.png`)
      dataUrl = await getCachedExtractedIcon(target.filePath, target.iconIndex, outputPath)
      if (!dataUrl) {
        if (await extractFileIcon(target.filePath, target.iconIndex, outputPath)) {
          dataUrl = toDataUrl(nativeImage.createFromPath(outputPath))
        }
      }
    } catch {
      dataUrl = null
    }
  }

  if (!dataUrl) {
    dataUrl = await getShellFileIcon(target.filePath)
  }

  iconCache.set(key, dataUrl)
  iconCache.set(initialKey, dataUrl)
  return dataUrl
}
