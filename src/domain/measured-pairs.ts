import type { RecordingHeader } from '../../electron/ipc/contract'
import type { TraceChannel, UlogWorld } from './measured-log'
import { telemetryChannels } from './telemetry-channels'
import { isCampus, isTwinWorldId } from './twin-worlds'

const catalogue = new Map([...telemetryChannels(32, 'attitudeHold', true, true, true),
  ...telemetryChannels(32, 'flightLoop', true, true, true)].map((channel) => [channel.name, channel]))

export function measuredQuantityLabel(name: string): string {
  const quantity = name.replace(/^measured\./, 'sensor.')
  const labels: Record<string, string> = {
    'state.position.x': 'Position X', 'state.position.y': 'Position Y', 'state.position.z': 'Height',
    'sensor.gps.altitude': 'GPS height', 'sensor.gps.latitude': 'GPS latitude', 'sensor.gps.longitude': 'GPS longitude',
  }
  const actuator = /^actuator\.(motor|output)\.(\d+)$/.exec(quantity)
  if (actuator) return `${actuator[1] === 'motor' ? 'Motor' : 'Actuator output'} ${Number(actuator[2]) + 1} command`
  return labels[quantity] ?? catalogue.get(quantity)?.label ?? name.replace(/[._-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase())
}

export function recordingAxes(header: Pick<RecordingHeader, 'startRequest'>) {
  try {
    const request = JSON.parse(header.startRequest)
    const id = request?.twinWorldId ?? request?.worldId
    const worldId = isTwinWorldId(id) ? id : undefined
    const axes = request?.worldConvention ?? request?.worldFrame
    const convention: UlogWorld | undefined = axes === 'enu' || axes === 'map_enu' ? 'enu'
      : axes === 'north-west-up' ? axes : worldId ? (isCampus(worldId) ? 'enu' : 'north-west-up') : undefined
    return { convention, worldId }
  } catch {
    return {}
  }
}

export const recordingWorld = (header: Pick<RecordingHeader, 'startRequest'>): UlogWorld | undefined =>
  recordingAxes(header).convention

type Signal = Pick<TraceChannel, 'name' | 'quantity' | 'unit' | 'frame' | 'worldConvention'> & { samples: number | TraceChannel['samples'] }

// Both supported world conventions share the same vertical axis.
export const needsRecordingWorld = (signal: Signal) => Boolean(signal.worldConvention) &&
  !['state.position.z', 'state.velocity.z', 'sensor.gps.velocity.z'].includes(signal.quantity ?? signal.name)

export function comparablePairs<T extends Signal>(measured: readonly T[], header: Pick<RecordingHeader, 'channels'>) {
  const channels = new Map(header.channels.map((channel) => [channel.name, channel]))
  return measured.flatMap((signal) => {
    const quantity = signal.quantity ?? signal.name
    const recording = channels.get(quantity)
    const facts = catalogue.get(quantity)
    const count = typeof signal.samples === 'number' ? signal.samples : signal.samples.length
    return count && recording && facts?.kind === 'number' && signal.unit === recording.unit && signal.frame === facts.frame
      ? [{ measured: signal, recording }] : []
  })
}
