import { useEffect, useState } from 'react'
import { ArrowLeft, Link2, Scissors, Trash2, AlertTriangle } from 'lucide-react'
import type { MediaAsset, TimelineClip, Track } from '@shared/project'
import { getMediaFileName } from '@shared/media'
import {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  formatTimelineTimecode,
  getClipTimelineDurationUs,
  isAssetCompatibleWithTrack
} from '@shared/timeline'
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

  useEffect(() => {
    setTimelineStartSec(usToSecondsInput(clip.timelineStartUs))
    setSourceStartSec(usToSecondsInput(clip.sourceStartUs))
    setSourceEndSec(usToSecondsInput(clip.sourceEndUs))
    setRateInput(String(clip.playbackRate))
  }, [clip.id, clip.timelineStartUs, clip.sourceStartUs, clip.sourceEndUs, clip.playbackRate])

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
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onClearSelection}
          className="inline-flex items-center gap-1 text-[11px] text-[#8c96a7] hover:text-[#eef1f6]"
        >
          <ArrowLeft className="h-3 w-3" />
          Project settings
        </button>
        <Badge tone="accent" className="px-1.5 py-0 text-[10px] capitalize">
          {asset?.mediaType ?? 'Clip'}
        </Badge>
      </div>

      <div className="space-y-1.5 border-b border-white/[0.06] pb-3">
        <h3 className="break-words text-[13.5px] font-semibold text-[#f4f6fa]">{fileName}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="neutral" className="px-1.5 py-0 text-[10px]">
            {track.name}
          </Badge>
          {isMissing && (
            <Badge tone="warning" className="px-1.5 py-0 text-[10px]">
              <AlertTriangle className="h-3 w-3" />
              Missing source
            </Badge>
          )}
        </div>
      </div>

      <div className="space-y-3">
        {/* Track Selector */}
        <label className="block space-y-1 text-[11px] text-[#7c8698]">
          <span>Track</span>
          <select
            value={track.id}
            onChange={(event) => onMoveToTrack(event.target.value)}
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
          >
            {compatibleTracks.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.type})
              </option>
            ))}
          </select>
        </label>

        {/* Timeline Start */}
        <label className="block space-y-1 text-[11px] text-[#7c8698]">
          <span>Timeline Start (seconds)</span>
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
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
          />
        </label>

        {/* Source In / Out */}
        <div className="grid grid-cols-2 gap-2.5">
          <label className="space-y-1 text-[11px] text-[#7c8698]">
            <span>Source In (s)</span>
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
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-[11px] text-[#7c8698]">
            <span>Source Out (s)</span>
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
              className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
            />
          </label>
        </div>

        {/* Playback Rate */}
        <label className="block space-y-1 text-[11px] text-[#7c8698]">
          <span>Playback Rate ({MIN_PLAYBACK_RATE}×–{MAX_PLAYBACK_RATE}×)</span>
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
            className="h-8 w-full rounded-md border border-white/[0.1] bg-[#0b0d11] px-2 font-mono text-[12px] text-[#eef1f6] focus:border-[#6384f5] focus:outline-none"
          />
        </label>
      </div>

      {/* Read-only Timing Summary */}
      <dl className="divide-y divide-white/[0.05] border-t border-white/[0.06] pt-2 text-[11px]">
        <div className="flex justify-between py-1.5">
          <dt className="text-[#768092]">Duration</dt>
          <dd className="font-mono text-[#dce2ec]">{formatTimelineTimecode(timelineDurationUs)}</dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-[#768092]">Source Duration</dt>
          <dd className="font-mono text-[#dce2ec]">
            {formatTimelineTimecode(clip.sourceEndUs - clip.sourceStartUs)}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-[#768092]">Clip ID</dt>
          <dd className="truncate font-mono text-[#8c96a7]" title={clip.id}>
            {clip.id}
          </dd>
        </div>
      </dl>

      <div className="mt-auto space-y-2 border-t border-white/[0.06] pt-3">
        {isMissing && asset && onRelinkAsset && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => onRelinkAsset(asset)}
            className="w-full"
          >
            <Link2 className="h-3.5 w-3.5" />
            Relink Missing Media…
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={onSplit} className="w-full">
          <Scissors className="h-3.5 w-3.5" />
          Split at Playhead
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={onDelete}
          className="w-full text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete Clip
        </Button>
        <p className="text-center text-[10.5px] text-[#5d6676]">
          Non-destructive: source media is never modified.
        </p>
      </div>
    </div>
  )
}
