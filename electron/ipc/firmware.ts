// Shared by the Flight panel and the main process. A board name is metadata only.
export const firmware = {
  px4: { name: 'PX4', version: '1.16.0', transport: 'MAVLink TCP', port: '4560',
    input: 'P05 reference suite', output: 'PX4 motor mixer', bench: 'Serial MAVLink', clock: '250 Hz' },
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
export type Profile = { stack: Stack; mode: 'SITL' | 'HITL'; board: string; port: string }
export type BenchStatus = { running: boolean; message: string }
export type Motor = { position: readonly number[]; spin: string }
export type BenchModel = {
  vehicleLoad: { vehicle: { motors: readonly Motor[] } }
  twinWorldId?: string
  sensorProfile: { imu: boolean; compass: boolean; gps: boolean; barometer: boolean; positionEstimator: boolean }
}

// Blaze uses forward, left, up. PX4 10016 and ArduCopter use FR, RL, FL, RR.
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

export function planBench(profile: Profile, model?: BenchModel) {
  const { stack, port, mode, board } = profile
  if (mode === 'HITL') {
    if (!board.trim() || !port.trim()) return 'Enter a board and device to check the bench configuration.'
    return 'Hardware qualification pending. The desktop never opens a physical device.'
  }
  if (stack === 'betaflight' || stack === 'inav') return 'Disarmed bench only. Run native_sitl.py with the pinned host builds.'
  if (stack === 'ardupilot') return 'Use Start SITL on the Windows flight toolbar. Its runtime manages the JSON port.'
  if (mode !== 'SITL' || !['px4', 'esp32', 'custom'].includes(stack)) return 'Unsupported controller.'
  if (!/^[1-9]\d{3,4}$/.test(port) || +port < 1024 || +port > 65535) return 'Enter a TCP port from 1024 to 65535.'
  if (!model) return 'Resolve flight setup warnings first.'
  if (model.twinWorldId !== 'alamein') return 'Select Alamein under Setup to use P05 sensors.'
  const sensors = model.sensorProfile
  if (!sensors.imu) return 'Enable IMU under External autopilot sensors.'
  if (stack === 'px4' && !(sensors.compass && sensors.gps && sensors.barometer && sensors.positionEstimator)) {
    return 'Enable all five sensors and estimation options for the PX4 reference.'
  }
  const motorChannels = quadChannels(model.vehicleLoad.vehicle.motors)
  if (!motorChannels) return 'Quad X required. Front right and rear left spin CCW. The other two spin CW.'
  return { adapter: stack === 'px4' ? 'px4-sitl' : 'custom-sitl', endpoint: '127.0.0.1:' + port,
    motorChannels, sensorSuite: { mode: stack === 'px4' ? 'reference' : 'calibrated', seed: 42 } }
}
