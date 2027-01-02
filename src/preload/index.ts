import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_CHANNELS, type IpcResult, type ReelXPreloadApi } from '../shared/ipc'
import type {
  AiCredentialStatus,
  AiGenerationRequest,
  AiGenerationResponse,
  AiModelInfo,
  AiProviderHealth,
  AiProviderId,
  AiSettings,
  AiSettingsStateResponse
} from '../shared/ai'
import type {
  AiEditPlan,
  AiEditPlanListEntry,
  EditPlanAnalysisReadiness,
  GenerateEditPlanRequest
} from '../shared/editPlan'
import type {
  ClipEffectsMap,
  EditingFilterCapabilities,
  ToolPreset
} from '../shared/editingTools'
import type {
  CompileTimelineDraftRequest,
  TimelineDraft,
  ValidateDraftApplyRequest,
  ValidateDraftApplyResponse
} from '../shared/timelineDraft'
import type {
  CompileCreativeTimelineDraftRequest,
  CreativeTimelineDraft,
  ValidateCreativeDraftApplyRequest,
  ValidateCreativeDraftApplyResponse
} from '../shared/creativeTimelineDraft'
import type { TextOverlay } from '../shared/textOverlays'
import type {
  GetSceneUnderstandingResponse,
  RunSceneUnderstandingRequest,
  SceneUnderstandingResult,
  VisionModelCapability
} from '../shared/sceneUnderstanding'
import type { ContentFormatProfile } from '../shared/contentFormats'
import type {
  CreativeDirectionProposal,
  CreativeEditPlan,
  CreativeEditPlanListEntry
} from '../shared/creativeEditPlan'
import type {
  AnalysisCacheStats,
  AnalysisJob,
  AssetIntelligenceOverview,
  AudioStreamInfo,
  MediaIntelligenceDataset,
  ModelDownloadProgress,
  ModelStatus,
  WorkerStatus
} from '../shared/analysis'
import type { ProjectFootageUnderstanding } from '../shared/footageUnderstanding'
import type { Project, RecentProjectEntry } from '../shared/project'
import type {
  AnalysisStatusResponse,
  AppInfoResponse,
  CancelAnalysisJobRequest,
  CancelExportRequest,
  CheckAssetsRequest,
  CheckAssetsResponse,
  CreatePreviewStreamRequest,
  CreatePreviewStreamResponse,
  CreateProjectRequest,
  CreateAutomaticProjectRequest,
  ProjectStorageSettings,
  DeleteWhisperModelRequest,
  DownloadWhisperModelRequest,
  ExportCompletedEvent,
  ExportProgressEvent,
  GetAnalysisKeyframeRequest,
  GetAnalysisStatusRequest,
  GetAssetIntelligenceOverviewRequest,
  GetFrameThumbnailRequest,
  GetMediaIntelligenceDatasetRequest,
  GetThumbnailRequest,
  FrameThumbnailResponse,
  ListAudioStreamsRequest,
  MediaImportResult,
  OpenProjectRequest,
  PickExportPathRequest,
  PickExportPathResponse,
  PickFolderResponse,
  PingRequest,
  PingResponse,
  ProjectDocumentResult,
  ReleasePreviewStreamRequest,
  RelinkMediaRequest,
  RelinkMediaResult,
  RemoveRecentProjectRequest,
  SaveProjectAsRequest,
  SaveProjectRequest,
  SetDirtyStateRequest,
  StartExportRequest,
  StartExportResponse,
  SubmitAnalysisJobRequest,
  SubmitAnalysisJobResponse,
  SystemDiagnostics,
  ThumbnailResponse,
  WindowStateResponse
} from '../shared/schemas'

const api: ReelXPreloadApi = {
  references: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.references.status),
    choose: () => ipcRenderer.invoke(IPC_CHANNELS.references.choose),
    initialize: () => ipcRenderer.invoke(IPC_CHANNELS.references.initialize),
    refresh: () => ipcRenderer.invoke(IPC_CHANNELS.references.refresh),
    cancel: () => ipcRenderer.invoke(IPC_CHANNELS.references.cancel)
  },
  app: {
    getInfo: (): Promise<IpcResult<AppInfoResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.app.getInfo),
    getDiagnostics: (): Promise<IpcResult<SystemDiagnostics>> =>
      ipcRenderer.invoke(IPC_CHANNELS.app.getDiagnostics),
    ping: (payload: PingRequest): Promise<IpcResult<PingResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.app.ping, payload)
  },
  window: {
    minimize: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.minimize),
    toggleMaximize: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.toggleMaximize),
    close: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.close),
    forceClose: (): Promise<IpcResult<{ closing: true }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.forceClose),
    getState: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.getState),
    onStateChanged: (listener: (state: WindowStateResponse) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, state: WindowStateResponse): void => {
        listener(state)
      }
      ipcRenderer.on(IPC_CHANNELS.window.stateChanged, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.window.stateChanged, handler)
      }
    },
    onCloseRequested: (listener: () => void): (() => void) => {
      const handler = (): void => {
        listener()
      }
      ipcRenderer.on(IPC_CHANNELS.window.closeRequested, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.window.closeRequested, handler)
      }
    }
  },
  project: {
    create: (payload: CreateProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.create, payload),
    createAutomatic: (payload: CreateAutomaticProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.createAutomatic, payload),
    getStorageSettings: (): Promise<IpcResult<ProjectStorageSettings>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.getStorageSettings),
    chooseStorageDirectory: (): Promise<IpcResult<ProjectStorageSettings | null>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.chooseStorageDirectory),
    resetStorageDirectory: (): Promise<IpcResult<ProjectStorageSettings>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.resetStorageDirectory),
    open: (payload: OpenProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.open, payload),
    openDialog: (): Promise<IpcResult<ProjectDocumentResult | null>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.openDialog),
    pickFolder: (): Promise<IpcResult<PickFolderResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.pickFolder),
    save: (payload: SaveProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.save, payload),
    saveAs: (payload: SaveProjectAsRequest): Promise<IpcResult<ProjectDocumentResult | null>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.saveAs, payload),
    listRecent: (): Promise<IpcResult<RecentProjectEntry[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.listRecent),
    removeRecent: (payload: RemoveRecentProjectRequest): Promise<IpcResult<RecentProjectEntry[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.removeRecent, payload),
    setDirty: (payload: SetDirtyStateRequest): Promise<IpcResult<{ isDirty: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.setDirty, payload)
  },
  media: {
    importDialog: (): Promise<IpcResult<MediaImportResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.importDialog),
    relinkDialog: (payload: RelinkMediaRequest): Promise<IpcResult<RelinkMediaResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.relinkDialog, payload),
    getThumbnail: (payload: GetThumbnailRequest): Promise<IpcResult<ThumbnailResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.getThumbnail, payload),
    getFrameThumbnail: (
      payload: GetFrameThumbnailRequest
    ): Promise<IpcResult<FrameThumbnailResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.getFrameThumbnail, payload),
    checkAssets: (payload: CheckAssetsRequest): Promise<IpcResult<CheckAssetsResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.checkAssets, payload),
    createPreviewStream: (
      payload: CreatePreviewStreamRequest
    ): Promise<IpcResult<CreatePreviewStreamResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.createPreviewStream, payload),
    releasePreviewStream: (
      payload: ReleasePreviewStreamRequest
    ): Promise<IpcResult<{ released: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.releasePreviewStream, payload)
  },
  export: {
    pickOutputPath: (payload: PickExportPathRequest): Promise<IpcResult<PickExportPathResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.pickOutputPath, payload),
    checkCapabilities: (): Promise<
      IpcResult<{
        libx264: boolean
        h264Nvenc?: boolean
        aac: boolean
        ffmpegAvailable: boolean
        filters: EditingFilterCapabilities
      }>
    > => ipcRenderer.invoke(IPC_CHANNELS.export.checkCapabilities),
    start: (payload: StartExportRequest): Promise<IpcResult<StartExportResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.start, payload),
    cancel: (payload: CancelExportRequest): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.cancel, payload),
    openOutputFolder: (payload: { filePath: string }): Promise<IpcResult<{ opened: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.openOutputFolder, payload),
    onProgress: (listener: (event: ExportProgressEvent) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: ExportProgressEvent): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.export.progress, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.export.progress, handler)
      }
    },
    onCompleted: (listener: (event: ExportCompletedEvent) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: ExportCompletedEvent): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.export.completed, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.export.completed, handler)
      }
    }
  },
  analysis: {
    getStatus: (payload?: GetAnalysisStatusRequest): Promise<IpcResult<AnalysisStatusResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.getStatus, payload),
    getAssetOverview: (
      payload: GetAssetIntelligenceOverviewRequest
    ): Promise<IpcResult<AssetIntelligenceOverview>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.getAssetOverview, payload),
    getMediaDataset: (
      payload: GetMediaIntelligenceDatasetRequest
    ): Promise<IpcResult<MediaIntelligenceDataset>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.getMediaDataset, payload),
    buildFootageUnderstanding: (payload: {
      project: Project
      assetIds?: string[]
      forceRecompute?: boolean
    }): Promise<IpcResult<ProjectFootageUnderstanding>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.buildFootageUnderstanding, payload),
    getFootageUnderstanding: (payload: {
      projectId: string
    }): Promise<IpcResult<{ understanding: ProjectFootageUnderstanding | null }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.getFootageUnderstanding, payload),
    probeWorker: (): Promise<IpcResult<WorkerStatus>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.probeWorker),
    shutdownWorker: (): Promise<IpcResult<WorkerStatus>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.shutdownWorker),
    submitJob: (payload: SubmitAnalysisJobRequest): Promise<IpcResult<SubmitAnalysisJobResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.submitJob, payload),
    cancelJob: (payload: CancelAnalysisJobRequest): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.cancelJob, payload),
    getKeyframe: (
      payload: GetAnalysisKeyframeRequest
    ): Promise<IpcResult<{ dataUrl: string | null }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.getKeyframe, payload),
    listAudioStreams: (
      payload: ListAudioStreamsRequest
    ): Promise<IpcResult<{ streams: AudioStreamInfo[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.listAudioStreams, payload),
    listModels: (): Promise<IpcResult<{ modelsDir: string; models: ModelStatus[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.listModels),
    downloadModel: (
      payload: DownloadWhisperModelRequest
    ): Promise<IpcResult<{ model: ModelStatus }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.downloadModel, payload),
    cancelModelDownload: (): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.cancelModelDownload),
    deleteModel: (
      payload: DeleteWhisperModelRequest
    ): Promise<IpcResult<{ deleted: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.deleteModel, payload),
    clearCache: (): Promise<IpcResult<{ removed: number; cacheStats: AnalysisCacheStats }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.analysis.clearCache),
    onJobUpdated: (listener: (job: AnalysisJob) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: AnalysisJob): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.analysis.jobUpdated, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.analysis.jobUpdated, handler)
      }
    },
    onWorkerStatus: (listener: (status: WorkerStatus) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: WorkerStatus): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.analysis.workerStatus, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.analysis.workerStatus, handler)
      }
    },
    onModelDownloadProgress: (listener: (event: ModelDownloadProgress) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: ModelDownloadProgress): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.analysis.modelDownloadProgress, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.analysis.modelDownloadProgress, handler)
      }
    }
  },
  ai: {
    getSettings: (): Promise<IpcResult<AiSettingsStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.getSettings),
    updateSettings: (payload: AiSettings): Promise<IpcResult<AiSettingsStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.updateSettings, payload),
    getCredentialStatus: (): Promise<IpcResult<AiCredentialStatus>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.getCredentialStatus),
    setGroqApiKey: (payload: { apiKey: string }): Promise<IpcResult<AiCredentialStatus>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.setGroqApiKey, payload),
    removeGroqApiKey: (): Promise<IpcResult<AiCredentialStatus>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.removeGroqApiKey),
    checkHealth: (payload: {
      provider: AiProviderId
      ollamaEndpoint?: string
      model?: string
    }): Promise<IpcResult<AiProviderHealth>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.checkHealth, payload),
    listModels: (payload: {
      provider: AiProviderId
      ollamaEndpoint?: string
    }): Promise<IpcResult<{ models: AiModelInfo[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.listModels, payload),
    generateText: (payload: AiGenerationRequest): Promise<IpcResult<AiGenerationResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.generateText, payload),
    cancelRequest: (payload: { requestId: string }): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.cancelRequest, payload),
    getEditPlanReadiness: (payload: {
      projectId: string
      assetId: string
      filePath: string
    }): Promise<IpcResult<EditPlanAnalysisReadiness>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.getEditPlanReadiness, payload),
    generateEditPlan: (payload: GenerateEditPlanRequest): Promise<IpcResult<AiEditPlan>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.generateEditPlan, payload),
    cancelEditPlan: (payload: { requestId: string }): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.cancelEditPlan, payload),
    listEditPlans: (payload: {
      projectId: string
      assetId?: string
      filePath?: string
    }): Promise<IpcResult<{ plans: AiEditPlanListEntry[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.listEditPlans, payload),
    deleteEditPlan: (payload: { planId: string }): Promise<IpcResult<{ deleted: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.deleteEditPlan, payload),
    compileTimelineDraft: (
      payload: CompileTimelineDraftRequest
    ): Promise<IpcResult<TimelineDraft>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.compileTimelineDraft, payload),
    validateTimelineDraftApply: (
      payload: ValidateDraftApplyRequest
    ): Promise<IpcResult<ValidateDraftApplyResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.validateTimelineDraftApply, payload),
    listVisionModels: (payload?: {
      provider?: AiProviderId
    }): Promise<IpcResult<{ models: VisionModelCapability[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.listVisionModels, payload),
    runSceneUnderstanding: (
      payload: RunSceneUnderstandingRequest
    ): Promise<IpcResult<SceneUnderstandingResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.runSceneUnderstanding, payload),
    getSceneUnderstanding: (payload: {
      projectId: string
      assetId: string
      filePath?: string
    }): Promise<IpcResult<GetSceneUnderstandingResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.getSceneUnderstanding, payload),
    cancelSceneUnderstanding: (payload: {
      requestId: string
    }): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.cancelSceneUnderstanding, payload),
    listContentFormats: (): Promise<IpcResult<{ formats: ContentFormatProfile[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.listContentFormats),
    generateAutoCreativePlan: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      customInstructions?: string
      targetDurationUs?: number | null
      provider?: AiProviderId
      model?: string
    }): Promise<IpcResult<CreativeEditPlan>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.generateAutoCreativePlan, payload),
    proposeCreativeDirections: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      customInstructions?: string
      provider?: AiProviderId
      model?: string
    }): Promise<
      IpcResult<{
        directions: CreativeDirectionProposal[]
        warnings: string[]
        provider: AiProviderId
        model: string
        fallbackUsed: boolean
        projectFingerprint: string
      }>
    > => ipcRenderer.invoke(IPC_CHANNELS.ai.proposeCreativeDirections, payload),
    generateCreativeExecutionPlan: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      selectedDirection: CreativeDirectionProposal
      customInstructions?: string
      targetDurationUs?: number | null
      provider?: AiProviderId
      model?: string
    }): Promise<IpcResult<CreativeEditPlan>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.generateCreativeExecutionPlan, payload),
    listCreativePlans: (payload: {
      project: Project
    }): Promise<IpcResult<{ plans: CreativeEditPlanListEntry[] }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.listCreativePlans, payload),
    deleteCreativePlan: (payload: {
      planId: string
    }): Promise<IpcResult<{ deleted: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.deleteCreativePlan, payload),
    cancelCreativePlan: (payload: {
      requestId: string
    }): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.cancelCreativePlan, payload),
    compileCreativeTimelineDraft: (
      payload: CompileCreativeTimelineDraftRequest
    ): Promise<IpcResult<CreativeTimelineDraft>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.compileCreativeTimelineDraft, payload),
    validateCreativeTimelineDraftApply: (
      payload: ValidateCreativeDraftApplyRequest
    ): Promise<IpcResult<ValidateCreativeDraftApplyResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.ai.validateCreativeTimelineDraftApply, payload)
  },
  editingTools: {
    getProjectEffects: (payload: { projectId: string }): Promise<IpcResult<ClipEffectsMap>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.getProjectEffects, payload),
    saveProjectEffects: (payload: {
      projectId: string
      clipEffects: ClipEffectsMap
      validClipIds?: string[]
    }): Promise<IpcResult<ClipEffectsMap>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.saveProjectEffects, payload),
    deleteProjectEffects: (payload: {
      projectId: string
    }): Promise<IpcResult<{ deleted: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.deleteProjectEffects, payload),
    getProjectTextOverlays: (payload: { projectId: string }): Promise<IpcResult<TextOverlay[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.getProjectTextOverlays, payload),
    saveProjectTextOverlays: (payload: {
      projectId: string
      textOverlays: TextOverlay[]
    }): Promise<IpcResult<TextOverlay[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.saveProjectTextOverlays, payload),
    listPresets: (): Promise<IpcResult<ToolPreset[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.listPresets),
    savePreset: (payload: { preset: ToolPreset }): Promise<IpcResult<ToolPreset>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.savePreset, payload),
    deletePreset: (payload: { presetId: string }): Promise<IpcResult<{ deleted: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.deletePreset, payload),
    getCapabilities: (): Promise<IpcResult<EditingFilterCapabilities>> =>
      ipcRenderer.invoke(IPC_CHANNELS.editingTools.getCapabilities)
  },
  autosave: {
    saveSnapshot: (payload: {
      project: Project
      originalFilePath: string | null
      clipEffects: ClipEffectsMap
      textOverlays: TextOverlay[]
    }): Promise<
      IpcResult<{
        projectId: string
        projectName: string
        originalFilePath: string | null
        savedAt: string
        clipCount: number
        overlayCount: number
      }>
    > => ipcRenderer.invoke(IPC_CHANNELS.autosave.saveSnapshot, payload),
    listSnapshots: (): Promise<
      IpcResult<
        Array<{
          projectId: string
          projectName: string
          originalFilePath: string | null
          savedAt: string
          clipCount: number
          overlayCount: number
        }>
      >
    > => ipcRenderer.invoke(IPC_CHANNELS.autosave.listSnapshots),
    loadSnapshot: (payload: {
      projectId: string
    }): Promise<
      IpcResult<{
        schemaVersion: 1
        projectId: string
        projectName: string
        originalFilePath: string | null
        savedAt: string
        project: Project
        clipEffects: ClipEffectsMap
        textOverlays: TextOverlay[]
      } | null>
    > => ipcRenderer.invoke(IPC_CHANNELS.autosave.loadSnapshot, payload),
    discardSnapshot: (payload: { projectId: string }): Promise<IpcResult<{ discarded: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.autosave.discardSnapshot, payload)
  }
}

contextBridge.exposeInMainWorld('reelx', api)
