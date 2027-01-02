import { z } from 'zod'
import {
  MediaAssetSchema,
  ProjectNameSchema,
  ProjectSchema,
  ProjectSettingsSchema,
  RecentProjectEntrySchema
} from './project'
import { ExportSettingsSchema } from './export'
import { ClipEffectsMapSchema, ToolPresetSchema } from './editingTools'
import { TextOverlaySchema } from './textOverlays'
import { STUDIO_MODES } from './studioModes'
import {
  AnalysisCacheStatsSchema,
  AnalysisJobSchema,
  AnalysisProviderDescriptorSchema,
  AnalysisTypeSchema,
  AudioStreamInfoSchema,
  ModelDownloadProgressSchema,
  ModelStatusSchema,
  WhisperModelSizeSchema,
  WorkerStatusSchema
} from './analysis'

/**
 * Shared Zod schemas for IPC payload validation (SRS §6.4, §8.1, NFR-006).
 * Every incoming IPC payload in the main process must pass its corresponding schema.
 */

export const EmptyPayloadSchema = z.undefined().or(z.null()).or(z.object({}).strict())

export const PingRequestSchema = z
  .object({
    nonce: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/)
  })
  .strict()

export const PingResponseSchema = z
  .object({
    ok: z.literal(true),
    nonce: z.string().min(1).max(64),
    timestamp: z.string().datetime()
  })
  .strict()

export const ToolStatusSchema = z
  .object({
    name: z.enum(['ffmpeg', 'ffprobe']),
    available: z.boolean(),
    versionLine: z.string().nullable(),
    error: z.string().nullable()
  })
  .strict()

export const SecurityStatusSchema = z
  .object({
    contextIsolation: z.boolean(),
    nodeIntegration: z.boolean(),
    sandbox: z.boolean(),
    cspEnabled: z.boolean()
  })
  .strict()

export const SystemDiagnosticsSchema = z
  .object({
    appName: z.string().min(1),
    appVersion: z.string().min(1),
    isPackaged: z.boolean(),
    platform: z.string().min(1),
    osRelease: z.string().min(1),
    arch: z.string().min(1),
    electronVersion: z.string().min(1),
    chromeVersion: z.string().min(1),
    nodeVersion: z.string().min(1),
    ffmpeg: ToolStatusSchema,
    ffprobe: ToolStatusSchema,
    security: SecurityStatusSchema,
    checkedAt: z.string().datetime()
  })
  .strict()

export const AppInfoResponseSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    phase: z.string().min(1),
    milestone: z.string().min(1),
    platform: z.string().min(1)
  })
  .strict()

export const WindowStateResponseSchema = z
  .object({
    isMaximized: z.boolean()
  })
  .strict()

const ValidFilePathSchema = z
  .string()
  .trim()
  .min(1, 'A path is required.')
  .max(4096, 'Path is too long.')
  .refine((value) => !value.includes('\0'), {
    message: 'Path must not contain null bytes.'
  })

export const CreateProjectRequestSchema = z
  .object({
    name: ProjectNameSchema,
    directory: ValidFilePathSchema,
    settings: ProjectSettingsSchema
  })
  .strict()

export const CreateAutomaticProjectRequestSchema = z
  .object({ mode: z.enum(STUDIO_MODES).optional() })
  .strict()

export const ProjectStoragePreferenceSchema = z
  .object({ schemaVersion: z.literal(1), directory: ValidFilePathSchema })
  .strict()

export const ProjectStorageSettingsSchema = z
  .object({ directory: ValidFilePathSchema, defaultDirectory: ValidFilePathSchema })
  .strict()

export const OpenProjectRequestSchema = z
  .object({
    filePath: ValidFilePathSchema
  })
  .strict()

export const SaveProjectRequestSchema = z
  .object({
    filePath: ValidFilePathSchema,
    project: ProjectSchema
  })
  .strict()

export const SaveProjectAsRequestSchema = z
  .object({
    currentFilePath: ValidFilePathSchema.nullable().optional(),
    project: ProjectSchema
  })
  .strict()

export const RemoveRecentProjectRequestSchema = z
  .object({
    filePath: ValidFilePathSchema
  })
  .strict()

export const SetDirtyStateRequestSchema = z
  .object({
    isDirty: z.boolean()
  })
  .strict()

export const ProjectDocumentResultSchema = z
  .object({
    project: ProjectSchema,
    filePath: z.string().min(1),
    migratedFromVersion: z.number().int().positive().nullable()
  })
  .strict()

export const PickFolderResponseSchema = z
  .object({
    path: z.string().nullable()
  })
  .strict()

// --- M3 Media IPC Schemas ---

export const MediaImportFailureSchema = z
  .object({
    filePath: z.string().min(1),
    fileName: z.string().min(1),
    message: z.string().min(1)
  })
  .strict()

export const MediaImportResultSchema = z
  .object({
    canceled: z.boolean(),
    imported: z.array(MediaAssetSchema),
    failed: z.array(MediaImportFailureSchema)
  })
  .strict()

export const RelinkMediaRequestSchema = z
  .object({
    assetId: z.string().min(1).max(128),
    expectedMediaType: z.enum(['video', 'audio', 'image'])
  })
  .strict()

export const RelinkMediaResultSchema = z
  .object({
    canceled: z.boolean(),
    asset: MediaAssetSchema.nullable()
  })
  .strict()

export const GetThumbnailRequestSchema = z
  .object({
    assetId: z.string().min(1).max(128),
    filePath: ValidFilePathSchema,
    mediaType: z.enum(['video', 'audio', 'image']),
    durationUs: z.number().int().nonnegative()
  })
  .strict()

export const ThumbnailResponseSchema = z
  .object({
    assetId: z.string().min(1),
    status: z.enum(['ready', 'audio', 'missing', 'failed']),
    dataUrl: z.string().nullable(),
    cached: z.boolean(),
    error: z.string().nullable()
  })
  .strict()

export const GetFrameThumbnailRequestSchema = z
  .object({
    assetId: z.string().min(1).max(128),
    filePath: ValidFilePathSchema,
    timestampUs: z.number().int().nonnegative(),
    maxWidth: z.number().int().min(80).max(640).optional()
  })
  .strict()

export const FrameThumbnailResponseSchema = z
  .object({
    assetId: z.string().min(1),
    timestampUs: z.number().int().nonnegative(),
    status: z.enum(['ready', 'missing', 'failed']),
    dataUrl: z.string().nullable(),
    cached: z.boolean(),
    error: z.string().nullable()
  })
  .strict()

export const CheckAssetsRequestSchema = z
  .object({
    assets: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            path: ValidFilePathSchema
          })
          .strict()
      )
      .max(2000)
  })
  .strict()

export const CheckAssetsResponseSchema = z
  .object({
    availability: z.record(z.string(), z.boolean())
  })
  .strict()

// --- M4 Video Preview IPC Schemas ---

export const CreatePreviewStreamRequestSchema = z
  .object({
    filePath: ValidFilePathSchema
  })
  .strict()

export const CreatePreviewStreamResponseSchema = z
  .object({
    token: z.string().regex(/^[a-f0-9]{32}$/),
    url: z.string().min(1)
  })
  .strict()

export const ReleasePreviewStreamRequestSchema = z
  .object({
    token: z.string().regex(/^[a-f0-9]{32}$/)
  })
  .strict()

// --- M7 Export IPC Schemas ---

export const ExportStatusSchema = z.enum([
  'queued',
  'running',
  'verifying',
  'completed',
  'cancelled',
  'failed'
])

export const PickExportPathRequestSchema = z
  .object({
    defaultFileName: z.string().trim().min(1).max(160)
  })
  .strict()

export const PickExportPathResponseSchema = z
  .object({
    path: z.string().nullable()
  })
  .strict()

export const StartExportRequestSchema = z
  .object({
    project: ProjectSchema,
    settings: ExportSettingsSchema,
    clipEffectsByClipId: ClipEffectsMapSchema.optional(),
    textOverlays: z.array(TextOverlaySchema).max(200).optional(),
    preferNvenc: z.boolean().optional()
  })
  .strict()

// --- M18 Editing Tools IPC Schemas ---

export const GetProjectEffectsRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128)
  })
  .strict()

export const SaveProjectEffectsRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    clipEffects: ClipEffectsMapSchema,
    validClipIds: z.array(z.string().min(1).max(128)).max(10_000).optional()
  })
  .strict()

export const GetProjectTextOverlaysRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128)
  })
  .strict()

export const SaveProjectTextOverlaysRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    textOverlays: z.array(TextOverlaySchema).max(200)
  })
  .strict()

export const DeleteProjectEffectsRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128)
  })
  .strict()

export const SaveToolPresetRequestSchema = z
  .object({
    preset: ToolPresetSchema
  })
  .strict()

export const DeleteToolPresetRequestSchema = z
  .object({
    presetId: z.string().min(1).max(128)
  })
  .strict()

export const StartExportResponseSchema = z
  .object({
    taskId: z.string().min(1),
    outputPath: z.string().min(1),
    totalDurationUs: z.number().int().positive()
  })
  .strict()

export const CancelExportRequestSchema = z
  .object({
    taskId: z.string().min(1).max(128)
  })
  .strict()

export const OpenExportOutputFolderRequestSchema = z
  .object({
    filePath: ValidFilePathSchema
  })
  .strict()

export const ExportProgressEventSchema = z
  .object({
    taskId: z.string().min(1),
    status: ExportStatusSchema,
    percent: z.number().min(0).max(100),
    outTimeUs: z.number().int().nonnegative(),
    totalDurationUs: z.number().int().positive(),
    elapsedMs: z.number().int().nonnegative(),
    etaMs: z.number().int().nonnegative().nullable(),
    speed: z.string().nullable()
  })
  .strict()

export const ExportCompletedEventSchema = z
  .object({
    taskId: z.string().min(1),
    status: z.enum(['completed', 'cancelled', 'failed']),
    outputPath: z.string().min(1),
    elapsedMs: z.number().int().nonnegative(),
    fileSizeBytes: z.number().int().nonnegative().nullable(),
    error: z.string().nullable(),
    diagnosticLog: z.string().nullable()
  })
  .strict()

// --- M9 Media Analysis IPC Schemas ---

export const GetAnalysisStatusRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128).optional()
  })
  .strict()
  .optional()

export const GetAssetIntelligenceOverviewRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    filePath: ValidFilePathSchema
  })
  .strict()

export const GetMediaIntelligenceDatasetRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    filePath: ValidFilePathSchema,
    audioSegmentDurationMs: z.number().int().min(1000).max(120_000).default(15_000)
  })
  .strict()

export const AnalysisStatusResponseSchema = z
  .object({
    worker: WorkerStatusSchema,
    jobs: z.array(AnalysisJobSchema),
    providers: z.array(AnalysisProviderDescriptorSchema),
    cacheStats: AnalysisCacheStatsSchema
  })
  .strict()

export const SubmitAnalysisJobRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    filePath: ValidFilePathSchema,
    analysisType: AnalysisTypeSchema,
    settings: z.record(z.string(), z.unknown()).optional()
  })
  .strict()

export const SubmitAnalysisJobResponseSchema = z
  .object({
    job: AnalysisJobSchema,
    deduplicated: z.boolean()
  })
  .strict()

export const CancelAnalysisJobRequestSchema = z
  .object({
    jobId: z.string().min(1).max(128)
  })
  .strict()

export const GetAnalysisKeyframeRequestSchema = z
  .object({
    cacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    fileName: z.string().regex(/^[a-zA-Z0-9_-]+\.jpg$/)
  })
  .strict()

export const ListAudioStreamsRequestSchema = z
  .object({
    filePath: ValidFilePathSchema
  })
  .strict()

export const DownloadWhisperModelRequestSchema = z
  .object({
    modelSize: WhisperModelSizeSchema
  })
  .strict()

export const DeleteWhisperModelRequestSchema = z
  .object({
    modelSize: WhisperModelSizeSchema
  })
  .strict()

export const ListAudioStreamsResponseSchema = z
  .object({
    streams: z.array(AudioStreamInfoSchema)
  })
  .strict()

export const ListModelsResponseSchema = z
  .object({
    modelsDir: z.string().min(1),
    models: z.array(ModelStatusSchema)
  })
  .strict()

export { ModelDownloadProgressSchema }

export const IpcErrorCodeSchema = z.enum([
  'INVALID_PAYLOAD',
  'UNAUTHORIZED_SENDER',
  'INVALID_PATH',
  'FILE_NOT_FOUND',
  'FILE_EXISTS',
  'FILE_TOO_LARGE',
  'PERMISSION_DENIED',
  'INVALID_PROJECT',
  'UNSUPPORTED_SCHEMA_VERSION',
  'TOOL_UNAVAILABLE',
  'UNSUPPORTED_MEDIA',
  'EXPORT_IN_PROGRESS',
  'INTERNAL_ERROR'
])

export const IpcErrorSchema = z
  .object({
    code: IpcErrorCodeSchema,
    message: z.string().min(1)
  })
  .strict()

export type PingRequest = z.infer<typeof PingRequestSchema>
export type PingResponse = z.infer<typeof PingResponseSchema>
export type ToolStatus = z.infer<typeof ToolStatusSchema>
export type SecurityStatus = z.infer<typeof SecurityStatusSchema>
export type SystemDiagnostics = z.infer<typeof SystemDiagnosticsSchema>
export type AppInfoResponse = z.infer<typeof AppInfoResponseSchema>
export type WindowStateResponse = z.infer<typeof WindowStateResponseSchema>
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>
export type CreateAutomaticProjectRequest = z.infer<typeof CreateAutomaticProjectRequestSchema>
export type ProjectStorageSettings = z.infer<typeof ProjectStorageSettingsSchema>
export type OpenProjectRequest = z.infer<typeof OpenProjectRequestSchema>
export type SaveProjectRequest = z.infer<typeof SaveProjectRequestSchema>
export type SaveProjectAsRequest = z.infer<typeof SaveProjectAsRequestSchema>
export type RemoveRecentProjectRequest = z.infer<typeof RemoveRecentProjectRequestSchema>
export type SetDirtyStateRequest = z.infer<typeof SetDirtyStateRequestSchema>
export type ProjectDocumentResult = z.infer<typeof ProjectDocumentResultSchema>
export type PickFolderResponse = z.infer<typeof PickFolderResponseSchema>
export type MediaImportFailure = z.infer<typeof MediaImportFailureSchema>
export type MediaImportResult = z.infer<typeof MediaImportResultSchema>
export type RelinkMediaRequest = z.infer<typeof RelinkMediaRequestSchema>
export type RelinkMediaResult = z.infer<typeof RelinkMediaResultSchema>
export type GetThumbnailRequest = z.infer<typeof GetThumbnailRequestSchema>
export type ThumbnailResponse = z.infer<typeof ThumbnailResponseSchema>
export type GetFrameThumbnailRequest = z.infer<typeof GetFrameThumbnailRequestSchema>
export type FrameThumbnailResponse = z.infer<typeof FrameThumbnailResponseSchema>
export type CheckAssetsRequest = z.infer<typeof CheckAssetsRequestSchema>
export type CheckAssetsResponse = z.infer<typeof CheckAssetsResponseSchema>
export type CreatePreviewStreamRequest = z.infer<typeof CreatePreviewStreamRequestSchema>
export type CreatePreviewStreamResponse = z.infer<typeof CreatePreviewStreamResponseSchema>
export type ReleasePreviewStreamRequest = z.infer<typeof ReleasePreviewStreamRequestSchema>
export type ExportStatus = z.infer<typeof ExportStatusSchema>
export type PickExportPathRequest = z.infer<typeof PickExportPathRequestSchema>
export type PickExportPathResponse = z.infer<typeof PickExportPathResponseSchema>
export type StartExportRequest = z.infer<typeof StartExportRequestSchema>
export type StartExportResponse = z.infer<typeof StartExportResponseSchema>
export type CancelExportRequest = z.infer<typeof CancelExportRequestSchema>
export type ExportProgressEvent = z.infer<typeof ExportProgressEventSchema>
export type ExportCompletedEvent = z.infer<typeof ExportCompletedEventSchema>
export type GetAnalysisStatusRequest = z.infer<typeof GetAnalysisStatusRequestSchema>
export type GetAssetIntelligenceOverviewRequest = z.infer<
  typeof GetAssetIntelligenceOverviewRequestSchema
>
export type GetMediaIntelligenceDatasetRequest = z.infer<
  typeof GetMediaIntelligenceDatasetRequestSchema
>
export type AnalysisStatusResponse = z.infer<typeof AnalysisStatusResponseSchema>
export type SubmitAnalysisJobRequest = z.infer<typeof SubmitAnalysisJobRequestSchema>
export type SubmitAnalysisJobResponse = z.infer<typeof SubmitAnalysisJobResponseSchema>
export type CancelAnalysisJobRequest = z.infer<typeof CancelAnalysisJobRequestSchema>
export type GetAnalysisKeyframeRequest = z.infer<typeof GetAnalysisKeyframeRequestSchema>
export type ListAudioStreamsRequest = z.infer<typeof ListAudioStreamsRequestSchema>
export type DownloadWhisperModelRequest = z.infer<typeof DownloadWhisperModelRequestSchema>
export type DeleteWhisperModelRequest = z.infer<typeof DeleteWhisperModelRequestSchema>
export type RecentProjectEntryList = z.infer<typeof RecentProjectEntrySchema>[]
export type IpcErrorCode = z.infer<typeof IpcErrorCodeSchema>
export type IpcError = z.infer<typeof IpcErrorSchema>
