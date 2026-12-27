import { useEffect, useEffectEvent, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { isTypingTarget } from '@/lib/keys'
import { readSingleKeyShortcuts } from '@/lib/prefs'
import { useProjects } from '@/stores/projects'
import { NAV_ITEMS, navTarget } from './nav'
import { FLIGHT_KEYS, WORKSHOP_KEYS, type Keys } from './shortcut-list'

const pages = ['/', '/workshop', '/electrical', '/analysis', '/flight', '/tuning'].map((path) => NAV_ITEMS.find((item) => item.path === path)!)

const appKeys: Keys = [...pages.map((page, index) => [page.label, `Ctrl+${index + 1}`] as const), ['Full screen on or off', 'F11'], ['This list', 'F1 or ?']]
const electricalKeys: Keys = [['Undo, redo', 'Ctrl+Z, Ctrl+Y']]
const telemetryKeys: Keys = [['Move between samples on a graph', '← →'], ['Set each end of a zoom range', 'Enter'], ['Clear the range', 'Esc']]

const pageKeys = (pathname: string): [title: string, keys: Keys] | undefined =>
  pathname.startsWith('/flight') ? ['During a flight', FLIGHT_KEYS]
    : pathname.startsWith('/workshop') ? ['Drone Workshop', WORKSHOP_KEYS]
      : pathname.startsWith('/electrical') ? ['Electrical Designer', electricalKeys]
        : pathname.startsWith('/telemetry') ? ['Telemetry', telemetryKeys] : undefined

/** Ctrl+1 to Ctrl+6 open a page. F1 or ? lists the keys that work on this one. */
export function AppShortcuts() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.metaKey) return
    if (event.ctrlKey) {
      const page = !event.shiftKey && /^Digit[1-6]$/.test(event.code) ? pages[Number(event.code.slice(5)) - 1] : undefined
      if (!page || document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      void navigate(navTarget(page, useProjects.getState().currentId))
    } else if (event.key === 'F1' || (event.key === '?' && readSingleKeyShortcuts() && !isTypingTarget(event.target))) {
      event.preventDefault()
      setOpen(true)
    }
  })
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])
  const page = pageKeys(pathname)
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogContent title="Keyboard shortcuts">
      {page && <KeyList title={page[0]} keys={page[1]} />}
      <KeyList title="Anywhere" keys={appKeys} />
    </DialogContent>
  </Dialog>
}

function KeyList({ title, keys }: { title: string; keys: Keys }) {
  return <section className="mt-4 first:mt-0">
    <h3 className="text-label font-semibold">{title}</h3>
    <dl className="mt-1 divide-y divide-line text-label">
      {keys.map(([action, key]) => <div key={action} className="flex justify-between gap-4 py-1">
        <dt className="text-fg-muted">{action}</dt><dd className="num text-right">{key}</dd>
      </div>)}
    </dl>
  </section>
}
