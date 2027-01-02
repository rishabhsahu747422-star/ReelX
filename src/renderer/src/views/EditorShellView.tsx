import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clapperboard,
  Download,
  FolderOpen,
  FolderPlus,
  Redo2,
  Save,
  SaveAll,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Undo2
} from 'lucide-react'
import { ALLOWED_AUDIO_SAMPLE_RATES, formatFrameRate } from '@shared/project'
import { formatTimelineTimecode, findClipLocation, getProjectTimelineDurationUs } from '@shared/timeline'
import { useProjectStore } from '../store/projectStore'
import { useMediaStore } from '../store/mediaStore'
import { useTimelineStore } from '../store/timelineStore'
import { mediaActions } from '../lib/mediaActions'
import { timelineActions } from '../lib/timelineActions'
import { MediaBinPanel } from '../components/media/MediaBinPanel'
import { AssetInspectorPanel } from '../components/media/AssetInspectorPanel'
import { ClipInspectorPanel } from '../components/timeline/ClipInspectorPanel'
import { TextOverlaysPanel } from '../components/timeline/TextOverlaysPanel'
import { TimelinePanel } from '../components/timeline/TimelinePanel'
import { VideoPreviewMonitor } from '../components/preview/VideoPreviewMonitor'
import { TimelinePreviewMonitor } from '../components/preview/TimelinePreviewMonitor'
import { ExportDialog } from '../components/export/ExportDialog'
import { AnalysisDialog } from '../components/analysis/AnalysisDialog'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { AIStudioView } from './AIStudioView'

interface EditorShellViewProps {
  onBackHome: () => void
  onOutputStudio: () => void
  onSave: () => void
  onSaveAs: () => void
  onNewProject: () => void
  onOpenProjectDialog: () => void
  onImportMedia: () => void
  onBusyChange?: (busy: boolean) => void
}

type ResizeTarget = 'left' | 'right' | 'timeline'

/**
 * Redesigned M18.2 studio editor workspace with resizable panels,
 * prominent AI Edit access, contextual Inspector, and clear monitor focal point.
 */
export function EditorShellView({
  onBackHome,
  onOutputStudio,
  onSave,
  onSaveAs,
  onNewProject,
  onOpenProjectDialog,
  onImportMedia,
  onBusyChange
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

  const [workspace, setWorkspace] = useState<'ai' | 'manual'>('manual')
  const [isExportOpen, setIsExportOpen] = useState(false)
  const [autoOutputPath, setAutoOutputPath] = useState<string | undefined>()
  const [aiBusy, setAiBusy] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const busy = aiBusy || exportBusy
  const activityRef = useRef({ ai: false, render: false })
  const onAiBusyChange = useCallback((value: boolean) => {
    activityRef.current.ai = value
    setAiBusy(value)
    onBusyChange?.(value || activityRef.current.render)
  }, [onBusyChange])
  const onExportBusyChange = useCallback((value: boolean) => {
    activityRef.current.render = value
    setExportBusy(value)
    onBusyChange?.(value || activityRef.current.ai)
  }, [onBusyChange])
  const openExport = useCallback((path?: string) => {
    setAutoOutputPath(path)
    setIsExportOpen(true)
  }, [])
  const reviewTimeline = useCallback(() => setWorkspace('manual'), [])
  const [rightTab, setRightTab] = useState<'inspector' | 'text'>('inspector')
  const [analysisModal, setAnalysisModal] = useState<{
    open: boolean
    initialTab: 'overview' | 'plan' | 'creative'
  }>({ open: false, initialTab: 'overview' })

  // Resizable studio layout state (bounds tuned for 1366×768 through 1920×1080)
  const [leftWidth, setLeftWidth] = useState(272)
  const [rightWidth, setRightWidth] = useState(296)
  const [timelineHeight, setTimelineHeight] = useState(264)
  const [resizing, setResizing] = useState<ResizeTarget | null>(null)
  const dragOriginRef = useRef<{ x: number; y: number; value: number } | null>(null)

  const beginResize = (target: ResizeTarget, event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragOriginRef.current = {
      x: event.clientX,
      y: event.clientY,
      value: target === 'left' ? leftWidth : target === 'right' ? rightWidth : timelineHeight
    }
    setResizing(target)
  }

  const moveResize = (target: ResizeTarget, event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragOriginRef.current || resizing !== target) return
    if (target === 'left') {
      const next = Math.max(220, Math.min(420, dragOriginRef.current.value + (event.clientX - dragOriginRef.current.x)))
      setLeftWidth(next)
    } else if (target === 'right') {
      const next = Math.max(260, Math.min(420, dragOriginRef.current.value - (event.clientX - dragOriginRef.current.x)))
      setRightWidth(next)
    } else {
      const maxH = Math.max(240, Math.floor(window.innerHeight * 0.56))
      const next = Math.max(200, Math.min(maxH, dragOriginRef.current.value - (event.clientY - dragOriginRef.current.y)))
      setTimelineHeight(next)
    }
  }

  const endResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    dragOriginRef.current = null
    setResizing(null)
  }

  const timelineDurationUs = activeProject ? getProjectTimelineDurationUs(activeProject.tracks) : 0
  const totalClipCount = activeProject
    ? activeProject.tracks.reduce((sum, t) => sum + t.clips.length, 0)
    : 0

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

  const previewAsset = selectedClipAsset ?? selectedMediaAsset

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#111214]">
      {/* Studio Sub-Toolbar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-white/[0.065] bg-[#17181C] px-2.5">
        {/* Left: Home & Project Identity */}
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBackHome} disabled={busy} title="Return to Home">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Home</span>
          </Button>
          <Button variant="ghost" size="sm" disabled={busy || !totalClipCount} onClick={onOutputStudio}>Output Studio</Button>
          <span className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />
          {activeProject ? (
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="max-w-[200px] truncate text-[12.5px] font-medium text-[#F4F5F6]"
                title={activeFilePath ?? activeProject.name}
              >
                {activeProject.name}
              </span>
              {isDirty ? (
                <Badge tone="warning">Unsaved</Badge>
              ) : (
                <Badge tone="success">
                  <CheckCircle2 className="h-2.5 w-2.5" />
                  Saved
                </Badge>
              )}
              {notice && !isDirty && (
                <span className="hidden 2xl:inline max-w-[260px] truncate text-[11px] text-[#787E8A]">
                  {notice}
                </span>
              )}
            </div>
          ) : (
            <span className="truncate text-[12px] text-[#787E8A]">No active project</span>
          )}
        </div>

        {/* Center: History & AI Actions */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={busy || !canUndo}
            onClick={() => timelineActions.undo()}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#A3A8B3] transition-colors hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={busy || !canRedo}
            onClick={() => timelineActions.redo()}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#A3A8B3] transition-colors hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />

          <div className="rx-workspace-switch" aria-label="Workspace">
            <button type="button" aria-pressed={workspace === 'ai'} disabled={busy} onClick={() => setWorkspace('ai')}>
              <Sparkles size={14} /> AI Studio
            </button>
            <button type="button" aria-pressed={workspace === 'manual'} disabled={busy} onClick={reviewTimeline}>
              <Clapperboard size={14} /> Timeline editor
            </button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setAnalysisModal({ open: true, initialTab: 'overview' })}
            disabled={busy || !activeProject}
            title="Scenes, transcript, audio analysis, and worker status"
          >
            <Activity className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Analysis</span>
          </Button>
        </div>

        {/* Right: Save & Primary Export */}
        <div className="flex shrink-0 items-center gap-1.5">
          {activeProject ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={onSave}
                disabled={busy || isSaving || !isDirty}
                title="Save project (Ctrl+S)"
              >
                <Save className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{isSaving ? 'Saving…' : 'Save'}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={onSaveAs}
                disabled={busy || isSaving}
                title="Save project copy as… (Ctrl+Shift+S)"
                aria-label="Save As"
              >
                <SaveAll className="h-3.5 w-3.5" />
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={onNewProject}>
                <FolderPlus className="h-3.5 w-3.5" />
                New
              </Button>
              <Button variant="ghost" size="sm" onClick={onOpenProjectDialog}>
                <FolderOpen className="h-3.5 w-3.5" />
                Open
              </Button>
            </>
          )}

          <span className="mx-0.5 h-4 w-px bg-white/[0.08]" aria-hidden="true" />

          <Button
            variant="primary"
            size="sm"
            disabled={busy || !activeProject || timelineDurationUs <= 0}
            onClick={() => openExport()}
            title={
              !activeProject
                ? 'Open a project to export'
                : timelineDurationUs <= 0
                  ? 'Add clips to the timeline before exporting'
                  : 'Export timeline to MP4'
            }
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </Button>
        </div>
      </div>

      {/* Inline error / notice banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-red-500/28 bg-red-500/10 px-3.5 py-1.5 text-[11.5px] text-red-200"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => clearError(null)}
            className="shrink-0 text-[11px] font-medium text-red-200/90 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {workspace === 'ai' ? (
        <AIStudioView project={activeProject} busy={busy}
          onCreateProject={onNewProject} onOpenProject={onOpenProjectDialog}
          onImportMedia={onImportMedia} onOpenExport={openExport}
          onReviewTimeline={reviewTimeline} onBusyChange={onAiBusyChange} />
      ) : <>
      {/* Upper Studio Region: Floating Media Bin | Focal Preview Monitor | Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden bg-[#06070a] p-1.5 pb-0">
        {/* Left Panel: Media Bin */}
        <div
          style={{ width: `${leftWidth}px` }}
          className="flex min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border border-white/[0.065] bg-[#17181C] shadow-[0_2px_12px_rgba(0,0,0,0.35)]"
        >
          <MediaBinPanel
            onImportMedia={onImportMedia}
            onCreateOrOpenProject={onNewProject}
          />
        </div>

        {/* Left Splitter */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Media Bin"
          onPointerDown={(e) => beginResize('left', e)}
          onPointerMove={(e) => moveResize('left', e)}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          className={`mx-[2px] w-[4px] shrink-0 cursor-col-resize rounded-full bg-transparent transition-colors hover:bg-[#C4F135]/45 ${
            resizing === 'left' ? 'bg-[#C4F135]/75' : ''
          }`}
        />

        {/* Center Focal Point: Preview Monitor */}
        <section
          aria-label="Preview Workspace"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-white/[0.075] bg-[#040507] shadow-[0_2px_16px_rgba(0,0,0,0.45)]"
        >
          {/* Minimal Source / Timeline Switch */}
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#0d1016] px-3">
            <div className="inline-flex items-center rounded-md border border-white/[0.07] bg-[#111214] p-0.5">
              <button
                type="button"
                onClick={() => setPreviewMode('timeline')}
                aria-pressed={previewMode === 'timeline'}
                className={`rounded-[4px] px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  previewMode === 'timeline'
                    ? 'bg-[#C4F135]/22 text-[#F4F5F6]'
                    : 'text-[#787E8A] hover:text-[#dce3ef]'
                }`}
              >
                Program
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('source')}
                aria-pressed={previewMode === 'source'}
                className={`rounded-[4px] px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  previewMode === 'source'
                    ? 'bg-[#C4F135]/22 text-[#F4F5F6]'
                    : 'text-[#787E8A] hover:text-[#dce3ef]'
                }`}
              >
                Source
              </button>
            </div>
            <span className="truncate text-[10.5px] text-[#697488]">
              {previewMode === 'timeline'
                ? 'Timeline playback'
                : 'Source asset preview'}
            </span>
          </div>

          {previewMode === 'timeline' ? (
            <TimelinePreviewMonitor project={activeProject} availability={availability} />
          ) : (
            <VideoPreviewMonitor
              asset={previewAsset}
              isMissing={previewAsset ? availability[previewAsset.id] === false : false}
            />
          )}
        </section>

        {/* Right Splitter */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Inspector"
          onPointerDown={(e) => beginResize('right', e)}
          onPointerMove={(e) => moveResize('right', e)}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          className={`mx-[2px] w-[4px] shrink-0 cursor-col-resize rounded-full bg-transparent transition-colors hover:bg-[#C4F135]/45 ${
            resizing === 'right' ? 'bg-[#C4F135]/75' : ''
          }`}
        />

        {/* Right Panel: Contextual Inspector */}
        <section
          aria-label="Inspector"
          style={{ width: `${rightWidth}px` }}
          className="flex min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border border-white/[0.065] bg-[#17181C] shadow-[0_2px_12px_rgba(0,0,0,0.35)]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-2.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setRightTab('inspector')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-semibold uppercase tracking-[0.05em] transition-colors ${
                  rightTab === 'inspector'
                    ? 'bg-white/[0.08] text-[#f1f4f9]'
                    : 'text-[#7c879b] hover:text-[#cfd6e3]'
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                Inspector
              </button>
              <button
                type="button"
                onClick={() => setRightTab('text')}
                disabled={!activeProject}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-semibold uppercase tracking-[0.05em] transition-colors disabled:opacity-40 ${
                  rightTab === 'text'
                    ? 'bg-white/[0.08] text-[#f1f4f9]'
                    : 'text-[#7c879b] hover:text-[#cfd6e3]'
                }`}
              >
                Text
              </button>
            </div>
            <Badge tone={selectedClipLocation || selectedMediaAsset || activeProject ? 'accent' : 'planned'}>
              {rightTab === 'text'
                ? 'Overlays'
                : selectedClipLocation
                  ? 'Clip'
                  : selectedMediaAsset
                    ? 'Asset'
                    : activeProject
                      ? 'Project'
                      : 'Empty'}
            </Badge>
          </div>

          {rightTab === 'text' && activeProject ? (
            <TextOverlaysPanel project={activeProject} />
          ) : selectedClipLocation && activeProject ? (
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
              thumbnail={thumbnails[selectedMediaAsset.id]}
              thumbnailError={thumbnails[selectedMediaAsset.id]?.error ?? null}
              onRelink={(asset) => void mediaActions.relinkAssetWithDialog(asset)}
              onRemove={(assetId) => mediaActions.removeAssetFromProject(assetId)}
              onBackToProject={() => selectAsset(null)}
              onAddToTimeline={(assetId) => {
                const added = timelineActions.addAssetToDefaultTrack(assetId)
                if (added) setPreviewMode('timeline')
              }}
            />
          ) : activeProject ? (
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
              {/* Project Section */}
              <div className="space-y-2">
                <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#787E8A]">
                  Project
                </h3>
                <label className="block space-y-1 text-[11px] text-[#A3A8B3]">
                  <span>Name</span>
                  <input
                    id="inspector-project-name"
                    type="text"
                    value={activeProject.name}
                    maxLength={100}
                    onChange={(event) => updateProjectName(event.target.value)}
                    className="h-8 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2.5 text-[12px] text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                  />
                </label>
              </div>

              {/* Video Settings Section */}
              <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
                <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#787E8A]">
                  Video Settings
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-[10.5px] text-[#A3A8B3]">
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
                      className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#A3A8B3]">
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
                      className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#A3A8B3]">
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
                      className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#A3A8B3]">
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
                      className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-[10.5px] text-[#A3A8B3]">
                  <span>Audio Sample Rate</span>
                  <select
                    value={activeProject.settings.audioSampleRate}
                    onChange={(event) =>
                      updateProjectSettings({
                        ...activeProject.settings,
                        audioSampleRate: Number(event.target.value)
                      })
                    }
                    className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                  >
                    {ALLOWED_AUDIO_SAMPLE_RATES.map((rate) => (
                      <option key={rate} value={rate}>
                        {rate.toLocaleString()} Hz
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Project Info Section */}
              <div className="space-y-1.5 border-t border-white/[0.06] pt-3">
                <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#787E8A]">
                  Info
                </h3>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                  <span className="text-[#697488]">Frame Rate</span>
                  <span className="text-right font-mono tabular-nums text-[#dce3ef]">
                    {formatFrameRate(activeProject.settings.fpsNumerator, activeProject.settings.fpsDenominator)}
                  </span>
                  <span className="text-[#697488]">Duration</span>
                  <span className="text-right font-mono tabular-nums text-[#dce3ef]">
                    {formatTimelineTimecode(timelineDurationUs)}
                  </span>
                  <span className="text-[#697488]">Assets / Clips</span>
                  <span className="text-right font-mono tabular-nums text-[#dce3ef]">
                    {activeProject.assets.length} / {totalClipCount}
                  </span>
                  <span className="text-[#697488]">Schema</span>
                  <span className="text-right font-mono text-[#dce3ef]">v{activeProject.schemaVersion}</span>
                </div>
                {activeFilePath && (
                  <p
                    className="mt-1.5 truncate font-mono text-[10px] text-[#646f82]"
                    title={activeFilePath}
                  >
                    {activeFilePath}
                  </p>
                )}
              </div>

              {/* Effects Discoverability Callout */}
              <div className="mt-auto space-y-1.5 rounded-lg border border-white/[0.07] bg-[#141821] p-2.5 text-[11px]">
                <div className="flex items-center gap-1.5 font-medium text-[#dce3ef]">
                  <Sliders className="h-3.5 w-3.5 text-[#C4F135]" />
                  {selectedClipIds.length > 1
                    ? `${selectedClipIds.length} clips selected`
                    : 'Clip Effects'}
                </div>
                <p className="text-[10.5px] text-[#787E8A]">
                  Select a single clip on the timeline to adjust Color, Opacity, Gain, or Fade.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-5 text-center">
              <SlidersHorizontal className="h-5 w-5 text-[#465063]" />
              <p className="text-[12px] font-medium text-[#c8d0de]">Nothing selected</p>
              <p className="text-[11px] text-[#6e798d]">
                Open or create a project to edit settings and clips.
              </p>
            </div>
          )}
        </section>
      </div>

      {/* Horizontal Timeline Splitter + Floating Timeline Panel */}
      <div className="flex shrink-0 flex-col bg-[#06070a] px-1.5 pb-1.5">
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize Timeline"
          onPointerDown={(e) => beginResize('timeline', e)}
          onPointerMove={(e) => moveResize('timeline', e)}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          className={`my-[2px] h-[4px] shrink-0 cursor-row-resize rounded-full bg-transparent transition-colors hover:bg-[#C4F135]/45 ${
            resizing === 'timeline' ? 'bg-[#C4F135]/75' : ''
          }`}
        />

        <div
          style={{ height: `${timelineHeight}px` }}
          className="flex shrink-0 flex-col overflow-hidden rounded-lg border border-white/[0.065] bg-[#0e1118] shadow-[0_2px_12px_rgba(0,0,0,0.35)]"
        >
          <TimelinePanel />
        </div>
      </div>

      </>}
      {/* Export Dialog */}
      <ExportDialog
        isOpen={isExportOpen}
        project={activeProject}
        autoOutputPath={autoOutputPath}
        onBusyChange={onExportBusyChange}
        onClose={() => { setAutoOutputPath(undefined); setIsExportOpen(false) }}
      />

      {/* Media Intelligence & AI Edit Dialog */}
      <AnalysisDialog
        isOpen={analysisModal.open}
        project={activeProject}
        selectedAssetId={selectedAssetId}
        initialTab={analysisModal.initialTab}
        onOpenExport={() => openExport()}
        onClose={() => setAnalysisModal((prev) => ({ ...prev, open: false }))}
      />
    </div>
  )
}
