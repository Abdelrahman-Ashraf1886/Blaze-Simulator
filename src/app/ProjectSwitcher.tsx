import { Folder } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Select } from '@/components/ui/select'
import { useProjects } from '@/stores/projects'
import { switchTarget } from './nav'

export function ProjectSwitcher({ collapsed }: { collapsed: boolean }) {
  const projects = useProjects((s) => s.projects)
  const currentId = useProjects((s) => s.currentId)
  const { pathname } = useLocation()
  const navigate = useNavigate()

  if (!projects.length) return null
  const current = projects.find((p) => p.id === currentId)
  if (collapsed) {
    const name = current?.name ?? 'No project open'
    const label = `Current project: ${name}`
    return (
      <Link to="/projects" aria-label={label} title={label}
        className="mb-2 flex h-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-fg-muted hover:bg-hover hover:text-fg">
        <Folder className="size-4" strokeWidth={1.75} />
      </Link>
    )
  }

  return (
    <Select aria-label="Current project" className="mb-2 w-full min-w-0 shrink-0 truncate" value={current?.id ?? ''}
      onChange={(e) => {
        // A focused select takes arrow and letter keys meant for the page, and would switch project again.
        e.currentTarget.blur()
        // The address changes before a page that is still loading renders, so ask the address where the user is.
        void navigate(switchTarget(window.location.hash.slice(1) || pathname, e.target.value))
      }}>
      {!current && <option value="">No project open</option>}
      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
  )
}
