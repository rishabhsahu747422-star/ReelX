import { describe, expect, it } from 'vitest'
import {
  CancelExportRequestSchema,
  CheckAssetsRequestSchema,
  CreatePreviewStreamRequestSchema,
  CreateProjectRequestSchema,
  EmptyPayloadSchema,
  GetThumbnailRequestSchema,
  OpenProjectRequestSchema,
  PickExportPathRequestSchema,
  PingRequestSchema,
  ReleasePreviewStreamRequestSchema,
  RelinkMediaRequestSchema,
  SaveProjectRequestSchema,
  SetDirtyStateRequestSchema,
  SystemDiagnosticsSchema
} from '../src/shared/schemas'
import { ExportSettingsSchema } from '../src/shared/export'

describe('IPC payload validation schemas', () => {
  it('accepts valid empty payloads for parameterless channels', () => {
    expect(EmptyPayloadSchema.safeParse(undefined).success).toBe(true)
    expect(EmptyPayloadSchema.safeParse(null).success).toBe(true)
    expect(EmptyPayloadSchema.safeParse({}).success).toBe(true)
  })

  it('rejects unexpected properties on strict empty payloads', () => {
    expect(EmptyPayloadSchema.safeParse({ cmd: 'calc.exe' }).success).toBe(false)
    expect(EmptyPayloadSchema.safeParse('arbitrary').success).toBe(false)
  })

  it('accepts valid ping nonce payloads', () => {
    const result = PingRequestSchema.safeParse({ nonce: 'ping_abc123' })
    expect(result.success).toBe(true)
  })

  it('rejects invalid or injection-like ping payloads', () => {
    expect(PingRequestSchema.safeParse({ nonce: '' }).success).toBe(false)
    expect(PingRequestSchema.safeParse({ nonce: 'bad; rm -rf /' }).success).toBe(false)
    expect(PingRequestSchema.safeParse({ nonce: 'ok', extra: true }).success).toBe(false)
    expect(PingRequestSchema.safeParse(null).success).toBe(false)
  })

  it('validates complete SystemDiagnostics structure', () => {
    const valid = {
      appName: 'ReelX',
      appVersion: '0.1.0',
      isPackaged: false,
      platform: 'win32',
      osRelease: '10.0.26300',
      arch: 'x64',
      electronVersion: '45.8.2',
      chromeVersion: '130.0.0',
      nodeVersion: '24.14.0',
      ffmpeg: {
        name: 'ffmpeg',
        available: true,
        versionLine: 'ffmpeg version 9.0.2',
        error: null
      },
      ffprobe: {
        name: 'ffprobe',
        available: true,
        versionLine: 'ffprobe version 9.0.2',
        error: null
      },
      security: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        cspEnabled: true
      },
      checkedAt: new Date().toISOString()
    }

    expect(SystemDiagnosticsSchema.safeParse(valid).success).toBe(true)
    expect(
      SystemDiagnosticsSchema.safeParse({ ...valid, unexpectedField: 123 }).success
    ).toBe(false)
  })

  it('validates M2 project IPC request schemas and rejects malformed inputs', () => {
    expect(
      CreateProjectRequestSchema.safeParse({
        name: 'My Video',
        directory: 'C:\\Videos',
        settings: {
          width: 1920,
          height: 1080,
          fpsNumerator: 30000,
          fpsDenominator: 1001,
          audioSampleRate: 48000
        }
      }).success
    ).toBe(true)

    // Reject null bytes and extra fields
    expect(
      OpenProjectRequestSchema.safeParse({ filePath: 'C:\\Videos\\a\0b.reelx.json' }).success
    ).toBe(false)
    expect(
      CreateProjectRequestSchema.safeParse({
        name: 'Bad',
        directory: 'C:\\Videos',
        settings: {
          width: 1920,
          height: 1080,
          fpsNumerator: 0,
          fpsDenominator: 1,
          audioSampleRate: 48000
        }
      }).success
    ).toBe(false)
    expect(
      SaveProjectRequestSchema.safeParse({
        filePath: 'C:\\Videos\\bad.reelx.json',
        project: { schemaVersion: 1 }
      }).success
    ).toBe(false)
    expect(SetDirtyStateRequestSchema.safeParse({ isDirty: true }).success).toBe(true)
    expect(SetDirtyStateRequestSchema.safeParse({ isDirty: 'yes' }).success).toBe(false)
  })

  it('validates M3 media IPC request schemas and rejects invalid payloads', () => {
    expect(
      GetThumbnailRequestSchema.safeParse({
        assetId: 'asset_1',
        filePath: 'C:\\Clips\\video.mp4',
        mediaType: 'video',
        durationUs: 5_000_000
      }).success
    ).toBe(true)

    expect(
      GetThumbnailRequestSchema.safeParse({
        assetId: 'asset_1',
        filePath: 'C:\\Clips\\bad\0.mp4',
        mediaType: 'video',
        durationUs: 5_000_000
      }).success
    ).toBe(false)

    expect(
      GetThumbnailRequestSchema.safeParse({
        assetId: 'asset_1',
        filePath: 'C:\\Clips\\video.mp4',
        mediaType: 'video',
        durationUs: -10
      }).success
    ).toBe(false)

    expect(
      CheckAssetsRequestSchema.safeParse({
        assets: [{ id: 'a1', path: 'C:\\Clips\\a.mp4' }]
      }).success
    ).toBe(true)

    expect(
      CheckAssetsRequestSchema.safeParse({
        assets: [{ id: 'a1', path: 'C:\\Clips\\a.mp4', extra: true }]
      }).success
    ).toBe(false)
  })

  it('validates M4 preview stream IPC request schemas', () => {
    expect(
      CreatePreviewStreamRequestSchema.safeParse({ filePath: 'C:\\Clips\\sample.mp4' }).success
    ).toBe(true)
    expect(
      CreatePreviewStreamRequestSchema.safeParse({ filePath: 'C:\\Clips\\bad\0.mp4' }).success
    ).toBe(false)
    expect(
      ReleasePreviewStreamRequestSchema.safeParse({
        token: '0123456789abcdef0123456789abcdef'
      }).success
    ).toBe(true)
    expect(
      ReleasePreviewStreamRequestSchema.safeParse({ token: '../../etc/passwd' }).success
    ).toBe(false)
  })

  it('validates M8 relink media IPC request schema', () => {
    expect(
      RelinkMediaRequestSchema.safeParse({
        assetId: 'asset_123',
        expectedMediaType: 'video'
      }).success
    ).toBe(true)
    expect(
      RelinkMediaRequestSchema.safeParse({
        assetId: '',
        expectedMediaType: 'video'
      }).success
    ).toBe(false)
    expect(
      RelinkMediaRequestSchema.safeParse({
        assetId: 'asset_123',
        expectedMediaType: 'script'
      }).success
    ).toBe(false)
    expect(
      RelinkMediaRequestSchema.safeParse({
        assetId: 'asset_123',
        expectedMediaType: 'video',
        path: 'C:\\evil.mp4'
      }).success
    ).toBe(false)
  })

  it('validates M7 export IPC request and settings schemas', () => {
    expect(PickExportPathRequestSchema.safeParse({ defaultFileName: 'final.mp4' }).success).toBe(
      true
    )
    expect(CancelExportRequestSchema.safeParse({ taskId: 'exp_abc123' }).success).toBe(true)
    expect(
      ExportSettingsSchema.safeParse({
        outputPath: 'C:\\Exports\\video.mp4',
        width: 1920,
        height: 1080,
        fpsNumerator: 30000,
        fpsDenominator: 1001,
        quality: 'balanced',
        audioSampleRate: 48000,
        audioBitrateKbps: 192,
        overwriteConfirmed: true
      }).success
    ).toBe(true)

    // Reject odd dimensions (invalid for yuv420p) and non-MP4 outputs
    expect(
      ExportSettingsSchema.safeParse({
        outputPath: 'C:\\Exports\\video.avi',
        width: 1921,
        height: 1080,
        fpsNumerator: 30,
        fpsDenominator: 1,
        quality: 'balanced',
        audioSampleRate: 48000,
        audioBitrateKbps: 192,
        overwriteConfirmed: true
      }).success
    ).toBe(false)
  })
})
