import type { BrowserWindow } from 'electron'
import type { ExportService } from '../services/exportService'
import type { MediaStreamRegistry } from '../services/mediaProtocol'
import type { ProjectService } from '../services/projectService'
import type { ThumbnailService } from '../services/thumbnailService'
import { registerAppHandlers } from './appHandlers'
import { registerExportHandlers } from './exportHandlers'
import { registerMediaHandlers } from './mediaHandlers'
import { registerProjectHandlers } from './projectHandlers'
import { registerWindowHandlers } from './windowHandlers'

export function registerIpcHandlers(options: {
  projectService: ProjectService
  thumbnailService: ThumbnailService
  mediaStreamRegistry: MediaStreamRegistry
  exportService: ExportService
  onForceClose: (win: BrowserWindow) => void
}): void {
  registerAppHandlers()
  registerWindowHandlers(options.onForceClose)
  registerProjectHandlers(options.projectService)
  registerMediaHandlers(options.thumbnailService, options.mediaStreamRegistry)
  registerExportHandlers(options.exportService)
}
