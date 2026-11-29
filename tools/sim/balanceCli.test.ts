import { describe, expect, it } from 'vitest';
import {
  ALL_HERO_PRESETS,
  BALANCE_PRESETS,
  formatBalanceSummary,
  parseCliArgs,
  runBalanceBatch,
  runHeadlessMatch,
} from './balanceCli.ts';

describe('M1.5c Headless Balance Simulator CLI (tools/sim/balanceCli.ts)', () => {
  it('parses CLI flags cleanly and supports custom presets, seeds, count, max-waves, and hunt-beasts', () => {
    const defaults = parseCliArgs([]);
    expect(defaults.presets).toHaveLength(BALANCE_PRESETS.length);
    expect(defaults.seeds).toEqual([20261128, 20261129, 20261130]);
    expect(defaults.maxWaves).toBe(20);
    expect(defaults.huntBeasts).toBe(false);
    expect(defaults.json).toBe(false);

    const custom = parseCliArgs([
      '--all-heroes',
      '--base-seed=5000',
      '--count=2',
      '--max-waves=5',
      '--hunt-beasts',
      '--json',
    ]);
    expect(custom.presets).toHaveLength(ALL_HERO_PRESETS.length);
    expect(custom.seeds).toEqual([5000, 5001]);
    expect(custom.maxWaves).toBe(5);
    expect(custom.huntBeasts).toBe(true);
    expect(custom.json).toBe(true);

    const filtered = parseCliArgs(['--presets=balanced_lanes', '--seeds=42,43']);
    expect(filtered.presets.map((p) => p.id)).toEqual(['balanced_lanes']);
    expect(filtered.seeds).toEqual([42, 43]);
  });

  it('runs deterministic headless matches with bit-identical digests and valid 3-lane pressure metrics', () => {
    const preset = BALANCE_PRESETS[0];
    const runA = runHeadlessMatch({ preset, seed: 20261129, maxWaves: 2 });
    const runB = runHeadlessMatch({ preset, seed: 20261129, maxWaves: 2 });

    expect(runA.digest).toBe(runB.digest);
    expect(runA).toEqual(runB);
    expect(runA.endWave).toBeGreaterThanOrEqual(2);
    expect(runA.firstContactSec).toBeGreaterThanOrEqual(0);
    expect(runA.firstContactSec).toBeLessThan(8);
    expect(runA.lanes.left.w3OuterHpPct).toBeGreaterThanOrEqual(0);
    expect(runA.lanes.mid.w3OuterHpPct).toBeGreaterThanOrEqual(0);
    expect(runA.lanes.right.w3OuterHpPct).toBeGreaterThanOrEqual(0);
    expect(runA.totalGoldEarned).toBeGreaterThan(500);
  });

  it('aggregates multi-match batch reports and formats readable 3-lane balance tables', () => {
    const batch = runBalanceBatch({
      presets: [BALANCE_PRESETS[0]],
      seeds: [20261128, 20261129],
      maxWaves: 1,
      huntBeasts: false,
    });
    expect(batch.totalMatches).toBe(2);
    expect(batch.byPreset).toHaveLength(1);
    expect(batch.byPreset[0].presetId).toBe('balanced_lanes');

    const text = formatBalanceSummary(batch);
    expect(text).toContain('Beacon Lanes Headless Balance Summary (2 matches)');
    expect(text).toContain('3-Lane Pressure Avg');
    expect(text).toContain('balanced_lanes');
  });
});
