import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { z } from 'zod'
import type { IpcResult } from '@shared/ipc'
import { isTrustedRendererUrl } from '../services/security'
import { IpcAppError } from '../services/fileUtils'
import { logger } from '../services/logger'

interface RegisterHandlerOptions<TSchema extends z.ZodTypeAny, TResponse> {
  channel: string
  schema: TSchema
  handler: (
    event: IpcMainInvokeEvent,
    payload: z.infer<TSchema>
  ) => Promise<TResponse> | TResponse
}

function getRuntimeSecurityContext(): {
  isDev: boolean
  devServerUrl?: string
  prodEntryUrl?: string
} {
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  const prodEntryUrl = pathToFileURL(path.join(__dirname, '../renderer/index.html')).href
  return {
    isDev: Boolean(devServerUrl),
    devServerUrl,
    prodEntryUrl
  }
}

/**
 * Validates sender origin and Zod payload schema before running any IPC handler.
 */
export function registerValidatedIpcHandler<TSchema extends z.ZodTypeAny, TResponse>(
  options: RegisterHandlerOptions<TSchema, TResponse>
): void {
  ipcMain.handle(
    options.channel,
    async (event, rawPayload: unknown): Promise<IpcResult<TResponse>> => {
      const senderUrl = event.senderFrame?.url ?? event.sender.getURL()
      if (!isTrustedRendererUrl(senderUrl, getRuntimeSecurityContext())) {
        logger.warn('ipc', `Rejected IPC call from untrusted sender on ${options.channel}`, {
          senderUrl
        })
        return {
          ok: false,
          error: {
            code: 'UNAUTHORIZED_SENDER',
            message: 'Request origin is not authorized for this IPC channel.'
          }
        }
      }

      const parsed = options.schema.safeParse(rawPayload)
      if (!parsed.success) {
        logger.warn('ipc', `Invalid payload received on ${options.channel}`, {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        })
        return {
          ok: false,
          error: {
            code: 'INVALID_PAYLOAD',
            message: 'IPC request payload failed runtime validation.'
          }
        }
      }

      try {
        const data = await options.handler(event, parsed.data)
        return { ok: true, data }
      } catch (error) {
        if (error instanceof IpcAppError) {
          logger.warn('ipc', `Handled domain error on ${options.channel}`, {
            code: error.code,
            message: error.message
          })
          return {
            ok: false,
            error: {
              code: error.code,
              message: error.message
            }
          }
        }

        const message = error instanceof Error ? error.message : 'Unexpected main-process error.'
        logger.error('ipc', `Handler failure on ${options.channel}`, { message })
        return {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message
          }
        }
      }
    }
  )
}
