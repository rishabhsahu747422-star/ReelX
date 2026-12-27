export const APP_INFO = {
  name: 'ReelX',
  subtitle: 'Desktop Video Editor',
  version: '0.1.0',
  phase: 'Phase 2',
  currentMilestone: 'M13',
  currentMilestoneTitle: 'Media Intelligence Integration',
  nextMilestone: 'Phase 3 — AI Editing (not started)',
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
  { id: 'M1', label: 'Desktop shell', status: 'done' },
  { id: 'M2', label: 'Home & projects', status: 'done' },
  { id: 'M3', label: 'Media bin & FFprobe', status: 'done' },
  { id: 'M4', label: 'Source preview', status: 'done' },
  { id: 'M5', label: 'Timeline core', status: 'done' },
  { id: 'M6', label: 'Timeline playback', status: 'done' },
  { id: 'M7', label: 'FFmpeg export', status: 'done' },
  { id: 'M8', label: 'Stabilization & QA', status: 'done' }
]
