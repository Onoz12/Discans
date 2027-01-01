import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SUPPORTED_LOCALES, resolveLocaleFromTag } from '../shared/locale.ts'
import { getMainIntlLocale, getMainLocale, mt, setMainLocale } from './i18n.ts'

test('resolveLocaleFromTag maps supported tags and defaults unknown tags to English', () => {
  assert.equal(resolveLocaleFromTag('en-US'), 'en')
  assert.equal(resolveLocaleFromTag('en_GB'), 'en')
  assert.equal(resolveLocaleFromTag('tr-TR'), 'tr')
  assert.equal(resolveLocaleFromTag('de-DE'), 'de')
  assert.equal(resolveLocaleFromTag('es-ES'), 'es')
  assert.equal(resolveLocaleFromTag('fr-FR'), 'fr')
  assert.equal(resolveLocaleFromTag('ru-RU'), 'ru')
  assert.equal(resolveLocaleFromTag('ja-JP'), 'en')
  assert.equal(resolveLocaleFromTag(undefined), 'en')
})

test('mt returns localized dialog strings without leaking Turkish on non-Turkish locales', () => {
  const previousLocale = getMainLocale()
  try {
    setMainLocale('en')
    assert.equal(getMainIntlLocale(), 'en-US')
    assert.equal(mt('Klasör kaldırılacak'), 'Folder will be removed')
    assert.equal(mt('Klasör içeriği de işlenir.'), 'Folder contents will also be processed.')
    assert.equal(mt('Karantinaya Al'), 'Move to Quarantine')
    assert.equal(mt('Kalıcı Olarak Sil'), 'Delete Permanently')
    assert.equal(mt('Vazgeç'), 'Cancel')
    assert.equal(mt('{count} dosya silinecek.', { count: 3 }), '3 file(s) will be deleted.')

    for (const locale of SUPPORTED_LOCALES) {
      setMainLocale(locale)
      const translated = mt('Klasör kaldırılacak')
      assert.ok(translated.trim().length > 0)
      if (locale !== 'tr') {
        assert.notEqual(translated, 'Klasör kaldırılacak')
      }
    }
  } finally {
    setMainLocale(previousLocale)
  }
})
