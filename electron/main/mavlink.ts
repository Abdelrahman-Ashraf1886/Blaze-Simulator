/** The few MAVLink 2 messages Blaze exchanges with its own ArduCopter. Fields are in wire order. */
const messages = {
  HEARTBEAT: [0, 50, { customMode: 'u32', type: 'u8', autopilot: 'u8', baseMode: 'u8', status: 'u8', version: 'u8' }],
  PARAM_VALUE: [22, 220, { value: 'f32', count: 'u16', index: 'u16', id: 'c16', type: 'u8' }],
  PARAM_SET: [23, 168, { value: 'f32', system: 'u8', component: 'u8', id: 'c16', type: 'u8' }],
  MISSION_REQUEST: [40, 230, { seq: 'u16', system: 'u8', component: 'u8', missionType: 'u8' }],
  MISSION_REQUEST_LIST: [43, 132, { system: 'u8', component: 'u8', missionType: 'u8' }],
  MISSION_COUNT: [44, 221, { count: 'u16', system: 'u8', component: 'u8', missionType: 'u8' }],
  MISSION_ACK: [47, 153, { system: 'u8', component: 'u8', result: 'u8', missionType: 'u8' }],
  MISSION_REQUEST_INT: [51, 196, { seq: 'u16', system: 'u8', component: 'u8', missionType: 'u8' }],
  MISSION_ITEM_INT: [73, 38, { p1: 'f32', p2: 'f32', p3: 'f32', p4: 'f32', x: 'i32', y: 'i32', z: 'f32', seq: 'u16', command: 'u16',
    system: 'u8', component: 'u8', frame: 'u8', current: 'u8', autocontinue: 'u8', missionType: 'u8' }],
  STATUSTEXT: [253, 83, { severity: 'u8', text: 'c50' }],
} as const satisfies Record<string, readonly [number, number, Record<string, Field>]>

type Field = 'u8' | 'u16' | 'u32' | 'i32' | 'f32' | 'c16' | 'c50'
type Fields = { [K in keyof typeof messages]: { -readonly [F in keyof (typeof messages)[K][2]]: (typeof messages)[K][2][F] extends 'c16' | 'c50' ? string : number } }
export type MessageName = keyof typeof messages
export type Message = { [K in MessageName]: { name: K; system: number; component: number; fields: Fields[K] } }[MessageName]

const sizes: Record<Field, number> = { u8: 1, u16: 2, u32: 4, i32: 4, f32: 4, c16: 16, c50: 50 }
const byId = new Map(Object.entries(messages).map(([name, [id, extra, fields]]) => [id as number, { name: name as MessageName, extra, fields: Object.entries(fields) as [string, Field][] }]))

function checksum(bytes: Uint8Array, extra: number) {
  let crc = 0xffff
  for (const byte of [...bytes, extra]) {
    let mixed = (byte ^ crc) & 0xff
    mixed = (mixed ^ (mixed << 4)) & 0xff
    crc = ((crc >> 8) ^ (mixed << 8) ^ (mixed << 3) ^ (mixed >> 4)) & 0xffff
  }
  return crc
}

export function encode<K extends MessageName>(name: K, values: Fields[K], sequence: number, system: number, component: number) {
  const [id, extra, layout] = messages[name]
  const fields = Object.entries(layout) as [string, Field][]
  const payload = Buffer.alloc(fields.reduce((total, [, kind]) => total + sizes[kind], 0))
  let at = 0
  for (const [key, kind] of fields) {
    const value = (values as Record<string, string | number>)[key]!
    if (typeof value === 'string') payload.write(value, at, sizes[kind], 'latin1')
    else if (kind === 'f32') payload.writeFloatLE(value, at)
    else if (kind === 'i32') payload.writeInt32LE(value, at)
    else payload.writeUIntLE(value, at, sizes[kind])
    at += sizes[kind]
  }
  // MAVLink 2 leaves out the zeros at the end, but always sends one byte.
  let length = payload.length
  while (length > 1 && payload[length - 1] === 0) length--
  const frame = Buffer.alloc(12 + length)
  frame.set([0xfd, length, 0, 0, sequence & 0xff, system, component])
  frame.writeUIntLE(id, 7, 3)
  payload.copy(frame, 10, 0, length)
  frame.writeUInt16LE(checksum(frame.subarray(1, 10 + length), extra), 10 + length)
  return frame
}

/** Finds the messages above in a byte stream. Everything else, and damaged frames, are skipped. */
export class Decoder {
  private pending: Buffer = Buffer.alloc(0)

  push(bytes: Buffer): Message[] {
    this.pending = Buffer.concat([this.pending, bytes])
    const found: Message[] = []
    let at = 0
    while (this.pending.length - at >= 12) {
      const frame = this.pending.subarray(at)
      const second = frame[0] === 0xfd
      if (!second && frame[0] !== 0xfe) { at++; continue }
      const header = second ? 10 : 6
      const end = header + frame[1]!
      const total = end + 2 + (second && frame[2]! & 1 ? 13 : 0)
      if (frame.length < total) break
      const known = byId.get(second ? frame.readUIntLE(7, 3) : frame[5]!)
      if (known && checksum(frame.subarray(1, end), known.extra) !== frame.readUInt16LE(end)) { at++; continue }
      at += total
      if (!known) continue
      const payload = Buffer.alloc(256)
      frame.copy(payload, 0, header, end)
      const fields: Record<string, string | number> = {}
      let offset = 0
      for (const [key, kind] of known.fields) {
        const size = sizes[kind]
        fields[key] = kind === 'c16' || kind === 'c50' ? payload.toString('latin1', offset, offset + size).split('\0')[0]!
          : kind === 'f32' ? payload.readFloatLE(offset) : kind === 'i32' ? payload.readInt32LE(offset) : payload.readUIntLE(offset, size)
        offset += size
      }
      found.push({ name: known.name, system: frame[second ? 5 : 3]!, component: frame[second ? 6 : 4]!, fields } as unknown as Message)
    }
    this.pending = Buffer.from(this.pending.subarray(at))
    return found
  }
}
