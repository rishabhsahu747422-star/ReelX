import type {
  AppInfoResponse,
  IpcError,
  PingRequest,
  PingResponse,
  SystemDiagnostics,
  WindowStateResponse
} from './schemas'

/**
 * Versioned IPC channel names shared by main, preload, and renderer.
 * Future milestones will add project:*, media:*, export:*, and task:* namespaces here.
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
    getState: 'window:v1:get-state',
    stateChanged: 'window:v1:state-changed'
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
    getState: () => Promise<IpcResult<WindowStateResponse>>
    onStateChanged: (listener: (state: WindowStateResponse) => void) => () => void
  }
}
