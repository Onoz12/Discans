import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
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

export async function getApplicationIconDataUrl(candidatePath: string): Promise<string | null> {
  if (process.platform !== 'win32' || !candidatePath.trim()) return null
  const key = getCandidateKey(candidatePath)
  if (iconCache.has(key)) return iconCache.get(key) ?? null

  try {
    const info = await lstat(candidatePath)
    if (!info.isFile()) {
      iconCache.set(key, null)
      return null
    }
  } catch {
    iconCache.set(key, null)
    return null
  }

  const extension = path.extname(candidatePath).toLocaleLowerCase('en-US')
  if (extension === '.ico') {
    const image = nativeImage.createFromPath(candidatePath)
    if (!image.isEmpty()) {
      const dataUrl = image.resize({ width: 64, height: 64, quality: 'good' }).toDataURL()
      iconCache.set(key, dataUrl)
      return dataUrl
    }
  }

  if (extension === '.exe') {
    const cacheRoot = getIconCacheRoot()
    await mkdir(cacheRoot, { recursive: true })
    const outputPath = path.join(cacheRoot, `${key}-${randomUUID()}.png`)
    if (await extractExeIcon(candidatePath, outputPath)) {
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
