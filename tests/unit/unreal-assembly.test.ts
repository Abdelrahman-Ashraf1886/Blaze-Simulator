import { Buffer } from 'node:buffer'
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three'
import { expect, it } from 'vitest'
import { encodeAssembly } from '../../src/features/flight/unreal-assembly-mesh'

it('preserves the project mesh, its mounted transform, and its material color', () => {
  const assembly = new Group()
  const mount = new Group()
  mount.position.set(1, -2, 3)
  const part = new Mesh(new BoxGeometry(2, 4, 6), new MeshStandardMaterial({ color: '#156acc' }))
  part.position.set(2, 0, 0)
  mount.add(part)
  assembly.add(mount)

  const encoded = JSON.parse(encodeAssembly(assembly))
  expect(encoded).toHaveLength(1)
  expect(encoded[0].color).toBe('#156acc')
  const bytes = Buffer.from(encoded[0].positions, 'base64')
  const xyz = Array.from({ length: bytes.length / 4 }, (_, index) => bytes.readFloatLE(index * 4))
  const xs = xyz.filter((_, index) => index % 3 === 0)
  const ys = xyz.filter((_, index) => index % 3 === 1)
  const zs = xyz.filter((_, index) => index % 3 === 2)
  expect([Math.min(...xs), Math.max(...xs)]).toEqual([2, 4])
  expect([Math.min(...ys), Math.max(...ys)]).toEqual([-4, 0])
  expect([Math.min(...zs), Math.max(...zs)]).toEqual([0, 6])
  expect(Buffer.from(encoded[0].indices, 'base64')).toHaveLength(36 * 4)
})

it('keeps opaque surfaces and translucent rotors separate even with the same tint', () => {
  const assembly = new Group()
  const solid = new MeshStandardMaterial({ color: '#929292', roughness: 0.48, metalness: 0.2 })
  const rotor = new MeshStandardMaterial({ color: '#929292', transparent: true, opacity: 0.35 })
  assembly.add(new Mesh(new BoxGeometry(), solid), new Mesh(new BoxGeometry(), rotor))
  const sections = JSON.parse(encodeAssembly(assembly))
  expect(sections).toHaveLength(2)
  expect(sections[0]).toMatchObject({ opacity: 1, roughness: 0.48, metalness: 0.2 })
  expect(sections[1]).toMatchObject({ opacity: 0.35 })
  expect(Buffer.from(sections[0].uvs, 'base64')).toHaveLength(24 * 2 * 4)
})
