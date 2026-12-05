import { Plus } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { FRAME_SPECS, FRAME_TYPES, type FrameType } from '../../../electron/ipc/contract'
import { FrameGlyph } from '@/components/frame-glyph'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label } from '@/components/ui/field'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { getApi, unwrap } from '@/services/api'
import { useProjects } from '@/stores/projects'
import { DRONE_PRESETS, presetEstimates } from './preset-definitions'

/** Creates the project, then fills its assembly with the preset's linked parts. */
async function createFromPreset(name: string, presetId: string) {
  const preset = DRONE_PRESETS.find((p) => p.id === presetId)!
  const { presetAssembly } = await import('./presets')
  const project = await useProjects.getState().create({ name, frameType: preset.frameType })
  const api = getApi()
  const { projectId, revision, ...loaded } = unwrap(await api.assembly.load(project.id))
  const { updatedAt, ...base } = loaded
  void updatedAt
  const components = Object.fromEntries(unwrap(await api.components.list()).map((c) => [c.id, c]))
  unwrap(await api.assembly.save({ ...presetAssembly(preset, base, components), projectId, baseRevision: revision }))
}

export function CreateProjectDialog() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [frameType, setFrameType] = useState<FrameType>('quad-x')
  const [preset, setPreset] = useState('')
  /** The name last filled in from a preset; replaced on the next pick unless the user edited it. */
  const autoName = useRef('')
  const chosen = DRONE_PRESETS.find((p) => p.id === preset)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (preset) await createFromPreset(name, preset)
      else await useProjects.getState().create({ name, frameType })
      setOpen(false)
      setName('')
      setFrameType('quad-x')
      setPreset('')
      autoName.current = ''
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) setError(null)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="primary" data-testid="new-project">
          <Plus /> New project
        </Button>
      </DialogTrigger>
      <DialogContent title="New project" description="The frame layout sets rotor count and arm geometry.">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <Label htmlFor="project-name">Name</Label>
            <Input
              id="project-name"
              autoFocus
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!error}
              placeholder="e.g. 5-inch survey quad"
            />
          </div>

          <div>
            <div className="flex items-baseline gap-2">
              <Label htmlFor="project-preset">Start from</Label>
              {chosen && (
                <HelpTip topic="Preset estimates">
                  No source states these preset estimates. Replace them with your own values. Part estimates are marked on each part.
                </HelpTip>
              )}
            </div>
            <Select
              id="project-preset"
              data-testid="project-preset"
              value={preset}
              onChange={(e) => {
                setPreset(e.target.value)
                const p = DRONE_PRESETS.find((d) => d.id === e.target.value)
                if (p) setFrameType(p.frameType)
                if (!name.trim() || name === autoName.current) {
                  autoName.current = p?.name ?? ''
                  setName(autoName.current)
                }
              }}
              className="w-full text-body"
            >
              <option value="">Empty frame</option>
              {DRONE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  Ready drone: {p.name}
                </option>
              ))}
            </Select>
            {chosen && (
              <div className="mt-1 space-y-1 text-caption text-fg-subtle" data-testid="preset-details">
                <p>{chosen.description}</p>
                <p>
                  Ready to fly with these preset estimates:{' '}
                  {presetEstimates(chosen).join('; ')}.
                </p>
                {chosen.note && <p>{chosen.note}</p>}
              </div>
            )}
          </div>

          <fieldset disabled={!!preset} className="disabled:opacity-60">
            <legend className="mb-1.5 text-label font-medium text-fg-muted">Frame layout</legend>
            <div className="grid grid-cols-3 gap-2">
              {FRAME_TYPES.map((f) => (
                <label
                  key={f}
                  className="group flex cursor-pointer flex-col items-center gap-1 rounded-[var(--radius-sm)] border border-line-strong px-2 pb-2 pt-3 hover:border-fg-subtle has-[:checked]:border-accent has-[:checked]:bg-accent/8 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent"
                >
                  <input
                    type="radio"
                    name="frame-layout"
                    value={f}
                    checked={frameType === f}
                    onChange={() => setFrameType(f)}
                    className="sr-only"
                  />
                  <FrameGlyph type={f} className="mb-1 size-9 text-fg-subtle group-has-[:checked]:text-accent" />
                  <span className="text-label font-medium">{FRAME_SPECS[f].name}</span>
                  <span className="num text-caption text-fg-subtle">{FRAME_SPECS[f].rotors} rotors</span>
                </label>
              ))}
            </div>
          </fieldset>

          {error && (
            <p role="alert" className="text-label text-fault">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" disabled={busy || name.trim().length === 0}>
              Create project
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
