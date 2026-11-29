import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE, type SimWorldView } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { isSpireHexer, SPIRE_HEXER_NAME } from '../lanes/units.ts';
import { createStandardWavePlan } from '../lanes/waves.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { createRng } from './rng.ts';
import {
  SimWorld,
  SPIRE_HEX_AS_SLOW_MULT,
  SPIRE_HEX_CAST_RANGE,
  SPIRE_HEX_CHANNEL_TICKS,
  SPIRE_HEX_DAMAGE_AMP,
  SPIRE_HEX_DEBUFF_TICKS,
  SPIRE_HEX_TETHER_BREAK_RANGE,
} from './world.ts';

function fastForwardToWave(
  world: SimWorld,
  targetWave: number,
  maxSteps = 120000,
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

describe('Phase 3 Rift Spire-Hexer (`夜潮蚀塔使`)', () => {
  it('debuts on Wave 7 primary lane final squad, escalates at Wave 12+, and leaves Waves 1-6 untouched', () => {
    for (const seed of [1001, 20261128, 20261129, 99999]) {
      for (let w = 1; w <= 6; w++) {
        const earlyPlan = createStandardWavePlan(w, createRng(seed), seed % 3);
        const hasAnyHexer = earlyPlan.squads.some((sq) =>
          (['left', 'mid', 'right'] as const).some((lane) =>
            sq[lane].some((e) => e.variant === 'spire_hexer'),
          ),
        );
        expect(hasAnyHexer).toBe(false);
      }

      const w7Plan = createStandardWavePlan(7, createRng(seed), seed % 3);
      const w7PrimaryFinal = w7Plan.squads[w7Plan.squads.length - 1][w7Plan.primaryLane];
      expect(w7PrimaryFinal.some((e) => e.variant === 'spire_hexer')).toBe(true);

      const w12Plan = createStandardWavePlan(12, createRng(seed), seed % 3);
      const w12SecondaryFinal = w12Plan.squads[w12Plan.squads.length - 1][w12Plan.secondaryLane];
      expect(w12SecondaryFinal.some((e) => e.variant === 'spire_hexer')).toBe(true);
    }
  });

  it('channels a 1.5s danger-red siphon beam, inflicts exact -35% tower AS & +25% enemy dmg taken, and never heals allies', () => {
    let hexerId = 0;
    let targetTowerId = 0;
    let sawChannelZone = false;
    let sawHexedZone = false;
    let baselineTowerDmg = 0;
    let hexedTowerDmg = 0;
    let baselineTowerCd = 0;
    let hexedTowerCd = 0;
    let hexerHealedAlly = false;
    let damagedAllyId = 0;
    let damagedAllyHpAfterHit = 0;

    const world = new SimWorld({
      seed: 9701,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 7) {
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
            return;
          }

          // Keep ally heroes away from the test tower so they don't interrupt/kill the Hexer
          for (const u of ctx.world.units) {
            if (u.kind === 'hero' && u.alive) {
              u.pos.x = 600;
              u.pos.y = 1480;
            }
          }

          if (hexerId === 0) {
            // Keep towers healthy while waiting for Wave 7 final squad to spawn
            for (const u of ctx.world.units) {
              if (u.kind === 'tower' && u.alive) {
                u.hp = u.maxHp;
              }
            }
            const found = ctx.world.units.find((u) => u.alive && isSpireHexer(u));
            if (found) {
              const tower = ctx.world.units.find(
                (u) => u.alive && u.kind === 'tower' && u.lane === found.lane,
              );
              if (tower) {
                hexerId = found.id;
                targetTowerId = tower.id;
                // Measure baseline enemy damage & attack cooldown on the un-hexed tower first
                baselineTowerDmg = ctx.applyDamage({
                  sourceId: found.id,
                  targetId: tower.id,
                  amount: 100,
                  damageType: 'physical',
                });
                // Place a wounded enemy neighbor next to Hexer to verify it NEVER runs healer pulse
                const neighbor = ctx.world.units.find(
                  (u) =>
                    u.alive &&
                    u.team === 'enemy' &&
                    u.id !== found.id &&
                    u.minionArchetype === 'melee',
                );
                if (neighbor) {
                  neighbor.pos.x = tower.pos.x + 26;
                  neighbor.pos.y = tower.pos.y - (SPIRE_HEX_CAST_RANGE - 30);
                  neighbor.hp = Math.max(10, neighbor.maxHp * 0.4);
                  damagedAllyId = neighbor.id;
                  damagedAllyHpAfterHit = neighbor.hp;
                }
                // Place Hexer cleanly inside cast range (290px north of tower — outside outer tower's 265px range)
                found.pos.x = tower.pos.x;
                found.pos.y = tower.pos.y - (SPIRE_HEX_CAST_RANGE - 30);
                // Reset tower cooldown and put neighbor in range so the very next shot records exact full baseline CD
                tower.attackCooldownTicks = 0;
                if (neighbor) {
                  neighbor.pos.x = tower.pos.x;
                  neighbor.pos.y = tower.pos.y - 180;
                }
                // Clear other enemy & ally minions near the tower so tower targeting is deterministic
                for (const u of ctx.world.units) {
                  if (
                    u.alive &&
                    u.kind === 'minion' &&
                    u.id !== found.id &&
                    u.id !== damagedAllyId &&
                    u.lane === found.lane
                  ) {
                    u.pos.y = u.team === 'ally' ? 1420 : 140;
                  }
                }
              }
            }
          } else {
            const tower = ctx.getUnit(targetTowerId);
            const hexer = ctx.getUnit(hexerId);
            const neighbor = damagedAllyId > 0 ? ctx.getUnit(damagedAllyId) : undefined;
            if (neighbor && neighbor.alive && neighbor.hp > damagedAllyHpAfterHit + 0.5) {
              hexerHealedAlly = true;
            }
            // Capture exact full un-hexed attack cooldown immediately after the fresh baseline shot
            if (tower && tower.alive && baselineTowerCd === 0 && !sawHexedZone && tower.attackCooldownTicks > 0) {
              baselineTowerCd = tower.attackCooldownTicks + 1;
              if (neighbor && neighbor.alive) {
                neighbor.pos.x = tower.pos.x + 26;
                neighbor.pos.y = tower.pos.y - (SPIRE_HEX_CAST_RANGE - 30);
              }
            }
            if (
              tower &&
              tower.alive &&
              hexer &&
              hexer.alive &&
              sawHexedZone &&
              hexedTowerDmg === 0
            ) {
              hexedTowerDmg = ctx.applyDamage({
                sourceId: hexer.id,
                targetId: tower.id,
                amount: 100,
                damageType: 'physical',
              });
              tower.attackCooldownTicks = 0;
              // Bring Hexer inside tower attack range so tower fires once while hexed
              hexer.pos.x = tower.pos.x;
              hexer.pos.y = tower.pos.y - 180;
            } else if (
              tower &&
              tower.alive &&
              sawHexedZone &&
              hexedTowerDmg > 0 &&
              hexedTowerCd === 0 &&
              tower.attackCooldownTicks > 0
            ) {
              hexedTowerCd = tower.attackCooldownTicks + 1;
            }
          }
        },
      },
    });

    fastForwardToWave(world, 7);
    for (let t = 0; t < 55 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      if (
        hexerId > 0 &&
        v.zones.some(
          (z) => z.label === '蚀塔咏唱' && z.isDangerToPlayer && z.sourceId === hexerId,
        )
      ) {
        sawChannelZone = true;
      }
      if (
        targetTowerId > 0 &&
        v.zones.some(
          (z) =>
            z.label === '塔基蚀弱' &&
            !z.isDangerToPlayer &&
            z.sourceId === targetTowerId &&
            z.remainingTicks <= SPIRE_HEX_DEBUFF_TICKS,
        )
      ) {
        sawHexedZone = true;
      }
      if (sawChannelZone && sawHexedZone && hexedTowerDmg > 0 && hexedTowerCd > 0) {
        break;
      }
    }

    expect(hexerId).toBeGreaterThan(0);
    expect(sawChannelZone).toBe(true);
    expect(sawHexedZone).toBe(true);
    expect(hexerHealedAlly).toBe(false);
    expect(baselineTowerDmg).toBeGreaterThan(0);
    expect(hexedTowerDmg).toBeCloseTo(baselineTowerDmg * SPIRE_HEX_DAMAGE_AMP, 3);
    expect(baselineTowerCd).toBeGreaterThan(0);
    expect(hexedTowerCd).toBeGreaterThan(baselineTowerCd);
    // Exact slowed cooldown ratio check (~1 / 0.65 = 1.538x)
    expect(hexedTowerCd / baselineTowerCd).toBeCloseTo(1 / SPIRE_HEX_AS_SLOW_MULT, 1);
  });

  it('interrupts Spire Hex channel cleanly via silence, kill, or tether displacement without hexing the tower', () => {
    const runInterruptCase = (mode: 'silence' | 'kill' | 'tether_break' | 'tower_dies') => {
      let hexerId = 0;
      let targetTowerId = 0;
      let channelStartedTick = 0;
      let intervened = false;
      let sawInterruptZone = false;
      let sawHexedZone = false;
      let channelClearedImmediately = false;

      const world = new SimWorld({
        seed: mode === 'silence' ? 9702 : mode === 'kill' ? 9703 : mode === 'tether_break' ? 9704 : 9705,
        mode: 'standard_three_lane',
        heroIds: ['nightswallow', 'ironwall', 'starspark'],
        hooks: {
          onHeroTick(ctx, hero) {
            if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
            if (ctx.world.wave < 7) {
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
              return;
            }
            for (const u of ctx.world.units) {
              if (u.kind === 'hero' && u.alive) {
                u.pos.x = 600;
                u.pos.y = 1480;
              }
            }
            if (hexerId === 0) {
              for (const u of ctx.world.units) {
                if (u.kind === 'tower' && u.alive) {
                  u.hp = u.maxHp;
                }
              }
              const found = ctx.world.units.find((u) => u.alive && isSpireHexer(u));
              if (found) {
                const tower = ctx.world.units.find(
                  (u) => u.alive && u.kind === 'tower' && u.lane === found.lane,
                );
                if (tower) {
                  hexerId = found.id;
                  targetTowerId = tower.id;
                  found.pos.x = tower.pos.x;
                  found.pos.y = tower.pos.y - (SPIRE_HEX_CAST_RANGE - 30);
                }
              }
            } else if (channelStartedTick > 0 && !intervened && ctx.world.tick >= channelStartedTick + 10) {
              intervened = true;
              const hexer = ctx.getUnit(hexerId);
              const tower = ctx.getUnit(targetTowerId);
              if (mode === 'silence' && hexer && hexer.alive) {
                ctx.applyStatus(hexer.id, {
                  kind: 'silence',
                  sourceId: hero.id,
                  remainingTicks: 90,
                  magnitude: 1,
                });
              } else if (mode === 'kill' && hexer && hexer.alive) {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: hexer.id,
                  amount: hexer.maxHp + 500,
                  damageType: 'true',
                });
              } else if (mode === 'tether_break' && hexer && hexer.alive) {
                ctx.displaceUnit?.(hexer.id, { x: 0, y: -(SPIRE_HEX_TETHER_BREAK_RANGE + 80) });
              } else if (mode === 'tower_dies' && tower && tower.alive && hexer) {
                ctx.applyDamage({
                  sourceId: hexer.id,
                  targetId: tower.id,
                  amount: tower.maxHp + 500,
                  damageType: 'true',
                });
              }
            }
          },
        },
      });

      fastForwardToWave(world, 7);
      for (let t = 0; t < 55 * SIM_TICK_RATE; t++) {
        world.step();
        const v = world.getReadOnlyWorldView();
        const hasChannelZone = v.zones.some(
          (z) => z.label === '蚀塔咏唱' && z.sourceId === hexerId,
        );
        if (hexerId > 0 && channelStartedTick === 0 && hasChannelZone) {
          channelStartedTick = v.tick;
        }
        if (v.zones.some((z) => z.label === '蚀塔打断')) {
          sawInterruptZone = true;
        }
        if (v.zones.some((z) => z.label === '塔基蚀弱' && z.sourceId === targetTowerId)) {
          sawHexedZone = true;
        }
        if (intervened) {
          if (!hasChannelZone) {
            channelClearedImmediately = true;
          }
          // Step past what would have been channel completion to ensure Tower Hex never lands
          for (let k = 0; k < SPIRE_HEX_CHANNEL_TICKS + 10; k++) {
            world.step();
            const vAfter = world.getReadOnlyWorldView();
            if (vAfter.zones.some((z) => z.label === '蚀塔打断')) {
              sawInterruptZone = true;
            }
            if (vAfter.zones.some((z) => z.label === '塔基蚀弱' && z.sourceId === targetTowerId)) {
              sawHexedZone = true;
            }
          }
          break;
        }
      }

      return { intervened, sawInterruptZone, sawHexedZone, channelClearedImmediately };
    };

    for (const ccMode of ['silence', 'kill', 'tether_break'] as const) {
      const res = runInterruptCase(ccMode);
      expect(res.intervened, ccMode).toBe(true);
      expect(res.channelClearedImmediately, ccMode).toBe(true);
      expect(res.sawInterruptZone, ccMode).toBe(true);
      expect(res.sawHexedZone, ccMode).toBe(false);
    }

    const towerDeadRes = runInterruptCase('tower_dies');
    expect(towerDeadRes.intervened).toBe(true);
    expect(towerDeadRes.channelClearedImmediately).toBe(true);
    expect(towerDeadRes.sawHexedZone).toBe(false);
  });

  it('replays a live Wave 7 Spire-Hexer encounter deterministically with bit-identical world digest', () => {
    const makeW7Hooks = () => makeWaveSkippingHooks(7);

    const worldA = new SimWorld({
      seed: 9707,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeW7Hooks(),
    });
    const v7 = fastForwardToWave(worldA, 7);
    expect(v7.wave).toBe(7);

    let sawHexerAlive = false;
    for (let t = 0; t < 45 * SIM_TICK_RATE; t++) {
      worldA.step();
      if (worldA.getReadOnlyWorldView().units.some((u) => u.alive && u.name === SPIRE_HEXER_NAME)) {
        sawHexerAlive = true;
        // Run 8 more seconds of live combat with the Wave 7 Spire-Hexer advancing toward the tower
        for (let k = 0; k < 8 * SIM_TICK_RATE; k++) {
          worldA.step();
        }
        break;
      }
    }
    expect(sawHexerAlive).toBe(true);

    const viewA = worldA.getWorldView();
    const digestA = computeWorldDigest(viewA);
    const replayRes = runReplay(worldA.getReplayLog(), viewA.tick, makeW7Hooks());
    expect(computeWorldDigest(replayRes.world.getWorldView())).toBe(digestA);
  });
});
