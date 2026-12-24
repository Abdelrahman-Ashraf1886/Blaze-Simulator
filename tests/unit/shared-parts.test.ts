import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { CompactFieldRow, NumberField, numberParser } from '../../src/components/number-field'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { ReadyLine } from '../../src/components/ready-line'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { ThrustFactorReadout } from '../../src/components/thrust-factor-readout'

it('keeps full names on compact axes and shows only the short prefixes beside the inputs', () => {
  const fields = ['X', 'Y', 'Z'].map((axis) => createElement(NumberField, {
    key: axis, id: `part-pos-${axis}`, label: `Position ${axis}`, prefix: axis, compact: true,
    initial: '0', parse: numberParser(-100, 100, 'mm'), onCommit: () => {},
  }))
  const html = renderToStaticMarkup(createElement(CompactFieldRow, { label: 'Position (mm)' }, fields))
  expect(html).toContain('Position (mm)')
  for (const axis of ['X', 'Y', 'Z']) {
    expect(html).toContain(`<label for="part-pos-${axis}"`)
    expect(html).toContain(`<span aria-hidden="true">${axis}</span><span class="sr-only">Position ${axis}</span>`)
    expect(html).toContain(`<input id="part-pos-${axis}" data-testid="part-pos-${axis}"`)
  }
  expect(html).not.toContain('role="alert"')
})

it('shows the factor source, both fit errors and the complete pack state', () => {
  const value = 'THR_MDL_FAC 0.490918 (derived) · Fit error 1.23% RMS, 3.45% max relative thrust · Nominal pack 12 V with sag (0.1 Ω), ISA sea level'
  const html = renderToStaticMarkup(createElement(ThrustFactorReadout, { value, testId: 'thrust-factor' }))
  expect(html).toContain('data-testid="thrust-factor"')
  expect(html.match(/<dt /g)).toHaveLength(3)
  expect(html).toContain('Thrust curve factor (THR_MDL_FAC)')
  expect(html).toContain('0.490918 (derived)')
  expect(html).toContain('>Fit error</dt>')
  expect(html).toContain('1.23% RMS, 3.45% max relative thrust')
  expect(html).toContain('>Pack state</dt>')
  expect(html).toContain('Nominal pack 12 V with sag (0.1 Ω), ISA sea level')
})

it('keeps the unavailable message as one muted line without empty fit or pack rows', () => {
  const value = 'THR_MDL_FAC 0.500000 (user override) · Fit error and pack state unavailable'
  const html = renderToStaticMarkup(createElement(ThrustFactorReadout, { value }))
  expect(html.match(/<dt /g)).toHaveLength(1)
  expect(html).toContain('0.500000 (user override)')
  expect(html).toContain('text-fg-muted">Fit error and pack state unavailable</p>')
})

it('pairs readiness words with distinct icons and exposes optional detail to screen readers', () => {
  const ready = renderToStaticMarkup(createElement(ReadyLine, { ok: true }, 'Ready'))
  const detail = 'Set the pack voltage.'
  const blocked = renderToStaticMarkup(createElement(ReadyLine, { ok: false, detail, testId: 'pack' }, 'Pack incomplete'))
  expect(ready).toContain('Ready')
  expect(ready).toContain('lucide-circle-check')
  expect(ready).not.toContain('sr-only')
  expect(blocked).toContain('lucide-triangle-alert')
  expect(blocked).toContain('Pack incomplete')
  expect(blocked).toContain('data-testid="pack"')
  expect(blocked).toContain(`title="${detail}"`)
  expect(blocked).toContain(`<span class="sr-only">${detail}</span>`)
})
