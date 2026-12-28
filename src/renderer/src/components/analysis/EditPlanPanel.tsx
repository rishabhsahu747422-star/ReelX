import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HardDrive,
  Layers,
  Loader2,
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
import { formatTimelineTimecode } from '@shared/timeline'
import { applyTimelineDraft, hasDraftBeenApplied } from '../../lib/autoEditActions'
import { bridge } from '../../lib/bridge'
import { useMediaStore } from '../../store/mediaStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface EditPlanPanelProps {
  project: Project | null
  initialAssetId: string
  refreshToken: number
  onJumpAndClose: () => void
}

function readinessTone(state: 'ready' | 'missing' | 'stale'): 'success' | 'warning' | 'neutral' {
  if (state === 'ready') return 'success'
  if (state === 'stale') return 'warning'
  return 'neutral'
}

function operationTone(op: EditPlanOperation): 'success' | 'warning' | 'accent' | 'neutral' {
  if (op === 'HIGHLIGHT' || op === 'OPENING' || op === 'ENDING' || op === 'KEEP') return 'success'
  if (op === 'REMOVE' || op === 'AUDIO_REVIEW') return 'warning'
  if (op === 'TRIM' || op === 'REORDER') return 'accent'
  return 'neutral'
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
  const [draftSuccess, setDraftSuccess] = useState<string | null>(null)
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
    setDraftSuccess(null)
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
      setError(err instanceof Error ? err.message : 'Unable to load edit plan state.')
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

  const uncertainMap = useMemo(() => {
    const map = new Map<string, string>()
    if (selectedEntry) {
      for (const u of selectedEntry.plan.uncertainDecisions) {
        map.set(u.decisionId, u.reason)
      }
    }
    return map
  }, [selectedEntry])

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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Edit plan generation failed.')
    } finally {
      activeRequestIdRef.current = null
      setIsGenerating(false)
    }
  }

  const handleCancel = async (): Promise<void> => {
    const reqId = activeRequestIdRef.current
    if (!reqId) return
    try {
      await bridge.ai.cancelEditPlan({ requestId: reqId })
    } catch {
      // Ignored; generate promise will settle.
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

  const handleJumpToTime = (assetId: string, startUs: number): void => {
    useTimelineStore.getState().clearClipSelection()
    useTimelineStore.getState().setPreviewMode('source')
    useMediaStore.getState().selectAsset(assetId)
    useMediaStore.getState().requestPreviewSeek(assetId, startUs)
    onJumpAndClose()
  }

  const handleCompileDraft = async (): Promise<void> => {
    if (!project || !selectedAsset || !selectedEntry || !targetVideoTrackId) return
    setIsCompilingDraft(true)
    setDraftError(null)
    setDraftSuccess(null)
    setConfirmingApply(false)
    try {
      const res = await bridge.ai.compileTimelineDraft({
        planId: selectedEntry.plan.planId,
        project,
        assetId: selectedAsset.id,
        filePath: selectedAsset.path,
        targetVideoTrackId,
        placementMode
      })
      if (!res.ok) {
        setActiveDraft(null)
        setDraftError(res.error.message)
        return
      }
      setActiveDraft(res.data)
    } catch (err) {
      setActiveDraft(null)
      setDraftError(err instanceof Error ? err.message : 'Failed to compile timeline draft.')
    } finally {
      setIsCompilingDraft(false)
    }
  }

  const handleDiscardDraft = (): void => {
    setActiveDraft(null)
    setConfirmingApply(false)
    setDraftError(null)
    setDraftSuccess(null)
  }

  const handleConfirmApplyDraft = async (): Promise<void> => {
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
      setConfirmingApply(false)
      setDraftSuccess(
        `Applied ${res.appliedClipCount} clip${res.appliedClipCount === 1 ? '' : 's'} to the timeline (1 undo step — press Ctrl+Z to revert). Save the project to persist changes.`
      )
    } catch (err) {
      setConfirmingApply(false)
      setDraftError(err instanceof Error ? err.message : 'Failed to apply timeline draft.')
    } finally {
      setIsApplyingDraft(false)
    }
  }

  const draftAlreadyApplied =
    activeDraft !== null && hasDraftBeenApplied(activeDraft.projectId, activeDraft.draftId)
  const targetTrackName =
    videoTracks.find((t) => t.id === (activeDraft?.targetVideoTrackId ?? targetVideoTrackId))?.name ??
    'Video Track'

  const primaryProvider = aiSettings?.primaryProvider ?? 'ollama'
  const primaryModel =
    primaryProvider === 'groq' ? aiSettings?.groqModel || '(unconfigured)' : aiSettings?.ollamaModel || '(unconfigured)'

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Generator Controls */}
      <div className="space-y-3 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#eef1f6]">
            <Sparkles className="h-4 w-4 text-[#6384f5]" />
            Structured AI Edit Plan (Proposal Only)
          </div>
          <div className="flex items-center gap-2">
            <Badge tone="neutral" className="text-[10px]">
              {primaryProvider === 'groq' ? <Cloud className="h-3 w-3" /> : <HardDrive className="h-3 w-3" />}
              {primaryProvider.toUpperCase()} · {primaryModel}
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void loadContextAndPlans()}
              disabled={isLoading || isGenerating}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        {!project || videoAssets.length === 0 ? (
          <p className="text-[12px] text-[#7c8698]">
            Import a video asset into the active project to generate an AI edit plan.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="space-y-1 text-[11px] text-[#98a2b3]">
                <span>Video Asset</span>
                <select
                  aria-label="Video asset for edit plan"
                  value={targetAssetId}
                  onChange={(e) => setTargetAssetId(e.target.value)}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                >
                  {videoAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {getMediaFileName(a.path)} · {formatDurationUs(a.durationUs)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-[11px] text-[#98a2b3]">
                <span>Editing Objective</span>
                <select
                  aria-label="Editing objective"
                  value={objective}
                  onChange={(e) => setObjective(e.target.value as EditingObjective)}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                >
                  {EDITING_OBJECTIVES.map((id) => (
                    <option key={id} value={id}>
                      {EDITING_OBJECTIVE_LABELS[id]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1 text-[11px] text-[#98a2b3]">
              <span>Custom Creative Instructions (Optional)</span>
              <textarea
                rows={2}
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                placeholder="e.g. Keep the opening heist dialogue intact and target a 3-minute punchy highlight."
                className="w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 py-1.5 text-[12px] text-[#eef1f6] placeholder-[#586274] focus:border-[#6384f5] focus:outline-none"
              />
            </label>

            {/* Analysis Readiness Badges */}
            {readiness && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-[#7c8698]">Analysis readiness:</span>
                <Badge tone={readinessTone(readiness.visual)} className="text-[10px]">
                  Visual: {readiness.visual} ({readiness.sceneCount} scenes)
                </Badge>
                <Badge tone={readinessTone(readiness.speech)} className="text-[10px]">
                  Speech: {readiness.speech} ({readiness.transcriptSegmentCount} segs)
                </Badge>
                <Badge tone={readinessTone(readiness.audio)} className="text-[10px]">
                  Audio: {readiness.audio} ({readiness.silenceIntervalCount} pauses)
                </Badge>
              </div>
            )}

            {/* Privacy disclosure */}
            <p className="text-[11px] text-[#7c8698]">
              {primaryProvider === 'groq'
                ? 'Disclosure: Using Groq sends bounded textual analysis metadata & transcript excerpts (never video or audio files) to Groq cloud servers.'
                : 'Local mode: Requests to a local Ollama endpoint stay on this machine. No media files or transcripts leave your device.'}
            </p>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-[#6e788a]">
                Plans are validated proposals only — timeline and media are never modified automatically.
              </span>
              {isGenerating ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCancel()}
                  className="border-red-500/40 bg-red-500/15 text-red-100 hover:bg-red-500/25"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Cancel
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleGenerate()}
                  disabled={!selectedAsset}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Generate Plan
                </Button>
              )}
            </div>

            {isGenerating && (
              <div className="flex items-center gap-2 rounded-md border border-[#6384f5]/30 bg-[#6384f5]/[0.08] px-3 py-2 text-[11.5px] text-[#b3c4ff]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Generating and validating structured JSON edit plan via {primaryProvider.toUpperCase()}…
              </div>
            )}
          </>
        )}
      </div>

      {/* Plan History Selector */}
      {plans.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c96a7]">
              Saved Plans ({plans.length})
            </span>
            <select
              aria-label="Select saved edit plan"
              value={selectedEntry?.plan.planId ?? ''}
              onChange={(e) => setSelectedPlanId(e.target.value)}
              className="h-7 rounded-md border border-white/[0.1] bg-[#090b0f] px-2 text-[11.5px] text-[#eef1f6]"
            >
              {plans.map((entry) => (
                <option key={entry.plan.planId} value={entry.plan.planId}>
                  {entry.plan.planTitle} ({entry.plan.provider}/{entry.plan.model})
                  {entry.stale ? ' [Stale]' : ''}
                </option>
              ))}
            </select>
          </div>
          {selectedEntry && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleDeletePlan(selectedEntry.plan.planId)}
              className="text-[#8c96a7] hover:text-red-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Plan
            </Button>
          )}
        </div>
      )}

      {/* Selected Plan Inspection */}
      {selectedEntry && (
        <div className="space-y-3">
          {selectedEntry.stale && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{selectedEntry.staleReason}</span>
            </div>
          )}

          <div className="space-y-2 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[#f4f6fa]">
                {selectedEntry.plan.planTitle}
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="success" className="text-[10px]">
                  <CheckCircle2 className="h-3 w-3" />
                  Schema v{selectedEntry.plan.schemaVersion} Valid
                </Badge>
                <Badge tone="neutral" className="text-[10px]">
                  {selectedEntry.plan.provider} · {selectedEntry.plan.model}
                </Badge>
                {selectedEntry.plan.fallbackUsed && (
                  <Badge tone="warning" className="text-[10px]">
                    Fallback from {selectedEntry.plan.fallbackFrom}
                  </Badge>
                )}
              </div>
            </div>

            <p className="text-[12px] text-[#cfd6e3] leading-relaxed">
              {selectedEntry.plan.editorialSummary}
            </p>
            <p className="text-[11px] text-[#8c96a7]">
              Direction: {selectedEntry.plan.creativeDirection}
            </p>

            <div className="flex flex-wrap gap-4 border-t border-white/[0.06] pt-2 font-mono text-[11px] text-[#98a2b3]">
              <span>Decisions: {selectedEntry.plan.decisions.length}</span>
              <span>
                Est. Output: {formatTimelineTimecode(selectedEntry.plan.estimatedOutputDurationUs)} /{' '}
                {formatTimelineTimecode(selectedEntry.plan.sourceDurationUs)}
              </span>
              <span>
                Context: V={selectedEntry.plan.analysisUsed.visual} · S={selectedEntry.plan.analysisUsed.speech} · A={selectedEntry.plan.analysisUsed.audio}
              </span>
            </div>
          </div>

          {/* M16 Deterministic AI Auto Edit — Compile & Preview Draft */}
          <div className="space-y-3 rounded-lg border border-[#6384f5]/25 bg-[#0c0e13] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#eef1f6]">
                <Layers className="h-4 w-4 text-[#6384f5]" />
                AI Auto Edit — Timeline Draft Compiler
              </div>
              <Badge tone="neutral" className="text-[10px]">
                Deterministic · No AI Call
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="space-y-1 text-[11px] text-[#98a2b3]">
                <span>Target Video Track</span>
                <select
                  aria-label="Target video track for draft"
                  value={targetVideoTrackId}
                  onChange={(e) => {
                    setTargetVideoTrackId(e.target.value)
                    setActiveDraft(null)
                    setConfirmingApply(false)
                  }}
                  disabled={isCompilingDraft || isApplyingDraft || videoTracks.length === 0}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                >
                  {videoTracks.length === 0 ? (
                    <option value="">No video tracks available</option>
                  ) : (
                    videoTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.clips.length} clip{t.clips.length === 1 ? '' : 's'})
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="space-y-1 text-[11px] text-[#98a2b3]">
                <span>Placement Mode</span>
                <select
                  aria-label="Draft placement mode"
                  value={placementMode}
                  onChange={(e) => {
                    setPlacementMode(e.target.value as DraftPlacementMode)
                    setActiveDraft(null)
                    setConfirmingApply(false)
                  }}
                  disabled={isCompilingDraft || isApplyingDraft}
                  className="h-8 w-full rounded-md border border-white/[0.1] bg-[#090b0f] px-2.5 text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
                >
                  <option value="append">Append after existing clips (safe)</option>
                  <option value="replace_asset_clips">Replace this asset&apos;s clips on track</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[#7c8698]">
                Compiles an inspectable preview draft. Timeline is only modified after you explicitly confirm.
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleCompileDraft()}
                disabled={
                  selectedEntry.stale ||
                  isCompilingDraft ||
                  isApplyingDraft ||
                  !targetVideoTrackId
                }
              >
                {isCompilingDraft ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Scissors className="h-3.5 w-3.5" />
                )}
                {isCompilingDraft ? 'Compiling…' : 'Compile Timeline Draft'}
              </Button>
            </div>

            {draftError && (
              <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                <span>{draftError}</span>
              </div>
            )}

            {draftSuccess && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11.5px] text-emerald-100">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>{draftSuccess}</span>
                </div>
                <Button variant="ghost" size="sm" onClick={onJumpAndClose}>
                  View Timeline
                </Button>
              </div>
            )}

            {/* Draft Preview Card */}
            {activeDraft && (
              <div className="space-y-3 border-t border-white/[0.07] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={draftAlreadyApplied ? 'success' : 'accent'} className="text-[10px]">
                      {draftAlreadyApplied ? 'Applied to Timeline' : 'Draft Preview (Not Applied)'}
                    </Badge>
                    <span className="font-mono text-[10.5px] text-[#8c96a7]">
                      {activeDraft.draftId} · Target: {targetTrackName} ·{' '}
                      {activeDraft.placementMode === 'append' ? 'Append' : 'Replace asset clips'}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleDiscardDraft}
                    disabled={isApplyingDraft}
                  >
                    Discard Draft
                  </Button>
                </div>

                {/* Summary Metrics */}
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[10.5px] text-[#cfd6e3] sm:grid-cols-4">
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Clips: <strong className="text-white">{activeDraft.summary.proposedClipCount}</strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Kept/Trim:{' '}
                    <strong className="text-emerald-300">
                      {activeDraft.summary.keptCount}/{activeDraft.summary.trimmedCount}
                    </strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Removed:{' '}
                    <strong className="text-amber-300">{activeDraft.summary.removedCount}</strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Output:{' '}
                    <strong className="text-[#9fb3ff]">
                      {formatTimelineTimecode(activeDraft.summary.estimatedOutputDurationUs)}
                    </strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Highlight:{' '}
                    <strong className="text-emerald-300">{activeDraft.summary.highlightedCount}</strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Reordered:{' '}
                    <strong className="text-[#9fb3ff]">{activeDraft.summary.reorderedCount}</strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Audio Review:{' '}
                    <strong className="text-amber-300">{activeDraft.summary.audioReviewCount}</strong>
                  </div>
                  <div className="rounded border border-white/[0.06] bg-[#090b0f] px-2 py-1.5">
                    Preserved:{' '}
                    <strong className="text-white">
                      {activeDraft.summary.preservedUnrelatedClipCount}
                    </strong>
                  </div>
                </div>

                {/* Draft Warnings */}
                {activeDraft.warnings.length > 0 && (
                  <div className="space-y-1 rounded border border-amber-500/20 bg-amber-500/[0.06] p-2.5 text-[11px] text-amber-100/90">
                    <div className="font-semibold text-amber-300">
                      Compiler Warnings ({activeDraft.warnings.length})
                    </div>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {activeDraft.warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Proposed Clips */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c96a7]">
                    Proposed Timeline Sequence ({activeDraft.proposedClips.length})
                  </div>
                  <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                    {activeDraft.proposedClips.map((clip, idx) => (
                      <div
                        key={clip.clipId}
                        className="rounded border border-white/[0.06] bg-[#090b0f] px-2.5 py-2 text-[11px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] text-[#6e788a]">#{idx + 1}</span>
                            <Badge tone={operationTone(clip.operation)} className="text-[9.5px]">
                              {clip.operation}
                            </Badge>
                            {clip.highlighted && (
                              <Badge tone="success" className="text-[9.5px]">
                                Highlight
                              </Badge>
                            )}
                            {clip.reordered && (
                              <Badge tone="accent" className="text-[9.5px]">
                                Reordered
                              </Badge>
                            )}
                            <span className="font-mono text-[#dce2ec]">
                              Src {formatTimelineTimecode(clip.sourceStartUs)}→
                              {formatTimelineTimecode(clip.sourceEndUs)}
                            </span>
                            <span className="text-[#6e788a]">⇒</span>
                            <span className="font-mono text-[#9fb3ff]">
                              TL {formatTimelineTimecode(clip.timelineStartUs)}→
                              {formatTimelineTimecode(clip.timelineEndUs)}
                            </span>
                            <span className="font-mono text-[10px] text-[#7c8698]">
                              ({formatDurationUs(clip.durationUs)})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleJumpToTime(clip.assetId, clip.sourceStartUs)}
                            className="rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] text-[#9fb3ff] hover:border-[#6384f5]/50 hover:bg-[#6384f5]/15"
                          >
                            Seek
                          </button>
                        </div>
                        <p className="mt-1 text-[#b7c0cf]">{clip.explanation}</p>
                        <p className="font-mono text-[9.5px] text-[#5e6879]">
                          Clip {clip.clipId} · Decision {clip.decisionId}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Removed Intervals */}
                {activeDraft.removedIntervals.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c96a7]">
                      Excluded Intervals ({activeDraft.removedIntervals.length})
                    </div>
                    <div className="space-y-1">
                      {activeDraft.removedIntervals.map((rem) => (
                        <div
                          key={rem.decisionId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/15 bg-amber-500/[0.04] px-2.5 py-1.5 text-[11px] text-amber-100/90"
                        >
                          <span className="font-mono">
                            REMOVE {formatTimelineTimecode(rem.startUs)}→
                            {formatTimelineTimecode(rem.endUs)} ({formatDurationUs(rem.durationUs)})
                          </span>
                          <span className="text-[10.5px] text-amber-200/80">{rem.explanation}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Audio Review & Annotations */}
                {activeDraft.reviewAnnotations.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c96a7]">
                      Review Annotations ({activeDraft.reviewAnnotations.length})
                    </div>
                    <div className="space-y-1">
                      {activeDraft.reviewAnnotations.map((ann) => (
                        <div
                          key={ann.annotationId}
                          className="flex items-start gap-2 rounded border border-white/[0.06] bg-[#090b0f] px-2.5 py-1.5 text-[11px] text-[#cfd6e3]"
                        >
                          {ann.kind === 'audio_review' ? (
                            <Volume2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9fb3ff]" />
                          )}
                          <div>
                            <span className="font-mono text-[10px] uppercase text-[#98a2b3]">
                              {ann.kind === 'audio_review'
                                ? 'Audio Review (No Audio Modified)'
                                : ann.kind}{' '}
                              · {formatTimelineTimecode(ann.startUs)}→
                              {formatTimelineTimecode(ann.endUs)}:
                            </span>{' '}
                            <span>{ann.message}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Explicit User Confirmation Gate */}
                <div className="border-t border-white/[0.07] pt-3">
                  {draftAlreadyApplied ? (
                    <div className="flex items-center justify-between gap-2 text-[11.5px] text-emerald-300">
                      <span>This draft has already been applied. Press Ctrl+Z to undo.</span>
                      <Button variant="secondary" size="sm" onClick={onJumpAndClose}>
                        View Timeline
                      </Button>
                    </div>
                  ) : confirmingApply ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#6384f5]/40 bg-[#6384f5]/[0.1] px-3 py-2.5">
                      <span className="text-[11.5px] text-[#dce5ff]">
                        Confirm applying <strong>{activeDraft.summary.proposedClipCount}</strong>{' '}
                        clip{activeDraft.summary.proposedClipCount === 1 ? '' : 's'} to{' '}
                        <strong>{targetTrackName}</strong>? Undoable in one step with{' '}
                        <kbd className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10px]">
                          Ctrl+Z
                        </kbd>
                        .
                      </span>
                      <div className="flex items-center gap-2">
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
                          onClick={() => void handleConfirmApplyDraft()}
                          disabled={isApplyingDraft}
                        >
                          {isApplyingDraft ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          Confirm &amp; Apply
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[#7c8698]">
                        Nothing has been modified yet. Source media and saved edit plans stay unchanged.
                      </span>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => setConfirmingApply(true)}
                        disabled={isApplyingDraft}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Apply Draft to Timeline
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Warnings */}
          {selectedEntry.plan.warnings.length > 0 && (
            <div className="space-y-1 rounded-lg border border-amber-500/20 bg-amber-500/[0.06] p-3">
              <h4 className="text-[11px] font-semibold uppercase tracking-[0.05em] text-amber-300">
                Warnings ({selectedEntry.plan.warnings.length})
              </h4>
              <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-amber-100/90">
                {selectedEntry.plan.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Ordered Decisions */}
          <div className="space-y-2">
            <h4 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8c96a7]">
              Editorial Decisions ({selectedEntry.plan.decisions.length})
            </h4>
            <div className="space-y-2">
              {selectedEntry.plan.decisions.map((d) => {
                const uncertainReason = uncertainMap.get(d.decisionId)
                return (
                  <div
                    key={d.decisionId}
                    className="space-y-1.5 rounded-lg border border-white/[0.07] bg-[#0c0e13] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={operationTone(d.operation)} className="text-[10px]">
                          {d.operation}
                        </Badge>
                        <span className="font-mono text-[11px] text-[#dce2ec]">
                          {formatTimelineTimecode(d.startUs)} → {formatTimelineTimecode(d.endUs)}
                        </span>
                        <span className="font-mono text-[10px] text-[#7c8698]">
                          ({d.decisionId})
                        </span>
                        <Badge tone="neutral" className="text-[9.5px] capitalize">
                          {d.priority}
                        </Badge>
                        {d.optional && (
                          <Badge tone="neutral" className="text-[9.5px]">
                            Optional
                          </Badge>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10.5px] text-[#98a2b3]">
                          Conf: {Math.round(d.confidence * 100)}%
                        </span>
                        <button
                          type="button"
                          onClick={() => handleJumpToTime(d.assetId, d.startUs)}
                          className="rounded border border-white/[0.1] px-2 py-0.5 text-[10.5px] text-[#9fb3ff] transition-colors hover:border-[#6384f5]/50 hover:bg-[#6384f5]/15"
                        >
                          Seek Preview
                        </button>
                      </div>
                    </div>

                    <p className="text-[12px] text-[#cfd6e3]">{d.explanation}</p>

                    {d.sceneIds.length > 0 && (
                      <p className="font-mono text-[10px] text-[#7c8698]">
                        Scenes: {d.sceneIds.join(', ')}
                      </p>
                    )}

                    {d.evidence.length > 0 && (
                      <ul className="space-y-0.5 border-l-2 border-white/[0.1] pl-2.5 text-[11px] text-[#8c96a7]">
                        {d.evidence.map((ev, idx) => (
                          <li key={idx}>{ev}</li>
                        ))}
                      </ul>
                    )}

                    {uncertainReason && (
                      <p className="rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
                        Needs review: {uncertainReason}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {!selectedEntry && !isGenerating && videoAssets.length > 0 && (
        <div className="rounded-lg border border-white/[0.06] bg-[#0c0e13] px-4 py-6 text-center text-[11.5px] text-[#6e788a]">
          No edit plans generated for this asset yet. Choose an objective and click <strong>Generate Plan</strong>.
        </div>
      )}
    </div>
  )
}
