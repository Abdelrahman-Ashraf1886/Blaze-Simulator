import type { Locator } from '@playwright/test'

export async function unrealJpeg(preview: Locator) {
  const source = await preview.evaluate((element) =>
    element instanceof HTMLCanvasElement ? element.toDataURL('image/jpeg') : (element as HTMLImageElement).src)
  return Buffer.from(source.split(',')[1]!, 'base64')
}

export function unrealPictureRate(preview: Locator, seconds: number) {
  return preview.evaluate((element, seconds) => new Promise<number>((resolve) => {
    let count = 0
    const view = element.parentElement!
    const canvas = view.querySelector('canvas')!
    // Match the app's context options in case the first shared picture is still on its way.
    const context = canvas.getContext('2d', { alpha: false, desynchronized: true })!
    const draw = context.drawImage
    const watch = new MutationObserver((records) => {
      count += records.filter(({ target }) => target instanceof HTMLImageElement && !target.hidden).length
    })
    watch.observe(view, { subtree: true, attributes: true, attributeFilter: ['src'], childList: true })
    context.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<CanvasRenderingContext2D['drawImage']>) {
      draw.apply(this, args)
      count++
    } as CanvasRenderingContext2D['drawImage']
    setTimeout(() => {
      watch.disconnect()
      context.drawImage = draw
      resolve(count / seconds)
    }, seconds * 1000)
  }), seconds)
}

