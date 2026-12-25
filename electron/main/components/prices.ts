/**
 * Keeps the prices of built-in components current from the shops they came from.
 *
 * `price-sources.v1.json` maps a component to its product page. A refresh reads
 * those pages, keeps every price it can confirm in US dollars, and stores it with
 * its date in `prices.json` beside the database. A page that cannot be read or
 * looks wrong changes nothing: the last known price and its date stay.
 *
 * Built-in records themselves stay equal to the seed (`seed.ts` rewrites them at
 * every start); the live price is laid over them when they are read.
 *
 * Privacy: plain GET requests to the shops, without cookies. Nothing about the
 * user or their projects is sent.
 */
import { readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import sourcesText from '../../../database/seed/price-sources.v1.json?raw'
import {
  pagePrice,
  pickVariant,
  plausible,
  shopifyActiveCurrency,
  shopifyCurrency,
  shopifyFeed,
  shopifyProduct,
  type FeedProduct,
} from '../../../src/domain/price-feed'
import type { Component, SpecValue } from '../../ipc/component-fields'
import type { PriceRefresh } from '../../ipc/contract'

export interface PriceSource {
  id: string
  name: string
  url: string
  option?: string
  pieces?: number
}
interface LivePrice {
  value: number
  url: string
  /** Day it was read, YYYY-MM-DD. */
  retrieved: string
}
interface Stored {
  version: 1
  last: PriceRefresh
  prices: Record<string, LivePrice>
}

/** How each shop is read. A shop that is not here is never contacted. */
const SHOPS: Record<string, 'shopify-usd' | 'shopify-us-market' | 'page'> = {
  'holybro.com': 'shopify-usd',
  'runcam.com': 'shopify-usd',
  // A UK shop: visitors outside the United States see pounds, so its US price list is asked for by name.
  'www.3dxr.co.uk': 'shopify-us-market',
  'store.tmotor.com': 'page',
  'shop.luxonis.com': 'page',
  'www.stereolabs.com': 'page',
  'genstattu.com': 'page',
  'shop.siyi.biz': 'page',
  'www.arducam.com': 'page',
}
const TIMEOUT_MS = 20_000
const PAUSE_MS = 250
const GIVE_UP_AFTER = 5
const MAX_BYTES = 12_000_000
const USER_AGENT = 'BlazeUAV price refresh (+https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator)'
/** Starting the app again within this time does not read the shops again. */
export const FRESH_MS = 60 * 60 * 1000

export const priceSources = (): PriceSource[] => (JSON.parse(sourcesText) as { sources: PriceSource[] }).sources

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export class PriceService {
  private stored: Stored
  private running: Promise<PriceRefresh> | null = null

  constructor(
    private readonly options: {
      file: string
      fetch: Fetch
      /** Built-in records as stored, without live prices. */
      components: () => Component[]
      sources?: PriceSource[]
      now?: () => Date
      pauseMs?: number
    },
  ) {
    this.stored = load(options.file)
  }

  /** The record with its live price, when that is at least as recent as the built-in one. */
  overlay = (c: Component): Component => {
    const live = c.origin === 'built-in' ? this.stored.prices[c.id] : undefined
    if (!live) return c
    const own = c.specs.price as (SpecValue & { condition?: string }) | undefined
    if (own?.reference && 'retrieved' in own.reference && String(own.reference.retrieved) > live.retrieved) return c
    const price = {
      ...(own ?? { source: new URL(live.url).host === 'www.3dxr.co.uk' ? 'shop' : 'manufacturer' }),
      value: live.value,
      unit: 'USD',
      reference: { url: live.url, retrieved: live.retrieved, locator: 'Shop price' },
    } as SpecValue
    return { ...c, specs: { ...c.specs, price } }
  }

  /** Reads every shop. Without `force`, a check in the last hour is returned instead. Calls made meanwhile share one run. */
  refresh(force: boolean): Promise<PriceRefresh> {
    if (this.running) return this.running
    const now = this.options.now?.() ?? new Date()
    const { checkedAt } = this.stored.last
    const age = checkedAt ? now.getTime() - Date.parse(checkedAt) : NaN
    if (!force && age >= 0 && age < FRESH_MS) return Promise.resolve(this.stored.last)
    this.running = this.run(now).finally(() => (this.running = null))
    return this.running
  }

  private async run(now: Date): Promise<PriceRefresh> {
    const known = new Map(this.options.components().map((c) => [c.id, c]))
    const sources = (this.options.sources ?? priceSources()).filter((s) => known.get(s.id)?.origin === 'built-in')
    const byHost = new Map<string, PriceSource[]>()
    for (const s of sources) byHost.set(new URL(s.url).host, [...(byHost.get(new URL(s.url).host) ?? []), s])

    const result: PriceRefresh = { checkedAt: now.toISOString(), read: 0, changes: [], failed: [], notLive: known.size - sources.length }
    const prices = { ...this.stored.prices }
    const retrieved = now.toISOString().slice(0, 10)
    await Promise.all(
      [...byHost].map(async ([host, items]) => {
        const read = this.reader(host)
        let misses = 0
        for (const s of items) {
          try {
            // A shop that is down is not asked for every part in turn.
            if (misses >= GIVE_UP_AFTER) throw new Error('The shop did not answer')
            const pack = await read(s)
            if (pack === null) throw new Error('No US dollar price on the page')
            const value = Math.round((pack / (s.pieces ?? 1)) * 100) / 100
            const before = known.get(s.id)!
            const last = number(this.overlay(before).specs.price?.value)
            if (!plausible(value, last)) throw new Error(`Read $${value}, too far from the last price ($${last})`)
            prices[s.id] = { value, url: s.url, retrieved }
            result.read++
            misses = 0
            if (last !== value) result.changes.push({ id: s.id, name: before.name, from: last, to: value })
          } catch (e) {
            misses++
            result.failed.push({ id: s.id, name: s.name, reason: (e as Error).message })
          }
        }
      }),
    )
    // Offline: nothing was read, so this is not a check.
    if (result.read === 0) return { ...result, checkedAt: this.stored.last.checkedAt }
    this.stored = { version: 1, last: result, prices }
    const temporary = this.options.file + '.new'
    await writeFile(temporary, JSON.stringify(this.stored), 'utf8')
    await rename(temporary, this.options.file)
    return result
  }

  /** Reads one shop's prices; shared requests are made once. Null when the page shows no US price. */
  private reader(host: string): (s: PriceSource) => Promise<number | null> {
    const kind = SHOPS[host]
    if (kind === 'page') {
      const pages = new Map<string, Promise<string>>()
      return async ({ url }) => {
        if (!pages.has(url)) pages.set(url, this.get(url, host))
        return pagePrice(await pages.get(url)!)
      }
    }
    if (kind === 'shopify-usd') {
      let feed: Promise<Map<string, FeedProduct>> | undefined
      return async (s) => {
        const products = await (feed ??= this.feed(host))
        const product = products.get(handleOf(s.url))
        if (!product) throw new Error('The shop no longer lists it')
        return pickVariant(product, s.option)
      }
    }
    if (kind === 'shopify-us-market') {
      let currency: Promise<string | null> | undefined
      const products = new Map<string, Promise<string>>()
      return async (s) => {
        currency ??= this.get(`${s.url}?country=US`, host).then(shopifyActiveCurrency)
        if ((await currency) !== 'USD') throw new Error('The shop did not show its US price list')
        const url = `${s.url}.js?country=US`
        if (!products.has(url)) products.set(url, this.get(url, host))
        return pickVariant(shopifyProduct(await products.get(url)!), s.option)
      }
    }
    return () => Promise.reject(new Error('Unknown shop'))
  }

  private async feed(host: string): Promise<Map<string, FeedProduct>> {
    const currency = shopifyCurrency(await this.get(`https://${host}/meta.json`, host))
    if (currency !== 'USD') throw new Error(`The shop sells in ${currency || 'an unknown currency'}`)
    const all = new Map<string, FeedProduct>()
    for (let page = 1; page <= 8; page++) {
      const products = shopifyFeed(await this.get(`https://${host}/products.json?limit=250&page=${page}`, host))
      for (const p of products) all.set(p.handle, p)
      if (products.length < 250) break
    }
    return all
  }

  private async get(url: string, host: string): Promise<string> {
    const response = await this.options.fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      credentials: 'omit',
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US' },
    })
    const landed = response.url ? new URL(response.url) : null
    if (landed && (landed.protocol !== 'https:' || landed.host !== host)) throw new Error(`Moved to ${landed.host}`)
    if (!response.ok) throw new Error(`The shop answered ${response.status}`)
    const text = await response.text()
    if (text.length > MAX_BYTES) throw new Error('The page is too large')
    await new Promise((r) => setTimeout(r, this.options.pauseMs ?? PAUSE_MS))
    return text
  }
}

const NEVER: PriceRefresh = { checkedAt: null, read: 0, changes: [], failed: [], notLive: 0 }
const number = (v: unknown): number | null => (typeof v === 'number' ? v : null)
const handleOf = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')

function load(file: string): Stored {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Stored
    if (s.version !== 1 || typeof s.prices !== 'object' || s.prices === null) throw new Error('Unknown format')
    const prices = Object.fromEntries(
      Object.entries(s.prices).filter(([, p]) =>
        p && typeof p.value === 'number' && p.value > 0 && Number.isFinite(p.value) && /^https:\/\//.test(p.url) && /^\d{4}-\d\d-\d\d$/.test(p.retrieved)),
    )
    const { last } = s
    const whole = last && Array.isArray(last.changes) && Array.isArray(last.failed) && !Number.isNaN(Date.parse(String(last.checkedAt)))
    return { version: 1, last: whole ? last : NEVER, prices }
  } catch {
    // Missing or damaged: the built-in prices are used until the next refresh.
    return { version: 1, last: NEVER, prices: {} }
  }
}
