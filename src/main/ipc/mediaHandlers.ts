import { BrowserWindow, dialog } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { SUPPORTED_MEDIA_EXTENSIONS } from '@shared/constants'
import {
  CheckAssetsRequestSchema,
  CreatePreviewStreamRequestSchema,
  EmptyPayloadSchema,
  GetFrameThumbnailRequestSchema,
  GetThumbnailRequestSchema,
  ReleasePreviewStreamRequestSchema,
  RelinkMediaRequestSchema,
  type CheckAssetsResponse,
  type CreatePreviewStreamResponse,
  type FrameThumbnailResponse,
  type MediaImportResult,
  type RelinkMediaResult,
  type ThumbnailResponse
} from '@shared/schemas'
import {
  analyzeMediaBatch,
  analyzeMediaFile,
  checkAssetsAvailability
} from '../services/mediaAnalysis'
import { IpcAppError } from '../services/fileUtils'
import type { MediaStreamRegistry } from '../services/mediaProtocol'
import type { ThumbnailService } from '../services/thumbnailService'
import { registerValidatedIpcHandler } from './validation'

function resolveTargetWindow(sender: Electron.WebContents): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(sender) ?? undefined
}

function stripLeadingDot(ext: string): string {
  return ext.startsWith('.') ? ext.slice(1) : ext
}

export function registerMediaHandlers(
  thumbnailService: ThumbnailService,
  mediaStreamRegistry: MediaStreamRegistry
): void {
  const videoExts = SUPPORTED_MEDIA_EXTENSIONS.video.map(stripLeadingDot)
  const audioExts = SUPPORTED_MEDIA_EXTENSIONS.audio.map(stripLeadingDot)
  const imageExts = SUPPORTED_MEDIA_EXTENSIONS.image.map(stripLeadingDot)
  const allExts = [...videoExts, ...audioExts, ...imageExts]

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.importDialog,
    schema: EmptyPayloadSchema,
    handler: async (event): Promise<MediaImportResult> => {
      const win = resolveTargetWindow(event.sender)
      const options: Electron.OpenDialogOptions = {
        title: 'Import Media Files',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'All Supported Media', extensions: allExts },
          { name: 'Video Files', extensions: videoExts },
          { name: 'Audio Files', extensions: audioExts },
          { name: 'Image Files', extensions: imageExts },
          { name: 'All Files', extensions: ['*'] }
        ]
      }

      const selection = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)

      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, imported: [], failed: [] }
      }

      const { imported, failed } = await analyzeMediaBatch(selection.filePaths)
      // Authorize verified imported media paths for token-gated preview streaming.
      mediaStreamRegistry.authorizePaths(imported.map((asset) => asset.path))

      return {
        canceled: false,
        imported,
        failed
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.relinkDialog,
    schema: RelinkMediaRequestSchema,
    handler: async (event, payload): Promise<RelinkMediaResult> => {
      const win = resolveTargetWindow(event.sender)
      const typeExts =
        payload.expectedMediaType === 'video'
          ? videoExts
          : payload.expectedMediaType === 'audio'
            ? audioExts
            : imageExts
      const typeLabel =
        payload.expectedMediaType === 'video'
          ? 'Video Files'
          : payload.expectedMediaType === 'audio'
            ? 'Audio Files'
            : 'Image Files'

      const options: Electron.OpenDialogOptions = {
        title: `Relink Missing ${payload.expectedMediaType[0]?.toUpperCase()}${payload.expectedMediaType.slice(1)}`,
        properties: ['openFile'],
        filters: [
          { name: typeLabel, extensions: typeExts },
          { name: 'All Files', extensions: ['*'] }
        ]
      }

      const selection = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)

      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, asset: null }
      }

      const replacementPath = selection.filePaths[0]
      if (!replacementPath) {
        return { canceled: true, asset: null }
      }

      const analyzed = await analyzeMediaFile(replacementPath, {
        generateId: () => payload.assetId
      })

      if (analyzed.mediaType !== payload.expectedMediaType) {
        throw new IpcAppError(
          'UNSUPPORTED_MEDIA',
          `Selected file is ${analyzed.mediaType}, but the missing asset is ${payload.expectedMediaType}.`
        )
      }

      mediaStreamRegistry.authorizePaths([analyzed.path])

      return {
        canceled: false,
        asset: analyzed
      }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.getThumbnail,
    schema: GetThumbnailRequestSchema,
    handler: async (_event, payload): Promise<ThumbnailResponse> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError('PERMISSION_DENIED', 'Thumbnail access denied for unauthorized media path.')
      }
      return thumbnailService.getThumbnail(payload)
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.getFrameThumbnail,
    schema: GetFrameThumbnailRequestSchema,
    handler: async (_event, payload): Promise<FrameThumbnailResponse> => {
      if (!mediaStreamRegistry.isAuthorizedPath(payload.filePath)) {
        throw new IpcAppError('PERMISSION_DENIED', 'Frame thumbnail access denied for unauthorized media path.')
      }
      return thumbnailService.getFrameThumbnail(payload)
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.checkAssets,
    schema: CheckAssetsRequestSchema,
    handler: async (_event, payload): Promise<CheckAssetsResponse> => {
      const availability = await checkAssetsAvailability(payload.assets)
      return { availability }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.createPreviewStream,
    schema: CreatePreviewStreamRequestSchema,
    handler: async (_event, payload): Promise<CreatePreviewStreamResponse> =>
      mediaStreamRegistry.createStream(payload.filePath)
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.media.releasePreviewStream,
    schema: ReleasePreviewStreamRequestSchema,
    handler: (_event, payload): { released: boolean } => ({
      released: mediaStreamRegistry.releaseToken(payload.token)
    })
  })
}
