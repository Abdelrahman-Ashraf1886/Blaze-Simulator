import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Quaternion, Vector3 } from 'three'
import type { Component } from '../../electron/ipc/component-fields'
import seed from '../../database/seed/components.v1.json'
import { benchIndex, benchParts } from '../../src/domain/pins'
import type { Board } from '../../src/domain/boards'
import { portsOf, type WiringPart } from '../../src/domain/wiring'
import { legacyM10Contacts, mappedContacts } from '../../src/features/electrical/library-contacts'
import { libraryModelYaw, libraryModelZ } from '../../src/three/boards'
import { loadLibraryScene } from '../../src/three/boards/load-scene'
import { libraryModelFor } from '../../src/three/boards/library-models'
import manifest from '../../src/three/boards/library-parts.json'
import { catalogScaleX } from '../../src/three/catalog'
import { UP_ROTATION } from '../../src/three/model-units'

const data = import.meta.glob<Board>('../../src/three/boards/library/*.json', { import: 'default' })
const components = new Map((seed.components as unknown as Component[]).map((c) => [c.id, c]))

describe('library models in the renderer', () => {
  beforeAll(() => {
    vi.stubGlobal('self', globalThis)
    vi.stubGlobal('ProgressEvent', Event)
    // Node has no image decoder. GLTFLoader still parses and assembles the full scene.
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }))
  })
  afterAll(() => vi.unstubAllGlobals())

  it.each([...manifest.parts, ...manifest.carrierBoards])('$name resolves according to the library manifest', async (entry) => {
    const model = libraryModelFor(entry.id)
    expect(model).toBe(entry.model ?? undefined)
    if (!model) return
    const { scene } = await loadLibraryScene(model)
    expect(scene.children.length).toBeGreaterThan(0)
    const component = components.get(entry.id)
    if (!component) return
    const part: WiringPart = { id: 'part', name: entry.name, kind: 'payload', component, motorNumber: null }
    const bench = benchParts([part])
    const existing = bench[0]?.board
    const library = await data[`../../src/three/boards/${model}.json`]?.()
    const board = library ?? existing
    if (!board) return
    const pins = benchIndex(bench).pins(part.id)
    const m10 = existing?.id === 'holybro-m10-gps' && library ? legacyM10Contacts(existing, library) : null
    if (m10) expect([...m10.keys()]).toEqual(pins.map((pin) => pin.id))
    const contacts = m10
      ? [...m10.values()]
      : existing ? board.contacts : portsOf(part).flatMap((port) =>
      [...mappedContacts(board, entry.category, port, pins.filter((pin) => pin.port === port.id)).values()],
    )
    scene.updateMatrixWorld(true)
    for (const contact of contacts) {
      const marker = scene.getObjectByName(contact.id)
      expect(marker, contact.id).toBeDefined()
      const at = marker!.getWorldPosition(new Vector3()).applyQuaternion(new Quaternion(...UP_ROTATION.y)).multiplyScalar(1000)
      expect(at.distanceTo(new Vector3(...contact.position)), contact.id).toBeLessThan(0.01)
    }
  })

  it('keeps generic ESC contacts when the signal and ground are unverified', async () => {
    const component = [...components.values()].find((c) => c.name.includes('AT 75A'))!
    const part: WiringPart = { id: 'esc', name: component.name, kind: 'esc', component, motorNumber: null }
    const port = portsOf(part).find((p) => p.id === 'sig1')!
    const pins = benchIndex(benchParts([part])).pins(part.id).filter((p) => p.port === port.id)
    const board = await data['../../src/three/boards/library/tmotor-at-75a.json']!()
    expect(mappedContacts(board, 'esc', port, pins).size).toBe(0)
    expect(pins.map((pin) => pin.id)).toEqual(['sig1:S', 'sig1:G'])
  })

  it('leaves unknown battery polarity on its original generic contacts', async () => {
    const component = [...components.values()].find((c) => c.name.includes('3600mAh'))!
    const part: WiringPart = { id: 'battery', name: component.name, kind: 'battery', component, motorNumber: null }
    const [port] = portsOf(part)
    const pins = benchIndex(benchParts([part])).pins(part.id)
    const board = await data['../../src/three/boards/library/gens-ace-adventure-g-tech-3600mah-4s-60c.json']!()
    expect(mappedContacts(board, 'battery', port!, pins).size).toBe(0)
    expect(pins.map((p) => p.id)).toEqual(['power:+', 'power:-'])
  })

  it('aligns the mounting face and camera axis and mirrors a propeller about its hub', () => {
    const shape = { type: 'cylinder', radius: 0.0278, height: 0.027 } as const
    expect(libraryModelZ('library/tmotor-mn5008', shape)).toBe(-shape.height / 2)
    expect(libraryModelZ('tmotor-mn3110-kv470', shape)).toBe(0)
    const lens = new Vector3(0, -1, 0).applyAxisAngle(new Vector3(0, 0, 1), libraryModelYaw('camera'))
    expect(lens.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-10)
    const point = new Vector3(0.03, 0.02, 0.001)
    expect(point.clone().multiply(new Vector3(catalogScaleX('cw'), 1, 1)).toArray()).toEqual([-0.03, 0.02, 0.001])
    expect(catalogScaleX('ccw')).toBe(1)
  })
})
