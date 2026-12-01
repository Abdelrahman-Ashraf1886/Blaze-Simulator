import { timeline } from './media.mjs'
import { prepareSlides } from './slides.mjs'
await prepareSlides()
console.log(`Prepared HTML slides and provisional timeline: ${timeline().toFixed(2)} seconds.`)
