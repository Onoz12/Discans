import path from 'node:path'
import { mt } from './i18n.ts'

export interface ParsedUninstallCommand {
  executable: string
  args: string[]
}

function expandKnownEnvironmentVariables(value: string): string {
  const knownVariables: Record<string, string | undefined> = {
    systemroot: process.env.SystemRoot ?? 'C:\\Windows',
    programfiles: process.env.ProgramFiles,
    'programfiles(x86)': process.env['ProgramFiles(x86)'],
    localappdata: process.env.LOCALAPPDATA
  }
  return value.replace(/%([^%]+)%/g, (match, variable: string) => {
    const expanded = knownVariables[variable.toLocaleLowerCase('en-US')]
    return expanded ?? match
  })
}

function parseWindowsArguments(commandLine: string): string[] {
  const argumentsList: string[] = []
  let current = ''
  let quoted = false
  let index = 0

  while (index < commandLine.length) {
    if (!quoted && /\s/.test(commandLine[index])) {
      if (current.length > 0) {
        argumentsList.push(current)
        current = ''
      }
      index += 1
      continue
    }

    let slashCount = 0
    while (commandLine[index] === '\\') {
      slashCount += 1
      index += 1
    }

    if (commandLine[index] === '"') {
      current += '\\'.repeat(Math.floor(slashCount / 2))
      if (slashCount % 2 === 1) {
        current += '"'
      } else {
        quoted = !quoted
      }
      index += 1
      continue
    }

    current += '\\'.repeat(slashCount)
    if (index < commandLine.length) {
      current += commandLine[index]
      index += 1
    }
  }

  if (quoted) throw new Error(mt('Kaldırma komutundaki tırnaklar eşleşmiyor.'))
  if (current.length > 0) argumentsList.push(current)
  return argumentsList
}

export function parseUninstallCommand(command: string): ParsedUninstallCommand {
  const trimmed = command.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error(mt('Kaldırma komutu boş veya geçersiz.'))
  }

  let rawExecutable: string
  let rawArguments: string
  if (trimmed.startsWith('"')) {
    const closingQuote = trimmed.indexOf('"', 1)
    if (closingQuote < 2) throw new Error(mt('Kaldırma komutunun program yolu geçersiz.'))
    rawExecutable = trimmed.slice(1, closingQuote)
    rawArguments = trimmed.slice(closingQuote + 1).trim()
  } else {
    const match = trimmed.match(/^(.+?\.exe)(?:\s+([\s\S]*))?$/i)
    if (!match) {
      throw new Error(mt('Yalnızca doğrudan .exe kaldırma komutları destekleniyor.'))
    }
    rawExecutable = match[1]
    rawArguments = match[2] ?? ''
  }

  const executable = expandKnownEnvironmentVariables(rawExecutable)
  if (/[%&|<>^\r\n\0]/.test(executable) || !/\.exe$/i.test(executable)) {
    throw new Error(mt('Kaldırma programı yolu güvenli biçimde doğrulanamadı.'))
  }

  const isMsiExec = /^msiexec(?:\.exe)?$/i.test(executable)
  const executableName = path.win32.basename(executable).toLocaleLowerCase('en-US')
  if (
    [
      'cmd.exe',
      'powershell.exe',
      'pwsh.exe',
      'wscript.exe',
      'cscript.exe',
      'mshta.exe',
      'rundll32.exe',
      'regsvr32.exe'
    ].includes(executableName)
  ) {
    throw new Error(mt('Komut kabukları ve script başlatıcıları kaldırıcı olarak çalıştırılamaz.'))
  }
  if (!path.win32.isAbsolute(executable) && !isMsiExec) {
    throw new Error(mt('Kaldırma programının tam yolu kayıt defterinde bulunamadı.'))
  }

  const resolvedExecutable = isMsiExec
    ? path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'msiexec.exe')
    : executable
  return { executable: resolvedExecutable, args: parseWindowsArguments(rawArguments) }
}
