import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type EntityId,
  type HeroModuleHooks,
  type SimContext,
  type SimEvent,
  type UnitState,
} from '../../contracts';
import { computeWorldDigest } from '../../core/replay';
import { SimWorld } from '../../core/world';
import { BEACON_POS, M0_TOWER_POS, TWIN_ALTAR_SPEC } from '../../lanes/map';
import { decideCompanionCommands, resolveCompanionLane } from '../companionAi';
import { DUSKBELL_E_RANGE, DUSKBELL_R_RANGE } from '../duskbell';
import { createHeroSystem, getXpToNextLevel } from '../index';

interface CompanionHarnessOptions {
  companionStartLevel?: number;
  onCompanionTickBeforeAi?: (ctx: SimContext, hero: UnitState) => void;
}

function createCompanionHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options?: CompanionHarnessOptions,
): HeroModuleHooks {
  const leveledCompanions = new Set<EntityId>();

  return {
    ...heroSystem.hooks,
    onHeroTick(ctx, hero) {
      if (!hero.isPlayer && !leveledCompanions.has(hero.id)) {
        leveledCompanions.add(hero.id);
        const startLevel = options?.companionStartLevel ?? 1;
        if (startLevel > 1) {
          let totalXp = 0;
          for (let lv = hero.level ?? 1; lv < startLevel; lv += 1) {
            totalXp += getXpToNextLevel(lv);
          }
          heroSystem.grantXp(hero, totalXp, ctx);
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
        }
      }
      if (!hero.isPlayer) {
        options?.onCompanionTickBeforeAi?.(ctx, hero);
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

function getCompanion(world: SimWorld): UnitState {
  const view = world.getWorldView();
  const companion = view.units.find((u) => u.kind === 'hero' && !u.isPlayer);
  if (!companion) {
    throw new Error('Expected a companion hero in SimWorld');
  }
  return companion;
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

describe('companionAi — deterministic SimWorld companion hero AI', () => {
  it('moves companion off spawn to defense anchor and actively engages incoming enemies', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(heroSystem, { companionStartLevel: 2 }),
    });

    const spawnPos = { ...getCompanion(world).pos };
    const expectedAnchor = { x: M0_TOWER_POS.x, y: M0_TOWER_POS.y - 90 };

    // 备战期推进 3 秒：铁壁随从应主动离开出生点，站稳在中路塔前 90px 防守锚点
    for (let i = 0; i < 3 * SIM_TICK_RATE; i += 1) {
      world.step();
    }
    const atAnchor = getCompanion(world);
    expect(dist(atAnchor.pos, spawnPos)).toBeGreaterThan(250);
    expect(dist(atAnchor.pos, expectedAnchor)).toBeLessThanOrEqual(30);
    expect(atAnchor.vel.x).toBe(0);
    expect(atAnchor.vel.y).toBe(0);

    // 提前开波并推进 15 秒：铁壁随从应主动迎击并产生真实伤害事件（玩家全程无输入）
    world.enqueueCommand({ type: 'start_wave_early' });
    const companionId = atAnchor.id;
    let companionDamageEvents = 0;
    for (let i = 0; i < 15 * SIM_TICK_RATE; i += 1) {
      const events = world.step();
      for (const ev of events) {
        if (ev.type === 'damage' && ev.sourceId === companionId && ev.amount > 0) {
          companionDamageEvents += 1;
        }
      }
    }
    expect(companionDamageEvents).toBeGreaterThan(0);
  });

  it('falls back from invalid assignedLane ("left") to active "mid" lane in m0_single_lane', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(heroSystem),
    });

    const initialView = world.getWorldView();
    const companion0 = getCompanion(world);
    expect(initialView.activeLanes).toEqual(['mid']);
    expect(resolveCompanionLane(initialView, { ...companion0, assignedLane: 'left' })).toBe('mid');

    // 显式再下发一次非法分路 left，验证依旧稳稳回退至 mid 塔前，不撞左边界
    world.enqueueCommand({
      type: 'assign_companion_lane',
      heroId: companion0.id,
      lane: 'left',
    });

    for (let i = 0; i < 3 * SIM_TICK_RATE; i += 1) {
      world.step();
    }

    const companionAfter = getCompanion(world);
    const midAnchor = { x: M0_TOWER_POS.x, y: M0_TOWER_POS.y - 90 };
    expect(Math.abs(companionAfter.pos.x - M0_TOWER_POS.x)).toBeLessThanOrEqual(28);
    expect(dist(companionAfter.pos, midAnchor)).toBeLessThanOrEqual(30);

    // 对照三路模式：activeLanes 包含 left 时，分配到 left 应确实前往左路塔前
    const threeLaneSystem = createHeroSystem();
    const threeLaneWorld = new SimWorld({
      seed: 20261128,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(threeLaneSystem),
    });
    const leftCompanion0 = getCompanion(threeLaneWorld);
    expect(resolveCompanionLane(threeLaneWorld.getWorldView(), leftCompanion0)).toBe('left');
    for (let i = 0; i < 4 * SIM_TICK_RATE; i += 1) {
      threeLaneWorld.step();
    }
    const leftCompanionAfter = getCompanion(threeLaneWorld);
    expect(leftCompanionAfter.pos.x).toBeLessThan(350);
  });

  it('retreats low-HP (< 28%) companion toward ally beacon instead of charging into enemies', () => {
    const heroSystem = createHeroSystem();
    let triggeredLowHp = false;
    let triggerPos: { x: number; y: number } | null = null;
    let triggerBeaconDist = 0;

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(heroSystem, {
        companionStartLevel: 2,
        onCompanionTickBeforeAi(ctx, hero) {
          if (triggeredLowHp) {
            return;
          }
          const closeEnemy = ctx
            .getUnitsInRadius(hero.pos, 320)
            .find((u) => u.alive && u.team !== hero.team);
          if (closeEnemy) {
            hero.hp = hero.maxHp * 0.2;
            triggeredLowHp = true;
            triggerPos = { x: hero.pos.x, y: hero.pos.y };
            triggerBeaconDist = dist(hero.pos, BEACON_POS);
          }
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    let wCastDuringRetreat = false;
    let ticksAfterTrigger = 0;
    const companionId = getCompanion(world).id;

    for (let i = 0; i < 16 * SIM_TICK_RATE; i += 1) {
      const events = world.step();
      if (triggeredLowHp) {
        ticksAfterTrigger += 1;
        if (events.some((ev) => ev.type === 'skill_cast' && ev.heroId === companionId && ev.slot === 'W')) {
          wCastDuringRetreat = true;
        }
        if (ticksAfterTrigger >= Math.round(1.5 * SIM_TICK_RATE)) {
          break;
        }
      }
    }

    expect(triggeredLowHp).toBe(true);
    expect(triggerPos).not.toBeNull();

    const companionAfter = getCompanion(world);
    const beaconDistAfter = dist(companionAfter.pos, BEACON_POS);
    // 残血后应向我方烽火台（更大 y）撤退并开启铁壁 W 护盾，而非向前送死
    expect(companionAfter.alive).toBe(true);
    expect(companionAfter.pos.y).toBeGreaterThan(triggerPos!.y + 80);
    expect(beaconDistAfter).toBeLessThan(triggerBeaconDist - 80);
    expect(wCastDuringRetreat).toBe(true);
  });

  it('auto-casts Ironwall E taunt & W shield on approaching enemies, and Windplume W backward dash when dove', () => {
    // 4a. 铁壁随从自动释放 E 嘲讽与 W 护盾（强化本波敌兵血量/伤害以模拟中后期高压兵潮，避免被 Lv2 铁壁 Q 一击全秒）
    const ironwallSystem = createHeroSystem();
    const buffedEnemyIds = new Set<EntityId>();
    const ironwallWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(ironwallSystem, {
        companionStartLevel: 2,
        onCompanionTickBeforeAi(ctx, hero) {
          for (const snapshot of ctx.world.units) {
            if (
              snapshot.alive &&
              snapshot.team !== hero.team &&
              snapshot.kind === 'minion' &&
              !buffedEnemyIds.has(snapshot.id)
            ) {
              const live = ctx.getUnit(snapshot.id);
              if (live) {
                live.maxHp = 520;
                live.hp = 520;
                live.attackDamage = 36;
                buffedEnemyIds.add(live.id);
              }
            }
          }
        },
      }),
    });

    const ironwallId = getCompanion(ironwallWorld).id;
    ironwallWorld.enqueueCommand({ type: 'start_wave_early' });

    let ironwallCastE = false;
    let ironwallCastW = false;
    let appliedTaunt = false;

    for (let i = 0; i < 18 * SIM_TICK_RATE; i += 1) {
      const events = ironwallWorld.step();
      for (const ev of events) {
        if (ev.type === 'skill_cast' && ev.heroId === ironwallId) {
          if (ev.slot === 'E') ironwallCastE = true;
          if (ev.slot === 'W') ironwallCastW = true;
        }
        if (ev.type === 'status_applied' && ev.kind === 'taunt') {
          appliedTaunt = true;
        }
      }
    }

    expect(ironwallCastE).toBe(true);
    expect(appliedTaunt).toBe(true);
    expect(ironwallCastW).toBe(true);

    // 4b. 风翎随从在敌军贴脸 (< 145px) 时向反方向自动释放 W 滑步拉开
    const windplumeSystem = createHeroSystem();
    let ambushInjected = false;
    let preDashHeroPos: { x: number; y: number } | null = null;
    let divingEnemyPos: { x: number; y: number } | null = null;

    const windplumeWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'windplume'],
      hooks: createCompanionHooks(windplumeSystem, {
        companionStartLevel: 2,
        onCompanionTickBeforeAi(ctx, hero) {
          if (ambushInjected) {
            return;
          }
          const enemy = ctx.world.units.find(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (enemy) {
            // 将风翎摆到敌兵南侧 95px（贴脸 < 145px），验证其立即向反方向（正南）释放 W 滑步
            hero.pos = { x: enemy.pos.x, y: enemy.pos.y + 95 };
            preDashHeroPos = { x: hero.pos.x, y: hero.pos.y };
            divingEnemyPos = { x: enemy.pos.x, y: enemy.pos.y };
            ambushInjected = true;
          }
        },
      }),
    });

    const windplumeId = getCompanion(windplumeWorld).id;
    windplumeWorld.enqueueCommand({ type: 'start_wave_early' });

    let windplumeCastW = false;
    let postDashHeroPos: { x: number; y: number } | null = null;

    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      const events = windplumeWorld.step();
      if (ambushInjected) {
        if (events.some((ev) => ev.type === 'skill_cast' && ev.heroId === windplumeId && ev.slot === 'W')) {
          windplumeCastW = true;
          postDashHeroPos = { ...getCompanion(windplumeWorld).pos };
          break;
        }
      }
    }

    expect(ambushInjected).toBe(true);
    expect(windplumeCastW).toBe(true);
    expect(preDashHeroPos).not.toBeNull();
    expect(postDashHeroPos).not.toBeNull();
    expect(divingEnemyPos).not.toBeNull();
    // 风翎滑步方向应严格远离贴脸敌兵（向南增加 y 且拉大距离 > 150px）
    expect(postDashHeroPos!.y).toBeGreaterThan(preDashHeroPos!.y + 150);
    expect(dist(postDashHeroPos!, divingEnemyPos!)).toBeGreaterThan(
      dist(preDashHeroPos!, divingEnemyPos!) + 150,
    );
    expect(
      windplumeWorld.getWorldView().zones.some((z) => z.label === '回风气旋'),
    ).toBe(true);
  });

  it('produces 100% identical world digests and event streams across two runs with the same seed', () => {
    const runMatch = (): { digest: string; events: SimEvent[] } => {
      const heroSystem = createHeroSystem();
      const world = new SimWorld({
        seed: 20261128,
        mode: 'm0_single_lane',
        heroIds: ['windplume', 'ironwall'],
        hooks: createCompanionHooks(heroSystem, { companionStartLevel: 2 }),
      });

      world.enqueueCommand({ type: 'start_wave_early' });
      const allEvents: SimEvent[] = [];
      for (let i = 0; i < 15 * SIM_TICK_RATE; i += 1) {
        allEvents.push(...world.step());
      }
      return {
        digest: computeWorldDigest(world.getWorldView()),
        events: allEvents,
      };
    };

    const runA = runMatch();
    const runB = runMatch();

    expect(runA.digest).toBe(runB.digest);
    expect(runA.events).toEqual(runB.events);
  });

  it('respects early-exit guards (player, dead, stun, active taunt) and silence / tower-destroyed fallback', () => {
    const heroSystem = createHeroSystem();
    let checkedGuards = false;

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          heroSystem.hooks.onHeroTick?.(ctx, hero);
          if (hero.isPlayer) {
            expect(decideCompanionCommands(ctx, hero)).toEqual([]);
            return undefined;
          }

          if (!checkedGuards) {
            checkedGuards = true;

            // 1) 眩晕返回空数组
            const stunned: UnitState = {
              ...hero,
              statuses: [
                {
                  id: 'st_stun',
                  kind: 'stun',
                  sourceId: 999,
                  remainingTicks: 30,
                  magnitude: 1,
                },
              ],
            };
            expect(decideCompanionCommands(ctx, stunned)).toEqual([]);

            // 2) 死亡返回空数组
            const dead: UnitState = { ...hero, alive: false, hp: 0 };
            expect(decideCompanionCommands(ctx, dead)).toEqual([]);

            // 3) 无效嘲讽（来源不存在）不阻断正常决策
            const staleTaunt: UnitState = {
              ...hero,
              statuses: [
                {
                  id: 'st_stale_taunt',
                  kind: 'taunt',
                  sourceId: 999999,
                  remainingTicks: 30,
                  magnitude: 1,
                },
              ],
            };
            expect(decideCompanionCommands(ctx, staleTaunt).length).toBeGreaterThan(0);

            // 4) 沉默时禁止发 cast_skill（残血铁壁仍只发 move，不发 W）
            const silencedLowHp: UnitState = {
              ...hero,
              hp: hero.maxHp * 0.2,
              statuses: [
                {
                  id: 'st_silence',
                  kind: 'silence',
                  sourceId: 999,
                  remainingTicks: 30,
                  magnitude: 1,
                },
              ],
            };
            const silencedCmds = decideCompanionCommands(ctx, silencedLowHp);
            expect(silencedCmds.some((c) => c.type === 'move')).toBe(true);
            expect(silencedCmds.some((c) => c.type === 'cast_skill')).toBe(false);
          }

          return decideCompanionCommands(ctx, hero);
        },
      },
    });

    world.step();
    expect(checkedGuards).toBe(true);

    // 5) 防御塔全毁后，锚点回退到烽火台前 130px（y = 1620 - 130 = 1490）
    const fallbackSystem = createHeroSystem();
    let destroyedMidTower = false;
    const fallbackWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(fallbackSystem, {
        onCompanionTickBeforeAi(ctx) {
          if (destroyedMidTower) return;
          const tower = ctx.world.units.find((u) => u.kind === 'tower' && u.alive);
          if (tower) {
            const liveTower = ctx.getUnit(tower.id);
            if (liveTower) {
              liveTower.alive = false;
              liveTower.hp = 0;
              destroyedMidTower = true;
            }
          }
        },
      }),
    });

    for (let i = 0; i < 3 * SIM_TICK_RATE; i += 1) {
      fallbackWorld.step();
    }
    const beaconAnchor = { x: BEACON_POS.x, y: BEACON_POS.y - 130 };
    expect(dist(getCompanion(fallbackWorld).pos, beaconAnchor)).toBeLessThanOrEqual(30);
  });

  it('supports active hostile taunt guard and generic canonical hero skill reserve (20% mana)', () => {
    const heroSystem = createHeroSystem();
    let verifiedActiveTaunt = false;
    let verifiedGenericHero = false;

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'starspark'],
      hooks: createCompanionHooks(heroSystem, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          const enemy = ctx.world.units.find(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (!enemy) {
            return;
          }

          if (!verifiedActiveTaunt) {
            const taunted: UnitState = {
              ...hero,
              statuses: [
                {
                  id: 'st_active_taunt',
                  kind: 'taunt',
                  sourceId: enemy.id,
                  remainingTicks: 30,
                  magnitude: 1,
                },
              ],
            };
            expect(decideCompanionCommands(ctx, taunted)).toEqual([]);
            verifiedActiveTaunt = true;
          }

          if (!verifiedGenericHero) {
            // 将星火术士移到敌兵射程内验证 20% 留蓝机制
            const nearHero: UnitState = {
              ...hero,
              pos: { x: enemy.pos.x, y: enemy.pos.y + 220 },
              mana: hero.maxMana * 0.22, // 扣蓝后将低于 20% 余量，不应施法
            };
            const lowManaCmds = decideCompanionCommands(ctx, nearHero);
            expect(lowManaCmds.some((c) => c.type === 'cast_skill')).toBe(false);

            const richManaHero: UnitState = {
              ...nearHero,
              mana: hero.maxMana, // 蓝量充足，应施放就绪技能
            };
            const richManaCmds = decideCompanionCommands(ctx, richManaHero);
            expect(richManaCmds.some((c) => c.type === 'cast_skill')).toBe(true);
            verifiedGenericHero = true;
          }
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && (!verifiedActiveTaunt || !verifiedGenericHero); i += 1) {
      world.step();
    }

    expect(verifiedActiveTaunt).toBe(true);
    expect(verifiedGenericHero).toBe(true);
  });

  it('triggers Lanternkeeper global <35% R only in active wave danger (not in prep or safe OOC), Tidebreaker no-full-HP R, and Nightswallow E bomber silence & R execute', () => {
    const heroSystem = createHeroSystem();
    let checkedPrepNoWaste = false;
    let checkedWaveSafeNoWaste = false;
    let checkedLanternGlobalR = false;
    let checkedTidebreakerRules = false;
    let checkedNightswallowRules = false;

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'lanternkeeper'],
      hooks: createCompanionHooks(heroSystem, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (!player) return;
          if (ctx.world.phase === 'prep' && !checkedPrepNoWaste) {
            // Prep phase (0 enemies on map): MUST NOT waste 56s-CD global R!
            player.hp = Math.round(player.maxHp * 0.25);
            player.pos = { x: 200, y: 300 };
            hero.pos = { x: 600, y: 1500 };
            expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(false);
            checkedPrepNoWaste = true;
            return;
          }
          if (ctx.world.phase !== 'wave' || checkedLanternGlobalR) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          if (!enemy) return;
          const liveEnemy = ctx.getUnit(enemy.id)!;

          // Wave phase, low-HP player safely far from all enemies -> still hold R
          if (!checkedWaveSafeNoWaste) {
            player.hp = Math.round(player.maxHp * 0.25);
            player.pos = { x: 100, y: 1650 };
            hero.pos = { x: 600, y: 1650 };
            expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(false);
            checkedWaveSafeNoWaste = true;
          }

          // Wave phase, low-HP player actively in danger near an enemy while Lanternkeeper is 1200px away with 0 nearby enemies -> cast R!
          player.hp = Math.round(player.maxHp * 0.25);
          player.pos = { x: liveEnemy.pos.x, y: liveEnemy.pos.y + 120 };
          hero.pos = { x: 600, y: 1650 };
          const cmds = decideCompanionCommands(ctx, hero);
          expect(cmds.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);
          checkedLanternGlobalR = true;
        },
      }),
    });
    world.step();
    expect(checkedPrepNoWaste).toBe(true);
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedLanternGlobalR; i += 1) {
      world.step();
    }
    expect(checkedWaveSafeNoWaste).toBe(true);
    expect(checkedLanternGlobalR).toBe(true);

    // Tidebreaker companion: holds R at full HP, casts R when <=72% HP facing shield enemy
    const tbSystem = createHeroSystem();
    const tbWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'tidebreaker'],
      hooks: createCompanionHooks(tbSystem, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedTidebreakerRules) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          if (!enemy) return;
          const liveEnemy = ctx.getUnit(enemy.id);
          if (!liveEnemy) return;
          liveEnemy.minionArchetype = 'shield';
          hero.pos = { x: liveEnemy.pos.x, y: liveEnemy.pos.y + 300 }; // outside Q(250) & E? inside E(360), put E on CD
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 60, R: 0 };
          hero.hp = hero.maxHp; // Full HP -> must NOT waste R!
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(false);
          hero.hp = Math.round(hero.maxHp * 0.6); // 60% HP vs shield enemy -> casts R!
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);
          checkedTidebreakerRules = true;
        },
      }),
    });
    tbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedTidebreakerRules; i += 1) {
      tbWorld.step();
    }
    expect(checkedTidebreakerRules).toBe(true);

    // Nightswallow companion: E immediately silences nearby bomber, R executes low-HP priority enemy
    const nsSystem = createHeroSystem();
    const nsWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'nightswallow'],
      hooks: createCompanionHooks(nsSystem, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedNightswallowRules) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          if (!enemy) return;
          const liveEnemy = ctx.getUnit(enemy.id);
          if (!liveEnemy) return;
          liveEnemy.minionArchetype = 'bomber';
          hero.pos = { x: liveEnemy.pos.x, y: liveEnemy.pos.y + 120 };
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
          // E silences nearby bomber first
          const cmdsE = decideCompanionCommands(ctx, hero);
          expect(cmdsE.some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);
          // With E on CD and bomber at 55% HP -> R executes priority bomber
          hero.skillCooldownTicks.E = 120;
          liveEnemy.hp = Math.round(liveEnemy.maxHp * 0.55);
          const cmdsR = decideCompanionCommands(ctx, hero);
          expect(cmdsR.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);
          checkedNightswallowRules = true;
        },
      }),
    });
    nsWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedNightswallowRules; i += 1) {
      nsWorld.step();
    }
    expect(checkedNightswallowRules).toBe(true);
  });

  it('[Audit P1-3 & P1-4] companions actively cast skills vs solo Boss (Starspark/Ironwall/Tidebreaker), Nightswallow silences low-HP Splitter, and <28% retreat uses Tidebreaker W & Nightswallow E/W', () => {
    // 1) Solo Boss test for Starspark, Ironwall, Tidebreaker
    for (const heroId of ['starspark', 'ironwall', 'tidebreaker'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      const world = new SimWorld({
        seed: 20261128,
        mode: 'm0_single_lane',
        heroIds: ['windplume', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 12,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked) return;
            const firstEnemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team);
            if (!firstEnemy) return;
            // Remove all other enemies so ONLY a solo shielded Boss remains!
            for (const u of ctx.world.units) {
              if (u.alive && u.team !== hero.team && u.id !== firstEnemy.id) {
                const live = ctx.getUnit(u.id);
                if (live) { live.alive = false; live.hp = 0; }
              }
            }
            const boss = ctx.getUnit(firstEnemy.id)!;
            boss.kind = 'boss';
            boss.minionArchetype = undefined;
            boss.maxHp = 15200;
            boss.hp = 15200;
            boss.shield = 1600;
            hero.pos = { x: boss.pos.x, y: boss.pos.y + 150 };
            hero.hp = hero.maxHp; // Full HP
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };

            const cmdsR = decideCompanionCommands(ctx, hero);
            expect(cmdsR.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);

            if (heroId === 'starspark') {
              hero.skillCooldownTicks.R = 300;
              expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(true);
              hero.skillCooldownTicks.W = 300;
              expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'Q')).toBe(true);
            } else if (heroId === 'ironwall') {
              hero.skillCooldownTicks.R = 300;
              expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);
            } else if (heroId === 'tidebreaker') {
              // 60% HP vs solo Boss -> casts W parry even with 1 enemy!
              hero.hp = Math.round(hero.maxHp * 0.6);
              hero.skillCooldownTicks.R = 300;
              expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(true);
              // <28% HP retreat -> casts W defensively!
              hero.hp = Math.round(hero.maxHp * 0.2);
              expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(true);
            }
            checked = true;
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 4 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
    }

    // 2) Nightswallow silences low-HP Splitter Elite and casts E/W during <28% retreat
    const nsSys = createHeroSystem();
    let nsChecked = false;
    const nsWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'nightswallow'],
      hooks: createCompanionHooks(nsSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (nsChecked) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team);
          if (!enemy) return;
          const splitter = ctx.getUnit(enemy.id)!;
          splitter.minionArchetype = 'elite';
          splitter.eliteAffix = 'splitter';
          splitter.maxHp = 1000;
          splitter.hp = 300; // 30% <= 34% -> silence!
          hero.pos = { x: splitter.pos.x, y: splitter.pos.y + 120 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };

          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);

          // <28% HP retreat with low-HP Splitter in E range: casts E first to silence it, then W blink if E on CD
          hero.hp = Math.round(hero.maxHp * 0.2);
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);
          hero.skillCooldownTicks.E = 300;
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(true);

          // [Round 9] <28% HP retreat when Splitter is still healthy (70% HP): saves E and blinks out with W first!
          splitter.hp = 700;
          hero.skillCooldownTicks.E = 0;
          hero.skillCooldownTicks.W = 0;
          hero.hp = Math.round(hero.maxHp * 0.22);
          const saveECmds = decideCompanionCommands(ctx, hero);
          expect(saveECmds.some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(true);
          expect(saveECmds.some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(false);
          nsChecked = true;
        },
      }),
    });
    nsWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !nsChecked; i += 1) nsWorld.step();
    expect(nsChecked).toBe(true);
  });

  it('[Audit P1-1 & P1-2] <28% retreat has zero 360px boundary oscillation, never charges a besieged anchor, and multi-splitter Nightswallow casts E/W on the nearest in-range splitter', () => {
    // 1) P1-1a: 360px boundary oscillation regression in standard_three_lane where mid outer anchor is (600, 585)
    // (435px north of pursuer at (600, 1020), so anchor itself is >360px from pursuer -> old code reversed 81x in 2s!)
    const oscSys = createHeroSystem();
    let oscStarted = false;
    let oscTicks = 0;
    let lastNonZeroSignY = 0;
    let dirReversals = 0;
    let pursuerId = -1;
    let finalHeroY = 0;
    let blockedBySegmentDirY: number | null = null;
    let clearPathDirY: number | null = null;

    const oscWorld = new SimWorld({
      seed: 9201,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'starspark'],
      companionLanes: ['mid'],
      hooks: createCompanionHooks(oscSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (!oscStarted) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team);
            if (enemies.length < 1) return;
            const pursuer = ctx.getUnit(enemies[0]!.id)!;
            pursuerId = pursuer.id;
            for (const u of enemies.slice(1)) {
              const live = ctx.getUnit(u.id);
              if (live) { live.alive = false; live.hp = 0; }
            }
            // Place high-HP pursuer at (600, 1020) so mid tower anchor (600, 585) is 435px away (>360px),
            // and place <28% companion at (600, 1365) (345px south of pursuer) so retreating crosses y=1380 (360px)!
            pursuer.pos = { x: 600, y: 1020 };
            pursuer.maxHp = 50000;
            pursuer.hp = 50000;
            pursuer.moveSpeed = 0;
            hero.pos = { x: 600, y: 1365 };
            hero.hp = Math.round(hero.maxHp * 0.2);
            oscStarted = true;
          }
          if (oscStarted && oscTicks < 120) {
            hero.hp = Math.round(hero.maxHp * 0.2); // hold <28% throughout 2s check
            const pursuer = ctx.getUnit(pursuerId);
            if (pursuer) {
              pursuer.pos = { x: 600, y: 1020 };
              pursuer.hp = pursuer.maxHp;
            }
            const cmds = decideCompanionCommands(ctx, hero);
            const moveCmd = cmds.find((c) => c.type === 'move');
            if (moveCmd && moveCmd.type === 'move' && Math.abs(moveCmd.dir.y) > 0.05) {
              const sign = moveCmd.dir.y > 0 ? 1 : -1;
              if (lastNonZeroSignY !== 0 && sign !== lastNonZeroSignY) {
                dirReversals += 1;
              }
              lastNonZeroSignY = sign;
            }
            oscTicks += 1;
            if (oscTicks === 120) {
              finalHeroY = hero.pos.y;
              // Beyond 450px hysteresis band (y=1480 -> 460px south of pursuer), pursuer still blocks segment to (600, 585) -> hold!
              hero.pos = { x: 600, y: 1480 };
              const segBlockedCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'move');
              blockedBySegmentDirY = segBlockedCmd && segBlockedCmd.type === 'move' ? segBlockedCmd.dir.y : null;
              // Move pursuer far off the return segment (x=100) -> hero cleanly returns north to safe anchor!
              if (pursuer) pursuer.pos = { x: 100, y: 1020 };
              const clearCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'move');
              clearPathDirY = clearCmd && clearCmd.type === 'move' ? clearCmd.dir.y : null;
            }
          }
        },
      }),
    });
    oscWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && oscTicks < 120; i += 1) oscWorld.step();
    expect(oscStarted).toBe(true);
    expect(oscTicks).toBe(120);
    expect(lastNonZeroSignY).toBe(1);
    expect(finalHeroY).toBeGreaterThan(1380);
    expect(dirReversals).toBe(0);
    expect(blockedBySegmentDirY).toBe(0);
    expect(clearPathDirY).toBeLessThan(-0.5);

    // 2) P1-1b: <28% hero 480px south of an enemy besieging outer tower anchor (>460px vision) must NOT charge north
    const anchorSys = createHeroSystem();
    let checkedAnchorSiege = false;
    const anchorWorld = new SimWorld({
      seed: 9202,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'starspark'],
      hooks: createCompanionHooks(anchorSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedAnchorSiege) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team);
          const outerTower = ctx.world.units.find((u) => u.alive && u.team === hero.team && u.kind === 'tower');
          if (!enemy || !outerTower) return;
          for (const u of ctx.world.units) {
            if (u.alive && u.team !== hero.team && u.id !== enemy.id) {
              const live = ctx.getUnit(u.id);
              if (live) { live.alive = false; live.hp = 0; }
            }
          }
          const besieger = ctx.getUnit(enemy.id)!;
          besieger.pos = { x: outerTower.pos.x, y: outerTower.pos.y - 60 }; // right on the defense anchor!
          hero.pos = { x: besieger.pos.x, y: besieger.pos.y + 480 }; // outside 460px VISION_RADIUS
          hero.hp = Math.round(hero.maxHp * 0.2);
          const cmds = decideCompanionCommands(ctx, hero);
          const moveCmd = cmds.find((c) => c.type === 'move');
          expect(moveCmd && moveCmd.type === 'move' ? moveCmd.dir.y : 0).toBe(0);
          checkedAnchorSiege = true;
        },
      }),
    });
    anchorWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedAnchorSiege; i += 1) anchorWorld.step();
    expect(checkedAnchorSiege).toBe(true);

    // 3) P1-2: Multi-splitter Nightswallow casts E on near dying splitter (even when far splitter has lower ID)
    // and casts W on near silenced splitter (even when far silenced splitter is out of W 320px range & has lower ID)
    const multiSys = createHeroSystem();
    let checkedMultiSplitter = false;
    const multiWorld = new SimWorld({
      seed: 9203,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'nightswallow'],
      hooks: createCompanionHooks(multiSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedMultiSplitter) return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team);
          if (enemies.length < 2) return;
          for (const u of enemies.slice(2)) {
            const live = ctx.getUnit(u.id);
            if (live) { live.alive = false; live.hp = 0; }
          }
          const spFar = ctx.getUnit(enemies[0]!.id)!; // lower ID / earlier in array
          const spNear = ctx.getUnit(enemies[1]!.id)!; // higher ID / later in array
          for (const sp of [spFar, spNear]) {
            sp.minionArchetype = 'elite';
            sp.eliteAffix = 'splitter';
            sp.maxHp = 1000;
            sp.hp = 250; // 25% <= 34%
            sp.statuses = [];
          }
          hero.pos = { x: 600, y: 1000 };
          spFar.pos = { x: 600, y: 660 }; // 340px away (outside E 180px & outside W 320px)
          spNear.pos = { x: 600, y: 890 }; // 110px away (inside E 180px & W 320px)
          hero.hp = Math.round(hero.maxHp * 0.22); // <28% retreat path
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };

          // Retreat dying-splitter interrupt MUST cast E immediately on spNear!
          const cmdsRetreatE = decideCompanionCommands(ctx, hero);
          expect(cmdsRetreatE.some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);

          // 80% HP with two silenced splitters (spFar @ 350px, spNear @ 130px): MUST cast W targeting spNear!
          spFar.pos = { x: 600, y: 650 };
          spNear.pos = { x: 600, y: 870 };
          spFar.hp = 600;
          spNear.hp = 600;
          ctx.applyStatus(spFar.id, { kind: 'silence', sourceId: hero.id, remainingTicks: 120, magnitude: 1 });
          ctx.applyStatus(spNear.id, { kind: 'silence', sourceId: hero.id, remainingTicks: 120, magnitude: 1 });
          hero.hp = Math.round(hero.maxHp * 0.8);
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 300, R: 300 };
          const cmdsW = decideCompanionCommands(ctx, hero);
          const wCast = cmdsW.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          expect(wCast).toBeDefined();
          if (wCast && wCast.type === 'cast_skill') {
            expect(wCast.targetId).toBe(spNear.id);
          }
          checkedMultiSplitter = true;
        },
      }),
    });
    multiWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedMultiSplitter; i += 1) multiWorld.step();
    expect(checkedMultiSplitter).toBe(true);
  });

  it('[Audit P0-1 & P1-3] engages & interrupts channeling Spire-Hexer/Rift Caller past three-lane leash, fixes Tidebreaker Q2/E, and stops Ironwall W waste on unthreatened scratched towers', () => {
    // 1) P0-1: Three-lane leash MUST admit channeling Spire-Hexer (y=300 < minDefendY=590) and interrupt via Starspark R / Ironwall E / Nightswallow E / Windplume R
    let checkedThreeLaneChannelers = false;
    const chSys = createHeroSystem();
    const chWorld = new SimWorld({
      seed: 20261128,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: createCompanionHooks(chSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedThreeLaneChannelers || hero.heroId !== 'starspark') return;
          const lane = hero.assignedLane ?? 'right';
          const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.lane === lane);
          if (enemies.length < 3) return;
          const outerTower = ctx.world.units.find(
            (u) => u.alive && u.team === hero.team && u.kind === 'tower' && u.lane === lane,
          );
          if (!outerTower) return;

          // Keep >=3 enemies in lane so stalled-wave fallback (totalLaneEnemies <= 2) cannot mask the leash bug
          const channeler = ctx.getUnit(enemies[0]!.id)!;
          channeler.name = '夜潮蚀塔使';
          channeler.minionArchetype = 'healer';
          channeler.attackRange = 230;
          channeler.pos = { x: outerTower.pos.x, y: 300 }; // 320px north of outer tower (y=620)
          channeler.hp = channeler.maxHp;

          const filler1 = ctx.getUnit(enemies[1]!.id)!;
          const filler2 = ctx.getUnit(enemies[2]!.id)!;
          filler1.pos = { x: outerTower.pos.x - 40, y: 200 };
          filler2.pos = { x: outerTower.pos.x + 40, y: 200 };

          ctx.spawnZone({
            team: 'enemy',
            sourceId: channeler.id,
            pos: { x: channeler.pos.x, y: channeler.pos.y },
            radius: 75,
            remainingTicks: 90,
            totalTicks: 90,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });

          // Starspark stands at 3-lane defense anchor (y=585, 285px south of channeler): MUST engage & cast R at channeler!
          hero.pos = { x: outerTower.pos.x, y: outerTower.pos.y - 35 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
          const spCmds = decideCompanionCommands(ctx, hero);
          const spR = spCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(spR).toBeDefined();
          if (spR && spR.type === 'cast_skill') {
            expect(spR.targetPos).toEqual({ x: channeler.pos.x, y: channeler.pos.y });
          }

          // Ironwall within 220px of solo channeling Spire-Hexer -> MUST cast E taunt to interrupt!
          const iwHero: UnitState = {
            ...hero,
            id: hero.id + 1000,
            heroId: 'ironwall',
            attackRange: 82,
            pos: { x: channeler.pos.x, y: channeler.pos.y + 180 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 300 },
          };
          expect(decideCompanionCommands(ctx, iwHero).some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);

          // Nightswallow within 180px of channeling enemy even while an unsilenced splitter exists -> MUST cast E silence!
          filler1.minionArchetype = 'elite';
          filler1.eliteAffix = 'splitter';
          filler1.pos = { x: outerTower.pos.x - 40, y: 500 };
          const nsHero: UnitState = {
            ...hero,
            id: hero.id + 2000,
            heroId: 'nightswallow',
            attackRange: 78,
            pos: { x: channeler.pos.x, y: channeler.pos.y + 140 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 300 },
          };
          expect(decideCompanionCommands(ctx, nsHero).some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);

          // Windplume at 3-lane anchor (285px south) with filler1 moved out of beam width -> purely tests solo hitsPriority R!
          filler1.pos = { x: outerTower.pos.x - 140, y: 200 };
          const wpHero: UnitState = {
            ...hero,
            id: hero.id + 3000,
            heroId: 'windplume',
            attackRange: 315,
            pos: { x: outerTower.pos.x, y: outerTower.pos.y - 35 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
          };
          expect(decideCompanionCommands(ctx, wpHero).some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);

          // Phase 3b Rift Caller (`唤潮裂隙`) at y=340: 280px north of outer tower (> 260 isThreateningStructure),
          // 245px north of hero at y=585 (<= 260 RIFT_CALLER_LEASH_ENGAGE_DIST) -> purely exercises Rift Caller leash branch!
          const caller = ctx.getUnit(enemies[2]!.id)!;
          caller.name = '夜隙唤潮者';
          caller.minionArchetype = 'healer';
          caller.attackRange = 235;
          caller.pos = { x: outerTower.pos.x, y: 340 };
          channeler.alive = false;
          channeler.hp = 0;
          ctx.spawnZone({
            team: 'enemy',
            sourceId: caller.id,
            pos: { x: caller.pos.x, y: caller.pos.y },
            radius: 64,
            remainingTicks: 72,
            totalTicks: 72,
            color: 0xff3b30,
            label: '唤潮裂隙',
            isDangerToPlayer: true,
          });
          const callerSpCmds = decideCompanionCommands(ctx, hero);
          const callerR = callerSpCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(callerR).toBeDefined();
          if (callerR && callerR.type === 'cast_skill') {
            expect(callerR.targetPos).toEqual({ x: caller.pos.x, y: caller.pos.y });
          }

          // Cross-lane guard: revive Spire-Hexer (`蚀塔咏唱`) in adjacent `mid` lane at (600, 305) — 315px north of mid tower (> 255 threat reach)
          // and 444px from right-lane hero at (1008, 480) (<= 460 vision, > 260 close radius) -> strictly exercises inOwnLaneOrClose!
          caller.alive = false;
          caller.hp = 0;
          channeler.alive = true;
          channeler.hp = channeler.maxHp;
          channeler.lane = 'mid';
          channeler.attackRange = 230;
          channeler.pos = { x: 600, y: 305 };
          hero.pos = { x: outerTower.pos.x, y: 480 };
          const crossLaneCmds = decideCompanionCommands(ctx, hero);
          expect(crossLaneCmds.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(false);

          checkedThreeLaneChannelers = true;
        },
      }),
    });
    chWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checkedThreeLaneChannelers; i += 1) chWorld.step();
    expect(checkedThreeLaneChannelers).toBe(true);

    // 2) P1-3b: Tidebreaker Q2 free cast at 0 mana & while rooted, no OOM/rooted Q1 spam, and E >=2 regular-minion line slow
    let checkedTidebreakerAudit = false;
    const tbSys = createHeroSystem();
    const tbWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'tidebreaker'],
      hooks: createCompanionHooks(tbSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedTidebreakerAudit) return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          if (enemies.length < 2) return;
          for (const u of enemies.slice(2)) {
            const live = ctx.getUnit(u.id);
            if (live) { live.alive = false; live.hp = 0; }
          }
          const e1 = ctx.getUnit(enemies[0]!.id)!;
          const e2 = ctx.getUnit(enemies[1]!.id)!;
          e1.minionArchetype = 'melee';
          e2.minionArchetype = 'melee';
          e1.pos = { x: 600, y: 1000 };
          e2.pos = { x: 600, y: 920 };
          hero.pos = { x: 600, y: 1110 };
          hero.hp = hero.maxHp;

          // Regular minions lined up (no elite/siege): E casts line slow!
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 0, R: 300 };
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);

          // 2a) OOM + unrooted with tidebreakerQ2Ready = false (even with <35% HP target nearby) -> MUST NOT spam impossible Q1!
          e1.hp = Math.round(e1.maxHp * 0.25);
          hero.mana = 0;
          hero.skillCooldownTicks = { Q: 0, W: 60, E: 60, R: 300 };
          expect(
            decideCompanionCommands(ctx, hero, { tidebreakerQ2Ready: false }).some(
              (c) => c.type === 'cast_skill' && c.slot === 'Q',
            ),
          ).toBe(false);

          // 2b) Full mana + rooted with tidebreakerQ2Ready = false -> MUST NOT spam impossible dash Q1 while rooted!
          const fullManaRootedHero: UnitState = {
            ...hero,
            mana: hero.maxMana,
            statuses: [{ id: 'st_root', kind: 'root', sourceId: e1.id, remainingTicks: 60, magnitude: 1 }],
          };
          expect(
            decideCompanionCommands(ctx, fullManaRootedHero, { tidebreakerQ2Ready: false }).some(
              (c) => c.type === 'cast_skill' && c.slot === 'Q',
            ),
          ).toBe(false);

          // 2c) OOM + rooted with tidebreakerQ2Ready = true -> MUST fire free zero-mana Q2 even on full-HP target in 145px!
          e1.hp = e1.maxHp;
          const oomRootedHero: UnitState = {
            ...fullManaRootedHero,
            mana: 0,
          };
          expect(
            decideCompanionCommands(ctx, oomRootedHero, { tidebreakerQ2Ready: true }).some(
              (c) => c.type === 'cast_skill' && c.slot === 'Q',
            ),
          ).toBe(true);

          checkedTidebreakerAudit = true;
        },
      }),
    });
    tbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedTidebreakerAudit; i += 1) tbWorld.step();
    expect(checkedTidebreakerAudit).toBe(true);

    // 3) P1-3c: Ironwall MUST NOT waste W on a 1-HP-scratched tower with zero threat, and MUST cast W once tower is threatened
    let checkedIronwallW = false;
    const iwSys = createHeroSystem();
    const iwWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(iwSys, {
        companionStartLevel: 2,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedIronwallW) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          const tower = ctx.world.units.find((u) => u.alive && u.team === hero.team && u.kind === 'tower');
          if (!enemy || !tower) return;
          const liveEnemy = ctx.getUnit(enemy.id)!;
          const liveTower = ctx.getUnit(tower.id)!;
          for (const u of ctx.world.units) {
            if (u.alive && u.team !== hero.team && u.id !== liveEnemy.id) {
              const other = ctx.getUnit(u.id);
              if (other) { other.alive = false; other.hp = 0; }
            }
          }
          // Scratch tower by 1 HP, place lone melee enemy 340px away (not threatening tower), Ironwall full HP near tower
          liveTower.hp = liveTower.maxHp - 1;
          liveEnemy.minionArchetype = 'melee';
          liveEnemy.attackRange = 45;
          liveEnemy.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 340 };
          hero.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 60 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 60, W: 0, E: 60, R: 300 };

          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(false);

          // Move enemy to threaten tower -> Ironwall immediately casts W to share 50% tower shield!
          liveEnemy.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 90 };
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(true);
          checkedIronwallW = true;
        },
      }),
    });
    iwWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedIronwallW; i += 1) iwWorld.step();
    expect(checkedIronwallW).toBe(true);

    // 4) P1-3a: Lanternkeeper W guard — unthreatened low-HP tower MUST NOT trigger W or shadow an injured ally hero, while a hexed tower DOES receive W!
    let checkedLanternW = false;
    const lkSys = createHeroSystem();
    const lkWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'lanternkeeper'],
      hooks: createCompanionHooks(lkSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedLanternW) return;
          const enemy = ctx.world.units.find((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          const tower = ctx.world.units.find((u) => u.alive && u.team === hero.team && u.kind === 'tower');
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (!enemy || !tower || !player) return;
          const liveEnemy = ctx.getUnit(enemy.id)!;
          const liveTower = ctx.getUnit(tower.id)!;
          for (const u of ctx.world.units) {
            if (u.alive && u.team !== hero.team && u.id !== liveEnemy.id) {
              const other = ctx.getUnit(u.id);
              if (other) { other.alive = false; other.hp = 0; }
            }
          }

          // Unthreatened 50%-HP tower + full-HP allies, enemy 340px away not channeling -> NO W!
          liveTower.hp = Math.round(liveTower.maxHp * 0.5);
          liveEnemy.minionArchetype = 'melee';
          liveEnemy.attackRange = 45;
          liveEnemy.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 340 };
          hero.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 60 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          player.pos = { x: liveTower.pos.x + 80, y: liveTower.pos.y - 60 };
          player.hp = player.maxHp;
          hero.skillCooldownTicks = { Q: 60, W: 0, E: 60, R: 300 };
          expect(decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W')).toBe(false);

          // Unthreatened 50%-HP tower + 65%-HP ally hero -> MUST NOT be shadowed by tower; MUST shield injured hero!
          player.hp = Math.round(player.maxHp * 0.65);
          const heroShieldCmds = decideCompanionCommands(ctx, hero);
          const heroW = heroShieldCmds.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          expect(heroW).toBeDefined();
          if (heroW && heroW.type === 'cast_skill') {
            expect(heroW.targetId).toBe(player.id);
          }

          // Full-HP allies + Spire-Hexer channeling `蚀塔咏唱` 300px north of tower -> MUST shield the hexed tower!
          player.hp = player.maxHp;
          liveEnemy.name = '夜潮蚀塔使';
          liveEnemy.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 300 };
          ctx.spawnZone({
            team: 'enemy',
            sourceId: liveEnemy.id,
            pos: { x: liveEnemy.pos.x, y: liveEnemy.pos.y },
            radius: 75,
            remainingTicks: 90,
            totalTicks: 90,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });
          const towerShieldCmds = decideCompanionCommands(ctx, hero);
          const towerW = towerShieldCmds.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          expect(towerW).toBeDefined();
          if (towerW && towerW.type === 'cast_skill') {
            expect(towerW.targetId).toBe(liveTower.id);
          }
          checkedLanternW = true;
        },
      }),
    });
    lkWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedLanternW; i += 1) lkWorld.step();
    expect(checkedLanternW).toBe(true);
  });

  it('[Audit2 P1-1] Starspark skips wasting R on late-stage channels (<=53 zone ticks), prioritizes Spire-Hexer over Rift Caller, aims directly at interruptible channelers (>=54) past off-target tower clusters, and uses cluster center when it also covers the channeler', () => {
    let checkedStarsparkR = false;
    const ssSys = createHeroSystem();
    const ssWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'starspark'],
      hooks: createCompanionHooks(ssSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedStarsparkR) return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          const tower = ctx.world.units.find(
            (u) => u.alive && u.team === hero.team && u.kind === 'tower',
          );
          if (enemies.length < 3 || !tower) return;

          const liveTower = ctx.getUnit(tower.id)!;
          const channeler = ctx.getUnit(enemies[0]!.id)!;
          const m1 = ctx.getUnit(enemies[1]!.id)!;
          const m2 = ctx.getUnit(enemies[2]!.id)!;
          for (const u of ctx.world.units) {
            if (
              u.alive &&
              u.team !== hero.team &&
              u.id !== channeler.id &&
              u.id !== m1.id &&
              u.id !== m2.id
            ) {
              const other = ctx.getUnit(u.id);
              if (other) {
                other.alive = false;
                other.hp = 0;
              }
            }
          }

          hero.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 40 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 60, R: 0 };

          // 1) Boundary check: 53 zone ticks (= 51 real channel ticks, lands 1 tick AFTER completion) -> MUST NOT waste R
          channeler.name = '夜潮蚀塔使';
          channeler.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 300 };
          m1.alive = false;
          m1.hp = 0;
          m2.alive = false;
          m2.hp = 0;
          ctx.spawnZone({
            team: 'enemy',
            sourceId: channeler.id,
            pos: { x: channeler.pos.x, y: channeler.pos.y },
            radius: 75,
            remainingTicks: 53,
            totalTicks: 92,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });
          const lateCmds = decideCompanionCommands(ctx, hero);
          expect(lateCmds.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(false);

          // 2) Boundary check: 54 zone ticks (= 52 real channel ticks, lands 1 tick BEFORE completion) +
          //    GENUINELY tower-threatening 2-minion cluster (57px & 60px <= 80px from tower -> towerThreat === true,
          //    cluster center ~275px > 223px away from channeler): R MUST aim at channeler instead of getting pulled off-target!
          m1.alive = true;
          m1.hp = m1.maxHp;
          m2.alive = true;
          m2.hp = m2.maxHp;
          m1.pos = { x: liveTower.pos.x + 45, y: liveTower.pos.y - 35 };
          m2.pos = { x: liveTower.pos.x + 55, y: liveTower.pos.y - 25 };
          ctx.spawnZone({
            team: 'enemy',
            sourceId: channeler.id,
            pos: { x: channeler.pos.x, y: channeler.pos.y },
            radius: 75,
            remainingTicks: 54,
            totalTicks: 92,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });
          const earlyCmds = decideCompanionCommands(ctx, hero);
          const rCmd = earlyCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(rCmd).toBeDefined();
          if (rCmd && rCmd.type === 'cast_skill' && rCmd.targetPos) {
            expect(rCmd.targetPos.x).toBeCloseTo(channeler.pos.x, 1);
            expect(rCmd.targetPos.y).toBeCloseTo(channeler.pos.y, 1);
          }

          // 3) Positive cluster-cover case: move channeler to y - 160 so the 3-unit cluster center covers channeler + m1 + m2
          //    -> R takes cluster center (not raw channeler.pos) to hit all 3 AND interrupt channeler!
          channeler.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 160 };
          const coverCmds = decideCompanionCommands(ctx, hero);
          const coverR = coverCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(coverR).toBeDefined();
          if (coverR && coverR.type === 'cast_skill' && coverR.targetPos) {
            expect(
              Math.hypot(
                coverR.targetPos.x - channeler.pos.x,
                coverR.targetPos.y - channeler.pos.y,
              ),
            ).toBeLessThanOrEqual(210 + channeler.radius);
            expect(
              Math.hypot(coverR.targetPos.x - m1.pos.x, coverR.targetPos.y - m1.pos.y),
            ).toBeLessThanOrEqual(210 + m1.radius);
          }

          // 4) Multi-channeler deterministic tie-break: Spire-Hexer (`蚀塔咏唱`, higher ID m2) takes priority over Rift Caller (`唤潮裂隙`, lower ID channeler)
          m1.alive = false;
          m1.hp = 0;
          channeler.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 300 };
          m2.pos = { x: liveTower.pos.x + 120, y: liveTower.pos.y - 300 };
          for (const z of ctx.world.zones) {
            if (z.sourceId === channeler.id) {
              (z as { remainingTicks: number }).remainingTicks = 0;
            }
          }
          ctx.spawnZone({
            team: 'enemy',
            sourceId: channeler.id,
            pos: { x: channeler.pos.x, y: channeler.pos.y },
            radius: 75,
            remainingTicks: 65,
            totalTicks: 74,
            color: 0xff3b30,
            label: '唤潮裂隙',
            isDangerToPlayer: true,
          });
          ctx.spawnZone({
            team: 'enemy',
            sourceId: m2.id,
            pos: { x: m2.pos.x, y: m2.pos.y },
            radius: 75,
            remainingTicks: 65,
            totalTicks: 92,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });
          const tieCmds = decideCompanionCommands(ctx, hero);
          const tieR = tieCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(tieR).toBeDefined();
          if (tieR && tieR.type === 'cast_skill' && tieR.targetPos) {
            expect(tieR.targetPos.x).toBeCloseTo(m2.pos.x, 1);
            expect(tieR.targetPos.y).toBeCloseTo(m2.pos.y, 1);
          }

          checkedStarsparkR = true;
        },
      }),
    });
    ssWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedStarsparkR; i += 1) ssWorld.step();
    expect(checkedStarsparkR).toBe(true);
  });

  it('[BF-Sync P2] Lanternkeeper global emergency R always pairs with move across anchor/retreat/combat branches so SimWorld default companion AI never hijacks her for 1 tick', () => {
    const lkSys = createHeroSystem();
    let checkedBranches = false;
    let castTick = -1;
    let lkHeroId = -1;

    const lkWorld = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'lanternkeeper'],
      hooks: createCompanionHooks(lkSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedBranches || ctx.world.phase !== 'wave') return;
          const enemy = ctx.world.units.find(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          const allyTowers = ctx.world.units.filter(
            (u) => u.alive && u.team === hero.team && u.kind === 'tower',
          );
          const tower = allyTowers.reduce<UnitState | undefined>(
            (front, t) => (!front || t.pos.y < front.pos.y ? t : front),
            undefined,
          );
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (!enemy || !tower || !player) return;

          const liveEnemy = ctx.getUnit(enemy.id)!;
          lkHeroId = hero.id;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };

          // 1) Retreat branch (Lanternkeeper herself <35% HP & chased by nearby enemy):
          //    must emit retreat move + cast_skill(R) (prioritized over W/Q, max 1 cast_skill)
          hero.hp = Math.round(hero.maxHp * 0.25);
          hero.pos = { x: tower.pos.x, y: tower.pos.y };
          liveEnemy.pos = { x: tower.pos.x, y: tower.pos.y - 120 };
          player.hp = player.maxHp;
          const retreatCmds = decideCompanionCommands(ctx, hero);
          const retreatMove = retreatCmds.find((c) => c.type === 'move');
          const retreatSkills = retreatCmds.filter((c) => c.type === 'cast_skill');
          expect(retreatMove).toBeDefined();
          if (retreatMove && retreatMove.type === 'move') {
            expect(retreatMove.dir.y).toBeGreaterThan(0);
          }
          expect(retreatSkills).toHaveLength(1);
          expect(retreatSkills[0]).toMatchObject({ type: 'cast_skill', slot: 'R' });

          // 2) Combat branch (Lanternkeeper full HP with nearby enemy, player dying near enemy):
          //    must emit move + cast_skill(R) and max 1 cast_skill
          hero.hp = hero.maxHp;
          player.hp = Math.round(player.maxHp * 0.25);
          player.pos = { x: liveEnemy.pos.x, y: liveEnemy.pos.y + 80 };
          const combatCmds = decideCompanionCommands(ctx, hero);
          const combatSkills = combatCmds.filter((c) => c.type === 'cast_skill');
          expect(combatCmds.some((c) => c.type === 'move')).toBe(true);
          expect(combatSkills).toHaveLength(1);
          expect(combatSkills[0]).toMatchObject({ type: 'cast_skill', slot: 'R' });

          // 3) Anchor-hold branch (0 nearby enemies within 460px, player dying far north near enemy):
          //    must emit stationary anchor move + cast_skill(R) AND prevent SimWorld default AI from pulling her north
          hero.pos = { x: tower.pos.x, y: tower.pos.y - 90 };
          hero.vel = { x: 0, y: 0 };
          liveEnemy.pos = { x: tower.pos.x, y: tower.pos.y - 620 };
          player.pos = { x: liveEnemy.pos.x, y: liveEnemy.pos.y + 80 };
          player.hp = Math.round(player.maxHp * 0.25);

          const anchorCmds = decideCompanionCommands(ctx, hero);
          const anchorMove = anchorCmds.find((c) => c.type === 'move');
          const anchorSkills = anchorCmds.filter((c) => c.type === 'cast_skill');
          expect(anchorMove).toMatchObject({
            type: 'move',
            heroId: hero.id,
            dir: { x: 0, y: 0 },
          });
          expect(anchorSkills).toHaveLength(1);
          expect(anchorSkills[0]).toMatchObject({ type: 'cast_skill', slot: 'R' });

          castTick = ctx.world.tick;
          checkedBranches = true;
        },
      }),
    });

    lkWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedBranches; i += 1) {
      lkWorld.step();
    }
    expect(checkedBranches).toBe(true);
    expect(castTick).toBeGreaterThanOrEqual(0);

    // Inspect world immediately after the tick where Lanternkeeper cast global R at her anchor:
    // R must have fired (cooldown > 0) AND her velocity must remain 0 (no 1-tick hijack by default companion AI!)
    const viewAfterCast = lkWorld.getReadOnlyWorldView();
    const lkAfter = viewAfterCast.units.find((u) => u.id === lkHeroId);
    expect(lkAfter).toBeDefined();
    expect((lkAfter?.skillCooldownTicks?.R ?? 0)).toBeGreaterThan(0);
    expect(lkAfter?.vel.x).toBe(0);
    expect(lkAfter?.vel.y).toBe(0);
  });

  it('[BF-Sync 3-Lane Discipline] ignores dormant neutral beasts in vision/retreat, holds own lane against adjacent pushes, blocks Left<->Right chaining, and helps Mid when own lane is clear', () => {
    const sys = createHeroSystem();
    let checkedAll = false;

    const world = new SimWorld({
      seed: 20261128,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'tidebreaker'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(sys, {
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedAll || hero.heroId !== 'ironwall' || ctx.world.phase !== 'wave') return;
          const leftOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
          );
          const midOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
          );
          const rightOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
          );
          const leftEnemy = ctx.world.units.find(
            (u) =>
              u.alive &&
              u.team !== hero.team &&
              u.kind === 'minion' &&
              u.lane === 'left' &&
              u.pos.y >= 320,
          );
          const midEnemy = ctx.world.units.find(
            (u) =>
              u.alive &&
              u.team !== hero.team &&
              u.kind === 'minion' &&
              u.lane === 'mid' &&
              u.pos.y >= 320,
          );
          const rightEnemy = ctx.world.units.find(
            (u) =>
              u.alive &&
              u.team !== hero.team &&
              u.kind === 'minion' &&
              u.lane === 'right' &&
              u.pos.y >= 320,
          );
          if (!leftOuter || !midOuter || !rightOuter || !leftEnemy || !midEnemy || !rightEnemy) {
            return;
          }

          // Move all other enemies far north out of leash so each scenario is cleanly isolated
          for (const u of ctx.world.units) {
            if (u.alive && u.team !== hero.team) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.pos = { x: live.pos.x, y: 120 };
              }
            }
          }
          const liveLeft = ctx.getUnit(leftEnemy.id)!;
          const liveMid = ctx.getUnit(midEnemy.id)!;
          const liveRight = ctx.getUnit(rightEnemy.id)!;

          // 1a) Own-lane priority (unmasked geometry): hero is mid-rotation CLOSER to Mid enemy (159px > 70px)
          //     than to Left enemy (250px). Old code picked closer Mid enemy and abandoned Left tower;
          //     fixed code MUST reject Mid enemy and head west back to Left lane!
          hero.hp = hero.maxHp;
          hero.pos = { x: leftOuter.pos.x + 250, y: leftOuter.pos.y - 35 };
          liveLeft.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 20 };
          liveMid.pos = { x: midOuter.pos.x, y: midOuter.pos.y - 20 };
          expect(ctx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveLeft.id)).toBe(true);
          expect(ctx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveMid.id)).toBe(true);
          const ownLaneCmds = decideCompanionCommands(ctx, hero);
          expect(
            ownLaneCmds.some((c) => c.type === 'basic_attack' && c.targetId === liveMid.id),
          ).toBe(false);
          const ownLaneMove = ownLaneCmds.find((c) => c.type === 'move');
          expect(ownLaneMove).toBeDefined();
          if (ownLaneMove && ownLaneMove.type === 'move') {
            expect(ownLaneMove.dir.x).toBeLessThan(-0.5);
          }

          // 1b) Full-map own-lane recall: hero is helping near Mid (101px > 70px from Mid enemy) while Left enemy
          //     pushes past Left outer (~512px > 460px outside hero's vision). World-wide hasOwnLanePushThreat aborts Mid help!
          hero.pos = { x: midOuter.pos.x - 100, y: leftOuter.pos.y - 35 };
          liveLeft.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y + 380 }; // ~512px > 460px from hero
          expect(ctx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveLeft.id)).toBe(false);
          const recallCmds = decideCompanionCommands(ctx, hero);
          expect(recallCmds.some((c) => c.type === 'basic_attack')).toBe(false);
          const recallMove = recallCmds.find((c) => c.type === 'move');
          expect(recallMove).toBeDefined();
          if (recallMove && recallMove.type === 'move') {
            expect(recallMove.dir.x).toBeLessThan(-0.3);
          }

          // 1c) Spire-Hexer own-lane channel recall: hero at (580, 680) is 82.5px (>70px) from liveMid and 543px (>460px)
          //     from Left Spire-Hexer channeling at (192, 300) -> hasOwnLanePushThreat recalls Ironwall west to Left anchor!
          hero.pos = { x: midOuter.pos.x - 20, y: leftOuter.pos.y + 60 };
          liveLeft.pos = { x: leftOuter.pos.x, y: 300 };
          expect(ctx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveLeft.id)).toBe(false);
          expect(ctx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveMid.id)).toBe(true);
          ctx.spawnZone({
            team: 'enemy',
            sourceId: liveLeft.id,
            pos: { x: liveLeft.pos.x, y: liveLeft.pos.y },
            radius: 75,
            remainingTicks: 80,
            totalTicks: 92,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });
          const spireRecallCmds = decideCompanionCommands(ctx, hero);
          expect(spireRecallCmds.some((c) => c.type === 'basic_attack')).toBe(false);
          const spireRecallMove = spireRecallCmds.find((c) => c.type === 'move');
          expect(spireRecallMove).toBeDefined();
          if (spireRecallMove && spireRecallMove.type === 'move') {
            expect(spireRecallMove.dir.x).toBeLessThan(-0.3);
          }
          for (const z of ctx.world.zones) {
            if (z.sourceId === liveLeft.id) {
              (z as { remainingTicks: number }).remainingTicks = 0;
            }
          }

          // 2) Adjacent-lane help when own lane is clear: Left minion far north, Mid minion threatens Mid outer (~408px <= 460px of Left anchor)
          hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
          liveLeft.pos = { x: leftOuter.pos.x, y: 120 };
          liveMid.pos = { x: midOuter.pos.x, y: midOuter.pos.y - 20 };
          const helpMidCmds = decideCompanionCommands(ctx, hero);
          const helpMidMove = helpMidCmds.find((c) => c.type === 'move');
          expect(helpMidMove).toBeDefined();
          if (helpMidMove && helpMidMove.type === 'move') {
            expect(helpMidMove.dir.x).toBeGreaterThan(0.5);
          }

          // 3) Zero Left<->Right opposite-wing chaining & convex anchor leash:
          //    even when hero is at x=580 (428px < 460px from Right outer), Right minion is both opposite-wing AND >460px from Left anchor!
          liveMid.pos = { x: midOuter.pos.x, y: 120 };
          liveRight.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 20 };
          hero.pos = { x: 580, y: leftOuter.pos.y - 35 };
          expect(ctx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveRight.id)).toBe(true);
          const noCrossWingCmds = decideCompanionCommands(ctx, hero);
          const noCrossWingMove = noCrossWingCmds.find((c) => c.type === 'move');
          expect(noCrossWingCmds.some((c) => c.type === 'basic_attack')).toBe(false);
          expect(noCrossWingMove).toBeDefined();
          if (noCrossWingMove && noCrossWingMove.type === 'move') {
            expect(noCrossWingMove.dir.x).toBeLessThan(-0.5);
          }

          // 4) Dormant vs provoked neutral beast guard in getLivingHostilesInRadius:
          //    wrap ctx with an unfiltered getUnitsInRadius so SimWorld's own activeCompanionTickHeroId guard
          //    cannot mask companionAi's internal isDormantNeutralBeast defense-in-depth check!
          liveRight.pos = { x: rightOuter.pos.x, y: 120 };
          const directCtx: SimContext = {
            ...ctx,
            getUnitsInRadius: (pos, radius, team) =>
              ctx.world.units.filter(
                (u) =>
                  u.alive &&
                  (team === undefined || u.team === team) &&
                  Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius,
              ),
          };
          const origKind = liveLeft.kind;
          const origTeam = liveLeft.team;
          const origLane = liveLeft.lane;
          const origHp = liveLeft.hp;
          const origMaxHp = liveLeft.maxHp;
          const origVel = { ...liveLeft.vel };
          const origStatuses = [...liveLeft.statuses];
          try {
            liveLeft.kind = 'beast';
            liveLeft.team = 'neutral';
            liveLeft.lane = null;
            liveLeft.hp = liveLeft.maxHp;
            liveLeft.vel = { x: 0, y: 0 };
            liveLeft.statuses = [];
            liveLeft.pos = { x: leftOuter.pos.x + 180, y: leftOuter.pos.y + 150 }; // ~258px < 460px, y > minDefendY

            hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
            hero.hp = hero.maxHp;
            expect(directCtx.getUnitsInRadius(hero.pos, 460).some((u) => u.id === liveLeft.id)).toBe(true);
            const dormantCmds = decideCompanionCommands(directCtx, hero);
            expect(dormantCmds.some((c) => c.type === 'basic_attack')).toBe(false);
            expect(dormantCmds.find((c) => c.type === 'move')).toMatchObject({
              type: 'move',
              dir: { x: 0, y: 0 },
            });

            // Low-HP retreat: dormant beast 258px away (< 360px) MUST NOT trigger flee movement
            hero.hp = Math.round(hero.maxHp * 0.22);
            const dormantRetreatCmds = decideCompanionCommands(directCtx, hero);
            expect(dormantRetreatCmds.find((c) => c.type === 'move')).toMatchObject({
              type: 'move',
              dir: { x: 0, y: 0 },
            });

            // Provoked beast (hp < maxHp, lane = null) at 258px: full-HP companion CAN assist when own lane is clear
            hero.hp = hero.maxHp;
            liveLeft.hp = liveLeft.maxHp - 50;
            const provokedCmds = decideCompanionCommands(directCtx, hero);
            const provokedMove = provokedCmds.find((c) => c.type === 'move');
            expect(provokedMove).toBeDefined();
            if (provokedMove && provokedMove.type === 'move') {
              expect(provokedMove.dir.x).toBeGreaterThan(0.3);
            }
          } finally {
            liveLeft.kind = origKind;
            liveLeft.team = origTeam;
            liveLeft.lane = origLane;
            liveLeft.hp = origHp;
            liveLeft.maxHp = origMaxHp;
            liveLeft.vel = origVel;
            liveLeft.statuses = origStatuses;
            hero.hp = hero.maxHp;
          }

          checkedAll = true;
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checkedAll; i += 1) {
      world.step();
    }
    expect(checkedAll).toBe(true);
  });

  it('[Audit-4] aims Tidebreaker R along highest-value line corridor, stops Nightswallow W suicide on unsilenced bomber & E waste on idle Spire-Hexer, and gives Lanternkeeper OOC Q heal + full tower-threat W vision', () => {
    // 1) Tidebreaker R corridor scoring: boss/shield 240px north vs 2 normal melee creeps 130px east ->
    //    R MUST aim north through the boss/shield, NOT sideways east at the 2 melee creeps!
    let checkedTideR = false;
    const tbSys = createHeroSystem();
    const tbWorld = new SimWorld({
      seed: 9401,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'tidebreaker'],
      hooks: createCompanionHooks(tbSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedTideR || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (enemies.length < 3) return;
          const northShield = ctx.getUnit(enemies[0]!.id)!;
          const eastCreep1 = ctx.getUnit(enemies[1]!.id)!;
          const eastCreep2 = ctx.getUnit(enemies[2]!.id)!;
          for (const extra of enemies.slice(3)) {
            const live = ctx.getUnit(extra.id);
            if (live) {
              live.alive = false;
              live.hp = 0;
            }
          }
          hero.pos = { x: 600, y: 700 };
          hero.hp = Math.round(hero.maxHp * 0.6); // <= 72%
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 60, R: 0 };

          northShield.minionArchetype = 'shield';
          northShield.pos = { x: 600, y: 460 }; // 240px due north
          eastCreep1.minionArchetype = 'melee';
          eastCreep1.pos = { x: 730, y: 700 }; // 130px due east
          eastCreep2.minionArchetype = 'melee';
          eastCreep2.pos = { x: 750, y: 710 }; // 150px east (forms 2-creep cluster!)

          const cmds = decideCompanionCommands(ctx, hero);
          const rCmd = cmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(rCmd).toBeDefined();
          if (rCmd && rCmd.type === 'cast_skill' && rCmd.targetPos) {
            // Aim vector must point north toward northShield, NOT east toward eastCreep1/2!
            const dy = rCmd.targetPos.y - hero.pos.y;
            const dx = Math.abs(rCmd.targetPos.x - hero.pos.x);
            expect(dy).toBeLessThan(-150);
            expect(dx).toBeLessThan(40);
          }
          checkedTideR = true;
        },
      }),
    });
    tbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedTideR; i += 1) {
      tbWorld.step();
    }
    expect(checkedTideR).toBe(true);

    // 2) Nightswallow W MUST NOT blink onto unsilenced bomber (both healthy backline & <=55% reset paths),
    //    DOES blink onto silenced bomber, and E MUST NOT burn CD on non-channeling Spire-Hexer/Rift Caller!
    let checkedNightswallow = false;
    const nsSys = createHeroSystem();
    const nsWorld = new SimWorld({
      seed: 9402,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'nightswallow'],
      hooks: createCompanionHooks(nsSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedNightswallow || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (enemies.length < 1) return;
          const liveEnemy = ctx.getUnit(enemies[0]!.id)!;
          for (const extra of enemies.slice(1)) {
            const other = ctx.getUnit(extra.id);
            if (other) {
              other.alive = false;
              other.hp = 0;
            }
          }
          hero.pos = { x: 600, y: 700 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          // 2a) Unsilenced bomber at 220px (outside E 180px / E on CD) -> W MUST NOT suicide onto bomber (full or 40% HP)!
          liveEnemy.minionArchetype = 'bomber';
          liveEnemy.pos = { x: 600, y: 480 };
          liveEnemy.hp = liveEnemy.maxHp;
          hero.skillCooldownTicks = { Q: 60, W: 0, E: 120, R: 120 };
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W'),
          ).toBe(false);
          liveEnemy.hp = Math.round(liveEnemy.maxHp * 0.4);
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W'),
          ).toBe(false);

          // 2b) Once silenced -> W CAN safely engage bomber!
          ctx.applyStatus(liveEnemy.id, {
            kind: 'silence',
            sourceId: hero.id,
            remainingTicks: 90,
            magnitude: 1,
          });
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'W'),
          ).toBe(true);

          // 2c) Non-channeling Spire-Hexer (reuses healer archetype) within 150px -> E MUST NOT waste CD prematurely!
          liveEnemy.statuses = [];
          liveEnemy.minionArchetype = 'healer';
          liveEnemy.name = '夜潮蚀塔使';
          liveEnemy.hp = liveEnemy.maxHp;
          liveEnemy.pos = { x: 600, y: 560 };
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 0, R: 120 };
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'E'),
          ).toBe(false);

          checkedNightswallow = true;
        },
      }),
    });
    nsWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedNightswallow; i += 1) {
      nsWorld.step();
    }
    expect(checkedNightswallow).toBe(true);

    // 3) Lanternkeeper: heals 30%-HP ally with Q during prep/OOC (paired with move), AND shields a tower
    //    within W 400px range even when the attacking siege minion is 630px away (outside Lanternkeeper's 460px vision)!
    let checkedPrepHeal = false;
    let checkedDistantTowerShield = false;
    const lkSys = createHeroSystem();
    const lkWorld = new SimWorld({
      seed: 9403,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'lanternkeeper'],
      hooks: createCompanionHooks(lkSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (!player) return;
          if (ctx.world.phase === 'prep' && !checkedPrepHeal) {
            hero.pos = { x: 600, y: 1200 };
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: 0, W: 60, E: 60, R: 300 };
            player.pos = { x: 600, y: 1050 }; // 150px <= 380px Q range
            player.hp = Math.round(player.maxHp * 0.3);
            const prepCmds = decideCompanionCommands(ctx, hero);
            expect(prepCmds.some((c) => c.type === 'move')).toBe(true);
            expect(prepCmds.some((c) => c.type === 'cast_skill' && c.slot === 'Q')).toBe(true);
            checkedPrepHeal = true;
            return;
          }
          if (ctx.world.phase !== 'wave' || checkedDistantTowerShield) return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          const tower = ctx.world.units.find(
            (u) => u.alive && u.team === hero.team && u.kind === 'tower',
          );
          if (enemies.length < 1 || !tower) return;
          const siege = ctx.getUnit(enemies[0]!.id)!;
          for (const extra of enemies.slice(1)) {
            const other = ctx.getUnit(extra.id);
            if (other) {
              other.alive = false;
              other.hp = 0;
            }
          }
          // Lanternkeeper stands 350px south of tower (inside W 400px); siege minion attacks tower from 260px north
          // -> distance from Lanternkeeper to siege = 610px (> 460px vision!). Must STILL shield the tower with W!
          siege.minionArchetype = 'siege';
          siege.attackRange = 230;
          siege.pos = { x: tower.pos.x, y: tower.pos.y - 245 };
          hero.pos = { x: tower.pos.x, y: tower.pos.y + 350 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          player.hp = player.maxHp;
          player.pos = { x: tower.pos.x + 80, y: tower.pos.y + 350 };
          hero.skillCooldownTicks = { Q: 60, W: 0, E: 60, R: 300 };

          const waveCmds = decideCompanionCommands(ctx, hero);
          expect(waveCmds.some((c) => c.type === 'move')).toBe(true);
          const wCmd = waveCmds.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          expect(wCmd).toBeDefined();
          if (wCmd && wCmd.type === 'cast_skill') {
            expect(wCmd.targetId).toBe(tower.id);
          }
          checkedDistantTowerShield = true;
        },
      }),
    });
    lkWorld.step();
    expect(checkedPrepHeal).toBe(true);
    lkWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedDistantTowerShield; i += 1) {
      lkWorld.step();
    }
    expect(checkedDistantTowerShield).toBe(true);
  });

  it('[Slice2 P1-4] twin_altar holds outer towers against center raiders, dispatches single nearest idle wing to Altar, recalls on wing threat, and intercepts surging raiders before y=1260', () => {
    const sys = createHeroSystem();
    let checkedOuterHold = false;
    let checkedIdleAltarAssist = false;
    let checkedSurgeIntercept = false;
    let checkedWaveTailCenter = false;

    const world = new SimWorld({
      seed: 20261204,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave === 1) {
            // Clear Wave 1 instantly to reach Wave 2 where real Altar Raiders spawn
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
          if (ctx.world.wave !== 2 || hero.heroId !== 'ironwall') return;

          const leftHero = hero;
          const rightHeroSnapshot = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== leftHero.id,
          );
          const leftOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
          );
          const rightOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
          );
          const leftWall = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'wall',
          );
          const rightWall = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'wall',
          );
          const leftEnemySnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === 'left' && u.kind === 'minion',
          );
          const rightEnemySnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === 'right' && u.kind === 'minion',
          );
          const raiderSnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === null && u.kind !== 'beast',
          );
          if (
            !rightHeroSnapshot ||
            !leftOuter ||
            !rightOuter ||
            !leftWall ||
            !rightWall ||
            !leftEnemySnap ||
            !rightEnemySnap ||
            !raiderSnap
          ) {
            return;
          }

          const rightHero = ctx.getUnit(rightHeroSnapshot.id)!;
          const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
          const rightEnemy = ctx.getUnit(rightEnemySnap.id)!;
          const raider = ctx.getUnit(raiderSnap.id)!;
          const liveLeftOuter = ctx.getUnit(leftOuter.id)!;
          const liveRightOuter = ctx.getUnit(rightOuter.id)!;

          // Isolate only 1 left minion, 1 right minion, and 1 center raider
          for (const u of ctx.world.units) {
            if (
              u.alive &&
              u.team === 'enemy' &&
              u.id !== leftEnemy.id &&
              u.id !== rightEnemy.id &&
              u.id !== raider.id
            ) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }

          // ── 1a/1b. Fault A: Outer-tower phase — neither wing abandons outer tower for raider past y=570 ──
          if (!checkedOuterHold) {
            leftHero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
            rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };
            leftHero.hp = leftHero.maxHp;
            rightHero.hp = rightHero.maxHp;
            // Wing minions approaching outer towers, raider just past y=570 (within 460px vision of outer anchors!)
            leftEnemy.pos = { x: leftOuter.pos.x, y: 450 };
            rightEnemy.pos = { x: rightOuter.pos.x, y: 450 };
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 580 };
            raider.vel = { x: 0, y: 80 };

            const leftHoldCmds = decideCompanionCommands(ctx, leftHero);
            const rightHoldCmds = decideCompanionCommands(ctx, rightHero);
            const leftHoldMove = leftHoldCmds.find((c) => c.type === 'move');
            const rightHoldMove = rightHoldCmds.find((c) => c.type === 'move');
            expect(leftHoldMove).toBeDefined();
            expect(rightHoldMove).toBeDefined();
            if (leftHoldMove && leftHoldMove.type === 'move') {
              expect(leftHoldMove.dir.x).toBeLessThanOrEqual(0.1);
            }
            if (rightHoldMove && rightHoldMove.type === 'move') {
              expect(rightHoldMove.dir.x).toBeGreaterThanOrEqual(-0.1);
            }

            // Even with empty wings, raider just past y=570 (y=580) MUST NOT pull either wing off outer tower!
            leftEnemy.pos = { x: leftOuter.pos.x, y: 120 };
            rightEnemy.pos = { x: rightOuter.pos.x, y: 120 };
            const leftEmptyHoldMove = decideCompanionCommands(ctx, leftHero).find(
              (c) => c.type === 'move',
            );
            const rightEmptyHoldMove = decideCompanionCommands(ctx, rightHero).find(
              (c) => c.type === 'move',
            );
            expect(leftEmptyHoldMove).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
            expect(rightEmptyHoldMove).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
            checkedOuterHold = true;
          }

          // ── 1d. Fault B: Surging center raider at y=1020 intercepted early (not left idle until y=1260) ──
          if (!checkedSurgeIntercept) {
            leftHero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
            rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };
            leftEnemy.pos = { x: leftOuter.pos.x, y: 120 };
            rightEnemy.pos = { x: rightOuter.pos.x, y: 120 };
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 1020 };
            raider.vel = { x: 0, y: 80 };

            const leftSurgeMove = decideCompanionCommands(ctx, leftHero).find(
              (c) => c.type === 'move',
            );
            const rightSurgeMove = decideCompanionCommands(ctx, rightHero).find(
              (c) => c.type === 'move',
            );
            // Symmetric distance -> deterministic tie-break picks smaller ID (leftHero) to intercept while rightHero holds
            expect(leftSurgeMove).toBeDefined();
            expect(rightSurgeMove).toBeDefined();
            if (leftSurgeMove && leftSurgeMove.type === 'move') {
              expect(leftSurgeMove.dir.x).toBeGreaterThan(0.4);
              expect(leftSurgeMove.dir.y).toBeGreaterThan(0.4);
            }
            if (rightSurgeMove && rightSurgeMove.type === 'move') {
              expect(rightSurgeMove.dir).toEqual({ x: 0, y: 0 });
            }

            // Deep interior surge (y=1080 >= 1060): both non-threatened companions move to intercept before Beacon!
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 1080 };
            const rightDeepMove = decideCompanionCommands(ctx, rightHero).find(
              (c) => c.type === 'move',
            );
            expect(rightDeepMove).toBeDefined();
            if (rightDeepMove && rightDeepMove.type === 'move') {
              expect(rightDeepMove.dir.x).toBeLessThan(-0.3);
              expect(rightDeepMove.dir.y).toBeGreaterThan(0.3);
            }
            checkedSurgeIntercept = true;
          }

          // ── 1c. Fault B: Wall-tower 451px blind spot + single-wing Altar assist + immediate recall on wing threat ──
          if (!checkedIdleAltarAssist) {
            liveLeftOuter.alive = false;
            liveLeftOuter.hp = 0;
            liveRightOuter.alive = false;
            liveRightOuter.hp = 0;

            leftHero.pos = { x: leftWall.pos.x, y: leftWall.pos.y - 35 };
            rightHero.pos = { x: rightWall.pos.x, y: rightWall.pos.y - 35 };
            leftEnemy.pos = { x: leftWall.pos.x, y: 120 };
            rightEnemy.pos = { x: rightWall.pos.x, y: 120 };
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
            raider.vel = { x: 0, y: 0 };

            // Both wings strictly idle -> ONLY leftHero (smaller ID on symmetric distance) rotates to Altar; rightHero stays!
            const leftAltarCmds = decideCompanionCommands(ctx, leftHero);
            const rightAltarCmds = decideCompanionCommands(ctx, rightHero);
            const leftAltarMove = leftAltarCmds.find((c) => c.type === 'move');
            const rightAltarMove = rightAltarCmds.find((c) => c.type === 'move');
            expect(leftAltarMove).toBeDefined();
            expect(rightAltarMove).toBeDefined();
            if (leftAltarMove && leftAltarMove.type === 'move') {
              expect(leftAltarMove.dir.x).toBeGreaterThan(0.5);
            }
            if (rightAltarMove && rightAltarMove.type === 'move') {
              expect(rightAltarMove.dir).toEqual({ x: 0, y: 0 });
            }

            // Once leftHero enters attack range near Altar, it actually engages (attacks/casts) instead of walking blindly!
            leftHero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 50, y: TWIN_ALTAR_SPEC.pos.y };
            const engageCmds = decideCompanionCommands(ctx, leftHero);
            expect(engageCmds.some((c) => c.type === 'basic_attack' && c.targetId === raider.id)).toBe(
              true,
            );

            // Wing threat appears approaching left wall tower -> leftHero IMMEDIATELY recalls west, rightHero takes over Altar!
            leftEnemy.pos = { x: leftWall.pos.x, y: leftWall.pos.y - 260 };
            const leftRecallMove = decideCompanionCommands(ctx, leftHero).find(
              (c) => c.type === 'move',
            );
            const rightTakeoverMove = decideCompanionCommands(ctx, rightHero).find(
              (c) => c.type === 'move',
            );
            expect(leftRecallMove).toBeDefined();
            expect(rightTakeoverMove).toBeDefined();
            if (leftRecallMove && leftRecallMove.type === 'move') {
              expect(leftRecallMove.dir.x).toBeLessThan(-0.5);
            }
            if (rightTakeoverMove && rightTakeoverMove.type === 'move') {
              expect(rightTakeoverMove.dir.x).toBeLessThan(-0.5);
            }
            checkedIdleAltarAssist = true;
          }

          // ── 1e. Wave-tail stalled center raider cleanup when both wings are completely empty ──
          if (!checkedWaveTailCenter) {
            leftEnemy.alive = false;
            leftEnemy.hp = 0;
            rightEnemy.alive = false;
            rightEnemy.hp = 0;
            // Place rightHero (starspark, attackRange=275) within 220px of stalled Altar raider while leftHero is farther away
            leftHero.pos = { x: leftWall.pos.x, y: leftWall.pos.y - 35 };
            rightHero.pos = { x: TWIN_ALTAR_SPEC.pos.x + 220, y: 760 };
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 760 };
            raider.vel = { x: 0, y: 0 };

            // Right hero (starspark, ranged) engages stalled raider; left hero also sees stalled wave-tail cleanup when within 460px
            const rightTailCmds = decideCompanionCommands(ctx, rightHero);
            expect(rightTailCmds.some((c) => c.type === 'basic_attack' && c.targetId === raider.id)).toBe(
              true,
            );
            leftHero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 300, y: 760 };
            const leftTailCmds = decideCompanionCommands(ctx, leftHero);
            const leftTailMove = leftTailCmds.find((c) => c.type === 'move');
            expect(leftTailMove).toBeDefined();
            if (leftTailMove && leftTailMove.type === 'move') {
              expect(leftTailMove.dir.x).toBeGreaterThan(0.5);
            }
            checkedWaveTailCenter = true;
          }
        },
      }),
    });

    for (
      let i = 0;
      i < 25 * SIM_TICK_RATE &&
      !(checkedOuterHold && checkedSurgeIntercept && checkedIdleAltarAssist && checkedWaveTailCenter);
      i += 1
    ) {
      if (world.getReadOnlyWorldView().phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }

    expect(checkedOuterHold).toBe(true);
    expect(checkedSurgeIntercept).toBe(true);
    expect(checkedIdleAltarAssist).toBe(true);
    expect(checkedWaveTailCenter).toBe(true);

    // Multi-tick live SimWorld behavioral verification in twin_altar:
    // Idle companion actually walks over and damages a surging raider starting at y=1020 well before it reaches y=1260!
    const liveSys = createHeroSystem();
    let surgeSetupDone = false;
    let surgeRaiderId = -1;
    let leftCompanionId = -1;
    let rightCompanionId = -1;
    let raiderDamagedByCompanion = false;
    let raiderMaxYBeforeDamage = 0;

    const liveWorld = new SimWorld({
      seed: 20261214,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(liveSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (ctx.world.wave === 1) {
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
          if (ctx.world.wave !== 2 || hero.heroId !== 'ironwall') return;
          if (surgeSetupDone) {
            // Keep wings clear of later staggered W2 squads so this isolates center-raider interception
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy' && u.id !== surgeRaiderId) {
                const live = ctx.getUnit(u.id);
                if (live) {
                  live.alive = false;
                  live.hp = 0;
                }
              }
            }
            return;
          }
          const raiderSnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === null && u.kind !== 'beast',
          );
          const rightHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== hero.id,
          );
          const leftWall = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'wall',
          );
          const rightWall = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'wall',
          );
          if (!raiderSnap || !rightHeroSnap || !leftWall || !rightWall) return;
          // Hold player hero far north out of combat so ONLY companions can intercept the surging raider
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (player) {
            player.pos = { x: 600, y: 200 };
          }
          // Clear all wing enemies so both wings are strictly idle; keep only 1 slow surging raider at (600, 1020)
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.id !== raiderSnap.id) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const raider = ctx.getUnit(raiderSnap.id)!;
          const rightHero = ctx.getUnit(rightHeroSnap.id)!;
          raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 1020 };
          raider.maxHp = 2000;
          raider.hp = 2000;
          raider.moveSpeed = 60;
          hero.pos = { x: leftWall.pos.x, y: leftWall.pos.y - 35 };
          rightHero.pos = { x: rightWall.pos.x, y: rightWall.pos.y - 35 };
          surgeRaiderId = raider.id;
          leftCompanionId = hero.id;
          rightCompanionId = rightHero.id;
          surgeSetupDone = true;
        },
      }),
    });

    for (let i = 0; i < 40 * SIM_TICK_RATE && !raiderDamagedByCompanion; i += 1) {
      if (liveWorld.getReadOnlyWorldView().phase === 'prep') {
        liveWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      const events = liveWorld.step();
      if (surgeSetupDone) {
        const view = liveWorld.getReadOnlyWorldView();
        const r = view.units.find((u) => u.id === surgeRaiderId);
        if (r && r.pos.y > raiderMaxYBeforeDamage) {
          raiderMaxYBeforeDamage = r.pos.y;
        }
        if (
          events.some(
            (ev) =>
              ev.type === 'damage' &&
              ev.targetId === surgeRaiderId &&
              ev.amount > 0 &&
              (ev.sourceId === leftCompanionId || ev.sourceId === rightCompanionId),
          )
        ) {
          raiderDamagedByCompanion = true;
        }
      }
    }
    expect(surgeSetupDone).toBe(true);
    expect(raiderDamagedByCompanion).toBe(true);
    expect(raiderMaxYBeforeDamage).toBeLessThan(1260);
  });

  it('[Slice2 P2-2] computeRetreatDirection settles smoothly behind Beacon opposite approaching enemy with zero 48px-boundary 60Hz oscillation', () => {
    const sys = createHeroSystem();
    let started = false;
    let ticksObserved = 0;
    let pursuerId = -1;
    let lastNonZeroSignY = 0;
    let dirReversals = 0;
    let settledZeroTicks = 0;
    let finalPos: { x: number; y: number } | null = null;
    let noEnemyStopDir: { x: number; y: number } | null = null;

    const world = new SimWorld({
      seed: 20261205,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'starspark'],
      companionLanes: ['mid'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (ctx.world.phase !== 'wave') return;
          if (!started) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team);
            if (enemies.length < 1) return;
            const pursuer = ctx.getUnit(enemies[0]!.id)!;
            pursuerId = pursuer.id;
            for (const extra of enemies.slice(1)) {
              const live = ctx.getUnit(extra.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
            // Enemy approaching Beacon from north (160px north <= 340px); low-HP hero starts near Beacon 48px rim
            pursuer.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 160 };
            pursuer.maxHp = 50000;
            pursuer.hp = 50000;
            pursuer.moveSpeed = 0;
            pursuer.attackDamage = 0;
            hero.pos = { x: BEACON_POS.x, y: BEACON_POS.y + 40 };
            hero.hp = Math.round(hero.maxHp * 0.2);
            started = true;
          }

          if (started && ticksObserved < 90) {
            hero.hp = Math.round(hero.maxHp * 0.2);
            const pursuer = ctx.getUnit(pursuerId);
            if (pursuer) {
              pursuer.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 160 };
              pursuer.hp = pursuer.maxHp;
            }
            const cmds = decideCompanionCommands(ctx, hero);
            const moveCmd = cmds.find((c) => c.type === 'move');
            if (moveCmd && moveCmd.type === 'move') {
              if (moveCmd.dir.x === 0 && moveCmd.dir.y === 0) {
                settledZeroTicks += 1;
              } else if (Math.abs(moveCmd.dir.y) > 0.05) {
                const sign = moveCmd.dir.y > 0 ? 1 : -1;
                if (lastNonZeroSignY !== 0 && sign !== lastNonZeroSignY) {
                  dirReversals += 1;
                }
                lastNonZeroSignY = sign;
              }
            }
            ticksObserved += 1;
            if (ticksObserved === 90) {
              finalPos = { x: hero.pos.x, y: hero.pos.y };
              // Also verify no-near-enemy inside BEACON_SAFE_STOP_RADIUS stops cleanly
              if (pursuer) {
                pursuer.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 350 };
              }
              hero.pos = { x: BEACON_POS.x, y: BEACON_POS.y + 20 };
              const calmMove = decideCompanionCommands(ctx, hero).find((c) => c.type === 'move');
              if (calmMove && calmMove.type === 'move') {
                noEnemyStopDir = { ...calmMove.dir };
              }
            }
          }
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && ticksObserved < 90; i += 1) {
      world.step();
    }

    expect(started).toBe(true);
    expect(ticksObserved).toBe(90);
    expect(dirReversals).toBe(0);
    expect(settledZeroTicks).toBeGreaterThan(30);
    expect(finalPos).not.toBeNull();
    // Settled on the far (south) side of Beacon within 12px of safePoint (600, 1668)
    expect(finalPos!.y).toBeGreaterThan(BEACON_POS.y + 20);
    expect(dist(finalPos!, { x: BEACON_POS.x, y: BEACON_POS.y + 48 })).toBeLessThanOrEqual(12.5);
    expect(noEnemyStopDir).toEqual({ x: 0, y: 0 });
  });

  it('[Slice2 P2-3] findBestClusterCenter clamps centroid to castRange and chooses better real coverage between clamped centroid and anchor', () => {
    const sys = createHeroSystem();
    let checkedClusterClamp = false;

    const world = new SimWorld({
      seed: 20261206,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'starspark'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedClusterClamp || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (enemies.length < 4) return;
          for (const extra of enemies.slice(4)) {
            const live = ctx.getUnit(extra.id);
            if (live) {
              live.alive = false;
              live.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          const e2 = ctx.getUnit(enemies[2]!.id)!;
          const e3 = ctx.getUnit(enemies[3]!.id)!;

          // Isolate Starspark W (castRange = 380, clusterRadius = 160, requires count >= 4 with no tower threat)
          hero.pos = { x: 600, y: 1000 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 300, W: 0, E: 300, R: 300 };

          // 3a) Out-of-range centroid clamping:
          //     e0 at dist 370 (<= 380), e1/e2/e3 at dist 450 (within 160px of e0) -> raw centroid at dist 430 (> 380)!
          e0.pos = { x: 600, y: 630 };
          e1.pos = { x: 600, y: 550 };
          e2.pos = { x: 600, y: 550 };
          e3.pos = { x: 600, y: 550 };
          const clampCmds = decideCompanionCommands(ctx, hero);
          const clampW = clampCmds.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          expect(clampW).toBeDefined();
          if (clampW && clampW.type === 'cast_skill' && clampW.targetPos) {
            expect(dist(hero.pos, clampW.targetPos)).toBeLessThanOrEqual(380 + 1e-6);
            // Clamped targetPos (600, 620) genuinely covers all 4 enemies within 160px
            for (const e of [e0, e1, e2, e3]) {
              expect(dist(clampW.targetPos, e.pos)).toBeLessThanOrEqual(160 + 1e-6);
            }
          }

          // 3b) Real coverage recount prefers anchor over shifted centroid when centroid drops a target:
          //     e0 at (600, 700) covers e1 (600, 855, d=155) + e2/e3 (600, 545, d=155) => 4 hits at anchor,
          //     whereas centroid (600, 661.25) is 193.75px > 160px from e1 (only 3 hits)!
          e0.pos = { x: 600, y: 700 };
          e1.pos = { x: 600, y: 855 };
          e2.pos = { x: 600, y: 545 };
          e3.pos = { x: 600, y: 545 };
          const recountCmds = decideCompanionCommands(ctx, hero);
          const recountW = recountCmds.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          expect(recountW).toBeDefined();
          if (recountW && recountW.type === 'cast_skill' && recountW.targetPos) {
            expect(dist(hero.pos, recountW.targetPos)).toBeLessThanOrEqual(380 + 1e-6);
            const realHits = [e0, e1, e2, e3].filter(
              (e) => dist(recountW.targetPos!, e.pos) <= 160 + 1e-6,
            ).length;
            expect(realHits).toBe(4);
          }

          checkedClusterClamp = true;
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedClusterClamp; i += 1) {
      world.step();
    }
    expect(checkedClusterClamp).toBe(true);
  });

  it('[Slice2 P2-4] scans Tidebreaker R across 460..580px with leash/beast guards, aligns Duskbell E/R with +enemy.radius, and preserves Ironwall E/R center-to-center redline', () => {
    // 4a. Tidebreaker R long-range 460..580px shielded Boss & 3-enemy column + dormant beast guard + live R hit
    let checkedTidebreakerLongR = false;
    let longRangeBossId = -1;
    const tbSys = createHeroSystem();
    const tbWorld = new SimWorld({
      seed: 20261207,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'tidebreaker'],
      hooks: createCompanionHooks(tbSys, {
        companionStartLevel: 12,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedTidebreakerLongR || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (enemies.length < 3) return;
          for (const extra of enemies.slice(3)) {
            const live = ctx.getUnit(extra.id);
            if (live) {
              live.alive = false;
              live.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          const e2 = ctx.getUnit(enemies[2]!.id)!;

          hero.pos = { x: 600, y: 1100 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 60, R: 0 };

          // 1) Dormant neutral beast with shield at 500px -> MUST NOT cast R or wake beast!
          e1.alive = false;
          e1.hp = 0;
          e2.alive = false;
          e2.hp = 0;
          e0.kind = 'beast';
          e0.team = 'neutral';
          e0.lane = null;
          e0.maxHp = 10000;
          e0.hp = 10000;
          e0.vel = { x: 0, y: 0 };
          e0.statuses = [];
          e0.shield = 800;
          e0.pos = { x: 600, y: 600 }; // 500px north
          const directCtx: SimContext = {
            ...ctx,
            getUnitsInRadius: (pos, radius, team) =>
              ctx.world.units.filter(
                (u) =>
                  u.alive &&
                  (team === undefined || u.team === team) &&
                  Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius,
              ),
          };
          expect(
            decideCompanionCommands(directCtx, hero).some(
              (c) => c.type === 'cast_skill' && c.slot === 'R',
            ),
          ).toBe(false);

          // 2) 3 regular minions lined up at 500px, 540px, 580px (0 enemies <= 460px) at 65% HP -> MUST cast R!
          e0.kind = 'minion';
          e0.team = 'enemy';
          e0.lane = 'mid';
          e0.minionArchetype = 'melee';
          e0.shield = 0;
          e0.pos = { x: 600, y: 600 }; // 500px
          e1.alive = true;
          e1.hp = e1.maxHp;
          e1.minionArchetype = 'melee';
          e1.pos = { x: 600, y: 560 }; // 540px
          e2.alive = true;
          e2.hp = e2.maxHp;
          e2.minionArchetype = 'melee';
          e2.pos = { x: 600, y: 520 }; // 580px
          hero.hp = Math.round(hero.maxHp * 0.65);
          const colCmds = decideCompanionCommands(ctx, hero);
          expect(colCmds.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);

          // 3) Solo shielded Boss at 520px (outside 460px vision, inside 580px R scan) at full HP ->
          //    MUST cast R AND live tick shreds the Boss's shield & deals damage!
          e1.alive = false;
          e1.hp = 0;
          e2.alive = false;
          e2.hp = 0;
          e0.kind = 'boss';
          e0.minionArchetype = undefined;
          e0.maxHp = 10000;
          e0.hp = 10000;
          e0.shield = 1200;
          e0.pos = { x: 600, y: 580 }; // 520px north of hero (600, 1100)
          hero.hp = hero.maxHp;
          longRangeBossId = e0.id;
          const bossCmds = decideCompanionCommands(ctx, hero);
          expect(bossCmds.some((c) => c.type === 'move')).toBe(true);
          const bossR = bossCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(bossR).toBeDefined();

          checkedTidebreakerLongR = true;
        },
      }),
    });
    tbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedTidebreakerLongR; i += 1) tbWorld.step();
    expect(checkedTidebreakerLongR).toBe(true);
    const bossAfterLongR = tbWorld
      .getReadOnlyWorldView()
      .units.find((u) => u.id === longRangeBossId);
    expect(bossAfterLongR).toBeDefined();
    expect(bossAfterLongR!.shield).toBeLessThan(1200);
    expect(bossAfterLongR!.hp).toBeLessThan(10000);

    // 4a-crosslane: Tidebreaker in 3-lane MUST NOT cast long-range R across into mid lane when own lane has push threat
    let checkedTidebreakerLeash = false;
    const tb3Sys = createHeroSystem();
    const tb3World = new SimWorld({
      seed: 20261208,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'tidebreaker'],
      companionLanes: ['left'],
      hooks: createCompanionHooks(tb3Sys, {
        companionStartLevel: 12,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedTidebreakerLeash || ctx.world.phase !== 'wave') return;
          const leftOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
          );
          const leftEnemySnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === 'left' && u.kind === 'minion',
          );
          const midEnemySnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === 'mid' && u.kind === 'minion',
          );
          if (!leftOuter || !leftEnemySnap || !midEnemySnap) return;
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.id !== leftEnemySnap.id && u.id !== midEnemySnap.id) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
          const midBoss = ctx.getUnit(midEnemySnap.id)!;
          hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 60, R: 0 };
          // Own-lane threat at left outer tower, shielded Boss in mid at 490px
          leftEnemy.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y + 40 };
          midBoss.kind = 'boss';
          midBoss.minionArchetype = undefined;
          midBoss.shield = 1500;
          midBoss.pos = { x: 600, y: leftOuter.pos.y + 240 }; // ~490px SE in mid lane
          const cmds = decideCompanionCommands(ctx, hero);
          expect(cmds.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(false);
          checkedTidebreakerLeash = true;
        },
      }),
    });
    tb3World.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedTidebreakerLeash; i += 1) tb3World.step();
    expect(checkedTidebreakerLeash).toBe(true);

    // 4b. Duskbell E/R +enemy.radius (edge range clamping & tower-threat coverage) + real SimWorld hit verification
    let checkedDuskbellEdge = false;
    let duskbellEdgeCastVerified = false;
    let edgeHexerId = -1;
    const dbSys = createHeroSystem();
    const dbWorld = new SimWorld({
      seed: 20261209,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'duskbell'],
      hooks: createCompanionHooks(dbSys, {
        companionStartLevel: 12,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedDuskbellEdge || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          const tower = ctx.world.units.find(
            (u) => u.alive && u.team === hero.team && u.kind === 'tower',
          );
          if (enemies.length < 3 || !tower) return;
          for (const extra of enemies.slice(3)) {
            const live = ctx.getUnit(extra.id);
            if (live) {
              live.alive = false;
              live.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          const e2 = ctx.getUnit(enemies[2]!.id)!;
          const liveTower = ctx.getUnit(tower.id)!;

          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          // 1) E towerThreatCovered with +enemy.radius:
          //    Hero at (600, 1420) so e1 at (600, 1048) is 372px (> E range 360) and only e0 at (600, 1210) is anchor;
          //    dist(e0, e1) = 162px (> 150, <= 150 + 20 = 170), e1 at tower (600, 1140) is 92px <= reach!
          e2.alive = false;
          e2.hp = 0;
          hero.pos = { x: liveTower.pos.x, y: liveTower.pos.y + 280 }; // (600, 1420) -> dist(hero,e1)=372 > 360, dist(hero,e0)=210 <= 360
          e0.pos = { x: liveTower.pos.x, y: liveTower.pos.y + 70 }; // (600, 1210)
          e0.attackRange = 40;
          e0.radius = 14;
          e1.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 92 }; // (600, 1048) -> dist to e0 = 162, dist to tower = 92
          e1.attackRange = 100;
          e1.radius = 20;
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 0, R: 300 };
          const eTowerCmds = decideCompanionCommands(ctx, hero);
          expect(eTowerCmds.some((c) => c.type === 'cast_skill' && c.slot === 'E')).toBe(true);

          // 2) R threateningCluster with +enemy.radius (count=2, < 4):
          //    Hero at (600, 1440), e0 & e2 at (600, 1290) (d=150 <= 380), tower-threatening e1 (radius=20) at (600, 1048)
          //    -> dist(hero, e1) = 392 > 380 (cannot be R anchor), dist((600,1290), (600,1048)) = 242 (> 230, <= 230 + 20 = 250)!
          e2.alive = true;
          e2.hp = e2.maxHp;
          e2.attackRange = 40;
          hero.pos = { x: liveTower.pos.x, y: liveTower.pos.y + 300 }; // (600, 1440)
          e0.pos = { x: liveTower.pos.x, y: liveTower.pos.y + 150 }; // (600, 1290)
          e2.pos = { x: liveTower.pos.x, y: liveTower.pos.y + 150 }; // (600, 1290)
          e1.pos = { x: liveTower.pos.x, y: liveTower.pos.y - 92 }; // (600, 1048) -> dist to cluster = 242
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 300, R: 0 };
          const rTowerCmds = decideCompanionCommands(ctx, hero);
          expect(rTowerCmds.some((c) => c.type === 'cast_skill' && c.slot === 'R')).toBe(true);

          // 3) R majorInR edge range: Boss (radius=34) at 430px (> 380, <= 380 + 230 + 34) -> casts R clamped to 380!
          e0.alive = false;
          e0.hp = 0;
          e2.alive = false;
          e2.hp = 0;
          e1.kind = 'boss';
          e1.minionArchetype = undefined;
          e1.radius = 34;
          e1.maxHp = 10000;
          e1.hp = 10000;
          hero.pos = { x: 600, y: 1200 };
          e1.pos = { x: 600, y: 770 }; // 430px north (> DUSKBELL_R_RANGE = 380)
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 300, R: 0 };
          const rBossCmds = decideCompanionCommands(ctx, hero);
          const rBossCast = rBossCmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          expect(rBossCast).toBeDefined();
          if (rBossCast && rBossCast.type === 'cast_skill' && rBossCast.targetPos) {
            expect(dist(hero.pos, rBossCast.targetPos)).toBeLessThanOrEqual(DUSKBELL_R_RANGE + 1e-6);
          }

          // 4) E priorityInterrupt edge range: Channeling Spire-Hexer (radius=18) at 420px (> 360, <= 360 + 150 + 18) ->
          //    casts E clamped to 360 AND live step actually silences the Spire-Hexer!
          e1.kind = 'minion';
          e1.minionArchetype = 'healer';
          e1.name = '夜潮蚀塔使';
          e1.radius = 18;
          e1.maxHp = 5000;
          e1.hp = 5000;
          e1.statuses = [];
          e1.pos = { x: 600, y: 780 }; // 420px north of hero (600, 1200)
          edgeHexerId = e1.id;
          ctx.spawnZone({
            team: 'enemy',
            sourceId: e1.id,
            pos: { ...e1.pos },
            radius: 75,
            remainingTicks: 90,
            totalTicks: 90,
            color: 0xff3b30,
            label: '蚀塔咏唱',
            isDangerToPlayer: true,
          });
          hero.skillCooldownTicks = { Q: 60, W: 60, E: 0, R: 300 };
          const eHexCmds = decideCompanionCommands(ctx, hero);
          const eHexCast = eHexCmds.find((c) => c.type === 'cast_skill' && c.slot === 'E');
          expect(eHexCast).toBeDefined();
          if (eHexCast && eHexCast.type === 'cast_skill' && eHexCast.targetPos) {
            expect(dist(hero.pos, eHexCast.targetPos)).toBeLessThanOrEqual(DUSKBELL_E_RANGE + 1e-6);
          }
          checkedDuskbellEdge = true;
        },
      }),
    });
    dbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedDuskbellEdge; i += 1) {
      dbWorld.step();
    }
    expect(checkedDuskbellEdge).toBe(true);
    // Verify the live Duskbell E cast on that tick actually applied silence to the 420px Spire-Hexer!
    const hexAfter = dbWorld.getReadOnlyWorldView().units.find((u) => u.id === edgeHexerId);
    duskbellEdgeCastVerified = Boolean(
      hexAfter?.statuses.some((s) => s.kind === 'silence' && s.remainingTicks > 0),
    );
    expect(duskbellEdgeCastVerified).toBe(true);

    // 4c. Ironwall E/R redline: MUST remain strictly center-to-center (no +enemy.radius!)
    let checkedIronwallRedline = false;
    const iwSys = createHeroSystem();
    const iwWorld = new SimWorld({
      seed: 20261210,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: createCompanionHooks(iwSys, {
        companionStartLevel: 12,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checkedIronwallRedline || ctx.world.phase !== 'wave') return;
          const enemy = ctx.world.units.find(
            (u) => u.alive && u.team !== hero.team && u.kind === 'minion',
          );
          if (!enemy) return;
          for (const u of ctx.world.units) {
            if (u.alive && u.team !== hero.team && u.id !== enemy.id) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const boss = ctx.getUnit(enemy.id)!;
          boss.kind = 'boss';
          boss.minionArchetype = undefined;
          boss.radius = 36;
          hero.pos = { x: 600, y: 1000 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          // Boss center at 228px (> IRONWALL_E_RADIUS=220, <= 220 + 36) -> MUST NOT cast E!
          boss.pos = { x: 600, y: 772 };
          hero.skillCooldownTicks = { Q: 300, W: 300, E: 0, R: 300 };
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'E'),
          ).toBe(false);

          // Boss center at 292px (> IRONWALL_R_RADIUS=280, <= 280 + 36) -> MUST NOT cast R!
          boss.pos = { x: 600, y: 708 };
          hero.skillCooldownTicks = { Q: 300, W: 300, E: 300, R: 0 };
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R'),
          ).toBe(false);

          checkedIronwallRedline = true;
        },
      }),
    });
    iwWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && !checkedIronwallRedline; i += 1) iwWorld.step();
    expect(checkedIronwallRedline).toBe(true);
  });

  it('[Slice2 P1-4 Beast Safety] twin_altar companions never provoke dormant Wave 6 Woodland Night Beasts when assisting Altar or clearing wave-tail raiders', () => {
    let checkedNorthBlocked = false;
    let checkedDetourMultiTick = false;
    let setupDetour = false;
    let leftCompanionId = -1;
    let altarRaiderId = -1;
    let westBeastId = -1;
    let minDistToBeast = Infinity;
    let companionReachedAltarZone = false;

    const sys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261206,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'tidebreaker'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...sys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 6) {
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
          if (!hero.isPlayer || ctx.world.phase !== 'wave' || ctx.world.wave !== 6) {
            return sys.hooks.onHeroTick?.(ctx, hero);
          }

          const beastSnap = ctx.world.units.find((u) => u.alive && u.kind === 'beast');
          const raiderSnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane == null && u.kind !== 'beast',
          );
          const leftHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.assignedLane === 'left',
          );
          const rightHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.assignedLane === 'right',
          );
          if (!beastSnap || !raiderSnap || !leftHeroSnap || !rightHeroSnap) {
            return sys.hooks.onHeroTick?.(ctx, hero);
          }

          const leftHero = ctx.getUnit(leftHeroSnap.id)!;
          const rightHero = ctx.getUnit(rightHeroSnap.id)!;
          const raider = ctx.getUnit(raiderSnap.id)!;
          const isWestBeast = beastSnap.pos.x < 600;
          const nearHero = isWestBeast ? leftHero : rightHero;
          const farHero = isWestBeast ? rightHero : leftHero;

          // Hold player south near beacon so only companions can interact with raiders/beasts
          hero.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 40 };

          // Clear all wing minions & extra raiders so both wings are strictly idle
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.kind !== 'beast' && u.id !== raider.id) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }

          if (!checkedNorthBlocked) {
            // 1) Stalled center raider north of Altar (y=480) MUST NOT pull outer-tower companions across beast lair (390/810, 500)
            leftHero.pos = { x: 166, y: 565 };
            rightHero.pos = { x: 1034, y: 565 };
            raider.pos = { x: 600, y: 480 };
            raider.vel = { x: 0, y: 0 };
            const leftNorthCmds = decideCompanionCommands(ctx, leftHero);
            const rightNorthCmds = decideCompanionCommands(ctx, rightHero);
            expect(leftNorthCmds.find((c) => c.type === 'move')).toEqual({
              type: 'move',
              heroId: leftHero.id,
              dir: { x: 0, y: 0 },
            });
            expect(rightNorthCmds.find((c) => c.type === 'move')).toEqual({
              type: 'move',
              heroId: rightHero.id,
              dir: { x: 0, y: 0 },
            });

            // 2) Raider at y=640 (< TWIN_ALTAR_MIN_ASSIST_Y=720) MUST NOT pull outer-tower companion on a line <100px from beast
            raider.pos = { x: isWestBeast ? 644 : 556, y: 640 };
            raider.vel = { x: 0, y: 80 };
            expect(decideCompanionCommands(ctx, nearHero).find((c) => c.type === 'move')).toEqual({
              type: 'move',
              heroId: nearHero.id,
              dir: { x: 0, y: 0 },
            });

            checkedNorthBlocked = true;
            return sys.hooks.onHeroTick?.(ctx, hero);
          }

          if (!setupDetour) {
            // 3) Worst-case geometry: companion starts at (220/980, 480) (straight segment to (600, 720) passes 87px <= 100px from beast lair (390/810, 500)!)
            nearHero.pos = { x: isWestBeast ? 220 : 980, y: 480 };
            farHero.pos = { x: isWestBeast ? 1050 : 150, y: 1200 }; // farther from Altar so nearHero is sole responder
            raider.pos = { x: 600, y: 720 };
            raider.vel = { x: 0, y: 0 };
            raider.maxHp = 4000;
            raider.hp = 4000;
            raider.moveSpeed = 0;
            leftCompanionId = nearHero.id;
            altarRaiderId = raider.id;
            westBeastId = beastSnap.id;
            setupDetour = true;
          }
          return sys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let i = 0; i < 200 * SIM_TICK_RATE && !checkedDetourMultiTick; i += 1) {
      const pre = world.getReadOnlyWorldView();
      if (pre.phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
      if (setupDetour) {
        const post = world.getReadOnlyWorldView();
        const lh = post.units.find((u) => u.id === leftCompanionId);
        const beast = post.units.find((u) => u.id === westBeastId);
        const raider = post.units.find((u) => u.id === altarRaiderId);
        if (lh && beast) {
          const d = dist(lh.pos, beast.pos);
          if (d < minDistToBeast) minDistToBeast = d;
          expect(beast.hp).toBe(beast.maxHp);
          expect(beast.vel.x === 0 && beast.vel.y === 0).toBe(true);
        }
        if (lh && raider && dist(lh.pos, raider.pos) <= 120 && raider.hp < raider.maxHp) {
          companionReachedAltarZone = true;
          checkedDetourMultiTick = true;
        }
      }
    }

    expect(checkedNorthBlocked).toBe(true);
    expect(checkedDetourMultiTick).toBe(true);
    expect(companionReachedAltarZone).toBe(true);
    expect(minDistToBeast).toBeGreaterThan(105);

    // 4) Return path from Altar south-east (550, 720) to northern wing target (180, 360) around west_grove (390, 500)
    //    must smoothly wrap via circle tangent without deadlocking at (390, 650) or provoking the dormant beast!
    let checkedNorthReturn = false;
    let returnSetup = false;
    let returnHeroId = -1;
    let returnTargetPos = { x: 180, y: 360 };
    let returnBeastId = -1;
    let minReturnBeastDist = Infinity;
    let zeroMoveTicks = 0;

    const returnSys = createHeroSystem();
    const returnWorld = new SimWorld({
      seed: 20261206,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'tidebreaker'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...returnSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 6) {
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
          if (!hero.isPlayer || ctx.world.phase !== 'wave' || ctx.world.wave !== 6) {
            return returnSys.hooks.onHeroTick?.(ctx, hero);
          }

          const beastSnap = ctx.world.units.find((u) => u.alive && u.kind === 'beast');
          const leftHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.assignedLane === 'left',
          );
          const rightHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.assignedLane === 'right',
          );
          if (!beastSnap || !leftHeroSnap || !rightHeroSnap) {
            return returnSys.hooks.onHeroTick?.(ctx, hero);
          }
          const isWestBeast = beastSnap.pos.x < 600;
          const returnLane = isWestBeast ? 'left' : 'right';
          const wingEnemySnap = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.lane === returnLane,
          );
          if (!wingEnemySnap) {
            return returnSys.hooks.onHeroTick?.(ctx, hero);
          }

          hero.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 40 };
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.kind !== 'beast' && u.id !== wingEnemySnap.id) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }

          if (!returnSetup) {
            const retHero = ctx.getUnit((isWestBeast ? leftHeroSnap : rightHeroSnap).id)!;
            const wingEnemy = ctx.getUnit(wingEnemySnap.id)!;
            returnTargetPos = { x: isWestBeast ? 180 : 1020, y: 360 };
            wingEnemy.pos = { ...returnTargetPos };
            wingEnemy.vel = { x: 0, y: 0 };
            wingEnemy.maxHp = 4000;
            wingEnemy.hp = 4000;
            wingEnemy.moveSpeed = 0;

            // Direct deadlock probe at exact old waypoint (390/810, 650) -> northern target (180/1020, 360):
            // must return a non-zero tangent unit vector instead of { x: 0, y: 0 }!
            retHero.pos = { x: beastSnap.pos.x, y: beastSnap.pos.y + 150 };
            const waypointCmd = decideCompanionCommands(ctx, retHero).find((c) => c.type === 'move');
            expect(waypointCmd).toBeDefined();
            if (waypointCmd && waypointCmd.type === 'move') {
              expect(Math.hypot(waypointCmd.dir.x, waypointCmd.dir.y)).toBeGreaterThan(0.99);
            }

            // Full multi-tick walk from (550/650, 720) -> northern stalled wing enemy (180/1020, 360)
            retHero.pos = { x: isWestBeast ? 550 : 650, y: 720 };
            returnHeroId = retHero.id;
            returnBeastId = beastSnap.id;
            returnSetup = true;
          }
          return returnSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let i = 0; i < 200 * SIM_TICK_RATE && !checkedNorthReturn; i += 1) {
      const pre = returnWorld.getReadOnlyWorldView();
      if (pre.phase === 'prep') {
        returnWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      returnWorld.step();
      if (returnSetup) {
        const post = returnWorld.getReadOnlyWorldView();
        const rh = post.units.find((u) => u.id === returnHeroId);
        const beast = post.units.find((u) => u.id === returnBeastId);
        if (rh && beast) {
          const d = dist(rh.pos, beast.pos);
          if (d < minReturnBeastDist) minReturnBeastDist = d;
          expect(beast.hp).toBe(beast.maxHp);
          expect(beast.vel.x === 0 && beast.vel.y === 0).toBe(true);
          if (Math.hypot(rh.vel.x, rh.vel.y) < 1e-3 && dist(rh.pos, returnTargetPos) > 120) {
            zeroMoveTicks += 1;
          }
          // Arrived safely back on the wing anchor/north wing without getting stuck near beast
          if (dist(rh.pos, { x: returnTargetPos.x, y: 565 }) <= 60 || dist(rh.pos, returnTargetPos) <= 120) {
            checkedNorthReturn = true;
          }
        }
      }
    }

    expect(checkedNorthReturn).toBe(true);
    expect(zeroMoveTicks).toBeLessThan(10);
    expect(minReturnBeastDist).toBeGreaterThan(105);
  });
});
