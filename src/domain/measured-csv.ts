import { ChannelSamples, MAX_LOG_CHANNELS, MAX_LOG_SAMPLES, MAX_MEASURED_BYTES, MeasuredLogError, type ChannelClass, type ParsedLog } from './measured-log'
import { telemetryChannels } from './telemetry-channels'

const units: Record<string, [string, number]> = {
  s: ['s', 1], ms: ['s', 1e-3], 'µs': ['s', 1e-6], us: ['s', 1e-6],
  m: ['m', 1], cm: ['m', 1e-2], mm: ['m', 1e-3], km: ['m', 1e3],
  'm/s': ['m/s', 1], 'km/h': ['m/s', 1 / 3.6], 'm/s²': ['m/s²', 1], 'm/s^2': ['m/s²', 1],
  rad: ['rad', 1], deg: ['rad', Math.PI / 180], '°': ['rad', Math.PI / 180],
  'rad/s': ['rad/s', 1], 'deg/s': ['rad/s', Math.PI / 180], 'rad/s²': ['rad/s²', 1],
  kg: ['kg', 1], g: ['kg', 1e-3], 'kg·m²': ['kg·m²', 1],
  V: ['V', 1], mV: ['V', 1e-3], A: ['A', 1], mA: ['A', 1e-3], C: ['C', 1], mAh: ['C', 3.6],
  Pa: ['Pa', 1], hPa: ['Pa', 100], N: ['N', 1], 'N·m': ['N·m', 1], W: ['W', 1], K: ['K', 1], '°C': ['°C', 1], '1': ['1', 1], '%': ['1', 0.01],
}
const catalogue = new Map([
  ...telemetryChannels(32, 'attitudeHold', true, true, true),
  ...telemetryChannels(32, 'flightLoop', true, true, true),
].map((channel) => [channel.name, channel]))
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const csvError = (column: string | number, row: number, reason: string): never => {
  throw new MeasuredLogError(`CSV column ${column}, row ${row}: ${reason}`)
}

function rowFields(line: string, row: number): string[] {
  const fields: string[] = []
  const field = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/gy
  for (let at = 0;;) {
    field.lastIndex = at
    const match = field.exec(line)
    if (!match) return csvError(fields.length + 1, row, 'malformed quoted field')
    fields.push(match[1] === undefined ? match[2]!.trim() : match[1].replaceAll('""', '"').trim())
    if (fields.length > MAX_LOG_CHANNELS + 1) csvError(fields.length, row, 'too many columns')
    if (!match[3]) return fields
    at = field.lastIndex
  }
}

export interface CsvImportOptions {
  requiredChannels?: readonly string[]
  /** Explicitly identify a Vinci export whose optional metadata and step column were omitted. */
  vinciExport?: boolean
}

/**
 * UTF-8, one record per line, optional BOM and leading # metadata, comma-separated.
 * Use time [s] (or ms/µs) and name [unit] for scalars, name [unit; frame] for vectors.
 * Quote fields containing commas. Empty channel cells are gaps. Vinci exports resolve
 * omitted frames and enumerated labels from the telemetry table.
 */
export function parseMeasuredCsv(bytes: Uint8Array, options: CsvImportOptions = {}): ParsedLog {
  if (bytes.byteLength > MAX_MEASURED_BYTES) csvError(1, 1, 'file exceeds its byte limit')
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return csvError(1, 1, 'invalid UTF-8') }
  const lines = /([^\r\n]*)(?:\r\n|\n|\r|$)/g
  let row = 0, headerRow = 0, timeIndex = -1, start: number | undefined
  let columns: { name: string; factor: number; timeUnit: string; series: ChannelSamples | null }[] = []
  let advertisedExport = false, vinci = false
  let sampleCount = 0
  const names = new Set<string>()
  const channelClass = (name: string, exported: boolean): ChannelClass => {
    if (/^(?:input\.|setpoint\.|actuator\.|motor\.\d+\.throttle$)/.test(name)) return 'command'
    return exported || name.startsWith('state.') || name === 'controller.hoverThrust' ? 'estimated' : 'measured'
  }
  for (const line of text.matchAll(lines)) {
    row++
    const value = line[1]!
    if (!value.trim()) continue
    if (!headerRow && value.startsWith('#')) {
      advertisedExport ||= value.startsWith('# Engine version: ')
      continue
    }
    const cells = rowFields(value, row)
    if (!headerRow) {
      headerRow = row
      vinci = options.vinciExport ?? (advertisedExport || cells.includes('step [1]'))
      columns = cells.map((cell, index) => {
        const header = /^([^[\]]+)\[([^;[\]]+)(?:;([^[\]]+))?\]$/.exec(cell)
        if (!header) return csvError(cell || index + 1, row, 'expected name [unit] or name [unit; frame]')
        const name = header[1]!.trim(), givenUnit = header[2]!.trim()
        if (!name) csvError(index + 1, row, 'missing name')
        if (!Object.hasOwn(units, givenUnit)) csvError(name, row, `unknown or missing unit "${givenUnit}"`)
        if (names.has(name)) csvError(name, row, 'duplicate name')
        names.add(name)
        const [unit, factor] = units[givenUnit]!
        const known = catalogue.get(name)
        const frame = header[3]?.trim() || (vinci ? known?.frame : undefined)
        if (name === 'time') {
          if (unit !== 's') csvError(name, row, 'expected a time unit')
          timeIndex = index
          return { name, factor, timeUnit: givenUnit, series: null }
        }
        if (/(?:[._][xyzw]|\[\d+\])$/i.test(name) && !frame) csvError(name, row, 'vector channel requires a frame')
        if (known && units[known.unit]?.[0] !== unit) csvError(name, row, `expected a unit compatible with ${known.unit}`)
        return { name, factor, timeUnit: givenUnit, series: new ChannelSamples({
          name, unit, frame: frame ?? known?.frame ?? 'Scalar', class: channelClass(name, vinci),
          source: { topic: 'CSV', field: name }, samples: [], gaps: [], resets: [],
        }) }
      })
      if (timeIndex === -1) csvError('time', row, 'missing time column')
      if (columns.length === 1) csvError('channels', row, 'missing required data channel')
      for (const name of options.requiredChannels ?? []) {
        if (name === 'time' || !names.has(name)) csvError(name, row, 'missing required data channel')
      }
      continue
    }
    if (cells.length !== columns.length) csvError(columns[cells.length]?.name ?? columns.length + 1, row, 'wrong number of cells')
    if ((sampleCount += columns.length - 1) > MAX_LOG_SAMPLES) csvError('channels', row, 'too many samples')
    const time = cells[timeIndex]!
    const raw = Number(time)
    if (!numeric.test(time) || !Number.isFinite(raw)) csvError('time', row, 'expected a finite numeric time')
    start ??= raw
    const timeS = (raw - start) * columns[timeIndex]!.factor
    if (!Number.isFinite(timeS)) csvError('time', row, 'time exceeds the numeric range')
    for (const [index, column] of columns.entries()) {
      if (!column.series) continue
      const cell = cells[index]!
      if (!cell) {
        column.series.add(timeS, NaN, 'Empty CSV cell')
        continue
      }
      const known = catalogue.get(column.name)
      const enumIndex = vinci && known?.kind === 'enum' ? known.values.indexOf(cell) : -1
      const converted = (enumIndex >= 0 ? enumIndex : numeric.test(cell) ? Number(cell) : NaN) * column.factor
      if (!Number.isFinite(converted)) csvError(column.name, row, 'expected a finite number')
      column.series.add(timeS, converted)
    }
  }
  if (start === undefined) return csvError('time', headerRow || 1, headerRow ? 'no data rows' : 'missing time column')
  const channels = columns.flatMap(({ series }) => series ? [series.finish()] : [])
  for (const name of options.requiredChannels ?? []) {
    if (!channels.find((channel) => channel.name === name)?.samples.length) csvError(name, headerRow, 'required channel has no samples')
  }
  return {
    sourceKind: 'csv', channels, clock: { startTimestamp: start, unit: columns[timeIndex]!.timeUnit },
    gaps: channels.flatMap(({ gaps }) => gaps), resets: channels.flatMap(({ resets }) => resets), diagnostics: [],
  }
}
