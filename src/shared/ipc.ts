import type { RecentProjectEntry } from './project'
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
  IpcError,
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
} from './schemas'

/**
 * Versioned IPC channel names shared by main, preload, and renderer.
 * Future milestones will add export:* and task:* namespaces here.
 */
export const IPC_CHANNELS = {
  app: {
    getInfo: 'app:v1:get-info',
    getDiagnostics: 'app:v1:get-diagnostics',
    ping: 'app:v1:ping'
  },
  window: {
    minimize: 'window:v1:minimize',
    toggleMaximize: 'window:v1:toggle-maximize',
    close: 'window:v1:close',
    forceClose: 'window:v1:force-close',
    getState: 'window:v1:get-state',
    stateChanged: 'window:v1:state-changed',
    closeRequested: 'window:v1:close-requested'
  },
  project: {
    create: 'project:v1:create',
    open: 'project:v1:open',
    openDialog: 'project:v1:open-dialog',
    pickFolder: 'project:v1:pick-folder',
    save: 'project:v1:save',
    saveAs: 'project:v1:save-as',
    listRecent: 'project:v1:list-recent',
    removeRecent: 'project:v1:remove-recent',
    setDirty: 'project:v1:set-dirty'
  },
  media: {
    importDialog: 'media:v1:import-dialog',
    relinkDialog: 'media:v1:relink-dialog',
    getThumbnail: 'media:v1:get-thumbnail',
    checkAssets: 'media:v1:check-assets',
    createPreviewStream: 'media:v1:create-preview-stream',
    releasePreviewStream: 'media:v1:release-preview-stream'
  },
  export: {
    pickOutputPath: 'export:v1:pick-output-path',
    checkCapabilities: 'export:v1:check-capabilities',
    start: 'export:v1:start',
    cancel: 'export:v1:cancel',
    progress: 'export:v1:progress',
    completed: 'export:v1:completed'
  }
} as const

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

/**
 * Minimal typed API exposed on window.reelx via contextBridge.
 * Never expose ipcRenderer, Node.js globals, fs, or shell primitives.
 */
export interface ReelXPreloadApi {
  readonly app: {
    getInfo: () => Promise<IpcResult<AppInfoResponse>>
    getDiagnostics: () => Promise<IpcResult<SystemDiagnostics>>
    ping: (payload: PingRequest) => Promise<IpcResult<PingResponse>>
  }
  readonly window: {
    minimize: () => Promise<IpcResult<WindowStateResponse>>
    toggleMaximize: () => Promise<IpcResult<WindowStateResponse>>
    close: () => Promise<IpcResult<WindowStateResponse>>
    forceClose: () => Promise<IpcResult<{ closing: true }>>
    getState: () => Promise<IpcResult<WindowStateResponse>>
    onStateChanged: (listener: (state: WindowStateResponse) => void) => () => void
    onCloseRequested: (listener: () => void) => () => void
  }
  readonly project: {
    create: (payload: CreateProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    open: (payload: OpenProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    openDialog: () => Promise<IpcResult<ProjectDocumentResult | null>>
    pickFolder: () => Promise<IpcResult<PickFolderResponse>>
    save: (payload: SaveProjectRequest) => Promise<IpcResult<ProjectDocumentResult>>
    saveAs: (payload: SaveProjectAsRequest) => Promise<IpcResult<ProjectDocumentResult | null>>
    listRecent: () => Promise<IpcResult<RecentProjectEntry[]>>
    removeRecent: (payload: RemoveRecentProjectRequest) => Promise<IpcResult<RecentProjectEntry[]>>
    setDirty: (payload: SetDirtyStateRequest) => Promise<IpcResult<{ isDirty: boolean }>>
  }
  readonly media: {
    importDialog: () => Promise<IpcResult<MediaImportResult>>
    relinkDialog: (payload: RelinkMediaRequest) => Promise<IpcResult<RelinkMediaResult>>
    getThumbnail: (payload: GetThumbnailRequest) => Promise<IpcResult<ThumbnailResponse>>
    checkAssets: (payload: CheckAssetsRequest) => Promise<IpcResult<CheckAssetsResponse>>
    createPreviewStream: (
      payload: CreatePreviewStreamRequest
    ) => Promise<IpcResult<CreatePreviewStreamResponse>>
    releasePreviewStream: (
      payload: ReleasePreviewStreamRequest
    ) => Promise<IpcResult<{ released: boolean }>>
  }
  readonly export: {
    pickOutputPath: (payload: PickExportPathRequest) => Promise<IpcResult<PickExportPathResponse>>
    checkCapabilities: () => Promise<IpcResult<{ libx264: boolean; aac: boolean; ffmpegAvailable: boolean }>>
    start: (payload: StartExportRequest) => Promise<IpcResult<StartExportResponse>>
    cancel: (payload: CancelExportRequest) => Promise<IpcResult<{ cancelled: boolean }>>
    onProgress: (listener: (event: ExportProgressEvent) => void) => () => void
    onCompleted: (listener: (event: ExportCompletedEvent) => void) => () => void
  }
}
