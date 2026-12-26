import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RecentProjectsStore } from '../src/main/services/recentProjectsStore'
import { ProjectService } from '../src/main/services/projectService'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { ThumbnailService } from '../src/main/services/thumbnailService'
import { ExportService } from '../src/main/services/exportService'
import { buildNewProjectDocument, DEFAULT_PROJECT_SETTINGS } from '../src/shared/project'
import {
  addClipToTrack,
  moveClip,
  splitClipAtPlayhead,
  trimClipRight
} from '../src/shared/timeline'
import { evaluateTimelineAtTime } from '../src/shared/timelinePlayback'
import { compileRenderPlan } from '../src/shared/export'

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg exited ${code}: ${stderr}`))
    })
  })
}

describe('M8 stabilization, recovery, end-to-end workflow, and performance', () => {
  let tempDir: string
  let videoPath: string
  let audioPath: string
  let imagePath: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m8-e2e-'))
    videoPath = path.join(tempDir, 'source_1080p.mp4')
    audioPath = path.join(tempDir, 'bed_tone.wav')
    imagePath = path.join(tempDir, 'card.png')

    await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2.0:size=1280x720:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2.0:sample_rate=48000',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      videoPath
    ])

    await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:duration=2.0:sample_rate=48000',
      audioPath
    ])

    await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=navy:s=1280x720:d=1',
      '-frames:v',
      '1',
      imagePath
    ])
  }, 45_000)

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('recovers cleanly from corrupted recent-projects JSON files', async () => {
    const storePath = path.join(tempDir, 'recent-corrupt.json')
    await fs.writeFile(storePath, '{not valid json!!!', 'utf8')

    const store = new RecentProjectsStore(storePath)
    expect(await store.list()).toEqual([])

    // Invalid schema shape should also recover cleanly to []
    await fs.writeFile(storePath, JSON.stringify({ schemaVersion: 99, entries: 'bad' }), 'utf8')
    expect(await store.list()).toEqual([])

    // Subsequent writes succeed normally
    const recovered = await store.upsert({
      id: 'proj_1',
      name: 'Recovered',
      filePath: path.join(tempDir, 'recovered.reelx.json'),
      updatedAt: new Date().toISOString()
    })
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.name).toBe('Recovered')
  })

  it('executes real E2E workflow: create -> import -> edit -> save -> reopen -> evaluate -> export MP4', async () => {
    const recentStore = new RecentProjectsStore(path.join(tempDir, 'recent-e2e.json'))
    const authorizedPaths: string[] = []
    const projectService = new ProjectService(recentStore, {
      onAuthorizeMediaPaths: (paths) => authorizedPaths.push(...paths)
    })
    const thumbService = new ThumbnailService(path.join(tempDir, 'thumbs'))
    const exportService = new ExportService()

    const created = await projectService.createProject({
      name: 'E2E Verification',
      directory: tempDir,
      settings: {
        width: 1280,
        height: 720,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      }
    })
    expect(projectService.isSaving()).toBe(false)

    // Real FFprobe analysis on video, audio, and image
    const [videoAsset, audioAsset, imageAsset] = await Promise.all([
      analyzeMediaFile(videoPath),
      analyzeMediaFile(audioPath),
      analyzeMediaFile(imagePath)
    ])
    expect(videoAsset.mediaType).toBe('video')
    expect(audioAsset.mediaType).toBe('audio')
    expect(imageAsset.mediaType).toBe('image')

    // Real FFmpeg thumbnail generation
    const thumb = await thumbService.getThumbnail({
      assetId: videoAsset.id,
      filePath: videoAsset.path,
      mediaType: 'video',
      durationUs: videoAsset.durationUs
    })
    expect(thumb.status).toBe('ready')
    expect(thumb.dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)

    // Build multi-track timeline: add video, split, trim, move, add image, add audio
    let idSeq = 0
    const gen = () => `e2e_${++idSeq}`
    const allAssets = [videoAsset, audioAsset, imageAsset]
    let tracks = created.project.tracks
    const videoTrackId = tracks[0]!.id
    const audioTrackId = tracks[1]!.id

    const addV = addClipToTrack({
      tracks,
      asset: videoAsset,
      trackId: videoTrackId,
      timelineStartUs: 0,
      generateId: gen
    })
    expect(addV.ok).toBe(true)
    if (!addV.ok || !addV.createdClipId) return
    tracks = addV.tracks

    const splitV = splitClipAtPlayhead({
      tracks,
      clipId: addV.createdClipId,
      splitTimeUs: 1_000_000,
      generateId: gen
    })
    expect(splitV.ok).toBe(true)
    if (!splitV.ok) return
    tracks = splitV.tracks

    const rightClipId = tracks[0]!.clips[1]!.id
    const trimmed = trimClipRight({
      tracks,
      assets: allAssets,
      clipId: rightClipId,
      newTimelineEndUs: 1_500_000
    })
    expect(trimmed.ok).toBe(true)
    if (!trimmed.ok) return
    tracks = trimmed.tracks

    const moved = moveClip({
      tracks,
      assets: allAssets,
      clipId: rightClipId,
      targetTrackId: videoTrackId,
      newTimelineStartUs: 1_200_000
    })
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    tracks = moved.tracks

    const addI = addClipToTrack({
      tracks,
      asset: imageAsset,
      trackId: videoTrackId,
      timelineStartUs: 1_700_000,
      generateId: gen
    })
    expect(addI.ok).toBe(true)
    if (!addI.ok || !addI.createdClipId) return
    tracks = addI.tracks

    const trimI = trimClipRight({
      tracks,
      assets: allAssets,
      clipId: addI.createdClipId,
      newTimelineEndUs: 2_200_000
    })
    expect(trimI.ok).toBe(true)
    if (!trimI.ok) return
    tracks = trimI.tracks

    const addA = addClipToTrack({
      tracks,
      asset: audioAsset,
      trackId: audioTrackId,
      timelineStartUs: 0,
      generateId: gen
    })
    expect(addA.ok).toBe(true)
    if (!addA.ok) return
    tracks = addA.tracks

    const saved = await projectService.saveProject({
      filePath: created.filePath,
      project: {
        ...created.project,
        assets: [videoAsset, audioAsset, imageAsset],
        tracks
      }
    })
    expect(projectService.isSaving()).toBe(false)

    // Reopen from disk and confirm persistence & media path authorization
    const reopened = await projectService.openProject(saved.filePath)
    expect(reopened.project.assets).toHaveLength(3)
    expect(reopened.project.tracks[0]?.clips).toHaveLength(3)
    expect(reopened.project.tracks[1]?.clips).toHaveLength(1)
    expect(authorizedPaths).toContain(videoAsset.path)

    // Evaluate timeline at gap (1.1s) and inside image clip (1.9s)
    const gapEval = evaluateTimelineAtTime(reopened.project, 1_100_000)
    expect(gapEval.activeVisual).toBeNull()
    const imgEval = evaluateTimelineAtTime(reopened.project, 1_900_000)
    expect(imgEval.activeVisual?.asset?.id).toBe(imageAsset.id)

    // Export genuine MP4 via FFmpeg and verify via FFprobe
    const outputMp4 = path.join(tempDir, 'e2e_output.mp4')
    const finished = await new Promise<{ status: string; error: string | null; fileSizeBytes: number | null }>(
      (resolve, reject) => {
        void exportService
          .startExport({
            project: reopened.project,
            settings: {
              outputPath: outputMp4,
              width: 1280,
              height: 720,
              fpsNumerator: 30,
              fpsDenominator: 1,
              quality: 'fast',
              audioSampleRate: 48000,
              audioBitrateKbps: 128,
              overwriteConfirmed: false
            },
            onProgress: () => undefined,
            onCompleted: (evt) => resolve(evt)
          })
          .catch(reject)
      }
    )

    expect(finished.status).toBe('completed')
    expect(finished.error).toBeNull()
    expect((finished.fileSizeBytes ?? 0)).toBeGreaterThan(1000)

    const exportedAsset = await analyzeMediaFile(outputMp4)
    expect(exportedAsset.mediaType).toBe('video')
    expect(exportedAsset.videoCodec).toBe('h264')
    expect(exportedAsset.audioCodec).toBe('aac')
    expect(exportedAsset.width).toBe(1280)
    expect(exportedAsset.height).toBe(720)
    // Timeline ends at max(1.7s + 0.5s = 2.2s, audio 2.0s) = 2.2s
    expect(exportedAsset.durationUs).toBeGreaterThanOrEqual(2_100_000)
    expect(exportedAsset.durationUs).toBeLessThanOrEqual(2_350_000)

    // Confirm no stray .partial.mp4 temp file remains
    const files = await fs.readdir(tempDir)
    expect(files.some((name) => name.includes('.partial.mp4'))).toBe(false)
  }, 60_000)

  it('benchmarks timeline evaluation and render-plan compilation with 200 clips', () => {
    const base = buildNewProjectDocument({
      name: 'Perf Benchmark',
      settings: DEFAULT_PROJECT_SETTINGS,
      generateId: (() => {
        let i = 0
        return () => `p_${++i}`
      })()
    })

    const assets = Array.from({ length: 10 }, (_, idx) => ({
      id: `a_${idx}`,
      path: `C:\\Bench\\clip_${idx}.mp4`,
      mediaType: 'video' as const,
      durationUs: 5_000_000,
      width: 1920,
      height: 1080
    }))

    const clips = Array.from({ length: 200 }, (_, idx) => ({
      id: `c_${idx}`,
      assetId: `a_${idx % 10}`,
      timelineStartUs: idx * 1_000_000,
      sourceStartUs: 0,
      sourceEndUs: 1_000_000,
      playbackRate: 1
    }))

    const project = {
      ...base,
      assets,
      tracks: [{ ...base.tracks[0]!, clips }, base.tracks[1]!]
    }

    const evalStart = performance.now()
    for (let i = 0; i < 1000; i += 1) {
      evaluateTimelineAtTime(project, (i * 197_000) % 200_000_000)
    }
    const evalMs = performance.now() - evalStart

    const compileStart = performance.now()
    const plan = compileRenderPlan(project, {
      outputPath: 'C:\\Bench\\out.mp4',
      width: 1920,
      height: 1080,
      fpsNumerator: 30,
      fpsDenominator: 1,
      quality: 'balanced',
      audioSampleRate: 48000,
      audioBitrateKbps: 192,
      overwriteConfirmed: false
    })
    const compileMs = performance.now() - compileStart

    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.plan.visualSegments).toHaveLength(200)
    }
    // Keep realistic generous safety thresholds while recording exact numbers to stdout.
    console.info(
      `[M8 PERF] 1000x evaluateTimelineAtTime (200 clips): ${evalMs.toFixed(2)}ms | compileRenderPlan (200 clips): ${compileMs.toFixed(2)}ms`
    )
    expect(evalMs).toBeLessThan(2000)
    expect(compileMs).toBeLessThan(2000)
  })
})
