import { z } from 'zod'
import { AiProviderIdSchema } from './ai'

/**
 * Shared versioned AI Edit Plan contracts for ReelX Phase 3 (M15).
 *
 * Security & scope invariants:
 * - Plans are declarative editorial proposals ONLY — NOT executable timeline commands.
 * - No shell commands, FFmpeg arguments, JavaScript, or filesystem paths are permitted.
 * - All timestamps are non-negative integer microseconds.
 * - Plans are stored separately from canonical `.reelx.json` (`schemaVersion: 1`).
 */

export const EDIT_PLAN_SCHEMA_VERSION = 1 as const

export const EDIT_PLAN_OPERATIONS = [
  'KEEP',
  'REMOVE',
  'TRIM',
  'REORDER',
  'HIGHLIGHT',
  'OPENING',
  'ENDING',
  'AUDIO_REVIEW'
] as const

export type EditPlanOperation = (typeof EDIT_PLAN_OPERATIONS)[number]
export const EditPlanOperationSchema = z.enum(EDIT_PLAN_OPERATIONS)

export const EDIT_PLAN_PRIORITIES = ['high', 'medium', 'low'] as const
export type EditPlanPriority = (typeof EDIT_PLAN_PRIORITIES)[number]
export const EditPlanPrioritySchema = z.enum(EDIT_PLAN_PRIORITIES)

export const EDITING_OBJECTIVES = [
  'gameplay_highlight',
  'cinematic_storytelling',
  'fast_paced_highlight',
  'tutorial_informative',
  'conversational_speech',
  'custom'
] as const

export type EditingObjective = (typeof EDITING_OBJECTIVES)[number]
export const EditingObjectiveSchema = z.enum(EDITING_OBJECTIVES)

export const EDITING_OBJECTIVE_LABELS: Readonly<Record<EditingObjective, string>> = {
  gameplay_highlight: 'General gameplay highlight',
  cinematic_storytelling: 'Cinematic storytelling',
  fast_paced_highlight: 'Fast-paced highlight edit',
  tutorial_informative: 'Tutorial / informative edit',
  conversational_speech: 'Conversational / speech-focused edit',
  custom: 'Custom user instructions'
}

export const EDITING_OBJECTIVE_GUIDANCE: Readonly<Record<EditingObjective, string>> = {
  gameplay_highlight:
    'Prioritize exciting action moments, key narrative beats, and clear transitions; trim dead downtime and repetitive menuing.',
  cinematic_storytelling:
    'Build a cohesive arc with a strong atmospheric opening, deliberate pacing, clear emotional beats, and a resonant ending.',
  fast_paced_highlight:
    'Maximize energy and momentum with tight trims, punchy opening hook, rapid progression, and removal of slow pauses.',
  tutorial_informative:
    'Preserve clear explanations, sequential instructions, and helpful visual context; trim filler silences and false starts.',
  conversational_speech:
    'Anchor edits around coherent spoken segments, cut awkward silences and audio glitches, and keep dialogue flow natural.',
  custom:
    'Follow the user custom creative instructions strictly while keeping all timestamps and references grounded in the provided analysis.'
}

// Reject obvious command/code/path strings inside text fields? Keep strict structural validation
// and additionally guard IDs strictly with identifier regexes.
const SafeIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, 'ID may contain only letters, digits, underscores, and hyphens.')

export const EditPlanDecisionSchema = z
  .object({
    decisionId: SafeIdSchema,
    operation: EditPlanOperationSchema,
    assetId: z.string().trim().min(1).max(128),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    sceneIds: z.array(SafeIdSchema).max(50),
    priority: EditPlanPrioritySchema,
    confidence: z.number().min(0).max(1),
    explanation: z.string().trim().min(1).max(1000),
    evidence: z.array(z.string().trim().min(1).max(400)).max(20),
    optional: z.boolean()
  })
  .strict()

export type EditPlanDecision = z.infer<typeof EditPlanDecisionSchema>

/**
 * The strict JSON schema the AI model itself must produce (metadata fields stamped by main process).
 */
export const AiModelEditPlanOutputSchema = z
  .object({
    planTitle: z.string().trim().min(1).max(160),
    creativeDirection: z.string().trim().min(1).max(600),
    editorialSummary: z.string().trim().min(1).max(2000),
    estimatedOutputDurationUs: z.number().int().nonnegative(),
    decisions: z.array(EditPlanDecisionSchema).min(1).max(200),
    suggestedOrder: z.array(SafeIdSchema).min(1).max(200),
    warnings: z.array(z.string().trim().min(1).max(500)).max(50),
    uncertainDecisions: z
      .array(
        z
          .object({
            decisionId: SafeIdSchema,
            reason: z.string().trim().min(1).max(500)
          })
          .strict()
      )
      .max(100)
  })
  .strict()

export type AiModelEditPlanOutput = z.infer<typeof AiModelEditPlanOutputSchema>

/**
 * Grammar-compatible JSON Schema mirroring `AiModelEditPlanOutputSchema` for providers
 * that support native schema-constrained structured outputs (e.g., Ollama `/api/chat` `format`).
 * Strict Zod validation (`AiModelEditPlanOutputSchema`) still runs unconditionally on the result.
 */
export const AI_MODEL_EDIT_PLAN_JSON_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'planTitle',
    'creativeDirection',
    'editorialSummary',
    'estimatedOutputDurationUs',
    'decisions',
    'suggestedOrder',
    'warnings',
    'uncertainDecisions'
  ],
  properties: {
    planTitle: { type: 'string' },
    creativeDirection: { type: 'string' },
    editorialSummary: { type: 'string' },
    estimatedOutputDurationUs: { type: 'integer' },
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'decisionId',
          'operation',
          'assetId',
          'startUs',
          'endUs',
          'sceneIds',
          'priority',
          'confidence',
          'explanation',
          'evidence',
          'optional'
        ],
        properties: {
          decisionId: { type: 'string' },
          operation: { type: 'string', enum: [...EDIT_PLAN_OPERATIONS] },
          assetId: { type: 'string' },
          startUs: { type: 'integer' },
          endUs: { type: 'integer' },
          sceneIds: { type: 'array', items: { type: 'string' } },
          priority: { type: 'string', enum: [...EDIT_PLAN_PRIORITIES] },
          confidence: { type: 'number' },
          explanation: { type: 'string' },
          evidence: { type: 'array', items: { type: 'string' } },
          optional: { type: 'boolean' }
        }
      }
    },
    suggestedOrder: { type: 'array', items: { type: 'string' } },
    warnings: { type: 'array', items: { type: 'string' } },
    uncertainDecisions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['decisionId', 'reason'],
        properties: {
          decisionId: { type: 'string' },
          reason: { type: 'string' }
        }
      }
    }
  }
}

/**
 * Full versioned persisted AI Edit Plan (stamped with authoritative main-process metadata).
 */
export const AiEditPlanSchema = z
  .object({
    schemaVersion: z.literal(EDIT_PLAN_SCHEMA_VERSION),
    planId: SafeIdSchema,
    projectId: z.string().trim().min(1).max(128),
    assetId: z.string().trim().min(1).max(128),
    sourceDurationUs: z.number().int().positive(),
    generatedAt: z.string().datetime(),
    provider: AiProviderIdSchema,
    model: z.string().trim().min(1).max(256),
    fallbackUsed: z.boolean(),
    fallbackFrom: AiProviderIdSchema.nullable(),
    fallbackReason: z.string().nullable(),
    planTitle: z.string().trim().min(1).max(160),
    objective: EditingObjectiveSchema,
    customInstructions: z.string().max(4000),
    creativeDirection: z.string().trim().min(1).max(600),
    editorialSummary: z.string().trim().min(1).max(2000),
    estimatedOutputDurationUs: z.number().int().nonnegative(),
    decisions: z.array(EditPlanDecisionSchema).min(1).max(200),
    suggestedOrder: z.array(SafeIdSchema).min(1).max(200),
    warnings: z.array(z.string().trim().min(1).max(500)).max(50),
    uncertainDecisions: z
      .array(
        z
          .object({
            decisionId: SafeIdSchema,
            reason: z.string().trim().min(1).max(500)
          })
          .strict()
      )
      .max(100),
    analysisFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    analysisUsed: z
      .object({
        visual: z.enum(['used', 'missing', 'stale', 'truncated']),
        speech: z.enum(['used', 'missing', 'stale', 'truncated']),
        audio: z.enum(['used', 'missing', 'stale', 'truncated'])
      })
      .strict()
  })
  .strict()

export type AiEditPlan = z.infer<typeof AiEditPlanSchema>

export const AiEditPlanListEntrySchema = z
  .object({
    plan: AiEditPlanSchema,
    stale: z.boolean(),
    staleReason: z.string().nullable()
  })
  .strict()

export type AiEditPlanListEntry = z.infer<typeof AiEditPlanListEntrySchema>

export const EditPlanAnalysisReadinessSchema = z
  .object({
    assetId: z.string().min(1),
    sourceAvailable: z.boolean(),
    analysisFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    visual: z.enum(['ready', 'missing', 'stale']),
    speech: z.enum(['ready', 'missing', 'stale']),
    audio: z.enum(['ready', 'missing', 'stale']),
    sceneCount: z.number().int().nonnegative(),
    transcriptSegmentCount: z.number().int().nonnegative(),
    silenceIntervalCount: z.number().int().nonnegative(),
    notes: z.array(z.string())
  })
  .strict()

export type EditPlanAnalysisReadiness = z.infer<typeof EditPlanAnalysisReadinessSchema>

export const GenerateEditPlanRequestSchema = z
  .object({
    requestId: z.string().min(1).max(128).optional(),
    projectId: z.string().trim().min(1).max(128),
    assetId: z.string().trim().min(1).max(128),
    filePath: z.string().trim().min(1).max(4096).refine((v) => !v.includes('\0')),
    objective: EditingObjectiveSchema,
    customInstructions: z.string().max(4000).default(''),
    provider: AiProviderIdSchema.optional(),
    model: z.string().trim().max(256).optional()
  })
  .strict()

export type GenerateEditPlanRequest = z.infer<typeof GenerateEditPlanRequestSchema>

export const GetEditPlanReadinessRequestSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    assetId: z.string().trim().min(1).max(128),
    filePath: z.string().trim().min(1).max(4096).refine((v) => !v.includes('\0'))
  })
  .strict()

export const ListEditPlansRequestSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    assetId: z.string().trim().min(1).max(128).optional(),
    filePath: z.string().trim().min(1).max(4096).refine((v) => !v.includes('\0')).optional()
  })
  .strict()

export const DeleteEditPlanRequestSchema = z
  .object({
    planId: SafeIdSchema
  })
  .strict()

export interface SemanticValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
}

/**
 * Domain-level semantic validation executed AFTER Zod structural validation.
 * NEVER silently repairs invalid timestamps, invents missing IDs, or drops bad decisions.
 */
export function validateEditPlanSemantics(
  plan: AiModelEditPlanOutput,
  context: {
    assetId: string
    sourceDurationUs: number
    knownSceneIds: ReadonlySet<string>
  }
): SemanticValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const seenDecisionIds = new Set<string>()
  const decisionById = new Map<string, EditPlanDecision>()

  for (const d of plan.decisions) {
    if (seenDecisionIds.has(d.decisionId)) {
      errors.push(`Duplicate decisionId "${d.decisionId}".`)
      continue
    }
    seenDecisionIds.add(d.decisionId)
    decisionById.set(d.decisionId, d)

    if (d.assetId !== context.assetId) {
      errors.push(
        `Decision "${d.decisionId}" references assetId "${d.assetId}", expected "${context.assetId}".`
      )
    }

    if (d.startUs < 0 || d.endUs <= d.startUs) {
      errors.push(
        `Decision "${d.decisionId}" has invalid bounds [${d.startUs}, ${d.endUs}] (startUs must be < endUs).`
      )
    }

    if (context.sourceDurationUs > 0 && d.endUs > context.sourceDurationUs) {
      errors.push(
        `Decision "${d.decisionId}" endUs (${d.endUs}) exceeds sourceDurationUs (${context.sourceDurationUs}).`
      )
    }

    if (!Number.isFinite(d.confidence) || d.confidence < 0 || d.confidence > 1) {
      errors.push(`Decision "${d.decisionId}" confidence (${d.confidence}) must be between 0 and 1.`)
    }

    for (const sceneId of d.sceneIds) {
      if (context.knownSceneIds.size === 0) {
        errors.push(
          `Decision "${d.decisionId}" references sceneId "${sceneId}", but no scene analysis is available.`
        )
      } else if (!context.knownSceneIds.has(sceneId)) {
        errors.push(`Decision "${d.decisionId}" references unknown sceneId "${sceneId}".`)
      }
    }
  }

  // Validate suggestedOrder references existing unique decision IDs
  const seenOrder = new Set<string>()
  for (const id of plan.suggestedOrder) {
    if (!seenDecisionIds.has(id)) {
      errors.push(`suggestedOrder references unknown decisionId "${id}".`)
    }
    if (seenOrder.has(id)) {
      errors.push(`suggestedOrder contains duplicate decisionId "${id}".`)
    }
    seenOrder.add(id)
  }

  // Validate uncertainDecisions reference existing decision IDs
  for (const u of plan.uncertainDecisions) {
    if (!seenDecisionIds.has(u.decisionId)) {
      errors.push(`uncertainDecisions references unknown decisionId "${u.decisionId}".`)
    }
  }

  // Estimated output duration plausibility
  if (context.sourceDurationUs > 0 && plan.estimatedOutputDurationUs > context.sourceDurationUs * 1.15) {
    errors.push(
      `estimatedOutputDurationUs (${plan.estimatedOutputDurationUs}) exceeds plausible limit relative to sourceDurationUs (${context.sourceDurationUs}).`
    )
  }
  if (plan.estimatedOutputDurationUs === 0 && plan.decisions.some((d) => d.operation === 'KEEP' || d.operation === 'HIGHLIGHT' || d.operation === 'OPENING')) {
    warnings.push(
      'estimatedOutputDurationUs is 0 despite KEEP/HIGHLIGHT/OPENING decisions being present.'
    )
  }

  // Detect contradictory overlapping KEEP/HIGHLIGHT vs REMOVE decisions
  const positiveOps = new Set<EditPlanOperation>(['KEEP', 'HIGHLIGHT', 'OPENING', 'ENDING'])
  const decisions = Array.from(decisionById.values())
  for (let i = 0; i < decisions.length; i += 1) {
    const a = decisions[i]!
    for (let j = i + 1; j < decisions.length; j += 1) {
      const b = decisions[j]!
      const overlap = Math.min(a.endUs, b.endUs) - Math.max(a.startUs, b.startUs)
      if (overlap <= 0) continue
      const aPos = positiveOps.has(a.operation)
      const bPos = positiveOps.has(b.operation)
      const aRem = a.operation === 'REMOVE'
      const bRem = b.operation === 'REMOVE'
      if ((aPos && bRem) || (bPos && aRem)) {
        const minDur = Math.min(a.endUs - a.startUs, b.endUs - b.startUs)
        if (overlap >= minDur * 0.8) {
          errors.push(
            `Contradictory overlapping decisions: "${a.decisionId}" (${a.operation}) and "${b.decisionId}" (${b.operation}) heavily overlap on [${Math.max(a.startUs, b.startUs)}, ${Math.min(a.endUs, b.endUs)}].`
          )
        } else {
          warnings.push(
            `Partial overlap between "${a.decisionId}" (${a.operation}) and "${b.decisionId}" (${b.operation}). Review boundary carefully.`
          )
        }
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings }
}
