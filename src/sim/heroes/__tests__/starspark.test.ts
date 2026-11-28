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
import { createHeroSystem, type HeroSystem } from '../hooks';
import { syncHeroUnitStats } from '../leveling';
import {
  STARSPARK_BURN_DURATION_TICKS,
  STARSPARK_E_MANA_MAX_TARGETS,
  STARSPARK_E_MANA_PER_HIT,
  STARSPARK_MAX_BURN_STACKS,
  STARSPARK_MAX_CHAIN_DEPTH,
  STARSPARK_Q_BASE_RADIUS,
  STARSPARK_Q_DELAY_TICKS,
  STARSPARK_Q_EXPANDED_RADIUS,
  STARSPARK_R_DELAY_TICKS,
  STARSPARK_R_MINI_METEOR_DELAY_TICKS,
  STARSPARK_R_STUN_TICKS,
  STARSPARK_W_PULSE_INTERVAL_TICKS,
  STARSPARK_W_TOTAL_PULSES,
  castStarsparkSkill,
  computeStarsparkQPreview,
  createStarsparkRuntimeState,
  snapshotStarsparkRuntime,
  tickStarspark,
} from '../starspark';

function createMockRng(): SeededRng {
  return {
    seed: 20261128,
    next: () => 0.5,
    int: (min) => min,
    pick: (items) => items[0]!,
    getState: () => 1,
  };
}

function createStarsparkUnit(level = 6, pos: Vec2 = { x: 600, y: 1200 }): UnitState {
  const def = getHeroDefinition('starspark');
  const hero: UnitState = {
    id: 1,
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
    accentColor: 0xf5c443,
    name: def.name,
    heroId: 'starspark',
    silhouette: 'star',
    isPlayer: true,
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

function createEnemy(
  id: EntityId,
  pos: Vec2,
  opts: Partial<UnitState> = {},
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

function createHarness(units: UnitState[], hookSystem?: HeroSystem) {
  let tick = 100;
  let nextZoneId = 1;
  let statusSeq = 1;
  const events: SimEvent[] = [];
  const zones: ZoneEffectState[] = [];
  const damageLog: Array<DamageRequest & { dealt: number }> = [];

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
        // Mirror real SimWorld synchronous onHeroKill firing inside applyDamage!
        if (hookSystem) {
          const killer = units.find((u) => u.id === req.sourceId);
          if (killer && killer.kind === 'hero') {
            hookSystem.hooks.onHeroKill?.(ctx, killer, target, true);
          }
        }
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
      target.statuses.push({ ...effect, id: `st_${statusSeq++}` });
      events.push({
        type: 'status_applied',
        tick,
        targetId,
        kind: effect.kind,
        durationTicks: effect.remainingTicks,
      });
    },
    displaceUnit(unitId, delta) {
      const u = units.find((unit) => unit.id === unitId);
      if (!u) return;
      u.pos.x = Math.max(16, Math.min(1200 - 16, u.pos.x + delta.x));
      u.pos.y = Math.max(16, Math.min(1800 - 16, u.pos.y + delta.y));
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
    getTick: () => tick,
    setTick: (t: number) => {
      tick = t;
    },
    stepTicks(n: number, hero: UnitState, state: ReturnType<typeof createStarsparkRuntimeState>) {
      for (let i = 0; i < n; i += 1) {
        tick += 1;
        tickStarspark(ctx, hero, state);
      }
    },
    stepHookTicks(n: number, hero: UnitState, sys: HeroSystem) {
      for (let i = 0; i < n; i += 1) {
        tick += 1;
        sys.hooks.onHeroTick?.(ctx, hero);
      }
    },
  };
}

describe('Starspark (观星焚烬·星火术士) unit kit', () => {
  it('Q 星弧爆裂 detonates after 0.25s at 115px normally, and expands to 155px when hitting an already-burning enemy', () => {
    const hero = createStarsparkUnit(4, { x: 600, y: 1200 });
    const centerEnemy = createEnemy(10, { x: 600, y: 920 }, { hp: 2000, maxHp: 2000 });
    const ringEnemy = createEnemy(11, { x: 745, y: 920 }, { hp: 2000, maxHp: 2000 });
    const h = createHarness([hero, centerEnemy, ringEnemy]);
    const state = createStarsparkRuntimeState();

    expect(castStarsparkSkill(h.ctx, hero, 'Q', state, 0, 0, { x: 600, y: 920 })).toBe(true);
    expect(h.damageLog).toHaveLength(0);
    h.stepTicks(STARSPARK_Q_DELAY_TICKS, hero, state);
    expect(state.lastQExpanded).toBe(false);
    expect(h.damageLog.some((d) => d.targetId === 10)).toBe(true);
    expect(h.damageLog.some((d) => d.targetId === 11)).toBe(false);
    expect(state.burnTargets.get(10)?.stacks).toBe(1);
    expect(h.zones.some((z) => z.label === '星弧爆裂' && z.radius === STARSPARK_Q_BASE_RADIUS)).toBe(true);

    hero.skillCooldownTicks!.Q = 0;
    h.damageLog.length = 0;
    expect(castStarsparkSkill(h.ctx, hero, 'Q', state, 0, 0, { x: 600, y: 920 })).toBe(true);
    h.stepTicks(STARSPARK_Q_DELAY_TICKS, hero, state);
    expect(state.lastQExpanded).toBe(true);
    expect(h.damageLog.some((d) => d.targetId === 10)).toBe(true);
    expect(h.damageLog.some((d) => d.targetId === 11)).toBe(true);
    expect(state.burnTargets.get(10)?.stacks).toBe(2);
    expect(state.burnTargets.get(11)?.stacks).toBe(1);
    expect(h.zones.some((z) => z.label === '星弧扩爆' && z.radius === STARSPARK_Q_EXPANDED_RADIUS)).toBe(true);
  });

  it('W 炽焰星轨 lays a 400x120 scorched trail for 4s that pulses 9 times, slows 25% without duplicating slow/burn statuses, and ramps 星灼 to 3 stacks', () => {
    const hero = createStarsparkUnit(4, { x: 600, y: 1300 });
    const inTrail = createEnemy(10, { x: 600, y: 1050 }, { hp: 3000, maxHp: 3000 });
    const outside = createEnemy(11, { x: 740, y: 1050 }, { hp: 3000, maxHp: 3000 });
    const h = createHarness([hero, inTrail, outside]);
    const state = createStarsparkRuntimeState();

    expect(castStarsparkSkill(h.ctx, hero, 'W', state, 0, 0, { x: 600, y: 900 })).toBe(true);
    expect(h.damageLog.filter((d) => d.targetId === 10)).toHaveLength(1);
    expect(inTrail.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.25)).toBe(true);

    h.stepTicks(STARSPARK_W_PULSE_INTERVAL_TICKS * STARSPARK_W_TOTAL_PULSES, hero, state);
    const hits = h.damageLog.filter((d) => d.targetId === 10);
    expect(hits).toHaveLength(STARSPARK_W_TOTAL_PULSES);
    expect(hits.every((d) => d.sourceKind === 'dot')).toBe(true);
    expect(h.damageLog.some((d) => d.targetId === 11)).toBe(false);
    const totalDealt = hits.reduce((sum, d) => sum + d.dealt, 0);
    expect(totalDealt).toBeCloseTo(165 + 0.72 * hero.abilityPower, 3);
    expect(state.burnTargets.get(10)?.stacks).toBe(STARSPARK_MAX_BURN_STACKS);
    expect(inTrail.statuses.filter((s) => s.kind === 'burn')).toHaveLength(1);
    expect(inTrail.statuses.filter((s) => s.kind === 'slow')).toHaveLength(1);
  });

  it('E 聚星折跃 pulls minions (resisting boss/beast), refunds 14 (Lv2) / 20 (Lv9) mana per hit capped at 5 enemies', () => {
    // Lv2 Rank 1: 14 mana/hit, boss & beast resist pull while still taking damage & counting for mana
    const heroLv2 = createStarsparkUnit(2, { x: 600, y: 1200 });
    heroLv2.mana = 200;
    const center = { x: 600, y: 950 };
    const boss = createEnemy(10, { x: 710, y: 950 }, { kind: 'boss', hp: 5000, maxHp: 5000 });
    const beast = createEnemy(11, { x: 490, y: 950 }, { kind: 'beast', hp: 5000, maxHp: 5000 });
    const hLv2 = createHarness([heroLv2, boss, beast]);
    const stLv2 = createStarsparkRuntimeState();
    expect(castStarsparkSkill(hLv2.ctx, heroLv2, 'E', stLv2, 0, 0, center)).toBe(true);
    expect(boss.pos.x).toBe(710);
    expect(beast.pos.x).toBe(490);
    expect(stLv2.lastEManaRestored).toBe(2 * STARSPARK_E_MANA_PER_HIT[0]!);

    // Lv9 Rank 2: 7 enemies -> pulls all minions & caps refund at 5 * 20 = 100 mana
    const hero = createStarsparkUnit(9, { x: 600, y: 1200 });
    hero.mana = 200;
    const enemies = Array.from({ length: 7 }, (_, i) => {
      const ang = (i * Math.PI * 2) / 7;
      return createEnemy(20 + i, {
        x: center.x + Math.cos(ang) * 130,
        y: center.y + Math.sin(ang) * 130,
      });
    });
    const h = createHarness([hero, ...enemies]);
    const state = createStarsparkRuntimeState();

    expect(castStarsparkSkill(h.ctx, hero, 'E', state, 0, 0, center)).toBe(true);
    for (const e of enemies) {
      expect(Math.hypot(e.pos.x - center.x, e.pos.y - center.y)).toBeLessThan(70);
    }
    const expectedRefund = STARSPARK_E_MANA_MAX_TARGETS * STARSPARK_E_MANA_PER_HIT[1]!;
    expect(state.lastEManaRestored).toBe(expectedRefund);
    expect(hero.mana).toBeCloseTo(200 - 75 + expectedRefund, 4);
  });

  it('R 陨星天坠 impacts after 0.85s with 1.2s stun + 3-stack 星灼 + 3s crater; Lv6 spawns 0 mini-meteors, Lv12 scatters 3', () => {
    // Lv6 Rank 1: NO mini-meteors
    const heroLv6 = createStarsparkUnit(6, { x: 600, y: 1300 });
    const targetLv6 = createEnemy(10, { x: 600, y: 920 }, { hp: 2500, maxHp: 2500 });
    const h6 = createHarness([heroLv6, targetLv6]);
    const st6 = createStarsparkRuntimeState();
    expect(castStarsparkSkill(h6.ctx, heroLv6, 'R', st6, 0, 0, { x: 600, y: 920 })).toBe(true);
    h6.stepTicks(STARSPARK_R_DELAY_TICKS, heroLv6, st6);
    expect(st6.pendingMeteors).toHaveLength(0);
    expect(st6.craters).toHaveLength(1);

    // Lv12 Rank 2: 3 mini-meteors scattered around impact
    const hero = createStarsparkUnit(12, { x: 600, y: 1300 });
    const center = { x: 600, y: 920 };
    const mainTarget = createEnemy(10, { x: 600, y: 920 }, { hp: 2500, maxHp: 2500 });
    const miniTarget = createEnemy(11, { x: 830, y: 920 }, { hp: 2500, maxHp: 2500 });
    const h = createHarness([hero, mainTarget, miniTarget]);
    const state = createStarsparkRuntimeState();

    expect(castStarsparkSkill(h.ctx, hero, 'R', state, 0, 0, center)).toBe(true);
    expect(h.damageLog).toHaveLength(0);

    h.stepTicks(STARSPARK_R_DELAY_TICKS, hero, state);
    expect(
      h.events.some(
        (ev) =>
          ev.type === 'status_applied' &&
          ev.targetId === 10 &&
          ev.kind === 'stun' &&
          ev.durationTicks === STARSPARK_R_STUN_TICKS,
      ),
    ).toBe(true);
    expect(state.burnTargets.get(10)?.stacks).toBe(STARSPARK_MAX_BURN_STACKS);
    expect(state.craters).toHaveLength(1);
    expect(state.pendingMeteors).toHaveLength(3);

    const miniHitsBefore = h.damageLog.filter((d) => d.targetId === 11).length;
    h.stepTicks(STARSPARK_R_MINI_METEOR_DELAY_TICKS, hero, state);
    expect(h.damageLog.filter((d) => d.targetId === 11).length).toBeGreaterThan(miniHitsBefore);
    expect(state.burnTargets.get(11)?.stacks).toBe(1);

    const mainHitsAtImpact = h.damageLog.filter((d) => d.targetId === 10).length;
    h.stepTicks(3 * SIM_TICK_RATE, hero, state);
    expect(h.damageLog.filter((d) => d.targetId === 10).length).toBeGreaterThan(mainHitsAtImpact);
    expect(state.craters).toHaveLength(0);
  });

  it('Passive 余烬星链 detonates EXACTLY ONCE on synchronous skill kill, handles final burn tick T+240, and enforces STARSPARK_MAX_CHAIN_DEPTH without next-tick retrigger', () => {
    // 1) Synchronous SimWorld-style skill kill (applyDamage -> onHeroKill -> inline check) MUST detonate EXACTLY ONCE!
    const sys1 = createHeroSystem();
    const hero1 = createStarsparkUnit(6, { x: 600, y: 1200 });
    const victim = createEnemy(10, { x: 600, y: 950 }, { hp: 2000, maxHp: 2000 });
    const bystander = createEnemy(11, { x: 670, y: 950 }, { hp: 2000, maxHp: 2000 });
    const h1 = createHarness([hero1, victim, bystander], sys1);

    // Apply 2 stacks via Q twice (with bystander temporarily away), then kill victim with E (3rd stack + lethal!)
    bystander.pos.x = 950;
    sys1.hooks.onHeroSkillCast?.(h1.ctx, hero1, 'Q', { x: 600, y: 950 });
    h1.stepHookTicks(STARSPARK_Q_DELAY_TICKS, hero1, sys1);
    hero1.skillCooldownTicks!.Q = 0;
    sys1.hooks.onHeroSkillCast?.(h1.ctx, hero1, 'Q', { x: 600, y: 950 });
    h1.stepHookTicks(STARSPARK_Q_DELAY_TICKS, hero1, sys1);

    // Place bystander at x=655 (185px from E vortex x=470 -> outside E's 165+16=181px radius,
    // yet 135px from pulled victim at ~x=520 -> squarely inside 140+16=156px chain radius!)
    bystander.pos.x = 655;
    victim.hp = 50; // E deals >50 magic damage, synchronously triggering onHeroKill inside applyDamage!
    const bystanderHitsBefore = h1.damageLog.filter((d) => d.targetId === 11).length;
    sys1.hooks.onHeroSkillCast?.(h1.ctx, hero1, 'E', { x: 470, y: 950 });
    expect(victim.alive).toBe(false);
    // Victim exploded EXACTLY ONCE (not twice!)
    expect(sys1.getStarsparkSnapshot(hero1.id).chainDetonationCount).toBe(1);
    expect(h1.zones.filter((z) => z.label === '余烬星链')).toHaveLength(1);
    expect(h1.damageLog.filter((d) => d.targetId === 11).length - bystanderHitsBefore).toBe(1);

    // 2) Final 8th burn DoT tick at exact T + 240 triggers detonation (off-by-one regression)
    const sys2 = createHeroSystem();
    const hero2 = createStarsparkUnit(6, { x: 600, y: 1200 });
    const dotVictim = createEnemy(20, { x: 600, y: 950 }, { hp: 2000, maxHp: 2000 });
    const dotNeighbor = createEnemy(21, { x: 680, y: 950 }, { hp: 2000, maxHp: 2000 });
    const h2 = createHarness([hero2, dotVictim, dotNeighbor], sys2);

    // Stack 3 via R impact at tick T
    sys2.hooks.onHeroSkillCast?.(h2.ctx, hero2, 'R', { x: 600, y: 950 });
    h2.stepHookTicks(STARSPARK_R_DELAY_TICKS, hero2, sys2);
    const burnAppliedTick = h2.getTick();
    // Advance to exact expiresTick = burnAppliedTick + 240 and simulate fatal 8th DoT tick
    h2.setTick(burnAppliedTick + STARSPARK_BURN_DURATION_TICKS);
    dotVictim.hp = 0;
    dotVictim.alive = false;
    sys2.hooks.onHeroKill?.(h2.ctx, hero2, dotVictim, true);
    expect(sys2.getStarsparkSnapshot(hero2.id, h2.getTick()).chainDetonationCount).toBe(1);
    expect(dotNeighbor.hp).toBeLessThan(2000);

    // 3) Chain recursion cap (STARSPARK_MAX_CHAIN_DEPTH = 6) enforced across synchronous onHeroKill AND does NOT re-trigger next tick!
    const sys3 = createHeroSystem();
    const hero3 = createStarsparkUnit(12, { x: 600, y: 1200 });
    // Line of 9 sturdy enemies spaced 80px apart (all within 140px chain radius of predecessor)
    const line = Array.from({ length: 9 }, (_, i) =>
      createEnemy(30 + i, { x: 200 + i * 80, y: 950 }, { hp: 5000, maxHp: 5000 }),
    );
    const h3 = createHarness([hero3, ...line], sys3);
    // Apply full 3 stacks to all 9 enemies via 3 non-lethal R impacts across the line
    for (const cx of [280, 520, 760]) {
      hero3.mana = hero3.maxMana;
      hero3.skillCooldownTicks!.R = 0;
      sys3.hooks.onHeroSkillCast?.(h3.ctx, hero3, 'R', { x: cx, y: 950 });
    }
    h3.stepHookTicks(STARSPARK_R_DELAY_TICKS, hero3, sys3);
    expect(line.every((e) => e.alive)).toBe(true);
    // Set each enemy to 10 HP at 80px spacing so each detonation kills the next in a synchronous daisy chain
    for (let i = 0; i < line.length; i += 1) {
      line[i]!.pos = { x: 200 + i * 80, y: 950 };
      line[i]!.hp = 10;
    }
    // Kill line[0] externally -> synchronous cascade MUST cap at STARSPARK_MAX_CHAIN_DEPTH (6), never exploding all 9
    line[0]!.hp = 0;
    line[0]!.alive = false;
    sys3.hooks.onHeroKill?.(h3.ctx, hero3, line[0]!, true);
    const countAfterCascade = sys3.getStarsparkSnapshot(hero3.id, h3.getTick()).chainDetonationCount;
    expect(countAfterCascade).toBe(STARSPARK_MAX_CHAIN_DEPTH);

    // Stepping subsequent ticks MUST NOT re-detonate the depth-capped corpses!
    h3.stepHookTicks(5, hero3, sys3);
    expect(sys3.getStarsparkSnapshot(hero3.id, h3.getTick()).chainDetonationCount).toBe(
      STARSPARK_MAX_CHAIN_DEPTH,
    );

    // 4) onMatchReset cleans all state completely
    sys3.hooks.onMatchReset?.();
    const afterReset = sys3.getStarsparkSnapshot(hero3.id);
    expect(afterReset.chainDetonationCount).toBe(0);
    expect(afterReset.burningEnemyCount).toBe(0);
  });

  it('computeStarsparkQPreview predicts 115px vs 155px burn expansion, hit targets, and 3-stack chain-primed enemies 1:1', () => {
    const hero = createStarsparkUnit(6, { x: 600, y: 1200 });
    const innerEnemy = createEnemy(10, { x: 600, y: 920 }, { hp: 2000, maxHp: 2000 });
    const outerEnemy = createEnemy(11, { x: 745, y: 920 }, { hp: 2000, maxHp: 2000 }); // 145px away (>115, <=155+16)
    const farEnemy = createEnemy(12, { x: 850, y: 920 }, { hp: 2000, maxHp: 2000 });
    const units = [hero, innerEnemy, outerEnemy, farEnemy];

    // 1) No burn yet -> stays at 115px base radius, only hits innerEnemy (projected 1 stack)
    const basePreview = computeStarsparkQPreview(hero, units, { x: 600, y: 920 }, 1200, 1800, {});
    expect(basePreview.willExpand).toBe(false);
    expect(basePreview.effectiveRadius).toBe(STARSPARK_Q_BASE_RADIUS);
    expect(basePreview.hitTargetIds).toEqual([10]);
    expect(basePreview.chainPrimedTargetIds).toEqual([]);
    expect(basePreview.projectedStacksByTarget[10]).toBe(1);

    // 2) Inner enemy already at 2 stacks of 星灼 -> expands to 155px, catches outerEnemy, and flags innerEnemy as 3-stack chain-primed!
    const expandedPreview = computeStarsparkQPreview(
      hero,
      units,
      { x: 600, y: 920 },
      1200,
      1800,
      { 10: 2 },
    );
    expect(expandedPreview.willExpand).toBe(true);
    expect(expandedPreview.effectiveRadius).toBe(STARSPARK_Q_EXPANDED_RADIUS);
    expect(expandedPreview.hitTargetIds).toEqual([10, 11]);
    expect(expandedPreview.chainPrimedTargetIds).toEqual([10]);
    expect(expandedPreview.projectedStacksByTarget[10]).toBe(3);
    expect(expandedPreview.projectedStacksByTarget[11]).toBe(1);

    // 3) Snapshot exposes live burnStacksByTarget map and closes the 2nd-cast expansion loop 1:1
    const h = createHarness(units);
    const st = createStarsparkRuntimeState();
    expect(castStarsparkSkill(h.ctx, hero, 'Q', st, 0, 0, { x: 600, y: 920 })).toBe(true);
    h.stepTicks(STARSPARK_Q_DELAY_TICKS, hero, st);
    const snap = snapshotStarsparkRuntime(st, h.getTick());
    expect(snap.burnStacksByTarget?.[10]).toBe(1);
    expect(snap.burnStacksByTarget?.[11]).toBeUndefined();

    // Enemy just beyond 380px center-range (390px, still < 380 + radius) MUST NOT be auto-locked when targetPos is omitted
    const edgeOutEnemy = createEnemy(16, { x: 600, y: 810 }, { radius: 20, hp: 2000, maxHp: 2000 });
    const edgeOutPreview = computeStarsparkQPreview(hero, [hero, edgeOutEnemy], undefined, 1200, 1800, {});
    expect(edgeOutPreview.center.y).toBeCloseTo(1200 - 380 * 0.7, 3);

    // 4) Undefined targetPos (HUD smart-cast) resolves to nearest enemy in 380px range 1:1 with castStarsparkSkill('Q')
    const offAxisEnemy = createEnemy(15, { x: 780, y: 1180 }, { hp: 2000, maxHp: 2000 }); // 181px east of hero (off facing=-PI/2)
    const offAxisPreview = computeStarsparkQPreview(
      hero,
      [hero, innerEnemy, outerEnemy, offAxisEnemy],
      undefined,
      1200,
      1800,
      snap.burnStacksByTarget,
    );
    expect(offAxisPreview.center).toEqual({ x: 780, y: 1180 });
    expect(offAxisPreview.hitTargetIds).toContain(15);

    // 2nd Q using live snap.burnStacksByTarget without targetPos auto-locks nearest burning innerEnemy & expands to 155px hitting outerEnemy(11)!
    hero.skillCooldownTicks!.Q = 0;
    const secondPreview = computeStarsparkQPreview(
      hero,
      units,
      undefined,
      1200,
      1800,
      snap.burnStacksByTarget,
    );
    expect(secondPreview.center).toEqual({ x: 600, y: 920 });
    expect(secondPreview.willExpand).toBe(true);
    expect(secondPreview.effectiveRadius).toBe(STARSPARK_Q_EXPANDED_RADIUS);
    expect(secondPreview.hitTargetIds).toEqual([10, 11]);

    expect(castStarsparkSkill(h.ctx, hero, 'Q', st, 0, 0, undefined)).toBe(true);
    h.stepTicks(STARSPARK_Q_DELAY_TICKS, hero, st);
    expect(st.lastQExpanded).toBe(true);
    const snapAfterSecond = snapshotStarsparkRuntime(st, h.getTick());
    expect(snapAfterSecond.burnStacksByTarget?.[10]).toBe(2);
    expect(snapAfterSecond.burnStacksByTarget?.[11]).toBe(1);
  });
});
