import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppRoute } from '@shared/routes'
import type { ProjectSettings } from '@shared/project'
import type { SystemDiagnostics } from '@shared/schemas'
import { isEditableElement } from '@shared/preview'
import { bridge } from './lib/bridge'
import { mediaActions } from './lib/mediaActions'
import { projectActions } from './lib/projectActions'
import { timelineActions } from './lib/timelineActions'
import { useProjectStore } from './store/projectStore'
import { useTimelineStore } from './store/timelineStore'
import { AppShell } from './components/AppShell'
import { NewProjectDialog } from './components/modals/NewProjectDialog'
import { UnsavedChangesDialog } from './components/modals/UnsavedChangesDialog'
import { HomeView } from './views/HomeView'
import { EditorShellView } from './views/EditorShellView'
import { SettingsView } from './views/SettingsView'

type PendingAction =
  | { type: 'new-project'; label: string }
  | { type: 'open-dialog'; label: string }
  | { type: 'open-recent'; filePath: string; label: string }
  | { type: 'close-window'; label: string }

export function App() {
  const [activeRoute, setActiveRoute] = useState<AppRoute>('home')
  const busyRef = useRef(false)
  const handleStudioBusyChange = useCallback((busy: boolean) => { busyRef.current = busy }, [])
  const selectRoute = useCallback((route: AppRoute) => {
    if (busyRef.current) { useProjectStore.getState().setError('Finish or cancel the active generation/export before leaving the studio.'); return }
    setActiveRoute(route)
  }, [])
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null)
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const [isDiagnosticsLoading, setIsDiagnosticsLoading] = useState(true)
  const [isNewProjectOpen, setIsNewProjectOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const [recoveryBanner, setRecoveryBanner] = useState<{
    projectId: string
    projectName: string
    savedAt: string
    clipCount: number
    overlayCount: number
  } | null>(null)

  const activeProject = useProjectStore((state) => state.activeProject)
  const isDirty = useProjectStore((state) => state.isDirty)
  const isLoadingProject = useProjectStore((state) => state.isLoadingProject)
  const isSaving = useProjectStore((state) => state.isSaving)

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
    void projectActions.refreshRecent()
    void bridge.autosave
      .listSnapshots()
      .then((res) => {
        if (res.ok && res.data.length > 0) {
          setRecoveryBanner(res.data[0]!)
        }
      })
      .catch(() => undefined)
  }, [loadDiagnostics])

  // Non-destructive crash-recovery autosave every 30s when dirty (never overwrites .reelx.json).
  useEffect(() => {
    if (!activeProject || !isDirty) return
    const timer = window.setInterval(() => {
      const state = useProjectStore.getState()
      if (!state.activeProject || !state.isDirty) return
      void bridge.autosave
        .saveSnapshot({
          project: state.activeProject,
          originalFilePath: state.activeFilePath,
          clipEffects: state.clipEffects,
          textOverlays: state.textOverlays
        })
        .catch(() => undefined)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [activeProject, isDirty])

  const handleRestoreRecovery = async (): Promise<void> => {
    if (!recoveryBanner) return
    const res = await bridge.autosave.loadSnapshot({ projectId: recoveryBanner.projectId })
    if (res.ok && res.data) {
      const snap = res.data
      useProjectStore.getState().setLoadedProject(snap.project, snap.originalFilePath ?? '', 'Recovered unsaved draft')
      useProjectStore.getState().setLoadedEffects(snap.clipEffects, true)
      useProjectStore.getState().setTextOverlays(snap.textOverlays)
      setRecoveryBanner(null)
      setActiveRoute('editor')
    } else {
      setRecoveryBanner(null)
    }
  }

  const handleDiscardRecovery = async (): Promise<void> => {
    if (!recoveryBanner) return
    await bridge.autosave.discardSnapshot({ projectId: recoveryBanner.projectId }).catch(() => undefined)
    setRecoveryBanner(null)
  }

  // Keep main-process close guard synchronized with renderer dirty flag.
  useEffect(() => {
    void projectActions.syncDirtyState(isDirty)
  }, [isDirty])

  // Intercept native window close (X button, Alt+F4, taskbar close) when unsaved changes exist.
  useEffect(() => {
    return bridge.onWindowCloseRequested(() => {
      setPendingAction({ type: 'close-window', label: 'closing ReelX' })
    })
  }, [])

  const executeAction = useCallback(async (action: PendingAction): Promise<void> => {
    if (action.type === 'new-project') {
      setIsNewProjectOpen(true)
      return
    }
    if (action.type === 'open-dialog') {
      const opened = await projectActions.openProjectWithDialog()
      if (opened) {
        setActiveRoute('editor')
      }
      return
    }
    if (action.type === 'open-recent') {
      const opened = await projectActions.openProjectByPath(action.filePath)
      if (opened) {
        setActiveRoute('editor')
      }
      return
    }
    if (action.type === 'close-window') {
      await bridge.forceCloseWindow()
    }
  }, [])

  const runWithUnsavedGuard = useCallback(
    (action: PendingAction): void => {
      if (busyRef.current && action.type !== 'close-window') {
        useProjectStore.getState().setError('Finish or cancel the active generation/export before changing projects.')
        return
      }
      if (useProjectStore.getState().isDirty) {
        setPendingAction(action)
      } else {
        void executeAction(action)
      }
    },
    [executeAction]
  )

  const handleRequestNewProject = useCallback((): void => {
    runWithUnsavedGuard({ type: 'new-project', label: 'creating a new project' })
  }, [runWithUnsavedGuard])

  const handleRequestOpenDialog = useCallback((): void => {
    runWithUnsavedGuard({ type: 'open-dialog', label: 'opening another project' })
  }, [runWithUnsavedGuard])

  const handleRequestOpenRecent = useCallback(
    (filePath: string): void => {
      runWithUnsavedGuard({
        type: 'open-recent',
        filePath,
        label: 'opening another project'
      })
    },
    [runWithUnsavedGuard]
  )

  const handleCreateProject = useCallback(
    async (params: { name: string; directory: string; settings: ProjectSettings }) => {
      const result = await projectActions.createProject(params)
      if (result.ok) {
        setIsNewProjectOpen(false)
        setActiveRoute('editor')
      }
      return result
    },
    []
  )

  const handleSave = useCallback(async (): Promise<void> => {
    await projectActions.saveActiveProject()
  }, [])

  const handleSaveAs = useCallback(async (): Promise<void> => {
    await projectActions.saveActiveProjectAs()
  }, [])

  const handleImportMedia = useCallback(async (): Promise<void> => {
    setActiveRoute('editor')
    await mediaActions.importMediaWithDialog()
  }, [])

  const handleConfirmSaveAndContinue = useCallback(async (): Promise<void> => {
    const action = pendingAction
    if (!action) return
    const saved = await projectActions.saveActiveProject()
    if (!saved) return
    setPendingAction(null)
    await executeAction(action)
  }, [executeAction, pendingAction])

  const handleConfirmDiscardAndContinue = useCallback(async (): Promise<void> => {
    const action = pendingAction
    if (!action) return
    setPendingAction(null)
    if (action.type === 'close-window') {
      await projectActions.syncDirtyState(false)
    }
    await executeAction(action)
  }, [executeAction, pendingAction])

  // Keyboard shortcuts: Ctrl+S/O/N/Z/Y/C/X/V/D/A, Delete/Shift+Delete, S, +/-, [/]
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (busyRef.current) return
      const editingText = isEditableElement(event.target)

      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase()

        if (key === 's' && event.shiftKey) {
          event.preventDefault()
          if (useProjectStore.getState().activeProject) {
            void handleSaveAs()
          }
        } else if (key === 's') {
          event.preventDefault()
          if (useProjectStore.getState().activeProject) {
            void handleSave()
          }
        } else if (key === 'o') {
          event.preventDefault()
          handleRequestOpenDialog()
        } else if (key === 'n') {
          event.preventDefault()
          handleRequestNewProject()
        } else if (!editingText && key === 'z' && event.shiftKey) {
          event.preventDefault()
          timelineActions.redo()
        } else if (!editingText && key === 'z') {
          event.preventDefault()
          timelineActions.undo()
        } else if (!editingText && key === 'y') {
          event.preventDefault()
          timelineActions.redo()
        } else if (!editingText && key === 'c') {
          if (timelineActions.copySelectedClips()) {
            event.preventDefault()
          }
        } else if (!editingText && key === 'x') {
          if (timelineActions.cutSelectedClips()) {
            event.preventDefault()
          }
        } else if (!editingText && key === 'v') {
          if (timelineActions.pasteClipsAtTime()) {
            event.preventDefault()
          }
        } else if (!editingText && key === 'd') {
          event.preventDefault()
          timelineActions.duplicateSelectedClips()
        } else if (!editingText && key === 'a') {
          if (useProjectStore.getState().activeProject) {
            event.preventDefault()
            timelineActions.selectAllClips()
          }
        }
        return
      }

      if (editingText || event.altKey) return

      if (event.key === 'Delete' || event.key === 'Backspace') {
        const handled = event.shiftKey
          ? timelineActions.rippleDeleteSelectedClips()
          : timelineActions.liftDeleteSelectedClips()
        if (handled) event.preventDefault()
      } else if (event.key === 's' || event.key === 'S') {
        event.preventDefault()
        useTimelineStore.getState().toggleSnap()
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        useTimelineStore.getState().zoomIn()
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        useTimelineStore.getState().zoomOut()
      } else if (event.key === '[' || event.key === '{') {
        const delta = event.shiftKey ? 10 : 1
        if (timelineActions.trimSelectedClipByFrames('left', delta)) {
          event.preventDefault()
        }
      } else if (event.key === ']' || event.key === '}') {
        const delta = event.shiftKey ? -10 : -1
        if (timelineActions.trimSelectedClipByFrames('right', delta)) {
          event.preventDefault()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleRequestNewProject, handleRequestOpenDialog, handleSave, handleSaveAs])

  return (
    <AppShell
      activeRoute={activeRoute}
      onSelectRoute={selectRoute}
      diagnostics={diagnostics}
      diagnosticsError={diagnosticsError}
      isDiagnosticsLoading={isDiagnosticsLoading}
    >
      {activeRoute === 'home' && (
        <HomeView
          onNavigate={setActiveRoute}
          onNewProject={handleRequestNewProject}
          onOpenProjectDialog={handleRequestOpenDialog}
          onOpenRecentProject={handleRequestOpenRecent}
          onRefreshRecent={() => void projectActions.refreshRecent()}
          onRemoveRecent={(filePath) => void projectActions.removeRecent(filePath)}
          onImportMedia={() => void handleImportMedia()}
        />
      )}
      {activeRoute === 'editor' && (
        <EditorShellView
          key={activeProject?.id ?? 'no-project'}
          onBackHome={() => selectRoute('home')}
          onBusyChange={handleStudioBusyChange}
          onSave={() => void handleSave()}
          onSaveAs={() => void handleSaveAs()}
          onNewProject={handleRequestNewProject}
          onOpenProjectDialog={handleRequestOpenDialog}
          onImportMedia={() => void mediaActions.importMediaWithDialog()}
        />
      )}
      {activeRoute === 'settings' && (
        <SettingsView
          diagnostics={diagnostics}
          diagnosticsError={diagnosticsError}
          isLoading={isDiagnosticsLoading}
          onRefresh={() => void loadDiagnostics()}
        />
      )}

      <NewProjectDialog
        isOpen={isNewProjectOpen}
        isSubmitting={isLoadingProject}
        onClose={() => setIsNewProjectOpen(false)}
        onCreate={handleCreateProject}
      />

      {recoveryBanner && (
        <div className="fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2 rounded-xl border border-amber-500/40 bg-[#14171f]/95 p-3.5 text-[12px] text-[#eef1f6] shadow-2xl backdrop-blur">
          <div className="font-medium text-amber-200">Unsaved session recovered</div>
          <p className="text-[11px] text-[#aeb8c9]">
            Found autosave for <strong>{recoveryBanner.projectName}</strong> ({recoveryBanner.clipCount} clips,{' '}
            {recoveryBanner.overlayCount} overlays) from{' '}
            {new Date(recoveryBanner.savedAt).toLocaleString()}.
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleDiscardRecovery()}
              className="rounded-md px-2.5 py-1 text-[11px] text-[#98a2b3] hover:bg-white/[0.08] hover:text-white"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={() => void handleRestoreRecovery()}
              className="rounded-md bg-amber-500/90 px-3 py-1 text-[11px] font-medium text-black hover:bg-amber-400"
            >
              Restore
            </button>
          </div>
        </div>
      )}

      <UnsavedChangesDialog
        isOpen={pendingAction !== null}
        projectName={activeProject?.name ?? 'Untitled project'}
        actionLabel={pendingAction?.label ?? 'continuing'}
        isSaving={isSaving}
        onSave={() => void handleConfirmSaveAndContinue()}
        onDiscard={() => void handleConfirmDiscardAndContinue()}
        onCancel={() => setPendingAction(null)}
      />
    </AppShell>
  )
}
