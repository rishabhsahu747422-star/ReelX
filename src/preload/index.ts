import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_CHANNELS, type IpcResult, type ReelXPreloadApi } from '../shared/ipc'
import type {
  AppInfoResponse,
  PingRequest,
  PingResponse,
  SystemDiagnostics,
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
    }
  }
}

contextBridge.exposeInMainWorld('reelx', api)
