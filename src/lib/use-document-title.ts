import { useEffect } from 'react'

const APP = 'Blaze UAV'

/** Names the window after the page, e.g. "Tuning · Blaze UAV", for the taskbar, Alt+Tab and screen readers. */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return
    document.title = `${title} · ${APP}`
    return () => {
      document.title = APP
    }
  }, [title])
}
