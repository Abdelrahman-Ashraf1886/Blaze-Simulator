import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { boardDesignSchema, type BoardImport } from '../../ipc/board'
import { assetIdSchema } from '../../ipc/schemas'
import { MAX_ASSET_BYTES, type IpcResult } from '../../ipc/contract'
import type { Repositories } from '../db/repositories'
import { safeFileName } from '../screenshot'
import { readBoundedFile } from './bounded-file'
import { importAssetFileAsync, writeAssetFile } from './store'

const execute = promisify(execFile)
const MAX_BLEND_BYTES = 128 * 1024 * 1024
const MAX_METADATA = 10_000_000
const modeSchema = z.enum(['mcp', 'headless'])
const recordSchema = z.strictObject({
  board: boardDesignSchema, mode: modeSchema, assetId: assetIdSchema, blendSha256: assetIdSchema, designSha256: assetIdSchema,
})
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const designDigest = (board: BoardImport['board']) => digest(Buffer.from(JSON.stringify(board)))
const failure = (message: string): IpcResult<never> => ({ ok: false, error: { code: 'VALIDATION', message } })

async function convert(python: string, script: string, args: string[], work: string, tool: string) {
  try {
    await execute(python, ['-B', script, ...args], {
      cwd: work, windowsHide: true, timeout: 240_000, maxBuffer: 1024 * 1024,
    })
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string; killed?: boolean }
    const detail = err.code === 'ENOENT' ? 'Python executable not found.'
      : err.killed ? 'Conversion timed out.'
      : err.stderr?.trim().split('\n').at(-1)?.slice(0, 400) || 'Conversion failed.'
    throw new Error(`${tool} · ${detail}`, { cause: e })
  }
}

/** Only a native picker supplies the source path. The renderer cannot choose a tool or command. */
export async function importBoard(
  source: string, scripts: string, dir: string, repos: Repositories,
): Promise<IpcResult<BoardImport>> {
  const ext = extname(source)
  if (!['.kicad_pcb', '.pcbdoc', '.brd'].includes(ext.toLowerCase())) return failure('Choose a KiCad, Altium or EAGLE board.')
  const work = await mkdtemp(join(tmpdir(), 'blaze-board-'))
  try {
    const stat = await lstat(source)
    if (!stat.isFile() || !stat.size || stat.size > MAX_ASSET_BYTES) return failure('Choose a regular board file up to 50 MiB.')
    const python = process.env.BLAZE_BOARD_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
    const cad = process.env.BLAZE_KICAD_PYTHON || (process.platform === 'linux' ? '/usr/bin/python3' : python)
    await convert(cad, join(scripts, 'import_board.py'), [source, work], work, 'KiCad 10 + pcbnew')
    const raw = await readBoundedFile(join(work, 'board.json'), MAX_METADATA)
    const board = boardDesignSchema.parse(JSON.parse(raw.toString('utf8')))
    await convert(python, join(scripts, 'board_mcp.py'), [work, '--build'], work, 'Blender')
    const mode = modeSchema.parse((await readBoundedFile(join(work, 'mode.txt'), 32)).toString().trim())
    const blend = await readBoundedFile(join(work, 'board.blend'), MAX_BLEND_BYTES)
    if (!blend.length) return failure('Blender produced an empty file.')
    const file = join(work, safeFileName(basename(source, ext)) + '.glb')
    if (file !== join(work, 'board.glb')) await rename(join(work, 'board.glb'), file)
    const result = await importAssetFileAsync(file, dir, repos, digest(raw))
    if (!result.ok) return result
    const asset = result.data
    const record = { board, mode, assetId: asset.id, blendSha256: digest(blend), designSha256: designDigest(board) }
    writeAssetFile(join(dir, asset.id + '.blend'), blend)
    writeAssetFile(join(dir, asset.id + '.board.json'), Buffer.from(JSON.stringify(record)))
    return { ok: true, data: { board, mode, asset } }
  } catch (error) {
    return failure(error instanceof Error ? error.message.slice(0, 600) : 'Board import failed.')
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function recordFor(dir: string, input: unknown) {
  const id = assetIdSchema.parse(input)
  const bytes = await readBoundedFile(join(dir, id + '.board.json'), MAX_METADATA + 1024)
  const record = recordSchema.parse(JSON.parse(bytes.toString('utf8')))
  if (record.assetId !== id || designDigest(record.board) !== record.designSha256) throw new Error('Wrong board revision')
  return record
}

export async function readBoard(dir: string, repos: Repositories, input: unknown): Promise<IpcResult<BoardImport | null>> {
  try {
    const { assetId, board, mode } = await recordFor(dir, input)
    const asset = repos.assets.list().find((a) => a.id === assetId)
    return { ok: true, data: asset ? { board, mode, asset } : null }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, data: null }
    return failure('Invalid board metadata. Import the design again.')
  }
}

export async function readBlend(dir: string, input: unknown) {
  const { assetId, blendSha256, board } = await recordFor(dir, input)
  const bytes = await readBoundedFile(join(dir, assetId + '.blend'), MAX_BLEND_BYTES)
  if (digest(bytes) !== blendSha256) throw new Error('The saved Blender project changed.')
  return { bytes, name: safeFileName(board.name) }
}
