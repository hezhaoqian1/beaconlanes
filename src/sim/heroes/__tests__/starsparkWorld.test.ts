import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type HeroModuleHooks,
  type SimContext,
  type UnitState,
} from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import { createHeroSystem } from '../hooks';
import { getXpToNextLevel } from '../leveling';
import {
  STARSPARK_Q_DELAY_TICKS,
  STARSPARK_R_CRATER_DURATION_TICKS,
  STARSPARK_R_DELAY_TICKS,
  STARSPARK_R_MINI_METEOR_DELAY_TICKS,
  STARSPARK_W_DURATION_TICKS,
  computeStarsparkEPreview,
  computeStarsparkRPreview,
  computeStarsparkWPreview,
} from '../starspark';

interface StarsparkWorldOptions {
  targetLevel: number;
}

function createSetupHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: StarsparkWorldOptions,
): HeroModuleHooks {
  let leveled = false;
  let buffedEnemies = false;

  return {
    ...heroSystem.hooks,
    onHeroTick(ctx: SimContext, hero: UnitState) {
      if (hero.isPlayer && !leveled) {
        leveled = true;
        if (options.targetLevel > 1) {
          let totalXp = 0;
          for (let lv = hero.level ?? 1; lv < options.targetLevel; lv += 1) {
            totalXp += getXpToNextLevel(lv);
          }
          heroSystem.grantXp(hero, totalXp, ctx);
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
        }
      }
      if (!buffedEnemies && hero.isPlayer) {
        const enemies = ctx.world.units.filter(
          (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
        );
        if (enemies.length >= 3) {
          for (let i = 0; i < 3; i += 1) {
            const live = ctx.getUnit(enemies[i]!.id);
            if (live) {
              live.maxHp = 850;
              live.hp = 850;
              live.magicResist = 0;
            }
          }
          buffedEnemies = true;
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

describe('Starspark (观星焚烬·星火术士) real SimWorld M1 integration', () => {
  it('gathers enemies with E for mana refund, lands delayed R meteor + Lv12 mini-meteors + 3-stack chain detonation, and replays deterministically', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: StarsparkWorldOptions = { targetLevel: 12 };

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    // Advance until Starspark is within 320px of a cluster of >= 3 enemy minions
    let clusterCenter: { x: number; y: number } | null = null;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const hero = v.units.find((u) => u.id === heroId)!;
      const nearEnemies = v.units.filter(
        (u) =>
          u.alive &&
          u.team === 'enemy' &&
          Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= 320,
      );
      if (nearEnemies.length >= 3) {
        clusterCenter = {
          x: nearEnemies.reduce((s, u) => s + u.pos.x, 0) / nearEnemies.length,
          y: nearEnemies.reduce((s, u) => s + u.pos.y, 0) / nearEnemies.length,
        };
        break;
      }
    }
    expect(clusterCenter).not.toBeNull();
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    // 1) Cast E「聚星折跃」to gather enemies & refund mana + apply 1st 星灼 stack
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'E',
      targetPos: clusterCenter!,
    });
    world.step();
    const snapAfterE = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
    expect(snapAfterE.burningEnemyCount).toBeGreaterThanOrEqual(2);
    expect(snapAfterE.lastEManaRestored).toBeGreaterThan(0);

    // 2) Cast W「炽焰星轨」+ Q「星弧爆裂」onto burning enemies -> Q expands to 155px!
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'W',
      targetPos: clusterCenter!,
    });
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: clusterCenter!,
    });
    for (let i = 0; i < STARSPARK_Q_DELAY_TICKS + 2; i += 1) {
      world.step();
    }
    expect(heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick).lastQExpanded).toBe(
      true,
    );

    // 3) Cast R「陨星天坠」slightly ahead of current enemy pack -> 0.85s meteor + stun + 3 stacks + Lv12 mini-meteors + chain detonations!
    const preRView = world.getWorldView();
    const livingEnemies = preRView.units.filter((u) => u.alive && u.team === 'enemy');
    const rTarget = livingEnemies[0]
      ? { x: livingEnemies[0].pos.x, y: livingEnemies[0].pos.y + 45 }
      : clusterCenter!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: rTarget,
    });
    const rTotalSteps = STARSPARK_R_DELAY_TICKS + STARSPARK_R_MINI_METEOR_DELAY_TICKS + 40;
    let sawChainZone = false;
    let sawMiniMeteorZone = false;
    for (let i = 0; i < rTotalSteps; i += 1) {
      world.step();
      const v = world.getWorldView();
      if (v.zones.some((z) => z.label === '余烬星链')) sawChainZone = true;
      if (v.zones.some((z) => z.label === '小星陨')) sawMiniMeteorZone = true;
    }

    const finalView = world.getWorldView();
    const finalSnap = heroSystem.getStarsparkSnapshot(heroId, finalView.tick);
    expect(sawMiniMeteorZone).toBe(true);
    expect(sawChainZone || finalSnap.chainDetonationCount > 0).toBe(true);

    // Verify 100% deterministic replay digest parity when REUSING the same heroSystem (exercises contracts v1.3 onMatchReset!)
    const replayed = runReplay(
      world.getReplayLog(),
      finalView.tick,
      createSetupHooks(heroSystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(finalView),
    );
  });

  it('[R4-CROSS-1] blocks E mana refund and Q/W/E/R burn cache on out-of-leash (>345px) dormant beast while keeping 2->3 lethal chain detonation intact', () => {
    const heroSystem = createHeroSystem();
    let beastTested = false;
    let beastId = -1;
    let beastMaxHp = 0;
    let manaBeforeE = 0;
    let manaAfterE = 0;
    let eManaRestored = -1;
    let burnCountAfterE = -1;
    let qExpandedAfterQ = true;
    let burnCountAfterQ = -1;
    let burnCountAfterW = -1;
    let burnCountAfterR = -1;
    let phaseStep = 0;
    let stepStartTick = -1;

    const world = new SimWorld({
      seed: 6611,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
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
          if (hero.isPlayer && ctx.world.wave === 6 && ctx.world.phase === 'wave') {
            // Keep all lane enemies cleared and companions far away so only the dormant beast is in range
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              } else if (u.alive && u.kind === 'hero' && !u.isPlayer) {
                const liveComp = ctx.getUnit(u.id);
                if (liveComp) {
                  liveComp.pos = { x: 100, y: 1200 };
                }
              }
            }
            const beast = ctx.world.units.find(
              (u) => u.alive && u.kind === 'beast' && u.team === 'neutral',
            );
            if (!beast) {
              return heroSystem.hooks.onHeroTick?.(ctx, hero);
            }

            if (phaseStep === 0) {
              while ((hero.level ?? 1) < 6) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              beastId = beast.id;
              beastMaxHp = beast.maxHp;
              // Stand 370px east/west of lair (> 345px beast leash, inside E 360+165, Q 380+115, W 400+60, R 460+210!)
              const dirSign = beast.pos.x > ctx.world.mapWidth * 0.5 ? -1 : 1;
              hero.pos = { x: beast.pos.x + dirSign * 370, y: beast.pos.y };
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;
              manaBeforeE = hero.mana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E', { x: beast.pos.x, y: beast.pos.y });
              manaAfterE = hero.mana;
              const snapE = heroSystem.getStarsparkSnapshot(hero.id, ctx.world.tick);
              eManaRestored = snapE.lastEManaRestored;
              burnCountAfterE = snapE.burningEnemyCount;

              // Cast Q & W onto the dormant beast from 370px (W pulses immediately + again at +30 ticks)
              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: beast.pos.x, y: beast.pos.y });
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'W', { x: beast.pos.x, y: beast.pos.y });
              phaseStep = 1;
              stepStartTick = ctx.world.tick;
            } else if (phaseStep === 1 && ctx.world.tick >= stepStartTick + 34) {
              const snapQW = heroSystem.getStarsparkSnapshot(hero.id, ctx.world.tick);
              qExpandedAfterQ = snapQW.lastQExpanded;
              burnCountAfterQ = snapQW.burningEnemyCount;
              burnCountAfterW = snapQW.burningEnemyCount;

              // Cast R onto the dormant beast from 370px (wait past meteor impact + first crater pulse at +30 ticks)
              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', { x: beast.pos.x, y: beast.pos.y });
              phaseStep = 2;
              stepStartTick = ctx.world.tick;
            } else if (phaseStep === 2 && ctx.world.tick >= stepStartTick + STARSPARK_R_DELAY_TICKS + 35) {
              const snapR = heroSystem.getStarsparkSnapshot(hero.id, ctx.world.tick);
              burnCountAfterR = snapR.burningEnemyCount;
              beastTested = true;
              phaseStep = 3;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let t = 0; t < 35000; t += 1) {
      const v = world.getReadOnlyWorldView();
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
      if (beastTested) break;
    }

    expect(beastTested).toBe(true);
    const liveBeast = world.getWorldView().units.find((u) => u.id === beastId)!;
    expect(liveBeast.alive).toBe(true);
    expect(liveBeast.hp).toBe(beastMaxHp);
    expect(liveBeast.statuses.filter((s) => s.kind === 'burn' || s.kind === 'slow' || s.kind === 'stun')).toHaveLength(0);
    // E spent mana with ZERO refund and ZERO burn cache across E/Q/W/R
    expect(manaAfterE).toBeLessThan(manaBeforeE);
    expect(eManaRestored).toBe(0);
    expect(burnCountAfterE).toBe(0);
    expect(qExpandedAfterQ).toBe(false);
    expect(burnCountAfterQ).toBe(0);
    expect(burnCountAfterW).toBe(0);
    expect(burnCountAfterR).toBe(0);

    // Also verify real SimWorld 2-stack -> 3-stack lethal Q killing blow still triggers 「余烬星链」 EXACTLY ONCE
    const lethalSystem = createHeroSystem();
    let lethalSetupDone = false;
    let targetId = -1;
    let neighborId = -1;
    let neighborHpBeforeQ = 0;

    const lethalWorld = new SimWorld({
      seed: 6612,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: {
        ...lethalSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !lethalSetupDone) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length >= 2) {
              const liveTarget = ctx.getUnit(enemies[0]!.id)!;
              const liveNeighbor = ctx.getUnit(enemies[1]!.id)!;
              while ((hero.level ?? 1) < 6) {
                lethalSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              // Clear extra enemies so only target + clean neighbor exist, and hold Starspark outside 275px auto-attack range (320px <= 360px E / 380px Q)
              for (const u of enemies.slice(2)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
              const testX = ctx.world.mapWidth * 0.5;
              const testY = 300; // Far north of ally towers & ally minions
              liveTarget.pos = { x: testX, y: testY };
              hero.pos = { x: testX, y: testY + 320 };
              hero.mana = hero.maxMana;
              liveTarget.maxHp = 2000;
              liveTarget.hp = 2000;
              liveTarget.magicResist = 0;
              // Keep neighbor far OUTSIDE E's 165px vortex while stacking 2 burns on target so neighbor stays unburned!
              liveNeighbor.pos = { x: testX + 260, y: testY };
              liveNeighbor.maxHp = 2000;
              liveNeighbor.hp = 2000;
              liveNeighbor.magicResist = 0;
              targetId = liveTarget.id;
              neighborId = liveNeighbor.id;

              // Apply 2 stacks via E x2 ONLY onto target, then set HP so target survives 0.25s DoT (~5 dmg) and dies strictly to Lv6 Q (~131 dmg) on 2 -> 3!
              lethalSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E', { x: liveTarget.pos.x, y: liveTarget.pos.y });
              hero.mana = hero.maxMana;
              if (hero.skillCooldownTicks) hero.skillCooldownTicks.E = 0;
              lethalSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E', { x: liveTarget.pos.x, y: liveTarget.pos.y });
              liveTarget.hp = 95;
              // Now bring clean, unburned neighbor 95px east of target (<=140px chain radius) while offsetting Q orb 100px west of target
              // (so neighbor is 195px > 155px+radius from Q orb -> ONLY hit by 「余烬星链」 splash!)
              const orbTarget = { x: liveTarget.pos.x - 100, y: liveTarget.pos.y };
              liveNeighbor.pos = { x: liveTarget.pos.x + 95, y: liveTarget.pos.y };
              expect(liveNeighbor.statuses.some((s) => s.kind === 'burn')).toBe(false);
              neighborHpBeforeQ = liveNeighbor.hp;
              hero.mana = hero.maxMana;
              lethalSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', orbTarget);
              lethalSetupDone = true;
            }
          }
          return lethalSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    lethalWorld.enqueueCommand({ type: 'start_wave_early' });
    let aliveBeforeQDetonate = false;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      lethalWorld.step();
      if (lethalSetupDone) {
        for (let k = 0; k < STARSPARK_Q_DELAY_TICKS - 1; k += 1) {
          lethalWorld.step();
        }
        const preDet = lethalWorld.getWorldView().units.find((u) => u.id === targetId);
        aliveBeforeQDetonate = Boolean(preDet && preDet.alive && preDet.hp > 0);
        for (let k = 0; k < 5; k += 1) {
          lethalWorld.step();
        }
        break;
      }
    }

    expect(lethalSetupDone).toBe(true);
    expect(aliveBeforeQDetonate).toBe(true);
    const lethalView = lethalWorld.getWorldView();
    const deadTarget = lethalView.units.find((u) => u.id === targetId);
    const hitNeighbor = lethalView.units.find((u) => u.id === neighborId)!;
    const lethalSnap = lethalSystem.getStarsparkSnapshot(lethalView.playerHeroId, lethalView.tick);
    expect(!deadTarget || !deadTarget.alive).toBe(true);
    // Exactly 1 chain detonation on 2->3 lethal Q blow, splashing onto the previously unburned neighbor 95px away (outside Q radius)!
    expect(lethalSnap.chainDetonationCount).toBe(1);
    expect(hitNeighbor.hp).toBeLessThan(neighborHpBeforeQ);
    expect(hitNeighbor.statuses.some((s) => s.kind === 'burn')).toBe(true);
  });

  it('aligns computeStarsparkW/E/RPreview 1:1 with live SimWorld casts and ticks down telemetry countdowns deterministically', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: StarsparkWorldOptions = { targetLevel: 12 };
    const m0PlayBounds = { minX: 445, maxX: 755, minY: 120, maxY: 1680 };

    const world = new SimWorld({
      seed: 20261130,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    let clusterCenter: { x: number; y: number } | null = null;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const hero = v.units.find((u) => u.id === heroId)!;
      const nearEnemies = v.units.filter(
        (u) =>
          u.alive &&
          u.team === 'enemy' &&
          Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= 320,
      );
      if (nearEnemies.length >= 3) {
        clusterCenter = {
          x: nearEnemies.reduce((s, u) => s + u.pos.x, 0) / nearEnemies.length,
          y: nearEnemies.reduce((s, u) => s + u.pos.y, 0) / nearEnemies.length,
        };
        break;
      }
    }
    expect(clusterCenter).not.toBeNull();
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    // 1) W preview vs live W cast: corridor hit targets & activeTrailRemainingSeconds countdown
    //    (Casting W first also spends 80 mana so subsequent E refund is never clipped by maxMana!)
    const viewBeforeW = world.getWorldView();
    const heroBeforeW = viewBeforeW.units.find((u) => u.id === heroId)!;
    const snapBeforeW = heroSystem.getStarsparkSnapshot(heroId, viewBeforeW.tick);
    const wTarget = clusterCenter!;
    const wPrev = computeStarsparkWPreview(
      heroBeforeW,
      viewBeforeW.units,
      wTarget,
      viewBeforeW.mapWidth,
      viewBeforeW.mapHeight,
      snapBeforeW.burnStacksByTarget,
    );
    expect(wPrev.canCast).toBe(true);
    expect(wPrev.hitTargetIds.length).toBeGreaterThanOrEqual(2);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W', targetPos: wTarget });
    world.step();
    const viewAfterW = world.getWorldView();
    const snapAfterW = heroSystem.getStarsparkSnapshot(heroId, viewAfterW.tick);
    expect(snapAfterW.activeTrailCount).toBe(1);
    expect(snapAfterW.activeTrailRemainingSeconds).toBeGreaterThan(2.8);
    let verifiedWCount = 0;
    for (const id of wPrev.hitTargetIds) {
      const unitAfterW = viewAfterW.units.find((u) => u.id === id);
      if (unitAfterW && unitAfterW.alive) {
        expect(unitAfterW.statuses.some((s) => s.kind === 'slow')).toBe(true);
        expect(snapAfterW.burnStacksByTarget?.[id]).toBeGreaterThanOrEqual(1);
        verifiedWCount += 1;
      }
    }
    expect(verifiedWCount).toBeGreaterThanOrEqual(2);

    // 2) E preview vs live E cast: hit targets, pull destinations, exact mana refund & eRefundFlashRemainingSeconds
    const heroBeforeE = viewAfterW.units.find((u) => u.id === heroId)!;
    const ePrev = computeStarsparkEPreview(
      heroBeforeE,
      viewAfterW.units,
      clusterCenter!,
      viewAfterW.mapWidth,
      viewAfterW.mapHeight,
      m0PlayBounds,
      snapAfterW.burnStacksByTarget,
    );
    expect(ePrev.canCast).toBe(true);
    expect(ePrev.hitTargetIds.length).toBeGreaterThanOrEqual(2);
    expect(ePrev.pullPreviews.length).toBeGreaterThanOrEqual(2);
    expect(ePrev.expectedManaRefund).toBeGreaterThan(0);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E', targetPos: clusterCenter! });
    world.step();
    const viewAfterE = world.getWorldView();
    const snapAfterE = heroSystem.getStarsparkSnapshot(heroId, viewAfterE.tick);
    expect(snapAfterE.lastEManaRestored).toBe(ePrev.expectedManaRefund);
    expect(snapAfterE.eRefundFlashRemainingSeconds).toBeGreaterThan(2.0);
    let verifiedEHitCount = 0;
    for (const id of ePrev.hitTargetIds) {
      const unitAfterE = viewAfterE.units.find((u) => u.id === id);
      if (unitAfterE && unitAfterE.alive) {
        expect(snapAfterE.burnStacksByTarget?.[id]).toBeGreaterThanOrEqual(1);
        verifiedEHitCount += 1;
      }
    }
    expect(verifiedEHitCount).toBeGreaterThanOrEqual(2);
    let verifiedEPullCount = 0;
    for (const pull of ePrev.pullPreviews) {
      const pulledUnit = viewAfterE.units.find((u) => u.id === pull.targetId);
      if (pulledUnit && pulledUnit.alive) {
        // Account for 1 tick of minion steering/separation after instant E displacement
        expect(
          Math.hypot(pulledUnit.pos.x - pull.toPos.x, pulledUnit.pos.y - pull.toPos.y),
        ).toBeLessThan(12);
        verifiedEPullCount += 1;
      }
    }
    expect(verifiedEPullCount).toBeGreaterThanOrEqual(2);

    // Step 60 ticks (1s) and verify trail countdown ticks down by ~1s
    for (let i = 0; i < SIM_TICK_RATE; i += 1) {
      world.step();
    }
    const snapMidTrail = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
    expect(snapMidTrail.activeTrailRemainingSeconds).toBeLessThan(2.2);
    expect(snapMidTrail.activeTrailRemainingSeconds).toBeGreaterThan(1.7);

    // 3) R preview (Lv12) vs live R cast: meteor countdown -> impact crater timer -> chain flash -> expiry
    const viewBeforeR = world.getWorldView();
    const heroBeforeR = viewBeforeR.units.find((u) => u.id === heroId)!;
    const liveEnemies = viewBeforeR.units.filter((u) => u.alive && u.team === 'enemy');
    const rTarget = liveEnemies[0]
      ? { x: liveEnemies[0].pos.x, y: liveEnemies[0].pos.y + 30 }
      : clusterCenter!;
    const snapBeforeR = heroSystem.getStarsparkSnapshot(heroId, viewBeforeR.tick);
    const rPrev = computeStarsparkRPreview(
      heroBeforeR,
      viewBeforeR.units,
      rTarget,
      viewBeforeR.mapWidth,
      viewBeforeR.mapHeight,
      snapBeforeR.burnStacksByTarget,
    );
    expect(rPrev.canCast).toBe(true);
    expect(rPrev.spawnsMiniMeteors).toBe(true);
    expect(rPrev.miniMeteors).toHaveLength(3);
    expect(rPrev.primaryHitTargetIds.length).toBeGreaterThanOrEqual(1);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R', targetPos: rTarget });
    world.step();
    const snapRStart = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
    expect(snapRStart.activeMeteorCountdownSeconds).toBeGreaterThan(0.75);
    expect(snapRStart.activeMeteorCountdownSeconds).toBeLessThanOrEqual(0.85);

    // Advance to primary meteor impact tick
    let peakCraterSec = 0;
    let peakChainFlash = 0;
    let peakLastChains = 0;
    for (let i = 0; i < STARSPARK_R_DELAY_TICKS + 2; i += 1) {
      world.step();
      const s = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
      if ((s.activeCraterRemainingSeconds ?? 0) > peakCraterSec) {
        peakCraterSec = s.activeCraterRemainingSeconds ?? 0;
      }
      if ((s.chainFlashRemainingSeconds ?? 0) > peakChainFlash) {
        peakChainFlash = s.chainFlashRemainingSeconds ?? 0;
      }
      if ((s.lastChainDetonationCount ?? 0) > peakLastChains) {
        peakLastChains = s.lastChainDetonationCount ?? 0;
      }
    }
    const snapPostImpact = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
    expect(snapPostImpact.activeMeteorCountdownSeconds).toBe(0);
    expect(peakCraterSec).toBeGreaterThan(1.8);

    // Advance past remaining trail, mini-meteors, and crater duration -> all timers tick cleanly to 0
    const finishTicks = Math.max(
      STARSPARK_W_DURATION_TICKS,
      STARSPARK_R_CRATER_DURATION_TICKS + STARSPARK_R_MINI_METEOR_DELAY_TICKS + 20,
    );
    for (let i = 0; i < finishTicks; i += 1) {
      world.step();
      const s = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
      if ((s.chainFlashRemainingSeconds ?? 0) > peakChainFlash) {
        peakChainFlash = s.chainFlashRemainingSeconds ?? 0;
      }
      if ((s.lastChainDetonationCount ?? 0) > peakLastChains) {
        peakLastChains = s.lastChainDetonationCount ?? 0;
      }
    }
    const finalView = world.getWorldView();
    const finalSnap = heroSystem.getStarsparkSnapshot(heroId, finalView.tick);
    expect(finalSnap.activeTrailRemainingSeconds).toBe(0);
    expect(finalSnap.activeMeteorCountdownSeconds).toBe(0);
    expect(finalSnap.activeCraterRemainingSeconds).toBe(0);
    expect(finalSnap.chainDetonationCount).toBeGreaterThanOrEqual(1);
    expect(peakChainFlash).toBeGreaterThan(2.0);
    expect(peakLastChains).toBeGreaterThanOrEqual(1);

    // 4) Full replay digest + Starspark snapshot determinism parity
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      world.getReplayLog(),
      finalView.tick,
      createSetupHooks(replaySystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(finalView),
    );
    expect(replaySystem.getStarsparkSnapshot(heroId, finalView.tick)).toEqual(finalSnap);
  });
});
