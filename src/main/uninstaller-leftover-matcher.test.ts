import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchLeftoverDirectory } from './uninstaller-leftover-matcher.ts'
import { getMainLocale, setMainLocale } from './i18n.ts'

const brawlhalla = {
  name: 'Brawlhalla',
  publisher: 'Ubisoft',
  installLocation: 'C:\\Program Files (x86)\\Brawlhalla'
}

test('does not match shared NVIDIA folders for another app', () => {
  assert.equal(matchLeftoverDirectory('NVIDIA', brawlhalla), null)
  assert.equal(matchLeftoverDirectory('NVIDIA Corporation', brawlhalla), null)
})

test('matches an exact application folder with high confidence', () => {
  const previousLocale = getMainLocale()
  try {
    setMainLocale('en')
    assert.deepEqual(matchLeftoverDirectory('Brawlhalla', brawlhalla), {
      confidence: 'high',
      rule: 'Exact match with application name',
      matchedTerm: 'Brawlhalla'
    })
    setMainLocale('tr')
    assert.deepEqual(matchLeftoverDirectory('Brawlhalla', brawlhalla), {
      confidence: 'high',
      rule: 'Uygulama adıyla tam eşleşme',
      matchedTerm: 'Brawlhalla'
    })
  } finally {
    setMainLocale(previousLocale)
  }
})

test('does not match a folder belonging to another installed application', () => {
  const anotherApplication = {
    name: 'Discord',
    publisher: 'Discord Inc.',
    installLocation: 'C:\\Users\\User\\AppData\\Local\\Discord'
  }

  assert.equal(
    matchLeftoverDirectory(
      'Discord',
      brawlhalla,
      [anotherApplication]
    ),
    null
  )
})

test('rejects folders matching another installed application publisher or install folder', () => {
  const anotherApplication = {
    name: 'Chat Client',
    publisher: 'Discord Inc.',
    installLocation: 'C:\\Users\\User\\AppData\\Local\\Discord'
  }

  assert.equal(matchLeftoverDirectory('Discord Inc', brawlhalla, [anotherApplication]), null)
  assert.equal(matchLeftoverDirectory('Discord', brawlhalla, [anotherApplication]), null)
})

test('matches an exact install-folder name with medium confidence', () => {
  const previousLocale = getMainLocale()
  try {
    setMainLocale('en')
    assert.deepEqual(
      matchLeftoverDirectory('Brawlhalla-Win64', {
        ...brawlhalla,
        installLocation: 'C:\\Games\\Brawlhalla-Win64'
      }),
      {
        confidence: 'medium',
        rule: 'Exact match with installation folder name',
        matchedTerm: 'Brawlhalla-Win64'
      }
    )
    setMainLocale('tr')
    assert.deepEqual(
      matchLeftoverDirectory('Brawlhalla-Win64', {
        ...brawlhalla,
        installLocation: 'C:\\Games\\Brawlhalla-Win64'
      }),
      {
        confidence: 'medium',
        rule: 'Kurulum klasörü adıyla tam eşleşme',
        matchedTerm: 'Brawlhalla-Win64'
      }
    )
  } finally {
    setMainLocale(previousLocale)
  }
})

test('matches the normalized publisher and product name as a medium-confidence term', () => {
  const previousLocale = getMainLocale()
  try {
    setMainLocale('en')
    assert.deepEqual(
      matchLeftoverDirectory('UbisoftBrawlhalla', brawlhalla),
      {
        confidence: 'medium',
        rule: 'Exact match with publisher and product name',
        matchedTerm: 'Ubisoft Brawlhalla'
      }
    )
    setMainLocale('tr')
    assert.deepEqual(
      matchLeftoverDirectory('UbisoftBrawlhalla', brawlhalla),
      {
        confidence: 'medium',
        rule: 'Yayıncı ve ürün adıyla tam eşleşme',
        matchedTerm: 'Ubisoft Brawlhalla'
      }
    )
  } finally {
    setMainLocale(previousLocale)
  }
})

test('does not use generic words or substring matches', () => {
  assert.equal(matchLeftoverDirectory('Game', brawlhalla), null)
  assert.equal(matchLeftoverDirectory('BrawlhallaLauncher', brawlhalla), null)
  assert.equal(matchLeftoverDirectory('Visual C++', brawlhalla), null)
  assert.equal(matchLeftoverDirectory('drivers', brawlhalla), null)
})
