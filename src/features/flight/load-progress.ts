/** 0–1. Reaches 90% at the expected time and never claims to be done. */
export const loadProgress = (elapsedS: number, expectedS: number) => 0.97 * (1 - Math.exp(-2.63 * Math.max(0, elapsedS) / expectedS))
