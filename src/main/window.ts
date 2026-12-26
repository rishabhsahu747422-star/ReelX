import { join } from 'node:path'
import { BrowserWindow, dialog, shell } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { APP_INFO } from '@shared/constants'
import { ELECTRON_SECURITY_PREFERENCES, isTrustedRendererUrl } from './services/security'
import { logger } from './services/logger'

const forceCloseWindowIds = new WeakSet<BrowserWindow>()

export function forceCloseWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  forceCloseWindowIds.add(win)
  win.close()
}

export function createMainWindow(options: {
  isProjectDirty: () => boolean
  isSavingProject?: () => boolean
  hasActiveExport?: () => boolean
}): BrowserWindow {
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

  // Intercept window close (title bar X, Alt+F4, taskbar close) to protect in-flight saves, exports, and unsaved edits.
  mainWindow.on('close', (event) => {
    if (forceCloseWindowIds.has(mainWindow)) {
      return
    }
    if (options.isSavingProject?.()) {
      event.preventDefault()
      dialog.showMessageBoxSync(mainWindow, {
        type: 'info',
        title: 'Save in Progress',
        message: 'ReelX is currently saving your project.',
        detail: 'Please wait for the save to finish before closing the window.',
        buttons: ['OK'],
        defaultId: 0
      })
      logger.info('window', 'Intercepted close during active project save')
      return
    }
    if (options.hasActiveExport?.()) {
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning',
        title: 'Export in Progress',
        message: 'An MP4 export is currently running.',
        detail: 'Closing ReelX now will cancel the export and discard the partial output file.',
        buttons: ['Keep Exporting', 'Cancel Export & Quit'],
        defaultId: 0,
        cancelId: 0
      })
      if (choice === 0) {
        event.preventDefault()
        logger.info('window', 'User kept ReelX open during active export')
        return
      }
      logger.info('window', 'User confirmed closing ReelX during active export')
    }
    if (options.isProjectDirty() && !mainWindow.webContents.isDestroyed()) {
      event.preventDefault()
      mainWindow.webContents.send(IPC_CHANNELS.window.closeRequested)
      logger.info('window', 'Intercepted close due to unsaved project changes')
    }
  })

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
