import { useState } from 'react'
import {
  Activity,
  FolderOpen,
  FolderPlus,
  Save,
  SaveAll,
  Undo2,
  Redo2,
  Download,
  SlidersHorizontal,
  ArrowLeft,
  AlertCircle,
  CheckCircle2
} from 'lucide-react'
import { ALLOWED_AUDIO_SAMPLE_RATES } from '@shared/project'
import { findClipLocation, getProjectTimelineDurationUs } from '@shared/timeline'
import { useProjectStore } from '../store/projectStore'
import { useMediaStore } from '../store/mediaStore'
import { useTimelineStore } from '../store/timelineStore'
import { mediaActions } from '../lib/mediaActions'
import { timelineActions } from '../lib/timelineActions'
import { MediaBinPanel } from '../components/media/MediaBinPanel'
import { AssetInspectorPanel } from '../components/media/AssetInspectorPanel'
import { ClipInspectorPanel } from '../components/timeline/ClipInspectorPanel'
import { TimelinePanel } from '../components/timeline/TimelinePanel'
import { VideoPreviewMonitor } from '../components/preview/VideoPreviewMonitor'
import { TimelinePreviewMonitor } from '../components/preview/TimelinePreviewMonitor'
import { ExportDialog } from '../components/export/ExportDialog'
import { AnalysisDialog } from '../components/analysis/AnalysisDialog'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'

interface EditorShellViewProps {
  onBackHome: () => void
  onSave: () => void
  onSaveAs: () => void
  onNewProject: () => void
  onOpenProjectDialog: () => void
  onImportMedia: () => void
}

/**
 * SRS §3.3 editor workspace.
 * M2: Project settings & persistence.
 * M3: Media Bin, FFprobe metadata, thumbnails, availability checks.
 * M4: Native token-gated Video Preview monitor.
 * M5: Multi-track non-destructive Timeline core with undo/redo & clip Inspector.
 * M6: Synchronized multi-track timeline playback monitor.
 * M7: Real FFmpeg MP4 export pipeline with progress & cancellation.
 * M8: Missing-media relink, safe shutdown guards, stabilization & packaging.
 */
export function EditorShellView({
  onBackHome,
  onSave,
  onSaveAs,
  onNewProject,
  onOpenProjectDialog,
  onImportMedia
}: EditorShellViewProps) {
  const activeProject = useProjectStore((state) => state.activeProject)
  const activeFilePath = useProjectStore((state) => state.activeFilePath)
  const isDirty = useProjectStore((state) => state.isDirty)
  const isSaving = useProjectStore((state) => state.isSaving)
  const error = useProjectStore((state) => state.error)
  const notice = useProjectStore((state) => state.notice)
  const canUndo = useProjectStore((state) => state.undoStack.length > 0)
  const canRedo = useProjectStore((state) => state.redoStack.length > 0)
  const updateProjectName = useProjectStore((state) => state.updateProjectName)
  const updateProjectSettings = useProjectStore((state) => state.updateProjectSettings)
  const clearError = useProjectStore((state) => state.setError)

  const selectedAssetId = useMediaStore((state) => state.selectedAssetId)
  const selectAsset = useMediaStore((state) => state.selectAsset)
  const availability = useMediaStore((state) => state.availability)
  const thumbnails = useMediaStore((state) => state.thumbnails)

  const selectedClipIds = useTimelineStore((state) => state.selectedClipIds)
  const previewMode = useTimelineStore((state) => state.previewMode)
  const setPreviewMode = useTimelineStore((state) => state.setPreviewMode)
  const clearClipSelection = useTimelineStore((state) => state.clearClipSelection)
  const [isExportOpen, setIsExportOpen] = useState(false)
  const [isAnalysisOpen, setIsAnalysisOpen] = useState(false)

  const timelineDurationUs = activeProject ? getProjectTimelineDurationUs(activeProject.tracks) : 0

  const singleSelectedClipId = selectedClipIds.length === 1 ? (selectedClipIds[0] ?? null) : null
  const selectedClipLocation =
    activeProject && singleSelectedClipId
      ? findClipLocation(activeProject.tracks, singleSelectedClipId)
      : null

  const selectedClipAsset = selectedClipLocation
    ? activeProject?.assets.find((a) => a.id === selectedClipLocation.clip.assetId) ?? null
    : null

  const selectedMediaAsset =
    activeProject?.assets.find((asset) => asset.id === selectedAssetId) ?? null

  // M5 -> M4 integration boundary: preview selected clip's source asset, or selected Media Bin asset.
  const previewAsset = selectedClipAsset ?? selectedMediaAsset

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b0f]">
      {/* Editor Sub-toolbar */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-white/[0.07] bg-[#0f1218] px-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button variant="ghost" size="sm" onClick={onBackHome} title="Return to Home">
            <ArrowLeft className="h-3.5 w-3.5" />
            Home
          </Button>
          <span className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />
          {activeProject ? (
            <>
              <span
                className="truncate text-[12.5px] font-medium text-[#eef1f6]"
                title={activeFilePath ?? activeProject.name}
              >
                {activeProject.name}
              </span>
              {isDirty ? (
                <Badge tone="warning">Unsaved</Badge>
              ) : (
                <Badge tone="success">
                  <CheckCircle2 className="h-3 w-3" />
                  Saved
                </Badge>
              )}
              {notice && !isDirty && (
                <span className="hidden xl:inline truncate text-[11px] text-[#7c8698]">
                  {notice}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="truncate text-[12.5px] font-medium text-[#8c96a7]">
                No active project
              </span>
              <Badge tone="planned">Layout Preview</Badge>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeProject ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={onSave}
                disabled={isSaving || !isDirty}
                title="Save project (Ctrl+S)"
              >
                <Save className="h-3.5 w-3.5" />
                {isSaving ? 'Saving…' : 'Save'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={onSaveAs}
                disabled={isSaving}
                title="Save project copy as… (Ctrl+Shift+S)"
              >
                <SaveAll className="h-3.5 w-3.5" />
                Save As
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={onNewProject}>
                <FolderPlus className="h-3.5 w-3.5" />
                New Project
              </Button>
              <Button variant="ghost" size="sm" onClick={onOpenProjectDialog}>
                <FolderOpen className="h-3.5 w-3.5" />
                Open
              </Button>
            </>
          )}

          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />
          <Button
            variant="ghost"
            size="sm"
            disabled={!canUndo}
            onClick={() => timelineActions.undo()}
            title="Undo timeline change (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!canRedo}
            onClick={() => timelineActions.redo()}
            title="Redo timeline change (Ctrl+Y)"
            aria-label="Redo"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </Button>
          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setIsAnalysisOpen(true)}
            title="Open local Python media analysis status and job queue"
          >
            <Activity className="h-3.5 w-3.5" />
            Analysis
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!activeProject || timelineDurationUs <= 0}
            onClick={() => setIsExportOpen(true)}
            title={
              !activeProject
                ? 'Create or open a project to export'
                : timelineDurationUs <= 0
                  ? 'Add clips to the timeline before exporting'
                  : 'Export timeline to MP4 (H.264 / AAC)'
            }
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </Button>
        </div>
      </div>

      {/* Inline error notification */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-[12px] text-red-200"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => clearError(null)}
            className="text-[11px] underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Upper Studio Region: Media Bin | Preview Monitor | Inspector */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-px bg-white/[0.07] lg:grid-cols-[310px_minmax(0,1fr)_300px]">
        {/* Left Panel: Functional M3 Media Bin with drag-and-drop */}
        <MediaBinPanel
          onImportMedia={onImportMedia}
          onCreateOrOpenProject={onNewProject}
        />

        {/* Center Panel: M6 Timeline Playback / M4 Source Preview Monitor */}
        <section
          aria-label="Preview Workspace"
          className="flex min-h-0 flex-col bg-[#0a0c10]"
        >
          {/* Clear Source vs Timeline Mode Switch */}
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#101319] px-3">
            <div className="inline-flex items-center rounded-md border border-white/[0.08] bg-[#0a0c10] p-0.5">
              <button
                type="button"
                onClick={() => setPreviewMode('timeline')}
                aria-pressed={previewMode === 'timeline'}
                className={`rounded px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  previewMode === 'timeline'
                    ? 'bg-[#6384f5]/25 text-[#eef1f6]'
                    : 'text-[#7c8698] hover:text-[#dce2ec]'
                }`}
              >
                Timeline
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('source')}
                aria-pressed={previewMode === 'source'}
                className={`rounded px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  previewMode === 'source'
                    ? 'bg-[#6384f5]/25 text-[#eef1f6]'
                    : 'text-[#7c8698] hover:text-[#dce2ec]'
                }`}
              >
                Source
              </button>
            </div>
            <span className="text-[10.5px] text-[#6e788a]">
              {previewMode === 'timeline'
                ? 'Synchronized multi-track playback'
                : 'Single asset source monitor'}
            </span>
          </div>

          {previewMode === 'timeline' ? (
            <TimelinePreviewMonitor
              project={activeProject}
              availability={availability}
            />
          ) : (
            <VideoPreviewMonitor
              asset={previewAsset}
              isMissing={previewAsset ? availability[previewAsset.id] === false : false}
            />
          )}
        </section>

        {/* Right Panel: Inspector (Clip > Asset > Project Settings) */}
        <section aria-label="Inspector" className="flex min-h-0 flex-col bg-[#0f1218]">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#7c8698]" />
              Inspector
            </div>
            <Badge
              tone={selectedClipLocation || selectedMediaAsset || activeProject ? 'accent' : 'planned'}
              className="px-1.5 py-0 text-[10px]"
            >
              {selectedClipLocation
                ? 'Clip'
                : selectedMediaAsset
                  ? 'Asset'
                  : activeProject
                    ? 'Project'
                    : 'Empty'}
            </Badge>
          </div>

          {selectedClipLocation && activeProject ? (
            <ClipInspectorPanel
              clip={selectedClipLocation.clip}
              track={selectedClipLocation.track}
              tracks={activeProject.tracks}
              asset={selectedClipAsset ?? undefined}
              isMissing={selectedClipAsset ? availability[selectedClipAsset.id] === false : true}
              onUpdateClip={(patch) => timelineActions.updateClip(selectedClipLocation.clip.id, patch)}
              onMoveToTrack={(targetTrackId) =>
                timelineActions.moveClip(
                  selectedClipLocation.clip.id,
                  targetTrackId,
                  selectedClipLocation.clip.timelineStartUs
                )
              }
              onRelinkAsset={(asset) => void mediaActions.relinkAssetWithDialog(asset)}
              onSplit={() => timelineActions.splitAtPlayhead()}
              onDelete={() => timelineActions.deleteSelectedClips()}
              onClearSelection={() => {
                clearClipSelection()
                selectAsset(null)
              }}
            />
          ) : selectedMediaAsset ? (
            <AssetInspectorPanel
              asset={selectedMediaAsset}
              isMissing={availability[selectedMediaAsset.id] === false}
              thumbnailError={thumbnails[selectedMediaAsset.id]?.error ?? null}
              onRelink={(asset) => void mediaActions.relinkAssetWithDialog(asset)}
              onRemove={(assetId) => mediaActions.removeAssetFromProject(assetId)}
              onBackToProject={() => selectAsset(null)}
            />
          ) : activeProject ? (
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="inspector-project-name"
                  className="block text-[11px] font-medium uppercase tracking-[0.06em] text-[#7c8698]"
                >
                  Project Name
                </label>
                <input
                  id="inspector-project-name"
                  type="text"
                  value={activeProject.name}
                  maxLength={100}
                  onChange={(event) => updateProjectName(event.target.value)}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2.5 text-[12.5px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none focus:ring-1 focus:ring-[#6384f5]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1 text-[11px] text-[#7c8698]">
                  <span>Width</span>
                  <input
                    type="number"
                    min={16}
                    max={7680}
                    step={2}
                    value={activeProject.settings.width}
                    onChange={(event) => {
                      const width = Math.max(16, Math.min(7680, Number(event.target.value) || 16))
                      updateProjectSettings({ ...activeProject.settings, width })
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-[#7c8698]">
                  <span>Height</span>
                  <input
                    type="number"
                    min={16}
                    max={4320}
                    step={2}
                    value={activeProject.settings.height}
                    onChange={(event) => {
                      const height = Math.max(16, Math.min(4320, Number(event.target.value) || 16))
                      updateProjectSettings({ ...activeProject.settings, height })
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1 text-[11px] text-[#7c8698]">
                  <span>FPS Num</span>
                  <input
                    type="number"
                    min={1}
                    max={240000}
                    value={activeProject.settings.fpsNumerator}
                    onChange={(event) => {
                      const fpsNumerator = Math.max(1, Number(event.target.value) || 1)
                      updateProjectSettings({ ...activeProject.settings, fpsNumerator })
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-[#7c8698]">
                  <span>FPS Den</span>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={activeProject.settings.fpsDenominator}
                    onChange={(event) => {
                      const fpsDenominator = Math.max(1, Number(event.target.value) || 1)
                      updateProjectSettings({ ...activeProject.settings, fpsDenominator })
                    }}
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                  />
                </label>
              </div>

              <label className="space-y-1 text-[11px] text-[#7c8698]">
                <span>Audio Sample Rate</span>
                <select
                  value={activeProject.settings.audioSampleRate}
                  onChange={(event) =>
                    updateProjectSettings({
                      ...activeProject.settings,
                      audioSampleRate: Number(event.target.value)
                    })
                  }
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                >
                  {ALLOWED_AUDIO_SAMPLE_RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate} Hz
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-2 border-t border-white/[0.06] pt-3 text-[11px]">
                <div className="flex justify-between gap-2">
                  <span className="text-[#6e788a]">Schema</span>
                  <span className="font-mono text-[#c8cfdc]">v{activeProject.schemaVersion}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6e788a]">Assets</span>
                  <span className="font-mono text-[#c8cfdc]">{activeProject.assets.length}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6e788a]">Project ID</span>
                  <span className="truncate font-mono text-[#c8cfdc]" title={activeProject.id}>
                    {activeProject.id}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[#6e788a]">File</span>
                  <span
                    className="break-all font-mono text-[10.5px] text-[#8c96a7]"
                    title={activeFilePath ?? undefined}
                  >
                    {activeFilePath ?? 'Unsaved'}
                  </span>
                </div>
              </div>

              <p className="mt-auto text-[11px] text-[#5d6676] leading-relaxed">
                Select a media asset or timeline clip to inspect and edit its properties.
              </p>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-5 text-center">
              <SlidersHorizontal className="h-5 w-5 text-[#495264]" />
              <p className="text-[12.5px] font-medium text-[#c8cfdc]">Nothing selected</p>
              <p className="text-[11.5px] text-[#768092] leading-relaxed">
                Create or open a project to edit its settings, media, or timeline clips.
              </p>
            </div>
          )}
        </section>
      </div>

      {/* Bottom Panel: Functional M5 Multi-track Timeline */}
      <TimelinePanel />

      {/* M7 Real FFmpeg Export Dialog */}
      <ExportDialog
        isOpen={isExportOpen}
        project={activeProject}
        onClose={() => setIsExportOpen(false)}
      />

      {/* M9 Local Media Analysis Infrastructure Dialog */}
      <AnalysisDialog
        isOpen={isAnalysisOpen}
        project={activeProject}
        selectedAssetId={selectedAssetId}
        onClose={() => setIsAnalysisOpen(false)}
      />
    </div>
  )
}
