import type { BrowserWindow } from 'electron'
import type { ReferenceLibrary } from '../services/referenceLibrary'
import { registerReferenceHandlers } from './referenceHandlers'
import type { AiProviderService } from '../services/ai/aiProviderService'
import type { AiEditPlanService } from '../services/ai/editPlanService'
import type { CreativePlanService } from '../services/ai/creativePlanService'
import type { CreativeTimelineDraftService } from '../services/ai/creativeTimelineDraftService'
import type { SceneUnderstandingService } from '../services/ai/sceneUnderstandingService'
import type { TimelineDraftService } from '../services/ai/timelineDraftService'
import type { AnalysisCache } from '../services/analysisCache'
import type { AnalysisJobQueue } from '../services/analysisJobQueue'
import type { FootageUnderstandingService } from '../services/footageUnderstandingService'
import type { EditingToolsStore } from '../services/editingToolsStore'
import type { ExportService } from '../services/exportService'
import type { MediaStreamRegistry } from '../services/mediaProtocol'
import type { ProjectService } from '../services/projectService'
import type { ThumbnailService } from '../services/thumbnailService'
import type { WhisperModelService } from '../services/whisperModelService'
import type { WorkerService } from '../services/workerService'
import { registerAiHandlers } from './aiHandlers'
import { registerAnalysisHandlers } from './analysisHandlers'
import { registerAppHandlers } from './appHandlers'
import { registerAutosaveHandlers } from './autosaveHandlers'
import { registerEditingToolsHandlers } from './editingToolsHandlers'
import type { AutosaveService } from '../services/autosaveService'
import { registerExportHandlers } from './exportHandlers'
import { registerMediaHandlers } from './mediaHandlers'
import { registerProjectHandlers } from './projectHandlers'
import { registerWindowHandlers } from './windowHandlers'

export function registerIpcHandlers(options: {
  referenceLibrary: ReferenceLibrary
  projectService: ProjectService
  thumbnailService: ThumbnailService
  mediaStreamRegistry: MediaStreamRegistry
  exportService: ExportService
  editingToolsStore: EditingToolsStore
  autosaveService?: AutosaveService
  workerService: WorkerService
  analysisCache: AnalysisCache
  analysisJobQueue: AnalysisJobQueue
  footageUnderstandingService: FootageUnderstandingService
  whisperModelService: WhisperModelService
  aiProviderService: AiProviderService
  editPlanService: AiEditPlanService
  creativePlanService: CreativePlanService
  creativeTimelineDraftService: CreativeTimelineDraftService
  sceneUnderstandingService: SceneUnderstandingService
  timelineDraftService: TimelineDraftService
  onForceClose: (win: BrowserWindow) => void
}): void {
  registerAppHandlers()
  registerReferenceHandlers(options.referenceLibrary)
  registerWindowHandlers(options.onForceClose)
  registerProjectHandlers(options.projectService)
  registerMediaHandlers(options.thumbnailService, options.mediaStreamRegistry)
  registerExportHandlers(options.exportService, options.mediaStreamRegistry)
  registerEditingToolsHandlers({
    editingToolsStore: options.editingToolsStore,
    exportService: options.exportService
  })
  if (options.autosaveService) {
    registerAutosaveHandlers(options.autosaveService)
  }
  registerAnalysisHandlers({
    workerService: options.workerService,
    analysisCache: options.analysisCache,
    analysisJobQueue: options.analysisJobQueue,
    footageUnderstandingService: options.footageUnderstandingService,
    whisperModelService: options.whisperModelService,
    mediaStreamRegistry: options.mediaStreamRegistry
  })
  registerAiHandlers({
    aiProviderService: options.aiProviderService,
    editPlanService: options.editPlanService,
    creativePlanService: options.creativePlanService,
    creativeTimelineDraftService: options.creativeTimelineDraftService,
    sceneUnderstandingService: options.sceneUnderstandingService,
    timelineDraftService: options.timelineDraftService,
    mediaStreamRegistry: options.mediaStreamRegistry
  })
}
