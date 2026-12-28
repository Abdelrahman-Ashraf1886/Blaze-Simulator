import { useEffect } from 'react'
import { productName } from '../../package.json'

/** Names the window after the page for the taskbar, Alt+Tab and screen readers. */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return
    document.title = `${title} · ${productName}`
    return () => {
      document.title = productName
    }
  }, [title])
}
