import { lazy, Suspense } from 'react'
import { createHashRouter, createRoutesFromElements, Navigate, Route, RouterProvider, useRouteError } from 'react-router'
import { LoadingPage } from '@/components/loading'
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
  <Suspense fallback={<LoadingPage>Loading flight simulator…</LoadingPage>}>
    <FlightPage />
  </Suspense>
)

const AnalysisPage = lazy(() => import('@/features/analysis/AnalysisPage'))
const analysis = (
  <Suspense fallback={<LoadingPage>Loading analysis…</LoadingPage>}>
    <AnalysisPage />
  </Suspense>
)

// The reports moved into Engineering Analysis › Analysis; this keeps old /reports links working.
const ReportsRedirect = lazy(() => import('@/features/reports/ReportsPage'))
const reports = (
  <Suspense fallback={<LoadingPage>Loading analysis…</LoadingPage>}>
    <ReportsRedirect />
  </Suspense>
)

const TuningPage = lazy(() => import('@/features/tuning/TuningPage'))
const tuning = (
  <Suspense fallback={<LoadingPage>Loading tuning…</LoadingPage>}>
    <TuningPage />
  </Suspense>
)

const scenarios = (
  <Suspense fallback={<LoadingPage>Loading scenarios…</LoadingPage>}>
    <ScenariosPage />
  </Suspense>
)

// The Electrical Designer pulls in React Flow; load it only when opened.
const ElectricalPage = lazy(() => import('@/features/electrical/ElectricalPage'))
const electrical = (
  <Suspense fallback={<LoadingPage>Loading Electrical Designer…</LoadingPage>}>
    <ElectricalPage />
  </Suspense>
)

const workshop = (
  <Suspense fallback={<LoadingPage>Loading workshop…</LoadingPage>}>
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
    <Route path="reports" element={reports} />
    <Route path="reports/:projectId" element={reports} />
    <Route path="scenarios" element={scenarios} />
    <Route path="scenarios/:projectId" element={scenarios} />
    <Route path="tuning" element={tuning} />
    <Route path="tuning/:projectId" element={tuning} />
    <Route path="telemetry" element={<Suspense fallback={<LoadingPage>Loading telemetry…</LoadingPage>}><TelemetryPage /></Suspense>} />
    <Route path="telemetry/report/:id" element={<Suspense fallback={<LoadingPage>Loading report…</LoadingPage>}><ReportPage /></Suspense>} />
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
