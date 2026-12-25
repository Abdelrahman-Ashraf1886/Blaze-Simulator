import { Readout, Readouts, Section, SubHeading } from '@/components/section'
import { contactLabel } from '@/domain/contact-label'
import { fromSI, toSI, type Unit } from '@/domain/units'
import type { MassProperties } from '@/domain/mass'
import type { AxisVector, FlightFrame } from './frame'
import { damageNote, damageSeverity } from './damage-notes'
import type { Indicator } from './indicators'

const value = (n: number, unit: Unit, digits = 3) => fromSI(n, unit).toFixed(digits)
const vector = (v: readonly number[], unit: Unit) => v.map((n) => value(n, unit)).join(' / ')
const optionalValue = (n: number | null, unit: Unit) => n === null ? '—' : value(n, unit)
const optionalVector = (v: readonly (number | null)[], unit: Unit) => v.map((n) => optionalValue(n, unit)).join(' / ')
const axes = (v: AxisVector, unit: Unit) => vector([v.x, v.y, v.z], unit)
export const endReason = (ended: FlightFrame['ended']) => ended === 'voltageCutoff' ? 'Voltage cut-off' : ended === 'chargeCutoff' ? 'Charge cut-off' : null

function EnvironmentLoads({ loads, defaultOpen }: { loads: NonNullable<FlightFrame['environmentLoads']>; defaultOpen: boolean }) {
  const counts = { inactive: 0, applied: 0, invalidInput: 0, invalidWind: 0, nonFiniteThrust: 0 }
  let belowRange = 0
  for (const status of loads.groundEffectStatus) {
    counts[status.type]++
    if (status.type === 'applied' && status.belowTestedRange) belowRange++
  }
  return <Section title="Environment loads" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.environment"
    summary={<span className="num">+{value(loads.groundEffectAddedThrustN, 'N', 1)} N</span>}>
    <Readouts>
      <Readout label="Wind at CoM (world X / Y / Z)" value={vector(loads.windComWorldMps, 'm/s')} unit="m/s" />
      {loads.turbulence && <Readout label="Dryden turbulence (world X / Y / Z)"
        value={vector(loads.turbulence.velocityWorldMps, 'm/s')} unit="m/s" />}
      <Readout label="Ground-effect added thrust" value={value(loads.groundEffectAddedThrustN, 'N')} unit="N" />
      <Readout label="Ground-effect motors" value={loads.groundEffectStatus.length === 0 ? 'Off' :
        `${counts.applied} applied / ${counts.inactive} inactive / ${counts.invalidInput} invalid inputs / ${counts.invalidWind} invalid wind / ${counts.nonFiniteThrust} non-finite thrust`} />
    </Readouts>
    {loads.windAboveRange && <p className="text-warn">Above the shear model’s height range. The engine held wind at the top of the profile for this step.</p>}
    {loads.turbulence?.belowRange && <p className="text-warn">Dryden turbulence held at 10 ft above ground.</p>}
    {loads.turbulence?.aboveRange && <p className="text-warn">Dryden turbulence held at 1000 ft above ground.</p>}
    {loads.windInvalid && <p className="text-warn">A wind calculation failed this step. Wind loads or gust progress may be affected.</p>}
    {(counts.invalidInput > 0 || counts.invalidWind > 0 || counts.nonFiniteThrust > 0) &&
      <p className="text-warn">The engine skipped ground-effect thrust on motors with an invalid calculation this step.</p>}
    {belowRange > 0 && <p className="text-warn">Ground effect was applied below the tested height range on {belowRange} {belowRange === 1 ? 'motor' : 'motors'}.</p>}
  </Section>
}

const emptyNames = new Map<string, string>()

export function DebugPanel({ frame, mass, indicators, source = 'demo', rateLoop = 'true rates', partNames }: {
  frame: FlightFrame; mass: MassProperties; indicators: Record<string, Indicator>; source?: 'demo' | 'live'
  rateLoop?: 'true rates' | 'modelled gyro'
  partNames?: ReadonlyMap<string, string>
}) {
  const defaultOpen = source === 'demo'
  const loop = frame.flightLoop
  const saturation = loop?.saturation ?? frame.control?.saturation
  const indicatorRows = Object.entries(indicators).sort(([, a], [, b]) => Number(b.state === 'warning') - Number(a.state === 'warning'))
  const warningCount = indicatorRows.filter(([, { state }]) => state === 'warning').length
  const damage = frame.damage
  const names = partNames ?? emptyNames
  return (
    <div className="space-y-1 text-label [&>section]:border-b [&>section]:border-line [&_dd]:break-words [&_dd]:!overflow-visible [&_dd]:!whitespace-normal" data-testid="flight-debug">
      <Section title="Physics debug" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.physics"
        summary={endReason(frame.ended) ?? <span className="num">{value(frame.timeS, 's')} s</span>}>
        {source === 'demo' && <p className="mb-2 text-warn">Demo telemetry — scripted, not a flight prediction.</p>}
        <p data-testid="flight-rate-loop">Rate loop: {rateLoop}</p>
        <Readouts>
          <Readout label="Time" value={value(frame.timeS, 's')} unit="s" />
          <Readout label="End reason" value={endReason(frame.ended) ?? 'None'} mono={false} />
        </Readouts>
      </Section>
      <Section title="Indicators" collapsible persistKey="flight.debug.indicators"
        summary={<span className={warningCount ? 'text-warn' : 'text-fg-muted'}>{warningCount} {warningCount === 1 ? 'warning' : 'warnings'}</span>}>
        <ul className="border-t border-line">
          {indicatorRows.map(([name, indicator]) => (
            <li key={name} className="py-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-fg">{name}</span>
                <span className={indicator.state === 'warning' ? 'text-warn' : indicator.state === 'ok' ? 'text-ok' : 'text-fg-subtle'}>{indicator.state}</span>
              </div>
              <p className="text-fg-muted">{indicator.detail}</p>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Current build mass" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.mass"
        summary={mass.missingMass.length > 0 ? <span className="text-warn">Incomplete</span> : <span className="num">{value(mass.totalMassKg, 'g', 1)} g</span>}>
        <p className="mb-2 text-fg-subtle">Body axes X / Y / Z. Shape-derived inertia assumes uniform solids; entered overrides are retained.</p>
        {mass.missingMass.length > 0 && <p className="mb-2 text-warn">Incomplete mass: {mass.missingMass.map((m) => m.name).join(', ')}. Flying requires every mass.</p>}
        <Readouts>
          <Readout label="Mass" value={value(mass.totalMassKg, 'g', 1)} unit="g" />
          <Readout label="CoM (body)" value={mass.com ? vector(mass.com, 'mm') : 'Unknown'} unit="mm" />
          <Readout label="Ixx / Iyy / Izz" value={mass.inertia ? mass.inertia.slice(0, 3).map((n) => fromSI(n, 'kg·m²').toPrecision(5)).join(' / ') : 'Unknown'} unit="kg·m²" />
          <Readout label="Ixy / Ixz / Iyz" value={mass.inertia ? mass.inertia.slice(3).map((n) => fromSI(n, 'kg·m²').toPrecision(5)).join(' / ') : 'Unknown'} unit="kg·m²" />
        </Readouts>
      </Section>
      <Section title="Pose and velocity" collapsible persistKey="flight.debug.pose"
        summary={<span className="num">Z {value(frame.positionM[2], 'm', 1)} m</span>}>
        <Readouts>
          <Readout label="Origin (world)" value={vector(frame.positionM, 'm')} unit="m" />
          <Readout label="CoM (world)" value={vector(frame.comM, 'm')} unit="m" />
          <Readout label="Quaternion x/y/z/w" value={vector(frame.quaternion, '1')} />
          <Readout label="Linear (world)" value={vector(frame.linearVelocityMps, 'm/s')} unit="m/s" />
          <Readout label="Angular (body)" value={vector(frame.angularVelocityBodyRadps, 'deg/s')} unit="deg/s" />
        </Readouts>
      </Section>
      <Section title="Thrust and forces" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.thrust"
        summary={<span className="num">{value(frame.totalThrustN, 'N', 1)} N</span>}>
        <Readouts>
          <Readout label="Total thrust" value={value(frame.totalThrustN, 'N')} unit="N" />
          <Readout label="Thrust X / Y / Z" value={axes(frame.thrustBodyN, 'N')} unit="N" />
          <Readout label="Drag X / Y / Z" value={axes(frame.dragBodyN, 'N')} unit="N" />
        </Readouts>
        {frame.motors.map((motor, i) => (
          <div key={i}>
            <SubHeading>Motor {i + 1}</SubHeading>
            <Readouts>
              <Readout label="Throttle" value={value(motor.throttle, '%', 1)} unit="%" />
              <Readout label="Speed" value={value(motor.omegaRadps, 'rpm', 1)} unit="rpm" />
              <Readout label="Thrust" value={value(motor.thrustN, 'N')} unit="N" />
              <Readout label="Drag torque (air)" value={value(motor.dragTorqueNm, 'N·m')} unit="N·m" />
            </Readouts>
          </div>
        ))}
      </Section>
      {frame.environmentLoads && <EnvironmentLoads loads={frame.environmentLoads} defaultOpen={defaultOpen} />}
      <Section title="Torque (body X / Y / Z)" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.torque"
        summary={<span className="num">{axes(frame.totalTorqueNm, 'N·m')} N·m</span>}>
        <Readouts>
          {([['Arm', frame.armTorqueNm], ['Drag reaction', frame.dragReactionTorqueNm], ['Spin-up reaction', frame.spinUpReactionTorqueNm], ['Rotor gyro', frame.rotorGyroTorqueNm], ['Total', frame.totalTorqueNm]] as const).map(([label, v]) => (
            <Readout key={label} label={label} value={axes(v, 'N·m')} unit="N·m" />
          ))}
          <Readout label="Control demand" value={frame.control ? vector(frame.control.torqueDemand, 'N·m') : 'Unavailable'} unit="N·m" />
          <Readout label="Rate integral" value={frame.control ? vector(frame.control.rateIntegral, 'N·m') : 'Unavailable'} unit="N·m" />
          <Readout label="Saturation + / −" value={saturation ? `${saturation.positive.map(Number).join(' ')} / ${saturation.negative.map(Number).join(' ')}` : 'Unavailable'} />
        </Readouts>
      </Section>
      {loop && <Section title="PX4 controller" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.px4"
        summary={loop.hoverThrust.valid ? 'Hover estimate valid' : 'Hover estimate invalid'}>
        <p className="py-1 text-fg-muted">World X / Y / Z · — = inactive</p>
        <Readouts>
          <Readout label="Position setpoint" value={<span className="text-setpoint">{optionalVector(loop.positionSetpointM, 'm')}</span>} unit="m" />
          <Readout label="Velocity setpoint" value={<span className="text-setpoint">{optionalVector(loop.velocitySetpointMps, 'm/s')}</span>} unit="m/s" />
          <Readout label="Acceleration setpoint" value={<span className="text-setpoint">{optionalVector(loop.accelerationSetpointMps2, 'm/s²')}</span>} unit="m/s²" />
          <Readout label="Velocity integral" value={optionalVector(loop.velocityIntegral, 'm/s²')} unit="m/s²" />
          <Readout label="Hover thrust estimate" value={optionalValue(loop.hoverThrust.estimate, '%')} unit="%" />
          <Readout label="Hover thrust standard deviation" value={optionalValue(loop.hoverThrust.standardDeviation, '%')} unit="%" />
          <Readout label="Hover thrust validity" value={loop.hoverThrust.valid ? 'Valid' : 'Invalid'} />
        </Readouts>
      </Section>}
      <Section title="Battery and atmosphere" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.battery"
        summary={<span className="num">{value(frame.packVoltageV, 'V', 1)} V</span>}>
        <Readouts>
          <Readout label="Pack voltage" value={value(frame.packVoltageV, 'V')} unit="V" />
          <Readout label="Pack current" value={value(frame.packCurrentA, 'A')} unit="A" />
          <Readout label="Charge used" value={value(toSI(frame.chargeUsedMah, 'mAh'), 'mAh')} unit="mAh" />
          {frame.boardLossW !== undefined && <Readout label="PCB copper loss" value={frame.boardLossW.toFixed(2)} unit="W" />}
          {frame.boardTempC !== undefined && <Readout label="PCB temperature" value={frame.boardTempC.toFixed(1)} unit="°C" />}
          <Readout label="Air density" value={value(frame.densityKgM3, 'kg/m³')} unit="kg/m³" />
        </Readouts>
      </Section>
      <Section title="Contacts" collapsible defaultOpen={defaultOpen} persistKey="flight.debug.contacts"
        summary={<span className="num">{frame.contacts.length}</span>}>
        <ul className="border-t border-line">
          {frame.contacts.length === 0 && <li className="py-2 text-fg-subtle">No contacts.</li>}
          {frame.contacts.map((contact, i) => <li key={i} className="break-words py-2">{contact.part} → {contactLabel(contact.object)}{contact.impulseOnly && ' · Solver impulse only'}<div className="num">{value(contact.startS, 's')} s → {contact.endS === null ? 'active' : `${value(contact.endS, 's')} s`}</div></li>)}
        </ul>
      </Section>
      {damage && damage.length > 0 && (
        <Section title="Damage" collapsible defaultOpen persistKey="flight.debug.damage"
          summary={<span className="num text-fault">{damage.length}</span>}>
          <ul className="border-t border-line" data-testid="flight-debug-damage">
            {damage.map((event, i) => {
              const severity = damageSeverity(event.kind)
              const tone = severity === 'fault' ? 'text-fault' : severity === 'warn' ? 'text-warn' : 'text-ok'
              return (
                <li key={`${event.timeS}-${event.partId}-${event.kind}-${i}`} className="break-words py-2">
                  <div className={tone}>{damageNote(event, names)}</div>
                  <div className="num text-caption text-fg-subtle">{value(event.timeS, 's')} s{event.with ? ` · ${contactLabel(event.with)}` : ''}</div>
                </li>
              )
            })}
          </ul>
          {(frame.damageDropped ?? 0) > 0 && <p className="py-1 text-caption text-fg-subtle">+{frame.damageDropped} damage event(s) omitted.</p>}
        </Section>
      )}
    </div>
  )
}
