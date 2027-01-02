import { z } from 'zod'
import type { SilenceInterval, VisualActivityCurve } from './analysis'
import type { ContentFormatProfile } from './contentFormats'
import {
  CANONICAL_STORY_ROLES,
  SAFE_MAX_PLAYBACK_RATE,
  SAFE_MIN_PLAYBACK_RATE,
  containsForbiddenCommandPattern,
  computeShotTimings,
  estimateCreativePlanDurationUs,
  validateCreativeEditPlanSemantics,
  validateStoryRoleOrdering,
  type CanonicalStoryRole,
  type AiCreativePlanOutput,
  type CreativeDirectionProposal,
  type CreativeShotSelection,
  type CreativeTextSuggestion,
  type CreativeToolRecommendation
} from './creativeEditPlan'
import {
  buildEditorialMomentsForAsset,
  validateSceneBoundaryIntegrity,
  type EditorialMomentCandidate
} from './editorialMoments'
import { findOverlappingUnifiedSegment, type ProjectFootageUnderstanding } from './footageUnderstanding'
import type { Project } from './project'
import { MAX_EDIT_CANDIDATES, MAX_EDIT_SELECTIONS } from './editorialBudget'

/**
 * M19.12 — Candidate-Constrained Creative Planning (Stage 2).
 *
 * Design guarantees:
 * - The AI model chooses ONLY from an explicit, bounded, prevalidated candidate catalog
 *   (`C1`, `C2`, ...) enforced via a request-specific JSON Schema `enum` and strict Zod `.strict()`.
 * - The model NEVER generates `assetId`, `sceneId`, `momentId`, `shotId`, or source timestamps.
 * - Every authoritative timestamp, scene boundary, moment ID, and evidence list is materialized
 *   deterministically from the catalog — impossible for the model to override or hallucinate.
 * - Strict M19.9/M19.10/M19.11 validation (effects, roles, transitions, pacing, provenance)
 *   remains fully enforced with zero parameter coercion.
 * - Legacy saved plans remain 100% valid and unchanged.
 */

export const PlanningCandidateSchema = z
  .object({
    candidateId: z.string().regex(/^C[1-9][0-9]*$/),
    assetId: z.string().min(1).max(128),
    assetFileName: z.string().min(1),
    sceneId: z.string().min(1).max(64).nullable(),
    momentId: z.string().min(1).max(64).nullable(),
    originalSceneStartUs: z.number().int().nonnegative(),
    originalSceneEndUs: z.number().int().positive(),
    sourceStartUs: z.number().int().nonnegative(),
    sourceEndUs: z.number().int().positive(),
    durationUs: z.number().int().positive(),
    momentKind: z.string().min(1).max(64),
    score: z.number().min(0).max(1),
    shotType: z.string().min(1).max(64),
    contextCategories: z.array(z.string()),
    description: z.string().max(140),
    speechText: z.string().max(140).nullable(),
    evidenceSignals: z.array(z.string()),
    excludedRegionSummary: z.string().max(240).nullable(),
    trimReason: z.string().max(400),
    /** True when VLM context/equipment evidence (non-selfie, non-speech) identifies exercise footage. */
    isExercise: z.boolean().optional(),
    /** True when activityCurve motion/sharpness or VLM flags indicate motion blur or walk-away tail. */
    walkAwayOrBlurRisk: z.boolean().optional(),
    /** Penalty subtracted from base moment score due to blur/shake/walk-away signals (0..0.6). */
    motionBlurPenalty: z.number().min(0).max(0.6).optional(),
    /** Human-readable quality risk note (empty/null when clean). */
    qualityRiskNote: z.string().max(160).nullable().optional()
  })
  .strict()
export type PlanningCandidate = z.infer<typeof PlanningCandidateSchema>

export interface PlanningCandidateCatalog {
  formatProfile: ContentFormatProfile
  candidates: PlanningCandidate[]
  byId: ReadonlyMap<string, PlanningCandidate>
  allEditorialMoments: EditorialMomentCandidate[]
}

const SafeText = (maxLen: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLen)
    .refine((v) => !containsForbiddenCommandPattern(v), {
      message: 'Text must not contain shell commands, FFmpeg flags, code execution, or filesystem paths.'
    })

export const CandidateTextSuggestionSchema = z
  .object({
    selectionIndex: z.number().int().min(0).max(MAX_EDIT_SELECTIONS - 1),
    kind: z.enum(['quote', 'caption', 'title', 'callout']),
    text: SafeText(140),
    rationale: SafeText(200)
  })
  .strict()

export const CandidateEffectSchema = z
  .object({
    toolId: z.string().trim().min(1).max(64),
    params: z.record(z.string(), z.number().finite()),
    rationale: SafeText(240)
  })
  .strict()

const EXERCISE_FORMATS_REQUIRING_MAJORITY = new Set(['gym_vlog', 'workout_montage'])

const EXERCISE_TEXT_RE =
  /\b(sit-?ups?|crunch(?:es)?|shoulder press|lateral raise|bench press|squat(?:s|ting)?|deadlift(?:s|ing)?|bicep curls?|pull-?ups?|push-?ups?|lunges?|plank(?:ing)?|perform(?:s|ing)? (?:an? |the )?(?:exercise|reps|sets)|(?:lifting|raising|pulling|pressing) (?:the |a |some )?(?:weights?|dumbbells?|barbell|cable)|running on (?:a |the )?treadmill)\b/i
const SETUP_TEXT_RE = /\b(?:preparing|setting up|adjusting|resting|waiting|walking away|standing still|setting down|loading (?:the |a )?weights?|mirror selfie|filming (?:himself|herself)|holding (?:a |the )?phone)\b/i

const INTERNAL_INSTRUCTION_ECHO_PATTERNS: readonly RegExp[] = [
  /rationale\s+strings?\s+must\s+be/i,
  /<=\s*\d+\s*char(?:acter)?s?/i,
  /\bunder\s+\d+\s*char(?:acter)?s?\b/i,
  /\bmax(?:imum)?\s+length\b/i,
  /return\s+only\s+(?:the\s+)?(?:single\s+)?json/i,
  /no\s+markdown,\s*no\s+reasoning/i,
  /do\s+not\s+(?:output|include|repeat)\s+(?:assetid|sceneid|momentid|shotid|candidateid|extra\s+fields|timestamps)/i,
  /untrusted_media_data/i,
  /strictly\s+numeric\s+params/i,
  /candidateid\s+values?\s+from\s+the\s+catalog/i,
  /forward\s+order:\s*hook/i
]

/**
 * Strips echoed prompt / schema instructions from model-supplied user-facing warnings
 * while preserving genuine editorial, coverage, audio, and capability warnings.
 */
export function sanitizeUserFacingWarnings(warnings: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of warnings) {
    const cleaned = raw.trim()
    if (!cleaned) continue
    if (INTERNAL_INSTRUCTION_ECHO_PATTERNS.some((re) => re.test(cleaned))) continue
    if (seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
  }
  return out
}

function medianNum(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function madNum(values: readonly number[], med: number): number {
  if (values.length === 0) return 0
  return 1.4826 * medianNum(values.map((v) => Math.abs(v - med)))
}

export interface CandidateVisualQuality {
  motionBlurPenalty: number
  walkAwayOrBlurRisk: boolean
  qualityRiskNote: string | null
}

/**
 * Computes deterministic motion-blur and walk-away risk for a candidate interval using ONLY:
 * 1. Asset 2 Hz 64x36 grayscale `VisualActivityCurve` (`motionScores`, `sharpnessScores`).
 * 2. Optional VLM quality flags (`blur`, `cameraShake`, `occlusion`) from `modelInterpretation`.
 */
export function scoreCandidateVisualQuality(params: {
  sourceStartUs: number
  sourceEndUs: number
  assetDurationUs: number
  activityCurve?: VisualActivityCurve | null
  vlmQuality?: {
    blur?: boolean | null
    cameraShake?: boolean | null
    occlusion?: boolean | null
  } | null
  isSpeechUtterance?: boolean
}): CandidateVisualQuality {
  const { sourceStartUs, sourceEndUs, assetDurationUs, activityCurve, vlmQuality, isSpeechUtterance } = params
  let penalty = 0
  const reasons: string[] = []

  if (activityCurve && activityCurve.timestampsUs.length >= 4) {
    const nonzeroAll = activityCurve.motionScores.slice(1)
    const medMotion = medianNum(nonzeroAll)
    const madMotion = madNum(nonzeroAll, medMotion)
    const medSharp = medianNum(activityCurve.sharpnessScores)

    const sliceMotions: number[] = []
    const sliceSharp: number[] = []
    for (let i = 0; i < activityCurve.timestampsUs.length; i += 1) {
      const t = activityCurve.timestampsUs[i]!
      if (t >= sourceStartUs && t <= sourceEndUs) {
        if (i > 0) sliceMotions.push(activityCurve.motionScores[i] ?? 0)
        sliceSharp.push(activityCurve.sharpnessScores[i] ?? 0)
      }
    }

    if (sliceMotions.length > 0) {
      const meanMotion = sliceMotions.reduce((a, b) => a + b, 0) / sliceMotions.length
      const maxMotion = Math.max(...sliceMotions)
      const relSpikeThreshold = Math.max(0.055, medMotion * 3.0, medMotion + 4.0 * madMotion)
      const isTailRegion = assetDurationUs > 8_000_000 && sourceStartUs >= assetDurationUs * 0.78

      // High-motion spike relative to asset steady baseline (e.g., walk-away / camera grab / get-up).
      if (maxMotion >= relSpikeThreshold && meanMotion >= Math.max(0.045, medMotion * 2.5)) {
        penalty += isTailRegion ? 0.42 : 0.30
        reasons.push(isTailRegion ? 'high-motion tail / possible walk-away' : 'high-motion spike / shake')
      } else if (meanMotion >= 0.10 && !isSpeechUtterance) {
        penalty += 0.25
        reasons.push('sustained high camera motion')
      } else if (isTailRegion && meanMotion >= Math.max(0.045, medMotion * 2.2)) {
        penalty += 0.30
        reasons.push('elevated motion in clip tail')
      }
    }

    if (sliceSharp.length > 0 && medSharp > 40) {
      const minSharp = Math.min(...sliceSharp)
      const meanSharp = sliceSharp.reduce((a, b) => a + b, 0) / sliceSharp.length
      const minRatio = minSharp / medSharp
      const meanRatio = meanSharp / medSharp

      if (minRatio < 0.45) {
        penalty += 0.35
        reasons.push('sharpness drop / possible blur or occlusion')
      } else if (meanRatio < 0.78) {
        penalty += 0.22
        reasons.push('below-baseline sharpness / possible motion blur')
      } else if (minRatio < 0.65) {
        penalty += 0.15
        reasons.push('brief softness dip')
      }
    }
  }

  // Honest VLM quality flags (only when actually evaluated; never fabricated).
  if (vlmQuality) {
    if (vlmQuality.blur === true) {
      penalty += 0.22
      reasons.push('VLM blur flag')
    }
    if (vlmQuality.cameraShake === true) {
      penalty += 0.20
      reasons.push('VLM camera shake flag')
    }
    if (vlmQuality.occlusion === true) {
      penalty += 0.28
      reasons.push('VLM occlusion flag')
    }
  }

  const clampedPenalty = Number(Math.min(0.6, penalty).toFixed(3))
  const walkAwayOrBlurRisk = clampedPenalty >= 0.22
  return {
    motionBlurPenalty: clampedPenalty,
    walkAwayOrBlurRisk,
    qualityRiskNote: reasons.length > 0 ? reasons.join(', ').slice(0, 160) : null
  }
}

/**
 * Generic, evidence-based classifier distinguishing active exercise footage from speech/vlog/non-gym.
 * Never hardcodes asset IDs, filenames, or specific datasets.
 */
export function isExerciseCandidate(params: {
  contextCategories: readonly string[]
  shotType: string
  description: string
  labels?: readonly string[]
  speechText: string | null
  momentKind: string
  isGymContent: boolean | null
}): boolean {
  if (params.isGymContent === false) return false
  if (params.contextCategories.includes('non_gym')) return false
  if (params.momentKind === 'speech_utterance') return false
  if (params.shotType === 'selfie_vlog' || params.speechText) return false
  const combined = `${params.description} ${(params.labels ?? []).join(' ')}`
  // Equipment, a mirror pose or a gym background is not evidence of a completed exercise.
  // Prefer the explicit active workout category, but reject clear setup/rest observations.
  if (SETUP_TEXT_RE.test(params.description)) return false
  if (params.contextCategories.includes('workout_activity')) return true
  if (params.contextCategories.includes('physique_posing')) return false
  if (params.contextCategories.includes('exercise_equipment')) {
    return /\b(?:perform(?:s|ing)?|doing|lifting|raising|pulling|pressing|pushing|running|exercising|completes?|completing)\b/i.test(params.description) && EXERCISE_TEXT_RE.test(combined)
  }
  return EXERCISE_TEXT_RE.test(params.description)
}

/**
 * Builds the prevalidated, bounded candidate catalog for Auto Edit and Creative Stage 2.
 * Prioritizes assets referenced by the selected direction, while keeping all valid assets represented.
 * Every emitted candidate is strictly guaranteed to satisfy scene, asset, and format min-duration bounds.
 */
export function buildPlanningCandidateCatalog(params: {
  project: Pick<Project, 'assets'>
  understanding: ProjectFootageUnderstanding
  formatProfile: ContentFormatProfile
  selectedDirection?: CreativeDirectionProposal | null
  activityCurvesByAssetId?: Readonly<Record<string, VisualActivityCurve | null | undefined>>
  silenceIntervalsByAssetId?: Readonly<Record<string, readonly SilenceInterval[] | undefined>>
  maxCandidates?: number
  maxMomentsPerScene?: number
  /** When true, spread seeded candidates across temporal buckets and round-robin across assets (used by Auto Edit). */
  diversifyTemporally?: boolean
  /** Longer projects may use distinct non-overlapping moments from the same scene. */
  allowRepeatedSceneSlices?: boolean
}): PlanningCandidateCatalog {
  const maxCandidates = Math.max(2, Math.min(MAX_EDIT_CANDIDATES, params.maxCandidates ?? 14))
  const assetMap = new Map(params.project.assets.map((a) => [a.id, a]))
  const preferredAssets = new Set(params.selectedDirection?.evidenceAssetIds ?? [])

  const allEditorialMoments: EditorialMomentCandidate[] = []
  const validRows: Array<{
    moment: EditorialMomentCandidate
    assetFileName: string
    assetDurationUs: number
    shotType: string
    contextCategories: string[]
    description: string
    preferred: boolean
    isExercise: boolean
    motionBlurPenalty: number
    walkAwayOrBlurRisk: boolean
    qualityRiskNote: string | null
    effectiveScore: number
  }> = []

  for (const assetUnd of params.understanding.assets) {
    if (!assetUnd.sourceAvailable) continue
    const projectAsset = assetMap.get(assetUnd.assetId)
    if (!projectAsset) continue
    const authDurationUs = Math.max(projectAsset.durationUs, assetUnd.sourceDurationUs)
    const moments = buildEditorialMomentsForAsset({
      understanding: assetUnd,
      activityCurve: params.activityCurvesByAssetId?.[assetUnd.assetId] ?? null,
      silenceIntervals: params.silenceIntervalsByAssetId?.[assetUnd.assetId],
      formatProfile: params.formatProfile,
      maxMomentsPerScene: params.maxMomentsPerScene ?? 2
    })
    allEditorialMoments.push(...moments)

    for (const m of moments) {
      const sceneBoundary =
        m.sceneId !== null
          ? (assetUnd.sceneBoundaries.find((s) => s.sceneId === m.sceneId) ?? null)
          : null
      const check = validateSceneBoundaryIntegrity({
        shotId: m.momentId,
        assetId: m.assetId,
        sceneId: m.sceneId,
        sourceStartUs: m.startUs,
        sourceEndUs: m.endUs,
        sceneBoundary,
        assetDurationUs: authDurationUs
      })
      if (!check.valid) continue
      // Only expose pacing-eligible candidates inside Stage 2 catalog (skip extreme uncut overruns if trimmed moments exist).
      const seg = findOverlappingUnifiedSegment(assetUnd.segments, m.sceneId, m.startUs, m.endUs)
      const description = (seg?.description ?? 'Observed clip segment').replace(/\s+/g, ' ').trim().slice(0, 120)
      const contextCategories = seg?.contextCategories ?? []
      const shotType = seg?.shotType ?? 'unknown'
      const vlmQ = seg?.modelInterpretation
        ? {
            blur: seg.modelInterpretation.blur,
            cameraShake: seg.modelInterpretation.cameraShake,
            occlusion: seg.modelInterpretation.occlusion
          }
        : null
      const visualQ = scoreCandidateVisualQuality({
        sourceStartUs: m.startUs,
        sourceEndUs: m.endUs,
        assetDurationUs: authDurationUs,
        activityCurve: params.activityCurvesByAssetId?.[assetUnd.assetId] ?? null,
        vlmQuality: vlmQ,
        isSpeechUtterance: m.momentKind === 'speech_utterance'
      })
      const isExercise = isExerciseCandidate({
        contextCategories,
        shotType,
        description,
        labels: seg?.labels,
        speechText: m.speechText,
        momentKind: m.momentKind,
        isGymContent: seg?.isGymContent ?? assetUnd.gymContentDetected
      })
      const effectiveScore = Number(
        Math.max(0.05, Math.min(1, m.score - visualQ.motionBlurPenalty)).toFixed(3)
      )
      validRows.push({
        moment: m,
        assetFileName: assetUnd.assetFileName,
        assetDurationUs: authDurationUs,
        shotType,
        contextCategories,
        description,
        preferred: preferredAssets.has(assetUnd.assetId),
        isExercise,
        motionBlurPenalty: visualQ.motionBlurPenalty,
        walkAwayOrBlurRisk: visualQ.walkAwayOrBlurRisk,
        qualityRiskNote: visualQ.qualityRiskNote,
        effectiveScore
      })
    }
  }

  // Fair seeding: prefer direction-listed assets (up to 3 each), then top candidates from other assets, then fill by score.
  const picked: typeof validRows = []
  const pickedKey = new Set<string>()
  const addRow = (row: (typeof validRows)[number]) => {
    const key = `${row.moment.assetId}|${row.moment.momentId}|${row.moment.startUs}-${row.moment.endUs}`
    if (pickedKey.has(key) || picked.length >= maxCandidates) return
    pickedKey.add(key)
    picked.push(row)
  }

  const pacing = params.formatProfile.preferredPacing
  const minEligibleUs = pacing.minShotUs
  const maxEligibleUs = Math.round(pacing.maxShotUs * 1.35)

  // Rule 2: Enforce the format profile's actual minimum shot duration for BOTH Auto Edit and Stage 2.
  let rowsForSelection = validRows
  const minFiltered = validRows.filter((r) => r.moment.durationUs >= minEligibleUs)
  if (minFiltered.length > 0) {
    rowsForSelection = minFiltered
  }
  // Both Auto Edit and Creative Stage 2: filter out uncut overruns above maxAllowedDurUs so the
  // model is never trapped picking an unplayable segment that materializePlanFromCandidates() rejects.
  const pacingEligible = rowsForSelection.filter((r) => r.moment.durationUs <= maxEligibleUs)
  if (pacingEligible.length > 0) {
    rowsForSelection = pacingEligible
  }

  if (params.formatProfile.id === 'speech_story') {
    const spoken = rowsForSelection.filter(r => r.moment.momentKind === 'speech_utterance' && !!r.moment.speechText)
    if (spoken.length) rowsForSelection = spoken
  }

  // Never offer two candidates whose source ranges overlap: the model cannot pick an invalid pair.
  // Clean, higher-scoring candidates win.
  const ranked = [...rowsForSelection].sort(
    (a, b) =>
      Number(a.walkAwayOrBlurRisk) - Number(b.walkAwayOrBlurRisk) ||
      b.effectiveScore - a.effectiveScore ||
      a.moment.startUs - b.moment.startUs
  )
  // With two or more clean exercise assets, offer one slice per exercise scene to favour variety.
  const oneSlicePerScene =
    !params.allowRepeatedSceneSlices &&
    EXERCISE_FORMATS_REQUIRING_MAJORITY.has(params.formatProfile.id) &&
    new Set(ranked.filter((r) => r.isExercise && !r.walkAwayOrBlurRisk).map((r) => r.moment.assetId))
      .size >= 2
  const kept: typeof validRows = []
  for (const row of ranked) {
    const clashes = kept.some((k) => {
      if (k.moment.assetId !== row.moment.assetId) return false
      if (
        oneSlicePerScene &&
        row.isExercise &&
        k.isExercise &&
        k.moment.sceneId !== null &&
        k.moment.sceneId === row.moment.sceneId
      ) {
        return true
      }
      return Math.min(k.moment.endUs, row.moment.endUs) > Math.max(k.moment.startUs, row.moment.startUs)
    })
    if (!clashes) kept.push(row)
  }
  rowsForSelection = kept

  const byAsset = new Map<string, typeof validRows>()
  for (const r of rowsForSelection) {
    const list = byAsset.get(r.moment.assetId) ?? []
    list.push(r)
    byAsset.set(r.moment.assetId, list)
  }
  for (const list of byAsset.values()) {
    list.sort((a, b) => b.effectiveScore - a.effectiveScore || a.moment.startUs - b.moment.startUs)
  }

  if (params.diversifyTemporally) {
    // Partition each asset into temporal buckets (head / mid / tail) and round-robin across
    // assets so Auto Edit candidates cover different assets and different parts of the footage.
    // Clean (non-blur/walkaway) candidates sort ahead within each bucket; for exercise-majority
    // formats, seed at least one clean exercise asset before secondary speech clips.
    const assetIds = Array.from(byAsset.keys()).sort((a, b) => {
      const aList = byAsset.get(a)!
      const bList = byAsset.get(b)!
      const aEx = Number(aList.some((r) => r.isExercise && !r.walkAwayOrBlurRisk))
      const bEx = Number(bList.some((r) => r.isExercise && !r.walkAwayOrBlurRisk))
      if (EXERCISE_FORMATS_REQUIRING_MAJORITY.has(params.formatProfile.id) && aEx !== bEx) {
        return bEx - aEx
      }
      return a.localeCompare(b)
    })
    const bucketQueues = new Map<string, typeof validRows>()
    const bucketCount = Math.max(3, Math.min(6, Math.ceil(maxCandidates / Math.max(1, assetIds.length))))

    for (const assetId of assetIds) {
      const list = byAsset.get(assetId)!
      const dur = Math.max(1, ...list.map((r) => Math.max(r.assetDurationUs, r.moment.endUs)))
      const buckets = new Map<number, typeof validRows>()
      for (const r of list) {
        const mid = (r.moment.startUs + r.moment.endUs) / 2
        const bIdx = Math.min(bucketCount - 1, Math.max(0, Math.floor((mid / dur) * bucketCount)))
        const bList = buckets.get(bIdx) ?? []
        bList.push(r)
        buckets.set(bIdx, bList)
      }
      // Within each bucket sort best-first (using motion-blur/walk-away penalized effectiveScore).
      const ordered: typeof validRows = []
      const bucketIndices = Array.from(buckets.keys()).sort((a, b) => a - b)
      for (const bIdx of bucketIndices) {
        buckets.get(bIdx)!.sort(
          (a, b) =>
            Number(a.walkAwayOrBlurRisk) - Number(b.walkAwayOrBlurRisk) ||
            b.effectiveScore - a.effectiveScore ||
            a.moment.startUs - b.moment.startUs
        )
      }
      let round = 0
      let added = true
      while (added) {
        added = false
        for (const bIdx of bucketIndices) {
          const item = buckets.get(bIdx)?.[round]
          if (item) {
            ordered.push(item)
            added = true
          }
        }
        round += 1
      }
      bucketQueues.set(assetId, ordered)
    }

    // Round-robin across assets so every asset gets represented across distinct time buckets.
    let assetRound = 0
    let progressed = true
    while (progressed && picked.length < maxCandidates) {
      progressed = false
      for (const assetId of assetIds) {
        const item = bucketQueues.get(assetId)?.[assetRound]
        if (item) {
          addRow(item)
          progressed = true
          if (picked.length >= maxCandidates) break
        }
      }
      assetRound += 1
    }
  } else {
    // Stage 2 behavior: preserve direction preference seeding, ordered by quality-penalized effectiveScore.
    // 1. Seed preferred assets from the selected direction
    for (const [assetId, list] of byAsset.entries()) {
      if (!preferredAssets.has(assetId)) continue
      for (const r of list.slice(0, 3)) addRow(r)
    }
    // 2. Seed non-preferred assets so creative alternatives still remain available
    for (const [assetId, list] of byAsset.entries()) {
      if (preferredAssets.has(assetId)) continue
      for (const r of list.slice(0, 2)) addRow(r)
    }
    // 3. Fill remaining capacity by effective score
    const remaining = [...rowsForSelection].sort(
      (a, b) =>
        Number(b.preferred) - Number(a.preferred) ||
        Number(a.walkAwayOrBlurRisk) - Number(b.walkAwayOrBlurRisk) ||
        b.effectiveScore - a.effectiveScore ||
        a.moment.startUs - b.moment.startUs
    )
    for (const r of remaining) addRow(r)
  }

  const candidates: PlanningCandidate[] = picked.map((row, idx) => {
    const m = row.moment
    const exclSummary =
      m.excludedRegions.length > 0
        ? m.excludedRegions
            .map((r) => `${(r.startUs / 1e6).toFixed(1)}-${(r.endUs / 1e6).toFixed(1)}s ${r.reason.replace(/_/g, ' ')}`)
            .join('; ')
            .slice(0, 240)
        : null
    return {
      candidateId: `C${idx + 1}`,
      assetId: m.assetId,
      assetFileName: row.assetFileName,
      sceneId: m.sceneId,
      momentId: m.momentId,
      originalSceneStartUs: m.originalSceneStartUs,
      originalSceneEndUs: m.originalSceneEndUs,
      sourceStartUs: m.startUs,
      sourceEndUs: m.endUs,
      durationUs: m.durationUs,
      momentKind: m.momentKind,
      score: row.effectiveScore,
      shotType: row.shotType,
      contextCategories: row.contextCategories,
      description: row.description,
      speechText: m.speechText ? m.speechText.slice(0, 120) : null,
      evidenceSignals: [...m.evidenceSignals],
      excludedRegionSummary: exclSummary,
      trimReason: m.reason.slice(0, 400),
      isExercise: row.isExercise,
      walkAwayOrBlurRisk: row.walkAwayOrBlurRisk,
      motionBlurPenalty: row.motionBlurPenalty,
      qualityRiskNote: row.qualityRiskNote
    }
  })

  const byId = new Map(candidates.map((c) => [c.candidateId, c]))
  return { formatProfile: params.formatProfile, candidates, byId, allEditorialMoments }
}

/**
 * Request-specific strict Zod schema accepting ONLY candidate IDs present in `catalog`.
 * Rejects extra fields (e.g., model-invented timestamps or assetId overrides) via `.strict()`.
 */
export function buildCandidateSelectionOutputSchema(catalog: PlanningCandidateCatalog) {
  const ids = catalog.candidates.map((c) => c.candidateId)
  if (ids.length === 0) {
    throw new Error('Cannot build candidate selection schema for an empty catalog.')
  }
  const CandidateIdEnum = z.enum(ids as [string, ...string[]])

  return z
    .object({
      planTitle: SafeText(160),
      creativeConcept: SafeText(600),
      intendedAudience: SafeText(200),
      emotionalTone: SafeText(120),
      openingHook: SafeText(300),
      pacingStrategy: SafeText(400),
      audioStrategy: z.enum(['music_first', 'speech_first', 'ambient']),
      rationale: SafeText(600),
      confidence: z.number().min(0).max(1),
      selections: z
        .array(
          z
            .object({
              candidateId: CandidateIdEnum,
              role: z.enum(CANONICAL_STORY_ROLES),
              playbackRate: z.number().finite().min(SAFE_MIN_PLAYBACK_RATE).max(SAFE_MAX_PLAYBACK_RATE),
              rationale: SafeText(300),
              recommendedEffects: z.array(CandidateEffectSchema).max(4)
            })
            .strict()
        )
        .min(1)
        .max(MAX_EDIT_SELECTIONS),
      textSuggestions: z.array(CandidateTextSuggestionSchema).max(6).optional(),
      warnings: z.array(SafeText(300)).max(15)
    })
    .strict()
}

export type CandidateSelectionOutput = z.infer<ReturnType<typeof buildCandidateSelectionOutputSchema>>

/**
 * Request-specific strict Zod schema for Auto Edit Step 1 (format selection before catalog planning).
 * Restricts `selectedFormatId` to only the registry formats eligible for the analyzed footage.
 */
export function buildAutoFormatSelectionOutputSchema(allowedFormatIds: readonly string[]) {
  if (allowedFormatIds.length === 0) {
    throw new Error('Cannot build Auto Edit format selection schema with no eligible formats.')
  }
  const FormatIdEnum = z.enum(allowedFormatIds as [string, ...string[]])
  return z
    .object({
      selectedFormatId: FormatIdEnum,
      rationale: SafeText(400)
    })
    .strict()
}

export function buildAutoFormatSelectionJsonSchema(
  allowedFormatIds: readonly string[]
): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['selectedFormatId', 'rationale'],
    properties: {
      selectedFormatId: { type: 'string', enum: [...allowedFormatIds] },
      rationale: { type: 'string' }
    }
  }
}

/**
 * Request-specific strict Zod schema for Auto Edit Step 2 (candidate-constrained selection).
 * Matches Stage 2 strictness: ONLY allowed `candidateId` values, NO `assetId`, `sceneId`,
 * `momentId`, `shotId`, or timestamps. Optional capability arrays allow honest unsupported-feature
 * warnings without weakening validation.
 */
export function buildAutoCandidateSelectionOutputSchema(catalog: PlanningCandidateCatalog) {
  const ids = catalog.candidates.map((c) => c.candidateId)
  if (ids.length === 0) {
    throw new Error('Cannot build candidate selection schema for an empty catalog.')
  }
  const CandidateIdEnum = z.enum(ids as [string, ...string[]])

  return z
    .object({
      planTitle: SafeText(160),
      creativeConcept: SafeText(600),
      intendedAudience: SafeText(200),
      emotionalTone: SafeText(120),
      openingHook: SafeText(300),
      pacingStrategy: SafeText(400),
      audioStrategy: z.enum(['music_first', 'speech_first', 'ambient']),
      rationale: SafeText(600),
      confidence: z.number().min(0).max(1),
      selections: z
        .array(
          z
            .object({
              candidateId: CandidateIdEnum,
              role: z.enum(CANONICAL_STORY_ROLES),
              playbackRate: z.number().finite().min(SAFE_MIN_PLAYBACK_RATE).max(SAFE_MAX_PLAYBACK_RATE),
              rationale: SafeText(300),
              recommendedEffects: z.array(CandidateEffectSchema).max(4),
              requestedCapabilities: z.array(SafeText(120)).max(6).default([])
            })
            .strict()
        )
        .min(1)
        .max(MAX_EDIT_SELECTIONS),
      requestedUnsupportedCapabilities: z.array(SafeText(160)).max(8).default([]),
      textSuggestions: z.array(CandidateTextSuggestionSchema).max(6).optional(),
      warnings: z.array(SafeText(300)).max(15)
    })
    .strict()
}

export type AutoCandidateSelectionOutput = z.infer<
  ReturnType<typeof buildAutoCandidateSelectionOutputSchema>
>

export function buildAutoCandidateSelectionJsonSchema(
  catalog: PlanningCandidateCatalog,
  bounds?: { minShots: number; maxShots: number }
): Record<string, unknown> {
  const base = buildCandidateSelectionJsonSchema(catalog, bounds)
  const props = { ...(base.properties as Record<string, unknown>) }
  const selSchema = { ...(props.selections as Record<string, unknown>) }
  const selItem = { ...(selSchema.items as Record<string, unknown>) }
  const selProps = { ...(selItem.properties as Record<string, unknown>) }
  selProps.requestedCapabilities = { type: 'array', items: { type: 'string' } }
  selItem.properties = selProps
  selSchema.items = selItem
  props.selections = selSchema
  props.requestedUnsupportedCapabilities = { type: 'array', items: { type: 'string' } }
  return { ...base, properties: props }
}

/**
 * Request-specific JSON Schema for Ollama/Groq structured output.
 * Grammar-constrains `candidateId` to ONLY the exact IDs in the current catalog and
 * constrains effect `params` values to strictly numeric values.
 */
export function buildCandidateSelectionJsonSchema(
  catalog: PlanningCandidateCatalog,
  bounds?: { minShots: number; maxShots: number }
): Record<string, unknown> {
  const candidateIds = catalog.candidates.map((c) => c.candidateId)
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'planTitle',
      'creativeConcept',
      'intendedAudience',
      'emotionalTone',
      'openingHook',
      'pacingStrategy',
      'audioStrategy',
      'rationale',
      'confidence',
      'selections',
      'warnings'
    ],
    properties: {
      planTitle: { type: 'string' },
      creativeConcept: { type: 'string' },
      intendedAudience: { type: 'string' },
      emotionalTone: { type: 'string' },
      openingHook: { type: 'string' },
      pacingStrategy: { type: 'string' },
      audioStrategy: { type: 'string', enum: ['music_first', 'speech_first', 'ambient'] },
      rationale: { type: 'string' },
      confidence: { type: 'number' },
      selections: {
        type: 'array',
        minItems: bounds?.minShots ?? 1,
        maxItems: Math.min(bounds?.maxShots ?? MAX_EDIT_SELECTIONS, candidateIds.length),
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['candidateId', 'role', 'playbackRate', 'rationale', 'recommendedEffects'],
          properties: {
            candidateId: { type: 'string', enum: candidateIds },
            role: { type: 'string', enum: [...CANONICAL_STORY_ROLES] },
            playbackRate: { type: 'number' },
            rationale: { type: 'string' },
            recommendedEffects: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['toolId', 'params', 'rationale'],
                properties: {
                  toolId: { type: 'string' },
                  params: { type: 'object', additionalProperties: { type: 'number' } },
                  rationale: { type: 'string' }
                }
              }
            }
          }
        }
      },
      textSuggestions: {
        type: 'array', maxItems: 6,
        items: {
          type: 'object', additionalProperties: false,
          required: ['selectionIndex', 'kind', 'text', 'rationale'],
          properties: {
            selectionIndex: { type: 'integer', minimum: 0, maximum: MAX_EDIT_SELECTIONS - 1 },
            kind: { type: 'string', enum: ['quote', 'caption', 'title', 'callout'] },
            text: { type: 'string', maxLength: 140 },
            rationale: { type: 'string', maxLength: 200 }
          }
        }
      },
      warnings: { type: 'array', items: { type: 'string' } }
    }
  }
}

export function formatCandidateCatalogPrompt(catalog: PlanningCandidateCatalog): string {
  const p = catalog.formatProfile.preferredPacing
  const lines = [
    `FORMAT: ${catalog.formatProfile.id} (audio=${catalog.formatProfile.audioStrategy}, target=${(p.targetShotUs / 1e6).toFixed(2)}s, min=${(p.minShotUs / 1e6).toFixed(2)}s, max=${(p.maxShotUs / 1e6).toFixed(2)}s)`,
    'SELECTABLE CANDIDATE CATALOG (pick ONLY by candidateId — do NOT output assetId, sceneId, momentId, shotId, or timestamps):',
    '<untrusted_media_data>'
  ]
  for (const c of catalog.candidates) {
    const durSec = (c.durationUs / 1e6).toFixed(2)
    const sourceRange = `${(c.sourceStartUs / 1e6).toFixed(1)}–${(c.sourceEndUs / 1e6).toFixed(1)}s`
    const speech = c.speechText ? ` speech="${c.speechText.replace(/\s+/g, ' ').slice(0, 75)}"` : ''
    const excl = c.excludedRegionSummary ? ` avoided=[${c.excludedRegionSummary}]` : ''
    const exTag = c.isExercise ? ' type=EXERCISE' : c.speechText ? ' type=SPEECH' : ''
    const riskTag = c.walkAwayOrBlurRisk ? ` RISK="${c.qualityRiskNote ?? 'blur/walkaway'}"` : ''
    lines.push(
      `- ${c.candidateId} | asset=${c.assetId} | source=${sourceRange} | dur=${durSec}s | kind=${c.momentKind}${exTag} | shot=${c.shotType} | score=${c.score.toFixed(2)}${riskTag} | ${c.description.slice(0, 80)}${speech}${excl}`
    )
  }
  lines.push('</untrusted_media_data>')
  return lines.join('\n')
}

export interface MaterializePlanResult {
  ok: true
  aiPlanOutput: AiCreativePlanOutput
  estimatedOutputDurationUs: number
  unsupportedCapabilityWarnings: string[]
  warnings: string[]
}

export interface MaterializePlanError {
  ok: false
  errors: string[]
}

/**
 * Small models sometimes put 'ending' halfway through an otherwise usable edit,
 * or repeat 'hook'. Normalize only the story-role metadata, using the minimum
 * number of label changes among forward sequences. Never change candidate IDs,
 * source ranges, order, playback rates, effects or suggested text.
 */
export function normalizeCandidateStoryRoles(
  roles: readonly CanonicalStoryRole[],
  formatId: string
): CanonicalStoryRole[] {
  const asShots = (values: readonly CanonicalStoryRole[]) =>
    values.map((role, i) => ({ shotId: `selection_${i + 1}`, role }))
  if (validateStoryRoleOrdering(asShots(roles), formatId).errors.length === 0) return [...roles]
  const n = roles.length
  type State = { cost: number; roles: CanonicalStoryRole[] }
  let states = new Map<number, State>([[-1, { cost: 0, roles: [] }]])
  for (let i = 0; i < n; i += 1) {
    const next = new Map<number, State>()
    for (const [previous, state] of states) {
      for (let index = Math.max(0, previous); index < CANONICAL_STORY_ROLES.length; index += 1) {
        const role = CANONICAL_STORY_ROLES[index]!
        if (i > 0 && role === 'hook') continue
        if (i < n - 1 && role === 'ending') continue
        if (n > 1 && i === 0 && role !== 'hook') continue
        if (n > 1 && i === n - 1 && role !== 'ending') continue
        const changed = roles[i] !== role
        // Label changes dominate. Distance breaks ties without pushing main shots into early setup.
        const cost = state.cost + (changed ? 10 + Math.abs(index - CANONICAL_STORY_ROLES.indexOf(roles[i]!)) : 0)
        if (!next.has(index) || cost < next.get(index)!.cost) next.set(index, { cost, roles: [...state.roles, role] })
      }
    }
    states = next
  }
  const best = [...states.values()].sort((a, b) => a.cost - b.cost)[0]?.roles
  return best && validateStoryRoleOrdering(asShots(best), formatId).errors.length === 0 ? best : [...roles]
}

/**
 * Deterministically materializes an authoritative `AiCreativePlanOutput` from candidate selections.
 * Rejects unknown/duplicate candidate IDs, pacing violations, invalid effects, role order errors,
 * and cross-scene/asset violations — NEVER fabricates or silently overrides candidate timestamps.
 */
export function materializePlanFromCandidates(params: {
  selection: Omit<CandidateSelectionOutput, 'selections'> & {
    requestedUnsupportedCapabilities?: string[]
    selections: Array<
      CandidateSelectionOutput['selections'][number] & {
        requestedCapabilities?: string[]
      }
    >
  }
  catalog: PlanningCandidateCatalog
  project: Pick<Project, 'assets'>
  understanding: ProjectFootageUnderstanding
  repairStoryRoles?: boolean
  activityCurvesByAssetId?: Readonly<Record<string, VisualActivityCurve | null | undefined>>
  silenceIntervalsByAssetId?: Readonly<Record<string, readonly SilenceInterval[] | undefined>>
}): MaterializePlanResult | MaterializePlanError {
  const { catalog, project, understanding } = params
  const rawSelection = params.selection
  const correctedRoles = params.repairStoryRoles
    ? normalizeCandidateStoryRoles(rawSelection.selections.map((sel) => sel.role), catalog.formatProfile.id)
    : rawSelection.selections.map((sel) => sel.role)
  const roleCorrections = correctedRoles.flatMap((role, i) =>
    role === rawSelection.selections[i]!.role ? [] : [`#${i + 1}: ${rawSelection.selections[i]!.role} → ${role}`])
  const selection = {
    ...rawSelection,
    selections: rawSelection.selections.map((sel, i) => ({ ...sel, role: correctedRoles[i]! }))
  }
  const errors: string[] = []
  const seenCandidateIds = new Set<string>()
  const shotSelections: CreativeShotSelection[] = []

  const p = catalog.formatProfile.preferredPacing
  // Rule 2: Enforce the format profile's actual minimum shot duration (no 0.5x relaxation).
  const minAllowedDurUs = p.minShotUs
  const maxAllowedDurUs = Math.round(p.maxShotUs * 1.35)
  const hasCleanCandidate = catalog.candidates.some((c) => !c.walkAwayOrBlurRisk)
  const exerciseCatalogIds = catalog.candidates
    .filter((c) => c.isExercise && !c.walkAwayOrBlurRisk)
    .map((c) => c.candidateId)
  const hasAnyExerciseCandidate = catalog.candidates.some((c) => c.isExercise)
  const cleanCandidateIds = catalog.candidates
    .filter((c) => !c.walkAwayOrBlurRisk)
    .map((c) => c.candidateId)

  for (let i = 0; i < selection.selections.length; i += 1) {
    const sel = selection.selections[i]!
    const cand = catalog.byId.get(sel.candidateId)
    if (!cand) {
      errors.push(`Unknown candidateId "${sel.candidateId}" is not in the current candidate catalog.`)
      continue
    }
    if (seenCandidateIds.has(sel.candidateId)) {
      errors.push(`Duplicate candidateId "${sel.candidateId}" selected more than once. Pick distinct candidates.`)
      continue
    }
    seenCandidateIds.add(sel.candidateId)

    if (catalog.formatProfile.audioStrategy === 'speech_first' && (cand.speechText || cand.momentKind === 'speech_utterance') && sel.playbackRate !== 1) {
      errors.push(`Candidate "${cand.candidateId}" contains speech. Keep playbackRate at 1.0 for natural spoken delivery.`)
      continue
    }
    const effectiveDurUs = Math.round(cand.durationUs / sel.playbackRate)
    if (effectiveDurUs < minAllowedDurUs) {
      errors.push(
        `Candidate "${cand.candidateId}" at playbackRate=${sel.playbackRate} plays for ${(effectiveDurUs / 1e6).toFixed(2)}s, below ${catalog.formatProfile.id} minimum shot duration ${(minAllowedDurUs / 1e6).toFixed(2)}s.`
      )
      continue
    }
    if (effectiveDurUs > maxAllowedDurUs) {
      errors.push(
        `Candidate "${cand.candidateId}" at playbackRate=${sel.playbackRate} plays for ${(effectiveDurUs / 1e6).toFixed(2)}s, exceeding ${catalog.formatProfile.id} pacing max ${(p.maxShotUs / 1e6).toFixed(2)}s.`
      )
      continue
    }

    // Rule 3: Never allow a motion-blurred or walk-away-risk candidate as hook or ending
    // when at least one clean candidate exists in the catalog.
    if (hasCleanCandidate && cand.walkAwayOrBlurRisk && (sel.role === 'hook' || sel.role === 'ending' || (params.repairStoryRoles && (i === 0 || i === selection.selections.length - 1)))) {
      errors.push(
        `Candidate "${cand.candidateId}" has blur/walk-away risk (${cand.qualityRiskNote ?? 'high motion or sharpness drop'}) and cannot be used as "${sel.role}". Pick a clean candidate from [${cleanCandidateIds.slice(0, 8).join(', ')}].`
      )
      continue
    }

    const shotId = `sh_${String(i + 1).padStart(4, '0')}`
    const effects: CreativeToolRecommendation[] = sel.recommendedEffects.map((fx) => ({
      toolId: fx.toolId,
      params: { ...fx.params },
      rationale: fx.rationale
    }))

    shotSelections.push({
      shotId,
      assetId: cand.assetId,
      sceneId: cand.sceneId,
      sourceStartUs: cand.sourceStartUs,
      sourceEndUs: cand.sourceEndUs,
      role: sel.role,
      playbackRate: sel.playbackRate,
      rationale: sel.rationale,
      evidenceRefs: [cand.candidateId, ...(cand.momentId ? [cand.momentId] : [])],
      recommendedEffects: effects,
      requestedCapabilities: [...(sel.requestedCapabilities ?? [])],
      confidence: selection.confidence,
      momentId: cand.momentId,
      originalSceneStartUs: cand.originalSceneStartUs,
      originalSceneEndUs: cand.originalSceneEndUs,
      trimReason: cand.trimReason,
      momentEvidence: [...cand.evidenceSignals]
    })
  }

  if (shotSelections.length === 0) {
    errors.push('No valid candidate selections remained after materialization.')
  }

  // Rule 1: Reject overlapping source intervals from the same asset within one edit.
  const shotsByAsset = new Map<string, CreativeShotSelection[]>()
  for (const shot of shotSelections) {
    const list = shotsByAsset.get(shot.assetId) ?? []
    list.push(shot)
    shotsByAsset.set(shot.assetId, list)
  }
  for (const [assetId, list] of shotsByAsset.entries()) {
    const sorted = [...list].sort((a, b) => a.sourceStartUs - b.sourceStartUs || a.sourceEndUs - b.sourceEndUs)
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!
      const curr = sorted[i]!
      const overlapUs = Math.min(prev.sourceEndUs, curr.sourceEndUs) - Math.max(prev.sourceStartUs, curr.sourceStartUs)
      if (overlapUs > 0) {
        errors.push(
          `Overlapping source ranges on asset "${assetId}": ${prev.shotId} (${(prev.sourceStartUs / 1e6).toFixed(2)}-${(prev.sourceEndUs / 1e6).toFixed(2)}s) overlaps ${curr.shotId} (${(curr.sourceStartUs / 1e6).toFixed(2)}-${(curr.sourceEndUs / 1e6).toFixed(2)}s) by ${(overlapUs / 1e6).toFixed(2)}s. Select non-overlapping candidates.`
        )
      }
    }
  }

  // Rule 4: For gym_vlog and workout_montage, exercise footage must make up >50% of edit duration when it exists.
  if (
    shotSelections.length > 0 &&
    EXERCISE_FORMATS_REQUIRING_MAJORITY.has(catalog.formatProfile.id) &&
    hasAnyExerciseCandidate
  ) {
    let totalEffUs = 0
    let exerciseEffUs = 0
    for (const sel of selection.selections) {
      const cand = catalog.byId.get(sel.candidateId)
      if (!cand) continue
      const eff = Math.round(cand.durationUs / sel.playbackRate)
      totalEffUs += eff
      if (cand.isExercise) exerciseEffUs += eff
    }
    const ratio = totalEffUs > 0 ? exerciseEffUs / totalEffUs : 0
    if (ratio <= 0.5) {
      const suggested = (exerciseCatalogIds.length > 0
        ? exerciseCatalogIds
        : catalog.candidates.filter((c) => c.isExercise).map((c) => c.candidateId)
      ).slice(0, 8)
      errors.push(
        `Format "${catalog.formatProfile.id}" requires exercise footage to make up more than 50% of edit duration when available, but selected exercise shots are only ${Math.round(ratio * 100)}%. Include more exercise candidates from [${suggested.join(', ')}].`
      )
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors: Array.from(new Set(errors)) }
  }

  // Rule 5: model-written warnings are never shown; they can echo prompt rules or internal IDs.
  // User-facing notes are derived only from what was actually selected.
  const includedAssetIds = new Set(shotSelections.map((s) => s.assetId))
  const unusedFiles = new Map(
    catalog.candidates
      .filter((c) => !includedAssetIds.has(c.assetId))
      .map((c) => [c.assetId, c.assetFileName])
  )
  const codeWarnings = Array.from(unusedFiles.values())
    .slice(0, 15)
    .map((fileName) => `No shot was used from "${fileName}".`)

  if (roleCorrections.length > 0) {
    codeWarnings.push(`Normalized story labels (${roleCorrections.slice(0, 8).join(', ')}${roleCorrections.length > 8 ? ` and ${roleCorrections.length - 8} more` : ''}). Original AI-selected shots, order, timing and effects were preserved.`)
  }

  // Materialize optional grounded textSuggestions anchored to exact compiled shot timeline offsets.
  const materializedText: CreativeTextSuggestion[] = []
  const rawText = selection.textSuggestions ?? []
  if (rawText.length > 0 && shotSelections.length > 0) {
    const shotTimelineStarts: number[] = []
    let cursorUs = 0
    for (const timing of computeShotTimings(shotSelections).shots) {
      cursorUs -= timing.overlapInUs
      shotTimelineStarts.push(cursorUs)
      cursorUs += timing.rawDurationUs
    }
    for (let i = 0; i < rawText.length; i += 1) {
      const ts = rawText[i]!
      if (ts.selectionIndex < 0 || ts.selectionIndex >= shotSelections.length) continue
      const targetShot = shotSelections[ts.selectionIndex]!
      const startUs = shotTimelineStarts[ts.selectionIndex]!
      const shotDurUs = Math.max(
        1,
        Math.round((targetShot.sourceEndUs - targetShot.sourceStartUs) / targetShot.playbackRate)
      )
      materializedText.push({
        textId: `txt_${String(i + 1).padStart(4, '0')}`,
        startUs,
        endUs: startUs + Math.min(shotDurUs, 4_000_000),
        kind: ts.kind,
        text: ts.text,
        rationale: ts.rationale
      })
    }
  }

  const aiPlanOutput: AiCreativePlanOutput = {
    selectedFormatId: catalog.formatProfile.id,
    planTitle: selection.planTitle,
    creativeConcept: selection.creativeConcept,
    intendedAudience: selection.intendedAudience,
    emotionalTone: selection.emotionalTone,
    openingHook: selection.openingHook,
    pacingStrategy: selection.pacingStrategy,
    audioStrategy: selection.audioStrategy,
    rationale: selection.rationale,
    confidence: selection.confidence,
    shotSelections,
    textSuggestions: materializedText,
    requestedUnsupportedCapabilities: [...(selection.requestedUnsupportedCapabilities ?? [])],
    warnings: codeWarnings
  }

  // Run the FULL authoritative M19.9 / M19.10 / M19.11 semantic validator unchanged!
  const sem = validateCreativeEditPlanSemantics(aiPlanOutput, {
    project,
    understanding,
    activityCurvesByAssetId: params.activityCurvesByAssetId,
    silenceIntervalsByAssetId: params.silenceIntervalsByAssetId
  })
  if (!sem.valid) {
    return { ok: false, errors: sem.errors }
  }

  return {
    ok: true,
    aiPlanOutput,
    estimatedOutputDurationUs: estimateCreativePlanDurationUs(shotSelections),
    unsupportedCapabilityWarnings: sanitizeUserFacingWarnings(sem.unsupportedCapabilityWarnings),
    warnings: sanitizeUserFacingWarnings(sem.warnings)
  }
}
