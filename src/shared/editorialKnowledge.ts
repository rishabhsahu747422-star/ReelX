import { z } from 'zod'
import type { ContentFormatProfile } from './contentFormats'
import type { CreativeShotSelection } from './creativeEditPlan'
import { getStudioInstructionMode } from './studioModes'

/** Original ReelX editorial recipes. No third-party effect code or assets. */
export const EDITORIAL_SKILLS = {
  gym_vlog: { label: 'Gym vlog', rules: 'Open with an actual payoff or meaningful spoken hook. Maintain workout chronology; skip setup and redundant reps. Use exercise cutaways only when they clarify the story. Keep natural dialogue and ambient gym sound.', grade: [1.04, 1.02, 1.02] },
  physique_flex: { label: 'Physique / flex', rules: 'Hold a stable, fully framed pose long enough to register. Alternate distinct poses or angles; preserve body framing. Build toward the strongest pose, not a walk-away. Use hard cuts or sparse purposeful blends.', grade: [1.08, 1.03, 1.01] },
  motivational_quote: { label: 'Motivational', rules: 'Build from a grounded establishing shot to visible effort and payoff. Use verified spoken or user-supplied text only. Keep text readable; hold the final image.', grade: [1.06, 0.97, 1.02] },
  workout_montage: { label: 'Workout montage', rules: 'Start with decisive movement, then show distinct exercises and angles. Cut on action and retain useful motion arcs; avoid chopping motion into repetitive fragments. Reserve transitions for meaningful changes.', grade: [1.07, 1.04, 1.02] },
  transformation: { label: 'Transformation', rules: 'Use evidenced before/after chronology, similar framing where possible, and an unmistakable reveal. Never manufacture progress, dates or claims. Hold the reveal.', grade: [1.04, 1.02, 1.02] },
  fitness_educational: { label: 'Fitness education', rules: 'Preserve complete explanations and demonstration order. Keep natural-speed examples and body framing. Captions must come from speech, not invented instruction. Avoid distracting transitions.', grade: [1.03, 1.01, 1.02] },
  speech_story: { label: 'Talking head / story', rules: 'Lead with a complete compelling thought, then retain context, development and payoff in source order. Remove dead air outside utterances, not natural pauses within sentences. Use restrained cuts, accurate captions and natural-speed speech.', grade: [1.03, 1.01, 1.02] },
  custom: { label: 'General / custom', rules: 'Follow the explicit creative brief. Establish subject and intent immediately, choose distinct useful moments, vary rhythm purposefully and finish on a clean resolved image. Do not add unsupported effects or invented captions.', grade: [1.03, 1.02, 1.01] }
} as const

export const REFERENCE_CATEGORIES = Object.keys(EDITORIAL_SKILLS) as (keyof typeof EDITORIAL_SKILLS)[]
export type ReferenceCategory = keyof typeof EDITORIAL_SKILLS
export const ReferenceCategorySchema = z.enum(REFERENCE_CATEGORIES as [ReferenceCategory, ...ReferenceCategory[]])
export const ReferenceMetricsSchema = z.object({
  category: ReferenceCategorySchema,
  durationSec: z.number().positive().max(120),
  cutCount: z.number().int().min(0).max(480),
  medianShotSec: z.number().min(0.1).max(120),
  width: z.number().int().positive().max(16384),
  height: z.number().int().positive().max(16384),
  hasAudio: z.boolean()
}).strict()
export type ReferenceMetrics = z.infer<typeof ReferenceMetricsSchema>
export interface ReferenceStatus {
  directory: string
  initialized: boolean
  counts: Record<ReferenceCategory, number>
  indexed: number
  running: boolean
  processed: number
  total: number
  failed: number
  skipped: number
  updatedAt: string | null
}

export function referenceCategory(format: string): ReferenceCategory {
  return REFERENCE_CATEGORIES.find(id => id === format) ?? 'custom'
}
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
export function makeEditorialBrief(profile: ContentFormatProfile, refs: readonly ReferenceMetrics[] = [], instructions = '') {
  const category = referenceCategory(profile.id)
  const skill = EDITORIAL_SKILLS[category]
  const matching = refs.filter(r => r.category === category && r.cutCount >= 2)
  const observed = median(matching.map(r => r.medianShotSec))
  // References are advisory; existing candidate bounds, speech and user duration win.
  const speechFirst = profile.audioStrategy === 'speech_first' || getStudioInstructionMode(instructions) === 'quick'
  const target = profile.preferredPacing.targetShotUs
  const pace = !speechFirst && observed > 0
    ? Math.round(Math.max(profile.preferredPacing.minShotUs, Math.min(profile.preferredPacing.maxShotUs, target * 0.6 + observed * 1e6 * 0.4)))
    : target
  const reference = matching.length > 0
    ? ` Style evidence: ${matching.length} analyzed matching reference video(s), median detected shot length ${observed.toFixed(2)}s. Approximate pacing only; never copy reference content. ${speechFirst ? 'Do not shorten complete speech to match this pace.' : 'Use as a pacing hint, not a requirement.'}`
    : ''
  return { text: `REELX EDITORIAL SKILL: ${skill.label}. ${skill.rules}${reference} Explicit user instructions and candidate safety take priority.`, targetShotUs: pace, referenceCount: matching.length }
}

/** Mild, consistent finishing fallback; user choice and authored effects win. */
export function finishSkillShots(shots: CreativeShotSelection[], formatId: string, instructions: string): CreativeShotSelection[] {
  if (!getStudioInstructionMode(instructions)) return shots
  const [appPart, user = ''] = instructions.split('\nUser instructions: ')
  const enabled = appPart?.split('\n').includes('Apply appropriate supported color correction or grading.')
  const optedOut = /\b(?:no|without|disable|avoid|remove|skip)\s+(?:any\s+)?(?:color|colour|grading|filters?|effects?)\b|\b(?:preserve|keep)\s+(?:the\s+)?(?:original|natural|source)\s+(?:color|colour|look)s?\b/i.test(user)
  const [contrast, saturation, gamma] = EDITORIAL_SKILLS[referenceCategory(formatId)].grade
  const explicitLook = /\b(?:color|colour|grad(?:e|ing)|cinematic|monochrome|black and white|grayscale|greyscale|vintage|sepia|saturat\w*|contrast|brightness|warm|cool|dark|bright|vibrant|desaturat\w*|lut|filter)\b/i.test(user)
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
  return shots.map(shot => {
    const seen = new Set<string>()
    const effects = shot.recommendedEffects.filter(fx => {
      if (!fx.toolId.startsWith('color.')) return true
      if (optedOut || (!enabled && !explicitLook) || seen.has(fx.toolId)) return false
      seen.add(fx.toolId)
      return true
    }).map(fx => {
      // Keep AI-selected default looks restrained. Explicit user looks are
      // not clamped here (registry validation still applies).
      if (explicitLook) return fx
      if (fx.toolId === 'color.basic') return { ...fx, params: {
        brightness: clamp(fx.params.brightness ?? 0, -0.06, 0.06),
        contrast: clamp(fx.params.contrast ?? contrast, 0.92, 1.14),
        saturation: clamp(fx.params.saturation ?? saturation, 0.88, 1.18),
        gamma: clamp(fx.params.gamma ?? gamma, 0.90, 1.12)
      } }
      if (fx.toolId === 'color.grade') return { ...fx, params: {
        temperature: clamp(fx.params.temperature ?? 0, -0.12, 0.12),
        tint: clamp(fx.params.tint ?? 0, -0.1, 0.1),
        vignette: clamp(fx.params.vignette ?? 0, 0, 0.12),
        sharpen: clamp(fx.params.sharpen ?? 0, 0, 0.15)
      } }
      return fx
    })
    if (!enabled || optedOut || explicitLook || effects.length >= 6 || effects.some(fx => fx.toolId.startsWith('color.'))) return { ...shot, recommendedEffects: effects }
    return { ...shot, recommendedEffects: [...effects, { toolId: 'color.basic', params: { brightness: 0, contrast, saturation, gamma }, rationale: 'Restrained ReelX format finishing for consistent visual tone.' }] }
  })
}

export function reviewSkillShots(shots: readonly CreativeShotSelection[], instructions: string): string[] {
  if (!getStudioInstructionMode(instructions)) return []
  const warnings: string[] = []
  const duration = shots.map(s => (s.sourceEndUs - s.sourceStartUs) / s.playbackRate)
  if (shots.length >= 4 && duration.filter(s => s < 400_000).length / shots.length > 0.25) warnings.push('Editorial review: many shots are shorter than 0.4 seconds. Check that the action remains readable.')
  const fades = shots.filter(s => s.recommendedEffects.some(f => f.toolId === 'transition.fade')).length
  if (shots.length >= 4 && fades / shots.length > 0.65) warnings.push('Editorial review: transitions are used on most shots. Review whether simpler cuts would improve pacing.')
  return warnings
}
