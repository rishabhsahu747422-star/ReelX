import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Diamond,
  Eye,
  EyeOff,
  Link2,
  Plus,
  RotateCcw,
  Scissors,
  Sliders,
  Trash2,
  Volume2
} from 'lucide-react'
import type { MediaAsset, TimelineClip, Track } from '@shared/project'
import {
  INTERPOLATION_CURVES,
  formatGainAsDb,
  getEditingToolDescriptor,
  listEditingToolsForMediaType,
  type ClipEffectInstance,
  type EditingToolParamSpec,
  type InterpolationCurve,
  type ToolPreset
} from '@shared/editingTools'
import { getMediaFileName } from '@shared/media'
import {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  formatTimelineTimecode,
  getClipTimelineDurationUs,
  isAssetCompatibleWithTrack
} from '@shared/timeline'
import { bridge } from '../../lib/bridge'
import { editingToolsActions } from '../../lib/editingToolsActions'
import { useProjectStore } from '../../store/projectStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface ClipInspectorPanelProps {
  clip: TimelineClip
  track: Track
  tracks: readonly Track[]
  asset: MediaAsset | undefined
  isMissing: boolean
  onUpdateClip: (
    patch: Partial<Pick<TimelineClip, 'timelineStartUs' | 'sourceStartUs' | 'sourceEndUs' | 'playbackRate'>>
  ) => void
  onMoveToTrack: (targetTrackId: string) => void
  onRelinkAsset?: (asset: MediaAsset) => void
  onSplit: () => void
  onDelete: () => void
  onClearSelection: () => void
}

function usToSecondsInput(us: number): string {
  return (us / 1_000_000).toFixed(3)
}

function formatParamValue(spec: EditingToolParamSpec, value: number): string {
  if (spec.key === 'gainLinear') {
    return `${value.toFixed(2)}× (${formatGainAsDb(value)})`
  }
  if (spec.unit === 'seconds') {
    return `${(value / 1_000_000).toFixed(2)}s`
  }
  return value.toFixed(2)
}

function EffectCard({
  clipId,
  clipTimelineStartUs,
  effect,
  index,
  total,
  timelineDurationUs,
  presets,
  onSavePreset,
  onDeletePreset
}: {
  clipId: string
  clipTimelineStartUs: number
  effect: ClipEffectInstance
  index: number
  total: number
  timelineDurationUs: number
  presets: readonly ToolPreset[]
  onSavePreset: (effect: ClipEffectInstance, name: string) => void
  onDeletePreset: (presetId: string) => void
}) {
  const playheadUs = useTimelineStore((s) => s.playheadUs)
  const setPlayheadUs = useTimelineStore((s) => s.setPlayheadUs)
  const [kfCurve, setKfCurve] = useState<InterpolationCurve>('linear')
  const [savingPreset, setSavingPreset] = useState(false)
  const [presetName, setPresetName] = useState('')

  const descriptor = getEditingToolDescriptor(effect.toolId)
  if (!descriptor) return null
  const isBoostedGain =
    effect.toolId === 'audio.gain' && (effect.params['gainLinear'] ?? 1) > 1.0001
  const localPlayheadUs = Math.max(0, Math.min(timelineDurationUs, playheadUs - clipTimelineStartUs))
  const matchingPresets = presets.filter((p) => p.toolId === effect.toolId)

  return (
    <div
      className={`rounded-lg border p-2.5 transition-colors ${
        effect.enabled
          ? 'border-white/[0.09] bg-[#141821]'
          : 'border-dashed border-white/[0.08] bg-[#0d1016] opacity-65'
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`truncate text-[11px] font-medium ${
              effect.enabled ? 'text-[#f1f4f9]' : 'text-[#8d98ab] line-through'
            }`}
          >
            {descriptor.label}
          </span>
          <span
            className={`rounded px-1 py-0.5 text-[9px] font-semibold leading-none ${
              effect.enabled
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-white/[0.06] text-[#8d98ab]'
            }`}
          >
            {effect.enabled ? 'On' : 'Off'}
          </span>
          {descriptor.previewSupport === 'approximate' && (
            <span
              title={descriptor.previewSupportNote}
              className="cursor-help rounded bg-amber-500/12 px-1 py-0.5 text-[9px] font-medium leading-none text-amber-300/90"
            >
              Approx
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => editingToolsActions.toggleClipEffectEnabled(clipId, effect.id)}
            title={effect.enabled ? 'Bypass effect' : 'Enable effect'}
            aria-label={effect.enabled ? `Bypass ${descriptor.label}` : `Enable ${descriptor.label}`}
            className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.08] hover:text-white"
          >
            {effect.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
          </button>
          <button
            type="button"
            disabled={index === 0}
            onClick={() => editingToolsActions.reorderClipEffects(clipId, index, index - 1)}
            title="Move up"
            aria-label={`Move ${descriptor.label} up`}
            className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.08] hover:text-white disabled:opacity-25"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={index === total - 1}
            onClick={() => editingToolsActions.reorderClipEffects(clipId, index, index + 1)}
            title="Move down"
            aria-label={`Move ${descriptor.label} down`}
            className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.08] hover:text-white disabled:opacity-25"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => editingToolsActions.resetClipEffect(clipId, effect.id)}
            title="Reset parameters"
            aria-label={`Reset ${descriptor.label}`}
            className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.08] hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => editingToolsActions.removeEffectFromClip(clipId, effect.id)}
            title="Remove effect"
            aria-label={`Remove ${descriptor.label}`}
            className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-red-500/18 hover:text-red-300"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="space-y-2.5">
        {descriptor.paramSpecs.map((spec) => {
          const currentVal = effect.params[spec.key] ?? spec.defaultValue
          const sliderMax =
            spec.unit === 'seconds'
              ? Math.max(1_000_000, Math.min(spec.max, timelineDurationUs))
              : spec.max
          const clampedVal = Math.max(spec.min, Math.min(sliderMax, currentVal))
          const pct = sliderMax > spec.min ? ((clampedVal - spec.min) / (sliderMax - spec.min)) * 100 : 0
          const trackColor = effect.toolId.startsWith('audio.') ? '#34d399' : '#5b7fff'
          const isAnimatable = descriptor.animatableParams.includes(spec.key)
          const kfList = effect.keyframes?.[spec.key] ?? []
          const kfAtPlayhead = kfList.find((k) => Math.abs(k.timeUs - localPlayheadUs) <= 50_000)
          return (
            <div key={spec.key} className="space-y-1 text-[10.5px]">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[#98a3b5]">{spec.label}</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono tabular-nums text-[#e8ecf4]">
                    {formatParamValue(spec, currentVal)}
                  </span>
                  {isAnimatable && (
                    <button
                      type="button"
                      onClick={() => {
                        if (kfAtPlayhead) {
                          editingToolsActions.removeClipKeyframe(
                            clipId,
                            effect.id,
                            spec.key,
                            kfAtPlayhead.timeUs
                          )
                        } else {
                          editingToolsActions.addOrUpdateClipKeyframe(clipId, effect.id, spec.key, {
                            timeUs: localPlayheadUs,
                            value: Math.max(spec.min, Math.min(spec.max, currentVal)),
                            interpolation: kfCurve
                          })
                        }
                      }}
                      title={
                        kfAtPlayhead
                          ? `Remove keyframe at ${(kfAtPlayhead.timeUs / 1_000_000).toFixed(2)}s`
                          : `Add ${kfCurve} keyframe at ${(localPlayheadUs / 1_000_000).toFixed(2)}s`
                      }
                      aria-label={
                        kfAtPlayhead
                          ? `Remove ${spec.label} keyframe`
                          : `Add ${spec.label} keyframe at playhead`
                      }
                      className={`flex h-4.5 w-4.5 items-center justify-center rounded transition-colors ${
                        kfAtPlayhead
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'text-[#7c879b] hover:bg-white/[0.08] hover:text-white'
                      }`}
                    >
                      <Diamond className="h-2.5 w-2.5" fill={kfAtPlayhead ? 'currentColor' : 'none'} />
                    </button>
                  )}
                </div>
              </div>
              <input
                type="range"
                min={spec.min}
                max={sliderMax}
                step={spec.step}
                value={clampedVal}
                style={{
                  background: `linear-gradient(to right, ${trackColor} ${pct}%, rgba(255,255,255,0.12) ${pct}%)`
                }}
                onPointerDown={() => editingToolsActions.beginEffectSliderGesture()}
                onPointerUp={() => editingToolsActions.commitEffectSliderGesture()}
                onPointerCancel={() => editingToolsActions.commitEffectSliderGesture()}
                onFocus={() => editingToolsActions.beginEffectSliderGesture()}
                onBlur={() => editingToolsActions.commitEffectSliderGesture()}
                onKeyDown={(event) => {
                  if (
                    event.key === 'ArrowLeft' ||
                    event.key === 'ArrowRight' ||
                    event.key === 'ArrowUp' ||
                    event.key === 'ArrowDown' ||
                    event.key === 'Home' ||
                    event.key === 'End' ||
                    event.key === 'PageUp' ||
                    event.key === 'PageDown'
                  ) {
                    editingToolsActions.beginEffectSliderGesture()
                  }
                }}
                onKeyUp={() => editingToolsActions.commitEffectSliderGesture()}
                onChange={(event) => {
                  const raw = Number(event.target.value)
                  const nextVal = spec.unit === 'seconds' ? Math.round(raw) : raw
                  editingToolsActions.previewClipEffectParams(clipId, effect.id, {
                    [spec.key]: nextVal
                  })
                }}
                className="w-full cursor-pointer"
              />
              {isAnimatable && kfList.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {kfList.map((kf) => (
                    <span
                      key={kf.timeUs}
                      className="inline-flex items-center gap-0.5 rounded border border-amber-500/25 bg-amber-500/10 px-1 py-0.5 font-mono text-[9px] text-amber-200"
                    >
                      <button
                        type="button"
                        onClick={() => setPlayheadUs(clipTimelineStartUs + kf.timeUs)}
                        title={`Jump to ${(kf.timeUs / 1_000_000).toFixed(2)}s (${kf.interpolation})`}
                        className="hover:underline"
                      >
                        {(kf.timeUs / 1_000_000).toFixed(1)}s:{kf.value.toFixed(2)}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          editingToolsActions.removeClipKeyframe(clipId, effect.id, spec.key, kf.timeUs)
                        }
                        title="Remove keyframe"
                        className="ml-0.5 text-amber-300/70 hover:text-red-300"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })}

        {/* Keyframe curve selector & Preset controls */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.06] pt-2">
          {descriptor.animatableParams.length > 0 ? (
            <select
              value={kfCurve}
              onChange={(e) => setKfCurve(e.target.value as InterpolationCurve)}
              title="Interpolation curve for newly added keyframes"
              className="h-6 rounded border border-white/[0.08] bg-[#0a0c11] px-1.5 text-[9.5px] text-[#cfd6e3]"
            >
              {INTERPOLATION_CURVES.map((c) => (
                <option key={c} value={c}>
                  {c.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-1">
            {matchingPresets.length > 0 && (
              <select
                defaultValue=""
                onChange={(e) => {
                  const chosen = matchingPresets.find((p) => p.id === e.target.value)
                  if (chosen) {
                    editingToolsActions.applyPresetToClipEffect(clipId, effect.id, chosen)
                  }
                  e.target.value = ''
                }}
                title="Apply saved preset"
                className="h-6 max-w-[96px] rounded border border-white/[0.08] bg-[#0a0c11] px-1.5 text-[9.5px] text-[#cfd6e3]"
              >
                <option value="">Presets…</option>
                {matchingPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => {
                setSavingPreset((v) => !v)
                setPresetName(`${descriptor.label} Preset`)
              }}
              title="Save current settings as preset"
              className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] text-[#98a3b5] hover:bg-white/[0.08] hover:text-white"
            >
              <BookmarkPlus className="h-3 w-3" />
            </button>
          </div>
        </div>

        {savingPreset && (
          <div className="flex items-center gap-1 pt-1">
            <input
              type="text"
              value={presetName}
              maxLength={60}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Preset name…"
              className="h-6 min-w-0 flex-1 rounded border border-white/[0.1] bg-[#0a0c11] px-1.5 text-[10px] text-[#eef1f6]"
            />
            <Button
              variant="primary"
              size="xs"
              disabled={!presetName.trim()}
              onClick={() => {
                onSavePreset(effect, presetName.trim())
                setSavingPreset(false)
              }}
            >
              Save
            </Button>
          </div>
        )}

        {matchingPresets.length > 0 && savingPreset && (
          <div className="flex flex-wrap gap-1 pt-1">
            {matchingPresets.map((p) => (
              <span
                key={p.id}
                className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[9px] text-[#cfd6e3]"
              >
                {p.name}
                <button
                  type="button"
                  onClick={() => onDeletePreset(p.id)}
                  title={`Delete preset ${p.name}`}
                  className="text-[#8d98ab] hover:text-red-300"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {isBoostedGain && (
          <p className="text-[9.5px] text-amber-300/85">
            Preview uses Web Audio boost up to 4.0×; export matches full gain.
          </p>
        )}
      </div>
    </div>
  )
}

export function ClipInspectorPanel({
  clip,
  track,
  tracks,
  asset,
  isMissing,
  onUpdateClip,
  onMoveToTrack,
  onRelinkAsset,
  onSplit,
  onDelete,
  onClearSelection
}: ClipInspectorPanelProps) {
  const [timelineStartSec, setTimelineStartSec] = useState(usToSecondsInput(clip.timelineStartUs))
  const [sourceStartSec, setSourceStartSec] = useState(usToSecondsInput(clip.sourceStartUs))
  const [sourceEndSec, setSourceEndSec] = useState(usToSecondsInput(clip.sourceEndUs))
  const [rateInput, setRateInput] = useState(String(clip.playbackRate))

  const [effectsOpen, setEffectsOpen] = useState(true)
  const [audioOpen, setAudioOpen] = useState(true)
  const [propsOpen, setPropsOpen] = useState(true)
  const [presets, setPresets] = useState<ToolPreset[]>([])

  useEffect(() => {
    let active = true
    void bridge.editingTools
      .listPresets()
      .then((res) => {
        if (active && res.ok) setPresets(res.data)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const handleSavePreset = (effect: ClipEffectInstance, name: string): void => {
    const preset: ToolPreset = {
      id: `preset_${Date.now().toString(36)}`,
      name,
      toolId: effect.toolId,
      params: { ...effect.params },
      createdAt: new Date().toISOString()
    }
    void bridge.editingTools
      .savePreset({ preset })
      .then((res) => {
        if (res.ok) setPresets((prev) => [...prev.filter((p) => p.id !== res.data.id), res.data])
      })
      .catch(() => undefined)
  }

  const handleDeletePreset = (presetId: string): void => {
    void bridge.editingTools
      .deletePreset({ presetId })
      .then((res) => {
        if (res.ok && res.data.deleted) setPresets((prev) => prev.filter((p) => p.id !== presetId))
      })
      .catch(() => undefined)
  }

  const clipEffects = useProjectStore((state) => state.clipEffects[clip.id]) ?? []
  const availableTools = useMemo(
    () => (asset ? listEditingToolsForMediaType(asset.mediaType) : []),
    [asset]
  )
  const visualTools = useMemo(
    () =>
      availableTools.filter(
        (t) =>
          t.category === 'color' ||
          t.category === 'transform' ||
          t.category === 'transition' ||
          t.category === 'effect'
      ),
    [availableTools]
  )
  const audioTools = useMemo(
    () => availableTools.filter((t) => t.category === 'audio'),
    [availableTools]
  )

  const visualEffects = useMemo(
    () =>
      clipEffects
        .map((fx, index) => ({ fx, index }))
        .filter(({ fx }) => !fx.toolId.startsWith('audio.')),
    [clipEffects]
  )
  const audioEffects = useMemo(
    () =>
      clipEffects
        .map((fx, index) => ({ fx, index }))
        .filter(({ fx }) => fx.toolId.startsWith('audio.')),
    [clipEffects]
  )

  useEffect(() => {
    setTimelineStartSec(usToSecondsInput(clip.timelineStartUs))
    setSourceStartSec(usToSecondsInput(clip.sourceStartUs))
    setSourceEndSec(usToSecondsInput(clip.sourceEndUs))
    setRateInput(String(clip.playbackRate))
  }, [clip.id, clip.timelineStartUs, clip.sourceStartUs, clip.sourceEndUs, clip.playbackRate])

  useEffect(() => {
    return () => {
      editingToolsActions.commitEffectSliderGesture()
    }
  }, [clip.id])

  const compatibleTracks = asset
    ? tracks.filter((candidate) => isAssetCompatibleWithTrack(asset.mediaType, candidate.type))
    : [track]
  const timelineDurationUs = getClipTimelineDurationUs(clip)
  const fileName = asset ? getMediaFileName(asset.path) : 'Missing source asset'

  const commitNumber = (
    raw: string,
    onValid: (value: number) => void,
    fallback: string,
    reset: (val: string) => void
  ): void => {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      reset(fallback)
      return
    }
    onValid(parsed)
  }

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
      {/* Header */}
      <div className="space-y-2 border-b border-white/[0.06] pb-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClearSelection}
            className="inline-flex items-center gap-1 text-[11px] text-[#8d98ab] hover:text-[#f1f4f9]"
          >
            <ArrowLeft className="h-3 w-3" />
            Project
          </button>
          <div className="flex items-center gap-1">
            <Badge tone="neutral">{track.name}</Badge>
            <Badge tone="accent" className="capitalize">
              {asset?.mediaType ?? 'Clip'}
            </Badge>
          </div>
        </div>

        <h3 className="truncate text-[13px] font-semibold text-[#f1f4f9]" title={fileName}>
          {fileName}
        </h3>

        <div className="flex items-center gap-1.5">
          <Button variant="secondary" size="xs" onClick={onSplit} className="flex-1" title="Split clip at playhead">
            <Scissors className="h-3 w-3" />
            Split
          </Button>
          <Button
            variant="danger"
            size="xs"
            onClick={onDelete}
            title="Delete selected clip (Delete)"
            className="flex-1"
          >
            <Trash2 className="h-3 w-3" />
            Delete
          </Button>
        </div>

        {isMissing && asset && onRelinkAsset && (
          <Button
            variant="primary"
            size="xs"
            onClick={() => onRelinkAsset(asset)}
            className="w-full"
          >
            <Link2 className="h-3 w-3" />
            Relink Missing Media
          </Button>
        )}
        {isMissing && (
          <div className="flex items-center gap-1.5 text-[10.5px] text-amber-300">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>Source file unavailable on disk</span>
          </div>
        )}
      </div>

      {/* Section 1: Transform, Color & Effects (Visual clips) */}
      {visualTools.length > 0 && (
        <div className="space-y-2 border-b border-white/[0.06] pb-3">
          <button
            type="button"
            onClick={() => setEffectsOpen((o) => !o)}
            aria-expanded={effectsOpen}
            className="flex w-full items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb8c9] hover:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              {effectsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <Sliders className="h-3 w-3 text-[#8aa4ff]" />
              Transform &amp; Effects
            </span>
            <Badge tone={visualEffects.length > 0 ? 'violet' : 'neutral'}>
              {visualEffects.length}
            </Badge>
          </button>

          {effectsOpen && (
            <div className="space-y-2 pt-0.5">
              <div className="flex flex-wrap gap-1">
                {visualTools.map((tool) => (
                  <button
                    key={tool.toolId}
                    type="button"
                    onClick={() => editingToolsActions.addEffectToClip(clip.id, tool.toolId)}
                    title={tool.description}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-[#141821] px-2 py-1 text-[10.5px] font-medium text-[#dce3ef] transition-colors hover:border-[#5b7fff]/50 hover:bg-[#1d2434]"
                  >
                    <Plus className="h-3 w-3 text-[#8aa4ff]" />
                    {tool.label}
                  </button>
                ))}
              </div>

              {visualEffects.length === 0 ? (
                <p className="text-[10.5px] text-[#646f82]">Click a tool above to add it.</p>
              ) : (
                <div className="space-y-2">
                  {visualEffects.map(({ fx, index }) => (
                    <EffectCard
                      key={fx.id}
                      clipId={clip.id}
                      clipTimelineStartUs={clip.timelineStartUs}
                      effect={fx}
                      index={index}
                      total={clipEffects.length}
                      timelineDurationUs={timelineDurationUs}
                      presets={presets}
                      onSavePreset={handleSavePreset}
                      onDeletePreset={handleDeletePreset}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Section 2: Audio Controls (Audio & Video clips) */}
      {audioTools.length > 0 && (
        <div className="space-y-2 border-b border-white/[0.06] pb-3">
          <button
            type="button"
            onClick={() => setAudioOpen((o) => !o)}
            aria-expanded={audioOpen}
            className="flex w-full items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb8c9] hover:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              {audioOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <Volume2 className="h-3 w-3 text-emerald-400" />
              Audio
            </span>
            <Badge tone={audioEffects.length > 0 ? 'success' : 'neutral'}>
              {audioEffects.length}
            </Badge>
          </button>

          {audioOpen && (
            <div className="space-y-2 pt-0.5">
              <div className="flex flex-wrap gap-1">
                {audioTools.map((tool) => (
                  <button
                    key={tool.toolId}
                    type="button"
                    onClick={() => editingToolsActions.addEffectToClip(clip.id, tool.toolId)}
                    title={tool.description}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-[#141821] px-2 py-1 text-[10.5px] font-medium text-[#dce3ef] transition-colors hover:border-emerald-400/50 hover:bg-[#192324]"
                  >
                    <Plus className="h-3 w-3 text-emerald-400" />
                    {tool.label}
                  </button>
                ))}
              </div>

              {audioEffects.length === 0 ? (
                <p className="text-[10.5px] text-[#646f82]">Add Gain or Fade for audio adjustments.</p>
              ) : (
                <div className="space-y-2">
                  {audioEffects.map(({ fx, index }) => (
                    <EffectCard
                      key={fx.id}
                      clipId={clip.id}
                      clipTimelineStartUs={clip.timelineStartUs}
                      effect={fx}
                      index={index}
                      total={clipEffects.length}
                      timelineDurationUs={timelineDurationUs}
                      presets={presets}
                      onSavePreset={handleSavePreset}
                      onDeletePreset={handleDeletePreset}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Section 3: Clip Properties */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => setPropsOpen((o) => !o)}
          aria-expanded={propsOpen}
          className="flex w-full items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb8c9] hover:text-white"
        >
          <span className="inline-flex items-center gap-1.5">
            {propsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            Clip Properties
          </span>
          <span className="font-mono text-[10px] font-normal tabular-nums text-[#7c879b]">
            {formatTimelineTimecode(timelineDurationUs)}
          </span>
        </button>

        {propsOpen && (
          <div className="space-y-2.5 pt-0.5">
            <label className="block space-y-1 text-[10.5px] text-[#8d98ab]">
              <span>Track</span>
              <select
                value={track.id}
                onChange={(event) => onMoveToTrack(event.target.value)}
                className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 text-[11.5px] text-[#f1f4f9] focus:border-[#5b7fff] focus:outline-none"
              >
                {compatibleTracks.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.type})
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-[10.5px] text-[#8d98ab]">
                <span>Start (s)</span>
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  value={timelineStartSec}
                  onChange={(event) => setTimelineStartSec(event.target.value)}
                  onBlur={() =>
                    commitNumber(
                      timelineStartSec,
                      (sec) => onUpdateClip({ timelineStartUs: Math.max(0, Math.round(sec * 1_000_000)) }),
                      usToSecondsInput(clip.timelineStartUs),
                      setTimelineStartSec
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                  className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#f1f4f9] focus:border-[#5b7fff] focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-[10.5px] text-[#8d98ab]">
                <span>Speed ({MIN_PLAYBACK_RATE}–{MAX_PLAYBACK_RATE}×)</span>
                <input
                  type="number"
                  min={MIN_PLAYBACK_RATE}
                  max={MAX_PLAYBACK_RATE}
                  step={0.25}
                  value={rateInput}
                  onChange={(event) => setRateInput(event.target.value)}
                  onBlur={() =>
                    commitNumber(
                      rateInput,
                      (rate) =>
                        onUpdateClip({
                          playbackRate: Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, rate))
                        }),
                      String(clip.playbackRate),
                      setRateInput
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                  className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#f1f4f9] focus:border-[#5b7fff] focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-[10.5px] text-[#8d98ab]">
                <span>In (s)</span>
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  value={sourceStartSec}
                  onChange={(event) => setSourceStartSec(event.target.value)}
                  onBlur={() =>
                    commitNumber(
                      sourceStartSec,
                      (sec) => onUpdateClip({ sourceStartUs: Math.max(0, Math.round(sec * 1_000_000)) }),
                      usToSecondsInput(clip.sourceStartUs),
                      setSourceStartSec
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                  className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#f1f4f9] focus:border-[#5b7fff] focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-[10.5px] text-[#8d98ab]">
                <span>Out (s)</span>
                <input
                  type="number"
                  min={0.01}
                  step={0.05}
                  value={sourceEndSec}
                  onChange={(event) => setSourceEndSec(event.target.value)}
                  onBlur={() =>
                    commitNumber(
                      sourceEndSec,
                      (sec) => onUpdateClip({ sourceEndUs: Math.max(1, Math.round(sec * 1_000_000)) }),
                      usToSecondsInput(clip.sourceEndUs),
                      setSourceEndSec
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                  className="h-7.5 w-full rounded-md border border-white/[0.09] bg-[#0a0c11] px-2 font-mono text-[11.5px] tabular-nums text-[#f1f4f9] focus:border-[#5b7fff] focus:outline-none"
                />
              </label>
            </div>

            <div className="flex items-center justify-between pt-1 text-[10px] text-[#5e687a]">
              <span>Source: {formatTimelineTimecode(clip.sourceEndUs - clip.sourceStartUs)}</span>
              <span className="truncate pl-2 font-mono" title={clip.id}>
                {clip.id}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
