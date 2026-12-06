import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import { FINISHED_ITEMS } from '../../../data/items';
import {
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type HeroModuleHooks,
  type SeededRng,
  type SimContext,
  type SimEvent,
  type SimWorldView,
  type StatusEffect,
  type Team,
  type UnitState,
  type Vec2,
} from '../../contracts';
import {
  getEffectiveAttackSpeed,
  getEffectiveMoveSpeed,
  recomputeUnitShield,
  tickUnitStatuses,
} from '../../core/combat';
import { SimWorld } from '../../core/world';
import {
  DUSKBELL_PASSIVE_AP_RATIO,
  DUSKBELL_PASSIVE_BASE,
  DUSKBELL_PASSIVE_HP_RATIO,
  DUSKBELL_PASSIVE_LEVEL_DAMAGE,
  DUSKBELL_Q_MR_SHRED_RATIO,
  DUSKBELL_Q_MR_SHRED_TICKS,
} from '../../heroes/duskbell';
import { createHeroSystem } from '../../heroes/hooks';
import { getXpToNextLevel } from '../../heroes/leveling';
import {
  LANTERNKEEPER_MARK_ALLY_DMG_AMP,
  LANTERNKEEPER_W_TOWER_AS_BUFF,
  LANTERNKEEPER_W_TOWER_SHIELD_MULT,
} from '../../heroes/lanternkeeper';
import { STARSPARK_Q_DELAY_TICKS } from '../../heroes/starspark';
import {
  TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS,
  TIDEBREAKER_MAX_MISSING_HP_RATIO,
  TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO,
} from '../../heroes/tidebreaker';
import { WINDPLUME_E_SPECIAL_ARMOR_PEN } from '../../heroes/windplume';
import {
  ALL_IMPLEMENTED_ITEM_PASSIVE_IDS,
  AMBUSH_EDGE_BONUS_DAMAGE_RATIO,
  AMBUSH_EDGE_COOLDOWN_TICKS,
  CINDER_AURA_BASE_DPS,
  CINDER_AURA_INTERVAL_TICKS,
  CINDER_AURA_MAX_HP_RATIO,
  CINDER_AURA_RADIUS,
  EMBER_BLESSING_ATTACK_SPEED_BUFF,
  EMBER_BLESSING_DURATION_TICKS,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
  IRON_THORNS_AS_SLOW_DURATION_TICKS,
  IRON_THORNS_AS_SLOW_RATIO,
  IRON_THORNS_BASE_DAMAGE,
  IRON_THORNS_COOLDOWN_TICKS,
  IRON_THORNS_MAX_HP_RATIO,
  LIFELINE_BASTION_COOLDOWN_TICKS,
  LIFELINE_BASTION_DURATION_TICKS,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  RALLY_AURA_ALLY_MOVE_SPEED_BONUS,
  RALLY_AURA_STATUS_DURATION_TICKS,
  RALLY_AURA_TOWER_ATTACK_SPEED_BUFF,
  RALLY_AURA_TOWER_RADIUS,
  RUNTIME_ITEM_PASSIVE_IDS,
  SHATTER_RESIST_DURATION_TICKS,
  SHATTER_RESIST_MR_SHRED_RATIO,
  SIEGE_BREAKER_BONUS_DAMAGE_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  SPELLBLADE_VERSE_COOLDOWN_TICKS,
  TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
  TRIPLE_VOLLEY_CURRENT_HP_RATIO,
  TRIPLE_VOLLEY_HIT_INTERVAL,
  UNYIELDING_MEND_COOLDOWN_TICKS,
  UNYIELDING_MEND_HEAL_HP_RATIO,
  UNYIELDING_MEND_HEAVY_HIT_HP_RATIO,
  createItemPassivesRuntimeState,
  onItemPassiveDamageDealt,
  onItemPassiveTick,
  wrapContextWithItemPassives,
} from '../passives';

interface Harness {
  ctx: SimContext;
  units: Map<EntityId, UnitState>;
  damageLog: DamageRequest[];
  healLog: Array<{ sourceId: EntityId; targetId: EntityId; amount: number }>;
  statusLog: Array<{ targetId: EntityId; effect: StatusEffect }>;
  events: SimEvent[];
  setTick(tick: number): void;
  advanceTicks(count: number, onTick?: () => void): void;
}

function makeUnit(overrides: Partial<UnitState> & { id: EntityId }): UnitState {
  return {
    kind: 'minion',
    team: 'enemy',
    lane: 'mid',
    pos: { x: 400, y: 400 },
    vel: { x: 0, y: 0 },
    facing: 0,
    radius: 16,
    hp: 1000,
    maxHp: 1000,
    shield: 0,
    mana: 500,
    maxMana: 500,
    attackDamage: 60,
    abilityPower: 100,
    armor: 0,
    magicResist: 0,
    attackSpeed: 1.0,
    attackRange: 60,
    moveSpeed: 200,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xffffff,
    name: `unit_${overrides.id}`,
    ...overrides,
  };
}

function makeHero(overrides: Partial<UnitState> & { id: EntityId }): UnitState {
  return makeUnit({
    kind: 'hero',
    team: 'ally',
    heroId: 'starspark',
    isPlayer: true,
    level: 6,
    hp: 1000,
    maxHp: 1000,
    mana: 500,
    maxMana: 500,
    attackDamage: 80,
    abilityPower: 120,
    armor: 30,
    magicResist: 25,
    attackSpeed: 1.0,
    attackRange: 180,
    moveSpeed: 250,
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 2, W: 2, E: 1, R: 1 },
    items: [],
    ...overrides,
  });
}

function createHarness(
  initialUnits: UnitState[],
  hooks?: HeroModuleHooks,
): Harness {
  const units = new Map<EntityId, UnitState>();
  for (const u of initialUnits) {
    units.set(u.id, u);
  }
  const damageLog: DamageRequest[] = [];
  const healLog: Array<{ sourceId: EntityId; targetId: EntityId; amount: number }> = [];
  const statusLog: Array<{ targetId: EntityId; effect: StatusEffect }> = [];
  const events: SimEvent[] = [];
  let currentTick = 1;
  let statusSeq = 1;
  let entitySeq = 9000;

  const rng: SeededRng = {
    seed: 12345,
    next: () => 0.5,
    int: (min) => min,
    pick: <T,>(items: readonly T[]) => items[0]!,
    getState: () => 12345,
  };

  const ctx: SimContext = {
    get world(): SimWorldView {
      return {
        seed: 12345,
        tick: currentTick,
        phase: 'wave',
        wave: 1,
        maxWaves: 20,
        phaseRemainingTicks: 600,
        mapWidth: 1600,
        mapHeight: 1200,
        activeLanes: ['mid'],
        laneWaypoints: { left: [], mid: [], right: [] },
        beaconId: 999,
        playerHeroId: initialUnits[0]?.id ?? 1,
        units: Array.from(units.values()),
        projectiles: [],
        zones: [],
        economy: {
          gold: 5000,
          totalEarned: 5000,
          lastWaveInterest: 0,
          kills: 0,
          lastHits: 0,
        },
      };
    },
    rng,
    applyDamage(req: DamageRequest): number {
      damageLog.push({ ...req });
      const target = units.get(req.targetId);
      if (!target || !target.alive || target.hp <= 0 || !Number.isFinite(req.amount) || req.amount <= 0) {
        return 0;
      }
      let remaining = req.amount;
      let absorbed = 0;
      for (const st of target.statuses) {
        if (st.kind === 'shield' && st.remainingTicks > 0 && st.magnitude > 0 && remaining > 0) {
          const take = Math.min(st.magnitude, remaining);
          st.magnitude -= take;
          remaining -= take;
          absorbed += take;
        }
      }
      target.statuses = target.statuses.filter(
        (s) => !(s.kind === 'shield' && s.magnitude <= 1e-9),
      );
      recomputeUnitShield(target);
      const hpLoss = Math.min(target.hp, remaining);
      target.hp -= hpLoss;
      const total = hpLoss + absorbed;

      const source = units.get(req.sourceId);
      if (source?.kind === 'hero' && hooks?.onHeroDamageDealt) {
        hooks.onHeroDamageDealt(ctx, source, target, total, req.damageType, req.sourceKind);
      }
      if (target.kind === 'hero' && hooks?.onHeroDamageTaken) {
        hooks.onHeroDamageTaken(ctx, target, source, total, req.damageType);
      }
      if (target.hp <= 0) {
        target.hp = 0;
        target.alive = false;
        target.shield = 0;
        target.statuses = [];
      }
      return total;
    },
    applyHeal(sourceId: EntityId, targetId: EntityId, amount: number): number {
      const target = units.get(targetId);
      if (!target || !target.alive || target.hp <= 0 || !Number.isFinite(amount) || amount <= 0) {
        return 0;
      }
      const healed = Math.min(target.maxHp - target.hp, amount);
      target.hp += healed;
      healLog.push({ sourceId, targetId, amount });
      return healed;
    },
    applyStatus(targetId: EntityId, effect: Omit<StatusEffect, 'id'>): void {
      const target = units.get(targetId);
      if (!target || !target.alive || target.hp <= 0 || effect.remainingTicks <= 0) {
        return;
      }
      const created: StatusEffect = {
        ...effect,
        id: `st_${statusSeq++}`,
      };
      target.statuses.push(created);
      if (created.kind === 'shield') {
        recomputeUnitShield(target);
      }
      statusLog.push({ targetId, effect: created });
    },
    displaceUnit(unitId: EntityId, delta: Vec2): void {
      const u = units.get(unitId);
      if (!u || !u.alive) return;
      u.pos = { x: u.pos.x + delta.x, y: u.pos.y + delta.y };
    },
    spawnProjectile: () => entitySeq++,
    spawnZone: () => entitySeq++,
    emitEvent: (ev) => {
      events.push(ev);
    },
    getUnit: (id) => units.get(id),
    getUnitsInRadius(pos: Vec2, radius: number, team?: Team): UnitState[] {
      const out: UnitState[] = [];
      for (const u of units.values()) {
        if (!u.alive) continue;
        if (team !== undefined && u.team !== team) continue;
        if (Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) <= radius) {
          out.push(u);
        }
      }
      return out;
    },
    addGold: () => {},
  };

  return {
    ctx,
    units,
    damageLog,
    healLog,
    statusLog,
    events,
    setTick(tick: number) {
      currentTick = tick;
    },
    advanceTicks(count: number, onTick?: () => void) {
      for (let i = 0; i < count; i += 1) {
        currentTick += 1;
        for (const u of units.values()) {
          if (u.alive && u.statuses.length > 0) {
            tickUnitStatuses(u);
          }
        }
        onTick?.();
      }
    },
  };
}

describe('Item Passive Registry Alignment (16/16 finished items)', () => {
  it('registers all 16 finished items from src/data/items.ts and 12 runtime-hook passives (11 combat/aura + steady_march)', () => {
    expect(FINISHED_ITEMS).toHaveLength(16);
    expect(ALL_IMPLEMENTED_ITEM_PASSIVE_IDS.size).toBe(16);
    expect(RUNTIME_ITEM_PASSIVE_IDS.size).toBe(12);
    expect(RUNTIME_ITEM_PASSIVE_IDS.has('steady_march')).toBe(true);
    for (const item of FINISHED_ITEMS) {
      expect(item.passiveId).toBeTruthy();
      expect(ALL_IMPLEMENTED_ITEM_PASSIVE_IDS.has(item.passiveId!)).toBe(true);
    }
  });
});

describe('1. siege_breaker — 破城重剑 (breaker_greatsword)', () => {
  it('deals +20% bonus true damage vs shielded units, shield minions, and siege minions; ignores plain melee; unique non-stacking; stops when dead', () => {
    const sys = createHeroSystem();
    const hero = makeHero({ id: 1, heroId: 'starspark', items: ['breaker_greatsword'] });
    const shieldMinion = makeUnit({ id: 10, minionArchetype: 'shield', hp: 1000, maxHp: 1000 });
    const siegeMinion = makeUnit({ id: 11, minionArchetype: 'siege', hp: 1000, maxHp: 1000 });
    const shieldedEnemy = makeUnit({ id: 12, minionArchetype: 'melee', hp: 1000, maxHp: 1000 });
    const plainMelee = makeUnit({ id: 13, minionArchetype: 'melee', hp: 1000, maxHp: 1000 });

    const h = createHarness([hero, shieldMinion, siegeMinion, shieldedEnemy, plainMelee], sys.hooks);
    h.ctx.applyStatus(shieldedEnemy.id, {
      kind: 'shield',
      sourceId: 12,
      remainingTicks: 300,
      magnitude: 200,
    });
    // Record shielded enemy on tick so even shield-breaking hits trigger cleanly
    sys.hooks.onHeroTick?.(h.ctx, hero);

    // Hit shield minion (100 -> +20 bonus = 120 total)
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: shieldMinion.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(shieldMinion.hp).toBeCloseTo(1000 - 100 * (1 + SIEGE_BREAKER_BONUS_DAMAGE_RATIO), 5);
    const procReq = h.damageLog[h.damageLog.length - 1]!;
    expect(procReq.damageType).toBe('true');
    expect(procReq.sourceKind).toBe('other');
    expect(procReq.originPos).toEqual(hero.pos);

    // Hit siege minion (100 -> +20 bonus = 120 total)
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: siegeMinion.id,
      amount: 100,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(siegeMinion.hp).toBeCloseTo(880, 5);

    // Hit shielded melee with 250 dmg (breaks 200 shield + 50 HP, plus +20% = 50 extra HP dmg -> 900 HP)
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: shieldedEnemy.id,
      amount: 250,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(shieldedEnemy.shield).toBe(0);
    expect(shieldedEnemy.hp).toBeCloseTo(900, 5);

    // Subsequent hit after shield is gone does NOT trigger bonus
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: shieldedEnemy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(shieldedEnemy.hp).toBeCloseTo(800, 5);

    // Plain unshielded melee does NOT trigger bonus
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: plainMelee.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(plainMelee.hp).toBeCloseTo(900, 5);

    // Duplicate breaker_greatsword: unique passive still deals +20% once, not +40%
    hero.items = ['breaker_greatsword', 'breaker_greatsword'];
    const hpBefore = shieldMinion.hp;
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: shieldMinion.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(hpBefore - shieldMinion.hp).toBeCloseTo(120, 5);

    // Dead hero does NOT trigger
    hero.alive = false;
    hero.hp = 0;
    const hpBeforeDead = siegeMinion.hp;
    sys.hooks.onHeroDamageDealt?.(h.ctx, hero, siegeMinion, 100, 'physical', 'basic_attack');
    expect(siegeMinion.hp).toBe(hpBeforeDead);
  });
});

describe('2. triple_volley — 追风反曲弓 (gale_recurve)', () => {
  it('procs 4% current HP physical damage on every 3rd basic attack, caps at 85 on bosses/beasts, ignores skills, unique non-stacking, and resets on death/match reset', () => {
    const sys = createHeroSystem();
    const hero = makeHero({ id: 1, heroId: 'starspark', items: ['gale_recurve', 'gale_recurve'] });
    const target = makeUnit({ id: 10, hp: 1000, maxHp: 1000 });
    const boss = makeUnit({ id: 11, kind: 'boss', hp: 8000, maxHp: 8000 });

    const h = createHarness([hero, target, boss], sys.hooks);

    // Skill hits must NOT advance the basic-attack counter
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: target.id,
      amount: 50,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(target.hp).toBe(950);

    // Basic attacks 1 and 2: no proc
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: target.id,
      amount: 50,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: target.id,
      amount: 50,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(target.hp).toBe(850);

    // Basic attack 3: 50 base (hp -> 800) + 4% of 800 = 32 physical (unique passive even with 2x gale_recurve!)
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: target.id,
      amount: 50,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(target.hp).toBeCloseTo(800 - 800 * TRIPLE_VOLLEY_CURRENT_HP_RATIO, 5);
    const procReq = h.damageLog[h.damageLog.length - 1]!;
    expect(procReq.damageType).toBe('physical');
    expect(procReq.sourceKind).toBe('other');
    expect(procReq.originPos).toEqual(hero.pos);

    // Boss & beast cap: 8000 HP * 4% = 320 -> capped to TRIPLE_VOLLEY_BOSS_DAMAGE_CAP (110)
    h.ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    h.ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    const bossHpBefore3rd = boss.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(bossHpBefore3rd - boss.hp).toBeCloseTo(50 + TRIPLE_VOLLEY_BOSS_DAMAGE_CAP, 5);

    const beast = makeUnit({ id: 12, kind: 'beast', hp: 6000, maxHp: 6000 });
    h.units.set(beast.id, beast);
    h.ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 20, damageType: 'physical', sourceKind: 'basic_attack' });
    h.ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 20, damageType: 'physical', sourceKind: 'basic_attack' });
    const beastHpBefore3rd = beast.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 20, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(beastHpBefore3rd - beast.hp).toBeCloseTo(20 + TRIPLE_VOLLEY_BOSS_DAMAGE_CAP, 5);

    // Death resets counter (2 hits -> die + tick -> revive -> 1st hit must NOT proc)
    h.ctx.applyDamage({ sourceId: hero.id, targetId: target.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    h.ctx.applyDamage({ sourceId: hero.id, targetId: target.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    hero.alive = false;
    hero.hp = 0;
    sys.hooks.onHeroTick?.(h.ctx, hero);
    hero.alive = true;
    hero.hp = hero.maxHp;
    const hpBeforeReviveHit = target.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: target.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpBeforeReviveHit - target.hp).toBeCloseTo(10, 5);

    // onMatchReset clears hit counter too
    h.ctx.applyDamage({ sourceId: hero.id, targetId: target.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    sys.hooks.onMatchReset?.();
    const hpAfterReset = target.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: target.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpAfterReset - target.hp).toBeCloseTo(10, 5);
  });
});

describe('3. ambush_edge — 暗夜穿云刺 (night_stiletto)', () => {
  it('deals +15% bonus damage on >70% HP elites/bosses with 6s CD, rejects <=70% HP & normal minions, unique non-stacking, resets on match reset', () => {
    const sys = createHeroSystem();
    const hero = makeHero({ id: 1, heroId: 'starspark', items: ['night_stiletto', 'night_stiletto'] });
    const elite = makeUnit({ id: 10, minionArchetype: 'elite', hp: 1000, maxHp: 1000 });
    const boss = makeUnit({ id: 11, kind: 'boss', hp: 4000, maxHp: 4000 });
    const minion = makeUnit({ id: 12, minionArchetype: 'melee', hp: 500, maxHp: 500 });

    const h = createHarness([hero, elite, boss, minion], sys.hooks);
    h.setTick(100);

    // Normal melee minion at 100% HP: does NOT trigger
    h.ctx.applyDamage({ sourceId: hero.id, targetId: minion.id, amount: 100, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(minion.hp).toBe(400);

    // Elite at 100% -> hit for 100 -> 900 (>70%) -> +15% = 15 bonus (unique even with 2x night_stiletto)
    h.ctx.applyDamage({ sourceId: hero.id, targetId: elite.id, amount: 100, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(elite.hp).toBeCloseTo(900 - 100 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 5);
    expect(h.damageLog[h.damageLog.length - 1]?.sourceKind).toBe('other');

    // During 6s CD (t = 100 + 359): hitting full-HP boss must NOT trigger
    h.setTick(100 + AMBUSH_EDGE_COOLDOWN_TICKS - 1);
    h.ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 100, damageType: 'magic', sourceKind: 'skill' });
    expect(boss.hp).toBe(3900);

    // At exact CD expiry (t = 100 + 360): triggers on boss
    h.setTick(100 + AMBUSH_EDGE_COOLDOWN_TICKS);
    h.ctx.applyDamage({ sourceId: hero.id, targetId: boss.id, amount: 100, damageType: 'magic', sourceKind: 'skill' });
    expect(boss.hp).toBeCloseTo(3800 - 100 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 5);

    // After match reset, cooldown is cleared immediately even at earlier tick
    sys.hooks.onMatchReset?.();
    h.setTick(10);
    // Boundary: target starting at exact 70% HP (700/1000) takes 100 dmg -> pre-hit 70% must NOT trigger
    elite.hp = 700;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: elite.id, amount: 100, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(elite.hp).toBe(600);

    // Heavy opening burst on 75% HP elite that drops it to 45% HP (300 dmg) STILL triggers ambush_edge!
    elite.hp = 750;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: elite.id, amount: 300, damageType: 'magic', sourceKind: 'skill' });
    expect(elite.hp).toBeCloseTo(750 - 300 - 300 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 5);
  });
});

describe('4. shatter_resist — 破界星棱 (void_prism)', () => {
  it('shreds 15% MR for 3s on skill hits only, refreshes in-place without stacking, ignores basic attacks & 0 MR targets', () => {
    const sys = createHeroSystem();
    const hero = makeHero({ id: 1, heroId: 'starspark', items: ['void_prism', 'void_prism'] });
    const ally2 = makeHero({ id: 2, heroId: 'lanternkeeper', items: ['void_prism'] });
    const enemy = makeUnit({ id: 10, hp: 1000, maxHp: 1000, magicResist: 40 });
    const zeroMrEnemy = makeUnit({ id: 11, hp: 1000, maxHp: 1000, magicResist: 0 });

    const h = createHarness([hero, ally2, enemy, zeroMrEnemy], sys.hooks);
    h.setTick(50);

    // Basic attack does NOT shred MR
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(enemy.statuses.filter((s) => s.kind === 'mr_shred')).toHaveLength(0);

    // Skill hit shreds 15% of 40 = 6 MR for 180 ticks
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'magic', sourceKind: 'skill' });
    let shreds = enemy.statuses.filter((s) => s.kind === 'mr_shred');
    expect(shreds).toHaveLength(1);
    expect(shreds[0]!.magnitude).toBeCloseTo(40 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(shreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);

    // Advance 60 ticks and hit again (even from second ally with void_prism): refreshes in-place, never stacks!
    h.advanceTicks(60);
    expect(shreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS - 60);
    h.ctx.applyDamage({ sourceId: ally2.id, targetId: enemy.id, amount: 40, damageType: 'magic', sourceKind: 'skill' });
    shreds = enemy.statuses.filter((s) => s.kind === 'mr_shred');
    expect(shreds).toHaveLength(1);
    expect(shreds[0]!.magnitude).toBeCloseTo(6, 5);
    expect(shreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);

    // Expires cleanly after 180 ticks
    h.advanceTicks(SHATTER_RESIST_DURATION_TICKS);
    expect(enemy.statuses.filter((s) => s.kind === 'mr_shred')).toHaveLength(0);

    // 0 MR target gets no useless 0-magnitude shred
    h.ctx.applyDamage({ sourceId: hero.id, targetId: zeroMrEnemy.id, amount: 50, damageType: 'magic', sourceKind: 'skill' });
    expect(zeroMrEnemy.statuses.filter((s) => s.kind === 'mr_shred')).toHaveLength(0);
  });

  it('[SliceE] adopts untracked or stale same-source mr_shred in-place without downgrading stronger/longer status, sanitizes corrupted values, ignores expired entries, and preserves foreign mr_shred', () => {
    const state = createItemPassivesRuntimeState();
    const hero = makeHero({ id: 1, heroId: 'duskbell', items: ['void_prism'] });
    const enemy = makeUnit({ id: 10, minionArchetype: 'elite', hp: 5000, maxHp: 5000, magicResist: 60 });
    const enemyForeignOnly = makeUnit({
      id: 11,
      minionArchetype: 'elite',
      hp: 5000,
      maxHp: 5000,
      magicResist: 60,
    });

    // Pre-existing foreign mr_shred + untracked stronger/longer same-source mr_shred (e.g., Duskbell Q before buying void_prism)
    enemy.statuses.push(
      {
        id: 'foreign_shred',
        kind: 'mr_shred',
        sourceId: 99,
        remainingTicks: 150,
        magnitude: 6,
      },
      {
        id: 'pre_q_shred',
        kind: 'mr_shred',
        sourceId: hero.id,
        remainingTicks: 240,
        magnitude: 12,
      },
    );
    enemyForeignOnly.statuses.push({
      id: 'foreign_only_shred',
      kind: 'mr_shred',
      sourceId: 99,
      remainingTicks: 100,
      magnitude: 15,
    });

    const h = createHarness([hero, enemy, enemyForeignOnly]);
    h.setTick(50);

    // 1. Untracked same-source mr_shred: adopts in-place, registers ID in shatterResistStatusByTarget, NEVER downgrades 12->9 or 240->180
    onItemPassiveDamageDealt(h.ctx, hero, enemy, 80, 'skill', state, { armorPen: 0, magicPen: 0 });
    let ownShreds = enemy.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
    );
    expect(ownShreds).toHaveLength(1);
    expect(ownShreds[0]!.id).toBe('pre_q_shred');
    expect(ownShreds[0]!.magnitude).toBe(12);
    expect(ownShreds[0]!.remainingTicks).toBe(240);
    expect(state.shatterResistStatusByTarget.get(enemy.id)).toBe('pre_q_shred');

    // Foreign mr_shred must remain 100% untouched
    let foreignShreds = enemy.statuses.filter((s) => s.kind === 'mr_shred' && s.sourceId === 99);
    expect(foreignShreds).toHaveLength(1);
    expect(foreignShreds[0]!.id).toBe('foreign_shred');
    expect(foreignShreds[0]!.remainingTicks).toBe(150);
    expect(foreignShreds[0]!.magnitude).toBe(6);

    // 2. Subsequent hit once duration/magnitude is weaker refreshes the adopted ID in-place (works for dot too)
    ownShreds[0]!.remainingTicks = 50;
    ownShreds[0]!.magnitude = 4;
    onItemPassiveDamageDealt(h.ctx, hero, enemy, 40, 'dot', state, { armorPen: 0, magicPen: 0 });
    ownShreds = enemy.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
    );
    expect(ownShreds).toHaveLength(1);
    expect(ownShreds[0]!.id).toBe('pre_q_shred');
    expect(ownShreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);
    expect(ownShreds[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);

    // 3. Stale tracked ID in shatterResistStatusByTarget still falls back to adopting active same-source status
    state.shatterResistStatusByTarget.set(enemy.id, 'stale_expired_status_id');
    ownShreds[0]!.remainingTicks = 210;
    ownShreds[0]!.magnitude = 10;
    onItemPassiveDamageDealt(h.ctx, hero, enemy, 60, 'skill', state, { armorPen: 0, magicPen: 0 });
    ownShreds = enemy.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
    );
    expect(ownShreds).toHaveLength(1);
    expect(ownShreds[0]!.id).toBe('pre_q_shred');
    expect(ownShreds[0]!.remainingTicks).toBe(210);
    expect(ownShreds[0]!.magnitude).toBe(10);
    expect(state.shatterResistStatusByTarget.get(enemy.id)).toBe('pre_q_shred');

    // 4. Corrupted +Infinity remainingTicks & NaN/negative magnitude are sanitized cleanly (both fallback & tracked paths)
    state.shatterResistStatusByTarget.delete(enemy.id);
    ownShreds[0]!.remainingTicks = Number.POSITIVE_INFINITY;
    ownShreds[0]!.magnitude = Number.NaN;
    onItemPassiveDamageDealt(h.ctx, hero, enemy, 60, 'skill', state, { armorPen: 0, magicPen: 0 });
    expect(ownShreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);
    expect(ownShreds[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(state.shatterResistStatusByTarget.get(enemy.id)).toBe('pre_q_shred');

    ownShreds[0]!.remainingTicks = Number.POSITIVE_INFINITY;
    ownShreds[0]!.magnitude = -5;
    onItemPassiveDamageDealt(h.ctx, hero, enemy, 60, 'skill', state, { armorPen: 0, magicPen: 0 });
    expect(ownShreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);
    expect(ownShreds[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);

    // 5. Expired same-source mr_shred (remainingTicks: 0) is ignored so void_prism creates a fresh active debuff
    state.shatterResistStatusByTarget.delete(enemy.id);
    ownShreds[0]!.remainingTicks = 0;
    onItemPassiveDamageDealt(h.ctx, hero, enemy, 60, 'skill', state, { armorPen: 0, magicPen: 0 });
    const activeOwnAfterExpiry = enemy.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
    );
    expect(activeOwnAfterExpiry).toHaveLength(1);
    expect(activeOwnAfterExpiry[0]!.id).not.toBe('pre_q_shred');
    expect(activeOwnAfterExpiry[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);
    expect(activeOwnAfterExpiry[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(state.shatterResistStatusByTarget.get(enemy.id)).toBe(activeOwnAfterExpiry[0]!.id);

    // Foreign mr_shred on enemy remained untouched across all operations
    foreignShreds = enemy.statuses.filter((s) => s.kind === 'mr_shred' && s.sourceId === 99);
    expect(foreignShreds).toHaveLength(1);
    expect(foreignShreds[0]!.remainingTicks).toBe(150);
    expect(foreignShreds[0]!.magnitude).toBe(6);

    // 6. Foreign-only mr_shred (no same-source entry) is never adopted or modified
    onItemPassiveDamageDealt(h.ctx, hero, enemyForeignOnly, 60, 'skill', state, {
      armorPen: 0,
      magicPen: 0,
    });
    const foreignOnly = enemyForeignOnly.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === 99,
    );
    const ownOnForeignOnly = enemyForeignOnly.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === hero.id && s.remainingTicks > 0,
    );
    expect(foreignOnly).toHaveLength(1);
    expect(foreignOnly[0]!.id).toBe('foreign_only_shred');
    expect(foreignOnly[0]!.remainingTicks).toBe(100);
    expect(foreignOnly[0]!.magnitude).toBe(15);
    expect(ownOnForeignOnly).toHaveLength(1);
    expect(ownOnForeignOnly[0]!.id).not.toBe('foreign_only_shred');
    expect(ownOnForeignOnly[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);
    expect(ownOnForeignOnly[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(state.shatterResistStatusByTarget.get(enemyForeignOnly.id)).toBe(ownOnForeignOnly[0]!.id);
  });

  it('[Audit P1-1] void_prism weaker 15% shred never extends stronger MR shred duration and transfers ownership symmetrically across dual-void_prism allies', () => {
    const state = createItemPassivesRuntimeState();
    const starspark = makeHero({ id: 4, heroId: 'starspark', items: ['void_prism'] });
    const wayweaver = makeHero({ id: 3, heroId: 'wayweaver', items: ['void_prism'] });
    const boss = makeUnit({ id: 10, kind: 'boss', hp: 10000, maxHp: 10000, magicResist: 100 });
    const h = createHarness([starspark, wayweaver, boss]);

    // 1) Stronger hero-kit MR shred (25%, 270 ticks) adopted by void_prism, then decayed to 40 ticks:
    //    subsequent void_prism 15% hit MUST NOT extend remainingTicks from 40 back to 180!
    boss.statuses.push({
      id: 'ww_r_shred',
      kind: 'mr_shred',
      sourceId: wayweaver.id,
      remainingTicks: 40,
      magnitude: 25,
    });
    onItemPassiveDamageDealt(h.ctx, wayweaver, boss, 60, 'dot', state, { armorPen: 0, magicPen: 0 });
    let shreds = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(shreds).toHaveLength(1);
    expect(shreds[0]!.magnitude).toBe(25);
    expect(shreds[0]!.remainingTicks).toBe(40);

    // 2) Reverse-order dual-void_prism symmetry: Starspark hits first (src=4, mag=15), then Wayweaver (also wearing void_prism) hits with R:
    //    shatter_resist transfers shared status ownership to Wayweaver (src=3) so Wayweaver's subsequent same-source R shred upgrades it in-place (1 status, 25%) instead of stacking 15+25=40%!
    boss.statuses.length = 0;
    state.shatterResistStatusByTarget.delete(boss.id);
    onItemPassiveDamageDealt(h.ctx, starspark, boss, 60, 'skill', state, { armorPen: 0, magicPen: 0 });
    shreds = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(shreds).toHaveLength(1);
    expect(shreds[0]!.sourceId).toBe(starspark.id);
    expect(shreds[0]!.magnitude).toBeCloseTo(15, 5);

    onItemPassiveDamageDealt(h.ctx, wayweaver, boss, 120, 'skill', state, { armorPen: 0, magicPen: 0 });
    shreds = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(shreds).toHaveLength(1);
    expect(shreds[0]!.sourceId).toBe(wayweaver.id);
    expect(shreds[0]!.magnitude).toBeCloseTo(15, 5);
  });

  it('[SliceE SimWorld] Duskbell Q before buying void_prism -> mid-window buy void_prism -> basic attack passive wave & E on same elite keep single same-source mr_shred (strict 1x 15% shred damage) while preserving foreign mr_shred', () => {
    const heroSystem = createHeroSystem();
    let duskId: EntityId | null = null;
    let eliteId: EntityId | null = null;
    let prepared = false;
    let allowBasicAttack = false;
    const duskPos: Vec2 = { x: 600, y: 1200 };
    const elitePos: Vec2 = { x: 600, y: 1120 };
    const FOREIGN_SOURCE_ID = 999;
    const FOREIGN_SHRED_MAG = 5;
    const FOREIGN_SHRED_INIT_TICKS = 360;

    const world = new SimWorld({
      seed: 20261203,
      mode: 'm0_single_lane',
      heroIds: ['duskbell'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer) {
            duskId = hero.id;
            if (!prepared && ctx.world.phase === 'wave') {
              const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
              if (enemy) {
                prepared = true;
                eliteId = enemy.id;
                let xpNeeded = 0;
                for (let lv = hero.level ?? 1; lv < 12; lv += 1) {
                  xpNeeded += getXpToNextLevel(lv);
                }
                heroSystem.grantXp(hero, xpNeeded, ctx);
                hero.items = []; // Explicitly NO void_prism when Q is cast!
                hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
                ctx.addGold(5000, 'test_void_prism_budget');

                const liveElite = ctx.getUnit(enemy.id)!;
                liveElite.minionArchetype = 'elite';
                liveElite.eliteAffix = 'fortified';
                liveElite.maxHp = 8000;
                liveElite.hp = 8000;
                liveElite.armor = 0;
                liveElite.magicResist = 60;
                liveElite.moveSpeed = 0;
                liveElite.attackDamage = 0;
                liveElite.statuses = [
                  {
                    id: 'foreign_ally_shred',
                    kind: 'mr_shred',
                    sourceId: FOREIGN_SOURCE_ID,
                    remainingTicks: FOREIGN_SHRED_INIT_TICKS,
                    magnitude: FOREIGN_SHRED_MAG,
                  },
                ];
                liveElite.shield = 0;
              }
            }

            if (prepared && eliteId !== null) {
              hero.pos = { ...duskPos };
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;
              hero.attackCooldownTicks = allowBasicAttack ? 0 : 60;
              const liveElite = ctx.getUnit(eliteId);
              if (liveElite && liveElite.alive) {
                liveElite.pos = { ...elitePos };
                liveElite.hp = liveElite.maxHp;
              }
              // Keep other wave minions far away so only the controlled elite participates
              for (const u of ctx.world.units) {
                if (u.alive && u.team === 'enemy' && u.id !== eliteId) {
                  const other = ctx.getUnit(u.id);
                  if (other) {
                    other.pos = { x: 200, y: 200 };
                    other.attackDamage = 0;
                  }
                }
              }
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 600 && !prepared; i += 1) {
      world.step();
    }
    expect(prepared).toBe(true);
    expect(duskId).not.toBeNull();
    expect(eliteId).not.toBeNull();

    // Step 1: Cast Q BEFORE owning void_prism -> applies 4s same-source Q mr_shred (9) + 1 chime stack
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: duskId!,
      slot: 'Q',
      targetPos: elitePos,
    });
    world.step();

    const eliteAfterQ = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShredsAfterQ = eliteAfterQ.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    );
    expect(ownShredsAfterQ).toHaveLength(1);
    const qShredId = ownShredsAfterQ[0]!.id;
    const expectedSingleShred = Math.round(60 * DUSKBELL_Q_MR_SHRED_RATIO); // 9
    expect(ownShredsAfterQ[0]!.magnitude).toBe(expectedSingleShred);
    expect(ownShredsAfterQ[0]!.remainingTicks).toBe(DUSKBELL_Q_MR_SHRED_TICKS);
    expect(heroSystem.getDuskbellSnapshot(duskId!)?.chimeStacks).toBe(1);

    // Step 2: Advance 29 ticks inside the 4s window, then buy void_prism via real buy_item command
    for (let t = 0; t < 29; t += 1) {
      world.step();
    }
    world.enqueueCommand({ type: 'buy_item', heroId: duskId!, itemId: 'void_prism' });
    world.step();

    const duskAfterBuy = world.getWorldView().units.find((u) => u.id === duskId)!;
    expect(duskAfterBuy.items).toContain('void_prism');
    const eliteAfterBuy = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShredBeforeBasic = eliteAfterBuy.statuses.find(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    )!;
    expect(ownShredBeforeBasic.id).toBe(qShredId);
    expect(ownShredBeforeBasic.remainingTicks).toBeGreaterThan(SHATTER_RESIST_DURATION_TICKS);

    // Step 3: Land basic attack inside 4s window -> triggers passive chime shockwave (magic, skill) -> triggers void_prism!
    // Must adopt existing Q mr_shred in-place (still 1 same-source mr_shred, NO downgrade from >180 ticks to 180).
    allowBasicAttack = true;
    world.enqueueCommand({ type: 'basic_attack', heroId: duskId!, targetId: eliteId! });
    const basicEvents = world.step();
    allowBasicAttack = false;

    type DamageSimEvent = Extract<SimEvent, { type: 'damage' }>;
    const basicPhys = basicEvents.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' &&
        ev.sourceId === duskId &&
        ev.targetId === eliteId &&
        ev.damageType === 'physical',
    );
    const chimeWaveMagic = basicEvents.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' &&
        ev.sourceId === duskId &&
        ev.targetId === eliteId &&
        ev.damageType === 'magic',
    );
    expect(basicPhys).toHaveLength(1);
    expect(chimeWaveMagic).toHaveLength(1);

    const duskAtBasic = world.getWorldView().units.find((u) => u.id === duskId)!;
    const waveRaw =
      DUSKBELL_PASSIVE_BASE +
      DUSKBELL_PASSIVE_LEVEL_DAMAGE * 12 +
      duskAtBasic.maxHp * DUSKBELL_PASSIVE_HP_RATIO +
      duskAtBasic.abilityPower * DUSKBELL_PASSIVE_AP_RATIO;
    const singleEffMr = Math.max(
      0,
      60 - expectedSingleShred - FOREIGN_SHRED_MAG - (duskAtBasic.magicPen ?? 0),
    );
    const expectedWaveDmg = waveRaw * (100 / (100 + singleEffMr));
    expect(chimeWaveMagic[0]!.amount).toBeCloseTo(expectedWaveDmg, 2);

    const eliteAfterBasic = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShredsAfterBasic = eliteAfterBasic.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    );
    expect(ownShredsAfterBasic).toHaveLength(1);
    expect(ownShredsAfterBasic[0]!.id).toBe(qShredId);
    expect(ownShredsAfterBasic[0]!.magnitude).toBe(expectedSingleShred);
    // Remaining Q duration (~209 ticks) must NOT be downgraded to void_prism's 180 ticks
    expect(ownShredsAfterBasic[0]!.remainingTicks).toBeGreaterThan(SHATTER_RESIST_DURATION_TICKS);

    const foreignAfterBasic = eliteAfterBasic.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === FOREIGN_SOURCE_ID && s.remainingTicks > 0,
    );
    expect(foreignAfterBasic).toHaveLength(1);
    expect(foreignAfterBasic[0]!.magnitude).toBe(FOREIGN_SHRED_MAG);

    // Step 4: Advance 40 ticks so adopted shred drops below 180 ticks, then cast E on the same elite
    // -> damage must be strictly 1x 15% same-source shred (NOT 2x double-stacked 18 shred!),
    //    and E must refresh that SAME adopted status ID back up to SHATTER_RESIST_DURATION_TICKS (180).
    for (let t = 0; t < 40; t += 1) {
      world.step();
    }
    const duskBeforeE = world.getWorldView().units.find((u) => u.id === duskId)!;
    const eliteBeforeE = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShredBeforeE = eliteBeforeE.statuses.find(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    )!;
    expect(ownShredBeforeE.remainingTicks).toBeLessThan(SHATTER_RESIST_DURATION_TICKS);

    world.enqueueCommand({
      type: 'cast_skill',
      heroId: duskId!,
      slot: 'E',
      targetPos: elitePos,
    });
    const eEvents = world.step();
    const eMagic = eEvents.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' &&
        ev.sourceId === duskId &&
        ev.targetId === eliteId &&
        ev.damageType === 'magic',
    );
    expect(eMagic).toHaveLength(1);

    const eDef = getHeroDefinition('duskbell').skills.E;
    const eRaw =
      eDef.baseValues[1]! +
      duskBeforeE.abilityPower * (eDef.apRatio ?? 0) +
      duskBeforeE.maxHp * (eDef.hpRatio ?? 0);
    const singleShredEffMr = Math.max(
      0,
      60 - expectedSingleShred - FOREIGN_SHRED_MAG - (duskBeforeE.magicPen ?? 0),
    );
    const doubleShredEffMr = Math.max(
      0,
      60 - expectedSingleShred * 2 - FOREIGN_SHRED_MAG - (duskBeforeE.magicPen ?? 0),
    );
    const expectedSingleEDmg = eRaw * (100 / (100 + singleShredEffMr));
    const doubleShredEDmg = eRaw * (100 / (100 + doubleShredEffMr));
    expect(eMagic[0]!.amount).toBeCloseTo(expectedSingleEDmg, 2);
    expect(Math.abs(eMagic[0]!.amount - doubleShredEDmg)).toBeGreaterThan(2);

    const eliteAfterE = world.getWorldView().units.find((u) => u.id === eliteId)!;
    const ownShredsAfterE = eliteAfterE.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === duskId && s.remainingTicks > 0,
    );
    expect(ownShredsAfterE).toHaveLength(1);
    expect(ownShredsAfterE[0]!.id).toBe(qShredId);
    expect(ownShredsAfterE[0]!.magnitude).toBe(expectedSingleShred);
    expect(ownShredsAfterE[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS);

    const foreignAfterE = eliteAfterE.statuses.filter(
      (s) => s.kind === 'mr_shred' && s.sourceId === FOREIGN_SOURCE_ID && s.remainingTicks > 0,
    );
    expect(foreignAfterE).toHaveLength(1);
    expect(foreignAfterE[0]!.magnitude).toBe(FOREIGN_SHRED_MAG);
  });
});

describe('5. spellblade_verse — 编年星典 (chronicle_codex)', () => {
  it('primes on successful skill cast, deals 25 + 25% AP magic on next basic attack with 2s CD, unique non-stacking, clears on death & reset', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'starspark',
      abilityPower: 160,
      items: ['chronicle_codex', 'chronicle_codex'],
    });
    const enemy = makeUnit({ id: 10, pos: { x: 480, y: 400 }, hp: 2000, maxHp: 2000 });
    const h = createHarness([hero, enemy], sys.hooks);
    h.setTick(100);

    // Failed skill cast (OOM) must NOT prime spellblade
    hero.mana = 0;
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'Q', enemy.pos)).toBe(false);
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(enemy.hp).toBe(1950);

    // Successful Q cast primes spellblade; second cast W before attacking does NOT stack
    hero.mana = 500;
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'Q', enemy.pos)).toBe(true);
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'E', enemy.pos)).toBe(true);
    const hpBeforeAuto = enemy.hp;
    const expectedBonus = SPELLBLADE_VERSE_BASE_DAMAGE + hero.abilityPower * SPELLBLADE_VERSE_AP_RATIO; // 25 + 40 = 65
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpBeforeAuto - enemy.hp).toBeCloseTo(50 + expectedBonus, 5);
    const procReq = h.damageLog[h.damageLog.length - 1]!;
    expect(procReq.damageType).toBe('magic');
    expect(procReq.sourceKind).toBe('other');

    // Casting a skill during 2s CD (t = 100 + 60) must NOT prime
    h.setTick(100 + 60);
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'Q', enemy.pos)).toBe(true);
    const hpDuringCd = enemy.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpDuringCd - enemy.hp).toBeCloseTo(50, 5);

    // At CD expiry (t = 100 + 120): casting primes again, then death clears primed buff
    h.setTick(100 + SPELLBLADE_VERSE_COOLDOWN_TICKS);
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'Q', enemy.pos)).toBe(true);
    hero.alive = false;
    hero.hp = 0;
    sys.hooks.onHeroTick?.(h.ctx, hero);
    hero.alive = true;
    hero.hp = hero.maxHp;
    const hpAfterDeath = enemy.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpAfterDeath - enemy.hp).toBeCloseTo(50, 5);

    // Selling chronicle_codex while primed clears the primed buff
    hero.items = ['chronicle_codex'];
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    h.setTick(100 + SPELLBLADE_VERSE_COOLDOWN_TICKS * 2);
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'Q', enemy.pos)).toBe(true);
    expect(sys.hooks.onSellItem?.(h.ctx, hero, 0)).toBe(true);
    const hpAfterSell = enemy.hp;
    h.ctx.applyDamage({ sourceId: hero.id, targetId: enemy.id, amount: 50, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpAfterSell - enemy.hp).toBeCloseTo(50, 5);
  });
});

describe('6. ember_blessing — 烽火祝祷炉 (beacon_censer)', () => {
  it('amplifies heals & shields by +22%, grants non-stacking 3s +12% AS to aided allies/towers with zero recursion, stops on death', () => {
    const sys = createHeroSystem();
    const lk = makeHero({
      id: 1,
      heroId: 'lanternkeeper',
      pos: { x: 400, y: 400 },
      hp: 600,
      maxHp: 1000,
      abilityPower: 100,
      items: ['beacon_censer', 'beacon_censer'],
    });
    const ally = makeHero({
      id: 2,
      heroId: 'windplume',
      pos: { x: 450, y: 400 },
      hp: 500,
      maxHp: 1000,
      items: [],
    });
    const tower = makeUnit({
      id: 3,
      kind: 'tower',
      team: 'ally',
      pos: { x: 420, y: 420 },
      hp: 1200,
      maxHp: 1200,
      attackSpeed: 1.0,
      moveSpeed: 0,
    });

    const h = createHarness([lk, ally, tower], sys.hooks);

    // Direct wrapper check: heal +22% and shield +22%, non-stacking AS buff, live world getter
    const state = createItemPassivesRuntimeState();
    const wrapped = wrapContextWithItemPassives(h.ctx, lk, state);
    h.setTick(42);
    expect(wrapped.world.tick).toBe(42);

    wrapped.applyHeal(lk.id, ally.id, 100);
    expect(ally.hp).toBeCloseTo(500 + 100 * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS), 5);
    const allyAsAfterHeal = ally.statuses.filter((s) => s.kind === 'attack_speed_buff');
    expect(allyAsAfterHeal).toHaveLength(1);
    expect(allyAsAfterHeal[0]!.magnitude).toBeCloseTo(EMBER_BLESSING_ATTACK_SPEED_BUFF, 5);
    expect(allyAsAfterHeal[0]!.remainingTicks).toBe(EMBER_BLESSING_DURATION_TICKS);

    // Shielding same ally boosts shield +22% and refreshes AS in-place (still 1 AS buff, no recursion!)
    wrapped.applyStatus(ally.id, {
      kind: 'shield',
      sourceId: lk.id,
      remainingTicks: 180,
      magnitude: 200,
    });
    expect(ally.shield).toBeCloseTo(200 * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS), 5);
    expect(ally.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);

    // Through hooks.ts: Lanternkeeper W on allied tower boosts shield by half (+11%) and does NOT stack censer AS on tower
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, lk, 'W', tower.pos, tower.id)).toBe(true);
    // Lv6 Lanternkeeper W rank 2 base 146 + 0.44 * 100 AP = 190; tower * 1.18 * 1.11
    const expectedTowerShield =
      (146 + 0.44 * lk.abilityPower) *
      LANTERNKEEPER_W_TOWER_SHIELD_MULT *
      (1 + EMBER_BLESSING_TOWER_SHIELD_BONUS);
    expect(tower.shield).toBeCloseTo(expectedTowerShield, 4);
    expect(getEffectiveAttackSpeed(tower)).toBeCloseTo(
      1.0 * (1 + LANTERNKEEPER_W_TOWER_AS_BUFF),
      5,
    );

    // P0-4 regression: refreshing an active W shield on ally/tower still passes through ember_blessing (+22% / +11% & AS refresh!)
    ally.statuses = [];
    ally.shield = 0;
    lk.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, lk, 'W', ally.pos, ally.id)).toBe(true);
    const allyShieldFirst = (146 + 0.44 * lk.abilityPower) * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS);
    expect(ally.shield).toBeCloseTo(allyShieldFirst, 4);
    expect(ally.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);
    // Drop ally shield slightly and re-cast W while shield is still active -> must restore full +22% boosted value, NOT unboosted base, without stacking AS!
    const wShieldSt = ally.statuses.find((s) => s.kind === 'shield' && s.sourceId === lk.id)!;
    wShieldSt.magnitude = 100;
    recomputeUnitShield(ally);
    lk.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, lk, 'W', ally.pos, ally.id)).toBe(true);
    expect(ally.shield).toBeCloseTo(allyShieldFirst, 4);
    expect(ally.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);

    // Dead hero returns unwrapped ctx -> no +22% boost
    lk.alive = false;
    lk.hp = 0;
    const deadCtx = wrapContextWithItemPassives(h.ctx, lk, state);
    expect(deadCtx).toBe(h.ctx);

    // Synergy check: beacon_censer + bastion_aegis boosts lifeline shield +22% & grants 3s +12% AS with zero recursion
    const comboHero = makeHero({
      id: 4,
      heroId: 'ironwall',
      hp: 300,
      maxHp: 1000,
      items: ['beacon_censer', 'bastion_aegis'],
    });
    h.units.set(comboHero.id, comboHero);
    h.setTick(500);
    sys.hooks.onHeroTick?.(h.ctx, comboHero);
    comboHero.hp = comboHero.maxHp * 0.25;
    sys.hooks.onHeroTick?.(h.ctx, comboHero);
    const expectedComboShield =
      (LIFELINE_BASTION_SHIELD_BASE + comboHero.maxHp * LIFELINE_BASTION_SHIELD_HP_RATIO) *
      (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS);
    expect(comboHero.shield).toBeCloseTo(expectedComboShield, 4);
    expect(comboHero.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);
  });
});

describe('7. iron_thorns — 烽垣重铠 (fortress_cuirass)', () => {
  it('reflects 14 + 1.5% maxHp magic on melee hits with 15-tick ICD, slows attacker AS 15% for 2s & restores cleanly, ignores ranged/self & prevents dual-thorns loops', () => {
    const sys = createHeroSystem();
    const tank = makeHero({
      id: 1,
      heroId: 'ironwall',
      pos: { x: 400, y: 400 },
      hp: 1500,
      maxHp: 1500,
      items: ['fortress_cuirass', 'fortress_cuirass'],
    });
    const meleeEnemy = makeUnit({
      id: 10,
      minionArchetype: 'melee',
      pos: { x: 440, y: 400 },
      hp: 800,
      maxHp: 800,
      attackRange: 60,
      attackSpeed: 1.0,
    });
    const rangedEnemy = makeUnit({
      id: 11,
      minionArchetype: 'ranged',
      pos: { x: 450, y: 400 },
      hp: 800,
      maxHp: 800,
      attackRange: 215,
      attackSpeed: 1.0,
    });
    // Hypothetical opposing fortress_cuirass wearer in melee range to test zero ping-pong loop
    const mirrorThornsEnemy = makeHero({
      id: 12,
      team: 'enemy',
      heroId: 'starspark',
      pos: { x: 430, y: 400 },
      hp: 1000,
      maxHp: 1000,
      attackRange: 80,
      attackSpeed: 1.0,
      items: ['fortress_cuirass'],
    });

    const h = createHarness([tank, meleeEnemy, rangedEnemy, mirrorThornsEnemy], sys.hooks);
    h.setTick(200);
    // Sync initial canonical stats once so hero.maxHp is stable throughout the test
    sys.hooks.onHeroTick?.(h.ctx, tank);

    // Ranged hit does NOT trigger iron_thorns
    h.ctx.applyDamage({ sourceId: rangedEnemy.id, targetId: tank.id, amount: 40, damageType: 'physical' });
    expect(rangedEnemy.hp).toBe(800);
    expect(rangedEnemy.attackSpeed).toBe(1.0);

    // Self-damage does NOT trigger iron_thorns
    const tankHpAfterRanged = tank.hp;
    h.ctx.applyDamage({ sourceId: tank.id, targetId: tank.id, amount: 20, damageType: 'true' });
    expect(tank.hp).toBe(tankHpAfterRanged - 20);

    // Melee hit triggers reflect (18 + 0.02 * maxHp magic, once even with 2x cuirass) + -15% AS
    h.ctx.applyDamage({ sourceId: meleeEnemy.id, targetId: tank.id, amount: 50, damageType: 'physical' });
    const expectedReflect = IRON_THORNS_BASE_DAMAGE + tank.maxHp * IRON_THORNS_MAX_HP_RATIO;
    expect(meleeEnemy.hp).toBeCloseTo(800 - expectedReflect, 5);
    expect(meleeEnemy.attackSpeed).toBeCloseTo(1.0 * (1 - IRON_THORNS_AS_SLOW_RATIO), 5);

    // Within 15-tick ICD: no second reflect, no double AS slow
    h.setTick(200 + IRON_THORNS_COOLDOWN_TICKS - 1);
    h.ctx.applyDamage({ sourceId: meleeEnemy.id, targetId: tank.id, amount: 50, damageType: 'physical' });
    expect(meleeEnemy.hp).toBeCloseTo(800 - expectedReflect, 5);
    expect(meleeEnemy.attackSpeed).toBeCloseTo(0.85, 5);

    // After 15-tick ICD: reflects again, AS slow refreshes without stacking below 0.85
    h.setTick(200 + IRON_THORNS_COOLDOWN_TICKS);
    h.ctx.applyDamage({ sourceId: meleeEnemy.id, targetId: tank.id, amount: 50, damageType: 'physical' });
    expect(meleeEnemy.hp).toBeCloseTo(800 - expectedReflect * 2, 5);
    expect(meleeEnemy.attackSpeed).toBeCloseTo(0.85, 5);

    // Even if tank dies, global AS slow expiry still restores meleeEnemy.attackSpeed after 120 ticks!
    tank.alive = false;
    tank.hp = 0;
    h.setTick(200 + IRON_THORNS_COOLDOWN_TICKS + IRON_THORNS_AS_SLOW_DURATION_TICKS);
    sys.hooks.onHeroTick?.(h.ctx, tank);
    expect(meleeEnemy.attackSpeed).toBeCloseTo(1.0, 5);

    // Dual fortress_cuirass wearers: single reflect, NO infinite ping-pong loop
    tank.alive = true;
    tank.hp = tank.maxHp;
    const mirrorHpBefore = mirrorThornsEnemy.hp;
    const tankHpBefore = tank.hp;
    h.ctx.applyDamage({ sourceId: mirrorThornsEnemy.id, targetId: tank.id, amount: 40, damageType: 'physical' });
    expect(mirrorHpBefore - mirrorThornsEnemy.hp).toBeCloseTo(expectedReflect, 5);
    expect(tankHpBefore - tank.hp).toBeCloseTo(40, 5);
  });

  it('[Audit-3] ignores magic/true AoE, burn DoT, scorch, and bomber explosions from melee-range bosses/bombers while reflecting physical melee hits', () => {
    const sys = createHeroSystem();
    const tank = makeHero({
      id: 1,
      heroId: 'ironwall',
      pos: { x: 400, y: 400 },
      hp: 2500,
      maxHp: 2500,
      items: ['fortress_cuirass'],
    });
    const cinderhusk = makeUnit({
      id: 10,
      kind: 'boss',
      pos: { x: 520, y: 400 }, // 120px <= melee contact distance for radius 36 + range 110
      radius: 36,
      hp: 6000,
      maxHp: 6000,
      attackRange: 110,
      attackSpeed: 1.0,
    });
    const bomber = makeUnit({
      id: 11,
      minionArchetype: 'bomber',
      pos: { x: 460, y: 400 },
      hp: 500,
      maxHp: 500,
      attackRange: 58,
      attackSpeed: 1.0,
    });

    const h = createHarness([tank, cinderhusk, bomber], sys.hooks);
    h.setTick(300);
    sys.hooks.onHeroTick?.(h.ctx, tank);

    // Boss magic ash nova, burn DoT, scorch zone, and bomber magic blast MUST NOT trigger iron_thorns
    h.ctx.applyDamage({ sourceId: cinderhusk.id, targetId: tank.id, amount: 260, damageType: 'magic', sourceKind: 'skill' });
    h.setTick(330);
    h.ctx.applyDamage({ sourceId: cinderhusk.id, targetId: tank.id, amount: 22.5, damageType: 'magic', sourceKind: 'dot' });
    h.setTick(345);
    h.ctx.applyDamage({ sourceId: cinderhusk.id, targetId: tank.id, amount: 40, damageType: 'magic', sourceKind: 'dot' });
    h.ctx.applyDamage({ sourceId: cinderhusk.id, targetId: tank.id, amount: 30, damageType: 'true', sourceKind: 'skill' });
    h.ctx.applyDamage({ sourceId: bomber.id, targetId: tank.id, amount: 165, damageType: 'magic', sourceKind: 'other' });
    expect(cinderhusk.hp).toBe(6000);
    expect(cinderhusk.attackSpeed).toBe(1.0);
    expect(bomber.hp).toBe(500);
    expect(bomber.attackSpeed).toBe(1.0);

    // Physical melee basic attack from Cinderhusk DOES reflect and slow attackSpeed by 15%
    h.setTick(360);
    h.ctx.applyDamage({ sourceId: cinderhusk.id, targetId: tank.id, amount: 80, damageType: 'physical', sourceKind: 'basic_attack' });
    const expectedReflect = IRON_THORNS_BASE_DAMAGE + tank.maxHp * IRON_THORNS_MAX_HP_RATIO;
    expect(cinderhusk.hp).toBeCloseTo(6000 - expectedReflect, 5);
    expect(cinderhusk.attackSpeed).toBeCloseTo(1.0 * (1 - IRON_THORNS_AS_SLOW_RATIO), 5);
  });
});

describe('8. lifeline_bastion — 星磐卫盾 (bastion_aegis)', () => {
  it('triggers shield <35% HP on both damage taken and tick, respects 35s CD, does not overwrite other shields or stack, ignores death, resets on match reset', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'starspark',
      hp: 400,
      maxHp: 1000,
      items: ['bastion_aegis', 'bastion_aegis'],
    });
    const enemy = makeUnit({ id: 10, hp: 500, maxHp: 500 });
    const h = createHarness([hero, enemy], sys.hooks);
    h.setTick(100);
    // Sync canonical stats first so maxHp is authoritative
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const exactThresholdHp = hero.maxHp * 0.35;
    hero.hp = exactThresholdHp + 50;

    // Exact 35% boundary (hp / maxHp === 0.35) does NOT trigger
    h.ctx.applyDamage({ sourceId: enemy.id, targetId: hero.id, amount: 50, damageType: 'true' });
    expect(hero.hp).toBeCloseTo(exactThresholdHp, 5);
    expect(hero.shield).toBe(0);

    // Pre-existing shield from another source must NOT be overwritten
    h.ctx.applyStatus(hero.id, {
      kind: 'shield',
      sourceId: 99,
      remainingTicks: 180,
      magnitude: 100,
    });
    // Drop HP strictly below 35% (bypassing shield via direct HP drop + tick dual-check!)
    hero.hp = exactThresholdHp - 10;
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const expectedShield =
      LIFELINE_BASTION_SHIELD_BASE + hero.maxHp * LIFELINE_BASTION_SHIELD_HP_RATIO;
    expect(hero.shield).toBeCloseTo(100 + expectedShield, 5);
    const lifelineStatus = hero.statuses.find(
      (s) => s.kind === 'shield' && s.sourceId === hero.id,
    );
    expect(lifelineStatus?.remainingTicks).toBe(LIFELINE_BASTION_DURATION_TICKS);

    // During 35s CD: even if shield expires and hero takes more damage below 35%, must NOT re-trigger
    h.advanceTicks(LIFELINE_BASTION_DURATION_TICKS);
    expect(hero.shield).toBe(0);
    h.ctx.applyDamage({ sourceId: enemy.id, targetId: hero.id, amount: 20, damageType: 'true' });
    expect(hero.shield).toBe(0);

    // At exact 35s CD expiry (tick = 100 + 2100): triggers on damage taken
    h.setTick(100 + LIFELINE_BASTION_COOLDOWN_TICKS);
    h.ctx.applyDamage({ sourceId: enemy.id, targetId: hero.id, amount: 20, damageType: 'true' });
    expect(hero.shield).toBeCloseTo(expectedShield, 5);

    // Match reset clears 35s CD; fatal hit (hp -> 0) must NOT trigger shield on corpse
    sys.hooks.onMatchReset?.();
    hero.statuses = [];
    hero.shield = 0;
    hero.hp = 50;
    h.setTick(5);
    h.ctx.applyDamage({ sourceId: enemy.id, targetId: hero.id, amount: 100, damageType: 'true' });
    expect(hero.alive).toBe(false);
    expect(hero.shield).toBe(0);
  });
});

describe('9. unyielding_mend — 坚韧战袍 (warden_mantle)', () => {
  it('heals 6% maxHp on hostile CC with 8s CD, ignores ally/self CC & duplicate CC ticks, unique non-stacking, stops on death & resets cleanly', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'ironwall',
      hp: 500,
      maxHp: 1000,
      items: ['warden_mantle', 'warden_mantle'],
    });
    const ally = makeHero({ id: 2, heroId: 'lanternkeeper' });
    const enemy = makeUnit({ id: 10, hp: 500, maxHp: 500 });
    const h = createHarness([hero, ally, enemy], sys.hooks);
    h.setTick(100);
    // Sync initial stats once, then set injured HP cleanly
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const startHp = 500;
    hero.hp = startHp;
    const expectedHeal = hero.maxHp * UNYIELDING_MEND_HEAL_HP_RATIO;

    // Non-CC and self/ally statuses do NOT trigger
    h.ctx.applyStatus(hero.id, { kind: 'burn', sourceId: enemy.id, remainingTicks: 60, magnitude: 10 });
    h.ctx.applyStatus(hero.id, { kind: 'slow', sourceId: ally.id, remainingTicks: 60, magnitude: 0.2 });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBe(startHp);

    // Hostile stun triggers 6% maxHp heal once even with 2x warden_mantle
    h.ctx.applyStatus(hero.id, { kind: 'stun', sourceId: enemy.id, remainingTicks: 600, magnitude: 1 });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(startHp + expectedHeal, 5);

    // Same long CC still active after 8s CD does NOT re-trigger
    h.setTick(100 + UNYIELDING_MEND_COOLDOWN_TICKS);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(startHp + expectedHeal, 5);

    // Fresh hostile root after 8s CD triggers again (+6% maxHp)
    h.ctx.applyStatus(hero.id, { kind: 'root', sourceId: enemy.id, remainingTicks: 60, magnitude: 1 });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(startHp + expectedHeal * 2, 5);

    // Fresh hostile slow during CD (t + 60) does NOT trigger
    h.setTick(100 + UNYIELDING_MEND_COOLDOWN_TICKS + 60);
    h.ctx.applyStatus(hero.id, { kind: 'slow', sourceId: enemy.id, remainingTicks: 60, magnitude: 0.3 });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(startHp + expectedHeal * 2, 5);

    // Match reset clears CD and seen IDs; dead hero does NOT heal
    sys.hooks.onMatchReset?.();
    hero.alive = false;
    hero.hp = 0;
    h.setTick(5);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBe(0);
  });
});

describe('10. cinder_aura — 余烬暖心甲 (ember_heart)', () => {
  it('deals 10 + 1% maxHp magic DoT every 60 ticks to nearby hostiles only, unique non-stacking, stops on death, resets cleanly', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'ironwall',
      pos: { x: 400, y: 400 },
      hp: 2000,
      maxHp: 2000,
      items: ['ember_heart', 'ember_heart'],
    });
    const nearEnemy = makeUnit({ id: 10, pos: { x: 400 + CINDER_AURA_RADIUS - 10, y: 400 }, hp: 1000, maxHp: 1000 });
    const farEnemy = makeUnit({ id: 11, pos: { x: 400 + CINDER_AURA_RADIUS + 30, y: 400 }, hp: 1000, maxHp: 1000 });
    const nearAlly = makeHero({ id: 2, pos: { x: 420, y: 400 }, hp: 1000, maxHp: 1000 });

    const h = createHarness([hero, nearEnemy, farEnemy, nearAlly], sys.hooks);

    // Tick 1: syncs canonical Ironwall Lv6 + 2x ember_heart maxHp and fires first pulse immediately (once!)
    h.setTick(1);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const expectedPulse = CINDER_AURA_BASE_DPS + hero.maxHp * CINDER_AURA_MAX_HP_RATIO;
    expect(nearEnemy.hp).toBeCloseTo(1000 - expectedPulse, 5);
    expect(farEnemy.hp).toBe(1000);
    expect(nearAlly.hp).toBe(1000);
    expect(h.damageLog[0]?.damageType).toBe('magic');
    expect(h.damageLog[0]?.sourceKind).toBe('dot');
    expect(h.damageLog[0]?.originPos).toEqual(hero.pos);

    // Ticks 2..60: zero additional pulses
    for (let t = 2; t <= CINDER_AURA_INTERVAL_TICKS; t += 1) {
      h.setTick(t);
      sys.hooks.onHeroTick?.(h.ctx, hero);
    }
    expect(nearEnemy.hp).toBeCloseTo(1000 - expectedPulse, 5);

    // Tick 61: second pulse fires
    h.setTick(CINDER_AURA_INTERVAL_TICKS + 1);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(nearEnemy.hp).toBeCloseTo(1000 - expectedPulse * 2, 5);

    // Dead hero stops pulsing immediately
    hero.alive = false;
    hero.hp = 0;
    h.setTick(CINDER_AURA_INTERVAL_TICKS * 3);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(nearEnemy.hp).toBeCloseTo(1000 - expectedPulse * 2, 5);

    // onMatchReset resets next pulse tick
    sys.hooks.onMatchReset?.();
    hero.alive = true;
    hero.hp = hero.maxHp;
    h.setTick(1);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(nearEnemy.hp).toBeCloseTo(1000 - expectedPulse * 3, 5);
  });
});

describe('11. rally_aura — 烽火传令号 (beacon_horn)', () => {
  it('grants +20 effective MS to nearby allies and +12% AS to towers within 260px, refreshes in-place without stacking across duplicates/wearers, expires on death', () => {
    const sys = createHeroSystem();
    const hornHero1 = makeHero({
      id: 1,
      heroId: 'lanternkeeper',
      pos: { x: 400, y: 400 },
      moveSpeed: 300,
      items: ['beacon_horn', 'beacon_horn'],
    });
    const hornHero2 = makeHero({
      id: 2,
      heroId: 'ironwall',
      pos: { x: 440, y: 400 },
      moveSpeed: 240,
      items: ['beacon_horn'],
    });
    const allyMinion = makeUnit({
      id: 3,
      kind: 'minion',
      team: 'ally',
      pos: { x: 500, y: 400 },
      moveSpeed: 84,
    });
    const nearTower = makeUnit({
      id: 4,
      kind: 'tower',
      team: 'ally',
      pos: { x: 400 + RALLY_AURA_TOWER_RADIUS - 10, y: 400 },
      attackSpeed: 1.0,
      moveSpeed: 0,
    });
    const farTower = makeUnit({
      id: 5,
      kind: 'tower',
      team: 'ally',
      pos: { x: 440 + RALLY_AURA_TOWER_RADIUS + 40, y: 400 },
      attackSpeed: 1.0,
      moveSpeed: 0,
    });
    const enemy = makeUnit({ id: 10, pos: { x: 420, y: 400 }, moveSpeed: 100 });

    const h = createHarness([hornHero1, hornHero2, allyMinion, nearTower, farTower, enemy], sys.hooks);

    // Solo hornHero1 tick first: bearer does NOT haste itself (P2-4), only nearby allies!
    h.setTick(1);
    sys.hooks.onHeroTick?.(h.ctx, hornHero1);
    expect(hornHero1.statuses.filter((s) => s.kind === 'haste')).toHaveLength(0);
    expect(hornHero2.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);

    // Tick both beacon_horn wearers repeatedly -> in-place refresh, ZERO stacking!
    for (let t = 2; t <= 5; t += 1) {
      h.setTick(t);
      sys.hooks.onHeroTick?.(h.ctx, hornHero1);
      sys.hooks.onHeroTick?.(h.ctx, hornHero2);
    }

    expect(allyMinion.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
    expect(getEffectiveMoveSpeed(allyMinion)).toBeCloseTo(
      allyMinion.moveSpeed + RALLY_AURA_ALLY_MOVE_SPEED_BONUS,
      4,
    );
    expect(hornHero2.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
    expect(getEffectiveMoveSpeed(hornHero2)).toBeCloseTo(
      hornHero2.moveSpeed + RALLY_AURA_ALLY_MOVE_SPEED_BONUS,
      4,
    );
    expect(nearTower.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);
    expect(getEffectiveAttackSpeed(nearTower)).toBeCloseTo(
      1.0 * (1 + RALLY_AURA_TOWER_ATTACK_SPEED_BUFF),
      5,
    );
    expect(farTower.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(0);
    expect(enemy.statuses.filter((s) => s.kind === 'haste')).toHaveLength(0);

    // Both wearers die -> statuses stop refreshing and expire cleanly after RALLY_AURA_STATUS_DURATION_TICKS
    hornHero1.alive = false;
    hornHero1.hp = 0;
    hornHero2.alive = false;
    hornHero2.hp = 0;
    h.advanceTicks(RALLY_AURA_STATUS_DURATION_TICKS + 1, () => {
      sys.hooks.onHeroTick?.(h.ctx, hornHero1);
      sys.hooks.onHeroTick?.(h.ctx, hornHero2);
    });
    expect(nearTower.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(0);
    expect(allyMinion.statuses.filter((s) => s.kind === 'haste')).toHaveLength(0);
  });
});

describe('Real SimWorld end-to-end item passive integration & determinism', () => {
  it('activates beacon_horn aura near outer tower and ember_heart burn in real SimWorld after buying items', () => {
    const heroSystem = createHeroSystem();
    let grantedBudget = false;
    const hooks: HeroModuleHooks = {
      ...heroSystem.hooks,
      onHeroTick(ctx: SimContext, hero: UnitState) {
        if (hero.isPlayer && !grantedBudget) {
          grantedBudget = true;
          ctx.addGold(5000, 'test_budget');
        }
        return heroSystem.hooks.onHeroTick?.(ctx, hero);
      },
    };

    const world = new SimWorld({
      seed: 20261129,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks,
    });
    world.step();

    const v0 = world.getWorldView();
    const heroId = v0.playerHeroId;
    const tower = v0.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;
    expect(tower).toBeDefined();
    expect(tower.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(0);

    // Buy beacon_horn + ember_heart through real SimCommand pipeline
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'beacon_horn' });
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'ember_heart' });
    world.step();

    const vBought = world.getWorldView();
    const heroBought = vBought.units.find((u) => u.id === heroId)!;
    expect(heroBought.items).toEqual(['beacon_horn', 'ember_heart']);

    // Move hero north toward outer tower until within 260px and verify rally_aura buffs the tower without stacking
    for (let i = 0; i < 120; i += 1) {
      const cur = world.getWorldView();
      const hUnit = cur.units.find((u) => u.id === heroId)!;
      const dx = tower.pos.x - hUnit.pos.x;
      const dy = tower.pos.y - hUnit.pos.y;
      if (Math.hypot(dx, dy) <= 100) {
        world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
      } else {
        world.enqueueCommand({ type: 'move', heroId, dir: { x: dx, y: dy } });
      }
      world.step();
    }

    const vNearTower = world.getWorldView();
    const buffedTower = vNearTower.units.find((u) => u.id === tower.id)!;
    const towerAsBuffs = buffedTower.statuses.filter((s) => s.kind === 'attack_speed_buff');
    expect(towerAsBuffs).toHaveLength(1);
    expect(towerAsBuffs[0]!.magnitude).toBeCloseTo(RALLY_AURA_TOWER_ATTACK_SPEED_BUFF, 5);

    // Start wave early and march hero into enemy wave to observe cinder_aura magic burn events from hero
    world.enqueueCommand({ type: 'start_wave_early' });
    let cinderMagicHits = 0;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      const view = world.getWorldView();
      const hUnit = view.units.find((u) => u.id === heroId)!;
      const enemy = view.units.find((u) => u.alive && u.team === 'enemy');
      if (enemy && hUnit.alive) {
        world.enqueueCommand({
          type: 'move',
          heroId,
          dir: { x: enemy.pos.x - hUnit.pos.x, y: enemy.pos.y - hUnit.pos.y },
        });
      }
      const events = world.step();
      for (const ev of events) {
        if (ev.type === 'damage' && ev.sourceId === heroId && ev.damageType === 'magic' && ev.amount > 0) {
          cinderMagicHits += 1;
        }
      }
      if (cinderMagicHits >= 2) {
        break;
      }
    }
    expect(cinderMagicHits).toBeGreaterThanOrEqual(2);
  });

  it('activates beacon_censer on Lanternkeeper W in real SimWorld and resets cleanly across matches with identical deterministic replay', () => {
    const sharedHeroSystem = createHeroSystem();

    const runScenario = (): {
      towerShield: number;
      towerAs: number;
      goldAfter: number;
      lkAp: number;
    } => {
      let granted = false;
      const hooks: HeroModuleHooks = {
        ...sharedHeroSystem.hooks,
        onHeroTick(ctx: SimContext, hero: UnitState) {
          if (hero.isPlayer && !granted) {
            granted = true;
            ctx.addGold(2000, 'test_budget');
          }
          return sharedHeroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      };
      const world = new SimWorld({
        seed: 778899,
        mode: 'm0_single_lane',
        heroIds: ['lanternkeeper'],
        hooks,
      });
      world.step();

      const v0 = world.getWorldView();
      const heroId = v0.playerHeroId;
      const tower = v0.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;

      world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'beacon_censer' });
      world.step();

      // Walk within W range (400px) of outer tower and cast W
      for (let i = 0; i < 60; i += 1) {
        const cur = world.getWorldView();
        const lk = cur.units.find((u) => u.id === heroId)!;
        const dx = tower.pos.x - lk.pos.x;
        const dy = tower.pos.y - lk.pos.y;
        world.enqueueCommand({ type: 'move', heroId, dir: { x: dx, y: dy } });
        world.step();
      }
      world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W', targetId: tower.id });
      world.step();

      const after = world.getWorldView();
      const shieldedTower = after.units.find((u) => u.id === tower.id)!;
      const lkAfter = after.units.find((u) => u.id === heroId)!;
      return {
        towerShield: shieldedTower.shield,
        towerAs: getEffectiveAttackSpeed(shieldedTower),
        goldAfter: after.economy.gold,
        lkAp: lkAfter.abilityPower,
      };
    };

    const run1 = runScenario();
    const run2 = runScenario();

    // Lv1 Lanternkeeper W (98 base + 0.44 * AP) -> tower * 1.18 * 1.11 (half censer shield bonus on towers, no 3rd AS stack on towers)
    expect(run1.towerShield).toBeCloseTo(
      (98 + 0.44 * run1.lkAp) *
        LANTERNKEEPER_W_TOWER_SHIELD_MULT *
        (1 + EMBER_BLESSING_TOWER_SHIELD_BONUS),
      4,
    );
    expect(run1.towerAs).toBeCloseTo(
      1.0 * (1 + LANTERNKEEPER_W_TOWER_AS_BUFF),
      5,
    );
    expect(run2).toEqual(run1);
  });

  it('triggers void_prism mr_shred and chronicle_codex spellblade in real SimWorld combat after buying items', () => {
    const heroSystem = createHeroSystem();
    let grantedBudget = false;
    const hooks: HeroModuleHooks = {
      ...heroSystem.hooks,
      onHeroTick(ctx: SimContext, hero: UnitState) {
        if (hero.isPlayer && !grantedBudget) {
          grantedBudget = true;
          ctx.addGold(5000, 'test_budget');
        }
        return heroSystem.hooks.onHeroTick?.(ctx, hero);
      },
    };

    const world = new SimWorld({
      seed: 314159,
      mode: 'standard_three_lane',
      heroIds: ['starspark'],
      hooks,
    });
    world.step();

    const v0 = world.getWorldView();
    const heroId = v0.playerHeroId;
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'void_prism' });
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'chronicle_codex' });
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    let sawMrShred = false;
    let sawSpellbladeMagicOnBasicWindow = false;
    let castSkillDone = false;

    for (let i = 0; i < 8 * SIM_TICK_RATE; i += 1) {
      const view = world.getWorldView();
      const hero = view.units.find((u) => u.id === heroId)!;
      const enemies = view.units.filter((u) => u.alive && u.team === 'enemy');
      const nearest = enemies.sort(
        (a, b) =>
          Math.hypot(a.pos.x - hero.pos.x, a.pos.y - hero.pos.y) -
          Math.hypot(b.pos.x - hero.pos.x, b.pos.y - hero.pos.y),
      )[0];

      if (nearest && hero.alive) {
        const distToEnemy = Math.hypot(nearest.pos.x - hero.pos.x, nearest.pos.y - hero.pos.y);
        if (distToEnemy > hero.attackRange * 0.85) {
          world.enqueueCommand({
            type: 'move',
            heroId,
            dir: { x: nearest.pos.x - hero.pos.x, y: nearest.pos.y - hero.pos.y },
          });
        } else {
          world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
          if (!castSkillDone && (hero.skillCooldownTicks?.Q ?? 0) === 0) {
            world.enqueueCommand({
              type: 'cast_skill',
              heroId,
              slot: 'Q',
              targetPos: nearest.pos,
            });
            castSkillDone = true;
          }
          world.enqueueCommand({ type: 'basic_attack', heroId, targetId: nearest.id });
        }
      }

      const events = world.step();
      const after = world.getWorldView();
      if (
        after.units.some(
          (u) =>
            u.alive &&
            u.team === 'enemy' &&
            u.statuses.some((s) => s.kind === 'mr_shred' && s.remainingTicks > 0),
        )
      ) {
        sawMrShred = true;
      }
      // Spellblade triggers a magic damage event in the same tick as a physical basic-attack hit from Starspark
      type DamageSimEvent = Extract<SimEvent, { type: 'damage' }>;
      const physHit = events.find(
        (ev): ev is DamageSimEvent =>
          ev.type === 'damage' && ev.sourceId === heroId && ev.damageType === 'physical',
      );
      const magicHit = events.find(
        (ev): ev is DamageSimEvent =>
          ev.type === 'damage' && ev.sourceId === heroId && ev.damageType === 'magic',
      );
      if (castSkillDone && physHit && magicHit && physHit.targetId === magicHit.targetId) {
        sawSpellbladeMagicOnBasicWindow = true;
      }
      if (sawMrShred && sawSpellbladeMagicOnBasicWindow) {
        break;
      }
    }

    expect(sawMrShred).toBe(true);
    expect(sawSpellbladeMagicOnBasicWindow).toBe(true);
  });
});

describe('04:34 Audit P0/P1 Regression Suite (passives + hooks + steady_march)', () => {
  it('[P0-1] iron_thorns AS slow expiry never inflates attackSpeed if attacker stats were recomputed mid-slow', () => {
    const sys = createHeroSystem();
    const tank = makeHero({ id: 1, heroId: 'ironwall', pos: { x: 400, y: 400 }, items: ['fortress_cuirass'] });
    const enemyHero = makeHero({
      id: 12,
      team: 'enemy',
      heroId: 'tidebreaker',
      pos: { x: 430, y: 400 },
      attackRange: 86,
      attackSpeed: 1.05,
    });
    const h = createHarness([tank, enemyHero], sys.hooks);
    h.setTick(100);
    sys.hooks.onHeroTick?.(h.ctx, tank);

    h.ctx.applyDamage({ sourceId: enemyHero.id, targetId: tank.id, amount: 40, damageType: 'physical' });
    expect(enemyHero.attackSpeed).toBeCloseTo(1.05 * (1 - IRON_THORNS_AS_SLOW_RATIO), 5);

    // Simulate syncHeroUnitStats recomputing attacker's attackSpeed back to 1.05 mid-slow
    enemyHero.attackSpeed = 1.05;
    h.setTick(100 + IRON_THORNS_AS_SLOW_DURATION_TICKS);
    sys.hooks.onHeroTick?.(h.ctx, tank);
    // Must stay 1.05, NEVER inflate to 1.2075!
    expect(enemyHero.attackSpeed).toBeCloseTo(1.05, 5);
  });

  it('[P0-2] steady_march reduces hostile slow status magnitude by 30% in live combat (idempotent across ticks)', () => {
    const sys = createHeroSystem();
    const tank = makeHero({ id: 1, heroId: 'ironwall', moveSpeed: 228, items: ['steadfast_treads'] });
    const enemy = makeUnit({ id: 10, hp: 500, maxHp: 500 });
    const h = createHarness([tank, enemy], sys.hooks);
    h.setTick(10);

    h.ctx.applyStatus(tank.id, {
      kind: 'slow',
      sourceId: enemy.id,
      remainingTicks: 120,
      magnitude: 0.3,
    });
    sys.hooks.onHeroTick?.(h.ctx, tank);
    sys.hooks.onHeroTick?.(h.ctx, tank); // Repeated ticks must NOT shrink twice!
    const slowSt = tank.statuses.find((s) => s.kind === 'slow')!;
    expect(slowSt.magnitude).toBeCloseTo(0.21, 5);
    expect(getEffectiveMoveSpeed(tank)).toBeCloseTo(tank.moveSpeed * (1 - 0.21), 3);
  });

  it('[P0-3] Windplume E primary basic attack claims ambush_edge (not penDelta), and shield-break at 50% HP never falsely triggers ambush_edge', () => {
    const sys = createHeroSystem();
    const wp = makeHero({
      id: 1,
      heroId: 'windplume',
      level: 9,
      attackDamage: 120,
      items: ['night_stiletto'],
    });
    const flyingBoss = makeUnit({
      id: 10,
      kind: 'boss',
      flying: true,
      armor: 40,
      hp: 4000,
      maxHp: 4000,
    });
    const shieldedHalfBoss = makeUnit({
      id: 11,
      kind: 'boss',
      hp: 500,
      maxHp: 1000,
    });
    const h = createHarness([wp, flyingBoss, shieldedHalfBoss], sys.hooks);
    h.setTick(100);
    // Activate Windplume E
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, wp, 'E')).toBe(true);
    h.ctx.applyDamage({
      sourceId: wp.id,
      targetId: flyingBoss.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    // The ambush_edge proc (damageType: 'true', sourceKind: 'other') must be 15% of primary 100 (= 15), NOT 15% of tiny penDelta!
    const ambushHit = h.damageLog.find(
      (req) =>
        req.targetId === flyingBoss.id &&
        req.damageType === 'true' &&
        req.sourceKind === 'other' &&
        Math.abs(req.amount - 100 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO) < 1e-4,
    );
    expect(ambushHit).toBeDefined();

    // Shield-break test: 50% HP boss (500/1000) with 400 shield breaks shield on 450 hit -> must NOT trigger ambush_edge!
    h.ctx.applyStatus(shieldedHalfBoss.id, {
      kind: 'shield',
      sourceId: shieldedHalfBoss.id,
      remainingTicks: 180,
      magnitude: 400,
    });
    h.setTick(100 + AMBUSH_EDGE_COOLDOWN_TICKS + 10);
    sys.hooks.onHeroTick?.(h.ctx, wp); // populates knownShieldAmounts
    const dmgBefore = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: wp.id,
      targetId: shieldedHalfBoss.id,
      amount: 450,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(shieldedHalfBoss.shield).toBe(0);
    expect(shieldedHalfBoss.hp).toBeCloseTo(450, 5);
    expect(h.damageLog.length).toBe(dmgBefore + 1); // ZERO ambush_edge bonus damage!
  });

  it('[P1-1 & P1-3] shatter_resist procs on dot skills (Starspark W / Lanternkeeper E) and unyielding_mend procs on >=12% maxHp heavy hits', () => {
    const sys = createHeroSystem();
    const mage = makeHero({ id: 1, heroId: 'starspark', items: ['void_prism'] });
    const tank = makeHero({ id: 2, heroId: 'ironwall', hp: 1000, maxHp: 1000, items: ['warden_mantle'] });
    const boss = makeUnit({ id: 10, kind: 'boss', hp: 3000, maxHp: 3000, magicResist: 40 });
    const h = createHarness([mage, tank, boss], sys.hooks);
    h.setTick(50);
    sys.hooks.onHeroTick?.(h.ctx, tank);
    const maxHp = tank.maxHp;

    // P1-1: dot damage from hero triggers void_prism mr_shred
    h.ctx.applyDamage({
      sourceId: mage.id,
      targetId: boss.id,
      amount: 40,
      damageType: 'magic',
      sourceKind: 'dot',
    });
    expect(boss.statuses.some((s) => s.kind === 'mr_shred' && s.remainingTicks === SHATTER_RESIST_DURATION_TICKS)).toBe(true);

    // P1-3: small chip hit (< 12% maxHp) does NOT trigger unyielding_mend
    tank.hp = maxHp;
    const chipDmg = maxHp * (UNYIELDING_MEND_HEAVY_HIT_HP_RATIO * 0.5);
    h.ctx.applyDamage({ sourceId: boss.id, targetId: tank.id, amount: chipDmg, damageType: 'true' });
    expect(tank.hp).toBeCloseTo(maxHp - chipDmg, 4);

    // Single heavy hit (>= 12% maxHp) immediately triggers 6% maxHp heal with 8s CD
    const heavyDmg = maxHp * (UNYIELDING_MEND_HEAVY_HIT_HP_RATIO + 0.03);
    const hpBeforeHeavy = tank.hp;
    h.ctx.applyDamage({ sourceId: boss.id, targetId: tank.id, amount: heavyDmg, damageType: 'true' });
    expect(tank.hp).toBeCloseTo(hpBeforeHeavy - heavyDmg + maxHp * UNYIELDING_MEND_HEAL_HP_RATIO, 4);
  });

  it('[DiffReviewer Blocking] Tidebreaker with breaker_greatsword finishing a marked siege minion still heals and refunds Q CD', () => {
    const sys = createHeroSystem();
    const tb = makeHero({
      id: 1,
      heroId: 'tidebreaker',
      hp: 600,
      maxHp: 1000,
      attackDamage: 100,
      skillCooldownTicks: { Q: 300, W: 0, E: 0, R: 0 },
      items: ['breaker_greatsword'],
    });
    // 110 HP siege minion: basic attack deals 100 (leaves 10 HP), then siege_breaker +20% (=20 true) finishes it off!
    const markedSiege = makeUnit({
      id: 10,
      minionArchetype: 'siege',
      hp: 110,
      maxHp: 600,
    });
    const h = createHarness([tb, markedSiege], sys.hooks);
    h.ctx.applyStatus(markedSiege.id, {
      kind: 'mark',
      sourceId: tb.id,
      remainingTicks: 180,
      magnitude: 1,
    });
    h.setTick(50);
    h.ctx.applyDamage({
      sourceId: tb.id,
      targetId: markedSiege.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(markedSiege.alive).toBe(false);
    // Tidebreaker MUST still receive「裂浪」mark heal (> 600) AND 0.6s (36-tick) Q CD reduction (300 -> 264)!
    expect(tb.hp).toBeGreaterThan(600);
    expect(tb.skillCooldownTicks!.Q).toBe(300 - TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS);
  });

  it('[Audit P1-5] steady_march reduces zone-refreshed slow in-place by 30% without breaking world.ts ID deduplication (1 slow ID, not 237)', () => {
    const heroSys = createHeroSystem();
    const seenSlowIds = new Set<string>();
    let speedInsideZone = 0;
    let baseSpeedOutside = 0;
    let zoneSpawned = false;

    const world = new SimWorld({
      seed: 9105,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !zoneSpawned && ctx.world.phase === 'wave') {
            zoneSpawned = true;
            hero.items = ['steadfast_treads'];
            heroSys.hooks.onHeroTick?.(ctx, hero);
            baseSpeedOutside = hero.moveSpeed;
            // Spawn a 3-second hostile Boss-style slow zone (0.35 slowMagnitude) centered on Ironwall
            ctx.spawnZone({
              team: 'enemy',
              sourceId: 9999,
              pos: { x: hero.pos.x, y: hero.pos.y },
              radius: 200,
              remainingTicks: 3 * SIM_TICK_RATE,
              totalTicks: 3 * SIM_TICK_RATE,
              color: 0x7c3aed,
              isDangerToPlayer: true,
              slowMagnitude: 0.35,
              label: '暮影织网测试',
            });
            return undefined;
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 4 * SIM_TICK_RATE; t += 1) {
      world.step();
      const v = world.getReadOnlyWorldView();
      const iw = v.units.find((u) => u.id === v.playerHeroId)!;
      for (const st of iw.statuses) {
        if (st.kind === 'slow' && st.sourceId === 9999) {
          seenSlowIds.add(st.id);
        }
      }
      if (zoneSpawned && t === Math.round(1.5 * SIM_TICK_RATE)) {
        speedInsideZone = getEffectiveMoveSpeed(iw);
      }
    }

    expect(zoneSpawned).toBe(true);
    // Deduplication preserved: exactly 1 slow status ID minted over 3 seconds (not ~180!)
    expect(seenSlowIds.size).toBe(1);
    // Exact 30% slow reduction: 0.35 * 0.7 = 0.245 -> effective speed = base * 0.755
    expect(speedInsideZone).toBeCloseTo(baseSpeedOutside * (1 - 0.35 * 0.7), 2);
    // After zone expires, compensating haste is cleaned up
    const iwEnd = world.getWorldView().units.find((u) => u.id === world.getWorldView().playerHeroId)!;
    expect(getEffectiveMoveSpeed(iwEnd)).toBeCloseTo(baseSpeedOutside, 2);
  });

  it('[Audit P0-1 & P1-3] post-hit true-damage amps (siege_breaker/ambush_edge/lantern mark) do not double-multiply beast_buff (1.18^2) in SimWorld, and triple_volley caps high-HP non-boss elites at 85', () => {
    const heroSys = createHeroSystem();
    let tested = false;
    let baseHitDealt = 0;
    let totalHpAndShieldDelta = 0;

    const world = new SimWorld({
      seed: 9106,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'lanternkeeper'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !tested && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            const lk = ctx.world.units.find((u) => u.alive && u.heroId === 'lanternkeeper');
            if (enemy && lk) {
              tested = true;
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.kind = 'boss';
              liveEnemy.maxHp = 10000;
              liveEnemy.hp = 10000;
              liveEnemy.armor = 0;
              liveEnemy.magicResist = 0;
              liveEnemy.statuses = [];
              // Trigger Lanternkeeper's REAL passive mark (+8%) via W shield on ally -> empowered AA on boss
              const liveLk = ctx.getUnit(lk.id)!;
              liveLk.pos = { x: hero.pos.x + 20, y: hero.pos.y };
              liveLk.mana = liveLk.maxMana;
              heroSys.hooks.onHeroSkillCast?.(ctx, liveLk, 'W', hero.pos, hero.id);
              ctx.applyDamage({
                sourceId: liveLk.id,
                targetId: liveEnemy.id,
                amount: 1,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: liveLk.pos.x, y: liveLk.pos.y },
              });
              // Restore boss to full 10000 HP + 500 shield while keeping Lanternkeeper's runtime mark active
              liveEnemy.hp = 10000;
              ctx.applyStatus(liveEnemy.id, {
                kind: 'shield',
                sourceId: liveEnemy.id,
                remainingTicks: 300,
                magnitude: 500,
              });
              // Give Windplume breaker_greatsword (+20%) + night_stiletto (+15%) + active beast_buff (1.18x)
              hero.items = ['breaker_greatsword', 'night_stiletto'];
              ctx.applyStatus(hero.id, {
                kind: 'beast_buff',
                sourceId: hero.id,
                remainingTicks: 300,
                magnitude: 0.18,
              });
              heroSys.hooks.onHeroTick?.(ctx, hero);

              const poolBefore = liveEnemy.hp + liveEnemy.shield;
              baseHitDealt = ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveEnemy.id,
                amount: 100,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              const poolAfter = liveEnemy.hp + liveEnemy.shield;
              totalHpAndShieldDelta = poolBefore - poolAfter;
            }
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !tested; t += 1) {
      world.step();
    }

    expect(tested).toBe(true);
    // Base hit includes ONE 1.18x beast_buff (= 118.0)
    expect(baseHitDealt).toBeCloseTo(118, 3);
    // Combined post-hit true-damage amps MUST be exact +43% (8% + 20% + 15%) of 118 = 50.74 -> total 168.74,
    // NOT 118 * 0.43 * 1.18 = 59.87 (-> 177.87 double-multiplied)!
    expect(totalHpAndShieldDelta).toBeCloseTo(118 * (1 + 0.08 + 0.2 + 0.15), 2);

    // P1-3: triple_volley 85 cap applies uniformly to high-HP non-boss late-wave elites (3800 HP * 4% = 152 -> capped 85)
    const sys = createHeroSystem();
    const adc = makeHero({ id: 1, heroId: 'starspark', items: ['gale_recurve'] });
    const lateElite = makeUnit({
      id: 20,
      kind: 'minion',
      minionArchetype: 'elite',
      hp: 3800,
      maxHp: 3800,
      armor: 0,
    });
    const h = createHarness([adc, lateElite], sys.hooks);
    h.ctx.applyDamage({ sourceId: adc.id, targetId: lateElite.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    h.ctx.applyDamage({ sourceId: adc.id, targetId: lateElite.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    const hpBefore3rd = lateElite.hp;
    h.ctx.applyDamage({ sourceId: adc.id, targetId: lateElite.id, amount: 10, damageType: 'physical', sourceKind: 'basic_attack' });
    expect(hpBefore3rd - lateElite.hp).toBeCloseTo(10 + TRIPLE_VOLLEY_BOSS_DAMAGE_CAP, 5);
  });

  it('[Audit2 P1-3 & P2-6] steady_march scales zone slows in-place with exact multiplicative haste/heavy-slow math, and ambush_edge accurately reconstructs pre-hit HP across shield breaks & multi-hero same-tick focus fire', () => {
    // 1) Audit2 P1-3: steady_march in S=0.50 slow zone + H=0.40 haste + beast_buff (+0.22) => exact (1 - 0.35) * (1 + 0.62) = 1.053
    //    AND heavy S=0.85 slow zone + H=0.40 haste => exact (1 - 0.595) * 1.40 = 0.567 (no MAX_HASTE_FRACTION 1.5 cap loss)
    const runZoneHasteCase = (slowMag: number, includeBeastBuff: boolean) => {
      const heroSys = createHeroSystem();
      const seenSlowIds = new Set<string>();
      let speedWithHaste = 0;
      let baseSpeed = 0;
      let zoneSpawned = false;

      const world = new SimWorld({
        seed: 9203,
        mode: 'm0_single_lane',
        heroIds: ['ironwall'],
        hooks: {
          ...heroSys.hooks,
          onHeroTick(ctx, hero) {
            if (hero.isPlayer && !zoneSpawned && ctx.world.phase === 'wave') {
              zoneSpawned = true;
              hero.items = ['steadfast_treads', 'warden_mantle'];
              heroSys.hooks.onHeroTick?.(ctx, hero);
              baseSpeed = hero.moveSpeed;
              ctx.spawnZone({
                team: 'enemy',
                sourceId: 8888,
                pos: { x: hero.pos.x, y: hero.pos.y },
                radius: 200,
                remainingTicks: 2 * SIM_TICK_RATE,
                totalTicks: 2 * SIM_TICK_RATE,
                color: 0x7c3aed,
                isDangerToPlayer: true,
                slowMagnitude: slowMag,
                label: '深寒减速测试',
              });
              ctx.applyStatus(hero.id, {
                kind: 'haste',
                sourceId: hero.id,
                remainingTicks: 2 * SIM_TICK_RATE,
                magnitude: 0.4,
              });
              if (includeBeastBuff) {
                ctx.applyStatus(hero.id, {
                  kind: 'beast_buff',
                  sourceId: hero.id,
                  remainingTicks: 2 * SIM_TICK_RATE,
                  magnitude: 0.22,
                });
              }
              return undefined;
            }
            return heroSys.hooks.onHeroTick?.(ctx, hero);
          },
        },
      });

      world.enqueueCommand({ type: 'start_wave_early' });
      for (let t = 0; t < 2 * SIM_TICK_RATE; t += 1) {
        world.step();
        const v = world.getReadOnlyWorldView();
        const iw = v.units.find((u) => u.id === v.playerHeroId)!;
        for (const st of iw.statuses) {
          if (st.kind === 'slow' && st.sourceId === 8888) {
            seenSlowIds.add(st.id);
          }
        }
        if (zoneSpawned && t === Math.round(1.0 * SIM_TICK_RATE)) {
          speedWithHaste = getEffectiveMoveSpeed(iw);
          // Zero synthetic compensating haste statuses injected by steady_march!
          expect(iw.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
        }
      }
      return { seenSlowIds: seenSlowIds.size, baseSpeed, speedWithHaste };
    };

    const res50 = runZoneHasteCase(0.5, true);
    expect(res50.seenSlowIds).toBe(1);
    // Exact (1 - 0.50 * 0.7) * (1 + 0.40 + 0.22) = 0.65 * 1.62 = 1.053 (old compHaste bug gave 0.960)
    expect(res50.speedWithHaste).toBeCloseTo(res50.baseSpeed * (1 - 0.5 * 0.7) * (1 + 0.4 + 0.22), 2);

    const res85 = runZoneHasteCase(0.85, false);
    expect(res85.seenSlowIds).toBe(1);
    // Exact (1 - 0.85 * 0.7) * (1 + 0.40) = 0.405 * 1.40 = 0.567 (old compHaste hit 1.5 cap -> 0.375)
    expect(res85.speedWithHaste).toBeCloseTo(res85.baseSpeed * (1 - 0.85 * 0.7) * (1 + 0.4), 2);

    // 2) Audit2 P2-6: ambush_edge pre-hit HP ratio reconstruction across thin-shield bursts & multi-hero focus fire
    const sys = createHeroSystem();
    const allyNoItems = makeHero({ id: 1, heroId: 'ironwall', items: [] });
    const assassin = makeHero({ id: 2, heroId: 'nightswallow', items: ['night_stiletto'] });
    const fullBossThinShield = makeUnit({ id: 10, kind: 'boss', hp: 2000, maxHp: 2000, armor: 0, magicResist: 0 });
    const lowBossThickShield = makeUnit({ id: 11, kind: 'boss', hp: 1300, maxHp: 2000, armor: 0, magicResist: 0 });
    const focusBoss = makeUnit({ id: 12, kind: 'boss', hp: 1500, maxHp: 2000, armor: 0, magicResist: 0 });
    const h = createHarness(
      [allyNoItems, assassin, fullBossThinShield, lowBossThickShield, focusBoss],
      sys.hooks,
    );

    h.ctx.applyStatus(fullBossThinShield.id, {
      kind: 'shield',
      sourceId: fullBossThinShield.id,
      remainingTicks: 180,
      magnitude: 100,
    });
    h.ctx.applyStatus(lowBossThickShield.id, {
      kind: 'shield',
      sourceId: lowBossThickShield.id,
      remainingTicks: 180,
      magnitude: 500,
    });
    h.ctx.applyStatus(focusBoss.id, {
      kind: 'shield',
      sourceId: focusBoss.id,
      remainingTicks: 180,
      magnitude: 300,
    });

    // 2a) Full-HP boss (2000/2000) with 100 shield hit by 750 burst (leaves shield=0, hp=1350 = 67.5%):
    //     pre-hit HP was 100% > 70% -> ambush_edge MUST trigger (+15% of 750 = 112.5 true dmg)!
    h.setTick(50);
    sys.hooks.onHeroTick?.(h.ctx, assassin);
    const before2a = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: assassin.id,
      targetId: fullBossThinShield.id,
      amount: 750,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    const proc2a = h.damageLog.slice(before2a).find(
      (req) =>
        req.targetId === fullBossThinShield.id &&
        req.damageType === 'true' &&
        req.sourceKind === 'other',
    );
    expect(proc2a).toBeDefined();
    expect(proc2a!.amount).toBeCloseTo(750 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 4);

    // 2b) 65% HP boss (1300/2000) with 500 shield hit by 300 (shield remains 200, hp=1300):
    //     MUST NOT trigger ambush_edge!
    h.setTick(50 + AMBUSH_EDGE_COOLDOWN_TICKS + 5);
    sys.hooks.onHeroTick?.(h.ctx, assassin);
    const before2b = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: assassin.id,
      targetId: lowBossThickShield.id,
      amount: 300,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(lowBossThickShield.shield).toBeCloseTo(200, 4);
    expect(h.damageLog.length).toBe(before2b + 1); // ZERO ambush_edge proc

    // 2c) Same-tick multi-hero focus fire on 75% HP boss (1500/2000) with 300 shield:
    //     Ally (no item passives) hits for 200 (shield 300 -> 100), then same tick assassin hits for 250
    //     (breaks remaining 100 shield + 150 HP -> hp=1350 = 67.5%): pre-hit HP was 1500 (75% > 70%) -> MUST trigger!
    h.setTick(50 + AMBUSH_EDGE_COOLDOWN_TICKS * 2 + 10);
    sys.hooks.onHeroTick?.(h.ctx, assassin);
    h.ctx.applyDamage({
      sourceId: allyNoItems.id,
      targetId: focusBoss.id,
      amount: 200,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(focusBoss.shield).toBeCloseTo(100, 4);
    const before2c = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: assassin.id,
      targetId: focusBoss.id,
      amount: 250,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(focusBoss.shield).toBe(0);
    const proc2c = h.damageLog.slice(before2c).find(
      (req) =>
        req.targetId === focusBoss.id &&
        req.damageType === 'true' &&
        req.sourceKind === 'other',
    );
    expect(proc2c).toBeDefined();
    expect(proc2c!.amount).toBeCloseTo(250 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 4);
  });
});

describe('Slice 4 Audit P2-1 / P2-5 / P2-6 Regression Suite', () => {
  it('[P2-1] syncs knownShieldAmounts before Step 2 skill cast in real SimWorld so Step 5 shielding -> Step 2 one-shot shield-break triggers siege_breaker +20% and never misfires ambush_edge on <70% HP target', () => {
    const heroSys = createHeroSystem();
    let prepared = false;
    let restoredForE = false;
    let bossId: EntityId = -1;
    let bossPos: Vec2 = { x: 400, y: 940 };
    let heroId: EntityId = -1;

    const world = new SimWorld({
      seed: 9401,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !prepared && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              prepared = true;
              heroId = hero.id;
              bossId = enemy.id;
              const liveBoss = ctx.getUnit(enemy.id)!;
              // Position Ironwall and Boss away from tower/minions, 160px apart (> melee range 80, < Q dash 260)
              hero.pos = { x: 400, y: 1100 };
              bossPos = { x: 400, y: 940 };
              liveBoss.pos = { ...bossPos };
              liveBoss.kind = 'boss';
              liveBoss.maxHp = 1000;
              liveBoss.hp = 650; // 65% HP (< 70% ambush_edge threshold!)
              liveBoss.armor = 0;
              liveBoss.magicResist = 0;
              liveBoss.moveSpeed = 0;
              liveBoss.attackDamage = 0;
              liveBoss.statuses = [];
              liveBoss.shield = 0;

              hero.level = 6;
              hero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
              hero.items = ['breaker_greatsword', 'night_stiletto'];
              hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              hero.attackCooldownTicks = 180; // prevent basic attacks during the Step 2 skill check

              // Step 3 runs FIRST while Boss has 0 shield -> lastShieldScanTick === T and knownShieldAmounts is empty
              const ret = heroSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;

              // Simulate Step 5 Boss/Beast gaining a 120 shield AFTER Step 3 completed on Tick T
              ctx.applyStatus(liveBoss.id, {
                kind: 'shield',
                sourceId: liveBoss.id,
                remainingTicks: 180,
                magnitude: 120,
              });
              return ret;
            }
          }
          if (hero.isPlayer && prepared && !restoredForE) {
            // Tick T+1 Step 3 (after Step 2 Q has already resolved): restore Boss to 100% HP (no shield) for Tick T+2 E check
            restoredForE = true;
            const ret = heroSys.hooks.onHeroTick?.(ctx, hero);
            const liveBoss = ctx.getUnit(bossId);
            if (liveBoss && liveBoss.alive) {
              liveBoss.hp = liveBoss.maxHp;
              liveBoss.shield = 0;
              liveBoss.statuses = [];
              liveBoss.pos = { x: hero.pos.x, y: hero.pos.y - 60 };
            }
            hero.attackCooldownTicks = 180;
            return ret;
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !prepared; t += 1) {
      world.step();
    }
    expect(prepared).toBe(true);

    // Tick T+1 Step 2: cast Ironwall Q before Step 3 runs -> single hit (>120) shatters the 120 shield on the 65%-HP Boss
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: bossPos });
    const eventsTickQ = world.step();

    type DamageSimEvent = Extract<SimEvent, { type: 'damage' }>;
    const qBossDamageEvents = eventsTickQ.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === bossId,
    );
    const qPhys = qBossDamageEvents.filter((ev) => ev.damageType === 'physical');
    const qTrue = qBossDamageEvents.filter((ev) => ev.damageType === 'true');

    expect(qPhys).toHaveLength(1);
    const qDealt = qPhys[0]!.amount + (qPhys[0]!.blocked ?? 0);
    expect(qPhys[0]!.blocked).toBeCloseTo(120, 4); // confirmed one-shot shield break
    expect(qDealt).toBeGreaterThan(120);
    // MUST fire siege_breaker (+20%) and MUST NOT misfire ambush_edge (+15%) on 65% HP boss!
    expect(qTrue).toHaveLength(1);
    expect(qTrue[0]!.amount).toBeCloseTo(qDealt * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 2);

    // Tick T+2 Step 2 (well within ambush_edge 6s CD): cast E on now-100%-HP unshielded Boss
    // -> ambush_edge CD must still be READY and fire +15% true damage!
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E' });
    const eventsTickE = world.step();
    const eBossDamageEvents = eventsTickE.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === bossId,
    );
    const ePhys = eBossDamageEvents.filter((ev) => ev.damageType === 'physical');
    const eTrue = eBossDamageEvents.filter((ev) => ev.damageType === 'true');
    expect(ePhys).toHaveLength(1);
    expect(eTrue).toHaveLength(1);
    expect(eTrue[0]!.amount).toBeCloseTo(ePhys[0]!.amount * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 2);
  });

  it('[P2-5a] Windplume E armor-pen delta (penDelta) receives siege_breaker +20% vs siege/shielded targets without double-stacking triple_volley or misfiring void_prism/ambush_edge', () => {
    // Part 1: Siege minion with breaker_greatsword + gale_recurve
    const sys = createHeroSystem();
    const wp = makeHero({
      id: 1,
      heroId: 'windplume',
      level: 9,
      skillRanks: { Q: 2, W: 2, E: 2, R: 1 },
      items: ['breaker_greatsword', 'gale_recurve'],
    });
    const siege = makeUnit({
      id: 10,
      minionArchetype: 'siege',
      armor: 50,
      magicResist: 40,
      hp: 5000,
      maxHp: 5000,
    });
    const plainFlying = makeUnit({
      id: 11,
      minionArchetype: 'flying',
      flying: true,
      armor: 50,
      magicResist: 40,
      hp: 3000,
      maxHp: 3000,
    });
    const h = createHarness([wp, siege, plainFlying], sys.hooks);
    h.setTick(50);
    sys.hooks.onHeroTick?.(h.ctx, wp);
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, wp, 'E')).toBe(true);

    const baseArmorPen = wp.armorPen ?? 0; // 18 from breaker_greatsword
    const extraPen = WINDPLUME_E_SPECIAL_ARMOR_PEN[1]!; // 28 at E rank 2
    const effWithout = Math.max(0, siege.armor - baseArmorPen);
    const effWith = Math.max(0, siege.armor - (baseArmorPen + extraPen));
    const expectedPenDelta = wp.attackDamage * (100 / (100 + effWith) - 100 / (100 + effWithout));
    expect(expectedPenDelta).toBeGreaterThan(5);

    // Attack #1: primary + penDelta + hunterBonusDamage ALL get siege_breaker +20%, ZERO triple_volley proc
    const logStart1 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: wp.id,
      targetId: siege.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs1 = h.damageLog.slice(logStart1);
    const penDeltaReq = reqs1.find(
      (r) =>
        r.targetId === siege.id &&
        r.damageType === 'true' &&
        r.sourceKind === 'other' &&
        Math.abs(r.amount - expectedPenDelta) < 1e-4,
    );
    expect(penDeltaReq).toBeDefined();
    const penDeltaSiegeProc = reqs1.find(
      (r) =>
        r.targetId === siege.id &&
        r.damageType === 'true' &&
        r.sourceKind === 'other' &&
        Math.abs(r.amount - expectedPenDelta * SIEGE_BREAKER_BONUS_DAMAGE_RATIO) < 1e-4,
    );
    expect(penDeltaSiegeProc).toBeDefined();
    // triple_volley MUST NOT proc on attack #1 or attack #2 (each basic attack counts as exactly 1 stack!)
    expect(reqs1.some((r) => r.damageType === 'physical' && r.sourceKind === 'other')).toBe(false);

    const logStart2 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: wp.id,
      targetId: siege.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs2 = h.damageLog.slice(logStart2);
    expect(reqs2.some((r) => r.damageType === 'physical' && r.sourceKind === 'other')).toBe(false);

    // Attack #3: NOW triple_volley procs exactly once
    const logStart3 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: wp.id,
      targetId: siege.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs3 = h.damageLog.slice(logStart3);
    expect(reqs3.filter((r) => r.damageType === 'physical' && r.sourceKind === 'other')).toHaveLength(1);

    // Unshielded non-siege flying minion: penDelta fires, ZERO siege_breaker bonus
    const logStartFly = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: wp.id,
      targetId: plainFlying.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqsFly = h.damageLog.slice(logStartFly);
    const flyTrueReqs = reqsFly.filter((r) => r.targetId === plainFlying.id && r.damageType === 'true');
    // Only penDelta itself (no siege_breaker +20% on plain unshielded flying minion!)
    expect(flyTrueReqs).toHaveLength(1);
    expect(flyTrueReqs[0]!.amount).toBeCloseTo(expectedPenDelta, 4);

    // Part 2: Verify penDelta itself NEVER triggers void_prism or steals ambush_edge before hunterBonusDamage runs
    const sys2 = createHeroSystem();
    const wp2 = makeHero({
      id: 2,
      heroId: 'windplume',
      level: 9,
      skillRanks: { Q: 2, W: 2, E: 2, R: 1 },
      items: ['breaker_greatsword', 'void_prism', 'night_stiletto'],
    });
    const flyingBoss = makeUnit({
      id: 20,
      kind: 'boss',
      flying: true,
      armor: 50,
      magicResist: 40,
      hp: 4000,
      maxHp: 4000,
    });
    const h2 = createHarness([wp2, flyingBoss], sys2.hooks);
    h2.setTick(50);
    h2.ctx.applyStatus(flyingBoss.id, {
      kind: 'shield',
      sourceId: flyingBoss.id,
      remainingTicks: 300,
      magnitude: 500,
    });
    sys2.hooks.onHeroTick?.(h2.ctx, wp2);
    expect(sys2.hooks.onHeroSkillCast?.(h2.ctx, wp2, 'E')).toBe(true);

    const wp2BaseArmorPen = wp2.armorPen ?? 0; // breaker_greatsword (18) + night_stiletto (12) = 30
    const wp2EffWithout = Math.max(0, flyingBoss.armor - wp2BaseArmorPen);
    const wp2EffWith = Math.max(0, flyingBoss.armor - (wp2BaseArmorPen + extraPen));
    const wp2PenDelta =
      wp2.attackDamage * (100 / (100 + wp2EffWith) - 100 / (100 + wp2EffWithout));
    let mrShredCountBeforeHunterSkill = -1;
    let trueAmountsBeforeHunterSkill: number[] = [];
    const origApplyDamage = h2.ctx.applyDamage;
    h2.ctx.applyDamage = (req: DamageRequest): number => {
      if (req.targetId === flyingBoss.id && req.sourceKind === 'skill' && mrShredCountBeforeHunterSkill === -1) {
        mrShredCountBeforeHunterSkill = flyingBoss.statuses.filter((s) => s.kind === 'mr_shred').length;
        trueAmountsBeforeHunterSkill = h2.damageLog
          .filter((d) => d.targetId === flyingBoss.id && d.damageType === 'true')
          .map((d) => d.amount);
      }
      return origApplyDamage(req);
    };

    // Invoke onHeroBasicAttack directly while ambush_edge is READY:
    // penDelta runs first -> MUST trigger ONLY siege_breaker (+20%), NEVER void_prism or ambush_edge!
    sys2.onHeroBasicAttack(h2.ctx, wp2, flyingBoss);
    expect(mrShredCountBeforeHunterSkill).toBe(0);
    expect(trueAmountsBeforeHunterSkill).toHaveLength(2);
    expect(trueAmountsBeforeHunterSkill[0]).toBeCloseTo(wp2PenDelta, 4);
    expect(trueAmountsBeforeHunterSkill[1]).toBeCloseTo(
      wp2PenDelta * SIEGE_BREAKER_BONUS_DAMAGE_RATIO,
      4,
    );
    // Confirm ambush_edge remained available for hunterBonusDamage (85 cap * 0.15 = 12.75), NOT stolen by penDelta!
    const ambushFromHunter = h2.damageLog.find(
      (d) =>
        d.targetId === flyingBoss.id &&
        d.damageType === 'true' &&
        Math.abs(d.amount - 85 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO) < 1e-4,
    );
    expect(ambushFromHunter).toBeDefined();

    // Part 3: Real SimWorld with active beast_buff (1.18x) — Windplume E penDelta siege_breaker MUST NOT double-multiply 1.18^2
    const wpWorldSys = createHeroSystem();
    let wpWorldTested = false;
    let wpWorldSiegeDelta = 0;
    let wpWorldExpectedDelta = 0;
    const wpWorld = new SimWorld({
      seed: 9404,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks: {
        ...wpWorldSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !wpWorldTested && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              wpWorldTested = true;
              hero.level = 9;
              hero.skillRanks = { Q: 2, W: 2, E: 2, R: 1 };
              hero.items = ['breaker_greatsword'];
              wpWorldSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              ctx.applyStatus(hero.id, {
                kind: 'beast_buff',
                sourceId: hero.id,
                remainingTicks: 300,
                magnitude: 0.22,
              });
              expect(wpWorldSys.hooks.onHeroSkillCast?.(ctx, hero, 'E')).toBe(true);

              const liveSiege = ctx.getUnit(enemy.id)!;
              liveSiege.minionArchetype = 'siege';
              liveSiege.armor = 50;
              liveSiege.maxHp = 5000;
              liveSiege.hp = 5000;
              liveSiege.shield = 0;
              liveSiege.statuses = [];

              const basePen = hero.armorPen ?? 0; // 18
              const ePen = WINDPLUME_E_SPECIAL_ARMOR_PEN[1]!; // 28
              const effNoE = Math.max(0, liveSiege.armor - basePen); // 32
              const effWithE = Math.max(0, liveSiege.armor - (basePen + ePen)); // 4
              const primaryMitigated = hero.attackDamage * 1.18 * (100 / (100 + effNoE));
              const rawPenDelta =
                hero.attackDamage * (100 / (100 + effWithE) - 100 / (100 + effNoE));
              const penDeltaWithBeast = rawPenDelta * 1.18;
              const hunterRaw = Math.min(liveSiege.maxHp * 0.045, 85); // 85 cap at E rank 2
              const hunterMitigated = hunterRaw * 1.18 * (100 / (100 + effWithE));
              wpWorldExpectedDelta =
                (primaryMitigated + penDeltaWithBeast + hunterMitigated) *
                (1 + SIEGE_BREAKER_BONUS_DAMAGE_RATIO);

              const hpBefore = liveSiege.hp;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveSiege.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                armorPen: basePen,
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              wpWorldSiegeDelta = hpBefore - liveSiege.hp;
              return undefined;
            }
          }
          return wpWorldSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    wpWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !wpWorldTested; t += 1) {
      wpWorld.step();
    }
    expect(wpWorldTested).toBe(true);
    expect(wpWorldSiegeDelta).toBeCloseTo(wpWorldExpectedDelta, 2);
  });

  it('[P2-5b] Low-HP Tidebreaker passive basic-attack bonus receives siege_breaker +20% vs shield minions/shielded targets without double-consuming spellblade_verse, triple_volley, void_prism, or 1.18^2 beast_buff', () => {
    // Part 1: Harness functional & zero-side-effect checks
    const sys = createHeroSystem();
    const tb = makeHero({
      id: 1,
      heroId: 'tidebreaker',
      level: 9,
      skillRanks: { Q: 2, W: 2, E: 2, R: 1 },
      items: ['breaker_greatsword', 'chronicle_codex', 'gale_recurve', 'void_prism'],
    });
    const shieldMinion = makeUnit({
      id: 10,
      minionArchetype: 'shield',
      magicResist: 40,
      hp: 4000,
      maxHp: 4000,
    });
    const shieldedEnemy = makeUnit({
      id: 11,
      minionArchetype: 'melee',
      magicResist: 40,
      hp: 4000,
      maxHp: 4000,
    });
    const plainEnemy = makeUnit({
      id: 12,
      minionArchetype: 'melee',
      magicResist: 40,
      hp: 4000,
      maxHp: 4000,
    });
    const h = createHarness([tb, shieldMinion, shieldedEnemy, plainEnemy], sys.hooks);
    h.setTick(50);
    sys.hooks.onHeroTick?.(h.ctx, tb);
    // Drop Tidebreaker to 30% HP -> max passive (+35% basic attack bonus)
    tb.hp = tb.maxHp * (1 - TIDEBREAKER_MAX_MISSING_HP_RATIO);
    const expectedPassiveBonus =
      tb.attackDamage * (TIDEBREAKER_MAX_MISSING_HP_RATIO * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO);
    expect(expectedPassiveBonus).toBeGreaterThan(20);

    // Cast W to prime spellblade_verse (chronicle_codex)
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, tb, 'W')).toBe(true);

    // Attack #1 vs shield minion
    const log1 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: tb.id,
      targetId: shieldMinion.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs1 = h.damageLog.slice(log1);
    const trueReqs1 = reqs1.filter((r) => r.targetId === shieldMinion.id && r.damageType === 'true');
    expect(trueReqs1).toHaveLength(2);
    expect(trueReqs1[0]!.amount).toBeCloseTo(100 * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 4);
    expect(trueReqs1[1]!.amount).toBeCloseTo(
      expectedPassiveBonus * SIEGE_BREAKER_BONUS_DAMAGE_RATIO,
      4,
    );
    // spellblade_verse magic proc fired EXACTLY ONCE (not double-consumed)
    const magicReqs1 = reqs1.filter((r) => r.targetId === shieldMinion.id && r.damageType === 'magic');
    expect(magicReqs1).toHaveLength(1);
    expect(magicReqs1[0]!.amount).toBeCloseTo(
      SPELLBLADE_VERSE_BASE_DAMAGE + tb.abilityPower * SPELLBLADE_VERSE_AP_RATIO,
      4,
    );
    // void_prism MUST NOT shred MR on basic attack / passive bonus
    expect(shieldMinion.statuses.filter((s) => s.kind === 'mr_shred')).toHaveLength(0);
    // triple_volley MUST NOT proc on attack #1 (only 1 physical 'other' = Tidebreaker passive)
    expect(reqs1.filter((r) => r.damageType === 'physical' && r.sourceKind === 'other')).toHaveLength(1);

    // Attack #2 vs shielded enemy whose 125 shield is broken by the passive delta itself
    h.ctx.applyStatus(shieldedEnemy.id, {
      kind: 'shield',
      sourceId: shieldedEnemy.id,
      remainingTicks: 180,
      magnitude: 125,
    });
    h.setTick(51);
    sys.hooks.onHeroTick?.(h.ctx, tb);
    const log2 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: tb.id,
      targetId: shieldedEnemy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs2 = h.damageLog.slice(log2);
    const trueReqs2 = reqs2.filter((r) => r.targetId === shieldedEnemy.id && r.damageType === 'true');
    expect(shieldedEnemy.shield).toBe(0);
    expect(trueReqs2).toHaveLength(2);
    expect(trueReqs2[0]!.amount).toBeCloseTo(100 * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 4);
    expect(trueReqs2[1]!.amount).toBeCloseTo(
      expectedPassiveBonus * SIEGE_BREAKER_BONUS_DAMAGE_RATIO,
      4,
    );
    // Still NO triple_volley on attack #2
    expect(reqs2.filter((r) => r.damageType === 'physical' && r.sourceKind === 'other')).toHaveLength(1);

    // Attack #3 vs plain unshielded enemy -> ZERO siege_breaker, and triple_volley fires NOW (2 physical 'other': triple_volley + passive)
    const log3 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: tb.id,
      targetId: plainEnemy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs3 = h.damageLog.slice(log3);
    expect(reqs3.filter((r) => r.targetId === plainEnemy.id && r.damageType === 'true')).toHaveLength(0);
    expect(reqs3.filter((r) => r.damageType === 'physical' && r.sourceKind === 'other')).toHaveLength(2);

    // Follow-up attack on shieldedEnemy AFTER its shield was broken -> ZERO siege_breaker on both primary and passive
    const log4 = h.damageLog.length;
    h.ctx.applyDamage({
      sourceId: tb.id,
      targetId: shieldedEnemy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const reqs4 = h.damageLog.slice(log4);
    expect(reqs4.filter((r) => r.targetId === shieldedEnemy.id && r.damageType === 'true')).toHaveLength(0);

    // Part 2: Real SimWorld with active beast_buff (1.18x) — MUST NOT double-multiply to 1.18^2
    const worldHeroSys = createHeroSystem();
    let testedSimWorld = false;
    let shieldMinionTotalDelta = 0;
    let shieldedMeleeTotalDelta = 0;
    let heroAdSnapshot = 0;

    const world = new SimWorld({
      seed: 9405,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker'],
      hooks: {
        ...worldHeroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !testedSimWorld && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 2) {
              testedSimWorld = true;
              hero.items = ['breaker_greatsword'];
              worldHeroSys.hooks.onHeroTick?.(ctx, hero);
              hero.hp = hero.maxHp * (1 - TIDEBREAKER_MAX_MISSING_HP_RATIO);
              ctx.applyStatus(hero.id, {
                kind: 'beast_buff',
                sourceId: hero.id,
                remainingTicks: 300,
                magnitude: 0.22,
              });
              heroAdSnapshot = hero.attackDamage;

              // Target A: shield minion facing AWAY from hero (no front DR, 0 armor)
              const liveShieldMinion = ctx.getUnit(enemies[0]!.id)!;
              liveShieldMinion.minionArchetype = 'shield';
              liveShieldMinion.armor = 0;
              liveShieldMinion.maxHp = 5000;
              liveShieldMinion.hp = 5000;
              liveShieldMinion.shield = 0;
              liveShieldMinion.statuses = [];
              liveShieldMinion.pos = { x: hero.pos.x + 40, y: hero.pos.y };
              liveShieldMinion.facing = 0; // faces +X, hero is at -X (behind)

              // Target B: plain melee minion with 500 shield (0 armor)
              const liveShieldedMelee = ctx.getUnit(enemies[1]!.id)!;
              liveShieldedMelee.minionArchetype = 'melee';
              liveShieldedMelee.armor = 0;
              liveShieldedMelee.maxHp = 5000;
              liveShieldedMelee.hp = 5000;
              liveShieldedMelee.shield = 0;
              liveShieldedMelee.statuses = [];
              liveShieldedMelee.pos = { x: hero.pos.x - 40, y: hero.pos.y };
              ctx.applyStatus(liveShieldedMelee.id, {
                kind: 'shield',
                sourceId: liveShieldedMelee.id,
                remainingTicks: 300,
                magnitude: 500,
              });

              const hpBeforeA = liveShieldMinion.hp;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveShieldMinion.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              shieldMinionTotalDelta = hpBeforeA - liveShieldMinion.hp;

              const poolBeforeB = liveShieldedMelee.hp + liveShieldedMelee.shield;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveShieldedMelee.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              shieldedMeleeTotalDelta = poolBeforeB - (liveShieldedMelee.hp + liveShieldedMelee.shield);
              return undefined;
            }
          }
          return worldHeroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !testedSimWorld; t += 1) {
      world.step();
    }
    expect(testedSimWorld).toBe(true);
    // Exact: AD * 1.18 (ONE beast_buff) * 1.35 (base + passive) * 1.20 (siege_breaker)
    const expectedBeastTotal =
      heroAdSnapshot *
      1.18 *
      (1 + TIDEBREAKER_MAX_MISSING_HP_RATIO * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO) *
      (1 + SIEGE_BREAKER_BONUS_DAMAGE_RATIO);
    expect(shieldMinionTotalDelta).toBeCloseTo(expectedBeastTotal, 2);
    expect(shieldedMeleeTotalDelta).toBeCloseTo(expectedBeastTotal, 2);
  });

  it('[P2-6] unyielding_mend records seenCcStatusIds when CC lands at full HP so minor chip damage later does not misfire on old CC, while a fresh CC while injured still heals 6% maxHp', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'ironwall',
      items: ['warden_mantle'],
    });
    const enemy = makeUnit({ id: 10, hp: 500, maxHp: 500 });
    const h = createHarness([hero, enemy], sys.hooks);

    // Sync canonical Ironwall stats at tick 100 and ensure hero is at full HP
    h.setTick(100);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const maxHp = hero.maxHp;
    hero.hp = maxHp;

    // Receive a 2s (120-tick) hostile stun at full HP -> must NOT heal and must mark CC ID as seen
    h.ctx.applyStatus(hero.id, {
      kind: 'stun',
      sourceId: enemy.id,
      remainingTicks: 2 * SIM_TICK_RATE,
      magnitude: 1,
    });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(maxHp, 5);
    expect(h.healLog).toHaveLength(0);

    // 1s later (tick 160, old stun still active for 60 ticks): take 5 minor chip damage (< 12% maxHp)
    // -> MUST NOT misfire 6% heal on the stale stun or waste the 8s CD!
    h.advanceTicks(SIM_TICK_RATE);
    h.ctx.applyDamage({
      sourceId: enemy.id,
      targetId: hero.id,
      amount: 5,
      damageType: 'true',
      sourceKind: 'other',
    });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(maxHp - 5, 5);
    expect(h.healLog).toHaveLength(0);

    // Take another non-heavy hit (8% maxHp < 12%) so there is headroom to observe the full 6% heal
    const smallHit = maxHp * 0.08;
    h.advanceTicks(5);
    h.ctx.applyDamage({
      sourceId: enemy.id,
      targetId: hero.id,
      amount: smallHit,
      damageType: 'true',
      sourceKind: 'other',
    });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(h.healLog).toHaveLength(0);
    const hpBeforeNewCc = hero.hp;

    // Receive a NEW hostile CC instance while injured (still well within 8s of tick 100/160)
    // -> MUST trigger full 6% maxHp heal cleanly!
    h.advanceTicks(5);
    h.ctx.applyStatus(hero.id, {
      kind: 'root',
      sourceId: enemy.id,
      remainingTicks: 60,
      magnitude: 1,
    });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(h.healLog).toHaveLength(1);
    expect(hero.hp).toBeCloseTo(hpBeforeNewCc + maxHp * UNYIELDING_MEND_HEAL_HP_RATIO, 4);
  });

  it('[P2-1b] syncs knownShieldAmounts before Step 3 delayed hero tick detonations (Starspark Q orb) in real SimWorld so Step 5 shielding -> Step 3 one-shot shield-break triggers siege_breaker +20% and never misfires ambush_edge on <70% HP Boss', () => {
    const heroSys = createHeroSystem();
    let prepared = false;
    let castTick = -1;
    let shieldApplied = false;
    let restoredForFollowup = false;
    let bossId: EntityId = -1;
    let bossPos: Vec2 = { x: 400, y: 940 };
    let heroId: EntityId = -1;

    const world = new SimWorld({
      seed: 9406,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !prepared && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              prepared = true;
              heroId = hero.id;
              bossId = enemy.id;
              const liveBoss = ctx.getUnit(enemy.id)!;
              hero.pos = { x: 400, y: 1120 };
              bossPos = { x: 400, y: 940 };
              liveBoss.pos = { ...bossPos };
              liveBoss.kind = 'boss';
              liveBoss.maxHp = 1000;
              liveBoss.hp = 650; // 65% HP (< 70% ambush_edge threshold!)
              liveBoss.armor = 0;
              liveBoss.magicResist = 0;
              liveBoss.moveSpeed = 0;
              liveBoss.attackDamage = 0;
              liveBoss.statuses = [];
              liveBoss.shield = 0;

              hero.level = 6;
              hero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
              hero.items = ['breaker_greatsword', 'night_stiletto'];
              hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              hero.attackCooldownTicks = 600;
              const ret = heroSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              return ret;
            }
          }

          if (hero.isPlayer && prepared) {
            hero.attackCooldownTicks = 600;
            const liveBoss = ctx.getUnit(bossId);
            if (liveBoss && liveBoss.alive) {
              liveBoss.pos = { ...bossPos };
            }
          }

          const ret = heroSys.hooks.onHeroTick?.(ctx, hero);

          // On the exact tick BEFORE Q orb detonates (castTick + STARSPARK_Q_DELAY_TICKS - 1),
          // simulate Step 5 Boss shielding AFTER Step 3 onHeroTick finished (knownShieldAmounts is empty).
          if (
            hero.isPlayer &&
            castTick > 0 &&
            !shieldApplied &&
            ctx.world.tick === castTick + STARSPARK_Q_DELAY_TICKS - 1
          ) {
            shieldApplied = true;
            const liveBoss = ctx.getUnit(bossId);
            if (liveBoss && liveBoss.alive) {
              liveBoss.hp = 650; // still 65% HP (< 70%)
              liveBoss.shield = 0;
              liveBoss.statuses = [];
              ctx.applyStatus(liveBoss.id, {
                kind: 'shield',
                sourceId: liveBoss.id,
                remainingTicks: 180,
                magnitude: 80,
              });
            }
          } else if (
            hero.isPlayer &&
            castTick > 0 &&
            shieldApplied &&
            !restoredForFollowup &&
            ctx.world.tick === castTick + STARSPARK_Q_DELAY_TICKS
          ) {
            // After Q orb detonated in Step 3: restore Boss to 100% HP unshielded for next-tick E check
            restoredForFollowup = true;
            const liveBoss = ctx.getUnit(bossId);
            if (liveBoss && liveBoss.alive) {
              liveBoss.hp = liveBoss.maxHp;
              liveBoss.shield = 0;
              liveBoss.statuses = [];
              liveBoss.pos = { x: hero.pos.x, y: hero.pos.y - 80 };
            }
            hero.mana = hero.maxMana;
            hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
          }
          return ret;
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !prepared; t += 1) {
      world.step();
    }
    expect(prepared).toBe(true);

    // Cast Starspark Q in Step 2 -> spawns delayed orb set to detonate in Step 3 STARSPARK_Q_DELAY_TICKS later
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: bossPos });
    world.step();
    castTick = world.getWorldView().tick;

    // Step until the tick right before Q detonation (Boss gains 120 shield after Step 3 on this tick)
    for (let i = 1; i < STARSPARK_Q_DELAY_TICKS; i += 1) {
      world.step();
    }
    expect(shieldApplied).toBe(true);

    // Detonation tick: NO Step 2 cast_skill -> Q orb detonates in Step 3 tickStarspark and one-shots the 120 shield!
    const detonateEvents = world.step();
    type DamageSimEvent = Extract<SimEvent, { type: 'damage' }>;
    const orbBossDmg = detonateEvents.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === bossId,
    );
    const orbMagic = orbBossDmg.filter((ev) => ev.damageType === 'magic');
    const orbTrue = orbBossDmg.filter((ev) => ev.damageType === 'true');
    expect(orbMagic).toHaveLength(1);
    const orbDealt = orbMagic[0]!.amount + (orbMagic[0]!.blocked ?? 0);
    expect(orbMagic[0]!.blocked).toBeCloseTo(80, 4);
    expect(orbDealt).toBeGreaterThan(80);
    // MUST fire siege_breaker (+20%) and MUST NOT misfire ambush_edge (+15%) on 65% HP Boss!
    expect(orbTrue).toHaveLength(1);
    expect(orbTrue[0]!.amount).toBeCloseTo(orbDealt * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 2);

    // Next tick (still inside ambush_edge 6s CD): cast E on now-100%-HP unshielded Boss
    // -> ambush_edge MUST still be off cooldown and fire +15% true damage!
    const heroView = world.getWorldView().units.find((u) => u.id === heroId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'E',
      targetPos: { x: heroView.pos.x, y: heroView.pos.y - 80 },
    });
    const eEvents = world.step();
    const eBossDmg = eEvents.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === bossId,
    );
    const eMagic = eBossDmg.filter((ev) => ev.damageType === 'magic');
    const eTrue = eBossDmg.filter((ev) => ev.damageType === 'true');
    expect(eMagic).toHaveLength(1);
    expect(eTrue).toHaveLength(1);
    expect(eTrue[0]!.amount).toBeCloseTo(eMagic[0]!.amount * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 2);
  });

  it('[P2-1c] direct onItemPassiveDamageDealt preserves pre-hit ambush_edge HP ratio and cleans up knownShieldAmounts when siege_breaker shatters remaining shield', () => {
    const state = createItemPassivesRuntimeState();
    const hero = makeHero({
      id: 1,
      heroId: 'ironwall',
      items: ['breaker_greatsword', 'night_stiletto'],
    });
    // Boss at 71% HP (> 70% threshold) with 105 shield before primary hit
    const boss = makeUnit({
      id: 20,
      kind: 'boss',
      maxHp: 1000,
      hp: 710,
      shield: 0,
    });
    // No hooks wired to harness so applyDamage mutates boss directly without hooks.onHeroDamageDealt
    const h = createHarness([hero, boss]);
    h.setTick(100);
    h.ctx.applyStatus(boss.id, {
      kind: 'shield',
      sourceId: boss.id,
      remainingTicks: 180,
      magnitude: 105,
    });
    state.knownShieldAmounts.set(boss.id, 105);

    // Primary hit deals 100 -> leaves 5 shield and 710/1000 HP (71% pre-hit HP)
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: boss.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'skill',
    });
    expect(boss.shield).toBeCloseTo(5, 4);
    expect(boss.hp).toBeCloseTo(710, 4);

    // Direct call without options.targetHpRatio:
    // siege_breaker deals 20 true damage (shattering the 5 shield & dropping HP to 695 = 69.5%),
    // yet ambush_edge MUST still evaluate pre-hit 71% > 70% and fire +15%, and knownShieldAmounts MUST clear!
    const logStart = h.damageLog.length;
    onItemPassiveDamageDealt(h.ctx, hero, boss, 100, 'skill', state, {
      armorPen: 0,
      magicPen: 0,
    });
    const procTrueReqs = h.damageLog
      .slice(logStart)
      .filter((r) => r.targetId === boss.id && r.damageType === 'true');
    expect(procTrueReqs).toHaveLength(2);
    expect(procTrueReqs[0]!.amount).toBeCloseTo(100 * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 4);
    expect(procTrueReqs[1]!.amount).toBeCloseTo(100 * AMBUSH_EDGE_BONUS_DAMAGE_RATIO, 4);
    expect(boss.shield).toBe(0);
    expect(state.knownShieldAmounts.has(boss.id)).toBe(false);
  });

  it('[P2-1d] same-tick Step 2 buy_item + cast_skill refreshes knownShieldAmounts in real SimWorld even when hero owned no shield-tracking items on Tick T', () => {
    const heroSys = createHeroSystem();
    let prepared = false;
    let bossId: EntityId = -1;
    let bossPos: Vec2 = { x: 400, y: 940 };
    let heroId: EntityId = -1;

    const world = new SimWorld({
      seed: 9407,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !prepared && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              prepared = true;
              heroId = hero.id;
              bossId = enemy.id;
              const liveBoss = ctx.getUnit(enemy.id)!;
              hero.pos = { x: 400, y: 1100 };
              bossPos = { x: 400, y: 940 };
              liveBoss.pos = { ...bossPos };
              liveBoss.kind = 'boss';
              liveBoss.maxHp = 1000;
              liveBoss.hp = 650; // 65% HP (< 70%)
              liveBoss.armor = 0;
              liveBoss.magicResist = 0;
              liveBoss.moveSpeed = 0;
              liveBoss.attackDamage = 0;
              liveBoss.statuses = [];
              liveBoss.shield = 0;

              hero.level = 6;
              hero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
              hero.items = []; // NO items on Tick T -> Step 3 will NOT scan knownShieldAmounts!
              hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              hero.attackCooldownTicks = 180;
              ctx.addGold(5000, 'test_shop_gold');
              const ret = heroSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              // Simulate Step 5 Boss shielding after Step 3 finished
              ctx.applyStatus(liveBoss.id, {
                kind: 'shield',
                sourceId: liveBoss.id,
                remainingTicks: 180,
                magnitude: 120,
              });
              return ret;
            }
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !prepared; t += 1) {
      world.step();
    }
    expect(prepared).toBe(true);

    // Tick T+1 Step 2: buy breaker_greatsword + night_stiletto and immediately cast Q in the SAME tick!
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'breaker_greatsword' });
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'night_stiletto' });
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: bossPos });
    const events = world.step();

    type DamageSimEvent = Extract<SimEvent, { type: 'damage' }>;
    const dmg = events.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === bossId,
    );
    const phys = dmg.filter((ev) => ev.damageType === 'physical');
    const trueEvs = dmg.filter((ev) => ev.damageType === 'true');
    expect(phys).toHaveLength(1);
    const qDealt = phys[0]!.amount + (phys[0]!.blocked ?? 0);
    expect(phys[0]!.blocked).toBeCloseTo(120, 4);
    expect(qDealt).toBeGreaterThan(120);
    // Exact siege_breaker +20% and ZERO ambush_edge misfire on 65%-HP Boss
    expect(trueEvs).toHaveLength(1);
    expect(trueEvs[0]!.amount).toBeCloseTo(qDealt * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 2);
  });

  it('[P2-1e] companion hero Step 3 cast_skill refreshes knownShieldAmounts in real SimWorld even when player hero owns neither siege_breaker nor ambush_edge', () => {
    const heroSys = createHeroSystem();
    let prepared = false;
    let companionCastTick = -1;
    let bossId: EntityId = -1;
    let bossPos: Vec2 = { x: 400, y: 940 };
    let companionId: EntityId = -1;

    const world = new SimWorld({
      seed: 9410,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'ironwall'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !prepared && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            const comp = ctx.world.units.find((u) => u.alive && !u.isPlayer && u.heroId === 'ironwall');
            if (enemy && comp) {
              prepared = true;
              bossId = enemy.id;
              companionId = comp.id;

              // Player owns NO siege_breaker / ambush_edge and stays far from Boss
              hero.items = [];
              hero.pos = { x: 400, y: 1450 };
              hero.attackCooldownTicks = 600;

              // Companion Ironwall owns breaker_greatsword + night_stiletto
              comp.pos = { x: 400, y: 1100 };
              comp.level = 6;
              comp.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
              comp.items = ['breaker_greatsword', 'night_stiletto'];
              comp.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              comp.attackCooldownTicks = 600;

              const liveBoss = ctx.getUnit(enemy.id)!;
              bossPos = { x: 400, y: 940 };
              liveBoss.pos = { ...bossPos };
              liveBoss.kind = 'boss';
              liveBoss.maxHp = 1000;
              liveBoss.hp = 650; // 65% HP (< 70%)
              liveBoss.armor = 0;
              liveBoss.magicResist = 0;
              liveBoss.moveSpeed = 0;
              liveBoss.attackDamage = 0;
              liveBoss.statuses = [];
              liveBoss.shield = 0;
            }
          }

          if (prepared && !hero.isPlayer && hero.id === companionId) {
            hero.attackCooldownTicks = 600;
            if (companionCastTick === -1) {
              // Tick T Step 3: Boss has 0 shield -> knownShieldAmounts is empty
              heroSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              // Simulate Step 5 Boss gaining 120 shield AFTER Step 3 finishes on Tick T
              const liveBoss = ctx.getUnit(bossId);
              if (liveBoss && liveBoss.alive) {
                ctx.applyStatus(liveBoss.id, {
                  kind: 'shield',
                  sourceId: liveBoss.id,
                  remainingTicks: 180,
                  magnitude: 120,
                });
              }
              companionCastTick = ctx.world.tick + 1;
              return [];
            }
            if (ctx.world.tick === companionCastTick) {
              // Tick T+1 Step 3: companion emits cast_skill Q (just like decideCompanionCommands)
              heroSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              return [{ type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: bossPos }];
            }
          }

          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && companionCastTick === -1; t += 1) {
      world.step();
    }
    expect(companionCastTick).toBeGreaterThan(0);

    // Tick T+1: companion casts Q from Step 3 on 65%-HP Boss with 120 shield
    const events = world.step();
    type DamageSimEvent = Extract<SimEvent, { type: 'damage' }>;
    const dmg = events.filter(
      (ev): ev is DamageSimEvent =>
        ev.type === 'damage' && ev.sourceId === companionId && ev.targetId === bossId,
    );
    const phys = dmg.filter((ev) => ev.damageType === 'physical');
    const trueEvs = dmg.filter((ev) => ev.damageType === 'true');
    expect(phys).toHaveLength(1);
    const qDealt = phys[0]!.amount + (phys[0]!.blocked ?? 0);
    expect(phys[0]!.blocked).toBeCloseTo(120, 4);
    expect(qDealt).toBeGreaterThan(120);
    // Exact siege_breaker +20% and ZERO ambush_edge misfire on 65%-HP Boss
    expect(trueEvs).toHaveLength(1);
    expect(trueEvs[0]!.amount).toBeCloseTo(qDealt * SIEGE_BREAKER_BONUS_DAMAGE_RATIO, 2);
  });

  it('[P2-5c] Lanternkeeper mark (+8%) + siege_breaker (+20%) + beast_buff (1.18x) stack additively on Windplume E penDelta & Tidebreaker low-HP passive delta (no 1.08*1.20 or 1.18^2), and thin-shield shatter grants +20% to full unified basic attack', () => {
    // Part 1: Real SimWorld — Windplume E + Lanternkeeper mark + siege_breaker + beast_buff
    const wpSys = createHeroSystem();
    let wpTested = false;
    let wpActualDelta = 0;
    let wpExpectedDelta = 0;
    const wpWorld = new SimWorld({
      seed: 9408,
      mode: 'm0_single_lane',
      heroIds: ['windplume', 'lanternkeeper'],
      hooks: {
        ...wpSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !wpTested && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            const lk = ctx.world.units.find((u) => u.alive && u.heroId === 'lanternkeeper');
            if (enemy && lk) {
              wpTested = true;
              hero.level = 9;
              hero.skillRanks = { Q: 2, W: 2, E: 2, R: 1 };
              hero.items = ['breaker_greatsword'];
              wpSys.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              ctx.applyStatus(hero.id, {
                kind: 'beast_buff',
                sourceId: hero.id,
                remainingTicks: 300,
                magnitude: 0.22,
              });
              expect(wpSys.hooks.onHeroSkillCast?.(ctx, hero, 'E')).toBe(true);

              const liveSiege = ctx.getUnit(enemy.id)!;
              liveSiege.minionArchetype = 'siege';
              liveSiege.armor = 50;
              liveSiege.maxHp = 5000;
              liveSiege.hp = 5000;
              liveSiege.shield = 0;
              liveSiege.statuses = [];
              liveSiege.pos = { x: lk.pos.x + 120, y: lk.pos.y };

              // Apply Lanternkeeper「余辉印记」via W -> empowered basic attack, then restore siege HP to 5000
              lk.mana = lk.maxMana;
              lk.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              expect(wpSys.hooks.onHeroSkillCast?.(ctx, lk, 'W', undefined, hero.id)).toBe(true);
              ctx.applyDamage({
                sourceId: lk.id,
                targetId: liveSiege.id,
                amount: lk.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: lk.pos.x, y: lk.pos.y },
              });
              expect(liveSiege.statuses.some((s) => s.kind === 'mark' && s.sourceId === lk.id)).toBe(
                true,
              );
              liveSiege.hp = 5000;

              const basePen = hero.armorPen ?? 0;
              const ePen = WINDPLUME_E_SPECIAL_ARMOR_PEN[1]!;
              const effNoE = Math.max(0, liveSiege.armor - basePen);
              const effWithE = Math.max(0, liveSiege.armor - (basePen + ePen));
              const primaryMitigated = hero.attackDamage * 1.18 * (100 / (100 + effNoE));
              const penDeltaWithBeast =
                hero.attackDamage * (100 / (100 + effWithE) - 100 / (100 + effNoE)) * 1.18;
              const hunterMitigated =
                Math.min(liveSiege.maxHp * 0.045, 85) * 1.18 * (100 / (100 + effWithE));
              // Exact additive +8% (Lanternkeeper mark) + 20% (siege_breaker) = 1.28x (NEVER 1.08 * 1.20 = 1.296x!)
              wpExpectedDelta =
                (primaryMitigated + penDeltaWithBeast + hunterMitigated) *
                (1 + LANTERNKEEPER_MARK_ALLY_DMG_AMP + SIEGE_BREAKER_BONUS_DAMAGE_RATIO);

              const hpBefore = liveSiege.hp;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: liveSiege.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                armorPen: basePen,
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              wpActualDelta = hpBefore - liveSiege.hp;
              return undefined;
            }
          }
          return wpSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    wpWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !wpTested; t += 1) {
      wpWorld.step();
    }
    expect(wpTested).toBe(true);
    expect(wpActualDelta).toBeCloseTo(wpExpectedDelta, 2);

    // Part 2: Real SimWorld — Low-HP Tidebreaker + Lanternkeeper mark + siege_breaker + beast_buff
    // + thin-shield (20 shield) shatter on normal melee minion
    const tbSys = createHeroSystem();
    let tbTested = false;
    let tbMarkedDelta = 0;
    let tbMarkedExpected = 0;
    let tbThinShieldHit1 = 0;
    let tbThinShieldHit1Expected = 0;
    let tbThinShieldHit2 = 0;
    let tbThinShieldHit2Expected = 0;

    const tbWorld = new SimWorld({
      seed: 9409,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker', 'lanternkeeper'],
      hooks: {
        ...tbSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !tbTested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            const lk = ctx.world.units.find((u) => u.alive && u.heroId === 'lanternkeeper');
            if (enemies.length >= 2 && lk) {
              tbTested = true;
              hero.items = ['breaker_greatsword'];
              tbSys.hooks.onHeroTick?.(ctx, hero);
              hero.hp = hero.maxHp * (1 - TIDEBREAKER_MAX_MISSING_HP_RATIO);
              ctx.applyStatus(hero.id, {
                kind: 'beast_buff',
                sourceId: hero.id,
                remainingTicks: 300,
                magnitude: 0.22,
              });

              const passiveMult =
                1 + TIDEBREAKER_MAX_MISSING_HP_RATIO * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO;

              // Target A: shield minion marked by Lanternkeeper (back-facing, 0 armor)
              const targetA = ctx.getUnit(enemies[0]!.id)!;
              targetA.minionArchetype = 'shield';
              targetA.armor = 0;
              targetA.maxHp = 5000;
              targetA.hp = 5000;
              targetA.shield = 0;
              targetA.statuses = [];
              targetA.pos = { x: lk.pos.x + 120, y: lk.pos.y };
              hero.pos = { x: targetA.pos.x - 40, y: targetA.pos.y };
              targetA.facing = 0;
              lk.mana = lk.maxMana;
              lk.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
              expect(tbSys.hooks.onHeroSkillCast?.(ctx, lk, 'W', undefined, hero.id)).toBe(true);
              ctx.applyDamage({
                sourceId: lk.id,
                targetId: targetA.id,
                amount: lk.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: lk.pos.x, y: lk.pos.y },
              });
              expect(targetA.statuses.some((s) => s.kind === 'mark' && s.sourceId === lk.id)).toBe(
                true,
              );
              targetA.hp = 5000;

              tbMarkedExpected =
                hero.attackDamage *
                1.18 *
                passiveMult *
                (1 + LANTERNKEEPER_MARK_ALLY_DMG_AMP + SIEGE_BREAKER_BONUS_DAMAGE_RATIO);
              const hpBeforeA = targetA.hp;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: targetA.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              tbMarkedDelta = hpBeforeA - targetA.hp;

              // Target B: normal melee minion with thin 20 shield (0 armor, unmarked)
              const targetB = ctx.getUnit(enemies[1]!.id)!;
              targetB.minionArchetype = 'melee';
              targetB.armor = 0;
              targetB.maxHp = 5000;
              targetB.hp = 5000;
              targetB.shield = 0;
              targetB.statuses = [];
              ctx.applyStatus(targetB.id, {
                kind: 'shield',
                sourceId: targetB.id,
                remainingTicks: 300,
                magnitude: 20,
              });
              // Refresh knownShieldAmounts via tick snapshot
              tbSys.hooks.onHeroSkillCast?.(ctx, hero, 'W');

              const poolBeforeB1 = targetB.hp + targetB.shield;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: targetB.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              tbThinShieldHit1 = poolBeforeB1 - (targetB.hp + targetB.shield);
              tbThinShieldHit1Expected =
                hero.attackDamage * 1.18 * passiveMult * (1 + SIEGE_BREAKER_BONUS_DAMAGE_RATIO);

              // Follow-up basic attack after thin shield shattered -> ZERO siege_breaker bonus
              const hpBeforeB2 = targetB.hp;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: targetB.id,
                amount: hero.attackDamage,
                damageType: 'physical',
                sourceKind: 'basic_attack',
                originPos: { x: hero.pos.x, y: hero.pos.y },
              });
              tbThinShieldHit2 = hpBeforeB2 - targetB.hp;
              tbThinShieldHit2Expected = hero.attackDamage * 1.18 * passiveMult;
              return undefined;
            }
          }
          return tbSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    tbWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 3 * SIM_TICK_RATE && !tbTested; t += 1) {
      tbWorld.step();
    }
    expect(tbTested).toBe(true);
    expect(tbMarkedDelta).toBeCloseTo(tbMarkedExpected, 2);
    expect(tbThinShieldHit1).toBeCloseTo(tbThinShieldHit1Expected, 2);
    expect(tbThinShieldHit2).toBeCloseTo(tbThinShieldHit2Expected, 2);
  });

  it('[P2-6b] full-HP shielded hero taking heavy hit (>=12% maxHp) + CC records seenCcStatusIds without wasting 8s CD, ignores later chip damage, and still heals on a subsequent real heavy hit once HP drops', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'ironwall',
      items: ['warden_mantle'],
    });
    const enemy = makeUnit({ id: 10, hp: 500, maxHp: 500 });
    const h = createHarness([hero, enemy], sys.hooks);

    h.setTick(100);
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const maxHp = hero.maxHp;
    hero.hp = maxHp;

    // Grant 400 shield while at full HP
    h.ctx.applyStatus(hero.id, {
      kind: 'shield',
      sourceId: hero.id,
      remainingTicks: 30,
      magnitude: 400,
    });

    // Enemy lands a 2s stun + a heavy hit (>= 12% maxHp) fully absorbed by the shield -> HP stays at maxHp!
    h.ctx.applyStatus(hero.id, {
      kind: 'stun',
      sourceId: enemy.id,
      remainingTicks: 2 * SIM_TICK_RATE,
      magnitude: 1,
    });
    h.ctx.applyDamage({
      sourceId: enemy.id,
      targetId: hero.id,
      amount: maxHp * 0.18,
      damageType: 'true',
      sourceKind: 'other',
    });
    expect(hero.hp).toBeCloseTo(maxHp, 5);
    expect(h.healLog).toHaveLength(0);

    // Wait 40 ticks so shield expires while the original 2s stun is still active (80 ticks left)
    h.advanceTicks(40);
    expect(hero.shield).toBe(0);

    // Minor 5 chip damage -> MUST NOT misfire on stale stun!
    h.ctx.applyDamage({
      sourceId: enemy.id,
      targetId: hero.id,
      amount: 5,
      damageType: 'true',
      sourceKind: 'other',
    });
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(hero.hp).toBeCloseTo(maxHp - 5, 5);
    expect(h.healLog).toHaveLength(0);

    // Still well within 8s CD window: a real unshielded heavy hit (15% maxHp) drops HP -> MUST heal 6% maxHp!
    h.advanceTicks(5);
    const heavyHit = maxHp * 0.15;
    const hpBeforeHeavy = hero.hp;
    h.ctx.applyDamage({
      sourceId: enemy.id,
      targetId: hero.id,
      amount: heavyHit,
      damageType: 'true',
      sourceKind: 'other',
    });
    expect(h.healLog).toHaveLength(1);
    expect(hero.hp).toBeCloseTo(
      hpBeforeHeavy - heavyHit + maxHp * UNYIELDING_MEND_HEAL_HP_RATIO,
      4,
    );
  });

  it('snapshots live HUD telemetry for equipped cooldown/counter item passives without mutating runtime state', () => {
    const sys = createHeroSystem();
    const hero = makeHero({
      id: 1,
      heroId: 'windplume',
      items: ['gale_recurve', 'night_stiletto', 'chronicle_codex', 'bastion_aegis', 'warden_mantle'],
    });
    const enemy = makeUnit({
      id: 10,
      hp: 3000,
      maxHp: 3000,
      minionArchetype: 'elite',
    });
    const h = createHarness([hero, enemy], sys.hooks);
    h.setTick(120);

    // 1. Fresh state: all 5 equipped passives report has*=true, ready=true, cd=0, tripleVolleyHits=0
    const s0 = sys.getItemPassivesSnapshot(hero, h.ctx.world.tick);
    expect(s0).toEqual({
      hasLifelineBastion: true,
      lifelineReady: true,
      lifelineCooldownRemainingSeconds: 0,
      hasUnyieldingMend: true,
      unyieldingReady: true,
      unyieldingCooldownRemainingSeconds: 0,
      hasSpellbladeVerse: true,
      spellbladeReady: false,
      spellbladeCooldownRemainingSeconds: 0,
      hasTripleVolley: true,
      tripleVolleyHits: 0,
      tripleVolleyInterval: TRIPLE_VOLLEY_HIT_INTERVAL,
      hasAmbushEdge: true,
      ambushReady: true,
      ambushCooldownRemainingSeconds: 0,
    });

    // 2. Basic attack -> triggers ambush_edge (6s CD) & triple_volley 1/3; cast Q -> arms spellblade (2s CD)
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: 80,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(sys.hooks.onHeroSkillCast?.(h.ctx, hero, 'Q', enemy.pos)).toBe(true);
    const s1 = sys.getItemPassivesSnapshot(hero, h.ctx.world.tick);
    expect(s1.ambushReady).toBe(false);
    expect(s1.ambushCooldownRemainingSeconds).toBeCloseTo(6, 2);
    expect(s1.tripleVolleyHits).toBe(1);
    expect(s1.spellbladeReady).toBe(true);
    expect(s1.spellbladeCooldownRemainingSeconds).toBe(0);

    // 3. Advance 1s (60 ticks), land 2nd basic attack -> consumes spellblade (starts 2s CD), advances triple_volley to 2/3, ambush 5s left
    h.advanceTicks(SIM_TICK_RATE);
    h.ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: 80,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const s2 = sys.getItemPassivesSnapshot(hero, h.ctx.world.tick);
    expect(s2.spellbladeReady).toBe(false);
    expect(s2.spellbladeCooldownRemainingSeconds).toBeCloseTo(2, 2);
    expect(s2.tripleVolleyHits).toBe(2);
    expect(s2.ambushCooldownRemainingSeconds).toBeCloseTo(5, 2);

    // 4. Take heavy hit dropping below 35% HP -> triggers both lifeline_bastion (35s CD) and unyielding_mend (8s CD)
    const bigDmg = hero.maxHp * 0.72;
    h.ctx.applyDamage({
      sourceId: enemy.id,
      targetId: hero.id,
      amount: bigDmg,
      damageType: 'true',
      sourceKind: 'skill',
    });
    const s3 = sys.getItemPassivesSnapshot(hero, h.ctx.world.tick);
    expect(s3.lifelineReady).toBe(false);
    expect(s3.lifelineCooldownRemainingSeconds).toBeCloseTo(35, 2);
    expect(s3.unyieldingReady).toBe(false);
    expect(s3.unyieldingCooldownRemainingSeconds).toBeCloseTo(8, 2);

    // 5. Empty / undefined hero & non-finite tick safe defaults
    const sEmpty = sys.getItemPassivesSnapshot(undefined, Number.NaN);
    expect(sEmpty.hasLifelineBastion).toBe(false);
    expect(sEmpty.hasTripleVolley).toBe(false);
    expect(sEmpty.lifelineCooldownRemainingSeconds).toBe(0);
  });

  it('Audit R5 BUG-2: void_prism queues fallback when stronger mr_shred expires sooner so late-window procs never evaporate (single hero & dual void_prism)', () => {
    const state = createItemPassivesRuntimeState();
    const wayweaver = makeHero({ id: 3, heroId: 'wayweaver', items: ['void_prism'] });
    const starspark = makeHero({ id: 4, heroId: 'starspark', items: ['void_prism'] });
    const boss = makeUnit({ id: 10, kind: 'boss', hp: 10000, maxHp: 10000, magicResist: 60 });
    const h = createHarness([wayweaver, starspark, boss]);
    h.setTick(240);

    // 1) Wayweaver R stronger 25% shred (mag=15) has only 30 ticks remaining; Wayweaver hits Q with void_prism (15% = 9, 180 ticks)
    boss.statuses.push({
      id: 'ww_r_shred_25',
      kind: 'mr_shred',
      sourceId: wayweaver.id,
      remainingTicks: 30,
      magnitude: 15,
    });
    onItemPassiveDamageDealt(h.ctx, wayweaver, boss, 120, 'skill', state, { armorPen: 0, magicPen: 0 });
    // Immediately after hit: MUST NOT extend 25% shred beyond 30 ticks or double-stack
    let activeShreds = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(activeShreds).toHaveLength(1);
    expect(activeShreds[0]!.magnitude).toBe(15);
    expect(activeShreds[0]!.remainingTicks).toBe(30);

    // Advance 30 ticks so 25% shred expires -> onItemPassiveTick MUST seamlessly promote void_prism 15% (mag=9) for the remaining 150 ticks!
    h.advanceTicks(30);
    onItemPassiveTick(h.ctx, wayweaver, state, 0);
    activeShreds = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(activeShreds).toHaveLength(1);
    expect(activeShreds[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(activeShreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS - 30);

    // 2) Dual-void_prism: Starspark hits with void_prism while Wayweaver's tracked 25% shred has 20 ticks left -> Starspark's 15% takes over cleanly for 160 ticks!
    boss.statuses.length = 0;
    state.shatterResistStatusByTarget.clear();
    h.setTick(500);
    boss.statuses.push({
      id: 'ww_r_shred_dual',
      kind: 'mr_shred',
      sourceId: wayweaver.id,
      remainingTicks: 20,
      magnitude: 15,
    });
    state.shatterResistStatusByTarget.set(boss.id, 'ww_r_shred_dual');
    onItemPassiveDamageDealt(h.ctx, starspark, boss, 90, 'skill', state, { armorPen: 0, magicPen: 0 });
    expect(boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)).toHaveLength(1);
    expect(boss.statuses[0]!.remainingTicks).toBe(20);

    h.advanceTicks(20);
    onItemPassiveTick(h.ctx, starspark, state, 0);
    activeShreds = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(activeShreds).toHaveLength(1);
    expect(activeShreds[0]!.sourceId).toBe(starspark.id);
    expect(activeShreds[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(activeShreds[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS - 20);
  });

  it('Audit R6-1 & R6-4: hooks.onHeroSkillCast syncs non-hero-kill level-up ranks/AP & <50% crimson_cleaver AD immediately, and selling void_prism still drains pending shatterResist fallback', () => {
    // Part 1 (R6-1): Non-hero-kill level-up (Lv3 -> Lv4) + astral_scepter & <50% HP crimson_cleaver before onHeroTick
    const sys = createHeroSystem();
    const starspark = makeHero({
      id: 1,
      heroId: 'starspark',
      level: 3,
      items: ['astral_scepter', 'crimson_cleaver'],
      skillRanks: { Q: 1, W: 1, E: 1, R: 0 },
    });
    const enemy = makeUnit({ id: 10, hp: 5000, maxHp: 5000, pos: { x: 600, y: 1000 } });
    const h = createHarness([starspark, enemy], sys.hooks);
    // Initial tick at Lv3 full HP establishes syncedHeroLevels=3, belowHalf=false
    sys.hooks.onHeroTick?.(h.ctx, starspark);
    expect(starspark.skillRanks?.Q).toBe(1);
    const lv3FullHpAd = starspark.attackDamage;

    // Simulate SimWorld.grantHeroXp (Step 5 tower kill -> Lv4 without touching skillRanks 1->2 or astral_scepter 1.18x)
    // AND enemy hit dropping hero below 50% HP right before next tick Step 2 onHeroSkillCast
    starspark.level = 4;
    starspark.hp = Math.floor(starspark.maxHp * 0.4);
    h.advanceTicks(1);
    const casted = sys.hooks.onHeroSkillCast?.(h.ctx, starspark, 'Q', enemy.pos);
    expect(casted).toBe(true);
    // Must ALREADY be synced to Lv4 (Q rank 2!) and include crimson_cleaver <50% HP +10 AD + Lv4 AD growth!
    expect(starspark.skillRanks?.Q).toBe(2);
    expect(starspark.attackDamage).toBeGreaterThan(lv3FullHpAd + 10);

    // Part 2 (R6-4): Selling sole void_prism after queuing shatterResistFallbackByTarget MUST still promote fallback via hooks.onHeroTick
    const sys2 = createHeroSystem();
    const ww = makeHero({ id: 2, heroId: 'wayweaver', level: 12, items: ['void_prism'] });
    const boss = makeUnit({ id: 20, kind: 'boss', hp: 10000, maxHp: 10000, magicResist: 60, pos: { x: 600, y: 1000 } });
    const h2 = createHarness([ww, boss], sys2.hooks);
    h2.setTick(200);
    boss.statuses.push({
      id: 'ww_r_25_sell',
      kind: 'mr_shred',
      sourceId: ww.id,
      remainingTicks: 30,
      magnitude: 15,
    });
    // Skill damage queues 15% void_prism fallback (180t) while keeping 25% shred at 30t
    h2.ctx.applyDamage({
      sourceId: ww.id,
      targetId: boss.id,
      amount: 100,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    expect(boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)).toHaveLength(1);
    // Sell void_prism immediately (hero now has 0 runtime item passives and 0 perHero state!)
    ww.items = [];
    h2.advanceTicks(30);
    sys2.hooks.onHeroTick?.(h2.ctx, ww);
    const activeAfterSell = boss.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(activeAfterSell).toHaveLength(1);
    expect(activeAfterSell[0]!.magnitude).toBeCloseTo(60 * SHATTER_RESIST_MR_SHRED_RATIO, 5);
    expect(activeAfterSell[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS - 30);
  });

  it('Audit R7-1: flushes queued void_prism fallback BEFORE Step 2 onHeroSkillCast and Step 3 delayed Lv.12 Wayweaver R expiry burst', () => {
    // Part A: Step 2 teammate skill cast on exact expiry tick must see promoted mr_shred=15 (not 0)
    const sysA = createHeroSystem();
    const wwA = makeHero({ id: 1, heroId: 'wayweaver', level: 12, items: ['void_prism'], pos: { x: 600, y: 1200 } });
    const allyMage = makeHero({ id: 2, heroId: 'starspark', level: 6, items: [], pos: { x: 600, y: 1120 } });
    const bossA = makeUnit({ id: 20, kind: 'boss', hp: 10000, maxHp: 10000, magicResist: 100, pos: { x: 600, y: 950 } });
    const hA = createHarness([wwA, allyMage, bossA], sysA.hooks);
    hA.setTick(340);
    // Simulate R 25% shred expiring at t=370 (30t remaining)
    bossA.statuses.push({
      id: 'ww_r_25_step2',
      kind: 'mr_shred',
      sourceId: wwA.id,
      remainingTicks: 30,
      magnitude: 25,
    });
    // Skill hit at t=340 queues void_prism fallback { magnitude: 15, expireTick: 520 }
    hA.ctx.applyDamage({
      sourceId: wwA.id,
      targetId: bossA.id,
      amount: 100,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    // Advance 30 ticks -> t=370 Step 1 removes ww_r_25_step2
    hA.advanceTicks(30);
    expect(bossA.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)).toHaveLength(0);

    // Step 2: allyMage casts E immediately on t=370 (before any onHeroTick!)
    let observedShredDuringStep2Cast = -1;
    const probeCtx: SimContext = {
      ...hA.ctx,
      applyDamage(req) {
        if (req.targetId === bossA.id) {
          observedShredDuringStep2Cast = bossA.statuses
            .filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)
            .reduce((acc, s) => acc + s.magnitude, 0);
        }
        return hA.ctx.applyDamage(req);
      },
    };
    expect(sysA.hooks.onHeroSkillCast?.(probeCtx, allyMage, 'E', bossA.pos)).toBe(true);
    expect(observedShredDuringStep2Cast).toBeCloseTo(15, 5);

    // Part B: Step 3 Lv.12 Wayweaver R expiry aftershock (归枢余震) at t=370 sees void_prism fallback (15), not 0
    const sysB = createHeroSystem();
    const wwB = makeHero({ id: 3, heroId: 'wayweaver', level: 12, items: ['void_prism'], pos: { x: 600, y: 1200 }, mana: 800, maxMana: 800 });
    const bossB = makeUnit({ id: 21, kind: 'boss', hp: 50000, maxHp: 50000, magicResist: 100, pos: { x: 600, y: 900 } });
    const hB = createHarness([wwB, bossB], sysB.hooks);
    hB.setTick(100);
    expect(sysB.hooks.onHeroSkillCast?.(hB.ctx, wwB, 'R', bossB.pos)).toBe(true);
    // Advance 269 ticks with onHeroTick so R 4th pulse at t=340 queues void_prism fallback (15, expireTick=520)
    for (let i = 0; i < 269; i += 1) {
      hB.advanceTicks(1);
      sysB.hooks.onHeroTick?.(hB.ctx, wwB);
    }
    // Now at t=369 -> advance 1 tick to t=370 (Step 1 clears R's 25 shred, Step 3 triggers Lv.12 R expiry burst)
    hB.advanceTicks(1);
    let expiryBurstShred = -1;
    const burstProbeCtx: SimContext = {
      ...hB.ctx,
      applyDamage(req) {
        if (req.targetId === bossB.id && req.sourceKind === 'skill') {
          expiryBurstShred = bossB.statuses
            .filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)
            .reduce((acc, s) => acc + s.magnitude, 0);
        }
        return hB.ctx.applyDamage(req);
      },
    };
    sysB.hooks.onHeroTick?.(burstProbeCtx, wwB);
    expect(expiryBurstShred).toBeCloseTo(15, 5);
  });

  it('Audit R7-2: shorter stronger void_prism mr_shred does NOT illegally extend duration of weaker longer shred (direct hit & fallback promotion)', () => {
    // Part A: Direct hit — target has same-source mr_shred(10, 210t); 1t later void_prism applies 15 for 180t -> 15@180t then fallback 10@29t
    const sysA = createHeroSystem();
    const ww = makeHero({ id: 1, heroId: 'wayweaver', level: 12, items: ['void_prism'] });
    const target = makeUnit({ id: 10, kind: 'boss', hp: 20000, maxHp: 20000, magicResist: 100 });
    const hA = createHarness([ww, target], sysA.hooks);
    hA.setTick(100);
    target.statuses.push({
      id: 'ww_passive_10',
      kind: 'mr_shred',
      sourceId: ww.id,
      remainingTicks: 210,
      magnitude: 10,
    });
    hA.advanceTicks(1); // t=101, passive rem=209 (expires at t=310)
    hA.ctx.applyDamage({
      sourceId: ww.id,
      targetId: target.id,
      amount: 100,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    const afterDirect = target.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(afterDirect).toHaveLength(1);
    expect(afterDirect[0]!.magnitude).toBeCloseTo(15, 5);
    expect(afterDirect[0]!.remainingTicks).toBe(SHATTER_RESIST_DURATION_TICKS); // 180, NOT 209!

    // Advance 180 ticks -> t=281: 15 expires, weaker 10 takes over for remaining 29 ticks (until t=310)
    hA.advanceTicks(SHATTER_RESIST_DURATION_TICKS);
    sysA.hooks.onHeroTick?.(hA.ctx, ww);
    const afterFallback = target.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(afterFallback).toHaveLength(1);
    expect(afterFallback[0]!.magnitude).toBeCloseTo(10, 5);
    expect(afterFallback[0]!.remainingTicks).toBe(29);

    // Part B: Fallback promotion collision — weaker 10 (60t, expire=330) already present when queued void_prism 15 (30t, expire=300) promotes at t=270
    const sysB = createHeroSystem();
    const wwB = makeHero({ id: 2, heroId: 'wayweaver', level: 12, items: ['void_prism'] });
    const targetB = makeUnit({ id: 11, kind: 'boss', hp: 20000, maxHp: 20000, magicResist: 100 });
    const hB = createHarness([wwB, targetB], sysB.hooks);
    hB.setTick(120);
    // R 25% shred expires at t=270 (150t left)
    targetB.statuses.push({
      id: 'ww_r_25_col',
      kind: 'mr_shred',
      sourceId: wwB.id,
      remainingTicks: 150,
      magnitude: 25,
    });
    // Skill damage at t=120 queues void_prism 15 expiring at t=300 (30t past R expiry)
    hB.ctx.applyDamage({
      sourceId: wwB.id,
      targetId: targetB.id,
      amount: 100,
      damageType: 'magic',
      sourceKind: 'skill',
    });
    hB.advanceTicks(150); // t=270, R 25% expired
    // Simulate wayweaver passive 10 (60t, expire=330) promoted first before passives flush
    targetB.statuses.push({
      id: 'ww_passive_10_col',
      kind: 'mr_shred',
      sourceId: wwB.id,
      remainingTicks: 60,
      magnitude: 10,
    });
    sysB.hooks.onHeroTick?.(hB.ctx, wwB);
    const at270 = targetB.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(at270).toHaveLength(1);
    expect(at270[0]!.magnitude).toBeCloseTo(15, 5);
    expect(at270[0]!.remainingTicks).toBe(30); // 30, NOT 60!

    hB.advanceTicks(30); // t=300 -> 15 expires, 10 resumes for remaining 30t
    sysB.hooks.onHeroTick?.(hB.ctx, wwB);
    const at300 = targetB.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(at300).toHaveLength(1);
    expect(at300[0]!.magnitude).toBeCloseTo(10, 5);
    expect(at300[0]!.remainingTicks).toBe(30);

    // Part C (HeroDiffReviewer Blocking #1): On low-MR target (MR=20 < 40), Wayweaver passive flat floor (6, expire=460)
    // is STRICTLY stronger than void_prism (20 * 0.15 = 3, expire=520); when R (14) expires at t=370, 6 MUST promote first
    // (370..460), then step down to 3 (460..520) regardless of flush ordering!
    const sysC = createHeroSystem();
    const wwC = makeHero({ id: 3, heroId: 'wayweaver', level: 12, items: ['void_prism'], pos: { x: 600, y: 1200 }, mana: 800, maxMana: 800 });
    const minionLowMr = makeUnit({ id: 12, kind: 'minion', hp: 50000, maxHp: 50000, magicResist: 20, armor: 20, pos: { x: 600, y: 950 } });
    const hC = createHarness([wwC, minionLowMr], sysC.hooks);
    hC.setTick(100);
    // t=100: Lv.12 R applies mr_shred=14 (floor) for 270t (expires t=370)
    expect(sysC.hooks.onHeroSkillCast?.(hC.ctx, wwC, 'R', minionLowMr.pos)).toBe(true);
    for (let i = 0; i < 150; i += 1) {
      hC.advanceTicks(1);
      sysC.hooks.onHeroTick?.(hC.ctx, wwC);
    }
    // t=250: Wayweaver shuttle on CC'd/slowed minion queues passive mr_shred=6 (210t -> expire=460)
    // (Casting R already armed shuttleReady; simulate top-level physical basic attack hitting slowed minion)
    minionLowMr.statuses.push({ id: 'ext_slow_c', kind: 'slow', sourceId: 99, remainingTicks: 60, magnitude: 0.2 });
    sysC.hooks.onHeroDamageDealt?.(hC.ctx, wwC, minionLowMr, 50, 'physical');
    // Advance to t=369 (R 4th pulse at t=340 queues void_prism mr_shred=3 -> expire=520)
    for (let i = 0; i < 119; i += 1) {
      hC.advanceTicks(1);
      sysC.hooks.onHeroTick?.(hC.ctx, wwC);
    }
    // t=370: R's 14 expires; flushShatterResistFallbacks runs before flushWayweaverPendingFallbacks,
    // yet stronger passive 6 MUST win for 90t (370..460), without duplicating statuses!
    hC.advanceTicks(1);
    let burstShredLowMr = -1;
    const probeCtxC: SimContext = {
      ...hC.ctx,
      applyDamage(req) {
        if (req.targetId === minionLowMr.id && req.sourceKind === 'skill') {
          burstShredLowMr = minionLowMr.statuses
            .filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)
            .reduce((acc, s) => acc + s.magnitude, 0);
        }
        return hC.ctx.applyDamage(req);
      },
    };
    sysC.hooks.onHeroTick?.(probeCtxC, wwC);
    expect(burstShredLowMr).toBeCloseTo(6, 5);
    const at370LowMr = minionLowMr.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(at370LowMr).toHaveLength(1);
    expect(at370LowMr[0]!.magnitude).toBeCloseTo(6, 5);
    expect(at370LowMr[0]!.remainingTicks).toBe(90);

    // Advance 90t to t=460 -> 6 expires, weaker void_prism 3 (refreshed to expire=550 by t=370 expiry burst, or 520 if unrefreshed) resumes seamlessly
    hC.advanceTicks(90);
    sysC.hooks.onHeroTick?.(hC.ctx, wwC);
    const at460LowMr = minionLowMr.statuses.filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0);
    expect(at460LowMr).toHaveLength(1);
    expect(at460LowMr[0]!.magnitude).toBeCloseTo(3, 5);
    expect(at460LowMr[0]!.remainingTicks).toBe(90); // t=370 expiry burst hit queued void_prism 3 until t=550 -> 550-460=90t!
  });
});
