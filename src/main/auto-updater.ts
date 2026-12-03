import electronUpdater from 'electron-updater'
import type { UpdateInfo } from 'electron-updater'
import type { BrowserWindow } from 'electron'
import type { UpdateStatus } from '../shared/auto-updater'

const { autoUpdater } = electronUpdater

const STARTUP_DELAY_MS = 10_000
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const INITIAL_RETRY_DELAY_MS = 15_000
const MAX_RETRY_DELAY_MS = 30 * 60 * 1000

interface AutoUpdaterOptions {
  isPackaged: boolean
  automaticChecksEnabled: boolean
  getWindow: () => BrowserWindow | undefined
  isBusy: () => boolean
}

export interface AutoUpdaterController {
  getStatus(): UpdateStatus
  checkNow(): Promise<void>
  download(): Promise<void>
  install(): void
  setAutomaticChecksEnabled(enabled: boolean): void
  notifyActivityChanged(): void
}

function formatReleaseNotes(notes: UpdateInfo['releaseNotes']): string {
  if (typeof notes === 'string') return notes
  if (!Array.isArray(notes)) return ''
  return notes.map((entry) => entry.note).filter(Boolean).join('\n\n')
}

function retryDelay(attempt: number): number {
  return Math.min(INITIAL_RETRY_DELAY_MS * 2 ** Math.min(attempt, 7), MAX_RETRY_DELAY_MS)
}

export function initializeAutoUpdater(options: AutoUpdaterOptions): AutoUpdaterController {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false

  const supported = options.isPackaged && process.platform === 'win32'
  let automaticChecksEnabled = options.automaticChecksEnabled
  let checking = false
  let manualCheckPending = false
  let downloadRequested = false
  let downloadAttemptInProgress = false
  let updateDownloaded = false
  let checkRetryAttempt = 0
  let downloadRetryAttempt = 0
  let startupTimer: NodeJS.Timeout | undefined
  let intervalTimer: NodeJS.Timeout | undefined
  let checkRetryTimer: NodeJS.Timeout | undefined
  let downloadRetryTimer: NodeJS.Timeout | undefined
  let status: UpdateStatus = {
    phase: 'idle',
    supported,
    version: null,
    releaseNotes: '',
    percent: null,
    busy: options.isBusy(),
    error: null
  }

  function getStatus(): UpdateStatus {
    return { ...status, busy: options.isBusy() }
  }

  function publish(): void {
    status = { ...status, busy: options.isBusy() }
    const window = options.getWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
    window.webContents.send('auto-updater:status', status)
  }

  function setStatus(patch: Partial<UpdateStatus>): void {
    status = { ...status, ...patch }
    publish()
  }

  function clearTimer(timer: NodeJS.Timeout | undefined): void {
    if (timer) clearTimeout(timer)
  }

  function clearAutomaticTimers(): void {
    clearTimer(startupTimer)
    if (intervalTimer) clearInterval(intervalTimer)
    clearTimer(checkRetryTimer)
    startupTimer = undefined
    intervalTimer = undefined
    checkRetryTimer = undefined
  }

  function scheduleCheckRetry(): void {
    if (!supported || !automaticChecksEnabled || checkRetryTimer) return
    const delay = retryDelay(checkRetryAttempt)
    checkRetryAttempt += 1
    checkRetryTimer = setTimeout(() => {
      checkRetryTimer = undefined
      void runCheck(false)
    }, delay)
  }

  function scheduleDownloadRetry(): void {
    if (!supported || !downloadRequested || downloadRetryTimer) return
    const delay = retryDelay(downloadRetryAttempt)
    downloadRetryAttempt += 1
    downloadRetryTimer = setTimeout(() => {
      downloadRetryTimer = undefined
      void runDownload()
    }, delay)
    setStatus({ phase: 'retrying', percent: null, error: null })
  }

  function setUpdateAvailable(info: UpdateInfo): void {
    updateDownloaded = false
    checking = false
    manualCheckPending = false
    checkRetryAttempt = 0
    clearTimer(checkRetryTimer)
    checkRetryTimer = undefined
    setStatus({
      phase: 'available',
      version: info.version,
      releaseNotes: formatReleaseNotes(info.releaseNotes),
      percent: null,
      error: null
    })
  }

  function setUpToDate(): void {
    updateDownloaded = false
    checking = false
    manualCheckPending = false
    checkRetryAttempt = 0
    clearTimer(checkRetryTimer)
    checkRetryTimer = undefined
    setStatus({
      phase: 'up-to-date',
      version: null,
      releaseNotes: '',
      percent: null,
      error: null
    })
  }

  function handleCheckFailure(): void {
    if (!checking) return
    const showError = manualCheckPending
    checking = false
    manualCheckPending = false
    setStatus({
      phase: showError ? 'error' : 'idle',
      error: showError ? 'check-failed' : null,
      percent: null
    })
    scheduleCheckRetry()
  }

  function handleDownloadFailure(): void {
    if (!downloadAttemptInProgress) return
    downloadAttemptInProgress = false
    scheduleDownloadRetry()
  }

  async function runCheck(manual: boolean): Promise<void> {
    if (!supported || downloadRequested || updateDownloaded) return
    if (checking) {
      if (manual) manualCheckPending = true
      return
    }

    checking = true
    manualCheckPending = manual
    clearTimer(checkRetryTimer)
    checkRetryTimer = undefined
    setStatus({ phase: 'checking', percent: null, error: null })

    try {
      const result = await autoUpdater.checkForUpdates()
      if (!checking) return
      if (result === null) {
        handleCheckFailure()
      } else if (result.isUpdateAvailable) {
        setUpdateAvailable(result.updateInfo)
      } else {
        setUpToDate()
      }
    } catch (error) {
      console.warn('Update check failed.', error)
      handleCheckFailure()
    }
  }

  async function runDownload(): Promise<void> {
    if (!supported || !downloadRequested || downloadAttemptInProgress) return
    downloadAttemptInProgress = true
    setStatus({ phase: 'downloading', percent: 0, error: null })
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      console.warn('Update download failed; it will be retried.', error)
      handleDownloadFailure()
    }
  }

  autoUpdater.on('checking-for-update', () => {
    setStatus({ phase: 'checking', error: null })
  })
  autoUpdater.on('update-available', (info) => setUpdateAvailable(info))
  autoUpdater.on('update-not-available', () => setUpToDate())
  autoUpdater.on('download-progress', (progress) => {
    setStatus({ phase: 'downloading', percent: progress.percent })
  })
  autoUpdater.on('update-downloaded', (info) => {
    downloadRequested = false
    downloadAttemptInProgress = false
    updateDownloaded = true
    downloadRetryAttempt = 0
    clearTimer(downloadRetryTimer)
    downloadRetryTimer = undefined
    setStatus({
      phase: 'downloaded',
      version: info.version,
      releaseNotes: formatReleaseNotes(info.releaseNotes),
      percent: 100,
      error: null
    })
  })
  autoUpdater.on('error', (error) => {
    console.warn('Auto-updater operation failed.', error)
    if (downloadAttemptInProgress) {
      handleDownloadFailure()
    } else {
      handleCheckFailure()
    }
  })

  function setAutomaticChecksEnabled(enabled: boolean): void {
    automaticChecksEnabled = enabled
    clearAutomaticTimers()
    if (!supported || !enabled) return

    startupTimer = setTimeout(() => {
      startupTimer = undefined
      void runCheck(false)
    }, STARTUP_DELAY_MS)
    intervalTimer = setInterval(() => {
      void runCheck(false)
    }, CHECK_INTERVAL_MS)
  }

  const controller: AutoUpdaterController = {
    getStatus,
    checkNow: () => runCheck(true),
    download: async () => {
      if (!supported || status.phase !== 'available') return
      downloadRequested = true
      downloadRetryAttempt = 0
      await runDownload()
    },
    install: () => {
      if (status.phase !== 'downloaded') {
        throw new Error('No downloaded update is ready to install.')
      }
      if (options.isBusy()) {
        throw new Error('Wait for the active scan or migration to finish before installing.')
      }
      autoUpdater.quitAndInstall(false, true)
    },
    setAutomaticChecksEnabled,
    notifyActivityChanged: publish
  }

  setAutomaticChecksEnabled(automaticChecksEnabled)
  return controller
}
