import { lazy, Suspense } from 'react'
import { createHashRouter, createRoutesFromElements, Navigate, Route, RouterProvider, useRouteError } from 'react-router'
import { DashboardPage } from '@/features/dashboard/DashboardPage'
import { ComponentsPage } from '@/features/components/ComponentsPage'
import { ProjectsPage } from '@/features/projects/ProjectsPage'
import { InputPage } from '@/features/input/InputPage'
import { SettingsPage } from '@/features/settings/SettingsPage'
import { AppShell } from './AppShell'

// The workshop pulls in three.js; load it only when the workshop is opened.
const WorkshopPage = lazy(() => import('@/features/workshop/WorkshopPage'))
const FlightPage = lazy(() => import('@/features/flight/FlightPage'))
const TelemetryPage = lazy(() => import('@/features/telemetry/TelemetryPage'))
const ReportPage = lazy(() => import('@/features/telemetry/report/ReportPage'))
const ScenariosPage = lazy(() => import('@/features/scenarios/ScenariosPage'))
const flight = (
  <Suspense fallback={<p className="px-6 pt-5 text-label text-fg-subtle">Loading flight simulator…</p>}>
    <FlightPage />
  </Suspense>
)

const AnalysisPage = lazy(() => import('@/features/analysis/AnalysisPage'))
const analysis = (
  <Suspense fallback={<p className="px-6 pt-5 text-label text-fg-subtle">Loading analysis…</p>}>
    <AnalysisPage />
  </Suspense>
)

const TuningPage = lazy(() => import('@/features/tuning/TuningPage'))
const tuning = (
  <Suspense fallback={<p className="px-6 pt-5 text-label text-fg-subtle">Loading tuning…</p>}>
    <TuningPage />
  </Suspense>
)

const scenarios = (
  <Suspense fallback={<p className="px-6 pt-5 text-label text-fg-subtle">Loading scenarios…</p>}>
    <ScenariosPage />
  </Suspense>
)

// The Electrical Designer pulls in React Flow; load it only when opened.
const ElectricalPage = lazy(() => import('@/features/electrical/ElectricalPage'))
const electrical = (
  <Suspense fallback={<p className="px-6 pt-5 text-label text-fg-subtle">Loading Electrical Designer…</p>}>
    <ElectricalPage />
  </Suspense>
)

const workshop = (
  <Suspense fallback={<p className="px-6 pt-5 text-label text-fg-subtle">Loading workshop…</p>}>
    <WorkshopPage />
  </Suspense>
)

function RootError(): never {
  throw useRouteError()
}

const router = createHashRouter(createRoutesFromElements(
  <Route element={<AppShell />} errorElement={<RootError />}>
    <Route index element={<DashboardPage />} />
    <Route path="workshop" element={workshop} />
    <Route path="workshop/:projectId" element={workshop} />
    <Route path="flight" element={flight} />
    <Route path="flight/:projectId" element={flight} />
    <Route path="analysis" element={analysis} />
    <Route path="analysis/:projectId" element={analysis} />
    <Route path="scenarios" element={scenarios} />
    <Route path="scenarios/:projectId" element={scenarios} />
    <Route path="tuning" element={tuning} />
    <Route path="tuning/:projectId" element={tuning} />
    <Route path="telemetry" element={<Suspense fallback={<p className="px-6 pt-5 text-fg-muted">Loading telemetry…</p>}><TelemetryPage /></Suspense>} />
    <Route path="telemetry/report/:id" element={<Suspense fallback={<p className="px-6 pt-5 text-fg-muted">Loading report…</p>}><ReportPage /></Suspense>} />
    <Route path="input" element={<InputPage />} />
    <Route path="settings" element={<SettingsPage />} />
    <Route path="components" element={<ComponentsPage />} />
    <Route path="electrical" element={electrical} />
    <Route path="electrical/:projectId" element={electrical} />
    <Route path="projects" element={<ProjectsPage />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Route>
))

export function App() {
  return <RouterProvider router={router} />
}
