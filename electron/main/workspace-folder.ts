import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { productName } from '../../package.json'

// Electron derives its default profile from the display name. Reuse older
// profiles in place so recordings, assets, backups and preferences stay together.
export function workspaceFolder(base: string): string | undefined {
  const current = join(base, productName)
  const database = (folder: string) => join(folder, 'blaze-uav.db')
  if (existsSync(database(current))) return current
  return ['Blaze UAV', 'blaze-uav']
    .map((name) => join(base, name))
    .filter((folder) => existsSync(database(folder)))
    .sort((a, b) => statSync(database(b)).mtimeMs - statSync(database(a)).mtimeMs)[0]
}
