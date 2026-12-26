import { useCallback, useEffect, useState } from 'react'
import type { AppRoute } from '@shared/routes'
import type { SystemDiagnostics } from '@shared/schemas'
import { bridge } from './lib/bridge'
import { AppShell } from './components/AppShell'
import { HomeView } from './views/HomeView'
import { EditorShellView } from './views/EditorShellView'
import { SettingsView } from './views/SettingsView'

export function App() {
  const [activeRoute, setActiveRoute] = useState<AppRoute>('home')
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null)
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const [isDiagnosticsLoading, setIsDiagnosticsLoading] = useState(true)

  const loadDiagnostics = useCallback(async (): Promise<void> => {
    setIsDiagnosticsLoading(true)
    setDiagnosticsError(null)
    try {
      const result = await bridge.getDiagnostics()
      if (result.ok) {
        setDiagnostics(result.data)
      } else {
        setDiagnosticsError(`${result.error.code}: ${result.error.message}`)
      }
    } catch (error) {
      setDiagnosticsError(
        error instanceof Error ? error.message : 'Unable to reach Electron main process.'
      )
    } finally {
      setIsDiagnosticsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDiagnostics()
  }, [loadDiagnostics])

  return (
    <AppShell
      activeRoute={activeRoute}
      onSelectRoute={setActiveRoute}
      diagnostics={diagnostics}
      diagnosticsError={diagnosticsError}
      isDiagnosticsLoading={isDiagnosticsLoading}
    >
      {activeRoute === 'home' && <HomeView onNavigate={setActiveRoute} />}
      {activeRoute === 'editor' && <EditorShellView onBackHome={() => setActiveRoute('home')} />}
      {activeRoute === 'settings' && (
        <SettingsView
          diagnostics={diagnostics}
          diagnosticsError={diagnosticsError}
          isLoading={isDiagnosticsLoading}
          onRefresh={() => void loadDiagnostics()}
        />
      )}
    </AppShell>
  )
}
