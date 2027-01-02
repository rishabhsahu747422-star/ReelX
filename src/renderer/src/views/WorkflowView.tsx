import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, CheckCircle2, Clapperboard, FileVideo, FolderOpen, Loader2, Sparkles, X, AlertTriangle } from 'lucide-react'
import { formatDurationUs, getMediaFileName } from '@shared/media'
import { PROJECT_PRESETS } from '@shared/project'
import { MOTION_STYLES, type MotionStyle } from '@shared/motionFinishing'
import { CAPTION_STYLES, type CaptionStyle } from '@shared/creativeFinishing'
import type { CreativeDraftExecutionReport } from '@shared/creativeTimelineDraft'
import type { CreativeDirectionProposal } from '@shared/creativeEditPlan'
import type { ProjectFootageUnderstanding } from '@shared/footageUnderstanding'
import { useProjectStore } from '../store/projectStore'
import { useMediaStore } from '../store/mediaStore'
import { useTimelineStore } from '../store/timelineStore'
import { mediaActions } from '../lib/mediaActions'
import { applyCreativeTimelineDraft } from '../lib/autoEditActions'
import { runAutoEditWorkflow, runCreativeDirectionsWorkflow, runCreativeDirectionExecutionWorkflow, type CreativeWorkflowProgress } from '../lib/creativeWorkflow'
import { buildModeInstructions, CREATIVE_STYLES, MODE_DETAILS, QUICK_TYPES, type StudioMode } from '@shared/studioModes'
import { bridge } from '../lib/bridge'
import { Button } from '../components/ui/Button'
import gym from '../assets/styles/gym.jpg'
import flex from '../assets/styles/flex.jpg'
import cinematic from '../assets/styles/cinematic.jpg'
import travel from '../assets/styles/travel.jpg'
import aesthetic from '../assets/styles/aesthetic.jpg'
import transformation from '../assets/styles/transformation.jpg'
const styleImages: Record<string,string> = { 'Gym & Fitness':gym,'Physique & Flex':flex,Cinematic:cinematic,Aesthetic:aesthetic,Travel:travel,Transformation:transformation }

interface Props { mode: StudioMode; initialInstructions: string; onBack:()=>void; onBusy:(busy:boolean)=>void; onComplete:(warnings:string[],report:CreativeDraftExecutionReport)=>void }
export function WorkflowView({mode, initialInstructions, onBack, onBusy, onComplete}:Props) {
  const project=useProjectStore(s=>s.activeProject)
  const importing=useMediaStore(s=>s.isImporting)
  const thumbs=useMediaStore(s=>s.thumbnails)
  const availability=useMediaStore(s=>s.availability)
  const failures=useMediaStore(s=>s.importFailures)
  const importNotice=useMediaStore(s=>s.importNotice)
  const projectError=useProjectStore(s=>s.error)
  const [instructions,setInstructions]=useState(initialInstructions)
  const [contentType,setContentType]=useState(QUICK_TYPES[1]!)
  const [style,setStyle]=useState(CREATIVE_STYLES[0]!)
  const [speech,setSpeech]=useState(mode==='quick'||mode==='auto')
  const [vision,setVision]=useState(true)
  const [captions,setCaptions]=useState(true)
  const [captionStyle,setCaptionStyle]=useState<CaptionStyle>('clean')
  const [motionStyle,setMotionStyle]=useState<MotionStyle>(mode==='creative'?'dynamic':mode==='prompt'?'off':'subtle')
  const [syncMusicBeats,setSyncMusicBeats]=useState(true)
  const [musicAssetId,setMusicAssetId]=useState('')
  const [soundAccentAssetId,setSoundAccentAssetId]=useState('')
  const [trimSilence,setTrimSilence]=useState(true)
  const [grading,setGrading]=useState(true)
  const [indexedReferences,setIndexedReferences]=useState(0)
  const [useReferences,setUseReferences]=useState(true)
  useEffect(()=>{let active=true;void bridge.references.status().then(r=>{if(active&&r.ok)setIndexedReferences(r.data.indexed)}).catch(()=>undefined);return()=>{active=false}},[])
  const [energy,setEnergy]=useState('Dynamic')
  const [targetSeconds,setTargetSeconds]=useState('auto')
  const [replace,setReplace]=useState(false)
  const [running,setRunning]=useState(false)
  const [progress,setProgress]=useState<CreativeWorkflowProgress|null>(null)
  const [applying,setApplying]=useState(false)
  const [error,setError]=useState('')
  const [warnings,setWarnings]=useState<string[]>([])
  const [directions,setDirections]=useState<CreativeDirectionProposal[]>([])
  const [understanding,setUnderstanding]=useState<ProjectFootageUnderstanding|null>(null)
  const [selectedDirection,setSelectedDirection]=useState('')
  const [elapsed,setElapsed]=useState(0)
  const mediaSignature=project?.assets.map(a=>a.id).join(',')??''
  useEffect(()=>{setDirections([]);setUnderstanding(null);setSelectedDirection('')},[mediaSignature,contentType,style,speech,vision,captions,trimSilence,grading,energy,targetSeconds,instructions,musicAssetId,useReferences,soundAccentAssetId,motionStyle,captionStyle,syncMusicBeats])
  const ctrl=useRef<AbortController|null>(null)
  const started=useRef(0)
  const alive=useRef(true)
  const modeInfo=MODE_DETAILS[mode]
  const videos=project?.assets.filter(a=>a.mediaType==='video'&&availability[a.id]!==false)??[]
  const audioAssets=project?.assets.filter(a=>a.mediaType==='audio'&&availability[a.id]!==false)??[]
  const accentAssets=audioAssets.filter(a=>a.durationUs>=80_000&&a.durationUs<=2_000_000&&a.id!==musicAssetId)
  const hasTrackClips=!!project?.tracks.find(t=>t.type==='video')?.clips.length
  const outputPreset=PROJECT_PRESETS.find(p=>p.settings.width===project?.settings.width&&p.settings.height===project?.settings.height&&p.settings.fpsNumerator===project?.settings.fpsNumerator&&p.settings.fpsDenominator===project?.settings.fpsDenominator)?.id??'custom'
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;ctrl.current?.abort()}},[])
  useEffect(()=>{if(!running)return;const timer=window.setInterval(()=>setElapsed(Math.floor((Date.now()-started.current)/1000)),500);return()=>window.clearInterval(timer)},[running])
  const run=async (direction?:CreativeDirectionProposal)=>{
    const current=useProjectStore.getState().activeProject
    if(!current||!videos.length||ctrl.current||importing||(mode==='prompt'&&!instructions.trim()))return
    if(hasTrackClips&&!replace){setError('Confirm that the primary video track may be replaced before regenerating.');return}
    const controller=new AbortController();ctrl.current=controller;started.current=Date.now()
    setElapsed(0);setRunning(true);onBusy(true);setApplying(false);setError('');setProgress(null);setWarnings([])
    const customInstructions=buildModeInstructions(mode,{instructions,contentType,creativeStyle:style,targetSeconds,speech,captions,trimSilence,grading,energy,useReferences})
    const options={project:current,assetIds:videos.map(a=>a.id),customInstructions,targetDurationUs:targetSeconds==='auto'?null:Number(targetSeconds)*1_000_000,finishingOptions:{autoCaptions:speech&&captions,captionStyle,motionStyle,syncMusicBeats:syncMusicBeats&&!!musicAssetId,musicAssetId:audioAssets.some(a=>a.id===musicAssetId)?musicAssetId:null,soundAccentAssetId:accentAssets.some(a=>a.id===soundAccentAssetId)?soundAccentAssetId:null},existingClipEffects:useProjectStore.getState().clipEffects,placementMode:(replace?'replace_timeline':'append') as 'replace_timeline'|'append',runTranscription:speech,runSceneUnderstanding:vision,requireRequestedAnalysis:true,signal:controller.signal,onProgress:(p:CreativeWorkflowProgress)=>{if(alive.current)setProgress(p)}}
    try {
      if(mode==='creative'&&!direction){
        const res=await runCreativeDirectionsWorkflow(options)
        if(!res.ok){setWarnings(res.warnings);throw new Error(res.cancelled?'Generation cancelled.':res.message)}
        if(controller.signal.aborted||!alive.current)return
        setDirections(res.directions);setUnderstanding(res.understanding);setSelectedDirection(res.directions[0]?.directionId??'');setWarnings(res.warnings);return
      }
      const result=direction&&understanding?await runCreativeDirectionExecutionWorkflow({...options,selectedDirection:direction,understanding}):await runAutoEditWorkflow(options)
      if(!result.ok){setWarnings(result.warnings);throw new Error(result.cancelled?'Generation cancelled.':result.message)}
      if(controller.signal.aborted||!alive.current)return
      setApplying(true)
      const applied=await applyCreativeTimelineDraft(result.draft)
      if(!applied.ok)throw new Error(applied.message)
      if(!alive.current)return
      useTimelineStore.getState().setPreviewMode('timeline')
      useTimelineStore.getState().setPlayheadUs(result.draft.proposedClips[0]?.timelineStartUs??0)
      onComplete(result.warnings,result.draft.executionReport)
    }catch(e){if(alive.current)setError(e instanceof Error?e.message:'Generation failed.')}
    finally{ctrl.current=null;if(alive.current){setRunning(false);setApplying(false);onBusy(false)}}
  }
  const toggle=(label:string,description:string,value:boolean,set:(v:boolean)=>void)=><label className="studio-toggle-row"><span><strong>{label}</strong><small>{description}</small></span><input type="checkbox" className="studio-switch" checked={value} onChange={e=>set(e.target.checked)}/></label>
  const choices=(items:readonly string[],value:string,set:(s:string)=>void)=><div className="grid grid-cols-2 gap-2">{items.map(item=><button className={'studio-choice '+(value===item?'selected':'')} type="button" key={item} onClick={()=>set(item)}>{item}</button>)}</div>
  if(running)return <div className="studio-page flex-1 flex items-center justify-center overflow-auto p-8"><div className="w-full max-w-4xl space-y-4">
    <div className="studio-panel p-7"><div className="flex justify-between items-start"><div><div className="studio-accent flex gap-2 items-center"><Loader2 size={16} className="animate-spin"/>{applying?'Applying validated draft':'Generating edit'}</div><h1 className="studio-title mt-3">{project?.name}</h1><p className="studio-muted mt-2">{applying?'Validating and applying the timeline.':progress?.message??'Preparing media…'}</p></div><span className="studio-tag font-mono">{Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')} elapsed</span></div><div className="studio-progress mt-5"><div style={{width:progress?.totalStages?Math.min(100,Math.max(0,(progress.stageIndex-1+Math.min(1,Math.max(0,(progress.stagePercent??0)/100)))/progress.totalStages*100))+'%':'0%'}}/></div><p className="studio-muted mt-3">{progress? 'Stage '+progress.stageIndex+' of '+progress.totalStages:'Waiting for analysis'} · {videos.length} source clips</p></div>
    <div className="studio-panel p-5"><p className="studio-muted">Source footage</p><div className="flex gap-3 mt-3 flex-wrap">{videos.map(a=><div key={a.id} className="studio-panel w-35 overflow-hidden">{thumbs[a.id]?.dataUrl?<img className="aspect-video object-cover w-full" src={thumbs[a.id]?.dataUrl??undefined} alt=""/>:<FileVideo className="m-4"/>}<div className="truncate p-2 text-xs">{getMediaFileName(a.path)}</div></div>)}</div></div>
    {!!progress?.warnings.length&&<details className="studio-panel p-4"><summary>Processing warnings</summary><ul>{progress.warnings.map((w,i)=><li key={i} className="studio-muted">{w}</li>)}</ul></details>}
    <div className="flex justify-end"><Button disabled={applying||!!ctrl.current?.signal.aborted} onClick={()=>ctrl.current?.abort()}>Cancel generation</Button></div>
  </div></div>
  if(!project)return <div className="studio-page p-8"><p>Open a project to begin editing.</p><Button onClick={onBack}>Back home</Button></div>
  return <div className="studio-page flex-1 min-h-0 flex flex-col">
    <header className="studio-subbar"><Button variant="ghost" onClick={onBack}><ArrowLeft size={14}/> Back to Home</Button><span className="studio-accent">{modeInfo.title}</span><span className="studio-muted truncate">{project.name}</span></header>
    <div className={'flex-1 min-h-0 overflow-auto grid '+(mode==='prompt'?'grid-cols-1':'lg:grid-cols-[minmax(0,1fr)_minmax(320px,38%)]')}>
      <section className="p-6 lg:p-8 flex flex-col gap-5 min-w-0">
        <div className="flex justify-between items-start gap-2"><div><h1 className="studio-title">{modeInfo.title}</h1><p className="studio-muted mt-1">{modeInfo.description}</p></div><Button disabled={importing} onClick={()=>{setDirections([]);void mediaActions.importMediaWithDialog()}}><FolderOpen size={15}/> {importing?'Importing…':'Add media'}</Button></div>
        <button disabled={importing} onClick={()=>{setDirections([]);void mediaActions.importMediaWithDialog()}} className="studio-upload"><div className="studio-mode-icon studio-mode-icon-active"><Clapperboard size={22}/></div><strong>Browse and import media</strong><span className="studio-muted">Choose local video files to analyze. Optionally import audio for background music or sound accents.</span></button>
        <div><h2 className="text-base font-semibold mb-3">Imported media ({project.assets.length})</h2>{project.assets.length===0?<p className="studio-muted">Add one or more videos to begin.</p>:<div className="grid grid-cols-2 sm:grid-cols-3 gap-3">{project.assets.map(a=><article className="studio-panel overflow-hidden relative" key={a.id}><div className="aspect-video bg-black/25 flex items-center justify-center">{thumbs[a.id]?.dataUrl?<img className="w-full h-full object-cover" alt="" src={thumbs[a.id]?.dataUrl??undefined}/>:<FileVideo size={24} className="studio-muted"/>}</div><button className="studio-remove" title="Remove media from project" aria-label={'Remove '+getMediaFileName(a.path)} onClick={()=>{mediaActions.removeAssetFromProject(a.id);setDirections([])}}><X size={14}/></button><div className="px-3 py-2"><strong className="block truncate text-xs">{getMediaFileName(a.path)}</strong><span className="studio-muted text-xs">{formatDurationUs(a.durationUs)} · {a.mediaType}{availability[a.id]===false?' · Missing':''}</span></div></article>)}</div>}</div>
        {importNotice&&<p className="studio-muted">{importNotice}</p>}{failures.length>0&&<p role="alert" className="studio-error">{failures.length} media file(s) failed to import. Check media in Advanced Editor.</p>}
        <label className="block"><span className="font-medium block mb-2">{mode==='prompt'?'Editing instructions':'Optional creative instructions'}</span><textarea className="studio-input w-full min-h-28 resize-y" value={instructions} maxLength={3000} placeholder={mode==='prompt'?'Describe the edit you want…':'Add specific instructions for AI…'} onChange={e=>{setInstructions(e.target.value);setDirections([])}}/></label>
        {mode==='prompt'&&<div className="flex gap-2 flex-wrap">{['Create a cinematic 30-second gym reel with dramatic grading.','Make a concise vlog with key moments and clear captions.','Create a fast-paced workout montage.'].map(p=><button key={p} className="studio-choice" onClick={()=>setInstructions(p)}>{p}</button>)}</div>}
        {!!directions.length&&<section className="space-y-3"><h2 className="text-lg font-semibold">Choose your creative direction</h2>{directions.map(d=><button key={d.directionId} className={'studio-panel p-4 w-full text-left '+(selectedDirection===d.directionId?'studio-selected':'')} onClick={()=>setSelectedDirection(d.directionId)}><strong>{d.title}</strong><p className="studio-muted mt-1">{d.concept}</p><p className="studio-muted text-xs mt-2">{d.pacingStrategy}</p></button>)}</section>}
      </section>
      <aside className="studio-side flex flex-col gap-5 p-6 min-w-0">
        {mode==='quick'&&<><div><h2 className="studio-section-title">Content type</h2>{choices(QUICK_TYPES,contentType,setContentType)}</div><div><h2 className="studio-section-title">Speech & pacing</h2>{toggle('Speech analysis','Use local transcription for spoken content',speech,setSpeech)}{toggle('Smart cuts / silence removal','Ask AI to omit dead air using available evidence',trimSilence,setTrimSilence)}{toggle('Caption overlays','Add editable captions from retained speech',captions,setCaptions)}</div></>}
        {mode==='creative'&&<><div><h2 className="studio-section-title">Creative style</h2><div className="grid grid-cols-3 gap-2">{CREATIVE_STYLES.map(v=><button key={v} onClick={()=>{setStyle(v);setDirections([])}} className={'studio-choice overflow-hidden !p-0 '+(v===style?'selected':'')}>{styleImages[v]&&<img src={styleImages[v]} alt="" className="w-full aspect-video object-cover"/>}<span className="block px-2 py-2 text-xs">{v}</span></button>)}</div></div><div><h2 className="studio-section-title">Editing intensity</h2>{choices(['Calm','Balanced','Dynamic','Energetic'],energy,v=>{setEnergy(v);setDirections([])})}</div></>}
        <div><h2 className="studio-section-title">Analysis & visuals</h2><p className="studio-muted text-xs mt-2 mb-2">ReelX editing skills active · {indexedReferences} indexed references. Manage examples in Settings.</p>{indexedReferences>0&&toggle('Reference pacing','Use matching analyzed examples as pacing guidance',useReferences,setUseReferences)}{mode!=='quick'&&toggle('Speech analysis','Transcribe spoken moments',speech,v=>{setSpeech(v);setDirections([])})}{mode!=='quick'&&toggle('Caption overlays','Add editable captions from retained speech when speech analysis is enabled',captions,setCaptions)}{toggle('Visual AI analysis','Require local vision analysis when enabled',vision,v=>{setVision(v);setDirections([])})}{toggle('Color grading preference','Request supported color adjustments',grading,v=>{setGrading(v);setDirections([])})}<label className="studio-label mt-3">Motion finishing<select className="studio-input w-full" value={motionStyle} onChange={e=>setMotionStyle(e.target.value as MotionStyle)}>{Object.entries(MOTION_STYLES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><p className="studio-muted text-xs mt-2">Editable camera moves and impact accents on suitable, analyzed shots. Preserves full-body framing.</p>{speech&&captions&&<label className="studio-label mt-3">Caption style<select className="studio-input w-full" value={captionStyle} onChange={e=>setCaptionStyle(e.target.value as CaptionStyle)}>{Object.entries(CAPTION_STYLES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}</div>
        <div><h2 className="studio-section-title">Audio finishing</h2><label className="studio-label">Background music<select className="studio-input w-full" value={audioAssets.some(a=>a.id===musicAssetId)?musicAssetId:''} onChange={e=>setMusicAssetId(e.target.value)}><option value="">No background music</option>{audioAssets.map(a=><option key={a.id} value={a.id}>{getMediaFileName(a.path)}</option>)}</select></label><p className="studio-muted text-xs mt-2">Import your own or licensed audio to add fades and speech-aware volume automation.</p>{musicAssetId&&toggle('Align music beats','Find a soundtrack start offset that matches more hard cuts without changing video timing.',syncMusicBeats,setSyncMusicBeats)}<label className="studio-label mt-3">Sound accents<select className="studio-input w-full" value={accentAssets.some(a=>a.id===soundAccentAssetId)?soundAccentAssetId:''} onChange={e=>setSoundAccentAssetId(e.target.value)}><option value="">No sound accents</option>{accentAssets.map(a=><option key={a.id} value={a.id}>{getMediaFileName(a.path)}</option>)}</select></label><p className="studio-muted text-xs mt-2">Import a separate short sound effect (0.08–2s). ReelX places it on selected hard cuts, away from detected dialogue.</p></div>
        <div><h2 className="studio-section-title">Output preferences</h2><label className="studio-label">Resolution & frame rate<select className="studio-input w-full" value={outputPreset} onChange={e=>{const p=PROJECT_PRESETS.find(p=>p.id===e.target.value);if(p){useProjectStore.getState().updateProjectSettings(p.settings);setDirections([])}}}><option value="custom" disabled>Custom project settings</option>{PROJECT_PRESETS.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label><label className="studio-label mt-3">Target duration<select className="studio-input w-full" value={targetSeconds} onChange={e=>{setTargetSeconds(e.target.value);setDirections([])}}>{['auto','15','30','60','90'].map(t=><option value={t} key={t}>{t==='auto'?'Auto':t+' seconds'}</option>)}</select></label></div>
        {hasTrackClips&&toggle('Replace primary video track','Replaces the primary video track, generated music, sound accents and text overlays. Other manually created tracks remain.',replace,setReplace)}
        {warnings.length>0&&<details className="studio-panel p-3"><summary className="studio-muted">{warnings.length} planning warnings</summary>{warnings.map((w,i)=><p key={i} className="studio-muted mt-2">{w}</p>)}</details>}
        {(error||projectError)&&<div role="alert" className="studio-error"><AlertTriangle size={15}/>{error||projectError}</div>}
        </aside>
    </div>
    <div className="studio-generation-footer flex items-center justify-between gap-4"><p className="studio-muted text-xs">Preferences guide AI planning. Unsupported effects are reported after generation.</p><Button className="min-w-48" variant="primary" disabled={!videos.length||importing||(mode==='prompt'&&!instructions.trim())||(hasTrackClips&&!replace)} onClick={()=>void run(directions.find(d=>d.directionId===selectedDirection))}>{directions.length?<CheckCircle2 size={16}/>:<Sparkles size={16}/>} {directions.length?'Generate selected direction':mode==='creative'?'Analyze & propose directions':'Generate '+modeInfo.title}</Button></div>
  </div>
}
