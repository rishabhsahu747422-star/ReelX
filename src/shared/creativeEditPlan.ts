import { z } from 'zod'
import { AiProviderIdSchema } from './ai'
import { AudioStrategySchema, DEFAULT_CONTENT_FORMAT_REGISTRY, type ContentFormatRegistry } from './contentFormats'
import { getEditingToolDescriptor } from './editingTools'
import {
  buildEditorialMomentsForAsset,
  MAX_EDITORIAL_MOMENTS_PER_SCENE,
  validateMomentProvenance,
  validateSceneBoundaryIntegrity,
  validateShotMomentSelection,
  type EditorialMomentCandidate
} from './editorialMoments'
import type { SilenceInterval, VisualActivityCurve } from './analysis'
import type { ProjectFootageUnderstanding } from './footageUnderstanding'
import type { Project } from './project'

/**
 * Shared versioned contracts for M19.4 Creative Planning Engine.
 *
 * Security & scope invariants:
 * - Stored in a SEPARATE sidecar (`userData/creative-edit-plans.json`).
 * - NEVER modifies M15 `ai-edit-plans.json` or canonical `.reelx.json` (`schemaVersion: 1`).
 * - Strictly rejects shell commands, FFmpeg filter strings, executable code, and file paths.
 * - Validates every recommended editing tool ID and parameter strictly against M18 registry schemas.
 * - Explicitly flags unsupported capabilities (e.g., transitions, text overlays, crop/reframe)
 *   as warnings rather than pretending they are executable.
 */

export const CREATIVE_EDIT_PLAN_SCHEMA_VERSION = 1 as const
export const CREATIVE_PLAN_MODES = ['auto', 'creative'] as const
export type CreativePlanMode = (typeof CREATIVE_PLAN_MODES)[number]
export const CreativePlanModeSchema = z.enum(CREATIVE_PLAN_MODES)

export const CANONICAL_STORY_ROLES = ['hook', 'setup', 'context', 'main', 'peak', 'ending'] as const
export type CanonicalStoryRole = (typeof CANONICAL_STORY_ROLES)[number]
export const CanonicalStoryRoleSchema = z.enum(CANONICAL_STORY_ROLES)

/**
 * Full backward-compatible shot-role union. New AI plans use `CANONICAL_STORY_ROLES`;
 * legacy M19.4 plans (`body`, `climax`, `outro`, `b_roll`, `quote_bg`) remain valid
 * and normalize deterministically via `toConceptualStoryRole()`.
 */
export const SHOT_ROLES = [
  ...CANONICAL_STORY_ROLES,
  'body',
  'climax',
  'outro',
  'b_roll',
  'quote_bg'
] as const
export type ShotRole = (typeof SHOT_ROLES)[number]
export const ShotRoleSchema = z.enum(SHOT_ROLES)

export function toConceptualStoryRole(role: ShotRole): CanonicalStoryRole {
  switch (role) {
    case 'hook':
      return 'hook'
    case 'setup':
      return 'setup'
    case 'context':
    case 'b_roll':
    case 'quote_bg':
      return 'context'
    case 'main':
    case 'body':
      return 'main'
    case 'peak':
    case 'climax':
      return 'peak'
    case 'ending':
    case 'outro':
      return 'ending'
  }
}

const STORY_ROLE_ORDER: Readonly<Record<CanonicalStoryRole, number>> = {
  hook: 0,
  setup: 1,
  context: 2,
  main: 3,
  peak: 4,
  ending: 5
}

const REPEATED_PEAK_ALLOWED_FORMATS = new Set<string>([
  'workout_montage',
  'physique_flex',
  'transformation'
])

export const MIN_EFFECTIVE_CROSSFADE_US = 20_000 as const

export const TEXT_SUGGESTION_KINDS = ['quote', 'caption', 'title', 'callout'] as const
export type TextSuggestionKind = (typeof TEXT_SUGGESTION_KINDS)[number]
export const TextSuggestionKindSchema = z.enum(TEXT_SUGGESTION_KINDS)

export const SAFE_MIN_PLAYBACK_RATE = 0.25 as const
export const SAFE_MAX_PLAYBACK_RATE = 4.0 as const

// Guard against AI sneaking FFmpeg commands, shell chains, code, or filesystem paths into prose/IDs.
const FORBIDDEN_COMMAND_PATTERNS: readonly RegExp[] = [
  /\bffmpeg\b\s+-/i,
  /\bffprobe\b\s+-/i,
  /\bpowershell\b|\bcmd\.exe\b|\bbash\s+-c\b/i,
  /\bfilter_complex\b|\b-vf\b|\b-af\b/i,
  /[a-zA-Z]:\\[^\s]+/,
  /\$\([^)]+\)|`[^`]+`/
]

export function containsForbiddenCommandPattern(text: string): boolean {
  return FORBIDDEN_COMMAND_PATTERNS.some((re) => re.test(text))
}

const SafeIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, 'ID must contain only letters, digits, underscores, and hyphens.')

const SafeTextSchema = (maxLen: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLen)
    .refine((v) => !containsForbiddenCommandPattern(v), {
      message: 'Text must not contain shell commands, FFmpeg flags, code execution, or filesystem paths.'
    })

export const CreativeToolRecommendationSchema = z
  .object({
    toolId: z.string().trim().min(1).max(64),
    params: z.record(z.string(), z.number().finite()),
    rationale: SafeTextSchema(300)
  })
  .strict()
export type CreativeToolRecommendation = z.infer<typeof CreativeToolRecommendationSchema>

export const CreativeShotSelectionSchema = z
  .object({
    shotId: SafeIdSchema,
    assetId: z.string().trim().min(1).max(128),
    sceneId: SafeIdSchema.nullable(),
    sourceStartUs: z.number().int().nonnegative(),
    sourceEndUs: z.number().int().positive(),
    role: ShotRoleSchema,
    playbackRate: z.number().finite().min(SAFE_MIN_PLAYBACK_RATE).max(SAFE_MAX_PLAYBACK_RATE),
    rationale: SafeTextSchema(400),
    evidenceRefs: z.array(z.string().trim().min(1).max(120)).max(12),
    recommendedEffects: z.array(CreativeToolRecommendationSchema).max(6),
    requestedCapabilities: z.array(z.string().trim().min(1).max(80)).max(8),
    confidence: z.number().min(0).max(1),
    momentId: z.string().trim().min(1).max(64).nullable().optional(),
    originalSceneStartUs: z.number().int().nonnegative().optional(),
    originalSceneEndUs: z.number().int().positive().optional(),
    trimReason: z.string().trim().max(400).optional(),
    momentEvidence: z.array(z.string().trim().min(1).max(64)).max(12).optional()
  })
  .strict()
  .refine((s) => s.sourceEndUs > s.sourceStartUs, {
    message: 'Shot sourceEndUs must be strictly greater than sourceStartUs.',
    path: ['sourceEndUs']
  })
export type CreativeShotSelection = z.infer<typeof CreativeShotSelectionSchema>

export const CreativeTextSuggestionSchema = z
  .object({
    textId: SafeIdSchema,
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    kind: TextSuggestionKindSchema,
    text: SafeTextSchema(240),
    rationale: SafeTextSchema(300)
  })
  .strict()
  .refine((t) => t.endUs > t.startUs, {
    message: 'Text suggestion endUs must be greater than startUs.',
    path: ['endUs']
  })
export type CreativeTextSuggestion = z.infer<typeof CreativeTextSuggestionSchema>

export const CreativeDirectionProposalSchema = z
  .object({
    directionId: SafeIdSchema,
    formatId: z.string().trim().min(1).max(64),
    title: SafeTextSchema(120),
    concept: SafeTextSchema(500),
    intendedAudience: SafeTextSchema(160),
    emotionalTone: SafeTextSchema(120),
    openingHook: SafeTextSchema(300),
    pacingStrategy: SafeTextSchema(300),
    audioStrategy: AudioStrategySchema,
    typographyPlan: z.string().trim().max(240).nullable(),
    rationale: SafeTextSchema(400),
    evidenceAssetIds: z.array(z.string().trim().min(1).max(128)).min(1).max(50),
    estimatedDurationUs: z.number().int().positive(),
    confidence: z.number().min(0).max(1)
  })
  .strict()
export type CreativeDirectionProposal = z.infer<typeof CreativeDirectionProposalSchema>

/**
 * AI model JSON output schema for Creative Edit Stage 1 (proposing 2–3 distinct directions).
 */
export const AiCreativeDirectionsOutputSchema = z
  .object({
    directions: z.array(CreativeDirectionProposalSchema).min(2).max(3),
    warnings: z.array(SafeTextSchema(300)).max(20)
  })
  .strict()
export type AiCreativeDirectionsOutput = z.infer<typeof AiCreativeDirectionsOutputSchema>

/**
 * AI model JSON output schema for full execution plans (Auto Edit OR Creative Stage 2).
 */
export const AiCreativePlanOutputSchema = z
  .object({
    selectedFormatId: z.string().trim().min(1).max(64),
    planTitle: SafeTextSchema(160),
    creativeConcept: SafeTextSchema(600),
    intendedAudience: SafeTextSchema(200),
    emotionalTone: SafeTextSchema(120),
    openingHook: SafeTextSchema(300),
    pacingStrategy: SafeTextSchema(400),
    audioStrategy: AudioStrategySchema,
    rationale: SafeTextSchema(600),
    confidence: z.number().min(0).max(1),
    shotSelections: z.array(CreativeShotSelectionSchema).min(1).max(80),
    textSuggestions: z.array(CreativeTextSuggestionSchema).max(30),
    requestedUnsupportedCapabilities: z.array(z.string().trim().min(1).max(120)).max(20),
    warnings: z.array(SafeTextSchema(400)).max(30)
  })
  .strict()
export type AiCreativePlanOutput = z.infer<typeof AiCreativePlanOutputSchema>

export const CreativeEditPlanSchema = z
  .object({
    schemaVersion: z.literal(CREATIVE_EDIT_PLAN_SCHEMA_VERSION),
    planId: SafeIdSchema,
    projectId: z.string().trim().min(1).max(128),
    mode: CreativePlanModeSchema,
    selectedFormatId: z.string().trim().min(1).max(64),
    selectedDirectionId: SafeIdSchema.nullable(),
    assetIds: z.array(z.string().trim().min(1).max(128)).min(1).max(100),
    customInstructions: z.string().max(4000),
    planTitle: SafeTextSchema(160),
    creativeConcept: SafeTextSchema(600),
    intendedAudience: SafeTextSchema(200),
    emotionalTone: SafeTextSchema(120),
    openingHook: SafeTextSchema(300),
    pacingStrategy: SafeTextSchema(400),
    audioStrategy: AudioStrategySchema,
    rationale: SafeTextSchema(600),
    confidence: z.number().min(0).max(1),
    estimatedOutputDurationUs: z.number().int().positive(),
    shotSelections: z.array(CreativeShotSelectionSchema).min(1).max(80),
    textSuggestions: z.array(CreativeTextSuggestionSchema).max(30),
    unsupportedCapabilityWarnings: z.array(z.string().max(400)).max(40),
    warnings: z.array(z.string().max(400)).max(50),
    provider: AiProviderIdSchema,
    model: z.string().trim().min(1).max(256),
    fallbackUsed: z.boolean(),
    fallbackFrom: AiProviderIdSchema.nullable(),
    fallbackReason: z.string().nullable(),
    projectFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    assetFingerprints: z.record(z.string().min(1), z.string().regex(/^[a-f0-9]{64}$/)),
    generatedAt: z.string().datetime()
  })
  .strict()
export type CreativeEditPlan = z.infer<typeof CreativeEditPlanSchema>

export const CreativeEditPlanListEntrySchema = z
  .object({
    plan: CreativeEditPlanSchema,
    stale: z.boolean(),
    staleReason: z.string().nullable()
  })
  .strict()
export type CreativeEditPlanListEntry = z.infer<typeof CreativeEditPlanListEntrySchema>

export const AI_CREATIVE_DIRECTIONS_JSON_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: ['directions', 'warnings'],
  properties: {
    directions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'directionId',
          'formatId',
          'title',
          'concept',
          'intendedAudience',
          'emotionalTone',
          'openingHook',
          'pacingStrategy',
          'audioStrategy',
          'typographyPlan',
          'rationale',
          'evidenceAssetIds',
          'estimatedDurationUs',
          'confidence'
        ],
        properties: {
          directionId: { type: 'string' },
          formatId: { type: 'string' },
          title: { type: 'string' },
          concept: { type: 'string' },
          intendedAudience: { type: 'string' },
          emotionalTone: { type: 'string' },
          openingHook: { type: 'string' },
          pacingStrategy: { type: 'string' },
          audioStrategy: { type: 'string', enum: ['music_first', 'speech_first', 'ambient'] },
          typographyPlan: { type: ['string', 'null'] },
          rationale: { type: 'string' },
          evidenceAssetIds: { type: 'array', items: { type: 'string' } },
          estimatedDurationUs: { type: 'integer' },
          confidence: { type: 'number' }
        }
      }
    },
    warnings: { type: 'array', items: { type: 'string' } }
  }
}

export const AI_CREATIVE_PLAN_JSON_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'selectedFormatId',
    'planTitle',
    'creativeConcept',
    'intendedAudience',
    'emotionalTone',
    'openingHook',
    'pacingStrategy',
    'audioStrategy',
    'rationale',
    'confidence',
    'shotSelections',
    'textSuggestions',
    'requestedUnsupportedCapabilities',
    'warnings'
  ],
  properties: {
    selectedFormatId: { type: 'string' },
    planTitle: { type: 'string' },
    creativeConcept: { type: 'string' },
    intendedAudience: { type: 'string' },
    emotionalTone: { type: 'string' },
    openingHook: { type: 'string' },
    pacingStrategy: { type: 'string' },
    audioStrategy: { type: 'string', enum: ['music_first', 'speech_first', 'ambient'] },
    rationale: { type: 'string' },
    confidence: { type: 'number' },
    shotSelections: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'shotId',
          'assetId',
          'sceneId',
          'sourceStartUs',
          'sourceEndUs',
          'role',
          'playbackRate',
          'rationale',
          'evidenceRefs',
          'recommendedEffects',
          'requestedCapabilities',
          'confidence'
        ],
        properties: {
          shotId: { type: 'string' },
          assetId: { type: 'string' },
          sceneId: { type: ['string', 'null'] },
          sourceStartUs: { type: 'integer' },
          sourceEndUs: { type: 'integer' },
          role: { type: 'string', enum: [...CANONICAL_STORY_ROLES] },
          playbackRate: { type: 'number' },
          rationale: { type: 'string' },
          evidenceRefs: { type: 'array', items: { type: 'string' } },
          recommendedEffects: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['toolId', 'params', 'rationale'],
              properties: {
                toolId: { type: 'string' },
                params: {
                  type: 'object',
                  additionalProperties: { type: 'number' }
                },
                rationale: { type: 'string' }
              }
            }
          },
          requestedCapabilities: { type: 'array', items: { type: 'string' } },
          confidence: { type: 'number' }
        }
      }
    },
    textSuggestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['textId', 'startUs', 'endUs', 'kind', 'text', 'rationale'],
        properties: {
          textId: { type: 'string' },
          startUs: { type: 'integer' },
          endUs: { type: 'integer' },
          kind: { type: 'string', enum: [...TEXT_SUGGESTION_KINDS] },
          text: { type: 'string' },
          rationale: { type: 'string' }
        }
      }
    },
    requestedUnsupportedCapabilities: { type: 'array', items: { type: 'string' } },
    warnings: { type: 'array', items: { type: 'string' } }
  }
}

export interface CreativeValidationResult {
  valid: boolean
  errors: string[]
  unsupportedCapabilityWarnings: string[]
  warnings: string[]
}

const KNOWN_UNSUPPORTED_CAPABILITY_KEYWORDS: readonly { keyword: RegExp; message: string }[] = [
  { keyword: /\b(whip|glitch|morph|spin|zoom.?blur|3d.?transition|luma.?wipe)/i, message: 'Stylized transitions (e.g., whip, glitch, morph, luma wipe) are not yet implemented in the export engine.' },
  { keyword: /\b(mask|rotoscop|chroma.?key|green.?screen|blend.?mode|track.?matte)/i, message: 'Masking, rotoscoping, and chroma-key compositing are not yet implemented.' },
  { keyword: /\b(face.?track|face.?detect|object.?track|smart.?reframe|auto.?reframe|subject.?track)/i, message: 'Automated face/object tracking for dynamic reframing is not yet implemented.' },
  { keyword: /\b(music.?gen|voice.?clon|ai.?voice|sound.?gen|sfx.?gen|stem.?separat)/i, message: 'Generative music, voice cloning, and stem separation are not yet implemented.' }
]

const IMPLEMENTED_CAPABILITY_ALIASES = new Set<string>([
  'audio.gain',
  'audio.fade',
  'color.basic',
  'color.grade',
  'transform.opacity',
  'transform.crop_fit',
  'transition.fade',
  'speed.ramp',
  'text.overlay',
  'crop',
  'fit',
  'fill',
  'crossfade',
  'fade_to_black',
  'dip_to_black',
  'text',
  'caption',
  'quote',
  'subtitle',
  'loudnorm'
])

export function classifyRequestedCapability(raw: string): {
  status: 'implemented' | 'unsupported' | 'unknown'
  warning: string | null
} {
  const normalized = raw.trim().toLowerCase()
  if (getEditingToolDescriptor(raw.trim()) || IMPLEMENTED_CAPABILITY_ALIASES.has(normalized)) {
    return { status: 'implemented', warning: null }
  }
  for (const kw of KNOWN_UNSUPPORTED_CAPABILITY_KEYWORDS) {
    if (kw.keyword.test(raw)) {
      return { status: 'unsupported', warning: kw.message }
    }
  }
  return {
    status: 'unknown',
    warning: `Requested capability "${raw}" is not recognized as an implemented editing tool.`
  }
}

/**
 * Pure domain validator for Creative Direction proposals (Stage 1).
 * Ensures proposals are grounded in actual project assets, valid formats, and genuinely distinct.
 * Prevents fitness format contradictions when VLM explicitly detects non-gym footage.
 */
export function validateCreativeDirections(
  output: AiCreativeDirectionsOutput,
  context: {
    understanding: ProjectFootageUnderstanding
    formatRegistry?: ContentFormatRegistry
  }
): CreativeValidationResult {
  const registry = context.formatRegistry ?? DEFAULT_CONTENT_FORMAT_REGISTRY
  const errors: string[] = []
  const warnings: string[] = [...output.warnings]
  const validAssetIds = new Set(
    context.understanding.assets.filter((a) => a.sourceAvailable).map((a) => a.assetId)
  )

  const seenIds = new Set<string>()
  const seenSignatures = new Set<string>()
  for (const dir of output.directions) {
    if (seenIds.has(dir.directionId)) {
      errors.push(`Duplicate directionId "${dir.directionId}".`)
    }
    seenIds.add(dir.directionId)

    const format = registry.get(dir.formatId)
    if (!format) {
      errors.push(`Direction "${dir.directionId}" references unknown formatId "${dir.formatId}".`)
    } else if (
      context.understanding.gymContentDetected === false &&
      format.category === 'fitness'
    ) {
      errors.push(
        `Direction "${dir.directionId}" uses fitness format "${dir.formatId}", which contradicts footage understanding (gymContentDetected: false). Use "custom" or a registered non-fitness format.`
      )
    }

    for (const assetId of dir.evidenceAssetIds) {
      if (!validAssetIds.has(assetId)) {
        errors.push(`Direction "${dir.directionId}" references missing/unavailable assetId "${assetId}".`)
      }
    }

    const sig = `${dir.formatId}|${dir.title.toLowerCase()}|${dir.openingHook.toLowerCase()}`
    if (seenSignatures.has(sig)) {
      errors.push(`Direction "${dir.directionId}" duplicates another proposal's format, title, and hook.`)
    }
    seenSignatures.add(sig)
  }

  // Ensure every pair of directions differs in at least 2 meaningful creative dimensions
  // (not merely cosmetic title changes).
  for (let i = 0; i < output.directions.length; i += 1) {
    for (let j = i + 1; j < output.directions.length; j += 1) {
      const a = output.directions[i]!
      const b = output.directions[j]!
      // Require genuine STRUCTURAL diversity (format, audio strategy, or asset selection) —
      // rewording prose fields alone (hook/pacing/tone) must NOT pass as distinct directions.
      let structuralDiffs = 0
      if (a.formatId !== b.formatId) structuralDiffs += 1
      if (a.audioStrategy !== b.audioStrategy) structuralDiffs += 1
      const aAssets = [...new Set(a.evidenceAssetIds)].sort().join(',')
      const bAssets = [...new Set(b.evidenceAssetIds)].sort().join(',')
      if (aAssets !== bAssets) structuralDiffs += 1
      if (structuralDiffs === 0) {
        errors.push(
          `Directions "${a.directionId}" and "${b.directionId}" are structurally identical (same formatId, audioStrategy, and evidenceAssetIds); rewording prose alone is not distinct.`
        )
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    unsupportedCapabilityWarnings: [],
    warnings
  }
}

/**
 * Pure domain validator for Creative Edit Execution Plans (Auto or Creative Stage 2).
 * Rejects unknown assets/scenes, out-of-range timestamps, unregistered tool IDs, and invalid tool parameters.
 * Emits explicit warnings for any requested unsupported capabilities (never pretends they execute).
 */
export function validateCreativeEditPlanSemantics(
  output: AiCreativePlanOutput,
  context: {
    project: Pick<Project, 'assets'>
    understanding: ProjectFootageUnderstanding
    formatRegistry?: ContentFormatRegistry
    activityCurvesByAssetId?: Readonly<Record<string, VisualActivityCurve | null | undefined>>
    silenceIntervalsByAssetId?: Readonly<Record<string, readonly SilenceInterval[] | undefined>>
  }
): CreativeValidationResult {
  const registry = context.formatRegistry ?? DEFAULT_CONTENT_FORMAT_REGISTRY
  const errors: string[] = []
  const warnings: string[] = [...output.warnings]
  const unsupportedSet = new Set<string>()

  const selectedFormat = registry.get(output.selectedFormatId)
  if (!selectedFormat) {
    errors.push(`Unknown selectedFormatId "${output.selectedFormatId}".`)
  } else if (
    context.understanding.gymContentDetected === false &&
    selectedFormat.category === 'fitness'
  ) {
    errors.push(
      `Selected fitness format "${output.selectedFormatId}" contradicts footage understanding (gymContentDetected: false). Use "custom" or a registered non-fitness format.`
    )
  }

  const assetMap = new Map(context.project.assets.map((a) => [a.id, a]))
  const understandingByAsset = new Map(context.understanding.assets.map((a) => [a.assetId, a]))
  const seenShotIds = new Set<string>()

  for (const shot of output.shotSelections) {
    if (seenShotIds.has(shot.shotId)) {
      errors.push(`Duplicate shotId "${shot.shotId}".`)
      continue
    }
    seenShotIds.add(shot.shotId)

    const projectAsset = assetMap.get(shot.assetId)
    const assetUnd = understandingByAsset.get(shot.assetId)
    if (!projectAsset || !assetUnd || !assetUnd.sourceAvailable) {
      errors.push(`Shot "${shot.shotId}" references unknown or unavailable assetId "${shot.assetId}".`)
    } else {
      const authDurationUs = Math.max(projectAsset.durationUs, assetUnd.sourceDurationUs)
      if (authDurationUs > 0 && shot.sourceEndUs > authDurationUs) {
        errors.push(
          `Shot "${shot.shotId}" sourceEndUs (${shot.sourceEndUs}) exceeds asset "${shot.assetId}" duration (${authDurationUs}).`
        )
      }

      if (shot.sceneId !== null) {
        const sceneBoundary = assetUnd.sceneBoundaries.find((s) => s.sceneId === shot.sceneId) ?? null
        const boundaryCheck = validateSceneBoundaryIntegrity({
          shotId: shot.shotId,
          assetId: shot.assetId,
          sceneId: shot.sceneId,
          sourceStartUs: shot.sourceStartUs,
          sourceEndUs: shot.sourceEndUs,
          sceneBoundary,
          assetDurationUs: authDurationUs
        })
        errors.push(...boundaryCheck.errors)

        const provCheck = validateMomentProvenance({
          shotId: shot.shotId,
          assetId: shot.assetId,
          sceneId: shot.sceneId,
          sourceStartUs: shot.sourceStartUs,
          sourceEndUs: shot.sourceEndUs,
          momentId: shot.momentId,
          originalSceneStartUs: shot.originalSceneStartUs,
          originalSceneEndUs: shot.originalSceneEndUs,
          sceneBoundary
        })
        errors.push(...provCheck.errors)
      }
    }

    // Validate every recommended effect strictly against M18 EDITING_TOOL_REGISTRY
    for (const fx of shot.recommendedEffects) {
      const descriptor = getEditingToolDescriptor(fx.toolId)
      if (!descriptor) {
        errors.push(`Shot "${shot.shotId}" recommends unregistered or unimplemented tool "${fx.toolId}".`)
        continue
      }
      if (projectAsset && !descriptor.supportedMediaTypes.includes(projectAsset.mediaType)) {
        errors.push(
          `Shot "${shot.shotId}" recommends tool "${fx.toolId}", incompatible with "${projectAsset.mediaType}" media.`
        )
        continue
      }
      const parsedParams = descriptor.paramsSchema.safeParse(fx.params)
      if (!parsedParams.success) {
        const firstIssue = parsedParams.error.issues[0]
        const fieldPath = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : ''
        errors.push(
          `Shot "${shot.shotId}" tool "${fx.toolId}" has invalid params (${fieldPath}${firstIssue?.message ?? 'schema mismatch'}). Required keys: ${descriptor.paramSpecs.map((p) => p.key).join(', ')}.`
        )
      }
    }

    for (const cap of shot.requestedCapabilities) {
      const check = classifyRequestedCapability(cap)
      if (check.status === 'implemented') continue
      if (check.warning) unsupportedSet.add(check.warning)
      else unsupportedSet.add(`Requested capability on shot "${shot.shotId}": ${cap}`)
    }
  }

  for (const cap of output.requestedUnsupportedCapabilities) {
    const check = classifyRequestedCapability(cap)
    if (check.status === 'implemented') continue
    if (check.warning) unsupportedSet.add(check.warning)
    else unsupportedSet.add(cap)
  }

  // Informative (non-blocking) multi-asset coverage note — never forces an asset into an edit.
  const availableAssets = context.understanding.assets.filter((a) => a.sourceAvailable)
  const assetCoverage = computeAssetCoverageReport(availableAssets, output.shotSelections, output.warnings)
  const includedAssetIds = new Set(assetCoverage.filter((e) => e.included).map((e) => e.assetId))

  // Strictly reject whole-asset exclusion warnings that contradict included assets.
  for (const w of output.warnings) {
    const contradiction = detectIncludedAssetExclusionContradiction(w, includedAssetIds)
    if (contradiction) {
      errors.push(contradiction)
    }
  }

  if (availableAssets.length > 1) {
    for (const entry of assetCoverage) {
      if (entry.included) continue
      const explained =
        output.rationale.includes(entry.assetId) ||
        output.warnings.some(
          (w) =>
            w.includes(entry.assetId) ||
            (typeof entry.fileName === 'string' && entry.fileName.length > 0 && w.includes(entry.fileName))
        )
      if (!explained) {
        warnings.push(
          `Asset "${entry.assetId}" (${entry.fileName ?? entry.assetId}) was excluded from this edit; review if it should be included as an opener or B-roll.`
        )
      }
    }
  }

  // Deterministic transition adjacency validation
  const transitionCheck = validateTransitionAdjacency(output.shotSelections)
  errors.push(...transitionCheck.errors)
  warnings.push(...transitionCheck.warnings)

  // Deterministic story-role progression validation
  const roleCheck = validateStoryRoleOrdering(output.shotSelections, output.selectedFormatId)
  errors.push(...roleCheck.errors)
  warnings.push(...roleCheck.warnings)

  // Deterministic duration vs. prose consistency validation
  const durationCheck = validatePacingDurationConsistency(output)
  errors.push(...durationCheck.errors)
  warnings.push(...durationCheck.warnings)

  // Deterministic moment-level editorial trim & provenance validation (M19.9 / M19.10)
  if (selectedFormat) {
    const allKnownMoments: EditorialMomentCandidate[] = []
    const momentsByAsset = new Map<string, EditorialMomentCandidate[]>()
    for (const a of context.understanding.assets) {
      if (!a.sourceAvailable) continue
      const built = buildEditorialMomentsForAsset({
        understanding: a,
        activityCurve: context.activityCurvesByAssetId?.[a.assetId] ?? null,
        silenceIntervals: context.silenceIntervalsByAssetId?.[a.assetId],
        formatProfile: selectedFormat,
        maxMomentsPerScene: MAX_EDITORIAL_MOMENTS_PER_SCENE
      })
      momentsByAsset.set(a.assetId, built)
      allKnownMoments.push(...built)
    }

    for (const shot of output.shotSelections) {
      const assetUnd = understandingByAsset.get(shot.assetId)
      if (!assetUnd || !assetUnd.sourceAvailable) continue
      const projectAsset = assetMap.get(shot.assetId)
      const authDurationUs = Math.max(projectAsset?.durationUs ?? 0, assetUnd.sourceDurationUs)
      const sceneBoundary = shot.sceneId !== null
        ? (assetUnd.sceneBoundaries.find((s) => s.sceneId === shot.sceneId) ?? null)
        : null

      // Strict moment provenance check across ALL project moments (blocks cross-scene/cross-asset momentId reuse).
      if (shot.momentId) {
        const provOnly = validateMomentProvenance({
          shotId: shot.shotId,
          assetId: shot.assetId,
          sceneId: shot.sceneId,
          sourceStartUs: shot.sourceStartUs,
          sourceEndUs: shot.sourceEndUs,
          momentId: shot.momentId,
          originalSceneStartUs: shot.originalSceneStartUs,
          originalSceneEndUs: shot.originalSceneEndUs,
          sceneBoundary,
          knownMoments: allKnownMoments
        })
        errors.push(...provOnly.errors)
        warnings.push(...provOnly.warnings)
      }

      const curve = context.activityCurvesByAssetId?.[shot.assetId]
      const silences = context.silenceIntervalsByAssetId?.[shot.assetId]
      const hasLongScene = assetUnd.segments.some(
        (s) => s.durationUs > Math.round(selectedFormat.preferredPacing.maxShotUs * 1.35)
      )
      if (!curve && !silences && !hasLongScene) continue

      const assetMoments = momentsByAsset.get(shot.assetId) ?? []
      // Strict sceneId match when sceneId is present — NEVER fall back to overlapping adjacent scene.
      const matchedSeg =
        shot.sceneId !== null
          ? (assetUnd.segments.find((s) => s.sceneId === shot.sceneId) ?? null)
          : (assetUnd.segments.find(
              (s) => s.endUs > shot.sourceStartUs && s.startUs < shot.sourceEndUs
            ) ?? null)
      const sceneMoments = matchedSeg
        ? assetMoments.filter((m) => m.assetId === shot.assetId && m.sceneId === matchedSeg.sceneId)
        : []
      const excludedRegions = sceneMoments.flatMap((m) => m.excludedRegions)
      const hasTrimmedAlternative = sceneMoments.some(
        (m) => m.durationUs < (matchedSeg?.durationUs ?? m.durationUs) - 500_000 &&
          m.durationUs <= Math.round(selectedFormat.preferredPacing.maxShotUs * 1.25)
      )

      const mCheck = validateShotMomentSelection({
        shotId: shot.shotId,
        assetId: shot.assetId,
        sceneId: shot.sceneId,
        startUs: shot.sourceStartUs,
        endUs: shot.sourceEndUs,
        segment: matchedSeg,
        sceneBoundary,
        assetDurationUs: authDurationUs,
        excludedRegions,
        formatProfile: selectedFormat,
        hasTrimmedAlternative
      })
      errors.push(...mCheck.errors)
      warnings.push(...mCheck.warnings)
    }
  }

  return {
    valid: errors.length === 0,
    errors: Array.from(new Set(errors)),
    unsupportedCapabilityWarnings: Array.from(unsupportedSet),
    warnings: Array.from(new Set(warnings))
  }
}

export interface ComputedShotTiming {
  index: number
  shotId: string
  assetId: string
  role: ShotRole
  conceptualRole: CanonicalStoryRole
  rawDurationUs: number
  overlapInUs: number
}

export interface TransitionAdjacencyEntry {
  shotIndex: number
  shotId: string
  assetId: string
  kind: 0 | 1 | 2
  kindLabel: 'crossfade' | 'fade_to_black' | 'dip_to_black'
  fromShotIndex: number | null
  fromShotId: string | null
  fromAssetId: string | null
  requestedDurationUs: number
  effectiveDurationUs: number
  clamped: boolean
  explanation: string
}

export interface AssetCoverageEntry {
  assetId: string
  fileName: string | null
  included: boolean
  clipCount: number
  totalDurationUs: number
  usageKind: 'single_opening_shot' | 'single_shot' | 'multi_shot' | 'excluded'
  reason: string
}

function formatSec(us: number): string {
  return `${(Math.max(0, us) / 1_000_000).toFixed(2)}s`
}

export function getShotEffectiveDurationUs(shot: Pick<CreativeShotSelection, 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>): number {
  const raw = Math.max(0, shot.sourceEndUs - shot.sourceStartUs)
  const rate = shot.playbackRate > 0 ? shot.playbackRate : 1
  return Math.max(1, Math.round(raw / rate))
}

export function computeShotTimings(
  shotSelections: readonly CreativeShotSelection[]
): { shots: ComputedShotTiming[]; rawTotalUs: number; totalOverlapUs: number; effectiveTotalUs: number } {
  const shots: ComputedShotTiming[] = []
  let rawTotalUs = 0
  let totalOverlapUs = 0
  let prevDurUs = 0

  for (let i = 0; i < shotSelections.length; i += 1) {
    const s = shotSelections[i]!
    const rawDurationUs = getShotEffectiveDurationUs(s)
    let overlapInUs = 0
    if (i > 0) {
      const xf = s.recommendedEffects.find(
        (fx) => fx.toolId === 'transition.fade' && Math.round(fx.params['kind'] ?? 0) === 0
      )
      if (xf) {
        const reqUs = Math.max(0, Math.round(xf.params['durationUs'] ?? 0))
        const clamped = Math.min(reqUs, Math.floor(prevDurUs / 2), Math.floor(rawDurationUs / 2))
        overlapInUs = clamped >= MIN_EFFECTIVE_CROSSFADE_US ? clamped : 0
      }
    }
    rawTotalUs += rawDurationUs
    totalOverlapUs += overlapInUs
    shots.push({
      index: i,
      shotId: s.shotId,
      assetId: s.assetId,
      role: s.role,
      conceptualRole: toConceptualStoryRole(s.role),
      rawDurationUs,
      overlapInUs
    })
    prevDurUs = rawDurationUs
  }

  return {
    shots,
    rawTotalUs,
    totalOverlapUs,
    effectiveTotalUs: Math.max(1, rawTotalUs - totalOverlapUs)
  }
}

export function estimateCreativePlanDurationUs(
  shotSelections: readonly CreativeShotSelection[]
): number {
  return computeShotTimings(shotSelections).effectiveTotalUs
}

export function buildDeterministicPacingSummary(
  shotSelections: readonly Pick<CreativeShotSelection, 'shotId' | 'role' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate' | 'recommendedEffects'>[],
  explicitOverlapTotalUs?: number
): string {
  if (shotSelections.length === 0) return 'No clips in sequence.'
  const durations = shotSelections.map((s) => getShotEffectiveDurationUs(s))
  const rawTotalUs = durations.reduce((acc, d) => acc + d, 0)
  let totalOverlapUs = explicitOverlapTotalUs
  if (totalOverlapUs === undefined) {
    totalOverlapUs = 0
    for (let i = 1; i < shotSelections.length; i += 1) {
      const xf = shotSelections[i]!.recommendedEffects.find(
        (fx) => fx.toolId === 'transition.fade' && Math.round(fx.params['kind'] ?? 0) === 0
      )
      if (xf) {
        const reqUs = Math.max(0, Math.round(xf.params['durationUs'] ?? 0))
        const clamped = Math.min(reqUs, Math.floor(durations[i - 1]! / 2), Math.floor(durations[i]! / 2))
        totalOverlapUs += clamped >= MIN_EFFECTIVE_CROSSFADE_US ? clamped : 0
      }
    }
  }
  const effectiveTotalUs = Math.max(1, rawTotalUs - Math.max(0, totalOverlapUs))
  const avgUs = Math.round(rawTotalUs / shotSelections.length)
  const overlapNote = totalOverlapUs > 0 ? `, ${formatSec(totalOverlapUs)} crossfade overlap` : ''
  const seq = shotSelections
    .map((s, i) => `#${i + 1} ${toConceptualStoryRole(s.role)} ${formatSec(durations[i]!)}`)
    .join(' → ')
  return `${shotSelections.length} shot${shotSelections.length === 1 ? '' : 's'} over ${formatSec(effectiveTotalUs)} (avg ${formatSec(avgUs)}/shot${overlapNote}): ${seq}`
}

export function buildDeterministicRoleSummary(
  shots: readonly { shotId: string; role: ShotRole }[]
): string {
  if (shots.length === 0) return 'No story roles assigned.'
  return shots
    .map((s, i) => `#${i + 1} ${toConceptualStoryRole(s.role)} (${s.shotId})`)
    .join(' → ')
}

export function describeTransitionAdjacency(
  shots: readonly CreativeShotSelection[]
): TransitionAdjacencyEntry[] {
  const entries: TransitionAdjacencyEntry[] = []
  const durations = shots.map((s) => getShotEffectiveDurationUs(s))

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i]!
    const xf = shot.recommendedEffects.find((fx) => fx.toolId === 'transition.fade')
    if (!xf) continue
    const rawKind = Math.round(xf.params['kind'] ?? 0)
    const kind: 0 | 1 | 2 = rawKind === 1 ? 1 : rawKind === 2 ? 2 : 0
    const kindLabel = kind === 1 ? 'fade_to_black' : kind === 2 ? 'dip_to_black' : 'crossfade'
    const requestedDurationUs = Math.max(0, Math.round(xf.params['durationUs'] ?? 0))

    if (kind === 0) {
      if (i === 0) {
        entries.push({
          shotIndex: i,
          shotId: shot.shotId,
          assetId: shot.assetId,
          kind,
          kindLabel,
          fromShotIndex: null,
          fromShotId: null,
          fromAssetId: null,
          requestedDurationUs,
          effectiveDurationUs: 0,
          clamped: true,
          explanation: `Crossfade on opening shot #1 ${shot.shotId} (${shot.assetId}) has no preceding clip to blend from.`
        })
      } else {
        const prev = shots[i - 1]!
        const maxAllowed = Math.min(Math.floor(durations[i - 1]! / 2), Math.floor(durations[i]! / 2))
        const clampedVal = Math.min(requestedDurationUs, maxAllowed)
        const effectiveDurationUs = clampedVal >= MIN_EFFECTIVE_CROSSFADE_US ? clampedVal : 0
        entries.push({
          shotIndex: i,
          shotId: shot.shotId,
          assetId: shot.assetId,
          kind,
          kindLabel,
          fromShotIndex: i - 1,
          fromShotId: prev.shotId,
          fromAssetId: prev.assetId,
          requestedDurationUs,
          effectiveDurationUs,
          clamped: effectiveDurationUs !== requestedDurationUs,
          explanation: `Crossfade (${formatSec(effectiveDurationUs)}) connecting #${i} ${prev.shotId} (${prev.assetId}) → #${i + 1} ${shot.shotId} (${shot.assetId}).`
        })
      }
    } else {
      const label = kind === 1 ? 'Fade to black' : 'Dip to black'
      entries.push({
        shotIndex: i,
        shotId: shot.shotId,
        assetId: shot.assetId,
        kind,
        kindLabel,
        fromShotIndex: null,
        fromShotId: null,
        fromAssetId: null,
        requestedDurationUs,
        effectiveDurationUs: requestedDurationUs,
        clamped: false,
        explanation: `${label} (${formatSec(requestedDurationUs)}) on #${i + 1} ${shot.shotId} (${shot.assetId}).`
      })
    }
  }

  return entries
}

export function validateTransitionAdjacency(
  shots: readonly CreativeShotSelection[]
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const adjacency = describeTransitionAdjacency(shots)
  const allShotIds = new Set(shots.map((s) => s.shotId))
  const allAssetIds = new Set(shots.map((s) => s.assetId))

  for (const entry of adjacency) {
    const shot = shots[entry.shotIndex]!
    const fx = shot.recommendedEffects.find((f) => f.toolId === 'transition.fade')
    if (entry.kind === 0 && entry.fromShotIndex === null) {
      errors.push(
        `Shot "${entry.shotId}" at position #1 cannot use a crossfade (transition.fade kind:0) because there is no preceding clip.`
      )
      continue
    }
    if (entry.kind === 0) {
      if (entry.requestedDurationUs < MIN_EFFECTIVE_CROSSFADE_US) {
        warnings.push(
          `Crossfade on "${entry.shotId}" (${formatSec(entry.requestedDurationUs)}) is below the minimum ${formatSec(MIN_EFFECTIVE_CROSSFADE_US)} threshold and will export as a hard cut.`
        )
      } else if (entry.clamped) {
        warnings.push(
          `Crossfade connecting #${entry.fromShotIndex! + 1} "${entry.fromShotId}" → #${entry.shotIndex + 1} "${entry.shotId}" was clamped from ${formatSec(entry.requestedDurationUs)} to ${formatSec(entry.effectiveDurationUs)} to fit half of the shorter clip.`
        )
      }

      // Check whether the LLM rationale contradicts actual adjacency by naming a non-adjacent assetId or shotId.
      const rationale = fx?.rationale ?? ''
      const expectedAssets = new Set<string>([entry.assetId, ...(entry.fromAssetId ? [entry.fromAssetId] : [])])
      const expectedShots = new Set<string>([entry.shotId, ...(entry.fromShotId ? [entry.fromShotId] : [])])
      for (const otherAsset of allAssetIds) {
        if (!expectedAssets.has(otherAsset) && rationale.includes(otherAsset)) {
          errors.push(
            `Crossfade rationale on "${entry.shotId}" references asset "${otherAsset}", which is not adjacent to #${entry.fromShotIndex! + 1} "${entry.fromShotId}" → #${entry.shotIndex + 1} "${entry.shotId}".`
          )
        }
      }
      for (const otherShot of allShotIds) {
        if (!expectedShots.has(otherShot) && rationale.includes(otherShot)) {
          errors.push(
            `Crossfade rationale on "${entry.shotId}" references shot "${otherShot}", which is not adjacent to #${entry.fromShotIndex! + 1} "${entry.fromShotId}" → #${entry.shotIndex + 1} "${entry.shotId}".`
          )
        }
      }
      // Catch classic "logo reveal" prose when neither adjacent clip is a logo/short opener and shotIndex > 1
      if (
        entry.fromShotIndex !== null &&
        entry.fromShotIndex > 0 &&
        /\blogo\b/i.test(rationale) &&
        !/\blogo\b/i.test(shots[entry.fromShotIndex]!.rationale) &&
        !/\blogo\b/i.test(shot.rationale)
      ) {
        errors.push(
          `Crossfade rationale on "${entry.shotId}" claims to connect a logo shot, but it actually connects #${entry.fromShotIndex + 1} "${entry.fromShotId}" → #${entry.shotIndex + 1} "${entry.shotId}".`
        )
      }
    }
  }

  return { errors, warnings }
}

export function validateStoryRoleOrdering(
  shots: readonly { shotId: string; role: ShotRole }[],
  formatId?: string
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (shots.length === 0) return { errors, warnings }

  const allowRepeatedPeak = Boolean(formatId && REPEATED_PEAK_ALLOWED_FORMATS.has(formatId))
  const seenHooks: number[] = []
  const seenEndings: number[] = []
  let maxOrderSoFar = -1
  let peakCount = 0

  for (let i = 0; i < shots.length; i += 1) {
    const s = shots[i]!
    const role = toConceptualStoryRole(s.role)
    const ord = STORY_ROLE_ORDER[role]

    if (role === 'hook') seenHooks.push(i)
    if (role === 'ending') seenEndings.push(i)
    if (role === 'peak') peakCount += 1

    if (i > 0 && role === 'hook') {
      errors.push(
        `Shot #${i + 1} "${s.shotId}" repeats role "hook" after the opening shot. Use "setup", "context", or "main" for subsequent shots.`
      )
    } else if (ord < maxOrderSoFar) {
      errors.push(
        `Story role ordering moves backwards at shot #${i + 1} "${s.shotId}" ("${role}" after a later story stage).`
      )
    }

    if (role === 'ending' && i < shots.length - 1) {
      errors.push(
        `Shot #${i + 1} "${s.shotId}" is assigned role "ending" before the final shot (#${shots.length}).`
      )
    }

    if (ord > maxOrderSoFar) maxOrderSoFar = ord
  }

  if (seenHooks.length > 1) {
    errors.push(`Multiple shots (${seenHooks.map((i) => `#${i + 1}`).join(', ')}) are assigned role "hook". Only the opening shot should be "hook".`)
  }
  if (seenEndings.length > 1) {
    errors.push(`Multiple shots (${seenEndings.map((i) => `#${i + 1}`).join(', ')}) are assigned role "ending". Only the final payoff shot should be "ending".`)
  }
  if (shots.length >= 3 && peakCount > 1 && !allowRepeatedPeak) {
    const lastRole = toConceptualStoryRole(shots[shots.length - 1]!.role)
    if (lastRole === 'peak') {
      errors.push(
        `Duplicate "peak" role on the final shot (#${shots.length}) for format "${formatId ?? 'custom'}". Assign the final payoff shot role "ending".`
      )
    } else {
      warnings.push(
        `Multiple "peak" shots (${peakCount}) appear in format "${formatId ?? 'custom'}". Verify repeated peaks are intentional.`
      )
    }
  }

  return { errors, warnings }
}

const EXCLUSION_VERB_RE = /\b(exclud\w*|omitt?\w*|dropped|unused|skipped|not\s+used|left\s+out)\b/i
const SCENE_QUALIFIER_RE = /\bsc_\d+(?:\s*[-–]\s*(?:sc_)?\d+)?\b/i

export function detectIncludedAssetExclusionContradiction(
  warningText: string,
  includedAssetIds: ReadonlySet<string>
): string | null {
  if (!EXCLUSION_VERB_RE.test(warningText)) return null
  // Scene-level exclusions like "Excluded asset_gta_vert sc_0002-0005: lower score" are legitimate
  // even when other scenes from that asset ARE included.
  if (SCENE_QUALIFIER_RE.test(warningText)) return null

  for (const assetId of includedAssetIds) {
    if (warningText.includes(assetId)) {
      return `Warning contradicts selection: asset "${assetId}" IS included in this edit and must not be reported as excluded ("${warningText}").`
    }
  }
  return null
}

export function computeAssetCoverageReport(
  availableAssets: readonly { assetId: string; assetFileName?: string | null }[],
  shots: readonly { assetId: string; sourceStartUs?: number; sourceEndUs?: number; durationUs?: number; playbackRate?: number }[],
  rawWarnings: readonly string[] = []
): AssetCoverageEntry[] {
  const counts = new Map<string, number>()
  const durations = new Map<string, number>()
  const firstIndex = new Map<string, number>()

  for (let i = 0; i < shots.length; i += 1) {
    const s = shots[i]!
    counts.set(s.assetId, (counts.get(s.assetId) ?? 0) + 1)
    const dur =
      s.durationUs !== undefined
        ? s.durationUs
        : s.sourceStartUs !== undefined && s.sourceEndUs !== undefined
          ? getShotEffectiveDurationUs({
              sourceStartUs: s.sourceStartUs,
              sourceEndUs: s.sourceEndUs,
              playbackRate: s.playbackRate ?? 1
            })
          : 0
    durations.set(s.assetId, (durations.get(s.assetId) ?? 0) + dur)
    if (!firstIndex.has(s.assetId)) firstIndex.set(s.assetId, i)
  }

  return availableAssets.map((asset) => {
    const clipCount = counts.get(asset.assetId) ?? 0
    const totalDurationUs = durations.get(asset.assetId) ?? 0
    const fileName = asset.assetFileName ?? null

    if (clipCount > 0) {
      const usageKind: AssetCoverageEntry['usageKind'] =
        clipCount === 1
          ? firstIndex.get(asset.assetId) === 0
            ? 'single_opening_shot'
            : 'single_shot'
          : 'multi_shot'
      const reason =
        usageKind === 'single_opening_shot'
          ? `Included for 1 opening shot (${formatSec(totalDurationUs)}).`
          : usageKind === 'single_shot'
            ? `Included for 1 shot (${formatSec(totalDurationUs)}).`
            : `Included across ${clipCount} shots (${formatSec(totalDurationUs)} total).`
      return {
        assetId: asset.assetId,
        fileName,
        included: true,
        clipCount,
        totalDurationUs,
        usageKind,
        reason
      }
    }

    const matchingNote = rawWarnings.find(
      (w) => w.includes(asset.assetId) && !SCENE_QUALIFIER_RE.test(w)
    )
    return {
      assetId: asset.assetId,
      fileName,
      included: false,
      clipCount: 0,
      totalDurationUs: 0,
      usageKind: 'excluded',
      reason: matchingNote ?? `Excluded from the final compiled timeline (0 clips selected).`
    }
  })
}

const SHOT_DURATION_CLAIM_RE = /\b(?:fits?|use[sd]?|for\s+a?|about|around|~)\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b|\(\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\s*\)/gi
const NON_SHOT_DURATION_CONTEXT_RE = /\b(crossfade|fade|transition|overlap|avg|average|target|max|under|within|beat|gap|delay|score)\b/i

export function validatePacingDurationConsistency(
  output: Pick<AiCreativePlanOutput, 'pacingStrategy' | 'shotSelections'> & { openingHook?: string }
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []

  const timing = computeShotTimings(output.shotSelections)
  for (let i = 0; i < output.shotSelections.length; i += 1) {
    const shot = output.shotSelections[i]!
    const actualSec = timing.shots[i]!.rawDurationUs / 1_000_000
    let match: RegExpExecArray | null
    SHOT_DURATION_CLAIM_RE.lastIndex = 0
    while ((match = SHOT_DURATION_CLAIM_RE.exec(shot.rationale)) !== null) {
      const prefixStart = Math.max(0, match.index - 24)
      const prefix = shot.rationale.slice(prefixStart, match.index + match[0].length)
      if (NON_SHOT_DURATION_CONTEXT_RE.test(prefix)) continue
      const claimedSec = Number(match[1] ?? match[2])
      if (!Number.isFinite(claimedSec) || claimedSec <= 0) continue
      const diffSec = Math.abs(actualSec - claimedSec)
      const ratio = actualSec / claimedSec
      if (diffSec > 1.5 && (ratio > 2.0 || ratio < 0.5)) {
        errors.push(
          `Shot "${shot.shotId}" rationale claims ~${claimedSec.toFixed(2)}s, but its actual source range [${shot.sourceStartUs}, ${shot.sourceEndUs}] plays for ${actualSec.toFixed(2)}s. Trim sourceEndUs or fix the rationale to match the real duration.`
        )
        break
      }
      if (diffSec > 0.75 && diffSec / Math.max(actualSec, claimedSec) > 0.18) {
        warnings.push(
          `Shot "${shot.shotId}" rationale cites ${claimedSec.toFixed(2)}s, while its actual duration is ${actualSec.toFixed(2)}s. Use the deterministic pacing summary as authoritative.`
        )
        break
      }
    }
  }

  // Catch openingHook duration claims contradicting shot #1 (e.g., confusing score 0.97 with 0.97s).
  if (output.openingHook && timing.shots[0]) {
    const hookActualSec = timing.shots[0].rawDurationUs / 1_000_000
    const hm = /\(\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\s*\)/i.exec(output.openingHook)
    if (hm) {
      const hookClaimSec = Number(hm[1])
      if (Number.isFinite(hookClaimSec) && hookClaimSec > 0) {
        const diff = Math.abs(hookActualSec - hookClaimSec)
        if (diff > 1.5 && (hookActualSec / hookClaimSec > 2.0 || hookActualSec / hookClaimSec < 0.5)) {
          errors.push(
            `openingHook claims ~${hookClaimSec.toFixed(2)}s, but opening shot #1 "${timing.shots[0].shotId}" actually plays for ${hookActualSec.toFixed(2)}s. Match the real shot duration (do not confuse quality score with seconds).`
          )
        }
      }
    }
  }

  // Check pacingStrategy prose for explicit sequence durations that contradict total output duration.
  const pacingClaimNums: number[] = []
  const pacingPartRe = /\(\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\s*\)/gi
  let pm: RegExpExecArray | null
  while ((pm = pacingPartRe.exec(output.pacingStrategy)) !== null) {
    const before = output.pacingStrategy.slice(Math.max(0, pm.index - 24), pm.index)
    if (NON_SHOT_DURATION_CONTEXT_RE.test(before)) continue
    const val = Number(pm[1])
    if (Number.isFinite(val) && val > 0) pacingClaimNums.push(val)
  }
  if (pacingClaimNums.length >= 2) {
    const claimedSumSec = pacingClaimNums.reduce((a, b) => a + b, 0)
    const actualTotalSec = timing.effectiveTotalUs / 1_000_000
    const diff = Math.abs(actualTotalSec - claimedSumSec)
    const ratio = actualTotalSec / claimedSumSec
    if (diff > 2.0 && (ratio > 1.6 || ratio < 0.6)) {
      warnings.push(
        `LLM pacingStrategy implies ~${claimedSumSec.toFixed(2)}s, but the actual compiled sequence duration is ${actualTotalSec.toFixed(2)}s. Use the deterministic pacing summary as authoritative.`
      )
    }
  }

  return { errors, warnings }
}
