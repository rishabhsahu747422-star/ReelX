import { ArrowUpRight, Clapperboard, Download, Film, FolderPlus, Sparkles, Wand2 } from 'lucide-react'
import { formatDurationUs } from '@shared/media'
import { getProjectTimelineDurationUs } from '@shared/timeline'
import type { Project } from '@shared/project'
import { CreativeWorkflowPanel } from '../components/analysis/CreativeWorkflowPanel'
import { TimelinePreviewMonitor } from '../components/preview/TimelinePreviewMonitor'
import { useMediaStore } from '../store/mediaStore'
import { useProjectStore } from '../store/projectStore'

interface AIStudioViewProps {
  project: Project | null
  onCreateProject: () => void
  onOpenProject: () => void
  onImportMedia: () => void
  onOpenExport: (autoOutputPath?: string) => void
  onReviewTimeline: () => void
  onBusyChange: (busy: boolean) => void
  busy: boolean
}

export function AIStudioView({
  project, onCreateProject, onOpenProject, onImportMedia, onOpenExport, onReviewTimeline, onBusyChange, busy
}: AIStudioViewProps) {
  const availability = useMediaStore((state) => state.availability)
  const clipEffects = useProjectStore((state) => state.clipEffects)
  const textOverlays = useProjectStore((state) => state.textOverlays)
  const videos = project?.assets.filter((asset) => asset.mediaType === 'video') ?? []
  const footageDuration = videos.reduce((sum, asset) => sum + (asset.durationUs ?? 0), 0)
  const clipCount = project?.tracks.reduce((sum, track) => sum + track.clips.length, 0) ?? 0
  const timelineDuration = project ? getProjectTimelineDurationUs(project.tracks) : 0
  const setProjectSettings = useProjectStore((state) => state.updateProjectSettings)
  const aspect = project && [[1080,1920],[1920,1080],[1080,1080],[1080,1350]].some(([w,h]) => project.settings.width === w && project.settings.height === h)
    ? `${project.settings.width}x${project.settings.height}` : 'custom'
  const effects = Object.values(clipEffects).reduce((sum, entry) => sum + entry.length, 0)

  return (
    <section className="rx-studio" aria-label="AI Studio">
      <div className="rx-studio-header">
        <div>
          <div className="rx-kicker"><Sparkles size={15} /> AI STUDIO</div>
          <h1>Make the cut<span>.</span></h1>
          <p>Bring your footage. Let ReelX find the story, cut the shots and build your video.</p>
        </div>
        <div className="rx-studio-header-meta">
          <span><Film size={15} /> {videos.length} source videos</span>
          <span>{formatDurationUs(footageDuration)} footage</span>
          {project && <span>{project.settings.width} × {project.settings.height}</span>}
        </div>
      </div>
      {!project ? (
        <section className="rx-no-project">
          <Wand2 size={34} />
          <h2>Start with a new AI video</h2>
          <p>Create a project to import your raw clips and generate an edit.</p>
          <button className="rx-generate" onClick={onCreateProject}><FolderPlus size={18} /> Create project <ArrowUpRight size={17} /></button>
          <button className="rx-outline" onClick={onOpenProject}>Open existing project</button>
        </section>
      ) : (
        <div className="rx-studio-grid">
          <div className="rx-studio-controls">
            <div className="rx-format-picker">
              <label htmlFor="studio-aspect"><strong>Output format</strong><span>{clipCount > 0 ? 'Change framing in the timeline editor.' : 'Choose framing before generation.'}</span></label>
              <select id="studio-aspect" value={aspect} disabled={busy || clipCount > 0} onChange={(event) => {
                if (event.target.value === 'custom') return
                const [width, height] = event.target.value.split('x').map(Number)
                if (width && height) setProjectSettings({ ...project.settings, width, height })
              }}>
                <option value="custom" disabled>Custom · {project.settings.width} × {project.settings.height}</option>
                <option value="1080x1920">Vertical · 9:16</option>
                <option value="1920x1080">Landscape · 16:9</option>
                <option value="1080x1080">Square · 1:1</option>
                <option value="1080x1350">Portrait · 4:5</option>
              </select>
            </div>
            <CreativeWorkflowPanel key={project.id} project={project} studio initialAssetId=""
              onClose={() => undefined} onImportMedia={onImportMedia}
              onOpenExport={onOpenExport} onReviewTimeline={onReviewTimeline}
              onBusyChange={onBusyChange} />
          </div>
          <aside className="rx-studio-preview" aria-label="Generated video preview">
            <header className="rx-preview-title">
              <div><span className="rx-kicker">OUTPUT</span><h2>Your video</h2></div>
              <span className="rx-status-dot" data-ready={timelineDuration > 0}>{timelineDuration > 0 ? 'Timeline ready' : 'Awaiting edit'}</span>
            </header>
            <div className="rx-preview-screen">
              {timelineDuration > 0 ? <TimelinePreviewMonitor project={project} availability={availability} /> : (
                <div className="rx-preview-empty">
                  <div className="rx-preview-symbol"><Clapperboard size={39} strokeWidth={1.2} /></div>
                  <h3>From footage to film.</h3>
                  <p>Your generated timeline will appear here.</p>
                </div>
              )}
            </div>
            <div className="rx-output-metrics">
              <div><strong>{formatDurationUs(timelineDuration)}</strong><small>Duration</small></div>
              <div><strong>{clipCount}</strong><small>Clips</small></div>
              <div><strong>{effects}</strong><small>Effects</small></div>
              <div><strong>{textOverlays.length}</strong><small>Text</small></div>
            </div>
            <div className="rx-preview-actions">
              <button className="rx-outline" disabled={busy || timelineDuration <= 0} onClick={onReviewTimeline}><Clapperboard size={16} /> Edit timeline</button>
              <button className="rx-generate" disabled={busy || timelineDuration <= 0} onClick={() => onOpenExport()}><Download size={16} /> Export video</button>
            </div>
            <div className="rx-workflow-caption">
              <span>Footage</span><ArrowUpRight size={13}/><span>AI edit</span><ArrowUpRight size={13}/><span>Preview</span><ArrowUpRight size={13}/><span>MP4</span>
            </div>
          </aside>
        </div>
      )}
    </section>
  )
}
