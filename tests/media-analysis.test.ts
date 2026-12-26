import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  analyzeMediaBatch,
  analyzeMediaFile,
  checkAssetsAvailability,
  parseFfprobeOutput,
  parseRationalFrameRate
} from '../src/main/services/mediaAnalysis'

function generateWithFfmpeg(args: string[]): Promise<void> {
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
      else reject(new Error(`ffmpeg exited ${code}: ${stderr}`))
    })
  })
}

describe('FFprobe parsing and real media analysis', () => {
  let tempDir: string
  let videoPath: string
  let audioPath: string
  let imagePath: string
  let fakeMp4Path: string
  let emptyPath: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m3-media- '))
    videoPath = path.join(tempDir, 'sample clip.mp4')
    audioPath = path.join(tempDir, 'tone sample.wav')
    imagePath = path.join(tempDir, 'still frame.png')
    fakeMp4Path = path.join(tempDir, 'corrupt.mp4')
    emptyPath = path.join(tempDir, 'empty.mp4')

    await generateWithFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1.5:size=640x360:rate=30000/1001',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1.5:sample_rate=48000',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      videoPath
    ])

    await generateWithFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=523:duration=1.2:sample_rate=44100',
      '-ac',
      '2',
      audioPath
    ])

    await generateWithFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=steelblue:size=320x180:duration=0.1',
      '-frames:v',
      '1',
      imagePath
    ])

    await fs.writeFile(fakeMp4Path, 'not a real video file', 'utf8')
    await fs.writeFile(emptyPath, '', 'utf8')
  }, 30_000)

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('parses rational frame rates and rejects invalid strings', () => {
    expect(parseRationalFrameRate('30000/1001')).toEqual({ numerator: 30000, denominator: 1001 })
    expect(parseRationalFrameRate('60/1')).toEqual({ numerator: 60, denominator: 1 })
    expect(parseRationalFrameRate('24')).toEqual({ numerator: 24, denominator: 1 })
    expect(parseRationalFrameRate('0/0')).toBeUndefined()
    expect(parseRationalFrameRate('0/1')).toBeUndefined()
    expect(parseRationalFrameRate('invalid')).toBeUndefined()
  })

  it('ignores attached album-art video streams when parsing audio files', () => {
    const asset = parseFfprobeOutput(
      {
        format: { format_name: 'mp3', duration: '12.345' },
        streams: [
          {
            codec_type: 'video',
            codec_name: 'mjpeg',
            width: 500,
            height: 500,
            disposition: { attached_pic: 1 }
          },
          {
            codec_type: 'audio',
            codec_name: 'mp3',
            sample_rate: '44100',
            channels: 2
          }
        ]
      },
      { filePath: 'C:\\Music\\track.mp3', fileSizeBytes: 123456, generateId: () => 'aud_1' }
    )

    expect(asset.mediaType).toBe('audio')
    expect(asset.durationUs).toBe(12_345_000)
    expect(asset.audioCodec).toBe('mp3')
    expect(asset.audioSampleRate).toBe(44100)
    expect(asset.audioChannels).toBe(2)
  })

  it('rejects malformed or streamless FFprobe payloads', () => {
    expect(() =>
      parseFfprobeOutput({ format: {}, streams: [] }, { filePath: 'a.mp4', fileSizeBytes: 10 })
    ).toThrow()
    expect(() =>
      parseFfprobeOutput('invalid', { filePath: 'a.mp4', fileSizeBytes: 10 })
    ).toThrow()
  })

  it('extracts real metadata for video, audio, and image files via FFprobe', async () => {
    const video = await analyzeMediaFile(videoPath)
    expect(video.mediaType).toBe('video')
    expect(video.width).toBe(640)
    expect(video.height).toBe(360)
    expect(video.videoCodec).toBe('h264')
    expect(video.audioCodec).toBe('aac')
    expect(video.fpsNumerator).toBe(30000)
    expect(video.fpsDenominator).toBe(1001)
    expect(video.durationUs).toBeGreaterThan(1_000_000)
    expect(video.fileSizeBytes).toBeGreaterThan(0)

    const audio = await analyzeMediaFile(audioPath)
    expect(audio.mediaType).toBe('audio')
    expect(audio.audioSampleRate).toBe(44100)
    expect(audio.audioChannels).toBe(2)
    expect(audio.durationUs).toBeGreaterThan(1_000_000)

    const image = await analyzeMediaFile(imagePath)
    expect(image.mediaType).toBe('image')
    expect(image.width).toBe(320)
    expect(image.height).toBe(180)
    expect(image.durationUs).toBe(0)
  })

  it('rejects corrupt fake media, empty files, missing files, and missing FFprobe binary', async () => {
    await expect(analyzeMediaFile(fakeMp4Path)).rejects.toMatchObject({
      code: 'UNSUPPORTED_MEDIA'
    })
    await expect(analyzeMediaFile(emptyPath)).rejects.toMatchObject({
      code: 'UNSUPPORTED_MEDIA'
    })
    await expect(analyzeMediaFile(path.join(tempDir, 'nope.mp4'))).rejects.toMatchObject({
      code: 'FILE_NOT_FOUND'
    })
    await expect(
      analyzeMediaFile(videoPath, { ffprobePath: 'definitely-nonexistent-ffprobe-bin' })
    ).rejects.toMatchObject({
      code: 'TOOL_UNAVAILABLE'
    })
  })

  it('isolates failures in batch media analysis and reports availability accurately', async () => {
    const batch = await analyzeMediaBatch([videoPath, fakeMp4Path, audioPath, path.join(tempDir, 'missing.mov')])
    expect(batch.imported).toHaveLength(2)
    expect(batch.failed).toHaveLength(2)

    const availability = await checkAssetsAvailability([
      { id: 'v', path: videoPath },
      { id: 'm', path: path.join(tempDir, 'missing.mov') }
    ])
    expect(availability).toEqual({ v: true, m: false })
  })
})
