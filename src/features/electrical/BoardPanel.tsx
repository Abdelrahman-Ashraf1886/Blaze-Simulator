import { Box, CircuitBoard, Download, FileUp } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { BoardImport } from '../../../electron/ipc/board'
import type { AssemblyDocument, BoardFeed } from '../../../electron/ipc/contract'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Select } from '@/components/ui/select'
import type { WiringPart } from '@/domain/wiring'
import { getApi, unwrap } from '@/services/api'
import type { FrameGeometry } from '@/three/frame-geometry'
import { placeModel, placePoint } from '@/three/model-units'
import { addModelPart, attach, fromEulerDeg, subtreeIds, updatePart } from '../workshop/assembly-ops'
import { useAssembly } from '../workshop/assembly-store'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { effectiveShape } from '../workshop/links'
import { addPlaced } from '../workshop/place-actions'
import { placeClear } from '../workshop/placement'
import { useWorkshopView } from '../workshop/view-store'
import { BoardStudy, emptyStudy } from './BoardStudy'

interface Props {
  projectId: string
  doc: AssemblyDocument
  geo: FrameGeometry
  parts: WiringPart[]
}

export function BoardPanel({ projectId, doc, geo, parts }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [source, setSource] = useState<BoardImport | null>(null)
  const [study, setStudy] = useState(emptyStudy)
  const [instance, setInstance] = useState('')
  const [hardware, setHardware] = useState('')
  const [footprint, setFootprint] = useState('')
  const components = useComponentIndex()
  const conflict = useAssembly((s) => s.saveState === 'conflict')
  const models = doc.parts.flatMap((p) => p.shape.type === 'model' ? [{ part: p, assetId: p.shape.assetId }] : [])
  const mounted = models.find((m) => m.part.id === instance && m.assetId === source?.asset.id)?.part
  const available = mounted ? doc.parts.filter((p) => p.kind !== 'motor' && p.kind !== 'propeller' &&
    p.parentId !== mounted.id && !subtreeIds(doc, p.id).has(mounted.id)) : []
  const selected = available.find((p) => p.id === hardware)

  function setFeed(boardFeed?: BoardFeed) {
    useAssembly.getState().edit(boardFeed ? 'Set flight ESC feed' : 'Remove flight ESC feed', (current) => {
      const next = { ...current }
      if (boardFeed) next.boardFeed = boardFeed
      else delete next.boardFeed
      return next
    })
  }

  const perform = async (status: string, action: () => Promise<void>) => {
    setBusy(status)
    setError('')
    setMessage('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  const load = (model?: (typeof models)[number]) => perform(model ? 'Reading saved board…' : 'Reading CAD and building the 3D assembly in Blender…', async () => {
    const data = model ? unwrap(await getApi().assets.readBoard(model.assetId)) : unwrap(await getApi().assets.importBoard())
    if (!data) {
      if (model) setError('This model has no saved PCB design. Import its original board file.')
      return
    }
    useAssets.getState().add(data.asset)
    setSource(data)
    setStudy(emptyStudy())
    setInstance(model?.part.id ?? '')
    setHardware('')
    setFootprint('')
  })

  function place(data: BoardImport) {
    setError('')
    setMessage('')
    useAssets.getState().add(data.asset)
    const id = addPlaced('Mount PCB', geo, (current, _index, assets) => {
      const r = addModelPart(current, data.asset, { kind: 'payload', units: 'm', upAxis: 'y' },
        { kind: 'mount', id: 'plate-top' }, geo.plates[0]!.position[2], assets)
      return { doc: r.doc, roots: [r.part.id] }
    })
    if (id) setInstance(id)
    else setError(useWorkshopView.getState().placementNote ?? 'Unable to mount the board.')
  }

  function mountHardware(data: BoardImport) {
    if (!mounted || !selected) return
    setError('')
    setMessage('')
    const assets = useAssets.getState().assets
    const target = { kind: 'part' as const, id: mounted.id }
    let next = attach(doc, geo, selected.id, target, assets, (p) => effectiveShape(p, components))
    const anchor = footprint === '' ? null : data.board.components[Number(footprint)]
    if (anchor) {
      // Imported parts are centred on their mesh bounds. The CAD origin can
      // differ when connectors overhang one side. glTF is Y up in metres.
      const { shape } = mounted
      if (shape.type !== 'model' || shape.upAxis !== 'y' || shape.units !== 'm') {
        setError('Restore the imported model to metres and Y up before using a footprint.')
        return
      }
      const [x, y] = placePoint([anchor.x / 1000, 0, -anchor.y / 1000], placeModel(data.asset.bounds, 'm', 'y'))
      const z = next.parts.find((p) => p.id === selected.id)!.position[2]
      next = updatePart(next, selected.id, { position: [x, y, z], rotation: fromEulerDeg([0, 0, anchor.rotationDeg]) })
    }
    const result = placeClear(next, geo, selected.id, components, assets)
    if (!result.ok || (anchor && result.moved)) {
      setError(result.ok ? 'The footprint position is obstructed. Clear it or choose a different location.' : result.reason)
      return
    }
    useAssembly.getState().edit('Mount hardware on PCB', () => result.doc)
    setMessage(`${selected.name} attached to ${mounted.name}${anchor ? ' at ' + anchor.ref : ''}.`)
    setHardware('')
    setFootprint('')
  }

  return (
    <>
      <Button size="sm" variant="ghost" aria-pressed={open} title="PCB and power distribution" data-testid="board-open" onClick={() => setOpen(true)}>
        <CircuitBoard /> <span className="sr-only @min-[460px]:not-sr-only">PCB</span>{doc.boardFeed && <span className="text-accent">ESC feed active</span>}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent wide title="PCB and power distribution" description="Inspect copper routes under load and mount a labeled 3D model on this aircraft.">
          <div className="space-y-3 text-label [overflow-wrap:anywhere]">
            {doc.boardFeed && <div className="space-y-1 rounded border border-line p-2" data-testid="board-active">
              <p>Active flight feed · {doc.parts.find((p) => p.id === doc.boardFeed?.partId)?.name} · {doc.boardFeed.tempC} °C</p>
              <p>Input · {doc.boardFeed.positivePad} / {doc.boardFeed.returnPad}</p>
              {'outputs' in doc.boardFeed
                ? doc.boardFeed.outputs.map(o => <p key={o.mountId}>{o.mountId} · {o.positivePad} / {o.returnPad}</p>)
                : <p>Shared · {doc.boardFeed.outputPositivePad} / {doc.boardFeed.outputReturnPad} · {(doc.boardFeed.resistanceOhm * 1000).toFixed(3)} mΩ</p>}
              <p className="text-caption text-fg-muted">Saved snapshot. Reapply after editing the study to change the flight model.</p>
              <Button size="sm" disabled={!!busy || conflict} data-testid="board-clear" onClick={() => setFeed()}>Remove flight feed</Button>
            </div>}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant={source ? 'secondary' : 'primary'} size="sm" data-testid="board-import" onClick={() => void load()} disabled={!!busy}>
                <FileUp /> Import board…
              </Button>
              {models.length > 0 && (
                <Select aria-label="Open board from assembly" data-testid="board-reopen" disabled={!!busy} className="max-w-48"
                  value="" onChange={(e) => {
                    const model = models.find((m) => m.part.id === e.target.value)
                    if (model) void load(model)
                  }}>
                  <option value="">Open from assembly…</option>
                  {models.map((m) => <option key={m.part.id} value={m.part.id}>{m.part.name}</option>)}
                </Select>
              )}
              {source && <>
                <Button size="sm" data-testid="board-save" disabled={!!busy} onClick={() => void perform('Saving Blender file…', async () => {
                  if (unwrap(await getApi().assets.saveBoard(source.asset.id))) setMessage('Saved the editable Blender assembly.')
                })}><Download /> Save .blend</Button>
                {mounted
                  ? <Button size="sm" className="ml-auto" asChild><Link to={`/workshop/${projectId}`}><Box /> View in Workshop</Link></Button>
                  : <Button size="sm" variant="primary" className="ml-auto" data-testid="board-place" disabled={!!busy || conflict}
                    onClick={() => place(source)}><Box /> Mount on top plate</Button>}
              </>}
            </div>
            {busy && <p role="status" className="text-accent">{busy}</p>}
            {error && <p role="alert" data-testid="board-error" className="break-words text-fault">{error}</p>}
            {message && <p role="status" className="text-ok">{message}</p>}
            {conflict && <p role="alert" className="text-warn">Reload the conflicting assembly before mounting hardware.</p>}
            {!source ? (
              <div className="space-y-2 border-t border-line pt-3 text-fg-muted">
                <p>Choose an Altium .PcbDoc, KiCad .kicad_pcb or EAGLE .brd file. Keep local STEP files with the project. For missing models, pair the design with a matching .models.json file.</p>
                <p>Local conversion needs KiCad 10, its Python bindings and Blender. Check model warnings and measure the finished assembly before relying on its fit.</p>
              </div>
            ) : (
              <div data-testid="board-ready" className="space-y-3">
                {mounted && (
                  <div className="space-y-1.5 border-t border-line pt-2">
                    <p className="break-words">{mounted.name} <span className="text-fg-muted">· Set measured mass in Workshop.</span></p>
                    {available.length > 0 && <>
                      <div className="flex flex-wrap gap-2">
                        <Select aria-label="Assembly hardware" data-testid="board-hardware" className="min-w-36 flex-1"
                          value={selected?.id ?? ''} onChange={(e) => setHardware(e.target.value)}>
                          <option value="">Move existing hardware…</option>
                          {available.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </Select>
                        <Select aria-label="Top footprint" className="min-w-32 flex-1" value={footprint} onChange={(e) => setFootprint(e.target.value)}>
                          <option value="">Nearest clear position</option>
                          {source.board.components.map((c, i) => c.side === 'top' && !c.hasModel &&
                            <option key={i} value={i}>{c.ref} · {c.value}</option>)}
                        </Select>
                        <Button size="sm" disabled={!!busy || conflict || !selected} data-testid="board-attach" onClick={() => mountHardware(source)}>Attach to PCB</Button>
                      </div>
                      <p className="text-caption text-fg-subtle">Moves the part and its children to the model’s top envelope. Check pin alignment, clearances and wiring separately.</p>
                    </>}
                  </div>
                )}
                <BoardStudy mounts={geo.motors.map(m => m.id)} key={source.asset.id} source={source} study={study} onChange={setStudy} wires={doc.wires ?? []} parts={parts}
                  onApply={mounted && !busy && !conflict ? (feed) => setFeed({ ...feed, partId: mounted.id, assetId: source.asset.id }) : undefined} />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
