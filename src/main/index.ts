import path from 'node:path'
import { app, BrowserWindow, protocol, safeStorage, session } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { registerIpcHandlers } from './ipc'
import { createMainWindow, forceCloseWindow } from './window'
import { buildContentSecurityPolicy } from './services/security'
import { RecentProjectsStore } from './services/recentProjectsStore'
import { ProjectStorageStore, defaultProjectDirectory } from './services/projectStorageStore'
import { ReferenceLibrary, defaultReferenceDirectory } from './services/referenceLibrary'
import { ProjectService } from './services/projectService'
import { ThumbnailService } from './services/thumbnailService'
import { EditingToolsStore } from './services/editingToolsStore'
import { AutosaveService } from './services/autosaveService'
import { ExportService } from './services/exportService'
import { AnalysisCache } from './services/analysisCache'
import { AnalysisJobQueue } from './services/analysisJobQueue'
import { WhisperModelService } from './services/whisperModelService'
import { WorkerService } from './services/workerService'
import { AiCredentialStore } from './services/ai/credentialStore'
import { AiSettingsStore } from './services/ai/settingsStore'
import { GroqProvider } from './services/ai/groqProvider'
import { OllamaProvider } from './services/ai/ollamaProvider'
import { AiProviderService } from './services/ai/aiProviderService'
import { AiEditPlanStore } from './services/ai/editPlanStore'
import { AiEditPlanService } from './services/ai/editPlanService'
import { SceneUnderstandingStore } from './services/ai/sceneUnderstandingStore'
import { SceneUnderstandingService } from './services/ai/sceneUnderstandingService'
import { FootageUnderstandingStore } from './services/footageUnderstandingStore'
import { FootageUnderstandingService } from './services/footageUnderstandingService'
import { CreativePlanStore } from './services/ai/creativePlanStore'
import { CreativePlanService } from './services/ai/creativePlanService'
import { CreativeTimelineDraftService } from './services/ai/creativeTimelineDraftService'
import { TimelineDraftService } from './services/ai/timelineDraftService'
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
  let aiProviderService: AiProviderService | null = null
  let referenceLibrary: ReferenceLibrary | null = null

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
    referenceLibrary?.cancel()
    aiProviderService?.dispose()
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
    const storageStore = new ProjectStorageStore(
      path.join(app.getPath('userData'), 'project-storage.json'),
      defaultProjectDirectory(process.platform, app.getPath('documents'))
    )
    const projectService = new ProjectService(recentProjectsStore, {
      storageStore,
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

    // M14 Phase 3: Provider-independent AI architecture (Groq via safeStorage + local Ollama).
    const aiSettingsStore = new AiSettingsStore(path.join(app.getPath('userData'), 'ai-settings.json'))
    const aiCredentialStore = new AiCredentialStore(
      path.join(app.getPath('userData'), 'ai-credentials.enc.json'),
      safeStorage
    )
    const groqProvider = new GroqProvider({
      getApiKey: () => aiCredentialStore.getGroqApiKeyInternal(),
      getDefaultModel: async () => (await aiSettingsStore.get()).groqModel,
      getDefaultTimeoutMs: async () => (await aiSettingsStore.get()).requestTimeoutMs
    })
    const ollamaProvider = new OllamaProvider({
      getEndpoint: async () => (await aiSettingsStore.get()).ollamaEndpoint,
      getDefaultModel: async () => (await aiSettingsStore.get()).ollamaModel,
      getDefaultTimeoutMs: async () => (await aiSettingsStore.get()).requestTimeoutMs
    })
    aiProviderService = new AiProviderService({
      settingsStore: aiSettingsStore,
      credentialStore: aiCredentialStore,
      groqProvider,
      ollamaProvider
    })
    const aiEditPlanStore = new AiEditPlanStore(
      path.join(app.getPath('userData'), 'ai-edit-plans.json')
    )
    const editPlanService = new AiEditPlanService({
      aiProviderService,
      analysisJobQueue,
      editPlanStore: aiEditPlanStore
    })
    const sceneUnderstandingStore = new SceneUnderstandingStore(
      path.join(app.getPath('userData'), 'scene-understanding.json')
    )
    const sceneUnderstandingService = new SceneUnderstandingService({
      aiProviderService,
      analysisJobQueue,
      analysisCache,
      store: sceneUnderstandingStore
    })
    const footageUnderstandingStore = new FootageUnderstandingStore(
      path.join(app.getPath('userData'), 'footage-understanding.json')
    )
    const footageUnderstandingService = new FootageUnderstandingService({
      analysisJobQueue,
      sceneUnderstandingService,
      store: footageUnderstandingStore
    })
    const creativePlanStore = new CreativePlanStore(
      path.join(app.getPath('userData'), 'creative-edit-plans.json')
    )
    referenceLibrary = new ReferenceLibrary(app.getPath('userData'), defaultReferenceDirectory(process.platform, app.getPath('documents')))
    const creativePlanService = new CreativePlanService({
      referenceLibrary,
      aiProviderService,
      analysisJobQueue,
      footageUnderstandingService,
      store: creativePlanStore
    })
    const creativeTimelineDraftService = new CreativeTimelineDraftService({
      creativePlanStore,
      footageUnderstandingService,
      analysisJobQueue
    })
    const timelineDraftService = new TimelineDraftService({
      editPlanStore: aiEditPlanStore,
      analysisJobQueue
    })
    const editingToolsStore = new EditingToolsStore(
      path.join(app.getPath('userData'), 'editing-tools.json')
    )
    const autosaveService = new AutosaveService(
      path.join(app.getPath('userData'), 'recovery')
    )

    registerIpcHandlers({
      referenceLibrary,
      projectService,
      thumbnailService,
      mediaStreamRegistry,
      exportService,
      editingToolsStore,
      autosaveService,
      workerService,
      analysisCache,
      analysisJobQueue,
      footageUnderstandingService,
      whisperModelService,
      aiProviderService,
      editPlanService,
      creativePlanService,
      creativeTimelineDraftService,
      sceneUnderstandingService,
      timelineDraftService,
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
