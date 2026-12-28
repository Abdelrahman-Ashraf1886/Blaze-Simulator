// Shared by the Flight panel and the main process. A board name is metadata only.
export const firmware = {
  px4: { name: 'PX4', version: '1.16.0', transport: 'MAVLink TCP', port: '4560',
    input: 'P05 suite with a wandering GPS', output: 'PX4 motor mixer', bench: 'Serial MAVLink', clock: '250 Hz' },
  ardupilot: { name: 'ArduCopter', version: 'Windows runtime', transport: 'JSON UDP', port: '9002',
    input: 'JSON state · ArduPilot sensor model', output: 'ArduPilot PWM', bench: 'External JSON build', clock: 'Servo rate' },
  betaflight: { name: 'Betaflight', version: '2025.12.2', transport: 'FDM UDP', port: '9003',
    input: 'IMU · fixed level attitude', output: 'Four idle motors on UDP 9002', bench: 'Instrumented build', clock: '250 Hz input' },
  inav: { name: 'INAV', version: '9.0.1', transport: 'MSPv2 TCP', port: '5760',
    input: 'IMU · fixed pressure and field', output: 'Stabilized axes only', bench: 'MSP simulator build', clock: '250 Hz input' },
  esp32: { name: 'ESP32 firmware', version: 'Blaze v1', transport: 'TCP', port: '4570',
    input: 'P05 IMU only', output: 'Firmware mixer · four motors', bench: 'Serial 921600', clock: '250 Hz' },
  custom: { name: 'Custom firmware', version: 'Blaze v1', transport: 'TCP', port: '4570',
    input: 'P05 IMU only', output: 'Firmware mixer · four motors', bench: 'Serial 921600', clock: '250 Hz' },
} as const

export type Stack = keyof typeof firmware
export type Profile = {
  stack: Stack; mode: 'SITL' | 'HITL'; board: string; port: string; auxiliary?: boolean; rtk?: boolean; build?: string
  /** HITL only: the user says the propellers are off. Asked for every flight, never saved. */
  propellersOff?: boolean
}
export type Motor = { position: readonly number[]; spin: string }
export type BenchModel = {
  vehicleLoad: { vehicle: { motors: readonly Motor[] } }
  twinWorldId?: string
  sensorProfile: { imu: boolean; compass: boolean; gps: boolean; barometer: boolean; positionEstimator: boolean }
}

// Vinci uses forward, left, up. PX4 10016 and ArduCopter use FR, RL, FL, RR.
// Custom controllers use that same explicitly documented pinout in this panel.
export function quadChannels(motors: readonly Motor[]) {
  const channels = motors.map(({ position, spin }) => {
    const x = position[0], y = position[1]
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)
      || Math.abs(x) < 1e-5 || Math.abs(y) < 1e-5) return 0
    const n = x > 0 ? (y > 0 ? 3 : 1) : (y > 0 ? 2 : 4)
    return spin === (n <= 2 ? 'ccw' : 'cw') ? n : 0
  })
  return channels.length === 4 && !channels.includes(0) && new Set(channels).size === 4 ? channels : null
}

/**
 * Where the Alamein world sits. The height is the SRTM 30 m value at the V8 origin, not a survey,
 * and N is the EGM96 geoid there. Both are explained in documentation/alamein/frames-and-time.md.
 */
export const ALAMEIN_HOME = { latitudeDeg: 30.828385, longitudeDeg: 28.880146, altitudeM: 11, geoidUndulationM: 15.62 }

/**
 * ArduPilot's `--home`: latitude, longitude, height and heading of the world origin. The physics link sends
 * positions measured from that origin, so the start point is already in them and must not be added here.
 */
export const homeArgument = (worldId?: string) => isCampusWorld(worldId)
  ? [ALAMEIN_HOME.latitudeDeg, ALAMEIN_HOME.longitudeDeg, ALAMEIN_HOME.altitudeM, 90].join(',') : undefined

/** By ArduCopter output channel. */
export const motorNames = ['Front right', 'Rear left', 'Front left', 'Rear right'] as const
export type FailureKind = 'gps' | 'motor' | 'radio'
export type FlightFailure = { kind: FailureKind; motor?: number; label: string; state: 'waiting' | 'failed' | 'restored' | 'refused'; at: number }
export type SavedMission = { id: string; name: string; savedAt: string; waypoints: number; fence: number; rally: number }
/** What the user can change in the ArduCopter that Blaze started. */
export type AutopilotState = { ready: boolean; hasGps: boolean; missions: SavedMission[]; failures: FlightFailure[] }
export type AutopilotRequest =
  | { type: 'state' }
  | { type: 'saveMission'; name: string }
  | { type: 'loadMission' | 'deleteMission'; id: string }
  | { type: 'failure'; kind: FailureKind; motor?: number; failed: boolean; delayS?: number }

const isCampusWorld = (id?: string) => id === 'alamein' || id === 'alamein-v9'
const serialDevice = /^(?:COM[1-9]\d{0,2}|\/dev\/tty[A-Za-z0-9]{1,20})$/

/** The engine adapter for this choice, or what the user still has to do before it can fly. */
export function planAutopilot(profile: Profile, model?: BenchModel, windows = true) {
  const { stack, mode } = profile
  const hardware = mode === 'HITL'
  const port = profile.port.trim()
  const { name } = firmware[stack]
  if (stack === 'betaflight' || stack === 'inav') return `${name} cannot fly in the app yet. Choose another flight stack.`
  if (!model) return 'Fill in the missing flight values first.'
  const sensors = model.sensorProfile
  if (!sensors.imu) return `Turn on the IMU under Sensors. ${name} needs it.`
  const motorChannels = quadChannels(model.vehicleLoad.vehicle.motors)
  if (!motorChannels) return 'An autopilot needs a Quad X. Front right and rear left spin CCW, the other two CW.'
  const campus = isCampusWorld(model.twinWorldId)
  const custom = stack === 'esp32' || stack === 'custom'
  if (custom && !campus) return `${name} flies only in the AAST New Alamein worlds.`
  if (stack === 'px4' && campus && !hardware && !(sensors.compass && sensors.gps && sensors.barometer && sensors.positionEstimator)) {
    return 'PX4 needs every sensor on in the AAST New Alamein worlds.'
  }
  let endpoint = '127.0.0.1:' + port
  if (hardware) {
    if (stack === 'ardupilot') {
      const [address, number, ...rest] = port.split(':')
      if (rest.length || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address ?? '') || address!.split('.').some((part) => +part > 255) || !isPort(number ?? '')) {
        return 'Enter this computer’s address on the board’s network, such as 192.168.10.20:9002.'
      }
      endpoint = port
    } else {
      const [device, baud = '921600', ...rest] = port.split(':')
      if (rest.length || !serialDevice.test(device ?? '') || !/^\d{4,7}$/.test(baud)) return 'Enter the board’s serial port, such as COM3.'
      if (custom && baud !== '921600') return `${name} uses 921600 baud.`
      endpoint = custom ? device! : `${device}:${baud}`
    }
    if (!profile.propellersOff) return 'Take the propellers off the real drone, then tick the box.'
  } else {
    if (stack === 'ardupilot' && !windows) return 'ArduCopter SITL runs in the Windows app only.'
    if (stack !== 'ardupilot' && !isPort(port)) return 'Enter a TCP port from 1024 to 65535.'
  }
  const auxiliary = custom && Boolean(profile.auxiliary)
  const suite = campus && (custom || (stack === 'px4' && !hardware))
  const adapter = `${custom ? 'custom' : stack}-${hardware ? 'hitl' : 'sitl'}` as const
  return {
    auxiliary, adapter, endpoint, motorChannels,
    ...(suite && { sensorSuite: { mode: custom ? 'calibrated' : profile.rtk ? 'rtk' : 'receiver', seed: 42 } }),
    args: [
      ...(adapter === 'px4-sitl' ? ['--pace-px4'] : []), ...(auxiliary ? ['--aux-sensors'] : []),
      ...(adapter === 'custom-hitl' ? ['--isolated-bench'] : []), ...(stack === 'ardupilot' ? ['--sensor-profile-applied'] : []),
    ],
  }
}
export type AutopilotPlan = Exclude<ReturnType<typeof planAutopilot>, string>

function isPort(text: string) { return /^[1-9]\d{3,4}$/.test(text) && +text >= 1024 && +text <= 65535 }

export function benchRecord(profile: Profile, model: BenchModel, plan: AutopilotPlan) {
  const spec = firmware[profile.stack]
  const px4 = profile.stack === 'px4'
  const full = px4 || plan.auxiliary
  const requested = model.sensorProfile
  return {
    created: new Date().toISOString(), stack: profile.stack, mode: profile.mode,
    target: profile.board.trim() || 'Host', declaredBuild: profile.build?.trim() || null,
    referenceVersion: spec.version, endpoint: plan.endpoint, transport: spec.transport,
    adapter: plan.adapter, control: 'External firmware', mixing: 'External firmware',
    sensors: { imu: true, compass: full && requested.compass, pressure: full && requested.barometer,
      range: full, gnss: full && requested.compass && requested.gps && requested.positionEstimator },
    frames: px4 ? 'FRD and geodetic' : 'FLU and local ENU', simulation: 'Vinci',
    noise: plan.sensorSuite ?? null, home: isCampusWorld(model.twinWorldId) ? ALAMEIN_HOME : null, clock: 'Vinci 1 ms physics, 4 ms IMU', motorChannels: plan.motorChannels,
    output: profile.mode === 'HITL' ? 'Real board, virtual motors' : 'Virtual only', state: 'requested',
  }
}
