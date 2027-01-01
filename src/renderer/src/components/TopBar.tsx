import { useEffect, useState } from 'react'
import { Film, Minus, Square, Copy, X } from 'lucide-react'
import { APP_INFO } from '@shared/constants'
import { ROUTE_METADATA, type AppRoute } from '@shared/routes'
import { useProjectStore } from '../store/projectStore'
import { bridge } from '../lib/bridge'

interface TopBarProps {
  activeRoute: AppRoute
  navigationLocked?: boolean
  onSelectRoute: (route: AppRoute) => void
}

export function TopBar({ activeRoute, onSelectRoute, navigationLocked }: TopBarProps) {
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
    <header className="app-drag-region flex h-10 shrink-0 items-center justify-between border-b border-white/[0.065] bg-[#17181C] pl-3 select-none">
      {/* Left: Brand & current view context */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-5.5 w-5.5 items-center justify-center rounded-[6px] bg-[#C4F135]">
            <Film className="h-3 w-3 text-[#0D0E10]" strokeWidth={2.4} />
          </div>
          <span className="text-[12.5px] font-semibold tracking-tight text-[#F4F5F6]">
            {APP_INFO.name}
          </span>
        </div>

        <span className="h-3.5 w-px bg-white/[0.08]" aria-hidden="true" />

        {(activeRoute === 'workflow' || activeRoute === 'studio' || activeRoute === 'editor') && <span className="truncate text-[11.5px] text-[#A3A8B3]">{ROUTE_METADATA[activeRoute].label}</span>}

        <nav className="app-no-drag flex gap-1" aria-label="Main navigation">
          {(['home', 'library', 'settings'] as const).map(route => <button key={route} type="button" disabled={navigationLocked} aria-current={activeRoute===route?'page':undefined} className={'studio-nav '+(activeRoute===route?'active':'')} onClick={()=>onSelectRoute(route)}>{ROUTE_METADATA[route].label}</button>)}
        </nav>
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
          className="flex h-full w-11 items-center justify-center text-[#98a2b3] transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#C4F135]"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void bridge.toggleMaximizeWindow()}
          aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
          title={isMaximized ? 'Restore' : 'Maximize'}
          className="flex h-full w-11 items-center justify-center text-[#98a2b3] transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#C4F135]"
        >
          {isMaximized ? (
            <Copy className="h-3 w-3 -scale-x-100" />
          ) : (
            <Square className="h-3 w-3" />
          )}
        </button>
        <button
          type="button"
          disabled={navigationLocked}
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
