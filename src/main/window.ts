import { join } from 'node:path'
import { BrowserWindow, shell } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { APP_INFO } from '@shared/constants'
import { ELECTRON_SECURITY_PREFERENCES, isTrustedRendererUrl } from './services/security'
import { logger } from './services/logger'

export function createMainWindow(): BrowserWindow {
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  const isDev = Boolean(devServerUrl)

  const mainWindow = new BrowserWindow({
    title: `${APP_INFO.name} — ${APP_INFO.subtitle}`,
    width: 1360,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#0b0d11',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      ...ELECTRON_SECURITY_PREFERENCES
    }
  })

  const sendWindowState = (): void => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.window.stateChanged, {
        isMaximized: mainWindow.isMaximized()
      })
    }
  }

  mainWindow.on('maximize', sendWindowState)
  mainWindow.on('unmaximize', sendWindowState)

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    logger.info('window', 'Main application window displayed')
  })

  // Prevent arbitrary navigation away from the local app origin.
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedRendererUrl(targetUrl, { isDev, devServerUrl })) {
      event.preventDefault()
      logger.warn('security', 'Blocked untrusted navigation attempt', { targetUrl })
    }
  })

  // Deny embedded popup windows; only allow explicit https links externally if ever triggered.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url)
    } else {
      logger.warn('security', 'Blocked non-HTTPS window open request', { url })
    }
    return { action: 'deny' }
  })

  if (isDev && devServerUrl) {
    void mainWindow.loadURL(devServerUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}
