/** S11 release fixtures. Each case failed on 15f9efa before the matching fix. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assetUrl, type AssetInfo } from '../../electron/ipc/contract'
import { importAssetFile, readServedAsset } from '../../electron/main/assets/store'
import { openDatabase, type Db } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { sha256 } from '../../electron/main/projects/container'
import { boxGlb } from '../fixtures/gltf'

describe('S11 release fixtures', () => {
  let dir: string
  let assets: string
  let db: Db
  let repos: ReturnType<typeof createRepositories>
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'blaze-release-'))
    assets = join(dir, 'assets')
    mkdirSync(assets)
    db = openDatabase(join(dir, 'test.db'))
    repos = createRepositories(db)
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not serve a file that no import registered', async () => {
    const bytes = boxGlb({ size: [1, 1, 1] })
    const id = sha256(Buffer.from(bytes))
    writeFileSync(join(assets, `${id}.glb`), bytes)
    expect(repos.assets.list()).toEqual([])
    expect(await readServedAsset(assetUrl(id), assets, repos)).toBeNull()
  })

  it('serves a registered file until its bytes change on disk', async () => {
    const source = join(dir, 'pod.glb')
    writeFileSync(source, boxGlb({ size: [1, 1, 1] }))
    const result = importAssetFile(source, assets, repos)
    const { id } = (result as { data: AssetInfo }).data
    expect(await readServedAsset(assetUrl(id), assets, repos)).toEqual(readFileSync(source))
    writeFileSync(join(assets, `${id}.glb`), boxGlb({ size: [9, 9, 9] }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await readServedAsset(assetUrl(id), assets, repos)).toBeNull()
    expect(log).toHaveBeenCalledOnce()
    log.mockRestore()
  })

  it('reads component packs through the bounded reader only', () => {
    const main = readFileSync(join(import.meta.dirname, '../../electron/main/index.ts'), 'utf8')
    const start = main.indexOf('handle(Channels.componentsImportPack')
    const handler = main.slice(start, main.indexOf('\n  })', start))
    expect(handler).toContain('importPackFile(')
    expect(handler).not.toMatch(/\breadFile\(|\bstatSync\(/)
  })
})
