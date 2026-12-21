import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { boardDesignSchema } from '../../electron/ipc/board'
import { importBoard, readBlend, readBoard } from '../../electron/main/assets/board-store'
import { inspectModel, MAX_INPUT_VERTICES } from '../../electron/main/assets/hull'
import { removeAssetFiles } from '../../electron/main/assets/store'
import type { Repositories } from '../../electron/main/db/repositories'
import { packGlb } from '../fixtures/gltf'

const id = 'b'.repeat(64)
const repos = { assets: { list: () => [{ id }] } } as unknown as Repositories
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const board = boardDesignSchema.parse({
  name: 'Power bus', sourceSha256: hash('board'), widthMm: 40, heightMm: 20, thicknessMm: 1.6, warnings: [],
  components: [], silkscreen: [{ text: 'VBAT', x: 0, y: 7, side: 'top', rotationDeg: 0 }],
  pads: [], tracks: [], unsupportedNets: [],
})
const record = { board, mode: 'mcp', assetId: id, blendSha256: hash('blend'), designSha256: hash(JSON.stringify(board)) }
let dir: string
const path = (ext: string) => join(dir, id + '.' + ext)
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'blaze-pcb-test-'))
  writeFileSync(path('board.json'), JSON.stringify(record))
  writeFileSync(path('blend'), 'blend')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('reopens the matching board and removes its files with the asset', async () => {
  expect(await readBoard(dir, repos, id)).toEqual({ ok: true, data: { asset: { id }, board, mode: 'mcp' } })
  expect((await readBlend(dir, id)).bytes.toString()).toBe('blend')
  removeAssetFiles(dir, [id])
  expect(existsSync(path('blend'))).toBe(false)
  expect(await readBoard(dir, repos, id)).toEqual({ ok: true, data: null })
})

it('refuses an altered file, wrong model or silently changed dimensions', async () => {
  writeFileSync(path('blend'), 'changed')
  await expect(readBlend(dir, id)).rejects.toThrow(/changed/)
  for (const replacement of [{ assetId: 'a'.repeat(64) }, { board: { ...board, thicknessMm: 2 } }, { mode: 'unknown' }]) {
    writeFileSync(path('board.json'), JSON.stringify({ ...record, ...replacement }))
    expect((await readBoard(dir, repos, id)).ok).toBe(false)
    await expect(readBlend(dir, id)).rejects.toThrow()
  }
})

it('rejects path-shaped identifiers, unrecognized formats and empty designs', async () => {
  expect((await readBoard(dir, repos, '../' + id)).ok).toBe(false)
  await expect(readBlend(dir, '../' + id)).rejects.toThrow()
  expect((await importBoard(path('blend'), dir, dir, repos)).ok).toBe(false)
  writeFileSync(path('PcbDoc'), '')
  expect(await importBoard(path('PcbDoc'), dir, dir, repos)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } })
})

it('retains dense Blender geometry only for the matching board job and a checked box', () => {
  const count = Math.ceil((MAX_INPUT_VERTICES + 1) / 3) * 3
  const bin = Buffer.alloc(count * 12)
  const make = () => packGlb({
    asset: { version: '2.0' }, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, extras: { blazeBoardSha256: id } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }],
  }, bin)
  expect(() => inspectModel(make(), 'board.glb')).toThrow(/input vertex budget/)
  expect(() => inspectModel(make(), 'board.glb', 'a'.repeat(64))).toThrow(/revision/)
  expect(inspectModel(make(), 'board.glb', id).hull).toEqual({ points: null, reason: expect.stringMatching(/bounding box/) })
  for (const coordinate of [1.01, NaN, Infinity]) {
    bin.writeFloatLE(coordinate, bin.length - 4)
    expect(() => inspectModel(make(), 'board.glb', id)).toThrow(/outside the declared bounds/)
  }
})
