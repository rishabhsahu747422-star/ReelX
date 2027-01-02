import { describe, it, expect } from 'vitest'
import { STUDIO_MODES, MODE_DETAILS, buildModeInstructions } from '../src/shared/studioModes'
const defaults = { instructions: '', contentType: 'Vlog', creativeStyle: 'Gym & Fitness', targetSeconds: '30', speech: true, captions: true, trimSilence: true, grading: true, energy: 'Dynamic' }
describe('Premium studio mode configuration', () => {
  it('offers four distinct editing modes', () => {
    expect(STUDIO_MODES).toEqual(['auto','quick','creative','prompt'])
    expect(new Set(STUDIO_MODES.map(m=>MODE_DETAILS[m].title)).size).toBe(4)
  })
  it('uses speech and caption preferences for Quick Edit', () => {
    const text=buildModeInstructions('quick',defaults)
    expect(text).toContain('Content-first edit for Vlog')
    expect(text).toContain('dead air')
    expect(text).toContain('transcript-backed')
    expect(text).toContain('30 seconds')
    expect(buildModeInstructions('quick',{...defaults,captions:false,trimSilence:false})).toContain('Do not add captions')
  })
  it('applies creative style and pacing preferences', () => {
    expect(buildModeInstructions('creative',defaults)).toContain('Visual-first Gym & Fitness edit; Dynamic pacing')
  })
  it('retains prompt instructions and bounds them to the schema limit', () => {
    expect(buildModeInstructions('prompt',{...defaults,instructions:'Make a cinematic reel'})).toContain('Make a cinematic reel')
    expect(buildModeInstructions('prompt',{...defaults,instructions:'x'.repeat(9000)}).length).toBeLessThanOrEqual(4000)
  })
})
