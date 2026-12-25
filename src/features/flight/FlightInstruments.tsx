import { HelpTip } from '@/components/ui/help-tip'
import { instruments } from './instruments'

function decimal(value: number, signed = false) {
  const rounded = Number(value.toFixed(1))
  return (signed && rounded > 0 ? '+' : '') + rounded.toFixed(1)
}

export function FlightInstruments({ frame, cutoff }: { frame: Parameters<typeof instruments>[0]; cutoff: Parameters<typeof instruments>[1] }) {
  const values = instruments(frame, cutoff)
  return <div className="flex items-center gap-2 border-t border-line px-3 py-1 text-label">
    <dl data-testid="flight-instruments" className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {[
        ['Altitude', decimal(values.altitudeM), 'm'],
        ['Vertical', decimal(values.verticalMps, true), 'm/s'],
        ['Speed', decimal(values.speedMps), 'm/s'],
        ['Heading', String(values.headingDeg).padStart(3, '0') + '°', ''],
      ].map(([label, value, unit]) => <div key={label} className="flex items-baseline gap-1">
        <dt className="text-fg-muted">{label}</dt>
        <dd data-testid={`flight-instrument-${label!.toLowerCase()}`} className="font-mono"><span className={unit ? 'inline-block min-w-[6ch] text-right' : ''}>{value}</span>{unit && ' '}{unit}</dd>
      </div>)}
      <div className="flex items-baseline gap-1">
        <dt className="text-fg-muted">Battery</dt>
        <dd data-testid="flight-instrument-battery" className="font-mono">
          <span className={values.low === 'voltage' ? 'text-warn' : undefined}><span className="inline-block min-w-[5ch] text-right">{decimal(values.packVoltageV)}</span> V</span>
          {' · '}
          <span className={values.low === 'charge' ? 'text-warn' : undefined}><span className="inline-block min-w-[5ch] text-right">{Math.max(0, Math.round(values.chargeUsedMah))}</span> mAh used</span>
          {values.low && cutoff && <> Cut-off at {cutoff.value} {values.low === 'charge' ? 'mAh' : 'V'}</>}
        </dd>
      </div>
    </dl>
    <HelpTip topic="Flight instruments">Altitude is the height of the centre of mass above world zero, not above the ground. Speed is over the ground, not airspeed. Heading is clockwise from world +X. The world defines no north.</HelpTip>
  </div>
}
