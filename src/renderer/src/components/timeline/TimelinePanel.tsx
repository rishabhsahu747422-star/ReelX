import {
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Eye,
  EyeOff,
  Magnet,
  Maximize2,
  Plus,
  Scissors,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { MediaAsset, TimelineClip, Track } from '@shared/project'
import { formatFrameRate } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import {
  MAX_PX_PER_SECOND,
  MIN_PX_PER_SECOND,
  collectSnapTargetsUs,
  computeFitPxPerSecond,
  computeRulerStepSeconds,
  formatRulerTime,
  formatTimelineTimecode,
  getClipTimelineEndUs,
  getMinClipDurationUs,
  getProjectTimelineDurationUs,
  isAssetCompatibleWithTrack,
  pixelsToTimeUs,
  snapTimeUs,
  timeUsToPixels
} from '@shared/timeline'
import { useProjectStore } from '../../store/projectStore'
import { REELX_ASSET_DRAG_MIME, useTimelineStore } from '../../store/timelineStore'
import { timelineActions } from '../../lib/timelineActions'
import { Button } from '../ui/Button'

const TRACK_HEADER_WIDTH = 196
const TRACK_HEIGHT = 48

type DragMode = 'move' | 'trim-left' | 'trim-right'

interface ActiveDragState {
  mode: DragMode
  clipId: string
  originTrackId: string
  targetTrackId: string
  startClientX: number
  origTimelineStartUs: number
  origTimelineEndUs: number
  previewStartUs: number
  previewEndUs: number
  sourceStartUs: number
  sourceEndUs: number
  playbackRate: number
  asset: MediaAsset
  snapTargetsUs: number[]
}

function clipColorClasses(mediaType: MediaAsset['mediaType'] | undefined, isSelected: boolean): string {
  if (mediaType === 'audio') {
    return isSelected
      ? 'border-emerald-300 bg-emerald-500/35 text-emerald-50 ring-1 ring-emerald-300/60'
      : 'border-emerald-500/50 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/28'
  }
  if (mediaType === 'image') {
    return isSelected
      ? 'border-violet-300 bg-violet-500/35 text-violet-50 ring-1 ring-violet-300/60'
      : 'border-violet-500/50 bg-violet-500/20 text-violet-100 hover:bg-violet-500/28'
  }
  return isSelected
    ? 'border-[#8da7ff] bg-[#6384f5]/40 text-white ring-1 ring-[#8da7ff]/60'
    : 'border-[#6384f5]/55 bg-[#6384f5]/25 text-[#eef1f6] hover:bg-[#6384f5]/32'
}

export function TimelinePanel() {
  const activeProject = useProjectStore((state) => state.activeProject)
  const selectedClipIds = useTimelineStore((state) => state.selectedClipIds)
  const selectedTrackId = useTimelineStore((state) => state.selectedTrackId)
  const activeClipIds = useTimelineStore((state) => state.activeClipIds)
  const playheadUs = useTimelineStore((state) => state.playheadUs)
  const isPlaying = useTimelineStore((state) => state.isPlaying)
  const pxPerSecond = useTimelineStore((state) => state.pxPerSecond)
  const snapEnabled = useTimelineStore((state) => state.snapEnabled)
  const activeSnapTargetUs = useTimelineStore((state) => state.activeSnapTargetUs)

  const setPlayheadUs = useTimelineStore((state) => state.setPlayheadUs)
  const setPreviewMode = useTimelineStore((state) => state.setPreviewMode)
  const setPxPerSecond = useTimelineStore((state) => state.setPxPerSecond)
  const zoomIn = useTimelineStore((state) => state.zoomIn)
  const zoomOut = useTimelineStore((state) => state.zoomOut)
  const toggleSnap = useTimelineStore((state) => state.toggleSnap)
  const selectTrack = useTimelineStore((state) => state.selectTrack)
  const clearClipSelection = useTimelineStore((state) => state.clearClipSelection)
  const setActiveSnapTargetUs = useTimelineStore((state) => state.setActiveSnapTargetUs)

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const trackRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  const [dragState, setDragState] = useState<ActiveDragState | null>(null)
  const [dropHoverTrackId, setDropHoverTrackId] = useState<string | null>(null)
  const [dropHoverCompatible, setDropHoverCompatible] = useState<boolean>(true)
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null)
  const [editingTrackName, setEditingTrackName] = useState('')
  const [confirmDeleteTrack, setConfirmDeleteTrack] = useState<Track | null>(null)

  const tracks = activeProject?.tracks ?? []
  const assets = activeProject?.assets ?? []

  const assetMap = useMemo(() => {
    const map = new Map<string, MediaAsset>()
    for (const asset of assets) map.set(asset.id, asset)
    return map
  }, [assets])

  const contentDurationUs = useMemo(() => getProjectTimelineDurationUs(tracks), [tracks])
  // Keep comfortable horizontal working runway past the last clip and playhead.
  const displayDurationUs = Math.max(
    30_000_000,
    contentDurationUs + 15_000_000,
    playheadUs + 10_000_000
  )
  const canvasWidthPx = Math.max(700, Math.ceil(timeUsToPixels(displayDurationUs, pxPerSecond)))
  const rulerStepSec = useMemo(() => computeRulerStepSeconds(pxPerSecond), [pxPerSecond])

  const rulerTicks = useMemo(() => {
    const stepUs = Math.round(rulerStepSec * 1_000_000)
    const count = Math.ceil(displayDurationUs / stepUs)
    const ticks: Array<{ timeUs: number; leftPx: number; label: string }> = []
    for (let i = 0; i <= count; i += 1) {
      const timeUs = i * stepUs
      ticks.push({
        timeUs,
        leftPx: timeUsToPixels(timeUs, pxPerSecond),
        label: formatRulerTime(timeUs)
      })
    }
    return ticks
  }, [displayDurationUs, pxPerSecond, rulerStepSec])

  const minClipDurationUs = getMinClipDurationUs(activeProject?.settings)

  const handleFitZoom = (): void => {
    const viewport = scrollContainerRef.current
    const width = viewport ? Math.max(200, viewport.clientWidth - TRACK_HEADER_WIDTH) : 800
    setPxPerSecond(computeFitPxPerSecond(contentDurationUs, width))
    if (viewport) viewport.scrollLeft = 0
  }

  const pointerClientXToTimeUs = (clientX: number, laneRect: DOMRect): number => {
    return pixelsToTimeUs(clientX - laneRect.left, pxPerSecond)
  }

  // Ruler playhead scrubbing
  const isScrubbingPlayheadRef = useRef(false)
  const handleRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!activeProject) return
    event.preventDefault()
    setPreviewMode('timeline')
    isScrubbingPlayheadRef.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = event.currentTarget.getBoundingClientRect()
    const rawUs = pointerClientXToTimeUs(event.clientX, rect)
    const snap = snapTimeUs({
      rawTimeUs: rawUs,
      targetsUs: collectSnapTargetsUs({ tracks, playheadUs }),
      pxPerSecond,
      enabled: snapEnabled && !event.altKey
    })
    setPlayheadUs(snap.timeUs)
  }

  const handleRulerPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isScrubbingPlayheadRef.current) return
    const rect = event.currentTarget.getBoundingClientRect()
    const rawUs = pointerClientXToTimeUs(event.clientX, rect)
    const snap = snapTimeUs({
      rawTimeUs: rawUs,
      targetsUs: collectSnapTargetsUs({ tracks, playheadUs }),
      pxPerSecond,
      enabled: snapEnabled && !event.altKey
    })
    setPlayheadUs(snap.timeUs)
  }

  const handleRulerPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isScrubbingPlayheadRef.current) return
    isScrubbingPlayheadRef.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  // Clip drag & trim via pointer capture (local state during drag; single undo commit on release)
  const beginClipDrag = (
    event: ReactPointerEvent<HTMLElement>,
    mode: DragMode,
    track: Track,
    clip: TimelineClip
  ): void => {
    const asset = assetMap.get(clip.assetId)
    if (!asset) return

    event.stopPropagation()
    event.preventDefault()
    timelineActions.selectClipAndPreviewSource(clip.id, mode === 'move' && (event.shiftKey || event.ctrlKey || event.metaKey))
    event.currentTarget.setPointerCapture(event.pointerId)

    const origEnd = getClipTimelineEndUs(clip)
    setDragState({
      mode,
      clipId: clip.id,
      originTrackId: track.id,
      targetTrackId: track.id,
      startClientX: event.clientX,
      origTimelineStartUs: clip.timelineStartUs,
      origTimelineEndUs: origEnd,
      previewStartUs: clip.timelineStartUs,
      previewEndUs: origEnd,
      sourceStartUs: clip.sourceStartUs,
      sourceEndUs: clip.sourceEndUs,
      playbackRate: clip.playbackRate,
      asset,
      snapTargetsUs: collectSnapTargetsUs({ tracks, playheadUs, excludeClipIds: [clip.id] })
    })
  }

  const updateClipDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    if (!dragState) return
    const deltaPx = event.clientX - dragState.startClientX
    const deltaUs = Math.round((deltaPx / pxPerSecond) * 1_000_000)
    const allowSnap = snapEnabled && !event.altKey
    const rate = dragState.playbackRate > 0 ? dragState.playbackRate : 1

    if (dragState.mode === 'move') {
      const durationUs = dragState.origTimelineEndUs - dragState.origTimelineStartUs
      const rawStartUs = Math.max(0, dragState.origTimelineStartUs + deltaUs)
      const startSnap = snapTimeUs({
        rawTimeUs: rawStartUs,
        targetsUs: dragState.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })
      const endSnap = snapTimeUs({
        rawTimeUs: rawStartUs + durationUs,
        targetsUs: dragState.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })

      let nextStart = rawStartUs
      let snappedAt: number | null = null
      if (
        startSnap.snappedToUs !== null &&
        (endSnap.snappedToUs === null ||
          Math.abs(startSnap.snappedToUs - rawStartUs) <=
            Math.abs(endSnap.snappedToUs - (rawStartUs + durationUs)))
      ) {
        nextStart = startSnap.timeUs
        snappedAt = startSnap.snappedToUs
      } else if (endSnap.snappedToUs !== null) {
        nextStart = Math.max(0, endSnap.timeUs - durationUs)
        snappedAt = endSnap.snappedToUs
      }

      // Detect compatible target track under pointer Y for cross-track dragging.
      let targetTrackId = dragState.targetTrackId
      for (const candidate of tracks) {
        const el = trackRefs.current.get(candidate.id)
        if (!el) continue
        const rect = el.getBoundingClientRect()
        if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
          if (isAssetCompatibleWithTrack(dragState.asset.mediaType, candidate.type)) {
            targetTrackId = candidate.id
          }
          break
        }
      }

      setActiveSnapTargetUs(snappedAt)
      setDragState({
        ...dragState,
        targetTrackId,
        previewStartUs: nextStart,
        previewEndUs: nextStart + durationUs
      })
      return
    }

    if (dragState.mode === 'trim-left') {
      const rawStart = Math.max(0, dragState.origTimelineStartUs + deltaUs)
      const snapped = snapTimeUs({
        rawTimeUs: rawStart,
        targetsUs: dragState.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })
      const minStartFromSource = Math.max(
        0,
        dragState.origTimelineStartUs - Math.round(dragState.sourceStartUs / rate)
      )
      const maxStart = Math.max(minStartFromSource, dragState.origTimelineEndUs - minClipDurationUs)
      const clampedStart = Math.max(minStartFromSource, Math.min(maxStart, snapped.timeUs))
      setActiveSnapTargetUs(clampedStart === snapped.snappedToUs ? snapped.snappedToUs : null)
      setDragState({
        ...dragState,
        previewStartUs: clampedStart
      })
      return
    }

    if (dragState.mode === 'trim-right') {
      const rawEnd = Math.max(dragState.origTimelineStartUs + minClipDurationUs, dragState.origTimelineEndUs + deltaUs)
      const snapped = snapTimeUs({
        rawTimeUs: rawEnd,
        targetsUs: dragState.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })
      let maxEnd = Number.POSITIVE_INFINITY
      if (dragState.asset.mediaType !== 'image' && dragState.asset.durationUs > 0) {
        const maxSourceRemaining = dragState.asset.durationUs - dragState.sourceStartUs
        maxEnd = dragState.origTimelineStartUs + Math.round(maxSourceRemaining / rate)
      }
      const clampedEnd = Math.max(
        dragState.origTimelineStartUs + minClipDurationUs,
        Math.min(maxEnd, snapped.timeUs)
      )
      setActiveSnapTargetUs(clampedEnd === snapped.snappedToUs ? snapped.snappedToUs : null)
      setDragState({
        ...dragState,
        previewEndUs: clampedEnd
      })
    }
  }

  const endClipDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    if (!dragState) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    const active = dragState
    setDragState(null)
    setActiveSnapTargetUs(null)

    if (active.mode === 'move') {
      if (
        active.previewStartUs !== active.origTimelineStartUs ||
        active.targetTrackId !== active.originTrackId
      ) {
        timelineActions.moveClip(active.clipId, active.targetTrackId, active.previewStartUs)
      }
    } else if (active.mode === 'trim-left') {
      if (active.previewStartUs !== active.origTimelineStartUs) {
        timelineActions.trimClipLeft(active.clipId, active.previewStartUs)
      }
    } else if (active.mode === 'trim-right') {
      if (active.previewEndUs !== active.origTimelineEndUs) {
        timelineActions.trimClipRight(active.clipId, active.previewEndUs)
      }
    }
  }

  // Native HTML5 drag-and-drop from Media Bin
  const handleTrackDragOver = (event: ReactDragEvent<HTMLDivElement>, track: Track): void => {
    if (!event.dataTransfer.types.includes(REELX_ASSET_DRAG_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    const assetId = event.dataTransfer.getData(REELX_ASSET_DRAG_MIME)
    const asset = assetId ? assetMap.get(assetId) : undefined
    const compatible = asset ? isAssetCompatibleWithTrack(asset.mediaType, track.type) : true
    setDropHoverTrackId(track.id)
    setDropHoverCompatible(compatible)
  }

  const handleTrackDrop = (event: ReactDragEvent<HTMLDivElement>, track: Track): void => {
    setDropHoverTrackId(null)
    setDropHoverCompatible(true)
    const assetId = event.dataTransfer.getData(REELX_ASSET_DRAG_MIME)
    if (!assetId) return
    event.preventDefault()

    const rect = event.currentTarget.getBoundingClientRect()
    const rawUs = pointerClientXToTimeUs(event.clientX, rect)
    const snapped = snapTimeUs({
      rawTimeUs: rawUs,
      targetsUs: collectSnapTargetsUs({ tracks, playheadUs }),
      pxPerSecond,
      enabled: snapEnabled && !event.altKey
    })
    timelineActions.addAssetAtTime(assetId, track.id, snapped.timeUs)
  }

  const handleAttemptDeleteTrack = (track: Track): void => {
    const res = timelineActions.removeTrack(track.id, false)
    if (!res.ok && res.needsConfirm) {
      setConfirmDeleteTrack(track)
    }
  }

  const playheadLeftPx = timeUsToPixels(playheadUs, pxPerSecond)

  return (
    <section
      aria-label="Timeline"
      className="flex h-64 shrink-0 flex-col border-t border-white/[0.08] bg-[#0d1016] select-none"
    >
      {/* Timeline Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] bg-[#101319] px-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
            Timeline
          </span>
          <span className="font-mono text-[11px] tabular-nums text-[#eef1f6]">
            {formatTimelineTimecode(playheadUs)}
          </span>
          {isPlaying && (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300">
              Playing
            </span>
          )}
          {activeProject && (
            <span className="hidden sm:inline font-mono text-[10px] text-[#6e788a]">
              {formatFrameRate(
                activeProject.settings.fpsNumerator,
                activeProject.settings.fpsDenominator
              )}
            </span>
          )}

          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />

          <Button
            variant="ghost"
            size="sm"
            disabled={!activeProject}
            onClick={() => timelineActions.addTrack('video')}
            title="Add video track"
          >
            <Plus className="h-3 w-3 text-[#6384f5]" />
            Video
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!activeProject}
            onClick={() => timelineActions.addTrack('audio')}
            title="Add audio track"
          >
            <Plus className="h-3 w-3 text-emerald-400" />
            Audio
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!activeProject}
            onClick={() => timelineActions.splitAtPlayhead()}
            title="Split clip at playhead"
          >
            <Scissors className="h-3.5 w-3.5" />
            Split
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!activeProject || selectedClipIds.length === 0}
            onClick={() => timelineActions.deleteSelectedClips()}
            title="Delete selected clip(s) (Delete)"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </Button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleSnap}
            title="Toggle snapping (hold Alt while dragging to bypass)"
            aria-pressed={snapEnabled}
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
              snapEnabled
                ? 'border-[#6384f5]/45 bg-[#6384f5]/15 text-[#b3c4ff]'
                : 'border-white/[0.07] bg-transparent text-[#7c8698] hover:text-[#dce2ec]'
            }`}
          >
            <Magnet className="h-3 w-3" />
            Snap
          </button>

          <span className="mx-0.5 h-4 w-px bg-white/[0.08]" aria-hidden="true" />

          <button
            type="button"
            onClick={zoomOut}
            disabled={pxPerSecond <= MIN_PX_PER_SECOND}
            aria-label="Zoom out timeline"
            title="Zoom out"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#8c96a7] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <input
            type="range"
            aria-label="Timeline zoom"
            min={MIN_PX_PER_SECOND}
            max={MAX_PX_PER_SECOND}
            step={2}
            value={Math.round(pxPerSecond)}
            onChange={(event) => setPxPerSecond(Number(event.target.value))}
            className="hidden md:block h-1 w-20 cursor-pointer accent-[#6384f5]"
          />
          <button
            type="button"
            onClick={zoomIn}
            disabled={pxPerSecond >= MAX_PX_PER_SECOND}
            aria-label="Zoom in timeline"
            title="Zoom in"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[#8c96a7] hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitZoom}
            title="Fit timeline to content"
            aria-label="Fit timeline to content"
            className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[#8c96a7] hover:bg-white/[0.06] hover:text-white"
          >
            <Maximize2 className="h-3 w-3" />
            Fit
          </button>
        </div>
      </div>

      {/* Inline Track Delete Confirmation */}
      {confirmDeleteTrack && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11.5px] text-amber-100">
          <span>
            Track <strong>{confirmDeleteTrack.name}</strong> contains{' '}
            {confirmDeleteTrack.clips.length} clip(s). Remove the track and those timeline clips?
            (Source media stays intact.)
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteTrack(null)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                timelineActions.removeTrack(confirmDeleteTrack.id, true)
                setConfirmDeleteTrack(null)
              }}
              className="border-red-500/40 bg-red-500/20 text-red-100 hover:bg-red-500/30"
            >
              Delete Track
            </Button>
          </div>
        </div>
      )}

      {/* Scrollable Track Grid */}
      {!activeProject ? (
        <div className="flex flex-1 items-center justify-center text-[12px] text-[#667085]">
          Create or open a project to edit tracks and clips on the timeline.
        </div>
      ) : (
        <div
          ref={scrollContainerRef}
          className="relative flex min-h-0 flex-1 flex-col overflow-auto"
        >
          <div
            className="flex flex-col"
            style={{ width: `${TRACK_HEADER_WIDTH + canvasWidthPx}px`, minWidth: '100%' }}
          >
            {/* Ruler Row */}
            <div className="sticky top-0 z-20 flex h-6 shrink-0 border-b border-white/[0.08] bg-[#0b0d12]">
              <div
                style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                className="sticky left-0 z-30 flex shrink-0 items-center border-r border-white/[0.08] bg-[#0f1218] px-3 text-[10px] font-medium uppercase tracking-[0.06em] text-[#6e788a]"
              >
                Tracks ({tracks.length})
              </div>
              <div
                onPointerDown={handleRulerPointerDown}
                onPointerMove={handleRulerPointerMove}
                onPointerUp={handleRulerPointerUp}
                onPointerCancel={handleRulerPointerUp}
                style={{ width: `${canvasWidthPx}px` }}
                className="relative h-full shrink-0 cursor-ew-resize"
              >
                {rulerTicks.map((tick) => (
                  <div
                    key={tick.timeUs}
                    style={{ left: `${tick.leftPx}px` }}
                    className="pointer-events-none absolute top-0 bottom-0 flex flex-col justify-end border-l border-white/[0.12] pl-1"
                  >
                    <span className="font-mono text-[9.5px] leading-none text-[#7c8698] pb-1">
                      {tick.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Track Rows */}
            <div className="relative flex flex-col divide-y divide-white/[0.06]">
              {tracks.map((track, trackIndex) => {
                const isSelectedTrack = selectedTrackId === track.id
                const isDropTarget = dropHoverTrackId === track.id
                const isEditing = editingTrackId === track.id

                return (
                  <div
                    key={track.id}
                    className="flex shrink-0"
                    style={{ height: `${TRACK_HEIGHT}px` }}
                  >
                    {/* Sticky Track Header */}
                    <div
                      onClick={() => selectTrack(track.id)}
                      style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                      className={`sticky left-0 z-10 flex shrink-0 items-center justify-between gap-1.5 border-r border-white/[0.08] px-2.5 transition-colors ${
                        isSelectedTrack ? 'bg-[#171d29]' : 'bg-[#101319] hover:bg-[#131720]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`h-5 w-1 shrink-0 rounded-full ${
                            track.type === 'video' ? 'bg-[#6384f5]/80' : 'bg-emerald-400/80'
                          }`}
                        />
                        {track.type === 'video' ? (
                          <Video className="h-3.5 w-3.5 shrink-0 text-[#8da7ff]" />
                        ) : (
                          <AudioWaveform className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                        )}
                        {isEditing ? (
                          <input
                            type="text"
                            autoFocus
                            value={editingTrackName}
                            maxLength={120}
                            onChange={(event) => setEditingTrackName(event.target.value)}
                            onBlur={() => {
                              timelineActions.renameTrack(track.id, editingTrackName)
                              setEditingTrackId(null)
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                timelineActions.renameTrack(track.id, editingTrackName)
                                setEditingTrackId(null)
                              } else if (event.key === 'Escape') {
                                setEditingTrackId(null)
                              }
                            }}
                            className="h-6 w-24 rounded border border-[#6384f5] bg-[#0b0d11] px-1 text-[11.5px] text-white focus:outline-none"
                          />
                        ) : (
                          <span
                            onDoubleClick={() => {
                              setEditingTrackId(track.id)
                              setEditingTrackName(track.name)
                            }}
                            title="Double-click to rename track"
                            className="truncate text-[11.5px] font-medium text-[#dce2ec]"
                          >
                            {track.name}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        {track.type === 'video' ? (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation()
                              timelineActions.toggleTrackHidden(track.id)
                            }}
                            title={track.hidden ? 'Show track' : 'Hide track'}
                            aria-label={track.hidden ? `Show ${track.name}` : `Hide ${track.name}`}
                            className={`flex h-5 w-5 items-center justify-center rounded ${
                              track.hidden
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'text-[#6e788a] hover:bg-white/[0.06] hover:text-white'
                            }`}
                          >
                            {track.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation()
                              timelineActions.toggleTrackMuted(track.id)
                            }}
                            title={track.muted ? 'Unmute track' : 'Mute track'}
                            aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
                            className={`flex h-5 w-5 items-center justify-center rounded ${
                              track.muted
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'text-[#6e788a] hover:bg-white/[0.06] hover:text-white'
                            }`}
                          >
                            {track.muted ? (
                              <VolumeX className="h-3 w-3" />
                            ) : (
                              <Volume2 className="h-3 w-3" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            timelineActions.reorderTrack(track.id, 'up')
                          }}
                          disabled={trackIndex === 0}
                          title="Move track up"
                          aria-label={`Move ${track.name} up`}
                          className="flex h-5 w-4 items-center justify-center rounded text-[#6e788a] hover:bg-white/[0.06] hover:text-white disabled:opacity-25"
                        >
                          <ArrowUp className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            timelineActions.reorderTrack(track.id, 'down')
                          }}
                          disabled={trackIndex === tracks.length - 1}
                          title="Move track down"
                          aria-label={`Move ${track.name} down`}
                          className="flex h-5 w-4 items-center justify-center rounded text-[#6e788a] hover:bg-white/[0.06] hover:text-white disabled:opacity-25"
                        >
                          <ArrowDown className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            handleAttemptDeleteTrack(track)
                          }}
                          disabled={tracks.length <= 1}
                          title="Remove track"
                          aria-label={`Remove ${track.name}`}
                          className="flex h-5 w-5 items-center justify-center rounded text-[#6e788a] hover:bg-red-500/20 hover:text-red-300 disabled:opacity-25"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </div>

                    {/* Track Lane */}
                    <div
                      ref={(el) => {
                        if (el) trackRefs.current.set(track.id, el)
                        else trackRefs.current.delete(track.id)
                      }}
                      onClick={() => {
                        clearClipSelection()
                        selectTrack(track.id)
                      }}
                      onDragOver={(event) => handleTrackDragOver(event, track)}
                      onDragLeave={() => {
                        setDropHoverTrackId((prev) => (prev === track.id ? null : prev))
                      }}
                      onDrop={(event) => handleTrackDrop(event, track)}
                      style={{ width: `${canvasWidthPx}px` }}
                      className={`relative h-full shrink-0 transition-colors ${
                        isDropTarget
                          ? dropHoverCompatible
                            ? 'bg-[#6384f5]/[0.14]'
                            : 'bg-red-500/[0.12]'
                          : track.hidden || track.muted
                            ? 'bg-[#0b0d12]/60 opacity-65'
                            : 'bg-[#0b0d12]'
                      }`}
                    >
                      {track.clips.length === 0 && !dragState && (
                        <div className="pointer-events-none flex h-full items-center px-4 text-[11px] text-[#4c5566]">
                          Drop {track.type === 'video' ? 'video or image' : 'audio'} media here
                        </div>
                      )}

                      {track.clips.map((clip) => {
                        const isDraggingThis = dragState?.clipId === clip.id
                        if (isDraggingThis && dragState.targetTrackId !== track.id) {
                          return null
                        }

                        const renderStartUs = isDraggingThis
                          ? dragState.previewStartUs
                          : clip.timelineStartUs
                        const renderEndUs = isDraggingThis
                          ? dragState.previewEndUs
                          : getClipTimelineEndUs(clip)
                        const durationUs = Math.max(1, renderEndUs - renderStartUs)
                        const leftPx = timeUsToPixels(renderStartUs, pxPerSecond)
                        const widthPx = Math.max(18, timeUsToPixels(durationUs, pxPerSecond))
                        const asset = assetMap.get(clip.assetId)
                        const label = asset ? getMediaFileName(asset.path) : 'Missing'
                        const isSelected = selectedClipIds.includes(clip.id)
                        const isUnderPlayhead = activeClipIds.includes(clip.id)

                        return (
                          <div
                            key={clip.id}
                            role="button"
                            tabIndex={0}
                            onClick={(event) => {
                              event.stopPropagation()
                            }}
                            onPointerDown={(event) => beginClipDrag(event, 'move', track, clip)}
                            onPointerMove={updateClipDrag}
                            onPointerUp={endClipDrag}
                            onPointerCancel={endClipDrag}
                            style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                            title={`${label} · ${formatTimelineTimecode(durationUs)}`}
                            className={`group absolute top-1.5 bottom-1.5 flex cursor-grab items-center overflow-hidden rounded-md border px-2 transition-shadow active:cursor-grabbing ${clipColorClasses(asset?.mediaType, isSelected)} ${isDraggingThis ? 'z-20 shadow-lg opacity-90' : 'z-[2]'} ${isUnderPlayhead && !isSelected ? 'ring-1 ring-white/40' : ''}`}
                          >
                            {/* Left Trim Handle */}
                            <div
                              onPointerDown={(event) =>
                                beginClipDrag(event, 'trim-left', track, clip)
                              }
                              onPointerMove={updateClipDrag}
                              onPointerUp={endClipDrag}
                              onPointerCancel={endClipDrag}
                              title="Trim start"
                              className="absolute top-0 bottom-0 left-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/30"
                            />

                            <div className="pointer-events-none flex min-w-0 flex-1 items-center justify-between gap-1.5 px-0.5">
                              <span className="truncate text-[11px] font-medium leading-none">
                                {label}
                              </span>
                              {widthPx > 96 && (
                                <span className="shrink-0 font-mono text-[9.5px] opacity-80">
                                  {formatTimelineTimecode(durationUs)}
                                </span>
                              )}
                            </div>

                            {/* Right Trim Handle */}
                            <div
                              onPointerDown={(event) =>
                                beginClipDrag(event, 'trim-right', track, clip)
                              }
                              onPointerMove={updateClipDrag}
                              onPointerUp={endClipDrag}
                              onPointerCancel={endClipDrag}
                              title="Trim end"
                              className="absolute top-0 bottom-0 right-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/30"
                            />
                          </div>
                        )
                      })}

                      {/* Render ghost clip when dragging across tracks */}
                      {dragState &&
                        dragState.mode === 'move' &&
                        dragState.targetTrackId === track.id &&
                        dragState.originTrackId !== track.id && (
                          <div
                            style={{
                              left: `${timeUsToPixels(dragState.previewStartUs, pxPerSecond)}px`,
                              width: `${Math.max(
                                18,
                                timeUsToPixels(
                                  dragState.previewEndUs - dragState.previewStartUs,
                                  pxPerSecond
                                )
                              )}px`
                            }}
                            className={`pointer-events-none absolute top-1.5 bottom-1.5 z-20 flex items-center rounded-md border px-2 opacity-85 shadow-lg ${clipColorClasses(dragState.asset.mediaType, true)}`}
                          >
                            <span className="truncate text-[11px] font-medium">
                              {getMediaFileName(dragState.asset.path)}
                            </span>
                          </div>
                        )}
                    </div>
                  </div>
                )
              })}

              {/* Vertical Snap Guide */}
              {activeSnapTargetUs !== null && (
                <div
                  aria-hidden="true"
                  style={{ left: `${TRACK_HEADER_WIDTH + timeUsToPixels(activeSnapTargetUs, pxPerSecond)}px` }}
                  className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-amber-400/90"
                />
              )}

              {/* Playhead Line */}
              <div
                aria-hidden="true"
                style={{ left: `${TRACK_HEADER_WIDTH + playheadLeftPx}px` }}
                className="pointer-events-none absolute top-0 bottom-0 z-30 w-[1.5px] bg-[#ff5d6c]"
              >
                <div className="absolute -top-6 -left-[4px] h-2.5 w-2.5 rotate-45 rounded-[1px] bg-[#ff5d6c]" />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
