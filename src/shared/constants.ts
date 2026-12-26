export const APP_INFO = {
  name: 'ReelX',
  subtitle: 'Desktop Video Editor',
  version: '0.1.0',
  phase: 'Phase 1',
  currentMilestone: 'M1',
  currentMilestoneTitle: 'Desktop Application Shell',
  nextMilestone: 'M2 — Home and Projects',
  srsVersion: '1.0'
} as const

export const SUPPORTED_MEDIA_EXTENSIONS = {
  video: ['.mp4', '.mov', '.mkv', '.webm'],
  audio: ['.mp3', '.wav', '.aac', '.m4a'],
  image: ['.png', '.jpg', '.jpeg', '.webp']
} as const

export const MILESTONE_STATUS = [
  { id: 'M1', label: 'Desktop shell', status: 'active' as const },
  { id: 'M2', label: 'Home & projects', status: 'planned' as const },
  { id: 'M3', label: 'Media bin & FFprobe', status: 'planned' as const },
  { id: 'M4', label: 'Source preview', status: 'planned' as const },
  { id: 'M5', label: 'Timeline core', status: 'planned' as const },
  { id: 'M6', label: 'Timeline playback', status: 'planned' as const },
  { id: 'M7', label: 'FFmpeg export', status: 'planned' as const },
  { id: 'M8', label: 'Stabilization & QA', status: 'planned' as const }
] as const
