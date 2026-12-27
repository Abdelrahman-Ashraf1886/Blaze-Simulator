/**
 * Worker-thread entry for models and terrain (hull-async.ts starts it). Runs `modelHull` or the
 * terrain parser off the main thread and posts back the result, or the error that call threw.
 * Built as its own bundle by electron-vite (`./hull-worker?modulePath`).
 */
import { parentPort } from 'node:worker_threads'
import { parseAsciiGrid } from '../../../src/domain/terrain'
import { inspectModel, modelHull } from './hull'
import type { HullRequest, HullResponse } from './hull-async'

// A null port means this file was loaded in a thread that is not a worker (a test or tool
// that imports it); then there is nothing to listen to.
parentPort?.on('message', (req: HullRequest) => {
  let reply: HullResponse
  const transfer: ArrayBuffer[] = []
  try {
    switch (req.kind) {
      case 'hull':
        reply = { id: req.id, hull: modelHull(req.bytes, req.format, req.bounds) }
        break
      case 'model':
        reply = { id: req.id, model: inspectModel(req.bytes, req.filename, req.boardSha256), bytes: req.bytes }
        transfer.push(req.bytes.buffer as ArrayBuffer)
        break
      case 'terrain': {
        // The import form and the stored grids both use metres.
        const terrain = parseAsciiGrid(Buffer.from(req.bytes.buffer, req.bytes.byteOffset, req.bytes.byteLength).toString('utf8'), 'm', req.noDataValue)
        reply = { id: req.id, terrain, bytes: req.bytes }
        transfer.push(req.bytes.buffer as ArrayBuffer)
        if (terrain.ok) transfer.push(terrain.grid.heightsM.buffer as ArrayBuffer)
        break
      }
    }
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    reply = { id: req.id, error: { name: err.name, message: err.message, stack: err.stack } }
  }
  parentPort!.postMessage(reply, transfer)
})
