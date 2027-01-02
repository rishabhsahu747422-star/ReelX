import type {
  AiCredentialStatus,
  AiGenerationRequest,
  AiGenerationResponse,
  AiModelInfo,
  AiProviderHealth,
  AiProviderId,
  AiSettings,
  AiSettingsStateResponse
} from '@shared/ai'
import type {
  AiEditPlan,
  AiEditPlanListEntry,
  EditPlanAnalysisReadiness,
  GenerateEditPlanRequest
} from '@shared/editPlan'
import type {
  ClipEffectsMap,
  EditingFilterCapabilities,
  ToolPreset
} from '@shared/editingTools'
import type {
  CompileTimelineDraftRequest,
  TimelineDraft,
  ValidateDraftApplyRequest,
  ValidateDraftApplyResponse
} from '@shared/timelineDraft'
import type {
  CompileCreativeTimelineDraftRequest,
  CreativeTimelineDraft,
  ValidateCreativeDraftApplyRequest,
  ValidateCreativeDraftApplyResponse
} from '@shared/creativeTimelineDraft'
import type { TextOverlay } from '@shared/textOverlays'
import type {
  GetSceneUnderstandingResponse,
  RunSceneUnderstandingRequest,
  SceneUnderstandingResult,
  VisionModelCapability
} from '@shared/sceneUnderstanding'
import type { ContentFormatProfile } from '@shared/contentFormats'
import type {
  CreativeDirectionProposal,
  CreativeEditPlan,
  CreativeEditPlanListEntry
} from '@shared/creativeEditPlan'
import type {
  AnalysisCacheStats,
  AnalysisJob,
  AssetIntelligenceOverview,
  AudioStreamInfo,
  MediaIntelligenceDataset,
  ModelDownloadProgress,
  ModelStatus,
  WorkerStatus
} from '@shared/analysis'
import type { IpcResult } from '@shared/ipc'
import type { ProjectFootageUnderstanding } from '@shared/footageUnderstanding'
import type { Project, RecentProjectEntry } from '@shared/project'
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
} from '@shared/schemas'

function getApi(): Window['reelx'] {
  if (typeof window === 'undefined' || !window.reelx) {
    throw new Error('ReelX preload bridge is unavailable.')
  }
  return window.reelx
}

export const bridge = {
  references: {
    status: () => getApi().references.status(),
    choose: () => getApi().references.choose(),
    initialize: () => getApi().references.initialize(),
    refresh: () => getApi().references.refresh(),
    cancel: () => getApi().references.cancel()
  },
  getAppInfo: (): Promise<IpcResult<AppInfoResponse>> => getApi().app.getInfo(),
  getDiagnostics: (): Promise<IpcResult<SystemDiagnostics>> => getApi().app.getDiagnostics(),
  ping: (nonce: string): Promise<IpcResult<PingResponse>> => getApi().app.ping({ nonce }),
  minimizeWindow: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.minimize(),
  toggleMaximizeWindow: (): Promise<IpcResult<WindowStateResponse>> =>
    getApi().window.toggleMaximize(),
  closeWindow: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.close(),
  forceCloseWindow: (): Promise<IpcResult<{ closing: true }>> => getApi().window.forceClose(),
  getWindowState: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.getState(),
  onWindowStateChanged: (listener: (state: WindowStateResponse) => void): (() => void) =>
    getApi().window.onStateChanged(listener),
  onWindowCloseRequested: (listener: () => void): (() => void) =>
    getApi().window.onCloseRequested(listener),
  project: {
    create: (payload: CreateProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.create(payload),
    createAutomatic: (payload: CreateAutomaticProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.createAutomatic(payload),
    getStorageSettings: (): Promise<IpcResult<ProjectStorageSettings>> =>
      getApi().project.getStorageSettings(),
    chooseStorageDirectory: (): Promise<IpcResult<ProjectStorageSettings | null>> =>
      getApi().project.chooseStorageDirectory(),
    resetStorageDirectory: (): Promise<IpcResult<ProjectStorageSettings>> =>
      getApi().project.resetStorageDirectory(),
    open: (payload: OpenProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.open(payload),
    openDialog: (): Promise<IpcResult<ProjectDocumentResult | null>> =>
      getApi().project.openDialog(),
    pickFolder: (): Promise<IpcResult<PickFolderResponse>> => getApi().project.pickFolder(),
    save: (payload: SaveProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.save(payload),
    saveAs: (payload: SaveProjectAsRequest): Promise<IpcResult<ProjectDocumentResult | null>> =>
      getApi().project.saveAs(payload),
    listRecent: (): Promise<IpcResult<RecentProjectEntry[]>> => getApi().project.listRecent(),
    removeRecent: (payload: RemoveRecentProjectRequest): Promise<IpcResult<RecentProjectEntry[]>> =>
      getApi().project.removeRecent(payload),
    setDirty: (payload: SetDirtyStateRequest): Promise<IpcResult<{ isDirty: boolean }>> =>
      getApi().project.setDirty(payload)
  },
  media: {
    importDialog: (): Promise<IpcResult<MediaImportResult>> => getApi().media.importDialog(),
    relinkDialog: (payload: RelinkMediaRequest): Promise<IpcResult<RelinkMediaResult>> =>
      getApi().media.relinkDialog(payload),
    getThumbnail: (payload: GetThumbnailRequest): Promise<IpcResult<ThumbnailResponse>> =>
      getApi().media.getThumbnail(payload),
    getFrameThumbnail: (
      payload: GetFrameThumbnailRequest
    ): Promise<IpcResult<FrameThumbnailResponse>> => getApi().media.getFrameThumbnail(payload),
    checkAssets: (payload: CheckAssetsRequest): Promise<IpcResult<CheckAssetsResponse>> =>
      getApi().media.checkAssets(payload),
    createPreviewStream: (
      payload: CreatePreviewStreamRequest
    ): Promise<IpcResult<CreatePreviewStreamResponse>> =>
      getApi().media.createPreviewStream(payload),
    releasePreviewStream: (
      payload: ReleasePreviewStreamRequest
    ): Promise<IpcResult<{ released: boolean }>> =>
      getApi().media.releasePreviewStream(payload)
  },
  export: {
    pickOutputPath: (payload: PickExportPathRequest): Promise<IpcResult<PickExportPathResponse>> =>
      getApi().export.pickOutputPath(payload),
    checkCapabilities: (): Promise<
      IpcResult<{
        libx264: boolean
        h264Nvenc?: boolean
        aac: boolean
        ffmpegAvailable: boolean
        filters: EditingFilterCapabilities
      }>
    > => getApi().export.checkCapabilities(),
    start: (payload: StartExportRequest): Promise<IpcResult<StartExportResponse>> =>
      getApi().export.start(payload),
    cancel: (payload: CancelExportRequest): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().export.cancel(payload),
    openOutputFolder: (payload: { filePath: string }): Promise<IpcResult<{ opened: boolean }>> =>
      getApi().export.openOutputFolder(payload),
    onProgress: (listener: (event: ExportProgressEvent) => void): (() => void) =>
      getApi().export.onProgress(listener),
    onCompleted: (listener: (event: ExportCompletedEvent) => void): (() => void) =>
      getApi().export.onCompleted(listener)
  },
  analysis: {
    getStatus: (payload?: GetAnalysisStatusRequest): Promise<IpcResult<AnalysisStatusResponse>> =>
      getApi().analysis.getStatus(payload),
    getAssetOverview: (
      payload: GetAssetIntelligenceOverviewRequest
    ): Promise<IpcResult<AssetIntelligenceOverview>> =>
      getApi().analysis.getAssetOverview(payload),
    getMediaDataset: (
      payload: GetMediaIntelligenceDatasetRequest
    ): Promise<IpcResult<MediaIntelligenceDataset>> =>
      getApi().analysis.getMediaDataset(payload),
    buildFootageUnderstanding: (payload: {
      project: Project
      assetIds?: string[]
      forceRecompute?: boolean
    }): Promise<IpcResult<ProjectFootageUnderstanding>> =>
      getApi().analysis.buildFootageUnderstanding(payload),
    getFootageUnderstanding: (payload: {
      projectId: string
    }): Promise<IpcResult<{ understanding: ProjectFootageUnderstanding | null }>> =>
      getApi().analysis.getFootageUnderstanding(payload),
    probeWorker: (): Promise<IpcResult<WorkerStatus>> => getApi().analysis.probeWorker(),
    shutdownWorker: (): Promise<IpcResult<WorkerStatus>> => getApi().analysis.shutdownWorker(),
    submitJob: (payload: SubmitAnalysisJobRequest): Promise<IpcResult<SubmitAnalysisJobResponse>> =>
      getApi().analysis.submitJob(payload),
    cancelJob: (payload: CancelAnalysisJobRequest): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().analysis.cancelJob(payload),
    getKeyframe: (
      payload: GetAnalysisKeyframeRequest
    ): Promise<IpcResult<{ dataUrl: string | null }>> =>
      getApi().analysis.getKeyframe(payload),
    listAudioStreams: (
      payload: ListAudioStreamsRequest
    ): Promise<IpcResult<{ streams: AudioStreamInfo[] }>> =>
      getApi().analysis.listAudioStreams(payload),
    listModels: (): Promise<IpcResult<{ modelsDir: string; models: ModelStatus[] }>> =>
      getApi().analysis.listModels(),
    downloadModel: (
      payload: DownloadWhisperModelRequest
    ): Promise<IpcResult<{ model: ModelStatus }>> =>
      getApi().analysis.downloadModel(payload),
    cancelModelDownload: (): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().analysis.cancelModelDownload(),
    deleteModel: (
      payload: DeleteWhisperModelRequest
    ): Promise<IpcResult<{ deleted: boolean }>> =>
      getApi().analysis.deleteModel(payload),
    clearCache: (): Promise<IpcResult<{ removed: number; cacheStats: AnalysisCacheStats }>> =>
      getApi().analysis.clearCache(),
    onJobUpdated: (listener: (job: AnalysisJob) => void): (() => void) =>
      getApi().analysis.onJobUpdated(listener),
    onWorkerStatus: (listener: (status: WorkerStatus) => void): (() => void) =>
      getApi().analysis.onWorkerStatus(listener),
    onModelDownloadProgress: (listener: (event: ModelDownloadProgress) => void): (() => void) =>
      getApi().analysis.onModelDownloadProgress(listener)
  },
  ai: {
    getSettings: (): Promise<IpcResult<AiSettingsStateResponse>> => getApi().ai.getSettings(),
    updateSettings: (payload: AiSettings): Promise<IpcResult<AiSettingsStateResponse>> =>
      getApi().ai.updateSettings(payload),
    getCredentialStatus: (): Promise<IpcResult<AiCredentialStatus>> =>
      getApi().ai.getCredentialStatus(),
    setGroqApiKey: (payload: { apiKey: string }): Promise<IpcResult<AiCredentialStatus>> =>
      getApi().ai.setGroqApiKey(payload),
    removeGroqApiKey: (): Promise<IpcResult<AiCredentialStatus>> =>
      getApi().ai.removeGroqApiKey(),
    checkHealth: (payload: {
      provider: AiProviderId
      ollamaEndpoint?: string
      model?: string
    }): Promise<IpcResult<AiProviderHealth>> => getApi().ai.checkHealth(payload),
    listModels: (payload: {
      provider: AiProviderId
      ollamaEndpoint?: string
    }): Promise<IpcResult<{ models: AiModelInfo[] }>> => getApi().ai.listModels(payload),
    generateText: (payload: AiGenerationRequest): Promise<IpcResult<AiGenerationResponse>> =>
      getApi().ai.generateText(payload),
    cancelRequest: (payload: { requestId: string }): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().ai.cancelRequest(payload),
    getEditPlanReadiness: (payload: {
      projectId: string
      assetId: string
      filePath: string
    }): Promise<IpcResult<EditPlanAnalysisReadiness>> =>
      getApi().ai.getEditPlanReadiness(payload),
    generateEditPlan: (payload: GenerateEditPlanRequest): Promise<IpcResult<AiEditPlan>> =>
      getApi().ai.generateEditPlan(payload),
    cancelEditPlan: (payload: { requestId: string }): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().ai.cancelEditPlan(payload),
    listEditPlans: (payload: {
      projectId: string
      assetId?: string
      filePath?: string
    }): Promise<IpcResult<{ plans: AiEditPlanListEntry[] }>> => getApi().ai.listEditPlans(payload),
    deleteEditPlan: (payload: { planId: string }): Promise<IpcResult<{ deleted: boolean }>> =>
      getApi().ai.deleteEditPlan(payload),
    compileTimelineDraft: (
      payload: CompileTimelineDraftRequest
    ): Promise<IpcResult<TimelineDraft>> => getApi().ai.compileTimelineDraft(payload),
    validateTimelineDraftApply: (
      payload: ValidateDraftApplyRequest
    ): Promise<IpcResult<ValidateDraftApplyResponse>> =>
      getApi().ai.validateTimelineDraftApply(payload),
    listVisionModels: (payload?: {
      provider?: AiProviderId
    }): Promise<IpcResult<{ models: VisionModelCapability[] }>> =>
      getApi().ai.listVisionModels(payload),
    runSceneUnderstanding: (
      payload: RunSceneUnderstandingRequest
    ): Promise<IpcResult<SceneUnderstandingResult>> =>
      getApi().ai.runSceneUnderstanding(payload),
    getSceneUnderstanding: (payload: {
      projectId: string
      assetId: string
      filePath?: string
    }): Promise<IpcResult<GetSceneUnderstandingResponse>> =>
      getApi().ai.getSceneUnderstanding(payload),
    cancelSceneUnderstanding: (payload: {
      requestId: string
    }): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().ai.cancelSceneUnderstanding(payload),
    listContentFormats: (): Promise<IpcResult<{ formats: ContentFormatProfile[] }>> =>
      getApi().ai.listContentFormats(),
    generateAutoCreativePlan: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      customInstructions?: string
      targetDurationUs?: number | null
      provider?: AiProviderId
      model?: string
    }): Promise<IpcResult<CreativeEditPlan>> =>
      getApi().ai.generateAutoCreativePlan(payload),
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
    > => getApi().ai.proposeCreativeDirections(payload),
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
      getApi().ai.generateCreativeExecutionPlan(payload),
    listCreativePlans: (payload: {
      project: Project
    }): Promise<IpcResult<{ plans: CreativeEditPlanListEntry[] }>> =>
      getApi().ai.listCreativePlans(payload),
    deleteCreativePlan: (payload: {
      planId: string
    }): Promise<IpcResult<{ deleted: boolean }>> =>
      getApi().ai.deleteCreativePlan(payload),
    cancelCreativePlan: (payload: {
      requestId: string
    }): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().ai.cancelCreativePlan(payload),
    compileCreativeTimelineDraft: (
      payload: CompileCreativeTimelineDraftRequest
    ): Promise<IpcResult<CreativeTimelineDraft>> =>
      getApi().ai.compileCreativeTimelineDraft(payload),
    validateCreativeTimelineDraftApply: (
      payload: ValidateCreativeDraftApplyRequest
    ): Promise<IpcResult<ValidateCreativeDraftApplyResponse>> =>
      getApi().ai.validateCreativeTimelineDraftApply(payload)
  },
  editingTools: {
    getProjectEffects: (payload: { projectId: string }): Promise<IpcResult<ClipEffectsMap>> =>
      getApi().editingTools.getProjectEffects(payload),
    saveProjectEffects: (payload: {
      projectId: string
      clipEffects: ClipEffectsMap
      validClipIds?: string[]
    }): Promise<IpcResult<ClipEffectsMap>> => getApi().editingTools.saveProjectEffects(payload),
    deleteProjectEffects: (payload: {
      projectId: string
    }): Promise<IpcResult<{ deleted: boolean }>> =>
      getApi().editingTools.deleteProjectEffects(payload),
    getProjectTextOverlays: (payload: { projectId: string }): Promise<IpcResult<TextOverlay[]>> =>
      getApi().editingTools.getProjectTextOverlays(payload),
    saveProjectTextOverlays: (payload: {
      projectId: string
      textOverlays: TextOverlay[]
    }): Promise<IpcResult<TextOverlay[]>> =>
      getApi().editingTools.saveProjectTextOverlays(payload),
    listPresets: (): Promise<IpcResult<ToolPreset[]>> => getApi().editingTools.listPresets(),
    savePreset: (payload: { preset: ToolPreset }): Promise<IpcResult<ToolPreset>> =>
      getApi().editingTools.savePreset(payload),
    deletePreset: (payload: { presetId: string }): Promise<IpcResult<{ deleted: boolean }>> =>
      getApi().editingTools.deletePreset(payload),
    getCapabilities: (): Promise<IpcResult<EditingFilterCapabilities>> =>
      getApi().editingTools.getCapabilities()
  },
  autosave: {
    saveSnapshot: (payload: {
      project: Project
      originalFilePath: string | null
      clipEffects: ClipEffectsMap
      textOverlays: TextOverlay[]
    }) => getApi().autosave.saveSnapshot(payload),
    listSnapshots: () => getApi().autosave.listSnapshots(),
    loadSnapshot: (payload: { projectId: string }) => getApi().autosave.loadSnapshot(payload),
    discardSnapshot: (payload: { projectId: string }) => getApi().autosave.discardSnapshot(payload)
  }
}
