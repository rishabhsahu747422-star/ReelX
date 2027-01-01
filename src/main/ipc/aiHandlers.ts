import { z } from 'zod'
import { IPC_CHANNELS } from '@shared/ipc'
import {
  AiGenerationRequestSchema,
  AiProviderIdSchema,
  AiSettingsSchema,
  CancelAiRequestSchema,
  CheckAiHealthRequestSchema,
  ListAiModelsRequestSchema,
  SetGroqApiKeyRequestSchema,
  type AiCredentialStatus,
  type AiGenerationResponse,
  type AiModelInfo,
  type AiProviderHealth,
  type AiSettingsStateResponse
} from '@shared/ai'
import {
  DeleteEditPlanRequestSchema,
  GenerateEditPlanRequestSchema,
  GetEditPlanReadinessRequestSchema,
  ListEditPlansRequestSchema,
  type AiEditPlan,
  type AiEditPlanListEntry,
  type EditPlanAnalysisReadiness
} from '@shared/editPlan'
import {
  CompileTimelineDraftRequestSchema,
  ValidateDraftApplyRequestSchema,
  type TimelineDraft,
  type ValidateDraftApplyResponse
} from '@shared/timelineDraft'
import {
  GetSceneUnderstandingRequestSchema,
  RunSceneUnderstandingRequestSchema,
  type GetSceneUnderstandingResponse,
  type SceneUnderstandingResult,
  type VisionModelCapability
} from '@shared/sceneUnderstanding'
import type { ContentFormatProfile } from '@shared/contentFormats'
import {
  CreativeDirectionProposalSchema,
  type CreativeDirectionProposal,
  type CreativeEditPlan,
  type CreativeEditPlanListEntry
} from '@shared/creativeEditPlan'
import {
  CompileCreativeTimelineDraftRequestSchema,
  ValidateCreativeDraftApplyRequestSchema,
  type CreativeTimelineDraft,
  type ValidateCreativeDraftApplyResponse
} from '@shared/creativeTimelineDraft'
import { ProjectSchema } from '@shared/project'
import { EmptyPayloadSchema } from '@shared/schemas'
import { IpcAppError } from '../services/fileUtils'
import { analyzeMediaFile } from '../services/mediaAnalysis'
import type { MediaStreamRegistry } from '../services/mediaProtocol'
import { AiProviderError } from '../services/ai/types'
import type { AiProviderService } from '../services/ai/aiProviderService'
import type { CreativePlanService } from '../services/ai/creativePlanService'
import type { CreativeTimelineDraftService } from '../services/ai/creativeTimelineDraftService'
import type { AiEditPlanService } from '../services/ai/editPlanService'
import type { SceneUnderstandingService } from '../services/ai/sceneUnderstandingService'
import type { TimelineDraftService } from '../services/ai/timelineDraftService'
import { registerValidatedIpcHandler } from './validation'

function toIpcError(error: unknown): IpcAppError {
  if (error instanceof IpcAppError) return error
  if (error instanceof AiProviderError) {
    if (error.code === 'MISSING_CREDENTIALS' || error.code === 'SECURE_STORAGE_UNAVAILABLE') {
      return new IpcAppError('TOOL_UNAVAILABLE', error.message)
    }
    if (error.code === 'INVALID_CREDENTIALS') {
      return new IpcAppError('PERMISSION_DENIED', error.message)
    }
    if (error.code === 'INVALID_REQUEST') {
      return new IpcAppError('INVALID_PAYLOAD', error.message)
    }
    return new IpcAppError('INTERNAL_ERROR', `[${error.code}] ${error.message}`)
  }
  return new IpcAppError(
    'INTERNAL_ERROR',
    error instanceof Error ? error.message : 'AI provider operation failed.'
  )
}

export function registerAiHandlers(options: {
  aiProviderService: AiProviderService
  editPlanService: AiEditPlanService
  creativePlanService: CreativePlanService
  creativeTimelineDraftService: CreativeTimelineDraftService
  sceneUnderstandingService: SceneUnderstandingService
  timelineDraftService: TimelineDraftService
  mediaStreamRegistry: MediaStreamRegistry
}): void {
  const {
    aiProviderService,
    editPlanService,
    creativePlanService,
    creativeTimelineDraftService,
    sceneUnderstandingService,
    timelineDraftService,
    mediaStreamRegistry
  } = options

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.getSettings,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<AiSettingsStateResponse> => aiProviderService.getSettingsState()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.updateSettings,
    schema: AiSettingsSchema,
    handler: async (_event, payload): Promise<AiSettingsStateResponse> =>
      aiProviderService.updateSettings(payload)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.getCredentialStatus,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<AiCredentialStatus> =>
      aiProviderService.getGroqCredentialStatus()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.setGroqApiKey,
    schema: SetGroqApiKeyRequestSchema,
    handler: async (_event, payload): Promise<AiCredentialStatus> =>
      aiProviderService.setGroqApiKey(payload.apiKey)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.removeGroqApiKey,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<AiCredentialStatus> => aiProviderService.removeGroqApiKey()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.checkHealth,
    schema: CheckAiHealthRequestSchema,
    handler: async (_event, payload): Promise<AiProviderHealth> => {
      try {
        return await aiProviderService.checkHealth({
          provider: payload.provider,
          ollamaEndpoint: payload.ollamaEndpoint,
          model: payload.model
        })
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.listModels,
    schema: ListAiModelsRequestSchema,
    handler: async (_event, payload): Promise<{ models: AiModelInfo[] }> => {
      try {
        const models = await aiProviderService.listModels({
          provider: payload.provider,
          ollamaEndpoint: payload.ollamaEndpoint
        })
        return { models }
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.generateText,
    schema: AiGenerationRequestSchema,
    handler: async (_event, payload): Promise<AiGenerationResponse> => {
      try {
        return await aiProviderService.generateText(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.cancelRequest,
    schema: CancelAiRequestSchema,
    handler: (_event, payload): { cancelled: boolean } => ({
      cancelled: aiProviderService.cancelRequest(payload.requestId)
    })
  })

  // --- M15 Structured AI Edit Plan IPC (read/plan/persist only — never mutates timeline!) ---
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.getEditPlanReadiness,
    schema: GetEditPlanReadinessRequestSchema,
    handler: async (_event, payload): Promise<EditPlanAnalysisReadiness> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized. Import it into the active project first.'
        )
      }
      const assetMeta = await analyzeMediaFile(payload.filePath).catch(() => undefined)
      return editPlanService.getReadiness({
        projectId: payload.projectId,
        assetId: payload.assetId,
        filePath: payload.filePath,
        assetMeta
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.generateEditPlan,
    schema: GenerateEditPlanRequestSchema,
    handler: async (_event, payload): Promise<AiEditPlan> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized. Import it into the active project first.'
        )
      }
      const assetMeta = await analyzeMediaFile(payload.filePath).catch(() => undefined)
      try {
        return await editPlanService.generatePlan(payload, assetMeta)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.cancelEditPlan,
    schema: CancelAiRequestSchema,
    handler: (_event, payload): { cancelled: boolean } => ({
      cancelled: editPlanService.cancelPlanGeneration(payload.requestId)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.listEditPlans,
    schema: ListEditPlansRequestSchema,
    handler: async (_event, payload): Promise<{ plans: AiEditPlanListEntry[] }> => {
      if (payload.filePath && !mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized for inspection.'
        )
      }
      const plans = await editPlanService.listPlans({
        projectId: payload.projectId,
        assetId: payload.assetId,
        filePath: payload.filePath
      })
      return { plans }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.deleteEditPlan,
    schema: DeleteEditPlanRequestSchema,
    handler: async (_event, payload): Promise<{ deleted: boolean }> => ({
      deleted: await editPlanService.deletePlan(payload.planId)
    })
  })

  // --- M16 Deterministic Timeline Draft Compilation & Pre-Apply Validation ---
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.compileTimelineDraft,
    schema: CompileTimelineDraftRequestSchema,
    handler: async (_event, payload): Promise<TimelineDraft> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized. Import it into the active project first.'
        )
      }
      try {
        return await timelineDraftService.compileDraft(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.validateTimelineDraftApply,
    schema: ValidateDraftApplyRequestSchema,
    handler: async (_event, payload): Promise<ValidateDraftApplyResponse> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized. Import it into the active project first.'
        )
      }
      try {
        return await timelineDraftService.validateForApply(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  // --- M19.2 Gym Scene & Action Understanding IPC ---
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.listVisionModels,
    schema: z.object({ provider: AiProviderIdSchema.optional() }).strict().optional(),
    handler: async (_event, payload): Promise<{ models: VisionModelCapability[] }> => {
      try {
        const models = await sceneUnderstandingService.listVisionModels(payload?.provider ?? 'ollama')
        return { models }
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.runSceneUnderstanding,
    schema: RunSceneUnderstandingRequestSchema,
    handler: async (_event, payload): Promise<SceneUnderstandingResult> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized. Import it into the active project first.'
        )
      }
      try {
        return await sceneUnderstandingService.runUnderstanding(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.getSceneUnderstanding,
    schema: GetSceneUnderstandingRequestSchema,
    handler: async (_event, payload): Promise<GetSceneUnderstandingResponse> => {
      if (payload.filePath && !mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          'This media file is not authorized for inspection.'
        )
      }
      return sceneUnderstandingService.getLatest({
        projectId: payload.projectId,
        assetId: payload.assetId,
        filePath: payload.filePath
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.cancelSceneUnderstanding,
    schema: CancelAiRequestSchema,
    handler: (_event, payload): { cancelled: boolean } => ({
      cancelled: sceneUnderstandingService.cancelUnderstanding(payload.requestId)
    })
  })

  // --- M19.4 Content Format Registry & Creative Planning Engine IPC ---
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.listContentFormats,
    schema: EmptyPayloadSchema,
    handler: (): { formats: ContentFormatProfile[] } => ({
      formats: creativePlanService.listFormats()
    })
  })

  const assertProjectAssetsAuthorized = (project: { assets: Array<{ id: string; path: string }> }): void => {
    for (const asset of project.assets) {
      if (!mediaStreamRegistry.isAuthorizedPath(asset.path)) {
        throw new IpcAppError(
          'PERMISSION_DENIED',
          `Asset "${asset.id}" is not authorized. Import or open the project first.`
        )
      }
    }
  }

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.generateAutoCreativePlan,
    schema: z
      .object({
        requestId: z.string().min(1).max(128).optional(),
        project: ProjectSchema,
        assetIds: z.array(z.string().min(1).max(128)).min(1).max(500).optional(),
        customInstructions: z.string().max(4000).optional(),
        targetDurationUs: z.number().int().min(5_000_000).max(600_000_000).nullable().optional(),
        provider: AiProviderIdSchema.optional(),
        model: z.string().trim().max(256).optional()
      })
      .strict(),
    handler: async (_event, payload): Promise<CreativeEditPlan> => {
      assertProjectAssetsAuthorized(payload.project)
      try {
        return await creativePlanService.generateAutoPlan(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.proposeCreativeDirections,
    schema: z
      .object({
        requestId: z.string().min(1).max(128).optional(),
        project: ProjectSchema,
        assetIds: z.array(z.string().min(1).max(128)).min(1).max(500).optional(),
        customInstructions: z.string().max(4000).optional(),
        provider: AiProviderIdSchema.optional(),
        model: z.string().trim().max(256).optional()
      })
      .strict(),
    handler: async (
      _event,
      payload
    ): Promise<{
      directions: CreativeDirectionProposal[]
      warnings: string[]
      provider: 'groq' | 'ollama'
      model: string
      fallbackUsed: boolean
      projectFingerprint: string
    }> => {
      assertProjectAssetsAuthorized(payload.project)
      try {
        return await creativePlanService.proposeCreativeDirections(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.generateCreativeExecutionPlan,
    schema: z
      .object({
        requestId: z.string().min(1).max(128).optional(),
        project: ProjectSchema,
        assetIds: z.array(z.string().min(1).max(128)).min(1).max(500).optional(),
        selectedDirection: CreativeDirectionProposalSchema,
        customInstructions: z.string().max(4000).optional(),
        targetDurationUs: z.number().int().min(5_000_000).max(600_000_000).nullable().optional(),
        provider: AiProviderIdSchema.optional(),
        model: z.string().trim().max(256).optional()
      })
      .strict(),
    handler: async (_event, payload): Promise<CreativeEditPlan> => {
      assertProjectAssetsAuthorized(payload.project)
      try {
        return await creativePlanService.generateExecutionPlanFromDirection(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.listCreativePlans,
    schema: z.object({ project: ProjectSchema }).strict(),
    handler: async (_event, payload): Promise<{ plans: CreativeEditPlanListEntry[] }> => ({
      plans: await creativePlanService.listPlans({ project: payload.project })
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.deleteCreativePlan,
    schema: z.object({ planId: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/) }).strict(),
    handler: async (_event, payload): Promise<{ deleted: boolean }> => ({
      deleted: await creativePlanService.deletePlan(payload.planId)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.cancelCreativePlan,
    schema: CancelAiRequestSchema,
    handler: (_event, payload): { cancelled: boolean } => ({
      cancelled: creativePlanService.cancelRequest(payload.requestId)
    })
  })

  // --- M19.5 Multi-Asset Creative Timeline Draft Compilation & Validation ---
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.compileCreativeTimelineDraft,
    schema: CompileCreativeTimelineDraftRequestSchema,
    handler: async (_event, payload): Promise<CreativeTimelineDraft> => {
      assertProjectAssetsAuthorized(payload.project)
      try {
        return await creativeTimelineDraftService.compileDraft(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.ai.validateCreativeTimelineDraftApply,
    schema: ValidateCreativeDraftApplyRequestSchema,
    handler: async (_event, payload): Promise<ValidateCreativeDraftApplyResponse> => {
      assertProjectAssetsAuthorized(payload.project)
      try {
        return await creativeTimelineDraftService.validateForApply(payload)
      } catch (error) {
        throw toIpcError(error)
      }
    }
  })
}
