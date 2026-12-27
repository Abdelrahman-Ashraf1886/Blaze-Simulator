import { useState } from 'react'
import { Navigate, useParams, useSearchParams } from 'react-router'
import type { AssemblyDocument, Project } from '../../../electron/ipc/contract'
import { Button } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Analysis } from '../analysis/analysis'
import { AerodynamicsReport } from './AerodynamicsReport'
import { VibrationModalReport } from './VibrationModalReport'
import './reports.css'

export const REPORT_TABS = [
  { id: 'aerodynamics', label: 'Aerodynamics' },
  { id: 'vibration', label: 'Vibration and Modal Analysis' },
] as const
export type ReportTab = (typeof REPORT_TABS)[number]['id']

/** The search parameter that opens the Analysis view of the Engineering Analysis page. */
export const REPORTS_VIEW = 'reports'

/** The reports now live in Engineering Analysis › Analysis: old /reports links land there. */
export default function ReportsRedirect() {
  const { projectId } = useParams()
  const [params] = useSearchParams()
  const tab = params.get('tab') === 'vibration' ? '&tab=vibration' : ''
  return <Navigate replace to={projectId ? `/analysis/${projectId}?view=${REPORTS_VIEW}${tab}` : '/analysis'} />
}

/**
 * The Analysis view inside the Engineering Analysis page: the Aerodynamics and the Vibration and
 * Modal Analysis reports, each of which can be saved as a PDF.
 */
export function ReportsPanel({ project, doc, a }: { project: Project; doc: AssemblyDocument; a: Analysis }) {
  const [params, setParams] = useSearchParams()
  const tab: ReportTab = params.get('tab') === 'vibration' ? 'vibration' : 'aerodynamics'
  const label = REPORT_TABS.find((t) => t.id === tab)!.label
  const [printing, setPrinting] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  async function savePdf() {
    const api = window.api?.analysis
    if (!api) return setStatus('PDF export is available in the desktop app.')
    setPrinting(true)
    setStatus(null)
    try {
      const result = await api.printPdf({ name: `${project.name} ${label} report`, title: `${project.name} · ${label}` })
      setStatus(!result.ok ? result.error.message : result.data ? `Saved ${result.data.path}` : null)
    } finally {
      setPrinting(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1200px]" data-testid="reports-page">
      <Tabs value={tab} onValueChange={(v) => setParams((p) => {
        const next = new URLSearchParams(p)
        if (v === 'aerodynamics') next.delete('tab')
        else next.set('tab', v)
        return next
      }, { replace: true })}>
        <div className="report-screen-only report-actions mb-4 flex flex-wrap items-center gap-2">
          <TabsList aria-label="Analysis reports">
            {REPORT_TABS.map((t) => <TabsTrigger key={t.id} value={t.id} data-testid={`reports-tab-${t.id}`}>{t.label}</TabsTrigger>)}
          </TabsList>
          <div className="ml-auto flex items-center gap-2">
            {status && <span className="max-w-[28rem] truncate text-caption text-fg-muted" role="status" title={status}>{status}</span>}
            <Button size="sm" variant="primary" disabled={printing} onClick={() => { void savePdf() }} data-testid="reports-save-pdf">
              {printing ? 'Saving PDF…' : 'Save as PDF'}
            </Button>
            <HelpTip topic="Analysis">
              Reports on the saved build. Each one can be saved as a PDF. Aerodynamics runs the trained aerodynamics ML model on the build. Vibration and Modal Analysis compares the arms&apos; natural frequencies with the rotors&apos; excitation.
            </HelpTip>
          </div>
        </div>
        <div className="report-print-only mb-3">
          <h1 className="text-page font-semibold">{label} report</h1>
          <p className="text-label text-fg-muted">{project.name} · {new Date().toLocaleString()}</p>
        </div>
        <TabsContent value="aerodynamics"><AerodynamicsReport project={project} doc={doc} a={a} /></TabsContent>
        <TabsContent value="vibration"><VibrationModalReport project={project} a={a} /></TabsContent>
      </Tabs>
    </div>
  )
}
