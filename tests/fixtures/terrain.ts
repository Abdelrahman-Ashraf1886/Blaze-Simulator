import { parseAsciiGrid } from '../../src/domain/terrain'
import type { TerrainParser } from '../../electron/main/assets/terrain-store'

/** The worker's terrain job on the calling thread: only electron-vite can resolve the worker bundle. */
export const parseTerrainHere: TerrainParser = async (bytes, noDataValue) =>
  ({ terrain: parseAsciiGrid(Buffer.from(bytes).toString('utf8'), 'm', noDataValue), bytes })
