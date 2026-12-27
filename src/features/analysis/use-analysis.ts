import { useEffect, useMemo, useState } from 'react'
import type { AssemblyDocument, Project } from '../../../electron/ipc/contract'
import { useComponents } from '@/stores/components'
import { buildFrame } from '@/three/frame-geometry'
import { useAssembly } from '../workshop/assembly-store'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { useWorkshopView } from '../workshop/view-store'
import { analyse, type Analysis } from './analysis'

export type ProjectAnalysis =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; doc: AssemblyDocument; analysis: Analysis }

/**
 * Loads a project's saved assembly and the library, and derives its `Analysis`: shared by the
 * Engineering Analysis page and the Analysis reports, so both show the same numbers.
 */
export function useProjectAnalysis(project: Project): ProjectAnalysis {
  const doc = useAssembly((s) => (s.projectId === project.id ? s.doc : null))
  const assemblyError = useAssembly((s) => s.error)
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const tolerance = useWorkshopView((s) => s.balanceTolerance)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    const load = async () => {
      // Keep pending workshop edits before the shared assembly store is switched.
      await useAssembly.getState().flush()
      if (useAssembly.getState().projectId !== project.id || !useAssembly.getState().doc) await useAssembly.getState().load(project.id)
      await Promise.all([useComponents.getState().load(), useAssets.getState().load()])
      if (useComponents.getState().error) throw new Error(useComponents.getState().error!)
      if (alive) setReady(true)
    }
    void load().catch((e: unknown) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [project.id])
  const result = useMemo(() => {
    if (!doc) return null
    return analyse(doc, buildFrame(project.frameType, doc.frame, doc.motors), components, assets, tolerance)
  }, [doc, project.frameType, components, assets, tolerance])
  if (error || assemblyError) return { state: 'error', message: (error ?? assemblyError)! }
  if (!ready || !doc || !result) return { state: 'loading' }
  return { state: 'ready', doc, analysis: result }
}
