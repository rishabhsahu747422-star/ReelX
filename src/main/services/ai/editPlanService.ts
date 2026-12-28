import { nanoid } from 'nanoid'
import { parseStructuredAiResponse, type AiMessage, type AiProviderId } from '@shared/ai'
import {
  AI_MODEL_EDIT_PLAN_JSON_SCHEMA,
  AiEditPlanSchema,
  AiModelEditPlanOutputSchema,
  EDIT_PLAN_OPERATIONS,
  EDIT_PLAN_SCHEMA_VERSION,
  EDITING_OBJECTIVE_GUIDANCE,
  EDITING_OBJECTIVE_LABELS,
  validateEditPlanSemantics,
  type AiEditPlan,
  type AiEditPlanListEntry,
  type EditPlanAnalysisReadiness,
  type GenerateEditPlanRequest
} from '@shared/editPlan'
import type { MediaAsset } from '@shared/project'
import type { AnalysisJobQueue } from '../analysisJobQueue'
import { IpcAppError } from '../fileUtils'
import { logger } from '../logger'
import type { AiProviderService } from './aiProviderService'
import { buildEditPlanContext } from './editPlanContextBuilder'
import type { AiEditPlanStore } from './editPlanStore'
import { AiProviderError } from './types'

const MAX_CORRECTION_RETRIES = 2

export interface EditPlanServiceOptions {
  aiProviderService: AiProviderService
  analysisJobQueue: AnalysisJobQueue
  editPlanStore: AiEditPlanStore
  maxCorrectionRetries?: number
}

function buildSystemPrompt(): string {
  return [
    'You are ReelX Editorial Planner, an assistant that outputs ONLY a strict JSON object representing a non-destructive video edit plan.',
    'Do NOT output markdown commentary, shell commands, FFmpeg flags, code, or file paths.',
    'Ground EVERY timestamp, scene ID, and explanation strictly in the supplied Media Intelligence context.',
    'Do NOT fabricate dialogue, scenes, or audio metrics that are missing or marked stale.',
    `Allowed operation values: ${EDIT_PLAN_OPERATIONS.join(', ')}.`,
    'Allowed priority values: "high", "medium", "low".',
    'All timestamps MUST be non-negative integer microseconds with startUs STRICTLY less than endUs (startUs < endUs <= sourceDurationUs). Never set startUs equal to endUs.',
    'confidence MUST be a number between 0 and 1.',
    'Keep decisionId values unique, matching ^[a-zA-Z0-9_-]+$ (e.g., "d_01", "d_02").',
    'warnings MUST be a JSON array of strings (e.g., [] or ["note"]), never a single string.',
    'evidence and sceneIds MUST be JSON arrays of strings.',
    'suggestedOrder MUST contain unique decisionId values that exist in decisions.',
    'uncertainDecisions MUST contain { decisionId, reason } entries referencing existing decisionId values.',
    'Do NOT heavily overlap positive operations (KEEP/HIGHLIGHT/OPENING/ENDING) with REMOVE on the same timestamp range.',
    'Return ONLY the single requested JSON object with no preamble, no reasoning text, no markdown fences, and no trailing commentary.',
    'Keep explanations concise (1 short sentence each) and produce 3 to 6 high-impact decisions covering the video so the response fits cleanly in the token budget.',
    'Return ONLY a JSON object with EXACT top-level keys:',
    '{',
    '  "planTitle": string,',
    '  "creativeDirection": string,',
    '  "editorialSummary": string,',
    '  "estimatedOutputDurationUs": integer,',
    '  "decisions": [',
    '    {',
    '      "decisionId": string,',
    '      "operation": string,',
    '      "assetId": string,',
    '      "startUs": integer,',
    '      "endUs": integer,',
    '      "sceneIds": string[],',
    '      "priority": "high" | "medium" | "low",',
    '      "confidence": number,',
    '      "explanation": string,',
    '      "evidence": string[],',
    '      "optional": boolean',
    '    }',
    '  ],',
    '  "suggestedOrder": string[],',
    '  "warnings": string[],',
    '  "uncertainDecisions": [{ "decisionId": string, "reason": string }]',
    '}'
  ].join('\n')
}

function buildUserPrompt(params: {
  objectiveLabel: string
  objectiveGuidance: string
  customInstructions: string
  contextText: string
  assetId: string
  sourceDurationUs: number
}): string {
  const parts = [
    `Editing Objective: ${params.objectiveLabel}`,
    `Guidance: ${params.objectiveGuidance}`
  ]
  if (params.customInstructions.trim()) {
    parts.push(`Custom User Instructions: ${params.customInstructions.trim()}`)
  }
  parts.push(
    '',
    `Mandatory constraints: Every decision MUST use assetId "${params.assetId}" and integer timestamps inside [0, ${params.sourceDurationUs}].`,
    '',
    params.contextText,
    '',
    'Produce the complete structured JSON edit plan now.'
  )
  return parts.join('\n')
}

/**
 * Generates, validates (Zod + domain semantics), retries invalid outputs within bounded limits,
 * and persists structured AI Edit Plans (M15). NEVER modifies timelines or source media.
 */
export class AiEditPlanService {
  private readonly aiProviderService: AiProviderService
  private readonly analysisJobQueue: AnalysisJobQueue
  private readonly editPlanStore: AiEditPlanStore
  private readonly maxCorrectionRetries: number
  private readonly activeRequestIds = new Map<string, string>()

  constructor(options: EditPlanServiceOptions) {
    this.aiProviderService = options.aiProviderService
    this.analysisJobQueue = options.analysisJobQueue
    this.editPlanStore = options.editPlanStore
    this.maxCorrectionRetries = Math.max(0, Math.min(3, options.maxCorrectionRetries ?? MAX_CORRECTION_RETRIES))
  }

  async getReadiness(params: {
    projectId: string
    assetId: string
    filePath: string
    assetMeta?: Partial<Pick<MediaAsset, 'durationUs' | 'width' | 'height' | 'fpsNumerator' | 'fpsDenominator' | 'videoCodec' | 'audioCodec' | 'audioChannels' | 'audioSampleRate'>>
  }): Promise<EditPlanAnalysisReadiness> {
    const built = await buildEditPlanContext({
      analysisJobQueue: this.analysisJobQueue,
      projectId: params.projectId,
      assetId: params.assetId,
      filePath: params.filePath,
      assetMeta: params.assetMeta
    })
    return built.readiness
  }

  async listPlans(params: {
    projectId: string
    assetId?: string
    filePath?: string
  }): Promise<AiEditPlanListEntry[]> {
    let currentFingerprint: string | null = null
    if (params.assetId && params.filePath) {
      try {
        const readiness = await this.getReadiness({
          projectId: params.projectId,
          assetId: params.assetId,
          filePath: params.filePath
        })
        currentFingerprint = readiness.analysisFingerprint
      } catch {
        currentFingerprint = null
      }
    }
    return this.editPlanStore.list({
      projectId: params.projectId,
      assetId: params.assetId,
      currentFingerprint
    })
  }

  async deletePlan(planId: string): Promise<boolean> {
    return this.editPlanStore.remove(planId)
  }

  cancelPlanGeneration(planRequestId: string): boolean {
    const activeProviderReqId = this.activeRequestIds.get(planRequestId)
    this.activeRequestIds.delete(planRequestId)
    if (activeProviderReqId) {
      return this.aiProviderService.cancelRequest(activeProviderReqId)
    }
    return this.aiProviderService.cancelRequest(planRequestId)
  }

  async generatePlan(
    request: GenerateEditPlanRequest,
    assetMeta?: Partial<Pick<MediaAsset, 'durationUs' | 'width' | 'height' | 'fpsNumerator' | 'fpsDenominator' | 'videoCodec' | 'audioCodec' | 'audioChannels' | 'audioSampleRate'>>
  ): Promise<AiEditPlan> {
    const built = await buildEditPlanContext({
      analysisJobQueue: this.analysisJobQueue,
      projectId: request.projectId,
      assetId: request.assetId,
      filePath: request.filePath,
      assetMeta
    })

    if (built.sourceDurationUs <= 0) {
      throw new IpcAppError(
        'UNSUPPORTED_MEDIA',
        'Source media duration is zero or unavailable; cannot generate an edit plan.'
      )
    }

    const planRequestId = request.requestId ?? `planreq_${nanoid(10)}`
    const systemPrompt = buildSystemPrompt()
    const baseUserPrompt = buildUserPrompt({
      objectiveLabel: EDITING_OBJECTIVE_LABELS[request.objective],
      objectiveGuidance: EDITING_OBJECTIVE_GUIDANCE[request.objective],
      customInstructions: request.customInstructions,
      contextText: built.promptText,
      assetId: request.assetId,
      sourceDurationUs: built.sourceDurationUs
    })

    const messages: AiMessage[] = [{ role: 'user', content: baseUserPrompt }]
    const validationDiagnostics: string[] = []
    let lockedProvider: AiProviderId | undefined = request.provider
    let lockedModel: string | undefined = request.model || undefined
    let firstFallbackUsed = false
    let firstFallbackFrom: AiProviderId | null = null
    let firstFallbackReason: string | null = null

    try {
      for (let attempt = 0; attempt <= this.maxCorrectionRetries; attempt += 1) {
        const providerRequestId = `${planRequestId}_a${attempt}`
        this.activeRequestIds.set(planRequestId, providerRequestId)

        let aiRes
        try {
          aiRes = await this.aiProviderService.generateText({
            requestId: providerRequestId,
            provider: lockedProvider,
            model: lockedModel,
            systemPrompt,
            messages,
            temperature: attempt === 0 ? 0.2 : 0.0,
            maxTokens: 2048,
            jsonMode: true,
            jsonSchema: { ...AI_MODEL_EDIT_PLAN_JSON_SCHEMA },
            // Allow fallback only on attempt 0; correction retries MUST hit the same provider.
            allowFallback: attempt === 0
          })
        } catch (error) {
          if (error instanceof AiProviderError) {
            throw error
          }
          throw error
        }

        if (attempt === 0) {
          lockedProvider = aiRes.provider
          lockedModel = aiRes.model
          firstFallbackUsed = aiRes.fallbackUsed
          firstFallbackFrom = aiRes.fallbackFrom
          firstFallbackReason = aiRes.fallbackReason
        }

        const parsed = parseStructuredAiResponse(aiRes.text, AiModelEditPlanOutputSchema)
        if (!parsed.ok) {
          const reasonDetail =
            aiRes.finishReason === 'length'
              ? `${parsed.message} (response hit token limit)`
              : parsed.message
          validationDiagnostics.push(`Attempt ${attempt + 1} schema error: ${reasonDetail}`)
          if (attempt < this.maxCorrectionRetries) {
            // Keep only the initial prompt + latest concise correction so retries never overflow 4K context windows.
            // Never insert a synthetic '{}' assistant turn when the model returned empty content.
            const correctionPrompt = `Your previous response failed validation: ${reasonDetail}\nReturn ONLY the single corrected JSON object matching the exact schema and constraints (no preamble, no reasoning, no markdown fences).`
            if (aiRes.text.trim()) {
              messages.splice(
                1,
                messages.length - 1,
                { role: 'assistant', content: aiRes.text.slice(0, 2_500) },
                { role: 'user', content: correctionPrompt }
              )
            } else {
              messages.splice(1, messages.length - 1, { role: 'user', content: correctionPrompt })
            }
            logger.warn('ai-edit-plans', 'Plan schema validation failed; retrying correction', {
              attempt: attempt + 1,
              provider: aiRes.provider,
              finishReason: aiRes.finishReason
            })
            continue
          }
          break
        }

        const semantic = validateEditPlanSemantics(parsed.data, {
          assetId: request.assetId,
          sourceDurationUs: built.sourceDurationUs,
          knownSceneIds: built.knownSceneIds
        })

        if (!semantic.valid) {
          const concise = semantic.errors.slice(0, 8).join('; ')
          validationDiagnostics.push(`Attempt ${attempt + 1} semantic error: ${concise}`)
          if (attempt < this.maxCorrectionRetries) {
            messages.splice(
              1,
              messages.length - 1,
              { role: 'assistant', content: aiRes.text.slice(0, 2_500) },
              {
                role: 'user',
                content: `Your previous edit plan failed semantic validation:\n- ${semantic.errors.slice(0, 8).join('\n- ')}\nFix every listed issue using ONLY valid assetId "${request.assetId}", timestamps inside [0, ${built.sourceDurationUs}], and valid sceneIds from the context. Return ONLY the corrected JSON object.`
              }
            )
            logger.warn('ai-edit-plans', 'Plan semantic validation failed; retrying correction', {
              attempt: attempt + 1,
              provider: aiRes.provider,
              errorCount: semantic.errors.length
            })
            continue
          }
          break
        }

        // Valid plan! Stamp authoritative metadata and persist separately from `.reelx.json`.
        const combinedWarnings = [...parsed.data.warnings, ...semantic.warnings]
        if (built.readiness.visual !== 'ready') {
          combinedWarnings.push(`Visual analysis status was "${built.readiness.visual}" when generating this plan.`)
        }
        if (built.readiness.speech !== 'ready') {
          combinedWarnings.push(`Speech transcription status was "${built.readiness.speech}" when generating this plan.`)
        }
        if (built.readiness.audio !== 'ready') {
          combinedWarnings.push(`Audio intelligence status was "${built.readiness.audio}" when generating this plan.`)
        }

        const fullPlan: AiEditPlan = AiEditPlanSchema.parse({
          schemaVersion: EDIT_PLAN_SCHEMA_VERSION,
          planId: `plan_${nanoid(12)}`,
          projectId: request.projectId,
          assetId: request.assetId,
          sourceDurationUs: built.sourceDurationUs,
          generatedAt: new Date().toISOString(),
          provider: aiRes.provider,
          model: aiRes.model,
          fallbackUsed: firstFallbackUsed,
          fallbackFrom: firstFallbackFrom,
          fallbackReason: firstFallbackReason,
          planTitle: parsed.data.planTitle,
          objective: request.objective,
          customInstructions: request.customInstructions,
          creativeDirection: parsed.data.creativeDirection,
          editorialSummary: parsed.data.editorialSummary,
          estimatedOutputDurationUs: parsed.data.estimatedOutputDurationUs,
          decisions: parsed.data.decisions,
          suggestedOrder: parsed.data.suggestedOrder,
          warnings: combinedWarnings.slice(0, 50),
          uncertainDecisions: parsed.data.uncertainDecisions,
          analysisFingerprint: built.readiness.analysisFingerprint,
          analysisUsed: built.analysisUsed
        })

        const saved = await this.editPlanStore.add(fullPlan)
        logger.info('ai-edit-plans', 'Generated and persisted valid AI edit plan', {
          planId: saved.planId,
          provider: saved.provider,
          model: saved.model,
          attempts: attempt + 1,
          decisionCount: saved.decisions.length,
          fallbackUsed: saved.fallbackUsed
        })
        return saved
      }

      const lastReason =
        validationDiagnostics.join(' | ') || 'Model output failed edit plan validation.'
      logger.warn('ai-edit-plans', 'Exhausted edit plan validation retries', {
        maxRetries: this.maxCorrectionRetries,
        provider: lockedProvider ?? 'unknown'
      })
      throw new AiProviderError({
        code: 'INVALID_RESPONSE',
        provider: lockedProvider ?? null,
        message: `Edit plan generation failed validation after ${this.maxCorrectionRetries + 1} attempt(s): ${lastReason}`,
        recoverable: false
      })
    } finally {
      this.activeRequestIds.delete(planRequestId)
    }
  }
}
