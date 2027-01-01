export const SUPPORTED_LOCALES = ['tr', 'en', 'de', 'es', 'fr', 'ru'] as const
export type Locale = (typeof SUPPORTED_LOCALES)[number]

const INTL_LOCALES: Record<Locale, string> = {
  tr: 'tr-TR',
  en: 'en-US',
  de: 'de-DE',
  es: 'es-ES',
  fr: 'fr-FR',
  ru: 'ru-RU'
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && SUPPORTED_LOCALES.includes(value as Locale)
}

export function resolveLocaleFromTag(tag: string | null | undefined): Locale {
  if (!tag) return 'en'
  const language = tag.toLowerCase().split(/[-_]/, 1)[0]
  return isLocale(language) ? language : 'en'
}

export function getIntlLocaleFor(locale: Locale): string {
  return INTL_LOCALES[locale]
}
