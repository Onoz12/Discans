import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const POWERSHELL_QUERY = `
$ErrorActionPreference = 'Stop'
$roots = @(
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
)
$records = [System.Collections.Generic.List[object]]::new()
$skipped = 0
foreach ($root in $roots) {
  $providerPath = "Registry::$root"
  if (-not (Test-Path -LiteralPath $providerPath)) { continue }
  try {
    $keys = Get-ChildItem -LiteralPath $providerPath -ErrorAction Stop
  } catch {
    $skipped++
    continue
  }
  foreach ($key in $keys) {
    try {
      $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop
      if ([string]::IsNullOrWhiteSpace([string]$item.DisplayName)) { continue }
      $records.Add([pscustomobject]@{
        RegistryPath = "$root\\$($key.PSChildName)"
        Name = [string]$item.DisplayName
        Publisher = [string]$item.Publisher
        Version = [string]$item.DisplayVersion
        InstallLocation = [string]$item.InstallLocation
        UninstallCommand = [string]$item.UninstallString
        EstimatedSizeKb = $item.EstimatedSize
      })
    } catch {
      $skipped++
    }
  }
}
[pscustomobject]@{ records = @($records); skippedCount = $skipped } |
  ConvertTo-Json -Depth 3 -Compress
`

const POWERSHELL_SOFTWARE_KEYS_QUERY = `
$ErrorActionPreference = 'Stop'
$roots = @(
  'HKEY_LOCAL_MACHINE\\SOFTWARE',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node',
  'HKEY_CURRENT_USER\\SOFTWARE',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node'
)
$paths = [System.Collections.Generic.List[string]]::new()
$skipped = 0
foreach ($root in $roots) {
  $providerPath = "Registry::$root"
  if (-not (Test-Path -LiteralPath $providerPath)) { continue }
  try {
    $keys = Get-ChildItem -LiteralPath $providerPath -ErrorAction Stop
  } catch {
    $skipped++
    continue
  }
  foreach ($key in $keys) {
    $paths.Add($key.Name)
    try {
      foreach ($child in (Get-ChildItem -LiteralPath $key.PSPath -ErrorAction Stop)) {
        $paths.Add($child.Name)
      }
    } catch {
      $skipped++
    }
  }
}
[pscustomobject]@{ paths = @($paths); skippedCount = $skipped } |
  ConvertTo-Json -Depth 3 -Compress
`

export interface RegistryApplicationRecord {
  RegistryPath: string
  Name: string
  Publisher: string
  Version: string
  InstallLocation: string
  UninstallCommand: string
  EstimatedSizeKb: number | string | null
}

export type InstalledSoftwareCategory = 'game' | 'desktop-application' | 'microsoft' | 'mod'

export function classifyInstalledSoftware(
  name: string,
  publisher: string,
  installLocation: string
): InstalledSoftwareCategory {
  const details = `${name} ${publisher} ${installLocation}`
  if (/(?:mod|modpack|overwolf|blitz|turkish patch|turkce yama|game patch)/i.test(details)) {
    return 'mod'
  }
  if (/(?:riot games|riot client|league of legends|valorant|legends of runeterra)/i.test(details)) {
    return 'game'
  }
  if (/(?:microsoft|windows|xbox|visual c\+\+|\.net framework)/i.test(details)) {
    return 'microsoft'
  }
  if (/(?:\bgame\b|\bgames\b|steamapps[\\/]common|epic games|gog galaxy[\\/]games|xboxgames)/i.test(details)) {
    return 'game'
  }
  return 'desktop-application'
}

interface RegistryQueryResult {
  records: RegistryApplicationRecord[] | RegistryApplicationRecord | null
  skippedCount: number
}

interface SoftwareKeysQueryResult {
  paths: string[] | string | null
  skippedCount: number
}

export async function queryInstalledRegistryApplications(): Promise<{
  records: RegistryApplicationRecord[]
  skippedCount: number
}> {
  if (process.platform !== 'win32') {
    throw new Error('Yüklü uygulama listesi yalnızca Windows üzerinde kullanılabilir.')
  }

  let stdout: string
  try {
    const result = await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POWERSHELL_QUERY],
      { timeout: 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    )
    stdout = result.stdout
  } catch (error) {
    const detail =
      error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : error instanceof Error
          ? error.message
          : 'Bilinmeyen bir hata oluştu.'
    throw new Error(`Kayıt defteri okunamadı: ${detail}`)
  }

  let parsed: RegistryQueryResult
  try {
    parsed = JSON.parse(stdout.trim()) as RegistryQueryResult
  } catch {
    throw new Error('Kayıt defteri tarama sonucu çözümlenemedi.')
  }

  const records = parsed.records
    ? Array.isArray(parsed.records)
      ? parsed.records
      : [parsed.records]
    : []
  return {
    records: records.filter(
      (record) => typeof record.Name === 'string' && typeof record.RegistryPath === 'string'
    ),
    skippedCount: Number(parsed.skippedCount) || 0
  }
}

export async function queryApplicationSoftwareKeys(): Promise<{
  paths: string[]
  skippedCount: number
}> {
  if (process.platform !== 'win32') {
    throw new Error('Kayıt defteri kalıntı taraması yalnızca Windows üzerinde kullanılabilir.')
  }

  let stdout: string
  try {
    const result = await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POWERSHELL_SOFTWARE_KEYS_QUERY],
      { timeout: 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    )
    stdout = result.stdout
  } catch (error) {
    const detail =
      error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : error instanceof Error
          ? error.message
          : 'Bilinmeyen bir hata oluştu.'
    throw new Error(`Uygulama kayıt izleri taranamadı: ${detail}`)
  }

  let parsed: SoftwareKeysQueryResult
  try {
    parsed = JSON.parse(stdout.trim()) as SoftwareKeysQueryResult
  } catch {
    throw new Error('Kayıt defteri kalıntı tarama sonucu çözümlenemedi.')
  }

  const paths = parsed.paths
    ? Array.isArray(parsed.paths)
      ? parsed.paths
      : [parsed.paths]
    : []
  return {
    paths: [...new Set(paths.filter((registryPath) => typeof registryPath === 'string'))],
    skippedCount: Number(parsed.skippedCount) || 0
  }
}
