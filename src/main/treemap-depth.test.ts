import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DiskStorageNode } from '../shared/disk-storage-analyzer.ts'
import { computeVisibleDepth } from '../shared/treemap-depth.ts'

function folder(
  name: string,
  path: string,
  sizeBytes: number,
  children: DiskStorageNode[] = [],
  category: DiskStorageNode['category'] = 'other'
): DiskStorageNode {
  return {
    name,
    path,
    type: 'directory',
    sizeBytes,
    allocatedSizeBytes: sizeBytes,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 0,
    folderCount: children.length,
    category,
    children
  }
}

const autoOptions = { preference: 'auto' as const, sizeBasis: 'logical' as const }

test('auto mode skips wrapper levels in the depth count along the Steam chain', () => {
  const game = folder('Example Game', 'D:\\Steam\\steamapps\\common\\Example Game', 95, [
    folder('data', 'D:\\Steam\\steamapps\\common\\Example Game\\data', 95)
  ], 'game')
  const common = folder('common', 'D:\\Steam\\steamapps\\common', 100, [game])
  const steamapps = folder('steamapps', 'D:\\Steam\\steamapps', 100, [common])
  const steam = folder('Steam', 'D:\\Steam', 100, [steamapps])

  const steamDepth = computeVisibleDepth(steam, { ...autoOptions, depth: 1, visualDepth: 1 })
  const appsDepth = computeVisibleDepth(steamapps, {
    ...autoOptions,
    depth: steamDepth.nextDepth,
    visualDepth: 2
  })
  const commonDepth = computeVisibleDepth(common, {
    ...autoOptions,
    depth: appsDepth.nextDepth,
    visualDepth: 3
  })

  assert.equal(steamDepth.canDescend, true)
  assert.equal(steamDepth.wrapper, true)
  assert.equal(appsDepth.canDescend, true)
  assert.equal(appsDepth.wrapper, true)
  assert.equal(commonDepth.canDescend, true)
  assert.equal(commonDepth.wrapper, true)
  assert.equal(commonDepth.nextDepth, steamDepth.nextDepth)
  assert.equal(
    computeVisibleDepth(game, {
      ...autoOptions,
      depth: commonDepth.nextDepth,
      visualDepth: 4
    }).canDescend,
    false
  )
})

test('auto mode opens categorized Steam container roots and keeps its game as one box', () => {
  const game = folder(
    'Counter-Strike Global Offensive',
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive',
    100,
    [folder('DATA', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\DATA', 90, [], 'game')],
    'game'
  )
  const common = folder('common', 'C:\\Program Files (x86)\\Steam\\steamapps\\common', 100, [game], 'game')
  const steamapps = folder('steamapps', 'C:\\Program Files (x86)\\Steam\\steamapps', 100, [common], 'game')
  const steam = folder('Steam', 'C:\\Program Files (x86)\\Steam', 100, [steamapps], 'game')
  const programFiles = folder('Program Files (x86)', 'C:\\Program Files (x86)', 100, [steam], 'game')

  for (const [node, visualDepth] of [
    [programFiles, 1],
    [steam, 2],
    [steamapps, 3],
    [common, 4]
  ] as const) {
    assert.equal(
      computeVisibleDepth(node, { ...autoOptions, depth: visualDepth, visualDepth }).canDescend,
      true,
      `${node.path} should open regardless of its game category`
    )
  }
  assert.equal(
    computeVisibleDepth(game, { ...autoOptions, depth: 5, visualDepth: 5 }).canDescend,
    false
  )
})

test('auto mode opens Riot Games but keeps League of Legends as one box', () => {
  const league = folder('League of Legends', 'C:\\Riot Games\\League of Legends', 100, [
    folder('Game', 'C:\\Riot Games\\League of Legends\\Game', 90, [], 'game')
  ], 'game')
  const riotGames = folder('Riot Games', 'C:\\Riot Games', 100, [league], 'game')

  assert.equal(
    computeVisibleDepth(riotGames, { ...autoOptions, depth: 1, visualDepth: 1 }).canDescend,
    true
  )
  assert.equal(
    computeVisibleDepth(league, { ...autoOptions, depth: 2, visualDepth: 2 }).canDescend,
    false
  )
})

test('auto mode opens dominant wrappers even when they have an application category', () => {
  const wrapper = folder('Launcher Data', 'D:\\Applications\\Launcher Data', 100, [
    folder('Payload', 'D:\\Applications\\Launcher Data\\Payload', 80)
  ], 'application')

  const decision = computeVisibleDepth(wrapper, {
    ...autoOptions,
    depth: 2,
    visualDepth: 2
  })

  assert.equal(decision.canDescend, true)
  assert.equal(decision.wrapper, true)
  assert.equal(decision.nextDepth, 2)
})

test('auto mode keeps game, application, and mod-tool folders as leaf boxes', () => {
  for (const category of ['game', 'application', 'mod-tool'] as const) {
    const node = folder(category, `D:\\Apps\\${category}`, 200, [folder('data', 'D:\\Apps\\data', 100)], category)
    assert.equal(
      computeVisibleDepth(node, { ...autoOptions, depth: 2, visualDepth: 2 }).canDescend,
      false
    )
  }
})

test('auto mode shows direct children of known game libraries as leaf boxes', () => {
  const node = folder('Example Game', 'C:\\Program Files\\Epic Games\\Example Game', 100, [
    folder('data', 'C:\\Program Files\\Epic Games\\Example Game\\data', 100)
  ])
  assert.equal(
    computeVisibleDepth(node, { ...autoOptions, depth: 2, visualDepth: 2 }).canDescend,
    false
  )
})

test('auto mode limits system-folder expansion to two levels', () => {
  const appData = folder('AppData', 'C:\\Users\\User\\AppData', 100)
  const local = folder('Local', 'C:\\Users\\User\\AppData\\Local', 100)
  const vendor = folder(
    'Vendor',
    'C:\\Users\\User\\AppData\\Local\\Vendor',
    100,
    [folder('Product', 'C:\\Users\\User\\AppData\\Local\\Vendor\\Product', 100, [], 'application')],
    'application'
  )

  assert.equal(computeVisibleDepth(appData, { ...autoOptions, depth: 1, visualDepth: 1 }).canDescend, true)
  assert.equal(computeVisibleDepth(local, { ...autoOptions, depth: 2, visualDepth: 2 }).canDescend, true)
  assert.equal(computeVisibleDepth(vendor, { ...autoOptions, depth: 3, visualDepth: 3 }).canDescend, false)
})

test('auto mode never exceeds seven visual levels', () => {
  const node = folder('Folder', 'C:\\Folder', 100, [folder('child', 'C:\\Folder\\child', 100)])
  assert.equal(
    computeVisibleDepth(node, {
      ...autoOptions,
      depth: 7,
      visualDepth: 7
    }).canDescend,
    false
  )
})
