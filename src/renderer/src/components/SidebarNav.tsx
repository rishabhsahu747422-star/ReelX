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
  { route: 'editor', icon: Clapperboard },
  { route: 'settings', icon: Settings }
]

export function SidebarNav({ activeRoute, onSelectRoute }: SidebarNavProps) {
  return (
    <nav
      aria-label="Primary navigation"
      className="flex w-16 shrink-0 flex-col items-center justify-between border-r border-white/[0.07] bg-[#0e1116] py-3"
    >
      <div className="flex flex-col items-center gap-1.5">
        {NAV_ITEMS.slice(0, 2).map(({ route, icon: Icon }) => {
          const isActive = activeRoute === route
          return (
            <button
              key={route}
              type="button"
              onClick={() => onSelectRoute(route)}
              title={ROUTE_METADATA[route].description}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex h-12 w-12 flex-col items-center justify-center gap-1 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6384f5]/70 ${
                isActive
                  ? 'bg-[#6384f5]/15 text-[#eef1f6]'
                  : 'text-[#8c96a7] hover:bg-white/[0.05] hover:text-[#dce2ec]'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-[-8px] h-5 w-[3px] rounded-r-full bg-[#6384f5]"
                />
              )}
              <Icon className="h-[18px] w-[18px]" strokeWidth={isActive ? 2.1 : 1.75} />
              <span className="text-[10px] font-medium leading-none">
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
        className={`group relative flex h-12 w-12 flex-col items-center justify-center gap-1 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6384f5]/70 ${
          activeRoute === 'settings'
            ? 'bg-[#6384f5]/15 text-[#eef1f6]'
            : 'text-[#8c96a7] hover:bg-white/[0.05] hover:text-[#dce2ec]'
        }`}
      >
        {activeRoute === 'settings' && (
          <span
            aria-hidden="true"
            className="absolute left-[-8px] h-5 w-[3px] rounded-r-full bg-[#6384f5]"
          />
        )}
        <Settings className="h-[18px] w-[18px]" strokeWidth={activeRoute === 'settings' ? 2.1 : 1.75} />
        <span className="text-[10px] font-medium leading-none">
          {ROUTE_METADATA.settings.label}
        </span>
      </button>
    </nav>
  )
}
