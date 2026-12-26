import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_CHANNELS, type IpcResult, type ReelXPreloadApi } from '../shared/ipc'
import type { RecentProjectEntry } from '../shared/project'
import type {
  AppInfoResponse,
  CancelExportRequest,
  CheckAssetsRequest,
  CheckAssetsResponse,
  CreatePreviewStreamRequest,
  CreatePreviewStreamResponse,
  CreateProjectRequest,
  ExportCompletedEvent,
  ExportProgressEvent,
  GetThumbnailRequest,
  MediaImportResult,
  OpenProjectRequest,
  PickExportPathRequest,
  PickExportPathResponse,
  PickFolderResponse,
  PingRequest,
  PingResponse,
  ProjectDocumentResult,
  ReleasePreviewStreamRequest,
  RelinkMediaRequest,
  RelinkMediaResult,
  RemoveRecentProjectRequest,
  SaveProjectAsRequest,
  SaveProjectRequest,
  SetDirtyStateRequest,
  StartExportRequest,
  StartExportResponse,
  SystemDiagnostics,
  ThumbnailResponse,
  WindowStateResponse
} from '../shared/schemas'

const api: ReelXPreloadApi = {
  app: {
    getInfo: (): Promise<IpcResult<AppInfoResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.app.getInfo),
    getDiagnostics: (): Promise<IpcResult<SystemDiagnostics>> =>
      ipcRenderer.invoke(IPC_CHANNELS.app.getDiagnostics),
    ping: (payload: PingRequest): Promise<IpcResult<PingResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.app.ping, payload)
  },
  window: {
    minimize: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.minimize),
    toggleMaximize: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.toggleMaximize),
    close: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.close),
    forceClose: (): Promise<IpcResult<{ closing: true }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.forceClose),
    getState: (): Promise<IpcResult<WindowStateResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.window.getState),
    onStateChanged: (listener: (state: WindowStateResponse) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, state: WindowStateResponse): void => {
        listener(state)
      }
      ipcRenderer.on(IPC_CHANNELS.window.stateChanged, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.window.stateChanged, handler)
      }
    },
    onCloseRequested: (listener: () => void): (() => void) => {
      const handler = (): void => {
        listener()
      }
      ipcRenderer.on(IPC_CHANNELS.window.closeRequested, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.window.closeRequested, handler)
      }
    }
  },
  project: {
    create: (payload: CreateProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.create, payload),
    open: (payload: OpenProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.open, payload),
    openDialog: (): Promise<IpcResult<ProjectDocumentResult | null>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.openDialog),
    pickFolder: (): Promise<IpcResult<PickFolderResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.pickFolder),
    save: (payload: SaveProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.save, payload),
    saveAs: (payload: SaveProjectAsRequest): Promise<IpcResult<ProjectDocumentResult | null>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.saveAs, payload),
    listRecent: (): Promise<IpcResult<RecentProjectEntry[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.listRecent),
    removeRecent: (payload: RemoveRecentProjectRequest): Promise<IpcResult<RecentProjectEntry[]>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.removeRecent, payload),
    setDirty: (payload: SetDirtyStateRequest): Promise<IpcResult<{ isDirty: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.project.setDirty, payload)
  },
  media: {
    importDialog: (): Promise<IpcResult<MediaImportResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.importDialog),
    relinkDialog: (payload: RelinkMediaRequest): Promise<IpcResult<RelinkMediaResult>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.relinkDialog, payload),
    getThumbnail: (payload: GetThumbnailRequest): Promise<IpcResult<ThumbnailResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.getThumbnail, payload),
    checkAssets: (payload: CheckAssetsRequest): Promise<IpcResult<CheckAssetsResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.checkAssets, payload),
    createPreviewStream: (
      payload: CreatePreviewStreamRequest
    ): Promise<IpcResult<CreatePreviewStreamResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.createPreviewStream, payload),
    releasePreviewStream: (
      payload: ReleasePreviewStreamRequest
    ): Promise<IpcResult<{ released: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.media.releasePreviewStream, payload)
  },
  export: {
    pickOutputPath: (payload: PickExportPathRequest): Promise<IpcResult<PickExportPathResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.pickOutputPath, payload),
    checkCapabilities: (): Promise<
      IpcResult<{ libx264: boolean; aac: boolean; ffmpegAvailable: boolean }>
    > => ipcRenderer.invoke(IPC_CHANNELS.export.checkCapabilities),
    start: (payload: StartExportRequest): Promise<IpcResult<StartExportResponse>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.start, payload),
    cancel: (payload: CancelExportRequest): Promise<IpcResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke(IPC_CHANNELS.export.cancel, payload),
    onProgress: (listener: (event: ExportProgressEvent) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: ExportProgressEvent): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.export.progress, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.export.progress, handler)
      }
    },
    onCompleted: (listener: (event: ExportCompletedEvent) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: ExportCompletedEvent): void => {
        listener(data)
      }
      ipcRenderer.on(IPC_CHANNELS.export.completed, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC_CHANNELS.export.completed, handler)
      }
    }
  }
}

contextBridge.exposeInMainWorld('reelx', api)
