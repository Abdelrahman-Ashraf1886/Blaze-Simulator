import { ExternalLink, Plus, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import {
  CATEGORY_LABELS,
  COMPONENT_CATEGORIES,
  COMPONENT_FIELDS,
  componentFieldApplies,
  PORT_TYPES,
  type Component,
  type ComponentCategory,
  type FieldDef,
  type PortType,
} from '../../../electron/ipc/component-fields'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input, Label } from '@/components/ui/field'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { unitsOf, type Unit } from '@/domain/units'
import { useComponents } from '@/stores/components'
import { draftFrom, isDirty, today, toInput, type ComponentDraft, type DraftSource, type FieldDraft } from './editor-model'
import { formatValue, referenceKey, type NumberedReference } from './spec-format'

const SOURCE_OPTIONS: { value: DraftSource; label: string }[] = [
  { value: 'none', label: 'Not specified' },
  { value: 'manufacturer', label: 'Manufacturer document' },
  { value: 'shop', label: 'Shop page' },
  { value: 'measured', label: 'Measured by me' },
  { value: 'user', label: 'Entered without a document' },
]

/**
 * Create or edit a component. Every value needs a source; manufacturer values
 * need a URL or document and the date it was read (main enforces the same).
 */
export function ComponentEditor({
  component,
  initialCategory = 'motor',
  onClose,
  onSaved,
}: {
  /** null: create a new component. */
  component: Component | null
  initialCategory?: ComponentCategory
  onClose: () => void
  onSaved: (c: Component) => void
}) {
  const [draft, setDraft] = useState<ComponentDraft>(() => draftFrom(component, initialCategory))
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const requestClose = () => {
    if (isDirty(draft, component)) setConfirmDiscard(true)
    else onClose()
  }

  const setField = (key: string, patch: Partial<FieldDraft>) =>
    setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: { ...d.fields[key]!, ...patch } } }))

  const save = async () => {
    const r = toInput(draft)
    if (!r.ok) return setErrors(r.errors)
    setBusy(true)
    setErrors([])
    try {
      const store = useComponents.getState()
      const saved = component ? await store.update(component.id, component.revision, r.input) : await store.create(r.input)
      onSaved(saved)
    } catch (e) {
      // Main's messages name the field, joined with "; ".
      setErrors((e as Error).message.split('; '))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && requestClose()}>
      <DialogContent
        wide
        title={component ? `Edit ${component.name}` : 'New component'}
      >
        <form
          data-testid="component-editor"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
          className="space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {!component && (
              <div>
                <Label htmlFor="component-category">Category</Label>
                <Select
                  id="component-category"
                  value={draft.category}
                  onChange={(e) => setDraft(draftFrom(null, e.target.value as ComponentCategory))}
                  className="w-full"
                >
                  {COMPONENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <div>
              <Label htmlFor="component-name">Name</Label>
              <Input
                id="component-name"
                autoFocus
                maxLength={120}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Model as the manufacturer names it"
              />
            </div>
            <div>
              <Label htmlFor="component-manufacturer">Manufacturer</Label>
              <Input
                id="component-manufacturer"
                maxLength={80}
                value={draft.manufacturer}
                onChange={(e) => setDraft({ ...draft, manufacturer: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="component-notes">Notes</Label>
              <textarea
                id="component-notes"
                rows={2}
                maxLength={2000}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                className="w-full rounded-[var(--radius-sm)] border border-field-line bg-well px-2.5 py-1.5 text-body text-fg"
              />
            </div>
          </div>

          <fieldset className="min-w-0 border-t border-line">
            <legend className="pr-2">
              <span className="flex items-center gap-2 text-label font-medium text-fg-muted">
                Specifications
                <HelpTip topic="Component specifications">
                  Fill in what the datasheet states. Every value needs its source. Leave the rest as “Not specified”.
                </HelpTip>
              </span>
            </legend>
            {COMPONENT_FIELDS[draft.category]
              .filter((field) => componentFieldApplies(draft.category, draft.fields.role?.value, field.key))
              .map((f) => (
                <FieldRow key={`${draft.category}:${f.key}`} field={f} draft={draft.fields[f.key]!} set={(p) => setField(f.key, p)} />
              ))}
          </fieldset>
          <InactiveSpecs category={draft.category} role={draft.fields.role?.value} specs={draft.storedSpecs} />

          {errors.length > 0 && (
            <ul role="alert" data-testid="editor-errors" className="space-y-0.5 text-label text-fault">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {component ? 'Save changes' : 'Add to library'}
            </Button>
          </div>
        </form>
      </DialogContent>
      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent title="Discard changes?" description="Your changes will be lost.">
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setConfirmDiscard(false)}>
              Keep editing
            </Button>
            <Button type="button" variant="danger" onClick={onClose}>
              Discard
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}

export function ReferenceMarker({ reference }: { reference: NumberedReference }) {
  if (reference.url) {
    return (
      <a
        href={reference.url}
        target="_blank"
        rel="noreferrer"
        title={reference.label}
        className="relative inline-flex items-center gap-0.5 text-caption text-fg-subtle hover:text-accent hover:underline"
      >
        <span className="num">[{reference.index}]</span>
        <span className="sr-only"> {reference.label}</span>
        <ExternalLink className="size-3" aria-hidden="true" />
      </a>
    )
  }
  return (
    <span className="relative text-caption text-fg-subtle" title={reference.label}>
      <span className="num">[{reference.index}]</span>
      <span className="sr-only"> {reference.label}</span>
    </span>
  )
}

export function InactiveSpecs({ category, role, specs, references }: {
  category: ComponentCategory
  role: string | undefined
  specs: Component['specs']
  references?: ReadonlyMap<string, NumberedReference>
}) {
  const entries = COMPONENT_FIELDS[category].flatMap((field) => {
    const spec = specs[field.key]
    return spec && !componentFieldApplies(category, role, field.key) ? [{ field, spec }] : []
  })
  if (!entries.length) return null
  return (
    <aside className="mt-2 rounded-sm border border-line p-2 text-label text-fg-muted">
      <p>Fields that do not apply to this role</p>
      <dl>
        {entries.map(({ field, spec }) => {
          const key = referenceKey(spec.reference)
          const ref = key ? references?.get(key) : undefined
          return (
            <div key={field.key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
              <dt className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                {field.label}
                {ref && <ReferenceMarker reference={ref} />}
              </dt>
              <dd className="num ml-auto">{formatValue(field, spec)}</dd>
            </div>
          )
        })}
      </dl>
    </aside>
  )
}

function FieldRow({ field: f, draft: d, set }: { field: FieldDef; draft: FieldDraft; set: (p: Partial<FieldDraft>) => void }) {
  const id = `spec-${f.key}`
  const off = d.source === 'none'
  const cited = d.source === 'manufacturer' || d.source === 'shop' || d.source === 'measured'
  return (
    <div className="border-b border-line/60 py-2" data-testid={`field-${f.key}`}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="w-[170px] shrink-0 text-label text-fg-muted">
          {f.label}
          {f.help && <span className="block text-caption leading-tight text-fg-subtle">{f.help}</span>}
        </label>
        <div className={cn('flex min-w-0 flex-1 items-center gap-1.5', off && 'opacity-60')}>
          <ValueInput id={id} field={f} draft={d} set={set} />
        </div>
        <Select
          aria-label={`${f.label} source`}
          value={d.source}
          onChange={(e) => {
            const source = e.target.value as DraftSource
            set({ source, ...((source === 'manufacturer' || source === 'shop') && !d.retrieved ? { retrieved: today() } : {}) })
          }}
          className="w-[190px]"
        >
          {SOURCE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </div>
      {f.kind === 'ports' && !off && <PortsEditor draft={d} set={set} />}
      {f.kind === 'table' && !off && <TableEditor field={f} draft={d} set={set} />}
      {!off && (
        <div className="mt-1.5 grid gap-1.5 pl-0 sm:grid-cols-2 sm:pl-[178px]">
          {cited && (
            <>
              <SmallInput label="Source URL" value={d.url} onChange={(url) => set({ url })} placeholder="https://…" />
              <SmallInput label="Or document title" value={d.document} onChange={(document) => set({ document })} />
              <SmallInput label="Page, table or section" value={d.locator} onChange={(locator) => set({ locator })} />
              <SmallInput label="Read on" type="date" value={d.retrieved} onChange={(retrieved) => set({ retrieved })} />
            </>
          )}
          <SmallInput label="Condition" value={d.condition} onChange={(condition) => set({ condition })} placeholder="e.g. 10 s burst, at 25 °C" />
        </div>
      )}
    </div>
  )
}

function ValueInput({ id, field: f, draft: d, set }: { id: string; field: FieldDef; draft: FieldDraft; set: (p: Partial<FieldDraft>) => void }) {
  if (f.kind === 'choice') {
    return (
      <Select id={id} value={d.value} onChange={(e) => set({ value: e.target.value })} className="w-full max-w-[220px]">
        <option value="">—</option>
        {f.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    )
  }
  if (f.kind === 'ports' || f.kind === 'table') {
    const n = f.kind === 'ports' ? d.ports.length : d.rows.length
    return (
      <span id={id} className="text-label text-fg-subtle">
        {d.source === 'none' ? 'Choose a source to add entries' : `${n} ${f.kind === 'ports' ? 'port' : 'row'}${n === 1 ? '' : 's'}`}
      </span>
    )
  }
  return (
    <>
      <Input
        id={id}
        className="h-8 w-full max-w-[160px] text-right num"
        inputMode={f.kind === 'text' ? 'text' : 'decimal'}
        maxLength={f.kind === 'text' ? f.maxLength : 40}
        value={d.value}
        onChange={(e) => set({ value: e.target.value })}
      />
      {f.kind === 'quantity' && (
        <Select aria-label={`${f.label} unit`} value={d.unit ?? f.unit} onChange={(e) => set({ unit: e.target.value as Unit })}>
          {unitsOf(f.dimension).map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </Select>
      )}
    </>
  )
}

function PortsEditor({ draft: d, set }: { draft: FieldDraft; set: (p: Partial<FieldDraft>) => void }) {
  const update = (i: number, patch: Partial<{ name: string; type: PortType }>) =>
    set({ ports: d.ports.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  return (
    <div className="mt-1.5 space-y-1 sm:pl-[178px]">
      {d.ports.map((p, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <Input aria-label={`Port ${i + 1} name`} className="h-7 max-w-[140px]" value={p.name} maxLength={40} onChange={(e) => update(i, { name: e.target.value })} />
          <Select aria-label={`Port ${i + 1} type`} value={p.type} onChange={(e) => update(i, { type: e.target.value as PortType })}>
            {PORT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t.toUpperCase()}
              </option>
            ))}
          </Select>
          <IconButton label={`Remove port ${i + 1}`} onClick={() => set({ ports: d.ports.filter((_, j) => j !== i) })}>
            <X />
          </IconButton>
        </div>
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={() => set({ ports: [...d.ports, { name: '', type: 'uart' }] })}>
        <Plus /> Add port
      </Button>
    </div>
  )
}

function TableEditor({ field: f, draft: d, set }: { field: Extract<FieldDef, { kind: 'table' }>; draft: FieldDraft; set: (p: Partial<FieldDraft>) => void }) {
  const update = (i: number, key: string, v: string) => set({ rows: d.rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)) })
  return (
    <div className="mt-1.5 overflow-x-auto sm:pl-[178px]">
      <table className="text-label">
        <thead>
          <tr>
            {f.columns.map((c) => (
              <th key={c.key} className="px-1 pb-1 text-left font-medium text-fg-muted">
                {c.label}
                {c.kind === 'quantity' && (
                  <Select
                    aria-label={`${c.label} unit`}
                    value={d.units[c.key] ?? c.unit}
                    onChange={(e) => set({ units: { ...d.units, [c.key]: e.target.value as Unit } })}
                    className="ml-1 text-caption"
                  >
                    {unitsOf(c.dimension).map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </Select>
                )}
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {d.rows.map((r, i) => (
            <tr key={i}>
              {f.columns.map((c) => (
                <td key={c.key} className="px-1 py-0.5">
                  <Input aria-label={`Row ${i + 1} ${c.label}`} className="h-7 w-[84px] num" value={r[c.key] ?? ''} onChange={(e) => update(i, c.key, e.target.value)} />
                </td>
              ))}
              <td>
                <IconButton label={`Remove row ${i + 1}`} onClick={() => set({ rows: d.rows.filter((_, j) => j !== i) })}>
                  <X />
                </IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button type="button" size="sm" variant="ghost" onClick={() => set({ rows: [...d.rows, {}] })}>
        <Plus /> Add row
      </Button>
    </div>
  )
}

function SmallInput({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  type?: string
}) {
  return (
    <label className="flex min-w-0 items-center gap-2 text-caption text-fg-subtle">
      <span className="w-[92px] shrink-0">{label}</span>
      <Input type={type} className="h-7 text-label" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="h-auto p-1" aria-label={label} title={label} onClick={onClick}>
      {children}
    </Button>
  )
}
