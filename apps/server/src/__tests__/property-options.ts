/** Defaults to the full run; the development hook explicitly selects quick mode. */
const configured = Number(process.env.SIGNAL99_PBT_RUNS ?? 1000);
const seed = Number(process.env.SIGNAL99_PBT_SEED ?? 77399007);
export const propertyOptions = {
  numRuns: Number.isSafeInteger(configured) && configured > 0 ? configured : 1000,
  seed: Number.isInteger(seed) && (seed | 0) === seed ? seed : 77399007,
};
