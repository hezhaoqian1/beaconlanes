import { describe, expect, it } from 'vitest';
import { createRng } from './rng.ts';

describe('createRng (Mulberry32 deterministic PRNG)', () => {
  it('reproduces identical sequences for the same seed', () => {
    const a = createRng(20261128);
    const b = createRng(20261128);

    const seqA = Array.from({ length: 100 }, () => a.next());
    const seqB = Array.from({ length: 100 }, () => b.next());

    expect(seqA).toEqual(seqB);
    expect(a.getState()).toBe(b.getState());
  });

  it('diverges across different seeds and stays within [0, 1)', () => {
    const a = createRng(1);
    const b = createRng(2);

    let sameCount = 0;
    for (let i = 0; i < 200; i++) {
      const va = a.next();
      const vb = b.next();
      expect(va).toBeGreaterThanOrEqual(0);
      expect(va).toBeLessThan(1);
      if (va === vb) sameCount++;
    }
    expect(sameCount).toBe(0);
  });

  it('restores mid-stream state accurately for deterministic resume', () => {
    const original = createRng(42);
    for (let i = 0; i < 25; i++) {
      original.next();
    }
    const savedState = original.getState();
    const resumed = createRng(42, savedState);

    for (let i = 0; i < 50; i++) {
      expect(resumed.next()).toBe(original.next());
    }
  });

  it('respects inclusive bounds in int() and covers all buckets', () => {
    const rng = createRng(99);
    const counts = new Map<number, number>();
    for (let i = 0; i < 600; i++) {
      const v = rng.int(-2, 3);
      expect(v).toBeGreaterThanOrEqual(-2);
      expect(v).toBeLessThanOrEqual(3);
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    expect(() => rng.int(5, 2)).toThrow(RangeError);
  });

  it('picks deterministically from non-empty arrays and rejects empty arrays', () => {
    const rng = createRng(7);
    const lanes = ['left', 'mid', 'right'] as const;
    const picked = Array.from({ length: 30 }, () => rng.pick(lanes));
    expect(new Set(picked)).toEqual(new Set(lanes));
    expect(() => rng.pick([])).toThrow(RangeError);
  });
});
