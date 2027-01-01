import type { ReactNode } from 'react'
import type { AppRoute } from '@shared/routes'
import type { SystemDiagnostics } from '@shared/schemas'
import { TopBar } from './TopBar'
import { StatusBar } from './StatusBar'

interface AppShellProps {
  activeRoute: AppRoute
  navigationLocked?: boolean
  onSelectRoute: (route: AppRoute) => void
  diagnostics: SystemDiagnostics | null
  diagnosticsError: string | null
  isDiagnosticsLoading: boolean
  children: ReactNode
}

export function AppShell({
  activeRoute,
  navigationLocked,
  onSelectRoute,
  diagnostics,
  diagnosticsError,
  isDiagnosticsLoading,
  children
}: AppShellProps) {
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#111214] text-[#eef1f6]">
      <TopBar activeRoute={activeRoute} onSelectRoute={onSelectRoute} navigationLocked={navigationLocked} />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#111214]">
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
