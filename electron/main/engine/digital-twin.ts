import { createSocket } from 'node:dgram'
import { z } from 'zod'
import { FlightDiagnosticSchema } from './protocol'
import type { IpcResult, TwinFrame } from '../../ipc/contract'
import { TWIN_WORLD_IDS } from '../../../src/domain/twin-worlds'

const port = 14680
const freshnessMs = 1_500
const maxProjects = 16
const projectId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
const packet = z.strictObject({
  version: z.literal(1),
  projectId,
  mode: z.enum(['px4-sitl', 'px4-hitl', 'ardupilot-sitl', 'ardupilot-hitl', 'custom-sitl', 'custom-hitl']),
  sessionId: z.string().regex(/^\d{1,24}-\d{1,12}$/),
  worldId: z.enum(TWIN_WORLD_IDS).optional(),
  diagnostic: FlightDiagnosticSchema,
  // The Unreal stream can include a scan. The desktop consumes only the flight pose.
  lidar: z.unknown().optional(),
})

/** Calls the listener with the project's fresh frame, if any, and each later one. Returns the unsubscribe. */
export type TwinFrameSource = (projectId: string, listener: (frame: TwinFrame) => void) => () => void

export function startTwinReceiver() {
  const socket = createSocket('udp4')
  const frames = new Map<string, { at: number; started: bigint; frame: TwinFrame }>()
  const watchers = new Set<{ projectId: string; listener: (frame: TwinFrame) => void }>()
  let failed = false
  socket.on('error', () => {
    failed = true
    frames.clear()
    socket.close()
  })
  socket.on('message', (bytes, sender) => {
    if (sender.address !== '127.0.0.1' || bytes.length > 16_384) return
    try {
      const result = packet.safeParse(JSON.parse(bytes.toString('utf8')))
      if (!result.success) return
      const { projectId: id, mode, sessionId, worldId, diagnostic } = result.data
      const started = BigInt(sessionId.split('-')[0]!)
      const previous = frames.get(id)
      if (previous && (previous.started > started
        || (previous.frame.sessionId === sessionId && previous.frame.diagnostic.state.steps >= diagnostic.state.steps))) return
      frames.delete(id)
      const frame = { mode, sessionId, worldId, diagnostic }
      frames.set(id, { at: performance.now(), started, frame })
      if (frames.size > maxProjects) {
        const oldest = frames.keys().next()
        if (!oldest.done) frames.delete(oldest.value)
      }
      for (const watcher of watchers) if (watcher.projectId === id) watcher.listener(frame)
    } catch {
      // Ignore malformed telemetry and keep receiving.
    }
  })
  socket.bind(port, '127.0.0.1', () => socket.unref())
  const watch: TwinFrameSource = (id, listener) => {
    const watcher = { projectId: id, listener }
    watchers.add(watcher)
    const stored = frames.get(id)
    if (stored && performance.now() - stored.at <= freshnessMs) listener(stored.frame)
    return () => { watchers.delete(watcher) }
  }
  return {
    watch,
    read(input: unknown): IpcResult<TwinFrame | null> {
      const parsed = projectId.safeParse(input)
      if (!parsed.success) return { ok: false, error: { code: 'VALIDATION', message: 'Invalid project ID.' } }
      if (failed) return { ok: false, error: { code: 'INTERNAL', message: 'Could not listen for the digital twin on UDP port 14680.' } }
      const stored = frames.get(parsed.data)
      if (!stored || performance.now() - stored.at > freshnessMs) return { ok: true, data: null }
      return { ok: true, data: stored.frame }
    },
    close() {
      if (!failed) socket.close()
    },
  }
}
