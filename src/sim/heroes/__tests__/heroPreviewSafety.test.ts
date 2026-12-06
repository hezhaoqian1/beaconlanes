import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type SeededRng,
  type SimContext,
  type SimEvent,
  type SimWorldView,
  type StatusEffect,
  type UnitState,
} from '../../contracts';
import {
  computeDuskbellEPreview,
  computeDuskbellQPreview,
  computeDuskbellRPreview,
  computeDuskbellWPreview,
} from '../duskbell';
import {
  STARSPARK_Q_DELAY_TICKS,
  STARSPARK_R_DELAY_TICKS,
  castStarsparkSkill,
  createStarsparkRuntimeState,
  tickStarspark,
} from '../starspark';
import {
  castTidebreakerSkill,
  createTidebreakerRuntimeState,
  onTidebreakerBasicAttack,
  tickTidebreaker,
} from '../tidebreaker';
import {
  computeWayweaverEPreview,
  computeWayweaverQPreview,
  computeWayweaverRPreview,
  computeWayweaverWPreview,
} from '../wayweaver';
import {
  castWindplumeSkill,
  createWindplumeRuntimeState,
  onWindplumeBasicAttack,
} from '../windplume';

function makeUnit(overrides: Partial<UnitState> & { id: EntityId }): UnitState {
  return {
    kind: 'minion',
    team: 'enemy',
    lane: 'mid',
    pos: { x: 600, y: 800 },
    vel: { x: 0, y: 0 },
    facing: 0,
    radius: 16,
    hp: 5000,
    maxHp: 5000,
    shield: 0,
    mana: 500,
    maxMana: 500,
    attackDamage: 60,
    abilityPower: 0,
    armor: 0,
    magicResist: 0,
    attackSpeed: 1,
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

function makeHero(
  heroId: UnitState['heroId'],
  overrides: Partial<UnitState> = {},
): UnitState {
  return makeUnit({
    id: 1,
    kind: 'hero',
    team: 'ally',
    heroId,
    isPlayer: true,
    level: 12,
    hp: 2000,
    maxHp: 2000,
    mana: 1000,
    maxMana: 1000,
    attackDamage: 100,
    abilityPower: 100,
    attackRange: 300,
    radius: 20,
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 3, W: 3, E: 2, R: 2 },
    items: [],
    ...overrides,
  });
}

function createMockContext(unitsList: UnitState[]) {
  const units = new Map<EntityId, UnitState>(unitsList.map((u) => [u.id, u]));
  const damageRequests: DamageRequest[] = [];
  const events: SimEvent[] = [];
  let tick = 100;
  let statusSeq = 1;
  let entitySeq = 9000;

  const rng: SeededRng = {
    seed: 1,
    next: () => 0.5,
    int: (min) => min,
    pick: <T,>(items: readonly T[]) => items[0]!,
    getState: () => 1,
  };

  const ctx: SimContext = {
    get world(): SimWorldView {
      return {
        seed: 1,
        tick,
        phase: 'wave',
        wave: 1,
        maxWaves: 20,
        phaseRemainingTicks: 600,
        mapWidth: 1200,
        mapHeight: 1800,
        activeLanes: ['mid'],
        laneWaypoints: { left: [], mid: [], right: [] },
        beaconId: 999,
        playerHeroId: 1,
        units: Array.from(units.values()),
        projectiles: [],
        zones: [],
        economy: {
          gold: 0,
          totalEarned: 0,
          lastWaveInterest: 0,
          kills: 0,
          lastHits: 0,
        },
      };
    },
    rng,
    applyDamage(req: DamageRequest): number {
      damageRequests.push({ ...req });
      if (!Number.isFinite(req.amount) || req.amount <= 0) {
        return 0;
      }
      const target = units.get(req.targetId);
      if (!target || !target.alive || target.hp <= 0) {
        return 0;
      }
      const dealt = Math.min(target.hp, req.amount);
      target.hp -= dealt;
      return dealt;
    },
    applyHeal(_sourceId, targetId, amount): number {
      const target = units.get(targetId);
      if (!target || !target.alive || !Number.isFinite(amount) || amount <= 0) return 0;
      const gain = Math.min(target.maxHp - target.hp, amount);
      target.hp += gain;
      return gain;
    },
    applyStatus(targetId, effect: Omit<StatusEffect, 'id'>): void {
      const target = units.get(targetId);
      if (!target || !target.alive) return;
      target.statuses.push({ ...effect, id: `st_${statusSeq++}` });
    },
    spawnProjectile: () => entitySeq++,
    spawnZone: () => entitySeq++,
    getUnit: (id) => units.get(id),
    getUnitsInRadius(center, radius, team) {
      const rSq = radius * radius;
      return Array.from(units.values()).filter((u) => {
        if (!u.alive || (team && u.team !== team)) return false;
        const dx = u.pos.x - center.x;
        const dy = u.pos.y - center.y;
        return dx * dx + dy * dy <= rSq;
      });
    },
    addGold: () => {},
    emitEvent: (ev) => events.push(ev),
  };

  return {
    ctx,
    damageRequests,
    advanceTick(n = 1) {
      tick += n;
    },
  };
}

describe('Audit R6-3: hero skill cast AD/AP safeNonNegative & dead-hero preview guards', () => {
  it('Starspark Q/W/E/R casts clamp NaN and negative abilityPower to 0 (never NaN or reduced base damage)', () => {
    const def = getHeroDefinition('starspark');
    for (const badAp of [Number.NaN, -80]) {
      const hero = makeHero('starspark', {
        pos: { x: 600, y: 1000 },
        abilityPower: badAp,
      });
      const enemy = makeUnit({ id: 10, pos: { x: 600, y: 850 }, hp: 50000, maxHp: 50000 });
      const { ctx, damageRequests, advanceTick } = createMockContext([hero, enemy]);
      const state = createStarsparkRuntimeState();

      // Q orb (detonates after STARSPARK_Q_DELAY_TICKS)
      expect(castStarsparkSkill(ctx, hero, 'Q', state, 0, 0, enemy.pos)).toBe(true);
      advanceTick(STARSPARK_Q_DELAY_TICKS);
      tickStarspark(ctx, hero, state);
      const qHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(qHit, `Starspark Q hit for AP=${badAp}`).toBeDefined();
      expect(qHit!.amount).toBeCloseTo(def.skills.Q.baseValues[2]!, 4);

      // W scorched trail (immediate pulse 0 uses sourceKind: 'dot')
      damageRequests.length = 0;
      expect(castStarsparkSkill(ctx, hero, 'W', state, 0, 0, enemy.pos)).toBe(true);
      const wHit = damageRequests.find(
        (r) => r.targetId === enemy.id && (r.sourceKind === 'dot' || r.sourceKind === 'skill'),
      );
      expect(wHit, `Starspark W hit for AP=${badAp}`).toBeDefined();
      expect(wHit!.amount).toBeCloseTo(def.skills.W.baseValues[2]! / 7, 4);

      // E gravity vortex
      damageRequests.length = 0;
      expect(castStarsparkSkill(ctx, hero, 'E', state, 0, 0, enemy.pos)).toBe(true);
      const eHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(eHit, `Starspark E hit for AP=${badAp}`).toBeDefined();
      expect(eHit!.amount).toBeCloseTo(def.skills.E.baseValues[1]!, 4);

      // R meteor impact (detonates after STARSPARK_R_DELAY_TICKS)
      damageRequests.length = 0;
      expect(castStarsparkSkill(ctx, hero, 'R', state, 0, 0, enemy.pos)).toBe(true);
      advanceTick(STARSPARK_R_DELAY_TICKS);
      tickStarspark(ctx, hero, state);
      const rHit = damageRequests.find(
        (r) => r.targetId === enemy.id && r.sourceKind === 'skill' && r.amount >= def.skills.R.baseValues[1]! - 1,
      );
      expect(rHit, `Starspark R hit for AP=${badAp}`).toBeDefined();
      expect(rHit!.amount).toBeCloseTo(def.skills.R.baseValues[1]!, 4);
    }
  });

  it('Tidebreaker Q1/Q2/W-counter/E/R casts & passive basic-attack clamp NaN and negative attackDamage to 0', () => {
    const def = getHeroDefinition('tidebreaker');
    for (const badAd of [Number.NaN, -80]) {
      const hero = makeHero('tidebreaker', {
        pos: { x: 600, y: 1000 },
        hp: 2000,
        maxHp: 2000,
        attackDamage: badAd,
      });
      const enemy = makeUnit({ id: 10, pos: { x: 600, y: 900 }, hp: 50000, maxHp: 50000 });
      const { ctx, damageRequests, advanceTick } = createMockContext([hero, enemy]);
      const state = createTidebreakerRuntimeState();

      // Q1 -> opens Q2 window
      expect(castTidebreakerSkill(ctx, hero, 'Q', state, 0, 0, enemy.pos)).toBe(true);
      const q1Hit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(q1Hit, `Tidebreaker Q1 hit for AD=${badAd}`).toBeDefined();
      expect(q1Hit!.amount).toBeCloseTo(def.skills.Q.baseValues[2]!, 4);

      // Q2 follow-up slash
      damageRequests.length = 0;
      enemy.pos = { x: hero.pos.x, y: hero.pos.y - 80 };
      expect(castTidebreakerSkill(ctx, hero, 'Q', state, 0, 0, enemy.pos)).toBe(true);
      const q2Hit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(q2Hit, `Tidebreaker Q2 hit for AD=${badAd}`).toBeDefined();
      expect(q2Hit!.amount).toBeCloseTo(def.skills.Q.baseValues[2]!, 4);

      // W counter burst after 1.5s stance (keep corrupted AD right before firing counter burst)
      damageRequests.length = 0;
      expect(castTidebreakerSkill(ctx, hero, 'W', state, 0, 0)).toBe(true);
      const wTicks = Math.round((def.skills.W.duration?.[2] ?? 1.5) * SIM_TICK_RATE);
      for (let i = 0; i < wTicks; i += 1) {
        advanceTick(1);
        hero.attackDamage = badAd;
        tickTidebreaker(ctx, hero, state);
      }
      const wHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(wHit, `Tidebreaker W counter burst for AD=${badAd}`).toBeDefined();
      expect(wHit!.amount).toBeCloseTo(def.skills.W.baseValues[2]!, 4);

      // E chain
      damageRequests.length = 0;
      hero.attackDamage = badAd;
      expect(castTidebreakerSkill(ctx, hero, 'E', state, 0, 0, enemy.pos)).toBe(true);
      const eHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(eHit, `Tidebreaker E hit for AD=${badAd}`).toBeDefined();
      expect(eHit!.amount).toBeCloseTo(def.skills.E.baseValues[1]!, 4);

      // R wave
      damageRequests.length = 0;
      hero.attackDamage = badAd;
      expect(castTidebreakerSkill(ctx, hero, 'R', state, 0, 0, enemy.pos)).toBe(true);
      const rHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(rHit, `Tidebreaker R hit for AD=${badAd}`).toBeDefined();
      expect(rHit!.amount).toBeCloseTo(def.skills.R.baseValues[1]!, 4);

      // Low-HP passive basic attack delta never emits NaN
      damageRequests.length = 0;
      hero.hp = 600;
      hero.attackDamage = badAd;
      const baOutcome = onTidebreakerBasicAttack(ctx, hero, enemy, state, 0);
      expect(Number.isFinite(baOutcome.passiveBonusDamageDealt)).toBe(true);
      expect(baOutcome.passiveBonusDamageDealt).toBe(0);
    }
  });

  it('Windplume Q/W/R casts & basic-attack piercing/E-penDelta clamp NaN and negative attackDamage to 0', () => {
    const def = getHeroDefinition('windplume');
    for (const badAd of [Number.NaN, -80]) {
      const hero = makeHero('windplume', {
        pos: { x: 600, y: 1000 },
        attackDamage: badAd,
        attackRange: 315,
      });
      const enemy = makeUnit({
        id: 10,
        pos: { x: 600, y: 920 },
        hp: 50000,
        maxHp: 50000,
        armor: 60,
        flying: true,
      });
      const { ctx, damageRequests } = createMockContext([hero, enemy]);
      const state = createWindplumeRuntimeState();

      // Q arrow fan
      expect(castWindplumeSkill(ctx, hero, 'Q', state, 0, 0, enemy.pos)).toBe(true);
      const qHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(qHit, `Windplume Q hit for AD=${badAd}`).toBeDefined();
      expect(qHit!.amount).toBeCloseTo(def.skills.Q.baseValues[2]!, 4);

      // W cyclone
      damageRequests.length = 0;
      hero.attackDamage = badAd;
      hero.pos = { x: 600, y: 1000 };
      enemy.pos = { x: 600, y: 950 };
      expect(castWindplumeSkill(ctx, hero, 'W', state, 0, 0, { x: 600, y: 1200 })).toBe(true);
      const wHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(wHit, `Windplume W hit for AD=${badAd}`).toBeDefined();
      expect(wHit!.amount).toBeCloseTo(def.skills.W.baseValues[2]!, 4);

      // R lance
      damageRequests.length = 0;
      hero.attackDamage = badAd;
      hero.pos = { x: 600, y: 1000 };
      enemy.pos = { x: 600, y: 800 };
      expect(castWindplumeSkill(ctx, hero, 'R', state, 0, 0, enemy.pos)).toBe(true);
      const rHit = damageRequests.find((r) => r.targetId === enemy.id && r.sourceKind === 'skill');
      expect(rHit, `Windplume R hit for AD=${badAd}`).toBeDefined();
      // Flying target receives +20% bonus
      expect(rHit!.amount).toBeCloseTo(def.skills.R.baseValues[1]! * 1.2, 4);

      // E buff + 4th-hit piercing shot never emit NaN damage requests
      damageRequests.length = 0;
      expect(castWindplumeSkill(ctx, hero, 'E', state, 0, 0)).toBe(true);
      state.attackCounter = 3;
      hero.attackDamage = badAd;
      const baOutcome = onWindplumeBasicAttack(ctx, hero, enemy, state, 0);
      expect(baOutcome.triggeredPiercingShot).toBe(true);
      expect(damageRequests.length).toBeGreaterThan(0);
      expect(damageRequests.every((r) => Number.isFinite(r.amount) && r.amount >= 0)).toBe(true);
    }
  });

  it('Duskbell and Wayweaver Q/W/E/R previews return empty target sets when hero is dead', () => {
    const allyHero = makeHero('ironwall', { id: 2, pos: { x: 620, y: 980 }, hp: 1000, maxHp: 1000 });
    const allyTower = makeUnit({ id: 3, kind: 'tower', team: 'ally', pos: { x: 580, y: 1020 } });
    const enemyA = makeUnit({ id: 10, pos: { x: 600, y: 900 }, minionArchetype: 'bomber' });
    const enemyB = makeUnit({ id: 11, pos: { x: 620, y: 900 }, kind: 'boss', flying: true });

    const deadDuskbell = makeHero('duskbell', {
      id: 1,
      alive: false,
      hp: 0,
      pos: { x: 600, y: 1000 },
    });
    const duskUnits = [deadDuskbell, allyHero, allyTower, enemyA, enemyB];
    const dq = computeDuskbellQPreview(deadDuskbell, enemyA.pos, duskUnits);
    const dw = computeDuskbellWPreview(deadDuskbell, duskUnits);
    const de = computeDuskbellEPreview(deadDuskbell, enemyA.pos, duskUnits);
    const dr = computeDuskbellRPreview(deadDuskbell, enemyA.pos, duskUnits);

    expect(dq.hitEnemyIds).toEqual([]);
    expect(dq.shredEnemyIds).toEqual([]);
    expect(dw.allyHeroIds).toEqual([]);
    expect(dw.sharedTowerId).toBeNull();
    expect(dw.slowedEnemyIds).toEqual([]);
    expect(dw.selfShieldAmount).toBe(0);
    expect(de.hitEnemyIds).toEqual([]);
    expect(de.priorityInterruptTargetIds).toEqual([]);
    expect(dr.stunnedEnemyIds).toEqual([]);
    expect(dr.protectedAllyIds).toEqual([]);
    expect(dr.pulseTotalDamage).toBe(0);
    expect(dr.expiryBurstDamage).toBe(0);
    expect(dr.expiryAllyShieldAmount).toBe(0);

    const deadWayweaver = makeHero('wayweaver', {
      id: 1,
      alive: false,
      hp: 0,
      pos: { x: 600, y: 1000 },
    });
    const wwUnits = [deadWayweaver, allyHero, allyTower, enemyA, enemyB];
    const wq = computeWayweaverQPreview(deadWayweaver, wwUnits, enemyA.pos);
    const ww = computeWayweaverWPreview(deadWayweaver, wwUnits, enemyA.pos);
    const we = computeWayweaverEPreview(deadWayweaver, wwUnits, enemyA.pos);
    const wr = computeWayweaverRPreview(deadWayweaver, wwUnits, enemyA.pos);

    expect(wq.hitEnemyIds).toEqual([]);
    expect(wq.willTriggerRally).toBe(false);
    expect(wq.rallyAllyIds).toEqual([]);
    expect(ww.hitEnemyIds).toEqual([]);
    expect(ww.armorShredEnemyIds).toEqual([]);
    expect(ww.allyUnitIds).toEqual([]);
    expect(ww.allyTowerIds).toEqual([]);
    expect(we.hitEnemyIds).toEqual([]);
    expect(we.pullableEnemyIds).toEqual([]);
    expect(we.pullPreviews).toEqual([]);
    expect(wr.hitEnemyIds).toEqual([]);
    expect(wr.allyUnitIds).toEqual([]);
    expect(wr.allyTowerIds).toEqual([]);
    expect(wr.pulseTotalDamage).toBe(0);
    expect(wr.expiryBurstDamage).toBe(0);
  });

  it('Audit R7-8b: Windplume E penDelta ignores negative and NaN armor_shred / damage_reduction statuses (matches combat.ts)', () => {
    const hero = makeHero('windplume', {
      id: 1,
      level: 9,
      attackDamage: 100,
      mana: 400,
      maxMana: 400,
      pos: { x: 600, y: 1000 },
    });
    const cleanFlyer = makeUnit({
      id: 10,
      flying: true,
      armor: 60,
      hp: 5000,
      maxHp: 5000,
      pos: { x: 600, y: 820 },
    });
    const negDrFlyer = makeUnit({
      id: 11,
      flying: true,
      armor: 60,
      hp: 5000,
      maxHp: 5000,
      pos: { x: 600, y: 820 },
      statuses: [
        { id: 'bad_dr', kind: 'damage_reduction', sourceId: 99, remainingTicks: 60, magnitude: -0.5 },
        { id: 'bad_shred', kind: 'armor_shred', sourceId: 99, remainingTicks: 60, magnitude: -40 },
      ],
    });
    const nanDrFlyer = makeUnit({
      id: 12,
      flying: true,
      armor: 60,
      hp: 5000,
      maxHp: 5000,
      pos: { x: 600, y: 820 },
      statuses: [
        { id: 'nan_dr', kind: 'damage_reduction', sourceId: 99, remainingTicks: 60, magnitude: Number.NaN },
        { id: 'nan_shred', kind: 'armor_shred', sourceId: 99, remainingTicks: 60, magnitude: Number.NaN },
      ],
    });

    const measurePenDelta = (target: UnitState): number => {
      const h = createMockContext([hero, target]);
      const state = createWindplumeRuntimeState();
      hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
      hero.mana = hero.maxMana;
      expect(castWindplumeSkill(h.ctx, hero, 'E', state, 0, 0)).toBe(true);
      let recordedDelta = 0;
      onWindplumeBasicAttack(
        h.ctx,
        hero,
        target,
        state,
        0,
        undefined,
        (_tid, dealt) => {
          recordedDelta += dealt;
        },
      );
      return recordedDelta;
    };

    const baseline = measurePenDelta(cleanFlyer);
    expect(baseline).toBeGreaterThan(0);
    expect(measurePenDelta(negDrFlyer)).toBeCloseTo(baseline, 5);
    expect(measurePenDelta(nanDrFlyer)).toBeCloseTo(baseline, 5);
  });
});
