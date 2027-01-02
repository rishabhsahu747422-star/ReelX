export const APP_INFO = {
  name: 'ReelX',
  subtitle: 'AI Desktop Video Editor',
  version: '0.1.0',
  phase: 'Local-First AI Video Editor',
  currentMilestone: 'Release',
  currentMilestoneTitle: 'AI Auto Edit, Creative Edit, Text/Captions & Export',
  nextMilestone: 'Ready for Production Use',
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
  { id: 'Editor', label: 'Multi-track timeline', status: 'done' },
  { id: 'Analysis', label: 'Scenes, audio & BPM', status: 'done' },
  { id: 'Speech', label: 'Whisper EN/HI/Hinglish', status: 'done' },
  { id: 'Vision', label: 'Local VLM scenes', status: 'done' },
  { id: 'AI Edit', label: 'Auto & Creative modes', status: 'done' },
  { id: 'Effects', label: 'Tools, keyframes & presets', status: 'done' },
  { id: 'Text', label: 'Captions, SRT & ASS', status: 'done' },
  { id: 'Export', label: 'NVENC / libx264 + R128', status: 'done' }
]
