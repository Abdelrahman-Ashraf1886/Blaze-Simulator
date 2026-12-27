import { useNavigate } from 'react-router'
import type { FlightLink } from './readiness'

export type WorkshopTarget = { kind: 'part' | 'mount' | 'add'; id: string }

export function flightFieldPath(projectId: string, elementId: string): string {
  return `/flight/${projectId}?field=${encodeURIComponent(elementId)}`
}

export function workshopTargetPath(projectId: string, target: WorkshopTarget): string {
  return `/workshop/${projectId}?select=${encodeURIComponent(`${target.kind}:${target.id}`)}`
}

export function readWorkshopTarget(search: string): WorkshopTarget | null {
  const value = new URLSearchParams(search).get('select')
  if (!value) return null
  const colon = value.indexOf(':')
  if (colon < 0) return null
  const kind = value.slice(0, colon)
  const id = value.slice(colon + 1)
  return id && (kind === 'part' || kind === 'mount' || kind === 'add') ? { kind, id } : null
}

/**
 * Focuses `id` once the page that holds it has rendered. A reopened workshop draws the build it still
 * holds, then clears it and reads it again, so focus lost with a removed field is given to its replacement.
 * A newer link, a key press or a click ends an older request, so it never takes focus back from the user.
 */
export function focusWhenPresent(id: string) {
  stopFocusing?.abort()
  const request = stopFocusing = new AbortController()
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => request.abort(), { capture: true, once: true, signal: request.signal })
  focusField(id, 60, request)
}

let stopFocusing: AbortController | undefined

function focusField(id: string, tries: number, request: AbortController) {
  const el = document.getElementById(id)
  if (el) {
    const details = el.closest('details')
    if (details) details.open = true
    el.scrollIntoView({ block: 'center' })
    el.focus()
  } else if (tries > 0) {
    const group = id.startsWith('wind-') ? 'wind' : id === 'ground-effect' ? 'ground-effect' : id.startsWith('flight-sensor-') ? 'sensors' : id.startsWith('add-part-') ? 'add-part' : null
    if (group) document.querySelector<HTMLButtonElement>(`[data-flight-field-group="${group}"] button[aria-expanded="false"]`)?.click()
  }
  const check = () => {
    if (request.signal.aborted) return
    if (--tries < 0) return request.abort()
    const active = document.activeElement
    if (!el || (!document.contains(el) && (!active || active === document.body))) focusField(id, tries, request)
    // Keep watching while the field has focus. Stop once the user moves on.
    else if (active?.id === id) requestAnimationFrame(check)
    else request.abort()
  }
  requestAnimationFrame(check)
}

export function useFollow(projectId: string) {
  const navigate = useNavigate()
  return (link: FlightLink) => {
    if (link.to === 'flight-field') return void navigate(flightFieldPath(projectId, link.elementId))
    if (link.to === 'component') return void navigate(`/components?id=${encodeURIComponent(link.componentId)}&field=${encodeURIComponent(link.field)}`)
    if (link.to === 'part') return void navigate(workshopTargetPath(projectId, { kind: 'part', id: link.partId }))
    if (link.to === 'mount') return void navigate(workshopTargetPath(projectId, { kind: 'mount', id: link.mountId }))
    if (link.to === 'add-part') return void navigate(workshopTargetPath(projectId, { kind: 'add', id: link.kind }))
    void navigate(`/workshop/${projectId}`)
    focusWhenPresent(link.to === 'frame-mass' ? 'frame-mass' : link.to === 'body-drag' ? `body-cd-${link.axis}` : link.elementId)
  }
}
