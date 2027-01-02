import type { CreativeDraftExecutionReport } from '@shared/creativeTimelineDraft'
import { useState } from 'react'
import { ArrowLeft, Clapperboard, Download, Redo2, Save, Sparkles, Undo2 } from 'lucide-react'
import { getProjectTimelineDurationUs, formatTimelineTimecode } from '@shared/timeline'
import { formatFrameRate } from '@shared/project'
import { useProjectStore } from '../store/projectStore'
import { useMediaStore } from '../store/mediaStore'
import { TimelinePreviewMonitor } from '../components/preview/TimelinePreviewMonitor'
import { ExportDialog } from '../components/export/ExportDialog'
import { Button } from '../components/ui/Button'
import { timelineActions } from '../lib/timelineActions'
import { MODE_DETAILS, type StudioMode } from '@shared/studioModes'

interface Props { mode:StudioMode|null; warnings:string[]; report:CreativeDraftExecutionReport|null; onHome:()=>void; onAdvanced:()=>void; onRefine:(instructions:string)=>void; onSave:()=>void; onBusyChange:(busy:boolean)=>void }
export function OutputStudioView({mode,warnings,report,onHome,onAdvanced,onRefine,onSave,onBusyChange}:Props) {
  const project=useProjectStore(s=>s.activeProject)
  const availability=useMediaStore(s=>s.availability)
  const canUndo=useProjectStore(s=>s.undoStack.length>0)
  const canRedo=useProjectStore(s=>s.redoStack.length>0)
  const dirty=useProjectStore(s=>s.isDirty)
  const [instructions,setInstructions]=useState('')
  const [exportOpen,setExportOpen]=useState(false)
  const duration=project?getProjectTimelineDurationUs(project.tracks):0
  return <div className="studio-page flex flex-col min-h-0 flex-1">
    <div className="studio-subbar"><Button variant="ghost" onClick={onHome}><ArrowLeft size={14}/> Home</Button><strong className="truncate">{project?.name??'No project'}</strong>{mode&&<span className="studio-tag">{MODE_DETAILS[mode].title}</span>}<span className="studio-muted">{dirty?'Unsaved':'Saved'}</span><div className="flex flex-1 justify-end gap-2"><Button size="sm" variant="ghost" disabled={!canUndo} onClick={()=>timelineActions.undo()} title="Undo"><Undo2 size={15}/></Button><Button size="sm" variant="ghost" disabled={!canRedo} onClick={()=>timelineActions.redo()} title="Redo"><Redo2 size={15}/></Button><Button size="sm" disabled={!project} onClick={onSave}><Save size={14}/> Save</Button><Button size="sm" onClick={onAdvanced}><Clapperboard size={14}/> Advanced Editor</Button><Button size="sm" variant="primary" disabled={!duration} onClick={()=>setExportOpen(true)}><Download size={14}/> Export</Button></div></div>
    <div className="flex-1 min-h-0 flex overflow-hidden">
      <aside className="studio-side w-[320px] xl:w-[390px] shrink-0 p-4 flex flex-col gap-4 overflow-auto">
        <div className="studio-panel p-4"><h2 className="flex gap-2 items-center text-base font-semibold"><Sparkles className="studio-accent" size={17}/> AI Refine</h2><p className="studio-muted my-2">Regenerate an edit from the original footage using revised instructions. Review the replacement settings before applying.</p><textarea className="studio-input w-full min-h-28" placeholder="Make the introduction more engaging…" value={instructions} maxLength={3000} onChange={e=>setInstructions(e.target.value)}/><Button className="w-full mt-3" variant="primary" disabled={!project||!instructions.trim()} onClick={()=>onRefine(instructions)}>Configure refinement <Sparkles size={15}/></Button></div>
        <div><h3 className="studio-section-title">Quick adjustments</h3><div className="flex gap-2 flex-wrap">{['Reduce to 20 seconds','Make the pacing smoother','Give it a cinematic look','Tighten the introduction'].map(x=><button key={x} className="studio-choice" onClick={()=>setInstructions(x)}>{x}</button>)}</div></div>
        <div className="studio-panel p-4"><h3 className="studio-section-title">Manual editing tools</h3><p className="studio-muted">Open the advanced editor for clip trimming, text overlays, effects, audio and framing controls.</p><Button className="mt-3 w-full" onClick={onAdvanced}>Open advanced editor</Button></div>
        {report&&<div className="studio-panel p-4"><h3 className="studio-section-title">Last generated finishing</h3><dl className="grid grid-cols-2 gap-y-2 text-xs"><dt className="studio-muted">Motion clips</dt><dd>{report.motionClipCount??0}</dd><dt className="studio-muted">Speech captions</dt><dd>{report.generatedCaptionCount??0}</dd><dt className="studio-muted">Sound accents</dt><dd>{report.soundAccentClipCount??0}</dd>{report.musicBeatAlignedCuts!==undefined&&<><dt className="studio-muted">Beat-aligned cuts</dt><dd>{report.musicBeatAlignedCuts} / {report.musicBeatCandidateCuts??0}</dd><dt className="studio-muted">Music start offset</dt><dd>{((report.musicBeatOffsetUs??0)/1000).toFixed(0)} ms</dd></>}</dl></div>}
        {warnings.length>0&&<details className="studio-panel p-3"><summary>{warnings.length} generation warnings</summary>{warnings.map((w,i)=><p className="studio-muted mt-2" key={i}>{w}</p>)}</details>}
        {project&&<div className="studio-panel p-4 mt-auto"><h3 className="studio-section-title">Generated timeline</h3><dl className="grid grid-cols-2 gap-y-2 text-xs"><dt className="studio-muted">Duration</dt><dd className="font-mono">{formatTimelineTimecode(duration)}</dd><dt className="studio-muted">Resolution</dt><dd>{project.settings.width} × {project.settings.height}</dd><dt className="studio-muted">Frame rate</dt><dd>{formatFrameRate(project.settings.fpsNumerator,project.settings.fpsDenominator)}</dd><dt className="studio-muted">Clips</dt><dd>{project.tracks.reduce((n,t)=>n+t.clips.length,0)}</dd></dl></div>}
      </aside>
      <section className="flex-1 min-w-0 flex flex-col p-5"><div className="flex justify-between items-center mb-3"><strong>AI edit preview</strong><span className="studio-muted">Timeline preview</span></div><div className="studio-panel min-h-0 flex flex-1 overflow-hidden"><TimelinePreviewMonitor project={project} availability={availability}/></div></section>
    </div>
    <ExportDialog isOpen={exportOpen} project={project} onClose={()=>setExportOpen(false)} onBusyChange={onBusyChange}/>
  </div>
}
