import { useCallback, useEffect, useState } from 'react'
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
import { WorkflowView } from './views/WorkflowView'
import { OutputStudioView } from './views/OutputStudioView'
import type { StudioMode } from '@shared/studioModes'

type PendingAction =
  | { type: 'new-project'; label: string; mode?: StudioMode }
  | { type: 'open-dialog'; label: string }
  | { type: 'open-recent'; filePath: string; label: string }
  | { type: 'close-window'; label: string }

export function App() {
  const [activeRoute, setActiveRoute] = useState<AppRoute>('home')
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null)
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const [isDiagnosticsLoading, setIsDiagnosticsLoading] = useState(true)
  const [isNewProjectOpen, setIsNewProjectOpen] = useState(false)
  const [newProjectMode, setNewProjectMode] = useState<StudioMode | null>(null)
  const [studioMode, setStudioMode] = useState<StudioMode | null>(null)
  const [workflowBusy, setWorkflowBusy] = useState(false)
  const [refineInstructions, setRefineInstructions] = useState('')
  const [generationWarnings, setGenerationWarnings] = useState<string[]>([])
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)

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
  }, [loadDiagnostics])

  // Keep main-process close guard synchronized with renderer dirty flag.
  useEffect(() => {
    void projectActions.syncDirtyState(isDirty)
  }, [isDirty])

  // Intercept native window close (X button, Alt+F4, taskbar close) when unsaved changes exist.
  useEffect(() => {
    return bridge.onWindowCloseRequested(() => {
      if (!workflowBusy) setPendingAction({ type: 'close-window', label: 'closing ReelX' })
    })
  }, [workflowBusy])

  const executeAction = useCallback(async (action: PendingAction): Promise<void> => {
    if (action.type === 'new-project') {
      setNewProjectMode(action.mode ?? null)
      setIsNewProjectOpen(true)
      return
    }
    if (action.type === 'open-dialog') {
      const opened = await projectActions.openProjectWithDialog()
      if (opened) {
        setStudioMode(null)
        setGenerationWarnings([])
        setActiveRoute('editor')
      }
      return
    }
    if (action.type === 'open-recent') {
      const opened = await projectActions.openProjectByPath(action.filePath)
      if (opened) {
        setStudioMode(null)
        setGenerationWarnings([])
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
        setStudioMode(newProjectMode)
        setRefineInstructions('')
        setGenerationWarnings([])
        setActiveRoute(newProjectMode ? 'workflow' : 'editor')
      }
      return result
    },
    [newProjectMode]
  )

  const handleSave = useCallback(async (): Promise<void> => {
    await projectActions.saveActiveProject()
  }, [])

  const handleSaveAs = useCallback(async (): Promise<void> => {
    await projectActions.saveActiveProjectAs()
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
      if (workflowBusy) return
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
  }, [handleRequestNewProject, handleRequestOpenDialog, handleSave, handleSaveAs, workflowBusy])

  return (
    <AppShell
      activeRoute={activeRoute}
      navigationLocked={workflowBusy}
      onSelectRoute={(route) => { if (!workflowBusy) { useTimelineStore.getState().setIsPlaying(false); setActiveRoute(route) } }}
      diagnostics={diagnostics}
      diagnosticsError={diagnosticsError}
      isDiagnosticsLoading={isDiagnosticsLoading}
    >
      {(activeRoute === 'home' || activeRoute === 'library') && (
        <HomeView
          onNavigate={setActiveRoute}
          onNewProject={handleRequestNewProject}
          onOpenProjectDialog={handleRequestOpenDialog}
          onOpenRecentProject={handleRequestOpenRecent}
          onRefreshRecent={() => void projectActions.refreshRecent()}
          onRemoveRecent={(filePath) => void projectActions.removeRecent(filePath)}
          libraryOnly={activeRoute === 'library'}
          onSelectMode={(mode) => runWithUnsavedGuard({ type: 'new-project', label: 'starting a new AI edit', mode })}
        />
      )}
      {activeRoute === 'workflow' && studioMode && (
        <WorkflowView key={studioMode + ':' + activeProject?.id} mode={studioMode} initialInstructions={refineInstructions}
          onBack={() => setActiveRoute('home')} onBusy={setWorkflowBusy}
          onComplete={(warnings) => { setGenerationWarnings(warnings); setWorkflowBusy(false); setActiveRoute('studio') }} />
      )}
      {activeRoute === 'studio' && (
        <OutputStudioView mode={studioMode} warnings={generationWarnings} onHome={() => {useTimelineStore.getState().setIsPlaying(false);setActiveRoute('home')}}
          onAdvanced={() => {useTimelineStore.getState().setIsPlaying(false);setActiveRoute('editor')}}
          onSave={() => void handleSave()} onRefine={(instructions) => {useTimelineStore.getState().setIsPlaying(false);setStudioMode('prompt');setRefineInstructions(instructions);setActiveRoute('workflow')}} />
      )}
      {activeRoute === 'editor' && (
        <EditorShellView
          onBackHome={() => setActiveRoute('home')}
          onOutputStudio={() => { useTimelineStore.getState().setIsPlaying(false); setActiveRoute('studio') }}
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
