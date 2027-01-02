import type { ComponentType } from 'react'
import { Home, Clapperboard, Settings } from 'lucide-react'
import { ROUTE_METADATA, type AppRoute } from '@shared/routes'

interface SidebarNavProps {
  activeRoute: AppRoute
  onSelectRoute: (route: AppRoute) => void
}

const NAV_ITEMS: Array<{
  route: AppRoute
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
}> = [
  { route: 'home', icon: Home },
  { route: 'editor', icon: Clapperboard }
]

export function SidebarNav({ activeRoute, onSelectRoute }: SidebarNavProps) {
  return (
    <nav
      aria-label="Primary navigation"
      className="flex w-13 shrink-0 flex-col items-center justify-between border-r border-white/[0.065] bg-[#17181C] py-2.5"
    >
      <div className="flex flex-col items-center gap-1">
        {NAV_ITEMS.map(({ route, icon: Icon }) => {
          const isActive = activeRoute === route
          return (
            <button
              key={route}
              type="button"
              onClick={() => onSelectRoute(route)}
              title={ROUTE_METADATA[route].description}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex h-10 w-10 flex-col items-center justify-center gap-0.5 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C4F135]/70 ${
                isActive
                  ? 'bg-[#C4F135]/16 text-[#eef2ff]'
                  : 'text-[#7f8a9d] hover:bg-white/[0.055] hover:text-[#e3e8f2]'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute -left-1.5 h-4 w-[2.5px] rounded-r-full bg-[#C4F135]"
                />
              )}
              <Icon className="h-[17px] w-[17px]" strokeWidth={isActive ? 2.1 : 1.75} />
              <span className="text-[9px] font-medium leading-none">
                {ROUTE_METADATA[route].label}
              </span>
            </button>
          )
        })}
      </div>

      <button
        type="button"
        onClick={() => onSelectRoute('settings')}
        title={ROUTE_METADATA.settings.description}
        aria-current={activeRoute === 'settings' ? 'page' : undefined}
        className={`group relative flex h-10 w-10 flex-col items-center justify-center gap-0.5 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C4F135]/70 ${
          activeRoute === 'settings'
            ? 'bg-[#C4F135]/16 text-[#eef2ff]'
            : 'text-[#7f8a9d] hover:bg-white/[0.055] hover:text-[#e3e8f2]'
        }`}
      >
        {activeRoute === 'settings' && (
          <span
            aria-hidden="true"
            className="absolute -left-1.5 h-4 w-[2.5px] rounded-r-full bg-[#C4F135]"
          />
        )}
        <Settings className="h-[17px] w-[17px]" strokeWidth={activeRoute === 'settings' ? 2.1 : 1.75} />
        <span className="text-[9px] font-medium leading-none">
          {ROUTE_METADATA.settings.label}
        </span>
      </button>
    </nav>
  )
}
