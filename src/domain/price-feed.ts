/**
 * Reads US prices out of shop pages. Pure: the caller does the network part
 * (electron/main/components/prices.ts).
 *
 * A price counts only when the shop itself says it is in US dollars. Nothing is
 * converted from another currency and nothing is guessed from a bare number.
 */

/** A price as the shop published it. */
export interface Offer {
  value: number
  currency: string
  /** Product or option name, when the page gives one. */
  name?: string
}

export interface FeedProduct {
  handle: string
  title: string
  variants: { title: string; value: number }[]
}

/** Shopify `/products.json`. The feed has no currency: read it from `/meta.json`. */
export function shopifyFeed(text: string): FeedProduct[] {
  const data = JSON.parse(text) as { products?: unknown }
  if (!Array.isArray(data.products)) throw new Error('Not a Shopify product feed')
  return data.products.flatMap((p: Record<string, unknown>) =>
    typeof p.handle === 'string' && Array.isArray(p.variants)
      ? [{
          handle: p.handle,
          title: String(p.title ?? ''),
          variants: p.variants.flatMap((v: Record<string, unknown>) => {
            const value = amount(v.price)
            return value === null ? [] : [{ title: String(v.title ?? ''), value }]
          }),
        }]
      : [],
  )
}

export const shopifyCurrency = (text: string): string => String((JSON.parse(text) as { currency?: unknown }).currency ?? '')

/** "1,299.00", "$ 499", 499 → number. Null for anything that is not one plain positive amount. */
export function amount(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null
  if (typeof raw !== 'string') return null
  const m = /^\s*\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*$/.exec(raw)
  const value = m ? Number(m[1]!.replaceAll(',', '') + (m[2] ?? '')) : NaN
  return value > 0 ? value : null
}

/** Prices a product page publishes for machines: schema.org JSON-LD, then price meta tags and microdata. */
export function pageOffers(html: string): Offer[] {
  const offers: Offer[] = []
  for (const m of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]!.trim()), undefined, offers)
    } catch {
      // A broken block on the page is not a price.
    }
  }
  if (offers.length > 0) return offers
  const meta = (name: string) => {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
      if (attribute(tag, 'property') === name || attribute(tag, 'name') === name || attribute(tag, 'itemprop') === name) return attribute(tag, 'content')
    }
    return undefined
  }
  for (const [price, currency] of [['og:price:amount', 'og:price:currency'], ['product:price:amount', 'product:price:currency'], ['price', 'priceCurrency']] as const) {
    const value = amount(meta(price))
    const unit = meta(currency)
    if (value !== null && unit) return [{ value, currency: unit.toUpperCase() }]
  }
  return []
}

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined)

function walk(node: unknown, name: string | undefined, out: Offer[], depth = 0): void {
  if (depth > 12 || node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const n of node) walk(n, name, out, depth + 1)
    return
  }
  const o = node as Record<string, unknown>
  const own = typeof o.name === 'string' ? o.name : name
  const currency = o.priceCurrency
  if (typeof currency === 'string') {
    const value = amount(o.price ?? o.lowPrice)
    if (value !== null) out.push({ value, currency: currency.toUpperCase(), ...(own && { name: own }) })
  }
  for (const [key, value] of Object.entries(o)) {
    // Prices of other products shown on the page are not this product's.
    if (key !== 'isRelatedTo' && key !== 'isSimilarTo' && key !== 'review') walk(value, own, out, depth + 1)
  }
}

/** Shopify `/products/<handle>.js`: whole cents, in the currency of the visitor's country. */
export function shopifyProduct(text: string): FeedProduct {
  const p = JSON.parse(text) as { handle?: unknown; title?: unknown; variants?: unknown }
  if (typeof p.handle !== 'string' || !Array.isArray(p.variants)) throw new Error('Not a Shopify product')
  return {
    handle: p.handle,
    title: String(p.title ?? ''),
    variants: p.variants.flatMap((v: Record<string, unknown>) =>
      typeof v.price === 'number' && Number.isInteger(v.price) && v.price > 0 ? [{ title: String(v.title ?? ''), value: v.price / 100 }] : [],
    ),
  }
}

/** The currency a Shopify page says it is showing. */
export const shopifyActiveCurrency = (html: string): string | null =>
  /Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/.exec(html)?.[1] ?? pageOffers(html)[0]?.currency ?? null

/** The named variant, or the lowest price when no variant is named. */
export function pickVariant(product: FeedProduct, option?: string): number | null {
  const offered = option ? product.variants.filter((v) => v.title === option) : product.variants
  return offered.length > 0 ? Math.min(...offered.map((v) => v.value)) : null
}

/**
 * The first dollar amount after the page's main heading. Only for shops known to
 * sell in US dollars (`price-sources.v1.json`), when the page publishes no offer data.
 * "C$", "+$50" and similar are not the price.
 */
export function headingPrice(html: string): number | null {
  const body = html.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
  const heading = /<h1\b[^>]*>(?=[\s\S]*?<\/h1>)[\s\S]*?[^\s<>][\s\S]*?<\/h1>/i.exec(body)
  if (!heading) return null
  const text = body.slice(heading.index + heading[0].length).replace(/<[^>]+>/g, ' ').replace(/&#36;|&dollar;/g, '$').replace(/&nbsp;|\s+/g, ' ')
  const m = /(?:^|[^A-Za-z+\-–$])(?:US ?)?\$ ?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d%])/.exec(text.slice(0, 1500))
  return m ? amount(m[1]) : null
}

/** The lowest US dollar offer on a product page, or null. A page that states another currency has no US price. */
export function pagePrice(html: string): number | null {
  const offers = pageOffers(html)
  if (offers.length === 0) return headingPrice(html)
  const usd = offers.filter((o) => o.currency === 'USD')
  return usd.length > 0 ? Math.min(...usd.map((o) => o.value)) : null
}

/** A new price this far from the last one is more likely a misread page than a sale. */
export const PLAUSIBLE = { min: 0.4, max: 2.5 }
export const plausible = (next: number, last: number | null) =>
  next < 100_000 && (last === null || (next >= last * PLAUSIBLE.min && next <= last * PLAUSIBLE.max))
