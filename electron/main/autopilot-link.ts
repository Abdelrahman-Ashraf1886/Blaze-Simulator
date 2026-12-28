import { createConnection, type Socket } from 'node:net'
import { motorNames, type FailureKind, type FlightFailure } from '../ipc/firmware'
import { keepsParameter, type MissionItem } from './autopilot-store'
import { Decoder, encode, type Message, type MessageName } from './mavlink'

// Not a ground station: ArduPilot's lost-link failsafe must keep watching the user's own.
const self = { system: 254, component: 191 }
const heartbeat = { customMode: 0, type: 18, autopilot: 8, baseMode: 0, status: 4, version: 3 }
const kinds = [['waypoints', 0], ['fence', 1], ['rally', 2]] as const
type Lists = Record<(typeof kinds)[number][0], MissionItem[]>
const float = 9 // MAV_PARAM_TYPE_REAL32. ArduPilot converts it to the parameter's own type.

/** Blaze's own connection to the ArduCopter it started. It never arms, changes mode or starts a mission. */
export class AutopilotLink {
  private socket?: Socket
  private sequence = 0
  private target?: { system: number; component: number }
  private armed = false
  private closed = false
  private busy = false
  private readonly listeners = new Set<(message: Message) => void>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly beat: NodeJS.Timeout
  readonly failures: FlightFailure[] = []

  constructor(
    private readonly port: number,
    private readonly onParameter: (name: string, value: number) => void,
    private readonly setMotor: (motor: number, failed: boolean) => void,
    private readonly timeoutMs = 1_500,
  ) {
    this.connect()
    this.beat = setInterval(() => this.send('HEARTBEAT', heartbeat), 1_000)
    this.beat.unref()
  }

  get ready() { return this.target !== undefined }

  private connect() {
    if (this.closed) return
    const decoder = new Decoder()
    const socket = this.socket = createConnection({ host: '127.0.0.1', port: this.port })
    socket.on('connect', () => this.send('HEARTBEAT', heartbeat))
    socket.on('data', (bytes) => { for (const message of decoder.push(bytes)) this.receive(message) })
    socket.on('error', () => {})
    socket.on('close', () => {
      this.target = undefined
      if (!this.closed) setTimeout(() => this.connect(), 500).unref()
    })
  }

  private receive(message: Message) {
    if (message.name === 'HEARTBEAT') {
      // The ground station's heartbeat is passed on to this port too.
      if (message.fields.autopilot !== 3) return
      // While it boots (status below standby) it refuses missions.
      if (message.fields.status < 3) return
      this.target = { system: message.system, component: message.component }
      this.armed = (message.fields.baseMode & 128) !== 0
      return
    }
    if (message.system !== this.target?.system) return
    // An index of 65535 is a change that ArduPilot reports to everyone, not an answer to a full list.
    if (message.name === 'PARAM_VALUE' && message.fields.index === 65535) {
      const value = Number.parseFloat(message.fields.value.toPrecision(7))
      if (keepsParameter(message.fields.id, value)) this.onParameter(message.fields.id, value)
    }
    for (const listener of this.listeners) listener(message)
  }

  private send<K extends MessageName>(name: K, fields: Parameters<typeof encode<K>>[1]) {
    if (this.socket?.readyState === 'open') this.socket.write(encode(name, fields, this.sequence++, self.system, self.component))
  }

  private address() {
    if (!this.target) throw new Error('ArduCopter is not connected yet. Try again in a few seconds.')
    return this.target
  }

  /** Sends, then waits for the matching answer. A lost message is sent again. */
  private async ask<T>(send: () => void, answer: (message: Message) => T | undefined): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await new Promise<{ value: T } | { error: unknown } | undefined>((resolve) => {
        const finish = (value?: { value: T } | { error: unknown }) => {
          clearTimeout(timer)
          this.listeners.delete(listener)
          resolve(value)
        }
        const listener = (message: Message) => {
          try {
            const value = answer(message)
            if (value !== undefined) finish({ value })
          } catch (error) { finish({ error }) }
        }
        const timer = setTimeout(() => finish(), this.timeoutMs)
        this.listeners.add(listener)
        send()
      })
      if (result && 'error' in result) throw result.error
      if (result) return result.value
      if (this.closed) break
    }
    throw new Error('ArduCopter did not answer.')
  }

  private async alone<T>(work: () => Promise<T>) {
    if (this.busy) throw new Error('Wait until the last mission transfer has finished.')
    this.busy = true
    try { return await work() } finally { this.busy = false }
  }

  readMissions() {
    return this.alone(async () => {
      const lists: Lists = { waypoints: [], fence: [], rally: [] }
      for (const [key, missionType] of kinds) {
        const to = this.address()
        const count = await this.ask(() => this.send('MISSION_REQUEST_LIST', { ...to, missionType }),
          (message) => message.name === 'MISSION_COUNT' && message.fields.missionType === missionType ? message.fields.count : undefined)
        for (let seq = 0; seq < count; seq++) {
          lists[key].push(await this.ask(() => this.send('MISSION_REQUEST_INT', { ...to, seq, missionType }), (message) => {
            if (message.name !== 'MISSION_ITEM_INT' || message.fields.missionType !== missionType || message.fields.seq !== seq) return undefined
            const { command, frame, autocontinue, p1, p2, p3, p4, x, y, z } = message.fields
            const real = (value: number) => Number.isFinite(value) ? value : null
            return { command, frame, autocontinue, params: [real(p1), real(p2), real(p3), real(p4)], x, y, z: real(z) }
          }))
        }
        this.send('MISSION_ACK', { ...to, result: 0, missionType })
      }
      return lists
    })
  }

  /** Replaces the waypoints, fence and rally points. Refused in flight, where it would change what the drone does next. */
  writeMissions(lists: Lists) {
    return this.alone(async () => {
      for (const [key, missionType] of kinds) {
        const to = this.address()
        if (this.armed) throw new Error('Land and disarm before you load a mission.')
        const items = lists[key]
        const next = (after: number) => (message: Message) => {
          if (message.name === 'MISSION_ACK' && message.fields.missionType === missionType) {
            if (message.fields.result !== 0) throw new Error(`ArduCopter refused the ${key === 'waypoints' ? 'mission' : key === 'fence' ? 'geofence' : 'rally points'} (code ${message.fields.result}).`)
            return after >= items.length - 1 ? 'done' as const : undefined
          }
          if ((message.name === 'MISSION_REQUEST' || message.name === 'MISSION_REQUEST_INT') && message.fields.missionType === missionType
            && message.fields.seq > after && message.fields.seq < items.length) return message.fields.seq
          return undefined
        }
        let step = await this.ask(() => this.send('MISSION_COUNT', { ...to, count: items.length, missionType }), next(-1))
        while (step !== 'done') {
          const seq: number = step
          const { command, frame, autocontinue, params: [p1, p2, p3, p4], x, y, z } = items[seq]!
          step = await this.ask(() => this.send('MISSION_ITEM_INT', { ...to, seq, missionType, command, frame, autocontinue, current: 0,
            p1: p1 ?? NaN, p2: p2 ?? NaN, p3: p3 ?? NaN, p4: p4 ?? NaN, x, y, z: z ?? NaN }), next(seq))
        }
      }
    })
  }

  private setParameter(id: string, value: number) {
    const to = this.address()
    return this.ask(() => this.send('PARAM_SET', { ...to, id, value, type: float }),
      (message) => message.name === 'PARAM_VALUE' && message.fields.id === id && message.fields.value === value ? true : undefined)
  }

  /** Breaks or repairs one thing in the simulator. A delay leaves time to look away before it fails. */
  async setFailure(kind: FailureKind, motor: number | undefined, failed: boolean, delayS = 0) {
    const label = kind === 'gps' ? 'GPS' : kind === 'radio' ? 'Radio link' : `${motorNames[motor! - 1]} motor`
    const key = `${kind}${motor ?? ''}`
    this.address()
    clearTimeout(this.timers.get(key))
    this.timers.delete(key)
    const last = this.failures.findLast((entry) => entry.kind === kind && entry.motor === motor)
    if (last?.state === 'waiting') this.failures.splice(this.failures.indexOf(last), 1)
    if (failed && delayS > 0) {
      const entry: FlightFailure = { kind, motor, label, state: 'waiting', at: Date.now() + delayS * 1_000 }
      this.failures.push(entry)
      this.timers.set(key, setTimeout(() => {
        void this.setFailure(kind, motor, true).catch((error: Error) => {
          this.failures.push({ kind, motor, label, state: 'refused', at: Date.now() })
          console.error('[autopilot] practice failure', error)
        })
      }, delayS * 1_000).unref())
      return
    }
    if (last?.state === (failed ? 'failed' : 'restored') || (!failed && last?.state !== 'failed')) return
    if (kind === 'motor') this.setMotor(motor!, failed)
    else await this.setParameter(kind === 'gps' ? 'SIM_GPS1_ENABLE' : 'SIM_RC_FAIL', kind === 'gps' ? Number(!failed) : Number(failed))
    this.failures.push({ kind, motor, label, state: failed ? 'failed' : 'restored', at: Date.now() })
    // ArduPilot passes this on to the ground station, so it also shows in that recording.
    this.send('STATUSTEXT', { severity: failed ? 4 : 5, text: `Vinci practice: ${label} ${failed ? 'failed' : 'restored'}` })
  }

  close() {
    this.closed = true
    clearInterval(this.beat)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.socket?.destroy()
  }
}
