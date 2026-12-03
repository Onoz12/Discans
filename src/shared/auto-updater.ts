export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'retrying'
  | 'downloaded'
  | 'up-to-date'
  | 'error'

export interface UpdateStatus {
  phase: UpdatePhase
  supported: boolean
  version: string | null
  releaseNotes: string
  percent: number | null
  busy: boolean
  error: 'check-failed' | null
}

export interface AutoUpdaterApi {
  getStatus(): Promise<UpdateStatus>
  checkNow(): Promise<void>
  download(): Promise<void>
  install(): Promise<void>
  onStatus(callback: (status: UpdateStatus) => void): () => void
}
