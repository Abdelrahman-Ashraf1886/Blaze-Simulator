import type { KeyboardEvent, ReactNode } from 'react'
import { DEVICE_BUTTONS } from '../flight/device-buttons'
import { applyGamepadAxisSign } from '../../domain/input-mapping'
import { isAxisSample, STICKS, stickNames, type Stick } from './calibration'
import type { CalibrationDraft } from './calibration-draft'
import { DUALSHOCK_ART, GENERIC_ART, GENERIC_PLAYSTATION_ART, type Point } from './controller-art'
import type { InputDevice } from './gamepads'
import { axisDirection, movementFor } from './guided-steps'
import { identifyPlayStation, playStationButtons } from './playstation'

export type ControlId = Stick | `button-${number}`
type Guidance = Pick<NonNullable<ReturnType<typeof movementFor>>, 'stick' | 'axis' | 'rawSign'>
interface Callout {
  id: ControlId
  name: string
  detail: string
  side: 'left' | 'right'
  leader?: readonly Point[]
  deadZone?: string
  quiet?: boolean
}

function stickLeader([x, y]: Point, axis: number): readonly Point[] {
  const side = axis < 2 ? -1 : 1
  return axis % 2 === 0 ? [[x + side * 36, y]] : [[x + side * 27, y + 24]]
}

function activate(event: KeyboardEvent<SVGGElement>, select: () => void) {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  select()
}

function DiagramTarget({ label, selected, onSelect, children, transform, pressed, quiet }: {
  label: string
  selected: boolean
  onSelect: () => void
  children: ReactNode
  transform?: string
  pressed?: boolean
  quiet?: boolean
}) {
  return <g role="button" tabIndex={0} aria-label={pressed ? `${label} (held)` : label}
    aria-pressed={selected} onClick={onSelect} onKeyDown={(event) => activate(event, onSelect)}
    transform={transform}
    className={`cursor-pointer outline-none focus-visible:[filter:drop-shadow(0_0_3px_var(--color-accent))] hover:text-accent focus-visible:text-accent ${selected || pressed ? 'text-accent' : quiet ? 'text-fg-subtle' : 'text-fg-muted'}`}>
    {children}
  </g>
}

export function ControllerView({ device, draft, selected, onSelect, guidance, guiding }: {
  device: InputDevice
  draft: CalibrationDraft
  selected: ControlId
  onSelect: (id: ControlId) => void
  guidance: Guidance | null
  guiding: boolean
}) {
  const model = identifyPlayStation(device.id)
  const standard = device.mapping === 'standard'
  const art = model === 'DualShock 4' ? DUALSHOCK_ART : standard ? GENERIC_PLAYSTATION_ART : GENERIC_ART
  const names = standard && model ? playStationButtons(model) : null
  const buttons = art.buttons.filter(({ index }) => names || (standard && index < device.buttons.length))
  const fixed = new Map(Object.entries(DEVICE_BUTTONS))
  const active = guidance?.stick ?? selected
  const callouts: Callout[] = stickNames.map((stick) => {
    const { axis, reverse, deadZone } = draft[stick]
    const point = axis === null ? undefined : art.sticks[Math.floor(axis / 2)]
    const rawSign = axis === null ? 0 : applyGamepadAxisSign(reverse ? -1 : 1, axis, device.mapping)
    const dz = Number(deadZone)
    const direction = point && axis !== null ? axisDirection(axis, rawSign) : null
    return {
      id: stick, name: stick === 'throttle' ? 'Up / Down' : stick === 'forward' ? 'Forward / Back' : stick === 'right' ? 'Right / Left' : 'Yaw right / left',
      detail: direction ? `${direction.side} stick ${direction.direction}` : axis === null ? 'Choose an axis' : `Axis ${axis}`,
      deadZone: Number.isFinite(dz) && dz > 0 ? `Dead zone ${Number(dz.toPrecision(3))}` : undefined,
      side: axis === null ? (stick === 'yawRight' || stick === 'throttle' ? 'right' : 'left') : axis < 2 ? 'left' : 'right',
      leader: point && axis !== null ? stickLeader(point, axis) : undefined,
    }
  })
  const buttonCallouts: Callout[] = buttons.map(({ index, point, side, leader = [point] }) => {
    const action = names && fixed.get(String(index))
    return { id: `button-${index}`, name: action ? action.label : names?.[index] ?? `Button ${index}`,
      detail: action ? action.name : 'No action', quiet: !action, leader, side }
  })
  const all = [...callouts, ...buttonCallouts]
  const binding = stickNames.find((stick) => stick === active)
  const axis = guidance?.axis ?? (binding ? draft[binding].axis : null)
  const arrowPoint = axis !== null && (!guiding || guidance) ? art.sticks[Math.floor(axis / 2)] : undefined
  const sign = guidance?.rawSign ?? (axis === null ? 1 : applyGamepadAxisSign(binding && draft[binding].reverse ? -1 : 1, axis, device.mapping))

  return (
    <div className="grid min-w-0 gap-3 @[690px]:grid-cols-[148px_minmax(0,1fr)]" aria-label="Controller controls">
      <ul aria-label="Control list" className="grid max-h-44 content-start gap-0.5 overflow-y-auto border border-line bg-well p-1 @[440px]:grid-cols-2 @[690px]:max-h-[25rem] @[690px]:grid-cols-1">
        {all.map(({ id, name, detail, quiet }) => <li key={id}>
          <button type="button" aria-pressed={active === id} onClick={() => onSelect(id)}
            className={`flex w-full items-center gap-2 rounded-sm border-l-2 border-transparent px-2 py-1 text-left text-label hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-pressed:border-accent aria-pressed:bg-selected aria-pressed:font-semibold aria-pressed:text-accent ${quiet ? 'text-fg-subtle' : ''}`}>
            <span>{name}</span>{id.startsWith('button-') && <span className={`text-caption font-normal ${quiet ? 'text-fg-subtle' : 'text-fg-muted'}`}>{detail}</span>}
          </button>
        </li>)}
      </ul>
      <figure className="w-full max-w-[1080px] justify-self-center">
        <svg role="group" viewBox="0 -38 1040 484" className="block w-full rounded-sm border border-line bg-well"
          aria-label={`${model ?? 'Generic'} controller diagram`}>
          <g className="fill-panel stroke-fg-muted" strokeWidth="2" strokeLinejoin="round"><art.Shell /></g>
          {(['left', 'right'] as const).flatMap((side) => {
            const left = side === 'left'
            const entries = all.filter((item) => item.side === side).sort((a, b) =>
              (a.leader?.at(-1)?.[1] ?? 380) - (b.leader?.at(-1)?.[1] ?? 380))
            return entries.map(({ id, leader, name, detail, deadZone, quiet }, index) => {
              const y = (index + 0.5) * (466 / entries.length) - 29
              const edge = left ? 227 : 813
              const label = left ? 16 : 825
              const isActive = active === id
              return <g key={id}>
                {leader && <path d={`M${leader.map((point) => point.join(' ')).join('L')}H${left ? 273 : 767}L${edge} ${y}`}
                  fill="none" strokeWidth={isActive ? '2' : '1'} vectorEffect="non-scaling-stroke"
                  className={isActive ? 'stroke-accent' : quiet ? 'stroke-fg-subtle/35' : 'stroke-fg-subtle/70'} />}
                <DiagramTarget label={`Label: ${name}, ${detail}${deadZone ? `, ${deadZone}` : ''}`}
                  selected={isActive} quiet={quiet} onSelect={() => onSelect(id)}>
                  <rect x={label - 5} y={y - 19} width="207" height="38" rx="4" className={isActive ? 'fill-selected stroke-accent' : 'fill-transparent'} />
                  <text x={label} y={y + (deadZone ? -6 : 0)} className={`fill-current text-[16px] ${quiet ? '' : 'font-semibold'}`}>{name}</text>
                  <text x={label} y={y + (deadZone ? 6 : 13)} className="fill-current text-[12px]">{detail}</text>
                  {deadZone && <text x={label} y={y + 17} className="fill-current text-[12px]">{deadZone}</text>}
                </DiagramTarget>
              </g>
            })
          })}
          {art.sticks.map(([x, y], index) => {
            const channel = binding && axis !== null && Math.floor(axis / 2) === index ? binding
              : stickNames.find((stick) => {
                const assigned = draft[stick].axis
                return assigned !== null && Math.floor(assigned / 2) === index
              }) ?? (index === 0 ? 'forward' : 'yawRight')
            const marked = active === `button-${index + 10}` || Boolean(binding && axis !== null && Math.floor(axis / 2) === index)
            const raw = (axisIndex: number) => isAxisSample(device.axes[axisIndex]) ? device.axes[axisIndex] * 15 : 0
            const held = standard && device.buttons[index + 10]?.pressed === true
            return <DiagramTarget key={x} label={`${index === 0 ? 'Left' : 'Right'} stick · ${STICKS[channel]}`}
              selected={marked} pressed={held} onSelect={() => onSelect(channel)} transform={`translate(${x} ${y})`}>
              <circle r="36" className="fill-well stroke-current" strokeWidth={marked ? 3 : 1.5} />
              <g transform={`translate(${raw(index * 2)} ${raw(index * 2 + 1)})`}>
                <circle r="22" className={held ? 'fill-accent stroke-current' : 'fill-raised stroke-current'} strokeWidth="2" />
                <circle r="15" className={held ? 'fill-none stroke-accent-fg' : 'fill-none stroke-current'} />
              </g>
            </DiagramTarget>
          })}
          {buttons.map(({ index, point: [x, y], shape }) => {
            if (!shape) return null
            const id = `button-${index}` as const
            const held = standard && device.buttons[index]?.pressed === true
            return <DiagramTarget key={index} label={`Control: ${names?.[index] ?? `Button ${index}`}`}
              selected={active === id} pressed={held} quiet={!names || !fixed.has(String(index))}
              onSelect={() => onSelect(id)} transform={`translate(${x} ${y})`}>
              <g strokeWidth={held || active === id ? 2.5 : 1.5}
                className={held ? 'fill-accent stroke-current [&_text]:fill-accent-fg' : 'fill-panel stroke-current'}>{shape}</g>
            </DiagramTarget>
          })}
          {arrowPoint && axis !== null && (() => {
            const [x, y] = arrowPoint
            const angle = axis % 2 === 0 ? (sign > 0 ? 0 : 180) : (sign > 0 ? 90 : -90)
            return <path d="M17 0H52M42-9L52 0 42 9" transform={`translate(${x} ${y}) rotate(${angle})`}
              className="pointer-events-none fill-none stroke-accent" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          })()}
        </svg>
        {names && <figcaption className="mt-1 text-label text-fg-muted">Button actions are fixed. Stick controls can be changed.</figcaption>}
      </figure>
    </div>
  )
}
