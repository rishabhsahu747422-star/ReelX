import { app, BrowserWindow, session } from 'electron'
import { registerIpcHandlers } from './ipc'
import { createMainWindow } from './window'
import { buildContentSecurityPolicy } from './services/security'
import { logger } from './services/logger'

// Keep only one primary desktop instance open at a time.
const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  let primaryWindow: BrowserWindow | null = null

  app.on('second-instance', () => {
    if (!primaryWindow || primaryWindow.isDestroyed()) return
    if (primaryWindow.isMinimized()) primaryWindow.restore()
    primaryWindow.focus()
  })

  app.on('web-contents-created', (_event, contents) => {
    // Reject unexpected webview attachments across the entire application.
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
      logger.warn('security', 'Blocked unexpected webview attachment')
    })
  })

  void app.whenReady().then(() => {
    const devServerUrl = process.env['ELECTRON_RENDERER_URL']
    const csp = buildContentSecurityPolicy({
      isDev: Boolean(devServerUrl),
      devServerUrl
    })

    // Apply Content Security Policy header to all app responses.
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp]
        }
      })
    })

    // Deny all sensitive runtime permission requests by default in Phase 1.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      logger.warn('security', 'Denied permission request', { permission })
      callback(false)
    })

    registerIpcHandlers()
    primaryWindow = createMainWindow()

    logger.info('app', 'ReelX main process ready', {
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        primaryWindow = createMainWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
