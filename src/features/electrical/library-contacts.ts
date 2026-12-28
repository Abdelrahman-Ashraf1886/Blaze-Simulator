import type { Board, BoardContact } from '../../domain/boards'
import type { Pin } from '../../domain/pins'
import type { Port } from '../../domain/wiring'

const power = (positive: string, negative: string) => ({ '+': positive, '-': negative })
const phases = (a: string, b: string, c: string) => ({ A: a, B: b, C: c })
const motorPhases = phases('PHASE_1', 'PHASE_2', 'PHASE_3')
const sixPinPower = { VDD_1: 'POWER_5V_1', VDD_2: 'POWER_5V_2', CURRENT: 'POWER_CURRENT', VOLTAGE: 'POWER_VOLTAGE', GND_1: 'POWER_GND_1', GND_2: 'POWER_GND_2' }
type Contacts = Readonly<Record<string, string>>
/** The existing M10 part specifies the ten-contact plug. The new GLB also depicts the alternate six-contact plug. */
export function legacyM10Contacts(board: Board, library: Board): Map<string, BoardContact> {
  const ids: Contacts = { GPS_VCC: 'PLUG10_5V', GPS_RX: 'PLUG10_RX', GPS_TX: 'PLUG10_TX', GPS_SCL: 'PLUG10_SCL',
    GPS_SDA: 'PLUG10_SDA', GPS_GND: 'PLUG10_GND', GPS_NC_6: 'PLUG10_NC6', GPS_NC_7: 'PLUG10_NC7',
    GPS_NC_8: 'PLUG10_NC8', GPS_NC_9: 'PLUG10_NC9' }
  return new Map(board.contacts.flatMap((contact) => {
    const physical = library.contacts.find((c) => c.id === ids[contact.id])
    return physical ? [[contact.id, physical] as const] : []
  }))
}

type PortMap = Readonly<Record<string, Contacts>>

// Keys are the existing generic contact ids after the port prefix. Keep those ids for saved wires.
const portsByBoard: Readonly<Record<string, PortMap>> = {
  'holybro-pm06-v2': { in: power('BAT_IN_POS', 'BAT_IN_NEG'), sense: sixPinPower },
  'holybro-pm02d': { in: power('BAT_IN_POS', 'BAT_IN_NEG'), out: power('BAT_OUT_POS', 'BAT_OUT_NEG') },
  'holybro-pm03d': { in: power('BAT_IN_POS', 'BAT_IN_NEG') },
  'holybro-pm06d': { in: power('BAT_IN_POS', 'BAT_IN_NEG') },
  'holybro-pm07': { in: power('BAT_PADS_POS', 'BAT_PADS_NEG') },
  'holybro-pdb-300a-top-entry': { in: power('BAT_IN_POS_T', 'BAT_IN_NEG_T') },
  'holybro-pdb-300a-side-entry': { in: power('BAT_IN_POS_T', 'BAT_IN_NEG_T') },
  'holybro-ubec-12a': { in: power('POWER_IN_POS', 'POWER_IN_NEG') },
  'radiomaster-rp3-v2': { data: { RX: 'PADS_RX', TX: 'PADS_TX', VCC: 'PADS_5V', GND: 'PADS_GND' } },
  'holybro-sik-radio-v3-1w': { data: { RX: 'UART_RX', TX: 'UART_TX', CTS: 'UART_CTS', RTS: 'UART_RTS', VCC: 'UART_5V', GND: 'UART_GND' } },
  'holybro-micro-m9n-m10-gps': { data: { VCC: 'GPS_5V', RX: 'GPS_RX', TX: 'GPS_TX', SCL: 'GPS_SCL', SDA: 'GPS_SDA', GND: 'GPS_GND' } },
  'holybro-dronecan-m9n-gps': { data: { VCC: 'PLUG_5V', H: 'PLUG_CANH', L: 'PLUG_CANL', GND: 'PLUG_GND' } },
  'holybro-dronecan-rm3100': { data: { VCC: 'PLUG_5V', H: 'PLUG_CANH', L: 'PLUG_CANL', GND: 'PLUG_GND' } },
}

function escContacts(board: Board, port: Port): Contacts | undefined {
  if (port.id === 'power') return power('BAT_P', 'BAT_N')
  const channel = port.id.slice(3)
  if (port.kind === 'phases') {
    if (board.id === 'holybro-kotleta20') return phases('PHASE_A', 'PHASE_B', 'PHASE_C')
    if (board.contacts.some((c) => c.id === 'PHASE_1') && channel === '1') return motorPhases
    return phases(`M${channel}_1`, `M${channel}_2`, `M${channel}_3`)
  }
  if (port.kind !== 'signal') return undefined
  if (board.id === 'holybro-mini-foc-esc') return { S: 'PPM', G: 'GND2' }
  if (board.contacts.some((c) => c.id === 'SIG')) return { S: 'SIG', G: 'SIG_GND' }
  // A shared, explicitly named signal ground is valid for each throttle channel.
  return { S: `SIG_M${channel}`, G: 'SIG_GND' }
}

/** Match an entire saved port by signal identity. Incomplete or ambiguous ports keep their generic contacts. */
export function mappedContacts(board: Board, category: string, port: Port, pins: readonly Pin[]): Map<string, BoardContact> {
  const mapping: Contacts | undefined = category === 'motor' && port.id === 'phases' ? motorPhases
    : category === 'esc' ? escContacts(board, port)
      : portsByBoard[board.id]?.[port.id]
  const result = new Map<string, BoardContact>()
  for (const pin of pins) {
    const id = mapping?.[pin.id.slice(port.id.length + 1)]
    const contact = board.contacts.find((c) => c.id === id)
    if (!contact?.signal || contact.notVerified.includes('signal') || !board.connectors.find((c) => c.id === contact.connector)?.wireDirection) return new Map()
    result.set(pin.id, contact)
  }
  return result
}
