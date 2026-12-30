import { IPC_CHANNELS } from '@shared/ipc'
import type { ClipEffectsMap, EditingFilterCapabilities, ToolPreset } from '@shared/editingTools'
import type { TextOverlay } from '@shared/textOverlays'
import {
  DeleteProjectEffectsRequestSchema,
  DeleteToolPresetRequestSchema,
  EmptyPayloadSchema,
  GetProjectEffectsRequestSchema,
  GetProjectTextOverlaysRequestSchema,
  SaveProjectEffectsRequestSchema,
  SaveProjectTextOverlaysRequestSchema,
  SaveToolPresetRequestSchema
} from '@shared/schemas'
import type { EditingToolsStore } from '../services/editingToolsStore'
import type { ExportService } from '../services/exportService'
import { registerValidatedIpcHandler } from './validation'

export function registerEditingToolsHandlers(options: {
  editingToolsStore: EditingToolsStore
  exportService: ExportService
}): void {
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.getProjectEffects,
    schema: GetProjectEffectsRequestSchema,
    handler: async (_event, payload): Promise<ClipEffectsMap> =>
      options.editingToolsStore.getProjectEffects(payload.projectId)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.saveProjectEffects,
    schema: SaveProjectEffectsRequestSchema,
    handler: async (_event, payload): Promise<ClipEffectsMap> =>
      options.editingToolsStore.saveProjectEffects({
        projectId: payload.projectId,
        clipEffects: payload.clipEffects,
        validClipIds: payload.validClipIds
      })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.deleteProjectEffects,
    schema: DeleteProjectEffectsRequestSchema,
    handler: async (_event, payload): Promise<{ deleted: boolean }> => ({
      deleted: await options.editingToolsStore.deleteProjectEffects(payload.projectId)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.listPresets,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<ToolPreset[]> => options.editingToolsStore.listPresets()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.savePreset,
    schema: SaveToolPresetRequestSchema,
    handler: async (_event, payload): Promise<ToolPreset> =>
      options.editingToolsStore.savePreset(payload.preset)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.deletePreset,
    schema: DeleteToolPresetRequestSchema,
    handler: async (_event, payload): Promise<{ deleted: boolean }> => ({
      deleted: await options.editingToolsStore.deletePreset(payload.presetId)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.getCapabilities,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<EditingFilterCapabilities> =>
      options.exportService.checkFilterCapabilities()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.getProjectTextOverlays,
    schema: GetProjectTextOverlaysRequestSchema,
    handler: async (_event, payload): Promise<TextOverlay[]> =>
      options.editingToolsStore.getProjectTextOverlays(payload.projectId)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.editingTools.saveProjectTextOverlays,
    schema: SaveProjectTextOverlaysRequestSchema,
    handler: async (_event, payload): Promise<TextOverlay[]> =>
      options.editingToolsStore.saveProjectTextOverlays({
        projectId: payload.projectId,
        textOverlays: payload.textOverlays
      })
  })
}
