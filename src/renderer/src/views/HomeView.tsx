import {
  FolderPlus,
  FolderOpen,
  Import,
  Clapperboard,
  Activity,
  Clock,
  ArrowRight,
  Lock,
  RefreshCw,
  Trash2,
  AlertCircle,
  CheckCircle2,
  FileJson
} from 'lucide-react'
import { APP_INFO, MILESTONE_STATUS } from '@shared/constants'
import type { AppRoute } from '@shared/routes'
import { useProjectStore } from '../store/projectStore'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'

interface HomeViewProps {
  onNavigate: (route: AppRoute) => void
  onNewProject: () => void
  onOpenProjectDialog: () => void
  onOpenRecentProject: (filePath: string) => void
  onRefreshRecent: () => void
  onRemoveRecent: (filePath: string) => void
  onImportMedia: () => void
}

function formatRelativeOrDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function HomeView({
  onNavigate,
  onNewProject,
  onOpenProjectDialog,
  onOpenRecentProject,
  onRefreshRecent,
  onRemoveRecent,
  onImportMedia
}: HomeViewProps) {
  const activeProject = useProjectStore((state) => state.activeProject)
  const isDirty = useProjectStore((state) => state.isDirty)
  const recentProjects = useProjectStore((state) => state.recentProjects)
  const isLoadingProject = useProjectStore((state) => state.isLoadingProject)
  const isLoadingRecent = useProjectStore((state) => state.isLoadingRecent)
  const error = useProjectStore((state) => state.error)
  const clearError = useProjectStore((state) => state.setError)

  return (
    <div className="flex-1 overflow-y-auto px-8 py-5 lg:px-12">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        {/* Hero / Header */}
        <section className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-5 md:flex-row md:items-end">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Badge tone="accent">
                {APP_INFO.phase} · {APP_INFO.currentMilestone}
              </Badge>
              <Badge tone="neutral">Local-first</Badge>
            </div>
            <h1 className="text-[28px] font-semibold tracking-tight text-[#f1f4f9] leading-tight">
              {APP_INFO.name}
            </h1>
            <p className="max-w-lg text-[13px] text-[#8d98ab]">
              Professional desktop video editor with AI-assisted planning and non-destructive tools.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button variant="primary" onClick={onNewProject} disabled={isLoadingProject}>
              <FolderPlus className="h-4 w-4" />
              New Project
            </Button>
            <Button variant="secondary" onClick={onOpenProjectDialog} disabled={isLoadingProject}>
              <FolderOpen className="h-4 w-4" />
              Open Project
            </Button>
            {activeProject && (
              <Button variant="ghost" onClick={() => onNavigate('editor')}>
                <Clapperboard className="h-4 w-4" />
                Return to Editor
                <ArrowRight className="h-3.5 w-3.5 opacity-80" />
              </Button>
            )}
          </div>
        </section>

        {/* Error Alert */}
        {error && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-[12.5px] text-red-200"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => clearError(null)}
              className="text-[11px] font-medium text-red-300 underline hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Active Project Quick Resume Banner */}
        {activeProject && (
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#6384f5]/25 bg-[#6384f5]/[0.06] px-4 py-3.5">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#6384f5]/15 text-[#9fb3ff]">
                <FileJson className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13.5px] font-medium text-[#eef1f6]">
                    {activeProject.name}
                  </span>
                  {isDirty ? (
                    <Badge tone="warning">Unsaved changes</Badge>
                  ) : (
                    <Badge tone="success">
                      <CheckCircle2 className="h-3 w-3" />
                      Active
                    </Badge>
                  )}
                </div>
                <p className="text-[11.5px] text-[#8c96a7]">
                  {activeProject.settings.width}×{activeProject.settings.height} · Schema v
                  {activeProject.schemaVersion} · {activeProject.tracks.length} tracks
                </p>
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={() => onNavigate('editor')}>
              Open Workspace
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </section>
        )}

        {/* Project Actions Row */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
              Project Workspace
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-1.5 text-[11px] text-[#7c8698] hover:text-[#dce2ec]"
            >
              <Activity className="h-3 w-3" />
              System Diagnostics
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <button
              type="button"
              onClick={onNewProject}
              disabled={isLoadingProject}
              className="group flex flex-col justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#101319] p-4 text-left transition-colors hover:border-[#6384f5]/45 hover:bg-[#141822] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6384f5]/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#6384f5]/30 bg-[#6384f5]/12 text-[#9fb3ff]">
                  <FolderPlus className="h-4 w-4" />
                </div>
                <Badge tone="success">Ready</Badge>
              </div>
              <div className="space-y-1">
                <h3 className="text-[13.5px] font-medium text-[#eef1f6] group-hover:text-white">
                  New Project
                </h3>
                <p className="text-[12px] text-[#8c96a7] leading-relaxed">
                  Create a versioned local project with custom resolution and rational FPS.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenProjectDialog}
              disabled={isLoadingProject}
              className="group flex flex-col justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#101319] p-4 text-left transition-colors hover:border-[#6384f5]/45 hover:bg-[#141822] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6384f5]/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#151922] text-[#c8cfdc]">
                  <FolderOpen className="h-4 w-4" />
                </div>
                <Badge tone="success">Ready</Badge>
              </div>
              <div className="space-y-1">
                <h3 className="text-[13.5px] font-medium text-[#eef1f6] group-hover:text-white">
                  Open Project
                </h3>
                <p className="text-[12px] text-[#8c96a7] leading-relaxed">
                  Open a saved ReelX JSON project with schema validation and migration checks.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={onImportMedia}
              disabled={!activeProject || isLoadingProject}
              title={
                activeProject
                  ? 'Import local video, audio, or image files into the active project'
                  : 'Create or open a project first to import media'
              }
              className="group flex flex-col justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#101319] p-4 text-left transition-colors hover:border-[#6384f5]/45 hover:bg-[#141822] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6384f5]/70 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-white/[0.08] disabled:hover:bg-[#101319]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#151922] text-[#c8cfdc]">
                  <Import className="h-4 w-4" />
                </div>
                {activeProject ? (
                  <Badge tone="success">Ready</Badge>
                ) : (
                  <Badge tone="planned">
                    <Lock className="h-2.5 w-2.5" />
                    Open project first
                  </Badge>
                )}
              </div>
              <div className="space-y-1">
                <h3 className="text-[13.5px] font-medium text-[#eef1f6] group-hover:text-white">
                  Import Media
                </h3>
                <p className="text-[12px] text-[#8c96a7] leading-relaxed">
                  Import local video, audio, and image files and inspect them via FFprobe.
                </p>
              </div>
            </button>
          </div>
        </section>

        {/* Lower Grid: Recent Projects + Future AI Workflows */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Recent Projects */}
          <div className="flex flex-col gap-3 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
                Recent Projects
              </h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={onRefreshRecent}
                disabled={isLoadingRecent}
                title="Refresh recent projects list"
              >
                <RefreshCw className={`h-3 w-3 ${isLoadingRecent ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>

            {recentProjects.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/[0.09] bg-[#0e1116] px-6 py-12 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-[#141820] text-[#667085]">
                  <Clock className="h-4 w-4" />
                </div>
                <p className="text-[13px] font-medium text-[#c8cfdc]">No recent projects yet</p>
                <p className="max-w-sm text-[12px] text-[#768092] leading-relaxed">
                  Projects you create or open will appear here and persist across restarts.
                </p>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.07] bg-[#101319]">
                {recentProjects.map((entry) => (
                  <div
                    key={entry.filePath}
                    className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-white/[0.03]"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenRecentProject(entry.filePath)}
                      disabled={isLoadingProject || !entry.exists}
                      className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#6384f5] disabled:cursor-not-allowed disabled:opacity-60"
                      title={
                        entry.exists
                          ? `Open ${entry.filePath}`
                          : `File not found at ${entry.filePath}`
                      }
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-[#eef1f6]">
                          {entry.name}
                        </span>
                        {!entry.exists && <Badge tone="warning">Missing file</Badge>}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-[#7c8698]">
                        {entry.filePath}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#5d6676]">
                        Last opened {formatRelativeOrDate(entry.lastOpenedAt)}
                      </p>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpenRecentProject(entry.filePath)}
                        disabled={isLoadingProject || !entry.exists}
                      >
                        Open
                      </Button>
                      <button
                        type="button"
                        onClick={() => onRemoveRecent(entry.filePath)}
                        title="Remove from recent list (keeps file on disk)"
                        aria-label={`Remove ${entry.name} from recent projects`}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-[#6e788a] transition-colors hover:bg-white/[0.06] hover:text-red-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#6384f5]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Capabilities */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            <h2 className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[#7c879b]">
              Editor Capabilities
            </h2>

            <div className="flex flex-col gap-2.5">
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-3.5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <h3 className="text-[12.5px] font-medium text-[#f1f4f9]">AI Auto Edit</h3>
                  <Badge tone="success">Ready</Badge>
                </div>
                <p className="text-[11.5px] text-[#8d98ab]">
                  Generate plans locally (Ollama) or via Groq, preview clips, and apply cleanly.
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-3.5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <h3 className="text-[12.5px] font-medium text-[#f1f4f9]">Non-Destructive Effects</h3>
                  <Badge tone="success">Ready</Badge>
                </div>
                <p className="text-[11.5px] text-[#8d98ab]">
                  Color, Opacity, Audio Gain, and Fade with animated FFmpeg export.
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-[#10131a] p-3.5 opacity-80">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <h3 className="text-[12.5px] font-medium text-[#cfd6e3]">Framing &amp; Transitions</h3>
                  <Badge tone="planned">M19+</Badge>
                </div>
                <p className="text-[11.5px] text-[#7c879b]">
                  Interactive crop/fit framing handles and cross-clip transitions.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Phase 1 Milestone Strip */}
        <section className="space-y-3 border-t border-white/[0.07] pt-6">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
              Implementation Sequence
            </h2>
            <span className="text-[11px] text-[#7c8698]">
              Next: <span className="text-[#dce2ec]">{APP_INFO.nextMilestone}</span>
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            {MILESTONE_STATUS.map((item) => {
              const isActive = item.status === 'active'
              const isDone = item.status === 'done'
              return (
                <div
                  key={item.id}
                  className={`rounded-lg border px-2.5 py-2 ${
                    isActive
                      ? 'border-[#6384f5]/40 bg-[#6384f5]/10'
                      : isDone
                        ? 'border-emerald-500/25 bg-emerald-500/[0.06]'
                        : 'border-white/[0.06] bg-[#0e1116]'
                  }`}
                >
                  <div
                    className={`text-[11px] font-semibold ${
                      isActive
                        ? 'text-[#a9bcff]'
                        : isDone
                          ? 'text-emerald-300'
                          : 'text-[#6e788a]'
                    }`}
                  >
                    {item.id}
                  </div>
                  <div
                    className={`mt-0.5 truncate text-[11px] ${
                      isActive || isDone ? 'text-[#eef1f6]' : 'text-[#768092]'
                    }`}
                    title={item.label}
                  >
                    {item.label}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}
