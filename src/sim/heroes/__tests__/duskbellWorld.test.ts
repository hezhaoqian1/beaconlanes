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
  DUSKBELL_CHIME_DECAY_TICKS,
  DUSKBELL_E_RANGE,
  DUSKBELL_PASSIVE_DR_PER_STACK,
  DUSKBELL_PASSIVE_FLASH_TICKS,
  DUSKBELL_PASSIVE_GUARD_DR,
  DUSKBELL_PASSIVE_SHIELD_TICKS,
  DUSKBELL_Q_RANGE,
  DUSKBELL_R_DURATION_TICKS,
  DUSKBELL_R_PULSE_AP_RATIO,
  DUSKBELL_R_PULSE_BASE,
  DUSKBELL_R_PULSE_HP_RATIO,
  DUSKBELL_R_PULSE_INTERVAL_TICKS,
  DUSKBELL_R_RANGE,
  DUSKBELL_W_DAMAGE_REDUCTION,
  createHeroSystem,
  decideCompanionCommands,
  getXpToNextLevel,
  syncHeroUnitStats,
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

  it('[P1-1] emits canonical SimWorld skill_cast pos/targetPos for Q/W/E/R', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: withDuskbellTestHooks(heroSystem, 12),
    });

    world.step();
    const hero = getPlayerHero(world);
    const heroPos = { x: hero.pos.x, y: hero.pos.y };

    // Q aimed diagonally
    const qAim = { x: heroPos.x + 210, y: heroPos.y - 280 };
    const qLen = Math.hypot(qAim.x - heroPos.x, qAim.y - heroPos.y);
    const qDir = { x: (qAim.x - heroPos.x) / qLen, y: (qAim.y - heroPos.y) / qLen };
    world.enqueueCommand({ type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: qAim });
    const qEvents = world.step();
    const qEv = qEvents.find((e) => e.type === 'skill_cast' && e.slot === 'Q');
    expect(qEv).toBeDefined();
    if (qEv?.type === 'skill_cast') {
      expect(qEv.pos).toEqual(heroPos);
      expect(qEv.targetPos).toBeDefined();
      expect(qEv.targetPos!.x).toBeCloseTo(heroPos.x + qDir.x * DUSKBELL_Q_RANGE * 0.5, 4);
      expect(qEv.targetPos!.y).toBeCloseTo(heroPos.y + qDir.y * DUSKBELL_Q_RANGE * 0.5, 4);
    }

    // W self-centered
    world.enqueueCommand({ type: 'cast_skill', heroId: hero.id, slot: 'W' });
    const wEvents = world.step();
    const wEv = wEvents.find((e) => e.type === 'skill_cast' && e.slot === 'W');
    expect(wEv).toBeDefined();
    if (wEv?.type === 'skill_cast') {
      expect(wEv.pos).toEqual(heroPos);
      expect(wEv.targetPos).toBeUndefined();
    }

    // E clamped to DUSKBELL_E_RANGE
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'E',
      targetPos: { x: heroPos.x + 600, y: heroPos.y },
    });
    const eEvents = world.step();
    const eEv = eEvents.find((e) => e.type === 'skill_cast' && e.slot === 'E');
    expect(eEv).toBeDefined();
    if (eEv?.type === 'skill_cast') {
      expect(eEv.pos).toEqual(heroPos);
      expect(eEv.targetPos).toEqual({ x: heroPos.x + DUSKBELL_E_RANGE, y: heroPos.y });
    }

    // R clamped to DUSKBELL_R_RANGE
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'R',
      targetPos: { x: heroPos.x, y: heroPos.y - 600 },
    });
    const rEvents = world.step();
    const rEv = rEvents.find((e) => e.type === 'skill_cast' && e.slot === 'R');
    expect(rEv).toBeDefined();
    if (rEv?.type === 'skill_cast') {
      expect(rEv.pos).toEqual(heroPos);
      expect(rEv.targetPos).toEqual({ x: heroPos.x, y: heroPos.y - DUSKBELL_R_RANGE });
    }
  });

  it('[P1-2] R pulse bypasses shield-minion frontal 45% DR and triggers void_prism + breaker_greatsword alongside Lv12 expiry burst and passive chime wave', () => {
    const heroSystem = createHeroSystem();
    let shieldId: EntityId | null = null;
    let secondaryShieldId: EntityId | null = null;
    let primaryTargetId: EntityId | null = null;
    let rCenter: Vec2 = { x: 0, y: 0 };
    let moveShieldIntoSanctuaryTick = -1;
    let itemsEquipped = false;
    let testPhase: 'waiting' | 'r_test' | 'passive_test' = 'waiting';

    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: withDuskbellTestHooks(heroSystem, 12, (ctx, hero) => {
        if (!hero.isPlayer) return;
        if (!itemsEquipped) {
          hero.items = ['void_prism', 'breaker_greatsword'];
          syncHeroUnitStats(hero);
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          itemsEquipped = true;
        }
        // Keep Duskbell stationary in a safe pocket far south of tower
        hero.pos = { x: 460, y: 1220 };
        hero.mana = hero.maxMana;
        hero.hp = hero.maxHp;

        if (testPhase === 'waiting') {
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
          if (enemies.length >= 3) {
            const shield = ctx.getUnit(enemies[0]!.id)!;
            const primary = ctx.getUnit(enemies[1]!.id)!;
            const secondary = ctx.getUnit(enemies[2]!.id)!;
            // Park remaining enemies far away so they don't interfere
            for (let i = 3; i < enemies.length; i += 1) {
              const other = ctx.getUnit(enemies[i]!.id);
              if (other) {
                other.pos = { x: 800, y: 200 };
                other.moveSpeed = 0;
              }
            }
            rCenter = { x: hero.pos.x + 300, y: hero.pos.y };
            // Start shield minion outside R impact radius; move it into sanctuary at T+5 so pulse #1 is uncontaminated
            shield.minionArchetype = 'shield';
            shield.hp = 50000;
            shield.maxHp = 50000;
            shield.magicResist = 60;
            shield.moveSpeed = 0;
            shield.attackDamage = 0;
            shield.pos = { x: rCenter.x + 400, y: rCenter.y };
            shield.facing = Math.PI;
            shieldId = shield.id;

            primary.minionArchetype = 'melee';
            primary.hp = 50000;
            primary.maxHp = 50000;
            primary.magicResist = 40;
            primary.moveSpeed = 0;
            primary.attackDamage = 0;
            primary.pos = { x: 800, y: 200 };
            primaryTargetId = primary.id;

            secondary.minionArchetype = 'shield';
            secondary.hp = 50000;
            secondary.maxHp = 50000;
            secondary.magicResist = 50;
            secondary.moveSpeed = 0;
            secondary.attackDamage = 0;
            secondary.pos = { x: 800, y: 200 };
            secondaryShieldId = secondary.id;

            testPhase = 'r_test';
          }
        } else if (testPhase === 'r_test' && shieldId !== null) {
          const shield = ctx.getUnit(shieldId);
          if (shield && shield.alive) {
            if (moveShieldIntoSanctuaryTick > 0 && ctx.world.tick >= moveShieldIntoSanctuaryTick) {
              // Directly face rCenter (toSrc = (-40, 0), facing = PI -> dot = +1.0 full frontal cone)
              shield.pos = { x: rCenter.x + 40, y: rCenter.y };
              shield.facing = Math.PI;
              shield.moveSpeed = 0;
            } else {
              shield.pos = { x: rCenter.x + 400, y: rCenter.y };
            }
          }
        } else if (testPhase === 'passive_test' && primaryTargetId !== null && secondaryShieldId !== null) {
          hero.attackCooldownTicks = 0;
          const primary = ctx.getUnit(primaryTargetId);
          const secondary = ctx.getUnit(secondaryShieldId);
          if (primary && primary.alive) {
            primary.pos = { x: hero.pos.x + 70, y: hero.pos.y };
            primary.moveSpeed = 0;
          }
          if (secondary && secondary.alive) {
            secondary.pos = { x: hero.pos.x + 180, y: hero.pos.y };
            secondary.facing = Math.PI;
            secondary.moveSpeed = 0;
          }
        }
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 20 * SIM_TICK_RATE && testPhase === 'waiting'; i += 1) {
      world.step();
    }
    expect(testPhase).toBe('r_test');
    expect(shieldId).not.toBeNull();

    const heroBeforeR = getPlayerHero(world);
    const castTick = world.getReadOnlyWorldView().tick + 1;
    moveShieldIntoSanctuaryTick = castTick + 5;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: heroBeforeR.id,
      slot: 'R',
      targetPos: rCenter,
    });
    world.step();

    // Advance to T+30 (1st R periodic pulse) and inspect exact damage + item passive procs
    let firstPulseMagic = 0;
    let firstPulseTrue = 0;
    let expiryMagicHits = 0;
    let expiryTrueHits = 0;
    let shieldMrShredAfterPulse1 = false;

    for (let dt = 1; dt <= DUSKBELL_R_DURATION_TICKS; dt += 1) {
      const evs = world.step();
      const dmgToShield = evs.filter(
        (e): e is Extract<typeof e, { type: 'damage' }> =>
          e.type === 'damage' && e.sourceId === heroBeforeR.id && e.targetId === shieldId,
      );
      if (dt === DUSKBELL_R_PULSE_INTERVAL_TICKS) {
        const magicEvs = dmgToShield.filter((e) => e.damageType === 'magic');
        const trueEvs = dmgToShield.filter((e) => e.damageType === 'true');
        expect(magicEvs).toHaveLength(1);
        expect(trueEvs).toHaveLength(1);
        firstPulseMagic = magicEvs[0]!.amount;
        firstPulseTrue = trueEvs[0]!.amount;
        const shieldNow = world.getWorldView().units.find((u) => u.id === shieldId)!;
        shieldMrShredAfterPulse1 = shieldNow.statuses.some(
          (s) => s.kind === 'mr_shred' && s.remainingTicks > 0,
        );
      }
      if (dt === DUSKBELL_R_DURATION_TICKS) {
        expiryMagicHits = dmgToShield.filter((e) => e.damageType === 'magic').length;
        expiryTrueHits = dmgToShield.filter((e) => e.damageType === 'true').length;
      }
    }

    // Verify pulse #1 bypassed shield-minion 45% frontal DR (full magic pulse damage, not *0.55)
    const pulseRaw =
      DUSKBELL_R_PULSE_BASE[1]! +
      heroBeforeR.abilityPower * DUSKBELL_R_PULSE_AP_RATIO +
      heroBeforeR.maxHp * DUSKBELL_R_PULSE_HP_RATIO;
    const effMr = Math.max(0, 60 - (heroBeforeR.magicPen ?? 0));
    const expectedUnreducedMagic = (pulseRaw * 100) / (100 + effMr);
    expect(firstPulseMagic).toBeCloseTo(expectedUnreducedMagic, 2);
    // void_prism applied 15% MR shred on pulse #1
    expect(shieldMrShredAfterPulse1).toBe(true);
    // breaker_greatsword dealt +20% true damage on pulse #1
    expect(firstPulseTrue).toBeCloseTo(firstPulseMagic * 0.2, 2);

    // At T+240: 8th periodic pulse (dot) + Lv12 expiry burst (skill) -> 2 magic hits & 2 breaker_greatsword true hits (zero recursion)
    expect(expiryMagicHits).toBe(2);
    expect(expiryTrueHits).toBe(2);

    // Now test passive chime wave ('skill') splashing secondaryShieldId via basic attack on primaryTargetId.
    // Cast W first while enemies are still out of melee range so Duskbell does not auto-attack on the W tick.
    world.enqueueCommand({ type: 'cast_skill', heroId: heroBeforeR.id, slot: 'W' }); // stack 1 chime
    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroBeforeR.id).chimeStacks).toBeGreaterThanOrEqual(1);
    testPhase = 'passive_test';
    world.enqueueCommand({
      type: 'basic_attack',
      heroId: heroBeforeR.id,
      targetId: primaryTargetId!,
    });
    const aaEvents = world.step();
    const splashDmg = aaEvents.filter(
      (e): e is Extract<typeof e, { type: 'damage' }> =>
        e.type === 'damage' && e.sourceId === heroBeforeR.id && e.targetId === secondaryShieldId,
    );
    const splashMagic = splashDmg.filter((e) => e.damageType === 'magic');
    const splashTrue = splashDmg.filter((e) => e.damageType === 'true');
    expect(splashMagic).toHaveLength(1);
    expect(splashTrue).toHaveLength(1);
    expect(splashTrue[0]!.amount).toBeCloseTo(splashMagic[0]!.amount * 0.2, 2);
    const secondaryAfter = world.getWorldView().units.find((u) => u.id === secondaryShieldId)!;
    expect(
      secondaryAfter.statuses.some((s) => s.kind === 'mr_shred' && s.remainingTicks > 0),
    ).toBe(true);
  });

  it('[P1-3] aligns player W fortify/shield expiry at exact T+210 and player R 8 pulses + Lv12 expiry at exact T+30..T+240 with Core zone', () => {
    const heroSystem = createHeroSystem();
    let targetEnemyId: EntityId | null = null;
    let rCenter: Vec2 = { x: 0, y: 0 };

    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: withDuskbellTestHooks(heroSystem, 12, (ctx, hero) => {
        if (!hero.isPlayer) return;
        hero.pos = { x: 460, y: 1220 };
        hero.hp = hero.maxHp;
        hero.mana = hero.maxMana;
        if (targetEnemyId === null) {
          const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
          if (enemy) {
            const live = ctx.getUnit(enemy.id)!;
            rCenter = { x: hero.pos.x + 300, y: hero.pos.y };
            live.hp = 50000;
            live.maxHp = 50000;
            live.moveSpeed = 0;
            live.attackDamage = 0;
            live.pos = { ...rCenter };
            targetEnemyId = live.id;
          }
        } else {
          const live = ctx.getUnit(targetEnemyId);
          if (live && live.alive) {
            live.pos = { ...rCenter };
            live.moveSpeed = 0;
          }
        }
      }),
    });

    world.step(); // level to 12 during prep
    const heroId = getPlayerHero(world).id;

    // 1. Player W same-tick guard: 210 ticks exact sync with W shield & W DR
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    const snapAfterW = heroSystem.getDuskbellSnapshot(heroId);
    const heroAfterW = getPlayerHero(world);
    expect(snapAfterW.wFortifyRemainingSeconds).toBeCloseTo(210 / SIM_TICK_RATE, 6);
    expect(snapAfterW.chimeDecayRemainingSeconds).toBeCloseTo(
      DUSKBELL_CHIME_DECAY_TICKS / SIM_TICK_RATE,
      6,
    );
    const wShield = heroAfterW.statuses.find((s) => s.kind === 'shield');
    const wDr = heroAfterW.statuses.find(
      (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_W_DAMAGE_REDUCTION) < 1e-4,
    );
    expect(wShield?.remainingTicks).toBe(210);
    expect(wDr?.remainingTicks).toBe(210);

    // Advance 209 ticks -> W fortify, shield, and DR all have exactly 1 tick left
    for (let i = 0; i < 209; i += 1) {
      world.step();
    }
    expect(heroSystem.getDuskbellSnapshot(heroId).wFortifyRemainingSeconds).toBeCloseTo(
      1 / SIM_TICK_RATE,
      6,
    );
    const heroAt209 = getPlayerHero(world);
    expect(heroAt209.statuses.find((s) => s.kind === 'shield')?.remainingTicks).toBe(1);
    expect(
      heroAt209.statuses.find(
        (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_W_DAMAGE_REDUCTION) < 1e-4,
      )?.remainingTicks,
    ).toBe(1);

    // 210th tick -> all three expire on the exact same tick
    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroId).wFortifyRemainingSeconds).toBe(0);
    const heroAt210 = getPlayerHero(world);
    expect(heroAt210.shield).toBe(0);
    expect(
      heroAt210.statuses.some(
        (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_W_DAMAGE_REDUCTION) < 1e-4,
      ),
    ).toBe(false);

    // 2. Player R same-tick guard: 240 ticks exact duration, 8 pulses on T+30..T+240, Lv12 expiry on T+240, aligned with Core zone
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 20 * SIM_TICK_RATE && targetEnemyId === null; i += 1) {
      world.step();
    }
    expect(targetEnemyId).not.toBeNull();

    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: rCenter,
    });
    world.step();
    const rCastTick = world.getReadOnlyWorldView().tick;

    const snapAtCast = heroSystem.getDuskbellSnapshot(heroId);
    expect(snapAtCast.activeSanctuaries).toBe(1);
    expect(snapAtCast.sanctuaryRemainingSeconds).toBeCloseTo(
      DUSKBELL_R_DURATION_TICKS / SIM_TICK_RATE,
      6,
    );
    const coreZoneAtCast = world
      .getWorldView()
      .zones.find((z) => z.label === '镇垣结界' && z.sourceId === heroId);
    expect(coreZoneAtCast?.remainingTicks).toBe(DUSKBELL_R_DURATION_TICKS);

    const magicHitOffsets: number[] = [];
    for (let dt = 1; dt <= DUSKBELL_R_DURATION_TICKS; dt += 1) {
      const evs = world.step();
      for (const e of evs) {
        if (
          e.type === 'damage' &&
          e.sourceId === heroId &&
          e.targetId === targetEnemyId &&
          e.damageType === 'magic'
        ) {
          magicHitOffsets.push(e.tick - rCastTick);
        }
      }
      if (dt === DUSKBELL_R_DURATION_TICKS - 1) {
        expect(heroSystem.getDuskbellSnapshot(heroId).activeSanctuaries).toBe(1);
        expect(heroSystem.getDuskbellSnapshot(heroId).rExpiryFlashRemainingSeconds).toBe(0);
        const coreZoneAt239 = world
          .getWorldView()
          .zones.find((z) => z.label === '镇垣结界' && z.sourceId === heroId);
        expect(coreZoneAt239?.remainingTicks).toBe(1);
      }
    }

    // Exact 8 periodic pulses (30..240) + 1 Lv12 expiry secondary burst (240)
    expect(magicHitOffsets).toEqual([30, 60, 90, 120, 150, 180, 210, 240, 240]);
    const snapAt240 = heroSystem.getDuskbellSnapshot(heroId);
    expect(snapAt240.activeSanctuaries).toBe(0);
    expect(snapAt240.rExpiryFlashRemainingSeconds).toBeGreaterThan(0);
    const coreZoneAt240 = world
      .getWorldView()
      .zones.find((z) => z.label === '镇垣结界' && z.sourceId === heroId);
    expect(coreZoneAt240).toBeUndefined();
  });

  it('[P1-1 / P1-3] aligns companion Step-3b W (210 ticks) and R (8 pulses T+30..T+240 + Lv12 expiry + Core zone) identically to player casts', () => {
    const heroSystem = createHeroSystem();
    let companionId: EntityId | null = null;
    let targetEnemyId: EntityId | null = null;
    let queuedCompanionCmd: 'W' | 'R' | null = null;
    let companionPos: Vec2 = { x: 460, y: 1220 };
    let rCenter: Vec2 = { x: 760, y: 1220 };
    let leveledCompanion = false;

    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'duskbell'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer) {
            // Park player far away so player never interferes with enemy or companion
            hero.pos = { x: 200, y: 1400 };
            heroSystem.hooks.onHeroTick?.(ctx, hero);
            return undefined;
          }
          if (hero.heroId === 'duskbell') {
            companionId = hero.id;
            if (!leveledCompanion) {
              while ((hero.level ?? 1) < 12) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              leveledCompanion = true;
            }
            hero.pos = { ...companionPos };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (targetEnemyId === null) {
              const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
              if (enemy) {
                const live = ctx.getUnit(enemy.id)!;
                live.hp = 50000;
                live.maxHp = 50000;
                live.moveSpeed = 0;
                live.attackDamage = 0;
                live.pos = { ...rCenter };
                targetEnemyId = live.id;
              }
            } else {
              const live = ctx.getUnit(targetEnemyId);
              if (live && live.alive) {
                live.pos = { ...rCenter };
                live.moveSpeed = 0;
              }
            }
            // Run Duskbell's real tick hook first, then return deterministic companion Step-3b cast command
            heroSystem.hooks.onHeroTick?.(ctx, hero);
            if (queuedCompanionCmd === 'W') {
              queuedCompanionCmd = null;
              return [{ type: 'cast_skill', heroId: hero.id, slot: 'W' }];
            }
            if (queuedCompanionCmd === 'R') {
              queuedCompanionCmd = null;
              return [
                {
                  type: 'cast_skill',
                  heroId: hero.id,
                  slot: 'R',
                  targetPos: { x: companionPos.x + 600, y: companionPos.y },
                },
              ];
            }
            return [{ type: 'move', heroId: hero.id, dir: { x: 0, y: 0 } }];
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.step();
    expect(companionId).not.toBeNull();
    const compId = companionId!;

    // 1. Companion W in Step 3b -> exact 210-tick alignment with W shield & W DR
    queuedCompanionCmd = 'W';
    const wEvents = world.step();
    const wEv = wEvents.find((e) => e.type === 'skill_cast' && e.heroId === compId && e.slot === 'W');
    expect(wEv).toBeDefined();
    if (wEv?.type === 'skill_cast') {
      expect(wEv.pos).toEqual(companionPos);
      expect(wEv.targetPos).toBeUndefined();
    }
    expect(heroSystem.getDuskbellSnapshot(compId).wFortifyRemainingSeconds).toBeCloseTo(
      210 / SIM_TICK_RATE,
      6,
    );
    for (let i = 0; i < 209; i += 1) {
      world.step();
    }
    expect(heroSystem.getDuskbellSnapshot(compId).wFortifyRemainingSeconds).toBeCloseTo(
      1 / SIM_TICK_RATE,
      6,
    );
    const compAt209 = world.getWorldView().units.find((u) => u.id === compId)!;
    expect(compAt209.statuses.find((s) => s.kind === 'shield')?.remainingTicks).toBe(1);
    expect(
      compAt209.statuses.find(
        (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_W_DAMAGE_REDUCTION) < 1e-4,
      )?.remainingTicks,
    ).toBe(1);

    world.step();
    expect(heroSystem.getDuskbellSnapshot(compId).wFortifyRemainingSeconds).toBe(0);
    const compAt210 = world.getWorldView().units.find((u) => u.id === compId)!;
    expect(compAt210.shield).toBe(0);
    expect(
      compAt210.statuses.some(
        (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_W_DAMAGE_REDUCTION) < 1e-4,
      ),
    ).toBe(false);

    // 2. Companion R in Step 3b -> canonical skill_cast & exact T+30..T+240 pulses + Lv12 expiry + Core zone sync
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 20 * SIM_TICK_RATE && targetEnemyId === null; i += 1) {
      world.step();
    }
    expect(targetEnemyId).not.toBeNull();
    rCenter = { x: companionPos.x + DUSKBELL_R_RANGE, y: companionPos.y };

    queuedCompanionCmd = 'R';
    const rCastEvents = world.step();
    const rCastTick = world.getReadOnlyWorldView().tick;
    const rEv = rCastEvents.find(
      (e) => e.type === 'skill_cast' && e.heroId === compId && e.slot === 'R',
    );
    expect(rEv).toBeDefined();
    if (rEv?.type === 'skill_cast') {
      expect(rEv.pos).toEqual(companionPos);
      expect(rEv.targetPos).toEqual(rCenter);
    }
    expect(heroSystem.getDuskbellSnapshot(compId).sanctuaryRemainingSeconds).toBeCloseTo(
      DUSKBELL_R_DURATION_TICKS / SIM_TICK_RATE,
      6,
    );
    expect(
      world.getWorldView().zones.find((z) => z.label === '镇垣结界' && z.sourceId === compId)
        ?.remainingTicks,
    ).toBe(DUSKBELL_R_DURATION_TICKS);

    const compMagicOffsets: number[] = [];
    for (let dt = 1; dt <= DUSKBELL_R_DURATION_TICKS; dt += 1) {
      const evs = world.step();
      for (const e of evs) {
        if (
          e.type === 'damage' &&
          e.sourceId === compId &&
          e.targetId === targetEnemyId &&
          e.damageType === 'magic'
        ) {
          compMagicOffsets.push(e.tick - rCastTick);
        }
      }
      if (dt === DUSKBELL_R_DURATION_TICKS - 1) {
        expect(heroSystem.getDuskbellSnapshot(compId).activeSanctuaries).toBe(1);
        expect(
          world.getWorldView().zones.find((z) => z.label === '镇垣结界' && z.sourceId === compId)
            ?.remainingTicks,
        ).toBe(1);
      }
    }
    expect(compMagicOffsets).toEqual([30, 60, 90, 120, 150, 180, 210, 240, 240]);
    expect(heroSystem.getDuskbellSnapshot(compId).activeSanctuaries).toBe(0);
    expect(
      world.getWorldView().zones.find((z) => z.label === '镇垣结界' && z.sourceId === compId),
    ).toBeUndefined();
  });

  it('[P1-2] handles full night_stiletto (ambush_edge) + void_prism + breaker_greatsword + lanternkeeper mark stack without DoT CD waste or recursion', () => {
    const heroSystem = createHeroSystem();
    let eliteId: EntityId | null = null;
    let meleeId: EntityId | null = null;
    let lkId: EntityId | null = null;
    let setupDone = false;
    let phase: 'waiting' | 'r_dot_check' | 'direct_aa_setup' | 'direct_aa' | 'splash_aa' =
      'waiting';
    let moveEliteIntoSanctuaryTick = -1;
    let lkMarkAction: 'cast_w' | 'attack_elite' | null = null;
    const duskPos: Vec2 = { x: 460, y: 1220 };
    const rCenter: Vec2 = { x: 760, y: 1220 };

    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell', 'lanternkeeper'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && hero.heroId === 'duskbell') {
            if (!setupDone) {
              while ((hero.level ?? 1) < 12) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.items = ['night_stiletto', 'void_prism', 'breaker_greatsword'];
              syncHeroUnitStats(hero);
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;
              setupDone = true;
            }
            hero.pos = { ...duskPos };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;

            if (phase === 'waiting') {
              const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
              if (enemies.length >= 2) {
                const elite = ctx.getUnit(enemies[0]!.id)!;
                const melee = ctx.getUnit(enemies[1]!.id)!;
                for (let i = 2; i < enemies.length; i += 1) {
                  const other = ctx.getUnit(enemies[i]!.id);
                  if (other) {
                    other.pos = { x: 800, y: 200 };
                    other.moveSpeed = 0;
                  }
                }
                elite.minionArchetype = 'elite';
                elite.hp = 50000;
                elite.maxHp = 50000;
                elite.magicResist = 50;
                elite.armor = 30;
                elite.moveSpeed = 0;
                elite.attackDamage = 0;
                elite.pos = { x: rCenter.x + 400, y: rCenter.y };
                eliteId = elite.id;

                melee.minionArchetype = 'melee';
                melee.hp = 50000;
                melee.maxHp = 50000;
                melee.magicResist = 40;
                melee.moveSpeed = 0;
                melee.attackDamage = 0;
                melee.pos = { x: 800, y: 200 };
                meleeId = melee.id;

                phase = 'r_dot_check';
              }
            } else if (phase === 'r_dot_check' && eliteId !== null) {
              hero.attackCooldownTicks = 10;
              const elite = ctx.getUnit(eliteId);
              if (elite && elite.alive) {
                if (moveEliteIntoSanctuaryTick > 0 && ctx.world.tick >= moveEliteIntoSanctuaryTick) {
                  elite.pos = { x: rCenter.x + 20, y: rCenter.y };
                  elite.moveSpeed = 0;
                } else {
                  elite.pos = { x: rCenter.x + 400, y: rCenter.y };
                }
              }
            } else if (phase === 'direct_aa_setup' && eliteId !== null) {
              hero.attackCooldownTicks = 10;
              const elite = ctx.getUnit(eliteId);
              if (elite && elite.alive) {
                // Keep Elite outside Duskbell's 120px melee reach while Lanternkeeper applies mark
                elite.pos = { x: duskPos.x + 220, y: duskPos.y };
                elite.hp = elite.maxHp;
                elite.moveSpeed = 0;
              }
            } else if (phase === 'direct_aa' && eliteId !== null) {
              hero.attackCooldownTicks = 0;
              const elite = ctx.getUnit(eliteId);
              if (elite && elite.alive) {
                elite.pos = { x: duskPos.x + 70, y: duskPos.y };
                elite.hp = elite.maxHp;
                elite.moveSpeed = 0;
                elite.statuses = elite.statuses.filter((s) => s.kind !== 'mr_shred');
                if (elite.shield <= 0) {
                  ctx.applyStatus(elite.id, {
                    kind: 'shield',
                    sourceId: elite.id,
                    remainingTicks: 30,
                    magnitude: 5000,
                  });
                }
              }
            } else if (phase === 'splash_aa' && eliteId !== null && meleeId !== null) {
              hero.attackCooldownTicks = 0;
              const melee = ctx.getUnit(meleeId);
              const elite = ctx.getUnit(eliteId);
              if (melee && melee.alive) {
                melee.pos = { x: duskPos.x + 70, y: duskPos.y };
                melee.moveSpeed = 0;
              }
              if (elite && elite.alive) {
                elite.pos = { x: duskPos.x + 170, y: duskPos.y };
                elite.hp = elite.maxHp;
                elite.statuses = elite.statuses.filter((s) => s.kind !== 'mr_shred' && s.kind !== 'shield');
                elite.shield = 0;
                elite.moveSpeed = 0;
              }
            }
            return heroSystem.hooks.onHeroTick?.(ctx, hero);
          }

          if (hero.heroId === 'lanternkeeper') {
            lkId = hero.id;
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
            hero.attackCooldownTicks = 0;
            const elite = eliteId !== null ? ctx.getUnit(eliteId) : undefined;
            hero.pos =
              lkMarkAction === 'attack_elite' && elite
                ? { x: elite.pos.x, y: elite.pos.y + 80 }
                : { x: 200, y: 1400 };
            heroSystem.hooks.onHeroTick?.(ctx, hero);
            if (lkMarkAction === 'cast_w') {
              lkMarkAction = null;
              return [{ type: 'cast_skill', heroId: hero.id, slot: 'W', targetId: hero.id }];
            }
            if (lkMarkAction === 'attack_elite' && eliteId !== null) {
              lkMarkAction = null;
              return [{ type: 'basic_attack', heroId: hero.id, targetId: eliteId }];
            }
            return [{ type: 'move', heroId: hero.id, dir: { x: 0, y: 0 } }];
          }

          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 20 * SIM_TICK_RATE && phase === 'waiting'; i += 1) {
      world.step();
    }
    expect(phase).toBe('r_dot_check');
    expect(eliteId).not.toBeNull();
    expect(lkId).not.toBeNull();

    const duskId = getPlayerHero(world).id;
    const castTick = world.getReadOnlyWorldView().tick + 1;
    moveEliteIntoSanctuaryTick = castTick + 5;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: duskId,
      slot: 'R',
      targetPos: rCenter,
    });
    world.step();

    // Let Lanternkeeper arm passive mark and tag the >70% HP Elite before pulse #1 (at T+30)
    for (let dt = 1; dt <= 10; dt += 1) {
      world.step();
    }
    lkMarkAction = 'cast_w';
    world.step(); // T+11: Lanternkeeper casts W -> afterglowAttackReady = true
    lkMarkAction = 'attack_elite';
    world.step(); // T+12: Lanternkeeper fires bolt at Elite -> lands ~T+20, mark active through ~T+260

    let pulse1Magic = 0;
    let pulse1TrueEvents: number[] = [];
    let expiryMagicEvents: number[] = [];
    let expiryTrueEvents: number[] = [];

    for (let dt = 13; dt <= DUSKBELL_R_DURATION_TICKS; dt += 1) {
      const evs = world.step();
      const dmg = evs.filter(
        (e): e is Extract<typeof e, { type: 'damage' }> =>
          e.type === 'damage' && e.sourceId === duskId && e.targetId === eliteId,
      );
      if (dt === DUSKBELL_R_PULSE_INTERVAL_TICKS) {
        const magics = dmg.filter((e) => e.damageType === 'magic');
        const trues = dmg.filter((e) => e.damageType === 'true');
        expect(magics).toHaveLength(1);
        pulse1Magic = magics[0]!.amount;
        pulse1TrueEvents = trues.map((e) => e.amount);
      }
      if (dt === DUSKBELL_R_DURATION_TICKS) {
        expiryMagicEvents = dmg.filter((e) => e.damageType === 'magic').map((e) => e.amount);
        expiryTrueEvents = dmg.filter((e) => e.damageType === 'true').map((e) => e.amount);
      }
    }

    // Pulse #1 ('dot'): ONLY Lanternkeeper +8% true amp fires; ambush_edge (+15%) is NOT wasted on 'dot'
    expect(pulse1TrueEvents).toHaveLength(1);
    expect(pulse1TrueEvents[0]!).toBeCloseTo(pulse1Magic * 0.08, 2);

    // At T+240: pulse #8 ('dot', +8% mark) + Lv12 expiry ('skill', +8% mark + 15% ambush_edge) -> 2 magic, 3 true hits
    expect(expiryMagicEvents).toHaveLength(2);
    expect(expiryTrueEvents).toHaveLength(3);
    const expiryBurstMagic = expiryMagicEvents[1]!;
    expect(expiryTrueEvents.some((amt) => Math.abs(amt - expiryBurstMagic * 0.15) < 0.25)).toBe(
      true,
    );

    // Wait >6s (365 ticks) so ambush_edge 6s CD fully recovers, then test direct basic attack on marked shielded >70% Elite
    for (let i = 0; i < 365; i += 1) {
      world.step();
    }
    phase = 'direct_aa_setup';
    lkMarkAction = 'cast_w';
    world.step();
    lkMarkAction = 'attack_elite';
    world.step();
    for (let i = 0; i < 20; i += 1) {
      const eNow = world.getWorldView().units.find((u) => u.id === eliteId)!;
      if (eNow.statuses.some((s) => s.kind === 'mark' && s.remainingTicks > 0)) {
        break;
      }
      world.step();
    }
    expect(
      world
        .getWorldView()
        .units.find((u) => u.id === eliteId)!
        .statuses.some((s) => s.kind === 'mark' && s.remainingTicks > 0),
    ).toBe(true);

    world.enqueueCommand({ type: 'cast_skill', heroId: duskId, slot: 'W' }); // stack 1 chime while Elite is out of AA reach
    world.step();
    expect(heroSystem.getDuskbellSnapshot(duskId).chimeStacks).toBeGreaterThanOrEqual(1);

    phase = 'direct_aa';
    world.enqueueCommand({ type: 'basic_attack', heroId: duskId, targetId: eliteId! });
    const directAaEvents = world.step();
    const directDmg = directAaEvents.filter(
      (e): e is Extract<typeof e, { type: 'damage' }> =>
        e.type === 'damage' && e.sourceId === duskId && e.targetId === eliteId,
    );
    const directPhys = directDmg.filter((e) => e.damageType === 'physical');
    const directMagic = directDmg.filter((e) => e.damageType === 'magic');
    const directTrue = directDmg.filter((e) => e.damageType === 'true');
    // 1 physical AA + 1 magic passive chime wave ('skill')
    expect(directPhys).toHaveLength(1);
    expect(directMagic).toHaveLength(1);
    // True hits: AA (mark 8% + siege_breaker 20% + ambush_edge 15%) + chime wave (mark 8% + siege_breaker 20%) = 5 true hits (ambush_edge NOT double-procced!)
    expect(directTrue).toHaveLength(5);
    expect(heroSystem.getDuskbellSnapshot(duskId).chimeStacks).toBe(0);
    const eliteAfterDirect = world.getWorldView().units.find((u) => u.id === eliteId)!;
    expect(
      eliteAfterDirect.statuses.some((s) => s.kind === 'mr_shred' && s.remainingTicks > 0),
    ).toBe(true);

    // Wait >6s (365 ticks) for ambush_edge CD recovery, then basic-attack non-priority melee so passive chime wave ('skill') splashes >70% Elite
    phase = 'r_dot_check'; // park Elite away while waiting
    moveEliteIntoSanctuaryTick = -1;
    for (let i = 0; i < 365; i += 1) {
      world.step();
    }
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: duskId,
      slot: 'Q',
      targetPos: { x: duskPos.x, y: duskPos.y - 100 },
    }); // stack 1 chime while melee is parked away
    world.step();
    expect(heroSystem.getDuskbellSnapshot(duskId).chimeStacks).toBeGreaterThanOrEqual(1);
    phase = 'splash_aa';
    world.enqueueCommand({ type: 'basic_attack', heroId: duskId, targetId: meleeId! });
    const splashEvents = world.step();
    const eliteSplashDmg = splashEvents.filter(
      (e): e is Extract<typeof e, { type: 'damage' }> =>
        e.type === 'damage' && e.sourceId === duskId && e.targetId === eliteId,
    );
    const splashMagic = eliteSplashDmg.filter((e) => e.damageType === 'magic');
    const splashTrue = eliteSplashDmg.filter((e) => e.damageType === 'true');
    expect(splashMagic).toHaveLength(1);
    // Primary melee hit did NOT consume ambush_edge; passive chime wave ('skill') cleanly triggers ambush_edge (+15% true) + void_prism on splashed Elite
    expect(splashTrue).toHaveLength(1);
    expect(splashTrue[0]!.amount).toBeCloseTo(splashMagic[0]!.amount * 0.15, 2);
    const eliteAfterSplash = world.getWorldView().units.find((u) => u.id === eliteId)!;
    expect(
      eliteAfterSplash.statuses.some((s) => s.kind === 'mr_shred' && s.remainingTicks > 0),
    ).toBe(true);
  });

  it('[P1-3] syncs live SimWorld chimeDecay (damage refresh + 420t expiry), passiveGuard (210t) & passiveFlash (108t), and resets cleanly across death/respawn', () => {
    const heroSystem = createHeroSystem();
    let enemyId: EntityId | null = null;
    let triggerEnemyHitOnce = false;
    let positionEnemyForAa = false;
    let killHeroOnce = false;
    const duskPos: Vec2 = { x: 460, y: 1220 };

    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: withDuskbellTestHooks(heroSystem, 12, (ctx, hero) => {
        if (!hero.isPlayer) return;
        hero.pos = { ...duskPos };
        hero.mana = hero.maxMana;
        if (killHeroOnce) {
          killHeroOnce = false;
          ctx.applyDamage({
            sourceId: enemyId ?? hero.id,
            targetId: hero.id,
            amount: 99999,
            damageType: 'true',
          });
          return;
        }
        if (hero.alive) {
          hero.hp = hero.maxHp;
        }
        if (enemyId === null) {
          const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
          if (enemy) {
            const live = ctx.getUnit(enemy.id)!;
            live.hp = 50000;
            live.maxHp = 50000;
            live.moveSpeed = 0;
            live.attackDamage = 0;
            live.pos = { x: 800, y: 200 };
            enemyId = live.id;
          }
        } else {
          const live = ctx.getUnit(enemyId);
          if (live && live.alive) {
            live.moveSpeed = 0;
            live.attackDamage = 0;
            live.pos = positionEnemyForAa
              ? { x: duskPos.x + 70, y: duskPos.y }
              : { x: 800, y: 200 };
            if (triggerEnemyHitOnce) {
              triggerEnemyHitOnce = false;
              ctx.applyDamage({
                sourceId: live.id,
                targetId: hero.id,
                amount: 25,
                damageType: 'physical',
              });
            }
          }
        }
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 20 * SIM_TICK_RATE && enemyId === null; i += 1) {
      world.step();
    }
    expect(enemyId).not.toBeNull();
    const heroId = getPlayerHero(world).id;

    // 1. Cast Q -> 1 chime stack (420 ticks), advance 50 ticks, then refresh via enemy damage taken -> expires at exact T_hit + 420 with 2% passive DR
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: { x: 460, y: 1100 } });
    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeDecayRemainingSeconds).toBeCloseTo(
      DUSKBELL_CHIME_DECAY_TICKS / SIM_TICK_RATE,
      6,
    );
    for (let i = 0; i < 50; i += 1) {
      world.step();
    }
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeDecayRemainingSeconds).toBeCloseTo(
      (DUSKBELL_CHIME_DECAY_TICKS - 50) / SIM_TICK_RATE,
      6,
    );

    triggerEnemyHitOnce = true;
    world.step(); // Step 3 extraOnHeroTick deals damage -> onDuskbellDamageTaken refreshes chimeDecayTicks = 420 and chimeDecayUpdatedTick = T
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeDecayRemainingSeconds).toBeCloseTo(
      DUSKBELL_CHIME_DECAY_TICKS / SIM_TICK_RATE,
      6,
    );
    for (let i = 0; i < DUSKBELL_CHIME_DECAY_TICKS - 1; i += 1) {
      world.step();
    }
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeDecayRemainingSeconds).toBeCloseTo(
      1 / SIM_TICK_RATE,
      6,
    );
    expect(
      getPlayerHero(world).statuses.find(
        (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_PASSIVE_DR_PER_STACK) < 1e-4,
      )?.remainingTicks,
    ).toBe(1);

    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeStacks).toBe(0);
    expect(heroSystem.getDuskbellSnapshot(heroId).chimeDecayRemainingSeconds).toBe(0);
    expect(heroSystem.getDuskbellSnapshot(heroId).passiveDrPercent).toBe(0);
    expect(
      getPlayerHero(world).statuses.some((s) => s.kind === 'damage_reduction'),
    ).toBe(false);

    // 2. Stack 1 chime + basic-attack -> verify passiveFlashTicks (108t) & passiveGuardTicks + passiveShield + 5% DR (210t) expire on exact ticks
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: { x: 460, y: 1100 } });
    world.step();
    positionEnemyForAa = true;
    world.enqueueCommand({ type: 'basic_attack', heroId, targetId: enemyId! });
    world.step();
    positionEnemyForAa = false;

    const snapAfterAa = heroSystem.getDuskbellSnapshot(heroId);
    expect(snapAfterAa.chimeStacks).toBe(0);
    expect(snapAfterAa.passiveFlashRemainingSeconds).toBeCloseTo(
      DUSKBELL_PASSIVE_FLASH_TICKS / SIM_TICK_RATE,
      6,
    );
    expect(snapAfterAa.lastPassiveStacksConsumed).toBe(1);
    expect(snapAfterAa.passiveDrPercent).toBe(Math.round(DUSKBELL_PASSIVE_GUARD_DR * 100));

    for (let dt = 1; dt <= DUSKBELL_PASSIVE_SHIELD_TICKS; dt += 1) {
      world.step();
      if (dt === DUSKBELL_PASSIVE_FLASH_TICKS - 1) {
        expect(heroSystem.getDuskbellSnapshot(heroId).passiveFlashRemainingSeconds).toBeCloseTo(
          1 / SIM_TICK_RATE,
          6,
        );
        expect(heroSystem.getDuskbellSnapshot(heroId).lastPassiveStacksConsumed).toBe(1);
      } else if (dt === DUSKBELL_PASSIVE_FLASH_TICKS) {
        expect(heroSystem.getDuskbellSnapshot(heroId).passiveFlashRemainingSeconds).toBe(0);
        expect(heroSystem.getDuskbellSnapshot(heroId).lastPassiveStacksConsumed).toBe(0);
      } else if (dt === DUSKBELL_PASSIVE_SHIELD_TICKS - 1) {
        expect(heroSystem.getDuskbellSnapshot(heroId).passiveDrPercent).toBe(
          Math.round(DUSKBELL_PASSIVE_GUARD_DR * 100),
        );
        const h209 = getPlayerHero(world);
        expect(h209.statuses.find((s) => s.kind === 'shield')?.remainingTicks).toBe(1);
        expect(
          h209.statuses.find(
            (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_PASSIVE_GUARD_DR) < 1e-4,
          )?.remainingTicks,
        ).toBe(1);
      }
    }
    expect(heroSystem.getDuskbellSnapshot(heroId).passiveDrPercent).toBe(0);
    expect(getPlayerHero(world).shield).toBe(0);
    expect(getPlayerHero(world).statuses.some((s) => s.kind === 'damage_reduction')).toBe(false);

    // 3. Death & respawn clean reset: cast W while alive, die, wait for respawn, then immediately cast W again with exact 210t duration
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroId).wFortifyRemainingSeconds).toBeCloseTo(
      210 / SIM_TICK_RATE,
      6,
    );
    killHeroOnce = true;
    world.step(); // lethal hit -> dead; tickDuskbell clears state on the next dead tick
    world.step();
    const deadSnap = heroSystem.getDuskbellSnapshot(heroId);
    expect(deadSnap.chimeStacks).toBe(0);
    expect(deadSnap.wFortifyRemainingSeconds).toBe(0);
    expect(deadSnap.passiveDrPercent).toBe(0);

    for (let i = 0; i < 7 * SIM_TICK_RATE && !getPlayerHero(world).alive; i += 1) {
      world.step();
    }
    expect(getPlayerHero(world).alive).toBe(true);
    // Advance until W cooldown finishes if still ticking, then cast W immediately
    while ((getPlayerHero(world).skillCooldownTicks?.W ?? 0) > 0) {
      world.step();
    }
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    expect(heroSystem.getDuskbellSnapshot(heroId).wFortifyRemainingSeconds).toBeCloseTo(
      210 / SIM_TICK_RATE,
      6,
    );
    expect(getPlayerHero(world).statuses.find((s) => s.kind === 'shield')?.remainingTicks).toBe(210);
  });
});
