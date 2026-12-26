import {
  FolderPlus,
  FolderOpen,
  Import,
  Sparkles,
  SlidersHorizontal,
  Clapperboard,
  Activity,
  Clock,
  ArrowRight,
  Lock
} from 'lucide-react'
import { APP_INFO, MILESTONE_STATUS } from '@shared/constants'
import type { AppRoute } from '@shared/routes'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'

interface HomeViewProps {
  onNavigate: (route: AppRoute) => void
}

const PLANNED_PROJECT_ACTIONS = [
  {
    title: 'New Project',
    description: 'Create a versioned local project with custom resolution and rational FPS.',
    milestone: 'M2',
    icon: FolderPlus
  },
  {
    title: 'Open Project',
    description: 'Open an existing project document with schema validation and media checks.',
    milestone: 'M2',
    icon: FolderOpen
  },
  {
    title: 'Import Media',
    description: 'Import local video, audio, and image files and inspect them via FFprobe.',
    milestone: 'M3',
    icon: Import
  }
] as const

const FUTURE_WORKFLOWS = [
  {
    title: 'One-click Auto Edit',
    description:
      'Analyze raw footage and generate a structured, fully editable first cut on the timeline.',
    phase: 'Phase 3',
    icon: Sparkles
  },
  {
    title: 'Guided AI Edit',
    description:
      'Specify platform, pacing, style, hook, and caption preferences to produce an editable draft.',
    phase: 'Phase 3',
    icon: SlidersHorizontal
  }
] as const

export function HomeView({ onNavigate }: HomeViewProps) {
  return (
    <div className="flex-1 overflow-y-auto px-8 py-8 lg:px-12">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
        {/* Hero / Header */}
        <section className="flex flex-col justify-between gap-5 border-b border-white/[0.07] pb-7 md:flex-row md:items-end">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <Badge tone="accent">
                {APP_INFO.phase} · {APP_INFO.currentMilestone}
              </Badge>
              <Badge tone="neutral">SRS v{APP_INFO.srsVersion}</Badge>
            </div>
            <h1 className="text-[28px] font-semibold tracking-tight text-[#f4f6fa] leading-tight">
              {APP_INFO.name}
            </h1>
            <p className="max-w-xl text-[13.5px] text-[#98a2b3] leading-relaxed">
              Local-first desktop video editor built for Windows. This build delivers the{' '}
              <span className="text-[#dce2ec]">M1 application shell</span> with verified Electron
              security boundaries and live toolchain diagnostics.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button variant="primary" onClick={() => onNavigate('editor')}>
              <Clapperboard className="h-4 w-4" />
              Open Editor Shell
              <ArrowRight className="h-3.5 w-3.5 opacity-80" />
            </Button>
            <Button variant="secondary" onClick={() => onNavigate('settings')}>
              <Activity className="h-4 w-4 text-[#98a2b3]" />
              Diagnostics
            </Button>
          </div>
        </section>

        {/* Project Actions (Honest M2/M3 placeholders) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
              Project Workspace
            </h2>
            <span className="text-[11px] text-[#667085]">
              Enabled in upcoming milestones
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {PLANNED_PROJECT_ACTIONS.map(({ title, description, milestone, icon: Icon }) => (
              <div
                key={title}
                aria-disabled="true"
                className="flex flex-col justify-between gap-4 rounded-xl border border-white/[0.07] bg-[#101319] p-4 opacity-75"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.07] bg-[#151922] text-[#7c8698]">
                    <Icon className="h-4 w-4" />
                  </div>
                  <Badge tone="planned">
                    <Lock className="h-2.5 w-2.5" />
                    {milestone} Planned
                  </Badge>
                </div>

                <div className="space-y-1">
                  <h3 className="text-[13.5px] font-medium text-[#cfd6e3]">{title}</h3>
                  <p className="text-[12px] text-[#7c8698] leading-relaxed">{description}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Lower Grid: Recent Projects + Future AI Workflows */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Recent Projects */}
          <div className="flex flex-col gap-3 lg:col-span-7">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
              Recent Projects
            </h2>

            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/[0.09] bg-[#0e1116] px-6 py-12 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-[#141820] text-[#667085]">
                <Clock className="h-4 w-4" />
              </div>
              <p className="text-[13px] font-medium text-[#c8cfdc]">No recent projects yet</p>
              <p className="max-w-sm text-[12px] text-[#768092] leading-relaxed">
                Project creation, JSON persistence, and recent-project tracking will be implemented
                in <span className="text-[#a8b2c4]">Milestone M2 — Home and Projects</span>.
              </p>
            </div>
          </div>

          {/* Planned AI Workflows */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
              Planned AI Workflows
            </h2>

            <div className="flex flex-col gap-3">
              {FUTURE_WORKFLOWS.map(({ title, description, phase, icon: Icon }) => (
                <div
                  key={title}
                  aria-disabled="true"
                  className="rounded-xl border border-white/[0.07] bg-[#101319] p-4 opacity-75"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-[#7c8698]" />
                      <h3 className="text-[13px] font-medium text-[#cfd6e3]">{title}</h3>
                    </div>
                    <Badge tone="planned">{phase}</Badge>
                  </div>
                  <p className="text-[12px] text-[#7c8698] leading-relaxed">{description}</p>
                </div>
              ))}
              <p className="px-1 text-[11px] text-[#667085]">
                AI editing is out of scope for Phase 1. No AI calls or simulated edits are present.
              </p>
            </div>
          </div>
        </section>

        {/* Phase 1 Milestone Strip */}
        <section className="space-y-3 border-t border-white/[0.07] pt-6">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[#7c8698]">
              Phase 1 Implementation Sequence
            </h2>
            <span className="text-[11px] text-[#7c8698]">
              Next: <span className="text-[#dce2ec]">{APP_INFO.nextMilestone}</span>
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            {MILESTONE_STATUS.map((item) => {
              const isActive = item.status === 'active'
              return (
                <div
                  key={item.id}
                  className={`rounded-lg border px-2.5 py-2 ${
                    isActive
                      ? 'border-[#6384f5]/40 bg-[#6384f5]/10'
                      : 'border-white/[0.06] bg-[#0e1116]'
                  }`}
                >
                  <div
                    className={`text-[11px] font-semibold ${
                      isActive ? 'text-[#a9bcff]' : 'text-[#6e788a]'
                    }`}
                  >
                    {item.id}
                  </div>
                  <div
                    className={`mt-0.5 truncate text-[11px] ${
                      isActive ? 'text-[#eef1f6]' : 'text-[#768092]'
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
