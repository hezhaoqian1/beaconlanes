import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type ProjectileState,
  type SimContext,
  type SimEvent,
  type SimWorldView,
  type StatusEffect,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../../contracts';
import { createRng } from '../../core/rng';
import { SimWorld } from '../../core/world';
import {
  WINDPLUME_E_BOSS_DAMAGE_CAPS,
  WINDPLUME_E_SPECIAL_ARMOR_PEN,
  WINDPLUME_MAX_STACKS,
  WINDPLUME_PIERCE_FLASH_TICKS,
  WINDPLUME_PIERCE_VFX_TICKS,
  WINDPLUME_R_BONUS_MULT,
  WINDPLUME_R_SNIPE_FLASH_TICKS,
  WINDPLUME_R_SNIPE_VFX_TICKS,
  WINDPLUME_R_TAILWIND_TICKS,
  WINDPLUME_STACK_DURATION_TICKS,
  WINDPLUME_W_DASH_DISTANCE,
  WINDPLUME_W_RANGE_BONUS,
  WINDPLUME_W_RANGE_BUFF_TICKS,
  castWindplumeSkill,
  computeWindplumeEPreview,
  computeWindplumeQPreview,
  computeWindplumeRPreview,
  computeWindplumeWPreview,
  createHeroSystem,
  createWindplumeRuntimeState,
  getXpToNextLevel,
  onWindplumeBasicAttack,
  syncHeroUnitStats,
  tickWindplume,
} from '../index';

interface MockWorldHarness {
  ctx: SimContext;
  units: UnitState[];
  projectiles: ProjectileState[];
  zones: ZoneEffectState[];
  events: SimEvent[];
  damageRequests: DamageRequest[];
  economy: {
    gold: number;
    totalEarned: number;
    lastWaveInterest: number;
    kills: number;
    lastHits: number;
  };
  advanceTick: (ticks?: number) => void;
}

function makeWindplumeHero(id: EntityId, pos: Vec2, level = 1): UnitState {
  const def = getHeroDefinition('windplume');
  const hero: UnitState = {
    id,
    kind: 'hero',
    team: 'ally',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: def.baseStats.radius,
    hp: def.baseStats.maxHp,
    maxHp: def.baseStats.maxHp,
    shield: 0,
    mana: def.baseStats.maxMana,
    maxMana: def.baseStats.maxMana,
    attackDamage: def.baseStats.attackDamage,
    abilityPower: 0,
    armor: def.baseStats.armor,
    magicResist: def.baseStats.magicResist,
    attackSpeed: def.baseStats.attackSpeed,
    attackRange: def.baseStats.attackRange,
    moveSpeed: def.baseStats.moveSpeed,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x4ade80,
    name: def.name,
    heroId: 'windplume',
    silhouette: 'bow',
    isPlayer: true,
    level,
    xp: 0,
    xpToNext: getXpToNextLevel(level),
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 1, W: 1, E: 0, R: 0 },
    items: [],
  };
  syncHeroUnitStats(hero);
  hero.hp = hero.maxHp;
  hero.mana = hero.maxMana;
  return hero;
}

function makeEnemy(
  id: EntityId,
  pos: Vec2,
  overrides: Partial<UnitState> = {},
): UnitState {
  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 16,
    hp: 600,
    maxHp: 600,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 20,
    abilityPower: 0,
    armor: 20,
    magicResist: 10,
    attackSpeed: 1,
    attackRange: 60,
    moveSpeed: 110,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x5b3a82,
    name: '夜潮步卒',
    minionArchetype: 'melee',
    bountyGold: 20,
    bountyXp: 50,
    ...overrides,
  };
}

function createMockHarness(initialUnits: UnitState[], startGold = 1500): MockWorldHarness {
  let tick = 0;
  let nextId = 1000;
  const units = initialUnits;
  const projectiles: ProjectileState[] = [];
  const zones: ZoneEffectState[] = [];
  const events: SimEvent[] = [];
  const damageRequests: DamageRequest[] = [];
  const economy = {
    gold: startGold,
    totalEarned: startGold,
    lastWaveInterest: 0,
    kills: 0,
    lastHits: 0,
  };

  const world: SimWorldView = {
    seed: 42,
    get tick() {
      return tick;
    },
    phase: 'wave',
    wave: 1,
    maxWaves: 20,
    phaseRemainingTicks: 3600,
    mapWidth: 1200,
    mapHeight: 1600,
    activeLanes: ['left', 'mid', 'right'],
    laneWaypoints: { left: [], mid: [], right: [] },
    beaconId: 999,
    playerHeroId: units[0]?.id ?? 1,
    units,
    projectiles,
    zones,
    economy,
  };

  const rng = createRng(42);

  const ctx: SimContext = {
    world,
    rng,
    applyDamage(req: DamageRequest): number {
      damageRequests.push(req);
      const target = units.find((u) => u.id === req.targetId);
      if (!target || !target.alive) return 0;
      if (target.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
        return 0;
      }
      const armor =
        req.damageType === 'physical'
          ? Math.max(0, target.armor - (req.armorPen ?? 0))
          : req.damageType === 'magic'
            ? Math.max(0, target.magicResist - (req.magicPen ?? 0))
            : 0;
      const mult = req.damageType === 'true' ? 1 : 100 / (100 + armor);
      const dealt = req.amount * mult;
      target.hp = Math.max(0, target.hp - dealt);
      if (target.hp <= 0) {
        target.alive = false;
      }
      return dealt;
    },
    applyHeal(_sourceId, targetId, amount) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive) return 0;
      const before = target.hp;
      target.hp = Math.min(target.maxHp, target.hp + amount);
      return target.hp - before;
    },
    applyStatus(targetId, effect: Omit<StatusEffect, 'id'>) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive) return;
      target.statuses.push({ ...effect, id: `st_${nextId++}` });
    },
    displaceUnit(unitId, delta) {
      const unit = units.find((u) => u.id === unitId);
      if (!unit || !unit.alive || unit.kind === 'tower' || unit.kind === 'beacon') return;
      const minX = Math.min(unit.radius, world.mapWidth / 2);
      const maxX = Math.max(minX, world.mapWidth - unit.radius);
      const minY = Math.min(unit.radius, world.mapHeight / 2);
      const maxY = Math.max(minY, world.mapHeight - unit.radius);
      unit.pos.x = Math.min(maxX, Math.max(minX, unit.pos.x + delta.x));
      unit.pos.y = Math.min(maxY, Math.max(minY, unit.pos.y + delta.y));
    },
    spawnProjectile(spec) {
      const id = nextId++;
      projectiles.push({ ...spec, id });
      return id;
    },
    spawnZone(spec) {
      const id = nextId++;
      zones.push({ ...spec, id });
      return id;
    },
    emitEvent(ev) {
      events.push(ev);
    },
    getUnit(id) {
      return units.find((u) => u.id === id);
    },
    getUnitsInRadius(pos, radius, team) {
      return units.filter(
        (u) =>
          u.alive &&
          (team === undefined || u.team === team) &&
          Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius,
      );
    },
    addGold(delta, reason) {
      economy.gold += delta;
      if (delta > 0) economy.totalEarned += delta;
      events.push({ type: 'gold_change', tick, delta, total: economy.gold, reason });
    },
  };

  return {
    ctx,
    units,
    projectiles,
    zones,
    events,
    damageRequests,
    economy,
    advanceTick(ticks = 1) {
      for (let i = 0; i < ticks; i += 1) {
        tick += 1;
        for (const u of units) {
          if (u.skillCooldownTicks) {
            for (const slot of ['Q', 'W', 'E', 'R'] as const) {
              if (u.skillCooldownTicks[slot] > 0) {
                u.skillCooldownTicks[slot] -= 1;
              }
            }
          }
        }
      }
    },
  };
}

describe('Windplume (风翎) full kit, leveling, and HeroModuleHooks behavior', () => {
  it('levels hero across 1/2/4/6/9/12/15 milestones and enforces unlock, mana, and NaN locks', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 1);
    const enemy = makeEnemy(2, { x: 600, y: 1000 });
    const harness = createMockHarness([hero, enemy]);
    const sys = createHeroSystem();

    // Level 1: E and R are locked; insufficient mana & NaN mana also block Q
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(false);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R', enemy.pos)).toBe(false);
    hero.mana = 10;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', enemy.pos)).toBe(false);
    hero.mana = Number.NaN;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', enemy.pos)).toBe(false);
    hero.mana = hero.maxMana;

    // Grant XP step by step through 2, 4, 6, 9, 12, 15
    const gainTo = (targetLevel: number) => {
      let total = 0;
      for (let lv = hero.level ?? 1; lv < targetLevel; lv += 1) {
        total += getXpToNextLevel(lv);
      }
      return sys.grantXp(hero, total, harness.ctx);
    };

    expect(gainTo(2).newLevel).toBe(2);
    expect(hero.skillRanks).toEqual({ Q: 1, W: 1, E: 1, R: 0 });
    expect(harness.events.some((e) => e.type === 'level_up' && e.newLevel === 2)).toBe(true);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(true);

    expect(gainTo(4).newLevel).toBe(4);
    expect(hero.skillRanks).toEqual({ Q: 2, W: 2, E: 1, R: 0 });

    expect(gainTo(6).newLevel).toBe(6);
    expect(hero.skillRanks).toEqual({ Q: 2, W: 2, E: 1, R: 1 });
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R', enemy.pos)).toBe(true);

    expect(gainTo(9).newLevel).toBe(9);
    expect(hero.skillRanks).toEqual({ Q: 3, W: 3, E: 2, R: 1 });

    expect(gainTo(12).newLevel).toBe(12);
    expect(hero.skillRanks).toEqual({ Q: 3, W: 3, E: 2, R: 2 });

    expect(gainTo(15).newLevel).toBe(15);
    expect(hero.xp).toBe(0);
    expect(hero.xpToNext).toBe(0);
    expect(sys.grantXp(hero, 9999, harness.ctx).leveledUp).toBe(false);
  });

  it('passive rewards real kiting (standing still does NOT refresh 4s timer; moving >=18px refreshes) and fires 4th-shot piercing arrow', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 1);
    const front = makeEnemy(2, { x: 600, y: 1020 }, { hp: 2000, maxHp: 2000 });
    const back = makeEnemy(3, { x: 600, y: 920 }, { hp: 2000, maxHp: 2000 });
    const harness = createMockHarness([hero, front, back]);
    const sys = createHeroSystem();

    const baseAs = hero.attackSpeed;
    const baseMs = hero.moveSpeed;

    // 1st shot starts the 4.0s wind timer (0 -> 1 stack)
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    const hit1 = sys.onHeroBasicAttack(harness.ctx, hero, front);
    expect(hit1?.windStacks).toBe(1);
    expect(hit1?.kited).toBe(false);
    expect(hero.attackSpeed).toBeGreaterThan(baseAs);
    expect(hero.moveSpeed).toBeGreaterThan(baseMs);

    // Wait 2.0s while standing still, then fire 2nd shot -> stacks rise to 2, but timer MUST NOT refresh!
    for (let t = 0; t < 2 * SIM_TICK_RATE; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    const hit2 = sys.onHeroBasicAttack(harness.ctx, hero, front);
    expect(hit2?.windStacks).toBe(2);
    expect(hit2?.kited).toBe(false);
    expect(sys.getWindplumeSnapshot(hero.id).windRemainingSeconds).toBeCloseTo(2.0, 1);

    // Wait 1.0s more (1.0s remaining), then kite sideways 25px and fire 3rd shot -> full refresh back to 4.0s!
    for (let t = 0; t < 1 * SIM_TICK_RATE; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    hero.pos.x += 25;
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(sys.getWindplumeSnapshot(hero.id).kiteReady).toBe(true);
    const hit3 = sys.onHeroBasicAttack(harness.ctx, hero, front);
    expect(hit3?.kited).toBe(true);
    expect(hit3?.windStacks).toBe(3);
    expect(sys.getWindplumeSnapshot(hero.id).windRemainingSeconds).toBeCloseTo(4.0, 1);
    expect(sys.getWindplumeSnapshot(hero.id).nextShotIsPiercing).toBe(true);

    // 4th shot triggers piercing arrow hitting BOTH front and back enemies with visual projectile damage=0
    const backHpBefore = back.hp;
    const hit4 = sys.onHeroBasicAttack(harness.ctx, hero, front);
    expect(hit4?.triggeredPiercingShot).toBe(true);
    expect(hit4?.piercingHitIds).toContain(front.id);
    expect(hit4?.piercingHitIds).toContain(back.id);
    expect(back.hp).toBeLessThan(backHpBefore);
    expect(harness.projectiles.every((p) => p.damage === 0)).toBe(true);

    // Cap at 6 stacks
    for (let i = 0; i < 6; i += 1) {
      sys.onHeroBasicAttack(harness.ctx, hero, front);
    }
    expect(sys.getWindplumeSnapshot(hero.id).windStacks).toBe(WINDPLUME_MAX_STACKS);

    // Idle for 4 seconds -> wind stacks decay cleanly to 0
    for (let t = 0; t < 4 * SIM_TICK_RATE; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(sys.getWindplumeSnapshot(hero.id).windStacks).toBe(0);
    expect(hero.attackSpeed).toBeCloseTo(baseAs, 5);
  });

  it('Q fan volley spawns 5 visual arrows (damage=0), slows living targets, and applies 35% repeat-hit attenuation', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 1);
    const bigBoss = makeEnemy(2, { x: 600, y: 1120 }, {
      kind: 'boss',
      radius: 44,
      hp: 5000,
      maxHp: 5000,
      armor: 0,
    });
    const harness = createMockHarness([hero, bigBoss]);
    const sys = createHeroSystem();

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', bigBoss.pos)).toBe(true);
    expect(harness.projectiles).toHaveLength(5);
    expect(harness.projectiles.every((p) => p.damage === 0)).toBe(true);

    expect(harness.damageRequests.length).toBeGreaterThanOrEqual(3);
    for (const req of harness.damageRequests) {
      expect(req.sourceKind).toBe('skill');
      expect(req.originPos).toEqual({ x: hero.pos.x, y: hero.pos.y });
    }
    const firstAmt = harness.damageRequests[0]?.amount ?? 0;
    const secondAmt = harness.damageRequests[1]?.amount ?? 0;
    expect(secondAmt).toBeCloseTo(firstAmt * 0.35, 5);
    expect(bigBoss.statuses.some((s) => s.kind === 'slow')).toBe(true);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', bigBoss.pos)).toBe(false);
  });

  it('W kite step dashes 240px (clamped to map), knocks back only surviving divers, and grants +45 range for 2s', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 1);
    const diver = makeEnemy(2, { x: 600, y: 1150 }, { name: '黯火自爆体', minionArchetype: 'bomber' });
    const fragile = makeEnemy(3, { x: 640, y: 1180 }, { hp: 10, maxHp: 100 });
    const harness = createMockHarness([hero, diver, fragile]);
    const sys = createHeroSystem();

    const baseRange = hero.attackRange;
    const diverStartY = diver.pos.y;
    const fragileStartX = fragile.pos.x;

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W', { x: 600, y: 1500 })).toBe(true);
    expect(hero.pos.y).toBeCloseTo(1200 + WINDPLUME_W_DASH_DISTANCE, 2);
    expect(diver.pos.y).toBeLessThan(diverStartY - 30);
    expect(diver.statuses.some((s) => s.kind === 'slow')).toBe(true);
    // Killed enemy must not be displaced or slowed after death
    expect(fragile.alive).toBe(false);
    expect(fragile.pos.x).toBe(fragileStartX);
    expect(fragile.statuses).toHaveLength(0);
    const cycloneZone = harness.zones.find((z) => z.label === '回风气旋');
    expect(cycloneZone?.slowMagnitude).toBeCloseTo(0.35, 5);

    // Root blocks W dash cleanly
    hero.skillCooldownTicks!.W = 0;
    hero.mana = hero.maxMana;
    hero.statuses.push({
      id: 'root_1',
      kind: 'root',
      sourceId: 99,
      remainingTicks: 60,
      magnitude: 1,
    });
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W', { x: 600, y: 900 })).toBe(false);
    hero.statuses = [];

    // W never knocks back tower/beacon structures
    const enemyTower = makeEnemy(9, { x: hero.pos.x, y: hero.pos.y - 40 }, {
      kind: 'tower',
      hp: 2000,
      maxHp: 2000,
    });
    harness.units.push(enemyTower);
    const towerY = enemyTower.pos.y;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W', { x: 600, y: 1500 })).toBe(true);
    expect(enemyTower.pos.y).toBe(towerY);

    expect(hero.attackRange).toBeCloseTo(baseRange + WINDPLUME_W_RANGE_BONUS, 4);
    for (let t = 0; t < 2 * SIM_TICK_RATE; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(hero.attackRange).toBeCloseTo(baseRange, 4);

    // Map boundary clamping on dash near south edge
    hero.pos.y = 1550;
    hero.skillCooldownTicks!.W = 0;
    hero.mana = hero.maxMana;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W', { x: 600, y: 2000 })).toBe(true);
    expect(hero.pos.y).toBeLessThanOrEqual(harness.ctx.world.mapHeight - hero.radius);
  });

  it('E hunter focus scales at Rank 1 (Lv2) & Rank 2 (Lv9) with universal high-HP caps and anti-flying/anti-siege flat armor pen', () => {
    // Rank 1 (Lv2): 3.0% max HP, universal cap 60, +18 flat armor pen vs flying/siege
    const heroLv2 = makeWindplumeHero(1, { x: 600, y: 1200 }, 2);
    const flyingLv2 = makeEnemy(2, { x: 600, y: 1000 }, {
      flying: true,
      minionArchetype: 'flying',
      hp: 1000,
      maxHp: 1000,
      armor: 30,
    });
    const bossLv2 = makeEnemy(3, { x: 650, y: 1000 }, {
      kind: 'boss',
      hp: 10000,
      maxHp: 10000,
      armor: 30,
    });
    const harnessLv2 = createMockHarness([heroLv2, flyingLv2, bossLv2]);
    const sysLv2 = createHeroSystem();
    expect(sysLv2.hooks.onHeroSkillCast?.(harnessLv2.ctx, heroLv2, 'E')).toBe(true);
    sysLv2.onHeroBasicAttack(harnessLv2.ctx, heroLv2, flyingLv2);
    const flyingLv2Phys = harnessLv2.damageRequests.find(
      (r) => r.targetId === flyingLv2.id && r.damageType === 'physical',
    );
    const flyingLv2PenComp = harnessLv2.damageRequests.find(
      (r) => r.targetId === flyingLv2.id && r.damageType === 'true',
    );
    expect(flyingLv2Phys?.amount).toBeCloseTo(30, 4);
    expect(flyingLv2Phys?.armorPen).toBe(WINDPLUME_E_SPECIAL_ARMOR_PEN[0]);
    // P1-2: basic-attack body also receives exact +18 flat armor pen compensation against flying targets
    const expectedPenCompLv2 =
      heroLv2.attackDamage * (100 / (100 + (30 - WINDPLUME_E_SPECIAL_ARMOR_PEN[0]!)) - 100 / (100 + 30));
    expect(flyingLv2PenComp?.amount).toBeCloseTo(expectedPenCompLv2, 4);
    sysLv2.onHeroBasicAttack(harnessLv2.ctx, heroLv2, bossLv2);
    expect(
      harnessLv2.damageRequests.find((r) => r.targetId === bossLv2.id && r.damageType === 'physical')
        ?.amount,
    ).toBe(WINDPLUME_E_BOSS_DAMAGE_CAPS[0]);

    // Rank 2 (Lv9): 4.5% max HP, universal cap 85 (applies to bosses AND high-HP non-boss elites), +28 flat armor pen vs flying/siege
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 9);
    const flying = makeEnemy(2, { x: 600, y: 1000 }, {
      flying: true,
      minionArchetype: 'flying',
      hp: 1000,
      maxHp: 1000,
      armor: 30,
    });
    const siege = makeEnemy(3, { x: 620, y: 1000 }, {
      minionArchetype: 'siege',
      hp: 1000,
      maxHp: 1000,
      armor: 35,
    });
    const boss = makeEnemy(4, { x: 650, y: 1000 }, {
      kind: 'boss',
      hp: 10000,
      maxHp: 10000,
      armor: 30,
    });
    const lateElite = makeEnemy(5, { x: 680, y: 1000 }, {
      kind: 'minion',
      minionArchetype: 'elite',
      hp: 3200,
      maxHp: 3200,
      armor: 35,
    });
    const harness = createMockHarness([hero, flying, siege, boss, lateElite]);
    const sys = createHeroSystem();

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(true);
    expect(sys.getWindplumeSnapshot(hero.id).eBuffRemainingSeconds).toBeCloseTo(6, 1);

    sys.onHeroBasicAttack(harness.ctx, hero, flying);
    const flyingReq = harness.damageRequests.find(
      (r) => r.targetId === flying.id && r.damageType === 'physical',
    );
    expect(flyingReq?.amount).toBeCloseTo(45, 4);
    expect(flyingReq?.armorPen).toBe(WINDPLUME_E_SPECIAL_ARMOR_PEN[1]);
    expect(
      harness.damageRequests.some((r) => r.targetId === flying.id && r.damageType === 'true' && r.amount > 0),
    ).toBe(true);

    sys.onHeroBasicAttack(harness.ctx, hero, siege);
    const siegeReq = harness.damageRequests.find(
      (r) => r.targetId === siege.id && r.damageType === 'physical',
    );
    expect(siegeReq?.amount).toBeCloseTo(45, 4);
    expect(siegeReq?.armorPen).toBe(WINDPLUME_E_SPECIAL_ARMOR_PEN[1]);
    expect(
      harness.damageRequests.some((r) => r.targetId === siege.id && r.damageType === 'true' && r.amount > 0),
    ).toBe(true);

    sys.onHeroBasicAttack(harness.ctx, hero, boss);
    const bossReq = harness.damageRequests.find(
      (r) => r.targetId === boss.id && r.damageType === 'physical',
    );
    expect(bossReq?.amount).toBe(WINDPLUME_E_BOSS_DAMAGE_CAPS[1]);

    // 4th shot piercing line against siege also carries E special armor pen (+28)
    sys.onHeroBasicAttack(harness.ctx, hero, siege);
    const pierceSiegeReqs = harness.damageRequests.filter(
      (r) => r.targetId === siege.id && r.damageType === 'physical',
    );
    expect(pierceSiegeReqs.every((r) => r.armorPen === WINDPLUME_E_SPECIAL_ARMOR_PEN[1])).toBe(true);

    // Non-boss late-wave elite (3200 HP -> uncapped 144) must also respect the 85 per-hit cap
    sys.onHeroBasicAttack(harness.ctx, hero, lateElite);
    const eliteReq = harness.damageRequests.find(
      (r) => r.targetId === lateElite.id && r.damageType === 'physical',
    );
    expect(eliteReq?.amount).toBe(WINDPLUME_E_BOSS_DAMAGE_CAPS[1]);
  });

  it('R piercing lance deals +20% bonus vs flying or >450px targets and grants immediate Lv12 ally tailwind haste', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1400 }, 12);
    const ally = makeWindplumeHero(10, { x: 600, y: 1150 }, 6);
    const nearGround = makeEnemy(2, { x: 600, y: 1200 }, { armor: 0, hp: 2000, maxHp: 2000 });
    const farGround = makeEnemy(3, { x: 600, y: 800 }, { armor: 0, hp: 2000, maxHp: 2000 });
    const nearFlying = makeEnemy(4, { x: 600, y: 1250 }, {
      flying: true,
      minionArchetype: 'flying',
      armor: 0,
      hp: 2000,
      maxHp: 2000,
    });
    const harness = createMockHarness([hero, ally, nearGround, farGround, nearFlying]);
    const sys = createHeroSystem();

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R', { x: 600, y: 600 })).toBe(true);
    expect(harness.projectiles.every((p) => p.damage === 0)).toBe(true);

    const nearReq = harness.damageRequests.find((r) => r.targetId === nearGround.id);
    const farReq = harness.damageRequests.find((r) => r.targetId === farGround.id);
    const flyReq = harness.damageRequests.find((r) => r.targetId === nearFlying.id);
    for (const req of [nearReq, farReq, flyReq]) {
      expect(req?.sourceKind).toBe('skill');
      expect(req?.originPos).toEqual({ x: hero.pos.x, y: hero.pos.y });
    }
    const nearDmg = nearReq?.amount ?? 0;
    const farDmg = farReq?.amount ?? 0;
    const flyDmg = flyReq?.amount ?? 0;

    expect(nearDmg).toBeGreaterThan(0);
    expect(farDmg).toBeCloseTo(nearDmg * 1.2, 4);
    expect(flyDmg).toBeCloseTo(nearDmg * 1.2, 4);

    // Immediate haste on cast, and ticking across multiple pulses NEVER stacks duplicate haste entries
    expect(sys.getWindplumeSnapshot(hero.id).activeTailwinds).toBe(1);
    expect(ally.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
    for (let t = 0; t < 45; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(ally.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);

    // Tailwind expires cleanly after remaining duration
    for (let t = 0; t < 4 * SIM_TICK_RATE; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(sys.getWindplumeSnapshot(hero.id).activeTailwinds).toBe(0);
  });

  it('clears personal buffs on death while still expiring persistent zones, and preserves dynamic buffs across level-up and shop actions', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 12);
    const enemy = makeEnemy(2, { x: 600, y: 1120 }, { hp: 3000, maxHp: 3000, bountyXp: 3000 });
    const harness = createMockHarness([hero, enemy], 2000);
    const sys = createHeroSystem();
    const baseRange = hero.attackRange;

    // Activate W (+45 range & cyclone), build 2 wind stacks, then buy item & level up via kill -> W range & wind stacks MUST stay intact
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W', { x: 600, y: 1400 })).toBe(true);
    sys.onHeroBasicAttack(harness.ctx, hero, enemy);
    expect(hero.attackRange).toBeCloseTo(baseRange + WINDPLUME_W_RANGE_BONUS, 4);

    expect(sys.hooks.onBuyItem?.(harness.ctx, hero, 'breaker_greatsword')).toBe(true);
    expect(hero.attackRange).toBeCloseTo(baseRange + WINDPLUME_W_RANGE_BONUS, 4);

    // SimWorld grants XP before onHeroKill; grantXp preserves W range & onHeroKill never double-grants XP
    sys.grantXp(hero, 3000, harness.ctx);
    const levelAfterGrant = hero.level;
    const xpAfterGrant = hero.xp;
    expect(levelAfterGrant).toBeGreaterThan(12);
    expect(hero.attackRange).toBeCloseTo(baseRange + WINDPLUME_W_RANGE_BONUS, 4);
    sys.hooks.onHeroKill?.(harness.ctx, hero, enemy, true);
    expect(hero.level).toBe(levelAfterGrant);
    expect(hero.xp).toBe(xpAfterGrant);
    expect(hero.attackRange).toBeCloseTo(baseRange + WINDPLUME_W_RANGE_BONUS, 4);

    // Verify all 7 derived combat stats from contracts.ts v1.1 synced onto UnitState
    expect(hero.armorPen).toBe(18);
    expect(hero.hpRegen).toBeGreaterThan(0);
    expect(hero.manaRegen).toBeGreaterThan(0);
    expect(hero.cooldownReduction).toBeGreaterThanOrEqual(0);
    expect(hero.lifeSteal).toBeGreaterThanOrEqual(0);
    expect(hero.magicPen).toBeGreaterThanOrEqual(0);
    expect(hero.tenacity).toBeGreaterThanOrEqual(0);

    // Verify breaker_greatsword flat armor pen (+18) applies on skill cast
    enemy.pos.y = hero.pos.y - 180;
    hero.skillCooldownTicks!.Q = 0;
    const reqsBeforeQ = harness.damageRequests.length;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', enemy.pos)).toBe(true);
    expect(harness.damageRequests.length).toBeGreaterThan(reqsBeforeQ);
    const lastDmg = harness.damageRequests[harness.damageRequests.length - 1];
    expect(lastDmg?.armorPen).toBe(18);

    // Fractional sub-1 HP & lethal 0 HP must NOT be healed back up to 1 during 60Hz ticks
    hero.hp = 0.5;
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(hero.hp).toBeCloseTo(0.5, 6);
    hero.hp = 0;
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(hero.hp).toBe(0);

    // Hero dies (even with NaN hp) -> personal buffs & attackCounter reset, dead NaN hp -> 0,
    // AND active W cyclone stays alive (count === 1) before expiring while dead
    hero.alive = false;
    hero.hp = Number.NaN;
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(hero.hp).toBe(0);
    expect(hero.attackRange).toBeCloseTo(baseRange, 4);
    expect(sys.getWindplumeSnapshot(hero.id).windStacks).toBe(0);
    expect(sys.getWindplumeSnapshot(hero.id).shotsUntilPiercing).toBe(4);
    expect(sys.getWindplumeSnapshot(hero.id).activeCyclones).toBe(1);
    expect(sys.onHeroBasicAttack(harness.ctx, hero, enemy)?.windStacks).toBe(0);

    for (let t = 0; t < 3 * SIM_TICK_RATE; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(sys.getWindplumeSnapshot(hero.id).activeCyclones).toBe(0);

    // Respawning at fountain far from death spot must NOT grant free kiteReady
    hero.alive = true;
    hero.hp = hero.maxHp;
    hero.pos.x = 100;
    hero.pos.y = 100;
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(sys.getWindplumeSnapshot(hero.id).kiteReady).toBe(false);
  });

  it('buys/crafts and sells items via HeroModuleHooks and updates hero stats immediately', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 1);
    const harness = createMockHarness([hero], 1200);
    const sys = createHeroSystem();
    const baseAd = hero.attackDamage;

    expect(sys.hooks.onBuyItem?.(harness.ctx, hero, 'iron_blade')).toBe(true);
    expect(harness.economy.gold).toBe(900);
    expect(hero.items).toEqual(['iron_blade']);
    expect(hero.attackDamage).toBeCloseTo(baseAd + 14, 4);

    expect(sys.hooks.onBuyItem?.(harness.ctx, hero, 'gale_recurve')).toBe(true);
    expect(harness.economy.gold).toBe(50);
    expect(hero.items).toEqual(['gale_recurve']);
    expect(hero.attackDamage).toBeCloseTo(baseAd + 24, 4);

    expect(sys.hooks.onSellItem?.(harness.ctx, hero, 0)).toBe(true);
    expect(harness.economy.gold).toBe(855);
    expect(hero.items).toEqual([]);
    expect(hero.attackDamage).toBeCloseTo(baseAd, 4);
  });

  it('computes 1:1 tactical previews (Q/W/E/R), emits pure-visual pierce & R-snipe telemetry zones, and guards NaN/root/control/invuln/beast boundaries', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 12);
    const allyHero = makeWindplumeHero(10, { x: 600, y: 1020 }, 6);
    const closeBoss = makeEnemy(2, { x: 600, y: 1120 }, {
      kind: 'boss',
      radius: 44,
      hp: 4000,
      maxHp: 4000,
      armor: 20,
    });
    const nearFlying = makeEnemy(3, { x: 635, y: 950 }, {
      flying: true,
      minionArchetype: 'flying',
      hp: 1500,
      maxHp: 1500,
      armor: 20,
    });
    const nearSiege = makeEnemy(4, { x: 565, y: 970 }, {
      minionArchetype: 'siege',
      hp: 2500,
      maxHp: 2500,
      armor: 30,
    });
    const farSniperTarget = makeEnemy(5, { x: 600, y: 650 }, {
      hp: 2000,
      maxHp: 2000,
      armor: 20,
    }); // dist 550 >= 450 -> R bonus
    const invulnEnemy = makeEnemy(6, { x: 600, y: 1080 }, {
      hp: 1000,
      maxHp: 1000,
      statuses: [{ id: 'inv_wp', kind: 'invulnerable', sourceId: 6, remainingTicks: 180, magnitude: 1 }],
    });
    const dormantBeast = makeEnemy(7, { x: 780, y: 1200 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    }); // dist 180 > 115 lair proximity -> skipped by self-centered E/W
    const units = [hero, allyHero, closeBoss, nearFlying, nearSiege, farSniperTarget, invulnEnemy, dormantBeast];

    // 1) Q preview: multi-arrow shotgun on closeBoss, pierces up to 3 enemies per ray (invulnerable consumes a pierce slot without taking damage)
    const qPrev = computeWindplumeQPreview(hero, units, closeBoss.pos);
    expect(qPrev.canCast).toBe(true);
    expect(qPrev.rayDirs).toHaveLength(5);
    expect(qPrev.maxArrowsOnSingleTarget).toBeGreaterThanOrEqual(3);
    expect(qPrev.totalTargetIds).toContain(closeBoss.id);
    expect(qPrev.totalTargetIds).not.toContain(invulnEnemy.id);

    // Column of 4 enemies along center ray: invulnerable frontliner consumes slot 0, 2nd & 3rd get pierced (0.8 / 0.64), 4th beyond 3-target pierce cap is NOT hit
    const colInvuln = makeEnemy(60, { x: 600, y: 1120 }, {
      radius: 16,
      statuses: [{ id: 'inv_blk', kind: 'invulnerable', sourceId: 60, remainingTicks: 180, magnitude: 1 }],
    });
    const colSecond = makeEnemy(61, { x: 600, y: 1020 }, { radius: 16, armor: 0, hp: 2000, maxHp: 2000 });
    const colThird = makeEnemy(62, { x: 600, y: 920 }, { radius: 16, armor: 0, hp: 2000, maxHp: 2000 });
    const colFourth = makeEnemy(63, { x: 600, y: 820 }, { radius: 16, armor: 0, hp: 2000, maxHp: 2000 });
    const colUnits = [hero, colInvuln, colSecond, colThird, colFourth];
    const qPiercePrev = computeWindplumeQPreview(hero, colUnits, colSecond.pos);
    expect(qPiercePrev.totalTargetIds).toEqual([61, 62]);
    expect(qPiercePrev.targetHits.find((t) => t.targetId === 61)?.multiplier).toBeCloseTo(0.8, 2);
    expect(qPiercePrev.targetHits.find((t) => t.targetId === 62)?.multiplier).toBeCloseTo(0.64, 2);

    // Live Q cast matches computeWindplumeQPreview 1:1 on the exact same 4-enemy column
    const colHarness = createMockHarness(colUnits);
    const colSys = createHeroSystem();
    expect(colSys.hooks.onHeroSkillCast?.(colHarness.ctx, hero, 'Q', colSecond.pos)).toBe(true);
    const hit61 = colHarness.damageRequests.find((r) => r.targetId === 61);
    const hit62 = colHarness.damageRequests.find((r) => r.targetId === 62);
    const hit63 = colHarness.damageRequests.find((r) => r.targetId === 63);
    expect(hit61?.amount).toBeCloseTo(qPiercePrev.singleArrowDamage * 0.8, 4);
    expect(hit62?.amount).toBeCloseTo(qPiercePrev.singleArrowDamage * 0.64, 4);
    expect(hit63).toBeUndefined();
    hero.skillCooldownTicks!.Q = 0;
    hero.mana = hero.maxMana;

    // 2) W preview: playBounds clamping, cyclone hits closeBoss (dist 80 <= 125) & excludes invuln/dormantBeast, root blocks W
    const wPrev = computeWindplumeWPreview(hero, units, { x: 600, y: 1700 }, 1200, 1800, {
      minX: 460,
      maxX: 740,
      minY: 137,
      maxY: 1380,
    });
    expect(wPrev.canCast).toBe(true);
    expect(wPrev.blockedByRoot).toBe(false);
    expect(wPrev.endPos.y).toBe(1380 - hero.radius);
    expect(wPrev.boostedAttackRange).toBeCloseTo(hero.attackRange + WINDPLUME_W_RANGE_BONUS, 4);
    expect(wPrev.cycloneHitTargetIds).toEqual([closeBoss.id]);
    expect(wPrev.knockbackPreviews).toHaveLength(1);
    expect(wPrev.willRefreshWindStacks).toBe(true);

    hero.statuses.push({ id: 'rt_wp', kind: 'root', sourceId: 2, remainingTicks: 60, magnitude: 1 });
    const wRooted = computeWindplumeWPreview(hero, units, { x: 600, y: 1500 });
    expect(wRooted.blockedByRoot).toBe(true);
    expect(wRooted.canCast).toBe(false);
    hero.statuses = [];

    // 3) E preview: effectiveAttackReach (315px) includes closeBoss/nearFlying/nearSiege, excludes farSniperTarget/invuln/dormantBeast
    const ePrev = computeWindplumeEPreview(hero, units);
    expect(ePrev.canCast).toBe(true);
    expect(ePrev.unlocked).toBe(true);
    expect(ePrev.inRangeTargetIds).toEqual([closeBoss.id, nearFlying.id, nearSiege.id]);
    expect(ePrev.specialPenTargetIds).toEqual([nearFlying.id, nearSiege.id]);
    expect(ePrev.highHpCapTargetIds).toEqual([closeBoss.id, nearSiege.id]);
    expect(ePrev.specialArmorPen).toBe(WINDPLUME_E_SPECIAL_ARMOR_PEN[1]);
    expect(ePrev.perHitCap).toBe(WINDPLUME_E_BOSS_DAMAGE_CAPS[1]);

    // 4) R preview: Lv12 hits corridor targets, tags flying + >=450px bonus targets & allyHero tailwind
    const rPrev = computeWindplumeRPreview(hero, units, { x: 600, y: 500 });
    expect(rPrev.canCast).toBe(true);
    expect(rPrev.createsTailwind).toBe(true);
    expect(rPrev.hitTargetIds).toEqual([closeBoss.id, nearFlying.id, nearSiege.id, farSniperTarget.id]);
    expect(rPrev.bonusTargetIds).toEqual([nearFlying.id, farSniperTarget.id]);
    expect(rPrev.tailwindAllyIds).toEqual([hero.id, allyHero.id]);
    expect(rPrev.bonusDamage).toBeCloseTo(rPrev.baseDamage * WINDPLUME_R_BONUS_MULT, 4);

    const lv6Hero = makeWindplumeHero(90, { x: 600, y: 1200 }, 6);
    const rPrevLv6 = computeWindplumeRPreview(lv6Hero, units, { x: 600, y: 500 });
    expect(rPrevLv6.createsTailwind).toBe(false);
    expect(rPrevLv6.tailwindAllyIds).toEqual([]);

    // 5) Live 4th-shot '贯风穿刺' & R '长风远狙' pure-visual zones + snapshot telemetry
    const harness = createMockHarness(units);
    const sys = createHeroSystem();
    for (let i = 0; i < 4; i += 1) {
      sys.onHeroBasicAttack(harness.ctx, hero, closeBoss);
    }
    const pierceZone = harness.zones.find((z) => z.label === '贯风穿刺');
    expect(pierceZone).toBeDefined();
    expect(pierceZone?.remainingTicks).toBe(WINDPLUME_PIERCE_VFX_TICKS);
    expect(pierceZone?.dps).toBeUndefined();
    expect(pierceZone?.detonateDamage).toBeUndefined();
    expect(pierceZone?.slowMagnitude).toBeUndefined();

    const snapPierce = sys.getWindplumeSnapshot(hero.id);
    expect(snapPierce.lastPierceHitCount).toBeGreaterThanOrEqual(1);
    expect(snapPierce.pierceFlashRemainingSeconds).toBeCloseTo(
      WINDPLUME_PIERCE_FLASH_TICKS / SIM_TICK_RATE,
      2,
    );
    expect(snapPierce.bonusAttackSpeedPercent).toBeGreaterThan(0);
    expect(snapPierce.bonusMoveSpeedPercent).toBeGreaterThan(0);

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R', { x: 600, y: 500 })).toBe(true);
    const snipeZone = harness.zones.find((z) => z.label === '长风远狙');
    expect(snipeZone).toBeDefined();
    expect(snipeZone?.remainingTicks).toBe(WINDPLUME_R_SNIPE_VFX_TICKS);
    expect(snipeZone?.dps).toBeUndefined();
    expect(snipeZone?.detonateDamage).toBeUndefined();
    expect(snipeZone?.slowMagnitude).toBeUndefined();
    const snapR = sys.getWindplumeSnapshot(hero.id);
    expect(snapR.lastRHitCount).toBe(4);
    expect(snapR.lastRBonusHitCount).toBe(2);
    expect(snapR.rSummaryFlashRemainingSeconds).toBeCloseTo(
      WINDPLUME_R_SNIPE_FLASH_TICKS / SIM_TICK_RATE,
      2,
    );
    expect(snapR.tailwindRemainingSeconds).toBeCloseTo(4.0, 2);

    // 6) Defensive guards: NaN coords, stun control lock, Lv1 locked E/R
    const nanEnemy = makeEnemy(88, { x: Number.NaN, y: Number.NaN });
    expect(computeWindplumeQPreview(hero, [hero, nanEnemy], { x: 600, y: 900 }).totalTargetIds).toEqual([]);
    expect(computeWindplumeWPreview(hero, [hero, nanEnemy], { x: 600, y: 1500 }).cycloneHitTargetIds).toEqual([]);
    expect(computeWindplumeEPreview(hero, [hero, nanEnemy]).inRangeTargetIds).toEqual([]);
    expect(computeWindplumeRPreview(hero, [hero, nanEnemy], { x: 600, y: 500 }).hitTargetIds).toEqual([]);

    const nanHero = makeWindplumeHero(89, { x: Number.NaN, y: Number.NaN }, 12);
    const nanW = computeWindplumeWPreview(nanHero, [nanHero, closeBoss], { x: 600, y: 1500 });
    expect(Number.isFinite(nanW.endPos.x)).toBe(true);
    expect(Number.isFinite(nanW.endPos.y)).toBe(true);
    expect(computeWindplumeQPreview(nanHero, [nanHero, closeBoss]).totalTargetIds).toEqual([]);
    expect(computeWindplumeEPreview(nanHero, [nanHero, closeBoss]).inRangeTargetIds).toEqual([]);
    expect(computeWindplumeRPreview(nanHero, [nanHero, closeBoss]).hitTargetIds).toEqual([]);

    const stunnedHero = makeWindplumeHero(91, { x: 600, y: 1200 }, 12);
    stunnedHero.statuses.push({ id: 'st_wp', kind: 'stun', sourceId: 2, remainingTicks: 30, magnitude: 1 });
    expect(computeWindplumeQPreview(stunnedHero, units).canCast).toBe(false);
    expect(computeWindplumeWPreview(stunnedHero, units).canCast).toBe(false);
    expect(computeWindplumeEPreview(stunnedHero, units).canCast).toBe(false);
    expect(computeWindplumeRPreview(stunnedHero, units).canCast).toBe(false);

    const lv1Hero = makeWindplumeHero(92, { x: 600, y: 1200 }, 1);
    expect(computeWindplumeEPreview(lv1Hero, units).unlocked).toBe(false);
    expect(computeWindplumeEPreview(lv1Hero, units).canCast).toBe(false);
    expect(computeWindplumeRPreview(lv1Hero, units).unlocked).toBe(false);
    expect(computeWindplumeRPreview(lv1Hero, units).canCast).toBe(false);
  });

  it('[P1-3] skips same-tick decrements for cyclones, tailwinds, windDecayTicks, wRangeBuffTicks, and eBuffTicks without deadlocking static ticks', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 12);
    const enemy = makeEnemy(2, { x: 600, y: 1150 }, { hp: 5000, maxHp: 5000 });
    const harness = createMockHarness([hero, enemy]);
    const state = createWindplumeRuntimeState();
    const expectedCycloneTicks = Math.round(2.5 * SIM_TICK_RATE);
    const expectedEBuffTicks = 6 * SIM_TICK_RATE;

    // Advance to tick 100 and cast W (hits enemy -> starts windDecay, wRangeBuff, cyclone), E, and Lv12 R (tailwind)
    harness.advanceTick(100);
    expect(castWindplumeSkill(harness.ctx, hero, 'W', state, 0, 0, { x: 600, y: 1500 })).toBe(true);
    expect(castWindplumeSkill(harness.ctx, hero, 'E', state, 0, 0)).toBe(true);
    expect(castWindplumeSkill(harness.ctx, hero, 'R', state, 0, 0, { x: 600, y: 800 })).toBe(true);

    // Same-tick tickWindplume (SimWorld Step 2 -> Step 3 at tick 100): must NOT decrement any newly created/refreshed timer or zone
    tickWindplume(harness.ctx, hero, state);
    expect(state.windDecayTicks).toBe(WINDPLUME_STACK_DURATION_TICKS);
    expect(state.wRangeBuffTicks).toBe(WINDPLUME_W_RANGE_BUFF_TICKS);
    expect(state.eBuffTicks).toBe(expectedEBuffTicks);
    expect(state.cyclones).toHaveLength(1);
    expect(state.cyclones[0]!.remainingTicks).toBe(expectedCycloneTicks);
    expect(state.tailwinds).toHaveLength(1);
    expect(state.tailwinds[0]!.remainingTicks).toBe(WINDPLUME_R_TAILWIND_TICKS);
    expect(state.tailwinds[0]!.pulseCountdown).toBe(15);
    expect(state.windDecayUpdatedTick).toBe(-1);
    expect(state.wRangeBuffUpdatedTick).toBe(-1);
    expect(state.eBuffUpdatedTick).toBe(-1);

    // Next tick (tick 101): every timer and persistent zone decrements by exactly 1
    harness.advanceTick(1);
    tickWindplume(harness.ctx, hero, state);
    expect(state.windDecayTicks).toBe(WINDPLUME_STACK_DURATION_TICKS - 1);
    expect(state.wRangeBuffTicks).toBe(WINDPLUME_W_RANGE_BUFF_TICKS - 1);
    expect(state.eBuffTicks).toBe(expectedEBuffTicks - 1);
    expect(state.cyclones[0]!.remainingTicks).toBe(expectedCycloneTicks - 1);
    expect(state.tailwinds[0]!.remainingTicks).toBe(WINDPLUME_R_TAILWIND_TICKS - 1);
    expect(state.tailwinds[0]!.pulseCountdown).toBe(14);

    // Standing-still basic attack and non-empty Q hit (refreshTimer === false) must NOT pause windDecayTicks on same tick
    harness.advanceTick(1);
    state.movedSinceLastAttack = 0;
    const decayBeforeStandingHit = state.windDecayTicks;
    onWindplumeBasicAttack(harness.ctx, hero, enemy, state);
    tickWindplume(harness.ctx, hero, state);
    expect(state.windDecayTicks).toBe(decayBeforeStandingHit - 1);

    harness.advanceTick(1);
    enemy.pos = { x: hero.pos.x, y: hero.pos.y - 120 };
    const decayBeforeQHit = state.windDecayTicks;
    expect(castWindplumeSkill(harness.ctx, hero, 'Q', state, 0, 0, enemy.pos)).toBe(true);
    tickWindplume(harness.ctx, hero, state);
    expect(state.windDecayTicks).toBe(decayBeforeQHit - 1);

    // Kited basic attack (>=18px) DOES refresh windDecayTicks and guards same-tick decrement
    harness.advanceTick(1);
    state.movedSinceLastAttack = 25;
    onWindplumeBasicAttack(harness.ctx, hero, enemy, state);
    tickWindplume(harness.ctx, hero, state);
    expect(state.windDecayTicks).toBe(WINDPLUME_STACK_DURATION_TICKS);

    // Static-tick robustness across all 5 guarded timers & zones: calling tickWindplume twice without advancing tick never deadlocks
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    hero.mana = hero.maxMana;
    state.cyclones = [];
    state.tailwinds = [];
    expect(castWindplumeSkill(harness.ctx, hero, 'W', state, 0, 0, { x: hero.pos.x, y: hero.pos.y + 240 })).toBe(true);
    expect(castWindplumeSkill(harness.ctx, hero, 'E', state, 0, 0)).toBe(true);
    expect(castWindplumeSkill(harness.ctx, hero, 'R', state, 0, 0, { x: hero.pos.x, y: hero.pos.y - 300 })).toBe(true);
    tickWindplume(harness.ctx, hero, state); // 1st call on same tick skips decrement once & resets guards to -1
    expect(state.windDecayTicks).toBe(WINDPLUME_STACK_DURATION_TICKS);
    expect(state.wRangeBuffTicks).toBe(WINDPLUME_W_RANGE_BUFF_TICKS);
    expect(state.eBuffTicks).toBe(expectedEBuffTicks);
    expect(state.cyclones[0]!.remainingTicks).toBe(expectedCycloneTicks);
    expect(state.tailwinds[0]!.remainingTicks).toBe(WINDPLUME_R_TAILWIND_TICKS);
    tickWindplume(harness.ctx, hero, state); // 2nd static-tick call decrements every guarded timer & zone cleanly
    expect(state.windDecayTicks).toBe(WINDPLUME_STACK_DURATION_TICKS - 1);
    expect(state.wRangeBuffTicks).toBe(WINDPLUME_W_RANGE_BUFF_TICKS - 1);
    expect(state.eBuffTicks).toBe(expectedEBuffTicks - 1);
    expect(state.cyclones[0]!.remainingTicks).toBe(expectedCycloneTicks - 1);
    expect(state.tailwinds[0]!.remainingTicks).toBe(WINDPLUME_R_TAILWIND_TICKS - 1);

    // Companion Step-3b cast (AFTER onHeroTick on tick T): next tick T+1 decrements normally (no +1 extra tick)
    harness.advanceTick(1);
    tickWindplume(harness.ctx, hero, state);
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    hero.mana = hero.maxMana;
    state.cyclones = [];
    state.tailwinds = [];
    expect(castWindplumeSkill(harness.ctx, hero, 'W', state, 0, 0, { x: hero.pos.x, y: hero.pos.y - 240 })).toBe(true);
    expect(castWindplumeSkill(harness.ctx, hero, 'E', state, 0, 0)).toBe(true);
    expect(castWindplumeSkill(harness.ctx, hero, 'R', state, 0, 0, { x: hero.pos.x, y: hero.pos.y - 300 })).toBe(true);
    harness.advanceTick(1);
    tickWindplume(harness.ctx, hero, state);
    expect(state.wRangeBuffTicks).toBe(WINDPLUME_W_RANGE_BUFF_TICKS - 1);
    expect(state.eBuffTicks).toBe(expectedEBuffTicks - 1);
    expect(state.cyclones[0]!.remainingTicks).toBe(expectedCycloneTicks - 1);
    expect(state.tailwinds[0]!.remainingTicks).toBe(WINDPLUME_R_TAILWIND_TICKS - 1);

    // Death on the same tick as W/E/R resets personal *UpdatedTick to -1 while lingering cyclone & tailwind still skip same-tick decrement
    const hero2 = makeWindplumeHero(20, { x: 600, y: 1200 }, 12);
    const enemy2 = makeEnemy(21, { x: 600, y: 1150 }, { hp: 5000, maxHp: 5000 });
    const harness2 = createMockHarness([hero2, enemy2]);
    const state2 = createWindplumeRuntimeState();
    harness2.advanceTick(10);
    expect(castWindplumeSkill(harness2.ctx, hero2, 'W', state2, 0, 0, { x: 600, y: 1500 })).toBe(true);
    expect(castWindplumeSkill(harness2.ctx, hero2, 'E', state2, 0, 0)).toBe(true);
    expect(castWindplumeSkill(harness2.ctx, hero2, 'R', state2, 0, 0, { x: 600, y: 800 })).toBe(true);
    hero2.alive = false;
    hero2.hp = 0;
    tickWindplume(harness2.ctx, hero2, state2);
    expect(state2.windDecayUpdatedTick).toBe(-1);
    expect(state2.wRangeBuffUpdatedTick).toBe(-1);
    expect(state2.eBuffUpdatedTick).toBe(-1);
    expect(state2.cyclones[0]!.remainingTicks).toBe(expectedCycloneTicks);
    expect(state2.tailwinds[0]!.remainingTicks).toBe(WINDPLUME_R_TAILWIND_TICKS);

    // Persistent zones still expire after exact full duration while dead
    for (let t = 1; t <= WINDPLUME_R_TAILWIND_TICKS; t += 1) {
      harness2.advanceTick(1);
      tickWindplume(harness2.ctx, hero2, state2);
    }
    expect(state2.cyclones).toHaveLength(0);
    expect(state2.tailwinds).toHaveLength(0);

    // Real SimWorld Step 2 -> Step 3 -> Step 6 parity: W cyclone and +45 range buff match SimWorld zone lifetime frame-for-frame
    const worldHeroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks: worldHeroSys.hooks,
    });
    const playerId = world.getWorldView().playerHeroId;
    const baseHero = world.getWorldView().units.find((u) => u.id === playerId)!;
    const baseRange = baseHero.attackRange;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: playerId,
      slot: 'W',
      targetPos: { x: baseHero.pos.x, y: baseHero.pos.y - 240 },
    });
    world.step();
    expect(worldHeroSys.getWindplumeSnapshot(playerId).wRangeBuffRemainingSeconds).toBeCloseTo(2.0, 2);
    expect(worldHeroSys.getWindplumeSnapshot(playerId).activeCyclones).toBe(1);
    expect(world.getWorldView().zones.find((z) => z.label === '回风气旋')?.remainingTicks).toBe(
      expectedCycloneTicks,
    );

    for (let t = 1; t <= WINDPLUME_W_RANGE_BUFF_TICKS - 1; t += 1) {
      world.step();
    }
    expect(world.getWorldView().units.find((u) => u.id === playerId)!.attackRange).toBeCloseTo(
      baseRange + WINDPLUME_W_RANGE_BONUS,
      4,
    );
    world.step(); // exact 120th tick
    expect(world.getWorldView().units.find((u) => u.id === playerId)!.attackRange).toBeCloseTo(
      baseRange,
      4,
    );
    expect(worldHeroSys.getWindplumeSnapshot(playerId).wRangeBuffRemainingSeconds).toBe(0);

    // Advance to tick 149 (1 tick before cyclone expires): SimWorld zone and HUD activeCyclones both stay alive
    for (let t = WINDPLUME_W_RANGE_BUFF_TICKS + 1; t <= expectedCycloneTicks - 1; t += 1) {
      world.step();
    }
    expect(world.getWorldView().zones.find((z) => z.label === '回风气旋')?.remainingTicks).toBe(1);
    expect(worldHeroSys.getWindplumeSnapshot(playerId).activeCyclones).toBe(1);

    world.step(); // exact 150th tick: both expire together
    expect(world.getWorldView().zones.find((z) => z.label === '回风气旋')).toBeUndefined();
    expect(worldHeroSys.getWindplumeSnapshot(playerId).activeCyclones).toBe(0);

    // onMatchReset clears runtime state cleanly
    worldHeroSys.hooks.onMatchReset?.();
    expect(worldHeroSys.getWindplumeSnapshot(playerId).activeCyclones).toBe(0);
    expect(worldHeroSys.getWindplumeSnapshot(playerId).eBuffRemainingSeconds).toBe(0);

    // Real Lv12 SimWorld parity: R tailwind corridor (240 ticks), +25% haste status, visual '顺风加速带' zones, and E buff (360 ticks)
    const lv12Sys = createHeroSystem();
    let lv12Applied = false;
    const lv12World = new SimWorld({
      seed: 20261202,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks: {
        ...lv12Sys.hooks,
        onHeroTick(ctx, u) {
          if (!lv12Applied && u.isPlayer) {
            let totalXp = 0;
            for (let lv = u.level ?? 1; lv < 12; lv += 1) {
              totalXp += getXpToNextLevel(lv);
            }
            lv12Sys.grantXp(u, totalXp, ctx);
            u.hp = u.maxHp;
            u.mana = u.maxMana;
            lv12Applied = true;
          }
          return lv12Sys.hooks.onHeroTick?.(ctx, u);
        },
      },
    });
    lv12World.step(); // apply Lv12 during prep before casting
    const lv12Id = lv12World.getWorldView().playerHeroId;
    const lv12HeroBefore = lv12World.getWorldView().units.find((u) => u.id === lv12Id)!;
    lv12World.enqueueCommand({ type: 'cast_skill', heroId: lv12Id, slot: 'E' });
    lv12World.enqueueCommand({
      type: 'cast_skill',
      heroId: lv12Id,
      slot: 'R',
      targetPos: { x: lv12HeroBefore.pos.x, y: lv12HeroBefore.pos.y - 400 },
    });
    lv12World.step(); // cast tick T
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).eBuffRemainingSeconds).toBeCloseTo(6.0, 2);
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).activeTailwinds).toBe(1);
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).tailwindRemainingSeconds).toBeCloseTo(4.0, 2);
    const castTailwindZones = lv12World
      .getWorldView()
      .zones.filter((z) => z.label === '顺风加速带');
    expect(castTailwindZones).toHaveLength(3);
    expect(castTailwindZones.every((z) => z.remainingTicks === WINDPLUME_R_TAILWIND_TICKS)).toBe(true);

    // Tick T + 239 (1 tick before tailwind expires): corridor, all 3 visual zones, and haste all have 1 tick left
    for (let t = 1; t <= WINDPLUME_R_TAILWIND_TICKS - 1; t += 1) {
      lv12World.step();
    }
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).activeTailwinds).toBe(1);
    const preExpiryZones = lv12World
      .getWorldView()
      .zones.filter((z) => z.label === '顺风加速带');
    expect(preExpiryZones).toHaveLength(3);
    expect(preExpiryZones.every((z) => z.remainingTicks === 1)).toBe(true);
    const lv12Hero239 = lv12World.getWorldView().units.find((u) => u.id === lv12Id)!;
    expect(
      lv12Hero239.statuses.some((s) => s.kind === 'haste' && s.remainingTicks === 1),
    ).toBe(true);

    // Tick T + 240: corridor, visual zones, and haste all expire on the exact same tick!
    lv12World.step();
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).activeTailwinds).toBe(0);
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).tailwindRemainingSeconds).toBe(0);
    expect(lv12World.getWorldView().zones.filter((z) => z.label === '顺风加速带')).toHaveLength(0);
    const lv12Hero240 = lv12World.getWorldView().units.find((u) => u.id === lv12Id)!;
    expect(lv12Hero240.statuses.filter((s) => s.kind === 'haste')).toHaveLength(0);

    // Tick T + 359 -> T + 360: E buff expires cleanly on the exact 360th tick
    for (let t = WINDPLUME_R_TAILWIND_TICKS + 1; t <= expectedEBuffTicks - 1; t += 1) {
      lv12World.step();
    }
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).eBuffRemainingSeconds).toBeGreaterThan(0);
    lv12World.step();
    expect(lv12Sys.getWindplumeSnapshot(lv12Id).eBuffRemainingSeconds).toBe(0);
  });

  it('[P2-8] blocks Q/W/E/R casts while active stun or silence is present, allows expired stun/silence, and does not block taunt in canCastSkill', () => {
    const hero = makeWindplumeHero(1, { x: 600, y: 1200 }, 12);
    const enemy = makeEnemy(2, { x: 600, y: 1050 }, { hp: 3000, maxHp: 3000 });
    const harness = createMockHarness([hero, enemy]);
    const sys = createHeroSystem();
    const slots = ['Q', 'W', 'E', 'R'] as const;

    for (const ccKind of ['stun', 'silence'] as const) {
      hero.statuses = [
        {
          id: `cc_${ccKind}`,
          kind: ccKind,
          sourceId: enemy.id,
          remainingTicks: 30,
          magnitude: 1,
        },
      ];
      const manaBefore = hero.mana;
      const posBefore = { ...hero.pos };
      const eventsBefore = harness.events.length;

      for (const slot of slots) {
        expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, slot, enemy.pos)).toBe(false);
        expect(hero.skillCooldownTicks?.[slot]).toBe(0);
      }
      expect(hero.mana).toBe(manaBefore);
      expect(hero.pos).toEqual(posBefore);
      expect(harness.events.length).toBe(eventsBefore);
    }

    // Expired stun/silence (remainingTicks === 0) must NOT block skill cast
    hero.statuses = [
      { id: 'exp_stun', kind: 'stun', sourceId: enemy.id, remainingTicks: 0, magnitude: 1 },
      { id: 'exp_sil', kind: 'silence', sourceId: enemy.id, remainingTicks: 0, magnitude: 1 },
    ];
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(true);

    // Active taunt is intentionally NOT blocked inside canCastSkill (handled centrally by SimWorld/companionAi)
    hero.skillCooldownTicks!.E = 0;
    hero.mana = hero.maxMana;
    hero.statuses = [
      { id: 'taunt_1', kind: 'taunt', sourceId: enemy.id, remainingTicks: 60, magnitude: 1 },
    ];
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(true);
  });
});
