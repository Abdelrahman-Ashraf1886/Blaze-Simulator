import type { TuningOverrides } from '@/domain/controller-params'
import { getApi } from '@/services/api'

export function loadFlightTuning(projectId: string, setSaved: (value: TuningOverrides) => void, setTuningError: (error: string) => void) {
  let alive = true
  async function load() {
    try {
      const result = await getApi().tuning.get(projectId)
      if (!alive) return
      if (result.ok) setSaved(result.data.overrides)
      else setTuningError(result.error.message)
    } catch (error) {
      if (alive) setTuningError((error as Error).message)
    }
  }
  void load()
  return () => { alive = false }
}

export function watchRecordingSize(recordingId: string | undefined, running: boolean,
  setTotalBytes: (bytes: number) => void, setRunBytes: (bytes: number) => void, setRecordingError: (error: string) => void) {
  let active = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const api = getApi()
  async function refresh() {
    const [total, run] = await Promise.allSettled([
      api.recording?.totalSize(),
      recordingId ? api.runs.get?.(recordingId) : undefined,
    ])
    if (!active) return
    if (total.status === 'fulfilled' && total.value?.ok) setTotalBytes(total.value.data)
    const current = run.status === 'fulfilled' && run.value?.ok ? run.value.data : null
    if (current?.bytes != null) setRunBytes(current.bytes)
    if (current && !current.open && current.incomplete && current.status === 'failed' && current.endReason) setRecordingError(current.endReason)
    if (recordingId && (running || current?.open)) timer = setTimeout(() => void refresh(), 1000)
  }
  void refresh()
  return () => { active = false; clearTimeout(timer) }
}
