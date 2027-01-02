import { describe, expect, it } from 'vitest'
import { buildMotionFinishing } from '@shared/motionFinishing'
import { alignMusicToCuts } from '@shared/musicBeatAlignment'
import { buildModeInstructions } from '@shared/studioModes'
import { compilePreviewTransformStyle, compileFfmpegTransformChain, compileFfmpegVideoFilters } from '@shared/effectStack'
import { createSpeechCaptions } from '@shared/creativeFinishing'
import { generateAssSubtitleDocument } from '@shared/textOverlays'
import type { UnifiedSceneSegment } from '@shared/footageUnderstanding'
import type { AudioRhythmProfile } from '@shared/analysis'
import type { ClipEffectInstance } from '@shared/editingTools'

const instructions = buildModeInstructions('creative',{instructions:'',contentType:'Vlog',creativeStyle:'Cinematic',targetSeconds:'auto',speech:false,captions:false,trimSilence:true,grading:true,energy:'Dynamic'})
const segment = {
  uncertain:false,confidence:0.9,shotType:'medium',contextCategories:['non_gym'],
  qualityScores:{framingScore:0.9,sharpnessScore:0.9},
  modelInterpretation:null,observedFacts:null,repetitive:false
} as UnifiedSceneSegment
const base = {style:'dynamic' as const,instructions,formatId:'custom',role:'hook',durationUs:2_000_000,
  sourceWidth:1920,sourceHeight:1080,outputWidth:1920,outputHeight:1080,
  segment,existingEffects:[],effectId:'auto_motion_1',ordinal:0}
const grade:ClipEffectInstance={id:'grade',toolId:'color.basic',enabled:true,params:{brightness:0,contrast:1.04,saturation:1.03,gamma:1.01}}
const beats=Array.from({length:16},(_,i)=>200_000+i*500_000)
const rhythm:AudioRhythmProfile={windowMs:20,rmsEnergyCurve:[],estimatedBpm:120,bpmConfidence:0.9,beatTimestampsUs:beats,onsetTimestampsUs:beats,dominantContent:'music'}

describe('Original automatic finishing recipes',()=>{
  it('produces real eased clip-local animation for preview and normalized FFmpeg export',()=>{
    const m=buildMotionFinishing(base)
    expect(m.preset).toBe('cut-punch')
    expect(m.effects[0]).toMatchObject({toolId:'transform.crop_fit',params:{mode:2,zoom:1.1}})
    expect(m.effects[0]!.keyframes?.zoom?.length).toBe(3)
    expect(compilePreviewTransformStyle(m.effects,0).transform).toContain('1.100')
    expect(compilePreviewTransformStyle(m.effects,420_000).transform).toContain('1.020')
    const chain=compileFfmpegTransformChain(m.effects,{outputWidth:1920,outputHeight:1080,fpsNumerator:30})
    expect(chain).toMatch(/^fps=30\/1,scale=.*zoompan=/)
    expect(compileFfmpegTransformChain(m.effects,{outputWidth:1920,outputHeight:1080,availableFilters:{zoompan:false,crop:true}})).not.toContain('crop=')
  })
  it('guards uncertain, mismatched-aspect, close-up, explicitly opted-out and already framed shots',()=>{
    expect(buildMotionFinishing({...base,segment:undefined}).preset).toBeNull()
    expect(buildMotionFinishing({...base,segment:{...segment,hasSpeech:true}}).preset).toBe('push-in')
    expect(buildMotionFinishing({...base,segment:{...segment,hasSpeech:true,shotType:'wide'}}).preset).toBeNull()
    expect(buildMotionFinishing({...base,sourceWidth:1080,sourceHeight:1920}).preset).toBeNull()
    expect(buildMotionFinishing({...base,segment:{...segment,shotType:'closeup'}}).preset).toBeNull()
    expect(buildMotionFinishing({...base,segment:{...segment,uncertain:true}}).preset).toBeNull()
    expect(buildMotionFinishing({...base,instructions:instructions+'\nUser instructions: No zoom or effects.'}).preset).toBeNull()
    expect(buildMotionFinishing({...base,style:'off'}).preset).toBeNull()
    expect(buildMotionFinishing({...base,existingEffects:[{id:'existing',toolId:'transform.crop_fit',enabled:true,params:{mode:1,zoom:1.3,panX:0,panY:0}}]}).preset).toBeNull()
  })
  it('uses a restrained non-cropping light accent for body-framed workout shots',()=>{
    const m=buildMotionFinishing({...base,formatId:'physique_flex',segment:{...segment,contextCategories:['physique_posing'],shotType:'wide'},existingEffects:[grade]})
    expect(m.preset).toBe('light-accent')
    expect(m.effects).toHaveLength(1)
    expect(m.effects[0]!.keyframes?.brightness?.[1]!.value).toBeCloseTo(0.025)
    expect(m.effects[0]!.keyframes?.brightness?.at(-1)?.value).toBe(0)
    expect(compileFfmpegVideoFilters(m.effects,{segmentDurationUs:2_000_000}).join(',')).toContain('eval=frame')
    expect(grade.keyframes).toBeUndefined()
  })
  it('produces real subtitle looks without inventing words or changing speech timestamps',()=>{
    const words=['Today','we','train','with','focus'].map((word,i)=>({word,startUs:i*300_000,endUs:(i+1)*300_000}))
    const speech=[{clipId:'clip',startUs:0,endUs:1_500_000,text:words.map(w=>w.word).join(' '),words}]
    const impact=createSpeechCaptions(speech,1080,1920,'impact')
    const boxed=createSpeechCaptions(speech,1080,1920,'boxed')
    for(const captions of [impact,boxed]){
      expect(captions.map(c=>c.text).join(' ')).toBe(speech[0]!.text)
      expect(captions[0]!.startUs).toBe(0)
      expect(captions.at(-1)!.endUs).toBe(1_500_000)
    }
    expect(impact[0]).toMatchObject({colorHex:'#F8D44F',fadeInUs:60_000,backgroundHex:null})
    expect(boxed[0]).toMatchObject({colorHex:'#FFFFFF',backgroundHex:'#111111',backgroundOpacity:0.82})
    expect(generateAssSubtitleDocument(impact,{width:1080,height:1920})).toContain('fad(60,0)')
    expect(generateAssSubtitleDocument(boxed,{width:1080,height:1920})).toMatch(/Dialogue: .*ReelXDefault/)
  })
})
describe('Beat alignment uses measured rhythm, not fabricated timings',()=>{
  const p={cutsUs:[1_000_000,2_000_000,3_000_000],rhythm,musicDurationUs:8_000_000,editDurationUs:4_000_000,frameUs:33_333}
  it('shifts the bed to match hard cuts without changing video or cutting music coverage',()=>{
    expect(alignMusicToCuts(p)).toEqual({sourceOffsetUs:200_000,alignedCuts:3,baselineAlignedCuts:0,candidateCuts:3})
    expect(alignMusicToCuts({...p,cutsUs:[1_200_000,2_200_000,3_200_000]})?.sourceOffsetUs).toBe(0)
    expect(alignMusicToCuts({...p,musicDurationUs:4_000_000})?.sourceOffsetUs).toBe(0)
  })
  it('rejects unreliable or uncorroborated beats, missing analysis and no cuts',()=>{
    expect(alignMusicToCuts({...p,rhythm:undefined})).toBeNull()
    expect(alignMusicToCuts({...p,rhythm:{...rhythm,bpmConfidence:0.1}})).toBeNull()
    expect(alignMusicToCuts({...p,rhythm:{...rhythm,onsetTimestampsUs:[]}})).toBeNull()
    expect(alignMusicToCuts({...p,cutsUs:[]})).toBeNull()
  })
})
