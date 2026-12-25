import { useEffect, useId, useState, type ReactNode } from 'react'
import { Loading } from '@/components/loading'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/field'
import { CONTROLLER_PARAM_GROUPS, CONTROLLER_PARAMS, type ParamError, type TuningOverrides } from '@/domain/controller-params'
import { cn } from '@/lib/utils'
import { getApi } from '@/services/api'
import { useTuningDrafts } from './draft-store'
import { ExactSignalsNotice } from './tuning-notice'
import { documentedRange, readNumber, readOverrides } from './tuning-values'

export interface TuningPanelProps {
  projectId: string
  /** The step test then shows the sensor disclosure, and signals are no longer exact. */
  sensorsOn?: boolean
  gainsAffectFlights: boolean
  collapseSecondaryGroups?: boolean
  renderStepTest?: (tuning: { saved: TuningOverrides | null; dirty: boolean; pending: boolean }) => ReactNode
}

export function TuningPanel(props: TuningPanelProps) {
  return <ProjectTuning key={props.projectId} {...props} />
}

function ProjectTuning({ projectId, sensorsOn, gainsAffectFlights, collapseSecondaryGroups, renderStepTest }: TuningPanelProps) {
  const id = useId()
  const [saved, setSaved] = useState<TuningOverrides | null>(null)
  const storedDraft = useTuningDrafts((s) => s.drafts[projectId])
  const [pending, setPending] = useState<'save' | 'reset' | null>(null)
  const [ipcError, setIpcError] = useState<{ message: string; errors?: ParamError[] } | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    async function load() {
      try {
        const result = await getApi().tuning.get(projectId)
        if (!alive) return
        if (result.ok) setSaved(result.data.overrides)
        else setIpcError(result.error)
      } catch (error) {
        if (alive) setIpcError({ message: String(error instanceof Error ? error.message : error) })
      }
    }
    void load()
    return () => { alive = false }
  }, [projectId, loadAttempt])

  const draft = storedDraft ?? Object.fromEntries(Object.entries(saved ?? {}).map(([name, value]) => [name, String(value)]))
  const { overrides, dirty, validation } = readOverrides(draft, saved ?? {})
  const errors = [
    ...(validation.ok ? [] : validation.errors),
    ...(ipcError?.errors ?? []),
  ]

  async function write(action: 'save' | 'reset') {
    const sent = storedDraft
    setPending(action)
    setIpcError(null)
    try {
      const result = action === 'save'
        ? await getApi().tuning.set({ id: projectId, overrides })
        : await getApi().tuning.reset(projectId)
      if (result.ok) {
        setSaved(result.data.overrides)
        useTuningDrafts.getState().clearIfSame(projectId, sent)
      } else setIpcError(result.error)
    } catch (error) {
      setIpcError({ message: String(error instanceof Error ? error.message : error) })
    } finally {
      setPending(null)
    }
  }

  function change(name: string, value: string | null) {
    setIpcError(null)
    const next = { ...draft }
    if (value === null) delete next[name]
    else next[name] = value
    useTuningDrafts.getState().set(projectId, next)
  }

  const editor = (
    <div className="space-y-3">
      <Section title="Controller tuning">
        {!sensorsOn && <ExactSignalsNotice />}
        {!gainsAffectFlights && <p className="pb-2 text-label text-warn">Saved gains do not affect flights yet.</p>}
        {saved === null && (
          <>
            {ipcError && <p role="alert" className="py-2 text-label text-fault">{ipcError.message}</p>}
            {ipcError
              ? <Button type="button" size="sm" onClick={() => { setIpcError(null); setLoadAttempt(loadAttempt + 1) }}>Retry load</Button>
              : <Loading className="py-2 text-fg-muted">Loading saved tuning…</Loading>}
          </>
        )}
      </Section>
      {saved !== null && (
        <div className="sticky top-12 z-[5] border-y border-line bg-bg py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="primary" size="sm" disabled={pending !== null || !dirty || !validation.ok} onClick={() => void write('save')}>Save</Button>
            <Dialog>
              <DialogTrigger asChild>
                <Button type="button" size="sm" disabled={pending !== null || (!dirty && Object.keys(saved).length === 0)}>Reset all to PX4 defaults</Button>
              </DialogTrigger>
              <DialogContent title="Reset all tuning?" description="Every saved and unsaved value for this project returns to its PX4 default. This can’t be undone.">
                <div className="flex flex-wrap justify-end gap-2">
                  <DialogClose asChild><Button type="button">Cancel</Button></DialogClose>
                  <DialogClose asChild><Button type="button" variant="danger" onClick={() => void write('reset')}>Reset tuning</Button></DialogClose>
                </div>
              </DialogContent>
            </Dialog>
            <span role="status" className="text-label text-fg-muted">
              {pending === 'save' ? 'Saving…' : pending === 'reset' ? 'Resetting…' : dirty ? 'Unsaved changes' : 'All changes saved'}
            </span>
          </div>
          {ipcError && <p role="alert" className="pt-1.5 text-label text-fault">{ipcError.message}</p>}
        </div>
      )}
      {CONTROLLER_PARAM_GROUPS.map((group) => {
        const params = CONTROLLER_PARAMS.filter((param) => param.group === group.id)
        const groupHasErrors = params.some(({ name }) => errors.some((error) => error.name === name || error.related?.includes(name)))
        const collapsible = collapseSecondaryGroups && group.id !== 'attitude' && group.id !== 'rate'
        return (
          <Section key={group.id} title={group.label} collapsible={collapsible} defaultOpen={false}
            persistKey={`tuning.${group.id}`} summary={
              groupHasErrors ? <span className="text-warn">Check parameter values</span>
                : <span className="text-fg-muted">{params.length} {params.length === 1 ? 'parameter' : 'parameters'}</span>
            }>
            <div className="border-t border-line">
              <div className="hidden border-b border-line py-1.5 text-caption font-medium text-fg-subtle @min-[560px]:grid @min-[560px]:grid-cols-[minmax(0,1fr)_7rem_4.75rem_3.5rem_6rem_3.5rem] @min-[560px]:items-baseline @min-[560px]:gap-x-2.5">
                <span>Parameter</span>
                <span className="text-right">Value</span>
                <span className="text-right">PX4 default</span>
                <span className="pl-2">Unit</span>
                <span>Range</span>
                <span aria-hidden="true" />
              </div>
              {params.map((param) => {
                const field = `${id}-${param.name}`
                const messages = [...new Set(errors.filter((error) => error.name === param.name || error.related?.includes(param.name)).map((error) => error.message))]
                const raw = draft[param.name]
                const differs = raw !== undefined && readNumber(raw) !== param.default
                const range = documentedRange(param)
                const undocumentedRange = param.min === null && param.max === null
                return (
                  <div key={param.name} title={param.source.locator}
                    className="relative grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 border-b border-line/60 py-1.5 @min-[560px]:grid-cols-[minmax(0,1fr)_7rem_4.75rem_3.5rem_6rem_3.5rem] @min-[560px]:gap-x-2.5">
                    <label htmlFor={field} className="num min-w-0 break-all text-fg" title={param.description}>{param.name}</label>
                    <Input id={field} size="sm" className="num w-28 scroll-mt-32 text-right @min-[560px]:w-full" inputMode="decimal"
                      value={draft[param.name] ?? param.default}
                      disabled={saved === null || pending !== null}
                      aria-invalid={messages.length > 0}
                      aria-describedby={`${field}-default ${field}-unit ${field}-range${messages.length ? ` ${field}-error` : ''}`}
                      onChange={(event) => change(param.name, event.target.value)} />
                    <Button type="button" size="sm" variant="ghost" aria-label={`Reset ${param.name}`}
                      className="justify-self-end @min-[560px]:order-6"
                      disabled={saved === null || pending !== null || !(param.name in draft)}
                      onClick={() => change(param.name, null)}>Reset</Button>
                    <div className="col-span-full flex flex-wrap items-baseline gap-x-3 gap-y-0.5 @min-[560px]:contents">
                      <span id={`${field}-default`} className={cn('num relative text-caption @min-[560px]:order-3 @min-[560px]:text-right', differs ? 'font-medium text-fg' : 'text-fg-subtle')}>
                        <span className="font-sans text-fg-muted @min-[560px]:sr-only">PX4 default </span>
                        {param.default}
                      </span>
                      <span id={`${field}-unit`} className="relative text-caption text-fg-muted @min-[560px]:order-4 @min-[560px]:pl-2">
                        {param.unit === null ? (
                          <>
                            <span aria-hidden="true" className="text-fg-subtle"><span className="@min-[560px]:hidden">Unit </span>—</span>
                            <span className="sr-only">Unit not documented</span>
                          </>
                        ) : (
                          <>
                            <span className="@min-[560px]:sr-only">Unit </span>
                            <span className="num text-caption">{param.unit}</span>
                          </>
                        )}
                      </span>
                      <span id={`${field}-range`} className="relative text-caption text-fg-muted @min-[560px]:order-5">
                        {undocumentedRange ? (
                          <>
                            <span aria-hidden="true" className="text-fg-subtle"><span className="@min-[560px]:hidden">Range </span>—</span>
                            <span className="sr-only">Range {range}</span>
                          </>
                        ) : (
                          <>
                            <span className="@min-[560px]:sr-only">Range </span>
                            <span className="num text-caption">{range}</span>
                          </>
                        )}
                      </span>
                    </div>
                    {messages.length > 0 && <p id={`${field}-error`} className="col-span-full text-caption text-fault @min-[560px]:order-last">{messages.join('. ')}</p>}
                  </div>
                )
              })}
            </div>
          </Section>
        )
      })}
      <p className="text-caption text-fg-subtle">— indicates an undocumented unit or range.</p>
    </div>
  )
  if (!renderStepTest) return editor
  return (
    <div className="grid items-start gap-6 @min-[900px]:grid-cols-2">
      {editor}
      <div className="relative -mx-2 self-start px-2 @min-[900px]:[@media(min-height:640px)]:sticky @min-[900px]:[@media(min-height:640px)]:top-14 @min-[900px]:[@media(min-height:640px)]:max-h-[calc(100dvh-6rem)] @min-[900px]:[@media(min-height:640px)]:overflow-y-auto">
        {renderStepTest({ saved, dirty, pending: pending !== null })}
      </div>
    </div>
  )
}
