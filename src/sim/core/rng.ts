import type { SeededRng } from '../contracts.ts';

/**
 * Deterministic 32-bit Mulberry32 PRNG.
 * Pure integer arithmetic guarantees bit-identical sequences across JS runtimes.
 */
export function createRng(seed: number, initialState?: number): SeededRng {
  const normalizedSeed = seed >>> 0;
  let state = (initialState ?? normalizedSeed) >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (minInclusive: number, maxInclusive: number): number => {
    if (!Number.isInteger(minInclusive) || !Number.isInteger(maxInclusive)) {
      throw new RangeError('rng.int bounds must be integers');
    }
    if (minInclusive > maxInclusive) {
      throw new RangeError(`rng.int min (${minInclusive}) > max (${maxInclusive})`);
    }
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + Math.floor(next() * span);
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new RangeError('rng.pick called on empty array');
    }
    return items[int(0, items.length - 1)];
  };

  return {
    seed: normalizedSeed,
    next,
    int,
    pick,
    getState: () => state,
  };
}
