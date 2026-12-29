export const APP_INFO = {
  name: 'ReelX',
  subtitle: 'Desktop Video Editor',
  version: '0.1.0',
  phase: 'Phase 3',
  currentMilestone: 'M18.1',
  currentMilestoneTitle: 'Editing Tools & AI Auto Edit',
  nextMilestone: 'M19 — Advanced Effects, Framing & Transitions',
  srsVersion: '1.0'
} as const

export const SUPPORTED_MEDIA_EXTENSIONS = {
  video: ['.mp4', '.mov', '.mkv', '.webm'],
  audio: ['.mp3', '.wav', '.aac', '.m4a'],
  image: ['.png', '.jpg', '.jpeg', '.webp']
} as const

export type MilestoneState = 'done' | 'active' | 'planned'

export const MILESTONE_STATUS: readonly {
  readonly id: string
  readonly label: string
  readonly status: MilestoneState
}[] = [
  { id: 'M1–M8', label: 'Core editor & export', status: 'done' },
  { id: 'M9–M13', label: 'Media intelligence', status: 'done' },
  { id: 'M14', label: 'AI providers', status: 'done' },
  { id: 'M15', label: 'AI edit plans', status: 'done' },
  { id: 'M16', label: 'AI auto edit', status: 'done' },
  { id: 'M17', label: 'Pro timeline', status: 'done' },
  { id: 'M18', label: 'Editing tools', status: 'done' },
  { id: 'M18.1', label: 'Stabilization', status: 'active' }
]
