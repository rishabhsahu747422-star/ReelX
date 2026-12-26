import { BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { EmptyPayloadSchema, type WindowStateResponse } from '@shared/schemas'
import { registerValidatedIpcHandler } from './validation'

function resolveTargetWindow(sender: Electron.WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(sender)
}

export function registerWindowHandlers(onForceClose: (win: BrowserWindow) => void): void {
  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.window.minimize,
    schema: EmptyPayloadSchema,
    handler: (event): WindowStateResponse => {
      const win = resolveTargetWindow(event.sender)
      win?.minimize()
      return { isMaximized: win?.isMaximized() ?? false }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.window.toggleMaximize,
    schema: EmptyPayloadSchema,
    handler: (event): WindowStateResponse => {
      const win = resolveTargetWindow(event.sender)
      if (!win) return { isMaximized: false }
      if (win.isMaximized()) {
        win.unmaximize()
      } else {
        win.maximize()
      }
      return { isMaximized: win.isMaximized() }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.window.close,
    schema: EmptyPayloadSchema,
    handler: (event): WindowStateResponse => {
      const win = resolveTargetWindow(event.sender)
      win?.close()
      return { isMaximized: false }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.window.forceClose,
    schema: EmptyPayloadSchema,
    handler: (event): { closing: true } => {
      const win = resolveTargetWindow(event.sender)
      if (win) {
        onForceClose(win)
      }
      return { closing: true }
    }
  })

  registerValidatedIpcHandler({
    channel: IPC_CHANNELS.window.getState,
    schema: EmptyPayloadSchema,
    handler: (event): WindowStateResponse => {
      const win = resolveTargetWindow(event.sender)
      return { isMaximized: win?.isMaximized() ?? false }
    }
  })
}
