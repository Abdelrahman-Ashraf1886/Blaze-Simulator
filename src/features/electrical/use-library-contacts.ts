import { useEffect, useMemo, useState } from 'react'
import type { AssemblyPart } from '../../../electron/ipc/contract'
import type { Board } from '../../domain/boards'
import { loadLibraryScene } from '../../three/boards/load-scene'
import { libraryModelFor } from '../../three/boards/library-models'

const data = import.meta.glob<Board>('../../three/boards/library/*.json', { import: 'default' })
const cache = new Map<string, Promise<Board>>()

/** Previously supported boards already have their pin data in the domain. */
export function useLibraryContacts(parts: readonly AssemblyPart[] | undefined): ReadonlyMap<string, Board> {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Board>>(() => new Map())
  const models = useMemo(() => [...new Set(parts?.map((p) => libraryModelFor(p.componentId)))], [parts])
  useEffect(() => {
    let active = true
    for (const model of models) {
      if (!model) continue
      const load = data[`../../three/boards/${model}.json`]
      if (!load) continue
      let pending = cache.get(model)
      if (!pending) {
        pending = Promise.all([loadLibraryScene(model), load()]).then(([, board]) => board)
        cache.set(model, pending)
      }
      void pending.then((board) => {
        if (active) setLoaded((previous) => previous.has(model) ? previous : new Map(previous).set(model, board))
      }).catch(() => { /* Generic wiring stays available if contact data fails to load. */ })
    }
    return () => { active = false }
  }, [models])
  return loaded
}
