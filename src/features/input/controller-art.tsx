import type { ReactNode } from 'react'

export type Point = readonly [number, number]
export interface ButtonShape {
  index: number
  point: Point
  side: 'left' | 'right'
  shape?: ReactNode
  leader?: readonly Point[]
}

const round = (index: number, x: number, y: number, symbol: string, side: ButtonShape['side']): ButtonShape => ({
  index, point: [x, y], side,
  shape: <><circle r="13" /><text y="5" textAnchor="middle" className="fill-current stroke-none text-[15px]">{symbol}</text></>,
})

const key = (index: number, x: number, y: number, width: number, height: number,
  side: ButtonShape['side'], radius = 4): ButtonShape => ({
  index, point: [x, y], side,
  shape: <rect x={-width / 2} y={-height / 2} width={width} height={height} rx={radius} />,
})

const dpad = (index: number, angle: number, leader: readonly Point[]): ButtonShape => ({
  index, point: [375, 183], side: 'left', leader,
  shape: <path d="M-9-30H9V-9L0 0-9-9Z" transform={`rotate(${angle})`} />,
})

const sticks = [[452, 247], [588, 247]] as const

// Leaders leave toward their label column. Waypoints take them around nearby controls.
const buttons: ButtonShape[] = [
  key(6, 377, 78, 60, 26, 'left', 9), key(4, 377, 101, 66, 19, 'left', 7),
  key(7, 663, 78, 60, 26, 'right', 9), key(5, 663, 101, 66, 19, 'right', 7),
  key(8, 424, 137, 16, 24, 'left', 6), key(9, 616, 137, 16, 24, 'right', 6),
  { ...key(17, 520, 153, 156, 78, 'left', 11), leader: [[442, 168], [413, 151]] },
  dpad(12, 0, [[366, 161]]), dpad(14, -90, [[345, 183]]),
  dpad(15, 90, [[405, 183], [410, 183], [410, 218]]), dpad(13, 180, [[366, 205]]),
  round(3, 665, 155, '△', 'right'),
  { ...round(2, 637, 183, '□', 'right'), leader: [[646, 192], [657, 192], [680, 199]] },
  round(1, 693, 183, '○', 'right'), round(0, 665, 211, '×', 'right'),
  { ...key(16, 520, 247, 22, 22, 'right', 11), leader: [[520, 247], [520, 306]] },
  { index: 10, point: sticks[0], side: 'left', leader: [[452, 283], [431, 290]] },
  { index: 11, point: sticks[1], side: 'right', leader: [[588, 283], [609, 290]] },
]

const outline = 'M366 100Q397 92 429 103Q445 108 463 106H577Q595 108 611 103Q643 92 674 100Q711 106 721 157L746 302Q755 359 726 372Q698 382 681 350L645 286Q634 269 615 278Q592 298 566 289Q520 275 474 289Q448 298 425 278Q406 269 395 286L359 350Q342 382 314 372Q285 359 294 302L319 157Q329 106 366 100Z'

function DualShockShell() {
  return <>
    <path d={outline} />
    <path d="M324 220Q323 254 349 268L390 284M716 220Q717 254 691 268L650 284" />
    <path d="M502 208H538M508 215H532M514 222H526" />
  </>
}

function GenericShell() {
  return <path d="M357 105H683Q718 105 725 141L748 299Q758 355 725 359Q698 361 673 322L645 285H395L367 322Q342 361 315 359Q282 355 292 299L315 141Q322 105 357 105Z" />
}

export const DUALSHOCK_ART = { Shell: DualShockShell, sticks, buttons }
export const GENERIC_ART = { Shell: GenericShell, sticks, buttons: [] }
export const GENERIC_PLAYSTATION_ART = { ...GENERIC_ART, buttons }

