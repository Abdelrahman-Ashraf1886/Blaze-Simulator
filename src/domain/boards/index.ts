/**
 * Circuit boards with measured contacts: positions, signals and voltages from the makers'
 * documents. Each board's JSON names the source of every value and lists
 * what could not be verified. The matching models are in src/three/boards. Pure data: no React, no three.js.
 */
import type { BenchBoardModel } from '../../../electron/ipc/contract'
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
  flightStacks: Record<string, { status: StackStatus; detail: string; source: string }>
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
}

export const boardOfComponent = (componentId?: string | null): Board | null =>
  componentId && Object.hasOwn(COMPONENT_BOARDS, componentId) ? COMPONENT_BOARDS[componentId]! : null

/** The library names Holybro's ports as on the website; the board data uses the printed connector ids. */
const PIXHAWK_PORTS: Readonly<Record<string, string>> = {
  Telem1: 'TELEM1', Telem2: 'TELEM2', Telem3: 'TELEM3', GPS1: 'GPS1', GPS2: 'GPS2', I2C: 'I2C', CAN1: 'CAN1', CAN2: 'CAN2',
  'DSM RC': 'DSM', 'PPM/SBUS RC': 'RC', USB: 'USB_C', Power1: 'POWER1', Power2: 'POWER2',
}
const PORT_OF_CONNECTOR = Object.fromEntries(Object.entries(PIXHAWK_PORTS).map(([port, connector]) => [connector, port]))

/** The contacts a cable on this port uses. PWM n is MAIN n, then AUX n − 8, each with its row's ground. */
export function contactsOfPort(board: Board, port: string): BoardContact[] {
  const pwm = /^PWM(\d+)$/.exec(port)
  if (pwm) {
    const n = Number(pwm[1])
    const row = n <= 8 ? 'MAIN' : 'AUX'
    return [`${row}_${n <= 8 ? n : n - 8}`, `${row}_GND`].flatMap((id) => board.contacts.find((c) => c.id === id) ?? [])
  }
  return board.contacts.filter((c) => c.connector === PIXHAWK_PORTS[port])
}

/** The port a contact belongs to, or null where Blaze models no cable for it. */
export function portOfContact(contact: BoardContact): string | null {
  const output = /^(MAIN|AUX)_(\d)$/.exec(contact.id)
  if (output) return `PWM${Number(output[2]) + (output[1] === 'AUX' ? 8 : 0)}`
  return PORT_OF_CONNECTOR[contact.connector] ?? null
}

/** Blaze's stack ids (electron/ipc/firmware.ts) as the board data names them. */
const STACK_NAMES: Readonly<Record<string, string>> = { px4: 'PX4', ardupilot: 'ArduPilot', betaflight: 'Betaflight', inav: 'INAV' }

/** Why a board cannot run a stack, with the page that says so, or null when it can or nothing says it cannot. */
export function stackRefusal(board: Board, stack: string): { detail: string; url: string } | null {
  if (stack === 'esp32') return board.id.startsWith('esp32') ? null : { detail: 'This firmware runs on an ESP32.', url: '' }
  const entry = board.flightStacks[STACK_NAMES[stack] ?? '']
  if (entry?.status !== 'not supported') return null
  return { detail: entry.detail, url: board.sources[entry.source]?.url ?? '' }
}
