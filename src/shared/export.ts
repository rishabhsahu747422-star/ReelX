import { z } from 'zod'
import { ALLOWED_AUDIO_SAMPLE_RATES, type MediaAsset, type Project } from './project'
import type { ClipEffectInstance, EditingFilterCapabilities } from './editingTools'
import {
  compileFfmpegAudioFilters,
  compileFfmpegTransformChain,
  compileFfmpegVideoFilters,
  getClipCrossfadeTransition,
  getEffectiveSpeedRampMultiplier
} from './effectStack'
import { escapeAssFilterPath, type TextOverlay } from './textOverlays'
import { hasAudioStream } from './media'
import { getClipTimelineDurationUs, getClipTimelineEndUs, getProjectTimelineDurationUs } from './timeline'
import { evaluateTimelineAtTime, mapTimelineToSourceTimeUs } from './timelinePlayback'

/**
 * Pure render-plan compiler & FFmpeg filtergraph generator (SRS §4.5, §6.5, M7).
 *
 * Export semantics match M6 playback deterministically:
 * - Video tracks are evaluated in ascending `track.order` (lower = top-most layer).
 * - Hidden video tracks are skipped.
 * - On overlap, the winning visual segment (top-most visible track, latest start clip)
 *   is rendered onto a black project canvas preserving exact aspect ratio (letterbox/pillarbox).
 * - Gaps become solid black frames with exact duration (never truncated by `-shortest`).
 * - Audio mixes all active unmuted audio-track clips PLUS each winning visual video clip's
 *   embedded audio stream at unity gain (`amix ... normalize=0`) with `alimiter` safety.
 * - Alpha/blend compositing across multiple simultaneous video layers is outside Phase 1 scope.
 */

export const EXPORT_RESOLUTION_PROFILES = ['project', '1080p', '720p'] as const
export const EXPORT_FPS_PROFILES = ['project', '30', '60'] as const
export const EXPORT_QUALITY_PRESETS = ['fast', 'balanced', 'high'] as const
export const EXPORT_AUDIO_BITRATES_KBPS = [128, 192, 256, 320] as const

export const ExportSettingsSchema = z
  .object({
    outputPath: z
      .string()
      .trim()
      .min(1, 'Output path is required.')
      .max(4096)
      .refine((v) => !v.includes('\0'), { message: 'Output path must not contain null bytes.' })
      .refine((v) => v.toLowerCase().endsWith('.mp4'), {
        message: 'Output file must have an .mp4 extension.'
      }),
    width: z.number().int().min(16).max(7680).refine((v) => v % 2 === 0, {
      message: 'Output width must be an even integer for yuv420p H.264.'
    }),
    height: z.number().int().min(16).max(4320).refine((v) => v % 2 === 0, {
      message: 'Output height must be an even integer for yuv420p H.264.'
    }),
    fpsNumerator: z.number().int().positive().max(240000),
    fpsDenominator: z.number().int().positive().max(10000),
    quality: z.enum(EXPORT_QUALITY_PRESETS),
    audioSampleRate: z
      .number()
      .int()
      .refine((value) => (ALLOWED_AUDIO_SAMPLE_RATES as readonly number[]).includes(value), {
        message: 'Unsupported audio sample rate.'
      }),
    audioBitrateKbps: z
      .number()
      .int()
      .refine((value) => (EXPORT_AUDIO_BITRATES_KBPS as readonly number[]).includes(value), {
        message: 'Unsupported audio bitrate.'
      }),
    overwriteConfirmed: z.boolean().default(false),
    normalizeLoudness: z.boolean().optional()
  })
  .strict()

export type ExportSettings = z.infer<typeof ExportSettingsSchema>
export type ExportResolutionProfile = (typeof EXPORT_RESOLUTION_PROFILES)[number]
export type ExportFpsProfile = (typeof EXPORT_FPS_PROFILES)[number]
export type ExportQualityPreset = (typeof EXPORT_QUALITY_PRESETS)[number]

export interface QualityParams {
  label: string
  description: string
  crf: number
  preset: 'veryfast' | 'medium' | 'slow'
}

export const QUALITY_PRESET_CONFIG: Readonly<Record<ExportQualityPreset, QualityParams>> = {
  fast: {
    label: 'Fast / Draft',
    description: 'Quick render, smaller file (CRF 28, veryfast)',
    crf: 28,
    preset: 'veryfast'
  },
  balanced: {
    label: 'Balanced',
    description: 'Recommended quality & speed (CRF 20, medium)',
    crf: 20,
    preset: 'medium'
  },
  high: {
    label: 'High Quality',
    description: 'Best visual fidelity, slower encode (CRF 17, slow)',
    crf: 17,
    preset: 'slow'
  }
}

export interface VisualRenderSegment {
  kind: 'gap' | 'video' | 'image'
  timelineStartUs: number
  timelineEndUs: number
  durationUs: number
  clipId?: string
  assetId?: string
  filePath?: string
  sourceStartUs?: number
  sourceEndUs?: number
  playbackRate?: number
  hasEmbeddedAudio?: boolean
  clipTimelineStartUs?: number
  clipTotalDurationUs?: number
}

export interface AudioRenderSegment {
  timelineStartUs: number
  timelineEndUs: number
  durationUs: number
  clipId: string
  assetId: string
  filePath: string
  sourceStartUs: number
  sourceEndUs: number
  playbackRate: number
  origin: 'audio-track' | 'video-embedded'
  clipTimelineStartUs?: number
  clipTotalDurationUs?: number
}

export interface RenderPlan {
  totalDurationUs: number
  outputWidth: number
  outputHeight: number
  fpsNumerator: number
  fpsDenominator: number
  audioSampleRate: number
  audioBitrateKbps: number
  crf: number
  x264Preset: 'veryfast' | 'medium' | 'slow'
  visualSegments: VisualRenderSegment[]
  audioSegments: AudioRenderSegment[]
}

/**
 * Clip-bound overlays use the canonical timeline; shift them with the rendered visual
 * segments so captions follow their source clip after export crossfades.
 */
export function mapClipBoundOverlaysForRender(
  plan: RenderPlan,
  overlays: readonly TextOverlay[],
  effects: Readonly<Record<string, readonly ClipEffectInstance[]>> = {},
  crossfadesEnabled = true
): TextOverlay[] {
  let shiftUs = 0
  const segments = plan.visualSegments.map((seg, i) => {
    const prev = plan.visualSegments[i - 1]
    const cfg = crossfadesEnabled && prev && prev.kind !== 'gap' && seg.kind !== 'gap' && seg.clipId
      ? getClipCrossfadeTransition(effects[seg.clipId], { crossfadeOnly: true }) : null
    const overlap = cfg && prev ? Math.min(cfg.durationUs, Math.floor(prev.durationUs / 2), Math.floor(seg.durationUs / 2)) : 0
    shiftUs += overlap >= 20_000 ? overlap : 0
    return { seg, shiftUs }
  })
  return overlays.flatMap((overlay) => {
    if (!overlay.clipId) return [overlay]
    return segments.flatMap(({ seg, shiftUs: shift }, i) => {
      if (seg.clipId !== overlay.clipId) return []
      let startUs = Math.max(seg.timelineStartUs, overlay.startUs) - shift
      let endUs = Math.min(seg.timelineEndUs, overlay.endUs) - shift
      // Avoid simultaneously showing two speech captions across the transition.
      if (overlay.kind === 'caption') {
        const previous = segments[i - 1]
        const next = segments[i + 1]
        if (previous) startUs = Math.max(startUs, seg.timelineStartUs - shift +
          Math.floor((shift - previous.shiftUs) / 2))
        if (next) endUs = Math.min(endUs, seg.timelineEndUs - shift -
          Math.ceil((next.shiftUs - shift) / 2))
      }
      return endUs > startUs ? [{ ...overlay, startUs, endUs }] : []
    })
  })
}

export type RenderPlanResult =
  | { ok: true; plan: RenderPlan }
  | { ok: false; code: 'EMPTY_TIMELINE' | 'MISSING_ASSET' | 'INVALID_TIMELINE'; message: string }

export function toEvenDimension(value: number): number {
  const rounded = Math.max(16, Math.round(value))
  return rounded % 2 === 0 ? rounded : rounded + 1
}

export function resolveResolutionProfile(
  profile: ExportResolutionProfile,
  projectWidth: number,
  projectHeight: number
): { width: number; height: number } {
  const isPortrait = projectHeight > projectWidth
  if (profile === '720p') {
    return isPortrait ? { width: 720, height: 1280 } : { width: 1280, height: 720 }
  }
  if (profile === '1080p') {
    return isPortrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }
  }
  return {
    width: toEvenDimension(projectWidth),
    height: toEvenDimension(projectHeight)
  }
}

export function resolveFpsProfile(
  profile: ExportFpsProfile,
  projectFpsNum: number,
  projectFpsDen: number
): { fpsNumerator: number; fpsDenominator: number } {
  if (profile === '30') return { fpsNumerator: 30, fpsDenominator: 1 }
  if (profile === '60') return { fpsNumerator: 60, fpsDenominator: 1 }
  return { fpsNumerator: projectFpsNum, fpsDenominator: projectFpsDen }
}

export function usToSecondsStr(us: number): string {
  const safe = Math.max(0, us) / 1_000_000
  return safe.toFixed(6)
}

/**
 * Builds an FFmpeg `atempo` filter chain covering arbitrary playback rates.
 * Chaining factors within [0.5, 2.0] ensures universal compatibility across FFmpeg builds.
 */
export function buildAtempoChain(playbackRate: number): string[] {
  const filters: string[] = []
  let remaining = playbackRate
  if (!Number.isFinite(remaining) || remaining <= 0 || Math.abs(remaining - 1) < 1e-4) {
    return filters
  }

  while (remaining > 2.0) {
    filters.push('atempo=2.0')
    remaining /= 2.0
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5')
    remaining /= 0.5
  }
  if (Math.abs(remaining - 1.0) >= 1e-4) {
    filters.push(`atempo=${remaining.toFixed(6)}`)
  }
  return filters
}

/**
 * Compiles the canonical ReelX project into a deterministic, non-overlapping visual
 * segment timeline plus all synchronized audio segments matching M6 semantics.
 */
export function compileRenderPlan(
  project: Pick<Project, 'tracks' | 'assets' | 'settings'>,
  settings: ExportSettings
): RenderPlanResult {
  const totalDurationUs = getProjectTimelineDurationUs(project.tracks)
  if (totalDurationUs <= 0) {
    return {
      ok: false,
      code: 'EMPTY_TIMELINE',
      message: 'Cannot export an empty timeline. Add at least one clip first.'
    }
  }

  const assetMap = new Map<string, MediaAsset>()
  for (const asset of project.assets) {
    assetMap.set(asset.id, asset)
  }

  // Collect boundary timestamps from visible video tracks for visual partitioning.
  // Audio clip boundaries must not unnecessarily slice visual video segments.
  const boundaries = new Set<number>([0, totalDurationUs])
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (!assetMap.has(clip.assetId)) {
        return {
          ok: false,
          code: 'MISSING_ASSET',
          message: `Clip "${clip.id}" references missing asset "${clip.assetId}".`
        }
      }
      if (track.type !== 'video' || track.hidden) continue
      const start = Math.max(0, clip.timelineStartUs)
      const end = Math.min(totalDurationUs, getClipTimelineEndUs(clip))
      if (end > start) {
        boundaries.add(start)
        boundaries.add(end)
      }
    }
  }

  const sortedPoints = Array.from(boundaries).sort((a, b) => a - b)
  const rawVisualSegments: VisualRenderSegment[] = []
  const audioSegments: AudioRenderSegment[] = []

  // Partition visual composition into deterministic non-overlapping segments.
  for (let i = 0; i < sortedPoints.length - 1; i += 1) {
    const startUs = sortedPoints[i]!
    const endUs = sortedPoints[i + 1]!
    const durationUs = endUs - startUs
    if (durationUs <= 0) continue

    const midpointUs = startUs + Math.floor(durationUs / 2)
    const evalSnap = evaluateTimelineAtTime(project, midpointUs)
    const visual = evalSnap.activeVisual

    if (!visual || !visual.asset) {
      rawVisualSegments.push({
        kind: 'gap',
        timelineStartUs: startUs,
        timelineEndUs: endUs,
        durationUs
      })
      continue
    }

    const { clip, asset } = visual
    const sourceStartUs = mapTimelineToSourceTimeUs(clip, startUs)
    const sourceEndUs = Math.min(
      clip.sourceEndUs,
      sourceStartUs + Math.round(durationUs * clip.playbackRate)
    )

    if (asset.mediaType === 'image') {
      rawVisualSegments.push({
        kind: 'image',
        timelineStartUs: startUs,
        timelineEndUs: endUs,
        durationUs,
        clipId: clip.id,
        assetId: asset.id,
        filePath: asset.path,
        sourceStartUs: 0,
        sourceEndUs: durationUs,
        playbackRate: 1,
        hasEmbeddedAudio: false,
        clipTimelineStartUs: clip.timelineStartUs,
        clipTotalDurationUs: getClipTimelineDurationUs(clip)
      })
    } else if (asset.mediaType === 'video') {
      const embeddedAudio = !visual.track.muted && hasAudioStream(asset)
      const clipTotalDurationUs = getClipTimelineDurationUs(clip)
      rawVisualSegments.push({
        kind: 'video',
        timelineStartUs: startUs,
        timelineEndUs: endUs,
        durationUs,
        clipId: clip.id,
        assetId: asset.id,
        filePath: asset.path,
        sourceStartUs,
        sourceEndUs: Math.max(sourceStartUs + 1, sourceEndUs),
        playbackRate: clip.playbackRate,
        hasEmbeddedAudio: embeddedAudio,
        clipTimelineStartUs: clip.timelineStartUs,
        clipTotalDurationUs
      })

      if (embeddedAudio) {
        audioSegments.push({
          timelineStartUs: startUs,
          timelineEndUs: endUs,
          durationUs,
          clipId: clip.id,
          assetId: asset.id,
          filePath: asset.path,
          sourceStartUs,
          sourceEndUs: Math.max(sourceStartUs + 1, sourceEndUs),
          playbackRate: clip.playbackRate,
          origin: 'video-embedded',
          clipTimelineStartUs: clip.timelineStartUs,
          clipTotalDurationUs
        })
      }
    }
  }

  // Merge adjacent identical gap segments to keep the filtergraph compact.
  const visualSegments: VisualRenderSegment[] = []
  for (const seg of rawVisualSegments) {
    const prev = visualSegments[visualSegments.length - 1]
    if (prev && prev.kind === 'gap' && seg.kind === 'gap') {
      prev.timelineEndUs = seg.timelineEndUs
      prev.durationUs += seg.durationUs
    } else {
      visualSegments.push(seg)
    }
  }

  // Add all unmuted audio-track clips matching M6 audio mixing semantics.
  const orderedTracks = [...project.tracks].sort((a, b) => a.order - b.order)
  for (const track of orderedTracks) {
    if (track.type !== 'audio' || track.muted) continue
    for (const clip of track.clips) {
      const asset = assetMap.get(clip.assetId)
      if (!asset) {
        return {
          ok: false,
          code: 'MISSING_ASSET',
          message: `Audio clip "${clip.id}" references missing asset "${clip.assetId}".`
        }
      }
      const startUs = Math.max(0, clip.timelineStartUs)
      const endUs = Math.min(totalDurationUs, getClipTimelineEndUs(clip))
      const durationUs = endUs - startUs
      if (durationUs <= 0) continue

      audioSegments.push({
        timelineStartUs: startUs,
        timelineEndUs: endUs,
        durationUs,
        clipId: clip.id,
        assetId: asset.id,
        filePath: asset.path,
        sourceStartUs: clip.sourceStartUs,
        sourceEndUs: clip.sourceEndUs,
        playbackRate: clip.playbackRate,
        origin: 'audio-track',
        clipTimelineStartUs: clip.timelineStartUs,
        clipTotalDurationUs: getClipTimelineDurationUs(clip)
      })
    }
  }

  const qualityCfg = QUALITY_PRESET_CONFIG[settings.quality]

  return {
    ok: true,
    plan: {
      totalDurationUs,
      outputWidth: toEvenDimension(settings.width),
      outputHeight: toEvenDimension(settings.height),
      fpsNumerator: settings.fpsNumerator,
      fpsDenominator: settings.fpsDenominator,
      audioSampleRate: settings.audioSampleRate,
      audioBitrateKbps: settings.audioBitrateKbps,
      crf: qualityCfg.crf,
      x264Preset: qualityCfg.preset,
      visualSegments,
      audioSegments
    }
  }
}

export interface BuiltFfmpegCommand {
  args: string[]
  filterComplex: string
  inputCount: number
  effectiveDurationUs: number
  encoderUsed: 'libx264' | 'h264_nvenc'
}

export interface MeasuredLoudness {
  inputI: number
  inputTp: number
  inputLra: number
  inputThresh: number
  targetOffset: number
}

export const LOUDNORM_TARGET_I = -16
export const LOUDNORM_TARGET_TP = -1.5
export const LOUDNORM_TARGET_LRA = 11
export const LOUDNORM_MIN_AUDIBLE_LUFS = -60

/**
 * Parses the trailing JSON object printed by FFmpeg `loudnorm=...:print_format=json`.
 * Returns `null` for silence/unparseable output so quiet noise floors are never boosted.
 */
export function parseLoudnormJson(stderr: string): MeasuredLoudness | null {
  const start = stderr.lastIndexOf('{')
  const end = stderr.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const raw = JSON.parse(stderr.slice(start, end + 1)) as Record<string, unknown>
    const inputI = Number(raw['input_i'])
    const inputTp = Number(raw['input_tp'])
    const inputLra = Number(raw['input_lra'])
    const inputThresh = Number(raw['input_thresh'])
    const targetOffset = Number(raw['target_offset'])
    if (
      !Number.isFinite(inputI) ||
      !Number.isFinite(inputTp) ||
      !Number.isFinite(inputLra) ||
      !Number.isFinite(inputThresh) ||
      !Number.isFinite(targetOffset)
    ) {
      return null
    }
    if (inputI < LOUDNORM_MIN_AUDIBLE_LUFS) return null
    return { inputI, inputTp, inputLra, inputThresh, targetOffset }
  } catch {
    return null
  }
}

/**
 * Builds a strictly numeric two-pass linear EBU R128 `loudnorm` filter fragment.
 * Returns `null` when measured audio is below the safe audibility floor.
 */
export function buildMeasuredLoudnormFilter(measured: MeasuredLoudness | null | undefined): string | null {
  if (!measured || !Number.isFinite(measured.inputI) || measured.inputI < LOUDNORM_MIN_AUDIBLE_LUFS) {
    return null
  }
  const fmt = (v: number, min: number, max: number) =>
    Math.max(min, Math.min(max, v)).toFixed(2)
  return (
    `loudnorm=I=${LOUDNORM_TARGET_I}:TP=${LOUDNORM_TARGET_TP}:LRA=${LOUDNORM_TARGET_LRA}:` +
    `measured_I=${fmt(measured.inputI, -70, 5)}:measured_TP=${fmt(measured.inputTp, -70, 10)}:` +
    `measured_LRA=${fmt(measured.inputLra, 0, 50)}:measured_thresh=${fmt(measured.inputThresh, -80, 0)}:` +
    `offset=${fmt(measured.targetOffset, -20, 20)}:linear=true`
  )
}

export interface BuildFfmpegArgsOptions {
  assFilePath?: string | null
  videoEncoder?: 'libx264' | 'h264_nvenc'
  measuredLoudness?: MeasuredLoudness | null
}

/**
 * Translates a validated RenderPlan into an argument array for `child_process.spawn('ffmpeg', args)`
 * with `shell: false`. Never concatenates shell strings or trusts untrusted metadata.
 *
 * When `clipEffectsByClipId` and `options` are omitted or empty for a clip, the generated filtergraph
 * is byte-for-byte identical to the baseline M7 export graph (strict no-op).
 */
export function buildFfmpegArgs(
  plan: RenderPlan,
  tempOutputPath: string,
  clipEffectsByClipId?: Readonly<Record<string, readonly ClipEffectInstance[]>>,
  availableFilters?: Partial<EditingFilterCapabilities>,
  options?: BuildFfmpegArgsOptions
): BuiltFfmpegCommand {
  const inputArgs: string[] = []
  const filterParts: string[] = []
  const videoLabels: string[] = []
  const videoSegDurationsUs: number[] = []
  const videoCrossfadesUs: number[] = []
  const videoCrossfadeAudioFlags: boolean[] = []
  const videoClipIds: (string | undefined)[] = []
  const audioLabels: string[] = []

  const w = plan.outputWidth
  const h = plan.outputHeight
  const fpsExpr = `${plan.fpsNumerator}/${plan.fpsDenominator}`
  const xfadeAllowed = !availableFilters || availableFilters.xfade !== false
  const acrossfadeAllowed = !availableFilters || availableFilters.acrossfade !== false
  const assAllowed = !availableFilters || availableFilters.ass !== false
  const videoEncoder: 'libx264' | 'h264_nvenc' = options?.videoEncoder ?? 'libx264'
  let nextInputIdx = 0

  // Map video-embedded audio input index per visual segment when sharing an input.
  const embeddedAudioInputMap = new Map<string, number>()

  // --- Visual segments ---
  for (let i = 0; i < plan.visualSegments.length; i += 1) {
    const seg = plan.visualSegments[i]!
    const segDurStr = usToSecondsStr(seg.durationUs)
    const vLabel = `v${i}`
    const clipEffects = seg.clipId ? clipEffectsByClipId?.[seg.clipId] : undefined
    const xfCfg =
      i > 0 && xfadeAllowed && seg.kind !== 'gap' && plan.visualSegments[i - 1]?.kind !== 'gap'
        ? getClipCrossfadeTransition(clipEffects, { crossfadeOnly: true })
        : null
    const prevDurUs = i > 0 ? plan.visualSegments[i - 1]!.durationUs : 0
    const overlapUs = xfCfg
      ? Math.min(xfCfg.durationUs, Math.floor(prevDurUs / 2), Math.floor(seg.durationUs / 2))
      : 0
    const safeOverlapUs = overlapUs >= 20_000 ? overlapUs : 0

    if (seg.kind === 'gap') {
      filterParts.push(
        `color=c=black:s=${w}x${h}:r=${fpsExpr}:d=${segDurStr},setsar=1,format=yuv420p[${vLabel}]`
      )
      videoLabels.push(`[${vLabel}]`)
      videoSegDurationsUs.push(seg.durationUs)
      videoCrossfadesUs.push(0)
      videoCrossfadeAudioFlags.push(false)
      videoClipIds.push(undefined)
      continue
    }

    if (seg.kind === 'image' && seg.filePath) {
      const idx = nextInputIdx++
      inputArgs.push('-loop', '1', '-t', segDurStr, '-i', seg.filePath)
      const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
      const transformChain = compileFfmpegTransformChain(clipEffects, {
        outputWidth: w,
        outputHeight: h,
        fpsNumerator: plan.fpsNumerator,
        fpsDenominator: plan.fpsDenominator,
        segmentOffsetUs: segOffsetUs,
        availableFilters
      })
      const videoFx = compileFfmpegVideoFilters(clipEffects, {
        sampleTimeUs: segOffsetUs,
        segmentDurationUs: seg.durationUs,
        availableFilters
      })
      const videoFxChain = videoFx.length > 0 ? `${videoFx.join(',')},` : ''
      filterParts.push(
        `[${idx}:v]${transformChain},fps=${fpsExpr},` +
          `trim=duration=${segDurStr},setpts=PTS-STARTPTS,${videoFxChain}format=yuv420p[${vLabel}]`
      )
      videoLabels.push(`[${vLabel}]`)
      videoSegDurationsUs.push(seg.durationUs)
      videoCrossfadesUs.push(safeOverlapUs)
      videoCrossfadeAudioFlags.push(false)
      videoClipIds.push(seg.clipId)
      continue
    }

    if (seg.kind === 'video' && seg.filePath) {
      const baseRate = seg.playbackRate && seg.playbackRate > 0 ? seg.playbackRate : 1
      const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
      const rampMul = getEffectiveSpeedRampMultiplier(clipEffects, segOffsetUs + Math.floor(seg.durationUs / 2))
      const rate = Math.max(0.1, Math.min(16, baseRate * rampMul))
      const sourceStartStr = usToSecondsStr(seg.sourceStartUs ?? 0)
      const sourceSliceDurUs = Math.max(1, (seg.sourceEndUs ?? 0) - (seg.sourceStartUs ?? 0))
      const readDurStr = usToSecondsStr(sourceSliceDurUs + 50_000)

      const idx = nextInputIdx++
      inputArgs.push('-ss', sourceStartStr, '-t', readDurStr, '-i', seg.filePath)

      if (seg.hasEmbeddedAudio && seg.clipId) {
        embeddedAudioInputMap.set(`${seg.clipId}@${seg.timelineStartUs}`, idx)
      }

      const transformChain = compileFfmpegTransformChain(clipEffects, {
        outputWidth: w,
        outputHeight: h,
        fpsNumerator: plan.fpsNumerator,
        fpsDenominator: plan.fpsDenominator,
        segmentOffsetUs: segOffsetUs,
        availableFilters
      })
      const videoFx = compileFfmpegVideoFilters(clipEffects, {
        sampleTimeUs: segOffsetUs,
        segmentDurationUs: seg.durationUs,
        availableFilters
      })
      const videoFxChain = videoFx.length > 0 ? `${videoFx.join(',')},` : ''

      const ptsExpr = Math.abs(rate - 1) < 1e-4 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${rate.toFixed(6)}`
      filterParts.push(
        `[${idx}:v]setpts=${ptsExpr},${transformChain},fps=${fpsExpr},` +
          `trim=duration=${segDurStr},setpts=PTS-STARTPTS,${videoFxChain}format=yuv420p[${vLabel}]`
      )
      videoLabels.push(`[${vLabel}]`)
      videoSegDurationsUs.push(seg.durationUs)
      videoCrossfadesUs.push(safeOverlapUs)
      videoCrossfadeAudioFlags.push(Boolean(xfCfg?.audioCrossfade))
      videoClipIds.push(seg.clipId)
    }
  }

  // Compute exact effective duration accounting for any real xfade overlaps
  const totalOverlapUs = videoCrossfadesUs.reduce((acc, v) => acc + v, 0)
  const effectiveDurationUs = Math.max(1, plan.totalDurationUs - totalOverlapUs)
  const totalDurStr = usToSecondsStr(effectiveDurationUs)
  const hasAnyXfade = totalOverlapUs > 0
  const hasAssOverlay = Boolean(options?.assFilePath && assAllowed)
  const preAssLabel = hasAssOverlay ? 'vpre' : 'vout'

  if (videoLabels.length === 1) {
    filterParts.push(`${videoLabels[0]}copy[${preAssLabel}]`)
  } else if (!hasAnyXfade) {
    filterParts.push(`${videoLabels.join('')}concat=n=${videoLabels.length}:v=1:a=0[${preAssLabel}]`)
  } else {
    // Chain xfade (or 0-overlap concat fallback per pair) preserving exact frame-rate/offset math.
    let currentLabel = videoLabels[0]!
    let runningDurUs = videoSegDurationsUs[0] ?? 0
    for (let i = 1; i < videoLabels.length; i += 1) {
      const nextLabel = videoLabels[i]!
      const nextDurUs = videoSegDurationsUs[i] ?? 0
      const ovUs = videoCrossfadesUs[i] ?? 0
      const isLast = i === videoLabels.length - 1
      const outTag = isLast ? preAssLabel : `vx${i}`
      if (ovUs > 0) {
        const offsetUs = Math.max(0, runningDurUs - ovUs)
        const ctb = `xca${i}`
        const ntb = `xcb${i}`
        filterParts.push(`${currentLabel}settb=AVTB,fps=${fpsExpr},format=yuv420p[${ctb}]`)
        filterParts.push(`${nextLabel}settb=AVTB,fps=${fpsExpr},format=yuv420p[${ntb}]`)
        filterParts.push(
          `[${ctb}][${ntb}]xfade=transition=fade:duration=${usToSecondsStr(ovUs)}:offset=${usToSecondsStr(offsetUs)}[${outTag}]`
        )
        runningDurUs = offsetUs + nextDurUs
      } else {
        filterParts.push(`${currentLabel}${nextLabel}concat=n=2:v=1:a=0[${outTag}]`)
        runningDurUs += nextDurUs
      }
      currentLabel = `[${outTag}]`
    }
  }

  if (hasAssOverlay && options?.assFilePath) {
    // Safe UTF-8 libass subtitle burn-in via escaped temp file path (zero arbitrary AI text in args!)
    filterParts.push(`[${preAssLabel}]ass='${escapeAssFilterPath(options.assFilePath)}'[vout]`)
  }

  // --- Audio baseline + delayed mixing (unity gain, zero `-shortest` truncation) ---
  filterParts.push(
    `anullsrc=channel_layout=stereo:sample_rate=${plan.audioSampleRate}:d=${totalDurStr}[abase]`
  )
  audioLabels.push('[abase]')

  // Track cumulative crossfade shift per visual segment (`clipId@timelineStartUs`) and as a
  // timeline-position table so BOTH split video clips and separate audio-track clips stay synced.
  const audioShiftBySegKey = new Map<string, number>()
  const visualIndexBySegKey = new Map<string, number>()
  const shiftTimeline: Array<{ startUs: number; shiftUs: number }> = []
  let cumulativeShiftUs = 0
  for (let i = 0; i < plan.visualSegments.length; i += 1) {
    const vseg = plan.visualSegments[i]!
    cumulativeShiftUs += videoCrossfadesUs[i] ?? 0
    if (vseg.clipId) {
      const key = `${vseg.clipId}@${vseg.timelineStartUs}`
      audioShiftBySegKey.set(key, cumulativeShiftUs)
      visualIndexBySegKey.set(key, i)
    }
    shiftTimeline.push({ startUs: vseg.timelineStartUs, shiftUs: cumulativeShiftUs })
  }
  const shiftAtTimelineUs = (timelineStartUs: number): number => {
    let shift = 0
    for (const pt of shiftTimeline) {
      if (pt.startUs <= timelineStartUs) shift = pt.shiftUs
      else break
    }
    return shift
  }

  for (let i = 0; i < plan.audioSegments.length; i += 1) {
    const seg = plan.audioSegments[i]!
    const clipEffects = clipEffectsByClipId?.[seg.clipId]
    const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
    const rampMul = getEffectiveSpeedRampMultiplier(clipEffects, segOffsetUs + Math.floor(seg.durationUs / 2))
    const rate = Math.max(0.1, Math.min(16, (seg.playbackRate > 0 ? seg.playbackRate : 1) * rampMul))
    const segDurStr = usToSecondsStr(seg.durationUs)
    const segKey = `${seg.clipId}@${seg.timelineStartUs}`
    const xfadeShiftUs =
      seg.origin === 'video-embedded'
        ? (audioShiftBySegKey.get(segKey) ?? shiftAtTimelineUs(seg.timelineStartUs))
        : shiftAtTimelineUs(seg.timelineStartUs)
    const adjustedStartUs = Math.max(0, seg.timelineStartUs - xfadeShiftUs)
    const delayMs = Math.max(0, Math.round(adjustedStartUs / 1000))
    const aLabel = `a${i}`

    let inputIdx: number | undefined
    if (seg.origin === 'video-embedded') {
      inputIdx = embeddedAudioInputMap.get(segKey)
    }
    if (inputIdx === undefined) {
      inputIdx = nextInputIdx++
      const sourceStartStr = usToSecondsStr(seg.sourceStartUs)
      const sourceSliceDurUs = Math.max(1, seg.sourceEndUs - seg.sourceStartUs)
      const readDurStr = usToSecondsStr(sourceSliceDurUs + 50_000)
      inputArgs.push('-ss', sourceStartStr, '-t', readDurStr, '-i', seg.filePath)
    }

    const clipTotalDurUs = Math.max(seg.durationUs, seg.clipTotalDurationUs ?? seg.durationUs)
    const audioFx = compileFfmpegAudioFilters(clipEffects, clipTotalDurUs, {
      segmentOffsetUs: segOffsetUs,
      segmentDurationUs: seg.durationUs,
      availableFilters
    })

    // Apply matching fade-in/fade-out ramp on embedded audio during crossfade overlap when enabled.
    const visIdx = visualIndexBySegKey.get(segKey) ?? -1
    if (
      seg.origin === 'video-embedded' &&
      acrossfadeAllowed &&
      visIdx > 0 &&
      (videoCrossfadesUs[visIdx] ?? 0) > 0 &&
      videoCrossfadeAudioFlags[visIdx]
    ) {
      audioFx.push(`afade=t=in:st=0:d=${usToSecondsStr(videoCrossfadesUs[visIdx]!)}`)
    }
    if (
      seg.origin === 'video-embedded' &&
      acrossfadeAllowed &&
      visIdx >= 0 &&
      visIdx + 1 < videoCrossfadesUs.length &&
      (videoCrossfadesUs[visIdx + 1] ?? 0) > 0 &&
      videoCrossfadeAudioFlags[visIdx + 1]
    ) {
      const ovUs = videoCrossfadesUs[visIdx + 1]!
      const stUs = Math.max(0, seg.durationUs - ovUs)
      audioFx.push(`afade=t=out:st=${usToSecondsStr(stUs)}:d=${usToSecondsStr(ovUs)}`)
    }

    const chain = ['asetpts=PTS-STARTPTS', ...buildAtempoChain(rate)]
    chain.push(`atrim=duration=${segDurStr}`, 'asetpts=PTS-STARTPTS')
    if (audioFx.length > 0) {
      chain.push(...audioFx)
    }
    chain.push(
      `aformat=sample_fmts=fltp:sample_rates=${plan.audioSampleRate}:channel_layouts=stereo`
    )
    if (delayMs > 0) {
      chain.push(`adelay=${delayMs}:all=1`)
    }
    filterParts.push(`[${inputIdx}:a]${chain.join(',')}[${aLabel}]`)
    audioLabels.push(`[${aLabel}]`)
  }

  const loudnormAllowed = !availableFilters || availableFilters.loudnorm !== false
  const loudnormFilter = loudnormAllowed ? buildMeasuredLoudnormFilter(options?.measuredLoudness) : null

  if (audioLabels.length === 1) {
    const tail = loudnormFilter ? `,${loudnormFilter},alimiter=limit=0.95` : ''
    filterParts.push(`${audioLabels[0]}atrim=duration=${totalDurStr},asetpts=PTS-STARTPTS${tail}[aout]`)
  } else {
    const normChain = loudnormFilter ? `,${loudnormFilter}` : ''
    filterParts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=first:dropout_transition=0:normalize=0` +
        `${normChain},alimiter=limit=0.95,atrim=duration=${totalDurStr},asetpts=PTS-STARTPTS[aout]`
    )
  }

  const filterComplex = filterParts.join(';')

  const videoCodecArgs =
    videoEncoder === 'h264_nvenc'
      ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', String(plan.crf), '-b:v', '0']
      : ['-c:v', 'libx264', '-preset', plan.x264Preset, '-crf', String(plan.crf)]

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...inputArgs,
    '-filter_complex',
    filterComplex,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-t',
    totalDurStr,
    ...videoCodecArgs,
    '-pix_fmt',
    'yuv420p',
    '-r',
    fpsExpr,
    '-c:a',
    'aac',
    '-b:a',
    `${plan.audioBitrateKbps}k`,
    '-ar',
    String(plan.audioSampleRate),
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    tempOutputPath
  ]

  return {
    args,
    filterComplex,
    inputCount: nextInputIdx,
    effectiveDurationUs,
    encoderUsed: videoEncoder
  }
}

export interface ParsedFfmpegProgress {
  outTimeUs: number | null
  speed: string | null
  speedRatio: number | null
  ended: boolean
}

/**
 * Parses key=value progress lines emitted by FFmpeg `-progress pipe:1`.
 */
export function parseFfmpegProgressLine(
  line: string,
  current: ParsedFfmpegProgress
): { updated: ParsedFfmpegProgress; flush: boolean } {
  const trimmed = line.trim()
  if (!trimmed) return { updated: current, flush: false }

  const eq = trimmed.indexOf('=')
  if (eq <= 0) return { updated: current, flush: false }

  const key = trimmed.slice(0, eq).trim()
  const value = trimmed.slice(eq + 1).trim()
  const next: ParsedFfmpegProgress = { ...current }

  if (key === 'out_time_us' && /^\d+$/.test(value)) {
    next.outTimeUs = Number(value)
  } else if (key === 'out_time_ms' && /^\d+$/.test(value) && next.outTimeUs === null) {
    // FFmpeg reports `out_time_ms` in microseconds as a historical quirk.
    next.outTimeUs = Number(value)
  } else if (key === 'out_time') {
    const match = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(value)
    if (match) {
      const h = Number(match[1])
      const m = Number(match[2])
      const s = Number(match[3])
      if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
        next.outTimeUs = Math.round((h * 3600 + m * 60 + s) * 1_000_000)
      }
    }
  } else if (key === 'speed' && value !== 'N/A') {
    next.speed = value
    const ratioMatch = /^(\d+(?:\.\d+)?)x$/.exec(value)
    if (ratioMatch) {
      const ratio = Number(ratioMatch[1])
      next.speedRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : null
    }
  } else if (key === 'progress') {
    if (value === 'end') {
      next.ended = true
    }
    return { updated: next, flush: true }
  }

  return { updated: next, flush: false }
}

export function computeExportProgressPercent(outTimeUs: number | null, totalDurationUs: number): number {
  if (outTimeUs === null || !Number.isFinite(outTimeUs) || totalDurationUs <= 0) return 0
  return Math.max(0, Math.min(99.9, Number(((outTimeUs / totalDurationUs) * 100).toFixed(1))))
}

export function estimateRemainingMs(
  outTimeUs: number | null,
  totalDurationUs: number,
  elapsedMs: number
): number | null {
  if (
    outTimeUs === null ||
    outTimeUs < 500_000 ||
    totalDurationUs <= outTimeUs ||
    elapsedMs < 1_000
  ) {
    return null
  }
  const rateUsPerMs = outTimeUs / elapsedMs
  if (!Number.isFinite(rateUsPerMs) || rateUsPerMs <= 0) return null
  return Math.round((totalDurationUs - outTimeUs) / rateUsPerMs)
}

/**
 * Builds an audio-only FFmpeg EBU R128 loudness measurement command matching
 * the render plan's exact audio mix, speed, crossfade timing shifts, and clip audio FX
 * without decoding or filtering any video streams.
 */
export function buildAudioOnlyLoudnessArgs(
  plan: RenderPlan,
  clipEffectsByClipId?: Readonly<Record<string, readonly ClipEffectInstance[]>>,
  availableFilters?: Partial<EditingFilterCapabilities>,
  xfadeAllowed = true
): { args: string[]; effectiveDurationUs: number } {
  const inputArgs: string[] = []
  const filterParts: string[] = []
  const audioLabels: string[] = []

  // Compute exact crossfade shift timeline without decoding any video frames.
  const videoCrossfadesUs: number[] = []
  const videoCrossfadeAudioFlags: boolean[] = []
  const audioShiftBySegKey = new Map<string, number>()
  const visualIndexBySegKey = new Map<string, number>()
  const shiftTimeline: Array<{ startUs: number; shiftUs: number }> = []
  let cumulativeShiftUs = 0

  for (let i = 0; i < plan.visualSegments.length; i += 1) {
    const seg = plan.visualSegments[i]!
    const clipEffects = seg.clipId ? clipEffectsByClipId?.[seg.clipId] : undefined
    const xfCfg =
      i > 0 && xfadeAllowed && seg.kind !== 'gap' && plan.visualSegments[i - 1]?.kind !== 'gap'
        ? getClipCrossfadeTransition(clipEffects, { crossfadeOnly: true })
        : null
    const prevDurUs = i > 0 ? plan.visualSegments[i - 1]!.durationUs : 0
    const overlapUs = xfCfg
      ? Math.min(xfCfg.durationUs, Math.floor(prevDurUs / 2), Math.floor(seg.durationUs / 2))
      : 0
    const safeOverlapUs = overlapUs >= 20_000 ? overlapUs : 0
    videoCrossfadesUs.push(safeOverlapUs)
    videoCrossfadeAudioFlags.push(Boolean(xfCfg?.audioCrossfade))
    cumulativeShiftUs += safeOverlapUs
    if (seg.clipId) {
      const key = `${seg.clipId}@${seg.timelineStartUs}`
      audioShiftBySegKey.set(key, cumulativeShiftUs)
      visualIndexBySegKey.set(key, i)
    }
    shiftTimeline.push({ startUs: seg.timelineStartUs, shiftUs: cumulativeShiftUs })
  }

  const effectiveDurationUs = Math.max(1, plan.totalDurationUs - cumulativeShiftUs)
  const totalDurStr = usToSecondsStr(effectiveDurationUs)
  const acrossfadeAllowed = !availableFilters || availableFilters.acrossfade !== false
  const shiftAtTimelineUs = (timelineStartUs: number): number => {
    let shift = 0
    for (const pt of shiftTimeline) {
      if (pt.startUs <= timelineStartUs) shift = pt.shiftUs
      else break
    }
    return shift
  }

  filterParts.push(
    `anullsrc=channel_layout=stereo:sample_rate=${plan.audioSampleRate}:d=${totalDurStr}[abase]`
  )
  audioLabels.push('[abase]')

  let nextInputIdx = 0
  for (let i = 0; i < plan.audioSegments.length; i += 1) {
    const seg = plan.audioSegments[i]!
    const clipEffects = clipEffectsByClipId?.[seg.clipId]
    const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
    const rampMul = getEffectiveSpeedRampMultiplier(clipEffects, segOffsetUs + Math.floor(seg.durationUs / 2))
    const rate = Math.max(0.1, Math.min(16, (seg.playbackRate > 0 ? seg.playbackRate : 1) * rampMul))
    const segDurStr = usToSecondsStr(seg.durationUs)
    const segKey = `${seg.clipId}@${seg.timelineStartUs}`
    const xfadeShiftUs =
      seg.origin === 'video-embedded'
        ? (audioShiftBySegKey.get(segKey) ?? shiftAtTimelineUs(seg.timelineStartUs))
        : shiftAtTimelineUs(seg.timelineStartUs)
    const delayMs = Math.max(0, Math.round(Math.max(0, seg.timelineStartUs - xfadeShiftUs) / 1000))
    const inputIdx = nextInputIdx++
    const sourceSliceDurUs = Math.max(1, seg.sourceEndUs - seg.sourceStartUs)
    inputArgs.push(
      '-vn',
      '-ss',
      usToSecondsStr(seg.sourceStartUs),
      '-t',
      usToSecondsStr(sourceSliceDurUs + 50_000),
      '-i',
      seg.filePath
    )

    const clipTotalDurUs = Math.max(seg.durationUs, seg.clipTotalDurationUs ?? seg.durationUs)
    const audioFx = compileFfmpegAudioFilters(clipEffects, clipTotalDurUs, {
      segmentOffsetUs: segOffsetUs,
      segmentDurationUs: seg.durationUs,
      availableFilters
    })
    const visIdx = visualIndexBySegKey.get(segKey) ?? -1
    if (
      seg.origin === 'video-embedded' &&
      acrossfadeAllowed &&
      visIdx > 0 &&
      (videoCrossfadesUs[visIdx] ?? 0) > 0 &&
      videoCrossfadeAudioFlags[visIdx]
    ) {
      audioFx.push(`afade=t=in:st=0:d=${usToSecondsStr(videoCrossfadesUs[visIdx]!)}`)
    }
    if (
      seg.origin === 'video-embedded' &&
      acrossfadeAllowed &&
      visIdx >= 0 &&
      visIdx + 1 < videoCrossfadesUs.length &&
      (videoCrossfadesUs[visIdx + 1] ?? 0) > 0 &&
      videoCrossfadeAudioFlags[visIdx + 1]
    ) {
      const ovUs = videoCrossfadesUs[visIdx + 1]!
      audioFx.push(`afade=t=out:st=${usToSecondsStr(Math.max(0, seg.durationUs - ovUs))}:d=${usToSecondsStr(ovUs)}`)
    }

    const chain = ['asetpts=PTS-STARTPTS', ...buildAtempoChain(rate)]
    chain.push(`atrim=duration=${segDurStr}`, 'asetpts=PTS-STARTPTS', ...audioFx)
    chain.push(`aformat=sample_fmts=fltp:sample_rates=${plan.audioSampleRate}:channel_layouts=stereo`)
    if (delayMs > 0) chain.push(`adelay=${delayMs}:all=1`)
    filterParts.push(`[${inputIdx}:a]${chain.join(',')}[a${i}]`)
    audioLabels.push(`[a${i}]`)
  }

  const loudnormExpr = `loudnorm=I=${LOUDNORM_TARGET_I}:TP=${LOUDNORM_TARGET_TP}:LRA=${LOUDNORM_TARGET_LRA}:print_format=json`
  if (audioLabels.length === 1) {
    filterParts.push(`${audioLabels[0]}atrim=duration=${totalDurStr},asetpts=PTS-STARTPTS,${loudnormExpr}[ameas]`)
  } else {
    filterParts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=first:dropout_transition=0:normalize=0,` +
        `alimiter=limit=0.95,atrim=duration=${totalDurStr},asetpts=PTS-STARTPTS,${loudnormExpr}[ameas]`
    )
  }

  return {
    args: [
      '-hide_banner',
      '-loglevel',
      'info',
      ...inputArgs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[ameas]',
      '-t',
      totalDurStr,
      '-f',
      'null',
      '-'
    ],
    effectiveDurationUs
  }
}
