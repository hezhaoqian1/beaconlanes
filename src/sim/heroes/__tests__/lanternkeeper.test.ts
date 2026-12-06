import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type SeededRng,
  type SimContext,
  type SimEvent,
  type StatusEffect,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../../contracts';
import { createHeroSystem } from '../hooks';
import { syncHeroUnitStats } from '../leveling';
import {
  LANTERNKEEPER_AFTERGLOW_HASTE,
  LANTERNKEEPER_AFTERGLOW_MANA_PER_SEC,
  LANTERNKEEPER_E_ALLY_AS,
  LANTERNKEEPER_E_ALLY_HASTE,
  LANTERNKEEPER_E_DURATION_TICKS,
  LANTERNKEEPER_E_ENEMY_SLOW,
  LANTERNKEEPER_E_PULSE_INTERVAL_TICKS,
  LANTERNKEEPER_E_TOTAL_PULSES,
  LANTERNKEEPER_MARK_ALLY_DMG_AMP,
  LANTERNKEEPER_PASSIVE_AP_RATIO,
  LANTERNKEEPER_PASSIVE_BASE_DAMAGE,
  LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE,
  LANTERNKEEPER_Q_DAMAGE_RATIO,
  LANTERNKEEPER_Q_LOW_HP_HEAL_MULT,
  LANTERNKEEPER_Q_RADIUS,
  LANTERNKEEPER_R_BLOCKED_HEAL_RATIO,
  LANTERNKEEPER_R_DURATION_TICKS,
  LANTERNKEEPER_R_LV12_TOWER_DR,
  LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO,
  LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE,
  LANTERNKEEPER_R_SUMMARY_FLASH_TICKS,
  LANTERNKEEPER_W_DURATION_TICKS,
  LANTERNKEEPER_W_HERO_HASTE,
  LANTERNKEEPER_W_TOWER_AS_BUFF,
  LANTERNKEEPER_W_TOWER_SHIELD_MULT,
  castLanternkeeperSkill,
  computeLanternkeeperEPreview,
  computeLanternkeeperQPreview,
  computeLanternkeeperRPreview,
  computeLanternkeeperWPreview,
  createLanternkeeperRuntimeState,
  onLanternkeeperBasicAttack,
  recordEternalBlockedDamage,
  resolveLanternkeeperWTarget,
  snapshotLanternkeeperRuntime,
  tickLanternkeeper,
} from '../lanternkeeper';

function createMockRng(): SeededRng {
  return {
    seed: 20261128,
    next: () => 0.5,
    int: (min) => min,
    pick: (items) => items[0]!,
    getState: () => 1,
  };
}

function createHeroUnit(
  id: EntityId,
  heroId: 'lanternkeeper' | 'windplume',
  level = 6,
  pos: Vec2 = { x: 600, y: 1200 },
): UnitState {
  const def = getHeroDefinition(heroId);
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
    accentColor: 0xfde047,
    name: def.name,
    heroId,
    silhouette: def.silhouette,
    isPlayer: id === 1,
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

function createTower(id: EntityId, pos: Vec2): UnitState {
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 28,
    hp: 1500,
    maxHp: 1500,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 90,
    abilityPower: 0,
    armor: 30,
    magicResist: 25,
    attackSpeed: 0.9,
    attackRange: 340,
    moveSpeed: 0,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xf2b84b,
    name: '前哨塔',
    towerTier: 'outer',
  };
}

function createEnemy(id: EntityId, pos: Vec2, opts: Partial<UnitState> = {}): UnitState {
  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 16,
    hp: 900,
    maxHp: 900,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 30,
    abilityPower: 0,
    armor: 0,
    magicResist: 0,
    attackSpeed: 0.9,
    attackRange: 50,
    moveSpeed: 100,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xb85cff,
    name: `敌兵${id}`,
    minionArchetype: 'melee',
    ...opts,
  };
}

function createHarness(units: UnitState[]) {
  let tick = 100;
  let nextZoneId = 1;
  let statusSeq = 1;
  const events: SimEvent[] = [];
  const zones: ZoneEffectState[] = [];
  const damageLog: Array<DamageRequest & { dealt: number }> = [];
  const healLog: Array<{ sourceId: EntityId; targetId: EntityId; amount: number }> = [];

  const ctx: SimContext = {
    get world() {
      return {
        seed: 20261128,
        tick,
        phase: 'wave' as const,
        wave: 3,
        maxWaves: 20,
        phaseRemainingTicks: 1000,
        mapWidth: 1200,
        mapHeight: 1800,
        activeLanes: ['mid'] as const,
        laneWaypoints: { left: [], mid: [], right: [] },
        beaconId: 999,
        playerHeroId: 1,
        units,
        projectiles: [],
        zones,
        economy: { gold: 500, totalEarned: 500, lastWaveInterest: 0, kills: 0, lastHits: 0 },
      };
    },
    rng: createMockRng(),
    applyDamage(req) {
      const target = units.find((u) => u.id === req.targetId);
      if (!target || !target.alive) return 0;
      const resist =
        req.damageType === 'true'
          ? 0
          : req.damageType === 'magic'
            ? Math.max(0, target.magicResist - (req.magicPen ?? 0))
            : Math.max(0, target.armor - (req.armorPen ?? 0));
      const mitigated = req.amount * (100 / (100 + resist));
      const absorbed = Math.min(target.shield, mitigated);
      target.shield -= absorbed;
      const hpLoss = Math.min(target.hp, mitigated - absorbed);
      target.hp = Math.max(0, target.hp - hpLoss);
      const dealt = hpLoss + absorbed;
      damageLog.push({ ...req, dealt });
      if (target.hp <= 0) {
        target.alive = false;
        target.statuses = [];
        target.shield = 0;
      }
      return dealt;
    },
    applyHeal(sourceId, targetId, amount) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive || amount <= 0) return 0;
      const before = target.hp;
      target.hp = Math.min(target.maxHp, target.hp + amount);
      const healed = target.hp - before;
      healLog.push({ sourceId, targetId, amount: healed });
      return healed;
    },
    applyStatus(targetId, effect: Omit<StatusEffect, 'id'>) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive) return;
      target.statuses.push({ ...effect, id: `st_${statusSeq++}` });
      if (effect.kind === 'shield') {
        target.shield += effect.magnitude;
      }
      events.push({
        type: 'status_applied',
        tick,
        targetId,
        kind: effect.kind,
        durationTicks: effect.remainingTicks,
      });
    },
    spawnProjectile() {
      return 1;
    },
    spawnZone(spec) {
      const id = nextZoneId++;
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
          Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius + u.radius,
      );
    },
    addGold() {},
  };

  return {
    ctx,
    events,
    zones,
    damageLog,
    healLog,
    stepTicks(n: number, hero: UnitState, state: ReturnType<typeof createLanternkeeperRuntimeState>) {
      for (let i = 0; i < n; i += 1) {
        tick += 1;
        tickLanternkeeper(ctx, hero, state);
      }
    },
    advanceTick(n = 1) {
      tick += n;
    },
  };
}

describe('Lanternkeeper (灯语者) unit kit', () => {
  it('Q 明灯甘露 heals allies (+30% bonus below 40% HP), damages & slows enemies 25%, and triggers Afterglow', () => {
    const hero = createHeroUnit(1, 'lanternkeeper', 4, { x: 600, y: 1200 });
    const healthyAlly = createHeroUnit(2, 'windplume', 4, { x: 580, y: 980 });
    const criticalAlly = createHeroUnit(3, 'windplume', 4, { x: 620, y: 980 });
    const enemy = createEnemy(10, { x: 600, y: 950 });

    healthyAlly.hp = healthyAlly.maxHp * 0.7; // >= 40%
    criticalAlly.hp = criticalAlly.maxHp * 0.25; // < 40% -> +30% heal bonus
    const h = createHarness([hero, healthyAlly, criticalAlly, enemy]);
    const state = createLanternkeeperRuntimeState();

    const previewQ = computeLanternkeeperQPreview(
      hero,
      [hero, healthyAlly, criticalAlly, enemy],
      { x: 600, y: 970 },
    );
    const expectedBasePower = 96 + 0.65 * hero.abilityPower;
    expect(previewQ.normalHealAmount).toBeCloseTo(expectedBasePower, 3);
    expect(previewQ.lowHpHealAmount).toBeCloseTo(
      expectedBasePower * LANTERNKEEPER_Q_LOW_HP_HEAL_MULT,
      3,
    );
    expect(previewQ.enemyMagicDamage).toBeCloseTo(
      expectedBasePower * LANTERNKEEPER_Q_DAMAGE_RATIO,
      3,
    );

    expect(castLanternkeeperSkill(h.ctx, hero, 'Q', state, 0, 0, { x: 600, y: 970 })).toBe(true);
    const healHealthy = h.healLog.find((e) => e.targetId === 2)!.amount;
    const healCritical = h.healLog.find((e) => e.targetId === 3)!.amount;
    const enemyHit = h.damageLog.find((e) => e.targetId === 10)!;
    expect(healHealthy).toBeCloseTo(expectedBasePower, 3);
    expect(healCritical / healHealthy).toBeCloseTo(LANTERNKEEPER_Q_LOW_HP_HEAL_MULT, 3);
    expect(enemyHit.amount).toBeCloseTo(expectedBasePower * LANTERNKEEPER_Q_DAMAGE_RATIO, 3);
    expect(enemy.hp).toBeLessThan(900);
    expect(enemy.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.25)).toBe(true);

    // Passive Afterglow armed on Lanternkeeper + haste on aided allies
    expect(state.afterglowAttackReady).toBe(true);
    expect(hero.statuses.some((s) => s.kind === 'haste' && s.magnitude === LANTERNKEEPER_AFTERGLOW_HASTE)).toBe(true);
    expect(criticalAlly.statuses.some((s) => s.kind === 'haste' && s.magnitude === LANTERNKEEPER_AFTERGLOW_HASTE)).toBe(true);
  });

  it('W 烽垣星盾 grants +18% shield & +20% AS to towers vs base shield & +25% haste to ally heroes (non-stacking)', () => {
    const hero = createHeroUnit(1, 'lanternkeeper', 4, { x: 600, y: 1100 });
    const ally = createHeroUnit(2, 'windplume', 4, { x: 650, y: 1100 });
    const tower = createTower(3, { x: 600, y: 950 });
    const h = createHarness([hero, ally, tower]);
    const state = createLanternkeeperRuntimeState();

    const baseShield = 146 + 0.44 * hero.abilityPower;
    // Target tower -> +18% shield & +20% attack_speed_buff
    expect(castLanternkeeperSkill(h.ctx, hero, 'W', state, 0, 0, tower.pos, tower.id)).toBe(true);
    expect(tower.shield).toBeCloseTo(baseShield * LANTERNKEEPER_W_TOWER_SHIELD_MULT, 3);
    expect(tower.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === LANTERNKEEPER_W_TOWER_AS_BUFF)).toBe(true);
    expect(state.lastWTargetKind).toBe('tower');

    // Recast on same tower refreshes in-place instead of stacking double shields
    hero.skillCooldownTicks!.W = 0;
    expect(castLanternkeeperSkill(h.ctx, hero, 'W', state, 0, 0, tower.pos, tower.id)).toBe(true);
    expect(tower.statuses.filter((s) => s.kind === 'shield')).toHaveLength(1);
    expect(tower.shield).toBeCloseTo(baseShield * LANTERNKEEPER_W_TOWER_SHIELD_MULT, 3);

    // Target ally hero -> base shield & +25% haste
    hero.skillCooldownTicks!.W = 0;
    expect(castLanternkeeperSkill(h.ctx, hero, 'W', state, 0, 0, ally.pos, ally.id)).toBe(true);
    expect(ally.shield).toBeCloseTo(baseShield, 3);
    expect(ally.statuses.some((s) => s.kind === 'haste' && s.magnitude === LANTERNKEEPER_W_HERO_HASTE)).toBe(true);
    expect(state.lastWTargetKind).toBe('hero');
  });

  it('E 引路风灯 buffs allies (+30% haste, +15% AS), slows enemies/beasts 30%, pulses 5 radiant bursts, and exempts boss/beast from root', () => {
    const hero = createHeroUnit(1, 'lanternkeeper', 9, { x: 600, y: 1300 });
    const ally = createHeroUnit(2, 'windplume', 9, { x: 600, y: 1120 });
    const enemy = createEnemy(10, { x: 600, y: 1050 }, { hp: 2000, maxHp: 2000, moveSpeed: 120 });
    const boss = createEnemy(11, { x: 610, y: 1040 }, { kind: 'boss', hp: 5000, maxHp: 5000, moveSpeed: 120 });
    const beast = createEnemy(12, { x: 590, y: 1040 }, { team: 'neutral', kind: 'beast', hp: 3000, maxHp: 3000, moveSpeed: 120 });
    const h = createHarness([hero, ally, enemy, boss, beast]);
    const state = createLanternkeeperRuntimeState();

    expect(castLanternkeeperSkill(h.ctx, hero, 'E', state, 0, 0, { x: 600, y: 860 })).toBe(true);
    expect(ally.statuses.some((s) => s.kind === 'haste' && s.magnitude === LANTERNKEEPER_E_ALLY_HASTE)).toBe(true);
    expect(ally.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === LANTERNKEEPER_E_ALLY_AS)).toBe(true);
    expect(enemy.statuses.some((s) => s.kind === 'slow' && s.magnitude === LANTERNKEEPER_E_ENEMY_SLOW)).toBe(true);
    expect(enemy.statuses.some((s) => s.kind === 'root')).toBe(true);
    // P1-1 & P1-3: neutral beast receives damage & slow, while boss & beast are exempt from E root!
    expect(beast.statuses.some((s) => s.kind === 'slow')).toBe(true);
    expect(boss.statuses.some((s) => s.kind === 'root')).toBe(false);
    expect(beast.statuses.some((s) => s.kind === 'root')).toBe(false);

    // Advance full 4s -> 5 total radiant pulses matching E rank 2 total damage (130 + 0.80 * AP)
    h.stepTicks(LANTERNKEEPER_E_PULSE_INTERVAL_TICKS * LANTERNKEEPER_E_TOTAL_PULSES, hero, state);
    const hits = h.damageLog.filter((d) => d.targetId === 10);
    expect(hits).toHaveLength(LANTERNKEEPER_E_TOTAL_PULSES);
    expect(hits.every((d) => d.sourceKind === 'dot')).toBe(true);
    const total = hits.reduce((s, d) => s + d.dealt, 0);
    expect(total).toBeCloseTo(130 + 0.8 * hero.abilityPower, 3);
    expect(h.damageLog.filter((d) => d.targetId === 12)).toHaveLength(LANTERNKEEPER_E_TOTAL_PULSES);
    // In-place aura refresh never stacked duplicate haste/AS buffs
    expect(ally.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
    expect(ally.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);
  });

  it('R 不灭长明 cleanses & grants global invulnerability + post-invuln heal (base + 35% blocked), and Lv12 shields nearby towers', () => {
    const hero = createHeroUnit(1, 'lanternkeeper', 12, { x: 600, y: 1200 });
    const farAlly = createHeroUnit(2, 'windplume', 12, { x: 200, y: 300 }); // across the map!
    const nearTower = createTower(3, { x: 600, y: 950 });
    const farTower = createTower(4, { x: 200, y: 300 });
    const enemy = createEnemy(10, { x: 200, y: 340 });

    // Inflict enemy stun + slow on farAlly, keep beneficial haste intact
    farAlly.hp = farAlly.maxHp * 0.4;
    farAlly.statuses.push(
      { id: 'cc1', kind: 'stun', sourceId: enemy.id, remainingTicks: 120, magnitude: 1 },
      { id: 'cc2', kind: 'slow', sourceId: enemy.id, remainingTicks: 120, magnitude: 0.4 },
      { id: 'buff1', kind: 'haste', sourceId: hero.id, remainingTicks: 120, magnitude: 0.2 },
    );

    const h = createHarness([hero, farAlly, nearTower, farTower, enemy]);
    const state = createLanternkeeperRuntimeState();

    expect(castLanternkeeperSkill(h.ctx, hero, 'R', state, 0, 0)).toBe(true);
    expect(state.lastRCleanseCount).toBe(2);
    expect(farAlly.statuses.some((s) => s.kind === 'stun' || s.kind === 'slow')).toBe(false);
    expect(farAlly.statuses.some((s) => s.kind === 'haste')).toBe(true);
    expect(
      farAlly.statuses.some(
        (s) => s.kind === 'invulnerable' && s.remainingTicks === LANTERNKEEPER_R_DURATION_TICKS[1]! + 1,
      ),
    ).toBe(true);

    // Lv12 nearby tower within 420px received high shield + 25% DR; far tower did not
    const expectedTowerShield =
      LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE + LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO * hero.abilityPower;
    expect(nearTower.shield).toBeCloseTo(expectedTowerShield, 3);
    expect(nearTower.statuses.some((s) => s.kind === 'damage_reduction' && s.magnitude === LANTERNKEEPER_R_LV12_TOWER_DR)).toBe(true);
    expect(farTower.shield).toBe(0);

    // Record 400 blocked damage during invuln -> end heal includes base + 35% * 400 = +140 bonus
    recordEternalBlockedDamage(state, farAlly.id, 400);
    const hpBeforeExpiry = farAlly.hp;
    h.stepTicks(LANTERNKEEPER_R_DURATION_TICKS[1]!, hero, state);
    const expectedEndHeal = 165 + 0.55 * hero.abilityPower + 400 * LANTERNKEEPER_R_BLOCKED_HEAL_RATIO;
    expect(farAlly.hp - hpBeforeExpiry).toBeCloseTo(
      Math.min(farAlly.maxHp - hpBeforeExpiry, expectedEndHeal),
      2,
    );
    expect(farAlly.statuses.some((s) => s.kind === 'invulnerable')).toBe(false);
  });

  it('Passive 守望余辉 regenerates mana, empowers next basic attack with mark + light-dust magic damage, and amplifies ally hero damage by +8%', () => {
    const sys = createHeroSystem();
    const lantern = createHeroUnit(1, 'lanternkeeper', 6, { x: 600, y: 1200 });
    const windplume = createHeroUnit(2, 'windplume', 6, { x: 640, y: 1200 });
    const enemy = createEnemy(10, { x: 600, y: 1000 }, { hp: 2000, maxHp: 2000 });
    const h = createHarness([lantern, windplume, enemy]);

    // Cast W on windplume -> both get Afterglow mana regen (+6/s) & lantern arms empowered basic attack
    lantern.mana = 200;
    sys.hooks.onHeroSkillCast?.(h.ctx, lantern, 'W', windplume.pos, windplume.id);
    const manaAfterW = lantern.mana;
    for (let i = 0; i < SIM_TICK_RATE; i += 1) {
      sys.hooks.onHeroTick?.(h.ctx, lantern);
    }
    expect(lantern.mana - manaAfterW).toBeCloseTo(LANTERNKEEPER_AFTERGLOW_MANA_PER_SEC, 2);

    // Lanternkeeper basic-attacks enemy -> marks enemy & deals bonus light-dust magic damage
    const dmgBefore = h.damageLog.length;
    sys.hooks.onHeroDamageDealt?.(h.ctx, lantern, enemy, 70, 'physical', 'basic_attack');
    expect(h.damageLog.length).toBe(dmgBefore + 1);
    expect(h.damageLog[dmgBefore]?.damageType).toBe('magic');
    expect(sys.getLanternkeeperSnapshot(lantern.id).markedEnemyCount).toBe(1);

    // P0-3: Ally Windplume hits 100-MR marked enemy for 100 post-mitigation dmg -> hooks add exact +8% true damage (no double MR!)
    enemy.magicResist = 100;
    const dmgBeforeAlly = h.damageLog.length;
    sys.hooks.onHeroDamageDealt?.(h.ctx, windplume, enemy, 100, 'physical', 'skill');
    const ampHit = h.damageLog[dmgBeforeAlly];
    expect(ampHit?.sourceId).toBe(windplume.id);
    expect(ampHit?.damageType).toBe('true');
    expect(ampHit?.dealt).toBeCloseTo(100 * LANTERNKEEPER_MARK_ALLY_DMG_AMP, 4);

    // P0-2: hooks.onHeroDamageTaken feeds blocked damage into Lanternkeeper R post-invuln heal
    lantern.skillCooldownTicks!.R = 0;
    lantern.mana = lantern.maxMana;
    windplume.hp = windplume.maxHp * 0.3;
    sys.hooks.onHeroSkillCast?.(h.ctx, lantern, 'R');
    sys.hooks.onHeroDamageTaken?.(h.ctx, windplume, enemy, 400, 'physical');
    const hpBeforeRHeal = windplume.hp;
    for (let i = 0; i < LANTERNKEEPER_R_DURATION_TICKS[0]!; i += 1) {
      h.advanceTick(1);
      sys.hooks.onHeroTick?.(h.ctx, lantern);
    }
    const baseRHeal = 120 + 0.55 * lantern.abilityPower;
    expect(windplume.hp - hpBeforeRHeal).toBeGreaterThan(baseRHeal + 100);

    // P1-5 & DiffReviewer regressions:
    // 1) blood_tide (<50% HP) stays intact across Windplume tick, basic attack, and skill cast
    windplume.items = ['crimson_cleaver', 'strider_greaves'];
    windplume.hp = windplume.maxHp;
    sys.hooks.onHeroTick?.(h.ctx, windplume);
    const adHighHp = windplume.attackDamage;
    windplume.hp = windplume.maxHp * 0.35;
    sys.hooks.onHeroTick?.(h.ctx, windplume);
    expect(windplume.attackDamage).toBeCloseTo(adHighHp + 10, 3);
    sys.onHeroBasicAttack(h.ctx, windplume, enemy);
    expect(windplume.attackDamage).toBeCloseTo(adHighHp + 10, 3);
    sys.hooks.onHeroSkillCast?.(h.ctx, windplume, 'Q', enemy.pos);
    expect(windplume.attackDamage).toBeCloseTo(adHighHp + 10, 3);

    // 2) OOC boots deactivate during combat grace window (<2s), activate after 3s OOC, and survive buying another item
    sys.hooks.onHeroDamageTaken?.(h.ctx, windplume, enemy, 20, 'physical');
    h.advanceTick(1);
    sys.hooks.onHeroTick?.(h.ctx, windplume);
    const msInCombat = windplume.moveSpeed;
    // Still within 2s combat grace window -> rapid_march must remain OFF
    h.advanceTick(SIM_TICK_RATE);
    sys.hooks.onHeroTick?.(h.ctx, windplume);
    expect(windplume.moveSpeed).toBeCloseTo(msInCombat, 3);
    // Past 3s OOC -> rapid_march adds +45 base MS (scaled by Windplume's 2 active wind stacks = * 1.06)
    h.advanceTick(3 * SIM_TICK_RATE);
    sys.hooks.onHeroTick?.(h.ctx, windplume);
    const msOoc = windplume.moveSpeed;
    expect(msOoc).toBeCloseTo(msInCombat + 45 * 1.06, 3);
    expect(sys.hooks.onBuyItem?.(h.ctx, windplume, 'iron_blade')).toBe(true);
    expect(windplume.moveSpeed).toBeCloseTo(msOoc, 3);

    // Lethal basic-attack timing (target.hp === 0, target.alive === true) still marks without redundant 0-HP damage
    const st = createLanternkeeperRuntimeState();
    st.afterglowAttackReady = true;
    const dying = createEnemy(99, { x: 600, y: 1020 }, { hp: 0, alive: true });
    const logLen = h.damageLog.length;
    onLanternkeeperBasicAttack(h.ctx, lantern, dying, st, 0);
    expect(h.damageLog.length).toBe(logLen);
    expect(st.markedEnemies.has(99)).toBe(true);
  });

  it('resolveLanternkeeperWTarget & computeLanternkeeperWPreview match W targeting 1:1 across cursor, explicit targetId, and lowest-HP fallback', () => {
    const lantern = createHeroUnit(1, 'lanternkeeper', 6, { x: 600, y: 1200 });
    const ally = createHeroUnit(2, 'windplume', 6, { x: 520, y: 1080 });
    const tower = createTower(3, { x: 680, y: 1050 });
    const farTower = createTower(4, { x: 600, y: 600 }); // > 400px out of W range
    const enemy = createEnemy(10, { x: 680, y: 1020 });
    ally.hp = ally.maxHp * 0.35;
    tower.hp = tower.maxHp * 0.8;
    const units = [lantern, ally, tower, farTower, enemy];

    // 1) Cursor near tower picks tower with +25% shield & tower AS buff
    const towerPreview = computeLanternkeeperWPreview(lantern, units, { x: 685, y: 1055 });
    expect(towerPreview.targetId).toBe(tower.id);
    expect(towerPreview.targetKind).toBe('tower');
    expect(towerPreview.grantsTowerAsBuff).toBe(true);
    expect(towerPreview.grantsHeroHaste).toBe(false);

    // 2) Cursor near ally hero picks ally hero with standard shield & hero haste
    const allyPreview = computeLanternkeeperWPreview(lantern, units, { x: 515, y: 1085 });
    expect(allyPreview.targetId).toBe(ally.id);
    expect(allyPreview.targetKind).toBe('hero');
    expect(allyPreview.grantsHeroHaste).toBe(true);
    expect(towerPreview.shieldAmount / allyPreview.shieldAmount).toBeCloseTo(
      LANTERNKEEPER_W_TOWER_SHIELD_MULT,
      4,
    );

    // 3) No targetPos (HUD smart-cast): picks lowest HP% ally/tower in range (ally at 35% HP)
    expect(resolveLanternkeeperWTarget(lantern, units).id).toBe(ally.id);

    // 4) Explicit targetId overrides cursor if in range, and out-of-range targetId falls back cleanly
    expect(resolveLanternkeeperWTarget(lantern, units, { x: 515, y: 1085 }, tower.id).id).toBe(tower.id);
    expect(resolveLanternkeeperWTarget(lantern, units, undefined, farTower.id).id).toBe(ally.id);

    // 5) Actual castLanternkeeperSkill('W') matches computeLanternkeeperWPreview 1:1
    const h = createHarness(units);
    const st = createLanternkeeperRuntimeState();
    expect(castLanternkeeperSkill(h.ctx, lantern, 'W', st, 0, 0, { x: 685, y: 1055 })).toBe(true);
    expect(tower.shield).toBeCloseTo(towerPreview.shieldAmount, 3);
    expect(ally.shield).toBe(0);

    // 6) [Audit P1-7 & P2-8] beacon_censer amplifies computeLanternkeeperWPreview (+11% tower / +22% hero), and lastWTargetKind expires after 4s
    const censerLantern: UnitState = { ...lantern, items: ['beacon_censer'] };
    const censerTowerPrev = computeLanternkeeperWPreview(censerLantern, units, { x: 685, y: 1055 });
    const censerAllyPrev = computeLanternkeeperWPreview(censerLantern, units, { x: 515, y: 1085 });
    expect(censerTowerPrev.shieldAmount).toBeCloseTo(towerPreview.shieldAmount * 1.11, 3);
    expect(censerAllyPrev.shieldAmount).toBeCloseTo(allyPreview.shieldAmount * 1.22, 3);

    expect(st.lastWTargetKind).toBe('tower');
    h.advanceTick(LANTERNKEEPER_W_DURATION_TICKS);
    tickLanternkeeper(h.ctx, lantern, st);
    expect(st.lastWTargetKind).toBeNull();

    // 7) [DiffReviewer Blocking #1] Companion Lanternkeeper E aura & pulse skip dormant neutral Woodland Beast
    const compLantern = createHeroUnit(99, 'lanternkeeper', 6, { x: 400, y: 950 });
    const dormantBeast: UnitState = {
      id: 999,
      kind: 'beast',
      team: 'neutral',
      lane: 'mid',
      pos: { x: 400, y: 830 },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      hp: 4000,
      maxHp: 4000,
      mana: 0,
      maxMana: 0,
      shield: 0,
      attackDamage: 90,
      abilityPower: 0,
      armor: 30,
      magicResist: 25,
      attackSpeed: 0.8,
      attackRange: 100,
      moveSpeed: 140,
      radius: 28,
      alive: true,
      flying: false,
      accentColor: 0x34d399,
      name: '幽林角兽',
      attackCooldownTicks: 0,
      statuses: [],
    };
    const hBeast = createHarness([compLantern, dormantBeast]);
    const compSt = createLanternkeeperRuntimeState();
    expect(castLanternkeeperSkill(hBeast.ctx, compLantern, 'E', compSt, 0, 0, { x: 400, y: 720 })).toBe(true);
    expect(dormantBeast.hp).toBe(4000);
    expect(dormantBeast.statuses.some((s) => s.kind === 'slow')).toBe(false);
  });

  it('tracks R 3-beat rescue telemetry (halos, deflect ripple, lethal-save burst, end-heal bloom & 3.5s summary flash) and provides 1:1 Q/E/R previews', () => {
    const hero = createHeroUnit(1, 'lanternkeeper', 12, { x: 600, y: 1200 });
    const allyCrit = createHeroUnit(2, 'windplume', 12, { x: 560, y: 1020 });
    const allySafe = createHeroUnit(3, 'windplume', 12, { x: 640, y: 1020 });
    const nearTower = createTower(4, { x: 600, y: 900 });
    const farTower = createTower(5, { x: 600, y: 500 });
    const fastEnemy = createEnemy(10, { x: 600, y: 1020 }, { moveSpeed: 140 });
    const bossEnemy = createEnemy(11, { x: 605, y: 1000 }, { kind: 'boss', moveSpeed: 150 });
    const invEnemy = createEnemy(12, { x: 595, y: 1010 }, {
      moveSpeed: 150,
      statuses: [{ id: 'inv_e', kind: 'invulnerable', sourceId: 12, remainingTicks: 60, magnitude: 1 }],
    });

    allyCrit.hp = 180; // < 40% HP
    allyCrit.statuses.push(
      { id: 'cc_stun', kind: 'stun', sourceId: fastEnemy.id, remainingTicks: 90, magnitude: 1 },
      { id: 'cc_slow', kind: 'slow', sourceId: fastEnemy.id, remainingTicks: 90, magnitude: 0.3 },
    );
    allySafe.hp = allySafe.maxHp;

    const allUnits = [hero, allyCrit, allySafe, nearTower, farTower, fastEnemy, bossEnemy, invEnemy];

    // 1) Q preview: distinguishes <40% low-HP emergency ally vs normal ally (caster at 180px <= 195+18 also receives Q heal), skips invulnerable enemy
    const qPrev = computeLanternkeeperQPreview(hero, allUnits, { x: 600, y: 1020 });
    expect(qPrev.allyTargetIds).toEqual([1, 2, 3]);
    expect(qPrev.criticalAllyTargetIds).toEqual([2]);
    expect(qPrev.enemyTargetIds).toEqual([10, 11]);
    expect(qPrev.lowHpHealAmount / qPrev.normalHealAmount).toBeCloseTo(LANTERNKEEPER_Q_LOW_HP_HEAL_MULT, 4);

    // 2) E preview: identifies allies in 440x140 corridor, excludes invulnerable enemy, and exempts boss from interruptibleEnemyIds
    const ePrev = computeLanternkeeperEPreview(hero, allUnits, { x: 600, y: 800 });
    expect(ePrev.canCast).toBe(true);
    expect(ePrev.allyTargetIds).toEqual([1, 2, 3]);
    expect(ePrev.enemyTargetIds).toEqual([10, 11]);
    expect(ePrev.interruptibleEnemyIds).toEqual([10]);

    // 3) R preview: reports all 3 allies map-wide, 1 critical ally, 1 cleansable ally (2 CC), 1 Lv12 fortified tower
    const rPrev = computeLanternkeeperRPreview(hero, allUnits);
    expect(rPrev.canCast).toBe(true);
    expect(rPrev.invulnDurationSeconds).toBeCloseTo(2.4, 2);
    expect(rPrev.allyHeroIds).toEqual([1, 2, 3]);
    expect(rPrev.criticalAllyHeroIds).toEqual([2]);
    expect(rPrev.cleansableAllyHeroIds).toEqual([2]);
    expect(rPrev.totalCleansableStatuses).toBe(2);
    expect(rPrev.fortifiedTowerIds).toEqual([4]);
    expect(rPrev.lv12TowerShieldAmount).toBeGreaterThan(200);

    // Stunned Lanternkeeper reports canCast=false on E & R previews
    const stunnedHero: UnitState = {
      ...hero,
      statuses: [{ id: 'st_lk', kind: 'stun', sourceId: 10, remainingTicks: 30, magnitude: 1 }],
    };
    expect(computeLanternkeeperEPreview(stunnedHero, allUnits, { x: 600, y: 800 }).canCast).toBe(false);
    expect(computeLanternkeeperRPreview(stunnedHero, allUnits).canCast).toBe(false);

    // 4) R 3-beat lifecycle: Cast halos -> deflect + lethal-save burst -> end-heal bloom & 3.5s summary flash
    const h = createHarness(allUnits);
    const state = createLanternkeeperRuntimeState();
    expect(castLanternkeeperSkill(h.ctx, hero, 'R', state, 0, 0)).toBe(true);

    // Beat 1: per-ally「长明庇护」halos spawned for all 3 allies
    expect(h.zones.filter((z) => z.label === '长明庇护')).toHaveLength(3);
    const snapCast = snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick);
    expect(snapCast.eternalInvulnActiveCount).toBe(3);
    expect(snapCast.eternalRemainingSeconds).toBeCloseTo(2.4, 2);
    expect(snapCast.eternalTotalDurationSeconds).toBeCloseTo(2.4, 2);
    expect(snapCast.eternalLethalSaveCount).toBe(0);

    // Beat 2a: sub-lethal 100 damage on 180 HP allyCrit spawns「长明抵挡」ripple, lethalSaveCount stays 0
    recordEternalBlockedDamage(state, allyCrit.id, 100, allyCrit.hp + allyCrit.shield, h.ctx, allyCrit);
    expect(h.zones.filter((z) => z.label === '长明抵挡')).toHaveLength(1);
    expect(h.zones.filter((z) => z.label === '绝境救下')).toHaveLength(0);
    expect(snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick).eternalBlockedDamage).toBe(100);
    expect(snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick).eternalLethalSaveCount).toBe(0);

    // Beat 2b: another 120 damage crosses 180 effective HP (220 >= 180) -> fires ONE「绝境救下」rescue burst!
    recordEternalBlockedDamage(state, allyCrit.id, 120, allyCrit.hp + allyCrit.shield, h.ctx, allyCrit);
    recordEternalBlockedDamage(state, allyCrit.id, 80, allyCrit.hp + allyCrit.shield, h.ctx, allyCrit);
    expect(h.zones.filter((z) => z.label === '绝境救下')).toHaveLength(1);
    const snapMid = snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick);
    expect(snapMid.eternalBlockedDamage).toBe(300);
    expect(snapMid.eternalLethalSaveCount).toBe(1);

    // Beat 3: R expires ->「长明绽放」bloom zones spawn for living allies & 3.5s rescue summary populates
    h.stepTicks(LANTERNKEEPER_R_DURATION_TICKS[1]!, hero, state);
    expect(h.zones.filter((z) => z.label === '长明绽放')).toHaveLength(3);
    const snapPost = snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick);
    expect(snapPost.eternalInvulnActiveCount).toBe(0);
    expect(snapPost.lastRTotalBlocked).toBe(300);
    expect(snapPost.lastRLethalSaveCount).toBe(1);
    expect(snapPost.lastRTotalHeal).toBeGreaterThan(250);
    expect(snapPost.lastRSummaryFlashSeconds).toBeCloseTo(LANTERNKEEPER_R_SUMMARY_FLASH_TICKS / SIM_TICK_RATE, 1);

    // After 3.5s flash expires, lastRSummaryFlashSeconds returns to 0
    h.stepTicks(LANTERNKEEPER_R_SUMMARY_FLASH_TICKS + 1, hero, state);
    expect(snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick).lastRSummaryFlashSeconds).toBe(0);
  });

  it('[P2-5-1] reports live activePathRemainingSeconds countdown across single/overlapping paths and zeroes on expiry', () => {
    const emptySnap = snapshotLanternkeeperRuntime(1, undefined);
    expect(emptySnap.activePathCount).toBe(0);
    expect(emptySnap.activePathRemainingSeconds).toBe(0);

    const hero = createHeroUnit(1, 'lanternkeeper', 9, { x: 600, y: 1200 });
    const ally = createHeroUnit(2, 'windplume', 9, { x: 650, y: 1200 });
    const tower = createTower(3, { x: 600, y: 1000 });
    const h = createHarness([hero, ally, tower]);
    const state = createLanternkeeperRuntimeState();

    // Cast E at tick 100 -> activePathRemainingSeconds decrements with currentTick and hits 0 on expiry
    const eCastTick = h.ctx.world.tick;
    expect(castLanternkeeperSkill(h.ctx, hero, 'E', state, 0, 0, { x: 600, y: 800 })).toBe(true);

    const snapECast = snapshotLanternkeeperRuntime(hero.id, state, eCastTick);
    expect(snapECast.activePathCount).toBe(1);
    expect(snapECast.activePathRemainingSeconds).toBeCloseTo(
      LANTERNKEEPER_E_DURATION_TICKS / SIM_TICK_RATE,
      2,
    );

    const snapEMid = snapshotLanternkeeperRuntime(hero.id, state, eCastTick + 90);
    expect(snapEMid.activePathCount).toBe(1);
    expect(snapEMid.activePathRemainingSeconds).toBeCloseTo(2.5, 2);

    // Cast a second overlapping E 2s later -> reports max remaining duration across active paths
    h.advanceTick(120);
    hero.skillCooldownTicks!.E = 0;
    hero.mana = hero.maxMana;
    expect(castLanternkeeperSkill(h.ctx, hero, 'E', state, 0, 0, { x: 600, y: 800 })).toBe(true);
    const snapOverlap = snapshotLanternkeeperRuntime(hero.id, state, eCastTick + 120);
    expect(snapOverlap.activePathCount).toBe(2);
    expect(snapOverlap.activePathRemainingSeconds).toBeCloseTo(4, 2);

    // After first path expires (eCastTick + 240), only second path remains (expires at eCastTick + 360)
    const snapSecondOnly = snapshotLanternkeeperRuntime(hero.id, state, eCastTick + 270);
    expect(snapSecondOnly.activePathCount).toBe(1);
    expect(snapSecondOnly.activePathRemainingSeconds).toBeCloseTo(1.5, 2);

    // Even without calling tickLanternkeeper, crossing expiry returns activePathRemainingSeconds === 0
    const snapEExpiredNoTick = snapshotLanternkeeperRuntime(
      hero.id,
      state,
      eCastTick + 120 + LANTERNKEEPER_E_DURATION_TICKS,
    );
    expect(snapEExpiredNoTick.activePathCount).toBe(0);
    expect(snapEExpiredNoTick.activePathRemainingSeconds).toBe(0);

    // Stepping simulation cleans up paths and keeps activePathRemainingSeconds === 0
    h.stepTicks(LANTERNKEEPER_E_DURATION_TICKS + 2, hero, state);
    const snapEAfterTick = snapshotLanternkeeperRuntime(hero.id, state, h.ctx.world.tick);
    expect(snapEAfterTick.activePathCount).toBe(0);
    expect(snapEAfterTick.activePathRemainingSeconds).toBe(0);
  });

  it('[P2-5-2] clears stale lastWTargetKind to null in snapshotLanternkeeperRuntime once currentTick crosses W shield expiry without tickLanternkeeper', () => {
    const hero = createHeroUnit(1, 'lanternkeeper', 9, { x: 600, y: 1200 });
    const ally = createHeroUnit(2, 'windplume', 9, { x: 650, y: 1200 });
    const tower = createTower(3, { x: 600, y: 1000 });
    const h = createHarness([hero, ally, tower]);
    const state = createLanternkeeperRuntimeState();

    // 1) W cast on tower: crossing shield expiry tick WITHOUT tickLanternkeeper must clear lastWTargetKind to null
    const wTowerTick = h.ctx.world.tick;
    expect(castLanternkeeperSkill(h.ctx, hero, 'W', state, 0, 0, tower.pos, tower.id)).toBe(true);

    const snapWTowerActive = snapshotLanternkeeperRuntime(hero.id, state, wTowerTick + 60);
    expect(snapWTowerActive.lastWTargetKind).toBe('tower');
    expect(snapWTowerActive.wShieldRemainingSeconds).toBeCloseTo(3, 2);

    const snapWTowerEdge = snapshotLanternkeeperRuntime(
      hero.id,
      state,
      wTowerTick + LANTERNKEEPER_W_DURATION_TICKS - 1,
    );
    expect(snapWTowerEdge.lastWTargetKind).toBe('tower');
    expect(snapWTowerEdge.wShieldRemainingSeconds).toBeGreaterThan(0);

    // Do NOT call tickLanternkeeper — advance currentTick directly to & past expiry
    const snapWTowerExactExpiry = snapshotLanternkeeperRuntime(
      hero.id,
      state,
      wTowerTick + LANTERNKEEPER_W_DURATION_TICKS,
    );
    expect(snapWTowerExactExpiry.wShieldRemainingSeconds).toBe(0);
    expect(snapWTowerExactExpiry.lastWTargetKind).toBeNull();

    const snapWTowerPastExpiry = snapshotLanternkeeperRuntime(
      hero.id,
      state,
      wTowerTick + LANTERNKEEPER_W_DURATION_TICKS + 120,
    );
    expect(snapWTowerPastExpiry.wShieldRemainingSeconds).toBe(0);
    expect(snapWTowerPastExpiry.lastWTargetKind).toBeNull();

    // 2) Same expiry null-guard for W cast on ally hero without calling tickLanternkeeper
    hero.skillCooldownTicks!.W = 0;
    hero.mana = hero.maxMana;
    const wHeroTick = h.ctx.world.tick;
    expect(castLanternkeeperSkill(h.ctx, hero, 'W', state, 0, 0, ally.pos, ally.id)).toBe(true);
    expect(snapshotLanternkeeperRuntime(hero.id, state, wHeroTick + 60).lastWTargetKind).toBe('hero');

    const snapWHeroExpired = snapshotLanternkeeperRuntime(
      hero.id,
      state,
      wHeroTick + LANTERNKEEPER_W_DURATION_TICKS,
    );
    expect(snapWHeroExpired.wShieldRemainingSeconds).toBe(0);
    expect(snapWHeroExpired.lastWTargetKind).toBeNull();
  });

  it('keeps Q 195px radius metadata, preview, cast AoE, and VFX zone in strict 1:1 parity', () => {
    const def = getHeroDefinition('lanternkeeper');
    expect(LANTERNKEEPER_Q_RADIUS).toBe(195);
    expect(def.skills.Q.radius).toBe(LANTERNKEEPER_Q_RADIUS);
    expect(def.skills.Q.detail).toContain(`${LANTERNKEEPER_Q_RADIUS} 码`);

    const aimPoint = { x: 600, y: 900 };
    const hero = createHeroUnit(1, 'lanternkeeper', 4, { x: 600, y: 1200 }); // 300px away (> 195 + radius)
    const allyEdgeIn = createHeroUnit(2, 'windplume', 4, { x: 600, y: 900 });
    allyEdgeIn.pos.x = aimPoint.x + LANTERNKEEPER_Q_RADIUS + allyEdgeIn.radius - 4; // inside 195 + r (and > old 155 + r)
    allyEdgeIn.hp = allyEdgeIn.maxHp * 0.5;
    const allyEdgeOut = createHeroUnit(3, 'windplume', 4, { x: 600, y: 900 });
    allyEdgeOut.pos.x = aimPoint.x - (LANTERNKEEPER_Q_RADIUS + allyEdgeOut.radius + 4); // outside 195 + r
    allyEdgeOut.hp = allyEdgeOut.maxHp * 0.5;

    const enemyEdgeIn = createEnemy(10, { x: aimPoint.x, y: aimPoint.y - 205 }); // 205 <= 195 + 16 = 211 (> old 171)
    const enemyEdgeOut = createEnemy(11, { x: aimPoint.x, y: aimPoint.y - 216 }); // 216 > 195 + 16 = 211

    const allUnits = [hero, allyEdgeIn, allyEdgeOut, enemyEdgeIn, enemyEdgeOut];
    const qPrev = computeLanternkeeperQPreview(hero, allUnits, aimPoint);
    expect(qPrev.allyTargetIds).toEqual([2]);
    expect(qPrev.enemyTargetIds).toEqual([10]);

    const h = createHarness(allUnits);
    const state = createLanternkeeperRuntimeState();
    expect(castLanternkeeperSkill(h.ctx, hero, 'Q', state, 0, 0, aimPoint)).toBe(true);
    expect(h.healLog.map((e) => e.targetId)).toEqual([2]);
    expect(h.damageLog.map((e) => e.targetId)).toEqual([10]);
    expect(h.zones[0]?.radius).toBe(LANTERNKEEPER_Q_RADIUS);
  });

  it('Slice K1: splits unlocked/blockedByControl on Lanternkeeper Q/W/E/R previews and computes exact E expectedTotalDamage', () => {
    const lv1 = createHeroUnit(1, 'lanternkeeper', 1, { x: 600, y: 1200 });
    const qLv1 = computeLanternkeeperQPreview(lv1, [lv1], { x: 600, y: 1000 });
    const wLv1 = computeLanternkeeperWPreview(lv1, [lv1]);
    const eLv1 = computeLanternkeeperEPreview(lv1, [lv1], { x: 600, y: 900 });
    const rLv1 = computeLanternkeeperRPreview(lv1, [lv1]);
    expect(qLv1.blockedByControl).toBe(false);
    expect(qLv1.canCast).toBe(true);
    expect(wLv1.blockedByControl).toBe(false);
    expect(wLv1.canCast).toBe(true);
    expect(eLv1.unlocked).toBe(false);
    expect(eLv1.blockedByControl).toBe(false);
    expect(eLv1.canCast).toBe(false);
    expect(eLv1.expectedTotalDamage).toBe(0);
    expect(rLv1.unlocked).toBe(false);
    expect(rLv1.blockedByControl).toBe(false);
    expect(rLv1.canCast).toBe(false);

    // Lv12 with AP=200 & beacon_censer: E total damage = 130 + 0.80*200 = 290; R baseEndHeal includes +22%, tower shield +11%
    const lv12 = createHeroUnit(2, 'lanternkeeper', 12, { x: 600, y: 1200 });
    lv12.abilityPower = 200;
    lv12.items = ['beacon_censer'];
    const eLv12 = computeLanternkeeperEPreview(lv12, [lv12], { x: 600, y: 900 });
    expect(eLv12.unlocked).toBe(true);
    expect(eLv12.blockedByControl).toBe(false);
    expect(eLv12.canCast).toBe(true);
    expect(eLv12.expectedTotalDamage).toBeCloseTo(290, 4);

    const rLv12 = computeLanternkeeperRPreview(lv12, [lv12]);
    expect(rLv12.unlocked).toBe(true);
    expect(rLv12.blockedByControl).toBe(false);
    expect(rLv12.canCast).toBe(true);
    // (165 + 0.55 * 200) * 1.22 = 275 * 1.22 = 335.5
    expect(rLv12.baseEndHeal).toBeCloseTo(335.5, 4);
    // (210 + 0.52 * 200) * 1.11 = 314 * 1.11 = 348.54
    expect(rLv12.lv12TowerShieldAmount).toBeCloseTo(348.54, 4);

    // Stunned Lv12: unlocked stays true on E/R while blockedByControl=true & canCast=false on all 4 skills
    const stunned: UnitState = {
      ...lv12,
      statuses: [{ id: 'st1', kind: 'stun', sourceId: 99, remainingTicks: 30, magnitude: 1 }],
    };
    expect(computeLanternkeeperQPreview(stunned, [stunned], { x: 600, y: 1000 })).toMatchObject({
      blockedByControl: true,
      canCast: false,
    });
    expect(computeLanternkeeperWPreview(stunned, [stunned])).toMatchObject({
      blockedByControl: true,
      canCast: false,
    });
    expect(computeLanternkeeperEPreview(stunned, [stunned], { x: 600, y: 900 })).toMatchObject({
      unlocked: true,
      blockedByControl: true,
      canCast: false,
    });
    expect(computeLanternkeeperRPreview(stunned, [stunned])).toMatchObject({
      unlocked: true,
      blockedByControl: true,
      canCast: false,
    });
  });

  it('Audit R4 SIM-2: Lanternkeeper Q/W/E/R previews require living hero for canCast and sanitize NaN/negative AP to 0', () => {
    const baseHero = createHeroUnit(1, 'lanternkeeper', 12, { x: 600, y: 1200 });
    baseHero.abilityPower = 0;
    const baseQ = computeLanternkeeperQPreview(baseHero, [baseHero], { x: 600, y: 1000 });
    const baseW = computeLanternkeeperWPreview(baseHero, [baseHero]);
    const baseE = computeLanternkeeperEPreview(baseHero, [baseHero], { x: 600, y: 900 });
    const baseR = computeLanternkeeperRPreview(baseHero, [baseHero]);

    // 1) Dead hero MUST report canCast: false across all 4 previews
    const deadHero: UnitState = { ...baseHero, alive: false, hp: 0 };
    expect(computeLanternkeeperQPreview(deadHero, [deadHero], { x: 600, y: 1000 }).canCast).toBe(false);
    expect(computeLanternkeeperWPreview(deadHero, [deadHero]).canCast).toBe(false);
    expect(computeLanternkeeperEPreview(deadHero, [deadHero], { x: 600, y: 900 }).canCast).toBe(false);
    expect(computeLanternkeeperRPreview(deadHero, [deadHero]).canCast).toBe(false);

    // 2) NaN & negative abilityPower MUST sanitize to 0 AP across Q/W/E/R previews
    for (const badAp of [Number.NaN, -80]) {
      const badHero: UnitState = { ...baseHero, abilityPower: badAp };
      const q = computeLanternkeeperQPreview(badHero, [badHero], { x: 600, y: 1000 });
      const w = computeLanternkeeperWPreview(badHero, [badHero]);
      const e = computeLanternkeeperEPreview(badHero, [badHero], { x: 600, y: 900 });
      const r = computeLanternkeeperRPreview(badHero, [badHero]);

      expect(Number.isFinite(q.normalHealAmount)).toBe(true);
      expect(q.normalHealAmount).toBeCloseTo(baseQ.normalHealAmount, 4);
      expect(q.lowHpHealAmount).toBeCloseTo(baseQ.lowHpHealAmount, 4);
      expect(q.enemyMagicDamage).toBeCloseTo(baseQ.enemyMagicDamage, 4);

      expect(Number.isFinite(w.shieldAmount)).toBe(true);
      expect(w.shieldAmount).toBeCloseTo(baseW.shieldAmount, 4);

      expect(Number.isFinite(e.expectedTotalDamage)).toBe(true);
      expect(e.expectedTotalDamage).toBeCloseTo(baseE.expectedTotalDamage, 4);

      expect(Number.isFinite(r.baseEndHeal)).toBe(true);
      expect(r.baseEndHeal).toBeCloseTo(baseR.baseEndHeal, 4);
      expect(Number.isFinite(r.lv12TowerShieldAmount)).toBe(true);
      expect(r.lv12TowerShieldAmount).toBeCloseTo(baseR.lv12TowerShieldAmount, 4);

      // Sim-side cast parity: Q heal/damage, W shield, and passive light-dust must also sanitize NaN/negative AP to 0
      const simHero = createHeroUnit(20, 'lanternkeeper', 12, { x: 600, y: 1200 });
      simHero.abilityPower = badAp;
      simHero.hp = simHero.maxHp * 0.6;
      const simEnemy = createEnemy(21, { x: 600, y: 1050 });
      const h = createHarness([simHero, simEnemy]);
      const st = createLanternkeeperRuntimeState();
      expect(castLanternkeeperSkill(h.ctx, simHero, 'Q', st, 0, 0, { x: 600, y: 1120 })).toBe(true);
      expect(h.healLog[0]?.amount).toBeCloseTo(baseQ.normalHealAmount, 4);
      expect(h.damageLog[0]?.amount).toBeCloseTo(baseQ.enemyMagicDamage, 4);
      const passiveDmg = onLanternkeeperBasicAttack(h.ctx, simHero, simEnemy, st, 0);
      expect(Number.isFinite(passiveDmg)).toBe(true);
      expect(passiveDmg).toBeGreaterThan(0);
    }
  });

  it('[Balance] pure offensive AP/damage ratios lift player waveclear without inflating healing, shields, base values, or companion utility', () => {
    const def = getHeroDefinition('lanternkeeper');
    // Only 3 pure offensive ratios updated
    expect(LANTERNKEEPER_Q_DAMAGE_RATIO).toBe(0.9);
    expect(def.skills.E.apRatio).toBe(0.8);
    expect(LANTERNKEEPER_PASSIVE_AP_RATIO).toBe(0.5);

    // Zero heal, shield, invuln, base-damage, base-stat, or cooldown inflation
    expect(def.baseStats.attackDamage).toBe(50);
    expect(def.growthStats.attackDamage).toBe(3.2);
    expect(LANTERNKEEPER_PASSIVE_BASE_DAMAGE).toBe(28);
    expect(LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE).toBe(5);
    expect(def.skills.Q.baseValues).toEqual([64, 96, 132]);
    expect(def.skills.Q.apRatio).toBe(0.65);
    expect(def.skills.Q.cooldown).toEqual([9.5, 8.8, 8.2]);
    expect(def.skills.W.baseValues).toEqual([98, 146, 195]);
    expect(def.skills.W.apRatio).toBe(0.44);
    expect(def.skills.W.cooldown).toEqual([14, 13, 12.2]);
    expect(def.skills.E.baseValues).toEqual([75, 130]);
    expect(def.skills.E.cooldown).toEqual([14, 12]);
    expect(def.skills.R.baseValues).toEqual([120, 165]);
    expect(def.skills.R.apRatio).toBe(0.55);
    expect(def.skills.R.cooldown).toEqual([56, 54]);
  });
});
