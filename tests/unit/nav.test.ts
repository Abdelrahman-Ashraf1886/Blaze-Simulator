import { expect, it } from 'vitest'
import { NAV_ITEMS, isActivePath, navTarget, projectInPath, switchTarget } from '../../src/app/nav'

const item = (path: string) => NAV_ITEMS.find((entry) => entry.path === path)!

it('reads the project only from project pages', () => {
  expect(projectInPath('/flight/p1')).toBe('p1')
  expect(projectInPath('/flight')).toBeNull()
  expect(projectInPath('/telemetry/report/r1')).toBeNull()
})

it('carries the current project to project pages', () => {
  expect(navTarget(item('/flight'), 'p1')).toBe('/flight/p1')
  expect(navTarget(item('/flight'), null)).toBe('/flight')
  expect(navTarget(item('/components'), 'p1')).toBe('/components')
})

it('marks the section active on its chooser and project page', () => {
  expect(isActivePath('/', '/flight')).toBe(false)
  expect(isActivePath('/flight', '/flight')).toBe(true)
  expect(isActivePath('/flight', '/flight/p1')).toBe(true)
})

it('switches projects within the section or opens the workshop', () => {
  expect(switchTarget('/tuning/p1', 'p2')).toBe('/tuning/p2')
  expect(switchTarget('/settings', 'p2')).toBe('/workshop/p2')
})
