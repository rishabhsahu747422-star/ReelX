import { z } from 'zod'
import { IPC_CHANNELS } from '@shared/ipc'
import type { ProjectFootageUnderstanding } from '@shared/footageUnderstanding'
import { ProjectSchema } from '@shared/project'
import {
  listProviderDescriptors,
  type AnalysisCacheStats,
  type AssetIntelligenceOverview,
  type AudioStreamInfo,
  type MediaIntelligenceDataset,
  type ModelStatus,
  type WorkerStatus
} from '@shared/analysis'
import {
  CancelAnalysisJobRequestSchema,
  DeleteWhisperModelRequestSchema,
  DownloadWhisperModelRequestSchema,
  EmptyPayloadSchema,
  GetAnalysisKeyframeRequestSchema,
  GetAnalysisStatusRequestSchema,
  GetAssetIntelligenceOverviewRequestSchema,
  GetMediaIntelligenceDatasetRequestSchema,
  ListAudioStreamsRequestSchema,
  SubmitAnalysisJobRequestSchema,
  type AnalysisStatusResponse,
  type SubmitAnalysisJobResponse
} from '@shared/schemas'
import type { AnalysisCache } from '../services/analysisCache'
import type { AnalysisJobQueue } from '../services/analysisJobQueue'
import type { FootageUnderstandingService } from '../services/footageUnderstandingService'
import { IpcAppError } from '../services/fileUtils'
import { logger } from '../services/logger'
import { probeAudioStreams } from '../services/mediaAnalysis'
import type { MediaStreamRegistry } from '../services/mediaProtocol'
import type { WhisperModelService } from '../services/whisperModelService'
import type { WorkerService } from '../services/workerService'
import { registerValidatedIpcHandler } from './validation'

export function registerAnalysisHandlers(options: {
  workerService: WorkerService
  analysisCache: AnalysisCache
  analysisJobQueue: AnalysisJobQueue
  footageUnderstandingService: FootageUnderstandingService
  whisperModelService: WhisperModelService
  mediaStreamRegistry: MediaStreamRegistry
}): void {
  const {
    workerService,
    analysisCache,
    analysisJobQueue,
    footageUnderstandingService,
    whisperModelService,
    mediaStreamRegistry
  } = options

  // Never spawns the Python worker — strictly read-only status inspection.
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.getStatus,
    schema: GetAnalysisStatusRequestSchema,
    handler: async (_event, payload): Promise<AnalysisStatusResponse> => {
      await analysisJobQueue.initialize()
      const cacheStats = await analysisCache.getStats()
      return {
        worker: workerService.getStatus(),
        jobs: analysisJobQueue.listJobs(payload?.projectId),
        providers: listProviderDescriptors(),
        cacheStats
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.getAssetOverview,
    schema: GetAssetIntelligenceOverviewRequestSchema,
    handler: async (_event, payload): Promise<AssetIntelligenceOverview> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This file is not authorized for inspection. Import it into the active project first.'
        )
      }
      return analysisJobQueue.getAssetIntelligenceOverview(
        payload.projectId,
        payload.assetId,
        payload.filePath
      )
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.getMediaDataset,
    schema: GetMediaIntelligenceDatasetRequestSchema,
    handler: async (_event, payload): Promise<MediaIntelligenceDataset> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This file is not authorized for inspection. Import it into the active project first.'
        )
      }
      return analysisJobQueue.buildMediaIntelligenceDataset({
        projectId: payload.projectId,
        assetId: payload.assetId,
        filePath: payload.filePath,
        audioSegmentDurationMs: payload.audioSegmentDurationMs
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.buildFootageUnderstanding,
    schema: z
      .object({
        project: ProjectSchema,
        assetIds: z.array(z.string().min(1).max(128)).max(500).optional(),
        forceRecompute: z.boolean().optional()
      })
      .strict(),
    handler: async (_event, payload): Promise<ProjectFootageUnderstanding> => {
      const targetAssets = payload.assetIds?.length
        ? payload.project.assets.filter((a) => payload.assetIds!.includes(a.id))
        : payload.project.assets
      for (const asset of targetAssets) {
        if (!mediaStreamRegistry.isAuthorizedPath(asset.path)) {
          throw new IpcAppError(
            'PERMISSION_DENIED',
            `Asset "${asset.id}" is not authorized. Import or open the project first.`
          )
        }
      }
      return footageUnderstandingService.buildProjectUnderstanding({
        project: payload.project,
        assetIds: payload.assetIds,
        forceRecompute: payload.forceRecompute
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.getFootageUnderstanding,
    schema: z.object({ projectId: z.string().min(1).max(128) }).strict(),
    handler: async (
      _event,
      payload
    ): Promise<{ understanding: ProjectFootageUnderstanding | null }> => ({
      understanding: await footageUnderstandingService.getProjectUnderstanding(payload.projectId)
    })
  })

  // Explicitly starts the Python worker (on user request) and inspects health + capabilities.
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.probeWorker,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<WorkerStatus> => {
      try {
        await workerService.checkHealth()
        await workerService.fetchCapabilities()
        return workerService.getStatus()
      } catch (error) {
        logger.warn('worker', 'Worker probe failed', {
          message: error instanceof Error ? error.message : String(error)
        })
        return workerService.getStatus()
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.shutdownWorker,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<WorkerStatus> => {
      await workerService.shutdown()
      return workerService.getStatus()
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.submitJob,
    schema: SubmitAnalysisJobRequestSchema,
    handler: async (_event, payload): Promise<SubmitAnalysisJobResponse> => {
      // Restrict analysis strictly to media paths authorized via Media Bin import or project open.
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        logger.warn('security', 'Blocked analysis request for unauthorized media path')
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This file is not authorized for analysis. Import it into the active project first.'
        )
      }

      return analysisJobQueue.submitJob({
        projectId: payload.projectId,
        assetId: payload.assetId,
        filePath: payload.filePath,
        analysisType: payload.analysisType,
        settings: payload.settings
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.cancelJob,
    schema: CancelAnalysisJobRequestSchema,
    handler: (_event, payload): { cancelled: boolean } => ({
      cancelled: analysisJobQueue.cancelJob(payload.jobId)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.getKeyframe,
    schema: GetAnalysisKeyframeRequestSchema,
    handler: async (_event, payload): Promise<{ dataUrl: string | null }> => ({
      dataUrl: await analysisCache.readKeyframeDataUrl(payload.cacheKey, payload.fileName)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.listAudioStreams,
    schema: ListAudioStreamsRequestSchema,
    handler: async (_event, payload): Promise<{ streams: AudioStreamInfo[] }> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This file is not authorized for inspection. Import it into the active project first.'
        )
      }
      const streams = await probeAudioStreams(payload.filePath)
      return { streams }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.listModels,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<{ modelsDir: string; models: ModelStatus[] }> =>
      whisperModelService.listModels()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.downloadModel,
    schema: DownloadWhisperModelRequestSchema,
    handler: async (event, payload): Promise<{ model: ModelStatus }> => {
      const sender = event.sender
      const model = await whisperModelService.downloadModel(payload.modelSize, (progress) => {
        if (!sender.isDestroyed()) {
          sender.send(IPC_CHANNELS.analysis.modelDownloadProgress, progress)
        }
      })
      return { model }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.cancelModelDownload,
    schema: EmptyPayloadSchema,
    handler: (): { cancelled: boolean } => ({
      cancelled: whisperModelService.cancelDownload()
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.deleteModel,
    schema: DeleteWhisperModelRequestSchema,
    handler: async (_event, payload): Promise<{ deleted: boolean }> => ({
      deleted: await whisperModelService.deleteModel(payload.modelSize)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.analysis.clearCache,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<{ removed: number; cacheStats: AnalysisCacheStats }> => {
      const { removed } = await analysisCache.clear()
      const cacheStats = await analysisCache.getStats()
      return { removed, cacheStats }
    }
  })
}
