import type { BoardDesign } from '../../../electron/ipc/board'
import { studyWithPorts } from '@/domain/board-ports'
import type { BoardPowerCase } from '@/domain/board-power'

// A large sheet requires two grid sizes and a sparse solve on each rail.
// Cancellation terminates this dedicated worker, including any active solve.
self.onmessage = ({ data }: MessageEvent<{ board: BoardDesign; load: BoardPowerCase }>) => {
  self.postMessage(studyWithPorts(data.board, data.load))
}
