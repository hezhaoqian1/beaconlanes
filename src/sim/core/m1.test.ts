import { describe, expect, it } from 'vitest';
import type { EliteAffix, LaneId, MinionArchetype } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { BEACON_POS, STANDARD_HERO_SPAWN_POS } from '../lanes/map.ts';
import { createMinion } from '../lanes/units.ts';
import { createStandardWavePlan } from '../lanes/waves.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { createRng } from './rng.ts';
import { SimWorld } from './world.ts';

function stepMany(world: SimWorld, ticks: number) {
  const out = [];
  for (let i = 0; i < ticks; i++) {
    out.push(...world.step());
  }
  return out;
}

describe('M1 standard three-lane battlefield', () => {
  it('initializes 3 active lanes, 9 towers (3 tiers per lane), 15s prep, 20 max waves, and 3 heroes', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 2026,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroSys.hooks,
    });
    const view = world.getWorldView();

    expect(view.activeLanes).toEqual(['left', 'mid', 'right']);
    expect(view.maxWaves).toBe(20);
    expect(view.phase).toBe('prep');
    expect(view.phaseRemainingTicks).toBe(900);

    const towers = view.units.filter((u) => u.kind === 'tower');
    expect(towers).toHaveLength(9);

    for (const lane of ['left', 'mid', 'right'] as const) {
      const laneTowers = towers.filter((t) => t.lane === lane);
      expect(laneTowers).toHaveLength(3);
      expect(new Set(laneTowers.map((t) => t.towerTier))).toEqual(
        new Set(['outer', 'wall', 'inner']),
      );
      expect(laneTowers.find((t) => t.towerTier === 'wall')!.name).toBe('城墙塔');
      expect(laneTowers.find((t) => t.towerTier === 'inner')!.name).toBe('内城塔');
    }

    const heroes = view.units.filter((u) => u.kind === 'hero');
    expect(heroes).toHaveLength(3);
    expect(heroes[0].heroId).toBe('windplume');
    expect(heroes[0].radius).toBe(17);
    expect(heroes[1].heroId).toBe('ironwall');
    expect(heroes[1].radius).toBe(22);
    expect(heroes[2].heroId).toBe('starspark');
    expect(heroes[2].radius).toBe(18);
    expect(heroes[0].isPlayer).toBe(true);
    expect(heroes[1].isPlayer).toBe(false);
    expect(heroes[2].isPlayer).toBe(false);
    expect(new Set([heroes[1].assignedLane, heroes[2].assignedLane])).toEqual(
      new Set(['left', 'right']),
    );

    // Tick 0 canonical collision radii for the remaining 3 heroes before any step()
    const worldB = new SimWorld({
      seed: 2027,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'nightswallow', 'lanternkeeper'],
      hooks: heroSys.hooks,
    });
    const heroesB = worldB.getWorldView().units.filter((u) => u.kind === 'hero');
    expect(heroesB.map((h) => [h.heroId, h.radius])).toEqual([
      ['tidebreaker', 20],
      ['nightswallow', 17],
      ['lanternkeeper', 18],
    ]);
  });

  it('produces asymmetric 20-wave choreography covering all 8 archetypes and 4 elite affixes deterministically', () => {
    const rng = createRng(777);
    const seenArchetypes = new Set<MinionArchetype>();
    const seenAffixes = new Set<EliteAffix>();
    const firstThreePrimaryLanes = new Set<LaneId>();

    for (let wave = 1; wave <= 20; wave++) {
      const plan = createStandardWavePlan(wave, rng, 1);
      expect(new Set([plan.primaryLane, plan.secondaryLane, plan.lightLane])).toEqual(
        new Set<LaneId>(['left', 'mid', 'right']),
      );
      if (wave <= 3) {
        firstThreePrimaryLanes.add(plan.primaryLane);
      }

      let primaryTotal = 0;
      let secondaryTotal = 0;
      let lightTotal = 0;
      for (const squad of plan.squads) {
        for (const lane of ['left', 'mid', 'right'] as const) {
          for (const entry of squad[lane]) {
            seenArchetypes.add(entry.archetype);
            if (entry.eliteAffix) seenAffixes.add(entry.eliteAffix);
            if (lane === plan.primaryLane) primaryTotal += entry.count;
            if (lane === plan.secondaryLane) secondaryTotal += entry.count;
            if (lane === plan.lightLane) lightTotal += entry.count;
          }
        }
      }
      expect(primaryTotal).toBeGreaterThan(secondaryTotal);
      expect(secondaryTotal).toBeGreaterThan(lightTotal);
    }

    expect(firstThreePrimaryLanes).toEqual(new Set<LaneId>(['left', 'mid', 'right']));
    expect(seenArchetypes).toEqual(
      new Set<MinionArchetype>([
        'melee',
        'ranged',
        'siege',
        'flying',
        'shield',
        'bomber',
        'healer',
        'elite',
      ]),
    );
    expect(seenAffixes.size).toBeGreaterThanOrEqual(3);

    // Verify all 8 archetypes instantiate cleanly via createMinion
    for (const arch of seenArchetypes) {
      const unit = createMinion(
        10,
        'enemy',
        'mid',
        arch,
        { x: 600, y: 200 },
        1.2,
        arch === 'elite' ? 'splitter' : undefined,
      );
      expect(unit.minionArchetype).toBe(arch);
      expect(unit.maxHp).toBeGreaterThan(0);
      if (arch === 'flying') expect(unit.flying).toBe(true);
    }
  });

  it('exercises shield front mitigation, bomber detonation vs silence, healer pulse, siege priority, and splitter splitlings', () => {
    let frontDmg = 0;
    let backDmg = 0;
    let bomberBlastHitHero = false;
    let silencedBomberTested = false;
    let silencedBomberDidBlast = false;
    let healerTargetId = 0;
    let healerTargetPreHp = 0;
    let healerRestoredHp = false;
    let splitlingsSpawned = false;
    let siegeTargetedTower = false;

    const resultsChecked = { done: false };
    let currentWaveWipe = true;

    const world = new SimWorld({
      seed: 404,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.alive) {
            hero.hp = hero.maxHp;
          }
          if (ctx.world.phase === 'prep' && ctx.world.wave <= 5) {
            return [{ type: 'start_wave_early' }];
          }
          if (ctx.world.phase === 'wave' && ctx.world.wave < 5 && currentWaveWipe) {
            // Keep ally minions from spawn-camping the enemy rifts during synthetic wave-skipping
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'ally' && u.kind === 'minion') {
                const liveAlly = ctx.getUnit(u.id);
                if (liveAlly) liveAlly.pos = { x: 600, y: 1520 };
              }
            }

            // Test healer BEFORE wiping its lane teammates on wave 4
            if (!healerRestoredHp) {
              const healer = ctx.world.units.find(
                (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'healer',
              );
              if (healer) {
                if (healerTargetId === 0) {
                  const neighbor = ctx.world.units.find(
                    (o) => o.alive && o.team === 'enemy' && o.id !== healer.id && o.lane === healer.lane,
                  );
                  if (neighbor) {
                    const liveN = ctx.getUnit(neighbor.id)!;
                    liveN.pos = { x: healer.pos.x + 25, y: healer.pos.y };
                    liveN.hp = liveN.maxHp * 0.35;
                    healerTargetId = liveN.id;
                    healerTargetPreHp = liveN.hp;
                    return undefined;
                  }
                } else {
                  const liveN = ctx.getUnit(healerTargetId);
                  if (liveN && liveN.alive) {
                    liveN.pos = { x: healer.pos.x + 25, y: healer.pos.y };
                    if (liveN.hp > healerTargetPreHp + 1) {
                      healerRestoredHp = true;
                    } else {
                      return undefined;
                    }
                  }
                }
              }
            }

            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                // Check shield on wave 2 before wiping
                if (u.minionArchetype === 'shield' && frontDmg === 0) {
                  const s = ctx.getUnit(u.id)!;
                  s.armor = 0;
                  s.hp = 4000;
                  s.maxHp = 4000;
                  s.facing = Math.PI / 2;
                  hero.pos = { x: s.pos.x, y: s.pos.y + 70 };
                  frontDmg = ctx.applyDamage({
                    sourceId: hero.id,
                    targetId: s.id,
                    amount: 100,
                    damageType: 'physical',
                  });
                  hero.pos = { x: s.pos.x, y: s.pos.y - 70 };
                  backDmg = ctx.applyDamage({
                    sourceId: hero.id,
                    targetId: s.id,
                    amount: 100,
                    damageType: 'physical',
                  });
                }
                // Check siege targeting tower over a strictly closer ally minion (60px away vs tower 180px away)
                if (u.minionArchetype === 'siege' && !siegeTargetedTower) {
                  const siege = ctx.getUnit(u.id)!;
                  const tower = ctx.world.units.find(
                    (t) => t.kind === 'tower' && t.alive && t.lane === siege.lane,
                  );
                  const allyBlocker = ctx.world.units.find(
                    (a) => a.alive && a.team === 'ally' && a.kind === 'minion',
                  );
                  if (tower && allyBlocker) {
                    const existingProj = ctx.world.projectiles.find(
                      (p) => p.sourceId === siege.id && p.targetId === tower.id,
                    );
                    if (existingProj) {
                      siegeTargetedTower = true;
                    } else {
                      siege.pos = { x: tower.pos.x, y: tower.pos.y - 180 };
                      siege.attackCooldownTicks = 0;
                      const liveAlly = ctx.getUnit(allyBlocker.id)!;
                      liveAlly.pos = { x: tower.pos.x, y: tower.pos.y - 120 };
                      liveAlly.moveSpeed = 0;
                      return undefined;
                    }
                  }
                }
                // Check bomber detonation on wave 4
                if (u.minionArchetype === 'bomber' && !bomberBlastHitHero) {
                  const b = ctx.getUnit(u.id)!;
                  hero.pos = { x: b.pos.x, y: b.pos.y + 40 };
                  hero.hp = hero.maxHp;
                  const hpBefore = hero.hp;
                  ctx.applyDamage({
                    sourceId: hero.id,
                    targetId: b.id,
                    amount: 99999,
                    damageType: 'true',
                  });
                  if (hero.hp < hpBefore) {
                    bomberBlastHitHero = true;
                  }
                  hero.pos = { x: 600, y: 1520 };
                  continue;
                }
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 99999,
                  damageType: 'true',
                });
              }
            }
          } else if (ctx.world.wave === 5 && ctx.world.phase === 'wave' && !resultsChecked.done) {
            currentWaveWipe = false;
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'ally' && u.kind === 'minion') {
                const liveAlly = ctx.getUnit(u.id);
                if (liveAlly) liveAlly.pos = { x: 600, y: 1520 };
              }
            }
            const bomber = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'bomber',
            );
            if (bomber && !silencedBomberTested) {
              silencedBomberTested = true;
              const b = ctx.getUnit(bomber.id)!;
              hero.pos = { x: b.pos.x, y: b.pos.y + 40 };
              hero.hp = hero.maxHp;
              const hpBefore = hero.hp;
              ctx.applyStatus(b.id, {
                kind: 'silence',
                sourceId: hero.id,
                remainingTicks: 30,
                magnitude: 1,
              });
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: b.id,
                amount: 99999,
                damageType: 'true',
              });
              silencedBomberDidBlast = hero.hp < hpBefore;
            }
            const elite = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'elite',
            );
            if (elite && !splitlingsSpawned) {
              const liveElite = ctx.getUnit(elite.id)!;
              liveElite.eliteAffix = 'splitter';
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveElite.id,
                amount: 99999,
                damageType: 'true',
              });
              const splitlings = ctx.world.units.filter(
                (u) => u.alive && u.name === '夜潮分裂体',
              );
              splitlingsSpawned = splitlings.length >= 2;
            }
            if (silencedBomberTested && splitlingsSpawned) {
              resultsChecked.done = true;
            } else {
              for (const u of ctx.world.units) {
                if (
                  u.alive &&
                  u.team === 'enemy' &&
                  u.minionArchetype !== 'bomber' &&
                  u.minionArchetype !== 'elite'
                ) {
                  ctx.applyDamage({
                    sourceId: hero.id,
                    targetId: u.id,
                    amount: 99999,
                    damageType: 'true',
                  });
                }
              }
            }
          }
          return undefined;
        },
      },
    });

    for (let i = 0; i < 9500 && !resultsChecked.done; i++) {
      world.step();
    }

    expect(frontDmg).toBeCloseTo(55, 5);
    expect(backDmg).toBeCloseTo(100, 5);
    expect({
      waveReached: world.getWorldView().wave,
      siegeTargetedTower,
      bomberBlastHitHero,
      silencedBomberTested,
      silencedBomberDidBlast,
      healerRestoredHp,
      splitlingsSpawned,
    }).toEqual({
      waveReached: 5,
      siegeTargetedTower: true,
      bomberBlastHitHero: true,
      silencedBomberTested: true,
      silencedBomberDidBlast: false,
      healerRestoredHp: true,
      splitlingsSpawned: true,
    });
  });

  it('separates identically stacked ground minions, leaves flying units unpushed, and lets melee hit shield targets', () => {
    let stacked = false;
    let m1Id = 0;
    let m2Id = 0;
    let flyingId = 0;
    let flyingStartX = 0;
    let allyMeleeId = 0;
    let shieldTargetId = 0;
    let shieldHpBefore = 0;
    let meleeCheckArmed = false;

    const world = new SimWorld({
      seed: 9091,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep' && ctx.world.wave <= 3) {
            return [{ type: 'start_wave_early' }];
          }
          if (ctx.world.phase === 'wave' && ctx.world.wave < 3) {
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
          if (ctx.world.phase === 'wave' && ctx.world.wave === 3 && !stacked) {
            const ground = ctx.world.units.filter(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
            );
            const flier = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'flying',
            );
            const shieldUnit = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'shield',
            );
            const allyMelee = ctx.world.units.find(
              (u) => u.alive && u.team === 'ally' && u.minionArchetype === 'melee',
            );
            if (ground.length >= 2 && flier && shieldUnit && allyMelee) {
              stacked = true;
              const g1 = ctx.getUnit(ground[0].id)!;
              const g2 = ctx.getUnit(ground[1].id)!;
              const fl = ctx.getUnit(flier.id)!;
              m1Id = g1.id;
              m2Id = g2.id;
              flyingId = fl.id;
              // Place unrelated ally minions far away so g1/g2 separation measures clean marching push
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'ally' && u.kind === 'minion' && u.id !== allyMelee.id) {
                  ctx.getUnit(u.id)!.pos = { x: 1050, y: 1650 };
                }
              }

              // Stack g1, g2, and flying unit on the EXACT same coordinates (600, 300)
              g1.pos = { x: 600, y: 300 };
              g2.pos = { x: 600, y: 300 };
              fl.pos = { x: 600, y: 300 };
              flyingStartX = 600;

              // Place ally melee right next to enemy shield unit far from towers to verify combat reach
              const sh = ctx.getUnit(shieldUnit.id)!;
              const am = ctx.getUnit(allyMelee.id)!;
              sh.pos = { x: 400, y: 400 };
              sh.hp = 800;
              sh.maxHp = 800;
              am.pos = { x: 400, y: 438 };
              am.hp = 500;
              am.maxHp = 500;
              am.attackCooldownTicks = 0;
              allyMeleeId = am.id;
              shieldTargetId = sh.id;
              shieldHpBefore = sh.hp;
              meleeCheckArmed = true;
            }
          }
          return undefined;
        },
      },
    });

    for (let i = 0; i < 4500 && !stacked; i++) {
      world.step();
    }
    expect(stacked).toBe(true);
    expect(meleeCheckArmed).toBe(true);

    // Step 25 ticks so separation pushes g1 & g2 apart and ally melee strikes shield unit
    stepMany(world, 25);
    const v = world.getWorldView();
    const m1 = v.units.find((u) => u.id === m1Id)!;
    const m2 = v.units.find((u) => u.id === m2Id)!;
    const fl = v.units.find((u) => u.id === flyingId)!;
    const sh = v.units.find((u) => u.id === shieldTargetId)!;
    const am = v.units.find((u) => u.id === allyMeleeId)!;

    expect(Math.hypot(m1.pos.x - m2.pos.x, m1.pos.y - m2.pos.y)).toBeGreaterThan(20);
    // Flying unit stays on x=600 (not laterally pushed by ground minions)
    expect(Math.abs(fl.pos.x - flyingStartX)).toBeLessThan(2);
    // Ally melee successfully hits shield enemy even with separation active
    expect(am.alive).toBe(true);
    expect(sh.hp).toBeLessThan(shieldHpBefore);
  });

  it('keeps melee hero & elite attacks projectile-free, drives companion lane AI, and replays Windplume deterministically', () => {
    // 1. Ironwall (attackRange 82) attacks enemy melee directly without spawning a ranged projectile
    let meleeAttacked = false;
    let ironwallId = 0;
    let eliteId = 0;
    let eliteAttacked = false;
    let spawnedProjectileFromMelee = false;

    const meleeWorld = new SimWorld({
      seed: 9092,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
      hooks: {
        ...createHeroSystem().hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer) {
            ironwallId = hero.id;
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy && !meleeAttacked) {
              meleeAttacked = true;
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.pos = { x: hero.pos.x, y: hero.pos.y - 60 };
              liveEnemy.hp = 500;
              liveEnemy.maxHp = 500;
              hero.attackCooldownTicks = 0;
            }
          }
          return undefined;
        },
      },
    });
    meleeWorld.enqueueCommand({ type: 'start_wave_early' });
    const meleeEvents = stepMany(meleeWorld, 5);
    const vMelee = meleeWorld.getWorldView();
    if (vMelee.projectiles.some((p) => p.sourceId === ironwallId)) {
      spawnedProjectileFromMelee = true;
    }
    expect(meleeAttacked).toBe(true);
    expect(meleeEvents.some((e) => e.type === 'damage' && e.sourceId === ironwallId)).toBe(true);
    expect(spawnedProjectileFromMelee).toBe(false);

    // Verify player hero spawn doesn't overlap mid inner tower
    const playerHero = vMelee.units.find((u) => u.id === vMelee.playerHeroId)!;
    const midInner = vMelee.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'inner',
    )!;
    expect(Math.hypot(playerHero.pos.x - midInner.pos.x, playerHero.pos.y - midInner.pos.y)).toBeGreaterThan(
      playerHero.radius + midInner.radius,
    );

    // 2. Companion lane AI moves toward threat in assigned lane and relocates on assign_companion_lane
    const companion = vMelee.units.find((u) => u.kind === 'hero' && !u.isPlayer)!;
    const companionStartX = companion.pos.x;
    const newLane: LaneId = companion.assignedLane === 'left' ? 'right' : 'left';
    meleeWorld.enqueueCommand({ type: 'assign_companion_lane', heroId: companion.id, lane: newLane });
    stepMany(meleeWorld, 120);
    const compAfter = meleeWorld.getWorldView().units.find((u) => u.id === companion.id)!;
    expect(compAfter.assignedLane).toBe(newLane);
    expect(Math.abs(compAfter.pos.x - companionStartX)).toBeGreaterThan(80);

    // 3. Elite melee commander (attackRange 74) deals melee damage without spawning projectiles
    const eliteCheckWorld = new SimWorld({
      seed: 9093,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep' && ctx.world.wave <= 5) {
            return [{ type: 'start_wave_early' }];
          }
          if (ctx.world.phase === 'wave' && ctx.world.wave < 5) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            return undefined;
          }
          if (ctx.world.wave === 5 && !eliteAttacked) {
            const elite = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'elite',
            );
            if (elite) {
              eliteAttacked = true;
              eliteId = elite.id;
              const liveElite = ctx.getUnit(elite.id)!;
              liveElite.pos = { x: hero.pos.x, y: hero.pos.y - 55 };
              liveElite.attackCooldownTicks = 0;
            }
          }
          return undefined;
        },
      },
    });
    let eliteStepEvents: ReturnType<SimWorld['step']> = [];
    for (let i = 0; i < 6500 && !eliteAttacked; i++) {
      eliteStepEvents = eliteCheckWorld.step();
    }
    const eliteEvs = [...eliteStepEvents, ...stepMany(eliteCheckWorld, 3)];
    expect(eliteAttacked).toBe(true);
    expect(eliteEvs.some((e) => e.type === 'damage' && e.sourceId === eliteId)).toBe(true);
    expect(eliteCheckWorld.getWorldView().projectiles.some((p) => p.sourceId === eliteId)).toBe(false);

    // 4. Deterministic replay of 3-lane Windplume match
    const heroSysA = createHeroSystem();
    const worldA = new SimWorld({
      seed: 9090,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroSysA.hooks,
    });
    worldA.enqueueCommand({ type: 'start_wave_early' });
    const playerId = worldA.getWorldView().playerHeroId;
    worldA.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: -1 } });
    stepMany(worldA, 90);
    worldA.enqueueCommand({
      type: 'cast_skill',
      heroId: playerId,
      slot: 'Q',
      targetPos: { x: 600, y: 900 },
    });
    stepMany(worldA, 480);

    const replay = worldA.getReplayLog();
    const totalTicks = worldA.getWorldView().tick;
    const digestA = computeWorldDigest(worldA.getWorldView());
    const replayed = runReplay(replay, totalTicks, createHeroSystem().hooks);
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(digestA);

    // 5. Negative and >= 2^32 seeds normalize identically via rng.seed so Wave 1 primary-lane rotation replays bit-identically
    for (const edgeSeed of [-1, 2 ** 32]) {
      const edgeWorld = new SimWorld({
        seed: edgeSeed,
        mode: 'standard_three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
        hooks: createHeroSystem().hooks,
      });
      edgeWorld.enqueueCommand({ type: 'start_wave_early' });
      stepMany(edgeWorld, 180);
      const edgeLog = edgeWorld.getReplayLog();
      const edgeReplay = runReplay(edgeLog, edgeWorld.getWorldView().tick, createHeroSystem().hooks);
      expect(computeWorldDigest(edgeReplay.world.getWorldView())).toBe(
        computeWorldDigest(edgeWorld.getWorldView()),
      );
    }
  });

  it('keeps early 3-lane Waves 1-3 balanced: canonical enemy stats, no ally rift camping, real outer-tower pressure without Wave 1 wipe', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 2026,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroSys.hooks,
    });

    // Verify 3-lane enemy melee & ranged use canonical enemies.ts baseline (tougher than M0)
    const threeLaneMelee = createMinion(
      9001,
      'enemy',
      'mid',
      'melee',
      { x: 600, y: 200 },
      1,
      undefined,
      'standard_three_lane',
    );
    const threeLaneRanged = createMinion(
      9002,
      'enemy',
      'mid',
      'ranged',
      { x: 600, y: 200 },
      1,
      undefined,
      'standard_three_lane',
    );
    expect(threeLaneMelee.maxHp).toBe(210);
    expect(threeLaneMelee.armor).toBe(10);
    expect(threeLaneMelee.bountyGold).toBe(12);
    expect(threeLaneMelee.bountyXp).toBe(6);
    expect(threeLaneRanged.maxHp).toBe(135);
    expect(threeLaneRanged.attackDamage).toBe(24);
    expect(threeLaneRanged.bountyGold).toBe(14);
    expect(threeLaneRanged.bountyXp).toBe(7);

    // Verify standard_three_lane Mid outer tower reflects calibrated lane modifier while M0 default stays 1200 HP
    const stdOuters = world
      .getWorldView()
      .units.filter((u) => u.kind === 'tower' && u.towerTier === 'outer');
    expect(stdOuters.length).toBe(3);
    const stdMidOuter = stdOuters.find((t) => t.lane === 'mid')!;
    expect(stdMidOuter.maxHp).toBe(1512);
    expect(stdMidOuter.attackDamage).toBe(72);

    let minAllyY = Infinity;
    const maxEnemyYWave1ByLane: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
    const maxEnemyYWaves1To2ByLane: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
    let wave1SpawnChecked = false;
    let wave1Cleared = false;
    let wave1OuterSurvivors = 0;
    let wave1DamagedOuterCount = 0;
    let wave1TotalOuterDmg = 0;
    let wave1PlayerLevel = 0;
    let wave2Cleared = false;
    let wave2DamagedOuterCount = 0;
    let wave2PlayerLevel = 0;
    let wave3Cleared = false;

    let view = world.getWorldView();
    for (let t = 0; t < 60 * 160; t++) {
      if (view.phase === 'prep') {
        if (view.wave > 3) break;
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      const evs = world.step();
      view = world.getWorldView();

      if (!wave1SpawnChecked && view.phase === 'wave' && view.wave === 1) {
        wave1SpawnChecked = true;
        const wave1Allies = view.units.filter(
          (u) => u.alive && u.kind === 'minion' && u.team === 'ally',
        );
        const livingTowers = view.units.filter((u) => u.alive && u.kind === 'tower');
        expect(wave1Allies.length).toBe(9);
        for (const ally of wave1Allies) {
          for (const tw of livingTowers) {
            expect(Math.hypot(ally.pos.x - tw.pos.x, ally.pos.y - tw.pos.y)).toBeGreaterThanOrEqual(
              ally.radius + tw.radius,
            );
          }
        }
      }

      if (t % 10 === 0 && view.phase === 'wave') {
        for (const u of view.units) {
          if (!u.alive || u.kind !== 'minion' || u.lane === null) continue;
          if (u.team === 'ally' && u.pos.y < minAllyY) {
            minAllyY = u.pos.y;
          }
          if (view.wave === 1 && u.team === 'enemy' && u.pos.y > maxEnemyYWave1ByLane[u.lane]) {
            maxEnemyYWave1ByLane[u.lane] = u.pos.y;
          }
          if (view.wave <= 2 && u.team === 'enemy' && u.pos.y > maxEnemyYWaves1To2ByLane[u.lane]) {
            maxEnemyYWaves1To2ByLane[u.lane] = u.pos.y;
          }
        }
      }

      const finishedWave = evs.some((e) => e.type === 'phase_change' && e.phase === 'prep');
      if (finishedWave && view.wave === 2 && !wave1Cleared) {
        wave1Cleared = true;
        const outers = view.units.filter((u) => u.kind === 'tower' && u.towerTier === 'outer');
        wave1OuterSurvivors = outers.filter((tw) => tw.alive).length;
        wave1DamagedOuterCount = outers.filter((tw) => tw.alive && tw.hp < tw.maxHp - 15).length;
        wave1TotalOuterDmg = outers.reduce((sum, tw) => sum + (tw.maxHp - tw.hp), 0);
        wave1PlayerLevel = view.units.find((u) => u.id === view.playerHeroId)?.level ?? 1;
      } else if (finishedWave && view.wave === 3 && !wave2Cleared) {
        wave2Cleared = true;
        const outers = view.units.filter((u) => u.kind === 'tower' && u.towerTier === 'outer');
        wave2DamagedOuterCount = outers.filter((tw) => !tw.alive || tw.hp < tw.maxHp - 50).length;
        wave2PlayerLevel = view.units.find((u) => u.id === view.playerHeroId)?.level ?? 1;
      } else if (finishedWave && view.wave === 4) {
        wave3Cleared = true;
        break;
      }
    }

    expect(wave1SpawnChecked).toBe(true);
    expect(wave1Cleared).toBe(true);
    expect(wave2Cleared).toBe(true);
    expect(wave3Cleared).toBe(true);
    // 3-lane XP normalization keeps hero leveling near canonical curve (no Lv.4 on Wave 1 / Lv.6 Ult on Wave 2)
    expect(wave1PlayerLevel).toBeGreaterThanOrEqual(2);
    expect(wave1PlayerLevel).toBeLessThanOrEqual(3);
    expect(wave2PlayerLevel).toBeLessThanOrEqual(5);
    // Ally minions never walk into the enemy Night Tide Rift mouth (y=140) to spawn-camp
    expect(minAllyY).toBeGreaterThanOrEqual(240);
    // Wave 1 immediately pressures ALL THREE outer towers (ranged/melee pushing past y=400 on every lane) without wiping any tower
    expect(maxEnemyYWave1ByLane.left).toBeGreaterThanOrEqual(400);
    expect(maxEnemyYWave1ByLane.mid).toBeGreaterThanOrEqual(520);
    expect(maxEnemyYWave1ByLane.right).toBeGreaterThanOrEqual(500);
    expect(wave1OuterSurvivors).toBe(3);
    expect(wave1DamagedOuterCount).toBe(3);
    expect(wave1TotalOuterDmg).toBeGreaterThan(250);
    // Across Waves 1-2 with live Ironwall & Starspark companions, ALL THREE LANES face real outer-tower pressure
    expect(maxEnemyYWaves1To2ByLane.left).toBeGreaterThanOrEqual(540);
    expect(maxEnemyYWaves1To2ByLane.mid).toBeGreaterThanOrEqual(540);
    expect(maxEnemyYWaves1To2ByLane.right).toBeGreaterThanOrEqual(540);
    expect(wave2DamagedOuterCount).toBe(3);

    // By end of Wave 3 with an AFK player, neglected outer towers take serious wear (not an effortless AFK stomp)
    const endOuters = view.units.filter((u) => u.kind === 'tower' && u.towerTier === 'outer');
    const totalOuterDamageAfterW3 = endOuters.reduce(
      (sum, tw) => sum + (tw.maxHp - (tw.alive ? tw.hp : 0)),
      0,
    );
    expect(totalOuterDamageAfterW3).toBeGreaterThan(1000);
  });

  it('settles multi-rank ally vanguard without facing-flip jitter and prevents enemy backliners from sniping inside rift exclusion', () => {
    // 1) Multi-rank ally vanguard stability: 6 stacked ally minions in a quiet lane settle inside [320, 400] facing north without oscillation
    let vanguardIds: number[] = [];
    let vanguardPlaced = false;
    const holdWorld = new SimWorld({
      seed: 9101,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!vanguardPlaced && ctx.world.phase === 'wave') {
            // Wipe enemies so wave clears cleanly into idle prep/hold state after 2 ally waves exist
            const midAllies = ctx.world.units.filter(
              (u) => u.alive && u.kind === 'minion' && u.team === 'ally' && u.lane === 'mid',
            );
            if (midAllies.length >= 6) {
              vanguardPlaced = true;
              vanguardIds = midAllies.slice(0, 6).map((u) => u.id);
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
                }
              }
              // Place 2 ranks of 3 allies right inside the vanguard hold band [320, 400]
              vanguardIds.forEach((id, idx) => {
                const live = ctx.getUnit(id)!;
                const col = idx % 3;
                const row = Math.floor(idx / 3);
                live.pos = { x: 560 + col * 40, y: 345 + row * 34 };
              });
            } else {
              // Pin one far enemy so second ally wave spawns
              const leftEnemy = ctx.world.units.find(
                (u) => u.alive && u.team === 'enemy' && u.lane === 'left',
              );
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy') {
                  if (leftEnemy && u.id === leftEnemy.id) {
                    const live = ctx.getUnit(u.id)!;
                    live.pos = { x: 180, y: 160 };
                    live.moveSpeed = 0;
                    live.hp = 99999;
                    live.maxHp = 99999;
                  } else {
                    ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
                  }
                }
              }
            }
          }
        },
      },
    });
    holdWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 1200 && !vanguardPlaced; i++) {
      holdWorld.step();
    }
    expect(vanguardPlaced).toBe(true);

    // Let separation settle for 30 ticks, then verify zero facing flips across 60 ticks
    stepMany(holdWorld, 30);
    let facingFlipCount = 0;
    for (let t = 0; t < 60; t++) {
      holdWorld.step();
      const v = holdWorld.getWorldView();
      for (const id of vanguardIds) {
        const u = v.units.find((c) => c.id === id)!;
        expect(u.pos.y).toBeGreaterThanOrEqual(320);
        expect(u.pos.y).toBeLessThanOrEqual(405);
        if (Math.abs(u.facing - -Math.PI / 2) > 0.05) {
          facingFlipCount += 1;
        }
      }
    }
    expect(facingFlipCount).toBe(0);

    // 2) Symmetric rift exclusion: enemy ranged inside y < 250 must march out past y >= 250 before firing at vanguard allies
    let snipeSetup = false;
    let enemyRangedId = 0;
    let allyTargetId = 0;
    let firedInsideRift = false;
    let firedAfterExit = false;

    const riftWorld = new SimWorld({
      seed: 9102,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!snipeSetup && ctx.world.phase === 'wave') {
            const enemyRanged = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === 'mid' && u.minionArchetype === 'ranged',
            );
            const allyMelee = ctx.world.units.find(
              (u) => u.alive && u.team === 'ally' && u.lane === 'mid' && u.minionArchetype === 'melee',
            );
            if (enemyRanged && allyMelee) {
              snipeSetup = true;
              enemyRangedId = enemyRanged.id;
              allyTargetId = allyMelee.id;
              for (const u of ctx.world.units) {
                if (u.kind === 'tower') ctx.getUnit(u.id)!.attackDamage = 0;
                if (u.kind === 'hero') ctx.getUnit(u.id)!.pos = { x: 600, y: 1620 };
                if (u.kind === 'minion' && u.id !== enemyRangedId && u.id !== allyTargetId) {
                  ctx.getUnit(u.id)!.pos = { x: 1050, y: 1650 };
                  ctx.getUnit(u.id)!.moveSpeed = 0;
                }
              }
              const eLive = ctx.getUnit(enemyRangedId)!;
              eLive.pos = { x: 600, y: 185 }; // Within 215px attack range of y=375, yet inside rift (y < 250)
              eLive.attackCooldownTicks = 0;
              eLive.waypointIndex = 1;
              const aLive = ctx.getUnit(allyTargetId)!;
              aLive.pos = { x: 600, y: 375 };
              aLive.hp = 2000;
              aLive.maxHp = 2000;
            }
          }
          if (hero.isPlayer) {
            hero.pos = { x: 600, y: 1620 };
          }
        },
      },
    });
    riftWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 180; t++) {
      riftWorld.step();
      const v = riftWorld.getWorldView();
      if (!snipeSetup) continue;
      const e = v.units.find((u) => u.id === enemyRangedId);
      const proj = v.projectiles.find((p) => p.sourceId === enemyRangedId);
      if (e && proj) {
        if (e.pos.y < 250) {
          firedInsideRift = true;
        } else {
          firedAfterExit = true;
          break;
        }
      }
    }
    expect(snipeSetup).toBe(true);
    expect(firedInsideRift).toBe(false);
    expect(firedAfterExit).toBe(true);
  });

  it('escalates W5-W20 enemy scaling and staggered mid-late choreography smoothly while keeping W1-W4 baseline intact', () => {
    const w5Plan = createStandardWavePlan(5, createRng(777), 0);
    const w6Plan = createStandardWavePlan(6, createRng(777), 0);
    const w8Plan = createStandardWavePlan(8, createRng(777), 0);
    const w9Plan = createStandardWavePlan(9, createRng(777), 0);
    const w11Plan = createStandardWavePlan(11, createRng(777), 0);
    const w12Plan = createStandardWavePlan(12, createRng(777), 0);
    const w13Plan = createStandardWavePlan(13, createRng(777), 0);
    const w14Plan = createStandardWavePlan(14, createRng(777), 0);
    const w15Plan = createStandardWavePlan(15, createRng(777), 0);
    const w16Plan = createStandardWavePlan(16, createRng(777), 0);

    // Staggered structural pacing prevents W5/W8-W9/W11-W14 valleys and W14->W15 cliff
    expect(w5Plan.totalSquads).toBe(3);
    expect(w5Plan.squads[w5Plan.totalSquads - 1][w5Plan.secondaryLane].some((e) => e.archetype === 'siege')).toBe(true);
    expect(w6Plan.totalSquads).toBe(4);
    expect(w8Plan.squads[0][w8Plan.secondaryLane].some((e) => e.archetype === 'shield')).toBe(true);
    expect(w8Plan.squads[w8Plan.totalSquads - 1][w8Plan.secondaryLane].some((e) => e.archetype === 'shield')).toBe(true);
    expect(w9Plan.squads[0][w9Plan.secondaryLane].find((e) => e.archetype === 'melee')?.count).toBe(5);
    expect(w11Plan.squads[0][w11Plan.primaryLane].find((e) => e.archetype === 'shield')?.count).toBe(2);
    expect(w11Plan.squads[0][w11Plan.secondaryLane].find((e) => e.archetype === 'ranged')?.count).toBe(3);
    expect(w12Plan.totalSquads).toBe(4);
    expect(w12Plan.squads[0][w12Plan.primaryLane].find((e) => e.archetype === 'siege')?.count).toBe(2);
    expect(w13Plan.totalSquads).toBe(5);
    expect(w14Plan.totalSquads).toBe(5);
    expect(w14Plan.squads[w14Plan.totalSquads - 1][w14Plan.secondaryLane].some((e) => e.archetype === 'elite')).toBe(true);

    const w6LightFirst = w6Plan.squads[0][w6Plan.lightLane];
    expect(w6LightFirst.find((e) => e.archetype === 'melee')?.count).toBe(3);
    expect(w6Plan.squads[w6Plan.totalSquads - 1][w6Plan.lightLane].some((e) => e.archetype === 'siege')).toBe(false);

    const w16LightFirst = w16Plan.squads[0][w16Plan.lightLane];
    expect(w16LightFirst.find((e) => e.archetype === 'melee')?.count).toBe(4);

    const w15LightFinal = w15Plan.squads[w15Plan.totalSquads - 1][w15Plan.lightLane];
    expect(w15LightFinal.find((e) => e.archetype === 'flying')?.count).toBe(1);
    expect(w15LightFinal.find((e) => e.archetype === 'siege')?.count).toBe(1);

    // Verify progressive W5-W20 enemy vs ally scaling ratio in live SimWorld (fast-clearing through W20)
    let w1EnemyHp = 0;
    let w5EnemyHp = 0;
    let w14EnemyHp = 0;
    let w15EnemyHp = 0;
    let w15AllyHp = 0;
    let w20EnemyHp = 0;
    const world = new SimWorld({
      seed: 4242,
      mode: 'standard_three_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave === 1 && w1EnemyHp === 0) {
            const e = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
            );
            if (e) w1EnemyHp = e.maxHp;
          }
          if (ctx.world.wave === 5 && w5EnemyHp === 0) {
            const e = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
            );
            if (e) w5EnemyHp = e.maxHp;
          }
          if (ctx.world.wave === 14) {
            for (const u of ctx.world.units) {
              if (!u.alive || u.minionArchetype !== 'melee') continue;
              if (u.team === 'enemy' && u.maxHp > w14EnemyHp) w14EnemyHp = u.maxHp;
            }
            // Clear early ally minions on Wave 14 so Wave 15 spawns fresh scaled ally minions (below per-lane cap)
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'ally' && u.kind === 'minion') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 999999,
                  damageType: 'true',
                });
              }
            }
          } else if (ctx.world.wave === 15) {
            for (const u of ctx.world.units) {
              if (!u.alive || u.minionArchetype !== 'melee') continue;
              if (u.team === 'enemy' && u.maxHp > w15EnemyHp) w15EnemyHp = u.maxHp;
              if (u.team === 'ally' && u.maxHp > w15AllyHp) w15AllyHp = u.maxHp;
            }
          } else if (ctx.world.wave === 20) {
            for (const u of ctx.world.units) {
              if (!u.alive || u.minionArchetype !== 'melee') continue;
              if (u.team === 'enemy' && u.maxHp > w20EnemyHp) w20EnemyHp = u.maxHp;
            }
          }
          // Instant wave wipe to advance deterministically through Wave 20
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
        },
      },
    });
    for (let guard = 0; guard < 65000; guard++) {
      const v = world.getReadOnlyWorldView();
      if (v.phase === 'victory' || v.phase === 'defeat') break;
      if (v.phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
      if (w20EnemyHp > 0 && w15EnemyHp > 0 && w15AllyHp > 0) break;
    }

    const baseEnemyMelee = createMinion(99901, 'enemy', 'mid', 'melee', { x: 600, y: 500 }, 1, undefined, 'standard_three_lane');
    const baseAllyMelee = createMinion(99902, 'ally', 'mid', 'melee', { x: 600, y: 900 }, 1, undefined, 'standard_three_lane');
    expect(w1EnemyHp).toBe(Math.round(baseEnemyMelee.maxHp * 1.18));
    // W5 steps to 1.495 so 1st Boss wave feels tougher than W3-W4;
    // W14 eases to 2.025, W15 smooths to 2.097, and W20 peaks at 2.457 (zero vertical cliff).
    expect(w5EnemyHp).toBe(Math.round(baseEnemyMelee.maxHp * 1.495));
    expect(w14EnemyHp / baseEnemyMelee.maxHp).toBeGreaterThan(2.00);
    expect(w14EnemyHp / baseEnemyMelee.maxHp).toBeLessThan(2.05);
    expect(w15EnemyHp / baseEnemyMelee.maxHp).toBeGreaterThan(2.07);
    expect(w15EnemyHp / baseEnemyMelee.maxHp).toBeLessThan(2.12);
    expect(w20EnemyHp / baseEnemyMelee.maxHp).toBeGreaterThan(2.43);
    expect(w20EnemyHp / baseEnemyMelee.maxHp).toBeLessThan(2.48);
    // W15 ally scale = 1 + 9*0.055 + 5*0.042 = 1.705
    expect(w15AllyHp / baseAllyMelee.maxHp).toBeGreaterThan(1.65);
    expect(w15AllyHp / baseAllyMelee.maxHp).toBeLessThan(1.75);
  });

  it('spawns companion heroes on requested initial companionLanes and separates same-lane pairs cleanly', () => {
    const heroSys = createHeroSystem();
    const customWorld = new SimWorld({
      seed: 5150,
      mode: 'standard_three_lane',
      heroIds: ['nightswallow', 'starspark', 'lanternkeeper'],
      companionLanes: ['mid', 'left'],
      hooks: heroSys.hooks,
    });
    const v1 = customWorld.getWorldView();
    const companions1 = v1.units.filter((u) => u.kind === 'hero' && !u.isPlayer);
    expect(companions1).toHaveLength(2);
    expect(companions1[0].heroId).toBe('starspark');
    expect(companions1[0].assignedLane).toBe('mid');
    expect(companions1[0].pos.x).toBeGreaterThan(500);
    expect(companions1[0].pos.x).toBeLessThan(700);
    expect(companions1[1].heroId).toBe('lanternkeeper');
    expect(companions1[1].assignedLane).toBe('left');
    expect(companions1[1].pos.x).toBeLessThan(350);

    // Duplicate lane assignment should offset the second companion horizontally so they never spawn stacked
    const dupWorld = new SimWorld({
      seed: 5151,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'lanternkeeper'],
      companionLanes: ['right', 'right'],
      hooks: heroSys.hooks,
    });
    const compsDup = dupWorld.getWorldView().units.filter((u) => u.kind === 'hero' && !u.isPlayer);
    expect(compsDup).toHaveLength(2);
    expect(compsDup[0].assignedLane).toBe('right');
    expect(compsDup[1].assignedLane).toBe('right');
    expect(Math.abs(compsDup[0].pos.x - compsDup[1].pos.x)).toBeGreaterThanOrEqual(20);
  });

  it('spawns player at STANDARD_HERO_SPAWN_POS and smart-respawns behind the outermost safe Mid tower', () => {
    // 1) Initial spawn frames the frontline (STANDARD_HERO_SPAWN_POS = 600, 860) and safe respawn lands behind Mid Outer (600, 800)
    let killedPhase1 = false;
    const world1 = new SimWorld({
      seed: 5201,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !killedPhase1 && ctx.world.tick >= 2) {
            killedPhase1 = true;
            ctx.applyDamage({ sourceId: hero.id, targetId: hero.id, amount: 99999, damageType: 'true' });
          }
        },
      },
    });
    const initView = world1.getWorldView();
    const initPlayer = initView.units.find((u) => u.id === initView.playerHeroId)!;
    expect(initPlayer.pos).toEqual(STANDARD_HERO_SPAWN_POS);

    stepMany(world1, 365);
    const respawnSafe = world1.getWorldView().units.find((u) => u.id === initView.playerHeroId)!;
    expect(respawnSafe.alive).toBe(true);
    expect(respawnSafe.pos.x).toBeCloseTo(600, 1);
    expect(respawnSafe.pos.y).toBeCloseTo(800, 1);

    // 2) If an enemy is crowding Mid Outer's respawn point (within 240px), fall back safely behind Mid Wall (600, 1180)
    let killedPhase2 = false;
    let movedEnemy = false;
    const world2 = new SimWorld({
      seed: 5202,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (ctx.world.phase === 'prep') {
            return [{ type: 'start_wave_early' }];
          }
          if (hero.isPlayer && !killedPhase2 && ctx.world.tick >= 120) {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              killedPhase2 = true;
              ctx.applyDamage({ sourceId: hero.id, targetId: hero.id, amount: 99999, damageType: 'true' });
            }
          }
          // Right before respawn tick, keep an enemy right on top of (600, 800) to force Wall fallback
          if (hero.isPlayer && killedPhase2 && !movedEnemy && ctx.world.tick >= 475) {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              movedEnemy = true;
              ctx.getUnit(enemy.id)!.pos = { x: 600, y: 800 };
              ctx.getUnit(enemy.id)!.hp = 99999;
              ctx.getUnit(enemy.id)!.maxHp = 99999;
            }
          }
          return undefined;
        },
      },
    });
    stepMany(world2, 485);
    const v2 = world2.getWorldView();
    const respawnFallbackWall = v2.units.find((u) => u.id === v2.playerHeroId)!;
    expect(movedEnemy).toBe(true);
    expect(respawnFallbackWall.alive).toBe(true);
    expect(respawnFallbackWall.pos.y).toBeGreaterThanOrEqual(1160);
    expect(respawnFallbackWall.pos.y).toBeLessThanOrEqual(1200);

    // 3) When all Mid towers are destroyed, fall back safely above the Beacon (600, 1510)
    let clearedMidAndKilled = false;
    const world3 = new SimWorld({
      seed: 5203,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !clearedMidAndKilled && ctx.world.tick >= 2) {
            clearedMidAndKilled = true;
            for (const u of ctx.world.units) {
              if (u.kind === 'tower' && u.lane === 'mid' && u.alive) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            ctx.applyDamage({ sourceId: hero.id, targetId: hero.id, amount: 99999, damageType: 'true' });
          }
        },
      },
    });
    stepMany(world3, 365);
    const v3 = world3.getWorldView();
    const respawnFallbackBeacon = v3.units.find((u) => u.id === v3.playerHeroId)!;
    expect(respawnFallbackBeacon.alive).toBe(true);
    expect(respawnFallbackBeacon.pos.x).toBeCloseTo(BEACON_POS.x, 1);
    expect(respawnFallbackBeacon.pos.y).toBeCloseTo(BEACON_POS.y - 110, 1);
  });

  it('applies calibrated three-lane tower modifiers (Left, Mid & Right) in standard_three_lane while keeping M0 tower at baseline', () => {
    const world = new SimWorld({
      seed: 5301,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const towers = world.getWorldView().units.filter((u) => u.kind === 'tower');
    const leftOuter = towers.find((t) => t.lane === 'left' && t.towerTier === 'outer')!;
    const midOuter = towers.find((t) => t.lane === 'mid' && t.towerTier === 'outer')!;
    const rightOuter = towers.find((t) => t.lane === 'right' && t.towerTier === 'outer')!;

    // Standard outer baseline is 1350 HP / 62 AD / 1.04 AS
    expect(midOuter.maxHp).toBe(Math.round(1350 * 1.12));
    expect(midOuter.attackDamage).toBe(Math.round(62 * 1.16));
    expect(midOuter.attackSpeed).toBe(Number((1.04 * 1.06).toFixed(3)));
    expect(leftOuter.maxHp).toBe(Math.round(1350 * 1.14));
    expect(leftOuter.attackDamage).toBe(Math.round(62 * 1.18));
    expect(leftOuter.attackSpeed).toBe(Number((1.04 * 1.08).toFixed(3)));
    expect(rightOuter.maxHp).toBe(Math.round(1350 * 1.3));
    expect(rightOuter.attackDamage).toBe(Math.round(62 * 1.44));
    expect(rightOuter.attackSpeed).toBe(Number((1.04 * 1.22).toFixed(3)));
    expect(midOuter.attackSpeed).toBeLessThan(leftOuter.attackSpeed);
    expect(leftOuter.attackSpeed).toBeLessThan(rightOuter.attackSpeed);

    // M0 single-lane remains strictly unmodified at baseline 1200 HP / 54 AD / 1.0 AS
    const m0World = new SimWorld({ seed: 5302, mode: 'm0_single_lane' });
    const m0Tower = m0World.getWorldView().units.find((u) => u.kind === 'tower')!;
    expect(m0Tower.maxHp).toBe(1200);
    expect(m0Tower.attackDamage).toBe(54);
    expect(m0Tower.attackSpeed).toBe(1);
  });
});
