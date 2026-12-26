import type { ReactNode } from 'react'
import type { AppRoute } from '@shared/routes'
import type { SystemDiagnostics } from '@shared/schemas'
import { TopBar } from './TopBar'
import { SidebarNav } from './SidebarNav'
import { StatusBar } from './StatusBar'

interface AppShellProps {
  activeRoute: AppRoute
  onSelectRoute: (route: AppRoute) => void
  diagnostics: SystemDiagnostics | null
  diagnosticsError: string | null
  isDiagnosticsLoading: boolean
  children: ReactNode
}

export function AppShell({
  activeRoute,
  onSelectRoute,
  diagnostics,
  diagnosticsError,
  isDiagnosticsLoading,
  children
}: AppShellProps) {
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#0b0d11] text-[#eef1f6]">
      <TopBar activeRoute={activeRoute} />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <SidebarNav activeRoute={activeRoute} onSelectRoute={onSelectRoute} />
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0d11]">
          {children}
        </main>
      </div>

      <StatusBar
        diagnostics={diagnostics}
        diagnosticsError={diagnosticsError}
        isLoading={isDiagnosticsLoading}
        onOpenSettings={() => onSelectRoute('settings')}
      />
    </div>
  )
}
