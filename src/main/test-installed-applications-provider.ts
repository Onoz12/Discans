import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { assertDiscansTestPath, getDiscansTestRoot } from './discans-test-scope.ts'
import type { RegistryApplicationRecord } from './uninstaller-registry.ts'
import { mt } from './i18n.ts'

interface TestInstalledApplicationsFixture {
  records: RegistryApplicationRecord[]
}

export async function queryTestInstalledApplications(): Promise<{
  records: RegistryApplicationRecord[]
  skippedCount: number
}> {
  const root = getDiscansTestRoot()
  if (!root) throw new Error(mt('Test uygulama sağlayıcısı yalnızca DISCANS_TEST_ROOT ile kullanılabilir.'))
  const fixturePath = path.join(root, 'installed-applications.json')
  await assertDiscansTestPath(fixturePath, mt('Test uygulama kaynağı'), root)

  let fixture: TestInstalledApplicationsFixture
  try {
    fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as TestInstalledApplicationsFixture
  } catch (error) {
    throw new Error(
      mt('Test uygulama kaynağı okunamadı: {error}', {
        error: error instanceof Error ? error.message : mt('Geçersiz JSON.')
      })
    )
  }
  if (!fixture || !Array.isArray(fixture.records)) {
    throw new Error(mt('Test uygulama kaynağı records dizisini içermelidir.'))
  }

  for (const record of fixture.records) {
    if (
      typeof record.Name !== 'string' ||
      typeof record.RegistryPath !== 'string' ||
      (record.InstallLocation && typeof record.InstallLocation !== 'string') ||
      Boolean(record.UninstallCommand?.trim())
    ) {
      throw new Error(mt('Test uygulama kaynağında geçersiz bir kayıt var.'))
    }
    if (record.InstallLocation) {
      await assertDiscansTestPath(record.InstallLocation, mt('Test kurulum yolu'), root)
    }
    if (record.DisplayIcon) {
      const iconPath = record.DisplayIcon.replace(/^["']|["']$/g, '').replace(/,\s*-?\d+$/, '')
      await assertDiscansTestPath(iconPath, mt('Test uygulama simgesi'), root)
    }
  }

  return { records: fixture.records, skippedCount: 0 }
}

export async function queryTestApplicationSoftwareKeys(): Promise<{
  paths: string[]
  skippedCount: number
}> {
  if (!getDiscansTestRoot()) {
    throw new Error(mt('Test uygulama sağlayıcısı yalnızca DISCANS_TEST_ROOT ile kullanılabilir.'))
  }
  return { paths: [], skippedCount: 0 }
}
