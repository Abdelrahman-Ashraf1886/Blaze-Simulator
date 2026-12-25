import type { BoardPowerResult } from './board-power'
import { COPPER_ALPHA_20C } from './electrical'

type Distribution = Extract<BoardPowerResult, { ok: true }>
const positive = (v: number) => Number.isFinite(v) && v > 0
const failure = (problem: string) => ({ ok: false as const, problem })
const validFeed = (dc: Distribution, voltage: number) =>
  positive(voltage) && positive(dc.currentA) && positive(dc.copperLossW) && dc.loads.length > 0 &&
  Math.abs(dc.boardInputW / (voltage * dc.currentA) - 1) < 1e-8 &&
  dc.loads.every(l => positive(l.voltageV) && positive(l.currentA) && l.voltageV <= voltage)

export interface ThermalCase {
  contactMohm: number
  thermalKPerW: number
  capacityJPerK: number
  durationS: number
  limitC: number
}

/**
 * The board and contacts start at the DC case temperature. One measured
 * thermal RC represents the assembly. The same copper multiplier applies
 * throughout, so current division between parallel copper paths is unchanged.
 */
export function boardHeating(dc: Distribution, feedV: number, tempC: number, study: ThermalCase) {
  const { contactMohm, thermalKPerW, capacityJPerK, durationS, limitC } = study
  if (!validFeed(dc, feedV) || !Number.isFinite(tempC) || tempC < -50 || tempC >= 150)
    return failure('Check the DC case and starting temperature.')
  if (![contactMohm, thermalKPerW, capacityJPerK, durationS, limitC].every(positive) || limitC <= tempC || limitC > 150)
    return failure('Use positive inputs and a limit above the initial temperature, up to 150 °C.')

  // Feed pair plus one contact per unique output pad, even for shared returns.
  const ohm = contactMohm * .001
  const pin = new Map<string, number>()
  for (const load of dc.loads) {
    for (const pad of [load.positivePad, load.returnPad]) pin.set(pad, (pin.get(pad) ?? 0) + load.currentA)
  }
  const contactW = ohm * (2 * dc.currentA ** 2 + [...pin.values()].reduce((s, i) => s + i ** 2, 0))
  const drops = dc.loads.map(l => ({
    copper: l.positiveDropV + l.returnDropV,
    contacts: ohm * (2 * dc.currentA + pin.get(l.positivePad)! + pin.get(l.returnPad)!),
  }))
  const minV = (multiplier: number) => drops.reduce((v, d) =>
    Math.min(v, feedV - d.contacts - multiplier * d.copper), feedV)

  // C·dθ/dt = P0 − g·θ, where θ is rise above ambient.
  const alpha = COPPER_ALPHA_20C / (1 + COPPER_ALPHA_20C * (tempC - 20))
  const g = 1 / thermalKPerW - dc.copperLossW * alpha
  if (!positive(g)) return failure('No stable thermal equilibrium. Copper feedback meets or exceeds cooling.')
  const tauS = capacityJPerK / g
  const steadyRise = (dc.copperLossW + contactW) / g
  const rise = steadyRise * -Math.expm1(-durationS / tauS)
  if (![tauS, steadyRise, rise, contactW].every(positive)) return failure('Thermal inputs exceed the calculation range.')
  const limitS = steadyRise > limitC - tempC ? -tauS * Math.log1p(-(limitC - tempC) / steadyRise) : null
  if (limitS !== null && !positive(limitS)) return failure('Temperature limit time is outside the calculation range.')
  if (tempC + rise >= limitC)
    return failure(limitS ? `Temperature limit reached at ${Number(limitS.toPrecision(4))} s. Reduce the load or improve cooling.`
      : 'The board reaches its temperature limit.')
  const multiplier = 1 + alpha * rise
  const minLoadV = minV(multiplier)
  const copperW = dc.copperLossW * multiplier
  const efficiencyPct = 100 * (1 - (copperW + contactW) / dc.boardInputW)
  if (![minLoadV, copperW, efficiencyPct].every(positive) || efficiencyPct > 100)
    return failure('Insufficient feed voltage after copper and contact losses.')
  const steadyC = tempC + steadyRise
  const steady = steadyC < limitC && positive(minV(1 + alpha * steadyRise))
  return {
    ok: true as const, contactW, copperW, minLoadV, efficiencyPct, tauS,
    endC: tempC + rise, steadyC: steady ? steadyC : null, limitS,
    // Exact solution sampled only for display.
    temperatures: Array.from({ length: 65 }, (_, i) => tempC + steadyRise * -Math.expm1(-durationS * (i / 64) / tauS)),
  }
}

export interface BuckCase {
  inputV: number
  frequencyKhz: number
  inductanceUh: number
  capacitanceUf: number
  esrMohm: number
  stepA: number
  windowUs: number
  peakLimitA: number
  transferMohm: number
}

/**
 * Ideal fixed-duty buck in continuous conduction. For each switch state,
 * x = sqrt(L/C)·(iL − Iload), y = vC − Vswitch.
 * dx/dt = −(ESR/L)·x − ω·y, dy/dt = ω·x. The matrix exponential gives
 * exact samples. Only extrema and the input Fourier integral use a time grid.
 */
export function buckResponse(dc: Distribution, feedV: number, study: BuckCase) {
  const { inputV, frequencyKhz, inductanceUh, capacitanceUf, esrMohm, stepA, windowUs, peakLimitA, transferMohm } = study
  if (!validFeed(dc, feedV) || ![inputV, frequencyKhz, inductanceUh, capacitanceUf, esrMohm,
    stepA, windowUs, peakLimitA, transferMohm].every(positive)) return failure('Enter positive converter and measurement inputs.')
  if (inputV <= feedV) return failure('A buck needs an input voltage above the DC feed.')
  const duty = feedV / inputV
  const period = .001 / frequencyKhz
  const l = inductanceUh * 1e-6, c = capacitanceUf * 1e-6, esr = esrMohm * .001
  const z = Math.sqrt(l / c), omega = 1 / Math.sqrt(l * c), damping = esr / (2 * l)
  const cycles = windowUs * .001 * frequencyKhz
  const beta = Math.sqrt((omega - damping) * (omega + damping))
  if (![period, beta, damping, z, duty].every(positive) || omega * period > Math.PI / 2)
    return failure('This model requires an underdamped LC and switching frequency at least four times the LC resonance.')
  if (!positive(cycles) || cycles > 128) return failure('Use an observation window of at most 128 switching periods.')

  function matrix(t: number) {
    const e = Math.exp(-damping * t)
    const a = e * Math.cos(beta * t), b = e * Math.sin(beta * t) / beta
    return { xx: a - damping * b, xy: -omega * b, yx: omega * b, yy: a + damping * b }
  }
  function advance(x: number, v: number, sw: number, t: number) {
    const m = matrix(t)
    return { x: m.xx * x + m.xy * (v - sw), v: sw + m.yx * x + m.yy * (v - sw) }
  }

  // Solve (I − Mperiod)·state = one period propagated from zero.
  const on = duty * period, off = period - on
  const a = advance(0, 0, inputV, on)
  const b = advance(a.x, a.v, 0, off)
  const m = matrix(period)
  const det = (1 - m.xx) * (1 - m.yy) - m.xy * m.yx
  if (!positive(on) || !positive(off) || !positive(det) || det < 1e-12)
    return failure('The periodic LC solution is ill-conditioned.')
  const x0 = ((1 - m.yy) * b.x + m.xy * b.v) / det
  const v0 = (m.yx * b.x + (1 - m.xx) * b.v) / det
  const high = advance(x0, v0, inputV, on)
  const sample = (t: number) => t <= on ? advance(x0, v0, inputV, t) : advance(high.x, high.v, 0, t - on)
  const n = 256
  let real = 0, imag = 0, average = 0, minI = Infinity, maxI = -Infinity, minV = Infinity, maxV = -Infinity
  for (let i = 0; i <= n; i++) {
    for (const s of [sample(on * i / n), sample(on + off * i / n)]) {
      const amps = dc.currentA + s.x / z
      const voltage = s.v + esr * (s.x / z)
      minI = Math.min(minI, amps)
      maxI = Math.max(maxI, amps)
      minV = Math.min(minV, voltage)
      maxV = Math.max(maxV, voltage)
    }
    if (i === n) break
    // Only the high-side switch draws input current from the source.
    const t = on * (i + .5) / n
    const weighted = (dc.currentA + sample(t).x / z) * duty / n
    real += weighted * Math.cos(2 * Math.PI * t / period)
    imag -= weighted * Math.sin(2 * Math.PI * t / period)
    average += weighted
  }
  const fundamentalArms = Math.SQRT2 * Math.hypot(real, imag)
  const interferenceVrms = fundamentalArms * transferMohm * .001
  const dbuV = 20 * Math.log10(interferenceVrms * 1e6)
  if (![minI, minV, fundamentalArms, interferenceVrms, average].every(positive) || !Number.isFinite(dbuV) ||
    !(maxV < inputV && maxV > minV && maxI > minI)) return failure('Steady waveform leaves the continuous-conduction buck model.')

  // Positive load step at turn-on. The change in capacitor current is
  // instantaneous. Inductor current and capacitor voltage are continuous.
  const drop = dc.loads.reduce((worst, l) => Math.max(worst, l.positiveDropV + l.returnDropV), 0)
  const newDrop = drop * (1 + stepA / dc.currentA)
  let low = Infinity, peakA = maxI, valleyA = minI, highV = -Infinity
  const cycleMinima: number[] = []
  const count = Math.max(1, Math.ceil(cycles))
  for (let cycle = 0; cycle < count; cycle++) {
    const end = Math.min(1, cycles - cycle) * period
    let cycleLow = Infinity
    const inspect = (t: number) => {
      const base = sample(t)
      const delta = advance(-z * stepA, 0, 0, cycle * period + t)
      const capA = (base.x + delta.x) / z
      const v = base.v + delta.v + esr * capA
      low = Math.min(low, v)
      highV = Math.max(highV, v)
      peakA = Math.max(peakA, dc.currentA + stepA + capA)
      valleyA = Math.min(valleyA, dc.currentA + stepA + capA)
      cycleLow = Math.min(cycleLow, v)
    }
    // Sample both edges explicitly, including the end of a partial cycle.
    inspect(Math.min(end, on))
    for (let i = 0; i <= n; i++) inspect(end * i / n)
    cycleMinima.push(cycleLow)
  }
  const minLoadV = low - newDrop
  if (!positive(valleyA) || !(highV < inputV)) return failure('Transient leaves the continuous-conduction buck model.')
  if (!positive(peakA) || peakA >= peakLimitA) return failure('Peak inductor current reaches the specified limit.')
  if (!positive(minLoadV)) return failure('The proportional load step exhausts the voltage at a load.')
  return {
    ok: true as const, duty, rippleA: maxI - minI, rippleV: maxV - minV, peakA, minFeedV: low, minLoadV,
    fundamentalArms, interferenceVrms, dbuV, inputA: average, cycleMinima,
  }
}
