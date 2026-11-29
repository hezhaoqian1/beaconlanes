import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type ProjectileState,
  type SimContext,
  type SimEvent,
  type StatusEffect,
  type Team,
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
import { createHeroSystem } from '../hooks';
import { syncHeroUnitStats } from '../leveling';
import {
  TIDEBREAKER_E_MARK_HEAL_BASE,
  TIDEBREAKER_E_MARK_HEAL_HP_RATIO,
  TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS,
  TIDEBREAKER_Q_DASH_DISTANCE,
  TIDEBREAKER_Q_MIN_DASH_DISTANCE,
  TIDEBREAKER_R_BANNER_TICKS,
  TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS,
  TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO,
  TIDEBREAKER_R_MULTI_TARGET_DECAY_PER_HIT,
  TIDEBREAKER_R_MULTI_TARGET_MIN_MULT,
  TIDEBREAKER_W_DR,
  TIDEBREAKER_W_RECORD_RATIO,
  computeTidebreakerRPreview,
  computeTidebreakerRTargetMultiplier,
  getTidebreakerPassiveBonuses,
  resolveTidebreakerQDashDistance,
} from '../tidebreaker';

function makeTidebreaker(id: EntityId, pos: Vec2, level = 1): UnitState {
  const def = getHeroDefinition('tidebreaker');
  const hero: UnitState = {
    id,
    kind: 'hero',
    team: 'ally',
    lane: 'mid',
    name: def.name,
    heroId: 'tidebreaker',
    isPlayer: true,
    silhouette: def.silhouette,
    accentColor: 0xe67e22,
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: def.baseStats.radius,
    hp: def.baseStats.maxHp,
    maxHp: def.baseStats.maxHp,
    mana: def.baseStats.maxMana,
    maxMana: def.baseStats.maxMana,
    shield: 0,
    attackDamage: def.baseStats.attackDamage,
    abilityPower: def.baseStats.abilityPower,
    armor: def.baseStats.armor,
    magicResist: def.baseStats.magicResist,
    attackSpeed: def.baseStats.attackSpeed,
    attackRange: def.baseStats.attackRange,
    moveSpeed: def.baseStats.moveSpeed,
    flying: false,
    alive: true,
    attackCooldownTicks: 0,
    statuses: [],
    level,
    xp: 0,
    xpToNext: 140,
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
    name: '敌兵',
    minionArchetype: 'melee',
    accentColor: 0xa864ff,
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 15,
    hp: 1000,
    maxHp: 1000,
    mana: 0,
    maxMana: 0,
    shield: 0,
    attackDamage: 40,
    abilityPower: 0,
    armor: 0,
    magicResist: 0,
    attackSpeed: 1,
    attackRange: 45,
    moveSpeed: 100,
    flying: false,
    alive: true,
    attackCooldownTicks: 0,
    statuses: [],
    ...overrides,
  };
}

function createHarness(initialUnits: UnitState[]) {
  const units = [...initialUnits];
  const byId = new Map<EntityId, UnitState>(units.map((u) => [u.id, u]));
  const events: SimEvent[] = [];
  const zones: ZoneEffectState[] = [];
  const projectiles: ProjectileState[] = [];
  const damageRequests: DamageRequest[] = [];
  const heals: Array<{ targetId: EntityId; amount: number }> = [];
  let tick = 1;
  let nextId = 1000;
  let statusSeq = 1;

  const ctx: SimContext = {
    get world() {
      return {
        seed: 1,
        tick,
        phase: 'wave' as const,
        wave: 1,
        maxWaves: 20,
        phaseRemainingTicks: 0,
        mapWidth: 1200,
        mapHeight: 1800,
        activeLanes: ['mid'] as const,
        laneWaypoints: { left: [], mid: [], right: [] },
        beaconId: 999,
        playerHeroId: units[0]?.id ?? 1,
        units: units.map((u) => ({ ...u, pos: { ...u.pos }, statuses: u.statuses.map((s) => ({ ...s })) })),
        projectiles: [...projectiles],
        zones: [...zones],
        economy: { gold: 0, totalEarned: 0, lastWaveInterest: 0, kills: 0, lastHits: 0 },
      };
    },
    rng: createRng(1),
    applyDamage(req) {
      damageRequests.push(req);
      const target = byId.get(req.targetId);
      if (!target || !target.alive || target.hp <= 0) {
        return 0;
      }
      const mitigated = calculateMitigatedDamage(
        req.amount,
        req.damageType,
        target,
        req.armorPen ?? 0,
        req.magicPen ?? 0,
      );
      const { hpDamage, shieldAbsorbed } = applyShieldAndHpDamage(target, mitigated);
      if (target.hp <= 0) {
        target.hp = 0;
        target.alive = false;
        target.statuses = [];
        target.shield = 0;
      }
      return hpDamage + shieldAbsorbed;
    },
    applyHeal(_sourceId, targetId, amount) {
      const target = byId.get(targetId);
      if (!target || !target.alive || amount <= 0) return 0;
      const healed = Math.min(target.maxHp - target.hp, amount);
      target.hp += healed;
      heals.push({ targetId, amount: healed });
      return healed;
    },
    applyStatus(targetId, effect) {
      const target = byId.get(targetId);
      if (!target || !target.alive) return;
      const status: StatusEffect = { ...effect, id: `st_${statusSeq++}` };
      target.statuses.push(status);
      if (status.kind === 'shield') {
        recomputeUnitShield(target);
      }
    },
    displaceUnit(unitId, delta) {
      const unit = byId.get(unitId);
      if (!unit || !unit.alive || unit.kind === 'tower' || unit.kind === 'beacon') return;
      unit.pos = {
        x: Math.max(unit.radius, Math.min(1200 - unit.radius, unit.pos.x + delta.x)),
        y: Math.max(unit.radius, Math.min(1800 - unit.radius, unit.pos.y + delta.y)),
      };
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
      return byId.get(id);
    },
    getUnitsInRadius(pos, radius, team?: Team) {
      return units.filter(
        (u) =>
          u.alive &&
          (team === undefined || u.team === team) &&
          Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius,
      );
    },
    addGold() {
      // no-op for unit harness
    },
  };

  function advanceTick(sys: ReturnType<typeof createHeroSystem>, steps = 1): void {
    for (let i = 0; i < steps; i += 1) {
      tick += 1;
      for (const u of units) {
        if (!u.alive) continue;
        if (u.skillCooldownTicks) {
          for (const slot of ['Q', 'W', 'E', 'R'] as const) {
            if (u.skillCooldownTicks[slot] > 0) u.skillCooldownTicks[slot] -= 1;
          }
        }
        if (u.statuses.length > 0) {
          tickUnitStatuses(u);
        }
      }
      for (const u of units) {
        if (u.kind === 'hero') {
          sys.hooks.onHeroTick?.(ctx, u);
        }
      }
    }
  }

  return { ctx, events, zones, projectiles, damageRequests, heals, advanceTick };
}

describe('Tidebreaker (逆浪孤锋·断潮客) full kit and HeroModuleHooks behavior', () => {
  it('scales passive damage (both basic attacks and skills) and attack speed with missing HP up to 70% cap', () => {
    const hero = makeTidebreaker(1, { x: 600, y: 1100 }, 1);
    const enemy = makeEnemy(2, { x: 600, y: 1050 }, { hp: 5000, maxHp: 5000 });
    const harness = createHarness([hero, enemy]);
    const sys = createHeroSystem();
    const baseAs = hero.attackSpeed;

    // 满血：0% 加成
    expect(getTidebreakerPassiveBonuses(hero)).toMatchObject({
      missingHpRatio: 0,
      damageMult: 1,
      attackSpeedBonus: 0,
    });

    // 掉到 50% 血：+30% 伤害、+17.5% 攻速
    hero.hp = hero.maxHp * 0.5;
    harness.advanceTick(sys, 1);
    expect(hero.attackSpeed).toBeCloseTo(baseAs * 1.175, 4);

    // 普攻命中触发 onHeroDamageDealt：补出 +30% 额外物理伤（标 sourceKind: 'other' 防双触发技能装备被动）
    const dmgBefore = harness.damageRequests.length;
    sys.hooks.onHeroDamageDealt?.(harness.ctx, hero, enemy, hero.attackDamage, 'physical');
    expect(harness.damageRequests.length).toBe(dmgBefore + 1);
    expect(harness.damageRequests[dmgBefore]?.amount).toBeCloseTo(hero.attackDamage * 0.3, 4);
    expect(harness.damageRequests[dmgBefore]?.sourceKind).toBe('other');
    expect(harness.damageRequests[dmgBefore]?.originPos).toEqual({ x: hero.pos.x, y: hero.pos.y });

    // 掉到 10% 血（已损 90%）：封顶在 70% 已损血（+42% 伤害、+24.5% 攻速）
    hero.hp = hero.maxHp * 0.1;
    harness.advanceTick(sys, 1);
    const capped = getTidebreakerPassiveBonuses(hero);
    expect(capped.missingHpRatio).toBeCloseTo(0.7, 5);
    expect(capped.damageMult).toBeCloseTo(1.42, 5);
    expect(hero.attackSpeed).toBeCloseTo(baseAs * 1.245, 4);
  });

  it('Q1 whiffs directly into full CD; Q1 hit opens zero-mana Q2 execute (even while rooted) and expires cleanly', () => {
    // 1) Q1 挥空直接进完整 CD，且被 root 阻断
    const heroWhiff = makeTidebreaker(1, { x: 600, y: 1200 }, 1);
    const harnessWhiff = createHarness([heroWhiff]);
    const sysWhiff = createHeroSystem();

    harnessWhiff.ctx.applyStatus(heroWhiff.id, {
      kind: 'root',
      sourceId: 99,
      remainingTicks: 60,
      magnitude: 1,
    });
    expect(sysWhiff.hooks.onHeroSkillCast?.(harnessWhiff.ctx, heroWhiff, 'Q', { x: 600, y: 800 })).toBe(false);
    expect(heroWhiff.mana).toBe(heroWhiff.maxMana);
    heroWhiff.statuses = [];

    expect(sysWhiff.hooks.onHeroSkillCast?.(harnessWhiff.ctx, heroWhiff, 'Q', { x: 600, y: 800 })).toBe(true);
    expect(heroWhiff.pos.y).toBeCloseTo(1200 - TIDEBREAKER_Q_DASH_DISTANCE, 4);
    expect(heroWhiff.skillCooldownTicks?.Q).toBe(Math.round(8.5 * SIM_TICK_RATE));
    expect(sysWhiff.getTidebreakerSnapshot(heroWhiff.id, heroWhiff).q2Ready).toBe(false);

    // 2) Q1 命中敌军：解锁 3s 零蓝耗二段「回潮斩」，对 <35% 血目标造成 +30% 斩杀伤，定身期间仍可原地释放
    const heroHit = makeTidebreaker(10, { x: 600, y: 1200 }, 1);
    const healthyEnemy = makeEnemy(11, { x: 620, y: 980 }, { hp: 2000, maxHp: 2000 });
    const lowHpEnemy = makeEnemy(12, { x: 580, y: 960 }, { hp: 500, maxHp: 2000 }); // 25% HP < 35%
    const harnessHit = createHarness([heroHit, healthyEnemy, lowHpEnemy]);
    const sysHit = createHeroSystem();

    const q1StartPos = { x: heroHit.pos.x, y: heroHit.pos.y };
    const reqBeforeQ1 = harnessHit.damageRequests.length;
    expect(sysHit.hooks.onHeroSkillCast?.(harnessHit.ctx, heroHit, 'Q', { x: 600, y: 800 })).toBe(true);
    expect(heroHit.skillCooldownTicks?.Q).toBe(0);
    expect(sysHit.getTidebreakerSnapshot(heroHit.id, heroHit).q2Ready).toBe(true);
    const q1Reqs = harnessHit.damageRequests.slice(reqBeforeQ1);
    expect(q1Reqs.length).toBeGreaterThanOrEqual(2);
    for (const req of q1Reqs) {
      expect(req.sourceKind).toBe('skill');
      // Q1 必须以突进起点 startPos 为来源坐标，杜绝穿身位移到盾兵身后白嫖无视正面 45% 减伤
      expect(req.originPos).toEqual(q1StartPos);
    }

    // 清空蓝量并挂上 root：二段「回潮斩」零蓝耗且允许原地施放
    heroHit.mana = 0;
    harnessHit.ctx.applyStatus(heroHit.id, {
      kind: 'root',
      sourceId: 99,
      remainingTicks: 90,
      magnitude: 1,
    });
    const q2CastPos = { x: heroHit.pos.x, y: heroHit.pos.y };
    const reqBeforeQ2 = harnessHit.damageRequests.length;
    expect(sysHit.hooks.onHeroSkillCast?.(harnessHit.ctx, heroHit, 'Q')).toBe(true);
    expect(heroHit.skillCooldownTicks?.Q).toBe(Math.round(8.5 * SIM_TICK_RATE));
    expect(sysHit.getTidebreakerSnapshot(heroHit.id, heroHit).q2Ready).toBe(false);

    const q2Reqs = harnessHit.damageRequests.slice(reqBeforeQ2);
    const dmgHealthy = q2Reqs.find((r) => r.targetId === healthyEnemy.id)!.amount;
    const dmgLow = q2Reqs.find((r) => r.targetId === lowHpEnemy.id)!.amount;
    expect(dmgLow / dmgHealthy).toBeCloseTo(1.3, 4);
    for (const req of q2Reqs) {
      expect(req.sourceKind).toBe('skill');
      expect(req.originPos).toEqual(q2CastPos);
    }

    // 3) Q2 窗口 3s 到期未施放：自动转入完整 Q 冷却
    const heroExpire = makeTidebreaker(20, { x: 600, y: 1200 }, 1);
    const targetExpire = makeEnemy(21, { x: 600, y: 1000 });
    const harnessExpire = createHarness([heroExpire, targetExpire]);
    const sysExpire = createHeroSystem();
    expect(sysExpire.hooks.onHeroSkillCast?.(harnessExpire.ctx, heroExpire, 'Q', { x: 600, y: 800 })).toBe(true);
    expect(heroExpire.skillCooldownTicks?.Q).toBe(0);
    harnessExpire.advanceTick(sysExpire, 3 * SIM_TICK_RATE);
    expect(sysExpire.getTidebreakerSnapshot(heroExpire.id, heroExpire).q2Ready).toBe(false);
    expect(heroExpire.skillCooldownTicks?.Q).toBe(Math.round(8.5 * SIM_TICK_RATE));
  });

  it('Q1 scales dash distance smoothly by cursor distance [80, 250] so close-range Q2 and melee connect without losing manual 250px full dash', () => {
    const refHero = makeTidebreaker(100, { x: 600, y: 1200 }, 6);
    expect(resolveTidebreakerQDashDistance(refHero, undefined)).toBe(TIDEBREAKER_Q_DASH_DISTANCE);
    expect(resolveTidebreakerQDashDistance(refHero, { x: 600, y: 800 })).toBe(
      TIDEBREAKER_Q_DASH_DISTANCE,
    );
    expect(resolveTidebreakerQDashDistance(refHero, { x: 600, y: 1050 })).toBeCloseTo(150, 5);
    expect(resolveTidebreakerQDashDistance(refHero, { x: 600, y: 1155 })).toBe(
      TIDEBREAKER_Q_MIN_DASH_DISTANCE,
    );
    expect(resolveTidebreakerQDashDistance(refHero, { x: 600, y: 1200 })).toBe(
      TIDEBREAKER_Q_MIN_DASH_DISTANCE,
    );
    expect(resolveTidebreakerQDashDistance(refHero, { x: Number.NaN, y: 1000 })).toBe(
      TIDEBREAKER_Q_DASH_DISTANCE,
    );

    // 1) 近身拼刀（敌军在北侧 55 码处）：鼠标指敌释放 Q1 突进 80 码停在目标身侧 25 码处，二段 Q2 与 86 码近战普攻均稳命中
    const meleeHero = makeTidebreaker(101, { x: 600, y: 1200 }, 6);
    const meleeBoss = makeEnemy(102, { x: 600, y: 1145 }, { kind: 'boss', hp: 5000, maxHp: 5000, radius: 36 });
    const hMelee = createHarness([meleeHero, meleeBoss]);
    const sMelee = createHeroSystem();

    expect(
      sMelee.hooks.onHeroSkillCast?.(hMelee.ctx, meleeHero, 'Q', { x: meleeBoss.pos.x, y: meleeBoss.pos.y }),
    ).toBe(true);
    expect(meleeHero.pos.y).toBeCloseTo(1200 - TIDEBREAKER_Q_MIN_DASH_DISTANCE, 4);
    expect(Math.hypot(meleeBoss.pos.x - meleeHero.pos.x, meleeBoss.pos.y - meleeHero.pos.y)).toBeLessThanOrEqual(
      meleeHero.attackRange,
    );
    expect(sMelee.getTidebreakerSnapshot(meleeHero.id, meleeHero).q2Ready).toBe(true);

    const reqBeforeQ2 = hMelee.damageRequests.length;
    expect(sMelee.hooks.onHeroSkillCast?.(hMelee.ctx, meleeHero, 'Q')).toBe(true);
    expect(hMelee.damageRequests.slice(reqBeforeQ2).some((r) => r.targetId === meleeBoss.id)).toBe(true);

    // 2) 手动远指穿阵（无自动吸附）：敌军仍在 55 码处，但光标指在 300 码外 -> 仍完整突进 250 码
    const passHero = makeTidebreaker(103, { x: 600, y: 1200 }, 6);
    const passTarget = makeEnemy(104, { x: 600, y: 1145 }, { hp: 5000, maxHp: 5000 });
    const hPass = createHarness([passHero, passTarget]);
    const sPass = createHeroSystem();
    expect(sPass.hooks.onHeroSkillCast?.(hPass.ctx, passHero, 'Q', { x: 600, y: 900 })).toBe(true);
    expect(passHero.pos.y).toBeCloseTo(1200 - TIDEBREAKER_Q_DASH_DISTANCE, 4);
  });

  it('W stance grants single 30% DR, records 30% damage taken, bursts radius 190 + heals stored amount on expiry, and cancels on death', () => {
    const hero = makeTidebreaker(1, { x: 600, y: 1100 }, 1);
    const nearEnemy = makeEnemy(2, { x: 600, y: 980 }, { hp: 2000, maxHp: 2000 });
    const farEnemy = makeEnemy(3, { x: 600, y: 860 }, { hp: 2000, maxHp: 2000 });
    const harness = createHarness([hero, nearEnemy, farEnemy]);
    const sys = createHeroSystem();

    hero.hp = hero.maxHp - 250; // 留出回血空间
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'W')).toBe(true);
    const drStatuses = hero.statuses.filter((s) => s.kind === 'damage_reduction');
    expect(drStatuses).toHaveLength(1);
    expect(drStatuses[0]?.magnitude).toBeCloseTo(TIDEBREAKER_W_DR, 5);

    // 蓄势期间受到 300 伤害 -> 记录 30% = 90
    const expectedStored = Math.round(300 * TIDEBREAKER_W_RECORD_RATIO);
    sys.hooks.onHeroDamageTaken?.(harness.ctx, hero, nearEnemy, 300, 'physical');
    expect(sys.getTidebreakerSnapshot(hero.id, hero).stanceStoredDamage).toBe(expectedStored);

    // 推进 1.5s（90 ticks）到期引爆反震与等额 90 回血
    const hpBeforeExpiry = hero.hp;
    const preBurstDmgMult = getTidebreakerPassiveBonuses(hero).damageMult;
    const dmgBefore = harness.damageRequests.length;
    harness.advanceTick(sys, Math.round(1.5 * SIM_TICK_RATE));

    const burstReqs = harness.damageRequests.slice(dmgBefore);
    expect(burstReqs.some((r) => r.targetId === nearEnemy.id)).toBe(true);
    expect(burstReqs.some((r) => r.targetId === farEnemy.id)).toBe(false);
    const expectedBurst = (70 + 0.45 * hero.attackDamage + expectedStored) * preBurstDmgMult;
    expect(burstReqs[0]?.amount).toBeCloseTo(expectedBurst, 3);
    expect(hero.hp - hpBeforeExpiry).toBeCloseTo(expectedStored, 4);

    // 校验 60% 最大生命值存储上限，避免极端爆发蓄出失控伤害
    const capHero = makeTidebreaker(30, { x: 600, y: 1100 }, 1);
    const capEnemy = makeEnemy(31, { x: 600, y: 1020 });
    const hCap = createHarness([capHero, capEnemy]);
    const sCap = createHeroSystem();
    expect(sCap.hooks.onHeroSkillCast?.(hCap.ctx, capHero, 'W')).toBe(true);
    sCap.hooks.onHeroDamageTaken?.(hCap.ctx, capHero, capEnemy, 10000, 'physical');
    expect(sCap.getTidebreakerSnapshot(capHero.id, capHero).stanceStoredDamage).toBe(
      Math.round(capHero.maxHp * 0.6),
    );

    // 阵亡中途取消架势：不触发死后反震与回血
    const dyingHero = makeTidebreaker(10, { x: 600, y: 1100 }, 1);
    const enemy2 = makeEnemy(11, { x: 600, y: 1020 });
    const h2 = createHarness([dyingHero, enemy2]);
    const s2 = createHeroSystem();
    expect(s2.hooks.onHeroSkillCast?.(h2.ctx, dyingHero, 'W')).toBe(true);
    s2.hooks.onHeroDamageTaken?.(h2.ctx, dyingHero, enemy2, 200, 'physical');
    dyingHero.hp = 0;
    dyingHero.alive = false;
    h2.advanceTick(s2, 2 * SIM_TICK_RATE);
    expect(h2.damageRequests).toHaveLength(0);
    expect(h2.heals).toHaveLength(0);
  });

  it('E pierces & slows all enemies, pulls & marks elite/boss/siege, and basic attacks on marked targets heal & reduce Q CD by 0.6s', () => {
    const hero = makeTidebreaker(1, { x: 600, y: 1200 }, 9); // Lv9 -> E rank 2 (40% slow)
    const regularMinion = makeEnemy(2, { x: 600, y: 1050 }, { minionArchetype: 'melee', hp: 1200, maxHp: 1200 });
    const elite = makeEnemy(3, { x: 600, y: 900 }, { minionArchetype: 'elite', hp: 2000, maxHp: 2000 });
    const harness = createHarness([hero, regularMinion, elite]);
    const sys = createHeroSystem();

    const regularYBefore = regularMinion.pos.y;
    const eliteYBefore = elite.pos.y;

    const eStartPos = { x: hero.pos.x, y: hero.pos.y };
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'E', { x: 600, y: 700 })).toBe(true);
    expect(harness.damageRequests).toHaveLength(2);
    for (const req of harness.damageRequests) {
      expect(req.sourceKind).toBe('skill');
      expect(req.originPos).toEqual(eStartPos);
    }

    // 两者都受伤害并吃 40% 减速，但仅精英被拉近且挂上「裂浪」mark
    expect(regularMinion.pos.y).toBe(regularYBefore);
    expect(regularMinion.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.4)).toBe(true);
    expect(regularMinion.statuses.some((s) => s.kind === 'mark')).toBe(false);

    expect(elite.pos.y).toBeGreaterThan(eliteYBefore + 100);
    expect(elite.statuses.some((s) => s.kind === 'mark' && s.sourceId === hero.id)).toBe(true);

    // 普攻带「裂浪」印记的精英：回血且缩减 Q 冷却 36 ticks (0.6s)
    hero.hp = hero.maxHp - 300;
    hero.skillCooldownTicks!.Q = 240;
    const hpBefore = hero.hp;
    const expectedMarkHeal =
      TIDEBREAKER_E_MARK_HEAL_BASE + hero.maxHp * TIDEBREAKER_E_MARK_HEAL_HP_RATIO;
    sys.hooks.onHeroDamageDealt?.(harness.ctx, hero, elite, hero.attackDamage, 'physical');
    expect(hero.hp - hpBefore).toBeCloseTo(expectedMarkHeal, 4);
    expect(hero.skillCooldownTicks!.Q).toBe(240 - TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS);
  });

  it('R sweeps 620x165 lane, shatters shields & DR, scales with missing HP, and refunds up to 30% CD at Lv12', () => {
    const hero = makeTidebreaker(1, { x: 600, y: 1400 }, 12); // Lv12 -> R rank 2 (38s CD)
    hero.hp = hero.maxHp * 0.3; // 70% 已损血吃满被动 +42% 与 R 额外 +45%

    // 6 只排成纵列的敌军（第 1 只带 400 护盾 + 50% 减伤）
    const enemies = Array.from({ length: 6 }, (_, idx) =>
      makeEnemy(10 + idx, { x: 600 + (idx % 2 === 0 ? -35 : 35), y: 1280 - idx * 80 }, { hp: 500, maxHp: 500 }),
    );
    const harness = createHarness([hero, ...enemies]);
    const sys = createHeroSystem();

    // 给第一只套厚盾与 50% 减伤，验证 R 击碎后再结算伤害直接秒杀
    harness.ctx.applyStatus(enemies[0]!.id, {
      kind: 'shield',
      sourceId: 99,
      remainingTicks: 300,
      magnitude: 400,
    });
    harness.ctx.applyStatus(enemies[0]!.id, {
      kind: 'damage_reduction',
      sourceId: 99,
      remainingTicks: 300,
      magnitude: 0.5,
    });
    expect(enemies[0]!.shield).toBe(400);

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R', { x: 600, y: 600 })).toBe(true);

    // 全部 6 只纵列敌军被一刀横扫清光，Lv12 击杀返还封顶 30%（6*6%=36% -> 30%）
    expect(enemies.every((e) => !e.alive)).toBe(true);
    const snap = sys.getTidebreakerSnapshot(hero.id, hero);
    expect(snap.lastRKillCount).toBe(6);
    expect(snap.lastRRefundPercent).toBe(30);
    expect(hero.skillCooldownTicks?.R).toBe(Math.round(38 * SIM_TICK_RATE * 0.7));
  });

  it('R applies deterministic multi-target damage falloff along the lane sweep (100% -> 88% -> 76% -> 64% -> 55% floor)', () => {
    expect(computeTidebreakerRTargetMultiplier(0)).toBe(1);
    expect(computeTidebreakerRTargetMultiplier(1)).toBeCloseTo(
      1 - TIDEBREAKER_R_MULTI_TARGET_DECAY_PER_HIT,
      5,
    );
    expect(computeTidebreakerRTargetMultiplier(4)).toBeCloseTo(
      TIDEBREAKER_R_MULTI_TARGET_MIN_MULT,
      5,
    );
    expect(computeTidebreakerRTargetMultiplier(10)).toBeCloseTo(
      TIDEBREAKER_R_MULTI_TARGET_MIN_MULT,
      5,
    );

    const hero = makeTidebreaker(1, { x: 600, y: 1400 }, 6); // Lv6 -> R rank 1
    // 6 名沿纵列排列的高血敌兵（特意采用递减 ID 50→10 检验按波次距离 t 排序而非 ID 排序，
    // 并在 y=1060 处放等距双敌 21/20 且反序传入，同时锁定 a.unit.id - b.unit.id 平手决胜）
    const enemySpecs: Array<{ id: number; pos: Vec2 }> = [
      { id: 50, pos: { x: 600, y: 1300 } }, // hitOrder 0 -> 100%
      { id: 40, pos: { x: 600, y: 1220 } }, // hitOrder 1 -> 88%
      { id: 30, pos: { x: 600, y: 1140 } }, // hitOrder 2 -> 76%
      { id: 21, pos: { x: 630, y: 1060 } }, // tied t with id=20 -> hitOrder 4 (55%)
      { id: 20, pos: { x: 570, y: 1060 } }, // tied t with id=21, smaller id -> hitOrder 3 (64%)
      { id: 10, pos: { x: 600, y: 980 } }, // hitOrder 5 -> 55% floor
    ];
    const enemies = enemySpecs.map((spec) =>
      makeEnemy(spec.id, spec.pos, { hp: 3000, maxHp: 3000, armor: 0 }),
    );
    const harness = createHarness([hero, ...enemies]);
    const sys = createHeroSystem();

    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, hero, 'R', { x: 600, y: 700 })).toBe(true);
    expect(harness.damageRequests).toHaveLength(6);

    const firstAmt = harness.damageRequests[0]!.amount;
    expect(firstAmt).toBeGreaterThan(0);

    const expectedOrderIds = [50, 40, 30, 20, 21, 10];
    const expectedMults = [1.0, 0.88, 0.76, 0.64, 0.55, 0.55];
    for (let idx = 0; idx < expectedOrderIds.length; idx += 1) {
      const req = harness.damageRequests[idx]!;
      expect(req.targetId).toBe(expectedOrderIds[idx]);
      expect(req.amount / firstAmt).toBeCloseTo(expectedMults[idx]!, 5);
      expect(req.sourceKind).toBe('skill');
      expect(req.originPos).toEqual({ x: 600, y: 1400 });
    }
    const byId = new Map(enemies.map((e) => [e.id, e]));
    // 首目标受全额伤害，后排目标严格递减直至触及 55% 下限（含等距双敌 20 先于 21）
    expect(byId.get(50)!.hp).toBeLessThan(byId.get(40)!.hp);
    expect(byId.get(40)!.hp).toBeLessThan(byId.get(30)!.hp);
    expect(byId.get(30)!.hp).toBeLessThan(byId.get(20)!.hp);
    expect(byId.get(20)!.hp).toBeLessThan(byId.get(21)!.hp);
    expect(byId.get(21)!.hp).toBeCloseTo(byId.get(10)!.hp, 5);
  });

  it('resets passive AS & blood_tide cleanly across death->full-HP respawn and toggles blood_tide across the 50% HP boundary', () => {
    const hero = makeTidebreaker(1, { x: 600, y: 1100 }, 6);
    hero.items = ['crimson_cleaver'];
    syncHeroUnitStats(hero, { currentHpRatio: 1 });
    hero.hp = hero.maxHp;
    const fullHpAs = hero.attackSpeed;
    const fullHpAd = hero.attackDamage;
    const fullHpVamp = hero.lifeSteal ?? 0;

    const harness = createHarness([hero]);
    const sys = createHeroSystem();

    // 1) 微小跨过 50% 血阈值（50.005% -> 49.995%）：即便攻速差 < 1e-4，仍立即激活 blood_tide (+10 AD, +8% 全能吸血)
    hero.hp = hero.maxHp * 0.50005;
    harness.advanceTick(sys, 1);
    expect(hero.attackDamage).toBeCloseTo(fullHpAd, 4);
    expect(hero.lifeSteal).toBeCloseTo(fullHpVamp, 4);

    hero.hp = hero.maxHp * 0.49995;
    harness.advanceTick(sys, 1);
    expect(hero.attackDamage).toBeCloseTo(fullHpAd + 10, 4);
    expect(hero.lifeSteal).toBeCloseTo(fullHpVamp + 0.08, 4);

    // 2) 压到 20% 残血吃满 +24.5% 攻速 + blood_tide，随后阵亡并满血复活 -> 首帧攻速/AD/吸血完全归位满血基线
    hero.hp = hero.maxHp * 0.2;
    harness.advanceTick(sys, 1);
    expect(hero.attackSpeed).toBeGreaterThan(fullHpAs * 1.2);
    expect(hero.attackDamage).toBeCloseTo(fullHpAd + 10, 4);

    hero.hp = 0;
    hero.alive = false;
    harness.advanceTick(sys, 1);
    expect(hero.hp).toBe(0);
    expect(hero.attackSpeed).toBeCloseTo(fullHpAs, 4);
    expect(hero.attackDamage).toBeCloseTo(fullHpAd, 4);
    expect(hero.lifeSteal).toBeCloseTo(fullHpVamp, 4);

    // 模拟 SimWorld 满血复活（不重算攻速/AD，只恢复 alive & hp）
    hero.alive = true;
    hero.hp = hero.maxHp;
    harness.advanceTick(sys, 1);
    expect(hero.attackSpeed).toBeCloseTo(fullHpAs, 4);
    expect(hero.attackDamage).toBeCloseTo(fullHpAd, 4);
    expect(hero.lifeSteal).toBeCloseTo(fullHpVamp, 4);
  });

  it('computeTidebreakerRPreview predicts hit order, 100%->55% falloff ladder, shield shatter, and Lv12 kill CD refund 1:1', () => {
    const heroLv12 = makeTidebreaker(1, { x: 600, y: 1400 }, 12);
    heroLv12.hp = heroLv12.maxHp * 0.5; // 50% missing HP
    heroLv12.armorPen = 10;
    const shieldFront = makeEnemy(50, { x: 600, y: 1290 }, {
      minionArchetype: 'shield',
      facing: Math.PI / 2,
      hp: 400,
      maxHp: 400,
      shield: 250,
      armor: 20,
    });
    const midEnemy = makeEnemy(40, { x: 600, y: 1180 }, { hp: 3000, maxHp: 3000, armor: 0 });
    const farFragile = makeEnemy(30, { x: 600, y: 1060 }, { hp: 300, maxHp: 300, armor: 0 });
    const outsideLane = makeEnemy(99, { x: 900, y: 1200 }, { hp: 200, maxHp: 200 });

    // Default armorPen inherits hero.armorPen (10) when omitted
    const preview = computeTidebreakerRPreview(
      heroLv12,
      [heroLv12, outsideLane, farFragile, midEnemy, shieldFront],
      { x: 600, y: 700 },
    );
    expect(preview.canCast).toBe(true);
    expect(preview.targets.map((t) => t.unitId)).toEqual([50, 40, 30]);
    expect(preview.targets.map((t) => t.falloffMultiplier)).toEqual([1, 0.88, 0.76]);
    expect(preview.targets[0]?.shattersShieldOrDr).toBe(true);
    expect(preview.targets[0]?.willKill).toBe(true);
    expect(preview.targets[1]?.willKill).toBe(false);
    expect(preview.targets[2]?.willKill).toBe(true);
    expect(preview.estimatedKills).toBe(2);
    expect(preview.estimatedCdRefundPercent).toBe(12); // Lv12: 2 * 6% = 12%

    // Cross-verify against live castTidebreakerSkill('R') (note harness does not simulate front shield DR, so check midEnemy dmg, kills & CD refund)
    const castHarness = createHarness([heroLv12, outsideLane, farFragile, midEnemy, shieldFront]);
    const castSys = createHeroSystem();
    const midHpBefore = midEnemy.hp;
    expect(castSys.hooks.onHeroSkillCast?.(castHarness.ctx, heroLv12, 'R', { x: 600, y: 700 })).toBe(true);
    expect(midHpBefore - midEnemy.hp).toBeCloseTo(preview.targets[1]!.expectedDamage, 3);
    expect(shieldFront.alive).toBe(false);
    expect(midEnemy.alive).toBe(true);
    expect(farFragile.alive).toBe(false);
    const rSnap = castSys.getTidebreakerSnapshot(heroLv12.id, heroLv12);
    expect(rSnap.lastRKillCount).toBe(preview.estimatedKills);
    expect(rSnap.lastRRefundPercent).toBe(preview.estimatedCdRefundPercent);

    // Dead hero reports canCast = false
    const deadHero = { ...heroLv12, alive: false, hp: 0 };
    expect(computeTidebreakerRPreview(deadHero, [deadHero, midEnemy], { x: 600, y: 700 }).canCast).toBe(false);

    // Verify Lv6 (rank 1) reports 0% CD refund even when killing targets
    const heroLv6 = makeTidebreaker(2, { x: 600, y: 1400 }, 6);
    const freshFragile = makeEnemy(31, { x: 600, y: 1060 }, { hp: 300, maxHp: 300, armor: 0 });
    const previewLv6 = computeTidebreakerRPreview(heroLv6, [heroLv6, freshFragile], { x: 600, y: 700 });
    expect(previewLv6.estimatedKills).toBe(1);
    expect(previewLv6.estimatedCdRefundPercent).toBe(0);
  });

  it('[Audit P0-1 & P1-7 & P2-8] R caps Boss/Beast shield shred (35% / 320·480) without stripping Boss DR, previews beast_buff +18%, and expires R kill banner', () => {
    // 1) W20-style Boss with 1,600 Umbral Aegis shield + 25% DR: Lv12 R shreds capped 480 shield and preserves DR
    const heroLv12 = makeTidebreaker(1, { x: 600, y: 1400 }, 12);
    const boss = makeEnemy(50, { x: 600, y: 1120 }, { kind: 'boss', hp: 15200, maxHp: 15200, armor: 40 });
    const harness = createHarness([heroLv12, boss]);
    const sys = createHeroSystem();
    harness.ctx.applyStatus(boss.id, { kind: 'shield', sourceId: boss.id, remainingTicks: 300, magnitude: 1600 });
    harness.ctx.applyStatus(boss.id, { kind: 'damage_reduction', sourceId: boss.id, remainingTicks: 300, magnitude: 0.25 });

    const previewBase = computeTidebreakerRPreview(heroLv12, [heroLv12, boss], boss.pos);
    expect(previewBase.targets[0]?.shattersShieldOrDr).toBe(true);
    expect(previewBase.targets[0]?.willKill).toBe(false);

    // beast_buff (+18%) must lift R preview expectedDamage by exact 1.18x
    const buffedHero: UnitState = {
      ...heroLv12,
      statuses: [{ id: 'bb_1', kind: 'beast_buff', sourceId: 99, remainingTicks: 600, magnitude: 1 }],
    };
    const previewBuffed = computeTidebreakerRPreview(buffedHero, [buffedHero, boss], boss.pos);
    expect(previewBuffed.targets[0]!.expectedDamage).toBeCloseTo(previewBase.targets[0]!.expectedDamage * 1.18, 3);

    // Live cast: Boss shield drops by capped 480 + R damage (must NOT wipe 1,600 shield or strip DR)
    const expectedShred = Math.min(1600 * TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO, TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS[1]!);
    expect(expectedShred).toBe(480);
    expect(sys.hooks.onHeroSkillCast?.(harness.ctx, heroLv12, 'R', boss.pos)).toBe(true);
    expect(boss.statuses.some((s) => s.kind === 'damage_reduction' && s.magnitude === 0.25)).toBe(true);
    expect(boss.shield).toBeGreaterThan(500);
    expect(boss.hp).toBe(15200);

    // 2) R kill banner expires cleanly after TIDEBREAKER_R_BANNER_TICKS (no permanent ghost pill)
    const heroBanner = makeTidebreaker(2, { x: 600, y: 1400 }, 12);
    const fragile = makeEnemy(60, { x: 600, y: 1120 }, { hp: 200, maxHp: 200, armor: 0 });
    const h2 = createHarness([heroBanner, fragile]);
    const sys2 = createHeroSystem();
    expect(sys2.hooks.onHeroSkillCast?.(h2.ctx, heroBanner, 'R', fragile.pos)).toBe(true);
    expect(sys2.getTidebreakerSnapshot(heroBanner.id, heroBanner).lastRKillCount).toBe(1);
    h2.advanceTick(sys2, TIDEBREAKER_R_BANNER_TICKS + 1);
    expect(sys2.getTidebreakerSnapshot(heroBanner.id, heroBanner).lastRKillCount).toBe(0);
    expect(sys2.getTidebreakerSnapshot(heroBanner.id, heroBanner).lastRRefundPercent).toBe(0);
  });
});
