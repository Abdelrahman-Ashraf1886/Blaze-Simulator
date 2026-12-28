/** The page owns each frame as soon as preload hands it over. */
export function drawUnrealVideo(canvas: HTMLCanvasElement,
  subscribe: (callback?: (frame?: VideoFrame) => void) => void,
  setPicture: (picture?: 'shared' | 'failed') => void,
  keepPicture: (preview: string) => void) {
  let waiting: VideoFrame | undefined
  let request: number | undefined
  let context: CanvasRenderingContext2D | null = null
  let shown = false
  let leaving = false
  let failed = false
  const clear = () => {
    if (request !== undefined) cancelAnimationFrame(request)
    request = undefined
    waiting?.close()
    waiting = undefined
  }
  const keepLastPicture = () => {
    if (!shown) return
    try { keepPicture(canvas.toDataURL('image/jpeg')) } catch { /* Keep the latest JPEG from the viewer. */ }
  }
  const draw = () => {
    request = undefined
    const frame = waiting!
    waiting = undefined
    try {
      context ??= canvas.getContext('2d', { alpha: false, desynchronized: true })
      if (!context) throw new Error('The picture canvas is unavailable.')
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth
        canvas.height = frame.displayHeight
      }
      context.drawImage(frame, 0, 0)
      if (!shown) {
        shown = true
        setPicture('shared')
      }
    } catch {
      keepLastPicture()
      failed = true
      shown = false
      setPicture('failed')
    } finally {
      frame.close()
    }
  }
  subscribe((frame) => {
    if (!frame) {
      clear()
      keepLastPicture()
      shown = false
      failed = false
      setPicture()
    } else if (document.hidden || leaving || failed) {
      frame.close()
    } else {
      waiting?.close()
      waiting = frame
      request ??= requestAnimationFrame(draw)
    }
  })
  const visibility = () => { if (document.hidden) clear() }
  document.addEventListener('visibilitychange', visibility)
  const pageHide = () => { leaving = true; clear() }
  const pageShow = () => { leaving = false }
  window.addEventListener('pagehide', pageHide)
  window.addEventListener('pageshow', pageShow)
  return () => {
    subscribe()
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('pagehide', pageHide)
    window.removeEventListener('pageshow', pageShow)
    clear()
    setPicture()
  }
}
