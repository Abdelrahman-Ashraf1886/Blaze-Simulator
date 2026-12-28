import { identifyPlayStation, playStationButtons, PLAYSTATION_AXES } from './playstation'
import { useState, useSyncExternalStore } from 'react'
import { PageHeader } from '@/components/page-header'
import { Section, SubHeading } from '@/components/section'
import { Button } from '@/components/ui/button'
import { CalibrationPanel } from './CalibrationPanel'
import { gamepads } from './device-input'
import { NO_DEVICES, type DeviceHandle, type InputDevice } from './gamepads'

export function InputPage() {
  const devices = useSyncExternalStore(gamepads.subscribe, gamepads.getDevices, () => NO_DEVICES)
  const [selected, setSelected] = useState<DeviceHandle | null>(null)
  const device = devices.find(({ connection }) => connection === selected?.connection)

  return (
    <>
      <PageHeader title="Input devices" />
      <div className="mx-auto grid max-w-[1600px] gap-3 px-6 py-3 text-body">
        <Section title="Connected devices" count={devices.length}>
          <p className="mb-1 text-fg-muted">Connect a gamepad or transmitter, then press a button on it to make it appear here.</p>
          {devices.length === 0 && <p className="text-fg-subtle">No input devices detected.</p>}
          <ul className="flex flex-wrap gap-2">
            {devices.map((item) => {
              const controller = identifyPlayStation(item.id)
              return (
                <li key={item.connection} className="min-w-0 max-w-full space-y-1">
                  <Button type="button" className="h-auto min-h-8 max-w-full whitespace-normal break-all text-left aria-pressed:border-accent aria-pressed:text-accent"
                    aria-pressed={device?.connection === item.connection} onClick={() => setSelected(item)}>
                    {controller ?? item.id} · Index <span className="num">{item.index}</span>
                  </Button>
                </li>
              )
            })}
          </ul>
          {device && <DeviceReadings key={device.connection} device={device} />}
        </Section>
        {device
          ? <CalibrationPanel key={device.connection} device={device} />
          : <Section title="Calibration">
              {selected
                ? <p role="status" className="text-warn">Device disconnected. Unsaved calibration was discarded. Reconnect and select the device to continue.</p>
                : <p className="text-fg-muted">Select a device to calibrate it.</p>}
            </Section>}
      </div>
    </>
  )
}

function DeviceReadings({ device }: { device: InputDevice }) {
  const model = identifyPlayStation(device.id)
  const standard = device.mapping === 'standard'
  return (
    <details className="mt-1">
      <summary className="w-fit cursor-pointer rounded-sm text-label text-fg-muted focus-visible:outline-2 focus-visible:outline-accent">Device readings</summary>
      <p className="text-fg-muted">Mapping <span className="text-fg">{device.mapping || 'unknown'}</span></p>
      {model && !standard && <p>PlayStation layout unknown. Use generic calibration.</p>}
      <div className="grid gap-x-6 @min-[680px]:grid-cols-2">
        <Readings title="Axes" values={device.axes} names={model && standard ? PLAYSTATION_AXES : undefined} />
        <Readings title="Buttons" values={device.buttons.map((button) => button.value)}
          names={model && standard ? playStationButtons(model) : undefined} />
      </div>
    </details>
  )
}

function Readings({ title, values, names }: { title: string; values: readonly number[]; names?: readonly string[] }) {
  return (
    <div className="text-label text-fg-muted">
      <SubHeading className="mt-2">{title}</SubHeading>
      {values.length === 0
        ? <span>None reported</span>
        : <dl aria-label={title} className="mt-1 grid gap-x-6 border-t border-line @min-[440px]:grid-cols-2">
            {values.map((value, index) => (
              <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 border-b border-line/60 py-1">
                <dt className="min-w-0 break-words text-fg-muted">{names?.[index] ?? index}</dt>
                <dd className="num text-right text-fg">{Number.isFinite(value) ? value.toFixed(3) : '—'}</dd>
              </div>
            ))}
          </dl>}
    </div>
  )
}
