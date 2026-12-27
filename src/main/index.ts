import path from 'node:path'
import { app, BrowserWindow, protocol, session } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { registerIpcHandlers } from './ipc'
import { createMainWindow, forceCloseWindow } from './window'
import { buildContentSecurityPolicy } from './services/security'
import { RecentProjectsStore } from './services/recentProjectsStore'
import { ProjectService } from './services/projectService'
import { ThumbnailService } from './services/thumbnailService'
import { ExportService } from './services/exportService'
import { AnalysisCache } from './services/analysisCache'
import { AnalysisJobQueue } from './services/analysisJobQueue'
import { WhisperModelService } from './services/whisperModelService'
import { WorkerService } from './services/workerService'
import {
  MediaStreamRegistry,
  PREVIEW_PROTOCOL_SCHEME,
  handlePreviewMediaRequest
} from './services/mediaProtocol'
import { logger } from './services/logger'

// Register the custom streaming scheme BEFORE app.whenReady().
// bypassCSP remains false so Content Security Policy still strictly governs access.
protocol.registerSchemesAsPrivileged([
  {
    scheme: PREVIEW_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false
    }
  }
])

// Keep only one primary desktop instance open at a time.
const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  let primaryWindow: BrowserWindow | null = null
  const mediaStreamRegistry = new MediaStreamRegistry()
  const exportService = new ExportService()
  let analysisJobQueue: AnalysisJobQueue | null = null
  let workerService: WorkerService | null = null

  app.on('second-instance', () => {
    if (!primaryWindow || primaryWindow.isDestroyed()) return
    if (primaryWindow.isMinimized()) primaryWindow.restore()
    primaryWindow.focus()
  })

  app.on('web-contents-created', (_event, contents) => {
    // Reject unexpected webview attachments across the entire application.
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
      logger.warn('security', 'Blocked unexpected webview attachment')
    })
  })

  app.on('will-quit', () => {
    analysisJobQueue?.dispose()
    workerService?.dispose()
    exportService.dispose()
    mediaStreamRegistry.clearAllTokens()
  })

  void app.whenReady().then(() => {
    const devServerUrl = process.env['ELECTRON_RENDERER_URL']
    const csp = buildContentSecurityPolicy({
      isDev: Boolean(devServerUrl),
      devServerUrl
    })

    // Register token-gated HTTP Byte-Range streaming handler for local video preview.
    protocol.handle(PREVIEW_PROTOCOL_SCHEME, (request) =>
      handlePreviewMediaRequest(request, mediaStreamRegistry)
    )

    // Apply Content Security Policy header to all app responses.
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp]
        }
      })
    })

    // Deny all sensitive runtime permission requests by default in Phase 1.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      logger.warn('security', 'Denied permission request', { permission })
      callback(false)
    })

    const recentStorePath = path.join(app.getPath('userData'), 'recent-projects.json')
    const recentProjectsStore = new RecentProjectsStore(recentStorePath)
    const projectService = new ProjectService(recentProjectsStore, {
      onAuthorizeMediaPaths: (paths) => mediaStreamRegistry.authorizePaths(paths)
    })

    const thumbnailCacheDir = path.join(app.getPath('userData'), 'thumbnails')
    const thumbnailService = new ThumbnailService(thumbnailCacheDir)
    void thumbnailService.pruneStaleCache()

    // M9 Phase 2: Lazy Python analysis worker + persistent cache + bounded job queue.
    // The Python worker is NOT started at launch; it starts only on demand.
    const analysisCache = new AnalysisCache(path.join(app.getPath('userData'), 'analysis-cache'))
    workerService = new WorkerService({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      onStatusChanged: (status) => {
        if (primaryWindow && !primaryWindow.isDestroyed()) {
          primaryWindow.webContents.send(IPC_CHANNELS.analysis.workerStatus, status)
        }
      }
    })
    const whisperModelService = new WhisperModelService(
      path.join(app.getPath('userData'), 'models', 'whisper'),
      workerService
    )
    analysisJobQueue = new AnalysisJobQueue({
      workerService,
      cache: analysisCache,
      whisperModelService,
      jobsFilePath: path.join(app.getPath('userData'), 'analysis-jobs.json'),
      maxConcurrency: 1,
      onJobUpdated: (job) => {
        if (primaryWindow && !primaryWindow.isDestroyed()) {
          primaryWindow.webContents.send(IPC_CHANNELS.analysis.jobUpdated, job)
        }
      }
    })
    void analysisJobQueue.initialize()

    registerIpcHandlers({
      projectService,
      thumbnailService,
      mediaStreamRegistry,
      exportService,
      workerService,
      analysisCache,
      analysisJobQueue,
      whisperModelService,
      onForceClose: forceCloseWindow
    })

    primaryWindow = createMainWindow({
      isProjectDirty: () => projectService.isDirty(),
      isSavingProject: () => projectService.isSaving(),
      hasActiveExport: () => exportService.hasActiveExport()
    })

    logger.info('app', 'ReelX main process ready', {
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        primaryWindow = createMainWindow({
          isProjectDirty: () => projectService.isDirty(),
          isSavingProject: () => projectService.isSaving(),
          hasActiveExport: () => exportService.hasActiveExport()
        })
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
