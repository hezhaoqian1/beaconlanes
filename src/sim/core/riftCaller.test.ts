import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE, type SimWorldView } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { isRiftCaller, isRiftWisp, RIFT_CALLER_NAME } from '../lanes/units.ts';
import { createStandardWavePlan } from '../lanes/waves.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { createRng } from './rng.ts';
import {
  RIFT_CALLER_CHANNEL_TICKS,
  RIFT_CALLER_COOLDOWN_TICKS,
  RIFT_CALLER_ENGAGE_MIN_Y,
  RIFT_CALLER_MAX_ACTIVE_SUMMONS,
  RIFT_CALLER_SUMMON_COUNT,
  SimWorld,
} from './world.ts';

function fastForwardToWave(
  world: SimWorld,
  targetWave: number,
  maxSteps = 150000,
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

describe('Phase 3b Summoner — Rift Caller (`夜隙唤潮者`) & Rift Wisps (`夜隙幼影`)', () => {
  it('debuts on Wave 8 primary opening squad, appears on even waves W8-W20 primary lane only, and leaves Waves 1-7 untouched', () => {
    for (const seed of [1001, 20261128, 20261129, 99999]) {
      for (let w = 1; w <= 7; w++) {
        const earlyPlan = createStandardWavePlan(w, createRng(seed), seed % 3);
        const hasAnyCaller = earlyPlan.squads.some((sq) =>
          (['left', 'mid', 'right'] as const).some((lane) =>
            sq[lane].some((e) => e.variant === 'rift_caller'),
          ),
        );
        expect(hasAnyCaller).toBe(false);
      }

      for (const evenWave of [8, 10, 12, 14, 16, 18, 20]) {
        const plan = createStandardWavePlan(evenWave, createRng(seed), seed % 3);
        expect(plan.squads[0][plan.primaryLane].some((e) => e.variant === 'rift_caller')).toBe(
          true,
        );
        expect(plan.squads[0][plan.secondaryLane].some((e) => e.variant === 'rift_caller')).toBe(
          false,
        );
      }

      for (const oddWave of [9, 11, 15, 19]) {
        const plan = createStandardWavePlan(oddWave, createRng(seed), seed % 3);
        const hasAnyCaller = plan.squads.some((sq) =>
          (['left', 'mid', 'right'] as const).some((lane) =>
            sq[lane].some((e) => e.variant === 'rift_caller'),
          ),
        );
        expect(hasAnyCaller).toBe(false);
      }
    }
  });

  it('channels a 1.2s danger-red portal, summons zero-bounty wisps up to cap 2, resumes when wisps die, and never heals allies', () => {
    let callerId = 0;
    let callerLane: string | null = null;
    let damagedAllyId = 0;
    let damagedAllyBaselineHp = 0;
    let callerHealedAlly = false;
    let sawPortalZone = false;
    let sawBurstZone = false;
    let maxWispsSeen = 0;
    let reachedCapTick = 0;
    let exceededCap = false;
    let channeledWhileAtCap = false;
    let killedTwoWisps = false;
    let goldBeforeWispKills = 0;
    let goldAfterWispKills = 0;
    let resumedAfterWispDeath = false;
    let allWispsZeroBounty = true;

    const world = new SimWorld({
      seed: 9801,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 8) {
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

          // Park ally heroes & keep towers safe so the Caller can complete multiple summon cycles deterministically
          for (const u of ctx.world.units) {
            if (u.kind === 'hero' && u.alive) {
              u.pos.x = 600;
              u.pos.y = 1480;
            } else if (u.kind === 'tower' && u.alive) {
              u.hp = u.maxHp;
            }
          }

          if (callerId === 0) {
            const found = ctx.world.units.find((u) => u.alive && isRiftCaller(u));
            if (found) {
              callerId = found.id;
              callerLane = found.lane;
              // Move Caller past engage threshold (y >= 300) into open northern lane away from outer tower fire
              found.pos.x = 600;
              found.pos.y = RIFT_CALLER_ENGAGE_MIN_Y + 40;
              const neighbor = ctx.world.units.find(
                (u) => u.alive && u.team === 'enemy' && u.id !== found.id && u.minionArchetype === 'melee',
              );
              if (neighbor) {
                neighbor.pos.x = 626;
                neighbor.pos.y = RIFT_CALLER_ENGAGE_MIN_Y + 40;
                neighbor.hp = Math.max(10, neighbor.maxHp * 0.4);
                damagedAllyId = neighbor.id;
                damagedAllyBaselineHp = neighbor.hp;
              }
              // Move ally minions away so wisps survive to test live cap cleanly
              for (const u of ctx.world.units) {
                if (u.alive && u.kind === 'minion' && u.team === 'ally') {
                  u.pos.y = 1440;
                }
              }
            }
          } else {
            const caller = ctx.getUnit(callerId);
            if (caller && caller.alive) {
              caller.hp = caller.maxHp;
              // Keep Caller safely north of outer tower range so it stays alive across cap verification
              if (caller.pos.y > 460) {
                caller.pos.y = 360;
              }
            }
            // Keep wounded neighbor beside Caller without letting real healer priests obscure the check
            const neighbor = damagedAllyId > 0 ? ctx.getUnit(damagedAllyId) : undefined;
            if (neighbor && neighbor.alive && caller && caller.alive) {
              neighbor.pos.x = caller.pos.x + 26;
              neighbor.pos.y = caller.pos.y;
              neighbor.hp = Math.min(neighbor.hp, damagedAllyBaselineHp);
            }
            // Keep wisps safely north of towers so cap holds cleanly until we explicitly cull 2
            const liveWisps = ctx.world.units.filter((u) => u.alive && isRiftWisp(u));
            for (const w of liveWisps) {
              if ((w.bountyGold ?? 0) !== 0 || (w.bountyXp ?? 0) !== 0) {
                allWispsZeroBounty = false;
              }
              if (w.pos.y > 490) {
                w.pos.y = 430;
              }
            }
            // Also keep ally minions away
            for (const u of ctx.world.units) {
              if (u.alive && u.kind === 'minion' && u.team === 'ally') {
                u.pos.y = 1440;
              }
            }

            if (
              reachedCapTick > 0 &&
              !killedTwoWisps &&
              ctx.world.tick >= reachedCapTick + RIFT_CALLER_COOLDOWN_TICKS + RIFT_CALLER_CHANNEL_TICKS + 40
            ) {
              killedTwoWisps = true;
              goldBeforeWispKills = ctx.world.economy.gold;
              for (let k = 0; k < Math.min(2, liveWisps.length); k++) {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: liveWisps[k].id,
                  amount: 99999,
                  damageType: 'true',
                });
              }
              goldAfterWispKills = ctx.world.economy.gold;
            }
          }
        },
      },
    });

    fastForwardToWave(world, 8);
    for (let t = 0; t < 35 * SIM_TICK_RATE; t++) {
      const evs = world.step();
      if (callerId > 0) {
        for (const ev of evs) {
          if (ev.type === 'heal' && ev.sourceId === callerId) {
            callerHealedAlly = true;
          }
        }
      }
      const v = world.getReadOnlyWorldView();
      const liveWisps = v.units.filter((u) => u.alive && isRiftWisp(u));
      if (liveWisps.length > maxWispsSeen) {
        maxWispsSeen = liveWisps.length;
      }
      if (liveWisps.length > RIFT_CALLER_MAX_ACTIVE_SUMMONS) {
        exceededCap = true;
      }
      const hasPortal = v.zones.some(
        (z) => z.label === '唤潮裂隙' && z.isDangerToPlayer && z.sourceId === callerId,
      );
      if (callerId > 0 && hasPortal) {
        sawPortalZone = true;
        if (reachedCapTick > 0 && !killedTwoWisps && liveWisps.length >= RIFT_CALLER_MAX_ACTIVE_SUMMONS) {
          channeledWhileAtCap = true;
        }
        if (killedTwoWisps) {
          resumedAfterWispDeath = true;
        }
      }
      if (
        callerId > 0 &&
        v.zones.some((z) => z.label === '夜隙唤潮' && !z.isDangerToPlayer && z.sourceId === callerId)
      ) {
        sawBurstZone = true;
      }
      if (reachedCapTick === 0 && liveWisps.length === RIFT_CALLER_MAX_ACTIVE_SUMMONS) {
        reachedCapTick = v.tick;
        expect(liveWisps.every((w) => w.lane === callerLane)).toBe(true);
      }
      if (resumedAfterWispDeath && liveWisps.length === RIFT_CALLER_MAX_ACTIVE_SUMMONS) {
        break;
      }
    }

    expect(callerId).toBeGreaterThan(0);
    expect(sawPortalZone).toBe(true);
    expect(sawBurstZone).toBe(true);
    expect(callerHealedAlly).toBe(false);
    expect(allWispsZeroBounty).toBe(true);
    expect(maxWispsSeen).toBe(RIFT_CALLER_MAX_ACTIVE_SUMMONS);
    expect(exceededCap).toBe(false);
    expect(channeledWhileAtCap).toBe(false);
    expect(killedTwoWisps).toBe(true);
    expect(goldAfterWispKills).toBe(goldBeforeWispKills);
    expect(resumedAfterWispDeath).toBe(true);
    expect(RIFT_CALLER_SUMMON_COUNT).toBe(2);
  });

  it('interrupts summoning portal cleanly via silence, stun, taunt, displacement, or kill without spawning wisps', () => {
    const runInterruptCase = (
      mode: 'silence' | 'stun' | 'taunt' | 'displacement' | 'kill',
    ) => {
      let callerId = 0;
      let channelStartTick = 0;
      let intervened = false;
      let channelClearedImmediately = false;
      let sawInterruptZone = false;
      let sawAnyWisp = false;

      const seedMap = {
        silence: 9802,
        stun: 9803,
        taunt: 9804,
        displacement: 9805,
        kill: 9806,
      } as const;

      const world = new SimWorld({
        seed: seedMap[mode],
        mode: 'standard_three_lane',
        heroIds: ['nightswallow', 'ironwall', 'starspark'],
        hooks: {
          onHeroTick(ctx, hero) {
            if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
            if (ctx.world.wave < 8) {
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
            if (callerId === 0) {
              const found = ctx.world.units.find((u) => u.alive && isRiftCaller(u));
              if (found) {
                callerId = found.id;
                found.pos.x = 600;
                found.pos.y = RIFT_CALLER_ENGAGE_MIN_Y + 40;
              }
            } else if (
              channelStartTick > 0 &&
              !intervened &&
              ctx.world.tick >= channelStartTick + 10
            ) {
              intervened = true;
              const caller = ctx.getUnit(callerId);
              if (!caller || !caller.alive) return;
              if (mode === 'silence' || mode === 'stun' || mode === 'taunt') {
                ctx.applyStatus(caller.id, {
                  kind: mode,
                  sourceId: hero.id,
                  remainingTicks: 90,
                  magnitude: 1,
                });
              } else if (mode === 'displacement') {
                ctx.displaceUnit?.(caller.id, { x: 0, y: -260 });
              } else {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: caller.id,
                  amount: caller.maxHp + 500,
                  damageType: 'true',
                });
              }
            }
          },
        },
      });

      fastForwardToWave(world, 8);
      for (let t = 0; t < 20 * SIM_TICK_RATE; t++) {
        world.step();
        const v = world.getReadOnlyWorldView();
        const hasPortal = v.zones.some(
          (z) => z.label === '唤潮裂隙' && z.sourceId === callerId,
        );
        if (callerId > 0 && channelStartTick === 0 && hasPortal) {
          channelStartTick = v.tick;
        }
        if (v.zones.some((z) => z.label === '唤潮打断')) {
          sawInterruptZone = true;
        }
        if (v.units.some((u) => isRiftWisp(u))) {
          sawAnyWisp = true;
        }
        if (intervened) {
          if (!hasPortal) {
            channelClearedImmediately = true;
          }
          for (let k = 0; k < RIFT_CALLER_CHANNEL_TICKS + 15; k++) {
            world.step();
            const vAfter = world.getReadOnlyWorldView();
            if (vAfter.zones.some((z) => z.label === '唤潮打断')) {
              sawInterruptZone = true;
            }
            if (vAfter.units.some((u) => isRiftWisp(u))) {
              sawAnyWisp = true;
            }
          }
          break;
        }
      }

      return { intervened, channelClearedImmediately, sawInterruptZone, sawAnyWisp };
    };

    for (const mode of ['silence', 'stun', 'taunt', 'displacement', 'kill'] as const) {
      const res = runInterruptCase(mode);
      expect(res.intervened, mode).toBe(true);
      expect(res.channelClearedImmediately, mode).toBe(true);
      expect(res.sawInterruptZone, mode).toBe(true);
      expect(res.sawAnyWisp, mode).toBe(false);
    }
  });

  it('replays a live Wave 8 Rift Caller summoning encounter deterministically with bit-identical world digest', () => {
    const makeW8Hooks = () => makeWaveSkippingHooks(8);

    const worldA = new SimWorld({
      seed: 9808,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: makeW8Hooks(),
    });
    const v8 = fastForwardToWave(worldA, 8);
    expect(v8.wave).toBe(8);

    let sawCaller = false;
    let sawWisps = false;
    for (let t = 0; t < 25 * SIM_TICK_RATE; t++) {
      worldA.step();
      const v = worldA.getReadOnlyWorldView();
      if (v.units.some((u) => u.alive && u.name === RIFT_CALLER_NAME)) {
        sawCaller = true;
      }
      if (v.units.some((u) => u.alive && isRiftWisp(u))) {
        sawWisps = true;
        for (let k = 0; k < 2 * SIM_TICK_RATE; k++) {
          worldA.step();
        }
        break;
      }
    }
    expect(sawCaller).toBe(true);
    expect(sawWisps).toBe(true);

    const viewA = worldA.getWorldView();
    const digestA = computeWorldDigest(viewA);
    const replayRes = runReplay(worldA.getReplayLog(), viewA.tick, makeW8Hooks());
    expect(computeWorldDigest(replayRes.world.getWorldView())).toBe(digestA);
  });
});
