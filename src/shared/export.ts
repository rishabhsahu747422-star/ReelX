import { z } from 'zod'
import { ALLOWED_AUDIO_SAMPLE_RATES, type MediaAsset, type Project } from './project'
import type { ClipEffectInstance, EditingFilterCapabilities } from './editingTools'
import { compileFfmpegAudioFilters, compileFfmpegVideoFilters } from './effectStack'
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
    overwriteConfirmed: z.boolean().default(false)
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
      const embeddedAudio = hasAudioStream(asset)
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
}

/**
 * Translates a validated RenderPlan into an argument array for `child_process.spawn('ffmpeg', args)`
 * with `shell: false`. Never concatenates shell strings or trusts untrusted metadata.
 *
 * When `clipEffectsByClipId` is omitted or empty for a clip, the generated filtergraph is
 * byte-for-byte identical to the baseline M7 export graph (strict no-op).
 */
export function buildFfmpegArgs(
  plan: RenderPlan,
  tempOutputPath: string,
  clipEffectsByClipId?: Readonly<Record<string, readonly ClipEffectInstance[]>>,
  availableFilters?: Partial<EditingFilterCapabilities>
): BuiltFfmpegCommand {
  const inputArgs: string[] = []
  const filterParts: string[] = []
  const videoLabels: string[] = []
  const audioLabels: string[] = []

  const w = plan.outputWidth
  const h = plan.outputHeight
  const fpsExpr = `${plan.fpsNumerator}/${plan.fpsDenominator}`
  const totalDurStr = usToSecondsStr(plan.totalDurationUs)
  let nextInputIdx = 0

  // Map video-embedded audio input index per visual segment when sharing an input.
  const embeddedAudioInputMap = new Map<string, number>()

  // --- Visual segments ---
  for (let i = 0; i < plan.visualSegments.length; i += 1) {
    const seg = plan.visualSegments[i]!
    const segDurStr = usToSecondsStr(seg.durationUs)
    const vLabel = `v${i}`

    if (seg.kind === 'gap') {
      filterParts.push(
        `color=c=black:s=${w}x${h}:r=${fpsExpr}:d=${segDurStr},setsar=1,format=yuv420p[${vLabel}]`
      )
      videoLabels.push(`[${vLabel}]`)
      continue
    }

    if (seg.kind === 'image' && seg.filePath) {
      const idx = nextInputIdx++
      inputArgs.push('-loop', '1', '-t', segDurStr, '-i', seg.filePath)
      const clipEffects = seg.clipId ? clipEffectsByClipId?.[seg.clipId] : undefined
      const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
      const videoFx = compileFfmpegVideoFilters(clipEffects, {
        sampleTimeUs: segOffsetUs,
        availableFilters
      })
      const videoFxChain = videoFx.length > 0 ? `${videoFx.join(',')},` : ''
      filterParts.push(
        `[${idx}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
          `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fpsExpr},` +
          `trim=duration=${segDurStr},setpts=PTS-STARTPTS,${videoFxChain}format=yuv420p[${vLabel}]`
      )
      videoLabels.push(`[${vLabel}]`)
      continue
    }

    if (seg.kind === 'video' && seg.filePath) {
      const rate = seg.playbackRate && seg.playbackRate > 0 ? seg.playbackRate : 1
      const sourceStartStr = usToSecondsStr(seg.sourceStartUs ?? 0)
      const sourceSliceDurUs = Math.max(1, (seg.sourceEndUs ?? 0) - (seg.sourceStartUs ?? 0))
      // Small cushion (+0.05s) prevents EOF rounding from shortening the slice before trim.
      const readDurStr = usToSecondsStr(sourceSliceDurUs + 50_000)

      const idx = nextInputIdx++
      inputArgs.push('-ss', sourceStartStr, '-t', readDurStr, '-i', seg.filePath)

      if (seg.hasEmbeddedAudio && seg.clipId) {
        embeddedAudioInputMap.set(`${seg.clipId}@${seg.timelineStartUs}`, idx)
      }

      const clipEffects = seg.clipId ? clipEffectsByClipId?.[seg.clipId] : undefined
      const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
      const videoFx = compileFfmpegVideoFilters(clipEffects, {
        sampleTimeUs: segOffsetUs,
        availableFilters
      })
      const videoFxChain = videoFx.length > 0 ? `${videoFx.join(',')},` : ''

      const ptsExpr = Math.abs(rate - 1) < 1e-4 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${rate.toFixed(6)}`
      filterParts.push(
        `[${idx}:v]setpts=${ptsExpr},scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
          `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fpsExpr},` +
          `trim=duration=${segDurStr},setpts=PTS-STARTPTS,${videoFxChain}format=yuv420p[${vLabel}]`
      )
      videoLabels.push(`[${vLabel}]`)
    }
  }

  if (videoLabels.length === 1) {
    filterParts.push(`${videoLabels[0]}copy[vout]`)
  } else {
    filterParts.push(`${videoLabels.join('')}concat=n=${videoLabels.length}:v=1:a=0[vout]`)
  }

  // --- Audio baseline + delayed mixing (unity gain, zero `-shortest` truncation) ---
  filterParts.push(
    `anullsrc=channel_layout=stereo:sample_rate=${plan.audioSampleRate}:d=${totalDurStr}[abase]`
  )
  audioLabels.push('[abase]')

  for (let i = 0; i < plan.audioSegments.length; i += 1) {
    const seg = plan.audioSegments[i]!
    const rate = seg.playbackRate > 0 ? seg.playbackRate : 1
    const segDurStr = usToSecondsStr(seg.durationUs)
    const delayMs = Math.max(0, Math.round(seg.timelineStartUs / 1000))
    const aLabel = `a${i}`

    let inputIdx: number | undefined
    if (seg.origin === 'video-embedded') {
      inputIdx = embeddedAudioInputMap.get(`${seg.clipId}@${seg.timelineStartUs}`)
    }
    if (inputIdx === undefined) {
      inputIdx = nextInputIdx++
      const sourceStartStr = usToSecondsStr(seg.sourceStartUs)
      const sourceSliceDurUs = Math.max(1, seg.sourceEndUs - seg.sourceStartUs)
      const readDurStr = usToSecondsStr(sourceSliceDurUs + 50_000)
      inputArgs.push('-ss', sourceStartStr, '-t', readDurStr, '-i', seg.filePath)
    }

    const clipEffects = clipEffectsByClipId?.[seg.clipId]
    const segOffsetUs = Math.max(0, seg.timelineStartUs - (seg.clipTimelineStartUs ?? seg.timelineStartUs))
    const clipTotalDurUs = Math.max(seg.durationUs, seg.clipTotalDurationUs ?? seg.durationUs)
    const audioFx = compileFfmpegAudioFilters(clipEffects, clipTotalDurUs, {
      segmentOffsetUs: segOffsetUs,
      segmentDurationUs: seg.durationUs,
      availableFilters
    })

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

  if (audioLabels.length === 1) {
    filterParts.push(`${audioLabels[0]}atrim=duration=${totalDurStr},asetpts=PTS-STARTPTS[aout]`)
  } else {
    filterParts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=first:dropout_transition=0:normalize=0,` +
        `alimiter=limit=0.95,atrim=duration=${totalDurStr},asetpts=PTS-STARTPTS[aout]`
    )
  }

  const filterComplex = filterParts.join(';')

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
    '-c:v',
    'libx264',
    '-preset',
    plan.x264Preset,
    '-crf',
    String(plan.crf),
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
    inputCount: nextInputIdx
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
