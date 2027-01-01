import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'

const require = createRequire(import.meta.url)
const projectRoot = path.resolve(import.meta.dirname, '..')
const appExecutable = require('electron')

async function exists(filePath) {
  try {
    await access(filePath)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return false
    throw error
  }
}

async function readTestEvents(testRoot) {
  const eventsPath = path.join(testRoot, '.discans-test-events.jsonl')
  if (!(await exists(eventsPath))) return []
  return (await readFile(eventsPath, 'utf8'))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

async function main() {
  const testRoot = await mkdtemp(path.join(os.tmpdir(), 'discans-playwright-'))
  const outsideRoot = await mkdtemp(path.join(os.tmpdir(), 'discans-playwright-outside-'))
  const appData = path.join(testRoot, 'LocalAppData')
  const roamingData = path.join(testRoot, 'RoamingAppData')
  const programData = path.join(testRoot, 'ProgramData')
  const tempDirectory = path.join(testRoot, 'Temp')
  const appsDirectory = path.join(testRoot, 'Apps')
  const residueDirectory = path.join(appData, 'Test Residue')
  const nvidiaDirectory = path.join(appData, 'NVIDIA Corporation')
  const outsideSentinel = path.join(outsideRoot, 'Test Residue')
  const appUserData = path.join(testRoot, '.electron-user-data')
  const scanFixtureDirectory = path.join(testRoot, 'Scan Files')
  let application

  try {
    for (const directory of [
      appData,
      roamingData,
      programData,
      tempDirectory,
      appsDirectory,
      path.join(appsDirectory, 'Test Alpha'),
      path.join(appsDirectory, 'Test Zeta'),
      residueDirectory,
      nvidiaDirectory,
      outsideSentinel,
      scanFixtureDirectory,
      appUserData
    ]) {
      await mkdir(directory, { recursive: true })
    }
    await writeFile(path.join(appsDirectory, 'Test Alpha', 'alpha.dat'), 'small install')
    await writeFile(path.join(appsDirectory, 'Test Zeta', 'zeta.dat'), 'larger install')
    await writeFile(path.join(residueDirectory, 'leftover.dat'), 'restore this fixture')
    await writeFile(path.join(nvidiaDirectory, 'shared-driver.dat'), 'never recommend this')
    await writeFile(path.join(outsideSentinel, 'outside.dat'), 'must remain untouched')
    await writeFile(path.join(scanFixtureDirectory, 'scan-fixture.txt'), 'disk scan fixture data')

    await writeFile(
      path.join(testRoot, 'installed-applications.json'),
      JSON.stringify({
        records: [
          {
            RegistryPath:
              'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DiscansE2EAlpha',
            Name: 'Test Alpha',
            Publisher: 'Discans E2E',
            Version: '1.0',
            InstallLocation: path.join(appsDirectory, 'Test Alpha'),
            UninstallCommand: '',
            DisplayIcon: '',
            EstimatedSizeKb: 16384
          },
          {
            RegistryPath:
              'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DiscansE2EZeta',
            Name: 'Test Zeta',
            Publisher: 'Discans E2E',
            Version: '2.0',
            InstallLocation: path.join(appsDirectory, 'Test Zeta'),
            UninstallCommand: '',
            DisplayIcon: '',
            EstimatedSizeKb: 65536
          },
          {
            RegistryPath:
              'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DiscansE2EResidue',
            Name: 'Test Residue',
            Publisher: 'Discans E2E',
            Version: '1.0',
            InstallLocation: path.join(appsDirectory, 'Test Residue'),
            UninstallCommand: '',
            DisplayIcon: '',
            EstimatedSizeKb: null
          }
        ]
      }),
      'utf8'
    )

    const appEnv = {
      ...process.env,
      DISCANS_TEST_ROOT: testRoot,
      LOCALAPPDATA: appData,
      APPDATA: roamingData,
      PROGRAMDATA: programData,
      ProgramData: programData,
      ProgramFiles: path.join(testRoot, 'ProgramFiles'),
      'ProgramFiles(x86)': path.join(testRoot, 'ProgramFilesX86'),
      TEMP: tempDirectory,
      TMP: tempDirectory
    }
    application = await electron.launch({
      executablePath: appExecutable,
      args: [projectRoot, `--user-data-dir=${appUserData}`],
      env: appEnv,
      timeout: 30_000
    })

    const page = await application.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForFunction(() => document.title === 'Discans', undefined, { timeout: 15_000 })
    await page.getByRole('button', { name: /Start Scan|Taramayı Başlat/ }).click()
    await page.locator('.header-scan-summary').waitFor({ timeout: 30_000 })
    const scannedFileCount = Number.parseInt(
      await page.locator('.header-scan-summary').innerText(),
      10
    )
    assert.ok(scannedFileCount > 0, 'completed scan should report scanned files')
    await page.waitForFunction(
      () => document.querySelectorAll('.dashboard-category-card').length === 6,
      undefined,
      { timeout: 15_000 }
    )
    const dashboardCards = page.locator('.dashboard-category-card')
    const dashboardCardTexts = await dashboardCards.evaluateAll((cards) =>
      cards.map((card) => card.textContent?.trim() ?? '')
    )
    assert.equal(dashboardCardTexts.length, 6)
    assert.ok(
      dashboardCardTexts.every((text) => !/item\(s\) listed/.test(text)),
      'category cards must not show the raw item count line'
    )
    assert.ok(
      dashboardCardTexts.every((text) => !text.includes('Test Alpha') && !text.includes('Test Zeta')),
      'category cards must not list sample items'
    )
    assert.ok(
      dashboardCardTexts.some((text) => text.includes('Applications') || text.includes('Uygulamalar')),
      'applications category card should be present'
    )
    assert.ok(
      dashboardCardTexts.every((text) => !/\bgroups?\b/i.test(text) && !/\bgrup\b/i.test(text)),
      'category cards must not show developer group and folder counts'
    )
    const dashboardCardMeta = await dashboardCards.evaluateAll((cards) =>
      cards.map((card) => ({
        role: card.getAttribute('role'),
        tabIndex: card.getAttribute('tabindex'),
        hasPopup: card.getAttribute('aria-haspopup'),
        ariaLabel: card.getAttribute('aria-label') ?? '',
        count: card.querySelector('.dashboard-category-count')?.textContent?.trim() ?? '',
        hasChevron: card.querySelector('.dashboard-category-chevron') !== null
      }))
    )
    assert.ok(
      dashboardCardMeta.every((card) => card.role === 'button' && card.tabIndex === '0' && card.hasPopup === 'dialog'),
      'category cards must keep button semantics for keyboard use'
    )
    assert.ok(
      dashboardCardMeta.every((card) => /\d/.test(card.count)),
      'each category card should show an item count'
    )
    assert.ok(
      dashboardCardMeta.every((card) => /details|ayrıntılarını aç/i.test(card.ariaLabel)),
      'category cards should announce that they open details'
    )
    assert.ok(
      dashboardCardMeta.every((card) => card.hasChevron),
      'category cards should show a chevron'
    )
    const explicitFullScanCount = (await readTestEvents(testRoot)).filter(
      ({ event }) => event === 'disk-scan-started'
    ).length
    assert.equal(explicitFullScanCount, 1)

    await page.getByRole('button', { name: /Uygulama Kaldırıcı|App Uninstaller/ }).click()

    const installedCards = page.locator('.application-category-strip .application-card')
    await page.waitForFunction(
      () => document.querySelectorAll('.application-category-strip .application-card').length === 2,
      undefined,
      { timeout: 15_000 }
    )
    const cardNames = async () =>
      installedCards.evaluateAll((cards) =>
        cards.map((card) => card.querySelector('.min-w-0 > span')?.textContent?.trim())
      )

    const sortControl = page.getByRole('combobox', { name: /Sort|Sıralama/ })
    await sortControl.selectOption('size-desc')
    await page.waitForFunction(
      () => document.querySelector('.application-category-strip .application-card .min-w-0 > span')?.textContent?.trim() === 'Test Zeta'
    )
    assert.deepEqual(await cardNames(), ['Test Zeta', 'Test Alpha'])

    await sortControl.selectOption('name-asc')
    await page.waitForFunction(
      () => document.querySelector('.application-category-strip .application-card .min-w-0 > span')?.textContent?.trim() === 'Test Alpha'
    )
    assert.deepEqual(await cardNames(), ['Test Alpha', 'Test Zeta'])

    await page.locator('.leftover-panel-list .application-card').filter({ hasText: 'Test Residue' }).click()
    const details = page.getByRole('dialog')
    await details.getByRole('button', { name: /Scan Leftovers|Artakalanları Tara/ }).click()

    const wizard = page.locator('.leftover-wizard')
    await wizard.getByText(residueDirectory, { exact: false }).waitFor({ timeout: 15_000 })
    const candidateText = await wizard.innerText()
    assert.match(candidateText, /Test Residue/)
    assert.doesNotMatch(candidateText, /NVIDIA/i)

    await wizard.getByRole('button', { name: /Clean Selected|Seçilenleri Temizle/ }).click()
    await wizard.getByRole('button', { name: /Undo Cleanup|Temizliği Geri Al/ }).waitFor()
    assert.equal(await exists(residueDirectory), false, 'cleanup should move the candidate into quarantine')
    const quarantineEntries = await readdir(path.join(testRoot, '.discans-test-quarantine'))
    assert.ok(quarantineEntries.some((entry) => entry.endsWith('.json')))

    await delay(250)
    const eventsAfterCleanup = await readTestEvents(testRoot)
    assert.equal(
      eventsAfterCleanup.filter(({ event }) => event === 'disk-scan-started').length,
      explicitFullScanCount,
      'cleanup must not automatically restart the full disk scan'
    )
    assert.equal(
      eventsAfterCleanup.filter(({ event }) => event === 'orphan-scan-started').length,
      0,
      'cleanup must not automatically start a full orphan scan'
    )
    assert.equal(await exists(path.join(outsideSentinel, 'outside.dat')), true)

    await wizard.getByRole('button', { name: /Undo Cleanup|Temizliği Geri Al/ }).click()
    await page.locator('.leftover-panel-list .application-card').filter({ hasText: 'Test Residue' }).waitFor({
      timeout: 15_000
    })
    assert.equal(
      await readFile(path.join(residueDirectory, 'leftover.dat'), 'utf8'),
      'restore this fixture'
    )
    assert.equal(await exists(path.join(outsideSentinel, 'outside.dat')), true)
    console.log('Playwright Electron E2E passed.')
  } finally {
    if (application) await application.close()
    await rm(testRoot, { recursive: true, force: true })
    await rm(outsideRoot, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
