import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE, type HeroModuleHooks, type UnitState } from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import { createHeroSystem, getXpToNextLevel } from '../index';

function withStartLevel(
  heroSystem: ReturnType<typeof createHeroSystem>,
  targetLevel: number,
): HeroModuleHooks {
  let applied = false;
  return {
    ...heroSystem.hooks,
    onHeroTick(ctx, hero: UnitState) {
      if (!applied && hero.isPlayer && targetLevel > 1) {
        let totalXp = 0;
        for (let lv = hero.level ?? 1; lv < targetLevel; lv += 1) {
          totalXp += getXpToNextLevel(lv);
        }
        heroSystem.grantXp(hero, totalXp, ctx);
        hero.hp = hero.maxHp;
        hero.mana = hero.maxMana;
        applied = true;
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

function advanceUntilEnemyWithin(
  world: SimWorld,
  heroId: number,
  maxDist: number,
  maxTicks = 6 * SIM_TICK_RATE,
): { x: number; y: number } | null {
  world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });
  for (let i = 0; i < maxTicks; i += 1) {
    world.step();
    const view = world.getWorldView();
    const hero = view.units.find((u) => u.id === heroId);
    const enemies = view.units.filter((u) => u.alive && u.team === 'enemy');
    const close = hero
      ? enemies.find((e) => Math.hypot(e.pos.x - hero.pos.x, e.pos.y - hero.pos.y) <= maxDist)
      : undefined;
    if (close) {
      world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
      world.step();
      return { ...close.pos };
    }
  }
  return null;
}

describe('Windplume real SimWorld battle integration', () => {
  it('spawns Windplume and executes basic-attack onHeroDamageDealt, Q, F(W), E, and deterministic replay', () => {
    const heroSystem = createHeroSystem();
    const hooks = withStartLevel(heroSystem, 2); // Lv2 unlocks Q, W(F), E
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks,
    });

    const initialView = world.getWorldView();
    const heroId = initialView.playerHeroId;
    const hero0 = initialView.units.find((u) => u.id === heroId);
    expect(hero0?.heroId).toBe('windplume');
    expect(hero0?.silhouette).toBe('bow');
    expect(hero0?.name).toBe('风翎');

    world.enqueueCommand({ type: 'start_wave_early' });
    const enemyPos = advanceUntilEnemyWithin(world, heroId, 280);
    expect(enemyPos).not.toBeNull();

    // 1) Cast E (猎风印羽) and fire real basic attacks BEFORE Q so windStacks MUST come from onHeroDamageDealt
    expect(heroSystem.getWindplumeSnapshot(heroId).windStacks).toBe(0);
    expect(heroSystem.getWindplumeSnapshot(heroId).shotsUntilPiercing).toBe(4);
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E' });
    world.enqueueCommand({ type: 'basic_attack', heroId, targetPos: enemyPos! });

    let eCastSeen = false;
    let damageEventCount = 0;
    for (let i = 0; i < 2 * SIM_TICK_RATE; i += 1) {
      const evs = world.step();
      if (evs.some((e) => e.type === 'skill_cast' && e.slot === 'E')) {
        eCastSeen = true;
      }
      damageEventCount += evs.filter(
        (e) => e.type === 'damage' && e.sourceId === heroId,
      ).length;
    }
    expect(eCastSeen).toBe(true);
    expect(heroSystem.getWindplumeSnapshot(heroId).eBuffRemainingSeconds).toBeGreaterThan(3);
    // Basic attacks hit via SimWorld bolts -> triggered onHeroDamageDealt -> advanced windStacks & shot counter + E bonus hits
    expect(heroSystem.getWindplumeSnapshot(heroId).windStacks).toBeGreaterThanOrEqual(1);
    expect(heroSystem.getWindplumeSnapshot(heroId).shotsUntilPiercing).toBeLessThan(4);
    expect(damageEventCount).toBeGreaterThanOrEqual(2);

    // 2) Cast Q (疾羽齐射)
    const freshEnemyPos = advanceUntilEnemyWithin(world, heroId, 340, 2 * SIM_TICK_RATE) ?? enemyPos!;
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: freshEnemyPos });
    const qEvents = world.step();
    expect(qEvents.some((e) => e.type === 'skill_cast' && e.slot === 'Q')).toBe(true);

    // 3) Cast F(W) (回风踏步) using SimWorld.displaceUnit + ZoneEffectState.slowMagnitude
    const beforeW = world.getWorldView().units.find((u) => u.id === heroId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'W',
      targetPos: { x: beforeW.pos.x, y: beforeW.pos.y + 300 },
    });
    const wEvents = world.step();
    const afterW = world.getWorldView();
    const heroAfterW = afterW.units.find((u) => u.id === heroId)!;
    expect(wEvents.some((e) => e.type === 'skill_cast' && e.slot === 'W')).toBe(true);
    expect(heroAfterW.pos.y).toBeGreaterThan(beforeW.pos.y + 180);
    const cycloneZone = afterW.zones.find((z) => z.label === '回风气旋');
    expect(cycloneZone?.slowMagnitude).toBeCloseTo(0.35, 5);

    // 4) Full-world deterministic replay parity check via computeWorldDigest
    const replayLog = world.getReplayLog();
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      replayLog,
      world.getWorldView().tick,
      withStartLevel(replaySystem, 2),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(world.getWorldView()),
    );
    expect(replaySystem.getWindplumeSnapshot(heroId)).toEqual(
      heroSystem.getWindplumeSnapshot(heroId),
    );
  });

  it('casts Lv12 R (长风贯岳) in SimWorld with non-stacking +25% tailwind haste corridor', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks: withStartLevel(heroSystem, 12),
    });

    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'start_wave_early' });
    const enemyPos = advanceUntilEnemyWithin(world, heroId, 520);
    expect(enemyPos).not.toBeNull();

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R', targetPos: enemyPos! });
    const rEvents = world.step();
    expect(rEvents.some((e) => e.type === 'skill_cast' && e.slot === 'R')).toBe(true);
    expect(rEvents.some((e) => e.type === 'damage' && e.sourceId === heroId)).toBe(true);
    expect(heroSystem.getWindplumeSnapshot(heroId).activeTailwinds).toBe(1);

    // Step 1.5s across multiple tailwind refresh pulses: Windplume standing in her own tailwind
    // must keep exactly ONE +25% haste status (never stacking additively to +50%/+75%)
    for (let i = 0; i < 90; i += 1) {
      world.step();
    }
    const heroView = world.getWorldView().units.find((u) => u.id === heroId)!;
    const hasteStatuses = heroView.statuses.filter((s) => s.kind === 'haste');
    expect(hasteStatuses).toHaveLength(1);
    expect(hasteStatuses[0]?.magnitude).toBeCloseTo(0.25, 5);
  });

  it('[R4-CROSS-1] blocks Q/R windStacks on out-of-leash (>345px) dormant beast and blocks W windStacks/slow/knockback on zero-damage invulnerable enemy', () => {
    const heroSystem = createHeroSystem();
    let beastTested = false;
    let beastId = -1;
    let beastMaxHp = 0;
    let stacksAfterQ = -1;
    let stacksAfterR = -1;

    const beastWorld = new SimWorld({
      seed: 6641,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 6) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            return undefined;
          }
          if (hero.isPlayer && ctx.world.wave === 6 && ctx.world.phase === 'wave' && !beastTested) {
            const beast = ctx.world.units.find(
              (u) => u.alive && u.kind === 'beast' && u.team === 'neutral',
            );
            if (!beast) return heroSystem.hooks.onHeroTick?.(ctx, hero);
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              } else if (u.alive && u.kind === 'hero' && !u.isPlayer) {
                const liveComp = ctx.getUnit(u.id);
                if (liveComp) liveComp.pos = { x: 100, y: 1200 };
              }
            }
            while ((hero.level ?? 1) < 6) {
              heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
            }
            beastId = beast.id;
            beastMaxHp = beast.maxHp;
            const dirSign = beast.pos.x > ctx.world.mapWidth * 0.5 ? -1 : 1;
            // Stand 365px from dormant beast (> 345px beast leash, inside Q 380px & R 860px!)
            hero.pos = { x: beast.pos.x + dirSign * 365, y: beast.pos.y };
            hero.mana = hero.maxMana;
            heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: beast.pos.x, y: beast.pos.y });
            stacksAfterQ = heroSystem.getWindplumeSnapshot(hero.id).windStacks;

            hero.mana = hero.maxMana;
            heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', { x: beast.pos.x, y: beast.pos.y });
            stacksAfterR = heroSystem.getWindplumeSnapshot(hero.id).windStacks;
            beastTested = true;
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let t = 0; t < 35000; t += 1) {
      const v = beastWorld.getReadOnlyWorldView();
      if (v.phase === 'prep') beastWorld.enqueueCommand({ type: 'start_wave_early' });
      beastWorld.step();
      if (beastTested) break;
    }

    expect(beastTested).toBe(true);
    const liveBeast = beastWorld.getWorldView().units.find((u) => u.id === beastId)!;
    expect(liveBeast.hp).toBe(beastMaxHp);
    expect(liveBeast.statuses.filter((s) => s.kind === 'slow')).toHaveLength(0);
    expect(stacksAfterQ).toBe(0);
    expect(stacksAfterR).toBe(0);

    // W next to an invulnerable enemy must not grant windStacks, slow, or knockback
    const wSystem = createHeroSystem();
    let wTested = false;
    let stacksAfterW = -1;
    let invulnPosBefore = { x: 0, y: 0 };
    let invulnPosAfter = { x: 0, y: 0 };
    let invulnSlowsAfterW = -1;

    const wWorld = new SimWorld({
      seed: 6642,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks: {
        ...wSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !wTested) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length >= 1) {
              const inv = ctx.getUnit(enemies[0]!.id)!;
              for (const u of enemies.slice(1)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
              inv.pos = { x: hero.pos.x, y: hero.pos.y - 60 };
              ctx.applyStatus(inv.id, {
                kind: 'invulnerable',
                sourceId: inv.id,
                remainingTicks: 180,
                magnitude: 1,
              });
              invulnPosBefore = { x: inv.pos.x, y: inv.pos.y };
              hero.mana = hero.maxMana;
              wSystem.hooks.onHeroSkillCast?.(ctx, hero, 'W', { x: hero.pos.x, y: hero.pos.y + 240 });
              stacksAfterW = wSystem.getWindplumeSnapshot(hero.id).windStacks;
              invulnPosAfter = { x: inv.pos.x, y: inv.pos.y };
              invulnSlowsAfterW = inv.statuses.filter((s) => s.kind === 'slow').length;
              wTested = true;
            }
          }
          return wSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    wWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !wTested; i += 1) {
      wWorld.step();
    }

    expect(wTested).toBe(true);
    expect(stacksAfterW).toBe(0);
    expect(invulnSlowsAfterW).toBe(0);
    expect(invulnPosAfter.x).toBeCloseTo(invulnPosBefore.x, 3);
    expect(invulnPosAfter.y).toBeCloseTo(invulnPosBefore.y, 3);
  });
});
