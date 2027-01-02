import type {
  AiCredentialStatus,
  AiGenerationRequest,
  AiGenerationResponse,
  AiModelInfo,
  AiProviderHealth,
  AiProviderId,
  AiSettings,
  AiSettingsStateResponse
} from './ai'
import type {
  AiEditPlan,
  AiEditPlanListEntry,
  EditPlanAnalysisReadiness,
  GenerateEditPlanRequest
} from './editPlan'
import type {
  ClipEffectsMap,
  EditingFilterCapabilities,
  ToolPreset
} from './editingTools'
import type {
  CompileTimelineDraftRequest,
  TimelineDraft,
  ValidateDraftApplyRequest,
  ValidateDraftApplyResponse
} from './timelineDraft'
import type {
  CompileCreativeTimelineDraftRequest,
  CreativeTimelineDraft,
  ValidateCreativeDraftApplyRequest,
  ValidateCreativeDraftApplyResponse
} from './creativeTimelineDraft'
import type { TextOverlay } from './textOverlays'
import type {
  GetSceneUnderstandingResponse,
  RunSceneUnderstandingRequest,
  SceneUnderstandingResult,
  VisionModelCapability
} from './sceneUnderstanding'
import type { ContentFormatProfile } from './contentFormats'
import type {
  CreativeDirectionProposal,
  CreativeEditPlan,
  CreativeEditPlanListEntry
} from './creativeEditPlan'
import type {
  AnalysisCacheStats,
  AnalysisJob,
  AnalysisProviderDescriptor,
  AssetIntelligenceOverview,
  AudioStreamInfo,
  MediaIntelligenceDataset,
  ModelDownloadProgress,
  ModelStatus,
  WorkerStatus
} from './analysis'
import type { ProjectFootageUnderstanding } from './footageUnderstanding'
import type { Project, RecentProjectEntry } from './project'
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
  IpcError,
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
} from './schemas'

/**
 * Versioned IPC channel names shared by main, preload, and renderer.
 * Future milestones will add export:* and task:* namespaces here.
 */
export const IPC_CHANNELS = {
  references: { status: 'references:v1:status', choose: 'references:v1:choose', initialize: 'references:v1:initialize', refresh: 'references:v1:refresh', cancel: 'references:v1:cancel' },
  app: {
    getInfo: 'app:v1:get-info',
    getDiagnostics: 'app:v1:get-diagnostics',
    ping: 'app:v1:ping'
  },
  window: {
    minimize: 'window:v1:minimize',
    toggleMaximize: 'window:v1:toggle-maximize',
    close: 'window:v1:close',
    forceClose: 'window:v1:force-close',
    getState: 'window:v1:get-state',
    stateChanged: 'window:v1:state-changed',
    closeRequested: 'window:v1:close-requested'
  },
  project: {
    create: 'project:v1:create',
    createAutomatic: 'project:v1:create-automatic',
    getStorageSettings: 'project:v1:get-storage-settings',
    chooseStorageDirectory: 'project:v1:choose-storage-directory',
    resetStorageDirectory: 'project:v1:reset-storage-directory',
    open: 'project:v1:open',
    openDialog: 'project:v1:open-dialog',
    pickFolder: 'project:v1:pick-folder',
    save: 'project:v1:save',
    saveAs: 'project:v1:save-as',
    listRecent: 'project:v1:list-recent',
    removeRecent: 'project:v1:remove-recent',
    setDirty: 'project:v1:set-dirty'
  },
  media: {
    importDialog: 'media:v1:import-dialog',
    relinkDialog: 'media:v1:relink-dialog',
    getThumbnail: 'media:v1:get-thumbnail',
    getFrameThumbnail: 'media:v1:get-frame-thumbnail',
    checkAssets: 'media:v1:check-assets',
    createPreviewStream: 'media:v1:create-preview-stream',
    releasePreviewStream: 'media:v1:release-preview-stream'
  },
  export: {
    pickOutputPath: 'export:v1:pick-output-path',
    checkCapabilities: 'export:v1:check-capabilities',
    start: 'export:v1:start',
    cancel: 'export:v1:cancel',
    openOutputFolder: 'export:v1:open-output-folder',
    progress: 'export:v1:progress',
    completed: 'export:v1:completed'
  },
  autosave: {
    saveSnapshot: 'autosave:v1:save-snapshot',
    listSnapshots: 'autosave:v1:list-snapshots',
    loadSnapshot: 'autosave:v1:load-snapshot',
    discardSnapshot: 'autosave:v1:discard-snapshot'
  },
  analysis: {
    getStatus: 'analysis:v1:get-status',
    getAssetOverview: 'analysis:v1:get-asset-overview',
    getMediaDataset: 'analysis:v1:get-media-dataset',
    buildFootageUnderstanding: 'analysis:v1:build-footage-understanding',
    getFootageUnderstanding: 'analysis:v1:get-footage-understanding',
    probeWorker: 'analysis:v1:probe-worker',
    shutdownWorker: 'analysis:v1:shutdown-worker',
    submitJob: 'analysis:v1:submit-job',
    cancelJob: 'analysis:v1:cancel-job',
    getKeyframe: 'analysis:v1:get-keyframe',
    listAudioStreams: 'analysis:v1:list-audio-streams',
    listModels: 'analysis:v1:list-models',
    downloadModel: 'analysis:v1:download-model',
    cancelModelDownload: 'analysis:v1:cancel-model-download',
    deleteModel: 'analysis:v1:delete-model',
    clearCache: 'analysis:v1:clear-cache',
    jobUpdated: 'analysis:v1:job-updated',
    workerStatus: 'analysis:v1:worker-status',
    modelDownloadProgress: 'analysis:v1:model-download-progress'
  },
  ai: {
    getSettings: 'ai:v1:get-settings',
    updateSettings: 'ai:v1:update-settings',
    getCredentialStatus: 'ai:v1:get-credential-status',
    setGroqApiKey: 'ai:v1:set-groq-api-key',
    removeGroqApiKey: 'ai:v1:remove-groq-api-key',
    checkHealth: 'ai:v1:check-health',
    listModels: 'ai:v1:list-models',
    generateText: 'ai:v1:generate-text',
    cancelRequest: 'ai:v1:cancel-request',
    getEditPlanReadiness: 'ai:v1:get-edit-plan-readiness',
    generateEditPlan: 'ai:v1:generate-edit-plan',
    cancelEditPlan: 'ai:v1:cancel-edit-plan',
    listEditPlans: 'ai:v1:list-edit-plans',
    deleteEditPlan: 'ai:v1:delete-edit-plan',
    compileTimelineDraft: 'ai:v1:compile-timeline-draft',
    validateTimelineDraftApply: 'ai:v1:validate-timeline-draft-apply',
    listVisionModels: 'ai:v1:list-vision-models',
    runSceneUnderstanding: 'ai:v1:run-scene-understanding',
    getSceneUnderstanding: 'ai:v1:get-scene-understanding',
    cancelSceneUnderstanding: 'ai:v1:cancel-scene-understanding',
    listContentFormats: 'ai:v1:list-content-formats',
    generateAutoCreativePlan: 'ai:v1:generate-auto-creative-plan',
    proposeCreativeDirections: 'ai:v1:propose-creative-directions',
    generateCreativeExecutionPlan: 'ai:v1:generate-creative-execution-plan',
    listCreativePlans: 'ai:v1:list-creative-plans',
    deleteCreativePlan: 'ai:v1:delete-creative-plan',
    cancelCreativePlan: 'ai:v1:cancel-creative-plan',
    compileCreativeTimelineDraft: 'ai:v1:compile-creative-timeline-draft',
    validateCreativeTimelineDraftApply: 'ai:v1:validate-creative-timeline-draft-apply'
  },
  editingTools: {
    getProjectEffects: 'editing-tools:v1:get-project-effects',
    saveProjectEffects: 'editing-tools:v1:save-project-effects',
    deleteProjectEffects: 'editing-tools:v1:delete-project-effects',
    getProjectTextOverlays: 'editing-tools:v1:get-project-text-overlays',
    saveProjectTextOverlays: 'editing-tools:v1:save-project-text-overlays',
    listPresets: 'editing-tools:v1:list-presets',
    savePreset: 'editing-tools:v1:save-preset',
    deletePreset: 'editing-tools:v1:delete-preset',
    getCapabilities: 'editing-tools:v1:get-capabilities'
  }
} as const

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

/**
 * Minimal typed API exposed on window.reelx via contextBridge.
 * Never expose ipcRenderer, Node.js globals, fs, or shell primitives.
 */
export interface ReelXPreloadApi {
  readonly references: {
    status: () => Promise<IpcResult<import('./editorialKnowledge').ReferenceStatus>>
    choose: () => Promise<IpcResult<import('./editorialKnowledge').ReferenceStatus | null>>
    initialize: () => Promise<IpcResult<import('./editorialKnowledge').ReferenceStatus>>
    refresh: () => Promise<IpcResult<import('./editorialKnowledge').ReferenceStatus>>
    cancel: () => Promise<IpcResult<boolean>>
  }
  readonly app: {
    getInfo: () => Promise<IpcResult<AppInfoResponse>>
    getDiagnostics: () => Promise<IpcResult<SystemDiagnostics>>
    ping: (payload: PingRequest) => Promise<IpcResult<PingResponse>>
  }
  readonly window: {
    minimize: () => Promise<IpcResult<WindowStateResponse>>
    toggleMaximize: () => Promise<IpcResult<WindowStateResponse>>
    close: () => Promise<IpcResult<WindowStateResponse>>
    forceClose: () => Promise<IpcResult<{ closing: true }>>
    getState: () => Promise<IpcResult<WindowStateResponse>>
    onStateChanged: (listener: (state: WindowStateResponse) => void) => () => void
    onCloseRequested: (listener: () => void) => () => void
  }
  readonly project: {
    create: (payload: CreateProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    createAutomatic: (payload: CreateAutomaticProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    getStorageSettings: () => Promise<IpcResult<ProjectStorageSettings>>
    chooseStorageDirectory: () => Promise<IpcResult<ProjectStorageSettings | null>>
    resetStorageDirectory: () => Promise<IpcResult<ProjectStorageSettings>>
    open: (payload: OpenProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    openDialog: () => Promise<IpcResult<ProjectDocumentResult | null>>
    pickFolder: () => Promise<IpcResult<PickFolderResponse>>
    save: (payload: SaveProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    saveAs: (payload: SaveProjectAsRequest) => Promise<IpcResult<ProjectDocumentResult | null>>
    listRecent: () => Promise<IpcResult<RecentProjectEntry[]>>
    removeRecent: (payload: RemoveRecentProjectRequest) => Promise<IpcResult<RecentProjectEntry[]>>
    setDirty: (payload: SetDirtyStateRequest) => Promise<IpcResult<{ isDirty: boolean }>>
  }
  readonly media: {
    importDialog: () => Promise<IpcResult<MediaImportResult>>
    relinkDialog: (payload: RelinkMediaRequest) => Promise<IpcResult<RelinkMediaResult>>
    getThumbnail: (payload: GetThumbnailRequest) => Promise<IpcResult<ThumbnailResponse>>
    getFrameThumbnail: (
      payload: GetFrameThumbnailRequest
    ) => Promise<IpcResult<FrameThumbnailResponse>>
    checkAssets: (payload: CheckAssetsRequest) => Promise<IpcResult<CheckAssetsResponse>>
    createPreviewStream: (
      payload: CreatePreviewStreamRequest
    ) => Promise<IpcResult<CreatePreviewStreamResponse>>
    releasePreviewStream: (
      payload: ReleasePreviewStreamRequest
    ) => Promise<IpcResult<{ released: boolean }>>
  }
  readonly export: {
    pickOutputPath: (payload: PickExportPathRequest) => Promise<IpcResult<PickExportPathResponse>>
    checkCapabilities: () =>
      Promise<
        IpcResult<{
          libx264: boolean
          h264Nvenc?: boolean
          aac: boolean
          ffmpegAvailable: boolean
          filters: EditingFilterCapabilities
        }>
      >
    start: (payload: StartExportRequest) => Promise<IpcResult<StartExportResponse>>
    cancel: (payload: CancelExportRequest) => Promise<IpcResult<{ cancelled: boolean }>>
    openOutputFolder: (payload: { filePath: string }) => Promise<IpcResult<{ opened: boolean }>>
    onProgress: (listener: (event: ExportProgressEvent) => void) => () => void
    onCompleted: (listener: (event: ExportCompletedEvent) => void) => () => void
  }
  readonly autosave: {
    saveSnapshot: (payload: {
      project: Project
      originalFilePath: string | null
      clipEffects: ClipEffectsMap
      textOverlays: TextOverlay[]
    }) => Promise<
      IpcResult<{
        projectId: string
        projectName: string
        originalFilePath: string | null
        savedAt: string
        clipCount: number
        overlayCount: number
      }>
    >
    listSnapshots: () => Promise<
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
    >
    loadSnapshot: (payload: {
      projectId: string
    }) => Promise<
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
    >
    discardSnapshot: (payload: { projectId: string }) => Promise<IpcResult<{ discarded: boolean }>>
  }
  readonly analysis: {
    getStatus: (payload?: GetAnalysisStatusRequest) => Promise<IpcResult<AnalysisStatusResponse>>
    getAssetOverview: (
      payload: GetAssetIntelligenceOverviewRequest
    ) => Promise<IpcResult<AssetIntelligenceOverview>>
    getMediaDataset: (
      payload: GetMediaIntelligenceDatasetRequest
    ) => Promise<IpcResult<MediaIntelligenceDataset>>
    buildFootageUnderstanding: (payload: {
      project: Project
      assetIds?: string[]
      forceRecompute?: boolean
    }) => Promise<IpcResult<ProjectFootageUnderstanding>>
    getFootageUnderstanding: (payload: {
      projectId: string
    }) => Promise<IpcResult<{ understanding: ProjectFootageUnderstanding | null }>>
    probeWorker: () => Promise<IpcResult<WorkerStatus>>
    shutdownWorker: () => Promise<IpcResult<WorkerStatus>>
    submitJob: (payload: SubmitAnalysisJobRequest) => Promise<IpcResult<SubmitAnalysisJobResponse>>
    cancelJob: (payload: CancelAnalysisJobRequest) => Promise<IpcResult<{ cancelled: boolean }>>
    getKeyframe: (payload: GetAnalysisKeyframeRequest) => Promise<IpcResult<{ dataUrl: string | null }>>
    listAudioStreams: (payload: ListAudioStreamsRequest) => Promise<IpcResult<{ streams: AudioStreamInfo[] }>>
    listModels: () => Promise<IpcResult<{ modelsDir: string; models: ModelStatus[] }>>
    downloadModel: (payload: DownloadWhisperModelRequest) => Promise<IpcResult<{ model: ModelStatus }>>
    cancelModelDownload: () => Promise<IpcResult<{ cancelled: boolean }>>
    deleteModel: (payload: DeleteWhisperModelRequest) => Promise<IpcResult<{ deleted: boolean }>>
    clearCache: () => Promise<IpcResult<{ removed: number; cacheStats: AnalysisCacheStats }>>
    onJobUpdated: (listener: (job: AnalysisJob) => void) => () => void
    onWorkerStatus: (listener: (status: WorkerStatus) => void) => () => void
    onModelDownloadProgress: (listener: (event: ModelDownloadProgress) => void) => () => void
  }
  readonly ai: {
    getSettings: () => Promise<IpcResult<AiSettingsStateResponse>>
    updateSettings: (payload: AiSettings) => Promise<IpcResult<AiSettingsStateResponse>>
    getCredentialStatus: () => Promise<IpcResult<AiCredentialStatus>>
    setGroqApiKey: (payload: { apiKey: string }) => Promise<IpcResult<AiCredentialStatus>>
    removeGroqApiKey: () => Promise<IpcResult<AiCredentialStatus>>
    checkHealth: (payload: {
      provider: AiProviderId
      ollamaEndpoint?: string
      model?: string
    }) => Promise<IpcResult<AiProviderHealth>>
    listModels: (payload: {
      provider: AiProviderId
      ollamaEndpoint?: string
    }) => Promise<IpcResult<{ models: AiModelInfo[] }>>
    generateText: (payload: AiGenerationRequest) => Promise<IpcResult<AiGenerationResponse>>
    cancelRequest: (payload: { requestId: string }) => Promise<IpcResult<{ cancelled: boolean }>>
    getEditPlanReadiness: (payload: {
      projectId: string
      assetId: string
      filePath: string
    }) => Promise<IpcResult<EditPlanAnalysisReadiness>>
    generateEditPlan: (payload: GenerateEditPlanRequest) => Promise<IpcResult<AiEditPlan>>
    cancelEditPlan: (payload: { requestId: string }) => Promise<IpcResult<{ cancelled: boolean }>>
    listEditPlans: (payload: {
      projectId: string
      assetId?: string
      filePath?: string
    }) => Promise<IpcResult<{ plans: AiEditPlanListEntry[] }>>
    deleteEditPlan: (payload: { planId: string }) => Promise<IpcResult<{ deleted: boolean }>>
    compileTimelineDraft: (
      payload: CompileTimelineDraftRequest
    ) => Promise<IpcResult<TimelineDraft>>
    validateTimelineDraftApply: (
      payload: ValidateDraftApplyRequest
    ) => Promise<IpcResult<ValidateDraftApplyResponse>>
    listVisionModels: (payload?: {
      provider?: AiProviderId
    }) => Promise<IpcResult<{ models: VisionModelCapability[] }>>
    runSceneUnderstanding: (
      payload: RunSceneUnderstandingRequest
    ) => Promise<IpcResult<SceneUnderstandingResult>>
    getSceneUnderstanding: (payload: {
      projectId: string
      assetId: string
      filePath?: string
    }) => Promise<IpcResult<GetSceneUnderstandingResponse>>
    cancelSceneUnderstanding: (payload: {
      requestId: string
    }) => Promise<IpcResult<{ cancelled: boolean }>>
    listContentFormats: () => Promise<IpcResult<{ formats: ContentFormatProfile[] }>>
    generateAutoCreativePlan: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      customInstructions?: string
      targetDurationUs?: number | null
      provider?: AiProviderId
      model?: string
    }) => Promise<IpcResult<CreativeEditPlan>>
    proposeCreativeDirections: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      customInstructions?: string
      provider?: AiProviderId
      model?: string
    }) => Promise<
      IpcResult<{
        directions: CreativeDirectionProposal[]
        warnings: string[]
        provider: AiProviderId
        model: string
        fallbackUsed: boolean
        projectFingerprint: string
      }>
    >
    generateCreativeExecutionPlan: (payload: {
      requestId?: string
      project: Project
      assetIds?: string[]
      selectedDirection: CreativeDirectionProposal
      customInstructions?: string
      targetDurationUs?: number | null
      provider?: AiProviderId
      model?: string
    }) => Promise<IpcResult<CreativeEditPlan>>
    listCreativePlans: (payload: {
      project: Project
    }) => Promise<IpcResult<{ plans: CreativeEditPlanListEntry[] }>>
    deleteCreativePlan: (payload: {
      planId: string
    }) => Promise<IpcResult<{ deleted: boolean }>>
    cancelCreativePlan: (payload: {
      requestId: string
    }) => Promise<IpcResult<{ cancelled: boolean }>>
    compileCreativeTimelineDraft: (
      payload: CompileCreativeTimelineDraftRequest
    ) => Promise<IpcResult<CreativeTimelineDraft>>
    validateCreativeTimelineDraftApply: (
      payload: ValidateCreativeDraftApplyRequest
    ) => Promise<IpcResult<ValidateCreativeDraftApplyResponse>>
  }
  readonly editingTools: {
    getProjectEffects: (payload: { projectId: string }) => Promise<IpcResult<ClipEffectsMap>>
    saveProjectEffects: (payload: {
      projectId: string
      clipEffects: ClipEffectsMap
      validClipIds?: string[]
    }) => Promise<IpcResult<ClipEffectsMap>>
    deleteProjectEffects: (payload: {
      projectId: string
    }) => Promise<IpcResult<{ deleted: boolean }>>
    getProjectTextOverlays: (payload: { projectId: string }) => Promise<IpcResult<TextOverlay[]>>
    saveProjectTextOverlays: (payload: {
      projectId: string
      textOverlays: TextOverlay[]
    }) => Promise<IpcResult<TextOverlay[]>>
    listPresets: () => Promise<IpcResult<ToolPreset[]>>
    savePreset: (payload: { preset: ToolPreset }) => Promise<IpcResult<ToolPreset>>
    deletePreset: (payload: { presetId: string }) => Promise<IpcResult<{ deleted: boolean }>>
    getCapabilities: () => Promise<IpcResult<EditingFilterCapabilities>>
  }
}

export type { AnalysisProviderDescriptor }
