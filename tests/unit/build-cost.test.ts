import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import { buildCost, formatUsd, priceUsd } from '../../src/domain/build-cost'
import { cameraFov } from '../../src/features/workshop/links'

const named = (name: string) => (seed.components as unknown as Component[]).find((c) => c.name === name)!

describe('build cost', () => {
  it('adds repeated parts and names the ones without a price', () => {
    const motor = named('Antigravity MN5008 KV340')
    const parts = [1, 2, 3, 4].map((n) => ({ name: `Motor ${n}`, component: motor }))
    const cost = buildCost([...parts, { name: 'Autopilot', component: named('Pixhawk 6C') }, { name: 'Stack', component: null }, { name: 'Pod', component: named('ZT6 thermal and colour gimbal') }])
    expect(cost.totalUsd).toBeCloseTo(4 * 89.99 + 199, 9)
    expect(cost.lines[0]).toEqual({ name: motor.name, count: 4, eachUsd: 89.99 })
    expect(cost.unpriced).toEqual(['Stack', 'Pod'])
    expect(formatUsd(cost.totalUsd)).toBe('$558.96')
    expect([priceUsd(null), formatUsd(null)]).toEqual([null, '–'])
  })

  it('gives a linked camera its stated vertical view, and nothing when it is not stated', () => {
    expect(cameraFov(named('OAK-D Pro'))).toEqual({ cameraFovDeg: 54 })
    expect(cameraFov(named('OAK 4 D'))).toEqual({})
  })
})
