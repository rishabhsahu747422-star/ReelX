import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  AudioWaveform,
  Bookmark,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  Files,
  Focus,
  Lock,
  Magnet,
  Maximize2,
  Plus,
  Scissors,
  Trash2,
  Unlock,
  Video,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { MediaAsset, TimelineClip, Track } from '@shared/project'
import { getEditingToolDescriptor } from '@shared/editingTools'
import { formatFrameRate } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import {
  MAX_PX_PER_SECOND,
  MIN_PX_PER_SECOND,
  collectSnapTargetsUs,
  computeCursorZoom,
  computeFitPxPerSecond,
  computeFitSelectionViewport,
  computeRulerStepSeconds,
  formatRulerTime,
  formatTimelineTimecode,
  getClipTimelineEndUs,
  getMinClipDurationUs,
  getProjectTimelineDurationUs,
  getTrimHandleWidthPx,
  isAssetCompatibleWithTrack,
  pixelsToTimeUs,
  snapTimeUs,
  timeUsToPixels
} from '@shared/timeline'
import { useProjectStore } from '../../store/projectStore'
import {
  REELX_ASSET_DRAG_MIME,
  useTimelineStore,
  type EditPlacementMode
} from '../../store/timelineStore'
import { timelineActions } from '../../lib/timelineActions'
import { useVideoFrameThumbnail } from '../../lib/frameThumbCache'
import { Button } from '../ui/Button'

/**
 * Lazily displays a real FFmpeg-extracted video frame inside a visible timeline clip.
 * Returns null cleanly when unavailable (never renders fake/placeholder frames).
 */
function TimelineClipFilmstripBg({
  asset,
  sourceStartUs,
  enabled
}: {
  asset: MediaAsset | undefined
  sourceStartUs: number
  enabled: boolean
}) {
  const frameUrl = useVideoFrameThumbnail({
    assetId: asset?.id,
    filePath: asset?.path,
    timestampUs: sourceStartUs,
    maxWidth: 160,
    enabled: Boolean(enabled && asset?.mediaType === 'video')
  })
  if (!frameUrl) return null
  return (
    <>
      <img
        src={frameUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#070a12]/80 via-[#070a12]/45 to-[#070a12]/70"
      />
    </>
  )
}

const TRACK_HEADER_WIDTH = 228
const TRACK_HEIGHT = 48
const VIRTUAL_OVERSCAN_PX = 400

type DragMode = 'move' | 'trim-left' | 'trim-right'

interface BatchClipDragItem {
  clipId: string
  originTrackId: string
  origStartUs: number
  origEndUs: number
  mediaType: MediaAsset['mediaType']
}

interface ActiveDragState {
  mode: DragMode
  anchorClipId: string
  originTrackId: string
  targetTrackId: string
  startClientX: number
  origTimelineStartUs: number
  origTimelineEndUs: number
  previewStartUs: number
  previewEndUs: number
  previewDeltaUs: number
  sourceStartUs: number
  sourceEndUs: number
  playbackRate: number
  asset: MediaAsset
  snapTargetsUs: number[]
  batchItems: BatchClipDragItem[]
}

interface ContextMenuState {
  x: number
  y: number
  kind: 'clip' | 'track'
  trackId: string
  clipId?: string
  clickTimeUs: number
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
  const clipEffects = useProjectStore((state) => state.clipEffects)
  const selectedClipIds = useTimelineStore((state) => state.selectedClipIds)
  const selectedTrackId = useTimelineStore((state) => state.selectedTrackId)
  const activeClipIds = useTimelineStore((state) => state.activeClipIds)
  const playheadUs = useTimelineStore((state) => state.playheadUs)
  const isPlaying = useTimelineStore((state) => state.isPlaying)
  const pxPerSecond = useTimelineStore((state) => state.pxPerSecond)
  const snapEnabled = useTimelineStore((state) => state.snapEnabled)
  const activeSnapTargetUs = useTimelineStore((state) => state.activeSnapTargetUs)
  const focusRangeRequest = useTimelineStore((state) => state.focusRangeRequest)
  const editPlacementMode = useTimelineStore((state) => state.editPlacementMode)
  const lockedTrackIds = useTimelineStore((state) => state.lockedTrackIds)
  const soloTrackIds = useTimelineStore((state) => state.soloTrackIds)
  const markers = useTimelineStore((state) => state.markers)
  const clipboardCount = useTimelineStore((state) => state.clipboardEntries.length)

  const setPlayheadUs = useTimelineStore((state) => state.setPlayheadUs)
  const setPreviewMode = useTimelineStore((state) => state.setPreviewMode)
  const setEditPlacementMode = useTimelineStore((state) => state.setEditPlacementMode)
  const setPxPerSecond = useTimelineStore((state) => state.setPxPerSecond)
  const zoomIn = useTimelineStore((state) => state.zoomIn)
  const zoomOut = useTimelineStore((state) => state.zoomOut)
  const toggleSnap = useTimelineStore((state) => state.toggleSnap)
  const selectTrack = useTimelineStore((state) => state.selectTrack)
  const clearClipSelection = useTimelineStore((state) => state.clearClipSelection)
  const setActiveSnapTargetUs = useTimelineStore((state) => state.setActiveSnapTargetUs)
  const clearFocusRangeRequest = useTimelineStore((state) => state.clearFocusRangeRequest)

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const trackRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const dragRafRef = useRef<number | null>(null)
  const pendingDragRef = useRef<ActiveDragState | null>(null)
  const dragStateRef = useRef<ActiveDragState | null>(null)

  const [dragState, setDragState] = useState<ActiveDragState | null>(null)
  const [dropHoverTrackId, setDropHoverTrackId] = useState<string | null>(null)
  const [dropHoverCompatible, setDropHoverCompatible] = useState<boolean>(true)
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null)
  const [editingTrackName, setEditingTrackName] = useState('')
  const [confirmDeleteTrack, setConfirmDeleteTrack] = useState<Track | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [viewportRange, setViewportRange] = useState<{ startPx: number; endPx: number }>({
    startPx: 0,
    endPx: 2400
  })

  dragStateRef.current = dragState

  const tracks = activeProject?.tracks ?? []
  const assets = activeProject?.assets ?? []
  const lockedSet = useMemo(() => new Set(lockedTrackIds), [lockedTrackIds])
  const soloSet = useMemo(() => new Set(soloTrackIds), [soloTrackIds])
  const markerTimesUs = useMemo(() => markers.map((m) => m.timeUs), [markers])

  const assetMap = useMemo(() => {
    const map = new Map<string, MediaAsset>()
    for (const asset of assets) map.set(asset.id, asset)
    return map
  }, [assets])

  const contentDurationUs = useMemo(() => getProjectTimelineDurationUs(tracks), [tracks])
  const displayDurationUs = Math.max(
    30_000_000,
    contentDurationUs + 15_000_000,
    playheadUs + 10_000_000
  )
  const canvasWidthPx = Math.max(700, Math.ceil(timeUsToPixels(displayDurationUs, pxPerSecond)))
  const rulerStepSec = useMemo(() => computeRulerStepSeconds(pxPerSecond), [pxPerSecond])

  // Track horizontal scroll viewport for efficient clip virtualization
  const updateViewportWindow = (): void => {
    const el = scrollContainerRef.current
    if (!el) return
    const nextStart = Math.max(0, el.scrollLeft - VIRTUAL_OVERSCAN_PX)
    const nextEnd = el.scrollLeft + el.clientWidth + VIRTUAL_OVERSCAN_PX
    setViewportRange((prev) =>
      Math.abs(prev.startPx - nextStart) < 120 && Math.abs(prev.endPx - nextEnd) < 120
        ? prev
        : { startPx: nextStart, endPx: nextEnd }
    )
  }

  useEffect(() => {
    updateViewportWindow()
    window.addEventListener('resize', updateViewportWindow)
    return () => {
      window.removeEventListener('resize', updateViewportWindow)
      if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current)
    }
  }, [canvasWidthPx])

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return
    const onPointer = (): void => setContextMenu(null)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setContextMenu(null)
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [contextMenu])

  // Cursor-centered Ctrl+Wheel zoom on the timeline viewport
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const cursorOffsetPx = Math.max(0, event.clientX - rect.left - TRACK_HEADER_WIDTH)
      const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2
      const next = computeCursorZoom({
        currentPxPerSecond: useTimelineStore.getState().pxPerSecond,
        nextPxPerSecond: useTimelineStore.getState().pxPerSecond * factor,
        scrollLeftPx: el.scrollLeft,
        cursorOffsetPx
      })
      setPxPerSecond(next.pxPerSecond)
      requestAnimationFrame(() => {
        el.scrollLeft = next.scrollLeftPx
        updateViewportWindow()
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [setPxPerSecond])

  // Auto-scroll/fit viewport when an AI draft is applied so clips are never stranded off-screen
  useEffect(() => {
    if (!focusRangeRequest) return
    const el = scrollContainerRef.current
    if (!el) {
      clearFocusRangeRequest()
      return
    }
    const viewportWidth = Math.max(200, el.clientWidth - TRACK_HEADER_WIDTH)
    const rangeUs = Math.max(1_000_000, focusRangeRequest.endUs - focusRangeRequest.startUs)
    const fitPx = Math.max(
      MIN_PX_PER_SECOND,
      Math.min(MAX_PX_PER_SECOND, (viewportWidth * 0.85) / (rangeUs / 1_000_000))
    )
    setPxPerSecond(fitPx)
    const targetLeft = Math.max(0, timeUsToPixels(focusRangeRequest.startUs, fitPx) - 32)
    requestAnimationFrame(() => {
      el.scrollLeft = targetLeft
      updateViewportWindow()
    })
    clearFocusRangeRequest()
  }, [focusRangeRequest, clearFocusRangeRequest, setPxPerSecond])

  const rulerTicks = useMemo(() => {
    const stepUs = Math.round(rulerStepSec * 1_000_000)
    const startIdx = Math.max(0, Math.floor(pixelsToTimeUs(viewportRange.startPx, pxPerSecond) / stepUs))
    const endIdx = Math.min(
      Math.ceil(displayDurationUs / stepUs),
      Math.ceil(pixelsToTimeUs(viewportRange.endPx, pxPerSecond) / stepUs) + 1
    )
    const ticks: Array<{ timeUs: number; leftPx: number; label: string }> = []
    for (let i = startIdx; i <= endIdx; i += 1) {
      const timeUs = i * stepUs
      ticks.push({
        timeUs,
        leftPx: timeUsToPixels(timeUs, pxPerSecond),
        label: formatRulerTime(timeUs)
      })
    }
    return ticks
  }, [displayDurationUs, pxPerSecond, rulerStepSec, viewportRange.endPx, viewportRange.startPx])

  const minClipDurationUs = getMinClipDurationUs(activeProject?.settings)

  const handleFitZoom = (): void => {
    const viewport = scrollContainerRef.current
    const width = viewport ? Math.max(200, viewport.clientWidth - TRACK_HEADER_WIDTH) : 800
    setPxPerSecond(computeFitPxPerSecond(contentDurationUs, width))
    if (viewport) {
      viewport.scrollLeft = 0
      requestAnimationFrame(updateViewportWindow)
    }
  }

  const handleFitSelected = (): void => {
    const viewport = scrollContainerRef.current
    const width = viewport ? Math.max(200, viewport.clientWidth - TRACK_HEADER_WIDTH) : 800
    const fit = computeFitSelectionViewport(tracks, selectedClipIds, width)
    if (!fit) return
    setPxPerSecond(fit.pxPerSecond)
    if (viewport) {
      requestAnimationFrame(() => {
        viewport.scrollLeft = fit.scrollLeftPx
        updateViewportWindow()
      })
    }
  }

  const pointerClientXToTimeUs = (clientX: number, laneRect: DOMRect): number => {
    return pixelsToTimeUs(clientX - laneRect.left, pxPerSecond)
  }

  // Ruler playhead scrubbing
  const isScrubbingPlayheadRef = useRef(false)
  const handleRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!activeProject || event.button !== 0) return
    event.preventDefault()
    setPreviewMode('timeline')
    isScrubbingPlayheadRef.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = event.currentTarget.getBoundingClientRect()
    const rawUs = pointerClientXToTimeUs(event.clientX, rect)
    const snap = snapTimeUs({
      rawTimeUs: rawUs,
      targetsUs: collectSnapTargetsUs({ tracks, playheadUs, markerTimesUs }),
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
      targetsUs: collectSnapTargetsUs({ tracks, playheadUs, markerTimesUs }),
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

  // Schedule throttled drag state updates via requestAnimationFrame
  const scheduleDragUpdate = (next: ActiveDragState): void => {
    pendingDragRef.current = next
    if (dragRafRef.current !== null) return
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = null
      if (pendingDragRef.current) {
        setDragState(pendingDragRef.current)
      }
    })
  }

  // Clip drag (supports multi-clip group move!) & trim via pointer capture
  const beginClipDrag = (
    event: ReactPointerEvent<HTMLElement>,
    mode: DragMode,
    track: Track,
    clip: TimelineClip
  ): void => {
    if (event.button !== 0) return
    const asset = assetMap.get(clip.assetId)
    if (!asset) return

    event.stopPropagation()
    event.preventDefault()

    // Track selection rules (Shift range, Ctrl/Cmd toggle, single clip seek vs trim/group drag)
    if (mode === 'move' && event.shiftKey) {
      timelineActions.selectClipRange(clip.id)
    } else if (mode === 'move' && (event.ctrlKey || event.metaKey)) {
      timelineActions.selectClipAndPreviewSource(clip.id, true, { seekPreview: false })
    } else if (mode !== 'move') {
      timelineActions.selectClipAndPreviewSource(clip.id, false, { seekPreview: false })
    } else if (!selectedClipIds.includes(clip.id) || selectedClipIds.length === 1) {
      timelineActions.selectClipAndPreviewSource(clip.id, false, { seekPreview: true })
    }

    // Refuse dragging/trimming on locked tracks with actionable message
    if (lockedSet.has(track.id)) {
      useProjectStore
        .getState()
        .setError(`Track "${track.name}" is locked. Unlock it before editing.`)
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)

    // Collect selected clips for multi-clip move (excluding locked tracks)
    const activeSelection =
      mode === 'move' && selectedClipIds.includes(clip.id) ? selectedClipIds : [clip.id]
    const selSet = new Set(activeSelection)
    const batchItems: BatchClipDragItem[] = []
    for (const t of tracks) {
      if (lockedSet.has(t.id)) continue
      for (const c of t.clips) {
        if (!selSet.has(c.id)) continue
        const a = assetMap.get(c.assetId)
        if (!a) continue
        batchItems.push({
          clipId: c.id,
          originTrackId: t.id,
          origStartUs: c.timelineStartUs,
          origEndUs: getClipTimelineEndUs(c),
          mediaType: a.mediaType
        })
      }
    }

    const origEnd = getClipTimelineEndUs(clip)
    const excludeIds = batchItems.map((i) => i.clipId)
    const initial: ActiveDragState = {
      mode,
      anchorClipId: clip.id,
      originTrackId: track.id,
      targetTrackId: track.id,
      startClientX: event.clientX,
      origTimelineStartUs: clip.timelineStartUs,
      origTimelineEndUs: origEnd,
      previewStartUs: clip.timelineStartUs,
      previewEndUs: origEnd,
      previewDeltaUs: 0,
      sourceStartUs: clip.sourceStartUs,
      sourceEndUs: clip.sourceEndUs,
      playbackRate: clip.playbackRate,
      asset,
      snapTargetsUs: collectSnapTargetsUs({
        tracks,
        playheadUs,
        excludeClipIds: excludeIds,
        markerTimesUs
      }),
      batchItems
    }
    pendingDragRef.current = initial
    setDragState(initial)
  }

  const updateClipDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const current = pendingDragRef.current ?? dragStateRef.current
    if (!current) return
    const deltaPx = event.clientX - current.startClientX
    const rawDeltaUs = Math.round((deltaPx / pxPerSecond) * 1_000_000)
    const allowSnap = snapEnabled && !event.altKey
    const rate = current.playbackRate > 0 ? current.playbackRate : 1

    if (current.mode === 'move') {
      const durationUs = current.origTimelineEndUs - current.origTimelineStartUs
      // Clamp batch delta so no selected clip ever moves before timeline 0
      const minBatchStart = current.batchItems.length
        ? Math.min(...current.batchItems.map((i) => i.origStartUs))
        : current.origTimelineStartUs
      const clampedDeltaUs = Math.max(-minBatchStart, rawDeltaUs)
      const rawStartUs = Math.max(0, current.origTimelineStartUs + clampedDeltaUs)

      const startSnap = snapTimeUs({
        rawTimeUs: rawStartUs,
        targetsUs: current.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })
      const endSnap = snapTimeUs({
        rawTimeUs: rawStartUs + durationUs,
        targetsUs: current.snapTargetsUs,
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

      const finalDeltaUs = Math.max(-minBatchStart, nextStart - current.origTimelineStartUs)
      const clampedStart = current.origTimelineStartUs + finalDeltaUs

      // Cross-track move detection (unlocked compatible track only)
      let targetTrackId = current.targetTrackId
      if (current.batchItems.length === 1) {
        for (const candidate of tracks) {
          const el = trackRefs.current.get(candidate.id)
          if (!el) continue
          const rect = el.getBoundingClientRect()
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            if (
              !lockedSet.has(candidate.id) &&
              isAssetCompatibleWithTrack(current.asset.mediaType, candidate.type)
            ) {
              targetTrackId = candidate.id
            }
            break
          }
        }
      }

      setActiveSnapTargetUs(snappedAt)
      scheduleDragUpdate({
        ...current,
        targetTrackId,
        previewStartUs: clampedStart,
        previewEndUs: clampedStart + durationUs,
        previewDeltaUs: finalDeltaUs
      })
      return
    }

    if (current.mode === 'trim-left') {
      const rawStart = Math.max(0, current.origTimelineStartUs + rawDeltaUs)
      const snapped = snapTimeUs({
        rawTimeUs: rawStart,
        targetsUs: current.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })
      const minStartFromSource = Math.max(
        0,
        current.origTimelineStartUs - Math.round(current.sourceStartUs / rate)
      )
      const maxStart = Math.max(minStartFromSource, current.origTimelineEndUs - minClipDurationUs)
      const clampedStart = Math.max(minStartFromSource, Math.min(maxStart, snapped.timeUs))
      setActiveSnapTargetUs(clampedStart === snapped.snappedToUs ? snapped.snappedToUs : null)
      scheduleDragUpdate({ ...current, previewStartUs: clampedStart })
      return
    }

    if (current.mode === 'trim-right') {
      const rawEnd = Math.max(
        current.origTimelineStartUs + minClipDurationUs,
        current.origTimelineEndUs + rawDeltaUs
      )
      const snapped = snapTimeUs({
        rawTimeUs: rawEnd,
        targetsUs: current.snapTargetsUs,
        pxPerSecond,
        enabled: allowSnap
      })
      let maxEnd = Number.POSITIVE_INFINITY
      if (current.asset.mediaType !== 'image' && current.asset.durationUs > 0) {
        const maxSourceRemaining = current.asset.durationUs - current.sourceStartUs
        maxEnd = current.origTimelineStartUs + Math.round(maxSourceRemaining / rate)
      }
      const clampedEnd = Math.max(
        current.origTimelineStartUs + minClipDurationUs,
        Math.min(maxEnd, snapped.timeUs)
      )
      setActiveSnapTargetUs(clampedEnd === snapped.snappedToUs ? snapped.snappedToUs : null)
      scheduleDragUpdate({ ...current, previewEndUs: clampedEnd })
    }
  }

  const endClipDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const active = pendingDragRef.current ?? dragStateRef.current
    if (!active) return
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    pendingDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    setDragState(null)
    setActiveSnapTargetUs(null)

    if (active.mode === 'move') {
      if (active.batchItems.length > 1 && active.previewDeltaUs !== 0) {
        timelineActions.moveClipsBatch(
          active.batchItems.map((item) => ({
            clipId: item.clipId,
            targetTrackId: item.originTrackId,
            newTimelineStartUs: Math.max(0, item.origStartUs + active.previewDeltaUs)
          }))
        )
      } else if (
        active.previewStartUs !== active.origTimelineStartUs ||
        active.targetTrackId !== active.originTrackId
      ) {
        timelineActions.moveClip(active.anchorClipId, active.targetTrackId, active.previewStartUs)
      }
    } else if (active.mode === 'trim-left') {
      if (active.previewStartUs !== active.origTimelineStartUs) {
        timelineActions.trimClipLeft(active.anchorClipId, active.previewStartUs)
      }
    } else if (active.mode === 'trim-right') {
      if (active.previewEndUs !== active.origTimelineEndUs) {
        timelineActions.trimClipRight(active.anchorClipId, active.previewEndUs)
      }
    }
  }

  // Native HTML5 drag-and-drop from Media Bin
  const handleTrackDragOver = (event: ReactDragEvent<HTMLDivElement>, track: Track): void => {
    if (!event.dataTransfer.types.includes(REELX_ASSET_DRAG_MIME)) return
    event.preventDefault()
    const isLocked = lockedSet.has(track.id)
    // Chromium hides getData() during dragover; read the tracked mediaType from timelineStore.
    const draggedType = useTimelineStore.getState().draggingAssetMediaType
    const assetId = event.dataTransfer.getData(REELX_ASSET_DRAG_MIME)
    const mediaType = draggedType ?? (assetId ? assetMap.get(assetId)?.mediaType : undefined)
    const compatible = !isLocked && (mediaType ? isAssetCompatibleWithTrack(mediaType, track.type) : true)
    event.dataTransfer.dropEffect = compatible ? 'copy' : 'none'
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
      targetsUs: collectSnapTargetsUs({ tracks, playheadUs, markerTimesUs }),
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

  const openClipContextMenu = (
    event: ReactMouseEvent<HTMLElement>,
    track: Track,
    clip: TimelineClip
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    if (!selectedClipIds.includes(clip.id)) {
      timelineActions.selectClipAndPreviewSource(clip.id, false)
    }
    setContextMenu({
      x: Math.min(window.innerWidth - 220, event.clientX),
      y: Math.min(window.innerHeight - 310, event.clientY),
      kind: 'clip',
      trackId: track.id,
      clipId: clip.id,
      clickTimeUs: clip.timelineStartUs
    })
  }

  const openTrackContextMenu = (event: ReactMouseEvent<HTMLElement>, track: Track): void => {
    event.preventDefault()
    event.stopPropagation()
    selectTrack(track.id)
    const rect = event.currentTarget.getBoundingClientRect()
    const clickTimeUs =
      event.currentTarget === trackRefs.current.get(track.id)
        ? pixelsToTimeUs(event.clientX - rect.left, pxPerSecond)
        : playheadUs
    setContextMenu({
      x: Math.min(window.innerWidth - 220, event.clientX),
      y: Math.min(window.innerHeight - 320, event.clientY),
      kind: 'track',
      trackId: track.id,
      clickTimeUs
    })
  }

  const playheadLeftPx = timeUsToPixels(playheadUs, pxPerSecond)
  const batchDragMap = useMemo(() => {
    const map = new Map<string, number>()
    if (dragState?.mode === 'move') {
      for (const item of dragState.batchItems) {
        map.set(item.clipId, Math.max(0, item.origStartUs + dragState.previewDeltaUs))
      }
    }
    return map
  }, [dragState])

  const contextTrack = contextMenu ? tracks.find((t) => t.id === contextMenu.trackId) ?? null : null
  const contextTrackLocked = contextTrack ? lockedSet.has(contextTrack.id) : false
  const hasSelection = selectedClipIds.length > 0
  const totalClips = tracks.reduce((sum, t) => sum + t.clips.length, 0)

  return (
    <section
      aria-label="Timeline"
      className="flex min-h-0 flex-1 flex-col bg-[#0c0f15] select-none"
    >
      {/* Timeline Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-white/[0.06] bg-[#0e1117] px-2.5">
        <div className="flex min-w-0 items-center gap-1">
          <span className="mr-1 font-mono text-[11.5px] font-semibold tabular-nums text-[#f1f4f9]">
            {formatTimelineTimecode(playheadUs)}
          </span>
          {isPlaying && (
            <span className="mr-1 inline-flex items-center rounded bg-emerald-500/18 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-300">
              Playing
            </span>
          )}
          {activeProject && (
            <span className="mr-1 hidden lg:inline font-mono text-[10px] tabular-nums text-[#646f82]">
              {formatFrameRate(
                activeProject.settings.fpsNumerator,
                activeProject.settings.fpsDenominator
              )}
            </span>
          )}

          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />

          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject}
            onClick={() => timelineActions.addTrack('video')}
            title="Add video track"
          >
            <Plus className="h-3 w-3 text-[#8aa4ff]" />
            Video
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject}
            onClick={() => timelineActions.addTrack('audio')}
            title="Add audio track"
          >
            <Plus className="h-3 w-3 text-emerald-400" />
            Audio
          </Button>

          <select
            aria-label="Edit placement mode"
            value={editPlacementMode}
            onChange={(event) => setEditPlacementMode(event.target.value as EditPlacementMode)}
            title="Placement mode: Normal, Insert (ripple forward), or Overwrite"
            className="h-6 rounded-[5px] border border-white/[0.09] bg-[#080a0e] px-1.5 text-[10.5px] text-[#dce3ef] focus:border-[#5b7fff] focus:outline-none"
          >
            <option value="normal">Normal</option>
            <option value="insert">Insert</option>
            <option value="overwrite">Overwrite</option>
          </select>

          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />

          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject}
            onClick={() => timelineActions.splitAtPlayhead()}
            title="Split clip at playhead"
            aria-label="Split clip at playhead"
          >
            <Scissors className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject || !hasSelection}
            onClick={() => timelineActions.copySelectedClips()}
            title="Copy (Ctrl+C)"
            aria-label="Copy selected clips"
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject || clipboardCount === 0}
            onClick={() => timelineActions.pasteClipsAtTime()}
            title="Paste at playhead (Ctrl+V)"
            aria-label="Paste clips"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject || !hasSelection}
            onClick={() => timelineActions.duplicateSelectedClips()}
            title="Duplicate (Ctrl+D)"
            aria-label="Duplicate selected clips"
          >
            <Files className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject || !hasSelection}
            onClick={() => timelineActions.swapSelectedClip('right')}
            title="Swap with next clip"
            aria-label="Swap clip right"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject || !hasSelection}
            onClick={() => timelineActions.liftDeleteSelectedClips()}
            title="Delete — keep gap (Delete)"
            aria-label="Delete selected clips"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject || !hasSelection}
            onClick={() => timelineActions.rippleDeleteSelectedClips()}
            title="Ripple delete — close gap (Shift+Delete)"
            aria-label="Ripple delete selected clips"
          >
            <Trash2 className="h-3.5 w-3.5 text-amber-400" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!activeProject}
            onClick={() => timelineActions.addMarkerAtPlayhead()}
            title="Add marker at playhead"
            aria-label="Add marker"
          >
            <Bookmark className="h-3.5 w-3.5 text-amber-300" />
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={toggleSnap}
            title="Magnetic snapping (S · hold Alt to bypass)"
            aria-pressed={snapEnabled}
            className={`inline-flex h-6 items-center gap-1 rounded-[5px] border px-2 text-[10.5px] font-medium transition-colors ${
              snapEnabled
                ? 'border-[#5b7fff]/45 bg-[#5b7fff]/16 text-[#b8cbff]'
                : 'border-white/[0.08] bg-transparent text-[#7c879b] hover:text-[#dce3ef]'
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
            title="Zoom out (-)"
            className="flex h-6 w-6 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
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
            title="Zoom (Ctrl+Wheel zooms at cursor)"
            className="hidden md:block w-16 cursor-pointer"
          />
          <button
            type="button"
            onClick={zoomIn}
            disabled={pxPerSecond >= MAX_PX_PER_SECOND}
            aria-label="Zoom in timeline"
            title="Zoom in (+)"
            className="flex h-6 w-6 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitSelected}
            disabled={!hasSelection}
            title="Fit selected clips"
            aria-label="Fit selected clips to timeline"
            className="flex h-6 w-6 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
          >
            <Focus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleFitZoom}
            title="Fit entire timeline"
            aria-label="Fit timeline to content"
            className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] font-medium text-[#8d98ab] hover:bg-white/[0.07] hover:text-white"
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
          <div className="flex shrink-0 items-center gap-1.5">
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
          onScroll={updateViewportWindow}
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
                className="sticky left-0 z-30 flex shrink-0 items-center justify-between border-r border-white/[0.08] bg-[#0f1218] px-3 text-[10px] font-medium uppercase tracking-[0.06em] text-[#6e788a]"
              >
                <span>Tracks ({tracks.length})</span>
                {selectedClipIds.length > 1 && (
                  <span className="font-mono text-[9.5px] text-[#9fb3ff]">
                    {selectedClipIds.length} sel
                  </span>
                )}
              </div>
              <div
                onPointerDown={handleRulerPointerDown}
                onPointerMove={handleRulerPointerMove}
                onPointerUp={handleRulerPointerUp}
                onPointerCancel={handleRulerPointerUp}
                style={{ width: `${canvasWidthPx}px` }}
                className="relative h-full shrink-0 cursor-ew-resize"
                title="Click or drag to seek playhead"
              >
                {rulerTicks.map((tick) => (
                  <div
                    key={tick.timeUs}
                    style={{ left: `${tick.leftPx}px` }}
                    className="pointer-events-none absolute top-0 bottom-0 flex flex-col justify-end border-l border-white/[0.12] pl-1"
                  >
                    <span className="pb-1 font-mono text-[9.5px] leading-none text-[#7c8698]">
                      {tick.label}
                    </span>
                  </div>
                ))}

                {/* Timeline Markers */}
                {markers.map((marker) => (
                  <button
                    key={marker.id}
                    type="button"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      setPreviewMode('timeline')
                      setPlayheadUs(marker.timeUs)
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      timelineActions.removeMarker(marker.id)
                    }}
                    style={{ left: `${timeUsToPixels(marker.timeUs, pxPerSecond)}px` }}
                    title={`${marker.label} · ${formatTimelineTimecode(marker.timeUs)} (click to seek, right-click to remove)`}
                    className="absolute top-0 z-30 -translate-x-1/2 rounded-b bg-amber-400 px-1 text-[8.5px] font-bold text-black shadow hover:bg-amber-300"
                  >
                    {marker.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Track Rows */}
            <div className="relative flex flex-col divide-y divide-white/[0.06]">
              {tracks.map((track, trackIndex) => {
                const isSelectedTrack = selectedTrackId === track.id
                const isDropTarget = dropHoverTrackId === track.id
                const isEditing = editingTrackId === track.id
                const isLocked = lockedSet.has(track.id)
                const isSolo = soloSet.has(track.id)

                return (
                  <div
                    key={track.id}
                    className="flex shrink-0"
                    style={{ height: `${TRACK_HEIGHT}px` }}
                  >
                    {/* Sticky Track Header */}
                    <div
                      onClick={() => selectTrack(track.id)}
                      onContextMenu={(event) => openTrackContextMenu(event, track)}
                      style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                      className={`sticky left-0 z-10 flex shrink-0 items-center justify-between gap-1 border-r border-white/[0.08] px-2 transition-colors ${
                        isSelectedTrack ? 'bg-[#171d29]' : 'bg-[#101319] hover:bg-[#131720]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`h-5 w-1 shrink-0 rounded-full ${
                            isLocked
                              ? 'bg-amber-400/70'
                              : track.type === 'video'
                                ? 'bg-[#6384f5]/80'
                                : 'bg-emerald-400/80'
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
                            className="h-6 w-20 rounded border border-[#6384f5] bg-[#0b0d11] px-1 text-[11px] text-white focus:outline-none"
                          />
                        ) : (
                          <span
                            onDoubleClick={() => {
                              if (isLocked) return
                              setEditingTrackId(track.id)
                              setEditingTrackName(track.name)
                            }}
                            title={
                              isLocked
                                ? `${track.name} (Locked)`
                                : 'Double-click to rename track · Right-click for options'
                            }
                            className="truncate text-[11px] font-medium text-[#dce2ec]"
                          >
                            {track.name}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            timelineActions.toggleTrackLocked(track.id)
                          }}
                          title={isLocked ? 'Unlock track' : 'Lock track'}
                          aria-label={isLocked ? `Unlock ${track.name}` : `Lock ${track.name}`}
                          aria-pressed={isLocked}
                          className={`flex h-5 w-5 items-center justify-center rounded ${
                            isLocked
                              ? 'bg-amber-500/25 text-amber-300'
                              : 'text-[#6e788a] hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          {isLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                        </button>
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
                          <>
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
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation()
                                timelineActions.toggleTrackSolo(track.id)
                              }}
                              title={isSolo ? 'Disable solo' : 'Audition audio track (preview only)'}
                              aria-label={isSolo ? `Unsolo ${track.name}` : `Solo ${track.name}`}
                              aria-pressed={isSolo}
                              className={`flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold ${
                                isSolo
                                  ? 'bg-sky-500/30 text-sky-200 ring-1 ring-sky-400/50'
                                  : 'text-[#6e788a] hover:bg-white/[0.06] hover:text-white'
                              }`}
                            >
                              S
                            </button>
                          </>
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
                          disabled={tracks.length <= 1 || isLocked}
                          title="Remove track"
                          aria-label={`Remove ${track.name}`}
                          className="flex h-5 w-4 items-center justify-center rounded text-[#6e788a] hover:bg-red-500/20 hover:text-red-300 disabled:opacity-25"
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
                      onContextMenu={(event) => openTrackContextMenu(event, track)}
                      onDragOver={(event) => handleTrackDragOver(event, track)}
                      onDragLeave={() => {
                        setDropHoverTrackId((prev) => (prev === track.id ? null : prev))
                      }}
                      onDrop={(event) => handleTrackDrop(event, track)}
                      style={{ width: `${canvasWidthPx}px` }}
                      className={`relative h-full shrink-0 transition-colors ${
                        isDropTarget
                          ? dropHoverCompatible
                            ? 'bg-[#6384f5]/[0.16] ring-1 ring-inset ring-[#6384f5]/50'
                            : 'bg-red-500/[0.14] ring-1 ring-inset ring-red-400/50'
                          : isLocked
                            ? 'bg-[#090b10] opacity-75'
                            : track.hidden || track.muted
                              ? 'bg-[#0b0d12]/60 opacity-65'
                              : 'bg-[#0b0d12]'
                      }`}
                    >
                      {track.clips.length === 0 && !dragState && (
                        <div className="pointer-events-none flex h-full items-center px-4 text-[11px] text-[#4c5566]">
                          {isLocked
                            ? 'Track locked'
                            : totalClips === 0 && trackIndex === 0
                              ? 'Drag media here, click Add to Timeline, or run AI Edit'
                              : `Drop ${track.type === 'video' ? 'video or image' : 'audio'} here`}
                        </div>
                      )}

                      {track.clips.map((clip) => {
                        const isAnchorDrag = dragState?.anchorClipId === clip.id
                        const batchPreviewStart = batchDragMap.get(clip.id)
                        const isMovingThis = batchPreviewStart !== undefined
                        if (isAnchorDrag && dragState.mode === 'move' && dragState.targetTrackId !== track.id) {
                          return null
                        }

                        const renderStartUs = isAnchorDrag
                          ? dragState.previewStartUs
                          : isMovingThis
                            ? batchPreviewStart
                            : clip.timelineStartUs
                        const renderEndUs = isAnchorDrag
                          ? dragState.previewEndUs
                          : isMovingThis
                            ? batchPreviewStart + (getClipTimelineEndUs(clip) - clip.timelineStartUs)
                            : getClipTimelineEndUs(clip)
                        const durationUs = Math.max(1, renderEndUs - renderStartUs)
                        const leftPx = timeUsToPixels(renderStartUs, pxPerSecond)
                        const widthPx = Math.max(18, timeUsToPixels(durationUs, pxPerSecond))
                        const trimHandleWidthPx = getTrimHandleWidthPx(widthPx)

                        // Horizontal virtualization: skip off-screen non-dragged clips
                        if (
                          !isAnchorDrag &&
                          !isMovingThis &&
                          (leftPx + widthPx < viewportRange.startPx || leftPx > viewportRange.endPx)
                        ) {
                          return null
                        }

                        const asset = assetMap.get(clip.assetId)
                        const label = asset ? getMediaFileName(asset.path) : 'Missing'
                        const isSelected = selectedClipIds.includes(clip.id)
                        const isUnderPlayhead = activeClipIds.includes(clip.id)
                        const isAiClip = clip.id.startsWith('aic_')
                        const fxStack = clipEffects[clip.id] ?? []
                        const activeFxCount = fxStack.filter((f) => f.enabled).length
                        const hasAnyFx = fxStack.length > 0
                        const fxTooltip = hasAnyFx
                          ? `\nEffects: ${fxStack
                              .map((f) => `${getEditingToolDescriptor(f.toolId)?.label ?? f.toolId}${f.enabled ? '' : ' (bypassed)'}`)
                              .join(', ')}`
                          : ''

                        return (
                          <div
                            key={clip.id}
                            role="button"
                            tabIndex={0}
                            onClick={(event) => event.stopPropagation()}
                            onContextMenu={(event) => openClipContextMenu(event, track, clip)}
                            onPointerDown={(event) => beginClipDrag(event, 'move', track, clip)}
                            onPointerMove={updateClipDrag}
                            onPointerUp={endClipDrag}
                            onPointerCancel={endClipDrag}
                            style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                            title={`${label}\nDuration: ${formatTimelineTimecode(durationUs)}\nSource: ${formatTimelineTimecode(clip.sourceStartUs)} → ${formatTimelineTimecode(clip.sourceEndUs)}\nSpeed: ${clip.playbackRate}x${fxTooltip}${isLocked ? '\n(Track locked)' : ''}`}
                            className={`group absolute top-1.5 bottom-1.5 flex items-center overflow-hidden rounded-md border px-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-shadow ${
                              isLocked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
                            } ${clipColorClasses(asset?.mediaType, isSelected)} ${
                              isAnchorDrag || isMovingThis ? 'z-20 opacity-90 shadow-lg' : 'z-[2]'
                            } ${isUnderPlayhead && !isSelected ? 'ring-1 ring-white/40' : ''}`}
                          >
                            {/* Real FFmpeg video frame filmstrip preview (visible clips only) */}
                            {asset?.mediaType === 'video' && widthPx >= 48 && (
                              <TimelineClipFilmstripBg
                                asset={asset}
                                sourceStartUs={clip.sourceStartUs}
                                enabled={true}
                              />
                            )}

                            {/* Left Trim Handle */}
                            {!isLocked && trimHandleWidthPx > 0 && (
                              <div
                                onPointerDown={(event) =>
                                  beginClipDrag(event, 'trim-left', track, clip)
                                }
                                onPointerMove={updateClipDrag}
                                onPointerUp={endClipDrag}
                                onPointerCancel={endClipDrag}
                                style={{ width: `${trimHandleWidthPx}px` }}
                                title="Trim start ([ / Shift+[)"
                                className="absolute top-0 bottom-0 left-0 cursor-ew-resize bg-white/0 hover:bg-white/30"
                              />
                            )}

                            <div className="pointer-events-none relative z-[1] flex min-w-0 flex-1 items-center justify-between gap-1.5 px-0.5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                              <span className="flex min-w-0 items-center gap-1 truncate text-[11px] font-medium leading-none">
                                {isAiClip && widthPx > 52 && (
                                  <span className="shrink-0 rounded bg-white/20 px-1 py-0.5 text-[8.5px] font-bold">
                                    AI
                                  </span>
                                )}
                                {hasAnyFx && widthPx > 40 && (
                                  <span
                                    className={`shrink-0 rounded px-1 py-0.5 text-[8.5px] font-bold ${
                                      activeFxCount > 0
                                        ? 'bg-violet-400/35 text-violet-50 ring-1 ring-violet-300/45'
                                        : 'border border-dashed border-white/35 bg-black/25 text-white/60'
                                    }`}
                                  >
                                    {activeFxCount > 1 ? `FX ${activeFxCount}` : 'FX'}
                                  </span>
                                )}
                                <span className="truncate">{label}</span>
                              </span>
                              {widthPx > 120 && (
                                <span className="shrink-0 font-mono text-[9.5px] opacity-80">
                                  {formatTimelineTimecode(durationUs)}
                                </span>
                              )}
                            </div>

                            {/* Right Trim Handle */}
                            {!isLocked && trimHandleWidthPx > 0 && (
                              <div
                                onPointerDown={(event) =>
                                  beginClipDrag(event, 'trim-right', track, clip)
                                }
                                onPointerMove={updateClipDrag}
                                onPointerUp={endClipDrag}
                                onPointerCancel={endClipDrag}
                                style={{ width: `${trimHandleWidthPx}px` }}
                                title="Trim end (] / Shift+])"
                                className="absolute top-0 bottom-0 right-0 cursor-ew-resize bg-white/0 hover:bg-white/30"
                              />
                            )}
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

              {/* Vertical Marker Guides */}
              {markers.map((marker) => (
                <div
                  key={`line_${marker.id}`}
                  aria-hidden="true"
                  style={{ left: `${TRACK_HEADER_WIDTH + timeUsToPixels(marker.timeUs, pxPerSecond)}px` }}
                  className="pointer-events-none absolute top-0 bottom-0 z-[5] w-px border-l border-dashed border-amber-400/35"
                />
              ))}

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

      {/* Right-Click Context Menu */}
      {contextMenu && contextTrack && (
        <div
          role="menu"
          onMouseDown={(event) => event.stopPropagation()}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="fixed z-50 w-52 rounded-lg border border-white/[0.12] bg-[#131722] p-1 text-[11.5px] text-[#dce2ec] shadow-2xl"
        >
          {contextMenu.kind === 'clip' && contextMenu.clipId ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  timelineActions.copySelectedClips()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
              >
                <span>Copy</span>
                <span className="font-mono text-[10px] text-[#7c8698]">Ctrl+C</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.cutSelectedClips()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                <span>Cut</span>
                <span className="font-mono text-[10px] text-[#7c8698]">Ctrl+X</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.duplicateSelectedClips()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                <span>Duplicate</span>
                <span className="font-mono text-[10px] text-[#7c8698]">Ctrl+D</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.splitAtPlayhead()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                <span>Split at Playhead</span>
              </button>
              <div className="my-1 border-t border-white/[0.07]" />
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.swapSelectedClip('left', contextMenu.clipId)
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                <span>Swap Left</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.swapSelectedClip('right', contextMenu.clipId)
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                <span>Swap Right</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  handleFitSelected()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
              >
                <span>Fit Selected</span>
              </button>
              <div className="my-1 border-t border-white/[0.07]" />
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.liftDeleteSelectedClips()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-red-200 hover:bg-red-500/15 disabled:opacity-40"
              >
                <span>Lift Delete (keep gap)</span>
                <span className="font-mono text-[10px] text-red-300/70">Del</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  timelineActions.rippleDeleteSelectedClips()
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-amber-200 hover:bg-amber-500/15 disabled:opacity-40"
              >
                <span>Ripple Delete (close gap)</span>
                <span className="font-mono text-[10px] text-amber-300/70">Shift+Del</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                disabled={clipboardCount === 0 || contextTrackLocked}
                onClick={() => {
                  timelineActions.pasteClipsAtTime(contextMenu.clickTimeUs, contextTrack.id)
                  setContextMenu(null)
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                <span>Paste Here</span>
                <span className="font-mono text-[10px] text-[#7c8698]">Ctrl+V</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  timelineActions.addMarkerAtPlayhead()
                  setContextMenu(null)
                }}
                className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
              >
                Add Marker at Playhead
              </button>
              <div className="my-1 border-t border-white/[0.07]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  timelineActions.addTrack('video')
                  setContextMenu(null)
                }}
                className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
              >
                Add Video Track
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  timelineActions.addTrack('audio')
                  setContextMenu(null)
                }}
                className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
              >
                Add Audio Track
              </button>
              <div className="my-1 border-t border-white/[0.07]" />
              <button
                type="button"
                role="menuitem"
                disabled={contextTrackLocked}
                onClick={() => {
                  setEditingTrackId(contextTrack.id)
                  setEditingTrackName(contextTrack.name)
                  setContextMenu(null)
                }}
                className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08] disabled:opacity-40"
              >
                Rename Track
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  timelineActions.toggleTrackLocked(contextTrack.id)
                  setContextMenu(null)
                }}
                className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
              >
                {contextTrackLocked ? 'Unlock Track' : 'Lock Track'}
              </button>
              {contextTrack.type === 'audio' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      timelineActions.toggleTrackMuted(contextTrack.id)
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
                  >
                    {contextTrack.muted ? 'Unmute Track' : 'Mute Track'}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      timelineActions.toggleTrackSolo(contextTrack.id)
                      setContextMenu(null)
                    }}
                    className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
                  >
                    {soloSet.has(contextTrack.id) ? 'Disable Solo' : 'Solo Track'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    timelineActions.toggleTrackHidden(contextTrack.id)
                    setContextMenu(null)
                  }}
                  className="flex w-full items-center rounded px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
                >
                  {contextTrack.hidden ? 'Show Track' : 'Hide Track'}
                </button>
              )}
              <div className="my-1 border-t border-white/[0.07]" />
              <button
                type="button"
                role="menuitem"
                disabled={tracks.length <= 1 || contextTrackLocked}
                onClick={() => {
                  handleAttemptDeleteTrack(contextTrack)
                  setContextMenu(null)
                }}
                className="flex w-full items-center rounded px-2.5 py-1.5 text-left text-red-200 hover:bg-red-500/15 disabled:opacity-40"
              >
                Delete Track
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
