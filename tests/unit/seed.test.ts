import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Component, SpecValue } from '../../electron/ipc/component-fields'
import { loadBuiltIns } from '../../electron/main/components/seed'
import { openDatabase } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { toSI, type Unit } from '../../src/domain/units'

const seedPath = join(__dirname, '../../database/seed/components.v1.json')
const seedText = readFileSync(seedPath, 'utf8')
const seed = JSON.parse(seedText) as { components: (Omit<Component, 'origin'> & { id: string })[] }

/** Manufacturer domains the built-in data may cite. */
const ALLOWED_HOSTS = [
  'docs.holybro.com', 'runcam.com', 'holybro.com', 'store.tmotor.com', 'www.apcprop.com', 'genstattu.com',
  'www.radiomasterrc.com',
  'www.genstattu.com', 'shop.luxonis.com', 'docs.luxonis.com', 'www.stereolabs.com', 'support.stereolabs.com', 'docs.stereolabs.com',
  'store.realsenseai.com', 'realsenseai.com', 'www.intelrealsense.com', 'shop.siyi.biz', 'www.siyi.biz', 'siyi.biz', 'shop.runcam.com', 'www.arducam.com',
  'invensense.tdk.com', 'www.te.com', // Pixhawk 6C IMU and barometer makers
]

/** Resellers and articles: never the maker of the part. */
const SHOP_HOSTS = ['www.3dxr.co.uk', '3dxr.co.uk', 'blog.arducam.com']

let repos: ReturnType<typeof createRepositories>
beforeEach(() => {
  repos = createRepositories(openDatabase(':memory:'))
})

describe('built-in components', () => {
  it('load into an empty library as read-only built-ins, and a second start changes nothing', () => {
    expect(loadBuiltIns(repos)).toEqual({ added: seed.components.length, updated: 0, unchanged: 0 })
    const all = repos.components.list()
    expect(all).toHaveLength(seed.components.length)
    expect(all.every((c) => c.origin === 'built-in')).toBe(true)
    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 0, unchanged: seed.components.length })
  })

  it('covers every main category, cameras included', () => {
    expect(seed.components.length).toBeGreaterThanOrEqual(190)
    expect(seed.components.filter((c) => c.category === 'camera').length).toBeGreaterThanOrEqual(45)
    const categories = new Set(seed.components.map((c) => c.category))
    for (const c of ['motor', 'propeller', 'battery', 'esc', 'flight-controller', 'power-module', 'peripheral', 'camera']) {
      expect(categories, c).toContain(c)
    }
  })

  it('cites a manufacturer or shop page, with the date read, for every single value', () => {
    for (const c of seed.components) {
      const values = Object.entries(c.specs) as [string, SpecValue][]
      expect(values.length, c.name).toBeGreaterThanOrEqual(1)
      for (const [key, v] of values) {
        const where = `${c.name}.${key}`
        expect(v.reference?.retrieved, where).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        const url = new URL(v.reference!.url!)
        expect(url.protocol, where).toBe('https:')
        expect(v.source, where).toBe(SHOP_HOSTS.includes(url.host) ? 'shop' : 'manufacturer')
        if (url.href !== 'https://cdn.shopify.com/s/files/1/0088/4293/6379/files/X4R_X4RSB_CPPM_Manual.pdf') {
          expect([...ALLOWED_HOSTS, ...SHOP_HOSTS], where).toContain(url.host)
        }
      }
    }
  })

  it('prices are plausible US dollars and name the shop page', () => {
    const priced = seed.components.filter((c) => c.specs.price)
    expect(priced.length).toBeGreaterThanOrEqual(175)
    for (const c of priced) {
      const p = c.specs.price as { value: number; unit: string } & SpecValue
      expect(p.unit, c.name).toBe('USD')
      expect(p.value > 1 && p.value < 2000, c.name).toBe(true)
      expect(p.reference?.locator, c.name).toBe('Shop price')
    }
  })

  it('stereo cameras state fields of view and depth ranges that make sense', () => {
    for (const c of seed.components.filter((x) => x.category === 'camera')) {
      const n = (k: string) => c.specs[k]?.value as number | undefined
      for (const k of ['hfov', 'vfov', 'dfov', 'depthHfov', 'depthVfov']) if (n(k) !== undefined) expect(n(k)! > 30 && n(k)! < 180, `${c.name}.${k}`).toBe(true)
      if (n('dfov') && n('hfov')) expect(n('dfov')!, c.name).toBeGreaterThan(n('hfov')!)
      if (n('hfov') && n('vfov')) expect(n('hfov')!, c.name).toBeGreaterThan(n('vfov')!)
      if (n('depthMin') && n('depthMax')) expect(n('depthMax')!, c.name).toBeGreaterThan(n('depthMin')!)
    }
  })

  it('manufacturer test tables are internally consistent (power = voltage × current within rounding)', () => {
    const motors = seed.components.filter((c) => c.specs.thrustTable)
    expect(motors.length).toBeGreaterThan(0)
    for (const m of motors) {
      const rows = (m.specs.thrustTable!.value as { rows: Record<string, number>[] }).rows
      expect(rows.length, m.name).toBeGreaterThan(0)
      for (const r of rows) {
        expect(Math.abs(r.voltage! * r.current! - r.power!), `${m.name} ${JSON.stringify(r)}`).toBeLessThan(0.011)
        expect(r.thrust! > 0 && r.rpm! > 0 && r.throttle! > 0 && r.throttle! <= 100).toBe(true)
      }
    }
  })

  it('APC performance tables are static rows whose duplicated columns agree within the printed rounding', () => {
    const props = seed.components.filter((c) => c.specs.performanceTable)
    expect(props.map((p) => p.name).sort()).toEqual(['10x4.5MR', '11x4.5MR', '12x4.5MR'])
    for (const p of props) {
      const t = p.specs.performanceTable!.value as { units: Record<string, Unit>; rows: Record<string, number>[] }
      const dia = p.specs.diameter as { value: number; unit: Unit }
      const D = toSI(dia.value, dia.unit)
      expect(t.rows.length, p.name).toBeGreaterThan(10)
      for (const r of t.rows) {
        const where = `${p.name} @ ${r.rpm} rpm`
        expect(r.airspeed === 0 && r.advanceRatio === 0, where).toBe(true)
        // Imperial and SI columns: each printed to 3 decimals; APC's own conversion adds up to ~0.05 %.
        const near = (a: number, b: number, rounding: number) => Math.abs(a - b) <= rounding + 0.0005 * Math.abs(b)
        expect(near(toSI(r.powerImperial!, 'hp'), r.power!, 0.0005 * 745.7 + 0.0005), where).toBe(true)
        expect(near(toSI(r.thrustImperial!, 'lbf'), r.thrust!, 0.0005 * 4.45 + 0.0005), where).toBe(true)
        expect(near(toSI(r.torqueImperial!, 'in·lbf'), r.torque!, 0.0005 * 0.113 + 0.0005), where).toBe(true)
        // Ct/Cp definitions (file header): P = T·n·D·Cp/Ct, independent of the air density (sea-level ISA per APC's FAQ).
        const n = r.rpm! / 60
        expect(Math.abs((r.thrust! * n * D * r.cp!) / r.ct! / r.power! - 1), where).toBeLessThan(0.01)
      }
    }
  })

  it('adds the RP3 V2 when refreshing a version 7 library and leaves its current draw unknown', () => {
    const previous = JSON.parse(seedText) as typeof seed & { seedVersion: number }
    expect(previous.seedVersion).toBe(13)
    previous.seedVersion = 7
    const receiver = previous.components.find((c) => c.name === 'RP3 V2 ExpressLRS 2.4GHz Nano Receiver')!
    previous.components = previous.components.filter((c) => c.id !== receiver.id)
    loadBuiltIns(repos, JSON.stringify(previous))

    expect(loadBuiltIns(repos)).toEqual({ added: 1, updated: 0, unchanged: previous.components.length })
    const stored = repos.components.get(receiver.id)
    expect(stored.specs.requiredPort?.value).toBe('uart')
    expect(stored.specs.supplyCurrent).toBeUndefined()
  })

  it('corrects the Gens ace 3600 battery mass when refreshing a version 8 library', () => {
    const previous = JSON.parse(seedText) as typeof seed & { seedVersion: number }
    previous.seedVersion = 8
    const battery = previous.components.find((c) => c.id === 'f9dce680-adf3-5e24-a58f-891aa138ae8a')!
    const mass = battery.specs.mass!
    battery.specs.mass = { ...mass, value: 215, reference: { ...mass.reference, locator: 'Specifications table' }, condition: 'Net weight ±20 g' }
    loadBuiltIns(repos, JSON.stringify(previous))
    expect(repos.components.get(battery.id).specs.mass?.value).toBe(215)

    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 1, unchanged: previous.components.length - 1 })
    expect(repos.components.get(battery.id).specs.mass).toMatchObject({
      value: 312, unit: 'g', source: 'manufacturer',
      reference: { url: mass.reference!.url, locator: 'Product description, Weight' },
    })
    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 0, unchanged: previous.components.length })
  })

  it('adds APC blade stations and Tekko32 AM32 firmware when refreshing a version 9 library', () => {
    const previous = JSON.parse(seedText) as typeof seed & { seedVersion: number }
    previous.seedVersion = 9
    const addedFields = {
      '10x4.5MR': 'bladeStations',
      '11x4.5MR': 'bladeStations',
      '12x4.5MR': 'bladeStations',
      'Tekko32 F4 4in1 50A ESC (AM32)': 'firmware',
      'Tekko32 F4 45A ESC (AM32)': 'firmware',
    } as const
    for (const [name, key] of Object.entries(addedFields)) {
      const entry = previous.components.find((c) => c.name === name)!
      delete entry.specs[key]
    }
    loadBuiltIns(repos, JSON.stringify(previous))

    const apc10 = previous.components.find((c) => c.name === '10x4.5MR')!
    const fill = { value: 250e6, unit: 'Pa', source: 'measured' } as const
    repos.components.setFill(apc10.id, 'flexuralStrength', fill)

    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 5, unchanged: previous.components.length - 5 })
    for (const [name, key] of Object.entries(addedFields)) {
      const current = seed.components.find((c) => c.name === name)!
      expect(repos.components.get(current.id).specs[key]).toEqual(current.specs[key])
    }
    expect(repos.components.get(apc10.id).fills?.flexuralStrength).toEqual(fill)
    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 0, unchanged: previous.components.length })
  })

  it('has stable, unique ids', () => {
    const ids = seed.components.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('the three APC propellers state their moment of inertia, each between 0.15 and 1/3 of m R²', () => {
    const expected = [
      ['10x4.5MR', 0.000044, 'https://www.apcprop.com/propeller-technical-data-files/10x45MR-PERF.PE0'],
      ['11x4.5MR', 0.000067, 'https://www.apcprop.com/propeller-technical-data-files/11x45MR-PERF.PE0'],
      ['12x4.5MR', 0.000103, 'https://www.apcprop.com/propeller-technical-data-files/12x45MR-PERF.PE0'],
    ] as const
    for (const [name, value, url] of expected) {
      const p = seed.components.find((c) => c.name === name)!
      const j = p.specs.momentOfInertia as {
        value: number
        unit: Unit
        source: string
        reference?: { url?: string; retrieved?: string; locator?: string }
        condition?: string
      }
      expect(j, name).toMatchObject({
        value,
        unit: 'kg·m²',
        source: 'manufacturer',
        reference: { url, retrieved: '2026-12-10', locator: 'INERTIA AND AREA DATA' },
      })
      const mass = p.specs.mass as { value: number; unit: Unit }
      const dia = p.specs.diameter as { value: number; unit: Unit }
      const m = toSI(mass.value, mass.unit)
      const r = toSI(dia.value, dia.unit) / 2
      const ratio = toSI(j.value, j.unit) / (m * r * r)
      expect(ratio, name).toBeGreaterThan(0.15)
      expect(ratio, name).toBeLessThan(1 / 3)
    }
  })

  it('adds the new sensor specifications to a version 4 library and preserves user gap-fills', () => {
    const previous = JSON.parse(seedText) as typeof seed & { seedVersion: number }
    previous.seedVersion = 4
    const addedFields = {
      'Pixhawk 6C': ['imuName', 'gyroNoiseDensity', 'accelNoiseDensity', 'baroRmsNoise'],
      'M10 GPS': ['gpsHorizontalCep'],
      'M9N GPS': ['gpsHorizontalCep'],
    }
    const changed = Object.entries(addedFields).map(([name, keys]) => {
      const part = previous.components.find((c) => c.name === name)!
      for (const key of keys) delete part.specs[key]
      return { id: part.id, keys }
    })

    loadBuiltIns(repos, JSON.stringify(previous))
    const gps = previous.components.find((c) => c.name === 'M10 GPS')!
    const fill = { value: 2.5, unit: 'm', source: 'measured' } as const
    repos.components.setFill(gps.id, 'gpsHorizontalCep', fill)
    const before = new Map(repos.components.list().map((c) => [c.id, c.revision]))
    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 3, unchanged: seed.components.length - 3 })
    for (const { id, keys } of changed) {
      const part = repos.components.get(id)
      const source = seed.components.find((c) => c.id === id)!
      expect(part.revision).toBe(before.get(id)! + 1)
      for (const key of keys) expect(part.specs[key]).toEqual(source.specs[key])
    }
    expect(repos.components.get(gps.id).fills?.gpsHorizontalCep).toEqual(fill)
    expect(loadBuiltIns(repos)).toEqual({ added: 0, updated: 0, unchanged: seed.components.length })
  })

  it('a corrected seed updates the built-in in place; user copies and same-id user records are left alone', () => {
    loadBuiltIns(repos)
    const px = repos.components.list().find((c) => c.name === 'Pixhawk 6C')!
    const copy = repos.components.duplicate(px.id)
    const corrected = JSON.parse(seedText)
    const entry = corrected.components.find((c: { id: string }) => c.id === px.id)
    entry.notes = 'Corrected note'
    expect(loadBuiltIns(repos, JSON.stringify(corrected))).toMatchObject({ updated: 1, added: 0 })
    const after = repos.components.get(px.id)
    expect(after).toMatchObject({ notes: 'Corrected note', revision: px.revision + 1, origin: 'built-in' })
    expect(repos.components.get(copy.id).notes).toBe(px.notes)

    // An id held by a user's own record (e.g. imported from a pack) is never overwritten.
    const fresh = createRepositories(openDatabase(':memory:'))
    fresh.components.create({ ...entry, notes: 'mine' }, 'imported', px.id)
    loadBuiltIns(fresh, JSON.stringify(corrected))
    expect(fresh.components.get(px.id)).toMatchObject({ origin: 'imported', notes: 'mine' })
  })
})
