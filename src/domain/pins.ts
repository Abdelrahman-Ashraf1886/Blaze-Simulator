/**
 * Contacts of the parts on the wiring bench, which contacts may be joined, and the checks on
 * single wires. Pure: no React, no three.js.
 *
 * Measured parts take their contacts from the makers' documents. A part whose own pinout
 * is not in Blaze gets the contacts its cable needs: a GPS or radio made for a Pixhawk port
 * mirrors that port, an ESC has signal and ground, a power lead has + and −.
 */
import type { BenchBoard, PinEnd, PinWire, Wire, WireColor } from '../../electron/ipc/contract'
import { BOARDS, boardOfComponent, contactsOfPort, portOfContact, type Board } from './boards'
import type { Finding, RuleId } from './checks'
import { PORT_KIND_LABELS, portsOf, wiresAt, type PortKind, type WiringPart } from './wiring'

export type PinRole = 'ground' | 'supply-out' | 'supply-in' | 'supply-both' | 'output' | 'input' | 'both' | 'phase' | 'none' | 'unknown'

export interface Pin {
  id: string
  label: string
  signal: string
  role: PinRole
  /** Stated voltage range, or null when no source gives one. */
  volts: [number, number] | null
  voltageLabel?: string
  functions: string[]
  /** The cable port this contact belongs to; absent for contacts only single wires reach. */
  port?: string
  notVerified: string[]
}

export interface BenchPart {
  id: string
  name: string
  /** The drone part, or null for a microcontroller on the bench. */
  part: WiringPart | null
  board: Board | null
  model?: BenchBoard['model']
}

const ROLES: Record<string, PinRole> = {
  ground: 'ground', 'power output': 'supply-out', 'power input': 'supply-in', 'power input/output': 'supply-both',
  output: 'output', input: 'input', 'input/output': 'both', none: 'none',
}
const MIRROR: Partial<Record<PinRole, PinRole>> = { 'supply-out': 'supply-in', 'supply-in': 'supply-out', output: 'input', input: 'output' }

/** "5 V" → [5, 5]; "7-12 V" → [7, 12]. */
export function voltsOf(text: string | null): [number, number] | null {
  const m = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))? V$/.exec(text ?? '')
  return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null
}

export function benchParts(parts: readonly WiringPart[], boards: readonly BenchBoard[] = []): BenchPart[] {
  return [
    ...parts.filter((p) => portsOf(p).length > 0).map((p) => ({ id: p.id, name: p.name, part: p, board: boardOfComponent(p.component?.id) })),
    ...boards.map((b) => ({ id: b.id, name: b.name, part: null, board: BOARDS[b.model], model: b.model })),
  ]
}

/** The Pixhawk port a peripheral's own plug is made for. Its contacts, seen from the peripheral, are the port's mirrored. */
function plugPort(p: WiringPart, kind: PortKind): string | null {
  const role = p.component?.specs.role?.value
  if (kind === 'adc') return 'Power1'
  if (kind === 'can') return 'CAN1'
  if (kind === 'i2c') return 'I2C'
  if (kind === 'rc') return 'PPM/SBUS RC'
  if (kind === 'uart') return role === 'gps' ? 'GPS1' : 'Telem1'
  return null
}

const PIXHAWK = boardOfComponent('cfaa5fdd-37eb-56ed-a221-ef1f57b05567')!

function pinsOfPort(p: WiringPart, port: { id: string; label: string; kind: PortKind }): Pin[] {
  const pin = (id: string, name: string, role: PinRole, volts: Pin['volts'] = null, functions: string[] = []): Pin =>
    ({ id: `${port.id}:${id}`, label: name, signal: name, role, volts, functions, port: port.id, notVerified: volts || role === 'ground' ? [] : ['voltage'] })
  const category = p.component?.category ?? p.kind
  if (port.kind === 'phases') return ['A', 'B', 'C'].map((phase) => pin(phase, phase, 'phase', null, ['Motor phase']))
  const channel = /\d+$/.exec(port.label)?.[0]
  const numbered = (name: string) => (channel ? `${name} ${channel}` : name)
  if (port.kind === 'power') {
    const source = category === 'battery' || port.id === 'out'
    const cells = p.component?.specs.series?.value
    // A full lithium-polymer cell is 4.2 V.
    const volts: Pin['volts'] = category === 'battery' && typeof cells === 'number' ? [cells * 3, cells * 4.2] : null
    return [pin('+', `${port.label} +`, source ? 'supply-out' : 'supply-in', volts, ['Battery power']), pin('-', `${port.label} −`, 'ground')]
  }
  if (port.kind === 'signal') return [pin('S', numbered('Signal'), 'input', null, ['Motor command from the flight controller']), pin('G', numbered('Ground'), 'ground')]
  const plug = plugPort(p, port.kind)
  if (!plug) return []
  const receiver = p.component?.specs.role?.value === 'rc-receiver'
  return contactsOfPort(PIXHAWK, plug).flatMap((c) => {
    const role = ROLES[c.direction ?? ''] ?? 'unknown'
    if (role === 'none') return []
    let name = c.id.slice(c.connector.length + 1)
    // A serial receiver uses supply, ground, transmit and receive only.
    if (receiver && port.kind === 'uart' && !/^(VCC|TX|RX|GND)$/.test(name)) return []
    // The part's transmit meets the board's receive.
    name = { TX: 'RX', RX: 'TX', RTS: 'CTS', CTS: 'RTS' }[name] ?? name
    return [{ ...pin(name, name.replaceAll('_', ' '), MIRROR[role] ?? role, voltsOf(c.voltage), c.functions), notVerified: ['voltage: taken from the Pixhawk port this part is made for'] }]
  })
}

const pinCache = new WeakMap<Board, Pin[]>()
function boardPins(board: Board): Pin[] {
  let pins = pinCache.get(board)
  if (!pins) {
    const connectors = new Map(board.connectors.map((c) => [c.id, c]))
    pins = board.contacts.map((c) => {
      const port = portOfContact(board, c)
      // A bare number means little away from the board: 7 becomes D7, 25 becomes GPIO25.
      const printed = c.printedLabel && /[a-z]/i.test(c.printedLabel) ? c.printedLabel : c.id.replaceAll('_', ' ')
      return {
        id: c.id, label: printed, signal: c.signal, role: /^PHASE_[123]$/.test(c.id) ? 'phase' : ROLES[c.direction ?? ''] ?? 'unknown',
        volts: voltsOf(c.voltage) ?? fullChargeVoltage(c.voltage),
        ...(!voltsOf(c.voltage) && c.voltage ? { voltageLabel: c.voltage } : {}),
        functions: [...c.functions, connectors.get(c.connector)?.name ?? ''].filter(Boolean),
        ...(port ? { port } : {}), notVerified: c.notVerified,
      }
    })
    pinCache.set(board, pins)
  }
  return pins
}

function fullChargeVoltage(voltage: string | null): Pin['volts'] {
  const match = /^(\d+(?:\.\d+)?) V nominal, (\d+(?:\.\d+)?) V full$/.exec(voltage ?? '')
  return match ? [Number(match[1]), Number(match[2])] : null
}

export function pinsOf(b: BenchPart): Pin[] {
  if (b.board) {
    if (!b.part) return boardPins(b.board)
    const ports = new Set(portsOf(b.part).map((p) => p.id))
    return boardPins(b.board).map((pin) => (pin.port && !ports.has(pin.port) ? { ...pin, port: undefined } : pin))
  }
  return portsOf(b.part!).flatMap((port) => {
    const pins = pinsOfPort(b.part!, port)
    // A flight controller without measured contacts still offers its ports as whole cables.
    return pins.length ? pins : [{ id: port.id, label: port.label, signal: PORT_KIND_LABELS[port.kind], role: 'unknown' as const, volts: null, functions: [], port: port.id, notVerified: ['pins'] }]
  })
}

// ---- Joining two contacts ---------------------------------------------------------------------

export interface PinProblem {
  rule: Extract<RuleId, 'pin-conflict' | 'pin-voltage'>
  severity: 'error' | 'warning'
  message: string
}

const isSupply = (r: PinRole) => r === 'supply-out' || r === 'supply-in' || r === 'supply-both'
const drives = (r: PinRole) => r === 'output' || r === 'both'
const listens = (r: PinRole) => r === 'input' || r === 'both'
const v = (range: [number, number]) => `${Number(range[1].toFixed(1))} V`

/** What is wrong with joining two contacts, worst first, or null. `a` and `b` carry the names to show. */
export function pinProblem(a: Pin & { owner: string }, b: Pin & { owner: string }): PinProblem | null {
  const name = (p: typeof a) => `${p.label} of ${p.owner}`
  const conflict = (message: string, severity: PinProblem['severity'] = 'error'): PinProblem => ({ rule: 'pin-conflict', severity, message })
  const tooHigh = (from: typeof a, to: typeof a): PinProblem | null =>
    from.volts && to.volts && from.volts[1] > to.volts[1] + 0.05
      ? { rule: 'pin-voltage', severity: 'error', message: `${name(from)} gives ${v(from.volts)}, but ${name(to)} takes ${v(to.volts)} at most. It can damage the part. Use a level shifter or another supply.` }
      : null
  for (const p of [a, b]) if (p.role === 'none') return conflict(`${name(p)} is not connected to anything inside the part.`)
  if (a.role === 'phase' || b.role === 'phase') return conflict('Motor phases connect only to an ESC’s motor outputs, as one cable of three wires.')
  if (a.role === 'ground' && b.role === 'ground') return null
  const ground = a.role === 'ground' ? a : b.role === 'ground' ? b : null
  if (ground) {
    const other = ground === a ? b : a
    return isSupply(other.role)
      ? conflict(`${name(other)} is a supply. Joining it to ground is a short circuit.`)
      : conflict(`${name(other)} is a signal. Joined to ground, it always reads 0 V.`, 'warning')
  }
  if (isSupply(a.role) && isSupply(b.role)) {
    if (a.owner === b.owner && a.signal === b.signal) return null
    if (a.role === 'supply-out' && b.role === 'supply-out') return conflict(`${name(a)} and ${name(b)} both supply power. Two supplies must not be joined.`)
    const [from, to] = a.role === 'supply-out' || b.role === 'supply-in' ? [a, b] : [b, a]
    const high = tooHigh(from, to)
    if (high) return high
    if (from.volts && to.volts && from.volts[1] < to.volts[0]) {
      return { rule: 'pin-voltage', severity: 'warning', message: `${name(from)} gives ${v(from.volts)}, but ${name(to)} needs at least ${to.volts[0]} V.` }
    }
    return null
  }
  if (isSupply(a.role) || isSupply(b.role)) {
    const [supply, signal] = isSupply(a.role) ? [a, b] : [b, a]
    if (supply.role === 'supply-in') return conflict(`${name(signal)} is a signal and cannot power ${name(supply)}.`)
    if (signal.role === 'output') return conflict(`${name(signal)} is an output. Joining it to the supply ${name(supply)} can damage it.`)
    return tooHigh(supply, signal)
  }
  if (a.role === 'output' && b.role === 'output') return conflict(`${name(a)} and ${name(b)} are both outputs. Join an output to an input.`)
  if (a.role === 'input' && b.role === 'input') return conflict(`${name(a)} and ${name(b)} are both inputs, so nothing sends a signal.`, 'warning')
  const high = (drives(a.role) && listens(b.role) && tooHigh(a, b)) || (drives(b.role) && listens(a.role) && tooHigh(b, a))
  return high || null
}

export interface BenchIndex {
  part(id: string): BenchPart | undefined
  pins(id: string): Pin[]
  pin(end: PinEnd): Pin | undefined
  label(end: PinEnd): string
}

/** Resolve the contact ids stored by projects that used the generic pinouts. */
function legacyContacts(b: BenchPart): Readonly<Record<string, string>> {
  switch (b.board?.id) {
    case 'holybro-m10-gps':
      return {
        'data:VCC': 'GPS_VCC', 'data:RX': 'GPS_RX', 'data:TX': 'GPS_TX', 'data:SCL': 'GPS_SCL', 'data:SDA': 'GPS_SDA',
        'data:SAFETY_SWITCH': 'GPS_NC_6', 'data:SAFETY_LED': 'GPS_NC_7', 'data:3V3': 'GPS_NC_8', 'data:BUZZER': 'GPS_NC_9', 'data:GND': 'GPS_GND',
      }
    case 'holybro-sik-v3-100mw':
      return { 'data:VCC': 'UART_VCC', 'data:RX': 'UART_RX', 'data:TX': 'UART_TX', 'data:CTS': 'UART_CTS', 'data:RTS': 'UART_RTS', 'data:GND': 'UART_GND' }
    case 'holybro-pm02-v3':
      return {
        'in:+': 'BATT_POS', 'in:-': 'BATT_NEG', 'out:+': 'OUT_POS', 'out:-': 'OUT_NEG',
        'sense:VDD_1': 'PWR_VDD_1', 'sense:VDD_2': 'PWR_VDD_2', 'sense:CURRENT': 'PWR_CURRENT',
        'sense:VOLTAGE': 'PWR_VOLTAGE', 'sense:GND_1': 'PWR_GND_1', 'sense:GND_2': 'PWR_GND_2',
      }
    case 'holybro-pdb-60a':
      return { 'in:+': 'IN_POS', 'in:-': 'IN_NEG', 'out:+': 'OUT1_POS', 'out:-': 'OUT1_NEG' }
    case 'holybro-tekko32-f4-45a':
      return { 'power:+': 'BATT_POS', 'power:-': 'BATT_NEG', 'sig1:S': 'PWM', 'sig1:G': 'GND', 'out1:A': 'PHASE_1', 'out1:B': 'PHASE_2', 'out1:C': 'PHASE_3' }
    case 'tattu-5200-4s-35c':
      return { 'power:+': 'BATT_POS', 'power:-': 'BATT_NEG' }
    case 'tmotor-mn3110-kv470':
      return { 'phases:A': 'PHASE_1', 'phases:B': 'PHASE_2', 'phases:C': 'PHASE_3' }
    default:
      return {}
  }
}

export function benchIndex(parts: readonly BenchPart[], contacts: (part: BenchPart) => Pin[] = pinsOf): BenchIndex {
  const byId = new Map(parts.map((p) => [p.id, { part: p, pins: contacts(p), legacy: legacyContacts(p) }]))
  const pin = (end: PinEnd) => {
    const part = byId.get(end.partId)
    const id = part?.legacy[end.pin] ?? end.pin
    return part?.pins.find((p) => p.id === id)
  }
  return {
    part: (id) => byId.get(id)?.part,
    pins: (id) => byId.get(id)?.pins ?? [],
    pin,
    label: (end) => `${byId.get(end.partId)?.part.name ?? 'Removed part'} · ${pin(end)?.label ?? end.pin}`,
  }
}

export type Join =
  | { type: 'cable'; from: { partId: string; port: string }; to: { partId: string; port: string } }
  | { type: 'pin'; from: PinEnd; to: PinEnd; problem: PinProblem | null }
  | { type: 'refused'; reason: string }

/**
 * What joining two contacts makes. Two drone parts plug in as a whole cable, and only where the
 * plug belongs; a microcontroller's contacts and spare contacts take single wires.
 */
export function join(index: BenchIndex, from: PinEnd, to: PinEnd, wires: readonly Wire[] = []): Join {
  const a = index.part(from.partId)
  const b = index.part(to.partId)
  const pa = index.pin(from)
  const pb = index.pin(to)
  if (!a || !b || !pa || !pb) return { type: 'refused', reason: 'That contact is no longer there.' }
  if (from.partId === to.partId && from.pin === to.pin) return { type: 'refused', reason: 'Choose a second contact.' }
  if (a.part && b.part && a.id !== b.id && pa.port && pb.port) {
    const portA = portsOf(a.part).find((p) => p.id === pa.port)!
    const portB = portsOf(b.part).find((p) => p.id === pb.port)!
    if (portA.kind !== portB.kind) {
      const fits = portsOf(b.part).filter((p) => p.kind === portA.kind).slice(0, 3).map((p) => p.label)
      return { type: 'refused', reason: `${a.name} ${portA.label} does not fit ${b.name} ${portB.label}. ${fits.length ? `It fits ${new Intl.ListFormat('en', { type: 'disjunction' }).format(fits)}.` : `${b.name} has no matching port.`}` }
    }
    for (const [part, port] of [[a, portA], [b, portB]] as const) {
      if (!['power', 'can', 'i2c'].includes(port.kind) && wiresAt(wires, { partId: part.id, port: port.id }).length > 0) {
        return { type: 'refused', reason: `${part.name} ${port.label} already has a cable. Remove it first.` }
      }
    }
    return { type: 'cable', from: { partId: a.id, port: portA.id }, to: { partId: b.id, port: portB.id } }
  }
  const problem = pinProblem({ ...pa, owner: a.name }, { ...pb, owner: b.name })
  if (pa.role === 'none' || pb.role === 'none' || pa.role === 'phase' || pb.role === 'phase') return { type: 'refused', reason: problem!.message }
  return { type: 'pin', from, to, problem }
}

// ---- Cables as their real conductors -------------------------------------------------------------

export interface Conductor {
  from: PinEnd
  to: PinEnd
  color: WireColor
}

const nameOf = (pin: Pin) => {
  const phase = /^PHASE_([123])$/.exec(pin.id)
  if (phase) return ['A', 'B', 'C'][Number(phase[1]) - 1]!
  return pin.id.split(':').at(-1)!.replace(/^(TELEM|GPS|CAN|POWER)\d_|^(I2C|RC|DSM|GPS|UART|SBUS|PWR)_/, '')
}
const colorOf = (pin: Pin): WireColor =>
  pin.role === 'ground' ? 'black' : isSupply(pin.role) ? 'red' : /^(TX|S)$/.test(nameOf(pin)) ? 'yellow' : /^RX$/.test(nameOf(pin)) ? 'green' : /SCL|_H$|^H$|VOLTAGE/.test(nameOf(pin)) ? 'blue' : /SDA|_L$|^L$|CURRENT/.test(nameOf(pin)) ? 'white' : 'grey'

/** The single conductors inside a cable, paired contact to contact. */
export function conductorsOf(index: BenchIndex, wire: Wire): Conductor[] {
  const contacts = (partId: string, port: string) => {
    const own = index.pins(partId).filter((p) => p.port === port)
    const output = /^PWM(\d+)$/.exec(port)
    if (!output || !index.part(partId)?.board) return own
    const ground = index.pin({ partId, pin: Number(output[1]) <= 8 ? 'MAIN_GND' : 'AUX_GND' })
    return ground ? [...own, ground] : own
  }
  const a = contacts(wire.from.partId, wire.from.port).filter((p) => p.role !== 'none')
  const b = contacts(wire.to.partId, wire.to.port).filter((p) => p.role !== 'none')
  const sik = [wire.from, wire.to].some((end) => index.part(end.partId)?.board?.id === 'holybro-sik-v3-100mw')
  const swap: Record<string, string> = sik ? { TX: 'RX', RX: 'TX' } : { TX: 'RX', RX: 'TX', CTS: 'RTS', RTS: 'CTS' }
  const phases: WireColor[] = ['blue', 'yellow', 'orange']
  const taken = new Set<string>()
  return a.flatMap((pin, i) => {
    const wanted = swap[nameOf(pin)] ?? nameOf(pin)
    const mate = b.find((p) => !taken.has(p.id) && nameOf(p) === wanted)
      ?? b.find((p) => !taken.has(p.id) && pin.role === 'ground' && p.role === 'ground')
      ?? b.find((p) => !taken.has(p.id) && isSupply(pin.role) && isSupply(p.role))
      ?? (wire.from.port.startsWith('PWM') || wire.to.port.startsWith('PWM') ? b.find((p) => !taken.has(p.id) && p.role !== 'ground' && pin.role !== 'ground') : undefined)
    if (!mate) return []
    taken.add(mate.id)
    return [{ from: { partId: wire.from.partId, pin: pin.id }, to: { partId: wire.to.partId, pin: mate.id }, color: pin.role === 'phase' ? phases[i % 3]! : colorOf(pin) === 'grey' ? colorOf(mate) : colorOf(pin) }]
  })
}

export const pinWireColor = (index: BenchIndex, wire: PinWire): WireColor => {
  if (wire.color) return wire.color
  const pin = index.pin(wire.from)
  const other = index.pin(wire.to)
  return pin?.role === 'ground' || other?.role === 'ground' ? 'black' : pin && isSupply(pin.role) ? 'red' : 'yellow'
}

// ---- Checks ------------------------------------------------------------------------------------------

const finding = (rule: RuleId, severity: Finding['severity'], message: string, partIds: string[], extra: string): Finding =>
  ({ id: `${rule}:${[...partIds].sort().join(',')}:${extra}`, rule, severity, message, partIds })

/** Checks on the single wires, and whether each flight-controller output drives the motor of its number. */
export function pinFindings(parts: readonly BenchPart[], pinWires: readonly PinWire[], wires: readonly Wire[]): Finding[] {
  const out: Finding[] = []
  const index = benchIndex(parts)
  for (const w of pinWires) {
    const a = index.pin(w.from)
    const b = index.pin(w.to)
    const ids = [...new Set([w.from.partId, w.to.partId])]
    if (!a || !b) {
      out.push(finding('wire-port', 'error', `A wire ends on "${a ? w.to.pin : w.from.pin}", a contact that is no longer there. Remove the wire.`, ids, w.id))
      continue
    }
    const problem = pinProblem({ ...a, owner: index.part(w.from.partId)!.name }, { ...b, owner: index.part(w.to.partId)!.name })
    if (problem) out.push(finding(problem.rule, problem.severity, problem.message, ids, w.id))
  }

  // Common ground: joined grounds, and every cable except motor phases, tie two parts together.
  const parent = new Map(parts.map((p) => [p.id, p.id]))
  const root = (id: string): string => {
    let r = id
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!
    return r
  }
  const tie = (a: string, b: string) => void parent.set(root(a), root(b))
  for (const w of wires) if (!/^(out\d+|phases)$/.test(w.from.port) && !/^(out\d+|phases)$/.test(w.to.port)) tie(w.from.partId, w.to.partId)
  for (const w of pinWires) if (index.pin(w.from)?.role === 'ground' && index.pin(w.to)?.role === 'ground') tie(w.from.partId, w.to.partId)
  const reported = new Set<string>()
  for (const w of pinWires) {
    const pair = [w.from.partId, w.to.partId].sort()
    if (!index.part(pair[0]!) || !index.part(pair[1]!) || root(pair[0]!) === root(pair[1]!) || reported.has(pair.join())) continue
    reported.add(pair.join())
    out.push(finding('pin-ground', 'warning', `${index.part(pair[0]!)!.name} and ${index.part(pair[1]!)!.name} share wires but no ground. Join a GND contact of each.`, pair, ''))
  }

  for (const fc of parts) {
    if ((fc.part?.component?.category ?? fc.part?.kind) !== 'flight-controller') continue
    for (const w of wires) {
      const [mine, esc] = w.from.partId === fc.id ? [w.from, w.to] : w.to.partId === fc.id ? [w.to, w.from] : []
      const output = Number(/^PWM(\d+)$/.exec(mine?.port ?? '')?.[1])
      const channel = /^sig(\d+)$/.exec(esc?.port ?? '')?.[1]
      if (!output || !channel) continue
      const drive = wiresAt(wires, { partId: esc!.partId, port: `out${channel}` })[0]
      if (!drive) continue
      const motor = index.part(drive.from.partId === esc!.partId ? drive.to.partId : drive.from.partId)
      const number = motor?.part?.motorNumber
      if (number && number !== output) {
        out.push(finding('motor-order', 'warning', `${fc.name} output ${output} drives motor ${number}. PX4 and ArduPilot expect motor ${output} there, unless you change the output settings.`, [fc.id, motor!.id], String(output)))
      }
    }
  }
  return out
}
