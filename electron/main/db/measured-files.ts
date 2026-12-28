import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from './database'

export function removeUnreferencedMeasuredFiles(db: Db, dir: string, digests: Iterable<string>): void {
  const referenced = db.prepare('SELECT 1 FROM measured_logs WHERE sha256 = ? LIMIT 1')
  for (const digest of digests) {
    if (!/^[a-f0-9]{64}$/.test(digest) || referenced.get(digest)) continue
    try {
      unlinkSync(join(dir, digest))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
