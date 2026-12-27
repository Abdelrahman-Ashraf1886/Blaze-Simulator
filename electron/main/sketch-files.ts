import { mkdir, open, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { MAX_SKETCH } from '../ipc/schemas'

export async function readSketch(path: string): Promise<{ name: string; text: string }> {
  if (extname(path).toLowerCase() !== '.ino') throw new Error('Choose an Arduino sketch (.ino).')
  if ((await stat(path)).size > MAX_SKETCH) throw new Error('This sketch is too large. Blaze takes up to 200,000 bytes.')
  const text = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '')
  if (text.includes('\0')) throw new Error('This file is not a text sketch.')
  return { name: basename(path, extname(path)), text }
}

/**
 * Writes the sketch where the Arduino IDE can open it: inside a folder of the same name.
 * The save dialog has asked about the path the user picked, but not about one inside a new
 * folder, so a sketch already there is never replaced.
 */
export async function writeSketch(picked: string, text: string): Promise<string> {
  // The IDE accepts letters, digits, dots, dashes and underscores.
  const name = basename(picked, extname(picked)).normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'sketch'
  const inPlace = basename(dirname(picked)) === name && basename(picked) === `${name}.ino`
  const folder = inPlace ? dirname(picked) : join(dirname(picked), name)
  const path = join(folder, `${name}.ino`)
  await mkdir(folder, { recursive: true })
  try {
    const file = await open(path, inPlace ? 'w' : 'wx')
    try {
      await file.writeFile(text, 'utf8')
    } finally {
      await file.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`There is already a sketch at ${path}. Choose that file to replace it, or another name.`, { cause: error })
    throw error
  }
  return path
}
