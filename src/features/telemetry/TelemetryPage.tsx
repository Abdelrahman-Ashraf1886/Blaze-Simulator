import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { DesktopApi, RecordingRun, RecordingSummary } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { Table, Td, Th } from '@/components/table'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { cn, formatBytes, formatTimestamp } from '@/lib/utils'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MeasuredFlights } from './MeasuredFlights'
import { RunGraphs } from './RunGraphs'

function title(run: RecordingRun) {
  return run.title ?? run.projectName
}

function status(run: RecordingRun) {
  return [
    run.open ? 'Recording' : run.status,
    run.incomplete ? 'incomplete' : null,
    run.fileMissing ? 'recording file missing' : null,
  ].filter(Boolean).join(' · ')
}

function exactBytes(value: number | null | undefined): string | undefined {
  return value == null ? undefined : `${value.toLocaleString()} B`
}

interface RunList {
  runs: RecordingRun[]
  errors: string[]
  total?: number
}

async function loadRuns(api: DesktopApi, list: NonNullable<DesktopApi['runs']['list']>): Promise<RunList> {
  const projects = await api.projects.list()
  if (!projects.ok) return { runs: [], errors: [projects.error.message] }
  const results = await Promise.allSettled(projects.data.map(({ id }) => list(id)))
  const runs: RecordingRun[] = []
  const errors: string[] = []
  for (const result of results) {
    if (result.status === 'rejected') errors.push(String(result.reason))
    else if (result.value.ok) runs.push(...result.value.data)
    else errors.push(result.value.error.message)
  }
  runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  return { runs, errors }
}

function CsvExport({ id, api }: { id: string; api: NonNullable<DesktopApi['recording']> }) {
  const [enumNames, setEnumNames] = useState(false)
  const [comments, setComments] = useState(false)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<{ text: string; failed: boolean }>()

  async function save() {
    setSaving(true)
    setOutcome(undefined)
    try {
      const result = await api.exportCsv({ id, enumNames, comments })
      if (!result.ok) setOutcome({ text: result.error.message, failed: true })
      else if (result.data) setOutcome({ text: 'CSV saved.', failed: false })
    } catch (error) {
      setOutcome({ text: String(error), failed: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div role="group" aria-label="CSV export" className="flex flex-wrap items-center gap-3">
      <Button size="sm" className="scroll-mt-16" disabled={saving} onClick={() => void save()}>{saving ? 'Saving CSV…' : 'Export CSV'}</Button>
      <Checkbox className="scroll-mt-16" labelClassName="text-label text-fg-muted" checked={enumNames}
        onChange={(event) => setEnumNames(event.target.checked)}>Mode names instead of codes</Checkbox>
      <Checkbox className="scroll-mt-16" labelClassName="text-label text-fg-muted" checked={comments}
        onChange={(event) => setComments(event.target.checked)}>Run details as comment lines</Checkbox>
      {outcome && <span role={outcome.failed ? 'alert' : 'status'} className={cn('text-label', outcome.failed ? 'text-fault' : 'text-fg-muted')}>{outcome.text}</span>}
    </div>
  )
}

function RunDetail({ run: listed, runs, api, onClose }: { run: RecordingRun; runs: readonly RecordingRun[]; api: DesktopApi; onClose: () => void }) {
  const [detail, setDetail] = useState<{ run: RecordingRun; summary?: RecordingSummary; error?: string }>()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  useEffect(() => {
    let stale = false
    async function open() {
      let run = listed
      try {
        if (api.runs.get) {
          const result = await api.runs.get(run.id)
          if (stale) return
          if (!result.ok) {
            setDetail({ run, error: result.error.message })
            return
          }
          run = result.data
        }
        if (!run.fileName || run.fileMissing || !api.recording) {
          setDetail({ run })
          return
        }
        const result = await api.recording.summary(run.id)
        if (!stale) setDetail(result.ok ? { run, summary: result.data } : { run, error: result.error.message })
      } catch (error) {
        if (!stale) setDetail({ run, error: String(error) })
      }
    }
    void open()
    return () => { stale = true }
  }, [api, listed])

  const run = detail?.run ?? listed
  const summary = detail?.summary
  const header = summary?.header
  const sizeBytes = summary?.bytes ?? run.bytes
  const failedStatus = run.status === 'failed' && !run.open
  const visibleFacts: readonly { label: string; value: string | number | null | undefined; mono?: boolean; title?: string; tone?: string }[] = [
    { label: 'Project', value: header?.projectName ?? run.projectName },
    { label: 'Kind', value: header?.kind ?? run.kind },
    { label: 'Started', value: formatTimestamp(header?.startedAt ?? run.startedAt, { seconds: true }), mono: true },
    { label: 'Duration', value: `${Number((summary?.end?.elapsedS ?? run.durationS).toFixed(6))} s`, mono: true },
    { label: 'Samples', value: summary?.sampleCount ?? run.sampleCount, mono: true },
    { label: 'Size', value: formatBytes(sizeBytes), mono: true, title: exactBytes(sizeBytes) },
    { label: 'Status', value: status({ ...run, incomplete: summary?.incomplete || run.incomplete }), tone: failedStatus ? 'text-fault' : undefined },
    { label: 'Run ended', value: summary?.end?.reason ?? run.endReason },
  ]
  const recordingDetails: readonly { label: string; value: string | number | null | undefined; mono?: boolean }[] = [
    { label: 'Engine', value: header?.engineVersion ?? run.engineVersion, mono: true },
    { label: 'App', value: header?.appVersion, mono: true },
    { label: 'Protocol', value: header?.protocolVersion, mono: true },
    { label: 'Sample period', value: header ? `${header.samplePeriodSteps} steps × ${header.stepLengthS} s` : undefined, mono: true },
    { label: 'State hash', value: summary?.end?.finalStateHash ?? run.stateHash, mono: true },
    { label: 'Exact size', value: exactBytes(sizeBytes), mono: true },
  ]

  return (
    <section aria-label="Selected run" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" className="scroll-mt-16" onClick={onClose}>Back to runs</Button>
        <h2 ref={heading} tabIndex={-1} className="min-w-0 scroll-mt-16 break-words text-page font-semibold">{header?.title ?? title(run)}</h2>
      </div>
      {summary && header && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {api.recording && <CsvExport id={run.id} api={api.recording} />}
          <Button size="sm" asChild className="ml-auto scroll-mt-16">
            <Link to={`/telemetry/report/${run.id}`}>Report</Link>
          </Button>
        </div>
      )}
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {visibleFacts.map(({ label, value, mono, title: factTitle, tone }) => value != null && (
          <div key={label} className="min-w-0">
            <dt className="text-caption text-fg-muted">{label}</dt>
            <dd className={cn('min-w-0 break-words', mono ? 'num text-fg' : 'text-body text-fg', tone)} title={factTitle}>{value}</dd>
          </div>
        ))}
      </dl>
      {recordingDetails.some(({ value }) => value != null) && (
        <details className="text-label">
          <summary className="w-fit cursor-pointer scroll-mt-16 text-label font-medium text-fg-muted hover:text-fg">Recording details</summary>
          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
            {recordingDetails.map(({ label, value, mono }) => value != null && (
              <div key={label} className="min-w-0">
                <dt className="text-caption text-fg-muted">{label}</dt>
                <dd className={cn('min-w-0 break-all text-fg', mono ? 'num' : 'text-label')}>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {!detail && <Loading>Loading recording…</Loading>}
      {run.fileMissing && <p role="status" className="text-warn">The recording file is missing.</p>}
      {!run.fileName && <p className="text-fg-muted">No recording file was saved for this run.</p>}
      {summary?.incomplete && <p className="text-warn">This recording is incomplete. Available samples are shown.</p>}
      {summary && !header && <p className="text-warn">The recording header is unavailable.</p>}
      {summary?.integrityError && <p role="alert" className="text-warn">{summary.integrityError}</p>}
      {summary?.end?.engineError && <p role="alert" className="text-fault">{summary.end.engineError}</p>}
      {detail?.error && <p role="alert" className="text-fault">{detail.error}</p>}
      {summary && header && api.recording && <RunGraphs id={run.id} api={api.recording} summary={summary} runs={runs} />}
    </section>
  )
}

export default function TelemetryPage() {
  return (
    <Tabs defaultValue="simulated">
      <PageHeader title="Telemetry" />
      <TabsList aria-label="Telemetry views" className="mx-auto max-w-[1600px] px-6 pt-2">
        <TabsTrigger value="simulated">Simulated runs</TabsTrigger>
        <TabsTrigger value="measured">Measured flights</TabsTrigger>
      </TabsList>
      <TabsContent value="simulated"><SimulatedRuns /></TabsContent>
      <TabsContent value="measured"><MeasuredFlights /></TabsContent>
    </Tabs>
  )
}

function SimulatedRuns() {
  const [list, setList] = useState<RunList>()
  const [openedId, setOpenedId] = useState<string>()
  const returnFocus = useRef<string | undefined>(undefined)
  const opened = list?.runs.find(({ id }) => id === openedId)
  const [deleting, setDeleting] = useState<RecordingRun | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let stale = false
    const api = window.api
    async function refresh() {
      if (!api?.runs.list || !api.recording) {
        setList({ runs: [], errors: ['Recording storage is unavailable.'] })
        return
      }
      const [history, total] = await Promise.allSettled([loadRuns(api, api.runs.list), api.recording.totalSize()])
      if (stale) return
      const next = history.status === 'fulfilled' ? history.value : { runs: [], errors: [String(history.reason)] }
      if (total.status === 'rejected') next.errors.push(String(total.reason))
      else if (!total.value.ok) next.errors.push(total.value.error.message)
      else next.total = total.value.data
      setList(next)
    }
    void refresh()
    return () => { stale = true }
  }, [revision])

  async function deleteRun() {
    const remove = window.api?.runs.delete
    if (!deleting || !remove || deletePending) return
    setDeletePending(true)
    setDeleteError(undefined)
    try {
      const result = await remove(deleting.id)
      if (!result.ok) {
        setDeleteError(result.error.message)
        return
      }
      setDeleting(null)
      setList((previous) => previous && { ...previous, runs: previous.runs.filter(({ id }) => id !== deleting.id) })
      setRevision((value) => value + 1)
    } catch (error) {
      setDeleteError(String(error))
    } finally {
      setDeletePending(false)
    }
  }

  return (
    <>
      <div className="mx-auto grid w-full max-w-[1600px] gap-4 px-6 pb-10 pt-5">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="text-label text-fg-muted">
            Total on disk · <span className="num whitespace-nowrap text-fg" title={exactBytes(list?.total)}>{formatBytes(list?.total)}</span>
          </span>
          <Button size="sm" onClick={() => setRevision((value) => value + 1)}>Refresh runs</Button>
        </div>
        {!list && <Loading>Loading runs…</Loading>}
        {list?.errors.map((error, i) => <p key={i} role="alert" className="text-fault">{error}</p>)}
        {list?.runs.length === 0 && list.errors.length === 0 && <p className="text-fg-muted">No runs yet.</p>}
        {opened ? <RunDetail key={opened.id} run={opened} runs={list?.runs ?? []} api={window.api} onClose={() => {
          returnFocus.current = opened.id
          setOpenedId(undefined)
        }} /> : !!list?.runs.length && (
          <div className="relative overflow-x-auto px-3">
            <Table>
              <caption className="sr-only">Runs across all projects</caption>
              <thead><tr>
                <Th scope="col">Run</Th>
                <Th scope="col">Project</Th>
                <Th scope="col">Kind</Th>
                <Th scope="col">Started</Th>
                <Th scope="col" className="text-right">Duration</Th>
                <Th scope="col" className="text-right">Size</Th>
                <Th scope="col">Status</Th>
                <Th scope="col"><span className="sr-only">Actions</span></Th>
              </tr></thead>
              <tbody>{list.runs.map((run) => (
                <tr key={run.id}>
                  <th scope="row" className="h-9 whitespace-nowrap px-3 text-left font-medium">
                    <Button type="button" variant="link" className="scroll-mt-16 text-left"
                      ref={(node) => {
                        if (node && returnFocus.current === run.id) {
                          returnFocus.current = undefined
                          node.focus()
                        }
                      }} onClick={() => setOpenedId(run.id)}>{title(run)}</Button>
                  </th>
                  <Td className="text-fg-muted">{run.projectName}</Td>
                  <Td className="text-fg-muted">{run.kind ?? '—'}</Td>
                  <Td className="num text-fg-muted">{formatTimestamp(run.startedAt, { seconds: true })}</Td>
                  <Td className="num text-right">{Number(run.durationS.toFixed(6))} s</Td>
                  <Td className="num text-right text-fg-muted" title={exactBytes(run.bytes)}>{formatBytes(run.bytes)}</Td>
                  <Td className={cn('capitalize', run.status === 'failed' && !run.open ? 'text-fault' : 'text-fg-muted')}>{status(run)}</Td>
                  <Td className="text-right">
                    <Button size="sm" variant="ghost" className="scroll-mt-16" disabled={run.open}
                      aria-label={`Delete ${title(run)}`} onClick={() => { setDeleteError(undefined); setDeleting(run) }}>Delete</Button>
                  </Td>
                </tr>
              ))}</tbody>
            </Table>
          </div>
        )}
      </div>
      {deleting && (
        <Dialog open onOpenChange={(open) => { if (!open && !deletePending) setDeleting(null) }}>
          <DialogContent title={`Delete ${title(deleting)}?`} description="This permanently deletes the saved run and its recording file.">
            {deleteError && <p role="alert" className="text-fault">{deleteError}</p>}
            <div className="flex justify-end gap-2">
              <DialogClose asChild><Button disabled={deletePending}>Cancel</Button></DialogClose>
              <Button variant="danger" disabled={deletePending} onClick={() => { void deleteRun() }}>Delete run</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
