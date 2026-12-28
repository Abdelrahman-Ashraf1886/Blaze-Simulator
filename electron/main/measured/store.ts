import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { z } from 'zod'
import { canonicalAircraft } from '../../../src/domain/aircraft-identity'
import { canonical } from '../../../src/domain/canonical-json'
import { parseMeasuredCsv } from '../../../src/domain/measured-csv'
import {
  ChannelSamples, MAX_LOG_SAMPLES, MAX_MEASURED_BYTES, type MeasuredChannel, type MeasuredLog,
} from '../../../src/domain/measured-log'
import { telemetryChannels } from '../../../src/domain/telemetry-channels'
import { compareTraces, type TraceComparison } from '../../../src/domain/trace-compare'
import { parseUlog } from '../../../src/domain/ulog'
import { aircraftIdentitySchema } from '../../ipc/aircraft-identity'
import type {
  AircraftConfiguration, AircraftConfigurationKey, CaptureAircraftInput, ImportMeasuredInput, MeasuredCompareInput,
  MeasuredImportOptions, MeasuredSampleQuery, MeasuredSummary, StoredMeasuredLog,
} from '../../ipc/contract'
import { MAX_REPLAY_POINTS, measuredOptionsSchema } from '../../ipc/measured'
import { createProjectSchema } from '../../ipc/schemas'
import { readBoundedFile, readBoundedFileSync } from '../assets/bounded-file'
import { MIGRATIONS, schemaVersion, type Db } from '../db/database'
import { removeUnreferencedMeasuredFiles } from '../db/measured-files'
import { ConflictError, NotFoundError, ValidationError, type Repositories } from '../db/repositories'
import { checked, parseJson, readProjectFile, sha256, sha256Schema, SNAPSHOT_FILE, writeProjectFile, type EntrySource, type ProjectVersions } from '../projects/container'
import { sampleTimeS } from '../telemetry/reader'
import type { RecordingStore } from '../telemetry/store'
import { captureContent } from './capture'

export const SNAPSHOT_EXTENSION = 'vincisnapshot'
const maxSnapshotBytes = 4 * MAX_MEASURED_BYTES
const maxSnapshotLogs = 512
const draftName = /^\.measured-[a-f0-9-]{36}\.tmp$/
const date = z.iso.datetime({ offset: true })
const filename = z.string().min(1).max(255).refine((name) => !/[\\/]/.test(name) && /\.(ulg|csv)$/i.test(name), 'Expected a ULog or CSV file name')
const snapshotLog = z.strictObject({
  filename, sha256: sha256Schema, bytes: z.int().positive().max(MAX_MEASURED_BYTES),
  clockOffsetS: z.number(), options: measuredOptionsSchema, createdAt: date,
})
const snapshotSchema = z.strictObject({
  version: z.literal(1), appVersion: z.string().min(1), engineVersion: z.string().min(1), schemaVersion: z.int().min(17).max(MIGRATIONS.length),
  project: createProjectSchema.strict(),
  configuration: z.strictObject({
    identityId: sha256Schema, canonicalJson: z.string().min(1), name: z.string().min(1).max(200),
    reason: z.string().min(1).max(1000), createdAt: date,
  }),
  logs: z.array(snapshotLog).max(maxSnapshotLogs),
})
type SnapshotLog = z.infer<typeof snapshotLog>

const catalogue = new Map([...telemetryChannels(32, 'attitudeHold', true, true, true),
  ...telemetryChannels(32, 'flightLoop', true, true, true)].map((channel) => [channel.name, channel]))
const configSelect = `SELECT project_id AS projectId, identity_id AS identityId, canonical_json AS canonicalJson,
  name, reason, created_at AS createdAt, read_only AS readOnly FROM aircraft_configurations`
const logSelect = `SELECT l.id, l.project_id AS projectId, l.identity_id AS identityId, l.filename, l.sha256, l.bytes,
  l.clock_offset_s AS clockOffsetS, l.options_json AS options, l.summary_json AS summary,
  l.created_at AS createdAt, c.read_only AS readOnly FROM measured_logs l
  JOIN aircraft_configurations c USING(project_id, identity_id)`
type LogRow = Omit<StoredMeasuredLog, 'summary' | 'options'> & { summary: string; options: string }
const configRow = (row: AircraftConfiguration) => ({ ...row, readOnly: Boolean(row.readOnly) })
const logRow = (row: LogRow): StoredMeasuredLog => ({
  ...row, readOnly: Boolean(row.readOnly), options: JSON.parse(row.options), summary: JSON.parse(row.summary),
})
const entryName = (digest: string) => `measured/${digest}`
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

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

function decimate<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items
  if (limit <= 1) return items.slice(0, limit)
  return Array.from({ length: limit }, (_, i) => items[Math.round(i * (items.length - 1) / (limit - 1))]!)
}

export class MeasuredStore {
  constructor(
    private readonly connection: () => Db, private readonly repos: Repositories, private readonly dir: string,
    private readonly versions: () => ProjectVersions, private readonly recordings?: RecordingStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private writable(db = this.connection()): Db {
    if (!db.open || db !== this.connection()) throw new ConflictError('The database changed. Retry the operation.')
    if (db.readonly) throw new ValidationError('Data recovery mode is read-only.')
    return db
  }

  private configuration({ projectId, identityId }: AircraftConfigurationKey): AircraftConfiguration {
    const row = this.connection().prepare(`${configSelect} WHERE project_id = ? AND identity_id = ?`).get(projectId, identityId) as AircraftConfiguration | undefined
    if (!row) throw new NotFoundError('Aircraft configuration not found.')
    return configRow(row)
  }

  configurations(projectId: string): AircraftConfiguration[] {
    this.repos.projects.get(projectId)
    return (this.connection().prepare(`${configSelect} WHERE project_id = ? ORDER BY created_at DESC, identity_id`).all(projectId) as AircraftConfiguration[]).map(configRow)
  }

  private insertConfiguration(db: Db, config: AircraftConfiguration): void {
    db.prepare(`INSERT INTO aircraft_configurations (project_id, identity_id, canonical_json, name, reason, created_at, read_only)
      VALUES (@projectId, @identityId, @canonicalJson, @name, @reason, @createdAt, @readOnly)`).run({ ...config, readOnly: Number(config.readOnly) })
  }

  capture(input: CaptureAircraftInput): AircraftConfiguration {
    const db = this.writable()
    return db.transaction(() => {
      if (this.configurations(input.projectId).some(({ readOnly }) => readOnly)) throw new ConflictError('Snapshot configurations are read-only.')
      const canonicalJson = canonicalAircraft(checked(aircraftIdentitySchema, captureContent(this.repos, input), 'Aircraft identity'))
      const identityId = sha256(canonicalJson)
      const key = { projectId: input.projectId, identityId }
      const existing = db.prepare(`${configSelect} WHERE project_id = ? AND identity_id = ?`).get(key.projectId, key.identityId) as AircraftConfiguration | undefined
      if (existing) return configRow(existing)
      const name = input.name ?? this.repos.projects.get(input.projectId).name
      const config = { ...key, canonicalJson, name, reason: input.reason, createdAt: this.now().toISOString(), readOnly: false }
      this.insertConfiguration(db, config)
      return config
    }).immediate()
  }

  private get(id: string): StoredMeasuredLog {
    const row = this.connection().prepare(`${logSelect} WHERE l.id = ?`).get(id) as LogRow | undefined
    if (!row) throw new NotFoundError('Measured log not found.')
    return logRow(row)
  }

  logs(projectId: string): StoredMeasuredLog[] {
    this.repos.projects.get(projectId)
    return (this.connection().prepare(`${logSelect} WHERE l.project_id = ? ORDER BY l.created_at DESC, l.id`).all(projectId) as LogRow[]).map(logRow)
  }

  private path(digest: string): string {
    return join(this.dir, checked(sha256Schema, digest, 'Measured log digest'))
  }

  private verifiedBytes(log: Pick<StoredMeasuredLog, 'sha256' | 'bytes'>): Buffer {
    try {
      const path = this.path(log.sha256)
      if (!lstatSync(path).isFile()) throw new ValidationError('Measured log path is not a regular file.')
      const bytes = readBoundedFileSync(path, MAX_MEASURED_BYTES)
      if (bytes.length !== log.bytes || sha256(bytes) !== log.sha256) throw new ValidationError(`Measured log SHA-256 mismatch: ${log.sha256}`)
      return bytes
    } catch (error) {
      if (missing(error)) throw new NotFoundError(`Measured log file missing: ${log.sha256}`)
      throw error
    }
  }

  private publish(log: SnapshotLog, bytes: Buffer, created: Set<string>): void {
    const target = this.path(log.sha256)
    if (existsSync(target)) {
      this.verifiedBytes(log)
      return
    }
    mkdirSync(this.dir, { recursive: true })
    const draft = join(this.dir, `.measured-${randomUUID()}.tmp`)
    try {
      writeFileSync(draft, bytes, { flag: 'wx', flush: true })
      linkSync(draft, target)
      created.add(log.sha256)
    } finally {
      rmSync(draft, { force: true })
    }
  }

  private insertLog(db: Db, key: AircraftConfigurationKey, row: SnapshotLog, summary: MeasuredSummary): StoredMeasuredLog {
    const id = randomUUID()
    db.prepare(`INSERT INTO measured_logs (id, project_id, identity_id, filename, sha256, bytes, clock_offset_s, options_json, summary_json, created_at)
      VALUES (@id, @projectId, @identityId, @filename, @sha256, @bytes, @clockOffsetS, @options, @summary, @createdAt)`)
      .run({ ...row, ...key, id, options: JSON.stringify(row.options), summary: JSON.stringify(summary) })
    return this.get(id)
  }

  private publishTransaction<T>(db: Db, work: (created: Set<string>) => T): T {
    const created = new Set<string>()
    try {
      return db.transaction(() => work(created)).immediate()
    } catch (error) {
      removeUnreferencedMeasuredFiles(db, this.dir, created)
      throw error
    }
  }

  async importLog(input: ImportMeasuredInput, path: string): Promise<StoredMeasuredLog> {
    const db = this.writable()
    const name = checked(filename, basename(path), 'Measured log filename')
    const bytes = await readBoundedFile(path, MAX_MEASURED_BYTES)
    const options = input.options ?? {}
    const log = parse(bytes, name, options)
    const row = { filename: name, sha256: log.sha256, bytes: bytes.length, clockOffsetS: input.clockOffsetS, options, createdAt: this.now().toISOString() }
    this.writable(db)
    return this.publishTransaction(db, (created) => {
      if (this.configuration(input).readOnly) throw new ConflictError('Snapshot logs are read-only.')
      this.publish(row, bytes, created)
      return this.insertLog(db, { identityId: input.identityId, projectId: input.projectId }, row, summarize(log))
    })
  }

  private channel(log: StoredMeasuredLog, name: string): MeasuredChannel {
    const parsed = parse(this.verifiedBytes(log), log.filename, log.options, log.sha256)
    const channel = parsed.channels.find((entry) => entry.name === name)
    if (!channel) throw new NotFoundError(`Unknown measured channel: ${name}`)
    return channel
  }

  samples({ id, channel: name, fromS = -Infinity, toS = Infinity, maxPoints }: MeasuredSampleQuery): MeasuredChannel {
    if (fromS > toS) throw new ValidationError('Inverted measured sample range.')
    const channel = this.channel(this.get(id), name)
    const samples = channel.samples.filter(({ timeS }) => fromS <= timeS && timeS <= toS)
    const resets = channel.resets.filter(({ timeS }) => fromS <= timeS && timeS <= toS)
    const gaps = channel.gaps.filter((gap) => gap.toS >= fromS && gap.fromS <= toS)
    if (gaps.length + resets.length > MAX_REPLAY_POINTS || (maxPoints === undefined && samples.length > MAX_REPLAY_POINTS)) {
      throw new ValidationError('Select a smaller measured time range or specify a point budget.')
    }
    return { ...channel, samples: decimate(samples, maxPoints ?? MAX_REPLAY_POINTS), resets, gaps }
  }

  setOffset(id: string, clockOffsetS: number): StoredMeasuredLog {
    const db = this.writable()
    if (this.get(id).readOnly) throw new ConflictError('Snapshot logs are read-only.')
    db.prepare('UPDATE measured_logs SET clock_offset_s = ? WHERE id = ?').run(clockOffsetS, id)
    return this.get(id)
  }

  async compare(input: MeasuredCompareInput): Promise<TraceComparison> {
    const log = this.get(input.id)
    const measured = this.channel(log, input.channel)
    const recordings = this.recordings
    if (!recordings) throw new ValidationError('Recording store is unavailable.')
    return recordings.read(input.runId, async (reader) => {
      const { header, sampleCount, integrityError } = await reader.summary()
      if (!header || integrityError) throw new ValidationError(integrityError ?? 'Recording header is incomplete.')
      const channel = header.channels.find(({ name }) => name === input.recordingChannel)
      const facts = channel && catalogue.get(channel.name)
      if (!channel || !facts) throw new ValidationError(`Unknown recording channel: ${input.recordingChannel}`)
      if (measured.worldConvention) {
        if (!input.recordingWorld) throw new ValidationError('Declare the recording world convention before comparing this channel.')
      }
      if (sampleCount > MAX_LOG_SAMPLES) throw new ValidationError('Recording exceeds the comparison sample limit.')
      const builder = new ChannelSamples({
        name: channel.name, unit: channel.unit, frame: facts.frame, class: 'estimated',
        worldConvention: measured.worldConvention ? input.recordingWorld : undefined,
        source: { topic: 'recording', field: channel.name }, samples: [], gaps: [], resets: [],
      })
      let index = 0
      for await (const [value] of reader.sampleValues(channel.name)) builder.add(sampleTimeS(header, index++), value ?? NaN)
      const result = compareTraces(builder.finish(), measured, log.clockOffsetS)
      const maxPoints = input.maxPoints ?? MAX_REPLAY_POINTS
      if (result.series.length > maxPoints || result.excluded.length > MAX_REPLAY_POINTS) throw new ValidationError('Comparison has too many discontinuities for the point budget.')
      const free = maxPoints - result.series.length
      return { ...result, series: result.series.map((series) => decimate(series, 1 + Math.floor(free * series.length / result.comparedSamples))) }
    })
  }

  deleteLog(id: string): null {
    const db = this.writable()
    const log = this.get(id)
    if (log.readOnly) throw new ConflictError('Snapshot logs are read-only.')
    db.prepare('DELETE FROM measured_logs WHERE id = ?').run(id)
    removeUnreferencedMeasuredFiles(db, this.dir, [log.sha256])
    return null
  }

  recover(): void {
    const db = this.writable()
    if (!existsSync(this.dir)) return
    const entries = readdirSync(this.dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)
    for (const name of entries) if (draftName.test(name)) rmSync(join(this.dir, name))
    removeUnreferencedMeasuredFiles(db, this.dir, entries)
  }

  async exportSnapshot(key: AircraftConfigurationKey, path: string): Promise<void> {
    const config = this.configuration(key)
    const project = this.repos.projects.get(key.projectId)
    const logs = this.logs(key.projectId).filter((log) => log.identityId === key.identityId)
    if (logs.length > maxSnapshotLogs) throw new ValidationError('Snapshot has too many logs.')
    const unique = new Map(logs.map((log) => [log.sha256, log]))
    if ([...unique.values()].reduce((sum, log) => sum + log.bytes, 0) > maxSnapshotBytes) throw new ValidationError('Snapshot exceeds its log byte limit.')
    const versions = this.versions()
    const document = snapshotSchema.parse({
      version: 1, ...versions, schemaVersion: schemaVersion(this.connection()),
      project: { name: project.name, frameType: project.frameType },
      configuration: { identityId: config.identityId, canonicalJson: config.canonicalJson, name: config.name, reason: config.reason, createdAt: config.createdAt },
      logs: logs.map(({ filename, sha256, bytes, clockOffsetS, options, createdAt }) => ({ filename, sha256, bytes, clockOffsetS, options, createdAt })),
    })
    const sources: EntrySource[] = [{ name: SNAPSHOT_FILE, bytes: Buffer.from(JSON.stringify(document)) }]
    for (const log of unique.values()) sources.push({ name: entryName(log.sha256), bytes: this.verifiedBytes(log) })
    await writeProjectFile(path, versions, sources, SNAPSHOT_FILE)
  }

  async importSnapshot(path: string) {
    const db = this.writable()
    return readProjectFile(path, async (reader) => {
      const document = checked(snapshotSchema, await reader.metadata(), 'Snapshot')
      if (document.appVersion !== reader.versions.appVersion || document.engineVersion !== reader.versions.engineVersion) {
        throw new ValidationError('Snapshot version metadata does not match its manifest.')
      }
      const { canonicalJson, identityId } = document.configuration
      if (sha256(canonicalJson) !== identityId) throw new ValidationError('Snapshot aircraft identity SHA-256 mismatch.')
      const content = checked(aircraftIdentitySchema, parseJson(Buffer.from(canonicalJson), 'aircraft identity'), 'Aircraft identity')
      if (canonicalAircraft(content) !== canonicalJson || content.frameDesign.type !== document.project.frameType) {
        throw new ValidationError('Invalid canonical aircraft configuration in snapshot.')
      }
      const unique = new Map(document.logs.map((row) => [row.sha256, row]))
      if (reader.entries.size !== unique.size + 1 || document.logs.some((row) => {
        const entry = reader.entries.get(entryName(row.sha256))
        return !entry || entry.sha256 !== row.sha256 || entry.bytes !== row.bytes
      })) throw new ValidationError('Snapshot entries do not match the log digests and sizes.')
      if ([...unique.values()].reduce((sum, log) => sum + log.bytes, 0) > maxSnapshotBytes) throw new ValidationError('Snapshot exceeds its log byte limit.')
      const originals = new Map<string, Buffer>()
      for (const [digest] of unique) originals.set(digest, await reader.entryBytes(entryName(digest)))
      const summaries = document.logs.map((row) => summarize(parse(originals.get(row.sha256)!, row.filename, row.options, row.sha256)))
      this.writable(db)
      return this.publishTransaction(db, (created) => {
        const project = this.repos.projects.create(document.project)
        const configuration = { ...document.configuration, projectId: project.id, readOnly: true }
        this.insertConfiguration(db, configuration)
        for (const [digest, row] of unique) this.publish(row, originals.get(digest)!, created)
        const logs = document.logs.map((row, index) => this.insertLog(db, configuration, row, summaries[index]!))
        return { project, configuration, logs }
      })
    }, SNAPSHOT_FILE)
  }
}
