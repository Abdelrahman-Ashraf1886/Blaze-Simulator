import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import { NAV_ITEMS, isActivePath, navTarget, projectInPath, switchTarget } from '../../src/app/nav'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { ProjectSwitcher } from '../../src/app/ProjectSwitcher'
import type { ProjectsState } from '../../src/stores/projects'

vi.mock('../../src/stores/projects', () => ({
  useProjects: (selector: (state: Pick<ProjectsState, 'projects' | 'currentId'>) => unknown) => selector({
    projects: [{ id: 'p1', name: 'Project one', frameType: 'quad-x', createdAt: 'now', updatedAt: 'now' }],
    currentId: 'missing',
  }),
}))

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

it('shows no project open when the current ID is absent from the list', () => {
  const markup = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ProjectSwitcher, { collapsed: false })))
  expect(markup).toContain('<option value="" selected="">No project open</option>')
  expect(markup).toContain('<option value="p1">Project one</option>')
})
