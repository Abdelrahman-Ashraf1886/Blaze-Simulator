import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
/**
 * Real-crash comparison (collision-damage plan, I1). Mili et al., arXiv 2602.05922, Table II: four bench impacts at
 * 3-4 m/s (documentation/validation/damage-sources.md, "Crash and drop tests"). Each drone is dropped through the real
 * engine at the paper's mass and at the speed its incoming energy implies (v = sqrt(2E/m)), the way
 * scenario-protocol.test.ts drives the supervisor. The test fails only on a non-finite result; the size of the miss
 * is written to test-results/real-crash.md and reported, never tuned.
 *
 * What is a real check: the engine's contact impulse (rigid body with restitution, J = m (1 + e) v) against the
 * paper's measured impulse. The paper gives no rebound, so e is swept over 0-0.5 and its range is a guess.
 * What is only consistency: the damage model's peak force F = v sqrt(m k) with k taken from the paper's own contact
 * time, which just returns m v pi / t_c.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EngineSupervisor } from '../../electron/main/engine/supervisor'

const G = 9.80665
const binaryPath = process.env.BLAZE_SCENARIO_REFERENCE_ENGINE ?? join(__dirname, '../../simulation-engine/target/release', process.platform === 'win32' ? 'drone-engine.exe' : 'drone-engine')
const sup = new EngineSupervisor({ binaryPath })
beforeAll(() => sup.start())
afterAll(() => sup.stop())

interface Bench { name: string; massKg: number; energyJ: number; impulse: number; impulseSd: number | null; forceN: number; forceSd: number; contactS: number }
const BENCH: Bench[] = [
  { name: 'DJI Avata', massKg: 0.41, energyJ: 2.41, impulse: 1.846, impulseSd: 0.311, forceN: 230.4, forceSd: 27.3, contactS: 0.0221 },
  { name: 'Flywoo FlyLens', massKg: 0.25, energyJ: 1.57, impulse: 1.192, impulseSd: null, forceN: 120.8, forceSd: 11.7, contactS: 0.0172 },
  { name: 'Carbon Cognifly', massKg: 0.25, energyJ: 1.42, impulse: 1.144, impulseSd: null, forceN: 105.6, forceSd: 7.0, contactS: 0.036 },
  { name: 'Bamboo Cognifly', massKg: 0.27, energyJ: 1.42, impulse: 1.181, impulseSd: null, forceN: 84.4, forceSd: 3.3, contactS: 0.0414 },
]
const RESTITUTIONS = [0, 0.1, 0.2, 0.3, 0.5]
const HALF_H = 0.02

async function drop(massKg: number, speed: number, restitution: number) {
  const hx = 0.05, hz = HALF_H
  const ixy = (massKg / 12) * ((2 * hx) ** 2 + (2 * hz) ** 2), iz = (massKg / 12) * (2 * (2 * hx) ** 2)
  const inertia: [number, number, number, number, number, number] = [ixy, ixy, iz, 0, 0, 0]
  await sup.loadVehicle({
    version: 1,
    parts: [{ partId: 'body', massKg, com: [0, 0, 0], inertia, pose: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, shape: { type: 'box', halfExtents: [hx, hx, hz] } }],
    motors: [], totalMassKg: massKg, com: [0, 0, 0], inertia, missingMass: [],
  })
  const h = speed ** 2 / (2 * G)
  // Four 1 ms steps after touchdown: the impact impulse is solved in the first, gravity adds m g dt (about 1 %).
  const r = await sup.runSim({
    durationS: Math.ceil((Math.sqrt(2 * h / G) + 0.004) * 1000) / 1000,
    environment: { ground: { friction: 0.5, restitution }, obstacles: [] },
    startPositionM: [0, 0, h + HALF_H],
  })
  const hit = r.contacts.filter((c) => c.impulseNs > 0).sort((a, b) => b.impulseNs - a.impulseNs)[0]
  return { impulseNs: hit?.impulseNs ?? NaN, normalSpeedMps: hit?.normalSpeedMps ?? NaN, energyLostJ: hit?.energyLostJ ?? NaN }
}

const f = (x: number, d = 3) => x.toFixed(d)

describe('real-crash comparison (Mili et al., Table II)', () => {
  it('drops each bench drone through the real engine and writes test-results/real-crash.md', async () => {
    const rows: string[] = []
    const extra: string[] = []
    const implied: string[] = []
    for (const b of BENCH) {
      const v = Math.sqrt(2 * b.energyJ / b.massKg)
      const ePaper = b.impulse / (b.massKg * v) - 1
      for (const e of RESTITUTIONS) {
        const sim = await drop(b.massKg, v, e)
        expect(Number.isFinite(sim.impulseNs), `${b.name} e=${e} impulse`).toBe(true)
        expect(Number.isFinite(sim.normalSpeedMps), `${b.name} e=${e} speed`).toBe(true)
        expect(Number.isFinite(sim.energyLostJ), `${b.name} e=${e} energy`).toBe(true)
        const diff = sim.impulseNs - b.impulse
        const sds = b.impulseSd === null ? 'n/a (no sd in sources)' : f(diff / b.impulseSd, 2)
        const measured = b.impulseSd === null ? f(b.impulse) : `${f(b.impulse)} ± ${f(b.impulseSd)}`
        rows.push(`| ${b.name} (${b.massKg * 1000} g) | ${f(v, 2)} | ${e} | ${measured} | ${f(sim.impulseNs)} | ${f(diff)} (${f(100 * diff / b.impulse, 1)} %) | ${sds} | ${f(sim.energyLostJ)} of ${b.energyJ} |`)
      }
      // Consistency only: k from the paper's own contact time (t_c = pi sqrt(m/k)), then F = v sqrt(m k).
      const k = b.massKg * (Math.PI / b.contactS) ** 2
      const force = v * Math.sqrt(b.massKg * k)
      expect(Number.isFinite(force)).toBe(true)
      extra.push(`| ${b.name} | ${f(v, 2)} | ${f(k, 0)} | ${b.forceN} ± ${b.forceSd} | ${f(force, 1)} | ${f((force - b.forceN) / b.forceSd, 2)} |`)
      implied.push(`${b.name} ${f(ePaper, 2)}`)
    }
    const md = [
      '# Real-crash comparison, Mili et al. (arXiv 2602.05922) Table II',
      '',
      'Real check: engine contact impulse (rigid body with restitution, J = m (1 + e) v) against the measured impulse, at the paper\'s mass and at v = sqrt(2E/m) from its incoming energy. The paper gives no rebound, so restitution e is swept 0 to 0.5 (the range is a guess). Flat-face drop on a rigid ground; the paper impacts are frontal on a bench rig. Impulse sd is in the sources for the Avata only.',
      '',
      '| drone | speed (m/s) | e | measured impulse (N s) | simulated impulse (N s) | difference | difference (sd) | energy lost (J) of incoming |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...rows,
      '',
      '## Peak-force consistency row: uses the paper\'s own contact time',
      '',
      'Not validation. k = m (pi / t_c)^2 is taken from the paper\'s contact time, then F = v sqrt(m k) = m v pi / t_c. It returns the paper\'s force only if the paper\'s impulse, speed and contact time agree with a half-sine pulse.',
      '',
      '| drone | speed (m/s) | k from contact time (N/m) | measured peak force (N) | F = v sqrt(m k) (N) | difference (sd) |',
      '| --- | --- | --- | --- | --- | --- |',
      ...extra,
      '',
      `Restitution implied by the paper's own impulse and energy, e = J/(m v) - 1 (circular, not an input): ${implied.join(', ')}.`,
      '',
    ].join('\n')
    mkdirSync('test-results', { recursive: true })
    writeFileSync(join('test-results', 'real-crash.md'), md, 'utf8')
  }, 30_000)
})
