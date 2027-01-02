import type { InstalledApplication } from './uninstaller'
import type { LargeFileThresholdMb } from './app-settings'
import type {
  DiskStorageItemReference,
  NativeContextMenuLabels,
  RemoveCategoryItemAction
} from './native-context-menu'
import type { DiskStorageFolderState } from './disk-storage-folder-state'

export type StorageCategory =
  | 'game'
  | 'application'
  | 'microsoft'
  | 'mod-tool'
  | 'developer'
  | 'document'
  | 'media'
  | 'other'

export type BreakdownCategory =
  | 'game'
  | 'application'
  | 'developer'
  | 'document'
  | 'media'
  | 'other'

export type DeveloperItemKind =
  | 'coding-agent'
  | 'ide-editor'
  | 'android-mobile'
  | 'build-cache'
  | 'sdk-toolchain'
  | 'ai-model-cache'

export type DeveloperItemSafety =
  | 'safe-cache'
  | 'review-data'
  | 'caution-runtime'

export interface DeveloperStorageItem {
  id: string
  name: string
  path: string
  sizeBytes: number
  allocatedSizeBytes?: number
  kind: DeveloperItemKind
  safety: DeveloperItemSafety
  toolName: string
  reasonKey: string
}

export interface DiskStorageNode {
  name: string
  path: string
  type: 'directory' | 'file'
  sizeBytes: number
  modifiedAt?: number
  allocatedSizeBytes: number
  sparse: boolean
  compressed: boolean | null
  hardlink: boolean
  fileCount: number
  folderCount: number
  category: StorageCategory
  children: DiskStorageNode[]
}

export interface StorageCategoryTotals {
  game: number
  application: number
  microsoft: number
  modTool: number
  developer: number
  document: number
  media: number
  other: number
}

export interface DiskStorageResult {
  rootPath: string
  totalBytes: number
  allocatedTotalBytes: number
  fileCount: number
  folderCount: number
  skippedCount: number
  skippedItems: DiskStorageSkippedItem[]
  truncated: boolean
  inventoryClassificationVersion?: 2 | 3
  largeFileThresholdMb?: LargeFileThresholdMb
  largeFiles?: LargeFileItem[]
  developerItems?: DeveloperStorageItem[]
  categoryBytes: StorageCategoryTotals
  applicationSizes?: Record<string, number>
  applicationAllocatedSizes?: Record<string, number>
  unknownFolders?: StorageFolderSummary[]
  driveTotalBytes: number | null
  driveFreeBytes: number | null
  children: DiskStorageNode[]
}

export interface DiskStorageSkippedItem {
  path: string
  code: string | null
  message: string
}

export interface DiskStorageFileSummary {
  count: number
  largeFileBytes: number
  topFiles: Array<Pick<DiskStorageNode, 'name' | 'path' | 'sizeBytes' | 'category'>>
}

export interface LargeFileItem {
  name: string
  path: string
  folderPath: string
  sizeBytes: number
  allocatedSizeBytes?: number
  modifiedAt: number
}

export interface StorageFolderSummary {
  name: string
  path: string
  sizeBytes: number
  allocatedSizeBytes?: number
  confidence: 'high' | 'medium'
  reason: string
}

export type StorageCategoryFileSummaries = Record<StorageCategory, DiskStorageFileSummary>

export type DiskStorageScanSummary = Omit<DiskStorageResult, 'children'> & {
  scanId: string
  nodeCount: number
  fileSummaries: StorageCategoryFileSummaries
  modFolders: StorageFolderSummary[]
  largeFiles: LargeFileItem[]
  scannedAt: number
  folderState: DiskStorageFolderState
}

export type DiskStorageNodeRecord = Omit<DiskStorageNode, 'children'> & {
  parentPath: string | null
}

export interface DiskStorageLocation {
  path: string
  label: string
  totalBytes: number | null
  freeBytes: number | null
}

export interface DiskStorageProgress {
  stage: 'scanning' | 'classifying' | 'preparing' | 'done'
  scannedEntries: number
  scannedFiles: number
  scannedBytes: number
  currentPath: string
  estimatedTotalBytes: number | null
  startedAt: number
}

const DOCUMENT_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.odt', '.rtf', '.txt', '.md', '.csv', '.xls', '.xlsx',
  '.ppt', '.pptx', '.json', '.xml', '.yaml', '.yml', '.log'
])
const LARGE_FILE_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm',
  '.rar', '.zip', '.7z', '.tar', '.gz',
  '.iso', '.img', '.vhd', '.vhdx',
  '.exe', '.msi',
  '.bak', '.dmp', '.vmdk'
])
const GAME_ASSET_EXTENSIONS = new Set([
  '.ucas', '.utoc', '.pak', '.wad', '.vpk', '.bsa', '.forge', '.dat'
])
const LARGE_FILE_EXCLUDED_SEGMENTS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'node_modules',
  '.discans-quarantine'
])
const UNKNOWN_FOLDER_THRESHOLD_BYTES = 1024 ** 3
const CONTAINER_DIRECTORY_NAMES = new Set([
  'appdata', 'local', 'roaming', 'program files', 'program files (x86)', 'programdata',
  'users', 'windows', 'system volume information', '$recycle.bin'
])

export interface StorageFileClassification {
  category: StorageCategory
  applicationId: string | null
}

export interface StorageInventoryClassification {
  categoriesByPath: Map<string, StorageCategory>
  categoryBytes: StorageCategoryTotals
  applicationSizes: Record<string, number>
  applicationAllocatedSizes: Record<string, number>
  unknownFolders: StorageFolderSummary[]
  developerItems: DeveloperStorageItem[]
}

interface DeveloperMatchDescriptor {
  kind: DeveloperItemKind
  safety: DeveloperItemSafety
  toolName: string
  reasonKey: string
}

const DEVELOPER_REASON_KEYS = {
  codingAgent: 'Kodlama ajanı verisi, oturum kayıtları veya önbellek.',
  aiModel: 'Yerel yapay zeka model ağırlıkları veya önbelleği.',
  androidSdk: 'Android SDK veya emülatör imaj dosyaları.',
  androidCache: 'Yeniden oluşturulabilir Android, Gradle veya mobil derleme önbelleği.',
  ideData: 'Kod editörü veya IDE yapılandırma ve önbellek klasörü.',
  buildCache: 'Yeniden oluşturulabilir proje derleme veya paket önbelleği.',
  sdkRuntime: 'Geliştirici araç zinciri, SDK veya konteyner disk alanı.'
} as const

const GRADLE_PROJECT_MARKERS = new Set([
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'gradlew',
  'gradlew.bat',
  'androidmanifest.xml',
  'pubspec.yaml'
])

const ANDROID_SDK_SUBDIRS = new Set(['platforms', 'build-tools', 'platform-tools'])

const DOTNET_PROJECT_EXTENSIONS = ['.csproj', '.fsproj', '.vbproj', '.sln']

const JS_BUILD_CACHE_NAMES = new Map<string, string>([
  ['node_modules', 'Node.js Modules'],
  ['.next', 'Next.js Build Cache'],
  ['.nuxt', 'Nuxt Build Cache'],
  ['.turbo', 'Turborepo Cache'],
  ['.svelte-kit', 'SvelteKit Build Cache'],
  ['.angular', 'Angular Cache'],
  ['.parcel-cache', 'Parcel Cache'],
  ['.vite', 'Vite Cache']
])

const PYTHON_CACHE_NAMES = new Map<string, string>([
  ['__pycache__', 'Python Bytecode Cache'],
  ['.pytest_cache', 'Pytest Cache'],
  ['.mypy_cache', 'Mypy Cache'],
  ['.ruff_cache', 'Ruff Cache']
])

const PATH_SUFFIX_RULES: Array<{
  suffix: string[]
  descriptor: DeveloperMatchDescriptor
}> = [
  // Coding agents (explicitly including T3 Code, Duskbot, Grokbot)
  { suffix: ['.t3'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'T3 Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 't3code'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'T3 Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 't3code-v2'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'T3 Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 't3 code (alpha)'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'T3 Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'programs', 't3code'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'T3 Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 't3code-updater'], descriptor: { kind: 'coding-agent', safety: 'safe-cache', toolName: 'T3 Code Updater', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.duskbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Duskbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'dusk bot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Duskbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'duskbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Duskbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'duskbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Duskbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'dusk bot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Duskbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.grok'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Grokbot / Grok CLI', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.grokbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Grokbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'grokbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Grokbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'grokbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Grokbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.claude'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Claude Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'claude'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Claude Desktop / Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'anthropicclaude'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Claude Desktop / Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.codex'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenAI Codex', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.gemini'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Gemini CLI', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.antigravity'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Antigravity', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'antigravity'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Antigravity', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'programs', 'antigravity'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Antigravity', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.cursor'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Cursor', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'cursor'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Cursor', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'programs', 'cursor'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Cursor', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.windsurf'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Windsurf', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.codeium'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Windsurf / Codeium', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'windsurf'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Windsurf', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'programs', 'windsurf'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Windsurf', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.config', 'opencode'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenCode', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.local', 'share', 'opencode'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenCode', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'opencode'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenCode', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'ai.opencode.desktop'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenCode', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'block', 'goose'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Goose (Block)', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'goose-code'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Goose', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.openclaw'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenClaw', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.clawdbot'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Clawdbot', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'openclawtray'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenClaw', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'local', 'openclawtray'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'OpenClaw', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.aider'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Aider', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.continue'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Continue', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['globalstorage', 'saoudrizwan.claude-dev'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Cline', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['globalstorage', 'rooveterinaryinc.roo-cline'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Roo Code', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.kiro'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Kiro', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'kiro'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Kiro', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['.trae'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Trae', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  { suffix: ['appdata', 'roaming', 'trae'], descriptor: { kind: 'coding-agent', safety: 'review-data', toolName: 'Trae', reasonKey: DEVELOPER_REASON_KEYS.codingAgent } },
  // Local AI model caches
  { suffix: ['.ollama', 'models'], descriptor: { kind: 'ai-model-cache', safety: 'review-data', toolName: 'Ollama Models', reasonKey: DEVELOPER_REASON_KEYS.aiModel } },
  { suffix: ['.lmstudio'], descriptor: { kind: 'ai-model-cache', safety: 'review-data', toolName: 'LM Studio', reasonKey: DEVELOPER_REASON_KEYS.aiModel } },
  { suffix: ['.cache', 'lm-studio'], descriptor: { kind: 'ai-model-cache', safety: 'review-data', toolName: 'LM Studio', reasonKey: DEVELOPER_REASON_KEYS.aiModel } },
  { suffix: ['.cache', 'huggingface'], descriptor: { kind: 'ai-model-cache', safety: 'review-data', toolName: 'Hugging Face Cache', reasonKey: DEVELOPER_REASON_KEYS.aiModel } },
  { suffix: ['.cache', 'torch'], descriptor: { kind: 'ai-model-cache', safety: 'review-data', toolName: 'PyTorch Cache', reasonKey: DEVELOPER_REASON_KEYS.aiModel } },
  { suffix: ['.cache', 'whisper'], descriptor: { kind: 'ai-model-cache', safety: 'review-data', toolName: 'Whisper Cache', reasonKey: DEVELOPER_REASON_KEYS.aiModel } },
  // Android & mobile SDKs / caches
  { suffix: ['appdata', 'local', 'android', 'sdk'], descriptor: { kind: 'android-mobile', safety: 'review-data', toolName: 'Android SDK', reasonKey: DEVELOPER_REASON_KEYS.androidSdk } },
  { suffix: ['.android', 'avd'], descriptor: { kind: 'android-mobile', safety: 'review-data', toolName: 'Android Emulator AVDs', reasonKey: DEVELOPER_REASON_KEYS.androidSdk } },
  { suffix: ['.gradle', 'caches'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Gradle Cache', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  { suffix: ['.gradle', 'wrapper', 'dists'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Gradle Wrapper Distributions', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  { suffix: ['.gradle', 'daemon'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Gradle Daemon Logs', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  { suffix: ['.android', 'build-cache'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Android Build Cache', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  { suffix: ['.android', 'cache'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Android Cache', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  { suffix: ['appdata', 'local', 'pub', 'cache'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Flutter / Dart Pub Cache', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  { suffix: ['.pub-cache'], descriptor: { kind: 'android-mobile', safety: 'safe-cache', toolName: 'Flutter / Dart Pub Cache', reasonKey: DEVELOPER_REASON_KEYS.androidCache } },
  // IDEs & coding editors
  { suffix: ['.vscode'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'VS Code Extensions', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  { suffix: ['.vscode-insiders'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'VS Code Insiders', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  { suffix: ['appdata', 'roaming', 'code'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'VS Code', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  { suffix: ['appdata', 'local', 'jetbrains'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'JetBrains IDEs', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  { suffix: ['appdata', 'roaming', 'jetbrains'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'JetBrains IDEs', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  { suffix: ['appdata', 'local', 'zed'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'Zed Editor', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  { suffix: ['appdata', 'roaming', 'zed'], descriptor: { kind: 'ide-editor', safety: 'review-data', toolName: 'Zed Editor', reasonKey: DEVELOPER_REASON_KEYS.ideData } },
  // Global package & build caches
  { suffix: ['appdata', 'local', 'npm-cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'npm Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['appdata', 'roaming', 'npm-cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'npm Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.npm'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'npm Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['appdata', 'local', 'pnpm', 'store'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'pnpm Store', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.pnpm-store'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'pnpm Store', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['appdata', 'local', 'yarn', 'cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Yarn Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.yarn', 'cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Yarn Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.bun', 'install', 'cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Bun Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['appdata', 'local', 'pip', 'cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'pip Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['appdata', 'local', 'uv', 'cache'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'uv Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.cache', 'pip'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'pip Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.cache', 'uv'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'uv Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.cargo', 'registry'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Cargo Registry Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.cargo', 'git'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Cargo Git Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.nuget', 'packages'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'NuGet Package Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['.m2', 'repository'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Maven Repository Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  { suffix: ['go', 'pkg', 'mod'], descriptor: { kind: 'build-cache', safety: 'safe-cache', toolName: 'Go Module Cache', reasonKey: DEVELOPER_REASON_KEYS.buildCache } },
  // SDKs, toolchains & containers
  { suffix: ['.rustup'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'Rustup Toolchains', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['.nvm'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'nvm', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['.fnm'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'fnm', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['.volta'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'Volta', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['.pyenv'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'pyenv', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['miniconda3'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'Miniconda', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['anaconda3'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'Anaconda', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } },
  { suffix: ['appdata', 'local', 'docker'], descriptor: { kind: 'sdk-toolchain', safety: 'caution-runtime', toolName: 'Docker Desktop Data', reasonKey: DEVELOPER_REASON_KEYS.sdkRuntime } }
]

function hasPathSuffix(segments: readonly string[], suffix: readonly string[]): boolean {
  if (segments.length < suffix.length) return false
  const offset = segments.length - suffix.length
  for (let index = 0; index < suffix.length; index += 1) {
    if (segments[offset + index] !== suffix[index]) return false
  }
  return true
}

function matchDeveloperDirectory(
  node: DiskStorageNode,
  parent: DiskStorageNode | null
): DeveloperMatchDescriptor | null {
  if (node.type !== 'directory' || node.sizeBytes <= 0) return null
  const segments = comparablePath(node.path).split('\\')
  const name = segments.at(-1) ?? ''
  const parentName = segments.at(-2) ?? ''

  for (const rule of PATH_SUFFIX_RULES) {
    if (hasPathSuffix(segments, rule.suffix)) return rule.descriptor
  }

  if (
    (parentName === 'google' && name.startsWith('androidstudio')) &&
    segments.length >= 4 &&
    segments.at(-4) === 'appdata' &&
    (segments.at(-3) === 'local' || segments.at(-3) === 'roaming')
  ) {
    return {
      kind: 'ide-editor',
      safety: 'review-data',
      toolName: 'Android Studio',
      reasonKey: DEVELOPER_REASON_KEYS.ideData
    }
  }

  const childNames = new Set(
    node.children.map((child) => child.name.toLocaleLowerCase('en-US'))
  )
  const siblingNames = parent
    ? new Set(parent.children.map((child) => child.name.toLocaleLowerCase('en-US')))
    : new Set<string>()

  if (
    name === 'sdk' &&
    parentName === 'android' &&
    [...ANDROID_SDK_SUBDIRS].some((entry) => childNames.has(entry))
  ) {
    return {
      kind: 'android-mobile',
      safety: 'review-data',
      toolName: 'Android SDK',
      reasonKey: DEVELOPER_REASON_KEYS.androidSdk
    }
  }

  if (name === '.dart_tool' || name === '.expo') {
    return {
      kind: 'android-mobile',
      safety: 'safe-cache',
      toolName: name === '.expo' ? 'Expo Cache' : 'Dart / Flutter Cache',
      reasonKey: DEVELOPER_REASON_KEYS.androidCache
    }
  }

  if (
    (name === '.gradle' || name === '.cxx' || name === 'build') &&
    [...GRADLE_PROJECT_MARKERS].some((marker) => siblingNames.has(marker))
  ) {
    return {
      kind: 'android-mobile',
      safety: 'safe-cache',
      toolName: name === '.cxx' ? 'Android Native Build (.cxx)' : 'Android / Gradle Build Output',
      reasonKey: DEVELOPER_REASON_KEYS.androidCache
    }
  }

  const jsTool = JS_BUILD_CACHE_NAMES.get(name)
  if (jsTool) {
    return {
      kind: 'build-cache',
      safety: 'safe-cache',
      toolName: jsTool,
      reasonKey: DEVELOPER_REASON_KEYS.buildCache
    }
  }

  const pythonTool = PYTHON_CACHE_NAMES.get(name)
  if (pythonTool) {
    return {
      kind: 'build-cache',
      safety: 'safe-cache',
      toolName: pythonTool,
      reasonKey: DEVELOPER_REASON_KEYS.buildCache
    }
  }

  if (name === 'target' && siblingNames.has('cargo.toml')) {
    return {
      kind: 'build-cache',
      safety: 'safe-cache',
      toolName: 'Rust Build Target',
      reasonKey: DEVELOPER_REASON_KEYS.buildCache
    }
  }

  if (
    (name === 'bin' || name === 'obj') &&
    [...siblingNames].some((sibling) =>
      DOTNET_PROJECT_EXTENSIONS.some((ext) => sibling.endsWith(ext))
    )
  ) {
    return {
      kind: 'build-cache',
      safety: 'safe-cache',
      toolName: '.NET Build Output',
      reasonKey: DEVELOPER_REASON_KEYS.buildCache
    }
  }

  if (
    (name === '.venv' || name === 'venv') &&
    (childNames.has('pyvenv.cfg') || childNames.has('scripts'))
  ) {
    return {
      kind: 'build-cache',
      safety: 'safe-cache',
      toolName: 'Python Virtualenv',
      reasonKey: DEVELOPER_REASON_KEYS.buildCache
    }
  }

  return null
}

function collectDeveloperStorageItems(
  nodes: readonly DiskStorageNode[]
): { items: DeveloperStorageItem[]; matchedPaths: Set<string> } {
  const items: DeveloperStorageItem[] = []
  const matchedPaths = new Set<string>()
  const pending: Array<{ node: DiskStorageNode; parent: DiskStorageNode | null }> = nodes.map(
    (node) => ({ node, parent: null })
  )
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current || current.node.type !== 'directory') continue
    const match = matchDeveloperDirectory(current.node, current.parent)
    if (match) {
      const normalized = comparablePath(current.node.path)
      matchedPaths.add(normalized)
      items.push({
        id: `dev:${normalized}`,
        name: current.node.name,
        path: current.node.path,
        sizeBytes: current.node.sizeBytes,
        allocatedSizeBytes: current.node.allocatedSizeBytes,
        kind: match.kind,
        safety: match.safety,
        toolName: match.toolName,
        reasonKey: match.reasonKey
      })
      continue
    }
    for (const child of current.node.children) {
      if (child.type === 'directory') {
        pending.push({ node: child, parent: current.node })
      }
    }
  }
  items.sort((left, right) => right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name))
  return { items, matchedPaths }
}

function normalizeLargeFilePath(filePath: string): string {
  return filePath.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

function isWithinPath(root: string, candidate: string): boolean {
  const normalizedRoot = normalizeLargeFilePath(root)
  const normalizedCandidate = normalizeLargeFilePath(candidate)
  return Boolean(normalizedRoot) &&
    (normalizedCandidate === normalizedRoot ||
      normalizedCandidate.startsWith(`${normalizedRoot}\\`))
}

function hasDownloadedInstallerLocation(filePath: string): boolean {
  const segments = normalizeLargeFilePath(filePath).split('\\')
  return segments.some((segment) => {
    const folded = segment.normalize('NFD').replace(/\p{Diacritic}/gu, '')
    return ['download', 'downloads', 'indirilenler'].includes(folded)
  })
}

function isLargeFileExtensionAllowed(name: string, filePath: string): boolean {
  const extensionIndex = name.lastIndexOf('.')
  const extension = extensionIndex < 0 ? '' : name.slice(extensionIndex).toLocaleLowerCase('en-US')
  if (GAME_ASSET_EXTENSIONS.has(extension) || !LARGE_FILE_EXTENSIONS.has(extension)) return false
  if (extension === '.exe' || extension === '.msi') {
    return /(?:setup|install)/i.test(name) || hasDownloadedInstallerLocation(filePath)
  }
  return true
}

export function filterLargeFiles(
  files: readonly Pick<
    DiskStorageNode,
    'name' | 'path' | 'type' | 'sizeBytes' | 'allocatedSizeBytes' | 'modifiedAt'
  >[],
  thresholdBytes: number,
  applications: readonly InstalledApplication[],
  excludedRoots: readonly string[] = []
): LargeFileItem[] {
  const applicationIndex = createApplicationPathIndex(applications)
  const candidates: LargeFileItem[] = []
  for (const file of files) {
    if (
      file.type !== 'file' ||
      file.sizeBytes < thresholdBytes ||
      !isLargeFileExtensionAllowed(file.name, file.path) ||
      classifyStorageFileWithIndex(file.path, applicationIndex).applicationId !== null
    ) {
      continue
    }

    const normalizedPath = normalizeLargeFilePath(file.path)
    const segments = normalizedPath.split('\\')
    if (
      segments.some((segment) => LARGE_FILE_EXCLUDED_SEGMENTS.has(segment)) ||
      segments.some(
        (segment, index) => segment === 'discans' && segments[index + 1] === 'quarantine'
      ) ||
      excludedRoots.some((root) => isWithinPath(root, file.path))
    ) {
      continue
    }

    const separatorIndex = Math.max(file.path.lastIndexOf('\\'), file.path.lastIndexOf('/'))
    candidates.push({
      name: file.name,
      path: file.path,
      folderPath: separatorIndex < 0 ? '' : file.path.slice(0, separatorIndex),
      sizeBytes: file.sizeBytes,
      allocatedSizeBytes: file.allocatedSizeBytes,
      modifiedAt: file.modifiedAt ?? 0
    })
  }
  return candidates
    .sort((left, right) => right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name))
    .slice(0, 100)
}

function comparablePath(value: string): string {
  return value.replace(/\//g, '\\').replace(/[\\]+$/, '').toLocaleLowerCase('en-US')
}

function applicationCategory(category: InstalledApplication['category']): StorageCategory {
  switch (category) {
    case 'game':
      return 'game'
    case 'mod':
      return 'mod-tool'
    case 'microsoft':
      return 'microsoft'
    case 'developer':
      return 'developer'
    case 'desktop-application':
      return 'application'
  }
}

interface ApplicationPathIndex {
  installRoots: Array<{ application: InstalledApplication; installPath: string }>
  appDataNames: Map<string, InstalledApplication>
}

function createApplicationPathIndex(
  applications: readonly InstalledApplication[]
): ApplicationPathIndex {
  const installedApplications = applications.filter(
    (application) => application.installationState === 'installed'
  )
  return {
    installRoots: installedApplications
      .filter((application) => application.installLocation)
      .map((application) => ({
        application,
        installPath: comparablePath(application.installLocation)
      }))
      .sort((left, right) => right.installPath.length - left.installPath.length),
    appDataNames: new Map(
      installedApplications.map((application) => [
        application.name.replace(/[^\p{L}\p{N}]/gu, '').toLocaleLowerCase('en-US'),
        application
      ])
    )
  }
}

function matchApplicationDataPath(
  filePath: string,
  appDataNames: ReadonlyMap<string, InstalledApplication>
): InstalledApplication | undefined {
  const segments = comparablePath(filePath).split('\\')
  const appDataIndex = segments.findIndex((segment) => segment === 'appdata')
  if (
    appDataIndex < 0 ||
    !['local', 'roaming'].includes(segments[appDataIndex + 1] ?? '')
  ) {
    return undefined
  }
  for (const segment of segments.slice(appDataIndex + 2)) {
    const application = appDataNames.get(segment.replace(/[^\p{L}\p{N}]/gu, ''))
    if (application) return application
  }
  return undefined
}

function classifyStorageFileWithIndex(
  filePath: string,
  index: ApplicationPathIndex,
  largeFilePaths: ReadonlySet<string> = new Set()
): StorageFileClassification {
  const normalizedPath = comparablePath(filePath)
  const matchingInstallation = index.installRoots.find(
    ({ installPath }) =>
      normalizedPath === installPath || normalizedPath.startsWith(`${installPath}\\`)
  )?.application
  const application =
    matchingInstallation ?? matchApplicationDataPath(filePath, index.appDataNames)
  if (application) {
    return { category: applicationCategory(application.category), applicationId: application.id }
  }

  if (largeFilePaths.has(normalizeLargeFilePath(filePath))) {
    return { category: 'media', applicationId: null }
  }
  const fileName = normalizedPath.split('\\').at(-1) ?? ''
  const extensionIndex = fileName.lastIndexOf('.')
  const extension = extensionIndex < 0 ? '' : fileName.slice(extensionIndex)
  if (DOCUMENT_EXTENSIONS.has(extension)) return { category: 'document', applicationId: null }
  return { category: 'other', applicationId: null }
}

export function classifyStorageFile(
  filePath: string,
  _sizeBytes: number,
  applications: readonly InstalledApplication[]
): StorageFileClassification {
  return classifyStorageFileWithIndex(filePath, createApplicationPathIndex(applications))
}

export function classifyStorageInventory(
  nodes: readonly DiskStorageNode[],
  applications: readonly InstalledApplication[],
  largeFilePaths: ReadonlySet<string> = new Set()
): StorageInventoryClassification {
  const categoriesByPath = new Map<string, StorageCategory>()
  const categoryBytes: StorageCategoryTotals = {
    game: 0,
    application: 0,
    microsoft: 0,
    modTool: 0,
    developer: 0,
    document: 0,
    media: 0,
    other: 0
  }
  const applicationSizes: Record<string, number> = {}
  const applicationAllocatedSizes: Record<string, number> = {}
  const applicationIndex = createApplicationPathIndex(applications)
  const { items: developerItems, matchedPaths: developerPaths } =
    collectDeveloperStorageItems(nodes)
  const normalizedLargeFilePaths = new Set(
    [...largeFilePaths].map((filePath) => normalizeLargeFilePath(filePath))
  )
  const isInsideDeveloperPath = (filePath: string): boolean => {
    if (developerPaths.size === 0) return false
    let current = comparablePath(filePath)
    while (true) {
      if (developerPaths.has(current)) return true
      const sep = current.lastIndexOf('\\')
      if (sep <= 0) return false
      current = current.slice(0, sep)
    }
  }
  const directoryTotals = new Map<DiskStorageNode, StorageCategoryTotals>()
  const directoryHasApplication = new Map<DiskStorageNode, boolean>()
  const directoryHasDeveloper = new Map<DiskStorageNode, boolean>()
  const ordered: DiskStorageNode[] = []
  const pending = [...nodes]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) continue
    ordered.push(node)
    pending.push(...node.children)
  }
  for (const node of ordered.reverse()) {
    if (node.type === 'file') {
      const baseClassification = classifyStorageFileWithIndex(
        node.path,
        applicationIndex,
        normalizedLargeFilePaths
      )
      const classification =
        baseClassification.applicationId === null && isInsideDeveloperPath(node.path)
          ? { category: 'developer' as StorageCategory, applicationId: null }
          : baseClassification
      categoriesByPath.set(node.path, classification.category)
      directoryHasApplication.set(node, classification.applicationId !== null)
      directoryHasDeveloper.set(node, classification.category === 'developer')
      const key = classification.category === 'mod-tool' ? 'modTool' : classification.category
      categoryBytes[key] += node.sizeBytes
      if (classification.applicationId) {
        applicationSizes[classification.applicationId] =
          (applicationSizes[classification.applicationId] ?? 0) + node.sizeBytes
        applicationAllocatedSizes[classification.applicationId] =
          (applicationAllocatedSizes[classification.applicationId] ?? 0) + node.allocatedSizeBytes
      }
      continue
    }

    const totals: StorageCategoryTotals = {
      game: 0,
      application: 0,
      microsoft: 0,
      modTool: 0,
      developer: 0,
      document: 0,
      media: 0,
      other: 0
    }
    for (const child of node.children) {
      if (child.type === 'file') {
        const category = categoriesByPath.get(child.path) ?? 'other'
        totals[category === 'mod-tool' ? 'modTool' : category] += child.sizeBytes
      } else {
        const childTotals = directoryTotals.get(child)
        if (childTotals) {
          for (const key of Object.keys(totals) as Array<keyof StorageCategoryTotals>) {
            totals[key] += childTotals[key]
          }
        }
      }
    }
    directoryTotals.set(node, totals)
    directoryHasApplication.set(
      node,
      node.children.some((child) => directoryHasApplication.get(child) === true)
    )
    directoryHasDeveloper.set(
      node,
      developerPaths.has(comparablePath(node.path)) ||
        node.children.some((child) => directoryHasDeveloper.get(child) === true)
    )
    let dominantCategory: keyof StorageCategoryTotals = 'other'
    for (const [category, size] of Object.entries(totals) as Array<
      [keyof StorageCategoryTotals, number]
    >) {
      if (size > totals[dominantCategory]) dominantCategory = category
    }
    categoriesByPath.set(node.path, dominantCategory === 'modTool' ? 'mod-tool' : dominantCategory)
  }

  const unknownFolders: StorageFolderSummary[] = []
  const unknownPending = [...nodes]
  while (unknownPending.length > 0) {
    const node = unknownPending.pop()
    if (!node || node.type !== 'directory') continue
    if (developerPaths.has(comparablePath(node.path))) continue
    const owned =
      classifyStorageFileWithIndex(node.path, applicationIndex).applicationId !== null
    const segments = comparablePath(node.path).split('\\')
    const isUserProfile = segments.at(-2) === 'users'
    if (
      !owned &&
      !directoryHasApplication.get(node) &&
      !directoryHasDeveloper.get(node) &&
      !isUserProfile &&
      node.sizeBytes > UNKNOWN_FOLDER_THRESHOLD_BYTES &&
      !CONTAINER_DIRECTORY_NAMES.has(node.name.toLocaleLowerCase('en-US'))
    ) {
      unknownFolders.push({
        name: node.name,
        path: node.path,
        sizeBytes: node.sizeBytes,
        allocatedSizeBytes: node.allocatedSizeBytes,
        confidence: 'medium',
        reason: 'Did not match any installed application; unrecognized folder over 1 GB.'
      })
      continue
    }
    unknownPending.push(...node.children)
  }

  return {
    categoriesByPath,
    categoryBytes,
    applicationSizes,
    applicationAllocatedSizes,
    unknownFolders: unknownFolders.sort((left, right) => right.sizeBytes - left.sizeBytes),
    developerItems
  }
}

export function summarizeDiskStorageFiles(
  nodes: readonly DiskStorageNode[]
): StorageCategoryFileSummaries {
  const createSummary = (): DiskStorageFileSummary => ({
    count: 0,
    largeFileBytes: 0,
    topFiles: []
  })
  const summaries: StorageCategoryFileSummaries = {
    game: createSummary(),
    application: createSummary(),
    microsoft: createSummary(),
    'mod-tool': createSummary(),
    developer: createSummary(),
    document: createSummary(),
    media: createSummary(),
    other: createSummary()
  }
  const recordLargestFile = (
    topFiles: DiskStorageFileSummary['topFiles'],
    node: DiskStorageNode
  ) => {
    const index = topFiles.findIndex(
      (file) =>
        node.sizeBytes > file.sizeBytes ||
        (node.sizeBytes === file.sizeBytes && node.name.localeCompare(file.name) < 0)
    )
    if (index === -1) {
      if (topFiles.length < 4) {
        topFiles.push({
          name: node.name,
          path: node.path,
          sizeBytes: node.sizeBytes,
          category: node.category
        })
      }
      return
    }
    topFiles.splice(index, 0, {
      name: node.name,
      path: node.path,
      sizeBytes: node.sizeBytes,
      category: node.category
    })
    if (topFiles.length > 4) topFiles.pop()
  }

  const pending = [...nodes]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) continue
    if (node.type === 'file') {
      summaries[node.category].count += 1
      recordLargestFile(summaries[node.category].topFiles, node)
      if (node.category === 'media') {
        summaries.media.largeFileBytes += node.sizeBytes
      }
    } else {
      pending.push(...node.children)
    }
  }
  return summaries
}

export function removeDiskStoragePathsLocally(
  result: DiskStorageResult,
  targetPaths: readonly string[],
  applications: readonly InstalledApplication[]
): {
  result: DiskStorageResult
  removedNodes: DiskStorageNode[]
  missedPaths: string[]
} {
  const uniqueTargets: Array<{ original: string; normalized: string }> = []
  const seen = new Set<string>()
  for (const targetPath of targetPaths) {
    const normalized = comparablePath(targetPath)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    uniqueTargets.push({ original: targetPath, normalized })
  }
  uniqueTargets.sort((left, right) => left.normalized.length - right.normalized.length)

  const minimalTargets: Array<{ original: string; normalized: string }> = []
  for (const target of uniqueTargets) {
    if (minimalTargets.some((parent) => isSameOrDescendantPath(parent.normalized, target.normalized))) {
      continue
    }
    minimalTargets.push(target)
  }

  let currentResult = result
  const removedNodes: DiskStorageNode[] = []
  const missedPaths: string[] = []
  for (const target of minimalTargets) {
    const update = removeDiskStoragePathLocally(currentResult, target.original, applications)
    if (update) {
      currentResult = update.result
      removedNodes.push(update.removedNode)
    } else {
      missedPaths.push(target.original)
    }
  }
  return { result: currentResult, removedNodes, missedPaths }
}

export function removeDiskStoragePathLocally(
  result: DiskStorageResult,
  targetPath: string,
  applications: readonly InstalledApplication[]
): { result: DiskStorageResult; removedNode: DiskStorageNode } | null {
  const normalizedTarget = comparablePath(targetPath)

  function removeFromNodes(nodes: DiskStorageNode[]): {
    nodes: DiskStorageNode[]
    removedNode: DiskStorageNode | null
  } {
    const remaining: DiskStorageNode[] = []
    let changed = false
    let removedNode: DiskStorageNode | null = null
    for (const node of nodes) {
      if (comparablePath(node.path) === normalizedTarget) {
        removedNode = node
        changed = true
        continue
      }

      const childResult =
        node.type === 'directory'
          ? removeFromNodes(node.children)
          : { nodes: node.children, removedNode: null }
      if (childResult.removedNode) {
        changed = true
        removedNode = childResult.removedNode
        remaining.push({
          ...node,
          children: childResult.nodes,
          sizeBytes: Math.max(0, node.sizeBytes - removedNode.sizeBytes),
          allocatedSizeBytes: Math.max(0, node.allocatedSizeBytes - removedNode.allocatedSizeBytes),
          fileCount: Math.max(0, node.fileCount - removedNode.fileCount),
          folderCount: Math.max(
            0,
            node.folderCount -
              removedNode.folderCount -
              (removedNode.type === 'directory' ? 1 : 0)
          )
        })
      } else {
        remaining.push(node)
      }
    }
    return {
      nodes: changed ? remaining : nodes,
      removedNode
    }
  }

  const removal = removeFromNodes(result.children)
  const { nodes: children, removedNode } = removal
  if (!removedNode) return null

  const largeFiles = result.largeFiles?.filter(
    (file) =>
      !isSameOrDescendantPath(normalizedTarget, comparablePath(file.path))
  )
  const classification = classifyStorageInventory(
    children,
    applications,
    new Set(largeFiles?.map((file) => file.path) ?? [])
  )
  function updateDirectoryCategories(nodes: DiskStorageNode[]): DiskStorageNode[] {
    return nodes.map((node) => ({
      ...node,
      category: classification.categoriesByPath.get(node.path) ?? node.category,
      children: node.type === 'directory' ? updateDirectoryCategories(node.children) : node.children
    }))
  }

  return {
    removedNode,
    result: {
      ...result,
      children: updateDirectoryCategories(children),
      totalBytes: Math.max(0, result.totalBytes - removedNode.sizeBytes),
      allocatedTotalBytes: Math.max(
        0,
        result.allocatedTotalBytes - removedNode.allocatedSizeBytes
      ),
      fileCount: Math.max(0, result.fileCount - removedNode.fileCount),
      folderCount: Math.max(
        0,
        result.folderCount - removedNode.folderCount - (removedNode.type === 'directory' ? 1 : 0)
      ),
      categoryBytes: classification.categoryBytes,
      applicationSizes: classification.applicationSizes,
      applicationAllocatedSizes: classification.applicationAllocatedSizes,
      unknownFolders: classification.unknownFolders,
      developerItems: classification.developerItems,
      largeFiles
    }
  }
}

function isSameOrDescendantPath(parentPath: string, candidatePath: string): boolean {
  return candidatePath === parentPath || candidatePath.startsWith(`${parentPath}\\`)
}

export interface DiskStorageScanOptions {
  includeHiddenSystem: boolean
  maxDepth: number
  excludedFolders: string[]
}

export interface DuplicateFileGroup {
  id: string
  sizeBytes: number
  files: string[]
}

export interface DuplicateScanResult {
  scanId: string
  groups: DuplicateFileGroup[]
  totalWastedBytes: number
  scannedFiles: number
  skippedCount: number
}

export function selectDuplicateRemovals(
  groups: readonly DuplicateFileGroup[],
  modifiedByPath: ReadonlyMap<string, number>,
  strategy: 'keep-newest' | 'keep-oldest'
): string[] {
  const toRemove: string[] = []
  for (const group of groups) {
    if (group.files.length < 2) continue
    let keepIndex = 0
    for (let index = 1; index < group.files.length; index += 1) {
      const candidatePath = group.files[index]
      const keepPath = group.files[keepIndex]
      const candidateTime = modifiedByPath.get(comparablePath(candidatePath)) ?? 0
      const keepTime = modifiedByPath.get(comparablePath(keepPath)) ?? 0
      if (strategy === 'keep-newest') {
        if (
          candidateTime > keepTime ||
          (candidateTime === keepTime &&
            candidatePath.localeCompare(keepPath) < 0)
        ) {
          keepIndex = index
        }
      } else {
        const candidateHasTime = candidateTime > 0
        const keepHasTime = keepTime > 0
        if (
          (candidateHasTime && !keepHasTime) ||
          (candidateHasTime && keepHasTime && candidateTime < keepTime) ||
          (candidateTime === keepTime &&
            candidatePath.localeCompare(keepPath) < 0)
        ) {
          keepIndex = index
        }
      }
    }
    for (let index = 0; index < group.files.length; index += 1) {
      if (index !== keepIndex) toRemove.push(group.files[index])
    }
  }
  return toRemove
}

export type FileAgeFilter = 'all' | '6m' | '1y'

export interface ScanSearchHit {
  name: string
  path: string
  folderPath: string
  type: 'directory' | 'file'
  sizeBytes: number
  allocatedSizeBytes: number
  modifiedAt: number
  category: StorageCategory
  extension: string
}

export interface FileExtensionSummary {
  extension: string
  fileCount: number
  totalBytes: number
  allocatedBytes: number
}

const DAY_MS = 24 * 60 * 60 * 1000

function getFileExtensionKey(name: string): string {
  const dotIndex = name.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === name.length - 1) return '(none)'
  return name.slice(dotIndex).toLocaleLowerCase('en-US')
}

function getParentFolderPath(filePath: string): string {
  const separatorIndex = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  return separatorIndex < 0 ? '' : filePath.slice(0, separatorIndex)
}

export function searchScannedNodes(
  nodes: readonly DiskStorageNode[],
  options: {
    query?: string
    extension?: string | null
    ageFilter?: FileAgeFilter
    minBytes?: number
    nowMs?: number
    limit?: number
  } = {}
): { hits: ScanSearchHit[]; totalMatched: number } {
  const query = (options.query ?? '').trim().toLocaleLowerCase('en-US')
  const extensionFilter =
    options.extension && options.extension.trim()
      ? options.extension.trim().toLocaleLowerCase('en-US')
      : null
  const ageFilter: FileAgeFilter = options.ageFilter ?? 'all'
  const minBytes = Math.max(0, options.minBytes ?? 0)
  const nowMs = options.nowMs ?? Date.now()
  const limit = Math.max(1, options.limit ?? 200)
  const ageThresholdMs =
    ageFilter === '1y' ? 365 * DAY_MS : ageFilter === '6m' ? 180 * DAY_MS : 0

  const hits: ScanSearchHit[] = []
  const stack: DiskStorageNode[] = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (node.type === 'directory') {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index])
      }
    }
    if (node.sizeBytes < minBytes) continue
    const extension = node.type === 'file' ? getFileExtensionKey(node.name) : ''
    if (extensionFilter !== null) {
      if (node.type !== 'file' || extension !== extensionFilter) continue
    }
    const modifiedAt = node.modifiedAt ?? 0
    if (ageThresholdMs > 0) {
      if (modifiedAt <= 0 || nowMs - modifiedAt < ageThresholdMs) continue
    }
    if (query) {
      const lowerName = node.name.toLocaleLowerCase('en-US')
      const lowerPath = node.path.toLocaleLowerCase('en-US')
      if (!lowerName.includes(query) && !lowerPath.includes(query)) continue
    }
    hits.push({
      name: node.name,
      path: node.path,
      folderPath: getParentFolderPath(node.path),
      type: node.type,
      sizeBytes: node.sizeBytes,
      allocatedSizeBytes: node.allocatedSizeBytes,
      modifiedAt,
      category: node.category,
      extension
    })
  }
  hits.sort((left, right) => right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name))
  return {
    hits: hits.slice(0, limit),
    totalMatched: hits.length
  }
}

export function summarizeFileExtensions(
  nodes: readonly DiskStorageNode[],
  limit = 30
): FileExtensionSummary[] {
  const byExtension = new Map<string, FileExtensionSummary>()
  const stack: DiskStorageNode[] = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (node.type === 'directory') {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index])
      }
      continue
    }
    const extension = getFileExtensionKey(node.name)
    let entry = byExtension.get(extension)
    if (!entry) {
      entry = { extension, fileCount: 0, totalBytes: 0, allocatedBytes: 0 }
      byExtension.set(extension, entry)
    }
    entry.fileCount += 1
    entry.totalBytes += node.sizeBytes
    entry.allocatedBytes += node.allocatedSizeBytes
  }
  return [...byExtension.values()]
    .sort(
      (left, right) =>
        right.totalBytes - left.totalBytes ||
        right.fileCount - left.fileCount ||
        left.extension.localeCompare(right.extension)
    )
    .slice(0, Math.max(1, limit))
}

export function findAncestorChain(
  nodes: readonly DiskStorageNode[],
  targetPath: string
): DiskStorageNode[] | null {
  const normalizedTarget = comparablePath(targetPath)
  if (!normalizedTarget) return null
  const stack: Array<{ node: DiskStorageNode; chain: DiskStorageNode[] }> = []
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    stack.push({ node: nodes[index], chain: [] })
  }
  while (stack.length > 0) {
    const frame = stack.pop()
    if (!frame) continue
    const nodeKey = comparablePath(frame.node.path)
    if (nodeKey === normalizedTarget) {
      return frame.node.type === 'directory' ? [...frame.chain, frame.node] : frame.chain
    }
    if (
      frame.node.type === 'directory' &&
      isSameOrDescendantPath(nodeKey, normalizedTarget)
    ) {
      const nextChain = [...frame.chain, frame.node]
      for (let index = frame.node.children.length - 1; index >= 0; index -= 1) {
        stack.push({ node: frame.node.children[index], chain: nextChain })
      }
    }
  }
  return null
}

export interface DiskStorageBaselineEntry {
  path: string
  name: string
  sizeBytes: number
  fileCount: number
  category: StorageCategory
}

export interface DiskStorageBaseline {
  rootPath: string
  scannedAt: number
  totalBytes: number
  fileCount: number
  entries: DiskStorageBaselineEntry[]
}

export interface DiskStorageGrowthEntry {
  path: string
  name: string
  category: StorageCategory
  previousBytes: number
  currentBytes: number
  deltaBytes: number
  change: 'grew' | 'shrank' | 'new' | 'removed'
}

export interface DiskStorageGrowthDiff {
  previousScannedAt: number
  currentScannedAt: number
  previousTotalBytes: number
  currentTotalBytes: number
  netDeltaBytes: number
  growing: DiskStorageGrowthEntry[]
  shrinking: DiskStorageGrowthEntry[]
}

function collectDepthLimitedDirectories(
  nodes: readonly DiskStorageNode[],
  maxDepth = 4
): DiskStorageNode[] {
  const dirs: DiskStorageNode[] = []
  const stack: Array<{ node: DiskStorageNode; depth: number }> = []
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    stack.push({ node: nodes[index], depth: 1 })
  }
  while (stack.length > 0) {
    const frame = stack.pop()
    if (!frame || frame.node.type !== 'directory' || frame.depth > maxDepth) continue
    dirs.push(frame.node)
    if (frame.depth < maxDepth) {
      for (let index = frame.node.children.length - 1; index >= 0; index -= 1) {
        if (frame.node.children[index].type === 'directory') {
          stack.push({ node: frame.node.children[index], depth: frame.depth + 1 })
        }
      }
    }
  }
  return dirs
}

export function captureDiskStorageBaseline(
  result: DiskStorageResult,
  scannedAt: number,
  maxEntries = 1500,
  minEntryBytes = 1024 * 1024
): DiskStorageBaseline {
  const entries = collectDepthLimitedDirectories(result.children, 4)
    .filter((node) => node.sizeBytes >= minEntryBytes)
    .sort((left, right) => right.sizeBytes - left.sizeBytes || left.path.localeCompare(right.path))
    .slice(0, Math.max(1, maxEntries))
    .map((node) => ({
      path: node.path,
      name: node.name,
      sizeBytes: node.sizeBytes,
      fileCount: node.fileCount,
      category: node.category
    }))

  return {
    rootPath: result.rootPath,
    scannedAt,
    totalBytes: result.totalBytes,
    fileCount: result.fileCount,
    entries
  }
}

function pruneRedundantAncestors(
  entries: DiskStorageGrowthEntry[]
): DiskStorageGrowthEntry[] {
  const normalized = entries.map((entry) => ({
    entry,
    key: comparablePath(entry.path),
    absDelta: Math.abs(entry.deltaBytes)
  }))
  return normalized
    .filter((candidate) => {
      if (candidate.absDelta <= 0) return false
      const dominatedByDescendant = normalized.some(
        (other) =>
          other.key !== candidate.key &&
          isSameOrDescendantPath(candidate.key, other.key) &&
          other.absDelta >= candidate.absDelta * 0.95
      )
      return !dominatedByDescendant
    })
    .map((item) => item.entry)
}

export function computeDiskStorageGrowthDiff(
  previous: DiskStorageBaseline,
  current: DiskStorageResult,
  currentScannedAt: number,
  minDeltaBytes = 5 * 1024 ** 2,
  maxItemsPerSide = 40
): DiskStorageGrowthDiff {
  const previousMap = new Map<string, DiskStorageBaselineEntry>()
  for (const entry of previous.entries) {
    previousMap.set(comparablePath(entry.path), entry)
  }
  const currentMap = new Map<string, DiskStorageNode>()
  for (const node of collectDepthLimitedDirectories(current.children, 4)) {
    if (node.sizeBytes > 0) currentMap.set(comparablePath(node.path), node)
  }

  const allKeys = new Set<string>([...previousMap.keys(), ...currentMap.keys()])
  const growingRaw: DiskStorageGrowthEntry[] = []
  const shrinkingRaw: DiskStorageGrowthEntry[] = []

  for (const key of allKeys) {
    const prev = previousMap.get(key)
    const curr = currentMap.get(key)
    const previousBytes = prev?.sizeBytes ?? 0
    const currentBytes = curr?.sizeBytes ?? 0
    const deltaBytes = currentBytes - previousBytes
    if (Math.abs(deltaBytes) < minDeltaBytes) continue

    const entry: DiskStorageGrowthEntry = {
      path: curr?.path ?? prev!.path,
      name: curr?.name ?? prev!.name,
      category: curr?.category ?? prev!.category,
      previousBytes,
      currentBytes,
      deltaBytes,
      change: !prev
        ? 'new'
        : !curr
          ? 'removed'
          : deltaBytes > 0
            ? 'grew'
            : 'shrank'
    }
    if (deltaBytes > 0) growingRaw.push(entry)
    else shrinkingRaw.push(entry)
  }

  const growing = pruneRedundantAncestors(growingRaw)
    .sort((left, right) => right.deltaBytes - left.deltaBytes || left.name.localeCompare(right.name))
    .slice(0, Math.max(1, maxItemsPerSide))
  const shrinking = pruneRedundantAncestors(shrinkingRaw)
    .sort((left, right) => left.deltaBytes - right.deltaBytes || left.name.localeCompare(right.name))
    .slice(0, Math.max(1, maxItemsPerSide))

  return {
    previousScannedAt: previous.scannedAt,
    currentScannedAt,
    previousTotalBytes: previous.totalBytes,
    currentTotalBytes: current.totalBytes,
    netDeltaBytes: current.totalBytes - previous.totalBytes,
    growing,
    shrinking
  }
}

export interface DiskStorageAnalyzerApi {
  listLocations(): Promise<DiskStorageLocation[]>
  chooseFolder(): Promise<string | null>
  openInExplorer(target: DiskStorageItemReference): Promise<void>
  quarantineLargeFile(target: Extract<DiskStorageItemReference, { kind: 'scan-item' }>): Promise<{
    status: 'cancelled' | 'quarantined'
    recordId?: string
  }>
  quarantineBatch?: (
    scanId: string,
    paths: string[],
    labels?: NativeContextMenuLabels
  ) => Promise<{
    status: 'cancelled' | 'quarantined'
    recordId?: string
    removedPaths: string[]
    skippedCount: number
  }>
  removeCategoryItem(
    target: DiskStorageItemReference,
    action?: RemoveCategoryItemAction,
    labels?: NativeContextMenuLabels
  ): Promise<{
    status: 'cancelled' | 'quarantined' | 'deleted'
    recordId?: string
  }>
  scan(path: string, options?: DiskStorageScanOptions): Promise<DiskStorageScanSummary>
  probeFolderState(folderPath: string): Promise<DiskStorageFolderState>
  getDriveSpace?: (folderPath: string) => Promise<{
    driveTotalBytes: number | null
    driveFreeBytes: number | null
  }>
  findDuplicates(scanId: string): Promise<DuplicateScanResult>
  getResultChunk(scanId: string, offset: number, limit: number): Promise<DiskStorageNodeRecord[]>
  releaseResult(scanId: string): Promise<void>
  pauseScan(): Promise<void>
  resumeScan(): Promise<void>
  cancelScan(): Promise<void>
  onProgress(callback: (progress: DiskStorageProgress) => void): () => void
}
