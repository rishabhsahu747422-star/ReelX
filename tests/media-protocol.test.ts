import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  MediaStreamRegistry,
  extractPreviewToken,
  getVideoMimeType,
  handlePreviewMediaRequest,
  parseByteRangeHeader
} from '../src/main/services/mediaProtocol'

function generateTestVideo(outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1.2:size=320x180:rate=24',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        outputPath
      ],
      { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
    )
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

describe('Token-gated local media streaming protocol and security', () => {
  let tempDir: string
  let videoPath: string
  let videoBytes: Buffer

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-m4-stream-'))
    videoPath = path.join(tempDir, 'preview test.mp4')
    await generateTestVideo(videoPath)
    videoBytes = await fs.readFile(videoPath)
  }, 30_000)

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('parses HTTP Byte-Range headers strictly', () => {
    expect(parseByteRangeHeader(null, 1000)).toEqual({ kind: 'full' })
    expect(parseByteRangeHeader('bytes=0-99', 1000)).toEqual({ kind: 'range', start: 0, end: 99 })
    expect(parseByteRangeHeader('bytes=900-', 1000)).toEqual({ kind: 'range', start: 900, end: 999 })
    expect(parseByteRangeHeader('bytes=-100', 1000)).toEqual({ kind: 'range', start: 900, end: 999 })
    expect(parseByteRangeHeader('bytes=0-5000', 1000)).toEqual({ kind: 'range', start: 0, end: 999 })
    expect(parseByteRangeHeader('bytes=1000-', 1000)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRangeHeader('bytes=500-100', 1000)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRangeHeader('bytes=-', 1000)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRangeHeader('items=0-5', 1000)).toEqual({ kind: 'unsatisfiable' })
  })

  it('extracts only valid 32-hex capability tokens and blocks traversal attempts', () => {
    const valid = '0123456789abcdef0123456789abcdef'
    expect(extractPreviewToken(`reelx-media://asset/${valid}`)).toBe(valid)
    expect(extractPreviewToken(`reelx-media://other/${valid}`)).toBeNull()
    expect(extractPreviewToken(`http://asset/${valid}`)).toBeNull()
    expect(extractPreviewToken('reelx-media://asset/../../Windows/win.ini')).toBeNull()
    expect(extractPreviewToken('reelx-media://asset/C:/secret.txt')).toBeNull()
    expect(extractPreviewToken('reelx-media://asset/short')).toBeNull()
  })

  it('maps video, audio, and image MIME types accurately', () => {
    expect(getVideoMimeType('clip.mp4')).toBe('video/mp4')
    expect(getVideoMimeType('clip.mov')).toBe('video/quicktime')
    expect(getVideoMimeType('clip.webm')).toBe('video/webm')
    expect(getVideoMimeType('clip.mkv')).toBe('video/x-matroska')
    expect(getVideoMimeType('track.mp3')).toBe('audio/mpeg')
    expect(getVideoMimeType('track.wav')).toBe('audio/wav')
    expect(getVideoMimeType('still.png')).toBe('image/png')
    expect(getVideoMimeType('still.jpg')).toBe('image/jpeg')
    expect(getVideoMimeType('still.webp')).toBe('image/webp')
    expect(getVideoMimeType('clip.unknown')).toBe('application/octet-stream')
  })

  it('blocks unauthorized paths from obtaining stream tokens', async () => {
    const registry = new MediaStreamRegistry()
    await expect(registry.createStream(videoPath)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED'
    })
  })

  it('streams authorized local videos with HTTP 200, 206 byte ranges, 416, HEAD, and revocation', async () => {
    const registry = new MediaStreamRegistry()
    registry.authorizePaths([videoPath])

    const streamA = await registry.createStream(videoPath)
    const streamB = await registry.createStream(videoPath)
    expect(streamA.token).toBe(streamB.token)
    expect(streamA.url).toBe(`reelx-media://asset/${streamA.token}`)
    // Ensure filesystem path never leaks in the stream URL.
    expect(streamA.url).not.toContain('preview')
    expect(streamA.url).not.toContain(tempDir)

    // Full GET
    const fullRes = await handlePreviewMediaRequest(new Request(streamA.url), registry)
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('Content-Type')).toBe('video/mp4')
    expect(fullRes.headers.get('Accept-Ranges')).toBe('bytes')
    expect(Number(fullRes.headers.get('Content-Length'))).toBe(videoBytes.length)
    const fullBody = Buffer.from(await fullRes.arrayBuffer())
    expect(fullBody.equals(videoBytes)).toBe(true)

    // Partial GET (first 1024 bytes)
    const rangeRes = await handlePreviewMediaRequest(
      new Request(streamA.url, { headers: { range: 'bytes=0-1023' } }),
      registry
    )
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('Content-Range')).toBe(`bytes 0-1023/${videoBytes.length}`)
    const rangeBody = Buffer.from(await rangeRes.arrayBuffer())
    expect(rangeBody.equals(videoBytes.subarray(0, 1024))).toBe(true)

    // Suffix GET (last 256 bytes)
    const suffixRes = await handlePreviewMediaRequest(
      new Request(streamA.url, { headers: { range: 'bytes=-256' } }),
      registry
    )
    expect(suffixRes.status).toBe(206)
    const suffixBody = Buffer.from(await suffixRes.arrayBuffer())
    expect(suffixBody.equals(videoBytes.subarray(videoBytes.length - 256))).toBe(true)

    // Out-of-bounds range -> 416
    const badRangeRes = await handlePreviewMediaRequest(
      new Request(streamA.url, { headers: { range: `bytes=${videoBytes.length + 10}-` } }),
      registry
    )
    expect(badRangeRes.status).toBe(416)

    // HEAD request -> empty body
    const headRes = await handlePreviewMediaRequest(
      new Request(streamA.url, { method: 'HEAD' }),
      registry
    )
    expect(headRes.status).toBe(200)
    expect((await headRes.arrayBuffer()).byteLength).toBe(0)

    // Disallowed HTTP method -> 405
    const postRes = await handlePreviewMediaRequest(
      new Request(streamA.url, { method: 'POST' }),
      registry
    )
    expect(postRes.status).toBe(405)

    // Release token -> subsequent request denied with 404
    expect(registry.releaseToken(streamA.token)).toBe(true)
    const revokedRes = await handlePreviewMediaRequest(new Request(streamA.url), registry)
    expect(revokedRes.status).toBe(404)

    // Re-authorize, issue token, then revokePath removes both token and path authorization
    const streamC = await registry.createStream(videoPath)
    expect(registry.revokePath(videoPath)).toBe(true)
    expect(registry.isAuthorizedPath(videoPath)).toBe(false)
    expect(registry.resolveToken(streamC.token)).toBeNull()
    await expect(registry.createStream(videoPath)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED'
    })
  })
})
