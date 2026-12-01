import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type EntityId,
  type HeroModuleHooks,
  type UnitState,
  type Vec2,
} from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import {
  DUSKBELL_Q_RANGE,
  DUSKBELL_R_DURATION_TICKS,
  createHeroSystem,
  decideCompanionCommands,
  getXpToNextLevel,
} from '../index';

function withDuskbellTestHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  targetLevel: number,
  extraOnHeroTick?: (
    ctx: Parameters<NonNullable<HeroModuleHooks['onHeroTick']>>[0],
    hero: UnitState,
  ) => void,
): HeroModuleHooks {
  let leveled = false;
  return {
    ...heroSystem.hooks,
    onHeroTick(ctx, hero) {
      if (!leveled && hero.isPlayer && targetLevel > 1) {
        let xpNeeded = 0;
        for (let lv = hero.level ?? 1; lv < targetLevel; lv += 1) {
          xpNeeded += getXpToNextLevel(lv);
        }
        heroSystem.grantXp(hero, xpNeeded, ctx);
        hero.hp = hero.maxHp;
        hero.mana = hero.maxMana;
        leveled = true;
      }
      extraOnHeroTick?.(ctx, hero);
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

function getPlayerHero(world: SimWorld): UnitState {
  const view = world.getWorldView();
  const hero = view.units.find((u) => u.id === view.playerHeroId);
  if (!hero) {
    throw new Error('Player hero not found in SimWorldView');
  }
  return hero;
}

function advanceUntilEnemyWithin(
  world: SimWorld,
  origin: Vec2,
  radius: number,
  maxTicks = 45 * SIM_TICK_RATE,
): UnitState | null {
  for (let i = 0; i < maxTicks; i += 1) {
    world.step();
    const view = world.getWorldView();
    const enemy = view.units.find(
      (u) =>
        u.alive &&
        u.team === 'enemy' &&
        Math.hypot(u.pos.x - origin.x, u.pos.y - origin.y) <= radius,
    );
    if (enemy) {
      return enemy;
    }
  }
  return null;
}

describe('Duskbell (暮钟) live SimWorld integration', () => {
  it('spawns in SimWorld, levels to Lv12, casts W/Q/R, shares W shield with tower, and triggers Lv12 R expiry burst', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: withDuskbellTestHooks(heroSystem, 12),
    });

    world.step();
    const initialView = world.getWorldView();
    const hero = getPlayerHero(world);
    expect(hero.heroId).toBe('duskbell');
    expect(hero.level).toBe(12);

    const outerTower = initialView.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.alive,
    )!;
    expect(outerTower).toBeDefined();

    // 走到外塔附近并提前开波等待首波敌兵进场
    const targetPos = { x: outerTower.pos.x, y: outerTower.pos.y - 40 };
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      const h = getPlayerHero(world);
      const dx = targetPos.x - h.pos.x;
      const dy = targetPos.y - h.pos.y;
      const d = Math.hypot(dx, dy);
      if (d <= 14) {
        world.enqueueCommand({ type: 'move', heroId: h.id, dir: { x: 0, y: 0 } });
        world.step();
        break;
      }
      world.enqueueCommand({ type: 'move', heroId: h.id, dir: { x: dx / d, y: dy / d } });
      world.step();
    }
    world.enqueueCommand({ type: 'start_wave_early' });

    const firstEnemy = advanceUntilEnemyWithin(
      world,
      getPlayerHero(world).pos,
      DUSKBELL_Q_RANGE - 30,
    );
    expect(firstEnemy).not.toBeNull();

    // 释放 W「青钟护垣」：自身与 260 码内外塔同步获得护盾
    const heroId = getPlayerHero(world).id;
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    const afterW = world.getWorldView();
    const heroAfterW = getPlayerHero(world);
    const towerAfterW = afterW.units.find((u) => u.id === outerTower.id)!;
    expect(heroAfterW.shield).toBeGreaterThan(0);
    expect(towerAfterW.shield).toBeGreaterThan(0);
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeStacks).toBe(1);

    // 释放 Q「鸣铎震波」命中敌军叠至 2 层钟韵
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: { x: firstEnemy!.pos.x, y: firstEnemy!.pos.y },
    });
    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeStacks).toBe(2);
    expect(heroSystem.getDuskbellSnapshot(heroId).lastQHitCount).toBeGreaterThanOrEqual(1);

    // 释放 R「巨钟镇岳」叠满 3 层钟韵并展开 4 秒「镇垣结界」
    const liveEnemy = world
      .getWorldView()
      .units.find((u) => u.alive && u.team === 'enemy');
    expect(liveEnemy).toBeDefined();
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: { x: liveEnemy!.pos.x, y: liveEnemy!.pos.y },
    });
    world.step();
    const snapAfterR = heroSystem.getDuskbellSnapshot(heroId);
    expect(snapAfterR.chimeStacks).toBe(3);
    expect(snapAfterR.activeSanctuaries).toBe(1);
    expect(snapAfterR.sanctuaryBurstsOnExpire).toBe(true);

    // 推进 4 秒直到结界自然结束，验证满级二震余韵触发
    for (let i = 0; i < DUSKBELL_R_DURATION_TICKS + 2; i += 1) {
      world.step();
    }
    const snapAfterExpiry = heroSystem.getDuskbellSnapshot(heroId);
    expect(snapAfterExpiry.activeSanctuaries).toBe(0);
    expect(snapAfterExpiry.rExpiryFlashRemainingSeconds).toBeGreaterThan(0);
  });

  it('[R4-CROSS-1] respects out-of-leash dormant neutral beast across E and R in Wave 6 standard_three_lane', () => {
    const heroSystem = createHeroSystem();
    let beastId: EntityId | null = null;
    let beastInitialHp = 0;
    let beastTested = false;
    let eSilencedCount = -1;
    let rStunCount = -1;

    const world = new SimWorld({
      seed: 20261201,
      mode: 'standard_three_lane',
      heroIds: ['duskbell', 'windplume', 'starspark'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (ctx.world.wave < 6) {
            if (hero.isPlayer && ctx.world.phase === 'wave') {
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
            }
            return undefined;
          }
          if (hero.isPlayer && ctx.world.wave === 6 && ctx.world.phase === 'wave' && !beastTested) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 99999,
                  damageType: 'true',
                });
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
            if (beast) {
              while ((hero.level ?? 1) < 12) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              beastId = beast.id;
              beastInitialHp = beast.hp;
              const dirSign = beast.pos.x > ctx.world.mapWidth * 0.5 ? -1 : 1;
              hero.pos = { x: beast.pos.x + dirSign * 370, y: beast.pos.y };
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;

              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E', {
                x: beast.pos.x,
                y: beast.pos.y,
              });
              eSilencedCount = heroSystem.getDuskbellSnapshot(hero.id).lastESilenceCount;

              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', {
                x: beast.pos.x,
                y: beast.pos.y,
              });
              rStunCount = heroSystem.getDuskbellSnapshot(hero.id).lastRStunCount;
              beastTested = true;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let i = 0; i < 35000 && !beastTested; i += 1) {
      if (world.getReadOnlyWorldView().phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }

    expect(beastTested).toBe(true);
    expect(beastId).not.toBeNull();
    expect(eSilencedCount).toBe(0);
    expect(rStunCount).toBe(0);
    const beastAfter = world.getWorldView().units.find((u) => u.id === beastId)!;
    expect(beastAfter.hp).toBe(beastInitialHp);
    expect(beastAfter.statuses.some((s) => s.kind === 'silence' || s.kind === 'stun')).toBe(
      false,
    );
  });

  it('E「定音镇魂」lethal hit on a low-HP splitter elite kills it while silencing and suppresses splitting cleanly in SimWorld', () => {
    const heroSystem = createHeroSystem();
    let injectedSplitter = false;
    let splitterId: EntityId | null = null;
    let splitterPos: Vec2 = { x: 0, y: 0 };
    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: withDuskbellTestHooks(heroSystem, 10, (ctx, hero) => {
        if (!injectedSplitter && hero.isPlayer) {
          const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
          if (enemy) {
            const liveEnemy = ctx.getUnit(enemy.id)!;
            // 放置在距暮钟 220px（超出 120px 普攻射程且远离外塔，但稳落 E 360px 射程内），确保由 E 精准斩杀
            liveEnemy.eliteAffix = 'splitter';
            liveEnemy.hp = 55;
            liveEnemy.pos = { x: hero.pos.x + 220, y: hero.pos.y };
            splitterId = liveEnemy.id;
            splitterPos = { ...liveEnemy.pos };
            injectedSplitter = true;
          }
        }
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 20 * SIM_TICK_RATE && !injectedSplitter; i += 1) {
      world.step();
    }
    expect(injectedSplitter).toBe(true);
    expect(splitterId).not.toBeNull();
    const heroId = getPlayerHero(world).id;

    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'E',
      targetPos: splitterPos,
    });
    const eStepEvents = world.step();

    // 确认该分裂精英确实被 E 沉默击杀（已触发 kill 事件并从存活列表移除，且原地无小分裂体刷出）
    const afterView = world.getWorldView();
    const splitterAfter = afterView.units.find((u) => u.id === splitterId);
    expect(splitterAfter === undefined || splitterAfter.alive === false).toBe(true);
    expect(eStepEvents.some((e) => e.type === 'kill' && e.victimId === splitterId)).toBe(true);
    expect(heroSystem.getDuskbellSnapshot(heroId).lastESilenceCount).toBeGreaterThanOrEqual(1);
    const spawnedSplitlings = afterView.units.filter(
      (u) =>
        u.alive &&
        u.team === 'enemy' &&
        u.id !== splitterId &&
        Math.hypot(u.pos.x - splitterPos.x, u.pos.y - splitterPos.y) <= 90,
    );
    expect(spawnedSplitlings).toHaveLength(0);
  });

  it('produces identical deterministic replay digests across repeated m3 runs with Duskbell', () => {
    const runOnce = () => {
      const heroSystem = createHeroSystem();
      const result = runReplay(
        {
          seed: 20261201,
          mode: 'standard_three_lane',
          heroIds: ['duskbell', 'windplume', 'starspark'],
          companionLanes: ['left', 'right'],
          frames: [
            { tick: 60, commands: [{ type: 'start_wave_early' }] },
            { tick: 300, commands: [{ type: 'cast_skill', heroId: 1, slot: 'W' }] },
          ],
        },
        18 * SIM_TICK_RATE,
        heroSystem.hooks,
      );
      return computeWorldDigest(result.world.getWorldView());
    };

    const d1 = runOnce();
    const d2 = runOnce();
    expect(d1).toBe(d2);
  });

  it('companion Duskbell AI holds E on idle Spire-Hexer, interrupts once channeling, and casts W when tower is threatened', () => {
    const heroSystem = createHeroSystem();
    let heldEOnIdleHexer = false;
    let eCastOnHexer = false;
    let wCastOnTowerThreat = false;

    const world = new SimWorld({
      seed: 20261201,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'duskbell', 'starspark'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.heroId === 'duskbell' && !hero.isPlayer && !wCastOnTowerThreat) {
            while ((hero.level ?? 1) < 8) {
              heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
            }
            const tower = ctx.world.units.find(
              (u) => u.alive && u.team === 'ally' && u.kind === 'tower' && u.lane === (hero.assignedLane ?? 'left'),
            );
            const laneEnemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (tower && laneEnemies.length > 0) {
              hero.pos = { x: tower.pos.x, y: tower.pos.y - 40 };
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;
              // 移开其余敌军确保视野内仅剩单体蚀塔使，精准测试未读条留手与读条瞬断
              for (let i = 1; i < laneEnemies.length; i += 1) {
                const other = ctx.getUnit(laneEnemies[i]!.id);
                if (other) other.pos = { x: 100, y: 100 };
              }
              const liveEnemy = ctx.getUnit(laneEnemies[0]!.id)!;
              liveEnemy.name = '夜潮蚀塔使';
              liveEnemy.minionArchetype = 'healer';
              liveEnemy.lane = hero.assignedLane ?? 'left';
              liveEnemy.pos = { x: tower.pos.x, y: tower.pos.y - 240 };

              if (!heldEOnIdleHexer) {
                const idleCmds = decideCompanionCommands(ctx, hero);
                const idleCast = idleCmds.find((c) => c.type === 'cast_skill');
                if (!idleCast || (idleCast.type === 'cast_skill' && idleCast.slot !== 'E')) {
                  heldEOnIdleHexer = true;
                }
              } else if (!eCastOnHexer) {
                ctx.spawnZone({
                  team: 'enemy',
                  sourceId: liveEnemy.id,
                  pos: { ...liveEnemy.pos },
                  radius: 90,
                  remainingTicks: 100,
                  totalTicks: 120,
                  color: 0xff3b5c,
                  isDangerToPlayer: true,
                  label: '蚀塔咏唱',
                });
                const cmds = decideCompanionCommands(ctx, hero);
                const cast = cmds.find((c) => c.type === 'cast_skill');
                if (cast?.type === 'cast_skill' && cast.slot === 'E') {
                  eCastOnHexer = true;
                }
              } else {
                hero.skillCooldownTicks!.E = 6 * SIM_TICK_RATE;
                liveEnemy.pos = { x: tower.pos.x, y: tower.pos.y - 60 };
                const cmds = decideCompanionCommands(ctx, hero);
                const cast = cmds.find((c) => c.type === 'cast_skill');
                if (cast?.type === 'cast_skill' && cast.slot === 'W') {
                  wCastOnTowerThreat = true;
                }
              }
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 12 * SIM_TICK_RATE && !wCastOnTowerThreat; i += 1) {
      world.step();
    }
    expect(heldEOnIdleHexer).toBe(true);
    expect(eCastOnHexer).toBe(true);
    expect(wCastOnTowerThreat).toBe(true);
  });
});
