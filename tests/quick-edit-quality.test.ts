import { describe, expect, it } from 'vitest'
import { isExerciseCandidate } from '@shared/candidatePlanning'
import { createSpeechCaptions, collectEditSpeech } from '@shared/creativeFinishing'
import { generateAssSubtitleDocument } from '@shared/textOverlays'
import type { CreativeDraftProposedClip } from '@shared/creativeTimelineDraft'
import type { AssetFootageUnderstanding } from '@shared/footageUnderstanding'

describe('Quick Edit quality regression', () => {
  it('does not count equipment, a mirror pose, or obvious setup as completed workout activity', () => {
    const base = {shotType:'wide',speechText:null,momentKind:'steady_action',isGymContent:true}
    expect(isExerciseCandidate({...base,contextCategories:['exercise_equipment'],description:'Treadmill controls and equipment',labels:['dumbbell']})).toBe(false)
    expect(isExerciseCandidate({...base,contextCategories:['workout_activity'],description:'Person preparing for a cable exercise'})).toBe(false)
    expect(isExerciseCandidate({...base,contextCategories:['physique_posing'],description:'Posing in a gym mirror'})).toBe(false)
    expect(isExerciseCandidate({...base,contextCategories:['workout_activity'],description:'Person completes a shoulder press'})).toBe(true)
    expect(isExerciseCandidate({...base,contextCategories:['unknown'],description:'Person performs sit-ups'})).toBe(true)
  })

  it('groups only real timed words into readable editable captions with outlined typography', () => {
    const words = ['Today','we','train','shoulders','with','good','form'].map((word,i)=>({
      word,startUs:1_000_000+i*400_000,endUs:1_000_000+(i+1)*400_000
    }))
    const text = words.map(w=>w.word).join(' ')
    const clip: CreativeDraftProposedClip = {clipId:'clip',shotId:'shot',assetId:'asset',trackId:'v1',role:'hook',
      sourceStartUs:500_000,sourceEndUs:4_500_000,timelineStartUs:2_000_000,timelineEndUs:6_000_000,
      durationUs:4_000_000,playbackRate:1,attachedEffectCount:0,rationale:'Test'}
    const asset = {segments:[{speechSegments:[{segmentId:'1',startUs:1_000_000,endUs:3_800_000,text,words}]}]} as unknown as AssetFootageUnderstanding
    const speech = collectEditSpeech([clip],{asset},false)
    const cards = createSpeechCaptions(speech,1080,1920)
    expect(cards.length).toBeGreaterThan(1)
    expect(cards.map(c=>c.text).join(' ')).toBe(text)
    expect(cards[0]).toMatchObject({startUs:2_500_000,backgroundHex:null,backgroundOpacity:0,positionY:0.8})
    expect(cards.at(-1)?.endUs).toBe(5_300_000)
    const ass = generateAssSubtitleDocument(cards,{width:1080,height:1920})
    expect(ass).toMatch(/Dialogue: .*ReelXOutline/)
    expect(cards.every(c=>c.fontSize>=48)).toBe(true)
    expect(collectEditSpeech([clip],{asset},true)).toEqual([])
    // Incomplete/mismatched word data must fall back to the genuine segment, not fake timing.
    asset.segments[0]!.speechSegments[0]!.words = words.slice(0,2)
    expect(createSpeechCaptions(collectEditSpeech([clip],{asset},false),1920,1080)).toMatchObject([{
      text,startUs:2_500_000,endUs:5_300_000
    }])
    // A sentence cut by source trimming must never be displayed as though fully spoken.
    expect(createSpeechCaptions(collectEditSpeech([{...clip,sourceEndUs:2_000_000}],{asset},false),1920,1080)).toEqual([])
  })
})
