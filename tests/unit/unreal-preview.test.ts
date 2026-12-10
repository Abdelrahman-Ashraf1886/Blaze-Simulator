import { mkdtemp, rm, rmdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readUnrealPreview } from '../../electron/main/local-unreal'

it('keeps a fresh SITL preview and clears it once the renderer stops updating', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blaze-preview-'))
  const path = join(dir, 'preview.jpg')
  try {
    expect(await readUnrealPreview(path, 3_000)).toBeUndefined()
    await writeFile(path, 'frame')
    expect(await readUnrealPreview(path, 3_000)).toBe('data:image/jpeg;base64,ZnJhbWU=')
    const stale = new Date(Date.now() - 10_000)
    await utimes(path, stale, stale)
    expect(await readUnrealPreview(path, 3_000)).toBeUndefined()
    expect(await readUnrealPreview(path)).toBe('data:image/jpeg;base64,ZnJhbWU=')
  } finally {
    await rm(path, { force: true })
    await rmdir(dir)
  }
})
