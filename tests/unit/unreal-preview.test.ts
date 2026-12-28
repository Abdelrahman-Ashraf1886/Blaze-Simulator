import { mkdtemp, rm, rmdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readUnrealPreview, unrealViewerArgs } from '../../electron/main/local-unreal'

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

it('draws the picture at the chosen size, and at the old size for anything else', () => {
  const size = (height?: unknown) => unrealViewerArgs('model.json', undefined, 'preview.jpg', undefined, height).filter((arg) => arg.startsWith('-Res'))
  expect(size(1080)).toEqual(['-ResX=1920', '-ResY=1080'])
  expect(size(720)).toEqual(['-ResX=1280', '-ResY=720'])
  expect(size()).toEqual(['-ResX=960', '-ResY=540'])
  expect(size('1080 -Exec')).toEqual(['-ResX=960', '-ResY=540'])
})

it('requests shared video only for the local preview and respects the picture setting', () => {
  const args = (path?: string, height?: number, shared?: boolean) =>
    unrealViewerArgs('model.json', undefined, path, undefined, height, shared).filter((arg) => arg.startsWith('-BlazeVideo'))
  expect(args('preview.jpg')).toEqual(['-BlazeVideo=shared', '-BlazeVideoSize=1920x1080'])
  expect(args('preview.jpg', 720)).toEqual(['-BlazeVideo=shared', '-BlazeVideoSize=1280x720'])
  expect(args('preview.jpg', 1080, false)).toEqual([])
  expect(args()).toEqual([])
})
