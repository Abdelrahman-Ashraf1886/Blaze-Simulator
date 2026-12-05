import { FileUp, TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import {
  MODEL_UNITS,
  PART_KINDS,
  type AssetInfo,
  type ModelUnits,
  type PartKind,
  type UpAxis,
} from '../../../electron/ipc/contract'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { Segmented, SegmentButton } from '@/components/ui/toolbar'
import { Select } from '@/components/ui/select'
import { placeModel, UNIT_LABELS } from '@/three/model-units'
import { getApi, unwrap } from '@/services/api'
import type { FrameGeometry } from '@/three/frame-geometry'
import { PART_LABELS, addModelPart, type AttachTarget } from './assembly-ops'
import { addPlaced } from './place-actions'
import { useAssets } from './asset-store'
import { toMm } from './frame-values'

export const formatSize = (extent: readonly number[]) => extent.map((v) => toMm(v)).join(' × ')

/** Below 1 mm or above 3 m along any axis, the unit choice is probably wrong for a drone part. */
function scaleHint(extent: readonly number[]): string | null {
  if (Math.max(...extent) > 3) return 'Larger than 3 m. Check the units.'
  if (Math.min(...extent.filter((v) => v > 0)) < 0.001) return 'Smaller than 1 mm along one axis. Check the units.'
  return null
}

/**
 * "Import model…": main shows the file dialog and validates the file; this then
 * asks how to interpret it (units, up axis) with a live size preview, and adds
 * a part that displays it. The import is one undoable edit.
 */
export function ModelImport({ target, frameTop, geo }: { target: AttachTarget; frameTop: number; geo: FrameGeometry }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asset, setAsset] = useState<AssetInfo | null>(null)

  const choose = async () => {
    setBusy(true)
    setError(null)
    try {
      const info = unwrap(await getApi().assets.import())
      if (info) {
        useAssets.getState().add(info)
        setAsset(info)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2">
      <Button size="sm" className="w-full" onClick={() => void choose()} disabled={busy} data-testid="import-model">
        <FileUp /> {busy ? 'Reading file…' : 'Import model (.glb, .gltf)…'}
      </Button>
      {error && (
        <p role="alert" data-testid="import-error" className="mt-1.5 text-label text-fault">
          {error}
        </p>
      )}
      {asset && (
        <ImportOptions
          key={asset.id}
          asset={asset}
          onClose={() => setAsset(null)}
          onImport={(opts) => {
            // Placed clear of the other parts like any new part; nothing is added if it does not fit.
            addPlaced(`Import ${asset.filename}`, geo, (d, _components, assets) => {
              const r = addModelPart(d, asset, opts, target, frameTop, assets)
              return { doc: r.doc, roots: [r.part.id] }
            })
            setAsset(null)
          }}
        />
      )}
    </div>
  )
}

function ImportOptions({
  asset,
  onClose,
  onImport,
}: {
  asset: AssetInfo
  onClose: () => void
  onImport: (opts: { kind: PartKind; units: ModelUnits; upAxis: UpAxis }) => void
}) {
  // glTF 2.0 specifies metres and +Y up, so those are the defaults.
  const [units, setUnits] = useState<ModelUnits>('m')
  const [upAxis, setUpAxis] = useState<UpAxis>('y')
  const [kind, setKind] = useState<PartKind>('payload')
  const { extent } = placeModel(asset.bounds, units, upAxis)
  const hint = scaleHint(extent)

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Import model" description={asset.filename}>
        <div className="space-y-3" data-testid="import-options">
          <OptionRow label="Units in file">
            <Segmented label="Units in file">
              {MODEL_UNITS.map((unit) => (
                <SegmentButton key={unit} className="px-2.5" pressed={units === unit} onClick={() => setUnits(unit)}>
                  {UNIT_LABELS[unit]}
                </SegmentButton>
              ))}
            </Segmented>
          </OptionRow>
          <OptionRow label="Up axis in file">
            <Segmented label="Up axis in file">
              <SegmentButton className="px-2.5" pressed={upAxis === 'y'} onClick={() => setUpAxis('y')}>
                +Y (glTF)
              </SegmentButton>
              <SegmentButton className="px-2.5" pressed={upAxis === 'z'} onClick={() => setUpAxis('z')}>
                +Z (CAD)
              </SegmentButton>
            </Segmented>
          </OptionRow>
          <OptionRow label="Kind">
            <Select
              aria-label="Kind of part"
              value={kind}
              onChange={(e) => setKind(e.target.value as PartKind)}
              className="w-[150px]"
            >
              {PART_KINDS.map((k) => (
                <option key={k} value={k}>
                  {PART_LABELS[k]}
                </option>
              ))}
            </Select>
          </OptionRow>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line pt-3 text-label">
            <dt className="text-fg-muted">Size X × Y × Z</dt>
            <dd className="num text-right" data-testid="import-size">
              {formatSize(extent)} mm
            </dd>
            <dt className="text-fg-muted">Triangles</dt>
            <dd className="num text-right">{asset.triangles.toLocaleString('en-US')}</dd>
            <dt className="text-fg-muted">File</dt>
            <dd className="num text-right">{(asset.bytes / 1024).toFixed(0)} KB</dd>
          </dl>
          {[...asset.warnings, ...(hint ? [hint] : [])].map((w) => (
            <p key={w} className="flex gap-1.5 text-label text-warn" data-testid="import-warning">
              <TriangleAlert className="mt-px size-3.5 shrink-0" /> {w}
            </p>
          ))}
          <div className="flex justify-end gap-2 pt-1">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button variant="primary" onClick={() => onImport({ kind, units, upAxis })}>
              Add to assembly
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-label text-fg-muted">{label}</span>
      {children}
    </div>
  )
}
