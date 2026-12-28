/**
 * Circuit boards with measured contacts: positions, signals and voltages from the makers'
 * documents. Each board's JSON names the source of every value and lists
 * what could not be verified. The matching models are in src/three/boards. Pure data: no React, no three.js.
 */
import type { BenchBoardModel } from '../../../electron/ipc/contract'
import frsky from '../../three/boards/frsky-x4r-sb.json'
import m10 from '../../three/boards/holybro-m10-gps.json'
import pdb from '../../three/boards/holybro-pdb-60a.json'
import pm02 from '../../three/boards/holybro-pm02-v3.json'
import sik from '../../three/boards/holybro-sik-v3-100mw.json'
import tekko from '../../three/boards/holybro-tekko32-f4-45a.json'
import tattu from '../../three/boards/tattu-5200-4s-35c.json'
import mn3110 from '../../three/boards/tmotor-mn3110-kv470.json'
import esp32 from './esp32-devkitc-v4.json'
import pixhawk6c from './holybro-pixhawk-6c.json'
import uno from './arduino-uno-r3.json'

export type BoardVec3 = [number, number, number]

export interface BoardContact {
  /** Also the name of the contact's marker in the board's GLB. */
  id: string
  connector: string
  number: number | null
  printedLabel: string | null
  signal: string
  /** Where a wire meets the contact: millimetres, Z up, from the board's centre. */
  position: BoardVec3
  voltage: string | null
  direction: string | null
  functions: string[]
  notVerified: string[]
  notes?: string
}

export interface BoardConnector {
  /** Millimetres, on the board. */
  bounds: { min: [number, number, number]; max: [number, number, number] }
  id: string
  name: string
  type: string
  pitch?: number | null
  wireDirection: BoardVec3
}

export type StackStatus = 'supported' | 'not supported' | 'not verified'

export interface Board {
  id: string
  name: string
  maker: string
  size: { mm: BoardVec3 }
  bounds: { min: BoardVec3; max: BoardVec3 }
  flightStacks?: Record<string, { status: StackStatus; detail: string; source: string }>
  sources: Record<string, { url: string; title: string }>
  connectors: BoardConnector[]
  contacts: BoardContact[]
  notVerified: string[]
}

const PIXHAWK_6C = pixhawk6c as unknown as Board

export const BOARDS: Record<BenchBoardModel, Board> = {
  'arduino-uno-r3': uno as unknown as Board,
  'esp32-devkitc-v4': esp32 as unknown as Board,
}

/** Built-in library component (database/seed/components.v1.json) → its measured board. */
const COMPONENT_BOARDS: Readonly<Record<string, Board>> = {
  'cfaa5fdd-37eb-56ed-a221-ef1f57b05567': PIXHAWK_6C,
  'b192662e-b5ed-4cba-9d7f-71ddaa2cacc0': frsky as unknown as Board,
  'c72a4592-2579-5dad-bad2-dbec6c354f4f': m10 as unknown as Board,
  'd06749a6-1584-56cc-9731-cbeba800fea5': pdb as unknown as Board,
  'dca7630f-6f8a-5600-aa25-7ea420e099fb': pm02 as unknown as Board,
  '9198d12b-32af-5f85-ba16-f4255f550b96': sik as unknown as Board,
  'e739b0af-1cdb-5887-9f28-b23d0f538d87': tekko as unknown as Board,
  '3a9a633d-bb04-5d1e-9665-d15aeaa89d6b': tattu as unknown as Board,
  'ed8bd3e2-a6fa-555f-acae-018e66ef83fd': mn3110 as unknown as Board,
}

export const boardOfComponent = (componentId?: string | null): Board | null =>
  componentId && Object.hasOwn(COMPONENT_BOARDS, componentId) ? COMPONENT_BOARDS[componentId]! : null

/** The library names Holybro's ports as on the website; the board data uses the printed connector ids. */
const PIXHAWK_PORTS: Readonly<Record<string, string>> = {
  Telem1: 'TELEM1', Telem2: 'TELEM2', Telem3: 'TELEM3', GPS1: 'GPS1', GPS2: 'GPS2', I2C: 'I2C', CAN1: 'CAN1', CAN2: 'CAN2',
  'DSM RC': 'DSM', 'PPM/SBUS RC': 'RC', USB: 'USB_C', Power1: 'POWER1', Power2: 'POWER2',
}
const PORT_OF_CONNECTOR = Object.fromEntries(Object.entries(PIXHAWK_PORTS).map(([port, connector]) => [connector, port]))

const PART_PORTS: Readonly<Record<string, Record<string, string>>> = {
  'frsky-x4r-sb': { SBUS: 'data' },
  'holybro-m10-gps': { PLUG: 'data' },
  'holybro-pdb-60a': { XT60_IN: 'in', OUT1: 'out', OUT2: 'out2', OUT3: 'out3', OUT4: 'out4', OUT5: 'out5', OUT6: 'out6' },
  'holybro-pm02-v3': { BATTERY: 'in', OUTPUT: 'out', POWER: 'sense' },
  'holybro-sik-v3-100mw': { UART: 'data' },
  'holybro-tekko32-f4-45a': { BATTERY: 'power', SIGNAL: 'sig1', PHASES: 'out1' },
  'tattu-5200-4s-35c': { MAIN: 'power' },
  'tmotor-mn3110-kv470': { PHASE_WIRES: 'phases' },
}

/** The contacts a cable on this port uses. PWM n is MAIN n, then AUX n − 8, each with its row's ground. */
export function contactsOfPort(board: Board, port: string): BoardContact[] {
  if (board !== PIXHAWK_6C) return board.contacts.filter((c) => portOfContact(board, c) === port)
  const pwm = /^PWM(\d+)$/.exec(port)
  if (pwm) {
    const n = Number(pwm[1])
    const row = n <= 8 ? 'MAIN' : 'AUX'
    return [`${row}_${n <= 8 ? n : n - 8}`, `${row}_GND`].flatMap((id) => board.contacts.find((c) => c.id === id) ?? [])
  }
  return board.contacts.filter((c) => c.connector === PIXHAWK_PORTS[port])
}

/** The port a contact belongs to, or null where Blaze models no cable for it. */
export function portOfContact(board: Board, contact: BoardContact): string | null {
  if (board !== PIXHAWK_6C) {
    // ESC telemetry is a separate solder pad, outside the two-wire throttle cable.
    if (board.id === 'holybro-tekko32-f4-45a' && contact.id === 'TX') return null
    return PART_PORTS[board.id]?.[contact.connector] ?? null
  }
  const output = /^(MAIN|AUX)_(\d)$/.exec(contact.id)
  if (output) return `PWM${Number(output[2]) + (output[1] === 'AUX' ? 8 : 0)}`
  return PORT_OF_CONNECTOR[contact.connector] ?? null
}

/** Blaze's stack ids (electron/ipc/firmware.ts) as the board data names them. */
const STACK_NAMES: Readonly<Record<string, string>> = { px4: 'PX4', ardupilot: 'ArduPilot', betaflight: 'Betaflight', inav: 'INAV' }

/** Why a board cannot run a stack, with the page that says so, or null when it can or nothing says it cannot. */
export function stackRefusal(board: Board, stack: string): { detail: string; url: string } | null {
  if (stack === 'esp32') return board.id.startsWith('esp32') ? null : { detail: 'This firmware runs on an ESP32.', url: '' }
  const entry = board.flightStacks?.[STACK_NAMES[stack] ?? '']
  if (entry?.status !== 'not supported') return null
  return { detail: entry.detail, url: board.sources[entry.source]?.url ?? '' }
}
