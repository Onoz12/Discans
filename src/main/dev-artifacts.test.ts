import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyInstalledSoftware } from './uninstaller-registry.ts'
import { classifyStorageInWorker } from './storage-classification.ts'
import {
  classifyStorageInventory,
  removeDiskStoragePathLocally,
  type DiskStorageNode,
  type DiskStorageResult
} from '../shared/disk-storage-analyzer.ts'

function makeFile(name: string, filePath: string, sizeBytes: number): DiskStorageNode {
  return {
    name,
    path: filePath,
    type: 'file',
    sizeBytes,
    allocatedSizeBytes: sizeBytes,
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: 1,
    folderCount: 0,
    category: 'other',
    children: []
  }
}

function makeDir(
  name: string,
  dirPath: string,
  children: DiskStorageNode[]
): DiskStorageNode {
  return {
    name,
    path: dirPath,
    type: 'directory',
    sizeBytes: children.reduce((sum, child) => sum + child.sizeBytes, 0),
    allocatedSizeBytes: children.reduce((sum, child) => sum + child.allocatedSizeBytes, 0),
    sparse: false,
    compressed: null,
    hardlink: false,
    fileCount: children.reduce((sum, child) => sum + child.fileCount, 0),
    folderCount: children.reduce(
      (sum, child) => sum + child.folderCount + (child.type === 'directory' ? 1 : 0),
      0
    ),
    category: 'other',
    children
  }
}

test('classifyInstalledSoftware categorizes coding agents, IDEs, and dev tools accurately', () => {
  const developerApps: Array<[string, string, string]> = [
    ['T3 Code', 'T3', 'C:\\Users\\User\\AppData\\Local\\Programs\\t3code'],
    ['Duskbot', 'Dusk', 'C:\\Users\\User\\AppData\\Local\\duskbot'],
    ['Grokbot', 'xAI', 'C:\\Users\\User\\AppData\\Local\\grokbot'],
    ['Grok Build', 'xAI', 'C:\\Users\\User\\.grok'],
    ['Claude Code', 'Anthropic', 'C:\\Users\\User\\.claude'],
    ['Cursor', 'Anysphere', 'C:\\Users\\User\\AppData\\Local\\Programs\\Cursor'],
    ['Windsurf', 'Codeium', 'C:\\Users\\User\\AppData\\Local\\Programs\\Windsurf'],
    ['Android Studio', 'Google LLC', 'C:\\Program Files\\Android\\Android Studio'],
    ['Visual Studio Code', 'Microsoft Corporation', 'C:\\Users\\User\\AppData\\Local\\Programs\\Microsoft VS Code'],
    ['Visual Studio Community 2022', 'Microsoft Corporation', 'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community'],
    ['Ollama', 'Ollama Inc.', 'C:\\Users\\User\\AppData\\Local\\Programs\\Ollama'],
    ['JetBrains PyCharm', 'JetBrains s.r.o.', 'C:\\Program Files\\JetBrains\\PyCharm']
  ]
  for (const [name, publisher, installLocation] of developerApps) {
    assert.equal(
      classifyInstalledSoftware(name, publisher, installLocation),
      'developer',
      `expected ${name} to classify as developer`
    )
  }

  assert.equal(
    classifyInstalledSoftware(
      'Microsoft Visual C++ 2015-2022 Redistributable',
      'Microsoft Corporation',
      'C:\\Program Files\\Common Files'
    ),
    'microsoft'
  )
  assert.equal(
    classifyInstalledSoftware('Example Game', 'Studio', 'D:\\SteamLibrary\\steamapps\\common\\Example'),
    'game'
  )
})

test('classifyStorageInventory detects coding agents, Android builds, AI models, and marker-verified caches', () => {
  const userHome = makeDir('User', 'C:\\Users\\User', [
    makeDir('.t3', 'C:\\Users\\User\\.t3', [
      makeFile('state.db', 'C:\\Users\\User\\.t3\\state.db', 120)
    ]),
    makeDir('.grok', 'C:\\Users\\User\\.grok', [
      makeFile('cli.exe', 'C:\\Users\\User\\.grok\\cli.exe', 90)
    ]),
    makeDir('.claude', 'C:\\Users\\User\\.claude', [
      makeFile('history.jsonl', 'C:\\Users\\User\\.claude\\history.jsonl', 60)
    ]),
    makeDir('.codex', 'C:\\Users\\User\\.codex', [
      makeFile('config.toml', 'C:\\Users\\User\\.codex\\config.toml', 50)
    ]),
    makeDir('.gemini', 'C:\\Users\\User\\.gemini', [
      makeFile('cache.json', 'C:\\Users\\User\\.gemini\\cache.json', 40)
    ]),
    makeDir('.config', 'C:\\Users\\User\\.config', [
      makeDir('opencode', 'C:\\Users\\User\\.config\\opencode', [
        makeFile('opencode.json', 'C:\\Users\\User\\.config\\opencode\\opencode.json', 30)
      ])
    ]),
    makeDir('.ollama', 'C:\\Users\\User\\.ollama', [
      makeDir('models', 'C:\\Users\\User\\.ollama\\models', [
        makeFile('blob', 'C:\\Users\\User\\.ollama\\models\\blob', 500)
      ])
    ]),
    makeDir('.android', 'C:\\Users\\User\\.android', [
      makeDir('avd', 'C:\\Users\\User\\.android\\avd', [
        makeFile('pixel.img', 'C:\\Users\\User\\.android\\avd\\pixel.img', 400)
      ])
    ]),
    makeDir('.gradle', 'C:\\Users\\User\\.gradle', [
      makeDir('caches', 'C:\\Users\\User\\.gradle\\caches', [
        makeFile('artifact.jar', 'C:\\Users\\User\\.gradle\\caches\\artifact.jar', 250)
      ])
    ]),
    makeDir('AppData', 'C:\\Users\\User\\AppData', [
      makeDir('Roaming', 'C:\\Users\\User\\AppData\\Roaming', [
        makeDir('dusk bot', 'C:\\Users\\User\\AppData\\Roaming\\dusk bot', [
          makeFile('session.log', 'C:\\Users\\User\\AppData\\Roaming\\dusk bot\\session.log', 75)
        ]),
        makeDir('Block', 'C:\\Users\\User\\AppData\\Roaming\\Block', [
          makeDir('goose', 'C:\\Users\\User\\AppData\\Roaming\\Block\\goose', [
            makeFile('goose.db', 'C:\\Users\\User\\AppData\\Roaming\\Block\\goose\\goose.db', 35)
          ])
        ]),
        makeDir('OpenClawTray', 'C:\\Users\\User\\AppData\\Roaming\\OpenClawTray', [
          makeFile('state.json', 'C:\\Users\\User\\AppData\\Roaming\\OpenClawTray\\state.json', 25)
        ])
      ]),
      makeDir('Local', 'C:\\Users\\User\\AppData\\Local', [
        makeDir('Android', 'C:\\Users\\User\\AppData\\Local\\Android', [
          makeDir('Sdk', 'C:\\Users\\User\\AppData\\Local\\Android\\Sdk', [
            makeFile('adb.exe', 'C:\\Users\\User\\AppData\\Local\\Android\\Sdk\\adb.exe', 300)
          ])
        ])
      ])
    ]),
    makeDir('Projects', 'C:\\Users\\User\\Projects', [
      makeDir('android-app', 'C:\\Users\\User\\Projects\\android-app', [
        makeFile('build.gradle.kts', 'C:\\Users\\User\\Projects\\android-app\\build.gradle.kts', 10),
        makeDir('build', 'C:\\Users\\User\\Projects\\android-app\\build', [
          makeFile('app.apk', 'C:\\Users\\User\\Projects\\android-app\\build\\app.apk', 200)
        ])
      ]),
      makeDir('web-app', 'C:\\Users\\User\\Projects\\web-app', [
        makeDir('node_modules', 'C:\\Users\\User\\Projects\\web-app\\node_modules', [
          makeFile('index.js', 'C:\\Users\\User\\Projects\\web-app\\node_modules\\index.js', 180)
        ])
      ]),
      makeDir('rust-app', 'C:\\Users\\User\\Projects\\rust-app', [
        makeFile('Cargo.toml', 'C:\\Users\\User\\Projects\\rust-app\\Cargo.toml', 10),
        makeDir('target', 'C:\\Users\\User\\Projects\\rust-app\\target', [
          makeFile('app.exe', 'C:\\Users\\User\\Projects\\rust-app\\target\\app.exe', 160)
        ])
      ]),
      makeDir('py-app', 'C:\\Users\\User\\Projects\\py-app', [
        makeDir('.venv', 'C:\\Users\\User\\Projects\\py-app\\.venv', [
          makeFile('pyvenv.cfg', 'C:\\Users\\User\\Projects\\py-app\\.venv\\pyvenv.cfg', 150)
        ])
      ]),
      makeDir('generic-folder', 'C:\\Users\\User\\Projects\\generic-folder', [
        makeDir('build', 'C:\\Users\\User\\Projects\\generic-folder\\build', [
          makeFile('notes.bin', 'C:\\Users\\User\\Projects\\generic-folder\\build\\notes.bin', 110)
        ]),
        makeDir('target', 'C:\\Users\\User\\Projects\\generic-folder\\target', [
          makeFile('data.bin', 'C:\\Users\\User\\Projects\\generic-folder\\target\\data.bin', 110)
        ]),
        makeDir('bin', 'C:\\Users\\User\\Projects\\generic-folder\\bin', [
          makeFile('tool.bin', 'C:\\Users\\User\\Projects\\generic-folder\\bin\\tool.bin', 110)
        ]),
        makeDir('venv', 'C:\\Users\\User\\Projects\\generic-folder\\venv', [
          makeFile('plain.txt', 'C:\\Users\\User\\Projects\\generic-folder\\venv\\plain.txt', 110)
        ])
      ])
    ])
  ])

  const classification = classifyStorageInventory([userHome], [])
  const matchedPaths = new Set(classification.developerItems.map((item) => item.path))

  const expectedMatches = [
    'C:\\Users\\User\\.t3',
    'C:\\Users\\User\\AppData\\Roaming\\dusk bot',
    'C:\\Users\\User\\.grok',
    'C:\\Users\\User\\.claude',
    'C:\\Users\\User\\.codex',
    'C:\\Users\\User\\.gemini',
    'C:\\Users\\User\\.config\\opencode',
    'C:\\Users\\User\\AppData\\Roaming\\Block\\goose',
    'C:\\Users\\User\\AppData\\Roaming\\OpenClawTray',
    'C:\\Users\\User\\.ollama\\models',
    'C:\\Users\\User\\AppData\\Local\\Android\\Sdk',
    'C:\\Users\\User\\.android\\avd',
    'C:\\Users\\User\\.gradle\\caches',
    'C:\\Users\\User\\Projects\\android-app\\build',
    'C:\\Users\\User\\Projects\\web-app\\node_modules',
    'C:\\Users\\User\\Projects\\rust-app\\target',
    'C:\\Users\\User\\Projects\\py-app\\.venv'
  ]
  for (const expected of expectedMatches) {
    assert.ok(matchedPaths.has(expected), `expected ${expected} to be detected`)
  }

  const falsePositives = [
    'C:\\Users\\User\\Projects\\generic-folder\\build',
    'C:\\Users\\User\\Projects\\generic-folder\\target',
    'C:\\Users\\User\\Projects\\generic-folder\\bin',
    'C:\\Users\\User\\Projects\\generic-folder\\venv'
  ]
  for (const rejected of falsePositives) {
    assert.ok(!matchedPaths.has(rejected), `expected ${rejected} NOT to be flagged`)
  }

  assert.equal(classification.categoriesByPath.get('C:\\Users\\User\\.t3\\state.db'), 'developer')
  assert.equal(
    classification.categoriesByPath.get('C:\\Users\\User\\Projects\\android-app\\build\\app.apk'),
    'developer'
  )
  assert.ok(
    !classification.unknownFolders.some((folder) => matchedPaths.has(folder.path)),
    'matched developer directories must be excluded from unknownFolders'
  )

  const expectedDevBytes =
    120 + 90 + 60 + 50 + 40 + 30 + 500 + 400 + 250 + 75 + 35 + 25 + 300 + 200 + 180 + 160 + 150
  assert.equal(classification.categoryBytes.developer, expectedDevBytes)
})

test('classifyStorageInWorker returns developerItems matching synchronous classification', async () => {
  const root = makeDir('User', 'C:\\Users\\User', [
    makeDir('.t3', 'C:\\Users\\User\\.t3', [
      makeFile('session.db', 'C:\\Users\\User\\.t3\\session.db', 256)
    ]),
    makeDir('AppData', 'C:\\Users\\User\\AppData', [
      makeDir('Roaming', 'C:\\Users\\User\\AppData\\Roaming', [
        makeDir('dusk bot', 'C:\\Users\\User\\AppData\\Roaming\\dusk bot', [
          makeFile('log.txt', 'C:\\Users\\User\\AppData\\Roaming\\dusk bot\\log.txt', 128)
        ])
      ])
    ])
  ])

  const sync = classifyStorageInventory([root], [])
  const worker = await classifyStorageInWorker([root], 'C:\\', [], 100, [])

  assert.deepEqual(worker.classification.developerItems, sync.developerItems)
  assert.equal(worker.classification.categoryBytes.developer, 384)
})

test('removeDiskStoragePathLocally decrements categoryBytes.developer and prunes developerItems', () => {
  const t3Dir = makeDir('.t3', 'C:\\Users\\User\\.t3', [
    makeFile('cache.db', 'C:\\Users\\User\\.t3\\cache.db', 200)
  ])
  const grokDir = makeDir('.grok', 'C:\\Users\\User\\.grok', [
    makeFile('cli.exe', 'C:\\Users\\User\\.grok\\cli.exe', 100)
  ])
  const root = makeDir('User', 'C:\\Users\\User', [t3Dir, grokDir])
  const initialClassification = classifyStorageInventory([root], [])

  const initialResult: DiskStorageResult = {
    rootPath: 'C:\\Users\\User',
    totalBytes: root.sizeBytes,
    allocatedTotalBytes: root.allocatedSizeBytes,
    fileCount: root.fileCount,
    folderCount: root.folderCount,
    skippedCount: 0,
    skippedItems: [],
    truncated: false,
    inventoryClassificationVersion: 3,
    developerItems: initialClassification.developerItems,
    categoryBytes: initialClassification.categoryBytes,
    driveTotalBytes: 1000,
    driveFreeBytes: 700,
    children: [t3Dir, grokDir]
  }

  const updated = removeDiskStoragePathLocally(initialResult, t3Dir.path, [])
  assert.ok(updated)
  assert.equal(updated.result.categoryBytes.developer, 100)
  assert.deepEqual(
    updated.result.developerItems?.map((item) => item.path),
    ['C:\\Users\\User\\.grok']
  )
})
