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
  NIGHTSWALLOW_MARK_KILL_MANA_RESTORE,
  NIGHTSWALLOW_OUT_OF_COMBAT_TICKS,
  NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO,
  NIGHTSWALLOW_Q_RANGE,
  NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT,
  NIGHTSWALLOW_R_AIM_PICK_RADIUS,
  NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS,
  NIGHTSWALLOW_R_LV12_STUN_TICKS,
  castNightswallowSkill,
  computeNightswallowEPreview,
  computeNightswallowQPreview,
  computeNightswallowRExecuteThreshold,
  computeNightswallowRSplashTargets,
  computeNightswallowWBlinkPreview,
  createNightswallowRuntimeState,
  onNightswallowBasicAttack,
  onNightswallowDamageTaken,
  resolveNightswallowRTarget,
  tickNightswallow,
} from '../nightswallow';

function createMockRng(): SeededRng {
  return {
    seed: 20261128,
    next: () => 0.5,
    int: (min) => min,
    pick: (items) => items[0]!,
    getState: () => 1,
  };
}

function createHeroUnit(level = 6, pos: Vec2 = { x: 600, y: 1100 }): UnitState {
  const def = getHeroDefinition('nightswallow');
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
    accentColor: 0x38bdf8,
    name: def.name,
    heroId: 'nightswallow',
    silhouette: 'wing',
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
    hp: 600,
    maxHp: 600,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 30,
    abilityPower: 0,
    armor: 20,
    magicResist: 20,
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
      const dr = Math.min(
        0.8,
        target.statuses
          .filter((s) => s.kind === 'damage_reduction' && s.remainingTicks > 0)
          .reduce((acc, s) => acc + s.magnitude, 0),
      );
      const resist =
        req.damageType === 'true'
          ? 0
          : req.damageType === 'magic'
            ? Math.max(0, target.magicResist - (req.magicPen ?? 0))
            : Math.max(0, target.armor - (req.armorPen ?? 0));
      const mitigated = req.amount * (100 / (100 + resist)) * (1 - dr);
      const absorbed = Math.min(target.shield, mitigated);
      target.shield -= absorbed;
      const hpLoss = Math.min(target.hp, mitigated - absorbed);
      target.hp = Math.max(0, target.hp - hpLoss);
      // Mirror real SimWorld: return clamped hpLoss + absorbed and clear statuses on death
      const clampedDealt = hpLoss + absorbed;
      if (target.hp <= 0) {
        target.alive = false;
        target.statuses = [];
        target.shield = 0;
      }
      damageLog.push({ ...req, dealt: clampedDealt });
      return clampedDealt;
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
    setTick(t: number) {
      tick = t;
    },
    stepTicks(n: number, hero: UnitState, state: ReturnType<typeof createNightswallowRuntimeState>) {
      for (let i = 0; i < n; i += 1) {
        tick += 1;
        tickNightswallow(ctx, hero, state);
      }
    },
  };
}

describe('Nightswallow (掠影暗羽·夜燕) unit kit', () => {
  it('arms passive after 4s out-of-combat, deals 30% MR-ignoring burst, and resets W + restores 35 mana on marked kill', () => {
    const hero = createHeroUnit(6);
    const enemy = createEnemy(10, { x: 600, y: 1050 }, { hp: 500, maxHp: 500, magicResist: 100 });
    const h = createHarness([hero, enemy]);
    const state = createNightswallowRuntimeState();

    expect(state.featherReady).toBe(true);
    const dealt = onNightswallowBasicAttack(h.ctx, hero, enemy, state, 10);
    expect(dealt).toBeGreaterThan(0);
    expect(state.featherReady).toBe(false);
    expect(h.damageLog[0]?.magicPen).toBeCloseTo(40, 4);
    expect(enemy.statuses.some((s) => s.kind === 'mark' && s.sourceId === hero.id)).toBe(true);

    // Taking damage resets the 4s out-of-combat timer
    h.stepTicks(NIGHTSWALLOW_OUT_OF_COMBAT_TICKS - 10, hero, state);
    expect(state.featherReady).toBe(false);
    onNightswallowDamageTaken(h.ctx, hero, 25, state);
    h.stepTicks(100, hero, state);
    expect(state.featherReady).toBe(false);

    // Full 4s out of combat re-arms passive
    h.stepTicks(NIGHTSWALLOW_OUT_OF_COMBAT_TICKS, hero, state);
    expect(state.featherReady).toBe(true);

    // Put W on cooldown & lower mana, then kill marked enemy -> W resets to 0 & +35 mana
    hero.skillCooldownTicks!.W = 480;
    hero.mana = 120;
    enemy.hp = 20;
    onNightswallowBasicAttack(h.ctx, hero, enemy, state, 0);
    expect(enemy.alive).toBe(false);
    expect(hero.skillCooldownTicks!.W).toBe(0);
    expect(hero.mana).toBe(120 + NIGHTSWALLOW_MARK_KILL_MANA_RESTORE);
    expect(state.wResetCount).toBe(1);
  });

  it('Q 双燕穿云 deals +65% double-blade convergence damage to primary target and 1.0x single-blade floor damage (never inverted below corridor) + slow to secondary convergence targets', () => {
    const hero = createHeroUnit(4, { x: 600, y: 1200 });
    const corridorEnemy = createEnemy(10, { x: 600, y: 1060 }, { armor: 0, hp: 800, maxHp: 800 });
    const convergePrimary = createEnemy(11, { x: 600, y: 900 }, { armor: 0, hp: 800, maxHp: 800 });
    const convergeSecondary = createEnemy(12, { x: 642, y: 900 }, { armor: 0, hp: 800, maxHp: 800 });
    const h = createHarness([hero, corridorEnemy, convergePrimary, convergeSecondary]);
    const state = createNightswallowRuntimeState();

    expect(castNightswallowSkill(h.ctx, hero, 'Q', state, 0, 0, 0, { x: 600, y: 900 })).toBe(true);
    expect(state.lastQDoubleHits).toBe(2);

    const corridorDmg = h.damageLog.find((d) => d.targetId === 10)!.dealt;
    const primaryDmg = h.damageLog.find((d) => d.targetId === 11)!.dealt;
    const secondaryDmg = h.damageLog.find((d) => d.targetId === 12)!.dealt;
    expect(primaryDmg / corridorDmg).toBeCloseTo(1 + NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO, 3);
    expect(secondaryDmg / corridorDmg).toBeCloseTo(NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT, 3);
    expect(secondaryDmg).toBeGreaterThanOrEqual(corridorDmg - 1e-6);
    expect(secondaryDmg).toBeLessThan(primaryDmg);
    expect(convergePrimary.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.35)).toBe(true);
    expect(convergeSecondary.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.35)).toBe(true);
    expect(corridorEnemy.statuses.some((s) => s.kind === 'slow')).toBe(false);
  });

  it('W 掠影步 is blocked while rooted, blinks behind target, refreshes buffs without stacking on reset chains, and resets W on lethal backstab', () => {
    const hero = createHeroUnit(6, { x: 600, y: 1100 });
    const enemy1 = createEnemy(10, { x: 600, y: 900 }, { facing: Math.PI / 2, hp: 180, maxHp: 600 });
    const enemy2 = createEnemy(11, { x: 600, y: 740 }, { facing: Math.PI / 2, hp: 180, maxHp: 600 });
    const h = createHarness([hero, enemy1, enemy2]);
    const state = createNightswallowRuntimeState();
    state.featherReady = false;

    // Rooted -> blocked, zero mana/CD spent
    hero.statuses.push({ id: 'r1', kind: 'root', sourceId: 10, remainingTicks: 60, magnitude: 1 });
    expect(castNightswallowSkill(h.ctx, hero, 'W', state, 0, 0, 0, enemy1.pos, enemy1.id)).toBe(false);
    expect(hero.mana).toBe(hero.maxMana);
    expect(hero.skillCooldownTicks!.W).toBe(0);

    // Clear root -> blink behind enemy1 and kill -> W resets immediately
    hero.statuses = [];
    const manaBefore = hero.mana;
    expect(castNightswallowSkill(h.ctx, hero, 'W', state, 0, 0, 0, enemy1.pos, enemy1.id)).toBe(true);
    expect(hero.pos.y).toBeLessThan(enemy1.pos.y);
    expect(enemy1.alive).toBe(false);
    expect(hero.skillCooldownTicks!.W).toBe(0);
    expect(hero.mana).toBe(Math.min(hero.maxMana, manaBefore - 45 + NIGHTSWALLOW_MARK_KILL_MANA_RESTORE));

    // Chain a second reset W onto enemy2 immediately -> haste & attack_speed_buff MUST NOT stack!
    expect(castNightswallowSkill(h.ctx, hero, 'W', state, 0, 0, 0, enemy2.pos, enemy2.id)).toBe(true);
    expect(enemy2.alive).toBe(false);
    expect(hero.skillCooldownTicks!.W).toBe(0);
    expect(state.wResetCount).toBe(2);
    expect(hero.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
    expect(hero.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);
  });

  it('E 暗羽幕 grants 55% DR + 30% haste and silences nearby enemies for 1.6s (Lv2) / 2.2s (Lv9)', () => {
    const heroLv2 = createHeroUnit(2, { x: 600, y: 1000 });
    const bomber = createEnemy(10, { x: 640, y: 950 }, { minionArchetype: 'bomber' });
    const farEnemy = createEnemy(11, { x: 600, y: 700 });
    const h = createHarness([heroLv2, bomber, farEnemy]);
    const state = createNightswallowRuntimeState();

    expect(castNightswallowSkill(h.ctx, heroLv2, 'E', state, 0, 0, 0)).toBe(true);
    expect(heroLv2.statuses.some((s) => s.kind === 'damage_reduction' && s.magnitude === 0.55)).toBe(true);
    expect(heroLv2.statuses.some((s) => s.kind === 'haste' && s.magnitude === 0.3)).toBe(true);
    expect(bomber.statuses.find((s) => s.kind === 'silence')?.remainingTicks).toBe(
      Math.round(1.6 * SIM_TICK_RATE),
    );
    expect(farEnemy.statuses.some((s) => s.kind === 'silence')).toBe(false);

    // Lv9 rank 2 -> 2.2s silence even if stale hero.skillRanks.E is 1
    const heroLv9 = createHeroUnit(9, { x: 600, y: 1000 });
    heroLv9.skillRanks!.E = 1; // intentionally stale to verify authoritative level rank lookup
    const healer = createEnemy(12, { x: 620, y: 980 }, { minionArchetype: 'healer' });
    const h2 = createHarness([heroLv9, healer]);
    expect(castNightswallowSkill(h2.ctx, heroLv9, 'E', createNightswallowRuntimeState(), 0, 0, 0)).toBe(true);
    expect(healer.statuses.find((s) => s.kind === 'silence')?.remainingTicks).toBe(
      Math.round(2.2 * SIM_TICK_RATE),
    );
  });

  it('R 孤燕绝影 computes true pre-hit overkill splash even with clamped applyDamage, applies Lv12 stun, and caps execute vs boss/beast', () => {
    const hero = createHeroUnit(12, { x: 600, y: 1100 });
    // Target survives passive + strikes 1 & 2, then dies on Strike 3 with real overkill > 0
    const primary = createEnemy(10, { x: 600, y: 850 }, { hp: 520, maxHp: 1200, armor: 0, magicResist: 0 });
    const nearby = createEnemy(11, { x: 680, y: 850 }, { hp: 700, maxHp: 700, armor: 0 });
    const h = createHarness([hero, primary, nearby]);
    const state = createNightswallowRuntimeState();

    hero.skillCooldownTicks!.W = 300;
    expect(castNightswallowSkill(h.ctx, hero, 'R', state, 0, 0, 0, primary.pos, primary.id)).toBe(true);

    expect(primary.alive).toBe(false);
    // Verify Lv12 stun event was emitted for 48 ticks (even though mock clears statuses on death)
    expect(
      h.events.some(
        (ev) =>
          ev.type === 'status_applied' &&
          ev.targetId === primary.id &&
          ev.kind === 'stun' &&
          ev.durationTicks === NIGHTSWALLOW_R_LV12_STUN_TICKS,
      ),
    ).toBe(true);
    // Escape sprint + marked W reset
    expect(hero.statuses.some((s) => s.kind === 'haste' && s.magnitude === 0.4)).toBe(true);
    expect(hero.skillCooldownTicks!.W).toBe(0);
    // With clamped mock applyDamage, nearby MUST STILL take true overkill splash without double-armor!
    expect(nearby.hp).toBeLessThan(700);
    const splashReq = h.damageLog.find((d) => d.targetId === nearby.id);
    expect(splashReq?.damageType).toBe('true');

    // Armored neighbor takes identical true-damage overkill splash (zero double armor reduction)
    const heroArmoredSplash = createHeroUnit(12, { x: 600, y: 1100 });
    const pri2 = createEnemy(40, { x: 600, y: 850 }, { hp: 520, maxHp: 1200, armor: 0, magicResist: 0 });
    const tankNeighbor = createEnemy(41, { x: 680, y: 850 }, { hp: 700, maxHp: 700, armor: 150 });
    const hArm = createHarness([heroArmoredSplash, pri2, tankNeighbor]);
    castNightswallowSkill(hArm.ctx, heroArmoredSplash, 'R', createNightswallowRuntimeState(), 0, 0, 0, pri2.pos, pri2.id);
    expect(700 - tankNeighbor.hp).toBeCloseTo(700 - nearby.hp, 3);

    // Also verify Strike 1 lethal kill produces non-zero overkill splash (not swallowed by clamped applyDamage)
    const heroS1 = createHeroUnit(12, { x: 600, y: 1100 });
    const fragilePrimary = createEnemy(30, { x: 600, y: 850 }, { hp: 230, maxHp: 600, armor: 0, magicResist: 0 });
    const fragileNeighbor = createEnemy(31, { x: 660, y: 850 }, { hp: 700, maxHp: 700, armor: 0 });
    const hS1 = createHarness([heroS1, fragilePrimary, fragileNeighbor]);
    castNightswallowSkill(hS1.ctx, heroS1, 'R', createNightswallowRuntimeState(), 0, 0, 0, fragilePrimary.pos, fragilePrimary.id);
    expect(fragilePrimary.alive).toBe(false);
    expect(fragileNeighbor.hp).toBeLessThan(700);

    // Boss & beast execute bonuses stay capped by NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[1]
    for (const kind of ['boss', 'beast'] as const) {
      const heroBig = createHeroUnit(12, { x: 600, y: 1100 });
      const big = createEnemy(20, { x: 600, y: 900 }, { kind, hp: 1000, maxHp: 10000, armor: 0, magicResist: 0 });
      const hBig = createHarness([heroBig, big]);
      castNightswallowSkill(hBig.ctx, heroBig, 'R', createNightswallowRuntimeState(), 0, 0, 0, big.pos, big.id);
      const strike3 = hBig.damageLog.filter((d) => d.damageType === 'physical')[2]!;
      const rDef = getHeroDefinition('nightswallow').skills.R;
      const baseStrike3 = ((rDef.baseValues[1] ?? 370) + (rDef.adRatio ?? 1.12) * heroBig.attackDamage) * 0.4;
      expect(strike3.amount).toBeCloseTo(baseStrike3 + NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[1]!, 2);
    }
  });

  it('hooks.onHeroKill only resets W on isLastHit=true, is idempotent, ignores skill damage in basic-attack hook, and cleans death/respawn state', () => {
    const sys = createHeroSystem();
    const hero = createHeroUnit(6);
    const enemy = createEnemy(10, { x: 600, y: 1050 }, { hp: 900, maxHp: 900 });
    const h = createHarness([hero, enemy]);

    // Trigger basic attack via hooks.onHeroDamageDealt with explicit sourceKind: 'basic_attack'
    sys.hooks.onHeroDamageDealt?.(h.ctx, hero, enemy, 68, 'physical', 'basic_attack');
    expect(sys.getNightswallowSnapshot(hero.id).featherReady).toBe(false);
    expect(sys.getNightswallowSnapshot(hero.id).activeMarkedCount).toBe(1);

    // Non-basic-attack physical skill damage must NOT trigger basic-attack hook
    const snapBefore = h.damageLog.length;
    sys.hooks.onHeroDamageDealt?.(h.ctx, hero, enemy, 80, 'physical', 'skill');
    expect(h.damageLog.length).toBe(snapBefore);

    // Assist kill (isLastHit = false) must NOT reset W or refund mana!
    hero.skillCooldownTicks!.W = 420;
    hero.mana = 100;
    sys.hooks.onHeroKill?.(h.ctx, hero, enemy, false);
    expect(hero.skillCooldownTicks!.W).toBe(420);
    expect(hero.mana).toBe(100);
    expect(sys.getNightswallowSnapshot(hero.id).wResetCount).toBe(0);

    // True last-hit kill (isLastHit = true) resets W once; duplicate callback is idempotent!
    sys.hooks.onHeroKill?.(h.ctx, hero, enemy, true);
    expect(hero.skillCooldownTicks!.W).toBe(0);
    expect(hero.mana).toBe(100 + NIGHTSWALLOW_MARK_KILL_MANA_RESTORE);
    expect(sys.getNightswallowSnapshot(hero.id).wResetCount).toBe(1);

    hero.skillCooldownTicks!.W = 300;
    sys.hooks.onHeroKill?.(h.ctx, hero, enemy, true);
    expect(hero.skillCooldownTicks!.W).toBe(300);
    expect(sys.getNightswallowSnapshot(hero.id).wResetCount).toBe(1);

    // Death clears buffs & stale marks; respawn re-arms passive cleanly
    hero.alive = false;
    sys.hooks.onHeroTick?.(h.ctx, hero);
    expect(sys.getNightswallowSnapshot(hero.id).activeMarkedCount).toBe(0);
    hero.alive = true;
    sys.hooks.onHeroTick?.(h.ctx, hero);
    const afterRespawn = sys.getNightswallowSnapshot(hero.id);
    expect(afterRespawn.featherReady).toBe(true);
    expect(afterRespawn.activeMarkedCount).toBe(0);

    // SimWorld lethal basic-attack timing regression:
    // SimWorld sets target.hp = 0 (while target.alive === true) before onHeroDamageDealt -> handleUnitDeath -> onHeroKill.
    // Passive must still refresh lastCombatTick, mark target without redundant 0-HP damage, and reset W on onHeroKill!
    const dyingTarget = createEnemy(99, { x: 600, y: 1040 }, { hp: 0, maxHp: 300, alive: true });
    hero.skillCooldownTicks!.W = 480;
    hero.mana = 150;
    const dmgCountBeforeLethal = h.damageLog.length;
    h.setTick(500);
    sys.hooks.onHeroDamageDealt?.(h.ctx, hero, dyingTarget, 90, 'physical', 'basic_attack');
    expect(h.damageLog.length).toBe(dmgCountBeforeLethal); // no redundant damage call on 0-HP target
    expect(sys.getNightswallowSnapshot(hero.id, 500).featherReady).toBe(false);
    expect(sys.getNightswallowSnapshot(hero.id, 500).outOfCombatProgressRatio).toBe(0); // lastCombatTick refreshed to 500
    dyingTarget.alive = false;
    sys.hooks.onHeroKill?.(h.ctx, hero, dyingTarget, true);
    expect(hero.skillCooldownTicks!.W).toBe(0);
    expect(hero.mana).toBe(150 + NIGHTSWALLOW_MARK_KILL_MANA_RESTORE);
    expect(sys.getNightswallowSnapshot(hero.id, 500).wResetCount).toBe(2);
  });

  it('computeNightswallowRExecuteThreshold exposes explicit behind-target blinkDest and predictable lethal execute line', () => {
    const hero = createHeroUnit(6, { x: 600, y: 1150 });
    // Enemy facing south (+PI/2) -> behind target is strictly north (y < target.pos.y)
    const target = createEnemy(10, { x: 600, y: 900 }, { hp: 800, maxHp: 800, armor: 30, magicResist: 25, facing: Math.PI / 2 });
    const fullPreview = computeNightswallowRExecuteThreshold(hero, target, 0, 0, true);
    expect(fullPreview.blinkDest.x).toBeCloseTo(600, 3);
    expect(fullPreview.blinkDest.y).toBeCloseTo(900 - (target.radius + hero.radius + 8), 3);
    expect(fullPreview.executeHpThreshold).toBeGreaterThan(250);
    expect(fullPreview.executeHpThreshold).toBeLessThan(800);
    expect(fullPreview.canExecute).toBe(false);

    // Dropping HP just below executeHpThreshold flips canExecute to true, and actual R kills target!
    target.hp = Math.floor(fullPreview.executeHpThreshold - 5);
    const lethalPreview = computeNightswallowRExecuteThreshold(hero, target, 0, 0, true);
    expect(lethalPreview.canExecute).toBe(true);
    const h = createHarness([hero, target]);
    expect(castNightswallowSkill(h.ctx, hero, 'R', createNightswallowRuntimeState(), 0, 0, 0, target.pos, target.id)).toBe(true);
    expect(target.alive).toBe(false);
    expect(hero.pos.y).toBeCloseTo(lethalPreview.blinkDest.y, 1);

    // Shielded targets (both partial shield < preS3Dmg and heavy shield > preS3Dmg) strictly match canExecute === (hp <= executeHpThreshold)
    const partialShielded = createEnemy(11, { x: 600, y: 900 }, { hp: Math.floor(fullPreview.executeHpThreshold - 5), maxHp: 800, shield: 150, armor: 30, magicResist: 25 });
    const partialShieldPreview = computeNightswallowRExecuteThreshold(hero, partialShielded, 0, 0, true);
    expect(partialShieldPreview.canExecute).toBe(false);
    expect(partialShielded.hp).toBeGreaterThan(partialShieldPreview.executeHpThreshold);
    partialShielded.hp = Math.floor(partialShieldPreview.executeHpThreshold - 1);
    expect(computeNightswallowRExecuteThreshold(hero, partialShielded, 0, 0, true).canExecute).toBe(true);

    const heavyShielded = createEnemy(13, { x: 600, y: 900 }, { hp: 300, maxHp: 800, shield: 360, armor: 30, magicResist: 25 });
    const heavyShieldPreview = computeNightswallowRExecuteThreshold(hero, heavyShielded, 0, 0, true);
    expect(heavyShieldPreview.canExecute).toBe(false);
    expect(heavyShielded.hp).toBeGreaterThan(heavyShieldPreview.executeHpThreshold);
    heavyShielded.hp = Math.floor(heavyShieldPreview.executeHpThreshold - 1);
    expect(computeNightswallowRExecuteThreshold(hero, heavyShielded, 0, 0, true).canExecute).toBe(true);

    const rootedHero = createHeroUnit(6, { x: 600, y: 940 });
    rootedHero.statuses.push({ id: 'rt', kind: 'root', sourceId: 99, remainingTicks: 60, magnitude: 1 });
    const frontShieldMinion = createEnemy(12, { x: 600, y: 900 }, { minionArchetype: 'shield', facing: Math.PI / 2, hp: 600, maxHp: 600, armor: 20 });
    const unrootedPreview = computeNightswallowRExecuteThreshold(hero, frontShieldMinion, 0, 0, true);
    const rootedPreview = computeNightswallowRExecuteThreshold(rootedHero, frontShieldMinion, 0, 0, true);
    // Rooted hero within melee attackRange + radius (40 <= 78 + 16) stays at hero.pos (in front of shield minion -> 45% front DR)
    expect(rootedPreview.canCast).toBe(true);
    expect(rootedPreview.blockedByRoot).toBe(false);
    expect(rootedPreview.blinkDest).toEqual(rootedHero.pos);
    expect(rootedPreview.totalExpectedDamage).toBeLessThan(unrootedPreview.totalExpectedDamage * 0.7);

    // P1-5: Rooted hero out of melee reach (> attackRange + target.radius) MUST report blockedByRoot=true, canCast=false, canExecute=false!
    const farLowHpEnemy = createEnemy(14, { x: 600, y: 700 }, { hp: 100, maxHp: 600, armor: 0, magicResist: 0 });
    const rootedFarPreview = computeNightswallowRExecuteThreshold(rootedHero, farLowHpEnemy, 0, 0, true);
    expect(rootedFarPreview.inRange).toBe(true);
    expect(rootedFarPreview.blockedByRoot).toBe(true);
    expect(rootedFarPreview.canCast).toBe(false);
    expect(rootedFarPreview.canExecute).toBe(false);
    expect(rootedFarPreview.executeHpThreshold).toBeGreaterThan(200); // HP bar notch still visible
    const hRootFar = createHarness([rootedHero, farLowHpEnemy]);
    expect(
      castNightswallowSkill(hRootFar.ctx, rootedHero, 'R', createNightswallowRuntimeState(), 0, 0, 0, farLowHpEnemy.pos, farLowHpEnemy.id),
    ).toBe(false);

    // Non-auto-aim R: aiming cursor on empty ground (> 80 + radius from all enemies) MUST NOT auto-lock an enemy inside 380px!
    const heroRManual = createHeroUnit(6, { x: 600, y: 1150 });
    const soloEnemy = createEnemy(16, { x: 600, y: 900 }, { hp: 200, maxHp: 600 });
    const emptyCursor = { x: 600 + NIGHTSWALLOW_R_AIM_PICK_RADIUS + soloEnemy.radius + 60, y: 900 };
    expect(resolveNightswallowRTarget(heroRManual, [soloEnemy], emptyCursor)).toBeUndefined();
    const hNoAutoR = createHarness([heroRManual, soloEnemy]);
    expect(
      castNightswallowSkill(hNoAutoR.ctx, heroRManual, 'R', createNightswallowRuntimeState(), 0, 0, 0, emptyCursor),
    ).toBe(false);
    expect(soloEnemy.alive).toBe(true);
    // Moving cursor within 80px reticle of soloEnemy locks & executes cleanly!
    const aimedCursor = { x: 600 + 35, y: 900 };
    expect(resolveNightswallowRTarget(heroRManual, [soloEnemy], aimedCursor)?.id).toBe(soloEnemy.id);
    expect(
      castNightswallowSkill(hNoAutoR.ctx, heroRManual, 'R', createNightswallowRuntimeState(), 0, 0, 0, aimedCursor),
    ).toBe(true);
    expect(soloEnemy.alive).toBe(false);

    // Non-auto-aim W (F): aiming sideways to dodge 75px from an enemy lands at the EXACT aimed point (ZERO magnetic hijacking!)
    const heroDodge = createHeroUnit(6, { x: 600, y: 1100 });
    const bomberNearby = createEnemy(17, { x: 600, y: 940 }, { minionArchetype: 'bomber', facing: Math.PI / 2, hp: 500, maxHp: 500 });
    const sidePoint = { x: 675, y: 960 }; // 77.6px away from bomber, in front-right (not behind, not marked)
    const sidePreview = computeNightswallowWBlinkPreview(heroDodge, sidePoint, [bomberNearby], 0, 1200, 1800);
    expect(sidePreview.canCast).toBe(true);
    expect(sidePreview.blinkDest.x).toBeCloseTo(sidePoint.x, 3);
    expect(sidePreview.blinkDest.y).toBeCloseTo(sidePoint.y, 3);
    expect(sidePreview.triggersBurst).toBe(false);
    expect(sidePreview.strikeTargetId).toBeNull();
    const hDodge = createHarness([heroDodge, bomberNearby]);
    expect(castNightswallowSkill(hDodge.ctx, heroDodge, 'W', createNightswallowRuntimeState(), 0, 0, 0, sidePoint)).toBe(true);
    expect(heroDodge.pos.x).toBeCloseTo(sidePoint.x, 2);
    expect(heroDodge.pos.y).toBeCloseTo(sidePoint.y, 2);
    expect(bomberNearby.hp).toBe(500);

    // Manual W (F) aimed behind a facing-south enemy lands at exact aimed behind-point, triggers backstab burst, and matches reset prediction 1:1!
    const heroW = createHeroUnit(6, { x: 600, y: 1120 });
    const victimW = createEnemy(15, { x: 600, y: 920 }, { hp: 200, maxHp: 600, facing: Math.PI / 2, magicResist: 20 });
    const behindAim = { x: 600, y: 875 }; // player deliberately aims 45px north (behind south-facing victimW)
    const wPreview = computeNightswallowWBlinkPreview(heroW, behindAim, [victimW], 0, 1200, 1800);
    expect(wPreview.canCast).toBe(true);
    expect(wPreview.blinkDest.x).toBeCloseTo(behindAim.x, 2);
    expect(wPreview.blinkDest.y).toBeCloseTo(behindAim.y, 2);
    expect(wPreview.strikeTargetId).toBe(victimW.id);
    expect(wPreview.burstReason).toBe('backstab');
    expect(wPreview.triggersBurst).toBe(true);
    expect(wPreview.canKillForReset).toBe(true);
    const hW = createHarness([heroW, victimW]);
    expect(castNightswallowSkill(hW.ctx, heroW, 'W', createNightswallowRuntimeState(), 0, 0, 0, behindAim)).toBe(true);
    expect(heroW.pos.x).toBeCloseTo(wPreview.blinkDest.x, 1);
    expect(heroW.pos.y).toBeCloseTo(wPreview.blinkDest.y, 1);
    expect(victimW.alive).toBe(false);
    expect(heroW.skillCooldownTicks!.W).toBe(0); // Reset prediction matched real W reset!

    // M0 playable-bounds clamping parity on W preview
    const bridgeClampedPreview = computeNightswallowWBlinkPreview(
      heroW,
      { x: 900, y: 875 },
      [],
      0,
      1200,
      1800,
      undefined,
      { minX: 462, maxX: 738, minY: 16, maxY: 1784 },
    );
    expect(bridgeClampedPreview.blinkDest.x).toBeLessThanOrEqual(738);

    // Rooted hero W preview reports blockedByRoot = true & canCast = false
    const rootedWPreview = computeNightswallowWBlinkPreview(rootedHero, { x: 600, y: 800 }, [victimW], 0, 1200, 1800);
    expect(rootedWPreview.canCast).toBe(false);
    expect(rootedWPreview.blockedByRoot).toBe(true);

    // P2 partial-shield & heavy-shield closed-form executeHpThreshold exactness check (0 < shield < preS3Dmg AND shield > preS3Dmg)
    const heroShieldCheck = createHeroUnit(6, { x: 600, y: 1120 });
    for (const testShield of [120, 600]) {
      const probe = createEnemy(40, { x: 600, y: 920 }, {
        hp: 400,
        maxHp: 2000,
        shield: testShield,
        armor: 25,
        magicResist: 20,
      });
      const baseEval = computeNightswallowRExecuteThreshold(heroShieldCheck, probe, 0, 0, true);
      expect(baseEval.executeHpThreshold).toBeGreaterThan(10);
      expect(baseEval.executeHpThreshold).toBeLessThan(probe.maxHp);

      const justLethal = { ...probe, hp: baseEval.executeHpThreshold - 0.1 };
      const justSurvive = { ...probe, hp: baseEval.executeHpThreshold + 0.1 };
      expect(computeNightswallowRExecuteThreshold(heroShieldCheck, justLethal, 0, 0, true).canExecute).toBe(true);
      expect(computeNightswallowRExecuteThreshold(heroShieldCheck, justSurvive, 0, 0, true).canExecute).toBe(false);

      // Verify real castNightswallowSkill('R') kills at threshold - 0.5 and spares at threshold + 1.0
      const killHero = createHeroUnit(6, { x: 600, y: 1120 });
      const killVictim = createEnemy(41, { x: 600, y: 920 }, {
        hp: baseEval.executeHpThreshold - 0.5,
        maxHp: 2000,
        shield: testShield,
        armor: 25,
        magicResist: 20,
      });
      const hKill = createHarness([killHero, killVictim]);
      expect(
        castNightswallowSkill(
          hKill.ctx,
          killHero,
          'R',
          createNightswallowRuntimeState(),
          0,
          0,
          0,
          killVictim.pos,
        ),
      ).toBe(true);
      expect(killVictim.alive).toBe(false);

      const liveHero = createHeroUnit(6, { x: 600, y: 1120 });
      const liveVictim = createEnemy(42, { x: 600, y: 920 }, {
        hp: baseEval.executeHpThreshold + 1.0,
        maxHp: 2000,
        shield: testShield,
        armor: 25,
        magicResist: 20,
      });
      const hLive = createHarness([liveHero, liveVictim]);
      expect(
        castNightswallowSkill(
          hLive.ctx,
          liveHero,
          'R',
          createNightswallowRuntimeState(),
          0,
          0,
          0,
          liveVictim.pos,
        ),
      ).toBe(true);
      expect(liveVictim.alive).toBe(true);
    }
  });

  it('[Audit P1-7 & P2-10] R/W previews include M2.2 beast_buff +18% and computeNightswallowQPreview separates 1.65x primary vs 1.0x single-blade floor secondary convergence targets', () => {
    const hero = createHeroUnit(12, { x: 600, y: 1120 });
    const target = createEnemy(10, { x: 600, y: 920 }, { hp: 900, maxHp: 2000, armor: 30, magicResist: 20 });
    const buffedHero: UnitState = {
      ...hero,
      statuses: [{ id: 'bb_ns', kind: 'beast_buff', sourceId: 99, remainingTicks: 600, magnitude: 1 }],
    };

    const rBase = computeNightswallowRExecuteThreshold(hero, target, 0, 0, true);
    const rBuffed = computeNightswallowRExecuteThreshold(buffedHero, target, 0, 0, true);
    // Passive + S1 + S2 each get +18%, which also deepens missing HP before S3 execute (> 1.18x total)
    expect(rBuffed.totalExpectedDamage).toBeGreaterThan(rBase.totalExpectedDamage * 1.18);
    expect(rBuffed.executeHpThreshold).toBeGreaterThan(rBase.executeHpThreshold);

    // Against a boss already past the execute cap, every hit scales linearly by exact 1.18x
    const cappedBoss = createEnemy(11, { x: 600, y: 920 }, { kind: 'boss', hp: 1800, maxHp: 12000, armor: 40, magicResist: 30 });
    const bossBase = computeNightswallowRExecuteThreshold(hero, cappedBoss, 0, 0, true);
    const bossBuffed = computeNightswallowRExecuteThreshold(buffedHero, cappedBoss, 0, 0, true);
    expect(bossBuffed.totalExpectedDamage).toBeCloseTo(bossBase.totalExpectedDamage * 1.18, 2);

    const wAim = { x: 600, y: 880 }; // behind south-facing target -> triggers backstab
    const wBase = computeNightswallowWBlinkPreview(hero, wAim, [target], 0, 1200, 1800);
    const wBuffed = computeNightswallowWBlinkPreview(buffedHero, wAim, [target], 0, 1200, 1800);
    expect(wBuffed.totalExpectedDamage).toBeCloseTo(wBase.totalExpectedDamage * 1.18, 2);

    // Q preview separates closest primary target (1.65x) vs other convergence targets (1.0x single-blade floor)
    const primaryTarget = createEnemy(20, { x: 605, y: 905 });
    const secondaryTarget = createEnemy(21, { x: 645, y: 900 });
    const outTarget = createEnemy(22, { x: 750, y: 900 });
    const qPrev = computeNightswallowQPreview(hero, [primaryTarget, secondaryTarget, outTarget], { x: 600, y: 900 });
    expect(qPrev.primaryConvergeTargetId).toBe(20);
    expect(qPrev.secondaryConvergeTargetIds).toEqual([21]);

    // [Audit P2-1] Self-position Q hover matches castNightswallowSkill('Q') forward 0.65 * range fallback (0px drift)
    const selfQPrev = computeNightswallowQPreview(hero, [primaryTarget], { x: hero.pos.x, y: hero.pos.y });
    expect(selfQPrev.aimPoint.x).toBeCloseTo(hero.pos.x, 3);
    expect(selfQPrev.aimPoint.y).toBeCloseTo(hero.pos.y - NIGHTSWALLOW_Q_RANGE * 0.65, 3);

    // [DiffReviewer Blocking #3] Companion Nightswallow W retreat blink landing behind a dormant neutral beast must NOT provoke or damage it
    const compNs: UnitState = { ...createHeroUnit(6, { x: 400, y: 650 }), id: 77, isPlayer: false };
    const dormantBeast = createEnemy(88, { x: 400, y: 830 }, { kind: 'beast', team: 'neutral', hp: 4000, maxHp: 4000, facing: Math.PI / 2 });
    const hBeast = createHarness([compNs, dormantBeast]);
    const compState = createNightswallowRuntimeState();
    expect(castNightswallowSkill(hBeast.ctx, compNs, 'W', compState, 0, 0, 0, { x: 400, y: 790 })).toBe(true);
    expect(dormantBeast.hp).toBe(4000);
    expect(dormantBeast.statuses.length).toBe(0);
  });

  it('maintains 1:1 preview/sim parity across Q corridor & invulnerable skip, W invulnerable/control/beast guards, E priority interrupts, and R Lv12 stage-exact overkill splash', () => {
    const hero = createHeroUnit(12, { x: 600, y: 1120 });

    // 1) Q preview: skips closer invulnerable target (dist=0) so real enemy (dist=35) gets 1.65x primary,
    //    captures corridor-only enemies along flight path, and companion skips dormant neutral beast.
    const aimPoint = { x: 600, y: 820 };
    const invConverge = createEnemy(101, { x: 600, y: 820 }, {
      statuses: [{ id: 'inv1', kind: 'invulnerable', sourceId: 101, remainingTicks: 60, magnitude: 1 }],
    });
    const realPrimary = createEnemy(102, { x: 635, y: 820 });
    const realSecondary = createEnemy(103, { x: 660, y: 820 });
    const corridorEnemy = createEnemy(104, { x: 625, y: 970 }); // dist=150 from aimPoint (>72+16), dist=25 from segment (<=46+16)
    const outsideEnemy = createEnemy(105, { x: 740, y: 970 });
    const qPrev = computeNightswallowQPreview(
      hero,
      [invConverge, realPrimary, realSecondary, corridorEnemy, outsideEnemy],
      aimPoint,
    );
    expect(qPrev.primaryConvergeTargetId).toBe(102);
    expect(qPrev.secondaryConvergeTargetIds).toEqual([103]);
    expect(qPrev.corridorTargetIds).toEqual([104]);

    const compHero: UnitState = { ...hero, id: 77, isPlayer: false };
    const dormantBeast = createEnemy(106, { x: 600, y: 820 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    });
    const compQPrev = computeNightswallowQPreview(compHero, [dormantBeast, realPrimary], aimPoint);
    expect(compQPrev.primaryConvergeTargetId).toBe(102);
    expect(compQPrev.secondaryConvergeTargetIds).toEqual([]);

    // 2) W preview & live cast: closer invulnerable enemy must NOT steal landing burst from real behind/marked enemy;
    //    lone invulnerable enemy reports triggersBurst=false; stunned/silenced hero reports canCast=false;
    //    companion W preview skips dormant neutral beast.
    const wAim = { x: 600, y: 880 };
    const invCloser = createEnemy(110, { x: 600, y: 900 }, {
      facing: Math.PI / 2,
      statuses: [{ id: 'inv2', kind: 'invulnerable', sourceId: 110, remainingTicks: 60, magnitude: 1 }],
    });
    const realBackstab = createEnemy(111, { x: 600, y: 930 }, {
      facing: Math.PI / 2,
      hp: 800,
      maxHp: 800,
      magicResist: 20,
    });
    const wPrevBoth = computeNightswallowWBlinkPreview(hero, wAim, [invCloser, realBackstab], 0, 1200, 1800);
    expect(wPrevBoth.canCast).toBe(true);
    expect(wPrevBoth.triggersBurst).toBe(true);
    expect(wPrevBoth.strikeTargetId).toBe(111);
    expect(wPrevBoth.burstReason).toBe('backstab');
    expect(wPrevBoth.totalExpectedDamage).toBeGreaterThan(150);

    const wPrevOnlyInv = computeNightswallowWBlinkPreview(hero, wAim, [invCloser], 0, 1200, 1800);
    expect(wPrevOnlyInv.canCast).toBe(true);
    expect(wPrevOnlyInv.triggersBurst).toBe(false);
    expect(wPrevOnlyInv.strikeTargetId).toBeNull();
    expect(wPrevOnlyInv.totalExpectedDamage).toBe(0);

    const hWInv = createHarness([hero, invCloser, realBackstab]);
    const stWInv = createNightswallowRuntimeState();
    expect(castNightswallowSkill(hWInv.ctx, hero, 'W', stWInv, 0, 0, 0, wAim)).toBe(true);
    expect(realBackstab.hp).toBeCloseTo(800 - wPrevBoth.totalExpectedDamage, 1);

    const silencedHero: UnitState = {
      ...createHeroUnit(12, { x: 600, y: 1120 }),
      statuses: [{ id: 'sil1', kind: 'silence', sourceId: 99, remainingTicks: 60, magnitude: 1 }],
    };
    expect(computeNightswallowWBlinkPreview(silencedHero, wAim, [realBackstab]).canCast).toBe(false);

    const compWPrevBeast = computeNightswallowWBlinkPreview(
      { ...createHeroUnit(6, { x: 400, y: 650 }), id: 77, isPlayer: false },
      { x: 400, y: 790 },
      [{ ...dormantBeast, pos: { x: 400, y: 830 }, facing: Math.PI / 2 }],
    );
    expect(compWPrevBeast.triggersBurst).toBe(false);
    expect(compWPrevBeast.strikeTargetId).toBeNull();

    // 3) E preview: identifies bomber / healer / splitter interrupts, skips invulnerable & outside-lair dormant beast,
    //    and reports exact 1.6s (Lv2) / 2.2s (Lv9) silence duration + control-lock canCast.
    const eHeroLv2 = createHeroUnit(2, { x: 600, y: 1000 });
    const eHeroLv9 = createHeroUnit(9, { x: 600, y: 1000 });
    const eBomber = createEnemy(120, { x: 600, y: 900 }, { minionArchetype: 'bomber' });
    const eHealer = createEnemy(121, { x: 680, y: 1000 }, { minionArchetype: 'healer' });
    const eSplitter = createEnemy(122, { x: 520, y: 1000 }, { minionArchetype: 'elite', eliteAffix: 'splitter' });
    const eMelee = createEnemy(123, { x: 600, y: 1080 }, { minionArchetype: 'melee' });
    const eInvuln = createEnemy(124, { x: 600, y: 950 }, {
      minionArchetype: 'bomber',
      statuses: [{ id: 'inv3', kind: 'invulnerable', sourceId: 124, remainingTicks: 60, magnitude: 1 }],
    });
    const eDormantFar = createEnemy(125, { x: 600, y: 860 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    }); // dist 140 > 115px lair proximity, inside 180px E radius
    const eUnits = [eBomber, eHealer, eSplitter, eMelee, eInvuln, eDormantFar];

    const ePrevLv2 = computeNightswallowEPreview(eHeroLv2, eUnits);
    expect(ePrevLv2.canCast).toBe(true);
    expect(ePrevLv2.silenceDurationSeconds).toBeCloseTo(1.6, 2);
    expect(ePrevLv2.affectedTargetIds).toEqual([120, 121, 122, 123]);
    expect(ePrevLv2.priorityInterruptTargetIds).toEqual([120, 121, 122]);

    const ePrevLv9 = computeNightswallowEPreview(eHeroLv9, eUnits);
    expect(ePrevLv9.silenceDurationSeconds).toBeCloseTo(2.2, 2);
    expect(computeNightswallowEPreview(createHeroUnit(1, { x: 600, y: 1000 }), eUnits).canCast).toBe(false);
    expect(computeNightswallowEPreview(silencedHero, eUnits).canCast).toBe(false);

    // 4) R preview: control-lock guard, invulnerable target flag, stage-exact Lv12 overkill damage (Passive / S1 / S2 / S3),
    //    and 140px splash target filter (excludes target, invulnerable, and dormant neutral beast).
    const rHeroLv12 = createHeroUnit(12, { x: 600, y: 1120 });
    const rTargetInv = createEnemy(130, { x: 600, y: 920 }, {
      hp: 100,
      maxHp: 1000,
      statuses: [{ id: 'inv4', kind: 'invulnerable', sourceId: 130, remainingTicks: 60, magnitude: 1 }],
    });
    const rPrevInv = computeNightswallowRExecuteThreshold(rHeroLv12, rTargetInv, 0, 0, true);
    expect(rPrevInv.targetInvulnerable).toBe(true);
    expect(rPrevInv.totalExpectedDamage).toBe(0);
    expect(rPrevInv.canExecute).toBe(false);
    expect(rPrevInv.executeHpThreshold).toBe(0);
    expect(rPrevInv.expectedOverkillDamage).toBe(0);

    const rTargetSilCheck = createEnemy(131, { x: 600, y: 920 }, { hp: 200, maxHp: 1000 });
    const rPrevSilenced = computeNightswallowRExecuteThreshold(silencedHero, rTargetSilCheck, 0, 0, true);
    expect(rPrevSilenced.canCast).toBe(false);
    expect(rPrevSilenced.canExecute).toBe(false);
    expect(rPrevSilenced.executeHpThreshold).toBeGreaterThan(200);
    expect(rPrevSilenced.expectedOverkillDamage).toBe(0);

    // Verify Lv12 expectedOverkillDamage matches real castNightswallowSkill('R') splash across all 4 kill stages:
    // Passive-kill (hp=80), S1-kill (hp=240), S2-kill (hp=400), and S3-kill (hp=650)!
    for (const testHp of [80, 240, 400, 650]) {
      const stageHero = createHeroUnit(12, { x: 600, y: 1120 });
      const stageVictim = createEnemy(140, { x: 600, y: 920 }, {
        hp: testHp,
        maxHp: 1200,
        armor: 0,
        magicResist: 0,
      });
      const stageNeighbor = createEnemy(141, { x: 660, y: 920 }, {
        hp: 2000,
        maxHp: 2000,
        armor: 0,
        magicResist: 0,
      });
      const stagePreview = computeNightswallowRExecuteThreshold(stageHero, stageVictim, 0, 0, true);
      expect(stagePreview.canExecute).toBe(true);
      expect(stagePreview.expectedOverkillDamage).toBeGreaterThan(0);

      const hStage = createHarness([stageHero, stageVictim, stageNeighbor]);
      expect(
        castNightswallowSkill(
          hStage.ctx,
          stageHero,
          'R',
          createNightswallowRuntimeState(),
          0,
          0,
          0,
          stageVictim.pos,
          stageVictim.id,
        ),
      ).toBe(true);
      expect(stageVictim.alive).toBe(false);
      const actualSplash = 2000 - stageNeighbor.hp;
      expect(actualSplash).toBeCloseTo(stagePreview.expectedOverkillDamage, 1);
    }

    // Lv6 R has no overkill splash -> expectedOverkillDamage MUST be 0 even when executable
    const rHeroLv6 = createHeroUnit(6, { x: 600, y: 1120 });
    const lv6Victim = createEnemy(142, { x: 600, y: 920 }, { hp: 100, maxHp: 800, armor: 0, magicResist: 0 });
    const lv6Prev = computeNightswallowRExecuteThreshold(rHeroLv6, lv6Victim, 0, 0, true);
    expect(lv6Prev.canExecute).toBe(true);
    expect(lv6Prev.expectedOverkillDamage).toBe(0);

    // computeNightswallowRSplashTargets filters out target itself, invulnerables, distant units, and dormant neutral beasts
    const splashCenter = createEnemy(150, { x: 600, y: 920 });
    const splashValid = createEnemy(151, { x: 680, y: 920 });
    const splashInv = createEnemy(152, { x: 640, y: 920 }, {
      statuses: [{ id: 'inv5', kind: 'invulnerable', sourceId: 152, remainingTicks: 60, magnitude: 1 }],
    });
    const splashBeast = createEnemy(153, { x: 640, y: 940 }, {
      kind: 'beast',
      team: 'neutral',
      hp: 4000,
      maxHp: 4000,
    });
    const splashFar = createEnemy(154, { x: 800, y: 920 });
    expect(
      computeNightswallowRSplashTargets(rHeroLv12, splashCenter, [
        splashCenter,
        splashValid,
        splashInv,
        splashBeast,
        splashFar,
      ]),
    ).toEqual([151]);
  });

  it('Slice L1: computes Nightswallow Q damage/control-lock and splits E unlocked/blockedByControl/expectedDamage', () => {
    const lv1 = createHeroUnit(1, { x: 600, y: 1120 });
    const eLv1 = computeNightswallowEPreview(lv1, [lv1]);
    expect(eLv1.unlocked).toBe(false);
    expect(eLv1.blockedByControl).toBe(false);
    expect(eLv1.canCast).toBe(false);
    expect(eLv1.expectedDamage).toBe(0);

    const lv12 = createHeroUnit(12, { x: 600, y: 1120 });
    lv12.attackDamage = 150;
    lv12.abilityPower = 80;
    const qPrev = computeNightswallowQPreview(lv12, [lv12], { x: 600, y: 900 });
    const qDef = getHeroDefinition('nightswallow').skills.Q;
    const expectedSingle = qDef.baseValues[2]! + (qDef.adRatio ?? 0) * 150;
    expect(qPrev.blockedByControl).toBe(false);
    expect(qPrev.canCast).toBe(true);
    expect(qPrev.singleBladeDamage).toBeCloseTo(expectedSingle, 4);
    expect(qPrev.primaryConvergeDamage).toBeCloseTo(expectedSingle * 1.65, 4);

    // Non-finite AD/AP fallback cleanly to base values
    const nanHero: UnitState = { ...lv12, attackDamage: Number.NaN, abilityPower: Number.NaN };
    expect(computeNightswallowQPreview(nanHero, [nanHero], { x: 600, y: 900 }).singleBladeDamage).toBeCloseTo(
      qDef.baseValues[2]!,
      4,
    );
    const eDef = getHeroDefinition('nightswallow').skills.E;
    expect(computeNightswallowEPreview(nanHero, [nanHero]).expectedDamage).toBeCloseTo(
      eDef.baseValues[1]!,
      4,
    );

    const eLv12 = computeNightswallowEPreview(lv12, [lv12]);
    expect(eLv12.unlocked).toBe(true);
    expect(eLv12.blockedByControl).toBe(false);
    expect(eLv12.canCast).toBe(true);
    expect(eLv12.expectedDamage).toBeCloseTo(eDef.baseValues[1]! + (eDef.apRatio ?? 0) * 80, 4);

    const stunned: UnitState = {
      ...lv12,
      statuses: [{ id: 'st', kind: 'stun', sourceId: 99, remainingTicks: 20, magnitude: 1 }],
    };
    expect(computeNightswallowQPreview(stunned, [stunned], { x: 600, y: 900 })).toMatchObject({
      blockedByControl: true,
      canCast: false,
    });
    expect(computeNightswallowEPreview(stunned, [stunned])).toMatchObject({
      unlocked: true,
      blockedByControl: true,
      canCast: false,
    });
  });

  it('Audit R5 BUG-1: Nightswallow Q/W/E/R previews require living hero, expose blockedByControl on R/W, and sanitize NaN/negative AD & AP', () => {
    const hero = createHeroUnit(12, { x: 600, y: 1120 });
    hero.attackDamage = 0;
    hero.abilityPower = 0;
    const lowEnemy = createEnemy(90, { x: 600, y: 980 }, { hp: 80, maxHp: 800, facing: Math.PI / 2 }); // 140px north, facing south -> lethal for W & R when alive

    const baseW = computeNightswallowWBlinkPreview(hero, { x: 600, y: 950 }, [lowEnemy], 0, 1200, 1800, lowEnemy.id);
    const baseR = computeNightswallowRExecuteThreshold(hero, lowEnemy, 0, 0, true);
    expect(baseW.canCast).toBe(true);
    expect(baseW.canKillForReset).toBe(true);
    expect(baseR.canCast).toBe(true);
    expect(baseR.canExecute).toBe(true);

    // 1) Dead Nightswallow MUST report canCast: false across Q/W/E/R, and never report canExecute / canKillForReset
    const deadHero: UnitState = { ...hero, alive: false, hp: 0 };
    expect(computeNightswallowQPreview(deadHero, [lowEnemy], lowEnemy.pos).canCast).toBe(false);
    expect(computeNightswallowEPreview(deadHero, [lowEnemy]).canCast).toBe(false);
    const deadW = computeNightswallowWBlinkPreview(deadHero, { x: 600, y: 950 }, [lowEnemy], 0, 1200, 1800, lowEnemy.id);
    expect(deadW.canCast).toBe(false);
    expect(deadW.triggersBurst).toBe(false);
    expect(deadW.canKillForReset).toBe(false);
    const deadR = computeNightswallowRExecuteThreshold(deadHero, lowEnemy, 0, 0, true);
    expect(deadR.canCast).toBe(false);
    expect(deadR.canExecute).toBe(false);
    expect(deadR.expectedOverkillDamage).toBe(0);

    // 2) Stunned Nightswallow exposes blockedByControl: true on R & W previews
    const stunned: UnitState = {
      ...hero,
      statuses: [{ id: 'st_r5', kind: 'stun', sourceId: 99, remainingTicks: 30, magnitude: 1 }],
    };
    expect(computeNightswallowRExecuteThreshold(stunned, lowEnemy, 0, 0, true)).toMatchObject({
      canCast: false,
      blockedByControl: true,
      canExecute: false,
    });
    expect(
      computeNightswallowWBlinkPreview(stunned, { x: 600, y: 950 }, [lowEnemy], 0, 1200, 1800, lowEnemy.id),
    ).toMatchObject({
      canCast: false,
      blockedByControl: true,
    });

    // 3) NaN & negative AD/AP sanitize cleanly to 0 across W & R previews (and passive formula)
    for (const badStat of [Number.NaN, -60]) {
      const badHero: UnitState = { ...hero, attackDamage: badStat, abilityPower: badStat };
      const wBad = computeNightswallowWBlinkPreview(badHero, { x: 600, y: 950 }, [lowEnemy], 0, 1200, 1800, lowEnemy.id);
      const rBad = computeNightswallowRExecuteThreshold(badHero, lowEnemy, 0, 0, true);
      expect(Number.isFinite(wBad.totalExpectedDamage)).toBe(true);
      expect(wBad.totalExpectedDamage).toBeCloseTo(baseW.totalExpectedDamage, 4);
      expect(Number.isFinite(rBad.totalExpectedDamage)).toBe(true);
      expect(rBad.totalExpectedDamage).toBeCloseTo(baseR.totalExpectedDamage, 4);
      expect(Number.isFinite(rBad.executeHpThreshold)).toBe(true);
      expect(rBad.executeHpThreshold).toBeCloseTo(baseR.executeHpThreshold, 4);
    }
  });

  it('[Balance] aligns melee maxHp survivability (595/+56 -> Lv.12 1211) without inflating attackSpeed, Q secondary splash, or burst scaling', () => {
    const def = getHeroDefinition('nightswallow');
    expect(def.baseStats.maxHp).toBe(595);
    expect(def.growthStats.maxHp).toBe(56);
    expect(def.baseStats.maxHp + 11 * def.growthStats.maxHp).toBe(1211);

    // Explicitly guard zero offensive/boss-TTK inflation: attackSpeed, Q secondary, armor, AD, and all skill formulas untouched
    expect(def.baseStats.attackSpeed).toBe(0.9);
    expect(def.growthStats.attackSpeed).toBe(0.013);
    expect(def.baseStats.armor).toBe(22);
    expect(def.baseStats.attackDamage).toBe(64);
    expect(def.growthStats.attackDamage).toBe(4.0);
    expect(NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT).toBe(1);
    expect(def.skills.Q.cooldown).toEqual([8.8, 7.8, 7.0]);
    expect(def.skills.Q.baseValues).toEqual([58, 88, 124]);
    expect(def.skills.Q.adRatio).toBe(0.56);
    expect(def.skills.W.baseValues).toEqual([54, 86, 122]);
    expect(def.skills.E.baseValues).toEqual([60, 105]);
    expect(def.skills.R.baseValues).toEqual([215, 335]);
    expect(def.skills.R.adRatio).toBe(1.0);
  });
});
