import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Project } from '../src/shared/project'
import type { ExportCompletedEvent, ExportProgressEvent } from '../src/shared/schemas'
import { analyzeMediaFile } from '../src/main/services/mediaAnalysis'
import { ExportService } from '../src/main/services/exportService'

function runFfmpegFixture(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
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
      else reject(new Error(`ffmpeg fixture failed (${code}): ${stderr}`))
    })
  })
}

describe('Real FFmpeg export and cancellation integration tests', () => {
  let tempDir: string
  let videoLandscapePath: string
  let videoPortraitPath: string
  let audioPath: string
  let imagePath: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m7-export- '))
    videoLandscapePath = path.join(tempDir, 'landscape clip.mp4')
    videoPortraitPath = path.join(tempDir, 'portrait clip.mp4')
    audioPath = path.join(tempDir, 'bed tone.wav')
    imagePath = path.join(tempDir, 'card.png')

    await runFfmpegFixture([
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=640x360:rate=30000/1001',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2:sample_rate=48000',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      videoLandscapePath
    ])

    await runFfmpegFixture([
      '-f',
      'lavfi',
      '-i',
      'color=c=royalblue:duration=1.5:size=360x640:rate=30000/1001',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      videoPortraitPath
    ])

    await runFfmpegFixture([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=3:sample_rate=48000',
      '-ac',
      '2',
      audioPath
    ])

    await runFfmpegFixture([
      '-f',
      'lavfi',
      '-i',
      'color=c=darkgreen:size=320x180:duration=0.1',
      '-frames:v',
      '1',
      imagePath
    ])
  }, 30_000)

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('detects real libx264 and aac encoder capabilities', async () => {
    const service = new ExportService()
    const caps = await service.checkCapabilities()
    expect(caps.ffmpegAvailable).toBe(true)
    expect(caps.libx264).toBe(true)
    expect(caps.aac).toBe(true)
  })

  it('exports a real multi-track MP4 with trim, gap, portrait clip, image, audio mix, and verifies output via FFprobe', async () => {
    const service = new ExportService()
    const outputPath = path.join(tempDir, 'rendered output.mp4')

    const [aLand, aPort, aAudio, aImg] = await Promise.all([
      analyzeMediaFile(videoLandscapePath),
      analyzeMediaFile(videoPortraitPath),
      analyzeMediaFile(audioPath),
      analyzeMediaFile(imagePath)
    ])

    const project: Project = {
      id: 'proj_m7_real',
      name: 'M7 Integration',
      schemaVersion: 1,
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
      settings: {
        width: 1280,
        height: 720,
        fpsNumerator: 30000,
        fpsDenominator: 1001,
        audioSampleRate: 48000
      },
      assets: [aLand, aPort, aAudio, aImg],
      tracks: [
        {
          id: 'v1',
          type: 'video',
          name: 'Video 1',
          order: 0,
          muted: false,
          hidden: false,
          clips: [
            // [0s, 1.0s) trimmed landscape
            {
              id: 'c1',
              assetId: aLand.id,
              timelineStartUs: 0,
              sourceStartUs: 500_000,
              sourceEndUs: 1_500_000,
              playbackRate: 1
            },
            // Gap [1.0s, 1.5s) -> black frames
            // [1.5s, 2.5s) portrait clip letterboxed to 1280x720
            {
              id: 'c2',
              assetId: aPort.id,
              timelineStartUs: 1_500_000,
              sourceStartUs: 0,
              sourceEndUs: 1_000_000,
              playbackRate: 1
            },
            // [2.5s, 3.5s) still image
            {
              id: 'c3',
              assetId: aImg.id,
              timelineStartUs: 2_500_000,
              sourceStartUs: 0,
              sourceEndUs: 1_000_000,
              playbackRate: 1
            }
          ]
        },
        {
          id: 'a1',
          type: 'audio',
          name: 'Audio 1',
          order: 1,
          muted: false,
          hidden: false,
          clips: [
            {
              id: 'ca1',
              assetId: aAudio.id,
              timelineStartUs: 500_000,
              sourceStartUs: 0,
              sourceEndUs: 2_500_000,
              playbackRate: 1
            }
          ]
        },
        {
          id: 'a_muted',
          type: 'audio',
          name: 'Muted Track',
          order: 2,
          muted: true,
          hidden: false,
          clips: [
            {
              id: 'ca_muted',
              assetId: aAudio.id,
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 2_000_000,
              playbackRate: 1
            }
          ]
        }
      ]
    }

    const progressEvents: ExportProgressEvent[] = []

    const completedPromise = new Promise<ExportCompletedEvent>((resolve) => {
      void service
        .startExport({
          project,
          settings: {
            outputPath,
            width: 1280,
            height: 720,
            fpsNumerator: 30000,
            fpsDenominator: 1001,
            quality: 'fast',
            audioSampleRate: 48000,
            audioBitrateKbps: 192,
            overwriteConfirmed: true
          },
          onProgress: (ev) => progressEvents.push(ev),
          onCompleted: (ev) => {
            resolve(ev)
          }
        })
        .catch((err) => {
          throw err
        })
    })

    const finished = await completedPromise
    expect(finished.status).toBe('completed')
    expect(finished.fileSizeBytes).toBeGreaterThan(0)
    expect(finished.error).toBeNull()
    expect(progressEvents.some((e) => e.status === 'running')).toBe(true)
    expect(progressEvents.some((e) => e.status === 'verifying')).toBe(true)
    expect(progressEvents[progressEvents.length - 1]?.percent).toBe(100)

    // Probe actual exported MP4 with FFprobe.
    const probed = await analyzeMediaFile(outputPath)
    expect(probed.mediaType).toBe('video')
    expect(probed.videoCodec).toBe('h264')
    expect(probed.audioCodec).toBe('aac')
    expect(probed.width).toBe(1280)
    expect(probed.height).toBe(720)
    expect(probed.fpsNumerator).toBe(30000)
    expect(probed.fpsDenominator).toBe(1001)
    expect(probed.audioSampleRate).toBe(48000)
    // Duration closely matches 3.5s canonical timeline.
    expect(probed.durationUs).toBeGreaterThan(3_300_000)
    expect(probed.durationUs).toBeLessThan(3_700_000)

    // Overwrite protection check when overwriteConfirmed is false.
    await expect(
      service.startExport({
        project,
        settings: {
          outputPath,
          width: 1280,
          height: 720,
          fpsNumerator: 30000,
          fpsDenominator: 1001,
          quality: 'fast',
          audioSampleRate: 48000,
          audioBitrateKbps: 192,
          overwriteConfirmed: false
        },
        onProgress: () => undefined,
        onCompleted: () => undefined
      })
    ).rejects.toMatchObject({ code: 'FILE_EXISTS' })

    // No leftover .partial.mp4 temp files.
    const dirEntries = await fs.readdir(tempDir)
    expect(dirEntries.filter((f) => f.includes('.partial.mp4'))).toHaveLength(0)
  }, 45_000)

  it('cancels an active FFmpeg export cleanly, blocks concurrent jobs, and removes partial output', async () => {
    const service = new ExportService()
    const cancelOut = path.join(tempDir, 'cancelled.mp4')
    const aImg = await analyzeMediaFile(imagePath)

    const longProject: Project = {
      id: 'proj_cancel',
      name: 'Cancel Test',
      schemaVersion: 1,
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
      settings: {
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        audioSampleRate: 48000
      },
      assets: [aImg],
      tracks: [
        {
          id: 'v1',
          type: 'video',
          name: 'Video 1',
          order: 0,
          muted: false,
          hidden: false,
          clips: [
            {
              id: 'c_long',
              assetId: aImg.id,
              timelineStartUs: 0,
              sourceStartUs: 0,
              sourceEndUs: 60_000_000, // 60s 1080p slow render gives plenty of time to cancel
              playbackRate: 1
            }
          ]
        }
      ]
    }

    let resolveDone!: (ev: ExportCompletedEvent) => void
    const donePromise = new Promise<ExportCompletedEvent>((resolve) => {
      resolveDone = resolve
    })

    const started = await service.startExport({
      project: longProject,
      settings: {
        outputPath: cancelOut,
        width: 1920,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'high',
        audioSampleRate: 48000,
        audioBitrateKbps: 192,
        overwriteConfirmed: true
      },
      onProgress: () => undefined,
      onCompleted: (ev) => resolveDone(ev)
    })

    // Concurrent export must be rejected while active.
    await expect(
      service.startExport({
        project: longProject,
        settings: {
          outputPath: path.join(tempDir, 'second.mp4'),
          width: 1280,
          height: 720,
          fpsNumerator: 30,
          fpsDenominator: 1,
          quality: 'fast',
          audioSampleRate: 48000,
          audioBitrateKbps: 192,
          overwriteConfirmed: true
        },
        onProgress: () => undefined,
        onCompleted: () => undefined
      })
    ).rejects.toMatchObject({ code: 'EXPORT_IN_PROGRESS' })

    expect(service.cancelExport(started.taskId)).toBe(true)
    const result = await donePromise
    expect(result.status).toBe('cancelled')

    // Neither final file nor partial file should exist.
    await expect(fs.stat(cancelOut)).rejects.toThrow()
    const entries = await fs.readdir(tempDir)
    expect(entries.filter((f) => f.includes('.partial.mp4'))).toHaveLength(0)
  }, 30_000)
})
