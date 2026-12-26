import { useEffect, useState } from 'react'
import { Film, Minus, Square, Copy, X } from 'lucide-react'
import { APP_INFO } from '@shared/constants'
import { ROUTE_METADATA, type AppRoute } from '@shared/routes'
import { useProjectStore } from '../store/projectStore'
import { bridge } from '../lib/bridge'
import { Badge } from './ui/Badge'

interface TopBarProps {
  activeRoute: AppRoute
}

export function TopBar({ activeRoute }: TopBarProps) {
  const [isMaximized, setIsMaximized] = useState(false)
  const activeProject = useProjectStore((state) => state.activeProject)
  const isDirty = useProjectStore((state) => state.isDirty)

  useEffect(() => {
    let mounted = true
    void bridge.getWindowState().then((res) => {
      if (mounted && res.ok) {
        setIsMaximized(res.data.isMaximized)
      }
    })
    const unsubscribe = bridge.onWindowStateChanged((state) => {
      setIsMaximized(state.isMaximized)
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  return (
    <header className="app-drag-region flex h-10 shrink-0 items-center justify-between border-b border-white/[0.07] bg-[#0e1116] pl-3 select-none">
      {/* Left: Brand & current view context */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-br from-[#6384f5] to-[#415cd1] shadow-sm shadow-[#6384f5]/25">
            <Film className="h-3.5 w-3.5 text-white" strokeWidth={2.2} />
          </div>
          <span className="text-[13px] font-semibold tracking-tight text-[#eef1f6]">
            {APP_INFO.name}
          </span>
        </div>

        <span className="h-3.5 w-px bg-white/[0.1]" aria-hidden="true" />

        <span className="truncate text-[12px] text-[#98a2b3]">
          {ROUTE_METADATA[activeRoute].label}
        </span>

        <Badge tone="accent" className="hidden sm:inline-flex py-0">
          {APP_INFO.phase} · {APP_INFO.currentMilestone}
        </Badge>
      </div>

      {/* Center: Live active project indicator */}
      <div className="hidden md:flex items-center gap-2 min-w-0 px-3 text-[11.5px]">
        {activeProject ? (
          <>
            <span className="truncate max-w-[260px] font-medium text-[#c8cfdc]">
              {activeProject.name}
            </span>
            {isDirty ? (
              <span className="inline-flex items-center gap-1 text-amber-300">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                Unsaved
              </span>
            ) : (
              <span className="text-[#667085]">Saved</span>
            )}
          </>
        ) : (
          <span className="text-[#667085]">No project loaded</span>
        )}
      </div>

      {/* Right: Custom Windows frame controls via validated IPC */}
      <div className="app-no-drag flex h-full items-center">
        <button
          type="button"
          onClick={() => void bridge.minimizeWindow()}
          aria-label="Minimize window"
          title="Minimize"
          className="flex h-full w-11 items-center justify-center text-[#98a2b3] transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#6384f5]"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void bridge.toggleMaximizeWindow()}
          aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
          title={isMaximized ? 'Restore' : 'Maximize'}
          className="flex h-full w-11 items-center justify-center text-[#98a2b3] transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#6384f5]"
        >
          {isMaximized ? (
            <Copy className="h-3 w-3 -scale-x-100" />
          ) : (
            <Square className="h-3 w-3" />
          )}
        </button>
        <button
          type="button"
          onClick={() => void bridge.closeWindow()}
          aria-label="Close window"
          title="Close"
          className="flex h-full w-11 items-center justify-center text-[#98a2b3] transition-colors hover:bg-[#e5484d] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#e5484d]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </header>
  )
}
