import { describe, expect, it } from 'vitest'
import {
  EmptyPayloadSchema,
  PingRequestSchema,
  SystemDiagnosticsSchema
} from '../src/shared/schemas'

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
})
