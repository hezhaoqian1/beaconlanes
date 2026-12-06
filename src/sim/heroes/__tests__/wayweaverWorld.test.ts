import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import { SIM_TICK_RATE, type UnitState } from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import { createHeroSystem } from '../hooks';
import { getXpToNextLevel, syncHeroUnitStats } from '../leveling';
import {
  WAYWEAVER_PASSIVE_BONUS_RANGE,
  WAYWEAVER_R_ALLY_AS_BY_RANK,
  WAYWEAVER_R_DURATION_TICKS,
  WAYWEAVER_R_SHRED_RATIO_BY_RANK,
  WAYWEAVER_W_TOWER_AS,
} from '../wayweaver';

describe('Wayweaver (织路师 · 经纬司阵) real SimWorld integration', () => {
  it('syncs +35 attackRange live, fuses void_prism shred, isolates beacon_horn tower AS after R expires, and replays deterministically', () => {
    const heroSystem = createHeroSystem();
    let configured = false;
    let testedVoidPrismFusion = false;
    let mrShredStatusCountAfterR = -1;
    let mrShredMagAfterR = -1;
    let mrShredExpectedStrong = -1;

    const wrappedHooks = {
      ...heroSystem.hooks,
      onHeroTick(
        ctx: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[0],
        hero: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[1],
      ) {
        if (!configured && hero.isPlayer && hero.heroId === 'wayweaver') {
          configured = true;
          const midOuterLive = ctx.world.units.find(
            (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
          )!;
          heroSystem.grantXp(hero, 9000);
          hero.items = [...getHeroDefinition('wayweaver').recommendedItems];
          syncHeroUnitStats(hero);
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.pos = { x: midOuterLive.pos.x, y: midOuterLive.pos.y + 80 };
        }
        // Once Wave 1 enemies arrive near mid outer tower, verify live void_prism + R same-source MR shred fusion
        if (
          configured &&
          !testedVoidPrismFusion &&
          hero.isPlayer &&
          hero.heroId === 'wayweaver' &&
          ctx.world.phase === 'wave'
        ) {
          const liveEnemy = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
          );
          if (liveEnemy) {
            const enemyRef = ctx.getUnit(liveEnemy.id);
            if (enemyRef) {
              testedVoidPrismFusion = true;
              enemyRef.maxHp = 5000;
              enemyRef.hp = 5000;
              enemyRef.magicResist = 80;
              enemyRef.pos = { x: hero.pos.x, y: hero.pos.y - 120 };
              // Reset R cooldown cleanly to cast R directly onto the live enemy while equipping void_prism
              hero.mana = hero.maxMana;
              if (hero.skillCooldownTicks) hero.skillCooldownTicks.R = 0;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', { ...enemyRef.pos });
              const mrShreds = enemyRef.statuses.filter(
                (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
              );
              mrShredStatusCountAfterR = mrShreds.length;
              mrShredMagAfterR = mrShreds[0]?.magnitude ?? -1;
              mrShredExpectedStrong = enemyRef.magicResist * WAYWEAVER_R_SHRED_RATIO_BY_RANK[1]!;
            }
          }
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

    // Start Wave 1 and step until live void_prism + R same-source MR shred fusion assertion fires
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !testedVoidPrismFusion; i += 1) {
      world.step();
    }
    expect(testedVoidPrismFusion).toBe(true);
    // Same-source MR shred must fuse into 1 entry holding R's stronger 25% shred (20), NEVER double-stacking or downgrading to void_prism's 15% (12)!
    expect(mrShredStatusCountAfterR).toBe(1);
    expect(mrShredMagAfterR).toBeCloseTo(mrShredExpectedStrong, 4);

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

    // Advance into Wave 6 to verify out-of-leash W/R casts AND in-leash periodic W/R pulses + Lv12 expiry NEVER provoke dormant Woodland Night Beast
    const beastSys = createHeroSystem();
    let placedAtWave6 = false;
    let placedTick = -1;
    let movedCloserAfterCast = false;
    let beastDirSign = -1;
    let beastId = -1;
    let beastMaxHp = 0;
    let beastDamaged = false;
    let beastGotStatus = false;

    const beastWorld = new SimWorld({
      seed: 6608,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'ironwall', 'windplume'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...beastSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 6) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 99999,
                  damageType: 'true',
                });
              }
            }
            return undefined;
          }
          if (
            hero.isPlayer &&
            !placedAtWave6 &&
            ctx.world.wave === 6 &&
            ctx.world.phase === 'wave'
          ) {
            const beast = ctx.world.units.find(
              (u) => u.alive && u.kind === 'beast' && u.team === 'neutral',
            );
            if (beast) {
              placedAtWave6 = true;
              placedTick = ctx.world.tick;
              beastId = beast.id;
              beastMaxHp = beast.maxHp;
              beastDirSign = beast.pos.x > ctx.world.mapWidth * 0.5 ? -1 : 1;
              while ((hero.level ?? 1) < 12) {
                beastSys.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;
              // Park companions safely away from the lair so only Wayweaver's W/R are under test
              for (const u of ctx.world.units) {
                if (u.alive && u.kind === 'hero' && !u.isPlayer) {
                  const compLive = ctx.getUnit(u.id);
                  if (compLive) compLive.pos = { x: 100, y: 1200 };
                }
              }
              // Cast W & R from outside BEAST_LEASH_ATTACKER_RADIUS (370 > 315) aimed 60px from dormant beast
              hero.pos = { x: beast.pos.x + beastDirSign * 370, y: beast.pos.y };
              const aimNearBeast = { x: beast.pos.x + beastDirSign * 60, y: beast.pos.y };
              beastSys.hooks.onHeroSkillCast?.(ctx, hero, 'W', aimNearBeast);
              beastSys.hooks.onHeroSkillCast?.(ctx, hero, 'R', aimNearBeast);
            }
          } else if (
            hero.isPlayer &&
            placedAtWave6 &&
            !movedCloserAfterCast &&
            ctx.world.tick >= placedTick + 1
          ) {
            const beast = ctx.world.units.find((u) => u.id === beastId);
            if (beast) {
              // Step inside leash (180 <= 315, outside 115 lair proximity) so periodic W/R auras, DoT pulses, and Lv12 expiry prove { isPassiveAura: true } skips dormant beast!
              movedCloserAfterCast = true;
              hero.pos = { x: beast.pos.x + beastDirSign * 180, y: beast.pos.y };
            }
          }
          return beastSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let i = 0; i < 35000; i += 1) {
      if (beastWorld.getReadOnlyWorldView().phase === 'prep') {
        beastWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      beastWorld.step();
      if (placedAtWave6) {
        // Step 5.5s (330 ticks) past full W (5s) + R (4.5s + Lv12 expiry) duration to verify all pulses & expiry burst skip dormant beast!
        for (let k = 0; k < Math.round(5.5 * SIM_TICK_RATE); k += 1) {
          beastWorld.step();
          const b = beastWorld.getReadOnlyWorldView().units.find((u) => u.id === beastId);
          if (b) {
            if (b.hp < beastMaxHp) beastDamaged = true;
            if (b.statuses.length > 0) beastGotStatus = true;
          }
        }
        break;
      }
    }
    expect(placedAtWave6).toBe(true);
    expect(movedCloserAfterCast).toBe(true);
    expect(beastDamaged).toBe(false);
    expect(beastGotStatus).toBe(false);

    // Verify player-controlled Wayweaver W on tower grants exact WAYWEAVER_W_TOWER_AS buff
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

  it('[Audit P1-2] preserves Wayweaver +12 mana refund, Tidebreaker mark heal/Q-CD refund, and Nightswallow feather W reset when Lanternkeeper +8% mark amp finishes off the target', () => {
    const applyRealLanternMark = (
      sys: ReturnType<typeof createHeroSystem>,
      ctx: Parameters<NonNullable<typeof sys.hooks.onHeroTick>>[0],
      lk: UnitState,
      enemy: UnitState,
    ) => {
      lk.mana = lk.maxMana;
      lk.pos = { x: enemy.pos.x, y: enemy.pos.y + 100 };
      // Cast W on self -> arms Lanternkeeper afterglow -> next basic attack applies real「守望余辉」+8% mark!
      sys.hooks.onHeroSkillCast?.(ctx, lk, 'W', { ...lk.pos });
      enemy.maxHp = 5000;
      enemy.hp = 5000;
      ctx.applyDamage({
        sourceId: lk.id,
        targetId: enemy.id,
        amount: 10,
        damageType: 'physical',
        sourceKind: 'basic_attack',
      });
    };

    // 1) Wayweaver shuttle hitting a slowed + Lanternkeeper-marked enemy where +8% true amp deals the killing blow
    const wwSys = createHeroSystem();
    let wwTested = false;
    let wwManaBefore = 0;
    let wwManaAfter = 0;
    let wwTargetAliveAfter = true;
    const wwWorld = new SimWorld({
      seed: 20261240,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'lanternkeeper', 'ironwall'],
      hooks: {
        ...wwSys.hooks,
        onHeroTick(ctx, hero) {
          if (!wwTested && hero.isPlayer && hero.heroId === 'wayweaver' && ctx.world.phase === 'wave') {
            const lkSnap = ctx.world.units.find((u) => u.alive && u.heroId === 'lanternkeeper');
            const enemySnap = ctx.world.units.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (lkSnap && enemySnap) {
              const lk = ctx.getUnit(lkSnap.id);
              const enemy = ctx.getUnit(enemySnap.id);
              if (lk && enemy) {
                wwTested = true;
                applyRealLanternMark(wwSys, ctx, lk, enemy);
                hero.attackDamage = 50;
                hero.mana = 200;
                hero.maxMana = 500;
                hero.pos = { x: enemy.pos.x, y: enemy.pos.y + 150 };
                wwSys.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: 100, y: 1600 });
                hero.mana = 200;
                wwManaBefore = hero.mana;
                enemy.armor = 0;
                enemy.magicResist = 0;
                enemy.maxHp = 52;
                enemy.hp = 52;
                enemy.statuses.push({
                  id: 'ww_slow',
                  kind: 'slow',
                  sourceId: hero.id,
                  remainingTicks: 120,
                  magnitude: 0.2,
                });
                // Basic attack deals 50 physical (leaves 2 HP), then Lanternkeeper +8% true amp (4 dmg) kills target!
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: enemy.id,
                  amount: 50,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                wwManaAfter = hero.mana;
                wwTargetAliveAfter = enemy.alive;
              }
            }
          }
          return wwSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    wwWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !wwTested; i += 1) wwWorld.step();
    expect(wwTested).toBe(true);
    expect(wwTargetAliveAfter).toBe(false);
    expect(wwManaAfter - wwManaBefore).toBe(12);

    // 2) Tidebreaker hitting a Tidebreaker-marked + Lanternkeeper-marked enemy where +8% true amp deals the killing blow
    const tbSys = createHeroSystem();
    let tbTested = false;
    let tbHpBefore = 0;
    let tbHpAfter = 0;
    let tbQCdAfter = 999;
    let tbTargetAliveAfter = true;
    const tbWorld = new SimWorld({
      seed: 20261241,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'lanternkeeper', 'ironwall'],
      hooks: {
        ...tbSys.hooks,
        onHeroTick(ctx, hero) {
          if (!tbTested && hero.isPlayer && hero.heroId === 'tidebreaker' && ctx.world.phase === 'wave') {
            const lkSnap = ctx.world.units.find((u) => u.alive && u.heroId === 'lanternkeeper');
            const enemySnap = ctx.world.units.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (lkSnap && enemySnap) {
              const lk = ctx.getUnit(lkSnap.id);
              const enemy = ctx.getUnit(enemySnap.id);
              if (lk && enemy) {
                tbTested = true;
                applyRealLanternMark(tbSys, ctx, lk, enemy);
                hero.hp = Math.round(hero.maxHp * 0.5);
                tbHpBefore = hero.hp;
                if (hero.skillCooldownTicks) hero.skillCooldownTicks.Q = 300;
                enemy.armor = 0;
                enemy.magicResist = 0;
                enemy.maxHp = 52;
                enemy.hp = 52;
                enemy.statuses.push({
                  id: 'tb_mark',
                  kind: 'mark',
                  sourceId: hero.id,
                  remainingTicks: 180,
                  magnitude: 1,
                });
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: enemy.id,
                  amount: 50,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                tbHpAfter = hero.hp;
                tbQCdAfter = hero.skillCooldownTicks?.Q ?? 999;
                tbTargetAliveAfter = enemy.alive;
              }
            }
          }
          return tbSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    tbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !tbTested; i += 1) tbWorld.step();
    expect(tbTested).toBe(true);
    expect(tbTargetAliveAfter).toBe(false);
    expect(tbHpAfter).toBeGreaterThan(tbHpBefore);
    expect(tbQCdAfter).toBeLessThan(300);

    // 3) Nightswallow with featherReady hitting a Lanternkeeper-marked enemy where +8% true amp deals the killing blow
    const nsSys = createHeroSystem();
    let nsTested = false;
    let nsWCdAfter = 999;
    let nsTargetAliveAfter = true;
    const nsWorld = new SimWorld({
      seed: 20261242,
      mode: 'standard_three_lane',
      heroIds: ['nightswallow', 'lanternkeeper', 'ironwall'],
      hooks: {
        ...nsSys.hooks,
        onHeroTick(ctx, hero) {
          if (!nsTested && hero.isPlayer && hero.heroId === 'nightswallow' && ctx.world.phase === 'wave') {
            const lkSnap = ctx.world.units.find((u) => u.alive && u.heroId === 'lanternkeeper');
            const enemySnap = ctx.world.units.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (lkSnap && enemySnap) {
              const lk = ctx.getUnit(lkSnap.id);
              const enemy = ctx.getUnit(enemySnap.id);
              if (lk && enemy) {
                nsTested = true;
                applyRealLanternMark(nsSys, ctx, lk, enemy);
                nsSys.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: 100, y: 1600 });
                if (hero.skillCooldownTicks) hero.skillCooldownTicks.W = 300;
                enemy.armor = 0;
                enemy.magicResist = 900;
                enemy.maxHp = 52;
                enemy.hp = 52;
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: enemy.id,
                  amount: 50,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                nsWCdAfter = hero.skillCooldownTicks?.W ?? 999;
                nsTargetAliveAfter = enemy.alive;
              }
            }
          }
          return nsSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    nsWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !nsTested; i += 1) nsWorld.step();
    expect(nsTested).toBe(true);
    expect(nsTargetAliveAfter).toBe(false);
    expect(nsWCdAfter).toBe(0);
  });

  it('Audit P1-2: Wayweaver Star-Shuttle passive (sourceKind=skill) triggers void_prism 15% MR shred without stacking duplicate shreds', () => {
    const sys = createHeroSystem();
    let testedUncontrolled = false;
    let uncontrolledMrShreds: { magnitude: number; remainingTicks: number }[] = [];
    let testedSlowed = false;
    let slowedMrShreds: { magnitude: number; remainingTicks: number }[] = [];

    const world = new SimWorld({
      seed: 20261243,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'ironwall', 'windplume'],
      hooks: {
        ...sys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && hero.heroId === 'wayweaver' && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!testedUncontrolled && enemies.length >= 2) {
              const target1 = ctx.getUnit(enemies[0]!.id);
              const target2 = ctx.getUnit(enemies[1]!.id);
              if (target1 && target2) {
                testedUncontrolled = true;
                hero.items = ['void_prism'];
                syncHeroUnitStats(hero);
                hero.mana = hero.maxMana;
                hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };

                // 1) Uncontrolled enemy (magicResist=60): arm shuttle via empty-ground Q, hit with basic_attack -> void_prism 15% (=9) MR shred must proc!
                sys.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: 100, y: 1650 });
                target1.statuses = [];
                target1.magicResist = 60;
                target1.maxHp = 800;
                target1.hp = 800;
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: target1.id,
                  amount: 30,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                uncontrolledMrShreds = target1.statuses
                  .filter((s) => s.kind === 'mr_shred')
                  .map((s) => ({ magnitude: s.magnitude, remainingTicks: s.remainingTicks }));

                // 2) Already-slowed enemy (magicResist=60): arm shuttle via empty-ground W, hit -> void_prism 15% (9) and shuttle 10% (6) fuse into single max mr_shred (9), zero double-stacking!
                testedSlowed = true;
                sys.hooks.onHeroSkillCast?.(ctx, hero, 'W', { x: 100, y: 1650 });
                target2.statuses = [
                  { id: 'pre_slow', kind: 'slow', sourceId: 999, remainingTicks: 120, magnitude: 0.25 },
                ];
                target2.magicResist = 60;
                target2.maxHp = 800;
                target2.hp = 800;
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: target2.id,
                  amount: 30,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                slowedMrShreds = target2.statuses
                  .filter((s) => s.kind === 'mr_shred')
                  .map((s) => ({ magnitude: s.magnitude, remainingTicks: s.remainingTicks }));
              }
            }
          }
          return sys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !testedSlowed; i += 1) {
      world.step();
    }

    expect(testedUncontrolled).toBe(true);
    expect(uncontrolledMrShreds).toHaveLength(1);
    expect(uncontrolledMrShreds[0]!.magnitude).toBeCloseTo(9, 4);
    expect(uncontrolledMrShreds[0]!.remainingTicks).toBe(180);

    expect(testedSlowed).toBe(true);
    expect(slowedMrShreds).toHaveLength(1);
    expect(slowedMrShreds[0]!.magnitude).toBeCloseTo(9, 4);
  });
});
