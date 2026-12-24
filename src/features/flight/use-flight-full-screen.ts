import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useFullScreen } from '@/lib/use-full-screen'

export const flightPanelId = 'flight-side-panel'

export function useFlightFullScreen(running: boolean, sticksRegion: RefObject<HTMLDivElement | null>, clearKeys: () => void) {
  const { fullScreen, enter, exit } = useFullScreen()
  const [selected, setSelected] = useState(false)
  const [panelShown, setPanelShown] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const mounted = useRef(false)
  const pending = useRef(false)
  const exitOnLeave = useRef(false)
  const flightFullScreen = selected && fullScreen
  const panelHidden = flightFullScreen && !panelShown

  useLayoutEffect(() => {
    mounted.current = true
    const onChange = () => {
      if (document.fullscreenElement) return
      exitOnLeave.current = false
      setSelected(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      mounted.current = false
      document.removeEventListener('fullscreenchange', onChange)
      if (exitOnLeave.current) void exit().catch(() => {})
    }
  }, [exit])

  const toggle = async () => {
    if (pending.current) return
    pending.current = true
    setUnavailable(false)
    try {
      if (flightFullScreen) return await exit()
      // Workshop may already have put the document in full screen.
      if (!document.fullscreenElement) {
        await enter()
        if (!mounted.current) return await exit()
      }
      exitOnLeave.current = !!document.fullscreenElement
      setPanelShown(false)
      setSelected(!!document.fullscreenElement)
    } catch {
      if (mounted.current) setUnavailable(true)
    } finally {
      pending.current = false
    }
  }

  const previous = useRef({ flightFullScreen, panelHidden })
  const afterChange = useEffectEvent(() => {
    const before = previous.current
    previous.current = { flightFullScreen, panelHidden }
    if (before.flightFullScreen === flightFullScreen && before.panelHidden === panelHidden) return
    const panel = document.getElementById(flightPanelId)
    if (before.flightFullScreen !== flightFullScreen) clearKeys()
    // The alerts change place with the panel, which drops focus from a link inside them.
    const lostFocus = document.activeElement === document.body
    if (running || lostFocus || (panelHidden && panel?.contains(document.activeElement))) sticksRegion.current?.focus()
    if (flightFullScreen && !panelHidden && panel?.parentElement && panel.parentElement.clientWidth < 800) {
      panel.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    }
  })
  useLayoutEffect(() => {
    const root = document.documentElement
    root.toggleAttribute('data-flight-fullscreen', flightFullScreen)
    return () => root.removeAttribute('data-flight-fullscreen')
  }, [flightFullScreen])
  useLayoutEffect(() => { afterChange() }, [flightFullScreen, panelHidden])

  return { flightFullScreen, toggle, unavailable, panelHidden, setPanelShown }
}
