import { describe, expect, it } from 'vitest';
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
import { createHeroSystem } from '../../heroes/hooks';
import {
  LANTERNKEEPER_W_TOWER_AS_BUFF,
  LANTERNKEEPER_W_TOWER_SHIELD_MULT,
} from '../../heroes/lanternkeeper';
import { TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS } from '../../heroes/tidebreaker';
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
  UNYIELDING_MEND_COOLDOWN_TICKS,
  UNYIELDING_MEND_HEAL_HP_RATIO,
  UNYIELDING_MEND_HEAVY_HIT_HP_RATIO,
  createItemPassivesRuntimeState,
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
    // Lv6 Lanternkeeper W rank 2 base 165 + 0.48 * 100 AP = 213; tower * 1.25 * 1.11
    const expectedTowerShield =
      (165 + 0.48 * lk.abilityPower) *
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
    const allyShieldFirst = (165 + 0.48 * lk.abilityPower) * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS);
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

    // Lv1 Lanternkeeper W (110 base + 0.48 * AP) -> tower * 1.25 * 1.11 (half censer shield bonus on towers, no 3rd AS stack on towers)
    expect(run1.towerShield).toBeCloseTo(
      (110 + 0.48 * run1.lkAp) *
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
