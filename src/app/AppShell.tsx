import { useEffect } from 'react'
import { Outlet, useLocation } from 'react-router'
import { readAutoPrices } from '@/lib/prefs'
import { getApi } from '@/services/api'
import { usePrices } from '@/stores/prices'
import { useProjects } from '@/stores/projects'
import { useSystem } from '@/stores/system'
import { projectInPath } from './nav'
import { PageErrorBoundary } from './PageErrorBoundary'
import { Sidebar } from './Sidebar'
import { StatusBar } from './StatusBar'

export function AppShell() {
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
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {/* The work area is a size container: pages lay out against its width, not the window's. */}
        <main className="@container relative min-w-0 flex-1 overflow-y-auto">
          <PageErrorBoundary resetKey={pathname}>
            <Outlet />
          </PageErrorBoundary>
        </main>
      </div>
      <StatusBar />
    </div>
  )
}
