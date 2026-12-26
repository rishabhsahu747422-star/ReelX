import {
  FolderOpen,
  Undo2,
  Redo2,
  Download,
  Film,
  MonitorPlay,
  SlidersHorizontal,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  Scissors,
  Video,
  AudioWaveform,
  ArrowLeft
} from 'lucide-react'
import { SUPPORTED_MEDIA_EXTENSIONS } from '@shared/constants'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'

interface EditorShellViewProps {
  onBackHome: () => void
}

/**
 * Structural foundation of the SRS §3.3 editor workspace.
 * Contains no mock media, simulated playback, or non-functional export actions.
 */
export function EditorShellView({ onBackHome }: EditorShellViewProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b0f]">
      {/* Editor Sub-toolbar */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/[0.07] bg-[#0f1218] px-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button variant="ghost" size="sm" onClick={onBackHome} title="Return to Home">
            <ArrowLeft className="h-3.5 w-3.5" />
            Home
          </Button>
          <span className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />
          <span className="truncate text-[12.5px] font-medium text-[#cfd6e3]">
            Untitled Workspace
          </span>
          <Badge tone="planned">Layout Preview · M1</Badge>
        </div>

        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" disabled title="Undo is planned for Milestone M5">
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="sm" disabled title="Redo is planned for Milestone M5">
            <Redo2 className="h-3.5 w-3.5" />
          </Button>
          <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />
          <Button
            variant="secondary"
            size="sm"
            disabled
            title="Real FFmpeg MP4 export is planned for Milestone M7"
          >
            <Download className="h-3.5 w-3.5" />
            Export (M7)
          </Button>
        </div>
      </div>

      {/* Upper Studio Region: Media Bin | Preview Monitor | Inspector */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-px bg-white/[0.07] lg:grid-cols-[270px_minmax(0,1fr)_280px]">
        {/* Left Panel: Media Bin */}
        <section
          aria-label="Media Bin"
          className="flex min-h-0 flex-col bg-[#0f1218]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
              <FolderOpen className="h-3.5 w-3.5 text-[#7c8698]" />
              Media Bin
            </div>
            <Badge tone="planned" className="px-1.5 py-0 text-[10px]">
              M3
            </Badge>
          </div>

          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.07] bg-[#141820] text-[#667085]">
              <Film className="h-4.5 w-4.5" />
            </div>
            <div className="space-y-1">
              <p className="text-[12.5px] font-medium text-[#c8cfdc]">No assets imported</p>
              <p className="text-[11.5px] text-[#768092] leading-relaxed">
                Native file import, FFprobe metadata, and thumbnails will arrive in Milestone M3.
              </p>
            </div>
            <div className="mt-1 rounded-lg border border-white/[0.06] bg-[#0c0e13] px-3 py-2 text-[10.5px] font-mono text-[#768092]">
              {SUPPORTED_MEDIA_EXTENSIONS.video.join(' · ')}
            </div>
          </div>
        </section>

        {/* Center Panel: Preview Monitor */}
        <section
          aria-label="Preview Monitor"
          className="flex min-h-0 flex-col bg-[#0a0c10]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#0f1218] px-3">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
              <MonitorPlay className="h-3.5 w-3.5 text-[#7c8698]" />
              Preview
            </div>
            <Badge tone="planned" className="px-1.5 py-0 text-[10px]">
              M4 / M6
            </Badge>
          </div>

          <div className="flex min-h-0 flex-1 items-center justify-center p-5">
            <div className="flex aspect-video w-full max-w-2xl flex-col items-center justify-center gap-2.5 rounded-lg border border-white/[0.07] bg-[#050608] text-center shadow-inner">
              <MonitorPlay className="h-7 w-7 text-[#3f4756]" strokeWidth={1.5} />
              <p className="text-[12.5px] font-medium text-[#8c96a7]">
                Preview surface ready for integration
              </p>
              <p className="max-w-xs text-[11.5px] text-[#5d6676]">
                Source playback and seeking are planned for Milestone M4; timeline playback for M6.
              </p>
            </div>
          </div>

          {/* Disabled Transport Bar */}
          <div className="flex h-11 shrink-0 items-center justify-between border-t border-white/[0.06] bg-[#0f1218] px-4">
            <span className="font-mono text-[11.5px] tabular-nums text-[#667085]">
              00:00:00:00
            </span>

            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" disabled title="Jump back (M4)">
                <SkipBack className="h-3.5 w-3.5" />
              </Button>
              <Button variant="secondary" size="sm" disabled title="Playback unavailable in M1 (M4)">
                <Play className="h-3.5 w-3.5" />
              </Button>
              <Button variant="ghost" size="sm" disabled title="Jump forward (M4)">
                <SkipForward className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="flex items-center gap-2 text-[#5d6676]">
              <Volume2 className="h-3.5 w-3.5" />
              <span className="text-[11px] font-mono tabular-nums">--%</span>
            </div>
          </div>
        </section>

        {/* Right Panel: Inspector */}
        <section
          aria-label="Inspector"
          className="flex min-h-0 flex-col bg-[#0f1218]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#7c8698]" />
              Inspector
            </div>
            <Badge tone="planned" className="px-1.5 py-0 text-[10px]">
              M3–M5
            </Badge>
          </div>

          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-5 text-center">
            <SlidersHorizontal className="h-5 w-5 text-[#495264]" />
            <p className="text-[12.5px] font-medium text-[#c8cfdc]">Nothing selected</p>
            <p className="text-[11.5px] text-[#768092] leading-relaxed">
              Only functional properties for selected assets and timeline clips will appear here.
            </p>
          </div>
        </section>
      </div>

      {/* Bottom Panel: Timeline Region */}
      <section
        aria-label="Timeline"
        className="flex h-52 shrink-0 flex-col border-t border-white/[0.08] bg-[#0d1016]"
      >
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#101319] px-3">
          <div className="flex items-center gap-2.5">
            <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#aeb7c6]">
              Timeline
            </span>
            <Badge tone="planned" className="px-1.5 py-0 text-[10px]">
              Core editing · M5
            </Badge>
          </div>

          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" disabled title="Split at playhead is planned for M5">
              <Scissors className="h-3.5 w-3.5" />
              Split
            </Button>
          </div>
        </div>

        {/* Ruler placeholder */}
        <div className="flex h-6 shrink-0 border-b border-white/[0.06] bg-[#0b0d12]">
          <div className="w-28 shrink-0 border-r border-white/[0.06]" />
          <div className="flex flex-1 items-center px-3 font-mono text-[10px] text-[#5d6676]">
            Time ruler (integer microsecond model, rational FPS snapping in M5)
          </div>
        </div>

        {/* Empty Track Lanes */}
        <div className="flex flex-1 flex-col divide-y divide-white/[0.05] overflow-hidden">
          <div className="flex flex-1 min-h-0">
            <div className="flex w-28 shrink-0 items-center gap-2 border-r border-white/[0.06] bg-[#101319] px-3 text-[11.5px] text-[#98a2b3]">
              <Video className="h-3.5 w-3.5 text-[#6384f5]/70" />
              <span>Video 1</span>
            </div>
            <div className="flex flex-1 items-center px-4 text-[11.5px] text-[#586274]">
              Empty track lane — clip placement, trimming, and splitting arrive in M5.
            </div>
          </div>

          <div className="flex flex-1 min-h-0">
            <div className="flex w-28 shrink-0 items-center gap-2 border-r border-white/[0.06] bg-[#101319] px-3 text-[11.5px] text-[#98a2b3]">
              <AudioWaveform className="h-3.5 w-3.5 text-emerald-400/65" />
              <span>Audio 1</span>
            </div>
            <div className="flex flex-1 items-center px-4 text-[11.5px] text-[#586274]">
              Empty audio track lane — no media loaded.
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
