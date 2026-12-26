import { app } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { APP_INFO } from '@shared/constants'
import {
  EmptyPayloadSchema,
  PingRequestSchema,
  type AppInfoResponse,
  type PingResponse,
  type SystemDiagnostics
} from '@shared/schemas'
import { collectSystemDiagnostics } from '../services/diagnostics'
import { registerValidatedIpcHandler } from './validation'

export function registerAppHandlers(): void {
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.app.getInfo,
    schema: EmptyPayloadSchema,
    handler: (): AppInfoResponse => ({
      name: APP_INFO.name,
      version: app.getVersion(),
      phase: APP_INFO.phase,
      milestone: APP_INFO.currentMilestone,
      platform: process.platform
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.app.getDiagnostics,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<SystemDiagnostics> => collectSystemDiagnostics()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.app.ping,
    schema: PingRequestSchema,
    handler: (_event, payload): PingResponse => ({
      ok: true,
      nonce: payload.nonce,
      timestamp: new Date().toISOString()
    })
  })
}
