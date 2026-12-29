import { CheckCircle2, AlertCircle, ShieldCheck, Loader2 } from 'lucide-react'
import { APP_INFO } from '@shared/constants'
import type { SystemDiagnostics } from '@shared/schemas'

interface StatusBarProps {
  diagnostics: SystemDiagnostics | null
  diagnosticsError: string | null
  isLoading: boolean
  onOpenSettings: () => void
}

export function StatusBar({
  diagnostics,
  diagnosticsError,
  isLoading,
  onOpenSettings
}: StatusBarProps) {
  const mediaToolsReady =
    diagnostics !== null && diagnostics.ffmpeg.available && diagnostics.ffprobe.available

  return (
    <footer className="flex h-6 shrink-0 items-center justify-between border-t border-white/[0.065] bg-[#0a0c10] px-3 text-[10.5px] text-[#7c879b] select-none">
      <div className="flex items-center gap-3 min-w-0">
        <span className="truncate">
          {APP_INFO.currentMilestone} · {APP_INFO.currentMilestoneTitle}
        </span>
        <span className="h-3 w-px bg-white/[0.08]" aria-hidden="true" />
        <span className="flex items-center gap-1 text-emerald-400/90">
          <ShieldCheck className="h-3 w-3" />
          Sandboxed IPC
        </span>
      </div>

      <button
        type="button"
        onClick={onOpenSettings}
        className="flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-white/[0.06] hover:text-[#eef1f6] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#6384f5]"
        title="View local toolchain diagnostics in Settings"
      >
        {isLoading ? (
          <>
            <Loader2 className="h-3 w-3 animate-spin text-[#8c96a7]" />
            <span>Checking FFmpeg…</span>
          </>
        ) : diagnosticsError ? (
          <>
            <AlertCircle className="h-3 w-3 text-amber-400" />
            <span>Diagnostics unavailable</span>
          </>
        ) : mediaToolsReady ? (
          <>
            <CheckCircle2 className="h-3 w-3 text-emerald-400" />
            <span>FFmpeg &amp; FFprobe detected</span>
          </>
        ) : (
          <>
            <AlertCircle className="h-3 w-3 text-amber-400" />
            <span>Media tools missing on PATH</span>
          </>
        )}
      </button>
    </footer>
  )
}
