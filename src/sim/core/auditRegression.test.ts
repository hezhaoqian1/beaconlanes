import { describe, expect, it } from 'vitest';
import { getContractHeroDefinition } from '../../data/contractsAdapter.ts';
import { SIM_TICK_RATE, type HeroModuleHooks, type SimEvent, type UnitState } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { isDormantNeutralBeast } from '../heroes/beastGuard.ts';
import { LANTERNKEEPER_R_DURATION_TICKS } from '../heroes/lanternkeeper.ts';
import { getXpToNextLevel } from '../heroes/leveling.ts';
import { BEACON_POS, LANE_WAYPOINTS, TWIN_ALTAR_SPEC, WOODLAND_LAIRS } from '../lanes/map.ts';
import { isRiftCaller, isRiftWisp, isSpireHexer } from '../lanes/units.ts';
import {
  createLaneAlertTracker,
  evaluateLaneAlerts,
} from '../../render/laneAlerts.ts';
import { getEffectiveAttackSpeed, getEffectiveMoveSpeed, tickUnitStatuses } from './combat.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import {
  RIFT_CALLER_CHANNEL_TICKS,
  SimWorld,
  SPIRE_HEX_CHANNEL_TICKS,
  SPIRE_HEX_DAMAGE_AMP,
} from './world.ts';

function stepMany(world: SimWorld, ticks: number): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    const stepEvents = world.step();
    for (let j = 0; j < stepEvents.length; j++) {
      events.push(stepEvents[j]);
    }
  }
  return events;
}

describe('Quality Audit Regression Suite (repro-first)', () => {
  it('[P1-3] invokes onMatchReset on SimWorld construction and captures stat/item/towerLevel diffs in computeWorldDigest', () => {
    let resetCalls = 0;
    const hooks: HeroModuleHooks = {
      onMatchReset() {
        resetCalls += 1;
      },
    };
    const worldA = new SimWorld({ seed: 3001, mode: 'm0_single_lane', hooks });
    const worldB = new SimWorld({ seed: 3001, mode: 'm0_single_lane', hooks });
    expect(resetCalls).toBe(2);

    const viewA = worldA.getWorldView();
    const digestBase = computeWorldDigest(viewA);
    const mutatedRangeView = {
      ...viewA,
      units: viewA.units.map((u) =>
        u.id === viewA.playerHeroId ? { ...u, attackRange: u.attackRange + 45 } : u,
      ),
    };
    expect(computeWorldDigest(mutatedRangeView)).not.toBe(digestBase);

    const viewB = worldB.getWorldView();
    const mutatedTowerView = {
      ...viewB,
      units: viewB.units.map((u) => (u.kind === 'tower' ? { ...u, towerLevel: 2 } : u)),
    };
    expect(computeWorldDigest(mutatedTowerView)).not.toBe(digestBase);
  });

  it('[P1-4] uses canonical HERO_XP_TO_NEXT curve on multi-level bounty and skips onHeroKill for dead killers', () => {
    let setup = false;
    let deadKillerHookFired = false;

    const world = new SimWorld({
      seed: 3002,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!setup && hero.isPlayer && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              setup = true;
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.bountyXp = 520; // Lv1->2 (140) + Lv2->3 (200) = 340 -> Lv3 with 180/270 XP!
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveEnemy.id,
                amount: 99999,
                damageType: 'true',
              });
            }
          }
        },
      },
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    const player = world.getWorldView().units.find((u) => u.id === world.getWorldView().playerHeroId)!;
    // Canonical curve: 140 + 200 = 340 (Lv3, 180 XP remaining, xpToNext=270), NOT Lv4!
    expect(player.level).toBe(3);
    expect(player.xp).toBe(180);
    expect(player.xpToNext).toBe(270);

    // Dead killer check: low-HP hero kills bomber at point-blank, bomber death blast kills hero first
    let bomberSetup = false;
    const bomberWorld = new SimWorld({
      seed: 3003,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep' && ctx.world.wave <= 4) {
            return [{ type: 'start_wave_early' }];
          }
          if (ctx.world.phase === 'wave' && ctx.world.wave < 4) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            return undefined;
          }
          if (!bomberSetup && hero.isPlayer && ctx.world.wave === 4) {
            const bomber = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'bomber',
            );
            if (bomber) {
              bomberSetup = true;
              const liveBomber = ctx.getUnit(bomber.id)!;
              liveBomber.pos = { x: hero.pos.x, y: hero.pos.y - 20 };
              hero.hp = 10;
              hero.shield = 0;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveBomber.id,
                amount: 99999,
                damageType: 'true',
              });
            }
          }
          return undefined;
        },
        onHeroKill(_ctx, hero, _victim, isLastHit) {
          if (isLastHit && !hero.alive) {
            deadKillerHookFired = true;
          }
        },
      },
    });
    for (let i = 0; i < 6000 && !bomberSetup; i++) {
      bomberWorld.step();
    }
    expect(bomberSetup).toBe(true);
    const bomberPlayer = bomberWorld
      .getWorldView()
      .units.find((u) => u.id === bomberWorld.getWorldView().playerHeroId)!;
    expect(bomberPlayer.alive).toBe(false);
    expect(deadKillerHookFired).toBe(false);
  });

  it('[P1-5] heals from magic damage via omnivamp (lifeSteal) and caps final effective attack speed at 3.0', () => {
    // Final AS cap <= 3.0 even when base AS > 1.0 + large attack_speed_buff
    const fastUnit = new SimWorld({ seed: 3004, mode: 'm0_single_lane' })
      .getWorldView()
      .units.find((u) => u.kind === 'hero')!;
    fastUnit.attackSpeed = 1.5;
    fastUnit.statuses = [
      { id: 'as1', kind: 'attack_speed_buff', sourceId: fastUnit.id, remainingTicks: 60, magnitude: 1.8 },
    ];
    expect(getEffectiveAttackSpeed(fastUnit)).toBeLessThanOrEqual(3.0);

    // Magic damage triggers omnivamp healing
    let castDone = false;
    let hpAfterMagic = 0;
    const world = new SimWorld({
      seed: 3005,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!castDone && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              castDone = true;
              hero.hp = 300;
              hero.lifeSteal = 0.1;
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.magicResist = 0;
              liveEnemy.hp = 1000;
              liveEnemy.maxHp = 1000;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveEnemy.id,
                amount: 500,
                damageType: 'magic',
              });
              hpAfterMagic = hero.hp;
            }
          }
        },
      },
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    expect(castDone).toBe(true);
    expect(hpAfterMagic).toBeCloseTo(350, 1);
  });

  it('[P1-6] evaluates shield frontal reduction from projectile/AoE direction (even if caster moves behind or dies) and ignores burn DoT', () => {
    let shieldId = 0;
    let movedBehindDmg = 0;
    let deadShooterDmg = 0;
    let aoeDirectDmg = 0;
    let burnDmg = 0;
    let phase = 0;

    const world = new SimWorld({
      seed: 3006,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep' && ctx.world.wave <= 2) {
            return [{ type: 'start_wave_early' }];
          }
          if (ctx.world.phase === 'wave' && ctx.world.wave === 1) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            return undefined;
          }
          if (!hero.isPlayer || ctx.world.wave !== 2) return undefined;

          if (phase === 0) {
            const sh = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'shield',
            );
            const allyM = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'minion');
            if (sh && allyM) {
              phase = 1;
              shieldId = sh.id;
              // Clear towers & isolate shield in west clearing away from towers
              for (const u of ctx.world.units) {
                if (u.kind === 'tower') ctx.getUnit(u.id)!.attackDamage = 0;
                if (u.kind === 'minion' && u.team === 'ally' && u.id !== allyM.id) {
                  ctx.getUnit(u.id)!.pos = { x: 100, y: 1650 };
                }
              }
              const liveS = ctx.getUnit(sh.id)!;
              liveS.pos = { x: 400, y: 830 };
              liveS.facing = Math.PI / 2; // Facing south (+Y)
              liveS.armor = 0;
              liveS.magicResist = 0;
              liveS.hp = 5000;
              liveS.maxHp = 5000;
              liveS.moveSpeed = 0;

              // Case A: Hero fires projectile from directly IN FRONT (y=940), then teleports BEHIND (y=700)
              ctx.spawnProjectile({
                team: 'ally',
                sourceId: hero.id,
                targetId: liveS.id,
                pos: { x: 400, y: 940 },
                vel: { x: 0, y: -360 },
                speed: 360,
                radius: 5,
                damage: 100,
                damageType: 'physical',
                ttlTicks: 90,
                color: 0xffffff,
              });
              hero.pos = { x: 400, y: 700 };
              hero.attackDamage = 0;
            }
          } else if (phase === 2) {
            phase = 3;
            // Case B: Ally minion fires frontal projectile and dies immediately in flight
            const allyM = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'minion')!;
            const liveA = ctx.getUnit(allyM.id)!;
            liveA.pos = { x: 400, y: 940 };
            ctx.spawnProjectile({
              team: 'ally',
              sourceId: liveA.id,
              targetId: shieldId,
              pos: { x: 400, y: 940 },
              vel: { x: 0, y: -360 },
              speed: 360,
              radius: 5,
              damage: 100,
              damageType: 'physical',
              ttlTicks: 90,
              color: 0xffffff,
            });
            ctx.applyDamage({ sourceId: shieldId, targetId: liveA.id, amount: 99999, damageType: 'true' });
          } else if (phase === 4) {
            phase = 5;
            // Case C: Frontal AoE projectile direct hit must still trigger 45% frontal DR on the shield unit
            ctx.spawnProjectile({
              team: 'ally',
              sourceId: hero.id,
              targetId: shieldId,
              pos: { x: 400, y: 940 },
              vel: { x: 0, y: -360 },
              speed: 360,
              radius: 5,
              aoeRadius: 90,
              damage: 100,
              damageType: 'physical',
              ttlTicks: 90,
              color: 0xffffff,
            });
          } else if (phase === 6) {
            phase = 7;
            // Case D: Burn DoT applied while caster stands IN FRONT must NOT be reduced by frontal shield!
            hero.pos = { x: 400, y: 950 };
            ctx.applyStatus(shieldId, {
              kind: 'burn',
              sourceId: hero.id,
              remainingTicks: 35,
              magnitude: 200, // 0.5 * 200 = 100 per 30-tick proc
            });
          }
          return undefined;
        },
      },
    });

    for (let i = 0; i < 4000; i++) {
      const evs = world.step();
      for (const ev of evs) {
        if (ev.type === 'damage' && ev.targetId === shieldId) {
          if (phase === 1 && ev.damageType === 'physical') {
            movedBehindDmg = ev.amount;
            phase = 2;
          } else if (phase === 3 && ev.damageType === 'physical') {
            deadShooterDmg = ev.amount;
            phase = 4;
          } else if (phase === 5 && ev.damageType === 'physical') {
            aoeDirectDmg = ev.amount;
            phase = 6;
          } else if (phase === 7 && ev.damageType === 'magic') {
            burnDmg = ev.amount;
            phase = 8;
          }
        }
      }
      if (phase === 8) break;
    }

    expect(phase).toBe(8);
    expect(movedBehindDmg).toBeCloseTo(55, 1);
    expect(deadShooterDmg).toBeCloseTo(55, 1);
    expect(aoeDirectDmg).toBeCloseTo(55, 1);
    expect(burnDmg).toBeCloseTo(100, 1);
  });

  it('[P1-7] prevents curved left-lane minion pulled laterally from skipping wp[2] past wall tower', () => {
    let targetEnemyId = 0;
    let placed = false;

    const world = new SimWorld({
      seed: 3007,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx) {
          if (!placed && ctx.world.phase === 'wave') {
            const leftEnemy = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === 'left' && u.minionArchetype === 'melee',
            );
            if (leftEnemy) {
              placed = true;
              targetEnemyId = leftEnemy.id;
              // Move allies & heroes far away so minion navigates waypoints cleanly
              for (const u of ctx.world.units) {
                if (u.team === 'ally' && u.kind !== 'tower' && u.kind !== 'beacon') {
                  ctx.getUnit(u.id)!.pos = { x: 1050, y: 1650 };
                }
              }
              const live = ctx.getUnit(leftEnemy.id)!;
              // Displaced laterally east (420, 1180) while heading toward wp[2]=(200, 1060)
              live.pos = { x: 420, y: 1180 };
              live.waypointIndex = 2;
            }
          }
        },
      },
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    stepMany(world, 3);

    const enemy = world.getWorldView().units.find((u) => u.id === targetEnemyId)!;
    expect(enemy.waypointIndex).toBe(2);
  });

  it('[P1-8] prevents ground separation from bulldozing stationary engaged melee and prevents tower clipping', () => {
    let allyId = 0;
    let setup = false;

    const world = new SimWorld({
      seed: 3008,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep') return [{ type: 'start_wave_early' }];
          if (!setup && hero.isPlayer) {
            const enemies = ctx.world.units.filter(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
            );
            const allies = ctx.world.units.filter(
              (u) => u.alive && u.team === 'ally' && u.minionArchetype === 'melee',
            );
            if (enemies.length >= 6 && allies.length >= 1) {
              setup = true;
              hero.pos = { x: 1050, y: 1650 };
              for (const u of ctx.world.units) {
                if (u.kind === 'tower') ctx.getUnit(u.id)!.attackDamage = 0;
                if (u.kind === 'minion' && u.team === 'ally' && u.id !== allies[0].id) {
                  ctx.getUnit(u.id)!.pos = { x: 100, y: 1650 };
                }
                if (u.kind === 'hero' && !u.isPlayer) {
                  ctx.getUnit(u.id)!.pos = { x: 1050, y: 1650 };
                }
              }
              const a0 = ctx.getUnit(allies[0].id)!;
              allyId = a0.id;
              a0.pos = { x: 400, y: 830 };
              a0.hp = 50000;
              a0.maxHp = 50000;
              a0.attackDamage = 0;

              for (let i = 0; i < 6; i++) {
                const e = ctx.getUnit(enemies[i].id)!;
                e.pos = { x: 375 + (i % 3) * 25, y: 785 - Math.floor(i / 3) * 24 };
                e.hp = 5000;
                e.maxHp = 5000;
              }
            }
          }
          return undefined;
        },
      },
    });
    for (let i = 0; i < 1000 && !setup; i++) world.step();
    expect(setup).toBe(true);
    stepMany(world, 300);

    const aAfter = world.getWorldView().units.find((u) => u.id === allyId)!;
    // Must not be bulldozed > 50px backward purely by separation (was 182px!)
    expect(Math.hypot(aAfter.pos.x - 400, aAfter.pos.y - 830)).toBeLessThan(50);

    // Also verify melee minions attacking a tower do not clip deep inside tower.radius
    let clipSetup = false;
    let clipTowerId = 0;
    const clipEnemyIds: number[] = [];
    const clipWorld = new SimWorld({
      seed: 3009,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep') return [{ type: 'start_wave_early' }];
          if (!clipSetup && hero.isPlayer) {
            const enemies = ctx.world.units.filter(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
            );
            const tw = ctx.world.units.find(
              (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
            );
            if (enemies.length >= 6 && tw) {
              clipSetup = true;
              clipTowerId = tw.id;
              const liveTw = ctx.getUnit(tw.id)!;
              liveTw.hp = 50000;
              liveTw.maxHp = 50000;
              liveTw.attackDamage = 0;
              for (const u of ctx.world.units) {
                if (u.team === 'ally' && u.kind !== 'tower' && u.kind !== 'beacon') {
                  ctx.getUnit(u.id)!.pos = { x: 1050, y: 1650 };
                }
              }
              for (let i = 0; i < 6; i++) {
                const e = ctx.getUnit(enemies[i].id)!;
                e.pos = { x: tw.pos.x + (i - 2.5) * 14, y: tw.pos.y - tw.radius - 16 };
                e.hp = 5000;
                e.maxHp = 5000;
                clipEnemyIds.push(e.id);
              }
            }
          }
          return undefined;
        },
      },
    });
    for (let i = 0; i < 1000 && !clipSetup; i++) clipWorld.step();
    expect(clipSetup).toBe(true);
    stepMany(clipWorld, 180);
    const clipView = clipWorld.getWorldView();
    const twNow = clipView.units.find((u) => u.id === clipTowerId)!;
    let minDistToTower = Infinity;
    for (const id of clipEnemyIds) {
      const e = clipView.units.find((u) => u.id === id);
      if (e && e.alive) {
        minDistToTower = Math.min(minDistToTower, Math.hypot(e.pos.x - twNow.pos.x, e.pos.y - twNow.pos.y));
      }
    }
    expect(minDistToTower).toBeGreaterThanOrEqual(twNow.radius - 1);
  });

  it('[P1-2 & 21:38] companion defends Beacon when threatened, rejects inactive lanes in M0, clears moveDir on death, and respawns at lane offset', () => {
    // 1) M0 single-lane rejects assign_companion_lane to inactive 'left'
    const m0 = new SimWorld({
      seed: 3010,
      mode: 'm0_single_lane',
      heroIds: ['temp_vanguard', 'ironwall'],
    });
    const m0Comp = m0.getWorldView().units.find((u) => u.kind === 'hero' && !u.isPlayer)!;
    m0.enqueueCommand({ type: 'assign_companion_lane', heroId: m0Comp.id, lane: 'left' });
    m0.step();
    expect(m0.getWorldView().units.find((u) => u.id === m0Comp.id)!.assignedLane).toBe('mid');

    // 2) Companion defends Beacon when an enemy threatens Beacon even with all left towers down
    let arranged = false;
    let compId = 0;
    const beaconWorld = new SimWorld({
      seed: 3011,
      mode: 'standard_three_lane',
      heroIds: ['temp_vanguard', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep') return [{ type: 'start_wave_early' }];
          if (!arranged && hero.isPlayer) {
            const enemy = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === 'mid',
            );
            const leftComp = ctx.world.units.find(
              (u) => u.kind === 'hero' && !u.isPlayer && u.assignedLane === 'left',
            );
            if (enemy && leftComp) {
              arranged = true;
              compId = leftComp.id;
              // Destroy all left towers and place mid enemy attacking Beacon
              for (const u of ctx.world.units) {
                if (u.kind === 'tower' && u.lane === 'left') {
                  ctx.applyDamage({ sourceId: enemy.id, targetId: u.id, amount: 99999, damageType: 'true' });
                }
                if (u.team === 'enemy' && u.id !== enemy.id) {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
                }
              }
              hero.pos = { x: 1000, y: 400 };
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 80 };
              liveEnemy.hp = 5000;
              liveEnemy.maxHp = 5000;
              liveEnemy.attackDamage = 0;
              const liveComp = ctx.getUnit(leftComp.id)!;
              liveComp.pos = { x: 460, y: 1480 };
            }
          }
          return undefined;
        },
      },
    });
    for (let i = 0; i < 60 && !arranged; i++) beaconWorld.step();
    stepMany(beaconWorld, 90);
    const compAfter = beaconWorld.getWorldView().units.find((u) => u.id === compId)!;
    // Must move TOWARD the Beacon attacker (close to BEACON_POS), NOT walk north to y=1120!
    expect(Math.hypot(compAfter.pos.x - BEACON_POS.x, compAfter.pos.y - (BEACON_POS.y - 80))).toBeLessThan(200);

    // 3) Death clears heroMoveDirs and companion respawns offset from HERO_SPAWN_POS
    let killedPlayer = false;
    let killedComp = false;
    let comp3Id = 0;
    const deathWorld = new SimWorld({
      seed: 3012,
      mode: 'standard_three_lane',
      heroIds: ['temp_vanguard', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !killedPlayer && ctx.world.tick >= 5) {
            killedPlayer = true;
            ctx.applyDamage({ sourceId: hero.id, targetId: hero.id, amount: 99999, damageType: 'true' });
          } else if (!hero.isPlayer && hero.assignedLane === 'left' && !killedComp && ctx.world.tick >= 5) {
            killedComp = true;
            comp3Id = hero.id;
            ctx.applyDamage({ sourceId: hero.id, targetId: hero.id, amount: 99999, damageType: 'true' });
          }
        },
      },
    });
    const playerId = deathWorld.getWorldView().playerHeroId;
    deathWorld.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: -1 } });
    // Step right to the exact respawn tick (die at tick 5 + 360 respawnTicks = tick 365)
    stepMany(deathWorld, 365);
    const compAtRespawn = deathWorld.getWorldView().units.find((u) => u.id === comp3Id)!;
    const playerAtRespawn = deathWorld.getWorldView().units.find((u) => u.id === playerId)!;
    expect(compAtRespawn.alive).toBe(true);
    expect(playerAtRespawn.alive).toBe(true);
    // Companion must respawn at its own lane offset (>100px away from player respawn, not stacked)
    expect(
      Math.hypot(
        compAtRespawn.pos.x - playerAtRespawn.pos.x,
        compAtRespawn.pos.y - playerAtRespawn.pos.y,
      ),
    ).toBeGreaterThan(100);

    // Step 10 more ticks: player moveDir must have been cleared on death (zero post-respawn drift)
    stepMany(deathWorld, 10);
    const playerAfterRespawn = deathWorld.getWorldView().units.find((u) => u.id === playerId)!;
    expect(playerAfterRespawn.pos.y).toBeCloseTo(playerAtRespawn.pos.y, 1);
  });

  it('[P2-1] blocks corpse resurrection via applyHeal and bogus status_applied during lethal applyDamage hooks', () => {
    let triggered = false;
    let targetId = 0;
    const statusEvents: SimEvent[] = [];

    const world = new SimWorld({
      seed: 3013,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!triggered && ctx.world.phase === 'wave') {
            triggered = true;
            targetId = hero.id;
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy')!;
            ctx.applyDamage({
              sourceId: enemy.id,
              targetId: hero.id,
              amount: 99999,
              damageType: 'true',
            });
          }
        },
        onHeroDamageTaken(ctx, hero) {
          // Attempt zombie heal & status on lethal 0-HP hit
          ctx.applyHeal(hero.id, hero.id, 100);
          ctx.applyStatus(hero.id, {
            kind: 'shield',
            sourceId: hero.id,
            remainingTicks: 120,
            magnitude: 200,
          });
        },
      },
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    const evs = world.step();
    for (const ev of evs) {
      if (ev.type === 'status_applied' && ev.targetId === targetId) {
        statusEvents.push(ev);
      }
    }
    expect(triggered).toBe(true);
    const heroAfter = world.getWorldView().units.find((u) => u.id === targetId)!;
    expect(heroAfter.alive).toBe(false);
    expect(heroAfter.hp).toBe(0);
    expect(statusEvents).toHaveLength(0);
  });

  it('[P2-3] excludes sell_item refunds from totalEarned and suppresses bounty on unassisted bomber self-detonation', () => {
    let sold = false;
    const sellWorld = new SimWorld({
      seed: 3014,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx) {
          if (!sold) {
            sold = true;
            ctx.addGold(-100, 'buy_item:iron_blade');
            ctx.addGold(70, 'sell_item:iron_blade');
          }
        },
      },
    });
    const earnedBefore = sellWorld.getWorldView().economy.totalEarned;
    sellWorld.step();
    expect(sellWorld.getWorldView().economy.totalEarned).toBe(earnedBefore);

    // Unassisted bomber self-detonation on tower must NOT grant kill/gold/XP
    let bomberTested = false;
    let bomberId = 0;
    let killsBefore = 0;
    let goldBefore = 0;
    const bomberWorld = new SimWorld({
      seed: 3015,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep' && ctx.world.wave <= 4) {
            return [{ type: 'start_wave_early' }];
          }
          if (ctx.world.phase === 'wave' && ctx.world.wave < 4) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            return undefined;
          }
          if (!bomberTested && hero.isPlayer && ctx.world.wave === 4) {
            const bomber = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'bomber',
            );
            const tower = ctx.world.units.find((u) => u.kind === 'tower' && u.alive && u.lane === bomber?.lane);
            if (bomber && tower) {
              bomberTested = true;
              bomberId = bomber.id;
              // Move all other enemies & ally units away so only bomber hits tower untouched
              for (const u of ctx.world.units) {
                if (u.kind === 'tower') ctx.getUnit(u.id)!.attackDamage = 0;
                if (u.team === 'enemy' && u.id !== bomber.id) {
                  ctx.getUnit(u.id)!.pos = { x: 600, y: 120 };
                  ctx.getUnit(u.id)!.moveSpeed = 0;
                }
                if (u.team === 'ally' && u.kind !== 'tower' && u.kind !== 'beacon') {
                  ctx.getUnit(u.id)!.pos = { x: 600, y: 1620 };
                }
              }
              const liveBomber = ctx.getUnit(bomber.id)!;
              liveBomber.pos = { x: tower.pos.x, y: tower.pos.y - tower.radius - 10 };
              liveBomber.attackCooldownTicks = 0;
              killsBefore = ctx.world.economy.kills;
              goldBefore = ctx.world.economy.gold;
            }
          }
          return undefined;
        },
      },
    });
    for (let i = 0; i < 6000 && !bomberTested; i++) bomberWorld.step();
    expect(bomberTested).toBe(true);
    stepMany(bomberWorld, 10);
    const bomberAfter = bomberWorld.getWorldView().units.find((u) => u.id === bomberId);
    expect(bomberAfter?.alive ?? false).toBe(false);
    const econAfter = bomberWorld.getWorldView().economy;
    expect(econAfter.kills).toBe(killsBefore);
    expect(econAfter.gold).toBe(goldBefore);
  });

  it('[P2-4] caps living ally minions per lane so defended lanes never pile up 30+ campers at enemy rifts', () => {
    const world = new SimWorld({
      seed: 3016,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx) {
          if (ctx.world.phase === 'prep') return [{ type: 'start_wave_early' }];
          // Pin 1 enemy far away in right lane so wave stays open while left/mid ally waves keep spawning
          const rightEnemy = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === 'right',
          );
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy') {
              if (rightEnemy && u.id === rightEnemy.id) {
                const live = ctx.getUnit(u.id)!;
                live.pos = { x: 1120, y: 160 };
                live.moveSpeed = 0;
                live.hp = 99999;
                live.maxHp = 99999;
              } else {
                ctx.applyDamage({ sourceId: ctx.world.playerHeroId, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
          }
          return undefined;
        },
      },
    });

    stepMany(world, 6000); // 100 seconds (> 7 ally wave cycles!)
    const midAllies = world
      .getWorldView()
      .units.filter((u) => u.alive && u.kind === 'minion' && u.team === 'ally' && u.lane === 'mid');
    expect(midAllies.length).toBeLessThanOrEqual(12);
  });

  it('[P0-2] forwards mitigated blocked damage to onHeroDamageTaken during invulnerable so Lanternkeeper R end-heal fires in live SimWorld', () => {
    const heroSystem = createHeroSystem();
    let setupDone = false;
    let strikeDone = false;
    let companionHpBeforeExpiry = 0;

    const world = new SimWorld({
      seed: 3017,
      mode: 'm0_single_lane',
      heroIds: ['lanternkeeper', 'ironwall'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !setupDone) {
            setupDone = true;
            let xp = 0;
            for (let lv = hero.level ?? 1; lv < 6; lv++) xp += getXpToNextLevel(lv);
            heroSystem.grantXp(hero, xp, ctx);
            hero.mana = hero.maxMana;
          }
          if (!hero.isPlayer && setupDone && !strikeDone) {
            const hasInvuln = hero.statuses.some(
              (s) => s.kind === 'invulnerable' && s.remainingTicks > 0,
            );
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (hasInvuln && enemy) {
              strikeDone = true;
              hero.hp = Math.round(hero.maxHp * 0.4);
              hero.hpRegen = 0;
              companionHpBeforeExpiry = hero.hp;
              const dealtTrue = ctx.applyDamage({
                sourceId: enemy.id,
                targetId: hero.id,
                amount: 400,
                damageType: 'true',
              });
              // Also verify physical damage passes through armor mitigation when ignoreInvulnerable=true
              const dealtPhys = ctx.applyDamage({
                sourceId: enemy.id,
                targetId: hero.id,
                amount: 300,
                damageType: 'physical',
              });
              expect(dealtTrue).toBe(0);
              expect(dealtPhys).toBe(0);
              expect(hero.hp).toBe(companionHpBeforeExpiry);
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const playerHeroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'cast_skill', heroId: playerHeroId, slot: 'R' });
    stepMany(world, 5);
    expect(strikeDone).toBe(true);

    // Base Lv6 R end-heal is ~179; with 600 blocked damage * 35% (+210) total end-heal reaches ~389 HP!
    const healEvents = stepMany(world, LANTERNKEEPER_R_DURATION_TICKS[0]! + 15).filter(
      (ev) => ev.type === 'heal' && ev.sourceId === playerHeroId && ev.amount >= 150,
    );
    expect(healEvents.length).toBeGreaterThanOrEqual(1);
    const totalEndHeal = healEvents.reduce(
      (acc, ev) => acc + (ev.type === 'heal' ? ev.amount : 0),
      0,
    );
    expect(totalEndHeal).toBeGreaterThanOrEqual(350);
  });

  it('[P0-1 / P1-1] reuses zero-clone live read-only view without breaking snapshot isolation and replays spatial-grid combat bit-identically', () => {
    const heroSysA = createHeroSystem();
    const worldA = new SimWorld({
      seed: 3018,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroSysA.hooks,
    });

    const liveRef1 = worldA.getReadOnlyWorldView();
    const snapBefore = worldA.getWorldView();
    expect(liveRef1.tick).toBe(0);
    expect(snapBefore.tick).toBe(0);

    worldA.enqueueCommand({ type: 'start_wave_early' });
    stepMany(worldA, 600);

    const liveRef2 = worldA.getReadOnlyWorldView();
    // Same reused object reference for zero-clone live reads, while prior snapshot stays frozen at tick 0!
    expect(liveRef2).toBe(liveRef1);
    expect(liveRef2.tick).toBe(600);
    expect(snapBefore.tick).toBe(0);
    expect(snapBefore.phase).toBe('prep');

    // Exact deterministic replay parity with spatial grids active across 600 ticks of 3-lane combat
    const replayed = runReplay(worldA.getReplayLog(), 600, createHeroSystem().hooks);
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(worldA.getWorldView()),
    );
  });

  it('[Audit BUG-1] preserves custom companionLanes in ReplayLog and replays bit-identically from tick 0', () => {
    const world = new SimWorld({
      seed: 4101,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['right', 'left'],
      hooks: createHeroSystem().hooks,
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    stepMany(world, 240);

    const log = world.getReplayLog();
    const replayed = runReplay(log, 240, createHeroSystem().hooks);
    const origView = world.getWorldView();
    const repView = replayed.world.getWorldView();

    const origIronwall = origView.units.find((u) => u.heroId === 'ironwall')!;
    const repIronwall = repView.units.find((u) => u.heroId === 'ironwall')!;
    expect(origIronwall.assignedLane).toBe('right');
    expect(repIronwall.assignedLane).toBe('right');
    expect(computeWorldDigest(repView)).toBe(computeWorldDigest(origView));
  });

  it('[Audit BUG-2] clamps beast displacement inside lair leash and prevents permanent engaged-leash deadlock when outside lair', () => {
    const westLair = WOODLAND_LAIRS[0].pos;
    let readyToTest = false;
    let testedClamp = false;
    let distAfterClamp = 0;
    let forcedOutside = false;
    let distStartOutside = 0;

    const world = new SimWorld({
      seed: 4102,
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
          if (!readyToTest) return;
          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          if (!beast) return;
          const beastRef = ctx.getUnit(beast.id)!;

          // 1) displaceUnit must never drag a neutral Beast past its lair leash radius (245px)
          if (!testedClamp) {
            testedClamp = true;
            ctx.displaceUnit?.(beast.id, { x: 400, y: 0 });
            distAfterClamp = Math.hypot(beastRef.pos.x - westLair.x, beastRef.pos.y - westLair.y);
            // 2) Even if somehow placed outside 245px while hero continuously hits it nearby, it MUST return home!
            beastRef.pos.x = westLair.x + 270;
            beastRef.pos.y = westLair.y;
            distStartOutside = 270;
            forcedOutside = true;
          }

          if (forcedOutside) {
            // Stand 50px away from the beast and poke it every tick (used to trigger infinite engage<->leash freeze!)
            hero.pos.x = beastRef.pos.x + 50;
            hero.pos.y = beastRef.pos.y;
            ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 2, damageType: 'true' });
          }
        },
      },
    });

    for (let guard = 0; guard < 60000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 6 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    readyToTest = true;
    stepMany(world, 90);

    const beastAfter = world.getWorldView().units.find((u) => u.kind === 'beast' && u.alive)!;
    const distAfterReturn = Math.hypot(beastAfter.pos.x - westLair.x, beastAfter.pos.y - westLair.y);
    expect(testedClamp).toBe(true);
    expect(distAfterClamp).toBeLessThanOrEqual(240);
    expect(distStartOutside).toBe(270);
    // Beast must actively walk back toward its lair (not stand frozen at 270px!)
    expect(distAfterReturn).toBeLessThan(180);
  });

  it('[Audit BUG-3] computes Boss effective attack reach via max() so Wave 10 Duskweaver cannot outrange Mid Outer Tower', () => {
    let setupDone = false;
    let towerId = 0;
    let towerInitialHp = 0;
    let bossId = 0;
    let bossInitialHp = 0;
    let distWhenBossHitTower = Infinity;

    const world = new SimWorld({
      seed: 4103,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 10) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          // Park all heroes safely near Beacon so only Mid Outer Tower and Duskweaver fight
          hero.pos.x = 600;
          hero.pos.y = 1540;
          if (!hero.isPlayer) return;

          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          const midOuter = ctx.world.units.find(
            (u) => u.kind === 'tower' && u.alive && u.lane === 'mid' && u.towerTier === 'outer',
          );
          if (!boss || !midOuter) return;

          // Clear non-boss minions so Duskweaver faces Mid Outer Tower cleanly
          for (const u of ctx.world.units) {
            if (u.alive && u.kind === 'minion') {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }

          if (!setupDone) {
            setupDone = true;
            towerId = midOuter.id;
            towerInitialHp = midOuter.hp;
            bossId = boss.id;
            bossInitialHp = boss.hp;
            const bossRef = ctx.getUnit(boss.id)!;
            bossRef.pos.x = midOuter.pos.x;
            bossRef.pos.y = midOuter.pos.y - 315;
            bossRef.waypointIndex = 1;
          } else if (midOuter.hp < towerInitialHp && !Number.isFinite(distWhenBossHitTower)) {
            distWhenBossHitTower = Math.hypot(
              boss.pos.x - midOuter.pos.x,
              boss.pos.y - midOuter.pos.y,
            );
          }
        },
      },
    });

    for (let guard = 0; guard < 90000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 10 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    stepMany(world, 6 * SIM_TICK_RATE);

    const viewAfter = world.getWorldView();
    const bossAfter = viewAfter.units.find((u) => u.id === bossId)!;
    const towerAfter = viewAfter.units.find((u) => u.id === towerId)!;
    expect(setupDone).toBe(true);
    expect(towerAfter.hp).toBeLessThan(towerInitialHp);
    // Duskweaver (attackRange 240) must stop within <=242px so Mid Outer Tower (range 265) retaliates!
    expect(distWhenBossHitTower).toBeLessThanOrEqual(245);
    expect(bossAfter.hp).toBeLessThan(bossInitialHp);
  });

  it('[Audit BUG-4] applies exact +25% Crown Shatter amplification on physical & magic damage (no double armor/mr shred stack)', () => {
    let prePhys = 0;
    let preMagic = 0;
    let postPhys = 0;
    let postMagic = 0;
    let sawAegis = false;
    let shatterTick = -1;
    let measuredPost = false;
    let hadExtraShred = false;

    const world = new SimWorld({
      seed: 4104,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 20) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          if (!boss) return;
          const bossRef = ctx.getUnit(boss.id)!;
          bossRef.pos.x = 120;
          bossRef.pos.y = 420;
          hero.pos.x = 600;
          hero.pos.y = 1480;

          if (prePhys === 0) {
            prePhys = ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 400, damageType: 'physical' });
            preMagic = ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 400, damageType: 'magic' });
            // Drop below 70% HP to trigger 1600 Umbral Aegis
            ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: boss.maxHp * 0.35, damageType: 'true' });
          } else if (!sawAegis && boss.shield >= 1200) {
            sawAegis = true;
            // Shatter the shield
            ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: boss.shield + 50, damageType: 'true' });
            shatterTick = ctx.world.tick;
          } else if (shatterTick >= 0 && !measuredPost && ctx.world.tick >= shatterTick + 1) {
            measuredPost = true;
            hadExtraShred = boss.statuses.some((s) => s.kind === 'armor_shred' || s.kind === 'mr_shred');
            postPhys = ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 400, damageType: 'physical' });
            postMagic = ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 400, damageType: 'magic' });
          }
        },
      },
    });

    for (let guard = 0; guard < 150000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 20 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    for (let t = 0; t < 5 * SIM_TICK_RATE && !measuredPost; t++) {
      world.step();
    }

    expect(measuredPost).toBe(true);
    expect(hadExtraShred).toBe(false);
    expect(postPhys / prePhys).toBeCloseTo(1.25, 2);
    expect(postMagic / preMagic).toBeCloseTo(1.25, 2);
  });

  it('[Audit BUG-6] advances Boss waypointIndex across lane plane without 180-degree north U-turn when offset past waypoint', () => {
    let positioned = false;
    let bossId = 0;
    let minYAfterReposition = Infinity;

    const world = new SimWorld({
      seed: 4106,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 5) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          // Move all heroes & minions away so boss navigates purely by lane waypoints
          hero.pos.x = 600;
          hero.pos.y = 1560;
          if (!hero.isPlayer) return;

          for (const u of ctx.world.units) {
            if (
              u.alive &&
              (u.kind === 'minion' ||
                (u.kind === 'tower' &&
                  u.lane === 'mid' &&
                  (u.towerTier === 'outer' || u.towerTier === 'wall')))
            ) {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }
          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          if (!boss) return;
          if (!positioned) {
            positioned = true;
            bossId = boss.id;
            const bossRef = ctx.getUnit(boss.id)!;
            // Place Ironmaw 40px off Mid centerline AND 260px south of wp[1]=(600, 560) with stale waypointIndex=1
            bossRef.lane = 'mid';
            bossRef.pos.x = 640;
            bossRef.pos.y = 820;
            bossRef.waypointIndex = 1;
          }
        },
      },
    });

    for (let guard = 0; guard < 60000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 5 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    for (let t = 0; t < 30; t++) {
      world.step();
      if (positioned) {
        const b = world.getReadOnlyWorldView().units.find((u) => u.id === bossId)!;
        if (b.pos.y < minYAfterReposition) {
          minYAfterReposition = b.pos.y;
        }
      }
    }

    const bossAfter = world.getWorldView().units.find((u) => u.id === bossId)!;
    expect(positioned).toBe(true);
    // Boss must advance south toward wp[2]=(600, 1120) and NEVER U-turn north below y=820!
    expect(minYAfterReposition).toBeGreaterThanOrEqual(819.5);
    expect(bossAfter.pos.y).toBeGreaterThan(830);
    expect(bossAfter.waypointIndex).toBeGreaterThanOrEqual(2);
  });

  it('[Audit2 BUG-1] does not double-multiply W20 Crown Shatter 1.25x on re-entrant post-hit true bonus damage', () => {
    let shattered = false;
    let measured = false;
    let baseHitDealt = 0;
    let bonusHitDealt = 0;

    const world = new SimWorld({
      seed: 4201,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroDamageDealt(ctx, source, target, amount, _dmgType, sourceKind) {
          if (
            measured &&
            source.isPlayer &&
            target.kind === 'boss' &&
            sourceKind === 'basic_attack'
          ) {
            // Simulates siege_breaker / ambush_edge / Lanternkeeper passive re-entrant true bonus
            bonusHitDealt = ctx.applyDamage({
              sourceId: source.id,
              targetId: target.id,
              amount: amount * 0.2,
              damageType: 'true',
              sourceKind: 'other',
            });
          }
        },
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 20) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          if (!hero.isPlayer || measured) return;
          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          if (!boss) return;

          if (!shattered) {
            // Trigger Eclipse Crown at 50% HP and break its 1600 shield so Crown Shatter 1.25x activates
            if (boss.shield <= 0 && boss.hp > boss.maxHp * 0.45) {
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: boss.id,
                amount: Math.max(1, boss.hp - boss.maxHp * 0.42),
                damageType: 'true',
                sourceKind: 'skill',
              });
              return;
            }
            if (boss.shield > 0) {
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: boss.id,
                amount: boss.shield + 10,
                damageType: 'true',
                sourceKind: 'skill',
              });
              shattered = true;
            }
            return;
          }

          measured = true;
          baseHitDealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: boss.id,
            amount: 100,
            damageType: 'true',
            sourceKind: 'basic_attack',
          });
        },
      },
    });

    for (let guard = 0; guard < 150000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 20 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    for (let t = 0; t < 5 * SIM_TICK_RATE && !measured; t++) {
      world.step();
    }

    expect(measured).toBe(true);
    expect(baseHitDealt).toBeCloseTo(125, 3);
    // Must be exactly 20% of 125 = 25, NOT 25 * 1.25 = 31.25!
    expect(bonusHitDealt).toBeCloseTo(25, 3);
  });

  it('[Audit2 BUG-2] zone slows skip structures, avoid high-tenacity event storms, respect tenacity on exit, and survive magnitude reduction', () => {
    let zoneSpawned = false;
    let movedOut = false;
    let highTenacityId = 0;
    let zeroTenacityId = 0;
    let modifiedMagId = 0;
    let towerId = 0;

    const world = new SimWorld({
      seed: 4202,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          const allHeroes = ctx.world.units.filter((u) => u.kind === 'hero');
          const midOuter = ctx.world.units.find(
            (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
          );
          if (!midOuter || allHeroes.length < 3) return;
          towerId = midOuter.id;
          highTenacityId = allHeroes[0].id;
          zeroTenacityId = allHeroes[1].id;
          modifiedMagId = allHeroes[2].id;

          const h0 = ctx.getUnit(highTenacityId)!;
          const h1 = ctx.getUnit(zeroTenacityId)!;
          const h2 = ctx.getUnit(modifiedMagId)!;
          h0.tenacity = 0.7;
          h1.tenacity = 0;
          h2.tenacity = 0;

          if (!movedOut) {
            h0.pos.x = midOuter.pos.x - 10;
            h0.pos.y = midOuter.pos.y;
            h1.pos.x = midOuter.pos.x + 10;
            h1.pos.y = midOuter.pos.y;
            h2.pos.x = midOuter.pos.x;
            h2.pos.y = midOuter.pos.y + 10;
          } else {
            h0.pos.x = 600;
            h0.pos.y = 1500;
            h1.pos.x = 620;
            h1.pos.y = 1500;
            h2.pos.x = 580;
            h2.pos.y = 1500;
          }

          // Simulate a passive that reduces slow magnitude by 30% on h2
          if (hero.id === modifiedMagId) {
            for (const s of h2.statuses) {
              if (s.kind === 'slow' && s.magnitude > 0.3) {
                s.magnitude *= 0.7;
              }
            }
          }

          if (hero.isPlayer && !zoneSpawned) {
            zoneSpawned = true;
            ctx.spawnZone({
              team: 'enemy',
              sourceId: 999999,
              pos: { x: midOuter.pos.x, y: midOuter.pos.y },
              radius: 160,
              remainingTicks: 40,
              totalTicks: 40,
              color: 0x9933ff,
              slowMagnitude: 0.4,
              isDangerToPlayer: true,
              label: '测试减速域',
            });
          }
        },
      },
    });

    const eventsWhileInside = stepMany(world, 25);
    const viewInside = world.getWorldView();
    const towerInside = viewInside.units.find((u) => u.id === towerId)!;
    const modHeroInside = viewInside.units.find((u) => u.id === modifiedMagId)!;

    const slowAppliedFor = (id: number) =>
      eventsWhileInside.filter(
        (e) => e.type === 'status_applied' && e.targetId === id && e.kind === 'slow',
      ).length;

    // 1. Structures must never be slowed
    expect(towerInside.statuses.some((s) => s.kind === 'slow')).toBe(false);
    expect(slowAppliedFor(towerId)).toBe(0);

    // 2. High-tenacity (0.70) hero must NOT suffer 60Hz status_applied storm
    expect(slowAppliedFor(highTenacityId)).toBe(1);

    // 3. Passive-reduced slow magnitude must keep a single deduped status and retain reduced magnitude
    expect(slowAppliedFor(modifiedMagId)).toBe(1);
    const modSlows = modHeroInside.statuses.filter((s) => s.kind === 'slow');
    expect(modSlows).toHaveLength(1);
    expect(modSlows[0].magnitude).toBeCloseTo(0.28, 3);

    // 4. Upon exiting zone, high-tenacity hero must shed the slow faster than 0-tenacity hero
    movedOut = true;
    let highTenacityClearTick = -1;
    let zeroTenacityClearTick = -1;
    for (let t = 1; t <= 10; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      const h0 = v.units.find((u) => u.id === highTenacityId)!;
      const h1 = v.units.find((u) => u.id === zeroTenacityId)!;
      if (highTenacityClearTick < 0 && !h0.statuses.some((s) => s.kind === 'slow')) {
        highTenacityClearTick = t;
      }
      if (zeroTenacityClearTick < 0 && !h1.statuses.some((s) => s.kind === 'slow')) {
        zeroTenacityClearTick = t;
      }
    }
    expect(highTenacityClearTick).toBeGreaterThan(0);
    expect(zeroTenacityClearTick).toBeGreaterThan(highTenacityClearTick);
  });

  it('[Audit2 BUG-3] advances minion waypoints past >135px kiting without north U-turn and initializes Rift Wisp waypoints ahead of spawn', () => {
    // Part A: Minion offset > 135px south of wp[1]=(600, 560) with stale waypointIndex=1
    let positionedMinion = false;
    let trackedMinionId = 0;
    let minYAfterMove = Infinity;

    const worldA = new SimWorld({
      seed: 4203,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          hero.pos.x = 600;
          hero.pos.y = 1560;
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          for (const u of ctx.world.units) {
            if (!u.alive) continue;
            if (
              (u.kind === 'minion' && u.team === 'ally') ||
              (u.kind === 'tower' &&
                u.lane === 'mid' &&
                (u.towerTier === 'outer' || u.towerTier === 'wall'))
            ) {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }
          if (!positionedMinion) {
            const enemyMinion = ctx.world.units.find(
              (u) => u.alive && u.kind === 'minion' && u.team === 'enemy',
            );
            if (enemyMinion) {
              positionedMinion = true;
              trackedMinionId = enemyMinion.id;
              const mRef = ctx.getUnit(enemyMinion.id)!;
              mRef.lane = 'mid';
              mRef.pos.x = 640;
              mRef.pos.y = 820;
              mRef.waypointIndex = 1;
            }
          }
        },
      },
    });

    worldA.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 180; t++) {
      worldA.step();
      if (positionedMinion) {
        const m = worldA.getReadOnlyWorldView().units.find((u) => u.id === trackedMinionId);
        if (m && m.alive && m.pos.y < minYAfterMove) {
          minYAfterMove = m.pos.y;
        }
        if (t > 60) break;
      }
    }

    const minionAfter = worldA.getWorldView().units.find((u) => u.id === trackedMinionId)!;
    expect(positionedMinion).toBe(true);
    expect(minYAfterMove).toBeGreaterThanOrEqual(819.5);
    expect(minionAfter.pos.y).toBeGreaterThan(830);
    expect(minionAfter.waypointIndex).toBeGreaterThanOrEqual(2);

    // Part B: Rift Caller at y=540 (wp=1) spawns wisps at y=588 (south of mid wp[1]=560); wisps must start at wpIndex >= 2
    let positionedCaller = false;
    let firstWispWaypointIndexes: number[] = [];

    const worldB = new SimWorld({
      seed: 42031,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 8) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          hero.pos.x = 120;
          hero.pos.y = 1560;
          if (!hero.isPlayer) return;
          for (const u of ctx.world.units) {
            if (!u.alive) continue;
            if (u.kind === 'tower' && u.lane === 'mid') {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            } else if (u.kind === 'minion' && !isRiftCaller(u) && !isRiftWisp(u)) {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }
          const caller = ctx.world.units.find((u) => u.alive && isRiftCaller(u));
          if (caller && !positionedCaller) {
            positionedCaller = true;
            const cRef = ctx.getUnit(caller.id)!;
            cRef.lane = 'mid';
            cRef.pos.x = 600;
            cRef.pos.y = 540;
            cRef.waypointIndex = 1;
          }
        },
      },
    });

    for (let guard = 0; guard < 120000; guard++) {
      const v = worldB.getReadOnlyWorldView();
      if (v.wave === 8 && v.phase === 'wave') break;
      if (v.phase === 'prep') worldB.enqueueCommand({ type: 'start_wave_early' });
      worldB.step();
    }
    for (let t = 0; t < 6 * SIM_TICK_RATE; t++) {
      worldB.step();
      const wisps = worldB
        .getReadOnlyWorldView()
        .units.filter((u) => u.alive && isRiftWisp(u));
      if (wisps.length > 0) {
        firstWispWaypointIndexes = wisps.map((w) => w.waypointIndex ?? -1);
        break;
      }
    }

    expect(positionedCaller).toBe(true);
    expect(firstWispWaypointIndexes.length).toBeGreaterThan(0);
    for (const wpIdx of firstWispWaypointIndexes) {
      expect(wpIdx).toBeGreaterThanOrEqual(2);
    }
  });

  it('[Audit2 BUG-4] preserves +25% Tower Hex damage amp for in-flight projectiles and lingering zones after source enemy dies', () => {
    let hexerId = 0;
    let hexedTowerId = 0;
    let deadEnemyId = 0;
    let firedOrphans = false;
    const orphanDamages: number[] = [];

    const world = new SimWorld({
      seed: 4204,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 7) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          hero.pos.x = 600;
          hero.pos.y = 1560;
          if (!hero.isPlayer) return;

          // Keep all ally towers healthy and pause tower auto-attacks once hexer arrives
          for (const u of ctx.world.units) {
            if (u.kind === 'tower' && u.alive) {
              const tw = ctx.getUnit(u.id)!;
              tw.hp = tw.maxHp;
              if (hexerId > 0) tw.attackCooldownTicks = 999;
            }
          }

          if (hexerId === 0) {
            const hexer = ctx.world.units.find((u) => u.alive && isSpireHexer(u));
            if (hexer) {
              hexerId = hexer.id;
              const tower = ctx.world.units.find(
                (u) => u.kind === 'tower' && u.alive && u.lane === hexer.lane && u.towerTier === 'outer',
              );
              if (tower) {
                hexedTowerId = tower.id;
                const hRef = ctx.getUnit(hexer.id)!;
                hRef.pos.x = tower.pos.x;
                hRef.pos.y = tower.pos.y - 160;
                hRef.hp = hRef.maxHp;
              }
            }
            return;
          }

          if (!firedOrphans && hexedTowerId > 0) {
            const hasHexDebuff = ctx.world.zones.some(
              (z) => z.label === '塔基蚀弱' && z.sourceId === hexedTowerId,
            );
            if (hasHexDebuff) {
              const tower = ctx.world.units.find((u) => u.id === hexedTowerId && u.alive)!;
              const otherEnemy = ctx.world.units.find(
                (u) => u.alive && u.team === 'enemy' && u.kind === 'minion' && u.id !== hexerId,
              );
              const sourceEnemy = otherEnemy ?? ctx.world.units.find((u) => u.id === hexerId && u.alive);
              if (sourceEnemy) {
                firedOrphans = true;
                deadEnemyId = sourceEnemy.id;
                // Spawn an in-flight enemy projectile (hits ~20 ticks later) and enemy DPS zone (ticks at 15 ticks)
                ctx.spawnProjectile({
                  team: 'enemy',
                  sourceId: sourceEnemy.id,
                  targetId: tower.id,
                  pos: { x: tower.pos.x, y: tower.pos.y - 120 },
                  vel: { x: 0, y: 240 },
                  speed: 240,
                  radius: 5,
                  damage: 100,
                  damageType: 'true',
                  ttlTicks: 90,
                  color: 0xff4466,
                });
                ctx.spawnZone({
                  team: 'enemy',
                  sourceId: sourceEnemy.id,
                  pos: { x: tower.pos.x, y: tower.pos.y },
                  radius: 80,
                  remainingTicks: 20,
                  totalTicks: 20,
                  color: 0xff4466,
                  dps: 400, // 400 * 0.25 = 100 base damage per 15-tick pulse
                  damageType: 'true',
                  isDangerToPlayer: true,
                });
                // Kill sourceEnemy immediately so cleanupDeadMinions removes it from unitById before impact!
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: sourceEnemy.id,
                  amount: 999999,
                  damageType: 'true',
                });
              }
            }
          }
        },
      },
    });

    for (let guard = 0; guard < 120000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 7 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    for (let t = 0; t < 55 * SIM_TICK_RATE; t++) {
      const evs = world.step();
      if (firedOrphans) {
        for (const ev of evs) {
          if (ev.type === 'damage' && ev.targetId === hexedTowerId && ev.sourceId === deadEnemyId) {
            orphanDamages.push(ev.amount);
          }
        }
        if (orphanDamages.length >= 2) break;
      }
    }

    expect(firedOrphans).toBe(true);
    expect(orphanDamages.length).toBeGreaterThanOrEqual(2);
    for (const dmg of orphanDamages) {
      expect(dmg).toBeCloseTo(100 * SPIRE_HEX_DAMAGE_AMP, 3);
    }
  });

  it('[Audit2 BUG-5] compacts statuses in-place without steady-state array reallocations and resets laneAlerts scratch cleanly', () => {
    const unit: UnitState = {
      id: 1,
      kind: 'minion',
      team: 'enemy',
      name: '测试兵',
      pos: { x: 600, y: 500 },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 12,
      hp: 500,
      maxHp: 500,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 10,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackRange: 50,
      moveSpeed: 100,
      attackSpeed: 1,
      attackCooldownTicks: 0,
      alive: true,
      flying: false,
      lane: 'mid',
      accentColor: 0xffffff,
      statuses: [
        { id: 's1', kind: 'haste', sourceId: 1, remainingTicks: 5, magnitude: 0.2 },
        { id: 's2', kind: 'burn', sourceId: 9, remainingTicks: 31, magnitude: 40 },
      ],
    };
    const originalRef = unit.statuses;
    let burnTotal = 0;

    // Tick 1: neither status expires -> must keep the exact same statuses array reference!
    tickUnitStatuses(unit, (_src, dmg) => {
      burnTotal += dmg;
    });
    expect(unit.statuses).toBe(originalRef);
    expect(unit.statuses).toHaveLength(2);
    expect(burnTotal).toBe(0);

    // Add a depleted shield and tick until haste expires and burn ticks at tick 30
    unit.statuses.push({ id: 's3', kind: 'shield', sourceId: 1, remainingTicks: 10, magnitude: 0 });
    for (let i = 0; i < 29; i++) {
      tickUnitStatuses(unit, (_src, dmg) => {
        burnTotal += dmg;
      });
    }
    expect(unit.statuses).toBe(originalRef);
    expect(unit.statuses.map((s) => s.id)).toEqual(['s2']);
    expect(burnTotal).toBeCloseTo(20, 5);

    // LaneAlerts scratch reuse must not retain stale enemyYs across calls
    const world = new SimWorld({ seed: 4205, mode: 'standard_three_lane' });
    const tracker = createLaneAlertTracker();
    const baseView = world.getWorldView();
    const withEnemyView = {
      ...baseView,
      units: [
        ...baseView.units,
        {
          ...unit,
          id: 9999,
          pos: { x: 600, y: 1500 },
          lane: 'mid' as const,
        },
      ],
    };
    const alertWithEnemy = evaluateLaneAlerts(withEnemyView, tracker);
    expect(alertWithEnemy.mid.isLeaking).toBe(true);
    expect(alertWithEnemy.mid.leakingEnemyCount).toBe(1);

    const alertCleared = evaluateLaneAlerts(baseView, tracker);
    expect(alertCleared.mid.isLeaking).toBe(false);
    expect(alertCleared.mid.leakingEnemyCount).toBe(0);
  });

  it('[Audit2 BUG-6] dead taunter ghost taunt does not block or interrupt Spire-Hexer or Rift Caller channels', () => {
    let callerTested = false;
    let callerSummoned = false;
    let sawCallerInterrupt = false;

    const world = new SimWorld({
      seed: 4206,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 8) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          if (!hero.isPlayer) return;
          hero.pos.x = 120;
          hero.pos.y = 1560;
          for (const u of ctx.world.units) {
            if (!u.alive) continue;
            if (u.kind === 'tower') {
              const tw = ctx.getUnit(u.id)!;
              tw.attackCooldownTicks = 999;
            }
            if (u.kind === 'minion' && !isRiftCaller(u) && !isRiftWisp(u)) {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }
          const caller = ctx.world.units.find((u) => u.alive && isRiftCaller(u));
          if (!caller) return;

          const cRef = ctx.getUnit(caller.id)!;
          if (cRef.pos.y < 360) {
            cRef.pos.y = 380;
          }

          const hasPortal = ctx.world.zones.some(
            (z) => z.label === '唤潮裂隙' && z.sourceId === caller.id,
          );
          if (hasPortal && !callerTested) {
            const companion = ctx.world.units.find((u) => u.kind === 'hero' && !u.isPlayer && u.alive);
            if (companion) {
              callerTested = true;
              // Apply taunt from companion AND kill companion on the same tick -> ghost taunt!
              ctx.applyStatus(caller.id, {
                kind: 'taunt',
                sourceId: companion.id,
                remainingTicks: 120,
                magnitude: 1,
              });
              ctx.applyDamage({
                sourceId: caller.id,
                targetId: companion.id,
                amount: 999999,
                damageType: 'true',
              });
            }
          }
        },
      },
    });

    for (let guard = 0; guard < 120000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 8 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    for (let t = 0; t < 6 * SIM_TICK_RATE + RIFT_CALLER_CHANNEL_TICKS + SPIRE_HEX_CHANNEL_TICKS; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      if (v.zones.some((z) => z.label === '唤潮打断')) {
        sawCallerInterrupt = true;
      }
      if (callerTested && v.units.some((u) => u.alive && isRiftWisp(u))) {
        callerSummoned = true;
        break;
      }
    }

    expect(callerTested).toBe(true);
    expect(sawCallerInterrupt).toBe(false);
    expect(callerSummoned).toBe(true);
  });

  it('[Audit2 BUG-7] computeWorldDigest captures unit armor/waypointIndex/name and Phase-3 zero-dps zone fields', () => {
    const world = new SimWorld({ seed: 4207, mode: 'standard_three_lane' });
    const baseView = world.getWorldView();
    const baseZone = {
      id: 9001,
      team: 'enemy' as const,
      sourceId: 1,
      pos: { x: 600, y: 620 },
      radius: 48,
      remainingTicks: 60,
      totalTicks: 90,
      color: 0xff3b5c,
      dps: 0,
      detonateDamage: 0,
      slowMagnitude: 0,
      detonateRootTicks: 0,
      isDangerToPlayer: true,
      label: '蚀塔咏唱',
    };
    const viewWithZone = { ...baseView, zones: [...baseView.zones, baseZone] };
    const digestBase = computeWorldDigest(viewWithZone);

    // 1. Unit armor / waypointIndex / name mutations must change digest
    const mutatedArmor = {
      ...viewWithZone,
      units: viewWithZone.units.map((u) =>
        u.id === viewWithZone.playerHeroId ? { ...u, armor: u.armor + 15 } : u,
      ),
    };
    const mutatedWp = {
      ...viewWithZone,
      units: viewWithZone.units.map((u) =>
        u.id === viewWithZone.playerHeroId ? { ...u, waypointIndex: 3 } : u,
      ),
    };
    const mutatedName = {
      ...viewWithZone,
      units: viewWithZone.units.map((u) =>
        u.id === viewWithZone.playerHeroId ? { ...u, name: '夜潮蚀塔使' } : u,
      ),
    };
    expect(computeWorldDigest(mutatedArmor)).not.toBe(digestBase);
    expect(computeWorldDigest(mutatedWp)).not.toBe(digestBase);
    expect(computeWorldDigest(mutatedName)).not.toBe(digestBase);

    // 2. Phase-3 zero-dps zone mutations (label, radius, slowMagnitude, isDangerToPlayer) must change digest
    const mutatedZoneLabel = {
      ...viewWithZone,
      zones: viewWithZone.zones.map((z) => (z.id === 9001 ? { ...z, label: '唤潮裂隙' } : z)),
    };
    const mutatedZoneRadius = {
      ...viewWithZone,
      zones: viewWithZone.zones.map((z) => (z.id === 9001 ? { ...z, radius: 72 } : z)),
    };
    const mutatedZoneDanger = {
      ...viewWithZone,
      zones: viewWithZone.zones.map((z) =>
        z.id === 9001 ? { ...z, isDangerToPlayer: false } : z,
      ),
    };
    const mutatedZoneSlow = {
      ...viewWithZone,
      zones: viewWithZone.zones.map((z) => (z.id === 9001 ? { ...z, slowMagnitude: 0.35 } : z)),
    };
    expect(computeWorldDigest(mutatedZoneLabel)).not.toBe(digestBase);
    expect(computeWorldDigest(mutatedZoneRadius)).not.toBe(digestBase);
    expect(computeWorldDigest(mutatedZoneDanger)).not.toBe(digestBase);
    expect(computeWorldDigest(mutatedZoneSlow)).not.toBe(digestBase);
  });

  it('[Audit3 BF-R3-1] prevents ranged out-of-leash (>345px) cheese damage & 2-tick oscillation on Woodland Night Beasts', () => {
    const heroSys = createHeroSystem();
    let lairPos = { x: 398, y: 830 };
    let beastId = 0;
    let beastMaxHp = 0;
    let minBeastHpOutOfLeash = Infinity;
    let castCount = 0;
    let phase: 'skip' | 'cheese_poke' | 'engage_then_retreat' = 'skip';
    let engagedDamagedHp = 0;
    let phase2Casts = 0;
    let retreatStartTick = -1;

    const world = new SimWorld({
      seed: 4301,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return undefined;
          if (ctx.world.wave < 6) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return undefined;
          }

          if (!hero.isPlayer) {
            // Keep companions out of the woodland clearing so only Starspark interacts with the Beast
            hero.pos.x = 600;
            hero.pos.y = 1540;
            return undefined;
          }

          // Clear lane enemies so Starspark stays untouched at full HP and full mana
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy') {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }

          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          if (!beast) return undefined;

          if (beastId === 0) {
            beastId = beast.id;
            beastMaxHp = beast.maxHp;
            lairPos = { x: beast.pos.x, y: beast.pos.y };
            phase = 'cheese_poke';
          }

          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) {
            hero.skillCooldownTicks.Q = 0;
            hero.skillCooldownTicks.W = 0;
          }

          if (phase === 'cheese_poke') {
            // Stand 390px from lair (> 345px BEAST_LEASH_ATTACKER_RADIUS, inside Starspark Q 495px & W 400px!)
            const dirX = lairPos.x < 600 ? 1 : -1;
            hero.pos.x = lairPos.x + dirX * 390;
            hero.pos.y = lairPos.y;
            if (ctx.world.tick % 20 === 0) {
              castCount += 1;
              return [
                {
                  type: 'cast_skill',
                  heroId: hero.id,
                  slot: castCount % 2 === 1 ? 'Q' : 'W',
                  targetPos: { x: beast.pos.x, y: beast.pos.y },
                },
              ];
            }
          } else if (phase === 'engage_then_retreat') {
            const dirX = lairPos.x < 600 ? 1 : -1;
            if (engagedDamagedHp === 0) {
              // Step INSIDE 345px leash (260px), cast 2 Qs to deal >150 dmg + apply 4s burn, then retreat
              hero.pos.x = lairPos.x + dirX * 260;
              hero.pos.y = lairPos.y;
              heroSys.hooks.onHeroTick?.(ctx, hero);
              if (beast.hp <= beast.maxHp - 150) {
                engagedDamagedHp = beast.hp;
                retreatStartTick = ctx.world.tick;
                hero.pos.x = lairPos.x + dirX * 395;
                hero.pos.y = lairPos.y;
                return undefined;
              }
              if (phase2Casts < 2 && ctx.world.tick % 15 === 0) {
                phase2Casts += 1;
                return [
                  {
                    type: 'cast_skill',
                    heroId: hero.id,
                    slot: 'Q',
                    targetPos: { x: beast.pos.x, y: beast.pos.y },
                  },
                ];
              }
              return undefined;
            }
            // Retreat past 345px leash (395px) while Starspark 4s burn is still ticking
            hero.pos.x = lairPos.x + dirX * 395;
            hero.pos.y = lairPos.y;
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let guard = 0; guard < 90000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 6 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }

    // Phase 1: 180 ticks of Starspark Q/W poking from 390px (> 345px leash)
    for (let t = 0; t < 180; t++) {
      world.step();
      const b = world.getReadOnlyWorldView().units.find((u) => u.id === beastId);
      if (b && b.hp < minBeastHpOutOfLeash) {
        minBeastHpOutOfLeash = b.hp;
      }
    }

    expect(beastId).toBeGreaterThan(0);
    expect(castCount).toBeGreaterThanOrEqual(6);
    // Out-of-leash ranged poking must NOT whittle down or cheese-kill the dormant Beast!
    expect(minBeastHpOutOfLeash).toBeCloseTo(beastMaxHp, 1);

    // Phase 2: Legitimate engage inside 260px deals damage, then retreating to 395px lets Beast cleanly heal back
    phase = 'engage_then_retreat';
    for (let t = 0; t < 240; t++) {
      world.step();
    }
    const beastAfterRetreat = world.getReadOnlyWorldView().units.find((u) => u.id === beastId)!;
    expect(engagedDamagedHp).toBeGreaterThan(0);
    expect(engagedDamagedHp).toBeLessThan(beastMaxHp - 20);
    expect(retreatStartTick).toBeGreaterThan(0);
    expect(beastAfterRetreat.hp).toBeGreaterThan(engagedDamagedHp + 100);
  });

  it('[Audit4 R4-BUG-1] blocks out-of-leash status/pull on dormant Beast and blocks stun/pull on returning Beast', () => {
    const heroSys = createHeroSystem();
    let beastId = 0;
    let lairPos = { x: 0, y: 0 };
    let stage: 'wait' | 'tidebreaker_pull' | 'starspark_status' | 'returning_cc' = 'wait';
    let pullCastDone = false;
    let statusCastDone = false;
    let forcedReturning = false;
    let returningAppliedStun = false;
    let posAfterPull = { x: 0, y: 0 };
    let statusesAfterPullCount = -1;
    let dormantAfterPull = false;
    let statusesAfterStarsparkCount = -1;
    let returningDistBeforePull = 0;
    let returningDistAfterPull = 0;
    let returningStunCount = -1;

    const world = new SimWorld({
      seed: 44011,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'starspark', 'ironwall'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') {
            return heroSys.hooks.onHeroTick?.(ctx, hero);
          }
          if (ctx.world.wave < 6) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return heroSys.hooks.onHeroTick?.(ctx, hero);
          }

          // Clear lane enemies and keep ironwall parked safely at base
          if (hero.isPlayer) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
          }
          if (hero.heroId === 'ironwall') {
            hero.pos.x = 600;
            hero.pos.y = 1560;
            return undefined;
          }

          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          if (!beast) return undefined;

          if (beastId === 0) {
            beastId = beast.id;
            lairPos = { x: beast.pos.x, y: beast.pos.y };
            stage = 'tidebreaker_pull';
          }

          const dirX = lairPos.x < 600 ? 1 : -1;
          hero.level = 6;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) {
            hero.skillCooldownTicks.Q = 0;
            hero.skillCooldownTicks.W = 0;
            hero.skillCooldownTicks.E = 0;
            hero.skillCooldownTicks.R = 0;
          }

          if (stage === 'tidebreaker_pull') {
            if (hero.heroId === 'starspark') {
              hero.pos.x = 600;
              hero.pos.y = 1560;
              return undefined;
            }
            // Stand 352px away (> 345px BEAST_LEASH_ATTACKER_RADIUS, inside Tidebreaker E 380px range)
            hero.pos.x = lairPos.x + dirX * 352;
            hero.pos.y = lairPos.y;
            if (!pullCastDone) {
              pullCastDone = true;
              return [
                {
                  type: 'cast_skill',
                  heroId: hero.id,
                  slot: 'E',
                  targetPos: { x: beast.pos.x, y: beast.pos.y },
                },
              ];
            }
            return heroSys.hooks.onHeroTick?.(ctx, hero);
          }

          if (stage === 'starspark_status') {
            if (hero.heroId === 'tidebreaker') {
              hero.pos.x = 600;
              hero.pos.y = 1560;
              return undefined;
            }
            // Stand 400px away (> 345px leash, inside Starspark Q 495px / W 400px / R 560px)
            hero.pos.x = lairPos.x + dirX * 400;
            hero.pos.y = lairPos.y;
            if (!statusCastDone) {
              statusCastDone = true;
              return [
                {
                  type: 'cast_skill',
                  heroId: hero.id,
                  slot: 'W',
                  targetPos: { x: beast.pos.x, y: beast.pos.y },
                },
              ];
            }
            return heroSys.hooks.onHeroTick?.(ctx, hero);
          }

          if (stage === 'returning_cc') {
            if (hero.heroId === 'starspark') {
              hero.pos.x = 600;
              hero.pos.y = 1560;
              return undefined;
            }
            if (!forcedReturning) {
              // Step inside clearing to engage legitimately, damage beast, then force leash break -> returning
              hero.pos.x = lairPos.x + dirX * 150;
              hero.pos.y = lairPos.y;
              ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 120, damageType: 'physical' });
              const bRef = ctx.getUnit(beast.id)!;
              bRef.pos.x = lairPos.x + dirX * 260; // > BEAST_LEASH_SELF_RADIUS (245px) -> triggers returning on tickSingleBeast
              bRef.pos.y = lairPos.y;
              forcedReturning = true;
              return undefined;
            }
            // Park Tidebreaker at safe distance and try to stun + yank the returning Beast further out
            hero.pos.x = lairPos.x + dirX * 380;
            hero.pos.y = lairPos.y;
            if (!returningAppliedStun) {
              returningAppliedStun = true;
              returningDistBeforePull = Math.hypot(beast.pos.x - lairPos.x, beast.pos.y - lairPos.y);
              ctx.applyStatus(beast.id, {
                kind: 'stun',
                sourceId: hero.id,
                remainingTicks: 90,
                magnitude: 1,
              });
              ctx.displaceUnit?.(beast.id, { x: dirX * 120, y: 0 });
              returningDistAfterPull = Math.hypot(beast.pos.x - lairPos.x, beast.pos.y - lairPos.y);
              returningStunCount = beast.statuses.filter((s) => s.kind === 'stun').length;
            }
            return undefined;
          }

          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let guard = 0; guard < 90000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 6 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }

    // Sub-case A: Tidebreaker E from 352px away must NOT yank or debuff dormant Beast
    for (let t = 0; t < 15; t++) {
      world.step();
    }
    const beastA = world.getReadOnlyWorldView().units.find((u) => u.id === beastId)!;
    posAfterPull = { x: beastA.pos.x, y: beastA.pos.y };
    statusesAfterPullCount = beastA.statuses.length;
    dormantAfterPull = isDormantNeutralBeast(beastA);

    expect(Math.hypot(posAfterPull.x - lairPos.x, posAfterPull.y - lairPos.y)).toBeLessThan(1);
    expect(statusesAfterPullCount).toBe(0);
    expect(dormantAfterPull).toBe(true);

    // Sub-case B: Starspark W from 400px away must NOT attach slow/burn onto dormant Beast
    stage = 'starspark_status';
    for (let t = 0; t < 20; t++) {
      world.step();
    }
    const beastB = world.getReadOnlyWorldView().units.find((u) => u.id === beastId)!;
    statusesAfterStarsparkCount = beastB.statuses.length;
    expect(statusesAfterStarsparkCount).toBe(0);

    // Sub-case C: Returning Beast must ignore hostile stun & outward pull and walk home cleanly
    stage = 'returning_cc';
    for (let t = 0; t < 180; t++) {
      world.step();
    }
    const beastC = world.getReadOnlyWorldView().units.find((u) => u.id === beastId)!;
    expect(returningStunCount).toBe(0);
    expect(returningDistAfterPull).toBeLessThanOrEqual(returningDistBeforePull + 0.5);
    expect(Math.hypot(beastC.pos.x - lairPos.x, beastC.pos.y - lairPos.y)).toBeLessThan(20);
  });

  it('[Audit5 R5-BUG-1] prevents melee Woodland Beasts from stalling against leash wall (340px rejected, 310px reachable)', () => {
    let beastId = 0;
    let lairPos = { x: 0, y: 0 };
    let stage: 'wait' | 'poke_340' | 'fight_310' = 'wait';
    let dmgAt340 = 0;
    let dmgAt310 = 0;
    let heroHpBeforeFight = 0;
    let heroMinHpDuringFight = Infinity;

    const world = new SimWorld({
      seed: 45011,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 6) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          if (!hero.isPlayer) {
            hero.pos.x = 600;
            hero.pos.y = 1560;
            return;
          }
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy') {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }
          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          if (!beast) return;
          if (beastId === 0) {
            beastId = beast.id;
            lairPos = { x: beast.pos.x, y: beast.pos.y };
            stage = 'poke_340';
          }
          const dirX = lairPos.x < 600 ? 1 : -1;
          if (stage === 'poke_340') {
            hero.pos.x = lairPos.x + dirX * 340;
            hero.pos.y = lairPos.y;
            if (ctx.world.tick % 20 === 0) {
              dmgAt340 += ctx.applyDamage({
                sourceId: hero.id,
                targetId: beast.id,
                amount: 60,
                damageType: 'physical',
                sourceKind: 'basic_attack',
              });
            }
          } else if (stage === 'fight_310') {
            hero.pos.x = lairPos.x + dirX * 310;
            hero.pos.y = lairPos.y;
            if (heroHpBeforeFight === 0) {
              heroHpBeforeFight = hero.hp;
            }
            if (hero.hp < heroMinHpDuringFight) {
              heroMinHpDuringFight = hero.hp;
            }
            if (ctx.world.tick % 25 === 0) {
              dmgAt310 += ctx.applyDamage({
                sourceId: hero.id,
                targetId: beast.id,
                amount: 40,
                damageType: 'physical',
                sourceKind: 'basic_attack',
              });
            }
          }
        },
      },
    });

    for (let guard = 0; guard < 90000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 6 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }

    // At 340px (> 315px BEAST_LEASH_ATTACKER_RADIUS): dormant Beast rejects damage & stays unengaged
    for (let t = 0; t < 60; t++) {
      world.step();
    }
    expect(beastId).toBeGreaterThan(0);
    expect(dmgAt340).toBe(0);

    // At 310px (<= 315px leash): Beast engages, closes to <= 235px from lair (gap 75px <= 88px reach), and hits hero back!
    stage = 'fight_310';
    for (let t = 0; t < 300; t++) {
      world.step();
    }
    expect(dmgAt310).toBeGreaterThan(0);
    expect(heroMinHpDuringFight).toBeLessThan(heroHpBeforeFight);
  });

  it('[Audit5 R5-BUG-3] non-piercing ally linear skillshots pass through out-of-leash dormant and returning Beasts to hit enemies behind', () => {
    let beastId = 0;
    let lairPos = { x: 0, y: 0 };
    let stage: 'wait' | 'dormant_shot' | 'returning_shot' = 'wait';
    let targetEnemyId = 0;
    let targetHpBeforeDormantShot = 0;
    let targetHpBeforeReturningShot = 0;
    let beastMaxHp = 0;
    let dormantShotFired = false;
    let returningSetupDone = false;
    let returningShotFired = false;

    const world = new SimWorld({
      seed: 45031,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 6) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          if (!hero.isPlayer) {
            hero.pos.x = 600;
            hero.pos.y = 1560;
            return;
          }

          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
          if (!beast || enemies.length === 0) return;

          if (targetEnemyId === 0) {
            targetEnemyId = enemies[0].id;
            enemies[0].maxHp = 2000;
            enemies[0].hp = 2000;
          }
          // Keep only our designated target enemy alive to avoid clutter
          for (const e of enemies) {
            if (e.id !== targetEnemyId) {
              ctx.applyDamage({ sourceId: hero.id, targetId: e.id, amount: 999999, damageType: 'true' });
            }
          }
          const targetEnemy = ctx.getUnit(targetEnemyId);
          if (!targetEnemy || !targetEnemy.alive) return;

          if (beastId === 0) {
            beastId = beast.id;
            beastMaxHp = beast.maxHp;
            lairPos = { x: beast.pos.x, y: beast.pos.y };
            stage = 'dormant_shot';
          }

          const dirX = lairPos.x < 600 ? 1 : -1;
          if (stage === 'dormant_shot') {
            // Hero stands 370px away (> 315px leash); enemy sits 120px on the far side of the dormant Beast
            hero.pos.x = lairPos.x + dirX * 370;
            hero.pos.y = lairPos.y;
            targetEnemy.pos.x = lairPos.x - dirX * 120;
            targetEnemy.pos.y = lairPos.y;
            if (!dormantShotFired) {
              dormantShotFired = true;
              targetHpBeforeDormantShot = targetEnemy.hp;
              ctx.spawnProjectile({
                sourceId: hero.id,
                team: 'ally',
                pos: { x: hero.pos.x, y: hero.pos.y },
                vel: { x: -dirX * 900, y: 0 },
                speed: 900,
                radius: 12,
                targetId: null,
                damage: 250,
                damageType: 'true',
                piercing: false,
                ttlTicks: 90,
                color: 0x62e8ff,
              });
            }
          } else if (stage === 'returning_shot') {
            if (!returningSetupDone) {
              // Legitimately engage Beast inside clearing, then force leash break -> returning
              hero.pos.x = lairPos.x + dirX * 140;
              hero.pos.y = lairPos.y;
              ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 50, damageType: 'true' });
              const bRef = ctx.getUnit(beast.id)!;
              bRef.pos.x = lairPos.x + dirX * 260; // > BEAST_LEASH_SELF_RADIUS (245) -> triggers returning
              bRef.pos.y = lairPos.y;
              returningSetupDone = true;
              return;
            }
            // Place hero on one side and enemy behind the returning Beast, then fire non-piercing shot through Beast
            hero.pos.x = beast.pos.x + dirX * 150;
            hero.pos.y = lairPos.y;
            targetEnemy.pos.x = beast.pos.x - dirX * 110;
            targetEnemy.pos.y = lairPos.y;
            if (!returningShotFired) {
              returningShotFired = true;
              targetHpBeforeReturningShot = targetEnemy.hp;
              ctx.spawnProjectile({
                sourceId: hero.id,
                team: 'ally',
                pos: { x: hero.pos.x, y: hero.pos.y },
                vel: { x: -dirX * 900, y: 0 },
                speed: 900,
                radius: 12,
                targetId: null,
                damage: 250,
                damageType: 'true',
                piercing: false,
                ttlTicks: 60,
                color: 0x62e8ff,
              });
            }
          }
        },
      },
    });

    for (let guard = 0; guard < 90000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 6 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }

    // Sub-case A: shot passes through dormant out-of-leash Beast and damages enemy behind it
    for (let t = 0; t < 45; t++) {
      world.step();
    }
    const vA = world.getReadOnlyWorldView();
    const beastA = vA.units.find((u) => u.id === beastId)!;
    const enemyA = vA.units.find((u) => u.id === targetEnemyId)!;
    expect(beastA.hp).toBeCloseTo(beastMaxHp, 1);
    expect(enemyA.hp).toBeLessThan(targetHpBeforeDormantShot - 200);

    // Sub-case B: shot passes through returning Beast and damages enemy behind it
    stage = 'returning_shot';
    for (let t = 0; t < 40; t++) {
      world.step();
    }
    const vB = world.getReadOnlyWorldView();
    const enemyB = vB.units.find((u) => u.id === targetEnemyId)!;
    expect(returningShotFired).toBe(true);
    expect(enemyB.hp).toBeLessThan(targetHpBeforeReturningShot - 200);
  });

  it('[Audit7 R7-BUG-1] prevents Boss half-plane wing waypoint skip and keeps Duskweaver Veil Shift on the lane polyline with resynced waypointIndex', () => {
    // Sub-case A: Boss laterally displaced 60px east of Left lane wp[3]=(360,1410) at (420,1383) must NOT skip wp[3] -> wp[4]
    let stagedSkip = false;
    let wpAfterSkipStep = -1;
    const worldA = new SimWorld({
      seed: 7101,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 5) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          if (!boss || stagedSkip) return;
          stagedSkip = true;
          const bRef = ctx.getUnit(boss.id)!;
          bRef.lane = 'left';
          bRef.waypointIndex = 3;
          bRef.pos.x = 420;
          bRef.pos.y = 1383;
          // Keep hero far away so Boss evaluates waypoint advancement purely on lane math
          hero.pos.x = 1000;
          hero.pos.y = 1560;
        },
      },
    });
    for (let g = 0; g < 90000; g++) {
      const v = worldA.getReadOnlyWorldView();
      if (v.wave === 5 && v.phase === 'wave') break;
      if (v.phase === 'prep') worldA.enqueueCommand({ type: 'start_wave_early' });
      worldA.step();
    }
    for (let t = 0; t < 20; t++) {
      worldA.step();
      if (stagedSkip) {
        const b = worldA.getReadOnlyWorldView().units.find((u) => u.kind === 'boss' && u.alive);
        if (b) {
          wpAfterSkipStep = b.waypointIndex ?? -1;
          break;
        }
      }
    }
    expect(stagedSkip).toBe(true);
    expect(wpAfterSkipStep).toBe(3);

    // Sub-case B: Wave 10 Duskweaver Veil Shift near Left Inner Tower (368,1412) must retreat along Left lane polyline & resync waypointIndex <= 3
    let stagedVeil = false;
    let shiftedPos: { x: number; y: number } | null = null;
    let shiftedWp = -1;
    const worldB = new SimWorld({
      seed: 7102,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 10) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          if (!boss) return;
          if (!stagedVeil) {
            stagedVeil = true;
            const bRef = ctx.getUnit(boss.id)!;
            bRef.lane = 'left';
            bRef.waypointIndex = 4;
            bRef.pos.x = 368;
            bRef.pos.y = 1412;
            bRef.hp = Math.round(bRef.maxHp * 0.5);
            hero.pos.x = 368;
            hero.pos.y = 1480;
          } else {
            // Keep hero near boss while initial 5s cooldown3Ticks counts down, and keep boss alive
            const bRef = ctx.getUnit(boss.id)!;
            bRef.hp = Math.round(bRef.maxHp * 0.5);
            bRef.pos.x = 368;
            bRef.pos.y = 1412;
            bRef.waypointIndex = 4;
            hero.pos.x = 368;
            hero.pos.y = 1480;
            hero.hp = hero.maxHp;
            hero.attackCooldownTicks = 999;
          }
        },
      },
    });
    for (let g = 0; g < 180000; g++) {
      const v = worldB.getReadOnlyWorldView();
      if (v.wave === 10 && v.phase === 'wave') break;
      if (v.phase === 'prep') worldB.enqueueCommand({ type: 'start_wave_early' });
      worldB.step();
    }
    for (let t = 0; t < 6 * SIM_TICK_RATE; t++) {
      worldB.step();
      const v = worldB.getReadOnlyWorldView();
      if (v.zones.some((z) => z.label === '影幕折跃')) {
        const b = v.units.find((u) => u.kind === 'boss' && u.alive)!;
        shiftedPos = { x: b.pos.x, y: b.pos.y };
        shiftedWp = b.waypointIndex ?? -1;
        break;
      }
    }
    expect(shiftedPos).not.toBeNull();
    // Compute distance from shiftedPos to Left lane polyline segments
    const leftWps = LANE_WAYPOINTS.left;
    let minPolyDist = Infinity;
    for (let k = 0; k < leftWps.length - 1; k++) {
      const a = leftWps[k];
      const b = leftWps[k + 1];
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const abLenSq = abx * abx + aby * aby;
      const tProj = abLenSq <= 1e-12 ? 0 : Math.max(0, Math.min(1, ((shiftedPos!.x - a.x) * abx + (shiftedPos!.y - a.y) * aby) / abLenSq));
      const d = Math.hypot(shiftedPos!.x - (a.x + abx * tProj), shiftedPos!.y - (a.y + aby * tProj));
      if (d < minPolyDist) minPolyDist = d;
    }
    expect(minPolyDist).toBeLessThanOrEqual(8);
    expect(shiftedWp).toBeLessThanOrEqual(3);
  });

  it('[Audit7 R7-BUG-2] ejects rooted minions displaced into a living tower and ejects heroes standing on a finishing tower rebuild', () => {
    let displacedMinionId = 0;
    let midTowerId = 0;
    let midTowerRadius = 28;
    let midTowerPos = { x: 600, y: 620 };
    let stagedDisplace = false;
    let stagedRebuild = false;

    const world = new SimWorld({
      seed: 7103,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          const midTower = ctx.world.units.find(
            (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
          );
          if (!midTower) return;
          midTowerId = midTower.id;
          midTowerRadius = midTower.radius;
          midTowerPos = { x: midTower.pos.x, y: midTower.pos.y };

          if (!stagedDisplace) {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion' && !u.flying);
            if (!enemy) return;
            stagedDisplace = true;
            displacedMinionId = enemy.id;
            const eRef = ctx.getUnit(enemy.id)!;
            eRef.hp = eRef.maxHp;
            // Root enemy next to Mid Outer Tower and forcefully displace it straight onto the tower center
            ctx.applyStatus(enemy.id, { kind: 'root', sourceId: hero.id, remainingTicks: 120, magnitude: 1 });
            ctx.displaceUnit?.(enemy.id, {
              x: midTower.pos.x - eRef.pos.x,
              y: midTower.pos.y - eRef.pos.y,
            });
          } else if (stagedRebuild) {
            // Stand directly on top of the ruined tower plinth as Wave 1 clears and rebuild finishes (1 -> 0)
            hero.pos.x = midTower.pos.x;
            hero.pos.y = midTower.pos.y;
            const twRef = ctx.getUnit(midTower.id)!;
            twRef.alive = false;
            twRef.hp = 0;
            twRef.towerRebuildWavesLeft = 1;
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
          }
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 30; t++) {
      world.step();
      if (stagedDisplace) break;
    }
    const v1 = world.getReadOnlyWorldView();
    const rootedEnemy = v1.units.find((u) => u.id === displacedMinionId)!;
    expect(stagedDisplace).toBe(true);
    expect(Math.hypot(rootedEnemy.pos.x - midTowerPos.x, rootedEnemy.pos.y - midTowerPos.y)).toBeGreaterThanOrEqual(
      midTowerRadius - 0.5,
    );

    // Sub-case B: finish wave while player stands on the rebuilding Mid Outer Tower center
    stagedRebuild = true;
    let rebuiltEventSeen = false;
    for (let t = 0; t < 40 * SIM_TICK_RATE; t++) {
      const evs = world.step();
      if (evs.some((e) => e.type === 'tower_rebuilt' && e.towerId === midTowerId)) {
        rebuiltEventSeen = true;
        break;
      }
    }
    const v2 = world.getReadOnlyWorldView();
    const playerAfterRebuild = v2.units.find((u) => u.id === v2.playerHeroId)!;
    const rebuiltTower = v2.units.find((u) => u.id === midTowerId)!;
    expect(rebuiltEventSeen).toBe(true);
    expect(rebuiltTower.alive).toBe(true);
    expect(
      Math.hypot(playerAfterRebuild.pos.x - rebuiltTower.pos.x, playerAfterRebuild.pos.y - rebuiltTower.pos.y),
    ).toBeGreaterThanOrEqual(rebuiltTower.radius - 0.5);
  });

  it('[Audit7 R7-BUG-3] prevents explicit left-click on out-of-leash or returning Beast from locking hero into 0-damage basic-attack loop', () => {
    let beastId = 0;
    let enemyId = 0;
    let beastStartHp = 0;
    let lairPos = { x: 0, y: 0 };
    let stage: 'out_of_leash' | 'returning' = 'out_of_leash';
    let returningStaged = false;

    const world = new SimWorld({
      seed: 7104,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 6) {
            if (hero.isPlayer) {
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
                }
              }
            }
            return;
          }
          if (!hero.isPlayer) {
            hero.pos.x = 600;
            hero.pos.y = 1560;
            return;
          }
          const beast = ctx.world.units.find((u) => u.kind === 'beast' && u.alive);
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
          if (!beast || enemies.length === 0) return;
          if (beastId === 0) {
            beastId = beast.id;
            beastStartHp = beast.hp;
            lairPos = { x: beast.pos.x, y: beast.pos.y };
            enemyId = enemies[0].id;
            enemies[0].maxHp = 2000;
            enemies[0].hp = 2000;
          }
          for (const e of enemies) {
            if (e.id !== enemyId) {
              ctx.applyDamage({ sourceId: hero.id, targetId: e.id, amount: 999999, damageType: 'true' });
            }
          }
          const targetEnemy = ctx.getUnit(enemyId);
          if (!targetEnemy || !targetEnemy.alive) return;
          const dirX = lairPos.x < 600 ? 1 : -1;

          if (stage === 'out_of_leash') {
            // Windplume stands 330px from lair (> 315px leash) with W range buff (360px), enemy right beside her
            hero.attackRange = 360;
            hero.pos.x = lairPos.x + dirX * 330;
            hero.pos.y = lairPos.y;
            targetEnemy.pos.x = hero.pos.x;
            targetEnemy.pos.y = hero.pos.y + 70;
          } else {
            if (!returningStaged) {
              returningStaged = true;
              hero.pos.x = lairPos.x + dirX * 120;
              hero.pos.y = lairPos.y;
              ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 50, damageType: 'true' });
              const bRef = ctx.getUnit(beast.id)!;
              bRef.pos.x = lairPos.x + dirX * 260; // breaks leash -> returning
              bRef.pos.y = lairPos.y;
              return;
            }
            hero.pos.x = beast.pos.x + dirX * 140;
            hero.pos.y = lairPos.y;
            targetEnemy.pos.x = hero.pos.x;
            targetEnemy.pos.y = hero.pos.y + 70;
          }
        },
      },
    });

    for (let g = 0; g < 90000; g++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 6 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    world.step();
    const playerId = world.getReadOnlyWorldView().playerHeroId;
    // Player explicitly clicks the dormant out-of-leash Beast, then measure direct player damage to the nearby enemy
    world.enqueueCommand({ type: 'basic_attack', heroId: playerId, targetId: beastId });
    const evsA = stepMany(world, 90);
    const playerDmgA = evsA
      .filter((e) => e.type === 'damage' && e.sourceId === playerId && e.targetId === enemyId)
      .reduce((s, e) => s + (e.type === 'damage' ? e.amount : 0), 0);
    const beastAfterA = world.getReadOnlyWorldView().units.find((u) => u.id === beastId)!;
    expect(beastAfterA.hp).toBeCloseTo(beastStartHp, 1);
    expect(playerDmgA).toBeGreaterThan(40);

    // Sub-case B: returning Beast clicked explicitly must NOT suppress attacking the enemy right next to hero
    stage = 'returning';
    stepMany(world, 3); // engage + trigger returning
    world.enqueueCommand({ type: 'basic_attack', heroId: playerId, targetId: beastId });
    const evsB = stepMany(world, 90);
    const playerDmgB = evsB
      .filter((e) => e.type === 'damage' && e.sourceId === playerId && e.targetId === enemyId)
      .reduce((s, e) => s + (e.type === 'damage' ? e.amount : 0), 0);
    expect(playerDmgB).toBeGreaterThan(40);
  });

  it('[Audit7 R7-BUG-7] requires true <=1e-6 Boss shield depletion and honors final-tick Step-6 projectile Crown Shatter', () => {
    let droppedTo70 = false;
    let aegisTick = -1;
    let leftSubOneShield = false;
    let sawPrematureShatter = false;
    let firedFinalTickBolt = false;
    let finalTickShatterHit = 0;
    let measuredFinalHit = false;

    const world = new SimWorld({
      seed: 7105,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 20) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          const boss = ctx.world.units.find((u) => u.kind === 'boss' && u.alive);
          if (!boss) return;
          // Isolate Eclipse Sovereign in far NW corner well outside Left Outer Tower range so stray hits never touch 0.4 shield
          const bRef = ctx.getUnit(boss.id)!;
          bRef.pos.x = 60;
          bRef.pos.y = 320;
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'ally' && (u.kind === 'hero' || u.kind === 'minion')) {
              const aRef = ctx.getUnit(u.id)!;
              aRef.pos.x = 600;
              aRef.pos.y = 1480;
            }
          }

          if (!droppedTo70) {
            droppedTo70 = true;
            ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: boss.maxHp * 0.35, damageType: 'true' });
          } else if (aegisTick < 0 && boss.shield >= 1200) {
            aegisTick = ctx.world.tick - 1; // Aegis activated in Step 5 of previous tick
            // Deal 1599.6 true damage -> leaves 0.4 shield alive! Must NOT prematurely trigger Crown Shatter!
            ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: boss.shield - 0.4, damageType: 'true' });
            leftSubOneShield = true;
          } else if (leftSubOneShield && !firedFinalTickBolt) {
            if (ctx.world.zones.some((z) => z.label === '冠冕碎裂')) {
              sawPrematureShatter = true;
            }
            // On the 300th valid tick (aegisTick + 299), spawn a Step-6 projectile right on the boss to shatter the remaining 0.4 shield!
            if (ctx.world.tick === aegisTick + 5 * SIM_TICK_RATE - 1) {
              firedFinalTickBolt = true;
              ctx.spawnProjectile({
                team: 'ally',
                sourceId: hero.id,
                targetId: boss.id,
                pos: { x: boss.pos.x, y: boss.pos.y },
                vel: { x: 0, y: 0 },
                speed: 900,
                radius: 8,
                damage: 10,
                damageType: 'true',
                ttlTicks: 10,
                color: 0xffe066,
              });
            }
          } else if (firedFinalTickBolt && !measuredFinalHit && ctx.world.tick >= aegisTick + 5 * SIM_TICK_RATE + 1) {
            measuredFinalHit = true;
            finalTickShatterHit = ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: 200,
              damageType: 'true',
            });
          }
        },
      },
    });

    for (let g = 0; g < 260000; g++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 20 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    for (let t = 0; t < 400; t++) {
      world.step();
      if (measuredFinalHit) break;
    }

    expect(leftSubOneShield).toBe(true);
    expect(sawPrematureShatter).toBe(false);
    expect(firedFinalTickBolt).toBe(true);
    expect(measuredFinalHit).toBe(true);
    expect(finalTickShatterHit).toBeCloseTo(250, 1); // +25% Crown Shatter granted on final valid tick!
  });

  it('[Audit7 R7-BUG-9b] updates zoneCreatedTick when refreshing an active Tower Hex zone so it lasts the full 240 ticks', () => {
    let hexerId = 0;
    let towerId = 0;
    let firstAppliedTick = -1;
    let refreshedTick = -1;
    let spawnedSecondHexer = false;

    const world = new SimWorld({
      seed: 7106,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave < 7) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          hero.pos.x = 600;
          hero.pos.y = 1560;
          for (const u of ctx.world.units) {
            if (u.kind === 'tower' && u.alive) {
              const tw = ctx.getUnit(u.id)!;
              tw.hp = tw.maxHp;
              tw.attackCooldownTicks = 999;
            }
          }
          if (hexerId === 0) {
            const hexer = ctx.world.units.find((u) => u.alive && isSpireHexer(u));
            if (hexer) {
              hexerId = hexer.id;
              const tw = ctx.world.units.find(
                (u) => u.kind === 'tower' && u.alive && u.lane === hexer.lane && u.towerTier === 'outer',
              );
              if (tw) {
                towerId = tw.id;
                const hRef = ctx.getUnit(hexer.id)!;
                hRef.pos.x = tw.pos.x;
                hRef.pos.y = tw.pos.y - 160;
                hRef.hp = hRef.maxHp;
              }
            }
          } else if (towerId > 0 && firstAppliedTick > 0 && !spawnedSecondHexer) {
            // Re-position hexer and fast-forward its cooldown by checking when zone refreshes via natural 2nd channel
            // or directly clear hexer's attack/channel cooldown so it re-channels while the 240-tick zone is still active
            spawnedSecondHexer = true;
          }
        },
      },
    });

    for (let g = 0; g < 120000; g++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 7 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }

    // Let first Spire-Hexer complete its first channel
    for (let t = 0; t < 40 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      const zn = v.zones.find((z) => z.label === '塔基蚀弱' && z.sourceId === towerId);
      if (zn) {
        firstAppliedTick = v.tick;
        break;
      }
    }
    expect(firstAppliedTick).toBeGreaterThan(0);

    // Step 10 ticks so remainingTicks drops below 240, then force hexer cooldown to 0 so it re-channels while zone is active!
    stepMany(world, 10);
    const internals = world as unknown as { hexerCooldownTicks: Map<number, number> };
    internals.hexerCooldownTicks.set(hexerId, 0);

    for (let t = 0; t < SPIRE_HEX_CHANNEL_TICKS + 15; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      const zn = v.zones.find((z) => z.label === '塔基蚀弱' && z.sourceId === towerId);
      if (zn && zn.remainingTicks >= 239 && v.tick > firstAppliedTick + 20) {
        refreshedTick = v.tick;
        break;
      }
    }
    expect(refreshedTick).toBeGreaterThan(firstAppliedTick);
    // On refreshedTick itself, remainingTicks MUST still be full 240 (not immediately decremented to 239 on the refresh tick!)
    const znOnRefresh = world
      .getReadOnlyWorldView()
      .zones.find((z) => z.label === '塔基蚀弱' && z.sourceId === towerId)!;
    expect(znOnRefresh.remainingTicks).toBe(4 * SIM_TICK_RATE);
  });

  it('[Audit7 R7-BUG-10] captures velocity/derived stats/projectile hitIds/zone metadata in computeWorldDigest and breaks equidistant Spire-Hexer ties by lowest tower ID', () => {
    const world = new SimWorld({
      seed: 7107,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const viewRich = {
      ...baseView,
      projectiles: [
        {
          id: 901,
          sourceId: baseView.playerHeroId,
          team: 'ally' as const,
          pos: { x: 600, y: 700 },
          vel: { x: 100, y: -200 },
          speed: 223,
          radius: 8,
          targetId: null,
          damage: 50,
          damageType: 'physical' as const,
          piercing: true,
          hitIds: [11],
          aoeRadius: 60,
          ttlTicks: 30,
          color: 0xffffff,
        },
      ],
      zones: [
        {
          id: 902,
          sourceId: baseView.playerHeroId,
          team: 'ally' as const,
          pos: { x: 600, y: 700 },
          radius: 120,
          remainingTicks: 30,
          totalTicks: 60,
          color: 0xffffff,
          isDangerToPlayer: false,
          label: '测试区',
        },
      ],
    };
    const baseDigest = computeWorldDigest(viewRich);

    // Mutate projectile vel, aoeRadius, hitIds
    expect(
      computeWorldDigest({
        ...viewRich,
        projectiles: [{ ...viewRich.projectiles[0], vel: { x: 200, y: -200 } }],
      }),
    ).not.toBe(baseDigest);
    expect(
      computeWorldDigest({
        ...viewRich,
        projectiles: [{ ...viewRich.projectiles[0], hitIds: [11, 12] }],
      }),
    ).not.toBe(baseDigest);
    expect(
      computeWorldDigest({
        ...viewRich,
        projectiles: [{ ...viewRich.projectiles[0], aoeRadius: 90 }],
      }),
    ).not.toBe(baseDigest);

    // Mutate zone totalTicks & team
    expect(
      computeWorldDigest({
        ...viewRich,
        zones: [{ ...viewRich.zones[0], totalTicks: 90 }],
      }),
    ).not.toBe(baseDigest);
    expect(
      computeWorldDigest({
        ...viewRich,
        zones: [{ ...viewRich.zones[0], team: 'enemy' as const }],
      }),
    ).not.toBe(baseDigest);

    // Mutate hero vel & derived stat armorPen & activeLanes
    const mutatedHeroUnits = viewRich.units.map((u) =>
      u.id === viewRich.playerHeroId ? { ...u, vel: { x: 50, y: 0 } } : u,
    );
    expect(computeWorldDigest({ ...viewRich, units: mutatedHeroUnits })).not.toBe(baseDigest);
    const mutatedPenUnits = viewRich.units.map((u) =>
      u.id === viewRich.playerHeroId ? { ...u, armorPen: 25 } : u,
    );
    expect(computeWorldDigest({ ...viewRich, units: mutatedPenUnits })).not.toBe(baseDigest);
    expect(computeWorldDigest({ ...viewRich, activeLanes: ['mid'] })).not.toBe(baseDigest);

    // Spire-Hexer deterministic equidistant tie-breaker: reversed allyStructuresScratch order must still pick lowest tower.id
    const twLow = baseView.units.find((u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer')!;
    const twHigh = baseView.units.find((u) => u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer')!;
    const lowerId = Math.min(twLow.id, twHigh.id);
    const runHexerTieCheck = (reverseOrder: boolean): number => {
      const w = new SimWorld({
        seed: 7108,
        mode: 'standard_three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
      });
      const raw = w as unknown as {
        units: UnitState[];
        allyStructuresScratch: UnitState[];
        updateSpireHexer: (hexer: UnitState) => boolean;
        hexerChannels: Map<number, { targetTowerId: number; remainingTicks: number; zoneId: number }>;
      };
      const tA = raw.units.find((u) => u.id === twLow.id)!;
      const tB = raw.units.find((u) => u.id === twHigh.id)!;
      // Place both towers equidistant (150px) from a mid-lane Hexer
      tA.pos.x = 500;
      tA.pos.y = 600;
      tB.pos.x = 700;
      tB.pos.y = 600;
      raw.allyStructuresScratch = reverseOrder ? [tB, tA] : [tA, tB];
      const fakeHexer: UnitState = {
        ...raw.units[0],
        id: 9999,
        kind: 'minion',
        team: 'enemy',
        lane: 'mid',
        pos: { x: 600, y: 600 },
        vel: { x: 0, y: 0 },
        alive: true,
        statuses: [],
        name: '夜潮蚀塔使',
      };
      raw.updateSpireHexer(fakeHexer);
      return raw.hexerChannels.get(9999)?.targetTowerId ?? -1;
    };
    expect(runHexerTieCheck(false)).toBe(lowerId);
    expect(runHexerTieCheck(true)).toBe(lowerId);
  });

  it('[Audit7 R7-BUG-4] routes towers, linear skillshots, and zones through the spatial grid with bit-identical replay and skips unused companion beacon scans', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 7204,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroSys.hooks,
    });
    const raw = world as unknown as {
      minionTargetGridActive: boolean;
      findNearestEnemyToPoint: (...args: unknown[]) => unknown;
      updateTowers: () => void;
      updateProjectiles: () => void;
      updateZones: () => void;
    };

    let beaconScanCalls = 0;
    const origBeaconScan = raw.findNearestEnemyToPoint.bind(world);
    raw.findNearestEnemyToPoint = (...args: unknown[]) => {
      beaconScanCalls += 1;
      return origBeaconScan(...args);
    };

    let gridActiveInTowers = false;
    let gridActiveInProjectiles = false;
    let gridActiveInZones = false;
    const origTowers = raw.updateTowers.bind(world);
    raw.updateTowers = () => {
      if (raw.minionTargetGridActive) gridActiveInTowers = true;
      origTowers();
    };
    const origProjs = raw.updateProjectiles.bind(world);
    raw.updateProjectiles = () => {
      if (raw.minionTargetGridActive) gridActiveInProjectiles = true;
      origProjs();
    };
    const origZones = raw.updateZones.bind(world);
    raw.updateZones = () => {
      if (raw.minionTargetGridActive) gridActiveInZones = true;
      origZones();
    };

    world.enqueueCommand({ type: 'start_wave_early' });
    const playerId = world.getReadOnlyWorldView().playerHeroId;
    for (let t = 0; t < 240; t++) {
      if (t === 120) {
        world.enqueueCommand({ type: 'cast_skill', heroId: playerId, slot: 'Q', targetPos: { x: 600, y: 400 } });
      }
      world.step();
    }

    // Companion hooks control both companions every tick -> default companion AI must NOT scan all units for Beacon threat
    expect(beaconScanCalls).toBe(0);
    // Spatial target grid must be active across Steps 5f/6 (towers, linear skillshots, slow/DPS zones)
    expect(gridActiveInTowers).toBe(true);
    expect(gridActiveInProjectiles).toBe(true);
    expect(gridActiveInZones).toBe(true);

    // Verify bit-identical replay determinism across the spatial-grid combat run
    const replayLog = world.getReplayLog();
    const replayed = runReplay(
      replayLog,
      world.getReadOnlyWorldView().tick,
      createHeroSystem().hooks,
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(world.getWorldView()),
    );

    // Intra-updateMinions cell-boundary slack: a minion walking y=721 -> y=719 across a 120px cell line
    // while the updateMinions grid is active MUST still be returned by both getUnitsInRadius & getHostileUnitsInRadius!
    const slackRaw = world as unknown as {
      units: UnitState[];
      rebuildMinionTargetGrid: () => void;
      minionTargetGridActive: boolean;
      targetGridDirty: boolean;
      targetGridMoveSlack: number;
      getUnitsInRadius: (pos: { x: number; y: number }, r: number, team?: 'ally' | 'enemy') => UnitState[];
      getHostileUnitsInRadius: (pos: { x: number; y: number }, r: number, attackerTeam: 'ally' | 'enemy') => UnitState[];
    };
    const crossingMinion = slackRaw.units.find((u) => u.alive && u.kind === 'minion' && u.team === 'ally')!;
    crossingMinion.pos.x = 600;
    crossingMinion.pos.y = 721; // cell cy = 6
    slackRaw.rebuildMinionTargetGrid();
    slackRaw.minionTargetGridActive = true;
    slackRaw.targetGridDirty = false;
    slackRaw.targetGridMoveSlack = 12; // TARGET_GRID_MOVE_SLACK during updateMinions
    try {
      // Simulate minion stepping north across the y=720 cell boundary earlier in updateMinionsInner()
      crossingMinion.pos.y = 719; // now in cell cy = 5 while still indexed in bucket cy = 6
      const queryPos = { x: 600, y: 584 }; // 584 + 135 = 719 -> exact radius boundary in cy = 5!
      const viaUnits = slackRaw.getUnitsInRadius(queryPos, 135, 'ally');
      const viaHostile = slackRaw.getHostileUnitsInRadius(queryPos, 135, 'enemy');
      expect(viaUnits.some((u) => u.id === crossingMinion.id)).toBe(true);
      expect(viaHostile.some((u) => u.id === crossingMinion.id)).toBe(true);
    } finally {
      slackRaw.minionTargetGridActive = false;
      slackRaw.targetGridDirty = false;
      slackRaw.targetGridMoveSlack = 0;
    }
  });

  it('[Audit8 P1-1] breaks twin_altar Raider contest stalemate when an ally hero stands on the southern Altar rim (>220px from holding raiders)', () => {
    const world = new SimWorld({
      seed: 20261281,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      wave: number;
      phase: string;
      altarOwner: string;
      altarContested: boolean;
      altarRaiderIds: Set<number>;
      acquireMinionTarget: (minion: UnitState) => UnitState | null;
      rebuildMinionTargetGrid: () => void;
    };

    // Place Wave 2 active combat on twin_altar with an Altar Raider holding at northern rim (600, 738)
    // and player hero standing inside the southern edge of Altar radius 148 at (600, 962) -> dist = 224 > 220!
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    raw.wave = 2;
    raw.phase = 'wave';
    raw.altarOwner = 'neutral';

    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.pos = { x: 600, y: 962 }; // dist to (600, 820) = 142 <= 148 (inside Altar ring!)
    for (const u of raw.units) {
      if (u.kind === 'hero' && u.id !== player.id) {
        u.pos = { x: 200, y: 1500 }; // keep companions away
      }
    }

    const raider: UnitState = {
      id: 995001,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      name: '星坛袭扰兵',
      minionArchetype: 'melee',
      pos: { x: 600, y: 738 }, // dist to (600, 820) = 82 === ALTAR_RAIDER_HOLD_RADIUS; dist to hero = 224 > 220!
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 13,
      hp: 400,
      maxHp: 400,
      mana: 0,
      maxMana: 0,
      shield: 0,
      attackDamage: 30,
      abilityPower: 0,
      armor: 10,
      magicResist: 10,
      attackSpeed: 0.9,
      attackRange: 60,
      moveSpeed: 120,
      attackCooldownTicks: 0,
      alive: true,
      respawnTicks: 0,
      waypointIndex: 1,
      bountyGold: 14,
      bountyXp: 18,
      flying: false,
      accentColor: 0xb85cff,
      statuses: [],
    };
    raw.units.push(raider);
    raw.unitById.set(raider.id, raider);
    raw.altarRaiderIds.add(raider.id);

    // Step 2 ticks so updateAstralAltar sets altarContested = true, then verify Raider acquires and marches south toward player!
    world.step();
    expect(raw.altarContested).toBe(true);
    const startY = raider.pos.y;
    for (let i = 0; i < 15; i++) {
      world.step();
    }
    expect(raider.pos.y).toBeGreaterThan(startY + 5);
  });

  it('[Audit8 P1-2] applies mutator enemyDamageMult (blood_moon 1.14x) inside invulnerable onHeroDamageTaken & damageTaken telemetry', () => {
    const blockedSamples: number[] = [];
    const hooks = {
      onHeroDamageTaken: (
        _ctx: unknown,
        _target: UnitState,
        _source: UnitState | undefined,
        amount: number,
      ) => {
        blockedSamples.push(amount);
      },
    };
    const world = new SimWorld({
      seed: 20261282,
      mode: 'standard_three_lane',
      mutator: 'blood_moon', // enemyDamageMult = 1.14
      heroIds: ['lanternkeeper', 'ironwall', 'windplume'],
      hooks,
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'true' | 'physical' | 'magic';
        sourceKind: 'basic_attack' | 'skill' | 'other';
      }) => number;
    };

    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.statuses.push({
      id: 'invuln-test',
      kind: 'invulnerable',
      sourceId: player.id,
      remainingTicks: 120,
      magnitude: 1,
    });
    const attacker: UnitState = {
      ...player,
      id: 995100,
      kind: 'minion',
      team: 'enemy',
      heroId: undefined,
      isPlayer: false,
      statuses: [],
    };
    raw.units.push(attacker);
    raw.unitById.set(attacker.id, attacker);

    // 100 true damage from enemy under blood_moon (1.14x) -> blockedMitigated MUST be 114, not 100!
    raw.applyDamage({
      sourceId: attacker.id,
      targetId: player.id,
      amount: 100,
      damageType: 'true',
      sourceKind: 'basic_attack',
    });
    expect(blockedSamples).toHaveLength(1);
    expect(blockedSamples[0]).toBeCloseTo(114, 4);
  });

  it('[Audit8 P2-2] applies grove_hunter & blood_moon multipliers consistently to woodland_ambush independent flat true-damage proc', () => {
    const world = new SimWorld({
      seed: 20261283,
      mode: 'standard_three_lane',
      mutator: 'blood_moon', // allyDamageMult = 1.10
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      activeDoctrines: string[];
      activeDoctrineSet: Set<string>;
      doctrineAmbushEmpoweredUntil: Map<number, number>;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'true' | 'physical' | 'magic';
        sourceKind: 'basic_attack' | 'skill' | 'other';
      }) => number;
    };
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    raw.activeDoctrines.push('woodland_ambush', 'grove_hunter');
    raw.activeDoctrineSet.add('woodland_ambush');
    raw.activeDoctrineSet.add('grove_hunter');
    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.level = 5; // base flat ambush true dmg = 65 + 4 * 5 = 85
    raw.doctrineAmbushEmpoweredUntil.set(player.id, world.getReadOnlyWorldView().tick + 300);

    const bossTarget: UnitState = {
      ...player,
      id: 995200,
      kind: 'boss',
      team: 'enemy',
      heroId: undefined,
      isPlayer: false,
      hp: 5000,
      maxHp: 5000,
      armor: 0,
      magicResist: 0,
      shield: 0,
      statuses: [],
    };
    raw.units.push(bossTarget);
    raw.unitById.set(bossTarget.id, bossTarget);

    // Outer hit: 100 true damage * 1.10 (blood_moon) * 1.15 (grove_hunter vs boss) = 126.5
    // Independent flat woodland_ambush proc: 85 * 1.10 * 1.15 = 107.525
    // Total expected HP drop = 126.5 + 107.525 = 234.025 (buggy code dropped multipliers on 85 -> 211.5!)
    raw.applyDamage({
      sourceId: player.id,
      targetId: bossTarget.id,
      amount: 100,
      damageType: 'true',
      sourceKind: 'basic_attack',
    });
    const hpLost = 5000 - bossTarget.hp;
    expect(hpLost).toBeCloseTo(100 * 1.1 * 1.15 + 85 * 1.1 * 1.15, 3);
  });

  it('[Audit9 P1-1] locks cross-module BEAST_BUFF_DAMAGE_MULT (1.18x) contract with createHeroSystem passives (siege_breaker +20% and ambush_edge +15% neither double-scaled nor under-scaled)', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261291,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
      hooks: heroSystem.hooks,
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyStatus: (
        targetId: number,
        effect: { kind: string; sourceId: number; remainingTicks: number; magnitude: number },
      ) => unknown;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'true' | 'physical' | 'magic';
        sourceKind?: 'basic_attack' | 'skill' | 'dot' | 'other';
      }) => number;
    };
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    raw.applyStatus(player.id, {
      kind: 'beast_buff',
      sourceId: player.id,
      remainingTicks: 300,
      magnitude: 0.22,
    });

    // 1) siege_breaker (breaker_greatsword +20% vs siege): 100 base -> 118 + (118 * 0.20 = 23.6) = 141.6 exact
    player.items = ['breaker_greatsword'];
    const siegeTarget: UnitState = {
      ...player,
      id: 996100,
      kind: 'minion',
      minionArchetype: 'siege',
      team: 'enemy',
      heroId: undefined,
      isPlayer: false,
      hp: 5000,
      maxHp: 5000,
      armor: 0,
      magicResist: 0,
      shield: 0,
      statuses: [],
    };
    raw.units.push(siegeTarget);
    raw.unitById.set(siegeTarget.id, siegeTarget);
    raw.applyDamage({
      sourceId: player.id,
      targetId: siegeTarget.id,
      amount: 100,
      damageType: 'true',
      sourceKind: 'basic_attack',
    });
    expect(5000 - siegeTarget.hp).toBeCloseTo(141.6, 4);

    // 2) ambush_edge (night_stiletto +15% vs >70% HP elite): 100 base -> 118 + (118 * 0.15 = 17.7) = 135.7 exact
    player.items = ['night_stiletto'];
    const eliteTarget: UnitState = {
      ...player,
      id: 996101,
      kind: 'minion',
      minionArchetype: 'elite',
      team: 'enemy',
      heroId: undefined,
      isPlayer: false,
      hp: 5000,
      maxHp: 5000,
      armor: 0,
      magicResist: 0,
      shield: 0,
      statuses: [],
    };
    raw.units.push(eliteTarget);
    raw.unitById.set(eliteTarget.id, eliteTarget);
    raw.applyDamage({
      sourceId: player.id,
      targetId: eliteTarget.id,
      amount: 100,
      damageType: 'true',
      sourceKind: 'basic_attack',
    });
    expect(5000 - eliteTarget.hp).toBeCloseTo(135.7, 4);
  });

  it('[Audit9 P1-2] preserves burn DoT source team after dead caster is pruned so blood_moon (1.14x) remains consistent across ticks', () => {
    const world = new SimWorld({
      seed: 20261293,
      mode: 'standard_three_lane',
      mutator: 'blood_moon', // enemyDamageMult = 1.14
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyStatus: (
        targetId: number,
        effect: { kind: string; sourceId: number; remainingTicks: number; magnitude: number },
      ) => unknown;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'true' | 'physical' | 'magic';
        sourceKind?: 'basic_attack' | 'skill' | 'dot' | 'other';
      }) => number;
    };
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    // Park player safely at Beacon with 0 MR & 0 regen so burn damage is exact and isolated
    player.pos = { x: BEACON_POS.x, y: BEACON_POS.y };
    player.hp = 2000;
    player.maxHp = 2000;
    player.hpRegen = 0;
    player.magicResist = 0;
    player.shield = 0;

    // Create an enemy caster (minion/boss) far away so it won't basic-attack player, then apply burn (40 dps -> 20 base / 30 ticks)
    const enemyCaster: UnitState = {
      ...player,
      id: 996200,
      kind: 'minion',
      team: 'enemy',
      heroId: undefined,
      isPlayer: false,
      pos: { x: 600, y: 120 },
      hp: 100,
      maxHp: 100,
      statuses: [],
    };
    raw.units.push(enemyCaster);
    raw.unitById.set(enemyCaster.id, enemyCaster);

    raw.applyStatus(player.id, {
      kind: 'burn',
      sourceId: enemyCaster.id,
      remainingTicks: 90,
      magnitude: 40,
    });

    // Tick 1..30: caster is alive -> tick #1 damage = 20 * 1.14 = 22.8
    const evs1 = stepMany(world, 30);
    const tick1Burn = evs1.find(
      (ev) => ev.type === 'damage' && ev.targetId === player.id && ev.sourceId === enemyCaster.id,
    );
    expect(tick1Burn?.type === 'damage' ? tick1Burn.amount : 0).toBeCloseTo(22.8, 4);

    // Kill enemyCaster and advance 1 tick so cleanupDeadMinions() prunes it from unitById
    raw.applyDamage({
      sourceId: player.id,
      targetId: enemyCaster.id,
      amount: 9999,
      damageType: 'true',
      sourceKind: 'skill',
    });
    const evsPrune = stepMany(world, 1);
    expect(raw.unitById.has(enemyCaster.id)).toBe(false);

    // Advance remaining 29 ticks -> tick #2 burn MUST still apply blood_moon 1.14x = 22.8 (not drop to 20!)
    const evs2 = [...evsPrune, ...stepMany(world, 29)];
    const tick2Burn = evs2.find(
      (ev) => ev.type === 'damage' && ev.targetId === player.id && ev.sourceId === enemyCaster.id,
    );
    expect(tick2Burn?.type === 'damage' ? tick2Burn.amount : 0).toBeCloseTo(22.8, 4);
  });

  it('[Audit9 P1-3] refreshes Twin Altar ally resonance buff across consecutive waves instead of double-stacking +36% AS / +28% MS', () => {
    let phaseStage: 'skip_w1' | 'capture_w2' | 'clear_w2' | 'capture_w3' = 'skip_w1';
    const world = new SimWorld({
      seed: 20261294,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer) {
            // Keep companions at base so only player captures cleanly
            hero.pos.x = BEACON_POS.x;
            hero.pos.y = BEACON_POS.y - 60;
            return;
          }
          if (phaseStage === 'skip_w1' && ctx.world.phase === 'wave' && ctx.world.wave === 1) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          if (phaseStage === 'capture_w2' || phaseStage === 'capture_w3') {
            hero.pos.x = TWIN_ALTAR_SPEC.pos.x;
            hero.pos.y = TWIN_ALTAR_SPEC.pos.y;
            hero.hp = hero.maxHp;
            // Keep altar clear of enemies so capture progresses smoothly
            for (const u of ctx.world.units) {
              if (
                u.alive &&
                u.team === 'enemy' &&
                Math.hypot(u.pos.x - TWIN_ALTAR_SPEC.pos.x, u.pos.y - TWIN_ALTAR_SPEC.pos.y) < 260
              ) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
            return;
          }
          if (phaseStage === 'clear_w2' && ctx.world.phase === 'wave' && ctx.world.wave === 2) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
              }
            }
          }
        },
      },
    });

    // Advance into Wave 2
    for (let guard = 0; guard < 12000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 2 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    expect(world.getReadOnlyWorldView().wave).toBe(2);

    // Capture altar in Wave 2
    phaseStage = 'capture_w2';
    for (let guard = 0; guard < 1200; guard++) {
      world.step();
      if (world.getAltarView()?.owner === 'ally') break;
    }
    expect(world.getAltarView()?.owner).toBe('ally');

    // Immediately clear Wave 2 and start Wave 3 early while Wave 2's 28s resonance buff is still active!
    phaseStage = 'clear_w2';
    for (let guard = 0; guard < 6000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.wave === 3 && v.phase === 'wave') break;
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
    }
    expect(world.getReadOnlyWorldView().wave).toBe(3);

    // Capture altar again in Wave 3 while Wave 2's 28s buff has >15s left
    phaseStage = 'capture_w3';
    for (let guard = 0; guard < 1200; guard++) {
      world.step();
      if (world.getAltarView()?.owner === 'ally') break;
    }
    expect(world.getAltarView()?.owner).toBe('ally');

    const view = world.getWorldView();
    const player = view.units.find((u) => u.id === view.playerHeroId)!;
    const livingTower = view.units.find((u) => u.kind === 'tower' && u.team === 'ally' && u.alive)!;

    const playerAltarHaste = player.statuses.filter(
      (s) => s.kind === 'haste' && s.sourceId === view.beaconId,
    );
    const playerAltarAs = player.statuses.filter(
      (s) => s.kind === 'attack_speed_buff' && s.sourceId === view.beaconId,
    );
    const towerAltarAs = livingTower.statuses.filter(
      (s) => s.kind === 'attack_speed_buff' && s.sourceId === view.beaconId,
    );

    expect(playerAltarHaste).toHaveLength(1);
    expect(playerAltarAs).toHaveLength(1);
    expect(towerAltarAs).toHaveLength(1);
    expect(getEffectiveMoveSpeed(player)).toBeCloseTo(player.moveSpeed * 1.14, 3);
    expect(getEffectiveAttackSpeed(livingTower)).toBeCloseTo(livingTower.attackSpeed * 1.18, 3);
  });

  it('[Audit9 P2-2] refreshes dirty minion target grid inside acquireMinionTarget after mid-tick displaceUnit so subsequent minions acquire the displaced enemy same-tick', () => {
    let displaced = false;
    const world = new SimWorld({
      seed: 20261295,
      mode: 'm0_single_lane',
      hooks: {
        onHeroDamageTaken(ctx, _target, source) {
          if (!displaced && source && source.id === 996301) {
            displaced = true;
            // Knock enemyA from (600, 1200) -> (600, 700), right next to allyMinionB!
            ctx.displaceUnit?.(source.id, { x: 0, y: -500 });
          }
        },
      },
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
    };
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    // Clear existing minions so only our controlled units participate
    for (const u of raw.units) {
      if (u.kind === 'minion') {
        u.alive = false;
        u.hp = 0;
      }
    }
    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.pos = { x: 600, y: 1200 };
    player.hp = 2000;
    player.maxHp = 2000;
    player.attackCooldownTicks = 999;

    // enemyA appears BEFORE allyMinionB in raw.units; hits player on tick -> gets displaced to (600, 700)
    const enemyA: UnitState = {
      ...player,
      id: 996301,
      kind: 'minion',
      minionArchetype: 'melee',
      team: 'enemy',
      lane: 'mid',
      waypointIndex: 2,
      heroId: undefined,
      isPlayer: false,
      pos: { x: 600, y: 1180 },
      hp: 800,
      maxHp: 800,
      attackDamage: 20,
      attackRange: 60,
      attackCooldownTicks: 0,
      statuses: [],
    };
    // allyMinionB sits at (600, 740) (>400px from enemyA's original pos, 40px from landing pos!)
    const allyMinionB: UnitState = {
      ...enemyA,
      id: 996302,
      team: 'ally',
      minionArchetype: 'ranged',
      waypointIndex: 1,
      pos: { x: 600, y: 740 },
      attackDamage: 30,
      attackRange: 180,
      attackCooldownTicks: 0,
      statuses: [],
    };
    raw.units.push(enemyA, allyMinionB);
    raw.unitById.set(enemyA.id, enemyA);
    raw.unitById.set(allyMinionB.id, allyMinionB);

    world.step();
    expect(displaced).toBe(true);
    expect(enemyA.pos.y).toBeCloseTo(680, 1);
    // allyMinionB MUST have acquired & fired at displaced enemyA on the SAME tick (attackCooldownTicks > 0 & projectile spawned)
    expect(allyMinionB.attackCooldownTicks).toBeGreaterThan(0);
    const spawnedShot = world
      .getReadOnlyWorldView()
      .projectiles.some((p) => p.sourceId === allyMinionB.id && p.targetId === enemyA.id);
    expect(spawnedShot).toBe(true);
  });

  it('[Audit9 P2-3] passes sourceKind=skill and AoE originPos on temp_vanguard Q/E so woodland_ambush procs and shieldbearer directional mitigation uses AoE center', () => {
    const world = new SimWorld({
      seed: 20261296,
      mode: 'standard_three_lane',
      // Default fallback temp_vanguard hero (no heroIds / no hooks)
    });
    const raw = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      activeDoctrines: string[];
      activeDoctrineSet: Set<string>;
      doctrineAmbushEmpoweredUntil: Map<number, number>;
    };
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    raw.activeDoctrines.push('woodland_ambush');
    raw.activeDoctrineSet.add('woodland_ambush');

    const player = raw.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.level = 5; // woodland_ambush flat true dmg = 65 + 4 * 5 = 85
    player.mana = player.maxMana;
    player.abilityPower = 0; // Q base magic dmg = 95
    player.attackDamage = 100; // E base phys dmg = 65 + 0.6 * 100 = 125
    player.pos = { x: 600, y: 1220 };
    player.attackCooldownTicks = 999;

    // South-facing shieldbearer north of player on open causeway at (600, 1160) with 0 armor & 0 MR
    const shieldMinion: UnitState = {
      ...player,
      id: 996401,
      kind: 'minion',
      minionArchetype: 'shield',
      team: 'enemy',
      lane: 'mid',
      waypointIndex: 2,
      heroId: undefined,
      isPlayer: false,
      pos: { x: 600, y: 1160 },
      facing: Math.PI / 2, // Facing south toward player
      hp: 3000,
      maxHp: 3000,
      armor: 0,
      magicResist: 0,
      shield: 0,
      moveSpeed: 0,
      attackCooldownTicks: 999,
      statuses: [],
    };
    raw.units.push(shieldMinion);
    raw.unitById.set(shieldMinion.id, shieldMinion);

    // 1) Empower woodland_ambush and cast Q centered BEHIND shieldMinion at (600, 1120)
    raw.doctrineAmbushEmpoweredUntil.set(player.id, world.getReadOnlyWorldView().tick + 300);
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: player.id,
      slot: 'Q',
      targetPos: { x: 600, y: 1120 },
    });
    const evsQ = world.step();
    const qPlayerDmgs = evsQ
      .filter((ev) => ev.type === 'damage' && ev.sourceId === player.id && ev.targetId === shieldMinion.id)
      .map((ev) => (ev.type === 'damage' ? ev.amount : 0));

    // Expected: full unmitigated Q (95, NO 45% front shield reduction!) + woodland_ambush (85) = 180 exact!
    expect(qPlayerDmgs.reduce((a, b) => a + b, 0)).toBeCloseTo(95 + 85, 3);
    expect(raw.doctrineAmbushEmpoweredUntil.has(player.id)).toBe(false);

    // 2) Re-empower woodland_ambush and cast E landing BEHIND shieldMinion at (600, 1120)
    shieldMinion.facing = Math.PI / 2;
    player.mana = player.maxMana;
    raw.doctrineAmbushEmpoweredUntil.set(player.id, world.getReadOnlyWorldView().tick + 300);
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: player.id,
      slot: 'E',
      targetPos: { x: 600, y: 1120 },
    });
    const evsE = world.step();
    const ePlayerDmgs = evsE
      .filter((ev) => ev.type === 'damage' && ev.sourceId === player.id && ev.targetId === shieldMinion.id)
      .map((ev) => (ev.type === 'damage' ? ev.amount : 0));

    // Expected: full unmitigated E (125) + woodland_ambush (85) = 210 exact!
    expect(ePlayerDmgs.reduce((a, b) => a + b, 0)).toBeCloseTo(125 + 85, 3);
    expect(raw.doctrineAmbushEmpoweredUntil.has(player.id)).toBe(false);
  });

  it('[Audit10 Bug3] applies abilityPowerPerLevel, hpRegenPerLevel, and manaRegenPerLevel inside SimWorld.grantHeroXp (standalone and next-tick cast_skill after tower kill without double-counting)', () => {
    const starDef = getContractHeroDefinition('starspark')!;
    expect(starDef.growth.abilityPowerPerLevel).toBeGreaterThan(0);
    expect(starDef.growth.hpRegenPerLevel).toBeGreaterThan(0);
    expect(starDef.growth.manaRegenPerLevel).toBeGreaterThan(0);

    // Part A: Standalone SimWorld (getHeroDefinition only, no createHeroSystem syncHeroUnitStats)
    const standalone = new SimWorld({
      seed: 20261301,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: {
        getHeroDefinition: getContractHeroDefinition,
      },
    });
    const standaloneRaw = standalone as unknown as {
      units: UnitState[];
      grantHeroXp: (hero: UnitState, xpGain: number) => void;
    };
    const standaloneHero = standaloneRaw.units.find(
      (u) => u.id === standalone.getReadOnlyWorldView().playerHeroId,
    )!;
    expect(standaloneHero.level).toBe(1);
    expect(standaloneHero.abilityPower).toBeCloseTo(starDef.baseStats.abilityPower, 4);
    expect(standaloneHero.hpRegen).toBeCloseTo(starDef.baseStats.hpRegen, 4);
    expect(standaloneHero.manaRegen).toBeCloseTo(starDef.baseStats.manaRegen, 4);

    const xpForLv3 = getXpToNextLevel(1) + getXpToNextLevel(2);
    standaloneRaw.grantHeroXp(standaloneHero, xpForLv3);
    const expectedLv3Ap = starDef.baseStats.abilityPower + 2 * starDef.growth.abilityPowerPerLevel!;
    const expectedLv3HpRegen = starDef.baseStats.hpRegen + 2 * starDef.growth.hpRegenPerLevel!;
    const expectedLv3ManaRegen =
      starDef.baseStats.manaRegen + 2 * starDef.growth.manaRegenPerLevel!;
    expect(standaloneHero.level).toBe(3);
    expect(standaloneHero.abilityPower).toBeCloseTo(expectedLv3Ap, 4);
    expect(standaloneHero.hpRegen).toBeCloseTo(expectedLv3HpRegen, 4);
    expect(standaloneHero.manaRegen).toBeCloseTo(expectedLv3ManaRegen, 4);

    // Part B: Full createHeroSystem() match where a tower kill (no onHeroKill) levels up Starspark
    // to Lv3 at Step 6, and the very next tick's Step 2 cast_skill (BEFORE Step 3 onHeroTick sync)
    // uses the new Lv3 AP with zero double-counting after onHeroTick syncHeroUnitStats runs
    const heroSys = createHeroSystem();
    const match = new SimWorld({
      seed: 20261302,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
      hooks: heroSys.hooks,
    });
    match.enqueueCommand({ type: 'start_wave_early' });
    match.step();

    const raw = match as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
    };
    const player = raw.units.find((u) => u.id === match.getReadOnlyWorldView().playerHeroId)!;
    const midOuterTower = raw.units.find(
      (u) => u.alive && u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    expect(player.heroId).toBe('starspark');
    expect(player.level).toBe(1);
    expect(midOuterTower).toBeDefined();

    for (const u of raw.units) {
      if (u.kind === 'minion' && u.alive) {
        u.hp = 0;
        u.alive = false;
      } else if (u.kind === 'hero' && !u.isPlayer) {
        u.pos = { x: 120, y: 1620 };
        u.vel = { x: 0, y: 0 };
      } else if (u.kind === 'tower' && u.id !== midOuterTower.id) {
        u.attackCooldownTicks = 99999;
      }
    }

    // Starspark at (600, 900): dummy at (600, 1210) is 310px away (> 275px AA range, <= 360px E range)
    player.pos = { x: 600, y: 900 };
    player.vel = { x: 0, y: 0 };
    player.mana = player.maxMana;
    player.attackCooldownTicks = 99999;

    const fodder: UnitState = {
      id: 997301,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      pos: { x: midOuterTower.pos.x, y: midOuterTower.pos.y - 40 },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 14,
      hp: 1,
      maxHp: 100,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 0,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.1,
      attackRange: 10,
      moveSpeed: 0,
      attackCooldownTicks: 99999,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xff0000,
      name: 'TowerXpFodder',
      minionArchetype: 'melee',
      bountyXp: xpForLv3,
      bountyGold: 0,
    };
    const dummy: UnitState = {
      ...fodder,
      id: 997302,
      pos: { x: 600, y: 1210 },
      hp: 2000,
      maxHp: 2000,
      bountyXp: 0,
      name: 'StarsparkEDummy',
    };
    raw.units.push(fodder, dummy);
    raw.unitById.set(fodder.id, fodder);
    raw.unitById.set(dummy.id, dummy);
    midOuterTower.attackCooldownTicks = 0;

    let leveledByTower = false;
    for (let t = 0; t < 30; t++) {
      const evs = match.step();
      if (
        evs.some((ev) => ev.type === 'level_up' && ev.heroId === player.id && ev.newLevel === 3)
      ) {
        leveledByTower = true;
        break;
      }
    }
    expect(leveledByTower).toBe(true);
    expect(player.level).toBe(3);
    expect(player.abilityPower).toBeCloseTo(expectedLv3Ap, 4);
    expect(player.hpRegen).toBeCloseTo(expectedLv3HpRegen, 4);
    expect(player.manaRegen).toBeCloseTo(expectedLv3ManaRegen, 4);

    // Cast Starspark E on the very next tick: Step 2 executeCommand runs BEFORE Step 3 onHeroTick sync!
    match.enqueueCommand({
      type: 'cast_skill',
      heroId: player.id,
      slot: 'E',
      targetPos: { x: dummy.pos.x, y: dummy.pos.y },
    });
    const castEvs = match.step();
    const eHit = castEvs.find(
      (ev) => ev.type === 'damage' && ev.sourceId === player.id && ev.targetId === dummy.id,
    );
    expect(eHit).toBeDefined();
    // Starspark E Rank 1 on 0-MR dummy: base 56 + 0.34 * Lv3 AP (55) = 74.70 (vs stale Lv1 70.28)
    const expectedEDmg = 56 + 0.34 * expectedLv3Ap;
    if (eHit && eHit.type === 'damage') {
      expect(eHit.amount).toBeCloseTo(expectedEDmg, 2);
    }

    // Verify ZERO double-counting after Step 3 onHeroTick syncHeroUnitStats ran
    expect(player.abilityPower).toBeCloseTo(expectedLv3Ap, 4);
    expect(player.hpRegen).toBeCloseTo(expectedLv3HpRegen, 4);
    expect(player.manaRegen).toBeCloseTo(expectedLv3ManaRegen, 4);
    expect(player.maxHp).toBeCloseTo(starDef.baseStats.maxHp + 2 * starDef.growth.hpPerLevel, 4);
    expect(player.maxMana).toBeCloseTo(
      starDef.baseStats.maxMana + 2 * starDef.growth.manaPerLevel,
      4,
    );
    expect(player.attackDamage).toBeCloseTo(
      starDef.baseStats.attackDamage + 2 * starDef.growth.attackDamagePerLevel,
      4,
    );
  });

  it('[R12 Contract] DamageRequest.isIndependentFlatProc applies blood_moon allyDamageMult to re-entrant true/other procs without infinite hook recursion', () => {
    let independentFlag = false;
    let basicHookCalls = 0;
    let otherHookCalls = 0;
    let reentrantDealt = 0;

    const world = new SimWorld({
      seed: 20261304,
      mode: 'standard_three_lane',
      mutator: 'blood_moon',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroDamageDealt(ctx, attacker, target, _dealt, _damageType, sourceKind) {
          if (sourceKind === 'basic_attack') {
            basicHookCalls += 1;
            reentrantDealt = ctx.applyDamage({
              sourceId: attacker.id,
              targetId: target.id,
              amount: 100,
              damageType: 'true',
              sourceKind: 'other',
              ...(independentFlag ? { isIndependentFlatProc: true } : {}),
            });
          } else if (sourceKind === 'other') {
            otherHookCalls += 1;
          }
        },
      },
    });

    const internal = world as unknown as {
      units: UnitState[];
      allocateId: () => number;
      addUnit: (u: UnitState) => void;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'physical' | 'magic' | 'true';
        sourceKind?: 'basic_attack' | 'skill' | 'other';
      }) => number;
    };

    const player = internal.units.find((u) => u.kind === 'hero' && u.isPlayer)!;
    const dummy: UnitState = {
      ...player,
      id: internal.allocateId(),
      kind: 'minion',
      team: 'enemy',
      isPlayer: false,
      heroId: undefined,
      name: '靶桩',
      pos: { x: player.pos.x, y: player.pos.y - 60 },
      hp: 5000,
      maxHp: 5000,
      shield: 0,
      armor: 0,
      magicResist: 0,
      statuses: [],
      minionArchetype: 'siege',
    };
    internal.addUnit(dummy);

    // 1. Default (omitted isIndependentFlatProc): re-entrant true/other skips blood_moon 1.1x -> deals 100
    independentFlag = false;
    basicHookCalls = 0;
    otherHookCalls = 0;
    reentrantDealt = 0;
    internal.applyDamage({
      sourceId: player.id,
      targetId: dummy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(reentrantDealt).toBeCloseTo(100, 4);
    expect(basicHookCalls).toBe(1);
    expect(otherHookCalls).toBe(1);

    // 2. isIndependentFlatProc: true: receives blood_moon allyDamageMult (1.1x -> 110) with same bounded depth
    independentFlag = true;
    basicHookCalls = 0;
    otherHookCalls = 0;
    reentrantDealt = 0;
    internal.applyDamage({
      sourceId: player.id,
      targetId: dummy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(reentrantDealt).toBeCloseTo(110, 4);
    expect(basicHookCalls).toBe(1);
    expect(otherHookCalls).toBe(1);

    // 3. Preserves BEAST_BUFF_DAMAGE_MULT (1.18x) alongside blood_moon (1.1x) -> 100 * 1.18 * 1.1 = 129.8
    player.statuses.push({
      id: 'r12_beast_buff',
      kind: 'beast_buff',
      sourceId: -999,
      remainingTicks: 300,
      magnitude: 0.22,
    });
    reentrantDealt = 0;
    internal.applyDamage({
      sourceId: player.id,
      targetId: dummy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(reentrantDealt).toBeCloseTo(129.8, 4);
  });
});
