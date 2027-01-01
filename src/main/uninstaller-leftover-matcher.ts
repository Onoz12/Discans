import path from 'node:path'
import type { CandidateConfidence, InstalledApplication } from '../shared/uninstaller'
import { mt } from './i18n.ts'

type ApplicationIdentity = Pick<InstalledApplication, 'name' | 'publisher' | 'installLocation'>

export interface DirectoryMatch {
  confidence: Exclude<CandidateConfidence, 'low'>
  rule: string
  matchedTerm: string
}

const SHARED_VENDOR_FOLDERS = new Map<string, string[]>([
  ['nvidia', ['nvidia', 'nvidiacorporation']],
  ['amd', ['amd', 'amdsoftware', 'advancedmicrodevices']],
  ['intel', ['intel']],
  [
    'microsoft',
    [
      'microsoft',
      'microsoftcorporation',
      'microsoftshared',
      'microsoftoffice',
      'microsoftsdk',
      'windows',
      'windowskits',
      'xbox'
    ]
  ],
  ['realtek', ['realtek', 'realteksemiconductor']],
  ['corsair', ['corsair']],
  ['logitech', ['logitech']],
  ['razer', ['razer']],
  ['maxon', ['maxon', 'maxoncomputer', 'maxoncinema4d', 'maxonredgiant', 'redgiant']],
  [
    'adobe',
    [
      'adobe',
      'adobecommon',
      'adobecommonfiles',
      'adobegcclient',
      'adobearm',
      'adobecreativecloud'
    ]
  ]
])

const ALWAYS_EXCLUDED_FOLDERS = new Set([
  'directx',
  'microsoftdirectx',
  'directxsetup',
  'visualc',
  'visualcpp',
  'microsoftvisualc',
  'visualcredist',
  'visualcppredistributable',
  'microsoftvisualcppredistributable',
  'net',
  'dotnet',
  'microsoftnet',
  'netframework',
  'dotnetframework',
  'microsoftnetframework',
  'dotnetcore',
  'drivers',
  'driverstore',
  'driverdata',
  'system',
  'system32',
  'syswow64',
  'winsxs',
  'catroot',
  'catroot2',
  'spool',
  'spooldrivers',
  'commonfiles',
  'commonfilesmicrosoftshared',
  'windowskits',
  'windowsapps',
  'programdata',
  'programfiles',
  'programfilesx86',
  'windows',
  'game',
  'games',
  'launcher',
  'software'
])

function normalizeName(value: string): string {
  return value.toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]/gu, '')
}

function selectedPublisherIsVendor(publisher: string, vendor: string): boolean {
  const normalizedPublisher = normalizeName(publisher)
  return SHARED_VENDOR_FOLDERS.get(vendor)?.some((name) => {
    const publisherAlias = normalizeName(name)
    return normalizedPublisher === publisherAlias || normalizedPublisher.startsWith(publisherAlias)
  }) ?? false
}

function getApplicationTerms(application: ApplicationIdentity): Array<{
  term: string
  confidence: DirectoryMatch['confidence']
  rule: string
}> {
  const terms: Array<{
    term: string
    confidence: DirectoryMatch['confidence']
    rule: string
  }> = [{ term: application.name, confidence: 'high', rule: mt('Uygulama adıyla tam eşleşme') }]

  const installFolder = application.installLocation
    ? path.win32.basename(application.installLocation.replace(/[\\/]+$/, ''))
    : ''
  if (installFolder) {
    terms.push({
      term: installFolder,
      confidence: 'medium',
      rule: mt('Kurulum klasörü adıyla tam eşleşme')
    })
  }
  if (application.publisher) {
    terms.push({
      term: `${application.publisher} ${application.name}`,
      confidence: 'medium',
      rule: mt('Yayıncı ve ürün adıyla tam eşleşme')
    })
  }
  return terms
}

export function matchLeftoverDirectory(
  folderName: string,
  application: ApplicationIdentity,
  otherInstalledApplications: ApplicationIdentity[] = []
): DirectoryMatch | null {
  const normalizedFolder = normalizeName(folderName)
  if (!normalizedFolder || ALWAYS_EXCLUDED_FOLDERS.has(normalizedFolder)) return null

  for (const [vendor, folders] of SHARED_VENDOR_FOLDERS) {
    if (
      folders.some((name) => normalizeName(name) === normalizedFolder) &&
      !selectedPublisherIsVendor(application.publisher, vendor)
    ) {
      return null
    }
  }

  const matchesOtherApplication = otherInstalledApplications.some((otherApplication) => {
    const installFolder = otherApplication.installLocation
      ? path.win32.basename(otherApplication.installLocation.replace(/[\\/]+$/, ''))
      : ''
    return [otherApplication.name, otherApplication.publisher, installFolder].some(
      (term) => Boolean(term) && normalizeName(term) === normalizedFolder
    )
  })
  if (matchesOtherApplication) return null

  const terms = getApplicationTerms(application)
  const match = terms.find(({ term }) => normalizeName(term) === normalizedFolder)
  if (!match || ALWAYS_EXCLUDED_FOLDERS.has(normalizeName(match.term))) return null
  return {
    confidence: match.confidence,
    rule: match.rule,
    matchedTerm: match.term
  }
}
