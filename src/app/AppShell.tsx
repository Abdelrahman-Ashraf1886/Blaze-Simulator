import { lazy, Suspense, useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { readAutoPrices, readPref, writePref } from '@/lib/prefs'
import { getApi } from '@/services/api'
import { usePrices } from '@/stores/prices'
import { useProjects } from '@/stores/projects'
import { useSystem } from '@/stores/system'
import { projectInPath } from './nav'
import { AppHeader } from './AppHeader'
import { AppShortcuts } from './shortcuts'
import { PageErrorBoundary } from './PageErrorBoundary'
import { Sidebar } from './Sidebar'
import { StatusBar } from './StatusBar'

// Its checks need the frame geometry (three.js), so it loads when first opened.
const AssistantPanel = lazy(() => import('@/features/assistant/AssistantPanel'))

export function AppShell() {
  const [assistant, setAssistant] = useState(() => readPref('assistant.open', false))
  const showAssistant = (open: boolean) => {
    writePref('assistant.open', open)
    setAssistant(open)
  }
  const { pathname } = useLocation()
  const projects = useProjects((s) => s.projects)

  useEffect(() => {
    void useProjects.getState().load()
    const unsubscribe = useSystem.getState().subscribe()
    void useSystem.getState().refresh()
    // Automated tests must not contact the shops.
    if (readAutoPrices() && !getApi().testHooks) void usePrices.getState().refresh(false)
    return unsubscribe
  }, [])

  useEffect(() => {
    const id = projectInPath(pathname)
    const { currentId, setCurrent } = useProjects.getState()
    if (id && id !== currentId && projects.some((p) => p.id === id)) setCurrent(id)
  }, [pathname, projects])

  return (
    <div className="flex h-full flex-col">
      <AppShortcuts />
      <div className="relative flex min-h-0 flex-1">
        <Sidebar />
        {/* The work area is a size container: pages lay out against its width, not the window's. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <AppHeader />
          <main className="@container relative min-h-0 min-w-0 flex-1 overflow-y-auto">
            <PageErrorBoundary resetKey={pathname}>
              <Outlet />
            </PageErrorBoundary>
          </main>
        </div>
        {assistant && <Suspense fallback={null}><AssistantPanel onClose={() => showAssistant(false)} /></Suspense>}
      </div>
      <StatusBar assistant={assistant} onAssistant={() => showAssistant(!assistant)} />
    </div>
  )
}
