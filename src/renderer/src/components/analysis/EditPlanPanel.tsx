import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Film,
  HardDrive,
  Info,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  Volume2,
  XCircle
} from 'lucide-react'
import type { AiSettings } from '@shared/ai'
import {
  EDITING_OBJECTIVE_LABELS,
  EDITING_OBJECTIVES,
  type AiEditPlanListEntry,
  type EditPlanAnalysisReadiness,
  type EditPlanOperation,
  type EditingObjective
} from '@shared/editPlan'
import type { DraftPlacementMode, TimelineDraft } from '@shared/timelineDraft'
import type { Project } from '@shared/project'
import { formatDurationUs, getMediaFileName } from '@shared/media'
import { formatTimelineTimecode, getClipTimelineEndUs } from '@shared/timeline'
import { applyTimelineDraft, hasDraftBeenApplied } from '../../lib/autoEditActions'
import { bridge } from '../../lib/bridge'
import { useVideoFrameThumbnail } from '../../lib/frameThumbCache'
import { useMediaStore } from '../../store/mediaStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

/**
 * Real FFmpeg source-frame card for the AI Auto Edit visual storyboard.
 * Displays actual decoded frame when available; honest neutral state otherwise.
 */
function StoryboardCard({
  index,
  operation,
  assetId,
  filePath,
  sourceStartUs,
  sourceEndUs,
  timelineStartUs,
  timelineEndUs,
  durationUs,
  explanation,
  onPreviewSource
}: {
  index: number
  operation: EditPlanOperation
  assetId: string
  filePath: string | undefined
  sourceStartUs: number
  sourceEndUs: number
  timelineStartUs?: number
  timelineEndUs?: number
  durationUs: number
  explanation: string
  onPreviewSource: () => void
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
    <div className="group flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#12161f] transition-colors hover:border-[#C4F135]/45">
      {/* Real Frame Preview */}
      <button
        type="button"
        onClick={onPreviewSource}
        title="Preview this clip in Source monitor"
        className="relative aspect-video w-full shrink-0 overflow-hidden bg-[#06080d] text-left"
      >
        {frameUrl ? (
          <img
            src={frameUrl}
            alt={`Clip #${index + 1}`}
            draggable={false}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#4c5566]">
            <Film className="h-5 w-5" />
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
          <Badge tone={operationTone(operation)} className="text-[9.5px] backdrop-blur-sm">
            {operation}
          </Badge>
        </span>
        <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[#F4F5F6]">
          {formatDurationUs(durationUs)}
        </span>
      </button>

      {/* Compact Card Caption & Timestamps */}
      <div className="flex flex-1 flex-col justify-between gap-1.5 p-2">
        <p className="line-clamp-2 text-[10.5px] leading-snug text-[#cbd3e1]" title={explanation}>
          {explanation}
        </p>
        <div className="flex items-center justify-between gap-1 font-mono text-[9.5px] tabular-nums text-[#6d788c]">
          <span>Src {formatTimelineTimecode(sourceStartUs)}</span>
          {timelineStartUs !== undefined && timelineEndUs !== undefined && (
            <span className="text-[#D9FA7A]">
              TL {formatTimelineTimecode(timelineStartUs)}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

interface EditPlanPanelProps {
  project: Project | null
  initialAssetId: string
  refreshToken: number
  onJumpAndClose: () => void
}

function operationTone(op: EditPlanOperation): 'success' | 'warning' | 'accent' | 'violet' | 'neutral' {
  if (op === 'HIGHLIGHT') return 'violet'
  if (op === 'OPENING' || op === 'ENDING' || op === 'KEEP') return 'success'
  if (op === 'REMOVE' || op === 'AUDIO_REVIEW' || op === 'REORDER') return 'warning'
  if (op === 'TRIM') return 'accent'
  return 'neutral'
}

function segmentBarColor(op: EditPlanOperation): string {
  if (op === 'HIGHLIGHT') return 'bg-violet-500/75 hover:bg-violet-400/90'
  if (op === 'OPENING' || op === 'ENDING') return 'bg-sky-500/75 hover:bg-sky-400/90'
  if (op === 'TRIM') return 'bg-[#C4F135]/80 hover:bg-[#D2F75B]'
  if (op === 'REORDER') return 'bg-amber-500/75 hover:bg-amber-400/90'
  return 'bg-emerald-500/70 hover:bg-emerald-400/85'
}

export function EditPlanPanel({
  project,
  initialAssetId,
  refreshToken,
  onJumpAndClose
}: EditPlanPanelProps) {
  const videoAssets = useMemo(
    () => (project ? project.assets.filter((a) => a.mediaType === 'video') : []),
    [project]
  )
  const videoTracks = useMemo(
    () => (project ? project.tracks.filter((t) => t.type === 'video') : []),
    [project]
  )
  const [targetAssetId, setTargetAssetId] = useState(initialAssetId)
  const [targetVideoTrackId, setTargetVideoTrackId] = useState<string>('')
  const [placementMode, setPlacementMode] = useState<DraftPlacementMode>('append')
  const [objective, setObjective] = useState<EditingObjective>('gameplay_highlight')
  const [customInstructions, setCustomInstructions] = useState('')
  const [showGeneratorOptions, setShowGeneratorOptions] = useState(false)
  const [showNotes, setShowNotes] = useState(false)

  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null)
  const [readiness, setReadiness] = useState<EditPlanAnalysisReadiness | null>(null)
  const [plans, setPlans] = useState<AiEditPlanListEntry[]>([])
  const [selectedPlanId, setSelectedPlanId] = useState<string>('')

  const [isLoading, setIsLoading] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [isCompilingDraft, setIsCompilingDraft] = useState(false)
  const [isApplyingDraft, setIsApplyingDraft] = useState(false)
  const [activeDraft, setActiveDraft] = useState<TimelineDraft | null>(null)
  const [confirmingApply, setConfirmingApply] = useState(false)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const activeRequestIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!targetVideoTrackId || !videoTracks.some((t) => t.id === targetVideoTrackId)) {
      setTargetVideoTrackId(videoTracks[0]?.id ?? '')
    }
  }, [videoTracks, targetVideoTrackId])

  useEffect(() => {
    setActiveDraft(null)
    setConfirmingApply(false)
    setDraftError(null)
  }, [selectedPlanId, targetAssetId, project?.id])

  useEffect(() => {
    if (initialAssetId && videoAssets.some((a) => a.id === initialAssetId)) {
      setTargetAssetId(initialAssetId)
    } else if (!targetAssetId || !videoAssets.some((a) => a.id === targetAssetId)) {
      setTargetAssetId(videoAssets[0]?.id ?? '')
    }
  }, [initialAssetId, videoAssets, targetAssetId])

  const selectedAsset = useMemo(
    () => videoAssets.find((a) => a.id === targetAssetId) ?? null,
    [videoAssets, targetAssetId]
  )

  const loadContextAndPlans = useCallback(async (): Promise<void> => {
    if (!project || !selectedAsset) {
      setReadiness(null)
      setPlans([])
      return
    }
    setIsLoading(true)
    setError(null)
    try {
      const [settingsRes, readyRes, plansRes] = await Promise.all([
        bridge.ai.getSettings(),
        bridge.ai.getEditPlanReadiness({
          projectId: project.id,
          assetId: selectedAsset.id,
          filePath: selectedAsset.path
        }),
        bridge.ai.listEditPlans({
          projectId: project.id,
          assetId: selectedAsset.id,
          filePath: selectedAsset.path
        })
      ])
      if (settingsRes.ok) setAiSettings(settingsRes.data.settings)
      if (readyRes.ok) setReadiness(readyRes.data)
      if (plansRes.ok) {
        setPlans(plansRes.data.plans)
        setSelectedPlanId((prev) =>
          prev && plansRes.data.plans.some((e) => e.plan.planId === prev)
            ? prev
            : (plansRes.data.plans[0]?.plan.planId ?? '')
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load edit plans.')
    } finally {
      setIsLoading(false)
    }
  }, [project, selectedAsset])

  useEffect(() => {
    void loadContextAndPlans()
  }, [loadContextAndPlans, refreshToken])

  const selectedEntry = useMemo(
    () => plans.find((e) => e.plan.planId === selectedPlanId) ?? plans[0] ?? null,
    [plans, selectedPlanId]
  )

  const draftAlreadyApplied =
    activeDraft !== null && hasDraftBeenApplied(activeDraft.projectId, activeDraft.draftId)
  const targetTrackObj =
    videoTracks.find((t) => t.id === (activeDraft?.targetVideoTrackId ?? targetVideoTrackId)) ?? null
  const targetTrackName = targetTrackObj?.name ?? 'Video Track'

  const existingSameAssetCount = useMemo(() => {
    if (!targetTrackObj || !selectedAsset) return 0
    return targetTrackObj.clips.filter((c) => c.assetId === selectedAsset.id).length
  }, [targetTrackObj, selectedAsset])

  const appendStartUs = useMemo(() => {
    if (!targetTrackObj || targetTrackObj.clips.length === 0) return 0
    return Math.max(...targetTrackObj.clips.map((c) => getClipTimelineEndUs(c)))
  }, [targetTrackObj])

  const handleGenerate = async (): Promise<void> => {
    if (!project || !selectedAsset) return
    const reqId = `planui_${Date.now().toString(36)}`
    activeRequestIdRef.current = reqId
    setIsGenerating(true)
    setError(null)
    try {
      const res = await bridge.ai.generateEditPlan({
        requestId: reqId,
        projectId: project.id,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        objective,
        customInstructions
      })
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      await loadContextAndPlans()
      setSelectedPlanId(res.data.planId)
      setShowGeneratorOptions(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed.')
    } finally {
      activeRequestIdRef.current = null
      setIsGenerating(false)
    }
  }

  const handleCancelGenerate = async (): Promise<void> => {
    const reqId = activeRequestIdRef.current
    if (!reqId) return
    try {
      await bridge.ai.cancelEditPlan({ requestId: reqId })
    } catch {
      // Settled by generate promise
    }
  }

  const handleDeletePlan = async (planId: string): Promise<void> => {
    try {
      const res = await bridge.ai.deleteEditPlan({ planId })
      if (res.ok) {
        await loadContextAndPlans()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete plan.')
    }
  }

  const handleJumpToSource = (assetId: string, startUs: number): void => {
    useTimelineStore.getState().clearClipSelection()
    useTimelineStore.getState().setPreviewMode('source')
    useMediaStore.getState().selectAsset(assetId)
    useMediaStore.getState().requestPreviewSeek(assetId, startUs)
    onJumpAndClose()
  }

  const handlePreviewEdit = async (modeOverride?: DraftPlacementMode): Promise<void> => {
    if (!project || !selectedAsset || !selectedEntry || !targetVideoTrackId) return
    const mode = modeOverride ?? placementMode
    setIsCompilingDraft(true)
    setDraftError(null)
    setConfirmingApply(false)
    try {
      const res = await bridge.ai.compileTimelineDraft({
        planId: selectedEntry.plan.planId,
        project,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        targetVideoTrackId,
        placementMode: mode
      })
      if (!res.ok) {
        setActiveDraft(null)
        setDraftError(res.error.message)
        return
      }
      setActiveDraft(res.data)
    } catch (err) {
      setActiveDraft(null)
      setDraftError(err instanceof Error ? err.message : 'Failed to preview edit.')
    } finally {
      setIsCompilingDraft(false)
    }
  }

  const handleApplyEdit = async (): Promise<void> => {
    if (!activeDraft || !selectedAsset) return
    setIsApplyingDraft(true)
    setDraftError(null)
    try {
      const res = await applyTimelineDraft(activeDraft, selectedAsset.path)
      if (!res.ok) {
        setConfirmingApply(false)
        setDraftError(res.message)
        return
      }
      // Automatically focus the applied sequence on the main editor timeline
      const ts = useTimelineStore.getState()
      ts.setPreviewMode('timeline')
      ts.selectTrack(res.targetVideoTrackId)
      if (res.firstAppliedClipId) {
        ts.selectClip(res.firstAppliedClipId, false)
      }
      ts.setPlayheadUs(res.firstAppliedTimelineStartUs)
      ts.requestFocusRange(res.firstAppliedTimelineStartUs, res.lastAppliedTimelineEndUs)
      setConfirmingApply(false)
      onJumpAndClose()
    } catch (err) {
      setConfirmingApply(false)
      setDraftError(err instanceof Error ? err.message : 'Failed to apply edit.')
    } finally {
      setIsApplyingDraft(false)
    }
  }

  const primaryProvider = aiSettings?.primaryProvider ?? 'ollama'
  const primaryModel =
    primaryProvider === 'groq'
      ? aiSettings?.groqModel || 'unconfigured'
      : aiSettings?.ollamaModel || 'unconfigured'
  const privacyHint =
    primaryProvider === 'groq'
      ? 'Groq sends compact scene/transcript metadata only (never video or audio files).'
      : 'Local Ollama runs entirely on this device.'

  const stepState = {
    plan: Boolean(selectedEntry),
    preview: Boolean(activeDraft),
    applied: draftAlreadyApplied
  }

  if (!project || videoAssets.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/[0.1] bg-[#0b0d12] px-6 py-14 text-center">
        <Sparkles className="h-6 w-6 text-[#6b7b96]" />
        <p className="text-[13px] font-medium text-[#dce3ef]">No video asset available</p>
        <p className="text-[11.5px] text-[#787E8A]">
          Import a video into the Media Bin to create an AI edit.
        </p>
      </div>
    )
  }

  const totalSequenceUs = activeDraft?.summary.estimatedOutputDurationUs ?? 0
  const hasNotes =
    activeDraft !== null &&
    (activeDraft.removedIntervals.length > 0 ||
      activeDraft.reviewAnnotations.length > 0 ||
      activeDraft.warnings.length > 0)

  return (
    <div className="flex flex-col gap-3.5">
      {/* Compact 3-Step Visual Progress */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px]">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium ${
              stepState.plan ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/[0.06] text-[#A3A8B3]'
            }`}
          >
            {stepState.plan ? <CheckCircle2 className="h-3 w-3" /> : <span>1</span>}
            Plan
          </span>
          <span className="h-px w-4 bg-white/[0.12]" />
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium ${
              stepState.preview
                ? 'bg-[#C4F135]/20 text-[#b7caff]'
                : 'bg-white/[0.06] text-[#A3A8B3]'
            }`}
          >
            {stepState.preview ? <CheckCircle2 className="h-3 w-3" /> : <span>2</span>}
            Preview
          </span>
          <span className="h-px w-4 bg-white/[0.12]" />
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium ${
              stepState.applied
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-white/[0.06] text-[#A3A8B3]'
            }`}
          >
            {stepState.applied ? <CheckCircle2 className="h-3 w-3" /> : <span>3</span>}
            Timeline
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Badge tone="neutral" title={privacyHint}>
            {primaryProvider === 'groq' ? <Cloud className="h-2.5 w-2.5" /> : <HardDrive className="h-2.5 w-2.5" />}
            {primaryProvider.toUpperCase()} · {primaryModel}
          </Badge>
          <span title={privacyHint} className="cursor-help text-[#646f82] hover:text-[#aeb8c9]">
            <Info className="h-3.5 w-3.5" />
          </span>
          <button
            type="button"
            onClick={() => void loadContextAndPlans()}
            disabled={isLoading || isGenerating}
            title="Refresh plans and analysis status"
            className="flex h-6 w-6 items-center justify-center rounded text-[#A3A8B3] hover:bg-white/[0.07] hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline Errors */}
      {(error || draftError) && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/28 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
          <span>{draftError ?? error}</span>
        </div>
      )}

      {/* Primary Control Bar — Asset, Plan Picker, and Generate */}
      <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#17181C] p-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-[180px] flex-1 space-y-1 text-[10.5px] text-[#A3A8B3]">
            <span>Video</span>
            <select
              aria-label="Video asset for edit plan"
              value={targetAssetId}
              onChange={(e) => setTargetAssetId(e.target.value)}
              className="h-8 w-full rounded-md border border-white/[0.09] bg-[#111214] px-2.5 text-[12px] text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
            >
              {videoAssets.map((a) => (
                <option key={a.id} value={a.id}>
                  {getMediaFileName(a.path)} · {formatDurationUs(a.durationUs)}
                </option>
              ))}
            </select>
          </label>

          {plans.length > 0 && (
            <label className="min-w-[200px] flex-[1.3] space-y-1 text-[10.5px] text-[#A3A8B3]">
              <span>Saved Plan ({plans.length})</span>
              <div className="flex items-center gap-1">
                <select
                  aria-label="Select saved edit plan"
                  value={selectedEntry?.plan.planId ?? ''}
                  onChange={(e) => setSelectedPlanId(e.target.value)}
                  className="h-8 min-w-0 flex-1 rounded-md border border-white/[0.09] bg-[#111214] px-2.5 text-[12px] text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
                >
                  {plans.map((entry) => (
                    <option key={entry.plan.planId} value={entry.plan.planId}>
                      {entry.plan.planTitle} ({entry.plan.decisions.length} clips)
                      {entry.stale ? ' — Outdated' : ''}
                    </option>
                  ))}
                </select>
                {selectedEntry && (
                  <button
                    type="button"
                    onClick={() => void handleDeletePlan(selectedEntry.plan.planId)}
                    title="Delete selected plan"
                    aria-label="Delete selected plan"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#111214] text-[#787E8A] hover:border-red-500/35 hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </label>
          )}

          {isGenerating ? (
            <Button variant="danger" size="md" onClick={() => void handleCancelGenerate()}>
              <XCircle className="h-3.5 w-3.5" />
              Cancel
            </Button>
          ) : (
            <Button
              variant={selectedEntry ? 'secondary' : 'primary'}
              size="md"
              onClick={() => void handleGenerate()}
              disabled={!selectedAsset}
              title="Generate a new AI edit plan from analyzed video metadata"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {selectedEntry ? 'New Plan' : 'Generate Edit'}
            </Button>
          )}
        </div>

        {/* Collapsible Style / Instructions Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowGeneratorOptions((o) => !o)}
            className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#787E8A] hover:text-[#dce3ef]"
          >
            {showGeneratorOptions ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            Style &amp; instructions
          </button>

          {readiness && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <Badge tone={readiness.visual === 'ready' ? 'success' : 'neutral'} title="Scene detection">
                Scenes {readiness.sceneCount}
              </Badge>
              <Badge tone={readiness.speech === 'ready' ? 'success' : 'neutral'} title="Transcript">
                Speech {readiness.transcriptSegmentCount}
              </Badge>
              <Badge tone={readiness.audio === 'ready' ? 'success' : 'neutral'} title="Silence/audio">
                Audio {readiness.silenceIntervalCount}
              </Badge>
            </div>
          )}
        </div>

        {showGeneratorOptions && (
          <div className="grid grid-cols-1 gap-2 border-t border-white/[0.06] pt-2.5 sm:grid-cols-3">
            <label className="space-y-1 text-[10.5px] text-[#A3A8B3]">
              <span>Style</span>
              <select
                aria-label="Editing objective"
                value={objective}
                onChange={(e) => setObjective(e.target.value as EditingObjective)}
                className="h-8 w-full rounded-md border border-white/[0.09] bg-[#111214] px-2 text-[11.5px] text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
              >
                {EDITING_OBJECTIVES.map((id) => (
                  <option key={id} value={id}>
                    {EDITING_OBJECTIVE_LABELS[id]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-[10.5px] text-[#A3A8B3] sm:col-span-2">
              <span>Instructions (optional)</span>
              <input
                type="text"
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                placeholder="e.g. Fast-paced 2-minute highlight with strong opening"
                className="h-8 w-full rounded-md border border-white/[0.09] bg-[#111214] px-2.5 text-[11.5px] text-[#F4F5F6] placeholder-[#525c6e] focus:border-[#C4F135] focus:outline-none"
              />
            </label>
          </div>
        )}

        {isGenerating && (
          <div className="flex items-center gap-2 rounded-md bg-[#C4F135]/12 px-3 py-1.5 text-[11.5px] text-[#b7caff]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Creating edit plan with {primaryProvider.toUpperCase()}…
          </div>
        )}
      </div>

      {/* Selected Plan — Sticky Preview & Apply Action Card */}
      {selectedEntry && (
        <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#17181C] p-3.5">
          {selectedEntry.stale && (
            <div className="flex items-center gap-2 rounded-md border border-amber-500/28 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>Source media changed. Generate a new plan to continue.</span>
            </div>
          )}

          {/* Top Action Row: Plan Title + Placement + Primary CTA (ALWAYS above fold!) */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-[14px] font-semibold text-[#F4F5F6]">
                  {selectedEntry.plan.planTitle}
                </h3>
                {activeDraft && (
                  <Badge tone={draftAlreadyApplied ? 'success' : 'accent'}>
                    {draftAlreadyApplied ? 'Applied' : 'Ready to Apply'}
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums text-[#A3A8B3]">
                <span>
                  {activeDraft ? activeDraft.summary.proposedClipCount : selectedEntry.plan.decisions.length}{' '}
                  clips
                </span>
                <span>
                  {formatTimelineTimecode(
                    activeDraft
                      ? activeDraft.summary.estimatedOutputDurationUs
                      : selectedEntry.plan.estimatedOutputDurationUs
                  )}
                </span>
                {activeDraft && (
                  <span className="text-[#D9FA7A]">
                    Starts {formatTimelineTimecode(activeDraft.proposedClips[0]?.timelineStartUs ?? 0)}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {/* Target Track */}
              <select
                aria-label="Target video track for draft"
                value={targetVideoTrackId}
                onChange={(e) => {
                  setTargetVideoTrackId(e.target.value)
                  setActiveDraft(null)
                  setConfirmingApply(false)
                }}
                disabled={isCompilingDraft || isApplyingDraft}
                className="h-8 rounded-md border border-white/[0.09] bg-[#111214] px-2 text-[11.5px] text-[#F4F5F6] focus:border-[#C4F135] focus:outline-none"
              >
                {videoTracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>

              {/* Segmented Placement Mode */}
              <div className="inline-flex h-8 items-center rounded-md border border-white/[0.09] bg-[#111214] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setPlacementMode('replace_asset_clips')
                    setActiveDraft(null)
                    setConfirmingApply(false)
                  }}
                  title="Replace this video's clips on the track starting at 00:00:00"
                  className={`h-full rounded-[4px] px-2 font-medium transition-colors ${
                    placementMode === 'replace_asset_clips'
                      ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                      : 'text-[#787E8A] hover:text-[#dce3ef]'
                  }`}
                >
                  Replace
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlacementMode('append')
                    setActiveDraft(null)
                    setConfirmingApply(false)
                  }}
                  title="Append after existing clips on the track"
                  className={`h-full rounded-[4px] px-2 font-medium transition-colors ${
                    placementMode === 'append'
                      ? 'bg-[#C4F135]/25 text-[#F4F5F6]'
                      : 'text-[#787E8A] hover:text-[#dce3ef]'
                  }`}
                >
                  Append
                </button>
              </div>

              {!activeDraft ? (
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void handlePreviewEdit()}
                  disabled={selectedEntry.stale || isCompilingDraft || !targetVideoTrackId}
                >
                  {isCompilingDraft ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Scissors className="h-3.5 w-3.5" />
                  )}
                  Preview Edit
                </Button>
              ) : draftAlreadyApplied ? (
                <Button variant="primary" size="md" onClick={onJumpAndClose}>
                  <Play className="h-3.5 w-3.5" />
                  Open Timeline
                </Button>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={() => {
                      setActiveDraft(null)
                      setConfirmingApply(false)
                    }}
                    disabled={isApplyingDraft}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    onClick={() => setConfirmingApply(true)}
                    disabled={isApplyingDraft}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Apply to Timeline
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Concise Append Collision Notice */}
          {placementMode === 'append' &&
            appendStartUs > 0 &&
            existingSameAssetCount > 0 &&
            !activeDraft && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/24 bg-amber-500/[0.07] px-3 py-1.5 text-[11px] text-amber-100">
                <span>
                  {targetTrackName} already has {existingSameAssetCount} clip
                  {existingSameAssetCount === 1 ? '' : 's'} ending at{' '}
                  <span className="font-mono text-amber-200">
                    {formatTimelineTimecode(appendStartUs)}
                  </span>
                  .
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPlacementMode('replace_asset_clips')
                    void handlePreviewEdit('replace_asset_clips')
                  }}
                  className="rounded border border-amber-400/35 bg-amber-500/18 px-2 py-0.5 text-[10.5px] font-medium text-amber-100 hover:bg-amber-500/28"
                >
                  Replace at 00:00
                </button>
              </div>
            )}

          {/* One-Step Inline Confirmation Bar */}
          {confirmingApply && activeDraft && !draftAlreadyApplied && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#C4F135]/45 bg-[#C4F135]/12 px-3 py-2 text-[11.5px] text-[#dce6ff]">
              <span>
                Apply <strong>{activeDraft.summary.proposedClipCount} clips</strong> to{' '}
                <strong>{targetTrackName}</strong>? Undo anytime with{' '}
                <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px]">Ctrl+Z</kbd>.
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmingApply(false)}
                  disabled={isApplyingDraft}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleApplyEdit()}
                  disabled={isApplyingDraft}
                >
                  {isApplyingDraft ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Confirm
                </Button>
              </div>
            </div>
          )}

          {/* Visual Proportional Sequence Strip (when Preview ready) */}
          {activeDraft && totalSequenceUs > 0 && (
            <div className="space-y-2 border-t border-white/[0.06] pt-3">
              <div className="flex h-7 w-full overflow-hidden rounded-md border border-white/[0.08] bg-[#06070a]">
                {activeDraft.proposedClips.map((clip, i) => {
                  const pct = Math.max(2, (clip.durationUs / totalSequenceUs) * 100)
                  return (
                    <button
                      key={clip.clipId}
                      type="button"
                      onClick={() => handleJumpToSource(clip.assetId, clip.sourceStartUs)}
                      style={{ width: `${pct}%` }}
                      title={`#${i + 1} ${clip.operation} · ${formatDurationUs(clip.durationUs)} — ${clip.explanation}`}
                      className={`flex h-full items-center justify-center border-r border-[#06070a]/70 text-[9.5px] font-bold text-white transition-colors last:border-r-0 ${segmentBarColor(clip.operation)}`}
                    >
                      {pct >= 7 ? `#${i + 1}` : ''}
                    </button>
                  )
                })}
              </div>

              {/* Visual Storyboard Card Grid (Real FFmpeg extracted frames!) */}
              <div className="grid max-h-[300px] grid-cols-2 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-3">
                {activeDraft.proposedClips.map((clip, i) => (
                  <StoryboardCard
                    key={clip.clipId}
                    index={i}
                    operation={clip.operation}
                    assetId={clip.assetId}
                    filePath={selectedAsset?.path}
                    sourceStartUs={clip.sourceStartUs}
                    sourceEndUs={clip.sourceEndUs}
                    timelineStartUs={clip.timelineStartUs}
                    timelineEndUs={clip.timelineEndUs}
                    durationUs={clip.durationUs}
                    explanation={clip.explanation}
                    onPreviewSource={() => handleJumpToSource(clip.assetId, clip.sourceStartUs)}
                  />
                ))}
              </div>

              {/* Optional Collapsible Notes (Warnings / Removed / Audio Review) */}
              {hasNotes && (
                <div className="border-t border-white/[0.06] pt-2">
                  <button
                    type="button"
                    onClick={() => setShowNotes((n) => !n)}
                    className="flex items-center gap-1 text-[10.5px] font-medium text-[#A3A8B3] hover:text-[#dce3ef]"
                  >
                    {showNotes ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    Notes ({activeDraft.warnings.length + activeDraft.removedIntervals.length + activeDraft.reviewAnnotations.length})
                  </button>
                  {showNotes && (
                    <div className="mt-2 space-y-1.5 text-[11px]">
                      {activeDraft.warnings.map((w, idx) => (
                        <div key={`w-${idx}`} className="flex items-start gap-1.5 rounded bg-amber-500/[0.08] px-2.5 py-1.5 text-amber-200/90">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{w}</span>
                        </div>
                      ))}
                      {activeDraft.removedIntervals.map((rem) => (
                        <div key={rem.decisionId} className="flex items-center justify-between gap-2 rounded bg-white/[0.03] px-2.5 py-1 text-[#A3A8B3]">
                          <span className="font-mono text-[10px]">
                            Removed {formatTimelineTimecode(rem.startUs)}→{formatTimelineTimecode(rem.endUs)}
                          </span>
                          <span className="truncate text-[10.5px]">{rem.explanation}</span>
                        </div>
                      ))}
                      {activeDraft.reviewAnnotations.map((ann) => (
                        <div key={ann.annotationId} className="flex items-start gap-1.5 rounded bg-white/[0.03] px-2.5 py-1 text-[#A3A8B3]">
                          <Volume2 className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
                          <span>
                            {formatTimelineTimecode(ann.startUs)}: {ann.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Before Preview: Visual Storyboard of Plan Decisions */}
          {!activeDraft && (
            <div className="grid max-h-[300px] grid-cols-2 gap-2.5 overflow-y-auto border-t border-white/[0.06] pt-3 sm:grid-cols-3">
              {selectedEntry.plan.decisions.map((d, i) => (
                <StoryboardCard
                  key={d.decisionId}
                  index={i}
                  operation={d.operation}
                  assetId={d.assetId}
                  filePath={selectedAsset?.path}
                  sourceStartUs={d.startUs}
                  sourceEndUs={d.endUs}
                  durationUs={Math.max(1, d.endUs - d.startUs)}
                  explanation={d.explanation}
                  onPreviewSource={() => handleJumpToSource(d.assetId, d.startUs)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {!selectedEntry && !isGenerating && (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.09] bg-[#17181C] px-6 py-10 text-center">
          <Sparkles className="h-5 w-5 text-[#C4F135]" />
          <p className="text-[12.5px] font-medium text-[#dce3ef]">No edit plans yet</p>
          <p className="text-[11px] text-[#787E8A]">Click Generate Edit to create your first sequence.</p>
        </div>
      )}
    </div>
  )
}
