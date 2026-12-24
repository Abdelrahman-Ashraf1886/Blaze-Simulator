/**
 * The built-in assistant: free, offline and without an AI model. It recognises what a question is about by its
 * words and answers from the app's own checks, so it cannot make up a number.
 */
import { CATEGORY_LABELS, type Component, type ComponentCategory, type SpecValue } from '../../electron/ipc/component-fields'
import { formatUsd, priceUsd } from '../domain/build-cost'
import { linkedComponent } from '../features/workshop/links'
import { GOOD_THRUST_TO_WEIGHT, buildReport, groupIssues, metricLines, type AdviceRule, type BuildContext, type BuildReport, type Issue } from './build-report'
import { lookUp } from './glossary'
import { REFUSAL, scopeOf } from './scope'
import { searchParts } from './tools'
import { KINDS_FOR, SWAPPABLE, suggestSwaps, trySwap, type Goal, type Suggestion, type Swap, type SwapKind } from './what-if'
import type { RuleId, Severity } from '../domain/checks'

export interface Card {
  tone: Severity | 'info'
  title: string
  lines: { label?: string; text: string }[]
  /** Opens the page and selects the part. */
  link?: { label: string; page: Issue['page']; partId?: string; componentId?: string }
}
export interface Reply { text: string; cards?: Card[]; chips?: string[] }

const price = (usd: number | null) => (usd === null ? 'no US price' : formatUsd(usd))

const START = ['What is wrong with my drone?', 'How long will it fly?', 'How can I improve it?', 'Is it ready to fly?']
const HELP: Reply = {
  text: 'I check the open project with the app\'s own calculations. I can find problems and explain their cause, estimate thrust, hover time and cost, try other parts on a copy, and explain drone terms. I never change your project.',
  chips: START,
}

const PAGE_LABEL: Record<Issue['page'], string> = { workshop: 'Show in Workshop', electrical: 'Open Electrical Designer', flight: 'Open flight setup', components: 'Open Components' }

function issueCards(issues: readonly Issue[], limit = 6): Card[] {
  return groupIssues(issues).slice(0, limit).map(({ issue, count: n }) => ({
    tone: issue.severity,
    title: issue.problem + (n > 1 ? ` (and ${n - 1} more like it)` : ''),
    lines: [{ label: 'Cause', text: issue.cause }, { label: 'Fix', text: issue.fix }],
    link: { label: PAGE_LABEL[issue.page], page: issue.page, partId: issue.partIds[0] },
  }))
}

const SHORT: Partial<Record<Issue['rule'], string>> = {
  'battery-cells': 'battery cell count', 'esc-current': 'ESC current rating', 'esc-outputs': 'ESC outputs', 'battery-current': 'battery current', 'prop-bore': 'propeller bore', 'prop-hand': 'propeller rotation',
  'prop-clearance': 'propellers touching', 'prop-frame': 'propeller touching the frame', interference: 'parts overlapping', 'hover-balance': 'balance', 'cannot-hover': 'not enough thrust to hover', 'low-thrust': 'low thrust', 'high-hover-throttle': 'high hover throttle',
}
/** Names the kinds of problem, with how many of each. */
function shortList(issues: readonly Issue[]): string {
  const n = new Map<string, number>()
  for (const i of issues) n.set(SHORT[i.rule] ?? i.rule.replace(/-/g, ' '), (n.get(SHORT[i.rule] ?? i.rule.replace(/-/g, ' ')) ?? 0) + 1)
  return [...n].map(([label, k]) => (k > 1 ? `${label} (${k})` : label)).join(', ')
}
const SWAP_LINES = ['Mass', 'Thrust', 'Hover time', 'Full', 'Cost']

const swapCard = (s: Swap | Suggestion): Card => {
  const after = new Map(metricLines(s.after))
  return {
    tone: 'info',
    title: `${s.component.name}${'gain' in s ? `: ${s.gain}` : ''}`,
    lines: [
      { label: 'Price each', text: price(s.component.priceUsd) },
      ...metricLines(s.before).flatMap(([label, was]) => (after.get(label) !== was && SWAP_LINES.some((l) => label.startsWith(l)) ? [{ label, text: `${was} → ${after.get(label)}` }] : [])),
      ...(s.fixed.length ? [{ label: 'Clears', text: shortList(s.fixed) }] : []),
      ...(s.added.length ? [{ label: 'New problem', text: issueCards(s.added, 2).map((c) => c.title).join(' ') }] : []),
      ...(s.lostChecks ? [{ label: 'Note', text: 'Some checks lose their data, because this part does not state every value.' }] : []),
      ...(s.keptValues.length ? [{ label: 'Assumed', text: `Kept from the old part: ${s.keptValues.join(', ')}.` }] : []),
    ],
    link: { label: 'Open in Components', page: 'components', componentId: s.component.id },
  }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function problems(r: BuildReport): Reply {
  const real = r.issues.filter((i) => i.severity !== 'cannot-check')
  const unknown = r.issues.filter((i) => i.severity === 'cannot-check')
  const errors = real.filter((i) => i.severity === 'error').length
  const groups = groupIssues(r.issues).length
  if (!r.issues.length) return { text: 'The app\'s checks find no problem in this build.', chips: ['How can I improve it?', 'How long will it fly?'] }
  const parts = [errors && count(errors, 'error'), real.length - errors && count(real.length - errors, 'warning'), unknown.length && count(unknown.length, 'check') + ' without enough data'].filter(Boolean)
  return {
    text: `I found ${parts.join(', ')}${groups < r.issues.length ? `, of ${count(groups, 'kind')}` : ''}.${errors && errors < r.issues.length ? ' Fix the errors first.' : ''}`,
    cards: issueCards(r.issues),
    chips: real.some((i) => KINDS_FOR[i.rule]) ? ['Which parts would fix it?', 'Is it ready to fly?'] : ['How can I improve it?', 'Is it ready to fly?'],
  }
}

/** Common faults by what you see in flight. The last field names the checks that can confirm it in this build. */
const SYMPTOMS: readonly { match: RegExp; text: string; causes: [string, string][]; rules: readonly (RuleId | AdviceRule)[] }[] = [
  {
    match: /\bflip\w*|\broll(?:s|ed|ing)? over|tumbl\w*/i, text: 'A drone that flips at take-off usually has a motor or propeller in the wrong place.',
    causes: [['Propeller direction', 'Each propeller must match its motor: CW on CW, CCW on CCW.'], ['Motor order', 'The motor numbers must match the firmware\'s layout. Test one motor at a time with the propellers off.'], ['Flight controller direction', 'Its arrow must point forward, or its rotation must be set in the firmware.']], rules: ['prop-hand', 'motor-count', 'hover-balance'],
  },
  {
    match: /\b(?:vibrat|oscillat|wobbl|shak|jitter|twitch)\w*|unstable/i, text: 'Shaking comes from the control gains or from vibration.',
    causes: [['Gains too high', 'Fast shaking: lower P and D, then run a step test on the Tuning page.'], ['Vibration', 'Balance the propellers, tighten the arms and mount the flight controller softly.'], ['Weight changed', 'After adding a heavy part, tune again.']], rules: ['hover-balance', 'high-hover-throttle', 'low-thrust'],
  },
  {
    match: /drift\w*|(?:hold|keep)\w* (?:its |the )?position/i, text: 'Drift depends on what the drone uses to know its position.',
    causes: [['No position hold', 'In attitude mode every drone drifts with the wind. That is normal.'], ['Ordinary GPS', 'It wanders by a metre or more. RTK or a camera or optical-flow sensor holds tighter.'], ['Off-centre weight', 'Move the battery until the centre of mass is near the frame centre.']], rules: ['hover-balance', 'low-thrust'],
  },
  {
    match: /(?:won'?t|can'?t|cannot|doesn'?t|not|never|unable to) (?:\w+ )?(?:lift|fly|take ?-?off|hover|climb)/i, text: 'If it does not lift, compare thrust with weight first.',
    causes: [['Too heavy or too little thrust', `Aim for a thrust-to-weight of ${GOOD_THRUST_TO_WEIGHT} or more.`], ['Propellers', 'Check they are the right way up and turn the right way.'], ['Battery', 'A weak or nearly empty pack sags and loses thrust.']], rules: ['cannot-hover', 'low-thrust', 'prop-hand', 'motor-count', 'battery-cells', 'missing-data', 'flight-setup'],
  },
  {
    match: /(?:motors?|escs?|batter(?:y|ies)|it) (?:\w+ )*?(?:hot|heat\w*|burn\w*|smok\w*)|overheat\w*/i, text: 'Heat means too much current for the part.',
    causes: [['Propeller too large or too steep', 'Use a smaller propeller or less pitch.'], ['Too many cells', 'Check the cell range of the motor and ESC.'], ['ESC or battery rating too low', 'Both must cover the full-throttle current.']], rules: ['esc-current', 'battery-current', 'battery-cells', 'high-hover-throttle', 'low-thrust'],
  },
  {
    match: /\b(?:volt(?:age)?|battery) (?:\w+ )*?(?:drop\w*|sag\w*|low|dies|empty)|\bsags?\b|short flight/i, text: 'The voltage drops when the battery is too small for the current.',
    causes: [['C rating or capacity too low', 'Available current = C × capacity in Ah.'], ['High internal resistance', 'Old and cold packs sag more. Measure it with your charger.'], ['High hover current', 'Reduce weight or use larger, slower propellers.']], rules: ['battery-current', 'high-hover-throttle', 'low-thrust'],
  },
]

const GOALS: readonly [Goal, RegExp][] = [
  ['flight-time', /(?:flight|hover|fly\w*|air) ?(?:time|longer)|longer|endurance/i],
  ['cheaper', /cheap\w*|budget|(?:reduce|lower|cut|less|save) (?:\w+ )*(?:cost|price|money)|save money/i],
  ['lighter', /lighter|(?:reduce|lower|cut|less|save) (?:\w+ )*(?:weight|mass)/i],
  ['thrust', /more (?:thrust|power|lift)|(?:increase|raise|improve|better) (?:\w+ )*(?:thrust|power|lift)|stronger|payload/i],
]
const GOAL_TEXT: Record<Goal, string> = { fix: 'clear a problem', 'flight-time': 'hover longer', thrust: 'raise thrust-to-weight', lighter: 'make it lighter', cheaper: 'cost less' }

const CATEGORY_WORDS: readonly [ComponentCategory, RegExp][] = [
  ['motor', /\bmotors?\b/i], ['propeller', /\bprop(?:s|ell?ers?)?\b/i], ['battery', /\bbatter(?:y|ies)\b|\blipos?\b|\bpacks?\b/i], ['esc', /\bescs?\b/i],
  ['flight-controller', /flight controllers?|pixhawk|autopilots?/i], ['power-module', /power modules?|\bpdbs?\b/i], ['camera', /cameras?|\bzed\b|\boak\b|realsense/i],
  ['peripheral', /\bgps\b|\brtk\b|telemetry|receivers?|lidar|optical flow|sensors?/i], ['connector', /connectors?/i], ['wire', /\bwires?\b/i],
]
const categoryIn = (text: string) => CATEGORY_WORDS.find(([, re]) => re.test(text))?.[0]

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length > 1 || /\d/.test(w))
/** The library part a sentence names, found by its distinctive words (one with a digit, such as MN3510). */
export function namedComponents(components: Iterable<Component>, text: string): Component[] {
  const said = new Set(tokens(text))
  const squashed = text.toLowerCase().replace(/[^a-z0-9]/g, '')
  let best: Component[] = []
  let bestScore = 0
  for (const c of components) {
    const name = tokens(c.name)
    const hit = name.filter((w) => said.has(w))
    const strong = hit.filter((w) => /\d/.test(w) && /[a-z]/.test(w) && w.length >= 3 && !/^\d+(?:s|c|a|v|g|kv|mah|w|mm)$/.test(w))
    const whole = squashed.includes(c.name.toLowerCase().replace(/[^a-z0-9]/g, ''))
    if (!whole && !strong.length && hit.length < 2) continue
    const value = (whole ? 10 : 0) + strong.length * 2 + hit.length / name.length + (c.manufacturer && said.has(tokens(c.manufacturer)[0] ?? '') ? 0.5 : 0)
    if (!whole && !strong.length && hit.length / name.length < 0.5) continue
    if (value > bestScore) { best = [c]; bestScore = value } else if (value === bestScore) best.push(c)
  }
  return best.slice(0, 3)
}

const partCard = (c: Component): Card => ({
  tone: 'info', title: c.name,
  lines: [
    { label: 'Type', text: `${CATEGORY_LABELS[c.category]}${c.manufacturer ? `, ${c.manufacturer}` : ''}` },
    { label: 'Price', text: price(priceUsd(c)) },
    ...Object.entries(c.specs).flatMap(([key, s]) => (s && key !== 'price' && 'unit' in s && s.unit && !Array.isArray(s.value) ? [{ label: key.replace(/([A-Z])/g, ' $1').toLowerCase(), text: `${String(s.value)} ${s.unit}` }] : [])).slice(0, 6),
  ],
  link: { label: 'Open in Components', page: 'components', componentId: c.id },
})

async function improvements(ctx: BuildContext, text: string): Promise<Reply> {
  const r = buildReport(ctx)
  const errors = r.issues.filter((i) => i.severity === 'error')
  const kind = SWAPPABLE.find((k) => k === categoryIn(text))
  const goal = GOALS.find(([, re]) => re.test(text))?.[0]
  const fixable = r.issues.filter((i) => i.severity !== 'cannot-check' && KINDS_FOR[i.rule])
  if ((!goal && fixable.length) || /\bfix/i.test(text)) {
    if (!fixable.length) return errors.length ? { text: 'A different part does not fix these. Here is what does:', cards: issueCards(errors) } : { ...problems(r), text: r.issues.length ? 'A different part does not fix what is left. Here is what does:' : 'There is no problem to fix.' }
    const kinds = kind ? [kind] : [...new Set(fixable.flatMap((i) => KINDS_FOR[i.rule]!))]
    const found = await suggestSwaps(ctx, 'fix', kinds)
    if (found.length) return { text: `${found.length === 1 ? 'This part clears' : 'Each of these parts clears'} a problem. I tried every ${kinds.map((k) => CATEGORY_LABELS[k].toLowerCase()).join(' and ')} in the library on a copy of your build:`, cards: found.map(swapCard), chips: ['What is wrong with my drone?', 'How can I make it fly longer?'] }
    return { text: 'No single part in the library clears it without adding another problem. These need a change in the design:', cards: issueCards(fixable) }
  }
  if (r.metrics.thrustToWeight === null && goal !== 'cheaper' && goal !== 'lighter') {
    return { text: `I can't compare parts yet, because the thrust is unknown. ${r.metrics.thrustNote ?? ''}`.trim(), cards: issueCards(r.issues.filter((i) => i.severity === 'cannot-check'), 4) }
  }
  const goals: Goal[] = goal ? [goal] : ['flight-time', 'thrust']
  const found: Suggestion[] = []
  for (const g of goals) {
    for (const s of await suggestSwaps(ctx, g, kind ? [kind] : SWAPPABLE, goal ? 3 : 2)) {
      const same = found.find((f) => f.component.id === s.component.id)
      if (same) same.gain += `, ${s.gain}`
      else found.push(s)
    }
  }
  const warn = errors.length ? ` Your build also has ${count(errors.length, 'error')}: fix ${errors.length === 1 ? 'it' : 'them'} first.` : ''
  if (!found.length) return { text: `I tried the library's ${kind ? CATEGORY_LABELS[kind].toLowerCase() : 'motors, propellers, batteries and ESCs'} on a copy of your build. None of them would ${goals.map((g) => GOAL_TEXT[g]).join(' or ')} without adding a problem or missing data.${warn}` }
  return {
    text: `These would ${goals.map((g) => GOAL_TEXT[g]).join(' or ')}. I tried each one on a copy of your build and it adds no problem.${warn}`,
    cards: found.map(swapCard),
    chips: (['How can I make it fly longer?', 'How can I make it cheaper?', 'How can I make it lighter?'] as const).filter((c) => !goal || !GOALS.find(([g]) => g === goal)![1].test(c)),
  }
}

/** Answers one message. `ctx` is null when no project is open. */
export async function answer(ctx: BuildContext | null, message: string, options: { followsAnswer?: boolean; components?: BuildContext['components'] } = {}): Promise<Reply> {
  const text = message.trim().slice(0, 1000).replace(/[’‘]/g, '\'')
  const components = Object.values(ctx?.components ?? options.components ?? {})
  const scope = scopeOf(text, { followsAnswer: options.followsAnswer, names: [...components.flatMap((c) => [c.name, ...tokens(c.name).filter((w) => w.length >= 5 && /\d/.test(w) && /[a-z]/.test(w))]), ...(ctx?.doc.parts.map((p) => p.name) ?? [])] })
  if (scope !== 'in') return { text: REFUSAL[scope], chips: START }
  if (/\p{Script=Arabic}/u.test(text)) return { text: 'The built-in assistant only understands English. For Arabic, choose a local AI model above.', chips: START }
  if (/^(?:hi|hey|hello|salam|good \w+|help(?: me)?|what can you do|who are you|what are you)[\s!?.,]*$/i.test(text)) return HELP
  if (/^(?:thanks?(?: you)?|ok(?:ay)?)[\s!?.,]*$/i.test(text)) return { text: 'You\'re welcome.', chips: START }
  if (/\bmcp\b/i.test(text)) return { text: 'The MCP server gives another AI app the same read-only tools I use. Settings → Assistant shows how to connect it.' }

  // Questions about a word, not about this build.
  const term = lookUp(text)
  const asksMeaning = /\bwhat(?:'s| is| are| does)\b|\bexplain\b|\bmean(?:s|ing)?\b|\bdefin\w+/i.test(text) && !/\bmy\b|\bthis\b|\bwrong\b|\bproblem/i.test(text)
  if (term && asksMeaning) return { text: `${term.term}: ${term.meaning}`, chips: ctx ? ['What is wrong with my drone?'] : undefined }

  const allNamed = namedComponents(components, text)
  const named = allNamed[0]
  const wantsList = /\b(?:find|show|list|search|recommend|which|what)\b/i.test(text)
  if (!ctx) {
    if (named) return { text: 'From the component library:', cards: allNamed.map(partCard) }
    const category = categoryIn(text)
    if (wantsList && category) return partList(components, category, text)
    return { text: 'Open a project first, so I can check its parts. You can also ask what a drone term means.', chips: ['What is thrust-to-weight?', 'What does C rating mean?'] }
  }

  if (named && /\b(?:if|try|replace|swap|use|using|change|switch|instead|upgrade|better)\b/i.test(text)) {
    const kind = SWAPPABLE.find((k) => k === named.category)
    if (!kind) return { text: 'I can only try motors, propellers, batteries and ESCs. This is the part from the library:', cards: allNamed.map(partCard) }
    if (!ctx.doc.parts.some((p) => p.kind === kind)) return { text: `The build has no ${CATEGORY_LABELS[kind].toLowerCase()} to replace yet.`, cards: allNamed.map(partCard) }
    const used = new Set(ctx.doc.parts.filter((p) => p.kind === kind).map((p) => linkedComponent(p, ctx.components)?.id))
    const other = allNamed.filter((c) => c.category === kind && !(used.size === 1 && used.has(c.id)))
    if (!other.length) return { text: 'Your build already uses this part.', cards: [partCard(named)] }
    const before = buildReport(ctx)
    const swaps = other.map((c) => trySwap(ctx, kind as SwapKind, c, before))
    const good = swaps.filter((s) => !s.added.length).length
    const verdict = swaps.length === 1 ? (good ? 'It fits your build without a new problem.' : 'It adds a problem to your build.') : `${count(swaps.length, 'part')} match that name. ${good ? `${good} of them ${good === 1 ? 'fits' : 'fit'} without a new problem.` : 'Each one adds a problem.'}`
    return { text: `${verdict} I tried it on a copy, so nothing was changed.`, cards: swaps.map(swapCard), chips: ['How can I improve it?'] }
  }

  if (/\b(?:last|latest|recent|previous) (?:flight|run|test|sim\w*)|\bcrash\w*|\bflight (?:results?|end\w*)|why did (?:it|the flight|my flight) (?:stop|end|fail)/i.test(text)) return lastRun(ctx)

  const symptom = SYMPTOMS.find((s) => s.match.test(text))
  if (symptom) {
    const r = buildReport(ctx)
    const related = r.issues.filter((i) => symptom.rules.includes(i.rule))
    return {
      text: `${symptom.text} ${related.length ? 'In your build I see this:' : 'The app\'s checks see none of these causes in your build, so look at the real drone:'}`,
      cards: [...issueCards(related, 3), { tone: 'info', title: 'What to check, most likely first', lines: symptom.causes.map(([label, t]) => ({ label, text: t })) }],
      chips: ['What is wrong with my drone?'],
    }
  }

  const r = buildReport(ctx)
  const m = r.metrics
  const numbers = (labels: string[]): Card => ({ tone: 'info', title: 'Calculated for this build', lines: metricLines(m).filter(([l]) => labels.some((w) => l.startsWith(w))).map(([label, t]) => ({ label, text: t })) })
  const unknown = m.thrustNote ? ` ${m.thrustNote}` : ''

  const errors = r.issues.filter((i) => i.severity === 'error').length
  const caution = errors ? ` This assumes the parts survive: the build has ${count(errors, 'error')}.` : ''
  const noThrust = (): Reply => ({ text: `I can't calculate the thrust yet.${unknown}`, cards: issueCards(r.issues.filter((i) => i.severity === 'cannot-check'), 4) })

  if (/\bcarry\b|\bpayload\b|(?:lift|add|hold) (?:a|an|another|\d+)\b/i.test(text)) return m.thrustToWeight === null ? noThrust() : payload(components, m.massKg! * (m.thrustToWeight / GOOD_THRUST_TO_WEIGHT - 1) * 1000, m.thrustToWeight, text, caution)

  if (/\bimprov\w*|\bupgrad\w*|\bsuggest\w*|\boptimi[sz]\w*|\bfix(?:es)?\b|\blonger\b|\blighter\b|\bcheaper\b|\bstronger\b|\bbetter\b|\b(?:more|increase|raise|reduce|lower|less|save)\b/i.test(text) || (SWAPPABLE.some((k) => k === categoryIn(text)) && /\brecommend|\bbest\b|\bwhich \w+ (?:should|do i|would|is good)/i.test(text))) return improvements(ctx, text)

  if (/\bready\b|can (?:it|i|my \w+|the \w+) (?:fly|hover|take)|safe to fly/i.test(text)) {
    const blockers = r.issues.filter((i) => i.rule === 'missing-data' || i.rule === 'flight-setup' || i.rule === 'empty-build' || i.severity === 'error')
    if (!blockers.length) return { text: `Yes. The simulator has everything it needs and no check fails.${m.thrustToWeight ? ` Thrust-to-weight is ${m.thrustToWeight.toFixed(2)}.` : ''}`, cards: [{ tone: 'info', title: 'Before a real flight', lines: [{ text: 'Test each motor\'s direction with the propellers off, check the failsafe, and fly in an open area.' }], link: { label: 'Open Flight Simulator', page: 'flight' } }] }
    return { text: r.readyToFly ? 'The simulator can start, but these errors would show up in a real flight:' : 'Not yet. This is missing or wrong:', cards: issueCards(blockers) }
  }
  if (/how long|flight time|hover time|endurance|minutes/i.test(text)) {
    return m.hoverMinutes === null ? { text: `I can't estimate the hover time yet.${unknown}`, cards: issueCards(r.issues.filter((i) => i.severity === 'cannot-check'), 4) }
      : { text: `It should hover for about ${m.hoverMinutes.toFixed(0)} minutes. That uses 80 % of the battery, with no wind and only the motors drawing power. Fast flying shortens it.${caution}`, cards: [numbers(['Hover', 'Mass'])], chips: ['How can I make it fly longer?'] }
  }
  if (/thrust|power to weight|\bt\/w\b|throttle/i.test(text)) return m.thrustToWeight === null ? noThrust() : { text: `Full throttle gives ${m.thrustToWeight.toFixed(2)} times its weight. ${m.thrustToWeight >= GOOD_THRUST_TO_WEIGHT ? 'That is fine for normal flying.' : `The usual target is ${GOOD_THRUST_TO_WEIGHT} or more.`}${caution}`, cards: [numbers(['Mass', 'Thrust', 'Hover throttle', 'Full'])], chips: ['How can I get more thrust?'] }
  if (/\bcosts?\b|\bprices?\b|budget|expensive|how much (?:is it|money)/i.test(text) && !named) {
    return { text: `The parts cost ${formatUsd(m.costUsd)}${m.partsWithoutPrice.length ? `, without ${count(m.partsWithoutPrice.length, 'part')} that ${m.partsWithoutPrice.length === 1 ? 'has' : 'have'} no US price` : ''}. Shipping and tax are not included.`, chips: ['How can I make it cheaper?'] }
  }
  if (/\bweigh\w*|\bmass\b|\bheavy\b|balanc\w*|cent(?:re|er) of/i.test(text)) return { text: `It weighs ${m.massKg === null ? 'an unknown amount' : `${m.massKg.toFixed(2)} kg`}${m.partsWithoutMass.length ? `, without ${count(m.partsWithoutMass.length, 'part')} that ${m.partsWithoutMass.length === 1 ? 'has' : 'have'} no mass` : ''}.${m.centreOfMassOffsetMm === null ? '' : ` Its centre of mass is ${m.centreOfMassOffsetMm.toFixed(0)} mm from the frame centre.`}`, cards: issueCards(r.issues.filter((i) => i.rule === 'hover-balance')), chips: ['How can I make it lighter?'] }
  if (/\bcurrent\b|\bamps?\b/i.test(text)) return { text: m.hoverCurrentA === null ? `I can't calculate the current yet.${unknown}` : `It draws about ${m.hoverCurrentA.toFixed(1)} A in a hover and ${m.maxCurrentA?.toFixed(0) ?? '?'} A at full throttle.`, cards: issueCards(r.issues.filter((i) => i.rule === 'esc-current' || i.rule === 'battery-current')) }

  if (named) return { text: 'From the component library:', cards: [partCard(named)], chips: SWAPPABLE.some((k) => k === named.category) ? [`What if I use ${named.name}?`] : undefined }
  if (/\bwir(?:e|es|ing)\b|\bports?\b|\bconnect(?:ed|ions?)?\b/i.test(text)) {
    const wiring = r.issues.filter((i) => i.page === 'electrical')
    return wiring.length ? { text: 'The wiring needs attention:', cards: issueCards(wiring) } : { text: 'The wiring checks find no problem.', cards: [{ tone: 'info', title: 'Wiring', lines: [{ text: 'Auto-wire in the Electrical Designer connects the usual ports for you.' }], link: { label: PAGE_LABEL.electrical, page: 'electrical' } }] }
  }
  if (/\b(?:numbers|stats|summary|overview|specs?|describe|about my)\b/i.test(text)) return { text: `${r.project}: ${r.frame}.`, cards: [{ tone: 'info', title: 'Calculated for this build', lines: metricLines(m).map(([label, t]) => ({ label, text: t })) }, { tone: 'info', title: 'Parts', lines: r.parts.map((p) => ({ text: `${p.count} × ${p.name}` })) }] }
  if (/how (?:do|can|should) i (?:build|start|set|make|assemble)|where (?:do|should) i start|\bsteps\b/i.test(text)) return steps(r)
  const category = categoryIn(text)
  if (wantsList && category && !/\bwrong\b|\bproblem/i.test(text)) return partList(components, category, text)
  if (term) return { text: `${term.term}: ${term.meaning}` }
  if (/\bproblems?|\bwrong\b|\bcheck\w*|\berrors?\b|\bwarnings?\b|\bissues?\b|\bfaults?\b|\bwhy\b|\bcauses?\b|\bexplain\b|\bbad\b|not work/i.test(text)) return problems(r)
  return { text: 'I\'m not sure what you mean. I can answer questions like these:', chips: [...START, 'What if I use another battery?'] }
}

/** Extra weight that keeps thrust-to-weight at the rule of thumb. */
function payload(components: Component[], spareG: number, tw: number, text: string, caution: string): Reply {
  const amount = /(\d+(?:\.\d+)?)\s?(kg|kilos?|g|grams?)\b/i.exec(text)
  const grams = amount ? Number(amount[1]) * (/^k/i.test(amount[2]!) ? 1000 : 1) : null
  const room = Math.max(0, Math.floor(spareG / 10) * 10)
  const said = tokens(text)
  const things = grams !== null ? [] : components.filter((c) => (c.category === 'camera' || c.category === 'peripheral') && tokens(c.name).some((w) => w.length > 2 && said.includes(w))).flatMap((c) => {
    const mass = (c.specs as Record<string, SpecValue | undefined>).mass
    return mass && typeof mass.value === 'number' && 'unit' in mass ? [{ name: c.name, g: mass.value * (mass.unit === 'kg' ? 1000 : 1) }] : []
  }).slice(0, 6)
  const limit = `Up to about ${room} g more keeps thrust-to-weight at ${GOOD_THRUST_TO_WEIGHT}, a rule of thumb. It is ${tw.toFixed(2)} now.`
  return {
    text: grams !== null ? `${grams <= spareG ? 'Yes' : 'Not comfortably'}. ${limit}${caution}` : `${limit}${caution}`,
    ...(things.length && { cards: [{ tone: 'info' as const, title: 'Mass from the library', lines: things.map((t) => ({ label: t.name, text: `${Math.round(t.g)} g, ${t.g <= spareG ? 'fits' : 'too heavy without more thrust'}` })) }] }),
    chips: ['How can I get more thrust?', 'How can I make it lighter?'],
  }
}

function partList(components: Component[], category: ComponentCategory, text: string): Reply {
  const maker = components.find((c) => c.manufacturer && c.manufacturer.length > 2 && text.toLowerCase().includes(c.manufacturer.toLowerCase()))?.manufacturer ?? ''
  const found = searchParts(components, maker, category).sort((a, b) => (priceUsd(a) ?? Infinity) - (priceUsd(b) ?? Infinity))
  const label = CATEGORY_LABELS[category]
  return {
    text: found.length ? `The library has ${count(found.length, 'part')} of this type${maker ? ` from ${maker}` : ''}. Cheapest first:` : 'The library has none.',
    cards: [{ tone: 'info', title: label, lines: found.slice(0, 8).map((c) => ({ text: `${c.name}, ${price(priceUsd(c))}` })), link: { label: 'Open Components', page: 'components' } }],
    chips: SWAPPABLE.some((k) => k === category) ? [`Suggest a better ${label === 'ESC' ? 'ESC' : label.toLowerCase()}`] : undefined,
  }
}

function lastRun(ctx: BuildContext): Reply {
  const run = ctx.runs?.[0]
  if (!run) return { text: 'This project has no recorded flight yet.', cards: [{ tone: 'info', title: 'Fly it first', lines: [{ text: 'Each flight is recorded and then listed in Telemetry.' }], link: { label: 'Open Flight Simulator', page: 'flight' } }] }
  const r = buildReport(ctx)
  const related = r.issues.filter((i) => i.severity !== 'cannot-check')
  return {
    text: `The last run (${run.kind ?? 'run'}, ${run.durationS.toFixed(1)} s) ended as "${run.status}"${run.endReason ? `: ${run.endReason}` : ''}.${related.length ? ' These problems in the build may have played a part:' : ' The build itself has no problem that explains a crash. Replay it in Telemetry to see the moment it started.'}`,
    cards: issueCards(related, 3),
  }
}

function steps(r: BuildReport): Reply {
  const have = (kind: string) => r.parts.some((p) => p.kind === kind)
  const next: [string, string, boolean][] = [
    ['Frame', 'Set the motor diagonal to suit the propeller size.', true],
    ['Motors and propellers', 'One motor per mount, propellers matching each rotation.', have('motor') && have('propeller')],
    ['Battery and ESCs', 'Cell count inside every rating, current above the motors\' maximum.', have('battery') && have('esc')],
    ['Flight controller', 'Near the centre, pointing forward.', have('flight-controller')],
    ['Wiring', 'Use Auto-wire in the Electrical Designer.', !r.issues.some((i) => i.page === 'electrical')],
    ['Checks and flight setup', 'Clear the errors, then fly.', r.readyToFly && !r.issues.some((i) => i.severity === 'error')],
  ]
  return { text: `Next step: ${next.find(([, , done]) => !done)?.[0].toLowerCase() ?? 'fly it in the simulator'}.`, cards: [{ tone: 'info', title: 'Build order', lines: next.map(([label, t, done]) => ({ label: `${done ? '✓ ' : ''}${label}`, text: t })), link: { label: 'Open Workshop', page: 'workshop' } }], chips: ['What is wrong with my drone?'] }
}
