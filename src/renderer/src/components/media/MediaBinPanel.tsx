import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Import,
  LayoutGrid,
  List,
  Loader2,
  Music,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { MediaAsset } from '@shared/project'
import {
  formatContainerFormat,
  formatDurationUs,
  formatFileSize,
  getMediaFileName
} from '@shared/media'
import { SUPPORTED_MEDIA_EXTENSIONS } from '@shared/constants'
import { useProjectStore } from '../../store/projectStore'
import { useMediaStore, type ThumbnailViewState } from '../../store/mediaStore'
import { REELX_ASSET_DRAG_MIME, useTimelineStore } from '../../store/timelineStore'
import { mediaActions } from '../../lib/mediaActions'
import { timelineActions } from '../../lib/timelineActions'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface MediaBinPanelProps {
  onImportMedia: () => void
  onCreateOrOpenProject: () => void
}

function AssetThumbnail({
  asset,
  thumb,
  isMissing,
  compact = false
}: {
  asset: MediaAsset
  thumb?: ThumbnailViewState
  isMissing: boolean
  compact?: boolean
}) {
  const sizeClass = compact ? 'h-10 w-14 rounded' : 'aspect-video w-full rounded-md'

  if (isMissing || thumb?.status === 'missing') {
    return (
      <div
        className={`flex shrink-0 flex-col items-center justify-center gap-0.5 border border-amber-500/30 bg-amber-500/[0.07] text-amber-300 ${sizeClass}`}
        title="Source media file is missing or inaccessible"
      >
        <AlertTriangle className={compact ? 'h-3.5 w-3.5' : 'h-4.5 w-4.5'} />
        {!compact && <span className="text-[10px] font-medium">Missing file</span>}
      </div>
    )
  }

  if (asset.mediaType === 'audio') {
    return (
      <div
        className={`flex shrink-0 flex-col items-center justify-center gap-1 border border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-300 ${sizeClass}`}
      >
        <Music className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
        {!compact && <span className="text-[10px] font-medium text-emerald-200/80">Audio</span>}
      </div>
    )
  }

  if (thumb?.status === 'ready' && thumb.dataUrl) {
    return (
      <div className={`relative shrink-0 overflow-hidden bg-[#07090d] ${sizeClass}`}>
        <img
          src={thumb.dataUrl}
          alt={getMediaFileName(asset.path)}
          className="h-full w-full object-cover"
          draggable={false}
        />
      </div>
    )
  }

  if (thumb?.status === 'loading') {
    return (
      <div
        className={`flex shrink-0 flex-col items-center justify-center gap-1 border border-white/[0.06] bg-[#0b0d12] text-[#7c8698] ${sizeClass}`}
      >
        <Loader2 className={compact ? 'h-3.5 w-3.5 animate-spin' : 'h-4 w-4 animate-spin'} />
        {!compact && <span className="text-[10px]">Thumbnail…</span>}
      </div>
    )
  }

  // Fallback icon when thumbnail generation failed or has not yet started.
  const Icon = asset.mediaType === 'image' ? ImageIcon : Film
  return (
    <div
      className={`flex shrink-0 flex-col items-center justify-center gap-1 border border-white/[0.07] bg-[#0b0d12] text-[#667085] ${sizeClass}`}
      title={thumb?.error ?? 'Thumbnail unavailable'}
    >
      <Icon className={compact ? 'h-3.5 w-3.5' : 'h-4.5 w-4.5'} />
      {!compact && thumb?.status === 'failed' && (
        <span className="text-[9.5px] text-amber-300/80">No preview</span>
      )}
    </div>
  )
}

function formatAssetSummary(asset: MediaAsset): string {
  const parts: string[] = []
  if (asset.mediaType === 'video' || asset.mediaType === 'image') {
    if (asset.width && asset.height) {
      parts.push(`${asset.width}×${asset.height}`)
    }
  }
  if (asset.containerFormat) {
    parts.push(formatContainerFormat(asset.containerFormat))
  }
  parts.push(formatFileSize(asset.fileSizeBytes))
  return parts.join(' · ')
}

export function MediaBinPanel({ onImportMedia, onCreateOrOpenProject }: MediaBinPanelProps) {
  const activeProject = useProjectStore((state) => state.activeProject)
  const selectedAssetId = useMediaStore((state) => state.selectedAssetId)
  const viewMode = useMediaStore((state) => state.viewMode)
  const isImporting = useMediaStore((state) => state.isImporting)
  const importFailures = useMediaStore((state) => state.importFailures)
  const importNotice = useMediaStore((state) => state.importNotice)
  const thumbnails = useMediaStore((state) => state.thumbnails)
  const availability = useMediaStore((state) => state.availability)

  const selectAsset = useMediaStore((state) => state.selectAsset)
  const setViewMode = useMediaStore((state) => state.setViewMode)
  const clearImportFeedback = useMediaStore((state) => state.clearImportFeedback)

  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | MediaAsset['mediaType']>('all')
  const [sortBy, setSortBy] = useState<'name' | 'duration' | 'size' | 'type'>('name')

  const assets = activeProject?.assets ?? []
  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = assets.filter((asset) => {
      if (typeFilter !== 'all' && asset.mediaType !== typeFilter) return false
      if (q && !getMediaFileName(asset.path).toLowerCase().includes(q)) return false
      return true
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'duration') return b.durationUs - a.durationUs
      if (sortBy === 'size') return (b.fileSizeBytes ?? 0) - (a.fileSizeBytes ?? 0)
      if (sortBy === 'type') {
        return a.mediaType.localeCompare(b.mediaType) || getMediaFileName(a.path).localeCompare(getMediaFileName(b.path))
      }
      return getMediaFileName(a.path).localeCompare(getMediaFileName(b.path))
    })
  }, [assets, searchQuery, typeFilter, sortBy])

  return (
    <section aria-label="Media Bin" className="flex min-h-0 flex-1 flex-col bg-[#17181C]">
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#aeb8c9]">
          <FolderOpen className="h-3.5 w-3.5 text-[#787E8A]" />
          Media
          {activeProject && (
            <span className="font-mono text-[10px] font-normal tabular-nums text-[#646f82]">
              {assets.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {activeProject && assets.length > 0 && (
            <button
              type="button"
              onClick={() => void mediaActions.refreshAssetsStatus()}
              title="Re-check media availability and missing thumbnails"
              aria-label="Refresh media status"
              className="flex h-6 w-6 items-center justify-center rounded text-[#7c8698] hover:bg-white/[0.06] hover:text-[#eef1f6]"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            aria-label="Grid view"
            title="Grid view"
            className={`flex h-6 w-6 items-center justify-center rounded ${
              viewMode === 'grid'
                ? 'bg-white/[0.1] text-[#eef1f6]'
                : 'text-[#7c8698] hover:bg-white/[0.06] hover:text-[#dce2ec]'
            }`}
          >
            <LayoutGrid className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            aria-label="List view"
            title="List view"
            className={`flex h-6 w-6 items-center justify-center rounded ${
              viewMode === 'list'
                ? 'bg-white/[0.1] text-[#eef1f6]'
                : 'text-[#7c8698] hover:bg-white/[0.06] hover:text-[#dce2ec]'
            }`}
          >
            <List className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Action Bar + Search & Sort */}
      {activeProject && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-white/[0.06] px-2.5 py-2">
          <Button
            variant="primary"
            size="sm"
            onClick={onImportMedia}
            disabled={isImporting}
            className="w-full"
          >
            {isImporting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Analyzing media…
              </>
            ) : (
              <>
                <Import className="h-3.5 w-3.5" />
                Import Media
              </>
            )}
          </Button>

          {assets.length > 0 && (
            <>
              <div className="flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[#646f82]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search…"
                    aria-label="Search media bin"
                    className="h-7 w-full rounded-md border border-white/[0.08] bg-[#090b10] pr-6 pl-6.5 text-[11px] text-[#F4F5F6] placeholder-[#586274] focus:border-[#C4F135] focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute top-1/2 right-1.5 -translate-y-1/2 text-[#646f82] hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <select
                  aria-label="Sort media bin"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'name' | 'duration' | 'size' | 'type')}
                  title="Sort assets"
                  className="h-7 rounded-md border border-white/[0.08] bg-[#090b10] px-1.5 text-[10.5px] text-[#c8d0de] focus:border-[#C4F135] focus:outline-none"
                >
                  <option value="name">Name</option>
                  <option value="duration">Duration</option>
                  <option value="size">Size</option>
                  <option value="type">Type</option>
                </select>
              </div>

              <div className="flex items-center gap-1">
                {(['all', 'video', 'audio', 'image'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setTypeFilter(kind)}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium capitalize transition-colors ${
                      typeFilter === kind
                        ? 'bg-[#C4F135]/20 text-[#b8cbff]'
                        : 'text-[#737e93] hover:bg-white/[0.05] hover:text-[#dce3ef]'
                    }`}
                  >
                    {kind}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Import Feedback Banner */}
      {(importNotice || importFailures.length > 0) && (
        <div
          className={`shrink-0 border-b px-2.5 py-2 text-[11px] ${
            importFailures.length > 0
              ? 'border-amber-500/25 bg-amber-500/[0.08] text-amber-100'
              : 'border-[#C4F135]/25 bg-[#C4F135]/[0.08] text-[#cdd8ff]'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <span className="font-medium">{importNotice ?? 'Import completed with issues'}</span>
            <button
              type="button"
              onClick={clearImportFeedback}
              aria-label="Dismiss import message"
              className="text-current opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {importFailures.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-[10.5px] text-amber-200/90">
              {importFailures.map((failure) => (
                <li key={failure.filePath} className="break-words">
                  <span className="font-medium">{failure.fileName}:</span> {failure.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Content */}
      {!activeProject ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.07] bg-[#141820] text-[#667085]">
            <Film className="h-4.5 w-4.5" />
          </div>
          <div className="space-y-1">
            <p className="text-[12.5px] font-medium text-[#c8cfdc]">No active project</p>
            <p className="text-[11.5px] text-[#768092] leading-relaxed">
              Create or open a project to import local video, audio, and image files.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={onCreateOrOpenProject}>
            New Project
          </Button>
        </div>
      ) : assets.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.07] bg-[#141820] text-[#667085]">
            <Import className="h-4.5 w-4.5" />
          </div>
          <div className="space-y-1">
            <p className="text-[12px] font-medium text-[#c8d0de]">No media yet</p>
            <p className="text-[11px] text-[#6e798d]">
              Import local video, audio, or image files to begin.
            </p>
          </div>
          <div className="mt-1 rounded-md border border-white/[0.06] bg-[#0a0c11] px-2.5 py-1.5 font-mono text-[9.5px] text-[#6e798d] leading-relaxed">
            <div>{SUPPORTED_MEDIA_EXTENSIONS.video.join(' ')}</div>
            <div>{SUPPORTED_MEDIA_EXTENSIONS.audio.join(' ')} · {SUPPORTED_MEDIA_EXTENSIONS.image.join(' ')}</div>
          </div>
        </div>
      ) : filteredAssets.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-5 text-center">
          <p className="text-[11.5px] font-medium text-[#aeb8c9]">No matching media</p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('')
              setTypeFilter('all')
            }}
            className="text-[10.5px] text-[#C4F135] hover:underline"
          >
            Reset filters
          </button>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid min-h-0 flex-1 grid-cols-2 content-start gap-2 overflow-y-auto p-2.5">
          {filteredAssets.map((asset) => {
            const isSelected = selectedAssetId === asset.id
            const isMissing = availability[asset.id] === false
            const thumb = thumbnails[asset.id]
            const fileName = getMediaFileName(asset.path)

            return (
              <div
                key={asset.id}
                role="button"
                tabIndex={0}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(REELX_ASSET_DRAG_MIME, asset.id)
                  event.dataTransfer.effectAllowed = 'copy'
                  useTimelineStore.getState().setDraggingAssetMediaType(asset.mediaType)
                }}
                onDragEnd={() => useTimelineStore.getState().setDraggingAssetMediaType(null)}
                onClick={() => {
                  useTimelineStore.getState().clearClipSelection()
                  useTimelineStore.getState().setPreviewMode('source')
                  selectAsset(asset.id)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    useTimelineStore.getState().clearClipSelection()
                    useTimelineStore.getState().setPreviewMode('source')
                    selectAsset(asset.id)
                  }
                }}
                className={`group relative flex cursor-grab flex-col gap-1.5 rounded-lg border p-1.5 text-left transition-colors active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C4F135] ${
                  isSelected
                    ? 'border-[#C4F135]/60 bg-[#C4F135]/[0.12]'
                    : 'border-white/[0.07] bg-[#131720] hover:border-white/[0.15] hover:bg-[#171c26]'
                }`}
              >
                <div className="relative">
                  <AssetThumbnail asset={asset} thumb={thumb} isMissing={isMissing} />
                  {(asset.mediaType === 'video' || asset.mediaType === 'audio') &&
                    asset.durationUs > 0 && (
                      <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1 py-0.5 font-mono text-[9.5px] tabular-nums text-[#eef1f6]">
                        {formatDurationUs(asset.durationUs)}
                      </span>
                    )}
                  <div className="absolute top-1 right-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        timelineActions.addAssetToDefaultTrack(asset.id)
                      }}
                      title="Add to timeline at playhead"
                      aria-label={`Add ${fileName} to timeline`}
                      className="flex h-5 w-5 items-center justify-center rounded bg-black/75 text-[#cfd6e3] hover:bg-[#C4F135] hover:text-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        mediaActions.removeAssetFromProject(asset.id)
                      }}
                      title="Remove from project (keeps original file)"
                      aria-label={`Remove ${fileName} from project`}
                      className="flex h-5 w-5 items-center justify-center rounded bg-black/75 text-[#cfd6e3] hover:bg-red-500/80 hover:text-white"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <div className="min-w-0 px-0.5">
                  <p className="truncate text-[11.5px] font-medium text-[#e6eaf2]" title={fileName}>
                    {fileName}
                  </p>
                  <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-[#7c8698]">
                    <span className="capitalize">{asset.mediaType}</span>
                    {isMissing ? (
                      <span className="text-amber-300">Missing</span>
                    ) : (
                      <span className="truncate">{formatFileSize(asset.fileSizeBytes)}</span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col divide-y divide-white/[0.05] overflow-y-auto">
          {filteredAssets.map((asset) => {
            const isSelected = selectedAssetId === asset.id
            const isMissing = availability[asset.id] === false
            const thumb = thumbnails[asset.id]
            const fileName = getMediaFileName(asset.path)

            return (
              <div
                key={asset.id}
                role="button"
                tabIndex={0}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(REELX_ASSET_DRAG_MIME, asset.id)
                  event.dataTransfer.effectAllowed = 'copy'
                  useTimelineStore.getState().setDraggingAssetMediaType(asset.mediaType)
                }}
                onDragEnd={() => useTimelineStore.getState().setDraggingAssetMediaType(null)}
                onClick={() => {
                  useTimelineStore.getState().clearClipSelection()
                  useTimelineStore.getState().setPreviewMode('source')
                  selectAsset(asset.id)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    useTimelineStore.getState().clearClipSelection()
                    useTimelineStore.getState().setPreviewMode('source')
                    selectAsset(asset.id)
                  }
                }}
                className={`group flex cursor-grab items-center gap-2.5 px-2.5 py-2 text-left transition-colors active:cursor-grabbing focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#C4F135] ${
                  isSelected ? 'bg-[#C4F135]/[0.12]' : 'hover:bg-white/[0.03]'
                }`}
              >
                <AssetThumbnail asset={asset} thumb={thumb} isMissing={isMissing} compact />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-[12px] font-medium text-[#eef1f6]" title={fileName}>
                      {fileName}
                    </p>
                    {isMissing && <Badge tone="warning" className="px-1 py-0 text-[9px]">Missing</Badge>}
                  </div>
                  <p className="truncate text-[10.5px] text-[#7c8698]">
                    {asset.mediaType.toUpperCase()}
                    {(asset.mediaType === 'video' || asset.mediaType === 'audio') &&
                    asset.durationUs > 0
                      ? ` · ${formatDurationUs(asset.durationUs)}`
                      : ''}{' '}
                    · {formatAssetSummary(asset)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      timelineActions.addAssetToDefaultTrack(asset.id)
                    }}
                    title="Add to timeline at playhead"
                    aria-label={`Add ${fileName} to timeline`}
                    className="flex h-6 w-6 items-center justify-center rounded text-[#8c96a7] hover:bg-[#C4F135]/25 hover:text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      mediaActions.removeAssetFromProject(asset.id)
                    }}
                    title="Remove from project (keeps original file)"
                    aria-label={`Remove ${fileName} from project`}
                    className="flex h-6 w-6 items-center justify-center rounded text-[#6e788a] hover:bg-white/[0.06] hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
