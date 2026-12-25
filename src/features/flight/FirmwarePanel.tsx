import { useCallback, useEffect, useState } from 'react'
import { firmware, planBench, type BenchModel, type BenchStatus, type Profile, type Stack } from '../../../electron/ipc/firmware'
import { Section } from '@/components/section'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { getApi, unwrap } from '@/services/api'

type Props = {
  model?: BenchModel
  getModel: () => BenchModel | undefined
  blocked: boolean
  active: boolean
  /** `ended` says why the bench stopped by itself. */
  onActive: (value: boolean, ended?: string) => void
}

export function FirmwarePanel({ model, getModel, blocked, active, onActive }: Props) {
  const [profile, set] = useState<Profile>({ stack: 'px4', mode: 'SITL', board: '', port: '4560' })
  const [message, report] = useState('')
  const [busy, wait] = useState(false)
  const stack = firmware[profile.stack]
  const hardware = profile.mode === 'HITL'
  const custom = profile.stack === 'custom' || profile.stack === 'esp32'
  const plan = planBench(profile, model)
  const show = useCallback((state: BenchStatus) => {
    onActive(state.running, state.message)
    report(state.message)
  }, [onActive])
  useEffect(() => {
    if (!active || busy) return
    let live = true
    const timer = setInterval(() => {
      void getApi().viewport.benchStatus().then((result) => {
        if (live) show(unwrap(result))
      }).catch((error) => { if (live) report(String(error)) })
    }, 500)
    return () => { live = false; clearInterval(timer) }
  }, [active, busy, show])
  const start = async () => {
    if (active || blocked || typeof plan === 'string') return
    const launch = getModel()
    if (!launch) return
    wait(true)
    onActive(true)
    try {
      show(unwrap(await getApi().viewport.startBench(profile, JSON.stringify(launch))))
    } catch (error) {
      report(String(error))
      onActive(false, String(error))
    } finally {
      wait(false)
    }
  }
  const update = (patch: Partial<Profile>) => {
    set({ ...profile, ...patch })
    report('')
    onActive(false)
  }
  return <Section title="Firmware bench">
    <fieldset disabled={active || busy} className="grid grid-cols-[1fr_auto] gap-2">
      <label className="grid gap-1">Flight stack
        <Select value={profile.stack} onChange={(e) => {
          const stack = e.target.value as Stack
          update({ stack, port: hardware ? '' : firmware[stack].port, board: '', build: '', auxiliary: false })
        }}>
          {Object.entries(firmware).map(([key, item]) => <option key={key} value={key}>{item.name}</option>)}
        </Select>
      </label>
      <label className="grid gap-1">Mode
        <Select value={profile.mode} onChange={() => update({ mode: hardware ? 'SITL' : 'HITL', port: hardware ? stack.port : '', auxiliary: false, board: '', build: '' })}>
          <option>SITL</option><option>HITL</option>
        </Select>
      </label>
      {(hardware || custom) && <label className="col-span-2 grid gap-1">Target board{!hardware && ' (optional host profile)'}
        <input className={fieldClass} maxLength={80}
          placeholder="Board and revision" value={profile.board} onChange={(e) => update({ board: e.target.value })} />
      </label>}
      {!hardware && (custom || profile.stack === 'px4') && <label className="col-span-2 grid gap-1">Firmware build (optional)
        <input className={fieldClass} maxLength={80}
          placeholder="Version or commit" value={profile.build ?? ''} onChange={(e) => update({ build: e.target.value })} />
      </label>}
      {custom && !hardware && <div className="col-span-2">
        <Checkbox checked={profile.auxiliary ?? false} onChange={(e) => update({ auxiliary: e.target.checked })}>
          Include slow sensors (requires Blaze Aux)
        </Checkbox>
      </div>}
      {profile.stack === 'px4' && !hardware && <div className="col-span-2">
        <Checkbox checked={profile.rtk ?? false} onChange={(e) => update({ rtk: e.target.checked })}>
          RTK GPS (centimetre position)
        </Checkbox>
      </div>}
      <label className="col-span-2 flex items-center justify-between gap-2">
        {hardware ? stack.bench : stack.transport + ' · 127.0.0.1'}
        <input className={cn(fieldClass, 'num w-28')}
          aria-label={hardware ? 'Device' : 'Port'} value={profile.port} maxLength={hardware ? 80 : 5}
          readOnly={!hardware && ['ardupilot', 'betaflight', 'inav'].includes(profile.stack)}
          onChange={(e) => update({ port: e.target.value })} />
      </label>
    </fieldset>
    <div className="my-2 space-y-1 border-y border-line py-2">
      <p className="text-fg">{stack.version} · {hardware ? 'Bench pending' : stack.clock}</p>
      {!hardware && <><p>{profile.auxiliary ? 'P05 IMU, range and enabled slow sensors' : stack.input}</p><p>{stack.output}</p></>}
      {typeof plan === 'string' ? <p className="text-warn">{plan}</p> :
        <><p className="num text-ok">Motor channels · {plan.motorChannels.join(' / ')}</p>
          <p>Start the listener, then connect your host build. This runs headless.</p></>}
    </div>
    {!active && <Button size="sm" disabled={busy || blocked || typeof plan === 'string'}
      onClick={() => void start()}>Start listener</Button>}
    {message && (active || (!message.startsWith('Waiting for') && !message.startsWith('Starting local') && !message.startsWith('PX4 simulation connected'))) && <p role="status" className="mt-2 break-words">{message}</p>}
  </Section>
}
