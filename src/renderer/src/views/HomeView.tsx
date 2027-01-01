import { AlertCircle, ArrowRight, ArrowUpRight, Clock, Film, FolderOpen, Plus, RefreshCw, Sparkles, Trash2, Wand2, Clapperboard, Download } from 'lucide-react'
import type { AppRoute } from '@shared/routes'
import { useProjectStore } from '../store/projectStore'

interface HomeViewProps {
  onNavigate: (route: AppRoute) => void
  onNewProject: () => void
  onOpenProjectDialog: () => void
  onOpenRecentProject: (filePath: string) => void
  onRefreshRecent: () => void
  onRemoveRecent: (filePath: string) => void
  onImportMedia: () => void
}

export function HomeView({
  onNavigate, onNewProject, onOpenProjectDialog, onOpenRecentProject, onRefreshRecent, onRemoveRecent
}: HomeViewProps) {
  const activeProject = useProjectStore((state) => state.activeProject)
  const isDirty = useProjectStore((state) => state.isDirty)
  const recentProjects = useProjectStore((state) => state.recentProjects)
  const isLoadingProject = useProjectStore((state) => state.isLoadingProject)
  const isLoadingRecent = useProjectStore((state) => state.isLoadingRecent)
  const error = useProjectStore((state) => state.error)
  const clearError = useProjectStore((state) => state.setError)

  return (
    <div className="rx-home">
      <div className="rx-home-inner">
        <header className="rx-home-top">
          <span className="rx-kicker"><Sparkles size={15} /> YOUR VIDEO WORKSPACE</span>
          <button className="rx-outline" onClick={() => onNavigate('settings')}>AI &amp; media setup <ArrowUpRight size={14} /></button>
        </header>
        <section className="rx-home-hero">
          <div className="rx-hero-copy">
            <h1>Raw footage.<br /> <span>Finished stories.</span></h1>
            <p>Turn your gym and fitness footage into a real edited video with local AI. Choose a creative direction, or let ReelX make the cut.</p>
            <div className="rx-home-actions">
              <button className="rx-generate" disabled={isLoadingProject} onClick={onNewProject}><Plus size={19} /> Create AI video <ArrowRight size={18} /></button>
              <button className="rx-outline" disabled={isLoadingProject} onClick={onOpenProjectDialog}><FolderOpen size={18} /> Open project</button>
            </div>
          </div>
          <div className="rx-home-demo" aria-label="ReelX workflow">
            <div className="rx-demo-flow">
              <div><Film size={21} /><span>Raw footage</span></div>
              <span className="rx-demo-line"/>
              <div className="rx-demo-ai"><Wand2 size={27}/><span>AI edit</span></div>
              <span className="rx-demo-line"/>
              <div><Clapperboard size={21}/><span>Timeline</span></div>
              <span className="rx-demo-line"/>
              <div><Download size={21}/><span>MP4</span></div>
            </div>
            <div className="rx-demo-track" aria-hidden="true"><i/><i/><i/><i/><i/><i/></div>
            <span className="rx-demo-caption">Analyze. Select. Edit. Export.</span>
          </div>
        </section>
        {error && <div role="alert" className="rx-home-error"><AlertCircle size={17}/><span>{error}</span><button onClick={() => clearError(null)}>Dismiss</button></div>}
        {activeProject && <button className="rx-resume" onClick={() => onNavigate('editor')}>
          <div className="rx-resume-icon"><Clapperboard size={23}/></div>
          <div><strong>{activeProject.name}</strong><small>{isDirty ? 'Unsaved changes' : 'Saved'} · {activeProject.assets.length} media files · {activeProject.settings.width} × {activeProject.settings.height}</small></div>
          <span>Resume AI Studio <ArrowRight size={17}/></span>
        </button>}
        <section className="rx-recents">
          <header><h2>Recent projects</h2><button className="rx-outline" disabled={isLoadingRecent} onClick={onRefreshRecent}><RefreshCw size={14} className={isLoadingRecent ? 'animate-spin' : ''}/> Refresh</button></header>
          {recentProjects.length === 0 ? <div className="rx-recent-empty"><Clock size={24}/><span>Your saved projects will appear here.</span></div> :
            <div className="rx-recent-list">
              {recentProjects.map((entry) => (
                <div className="rx-recent-row" key={entry.filePath}>
                  <div className="rx-recent-icon"><Film size={20}/></div>
                  <button className="rx-recent-open" disabled={!entry.exists || isLoadingProject} onClick={() => onOpenRecentProject(entry.filePath)}>
                    <strong>{entry.name}{entry.exists ? '' : ' (missing file)'}</strong>
                    <small>{entry.filePath}</small>
                  </button>
                  <span className="rx-recent-date">{new Date(entry.lastOpenedAt).toLocaleDateString()}</span>
                  <button className="rx-outline" disabled={!entry.exists || isLoadingProject} onClick={() => onOpenRecentProject(entry.filePath)}>Open <ArrowUpRight size={14}/></button>
                  <button className="rx-icon-btn" aria-label={`Remove ${entry.name} from recent projects`} onClick={() => onRemoveRecent(entry.filePath)}><Trash2 size={15}/></button>
                </div>
              ))}
            </div>}
        </section>
        <div className="rx-home-footer"><span>REELX<span className="rx-accent">.</span></span><small>Local projects. Real editable timelines. Your footage stays yours.</small><button onClick={() => onNavigate('settings')}>Settings <ArrowUpRight size={14}/></button></div>
      </div>
    </div>
  )
}
