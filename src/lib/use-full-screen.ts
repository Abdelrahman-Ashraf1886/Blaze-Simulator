import { useEffect, useState } from 'react'
import { getApi, unwrap } from '@/services/api'

/** The app window's own full screen, so Esc stays free for menus. */
export function useFullScreen() {
  const [fullScreen, setFullScreen] = useState(false)
  useEffect(() => {
    let active = true
    const { window: appWindow } = getApi()
    const unsubscribe = appWindow.onFullScreen(setFullScreen)
    void appWindow.command('state').then((result) => { if (active) setFullScreen(unwrap(result)) }).catch(console.error)
    return () => { active = false; unsubscribe() }
  }, [])
  const toggle = () => { void getApi().window.command('toggleFullScreen') }
  return { fullScreen, toggle }
}
