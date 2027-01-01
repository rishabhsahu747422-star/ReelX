import { useRef, useState } from 'react'
import {
  Captions,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Trash2,
  Type,
  Upload
} from 'lucide-react'
import type { TranscriptionResult } from '@shared/analysis'
import type { Project } from '@shared/project'
import { exportOverlaysToSrt, parseSrtToOverlays, transcriptionToTextOverlays } from '@shared/subtitles'
import {
  TEXT_OVERLAY_ALIGNMENTS,
  TEXT_OVERLAY_KINDS,
  type TextOverlay,
  type TextOverlayAlignment,
  type TextOverlayKind
} from '@shared/textOverlays'
import { formatTimelineTimecode } from '@shared/timeline'
import { bridge } from '../../lib/bridge'
import { useProjectStore } from '../../store/projectStore'
import { useTimelineStore } from '../../store/timelineStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface TextOverlaysPanelProps {
  project: Project
}

function makeOverlayId(): string {
  return `txt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export function TextOverlaysPanel({ project }: TextOverlaysPanelProps) {
  const textOverlays = useProjectStore((s) => s.textOverlays)
  const setTextOverlays = useProjectStore((s) => s.setTextOverlays)
  const playheadUs = useTimelineStore((s) => s.playheadUs)
  const setPlayheadUs = useTimelineStore((s) => s.setPlayheadUs)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [isGeneratingCaps, setIsGeneratingCaps] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const selectedOverlay = textOverlays.find((o) => o.id === selectedId) ?? null

  const updateOverlay = (id: string, patch: Partial<TextOverlay>): void => {
    setTextOverlays(
      textOverlays.map((ov) => {
        if (ov.id !== id) return ov
        const next = { ...ov, ...patch }
        if (next.endUs <= next.startUs) {
          next.endUs = next.startUs + 250_000
        }
        return next
      })
    )
  }

  const handleAddOverlay = (kind: TextOverlayKind): void => {
    setErrorMsg(null)
    setStatusMsg(null)
    const startUs = Math.max(0, Math.round(playheadUs))
    const id = makeOverlayId()
    const created: TextOverlay = {
      id,
      clipId: null,
      startUs,
      endUs: startUs + 3_000_000,
      kind,
      text: kind === 'quote' ? 'Stay consistent.' : kind === 'title' ? 'Title' : 'Caption text',
      fontFamily: 'Arial',
      fontSize: kind === 'title' ? 64 : kind === 'quote' ? 52 : 42,
      colorHex: '#FFFFFF',
      backgroundHex: '#000000',
      backgroundOpacity: kind === 'caption' ? 0.55 : 0.35,
      positionX: 0.5,
      positionY: kind === 'title' ? 0.22 : kind === 'quote' ? 0.5 : 0.85,
      alignment: 'center',
      fadeInUs: 200_000,
      fadeOutUs: 200_000,
      enabled: true
    }
    setTextOverlays([...textOverlays, created])
    setSelectedId(id)
  }

  const handleDeleteOverlay = (id: string): void => {
    setTextOverlays(textOverlays.filter((o) => o.id !== id))
    if (selectedId === id) setSelectedId(null)
  }

  const handleGenerateCaptions = async (): Promise<void> => {
    setErrorMsg(null)
    setStatusMsg(null)
    const videoClips = project.tracks
      .filter((t) => t.type === 'video' || t.type === 'audio')
      .flatMap((t) => t.clips)
      .sort((a, b) => a.timelineStartUs - b.timelineStartUs)
    if (videoClips.length === 0) {
      setErrorMsg('Add at least one clip to the timeline before generating captions.')
      return
    }
    setIsGeneratingCaps(true)
    try {
      const assetMap = new Map(project.assets.map((a) => [a.id, a]))
      const txByAsset = new Map<string, TranscriptionResult>()
      for (const assetId of new Set(videoClips.map((c) => c.assetId))) {
        const asset = assetMap.get(assetId)
        if (!asset) continue
        const res = await bridge.analysis.getAssetOverview({
          projectId: project.id,
          assetId: asset.id,
          filePath: asset.path
        })
        if (res.ok && res.data.speech.job?.status === 'completed' && res.data.speech.job.result) {
          txByAsset.set(assetId, res.data.speech.job.result as TranscriptionResult)
        }
      }

      const generated: TextOverlay[] = []
      for (const clip of videoClips) {
        const tx = txByAsset.get(clip.assetId)
        if (!tx || tx.segments.length === 0) continue
        const caps = transcriptionToTextOverlays(tx, {
          clipId: clip.id,
          sourceStartUs: clip.sourceStartUs,
          sourceEndUs: clip.sourceEndUs,
          timelineStartUs: clip.timelineStartUs,
          playbackRate: clip.playbackRate,
          idPrefix: `cap_${clip.id.slice(0, 6)}`
        })
        generated.push(...caps)
      }

      if (generated.length === 0) {
        setErrorMsg(
          'No completed Whisper transcripts found for timeline clips. Run speech transcription in AI / Analysis first.'
        )
        return
      }

      // Preserve non-caption overlays (titles/quotes/callouts); replace generated captions cleanly.
      const keepNonCaptions = textOverlays.filter((o) => o.kind !== 'caption')
      const merged = [...keepNonCaptions, ...generated].slice(0, 200)
      setTextOverlays(merged)
      setStatusMsg(`Generated ${generated.length} caption(s) from Whisper transcript.`)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Failed to generate captions.')
    } finally {
      setIsGeneratingCaps(false)
    }
  }

  const handleExportSrt = (): void => {
    setErrorMsg(null)
    const srt = exportOverlaysToSrt(textOverlays)
    if (!srt.trim()) {
      setErrorMsg('No enabled text overlays to export.')
      return
    }
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${project.name.replace(/[<>:"/\\|?*]/g, '-')}.srt`
    a.click()
    URL.revokeObjectURL(url)
    setStatusMsg(`Exported ${textOverlays.filter((o) => o.enabled).length} overlay(s) to SRT.`)
  }

  const handleImportSrtFile = (file: File | null): void => {
    if (!file) return
    setErrorMsg(null)
    setStatusMsg(null)
    void file
      .text()
      .then((content) => {
        const { overlays, skipped } = parseSrtToOverlays(content, {
          idPrefix: `srt_${Date.now().toString(36)}`
        })
        if (overlays.length === 0) {
          setErrorMsg('No valid SRT entries were found in the selected file.')
          return
        }
        setTextOverlays([...textOverlays, ...overlays].slice(0, 200))
        setStatusMsg(
          `Imported ${overlays.length} caption(s)${skipped > 0 ? ` (${skipped} skipped)` : ''}.`
        )
      })
      .catch(() => setErrorMsg('Unable to read the selected SRT file.'))
  }

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
      <div className="space-y-2 border-b border-white/[0.06] pb-3">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb8c9]">
            <Type className="h-3.5 w-3.5 text-[#8aa4ff]" />
            Text &amp; Captions
          </span>
          <Badge tone={textOverlays.length > 0 ? 'accent' : 'neutral'}>{textOverlays.length}</Badge>
        </div>

        <div className="flex flex-wrap gap-1">
          <Button variant="secondary" size="xs" onClick={() => handleAddOverlay('title')}>
            <Plus className="h-3 w-3" />
            Title
          </Button>
          <Button variant="secondary" size="xs" onClick={() => handleAddOverlay('quote')}>
            <Plus className="h-3 w-3" />
            Quote
          </Button>
          <Button variant="secondary" size="xs" onClick={() => handleAddOverlay('caption')}>
            <Plus className="h-3 w-3" />
            Caption
          </Button>
        </div>

        <div className="flex flex-wrap gap-1 pt-0.5">
          <Button
            variant="primary"
            size="xs"
            disabled={isGeneratingCaps}
            onClick={() => void handleGenerateCaptions()}
            className="flex-1"
          >
            {isGeneratingCaps ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Captions className="h-3 w-3" />
            )}
            From Transcript
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => fileInputRef.current?.click()}
            title="Import .srt subtitles"
          >
            <Upload className="h-3 w-3" />
            SRT
          </Button>
          <Button
            variant="secondary"
            size="xs"
            disabled={textOverlays.length === 0}
            onClick={handleExportSrt}
            title="Export overlays as .srt"
          >
            <Download className="h-3 w-3" />
            SRT
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".srt,text/plain"
            className="hidden"
            onChange={(e) => {
              handleImportSrtFile(e.target.files?.[0] ?? null)
              e.target.value = ''
            }}
          />
        </div>

        {statusMsg && <p className="text-[10.5px] text-emerald-300">{statusMsg}</p>}
        {errorMsg && <p className="text-[10.5px] text-red-300">{errorMsg}</p>}
      </div>

      {/* Overlay list */}
      {textOverlays.length === 0 ? (
        <p className="text-[11px] text-[#7c879b]">
          No text overlays yet. Add a Title, Quote, or Caption at the playhead, import an SRT file,
          or generate captions from completed Whisper transcripts.
        </p>
      ) : (
        <div className="space-y-1.5">
          {textOverlays
            .slice()
            .sort((a, b) => a.startUs - b.startUs)
            .map((ov) => {
              const active = ov.id === selectedId
              return (
                <div
                  key={ov.id}
                  onClick={() => {
                    setSelectedId(ov.id)
                    setPlayheadUs(ov.startUs)
                  }}
                  className={`cursor-pointer rounded-md border px-2 py-1.5 text-[11px] transition-colors ${
                    active
                      ? 'border-[#5b7fff]/60 bg-[#1a2234]'
                      : 'border-white/[0.07] bg-[#141821] hover:border-white/[0.14]'
                  } ${ov.enabled ? '' : 'opacity-55'}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-medium text-[#eef1f6]">{ov.text}</span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          updateOverlay(ov.id, { enabled: !ov.enabled })
                        }}
                        title={ov.enabled ? 'Hide overlay' : 'Show overlay'}
                        className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-white/[0.08] hover:text-white"
                      >
                        {ov.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleDeleteOverlay(ov.id)
                        }}
                        title="Delete overlay"
                        className="flex h-5 w-5 items-center justify-center rounded text-[#8d98ab] hover:bg-red-500/20 hover:text-red-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between font-mono text-[9.5px] text-[#7c879b]">
                    <span>
                      {formatTimelineTimecode(ov.startUs)} → {formatTimelineTimecode(ov.endUs)}
                    </span>
                    <span className="uppercase">{ov.kind}</span>
                  </div>
                </div>
              )
            })}
        </div>
      )}

      {/* Selected overlay editor */}
      {selectedOverlay && (
        <div className="space-y-2 border-t border-white/[0.06] pt-3 text-[10.5px] text-[#98a3b5]">
          <label className="block space-y-1">
            <span>Text (UTF-8 / English / हिंदी / Hinglish)</span>
            <textarea
              rows={2}
              maxLength={500}
              value={selectedOverlay.text}
              onChange={(e) => updateOverlay(selectedOverlay.id, { text: e.target.value })}
              className="w-full rounded border border-white/[0.1] bg-[#0a0c11] px-2 py-1 text-[11.5px] text-[#f1f4f9]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span>Start (s)</span>
              <input
                type="number"
                min={0}
                step={0.1}
                value={(selectedOverlay.startUs / 1_000_000).toFixed(2)}
                onChange={(e) => {
                  const sec = Math.max(0, Number(e.target.value) || 0)
                  updateOverlay(selectedOverlay.id, { startUs: Math.round(sec * 1_000_000) })
                }}
                className="h-7 w-full rounded border border-white/[0.1] bg-[#0a0c11] px-2 font-mono text-[11px] text-[#f1f4f9]"
              />
            </label>
            <label className="space-y-1">
              <span>End (s)</span>
              <input
                type="number"
                min={0.1}
                step={0.1}
                value={(selectedOverlay.endUs / 1_000_000).toFixed(2)}
                onChange={(e) => {
                  const sec = Math.max(0.1, Number(e.target.value) || 0.1)
                  updateOverlay(selectedOverlay.id, { endUs: Math.round(sec * 1_000_000) })
                }}
                className="h-7 w-full rounded border border-white/[0.1] bg-[#0a0c11] px-2 font-mono text-[11px] text-[#f1f4f9]"
              />
            </label>
            <label className="space-y-1">
              <span>Kind</span>
              <select
                value={selectedOverlay.kind}
                onChange={(e) =>
                  updateOverlay(selectedOverlay.id, { kind: e.target.value as TextOverlayKind })
                }
                className="h-7 w-full rounded border border-white/[0.1] bg-[#0a0c11] px-1.5 text-[11px] text-[#f1f4f9]"
              >
                {TEXT_OVERLAY_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span>Alignment</span>
              <select
                value={selectedOverlay.alignment}
                onChange={(e) =>
                  updateOverlay(selectedOverlay.id, {
                    alignment: e.target.value as TextOverlayAlignment
                  })
                }
                className="h-7 w-full rounded border border-white/[0.1] bg-[#0a0c11] px-1.5 text-[11px] text-[#f1f4f9]"
              >
                {TEXT_OVERLAY_ALIGNMENTS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span>Font Size ({selectedOverlay.fontSize}px)</span>
              <input
                type="range"
                min={12}
                max={120}
                value={selectedOverlay.fontSize}
                onChange={(e) =>
                  updateOverlay(selectedOverlay.id, { fontSize: Number(e.target.value) })
                }
                className="w-full"
              />
            </label>
            <label className="space-y-1">
              <span>Text Color</span>
              <input
                type="color"
                value={selectedOverlay.colorHex}
                onChange={(e) => updateOverlay(selectedOverlay.id, { colorHex: e.target.value })}
                className="h-7 w-full cursor-pointer rounded border border-white/[0.1] bg-[#0a0c11] p-0.5"
              />
            </label>
            <label className="space-y-1">
              <span>Position X ({Math.round(selectedOverlay.positionX * 100)}%)</span>
              <input
                type="range"
                min={0.05}
                max={0.95}
                step={0.01}
                value={selectedOverlay.positionX}
                onChange={(e) =>
                  updateOverlay(selectedOverlay.id, { positionX: Number(e.target.value) })
                }
                className="w-full"
              />
            </label>
            <label className="space-y-1">
              <span>Position Y ({Math.round(selectedOverlay.positionY * 100)}%)</span>
              <input
                type="range"
                min={0.06}
                max={0.94}
                step={0.01}
                value={selectedOverlay.positionY}
                onChange={(e) =>
                  updateOverlay(selectedOverlay.id, { positionY: Number(e.target.value) })
                }
                className="w-full"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span>Background Opacity ({Math.round(selectedOverlay.backgroundOpacity * 100)}%)</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={selectedOverlay.backgroundOpacity}
              onChange={(e) =>
                updateOverlay(selectedOverlay.id, { backgroundOpacity: Number(e.target.value) })
              }
              className="w-full"
            />
          </label>
        </div>
      )}
    </div>
  )
}
