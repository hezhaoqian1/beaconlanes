import { describe, expect, it, vi } from 'vitest';
import { SIM_TICK_RATE, type SimEvent, type SimWorldView, type UnitState } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { WOODLAND_LAIRS } from '../lanes/map.ts';
import { getEffectiveAttackSpeed, getEffectiveMoveSpeed } from './combat.ts';
import {
  BEAST_BUFF_DURATION_TICKS,
  createBeastRuntimeState,
  getBeastForWave,
  pickBeastLair,
  tickSingleBeast,
  type BeastHostContext,
} from './beasts.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

function fastForwardToWave(
  world: SimWorld,
  targetWave: number,
  maxSteps = 90000,
): SimWorldView {
  for (let i = 0; i < maxSteps; i++) {
    const v = world.getReadOnlyWorldView();
    if (v.wave === targetWave && v.phase === 'wave') {
      return v;
    }
    if (v.phase === 'prep') {
      world.enqueueCommand({ type: 'start_wave_early' });
    }
    world.step();
  }
  return world.getReadOnlyWorldView();
}

function makeWaveSkippingHooks(stopAtWave: number) {
  const heroSys = createHeroSystem();
  return {
    ...heroSys.hooks,
    onHeroTick(
      ctx: Parameters<NonNullable<typeof heroSys.hooks.onHeroTick>>[0],
      hero: Parameters<NonNullable<typeof heroSys.hooks.onHeroTick>>[1],
    ) {
      if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < stopAtWave) {
        for (const u of ctx.world.units) {
          if (u.alive && u.team === 'enemy') {
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: u.id,
              amount: 999999,
              damageType: 'true',
            });
          }
        }
        return undefined;
      }
      return heroSys.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

describe('M2.2 Woodland Night Beasts (Waves 6 / 12 / 18)', () => {
  it('spawns Wave 6 / 12 / 18 Beasts in alternating woodland lairs, stays dormant to lanes, and does not block wave clear', () => {
    const def6 = getBeastForWave(6)!;
    const def12 = getBeastForWave(12)!;
    const def18 = getBeastForWave(18)!;
    expect(def6.id).toBe('beast_gloom_stag');
    expect(def12.id).toBe('beast_moss_ursine');
    expect(def18.id).toBe('beast_astral_wyrm');
    expect(getBeastForWave(5)).toBeUndefined();

    const seed = 7606;
    const lair6 = pickBeastLair(seed, 6);
    const lair12 = pickBeastLair(seed, 12);
    expect(lair6.id).not.toBe(lair12.id);

    const world = new SimWorld({
      seed,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeWaveSkippingHooks(6),
    });

    const v6 = fastForwardToWave(world, 6);
    expect(v6.wave).toBe(6);
    const beast6 = v6.units.find((u) => u.kind === 'beast' && u.alive);
    expect(beast6).toBeDefined();
    expect(beast6!.team).toBe('neutral');
    expect(beast6!.lane).toBeNull();
    expect(beast6!.bossId).toBe('beast_gloom_stag');
    expect(beast6!.pos.x).toBeCloseTo(lair6.pos.x, 1);
    expect(beast6!.pos.y).toBeCloseTo(lair6.pos.y, 1);

    // Let Wave 6 run for 8s without player touching the woodland — lane minions, towers & companions must NOT harm dormant Beast!
    for (let t = 0; t < 8 * SIM_TICK_RATE; t++) {
      world.step();
    }
    const afterDormant = world.getReadOnlyWorldView();
    const stillDormant = afterDormant.units.find((u) => u.id === beast6!.id);
    expect(stillDormant?.alive).toBe(true);
    expect(stillDormant?.hp).toBe(stillDormant?.maxHp);

    // Mid-lane ground-click (no explicit targetId) within Windplume's 395px search radius must NOT pull dormant woodland Beast
    const clickX = lair6.pos.x < 600 ? 580 : 620;
    const midGroundClickWorld = new SimWorld({
      seed,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 6) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          hero.pos.x = 600;
          hero.pos.y = 830;
        },
      },
    });
    const clickView = fastForwardToWave(midGroundClickWorld, 6);
    midGroundClickWorld.enqueueCommand({
      type: 'basic_attack',
      heroId: clickView.playerHeroId,
      targetPos: { x: clickX, y: 830 },
    });
    for (let t = 0; t < 2 * SIM_TICK_RATE; t++) {
      midGroundClickWorld.step();
    }
    const beastAfterMisclick = midGroundClickWorld
      .getReadOnlyWorldView()
      .units.find((u) => u.kind === 'beast' && u.alive);
    expect(beastAfterMisclick?.hp).toBe(beastAfterMisclick?.maxHp);

    // Advance straight to Wave 12 while leaving Wave 6 Beast alive — Wave 6 must still clear cleanly,
    // and Wave 12 spawns Moss Ursine replacing the old Beast!
    const world12 = new SimWorld({
      seed,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeWaveSkippingHooks(12),
    });
    const v12 = fastForwardToWave(world12, 12);
    expect(v12.wave).toBe(12);
    const beasts12 = v12.units.filter((u) => u.kind === 'beast' && u.alive);
    expect(beasts12).toHaveLength(1);
    expect(beasts12[0].bossId).toBe('beast_moss_ursine');
    expect(beasts12[0].pos.x).toBeCloseTo(lair12.pos.x, 1);

    const world18 = new SimWorld({
      seed,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeWaveSkippingHooks(18),
    });
    const v18 = fastForwardToWave(world18, 18);
    expect(v18.wave).toBe(18);
    const beast18 = v18.units.find((u) => u.kind === 'beast' && u.alive);
    expect(beast18?.bossId).toBe('beast_astral_wyrm');
  });

  it('engages when provoked, casts danger-red telegraph, and resets & heals cleanly on leash break', () => {
    let engagedPhase = true;
    let sawDangerTelegraph = false;
    let lowestBeastHp = Infinity;
    let healedBackAfterLeash = false;

    const world = new SimWorld({
      seed: 7612,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 6) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          if (!beast) return;
          if (engagedPhase) {
            // Stand 80px from the beast to provoke it and deal chip damage without killing it
            hero.pos.x = beast.pos.x;
            hero.pos.y = beast.pos.y + 80;
            if (beast.hp > beast.maxHp * 0.75) {
              ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 600, damageType: 'true' });
            }
          } else {
            // Retreat far outside leash radius to beacon
            hero.pos.x = 600;
            hero.pos.y = 1540;
          }
        },
      },
    });

    fastForwardToWave(world, 6);
    for (let t = 0; t < 6 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      const beast = v.units.find((u) => u.kind === 'beast' && u.alive);
      if (beast && beast.hp < lowestBeastHp) {
        lowestBeastHp = beast.hp;
      }
      if (v.zones.some((z) => z.isDangerToPlayer && z.label === '星角裂震')) {
        sawDangerTelegraph = true;
        break;
      }
    }
    expect(sawDangerTelegraph).toBe(true);
    expect(lowestBeastHp).toBeLessThan(2000);

    // Now break leash — windup zone clears and Beast returns to lair & regenerates HP
    engagedPhase = false;
    for (let t = 0; t < 6 * SIM_TICK_RATE; t++) {
      world.step();
    }
    const vAfter = world.getReadOnlyWorldView();
    const beastAfter = vAfter.units.find((u) => u.kind === 'beast' && u.alive);
    expect(beastAfter).toBeDefined();
    if (beastAfter && beastAfter.hp > lowestBeastHp + 150) {
      healedBackAfterLeash = true;
    }
    expect(healedBackAfterLeash).toBe(true);
    expect(vAfter.zones.some((z) => z.label === '星角裂震')).toBe(false);
  });

  it('slaying a Beast emits beast_slain, grants 60s teamwide beast_buff (+18% dmg / +22% AS / +22% MS) to heroes & towers, and survives hero respawn', () => {
    let readyToHunt = false;
    let killedBeast = false;
    let preBuffHit = 0;
    let postBuffHit = 0;
    let preBuffAs = 0;
    let preBuffMs = 0;
    let postBuffAs = 0;
    let postBuffMs = 0;
    let towerHasBuff = false;
    let respawnedWithBuff = false;
    let killedPlayerForRespawnCheck = false;
    let sawBeastSlainEvent: SimEvent | null = null;

    const world = new SimWorld({
      seed: 7620,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 6) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          if (!readyToHunt) return;
          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          const anyEnemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
          if (!killedBeast && beast && anyEnemy) {
            preBuffAs = getEffectiveAttackSpeed(hero);
            preBuffMs = getEffectiveMoveSpeed(hero);
            preBuffHit = ctx.applyDamage({
              sourceId: hero.id,
              targetId: anyEnemy.id,
              amount: 100,
              damageType: 'true',
            });
            killedBeast = true;
            // Player hero lands the killing blow on the Wave 6 Beast
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: beast.id,
              amount: beast.maxHp + 500,
              damageType: 'true',
            });
          } else if (killedBeast && postBuffHit === 0 && anyEnemy) {
            postBuffAs = getEffectiveAttackSpeed(hero);
            postBuffMs = getEffectiveMoveSpeed(hero);
            postBuffHit = ctx.applyDamage({
              sourceId: hero.id,
              targetId: anyEnemy.id,
              amount: 100,
              damageType: 'true',
            });
            const livingTower = ctx.world.units.find((u) => u.kind === 'tower' && u.alive);
            towerHasBuff = Boolean(
              livingTower?.statuses.some(
                (s) => s.kind === 'beast_buff' && s.remainingTicks >= BEAST_BUFF_DURATION_TICKS - 10,
              ),
            );
          } else if (postBuffHit > 0 && !killedPlayerForRespawnCheck && hero.alive) {
            killedPlayerForRespawnCheck = true;
            // Defeat player hero to verify respawn inherits remaining beast_buff duration
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: hero.id,
              amount: hero.maxHp + 500,
              damageType: 'true',
            });
          } else if (killedPlayerForRespawnCheck && hero.alive && !respawnedWithBuff) {
            respawnedWithBuff = hero.statuses.some(
              (s) => s.kind === 'beast_buff' && s.remainingTicks > 20 * SIM_TICK_RATE,
            );
          }
        },
      },
    });

    fastForwardToWave(world, 6);
    readyToHunt = true;
    const goldBefore = world.getReadOnlyWorldView().economy.gold;
    for (let t = 0; t < 14 * SIM_TICK_RATE; t++) {
      const evs = world.step();
      for (let i = 0; i < evs.length; i++) {
        if (evs[i].type === 'beast_slain') {
          sawBeastSlainEvent = evs[i];
        }
      }
      if (respawnedWithBuff) break;
    }

    expect(sawBeastSlainEvent).not.toBeNull();
    if (sawBeastSlainEvent && sawBeastSlainEvent.type === 'beast_slain') {
      expect(sawBeastSlainEvent.buffDurationTicks).toBe(BEAST_BUFF_DURATION_TICKS);
    }
    expect(world.getReadOnlyWorldView().economy.gold).toBeGreaterThanOrEqual(goldBefore + 180);
    expect(preBuffHit).toBeCloseTo(100, 1);
    expect(postBuffHit).toBeCloseTo(118, 1); // +18% teamwide damage bonus!
    expect(postBuffAs).toBeGreaterThan(preBuffAs * 1.15);
    expect(postBuffMs).toBeGreaterThan(preBuffMs * 1.15);
    expect(towerHasBuff).toBe(true);
    expect(respawnedWithBuff).toBe(true);
  });

  it('replays a Wave 6 Woodland Night Beast hunt deterministically with identical digest', () => {
    const makeHuntHooks = () => {
      const base = makeWaveSkippingHooks(6);
      return {
        ...base,
        onHeroTick(
          ctx: Parameters<NonNullable<typeof base.onHeroTick>>[0],
          hero: Parameters<NonNullable<typeof base.onHeroTick>>[1],
        ) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave === 6) {
            const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
            if (beast) {
              const dx = beast.pos.x - hero.pos.x;
              const dy = beast.pos.y - hero.pos.y;
              const d = Math.hypot(dx, dy);
              if (d > 140) {
                return [{ type: 'move' as const, heroId: hero.id, dir: { x: dx, y: dy } }];
              }
              return [
                { type: 'move' as const, heroId: hero.id, dir: { x: 0, y: 0 } },
                { type: 'basic_attack' as const, heroId: hero.id, targetId: beast.id },
              ];
            }
          }
          return base.onHeroTick(ctx, hero);
        },
      };
    };

    const worldA = new SimWorld({
      seed: 8606,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeHuntHooks(),
    });
    const v6 = fastForwardToWave(worldA, 6);
    expect(v6.wave).toBe(6);
    expect(v6.units.some((u) => u.kind === 'beast' && u.alive)).toBe(true);

    let sawBeastTelegraph = false;
    for (let t = 0; t < 12 * SIM_TICK_RATE; t++) {
      worldA.step();
      if (worldA.getReadOnlyWorldView().zones.some((z) => z.isDangerToPlayer && z.label === '星角裂震')) {
        sawBeastTelegraph = true;
      }
    }
    expect(sawBeastTelegraph).toBe(true);

    const viewA = worldA.getWorldView();
    const digestA = computeWorldDigest(viewA);
    const replayRes = runReplay(worldA.getReplayLog(), viewA.tick, makeHuntHooks());
    expect(computeWorldDigest(replayRes.world.getWorldView())).toBe(digestA);
  });

  it('[Audit9 P2-1] honors dormant taunt within 200..315px without damage credit (no per-tick engaged oscillation) while still rejecting >315px taunt', () => {
    const lair = WOODLAND_LAIRS[0];
    const state = createBeastRuntimeState('beast_gloom_stag', lair);
    const beast: UnitState = {
      id: 9001,
      kind: 'beast',
      team: 'neutral',
      lane: null,
      flying: false,
      accentColor: 0x3de09a,
      name: '幽林星鹿',
      bossId: 'beast_gloom_stag',
      pos: { x: lair.pos.x, y: lair.pos.y },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 26,
      hp: 2400,
      maxHp: 2400,
      mana: 0,
      maxMana: 0,
      shield: 0,
      attackDamage: 70,
      abilityPower: 0,
      armor: 20,
      magicResist: 20,
      moveSpeed: 160,
      attackSpeed: 0.9,
      attackRange: 62,
      attackCooldownTicks: 0,
      alive: true,
      statuses: [
        {
          id: 'taunt_repro',
          kind: 'taunt',
          sourceId: 101,
          remainingTicks: 120,
          magnitude: 1,
        },
      ],
    };
    const taunter: UnitState = {
      ...beast,
      id: 101,
      kind: 'hero',
      team: 'ally',
      heroId: 'ironwall',
      name: '铁壁',
      bossId: undefined,
      isPlayer: true,
      pos: { x: lair.pos.x + 250, y: lair.pos.y }, // 200 < 250 <= 315
      radius: 18,
      statuses: [],
    };
    const cancelWindupZones = vi.fn();
    let tick = 100;
    const host: BeastHostContext = {
      get tick() {
        return tick;
      },
      units: [beast, taunter],
      getUnit: (id) => (id === beast.id ? beast : id === taunter.id ? taunter : undefined),
      getAllyHeroesInRadius: () => [],
      hasRecentHeroDamageCredit: () => false, // Pure taunt without recent damage credit
      applyDamage: () => 0,
      applyStatus: () => {},
      displaceUnit: () => {},
      spawnZone: () => 1,
      cancelWindupZones,
      spawnBeastProjectile: () => {},
      clampPos: (p) => p,
    };

    for (let i = 0; i < 10; i++) {
      tick += 1;
      tickSingleBeast(beast, state, host);
    }

    expect(state.engaged).toBe(true);
    expect(state.returning).toBe(false);
    expect(cancelWindupZones).toHaveBeenCalledTimes(0);
    expect(beast.pos.x).toBeGreaterThan(lair.pos.x + 15);

    // Moving taunter beyond BEAST_LEASH_ATTACKER_RADIUS (315px) must disengage cleanly
    taunter.pos.x = lair.pos.x + 340;
    tick += 1;
    tickSingleBeast(beast, state, host);
    expect(state.engaged).toBe(false);
    expect(cancelWindupZones).toHaveBeenCalledTimes(1);
  });
});
