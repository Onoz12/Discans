import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface ElevatedCleanupItemPlan {
  index: number
  source: string
  destination: string
  type: 'directory' | 'file'
}

export interface ElevatedCleanupRegistryPlan {
  index: number
  registryPath: string
  backupPath: string
}

export interface ElevatedRestoreItemPlan {
  index: number
  originalPath: string
  quarantinePath: string
  type: 'directory' | 'file'
}

export interface ElevatedRestoreRegistryPlan {
  index: number
  registryPath: string
  backupPath: string
}

export interface ElevatedRunEntry {
  index: number
  success: boolean
  error?: string
}

export interface ElevatedRunResult {
  items: ElevatedRunEntry[]
  registry: ElevatedRunEntry[]
}

interface ElevatedRunPayload {
  resultPath: string
  items: Array<Record<string, unknown>>
  registry: Array<Record<string, unknown>>
}

let elevationCheck: Promise<boolean> | null = null

export async function isProcessElevated(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  if (!elevationCheck) {
    elevationCheck = (async () => {
      try {
        const whoami = path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'whoami.exe'
        )
        const { stdout } = await execFileAsync(whoami, ['/groups', '/fo', 'csv', '/nh'], {
          timeout: 8000,
          windowsHide: true
        })
        return /"S-1-16-(12288|16384)"/i.test(stdout)
      } catch {
        return false
      }
    })()
  }
  return elevationCheck
}

export function pathNeedsElevation(targetPath: string): boolean {
  if (process.platform !== 'win32' || !targetPath) return false
  const normalized = path.win32
    .resolve(targetPath)
    .toLocaleLowerCase('en-US')
    .replace(/\\+$/, '')
  const systemDrive = (process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '')
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramW6432,
    process.env.ProgramData,
    process.env.SystemRoot,
    `${systemDrive}\\Program Files`,
    `${systemDrive}\\Program Files (x86)`,
    `${systemDrive}\\ProgramData`,
    `${systemDrive}\\Windows`
  ]
  for (const root of roots) {
    if (!root) continue
    const normalizedRoot = path.win32
      .resolve(root)
      .toLocaleLowerCase('en-US')
      .replace(/\\+$/, '')
    if (normalized === normalizedRoot || normalized.startsWith(`${normalizedRoot}\\`)) {
      return true
    }
  }
  return false
}

export function registryPathNeedsElevation(registryPath: string): boolean {
  return /^(hkey_local_machine|hklm)(\\|$)/i.test(registryPath.trim())
}

export function describeFileOperationError(message: string): string {
  const trimmed = message.trim()
  if (!trimmed) return 'Bilinmeyen bir hata oluştu.'
  if (
    /EPERM|EACCES|access is denied|erişim reddedildi|erişim engellendi|not permitted|izin verilmedi/i.test(
      trimmed
    )
  ) {
    return 'Erişim reddedildi. Öğe başka bir uygulama tarafından kullanılıyor veya yönetici izni gerekiyor.'
  }
  if (/EBUSY|being used|kullanımda|kilitli/i.test(trimmed)) {
    return 'Öğe şu anda kullanımda. İlgili uygulamayı kapatıp yeniden deneyin.'
  }
  if (/ENOENT|could not find|bulunamadı|does not exist/i.test(trimmed)) {
    return 'Öğe artık bulunamadı.'
  }
  return trimmed.length > 240 ? `${trimmed.slice(0, 240)}…` : trimmed
}

const POWERSHELL_HELPERS = [
  'function Ensure-ParentDirectory([string]$TargetPath) {',
  '  $parent = Split-Path -Parent $TargetPath',
  '  if ($parent -and -not (Test-Path -LiteralPath $parent)) {',
  '    [System.IO.Directory]::CreateDirectory($parent) | Out-Null',
  '  }',
  '}',
  'function Get-PathSize([string]$TargetPath) {',
  '  $item = Get-Item -LiteralPath $TargetPath -Force',
  '  if (-not $item.PSIsContainer) { return [long]$item.Length }',
  '  $total = [long]0',
  '  foreach ($child in Get-ChildItem -LiteralPath $TargetPath -Force -Recurse -ErrorAction Stop) {',
  '    if (-not $child.PSIsContainer) { $total += [long]$child.Length }',
  '  }',
  '  return $total',
  '}',
  'function Move-Entry([string]$Source, [string]$Destination, [string]$Type) {',
  '  Ensure-ParentDirectory $Destination',
  '  if (Test-Path -LiteralPath $Destination) { throw ("Hedef konum zaten dolu: " + $Destination) }',
  '  $info = Get-Item -LiteralPath $Source -Force',
  '  if (($info.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Bağlantılı öğe güvenlik nedeniyle taşınmadı." }',
  '  if ($Type -eq "directory" -and -not $info.PSIsContainer) { throw "Öğe türü değişti." }',
  '  if ($Type -eq "file" -and $info.PSIsContainer) { throw "Öğe türü değişti." }',
  '  try {',
  '    if ($info.PSIsContainer) { [System.IO.Directory]::Move($Source, $Destination) }',
  '    else { [System.IO.File]::Move($Source, $Destination) }',
  '  } catch {',
  '    try {',
  '      $sourceSize = Get-PathSize $Source',
  '      if ($info.PSIsContainer) {',
  '        [System.IO.Directory]::CreateDirectory($Destination) | Out-Null',
  '        Copy-Item -Path (Join-Path $Source "*") -Destination $Destination -Recurse -Force -ErrorAction Stop',
  '      } else {',
  '        [System.IO.File]::Copy($Source, $Destination, $false)',
  '      }',
  '      $destinationSize = Get-PathSize $Destination',
  '      if ($sourceSize -ne $destinationSize) { throw "Kopyalama boyut doğrulaması başarısız." }',
  '      Remove-Item -LiteralPath $Source -Recurse -Force -ErrorAction Stop',
  '    } catch {',
  '      if (Test-Path -LiteralPath $Destination) {',
  '        try { Remove-Item -LiteralPath $Destination -Recurse -Force -ErrorAction SilentlyContinue } catch {}',
  '      }',
  '      throw',
  '    }',
  '  }',
  '}',
  'function Invoke-Reg([string[]]$Arguments) {',
  '  $previous = $ErrorActionPreference',
  '  $ErrorActionPreference = "Continue"',
  '  try {',
  '    & reg.exe @Arguments 2>$null | Out-Null',
  '    return $LASTEXITCODE',
  '  } finally {',
  '    $ErrorActionPreference = $previous',
  '  }',
  '}',
  'function Write-Result([string]$ResultPath, $Result) {',
  '  $json = $Result | ConvertTo-Json -Depth 6 -Compress',
  '  [System.IO.File]::WriteAllText($ResultPath, $json, (New-Object System.Text.UTF8Encoding($false)))',
  '}'
]

const CLEANUP_SCRIPT = [
  'param([Parameter(Mandatory=$true)][string]$ConfigPath)',
  '$ErrorActionPreference = "Stop"',
  '$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$result = @{ items = @(); registry = @() }',
  ...POWERSHELL_HELPERS,
  'foreach ($item in $config.items) {',
  '  $entry = @{ index = [int]$item.index; success = $false; error = "" }',
  '  try {',
  '    if (-not (Test-Path -LiteralPath $item.source)) { throw "Öğe artık bulunamadı." }',
  '    Move-Entry $item.source $item.destination $item.type',
  '    $entry.success = $true',
  '  } catch {',
  '    $entry.error = $_.Exception.Message',
  '  }',
  '  $result.items += $entry',
  '}',
  'foreach ($reg in $config.registry) {',
  '  $entry = @{ index = [int]$reg.index; success = $false; error = "" }',
  '  try {',
  '    Ensure-ParentDirectory $reg.backupPath',
  '    $exportExit = Invoke-Reg @("export", $reg.registryPath, $reg.backupPath, "/y")',
  '    if ($exportExit -ne 0) { throw "Kayıt defteri yedeği oluşturulamadı." }',
  '    if (-not (Test-Path -LiteralPath $reg.backupPath)) { throw "Kayıt defteri yedeği bulunamadı." }',
  '    $deleteExit = Invoke-Reg @("delete", $reg.registryPath, "/f")',
  '    if ($deleteExit -ne 0) { throw "Kayıt defteri girdisi silinemedi." }',
  '    $entry.success = $true',
  '  } catch {',
  '    $entry.error = $_.Exception.Message',
  '    if (Test-Path -LiteralPath $reg.backupPath) {',
  '      try { Remove-Item -LiteralPath $reg.backupPath -Force -ErrorAction SilentlyContinue } catch {}',
  '    }',
  '  }',
  '  $result.registry += $entry',
  '}',
  'Write-Result $config.resultPath $result',
  'exit 0'
].join('\n')

const RESTORE_SCRIPT = [
  'param([Parameter(Mandatory=$true)][string]$ConfigPath)',
  '$ErrorActionPreference = "Stop"',
  '$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$result = @{ items = @(); registry = @() }',
  ...POWERSHELL_HELPERS,
  'foreach ($item in $config.items) {',
  '  $entry = @{ index = [int]$item.index; success = $false; error = "" }',
  '  try {',
  '    $quarantineExists = Test-Path -LiteralPath $item.quarantinePath',
  '    $originalExists = Test-Path -LiteralPath $item.originalPath',
  '    if (-not $quarantineExists) {',
  '      if ($originalExists) { $entry.success = $true }',
  '      else { throw "Karantinadaki öğe bulunamadı." }',
  '    } else {',
  '      if ($originalExists) { throw ("Orijinal konum tekrar dolu: " + $item.originalPath) }',
  '      Move-Entry $item.quarantinePath $item.originalPath $item.type',
  '      $entry.success = $true',
  '    }',
  '  } catch {',
  '    $entry.error = $_.Exception.Message',
  '  }',
  '  $result.items += $entry',
  '}',
  'foreach ($reg in $config.registry) {',
  '  $entry = @{ index = [int]$reg.index; success = $false; error = "" }',
  '  try {',
  '    $queryExit = Invoke-Reg @("query", $reg.registryPath)',
  '    if ($queryExit -eq 0) { throw "Kayıt girdisi zaten mevcut; yedek karantinada korundu." }',
  '    if (-not (Test-Path -LiteralPath $reg.backupPath)) { throw "Kayıt defteri yedeği karantinada bulunamadı." }',
  '    $importExit = Invoke-Reg @("import", $reg.backupPath)',
  '    if ($importExit -ne 0) { throw "Kayıt defteri girdisi geri yüklenemedi." }',
  '    $entry.success = $true',
  '  } catch {',
  '    $entry.error = $_.Exception.Message',
  '  }',
  '  $result.registry += $entry',
  '}',
  'Write-Result $config.resultPath $result',
  'exit 0'
].join('\n')

function buildLauncherScript(scriptPath: string, configPath: string): string {
  return [
    'try {',
    `  $argLine = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${scriptPath}" "${configPath}"'`,
    "  $process = Start-Process -FilePath 'powershell.exe' -ArgumentList $argLine -Verb RunAs -Wait -PassThru -WindowStyle Hidden",
    '  exit $process.ExitCode',
    '} catch {',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  exit 1223',
    '}'
  ].join('\n')
}

function parseRunResult(raw: string): ElevatedRunResult {
  const parsed = JSON.parse(raw) as Partial<ElevatedRunResult>
  const normalize = (entries: unknown): ElevatedRunEntry[] =>
    Array.isArray(entries)
      ? entries
          .filter(
            (entry): entry is ElevatedRunEntry =>
              Boolean(entry) &&
              typeof entry === 'object' &&
              typeof (entry as { index?: unknown }).index === 'number' &&
              typeof (entry as { success?: unknown }).success === 'boolean'
          )
          .map((entry) => ({
            index: entry.index,
            success: entry.success,
            ...(typeof entry.error === 'string' && entry.error ? { error: entry.error } : {})
          }))
      : []
  return { items: normalize(parsed.items), registry: normalize(parsed.registry) }
}

async function runElevatedScript(
  script: string,
  payload: ElevatedRunPayload,
  elevate = true
): Promise<ElevatedRunResult> {
  const workDirectory = await mkdtemp(path.join(os.tmpdir(), 'discans-elevate-'))
  const scriptPath = path.join(workDirectory, 'operation.ps1')
  const configPath = path.join(workDirectory, 'config.json')
  const launcherPath = path.join(workDirectory, 'launch.ps1')
  try {
    await writeFile(scriptPath, `\uFEFF${script}`, 'utf8')
    await writeFile(configPath, JSON.stringify(payload), 'utf8')
    await writeFile(launcherPath, `\uFEFF${buildLauncherScript(scriptPath, configPath)}`, 'utf8')
    try {
      await execFileAsync(
        'powershell.exe',
        elevate
          ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcherPath]
          : [
              '-NoProfile',
              '-NonInteractive',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              scriptPath,
              configPath
            ],
        { timeout: 180_000, windowsHide: true }
      )
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
      const stderr =
        error && typeof error === 'object' && 'stderr' in error
          ? String((error as { stderr?: unknown }).stderr ?? '')
          : ''
      if (
        code === 1223 ||
        /1223|canceled by the user|cancelled by the user|iptal edildi/i.test(stderr)
      ) {
        throw new Error('Yönetici izni verilmedi. Hiçbir öğe değiştirilmedi.')
      }
      const detail = stderr.trim() || (error instanceof Error ? error.message : 'Bilinmeyen hata.')
      throw new Error(`Yönetici işlemi başlatılamadı: ${detail.slice(0, 240)}`)
    }
    const raw = await readFile(payload.resultPath, 'utf8')
    return parseRunResult(raw)
  } finally {
    await rm(workDirectory, { recursive: true, force: true })
  }
}

export async function runElevatedCleanup(
  items: ElevatedCleanupItemPlan[],
  registry: ElevatedCleanupRegistryPlan[],
  resultPath: string,
  elevate = true
): Promise<ElevatedRunResult> {
  return runElevatedScript(
    CLEANUP_SCRIPT,
    {
      resultPath,
      items: items as unknown as Array<Record<string, unknown>>,
      registry: registry as unknown as Array<Record<string, unknown>>
    },
    elevate
  )
}

export async function runElevatedRestore(
  items: ElevatedRestoreItemPlan[],
  registry: ElevatedRestoreRegistryPlan[],
  resultPath: string,
  elevate = true
): Promise<ElevatedRunResult> {
  return runElevatedScript(
    RESTORE_SCRIPT,
    {
      resultPath,
      items: items as unknown as Array<Record<string, unknown>>,
      registry: registry as unknown as Array<Record<string, unknown>>
    },
    elevate
  )
}
