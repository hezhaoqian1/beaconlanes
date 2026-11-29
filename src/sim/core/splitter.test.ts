import { describe, expect, it } from 'vitest';
import { getEliteAffixDefinition } from '../../data/enemies.ts';
import { SIM_TICK_RATE, type SimWorldView } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { createStandardWavePlan } from '../lanes/waves.ts';
import { createRng } from './rng.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

function fastForwardToWave(
  world: SimWorld,
  targetWave: number,
  maxSteps = 80000,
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

describe('Phase 2 Splitting Enemy (Splitter Elite & Night-Tide Splitlings)', () => {
  it('guarantees a Splitter Elite debut on Wave 4 primary lane final squad across seeds', () => {
    for (const seed of [1001, 20261128, 20261129, 99999]) {
      const plan = createStandardWavePlan(4, createRng(seed), seed % 3);
      const finalSquad = plan.squads[plan.squads.length - 1][plan.primaryLane];
      expect(
        finalSquad.some((e) => e.archetype === 'elite' && e.eliteAffix === 'splitter'),
      ).toBe(true);
    }
  });

  it('cleaves into splitCount agile hasted splitlings with cleavage burst on death and never recursively splits', () => {
    const expectedSplitCount = getEliteAffixDefinition('splitter').splitCount ?? 2;
    let killedSplitter = false;
    let splitterLane: string | null = null;
    let sawCleavageZone = false;
    let spawnedSplitlingIds: number[] = [];
    let splitlingsHadHaste = false;
    let killedSplitlings = false;

    const world = new SimWorld({
      seed: 7404,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 4) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          if (!killedSplitter) {
            const splitter = ctx.world.units.find(
              (u) => u.alive && u.minionArchetype === 'elite' && u.eliteAffix === 'splitter',
            );
            if (splitter) {
              killedSplitter = true;
              splitterLane = splitter.lane;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: splitter.id,
                amount: splitter.maxHp + 500,
                damageType: 'true',
              });
            }
          } else if (spawnedSplitlingIds.length === 0) {
            const splitlings = ctx.world.units.filter(
              (u) => u.alive && u.name === '夜潮分裂体',
            );
            if (splitlings.length > 0) {
              spawnedSplitlingIds = splitlings.map((u) => u.id);
              splitlingsHadHaste = splitlings.every(
                (u) =>
                  u.lane === splitterLane &&
                  u.statuses.some((s) => s.kind === 'haste' && s.remainingTicks >= 60),
              );
            }
          } else if (!killedSplitlings) {
            killedSplitlings = true;
            for (const id of spawnedSplitlingIds) {
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: id,
                amount: 99999,
                damageType: 'true',
              });
            }
          }
        },
      },
    });

    fastForwardToWave(world, 4);
    for (let t = 0; t < 35 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      if (v.zones.some((z) => z.label === '夜隙裂解' && !z.isDangerToPlayer)) {
        sawCleavageZone = true;
      }
      if (killedSplitlings) {
        // Step 2 more ticks to confirm zero recursive splitlings appear
        world.step();
        world.step();
        break;
      }
    }

    expect(killedSplitter).toBe(true);
    expect(sawCleavageZone).toBe(true);
    expect(spawnedSplitlingIds).toHaveLength(expectedSplitCount);
    expect(splitlingsHadHaste).toBe(true);
    const remainingSplitlings = world
      .getReadOnlyWorldView()
      .units.filter((u) => u.alive && u.name === '夜潮分裂体');
    expect(remainingSplitlings).toHaveLength(0);
  });

  it('suppresses splitting when a Splitter Elite is slain while silenced', () => {
    let silencedAndKilled = false;
    let sawInterruptZone = false;
    let sawAnySplitling = false;

    const world = new SimWorld({
      seed: 7405,
      mode: 'standard_three_lane',
      heroIds: ['nightswallow', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 4) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          if (!silencedAndKilled) {
            const splitter = ctx.world.units.find(
              (u) => u.alive && u.minionArchetype === 'elite' && u.eliteAffix === 'splitter',
            );
            if (splitter) {
              silencedAndKilled = true;
              ctx.applyStatus(splitter.id, {
                kind: 'silence',
                sourceId: hero.id,
                remainingTicks: 90,
                magnitude: 1,
              });
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: splitter.id,
                amount: splitter.maxHp + 500,
                damageType: 'true',
              });
            }
          }
        },
      },
    });

    fastForwardToWave(world, 4);
    for (let t = 0; t < 35 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      if (v.zones.some((z) => z.label === '裂解打断')) {
        sawInterruptZone = true;
      }
      if (v.units.some((u) => u.name === '夜潮分裂体')) {
        sawAnySplitling = true;
      }
      if (silencedAndKilled && sawInterruptZone) {
        world.step();
        world.step();
        break;
      }
    }

    expect(silencedAndKilled).toBe(true);
    expect(sawInterruptZone).toBe(true);
    expect(sawAnySplitling).toBe(false);
  });

  it('replays a Wave 4 Splitter Elite cleavage encounter deterministically with identical digest', () => {
    const makeW4Hooks = () => {
      const base = makeWaveSkippingHooks(4);
      let cleaved = false;
      return {
        ...base,
        onHeroTick(
          ctx: Parameters<NonNullable<typeof base.onHeroTick>>[0],
          hero: Parameters<NonNullable<typeof base.onHeroTick>>[1],
        ) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave === 4 && !cleaved) {
            const splitter = ctx.world.units.find(
              (u) => u.alive && u.minionArchetype === 'elite' && u.eliteAffix === 'splitter' && u.pos.y >= 340,
            );
            if (splitter) {
              cleaved = true;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: splitter.id,
                amount: splitter.maxHp + 500,
                damageType: 'true',
              });
            }
          }
          return base.onHeroTick(ctx, hero);
        },
      };
    };

    const worldA = new SimWorld({
      seed: 8404,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeW4Hooks(),
    });
    const v4 = fastForwardToWave(worldA, 4);
    expect(v4.wave).toBe(4);

    let sawSplitlings = false;
    for (let t = 0; t < 35 * SIM_TICK_RATE; t++) {
      worldA.step();
      if (worldA.getReadOnlyWorldView().units.some((u) => u.alive && u.name === '夜潮分裂体')) {
        sawSplitlings = true;
        // Run 2 more seconds with live hasted splitlings advancing
        for (let k = 0; k < 2 * SIM_TICK_RATE; k++) {
          worldA.step();
        }
        break;
      }
    }
    expect(sawSplitlings).toBe(true);

    const viewA = worldA.getWorldView();
    const digestA = computeWorldDigest(viewA);
    const replayRes = runReplay(worldA.getReplayLog(), viewA.tick, makeW4Hooks());
    expect(computeWorldDigest(replayRes.world.getWorldView())).toBe(digestA);
  });
});
