import { expect, it } from 'vitest'
import { contactLabel } from '../../src/domain/contact-label'
import { TWIN_WORLDS } from '../../src/domain/twin-worlds'

it('names Alamein contacts and keeps every other partner unchanged', () => {
  const obstacles = TWIN_WORLDS.alamein.environment.obstacles
  for (const { id, name } of obstacles) {
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(contactLabel(`obstacle:${id}`)).toBe(`obstacle:${name}`)
  }
  expect(obstacles.some(({ name }) => name === 'alm-B1_Interior-415')).toBe(true)
  for (const partner of ['ground', 'obstacle:Roof', 'obstacle:alm-B1-319']) expect(contactLabel(partner)).toBe(partner)
})
