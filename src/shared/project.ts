import { z } from 'zod'

/**
 * Canonical ReelX project data model (SRS §7.1–7.6).
 *
 * Conventions:
 * - Timeline and source positions are integer microseconds (`Us` suffix).
 * - Frame rates are rational integers (`fpsNumerator` / `fpsDenominator`).
 * - Every saved project document carries an explicit `schemaVersion`.
 */

export const PROJECT_SCHEMA_VERSION = 1 as const
export const PROJECT_FILE_EXTENSION = '.reelx.json' as const
export const MAX_PROJECT_FILE_BYTES = 50 * 1024 * 1024 // 50 MB safety limit
export const MAX_RECENT_PROJECTS = 15

export const ALLOWED_AUDIO_SAMPLE_RATES = [8000, 16000, 22050, 32000, 44100, 48000, 96000] as const

export const ProjectSettingsSchema = z
  .object({
    width: z.number().int().min(16).max(7680),
    height: z.number().int().min(16).max(4320),
    fpsNumerator: z.number().int().positive().max(240000),
    fpsDenominator: z.number().int().positive().max(10000),
    audioSampleRate: z
      .number()
      .int()
      .refine((value) => (ALLOWED_AUDIO_SAMPLE_RATES as readonly number[]).includes(value), {
        message: 'Unsupported audio sample rate.'
      })
  })
  .strict()

export const MediaAssetSchema = z
  .object({
    id: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
    mediaType: z.enum(['video', 'audio', 'image']),
    durationUs: z.number().int().nonnegative(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    fpsNumerator: z.number().int().positive().optional(),
    fpsDenominator: z.number().int().positive().optional(),
    videoCodec: z.string().min(1).max(128).optional(),
    audioCodec: z.string().min(1).max(128).optional(),
    containerFormat: z.string().min(1).max(128).optional(),
    audioChannels: z.number().int().positive().max(32).optional(),
    audioSampleRate: z.number().int().positive().optional(),
    fileSizeBytes: z.number().int().nonnegative().optional()
  })
  .strict()

export const TimelineClipSchema = z
  .object({
    id: z.string().min(1).max(128),
    assetId: z.string().min(1).max(128),
    timelineStartUs: z.number().int().nonnegative(),
    sourceStartUs: z.number().int().nonnegative(),
    sourceEndUs: z.number().int().positive(),
    playbackRate: z.number().finite().positive().max(16)
  })
  .strict()
  .refine((clip) => clip.sourceEndUs > clip.sourceStartUs, {
    message: 'Clip sourceEndUs must be greater than sourceStartUs.',
    path: ['sourceEndUs']
  })

export const TrackSchema = z
  .object({
    id: z.string().min(1).max(128),
    type: z.enum(['video', 'audio']),
    name: z.string().min(1).max(120),
    order: z.number().int().nonnegative(),
    muted: z.boolean(),
    hidden: z.boolean(),
    clips: z.array(TimelineClipSchema)
  })
  .strict()

export const ProjectNameSchema = z
  .string()
  .trim()
  .min(1, 'Project name is required.')
  .max(100, 'Project name must be 100 characters or fewer.')

export const ProjectSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: ProjectNameSchema,
    schemaVersion: z.literal(PROJECT_SCHEMA_VERSION),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    settings: ProjectSettingsSchema,
    assets: z.array(MediaAssetSchema),
    tracks: z.array(TrackSchema)
  })
  .strict()
  .superRefine((project, ctx) => {
    const assetIds = new Set<string>()
    for (let i = 0; i < project.assets.length; i += 1) {
      const asset = project.assets[i]
      if (!asset) continue
      if (assetIds.has(asset.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate asset id "${asset.id}".`,
          path: ['assets', i, 'id']
        })
      }
      assetIds.add(asset.id)
    }

    const trackIds = new Set<string>()
    const clipIds = new Set<string>()

    for (let t = 0; t < project.tracks.length; t += 1) {
      const track = project.tracks[t]
      if (!track) continue
      if (trackIds.has(track.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate track id "${track.id}".`,
          path: ['tracks', t, 'id']
        })
      }
      trackIds.add(track.id)

      for (let c = 0; c < track.clips.length; c += 1) {
        const clip = track.clips[c]
        if (!clip) continue
        if (clipIds.has(clip.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate clip id "${clip.id}".`,
            path: ['tracks', t, 'clips', c, 'id']
          })
        }
        clipIds.add(clip.id)

        if (!assetIds.has(clip.assetId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Clip "${clip.id}" references missing asset "${clip.assetId}".`,
            path: ['tracks', t, 'clips', c, 'assetId']
          })
        }
      }
    }
  })

export const RecentProjectEntrySchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(100),
    filePath: z.string().min(1).max(4096),
    lastOpenedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    exists: z.boolean()
  })
  .strict()

export const StoredRecentProjectSchema = RecentProjectEntrySchema.omit({ exists: true })

export const RecentProjectsFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    entries: z.array(StoredRecentProjectSchema).max(MAX_RECENT_PROJECTS)
  })
  .strict()

export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>
export type MediaAsset = z.infer<typeof MediaAssetSchema>
export type TimelineClip = z.infer<typeof TimelineClipSchema>
export type Track = z.infer<typeof TrackSchema>
export type Project = z.infer<typeof ProjectSchema>
export type RecentProjectEntry = z.infer<typeof RecentProjectEntrySchema>
export type StoredRecentProject = z.infer<typeof StoredRecentProjectSchema>

export interface ProjectPreset {
  id: string
  label: string
  description: string
  settings: ProjectSettings
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  width: 1920,
  height: 1080,
  fpsNumerator: 30,
  fpsDenominator: 1,
  audioSampleRate: 48000
}

export const PROJECT_PRESETS: readonly ProjectPreset[] = [
  {
    id: '1080p-30',
    label: '1080p · 30 fps',
    description: 'Standard HD landscape (1920×1080)',
    settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 }
  },
  {
    id: '1080p-2997',
    label: '1080p · 29.97 fps',
    description: 'Broadcast NTSC landscape (30000/1001)',
    settings: {
      width: 1920,
      height: 1080,
      fpsNumerator: 30000,
      fpsDenominator: 1001,
      audioSampleRate: 48000
    }
  },
  {
    id: '1080p-60',
    label: '1080p · 60 fps',
    description: 'High-motion HD landscape (1920×1080)',
    settings: { width: 1920, height: 1080, fpsNumerator: 60, fpsDenominator: 1, audioSampleRate: 48000 }
  },
  {
    id: '720p-30',
    label: '720p · 30 fps',
    description: 'Lightweight HD landscape (1280×720)',
    settings: { width: 1280, height: 720, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 }
  },
  {
    id: 'vertical-1080-30',
    label: 'Vertical 1080×1920 · 30 fps',
    description: 'Short-form 9:16 portrait',
    settings: { width: 1080, height: 1920, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 }
  }
]

/**
 * Formats a rational frame rate into a concise user-facing label (e.g. "29.97 fps", "30 fps").
 */
export function formatFrameRate(numerator: number, denominator: number): string {
  const value = numerator / denominator
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '')
  return `${rounded} fps`
}

/**
 * Computes a deterministic JSON snapshot for dirty/unsaved-changes detection.
 */
export function computeProjectSnapshot(project: Project): string {
  return JSON.stringify({
    name: project.name,
    schemaVersion: project.schemaVersion,
    settings: project.settings,
    assets: project.assets,
    tracks: project.tracks
  })
}

/**
 * Builds a canonical empty ReelX project document using caller-provided ID generator.
 * Keeping ID generation injected allows pure unit tests and main-process nanoid ownership.
 */
export function buildNewProjectDocument(params: {
  name: string
  settings: ProjectSettings
  generateId: () => string
  nowIso?: string
}): Project {
  const timestamp = params.nowIso ?? new Date().toISOString()
  const project: Project = {
    id: params.generateId(),
    name: params.name.trim(),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
    settings: params.settings,
    assets: [],
    tracks: [
      {
        id: params.generateId(),
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: []
      },
      {
        id: params.generateId(),
        type: 'audio',
        name: 'Audio 1',
        order: 1,
        muted: false,
        hidden: false,
        clips: []
      }
    ]
  }
  return ProjectSchema.parse(project)
}
