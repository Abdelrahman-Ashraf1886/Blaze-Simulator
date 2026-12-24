import { describe, expect, it } from 'vitest'
import { amount, headingPrice, pageOffers, pagePrice, pickVariant, plausible, shopifyActiveCurrency, shopifyFeed, shopifyProduct } from '../../src/domain/price-feed'

const jsonLd = (o: unknown) => `<html><script type="application/ld+json">${JSON.stringify(o)}</script><h1>Motor</h1><p>$1.00</p></html>`

describe('amount', () => {
  it('reads one plain positive amount and nothing else', () => {
    expect([amount('1,299.00'), amount('$ 499'), amount(33), amount('54.99')]).toEqual([1299, 499, 33, 54.99])
    for (const bad of ['', '0', '-5', '12-15', '1.299,00', '£20', 'from $9', 0, -1, NaN, null, undefined, {}]) expect(amount(bad)).toBeNull()
  })
})

describe('Shopify', () => {
  it('reads the feed in shop units and one product in cents', () => {
    const feed = shopifyFeed('{"products":[{"handle":"m9n-m10-gps-v2","title":"GPS","variants":[{"title":"M9N","price":"54.99"},{"title":"M10","price":"43.99"}]}]}')
    expect(pickVariant(feed[0]!)).toBe(43.99)
    expect(pickVariant(feed[0]!, 'M9N')).toBe(54.99)
    // As read on 24 December 2026: only the 320 and 380 Kv motors cost $120.
    const motor = shopifyProduct('{"handle":"t-motor-mn505-s","title":"MN505-S","price":9700,"variants":[{"title":"260KV","price":9700},{"title":"320KV","price":12000}]}')
    expect(pickVariant(motor, '320KV')).toBe(120)
    expect(pickVariant(motor, '999KV')).toBeNull()
  })
  it('reads the currency a page is showing', () => {
    expect(shopifyActiveCurrency('<script>Shopify.currency = {"active":"GBP","rate":"1.0"};</script>')).toBe('GBP')
    expect(shopifyActiveCurrency('<meta property="og:price:amount" content="32.00"><meta property="og:price:currency" content="USD">')).toBe('USD')
    expect(shopifyActiveCurrency('<p>$5</p>')).toBeNull()
  })
  it('refuses another format', () => {
    expect(() => shopifyFeed('{}')).toThrow()
    expect(() => shopifyProduct('{"error":"x"}')).toThrow()
  })
})

describe('product pages', () => {
  it('uses the lowest US offer and ignores related products', () => {
    const page = jsonLd({ '@type': 'Product', name: 'Motor', offers: [{ price: '69.90', priceCurrency: 'USD' }, { price: 75, priceCurrency: 'USD' }], isRelatedTo: { offers: { price: 3, priceCurrency: 'USD' } } })
    expect(pageOffers(page)).toHaveLength(2)
    expect(pagePrice(page)).toBe(69.9)
  })
  it('has no US price when the page states another currency, even with a $ on it', () => {
    expect(pagePrice(jsonLd({ offers: { price: 61.9, priceCurrency: 'GBP' } }))).toBeNull()
  })
  it('falls back to the first dollar amount after the heading', () => {
    // Order of the visible text on store.tmotor.com and genstattu.com.
    expect(headingPrice('<p>Free shipping over $200</p><h1>MN3508 KV380</h1><p>$69.90</p><p>$19.99</p>')).toBe(69.9)
    expect(headingPrice('<h1></h1><h1>Tattu 5200mAh</h1><span>SKU: TAA52004S35X6</span><div>$62.99</div>: Free shipping on orders $99+')).toBe(62.99)
    expect(headingPrice('<h1>X</h1><script>var p="$5"</script><b>&#36;1,649.28</b>')).toBe(1649.28)
  })
  it('does not take an add-on, another dollar or a discount for the price', () => {
    expect(headingPrice('<h1>Camera</h1> Polarizer +$50 base $499')).toBe(499)
    expect(headingPrice('<h1>Camera</h1> C$700')).toBeNull()
    expect(headingPrice('<h1>Camera</h1> Sold out')).toBeNull()
    expect(headingPrice('no heading $20')).toBeNull()
  })
})

it('holds back a price far from the last one', () => {
  expect(plausible(33, null)).toBe(true)
  expect(plausible(32, 33)).toBe(true)
  expect(plausible(5, 33)).toBe(false)
  expect(plausible(330, 33)).toBe(false)
})
