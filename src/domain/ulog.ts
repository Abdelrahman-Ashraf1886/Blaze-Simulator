import {
  BODY_FRAME, ChannelSamples, MAX_LOG_CHANNELS, MAX_LOG_SAMPLES, MAX_MEASURED_BYTES, MeasuredLogError,
  QUATERNION_FRAME, WORLD_FRAME, type ChannelClass, type ParsedLog, type TraceGap, type UlogWorld,
} from './measured-log'

const decoder = new TextDecoder('utf-8', { fatal: true })
const magic = [0x55, 0x4c, 0x6f, 0x67, 1, 0x12, 0x35]
const sync = [0x2f, 0x73, 0x13, 0x20, 0x25, 0x0c, 0xbb, 0x12]
const maxDefinitions = 2048
const maxFields = 512
const maxMessages = 2_000_000
const maxMetadataBytes = 4 * 1024 * 1024
const widths = {
  int8_t: 1, uint8_t: 1, bool: 1, char: 1, int16_t: 2, uint16_t: 2,
  int32_t: 4, uint32_t: 4, float: 4, int64_t: 8, uint64_t: 8, double: 8,
} as const
type Primitive = keyof typeof widths
const primitive = (type: string): type is Primitive => Object.hasOwn(widths, type)
const identifier = /^[A-Za-z_][A-Za-z_0-9]*$/
const malformed = (detail: string): never => { throw new MeasuredLogError(`Invalid ULog: ${detail}`) }

function text(bytes: Uint8Array): string {
  try { return decoder.decode(bytes) } catch { return malformed('invalid UTF-8') }
}

function scalar(view: DataView, offset: number, type: Primitive): number {
  switch (type) {
    case 'int8_t': return view.getInt8(offset)
    case 'bool': case 'char': case 'uint8_t': return view.getUint8(offset)
    case 'int16_t': return view.getInt16(offset, true)
    case 'uint16_t': return view.getUint16(offset, true)
    case 'int32_t': return view.getInt32(offset, true)
    case 'uint32_t': return view.getUint32(offset, true)
    case 'float': return view.getFloat32(offset, true)
    case 'double': return view.getFloat64(offset, true)
    case 'int64_t': return Number(view.getBigInt64(offset, true))
    case 'uint64_t': return Number(view.getBigUint64(offset, true))
  }
}

interface Field { name: string; type: string; count: number }
interface LayoutField extends Field { offset: number; stride: number; nested?: Layout }
interface Layout { fields: Map<string, LayoutField>; size: number; required: number }
type ReadField = (name: string, index?: number) => number | undefined
interface Subscription {
  topic: string
  instance: number
  layout: Layout
  counters: Map<string, number>
  lastTimestamp?: number
}

function field(declaration: string): Field {
  const match = /^([A-Za-z_]\w*)(?:\[([1-9]\d*)\])?\s+([A-Za-z_]\w*)$/.exec(declaration)
  if (!match) return malformed(`malformed field "${declaration.slice(0, 80)}"`)
  const count = Number(match[2] ?? 1)
  if (count > 65535) malformed('array exceeds its size limit')
  return { type: match[1]!, count, name: match[3]! }
}

function layoutOf(name: string, formats: Map<string, Field[]>, cache: Map<string, Layout>, active = new Set<string>()): Layout {
  const cached = cache.get(name)
  if (cached) return cached
  const definition = formats.get(name)
  if (!definition || active.has(name) || active.size >= 16) return malformed(`missing, recursive or over-nested format "${name}"`)
  active.add(name)
  const fields = new Map<string, LayoutField>()
  let size = 0, required = 0
  for (const f of definition) {
    if (fields.has(f.name)) malformed(`duplicate field "${name}.${f.name}"`)
    const nested = primitive(f.type) ? undefined : layoutOf(f.type, formats, cache, active)
    const stride = nested?.size ?? widths[f.type as Primitive]
    fields.set(f.name, { ...f, offset: size, stride, nested })
    size += stride * f.count
    if (!f.name.startsWith('_padding')) required = size
    if (size > 65533) malformed(`format "${name}" exceeds its size limit`)
  }
  active.delete(name)
  const layout = { fields, size, required }
  cache.set(name, layout)
  return layout
}

function fieldReader(view: DataView, layout: Layout, start: number, end: number): ReadField {
  return (name, index = 0) => {
    let offset = start
    let current = layout
    const path = name.split('.')
    for (const [i, key] of path.entries()) {
      const [part, nestedIndex] = key.split('[')
      const f = current.fields.get(part!)
      if (!f) return undefined
      const entry = i === path.length - 1 ? index : Number(nestedIndex?.slice(0, -1) ?? 0)
      if (entry >= f.count) return undefined
      offset += f.offset + entry * f.stride
      if (f.nested) current = f.nested
      else return i === path.length - 1 && offset + f.stride <= end ? scalar(view, offset, f.type as Primitive) : undefined
    }
  }
}

interface Mapping {
  name: string
  unit: string
  frame: string
  class: ChannelClass
  field: string
  value: number | undefined
  invalid?: string
  reset?: string
  worldConvention?: UlogWorld
}

function mapTopic(topic: string, read: ReadField, world: UlogWorld, emit: (mapping: Mapping) => void) {
  let kind: ChannelClass = 'estimated'
  const add = (name: string, unit: string, frame: string, field: string, value = read(field), invalid?: string, reset?: string) => {
    const worldConvention = frame === WORLD_FRAME || frame === QUATERNION_FRAME || name === 'state.heading' ? world : undefined
    if (value !== undefined) emit({ name, unit, frame, class: kind, field, value, invalid, reset, worldConvention })
  }
  const invalid = (flag: string) => read(flag) === 0 ? `Invalid PX4 flag: ${flag}` : undefined
  // Inverse of simulation-engine/engine-host/src/autopilot.rs (Alamein ENU or change_axes),
  // using the Z-up world and FLU/body-to-world XYZW convention in src/features/flight/frame.ts.
  const enu = world === 'enu'
  const axes = ['x', 'y', 'z']
  const worldVector = (name: string, unit: string, ned: string[], flags: string[], resets: string[] = [], invalidAll?: string) => {
    const order = enu ? [1, 0, 2] : [0, 1, 2]
    for (const [i, axis] of axes.entries()) {
      const field = ned[order[i]!]!, value = read(field)
      if (value !== undefined) add(`${name}.${axis}`, unit, WORLD_FRAME, field, value * (i === 2 || (!enu && i === 1) ? -1 : 1), invalidAll ?? invalid(flags[i] ?? ''), resets[i])
    }
  }
  const bodyVector = (name: string, unit: string, field: string) => {
    for (const [i, axis] of axes.entries()) {
      const value = read(field, i)
      if (value !== undefined) add(`${name}.${axis}`, unit, BODY_FRAME, `${field}[${i}]`, i === 0 ? value : -value)
    }
  }
  switch (topic) {
    case 'vehicle_local_position': {
      worldVector('state.position', 'm', ['x', 'y', 'z'], ['xy_valid', 'xy_valid', 'z_valid'], ['xy', 'xy', 'z'])
      worldVector('state.velocity', 'm/s', ['vx', 'vy', 'vz'], ['v_xy_valid', 'v_xy_valid', 'v_z_valid'], ['vxy', 'vxy', 'vz'])
      const heading = read('heading')
      if (heading !== undefined) {
        const angle = (enu ? Math.PI / 2 : 0) - heading
        add('state.heading', 'rad', 'From world +X toward +Y', 'heading', Math.atan2(Math.sin(angle), Math.cos(angle)), invalid('heading_good_for_control'), 'heading')
      }
      break
    }
    case 'vehicle_attitude': {
      const q = [0, 1, 2, 3].map((i) => read('q', i))
      if (q.some((value) => value === undefined)) break
      const [w, x, y, z] = q as [number, number, number, number]
      const h = Math.SQRT1_2
      const converted = enu ? [(x + y) * h, (x - y) * h, (w - z) * h, (w + z) * h] : [x, -y, -z, w]
      for (const [i, axis] of [...axes, 'w'].entries()) {
        add(`state.quaternion.${axis}`, '1', QUATERNION_FRAME, 'q[0..3]', converted[i], undefined, 'quat')
      }
      break
    }
    case 'vehicle_angular_velocity':
      bodyVector('state.bodyRates', 'rad/s', 'xyz')
      break
    case 'sensor_combined':
      kind = 'measured'
      bodyVector('sensor.gyro', 'rad/s', 'gyro_rad')
      bodyVector('sensor.accelerometer', 'm/s²', 'accelerometer_m_s2')
      break
    case 'sensor_gps': case 'vehicle_gps_position': {
      kind = 'measured'
      const fix = read('fix_type')
      const badFix = fix !== undefined && fix < 3 ? 'PX4 GPS has no 3D fix' : undefined
      for (const [suffix, modern, legacy, unit, scale] of [
        ['latitude', 'latitude_deg', 'lat', 'rad', 1e-7],
        ['longitude', 'longitude_deg', 'lon', 'rad', 1e-7],
        ['altitude', 'altitude_msl_m', 'alt', 'm', 1e-3],
      ] as const) {
        const value = read(modern)
        const raw = value ?? read(legacy)
        if (raw !== undefined) add(`sensor.gps.${suffix}`, unit, suffix === 'altitude' ? 'Mean sea level' : 'WGS84', value === undefined ? legacy : modern,
          raw * (value === undefined ? scale : 1) * (unit === 'rad' ? Math.PI / 180 : 1), badFix)
      }
      worldVector('sensor.gps.velocity', 'm/s', ['vel_n_m_s', 'vel_e_m_s', 'vel_d_m_s'], [], [], badFix ?? invalid('vel_ned_valid'))
      break
    }
    case 'battery_status': {
      kind = 'measured'
      const absent = invalid('connected')
      add('pack.voltage', 'V', 'Held throttle', 'voltage_v', read('voltage_v'), absent)
      const current = read('current_a')
      add('pack.current', 'A', 'Held throttle', 'current_a', current, absent ?? (current === -1 ? 'PX4 current unavailable' : undefined))
      const mah = read('discharged_mah')
      if (mah !== undefined) add('pack.chargeUsed', 'C', 'Integrated from run start', 'discharged_mah', mah * 3.6, absent ?? (mah < 0 ? 'PX4 charge unavailable' : undefined))
      break
    }
    case 'actuator_outputs': case 'actuator_motors': {
      kind = 'command'
      const motors = topic === 'actuator_motors'
      const field = motors ? 'control' : 'output'
      const count = motors ? 32 : Math.min(32, read('noutputs') ?? 0)
      for (let i = 0; i < count; i++) {
        const value = read(field, i)
        if (value === undefined) break
        // Raw PX4 output-driver values have no guaranteed unit or motor mapping.
        add(motors ? `actuator.motor.${i}` : `actuator.output.${i}`, motors ? '1' : 'unknown', motors ? 'PX4 motor function order' : 'PX4 output order', `${field}[${i}]`, value)
      }
      break
    }
  }
}

function metadata(body: Uint8Array, prefix: number) {
  const length = body[prefix] ?? 0
  const offset = prefix + 1 + length
  if (!length || offset > body.length) malformed('malformed information/parameter key')
  const key = text(body.subarray(prefix + 1, offset))
  const { type, count, name } = field(key)
  if (!primitive(type) || count * widths[type] !== body.length - offset) return malformed(`invalid value size for "${name}"`)
  return { type, count, name, key, bytes: body.subarray(offset) }
}

export function parseUlog(bytes: Uint8Array, world: UlogWorld = 'enu'): { log: ParsedLog; initialParameters: Record<string, string> } {
  if (bytes.length > MAX_MEASURED_BYTES) malformed('file exceeds its size limit')
  if (bytes.length < 16 || !magic.every((value, i) => bytes[i] === value)) malformed('missing file signature or truncated header')
  if (bytes[7] !== 1) malformed('unsupported file version')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!Number.isSafeInteger(scalar(view, 8, 'uint64_t'))) malformed('header timestamp exceeds safe range')

  const formats = new Map<string, Field[]>()
  const layouts = new Map<string, Layout>()
  const subscriptions = new Map<number, Subscription>()
  const channels = new Map<string, ChannelSamples>()
  const dropouts: TraceGap[] = []
  const diagnostics: string[] = []
  const firmware: Record<string, string | number> = {}
  const initialParameters: Record<string, string> = Object.create(null) as Record<string, string>
  const appended: number[] = []
  const multipleInfo = new Set<string>()
  let firstTimestamp: number | undefined
  let lastTimestamp: number | undefined
  let sampleCount = 0, messages = 0, metadataBytes = 0, definitions = 0, flagsSeen = false
  let section = 0, haveData = false
  for (let pos = 16; pos < bytes.length;) {
    if (++messages > maxMessages) malformed('too many messages')
    const end = appended[section] ?? bytes.length
    if (pos === end) {
      section++
      continue
    }
    const length = pos + 3 <= end ? view.getUint16(pos, true) : -1
    if (length < 0 || pos + 3 + length > end) {
      if (end === bytes.length || end === appended[0]) {
        diagnostics.push(`Truncated ULog ${end === bytes.length ? 'tail' : 'message before appended data'} at byte ${pos}`)
        pos = end
        continue
      }
      malformed('appended data boundary splits a message')
    }
    const start = pos + 3
    const type = String.fromCharCode(bytes[pos + 2]!)
    pos = start + length
    const body = bytes.subarray(start, pos)
    if ('FIMPQ'.includes(type)) {
      metadataBytes += length
      if (metadataBytes > maxMetadataBytes) malformed('metadata exceeds its byte limit')
    }
    switch (type) {
      case 'B': {
        if (flagsSeen || messages !== 1 || length < 40 || length > 40 + 1024) malformed('invalid flag bits message')
        flagsSeen = true
        if ((body[8]! & ~1) || body.subarray(9, 16).some(Boolean)) malformed('unsupported incompatibility flags')
        let previous = pos - 1
        for (let i = 16; i < 40; i += 8) {
          const offset = scalar(view, start + i, 'uint64_t')
          if (!offset) continue
          if (!(body[8]! & 1) || offset <= previous) malformed('invalid appended data offset')
          if (offset < bytes.length) appended.push(offset)
          else diagnostics.push(`Truncated appended ULog data at byte ${offset}`)
          previous = offset
        }
        break
      }
      case 'F': {
        const format = text(body)
        const colon = format.indexOf(':')
        const name = format.slice(0, colon)
        if (!identifier.test(name) || formats.has(name) || ++definitions > maxDefinitions) malformed('invalid or duplicate format name, or too many formats')
        const fields = format.slice(colon + 1).split(';')
        if (fields.at(-1) === '') fields.pop()
        if (colon < 0 || !fields.length || fields.length > maxFields) malformed(`invalid field count for "${name}"`)
        formats.set(name, fields.map(field))
        break
      }
      case 'I': case 'M': case 'P': case 'Q': {
        if (type === 'M' && body[0] !== 0 && body[0] !== 1) malformed('invalid multiple-info continuation flag')
        if (type === 'Q' && !body[0]) malformed('invalid parameter default flags')
        const entry = metadata(body, type === 'M' || type === 'Q' ? 1 : 0)
        if (type === 'M') {
          if (body[0] && !multipleInfo.has(entry.name)) malformed('multiple-info continuation has no first part')
          multipleInfo.add(entry.name)
        }
        if (type === 'P' && !haveData) initialParameters[entry.key] = Array.from(entry.bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
        if (type === 'I' && /^(ver_sw|ver_sw_release|ver_vendor_sw_release|ver_sw_branch|ver_hw)$/.test(entry.name)) {
          if (entry.type === 'char') firmware[entry.name] = text(entry.bytes).replace(/\0+$/, '')
          else if (entry.count === 1) firmware[entry.name] = scalar(view, pos - entry.bytes.length, entry.type as Primitive)
        }
        break
      }
      case 'A': {
        if (length < 4) malformed('short subscription')
        const instance = body[0]!
        const id = view.getUint16(start + 1, true)
        const topic = text(body.subarray(3))
        if (subscriptions.has(id) || subscriptions.size >= maxDefinitions) malformed('duplicate subscription ID or too many subscriptions')
        const layout = layoutOf(topic, formats, layouts)
        const timestamp = layout.fields.get('timestamp')
        if (timestamp?.type !== 'uint64_t' || timestamp.count !== 1) malformed(`invalid timestamp field for "${topic}"`)
        subscriptions.set(id, { topic, instance, layout, counters: new Map() })
        break
      }
      case 'R':
        if (length !== 2 || !subscriptions.delete(view.getUint16(start, true))) malformed('invalid subscription removal')
        break
      case 'D': {
        if (length < 2) malformed('short data message')
        const subscription = subscriptions.get(view.getUint16(start, true))
        if (!subscription) return malformed('data references an unknown subscription')
        const { layout, topic, instance, counters } = subscription
        if (length - 2 < layout.required || length - 2 > layout.size) malformed(`wrong data length for "${topic}"`)
        const read = fieldReader(view, layout, start + 2, pos)
        const timestamp = read('timestamp')
        if (timestamp === undefined || !Number.isSafeInteger(timestamp)) return malformed('invalid sample timestamp')
        haveData = true
        firstTimestamp ??= timestamp
        // Interleaved publications can arrive out of timestamp order across topics.
        if (subscription.lastTimestamp !== undefined && timestamp < subscription.lastTimestamp) {
          counters.clear()
          lastTimestamp = timestamp
        } else lastTimestamp = Math.max(timestamp, lastTimestamp ?? timestamp)
        subscription.lastTimestamp = timestamp
        const timeS = (timestamp - firstTimestamp) / 1_000_000
        const changed = new Map<string, string>()
        for (const key of ['xy', 'z', 'vxy', 'vz', 'heading', 'quat']) {
          const value = read(`${key}_reset_counter`)
          if (value === undefined) continue
          const before = counters.get(key)
          if (before !== undefined && before !== value) changed.set(key, `${topic}.${key}_reset_counter ${before} → ${value}`)
          counters.set(key, value)
        }
        mapTopic(topic, read, world, (mapped) => {
          if (++sampleCount > MAX_LOG_SAMPLES) malformed('too many channel samples')
          const name = instance === 0 ? mapped.name : `${mapped.name}@${instance}`
          let channel = channels.get(name)
          if (channel && channel.channel.source.topic !== topic) {
            const alternate = `${name}@${topic}`
            channel = channels.get(alternate)
            if (!channel) channel = makeChannel(alternate)
          } else if (!channel) channel = makeChannel(name)
          function makeChannel(key: string) {
            if (channels.size >= MAX_LOG_CHANNELS) malformed('too many channels')
            const created = new ChannelSamples({
              name: key, quantity: mapped.name, unit: mapped.unit, frame: mapped.frame, class: mapped.class, worldConvention: mapped.worldConvention,
              source: { topic, instance, field: mapped.field }, samples: [], gaps: [], resets: [],
            })
            channels.set(key, created)
            return created
          }
          channel.add(timeS, mapped.value!, mapped.invalid)
          const reset = mapped.reset && changed.get(mapped.reset)
          if (reset) channel.reset(timeS, reset)
        })
        break
      }
      case 'L': case 'C':
        if (length < (type === 'L' ? 9 : 11)) malformed('short logged string')
        break
      case 'S':
        if (length !== sync.length || !sync.every((value, i) => body[i] === value)) malformed('invalid sync sequence')
        break
      case 'O': {
        if (length !== 2) malformed('invalid dropout message')
        if (firstTimestamp === undefined || lastTimestamp === undefined) {
          if (diagnostics.length < 100) diagnostics.push('Dropout before the first timestamped sample')
          break
        }
        const fromS = (lastTimestamp - firstTimestamp) / 1_000_000
        const gap = { fromS, toS: fromS + view.getUint16(start, true) / 1000, reason: 'PX4 logger dropout' }
        if (dropouts.length >= MAX_LOG_SAMPLES / MAX_LOG_CHANNELS) malformed('too many dropout messages')
        dropouts.push(gap)
        for (const channel of channels.values()) channel.dropout(gap)
        break
      }
      default:
        if (diagnostics.length < 100) diagnostics.push(`Skipped ULog message type 0x${type.charCodeAt(0).toString(16)} at byte ${start - 3}`)
    }
  }
  for (const name of formats.keys()) layoutOf(name, formats, layouts)
  if (firstTimestamp === undefined || !channels.size) malformed('no supported timestamped channels')
  const result = [...channels.values()].map((channel) => channel.finish())
  return { log: {
    sourceKind: 'ulog', clock: { startTimestamp: firstTimestamp!, unit: 'µs' },
    channels: result, gaps: [...dropouts, ...result.flatMap(({ gaps }) => gaps.filter(({ reason }) => reason !== 'PX4 logger dropout'))],
    resets: result.flatMap(({ resets }) => resets), diagnostics, firmware,
  }, initialParameters }
}
