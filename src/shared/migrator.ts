export type MigrationStatus =
  | 'idle'
  | 'validating'
  | 'copying'
  | 'verifying'
  | 'switching'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface MigrationProgress {
  status: MigrationStatus
  progress: number
  copiedBytes: number
  totalBytes: number
  currentPath: string
  message: string
}

export interface MigrationRequest {
  sourcePath: string
  targetDirectory: string
}

export interface MigrationResult {
  status: 'completed' | 'cancelled'
  sourcePath: string
  targetPath: string
  movedBytes: number
  warning?: string
}

export interface MigrationDrive {
  path: string
  label: string
  totalBytes: number | null
  freeBytes: number | null
}

export interface MigratorApi {
  listDrives(): Promise<MigrationDrive[]>
  chooseSourceFolder(): Promise<string | null>
  chooseTargetDirectory(): Promise<string | null>
  migrate(request: MigrationRequest): Promise<MigrationResult>
  cancelMigration(): Promise<void>
  recoverMigration(request: MigrationRequest): Promise<MigrationResult>
  onProgress(callback: (progress: MigrationProgress) => void): () => void
}
