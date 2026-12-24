import { create } from 'zustand'
import type { DesktopApi, PriceRefresh } from '../../electron/ipc/contract'
import { getApi, unwrap } from '../services/api'
import { useComponents } from './components'

interface PricesState {
  checking: boolean
  last: PriceRefresh | null
  error: string | null
  /** Reads the shops, then shows the new prices everywhere. */
  refresh(force: boolean): Promise<void>
}

export function createPricesStore(api: () => DesktopApi = getApi, reload: () => Promise<void> = () => useComponents.getState().load()) {
  return create<PricesState>((set, get) => ({
    checking: false,
    last: null,
    error: null,
    async refresh(force) {
      if (get().checking) return
      set({ checking: true, error: null })
      try {
        const last = unwrap(await api().components.refreshPrices(force))
        set({ last, error: last.read === 0 && last.failed.length > 0 ? 'No shop could be reached. The last known prices are shown.' : null })
        if (last.read > 0) await reload()
      } catch (e) {
        set({ error: (e as Error).message })
      } finally {
        set({ checking: false })
      }
    },
  }))
}

export const usePrices = createPricesStore()
