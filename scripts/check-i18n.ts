import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import ts from 'typescript'

type Catalog = Record<string, string>

async function readCatalog(filePath: string, names: string[]): Promise<Record<string, Catalog>> {
  const source = ts.createSourceFile(
    filePath,
    await readFile(filePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const catalogs: Record<string, Catalog> = {}
  const addObjectProperties = (name: string, object: ts.ObjectLiteralExpression) => {
    const catalog = catalogs[name] ?? {}
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property)) continue
      const key =
        ts.isStringLiteral(property.name) || ts.isIdentifier(property.name)
          ? property.name.text
          : undefined
      const value =
        ts.isStringLiteral(property.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(property.initializer)
          ? property.initializer.text
          : undefined
      if (key !== undefined && value !== undefined) catalog[key] = value
    }
    catalogs[name] = catalog
  }
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      names.includes(node.name.text) &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      addObjectProperties(node.name.text, node.initializer)
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'Object' &&
      node.expression.name.text === 'assign' &&
      ts.isIdentifier(node.arguments[0]) &&
      names.includes(node.arguments[0].text) &&
      node.arguments[1] &&
      ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      addObjectProperties(node.arguments[0].text, node.arguments[1])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return catalogs
}

async function findTranslationSourceFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await findTranslationSourceFiles(entryPath)))
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(entryPath)
    }
  }
  return files
}

async function findUsedTranslationKeys(): Promise<Set<string>> {
  const sourceRoot = path.resolve('src/renderer/src')
  const usedKeys = new Set<string>()
  for (const filePath of await findTranslationSourceFiles(sourceRoot)) {
    const source = ts.createSourceFile(
      filePath,
      await readFile(filePath, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )
    const visit = (node: ts.Node) => {
      if (
        ts.isJsxAttribute(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'moduleName' &&
        node.initializer &&
        ts.isStringLiteral(node.initializer)
      ) {
        usedKeys.add(node.initializer.text)
      }
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'registryGroups' &&
        node.initializer
      ) {
        const initializer = ts.isAsExpression(node.initializer)
          ? node.initializer.expression
          : node.initializer
        if (ts.isArrayLiteralExpression(initializer)) {
          for (const item of initializer.elements) {
            if (!ts.isObjectLiteralExpression(item)) continue
            for (const property of item.properties) {
              if (
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === 'label' &&
                ts.isStringLiteral(property.initializer)
              ) {
                usedKeys.add(property.initializer.text)
              }
            }
          }
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 't'
      ) {
        const key = node.arguments[0]
        if (key && (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key))) {
          usedKeys.add(key.text)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return usedKeys
}

const IDENTICAL_BY_DESIGN = new Set([
  'App & Game Uninstaller',
  'Developed by Onoz12',
  'Disk Storage Analyzer',
  'Epic Games',
  'GOG Galaxy',
  'GitHub: Onoz12/Discans',
  'MOD',
  'Microsoft',
  'Origin',
  'Xbox / Microsoft',
  'of scan',
  '{count} files could not be restored.',
  '{count} files restored.',
  '{count} temporary files cleaned · {size}',
  // Words that are spelled the same in English and the target language.
  'AP',
  'Application',
  'Applications',
  'Description',
  'Document',
  'Documents',
  'Error: {error}',
  'Feedback',
  'LIVE',
  'Mod / Tool',
  'Module 03',
  'Module 04',
  'Pause',
  'Service',
  'Source',
  'Status',
  'Suggestion',
  'Type',
  'Updates',
  'Version',
  '{count} min'
])

const MAIN_IDENTICAL_BY_DESIGN = new Set([
  '{paths}\n\n{modeDetail}',
  'Windows Startup folder',
  'Windows SOFTWARE registry keys'
])

function getPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]).sort()
}

async function findUsedMainTranslationKeys(): Promise<Set<string>> {
  const sourceRoot = path.resolve('src/main')
  const usedKeys = new Set<string>()
  for (const filePath of await findTranslationSourceFiles(sourceRoot)) {
    if (filePath.endsWith('.test.ts') || path.basename(filePath) === 'i18n.ts') continue
    const source = ts.createSourceFile(
      filePath,
      await readFile(filePath, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    )
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'mt'
      ) {
        const key = node.arguments[0]
        if (key && (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key))) {
          usedKeys.add(key.text)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return usedKeys
}

function validateCatalogSet(
  label: string,
  catalogs: Record<string, Catalog>,
  usedKeys: Set<string>,
  identicalByDesign: Set<string>,
  errors: string[],
  warnings: string[]
): number {
  const tr = catalogs.tr ?? {}
  const referenceKeys = new Set(Object.keys(tr))

  for (const key of [...usedKeys].filter((usedKey) => !referenceKeys.has(usedKey)).sort()) {
    errors.push(`${label} tr: missing reference key "${key}"`)
  }
  for (const key of [...referenceKeys].filter((referenceKey) => !usedKeys.has(referenceKey)).sort()) {
    errors.push(`${label} tr: unused reference key "${key}"`)
  }

  for (const [locale, catalog] of Object.entries(catalogs)) {
    const keys = new Set(Object.keys(catalog))
    const missing = [...referenceKeys].filter((key) => !keys.has(key)).sort()
    const extra = [...keys].filter((key) => !referenceKeys.has(key)).sort()
    const empty = [...keys]
      .filter((key) => typeof catalog[key] !== 'string' || !catalog[key].trim())
      .sort()
    const placeholderMismatches = [...referenceKeys]
      .filter((key) => keys.has(key) && typeof catalog[key] === 'string')
      .filter((key) => {
        const expected = getPlaceholders(tr[key])
        const actual = getPlaceholders(catalog[key])
        return (
          expected.length !== actual.length ||
          expected.some((placeholder, index) => placeholder !== actual[index])
        )
      })
      .sort()
    const possiblyUntranslated =
      locale === 'tr'
        ? []
        : [...referenceKeys]
            .filter((key) => typeof catalog[key] === 'string' && catalog[key].trim())
            .filter(
              (key) =>
                catalog[key] === tr[key] ||
                (locale !== 'en' && catalog[key] === catalogs.en[key])
            )
            .filter((key) => !identicalByDesign.has(catalog[key]))
            .sort()

    console.log(
      `[${label}] ${locale}: ${missing.length} missing, ${extra.length} extra, ` +
        `${placeholderMismatches.length} placeholder mismatch(es), ${empty.length} empty, ` +
        `${possiblyUntranslated.length} possibly untranslated.`
    )
    if (missing.length > 0) errors.push(`[${label}] ${locale}: missing keys:\n  ${missing.join('\n  ')}`)
    if (extra.length > 0) errors.push(`[${label}] ${locale}: extra keys:\n  ${extra.join('\n  ')}`)
    if (empty.length > 0) errors.push(`[${label}] ${locale}: empty values:\n  ${empty.join('\n  ')}`)
    if (placeholderMismatches.length > 0) {
      errors.push(`[${label}] ${locale}: placeholder mismatches:\n  ${placeholderMismatches.join('\n  ')}`)
    }
    if (possiblyUntranslated.length > 0) {
      warnings.push(
        `[${label}] ${locale}: possibly untranslated values:\n  ${possiblyUntranslated.join('\n  ')}`
      )
    }
  }
  return referenceKeys.size
}

const sourceRoot = path.resolve('src/renderer/src/i18n')
const [referenceCatalog, localeCatalogs, mainCatalogMap, usedKeys, usedMainKeys] =
  await Promise.all([
    readCatalog(path.join(sourceRoot, 'tr.ts'), ['tr']),
    readCatalog(path.join(sourceRoot, 'index.ts'), ['en', 'de', 'es', 'fr', 'ru']),
    readCatalog(path.resolve('src/main/i18n.ts'), ['tr', 'en', 'de', 'es', 'fr', 'ru']),
    findUsedTranslationKeys(),
    findUsedMainTranslationKeys()
  ])
const catalogs: Record<string, Catalog> = { tr: referenceCatalog.tr ?? {}, ...localeCatalogs }
const errors: string[] = []
const warnings: string[] = []

const rendererCount = validateCatalogSet(
  'renderer',
  catalogs,
  usedKeys,
  IDENTICAL_BY_DESIGN,
  errors,
  warnings
)
const mainCount = validateCatalogSet(
  'main',
  mainCatalogMap,
  usedMainKeys,
  MAIN_IDENTICAL_BY_DESIGN,
  errors,
  warnings
)

for (const message of errors) console.error(`ERROR ${message}`)
for (const message of warnings) console.warn(`WARN ${message}`)

for (const message of warnings) {
  errors.push(message.replace(/^(\[[^\]]+\] [^:]+): possibly untranslated values:/, 'WARN $1:'))
}

if (errors.length > 0) {
  console.error(`i18n check failed with ${errors.length} error group(s).`)
  process.exitCode = 1
} else {
  console.log(
    `i18n check passed for ${rendererCount} renderer key(s), ${mainCount} main key(s), and ${Object.keys(catalogs).length} locales.`
  )
}
