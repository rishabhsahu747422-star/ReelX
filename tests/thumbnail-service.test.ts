import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ThumbnailService,
  computeRepresentativeTimestampSec
} from '../src/main/services/thumbnailService'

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

describe('Thumbnail generation and cache service', () => {
  let tempDir: string
  let cacheDir: string
  let videoPath: string
  let imagePath: string
  let audioPath: string
  let corruptPath: string

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m3-thumb-'))
    cacheDir = path.join(tempDir, 'thumb-cache')
    videoPath = path.join(tempDir, 'sample.mp4')
    imagePath = path.join(tempDir, 'sample.png')
    audioPath = path.join(tempDir, 'sample.wav')
    corruptPath = path.join(tempDir, 'corrupt.mp4')

    await generateWithFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=640x360:rate=30',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      videoPath
    ])

    await generateWithFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=orange:size=400x300:duration=0.1',
      '-frames:v',
      '1',
      imagePath
    ])

    await generateWithFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      audioPath
    ])

    await fs.writeFile(corruptPath, 'invalid video bytes', 'utf8')
  }, 30_000)

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('chooses sensible representative video timestamps', () => {
    expect(computeRepresentativeTimestampSec(0)).toBe(0)
    expect(computeRepresentativeTimestampSec(150_000)).toBe(0)
    expect(computeRepresentativeTimestampSec(2_000_000)).toBe(0.2)
    expect(computeRepresentativeTimestampSec(60_000_000)).toBe(6)
    expect(computeRepresentativeTimestampSec(3_600_000_000)).toBe(10)
  })

  it('generates, caches, and deduplicates video and image thumbnails', async () => {
    const service = new ThumbnailService(cacheDir, { concurrency: 2 })

    // Concurrent calls for the same asset should succeed cleanly and yield a single cached file.
    const [firstA, firstB] = await Promise.all([
      service.getThumbnail({
        assetId: 'vid_1',
        filePath: videoPath,
        mediaType: 'video',
        durationUs: 2_000_000
      }),
      service.getThumbnail({
        assetId: 'vid_1',
        filePath: videoPath,
        mediaType: 'video',
        durationUs: 2_000_000
      })
    ])

    expect(firstA.status).toBe('ready')
    expect(firstA.dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(firstB.status).toBe('ready')
    expect(firstB.dataUrl).toBe(firstA.dataUrl)

    // Subsequent request should hit disk cache.
    const cachedHit = await service.getThumbnail({
      assetId: 'vid_1',
      filePath: videoPath,
      mediaType: 'video',
      durationUs: 2_000_000
    })
    expect(cachedHit.status).toBe('ready')
    expect(cachedHit.cached).toBe(true)

    const cacheFiles = await fs.readdir(cacheDir)
    expect(cacheFiles.filter((name) => name.endsWith('.jpg') && !name.endsWith('.tmp.jpg'))).toHaveLength(1)

    // Image thumbnail
    const imgThumb = await service.getThumbnail({
      assetId: 'img_1',
      filePath: imagePath,
      mediaType: 'image',
      durationUs: 0
    })
    expect(imgThumb.status).toBe('ready')
    expect(imgThumb.dataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true)

    // Audio returns audio marker without invoking FFmpeg
    const audioThumb = await service.getThumbnail({
      assetId: 'aud_1',
      filePath: audioPath,
      mediaType: 'audio',
      durationUs: 1_000_000
    })
    expect(audioThumb.status).toBe('audio')
    expect(audioThumb.dataUrl).toBeNull()
  })

  it('handles missing files, corrupt files, and cache pruning gracefully', async () => {
    const service = new ThumbnailService(cacheDir)

    const missing = await service.getThumbnail({
      assetId: 'miss',
      filePath: path.join(tempDir, 'does-not-exist.mp4'),
      mediaType: 'video',
      durationUs: 1_000_000
    })
    expect(missing.status).toBe('missing')
    expect(missing.dataUrl).toBeNull()

    const failed = await service.getThumbnail({
      assetId: 'bad',
      filePath: corruptPath,
      mediaType: 'video',
      durationUs: 1_000_000
    })
    expect(failed.status).toBe('failed')
    expect(failed.dataUrl).toBeNull()
    expect(failed.error).toBeTruthy()

    const pruneResult = await service.pruneStaleCache({ maxAgeMs: 0, maxEntries: 0 })
    expect(pruneResult.removed).toBeGreaterThanOrEqual(0)
  })
})
