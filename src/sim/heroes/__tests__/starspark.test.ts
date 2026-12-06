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
import { SimWorld } from '../../core/world';
import { createHeroSystem, type HeroSystem } from '../hooks';
import { getXpToNextLevel, syncHeroUnitStats } from '../leveling';
import {
  STARSPARK_BURN_DURATION_TICKS,
  STARSPARK_CHAIN_FLASH_TICKS,
  STARSPARK_E_MANA_MAX_TARGETS,
  STARSPARK_E_MANA_PER_HIT,
  STARSPARK_E_PULL_MAX_DISTANCE,
  STARSPARK_E_PULL_RATIO,
  STARSPARK_E_RADIUS,
  STARSPARK_E_REFUND_FLASH_TICKS,
  STARSPARK_MAX_BURN_STACKS,
  STARSPARK_MAX_CHAIN_DEPTH,
  STARSPARK_Q_BASE_RADIUS,
  STARSPARK_Q_DELAY_TICKS,
  STARSPARK_Q_EXPANDED_RADIUS,
  STARSPARK_R_CRATER_DURATION_TICKS,
  STARSPARK_R_CRATER_PULSE_AP_RATIO,
  STARSPARK_R_CRATER_PULSE_BASE,
  STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
  STARSPARK_R_DELAY_TICKS,
  STARSPARK_R_MINI_METEOR_DAMAGE_RATIO,
  STARSPARK_R_MINI_METEOR_DELAY_TICKS,
  STARSPARK_R_MINI_METEOR_OFFSET,
  STARSPARK_R_MINI_METEOR_RADIUS,
  STARSPARK_R_RADIUS,
  STARSPARK_R_STUN_TICKS,
  STARSPARK_W_HALF_WIDTH,
  STARSPARK_W_PULSE_INTERVAL_TICKS,
  STARSPARK_W_RANGE,
  STARSPARK_W_TOTAL_PULSES,
  castStarsparkSkill,
  computeStarsparkEPreview,
  computeStarsparkQPreview,
  computeStarsparkRPreview,
  computeStarsparkWPreview,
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
      if (target.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
        return 0;
      }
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

  it('W 炽焰星轨 lays a 400x120 scorched trail for 3s that pulses 7 times, slows 15% without duplicating slow/burn statuses, and ramps 星灼 to 3 stacks', () => {
    const hero = createStarsparkUnit(4, { x: 600, y: 1300 });
    const inTrail = createEnemy(10, { x: 600, y: 1050 }, { hp: 3000, maxHp: 3000 });
    const outside = createEnemy(11, { x: 740, y: 1050 }, { hp: 3000, maxHp: 3000 });
    const h = createHarness([hero, inTrail, outside]);
    const state = createStarsparkRuntimeState();

    expect(castStarsparkSkill(h.ctx, hero, 'W', state, 0, 0, { x: 600, y: 900 })).toBe(true);
    expect(h.damageLog.filter((d) => d.targetId === 10)).toHaveLength(1);
    expect(inTrail.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.15)).toBe(true);

    h.stepTicks(STARSPARK_W_PULSE_INTERVAL_TICKS * STARSPARK_W_TOTAL_PULSES, hero, state);
    const hits = h.damageLog.filter((d) => d.targetId === 10);
    expect(hits).toHaveLength(STARSPARK_W_TOTAL_PULSES);
    expect(hits.every((d) => d.sourceKind === 'dot')).toBe(true);
    expect(h.damageLog.some((d) => d.targetId === 11)).toBe(false);
    const totalDealt = hits.reduce((sum, d) => sum + d.dealt, 0);
    expect(totalDealt).toBeCloseTo(83 + 0.37 * hero.abilityPower, 3);
    expect(state.burnTargets.get(10)?.stacks).toBe(STARSPARK_MAX_BURN_STACKS);
    expect(inTrail.statuses.filter((s) => s.kind === 'burn')).toHaveLength(1);
    expect(inTrail.statuses.filter((s) => s.kind === 'slow')).toHaveLength(1);
  });

  it('E 聚星折跃 pulls minions (resisting boss/beast), refunds 10 (Lv2) / 15 (Lv9) mana per hit capped at 5 enemies', () => {
    // Lv2 Rank 1: 10 mana/hit, boss & beast resist pull while still taking damage & counting for mana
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

    // Lv9 Rank 2: 7 enemies -> pulls all minions & caps refund at 5 * 15 = 75 mana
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

  it('R 陨星天坠 impacts after 0.85s with 0.75s stun + 3-stack 星灼 + 2s crater; Lv6 spawns 0 mini-meteors, Lv12 scatters 3', () => {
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
    h.stepTicks(STARSPARK_R_CRATER_DURATION_TICKS, hero, state);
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

  it('computes 1:1 W/E/R tactical previews honoring burn-stack priming, E pull clamping & mana cap, R Lv6 vs Lv12 mini-meteors, and NaN/invuln/beast/control guards', () => {
    const hero = createStarsparkUnit(12, { x: 600, y: 1200 });
    const playBounds = { minX: 460, maxX: 740, minY: 137, maxY: 1680 };

    // ── 1) W preview: 400x120 corridor, burn-stack priming, invulnerable & dormant-beast guards, live hit parity ──
    const wBurn2 = createEnemy(10, { x: 600, y: 1000 }, { hp: 3000, maxHp: 3000 });
    const wBurn1 = createEnemy(11, { x: 650, y: 900 }, { hp: 3000, maxHp: 3000 }); // dist 50 <= 60+16
    const wOutside = createEnemy(12, { x: 700, y: 900 }, { hp: 3000, maxHp: 3000 }); // dist 100 > 60+16
    const wInvuln = createEnemy(13, { x: 600, y: 1050 }, {
      hp: 3000,
      maxHp: 3000,
      statuses: [{ id: 'inv_w', kind: 'invulnerable', sourceId: 13, remainingTicks: 120, magnitude: 1 }],
    });
    const wDead = createEnemy(14, { x: 600, y: 1020 }, { alive: false, hp: 0 });
    const dormantBeast = createEnemy(15, { x: 600, y: 950 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    });
    const wUnits = [hero, wBurn2, wBurn1, wOutside, wInvuln, wDead, dormantBeast];
    const wBurns = { 10: 2, 11: 1 };

    const wPrevPlayer = computeStarsparkWPreview(
      hero,
      wUnits,
      { x: 600, y: 800 },
      1200,
      1800,
      wBurns,
    );
    expect(wPrevPlayer.canCast).toBe(true);
    expect(wPrevPlayer.blockedByControl).toBe(false);
    expect(wPrevPlayer.startPos).toEqual({ x: 600, y: 1200 });
    expect(wPrevPlayer.endPos).toEqual({ x: 600, y: 1200 - STARSPARK_W_RANGE });
    expect(wPrevPlayer.halfWidth).toBe(STARSPARK_W_HALF_WIDTH);
    expect(wPrevPlayer.durationSeconds).toBe(3);
    expect(wPrevPlayer.hitTargetIds).toEqual([10, 11, 15]);
    expect(wPrevPlayer.willReachMaxBurnTargetIds).toEqual([10]);
    const expectedWTotal = 116 + 0.37 * hero.abilityPower;
    expect(wPrevPlayer.totalTrailDamage).toBeCloseTo(expectedWTotal, 4);
    expect(wPrevPlayer.damagePerPulse).toBeCloseTo(expectedWTotal / STARSPARK_W_TOTAL_PULSES, 4);

    // Companion hero MUST skip dormant neutral beast in W preview 1:1 with beastGuard
    const companionHero = { ...hero, isPlayer: false };
    const wPrevComp = computeStarsparkWPreview(
      companionHero,
      wUnits,
      { x: 600, y: 800 },
      1200,
      1800,
      wBurns,
    );
    expect(wPrevComp.hitTargetIds).toEqual([10, 11]);

    // Live castStarsparkSkill('W') hits the EXACT same target IDs as computeStarsparkWPreview
    const wHarness = createHarness(wUnits);
    const wState = createStarsparkRuntimeState();
    expect(castStarsparkSkill(wHarness.ctx, hero, 'W', wState, 0, 0, { x: 600, y: 800 })).toBe(true);
    const liveWHitIds = Array.from(new Set(wHarness.damageLog.map((d) => d.targetId))).sort(
      (a, b) => a - b,
    );
    expect(liveWHitIds).toEqual(wPrevPlayer.hitTargetIds);

    // ── 2) E preview: unlock gate, pull clamping to playBounds, boss/beast/tower resistance, mana cap ──
    const heroLv1 = createStarsparkUnit(1, { x: 600, y: 1200 });
    const eLv1Prev = computeStarsparkEPreview(heroLv1, [heroLv1, wBurn2], { x: 600, y: 950 });
    expect(eLv1Prev.unlocked).toBe(false);
    expect(eLv1Prev.canCast).toBe(false);

    const heroLv2 = createStarsparkUnit(2, { x: 600, y: 1200 });
    const heroLv9 = createStarsparkUnit(9, { x: 600, y: 1200 });
    const vortexAim = { x: 760, y: 1000 }; // inside 360px range (dist ~256px)
    const ePullClamped = createEnemy(20, { x: 700, y: 1000 }); // pulled +43.2px east -> raw 743.2 -> clamped to 740-16=724!
    const ePullCapped = createEnemy(21, { x: 600, y: 1000 }); // dist 160 -> pull min(125, 115.2) = 115.2 -> 715.2 (inside bounds)
    const eNearCenter = createEnemy(22, { x: 755, y: 1000 }); // dist 5 <= 10 -> stays at fromPos
    const eBoss = createEnemy(23, { x: 700, y: 950 }, { kind: 'boss', hp: 5000, maxHp: 5000 });
    const eTower = createEnemy(24, { x: 700, y: 1050 }, { kind: 'tower', hp: 3000, maxHp: 3000 });
    const eExtra1 = createEnemy(25, { x: 720, y: 960 });
    const eExtra2 = createEnemy(26, { x: 720, y: 1040 });
    const eInvuln = createEnemy(27, { x: 740, y: 1000 }, {
      statuses: [{ id: 'inv_e', kind: 'invulnerable', sourceId: 27, remainingTicks: 60, magnitude: 1 }],
    });
    const eUnits = [
      heroLv9,
      ePullClamped,
      ePullCapped,
      eNearCenter,
      eBoss,
      eTower,
      eExtra1,
      eExtra2,
      eInvuln,
    ];
    const ePrevLv9 = computeStarsparkEPreview(
      heroLv9,
      eUnits,
      vortexAim,
      1200,
      1800,
      playBounds,
      { 20: 2, 23: 3, 21: 1 },
    );
    expect(ePrevLv9.unlocked).toBe(true);
    expect(ePrevLv9.canCast).toBe(true);
    expect(ePrevLv9.center).toEqual(vortexAim);
    expect(ePrevLv9.radius).toBe(STARSPARK_E_RADIUS);
    // 7 valid enemies hit (invulnerable 27 excluded), mana refund strictly capped at 5 * 15 = 75
    expect(ePrevLv9.hitTargetIds).toEqual([20, 21, 22, 23, 24, 25, 26]);
    expect(ePrevLv9.expectedManaRefund).toBe(
      STARSPARK_E_MANA_MAX_TARGETS * STARSPARK_E_MANA_PER_HIT[1]!,
    );
    expect(ePrevLv9.expectedDamage).toBeCloseTo(88 + 0.34 * heroLv9.abilityPower, 4);
    expect(ePrevLv9.willTriggerMaxBurnTargetIds).toEqual([20, 23]);
    // Boss (23) and Tower (24) resist pull -> omitted from pullPreviews
    expect(ePrevLv9.pullPreviews.map((p) => p.targetId)).toEqual([20, 21, 22, 25, 26]);
    const clampedPull = ePrevLv9.pullPreviews.find((p) => p.targetId === 20)!;
    expect(clampedPull.toPos.x).toBe(playBounds.maxX - ePullClamped.radius); // 724
    const normalPull = ePrevLv9.pullPreviews.find((p) => p.targetId === 21)!;
    const expectedPull21 = Math.min(STARSPARK_E_PULL_MAX_DISTANCE, 160 * STARSPARK_E_PULL_RATIO);
    expect(normalPull.toPos.x).toBeCloseTo(600 + expectedPull21, 4);
    const staticPull = ePrevLv9.pullPreviews.find((p) => p.targetId === 22)!;
    expect(staticPull.toPos).toEqual(staticPull.fromPos);

    // Lv2 Rank 1 mana cap = 5 * 10 = 50
    const ePrevLv2 = computeStarsparkEPreview(heroLv2, eUnits, vortexAim, 1200, 1800, playBounds);
    expect(ePrevLv2.expectedManaRefund).toBe(
      STARSPARK_E_MANA_MAX_TARGETS * STARSPARK_E_MANA_PER_HIT[0]!,
    );

    // ── 3) R preview: Lv5 locked, Lv6 0 mini-meteors, Lv12 3 deterministic mini-meteors (0°/120°/240°) ──
    const heroLv5 = createStarsparkUnit(5, { x: 600, y: 1200 });
    const heroLv6 = createStarsparkUnit(6, { x: 600, y: 1200 });
    const rCenter = { x: 600, y: 800 }; // 400px north (<= 460 range)
    const rPrimaryTarget = createEnemy(30, { x: 600, y: 820 }, { hp: 3000, maxHp: 3000 });
    // Place mini-only target at 0° mini-meteor outer rim: x = 600 + 235 = 835 (> 210+16=226 primary, <= 145+105+16=266 mini[0])
    const rMiniOnlyTarget = createEnemy(31, { x: 835, y: 800 }, { hp: 3000, maxHp: 3000 });
    const rInvuln = createEnemy(32, { x: 600, y: 800 }, {
      statuses: [{ id: 'inv_r', kind: 'invulnerable', sourceId: 32, remainingTicks: 100, magnitude: 1 }],
    });
    const rUnits = [hero, rPrimaryTarget, rMiniOnlyTarget, rInvuln];

    const rPrevLv5 = computeStarsparkRPreview(heroLv5, rUnits, rCenter);
    expect(rPrevLv5.unlocked).toBe(false);
    expect(rPrevLv5.canCast).toBe(false);
    expect(rPrevLv5.spawnsMiniMeteors).toBe(false);
    expect(rPrevLv5.miniMeteors).toEqual([]);
    expect(rPrevLv5.miniMeteorDamage).toBe(0);

    const rPrevLv6 = computeStarsparkRPreview(heroLv6, rUnits, rCenter);
    expect(rPrevLv6.unlocked).toBe(true);
    expect(rPrevLv6.canCast).toBe(true);
    expect(rPrevLv6.spawnsMiniMeteors).toBe(false);
    expect(rPrevLv6.miniMeteors).toHaveLength(0);
    expect(rPrevLv6.primaryHitTargetIds).toEqual([30]);
    expect(rPrevLv6.totalUniqueHitTargetIds).toEqual([30]);
    expect(rPrevLv6.primaryDamage).toBeCloseTo(180 + 0.66 * heroLv6.abilityPower, 4);
    expect(rPrevLv6.miniMeteorDamage).toBe(0);
    const expectedCraterPulses = Math.floor(
      STARSPARK_R_CRATER_DURATION_TICKS / STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
    );
    expect(rPrevLv6.craterTotalDamage).toBeCloseTo(
      expectedCraterPulses *
        (STARSPARK_R_CRATER_PULSE_BASE + STARSPARK_R_CRATER_PULSE_AP_RATIO * heroLv6.abilityPower),
      4,
    );

    const rPrevLv12 = computeStarsparkRPreview(hero, rUnits, rCenter, 1200, 1800, { 31: 2 });
    expect(rPrevLv12.primaryRadius).toBe(STARSPARK_R_RADIUS);
    expect(rPrevLv12.delaySeconds).toBeCloseTo(0.85, 2);
    expect(rPrevLv12.spawnsMiniMeteors).toBe(true);
    expect(rPrevLv12.miniMeteors).toHaveLength(3);
    expect(rPrevLv12.miniMeteors[0]!.pos.x).toBeCloseTo(
      rCenter.x + STARSPARK_R_MINI_METEOR_OFFSET,
      4,
    );
    expect(rPrevLv12.miniMeteors[0]!.pos.y).toBeCloseTo(rCenter.y, 4);
    expect(rPrevLv12.miniMeteors[0]!.radius).toBe(STARSPARK_R_MINI_METEOR_RADIUS);
    expect(rPrevLv12.miniMeteors[1]!.pos.x).toBeCloseTo(
      rCenter.x + Math.cos((2 * Math.PI) / 3) * STARSPARK_R_MINI_METEOR_OFFSET,
      4,
    );
    expect(rPrevLv12.miniMeteors[2]!.pos.y).toBeCloseTo(
      rCenter.y + Math.sin((4 * Math.PI) / 3) * STARSPARK_R_MINI_METEOR_OFFSET,
      4,
    );
    expect(rPrevLv12.primaryHitTargetIds).toEqual([30]);
    expect(rPrevLv12.miniMeteors[0]!.hitTargetIds).toEqual([31]);
    expect(rPrevLv12.totalUniqueHitTargetIds).toEqual([30, 31]);
    expect(rPrevLv12.chainPrimedTargetIds).toEqual([30, 31]); // 30 via primary 3-stack, 31 via 2 + 1 = 3!
    expect(rPrevLv12.primaryDamage).toBeCloseTo(270 + 0.66 * hero.abilityPower, 4);
    expect(rPrevLv12.miniMeteorDamage).toBeCloseTo(
      rPrevLv12.primaryDamage * STARSPARK_R_MINI_METEOR_DAMAGE_RATIO,
      4,
    );

    // Near eastern map edge: 0° mini-meteor clamps to mapWidth - 24 (matching resolveMeteorImpact pad=24)
    const edgeHero = createStarsparkUnit(12, { x: 1050, y: 900 });
    const edgeR = computeStarsparkRPreview(edgeHero, [edgeHero], { x: 1180, y: 900 }, 1200, 1800);
    expect(edgeR.miniMeteors[0]!.pos.x).toBe(1200 - 24);

    // ── 4) Control locks & NaN / corrupt input guards across Q/W/E/R ──
    const stunnedHero = createStarsparkUnit(12, { x: 600, y: 1200 });
    stunnedHero.statuses.push({
      id: 'st_lock',
      kind: 'stun',
      sourceId: 99,
      remainingTicks: 30,
      magnitude: 1,
    });
    expect(computeStarsparkWPreview(stunnedHero, wUnits).blockedByControl).toBe(true);
    expect(computeStarsparkWPreview(stunnedHero, wUnits).canCast).toBe(false);
    expect(computeStarsparkEPreview(stunnedHero, eUnits).blockedByControl).toBe(true);
    expect(computeStarsparkEPreview(stunnedHero, eUnits).canCast).toBe(false);
    expect(computeStarsparkRPreview(stunnedHero, rUnits).blockedByControl).toBe(true);
    expect(computeStarsparkRPreview(stunnedHero, rUnits).canCast).toBe(false);

    const corruptHero = createStarsparkUnit(12, { x: Number.NaN, y: Number.POSITIVE_INFINITY });
    corruptHero.abilityPower = Number.NaN;
    corruptHero.hp = Number.NaN;
    const corruptEnemy = createEnemy(99, { x: Number.NaN, y: 900 }, { radius: Number.NaN });
    const corruptBounds = { minX: Number.NaN, maxX: 740, minY: 100, maxY: 500 };

    const qNan = computeStarsparkQPreview(
      corruptHero,
      [corruptHero, corruptEnemy, wBurn2],
      { x: Number.NaN, y: 900 },
      Number.NaN,
      -10,
      { 10: Number.NaN },
    );
    expect(Number.isFinite(qNan.center.x)).toBe(true);
    expect(Number.isFinite(qNan.center.y)).toBe(true);
    expect(qNan.hitTargetIds).toEqual([]);

    const wNan = computeStarsparkWPreview(
      corruptHero,
      [corruptHero, corruptEnemy, wBurn2],
      undefined,
      Number.NaN,
      0,
    );
    expect(wNan.canCast).toBe(false);
    expect(Number.isFinite(wNan.startPos.x)).toBe(true);
    expect(Number.isFinite(wNan.endPos.y)).toBe(true);
    expect(Number.isFinite(wNan.totalTrailDamage)).toBe(true);
    expect(wNan.hitTargetIds).toEqual([]);

    const eNan = computeStarsparkEPreview(
      corruptHero,
      [corruptHero, corruptEnemy, ePullClamped],
      { x: Number.POSITIVE_INFINITY, y: 1000 },
      Number.NaN,
      Number.NaN,
      corruptBounds,
    );
    expect(eNan.canCast).toBe(false);
    expect(Number.isFinite(eNan.center.x)).toBe(true);
    expect(Number.isFinite(eNan.expectedDamage)).toBe(true);
    expect(eNan.expectedManaRefund).toBe(0);
    expect(eNan.hitTargetIds).toEqual([]);

    const rNan = computeStarsparkRPreview(
      corruptHero,
      [corruptHero, corruptEnemy, rPrimaryTarget],
      undefined,
      Number.NaN,
      Number.NaN,
    );
    expect(rNan.canCast).toBe(false);
    expect(Number.isFinite(rNan.center.x)).toBe(true);
    expect(Number.isFinite(rNan.primaryDamage)).toBe(true);
    expect(Number.isFinite(rNan.craterTotalDamage)).toBe(true);
    expect(rNan.totalUniqueHitTargetIds).toEqual([]);
  });

  it('tracks optional HUD telemetry timers (chain flash without off-by-one, E refund flash, trail/meteor/crater countdowns) and clears transient flashes on death', () => {
    // Empty snapshot defaults all optional telemetry fields cleanly to 0
    const emptySnap = snapshotStarsparkRuntime(undefined);
    expect(emptySnap.lastChainDetonationCount).toBe(0);
    expect(emptySnap.chainFlashRemainingSeconds).toBe(0);
    expect(emptySnap.activeMeteorCountdownSeconds).toBe(0);
    expect(emptySnap.activeTrailRemainingSeconds).toBe(0);
    expect(emptySnap.activeCraterRemainingSeconds).toBe(0);
    expect(emptySnap.eRefundFlashRemainingSeconds).toBe(0);

    const hero = createStarsparkUnit(12, { x: 600, y: 1200 });
    const victim1 = createEnemy(10, { x: 600, y: 950 }, { hp: 3000, maxHp: 3000 });
    const victim2 = createEnemy(11, { x: 640, y: 950 }, { hp: 3000, maxHp: 3000 });
    const h = createHarness([hero, victim1, victim2]);
    const state = createStarsparkRuntimeState();

    // 1) E refund flash: 2 hits at Lv12 -> +30 mana, 2.2s flash window; lastEManaRestored preserved after flash expires
    expect(castStarsparkSkill(h.ctx, hero, 'E', state, 0, 0, { x: 600, y: 950 })).toBe(true);
    const snapAfterE = snapshotStarsparkRuntime(state, h.getTick());
    expect(snapAfterE.lastEManaRestored).toBe(30);
    expect(snapAfterE.eRefundFlashRemainingSeconds).toBeCloseTo(
      STARSPARK_E_REFUND_FLASH_TICKS / SIM_TICK_RATE,
      2,
    );
    h.stepTicks(STARSPARK_E_REFUND_FLASH_TICKS, hero, state);
    const snapAfterEExpire = snapshotStarsparkRuntime(state, h.getTick());
    expect(snapAfterEExpire.eRefundFlashRemainingSeconds).toBe(0);
    expect(snapAfterEExpire.lastEManaRestored).toBe(30);

    // 2) W scorched trail countdown: 3.0s -> 2.0s after 60 ticks -> 0s after expiry
    expect(castStarsparkSkill(h.ctx, hero, 'W', state, 0, 0, { x: 600, y: 800 })).toBe(true);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeTrailRemainingSeconds).toBeCloseTo(
      3.0,
      2,
    );
    h.stepTicks(SIM_TICK_RATE, hero, state);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeTrailRemainingSeconds).toBeCloseTo(
      2.0,
      2,
    );
    h.stepTicks(2 * SIM_TICK_RATE, hero, state);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeTrailRemainingSeconds).toBe(0);

    // 3) R primary meteor countdown (0.85s -> 0.35s -> 0 on impact even while Lv12 mini-meteors remain) & 2.0s crater countdown
    hero.mana = hero.maxMana;
    expect(castStarsparkSkill(h.ctx, hero, 'R', state, 0, 0, { x: 600, y: 950 })).toBe(true);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeMeteorCountdownSeconds).toBeCloseTo(
      0.85,
      2,
    );
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeCraterRemainingSeconds).toBe(0);
    h.stepTicks(30, hero, state);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeMeteorCountdownSeconds).toBeCloseTo(
      0.35,
      2,
    );
    h.stepTicks(STARSPARK_R_DELAY_TICKS - 30, hero, state);
    const snapImpact = snapshotStarsparkRuntime(state, h.getTick());
    expect(snapImpact.pendingMeteorCount).toBe(3); // Lv12 mini-meteors still pending
    expect(snapImpact.activeMeteorCountdownSeconds).toBe(0); // Only primary meteor counts
    expect(snapImpact.activeCraterRemainingSeconds).toBeCloseTo(2.0, 2);
    h.stepTicks(SIM_TICK_RATE, hero, state);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeCraterRemainingSeconds).toBeCloseTo(
      1.0,
      2,
    );
    h.stepTicks(SIM_TICK_RATE, hero, state);
    expect(snapshotStarsparkRuntime(state, h.getTick()).activeCraterRemainingSeconds).toBe(0);

    // 4) Chain detonation flash triggered inside tickStarspark pending Q orb starts at EXACT full 2.2s (no off-by-one!)
    //    and accumulates across cascades without duplicating the '余烬星链' zone
    const vChain1 = createEnemy(50, { x: 600, y: 950 }, { hp: 3000, maxHp: 3000 });
    const vChain2 = createEnemy(51, { x: 650, y: 950 }, { hp: 3000, maxHp: 3000 });
    const hChain = createHarness([hero, vChain1, vChain2]);
    const stChain = createStarsparkRuntimeState();
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    hero.mana = hero.maxMana;
    // Stack 3 via R impact on both sturdy enemies
    expect(castStarsparkSkill(hChain.ctx, hero, 'R', stChain, 0, 0, { x: 600, y: 950 })).toBe(true);
    hChain.stepTicks(STARSPARK_R_DELAY_TICKS + STARSPARK_R_MINI_METEOR_DELAY_TICKS + 185, hero, stChain);
    // Re-apply burn via Q twice so both are fresh 3-stack and low HP for a synchronized 2-chain Q detonation
    hero.skillCooldownTicks.Q = 0;
    hero.mana = hero.maxMana;
    expect(castStarsparkSkill(hChain.ctx, hero, 'Q', stChain, 0, 0, { x: 600, y: 950 })).toBe(true);
    hChain.stepTicks(STARSPARK_Q_DELAY_TICKS, hero, stChain);
    vChain1.hp = 40;
    vChain2.hp = 40;
    hChain.zones.length = 0;
    hero.skillCooldownTicks.Q = 0;
    hero.mana = hero.maxMana;
    expect(castStarsparkSkill(hChain.ctx, hero, 'Q', stChain, 0, 0, { x: 600, y: 950 })).toBe(true);
    hChain.stepTicks(STARSPARK_Q_DELAY_TICKS, hero, stChain);
    const snapChain = snapshotStarsparkRuntime(stChain, hChain.getTick());
    expect(snapChain.chainDetonationCount).toBe(2);
    expect(snapChain.lastChainDetonationCount).toBe(2);
    expect(snapChain.chainFlashRemainingSeconds).toBeCloseTo(
      STARSPARK_CHAIN_FLASH_TICKS / SIM_TICK_RATE,
      2,
    );
    expect(hChain.zones.filter((z) => z.label === '余烬星链')).toHaveLength(2);
    // After flash expires, lastChainDetonationCount resets to 0 while total chainDetonationCount persists
    hChain.stepTicks(STARSPARK_CHAIN_FLASH_TICKS, hero, stChain);
    const snapChainExpired = snapshotStarsparkRuntime(stChain, hChain.getTick());
    expect(snapChainExpired.chainFlashRemainingSeconds).toBe(0);
    expect(snapChainExpired.lastChainDetonationCount).toBe(0);
    expect(snapChainExpired.chainDetonationCount).toBe(2);

    // 5) Hero death clears transient flash counters cleanly
    const vDeath = createEnemy(60, { x: 600, y: 950 }, { hp: 3000, maxHp: 3000 });
    const hDeath = createHarness([hero, vDeath]);
    const stDeath = createStarsparkRuntimeState();
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    hero.mana = hero.maxMana;
    expect(castStarsparkSkill(hDeath.ctx, hero, 'E', stDeath, 0, 0, { x: 600, y: 950 })).toBe(true);
    stDeath.chainFlashTicks = STARSPARK_CHAIN_FLASH_TICKS;
    stDeath.lastChainDetonationCount = 3;
    expect(snapshotStarsparkRuntime(stDeath, hDeath.getTick()).eRefundFlashRemainingSeconds).toBeGreaterThan(0);
    expect(snapshotStarsparkRuntime(stDeath, hDeath.getTick()).chainFlashRemainingSeconds).toBeGreaterThan(0);

    hero.alive = false;
    hero.hp = 0;
    hDeath.stepTicks(1, hero, stDeath);
    const snapDead = snapshotStarsparkRuntime(stDeath, hDeath.getTick());
    expect(snapDead.eRefundFlashRemainingSeconds).toBe(0);
    expect(snapDead.chainFlashRemainingSeconds).toBe(0);
    expect(snapDead.lastChainDetonationCount).toBe(0);
  });

  it('[SliceA P1-3] excludes invulnerable enemies from E vortex displacement, damage, burn, and mana refund in 1:1 parity with computeStarsparkEPreview', () => {
    const heroE = createStarsparkUnit(9, { x: 600, y: 1200 });
    const vortexPos: Vec2 = { x: 600, y: 1000 };
    const invulnE = createEnemy(101, { x: 700, y: 1000 }, {
      hp: 1000,
      maxHp: 1000,
      statuses: [{ id: 'inv_e', kind: 'invulnerable', sourceId: 101, remainingTicks: 120, magnitude: 1 }],
    });
    const hSoloE = createHarness([heroE, invulnE]);
    const stSoloE = createStarsparkRuntimeState();

    const soloEPreview = computeStarsparkEPreview(heroE, [heroE, invulnE], vortexPos);
    expect(soloEPreview.hitTargetIds).toEqual([]);
    expect(soloEPreview.pullPreviews).toEqual([]);
    expect(soloEPreview.expectedManaRefund).toBe(0);

    const eManaCost = getHeroDefinition('starspark').skills.E.manaCost[1]!;
    const manaBeforeSoloE = heroE.mana;
    expect(castStarsparkSkill(hSoloE.ctx, heroE, 'E', stSoloE, 0, 0, vortexPos)).toBe(true);
    expect(invulnE.pos).toEqual({ x: 700, y: 1000 });
    expect(invulnE.hp).toBe(1000);
    expect(hSoloE.damageLog).toHaveLength(0);
    expect(heroE.mana).toBe(manaBeforeSoloE - eManaCost);
    expect(stSoloE.lastEManaRestored).toBe(0);
    expect(stSoloE.burnTargets.has(invulnE.id)).toBe(false);

    // Mixed E cast (1 invulnerable + 1 normal pullable enemy): only normal enemy is pulled/damaged/refunded
    const normalE = createEnemy(102, { x: 500, y: 1000 }, { hp: 1000, maxHp: 1000 });
    heroE.skillCooldownTicks!.E = 0;
    heroE.mana = heroE.maxMana;
    const hMixedE = createHarness([heroE, invulnE, normalE]);
    const stMixedE = createStarsparkRuntimeState();

    const mixedEPreview = computeStarsparkEPreview(heroE, [heroE, invulnE, normalE], vortexPos);
    expect(mixedEPreview.hitTargetIds).toEqual([102]);
    expect(mixedEPreview.pullPreviews.map((p) => p.targetId)).toEqual([102]);
    expect(mixedEPreview.expectedManaRefund).toBe(STARSPARK_E_MANA_PER_HIT[1]!);

    const manaBeforeMixedE = heroE.mana;
    expect(castStarsparkSkill(hMixedE.ctx, heroE, 'E', stMixedE, 0, 0, vortexPos)).toBe(true);
    expect(invulnE.pos).toEqual({ x: 700, y: 1000 });
    expect(invulnE.hp).toBe(1000);
    expect(normalE.pos.x).toBeCloseTo(mixedEPreview.pullPreviews[0]!.toPos.x, 4);
    expect(normalE.pos.y).toBeCloseTo(mixedEPreview.pullPreviews[0]!.toPos.y, 4);
    expect(normalE.hp).toBeLessThan(1000);
    expect(stMixedE.lastEManaRestored).toBe(STARSPARK_E_MANA_PER_HIT[1]!);
    expect(heroE.mana).toBe(
      Math.min(heroE.maxMana, manaBeforeMixedE - eManaCost + STARSPARK_E_MANA_PER_HIT[1]!),
    );

    // Expired invulnerable (remainingTicks: 0) must NOT block E pull, damage, or mana refund
    invulnE.statuses = [
      { id: 'inv_e_expired', kind: 'invulnerable', sourceId: 101, remainingTicks: 0, magnitude: 1 },
    ];
    heroE.skillCooldownTicks!.E = 0;
    heroE.mana = heroE.maxMana;
    const hExpiredE = createHarness([heroE, invulnE]);
    const stExpiredE = createStarsparkRuntimeState();
    const expiredEPreview = computeStarsparkEPreview(heroE, [heroE, invulnE], vortexPos);
    expect(expiredEPreview.hitTargetIds).toEqual([101]);
    expect(expiredEPreview.pullPreviews.map((p) => p.targetId)).toEqual([101]);
    expect(castStarsparkSkill(hExpiredE.ctx, heroE, 'E', stExpiredE, 0, 0, vortexPos)).toBe(true);
    expect(invulnE.pos.x).toBeCloseTo(expiredEPreview.pullPreviews[0]!.toPos.x, 4);
    expect(invulnE.hp).toBeLessThan(1000);
    expect(stExpiredE.lastEManaRestored).toBe(STARSPARK_E_MANA_PER_HIT[1]!);
  });

  it('[SliceA P2-6-1] does not expand Q delayed detonation from 115 to 140 when only an invulnerable burning enemy is inside 115px (1:1 parity with computeStarsparkQPreview)', () => {
    const heroQ = createStarsparkUnit(9, { x: 600, y: 1200 });
    const orbPos: Vec2 = { x: 600, y: 1000 };
    // innerInvuln: dist 50 <= 115+16 (inside base radius); outerNormal: dist 145 in (131, 156] (only hit if expanded!)
    const innerInvuln = createEnemy(201, { x: 650, y: 1000 }, { hp: 1000, maxHp: 1000 });
    const outerNormal = createEnemy(202, { x: 745, y: 1000 }, { hp: 1000, maxHp: 1000 });
    const hQ = createHarness([heroQ, innerInvuln, outerNormal]);
    const stQ = createStarsparkRuntimeState();

    // Prime burn stack legitimately on innerInvuln before it turns invulnerable (aim at x=560 so outerNormal at x=745 is missed)
    expect(castStarsparkSkill(hQ.ctx, heroQ, 'Q', stQ, 0, 0, { x: 560, y: 1000 })).toBe(true);
    hQ.stepTicks(STARSPARK_Q_DELAY_TICKS, heroQ, stQ);
    expect(stQ.burnTargets.get(innerInvuln.id)?.stacks).toBe(1);
    expect(outerNormal.hp).toBe(1000);

    // Grant invulnerable to the already-burning inner enemy
    innerInvuln.statuses.push({
      id: 'inv_q',
      kind: 'invulnerable',
      sourceId: innerInvuln.id,
      remainingTicks: 120,
      magnitude: 1,
    });
    const innerHpBefore = innerInvuln.hp;
    heroQ.skillCooldownTicks!.Q = 0;
    heroQ.mana = heroQ.maxMana;
    hQ.zones.length = 0;
    hQ.damageLog.length = 0;

    const qPreviewBlocked = computeStarsparkQPreview(
      heroQ,
      [heroQ, innerInvuln, outerNormal],
      orbPos,
      1200,
      1800,
      snapshotStarsparkRuntime(stQ, hQ.getTick()).burnStacksByTarget,
    );
    expect(qPreviewBlocked.willExpand).toBe(false);
    expect(qPreviewBlocked.effectiveRadius).toBe(STARSPARK_Q_BASE_RADIUS);
    expect(qPreviewBlocked.hitTargetIds).toEqual([]);

    expect(castStarsparkSkill(hQ.ctx, heroQ, 'Q', stQ, 0, 0, orbPos)).toBe(true);
    hQ.stepTicks(STARSPARK_Q_DELAY_TICKS, heroQ, stQ);
    expect(stQ.lastQExpanded).toBe(false);
    expect(hQ.damageLog).toHaveLength(0);
    expect(outerNormal.hp).toBe(1000);
    expect(innerInvuln.hp).toBe(innerHpBefore);
    expect(stQ.burnTargets.get(innerInvuln.id)?.stacks).toBe(1);
    expect(hQ.zones.some((z) => z.label === '星弧爆裂' && z.radius === STARSPARK_Q_BASE_RADIUS)).toBe(
      true,
    );
    expect(hQ.zones.some((z) => z.label === '星弧扩爆')).toBe(false);

    // Mixed base-radius case: an unburned normal enemy inside 115px IS hit at 115px,
    // while the invulnerable burning enemy still does NOT trigger 140px expansion to hit outerNormal
    const innerUnburned = createEnemy(203, { x: 560, y: 1000 }, { hp: 1000, maxHp: 1000 });
    const hQMixed = createHarness([heroQ, innerInvuln, outerNormal, innerUnburned]);
    heroQ.skillCooldownTicks!.Q = 0;
    heroQ.mana = heroQ.maxMana;
    const qPreviewMixed = computeStarsparkQPreview(
      heroQ,
      [heroQ, innerInvuln, outerNormal, innerUnburned],
      orbPos,
      1200,
      1800,
      snapshotStarsparkRuntime(stQ, hQMixed.getTick()).burnStacksByTarget,
    );
    expect(qPreviewMixed.willExpand).toBe(false);
    expect(qPreviewMixed.hitTargetIds).toEqual([203]);
    expect(castStarsparkSkill(hQMixed.ctx, heroQ, 'Q', stQ, 0, 0, orbPos)).toBe(true);
    hQMixed.stepTicks(STARSPARK_Q_DELAY_TICKS, heroQ, stQ);
    expect(stQ.lastQExpanded).toBe(false);
    expect(innerUnburned.hp).toBeLessThan(1000);
    expect(outerNormal.hp).toBe(1000);
    expect(innerInvuln.hp).toBe(innerHpBefore);

    // Control check: once invulnerable expires (remainingTicks: 0), exact same geometry DOES expand to 140px and hits outerNormal
    innerInvuln.statuses = [
      { id: 'inv_q_expired', kind: 'invulnerable', sourceId: innerInvuln.id, remainingTicks: 0, magnitude: 1 },
    ];
    heroQ.skillCooldownTicks!.Q = 0;
    heroQ.mana = heroQ.maxMana;
    hQ.zones.length = 0;

    const qPreviewExpanded = computeStarsparkQPreview(
      heroQ,
      [heroQ, innerInvuln, outerNormal],
      orbPos,
      1200,
      1800,
      snapshotStarsparkRuntime(stQ, hQ.getTick()).burnStacksByTarget,
    );
    expect(qPreviewExpanded.willExpand).toBe(true);
    expect(qPreviewExpanded.effectiveRadius).toBe(STARSPARK_Q_EXPANDED_RADIUS);
    expect(qPreviewExpanded.hitTargetIds).toEqual([201, 202]);

    expect(castStarsparkSkill(hQ.ctx, heroQ, 'Q', stQ, 0, 0, orbPos)).toBe(true);
    hQ.stepTicks(STARSPARK_Q_DELAY_TICKS, heroQ, stQ);
    expect(stQ.lastQExpanded).toBe(true);
    expect(outerNormal.hp).toBeLessThan(1000);
    expect(
      hQ.zones.some((z) => z.label === '星弧扩爆' && z.radius === STARSPARK_Q_EXPANDED_RADIUS),
    ).toBe(true);
  });

  it('[SliceA P1-3 & P2-6-1 SimWorld] keeps invulnerable enemies unpulled on E and non-expanding on Q in live SimWorld', () => {
    const heroSystem = createHeroSystem();
    let heroId: EntityId | null = null;
    let innerId: EntityId | null = null;
    let outerId: EntityId | null = null;
    let leveled = false;
    let grantInvulnToInner = false;
    let freezePositions = true;
    let parkOuterFar = true;
    const heroPos: Vec2 = { x: 600, y: 1200 };
    const vortexAndOrbPos: Vec2 = { x: 600, y: 1000 };
    const innerInitialPos: Vec2 = { x: 660, y: 1000 }; // dist 60 <= 115+16 and <= 165+16
    const outerInitialPos: Vec2 = { x: 745, y: 1000 }; // dist 145 in (131, 156]
    const outerParkedPos: Vec2 = { x: 600, y: 400 }; // far outside E/W/Q reach

    const world = new SimWorld({
      seed: 20261203,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer) {
            heroId = hero.id;
            if (!leveled) {
              let xpNeeded = 0;
              for (let lv = hero.level ?? 1; lv < 9; lv += 1) {
                xpNeeded += getXpToNextLevel(lv);
              }
              heroSystem.grantXp(hero, xpNeeded, ctx);
              leveled = true;
            }
            hero.pos = { ...heroPos };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
            if (innerId === null || outerId === null) {
              const minions = ctx.world.units.filter(
                (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
              );
              if (minions.length >= 2) {
                innerId = minions[0]!.id;
                outerId = minions[1]!.id;
                for (const m of [minions[0]!, minions[1]!]) {
                  m.maxHp = 4000;
                  m.hp = 4000;
                  m.magicResist = 0;
                  m.radius = 16;
                  m.moveSpeed = 0;
                }
              }
            }
            if (innerId !== null && outerId !== null) {
              const inner = ctx.getUnit(innerId);
              const outer = ctx.getUnit(outerId);
              if (inner && outer) {
                if (freezePositions) {
                  inner.pos = { ...innerInitialPos };
                }
                outer.pos = parkOuterFar ? { ...outerParkedPos } : { ...outerInitialPos };
              }
              if (inner && grantInvulnToInner) {
                if (!inner.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
                  ctx.applyStatus(inner.id, {
                    kind: 'invulnerable',
                    sourceId: inner.id,
                    remainingTicks: 180,
                    magnitude: 1,
                  });
                }
              }
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 600 && (innerId === null || outerId === null); i += 1) {
      world.step();
    }
    expect(heroId).not.toBeNull();
    expect(innerId).not.toBeNull();
    expect(outerId).not.toBeNull();

    // 1) Prime burn on inner enemy via W aimed north (dist 60 <= 60+16 hits inner; outer is parked away; keeps Q off CD)
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: heroId!,
      slot: 'W',
      targetPos: { x: 600, y: 800 },
    });
    world.step();
    expect(
      heroSystem.getStarsparkSnapshot(heroId!, world.getWorldView().tick).burnStacksByTarget?.[
        innerId!
      ],
    ).toBeGreaterThanOrEqual(1);
    const outerHpAfterPrime = world.getWorldView().units.find((u) => u.id === outerId)!.hp;
    expect(outerHpAfterPrime).toBe(4000);

    // 2) Turn inner enemy invulnerable and unfreeze its position to verify E causes zero pull, damage, or mana refund
    grantInvulnToInner = true;
    world.step();
    const innerBeforeE = world.getWorldView().units.find((u) => u.id === innerId)!;
    expect(innerBeforeE.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)).toBe(
      true,
    );
    const innerPosBeforeE = { ...innerBeforeE.pos };
    const innerHpBeforeE = innerBeforeE.hp;

    freezePositions = false;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: heroId!,
      slot: 'E',
      targetPos: vortexAndOrbPos,
    });
    const eEvs = world.step();
    const innerAfterE = world.getWorldView().units.find((u) => u.id === innerId)!;
    // Invulnerable enemy was NOT pulled toward x=600 (exact position unchanged; 0 damage; 0 mana refund)
    expect(innerAfterE.pos).toEqual(innerPosBeforeE);
    expect(innerAfterE.hp).toBe(innerHpBeforeE);
    expect(
      eEvs.some((e) => e.type === 'damage' && e.sourceId === heroId && e.targetId === innerId),
    ).toBe(false);
    expect(
      heroSystem.getStarsparkSnapshot(heroId!, world.getWorldView().tick).lastEManaRestored,
    ).toBe(0);

    // 3) Move outer enemy into the (115+16, 140+16] expansion ring while inner is still burning + invulnerable,
    //    then cast Q at (600, 1000): must NOT expand to 140px and must leave outer enemy unharmed
    freezePositions = true;
    parkOuterFar = false;
    world.step();
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: heroId!,
      slot: 'Q',
      targetPos: vortexAndOrbPos,
    });
    for (let t = 0; t <= STARSPARK_Q_DELAY_TICKS; t += 1) {
      world.step();
    }
    const snapAfterQ = heroSystem.getStarsparkSnapshot(heroId!, world.getWorldView().tick);
    expect(snapAfterQ.lastQExpanded).toBe(false);
    expect(world.getWorldView().units.find((u) => u.id === outerId)!.hp).toBe(outerHpAfterPrime);
  });

  it('Slice K3: computes Starspark Q expectedDamage/blockedByControl/canCast and aligns R primary/crater/mini-meteor preview numbers 1:1', () => {
    const hero = createStarsparkUnit(12, { x: 600, y: 1200 });
    hero.abilityPower = 200;
    const qDef = getHeroDefinition('starspark').skills.Q;
    const expectedQ = qDef.baseValues[2]! + (qDef.apRatio ?? 0) * 200;

    const qPrev = computeStarsparkQPreview(hero, [hero], { x: 600, y: 1000 });
    expect(qPrev.expectedDamage).toBeCloseTo(expectedQ, 4);
    expect(qPrev.blockedByControl).toBe(false);
    expect(qPrev.canCast).toBe(true);

    // Non-finite AP safely falls back to base damage; invalid pos & stun set canCast=false
    const nanApHero: UnitState = { ...hero, abilityPower: Number.NaN };
    expect(computeStarsparkQPreview(nanApHero, [nanApHero], { x: 600, y: 1000 }).expectedDamage).toBeCloseTo(
      qDef.baseValues[2]!,
      4,
    );

    const invalidPosHero: UnitState = { ...hero, pos: { x: Number.NaN, y: 1200 } };
    expect(computeStarsparkQPreview(invalidPosHero, [invalidPosHero], { x: 600, y: 1000 }).canCast).toBe(false);

    const stunned: UnitState = {
      ...hero,
      statuses: [{ id: 'st1', kind: 'stun', sourceId: 99, remainingTicks: 30, magnitude: 1 }],
    };
    const qStunned = computeStarsparkQPreview(stunned, [stunned], { x: 600, y: 1000 });
    expect(qStunned.blockedByControl).toBe(true);
    expect(qStunned.canCast).toBe(false);

    // R preview numbers at Lv12 AP=200 match SkillBar formula 1:1
    const rPrev = computeStarsparkRPreview(hero, [hero], { x: 600, y: 900 });
    const rDef = getHeroDefinition('starspark').skills.R;
    const expectedPrimary = rDef.baseValues[1]! + (rDef.apRatio ?? 0) * 200;
    const craterPulses = Math.floor(
      STARSPARK_R_CRATER_DURATION_TICKS / STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
    );
    const expectedCrater =
      (STARSPARK_R_CRATER_PULSE_BASE + STARSPARK_R_CRATER_PULSE_AP_RATIO * 200) * craterPulses;
    expect(rPrev.primaryDamage).toBeCloseTo(expectedPrimary, 4);
    expect(rPrev.craterTotalDamage).toBeCloseTo(expectedCrater, 4);
    expect(rPrev.miniMeteorDamage).toBeCloseTo(
      expectedPrimary * STARSPARK_R_MINI_METEOR_DAMAGE_RATIO,
      4,
    );
  });
});
