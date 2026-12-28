import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aircraftIdentitySchema } from '../../electron/ipc/aircraft-identity'
import { Channels, type AircraftConfiguration, type Project } from '../../electron/ipc/contract'
import { createMeasuredHandlers } from '../../electron/ipc/handlers'
import { loadBuiltIns } from '../../electron/main/components/seed'
import { openDatabase, type Db } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { MeasuredStore } from '../../electron/main/measured/store'
import { sha256 } from '../../electron/main/projects/container'
import { ProjectTransfer } from '../../electron/main/projects/transfer'
import { RecordingStore } from '../../electron/main/telemetry/store'
import { canonicalAircraft, type AircraftIdentity } from '../../src/domain/aircraft-identity'
import { DRONE_PRESETS, presetAssembly, type DronePreset } from '../../src/features/projects/presets'

const versions = () => ({ appVersion: 'test-app', engineVersion: 'test-engine' })
const identify = (aircraft: AircraftIdentity) => sha256(canonicalAircraft(aircraftIdentitySchema.parse(aircraft)))
let root: string
let databases: Db[]

function install(name: string) {
  const folder = join(root, name)
  mkdirSync(folder)
  const folders = { root: folder, recordings: join(folder, 'recordings'), assets: join(folder, 'assets') }
  const measuredDir = join(folder, 'measured')
  const db = openDatabase(join(folder, 'test.db'))
  databases.push(db)
  const repos = createRepositories(db, undefined, folders.recordings, measuredDir)
  loadBuiltIns(repos)
  const recordings = new RecordingStore(folders.recordings, repos.runs)
  return { db, repos, measuredDir, recordings, store: new MeasuredStore(() => db, repos, measuredDir, versions, recordings),
    projects: new ProjectTransfer(() => db, repos, folders, versions) }
}
type Installation = ReturnType<typeof install>

function presetBuild({ repos }: Installation, preset: DronePreset, useCustom = false): Project {
  const project = repos.projects.create({ name: preset.name, frameType: preset.frameType })
  const catalogue = Object.fromEntries(repos.components.list().map((c) => [c.id, c]))
  const assembly = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, catalogue, randomUUID)
  if (useCustom) {
    const part = assembly.parts.find(({ kind }) => kind === 'battery')!
    part.componentId = repos.components.duplicate(part.componentId!).id
  }
  repos.assemblies.save({ ...assembly, projectId: project.id, baseRevision: 0 })
  return project
}

function csvLog() {
  const path = join(root, 'actual.csv')
  writeFileSync(path, 'time [s],pack.voltage [V]\n50,11\n51,12\n52,13\n53,14\n54,15')
  return path
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vinci-s02-'))
  databases = []
})
afterEach(() => {
  for (const db of databases) db.close()
  rmSync(root, { recursive: true, force: true })
})

describe('versioned aircraft identity', () => {
  it.each([
    ['mass', (a: AircraftIdentity) => { a.massKg = 10 }],
    ['centre of gravity', (a: AircraftIdentity) => { a.cgM = [1, 2, 3] }],
    ['inertia', (a: AircraftIdentity) => { a.inertiaKgM2 = [1, 2, 3, 4, 5, 6] }],
    ['motor order', (a: AircraftIdentity) => { a.motors.reverse() }],
    ['motor index', (a: AircraftIdentity) => { a.motors[0]!.index = 20 }],
    ['motor position', (a: AircraftIdentity) => { a.motors[0]!.positionM = [1, 2, 3] }],
    ['motor thrust axis', (a: AircraftIdentity) => { a.motors[0]!.thrustAxis = [0, 1, 0] }],
    ['spin', (a: AircraftIdentity) => { a.motors[0]!.spin = 'cw' }],
    ['motor description', (a: AircraftIdentity) => { a.motors[0]!.motor = { known: false, reason: 'Missing motor' } }],
    ['propeller', (a: AircraftIdentity) => { a.motors[0]!.propeller = { known: false, reason: 'Missing propeller' } }],
    ['flight controller board', (a: AircraftIdentity) => { a.board = { known: false, reason: 'Missing board' } }],
    ['battery', (a: AircraftIdentity) => { a.battery = { known: false, reason: 'Missing battery' } }],
    ['firmware', (a: AircraftIdentity) => { a.firmware = { stack: 'PX4', version: '1.16', sha256: 'a'.repeat(64) } }],
    ['calibration', (a: AircraftIdentity) => { a.calibration = { name: 'Workshop bench', sha256: 'b'.repeat(64) } }],
    ['frame geometry', (a: AircraftIdentity) => { a.frameDesign.motorDiagonal += 0.01 }],
    ['other physical parts', (a: AircraftIdentity) => { a.parts[0]!.positionM[0] += 0.01 }],
  ] as const)('changes the identity when %s changes', (_name, change) => {
    const app = install('source')
    const project = presetBuild(app, DRONE_PRESETS[0]!)
    const config = app.store.capture({ projectId: project.id, reason: 'Initial capture' })
    const aircraft = aircraftIdentitySchema.parse(JSON.parse(config.canonicalJson))
    change(aircraft)
    expect(identify(aircraft)).not.toBe(config.identityId)
  })

  it('uses physical content across renames, unordered parts and remapped part and component UUIDs', async () => {
    const app = install('source')
    const project = presetBuild(app, DRONE_PRESETS[0]!, true)
    const original = app.store.capture({ projectId: project.id, reason: 'Initial capture' })
    app.repos.projects.rename({ id: project.id, name: 'Renamed' })
    const { revision, parts, ...doc } = app.repos.assemblies.load(project.id)
    app.repos.assemblies.save({ ...doc, projectId: project.id, baseRevision: revision, parts: parts.reverse().map((p) => ({ ...p, name: `Part ${p.kind}` })) })
    expect(app.store.capture({ projectId: project.id, name: 'New name', reason: 'Second capture' })).toEqual(original)
    const projectFile = join(root, 'build.blazeproj')
    await app.projects.export(project.id, false, projectFile)
    const copied = await app.projects.import(projectFile)
    const [sourceBattery, copyBattery] = [project, copied].map(({ id }) => app.repos.assemblies.load(id).parts.find(({ kind }) => kind === 'battery')!)
    expect(copyBattery!.id).not.toBe(sourceBattery!.id)
    expect(copyBattery!.componentId).not.toBe(sourceBattery!.componentId)
    expect(app.store.capture({ projectId: copied.id, reason: 'Recaptured copy' }).identityId).toBe(original.identityId)
  })

  it('canonicalizes key order and negative zero while keeping strict version, units and frame', () => {
    const app = install('source')
    const project = presetBuild(app, DRONE_PRESETS[0]!)
    const record = app.store.capture({ projectId: project.id, reason: 'Initial capture' })
    const content = aircraftIdentitySchema.parse(JSON.parse(record.canonicalJson))
    const reversed = Object.fromEntries(Object.entries(content).reverse()) as unknown as AircraftIdentity
    expect(identify({ ...reversed, cgM: [-0, 1, 2] })).toBe(identify({ ...content, cgM: [0, 1, 2] }))
    for (const change of [{ version: 2 }, { units: { ...content.units, mass: 'g' } }, { frame: 'FRD' }, { notes: 'Unexpected' }]) {
      expect(aircraftIdentitySchema.safeParse({ ...content, ...change }).success).toBe(false)
    }
  })

  it('records absent workshop facts explicitly and retains supplied firmware and calibration', () => {
    const app = install('source')
    const project = app.repos.projects.create({ frameType: 'quad-x', name: 'Empty design' })
    const first = app.store.capture({ projectId: project.id, reason: 'Initial capture' })
    const unknown = expect.objectContaining({ known: false, reason: expect.any(String) })
    expect(JSON.parse(first.canonicalJson)).toMatchObject({
      massKg: unknown, inertiaKgM2: unknown, cgM: unknown, board: unknown, battery: unknown, firmware: unknown, calibration: unknown,
      motors: Array.from({ length: 4 }, () => expect.objectContaining({ positionM: unknown, motor: unknown, propeller: unknown, spin: unknown })),
    })
    const firmware = { stack: 'PX4', version: '1.16' }
    const calibration = { name: 'Bench calibration', sha256: 'f'.repeat(64) }
    const second = app.store.capture({ projectId: project.id, reason: 'Bench calibration', firmware, calibration })
    expect(second.identityId).not.toBe(first.identityId)
    expect(JSON.parse(second.canonicalJson)).toMatchObject({ firmware, calibration })
  })
})

describe('measured log and snapshot storage', () => {
  it('round-trips two real presets through project and snapshot files, retaining each distinct identity', async () => {
    const source = install('source'), destination = install('destination')
    const path = csvLog()
    const configurations: AircraftConfiguration[] = []
    for (const preset of DRONE_PRESETS.slice(0, 2)) {
      const project = presetBuild(source, preset)
      const config = source.store.capture({ projectId: project.id, reason: 'Preset built' })
      configurations.push(config)
      expect(JSON.parse(config.canonicalJson)).toMatchObject({ massKg: expect.any(Number), cgM: expect.any(Array), inertiaKgM2: expect.any(Array) })
      const projectFile = join(root, preset.id + '.blazeproj')
      await source.projects.export(project.id, false, projectFile)
      const copied = await destination.projects.import(projectFile)
      expect(destination.store.capture({ projectId: copied.id, reason: 'Imported project' }).identityId).toBe(config.identityId)

      const log = await source.store.importLog({ projectId: project.id, identityId: config.identityId, clockOffsetS: -0.35 }, path)
      const snapshot = join(root, preset.id + '.vincisnapshot')
      await source.store.exportSnapshot(config, snapshot)
      const imported = await destination.store.importSnapshot(snapshot)
      expect(imported.configuration).toEqual({ ...config, projectId: imported.project.id, readOnly: true })
      const restored = imported.logs[0]!
      expect(restored).toMatchObject({ sha256: log.sha256, clockOffsetS: -0.35, identityId: config.identityId, readOnly: true })
      expect(readFileSync(join(destination.measuredDir, restored.sha256))).toEqual(readFileSync(path))
      expect(destination.store.samples({ id: restored.id, channel: 'pack.voltage', fromS: 1, toS: 3, maxPoints: 2 }).samples).toEqual([
        { timeS: 1, value: 12, segment: 0 }, { timeS: 3, value: 14, segment: 0 },
      ])
      expect(() => destination.store.setOffset(restored.id, 0)).toThrow(/read-only/)
      expect(() => destination.store.deleteLog(restored.id)).toThrow(/read-only/)
      expect(() => destination.db.prepare('UPDATE measured_logs SET clock_offset_s = 0 WHERE id = ?').run(restored.id)).toThrow(/writable/)
    }
    expect(configurations[0]!.identityId).not.toBe(configurations[1]!.identityId)
    expect(readdirSync(destination.measuredDir)).toHaveLength(1)
    const snapshots = destination.repos.projects.list().filter(({ id }) => destination.store.configurations(id).some(({ readOnly }) => readOnly))
    destination.repos.projects.delete(snapshots[0]!.id)
    expect(readdirSync(destination.measuredDir)).toHaveLength(1)
    destination.repos.projects.delete(snapshots[1]!.id)
    expect(readdirSync(destination.measuredDir)).toEqual([])
  })

  it('rejects a tampered snapshot before writing any rows or log files', async () => {
    const source = install('source'), destination = install('destination')
    const project = presetBuild(source, DRONE_PRESETS[0]!)
    const config = source.store.capture({ projectId: project.id, reason: 'Preset built' })
    await source.store.importLog({ projectId: project.id, identityId: config.identityId, clockOffsetS: 1 }, csvLog())
    const snapshot = join(root, 'tampered.vincisnapshot')
    await source.store.exportSnapshot(config, snapshot)
    const tampered = readFileSync(snapshot)
    tampered[tampered.length - 2] = tampered[tampered.length - 2]! ^ 1
    writeFileSync(snapshot, tampered)
    await expect(destination.store.importSnapshot(snapshot)).rejects.toThrow(/SHA-256 mismatch/)
    expect(destination.repos.projects.list()).toEqual([])
    expect(existsSync(destination.measuredDir)).toBe(false)
  })

  it('verifies stored bytes on each read and permits only clock offset updates', async () => {
    const app = install('source')
    const project = presetBuild(app, DRONE_PRESETS[0]!)
    const config = app.store.capture({ projectId: project.id, reason: 'Preset built' })
    const log = await app.store.importLog({ projectId: project.id, identityId: config.identityId, clockOffsetS: 0 }, csvLog())
    expect(() => app.db.prepare('UPDATE aircraft_configurations SET name = name').run()).toThrow(/immutable/)
    expect(() => app.db.prepare('DELETE FROM aircraft_configurations').run()).toThrow(/immutable/)
    expect(() => app.db.prepare('INSERT OR REPLACE INTO aircraft_configurations SELECT * FROM aircraft_configurations').run()).toThrow(/immutable/)
    expect(() => app.db.prepare("UPDATE measured_logs SET filename = 'other.csv'").run()).toThrow(/only the clock offset/i)
    expect(() => app.db.prepare('INSERT OR REPLACE INTO measured_logs SELECT * FROM measured_logs').run()).toThrow(/cannot be replaced/)
    expect(app.store.setOffset(log.id, 1.25)).toEqual({ ...log, clockOffsetS: 1.25, summary: app.store.logs(project.id)[0]!.summary })
    const keep = app.store.samples({ id: log.id, channel: 'pack.voltage' })
    expect(keep.samples).toHaveLength(5)
    const storedPath = join(app.measuredDir, log.sha256)
    const corrupt = readFileSync(storedPath)
    corrupt[0] = 0
    writeFileSync(storedPath, corrupt)
    expect(() => app.store.samples({ id: log.id, channel: 'pack.voltage' })).toThrow(/SHA-256 mismatch/)
    rmSync(storedPath)
    expect(() => app.store.samples({ id: log.id, channel: 'pack.voltage' })).toThrow(/file missing/)
    expect(app.store.deleteLog(log.id)).toBeNull()
    expect(app.store.logs(project.id)).toEqual([])
  })

  it('validates IPC payloads before picking a file and returns null on cancellation', async () => {
    const { store } = install('source')
    const pickOpen = vi.fn(async () => undefined)
    const pickSave = vi.fn(async () => undefined)
    const handlers = createMeasuredHandlers(store, pickOpen, pickSave)
    const input = { projectId: randomUUID(), identityId: 'a'.repeat(64), clockOffsetS: 0 }
    expect(await handlers[Channels.measuredImportLog]({ ...input, path: 'renderer.csv' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } })
    expect(pickOpen).not.toHaveBeenCalled()
    expect(await handlers[Channels.measuredImportLog](input)).toEqual({ ok: true, data: null })
    expect(await handlers[Channels.measuredImportSnapshot](undefined)).toEqual({ ok: true, data: null })
    expect(await handlers[Channels.measuredExportSnapshot]({ projectId: input.projectId, identityId: input.identityId })).toEqual({ ok: true, data: null })
    expect(pickOpen.mock.calls).toHaveLength(2)
    expect(pickSave.mock.calls).toHaveLength(1)
  })

  it('compares persisted recording samples using the stored offset and retains missing recording rows as breaks', async () => {
    const app = install('source')
    const project = presetBuild(app, DRONE_PRESETS[0]!)
    const config = app.store.capture({ projectId: project.id, reason: 'Preset built' })
    const log = await app.store.importLog({ projectId: project.id, identityId: config.identityId, clockOffsetS: 1 }, csvLog())
    const runId = randomUUID()
    const writer = (await app.recordings.start({
      runId, projectId: project.id, projectName: project.name, kind: 'scenario', title: 'Comparison run',
      startedAt: project.createdAt, ...versions(), protocolVersion: 1,
      firstSampleStep: 1, samplePeriodSteps: 1, stepLengthS: 1,
      channels: [{ name: 'pack.voltage', label: 'Pack voltage', unit: 'V' }], vehicleLoad: '{}', startRequest: '{}',
    }, { maxPendingBytes: 4096 }))!
    expect(writer.appendSamples([[12], [13], [null], [15], [16]])).toBe(true)
    await writer.finish({ status: 'completed', reason: 'Finished', elapsedS: 5, finalStateHash: null, engineError: null })
    const handlers = createMeasuredHandlers(app.store, async () => undefined, async () => undefined)
    const response = await handlers[Channels.measuredCompare]({ id: log.id, channel: 'pack.voltage', runId, recordingChannel: 'pack.voltage' })
    expect(response).toMatchObject({ ok: true, data: { status: 'compared', comparedSamples: 4, bias: 1, rmse: 1, usableDurationS: 2 } })
    if (!response.ok) throw new Error(response.error.message)
    expect(response.data.series.map((segment) => segment.map(({ timeS }) => timeS))).toEqual([[0, 1], [3, 4]])
  })
})
