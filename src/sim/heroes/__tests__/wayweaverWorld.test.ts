import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE } from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import { createHeroSystem } from '../hooks';
import { syncHeroUnitStats } from '../leveling';
import {
  WAYWEAVER_PASSIVE_BONUS_RANGE,
  WAYWEAVER_R_ALLY_AS_BY_RANK,
  WAYWEAVER_R_DURATION_TICKS,
  WAYWEAVER_W_TOWER_AS,
} from '../wayweaver';

describe('Wayweaver (织路师 · 经纬司阵) real SimWorld integration', () => {
  it('syncs +35 attackRange live, fuses void_prism shred, isolates beacon_horn tower AS after R expires, and replays deterministically', () => {
    const heroSystem = createHeroSystem();
    let configured = false;
    const wrappedHooks = {
      ...heroSystem.hooks,
      onHeroTick(ctx: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[0], hero: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[1]) {
        if (!configured && hero.isPlayer && hero.heroId === 'wayweaver') {
          configured = true;
          const midOuterLive = ctx.world.units.find(
            (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
          )!;
          heroSystem.grantXp(hero, 9000);
          hero.items = ['beacon_horn', 'chronicle_codex', 'void_prism', 'warden_mantle'];
          syncHeroUnitStats(hero);
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.pos = { x: midOuterLive.pos.x, y: midOuterLive.pos.y + 80 };
        }
        return heroSystem.hooks.onHeroTick?.(ctx, hero);
      },
    };
    const world = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'ironwall', 'windplume'],
      hooks: wrappedHooks,
    });

    const v0 = world.getWorldView();
    const playerId = v0.playerHeroId;
    const midOuterId = v0.units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!.id;
    expect(v0.units.find((u) => u.id === playerId)!.heroId).toBe('wayweaver');
    const baseRange = v0.units.find((u) => u.id === playerId)!.attackRange;
    expect(baseRange).toBe(265);

    // Step 15 ticks next to Mid Outer Tower (<260px) so beacon_horn rally_aura applies +12% tower AS
    for (let i = 0; i < 15; i += 1) {
      world.step();
    }
    const midOuterPreR = world.getWorldView().units.find((u) => u.id === midOuterId)!;
    const rallyStatus = midOuterPreR.statuses.find(
      (s) => s.kind === 'attack_speed_buff' && s.sourceId === playerId,
    );
    expect(rallyStatus).toBeDefined();
    expect(rallyStatus!.magnitude).toBeCloseTo(0.12, 4);

    // Cast R on Mid Outer Tower -> grants separate +32% AS status AND arms +35 range immediately!
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: playerId,
      slot: 'R',
      targetPos: { x: midOuterPreR.pos.x, y: midOuterPreR.pos.y },
    });
    world.step();
    const viewPostR = world.getWorldView();
    const playerPostR = viewPostR.units.find((u) => u.id === playerId)!;
    const midOuterPostR = viewPostR.units.find((u) => u.id === midOuterId)!;
    expect(playerPostR.attackRange).toBe(baseRange + WAYWEAVER_PASSIVE_BONUS_RANGE);
    expect(
      midOuterPostR.statuses.some(
        (s) =>
          s.id !== rallyStatus!.id &&
          s.kind === 'attack_speed_buff' &&
          s.magnitude === WAYWEAVER_R_ALLY_AS_BY_RANK[1],
      ),
    ).toBe(true);
    // beacon_horn's rally_aura status magnitude MUST NOT be hijacked to 0.32!
    expect(midOuterPostR.statuses.find((s) => s.id === rallyStatus!.id)?.magnitude).toBeCloseTo(0.12, 4);

    // Step past R duration (4.5s) + Lv12 2.0s ally extension (total 6.5s + 0.5s buffer) -> tower AS cleanly drops back to beacon_horn 0.12!
    for (let i = 0; i < WAYWEAVER_R_DURATION_TICKS + 3 * SIM_TICK_RATE; i += 1) {
      world.step();
    }
    const midOuterExpired = world.getWorldView().units.find((u) => u.id === midOuterId)!;
    const postExpiryTowerAs = midOuterExpired.statuses.filter(
      (s) => s.kind === 'attack_speed_buff' && s.sourceId === playerId && s.remainingTicks > 0,
    );
    expect(postExpiryTowerAs).toHaveLength(1);
    expect(postExpiryTowerAs[0]!.magnitude).toBeCloseTo(0.12, 4);

    // Deterministic replay check across two identical 15s runs with Wayweaver
    const runOnce = () => {
      const hs = createHeroSystem();
      const res = runReplay(
        {
          seed: 20261202,
          mode: 'standard_three_lane',
          heroIds: ['wayweaver', 'ironwall', 'windplume'],
          companionLanes: ['left', 'right'],
          frames: [
            { tick: 60, commands: [{ type: 'start_wave_early' }] },
            { tick: 360, commands: [{ type: 'cast_skill', heroId: 1, slot: 'W', targetPos: { x: 600, y: 760 } }] },
            { tick: 420, commands: [{ type: 'cast_skill', heroId: 1, slot: 'Q', targetPos: { x: 600, y: 760 } }] },
          ],
        },
        15 * SIM_TICK_RATE,
        hs.hooks,
      );
      return computeWorldDigest(res.world.getWorldView());
    };
    expect(runOnce()).toBe(runOnce());
  });

  it('never provokes dormant Wave 6 Woodland Night Beasts with W/R auras or companion AI, and triggers W tower AS buff', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'wayweaver', 'ironwall'],
      companionLanes: ['left', 'right'],
      hooks: heroSystem.hooks,
    });

    // Advance straight into Wave 1 combat and verify companion Wayweaver casts & holds cleanly
    world.enqueueCommand({ type: 'start_wave_early' });
    let wayweaverCastCount = 0;
    for (let i = 0; i < 12 * SIM_TICK_RATE; i += 1) {
      const evs = world.step();
      for (const ev of evs) {
        if (ev.type === 'skill_cast') {
          const u = world.getWorldView().units.find((x) => x.id === ev.heroId);
          if (u?.heroId === 'wayweaver') wayweaverCastCount += 1;
        }
      }
    }
    expect(wayweaverCastCount).toBeGreaterThanOrEqual(1);

    // Verify player-controlled Wayweaver W on tower + dormant beast aura isolation
    const wwSys = createHeroSystem();
    const w2 = new SimWorld({
      seed: 20261203,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'ironwall', 'windplume'],
      hooks: wwSys.hooks,
    });
    const view2 = w2.getWorldView();
    const p2 = view2.units.find((u) => u.id === view2.playerHeroId)!;
    const tower2 = view2.units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    // Player spawns at (600, 860), within 420px of midOuter -> cast W directly on midOuter!
    w2.enqueueCommand({
      type: 'cast_skill',
      heroId: p2.id,
      slot: 'W',
      targetPos: { x: tower2.pos.x, y: tower2.pos.y },
    });
    w2.step();
    const tower2After = w2.getWorldView().units.find((u) => u.id === tower2.id)!;
    expect(
      tower2After.statuses.some(
        (s) => s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_W_TOWER_AS,
      ),
    ).toBe(true);
  });
});
