import type { PartShape } from '../../../electron/ipc/contract'

const models = import.meta.glob<string>(['./*.glb', './library/*.glb'], {
  query: '?url&inline', import: 'default',
})

/** A lazy data URL that also loads under the packaged renderer's file:// CSP. */
export async function boardModelUrl(id: string): Promise<string> {
  const load = models[`./${id}.glb`]
  if (!load) throw new Error(`Missing board model: ${id}`)
  return load()
}

// The JSON places these origins on the mounting face or underside.
const mountingFaceOrigins = new Set([
  'library/hobbywing-platinum-25a-v4',
  'library/holybro-dronecan-m9n-gps',
  'library/holybro-dronecan-rm3100',
  'library/holybro-durandal',
  'library/holybro-h-flow',
  'library/holybro-h-rtk-mosaic-g5',
  'library/holybro-kotleta20',
  'library/holybro-micro-m9n-m10-gps',
  'library/holybro-microhard-radio-v2',
  'library/holybro-mini-foc-esc',
  'library/holybro-pdb-300a-side-entry',
  'library/holybro-pdb-300a-top-entry',
  'library/holybro-pix32-v5-v6',
  'library/holybro-pixhawk-4',
  'library/holybro-pixhawk-5x-6x-rev3',
  'library/holybro-pixhawk-6c-mini',
  'library/holybro-pixhawk-6x-pro',
  'library/holybro-pixhawk-6x-rev8',
  'library/holybro-pixhawk-baseboard-v1',
  'library/holybro-pixhawk-baseboard-v2a',
  'library/holybro-pixhawk-jetson-baseboard',
  'library/holybro-pixhawk-mini-baseboard',
  'library/holybro-pixhawk-rpi-cm4-5-baseboard',
  'library/holybro-pm02d',
  'library/holybro-pm03d',
  'library/holybro-pm06d',
  'library/holybro-pm07',
  'library/holybro-pm08-can',
  'library/holybro-remote-id',
  'library/holybro-sik-radio-v3-1w',
  'library/holybro-tekko32-f4-4in1-50a',
  'library/holybro-tekko32-f4-4in1-mini-45a',
  'library/holybro-tekko32-f4-metal-4in1-65a',
  'library/holybro-ubec-12a',
  'library/tmotor-air-40a-6s',
  'library/tmotor-alpha-120a-12s',
  'library/tmotor-alpha-40a-6s',
  'library/tmotor-alpha-60a-12s',
  'library/tmotor-alpha-60a-24s',
  'library/tmotor-alpha-60a-6s',
  'library/tmotor-alpha-80a-12s',
  'library/tmotor-at-115a',
  'library/tmotor-at-75a',
  'library/tmotor-f35a-6s',
  'library/tmotor-f40pro-iv',
  'library/tmotor-f55a-pro-iii',
  'library/tmotor-f60a-mini-8s',
  'library/tmotor-f66a-mini-6s',
  'library/tmotor-f90',
  'library/tmotor-flame-100a-6s',
  'library/tmotor-flame-60a-12s',
  'library/tmotor-flame-80a-12s',
  'library/tmotor-mn2212-v2',
  'library/tmotor-mn2806',
  'library/tmotor-mn3508',
  'library/tmotor-mn3510',
  'library/tmotor-mn4006',
  'library/tmotor-mn4006-evo',
  'library/tmotor-mn4014',
  'library/tmotor-mn5006',
  'library/tmotor-mn5008',
  'library/tmotor-mn501-s',
  'library/tmotor-mn505-s',
  'library/tmotor-mn5208',
  'library/tmotor-mn5212',
  'library/tmotor-mn6007',
  'library/tmotor-mn6007ii',
  'library/tmotor-u7-v2',
  'library/tmotor-u8-lite',
  'library/tmotor-u8ii-lite',
  'library/tmotor-velox-v50a',
])

export function libraryModelZ(model: string, shape: PartShape): number {
  if (!mountingFaceOrigins.has(model)) return 0
  if (shape.type === 'cylinder') return -shape.height / 2
  return shape.type === 'box' ? -shape.size[2] / 2 : 0
}

/** Camera files face -Y; the assembly camera looks along +X. */
export const libraryModelYaw = (kind: string): number => kind === 'camera' ? Math.PI / 2 : 0
