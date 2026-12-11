import type { WireColor } from '../../../electron/ipc/contract'
import type { PortKind } from '../../domain/wiring'

/** sRGB cable colours shared by the schematic and the workshop viewport. */
export const KIND_COLOR: Record<PortKind, string> = {
  power: '#e0605a',
  phases: '#d9a03f',
  signal: '#62d2e0',
  uart: '#9aa3ad',
  can: '#7ea7d8',
  i2c: '#a58fd0',
  rc: '#6fc27a',
  usb: '#9aa3ad',
  adc: '#e0605a',
}

const WIRE_COLOR: Record<WireColor, string> = {
  red: '#ff0000',
  black: '#000000',
  yellow: '#ffff00',
  blue: '#0000ff',
  white: '#ffffff',
  green: '#008000',
  orange: '#ffa500',
  grey: '#808080',
}

export const wireColor = (color: WireColor | null, kind?: PortKind) => color ? WIRE_COLOR[color] : KIND_COLOR[kind ?? 'uart']
