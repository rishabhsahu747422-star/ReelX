import { ArrowRight, Clapperboard, FolderOpen, FolderPlus, Mic, PencilLine, RefreshCw, Sparkles, Trash2, Film } from 'lucide-react'
import { useState } from 'react'
import type { AppRoute } from '@shared/routes'
import { useProjectStore } from '../store/projectStore'
import { Button } from '../components/ui/Button'
import { MODE_DETAILS, STUDIO_MODES, type StudioMode } from '@shared/studioModes'

const icons = { auto: Sparkles, quick: Mic, creative: Clapperboard, prompt: PencilLine }
interface HomeViewProps {
  onNavigate: (route: AppRoute) => void
  onNewProject: () => void
  onSelectMode: (mode: StudioMode) => void
  onOpenProjectDialog: () => void
  onOpenRecentProject: (filePath: string) => void
  onRefreshRecent: () => void
  onRemoveRecent: (filePath: string) => void
  libraryOnly?: boolean
}
export function HomeView({ onNavigate, onNewProject, onSelectMode, onOpenProjectDialog,
  onOpenRecentProject, onRefreshRecent, onRemoveRecent, libraryOnly = false }: HomeViewProps) {
  const recent = useProjectStore(s => s.recentProjects)
  const active = useProjectStore(s => s.activeProject)
  const busy = useProjectStore(s => s.isLoadingProject)
  const loading = useProjectStore(s => s.isLoadingRecent)
  const error = useProjectStore(s => s.error)
  const [query, setQuery] = useState('')
  const projects = recent.filter(p => p.name.toLowerCase().includes(query.toLowerCase()))
  return <div className="studio-page flex-1 overflow-y-auto">
    <div className="mx-auto flex min-h-full max-w-[1500px] flex-col gap-8 px-8 py-8 lg:px-14">
      <header className="flex items-start justify-between gap-4">
        <div><h1 className="studio-title">{libraryOnly ? 'Project Library' : 'What will you create today?'}</h1>
          <p className="studio-muted mt-2">{libraryOnly ? 'Open and manage your local ReelX projects.' : 'Choose an AI editing workflow to turn raw footage into your next video.'}</p></div>
        <div className="flex gap-2 shrink-0"><Button onClick={onOpenProjectDialog} disabled={busy}><FolderOpen size={15}/> Open project</Button><Button variant="primary" onClick={onNewProject} disabled={busy}><FolderPlus size={15}/> New project</Button></div>
      </header>
      {error && <div role="alert" className="studio-error">{error} <button onClick={() => useProjectStore.getState().setError(null)}>Dismiss</button></div>}
      {!libraryOnly && <section className="grid grid-cols-2 gap-4 xl:grid-cols-4 my-auto">
        {STUDIO_MODES.map(mode => { const Icon=icons[mode]; const item=MODE_DETAILS[mode]; return <button type="button" key={mode} disabled={busy} onClick={() => onSelectMode(mode)} className="studio-mode-card group text-left">
          <div className="flex justify-between items-center"><div className={'studio-mode-icon '+(mode==='auto'?'studio-mode-icon-active':'')}><Icon size={20}/></div><span className="studio-tag">{item.tag}</span></div>
          <h2 className="mt-5 text-[19px] font-semibold tracking-tight">{item.title}</h2><p className="studio-muted mt-2 leading-relaxed">{item.description}</p>
          <div className="studio-mode-action mt-auto"><span>{item.action}</span><ArrowRight size={17}/></div>
        </button> })}
      </section>}
      {active && <div className="studio-panel flex items-center justify-between gap-4 p-3.5"><div className="flex items-center gap-3 min-w-0"><Film size={18} className="studio-accent"/><div className="min-w-0"><strong className="block truncate">{active.name}</strong><span className="studio-muted">Active project · {active.assets.length} media files</span></div></div><div className="flex gap-2"><Button onClick={() => onNavigate('studio')} disabled={!active.tracks.some(t=>t.clips.length)}>Output studio</Button><Button onClick={() => onNavigate('editor')}>Advanced editor <ArrowRight size={14}/></Button></div></div>}
      <section className="pb-2">
        <div className="flex items-center justify-between mb-3"><h2 className="text-lg font-semibold">{libraryOnly ? 'Your projects' : 'Recent projects'}</h2><div className="flex items-center gap-2">{libraryOnly && <input className="studio-input" placeholder="Search projects" value={query} onChange={e=>setQuery(e.target.value)}/>}<Button size="sm" variant="ghost" onClick={onRefreshRecent} disabled={loading}><RefreshCw size={13} className={loading?'animate-spin':''}/> Refresh</Button>{!libraryOnly && <Button variant="ghost" size="sm" onClick={() => onNavigate('library')}>View all projects <ArrowRight size={13}/></Button>}</div></div>
        {projects.length===0 ? <div className="studio-panel p-8 text-center studio-muted"> {query ? 'No matching projects.' : 'No saved projects yet. Create an edit to get started.'}</div> : <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{projects.slice(0,libraryOnly?undefined:4).map(p=><article className="studio-panel overflow-hidden" key={p.filePath}><button className="w-full text-left px-4 py-4 hover:bg-white/5 disabled:opacity-60" onClick={()=>onOpenRecentProject(p.filePath)} disabled={busy||!p.exists}><Film size={26} className="studio-accent mb-3"/><strong className="block truncate">{p.name}</strong><p className="studio-muted truncate mt-1">{p.exists?new Date(p.lastOpenedAt).toLocaleDateString():'Missing file'}</p></button><div className="flex items-center justify-between px-4 pb-3"><span className="studio-muted text-xs">Local project</span><button className="studio-icon-button" title="Remove from recent list (keeps file)" aria-label={'Remove '+p.name+' from recent list'} onClick={()=>onRemoveRecent(p.filePath)}><Trash2 size={14}/></button></div></article>)}</div>}
      </section>
    </div>
  </div>
}
