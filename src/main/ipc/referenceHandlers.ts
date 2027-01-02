import { BrowserWindow, dialog } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { EmptyPayloadSchema } from '@shared/schemas'
import type { ReferenceLibrary } from '../services/referenceLibrary'
import { registerValidatedIpcHandler } from './validation'

export function registerReferenceHandlers(library: ReferenceLibrary): void {
  const schema = EmptyPayloadSchema
  registerValidatedIpcHandler({ channel: IPC_CHANNELS.references.status, schema, handler: () => library.status() })
  registerValidatedIpcHandler({ channel: IPC_CHANNELS.references.initialize, schema, handler: () => library.initialize() })
  registerValidatedIpcHandler({ channel: IPC_CHANNELS.references.refresh, schema, handler: () => library.refresh() })
  registerValidatedIpcHandler({ channel: IPC_CHANNELS.references.cancel, schema, handler: () => library.cancel() })
  registerValidatedIpcHandler({ channel: IPC_CHANNELS.references.choose, schema, handler: async event => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = { title: 'Choose ReelX reference library', properties: ['openDirectory', 'createDirectory'] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled || !result.filePaths[0] ? null : library.choose(result.filePaths[0])
  } })
}
