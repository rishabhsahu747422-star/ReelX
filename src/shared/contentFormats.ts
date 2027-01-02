import { z } from 'zod'
import { RegisteredToolIdSchema } from './editingTools'

/**
 * Extensible, strictly validated Content Format Registry (M19.4).
 *
 * Design guarantees:
 * - Purely data-driven: NO gym-specific conditionals live inside generic planning or compiling logic.
 * - Future non-fitness categories (travel, gaming, cooking, tech reviews, etc.) can be registered
 *   at runtime via `createContentFormatRegistry()` / `registerContentFormat()` without changing
 *   planner or compiler code.
 */

export const AUDIO_STRATEGIES = ['music_first', 'speech_first', 'ambient'] as const
export type AudioStrategy = (typeof AUDIO_STRATEGIES)[number]
export const AudioStrategySchema = z.enum(AUDIO_STRATEGIES)

export const BEAT_SYNC_PREFERENCES = ['strong', 'moderate', 'none'] as const
export type BeatSyncPreference = (typeof BEAT_SYNC_PREFERENCES)[number]
export const BeatSyncPreferenceSchema = z.enum(BEAT_SYNC_PREFERENCES)

export const TYPOGRAPHY_REQUIREMENTS = ['required', 'optional', 'none'] as const
export type TypographyRequirement = (typeof TYPOGRAPHY_REQUIREMENTS)[number]
export const TypographyRequirementSchema = z.enum(TYPOGRAPHY_REQUIREMENTS)

export const ASPECT_RATIO_PREFERENCES = ['9:16', '16:9', '1:1', '4:5', 'source'] as const
export type AspectRatioPreference = (typeof ASPECT_RATIO_PREFERENCES)[number]
export const AspectRatioPreferenceSchema = z.enum(ASPECT_RATIO_PREFERENCES)

export const INITIAL_FITNESS_FORMAT_IDS = [
  'gym_vlog',
  'physique_flex',
  'motivational_quote',
  'workout_montage',
  'transformation',
  'fitness_educational',
  'custom'
] as const
export type InitialFitnessFormatId = (typeof INITIAL_FITNESS_FORMAT_IDS)[number]

const FormatIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'Format ID must be lower_snake_case.')

export const ContentFormatProfileSchema = z
  .object({
    id: FormatIdSchema,
    category: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(400),
    suitableFootage: z.array(z.string().trim().min(1).max(160)).min(1).max(12),
    preferredPacing: z
      .object({
        minShotUs: z.number().int().positive(),
        maxShotUs: z.number().int().positive(),
        targetShotUs: z.number().int().positive(),
        rhythmLabel: z.enum(['fast', 'medium', 'slow', 'variable'])
      })
      .strict()
      .refine(
        (p) => p.minShotUs <= p.targetShotUs && p.targetShotUs <= p.maxShotUs,
        'preferredPacing must satisfy minShotUs <= targetShotUs <= maxShotUs.'
      ),
    hookStrategy: z.string().trim().min(1).max(300),
    storytellingStrategy: z.string().trim().min(1).max(400),
    aspectRatioPreference: AspectRatioPreferenceSchema,
    audioStrategy: AudioStrategySchema,
    beatSyncPreference: BeatSyncPreferenceSchema,
    typography: z
      .object({
        requirement: TypographyRequirementSchema,
        styleHint: z.string().trim().max(200).nullable()
      })
      .strict(),
    preferredToolIds: z.array(RegisteredToolIdSchema).max(16),
    guidance: z.string().trim().min(1).max(600)
  })
  .strict()

export type ContentFormatProfile = z.infer<typeof ContentFormatProfileSchema>

export const BUILTIN_CONTENT_FORMATS: readonly ContentFormatProfile[] = [
  {
    id: 'gym_vlog',
    category: 'fitness',
    label: 'Gym Vlog',
    description:
      'Narrative day-in-the-gym edit blending camera-facing speech with workout B-roll and environment shots.',
    suitableFootage: [
      'camera-facing speech or talking clips',
      'walking or preparation footage',
      'workout sets mixed with rest moments'
    ],
    preferredPacing: {
      minShotUs: 1_500_000,
      maxShotUs: 12_000_000,
      targetShotUs: 4_500_000,
      rhythmLabel: 'variable'
    },
    hookStrategy: 'Open with the most engaging spoken line or a striking workout teaser clip.',
    storytellingStrategy:
      'Establish context, alternate spoken progression with crisp workout cutaways, and end on a concise wrap-up.',
    aspectRatioPreference: '16:9',
    audioStrategy: 'speech_first',
    beatSyncPreference: 'none',
    typography: {
      requirement: 'optional',
      styleHint: 'Clean lower-third titles or concise captions for key spoken points.'
    },
    preferredToolIds: ['audio.gain', 'audio.fade', 'color.basic'],
    guidance:
      'Prioritize intelligible speech segments, trim dead pauses and repetitive rest footage, and maintain natural conversational pacing.'
  },
  {
    id: 'physique_flex',
    category: 'fitness',
    label: 'Physique / Flex Edit',
    description:
      'High-impact visual showcase highlighting physique posing, lighting, and confident silhouettes.',
    suitableFootage: [
      'mirror or stage physique posing',
      'well-lit medium or close-up shots',
      'controlled slow poses with clean framing'
    ],
    preferredPacing: {
      minShotUs: 800_000,
      maxShotUs: 4_500_000,
      targetShotUs: 2_000_000,
      rhythmLabel: 'medium'
    },
    hookStrategy: 'Open immediately on the sharpest, best-lit hero pose or dramatic reveal.',
    storytellingStrategy:
      'Sequence from establishing silhouette to strongest angles and close-up muscle details.',
    aspectRatioPreference: '9:16',
    audioStrategy: 'music_first',
    beatSyncPreference: 'strong',
    typography: {
      requirement: 'optional',
      styleHint: 'Minimal bold title only if it enhances the opening beat.'
    },
    preferredToolIds: ['color.basic', 'transform.opacity', 'audio.fade'],
    guidance:
      'Favor sharp, well-exposed shots with minimal motion blur. Avoid shaky, dark, or repetitive identical angles.'
  },
  {
    id: 'motivational_quote',
    category: 'fitness',
    label: 'Motivational Quote Edit',
    description:
      'Atmospheric physique or focused training visuals paired with a concise motivational quote.',
    suitableFootage: [
      'calm or intense posing shots',
      'focused preparation or heavy lift moments',
      'moody or high-contrast wide/medium gym shots'
    ],
    preferredPacing: {
      minShotUs: 1_500_000,
      maxShotUs: 6_000_000,
      targetShotUs: 3_000_000,
      rhythmLabel: 'slow'
    },
    hookStrategy: 'Open with a brooding preparation shot and a strong first line of text.',
    storytellingStrategy:
      'Build tension across 2–4 deliberate visual beats culminating in a peak pose or lift.',
    aspectRatioPreference: '9:16',
    audioStrategy: 'music_first',
    beatSyncPreference: 'moderate',
    typography: {
      requirement: 'required',
      styleHint: 'Short high-contrast centered quote lines timed across shot holds.'
    },
    preferredToolIds: ['color.basic', 'transform.opacity', 'audio.fade'],
    guidance:
      'Leave breathing room in shot durations so suggested quote lines remain readable as UTF-8 text overlays.'
  },
  {
    id: 'workout_montage',
    category: 'fitness',
    label: 'Workout Montage',
    description:
      'Energetic fast-cut montage showcasing peak effort, exercises, and exercise equipment.',
    suitableFootage: [
      'multiple workout exercises or sets',
      'equipment close-ups and dynamic motion',
      'high-energy gym environment footage'
    ],
    preferredPacing: {
      minShotUs: 600_000,
      maxShotUs: 3_500_000,
      targetShotUs: 1_400_000,
      rhythmLabel: 'fast'
    },
    hookStrategy: 'Start with a high-energy movement peak or equipment impact detail.',
    storytellingStrategy:
      'Alternate wide/medium lifts with detail shots to keep visual momentum high without repeating angles.',
    aspectRatioPreference: '9:16',
    audioStrategy: 'music_first',
    beatSyncPreference: 'strong',
    typography: {
      requirement: 'none',
      styleHint: null
    },
    preferredToolIds: ['color.basic', 'audio.gain', 'audio.fade'],
    guidance:
      'Cut dead setup time and rest periods aggressively. Group diverse exercises and favor rhythmic cuts when beat confidence is high.'
  },
  {
    id: 'transformation',
    category: 'fitness',
    label: 'Transformation Edit',
    description:
      'Before-and-after narrative contrasting earlier/starting clips against stronger peak footage.',
    suitableFootage: [
      'multiple clips spanning distinct moments or angles',
      'posing or check-in clips with clear visual contrast',
      'optional spoken reflection or milestone dates'
    ],
    preferredPacing: {
      minShotUs: 1_200_000,
      maxShotUs: 5_000_000,
      targetShotUs: 2_500_000,
      rhythmLabel: 'variable'
    },
    hookStrategy: 'Establish the starting state or teaser flash before revealing the contrast.',
    storytellingStrategy:
      'Structure into setup/before phase, brief effort bridge, and confident reveal/after shots.',
    aspectRatioPreference: '9:16',
    audioStrategy: 'music_first',
    beatSyncPreference: 'strong',
    typography: {
      requirement: 'optional',
      styleHint: 'Simple milestone markers (only suggest if supported by user instructions).'
    },
    preferredToolIds: ['color.basic', 'transform.opacity', 'audio.fade'],
    guidance:
      'Never invent timeline dates or before/after claims not grounded in footage or user instructions. Flag unsupported transitions clearly.'
  },
  {
    id: 'fitness_educational',
    category: 'fitness',
    label: 'Fitness Educational',
    description:
      'Clear instructional breakdown prioritizing coherent speech, demonstrations, and visual clarity.',
    suitableFootage: [
      'camera-facing speech explaining technique',
      'steady wide or medium exercise demonstrations',
      'clean close-up form cues'
    ],
    preferredPacing: {
      minShotUs: 2_000_000,
      maxShotUs: 15_000_000,
      targetShotUs: 6_000_000,
      rhythmLabel: 'slow'
    },
    hookStrategy: 'Lead with the core question, takeaway, or clear demonstration framing.',
    storytellingStrategy:
      'Present explanation sequentially, pairing each spoken cue with matching clear demonstration footage.',
    aspectRatioPreference: '16:9',
    audioStrategy: 'speech_first',
    beatSyncPreference: 'none',
    typography: {
      requirement: 'optional',
      styleHint: 'Concise instructional callouts or key form cues.'
    },
    preferredToolIds: ['audio.gain', 'audio.fade', 'color.basic'],
    guidance:
      'Preserve sharp, unobstructed form demonstrations and intelligible audio. Trim silence gaps and false starts without rushing explanations.'
  },
  {
    id: 'speech_story',
    category: 'general',
    label: 'Speech & Story',
    description: 'Content-first talking-head, Vlog, educational and storytelling edit with complete spoken thoughts and relevant cutaways.',
    suitableFootage: ['transcribed dialogue', 'interviews and narration', 'contextual visual cutaways'],
    preferredPacing: { minShotUs: 800_000, maxShotUs: 15_000_000, targetShotUs: 5_000_000, rhythmLabel: 'variable' },
    hookStrategy: 'Start with a compelling complete spoken thought, not a generic introduction or unrelated establishing shot.',
    storytellingStrategy: 'Preserve the order of the source dialogue and complete ideas; use relevant visual moments sparingly to support the spoken narrative.',
    aspectRatioPreference: 'source',
    audioStrategy: 'speech_first',
    beatSyncPreference: 'none',
    typography: { requirement: 'optional', styleHint: 'Real transcript-backed captions, no generic invented titles.' },
    preferredToolIds: ['audio.gain', 'audio.fade', 'color.basic'],
    guidance: 'Keep dialogue natural, trim dead pauses where supported, avoid cutting words or crossfading spoken sentences, and do not force a gym montage.'
  },
  {
    id: 'custom',
    category: 'general',
    label: 'Custom Format',
    description:
      'Flexible user-directed editing profile for any content category or creative direction.',
    suitableFootage: ['any video, audio, or image footage grounded in analysis'],
    preferredPacing: {
      minShotUs: 700_000,
      maxShotUs: 15_000_000,
      targetShotUs: 3_000_000,
      rhythmLabel: 'variable'
    },
    hookStrategy: 'Follow the strongest evidence-backed opening moment matching user instructions.',
    storytellingStrategy:
      'Organize clips into a clear opening, body, and closing arc derived from footage and user goals.',
    aspectRatioPreference: 'source',
    audioStrategy: 'ambient',
    beatSyncPreference: 'moderate',
    typography: {
      requirement: 'optional',
      styleHint: 'Use only when aligned with user instructions.'
    },
    preferredToolIds: ['audio.gain', 'audio.fade', 'color.basic', 'transform.opacity'],
    guidance:
      'Prioritize user instructions strictly while keeping all asset references, timestamps, and tool parameters grounded and valid.'
  }
].map((entry) => ContentFormatProfileSchema.parse(entry))

export interface ContentFormatRegistry {
  list(): ContentFormatProfile[]
  get(formatId: string): ContentFormatProfile | undefined
  has(formatId: string): boolean
  listByCategory(category: string): ContentFormatProfile[]
  register(profile: ContentFormatProfile): ContentFormatProfile
  toPromptSummary(): Array<{
    id: string
    category: string
    label: string
    description: string
    audioStrategy: AudioStrategy
    beatSyncPreference: BeatSyncPreference
    aspectRatioPreference: AspectRatioPreference
    targetShotSec: number
    typographyRequirement: TypographyRequirement
    preferredToolIds: string[]
    suitableFootage: string[]
    guidance: string
  }>
}

/**
 * Creates a validated content format registry seeded with the built-in profiles.
 * Callers can register future non-fitness categories cleanly via `registry.register(...)`.
 */
export function createContentFormatRegistry(
  initialProfiles: readonly ContentFormatProfile[] = BUILTIN_CONTENT_FORMATS
): ContentFormatRegistry {
  const map = new Map<string, ContentFormatProfile>()
  for (const raw of initialProfiles) {
    const valid = ContentFormatProfileSchema.parse(raw)
    if (map.has(valid.id)) {
      throw new Error(`Duplicate content format id "${valid.id}".`)
    }
    map.set(valid.id, valid)
  }

  return {
    list: () => Array.from(map.values()).map((p) => structuredClone(p) as ContentFormatProfile),
    get: (formatId) => {
      const found = map.get(formatId)
      return found ? (structuredClone(found) as ContentFormatProfile) : undefined
    },
    has: (formatId) => map.has(formatId),
    listByCategory: (category) =>
      Array.from(map.values())
        .filter((p) => p.category === category)
        .map((p) => structuredClone(p) as ContentFormatProfile),
    register: (raw) => {
      const valid = ContentFormatProfileSchema.parse(raw)
      if (map.has(valid.id)) {
        throw new Error(`Content format "${valid.id}" is already registered.`)
      }
      map.set(valid.id, valid)
      return structuredClone(valid) as ContentFormatProfile
    },
    toPromptSummary: () =>
      Array.from(map.values()).map((p) => ({
        id: p.id,
        category: p.category,
        label: p.label,
        description: p.description,
        audioStrategy: p.audioStrategy,
        beatSyncPreference: p.beatSyncPreference,
        aspectRatioPreference: p.aspectRatioPreference,
        targetShotSec: Number((p.preferredPacing.targetShotUs / 1_000_000).toFixed(2)),
        typographyRequirement: p.typography.requirement,
        preferredToolIds: [...p.preferredToolIds],
        suitableFootage: [...p.suitableFootage],
        guidance: p.guidance
      }))
  }
}

export const DEFAULT_CONTENT_FORMAT_REGISTRY = createContentFormatRegistry()
