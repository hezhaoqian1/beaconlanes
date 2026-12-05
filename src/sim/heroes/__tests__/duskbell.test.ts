import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import {
  type DamageRequest,
  type EntityId,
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
  DUSKBELL_CHIME_DECAY_TICKS,
  DUSKBELL_E_PULL_DISTANCE,
  DUSKBELL_E_RANGE,
  DUSKBELL_E_SILENCE_TICKS_BY_RANK,
  DUSKBELL_MAX_CHIME_STACKS,
  DUSKBELL_PASSIVE_DR_PER_STACK,
  DUSKBELL_PASSIVE_FLASH_TICKS,
  DUSKBELL_PASSIVE_GUARD_DR,
  DUSKBELL_PASSIVE_HIT_ICD_TICKS,
  DUSKBELL_PASSIVE_HITS_PER_STACK,
  DUSKBELL_PASSIVE_SHIELD_BASE,
  DUSKBELL_PASSIVE_SHIELD_HP_RATIO,
  DUSKBELL_PASSIVE_SHIELD_TICKS,
  DUSKBELL_PASSIVE_SLOW_MAGNITUDE,
  DUSKBELL_Q_KNOCKBACK_DISTANCE,
  DUSKBELL_Q_MR_SHRED_MIN_FLAT,
  DUSKBELL_Q_MR_SHRED_RATIO,
  DUSKBELL_Q_MR_SHRED_TICKS,
  DUSKBELL_Q_RANGE,
  DUSKBELL_R_ALLY_DR,
  DUSKBELL_R_DURATION_TICKS,
  DUSKBELL_R_EXPIRY_FLASH_TICKS,
  DUSKBELL_R_PULSE_INTERVAL_TICKS,
  DUSKBELL_R_RANGE,
  DUSKBELL_R_STUN_TICKS_BY_RANK,
  DUSKBELL_W_ALLY_SHIELD_RATIO,
  DUSKBELL_W_DAMAGE_REDUCTION,
  DUSKBELL_W_ENEMY_SLOW_MAGNITUDE,
  DUSKBELL_W_TOWER_SHIELD_RATIO,
  castDuskbellSkill,
  computeDuskbellEPreview,
  computeDuskbellQPreview,
  computeDuskbellRPreview,
  computeDuskbellWPreview,
  createDuskbellRuntimeState,
  onDuskbellBasicAttack,
  onDuskbellDamageTaken,
  snapshotDuskbellRuntime,
  tickDuskbell,
} from '../duskbell';
import { createHeroSystem } from '../hooks';
import { getXpToNextLevel, syncHeroUnitStats } from '../leveling';

interface MockWorldHarness {
  readonly ctx: SimContext;
  readonly units: UnitState[];
  readonly zones: ZoneEffectState[];
  readonly events: SimEvent[];
  readonly damageLog: Array<DamageRequest & { dealt: number }>;
  readonly statusLog: Array<{ targetId: EntityId; effect: Omit<StatusEffect, 'id'> }>;
  readonly displaceLog: Array<{ unitId: EntityId; delta: Vec2 }>;
  advanceTick: (ticks?: number) => void;
}

function makeDuskbell(id: EntityId, pos: Vec2, level = 12): UnitState {
  const def = getHeroDefinition('duskbell');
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
    abilityPower: def.baseStats.abilityPower,
    armor: def.baseStats.armor,
    magicResist: def.baseStats.magicResist,
    attackSpeed: def.baseStats.attackSpeed,
    attackRange: def.baseStats.attackRange,
    moveSpeed: def.baseStats.moveSpeed,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x2dd4bf,
    name: def.name,
    heroId: 'duskbell',
    silhouette: 'bell',
    isPlayer: id === 1,
    level,
    xp: 0,
    xpToNext: 140,
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 3, W: 3, E: 2, R: 2 },
    items: [],
  };
  syncHeroUnitStats(hero);
  hero.hp = hero.maxHp;
  hero.mana = hero.maxMana;
  return hero;
}

function makeAllyHero(id: EntityId, pos: Vec2, hpRatio = 1): UnitState {
  return {
    id,
    kind: 'hero',
    team: 'ally',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 18,
    hp: Math.round(700 * hpRatio),
    maxHp: 700,
    shield: 0,
    mana: 300,
    maxMana: 300,
    attackDamage: 70,
    abilityPower: 30,
    armor: 25,
    magicResist: 25,
    attackSpeed: 1,
    attackRange: 300,
    moveSpeed: 210,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x4cc9f0,
    name: `Ally-${id}`,
    heroId: 'windplume',
    silhouette: 'bow',
    isPlayer: false,
    level: 6,
  };
}

function makeAllyTower(id: EntityId, pos: Vec2): UnitState {
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 26,
    hp: 1500,
    maxHp: 1500,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 65,
    abilityPower: 0,
    armor: 30,
    magicResist: 30,
    attackSpeed: 0.85,
    attackRange: 280,
    moveSpeed: 0,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xf4a261,
    name: `Tower-${id}`,
    towerTier: 'outer',
  };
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
    radius: 15,
    hp: 600,
    maxHp: 600,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 30,
    abilityPower: 0,
    armor: 20,
    magicResist: 40,
    attackSpeed: 0.9,
    attackRange: 100,
    moveSpeed: 120,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x6b5b95,
    name: `Enemy-${id}`,
    minionArchetype: 'melee',
    ...overrides,
  };
}

function createMockWorld(units: UnitState[]): MockWorldHarness {
  const zones: ZoneEffectState[] = [];
  const events: SimEvent[] = [];
  const damageLog: Array<DamageRequest & { dealt: number }> = [];
  const statusLog: Array<{ targetId: EntityId; effect: Omit<StatusEffect, 'id'> }> = [];
  const displaceLog: Array<{ unitId: EntityId; delta: Vec2 }> = [];
  let tick = 100;
  let nextZoneId = 9000;
  let nextStatusId = 1;

  const world: SimWorldView = {
    seed: 20261201,
    get tick() {
      return tick;
    },
    phase: 'wave',
    wave: 6,
    maxWaves: 20,
    phaseRemainingTicks: 600,
    mapWidth: 1600,
    mapHeight: 1600,
    activeLanes: ['left', 'mid', 'right'],
    laneWaypoints: {
      left: [
        { x: 320, y: 200 },
        { x: 320, y: 1400 },
      ],
      mid: [
        { x: 800, y: 200 },
        { x: 800, y: 1400 },
      ],
      right: [
        { x: 1280, y: 200 },
        { x: 1280, y: 1400 },
      ],
    },
    beaconId: 99,
    playerHeroId: 1,
    units,
    projectiles: [],
    zones,
    economy: {
      gold: 1000,
      totalEarned: 1000,
      lastWaveInterest: 0,
      kills: 0,
      lastHits: 0,
    },
  };

  const ctx: SimContext = {
    world,
    rng: createRng(20261201),
    applyDamage(req) {
      const target = units.find((u) => u.id === req.targetId);
      if (!target || !target.alive || target.hp <= 0) {
        damageLog.push({ ...req, dealt: 0 });
        return 0;
      }
      if (target.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
        damageLog.push({ ...req, dealt: 0 });
        return 0;
      }
      const dealt = Math.max(1, Math.round(req.amount));
      target.hp = Math.max(0, target.hp - dealt);
      if (target.hp <= 0) {
        target.alive = false;
      }
      damageLog.push({ ...req, dealt });
      return dealt;
    },
    applyHeal(_sourceId, targetId, amount) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive) return 0;
      const before = target.hp;
      target.hp = Math.min(target.maxHp, target.hp + amount);
      return target.hp - before;
    },
    applyStatus(targetId, effect) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive) return;
      target.statuses.push({ ...effect, id: `st_${nextStatusId++}` });
      if (effect.kind === 'shield') {
        target.shield = target.statuses
          .filter((s) => s.kind === 'shield' && s.remainingTicks > 0 && s.magnitude > 0)
          .reduce((sum, s) => sum + s.magnitude, 0);
      }
      statusLog.push({ targetId, effect });
    },
    displaceUnit(unitId, delta) {
      const target = units.find((u) => u.id === unitId);
      if (!target || !target.alive) return;
      target.pos = { x: target.pos.x + delta.x, y: target.pos.y + delta.y };
      displaceLog.push({ unitId, delta: { ...delta } });
    },
    spawnProjectile() {
      return 8000;
    },
    spawnZone(spec) {
      const id = nextZoneId++;
      zones.push({ ...spec, id });
      return id;
    },
    emitEvent(event) {
      events.push(event);
    },
    getUnit(id) {
      return units.find((u) => u.id === id);
    },
    getUnitsInRadius(pos, radius, team) {
      return units.filter(
        (u) =>
          u.alive &&
          u.hp > 0 &&
          (team === undefined || u.team === team) &&
          Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius + u.radius,
      );
    },
    addGold() {},
  };

  return {
    ctx,
    units,
    zones,
    events,
    damageLog,
    statusLog,
    displaceLog,
    advanceTick(ticks = 1) {
      for (let t = 0; t < ticks; t += 1) {
        tick += 1;
        for (const u of units) {
          for (let i = u.statuses.length - 1; i >= 0; i -= 1) {
            u.statuses[i]!.remainingTicks -= 1;
            if (u.statuses[i]!.remainingTicks <= 0) {
              u.statuses.splice(i, 1);
            }
          }
        }
      }
    },
  };
}

describe('Duskbell (暮钟 · 守垣青铎) core mechanics & 1:1 previews', () => {
  it('stacks passive「余韵镇魂」up to 3, decays after 7s, and discharges AoE wave + shield + 3-stack slow', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 10);
    const enemyA = makeEnemy(10, { x: 800, y: 720 });
    const enemyB = makeEnemy(11, { x: 890, y: 720 });
    const invulnEnemy = makeEnemy(12, { x: 800, y: 740 }, {
      statuses: [{ id: 'inv', kind: 'invulnerable', sourceId: 12, remainingTicks: 120, magnitude: 1 }],
    });
    const harness = createMockWorld([hero, enemyA, enemyB, invulnEnemy]);
    const state = createDuskbellRuntimeState();

    // 施放 3 个技能叠满 3 层钟韵
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, { x: 800, y: 650 })).toBe(true);
    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);
    expect(castDuskbellSkill(harness.ctx, hero, 'E', state, 0, 0, { x: 800, y: 600 })).toBe(true);
    expect(state.chimeStacks).toBe(DUSKBELL_MAX_CHIME_STACKS);

    // 命中无敌单位不消耗钟韵
    const skipped = onDuskbellBasicAttack(harness.ctx, hero, invulnEnemy, state, 0);
    expect(skipped.triggeredChimeWave).toBe(false);
    expect(state.chimeStacks).toBe(3);

    // 命中实血敌军消耗 3 层：震出 175 码钟波、自获护盾、满 3 层附带 25% 减速
    const outcome = onDuskbellBasicAttack(harness.ctx, hero, enemyA, state, 0);
    expect(outcome.triggeredChimeWave).toBe(true);
    expect(outcome.stacksConsumed).toBe(3);
    expect(outcome.hitEnemyIds).toEqual([10, 11]);
    expect(outcome.shieldGranted).toBeGreaterThan(0);
    expect(outcome.appliedSlow).toBe(true);
    expect(state.chimeStacks).toBe(0);
    expect(
      enemyA.statuses.some(
        (s) => s.kind === 'slow' && Math.abs(s.magnitude - DUSKBELL_PASSIVE_SLOW_MAGNITUDE) < 1e-4,
      ),
    ).toBe(true);

    // 1 层钟韵在 7 秒无新技能后干净衰减清零
    hero.skillCooldownTicks!.Q = 0;
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, { x: 800, y: 650 })).toBe(true);
    expect(state.chimeStacks).toBe(1);
    for (let t = 0; t < DUSKBELL_CHIME_DECAY_TICKS; t += 1) {
      harness.advanceTick(1);
      tickDuskbell(harness.ctx, hero, state);
    }
    expect(state.chimeStacks).toBe(0);
  });

  it('Q「鸣铎震波」knocks back non-bosses, shreds MR on siege/elite/boss only, and matches Q preview 1:1', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 9);
    const melee = makeEnemy(10, { x: 800, y: 660 }, { minionArchetype: 'melee', magicResist: 40 });
    const siege = makeEnemy(11, { x: 830, y: 580 }, { minionArchetype: 'siege', magicResist: 50 });
    const boss = makeEnemy(12, { x: 775, y: 620 }, { kind: 'boss', magicResist: 60 });
    const sideOut = makeEnemy(13, { x: 1050, y: 680 });
    const harness = createMockWorld([hero, melee, siege, boss, sideOut]);
    const state = createDuskbellRuntimeState();

    const aimPos = { x: 800, y: 500 };
    const preview = computeDuskbellQPreview(hero, aimPos, harness.units);
    expect(preview.hitEnemyIds).toEqual([10, 11, 12]);
    expect(preview.shredEnemyIds).toEqual([11, 12]);

    const meleeBeforeY = melee.pos.y;
    const bossBeforeY = boss.pos.y;
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, aimPos)).toBe(true);

    expect(state.lastQHitCount).toBe(3);
    expect(state.lastQShredCount).toBe(2);
    // 非首领被沿远离方向震退 45px，首领免疫击退
    expect(Math.hypot(melee.pos.x - 800, melee.pos.y - meleeBeforeY)).toBeCloseTo(
      DUSKBELL_Q_KNOCKBACK_DISTANCE,
      1,
    );
    expect(boss.pos.y).toBe(bossBeforeY);
    // 仅攻城兵与首领受 15% 削魔抗
    expect(melee.statuses.some((s) => s.kind === 'mr_shred')).toBe(false);
    expect(siege.statuses.find((s) => s.kind === 'mr_shred')?.magnitude).toBe(
      Math.round(50 * DUSKBELL_Q_MR_SHRED_RATIO),
    );
    expect(boss.statuses.find((s) => s.kind === 'mr_shred')?.magnitude).toBe(
      Math.round(60 * DUSKBELL_Q_MR_SHRED_RATIO),
    );
    expect(sideOut.hp).toBe(sideOut.maxHp);
  });

  it('W「青钟护垣」grants self shield+15% DR, 50% ally hero shield, 25% nearest tower shield, and 20% enemy slow matching W preview 1:1', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 8);
    const nearAlly = makeAllyHero(2, { x: 960, y: 800 });
    const farAlly = makeAllyHero(3, { x: 1200, y: 800 });
    const nearTower = makeAllyTower(4, { x: 800, y: 980 });
    const farTower = makeAllyTower(5, { x: 800, y: 1030 });
    const closeEnemy = makeEnemy(10, { x: 800, y: 630 });
    const farEnemy = makeEnemy(11, { x: 800, y: 500 });
    const harness = createMockWorld([
      hero,
      nearAlly,
      farAlly,
      nearTower,
      farTower,
      closeEnemy,
      farEnemy,
    ]);
    const state = createDuskbellRuntimeState();

    const preview = computeDuskbellWPreview(hero, harness.units);
    expect(preview.allyHeroIds).toEqual([2]);
    expect(preview.sharedTowerId).toBe(4);
    expect(preview.slowedEnemyIds).toEqual([10]);

    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);

    const selfShield = hero.statuses.find((s) => s.kind === 'shield')?.magnitude ?? 0;
    expect(selfShield).toBeGreaterThan(100);
    expect(
      hero.statuses.some(
        (s) => s.kind === 'damage_reduction' && Math.abs(s.magnitude - DUSKBELL_W_DAMAGE_REDUCTION) < 1e-4,
      ),
    ).toBe(true);
    expect(nearAlly.statuses.find((s) => s.kind === 'shield')?.magnitude).toBeCloseTo(
      selfShield * DUSKBELL_W_ALLY_SHIELD_RATIO,
      2,
    );
    expect(farAlly.statuses.some((s) => s.kind === 'shield')).toBe(false);
    expect(nearTower.statuses.find((s) => s.kind === 'shield')?.magnitude).toBeCloseTo(
      selfShield * DUSKBELL_W_TOWER_SHIELD_RATIO,
      2,
    );
    expect(farTower.statuses.some((s) => s.kind === 'shield')).toBe(false);
    expect(
      closeEnemy.statuses.some(
        (s) => s.kind === 'slow' && Math.abs(s.magnitude - DUSKBELL_W_ENEMY_SLOW_MAGNITUDE) < 1e-4,
      ),
    ).toBe(true);
    expect(farEnemy.statuses.some((s) => s.kind === 'slow')).toBe(false);
  });

  it('E「定音镇魂」silences BEFORE damage (suppressing lethal splitter), pulls non-bosses 45px, and matches E preview 1:1', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 10);
    const dyingSplitter = makeEnemy(10, { x: 800, y: 500 }, { hp: 20, eliteAffix: 'splitter' });
    const pullTarget = makeEnemy(11, { x: 900, y: 500 }, { hp: 800 });
    const harness = createMockWorld([hero, dyingSplitter, pullTarget]);
    const state = createDuskbellRuntimeState();

    const aimPos = { x: 800, y: 500 };
    const preview = computeDuskbellEPreview(hero, aimPos, harness.units);
    expect(preview.hitEnemyIds).toEqual([10, 11]);

    expect(castDuskbellSkill(harness.ctx, hero, 'E', state, 0, 0, aimPos)).toBe(true);

    // 残血分裂精英被击杀时身上已提前挂上 silence
    expect(dyingSplitter.alive).toBe(false);
    expect(
      dyingSplitter.statuses.some(
        (s) => s.kind === 'silence' && s.remainingTicks === DUSKBELL_E_SILENCE_TICKS_BY_RANK[1],
      ),
    ).toBe(true);
    // 存活目标被拉向中心 45px
    expect(pullTarget.pos.x).toBeCloseTo(900 - DUSKBELL_E_PULL_DISTANCE, 1);
  });

  it('R「巨钟镇岳」stuns on drop, sustains non-stacking 18% ally DR for 4s, and triggers expiry burst+shield at Lv12 only', () => {
    const heroLv6 = makeDuskbell(1, { x: 800, y: 800 }, 6);
    const allyLv6 = makeAllyHero(2, { x: 820, y: 650 });
    const enemyLv6 = makeEnemy(10, { x: 800, y: 600 }, { hp: 2000, maxHp: 2000 });
    const h6 = createMockWorld([heroLv6, allyLv6, enemyLv6]);
    const state6 = createDuskbellRuntimeState();

    const rCenter = { x: 800, y: 600 };
    const preview6 = computeDuskbellRPreview(heroLv6, rCenter, h6.units);
    expect(preview6.stunnedEnemyIds).toEqual([10]);
    expect(preview6.protectedAllyIds).toEqual([1, 2]);

    expect(castDuskbellSkill(h6.ctx, heroLv6, 'R', state6, 0, 0, rCenter)).toBe(true);
    expect(enemyLv6.statuses.find((s) => s.kind === 'stun')?.remainingTicks).toBe(
      DUSKBELL_R_STUN_TICKS_BY_RANK[0],
    );
    expect(allyLv6.statuses.filter((s) => s.kind === 'damage_reduction').length).toBe(1);
    expect(allyLv6.statuses.find((s) => s.kind === 'damage_reduction')?.magnitude).toBeCloseTo(
      DUSKBELL_R_ALLY_DR,
      4,
    );

    // 推进 4 秒：每 0.5s 刷新不重复叠加减伤，且 Lv6 结束无二震护盾
    for (let t = 0; t < DUSKBELL_R_DURATION_TICKS; t += 1) {
      h6.advanceTick(1);
      tickDuskbell(h6.ctx, heroLv6, state6);
      expect(allyLv6.statuses.filter((s) => s.kind === 'damage_reduction').length).toBeLessThanOrEqual(1);
    }
    expect(state6.sanctuaries.length).toBe(0);
    expect(allyLv6.statuses.some((s) => s.kind === 'shield')).toBe(false);

    // Lv12 R 满级结束触发二震爆发与友军护盾
    const heroLv12 = makeDuskbell(1, { x: 800, y: 800 }, 12);
    const allyLv12 = makeAllyHero(2, { x: 820, y: 650 });
    const enemyLv12 = makeEnemy(10, { x: 800, y: 600 }, { hp: 3000, maxHp: 3000 });
    const h12 = createMockWorld([heroLv12, allyLv12, enemyLv12]);
    const state12 = createDuskbellRuntimeState();

    expect(castDuskbellSkill(h12.ctx, heroLv12, 'R', state12, 0, 0, rCenter)).toBe(true);
    expect(enemyLv12.statuses.find((s) => s.kind === 'stun')?.remainingTicks).toBe(
      DUSKBELL_R_STUN_TICKS_BY_RANK[1],
    );
    for (let t = 0; t < DUSKBELL_R_DURATION_TICKS; t += 1) {
      h12.advanceTick(1);
      tickDuskbell(h12.ctx, heroLv12, state12);
    }
    const snap12 = snapshotDuskbellRuntime(state12);
    expect(snap12.lastRExpiryHitCount).toBe(1);
    expect(snap12.rExpiryFlashRemainingSeconds).toBeGreaterThan(0);
    expect(allyLv12.statuses.some((s) => s.kind === 'shield')).toBe(true);
    // R 0.5s 脉动刷新减速不重复堆叠
    expect(enemyLv12.statuses.filter((s) => s.kind === 'slow').length).toBeLessThanOrEqual(1);
    // 闪耀窗口过期后，lastRExpiryHitCount 干净归零
    for (let t = 0; t < DUSKBELL_R_EXPIRY_FLASH_TICKS; t += 1) {
      tickDuskbell(h12.ctx, heroLv12, state12);
    }
    expect(snapshotDuskbellRuntime(state12).lastRExpiryHitCount).toBe(0);
  });

  it('[R4-CROSS-1] skips dormant neutral beast on passive splash, out-of-lair W slow, and R sanctuary pulses/expiry while cleaning state on death and sanitizing NaN', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
    const laneMinion = makeEnemy(10, { x: 800, y: 710 }, { hp: 2000, maxHp: 2000 });
    const dormantBeast = makeEnemy(88, { x: 800, y: 620 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    });
    const harness = createMockWorld([hero, laneMinion, dormantBeast]);
    const state = createDuskbellRuntimeState();

    // 1. W 站位距休眠巨兽 180px（> 115px 兽巢线）：W 减速跳过休眠巨兽且预览 1:1 对齐
    expect(computeDuskbellWPreview(hero, harness.units).slowedEnemyIds).toEqual([10]);
    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);
    expect(dormantBeast.statuses.some((s) => s.kind === 'slow')).toBe(false);

    // 2. 玩家普攻林边常规小兵触发被动钟波（175px 覆盖巨兽）：绝不溅射误拉休眠巨兽
    const wave = onDuskbellBasicAttack(harness.ctx, hero, laneMinion, state, 0);
    expect(wave.hitEnemyIds).toEqual([10]);
    expect(dormantBeast.hp).toBe(4000);

    // 3. R 结界落点仅在 0.5s 脉动与 12 级二震中跳过休眠巨兽（落钟中心选在 800,720，巨兽位于 620 处于结界内）
    state.sanctuaries.push({
      center: { x: 800, y: 720 },
      radius: 230,
      remainingTicks: 31,
      totalTicks: DUSKBELL_R_DURATION_TICKS,
      pulseCountdown: 1,
      pulseDamage: 30,
      burstOnExpire: true,
      expiryBurstDamage: 120,
      expiryShieldAmount: 100,
      magicPen: 0,
      createdTick: -1,
    });
    for (let t = 0; t < 31; t += 1) {
      tickDuskbell(harness.ctx, hero, state);
    }
    expect(dormantBeast.hp).toBe(4000);
    expect(dormantBeast.statuses.length).toBe(0);

    // 4. 阵亡时清零钟韵、护垣与被动闪耀态；非有限 hero.pos 预览绝不传播 NaN
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, { x: 800, y: 650 })).toBe(true);
    expect(state.chimeStacks).toBe(1);
    hero.alive = false;
    hero.hp = 0;
    tickDuskbell(harness.ctx, hero, state);
    const deadSnap = snapshotDuskbellRuntime(state);
    expect(deadSnap.chimeStacks).toBe(0);
    expect(deadSnap.wFortifyRemainingSeconds).toBe(0);
    expect(deadSnap.lastPassiveStacksConsumed).toBe(0);

    const brokenHero = { ...hero, alive: true, hp: 100, pos: { x: Number.NaN, y: Number.POSITIVE_INFINITY } };
    const qNaN = computeDuskbellQPreview(brokenHero, undefined, harness.units);
    expect(Number.isFinite(qNaN.origin.x)).toBe(true);
    expect(Number.isFinite(qNaN.origin.y)).toBe(true);
    expect(DUSKBELL_PASSIVE_FLASH_TICKS).toBeGreaterThan(0);
  });

  it('integrates cleanly with createHeroSystem() hooks (cast, non-reentrant basic-attack passive, tick, snapshot, reset)', () => {
    const heroSystem = createHeroSystem();
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 10);
    const enemy = makeEnemy(10, { x: 800, y: 710 }, { hp: 1500, maxHp: 1500 });
    const harness = createMockWorld([hero, enemy]);

    // 施放 W 叠 1 层钟韵
    expect(heroSystem.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    expect(heroSystem.getDuskbellSnapshot(hero.id).chimeStacks).toBe(1);

    // 普攻命中触发一次被动钟波（经 internalSkillOrProcDepth 守卫，无递归重入）
    heroSystem.hooks.onHeroDamageDealt?.(harness.ctx, hero, enemy, 80, 'physical', 'basic_attack');
    const snapAfterProc = heroSystem.getDuskbellSnapshot(hero.id);
    expect(snapAfterProc.chimeStacks).toBe(0);
    expect(snapAfterProc.lastPassiveStacksConsumed).toBe(1);

    // 推进 tick 并验证 reset() 清空全部运行态
    heroSystem.hooks.onHeroTick?.(harness.ctx, hero);
    heroSystem.reset();
    const snapReset = heroSystem.getDuskbellSnapshot(hero.id);
    expect(snapReset.chimeStacks).toBe(0);
    expect(snapReset.passiveDrPercent).toBe(0);
    expect(snapReset.wFortifyRemainingSeconds).toBe(0);
    expect(snapReset.lastPassiveStacksConsumed).toBe(0);
  });

  it('stacks chime via enemy hits with 0.25s ICD, maintains passive DR (2%/stack & 5% guard), refreshes passive shield without additive stacking, and clears DR on death', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 10);
    const enemy = makeEnemy(10, { x: 800, y: 730 }, { hp: 2000, maxHp: 2000 });
    const harness = createMockWorld([hero, enemy]);
    const state = createDuskbellRuntimeState();

    // 同帧连续 6 次受击仅计 1 次（受 0.25s ICD 保护，防止瞬间叠满）
    for (let i = 0; i < DUSKBELL_PASSIVE_HITS_PER_STACK; i += 1) {
      onDuskbellDamageTaken(harness.ctx, hero, enemy, 25, state);
    }
    expect(state.chimeStacks).toBe(0);
    expect(state.passiveHitsTowardChime).toBe(1);

    // 每次推进完整 ICD 后再受击 5 次 -> 凑满 6 次叠出 1 层钟韵与 2% 常驻减伤
    for (let i = 1; i < DUSKBELL_PASSIVE_HITS_PER_STACK; i += 1) {
      for (let t = 0; t < DUSKBELL_PASSIVE_HIT_ICD_TICKS; t += 1) {
        tickDuskbell(harness.ctx, hero, state);
        harness.advanceTick(1);
      }
      onDuskbellDamageTaken(harness.ctx, hero, enemy, 25, state);
    }
    expect(state.chimeStacks).toBe(1);
    expect(snapshotDuskbellRuntime(state).passiveDrPercent).toBe(
      Math.round(DUSKBELL_PASSIVE_DR_PER_STACK * 100),
    );
    expect(
      hero.statuses.filter((s) => s.kind === 'damage_reduction' && s.id === state.passiveDrStatusId),
    ).toHaveLength(1);

    // 普攻清层：赋予被动护盾与 5% 余韵护体减伤；再叠 1 层后二次普攻原位刷新护盾而不无限叠层（校验 hero.shield 与 status.magnitude 精确不翻倍）
    const firstWave = onDuskbellBasicAttack(harness.ctx, hero, enemy, state, 0);
    expect(firstWave.triggeredChimeWave).toBe(true);
    expect(snapshotDuskbellRuntime(state).passiveDrPercent).toBe(
      Math.round(DUSKBELL_PASSIVE_GUARD_DR * 100),
    );
    const firstShields = hero.statuses.filter((s) => s.kind === 'shield');
    expect(firstShields).toHaveLength(1);
    expect(hero.shield).toBeCloseTo(firstWave.shieldGranted, 4);
    expect(firstShields[0]!.magnitude).toBeCloseTo(firstWave.shieldGranted, 4);

    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, { x: 800, y: 700 })).toBe(true);
    const secondWave = onDuskbellBasicAttack(harness.ctx, hero, enemy, state, 0);
    expect(secondWave.triggeredChimeWave).toBe(true);
    const secondShields = hero.statuses.filter((s) => s.kind === 'shield');
    expect(secondShields).toHaveLength(1);
    expect(hero.shield).toBeCloseTo(secondWave.shieldGranted, 4);
    expect(secondShields[0]!.magnitude).toBeCloseTo(secondWave.shieldGranted, 4);

    // 阵亡时彻底清零被动 DR、被动护盾状态与护体计时
    hero.hp = 0;
    hero.alive = false;
    tickDuskbell(harness.ctx, hero, state);
    expect(state.passiveDrStatusId).toBeNull();
    expect(state.passiveShieldStatusId).toBeNull();
    expect(state.passiveGuardTicks).toBe(0);
    expect(state.passiveHitsTowardChime).toBe(0);
    expect(hero.shield).toBe(0);
    expect(hero.statuses.some((s) => s.kind === 'damage_reduction' || s.kind === 'shield')).toBe(
      false,
    );
    expect(DUSKBELL_PASSIVE_SHIELD_TICKS).toBeGreaterThan(0);
  });

  it('prevents beacon_censer (+22% ember_blessing) 1.22^N exponential compounding across repeated passive shield refreshes', () => {
    const heroSystem = createHeroSystem();
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 10);
    hero.items = ['beacon_censer'];
    syncHeroUnitStats(hero);
    hero.hp = hero.maxHp;
    hero.mana = hero.maxMana;
    const enemy = makeEnemy(10, { x: 800, y: 720 }, { hp: 5000, maxHp: 5000 });
    const harness = createMockWorld([hero, enemy]);

    // 先叠满 3 层清层获得香炉增幅后的 3 层被动盾（单次 * 1.22），再连续 4 次 1 层刷新，护盾严禁呈 1.22^N 指数增长
    const expected3StackAmpShield =
      (DUSKBELL_PASSIVE_SHIELD_BASE + hero.maxHp * DUSKBELL_PASSIVE_SHIELD_HP_RATIO) *
      (0.65 + 0.35 * 3) *
      1.22;

    expect(heroSystem.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', { x: 800, y: 700 })).toBe(true);
    hero.skillCooldownTicks!.Q = 0;
    expect(heroSystem.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', { x: 800, y: 700 })).toBe(true);
    hero.skillCooldownTicks!.Q = 0;
    expect(heroSystem.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', { x: 800, y: 700 })).toBe(true);
    heroSystem.hooks.onHeroDamageDealt?.(harness.ctx, hero, enemy, 80, 'physical', 'basic_attack');
    expect(hero.shield).toBeCloseTo(expected3StackAmpShield, 2);

    for (let i = 0; i < 4; i += 1) {
      hero.skillCooldownTicks!.Q = 0;
      hero.mana = hero.maxMana;
      expect(heroSystem.hooks.onHeroSkillCast?.(harness.ctx, hero, 'Q', { x: 800, y: 700 })).toBe(
        true,
      );
      heroSystem.hooks.onHeroDamageDealt?.(harness.ctx, hero, enemy, 80, 'physical', 'basic_attack');
    }

    const activeShields = hero.statuses.filter((s) => s.kind === 'shield' && s.remainingTicks > 0);
    expect(activeShields).toHaveLength(1);
    expect(hero.shield).toBeCloseTo(expected3StackAmpShield, 2);
    expect(activeShields[0]!.magnitude).toBeCloseTo(expected3StackAmpShield, 2);
  });

  it('Slice I3: aligns computeDuskbellWPreview self/ally/tower shields 1:1 with live W cast with and without beacon_censer (+22%/+11%, non-stacking)', () => {
    const makeAllyHero = (id: EntityId, pos: Vec2): UnitState => ({
      id,
      kind: 'hero',
      team: 'ally',
      lane: 'mid',
      name: '风翎',
      heroId: 'windplume',
      accentColor: 0x4ade80,
      pos: { ...pos },
      vel: { x: 0, y: 0 },
      facing: -Math.PI / 2,
      radius: 18,
      hp: 800,
      maxHp: 800,
      shield: 0,
      mana: 300,
      maxMana: 300,
      attackDamage: 60,
      abilityPower: 0,
      attackSpeed: 1,
      attackRange: 280,
      moveSpeed: 195,
      armor: 20,
      magicResist: 20,
      flying: false,
      attackCooldownTicks: 0,
      alive: true,
      statuses: [],
    });
    const makeAllyTower = (id: EntityId, pos: Vec2): UnitState => ({
      id,
      kind: 'tower',
      team: 'ally',
      lane: 'mid',
      name: '中路外塔',
      accentColor: 0xf2b84b,
      pos: { ...pos },
      vel: { x: 0, y: 0 },
      facing: -Math.PI / 2,
      radius: 28,
      hp: 2000,
      maxHp: 2000,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 75,
      abilityPower: 0,
      attackSpeed: 0.9,
      attackRange: 300,
      moveSpeed: 0,
      armor: 35,
      magicResist: 35,
      flying: false,
      attackCooldownTicks: 0,
      alive: true,
      statuses: [],
    });

    // 1. Without beacon_censer: preview matches live cast 1:1; out-of-range returns 0 shared shields
    const bareHero = makeDuskbell(1, { x: 800, y: 800 }, 9);
    const ally = makeAllyHero(2, { x: 920, y: 800 });
    const tower = makeAllyTower(3, { x: 800, y: 960 });
    const barePrev = computeDuskbellWPreview(bareHero, [bareHero, ally, tower]);
    const bareAlonePrev = computeDuskbellWPreview(bareHero, [bareHero]);
    expect(bareAlonePrev.sharedAllyShieldAmount).toBe(0);
    expect(bareAlonePrev.sharedTowerShieldAmount).toBe(0);

    const bareSys = createHeroSystem();
    const bareHarness = createMockWorld([bareHero, ally, tower]);
    expect(bareSys.hooks.onHeroSkillCast?.(bareHarness.ctx, bareHero, 'W')).toBe(true);
    expect(bareHero.shield).toBeCloseTo(barePrev.selfShieldAmount, 4);
    expect(ally.shield).toBeCloseTo(barePrev.sharedAllyShieldAmount, 4);
    expect(tower.shield).toBeCloseTo(barePrev.sharedTowerShieldAmount, 4);

    // 2. With 1x beacon_censer: +22% self & ally shield, +11% tower shield; 2x beacon_censer does not stack
    const censerHero = makeDuskbell(11, { x: 800, y: 800 }, 9);
    censerHero.items = ['beacon_censer'];
    syncHeroUnitStats(censerHero);
    censerHero.hp = censerHero.maxHp;
    censerHero.mana = censerHero.maxMana;
    const ally2 = makeAllyHero(12, { x: 920, y: 800 });
    const tower2 = makeAllyTower(13, { x: 800, y: 960 });
    const censerPrev = computeDuskbellWPreview(censerHero, [censerHero, ally2, tower2]);

    const censerSys = createHeroSystem();
    const censerHarness = createMockWorld([censerHero, ally2, tower2]);
    expect(censerSys.hooks.onHeroSkillCast?.(censerHarness.ctx, censerHero, 'W')).toBe(true);
    expect(censerHero.shield).toBeCloseTo(censerPrev.selfShieldAmount, 4);
    expect(ally2.shield).toBeCloseTo(censerPrev.sharedAllyShieldAmount, 4);
    expect(tower2.shield).toBeCloseTo(censerPrev.sharedTowerShieldAmount, 4);

    const dupHero: UnitState = { ...censerHero, items: ['beacon_censer', 'beacon_censer'] };
    const dupPrev = computeDuskbellWPreview(dupHero, [dupHero, ally2, tower2]);
    expect(dupPrev.selfShieldAmount).toBeCloseTo(censerPrev.selfShieldAmount, 4);
    expect(dupPrev.sharedTowerShieldAmount).toBeCloseTo(censerPrev.sharedTowerShieldAmount, 4);
  });

  it('[P1-1] emits canonical skill_cast coordinates (pos = hero.pos, targetPos = aim/clamped center for Q/E/R; W self-only)', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
    const harness = createMockWorld([hero]);
    const state = createDuskbellRuntimeState();

    // Q aimed diagonally north-east
    const qTarget = { x: 1100, y: 400 };
    const qDx = qTarget.x - hero.pos.x;
    const qDy = qTarget.y - hero.pos.y;
    const qLen = Math.hypot(qDx, qDy);
    const qDir = { x: qDx / qLen, y: qDy / qLen };
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, qTarget)).toBe(true);

    // W self-centered
    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);

    // E clamped past DUSKBELL_E_RANGE (360) along +X
    expect(castDuskbellSkill(harness.ctx, hero, 'E', state, 0, 0, { x: 1500, y: 800 })).toBe(true);

    // R clamped past DUSKBELL_R_RANGE (380) along -Y
    expect(castDuskbellSkill(harness.ctx, hero, 'R', state, 0, 0, { x: 800, y: 100 })).toBe(true);

    const skillEvents = harness.events.filter(
      (ev): ev is Extract<SimEvent, { type: 'skill_cast' }> => ev.type === 'skill_cast',
    );
    expect(skillEvents).toHaveLength(4);

    const [qEv, wEv, eEv, rEv] = skillEvents;
    expect(qEv!.slot).toBe('Q');
    expect(qEv!.pos).toEqual({ x: 800, y: 800 });
    expect(qEv!.targetPos).toBeDefined();
    expect(qEv!.targetPos!.x).toBeCloseTo(800 + qDir.x * DUSKBELL_Q_RANGE * 0.5, 4);
    expect(qEv!.targetPos!.y).toBeCloseTo(800 + qDir.y * DUSKBELL_Q_RANGE * 0.5, 4);

    expect(wEv!.slot).toBe('W');
    expect(wEv!.pos).toEqual({ x: 800, y: 800 });
    expect(wEv!.targetPos).toBeUndefined();

    expect(eEv!.slot).toBe('E');
    expect(eEv!.pos).toEqual({ x: 800, y: 800 });
    expect(eEv!.targetPos).toBeDefined();
    expect(eEv!.targetPos!.x).toBeCloseTo(800 + DUSKBELL_E_RANGE, 4);
    expect(eEv!.targetPos!.y).toBeCloseTo(800, 4);

    expect(rEv!.slot).toBe('R');
    expect(rEv!.pos).toEqual({ x: 800, y: 800 });
    expect(rEv!.targetPos).toBeDefined();
    expect(rEv!.targetPos!.x).toBeCloseTo(800, 4);
    expect(rEv!.targetPos!.y).toBeCloseTo(800 - DUSKBELL_R_RANGE, 4);
  });

  it('[P1-2] uses sourceKind "skill" for passive chime wave and Lv12 R expiry burst, and "dot" for R periodic pulses', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
    const enemy = makeEnemy(10, { x: 800, y: 720 }, { hp: 5000, maxHp: 5000 });
    const harness = createMockWorld([hero, enemy]);
    const state = createDuskbellRuntimeState();

    // 1. Passive chime wave -> sourceKind: 'skill'
    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);
    harness.damageLog.length = 0;
    const wave = onDuskbellBasicAttack(harness.ctx, hero, enemy, state, 0);
    expect(wave.triggeredChimeWave).toBe(true);
    expect(harness.damageLog).toHaveLength(1);
    expect(harness.damageLog[0]!.sourceKind).toBe('skill');

    // 2. R periodic pulse -> sourceKind: 'dot'; Lv12 R expiry burst -> sourceKind: 'skill'
    expect(castDuskbellSkill(harness.ctx, hero, 'R', state, 0, 0, { x: 800, y: 720 })).toBe(true);
    harness.damageLog.length = 0;

    for (let t = 1; t <= DUSKBELL_R_DURATION_TICKS; t += 1) {
      harness.advanceTick(1);
      tickDuskbell(harness.ctx, hero, state);
    }

    const pulseEntries = harness.damageLog.filter((d) => d.sourceKind === 'dot');
    const expiryEntries = harness.damageLog.filter((d) => d.sourceKind === 'skill');
    const otherEntries = harness.damageLog.filter((d) => d.sourceKind === 'other');
    expect(pulseEntries).toHaveLength(DUSKBELL_R_DURATION_TICKS / DUSKBELL_R_PULSE_INTERVAL_TICKS);
    expect(expiryEntries).toHaveLength(1);
    expect(otherEntries).toHaveLength(0);
  });

  it('[P1-3] skips same-tick decrements for sanctuary and personal timers (chimeDecay/passiveGuard/wFortify/passiveFlash) without deadlocking static ticks', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
    const enemy = makeEnemy(10, { x: 800, y: 720 }, { hp: 5000, maxHp: 5000 });
    const harness = createMockWorld([hero, enemy]);
    const state = createDuskbellRuntimeState();

    // Same-tick cast W & R at tick 100
    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);
    expect(castDuskbellSkill(harness.ctx, hero, 'R', state, 0, 0, { x: 800, y: 720 })).toBe(true);
    const expectedWTicks = state.wFortifyTicks;
    expect(expectedWTicks).toBe(210);

    // Same-tick tickDuskbell (SimWorld Step 2 -> Step 3 at tick 100): must NOT decrement any newly created/refreshed timer
    tickDuskbell(harness.ctx, hero, state);
    expect(state.wFortifyTicks).toBe(210);
    expect(state.chimeDecayTicks).toBe(DUSKBELL_CHIME_DECAY_TICKS);
    expect(state.sanctuaries[0]!.remainingTicks).toBe(DUSKBELL_R_DURATION_TICKS);
    expect(state.sanctuaries[0]!.pulseCountdown).toBe(DUSKBELL_R_PULSE_INTERVAL_TICKS);

    // Next tick (tick 101): all timers decrement by exactly 1
    harness.advanceTick(1);
    tickDuskbell(harness.ctx, hero, state);
    expect(state.wFortifyTicks).toBe(209);
    expect(state.chimeDecayTicks).toBe(DUSKBELL_CHIME_DECAY_TICKS - 1);
    expect(state.sanctuaries[0]!.remainingTicks).toBe(DUSKBELL_R_DURATION_TICKS - 1);
    expect(state.sanctuaries[0]!.pulseCountdown).toBe(DUSKBELL_R_PULSE_INTERVAL_TICKS - 1);

    // Same-tick damage-taken refresh of chimeDecayTicks at tick 102
    harness.advanceTick(1);
    onDuskbellDamageTaken(harness.ctx, hero, enemy, 20, state);
    expect(state.chimeDecayTicks).toBe(DUSKBELL_CHIME_DECAY_TICKS);
    tickDuskbell(harness.ctx, hero, state);
    expect(state.chimeDecayTicks).toBe(DUSKBELL_CHIME_DECAY_TICKS);

    // Same-tick basic-attack discharge refreshes passiveGuardTicks & passiveFlashTicks at tick 103
    harness.advanceTick(1);
    const wave = onDuskbellBasicAttack(harness.ctx, hero, enemy, state, 0);
    expect(wave.triggeredChimeWave).toBe(true);
    tickDuskbell(harness.ctx, hero, state);
    expect(state.passiveGuardTicks).toBe(DUSKBELL_PASSIVE_SHIELD_TICKS);
    expect(state.passiveFlashTicks).toBe(DUSKBELL_PASSIVE_FLASH_TICKS);

    // Next tick (tick 104): passiveGuardTicks and passiveFlashTicks decrement by 1
    harness.advanceTick(1);
    tickDuskbell(harness.ctx, hero, state);
    expect(state.passiveGuardTicks).toBe(DUSKBELL_PASSIVE_SHIELD_TICKS - 1);
    expect(state.passiveFlashTicks).toBe(DUSKBELL_PASSIVE_FLASH_TICKS - 1);

    // Static-tick robustness: calling tickDuskbell without advancing ctx.world.tick after a fresh cast
    // skips only the first same-tick call and still decays cleanly instead of freezing forever
    hero.skillCooldownTicks!.Q = 0;
    hero.mana = hero.maxMana;
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, { x: 800, y: 720 })).toBe(true);
    tickDuskbell(harness.ctx, hero, state); // same-tick skip
    expect(state.chimeDecayTicks).toBe(DUSKBELL_CHIME_DECAY_TICKS);
    tickDuskbell(harness.ctx, hero, state); // subsequent static-tick call decrements instead of deadlocking
    expect(state.chimeDecayTicks).toBe(DUSKBELL_CHIME_DECAY_TICKS - 1);
  });

  it('[P1-1 / P1-3] clones finite skill_cast coordinates on undefined/NaN targetPos and resets *UpdatedTick on death while keeping same-tick R sanctuary frame-accurate', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
    hero.facing = 0; // +X
    const enemy = makeEnemy(10, { x: 800, y: 800 }, { hp: 5000, maxHp: 5000 });
    const harness = createMockWorld([hero, enemy]);
    const state = createDuskbellRuntimeState();

    // Cast Q with undefined targetPos, E with NaN targetPos, R with undefined targetPos
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, undefined)).toBe(true);
    expect(
      castDuskbellSkill(harness.ctx, hero, 'E', state, 0, 0, {
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
      }),
    ).toBe(true);
    expect(castDuskbellSkill(harness.ctx, hero, 'R', state, 0, 0, undefined)).toBe(true);
    expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);

    // Mutate hero.pos afterward — previously emitted events must remain immutable snapshots
    hero.pos.x = 1234;
    hero.pos.y = 5678;

    const skillEvents = harness.events.filter(
      (ev): ev is Extract<SimEvent, { type: 'skill_cast' }> => ev.type === 'skill_cast',
    );
    expect(skillEvents).toHaveLength(4);
    const [qEv, eEv, rEv, wEv] = skillEvents;
    expect(qEv!.pos).toEqual({ x: 800, y: 800 });
    expect(qEv!.targetPos).toEqual({ x: 800 + DUSKBELL_Q_RANGE * 0.5, y: 800 });
    expect(eEv!.pos).toEqual({ x: 800, y: 800 });
    expect(eEv!.targetPos).toEqual({ x: 800, y: 800 });
    expect(rEv!.pos).toEqual({ x: 800, y: 800 });
    expect(rEv!.targetPos).toEqual({ x: 800, y: 800 });
    expect(wEv!.pos).toEqual({ x: 800, y: 800 });
    expect(wEv!.targetPos).toBeUndefined();

    // Trigger passive guard & flash on the same tick, then kill Duskbell on that very tick
    const wave = onDuskbellBasicAttack(harness.ctx, hero, enemy, state, 0);
    expect(wave.triggeredChimeWave).toBe(true);
    hero.alive = false;
    hero.hp = 0;

    // Same-tick tickDuskbell while dead: clears all personal timers & *UpdatedTick to -1,
    // while still honoring same-tick createdTick skip for the lingering R sanctuary
    tickDuskbell(harness.ctx, hero, state);
    expect(state.chimeDecayUpdatedTick).toBe(-1);
    expect(state.passiveGuardUpdatedTick).toBe(-1);
    expect(state.wFortifyUpdatedTick).toBe(-1);
    expect(state.passiveFlashUpdatedTick).toBe(-1);
    expect(state.sanctuaries).toHaveLength(1);
    expect(state.sanctuaries[0]!.remainingTicks).toBe(DUSKBELL_R_DURATION_TICKS);
    expect(state.sanctuaries[0]!.pulseCountdown).toBe(DUSKBELL_R_PULSE_INTERVAL_TICKS);

    // Sanctuary continues for exact 240 ticks after cast tick even while Duskbell stays dead
    harness.damageLog.length = 0;
    for (let t = 1; t <= DUSKBELL_R_DURATION_TICKS; t += 1) {
      harness.advanceTick(1);
      tickDuskbell(harness.ctx, hero, state);
    }
    expect(state.sanctuaries).toHaveLength(0);
    expect(harness.damageLog.filter((d) => d.sourceKind === 'dot')).toHaveLength(8);
    expect(harness.damageLog.filter((d) => d.sourceKind === 'skill')).toHaveLength(1);
  });

  it('[SliceA P1-5] safely rejects castDuskbellSkill on non-finite hero.mana or cooldownTicks without mutating state', () => {
    // 1) Corrupt hero.mana (NaN / +Infinity / -Infinity) rejects all slots cleanly
    for (const badMana of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
      const enemy = makeEnemy(10, { x: 800, y: 660 }, { hp: 2000, maxHp: 2000 });
      const harness = createMockWorld([hero, enemy]);
      const state = createDuskbellRuntimeState();
      hero.mana = badMana;

      for (const slot of ['Q', 'W', 'E', 'R'] as const) {
        expect(castDuskbellSkill(harness.ctx, hero, slot, state, 0, 0, { x: 800, y: 660 })).toBe(
          false,
        );
      }
      expect(Object.is(hero.mana, badMana)).toBe(true);
      expect(hero.skillCooldownTicks).toEqual({ Q: 0, W: 0, E: 0, R: 0 });
      expect(state.chimeStacks).toBe(0);
      expect(harness.events).toHaveLength(0);
      expect(harness.zones).toHaveLength(0);
      expect(harness.damageLog).toHaveLength(0);
      expect(enemy.hp).toBe(2000);
    }

    // 2) Corrupt cooldownTicks (NaN / +Infinity / -Infinity) blocks only that slot without spending mana or mutating cooldown
    for (const badCd of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
      const enemy = makeEnemy(10, { x: 800, y: 660 }, { hp: 2000, maxHp: 2000 });
      const harness = createMockWorld([hero, enemy]);
      const state = createDuskbellRuntimeState();
      const manaBefore = hero.mana;
      hero.skillCooldownTicks!.Q = badCd;

      expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, { x: 800, y: 660 })).toBe(
        false,
      );
      expect(hero.mana).toBe(manaBefore);
      expect(Object.is(hero.skillCooldownTicks!.Q, badCd)).toBe(true);
      expect(state.chimeStacks).toBe(0);
      expect(harness.events).toHaveLength(0);
      expect(harness.zones).toHaveLength(0);
      expect(harness.damageLog).toHaveLength(0);
      expect(enemy.hp).toBe(2000);

      // Healthy slot W still casts normally
      expect(castDuskbellSkill(harness.ctx, hero, 'W', state, 0, 0)).toBe(true);
    }

    // 3) Uninitialized skillCooldownTicks stays undefined when hero.mana is NaN; corrupt E/R slots reject cleanly too
    const uninitHero = makeDuskbell(2, { x: 800, y: 800 }, 12);
    delete uninitHero.skillCooldownTicks;
    uninitHero.mana = Number.NaN;
    const uninitHarness = createMockWorld([uninitHero]);
    const uninitState = createDuskbellRuntimeState();
    expect(castDuskbellSkill(uninitHarness.ctx, uninitHero, 'Q', uninitState, 0, 0)).toBe(false);
    expect(uninitHero.skillCooldownTicks).toBeUndefined();

    const slotHero = makeDuskbell(3, { x: 800, y: 800 }, 12);
    const slotHarness = createMockWorld([slotHero]);
    const slotState = createDuskbellRuntimeState();
    slotHero.skillCooldownTicks!.E = Number.NaN;
    slotHero.skillCooldownTicks!.R = Number.NEGATIVE_INFINITY;
    expect(castDuskbellSkill(slotHarness.ctx, slotHero, 'E', slotState, 0, 0, { x: 800, y: 660 })).toBe(
      false,
    );
    expect(castDuskbellSkill(slotHarness.ctx, slotHero, 'R', slotState, 0, 0, { x: 800, y: 660 })).toBe(
      false,
    );
    expect(slotState.chimeStacks).toBe(0);
    expect(castDuskbellSkill(slotHarness.ctx, slotHero, 'Q', slotState, 0, 0, { x: 800, y: 660 })).toBe(
      true,
    );
  });

  it('[SliceA P2-6-2] refreshes same-source Q mr_shred in place on elite and night beast without stacking duplicates while preserving foreign mr_shred', () => {
    const hero = makeDuskbell(1, { x: 800, y: 800 }, 12);
    const elite = makeEnemy(
      10,
      { x: 800, y: 660 },
      { minionArchetype: 'elite', eliteAffix: 'fortified', hp: 5000, maxHp: 5000, magicResist: 60 },
    );
    // Foreign mr_shred from another source must remain independent
    elite.statuses.push({
      id: 'foreign_shred',
      kind: 'mr_shred',
      sourceId: 99,
      remainingTicks: 150,
      magnitude: 6,
    });
    const beast = makeEnemy(
      11,
      { x: 820, y: 620 },
      { kind: 'beast', team: 'neutral', hp: 5000, maxHp: 5000, magicResist: 50 },
    );
    const harness = createMockWorld([hero, elite, beast]);
    const state = createDuskbellRuntimeState();
    const aimPos: Vec2 = { x: 800, y: 500 };

    // First Q hit: applies 1 same-source mr_shred on elite & beast
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, aimPos)).toBe(true);
    expect(state.lastQShredCount).toBe(2);

    const eliteOwnShreds1 = elite.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id,
    );
    const beastOwnShreds1 = beast.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id,
    );
    expect(eliteOwnShreds1).toHaveLength(1);
    expect(eliteOwnShreds1[0]!.magnitude).toBe(Math.round(60 * DUSKBELL_Q_MR_SHRED_RATIO));
    expect(eliteOwnShreds1[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);
    expect(beastOwnShreds1).toHaveLength(1);
    expect(beastOwnShreds1[0]!.magnitude).toBe(Math.round(50 * DUSKBELL_Q_MR_SHRED_RATIO));
    expect(beastOwnShreds1[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);

    // Simulate time passing within the 4s window and higher beast MR before 2nd Q hit
    eliteOwnShreds1[0]!.remainingTicks -= 100;
    beastOwnShreds1[0]!.remainingTicks -= 100;
    beast.magicResist = 80;
    hero.skillCooldownTicks!.Q = 0;
    hero.mana = hero.maxMana;

    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, aimPos)).toBe(true);
    expect(state.lastQShredCount).toBe(2);

    // Must refresh in-place (still exactly 1 status per same sourceId) rather than stacking a 2nd entry
    const eliteOwnShreds2 = elite.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id,
    );
    expect(eliteOwnShreds2).toHaveLength(1);
    expect(eliteOwnShreds2[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);
    expect(eliteOwnShreds2[0]!.magnitude).toBe(Math.round(60 * DUSKBELL_Q_MR_SHRED_RATIO));
    // Foreign mr_shred remains completely untouched (count, duration, and magnitude)
    const foreignShreds = elite.statuses.filter((s) => s.kind === 'mr_shred' && s.sourceId === 99);
    expect(foreignShreds).toHaveLength(1);
    expect(foreignShreds[0]!.remainingTicks).toBe(150);
    expect(foreignShreds[0]!.magnitude).toBe(6);

    const beastOwnShreds2 = beast.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id,
    );
    expect(beastOwnShreds2).toHaveLength(1);
    expect(beastOwnShreds2[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);
    expect(beastOwnShreds2[0]!.magnitude).toBe(Math.round(80 * DUSKBELL_Q_MR_SHRED_RATIO));

    // 3rd Q hit edge cases:
    // - Stronger & longer existing same-source shred on elite is NOT downgraded (Math.max preserved)
    // - Corrupted +Infinity remainingTicks on beast is sanitized back to DUSKBELL_Q_MR_SHRED_TICKS
    // - Corrupted NaN magicResist falls back to DUSKBELL_Q_MR_SHRED_MIN_FLAT (4)
    elite.pos = { x: 800, y: 660 };
    beast.pos = { x: 820, y: 620 };
    eliteOwnShreds2[0]!.magnitude = 14;
    eliteOwnShreds2[0]!.remainingTicks = 300;
    beastOwnShreds2[0]!.remainingTicks = Number.POSITIVE_INFINITY;
    beastOwnShreds2[0]!.magnitude = Number.NaN;
    beast.magicResist = Number.NaN;
    hero.skillCooldownTicks!.Q = 0;
    hero.mana = hero.maxMana;

    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, aimPos)).toBe(true);
    expect(eliteOwnShreds2[0]!.magnitude).toBe(14);
    expect(eliteOwnShreds2[0]!.remainingTicks).toBe(300);
    expect(beastOwnShreds2[0]!.magnitude).toBe(DUSKBELL_Q_MR_SHRED_MIN_FLAT);
    expect(beastOwnShreds2[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);

    // Expired same-source mr_shred (remainingTicks: 0) is ignored so Q applies a fresh active shred
    elite.pos = { x: 800, y: 660 };
    eliteOwnShreds2[0]!.remainingTicks = 0;
    hero.skillCooldownTicks!.Q = 0;
    hero.mana = hero.maxMana;
    expect(castDuskbellSkill(harness.ctx, hero, 'Q', state, 0, 0, aimPos)).toBe(true);
    const activeEliteShreds = elite.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
    );
    expect(activeEliteShreds).toHaveLength(1);
    expect(activeEliteShreds[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);
  });

  it('[SliceA P2-6-2 SimWorld] upserts void_prism shatter_resist and Duskbell Q mr_shred into a single non-stacking 4s debuff in live SimWorld', () => {
    const heroSystem = createHeroSystem();
    let eliteId: EntityId | null = null;
    let duskId: EntityId | null = null;
    let leveled = false;
    const duskPos: Vec2 = { x: 600, y: 1200 };

    const world = new SimWorld({
      seed: 20261202,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer) {
            duskId = hero.id;
            if (!leveled) {
              let xpNeeded = 0;
              for (let lv = hero.level ?? 1; lv < 12; lv += 1) {
                xpNeeded += getXpToNextLevel(lv);
              }
              heroSystem.grantXp(hero, xpNeeded, ctx);
              hero.items = ['void_prism'];
              syncHeroUnitStats(hero);
              leveled = true;
            }
            hero.pos = { ...duskPos };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (eliteId === null) {
              const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
              if (enemy) {
                eliteId = enemy.id;
                enemy.minionArchetype = 'elite';
                enemy.eliteAffix = 'fortified';
                enemy.maxHp = 8000;
                enemy.hp = 8000;
                enemy.magicResist = 60;
              }
            }
            if (eliteId !== null) {
              const liveElite = ctx.getUnit(eliteId);
              if (liveElite && liveElite.alive) {
                // Keep elite safely in Q fan (140px north of Duskbell, outside melee AA range 120)
                liveElite.pos = { x: duskPos.x, y: duskPos.y - 160 };
              }
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 600 && eliteId === null; i += 1) {
      world.step();
    }
    expect(duskId).not.toBeNull();
    expect(eliteId).not.toBeNull();

    // 1st Q cast with void_prism equipped: void_prism procs during applyDamage (180t, 9), then Q upserts same status to 240t (1 entry, NOT 2!)
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: duskId!,
      slot: 'Q',
      targetPos: { x: duskPos.x, y: duskPos.y - 200 },
    });
    const evs1 = world.step();
    const qDmg1 = evs1.find(
      (e): e is Extract<typeof e, { type: 'damage' }> =>
        e.type === 'damage' && e.sourceId === duskId && e.targetId === eliteId && e.damageType === 'magic',
    );
    expect(qDmg1).toBeDefined();

    const eliteAfter1 = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShreds1 = eliteAfter1.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    );
    expect(ownShreds1).toHaveLength(1);
    expect(ownShreds1[0]!.magnitude).toBe(Math.round(60 * DUSKBELL_Q_MR_SHRED_RATIO));
    // Upgraded from void_prism's 180 ticks to Q's exact 240 ticks on cast tick
    expect(ownShreds1[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);

    // Step 60 ticks and cast E inside the 4s window: void_prism refreshes the same status in place
    // and E damage reflects exact 1x 15% shred (9) rather than 2x stacked shred (18)
    for (let t = 0; t < 60; t += 1) {
      world.step();
    }
    const duskNow = world.getWorldView().units.find((u) => u.id === duskId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: duskId!,
      slot: 'E',
      targetPos: { x: duskPos.x, y: duskPos.y - 160 },
    });
    const evsE = world.step();
    const eDmg = evsE.find(
      (e): e is Extract<typeof e, { type: 'damage' }> =>
        e.type === 'damage' && e.sourceId === duskId && e.targetId === eliteId && e.damageType === 'magic',
    );
    expect(eDmg).toBeDefined();

    // Expected magic damage with SINGLE 15% shred (9) + void_prism 20 magicPen => effMR = 60 - 9 - 20 = 31 (NOT 22 from double shred!)
    const eDef = getHeroDefinition('duskbell').skills.E;
    const eRaw =
      eDef.baseValues[1]! +
      duskNow.abilityPower * (eDef.apRatio ?? 0) +
      duskNow.maxHp * (eDef.hpRatio ?? 0);
    const expectedSingleShredDmg = eRaw * (100 / (100 + Math.max(0, 60 - 9 - (duskNow.magicPen ?? 0))));
    const doubleShredDmg = eRaw * (100 / (100 + Math.max(0, 60 - 18 - (duskNow.magicPen ?? 0))));
    expect(eDmg!.amount).toBeCloseTo(expectedSingleShredDmg, 2);
    expect(Math.abs(eDmg!.amount - doubleShredDmg)).toBeGreaterThan(2);

    const eliteAfterE = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShredsAfterE = eliteAfterE.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    );
    expect(ownShredsAfterE).toHaveLength(1);
  });

  it('Slice J1: computes Duskbell E priority interrupts & control-lock and aligns R preview 8-pulse/Lv12 expiry shield (with beacon_censer) 1:1 with live SimSystem', () => {
    const lv1Hero = makeDuskbell(1, { x: 800, y: 800 }, 1);
    expect(computeDuskbellEPreview(lv1Hero, { x: 800, y: 700 }, [lv1Hero]).unlocked).toBe(false);
    expect(computeDuskbellRPreview(lv1Hero, { x: 800, y: 700 }, [lv1Hero]).unlocked).toBe(false);

    // 1. Duskbell E priority interrupts: bomber / healer / splitter included; regular minion & beast excluded; control-lock reflected on Q/W/E/R
    const lv12Hero = makeDuskbell(2, { x: 800, y: 800 }, 12);
    const makeTarget = (
      id: EntityId,
      extra: Partial<UnitState>,
    ): UnitState => ({
      id,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      name: `target_${id}`,
      pos: { x: 800, y: 700 },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 14,
      hp: 600,
      maxHp: 600,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 20,
      abilityPower: 0,
      attackSpeed: 1,
      attackRange: 60,
      moveSpeed: 90,
      armor: 10,
      magicResist: 10,
      flying: false,
      attackCooldownTicks: 0,
      alive: true,
      statuses: [],
      accentColor: 0xef4444,
      ...extra,
    });
    const bomber = makeTarget(10, { minionArchetype: 'bomber' });
    const healer = makeTarget(11, { minionArchetype: 'healer' });
    const splitter = makeTarget(12, { eliteAffix: 'splitter' });
    const regular = makeTarget(13, { minionArchetype: 'melee' });
    const beast = makeTarget(14, { kind: 'beast', eliteAffix: 'splitter' });
    const ePrev = computeDuskbellEPreview(lv12Hero, { x: 800, y: 700 }, [
      lv12Hero,
      bomber,
      healer,
      splitter,
      regular,
      beast,
    ]);
    expect(ePrev.unlocked).toBe(true);
    expect(ePrev.blockedByControl).toBe(false);
    expect(ePrev.hitEnemyIds).toEqual([10, 11, 12, 13, 14]);
    expect(ePrev.priorityInterruptTargetIds).toEqual([10, 11, 12]);

    const stunnedHero: UnitState = {
      ...lv12Hero,
      statuses: [{ id: 'st1', kind: 'stun', sourceId: 99, remainingTicks: 30, magnitude: 1 }],
    };
    expect(computeDuskbellQPreview(stunnedHero, { x: 800, y: 700 }, [stunnedHero]).blockedByControl).toBe(true);
    expect(computeDuskbellWPreview(stunnedHero, [stunnedHero]).blockedByControl).toBe(true);
    expect(computeDuskbellEPreview(stunnedHero, { x: 800, y: 700 }, [stunnedHero]).blockedByControl).toBe(true);
    expect(computeDuskbellRPreview(stunnedHero, { x: 800, y: 700 }, [stunnedHero]).blockedByControl).toBe(true);

    // 2. Duskbell R preview: Lv6 has 8-pulse damage & burstsOnExpire=false; Lv12 expiry ally shield matches createHeroSystem() 1:1 with & without beacon_censer
    const lv6Hero = makeDuskbell(3, { x: 800, y: 800 }, 6);
    const lv6Prev = computeDuskbellRPreview(lv6Hero, { x: 800, y: 750 }, [lv6Hero]);
    expect(lv6Prev.unlocked).toBe(true);
    expect(lv6Prev.burstsOnExpire).toBe(false);
    expect(lv6Prev.pulseTotalDamage).toBeGreaterThan(0);
    expect(lv6Prev.expiryBurstDamage).toBe(0);
    expect(lv6Prev.expiryAllyShieldAmount).toBe(0);

    // Out-of-radius center with no allies inside -> expiryAllyShieldAmount === 0
    const farNoAllyPrev = computeDuskbellRPreview(lv12Hero, { x: 800, y: 420 }, [lv12Hero]);
    expect(farNoAllyPrev.protectedAllyIds).toEqual([]);
    expect(farNoAllyPrev.expiryAllyShieldAmount).toBe(0);

    // Live 1:1 check via createHeroSystem() WITH beacon_censer (+22%) & non-stacking 2x beacon_censer
    const censerHero = makeDuskbell(20, { x: 800, y: 800 }, 12);
    censerHero.items = ['beacon_censer'];
    syncHeroUnitStats(censerHero);
    censerHero.hp = censerHero.maxHp;
    censerHero.mana = censerHero.maxMana;
    const allyHero: UnitState = {
      ...makeDuskbell(21, { x: 860, y: 800 }, 12),
      heroId: 'windplume',
      name: '风翎',
      isPlayer: false,
    };

    const censerRPrev = computeDuskbellRPreview(censerHero, { x: 820, y: 800 }, [
      censerHero,
      allyHero,
    ]);
    expect(censerRPrev.burstsOnExpire).toBe(true);
    expect(censerRPrev.protectedAllyIds).toEqual([20, 21]);
    expect(censerRPrev.expiryAllyShieldAmount).toBeGreaterThan(0);

    const dupCenserHero: UnitState = {
      ...censerHero,
      items: ['beacon_censer', 'beacon_censer'],
    };
    expect(
      computeDuskbellRPreview(dupCenserHero, { x: 820, y: 800 }, [dupCenserHero, allyHero])
        .expiryAllyShieldAmount,
    ).toBeCloseTo(censerRPrev.expiryAllyShieldAmount, 4);

    const sys = createHeroSystem();
    const harness = createMockWorld([censerHero, allyHero]);
    expect(
      sys.hooks.onHeroSkillCast?.(harness.ctx, censerHero, 'R', { x: 820, y: 800 }),
    ).toBe(true);
    for (let t = 0; t <= DUSKBELL_R_DURATION_TICKS; t += 1) {
      harness.advanceTick(1);
      sys.hooks.onHeroTick?.(harness.ctx, censerHero);
    }
    expect(allyHero.shield).toBeCloseTo(censerRPrev.expiryAllyShieldAmount, 4);
    expect(censerHero.shield).toBeCloseTo(censerRPrev.expiryAllyShieldAmount, 4);
  });
});
