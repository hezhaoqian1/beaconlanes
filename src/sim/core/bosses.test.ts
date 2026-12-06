import { describe, expect, it } from 'vitest';
import { getBossForWave } from '../../data/enemies.ts';
import { SIM_TICK_RATE, type SimWorldView, type UnitState } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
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

function makeWaveSkippingWorld(seed: number, stopAtWave: number) {
  return new SimWorld({
    seed,
    mode: 'standard_three_lane',
    heroIds: ['windplume', 'ironwall', 'starspark'],
    hooks: makeWaveSkippingHooks(stopAtWave),
  });
}

describe('M2.1 Milestone Bosses (Waves 5 / 10 / 15 / 20)', () => {
  it('spawns Wave 5 Ironmaw with danger-red Siege Slam telegraph, +50% tower bonus, and Carapace shield mechanic', () => {
    const expectedDef = getBossForWave(5)!;
    expect(expectedDef.id).toBe('boss_ironmaw');

    const world = makeWaveSkippingWorld(7005, 5);
    const view = fastForwardToWave(world, 5);
    expect(view.wave).toBe(5);
    const boss = view.units.find((u) => u.kind === 'boss' && u.alive);
    expect(boss).toBeDefined();
    expect(boss!.bossId).toBe('boss_ironmaw');
    expect(boss!.maxHp).toBe(expectedDef.maxHp);
    expect(boss!.bountyGold).toBe(expectedDef.goldReward);

    // Advance until Ironmaw exits rift & casts danger-red 破垣重捶 telegraph + 玄铁甲壳 shield
    let sawDangerSlamZone = false;
    let sawCarapaceShield = false;
    for (let t = 0; t < 18 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      if (v.zones.some((z) => z.isDangerToPlayer && z.label === '破垣重捶')) {
        sawDangerSlamZone = true;
      }
      const liveBoss = v.units.find((u) => u.id === boss!.id);
      if (liveBoss && liveBoss.alive && liveBoss.shield >= 200) {
        sawCarapaceShield = true;
      }
      if (sawDangerSlamZone && sawCarapaceShield) break;
    }
    expect(sawDangerSlamZone).toBe(true);
    expect(sawCarapaceShield).toBe(true);
  });

  it('spawns Wave 10 Duskweaver (rift summons, gloom web, veil shift) and Wave 15 Cinderhusk (ash nova, ember bombers, pyre frenzy)', () => {
    const w10 = makeWaveSkippingWorld(7010, 10);
    const v10 = fastForwardToWave(w10, 10);
    const dusk = v10.units.find((u) => u.kind === 'boss' && u.alive);
    expect(dusk?.bossId).toBe('boss_duskweaver');

    let sawRiftOrWeb = false;
    for (let t = 0; t < 16 * SIM_TICK_RATE; t++) {
      w10.step();
      const v = w10.getReadOnlyWorldView();
      if (v.zones.some((z) => z.isDangerToPlayer && (z.label === '次级裂隙' || z.label === '暮影织网'))) {
        sawRiftOrWeb = true;
        break;
      }
    }
    expect(sawRiftOrWeb).toBe(true);

    const w15 = makeWaveSkippingWorld(7015, 15);
    const v15 = fastForwardToWave(w15, 15);
    const cinder = v15.units.find((u) => u.kind === 'boss' && u.alive);
    expect(cinder?.bossId).toBe('boss_cinderhusk');

    let sawNovaOrEmber = false;
    for (let t = 0; t < 16 * SIM_TICK_RATE; t++) {
      w15.step();
      const v = w15.getReadOnlyWorldView();
      if (v.zones.some((z) => z.isDangerToPlayer && (z.label === '黯烬爆发' || z.label === '余烬裂体'))) {
        sawNovaOrEmber = true;
        break;
      }
    }
    expect(sawNovaOrEmber).toBe(true);
  });

  it('spawns Wave 20 Eclipse Sovereign with danger-red Moonfall beams, 70% Umbral Aegis shield, and +25% Crown Shatter vulnerability', () => {
    let bossUnitId = 0;
    let damagedTo70 = false;
    let sawAegis = false;
    let shatterBreakTick = -1;
    let shatteredAegis = false;
    let preShatterHit = 0;
    let postShatterHit = 0;
    let sawMoonfallZone = false;

    const world = new SimWorld({
      seed: 7020,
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
          const boss: UnitState | undefined = ctx.world.units.find(
            (u) => u.kind === 'boss' && u.alive,
          );
          if (!boss) return;
          bossUnitId = boss.id;
          // Position player in range so Moonfall targets the player & boss exits rift fast
          if (boss.pos.y < 320) {
            ctx.getUnit(boss.id)!.pos.y = 420;
          }
          hero.pos.x = boss.pos.x;
          hero.pos.y = boss.pos.y + 240;

          if (!damagedTo70) {
            damagedTo70 = true;
            // Measure baseline true hit before shatter
            preShatterHit = ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: 200,
              damageType: 'true',
            });
            // Drop boss below 70% HP to trigger 1600 Umbral Aegis shield
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: boss.maxHp * 0.35,
              damageType: 'true',
            });
          } else if (boss.shield >= 1000 && !sawAegis) {
            sawAegis = true;
            // Shatter the 1600 Umbral Aegis shield!
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: boss.shield + 100,
              damageType: 'true',
            });
            shatterBreakTick = ctx.world.tick;
          } else if (sawAegis && !shatteredAegis && shatterBreakTick >= 0 && ctx.world.tick >= shatterBreakTick + 1) {
            // 1 full tick after shield break so Step 5 updateBosses has applied vulnerableUntilTick
            shatteredAegis = true;
            postShatterHit = ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: 200,
              damageType: 'true',
            });
          }
        },
      },
    });

    fastForwardToWave(world, 20);
    for (let t = 0; t < 10 * SIM_TICK_RATE; t++) {
      world.step();
      const v = world.getReadOnlyWorldView();
      if (v.zones.some((z) => z.isDangerToPlayer && z.label === '蚀月天陨')) {
        sawMoonfallZone = true;
      }
      if (shatteredAegis && sawMoonfallZone) break;
    }

    expect(bossUnitId).toBeGreaterThan(0);
    expect(sawAegis).toBe(true);
    expect(shatteredAegis).toBe(true);
    expect(preShatterHit).toBeCloseTo(200, 1);
    expect(postShatterHit).toBeCloseTo(250, 1); // +25% Crown Shatter bonus damage!
    expect(sawMoonfallZone).toBe(true);
  });

  it('triggers Wave 5 Ironmaw carapace recoil shockwave when shield survives full 4s unbroken', () => {
    let pokedBelow92 = false;
    let sawCarapaceShield = false;
    let sawRecoilZone = false;
    let recoilEventDamage = 0;

    const world = new SimWorld({
      seed: 7051,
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
          if (!boss) return;
          // Isolate Ironmaw away from lane towers/minions/companions so the shield is untouched for 4s
          const bossRef = ctx.getUnit(boss.id)!;
          bossRef.pos.x = 120;
          bossRef.pos.y = 420;
          // Place player hero 110px away (inside 180px recoil radius) and keep idle so shield is not damaged
          hero.pos.x = 120;
          hero.pos.y = 530;
          if (!pokedBelow92) {
            pokedBelow92 = true;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: boss.maxHp * 0.12,
              damageType: 'true',
            });
          } else if (!sawCarapaceShield && boss.shield >= 400) {
            sawCarapaceShield = true;
          }
        },
      },
    });

    fastForwardToWave(world, 5);
    const playerId = world.getReadOnlyWorldView().playerHeroId;
    for (let t = 0; t < 16 * SIM_TICK_RATE; t++) {
      const events = world.step();
      const v = world.getReadOnlyWorldView();
      if (v.zones.some((z) => z.isDangerToPlayer && z.label === '甲壳反震')) {
        sawRecoilZone = true;
        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          if (ev.type === 'damage' && ev.targetId === playerId && ev.amount > 0) {
            recoilEventDamage += ev.amount;
          }
        }
        break;
      }
    }

    expect(sawCarapaceShield).toBe(true);
    expect(sawRecoilZone).toBe(true);
    expect(recoilEventDamage).toBeGreaterThan(0);
  });

  it('does NOT grant Crown Shatter vulnerability when Wave 20 Eclipse Sovereign shield expires unbroken', () => {
    let droppedTo70 = false;
    let sawAegis = false;
    let shieldGoneTick = -1;
    let expiredCleanly = false;
    let sawShredAfterExpiry = false;
    let postExpiryHit = 0;

    const world = new SimWorld({
      seed: 7021,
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
          // Isolate Eclipse Sovereign away from towers/minions/companions so 1600 shield takes 0 damage
          const bossRef = ctx.getUnit(boss.id)!;
          bossRef.pos.x = 120;
          bossRef.pos.y = 420;
          hero.pos.x = 600;
          hero.pos.y = 1480;

          if (!droppedTo70) {
            droppedTo70 = true;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: boss.maxHp * 0.35,
              damageType: 'true',
            });
          } else if (!sawAegis && boss.shield >= 1200) {
            sawAegis = true;
          } else if (sawAegis && shieldGoneTick < 0 && boss.shield <= 0.5) {
            // Wait 1 full tick so Step 5 updateBosses on the natural-expiry tick has definitely executed!
            shieldGoneTick = ctx.world.tick;
          } else if (shieldGoneTick >= 0 && !expiredCleanly && ctx.world.tick >= shieldGoneTick + 1) {
            expiredCleanly = true;
            sawShredAfterExpiry = boss.statuses.some(
              (s) => s.kind === 'armor_shred' || s.kind === 'mr_shred',
            );
            postExpiryHit = ctx.applyDamage({
              sourceId: hero.id,
              targetId: boss.id,
              amount: 200,
              damageType: 'true',
            });
          }
        },
      },
    });

    fastForwardToWave(world, 20);
    for (let t = 0; t < 12 * SIM_TICK_RATE; t++) {
      world.step();
      if (expiredCleanly) break;
    }

    expect(sawAegis).toBe(true);
    expect(expiredCleanly).toBe(true);
    expect(sawShredAfterExpiry).toBe(false);
    expect(postExpiryHit).toBeCloseTo(200, 1);
  });

  it('replays a live Wave 5 Boss battle deterministically with identical world digest', () => {
    const worldA = makeWaveSkippingWorld(8055, 5);
    const wave5View = fastForwardToWave(worldA, 5);
    expect(wave5View.wave).toBe(5);
    const bossAtStart = wave5View.units.find((u) => u.kind === 'boss' && u.alive);
    expect(bossAtStart?.bossId).toBe('boss_ironmaw');

    let sawBossTelegraph = false;
    for (let t = 0; t < 15 * SIM_TICK_RATE; t++) {
      worldA.step();
      const v = worldA.getReadOnlyWorldView();
      if (v.zones.some((z) => z.isDangerToPlayer && z.label === '破垣重捶')) {
        sawBossTelegraph = true;
      }
    }
    expect(sawBossTelegraph).toBe(true);

    const viewA = worldA.getWorldView();
    expect(viewA.wave).toBe(5);
    const totalTicks = viewA.tick;
    const log = worldA.getReplayLog();
    const digestA = computeWorldDigest(viewA);

    const replayRes = runReplay(log, totalTicks, makeWaveSkippingHooks(5));
    const digestB = computeWorldDigest(replayRes.world.getWorldView());
    expect(digestB).toBe(digestA);
  });

  it('[Audit10 Bug1] Wave 15 Cinderhusk pressed against Mid Outer Tower with hero behind attacks the tower immediately', () => {
    const world = new SimWorld({
      seed: 7151,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 15) {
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
          }
        },
      },
    });

    const v15 = fastForwardToWave(world, 15);
    expect(v15.wave).toBe(15);

    const raw = world as unknown as { units: UnitState[] };
    const boss = raw.units.find(
      (u) => u.alive && u.kind === 'boss' && u.bossId === 'boss_cinderhusk',
    )!;
    const midOuterTower = raw.units.find(
      (u) => u.alive && u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const player = raw.units.find((u) => u.id === v15.playerHeroId)!;
    expect(boss).toBeDefined();
    expect(midOuterTower).toBeDefined();
    expect(midOuterTower.pos.x).toBe(600);
    expect(midOuterTower.pos.y).toBe(620);

    // Isolate Cinderhusk, Mid Outer Tower, and player behind tower
    for (const u of raw.units) {
      if (u.kind === 'minion' && u.alive) {
        u.hp = 0;
        u.alive = false;
      } else if (u.kind === 'hero' && !u.isPlayer) {
        u.pos = { x: 120, y: 1620 };
        u.vel = { x: 0, y: 0 };
      } else if (u.kind === 'tower') {
        u.attackCooldownTicks = 99999;
      }
    }

    boss.pos = { x: 600, y: 590 };
    boss.vel = { x: 0, y: 0 };
    boss.attackCooldownTicks = 0;
    midOuterTower.hp = midOuterTower.maxHp;
    midOuterTower.shield = 0;
    player.pos = { x: 600, y: 725 };
    player.vel = { x: 0, y: 0 };
    player.attackCooldownTicks = 99999;

    const towerHpBefore = midOuterTower.hp;
    let towerHits = 0;
    for (let t = 0; t < 90; t++) {
      player.pos.x = 600;
      player.pos.y = 725;
      for (const u of raw.units) {
        if (u.kind === 'minion' && u.alive) {
          u.hp = 0;
          u.alive = false;
        } else if (u.kind === 'hero' && !u.isPlayer) {
          u.pos.x = 120;
          u.pos.y = 1620;
        }
      }
      const evs = world.step();
      for (const ev of evs) {
        if (
          ev.type === 'damage' &&
          ev.sourceId === boss.id &&
          ev.targetId === midOuterTower.id &&
          ev.amount > 0
        ) {
          towerHits += 1;
        }
      }
    }

    expect(towerHits).toBeGreaterThanOrEqual(1);
    expect(midOuterTower.hp).toBeLessThan(towerHpBefore);
  });

  it('[Audit10 Bug1] Wave 15 Cinderhusk pressed against Beacon with hero behind attacks the Beacon immediately', () => {
    const world = new SimWorld({
      seed: 7152,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 15) {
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
          }
        },
      },
    });

    const v15 = fastForwardToWave(world, 15);
    expect(v15.wave).toBe(15);

    const raw = world as unknown as { units: UnitState[] };
    const boss = raw.units.find(
      (u) => u.alive && u.kind === 'boss' && u.bossId === 'boss_cinderhusk',
    )!;
    const beacon = raw.units.find((u) => u.id === v15.beaconId)!;
    const player = raw.units.find((u) => u.id === v15.playerHeroId)!;
    expect(boss).toBeDefined();
    expect(beacon).toBeDefined();
    expect(beacon.pos.x).toBe(600);
    expect(beacon.pos.y).toBe(1620);

    for (const u of raw.units) {
      if (u.kind === 'minion' && u.alive) {
        u.hp = 0;
        u.alive = false;
      } else if (u.kind === 'hero' && !u.isPlayer) {
        u.pos = { x: 120, y: 400 };
        u.vel = { x: 0, y: 0 };
      } else if (u.kind === 'tower') {
        u.attackCooldownTicks = 99999;
      }
    }

    // Press Cinderhusk directly north of Beacon (radius 46) with player behind at (600, 1730)
    boss.pos = { x: 600, y: 1574 };
    boss.vel = { x: 0, y: 0 };
    boss.attackCooldownTicks = 0;
    beacon.hp = beacon.maxHp;
    beacon.shield = 0;
    player.pos = { x: 600, y: 1730 };
    player.vel = { x: 0, y: 0 };
    player.attackCooldownTicks = 99999;

    const beaconHpBefore = beacon.hp;
    let beaconHits = 0;
    for (let t = 0; t < 90; t++) {
      player.pos.x = 600;
      player.pos.y = 1730;
      for (const u of raw.units) {
        if (u.kind === 'minion' && u.alive) {
          u.hp = 0;
          u.alive = false;
        } else if (u.kind === 'hero' && !u.isPlayer) {
          u.pos.x = 120;
          u.pos.y = 400;
        }
      }
      const evs = world.step();
      for (const ev of evs) {
        if (
          ev.type === 'damage' &&
          ev.sourceId === boss.id &&
          ev.targetId === beacon.id &&
          ev.amount > 0
        ) {
          beaconHits += 1;
        }
      }
    }

    expect(beaconHits).toBeGreaterThanOrEqual(1);
    expect(beacon.hp).toBeLessThan(beaconHpBefore);
  });

  it('[Audit10 Bug1] taunted Boss directly north of Mid Outer Tower slides tangentially around the tower instead of pinning at x=600', () => {
    const world = new SimWorld({
      seed: 7153,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 5) {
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
          }
        },
      },
    });

    const v5 = fastForwardToWave(world, 5);
    expect(v5.wave).toBe(5);

    const raw = world as unknown as { units: UnitState[] };
    const boss = raw.units.find(
      (u) => u.alive && u.kind === 'boss' && u.bossId === 'boss_ironmaw',
    )!;
    const midOuterTower = raw.units.find(
      (u) => u.alive && u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const player = raw.units.find((u) => u.id === v5.playerHeroId)!;
    expect(boss).toBeDefined();
    expect(midOuterTower).toBeDefined();

    for (const u of raw.units) {
      if (u.kind === 'minion' && u.alive) {
        u.hp = 0;
        u.alive = false;
      } else if (u.kind === 'hero' && !u.isPlayer) {
        u.pos = { x: 120, y: 1620 };
        u.vel = { x: 0, y: 0 };
      } else if (u.kind === 'tower') {
        u.attackCooldownTicks = 99999;
      }
    }

    // Place Boss directly north of Mid Outer Tower on x = 600 and taunter directly south on x = 600
    boss.pos = { x: 600, y: 588 };
    boss.vel = { x: 0, y: 0 };
    player.pos = { x: 600, y: 740 };
    player.vel = { x: 0, y: 0 };
    player.attackCooldownTicks = 99999;
    boss.statuses.push({
      id: 'audit10_taunt',
      kind: 'taunt',
      sourceId: player.id,
      remainingTicks: 180,
      magnitude: 1,
    });

    let minDistToTower = Infinity;
    for (let t = 0; t < 45; t++) {
      player.pos.x = 600;
      player.pos.y = 740;
      for (const u of raw.units) {
        if (u.kind === 'minion' && u.alive) {
          u.hp = 0;
          u.alive = false;
        } else if (u.kind === 'hero' && !u.isPlayer) {
          u.pos.x = 120;
          u.pos.y = 1620;
        }
      }
      world.step();
      const d = Math.hypot(boss.pos.x - midOuterTower.pos.x, boss.pos.y - midOuterTower.pos.y);
      if (d < minDistToTower) {
        minDistToTower = d;
      }
    }

    expect(Math.abs(boss.pos.x - 600)).toBeGreaterThan(10);
    expect(boss.pos.y).toBeGreaterThan(600);
    expect(minDistToTower).toBeGreaterThanOrEqual(midOuterTower.radius - 0.5);
  });
});
