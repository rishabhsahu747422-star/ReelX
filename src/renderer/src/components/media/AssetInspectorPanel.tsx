import { Trash2, AlertTriangle, CheckCircle2, ArrowLeft, Link2 } from 'lucide-react'
import type { MediaAsset } from '@shared/project'
import { formatFrameRate } from '@shared/project'
import {
  formatContainerFormat,
  formatDurationUs,
  formatFileSize,
  getMediaFileName,
  hasAudioStream
} from '@shared/media'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface AssetInspectorPanelProps {
  asset: MediaAsset
  isMissing: boolean
  thumbnailError: string | null
  onRelink: (asset: MediaAsset) => void
  onRemove: (assetId: string) => void
  onBackToProject: () => void
}

function DetailRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 text-[11.5px]">
      <dt className="shrink-0 text-[#768092]">{label}</dt>
      <dd
        className={`min-w-0 break-all text-right text-[#dce2ec] ${mono ? 'font-mono text-[11px]' : ''}`}
      >
        {value}
      </dd>
    </div>
  )
}

export function AssetInspectorPanel({
  asset,
  isMissing,
  thumbnailError,
  onRelink,
  onRemove,
  onBackToProject
}: AssetInspectorPanelProps) {
  const fileName = getMediaFileName(asset.path)
  const audioPresent = hasAudioStream(asset)

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBackToProject}
          className="inline-flex items-center gap-1 text-[11px] text-[#8c96a7] hover:text-[#eef1f6]"
        >
          <ArrowLeft className="h-3 w-3" />
          Project settings
        </button>
        <Badge tone="accent" className="capitalize px-1.5 py-0 text-[10px]">
          {asset.mediaType}
        </Badge>
      </div>

      <div className="space-y-1.5 border-b border-white/[0.06] pb-3">
        <h3 className="break-words text-[13.5px] font-semibold text-[#f4f6fa]">{fileName}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {isMissing ? (
            <Badge tone="warning">
              <AlertTriangle className="h-3 w-3" />
              Source missing
            </Badge>
          ) : (
            <Badge tone="success">
              <CheckCircle2 className="h-3 w-3" />
              Available
            </Badge>
          )}
        </div>
      </div>

      {thumbnailError && !isMissing && asset.mediaType !== 'audio' && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-[11px] text-amber-200">
          Thumbnail failed: {thumbnailError}
        </div>
      )}

      <dl className="divide-y divide-white/[0.05]">
        <DetailRow label="Format" value={formatContainerFormat(asset.containerFormat)} />
        <DetailRow label="File size" value={formatFileSize(asset.fileSizeBytes)} />

        {(asset.mediaType === 'video' || asset.mediaType === 'audio') && (
          <>
            <DetailRow label="Duration" value={formatDurationUs(asset.durationUs)} mono />
            <DetailRow label="Duration (µs)" value={asset.durationUs.toLocaleString()} mono />
          </>
        )}

        {(asset.mediaType === 'video' || asset.mediaType === 'image') &&
          asset.width &&
          asset.height && (
            <DetailRow label="Dimensions" value={`${asset.width} × ${asset.height}`} mono />
          )}

        {asset.mediaType === 'video' && (
          <>
            {asset.fpsNumerator && asset.fpsDenominator && (
              <DetailRow
                label="Frame rate"
                value={`${formatFrameRate(asset.fpsNumerator, asset.fpsDenominator)} (${asset.fpsNumerator}/${asset.fpsDenominator})`}
                mono
              />
            )}
            <DetailRow label="Video codec" value={asset.videoCodec ?? 'Unknown'} mono />
            <DetailRow label="Audio stream" value={audioPresent ? 'Present' : 'None'} />
          </>
        )}

        {asset.mediaType === 'image' && asset.videoCodec && (
          <DetailRow label="Image codec" value={asset.videoCodec} mono />
        )}

        {audioPresent && (
          <>
            <DetailRow label="Audio codec" value={asset.audioCodec ?? 'Unknown'} mono />
            {asset.audioSampleRate && (
              <DetailRow label="Sample rate" value={`${asset.audioSampleRate} Hz`} mono />
            )}
            {asset.audioChannels && (
              <DetailRow label="Channels" value={String(asset.audioChannels)} mono />
            )}
          </>
        )}

        <DetailRow label="Asset ID" value={asset.id} mono />
      </dl>

      <div className="space-y-1 border-t border-white/[0.06] pt-3">
        <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[#6e788a]">
          Source Path
        </span>
        <p className="break-all font-mono text-[10.5px] text-[#8c96a7]">{asset.path}</p>
      </div>

      <div className="mt-auto space-y-2 border-t border-white/[0.06] pt-3">
        {isMissing && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => onRelink(asset)}
            className="w-full"
          >
            <Link2 className="h-3.5 w-3.5" />
            Relink Media…
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onRemove(asset.id)}
          className="w-full text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Remove from Project
        </Button>
        <p className="text-center text-[10.5px] text-[#5d6676]">
          Removes only the project reference. Original file stays on disk.
        </p>
      </div>
    </div>
  )
}
