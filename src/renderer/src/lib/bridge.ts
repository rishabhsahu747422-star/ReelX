import type { IpcResult } from '@shared/ipc'
import type { RecentProjectEntry } from '@shared/project'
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
} from '@shared/schemas'

function getApi(): Window['reelx'] {
  if (typeof window === 'undefined' || !window.reelx) {
    throw new Error('ReelX preload bridge is unavailable.')
  }
  return window.reelx
}

export const bridge = {
  getAppInfo: (): Promise<IpcResult<AppInfoResponse>> => getApi().app.getInfo(),
  getDiagnostics: (): Promise<IpcResult<SystemDiagnostics>> => getApi().app.getDiagnostics(),
  ping: (nonce: string): Promise<IpcResult<PingResponse>> => getApi().app.ping({ nonce }),
  minimizeWindow: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.minimize(),
  toggleMaximizeWindow: (): Promise<IpcResult<WindowStateResponse>> =>
    getApi().window.toggleMaximize(),
  closeWindow: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.close(),
  forceCloseWindow: (): Promise<IpcResult<{ closing: true }>> => getApi().window.forceClose(),
  getWindowState: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.getState(),
  onWindowStateChanged: (listener: (state: WindowStateResponse) => void): (() => void) =>
    getApi().window.onStateChanged(listener),
  onWindowCloseRequested: (listener: () => void): (() => void) =>
    getApi().window.onCloseRequested(listener),
  project: {
    create: (payload: CreateProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.create(payload),
    open: (payload: OpenProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.open(payload),
    openDialog: (): Promise<IpcResult<ProjectDocumentResult | null>> =>
      getApi().project.openDialog(),
    pickFolder: (): Promise<IpcResult<PickFolderResponse>> => getApi().project.pickFolder(),
    save: (payload: SaveProjectRequest): Promise<IpcResult<ProjectDocumentResult>> =>
      getApi().project.save(payload),
    saveAs: (payload: SaveProjectAsRequest): Promise<IpcResult<ProjectDocumentResult | null>> =>
      getApi().project.saveAs(payload),
    listRecent: (): Promise<IpcResult<RecentProjectEntry[]>> => getApi().project.listRecent(),
    removeRecent: (payload: RemoveRecentProjectRequest): Promise<IpcResult<RecentProjectEntry[]>> =>
      getApi().project.removeRecent(payload),
    setDirty: (payload: SetDirtyStateRequest): Promise<IpcResult<{ isDirty: boolean }>> =>
      getApi().project.setDirty(payload)
  },
  media: {
    importDialog: (): Promise<IpcResult<MediaImportResult>> => getApi().media.importDialog(),
    relinkDialog: (payload: RelinkMediaRequest): Promise<IpcResult<RelinkMediaResult>> =>
      getApi().media.relinkDialog(payload),
    getThumbnail: (payload: GetThumbnailRequest): Promise<IpcResult<ThumbnailResponse>> =>
      getApi().media.getThumbnail(payload),
    checkAssets: (payload: CheckAssetsRequest): Promise<IpcResult<CheckAssetsResponse>> =>
      getApi().media.checkAssets(payload),
    createPreviewStream: (
      payload: CreatePreviewStreamRequest
    ): Promise<IpcResult<CreatePreviewStreamResponse>> =>
      getApi().media.createPreviewStream(payload),
    releasePreviewStream: (
      payload: ReleasePreviewStreamRequest
    ): Promise<IpcResult<{ released: boolean }>> =>
      getApi().media.releasePreviewStream(payload)
  },
  export: {
    pickOutputPath: (payload: PickExportPathRequest): Promise<IpcResult<PickExportPathResponse>> =>
      getApi().export.pickOutputPath(payload),
    checkCapabilities: (): Promise<
      IpcResult<{ libx264: boolean; aac: boolean; ffmpegAvailable: boolean }>
    > => getApi().export.checkCapabilities(),
    start: (payload: StartExportRequest): Promise<IpcResult<StartExportResponse>> =>
      getApi().export.start(payload),
    cancel: (payload: CancelExportRequest): Promise<IpcResult<{ cancelled: boolean }>> =>
      getApi().export.cancel(payload),
    onProgress: (listener: (event: ExportProgressEvent) => void): (() => void) =>
      getApi().export.onProgress(listener),
    onCompleted: (listener: (event: ExportCompletedEvent) => void): (() => void) =>
      getApi().export.onCompleted(listener)
  }
}
