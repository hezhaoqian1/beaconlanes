import { describe, expect, it, vi } from 'vitest';
import { HERO_MAP } from '../../src/data/heroes.ts';
import type { SimCommand } from '../../src/sim/contracts.ts';
import { SimWorld } from '../../src/sim/core/world.ts';
import {
  ALL_HERO_PRESETS,
  BALANCE_PRESETS,
  buildBotSkillCastCommand,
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

  it('[Audit2 BUG-8] defers start_wave_early when prep issues shop/tower spending commands so gold stays synced across actions', () => {
    const prepCmdsByTick = new Map<number, SimCommand[]>();
    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      const v = this.getReadOnlyWorldView();
      if (v.phase === 'prep') {
        const list = prepCmdsByTick.get(v.tick) ?? [];
        list.push(cmd);
        prepCmdsByTick.set(v.tick, list);
      }
      return origEnqueue.call(this, cmd);
    });

    try {
      runHeadlessMatch({ preset: BALANCE_PRESETS[0], seed: 20261128, maxWaves: 3 });
    } finally {
      spy.mockRestore();
    }

    let sawSpendingTick = false;
    for (const cmds of prepCmdsByTick.values()) {
      const hasSpending = cmds.some(
        (c) =>
          c.type === 'buy_item' || c.type === 'repair_tower' || c.type === 'rebuild_tower',
      );
      if (hasSpending) {
        sawSpendingTick = true;
        // Must NOT fire start_wave_early on the exact same tick before gold/inventory update!
        expect(cmds.some((c) => c.type === 'start_wave_early')).toBe(false);
      }
    }
    expect(sawSpendingTick).toBe(true);
  });

  it('builds SkillTargetType-faithful player bot skill commands (Lanternkeeper W ally_or_tower, Ironwall W self, Windplume W disengage away, Nightswallow R unit, Starspark W direction)', () => {
    const player = { id: 10, pos: { x: 600, y: 860 } };
    const enemyNorth = { id: 99, pos: { x: 600, y: 740 } };

    // Lanternkeeper W (`ally_or_tower`): MUST omit both hostile targetId AND targetPos so smart lowest-HP% ally/tower shield triggers
    const lkW = buildBotSkillCastCommand(player, enemyNorth, 'W', HERO_MAP.lanternkeeper.skills.W);
    expect(lkW.targetId).toBeUndefined();
    expect(lkW.targetPos).toBeUndefined();

    // Ironwall W (`self`): omits hostile targetId and keeps self position
    const iwW = buildBotSkillCastCommand(player, enemyNorth, 'W', HERO_MAP.ironwall.skills.W);
    expect(iwW.targetId).toBeUndefined();
    expect(iwW.targetPos).toEqual(player.pos);

    // Windplume W (`windplume_w` disengage): MUST aim AWAY (south, y > player.y) from north enemy
    const wpW = buildBotSkillCastCommand(player, enemyNorth, 'W', HERO_MAP.windplume.skills.W);
    expect(wpW.targetId).toBeUndefined();
    expect(wpW.targetPos!.y).toBeGreaterThan(player.pos.y + 100);

    // Nightswallow R (`enemy_unit`): MUST keep enemy targetId
    const nsR = buildBotSkillCastCommand(player, enemyNorth, 'R', HERO_MAP.nightswallow.skills.R);
    expect(nsR.targetId).toBe(enemyNorth.id);

    // Starspark W (`direction`): MUST omit hostile targetId and target enemy position
    const ssW = buildBotSkillCastCommand(player, enemyNorth, 'W', HERO_MAP.starspark.skills.W);
    expect(ssW.targetId).toBeUndefined();
    expect(ssW.targetPos).toEqual(enemyNorth.pos);

    // Live main_lanternkeeper Wave 1-3 run: W cast commands omit both targetId and targetPos
    const lkWCasts: Array<Extract<SimCommand, { type: 'cast_skill' }>> = [];
    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      if (cmd.type === 'cast_skill' && cmd.slot === 'W') {
        lkWCasts.push(cmd);
      }
      return origEnqueue.call(this, cmd);
    });
    try {
      const lkPreset = ALL_HERO_PRESETS.find((p) => p.id === 'main_lanternkeeper')!;
      runHeadlessMatch({ preset: lkPreset, seed: 20261128, maxWaves: 3 });
    } finally {
      spy.mockRestore();
    }
    expect(lkWCasts.length).toBeGreaterThan(0);
    expect(lkWCasts.every((c) => c.targetId === undefined && c.targetPos === undefined)).toBe(true);
  });

  it('[Audit5 R5-BUG-5] records exact post-step contact tick and attributes same-tick enemy Beacon hits to their real lane', () => {
    const preset = BALANCE_PRESETS[0];
    let expectedFirstContactDeltaTicks = -1;
    let expectedW1StartTick = -1;

    const origStep = SimWorld.prototype.step;
    const stepSpy = vi.spyOn(SimWorld.prototype, 'step').mockImplementation(function (this: SimWorld) {
      const evs = origStep.call(this);
      const post = this.getReadOnlyWorldView();
      if (expectedW1StartTick < 0 && post.wave === 1 && post.phase === 'wave') {
        expectedW1StartTick = post.tick;
      }
      if (expectedFirstContactDeltaTicks < 0 && expectedW1StartTick >= 0) {
        for (let i = 0; i < evs.length; i++) {
          const ev = evs[i];
          if (ev.type === 'damage' && ev.sourceId === post.playerHeroId) {
            expectedFirstContactDeltaTicks = ev.tick - expectedW1StartTick;
            break;
          }
        }
      }
      return evs;
    });

    let report;
    try {
      report = runHeadlessMatch({ preset, seed: 20261128, maxWaves: 1 });
    } finally {
      stepSpy.mockRestore();
    }

    expect(expectedW1StartTick).toBeGreaterThanOrEqual(0);
    expect(expectedFirstContactDeltaTicks).toBeGreaterThanOrEqual(0);
    expect(report.firstContactSec).toBe(
      Number((expectedFirstContactDeltaTicks / 60).toFixed(1)),
    );
  });

  it('parses --doctrine-policy and selects W6 doctrine cleanly when enabled', () => {
    const cfg = parseCliArgs(['--doctrine-policy=fortress', '--seeds=20261128']);
    expect(cfg.doctrinePolicy).toBe('fortress');
    expect(parseCliArgs([]).doctrinePolicy).toBe('none');

    const report = runHeadlessMatch({
      preset: BALANCE_PRESETS[0],
      seed: 20261128,
      maxWaves: 6,
      doctrinePolicy: 'fortress',
    });
    expect(report.doctrinesPicked).toHaveLength(1);
    const noneReport = runHeadlessMatch({
      preset: BALANCE_PRESETS[0],
      seed: 20261128,
      maxWaves: 6,
      doctrinePolicy: 'none',
    });
    expect(noneReport.doctrinesPicked).toBeUndefined();
  });

  it('includes all 8 canonical heroes (including main_wayweaver) in ALL_HERO_PRESETS and runs deterministic Wayweaver bot matches', () => {
    const mainHeroIds = ALL_HERO_PRESETS.map((p) => p.heroIds[0]);
    expect(new Set(mainHeroIds).size).toBe(Object.keys(HERO_MAP).length);
    expect(mainHeroIds).toContain('wayweaver');

    const parsed = parseCliArgs(['--presets=main_wayweaver', '--seeds=20261128', '--max-waves=1']);
    expect(parsed.presets.map((p) => p.id)).toEqual(['main_wayweaver']);

    const player = { id: 10, pos: { x: 600, y: 860 } };
    const enemy = { id: 99, pos: { x: 600, y: 740 } };
    const wwQ = buildBotSkillCastCommand(player, enemy, 'Q', HERO_MAP.wayweaver.skills.Q);
    const wwW = buildBotSkillCastCommand(player, enemy, 'W', HERO_MAP.wayweaver.skills.W);
    const wwE = buildBotSkillCastCommand(player, enemy, 'E', HERO_MAP.wayweaver.skills.E);
    const wwR = buildBotSkillCastCommand(player, enemy, 'R', HERO_MAP.wayweaver.skills.R);
    expect(wwQ.targetId).toBeUndefined();
    expect(wwQ.targetPos).toEqual(enemy.pos);
    expect(wwW.targetId).toBeUndefined();
    expect(wwW.targetPos).toEqual(enemy.pos);
    expect(wwE.targetId).toBeUndefined();
    expect(wwE.targetPos).toEqual(enemy.pos);
    expect(wwR.targetId).toBeUndefined();
    expect(wwR.targetPos).toEqual(enemy.pos);

    const runA = runHeadlessMatch({ preset: parsed.presets[0], seed: 20261128, maxWaves: 1 });
    const runB = runHeadlessMatch({ preset: parsed.presets[0], seed: 20261128, maxWaves: 1 });
    expect(runA.digest).toBe(runB.digest);
    expect(runA.presetId).toBe('main_wayweaver');
  });
});
