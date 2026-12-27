import uno from './arduino-uno-r3.glb?url&inline'
import esp32 from './esp32-devkitc-v4.glb?url&inline'
import pixhawk6c from './holybro-pixhawk-6c.glb?url&inline'

const urls: Readonly<Record<string, string>> = { 'arduino-uno-r3': uno, 'esp32-devkitc-v4': esp32, 'holybro-pixhawk-6c': pixhawk6c }

/** The measured board's model. Metres, +Y up, centred as its JSON says. */
export const boardModelUrl = (id: string): string => urls[id]!
