export const TRANSCRIPT_CAPTION_REQUEST = 'Generate transcript-backed captions from the actual selected footage.'
export const STUDIO_MODES = ['auto', 'quick', 'creative', 'prompt'] as const
export type StudioMode = (typeof STUDIO_MODES)[number]
export const MODE_DETAILS: Record<StudioMode, { title: string; description: string; action: string; tag: string }> = {
  auto: { title: 'Auto Detect', description: 'Analyze your footage, detect the content type and build an edit automatically.', action: 'Start Auto Detect', tag: 'One click' },
  quick: { title: 'Quick Edit', description: 'Content-first editing for vlogs, storytelling, podcasts and talking-head clips.', action: 'Configure Quick Edit', tag: 'Speech' },
  creative: { title: 'Creative Edit', description: 'Visual-first editing for gym reels, cinematic montages and transformations.', action: 'Configure Creative Edit', tag: 'Visual' },
  prompt: { title: 'Prompt Edit', description: 'Describe your vision in natural language and let AI plan the edit.', action: 'Open Prompt Studio', tag: 'Prompt' }
}
export const QUICK_TYPES = ['Talking-head', 'Vlog', 'Podcast', 'Educational', 'Storytelling', 'Social reel']
export const CREATIVE_STYLES = ['Gym & Fitness', 'Physique & Flex', 'Cinematic', 'Aesthetic', 'Travel', 'Transformation', 'Energetic', 'Custom']
/** Read the application-owned first line, not arbitrary instructions pasted into the prompt. */
export function getStudioInstructionMode(instructions = ''): StudioMode | null {
  const first = instructions.split('\n')[0] ?? ''
  if (QUICK_TYPES.some(type => first.startsWith('Content-first edit for ' + type + ':'))) return 'quick'
  if (first.startsWith('Automatically determine the most suitable content format')) return 'auto'
  if (first.startsWith('Visual-first ')) return 'creative'
  if (first.startsWith('Follow the user instructions with supported editing capabilities')) return 'prompt'
  return null
}

export function permitsSuggestedText(instructions: string, formatId: string): boolean {
  if (!getStudioInstructionMode(instructions)) return true // legacy/advanced editor
  const user = instructions.split('\nUser instructions: ')[1] ?? ''
  if (/\b(?:no|without|disable|remove|avoid)\s+(?:any\s+)?(?:text|titles?|overlays?|callouts?|quotes?|typography)\b/i.test(user)) return false
  if (formatId === 'motivational_quote' && getStudioInstructionMode(instructions) !== 'quick') return true
  return /\b(?:title(?:s| card)?|callouts?|quotes?|text overlays?|typography|on-screen text|on screen text)\b/i.test(user)
}

export function buildModeInstructions(mode: StudioMode, preferences: {
  instructions: string; contentType: string; creativeStyle: string; targetSeconds: string;
  speech: boolean; captions: boolean; trimSilence: boolean; grading: boolean; energy: string; useReferences?: boolean
}): string {
  const p = preferences
  const parts: string[] = []
  if (mode === 'auto') parts.push('Automatically determine the most suitable content format from the actual footage. Identify talking-head narration vs active workout footage before choosing pacing. Preserve complete spoken thoughts and use sharp exercise B-roll for visual payoff.')
  if (mode === 'quick') {
    parts.push('Content-first edit for ' + p.contentType + ': prioritize coherent storytelling, complete spoken thoughts, important moments and clear pacing. Keep source dialogue at natural speed and in chronological order; use visual cutaways only to support the story.')
    if (p.trimSilence) parts.push('Use speech/audio evidence to omit unnecessary pauses and dead air where supported.')
    if (p.captions && p.speech) parts.push(TRANSCRIPT_CAPTION_REQUEST, 'Never invent speech.')
    else parts.push('Do not add captions or text overlays unless explicitly requested.')
  }
  if (mode === 'creative') parts.push('Visual-first ' + p.creativeStyle + ' edit; ' + p.energy + ' pacing. Select visually strong shots and use supported motion and transitions.')
  if (mode === 'prompt') parts.push('Follow the user instructions with supported editing capabilities; report unsupported requests.')
  if (p.useReferences === false) parts.push('Do not use reference pacing for this edit.')
  if (p.grading) parts.push('Apply appropriate supported color correction or grading.')
  if (p.targetSeconds !== 'auto') parts.push('Aim for ' + p.targetSeconds + ' seconds, subject to valid footage and timeline constraints.')
  if (p.speech) parts.push('Use available speech evidence.')
  if (p.instructions.trim()) parts.push('User instructions: ' + p.instructions.trim())
  return parts.join('\n').slice(0, 4000)
}
