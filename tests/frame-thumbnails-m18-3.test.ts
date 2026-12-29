import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ThumbnailService } from '../src/main/services/thumbnailService'
import { evaluateTimelineAtTime } from '../src/shared/timelinePlayback'
import { buildNewProjectDocument, type MediaAsset, type Project } from '../src/shared/project'

describe('M18.3 — Real Frame Extraction & Program Preview Evaluation', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m18-3-'))
  })

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('extracts distinct real cached JPEG frames at specific timestamps from a real video', async () => {
    const videoPath = path.join(tempDir, 'color_bars.mp4')
    const gen = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x180:rate=30:duration=4',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        videoPath
      ],
      { shell: false, windowsHide: true }
    )
    expect(gen.status).toBe(0)

    const service = new ThumbnailService(path.join(tempDir, 'cache'))
    const f0 = await service.getFrameThumbnail({
      assetId: 'a1',
      filePath: videoPath,
      timestampUs: 200_000,
      maxWidth: 240
    })
    const f1 = await service.getFrameThumbnail({
      assetId: 'a1',
      filePath: videoPath,
      timestampUs: 2_800_000,
      maxWidth: 240
    })
    const f0Cached = await service.getFrameThumbnail({
      assetId: 'a1',
      filePath: videoPath,
      timestampUs: 200_000,
      maxWidth: 240
    })

    expect(f0.status).toBe('ready')
    expect(f0.dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(f0.cached).toBe(false)

    expect(f1.status).toBe('ready')
    expect(f1.dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    // Distinct timestamps must yield distinct real decoded frames
    expect(f1.dataUrl).not.toBe(f0.dataUrl)

    expect(f0Cached.status).toBe('ready')
    expect(f0Cached.cached).toBe(true)
    expect(f0Cached.dataUrl).toBe(f0.dataUrl)

    // Missing file returns honest 'missing' status (never fake image)
    const missing = await service.getFrameThumbnail({
      assetId: 'a_miss',
      filePath: path.join(tempDir, 'does-not-exist.mp4'),
      timestampUs: 0
    })
    expect(missing.status).toBe('missing')
    expect(missing.dataUrl).toBeNull()
  }, 30_000)

  it('evaluates activeVisual accurately at t=0 when a video clip is present (no false audio-only state)', () => {
    let seq = 0
    const base = buildNewProjectDocument({
      name: 'Preview Eval',
      settings: { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, audioSampleRate: 48000 },
      generateId: () => `pv_${++seq}`,
      nowIso: '2026-12-29T00:00:00.000Z'
    })
    const asset: MediaAsset = {
      id: 'v_asset',
      path: 'C:\\media\\clip.mp4',
      mediaType: 'video',
      durationUs: 10_000_000
    }
    const project: Project = {
      ...base,
      assets: [asset],
      tracks: [
        {
          ...base.tracks[0]!,
          clips: [
            {
              id: 'c1',
              assetId: 'v_asset',
              timelineStartUs: 0,
              sourceStartUs: 1_000_000,
              sourceEndUs: 4_000_000,
              playbackRate: 1
            }
          ]
        },
        base.tracks[1]!
      ]
    }
    const ev = evaluateTimelineAtTime(project, 0)
    expect(ev.activeVisual).not.toBeNull()
    expect(ev.activeVisual?.clip.id).toBe('c1')
    expect(ev.activeVisual?.sourceTimeUs).toBe(1_000_000)
    expect(ev.isGap).toBe(false)
    expect(ev.atEnd).toBe(false)
  })
})
