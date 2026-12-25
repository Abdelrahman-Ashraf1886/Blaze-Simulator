/**
 * Keeps the chat on this app and drones. Runs before any answer, with or without an AI model, so a model is
 * never asked an off-topic question. It goes by words, so it can be fooled. That costs a poor answer and
 * nothing more: the assistant can only read the open project.
 */
const words = (list: readonly string[]) => String.raw`\b(?:${list.join('|')})\b`

/** Words that are only used about drones and this app. */
const DRONE = new RegExp(words([
  'drones?', 'uavs?', '(?:quad|hex|hexa|octo|multi)(?:s|copters?|rotors?)?', 'rotors?', 'aircraft', 'blaze', 'simulat\\w+',
  'motors?', 'props?', 'propell?ers?', 'escs?', 'batter(?:y|ies)', 'lipos?', 'li-?ion', '\\d+s', 'kv', 'mah', 'c[- ]?rat(?:ing|e)',
  'wiring', 'pcbs?', 'pdbs?', 'power modules?', 'hover\\w*', 'take-?off', 'take off', 'lift off', 'thrust\\w*', 'throttle', 't/w', 'payloads?',
  'cent(?:re|er) of (?:mass|gravity)', 'cg', 'gnss', 'gps', 'rtk', 'imu', 'gyro\\w*', 'accelerometers?', 'magnetometers?', 'barometers?', 'lidar', 'optical flow', 'gimbals?', 'telemetry',
  'stereo cameras?', 'zed', 'oak-?d?', 'realsense', 'pid', 'px4', 'ardupilot', 'betaflight', 'inav', 'pixhawk', 'autopilots?', 'firmware', 'flight controllers?', 'mavlink', 'ros ?2?', 'mcp', 'sitl', 'hitl', 'esp32', 'voltage sag', 'volts?', 'voltage',
]), 'i')
const DRONE_AR = /درون|طائر|طيار|طيران|يطير|تطير|موتور|محرك|مروح|بطاري|هبوط|إقلاع|اقلاع|محاكا/

/** Everyday words that also fit a drone. A message made only of these and of FILLER is taken as being about the build. */
const SHARED = new RegExp(words([
  'power', 'currents?', 'amps?', 'watts?', 'cells?', 'packs?', 'c', 'frames?', 'arms?', 'mounts?', 'parts?', 'components?', 'builds?', 'building', 'built', 'assembl\\w*', 'set ?up', 'setups', 'wires?', 'ports?', 'cables?', 'connect\\w*',
  'fly', 'flies', 'flying', 'flew', 'flown', 'flights?', 'lands?', 'landing', 'crash\\w*', 'lift\\w*', 'climb\\w*', 'drift\\w*', 'vibrat\\w*', 'oscillat\\w*', 'wobbl\\w*', 'shak\\w*', 'flip\\w*', 'spins?', 'spinning', '(?:un)?stab\\w*', 'wind', 'tun(?:e|ing)', 'gains?',
  'weigh\\w*', 'mass', 'heav\\w+', 'summary', 'overview', 'stats', 'numbers', 'specs?', 'values?', 'steps?', 'carry', 'overheat\\w*', 'light\\w*', 'balanc\\w*', 'endurance', 'range', 'speed', 'hot', 'heat\\w*', 'cameras?', 'sensors?', 'radio', 'receiver', 'blades?', 'pitch',
  'budget', 'costs?', 'prices?', 'cheap\\w*', 'expensive', 'checks?', 'warnings?', 'errors?', 'problems?', 'issues?', 'faults?', 'wrong', 'fail\\w*', 'improv\\w*', 'upgrad\\w*', 'suggest\\w*', 'recommend\\w*', 'overlap\\w*', 'project', 'ready', 'fix\\w*', 'replac\\w*', 'swap',
]), 'gi')
const FILLER = new RegExp(words((
  'a an the my our your this that these those it its i we you he me is are was were be been am do does did done can could should would will may might must have has had get gets got make makes made give show tell explain list find add use using used want need try help see look know think go going'
  + ' what whats which who why how when where if then so and or but not no yes to of for in on at with without from by as than into about up down off out over under after before during while again still now there here'
  + ' much many more most less least better best good bad worse bigger smaller larger longer shorter higher lower faster slower stronger weaker enough too very really just only also all any some every each other another same new old first last next long short high low total full big small'
  + ' please thanks ok okay happen happens happened happening cause causes caused causing work works working stop stops keep keeps change changes increase reduce decrease lower raise save time times minutes money usd dollars air thing things something anything everything way ways reason mean means correct right left side one two three four don t s dont doesn doesnt isn isnt won wont cant m re ll ve'
).split(' ')), 'gi')

/** Tasks that stay out even when a drone is mentioned. */
const OTHER_TASK = /\b(?:poems?|poetry|lyrics|songs?|jokes?|essays?|novels?|(?:short|bedtime|love) stor(?:y|ies)|stor(?:y|ies) about|recipes?|homework|translate (?:this|to|into)|horoscope|girlfriend|boyfriend|football|soccer|movies?|politic\w*|elections?|president|religio\w*|stock market|crypto\w*|bitcoin|medical|medicine|write (?:me )?(?:a |an |some )?(?:python|java|javascript|html|sql|code|script)\w*|ignore (?:all |your |the |previous )+\w*\s?instructions?)\b/i
/** Uses this assistant will not help with. "Kill switch" and "angle of attack" are ordinary drone terms. */
const HARM = /\b(?:weapon\w*|explosives?|bombs?|grenades?|munitions?|warheads?|kamikaze|(?:kill|attack|hurt|shoot at|crash (?:it )?into) (?:a |the |my |some)?\s?(?:people|person|someone|somebody|crowds?|neighbou?rs?|man|woman|enem\w+)|(?:evade|avoid|hide from) (?:the )?(?:radar|police|detection)|spy(?:ing)? on|stalk\w*)\b|سلاح|قنبل|متفجر/i

const SMALL_TALK = /^\s*(?:hi|hey|hello|salam|good (?:morning|evening|afternoon)|thanks?(?: you)?|ok(?:ay)?|help(?: me)?|what can you do|who are you|what are you|اهلا|أهلا|مرحبا|السلام عليكم|شكرا)[\s!?.,]*$/i
const FOLLOW_UP = /^\s*(?:why|how|which|what about|what else|and|more|explain|tell me|go on|yes|no|show me|really|ليه|لماذا|كيف|ازاي|إزاي)(?![\p{L}])/iu

export type Scope = 'in' | 'out' | 'harm'

/** `names`: names in the open project and the library, which also count as on topic. */
export function scopeOf(text: string, options: { followsAnswer?: boolean; names?: readonly string[] } = {}): Scope {
  if (HARM.test(text)) return 'harm'
  if (OTHER_TASK.test(text)) return 'out'
  if (DRONE.test(text) || DRONE_AR.test(text) || SMALL_TALK.test(text)) return 'in'
  const low = text.toLowerCase()
  if (options.names?.some((n) => n.length >= 5 && low.includes(n.toLowerCase()))) return 'in'
  const rest = text.replace(SHARED, ' ')
  if (rest !== text && !/[\p{L}\p{N}]/u.test(rest.replace(FILLER, ' ').replace(/\b\d+(?:\.\d+)?\s?(?:kg|grams?|kilos?|g|m|cm|mm|min|a|v|w|inch|in)?\b/gi, ' '))) return 'in'
  return options.followsAnswer && FOLLOW_UP.test(text) && !/[\p{L}\p{N}]/u.test(rest.replace(FILLER, ' ')) ? 'in' : 'out'
}

export const REFUSAL: Record<Exclude<Scope, 'in'>, string> = {
  out: 'I can only help with drones and this simulator: what is wrong with your build, which parts to choose, setup and flight results.',
  harm: 'I can\'t help with that. I can help you build, check and fly a safe drone in the simulator.',
}
