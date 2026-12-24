/** Short definitions for the assistant. */
export interface Term { term: string; match: RegExp; meaning: string }

export const GLOSSARY: readonly Term[] = [
  { term: 'Kv', match: /\bkv\b/i, meaning: 'Motor speed per volt with no propeller, in rpm/V. High Kv suits small propellers and few cells. Low Kv suits large propellers and more cells.' },
  { term: 'C rating', match: /\bc[- ]?rat\w*/i, meaning: 'How fast a battery can be emptied. Continuous current in amps = C × capacity in Ah: a 5.2 Ah pack at 35C can give 182 A on paper.' },
  { term: 'S (cells)', match: /\b(?:cell count|cells in series|\d+s mean|what is \d*s)\b/i, meaning: 'Battery cells in series. A LiPo cell is 3.7 V nominal and 4.2 V full, so 4S is 14.8 V nominal. Every motor and ESC has a cell range that must include it.' },
  { term: 'Thrust-to-weight', match: /thrust[- ]to[- ]weight|\bt\/w\b|\btwr\b/i, meaning: 'Full-throttle thrust divided by weight. Below 1 the drone cannot lift off. Around 2 is a common target, more for fast flying or wind.' },
  { term: 'ESC', match: /\bescs?\b|speed controller/i, meaning: 'Electronic speed controller. It turns battery power into the three motor phases. Its continuous current must cover the motor\'s maximum current.' },
  { term: 'Propeller size', match: /\bpitch\b|prop(?:eller)? size/i, meaning: '13×4.4 means 13 inches across and 4.4 inches forward per turn. Larger diameter lifts more at the same power. More pitch moves faster and draws more current.' },
  { term: 'Centre of mass', match: /cent(?:re|er) of (?:mass|gravity)|\bcg\b/i, meaning: 'The balance point. If it is off the frame centre, some motors work harder all the time and have less room for control.' },
  { term: 'Voltage sag', match: /\bsag\b/i, meaning: 'The battery voltage drops under load because of its internal resistance. Old, cold or small packs sag more, which lowers thrust.' },
  { term: 'Internal resistance', match: /internal resistance/i, meaning: 'The resistance inside a battery or motor, in milliohms. It causes voltage sag and heat. For a battery, measure it with a good charger.' },
  { term: 'PID', match: /\bpid\b/i, meaning: 'The control loop that keeps attitude. P reacts to the error, I removes a steady error, D damps. Too much P or D shakes, too little drifts. Test it on the Tuning page.' },
  { term: 'GPS and RTK', match: /\brtk\b|\bgps\b|\bgnss\b/i, meaning: 'Ordinary GPS is good to a few metres and wanders slowly. RTK corrects it from a base station to a few centimetres. Both fail indoors.' },
  { term: 'IMU', match: /\bimu\b|gyroscope|accelerometer/i, meaning: 'Gyroscope and accelerometer. They measure turning and acceleration for the flight controller. Vibration makes them worse, so mount the controller softly.' },
  { term: 'Power module', match: /power module|\bpdb\b/i, meaning: 'Sits between the battery and the rest. It feeds the flight controller a clean 5 V and reports voltage and current.' },
  { term: 'Stereo camera', match: /stereo camera|baseline/i, meaning: 'Two lenses a known distance apart (the baseline). It measures depth, and with tracking software it can estimate position where GPS fails.' },
  { term: 'SITL and HITL', match: /\bsitl\b|\bhitl\b/i, meaning: 'Software in the loop runs the real autopilot program on your PC. Hardware in the loop runs it on the real board. Both use the simulated drone.' },
]

export const lookUp = (text: string): { term: string; meaning: string } | null => {
  const t = GLOSSARY.find((g) => g.match.test(text) || g.term.toLowerCase() === text.trim().toLowerCase())
  return t ? { term: t.term, meaning: t.meaning } : null
}
