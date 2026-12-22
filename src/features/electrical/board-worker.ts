import type { BoardDesign } from '../../../electron/ipc/board'
import { calculateBoardPower, type BoardPowerCase } from '@/domain/board-power'

// A large sheet requires two grid sizes and a sparse solve on each rail.
// Cancellation terminates this dedicated worker, including any active solve.
self.onmessage = ({ data }: MessageEvent<{ board: BoardDesign; load: BoardPowerCase }>) => {
  self.postMessage(calculateBoardPower(data.board, data.load))
}
