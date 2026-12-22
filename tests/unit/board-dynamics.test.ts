import { describe, expect, it } from 'vitest'
import { boardHeating, buckResponse, type BuckCase, type ThermalCase } from '../../src/domain/board-dynamics'
import { calculateBoardPower } from '../../src/domain/board-power'

// The same two 30 mm rails and four pads as demo.kicad_pcb.
function dcCase(tempC = 20, amps = [10]) {
  const nets = ['VBAT', 'GND']
  const result = calculateBoardPower({
    name: 'demo', sourceSha256: 'a'.repeat(64), widthMm: 40, heightMm: 20, thicknessMm: 1.6,
    warnings: [], components: [], silkscreen: [], unsupportedNets: [],
    tracks: nets.map((net, i) => ({
      net, layer: 'F.Cu', x1: -15, x2: 15, y1: 3 - i * 6, y2: 3 - i * 6, lengthMm: 30, widthMm: 2,
    })),
    pads: [-15, 15].flatMap((x, j) => nets.map((net, i) => ({
      id: `J${j + 1}.${i + 1}`, net, layers: ['F.Cu'], x, y: 3 - i * 6,
    }))),
  }, {
    positivePad: 'J1.1', returnPad: 'J1.2', voltageV: 16, copperUm: 35, tempC,
    loads: amps.map(currentA => ({ positivePad: 'J2.1', returnPad: 'J2.2', currentA })),
  })
  if (!result.ok) throw new Error(result.problem)
  return result
}
const thermal: ThermalCase = { contactMohm: 1, thermalKPerW: 10, capacityJPerK: 2, durationS: 20, limitC: 80 }
const buck: BuckCase = {
  inputV: 24, frequencyKhz: 400, inductanceUh: 10, capacitanceUf: 100,
  esrMohm: 10, stepA: 1, windowUs: 10, peakLimitA: 20, transferMohm: 5,
}

describe('board and contact heating', () => {
  it('conserves energy including shared supply and return contacts', () => {
    const h = boardHeating(dcCase(20, [7, 3]), 16, 20, thermal)
    if (!h.ok) throw new Error(h.problem)
    expect(h.contactW).toBeCloseTo(4 * .001 * 10 ** 2, 10)
    const base = 2 * 100 * .03 / (58 * .070)
    const g = .1 - .00393 * base
    const final = (base + .4) / g
    expect(h.steadyC).toBeCloseTo(20 + final, 10)
    expect(h.endC).toBeCloseTo(20 + final * (1 - Math.exp(-10 * g)), 10)
    expect(h.tauS).toBeCloseTo(2 / g, 10)
    expect(h.copperW).toBeCloseTo(base * (1 + .00393 * (h.endC - 20)), 10)
    expect(h.temperatures[0]).toBe(20)
    expect(h.temperatures.at(-1)).toBeCloseTo(h.endC, 10)
    expect(h.minLoadV * 10 + h.copperW + h.contactW).toBeCloseTo(160, 10)
    expect(h.efficiencyPct).toBeCloseTo(h.minLoadV / 16 * 100, 10)
  })

  it('uses the copper reference of 20 °C even for a hot start and warns before the limit', () => {
    const h = boardHeating(dcCase(60), 16, 60, { ...thermal, durationS: 1, limitC: 70 })
    if (!h.ok) throw new Error(h.problem)
    const base = dcCase(20).copperLossW
    expect(h.copperW).toBeCloseTo(base * (1 + .00393 * (h.endC - 20)), 10)
    expect(h.steadyC).toBeNull()
    expect(h.limitS).toBeGreaterThan(1)
    const late = boardHeating(dcCase(60), 16, 60, { ...thermal, durationS: h.limitS! + .001, limitC: 70 })
    expect(late).toMatchObject({ ok: false, problem: expect.stringMatching(/limit reached/) })
  })

  it('withholds results for thermal runaway, insufficient voltage, invalid inputs and changed feed', () => {
    const dc = dcCase()
    for (const patch of [{ thermalKPerW: 200 }, { contactMohm: 500, durationS: .1 },
      { contactMohm: 0 }, { capacityJPerK: -1 }, { durationS: NaN }, { limitC: 151 }])
      expect(boardHeating(dc, 16, 20, { ...thermal, ...patch }).ok).toBe(false)
    expect(boardHeating(dc, 12, 20, thermal).ok).toBe(false)
  })
})

describe('switched buck and first conducted harmonic', () => {
  it('matches independent direct integration of iL and vC with a 10 → 11 A step', () => {
    // scipy solve_ivp, rtol 1e-12, atol 1e-14, separate ON/OFF intervals.
    // Solve iL(T)=iL(0), vC(T)=vC(0) before changing the load. Sample each
    // half at 16,385 points and integrate the gated current by trapezoids.
    const b = buckResponse(dcCase(), 16, buck)
    if (!b.ok) throw new Error(b.problem)
    expect(b.duty).toBeCloseTo(2 / 3, 10)
    expect(b.rippleA).toBeCloseTo(1.33348752315, 8)
    expect(b.rippleV).toBeCloseTo(.01333641891, 7)
    expect(b.peakA).toBeCloseTo(10.71724217262, 8)
    expect(b.minFeedV).toBeCloseTo(15.88699742737, 8)
    expect(b.minLoadV).toBeCloseTo(b.minFeedV - 11 * .06 / (58 * .070), 8)
    expect(b.cycleMinima).toHaveLength(4)
    expect(b.cycleMinima[0]).toBeCloseTo(15.95937032632, 8)
    expect(b.fundamentalArms).toBeCloseTo(3.9081872645, 4)
    expect(b.interferenceVrms).toBeCloseTo(.01954093632, 6)
    expect(b.dbuV).toBeCloseTo(85.81890739, 3)
  })

  it('separates measured transfer from switch current and handles a partial PWM window', () => {
    const dc = dcCase()
    const a = buckResponse(dc, 16, { ...buck, windowUs: .0001 })
    const b = buckResponse(dc, 16, { ...buck, transferMohm: 10 })
    if (!a.ok || !b.ok) throw new Error('No switching result')
    expect(a.cycleMinima).toHaveLength(1)
    // Initial 10 mV ESR step and the first 0.1 ns of LC motion.
    const initialV = 15.99425695084 - .01
    const slope = (9.33316361369 - 11) / .0001 + .01 * (24 - initialV) / .00001
    expect(a.minFeedV).toBeCloseTo(initialV + slope * 1e-10, 9)
    expect(a.fundamentalArms).toBe(b.fundamentalArms)
    expect(b.dbuV - a.dbuV).toBeCloseTo(20 * Math.log10(2), 10)
  })

  it('rejects non-buck, under-resolved, current-limited and discontinuous operating points', () => {
    const dc = dcCase()
    for (const patch of [{ inputV: 16 }, { esrMohm: 1000 }, { frequencyKhz: 5 }, { windowUs: 321 },
      { peakLimitA: 10.71 }, { stepA: -2 }, { transferMohm: Infinity }, { inductanceUh: 0 }])
      expect(buckResponse(dc, 16, { ...buck, ...patch }).ok).toBe(false)
    expect(buckResponse(dcCase(20, [.1]), 16, buck).ok).toBe(false)
  })
})
