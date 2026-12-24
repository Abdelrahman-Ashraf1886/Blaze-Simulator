import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { Button, proseLink } from '../../src/components/ui/button'

it('renders an unavailable action as a focusable button that cannot submit', () => {
  const markup = renderToStaticMarkup(createElement(Button, { type: 'submit', disabled: true, disabledReason: 'Why' }, 'Save'))
  expect(markup).toContain('aria-disabled="true"')
  expect(markup).toContain('title="Why"')
  expect(markup).toContain('type="button"')
  expect(markup).not.toMatch(/\sdisabled(?:[\s=>])/)
})

it('renders a null reason like a plain button', () => {
  expect(renderToStaticMarkup(createElement(Button, { disabledReason: null }, 'Save')))
    .toBe(renderToStaticMarkup(createElement(Button, null, 'Save')))
})

it('keeps standalone links inline and always underlines prose links', () => {
  const markup = renderToStaticMarkup(createElement(Button, { variant: 'link', size: 'sm' }, 'View all'))
  expect(markup).toContain('<button')
  expect(markup).toContain('text-accent')
  expect(markup).toContain('hover:underline')
  expect(markup).toContain('focus:underline')
  expect(markup).not.toMatch(/\s(?:h-|px-|underline\s)/)
  expect(proseLink.split(' ')).toEqual(expect.arrayContaining(['text-accent', 'underline']))
})
