import { useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Link2,
  Music,
  Plus,
  Sliders,
  Trash2
} from 'lucide-react'
import type { MediaAsset } from '@shared/project'
import { formatFrameRate } from '@shared/project'
import { listEditingToolsForMediaType } from '@shared/editingTools'
import {
  formatContainerFormat,
  formatDurationUs,
  formatFileSize,
  getMediaFileName,
  hasAudioStream
} from '@shared/media'
import type { ThumbnailViewState } from '../../store/mediaStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface AssetInspectorPanelProps {
  asset: MediaAsset
  isMissing: boolean
  thumbnail?: ThumbnailViewState
  thumbnailError: string | null
  onRelink: (asset: MediaAsset) => void
  onRemove: (assetId: string) => void
  onBackToProject: () => void
  onAddToTimeline?: (assetId: string) => void
}

export function AssetInspectorPanel({
  asset,
  isMissing,
  thumbnail,
  thumbnailError,
  onRelink,
  onRemove,
  onBackToProject,
  onAddToTimeline
}: AssetInspectorPanelProps) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const fileName = getMediaFileName(asset.path)
  const audioPresent = hasAudioStream(asset)
  const compatibleTools = listEditingToolsForMediaType(asset.mediaType)
  const FallbackIcon =
    asset.mediaType === 'audio' ? Music : asset.mediaType === 'image' ? ImageIcon : Film

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBackToProject}
          className="inline-flex items-center gap-1 text-[11px] text-[#A3A8B3] hover:text-[#F4F5F6]"
        >
          <ArrowLeft className="h-3 w-3" />
          Project
        </button>
        <Badge tone="neutral" className="capitalize">
          {asset.mediaType}
        </Badge>
      </div>

      {/* Visual Thumbnail Header */}
      <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#06070a]">
        {thumbnail?.status === 'ready' && thumbnail.dataUrl && !isMissing ? (
          <img
            src={thumbnail.dataUrl}
            alt={fileName}
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[#525c6e]">
            {isMissing ? (
              <AlertTriangle className="h-6 w-6 text-amber-300" />
            ) : (
              <FallbackIcon className="h-6 w-6" />
            )}
            <span className="text-[10.5px]">
              {isMissing ? 'Source file missing' : thumbnailError ? 'Preview unavailable' : fileName}
            </span>
          </div>
        )}
        {(asset.mediaType === 'video' || asset.mediaType === 'audio') && asset.durationUs > 0 && (
          <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#F4F5F6]">
            {formatDurationUs(asset.durationUs)}
          </span>
        )}
        <div className="absolute top-1.5 left-1.5">
          {isMissing ? (
            <Badge tone="warning">
              <AlertTriangle className="h-2.5 w-2.5" />
              Missing
            </Badge>
          ) : (
            <Badge tone="success">
              <CheckCircle2 className="h-2.5 w-2.5" />
              Ready
            </Badge>
          )}
        </div>
      </div>

      {/* Name + Primary Action */}
      <div className="space-y-2.5">
        <h3 className="break-words text-[13px] font-semibold leading-snug text-[#F4F5F6]">
          {fileName}
        </h3>
        <div className="flex items-center gap-1.5">
          {onAddToTimeline && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onAddToTimeline(asset.id)}
              className="flex-1"
              title="Insert this asset onto a compatible timeline track at the playhead"
            >
              <Plus className="h-3.5 w-3.5" />
              Add to Timeline
            </Button>
          )}
          {isMissing && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onRelink(asset)}
              title="Relink missing source file"
            >
              <Link2 className="h-3.5 w-3.5" />
              Relink
            </Button>
          )}
          <Button
            variant="danger"
            size="sm"
            onClick={() => onRemove(asset.id)}
            title="Remove asset reference from project (keeps file on disk)"
            aria-label="Remove asset from project"
            className="px-2"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Compact 2-Column Metadata Grid */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-white/[0.06] pt-3 text-[11px]">
        <span className="text-[#697488]">Format</span>
        <span className="truncate text-right text-[#dce3ef]">
          {formatContainerFormat(asset.containerFormat)}
        </span>
        <span className="text-[#697488]">Size</span>
        <span className="text-right font-mono tabular-nums text-[#dce3ef]">
          {formatFileSize(asset.fileSizeBytes)}
        </span>
        {(asset.mediaType === 'video' || asset.mediaType === 'image') &&
          asset.width &&
          asset.height && (
            <>
              <span className="text-[#697488]">Resolution</span>
              <span className="text-right font-mono tabular-nums text-[#dce3ef]">
                {asset.width}×{asset.height}
              </span>
            </>
          )}
        {asset.mediaType === 'video' && asset.fpsNumerator && asset.fpsDenominator && (
          <>
            <span className="text-[#697488]">Frame Rate</span>
            <span className="text-right font-mono tabular-nums text-[#dce3ef]">
              {formatFrameRate(asset.fpsNumerator, asset.fpsDenominator)}
            </span>
          </>
        )}
        {asset.mediaType === 'video' && (
          <>
            <span className="text-[#697488]">Audio</span>
            <span className="text-right text-[#dce3ef]">
              {audioPresent
                ? `${asset.audioChannels ?? 2}ch · ${asset.audioSampleRate ? `${Math.round(asset.audioSampleRate / 1000)}kHz` : asset.audioCodec ?? 'Yes'}`
                : 'None'}
            </span>
          </>
        )}
        {asset.mediaType === 'audio' && audioPresent && (
          <>
            <span className="text-[#697488]">Codec</span>
            <span className="text-right font-mono text-[#dce3ef]">{asset.audioCodec ?? '—'}</span>
          </>
        )}
      </div>

      {/* Compatible Editing Tools Callout */}
      <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-[#141821] p-2.5">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#dce3ef]">
          <Sliders className="h-3.5 w-3.5 text-[#C4F135]" />
          Available Clip Effects
        </div>
        <div className="flex flex-wrap gap-1">
          {compatibleTools.map((tool) => (
            <Badge key={tool.toolId} tone="neutral" className="text-[10px]">
              {tool.label}
            </Badge>
          ))}
        </div>
        <p className="text-[10px] text-[#787E8A]">
          Add to timeline, then select the clip to adjust.
        </p>
      </div>

      {/* Collapsible Technical Details */}
      <div className="mt-auto border-t border-white/[0.06] pt-2">
        <button
          type="button"
          onClick={() => setDetailsOpen((o) => !o)}
          className="flex w-full items-center gap-1 py-1 text-[10.5px] font-medium text-[#787E8A] hover:text-[#dce3ef]"
        >
          {detailsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          File Details
        </button>
        {detailsOpen && (
          <div className="mt-1 space-y-1.5 text-[10px]">
            <p className="break-all font-mono text-[#787E8A]">{asset.path}</p>
            <p className="font-mono text-[#5e687a]">ID: {asset.id}</p>
            {asset.videoCodec && <p className="font-mono text-[#5e687a]">Video: {asset.videoCodec}</p>}
            {asset.audioCodec && <p className="font-mono text-[#5e687a]">Audio: {asset.audioCodec}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
