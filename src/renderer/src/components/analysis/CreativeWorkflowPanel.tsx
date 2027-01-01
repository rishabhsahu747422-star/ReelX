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
import {
  applyCreativeTimelineDraft,
  hasDraftBeenApplied
} from '../../lib/autoEditActions'
import { bridge } from '../../lib/bridge'
import {
  runAutoEditWorkflow,
  runCreativeDirectionExecutionWorkflow,
  runCreativeDirectionsWorkflow,
  type CreativeWorkflowProgress
} from '../../lib/creativeWorkflow'
import { useVideoFrameThumbnail } from '../../lib/frameThumbCache'
import { useProjectStore } from '../../store/projectStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface CreativeWorkflowPanelProps {
  project: Project | null
  initialAssetId: string
  onOpenExport?: () => void
  onClose: () => void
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
        <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#f1f4f9]">
          {formatDurationUs(durationUs)}
        </span>
      </div>
      <div className="flex flex-1 flex-col justify-between gap-1 p-2">
        <p className="line-clamp-2 text-[10.5px] leading-snug text-[#cbd3e1]" title={rationale}>
          {rationale}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[9.5px] text-[#7c879b]">
          <span>
            {filePath ? getMediaFileName(filePath) : assetId} · TL {formatTimelineTimecode(timelineStartUs)}
          </span>
          <span className="text-[#9cb4ff]">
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
  onClose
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
  const [runTranscription, setRunTranscription] = useState(false)
  const [runSceneUnderstanding, setRunSceneUnderstanding] = useState(true)

  const [isRunning, setIsRunning] = useState(false)
  const [progress, setProgress] = useState<CreativeWorkflowProgress | null>(null)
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
  const initializedAssetsRef = useRef(false)

  useEffect(() => {
    if (videoAssets.length > 0 && !initializedAssetsRef.current) {
      initializedAssetsRef.current = true
      if (initialAssetId && videoAssets.some((a) => a.id === initialAssetId)) {
        setSelectedAssetIds([initialAssetId])
      } else {
        setSelectedAssetIds(videoAssets.map((a) => a.id))
      }
    } else if (videoAssets.length > 0) {
      // Prune removed assets only; never re-select everything after the user clicks Clear.
      const validIds = new Set(videoAssets.map((a) => a.id))
      setSelectedAssetIds((prev) => {
        const next = prev.filter((id) => validIds.has(id))
        return next.length === prev.length ? prev : next
      })
    }
  }, [videoAssets, initialAssetId])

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

  const draftApplied =
    activeDraft !== null && hasDraftBeenApplied(activeDraft.projectId, activeDraft.draftId)

  const toggleAsset = (assetId: string): void => {
    setSelectedAssetIds((prev) =>
      prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId]
    )
  }

  const handleCancel = (): void => {
    abortRef.current?.abort()
  }

  const handleRunAuto = async (): Promise<void> => {
    if (!project || selectedAssetIds.length === 0 || !targetDurationValid) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setError(null)
    setWarnings([])
    setApplySuccessMsg(null)
    setLastRetryAction('auto')
    setActiveDraft(null)
    setActivePlan(null)

    const res = await runAutoEditWorkflow({
      project,
      assetIds: selectedAssetIds,
      customInstructions,
      targetDurationUs,
      existingClipEffects: useProjectStore.getState().clipEffects,
      targetVideoTrackId: targetVideoTrackId || undefined,
      placementMode,
      runTranscription,
      runSceneUnderstanding,
      signal: ctrl.signal,
      onProgress: (p) => setProgress(p)
    })

    abortRef.current = null
    setIsRunning(false)

    if (!res.ok) {
      setError(res.cancelled ? 'Workflow cancelled.' : `[${res.failedStage}] ${res.message}`)
      setWarnings(res.warnings)
      return
    }

    setUnderstanding(res.understanding)
    setActivePlan(res.plan)
    setActiveDraft(res.draft)
    setWarnings(res.warnings)
    await loadSavedPlans()
  }

  const handleProposeDirections = async (): Promise<void> => {
    if (!project || selectedAssetIds.length === 0) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setError(null)
    setWarnings([])
    setApplySuccessMsg(null)
    setLastRetryAction('directions')
    setDirections([])
    setActiveDraft(null)
    setActivePlan(null)

    const res = await runCreativeDirectionsWorkflow({
      project,
      assetIds: selectedAssetIds,
      customInstructions,
      runTranscription,
      runSceneUnderstanding,
      signal: ctrl.signal,
      onProgress: (p) => setProgress(p)
    })

    abortRef.current = null
    setIsRunning(false)

    if (!res.ok) {
      setError(res.cancelled ? 'Workflow cancelled.' : `[${res.failedStage}] ${res.message}`)
      setWarnings(res.warnings)
      return
    }

    setUnderstanding(res.understanding)
    setDirections(res.directions)
    setSelectedDirectionId(res.directions[0]?.directionId ?? '')
    setWarnings(res.warnings)
  }

  const handleExecuteDirection = async (): Promise<void> => {
    if (!project || !selectedDirection || !understanding || !matchesPreparedFootage || !targetDurationValid) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setIsRunning(true)
    setError(null)
    setApplySuccessMsg(null)
    setLastRetryAction('execute')
    setActiveDraft(null)
    setActivePlan(null)

    const combinedInstructions = [customInstructions.trim(), followUpInstructions.trim()]
      .filter(Boolean)
      .join('\n')

    const res = await runCreativeDirectionExecutionWorkflow({
      project,
      selectedDirection,
      customInstructions: combinedInstructions,
      targetDurationUs,
      existingClipEffects: useProjectStore.getState().clipEffects,
      targetVideoTrackId: targetVideoTrackId || undefined,
      placementMode,
      understanding,
      signal: ctrl.signal,
      onProgress: (p) => setProgress(p)
    })

    abortRef.current = null
    setIsRunning(false)

    if (!res.ok) {
      setError(res.cancelled ? 'Workflow cancelled.' : `[${res.failedStage}] ${res.message}`)
      setWarnings(res.warnings)
      return
    }

    setActivePlan(res.plan)
    setActiveDraft(res.draft)
    setWarnings(res.warnings)
    await loadSavedPlans()
  }

  const handleCompileSavedPlan = async (entry: CreativeEditPlanListEntry): Promise<void> => {
    if (!project) return
    setIsRunning(true)
    setError(null)
    setApplySuccessMsg(null)
    const res = await bridge.ai.compileCreativeTimelineDraft({
      planId: entry.plan.planId,
      project,
      existingClipEffects: useProjectStore.getState().clipEffects,
      targetVideoTrackId: targetVideoTrackId || undefined,
      placementMode
    })
    setIsRunning(false)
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
  }

  const handleDeleteSavedPlan = async (planId: string): Promise<void> => {
    await bridge.ai.deleteCreativePlan({ planId }).catch(() => undefined)
    await loadSavedPlans()
  }

  const [confirmReplaceApply, setConfirmReplaceApply] = useState(false)

  const handleApplyDraft = async (skipConfirm = false): Promise<void> => {
    if (!activeDraft || draftApplied) return
    const targetTrack = project?.tracks.find((t) => t.id === activeDraft.targetVideoTrackId)
    const willModifyExisting =
      activeDraft.placementMode === 'replace_timeline' && (targetTrack?.clips.length ?? 0) > 0
    if (willModifyExisting && !skipConfirm) {
      setConfirmReplaceApply(true)
      return
    }
    setConfirmReplaceApply(false)
    setIsApplying(true)
    setError(null)
    setApplySuccessMsg(null)

    const res = await applyCreativeTimelineDraft(activeDraft)
    setIsApplying(false)
    if (!res.ok) {
      setError(res.message)
      return
    }

    useTimelineStore.getState().setPreviewMode('timeline')
    if (activeDraft.proposedClips.length > 0) {
      const first = activeDraft.proposedClips[0]!
      const last = activeDraft.proposedClips[activeDraft.proposedClips.length - 1]!
      useTimelineStore.getState().setPlayheadUs(first.timelineStartUs)
      useTimelineStore
        .getState()
        .requestFocusRange(first.timelineStartUs, last.timelineStartUs + last.durationUs)
    }
    setApplySuccessMsg(
      `Applied "${activeDraft.planTitle}" (${res.executionReport.appliedClipCount} clips, ${res.executionReport.attachedEffectCount} effects, ${res.executionReport.textOverlayCount} text overlays). Undo with Ctrl+Z.`
    )
  }

  if (!project || videoAssets.length === 0) {
    return (
      <div className="rounded-lg border border-white/[0.06] bg-[#0c0e13] px-5 py-8 text-center text-[12px] text-[#7c879b]">
        Import one or more video clips into the project before running Auto Edit or Creative Edit.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Mode Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3">
        <div className="inline-flex rounded-md border border-white/[0.08] bg-[#080a0e] p-0.5 text-[11.5px]">
          <button
            type="button"
            disabled={isRunning}
            onClick={() => setMode('auto')}
            className={`flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors ${
              mode === 'auto'
                ? 'bg-[#5b7fff]/25 text-[#f1f4f9]'
                : 'text-[#8d98ab] hover:text-white'
            }`}
          >
            <Wand2 className="h-3.5 w-3.5" />
            Auto Edit
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => setMode('creative')}
            className={`flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors ${
              mode === 'creative'
                ? 'bg-[#5b7fff]/25 text-[#f1f4f9]'
                : 'text-[#8d98ab] hover:text-white'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Creative Edit
          </button>
        </div>

        <span className="text-[10.5px] text-[#7c879b]">
          Sequential GPU pipeline · never renders automatically
        </span>
      </div>

      {/* Footage & Options */}
      <div className="space-y-3 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11.5px] font-semibold text-[#eef1f6]">
            Source Footage ({selectedAssetIds.length}/{videoAssets.length})
          </h3>
          <div className="flex items-center gap-2 text-[10.5px]">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setSelectedAssetIds(videoAssets.map((a) => a.id))}
              className="text-[#8da7ff] hover:underline"
            >
              Select all
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setSelectedAssetIds([])}
              className="text-[#7c879b] hover:text-white"
            >
              Clear
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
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
                    disabled={isRunning}
                    onChange={() => toggleAsset(asset.id)}
                    className="accent-[#6384f5]"
                  />
                  <span className="truncate">{getMediaFileName(asset.path)}</span>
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
              disabled={isRunning}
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
              disabled={isRunning}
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
                  disabled={isRunning}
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
              disabled={isRunning}
              onChange={(e) => setPlacementMode(e.target.value as CreativeDraftPlacementMode)}
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[11.5px] text-[#eef1f6]"
            >
              <option value="append">Append after existing clips</option>
              <option value="replace_timeline">Replace target track clips</option>
            </select>
          </label>
        </div>

        <label className="block space-y-1 text-[11px] text-[#98a2b3]">
          <span>Instructions (optional)</span>
          <textarea
            rows={2}
            disabled={isRunning}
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

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#cfd6e3]">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={runSceneUnderstanding}
                disabled={isRunning}
                onChange={(e) => setRunSceneUnderstanding(e.target.checked)}
                className="accent-[#6384f5]"
              />
              <span>Visual scene understanding (VLM)</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={runTranscription}
                disabled={isRunning}
                onChange={(e) => setRunTranscription(e.target.checked)}
                className="accent-[#6384f5]"
              />
              <span>Transcribe speech (Whisper)</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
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
                disabled={selectedAssetIds.length === 0 || !targetDurationValid}
                onClick={() => void handleRunAuto()}
              >
                <Wand2 className="h-3.5 w-3.5" />
                Analyze &amp; Auto Edit
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                disabled={selectedAssetIds.length === 0}
                onClick={() => void handleProposeDirections()}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Propose Directions
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Live Sequential Progress */}
      {isRunning && progress && (
        <div className="space-y-1.5 rounded-lg border border-[#6384f5]/35 bg-[#6384f5]/[0.08] p-3">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="flex items-center gap-2 font-medium text-[#eef1f6]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8da7ff]" />
              {progress.message}
            </span>
            <span className="font-mono text-[10.5px] text-[#b3c4ff]">
              Step {progress.stageIndex}/{progress.totalStages} ·{' '}
              {(progress.elapsedMs / 1000).toFixed(1)}s
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              style={{
                width: `${Math.min(100, Math.round((progress.stageIndex / Math.max(1, progress.totalStages)) * 100))}%`
              }}
              className="h-full bg-[#6384f5] transition-[width] duration-200"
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
          {!isRunning && lastRetryAction && (
            <Button
              variant="ghost"
              size="sm"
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
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
            {directions.map((dir) => {
              const selected = selectedDirection?.directionId === dir.directionId
              return (
                <button
                  key={dir.directionId}
                  type="button"
                  onClick={() => setSelectedDirectionId(dir.directionId)}
                  className={`flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors ${
                    selected
                      ? 'border-[#5b7fff] bg-[#5b7fff]/12'
                      : 'border-white/[0.08] bg-[#12161f] hover:border-white/[0.2]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone={selected ? 'accent' : 'neutral'} className="text-[9.5px]">
                      {dir.formatId}
                    </Badge>
                    <span className="font-mono text-[10px] text-[#8d98ab]">
                      {formatDurationUs(dir.estimatedDurationUs)} · {Math.round(dir.confidence * 100)}%
                    </span>
                  </div>
                  <div className="text-[12px] font-semibold text-[#eef1f6]">{dir.title}</div>
                  <p className="text-[10.5px] leading-snug text-[#cbd3e1]">{dir.concept}</p>
                  <div className="mt-auto space-y-0.5 border-t border-white/[0.06] pt-1.5 text-[10px] text-[#8d98ab]">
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
                disabled={isRunning}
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
              disabled={isRunning || !selectedDirection || !understanding || !matchesPreparedFootage || !targetDurationValid}
              onClick={() => void handleExecuteDirection()}
            >
              <Layers className="h-3.5 w-3.5" />
              Compile Selected Direction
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
                  {activeDraft.executionReport.textOverlayCount} text
                </Badge>
              </div>
              <p className="mt-1 text-[11px] text-[#98a3b5]">{activePlan.creativeConcept}</p>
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
                  ? 'Replace Timeline will overwrite all existing clips and text overlays.'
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
              Applying updates tracks, effects, and overlays in 1 undo step. Render is always separate.
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={isApplying || draftApplied}
                onClick={() => void handleApplyDraft()}
              >
                {isApplying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {draftApplied ? 'Applied to Timeline' : 'Apply to Timeline'}
              </Button>
              {onOpenExport && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onClose()
                    onOpenExport()
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  Render Video…
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Saved Creative Plan History */}
      {savedPlans.length > 0 && (
        <div className="space-y-1.5 border-t border-white/[0.06] pt-3">
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#7c879b]">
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
                  <p className="text-[10px] text-[#7c879b]">
                    {entry.plan.mode} · {entry.plan.shotSelections.length} shots · {formatDurationUs(entry.plan.estimatedOutputDurationUs)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isRunning || entry.stale}
                    onClick={() => void handleCompileSavedPlan(entry)}
                  >
                    Preview
                  </Button>
                  <button
                    type="button"
                    aria-label="Delete creative plan"
                    onClick={() => void handleDeleteSavedPlan(entry.plan.planId)}
                    className="rounded p-1 text-[#7c879b] hover:bg-white/[0.06] hover:text-red-300"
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
