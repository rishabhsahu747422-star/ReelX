import { z } from 'zod'
import { IPC_CHANNELS } from '@shared/ipc'
import { ClipEffectsMapSchema } from '@shared/editingTools'
import { ProjectSchema } from '@shared/project'
import { EmptyPayloadSchema } from '@shared/schemas'
import { TextOverlaySchema } from '@shared/textOverlays'
import type { AutosaveService, RecoverySnapshot, RecoverySummary } from '../services/autosaveService'
import { registerValidatedIpcHandler } from './validation'

const SaveRecoveryRequestSchema = z
  .object({
    project: ProjectSchema,
    originalFilePath: z.string().nullable(),
    clipEffects: ClipEffectsMapSchema,
    textOverlays: z.array(TextOverlaySchema).max(200)
  })
  .strict()

const ProjectIdRequestSchema = z
  .object({
    projectId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/)
  })
  .strict()

export function registerAutosaveHandlers(autosaveService: AutosaveService): void {
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.autosave.saveSnapshot,
    schema: SaveRecoveryRequestSchema,
    handler: async (_event, payload): Promise<RecoverySummary> =>
      autosaveService.saveSnapshot(payload)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.autosave.listSnapshots,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<RecoverySummary[]> => autosaveService.listSnapshots()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.autosave.loadSnapshot,
    schema: ProjectIdRequestSchema,
    handler: async (_event, payload): Promise<RecoverySnapshot | null> =>
      autosaveService.loadSnapshot(payload.projectId)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.autosave.discardSnapshot,
    schema: ProjectIdRequestSchema,
    handler: async (_event, payload): Promise<{ discarded: boolean }> => ({
      discarded: await autosaveService.discardSnapshot(payload.projectId)
    })
  })
}
