import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PriceService, priceSources, type Fetch, type PriceSource } from '../../electron/main/components/prices'
import { loadBuiltIns } from '../../electron/main/components/seed'
import { openDatabase } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { priceUsd } from '../../src/domain/build-cost'
import { createPricesStore } from '../../src/stores/prices'
import type { DesktopApi } from '../../electron/ipc/contract'

let dir: string
let file: string
const repos = createRepositories(openDatabase(':memory:'))
loadBuiltIns(repos)
const builtIns = () => repos.components.list()
const named = (name: string) => builtIns().find((c) => c.name === name)!
const source = (name: string, over: Partial<PriceSource> = {}) => ({ ...priceSources().find((s) => s.name === name)!, ...over })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prices-'))
  file = join(dir, 'prices.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const at = (iso: string) => () => new Date(iso)
const reply = (body: string, url: string, status = 200) => Object.defineProperty(new Response(body, { status }), 'url', { value: url })
/** A small internet: exact URL → body. Anything else is a 404. */
const web = (pages: Record<string, string>) => vi.fn<Fetch>(async (url) => reply(pages[url] ?? '', url, url in pages ? 200 : 404))
const service = (fetch: Fetch, names: PriceSource[], now = at('2027-01-05T10:00:00Z')) =>
  new PriceService({ file, fetch, components: builtIns, sources: names, now, pauseMs: 0 })

const F35 = 'https://www.3dxr.co.uk/products/t-motor-t-motor-fpv-f35a-6s-am32'
const f35Web = (cents: number, currency = 'USD') => ({
  [`${F35}?country=US`]: `<script>Shopify.currency = {"active":"${currency}","rate":"1.3"};</script>`,
  [`${F35}.js?country=US`]: JSON.stringify({ handle: 'x', title: 'F35A', variants: [{ title: 'Default Title', price: cents }] }),
})

it('every source names a built-in part and a shop page over https', () => {
  const ids = new Map(builtIns().map((c) => [c.id, c.name]))
  const seen = new Set<string>()
  for (const s of priceSources()) {
    expect(ids.get(s.id), s.name).toBe(s.name)
    expect(seen.has(s.id)).toBe(false)
    seen.add(s.id)
    expect(new URL(s.url).protocol).toBe('https:')
  }
  expect(seen.size).toBeGreaterThan(150)
})

it('asks the UK shop for its US list, updates the part and dates it', async () => {
  const fetch = web(f35Web(3100))
  const s = service(fetch, [source('FPV F35A 6S AM32')])
  const before = named('FPV F35A 6S AM32')
  const r = await s.refresh(true)
  expect(r).toMatchObject({ read: 1, failed: [], changes: [{ name: 'FPV F35A 6S AM32', from: 32, to: 31 }] })
  const after = s.overlay(before)
  expect(priceUsd(after)).toBe(31)
  expect(after.specs.price!.reference).toMatchObject({ url: F35, retrieved: '2027-01-05' })
  expect(priceUsd(named('FPV F35A 6S AM32'))).toBe(32) // the stored record stays equal to the seed
  expect(fetch.mock.calls.every(([, init]) => init.credentials === 'omit')).toBe(true)
  // Kept for the next start.
  expect(priceUsd(service(fetch, []).overlay(before))).toBe(31)
})

it('never takes pounds for dollars', async () => {
  const s = service(web(f35Web(2890, 'GBP')), [source('FPV F35A 6S AM32')])
  const r = await s.refresh(true)
  expect(r.read).toBe(0)
  expect(r.failed[0]!.reason).toMatch(/US price list/)
  expect(priceUsd(s.overlay(named('FPV F35A 6S AM32')))).toBe(32)
})

it('reads a whole Shopify shop with two requests and checks its currency', async () => {
  const pages = {
    'https://holybro.com/meta.json': '{"currency":"USD"}',
    'https://holybro.com/products.json?limit=250&page=1': JSON.stringify({ products: [
      { handle: 'm10-gps', title: 'M10 GPS', variants: [{ title: 'a', price: '45.99' }] },
      { handle: 'm9n-gps', title: 'M9N GPS', variants: [{ title: 'a', price: '54.99' }] },
    ] }),
  }
  const fetch = web(pages)
  const r = await service(fetch, [source('M10 GPS'), source('M9N GPS'), source('PX4FLOW')]).refresh(true)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(r.changes.map((c) => [c.name, c.to])).toEqual([['M10 GPS', 45.99]])
  expect(r.failed).toEqual([expect.objectContaining({ name: 'PX4FLOW', reason: 'The shop no longer lists it' })])
  const euros = await service(web({ ...pages, 'https://holybro.com/meta.json': '{"currency":"EUR"}' }), [source('M10 GPS')]).refresh(true)
  expect(euros.failed[0]!.reason).toMatch(/EUR/)
})

it('halves a pair, and prices a part that had no price', async () => {
  const prop = source('P13*4.4 CF propeller')
  const zed = { ...source('ZED Mini'), id: named('ZED X Nano').id, name: 'ZED X Nano' }
  const s = service(web({ [prop.url]: '<h1>P13*4.4</h1>$43.90', [zed.url]: '<h1>Nano</h1>$450' }), [prop, zed])
  const r = await s.refresh(true)
  expect(r.changes).toEqual([
    expect.objectContaining({ name: 'P13*4.4 CF propeller', to: 21.95 }),
    expect.objectContaining({ name: 'ZED X Nano', from: null, to: 450 }),
  ])
})

it('keeps the last price when a page is misread, moved away or down', async () => {
  const [a, b, c] = [source('ZED Mini'), source('MN3110 KV470'), source('OAK-D Lite')]
  const fetch: Fetch = async (url) =>
    url === a.url ? reply('<h1>ZED</h1>$3', url) : url.startsWith(b.url) ? reply('x', 'https://elsewhere.example/') : Promise.reject(new Error('net::ERR_FAILED'))
  const s = service(fetch, [a, b, c])
  const r = await s.refresh(true)
  expect(r.failed.map((f) => f.reason)).toEqual(expect.arrayContaining([
    'Read $3, too far from the last price ($399)', 'Moved to elsewhere.example', 'net::ERR_FAILED']))
  expect(r.checkedAt).toBeNull() // nothing was read: not counted as a check, so the next start tries again
  expect(priceUsd(s.overlay(named('ZED Mini')))).toBe(399)
})

it('stops asking a shop that is down', async () => {
  const fetch = vi.fn<Fetch>(async () => Promise.reject(new Error('net::ERR_TIMED_OUT')))
  const items = priceSources().filter((s) => s.url.includes('luxonis')).slice(0, 12)
  const r = await service(fetch, items).refresh(true)
  expect(fetch).toHaveBeenCalledTimes(5)
  expect(r.failed).toHaveLength(12)
})

it('does not contact a shop that is not on the list', async () => {
  const fetch = web({})
  const r = await service(fetch, [source('ZED Mini', { url: 'https://store.realsenseai.com/x' })]).refresh(true)
  expect(fetch).not.toHaveBeenCalled()
  expect(r.failed[0]!.reason).toBe('Unknown shop')
})

it('reads at most once an hour on its own, and always on request', async () => {
  const fetch = web(f35Web(3100))
  let now = '2027-01-05T10:00:00Z'
  const s = service(fetch, [source('FPV F35A 6S AM32')], () => new Date(now))
  const [first, same] = await Promise.all([s.refresh(false), s.refresh(true)])
  expect(same).toBe(first)
  expect(fetch).toHaveBeenCalledTimes(2)
  now = '2027-01-05T10:59:00Z'
  expect(await s.refresh(false)).toEqual(first)
  expect(fetch).toHaveBeenCalledTimes(2)
  await s.refresh(true)
  expect(fetch).toHaveBeenCalledTimes(4)
  now = '2027-01-05T12:30:00Z'
  await s.refresh(false)
  expect(fetch).toHaveBeenCalledTimes(6)
})

it('an app update with a newer built-in price wins, and a damaged file is ignored', () => {
  const c = named('ZED Mini')
  writeFileSync(file, JSON.stringify({ version: 1, last: null, prices: { [c.id]: { value: 350, url: 'https://x.example/', retrieved: '2026-01-01' } } }))
  expect(priceUsd(service(web({}), []).overlay(c))).toBe(399)
  writeFileSync(file, '{broken')
  expect(priceUsd(service(web({}), []).overlay(c))).toBe(399)
  expect(readFileSync(file, 'utf8')).toBe('{broken')
})

it('leaves components the user owns alone', async () => {
  const mine = repos.components.duplicate(named('ZED Mini').id)
  const s = service(web({ [source('ZED Mini').url]: '<h1>Z</h1>$380' }), [source('ZED Mini')])
  await s.refresh(true)
  expect(priceUsd(s.overlay(mine))).toBe(399)
  repos.components.delete(mine.id)
})

it('the store reloads the library after a read and explains being offline', async () => {
  const reload = vi.fn(async () => {})
  const last = { checkedAt: '2027-01-05T10:00:00Z', read: 3, changes: [], failed: [], notLive: 30 }
  const refreshPrices = vi.fn(async () => ({ ok: true as const, data: last }))
  const api = () => ({ components: { refreshPrices } }) as unknown as DesktopApi
  const store = createPricesStore(api, reload)
  await store.getState().refresh(false)
  expect(refreshPrices).toHaveBeenCalledWith(false)
  expect(reload).toHaveBeenCalledOnce()
  refreshPrices.mockResolvedValue({ ok: true, data: { ...last, read: 0, failed: [{ id: 'a', name: 'A', reason: 'x' }] as never } })
  await store.getState().refresh(true)
  expect(reload).toHaveBeenCalledOnce()
  expect(store.getState()).toMatchObject({ checking: false, error: expect.stringMatching(/No shop could be reached/) })
})
