import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type EntityId,
  type HeroModuleHooks,
  type SimAltarView,
  type SimCommand,
  type SimContext,
  type SimEvent,
  type UnitState,
} from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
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
          // With E on CD and unsilenced bomber at 55% HP -> MUST NOT suicide R-dive; once silenced by E -> R executes priority bomber
          hero.skillCooldownTicks.E = 120;
          liveEnemy.hp = Math.round(liveEnemy.maxHp * 0.55);
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R'),
          ).toBe(false);
          liveEnemy.statuses.push({
            id: 'e_silence_bomber',
            kind: 'silence',
            sourceId: hero.id,
            remainingTicks: 96,
            magnitude: 1,
          });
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

          // Boss center at 292px (<= IRONWALL_R_RADIUS=300 SSOT) -> MUST cast R!
          boss.pos = { x: 600, y: 708 };
          hero.skillCooldownTicks = { Q: 300, W: 300, E: 300, R: 0 };
          expect(
            decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R'),
          ).toBe(true);

          // Boss center at 312px (> IRONWALL_R_RADIUS=300, <= 300 + 36) -> MUST NOT cast R (strict center-to-center)!
          boss.pos = { x: 600, y: 688 };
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

  it('[Altar Signal 1] twin_altar stops non-surging Altar assist when altar.owner === "ally" or !altar.active, keeps y>=960 surge intercept & wave-tail cleanup, and honors world.altar.pos over fallback', () => {
    const withAltar = (ctx: SimContext, altar: SimAltarView | undefined): SimContext => ({
      ...ctx,
      world: {
        ...ctx.world,
        altar,
      },
    });

    const sys = createHeroSystem();
    let checkedAll = false;

    const world = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(sys, {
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
          if (checkedAll || ctx.world.wave !== 2 || hero.heroId !== 'ironwall') return;

          const leftHero = hero;
          const rightHeroSnap = ctx.world.units.find(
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
          const raiderSnaps = ctx.world.units.filter(
            (u) => u.alive && u.team === 'enemy' && u.lane === null && u.kind !== 'beast',
          );
          if (
            !rightHeroSnap ||
            !leftOuter ||
            !rightOuter ||
            !leftWall ||
            !rightWall ||
            !leftEnemySnap ||
            !rightEnemySnap ||
            raiderSnaps.length < 2
          ) {
            return;
          }

          const rightHero = ctx.getUnit(rightHeroSnap.id)!;
          const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
          const rightEnemy = ctx.getUnit(rightEnemySnap.id)!;
          const raider1 = ctx.getUnit(raiderSnaps[0]!.id)!;
          const raider2 = ctx.getUnit(raiderSnaps[1]!.id)!;
          const liveLeftOuter = ctx.getUnit(leftOuter.id)!;
          const liveRightOuter = ctx.getUnit(rightOuter.id)!;

          // Isolate leftEnemy, rightEnemy, raider1 (keep raider2 disabled until altar.pos check)
          for (const u of ctx.world.units) {
            if (
              u.alive &&
              u.team === 'enemy' &&
              u.id !== leftEnemy.id &&
              u.id !== rightEnemy.id &&
              u.id !== raider1.id
            ) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }

          leftHero.hp = leftHero.maxHp;
          rightHero.hp = rightHero.maxHp;
          // Wings strictly idle (enemies far north at y=120), non-surging raider at y=800
          leftEnemy.pos = { x: leftOuter.pos.x, y: 120 };
          rightEnemy.pos = { x: rightOuter.pos.x, y: 120 };
          raider1.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 800 };
          raider1.vel = { x: 0, y: 0 };

          const allyOwnedAltar: SimAltarView = {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: 100,
            owner: 'ally',
            contested: false,
          };
          const inactiveAltar: SimAltarView = {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: false,
            control: 0,
            owner: 'neutral',
            contested: false,
          };

          // 1a) Outer-tower anchor (>460px from raider): both wings stay at anchor under owner==='ally' and !active
          leftHero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
          rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };
          for (const altarState of [allyOwnedAltar, inactiveAltar]) {
            const c = withAltar(ctx, altarState);
            expect(decideCompanionCommands(c, leftHero).find((cmd) => cmd.type === 'move')).toMatchObject({
              type: 'move',
              dir: { x: 0, y: 0 },
            });
            expect(decideCompanionCommands(c, rightHero).find((cmd) => cmd.type === 'move')).toMatchObject({
              type: 'move',
              dir: { x: 0, y: 0 },
            });
          }

          // 1b) Wall-tower anchor (dist to (600,800) ≈ 459px <= 460px vision!): still hold anchor (matchesThreeLaneLeash rejects!)
          liveLeftOuter.alive = false;
          liveLeftOuter.hp = 0;
          liveRightOuter.alive = false;
          liveRightOuter.hp = 0;
          leftHero.pos = { x: leftWall.pos.x, y: leftWall.pos.y - 35 };
          rightHero.pos = { x: rightWall.pos.x, y: rightWall.pos.y - 35 };
          for (const altarState of [allyOwnedAltar, inactiveAltar]) {
            const c = withAltar(ctx, altarState);
            const lCmds = decideCompanionCommands(c, leftHero);
            const rCmds = decideCompanionCommands(c, rightHero);
            expect(lCmds.some((cmd) => cmd.type === 'basic_attack')).toBe(false);
            expect(rCmds.some((cmd) => cmd.type === 'basic_attack')).toBe(false);
            expect(lCmds.find((cmd) => cmd.type === 'move')).toMatchObject({
              type: 'move',
              dir: { x: 0, y: 0 },
            });
            expect(rCmds.find((cmd) => cmd.type === 'move')).toMatchObject({
              type: 'move',
              dir: { x: 0, y: 0 },
            });
          }

          // 1c) Surging raider (y=960 >= TWIN_ALTAR_SURGE_INTERCEPT_Y) MUST STILL be intercepted even if owner==='ally' or !active!
          raider1.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 960 };
          raider1.vel = { x: 0, y: 80 };
          for (const altarState of [allyOwnedAltar, inactiveAltar]) {
            const c = withAltar(ctx, altarState);
            const lSurgeMove = decideCompanionCommands(c, leftHero).find((cmd) => cmd.type === 'move');
            const rSurgeMove = decideCompanionCommands(c, rightHero).find((cmd) => cmd.type === 'move');
            expect(lSurgeMove).toBeDefined();
            if (lSurgeMove && lSurgeMove.type === 'move') {
              expect(lSurgeMove.dir.x).toBeGreaterThan(0.5);
            }
            expect(rSurgeMove).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
          }

          // 1d) Wave-tail stalledCenterRaiders cleanup MUST STILL work when both wings are 100% empty even if owner==='ally'!
          leftEnemy.alive = false;
          leftEnemy.hp = 0;
          rightEnemy.alive = false;
          rightEnemy.hp = 0;
          raider1.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 800 };
          raider1.vel = { x: 0, y: 0 };
          leftHero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 300, y: 800 };
          const tailMove = decideCompanionCommands(withAltar(ctx, allyOwnedAltar), leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(tailMove).toBeDefined();
          if (tailMove && tailMove.type === 'move') {
            expect(tailMove.dir.x).toBeGreaterThan(0.5);
          }

          // 1e) world.altar.pos takes priority over TWIN_ALTAR_SPEC.pos for same-y primaryAltarRaider tie-break,
          //     and world.altar === undefined cleanly falls back to TWIN_ALTAR_SPEC.pos
          raider2.alive = true;
          raider2.hp = raider2.maxHp;
          // raider1 has smaller id at x=520; raider2 has larger id at x=680; both at y=820
          raider1.pos = { x: 520, y: 820 };
          raider2.pos = { x: 680, y: 820 };
          raider2.vel = { x: 0, y: 0 };
          // Place leftHero south at (600, 1300) (>460px from both raiders so branch 4a aims directly at primaryAltarRaider)
          // and rightHero even farther at (1020, 1500) so leftHero is sole responder
          leftHero.pos = { x: 600, y: 1300 };
          rightHero.pos = { x: 1020, y: 1500 };

          const shiftedEastAltar: SimAltarView = {
            pos: { x: 680, y: 820 },
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: 0,
            owner: 'neutral',
            contested: false,
          };
          const eastMove = decideCompanionCommands(withAltar(ctx, shiftedEastAltar), leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(eastMove).toBeDefined();
          if (eastMove && eastMove.type === 'move') {
            // Picks raider2 (680, 820) because it is 0px from world.altar.pos -> dir.x > 0
            expect(eastMove.dir.x).toBeGreaterThan(0.1);
          }

          const fallbackMove = decideCompanionCommands(withAltar(ctx, undefined), leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(fallbackMove).toBeDefined();
          if (fallbackMove && fallbackMove.type === 'move') {
            // Equidistant (80px) from fallback TWIN_ALTAR_SPEC.pos (600, 820) -> tie-break picks smaller ID raider1 (520, 820) -> dir.x < 0
            expect(fallbackMove.dir.x).toBeLessThan(-0.1);
          }

          checkedAll = true;
        },
      }),
    });

    for (let i = 0; i < 25 * SIM_TICK_RATE && !checkedAll; i += 1) {
      if (world.getReadOnlyWorldView().phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }
    expect(checkedAll).toBe(true);
  });

  it('[Altar Signal 2] twin_altar urgent rescue (control <= -25) dispatches single nearest non-threatened wing past strict-idle gate, engages safely inside 70px, recalls immediately on wing threat, and holds wing at control = -10', () => {
    const withAltar = (ctx: SimContext, altar: SimAltarView | undefined): SimContext => ({
      ...ctx,
      world: {
        ...ctx.world,
        altar,
      },
    });

    const sys = createHeroSystem();
    let checkedUrgentRules = false;

    const world = new SimWorld({
      seed: 20261222,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(sys, {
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
          if (checkedUrgentRules || ctx.world.wave !== 2 || hero.heroId !== 'ironwall') return;

          const leftHero = hero;
          const rightHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== leftHero.id,
          );
          const leftOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
          );
          const rightOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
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
            !rightHeroSnap ||
            !leftOuter ||
            !rightOuter ||
            !leftEnemySnap ||
            !rightEnemySnap ||
            !raiderSnap
          ) {
            return;
          }

          const rightHero = ctx.getUnit(rightHeroSnap.id)!;
          const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
          const rightEnemy = ctx.getUnit(rightEnemySnap.id)!;
          const raider = ctx.getUnit(raiderSnap.id)!;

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

          leftHero.hp = leftHero.maxHp;
          rightHero.hp = rightHero.maxHp;
          leftHero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
          rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };

          // Distant wing minions: 250px north of outer towers (<= 360px -> !isOwnWingStrictlyIdle,
          // yet y=350 < minDefendY=570 -> !hasOwnLanePushThreat!)
          leftEnemy.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 250 };
          leftEnemy.vel = { x: 0, y: 80 };
          rightEnemy.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 250 };
          rightEnemy.vel = { x: 0, y: 80 };
          raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
          raider.vel = { x: 0, y: 0 };

          // 2a) Control = -10 and -24.9 (above -25 urgent threshold): BOTH companions must stay strictly on their wings!
          for (const nonUrgentControl of [-10, -24.9]) {
            const nonUrgentCtx = withAltar(ctx, {
              pos: TWIN_ALTAR_SPEC.pos,
              radius: TWIN_ALTAR_SPEC.radius,
              active: true,
              control: nonUrgentControl,
              owner: 'neutral',
              contested: false,
            });
            expect(
              decideCompanionCommands(nonUrgentCtx, leftHero).find((cmd) => cmd.type === 'move'),
            ).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
            expect(
              decideCompanionCommands(nonUrgentCtx, rightHero).find((cmd) => cmd.type === 'move'),
            ).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
          }

          // 2b) Control = -25 (exact urgent threshold): ONLY single designated responder (leftHero on tie-break)
          //     rotates to rescue Altar while rightHero holds its wing!
          const urgentCtx = withAltar(ctx, {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: -25,
            owner: 'neutral',
            contested: false,
          });
          const leftUrgentMove = decideCompanionCommands(urgentCtx, leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          const rightUrgentMove = decideCompanionCommands(urgentCtx, rightHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(leftUrgentMove).toBeDefined();
          if (leftUrgentMove && leftUrgentMove.type === 'move') {
            expect(leftUrgentMove.dir.x).toBeGreaterThan(0.4);
            expect(leftUrgentMove.dir.y).toBeGreaterThan(0.2);
          }
          expect(rightUrgentMove).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });

          // 2b-stalled) Even if the lone distant wing minion happens to be stalled (vel.y = 0) at y=350,
          //             urgent Altar rescue still dispatches leftHero to Altar instead of stalling north!
          leftEnemy.vel = { x: 0, y: 0 };
          const leftStalledUrgentMove = decideCompanionCommands(urgentCtx, leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(leftStalledUrgentMove).toBeDefined();
          if (leftStalledUrgentMove && leftStalledUrgentMove.type === 'move') {
            expect(leftStalledUrgentMove.dir.x).toBeGreaterThan(0.4);
          }
          leftEnemy.vel = { x: 0, y: 80 };

          // 2c) Nearest responder wins: move rightHero closer to Altar -> ONLY rightHero rescues, leftHero holds!
          rightHero.pos = { x: rightOuter.pos.x - 60, y: rightOuter.pos.y + 40 };
          const leftHoldMove = decideCompanionCommands(urgentCtx, leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          const rightNearestMove = decideCompanionCommands(urgentCtx, rightHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(leftHoldMove).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
          expect(rightNearestMove).toBeDefined();
          if (rightNearestMove && rightNearestMove.type === 'move') {
            expect(rightNearestMove.dir.x).toBeLessThan(-0.4);
          }
          rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };

          // 2d) Inside Altar during urgent rescue (including contested=true & <=70px self-defense range):
          //     matchesThreeLaneLeash and 70px guard MUST NOT block engagement!
          const contestedUrgentCtx = withAltar(ctx, {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: -40,
            owner: 'neutral',
            contested: true,
          });
          leftHero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 160, y: TWIN_ALTAR_SPEC.pos.y };
          const approachMove = decideCompanionCommands(contestedUrgentCtx, leftHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(approachMove).toBeDefined();
          if (approachMove && approachMove.type === 'move') {
            expect(approachMove.dir.x).toBeGreaterThan(0.5);
          }

          leftHero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 50, y: TWIN_ALTAR_SPEC.pos.y }; // 50px <= 70px
          const engageCmds = decideCompanionCommands(contestedUrgentCtx, leftHero);
          expect(
            engageCmds.some((cmd) => cmd.type === 'basic_attack' && cmd.targetId === raider.id),
          ).toBe(true);

          // 2e) Own-lane push threat appears (leftEnemy crosses minDefendY=570 -> y=580):
          //     leftHero MUST IMMEDIATELY disengage from 50px raider and recall west; rightHero takes over!
          leftEnemy.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 20 }; // y=580 >= 570
          const recallCmds = decideCompanionCommands(contestedUrgentCtx, leftHero);
          expect(
            recallCmds.some((cmd) => cmd.type === 'basic_attack' && cmd.targetId === raider.id),
          ).toBe(false);
          const recallMove = recallCmds.find((cmd) => cmd.type === 'move');
          expect(recallMove).toBeDefined();
          if (recallMove && recallMove.type === 'move') {
            expect(recallMove.dir.x).toBeLessThan(-0.5);
          }
          const takeoverMove = decideCompanionCommands(contestedUrgentCtx, rightHero).find(
            (cmd) => cmd.type === 'move',
          );
          expect(takeoverMove).toBeDefined();
          if (takeoverMove && takeoverMove.type === 'move') {
            expect(takeoverMove.dir.x).toBeLessThan(-0.4);
          }

          // 2f) Once owner === 'enemy' (control = -100, no longer neutral), urgent rescue MUST NOT bypass strict-idle gate!
          leftEnemy.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 250 };
          leftHero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
          const enemyOwnedCtx = withAltar(ctx, {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: -100,
            owner: 'enemy',
            contested: false,
          });
          expect(
            decideCompanionCommands(enemyOwnedCtx, leftHero).find((cmd) => cmd.type === 'move'),
          ).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });
          expect(
            decideCompanionCommands(enemyOwnedCtx, rightHero).find((cmd) => cmd.type === 'move'),
          ).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });

          checkedUrgentRules = true;
        },
      }),
    });

    for (let i = 0; i < 25 * SIM_TICK_RATE && !checkedUrgentRules; i += 1) {
      if (world.getReadOnlyWorldView().phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }
    expect(checkedUrgentRules).toBe(true);

    // Live multi-tick SimWorld verification: real Altar Raiders drain control past -25 while distant wing minions
    // keep !isOwnWingStrictlyIdle & !hasOwnLanePushThreat -> companions hold wings above -25, then single responder
    // rotates into Altar once control <= -25 and damages the Raider before enemy capture!
    const liveSys = createHeroSystem();
    let liveSetup = false;
    let leftId = -1;
    let rightId = -1;
    let liveRaiderId = -1;
    let liveLeftEnemyId = -1;
    let liveRightEnemyId = -1;
    let sawHeldBeforeUrgent = false;
    let sawUrgentRescueDamage = false;
    let rightStayedOnWing = true;

    const liveWorld = new SimWorld({
      seed: 20261223,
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

          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (player) {
            player.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 40 };
          }

          if (!liveSetup) {
            const rightHeroSnap = ctx.world.units.find(
              (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== hero.id,
            );
            const leftOuter = ctx.world.units.find(
              (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
            );
            const rightOuter = ctx.world.units.find(
              (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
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
              !rightHeroSnap ||
              !leftOuter ||
              !rightOuter ||
              !leftEnemySnap ||
              !rightEnemySnap ||
              !raiderSnap
            ) {
              return;
            }
            const rightHero = ctx.getUnit(rightHeroSnap.id)!;
            const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
            const rightEnemy = ctx.getUnit(rightEnemySnap.id)!;
            const raider = ctx.getUnit(raiderSnap.id)!;
            hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
            rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
            raider.maxHp = 2500;
            raider.hp = 2500;
            leftId = hero.id;
            rightId = rightHero.id;
            liveRaiderId = raider.id;
            liveLeftEnemyId = leftEnemy.id;
            liveRightEnemyId = rightEnemy.id;
            liveSetup = true;
          }

          // Keep exactly 1 distant wing minion per wing pinned 250px north of outer tower (vel.y=80)
          // and 1 live raider inside the Altar draining control naturally
          for (const u of ctx.world.units) {
            if (
              u.alive &&
              u.team === 'enemy' &&
              u.id !== liveRaiderId &&
              u.id !== liveLeftEnemyId &&
              u.id !== liveRightEnemyId
            ) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const le = ctx.getUnit(liveLeftEnemyId);
          const re = ctx.getUnit(liveRightEnemyId);
          if (le) {
            le.pos = { x: 170, y: 350 };
            le.vel = { x: 0, y: 80 };
            le.hp = le.maxHp;
          }
          if (re) {
            re.pos = { x: 1030, y: 350 };
            re.vel = { x: 0, y: 80 };
            re.hp = re.maxHp;
          }
        },
      }),
    });

    for (let i = 0; i < 40 * SIM_TICK_RATE && !sawUrgentRescueDamage; i += 1) {
      if (liveWorld.getReadOnlyWorldView().phase === 'prep') {
        liveWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      const events = liveWorld.step();
      if (liveSetup) {
        const view = liveWorld.getReadOnlyWorldView();
        const altar = view.altar;
        const lh = view.units.find((u) => u.id === leftId);
        const rh = view.units.find((u) => u.id === rightId);
        if (altar && lh && rh) {
          if (altar.control <= -10 && altar.control > -25) {
            // Still above -25 -> BOTH companions hold near their wing anchors!
            expect(lh.pos.x).toBeLessThan(210);
            expect(rh.pos.x).toBeGreaterThan(990);
            sawHeldBeforeUrgent = true;
          }
          if (rh.pos.x < 960) {
            rightStayedOnWing = false;
          }
          if (
            altar.control <= -25 &&
            events.some(
              (ev) =>
                ev.type === 'damage' &&
                ev.sourceId === leftId &&
                ev.targetId === liveRaiderId &&
                ev.amount > 0,
            )
          ) {
            expect(altar.owner).toBe('neutral');
            sawUrgentRescueDamage = true;
          }
        }
      }
    }

    expect(liveSetup).toBe(true);
    expect(sawHeldBeforeUrgent).toBe(true);
    expect(sawUrgentRescueDamage).toBe(true);
    expect(rightStayedOnWing).toBe(true);
  });

  it('[Altar Signal 3] three_lane omits world.altar (undefined) and preserves bit-identical deterministic world digest & replay stream', () => {
    const totalTicks = 15 * SIM_TICK_RATE;
    const runThreeLane = () => {
      const heroSystem = createHeroSystem();
      let hookTicksChecked = 0;
      const world = new SimWorld({
        seed: 20261201,
        mode: 'standard_three_lane',
        mapId: 'three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
        hooks: {
          ...heroSystem.hooks,
          onHeroTick(ctx, hero) {
            expect(ctx.world.altar).toBeUndefined();
            hookTicksChecked += 1;
            return heroSystem.hooks.onHeroTick?.(ctx, hero);
          },
        },
      });
      expect(world.getReadOnlyWorldView().altar).toBeUndefined();
      expect(world.getWorldView().altar).toBeUndefined();

      world.enqueueCommand({ type: 'start_wave_early' });
      const events: SimEvent[] = [];
      for (let i = 0; i < totalTicks; i += 1) {
        events.push(...world.step());
      }
      const finalView = world.getReadOnlyWorldView();
      expect(finalView.altar).toBeUndefined();
      return {
        digest: computeWorldDigest(finalView),
        events,
        replayLog: world.getReplayLog(),
        hookTicksChecked,
      };
    };

    const runA = runThreeLane();
    const runB = runThreeLane();
    expect(runA.hookTicksChecked).toBeGreaterThan(0);
    expect(runA.digest).toBe(runB.digest);
    expect(runA.events).toEqual(runB.events);

    const replayHeroSystem = createHeroSystem();
    const replayed = runReplay(runA.replayLog, totalTicks, replayHeroSystem.hooks);
    expect(replayed.world.getReadOnlyWorldView().altar).toBeUndefined();
    expect(computeWorldDigest(replayed.world.getReadOnlyWorldView())).toBe(runA.digest);
  });

  it('[Altar Signal 4] twin_altar broken-wing Beacon protection, owner-flip <=70px clean disengage, and Wave 6 beast-safe urgent rescue + mid-transit recall', () => {
    const withAltar = (ctx: SimContext, altar: SimAltarView | undefined): SimContext => ({
      ...ctx,
      world: {
        ...ctx.world,
        altar,
      },
    });

    // 4a) Broken-wing Beacon priority & healthy-wing takeover + <=70px disengage on owner==='ally' / !active
    const sys = createHeroSystem();
    let checkedEdgeCases = false;
    const world = new SimWorld({
      seed: 20261224,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(sys, {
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
          if (checkedEdgeCases || ctx.world.wave !== 2 || hero.heroId !== 'ironwall') return;

          const leftHero = hero;
          const rightHeroSnap = ctx.world.units.find(
            (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== leftHero.id,
          );
          const leftTowers = ctx.world.units.filter(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'left',
          );
          const rightOuter = ctx.world.units.find(
            (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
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
            !rightHeroSnap ||
            leftTowers.length < 3 ||
            !rightOuter ||
            !leftEnemySnap ||
            !rightEnemySnap ||
            !raiderSnap
          ) {
            return;
          }

          const rightHero = ctx.getUnit(rightHeroSnap.id)!;
          const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
          const rightEnemy = ctx.getUnit(rightEnemySnap.id)!;
          const raider = ctx.getUnit(raiderSnap.id)!;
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

          leftHero.hp = leftHero.maxHp;
          rightHero.hp = rightHero.maxHp;

          // Case 1: Strictly-idle wing hero standing <=70px from a non-surging y=800 raider when
          // altar.owner flips to 'ally' (or !altar.active) MUST disengage & return west (not stay glued at 50px!)
          leftEnemy.pos = { x: 170, y: 120 };
          rightEnemy.pos = { x: rightOuter.pos.x, y: 120 };
          raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 800 };
          raider.vel = { x: 0, y: 80 };
          leftHero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 50, y: 800 }; // 50px <= 70px
          rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };

          const allyOwned: SimAltarView = {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: 100,
            owner: 'ally',
            contested: false,
          };
          const inactive: SimAltarView = {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: false,
            control: 0,
            owner: 'neutral',
            contested: false,
          };
          for (const altarState of [allyOwned, inactive]) {
            const cmds = decideCompanionCommands(withAltar(ctx, altarState), leftHero);
            expect(cmds.some((c) => c.type === 'basic_attack' && c.targetId === raider.id)).toBe(false);
            const mv = cmds.find((c) => c.type === 'move');
            expect(mv).toBeDefined();
            if (mv && mv.type === 'move') {
              expect(mv.dir.x).toBeLessThan(-0.5);
            }
          }

          // Case 2: Broken-wing (all 3 left towers destroyed) Beacon protection outranks urgent Altar rescue
          for (const t of leftTowers) {
            const liveT = ctx.getUnit(t.id);
            if (liveT) {
              liveT.alive = false;
              liveT.hp = 0;
            }
          }
          const urgentAltar: SimAltarView = {
            pos: TWIN_ALTAR_SPEC.pos,
            radius: TWIN_ALTAR_SPEC.radius,
            active: true,
            control: -30,
            owner: 'neutral',
            contested: false,
          };
          const urgentCtx = withAltar(ctx, urgentAltar);
          raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
          raider.vel = { x: 0, y: 0 };

          // 2A: leftHero at Beacon defense anchor (~501, 1536); left-lane enemy marching toward exposed Beacon at (200, 1180)
          // (>460px from leftHero, >360px from Beacon, >= beaconPos.y - 460 = 1160); right wing under push threat.
          // leftHero MUST hold Beacon anchor instead of abandoning Beacon to run north to Altar!
          leftHero.pos = { x: 501, y: 1536 };
          rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };
          leftEnemy.pos = { x: 200, y: 1180 };
          leftEnemy.vel = { x: 0, y: 80 };
          rightEnemy.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 10 }; // push threat on right
          const brokenHoldMove = decideCompanionCommands(urgentCtx, leftHero).find(
            (c) => c.type === 'move',
          );
          expect(brokenHoldMove).toMatchObject({ type: 'move', dir: { x: 0, y: 0 } });

          // 2B: leftHero (broken wing) is closer to Altar at (480, 1100) while fighting left-lane enemy at (340, 1400)
          // (340px from Beacon); right wing has distant non-threatening minion at y=350 (!rightIdle, !rightThreatened).
          // rightHero MUST recognize left wing is threatened and step up to rescue the Altar!
          leftHero.pos = { x: 480, y: 1100 };
          leftEnemy.pos = { x: 340, y: 1400 };
          rightEnemy.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 250 };
          rightEnemy.vel = { x: 0, y: 80 };
          const rightTakeoverMove = decideCompanionCommands(urgentCtx, rightHero).find(
            (c) => c.type === 'move',
          );
          expect(rightTakeoverMove).toBeDefined();
          if (rightTakeoverMove && rightTakeoverMove.type === 'move') {
            expect(rightTakeoverMove.dir.x).toBeLessThan(-0.4);
          }

          checkedEdgeCases = true;
        },
      }),
    });

    for (let i = 0; i < 25 * SIM_TICK_RATE && !checkedEdgeCases; i += 1) {
      if (world.getReadOnlyWorldView().phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }
    expect(checkedEdgeCases).toBe(true);

    // 4b) Live multi-tick Wave 6 simultaneous Dormant Beast + Urgent Rescue (control <= -25) + Mid-Transit Wing Threat Recall
    const w6Sys = createHeroSystem();
    let w6Setup = false;
    let w6TriggeredRecall = false;
    let w6ReturnedToWing = false;
    let w6IsWestBeast = true;
    let w6HeroId = -1;
    let w6BeastId = -1;
    let w6RaiderId = -1;
    let w6WingEnemyId = -1;
    let w6FarEnemyId = -1;
    let w6AnchorX = 170;
    let w6MinBeastDist = Infinity;
    let w6ZeroMoveTicks = 0;

    const w6World = new SimWorld({
      seed: 20261206,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'tidebreaker'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...w6Sys.hooks,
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
            return w6Sys.hooks.onHeroTick?.(ctx, hero);
          }
          // Keep player far south at Beacon so only companions interact with Altar/beasts
          hero.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 40 };

          if (!w6Setup) {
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
              return w6Sys.hooks.onHeroTick?.(ctx, hero);
            }
            w6IsWestBeast = beastSnap.pos.x < 600;
            const nearLane = w6IsWestBeast ? 'left' : 'right';
            const farLane = w6IsWestBeast ? 'right' : 'left';
            const nearEnemySnap = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === nearLane && u.kind === 'minion',
            );
            const farEnemySnap = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === farLane && u.kind === 'minion',
            );
            if (!nearEnemySnap || !farEnemySnap) {
              return w6Sys.hooks.onHeroTick?.(ctx, hero);
            }
            const nearHero = ctx.getUnit((w6IsWestBeast ? leftHeroSnap : rightHeroSnap).id)!;
            const farHero = ctx.getUnit((w6IsWestBeast ? rightHeroSnap : leftHeroSnap).id)!;
            const nearEnemy = ctx.getUnit(nearEnemySnap.id)!;
            const farEnemy = ctx.getUnit(farEnemySnap.id)!;
            const raider = ctx.getUnit(raiderSnap.id)!;
            w6AnchorX = w6IsWestBeast ? 170 : 1030;
            // Start nearHero north-west/north-east of the beast so direct line to Altar (600, 820) cuts <=100px from beast!
            nearHero.pos = { x: w6IsWestBeast ? 220 : 980, y: 470 };
            nearHero.hp = nearHero.maxHp;
            farHero.pos = { x: w6IsWestBeast ? 1050 : 150, y: 1200 };
            farHero.hp = farHero.maxHp;
            nearEnemy.maxHp = 50000;
            nearEnemy.hp = 50000;
            farEnemy.maxHp = 50000;
            farEnemy.hp = 50000;
            raider.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
            raider.vel = { x: 0, y: 0 };
            raider.maxHp = 5000;
            raider.hp = 5000;
            raider.moveSpeed = 0;

            w6HeroId = nearHero.id;
            w6BeastId = beastSnap.id;
            w6RaiderId = raider.id;
            w6WingEnemyId = nearEnemySnap.id;
            w6FarEnemyId = farEnemySnap.id;
            w6Setup = true;
          }

          // Isolate only our raider + 1 distant minion per wing (!strictlyIdle, !pushThreat) until mid-transit recall
          for (const u of ctx.world.units) {
            if (
              u.alive &&
              u.team === 'enemy' &&
              u.kind !== 'beast' &&
              u.id !== w6RaiderId &&
              u.id !== w6WingEnemyId &&
              u.id !== w6FarEnemyId
            ) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const nearEnemy = ctx.getUnit(w6WingEnemyId);
          const farEnemy = ctx.getUnit(w6FarEnemyId);
          const nearHeroLive = ctx.getUnit(w6HeroId);
          const altarLive = ctx.world.altar;
          if (nearHeroLive && altarLive && altarLive.control > -25 && !w6TriggeredRecall) {
            // Pin nearHero at worst-case start (220/980, 470) until Altar control naturally crosses <= -25
            nearHeroLive.pos = { x: w6IsWestBeast ? 220 : 980, y: 470 };
          }
          if (nearEnemy && nearHeroLive) {
            if (!w6TriggeredRecall) {
              nearEnemy.pos = { x: w6AnchorX, y: 350 }; // 250px north of outer tower -> !strictlyIdle, !pushThreat
              nearEnemy.vel = { x: 0, y: 80 };
              nearEnemy.hp = nearEnemy.maxHp;
              // Once hero detours past beast toward Altar (crossed x=440 / 760), trigger wing push threat!
              const crossedMidTransit = w6IsWestBeast
                ? nearHeroLive.pos.x >= 440
                : nearHeroLive.pos.x <= 760;
              if (crossedMidTransit) {
                w6TriggeredRecall = true;
              }
            } else {
              // Push wing minion past minDefendY=570 -> triggers immediate recall back around beast!
              nearEnemy.pos = { x: w6AnchorX, y: 580 };
              nearEnemy.vel = { x: 0, y: 0 };
              nearEnemy.hp = nearEnemy.maxHp;
            }
          }
          if (farEnemy) {
            // Keep opposite wing busy with a push threat so nearHero is unambiguously the sole Altar responder
            farEnemy.pos = { x: w6IsWestBeast ? 1030 : 170, y: 580 };
            farEnemy.vel = { x: 0, y: 0 };
            farEnemy.hp = farEnemy.maxHp;
          }
          return w6Sys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let i = 0; i < 200 * SIM_TICK_RATE && !w6ReturnedToWing; i += 1) {
      if (w6World.getReadOnlyWorldView().phase === 'prep') {
        w6World.enqueueCommand({ type: 'start_wave_early' });
      }
      w6World.step();
      if (w6Setup) {
        const post = w6World.getReadOnlyWorldView();
        const nh = post.units.find((u) => u.id === w6HeroId);
        const beast = post.units.find((u) => u.id === w6BeastId);
        if (nh && beast) {
          const d = dist(nh.pos, beast.pos);
          if (d < w6MinBeastDist) w6MinBeastDist = d;
          expect(beast.hp).toBe(beast.maxHp);
          expect(beast.vel.x === 0 && beast.vel.y === 0).toBe(true);
          if (w6TriggeredRecall) {
            if (Math.hypot(nh.vel.x, nh.vel.y) < 1e-3 && Math.abs(nh.pos.x - w6AnchorX) > 100) {
              w6ZeroMoveTicks += 1;
            }
            if (Math.abs(nh.pos.x - w6AnchorX) <= 95 && Math.abs(nh.pos.y - 580) <= 100) {
              w6ReturnedToWing = true;
            }
          }
        }
      }
    }

    expect(w6Setup).toBe(true);
    expect(w6TriggeredRecall).toBe(true);
    expect(w6ReturnedToWing).toBe(true);
    expect(w6MinBeastDist).toBeGreaterThan(105);
    expect(w6ZeroMoveTicks).toBeLessThan(10);

    // 4c) Live multi-tick rapid owner flip: control <= -25 -> leftHero enters Altar (contested=true),
    //     kills raider #1 -> player captures Altar (owner flips to 'ally') while raider #2 arrives at y=800
    //     within 70px -> leftHero cleanly disengages and returns west to wing anchor without oscillation!
    const flipSys = createHeroSystem();
    let flipSetup = false;
    let flipLeftId = -1;
    let flipRaider1Id = -1;
    let flipRaider2Id = -1;
    let flipLeftEnemyId = -1;
    let flipRightEnemyId = -1;
    let sawContested = false;
    let sawOwnerFlipAlly = false;
    let flipReturnedToAnchor = false;
    let flipEastReversalAfterAlly = 0;
    let flipAiTargetedR2AfterAlly = false;

    const flipWorld = new SimWorld({
      seed: 20261225,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(flipSys, {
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

          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (!flipSetup) {
            const rightHeroSnap = ctx.world.units.find(
              (u) => u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== hero.id,
            );
            const leftOuter = ctx.world.units.find(
              (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
            );
            const rightOuter = ctx.world.units.find(
              (u) => u.alive && u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
            );
            const leftEnemySnap = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === 'left' && u.kind === 'minion',
            );
            const rightEnemySnap = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.lane === 'right' && u.kind === 'minion',
            );
            const raiderSnaps = ctx.world.units.filter(
              (u) => u.alive && u.team === 'enemy' && u.lane === null && u.kind !== 'beast',
            );
            if (
              !rightHeroSnap ||
              !leftOuter ||
              !rightOuter ||
              !leftEnemySnap ||
              !rightEnemySnap ||
              raiderSnaps.length < 2
            ) {
              return;
            }
            const rightHero = ctx.getUnit(rightHeroSnap.id)!;
            const leftEnemy = ctx.getUnit(leftEnemySnap.id)!;
            const rightEnemy = ctx.getUnit(rightEnemySnap.id)!;
            const raider1 = ctx.getUnit(raiderSnaps[0]!.id)!;
            const raider2 = ctx.getUnit(raiderSnaps[1]!.id)!;
            hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
            rightHero.pos = { x: rightOuter.pos.x, y: rightOuter.pos.y - 35 };
            leftEnemy.maxHp = 50000;
            leftEnemy.hp = 50000;
            rightEnemy.maxHp = 50000;
            rightEnemy.hp = 50000;
            raider1.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
            raider1.maxHp = 500;
            raider1.hp = 500;
            raider1.moveSpeed = 0;
            // Keep raider2 parked north of assist zone until owner flips to 'ally'
            raider2.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 180 };
            raider2.maxHp = 5000;
            raider2.hp = 5000;
            raider2.moveSpeed = 0;

            flipLeftId = hero.id;
            flipRaider1Id = raider1.id;
            flipRaider2Id = raider2.id;
            flipLeftEnemyId = leftEnemy.id;
            flipRightEnemyId = rightEnemy.id;
            flipSetup = true;
          }

          for (const u of ctx.world.units) {
            if (
              u.alive &&
              u.team === 'enemy' &&
              u.id !== flipRaider1Id &&
              u.id !== flipRaider2Id &&
              u.id !== flipLeftEnemyId &&
              u.id !== flipRightEnemyId
            ) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const le = ctx.getUnit(flipLeftEnemyId);
          const re = ctx.getUnit(flipRightEnemyId);
          const r1 = ctx.getUnit(flipRaider1Id);
          const r2 = ctx.getUnit(flipRaider2Id);
          // Before owner flip: distant wing minions at y=350; after owner flip: far north at y=120 (strictly idle!)
          if (le) {
            le.pos = { x: 170, y: sawOwnerFlipAlly ? 120 : 350 };
            le.vel = { x: 0, y: 80 };
            le.hp = le.maxHp;
          }
          if (re) {
            re.pos = { x: 1030, y: sawOwnerFlipAlly ? 120 : 350 };
            re.vel = { x: 0, y: 80 };
            re.hp = re.maxHp;
          }
          if (player) {
            // Once raider1 is slain (unit pruned or !alive), step player into Altar so owner flips to 'ally'
            if (!r1 || !r1.alive) {
              player.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y };
            } else {
              player.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 40 };
            }
          }
          if (ctx.world.altar?.owner === 'ally' && !sawOwnerFlipAlly) {
            sawOwnerFlipAlly = true;
            // Position leftHero inside Altar right beside arriving non-surging raider2 (45px <= 70px)
            // with both wings strictly idle, verifying clean multi-tick disengage & return without oscillation!
            hero.pos = { x: TWIN_ALTAR_SPEC.pos.x - 45, y: 800 };
            if (r2) {
              r2.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 800 };
              r2.vel = { x: 0, y: 0 };
            }
          } else if (!sawOwnerFlipAlly && r2) {
            r2.pos = { x: TWIN_ALTAR_SPEC.pos.x, y: 180 };
            r2.vel = { x: 0, y: 0 };
          }
          if (sawOwnerFlipAlly) {
            const cmdsAfterFlip = decideCompanionCommands(ctx, hero);
            if (cmdsAfterFlip.some((c) => c.type === 'basic_attack' && c.targetId === flipRaider2Id)) {
              flipAiTargetedR2AfterAlly = true;
            }
          }
        },
      }),
    });

    for (let i = 0; i < 60 * SIM_TICK_RATE && !flipReturnedToAnchor; i += 1) {
      if (flipWorld.getReadOnlyWorldView().phase === 'prep') {
        flipWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      flipWorld.step();
      if (flipSetup) {
        const post = flipWorld.getReadOnlyWorldView();
        const altar = post.altar;
        const lh = post.units.find((u) => u.id === flipLeftId);
        if (altar?.contested) {
          sawContested = true;
        }
        if (sawOwnerFlipAlly && lh) {
          if (lh.vel.x > 5) {
            flipEastReversalAfterAlly += 1;
          }
          if (lh.pos.x <= 210 && Math.abs(lh.pos.y - 565) <= 60) {
            flipReturnedToAnchor = true;
          }
        }
      }
    }

    expect(flipSetup).toBe(true);
    expect(sawContested).toBe(true);
    expect(sawOwnerFlipAlly).toBe(true);
    expect(flipReturnedToAnchor).toBe(true);
    expect(flipEastReversalAfterAlly).toBe(0);
    expect(flipAiTargetedR2AfterAlly).toBe(false);
  });

  it('Wayweaver companion casts 920px cross-lane R onto mid pressure cluster and uses E self-haste when retreating at low HP', () => {
    // 1) 920px cross-lane R support: Lv6 Wayweaver stationed on left lane while >=3 enemies cluster near mid outer tower
    const wwSys = createHeroSystem();
    let crossLaneRCastPos: { x: number; y: number } | null = null;
    let setupCluster = false;

    const rWorld = new SimWorld({
      seed: 20261230,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'wayweaver', 'windplume'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(wwSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (hero.heroId !== 'wayweaver' || ctx.world.phase !== 'wave') return;
          if (!setupCluster) {
            const leftOuter = ctx.world.units.find(
              (u) => u.alive && u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
            );
            const midOuter = ctx.world.units.find(
              (u) => u.alive && u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
            );
            const midEnemies = ctx.world.units.filter(
              (u) => u.alive && u.team === 'enemy' && u.lane === 'mid' && u.kind === 'minion',
            );
            if (!leftOuter || !midOuter || midEnemies.length < 3) return;
            setupCluster = true;
            // Park Wayweaver on left lane (~430px from mid outer, well inside 920px R range!)
            hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y };
            hero.mana = hero.maxMana;
            // Clear left & right lane enemies so mid cluster is unambiguously the highest-value cross-lane R target
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy' && (u.lane === 'left' || u.lane === 'right')) {
                const live = ctx.getUnit(u.id);
                if (live) {
                  live.alive = false;
                  live.hp = 0;
                }
              }
            }
            // Cluster 3 mid enemies tightly around mid outer tower
            for (let i = 0; i < 3; i += 1) {
              const live = ctx.getUnit(midEnemies[i]!.id);
              if (live) {
                live.pos = { x: midOuter.pos.x + (i - 1) * 30, y: midOuter.pos.y - 45 };
              }
            }
          }
          const cmds = decideCompanionCommands(ctx, hero);
          const rCmd = cmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
          if (rCmd && rCmd.type === 'cast_skill' && rCmd.targetPos) {
            crossLaneRCastPos = { ...rCmd.targetPos };
          }
        },
      }),
    });

    rWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 10 * SIM_TICK_RATE && !crossLaneRCastPos; i += 1) {
      rWorld.step();
    }
    expect(setupCluster).toBe(true);
    expect(crossLaneRCastPos).not.toBeNull();
    // Target landed on mid lane (~x=600) despite Wayweaver stationed on left lane (~x=170)!
    expect(crossLaneRCastPos!.x).toBeGreaterThan(450);
    expect(crossLaneRCastPos!.x).toBeLessThan(750);

    // 2) Low-HP retreat self-haste E: retreating Wayweaver (<35% HP) casts E toward chaser for +28% MS
    const retreatSys = createHeroSystem();
    let retreatTriggered = false;
    let castEWhileRetreating = false;

    const retreatWorld = new SimWorld({
      seed: 20261231,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'wayweaver'],
      hooks: createCompanionHooks(retreatSys, {
        companionStartLevel: 3,
        onCompanionTickBeforeAi(ctx, hero) {
          if (hero.heroId !== 'wayweaver' || ctx.world.phase !== 'wave') return;
          const chaser = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
          );
          if (!chaser) return;
          if (!retreatTriggered) {
            retreatTriggered = true;
            hero.hp = Math.round(hero.maxHp * 0.25);
            hero.mana = hero.maxMana;
            hero.pos = { x: chaser.pos.x, y: chaser.pos.y + 120 };
          }
          const cmds = decideCompanionCommands(ctx, hero);
          if (cmds.some((c) => c.type === 'cast_skill' && c.slot === 'E')) {
            castEWhileRetreating = true;
          }
        },
      }),
    });

    retreatWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 8 * SIM_TICK_RATE && !castEWhileRetreating; i += 1) {
      retreatWorld.step();
    }
    expect(retreatTriggered).toBe(true);
    expect(castEWhileRetreating).toBe(true);
  });

  it('[Audit P1-3, P1-4, P2-2, P2-3, P2-4] fixes Wayweaver cross-lane R occlusion & premature 0-buff R, E corridor geometry, Q/W & Lanternkeeper E priority aiming, and invulnerable filtering', () => {
    // 1) [P1-3] North rift spawn cluster (5 minions at y=150) must NOT occlude Wayweaver cross-lane R onto active Altar fight (y=820)
    const occSys = createHeroSystem();
    let occChecked = false;
    let occRCmd: SimCommand | undefined;
    const occWorld = new SimWorld({
      seed: 20261250,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['ironwall', 'wayweaver', 'windplume'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(occSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (occChecked || hero.heroId !== 'wayweaver' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (!player || enemies.length < 8) return;
          occChecked = true;
          hero.pos = { x: 170, y: 565 };
          hero.mana = hero.maxMana;
          player.pos = { x: 600, y: 820 };
          // Clear right-lane companion away from north
          for (const u of ctx.world.units) {
            if (u.alive && u.kind === 'hero' && !u.isPlayer && u.id !== hero.id) {
              const live = ctx.getUnit(u.id);
              if (live) live.pos = { x: 1030, y: 1200 };
            }
          }
          // Place 5 unengaged enemies tightly at north spawn (600, 150) and 3 raiders fighting player at Altar (600, 820)
          for (let i = 0; i < enemies.length; i += 1) {
            const live = ctx.getUnit(enemies[i]!.id);
            if (!live) continue;
            if (i < 5) {
              live.pos = { x: 600 + (i - 2) * 15, y: 150 };
              live.lane = 'mid';
            } else if (i < 8) {
              live.pos = { x: 600 + (i - 6) * 25, y: 810 };
              live.lane = null;
            } else {
              live.alive = false;
              live.hp = 0;
            }
          }
          const cmds = decideCompanionCommands(ctx, hero);
          occRCmd = cmds.find((c) => c.type === 'cast_skill' && c.slot === 'R');
        },
      }),
    });
    occWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 12 * SIM_TICK_RATE && !occChecked; i += 1) occWorld.step();
    expect(occChecked).toBe(true);
    expect(occRCmd).toBeDefined();
    expect(occRCmd?.type === 'cast_skill' ? occRCmd.targetPos?.y : 0).toBeGreaterThan(700);

    // 2) [P1-4] Standard Wave 1 opening (<3s): Lv6 Wayweaver must NOT prematurely cast 0-buff R onto unengaged northern minions >240+radius from allies/towers
    const premSys = createHeroSystem();
    let prematureRCastWithZeroBuffed = false;
    const premWorld = new SimWorld({
      seed: 20261251,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'wayweaver', 'windplume'],
      companionLanes: ['left', 'right'],
      hooks: createCompanionHooks(premSys, {
        companionStartLevel: 6,
      }),
    });
    premWorld.enqueueCommand({ type: 'start_wave_early' });
    const wwPremId = premWorld.getReadOnlyWorldView().units.find((u) => u.heroId === 'wayweaver')!.id;
    for (let i = 0; i < 3 * SIM_TICK_RATE; i += 1) {
      const evs = premWorld.step();
      const rv = premWorld.getReadOnlyWorldView();
      for (const ev of evs) {
        if (ev.type === 'skill_cast' && ev.heroId === wwPremId && ev.slot === 'R' && ev.targetPos) {
          const buffedAllies = rv.units.filter(
            (u) =>
              u.alive &&
              u.team === 'ally' &&
              (u.kind === 'hero' || u.kind === 'tower') &&
              dist(ev.targetPos!, u.pos) <= 240 + u.radius,
          );
          if (buffedAllies.length === 0) {
            prematureRCastWithZeroBuffed = true;
          }
        }
      }
    }
    expect(prematureRCastWithZeroBuffed).toBe(false);

    // 3) [P2-2 & P2-3 & P2-4] E corridor geometry (column casts E, wide horizontal holds E), Q/W priority aim, Lanternkeeper E tower-threat aim, and invulnerable skip
    const geomSys = createHeroSystem();
    let geomChecked = false;
    let colECmd: SimCommand | undefined;
    let wideECmd: SimCommand | undefined;
    let qwQTargetY = 0;
    let qwWTargetY = 0;
    let invulnAttacked = false;

    const geomWorld = new SimWorld({
      seed: 20261252,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'wayweaver'],
      hooks: createCompanionHooks(geomSys, {
        companionStartLevel: 3,
        onCompanionTickBeforeAi(ctx, hero) {
          if (geomChecked || hero.heroId !== 'wayweaver' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 3) return;
          geomChecked = true;
          hero.pos = { x: 600, y: 1200 };
          hero.mana = hero.maxMana;
          for (let i = 3; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          const e2 = ctx.getUnit(enemies[2]!.id)!;

          // 3a) Straight vertical column of 3 enemies (120px apart, all inside 460x130 E corridor) -> MUST cast E!
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
          e0.pos = { x: 600, y: 1080 };
          e1.pos = { x: 600, y: 950 };
          e2.pos = { x: 600, y: 820 };
          colECmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');

          // 3b) Horizontal spread +-100px (side enemies > 65+14=79px from corridor centerline) -> MUST hold E!
          e0.pos = { x: 500, y: 1000 };
          e1.pos = { x: 600, y: 1000 };
          e2.pos = { x: 700, y: 1000 };
          wideECmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');

          // 3c) [P2-3] Q & W priority aim: closer plain minion at y=1090 vs Boss at y=860 -> MUST aim at Boss (y=860)!
          e2.alive = false;
          e2.hp = 0;
          e0.pos = { x: 600, y: 1090 };
          e0.kind = 'minion';
          e0.minionArchetype = 'melee';
          e1.pos = { x: 600, y: 860 };
          e1.kind = 'boss';
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 999, E: 999, R: 999 };
          const qCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'Q');
          qwQTargetY = qCmd?.type === 'cast_skill' ? (qCmd.targetPos?.y ?? 0) : 0;

          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };
          const wCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'W');
          qwWTargetY = wCmd?.type === 'cast_skill' ? (wCmd.targetPos?.y ?? 0) : 0;

          // 3d) [P2-4] Invulnerable hostile must be ignored by companion targeting
          e1.alive = false;
          e1.hp = 0;
          e0.statuses.push({ id: 'test_invuln', kind: 'invulnerable', sourceId: e0.id, remainingTicks: 60, magnitude: 1 });
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
          const invulnCmds = decideCompanionCommands(ctx, hero);
          invulnAttacked = invulnCmds.some((c) => c.type === 'basic_attack' || c.type === 'cast_skill');
        },
      }),
    });
    geomWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !geomChecked; i += 1) geomWorld.step();
    expect(geomChecked).toBe(true);
    expect(colECmd).toBeDefined();
    expect(wideECmd).toBeUndefined();
    expect(qwQTargetY).toBeLessThan(950);
    expect(qwWTargetY).toBeLessThan(950);
    expect(invulnAttacked).toBe(false);

    // 4) [P2-3] Lanternkeeper E towerThreat aims at tower-threatening enemy (y=1110) rather than closer unrelated minion (y=1400)
    const lkSys = createHeroSystem();
    let lkChecked = false;
    let lkETargetY = 0;
    const lkWorld = new SimWorld({
      seed: 20261253,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'lanternkeeper'],
      hooks: createCompanionHooks(lkSys, {
        companionStartLevel: 3,
        onCompanionTickBeforeAi(ctx, hero) {
          if (lkChecked || hero.heroId !== 'lanternkeeper' || ctx.world.phase !== 'wave') return;
          const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (!tower || enemies.length < 2) return;
          lkChecked = true;
          hero.pos = { x: tower.pos.x, y: tower.pos.y + 180 };
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
          for (let i = 2; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const towerAttacker = ctx.getUnit(enemies[0]!.id)!;
          const closeMinion = ctx.getUnit(enemies[1]!.id)!;
          towerAttacker.pos = { x: tower.pos.x, y: tower.pos.y - 30 };
          closeMinion.pos = { x: tower.pos.x, y: hero.pos.y + 80 };
          const eCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');
          lkETargetY = eCmd?.type === 'cast_skill' ? (eCmd.targetPos?.y ?? 0) : 0;
        },
      }),
    });
    lkWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !lkChecked; i += 1) lkWorld.step();
    expect(lkChecked).toBe(true);
    expect(lkETargetY).toBeGreaterThan(0);
    expect(lkETargetY).toBeLessThan(1200);
  });

  it('Audit P1-3: Lanternkeeper <28% HP retreat self-heals with Q when safeFromAllEnemies (no enemies or >360px away)', () => {
    const p13Sys = createHeroSystem();
    let p13Checked = false;
    let p13NoEnemyQ: SimCommand | undefined;
    let p13SafeEnemyQ: SimCommand | undefined;
    const p13World = new SimWorld({
      seed: 20261261,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'lanternkeeper'],
      hooks: createCompanionHooks(p13Sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (p13Checked || hero.heroId !== 'lanternkeeper' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 1) return;
          p13Checked = true;
          for (let i = 1; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          hero.pos = { x: 600, y: 1200 };
          hero.hp = Math.round(hero.maxHp * 0.13); // 13% < 28% retreat threshold
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };

          // 1a) Enemy 400px north (> 360px safe hold radius) with R on cooldown -> must cast Q self-heal
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 999 };
          e0.pos = { x: 600, y: 800 };
          p13SafeEnemyQ = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );

          // 1b) No enemies alive (OOC / post-wave), even with R ready -> must cast Q self-heal (not R, not idle)
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
          e0.alive = false;
          e0.hp = 0;
          p13NoEnemyQ = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );
        },
      }),
    });
    p13World.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !p13Checked; i += 1) p13World.step();
    expect(p13Checked).toBe(true);
    expect(p13SafeEnemyQ).toBeDefined();
    expect(p13NoEnemyQ).toBeDefined();
  });

  it('Audit P1-4: Lanternkeeper Q for <55% ally minions uses real 195+radius cluster instead of empty 760px midpoint', () => {
    const p14Sys = createHeroSystem();
    let p14Checked = false;
    let p14SplitQ: SimCommand | undefined;
    let p14ClusterQ: SimCommand | undefined;
    let p14ClusterHitsCount = 0;
    const p14World = new SimWorld({
      seed: 20261262,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'lanternkeeper'],
      hooks: createCompanionHooks(p14Sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (p14Checked || hero.heroId !== 'lanternkeeper' || ctx.world.phase !== 'wave') return;
          const allyMinions = ctx.world.units.filter((u) => u.alive && u.team === 'ally' && u.kind === 'minion');
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (allyMinions.length < 2 || enemies.length < 1) return;
          p14Checked = true;
          for (let i = 2; i < allyMinions.length; i += 1) {
            const extra = ctx.getUnit(allyMinions[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          for (let i = 1; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (player) {
            player.hp = player.maxHp;
            player.pos = { x: 600, y: 1500 };
          }
          hero.pos = { x: 600, y: 700 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 999, E: 999, R: 999 };
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          e0.pos = { x: 600, y: 400 };
          const m0 = ctx.getUnit(allyMinions[0]!.id)!;
          const m1 = ctx.getUnit(allyMinions[1]!.id)!;
          m0.hp = Math.round(m0.maxHp * 0.4);
          m1.hp = Math.round(m1.maxHp * 0.4);

          // 2a) Split 560px apart (north y=420, south y=980): midpoint (600, 700) heals 0 minions -> MUST NOT cast Q!
          m0.pos = { x: 600, y: 420 };
          m1.pos = { x: 600, y: 980 };
          p14SplitQ = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );

          // 2b) Clustered 60px apart (y=440, y=500): MUST cast Q covering both minions!
          m0.pos = { x: 600, y: 440 };
          m1.pos = { x: 600, y: 500 };
          p14ClusterQ = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );
          if (p14ClusterQ && p14ClusterQ.type === 'cast_skill' && p14ClusterQ.targetPos) {
            const tp = p14ClusterQ.targetPos;
            p14ClusterHitsCount = [m0, m1].filter(
              (m) => dist(tp, m.pos) <= 195 + m.radius,
            ).length;
          }
        },
      }),
    });
    p14World.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !p14Checked; i += 1) p14World.step();
    expect(p14Checked).toBe(true);
    expect(p14SplitQ).toBeUndefined();
    expect(p14ClusterQ).toBeDefined();
    expect(p14ClusterHitsCount).toBe(2);
  });

  it('Audit P1-5: Nightswallow E skips already-silenced bomber and healer while still interrupting unsilenced ones', () => {
    const p15Sys = createHeroSystem();
    let p15Checked = false;
    let p15SilencedBomberE: SimCommand | undefined;
    let p15UnsilencedBomberE: SimCommand | undefined;
    let p15SilencedHealerE: SimCommand | undefined;
    let p15UnsilencedHealerE: SimCommand | undefined;
    const p15World = new SimWorld({
      seed: 20261263,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'nightswallow'],
      hooks: createCompanionHooks(p15Sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (p15Checked || hero.heroId !== 'nightswallow' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 1) return;
          p15Checked = true;
          for (let i = 1; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          hero.pos = { x: 600, y: 600 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
          e0.pos = { x: 600, y: 500 };

          // 3a) Silenced bomber -> MUST hold E
          e0.minionArchetype = 'bomber';
          e0.statuses = [{ id: 'sil_b', kind: 'silence', sourceId: 99, remainingTicks: 90, magnitude: 1 }];
          p15SilencedBomberE = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );
          // 3b) Unsilenced bomber -> MUST cast E
          e0.statuses = [];
          p15UnsilencedBomberE = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );

          // 3c) Silenced plain healer -> MUST hold E
          e0.minionArchetype = 'healer';
          e0.name = '幽烛祭司';
          e0.statuses = [{ id: 'sil_h', kind: 'silence', sourceId: 99, remainingTicks: 90, magnitude: 1 }];
          p15SilencedHealerE = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );
          // 3d) Unsilenced plain healer -> MUST cast E
          e0.statuses = [];
          p15UnsilencedHealerE = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );
        },
      }),
    });
    p15World.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !p15Checked; i += 1) p15World.step();
    expect(p15Checked).toBe(true);
    expect(p15SilencedBomberE).toBeUndefined();
    expect(p15UnsilencedBomberE).toBeDefined();
    expect(p15SilencedHealerE).toBeUndefined();
    expect(p15UnsilencedHealerE).toBeDefined();
  });

  it('Audit R2-P1-2: Windplume R (650px) obeys three-lane leash and refuses cross-lane casts while still firing down own lane', () => {
    const sys = createHeroSystem();
    let checked = false;
    let crossLaneR: SimCommand | undefined;
    let sameLaneR: SimCommand | undefined;

    const world = new SimWorld({
      seed: 20261272,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'lanternkeeper'],
      companionLanes: ['right', 'left'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'windplume' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 2) return;
          checked = true;
          for (let i = 2; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          hero.pos = { x: 1008, y: 480 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };

          // 1) Pressured right lane (enemy at 1008, 560) + channeling Spire-Hexer in MID lane (600, 305, dist 444 <= 650) -> MUST NOT cross-lane R!
          const rightPush = ctx.getUnit(enemies[0]!.id)!;
          rightPush.lane = 'right';
          rightPush.pos = { x: 1008, y: 560 };
          const midHexer = ctx.getUnit(enemies[1]!.id)!;
          midHexer.lane = 'mid';
          midHexer.name = '夜潮蚀塔使';
          midHexer.minionArchetype = 'healer';
          midHexer.pos = { x: 600, y: 305 };
          ctx.spawnZone({
            team: 'enemy',
            sourceId: midHexer.id,
            pos: { x: 600, y: 305 },
            radius: 75,
            remainingTicks: 120,
            totalTicks: 120,
            color: 0xff3b5c,
            isDangerToPlayer: true,
            label: '蚀塔咏唱',
          });
          crossLaneR = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'R',
          );

          // 2) Move the channeling Spire-Hexer onto Windplume's OWN right lane (1008, 305) -> MUST fire R!
          midHexer.lane = 'right';
          midHexer.pos = { x: 1008, y: 305 };
          sameLaneR = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'R',
          );
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(crossLaneR).toBeUndefined();
    expect(sameLaneR).toBeDefined();
  });

  it('Audit R2-P1-3: retreating side-lane companion in three_lane steers around dormant Wave 6 Woodland Night Beast (>100px) without waking it', () => {
    const sys = createHeroSystem();
    let scenarioStarted = false;
    let ticksRun = 0;
    let beastId = -1;
    let beastOrigin: { x: number; y: number } | null = null;
    let minHeroDistToBeast = Infinity;
    let maxBeastDisplacement = 0;
    let retreatHeroId = -1;
    let pursuerId = -1;

    const baseHooks = createCompanionHooks(sys, {
      companionStartLevel: 6,
      onCompanionTickBeforeAi(ctx, hero) {
        if (hero.heroId !== 'windplume') return;
        if (!scenarioStarted && ctx.world.wave >= 6 && ctx.world.phase === 'wave') {
          const beast = ctx.world.units.find((u) => u.alive && u.kind === 'beast');
          const enemies = ctx.world.units.filter(
            (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
          );
          if (!beast || enemies.length < 1) return;
          scenarioStarted = true;
          beastId = beast.id;
          beastOrigin = { x: beast.pos.x, y: beast.pos.y };
          retreatHeroId = hero.id;
          const isWest = beast.pos.x < 600;
          const startX = isWest ? 240 : 960;

          // Keep player & other companion far out of beast lair
          const player = ctx.getUnit(ctx.world.playerHeroId);
          if (player) player.pos = { x: 600, y: 1580 };
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.kind === 'minion' && u.id !== enemies[0]!.id) {
              const live = ctx.getUnit(u.id);
              if (live) {
                live.alive = false;
                live.hp = 0;
              }
            }
          }
          const pursuer = ctx.getUnit(enemies[0]!.id)!;
          pursuerId = pursuer.id;
          pursuer.lane = isWest ? 'left' : 'right';
          pursuer.pos = { x: startX, y: 290 };
          pursuer.moveSpeed = 0;
          pursuer.maxHp = 50000;
          pursuer.hp = 50000;
          hero.pos = { x: startX, y: 620 };
          hero.hp = Math.floor(hero.maxHp * 0.2);
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 999 };
          return;
        }

        if (scenarioStarted && ticksRun < 180) {
          // Keep hero below 28% retreat threshold & keep a pursuer behind her so she continuously retreats toward Beacon past west_grove
          hero.hp = Math.min(hero.hp, Math.floor(hero.maxHp * 0.2));
          const pursuer = ctx.getUnit(pursuerId);
          if (pursuer && pursuer.alive) {
            pursuer.pos = { x: hero.pos.x, y: Math.max(260, hero.pos.y - 310) };
          }
          const beast = ctx.getUnit(beastId);
          if (beast && beastOrigin) {
            minHeroDistToBeast = Math.min(minHeroDistToBeast, dist(hero.pos, beast.pos));
            maxBeastDisplacement = Math.max(maxBeastDisplacement, dist(beast.pos, beastOrigin));
          }
          ticksRun += 1;
        }
      },
    });
    const world = new SimWorld({
      seed: 20261273,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...baseHooks,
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
          return baseHooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let i = 0; i < 200 * SIM_TICK_RATE && (!scenarioStarted || ticksRun < 180); i += 1) {
      const view = world.getReadOnlyWorldView();
      if (view.phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }
    expect(retreatHeroId).toBeGreaterThan(-1);
    expect(scenarioStarted).toBe(true);
    expect(ticksRun).toBe(180);
    expect(minHeroDistToBeast).toBeGreaterThan(100);
    expect(maxBeastDisplacement).toBeLessThanOrEqual(1);
  });

  it('Audit R2-P2-1: scopes Starspark/Lanternkeeper towerThreat to actual cluster and aligns Starspark W & Lanternkeeper E straight corridor geometry', () => {
    // 1) Starspark: scoped towerThreat on R (must NOT cast R at 3 harmless northern minions ignoring tower-attacking elite) + 4-enemy column triggers 400x120 W
    const spSys = createHeroSystem();
    let spChecked = false;
    let spLeakedR: SimCommand | undefined;
    let spColumnW: SimCommand | undefined;
    const spWorld = new SimWorld({
      seed: 20261274,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'starspark'],
      hooks: createCompanionHooks(spSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (spChecked || hero.heroId !== 'starspark' || ctx.world.phase !== 'wave') return;
          const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (!tower || enemies.length < 4) return;
          spChecked = true;
          for (let i = 4; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          hero.pos = { x: tower.pos.x, y: tower.pos.y - 120 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          const e2 = ctx.getUnit(enemies[2]!.id)!;
          const e3 = ctx.getUnit(enemies[3]!.id)!;

          // 1a) 1 elite attacking tower south (y = tower.y - 20) + 3 harmless normal minions 410px north -> MUST NOT fire R at the 3 harmless minions!
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
          e0.minionArchetype = 'elite';
          e0.pos = { x: tower.pos.x, y: tower.pos.y - 20 };
          e1.minionArchetype = 'melee';
          e1.pos = { x: tower.pos.x, y: hero.pos.y - 310 };
          e2.minionArchetype = 'melee';
          e2.pos = { x: tower.pos.x - 15, y: hero.pos.y - 300 };
          e3.minionArchetype = 'melee';
          e3.pos = { x: tower.pos.x + 15, y: hero.pos.y - 300 };
          spLeakedR = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'R',
          );

          // 1b) 4 normal minions in a straight vertical column inside 400x120 W corridor (60, 160, 260, 360px north) -> MUST cast W!
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };
          e0.minionArchetype = 'melee';
          e0.pos = { x: hero.pos.x, y: hero.pos.y - 60 };
          e1.pos = { x: hero.pos.x, y: hero.pos.y - 160 };
          e2.pos = { x: hero.pos.x, y: hero.pos.y - 260 };
          e3.pos = { x: hero.pos.x, y: hero.pos.y - 360 };
          spColumnW = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'W',
          );
        },
      }),
    });
    spWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !spChecked; i += 1) spWorld.step();
    expect(spChecked).toBe(true);
    expect(spLeakedR).toBeUndefined();
    expect(spColumnW).toBeDefined();

    // 2) Lanternkeeper: horizontal spread 220px wide (perp 110px > E half-width 70+16) MUST NOT waste 440x140 E!
    const lkSys = createHeroSystem();
    let lkChecked = false;
    let lkWideSpreadE: SimCommand | undefined;
    let lkColumnE: SimCommand | undefined;
    const lkWorld = new SimWorld({
      seed: 20261275,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'lanternkeeper'],
      hooks: createCompanionHooks(lkSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (lkChecked || hero.heroId !== 'lanternkeeper' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 3) return;
          lkChecked = true;
          for (let i = 3; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          hero.pos = { x: 600, y: 1020 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          const e2 = ctx.getUnit(enemies[2]!.id)!;

          // 2a) Horizontal spread +-110px at y=760 -> only 1 hit per E corridor -> MUST hold E!
          e0.pos = { x: 490, y: 760 };
          e1.pos = { x: 600, y: 760 };
          e2.pos = { x: 710, y: 760 };
          lkWideSpreadE = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );

          // 2b) Straight vertical column (100, 220, 340px north) -> all 3 inside 440x140 E corridor -> MUST cast E!
          e0.pos = { x: 600, y: 920 };
          e1.pos = { x: 600, y: 800 };
          e2.pos = { x: 600, y: 680 };
          lkColumnE = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );
        },
      }),
    });
    lkWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !lkChecked; i += 1) lkWorld.step();
    expect(lkChecked).toBe(true);
    expect(lkWideSpreadE).toBeUndefined();
    expect(lkColumnE).toBeDefined();
  });

  it('Audit R3-P1-1: Windplume casts 461-650px long-range R in OOC (4a) when no enemies are inside 460px vision', () => {
    const sys = createHeroSystem();
    let checked = false;
    let oocR: SimCommand | undefined;
    const world = new SimWorld({
      seed: 20261281,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'windplume'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'windplume' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 2) return;
          checked = true;
          for (let i = 2; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          hero.pos = { x: 600, y: 1200 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
          // 2 enemies lined up 560px and 600px north (>460px vision, <=650px R range!)
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          e0.pos = { x: 600, y: 640 };
          e1.pos = { x: 600, y: 600 };
          oocR = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'R',
          );
        },
      }),
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(oocR).toBeDefined();
  });

  it('Audit R3-P1-2: Ironwall and Duskbell W share shield with tower under north-side Spire-Hexer threat beyond hero 460px vision (both OOC and with unrelated south minion)', () => {
    for (const heroId of ['ironwall', 'duskbell'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      let oocTowerW: SimCommand | undefined;
      let combatBlindSpotTowerW: SimCommand | undefined;
      const world = new SimWorld({
        seed: heroId === 'ironwall' ? 20261282 : 20261283,
        mode: 'm0_single_lane',
        heroIds: ['windplume', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== heroId || ctx.world.phase !== 'wave') return;
            const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!tower || enemies.length < 2) return;
            checked = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            // Hero stands 240px south of tower (inside 260px W share radius), full HP
            hero.pos = { x: tower.pos.x, y: tower.pos.y + 240 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };

            // Channeling Spire-Hexer 300px north of tower (<=340px tower threat, 540px > 460px from hero!)
            const hexer = ctx.getUnit(enemies[0]!.id)!;
            hexer.name = '夜潮蚀塔使';
            hexer.minionArchetype = 'healer';
            hexer.pos = { x: tower.pos.x, y: tower.pos.y - 300 };
            ctx.spawnZone({
              team: 'enemy',
              sourceId: hexer.id,
              pos: { x: hexer.pos.x, y: hexer.pos.y },
              radius: 75,
              remainingTicks: 120,
              totalTicks: 120,
              color: 0xff3b5c,
              isDangerToPlayer: true,
              label: '蚀塔咏唱',
            });

            // 1) OOC case: no enemies inside hero's 460px vision
            const southMinion = ctx.getUnit(enemies[1]!.id)!;
            southMinion.alive = false;
            southMinion.hp = 0;
            oocTowerW = decideCompanionCommands(ctx, hero).find(
              (c) => c.type === 'cast_skill' && c.slot === 'W',
            );

            // 2) Combat blind-spot case: unrelated minion 310px south of hero (inside 460px, not threatening tower)
            southMinion.alive = true;
            southMinion.hp = southMinion.maxHp;
            southMinion.pos = { x: tower.pos.x, y: hero.pos.y + 310 };
            combatBlindSpotTowerW = decideCompanionCommands(ctx, hero).find(
              (c) => c.type === 'cast_skill' && c.slot === 'W',
            );
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(oocTowerW).toBeDefined();
      expect(combatBlindSpotTowerW).toBeDefined();
    }
  });

  it('Audit R3-P1-3: Nightswallow low-HP chase-splitter branch steers around dormant Wave 6 Woodland Night Beast instead of walking straight through it', () => {
    const sys = createHeroSystem();
    let checked = false;
    let chaseDir: { x: number; y: number } | null = null;
    const baseHooks = createCompanionHooks(sys, {
      companionStartLevel: 6,
      onCompanionTickBeforeAi(ctx, hero) {
        if (checked || hero.heroId !== 'nightswallow' || ctx.world.wave < 6 || ctx.world.phase !== 'wave') return;
        const beast = ctx.world.units.find((u) => u.alive && u.kind === 'beast');
        const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
        if (!beast || enemies.length < 1) return;
        checked = true;
        for (let i = 1; i < enemies.length; i += 1) {
          const extra = ctx.getUnit(enemies[i]!.id);
          if (extra) {
            extra.alive = false;
            extra.hp = 0;
          }
        }
        // Place Nightswallow 180px south of dormant beast and dying unsilenced splitter 180px north of beast (total 360px, inside 460px vision & >180+r E range)
        hero.pos = { x: beast.pos.x, y: beast.pos.y + 180 };
        hero.hp = Math.floor(hero.maxHp * 0.22); // 22% in [16%, 28%)
        hero.mana = hero.maxMana;
        if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
        const splitter = ctx.getUnit(enemies[0]!.id)!;
        splitter.eliteAffix = 'splitter';
        splitter.statuses = [];
        splitter.hp = Math.floor(splitter.maxHp * 0.25);
        splitter.pos = { x: beast.pos.x, y: beast.pos.y - 180 };
        const moveCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'move');
        if (moveCmd && moveCmd.type === 'move') {
          chaseDir = { ...moveCmd.dir };
        }
      },
    });
    const world = new SimWorld({
      seed: 20261284,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['ironwall', 'nightswallow', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...baseHooks,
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
          return baseHooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    for (let i = 0; i < 200 * SIM_TICK_RATE && !checked; i += 1) {
      if (world.getReadOnlyWorldView().phase === 'prep') {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      world.step();
    }
    expect(checked).toBe(true);
    expect(chaseDir).not.toBeNull();
    // Must apply tangential detour (|x| > 0.2) rather than straight { x: 0, y: -1 } through the dormant beast!
    expect(Math.abs(chaseDir!.x)).toBeGreaterThan(0.2);
  });

  it('Audit R4 AI-1: findBestLineCorridor filters unqualified priority corridors so isolated elites never cancel Starspark W on valid 4-minion or 1-elite+2-minion columns', () => {
    const sys = createHeroSystem();
    let checked = false;
    let caseACmd: SimCommand | undefined;
    let caseBCmd: SimCommand | undefined;

    const world = new SimWorld({
      seed: 20261291,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'starspark'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'starspark' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 5) return;
          checked = true;
          for (let i = 5; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          hero.pos = { x: 600, y: 800 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };

          const [e0, e1, e2, e3, e4] = enemies.slice(0, 5).map((u) => ctx.getUnit(u.id)!);

          // Case A: 4 normal minions in east line (80/170/260/350px east, spread 270px so cluster alone fails!) + 1 isolated elite 150px west
          e0!.minionArchetype = 'melee';
          e0!.pos = { x: 680, y: 800 };
          e1!.minionArchetype = 'melee';
          e1!.pos = { x: 770, y: 800 };
          e2!.minionArchetype = 'melee';
          e2!.pos = { x: 860, y: 800 };
          e3!.minionArchetype = 'melee';
          e3!.pos = { x: 950, y: 800 };
          e4!.minionArchetype = 'elite';
          e4!.pos = { x: 450, y: 800 };
          caseACmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'W',
          );

          // Case B: 1 elite + 2 normal minions in east line (80/200/320px east) + 2 isolated elites west (140/260px west)
          e0!.minionArchetype = 'elite';
          e0!.pos = { x: 680, y: 800 };
          e1!.minionArchetype = 'melee';
          e1!.pos = { x: 800, y: 800 };
          e2!.minionArchetype = 'melee';
          e2!.pos = { x: 920, y: 800 };
          e3!.minionArchetype = 'elite';
          e3!.pos = { x: 460, y: 800 };
          e4!.minionArchetype = 'elite';
          e4!.pos = { x: 340, y: 800 };
          caseBCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'W',
          );
        },
      }),
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(caseACmd).toBeDefined();
    expect(caseACmd?.type === 'cast_skill' ? caseACmd.targetPos?.x : 0).toBeGreaterThan(600);
    expect(caseBCmd).toBeDefined();
    expect(caseBCmd?.type === 'cast_skill' ? caseBCmd.targetPos?.x : 0).toBeGreaterThan(600);
  });

  it('Audit R4 AI-2: findScopedThreatCluster finds valid >=3 threat clusters even when shadowed by 2 isolated elites or when the threat sits at edge castRange+radius', () => {
    const sys = createHeroSystem();
    let checked = false;
    let caseACmd: SimCommand | undefined;
    let caseBCmd: SimCommand | undefined;
    let caseCCmd: SimCommand | undefined;

    const world = new SimWorld({
      seed: 20261292,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'starspark', 'duskbell'],
      companionLanes: ['mid', 'right'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'starspark' || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (enemies.length < 8) return;
          checked = true;
          for (let i = 8; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          // Stand mid-way between mid outer (620) and wall (1040) towers so harmless minions never touch any tower
          hero.pos = { x: 600, y: 830 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 999, E: 999, R: 999 };

          const es = enemies.slice(0, 8).map((u) => ctx.getUnit(u.id)!);
          for (const e of es) {
            e.lane = 'mid';
            e.attackRange = 45;
          }

          // Case A: South 3 harmless minions (80px away, far from towers -> wins rawQCluster) + West 2 isolated elites (count=2) + East 1 elite + 2 minions (count=3)
          es[0]!.minionArchetype = 'melee';
          es[0]!.pos = { x: 600, y: 890 };
          es[1]!.minionArchetype = 'melee';
          es[1]!.pos = { x: 590, y: 880 };
          es[2]!.minionArchetype = 'melee';
          es[2]!.pos = { x: 610, y: 880 };
          es[3]!.minionArchetype = 'elite';
          es[3]!.pos = { x: 350, y: 830 };
          es[4]!.minionArchetype = 'elite';
          es[4]!.pos = { x: 330, y: 840 };
          es[5]!.minionArchetype = 'elite';
          es[5]!.pos = { x: 880, y: 830 };
          es[6]!.minionArchetype = 'melee';
          es[6]!.pos = { x: 890, y: 845 };
          es[7]!.minionArchetype = 'melee';
          es[7]!.pos = { x: 870, y: 845 };
          caseACmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );

          // Case B: South 3 harmless minions (rawQCluster) + East edge elite at 420px (>380 Q range, <=380+130+r) with 2 adjacent minions at 350px
          es[3]!.alive = false;
          es[3]!.hp = 0;
          es[4]!.alive = false;
          es[4]!.hp = 0;
          es[5]!.minionArchetype = 'elite';
          es[5]!.pos = { x: 1020, y: 830 }; // 420px east of hero
          es[6]!.minionArchetype = 'melee';
          es[6]!.pos = { x: 950, y: 830 }; // 350px east
          es[7]!.minionArchetype = 'melee';
          es[7]!.pos = { x: 960, y: 850 }; // ~361px east
          caseBCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );

          // Case C (HeroDiffReviewer catch): No south harmless cluster; 1 isolated in-range elite west (count=1, coversThreat=true!)
          // + east edge cluster (1 elite at 420px + 2 minions at 395/400px > 380px Q range so rawQCluster only sees the west elite!)
          es[0]!.alive = false;
          es[0]!.hp = 0;
          es[1]!.alive = false;
          es[1]!.hp = 0;
          es[2]!.alive = false;
          es[2]!.hp = 0;
          es[3]!.alive = true;
          es[3]!.hp = es[3]!.maxHp;
          es[3]!.minionArchetype = 'elite';
          es[3]!.pos = { x: 450, y: 830 }; // 150px west (only unit inside 380px Q range!)
          es[5]!.pos = { x: 1020, y: 830 }; // 420px east
          es[6]!.pos = { x: 995, y: 830 }; // 395px east (>380px castRange!)
          es[7]!.pos = { x: 1000, y: 850 }; // ~400px east (>380px castRange!)
          caseCCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'Q',
          );
        },
      }),
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 10 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(caseACmd).toBeDefined();
    expect(caseACmd?.type === 'cast_skill' ? caseACmd.targetPos?.x : 0).toBeGreaterThan(750);
    expect(caseBCmd).toBeDefined();
    expect(caseBCmd?.type === 'cast_skill' ? caseBCmd.targetPos?.x : 0).toBeGreaterThan(850);
    expect(caseCCmd).toBeDefined();
    expect(caseCCmd?.type === 'cast_skill' ? caseCCmd.targetPos?.x : 0).toBeGreaterThan(850);
  });

  it('Audit R4 AI-3: Windplume, Tidebreaker, and Wayweaver never fire long-range OOC R during prep phase', () => {
    for (const heroId of ['windplume', 'tidebreaker', 'wayweaver'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      let prepRCmd: SimCommand | undefined;
      let waveRCmd: SimCommand | undefined;

      const world = new SimWorld({
        seed: heroId === 'windplume' ? 20261293 : heroId === 'tidebreaker' ? 20261294 : 20261295,
        mode: 'm0_single_lane',
        heroIds: ['ironwall', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== heroId || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            const playerSnap = ctx.world.units.find((u) => u.alive && u.isPlayer);
            if (enemies.length < 2 || !playerSnap) return;
            checked = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: 600, y: 1200 };
            hero.hp = Math.floor(hero.maxHp * 0.65);
            hero.mana = hero.maxMana;
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };

            // High-value hostile boss + backup enemy 520px north (>460px vision, inside 560/650/920px R) with player brawling nearby
            const e0 = ctx.getUnit(enemies[0]!.id)!;
            const e1 = ctx.getUnit(enemies[1]!.id)!;
            e0.kind = 'boss';
            e0.hp = Math.floor(e0.maxHp * 0.7);
            e0.pos = { x: 600, y: 680 };
            e1.pos = { x: 600, y: 640 };
            const player = ctx.getUnit(playerSnap.id)!;
            player.pos = { x: 600, y: 710 };
            player.hp = Math.floor(player.maxHp * 0.5);

            const prepCtx: SimContext = { ...ctx, world: { ...ctx.world, phase: 'prep' } };
            prepRCmd = decideCompanionCommands(prepCtx, hero).find(
              (c) => c.type === 'cast_skill' && c.slot === 'R',
            );
            waveRCmd = decideCompanionCommands(ctx, hero).find(
              (c) => c.type === 'cast_skill' && c.slot === 'R',
            );
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked, `${heroId} checked`).toBe(true);
      expect(prepRCmd, `${heroId} prep R`).toBeUndefined();
      expect(waveRCmd, `${heroId} wave R`).toBeDefined();
    }

    // Also verify Ironwall & Duskbell hold OOC tower-shield W during prep phase
    for (const heroId of ['ironwall', 'duskbell'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      let prepWCmd: SimCommand | undefined;
      let waveWCmd: SimCommand | undefined;
      const world = new SimWorld({
        seed: heroId === 'ironwall' ? 20261296 : 20261297,
        mode: 'm0_single_lane',
        heroIds: ['windplume', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== heroId || ctx.world.phase !== 'wave') return;
            const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!tower || enemies.length < 1) return;
            checked = true;
            for (let i = 1; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: tower.pos.x, y: tower.pos.y + 240 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };
            const hexer = ctx.getUnit(enemies[0]!.id)!;
            hexer.name = '夜潮蚀塔使';
            hexer.minionArchetype = 'healer';
            hexer.pos = { x: tower.pos.x, y: tower.pos.y - 300 };
            ctx.spawnZone({
              team: 'enemy',
              sourceId: hexer.id,
              pos: { x: hexer.pos.x, y: hexer.pos.y },
              radius: 75,
              remainingTicks: 120,
              totalTicks: 120,
              color: 0xff3b5c,
              isDangerToPlayer: true,
              label: '蚀塔咏唱',
            });
            const prepCtx: SimContext = { ...ctx, world: { ...ctx.world, phase: 'prep' } };
            prepWCmd = decideCompanionCommands(prepCtx, hero).find(
              (c) => c.type === 'cast_skill' && c.slot === 'W',
            );
            waveWCmd = decideCompanionCommands(ctx, hero).find(
              (c) => c.type === 'cast_skill' && c.slot === 'W',
            );
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked, `${heroId} W checked`).toBe(true);
      expect(prepWCmd, `${heroId} prep W`).toBeUndefined();
      expect(waveWCmd, `${heroId} wave W`).toBeDefined();
    }
  });

  it('Audit R5 BUG-5: Duskbell E and R save threatened towers even when out-counted by harmless lane minions or when tower attackers sit at outer castRange+radius edge', () => {
    const sys = createHeroSystem();
    let checked = false;
    let rHijackCmd: SimCommand | undefined;
    let eHijackCmd: SimCommand | undefined;
    let rEdgeCmd: SimCommand | undefined;
    let eEdgeCmd: SimCommand | undefined;

    const world = new SimWorld({
      seed: 20261298,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'duskbell', 'starspark'],
      companionLanes: ['mid', 'right'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'duskbell' || ctx.world.phase !== 'wave') return;
          const tower = ctx.world.units.find(
            (u) => u.alive && u.team === 'ally' && u.kind === 'tower' && u.lane === 'mid' && u.pos.y >= 1000 && u.pos.y <= 1100,
          );
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (!tower || enemies.length < 5) return;
          checked = true;
          for (let i = 5; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const es = enemies.slice(0, 5).map((u) => ctx.getUnit(u.id)!);
          for (const e of es) {
            e.lane = 'mid';
            e.minionArchetype = 'melee';
            e.attackRange = 55;
            e.statuses = [];
          }
          // Hero stands 240px north of mid wall tower (1040) -> y = 800 (well south of mid outer tower 620)
          hero.pos = { x: tower.pos.x, y: tower.pos.y - 240 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          // Case 1 (R hijacked): 3 harmless lane minions 60px north of hero (y = 740, far from both outer 620 & wall 1040) + 2 attackers hammering wall tower (y = 1010, 210px south of hero)
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
          es[0]!.pos = { x: tower.pos.x, y: hero.pos.y - 60 };
          es[1]!.pos = { x: tower.pos.x - 15, y: hero.pos.y - 50 };
          es[2]!.pos = { x: tower.pos.x + 15, y: hero.pos.y - 50 };
          es[3]!.pos = { x: tower.pos.x - 12, y: tower.pos.y - 30 };
          es[4]!.pos = { x: tower.pos.x + 12, y: tower.pos.y - 30 };
          rHijackCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'R',
          );

          // Case 2 (E hijacked): 2 harmless lane minions north + 1 attacker hammering wall tower
          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
          es[2]!.alive = false;
          es[2]!.hp = 0;
          es[4]!.alive = false;
          es[4]!.hp = 0;
          eHijackCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );

          // Case 3 (Outer edge range): Hero stands 450px north of wall tower (y = 590); 2 attackers hammering wall tower at y = 1010 (420px south -> >360 E range & >380 R range, <= 460 vision & <= range+radius!)
          hero.pos = { x: tower.pos.x, y: tower.pos.y - 450 };
          es[0]!.alive = false;
          es[0]!.hp = 0;
          es[1]!.alive = false;
          es[1]!.hp = 0;
          es[4]!.alive = true;
          es[4]!.hp = es[4]!.maxHp;
          es[3]!.pos = { x: tower.pos.x - 12, y: tower.pos.y - 30 };
          es[4]!.pos = { x: tower.pos.x + 12, y: tower.pos.y - 30 };

          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
          rEdgeCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'R',
          );

          if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
          eEdgeCmd = decideCompanionCommands(ctx, hero).find(
            (c) => c.type === 'cast_skill' && c.slot === 'E',
          );
        },
      }),
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 10 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(rHijackCmd, 'R saves tower past 3 harmless minions').toBeDefined();
    expect(rHijackCmd?.type === 'cast_skill' ? rHijackCmd.targetPos?.y : 0).toBeGreaterThan(950);
    expect(eHijackCmd, 'E saves tower past 2 harmless minions').toBeDefined();
    expect(eHijackCmd?.type === 'cast_skill' ? eHijackCmd.targetPos?.y : 0).toBeGreaterThan(950);
    expect(rEdgeCmd, 'R clamps to castRange for 420px edge tower attackers').toBeDefined();
    expect(eEdgeCmd, 'E clamps to castRange for 420px edge tower attackers').toBeDefined();
  });

  it('Audit R6-6 & R6-7: ranged kiting attacks diving nearestEnemy, Tidebreaker E/Q1 & Nightswallow W/Q pick deterministically across full reach, and Starspark/Wayweaver clamp edge-range Boss Q', () => {
    // 1) R6-6: Ranged Windplume kiting a 90px diver while primaryTarget (tower attacker) is 390px away MUST basic_attack the diver
    {
      const sys = createHeroSystem();
      let checked = false;
      let kiteAttackCmd: SimCommand | undefined;
      let diverId = -1;
      const world = new SimWorld({
        seed: 20261301,
        mode: 'm0_single_lane',
        heroIds: ['ironwall', 'windplume'],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== 'windplume' || ctx.world.phase !== 'wave') return;
            const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!tower || enemies.length < 2) return;
            checked = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            // Hero stands 380px north of M0 tower; e0 attacks tower (primaryTarget, 380px > 315+r reach), e1 dives hero at 90px
            hero.pos = { x: tower.pos.x, y: tower.pos.y - 380 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 999 };
            const towerAttacker = ctx.getUnit(enemies[0]!.id)!;
            const diver = ctx.getUnit(enemies[1]!.id)!;
            towerAttacker.pos = { x: tower.pos.x, y: tower.pos.y - 20 }; // 360px away -> >315+16=331 reach, attacking tower -> primaryTarget!
            towerAttacker.attackRange = 60;
            diver.pos = { x: hero.pos.x, y: hero.pos.y - 90 }; // 90px away -> triggers kite (< 315 * 0.55 = 173)!
            diverId = diver.id;
            kiteAttackCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'basic_attack');
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(kiteAttackCmd, 'Ranged kiting must basic_attack in-range diver').toBeDefined();
      expect(kiteAttackCmd?.type === 'basic_attack' ? kiteAttackCmd.targetId : -1).toBe(diverId);
    }

    // 2) R6-7a: Tidebreaker E hits 375px elite (361..380+r) & Q1 falls back to 150px enemy when primaryTarget is 360px away
    {
      const sys = createHeroSystem();
      let checked = false;
      let edgeECmd: SimCommand | undefined;
      let fallbackQ1Cmd: SimCommand | undefined;
      let q2WhiffCmd: SimCommand | undefined;
      let q2HitCmd: SimCommand | undefined;
      const world = new SimWorld({
        seed: 20261302,
        mode: 'm0_single_lane',
        heroIds: ['ironwall', 'tidebreaker'],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== 'tidebreaker' || ctx.world.phase !== 'wave') return;
            const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!tower || enemies.length < 2) return;
            checked = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: tower.pos.x, y: tower.pos.y - 420 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            const e0 = ctx.getUnit(enemies[0]!.id)!;
            const e1 = ctx.getUnit(enemies[1]!.id)!;

            // Edge E: elite at 375px (> old hardcoded 360, <= TIDEBREAKER_E_RANGE 380)
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
            e0.minionArchetype = 'elite';
            e0.pos = { x: hero.pos.x, y: hero.pos.y - 375 };
            e1.alive = false;
            e1.hp = 0;
            edgeECmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');

            // Fallback Q1: primaryTarget attacking tower at 405px (>250), second minion at 150px north -> MUST cast Q1!
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 999, E: 999, R: 999 };
            e0.minionArchetype = 'melee';
            e0.attackRange = 60;
            e0.pos = { x: tower.pos.x, y: tower.pos.y - 15 }; // 405px south -> primaryTarget
            e1.alive = true;
            e1.hp = e1.maxHp;
            e1.pos = { x: hero.pos.x, y: hero.pos.y - 150 }; // 150px north
            fallbackQ1Cmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'Q');

            // Q2 center-to-center boundary (145px): 155px (>145, <=145+radius) MUST NOT whiff; 140px (<=145) MUST cast!
            e0.alive = false;
            e0.hp = 0;
            e1.pos = { x: hero.pos.x, y: hero.pos.y - 155 };
            q2WhiffCmd = decideCompanionCommands(ctx, hero, { tidebreakerQ2Ready: true }).find(
              (c) => c.type === 'cast_skill' && c.slot === 'Q',
            );
            e1.pos = { x: hero.pos.x, y: hero.pos.y - 140 };
            q2HitCmd = decideCompanionCommands(ctx, hero, { tidebreakerQ2Ready: true }).find(
              (c) => c.type === 'cast_skill' && c.slot === 'Q',
            );
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(edgeECmd, 'Tidebreaker E pulls 375px elite').toBeDefined();
      expect(fallbackQ1Cmd, 'Tidebreaker Q1 casts on in-range enemy when primaryTarget is far').toBeDefined();
      expect(q2WhiffCmd, 'Tidebreaker Q2 must not whiff on 155px enemy beyond 145px center radius').toBeUndefined();
      expect(q2HitCmd, 'Tidebreaker Q2 must cast on 140px enemy inside 145px center radius').toBeDefined();
    }

    // 3) R6-7b: Nightswallow W deterministically picks 10% HP reset target over array-earlier 52% HP target, and Q falls back when primaryTarget is >360px
    {
      const sys = createHeroSystem();
      let checked = false;
      let wCmd: SimCommand | undefined;
      let qFallbackCmd: SimCommand | undefined;
      let lowTargetId = -1;
      const world = new SimWorld({
        seed: 20261303,
        mode: 'm0_single_lane',
        heroIds: ['ironwall', 'nightswallow'],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== 'nightswallow' || ctx.world.phase !== 'wave') return;
            const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!tower || enemies.length < 2) return;
            checked = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: tower.pos.x, y: tower.pos.y - 430 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            const e0 = ctx.getUnit(enemies[0]!.id)!;
            const e1 = ctx.getUnit(enemies[1]!.id)!;

            // W reset target deterministic pick: e0 at 52% HP (earlier in array), e1 at 10% HP (later in array)
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };
            e0.minionArchetype = 'melee';
            e0.pos = { x: hero.pos.x - 120, y: hero.pos.y - 100 };
            e0.hp = Math.floor(e0.maxHp * 0.52);
            e1.minionArchetype = 'melee';
            e1.pos = { x: hero.pos.x + 120, y: hero.pos.y - 100 };
            e1.hp = Math.floor(e1.maxHp * 0.10);
            lowTargetId = e1.id;
            wCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'W');

            // Q fallback: primaryTarget attacking tower at 420px (>360), safe minion e1 at 180px north -> MUST cast Q!
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 999, E: 999, R: 999 };
            e0.attackRange = 60;
            e0.pos = { x: tower.pos.x, y: tower.pos.y - 10 }; // 420px south
            e1.pos = { x: hero.pos.x, y: hero.pos.y - 180 };
            qFallbackCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'Q');
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(wCmd?.type === 'cast_skill' ? wCmd.targetId : -1).toBe(lowTargetId);
      expect(qFallbackCmd, 'Nightswallow Q falls back to in-range enemy').toBeDefined();
    }

    // 4) R6-7c: Starspark Q (380+115) & Wayweaver Q (400+135) clamp castRange to hit solo Boss at 430px (inside 460 vision)
    for (const heroId of ['starspark', 'wayweaver'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      let edgeQCmd: SimCommand | undefined;
      const world = new SimWorld({
        seed: heroId === 'starspark' ? 20261304 : 20261305,
        mode: 'm0_single_lane',
        heroIds: ['ironwall', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== heroId || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length < 1) return;
            checked = true;
            for (let i = 1; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: 600, y: 1000 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 0, W: 999, E: 999, R: 999 };
            const boss = ctx.getUnit(enemies[0]!.id)!;
            boss.kind = 'boss';
            boss.pos = { x: 600, y: 570 }; // 430px north (>380 Starspark Q & >400 Wayweaver Q, inside 460 vision!)
            edgeQCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'Q');
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(edgeQCmd, `${heroId} Q clamps castRange to hit 430px edge Boss`).toBeDefined();
    }
  });

  it('AI-Inspect-1 (seed 20262002): Beacon-rear retreat under dual flankers settles cleanly without high-frequency oscillation', () => {
    const sys = createHeroSystem();
    let initialized = false;
    let prevDir: { x: number; y: number } | null = null;
    let reversals = 0;
    let sampledTicks = 0;

    const world = new SimWorld({
      seed: 20262002,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'duskbell', 'wayweaver'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (hero.heroId !== 'duskbell' || ctx.world.phase !== 'wave') return;
          const beacon = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'beacon');
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (!beacon || enemies.length < 2) return;

          if (!initialized) {
            initialized = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            // Exact wave-6 seed 20262002 dual-flanker Beacon geometry
            hero.pos = { x: beacon.pos.x + 26, y: beacon.pos.y + 31 };
            hero.hp = Math.floor(hero.maxHp * 0.24);
            hero.mana = 0;
          }
          if (sampledTicks >= 60) return;

          // Keep flankers pinned at the two Voronoi-bisector coordinates & hero at <28% HP
          hero.hp = Math.floor(hero.maxHp * 0.24);
          const f0 = ctx.getUnit(enemies[0]!.id);
          const f1 = ctx.getUnit(enemies[1]!.id);
          if (f0) {
            f0.maxHp = 50000;
            f0.hp = 50000;
            f0.pos = { x: beacon.pos.x - 9, y: beacon.pos.y - 71 };
            f0.attackCooldownTicks = 999;
          }
          if (f1) {
            f1.maxHp = 50000;
            f1.hp = 50000;
            f1.pos = { x: beacon.pos.x - 66, y: beacon.pos.y - 25 };
            f1.attackCooldownTicks = 999;
          }

          const cmds = decideCompanionCommands(ctx, hero);
          const move = cmds.find((c) => c.type === 'move');
          if (move?.type === 'move') {
            const len = Math.hypot(move.dir.x, move.dir.y);
            if (len > 0.1) {
              const nd = { x: move.dir.x / len, y: move.dir.y / len };
              if (prevDir && prevDir.x * nd.x + prevDir.y * nd.y < -0.5) {
                reversals += 1;
              }
              prevDir = nd;
            }
          }
          sampledTicks += 1;
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && sampledTicks < 60; i += 1) world.step();
    expect(sampledTicks).toBe(60);
    expect(reversals, 'Beacon-rear retreat must not oscillate back-and-forth under dual flankers').toBeLessThanOrEqual(1);
  });

  it('AI-Inspect-2 (seed 20262001): melee and ranged-approach companions basic_attack an in-range blocker while advancing toward a distant primaryTarget', () => {
    for (const heroId of ['ironwall', 'windplume'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      let attackCmd: SimCommand | undefined;
      let blockerId = -1;

      const world = new SimWorld({
        seed: heroId === 'ironwall' ? 20262001 : 20262011,
        mode: 'm0_single_lane',
        heroIds: ['duskbell', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== heroId || ctx.world.phase !== 'wave') return;
            const tower = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (!tower || enemies.length < 2) return;
            checked = true;
            for (let i = 2; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: tower.pos.x, y: tower.pos.y - 420 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (hero.skillCooldownTicks) hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 999 };
            const towerAttacker = ctx.getUnit(enemies[0]!.id)!;
            const blocker = ctx.getUnit(enemies[1]!.id)!;
            towerAttacker.pos = { x: tower.pos.x, y: tower.pos.y - 15 }; // 405px south -> primaryTarget outside attackReach
            towerAttacker.attackRange = 60;
            // Blocker sits inside effectiveAttackReach (melee: 80px <= 120px; ranged approach: 240px > 173 kite & <= 351 reach)
            blocker.pos = { x: hero.pos.x, y: hero.pos.y - (heroId === 'ironwall' ? 80 : 240) };
            blockerId = blocker.id;
            attackCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'basic_attack');
          },
        }),
      });

      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(attackCmd, `${heroId} must basic_attack in-range blocker while approaching far primaryTarget`).toBeDefined();
      expect(attackCmd?.type === 'basic_attack' ? attackCmd.targetId : -1).toBe(blockerId);
    }
  });

  it('AI-Inspect-3 (seed 20262002): companions hold overlapping hard CC on already-controlled enemies (>=30t) and chain cleanly (<30t) while still silencing stunned dying Splitters', () => {
    // 1) Duskbell E(silence) & R(stun): hold on 53t stunned pack, chain at 20t; still silence stunned dying Splitter!
    {
      const sys = createHeroSystem();
      let checked = false;
      let eWhileStunned: SimCommand | undefined;
      let eChainReady: SimCommand | undefined;
      let rWhileStunned: SimCommand | undefined;
      let rChainReady: SimCommand | undefined;
      let eOnStunnedSplitter: SimCommand | undefined;
      let eOnStunnedBomber: SimCommand | undefined;

      const world = new SimWorld({
        seed: 20262002,
        mode: 'm0_single_lane',
        heroIds: ['tidebreaker', 'duskbell'],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== 'duskbell' || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length < 4) return;
            checked = true;
            for (let i = 4; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: 600, y: 1000 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            const pack = enemies.slice(0, 4).map((e) => ctx.getUnit(e.id)!);
            for (let i = 0; i < pack.length; i += 1) {
              pack[i]!.pos = { x: 600 + (i - 1.5) * 20, y: 820 };
              pack[i]!.statuses = [{ id: `st_${i}`, kind: 'stun', sourceId: 999, remainingTicks: 53, magnitude: 1 }];
            }

            // E held while all 4 enemies have 53t stun left
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
            eWhileStunned = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');
            // R held while all 4 enemies have 53t stun left
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
            rWhileStunned = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'R');

            // Drop stun to 20t (< 30t chain window): BOTH E and R should chain seamlessly!
            for (const e of pack) e.statuses[0]!.remainingTicks = 20;
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
            eChainReady = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
            rChainReady = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'R');

            // Dying Splitter stunned 53t (NOT silenced): Duskbell E MUST STILL silence so death-split is suppressed!
            for (const e of pack) e.statuses[0]!.remainingTicks = 53;
            pack[0]!.eliteAffix = 'splitter';
            pack[0]!.hp = Math.floor(pack[0]!.maxHp * 0.25);
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
            eOnStunnedSplitter = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');

            // Stunned Bomber (53t stun, NOT silenced): Duskbell E MUST STILL silence because stun does NOT stop death-detonation!
            pack[0]!.eliteAffix = undefined;
            pack[0]!.hp = pack[0]!.maxHp;
            pack[0]!.minionArchetype = 'bomber';
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
            eOnStunnedBomber = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');
          },
        }),
      });

      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(eWhileStunned, 'Duskbell E must not waste silence on 53t-stunned pack').toBeUndefined();
      expect(rWhileStunned, 'Duskbell R must not waste stun on 53t-stunned pack').toBeUndefined();
      expect(eChainReady, 'Duskbell E chains cleanly when stun < 30t').toBeDefined();
      expect(rChainReady, 'Duskbell R chains cleanly when stun < 30t').toBeDefined();
      expect(eOnStunnedSplitter, 'Duskbell E still silences stunned dying Splitter').toBeDefined();
      expect(eOnStunnedBomber, 'Duskbell E still silences stunned Bomber to block death detonation').toBeDefined();
    }

    // 1b) Nightswallow E: MUST still silence a 53t-stunned Bomber (death-detonation only suppressed by silence!)
    {
      const sys = createHeroSystem();
      let checked = false;
      let nsEOnStunnedBomber: SimCommand | undefined;
      const world = new SimWorld({
        seed: 20262014,
        mode: 'm0_single_lane',
        heroIds: ['duskbell', 'nightswallow'],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== 'nightswallow' || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length < 1) return;
            checked = true;
            for (let i = 1; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: 600, y: 1000 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 0, R: 999 };
            const bomber = ctx.getUnit(enemies[0]!.id)!;
            bomber.minionArchetype = 'bomber';
            bomber.pos = { x: 600, y: 880 };
            bomber.statuses = [{ id: 'st_bomber', kind: 'stun', sourceId: 999, remainingTicks: 53, magnitude: 1 }];
            nsEOnStunnedBomber = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'E');
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(nsEOnStunnedBomber, 'Nightswallow E still silences stunned Bomber to block death detonation').toBeDefined();
    }

    // 2) Ironwall E(taunt)/R(root) & Wayweaver Q(root)/R(root): hold when all targets already hard-CC'd >= 30t
    for (const heroId of ['ironwall', 'wayweaver'] as const) {
      const sys = createHeroSystem();
      let checked = false;
      let skill1Stunned: SimCommand | undefined;
      let skill1Ready: SimCommand | undefined;
      let skill2Stunned: SimCommand | undefined;
      let skill2Ready: SimCommand | undefined;
      const slot1 = heroId === 'ironwall' ? 'E' : 'Q';
      const slot2 = 'R';

      const world = new SimWorld({
        seed: heroId === 'ironwall' ? 20262012 : 20262013,
        mode: 'm0_single_lane',
        heroIds: ['duskbell', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (checked || hero.heroId !== heroId || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length < 4) return;
            checked = true;
            for (let i = 4; i < enemies.length; i += 1) {
              const extra = ctx.getUnit(enemies[i]!.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
            hero.pos = { x: 600, y: 1000 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            const pack = enemies.slice(0, 4).map((e) => ctx.getUnit(e.id)!);
            for (let i = 0; i < pack.length; i += 1) {
              pack[i]!.pos = { x: 600 + (i - 1.5) * 20, y: 880 };
              pack[i]!.statuses = [{ id: `cc_${i}`, kind: 'stun', sourceId: 999, remainingTicks: 60, magnitude: 1 }];
            }

            hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 999, [slot1]: 0 };
            skill1Stunned = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === slot1);
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
            skill2Stunned = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === slot2);

            for (const e of pack) e.statuses[0]!.remainingTicks = 20;
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 999, [slot1]: 0 };
            skill1Ready = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === slot1);
            hero.skillCooldownTicks = { Q: 999, W: 999, E: 999, R: 0 };
            skill2Ready = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === slot2);
          },
        }),
      });

      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
      expect(checked).toBe(true);
      expect(skill1Stunned, `${heroId} ${slot1} must not overlap 60t stun`).toBeUndefined();
      expect(skill2Stunned, `${heroId} ${slot2} must not overlap 60t stun`).toBeUndefined();
      expect(skill1Ready, `${heroId} ${slot1} chains at 20t`).toBeDefined();
      expect(skill2Ready, `${heroId} ${slot2} chains at 20t`).toBeDefined();
    }
  });

  it('AI-Inspect-4 (seed 20262008): Lanternkeeper never wastes Q heal on full-HP allies or W shield on safe 80% backliners, while still shielding endangered allies', () => {
    const sys = createHeroSystem();
    let checked = false;
    let wOnFullHp: SimCommand | undefined;
    let wOnSafeScratched: SimCommand | undefined;
    let wOnEndangered: SimCommand | undefined;
    let qOnFullHp: SimCommand | undefined;

    const world = new SimWorld({
      seed: 20262008,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'lanternkeeper'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'lanternkeeper' || ctx.world.phase !== 'wave') return;
          const player = ctx.getUnit(ctx.world.playerHeroId);
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
          if (!player || enemies.length < 1) return;
          checked = true;
          for (let i = 1; i < enemies.length; i += 1) {
            const extra = ctx.getUnit(enemies[i]!.id);
            if (extra) {
              extra.alive = false;
              extra.hp = 0;
            }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          hero.pos = { x: 600, y: 1000 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          // Single enemy 350px north of Lanternkeeper; player stands 300px SOUTH (650px away from enemy = completely safe!)
          e0.pos = { x: 600, y: 650 };
          player.pos = { x: 600, y: 1300 };

          // 1) Full HP allies + 1 enemy -> NO W and NO Q
          player.hp = player.maxHp;
          hero.skillCooldownTicks = { Q: 0, W: 0, E: 999, R: 999 };
          const cmdsFull = decideCompanionCommands(ctx, hero);
          wOnFullHp = cmdsFull.find((c) => c.type === 'cast_skill' && c.slot === 'W');
          qOnFullHp = cmdsFull.find((c) => c.type === 'cast_skill' && c.slot === 'Q');

          // 2) Safe backliner at 80% HP standing 650px away from all enemies -> NO W shield waste!
          player.hp = Math.floor(player.maxHp * 0.8);
          hero.skillCooldownTicks = { Q: 999, W: 0, E: 999, R: 999 };
          wOnSafeScratched = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'W');

          // 3) Move same 80% HP ally hero into active combat (220px from enemy, <= 420px danger radius) -> MUST shield with W!
          player.pos = { x: 600, y: 870 };
          wOnEndangered = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === 'W');
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(wOnFullHp, 'Lanternkeeper W must not shield full-HP allies').toBeUndefined();
    expect(qOnFullHp, 'Lanternkeeper Q must not heal full-HP allies vs 1 enemy').toBeUndefined();
    expect(wOnSafeScratched, 'Lanternkeeper W must not waste shield on safe 80% backliner 650px away from enemies').toBeUndefined();
    expect(wOnEndangered, 'Lanternkeeper W must shield 80% ally actively near enemies').toBeDefined();
  });

  it('AI-Inspect-5 (seed 20262001): side-lane companion holds lane against imminent own-lane wave instead of futile adjacent-lane yo-yo circling', () => {
    const sys = createHeroSystem();
    let checked = false;
    let imminentMoveDirX = 999;
    let clearLaneMoveDirX = -999;

    const world = new SimWorld({
      seed: 20262001,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'lanternkeeper'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (checked || hero.heroId !== 'ironwall' || ctx.world.phase !== 'wave') return;
          const leftOuter = ctx.world.units.find(
            (u) => u.alive && u.team === 'ally' && u.kind === 'tower' && u.lane === 'left',
          );
          const midOuter = ctx.world.units.find(
            (u) => u.alive && u.team === 'ally' && u.kind === 'tower' && u.lane === 'mid',
          );
          const leftEnemy = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.kind === 'minion' && u.lane === 'left',
          );
          const midEnemy = ctx.world.units.find(
            (u) => u.alive && u.team === 'enemy' && u.kind === 'minion' && u.lane === 'mid',
          );
          if (!leftOuter || !midOuter || !leftEnemy || !midEnemy) return;
          checked = true;
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.id !== leftEnemy.id && u.id !== midEnemy.id) {
              const extra = ctx.getUnit(u.id);
              if (extra) {
                extra.alive = false;
                extra.hp = 0;
              }
            }
          }

          const liveLeft = ctx.getUnit(leftEnemy.id)!;
          const liveMid = ctx.getUnit(midEnemy.id)!;
          hero.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 35 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          liveMid.pos = { x: midOuter.pos.x, y: midOuter.pos.y - 20 }; // Mid enemy threatens Mid outer (<=460px of Left anchor)

          // Case A: Own Left wave is ALREADY imminent at y=460 (160px north of Left outer y=620) -> MUST hold Left, NOT run off east to Mid!
          liveLeft.pos = { x: leftOuter.pos.x, y: leftOuter.pos.y - 160 };
          const holdCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'move');
          imminentMoveDirX = holdCmd?.type === 'move' ? holdCmd.dir.x : 999;

          // Case B: Own Left lane is genuinely clear (enemy far north at y=120) -> STILL rotates east to help Mid!
          liveLeft.pos = { x: leftOuter.pos.x, y: 120 };
          const helpCmd = decideCompanionCommands(ctx, hero).find((c) => c.type === 'move');
          clearLaneMoveDirX = helpCmd?.type === 'move' ? helpCmd.dir.x : -999;
        },
      }),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !checked; i += 1) world.step();
    expect(checked).toBe(true);
    expect(imminentMoveDirX, 'Must hold Left anchor when own-lane wave is imminent (160px north of outer tower)').toBeLessThanOrEqual(0.1);
    expect(clearLaneMoveDirX, 'Must still rotate to help Mid when own lane is genuinely clear').toBeGreaterThan(0.5);
  });

  it('Audit R7-3: Starspark R, Duskbell E, Nightswallow E, and Ironwall E skip already-interrupted channelers (silence, short <30t stun, living hostile taunt) while ignoring dead taunters', () => {
    const checkHeroInterrupt = (
      heroId: 'starspark' | 'duskbell' | 'nightswallow' | 'ironwall',
      slot: 'R' | 'E',
      statusKind: 'silence' | 'stun_short' | 'taunt_alive' | 'taunt_dead',
      expectedCast: boolean,
    ) => {
      const sys = createHeroSystem();
      let observed: boolean | null = null;
      const world = new SimWorld({
        seed: 20262031,
        mode: 'm0_single_lane',
        heroIds: ['windplume', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 6,
          onCompanionTickBeforeAi(ctx, hero) {
            if (observed !== null || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
            const playerSnap = ctx.world.units.find((u) => u.isPlayer);
            if (enemies.length < 1 || !playerSnap) return;
            for (const extra of enemies.slice(1)) {
              const live = ctx.getUnit(extra.id);
              if (live) { live.alive = false; live.hp = 0; }
            }
            const hexer = ctx.getUnit(enemies[0]!.id)!;
            const player = ctx.getUnit(playerSnap.id)!;
            // Keep far from allied towers so Ironwall E tower-hugger condition does not trigger independently
            hero.pos = { x: 600, y: 700 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: 300, W: 300, E: slot === 'E' ? 0 : 300, R: slot === 'R' ? 0 : 300 };
            hexer.pos = { x: 600, y: 580 }; // 120px north (inside Ironwall E 220, Nightswallow E 180, Duskbell E 360, Starspark R 460)
            hexer.minionArchetype = 'healer';
            hexer.name = '夜潮蚀塔使';
            hexer.maxHp = 5000;
            hexer.hp = 5000;
            if (statusKind === 'silence') {
              hexer.statuses = [{ id: 'cc_sil', kind: 'silence', sourceId: player.id, remainingTicks: 60, magnitude: 1 }];
            } else if (statusKind === 'stun_short') {
              hexer.statuses = [{ id: 'cc_st', kind: 'stun', sourceId: player.id, remainingTicks: 10, magnitude: 1 }];
            } else if (statusKind === 'taunt_alive') {
              player.alive = true;
              player.hp = player.maxHp;
              hexer.statuses = [{ id: 'cc_ta', kind: 'taunt', sourceId: player.id, remainingTicks: 60, magnitude: 1 }];
            } else {
              player.alive = false;
              player.hp = 0;
              hexer.statuses = [{ id: 'cc_td', kind: 'taunt', sourceId: player.id, remainingTicks: 60, magnitude: 1 }];
            }
            ctx.spawnZone({
              team: 'enemy',
              sourceId: hexer.id,
              pos: { ...hexer.pos },
              radius: 75,
              remainingTicks: 75,
              totalTicks: 75,
              color: 0xff3b30,
              label: '蚀塔咏唱',
              isDangerToPlayer: true,
            });
            const cmds = decideCompanionCommands(ctx, hero);
            observed = cmds.some((c) => c.type === 'cast_skill' && c.slot === slot);
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 4 * SIM_TICK_RATE && observed === null; i += 1) world.step();
      expect(observed, `${heroId} ${slot} vs ${statusKind}`).toBe(expectedCast);
    };

    checkHeroInterrupt('starspark', 'R', 'silence', false);
    checkHeroInterrupt('starspark', 'R', 'stun_short', false);
    checkHeroInterrupt('starspark', 'R', 'taunt_alive', false);
    checkHeroInterrupt('starspark', 'R', 'taunt_dead', true);
    checkHeroInterrupt('duskbell', 'E', 'stun_short', false);
    checkHeroInterrupt('duskbell', 'E', 'taunt_alive', false);
    checkHeroInterrupt('duskbell', 'E', 'taunt_dead', true);
    checkHeroInterrupt('nightswallow', 'E', 'stun_short', false);
    checkHeroInterrupt('nightswallow', 'E', 'taunt_alive', false);
    checkHeroInterrupt('nightswallow', 'E', 'taunt_dead', true);
    checkHeroInterrupt('ironwall', 'E', 'silence', false);
    checkHeroInterrupt('ironwall', 'E', 'stun_short', false);
    checkHeroInterrupt('ironwall', 'E', 'taunt_alive', false);
    checkHeroInterrupt('ironwall', 'E', 'taunt_dead', true);
  });

  it('Audit R7-4: stunned larger cluster does NOT mask a valid uncontrolled cluster for Duskbell R, Starspark R, or Wayweaver Q', () => {
    const checkFallbackCluster = (
      heroId: 'duskbell' | 'starspark' | 'wayweaver',
      slot: 'R' | 'Q',
      ccCount: number,
      freeCount: number,
      ccKind: 'stun' | 'root',
      ccTicks: number,
    ) => {
      const sys = createHeroSystem();
      let castTargetX: number | null | undefined;
      const world = new SimWorld({
        seed: 20262032,
        mode: 'm0_single_lane',
        heroIds: ['windplume', heroId],
        hooks: createCompanionHooks(sys, {
          companionStartLevel: 12,
          onCompanionTickBeforeAi(ctx, hero) {
            if (castTargetX !== undefined || ctx.world.phase !== 'wave') return;
            const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
            if (enemies.length < 1) return;
            const template = ctx.getUnit(enemies[0]!.id)!;
            const internalUnits = (world as unknown as { units: UnitState[]; unitById: Map<number, UnitState>; nextEntityId: number });
            for (const extra of enemies) {
              const live = ctx.getUnit(extra.id);
              if (live) { live.alive = false; live.hp = 0; }
            }
            const spawnDummy = (x: number, y: number, ccd: boolean) => {
              const id = (internalUnits.nextEntityId ?? 9500) + 1;
              internalUnits.nextEntityId = id + 1;
              const u: UnitState = {
                ...template,
                id,
                pos: { x, y },
                vel: { x: 0, y: 0 },
                hp: 3000,
                maxHp: 3000,
                alive: true,
                minionArchetype: 'melee',
                statuses: ccd ? [{ id: `cc_${id}`, kind: ccKind, sourceId: 1, remainingTicks: ccTicks, magnitude: 1 }] : [],
              };
              internalUnits.units.push(u);
              internalUnits.unitById.set(id, u);
            };
            // West cluster (x=340, y=680, 260px west): larger, ALL already CC'd (far from allied outer tower y=1140)
            for (let i = 0; i < ccCount; i += 1) spawnDummy(335 + (i % 3) * 5, 680, true);
            // East cluster (x=860, y=680, 260px east, 520px apart from west): smaller, ALL uncontrolled!
            for (let i = 0; i < freeCount; i += 1) spawnDummy(855 + (i % 3) * 5, 680, false);

            hero.pos = { x: 600, y: 680 };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: slot === 'Q' ? 0 : 300, W: 300, E: 300, R: slot === 'R' ? 0 : 300 };
            const cast = decideCompanionCommands(ctx, hero).find((c) => c.type === 'cast_skill' && c.slot === slot);
            castTargetX = cast && cast.type === 'cast_skill' && cast.targetPos ? cast.targetPos.x : null;
          },
        }),
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 4 * SIM_TICK_RATE && castTargetX === undefined; i += 1) world.step();
      expect(castTargetX, `${heroId} ${slot} should target east uncontrolled cluster (x~860)`).not.toBeNull();
      expect(castTargetX!).toBeGreaterThan(760);
    };

    checkFallbackCluster('duskbell', 'R', 5, 4, 'stun', 60);
    checkFallbackCluster('starspark', 'R', 6, 5, 'stun', 95);
    checkFallbackCluster('wayweaver', 'Q', 3, 2, 'root', 60);
  });

  it('Audit R7-5: Wayweaver Q accounts for 21t delay in CC overlap guard; Windplume R/Q & Ironwall R use SSOT hero definition geometry', () => {
    // 1) Wayweaver Q delay (21t + 30t = 51t guard): root(40) SHOULD cast Q, root(55) MUST hold Q
    let wwCastAt40: boolean | null = null;
    let wwCastAt55: boolean | null = null;
    const wwSys = createHeroSystem();
    const wwWorld = new SimWorld({
      seed: 20262033,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'wayweaver'],
      hooks: createCompanionHooks(wwSys, {
        companionStartLevel: 12,
        onCompanionTickBeforeAi(ctx, hero) {
          if (wwCastAt40 !== null || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          if (enemies.length < 2) return;
          for (const extra of enemies.slice(2)) {
            const live = ctx.getUnit(extra.id);
            if (live) { live.alive = false; live.hp = 0; }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          hero.pos = { x: 600, y: 1000 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          hero.skillCooldownTicks = { Q: 0, W: 300, E: 300, R: 300 };
          e0.pos = { x: 590, y: 760 };
          e1.pos = { x: 610, y: 760 };
          e0.statuses = [{ id: 'r1', kind: 'root', sourceId: 1, remainingTicks: 40, magnitude: 1 }];
          e1.statuses = [{ id: 'r2', kind: 'root', sourceId: 1, remainingTicks: 40, magnitude: 1 }];
          wwCastAt40 = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'Q');
          e0.statuses = [{ id: 'r1', kind: 'root', sourceId: 1, remainingTicks: 55, magnitude: 1 }];
          e1.statuses = [{ id: 'r2', kind: 'root', sourceId: 1, remainingTicks: 55, magnitude: 1 }];
          wwCastAt55 = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'Q');
        },
      }),
    });
    wwWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && wwCastAt40 === null; i += 1) wwWorld.step();
    expect(wwCastAt40, 'Wayweaver Q (21t delay) should chain onto root(40)').toBe(true);
    expect(wwCastAt55, 'Wayweaver Q (21t delay) must still hold onto root(55)').toBe(false);

    // 2) Windplume R (860 range, 70 halfWidth) & Q (430 range)
    let wpRCastFarBoss: boolean | null = null;
    let wpRCastWidePair: boolean | null = null;
    let wpQCast400: boolean | null = null;
    const wpSys = createHeroSystem();
    const wpWorld = new SimWorld({
      seed: 20262034,
      mode: 'm0_single_lane',
      heroIds: ['ironwall', 'windplume'],
      hooks: createCompanionHooks(wpSys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (wpRCastFarBoss !== null || ctx.world.phase !== 'wave') return;
          const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          if (enemies.length < 2) return;
          for (const extra of enemies.slice(2)) {
            const live = ctx.getUnit(extra.id);
            if (live) { live.alive = false; live.hp = 0; }
          }
          const e0 = ctx.getUnit(enemies[0]!.id)!;
          const e1 = ctx.getUnit(enemies[1]!.id)!;
          hero.pos = { x: 600, y: 1200 };
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          // Boss at 720px (> old 650, <= real 860)
          e1.alive = false; e1.hp = 0;
          e0.kind = 'boss';
          e0.minionArchetype = undefined;
          e0.pos = { x: 600, y: 480 };
          hero.skillCooldownTicks = { Q: 300, W: 300, E: 300, R: 0 };
          wpRCastFarBoss = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R');

          // Two zero-radius minions with perp=64px (> old 57.5, <= real 70)
          e0.kind = 'minion'; e0.minionArchetype = 'melee'; e0.radius = 0; e0.pos = { x: 600, y: 900 };
          e1.alive = true; e1.hp = e1.maxHp; e1.radius = 0; e1.pos = { x: 664, y: 800 };
          wpRCastWidePair = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R');

          // Q at 400px (> old 350, <= real 430)
          e1.alive = false; e1.hp = 0;
          e0.radius = 14; e0.pos = { x: 600, y: 800 };
          hero.skillCooldownTicks = { Q: 0, W: 300, E: 300, R: 300 };
          wpQCast400 = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'Q');
        },
      }),
    });
    wpWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && wpRCastFarBoss === null; i += 1) wpWorld.step();
    expect(wpRCastFarBoss, 'Windplume R should hit Boss at 720px (<= 860)').toBe(true);
    expect(wpRCastWidePair, 'Windplume R should cover pair at perp=64px (<= 70)').toBe(true);
    expect(wpQCast400, 'Windplume Q should cast at 400px (<= 430)').toBe(true);
  });

  it('Audit Next-AI-1: Nightswallow never R-dives an unsilenced bomber and holds Q when E is ready & bomber threatens an ally/tower', () => {
    let rOnUnsilenced: boolean | null = null;
    let rOnSilenced: boolean | null = null;
    let qHeldNearTowerWithE: boolean | null = null;
    let qCastInOpenSpace: boolean | null = null;
    const sys = createHeroSystem();
    const world = new SimWorld({
      seed: 20262035,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'nightswallow'],
      hooks: createCompanionHooks(sys, {
        companionStartLevel: 6,
        onCompanionTickBeforeAi(ctx, hero) {
          if (rOnUnsilenced !== null || ctx.world.phase !== 'wave') return;
          const towerSnap = ctx.world.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
          const enemies = ctx.world.units.filter((u) => u.alive && u.team !== hero.team && u.kind === 'minion');
          const playerSnap = ctx.world.units.find((u) => u.isPlayer);
          if (!towerSnap || enemies.length < 1 || !playerSnap) return;
          for (const extra of enemies.slice(1)) {
            const live = ctx.getUnit(extra.id);
            if (live) { live.alive = false; live.hp = 0; }
          }
          const bomber = ctx.getUnit(enemies[0]!.id)!;
          const player = ctx.getUnit(playerSnap.id)!;
          player.pos = { x: 200, y: 1700 }; // keep player far away from bomber
          bomber.minionArchetype = 'bomber';
          bomber.name = '黯火自爆体';
          bomber.maxHp = 400;
          bomber.hp = 180; // 45% HP (below both 72% priority and 50% general R threshold)
          bomber.pos = { x: towerSnap.pos.x, y: towerSnap.pos.y - 85 }; // inside 135px blast radius of tower
          hero.pos = { x: towerSnap.pos.x, y: towerSnap.pos.y + 215 }; // 300px south of bomber (>180 E, <=360 Q, <=380 R)
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;

          // 1) E on cooldown + unsilenced bomber -> MUST NOT R-dive into explosion
          bomber.statuses = [];
          hero.skillCooldownTicks = { Q: 300, W: 300, E: 300, R: 0 };
          rOnUnsilenced = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R');

          // 2) Same bomber once silenced -> R execute allowed!
          bomber.statuses = [{ id: 'sil_b', kind: 'silence', sourceId: hero.id, remainingTicks: 60, magnitude: 1 }];
          rOnSilenced = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'R');

          // 3) E ready + unsilenced bomber at 85px from tower (300px from hero) -> hold Q so hero closes to E-silence instead of popping bomber on tower
          bomber.statuses = [];
          hero.skillCooldownTicks = { Q: 0, W: 300, E: 0, R: 300 };
          qHeldNearTowerWithE = !decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'Q');

          // 4) E ready + unsilenced bomber in open space (>250px from tower/beacon/allies) -> safe to Q from range!
          bomber.pos = { x: 600, y: 500 };
          hero.pos = { x: 600, y: 800 }; // 300px away
          qCastInOpenSpace = decideCompanionCommands(ctx, hero).some((c) => c.type === 'cast_skill' && c.slot === 'Q');
        },
      }),
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 4 * SIM_TICK_RATE && rOnUnsilenced === null; i += 1) world.step();
    expect(rOnUnsilenced, 'Must NOT R-dive an unsilenced bomber').toBe(false);
    expect(rOnSilenced, 'Should allow R execute on a silenced bomber').toBe(true);
    expect(qHeldNearTowerWithE, 'Should hold Q on unsilenced bomber hugging allied tower while E is ready').toBe(true);
    expect(qCastInOpenSpace, 'May safely cast Q on unsilenced bomber isolated in open lane').toBe(true);
  });
});
