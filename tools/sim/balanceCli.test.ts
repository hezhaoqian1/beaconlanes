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
  resolveHeroBuildPath,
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

    // Live main_lanternkeeper Wave 1-3 run: preset aligns with heroes.ts recommendedPairing and W cast commands omit both targetId and targetPos
    const lkPreset = ALL_HERO_PRESETS.find((p) => p.id === 'main_lanternkeeper')!;
    expect(lkPreset.heroIds).toEqual([
      'lanternkeeper',
      ...HERO_MAP.lanternkeeper.recommendedPairing.companionHeroIds,
    ]);
    expect(lkPreset.companionLanes).toEqual(
      HERO_MAP.lanternkeeper.recommendedPairing.companionLanes,
    );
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
  }, 35000);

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

  it('supports zero-drift --build-path=<id|index> resolution and buys alternate route items deterministically', () => {
    expect(parseCliArgs([]).buildPath).toBeUndefined();
    expect(parseCliArgs(['--build-path=1']).buildPath).toBe('1');
    expect(parseCliArgs(['--build-path=tidebreaker_fortress']).buildPath).toBe(
      'tidebreaker_fortress',
    );
    expect(parseCliArgs(['--build-path=  ']).buildPath).toBeUndefined();

    // Unit resolution: default / 0 / 1 / exact id / case-insensitive id / fallback
    const defRes = resolveHeroBuildPath('tidebreaker');
    expect(defRes.pathId).toBeUndefined();
    expect(defRes.items).toEqual(HERO_MAP.tidebreaker.recommendedItems);

    const explicitDefault = resolveHeroBuildPath('tidebreaker', 'default');
    expect(explicitDefault.pathId).toBeUndefined();
    expect(explicitDefault.items).toEqual(HERO_MAP.tidebreaker.recommendedItems);

    const idx0 = resolveHeroBuildPath('tidebreaker', '0');
    expect(idx0.pathId).toBe('tidebreaker_push');
    expect(idx0.items).toEqual(HERO_MAP.tidebreaker.recommendedItems);

    const idx1 = resolveHeroBuildPath('tidebreaker', '1');
    expect(idx1.pathId).toBe('tidebreaker_fortress');
    expect(idx1.items[0]).toBe('beacon_horn');

    const byIdUpper = resolveHeroBuildPath('tidebreaker', 'TIDEBREAKER_FORTRESS');
    expect(byIdUpper).toEqual(idx1);

    const wwAlt = resolveHeroBuildPath('wayweaver', 'wayweaver_weaver');
    expect(wwAlt.pathId).toBe('wayweaver_weaver');
    expect(wwAlt.items[0]).toBe('starstep_boots');

    const outOfBounds = resolveHeroBuildPath('tidebreaker', '99');
    expect(outOfBounds.pathId).toBeUndefined();
    expect(outOfBounds.items).toEqual(HERO_MAP.tidebreaker.recommendedItems);

    const unknownId = resolveHeroBuildPath('tidebreaker', 'nonexistent_path');
    expect(unknownId.pathId).toBeUndefined();
    expect(unknownId.items).toEqual(HERO_MAP.tidebreaker.recommendedItems);

    const negIndex = resolveHeroBuildPath('tidebreaker', '-1');
    expect(negIndex.pathId).toBeUndefined();
    expect(negIndex.items).toEqual(HERO_MAP.tidebreaker.recommendedItems);

    expect(resolveHeroBuildPath('unknown_hero', '1')).toEqual({ items: [] });
    expect(resolveHeroBuildPath('toString', '0')).toEqual({ items: [] });

    // End-to-end zero baseline drift: undefined vs '0' produce bit-identical digests
    const tidePreset = BALANCE_PRESETS.find((p) => p.id === 'fortress_sustain')!;
    const boughtDefault: string[] = [];
    const boughtRouteB: string[] = [];
    const origEnqueue = SimWorld.prototype.enqueueCommand;

    let activeBucket: string[] | null = boughtDefault;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      if (cmd.type === 'buy_item' && activeBucket) {
        activeBucket.push(cmd.itemId);
      }
      return origEnqueue.call(this, cmd);
    });

    let runDefault;
    let runIdx0;
    let runIdx1;
    let runById;
    try {
      runDefault = runHeadlessMatch({ preset: tidePreset, seed: 20261128, maxWaves: 4 });
      activeBucket = null;
      runIdx0 = runHeadlessMatch({
        preset: tidePreset,
        seed: 20261128,
        maxWaves: 4,
        buildPath: '0',
      });
      activeBucket = boughtRouteB;
      runIdx1 = runHeadlessMatch({
        preset: tidePreset,
        seed: 20261128,
        maxWaves: 4,
        buildPath: '1',
      });
      activeBucket = null;
      runById = runHeadlessMatch({
        preset: tidePreset,
        seed: 20261128,
        maxWaves: 4,
        buildPath: 'tidebreaker_fortress',
      });
    } finally {
      spy.mockRestore();
    }

    // Zero baseline drift: default (undefined) and index '0' match bit-for-bit
    expect(runDefault.digest).toBe(runIdx0.digest);
    expect(runDefault.buildPathId).toBeUndefined();
    expect(runIdx0.buildPathId).toBe('tidebreaker_push');

    // Route B by index '1' matches Route B by explicit ID bit-for-bit
    expect(runIdx1.digest).toBe(runById.digest);
    expect(runIdx1.buildPathId).toBe('tidebreaker_fortress');
    expect(runById.buildPathId).toBe('tidebreaker_fortress');

    // Route A completes strider_greaves (never beacon_horn); Route B completes beacon_horn (never strider_greaves)
    expect(boughtDefault).toContain('strider_greaves');
    expect(boughtDefault).not.toContain('beacon_horn');
    expect(boughtRouteB).toContain('beacon_horn');
    expect(boughtRouteB).not.toContain('strider_greaves');
    expect(runDefault.digest).not.toBe(runIdx1.digest);

    // Summary formatter shows build tag only when buildPath was explicitly resolved
    const batchRouteB = runBalanceBatch({
      presets: [tidePreset],
      seeds: [20261128],
      maxWaves: 1,
      huntBeasts: false,
      buildPath: '1',
    });
    expect(formatBalanceSummary(batchRouteB)).toContain('build=tidebreaker_fortress');

    const batchDefault = runBalanceBatch({
      presets: [tidePreset],
      seeds: [20261128],
      maxWaves: 1,
      huntBeasts: false,
    });
    expect(formatBalanceSummary(batchDefault)).not.toContain('build=');

    // All 8 canonical heroes in ALL_HERO_PRESETS resolve distinct Route A ('0') & Route B ('1') build paths cleanly
    const seenPathIds = new Set<string>();
    for (const preset of ALL_HERO_PRESETS) {
      const heroId = preset.heroIds[0];
      const routeA = resolveHeroBuildPath(heroId, '0');
      const routeB = resolveHeroBuildPath(heroId, '1');
      expect(routeA.pathId).toBeTruthy();
      expect(routeB.pathId).toBeTruthy();
      expect(routeA.pathId).not.toBe(routeB.pathId);
      expect(routeA.items).toEqual(HERO_MAP[heroId as keyof typeof HERO_MAP].recommendedItems);
      expect(routeB.items.length).toBeGreaterThan(0);
      expect(routeA.items).not.toEqual(routeB.items);
      // Case-insensitive exact ID lookup round-trips identically for Route B
      expect(resolveHeroBuildPath(heroId, routeB.pathId!.toUpperCase())).toEqual(routeB);
      seenPathIds.add(routeA.pathId!);
      seenPathIds.add(routeB.pathId!);
    }
    expect(seenPathIds.size).toBe(ALL_HERO_PRESETS.length * 2);
  }, 35000);

  it('casts nightswallow_w offensively at >=50% HP and retreats away at <35% HP instead of diving into enemies at low HP', () => {
    const enemyNorth = { id: 99, pos: { x: 600, y: 740 } };
    const enemySouth = { id: 100, pos: { x: 600, y: 920 } };
    const nsW = HERO_MAP.nightswallow.skills.W;

    // 1. Unit contract: healthy (>=50% HP) blinks onto target to arm passive/AS/mana refund;
    //    low HP (<35% HP) retreats south away from enemies (never diving into enemy.pos)
    const healthyPlayer = { id: 10, pos: { x: 600, y: 860 }, hp: 440, maxHp: 550 };
    const lowHpPlayer = { id: 10, pos: { x: 600, y: 860 }, hp: 160, maxHp: 550 };

    const engageCmd = buildBotSkillCastCommand(healthyPlayer, enemyNorth, 'W', nsW);
    expect(engageCmd.targetId).toBeUndefined();
    expect(engageCmd.targetPos).toEqual(enemyNorth.pos);

    const retreatFromNorth = buildBotSkillCastCommand(lowHpPlayer, enemyNorth, 'W', nsW);
    expect(retreatFromNorth.targetId).toBeUndefined();
    expect(retreatFromNorth.targetPos!.y).toBeGreaterThan(lowHpPlayer.pos.y + 150);

    const retreatFromSouth = buildBotSkillCastCommand(lowHpPlayer, enemySouth, 'W', nsW);
    expect(retreatFromSouth.targetId).toBeUndefined();
    expect(retreatFromSouth.targetPos!.y).toBeGreaterThan(lowHpPlayer.pos.y + 150);

    // 2. End-to-end Wave 1-4 dual_carry_roam match: reproduces & guards against the old low-HP face-dive bug
    const nsPreset = BALANCE_PRESETS.find((p) => p.id === 'dual_carry_roam')!;
    const wCasts: Array<{
      hpRatio: number;
      playerY: number;
      targetY: number;
    }> = [];
    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      if (cmd.type === 'cast_skill' && cmd.slot === 'W') {
        const v = this.getReadOnlyWorldView();
        const p = v.units.find((u) => u.id === v.playerHeroId);
        if (p && cmd.heroId === p.id && cmd.targetPos) {
          wCasts.push({
            hpRatio: p.hp / Math.max(1, p.maxHp),
            playerY: p.pos.y,
            targetY: cmd.targetPos.y,
          });
        }
      }
      return origEnqueue.call(this, cmd);
    });
    try {
      runHeadlessMatch({ preset: nsPreset, seed: 20261128, maxWaves: 4 });
    } finally {
      spy.mockRestore();
    }

    expect(wCasts.length).toBeGreaterThan(0);
    // Healthy (>=50% HP) engage casts must actually happen (previously 0!)
    expect(wCasts.some((c) => c.hpRatio >= 0.5)).toBe(true);
    // Mid-HP deadzone (35%..50%) must not cast W
    expect(wCasts.every((c) => c.hpRatio < 0.35 || c.hpRatio >= 0.5)).toBe(true);
    // Every low-HP (<35%) W cast must blink south away from the enemy pack (zero face-dives!)
    const lowHpCasts = wCasts.filter((c) => c.hpRatio < 0.35);
    expect(lowHpCasts.length).toBeGreaterThan(0);
    expect(lowHpCasts.every((c) => c.targetY > c.playerY + 100)).toBe(true);
  }, 35000);

  it('prioritizes ironwall_w shield over ironwall_q forward dash at <35% HP and holds unshielded low-HP Q dives', () => {
    const iwPreset = ALL_HERO_PRESETS.find((p) => p.id === 'main_ironwall')!;
    const wCosts = HERO_MAP.ironwall.skills.W.manaCost;
    let healthyQCasts = 0;
    let lowWCasts = 0;
    let lowQBeforeReadyW = 0;
    let lowQUnshielded = 0;

    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      if (cmd.type === 'cast_skill') {
        const v = this.getReadOnlyWorldView();
        const p = v.units.find((u) => u.id === v.playerHeroId);
        if (p && cmd.heroId === p.id) {
          const hpRatio = p.hp / Math.max(1, p.maxHp);
          if (hpRatio < 0.35) {
            if (cmd.slot === 'W') {
              lowWCasts += 1;
            } else if (cmd.slot === 'Q') {
              const wRankIdx = Math.min(
                wCosts.length - 1,
                Math.max(0, (p.skillRanks?.W ?? 1) - 1),
              );
              const wCost = wCosts[wRankIdx] ?? 65;
              if ((p.skillCooldownTicks?.W ?? 0) === 0 && p.mana >= wCost) {
                lowQBeforeReadyW += 1;
              }
              if (p.shield <= 0) {
                lowQUnshielded += 1;
              }
            }
          } else if (cmd.slot === 'Q') {
            healthyQCasts += 1;
          }
        }
      }
      return origEnqueue.call(this, cmd);
    });
    try {
      runHeadlessMatch({ preset: iwPreset, seed: 20261128, maxWaves: 6 });
    } finally {
      spy.mockRestore();
    }

    expect(healthyQCasts).toBeGreaterThan(0);
    expect(lowWCasts).toBeGreaterThan(0);
    expect(lowQBeforeReadyW).toBe(0);
    expect(lowQUnshielded).toBe(0);
  }, 35000);

  it('peels windplume_w strictly southward even against leaked south enemies and fires it immediately during low-HP kiting ahead of Q', () => {
    const wpW = HERO_MAP.windplume.skills.W;
    const player = { id: 10, pos: { x: 600, y: 860 }, hp: 150, maxHp: 570 };
    const enemyNorth = { id: 99, pos: { x: 600, y: 740 } };
    const enemySouth = { id: 100, pos: { x: 600, y: 920 } };

    // 1. Unit contract: south-safe disengage even when enemy leaked south of Windplume
    const peelFromNorth = buildBotSkillCastCommand(player, enemyNorth, 'W', wpW);
    expect(peelFromNorth.targetId).toBeUndefined();
    expect(peelFromNorth.targetPos!.y).toBeGreaterThan(player.pos.y + 120);

    const peelFromSouth = buildBotSkillCastCommand(player, enemySouth, 'W', wpW);
    expect(peelFromSouth.targetId).toBeUndefined();
    expect(peelFromSouth.targetPos!.y).toBeGreaterThan(player.pos.y + 120);

    // 2. E2E Wave 1-12 balanced_lanes match: reproduces & guards against northward W dashes, kite-blocked W, and Q stealing low-HP W
    const wpPreset = BALANCE_PRESETS.find((p) => p.id === 'balanced_lanes')!;
    let lowWCasts = 0;
    let northwardWCasts = 0;
    let lowQBeforeW = 0;
    let kiteBlockedW = 0;
    const wCastTicks = new Set<number>();

    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      const v = this.getReadOnlyWorldView();
      const p = v.units.find((u) => u.id === v.playerHeroId);
      if (p && 'heroId' in cmd && cmd.heroId === p.id) {
        const low = p.hp / Math.max(1, p.maxHp) < 0.35;
        const isCcBlocked = p.statuses.some(
          (s) =>
            (s.kind === 'root' || s.kind === 'stun' || s.kind === 'silence') &&
            s.remainingTicks > 0,
        );
        const wReady = (p.skillCooldownTicks?.W ?? 0) === 0 && p.mana >= 50 && !isCcBlocked;
        if (cmd.type === 'cast_skill' && cmd.slot === 'W') {
          wCastTicks.add(v.tick);
          if (low) lowWCasts += 1;
          if (cmd.targetPos && cmd.targetPos.y <= p.pos.y) {
            northwardWCasts += 1;
          }
        } else if (cmd.type === 'cast_skill' && cmd.slot === 'Q' && low && wReady) {
          lowQBeforeW += 1;
        } else if (
          cmd.type === 'move' &&
          low &&
          cmd.dir.y > 0 &&
          wReady &&
          !wCastTicks.has(v.tick) &&
          v.units.some(
            (u) =>
              u.alive &&
              u.team === 'enemy' &&
              Math.hypot(u.pos.x - p.pos.x, u.pos.y - p.pos.y) < 220,
          )
        ) {
          kiteBlockedW += 1;
        }
      }
      return origEnqueue.call(this, cmd);
    });
    try {
      runHeadlessMatch({ preset: wpPreset, seed: 20261128, maxWaves: 12 });
    } finally {
      spy.mockRestore();
    }

    expect(lowWCasts).toBeGreaterThan(0);
    expect(northwardWCasts).toBe(0);
    expect(lowQBeforeW).toBe(0);
    expect(kiteBlockedW).toBe(0);
  }, 35000);

  it('casts lanternkeeper_r invuln and lanternkeeper_w shield during low-HP kiting instead of deadlocking at <35% HP', () => {
    const lkPreset = ALL_HERO_PRESETS.find((p) => p.id === 'main_lanternkeeper')!;
    const rCosts = HERO_MAP.lanternkeeper.skills.R.manaCost;
    const wCosts = HERO_MAP.lanternkeeper.skills.W.manaCost;
    let lowWCasts = 0;
    let lowRCasts = 0;
    let kiteBlockedR = 0;
    let kiteBlockedW = 0;
    const defensiveCastTicks = new Set<number>();

    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      const v = this.getReadOnlyWorldView();
      const p = v.units.find((u) => u.id === v.playerHeroId);
      if (p && 'heroId' in cmd && cmd.heroId === p.id) {
        const low = p.hp / Math.max(1, p.maxHp) < 0.35;
        const ccLocked = p.statuses.some(
          (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
        );
        const rRank = p.skillRanks?.R ?? 0;
        const rCost = rCosts[Math.min(rCosts.length - 1, Math.max(0, rRank - 1))] ?? 125;
        const wRank = p.skillRanks?.W ?? 1;
        const wCost = wCosts[Math.min(wCosts.length - 1, Math.max(0, wRank - 1))] ?? 76;
        const rReady = rRank > 0 && (p.skillCooldownTicks?.R ?? 0) === 0 && p.mana >= rCost && !ccLocked;
        const wReady = (p.skillCooldownTicks?.W ?? 0) === 0 && p.mana >= wCost && !ccLocked;
        if (cmd.type === 'cast_skill' && (cmd.slot === 'R' || cmd.slot === 'W')) {
          defensiveCastTicks.add(v.tick);
          if (low) {
            if (cmd.slot === 'R') lowRCasts += 1;
            else lowWCasts += 1;
          }
        } else if (
          cmd.type === 'move' &&
          low &&
          cmd.dir.y > 0 &&
          !defensiveCastTicks.has(v.tick) &&
          v.units.some(
            (u) =>
              u.alive &&
              u.team === 'enemy' &&
              Math.hypot(u.pos.x - p.pos.x, u.pos.y - p.pos.y) < 220,
          )
        ) {
          if (rReady) kiteBlockedR += 1;
          else if (wReady) kiteBlockedW += 1;
        }
      }
      return origEnqueue.call(this, cmd);
    });
    try {
      runHeadlessMatch({ preset: lkPreset, seed: 20261128, maxWaves: 10 });
    } finally {
      spy.mockRestore();
    }

    expect(lowWCasts).toBeGreaterThan(0);
    expect(lowRCasts).toBeGreaterThan(0);
    expect(kiteBlockedR).toBe(0);
    expect(kiteBlockedW).toBe(0);
  }, 45000);

  it('holds melee nightswallow back after a low-HP W south retreat instead of charging back north 0.17s later while still <50% HP', () => {
    const nsPreset = BALANCE_PRESETS.find((p) => p.id === 'dual_carry_roam')!;
    let retreatWCasts = 0;
    let lastRetreatTick = -9999;
    let lastRetreatWave = -1;
    let postRetreatNorthCharges = 0;

    const origEnqueue = SimWorld.prototype.enqueueCommand;
    const spy = vi.spyOn(SimWorld.prototype, 'enqueueCommand').mockImplementation(function (
      this: SimWorld,
      cmd: SimCommand,
    ) {
      const v = this.getReadOnlyWorldView();
      const p = v.units.find((u) => u.id === v.playerHeroId);
      if (p && p.alive && 'heroId' in cmd && cmd.heroId === p.id) {
        const hpRatio = p.hp / Math.max(1, p.maxHp);
        if (
          cmd.type === 'cast_skill' &&
          cmd.slot === 'W' &&
          hpRatio < 0.35 &&
          cmd.targetPos &&
          cmd.targetPos.y > p.pos.y + 100
        ) {
          retreatWCasts += 1;
          lastRetreatTick = v.tick;
          lastRetreatWave = v.wave;
        } else if (
          cmd.type === 'move' &&
          v.phase === 'wave' &&
          v.wave === lastRetreatWave &&
          v.tick > lastRetreatTick &&
          v.tick <= lastRetreatTick + 60 &&
          hpRatio < 0.5 &&
          cmd.dir.y < -10
        ) {
          postRetreatNorthCharges += 1;
        }
      }
      return origEnqueue.call(this, cmd);
    });
    try {
      runHeadlessMatch({ preset: nsPreset, seed: 20261128, maxWaves: 6 });
    } finally {
      spy.mockRestore();
    }

    expect(retreatWCasts).toBeGreaterThan(0);
    expect(postRetreatNorthCharges).toBe(0);
  }, 35000);

  it('aligns dual_carry_roam with nightswallow recommended tank pairing and guarantees every hero preset includes a frontline tank', () => {
    const nsPreset = BALANCE_PRESETS.find((p) => p.id === 'dual_carry_roam')!;
    expect(nsPreset.heroIds).toEqual([
      'nightswallow',
      ...HERO_MAP.nightswallow.recommendedPairing.companionHeroIds,
    ]);
    expect(nsPreset.companionLanes).toEqual(
      HERO_MAP.nightswallow.recommendedPairing.companionLanes,
    );
    expect(nsPreset.label).toContain('铁壁');
    expect(nsPreset.label).toContain('星火');

    for (const preset of ALL_HERO_PRESETS) {
      const hasFrontlineTank = preset.heroIds.some(
        (id) => HERO_MAP[id as keyof typeof HERO_MAP]?.role === 'tank',
      );
      expect(hasFrontlineTank, `preset ${preset.id} must include a frontline tank`).toBe(true);
    }
  });
});
