import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { makeEditorialBrief, finishSkillShots, reviewSkillShots, type ReferenceMetrics } from '@shared/editorialKnowledge'
import { DEFAULT_CONTENT_FORMAT_REGISTRY } from '@shared/contentFormats'
import { buildModeInstructions } from '@shared/studioModes'
import type { CreativeShotSelection } from '@shared/creativeEditPlan'
import { compileFfmpegVideoFilters, compilePreviewCssFilter } from '@shared/effectStack'
import { analyzeReference, ReferenceLibrary, defaultReferenceDirectory } from '../src/main/services/referenceLibrary'
import { selectSoundAccentCuts } from '@shared/creativeFinishing'
import type { CreativeDraftProposedClip } from '@shared/creativeTimelineDraft'

const dirs: string[] = []
async function temporary() { const p = await fs.mkdtemp(path.join(os.tmpdir(), 'reelx-ref-')); dirs.push(p); return p }
afterEach(async () => { await Promise.all(dirs.splice(0).map(d=>fs.rm(d,{recursive:true,force:true}))) })
const reference: ReferenceMetrics = {category:'workout_montage',durationSec:12,cutCount:10,medianShotSec:0.8,width:1080,height:1920,hasAudio:true}
const preferences = {instructions:'',contentType:'Vlog',creativeStyle:'Gym & Fitness',targetSeconds:'auto',speech:true,captions:true,trimSilence:true,grading:true,energy:'Dynamic'}
const shot: CreativeShotSelection = {shotId:'sh1',assetId:'a',sceneId:null,role:'hook',sourceStartUs:0,sourceEndUs:2_000_000,playbackRate:1,rationale:'Opening shot',evidenceRefs:[],recommendedEffects:[],requestedCapabilities:[],confidence:0.9}

describe('ReelX editorial recipes and reference learning',()=>{
  it('uses only matching references for bounded pacing, not their content, and preserves speech',()=>{
    const format=DEFAULT_CONTENT_FORMAT_REGISTRY.get('workout_montage')!
    const base=makeEditorialBrief(format)
    const learned=makeEditorialBrief(format,[reference,{...reference,category:'physique_flex',medianShotSec:7}])
    expect(learned.referenceCount).toBe(1)
    expect(learned.text).toContain('0.80s')
    expect(learned.targetShotUs).toBeLessThan(base.targetShotUs)
    expect(learned.targetShotUs).toBeGreaterThanOrEqual(format.preferredPacing.minShotUs)
    expect(makeEditorialBrief(format,[reference],buildModeInstructions('quick',preferences)).targetShotUs).toBe(base.targetShotUs)
    expect(makeEditorialBrief(format,[{...reference,cutCount:1}]).referenceCount).toBe(0)
  })
  it('adds real color recipe parameters; remains editable, restrained and opt-in',()=>{
    const [finished]=finishSkillShots([shot],'workout_montage',buildModeInstructions('auto',preferences))
    expect(finished?.recommendedEffects[0]).toMatchObject({toolId:'color.basic',params:{contrast:1.07,saturation:1.04}})
    expect(shot.recommendedEffects).toEqual([])
    const effect={...finished!.recommendedEffects[0]!,id:'fx1',enabled:true,toolId:'color.basic' as const}
    expect(compileFfmpegVideoFilters([effect]).join(',')).toContain('eq=')
    expect(compilePreviewCssFilter([effect], 0)).toContain('contrast')
    expect(finishSkillShots([shot],'workout_montage',buildModeInstructions('quick',{...preferences,grading:false}))[0]!.recommendedEffects).toEqual([])
    const intense={...shot,recommendedEffects:[{toolId:'color.basic',params:{brightness:0.8,contrast:1.8,saturation:2.9,gamma:5},rationale:'Intense grade'}]}
    expect(finishSkillShots([intense],'custom',buildModeInstructions('auto',preferences))[0]!.recommendedEffects[0]!.params).toMatchObject({brightness:0.06,contrast:1.14,saturation:1.18,gamma:1.12})
    expect(finishSkillShots([intense],'custom',buildModeInstructions('prompt',{...preferences,instructions:'No color grading'}))[0]!.recommendedEffects).toEqual([])
    expect(finishSkillShots([intense],'custom',buildModeInstructions('prompt',{...preferences,instructions:'Use a bold color grade'}))[0]!.recommendedEffects).toEqual(intense.recommendedEffects)
    expect(finishSkillShots([intense],'custom','legacy instructions')).toEqual([intense])
  })
  it('flags rapid fragments or overused transitions without inventing visual QC',()=>{
    const shots=Array.from({length:5},()=>({...shot,sourceEndUs:200_000,recommendedEffects:[{toolId:'transition.fade',params:{kind:0,durationUs:100_000},rationale:'Blend'}]}))
    expect(reviewSkillShots(shots,buildModeInstructions('auto',preferences))).toHaveLength(2)
  })
  it('places short accents on meaningful cuts, spaces them apart and avoids spoken intervals',()=>{
    const clips=Array.from({length:6},(_,i)=>({clipId:'c'+i,assetId:'a'+i,role:i===0?'hook':'body',timelineStartUs:i*2_000_000,durationUs:2_000_000})) as CreativeDraftProposedClip[]
    expect(selectSoundAccentCuts(clips,[{startUs:1_900_000,endUs:3_000_000}],300_000)).toEqual([4_000_000,8_000_000])
    expect(selectSoundAccentCuts(clips,[{startUs:0,endUs:12_000_000}],300_000)).toEqual([])
  })
  it('initializes only known categories, caches files, ignores symlinks and drops outdated refs',async()=>{
    const dir=await temporary(), root=path.join(dir,'knowledge')
    const analyze=vi.fn(async (_file:string,_category:string,_signal:AbortSignal)=>reference)
    const library=new ReferenceLibrary(path.join(dir,'data'),root,analyze)
    expect(defaultReferenceDirectory('win32','C:\\Users\\Documents')).toBe('E:\\ReelX\\AI-Knowledge')
    expect((await library.status()).initialized).toBe(false)
    await library.initialize()
    const file=path.join(root,'workout_montage','example.mp4')
    await fs.writeFile(file,'synthetic test')
    if(process.platform!=='win32') await fs.symlink(file,path.join(root,'workout_montage','linked.mp4'))
    let status=await library.refresh()
    expect(status.indexed).toBe(1)
    expect(status.counts.workout_montage).toBe(1)
    expect(analyze).toHaveBeenCalledTimes(1)
    await library.refresh()
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(await library.metrics()).toEqual([reference])
    await fs.writeFile(file,'changed video')
    expect(await library.metrics()).toEqual([])
    status=await library.refresh()
    expect(status.indexed).toBe(1)
    expect(analyze).toHaveBeenCalledTimes(2)
    await fs.unlink(file)
    expect((await library.status()).indexed).toBe(0)
  })
  it('cancels scanning without replacing the previously committed index',async()=>{
    const dir=await temporary(), root=path.join(dir,'knowledge')
    const started=vi.fn()
    const analyze=async (_file:string,_category:string,signal:AbortSignal):Promise<ReferenceMetrics>=>new Promise((_,reject)=>{
      started()
      signal.addEventListener('abort',()=>reject(new Error('Cancelled')),{once:true})
    })
    const library=new ReferenceLibrary(path.join(dir,'data'),root,analyze)
    await library.initialize()
    await fs.writeFile(path.join(root,'workout_montage','example.mp4'),'synthetic')
    const pending=library.refresh()
    await vi.waitFor(()=>expect(started).toHaveBeenCalledOnce())
    expect(library.cancel()).toBe(true)
    expect((await pending).running).toBe(false)
    expect(await library.metrics()).toEqual([])
  })
  it('measures actual cuts and duration from a locally generated video',async()=>{
    const dir=await temporary(), file=path.join(dir,'fixture.mp4')
    const create=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...['black','white','black','white'].flatMap(c=>['-f','lavfi','-i',`color=${c}:s=320x240:r=24:d=1`]),'-filter_complex','[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]','-map','[v]','-c:v','libx264','-threads','1',file],{encoding:'utf8'})
    expect(create.status,create.stderr).toBe(0)
    const measured=await analyzeReference(file,'workout_montage',new AbortController().signal)
    expect(measured).toMatchObject({category:'workout_montage',cutCount:3,width:320,height:240,hasAudio:false})
    expect(measured.medianShotSec).toBeCloseTo(1,1)
  },15_000)
})
