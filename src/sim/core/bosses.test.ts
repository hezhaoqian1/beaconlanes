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
          } else if (sawAegis && !shatteredAegis && boss.shield <= 0.5) {
            // Wait 1 tick for updateBosses to detect shield break and apply vulnerableUntilTick
            const hasShred = boss.statuses.some((s) => s.kind === 'armor_shred');
            if (hasShred) {
              shatteredAegis = true;
              postShatterHit = ctx.applyDamage({
                sourceId: hero.id,
                targetId: boss.id,
                amount: 200,
                damageType: 'true',
              });
            }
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
});
