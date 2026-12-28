import { FileDown } from 'lucide-react'
import { lazy, Suspense, useCallback, useState } from 'react'
import { FRAME_SPECS } from '../../electron/ipc/contract'
import { FrameGlyph } from '@/components/frame-glyph'
import { Button } from '@/components/ui/button'
import { useProjects } from '@/stores/projects'

// The summary needs the frame geometry (three.js), so it loads when first opened.
const SummaryPdfExport = lazy(() => import('@/features/reports/SummaryReport').then((m) => ({ default: m.SummaryPdfExport })))

/** The window-wide header above every page: the current build and the Export report button. */
export function AppHeader() {
  const project = useProjects((s) => s.projects.find((p) => p.id === s.currentId) ?? null)
  const [exporting, setExporting] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const done = useCallback((s: string | null) => {
    setExporting(false)
    setStatus(s)
  }, [])
  return (
    <header data-testid="app-header" className="app-header flex h-10 shrink-0 items-center gap-3 border-b border-line bg-chrome px-4">
      {project ? (
        <span className="flex min-w-0 items-center gap-2 text-label">
          <FrameGlyph type={project.frameType} className="size-4 shrink-0 text-fg-subtle" />
          <span className="truncate font-medium text-fg">{project.name}</span>
          <span className="shrink-0 text-fg-subtle">{FRAME_SPECS[project.frameType].name}</span>
        </span>
      ) : <span className="text-label text-fg-subtle">No project open</span>}
      {status && <span className="ml-auto max-w-[32rem] truncate text-caption text-fg-muted" role="status" title={status} data-testid="header-export-status">{status}</span>}
      <Button size="sm" variant="primary" className={status ? undefined : 'ml-auto'} disabled={!project || exporting} data-testid="header-export-report"
        onClick={() => { setStatus(null); setExporting(true) }}
        disabledReason={project ? null : 'Open or create a project first.'}
        title="Saves a short PDF of the build (type, top view, components, physics, drag and vibration) and opens it">
        <FileDown /> {exporting ? 'Preparing PDF…' : 'Export report'}
      </Button>
      {project && exporting && (
        <Suspense fallback={null}>
          <SummaryPdfExport project={project} onDone={done} />
        </Suspense>
      )}
    </header>
  )
}
