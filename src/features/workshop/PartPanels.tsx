import {
  BatteryFull,
  Box,
  Camera,
  CircuitBoard,
  Cog,
  Copy,
  Cpu,
  Fan,
  Footprints,
  Gauge,
  Info,
  Package,
  Satellite,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import * as Popover from '@radix-ui/react-popover'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CAMERA_FOV_DEG,
  MODEL_UNITS,
  PART_ATTACHMENTS,
  PART_KINDS,
  type AssemblyDocument,
  type AssemblyPart,
  type PartAttachment,
  type PartKind,
  type PartShape,
  type ValueSource,
} from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { CompactFieldRow, NumberField, numberParser } from '@/components/number-field'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { FrameGeometry } from '@/three/frame-geometry'
import {
  PART_LABELS,
  addPart,
  attach,
  attachableParts,
  copyToMotorMounts,
  deletePart,
  freeMotorMounts,
  duplicatePart,
  fromEulerDeg,
  shapeExtent,
  subtreeIds,
  toEulerDeg,
  updatePart,
  type AssetBounds,
  type AttachTarget,
} from './assembly-ops'
import { useAssembly } from './assembly-store'
import { useAssets } from './asset-store'
import { toMm } from './frame-values'
import { Segmented, SegmentButton } from '@/components/ui/toolbar'
import { Select } from '@/components/ui/select'
import { ModelImport, formatSize } from './ModelImport'
import { UNIT_LABELS } from '@/three/model-units'
import { useComponents } from '@/stores/components'
import { CATEGORY_LABELS, COMPONENT_FIELDS, isOverridable, type Component, type Provenance, type QuantityValue, type SpecValue } from '../../../electron/ipc/component-fields'
import { HelpTip } from '@/components/ui/help-tip'
import { SOURCE_LABELS, formatNumber, formatReference, formatValue } from '../components/spec-format'
import {
  KIND_CATEGORIES,
  cameraFov,
  effectiveMass,
  effectiveShape,
  linkableComponents,
  linkedComponent,
  linkedShape,
  type ComponentIndex,
} from './links'
import { resolveSpec, type SpecLayer } from '@/domain/spec-resolution'
import { UserValueEditor } from '../components/UserValueEditor'

import { componentIndex, useComponentIndex } from './component-index'
import { addPlaced, attachPlaced, editSize } from './place-actions'
export { useComponentIndex }
const shapeOfFor = (components: ComponentIndex) => (p: AssemblyPart) => effectiveShape(p, components)
import { InertiaEditor } from './InertiaEditor'
import { damageConfig } from './damage-input'
import { partCrashSurvival, VALUE_SOURCE_LABELS } from '../flight/damage-notes'
import { useWorkshopView, type Selection } from './view-store'

const KIND_ICON: Record<PartKind, LucideIcon> = {
  motor: Cog,
  propeller: Fan,
  battery: BatteryFull,
  'flight-controller': Cpu,
  esc: CircuitBoard,
  gps: Satellite,
  camera: Camera,
  sensor: Gauge,
  'landing-gear': Footprints,
  payload: Package,
  custom: Box,
}

const ATTACHMENT_LABELS: Record<PartAttachment, string> = {
  screws: 'Screws',
  standoffs: 'Standoffs',
  strap: 'Hook-and-loop strap',
  tape: 'Double-sided foam tape',
  pressFit: 'Press-fit',
}

const edit = (label: string, recipe: (d: AssemblyDocument) => AssemblyDocument) =>
  useAssembly.getState().edit(label, recipe)

/** Where a new part goes, given the current selection. */
export function targetFor(selection: Selection): AttachTarget {
  if (selection?.kind === 'mount') return { kind: 'mount', id: selection.id }
  if (selection?.kind === 'part') return { kind: 'part', id: selection.id }
  return { kind: 'none' }
}

function mountLabel(geo: FrameGeometry, id: string): string {
  const m = geo.motors.find((x) => x.id === id)
  if (m) return `Motor ${m.number} mount`
  return geo.plates.find((p) => p.id === id)?.name ?? geo.armMounts.find((a) => a.id === id)?.name ?? id
}

function targetLabel(geo: FrameGeometry, doc: AssemblyDocument, t: AttachTarget): string {
  if (t.kind === 'mount') return mountLabel(geo, t.id)
  if (t.kind === 'part') return doc.parts.find((p) => p.id === t.id)?.name ?? 'part'
  return 'top of the frame (free)'
}

// ---- Library ------------------------------------------------------------------

/** MIME type of a part kind dragged from the library onto the viewport. */
export const PART_DRAG_TYPE = 'application/x-blaze-part-kind'

/**
 * Adds a new part of `kind` to `target`, placed clear of the other parts on what it rests
 * on (placement.ts), as one undo step, and selects it. If there is no free spot, nothing is
 * added and the reason is shown under "Add part".
 */
export function addLibraryPart(kind: PartKind, target: AttachTarget, frameTop: number, geo: FrameGeometry) {
  // Landing gear belongs under the frame: with nothing selected it goes on the bottom plate.
  const to: AttachTarget = kind === 'landing-gear' && target.kind === 'none' ? { kind: 'mount', id: 'plate-bottom' } : target
  addPlaced(`Add ${PART_LABELS[kind].toLowerCase()}`, geo, (d, index, assets) => {
    const r = addPart(d, kind, to, frameTop, undefined, assets, shapeOfFor(index))
    return { doc: r.doc, roots: [r.part.id] }
  })
}

/** Why the last placement was refused. Its message may be off screen in a scrolled panel. */
function usePlacementNote(reveal: boolean) {
  const note = useWorkshopView((s) => s.placementNote)
  const refusals = useWorkshopView((s) => s.placementRefusals)
  const noteRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (note && reveal) noteRef.current?.scrollIntoView({ block: 'nearest' })
  }, [note, refusals, reveal])
  return { note, noteRef }
}

export function PartLibrary({ doc, geo, frameTop }: { doc: AssemblyDocument; geo: FrameGeometry; frameTop: number }) {
  const selection = useWorkshopView((s) => s.selection)
  const target = targetFor(selection)
  const add = (kind: PartKind) => addLibraryPart(kind, target, frameTop, geo)
  // With a part selected the inspector shows the note, so this panel keeps its place.
  const { note, noteRef } = usePlacementNote(selection?.kind !== 'part')
  return (
    <div data-testid="part-library">
      <div className="grid grid-cols-1 gap-1 border-t border-line pt-2 @min-[180px]:grid-cols-2">
        {PART_KINDS.map((kind) => {
          const Icon = KIND_ICON[kind]
          return (
            <button
              key={kind}
              id={`add-part-${kind}`}
              type="button"
              onClick={() => add(kind)}
              draggable
              title={`Add a ${PART_LABELS[kind].toLowerCase()}, or drag it onto a mount in the viewport`}
              onDragStart={(e) => {
                e.dataTransfer.setData(PART_DRAG_TYPE, kind)
                e.dataTransfer.effectAllowed = 'copy'
                useWorkshopView.getState().setLibraryDrag(kind)
              }}
              onDragEnd={() => {
                useWorkshopView.getState().setLibraryDrag(null)
                useWorkshopView.getState().setSnapTarget(null)
              }}
              className="flex min-h-8 items-center gap-1.5 rounded-[var(--radius-sm)] bg-raised px-1.5 py-1 text-left text-label leading-tight text-fg-muted hover:bg-hover hover:text-fg"
            >
              <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="min-w-0">{PART_LABELS[kind]}</span>
            </button>
          )
        })}
      </div>
      {note && (
        <p ref={noteRef} role="alert" data-testid="placement-error" className="mt-1.5 text-label leading-relaxed text-fault">
          {note}
        </p>
      )}
      <ModelImport target={target} frameTop={frameTop} geo={geo} />
      <p className="mt-2 text-label text-fg-subtle" data-testid="add-target">
        Adds to {targetLabel(geo, doc, target)}, or drag onto a mount.
      </p>
    </div>
  )
}

// ---- Assembly tree --------------------------------------------------------------

export function AssemblyTree({ doc, geo }: { doc: AssemblyDocument; geo: FrameGeometry }) {
  const selection = useWorkshopView((s) => s.selection)
  const components = useComponentIndex()
  if (doc.parts.length === 0) {
    return <p className="border-t border-line py-3 text-label text-fg-subtle">No parts yet.</p>
  }
  const mountIds = new Set([...geo.motors.map((m) => m.id), ...geo.plates.map((p) => p.id), ...geo.armMounts.map((a) => a.id)])
  const childrenOf = (parentId: string) => doc.parts.filter((p) => p.parentId === parentId)
  // Roots of one mount group, or (mountId = null) the free parts.
  const roots = (mountId: string | null) =>
    doc.parts.filter((p) => p.parentId === null && (mountId === null ? !mountIds.has(p.mountId ?? '') : p.mountId === mountId))

  const rows = (parts: AssemblyPart[], depth: number): ReactNode =>
    parts.map((p) => (
      <li key={p.id}>
        <button
          type="button"
          data-testid="part-row"
          data-name={p.name}
          aria-pressed={selection?.kind === 'part' && selection.id === p.id}
          onClick={() => useWorkshopView.getState().selectPart(p.id)}
          style={{ paddingLeft: 8 + depth * 14 }}
          className={cn(
            'flex w-full items-center gap-2 rounded-[var(--radius-sm)] py-1 pr-2 text-left text-label hover:bg-hover/60',
            selection?.kind === 'part' && selection.id === p.id ? 'bg-hover text-fg' : 'text-fg-muted',
          )}
        >
          <span className="min-w-0 flex-1 truncate">{p.name}</span>
          {effectiveMass(p, components) === null && <span className="shrink-0 text-caption text-fg-subtle">no mass</span>}
        </button>
        {childrenOf(p.id).length > 0 && <ul>{rows(childrenOf(p.id), depth + 1)}</ul>}
      </li>
    ))

  const groups = [
    ...geo.motors.map((m) => ({ id: m.id, label: `Motor ${m.number} · ${m.name}` })),
    ...geo.plates.map((p) => ({ id: p.id, label: p.name })),
    ...geo.armMounts.map((a) => ({ id: a.id, label: a.name })),
  ]
  return (
    <div className="border-t border-line pt-1" data-testid="assembly-tree">
      {groups.map((g) => {
        const parts = roots(g.id)
        if (parts.length === 0) return null
        return (
          <div key={g.id} className="py-1">
            <div className="px-2 py-0.5 text-caption text-fg-subtle">{g.label}</div>
            <ul>{rows(parts, 0)}</ul>
          </div>
        )
      })}
      {roots(null).length > 0 && (
        <div className="py-1">
          <div className="px-2 py-0.5 text-caption text-fg-subtle">Free</div>
          <ul>{rows(roots(null), 0)}</ul>
        </div>
      )}
    </div>
  )
}

// ---- Inspector -------------------------------------------------------------------

const lengthMm = numberParser(0.1, 3000, 'mm')
const coordMm = numberParser(-10000, 10000, 'mm')
const angleDeg = numberParser(-360, 360, '°')
const massG = (text: string): { ok: true; value: number | null } | { ok: false; message: string } => {
  if (text.trim() === '') return { ok: true, value: null }
  const r = numberParser(0.1, 1_000_000, 'g')(text)
  return r.ok ? { ok: true, value: r.value } : r
}

export function PartInspector({ doc, geo }: { doc: AssemblyDocument; geo: FrameGeometry }) {
  const selection = useWorkshopView((s) => s.selection)
  const part = selection?.kind === 'part' ? doc.parts.find((p) => p.id === selection.id) : undefined
  const assets = useAssets((s) => s.assets)
  const library = useComponents((s) => s.components)
  const { note, noteRef } = usePlacementNote(true)
  const components = componentIndex(library)
  if (!part) return null
  const id = part.id
  const linked = linkedComponent(part, components)
  const linkedSize = linked ? linkedShape(part, linked) : null
  const mass = effectiveMass(part, components)
  const shapeOf = shapeOfFor(components)
  const set = (label: string, patch: Partial<AssemblyPart>) => edit(label, (d) => updatePart(d, id, patch))
  const isMount = (m: string | null) => !!m && (geo.motors.some((x) => x.id === m) || geo.plates.some((x) => x.id === m) || geo.armMounts.some((x) => x.id === m))
  const attachedTo = part.parentId !== null ? `part:${part.parentId}` : isMount(part.mountId) ? `mount:${part.mountId}` : 'none'
  const relativeTo =
    attachedTo === 'none'
      ? 'world'
      : attachedTo.startsWith('mount:')
        ? mountLabel(geo, part.mountId!)
        : (doc.parts.find((p) => p.id === part.parentId)?.name ?? 'parent')
  const euler = toEulerDeg(part.rotation)
  const attached = subtreeIds(doc, id).size - 1

  return (
    <Section
      title={part.name}
      testId="part-inspector"
      actions={
        <button
          type="button"
          aria-label="Clear selection"
          title="Clear selection (Esc)"
          onClick={() => useWorkshopView.getState().clearSelection()}
          className="rounded-[var(--radius-sm)] p-1 text-fg-subtle hover:bg-hover hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      }
    >
      {note && (
        <p ref={noteRef} role="alert" data-testid="placement-error-inspector" className="mb-2 text-label leading-relaxed text-fault">
          {note}
        </p>
      )}
      <Section title="Identity" collapsible persistKey="workshop.inspector.identity">
        <div className="border-t border-line">
          <NameField key={`name:${part.name}`} part={part} />
          <Row label="Kind" wide>
            <Select
              aria-label="Kind"
              value={part.kind}
              onChange={(e) => {
                const kind = e.target.value as PartKind
                // A link that does not fit the new kind is removed in the same step.
                const keep = !!linked && KIND_CATEGORIES[kind].includes(linked.category)
                set(`Change ${part.name} kind`, { kind, ...(part.componentId && !keep ? { componentId: null } : {}) })
              }}
              className="@min-[200px]:flex-1"
            >
              {PART_KINDS.map((k) => (
                <option key={k} value={k}>
                  {PART_LABELS[k]}
                </option>
              ))}
            </Select>
          </Row>
          <Row label="Attached to" wide>
            <Select
              aria-label="Attached to"
              value={attachedTo}
              onChange={(e) => {
                const v = e.target.value
                const target: AttachTarget =
                  v === 'none' ? { kind: 'none' } : v.startsWith('mount:') ? { kind: 'mount', id: v.slice(6) } : { kind: 'part', id: v.slice(5) }
                attachPlaced(`Attach ${part.name}`, geo, id, (d) => attach(d, geo, id, target, assets, shapeOf))
              }}
              className="@min-[200px]:flex-1"
            >
              <option value="none">Nothing (free)</option>
              <optgroup label="Frame">
                {geo.motors.map((m) => (
                  <option key={m.id} value={`mount:${m.id}`}>
                    Motor {m.number} mount
                  </option>
                ))}
                {geo.plates.map((p) => (
                  <option key={p.id} value={`mount:${p.id}`}>
                    {p.name}
                  </option>
                ))}
                {geo.armMounts.map((a) => (
                  <option key={a.id} value={`mount:${a.id}`}>
                    {a.name}
                  </option>
                ))}
              </optgroup>
              {attachableParts(doc, id).length > 0 && (
                <optgroup label="Parts">
                  {attachableParts(doc, id).map((p) => (
                    <option key={p.id} value={`part:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          </Row>
          <ComponentRow part={part} linked={linked} options={linkableComponents(part.kind, library)} geo={geo} />
        </div>
      </Section>

      <Section title="Shape" collapsible persistKey="workshop.inspector.shape" className="mt-2">
        <div className="border-t border-line">
          {part.shape.type === 'model' ? (
            <ModelFields part={part} shape={part.shape} />
          ) : linked && linkedSize ? (
            <LinkedSize component={linked} shape={linkedSize} />
          ) : (
            <>
              <Row label="Type">
                <Segmented label="Shape type">
                  {(['box', 'cylinder'] as const).map((type) => (
                    <SegmentButton
                      key={type}
                      className="px-2.5"
                      pressed={part.shape.type === type}
                      onClick={() => set(`Change ${part.name} shape`, { shape: convertShape(part.shape, type) })}
                    >
                      {type === 'box' ? 'Box' : 'Cylinder'}
                    </SegmentButton>
                  ))}
                </Segmented>
              </Row>
              <ShapeFields part={part} geo={geo} />
            </>
          )}
          <Row label="Size X × Y × Z">
            <span className="num text-label" data-testid="part-size">
              {(() => {
                const e = shapeExtent(effectiveShape(part, components), assets)
                return e ? `${formatSize(e)} mm` : 'unknown'
              })()}
            </span>
          </Row>
        </div>
      </Section>

      {part.kind === 'camera' && (
        <Section title="Camera" collapsible persistKey="workshop.inspector.camera" className="mt-2">
          <NumberField key={`${id}:${part.cameraFovDeg}`} id="part-camera-fov" label="Vertical field of view"
            initial={part.cameraFovDeg === undefined ? '' : String(part.cameraFovDeg)} unit="°" placeholder="Unset"
            parse={(text) => {
              if (text.trim() === '') return { ok: true, value: undefined }
              const value = Number(text.trim().replace(',', '.'))
              return value > CAMERA_FOV_DEG.min && value < CAMERA_FOV_DEG.max
                ? { ok: true, value }
                : { ok: false, message: 'Enter an angle between 0° and 180° (exclusive)' }
            }}
            onCommit={(cameraFovDeg) => set(`Set vertical FOV on ${part.name}`, { cameraFovDeg })} />
        </Section>
      )}
      <Section title="Placement" collapsible persistKey="workshop.inspector.placement" className="mt-2" summary={relativeTo}>
        <p className="mb-1 truncate text-label text-fg-subtle" title={`Relative to ${relativeTo}`}>Relative to {relativeTo}</p>
        <div className="border-t border-line">
          <CompactFieldRow label="Position (mm)">
            {(['X', 'Y', 'Z'] as const).map((axis, i) => (
              <NumberField
                key={`pos${axis}:${part.position[i]}`}
                id={`part-pos-${axis.toLowerCase()}`}
                label={`Position ${axis}`}
                compact
                prefix={axis}
                initial={toMm(part.position[i]!)}
                parse={coordMm}
                onCommit={(mm) => {
                  const position = [...part.position] as [number, number, number]
                  position[i] = mm / 1000
                  set(`Move ${part.name}`, { position })
                }}
              />
            ))}
          </CompactFieldRow>
          <CompactFieldRow label="Rotation (°)">
            {(['X', 'Y', 'Z'] as const).map((axis, i) => (
              <NumberField
                key={`rot${axis}:${Math.round(euler[i]! * 10) / 10}`}
                id={`part-rot-${axis.toLowerCase()}`}
                label={`Rotation ${axis}`}
                compact
                prefix={axis}
                initial={String(Math.round(euler[i]! * 10) / 10)}
                parse={angleDeg}
                onCommit={(deg) => {
                  const next = [...euler] as [number, number, number]
                  next[i] = deg
                  set(`Rotate ${part.name}`, { rotation: fromEulerDeg(next) })
                }}
              />
            ))}
          </CompactFieldRow>
        </div>
      </Section>

      {part.kind !== 'motor' && part.kind !== 'propeller' && (
        <Section title="Attachment" collapsible persistKey="workshop.inspector.attachment" className="mt-2">
          <div className="border-t border-line">
            <Row label="Attachment" wide>
              <Select
                id="part-attachment"
                aria-label="Attachment"
                data-testid="part-attachment"
                value={part.attachment ?? ''}
                onChange={(e) => {
                  const v = e.target.value as PartAttachment | ''
                  const attachment = v || undefined
                  set(attachment ? `Set ${part.name} attachment` : `Clear ${part.name} attachment`, { attachment })
                }}
                className="@min-[200px]:flex-1"
              >
                <option value="">Default for kind</option>
                {PART_ATTACHMENTS.map((a) => (
                  <option key={a} value={a}>
                    {ATTACHMENT_LABELS[a]}
                  </option>
                ))}
              </Select>
            </Row>
            <NumberField
              key={`fasteners:${part.fasteners ?? 'none'}`}
              id="part-fasteners"
              label="Fasteners"
              initial={part.fasteners === undefined ? '' : String(part.fasteners)}
              placeholder="Default"
              parse={(text) => {
                if (text.trim() === '') return { ok: true, value: undefined }
                const value = Number(text.trim())
                return Number.isInteger(value) && value >= 1 && value <= 32
                  ? { ok: true, value }
                  : { ok: false, message: 'Enter a whole number from 1 to 32' }
              }}
              onCommit={(fasteners) => set(fasteners === undefined ? `Clear ${part.name} fasteners` : `Set ${part.name} fasteners`, { fasteners })}
            />
          </div>
        </Section>
      )}

      <Section title="Mass" collapsible persistKey="workshop.inspector.mass" className="mt-2">
        <div className="border-t border-line">
          {mass?.from === 'component' && linked && mass.spec ? (
            <LinkedMass component={linked} massKg={mass.valueKg} own={part.mass?.valueKg ?? null} spec={mass.spec} />
          ) : (
            <div className={cn('relative', part.mass && 'pr-6')}>
              <NumberField
                key={`mass:${part.mass?.valueKg ?? 'none'}`}
                id="part-mass"
                label="Mass"
                initial={part.mass ? String(Math.round(part.mass.valueKg * 1e4) / 10) : ''}
                placeholder="not set"
                unit="g"
                parse={massG}
                onCommit={(g) =>
                  set(g === null ? `Clear ${part.name} mass` : `Set ${part.name} mass`, {
                    mass: g === null ? null : { valueKg: g / 1000, source: 'user' },
                  })
                }
              />
              {part.mass ? (
                <div className="absolute right-0 top-2.5">
                  <SourceTip field="Mass">Entered by you.</SourceTip>
                </div>
              ) : (
                <p className="mt-1.5 text-label text-fg-subtle">{linked
                  ? 'The linked component states no mass. Enter a measured value here.'
                  : 'Not set. Leave empty until you have a measured or datasheet value.'}</p>
              )}
            </div>
          )}
        </div>
      </Section>

      {part.componentId && components[part.componentId] && (
        <LinkedSpecs part={part} component={components[part.componentId]!} set={set} />
      )}

      <CrashSurvival doc={doc} geo={geo} part={part} components={components} assets={assets} />

      <Section title="Inertia" collapsible persistKey="workshop.inspector.inertia" className="mt-2">
        <InertiaEditor part={part} components={components} />
      </Section>

      <CopyToMounts doc={doc} geo={geo} part={part} />

      {/* -bottom-3 cancels the panel's padding, so nothing shows under the bar. */}
      <div className="sticky -bottom-3 z-10 -mx-4 mt-3 flex flex-wrap gap-2 border-t border-line bg-panel px-4 py-2 @max-[180px]:[&_svg]:hidden">
        <Button
          size="sm"
          onClick={() => {
            addPlaced(`Duplicate ${part.name}`, geo, (d) => {
              const r = duplicatePart(d, id)
              return { doc: r.doc, roots: r.rootId ? [r.rootId] : [] }
            })
          }}
          title="Duplicate (Ctrl+D)"
        >
          <Copy /> Duplicate
        </Button>
        <Button
          size="sm"
          variant="danger"
          title="Delete (Del)"
          onClick={() => deleteSelected(part, attached)}
        >
          <Trash2 /> Delete{attached > 0 ? ` (+${attached})` : ''}
        </Button>
      </div>
    </Section>
  )
}

/** "Copy to N more motor mounts", for a part sitting on a motor mount. */
function CopyToMounts({ doc, geo, part }: { doc: AssemblyDocument; geo: FrameGeometry; part: AssemblyPart }) {
  const onMotor = part.parentId === null && geo.motors.some((m) => m.id === part.mountId)
  if (!onMotor) return null
  const free = freeMotorMounts(doc, geo, part.id).length
  const extra = subtreeIds(doc, part.id).size - 1
  return (
    <div className="mt-3">
      <Button
        size="sm"
        className="w-full"
        data-testid="copy-to-mounts"
        disabled={free === 0}
        onClick={() =>
          addPlaced(`Copy ${part.name} to ${free} motor mount${free === 1 ? '' : 's'}`, geo, (d) => {
            const before = new Set(d.parts.map((p) => p.id))
            const next = copyToMotorMounts(d, geo, part.id).doc
            // Each copy must fit on its mount; if one does not, nothing is copied.
            return { doc: next, roots: next.parts.filter((p) => !before.has(p.id) && p.parentId === null).map((p) => p.id) }
          })
        }
      >
        <Copy /> {free === 0 ? 'Every motor mount has one' : `Copy to ${free} more motor mount${free === 1 ? '' : 's'}`}
      </Button>
      <p className="mt-1 text-label text-fg-subtle">
        {free === 0
          ? `Each motor mount already holds a ${PART_LABELS[part.kind].toLowerCase()}.`
          : `Same placement on each free mount${extra > 0 ? `, with the ${extra} part${extra === 1 ? '' : 's'} attached to it` : ''}.`}
      </p>
    </div>
  )
}

const LINKED_NOTE = 'Stated size and mass come from this component. Your own values are kept for when you unlink.'

/** Link to a library component of a fitting category, or unlink. Undoable like any edit. */
function ComponentRow({ part, linked, options, geo }: { part: AssemblyPart; linked: Component | null; options: Component[]; geo: FrameGeometry }) {
  const missing = !!part.componentId && !linked
  const groups = KIND_CATEGORIES[part.kind]
    .map((cat) => ({ cat, items: options.filter((c) => c.category === cat) }))
    .filter((g) => g.items.length > 0)
  return (
    <div className="relative py-1.5">
      <div className="flex min-h-6 items-center gap-1">
        <label htmlFor="part-component" className="text-label text-fg-muted">
          Component
        </label>
        {linked && <HelpTip topic="Linked component">{LINKED_NOTE}</HelpTip>}
      </div>
        <Select
          id="part-component"
          data-testid="part-component"
          value={part.componentId ?? ''}
          onChange={(e) => {
            const v = e.target.value
            const target = options.find((c) => c.id === v)
            // The component's stated size replaces the envelope: keep the part on its support.
            editSize(v ? `Link ${part.name} to ${target?.name ?? 'component'}` : `Unlink ${part.name}`, geo, part, {
              componentId: v || null, ...(part.kind === 'camera' && target && cameraFov(target)),
            })
          }}
          className="w-full"
        >
          <option value="">Not linked</option>
          {missing && <option value={part.componentId!}>Missing from library</option>}
          {groups.map((g) => (
            <optgroup key={g.cat} label={CATEGORY_LABELS[g.cat]}>
              {g.items.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.manufacturer ? `${c.manufacturer} ` : ''}
                  {c.name}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      <p className={linked ? 'sr-only' : 'mt-1 text-label text-fg-subtle'} data-testid="part-component-note">
        {missing
          ? 'The linked component is no longer in the library.'
          : linked
            ? LINKED_NOTE
            : options.length === 0
              ? `No ${KIND_CATEGORIES[part.kind].map((c) => CATEGORY_LABELS[c].toLowerCase()).join(' or ')} in the library yet.`
              : 'Link a library component to use its stated size and mass.'}
      </p>
    </div>
  )
}

function SourceTip({ field, children }: { field: string; children: ReactNode }) {
  const label = `Source for ${field}`
  return (
    <Popover.Root>
      <Popover.Trigger type="button" aria-label={label} title={label}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-muted hover:bg-hover hover:text-fg">
        <Info className="size-3.5" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label={label} align="end" sideOffset={5} collisionPadding={8}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[min(320px,var(--radix-popover-content-available-width))] space-y-1 overflow-y-auto rounded-sm border border-line bg-raised p-2.5 text-label text-fg-muted motion-safe:animate-pop-in">
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function SourceDetails({ spec, layer }: { spec: Provenance; layer?: SpecLayer }) {
  const { reference } = spec
  const ref = formatReference(reference)
  return (
    <>
      <p data-testid={layer ? 'part-spec-layer' : 'linked-source'}>
        {layer && `${LAYER_LABELS[layer]} · `}{SOURCE_LABELS[spec.source]}
      </p>
      {spec.condition && <p>{spec.condition}</p>}
      {ref &&
        (reference?.url ? (
          <a href={reference.url} target="_blank" rel="noreferrer" className="block break-words text-accent hover:underline">
            {reference.document && `${reference.document} · `}{ref}
          </a>
        ) : (
          <p>{ref}</p>
        ))}
    </>
  )
}

const LINK_SIZE_LABELS: Record<string, string> = {
  bodyDiameter: 'Diameter',
  bodyLength: 'Length (Z)',
  diameter: 'Diameter',
  length: 'Length X',
  width: 'Width Y',
  height: 'Height Z',
}

function LinkedSize({ component: c, shape }: { component: Component; shape: PartShape }) {
  const keys = c.category === 'motor' ? ['bodyDiameter', 'bodyLength'] : c.category === 'propeller' ? ['diameter'] : ['length', 'width', 'height']
  return (
    <div data-testid="linked-size">
      <Row label="Shape">
        <span className="text-label text-fg-muted">{shape.type === 'box' ? 'Box' : 'Cylinder'} · from the component</span>
      </Row>
      {keys.map((k) => {
        const spec = c.specs[k] as QuantityValue | undefined
        if (!spec) return null
        return (
          <div key={k} data-testid={`linked-${k}`}>
            <Row label={LINK_SIZE_LABELS[k]!}>
              <div className="flex items-center gap-1">
                <span className="num text-label">{formatNumber(spec.value)} {spec.unit}</span>
                <SourceTip field={LINK_SIZE_LABELS[k]!}><SourceDetails spec={spec} /></SourceTip>
              </div>
            </Row>
          </div>
        )
      })}
    </div>
  )
}

function LinkedMass({ component, massKg, own, spec }: { component: Component; massKg: number; own: number | null; spec: Provenance }) {
  const g = (kg: number) => `${formatNumber(Math.round(kg * 1e5) / 100)} g`
  return (
    <div data-testid="linked-mass">
      <Row label="Mass">
        <div className="flex items-center gap-1">
          <span className="num text-label" data-testid="part-mass-linked">{g(massKg)}</span>
          <SourceTip field="Mass">
            <SourceDetails spec={spec} />
            <p>From {component.name}. Your own value ({own === null ? 'not set' : g(own)}) is kept for when you unlink.</p>
          </SourceTip>
        </div>
      </Row>
    </div>
  )
}

export function deleteSelected(part: AssemblyPart, attached: number) {
  edit(
    attached > 0 ? `Delete ${part.name} and ${attached} attached part${attached > 1 ? 's' : ''}` : `Delete ${part.name}`,
    (d) => deletePart(d, part.id),
  )
  useWorkshopView.getState().clearSelection()
}

function convertShape(shape: PartShape, to: string): PartShape {
  if (to === 'cylinder' && shape.type === 'box') {
    return { type: 'cylinder', radius: Math.max(shape.size[0], shape.size[1]) / 2, height: shape.size[2] }
  }
  if (to === 'box' && shape.type === 'cylinder') {
    return { type: 'box', size: [shape.radius * 2, shape.radius * 2, shape.height] }
  }
  return shape
}

function ShapeFields({ part, geo }: { part: AssemblyPart; geo: FrameGeometry }) {
  const s = part.shape
  const set = (shape: PartShape) => editSize(`Resize ${part.name}`, geo, part, { shape })
  if (s.type === 'box') {
    return (
      <CompactFieldRow label="Box size (mm)">
        {(['Length X', 'Width Y', 'Height Z'] as const).map((label, i) => (
          <NumberField
            key={`box${i}:${s.size[i]}`}
            id={`part-size-${i}`}
            label={label}
            compact
            prefix={label.slice(-1)}
            initial={toMm(s.size[i]!)}
            parse={lengthMm}
            onCommit={(mm) => {
              const size = [...s.size] as [number, number, number]
              size[i] = mm / 1000
              set({ type: 'box', size })
            }}
          />
        ))}
      </CompactFieldRow>
    )
  }
  if (s.type === 'cylinder') {
    return (
      <>
        <NumberField
          key={`dia:${s.radius}`}
          id="part-diameter"
          label="Diameter"
          initial={toMm(s.radius * 2)}
          unit="mm"
          parse={lengthMm}
          onCommit={(mm) => set({ ...s, radius: mm / 2000 })}
        />
        <NumberField
          key={`h:${s.height}`}
          id="part-height"
          label="Height Z"
          initial={toMm(s.height)}
          unit="mm"
          parse={lengthMm}
          onCommit={(mm) => set({ ...s, height: mm / 1000 })}
        />
      </>
    )
  }
  return null
}

function ModelFields({ part, shape }: { part: AssemblyPart; shape: Extract<PartShape, { type: 'model' }> }) {
  const asset = useAssets((s) => s.assets[shape.assetId])
  const status = useAssets((s) => s.status[shape.assetId])
  const set = (label: string, next: Partial<typeof shape>) =>
    edit(label, (d) => updatePart(d, part.id, { shape: { ...shape, ...next } }))
  return (
    <>
      <Row label="File">
        <span className="min-w-0 truncate text-label" title={asset?.filename}>
          {asset?.filename ?? 'missing from the asset store'}
        </span>
      </Row>
      <Row label="Units in file" wide>
        <Select
          aria-label="Units in file"
          value={shape.units}
          onChange={(e) => set(`Change ${part.name} units`, { units: e.target.value as typeof shape.units })}
          className="@min-[200px]:flex-1"
        >
          {MODEL_UNITS.map((u) => (
            <option key={u} value={u}>
              {UNIT_LABELS[u]}
            </option>
          ))}
        </Select>
      </Row>
      <Row label="Up axis in file">
        <Segmented label="Up axis in file">
          {(['y', 'z'] as const).map((upAxis) => (
            <SegmentButton
              key={upAxis}
              className="px-2.5"
              pressed={shape.upAxis === upAxis}
              onClick={() => set(`Change ${part.name} up axis`, { upAxis })}
            >
              {upAxis === 'y' ? '+Y' : '+Z'}
            </SegmentButton>
          ))}
        </Segmented>
      </Row>
      <Row label="Display">
        <span
          data-testid="model-status"
          data-state={status?.state ?? 'loading'}
          className={cn('text-label', status?.state === 'error' ? 'text-fault' : 'text-fg-muted')}
          title={status?.state === 'error' ? status.message : undefined}
        >
          {!status || status.state === 'loading'
            ? <Loading />
            : status.state === 'loaded'
              ? `Shown · ${status.triangles.toLocaleString('en-US')} triangles`
              : 'Could not display; showing its bounds'}
        </span>
      </Row>
    </>
  )
}

function NameField({ part }: { part: AssemblyPart }) {
  const [text, setText] = useState(part.name)
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    const name = text.trim()
    if (name === part.name) return setError(null)
    if (!name) return setError('Name is required')
    if (name.length > 80) return setError('80 characters at most')
    setError(null)
    edit(`Rename ${part.name}`, (d) => updatePart(d, part.id, { name }))
  }
  return (
    <div className="py-1.5">
      <div className="flex flex-col gap-1 @min-[200px]:flex-row @min-[200px]:items-center @min-[200px]:gap-3">
        <label htmlFor="part-name" className="shrink-0 text-label text-fg-muted @min-[200px]:w-20">
          Name
        </label>
        <input
          id="part-name"
          data-testid="part-name"
          value={text}
          maxLength={80}
          aria-invalid={!!error}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setText(part.name)
          }}
          className={cn(
            'h-7 min-w-0 rounded-[var(--radius-sm)] border bg-well px-2 text-label text-fg outline-none focus:border-accent @min-[200px]:flex-1',
            error ? 'border-fault' : 'border-field-line',
          )}
        />
      </div>
      {error && (
        <p role="alert" className="mt-1 text-right text-caption text-fault">
          {error}
        </p>
      )}
    </div>
  )
}

/** `wide`: a fixed label column, so the controls that fill the rest line up. */
function Row({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    // A narrow panel puts a wide control under its label, so the value stays readable.
    <div className={cn('flex justify-between py-1.5', wide ? 'flex-col gap-1 @min-[200px]:flex-row @min-[200px]:items-center @min-[200px]:gap-3' : 'items-center gap-3')}>
      <span className={cn('text-label text-fg-muted', wide && 'shrink-0 @min-[200px]:w-20')}>{label}</span>
      {children}
    </div>
  )
}

const LAYER_LABELS: Record<SpecLayer, string> = {
  instance: 'Override on this part',
  catalog: 'Library gap-fill',
  manufacturer: 'Component',
}

const SOURCE_CLASS_TONE: Record<ValueSource, string> = {
  measured: 'border-ok/40 text-ok',
  stated: 'border-line-strong text-fg-muted',
  calculated: 'border-accent/40 text-accent',
  estimate: 'border-warn/40 text-warn',
}

function CrashSurvival({
  doc,
  geo,
  part,
  components,
  assets,
}: {
  doc: AssemblyDocument
  geo: FrameGeometry
  part: AssemblyPart
  components: ComponentIndex
  assets: AssetBounds
}) {
  const { config } = useMemo(() => damageConfig(doc, geo, components, assets), [doc, geo, components, assets])
  const motorIndex = useMemo(() => {
    if (part.kind !== 'motor' || part.parentId !== null || !part.mountId) return undefined
    const idx = geo.motors.findIndex((m) => m.id === part.mountId)
    return idx >= 0 ? idx : undefined
  }, [part.kind, part.parentId, part.mountId, geo.motors])
  const escIndex = useMemo(() => {
    if (part.kind !== 'esc' || !part.mountId?.startsWith('arm-')) return undefined
    const n = Number(part.mountId.slice(4))
    return Number.isInteger(n) && n >= 1 ? n - 1 : undefined
  }, [part.kind, part.mountId])
  const limits = useMemo(
    () => partCrashSurvival(part, config, { motorIndex, escIndex }),
    [part, config, motorIndex, escIndex],
  )
  if (limits.length === 0) return null
  const estimateCount = limits.filter((l) => l.source === 'estimate').length
  const summary = estimateCount > 0
    ? `${estimateCount} estimate${estimateCount === 1 ? '' : 's'}`
    : `${limits.length} limit${limits.length === 1 ? '' : 's'}`
  return (
    <Section
      title="Crash survival"
      collapsible
      persistKey="workshop.inspector.crash-survival"
      className="mt-2"
      testId="part-crash-survival"
      summary={<span className={estimateCount > 0 ? 'text-warn' : 'text-fg-muted'}>{summary}</span>}
      actions={
        <HelpTip topic="Crash survival">
          Thresholds sent to the damage model for this part, with each value&apos;s source class (measured, stated, calculated or estimate).
        </HelpTip>
      }
    >
      <div className="border-t border-line">
        {limits.map((limit) => (
          <div key={limit.id} className="py-1.5" data-testid={`crash-limit-${limit.id}`} data-source={limit.source}>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-label text-fg-muted">{limit.label}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="num text-label text-fg">{limit.value}</span>
                <span className={cn('rounded-[2px] border px-1 py-px text-caption', SOURCE_CLASS_TONE[limit.source])}>
                  {VALUE_SOURCE_LABELS[limit.source]}
                </span>
                <SourceTip field={limit.label}>
                  <p>Source class: {VALUE_SOURCE_LABELS[limit.source]}</p>
                  {limit.range && <p className="num">Range: {limit.range}</p>}
                  <p>{limit.note}</p>
                </SourceTip>
              </div>
            </div>
            {limit.range && <p className="num text-right text-caption text-fg-subtle">Range {limit.range}</p>}
          </div>
        ))}
        {(part.kind === 'propeller' || part.kind === 'esc') && (
          <p className="pt-1.5 text-caption text-fg-subtle">
            Override strength or ESC values in Specifications above, or in the Components library, to enter measured values.
          </p>
        )}
        {part.kind !== 'motor' && part.kind !== 'propeller' && part.kind !== 'esc' && (
          <p className="pt-1.5 text-caption text-fg-subtle">
            Change Attachment and Fasteners above to update loosening and detachment limits.
          </p>
        )}
      </div>
    </Section>
  )
}

/**
 * The linked component's single values as this part uses them, with the layer each
 * comes from (part override > library gap-fill > component's own value), and an
 * override for this part only (src/domain/spec-resolution.ts).
 */
function LinkedSpecs({
  part,
  component,
  set,
}: {
  part: AssemblyPart
  component: Component
  set: (label: string, patch: Partial<AssemblyPart>) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const fields = COMPONENT_FIELDS[component.category].filter(isOverridable)
  const resolved = fields.map((f) => ({ f, r: resolveSpec(component, part.overrides, f.key) }))
  const overridden = resolved.filter((x) => x.r.layer === 'instance').length
  const missing = resolved.filter((x) => x.r.layer === 'missing').length
  const summary = [overridden > 0 && `${overridden} overridden`, missing > 0 && `${missing} not stated`].filter(Boolean).join(' · ')
  const write = (key: string, v: SpecValue | null) => {
    const next = { ...part.overrides }
    if (v === null) delete next[key]
    else next[key] = v
    const label = fields.find((f) => f.key === key)!.label
    set(v === null ? `Clear ${label} override on ${part.name}` : `Override ${label} on ${part.name}`, {
      overrides: Object.keys(next).length > 0 ? next : undefined,
    })
  }
  return (
    <Section title="Specifications" collapsible persistKey="workshop.inspector.specifications" className="mt-2"
      testId="part-specs" summary={summary}
      actions={<HelpTip topic="Specification overrides">
        An override applies to this part only and wins over the library value. To fill a gap for every part using{' '}
        {component.name}, enter it in the Components library.
      </HelpTip>}>
      {summary && <p className="pb-1 text-caption text-fg-subtle">{summary}</p>}
      <div className="border-t border-line">
        {resolved.map(({ f, r }) => (
          <div key={f.key} className="py-1.5" data-testid={`part-spec-${f.key}`} data-layer={r.layer}>
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate text-label text-fg-muted">{f.label}</span>
              <div className="flex min-w-0 items-center gap-1">
                <span className={cn('text-right text-label', r.value ? 'num text-fg' : 'text-fg-subtle')}>{r.value ? formatValue(f, r.value) : 'not stated'}</span>
                {r.value && r.layer !== 'missing' && (
                  <SourceTip field={f.label}>
                    <SourceDetails spec={r.value} layer={r.layer} />
                    {r.layer === 'instance' && (r.layers.catalog ?? r.layers.manufacturer) && (
                      <p>Hides {formatValue(f, (r.layers.catalog ?? r.layers.manufacturer)!)}</p>
                    )}
                  </SourceTip>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-baseline justify-end gap-x-2 text-right text-caption">
              {r.layer === 'instance' ? (
                <button type="button" className="text-fg-subtle underline hover:text-fault" onClick={() => write(f.key, null)} data-testid="override-clear">
                  Clear
                </button>
              ) : (
                editing !== f.key && (
                  <button type="button" className="text-accent hover:underline" onClick={() => setEditing(f.key)} data-testid="override-start">
                    Override
                  </button>
                )
              )}
            </div>
            {editing === f.key && (
              <UserValueEditor
                field={f}
                idPrefix="override"
                onCancel={() => setEditing(null)}
                onSave={(v) => {
                  write(f.key, v)
                  setEditing(null)
                }}
              />
            )}
          </div>
        ))}
      </div>
    </Section>
  )
}
