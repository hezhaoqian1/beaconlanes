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
import {
  applyShieldAndHpDamage,
  calculateMitigatedDamage,
  recomputeUnitShield,
  tickUnitStatuses,
} from '../../core/combat';
import { createRng } from '../../core/rng';
import { SimWorld } from '../../core/world';
import {
  IRONWALL_ACCENT_COLOR,
  IRONWALL_E_ARMOR_SHRED_RATIOS,
  IRONWALL_E_ARMOR_SHRED_TICKS,
  IRONWALL_MAX_ROCK_STACKS,
  IRONWALL_PASSIVE_DECAY_TICKS,
  IRONWALL_PASSIVE_DR_PER_STACK,
  IRONWALL_PASSIVE_SHIELD_BASE,
  IRONWALL_PASSIVE_SHIELD_HP_RATIO,
  IRONWALL_PASSIVE_SHIELD_TICKS,
  IRONWALL_PASSIVE_SHOCKWAVE_BASE,
  IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO,
  IRONWALL_PASSIVE_SHOCKWAVE_RADIUS,
  IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS,
  IRONWALL_PASSIVE_SLOW_MAGNITUDE,
  IRONWALL_PASSIVE_SLOW_TICKS,
  IRONWALL_Q_DASH_DISTANCE,
  IRONWALL_Q_GATHER_AHEAD,
  IRONWALL_Q_PULL_MAX_DISTANCE,
  IRONWALL_Q_PULL_RATIO,
  IRONWALL_Q_REFUND_FLASH_TICKS,
  IRONWALL_Q_REFUND_VFX_TICKS,
  IRONWALL_Q_VFX_RADIUS,
  IRONWALL_Q_VFX_TICKS,
  IRONWALL_R_DETONATE_FLASH_TICKS,
  IRONWALL_R_DETONATE_RATIO,
  IRONWALL_R_DETONATE_SLOW_MAGNITUDE,
  IRONWALL_R_DETONATE_SLOW_TICKS,
  IRONWALL_R_DETONATE_VFX_TICKS,
  IRONWALL_R_INITIAL_RATIO,
  IRONWALL_R_PERIODIC_RATIO,
  IRONWALL_R_TREMOR_VFX_TICKS,
  IRONWALL_SIGNATURE_COLOR,
  IRONWALL_W_DAMAGE_REDUCTION,
  IRONWALL_W_TOWER_SHIELD_RATIO,
  castIronwallSkill,
  computeIronwallEPreview,
  computeIronwallQPreview,
  computeIronwallRPreview,
  computeIronwallWPreview,
  createHeroSystem,
  createIronwallRuntimeState,
  findNearestShareableAllyTower,
  getXpToNextLevel,
  onIronwallDamageTaken,
  syncHeroUnitStats,
  tickIronwall,
} from '../index';

interface MockWorldHarness {
  ctx: SimContext;
  units: UnitState[];
  projectiles: ProjectileState[];
  zones: ZoneEffectState[];
  events: SimEvent[];
  damageRequests: DamageRequest[];
  advanceTick: (ticks?: number) => void;
}

interface MockHarnessOptions {
  omitDisplaceUnit?: boolean;
  onDamageApplied?: (req: DamageRequest, target: UnitState, totalDealt: number) => void;
}

function makeIronwallHero(id: EntityId, pos: Vec2, level = 1): UnitState {
  const def = getHeroDefinition('ironwall');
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
    accentColor: IRONWALL_SIGNATURE_COLOR,
    name: def.name,
    heroId: 'ironwall',
    silhouette: 'shield',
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
    hp: 1000,
    maxHp: 1000,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 25,
    abilityPower: 0,
    armor: 30,
    magicResist: 15,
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

function makeAllyTower(
  id: EntityId,
  pos: Vec2,
  overrides: Partial<UnitState> = {},
): UnitState {
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 28,
    hp: 1800,
    maxHp: 1800,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 90,
    abilityPower: 0,
    armor: 25,
    magicResist: 25,
    attackSpeed: 0.9,
    attackRange: 300,
    moveSpeed: 0,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xf7b731,
    name: '中路外塔',
    towerTier: 'outer',
    towerLevel: 1,
    ...overrides,
  };
}

function createMockHarness(
  initialUnits: UnitState[],
  options: MockHarnessOptions = {},
): MockWorldHarness {
  let tick = 0;
  let nextId = 1000;
  const units = initialUnits;
  const projectiles: ProjectileState[] = [];
  const zones: ZoneEffectState[] = [];
  const events: SimEvent[] = [];
  const damageRequests: DamageRequest[] = [];
  const economy = {
    gold: 1500,
    totalEarned: 1500,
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
      if (!target || !target.alive || target.hp <= 0) return 0;
      const mitigated = calculateMitigatedDamage(
        req.amount,
        req.damageType,
        target,
        req.armorPen ?? 0,
        req.magicPen ?? 0,
      );
      if (mitigated <= 0) return 0;
      const { hpDamage, shieldAbsorbed } = applyShieldAndHpDamage(target, mitigated);
      const totalDealt = hpDamage + shieldAbsorbed;
      options.onDamageApplied?.(req, target, totalDealt);
      if (target.hp <= 0) {
        target.alive = false;
        target.statuses = [];
        target.shield = 0;
      }
      return totalDealt;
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
      if (effect.kind === 'shield') {
        recomputeUnitShield(target);
      }
    },
    ...(options.omitDisplaceUnit
      ? {}
      : {
          displaceUnit(unitId: EntityId, delta: Vec2) {
            const unit = units.find((u) => u.id === unitId);
            if (!unit || !unit.alive || unit.kind === 'tower' || unit.kind === 'beacon') {
              return;
            }
            const minX = Math.min(unit.radius, world.mapWidth / 2);
            const maxX = Math.max(minX, world.mapWidth - unit.radius);
            const minY = Math.min(unit.radius, world.mapHeight / 2);
            const maxY = Math.max(minY, world.mapHeight - unit.radius);
            unit.pos = {
              x: Math.min(maxX, Math.max(minX, unit.pos.x + delta.x)),
              y: Math.min(maxY, Math.max(minY, unit.pos.y + delta.y)),
            };
          },
        }),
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
    advanceTick(ticks = 1) {
      for (let i = 0; i < ticks; i += 1) {
        tick += 1;
        for (const u of units) {
          if (!u.alive) continue;
          if (u.skillCooldownTicks) {
            for (const slot of ['Q', 'W', 'E', 'R'] as const) {
              if (u.skillCooldownTicks[slot] > 0) {
                u.skillCooldownTicks[slot] -= 1;
              }
            }
          }
          if (u.statuses.length > 0) {
            tickUnitStatuses(u);
          }
        }
      }
    },
  };
}

describe('Ironwall (磐石卫·铁壁) full kit, passive, and HeroModuleHooks behavior', () => {
  it('enforces level unlocks, mana/NaN/cooldown checks, root blocking Q, and reset()', () => {
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 1);
    const enemy = makeEnemy(2, { x: 600, y: 1050 });
    const harness = createMockHarness([hero, enemy]);
    const sys = createHeroSystem();

    // Level 1: E and R locked
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(false);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R')).toBe(false);

    // Insufficient / NaN mana blocks cast cleanly
    hero.mana = 10;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', enemy.pos)).toBe(false);
    hero.mana = Number.NaN;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(false);
    hero.mana = hero.maxMana;

    // Root blocks Q without spending mana or cooldown, while W remains castable
    hero.statuses.push({
      id: 'root_1',
      kind: 'root',
      sourceId: enemy.id,
      remainingTicks: 60,
      magnitude: 1,
    });
    const manaBefore = hero.mana;
    const posBefore = { ...hero.pos };
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', enemy.pos)).toBe(false);
    expect(hero.mana).toBe(manaBefore);
    expect(hero.skillCooldownTicks?.Q).toBe(0);
    expect(hero.pos).toEqual(posBefore);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    hero.statuses = [];
    hero.skillCooldownTicks!.W = 0;

    // Advance levels through milestones 2, 4, 6, 9, 12
    const gainTo = (targetLevel: number) => {
      let total = 0;
      for (let lv = hero.level ?? 1; lv < targetLevel; lv += 1) {
        total += getXpToNextLevel(lv);
      }
      return sys.grantXp(hero, total, harness.ctx);
    };

    expect(gainTo(2).newLevel).toBe(2);
    expect(hero.skillRanks).toEqual({ Q: 1, W: 1, E: 1, R: 0 });
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E')).toBe(true);

    expect(gainTo(6).newLevel).toBe(6);
    expect(hero.skillRanks).toEqual({ Q: 2, W: 2, E: 1, R: 1 });
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R')).toBe(true);
    expect(sys.getIronwallSnapshot(hero.id).activeSealRings).toBe(1);

    // reset() clears Ironwall state cleanly
    sys.reset();
    expect(sys.getIronwallSnapshot(hero.id)).toEqual({
      rockStacks: 0,
      maxRockStacks: IRONWALL_MAX_ROCK_STACKS,
      rockDecayRemainingSeconds: 0,
      passiveDrPercent: 0,
      wFortifyRemainingSeconds: 0,
      towerShieldShareActive: false,
      lastSharedTowerId: null,
      lastQHitCount: 0,
      lastQRefunded: false,
      lastTauntCount: 0,
      activeSealRings: 0,
      shockwaveFlashRemainingSeconds: 0,
      tauntRemainingSeconds: 0,
      towerShieldShareRemainingSeconds: 0,
      lastSharedTowerShieldAmount: 0,
      qRefundFlashRemainingSeconds: 0,
      sealRingRemainingSeconds: 0,
      sealRingTotalDurationSeconds: 0,
      sealRingDetonatesOnExpire: false,
      sealRingRootedCount: 0,
      rDetonateFlashRemainingSeconds: 0,
      lastRDetonateHitCount: 0,
    });
  });

  it('passive refreshes single DR status in-place (1~9 stacks), preserves W 12% DR, fires 10-stack shockwave + shield without re-entrancy, and decays after 5s', () => {
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 4);
    const nearSurvivor = makeEnemy(2, { x: 600, y: 1080 }, { hp: 1200, maxHp: 1200, armor: 0 });
    const nearFragile = makeEnemy(3, { x: 660, y: 1200 }, { hp: 20, maxHp: 100, armor: 0 });
    const outOfRange = makeEnemy(4, { x: 600, y: 980 }, { hp: 1000, maxHp: 1000, armor: 0 }); // dist 220 > 190
    const sys = createHeroSystem();
    let reflectedCount = 0;

    const harness = createMockHarness([hero, nearSurvivor, nearFragile, outOfRange], {
      onDamageApplied(req) {
        // Simulate hostile thorns reflect during shockwave to verify zero re-entrancy
        if (req.sourceId === hero.id && req.targetId === nearSurvivor.id) {
          reflectedCount += 1;
          sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, 15, 'physical');
        }
      },
    });

    // Activate W first (12% DR) so we verify passive never overwrites or removes W's DR
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    const wDrStatus = hero.statuses.find((s) => s.kind === 'damage_reduction');
    expect(wDrStatus?.magnitude).toBeCloseTo(IRONWALL_W_DAMAGE_REDUCTION, 6);

    // Self-damage, zero damage, and lethal 0-HP hit must be ignored
    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, hero, 50, 'physical');
    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, 0, 'physical');
    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, Number.NaN, 'physical');
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(0);

    const savedHp = hero.hp;
    hero.hp = 0;
    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, 50, 'physical');
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(0);
    hero.hp = savedHp;

    // Hits 1..9: single passive DR status updated in-place; W DR untouched
    let passiveDrId: string | undefined;
    for (let hit = 1; hit <= 9; hit += 1) {
      sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, 20, 'physical');
      const snap = sys.getIronwallSnapshot(hero.id);
      expect(snap.rockStacks).toBe(hit);
      expect(snap.passiveDrPercent).toBe(hit);
      expect(snap.rockDecayRemainingSeconds).toBeCloseTo(5.0, 2);

      const drStatuses = hero.statuses.filter((s) => s.kind === 'damage_reduction');
      expect(drStatuses).toHaveLength(2);
      const passiveDr = drStatuses.find((s) => s.id !== wDrStatus!.id);
      expect(passiveDr).toBeDefined();
      if (hit === 1) {
        passiveDrId = passiveDr!.id;
      } else {
        expect(passiveDr!.id).toBe(passiveDrId);
      }
      expect(passiveDr!.magnitude).toBeCloseTo(hit * IRONWALL_PASSIVE_DR_PER_STACK, 6);
      expect(wDrStatus!.magnitude).toBeCloseTo(IRONWALL_W_DAMAGE_REDUCTION, 6);
    }

    // 10th hit: clears stacks & passive DR FIRST, emits shockwave + slow + visual zone + 4s shield, preserves W DR, blocks thorns re-entry
    const shieldBefore = hero.shield;
    const expectedShockDmg =
      IRONWALL_PASSIVE_SHOCKWAVE_BASE + hero.maxHp * IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO;
    const expectedPassiveShield =
      IRONWALL_PASSIVE_SHIELD_BASE + hero.maxHp * IRONWALL_PASSIVE_SHIELD_HP_RATIO;

    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, 20, 'physical');
    expect(reflectedCount).toBe(1);

    const snapAfter = sys.getIronwallSnapshot(hero.id);
    expect(snapAfter.rockStacks).toBe(0);
    expect(snapAfter.passiveDrPercent).toBe(0);
    expect(snapAfter.rockDecayRemainingSeconds).toBe(0);
    expect(snapAfter.shockwaveFlashRemainingSeconds).toBeCloseTo(
      IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS / SIM_TICK_RATE,
      2,
    );

    // Passive DR removed, W 12% DR intact
    const drStatusesAfter = hero.statuses.filter((s) => s.kind === 'damage_reduction');
    expect(drStatusesAfter).toHaveLength(1);
    expect(drStatusesAfter[0]?.id).toBe(wDrStatus!.id);

    // Shockwave damaged nearSurvivor & killed nearFragile, ignored outOfRange
    const survivorReq = harness.damageRequests.find((r) => r.targetId === nearSurvivor.id);
    expect(survivorReq?.amount).toBeCloseTo(expectedShockDmg, 5);
    expect(survivorReq?.damageType).toBe('physical');
    expect(nearSurvivor.statuses.some(
      (s) =>
        s.kind === 'slow' &&
        Math.abs(s.magnitude - IRONWALL_PASSIVE_SLOW_MAGNITUDE) < 1e-6 &&
        s.remainingTicks === IRONWALL_PASSIVE_SLOW_TICKS,
    )).toBe(true);
    expect(nearFragile.alive).toBe(false);
    expect(nearFragile.statuses).toHaveLength(0);
    expect(harness.damageRequests.some((r) => r.targetId === outOfRange.id)).toBe(false);

    // Visual zone check
    const shockZone = harness.zones.find((z) => z.label === '磐岩承压');
    expect(shockZone).toBeDefined();
    expect(shockZone?.radius).toBe(IRONWALL_PASSIVE_SHOCKWAVE_RADIUS);
    expect(shockZone?.remainingTicks).toBe(IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS);
    expect(shockZone?.color).toBe(IRONWALL_SIGNATURE_COLOR);
    expect(shockZone?.dps).toBeUndefined();
    expect(shockZone?.detonateDamage).toBeUndefined();

    // 4s shield granted on top of W shield
    expect(hero.shield).toBeCloseTo(shieldBefore + expectedPassiveShield, 5);
    expect(
      hero.statuses.some(
        (s) =>
          s.kind === 'shield' &&
          s.remainingTicks === IRONWALL_PASSIVE_SHIELD_TICKS &&
          Math.abs(s.magnitude - expectedPassiveShield) < 1e-5,
      ),
    ).toBe(true);

    // Build 3 stacks then wait 5s (300 ticks) -> stacks and passive DR clear cleanly
    for (let i = 0; i < 3; i += 1) {
      sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearSurvivor, 20, 'physical');
    }
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(3);

    for (let t = 0; t < IRONWALL_PASSIVE_DECAY_TICKS; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(0);
    expect(sys.getIronwallSnapshot(hero.id).passiveDrPercent).toBe(0);
    expect(hero.statuses.filter((s) => s.kind === 'damage_reduction')).toHaveLength(0);
    expect(sys.getIronwallSnapshot(hero.id).shockwaveFlashRemainingSeconds).toBe(0);
  });

  it('Q dashes 260px (including displaceUnit fallback), hits capsule + endpoint, pulls surviving non-structures, and refunds 35% CD on >=3 hits', () => {
    // 1) Test fallback when ctx.displaceUnit is undefined AND <3 hits (no refund)
    const heroFallback = makeIronwallHero(1, { x: 600, y: 1200 }, 1);
    const pathEnemy = makeEnemy(2, { x: 640, y: 1080 }, { armor: 0 }); // perp=40 <= 55+16
    const endEnemy = makeEnemy(3, { x: 685, y: 940 }, { armor: 0 }); // dist to end (600,940) = 85 <= 95
    const enemyTower = makeEnemy(4, { x: 600, y: 950 }, { kind: 'tower', hp: 2000, maxHp: 2000 });
    const harnessNoDisplace = createMockHarness([heroFallback, pathEnemy, endEnemy], {
      omitDisplaceUnit: true,
    });
    const sys1 = createHeroSystem();

    const startPos = { ...heroFallback.pos };
    expect(
      sys1.hooks.onHeroSkillCast?.(harnessNoDisplace.ctx, heroFallback, 'Q', { x: 600, y: 800 }),
    ).toBe(true);

    expect(heroFallback.pos.y).toBeCloseTo(startPos.y - IRONWALL_Q_DASH_DISTANCE, 4);
    const castEv = harnessNoDisplace.events.find((e) => e.type === 'skill_cast' && e.slot === 'Q');
    expect(castEv?.type === 'skill_cast' && castEv.pos).toEqual(startPos);
    expect(castEv?.type === 'skill_cast' && castEv.targetPos).toEqual(heroFallback.pos);

    const expectedQ1Dmg = 54 + 0.38 * heroFallback.attackDamage + 0.03 * heroFallback.maxHp;
    expect(
      harnessNoDisplace.damageRequests.find((r) => r.targetId === pathEnemy.id)?.amount,
    ).toBeCloseTo(expectedQ1Dmg, 5);
    expect(
      harnessNoDisplace.damageRequests.find((r) => r.targetId === endEnemy.id)?.amount,
    ).toBeCloseTo(expectedQ1Dmg, 5);

    // Pull verified toward endPos + dir * 32 = (600, 908) by 65% capped at 110px
    const gatherPoint = { x: 600, y: 940 - IRONWALL_Q_GATHER_AHEAD };
    const distPathToGather = Math.hypot(640 - gatherPoint.x, 1080 - gatherPoint.y);
    const expectedPullPath = Math.min(
      IRONWALL_Q_PULL_MAX_DISTANCE,
      distPathToGather * IRONWALL_Q_PULL_RATIO,
    );
    expect(
      Math.hypot(pathEnemy.pos.x - 640, pathEnemy.pos.y - 1080),
    ).toBeCloseTo(expectedPullPath, 4);

    // 2 hits -> no refund (Lv1 CD = 9s = 540 ticks)
    expect(heroFallback.skillCooldownTicks?.Q).toBe(9 * SIM_TICK_RATE);
    expect(sys1.getIronwallSnapshot(heroFallback.id).lastQHitCount).toBe(2);
    expect(sys1.getIronwallSnapshot(heroFallback.id).lastQRefunded).toBe(false);

    const slamZone = harnessNoDisplace.zones.find((z) => z.label === '裂垣震步');
    expect(slamZone?.radius).toBe(IRONWALL_Q_VFX_RADIUS);
    expect(slamZone?.remainingTicks).toBe(IRONWALL_Q_VFX_TICKS);
    expect(slamZone?.color).toBe(IRONWALL_SIGNATURE_COLOR);

    // 2) Test >=3 hits at Lv9 (CD 7s = 420 ticks -> refunded to round(420 * 0.65) = 273 ticks),
    // killed enemy & tower are NOT displaced
    const heroLv9 = makeIronwallHero(10, { x: 600, y: 1200 }, 9);
    const e1 = makeEnemy(11, { x: 620, y: 1100 }, { armor: 0 });
    const e2 = makeEnemy(12, { x: 580, y: 1000 }, { hp: 20, maxHp: 100, armor: 0 });
    const towerPosBefore = { ...enemyTower.pos };
    const e2PosBefore = { ...e2.pos };
    const harness3 = createMockHarness([heroLv9, e1, e2, enemyTower]);
    const sys2 = createHeroSystem();

    expect(
      sys2.hooks.onHeroSkillCast?.(harness3.ctx, heroLv9, 'Q', { x: 600, y: 700 }),
    ).toBe(true);
    expect(sys2.getIronwallSnapshot(heroLv9.id).lastQHitCount).toBe(3);
    expect(sys2.getIronwallSnapshot(heroLv9.id).lastQRefunded).toBe(true);
    expect(heroLv9.skillCooldownTicks?.Q).toBe(Math.round(7 * SIM_TICK_RATE * 0.65));

    // Tower & killed e2 must NOT move
    expect(enemyTower.pos).toEqual(towerPosBefore);
    expect(e2.alive).toBe(false);
    expect(e2.pos).toEqual(e2PosBefore);
  });

  it('W grants self shield + non-stacking 12% DR, shares 50% shield with nearest living ally tower (smallest id tie-break), and clears share flag when no tower in range', () => {
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 9); // Rank 3: base 155 + 6.5% maxHp
    const deadTower = makeAllyTower(2, { x: 600, y: 1150 }, { alive: false, hp: 0 });
    const towerHighId = makeAllyTower(20, { x: 600, y: 1020 }); // dist 180
    const towerLowId = makeAllyTower(10, { x: 600, y: 1380 }); // dist 180 (tie -> pick id 10)
    const farTower = makeAllyTower(5, { x: 600, y: 900 }); // dist 300 > 260
    const harness = createMockHarness([hero, deadTower, towerHighId, towerLowId, farTower]);
    const sys = createHeroSystem();

    const wDef = getHeroDefinition('ironwall').skills.W;
    const expectedShield = (wDef.baseValues[2] ?? 155) + (wDef.hpRatio ?? 0.065) * hero.maxHp;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);

    expect(hero.shield).toBeCloseTo(expectedShield, 5);
    expect(towerLowId.shield).toBeCloseTo(expectedShield * IRONWALL_W_TOWER_SHIELD_RATIO, 5);
    expect(towerHighId.shield).toBe(0);
    expect(deadTower.shield).toBe(0);
    expect(farTower.shield).toBe(0);

    const snap = sys.getIronwallSnapshot(hero.id);
    expect(snap.towerShieldShareActive).toBe(true);
    expect(snap.lastSharedTowerId).toBe(towerLowId.id);
    expect(snap.wFortifyRemainingSeconds).toBeCloseTo(3.5, 2);

    // Re-casting W refreshes W's 12% DR in-place (never stacks two 12% DR entries)
    hero.skillCooldownTicks!.W = 0;
    hero.mana = hero.maxMana;
    hero.pos = { x: 100, y: 100 }; // Far from all towers
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    const drStatuses = hero.statuses.filter((s) => s.kind === 'damage_reduction');
    expect(drStatuses).toHaveLength(1);
    expect(drStatuses[0]?.magnitude).toBeCloseTo(IRONWALL_W_DAMAGE_REDUCTION, 6);
    expect(sys.getIronwallSnapshot(hero.id).towerShieldShareActive).toBe(false);
    expect(sys.getIronwallSnapshot(hero.id).lastSharedTowerId).toBeNull();
  });

  it('E deals physical AoE, taunts surviving enemies (2.0s / 2.8s), and refreshes flat armor_shred (18% / 28%) in-place per sourceId without stacking', () => {
    // Rank 1 (Lv2): 2.0s taunt, 18% armor shred
    const heroLv2 = makeIronwallHero(1, { x: 600, y: 1200 }, 2);
    const survivor = makeEnemy(2, { x: 600, y: 1080 }, { armor: 50, hp: 1000, maxHp: 1000 });
    const fragile = makeEnemy(3, { x: 650, y: 1200 }, { armor: 0, hp: 20, maxHp: 100 });
    const farEnemy = makeEnemy(4, { x: 600, y: 950 }, { armor: 50 }); // dist 250 > 220
    // Pre-existing armor_shred from ANOTHER source must stay separate
    survivor.statuses.push({
      id: 'other_shred',
      kind: 'armor_shred',
      sourceId: 999,
      remainingTicks: 120,
      magnitude: 5,
    });

    const harness = createMockHarness([heroLv2, survivor, fragile, farEnemy]);
    const sys = createHeroSystem();

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, heroLv2, 'E')).toBe(true);
    expect(sys.getIronwallSnapshot(heroLv2.id).lastTauntCount).toBe(1);

    const expectedE1Dmg = 42 + 0.02 * heroLv2.maxHp;
    const eSurvivorReq = harness.damageRequests.find((r) => r.targetId === survivor.id);
    expect(eSurvivorReq?.amount).toBeCloseTo(expectedE1Dmg, 5);
    expect(eSurvivorReq?.sourceKind).toBe('skill');
    expect(eSurvivorReq?.originPos).toEqual({ x: heroLv2.pos.x, y: heroLv2.pos.y });
    expect(harness.damageRequests.some((r) => r.targetId === farEnemy.id)).toBe(false);
    expect(fragile.alive).toBe(false);
    expect(fragile.statuses).toHaveLength(0);

    const tauntStatus = survivor.statuses.find((s) => s.kind === 'taunt');
    expect(tauntStatus?.sourceId).toBe(heroLv2.id);
    expect(tauntStatus?.remainingTicks).toBe(2 * SIM_TICK_RATE);

    const ownShreds1 = survivor.statuses.filter(
      (s) => s.kind === 'armor_shred' && s.sourceId === heroLv2.id,
    );
    expect(ownShreds1).toHaveLength(1);
    expect(ownShreds1[0]?.magnitude).toBeCloseTo(50 * IRONWALL_E_ARMOR_SHRED_RATIOS[0]!, 5);
    expect(ownShreds1[0]?.remainingTicks).toBe(IRONWALL_E_ARMOR_SHRED_TICKS);

    // Level up to Lv9 (Rank 2: 2.8s taunt, 28% armor shred) and re-cast E -> refreshes same armor_shred in-place!
    let xpTo9 = 0;
    for (let lv = 2; lv < 9; lv += 1) {
      xpTo9 += getXpToNextLevel(lv);
    }
    sys.grantXp(heroLv2, xpTo9, harness.ctx);
    heroLv2.skillCooldownTicks!.E = 0;
    heroLv2.mana = heroLv2.maxMana;
    harness.advanceTick(60);

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, heroLv2, 'E')).toBe(true);
    const ownShreds2 = survivor.statuses.filter(
      (s) => s.kind === 'armor_shred' && s.sourceId === heroLv2.id,
    );
    expect(ownShreds2).toHaveLength(1);
    expect(ownShreds2[0]?.magnitude).toBeCloseTo(50 * IRONWALL_E_ARMOR_SHRED_RATIOS[1]!, 5);
    expect(ownShreds2[0]?.remainingTicks).toBe(IRONWALL_E_ARMOR_SHRED_TICKS);
    expect(survivor.statuses.some((s) => s.id === 'other_shred')).toBe(true);
    expect(
      survivor.statuses.some((s) => s.kind === 'taunt' && s.remainingTicks === Math.round(2.8 * SIM_TICK_RATE)),
    ).toBe(true);
  });

  it('R deals 40% initial + root + pure visual zone + 60% periodic tremors; Lv12 adds 50% detonation + 35% slow + gold ring and finishes even after Ironwall dies', () => {
    // 1) Rank 1 (Lv6): 180 ticks, 40% initial + 6x10% periodic = 100% totalDmg, NO detonation
    const heroLv6 = makeIronwallHero(1, { x: 600, y: 1200 }, 6);
    const bossLv6 = makeEnemy(2, { x: 600, y: 1020 }, { kind: 'boss', armor: 0, hp: 5000, maxHp: 5000 });
    const harnessLv6 = createMockHarness([heroLv6, bossLv6]);
    const sysLv6 = createHeroSystem();

    const expectedTotalLv6 = 120 + 0.38 * heroLv6.attackDamage + 0.055 * heroLv6.maxHp;
    expect(sysLv6.hooks.onHeroSkillCast?.(harnessLv6.ctx, heroLv6, 'R')).toBe(true);

    const visualZoneLv6 = harnessLv6.zones.find((z) => z.label === '千钧封岳');
    expect(visualZoneLv6).toBeDefined();
    expect(visualZoneLv6?.color).toBe(IRONWALL_SIGNATURE_COLOR);
    expect(visualZoneLv6?.dps).toBeUndefined();
    expect(visualZoneLv6?.detonateDamage).toBeUndefined();
    expect(visualZoneLv6?.slowMagnitude).toBeUndefined();
    expect(bossLv6.statuses.some((s) => s.kind === 'root' && s.remainingTicks === 180)).toBe(true);

    // Run full 180 ticks
    for (let t = 0; t < 180; t += 1) {
      harnessLv6.advanceTick(1);
      sysLv6.hooks.onHeroTick?.(harnessLv6.ctx, heroLv6);
    }

    expect(sysLv6.getIronwallSnapshot(heroLv6.id).activeSealRings).toBe(0);
    const lv6Reqs = harnessLv6.damageRequests.filter((r) => r.targetId === bossLv6.id);
    // 1 initial + 6 periodic pulses = 7 damage requests
    expect(lv6Reqs).toHaveLength(7);
    expect(lv6Reqs[0]?.amount).toBeCloseTo(expectedTotalLv6 * IRONWALL_R_INITIAL_RATIO, 5);
    expect(lv6Reqs[0]?.sourceKind).toBe('skill');
    expect(lv6Reqs[0]?.originPos).toEqual({ x: heroLv6.pos.x, y: heroLv6.pos.y });
    const lv6Sum = lv6Reqs.reduce((acc, r) => acc + r.amount, 0);
    expect(lv6Sum).toBeCloseTo(expectedTotalLv6 * (IRONWALL_R_INITIAL_RATIO + IRONWALL_R_PERIODIC_RATIO), 4);
    expect(harnessLv6.zones.some((z) => z.label === '千钧引爆')).toBe(false);

    // 2) Rank 2 (Lv12): 228 ticks, 40% initial + 7 periodic pulses (60%) + 50% detonation + 35% slow + gold visual ring,
    // persisting even when Ironwall dies mid-duration!
    const heroLv12 = makeIronwallHero(10, { x: 600, y: 1200 }, 12);
    const bossLv12 = makeEnemy(11, { x: 600, y: 1020 }, { kind: 'boss', armor: 0, hp: 8000, maxHp: 8000 });
    const harnessLv12 = createMockHarness([heroLv12, bossLv12]);
    const sysLv12 = createHeroSystem();

    // Build passive stacks & W DR before death so we verify death clears personal buffs while ring persists
    sysLv12.hooks.onHeroSkillCast?.(harnessLv12.ctx, heroLv12, 'W');
    sysLv12.hooks.onHeroDamageTaken?.(harnessLv12.ctx, heroLv12, bossLv12, 30, 'physical');
    expect(sysLv12.getIronwallSnapshot(heroLv12.id).rockStacks).toBe(1);

    const expectedTotalLv12 = 195 + 0.38 * heroLv12.attackDamage + 0.055 * heroLv12.maxHp;
    expect(sysLv12.hooks.onHeroSkillCast?.(harnessLv12.ctx, heroLv12, 'R')).toBe(true);
    expect(sysLv12.getIronwallSnapshot(heroLv12.id).activeSealRings).toBe(1);
    expect(bossLv12.statuses.some((s) => s.kind === 'root' && s.remainingTicks === 228)).toBe(true);

    // Tick 10 frames then kill Ironwall
    for (let t = 0; t < 10; t += 1) {
      harnessLv12.advanceTick(1);
      sysLv12.hooks.onHeroTick?.(harnessLv12.ctx, heroLv12);
    }
    heroLv12.alive = false;
    heroLv12.hp = 0;

    // Tick remaining 218 frames while dead
    for (let t = 0; t < 218; t += 1) {
      harnessLv12.advanceTick(1);
      sysLv12.hooks.onHeroTick?.(harnessLv12.ctx, heroLv12);
      if (t === 0) {
        // Personal passive & W fortify cleared immediately on death while R ring stays active
        expect(sysLv12.getIronwallSnapshot(heroLv12.id).rockStacks).toBe(0);
        expect(sysLv12.getIronwallSnapshot(heroLv12.id).wFortifyRemainingSeconds).toBe(0);
        expect(heroLv12.statuses.filter((s) => s.kind === 'damage_reduction')).toHaveLength(0);
        expect(sysLv12.getIronwallSnapshot(heroLv12.id).activeSealRings).toBe(1);
      }
    }

    expect(sysLv12.getIronwallSnapshot(heroLv12.id).activeSealRings).toBe(0);

    // 1 initial (40%) + 7 periodic pulses (60%) + 1 detonation (50%) = 9 damage requests = 150% totalDmg
    const lv12Reqs = harnessLv12.damageRequests.filter((r) => r.targetId === bossLv12.id);
    expect(lv12Reqs).toHaveLength(9);
    expect(lv12Reqs[0]?.amount).toBeCloseTo(expectedTotalLv12 * IRONWALL_R_INITIAL_RATIO, 5);
    expect(lv12Reqs[8]?.amount).toBeCloseTo(expectedTotalLv12 * IRONWALL_R_DETONATE_RATIO, 5);
    const lv12Sum = lv12Reqs.reduce((acc, r) => acc + r.amount, 0);
    expect(lv12Sum).toBeCloseTo(
      expectedTotalLv12 * (IRONWALL_R_INITIAL_RATIO + IRONWALL_R_PERIODIC_RATIO + IRONWALL_R_DETONATE_RATIO),
      4,
    );

    // Detonation applied 35% slow for 90 ticks + 22-tick gold visual zone
    expect(
      bossLv12.statuses.some(
        (s) =>
          s.kind === 'slow' &&
          Math.abs(s.magnitude - IRONWALL_R_DETONATE_SLOW_MAGNITUDE) < 1e-6 &&
          s.remainingTicks === IRONWALL_R_DETONATE_SLOW_TICKS,
      ),
    ).toBe(true);
    const detonateZone = harnessLv12.zones.find((z) => z.label === '千钧引爆');
    expect(detonateZone).toBeDefined();
    expect(detonateZone?.color).toBe(IRONWALL_ACCENT_COLOR);
    expect(detonateZone?.remainingTicks).toBe(IRONWALL_R_DETONATE_VFX_TICKS);
  });

  it('handles edge cases: tower shield depletion, item CDR/armorPen/HP scaling, and displaceUnit-omitted map clamping for Ironwall Q and Windplume W', () => {
    // 1) Tower shield depletion flips towerShieldShareActive -> false before 210 ticks
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 1);
    const tower = makeAllyTower(2, { x: 600, y: 1120 }, { armor: 0 });
    const attacker = makeEnemy(3, { x: 600, y: 1080 });
    const harness = createMockHarness([hero, tower, attacker]);
    const sys = createHeroSystem();

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    expect(sys.getIronwallSnapshot(hero.id).towerShieldShareActive).toBe(true);
    expect(tower.shield).toBeGreaterThan(0);

    // Break tower shield completely with damage
    harness.ctx.applyDamage({
      sourceId: attacker.id,
      targetId: tower.id,
      amount: tower.shield + 10,
      damageType: 'physical',
    });
    expect(tower.shield).toBe(0);
    harness.advanceTick(1);
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(sys.getIronwallSnapshot(hero.id).towerShieldShareActive).toBe(false);

    // 2) Item scaling: breaker_greatsword (+18 armorPen) + warden_mantle (+maxHp, +cdr)
    const richHero = makeIronwallHero(10, { x: 600, y: 1200 }, 4);
    const e1 = makeEnemy(11, { x: 600, y: 1100 }, { hp: 3000, maxHp: 3000 });
    const e2 = makeEnemy(12, { x: 610, y: 1020 }, { hp: 3000, maxHp: 3000 });
    const e3 = makeEnemy(13, { x: 590, y: 960 }, { hp: 3000, maxHp: 3000 });
    const richHarness = createMockHarness([richHero, e1, e2, e3]);
    richHarness.ctx.addGold(5000, 'test_budget');
    const richSys = createHeroSystem();

    const hpBeforeItem = richHero.maxHp;
    expect(richSys.hooks.onBuyItem?.(richHarness.ctx, richHero, 'breaker_greatsword')).toBe(true);
    expect(richSys.hooks.onBuyItem?.(richHarness.ctx, richHero, 'warden_mantle')).toBe(true);
    expect(richHero.maxHp).toBeGreaterThan(hpBeforeItem);
    expect(richHero.armorPen).toBe(18);
    expect(richHero.cooldownReduction).toBeGreaterThan(0);

    // Q hitting 3 enemies applies armorPen=18 and refunds 35% of CDR-adjusted cooldown
    expect(richSys.hooks.onHeroSkillCast?.(richHarness.ctx, richHero, 'Q', { x: 600, y: 700 })).toBe(true);
    const qReq = richHarness.damageRequests.find((r) => r.targetId === e1.id);
    expect(qReq?.armorPen).toBe(18);
    const expectedBaseCdTicks = Math.max(
      1,
      Math.round(8 * (1 - (richHero.cooldownReduction ?? 0)) * SIM_TICK_RATE),
    );
    expect(richHero.skillCooldownTicks?.Q).toBe(Math.max(1, Math.round(expectedBaseCdTicks * 0.65)));

    // 3) displaceUnitSafe fallback when ctx.displaceUnit is undefined:
    //    clamps Ironwall Q dash & pulled enemy near north map border, and Windplume W dash/knockback near south border
    const edgeIronwall = makeIronwallHero(20, { x: 600, y: 40 }, 1);
    const edgeEnemy = makeEnemy(21, { x: 600, y: 30 }, { radius: 16 });
    const edgeBeacon = makeEnemy(22, { x: 620, y: 30 }, { kind: 'beacon', radius: 30 });
    const edgeHarness = createMockHarness([edgeIronwall, edgeEnemy, edgeBeacon], {
      omitDisplaceUnit: true,
    });
    const edgeSys = createHeroSystem();

    expect(edgeSys.hooks.onHeroSkillCast?.(edgeHarness.ctx, edgeIronwall, 'Q', { x: 600, y: -200 })).toBe(true);
    expect(edgeIronwall.pos.y).toBe(edgeIronwall.radius);
    expect(edgeEnemy.pos.y).toBeGreaterThanOrEqual(edgeEnemy.radius);
    expect(edgeBeacon.pos).toEqual({ x: 620, y: 30 });

    const wpDef = getHeroDefinition('windplume');
    const windplume: UnitState = {
      ...makeIronwallHero(30, { x: 600, y: 1560 }, 1),
      heroId: 'windplume',
      name: wpDef.name,
      silhouette: 'bow',
      radius: wpDef.baseStats.radius,
    };
    syncHeroUnitStats(windplume);
    windplume.hp = windplume.maxHp;
    windplume.mana = windplume.maxMana;
    const diver = makeEnemy(31, { x: 600, y: 1520 });
    const enemyTower = makeEnemy(32, { x: 630, y: 1540 }, { kind: 'tower', hp: 2000, maxHp: 2000 });
    const wpHarness = createMockHarness([windplume, diver, enemyTower], {
      omitDisplaceUnit: true,
    });
    const wpSys = createHeroSystem();
    const diverStartY = diver.pos.y;
    expect(wpSys.hooks.onHeroSkillCast?.(wpHarness.ctx, windplume, 'W', { x: 600, y: 2000 })).toBe(true);
    expect(windplume.pos.y).toBe(wpHarness.ctx.world.mapHeight - windplume.radius);
    expect(diver.pos.y).toBeLessThan(diverStartY - 30);
    expect(enemyTower.pos).toEqual({ x: 630, y: 1540 });
  });

  it('computes 1:1 tactical previews (Q/W/E/R) honoring root/control locks, playBounds, invulnerable & dormant beasts, tower tie-break, and emits 3-beat telemetry zones', () => {
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 12);
    const towerA = makeAllyTower(20, { x: 600, y: 1020 }); // dist 180
    const towerB = makeAllyTower(10, { x: 600, y: 1380 }); // dist 180 -> smaller id 10 wins
    const siege = makeEnemy(2, { x: 620, y: 1120 }, { minionArchetype: 'siege', hp: 2000, maxHp: 2000, armor: 30 });
    const splitter = makeEnemy(3, { x: 580, y: 1050 }, { minionArchetype: 'elite', eliteAffix: 'splitter', hp: 2000, maxHp: 2000, armor: 30 });
    const melee = makeEnemy(4, { x: 600, y: 1180 }, { minionArchetype: 'melee', hp: 2000, maxHp: 2000, armor: 30 });
    const invulnEnemy = makeEnemy(5, { x: 600, y: 1100 }, {
      hp: 2000,
      maxHp: 2000,
      statuses: [{ id: 'inv_1', kind: 'invulnerable', sourceId: 5, remainingTicks: 300, magnitude: 1 }],
    });
    const dormantBeast = makeEnemy(6, { x: 760, y: 1200 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    });
    const farEnemy = makeEnemy(7, { x: 600, y: 700 }, { hp: 2000, maxHp: 2000 }); // dist 500 > 300 (even from y=1060: 360 > 300)
    const units = [hero, towerA, towerB, siege, splitter, melee, invulnEnemy, dormantBeast, farEnemy];

    // 1) Q preview: excludes invuln, matches 3 real targets -> willRefundCd=true & playBounds clamping;
    //    aiming east toward dormant beast: player can engage it, companion skips it (1:1 with beastGuard)
    const qPrev = computeIronwallQPreview(hero, units, { x: 600, y: 700 }, 1200, 1800, {
      minX: 480,
      maxX: 720,
      minY: 1000,
      maxY: 1660,
    });
    expect(qPrev.canCast).toBe(true);
    expect(qPrev.blockedByRoot).toBe(false);
    expect(qPrev.endPos.y).toBe(1000 + hero.radius); // clamped by playBounds.minY + radius
    expect(qPrev.hitTargetIds).toEqual([2, 3, 4]);
    expect(qPrev.willRefundCd).toBe(true);
    expect(qPrev.hitsNeededForRefund).toBe(0);
    expect(qPrev.pullPreviews).toHaveLength(3);
    expect(
      computeIronwallQPreview(hero, units, dormantBeast.pos).hitTargetIds,
    ).toContain(dormantBeast.id);
    const companionHero = { ...hero, isPlayer: false };
    expect(
      computeIronwallQPreview(companionHero, units, dormantBeast.pos).hitTargetIds,
    ).not.toContain(dormantBeast.id);

    // Rooted hero: Q preview reports blockedByRoot & canCast=false, W/E/R still allowed
    hero.statuses.push({ id: 'rt_1', kind: 'root', sourceId: 2, remainingTicks: 60, magnitude: 1 });
    const qRooted = computeIronwallQPreview(hero, units, { x: 600, y: 700 });
    expect(qRooted.blockedByRoot).toBe(true);
    expect(qRooted.canCast).toBe(false);
    expect(computeIronwallWPreview(hero, units).canCast).toBe(true);
    hero.statuses = [];

    // 2) W preview: picks towerB (id 10) on equal distance tie-break & exact 40% shared shield
    const wPrev = computeIronwallWPreview(hero, units);
    expect(wPrev.canCast).toBe(true);
    expect(wPrev.sharedTowerId).toBe(towerB.id);
    expect(wPrev.damageReductionPercent).toBe(Math.round(IRONWALL_W_DAMAGE_REDUCTION * 100));
    expect(wPrev.sharedTowerShield).toBeCloseTo(wPrev.selfShield * IRONWALL_W_TOWER_SHIELD_RATIO, 5);

    // 3) E preview: 220px radius excludes invuln & dormant beast; siege+splitter flagged priority while mid-lane melee is not (until near towerA)
    const ePrev = computeIronwallEPreview(hero, units);
    expect(ePrev.canCast).toBe(true);
    expect(ePrev.unlocked).toBe(true);
    expect(ePrev.tauntTargetIds).toEqual([2, 3, 4]);
    expect(ePrev.priorityTargetIds).toEqual([2, 3]);
    expect(ePrev.tauntDurationSeconds).toBeCloseTo(2.8, 3);
    expect(ePrev.armorShredPercent).toBe(28);
    const towerAttackerMelee = { ...melee, pos: { x: 600, y: 1030 } };
    expect(
      computeIronwallEPreview(hero, [hero, towerA, towerAttackerMelee]).priorityTargetIds,
    ).toEqual([melee.id]);

    // 4) R preview: 300px radius, Lv12 detonatesOnExpire=true, excludes invuln & dormant beast & farEnemy
    const rPrev = computeIronwallRPreview(hero, units);
    expect(rPrev.canCast).toBe(true);
    expect(rPrev.detonatesOnExpire).toBe(true);
    expect(rPrev.rootTargetIds).toEqual([2, 3, 4]);
    expect(rPrev.durationSeconds).toBeCloseTo(3.8, 3);
    expect(rPrev.detonateDamage).toBeCloseTo(
      (rPrev.initialDamage / IRONWALL_R_INITIAL_RATIO) * IRONWALL_R_DETONATE_RATIO,
      4,
    );

    // Lv6 R preview: detonatesOnExpire=false, detonateDamage=0
    const heroLv6 = makeIronwallHero(99, { x: 600, y: 1200 }, 6);
    const rPrevLv6 = computeIronwallRPreview(heroLv6, units);
    expect(rPrevLv6.detonatesOnExpire).toBe(false);
    expect(rPrevLv6.detonateDamage).toBe(0);

    // 5) Live telemetry & deterministic Beat 2 zones ('裂垣返冷' & 7x '千钧震波' & '千钧引爆')
    const harness = createMockHarness(units);
    const sys = createHeroSystem();
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    const snapW = sys.getIronwallSnapshot(hero.id);
    expect(snapW.lastSharedTowerId).toBe(towerB.id);
    expect(snapW.lastSharedTowerShieldAmount).toBe(Math.round(wPrev.sharedTowerShield));
    expect(snapW.towerShieldShareRemainingSeconds).toBeCloseTo(3.5, 2);

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', { x: 600, y: 700 })).toBe(true);
    const snapQ = sys.getIronwallSnapshot(hero.id);
    expect(snapQ.lastQHitCount).toBe(3);
    expect(snapQ.lastQRefunded).toBe(true);
    expect(snapQ.qRefundFlashRemainingSeconds).toBeCloseTo(
      IRONWALL_Q_REFUND_FLASH_TICKS / SIM_TICK_RATE,
      2,
    );
    const qRefundZone = harness.zones.find((z) => z.label === '裂垣返冷');
    expect(qRefundZone).toBeDefined();
    expect(qRefundZone?.remainingTicks).toBe(IRONWALL_Q_REFUND_VFX_TICKS);
    expect(qRefundZone?.color).toBe(IRONWALL_ACCENT_COLOR);
    expect(qRefundZone?.dps).toBeUndefined();
    expect(qRefundZone?.detonateDamage).toBeUndefined();
    expect(qRefundZone?.slowMagnitude).toBeUndefined();

    // Move hero back to center of enemies & cast Lv12 R -> 7 '千钧震波' Beat 2 zones + 1 '千钧引爆' Beat 3 zone
    hero.pos = { x: 600, y: 1060 };
    hero.mana = hero.maxMana;
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R')).toBe(true);
    const snapRStart = sys.getIronwallSnapshot(hero.id);
    expect(snapRStart.sealRingDetonatesOnExpire).toBe(true);
    expect(snapRStart.sealRingTotalDurationSeconds).toBeCloseTo(3.8, 2);
    expect(snapRStart.sealRingRootedCount).toBe(3);

    for (let t = 0; t < 228; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }

    const tremorZones = harness.zones.filter((z) => z.label === '千钧震波');
    expect(tremorZones).toHaveLength(7);
    expect(tremorZones[0]?.remainingTicks).toBe(IRONWALL_R_TREMOR_VFX_TICKS);
    expect(tremorZones[0]?.dps).toBeUndefined();
    expect(tremorZones[0]?.detonateDamage).toBeUndefined();
    expect(tremorZones[0]?.slowMagnitude).toBeUndefined();
    const snapREnd = sys.getIronwallSnapshot(hero.id);
    expect(snapREnd.activeSealRings).toBe(0);
    expect(snapREnd.lastRDetonateHitCount).toBe(3);
    expect(snapREnd.rDetonateFlashRemainingSeconds).toBeCloseTo(
      IRONWALL_R_DETONATE_FLASH_TICKS / SIM_TICK_RATE,
      2,
    );

    // 6) Defensive boundary guards: NaN/negative shareRadius, NaN coordinates, stun/silence control lock, Lv1 locked E/R
    expect(findNearestShareableAllyTower(hero, units, Number.NaN)).toBeNull();
    expect(findNearestShareableAllyTower(hero, units, -50)).toBeNull();
    const nanEnemy = makeEnemy(88, { x: Number.NaN, y: Number.NaN }, { hp: 1000, maxHp: 1000 });
    expect(computeIronwallQPreview(hero, [hero, nanEnemy], { x: 600, y: 800 }).hitTargetIds).toEqual([]);
    expect(computeIronwallEPreview(hero, [hero, nanEnemy]).tauntTargetIds).toEqual([]);
    expect(computeIronwallRPreview(hero, [hero, nanEnemy]).totalTargetIds).toEqual([]);

    const nanHero = makeIronwallHero(89, { x: Number.NaN, y: Number.NaN }, 12);
    const nanQ = computeIronwallQPreview(nanHero, [nanHero, melee], { x: 600, y: 800 });
    expect(Number.isFinite(nanQ.endPos.x)).toBe(true);
    expect(Number.isFinite(nanQ.endPos.y)).toBe(true);
    expect(computeIronwallWPreview(nanHero, [nanHero, towerA]).sharedTowerId).toBeNull();
    expect(computeIronwallEPreview(nanHero, [nanHero, melee]).tauntTargetIds).toEqual([]);
    expect(computeIronwallRPreview(nanHero, [nanHero, melee]).totalTargetIds).toEqual([]);

    const stunnedHero = makeIronwallHero(90, { x: 600, y: 1200 }, 12);
    stunnedHero.statuses.push({ id: 'st_stun', kind: 'stun', sourceId: 2, remainingTicks: 40, magnitude: 1 });
    expect(computeIronwallQPreview(stunnedHero, units).blockedByControl).toBe(true);
    expect(computeIronwallQPreview(stunnedHero, units).canCast).toBe(false);
    expect(computeIronwallWPreview(stunnedHero, units).blockedByControl).toBe(true);
    expect(computeIronwallWPreview(stunnedHero, units).canCast).toBe(false);
    expect(computeIronwallEPreview(stunnedHero, units).blockedByControl).toBe(true);
    expect(computeIronwallEPreview(stunnedHero, units).canCast).toBe(false);
    expect(computeIronwallRPreview(stunnedHero, units).blockedByControl).toBe(true);
    expect(computeIronwallRPreview(stunnedHero, units).canCast).toBe(false);

    const lv1Hero = makeIronwallHero(91, { x: 600, y: 1200 }, 1);
    const lv1E = computeIronwallEPreview(lv1Hero, units);
    const lv1R = computeIronwallRPreview(lv1Hero, units);
    expect(lv1E.unlocked).toBe(false);
    expect(lv1E.canCast).toBe(false);
    expect(lv1R.unlocked).toBe(false);
    expect(lv1R.canCast).toBe(false);
  });

  it('[P1-3] skips same-tick decrements for wFortifyTicks and rockDecayTicks so W 12% DR expires on the exact same tick as the 210-tick shield, without deadlocking static ticks', () => {
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 6);
    const enemy = makeEnemy(2, { x: 600, y: 1120 }, { hp: 3000, maxHp: 3000 });
    const harness = createMockHarness([hero, enemy]);
    const sys = createHeroSystem();

    // Advance to tick 100 (matching SimWorld tick progression), cast W in Step 2, then run same-tick Step 3 onHeroTick
    harness.advanceTick(100);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    sys.hooks.onHeroTick?.(harness.ctx, hero);

    // Same-tick Step 3 must NOT shave 1 tick off wFortifyTicks
    expect(sys.getIronwallSnapshot(hero.id).wFortifyRemainingSeconds).toBeCloseTo(3.5, 2);

    // After 209 subsequent ticks (ticks 101..309): shield has remainingTicks === 1, and W 12% DR MUST still be active!
    for (let t = 1; t <= 209; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(hero.shield).toBeGreaterThan(0);
    expect(
      hero.statuses.some(
        (s) =>
          s.kind === 'damage_reduction' &&
          Math.abs(s.magnitude - IRONWALL_W_DAMAGE_REDUCTION) < 1e-6 &&
          s.remainingTicks === 1,
      ),
    ).toBe(true);

    // On tick 310 (exact 210th tick after cast): both shield and W 12% DR expire together
    harness.advanceTick(1);
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(hero.shield).toBe(0);
    expect(hero.statuses.filter((s) => s.kind === 'damage_reduction')).toHaveLength(0);
    expect(sys.getIronwallSnapshot(hero.id).wFortifyRemainingSeconds).toBe(0);

    // Same-tick damage taken builds rockStacks and pairs rockDecayTicks (300 ticks) with passiveDrStatusId
    harness.advanceTick(1);
    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, enemy, 20, 'physical');
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(1);
    expect(sys.getIronwallSnapshot(hero.id).rockDecayRemainingSeconds).toBeCloseTo(5.0, 2);
    for (let t = 1; t <= IRONWALL_PASSIVE_DECAY_TICKS - 1; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, hero);
    }
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(1);
    expect(
      hero.statuses.some(
        (s) =>
          s.kind === 'damage_reduction' &&
          Math.abs(s.magnitude - IRONWALL_PASSIVE_DR_PER_STACK) < 1e-6 &&
          s.remainingTicks === 1,
      ),
    ).toBe(true);
    harness.advanceTick(1);
    sys.hooks.onHeroTick?.(harness.ctx, hero);
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(0);
    expect(hero.statuses.filter((s) => s.kind === 'damage_reduction')).toHaveLength(0);

    // Direct runtime state verification: same-tick rockDecayTicks & wFortifyTicks guard, next-tick decrement,
    // static-tick non-deadlock, 10-stack shockwave reset, companion post-tick cast, and death reset of *UpdatedTick to -1
    const hero2 = makeIronwallHero(10, { x: 600, y: 1200 }, 6);
    const enemy2 = makeEnemy(11, { x: 600, y: 1120 }, { hp: 3000, maxHp: 3000 });
    const harness2 = createMockHarness([hero2, enemy2]);
    const state = createIronwallRuntimeState();
    expect(state.rockDecayUpdatedTick).toBe(-1);
    expect(state.wFortifyUpdatedTick).toBe(-1);

    harness2.advanceTick(50);
    expect(castIronwallSkill(harness2.ctx, hero2, 'W', state, 0, 0)).toBe(true);
    onIronwallDamageTaken(harness2.ctx, hero2, enemy2, 20, state);
    expect(state.wFortifyTicks).toBe(210);
    expect(state.rockDecayTicks).toBe(IRONWALL_PASSIVE_DECAY_TICKS);

    // Same-tick tickIronwall skips decrement once and resets *UpdatedTick to -1
    tickIronwall(harness2.ctx, hero2, state);
    expect(state.wFortifyTicks).toBe(210);
    expect(state.rockDecayTicks).toBe(IRONWALL_PASSIVE_DECAY_TICKS);
    expect(state.wFortifyUpdatedTick).toBe(-1);
    expect(state.rockDecayUpdatedTick).toBe(-1);

    // Static-tick robustness: a second call on the same tick decrements cleanly instead of deadlocking
    tickIronwall(harness2.ctx, hero2, state);
    expect(state.wFortifyTicks).toBe(209);
    expect(state.rockDecayTicks).toBe(IRONWALL_PASSIVE_DECAY_TICKS - 1);

    // Reaching 10 rockStacks clears rockDecayTicks and resets rockDecayUpdatedTick to -1
    harness2.advanceTick(1);
    for (let hit = 2; hit <= 9; hit += 1) {
      onIronwallDamageTaken(harness2.ctx, hero2, enemy2, 20, state);
    }
    expect(state.rockStacks).toBe(9);
    expect(state.rockDecayUpdatedTick).toBe(harness2.ctx.world.tick);
    const shockwave = onIronwallDamageTaken(harness2.ctx, hero2, enemy2, 20, state);
    expect(shockwave.triggeredShockwave).toBe(true);
    expect(state.rockStacks).toBe(0);
    expect(state.rockDecayTicks).toBe(0);
    expect(state.rockDecayUpdatedTick).toBe(-1);

    // Companion Step-3b cast (AFTER onHeroTick on tick T): next tick T+1 must decrement normally (no +1 extra tick)
    harness2.advanceTick(1);
    tickIronwall(harness2.ctx, hero2, state);
    hero2.skillCooldownTicks!.W = 0;
    hero2.mana = hero2.maxMana;
    expect(castIronwallSkill(harness2.ctx, hero2, 'W', state, 0, 0)).toBe(true);
    expect(state.wFortifyUpdatedTick).toBe(harness2.ctx.world.tick);
    harness2.advanceTick(1);
    tickIronwall(harness2.ctx, hero2, state);
    expect(state.wFortifyTicks).toBe(209);

    // Same-tick refresh followed by death clears *UpdatedTick to -1
    harness2.advanceTick(1);
    hero2.skillCooldownTicks!.W = 0;
    hero2.mana = hero2.maxMana;
    expect(castIronwallSkill(harness2.ctx, hero2, 'W', state, 0, 0)).toBe(true);
    onIronwallDamageTaken(harness2.ctx, hero2, enemy2, 20, state);
    hero2.alive = false;
    hero2.hp = 0;
    tickIronwall(harness2.ctx, hero2, state);
    expect(state.wFortifyTicks).toBe(0);
    expect(state.rockDecayTicks).toBe(0);
    expect(state.wFortifyUpdatedTick).toBe(-1);
    expect(state.rockDecayUpdatedTick).toBe(-1);

    // onMatchReset clears runtime state cleanly
    sys.hooks.onMatchReset?.();
    expect(sys.getIronwallSnapshot(hero.id).wFortifyRemainingSeconds).toBe(0);
    expect(sys.getIronwallSnapshot(hero.id).rockStacks).toBe(0);

    // Real SimWorld Step 2 -> Step 3 parity: W shield (210 ticks) and 12% DR (wDrStatusId) expire on exact same tick
    const worldHeroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261201,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: worldHeroSys.hooks,
    });
    const playerId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'cast_skill', heroId: playerId, slot: 'W' });
    world.step();
    const afterCastHero = world.getWorldView().units.find((u) => u.id === playerId)!;
    expect(afterCastHero.shield).toBeGreaterThan(0);
    expect(worldHeroSys.getIronwallSnapshot(playerId).wFortifyRemainingSeconds).toBeCloseTo(3.5, 2);

    for (let t = 1; t <= 209; t += 1) {
      world.step();
    }
    const tick209Hero = world.getWorldView().units.find((u) => u.id === playerId)!;
    expect(tick209Hero.shield).toBeGreaterThan(0);
    expect(
      tick209Hero.statuses.some(
        (s) =>
          s.kind === 'damage_reduction' &&
          Math.abs(s.magnitude - IRONWALL_W_DAMAGE_REDUCTION) < 1e-6 &&
          s.remainingTicks === 1,
      ),
    ).toBe(true);
    expect(worldHeroSys.getIronwallSnapshot(playerId).wFortifyRemainingSeconds).toBeGreaterThan(0);

    world.step();
    const tick210Hero = world.getWorldView().units.find((u) => u.id === playerId)!;
    expect(tick210Hero.shield).toBe(0);
    expect(tick210Hero.statuses.filter((s) => s.kind === 'damage_reduction')).toHaveLength(0);
    expect(worldHeroSys.getIronwallSnapshot(playerId).wFortifyRemainingSeconds).toBe(0);
  });

  it('[P2-8] blocks Q/W/E/R casts while active stun or silence is present, allows expired stun/silence, and does not block taunt in canCastSkill', () => {
    const hero = makeIronwallHero(1, { x: 600, y: 1200 }, 12);
    const enemy = makeEnemy(2, { x: 600, y: 1080 }, { hp: 3000, maxHp: 3000 });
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
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);

    // Active taunt is intentionally NOT blocked inside canCastSkill (handled centrally by SimWorld/companionAi)
    hero.skillCooldownTicks!.W = 0;
    hero.mana = hero.maxMana;
    hero.statuses = [
      { id: 'taunt_1', kind: 'taunt', sourceId: enemy.id, remainingTicks: 60, magnitude: 1 },
    ];
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
  });

  it('aligns computeIronwallWPreview 1:1 with beacon_censer (+22% self shield, +11% shared tower shield)', () => {
    const heroBare = makeIronwallHero(1, { x: 600, y: 1200 }, 12);
    const tower = makeAllyTower(2, { x: 600, y: 1320 });
    const heroCenser: UnitState = { ...heroBare, items: ['beacon_horn', 'beacon_censer'] };

    const barePrev = computeIronwallWPreview(heroBare, [heroBare, tower]);
    const censerPrev = computeIronwallWPreview(heroCenser, [heroCenser, tower]);

    expect(barePrev.sharedTowerId).toBe(tower.id);
    expect(censerPrev.selfShield).toBeCloseTo(barePrev.selfShield * 1.22, 5);
    expect(censerPrev.sharedTowerShield).toBeCloseTo(barePrev.sharedTowerShield * 1.11, 5);

    // Real cast via createHeroSystem + wrapContextWithItemPassives matches preview 1:1
    const liveHero: UnitState = { ...heroBare, items: ['beacon_horn', 'beacon_censer'] };
    const liveTower = makeAllyTower(2, { x: 600, y: 1320 });
    const harness = createMockHarness([liveHero, liveTower]);
    const sys = createHeroSystem();
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, liveHero, 'W')).toBe(true);
    expect(liveHero.shield).toBeCloseTo(censerPrev.selfShield, 4);
    expect(liveTower.shield).toBeCloseTo(censerPrev.sharedTowerShield, 4);
    expect(sys.getIronwallSnapshot(liveHero.id).lastSharedTowerShieldAmount).toBe(
      Math.round(censerPrev.sharedTowerShield),
    );
  });
});
