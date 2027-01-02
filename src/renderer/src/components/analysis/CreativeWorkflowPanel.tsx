import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Wand2,
  ArrowRight,
  FolderPlus,
  Play,
  XCircle
} from 'lucide-react'
import type {
  CreativeDirectionProposal,
  CreativeEditPlan,
  CreativeEditPlanListEntry
} from '@shared/creativeEditPlan'
import type {
  CreativeDraftPlacementMode,
  CreativeTimelineDraft
} from '@shared/creativeTimelineDraft'
import type { ProjectFootageUnderstanding } from '@shared/footageUnderstanding'
import type { Project } from '@shared/project'
import { formatDurationUs, getMediaFileName } from '@shared/media'
import { formatTimelineTimecode } from '@shared/timeline'
import { hasDraftBeenApplied } from '../../lib/autoEditActions'
import { finalizeStudioEdit } from '../../lib/studioGeneration'
import { bridge } from '../../lib/bridge'
import {
  runAutoEditWorkflow,
  runCreativeDirectionExecutionWorkflow,
  runCreativeDirectionsWorkflow,
  type CreativeWorkflowProgress
} from '../../lib/creativeWorkflow'
import { useVideoFrameThumbnail } from '../../lib/frameThumbCache'
import { useProjectStore } from '../../store/projectStore'
import { useMediaStore } from '../../store/mediaStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface CreativeWorkflowPanelProps {
  project: Project | null
  initialAssetId: string
  onOpenExport?: (autoOutputPath?: string) => void
  onClose: () => void
  studio?: boolean
  onImportMedia?: () => void
  onBusyChange?: (busy: boolean) => void
  onReviewTimeline?: () => void
}

function DraftClipCard({
  index,
  role,
  assetId,
  filePath,
  sourceStartUs,
  sourceEndUs,
  timelineStartUs,
  durationUs,
  playbackRate,
  attachedEffectCount,
  rationale
}: {
  index: number
  role: string
  assetId: string
  filePath: string | undefined
  sourceStartUs: number
  sourceEndUs: number
  timelineStartUs: number
  durationUs: number
  playbackRate: number
  attachedEffectCount: number
  rationale: string
}) {
  const sampleTsUs = sourceStartUs + Math.floor(Math.max(0, sourceEndUs - sourceStartUs) * 0.25)
  const frameUrl = useVideoFrameThumbnail({
    assetId,
    filePath,
    timestampUs: sampleTsUs,
    maxWidth: 320,
    enabled: Boolean(filePath)
  })

  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#12161f]">
      <div className="relative aspect-video w-full overflow-hidden bg-[#06080d]">
        {frameUrl ? (
          <img
            src={frameUrl}
            alt={`Proposed clip ${index + 1}`}
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#4c5566]">
            <Film className="h-4 w-4" />
            <span className="font-mono text-[9.5px]">{formatTimelineTimecode(sourceStartUs)}</span>
          </div>
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/35"
        />
        <span className="absolute top-1.5 left-1.5 flex items-center gap-1">
          <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
            #{index + 1}
          </span>
          <Badge tone={role === 'hook' || role === 'climax' || role === 'peak' ? 'violet' : 'accent'} className="text-[9px] uppercase">
            {role.replace('_', ' ')}
          </Badge>
        </span>
        <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#F4F5F6]">
          {formatDurationUs(durationUs)}
        </span>
      </div>
      <div className="flex flex-1 flex-col justify-between gap-1 p-2">
        <p className="line-clamp-2 text-[10.5px] leading-snug text-[#cbd3e1]" title={rationale}>
          {rationale}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[9.5px] text-[#787E8A]">
          <span>
            {filePath ? getMediaFileName(filePath) : assetId} · TL {formatTimelineTimecode(timelineStartUs)}
          </span>
          <span className="text-[#D9FA7A]">
            {playbackRate !== 1 ? `${playbackRate}× ` : ''}
            {attachedEffectCount > 0 ? `${attachedEffectCount} FX` : ''}
          </span>
        </div>
      </div>
    </div>
  )
}

export function CreativeWorkflowPanel({
  project,
  initialAssetId,
  onOpenExport,
  onClose,
  studio = false,
  onImportMedia,
  onBusyChange,
  onReviewTimeline
}: CreativeWorkflowPanelProps) {
  const videoAssets = useMemo(
    () => (project ? project.assets.filter((a) => a.mediaType === 'video') : []),
    [project]
  )
  const videoTracks = useMemo(
    () => (project ? project.tracks.filter((t) => t.type === 'video') : []),
    [project]
  )

  const [mode, setMode] = useState<'auto' | 'creative'>('auto')
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([])
  const [targetVideoTrackId, setTargetVideoTrackId] = useState<string>('')
  const [placementMode, setPlacementMode] = useState<CreativeDraftPlacementMode>('append')
  const [targetDurationSec, setTargetDurationSec] = useState<string>('auto')
  const [customDurationSec, setCustomDurationSec] = useState('30')
  const numericTargetSec = Number(targetDurationSec === 'custom' ? customDurationSec : targetDurationSec)
  const targetDurationValid = targetDurationSec === 'auto' ||
    (Number.isFinite(numericTargetSec) && numericTargetSec >= 5 && numericTargetSec <= 600)
  const targetDurationUs = targetDurationSec === 'auto' ? null : Math.round(numericTargetSec * 1_000_000)
  const [customInstructions, setCustomInstructions] = useState('')
  const [followUpInstructions, setFollowUpInstructions] = useState('')
  const [diagnosticCopied, setDiagnosticCopied] = useState(false)
  const [runTranscription, setRunTranscription] = useState(studio)
  const [musicAssetId, setMusicAssetId] = useState('')
  const audioAssets = (project?.assets ?? []).filter((a) => a.mediaType === 'audio' && availability[a.id] !== false)
  const finishingOptions = { autoCaptions: runTranscription, musicAssetId: audioAssets.some((a) => a.id === musicAssetId) ? musicAssetId : null }
  const [autoApply, setAutoApply] = useState(studio)
  const [autoOutputPath, setAutoOutputPath] = useState('')
  const [replaceConfirmed, setReplaceConfirmed] = useState(false)
  const [isPickingOutput, setIsPickingOutput] = useState(false)
  const thumbnails = useMediaStore((state) => state.thumbnails)
  const availability = useMediaStore((state) => state.availability)
  const isImporting = useMediaStore((state) => state.isImporting)
  const importNotice = useMediaStore((state) => state.importNotice)
  const importFailures = useMediaStore((state) => state.importFailures)
  const [runSceneUnderstanding, setRunSceneUnderstanding] = useState(true)

  const [isRunning, setIsRunning] = useState(false)
  const [progress, setProgress] = useState<CreativeWorkflowProgress | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  useEffect(() => {
    if (!isRunning) return
    const start = Date.now()
    setElapsedMs(0)
    const timer = window.setInterval(() => setElapsedMs(Date.now() - start), 500)
    return () => window.clearInterval(timer)
  }, [isRunning])
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [lastRetryAction, setLastRetryAction] = useState<'auto' | 'directions' | 'execute' | null>(null)

  const [understanding, setUnderstanding] = useState<ProjectFootageUnderstanding | null>(null)
  const matchesPreparedFootage = !!understanding &&
    understanding.assets.length === selectedAssetIds.length &&
    understanding.assets.every((asset) => selectedAssetIds.includes(asset.assetId))
  const [directions, setDirections] = useState<CreativeDirectionProposal[]>([])
  const [selectedDirectionId, setSelectedDirectionId] = useState<string>('')
  const [activePlan, setActivePlan] = useState<CreativeEditPlan | null>(null)
  const [activeDraft, setActiveDraft] = useState<CreativeTimelineDraft | null>(null)
  const [savedPlans, setSavedPlans] = useState<CreativeEditPlanListEntry[]>([])
  const [isApplying, setIsApplying] = useState(false)
  const [applySuccessMsg, setApplySuccessMsg] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const knownAssetsRef = useRef<Set<string>>(new Set())
  const initializedAssetsRef = useRef(false)
  const busy = isRunning || isApplying || isPickingOutput || isImporting
  const hasExistingEdit = Boolean(project?.tracks.some((track) => track.clips.length > 0) ||
    useProjectStore.getState().textOverlays.length > 0)
  useEffect(() => setDiagnosticCopied(false), [error])
  const replacementNeedsConsent = placementMode === 'replace_timeline' && hasExistingEdit
  const canGenerate = !busy && selectedAssetIds.length > 0 && targetDurationValid &&
    !!targetVideoTrackId && selectedAssetIds.every((id) => availability[id] !== false) &&
    (!replacementNeedsConsent || replaceConfirmed)
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])
  useEffect(() => {
    setReplaceConfirmed(false)
  }, [project?.tracks, placementMode, targetVideoTrackId])

  useEffect(() => {
    const validIds = new Set(videoAssets.map((a) => a.id))
    const addedIds = videoAssets.filter((a) => !knownAssetsRef.current.has(a.id)).map((a) => a.id)
    knownAssetsRef.current = validIds
    if (videoAssets.length > 0 && !initializedAssetsRef.current) {
      initializedAssetsRef.current = true
      setSelectedAssetIds(!studio && initialAssetId && validIds.has(initialAssetId)
        ? [initialAssetId] : [...validIds].filter((id) => availability[id] !== false))
    } else {
      // Automatically include newly imported clips without undoing Clear/deselection.
      setSelectedAssetIds((prev) => {
        const next = [...prev.filter((id) => validIds.has(id) && availability[id] !== false), ...(studio ? addedIds.filter((id) => availability[id] !== false) : [])]
        return next.length === prev.length && next.every((id, i) => id === prev[i]) ? prev : next
      })
    }
  }, [videoAssets, initialAssetId, studio, availability])

  useEffect(() => {
    if (!targetVideoTrackId || !videoTracks.some((t) => t.id === targetVideoTrackId)) {
      setTargetVideoTrackId(videoTracks[0]?.id ?? '')
    }
  }, [videoTracks, targetVideoTrackId])

  const loadSavedPlans = useCallback(async (): Promise<void> => {
    if (!project) return
    const res = await bridge.ai.listCreativePlans({ project }).catch(() => null)
    if (res && res.ok) {
      setSavedPlans(res.data.plans)
    }
  }, [project])

  useEffect(() => {
    void loadSavedPlans()
  }, [loadSavedPlans])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const assetPathById = useMemo(() => {
    const map = new Map<string, string>()
    for (const a of project?.assets ?? []) map.set(a.id, a.path)
    return map
  }, [project])

  const selectedDirection = useMemo(
    () => directions.find((d) => d.directionId === selectedDirectionId) ?? directions[0] ?? null,
    [directions, selectedDirectionId]
  )

  const draftWasApplied = activeDraft !== null && hasDraftBeenApplied(activeDraft.projectId, activeDraft.draftId)
  const draftApplied = draftWasApplied && activeDraft!.proposedClips.every((clip) =>
    project?.tracks.some((track) => track.clips.some((existing) => existing.id === clip.clipId)))

  const toggleAsset = (assetId: string): void => {
    setSelectedAssetIds((prev) =>
      prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId]
    )
  }

  const handleCancel = (): void => {
    abortRef.current?.abort()
  }

  const applyDraft = async (draft: CreativeTimelineDraft, signal?: AbortSignal, renderPath?: string): Promise<void> => {
    if (signal?.aborted) return
    setIsApplying(true)
    setError(null)
    setApplySuccessMsg(null)
    try {
      const res = await finalizeStudioEdit(draft, {
        signal, outputPath: renderPath,
        onRender: (path) => { setAutoOutputPath(''); onOpenExport?.(path) }
      })
      if (!res.ok) {
        setError(res.message)
        return
      }
      setApplySuccessMsg(`Applied "${draft.planTitle}" · ${res.executionReport.appliedClipCount} clips · ${res.executionReport.attachedEffectCount} effects · ${res.executionReport.textOverlayCount} text overlays. Undo with Ctrl+Z.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not apply the generated edit.')
    } finally {
      setIsApplying(false)
    }
  }

  const pickAutomaticOutput = async (): Promise<void> => {
    if (!project || busy) return
    setIsPickingOutput(true)
    setError(null)
    try {
      const res = await bridge.export.pickOutputPath({ defaultFileName: `${project.name}-edit.mp4` })
      if (!res.ok) setError(res.error.message)
      else if (res.data.path) {
        setAutoApply(true)
        setAutoOutputPath(res.data.path)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not choose an output file.')
    } finally {
      setIsPickingOutput(false)
    }
  }

  const handleRunAuto = async (): Promise<void> => {
    if (!project || !canGenerate || abortRef.current) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setProgress(null)
    setConfirmReplaceApply(false)
    setError(null)
    setWarnings([])
    setApplySuccessMsg(null)
    setLastRetryAction('auto')
    setActiveDraft(null)
    setActivePlan(null)

    try {
      const res = await runAutoEditWorkflow({
        project,
        assetIds: selectedAssetIds,
        customInstructions,
        targetDurationUs,
        existingClipEffects: useProjectStore.getState().clipEffects,
        targetVideoTrackId: targetVideoTrackId || undefined,
        placementMode,
        finishingOptions,
        runTranscription,
        runSceneUnderstanding,
        signal: ctrl.signal,
        onProgress: (p) => setProgress(p)
      })

      if (ctrl.signal.aborted) { setError('Workflow cancelled.'); return }

      if (!res.ok) {
        setError(res.cancelled ? 'Workflow cancelled.' : `[${res.failedStage}] ${res.message}`)
        setWarnings(res.warnings)
        return
      }

      setUnderstanding(res.understanding)
      setActivePlan(res.plan)
      setActiveDraft(res.draft)
      setWarnings(res.warnings)
      if (autoApply && !ctrl.signal.aborted) {
        await applyDraft(res.draft, ctrl.signal, autoOutputPath || undefined)
      }
      await loadSavedPlans()
    } catch (err) {
      setError(ctrl.signal.aborted ? 'Workflow cancelled.' : err instanceof Error ? err.message : 'AI workflow failed.')
    } finally {
      abortRef.current = null
      setIsRunning(false)
    }
  }

  const handleProposeDirections = async (): Promise<void> => {
    if (!project || !canGenerate || abortRef.current) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setProgress(null)
    setConfirmReplaceApply(false)
    setError(null)
    setWarnings([])
    setApplySuccessMsg(null)
    setLastRetryAction('directions')
    setDirections([])
    setActiveDraft(null)
    setActivePlan(null)

    try {
      const res = await runCreativeDirectionsWorkflow({
        project,
        assetIds: selectedAssetIds,
        customInstructions,
        runTranscription,
        runSceneUnderstanding,
        signal: ctrl.signal,
        onProgress: (p) => setProgress(p)
      })

      if (ctrl.signal.aborted) { setError('Workflow cancelled.'); return }

      if (!res.ok) {
        setError(res.cancelled ? 'Workflow cancelled.' : `[${res.failedStage}] ${res.message}`)
        setWarnings(res.warnings)
        return
      }

      setUnderstanding(res.understanding)
      setDirections(res.directions)
      setSelectedDirectionId(res.directions[0]?.directionId ?? '')
      setWarnings(res.warnings)
    } catch (err) {
      setError(ctrl.signal.aborted ? 'Workflow cancelled.' : err instanceof Error ? err.message : 'AI workflow failed.')
    } finally {
      abortRef.current = null
      setIsRunning(false)
    }
  }

  const handleExecuteDirection = async (): Promise<void> => {
    if (!project || !selectedDirection || !understanding || !matchesPreparedFootage || !canGenerate || abortRef.current) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setProgress(null)
    setConfirmReplaceApply(false)
    setError(null)
    setApplySuccessMsg(null)
    setLastRetryAction('execute')
    setActiveDraft(null)
    setActivePlan(null)

    const combinedInstructions = [customInstructions.trim(), followUpInstructions.trim()]
      .filter(Boolean)
      .join('\n')

    try {
      const res = await runCreativeDirectionExecutionWorkflow({
        project,
        selectedDirection,
        customInstructions: combinedInstructions,
        targetDurationUs,
        existingClipEffects: useProjectStore.getState().clipEffects,
        targetVideoTrackId: targetVideoTrackId || undefined,
        placementMode,
        finishingOptions,
        understanding,
        signal: ctrl.signal,
        onProgress: (p) => setProgress(p)
      })

      if (ctrl.signal.aborted) { setError('Workflow cancelled.'); return }

      if (!res.ok) {
        setError(res.cancelled ? 'Workflow cancelled.' : `[${res.failedStage}] ${res.message}`)
        setWarnings(res.warnings)
        return
      }

      setActivePlan(res.plan)
      setActiveDraft(res.draft)
      setWarnings(res.warnings)
      if (autoApply && !ctrl.signal.aborted) {
        await applyDraft(res.draft, ctrl.signal, autoOutputPath || undefined)
      }
      await loadSavedPlans()
    } catch (err) {
      setError(ctrl.signal.aborted ? 'Workflow cancelled.' : err instanceof Error ? err.message : 'AI workflow failed.')
    } finally {
      abortRef.current = null
      setIsRunning(false)
    }
  }

  const handleCompileSavedPlan = async (entry: CreativeEditPlanListEntry): Promise<void> => {
    if (!project || busy || abortRef.current) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setProgress(null)
    setError(null)
    setApplySuccessMsg(null)
    try {
    const res = await bridge.ai.compileCreativeTimelineDraft({
      planId: entry.plan.planId,
      project,
      existingClipEffects: useProjectStore.getState().clipEffects,
      targetVideoTrackId: targetVideoTrackId || undefined,
      placementMode,
      finishingOptions
    })
    if (ctrl.signal.aborted) { setError('Draft compilation cancelled.'); return }
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setActivePlan(entry.plan)
    setActiveDraft(res.data)
    setWarnings([
      ...entry.plan.unsupportedCapabilityWarnings,
      ...res.data.executionReport.unsupportedCapabilityWarnings,
      ...res.data.executionReport.warnings
    ])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compile saved plan.')
    } finally {
      abortRef.current = null
      setIsRunning(false)
    }
  }

  const handleDeleteSavedPlan = async (planId: string): Promise<void> => {
    await bridge.ai.deleteCreativePlan({ planId }).catch(() => undefined)
    await loadSavedPlans()
  }

  const [confirmReplaceApply, setConfirmReplaceApply] = useState(false)

  const handleApplyDraft = async (skipConfirm = false): Promise<void> => {
    if (!activeDraft || draftWasApplied || busy) return
    if (activeDraft.placementMode === 'replace_timeline' && hasExistingEdit && !skipConfirm) {
      setConfirmReplaceApply(true)
      return
    }
    setConfirmReplaceApply(false)
    await applyDraft(activeDraft)
  }

  if (!project) {
    return (
      <div className="rounded-lg border border-white/[0.06] bg-[#0c0e13] px-5 py-8 text-center text-[12px] text-[#787E8A]">
        Import one or more video clips into the project before running Auto Edit or Creative Edit.
      </div>
    )
  }

  return (
    <div className={studio ? "rx-workflow" : "flex flex-col gap-4"}>
      {/* Mode Selector */}
      <div className="rx-mode flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3">
        <div className="inline-flex rounded-md border border-white/[0.08] bg-[#080a0e] p-0.5 text-[11.5px]">
          <button
            type="button"
            disabled={busy}
            onClick={() => setMode('auto')}
            className={`flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors ${
              mode === 'auto'
                ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                : 'text-[#A3A8B3] hover:text-white'
            }`}
          >
            <Wand2 className="h-3.5 w-3.5" />
            Automatic
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setMode('creative')}
            className={`flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors ${
              mode === 'creative'
                ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                : 'text-[#A3A8B3] hover:text-white'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Guided Creative
          </button>
        </div>

        {studio && (
          <button type="button" className="rx-generate" disabled={isApplying || (!canGenerate && !isRunning)}
            onClick={() => isRunning ? handleCancel() : mode === 'auto' ? void handleRunAuto() : void handleProposeDirections()}>
            {isRunning ? <XCircle size={18} /> : <Sparkles size={18} />}
            {isApplying ? 'Applying edit…' : isRunning ? 'Cancel generation' : mode === 'creative' ? 'Find creative directions' : autoOutputPath ? 'Generate & export' : 'Generate video'}
            {!isRunning && <ArrowRight size={17} />}
          </button>
        )}
      </div>

      {/* Live Sequential Progress */}
      {(isRunning || isApplying) && (
        <div role="status" className="rx-live-status">
          <Loader2 className="animate-spin" size={18} />
          <span>{isApplying ? 'Validating and applying your edit…' : progress?.message ?? 'Starting analysis…'}</span>
        </div>
      )}
      {isRunning && !isApplying && progress && (
        <div className="space-y-1.5 rounded-lg border border-[#6384f5]/35 bg-[#6384f5]/[0.08] p-3">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="flex items-center gap-2 font-medium text-[#eef1f6]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8da7ff]" />
              {progress.message}
            </span>
            <span className="font-mono text-[10.5px] text-[#b3c4ff]">
              Step {progress.stageIndex}/{progress.totalStages} ·{' '}
              {(Math.max(progress.elapsedMs, elapsedMs) / 1000).toFixed(1)}s
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              style={{
                width: `${Math.min(100, Math.round(((progress.stage === 'completed' ? progress.stageIndex : Math.max(0, progress.stageIndex - 1)) / Math.max(1, progress.totalStages)) * 100))}%`
              }}
              className="h-full bg-[#C4F135] transition-[width] duration-200"
            />
          </div>
        </div>
      )}

      {/* Error + Retry */}
      {error && (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-200">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => {
            const diagnostic = [
              'ReelX workflow diagnostics',
              'Mode: ' + mode,
              'Stage: ' + (progress?.stage ?? 'not started'),
              'Error: ' + error,
              'Selected videos: ' + selectedAssetIds.length,
              'Vision: ' + (runSceneUnderstanding ? 'enabled' : 'disabled'),
              'Transcription and captions: ' + (runTranscription ? 'enabled' : 'disabled'),
              'Music selected: ' + Boolean(finishingOptions.musicAssetId),
              ...warnings.map((warning) => 'Warning: ' + warning)
            ].join('\n')
            void navigator.clipboard.writeText(diagnostic).then(() => setDiagnosticCopied(true)).catch(() => setDiagnosticCopied(false))
          }}>{diagnosticCopied ? 'Copied' : 'Copy error details'}</Button>
          {!isRunning && lastRetryAction && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canGenerate}
              onClick={() => {
                if (lastRetryAction === 'auto') void handleRunAuto()
                else if (lastRetryAction === 'directions') void handleProposeDirections()
                else if (lastRetryAction === 'execute') void handleExecuteDirection()
              }}
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </Button>
          )}
          </div>
        </div>
      )}

      {/* Warnings */}
      {warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
          <div className="flex items-center gap-1.5 font-semibold text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5" />
            Execution Warnings ({warnings.length})
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-amber-100/90">
            {warnings.slice(0, 8).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Creative Edit Stage 1 — 2–3 Distinct Directions */}
      {mode === 'creative' && directions.length > 0 && (
        <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-3.5">
          <h3 className="text-[12px] font-semibold text-[#eef1f6]">
            Choose a Creative Direction ({directions.length})
          </h3>
          <div className="rx-directions-grid grid grid-cols-1 gap-2.5">
            {directions.map((dir) => {
              const selected = selectedDirection?.directionId === dir.directionId
              return (
                <button
                  key={dir.directionId}
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedDirectionId(dir.directionId)}
                  aria-pressed={selected}
                  className={`rx-direction-card flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors ${
                    selected
                      ? 'border-[#C4F135] bg-[#C4F135]/12'
                      : 'border-white/[0.08] bg-[#12161f] hover:border-white/[0.2]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone={selected ? 'accent' : 'neutral'} className="text-[9.5px]">
                      {dir.formatId}
                    </Badge>
                    <span className="font-mono text-[10px] text-[#A3A8B3]">
                      {formatDurationUs(dir.estimatedDurationUs)} · {Math.round(dir.confidence * 100)}%
                    </span>
                  </div>
                  <div className="text-[12px] font-semibold text-[#eef1f6]">{dir.title}</div>
                  <p className="text-[10.5px] leading-snug text-[#cbd3e1]">{dir.concept}</p>
                  <div className="mt-auto space-y-0.5 border-t border-white/[0.06] pt-1.5 text-[10px] text-[#A3A8B3]">
                    <div><strong className="text-[#b8c1d1]">Hook:</strong> {dir.openingHook}</div>
                    <div><strong className="text-[#b8c1d1]">Pacing:</strong> {dir.pacingStrategy}</div>
                    <div><strong className="text-[#b8c1d1]">Audio:</strong> {dir.audioStrategy.replace('_', ' ')}</div>
                    {dir.typographyPlan && (
                      <div><strong className="text-[#b8c1d1]">Text:</strong> {dir.typographyPlan}</div>
                    )}
                    <div><strong className="text-[#b8c1d1]">Clips:</strong> {dir.evidenceAssetIds.length} asset(s)</div>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label className="flex-1 space-y-1 text-[11px] text-[#98a2b3]">
              <span>Refinement Instructions (optional)</span>
              <input
                type="text"
                disabled={busy}
                value={followUpInstructions}
                onChange={(e) => setFollowUpInstructions(e.target.value)}
                placeholder="e.g., Shorter intro, stronger warm grade, add closing quote…"
                className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[11.5px] text-[#eef1f6]"
              />
            </label>
            {!matchesPreparedFootage && (
              <span className="text-[11px] text-amber-300">Footage selection changed. Generate new directions before editing.</span>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={!canGenerate || !selectedDirection || !understanding || !matchesPreparedFootage}
              onClick={() => void handleExecuteDirection()}
            >
              <Layers className="h-3.5 w-3.5" />
              Generate selected edit
            </Button>
          </div>
        </div>
      )}

      {/* Compiled Draft Summary + Storyboard + Explicit Apply / Separate Render */}
      {activeDraft && activePlan && (
        <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#0c0e13] p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[13px] font-semibold text-[#eef1f6]">{activePlan.planTitle}</h3>
                <Badge tone="accent" className="text-[9.5px]">{activePlan.selectedFormatId}</Badge>
                <Badge tone="neutral" className="text-[9.5px]">
                  {activeDraft.executionReport.appliedClipCount} clips ·{' '}
                  {activeDraft.executionReport.assetCount} asset(s)
                </Badge>
                <Badge tone="neutral" className="text-[9.5px]">
                  {activeDraft.executionReport.attachedEffectCount} FX ·{' '}
                  {activeDraft.executionReport.textOverlayCount} text · {activeDraft.executionReport.musicClipCount ?? 0} music · {activeDraft.executionReport.soundAccentClipCount ?? 0} accents
                </Badge>
              </div>
              <p className="mt-1 text-[11px] text-[#A3A8B3]">{activePlan.creativeConcept}</p>
            </div>
            <span className="font-mono text-[11px] text-[#cfd6e3]">
              {formatDurationUs(activeDraft.executionReport.totalOutputDurationUs)}
            </span>
          </div>

          {(activeDraft.executionReport.pacingSummary ||
            activeDraft.executionReport.roleSummary ||
            (activeDraft.executionReport.transitions?.length ?? 0) > 0 ||
            (activeDraft.executionReport.assetCoverage?.length ?? 0) > 0) && (
            <div className="space-y-1 rounded-md border border-white/[0.06] bg-[#10141c] px-2.5 py-2 text-[10.5px] text-[#aeb8c9]">
              {activeDraft.executionReport.pacingSummary && (
                <div><strong className="text-[#dce3ef]">Pacing:</strong> {activeDraft.executionReport.pacingSummary}</div>
              )}
              {activeDraft.executionReport.roleSummary && (
                <div><strong className="text-[#dce3ef]">Story roles:</strong> {activeDraft.executionReport.roleSummary}</div>
              )}
              {(activeDraft.executionReport.transitions ?? []).map((tr) => (
                <div key={`tr_${tr.clipId}`}>
                  <strong className="text-[#dce3ef]">Transition:</strong> {tr.explanation}
                </div>
              ))}
              {(activeDraft.executionReport.assetCoverage ?? []).map((ac) => (
                <div key={`ac_${ac.assetId}`}>
                  <strong className="text-[#dce3ef]">{ac.included ? 'Included' : 'Excluded'} {ac.fileName ?? ac.assetId}:</strong>{' '}
                  {ac.reason}
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {activeDraft.proposedClips.map((clip, i) => (
              <DraftClipCard
                key={clip.clipId}
                index={i}
                role={clip.role}
                assetId={clip.assetId}
                filePath={assetPathById.get(clip.assetId)}
                sourceStartUs={clip.sourceStartUs}
                sourceEndUs={clip.sourceEndUs}
                timelineStartUs={clip.timelineStartUs}
                durationUs={clip.durationUs}
                playbackRate={clip.playbackRate}
                attachedEffectCount={clip.attachedEffectCount}
                rationale={clip.rationale}
              />
            ))}
          </div>

          {applySuccessMsg && (
            <div className="flex items-center gap-2 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[11.5px] text-emerald-100">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>{applySuccessMsg}</span>
            </div>
          )}

          {confirmReplaceApply && activeDraft && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
              <span>
                {activeDraft.placementMode === 'replace_timeline'
                  ? 'Replace will overwrite target track clips and text overlays, and replace the previous AI music bed if finishing is configured.'
                  : 'This will replace existing clips on the target track for the included assets.'}{' '}
                You can undo with Ctrl+Z.
              </span>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="xs" onClick={() => setConfirmReplaceApply(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="xs" onClick={() => void handleApplyDraft(true)}>
                  Confirm &amp; Apply
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
            <span className="text-[10.5px] text-[#7c879b]">
              Generated edits remain fully editable and undoable.
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={busy || draftWasApplied}
                onClick={() => void handleApplyDraft()}
              >
                {isApplying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {draftApplied ? 'Applied to Timeline' : draftWasApplied ? 'Edit changed / undone' : 'Apply to Timeline'}
              </Button>
              {draftApplied && onReviewTimeline && <Button variant="secondary" size="sm" disabled={busy} onClick={onReviewTimeline}><Play size={14} /> Refine timeline</Button>}
              {onOpenExport && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!draftApplied || busy}
                  onClick={() => {
                    if (!studio) onClose()
                    onOpenExport()
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  Export video…
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Footage & Options */}
      <div className="rx-options space-y-3 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11.5px] font-semibold text-[#eef1f6]">
            Source Footage ({selectedAssetIds.length}/{videoAssets.length})
          </h3>
          <div className="flex items-center gap-2 text-[10.5px]">
            {onImportMedia && <Button size="sm" onClick={onImportMedia} disabled={busy}><FolderPlus size={14} /> {isImporting ? 'Importing…' : 'Add footage'}</Button>}
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelectedAssetIds(videoAssets.filter((a) => availability[a.id] !== false).map((a) => a.id))}
              className="text-[#8da7ff] hover:underline"
            >
              Select all
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelectedAssetIds([])}
              className="text-[#7c879b] hover:text-white"
            >
              Clear
            </button>
          </div>
        </div>

        {videoAssets.length === 0 && (
          <button type="button" className="rx-import-zone" disabled={busy || !onImportMedia} onClick={onImportMedia}>
            <FolderPlus size={26} /><strong>Import your raw footage</strong>
            <span>Choose one or more local video files</span>
          </button>
        )}
        {importNotice && <p role="status" className="text-xs text-[#a3b3a0]">{importNotice}</p>}
        {importFailures.length > 0 && <details className="text-xs text-amber-200"><summary>{importFailures.length} import failure(s)</summary><pre className="whitespace-pre-wrap">{JSON.stringify(importFailures, null, 2)}</pre></details>}
        <div className="rx-footage-list grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {videoAssets.map((asset) => {
            const checked = selectedAssetIds.includes(asset.id)
            return (
              <label
                key={asset.id}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] transition-colors ${
                  checked
                    ? 'border-[#5b7fff]/45 bg-[#5b7fff]/10 text-[#eef1f6]'
                    : 'border-white/[0.06] bg-[#090b0f] text-[#8d98ab]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy || availability[asset.id] === false}
                    onChange={() => toggleAsset(asset.id)}
                    className="accent-[#6384f5]"
                  />
                  {studio && (thumbnails[asset.id]?.dataUrl
                    ? <img alt="" className="rx-footage-thumb" src={thumbnails[asset.id]!.dataUrl!} />
                    : <Film className="shrink-0" size={20} />)}
                  <span className="truncate">{getMediaFileName(asset.path)}{availability[asset.id] === false ? ' (missing)' : ''}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[#7c879b]">
                  {formatDurationUs(asset.durationUs)}
                  {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ''}
                </span>
              </label>
            )
          })}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <label className="space-y-1 text-[11px] text-[#98a2b3]">
            <span>Target Video Track</span>
            <select
              value={targetVideoTrackId}
              disabled={busy}
              onChange={(e) => setTargetVideoTrackId(e.target.value)}
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[11.5px] text-[#eef1f6]"
            >
              {videoTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.clips.length} clips)
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] text-[#98a2b3]">
            <span>Target Length</span>
            <select
              value={targetDurationSec}
              disabled={busy}
              onChange={(e) => setTargetDurationSec(e.target.value)}
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[11.5px] text-[#eef1f6]"
            >
              <option value="auto">Auto</option>
              <option value="15">15s (Short / Reel)</option>
              <option value="30">30s (Standard)</option>
              <option value="60">60s (Extended)</option>
              <option value="90">90s (Full Edit)</option>
              <option value="custom">Custom duration</option>
            </select>
            {targetDurationSec === 'custom' && (
              <>
                <input
                  aria-label="Custom target duration in seconds"
                  type="number" min={5} max={600} step={1} value={customDurationSec}
                  onChange={(event) => setCustomDurationSec(event.target.value)}
                  disabled={busy}
                  className="mt-1 h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[#eef1f6]"
                />
                {!targetDurationValid && <span className="text-red-300">Enter 5–600 seconds.</span>}
              </>
            )}
          </label>
          <label className="space-y-1 text-[11px] text-[#98a2b3]">
            <span>Placement Mode</span>
            <select
              value={placementMode}
              disabled={busy}
              onChange={(e) => setPlacementMode(e.target.value as CreativeDraftPlacementMode)}
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[11.5px] text-[#eef1f6]"
            >
              <option value="append">Append after existing clips</option>
              <option value="replace_timeline">Replace target track clips</option>
            </select>
          </label>
        </div>

        {replacementNeedsConsent && <label className="flex items-center gap-2 text-xs text-amber-200">
          <input type="checkbox" checked={replaceConfirmed} disabled={busy} onChange={(e) => setReplaceConfirmed(e.target.checked)} />
          Replace the target video track, text overlays and previous AI music bed. Other tracks remain. Undo is available.
        </label>}
        <label className="block space-y-1 text-[11px] text-[#98a2b3]">
          <span>Instructions (optional)</span>
          <textarea
            rows={2}
            disabled={busy}
            value={customInstructions}
            onChange={(e) => setCustomInstructions(e.target.value)}
            placeholder={
              mode === 'auto'
                ? 'e.g., Fast workout montage, keep best posing moments, Hindi motivational quote…'
                : 'e.g., Compare a calm cinematic vlog vs a high-energy beat-synced montage…'
            }
            className="w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 py-1.5 text-[11.5px] text-[#eef1f6] placeholder-[#586274] focus:border-[#6384f5] focus:outline-none"
          />
        </label>

        {studio && <div className="rx-automation">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={autoApply} disabled={busy} onChange={(e) => {setAutoApply(e.target.checked); if (!e.target.checked) setAutoOutputPath('')}} />
            <span><strong>Automatically apply the edit</strong><small>Skip manual timeline assembly. You can still refine the result.</small></span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void pickAutomaticOutput()}><Download size={14} /> {autoOutputPath ? 'Change MP4 destination' : 'Auto-export MP4…'}</Button>
            {autoOutputPath && <><span className="min-w-0 max-w-[240px] truncate text-xs" title={autoOutputPath}>{autoOutputPath.split(/[/\\]/).pop()}</span><Button size="xs" variant="ghost" disabled={busy} onClick={() => setAutoOutputPath('')}>Clear</Button></>}
          </div>
          {autoOutputPath && <small>After the edit is applied, render the complete timeline at project settings. Existing files still require overwrite confirmation.</small>}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#cfd6e3]">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={runSceneUnderstanding}
                disabled={busy}
                onChange={(e) => setRunSceneUnderstanding(e.target.checked)}
                className="accent-[#6384f5]"
              />
              <span>Visual scene understanding (VLM)</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={runTranscription}
                disabled={busy}
                onChange={(e) => setRunTranscription(e.target.checked)}
                className="accent-[#6384f5]"
              />
              <span>Transcribe speech and generate editable captions</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-2">
              <span>Background music</span>
              <select value={finishingOptions.musicAssetId ?? ''} disabled={busy}
                onChange={(event) => setMusicAssetId(event.target.value)}
                className="max-w-[220px] rounded border border-white/15 bg-[#151a19] px-2 py-1.5 text-white">
                <option value="">Original audio only</option>
                {audioAssets.map((asset) => <option key={asset.id} value={asset.id}>{getMediaFileName(asset.path)}</option>)}
              </select>
            </label>
            {onImportMedia && <Button size="sm" variant="secondary" disabled={busy} onClick={onImportMedia}>Import audio</Button>}
            {finishingOptions.musicAssetId && <span className="text-white/50">Fades + speech-aware mixing</span>}
          </div>

          {!studio && <div className="flex items-center gap-2">
            {isRunning ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCancel}
                className="border-red-500/40 bg-red-500/15 text-red-100 hover:bg-red-500/25"
              >
                <XCircle className="h-3.5 w-3.5" />
                Cancel
              </Button>
            ) : mode === 'auto' ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!canGenerate}
                onClick={() => void handleRunAuto()}
              >
                <Wand2 className="h-3.5 w-3.5" />
                Analyze &amp; Auto Edit
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                disabled={!canGenerate}
                onClick={() => void handleProposeDirections()}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Propose Directions
              </Button>
            )}
          </div>}
        </div>
      </div>

      {/* Saved Creative Plan History */}
      {savedPlans.length > 0 && (
        <div className="space-y-1.5 border-t border-white/[0.06] pt-3">
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#787E8A]">
            Saved Creative Plans ({savedPlans.length})
          </h4>
          <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.07] bg-[#0c0e13]">
            {savedPlans.slice(0, 6).map((entry) => (
              <div key={entry.plan.planId} className="flex items-center justify-between gap-2 px-3 py-2 text-[11px]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-[#eef1f6]">{entry.plan.planTitle}</span>
                    <Badge tone="neutral" className="text-[9px]">{entry.plan.selectedFormatId}</Badge>
                    {entry.stale && <Badge tone="warning" className="text-[9px]">Stale</Badge>}
                  </div>
                  <p className="text-[10px] text-[#787E8A]">
                    {entry.plan.mode} · {entry.plan.shotSelections.length} shots · {formatDurationUs(entry.plan.estimatedOutputDurationUs)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || entry.stale}
                    onClick={() => void handleCompileSavedPlan(entry)}
                  >
                    Preview
                  </Button>
                  <button
                    type="button"
                    aria-label="Delete creative plan"
                    disabled={busy}
                    onClick={() => void handleDeleteSavedPlan(entry.plan.planId)}
                    className="rounded p-1 text-[#787E8A] hover:bg-white/[0.06] hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
