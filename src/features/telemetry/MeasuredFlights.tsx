import { useState, type FormEvent } from 'react'
import type { AircraftConfiguration, DesktopApi, MeasuredApi, Project, StoredMeasuredLog } from '../../../electron/ipc/contract'
import type { AircraftIdentity } from '@/domain/aircraft-identity'
import { Loading } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { formatTimestamp } from '@/lib/utils'
import { MeasuredLogDetail } from './MeasuredLogDetail'
import { aircraftDifferences, aircraftUnknowns } from './measured-format'
import { data, errorMessage, useMeasuredRequest } from './measured-request'

function VersionForm({ api, projectId, onSaved, disabled }: {
  api: MeasuredApi; projectId: string; onSaved: (version: AircraftConfiguration) => void; disabled: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    const reason = String(form.get('reason')).trim()
    const stack = String(form.get('firmwareName')).trim()
    const version = String(form.get('firmwareVersion')).trim()
    const file = form.get('calibration')
    setBusy(true)
    setError('')
    try {
      if (!name || !reason) throw new Error('Enter a name and reason.')
      if (Boolean(stack) !== Boolean(version)) throw new Error('Enter both the firmware name and version.')
      let calibration
      if (file instanceof File && file.name) {
        const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
        calibration = { name: file.name, sha256: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('') }
      }
      onSaved(await data(api.capture({ projectId, name, reason, firmware: stack ? { stack, version } : undefined, calibration })))
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="grid gap-2">
      <fieldset disabled={busy || disabled} className="grid min-w-0 gap-2">
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-fg-muted">Version name<Input name="name" required maxLength={200} /></label>
          <label className="grid gap-1 text-fg-muted">Reason<Input name="reason" required maxLength={1000} /></label>
        </div>
        <details className="text-label text-fg-muted">
          <summary className="w-fit cursor-pointer">Optional firmware and calibration</summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="grid gap-1">Firmware name<Input name="firmwareName" maxLength={1000} /></label>
            <label className="grid gap-1">Firmware version<Input name="firmwareVersion" maxLength={1000} /></label>
            <label className="col-span-2 grid gap-1">Calibration file<Input type="file" name="calibration" /></label>
          </div>
        </details>
        <Button type="submit" size="sm" variant="primary" className="w-fit">{busy ? 'Saving version…' : 'Save aircraft version'}</Button>
      </fieldset>
      {error && <p role="alert" className="break-words text-fault">{error}</p>}
    </form>
  )
}

function ProjectFlights({ desktop, api, project }: { desktop: DesktopApi; api: MeasuredApi; project: Project }) {
  const [revision, setRevision] = useState(0)
  const [versionId, setVersionId] = useState('')
  const [logId, setLogId] = useState('')
  const [removing, setRemoving] = useState<StoredMeasuredLog>()
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>()
  const result = useMeasuredRequest(String(revision), async () => {
    const [versions, logs] = await Promise.all([data(api.configurations(project.id)), data(api.logs(project.id))])
    return { versions, logs }
  })
  const versions = result?.data?.versions ?? []
  const version = versions.find((item) => item.identityId === versionId) ?? versions[0]
  const logs = result?.data?.logs.filter((log) => log.identityId === version?.identityId) ?? []
  const log = logs.find((item) => item.id === logId) ?? logs[0]
  const readOnly = Boolean(version?.readOnly)

  async function act(label: string, action: () => Promise<void>) {
    setNotice(undefined)
    setPending(label)
    try {
      await action()
    } catch (error) {
      setNotice({ text: errorMessage(error), failed: true })
    } finally {
      setPending('')
    }
  }

  if (!result) return <Loading>Loading aircraft versions and flight logs…</Loading>
  if (result.error) return <p role="alert" className="text-fault">{result.error}</p>

  return (
    <>
      {readOnly && <p role="status" className="text-warn">Read-only snapshot</p>}
      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(18rem,1fr)_minmax(0,2fr)]">
        <section aria-label="Aircraft versions" className="grid min-w-0 gap-3">
          <h2 className="text-title font-semibold">Aircraft versions</h2>
          {!readOnly && <VersionForm api={api} projectId={project.id} disabled={Boolean(pending)} onSaved={(saved) => {
            setVersionId(saved.identityId)
            setLogId('')
            if (versions.some((item) => item.identityId === saved.identityId)) {
              setNotice({ text: saved.identityId === versions[0]?.identityId ? 'Nothing changed since the last saved version.' : 'This aircraft version was already saved.' })
            } else {
              setNotice({ text: 'Aircraft version saved.' })
              setRevision(revision + 1)
            }
          }} />}
          {versions.length === 0 && <p className="text-fg-muted">No saved aircraft versions.</p>}
          <ul className="grid min-w-0">
            {versions.map((item, index) => {
              const identity: AircraftIdentity = JSON.parse(item.canonicalJson)
              const previous = versions[index + 1]
              const changes = previous ? aircraftDifferences(identity, JSON.parse(previous.canonicalJson)) : []
              const unknowns = aircraftUnknowns(identity)
              return (
                <li key={item.identityId} className="grid min-w-0 gap-1 border-t border-line py-2">
                  <Button size="sm" aria-pressed={version?.identityId === item.identityId} className="h-auto min-w-0 justify-start whitespace-normal break-all py-1 text-left"
                    onClick={() => { setVersionId(item.identityId); setLogId(''); setNotice(undefined) }}>{item.name}</Button>
                  <p className="break-words text-label text-fg-muted">
                    Identity code <code className="num text-fg" data-testid="aircraft-code">{item.identityId.slice(0, 10)}</code>
                    {' · '}{formatTimestamp(item.createdAt, { seconds: true })}
                  </p>
                  <p className="break-words">{item.reason}</p>
                  {previous && <p className="text-label">{changes.join(' · ') || 'Nothing changed since the last saved version.'}</p>}
                  {!!unknowns.length && <details className="text-label text-fg-muted">
                    <summary className="w-fit cursor-pointer">Unknown or incomplete ({unknowns.length})</summary>
                    <ul className="grid gap-1 py-2">{unknowns.map((fact) => <li key={fact}>{fact}</li>)}</ul>
                  </details>}
                </li>
              )
            })}
          </ul>
        </section>
        <section aria-label="Flight logs" className="grid min-w-0 gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-title font-semibold">Flight logs</h2>
            {version && !readOnly && <>
              <Button size="sm" disabled={Boolean(pending)} onClick={() => void act('Importing flight log…', async () => {
                const imported = await data(api.importLog({ projectId: project.id, identityId: version.identityId, clockOffsetS: 0 }))
                if (imported) { setVersionId(version.identityId); setLogId(imported.id); setRevision(revision + 1) }
              })}>Import flight log</Button>
              <Button size="sm" disabled={Boolean(pending)} onClick={() => void act('Exporting snapshot…', async () => {
                if (await data(api.exportSnapshot({ projectId: project.id, identityId: version.identityId }))) setNotice({ text: 'Snapshot exported.' })
              })}>Export snapshot</Button>
            </>}
          </div>
          {pending && <Loading>{pending}</Loading>}
          {notice && <p role={notice.failed ? 'alert' : 'status'} className={notice.failed ? 'break-words text-fault' : 'text-fg-muted'}>{notice.text}</p>}
          {!log && <p className="text-fg-muted">{version ? 'No flight logs for this version.' : 'Save a version before importing a flight log.'}</p>}
          {log && <>
            <div className="flex items-center gap-2">
              <Select aria-label="Flight log" value={log.id} onChange={(event) => setLogId(event.target.value)} className="w-full">
                {logs.map((item) => <option key={item.id} value={item.id}>{item.filename}</option>)}
              </Select>
              {!log.readOnly && !readOnly && <Button size="sm" disabled={Boolean(pending)} onClick={() => {
                setNotice(undefined)
                setRemoving(log)
              }}>Remove log</Button>}
            </div>
            <MeasuredLogDetail key={log.id} log={log} desktop={desktop} api={api} />
          </>}
        </section>
      </div>
      {removing && <Dialog open onOpenChange={(open) => { if (!open && !pending) setRemoving(undefined) }}>
        <DialogContent title={`Remove ${removing.filename}?`} description="This removes the imported copy from the project. The original file on your disk is not touched.">
          {notice?.failed && <p role="alert" className="text-fault">{notice.text}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button disabled={Boolean(pending)}>Cancel</Button></DialogClose>
            <Button variant="danger" disabled={Boolean(pending)} onClick={() => void act('Removing flight log', async () => {
              await data(api.deleteLog(removing.id))
              setRemoving(undefined)
              setLogId('')
              setRevision(revision + 1)
              setNotice({ text: 'Flight log removed.' })
            })}>Remove log</Button>
          </div>
        </DialogContent>
      </Dialog>}
    </>
  )
}

export function MeasuredFlights() {
  const desktop = window.api
  const api = desktop?.measured
  const [opened, setOpened] = useState<Project>()
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const projects = useMeasuredRequest(String(revision), () => desktop ? data(desktop.projects.list()) : Promise.resolve([]))
  const project = opened ?? projects?.data?.find(({ id }) => id === selected) ?? projects?.data?.[0]

  async function open() {
    if (!api) return
    setBusy(true)
    setError('')
    try {
      const snapshot = await data(api.importSnapshot())
      if (snapshot) {
        setOpened(snapshot.project)
        setSelected(snapshot.project.id)
        setRevision(revision + 1)
      }
    } catch (failure) {
      setError(`Could not open the snapshot. ${errorMessage(failure)}`)
    } finally {
      setBusy(false)
    }
  }

  if (!api) return <p role="alert" className="p-6 text-fault">Flight log storage is unavailable.</p>
  return (
    <div className="mx-auto grid w-full max-w-[1600px] gap-4 px-6 pb-10 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex min-w-0 items-center gap-2 text-fg-muted">Project
          <Select className="max-w-72" value={project?.id ?? ''} disabled={busy || !projects?.data?.length}
            onChange={(event) => { setOpened(undefined); setSelected(event.target.value); setError('') }}>
            {!project && <option value="">Choose a project</option>}
            {opened && !projects?.data?.some(({ id }) => id === opened.id) && <option value={opened.id}>{opened.name}</option>}
            {projects?.data?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </label>
        <Button size="sm" disabled={busy} onClick={() => void open()}>{busy ? 'Opening snapshot…' : 'Open snapshot'}</Button>
      </div>
      {error && <p role="alert" className="break-words text-fault">{error}</p>}
      {!projects && !project && <Loading>Loading projects…</Loading>}
      {projects?.error && <p role="alert" className="text-fault">{projects.error}</p>}
      {projects?.data?.length === 0 && !project && <p className="text-fg-muted">Create a project to save aircraft versions and import flight logs.</p>}
      {project && <ProjectFlights key={project.id} desktop={desktop} api={api} project={project} />}
    </div>
  )
}
