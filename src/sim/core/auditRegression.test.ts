import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE, type HeroModuleHooks, type SimEvent } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { LANTERNKEEPER_R_DURATION_TICKS } from '../heroes/lanternkeeper.ts';
import { getXpToNextLevel } from '../heroes/leveling.ts';
import { BEACON_POS, WOODLAND_LAIRS } from '../lanes/map.ts';
import { getEffectiveAttackSpeed } from './combat.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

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
});
