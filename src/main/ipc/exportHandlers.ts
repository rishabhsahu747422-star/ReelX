import { BrowserWindow, dialog, shell } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import {
  CancelExportRequestSchema,
  EmptyPayloadSchema,
  OpenExportOutputFolderRequestSchema,
  PickExportPathRequestSchema,
  StartExportRequestSchema,
  type PickExportPathResponse,
  type StartExportResponse
} from '@shared/schemas'
import type { ExportCapabilities, ExportService } from '../services/exportService'
import { IpcAppError, fileExists, normalizeAbsolutePath } from '../services/fileUtils'
import type { MediaStreamRegistry } from '../services/mediaProtocol'
import { registerValidatedIpcHandler } from './validation'

function resolveTargetWindow(sender: Electron.WebContents): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(sender) ?? undefined
}

function sanitizeMp4Name(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
  const base = cleaned || 'reelx-export'
  return base.toLowerCase().endsWith('.mp4') ? base : `${base}.mp4`
}

export function registerExportHandlers(
  exportService: ExportService,
  mediaStreamRegistry?: MediaStreamRegistry
): void {
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.export.checkCapabilities,
    schema: EmptyPayloadSchema,
    handler: async (): Promise<ExportCapabilities> => exportService.checkCapabilities()
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.export.pickOutputPath,
    schema: PickExportPathRequestSchema,
    handler: async (event, payload): Promise<PickExportPathResponse> => {
      const win = resolveTargetWindow(event.sender)
      const options: Electron.SaveDialogOptions = {
        title: 'Choose Export Output Location',
        defaultPath: sanitizeMp4Name(payload.defaultFileName),
        filters: [{ name: 'MP4 Video (*.mp4)', extensions: ['mp4'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory']
      }
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)

      if (result.canceled || !result.filePath) {
        return { path: null }
      }
      const finalPath = result.filePath.toLowerCase().endsWith('.mp4')
        ? result.filePath
        : `${result.filePath}.mp4`
      return { path: finalPath }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.export.start,
    schema: StartExportRequestSchema,
    handler: async (event, payload): Promise<StartExportResponse> => {
      if (mediaStreamRegistry) {
        for (const asset of payload.project.assets) {
          if (!mediaStreamRegistry.isAuthorizedPath(asset.path)) {
            throw new IpcAppError(
              'PERMISSION_DENIED',
              `Export access denied for unauthorized media path: ${asset.path}`
            )
          }
        }
      }
      const sender = event.sender
      return exportService.startExport({
        project: payload.project,
        settings: payload.settings,
        clipEffectsByClipId: payload.clipEffectsByClipId,
        textOverlays: payload.textOverlays,
        preferNvenc: payload.preferNvenc,
        onProgress: (progress) => {
          if (!sender.isDestroyed()) {
            sender.send(IPC_CHANNELS.export.progress, progress)
          }
        },
        onCompleted: (completed) => {
          if (!sender.isDestroyed()) {
            sender.send(IPC_CHANNELS.export.completed, completed)
          }
        }
      })
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.export.cancel,
    schema: CancelExportRequestSchema,
    handler: (_event, payload): { cancelled: boolean } => ({
      cancelled: exportService.cancelExport(payload.taskId)
    })
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.export.openOutputFolder,
    schema: OpenExportOutputFolderRequestSchema,
    handler: async (_event, payload): Promise<{ opened: boolean }> => {
      const normalized = normalizeAbsolutePath(payload.filePath)
      if (!normalized.toLowerCase().endsWith('.mp4')) {
        throw new IpcAppError('INVALID_PATH', 'Only exported .mp4 output paths can be revealed.')
      }
      if (!(await fileExists(normalized))) {
        throw new IpcAppError('FILE_NOT_FOUND', 'Exported file could not be found on disk.')
      }
      shell.showItemInFolder(normalized)
      return { opened: true }
    }
  })
}
