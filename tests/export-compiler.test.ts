import { describe, expect, it } from 'vitest'
import type { Project } from '../src/shared/project'
import {
  buildAtempoChain,
  buildFfmpegArgs,
  compileRenderPlan,
  computeExportProgressPercent,
  estimateRemainingMs,
  parseFfmpegProgressLine,
  resolveFpsProfile,
  resolveResolutionProfile,
  type ExportSettings,
  type ParsedFfmpegProgress
} from '../src/shared/export'

function makeSampleProject(): Project {
  return {
    id: 'p_exp',
    name: 'Export Test',
    schemaVersion: 1,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
    settings: {
      width: 1920,
      height: 1080,
      fpsNumerator: 30000,
      fpsDenominator: 1001,
      audioSampleRate: 48000
    },
    assets: [
      {
        id: 'v1',
        path: 'C:\\Media\\clip1.mp4',
        mediaType: 'video',
        durationUs: 10_000_000,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
        audioSampleRate: 48000,
        audioChannels: 2
      },
      {
        id: 'v2',
        path: 'C:\\Media\\clip2.mp4',
        mediaType: 'video',
        durationUs: 8_000_000,
        width: 1080,
        height: 1920,
        videoCodec: 'h264'
      },
      {
        id: 'a1',
        path: 'C:\\Media\\music.wav',
        mediaType: 'audio',
        durationUs: 20_000_000,
        audioCodec: 'pcm_s16le'
      }
    ],
    tracks: [
      {
        id: 'tv_top',
        type: 'video',
        name: 'Video 1',
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'c_top',
            assetId: 'v2',
            timelineStartUs: 2_000_000,
            sourceStartUs: 0,
            sourceEndUs: 2_000_000,
            playbackRate: 2 // 1s duration: [2s, 3s)
          }
        ]
      },
      {
        id: 'tv_base',
        type: 'video',
        name: 'Video 2',
        order: 1,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'c_base',
            assetId: 'v1',
            timelineStartUs: 0,
            sourceStartUs: 1_000_000,
            sourceEndUs: 4_000_000,
            playbackRate: 1 // [0s, 3s) overlapped at [2s, 3s) by tv_top
          },
          {
            id: 'c_after_gap',
            assetId: 'v1',
            timelineStartUs: 5_000_000,
            sourceStartUs: 0,
            sourceEndUs: 2_000_000,
            playbackRate: 1 // [5s, 7s) -> gap at [3s, 5s)
          }
        ]
      },
      {
        id: 'ta_live',
        type: 'audio',
        name: 'Audio 1',
        order: 2,
        muted: false,
        hidden: false,
        clips: [
          {
            id: 'ca_live',
            assetId: 'a1',
            timelineStartUs: 1_000_000,
            sourceStartUs: 0,
            sourceEndUs: 4_000_000,
            playbackRate: 1
          }
        ]
      },
      {
        id: 'ta_muted',
        type: 'audio',
        name: 'Audio 2',
        order: 3,
        muted: true,
        hidden: false,
        clips: [
          {
            id: 'ca_muted',
            assetId: 'a1',
            timelineStartUs: 0,
            sourceStartUs: 0,
            sourceEndUs: 3_000_000,
            playbackRate: 1
          }
        ]
      }
    ]
  }
}

const baseSettings: ExportSettings = {
  outputPath: 'C:\\Exports\\final.mp4',
  width: 1920,
  height: 1080,
  fpsNumerator: 30000,
  fpsDenominator: 1001,
  quality: 'balanced',
  audioSampleRate: 48000,
  audioBitrateKbps: 192,
  overwriteConfirmed: true
}

describe('Export render-plan compiler, filtergraph builder, and progress parser', () => {
  it('resolves landscape/portrait resolution and FPS profiles cleanly', () => {
    expect(resolveResolutionProfile('720p', 1920, 1080)).toEqual({ width: 1280, height: 720 })
    expect(resolveResolutionProfile('720p', 1080, 1920)).toEqual({ width: 720, height: 1280 })
    expect(resolveResolutionProfile('1080p', 1280, 720)).toEqual({ width: 1920, height: 1080 })
    expect(resolveResolutionProfile('project', 1281, 719)).toEqual({ width: 1282, height: 720 })

    expect(resolveFpsProfile('project', 30000, 1001)).toEqual({
      fpsNumerator: 30000,
      fpsDenominator: 1001
    })
    expect(resolveFpsProfile('60', 30000, 1001)).toEqual({ fpsNumerator: 60, fpsDenominator: 1 })
  })

  it('builds safe universal atempo chains for arbitrary playback rates', () => {
    expect(buildAtempoChain(1)).toEqual([])
    expect(buildAtempoChain(0.25)).toEqual(['atempo=0.5', 'atempo=0.500000'])
    expect(buildAtempoChain(4)).toEqual(['atempo=2.0', 'atempo=2.000000'])
    expect(buildAtempoChain(1.5)).toEqual(['atempo=1.500000'])
  })

  it('honors muted video-track audio without hiding its visual clip', () => {
    const project = makeSampleProject()
    project.tracks[0]!.muted = true
    const result = compileRenderPlan(project, baseSettings)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.message)
    expect(result.plan.visualSegments.some((seg) => seg.clipId === 'c_top')).toBe(true)
    expect(result.plan.audioSegments.some((seg) => seg.clipId === 'c_top')).toBe(false)
    expect(result.plan.visualSegments.find((seg) => seg.clipId === 'c_top')?.hasEmbeddedAudio).toBe(false)
  })

  it('compiles deterministic visual segments, overlaps, gaps, hidden/muted tracks, and audio mix', () => {
    const project = makeSampleProject()
    const result = compileRenderPlan(project, baseSettings)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const { plan } = result
    expect(plan.totalDurationUs).toBe(7_000_000)

    // Expected segments: [0,2) v1 -> [2,3) v2 (top wins!) -> [3,5) gap -> [5,7) v1
    expect(plan.visualSegments.map((s) => `${s.kind}:${s.timelineStartUs}-${s.timelineEndUs}`)).toEqual([
      'video:0-2000000',
      'video:2000000-3000000',
      'gap:3000000-5000000',
      'video:5000000-7000000'
    ])

    // Top-track clip playbackRate preserved.
    expect(plan.visualSegments[1]?.playbackRate).toBe(2)

    // Audio includes winning embedded video audio (v1 segments) + unmuted ca_live, excludes ca_muted.
    expect(plan.audioSegments.some((a) => a.clipId === 'ca_live')).toBe(true)
    expect(plan.audioSegments.some((a) => a.clipId === 'ca_muted')).toBe(false)
    expect(plan.audioSegments.filter((a) => a.origin === 'video-embedded')).toHaveLength(2)

    // Rejects empty timeline cleanly.
    expect(
      compileRenderPlan({ ...project, tracks: [{ ...project.tracks[0]!, clips: [] }] }, baseSettings)
    ).toMatchObject({ ok: false, code: 'EMPTY_TIMELINE' })
  })

  it('constructs safe FFmpeg argument arrays without -shortest or shell strings', () => {
    const project = makeSampleProject()
    const res = compileRenderPlan(project, baseSettings)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const built = buildFfmpegArgs(res.plan, 'C:\\Exports\\.temp.partial.mp4')
    expect(built.args).toContain('libx264')
    expect(built.args).toContain('yuv420p')
    expect(built.args).toContain('aac')
    expect(built.args).toContain('30000/1001')
    expect(built.args).toContain('pipe:1')
    expect(built.args).toContain('+faststart')
    expect(built.args).not.toContain('-shortest')
    expect(built.filterComplex).toContain('force_original_aspect_ratio=decrease')
    expect(built.filterComplex).toContain('amix=')
    expect(built.filterComplex).toContain('normalize=0')
    expect(built.filterComplex).toContain('alimiter=')
  })

  it('parses FFmpeg -progress pipe:1 lines and computes honest percent/ETA', () => {
    let state: ParsedFfmpegProgress = { outTimeUs: null, speed: null, speedRatio: null, ended: false }
    state = parseFfmpegProgressLine('out_time_us=2500000', state).updated
    state = parseFfmpegProgressLine('speed=1.50x', state).updated
    const flushed = parseFfmpegProgressLine('progress=continue', state)

    expect(flushed.flush).toBe(true)
    expect(flushed.updated.outTimeUs).toBe(2_500_000)
    expect(flushed.updated.speed).toBe('1.50x')
    expect(flushed.updated.speedRatio).toBe(1.5)
    expect(computeExportProgressPercent(2_500_000, 10_000_000)).toBe(25)
    // Caps below 100% until FFmpeg exits and verification succeeds.
    expect(computeExportProgressPercent(12_000_000, 10_000_000)).toBe(99.9)
    expect(estimateRemainingMs(2_500_000, 10_000_000, 2000)).toBe(6000)
    expect(estimateRemainingMs(100_000, 10_000_000, 300)).toBeNull()
  })
})
