import { useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { isTypingTarget } from '@/lib/keys'
import { readSingleKeyShortcuts } from '@/lib/prefs'

export type FlightKey = 'menu' | 'pause' | 'data' | 'camera' | 'takeoff' | 'land' | 'return'
const letters: Partial<Record<string, FlightKey>> = { Space: 'pause', KeyF: 'data', KeyC: 'camera', KeyT: 'takeoff', KeyL: 'land', KeyH: 'return' }

/** During a flight the window shows only the world. These keys bring up everything else. */
export function useGameMode(active: boolean, onKey: (key: FlightKey) => void) {
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-flight-fullscreen', active)
    return () => document.documentElement.removeAttribute('data-flight-fullscreen')
  }, [active])
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // The menu's reload would end the flight.
    if ((event.code === 'KeyR' && event.ctrlKey) || event.key === 'F5') return event.preventDefault()
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || document.querySelector('[role="dialog"]')) return
    // Physical keys, so they also work with an Arabic layout.
    const key = event.key === 'Escape' ? 'menu' : letters[event.code]
    if (!key || (key !== 'menu' && (!readSingleKeyShortcuts() || isTypingTarget(event.target)))) return
    // Space still presses the button that has the focus.
    if (key === 'pause' && event.target instanceof HTMLElement && event.target.closest('button, a, input, summary')) return
    event.preventDefault()
    onKey(key)
  })
  useEffect(() => {
    if (!active) return
    const listen = (event: KeyboardEvent) => onKeyDown(event)
    // Before the page: the camera controls keep their keys to themselves.
    window.addEventListener('keydown', listen, true)
    return () => window.removeEventListener('keydown', listen, true)
  }, [active])
}
