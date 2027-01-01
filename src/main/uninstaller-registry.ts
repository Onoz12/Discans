import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { parseUninstallCommand } from './uninstaller-command.ts'
import { getDiscansTestRoot } from './discans-test-scope.ts'
import {
  queryTestApplicationSoftwareKeys,
  queryTestInstalledApplications
} from './test-installed-applications-provider.ts'
import { mt } from './i18n.ts'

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
        DisplayIcon = [string]$item.DisplayIcon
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
$uninstallRoots = @(
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKEY_CURRENT_USER\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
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
foreach ($root in $uninstallRoots) {
  $providerPath = "Registry::$root"
  if (-not (Test-Path -LiteralPath $providerPath)) { continue }
  try {
    foreach ($key in (Get-ChildItem -LiteralPath $providerPath -ErrorAction Stop)) {
      $paths.Add($key.Name)
    }
  } catch {
    $skipped++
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
  DisplayIcon?: string
  EstimatedSizeKb: number | string | null
}

export async function hasRegistryInstallation(record: RegistryApplicationRecord): Promise<boolean> {
  const installLocation = record.InstallLocation?.trim().replace(
    /%([^%]+)%/g,
    (_match, variable: string) => process.env[variable] ?? process.env[variable.toUpperCase()] ?? _match
  )
  if (installLocation) {
    try {
      return (await stat(installLocation)).isDirectory()
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      return code !== 'ENOENT' && code !== 'ENOTDIR'
    }
  }

  if (record.UninstallCommand?.trim()) {
    try {
      const command = parseUninstallCommand(record.UninstallCommand)
      return (await stat(command.executable)).isFile()
    } catch {
      // Check the display icon before treating an empty install location as stale.
    }
  }
  const iconPath = (record.DisplayIcon ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/,\s*-?\d+$/, '')
    .replace(
      /%([^%]+)%/g,
      (_match, variable: string) => process.env[variable] ?? process.env[variable.toUpperCase()] ?? _match
    )
  if (iconPath) {
    try {
      return (await stat(iconPath)).isFile()
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      return code !== 'ENOENT' && code !== 'ENOTDIR'
    }
  }
  return false
}

export type InstalledSoftwareCategory =
  | 'game'
  | 'desktop-application'
  | 'microsoft'
  | 'mod'
  | 'developer'

const DEVELOPER_APP_PATTERN =
  /\b(?:t3\s*code|t3code|dusk\s*bot|duskbot|grok\s*bot|grokbot|grok\s*build|grok-cli|claude\s*code|anthropic\s*claude|openai\s*codex|codex\s*cli|gemini\s*cli|antigravity|cursor|windsurf|codeium|opencode|goose\s*code|openclaw|clawdbot|aider|cline|roo\s*code|continue\.dev|kiro|trae|ollama|lm\s*studio|anythingllm|visual studio code|vs\s*code|android studio|intellij|pycharm|webstorm|phpstorm|goland|clion|rider|datagrip|jetbrains|sublime text|neovim|eclipse|netbeans|zed\s*editor|github desktop|gitkraken|node\.js|nodejs|nvm|fnm|volta|bun|deno|python|miniconda|anaconda|rustup|golang|openjdk|temurin|corretto|zulu\s*jdk|gradle|maven|android sdk|flutter|dart\s*sdk|docker desktop|podman|postman|insomnia|bruno|dbeaver|pgadmin|mongodb compass|cmake|llvm|msys2|unity hub|unreal engine|godot)\b/i

const VISUAL_STUDIO_IDE_PATTERN =
  /\bvisual studio\b(?!.*\b(?:redistributable|c\+\+|tools for office|shell isolated|remote tools)\b)/i

const BLOCK_GOOSE_PATTERN = /\bblock\b.*\bgoose\b|\bgoose\b.*\bblock\b/i

export function classifyInstalledSoftware(
  name: string,
  publisher: string,
  installLocation: string
): InstalledSoftwareCategory {
  const identity = `${name} ${publisher}`
  if (
    /\b(?:overwolf|blitz|mobalytics|arctracker|vortex|r2modman|thunderstore|curseforge|mod organizer|nexus mod manager)\b/i.test(
      identity
    )
  ) {
    return 'mod'
  }
  if (
    DEVELOPER_APP_PATTERN.test(identity) ||
    BLOCK_GOOSE_PATTERN.test(identity) ||
    (VISUAL_STUDIO_IDE_PATTERN.test(name) && !/visual c\+\+/i.test(name)) ||
    /[\\/](?:t3code|dusk\s*bot|duskbot|grokbot|cursor|windsurf|antigravity|android\s*studio|jetbrains|microsoft vs code|programs[\\/]git|nodejs|docker)[\\/]?/i.test(
      installLocation
    )
  ) {
    return 'developer'
  }
  if (/(?:microsoft|windows|xbox|visual c\+\+|\.net framework)/i.test(identity)) {
    return 'microsoft'
  }
  if (
    /(?:riot games|riot client|league of legends|valorant|legends of runeterra)/i.test(identity)
  ) {
    return 'game'
  }
  if (
    /(?:\bgame\b|\bgames\b|steamapps[\\/]common|epic games|gog galaxy[\\/]games|xboxgames)/i.test(
      `${identity} ${installLocation}`
    )
  ) {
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
  if (getDiscansTestRoot()) return queryTestInstalledApplications()
  if (process.platform !== 'win32') {
    throw new Error(mt('Yüklü uygulama listesi yalnızca Windows üzerinde kullanılabilir.'))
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
          : mt('Bilinmeyen bir hata oluştu.')
    throw new Error(mt('Kayıt defteri okunamadı: {detail}', { detail }))
  }

  let parsed: RegistryQueryResult
  try {
    parsed = JSON.parse(stdout.trim()) as RegistryQueryResult
  } catch {
    throw new Error(mt('Kayıt defteri tarama sonucu çözümlenemedi.'))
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
  if (getDiscansTestRoot()) return queryTestApplicationSoftwareKeys()
  if (process.platform !== 'win32') {
    throw new Error(mt('Kayıt defteri kalıntı taraması yalnızca Windows üzerinde kullanılabilir.'))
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
          : mt('Bilinmeyen bir hata oluştu.')
    throw new Error(mt('Uygulama kayıt izleri taranamadı: {detail}', { detail }))
  }

  let parsed: SoftwareKeysQueryResult
  try {
    parsed = JSON.parse(stdout.trim()) as SoftwareKeysQueryResult
  } catch {
    throw new Error(mt('Kayıt defteri kalıntı tarama sonucu çözümlenemedi.'))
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
