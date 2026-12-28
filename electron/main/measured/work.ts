import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { extname } from 'node:path'
import { canonical } from '../../../src/domain/canonical-json'
import { parseMeasuredCsv } from '../../../src/domain/measured-csv'
import { ChannelSamples, MAX_LOG_SAMPLES, MAX_MEASURED_BYTES, type MeasuredChannel, type MeasuredLog } from '../../../src/domain/measured-log'
import { compareTraces } from '../../../src/domain/trace-compare'
import { parseUlog } from '../../../src/domain/ulog'
import type { MeasuredCompareInput, MeasuredImportOptions, MeasuredSampleQuery, MeasuredSummary, StoredMeasuredLog } from '../../ipc/contract'
import { MAX_REPLAY_POINTS } from '../../ipc/measured'
import { readBoundedFileSync } from '../assets/bounded-file'
import { sampleTimeS, RecordingReader } from '../telemetry/reader'
import { NotFoundError, ValidationError } from '../db/repositories'
import { comparablePairs, needsRecordingWorld, recordingWorld } from '../../../src/domain/measured-pairs'
import { extremaBuckets } from './extrema'

type Entry = Pick<StoredMeasuredLog, 'sha256' | 'bytes' | 'filename' | 'options'>
type Stored = { path: string; entry: Entry }
export type MeasuredWork =
  | { kind: 'measuredImport'; filename: string; options: MeasuredImportOptions; path?: string; expected?: Entry }
  | ({ kind: 'measuredVerify' } & Stored)
  | ({ kind: 'measuredSamples'; query: MeasuredSampleQuery } & Stored)
  | ({ kind: 'measuredCompare'; input: MeasuredCompareInput; projectId: string; recordingPath: string; offset: number } & Stored)

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const view = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)

function parse(bytes: Buffer, name: string, options: MeasuredImportOptions, digest = sha256(bytes)): MeasuredLog {
  if (extname(name).toLowerCase() === '.csv') return { ...parseMeasuredCsv(bytes, options), sha256: digest }
  if (extname(name).toLowerCase() !== '.ulg') throw new ValidationError('Choose a .ulg or .csv log.')
  const { log, initialParameters } = parseUlog(bytes, options.ulogWorld)
  for (const required of options.requiredChannels ?? []) {
    if (!log.channels.some(({ name, samples }) => name === required && samples.length)) throw new ValidationError(`Missing required ULog channel: ${required}`)
  }
  return { ...log, sha256: digest, initialParametersSha256: sha256(canonical(initialParameters)) }
}

function summarize(log: MeasuredLog): MeasuredSummary {
  const { sourceKind, clock, diagnostics, firmware, initialParametersSha256 } = log
  return {
    sourceKind, clock, diagnostics, firmware, initialParametersSha256,
    channels: log.channels.map(({ samples, gaps, resets, ...channel }) => ({
      ...channel, samples: samples.length, gaps: gaps.length, resets: resets.length,
    })),
  }
}


// The worker owns these objects, so channel switches only send downsampled data back.
const cacheLimit = 64 * 1024 * 1024
const parsed = new Map<string, { log: MeasuredLog; cost: number }>()
const verified = new Map<string, { stamp: string; digest: string }>()
let cachedBytes = 0

function cached(bytes: Buffer | undefined, name: string, options: MeasuredImportOptions, digest: string): MeasuredLog {
  const key = canonical([digest, extname(name).toLowerCase(), options])
  const hit = parsed.get(key)
  if (hit) {
    parsed.delete(key)
    parsed.set(key, hit)
    return hit.log
  }
  const log = parse(bytes!, name, options, digest)
  // Conservative heap estimate for object samples, discontinuities and channel metadata.
  const cost = bytes!.length + log.channels.reduce((total, channel) =>
    total + 1024 + channel.samples.length * 96 + (channel.gaps.length + channel.resets.length) * 256, 0)
  if (cost <= cacheLimit) {
    while (cachedBytes + cost > cacheLimit) {
      const oldest = parsed.keys().next().value!
      cachedBytes -= parsed.get(oldest)!.cost
      parsed.delete(oldest)
    }
    parsed.set(key, { log, cost })
    cachedBytes += cost
  }
  return log
}

function stored({ entry, path }: Stored, returnBytes = false) {
  try {
    const stat = lstatSync(path, { bigint: true })
    if (!stat.isFile()) throw new ValidationError('The flight log is not a regular file.')
    const stamp = [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino, stat.dev, stat.birthtimeNs].join(':')
    const key = canonical([entry.sha256, extname(entry.filename).toLowerCase(), entry.options])
    const previous = verified.get(path)
    verified.delete(path)
    if (stat.size !== BigInt(entry.bytes)) throw new ValidationError('The flight log file has changed.')
    const settled = BigInt(Date.now()) - stat.mtimeMs > 100n && BigInt(Date.now()) - stat.ctimeMs > 100n
    if (!returnBytes && settled && previous?.stamp === stamp && previous.digest === entry.sha256 && parsed.has(key)) {
      verified.set(path, previous)
      return { log: cached(undefined, entry.filename, entry.options, entry.sha256) }
    }
    const bytes = readBoundedFileSync(path, MAX_MEASURED_BYTES)
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) throw new ValidationError('The flight log file has changed.')
    if (settled) {
      verified.set(path, { stamp, digest: entry.sha256 })
      if (verified.size > 128) verified.delete(verified.keys().next().value!)
    }
    return returnBytes ? { bytes } : { log: cached(bytes, entry.filename, entry.options, entry.sha256) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError('The flight log file is missing.')
    throw error
  }
}

function samples(channel: MeasuredChannel, { fromS = -Infinity, toS = Infinity, maxPoints }: MeasuredSampleQuery): MeasuredChannel {
  if (fromS > toS) throw new ValidationError('Inverted flight log time range.')
  const points = channel.samples.filter(({ timeS }) => fromS <= timeS && timeS <= toS)
  const resets = channel.resets.filter(({ timeS }) => fromS <= timeS && timeS <= toS)
  const gaps = channel.gaps.filter((gap) => gap.toS >= fromS && gap.fromS <= toS)
  if (gaps.length + resets.length > MAX_REPLAY_POINTS || (maxPoints === undefined && points.length > MAX_REPLAY_POINTS)) {
    throw new ValidationError('Select a smaller time range or specify a point budget.')
  }
  return { ...channel, samples: extremaBuckets(points, maxPoints ?? MAX_REPLAY_POINTS, [(point) => point.value]), resets, gaps }
}

async function compare(work: Extract<MeasuredWork, { kind: 'measuredCompare' }>) {
  const { input, offset } = work
  const reader = new RecordingReader(work.recordingPath, { id: input.runId, projectId: work.projectId })
  const { header, sampleCount, integrityError } = await reader.summary()
  if (!header || integrityError) throw new ValidationError(integrityError ?? 'Recording header is incomplete.')
  const world = recordingWorld(header) ?? input.recordingWorld
  let measured = channelFrom(work, input.channel)
  if (needsRecordingWorld(measured) && !world) throw new ValidationError('Choose which directions the simulated run uses for X and Y.')
  if (needsRecordingWorld(measured) && world && measured.worldConvention !== world) {
    const entry = { ...work.entry, options: { ...work.entry.options, ulogWorld: world } }
    measured = channelFrom({ ...work, entry }, input.channel)
  }
  const pair = comparablePairs([measured], header).find(({ recording }) => recording.name === input.recordingChannel)
  if (!pair) throw new ValidationError('These quantities cannot be compared. Check their units and world axes.')
  const channel = pair.recording
  if (sampleCount > MAX_LOG_SAMPLES) throw new ValidationError('Recording exceeds the comparison sample limit.')
  const builder = new ChannelSamples({
    name: channel.name, unit: channel.unit, frame: measured.frame, class: 'estimated',
    worldConvention: measured.worldConvention, source: { topic: 'recording', field: channel.name },
    samples: [], gaps: [], resets: [],
  })
  let index = 0
  for await (const [value] of reader.sampleValues(channel.name)) builder.add(sampleTimeS(header, index++), value ?? NaN)
  const result = compareTraces(builder.finish(), measured, offset)
  const maxPoints = input.maxPoints ?? MAX_REPLAY_POINTS
  if (result.series.length > maxPoints || result.excluded.length > MAX_REPLAY_POINTS) throw new ValidationError('Comparison has too many discontinuities for the point budget.')
  const free = maxPoints - result.series.length
  return { ...result, series: result.series.map((series) => extremaBuckets(
    series, 1 + Math.floor(free * series.length / result.comparedSamples),
    [(point) => point.measured, (point) => point.simulated],
    ({ simulated, measured: value }) => {
      const error = simulated - value
      return Math.abs(measured.unit === 'rad' ? Math.atan2(Math.sin(error), Math.cos(error)) : error)
    },
  )) }
}

export async function measuredWork(work: MeasuredWork, inputBytes: Uint8Array) {
  if (work.kind === 'measuredImport') {
    const bytes = work.path ? readBoundedFileSync(work.path, MAX_MEASURED_BYTES) : view(inputBytes)
    const digest = sha256(bytes)
    if (work.expected && (work.expected.sha256 !== digest || work.expected.bytes !== bytes.length)) {
      throw new ValidationError('A flight log in the snapshot has changed.')
    }
    return { digest, summary: summarize(cached(bytes, work.filename, work.options, digest)), bytes }
  }
  if (work.kind === 'measuredVerify') return { bytes: stored(work, true).bytes! }
  if (work.kind === 'measuredSamples') return { channel: samples(channelFrom(work, work.query.channel), work.query) }
  try {
    return { comparison: await compare(work) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError('The recording file is missing.')
    throw error
  }
}

function channelFrom(work: Stored, name: string): MeasuredChannel {
  const channel = stored(work).log!.channels.find((entry) => entry.name === name)
  if (!channel) throw new NotFoundError('Flight log channel not found.')
  return channel
}
