import type { IpcResult } from '@shared/ipc'
import type {
  AppInfoResponse,
  PingResponse,
  SystemDiagnostics,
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
  getWindowState: (): Promise<IpcResult<WindowStateResponse>> => getApi().window.getState(),
  onWindowStateChanged: (listener: (state: WindowStateResponse) => void): (() => void) =>
    getApi().window.onStateChanged(listener)
}
