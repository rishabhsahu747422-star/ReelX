import { z } from 'zod'

/**
 * Shared Zod schemas for IPC payload validation (SRS §6.4, §8.1, NFR-006).
 * Every incoming IPC payload in the main process must pass its corresponding schema.
 */

export const EmptyPayloadSchema = z.undefined().or(z.null()).or(z.object({}).strict())

export const PingRequestSchema = z
  .object({
    nonce: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/)
  })
  .strict()

export const PingResponseSchema = z
  .object({
    ok: z.literal(true),
    nonce: z.string().min(1).max(64),
    timestamp: z.string().datetime()
  })
  .strict()

export const ToolStatusSchema = z
  .object({
    name: z.enum(['ffmpeg', 'ffprobe']),
    available: z.boolean(),
    versionLine: z.string().nullable(),
    error: z.string().nullable()
  })
  .strict()

export const SecurityStatusSchema = z
  .object({
    contextIsolation: z.boolean(),
    nodeIntegration: z.boolean(),
    sandbox: z.boolean(),
    cspEnabled: z.boolean()
  })
  .strict()

export const SystemDiagnosticsSchema = z
  .object({
    appName: z.string().min(1),
    appVersion: z.string().min(1),
    isPackaged: z.boolean(),
    platform: z.string().min(1),
    osRelease: z.string().min(1),
    arch: z.string().min(1),
    electronVersion: z.string().min(1),
    chromeVersion: z.string().min(1),
    nodeVersion: z.string().min(1),
    ffmpeg: ToolStatusSchema,
    ffprobe: ToolStatusSchema,
    security: SecurityStatusSchema,
    checkedAt: z.string().datetime()
  })
  .strict()

export const AppInfoResponseSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    phase: z.string().min(1),
    milestone: z.string().min(1),
    platform: z.string().min(1)
  })
  .strict()

export const WindowStateResponseSchema = z
  .object({
    isMaximized: z.boolean()
  })
  .strict()

export const IpcErrorSchema = z
  .object({
    code: z.enum(['INVALID_PAYLOAD', 'UNAUTHORIZED_SENDER', 'INTERNAL_ERROR']),
    message: z.string().min(1)
  })
  .strict()

export type PingRequest = z.infer<typeof PingRequestSchema>
export type PingResponse = z.infer<typeof PingResponseSchema>
export type ToolStatus = z.infer<typeof ToolStatusSchema>
export type SecurityStatus = z.infer<typeof SecurityStatusSchema>
export type SystemDiagnostics = z.infer<typeof SystemDiagnosticsSchema>
export type AppInfoResponse = z.infer<typeof AppInfoResponseSchema>
export type WindowStateResponse = z.infer<typeof WindowStateResponseSchema>
export type IpcError = z.infer<typeof IpcErrorSchema>
