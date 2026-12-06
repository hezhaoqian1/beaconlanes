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
import { syncHeroUnitStats } from '../leveling';
import {
  WAYWEAVER_E_PULL_MAX_DISTANCE,
  WAYWEAVER_E_SELF_HASTE,
  WAYWEAVER_E_SLOW_MAGNITUDE,
  WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE,
  WAYWEAVER_PASSIVE_BASE,
  WAYWEAVER_PASSIVE_BONUS_RANGE,
  WAYWEAVER_PASSIVE_LEVEL_DAMAGE,
  WAYWEAVER_PASSIVE_AP_RATIO,
  WAYWEAVER_PASSIVE_MANA_REFUND,
  WAYWEAVER_PASSIVE_SHRED_MIN_FLAT,
  WAYWEAVER_PASSIVE_SHRED_TICKS,
  WAYWEAVER_PASSIVE_SLOW_MAGNITUDE,
  WAYWEAVER_PASSIVE_SLOW_TICKS,
  WAYWEAVER_Q_DELAY_TICKS,
  WAYWEAVER_Q_RADIUS,
  WAYWEAVER_Q_RALLY_AS,
  WAYWEAVER_Q_RALLY_HASTE,
  WAYWEAVER_Q_RALLY_TICKS,
  WAYWEAVER_Q_ROOT_TICKS_BY_RANK,
  WAYWEAVER_R_ALLY_AS_BY_RANK,
  WAYWEAVER_R_ALLY_HASTE,
  WAYWEAVER_R_AURA_REFRESH_TICKS,
  WAYWEAVER_R_DURATION_TICKS,
  WAYWEAVER_R_ENEMY_SLOW,
  WAYWEAVER_R_LV12_ALLY_EXTEND_TICKS,
  WAYWEAVER_R_LV12_EXPIRY_RATIO,
  WAYWEAVER_R_LV12_EXPIRY_ROOT_TICKS,
  WAYWEAVER_R_RADIUS,
  WAYWEAVER_R_RANGE,
  WAYWEAVER_R_ROOT_TICKS_BY_RANK,
  WAYWEAVER_R_SHRED_TICKS,
  WAYWEAVER_W_ALLY_AS_BY_RANK,
  WAYWEAVER_W_ALLY_HASTE,
  WAYWEAVER_W_DURATION_TICKS,
  WAYWEAVER_W_HEAVY_ARMOR_SHRED_MIN_FLAT,
  WAYWEAVER_W_HEAVY_ARMOR_SHRED_TICKS,
  WAYWEAVER_W_RADIUS,
  WAYWEAVER_W_TOTAL_PULSES,
  WAYWEAVER_W_TOWER_AS,
  castWayweaverSkill,
  computeWayweaverEPreview,
  computeWayweaverQPreview,
  computeWayweaverRPreview,
  computeWayweaverWPreview,
  createWayweaverRuntimeState,
  getWayweaverStatOptions,
  isWayweaverShuttleNext,
  onWayweaverBasicAttack,
  snapshotWayweaverRuntime,
  tickWayweaver,
} from '../wayweaver';

function createStubRng(): SeededRng {
  let state = 20261202;
  return {
    seed: 20261202,
    next() {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    },
    int(min, max) {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    pick(items) {
      return items[0]!;
    },
    getState() {
      return state;
    },
  };
}

function createWayweaverHero(
  id: EntityId,
  pos: Vec2,
  level = 12,
  items: string[] = [],
): UnitState {
  const def = getHeroDefinition('wayweaver');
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
    accentColor: 0xa3e635,
    name: def.name,
    heroId: 'wayweaver',
    silhouette: def.silhouette,
    isPlayer: id === 1,
    level,
    xp: 0,
    xpToNext: 140,
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 3, W: 3, E: 2, R: 2 },
    items,
  };
  syncHeroUnitStats(hero);
  hero.hp = hero.maxHp;
  hero.mana = hero.maxMana;
  return hero;
}

function createAllyUnit(
  id: EntityId,
  kind: 'hero' | 'minion' | 'tower',
  pos: Vec2,
): UnitState {
  return {
    id,
    kind,
    team: 'ally',
    lane: 'mid',
    pos: { ...pos },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: kind === 'tower' ? 28 : 16,
    hp: kind === 'tower' ? 1600 : 800,
    maxHp: kind === 'tower' ? 1600 : 800,
    shield: 0,
    mana: 200,
    maxMana: 200,
    attackDamage: 60,
    abilityPower: 0,
    armor: 30,
    magicResist: 25,
    attackSpeed: 0.9,
    attackRange: kind === 'tower' ? 340 : 120,
    moveSpeed: kind === 'tower' ? 0 : 185,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x4ade80,
    name: `${kind}_${id}`,
    ...(kind === 'tower' ? { towerTier: 'outer' as const } : {}),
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
    hp: 1500,
    maxHp: 1500,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 30,
    abilityPower: 0,
    armor: 50,
    magicResist: 40,
    attackSpeed: 0.9,
    attackRange: 50,
    moveSpeed: 100,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xb85cff,
    name: `敌兵_${id}`,
    minionArchetype: 'melee',
    ...opts,
  };
}

function createHarness(units: UnitState[], mapWidth = 1200, mapHeight = 1800) {
  let tick = 100;
  let nextZoneId = 1;
  let statusSeq = 1;
  const events: SimEvent[] = [];
  const zones: ZoneEffectState[] = [];
  const damageLog: Array<DamageRequest & { dealt: number }> = [];

  const ctx: SimContext = {
    get world() {
      return {
        seed: 20261202,
        tick,
        phase: 'wave' as const,
        wave: 6,
        maxWaves: 20,
        phaseRemainingTicks: 0,
        mapWidth,
        mapHeight,
        activeLanes: ['left', 'mid', 'right'] as const,
        laneWaypoints: { left: [], mid: [], right: [] },
        beaconId: 999,
        playerHeroId: 1,
        units,
        projectiles: [],
        zones,
        economy: { gold: 0, totalEarned: 0, lastWaveInterest: 0, kills: 0, lastHits: 0 },
      };
    },
    rng: createStubRng(),
    applyDamage(req) {
      const target = units.find((u) => u.id === req.targetId);
      if (!target || !target.alive || target.hp <= 0) return 0;
      if (target.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
        return 0;
      }
      const dealt = Math.min(target.hp, Math.max(0, req.amount));
      target.hp -= dealt;
      if (target.hp <= 0) {
        target.hp = 0;
        target.alive = false;
      }
      damageLog.push({ ...req, dealt });
      return dealt;
    },
    applyHeal() {
      return 0;
    },
    applyStatus(targetId, effect) {
      const target = units.find((u) => u.id === targetId);
      if (!target || !target.alive) return;
      const st: StatusEffect = {
        ...effect,
        id: `st_${statusSeq++}`,
      };
      target.statuses.push(st);
    },
    displaceUnit(unitId, delta) {
      const target = units.find((u) => u.id === unitId);
      if (!target || !target.alive) return;
      target.pos.x = Math.min(mapWidth - 16, Math.max(16, target.pos.x + delta.x));
      target.pos.y = Math.min(mapHeight - 16, Math.max(16, target.pos.y + delta.y));
    },
    spawnProjectile() {
      return 1;
    },
    spawnZone(spec) {
      const z: ZoneEffectState = { ...spec, id: nextZoneId++ };
      zones.push(z);
      return z.id;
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

  function tickStatuses() {
    for (const u of units) {
      for (let i = u.statuses.length - 1; i >= 0; i -= 1) {
        u.statuses[i]!.remainingTicks -= 1;
        if (u.statuses[i]!.remainingTicks <= 0) {
          u.statuses.splice(i, 1);
        }
      }
    }
  }

  return {
    ctx,
    events,
    zones,
    damageLog,
    stepTicks(n: number, hero: UnitState, state: ReturnType<typeof createWayweaverRuntimeState>) {
      for (let i = 0; i < n; i += 1) {
        tick += 1;
        tickStatuses();
        tickWayweaver(ctx, hero, state);
      }
    },
  };
}

describe('Wayweaver (织路师 · 经纬司阵) unit kit', () => {
  it('Passive 经纬余脉 arms +35 range on BOTH skill cast and 4th attack, slows 120px, dual-shreds controlled target + refunds 12 mana, and preserves lethal splash', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    const baseRange = hero.attackRange;
    const primary = createEnemy(10, { x: 600, y: 950 }, { armor: 100, magicResist: 80 });
    const neighbor = createEnemy(11, { x: 690, y: 950 }); // 90px <= 120 + 16
    const dormantBeast = createEnemy(12, { x: 640, y: 950 }, { kind: 'beast', team: 'neutral' });
    const state = createWayweaverRuntimeState();
    const h = createHarness([hero, primary, neighbor, dormantBeast]);

    // Attacks 1..3 build counter; after 3rd attack, 4th shot gains +35 range!
    for (let i = 1; i <= WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE - 1; i += 1) {
      const res = onWayweaverBasicAttack(h.ctx, hero, primary, state);
      expect(res.triggeredShuttle).toBe(false);
    }
    expect(isWayweaverShuttleNext(state)).toBe(true);
    expect(getWayweaverStatOptions(state).bonusAttackRange).toBe(WAYWEAVER_PASSIVE_BONUS_RANGE);
    expect(hero.attackRange).toBe(baseRange + WAYWEAVER_PASSIVE_BONUS_RANGE);
    expect(snapshotWayweaverRuntime(state).shuttleReady).toBe(true);

    // Pre-apply root to primary and spend some mana to verify dual-shred & +12 mana refund
    primary.statuses.push({
      id: 'ext_root',
      kind: 'root',
      sourceId: 2,
      remainingTicks: 90,
      magnitude: 1,
    });
    hero.mana = hero.maxMana - 40;
    const manaBefore = hero.mana;

    const shot4 = onWayweaverBasicAttack(h.ctx, hero, primary, state);
    expect(shot4.triggeredShuttle).toBe(true);
    expect(hero.attackRange).toBe(baseRange);
    const expectedBonus =
      WAYWEAVER_PASSIVE_BASE +
      WAYWEAVER_PASSIVE_LEVEL_DAMAGE * 12 +
      WAYWEAVER_PASSIVE_AP_RATIO * hero.abilityPower;
    expect(shot4.bonusDamageDealt).toBeCloseTo(expectedBonus, 3);
    expect(shot4.slowedEnemyIds).toEqual([10, 11]); // skips dormant neutral beast (12)!
    expect(dormantBeast.statuses).toHaveLength(0);
    expect(shot4.appliedDualShred).toBe(true);
    expect(shot4.manaRefunded).toBe(WAYWEAVER_PASSIVE_MANA_REFUND);
    expect(hero.mana).toBe(manaBefore + WAYWEAVER_PASSIVE_MANA_REFUND);

    const armorShred = primary.statuses.find((s) => s.kind === 'armor_shred' && s.sourceId === 1)!;
    const mrShred = primary.statuses.find((s) => s.kind === 'mr_shred' && s.sourceId === 1)!;
    expect(armorShred.magnitude).toBe(Math.max(WAYWEAVER_PASSIVE_SHRED_MIN_FLAT, 10));
    expect(mrShred.magnitude).toBe(Math.max(WAYWEAVER_PASSIVE_SHRED_MIN_FLAT, 8));
    expect(armorShred.remainingTicks).toBe(WAYWEAVER_PASSIVE_SHRED_TICKS);

    // Lethal outer basic attack (or chronicle_codex kill before onWayweaverBasicAttack):
    // target.alive=false, hadControlBeforeItems=true, allowRecentlySlainTarget=true -> still splashes 120px slow & refunds 12 mana!
    state.shuttleReady = true;
    const slain = createEnemy(13, { x: 600, y: 950 }, { hp: 0, alive: false });
    const nearbyLive = createEnemy(14, { x: 660, y: 950 });
    const h2 = createHarness([hero, slain, nearbyLive]);
    hero.mana = 100;
    const lethalRes = onWayweaverBasicAttack(h2.ctx, hero, slain, state, undefined, undefined, true, true);
    expect(lethalRes.triggeredShuttle).toBe(true);
    expect(lethalRes.bonusDamageDealt).toBe(0);
    expect(lethalRes.slowedEnemyIds).toEqual([14]);
    expect(lethalRes.manaRefunded).toBe(WAYWEAVER_PASSIVE_MANA_REFUND);
    expect(nearbyLive.statuses.some((s) => s.kind === 'slow' && s.magnitude === WAYWEAVER_PASSIVE_SLOW_MAGNITUDE)).toBe(true);
  });

  it('Q 经纬缚阵 detonates after 0.35s delay, roots enemies, triggers 180px ally/minion rally when >=2 enemies rooted, and matches Q preview 1:1', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 9);
    const allyMinion = createAllyUnit(2, 'minion', { x: 600, y: 1050 }); // 150px from aim (600, 900) <= 180 + 16
    const e1 = createEnemy(10, { x: 560, y: 900 });
    const e2 = createEnemy(11, { x: 640, y: 900 });
    const eOut = createEnemy(12, { x: 600, y: 740 }); // 160px > 135 + 16 = 151
    const units = [hero, allyMinion, e1, e2, eOut];
    const h = createHarness(units);
    const state = createWayweaverRuntimeState();
    const aim = { x: 600, y: 900 };

    const qPrev = computeWayweaverQPreview(hero, units, aim);
    expect(qPrev.hitEnemyIds).toEqual([10, 11]);
    expect(qPrev.willTriggerRally).toBe(true);
    expect(qPrev.rallyAllyIds).toEqual([2]);

    expect(castWayweaverSkill(h.ctx, hero, 'Q', state, aim)).toBe(true);
    expect(state.pendingQs).toHaveLength(1);
    expect(h.damageLog).toHaveLength(0); // delayed, not instant!

    // Same-tick guard: 20 ticks still pending; tick 21 detonates!
    h.stepTicks(WAYWEAVER_Q_DELAY_TICKS - 1, hero, state);
    expect(h.damageLog).toHaveLength(0);
    h.stepTicks(1, hero, state);
    expect(state.pendingQs).toHaveLength(0);
    expect(h.damageLog.map((d) => d.targetId)).toEqual([10, 11]);
    expect(e1.statuses.some((s) => s.kind === 'root' && s.remainingTicks === WAYWEAVER_Q_ROOT_TICKS_BY_RANK[2])).toBe(true);
    expect(e2.statuses.some((s) => s.kind === 'root')).toBe(true);
    expect(eOut.statuses).toHaveLength(0);
    expect(allyMinion.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_Q_RALLY_AS)).toBe(true);
    expect(allyMinion.statuses.some((s) => s.kind === 'haste' && s.magnitude === WAYWEAVER_Q_RALLY_HASTE)).toBe(true);
    expect(state.lastQRallyTriggered).toBe(true);
  });

  it('W 巡路策旗 deals exactly 5 pulses, rallies allies/minions/towers without hijacking beacon_horn status IDs, shreds flying/siege/shield armor, and replaces old banner cleanly', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1100 }, 9);
    const allyHero = createAllyUnit(2, 'hero', { x: 600, y: 920 });
    const tower = createAllyUnit(3, 'tower', { x: 650, y: 900 });
    const flyer = createEnemy(10, { x: 580, y: 900 }, { flying: true, minionArchetype: 'flying', armor: 100 });
    const melee = createEnemy(11, { x: 620, y: 900 }, { minionArchetype: 'melee', armor: 100 });
    const units = [hero, allyHero, tower, flyer, melee];
    const h = createHarness(units);
    const state = createWayweaverRuntimeState();
    const aim = { x: 600, y: 900 };

    // Pre-attach simulated beacon_horn (rally_aura) statuses from sourceId=1 to verify ZERO hijacking!
    tower.statuses.push({
      id: 'rally_tower_as',
      kind: 'attack_speed_buff',
      sourceId: 1,
      remainingTicks: 10,
      magnitude: 0.12,
    });
    allyHero.statuses.push({
      id: 'rally_ally_haste',
      kind: 'haste',
      sourceId: 1,
      remainingTicks: 10,
      magnitude: 0.1,
    });

    const wPrev = computeWayweaverWPreview(hero, units, aim);
    expect(wPrev.allyUnitIds).toEqual([1, 2]); // caster at 200px <= 185 + 17 also stands in banner aura
    expect(wPrev.allyTowerIds).toEqual([3]);
    expect(wPrev.hitEnemyIds).toEqual([10, 11]);
    expect(wPrev.armorShredEnemyIds).toEqual([10]);

    expect(castWayweaverSkill(h.ctx, hero, 'W', state, aim)).toBe(true);
    // beacon_horn status IDs remain untouched at original magnitudes!
    expect(tower.statuses.find((s) => s.id === 'rally_tower_as')?.magnitude).toBe(0.12);
    expect(allyHero.statuses.find((s) => s.id === 'rally_ally_haste')?.magnitude).toBe(0.1);
    // Wayweaver created its own separate tracked buff IDs!
    expect(tower.statuses.some((s) => s.id !== 'rally_tower_as' && s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_W_TOWER_AS)).toBe(true);
    expect(allyHero.statuses.some((s) => s.id !== 'rally_ally_haste' && s.kind === 'haste' && s.magnitude === WAYWEAVER_W_ALLY_HASTE)).toBe(true);
    expect(allyHero.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_W_ALLY_AS_BY_RANK[2])).toBe(true);

    // Flyer receives 12% armor shred; normal melee does not
    expect(flyer.statuses.find((s) => s.kind === 'armor_shred')?.magnitude).toBe(
      Math.max(WAYWEAVER_W_HEAVY_ARMOR_SHRED_MIN_FLAT, 12),
    );
    expect(melee.statuses.some((s) => s.kind === 'armor_shred')).toBe(false);

    // Advance full 5.0s -> exactly 5 total pulses per enemy (t=0,1,2,3,4s) and banner expires cleanly
    h.stepTicks(WAYWEAVER_W_DURATION_TICKS, hero, state);
    expect(state.activeBanner).toBeNull();
    expect(h.damageLog.filter((d) => d.targetId === 10)).toHaveLength(WAYWEAVER_W_TOTAL_PULSES);
    expect(h.damageLog.filter((d) => d.targetId === 10).every((d) => d.sourceKind === 'dot')).toBe(true);
    expect(WAYWEAVER_W_RADIUS).toBe(185);
  });

  it('E 折纬牵引 pulls off-axis enemies perpendicular toward centerline (clamped to map bounds), exempts bosses/beasts, matches preview 1:1, and grants +28% self haste', () => {
    const hero = createWayweaverHero(1, { x: 40, y: 1000 }, 9);
    const offAxis = createEnemy(10, { x: 95, y: 800 }); // signedPerp = +55px -> pulls left to x=40
    const onAxis = createEnemy(11, { x: 40, y: 760 }); // signedPerp = 0 -> NOT in pullableEnemyIds
    const boss = createEnemy(12, { x: 90, y: 780 }, { kind: 'boss' });
    const units = [hero, offAxis, onAxis, boss];
    const h = createHarness(units);
    const state = createWayweaverRuntimeState();
    const aim = { x: 40, y: 600 }; // straight north (0, -1)

    const ePrev = computeWayweaverEPreview(hero, units, aim);
    expect(ePrev.hitEnemyIds).toEqual([10, 11, 12]);
    expect(ePrev.pullableEnemyIds).toEqual([10]); // excludes onAxis (11) & boss (12)!

    expect(castWayweaverSkill(h.ctx, hero, 'E', state, aim)).toBe(true);
    expect(offAxis.pos.x).toBeCloseTo(40, 2); // pulled 55px (<= 65 max) onto centerline
    expect(Math.abs(offAxis.pos.x - 95)).toBeLessThanOrEqual(WAYWEAVER_E_PULL_MAX_DISTANCE + 0.01);
    expect(boss.pos.x).toBe(90); // boss immune to displacement
    expect(offAxis.statuses.some((s) => s.kind === 'slow' && s.magnitude === WAYWEAVER_E_SLOW_MAGNITUDE)).toBe(true);
    expect(hero.statuses.some((s) => s.kind === 'haste' && s.magnitude === WAYWEAVER_E_SELF_HASTE)).toBe(true);
    expect(state.lastEPulledCount).toBe(1);
  });

  it('R 天枢驰援阵 casts across 920px, emits skill_cast before impact damage, prevents weaker passive from extending 25% dual-shred, and fires Lv12 convergence + ally-only extension', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    const farAlly = createAllyUnit(2, 'hero', { x: 600, y: 350 }); // 850px north (<= 920)
    const farTower = createAllyUnit(3, 'tower', { x: 640, y: 320 });
    const boss = createEnemy(10, { x: 600, y: 300 }, { kind: 'boss', hp: 8000, maxHp: 8000, armor: 100, magicResist: 100 });
    const units = [hero, farAlly, farTower, boss];
    const h = createHarness(units);
    const state = createWayweaverRuntimeState();
    const aim = { x: 600, y: 300 }; // 900px <= 920

    const rPrev = computeWayweaverRPreview(hero, units, aim);
    expect(rPrev.range).toBe(WAYWEAVER_R_RANGE);
    expect(rPrev.radius).toBe(WAYWEAVER_R_RADIUS);
    expect(rPrev.hitEnemyIds).toEqual([10]);
    expect(rPrev.allyUnitIds).toEqual([2]);
    expect(rPrev.allyTowerIds).toEqual([3]);
    expect(rPrev.burstsOnExpire).toBe(true);

    let skillCastBeforeDamage = false;
    const origApplyDamage = h.ctx.applyDamage;
    h.ctx.applyDamage = (req) => {
      if (h.events.some((e) => e.type === 'skill_cast' && e.slot === 'R')) {
        skillCastBeforeDamage = true;
      }
      return origApplyDamage(req);
    };

    expect(castWayweaverSkill(h.ctx, hero, 'R', state, aim)).toBe(true);
    expect(skillCastBeforeDamage).toBe(true);
    expect(boss.statuses.some((s) => s.kind === 'root' && s.remainingTicks === WAYWEAVER_R_ROOT_TICKS_BY_RANK[1])).toBe(true);
    const rShred = boss.statuses.find((s) => s.kind === 'armor_shred' && s.sourceId === 1)!;
    expect(rShred.magnitude).toBe(25);
    expect(rShred.remainingTicks).toBe(WAYWEAVER_R_SHRED_TICKS);

    // Advance 2.0s (120 ticks) so R shred has 150 ticks left, then trigger weaker Passive 10% shred -> MUST NOT extend R's 25% shred!
    h.stepTicks(120, hero, state);
    const remainingBeforePassive = rShred.remainingTicks;
    expect(remainingBeforePassive).toBe(WAYWEAVER_R_SHRED_TICKS - 120);
    state.shuttleReady = true;
    onWayweaverBasicAttack(h.ctx, hero, boss, state);
    expect(rShred.magnitude).toBe(25);
    expect(rShred.remainingTicks).toBe(remainingBeforePassive); // NOT extended to 210!

    // Advance remaining 2.5s to Lv12 expiry -> convergence deals 50% impact damage, re-roots 0.8s, and extends ONLY allies by 2.0s!
    const dmgCountBeforeExpiry = h.damageLog.length;
    h.stepTicks(WAYWEAVER_R_DURATION_TICKS - 120, hero, state);
    expect(state.activeArrays).toHaveLength(0);
    const expiryHit = h.damageLog.slice(dmgCountBeforeExpiry).find((d) => d.sourceKind === 'skill')!;
    expect(expiryHit).toBeDefined();
    const expectedImpact = 180 + 0.48 * hero.abilityPower;
    expect(expiryHit.amount).toBeCloseTo(expectedImpact * WAYWEAVER_R_LV12_EXPIRY_RATIO, 3);
    expect(boss.statuses.some((s) => s.kind === 'root' && s.remainingTicks === WAYWEAVER_R_LV12_EXPIRY_ROOT_TICKS)).toBe(true);
    expect(farAlly.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_R_ALLY_AS_BY_RANK[1] && s.remainingTicks === WAYWEAVER_R_LV12_ALLY_EXTEND_TICKS)).toBe(true);
    expect(farAlly.statuses.some((s) => s.kind === 'haste' && s.magnitude === WAYWEAVER_R_ALLY_HASTE && s.remainingTicks === WAYWEAVER_R_LV12_ALLY_EXTEND_TICKS)).toBe(true);
    expect(farTower.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_R_ALLY_AS_BY_RANK[1] && s.remainingTicks === WAYWEAVER_R_LV12_ALLY_EXTEND_TICKS)).toBe(true);
  });

  it('rejects NaN cooldown/mana, stun/silence casts, and clears passive shuttle telemetry on death', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 6);
    const h = createHarness([hero]);
    const state = createWayweaverRuntimeState();

    hero.skillCooldownTicks!.Q = Number.NaN;
    expect(castWayweaverSkill(h.ctx, hero, 'Q', state)).toBe(false);
    hero.skillCooldownTicks!.Q = 0;

    hero.mana = Number.NaN;
    expect(castWayweaverSkill(h.ctx, hero, 'Q', state)).toBe(false);
    hero.mana = hero.maxMana;

    hero.statuses.push({ id: 'st_cc', kind: 'silence', sourceId: 9, remainingTicks: 30, magnitude: 1 });
    expect(castWayweaverSkill(h.ctx, hero, 'Q', state)).toBe(false);
    hero.statuses = [];

    expect(castWayweaverSkill(h.ctx, hero, 'Q', state)).toBe(true);
    expect(snapshotWayweaverRuntime(state, true).shuttleReady).toBe(true);
    hero.alive = false;
    hero.hp = 0;
    h.stepTicks(1, hero, state);
    expect(snapshotWayweaverRuntime(state, false).shuttleReady).toBe(false);
    expect(WAYWEAVER_Q_RADIUS).toBe(135);
    expect(SIM_TICK_RATE).toBe(60);
  });

  it('[Audit P2-1] queues longer lower-magnitude Q rally, Lv12 R haste, and Passive shred as fallbacks so stronger short buffs/debuffs never swallow them or double-stack', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    const ally = createAllyUnit(2, 'hero', { x: 600, y: 1120 });
    const e1 = createEnemy(10, { x: 600, y: 1080 }, { hp: 8000, maxHp: 8000, armor: 100, magicResist: 100 });
    const e2 = createEnemy(11, { x: 620, y: 1080 }, { hp: 8000, maxHp: 8000, armor: 100, magicResist: 100 });
    const h = createHarness([hero, ally, e1, e2]);
    const state = createWayweaverRuntimeState();

    // 1) W banner (+28% AS / +18% MS, 38-tick aura) active -> Q detonates and roots 2 enemies (Q rally: +18% AS / +15% MS for 180 ticks)
    //    Immediately end banner so W's last 38-tick aura expires at tick +38: ally MUST keep 1 buff at a time and transition seamlessly into Q rally for remaining ~142 ticks!
    expect(castWayweaverSkill(h.ctx, hero, 'W', state, { x: 600, y: 1100 })).toBe(true);
    state.activeBanner = null; // Freeze W aura to its remaining 38 ticks
    expect(castWayweaverSkill(h.ctx, hero, 'Q', state, { x: 610, y: 1080 })).toBe(true);
    h.stepTicks(WAYWEAVER_Q_DELAY_TICKS, hero, state); // Q detonates at +21 ticks while W still has 17 ticks left
    expect(state.lastQRallyTriggered).toBe(true);
    // During W tail: strictly 1 AS buff (0.28) and 1 haste (0.18), NEVER stacked or extended to 180!
    expect(ally.statuses.filter((s) => s.kind === 'attack_speed_buff')).toHaveLength(1);
    expect(ally.statuses.find((s) => s.kind === 'attack_speed_buff')!.magnitude).toBe(WAYWEAVER_W_ALLY_AS_BY_RANK[2]);
    expect(ally.statuses.find((s) => s.kind === 'attack_speed_buff')!.remainingTicks).toBeLessThan(30);

    // Step 20 ticks past W expiry -> Q rally fallback MUST now be active on ally (+18% AS / +15% MS, ~160 ticks left)!
    h.stepTicks(20, hero, state);
    const rallyAs = ally.statuses.find((s) => s.kind === 'attack_speed_buff');
    const rallyHaste = ally.statuses.find((s) => s.kind === 'haste');
    expect(rallyAs).toBeDefined();
    expect(rallyAs!.magnitude).toBe(WAYWEAVER_Q_RALLY_AS);
    expect(rallyAs!.remainingTicks).toBeGreaterThan(140);
    expect(rallyHaste).toBeDefined();
    expect(rallyHaste!.magnitude).toBe(WAYWEAVER_Q_RALLY_HASTE);
    expect(rallyHaste!.remainingTicks).toBeGreaterThan(140);

    // 2) R dual shred (25, 270 ticks) near expiry (10 ticks left) -> Passive shuttle applies 10 shred for 210 ticks:
    //    MUST NOT stack or extend 25% shred; once 25% shred expires, Passive 10% shred MUST take over for ~200 ticks!
    e1.statuses = [];
    expect(castWayweaverSkill(h.ctx, hero, 'R', state, { x: 600, y: 1080 })).toBe(true);
    state.activeArrays = []; // isolate initial R shred only
    const rArm = e1.statuses.find((s) => s.kind === 'armor_shred' && s.sourceId === 1)!;
    const rMr = e1.statuses.find((s) => s.kind === 'mr_shred' && s.sourceId === 1)!;
    rArm.remainingTicks = 10;
    rMr.remainingTicks = 10;
    state.shuttleReady = true;
    onWayweaverBasicAttack(h.ctx, hero, e1, state);
    expect(e1.statuses.filter((s) => s.kind === 'armor_shred')).toHaveLength(1);
    expect(rArm.magnitude).toBe(25);
    expect(rArm.remainingTicks).toBe(10);

    h.stepTicks(12, hero, state);
    const fbArm = e1.statuses.find((s) => s.kind === 'armor_shred' && s.sourceId === 1);
    const fbMr = e1.statuses.find((s) => s.kind === 'mr_shred' && s.sourceId === 1);
    expect(fbArm).toBeDefined();
    expect(fbArm!.magnitude).toBe(10);
    expect(fbArm!.remainingTicks).toBeGreaterThan(185);
    expect(fbMr).toBeDefined();
    expect(fbMr!.magnitude).toBe(10);
    expect(fbMr!.remainingTicks).toBeGreaterThan(185);

    // 3) E self-haste (+28% MS, trimmed to 15 ticks) + Lv12 R expiry ally extension (+22% MS, 120 ticks):
    //    After E expires, Wayweaver MUST seamlessly retain +22% MS for remaining ~105 ticks!
    hero.statuses = [];
    hero.skillCooldownTicks!.E = 0;
    hero.skillCooldownTicks!.R = 0;
    hero.mana = hero.maxMana;
    expect(castWayweaverSkill(h.ctx, hero, 'R', state, { x: 600, y: 1180 })).toBe(true);
    state.activeArrays[0]!.remainingTicks = 1; // expire on next tick
    expect(castWayweaverSkill(h.ctx, hero, 'E', state, { x: 600, y: 1080 })).toBe(true);
    const selfHaste = hero.statuses.find((s) => s.kind === 'haste' && s.sourceId === 1)!;
    expect(selfHaste.magnitude).toBe(WAYWEAVER_E_SELF_HASTE);
    selfHaste.remainingTicks = 15;
    h.stepTicks(2, hero, state); // Lv12 R expires -> tries to apply 120-tick +22% haste on hero while +28% has 13 ticks left
    expect(hero.statuses.filter((s) => s.kind === 'haste')).toHaveLength(1);
    expect(hero.statuses.find((s) => s.kind === 'haste')!.magnitude).toBe(WAYWEAVER_E_SELF_HASTE);
    h.stepTicks(16, hero, state); // E expires -> Lv12 R +22% haste fallback takes over!
    const fbSelfHaste = hero.statuses.find((s) => s.kind === 'haste' && s.sourceId === 1);
    expect(fbSelfHaste).toBeDefined();
    expect(fbSelfHaste!.magnitude).toBe(WAYWEAVER_R_ALLY_HASTE);
    expect(fbSelfHaste!.remainingTicks).toBeGreaterThan(90);

    // 4) 3-tier Pareto ladder (R +32% short -> W +28% mid -> Q +18% long):
    //    W MUST NOT inherit Q's 180-tick expiry! Ally steps cleanly 0.32 -> 0.28 (only ~10 ticks) -> 0.18 (remaining ~130 ticks)!
    ally.statuses = [];
    state.asBuffStatusByTarget.delete(ally.id);
    state.hasteStatusByTarget.delete(ally.id);
    state.pendingFallbacks.clear();
    state.activeBanner = null;
    state.activeArrays = [];
    state.pendingQs = [];
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    hero.mana = hero.maxMana;
    e1.statuses = [];
    e2.statuses = [];
    // Cast R (+32% AS, 38 ticks) then freeze array so R aura expires after 38 ticks
    expect(castWayweaverSkill(h.ctx, hero, 'R', state, { x: 600, y: 1100 })).toBe(true);
    state.activeArrays = [];
    // Cast Q (detonates at +21 ticks -> queues Q +18% AS for 180 ticks = expire +201)
    expect(castWayweaverSkill(h.ctx, hero, 'Q', state, { x: 610, y: 1080 })).toBe(true);
    h.stepTicks(WAYWEAVER_Q_DELAY_TICKS, hero, state); // tick +21 (R has 17 ticks left -> expire +38; Q queued expire +201)
    // At tick +30, cast W (+28% AS for 38 ticks -> expire +68, strictly shorter than Q +201) and freeze banner
    h.stepTicks(9, hero, state); // tick +30 (R has 8 ticks left -> expire +38)
    expect(castWayweaverSkill(h.ctx, hero, 'W', state, { x: 600, y: 1100 })).toBe(true);
    state.activeBanner = null;

    // Step 10 ticks to tick +40 (past R expiry +38, inside W +68): MUST hold W +28% AS with ~28 ticks left (NOT 161 ticks!)
    h.stepTicks(10, hero, state);
    const midTierAs = ally.statuses.find((s) => s.kind === 'attack_speed_buff');
    expect(midTierAs).toBeDefined();
    expect(midTierAs!.magnitude).toBe(WAYWEAVER_W_ALLY_AS_BY_RANK[2]);
    expect(midTierAs!.remainingTicks).toBeLessThanOrEqual(32);

    // Step 32 ticks to tick +72 (past W expiry +68, inside Q +201): MUST step down to Q +18% AS with ~129 ticks left!
    h.stepTicks(32, hero, state);
    const lowTierAs = ally.statuses.find((s) => s.kind === 'attack_speed_buff');
    expect(lowTierAs).toBeDefined();
    expect(lowTierAs!.magnitude).toBe(WAYWEAVER_Q_RALLY_AS);
    expect(lowTierAs!.remainingTicks).toBeGreaterThan(115);
  });

  it('Slice J2: aligns Q rallyShortfall, E pullPreviews 1:1 with live pull coordinates, R 4-pulse/Lv12 expiry damage, and control-lock across all 4 previews', () => {
    const lv1Hero = createWayweaverHero(1, { x: 600, y: 1200 }, 1);
    expect(computeWayweaverEPreview(lv1Hero, [lv1Hero], { x: 600, y: 900 }).unlocked).toBe(false);
    expect(computeWayweaverRPreview(lv1Hero, [lv1Hero], { x: 600, y: 900 }).unlocked).toBe(false);
    expect(computeWayweaverRPreview(lv1Hero, [lv1Hero], { x: 600, y: 900 }).pulseTotalDamage).toBe(0);

    // 1. Q rallyShortfall: 0 hits -> 2, 1 hit -> 1, 2 hits -> 0
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    hero.abilityPower = 200;
    const e1 = createEnemy(10, { x: 600, y: 1000 });
    const e2 = createEnemy(11, { x: 620, y: 1000 });
    expect(computeWayweaverQPreview(hero, [hero], { x: 600, y: 1000 }).rallyShortfall).toBe(2);
    expect(computeWayweaverQPreview(hero, [hero, e1], { x: 600, y: 1000 }).rallyShortfall).toBe(1);
    const qTwo = computeWayweaverQPreview(hero, [hero, e1, e2], { x: 600, y: 1000 });
    expect(qTwo.willTriggerRally).toBe(true);
    expect(qTwo.rallyShortfall).toBe(0);

    // 2. Control-lock on Q/W/E/R previews
    const stunned: UnitState = {
      ...hero,
      statuses: [{ id: 'st', kind: 'stun', sourceId: 99, remainingTicks: 20, magnitude: 1 }],
    };
    expect(computeWayweaverQPreview(stunned, [stunned], { x: 600, y: 1000 }).blockedByControl).toBe(true);
    expect(computeWayweaverWPreview(stunned, [stunned], { x: 600, y: 1000 }).blockedByControl).toBe(true);
    expect(computeWayweaverEPreview(stunned, [stunned], { x: 600, y: 1000 }).blockedByControl).toBe(true);
    expect(computeWayweaverRPreview(stunned, [stunned], { x: 600, y: 1000 }).blockedByControl).toBe(true);

    // 3. E pullPreviews match real castWayweaverSkill('E') post-pull coordinates 1:1 (skipping bosses)
    const leftEnemy = createEnemy(20, { x: 550, y: 1020 }); // 50px left of aim axis -> pulled 50px right onto x=600
    const farRightEnemy = createEnemy(21, { x: 670, y: 980 }); // 70px right (within 65+16) -> capped by WAYWEAVER_E_PULL_MAX_DISTANCE (65px)
    const bossEnemy = createEnemy(22, { x: 560, y: 960 }, { kind: 'boss', maxHp: 3000, hp: 3000 });
    const ePrev = computeWayweaverEPreview(
      hero,
      [hero, leftEnemy, farRightEnemy, bossEnemy],
      { x: 600, y: 800 },
      1200,
      1800,
    );
    expect(ePrev.unlocked).toBe(true);
    expect(ePrev.hitEnemyIds).toEqual([20, 21, 22]);
    expect(ePrev.pullableEnemyIds).toEqual([20, 21]);
    expect(ePrev.pullPreviews).toHaveLength(2);

    const h = createHarness([hero, leftEnemy, farRightEnemy, bossEnemy]);
    const state = createWayweaverRuntimeState();
    expect(castWayweaverSkill(h.ctx, hero, 'E', state, { x: 600, y: 800 })).toBe(true);
    const p20 = ePrev.pullPreviews.find((p) => p.targetId === 20)!;
    const p21 = ePrev.pullPreviews.find((p) => p.targetId === 21)!;
    expect(leftEnemy.pos.x).toBeCloseTo(p20.toPos.x, 4);
    expect(leftEnemy.pos.y).toBeCloseTo(p20.toPos.y, 4);
    expect(farRightEnemy.pos.x).toBeCloseTo(p21.toPos.x, 4);
    expect(farRightEnemy.pos.y).toBeCloseTo(p21.toPos.y, 4);
    expect(bossEnemy.pos.x).toBe(560); // boss unpulled

    // 4. R preview: 4-pulse domain damage & Lv12 expiry burst (50% of impact damage)
    const lv6Hero = createWayweaverHero(2, { x: 600, y: 1200 }, 6);
    lv6Hero.abilityPower = 100;
    const rLv6 = computeWayweaverRPreview(lv6Hero, [lv6Hero], { x: 600, y: 700 });
    expect(rLv6.unlocked).toBe(true);
    expect(rLv6.burstsOnExpire).toBe(false);
    // (28 + 0.11 * 100) * 4 = 39 * 4 = 156
    expect(rLv6.pulseTotalDamage).toBeCloseTo(156, 4);
    expect(rLv6.expiryBurstDamage).toBe(0);

    hero.abilityPower = 200;
    const rLv12 = computeWayweaverRPreview(hero, [hero], { x: 600, y: 700 });
    expect(rLv12.burstsOnExpire).toBe(true);
    // (36 + 0.11 * 200) * 4 = 58 * 4 = 232
    expect(rLv12.pulseTotalDamage).toBeCloseTo(232, 4);
    // (180 + 0.48 * 200) * 0.5 = 276 * 0.5 = 138
    expect(rLv12.expiryBurstDamage).toBeCloseTo(138, 4);
  });

  it('Audit P1-1: Q lethal kills on >=2 low-HP enemies still trigger the 180px ally rally buff matching Q preview', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 9);
    const ally = createAllyUnit(2, 'minion', { x: 600, y: 1080 });
    const e1 = createEnemy(10, { x: 590, y: 1000 }, { hp: 40, maxHp: 40, magicResist: 0 });
    const e2 = createEnemy(11, { x: 615, y: 1000 }, { hp: 40, maxHp: 40, magicResist: 0 });

    const preview = computeWayweaverQPreview(hero, [hero, ally, e1, e2], { x: 600, y: 1000 });
    expect(preview.willTriggerRally).toBe(true);

    const h = createHarness([hero, ally, e1, e2]);
    const state = createWayweaverRuntimeState();
    expect(castWayweaverSkill(h.ctx, hero, 'Q', state, { x: 600, y: 1000 })).toBe(true);
    h.stepTicks(WAYWEAVER_Q_DELAY_TICKS, hero, state);

    expect(e1.alive).toBe(false);
    expect(e2.alive).toBe(false);
    const snap = snapshotWayweaverRuntime(state);
    expect(snap.lastQRootedCount).toBe(2);
    expect(snap.lastQRallyTriggered).toBe(true);
    expect(ally.statuses.some((s) => s.kind === 'attack_speed_buff' && s.magnitude === WAYWEAVER_Q_RALLY_AS)).toBe(true);
    expect(ally.statuses.some((s) => s.kind === 'haste' && s.magnitude === WAYWEAVER_Q_RALLY_HASTE)).toBe(true);
  });

  it('Audit P2-1: restores shuttleReady, attack counter, and +35 attackRange when shuttle bonus damage is denied (dealt === 0)', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    const baseRange = hero.attackRange;
    const target = createEnemy(10, { x: 600, y: 950 }, { hp: 120, maxHp: 120 });

    // Case A: skill-armed shuttleReady denied by late invulnerability / beast-leash (applyDamage returns 0)
    const state = createWayweaverRuntimeState();
    state.shuttleReady = true;
    state.shuttleDecayTicks = 240;
    state.shuttleDecayUpdatedTick = 100;
    syncHeroUnitStats(hero, getWayweaverStatOptions(state));
    expect(hero.attackRange).toBe(baseRange + WAYWEAVER_PASSIVE_BONUS_RANGE);

    const h = createHarness([hero, target]);
    const deniedCtx: SimContext = {
      ...h.ctx,
      applyDamage: () => 0,
    };
    const res = onWayweaverBasicAttack(deniedCtx, hero, target, state);
    expect(res.triggeredShuttle).toBe(false);
    expect(state.shuttleReady).toBe(true);
    expect(state.shuttleDecayTicks).toBe(240);
    expect(state.shuttleDecayUpdatedTick).toBe(100);
    expect(isWayweaverShuttleNext(state)).toBe(true);
    expect(hero.attackRange).toBe(baseRange + WAYWEAVER_PASSIVE_BONUS_RANGE);

    // Case B: 4th basic attack cadence denied -> preserves attacksTowardShuttle === 3 & +35 range
    const stateB = createWayweaverRuntimeState();
    stateB.attacksTowardShuttle = WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE - 1;
    syncHeroUnitStats(hero, getWayweaverStatOptions(stateB));
    expect(hero.attackRange).toBe(baseRange + WAYWEAVER_PASSIVE_BONUS_RANGE);

    const resB = onWayweaverBasicAttack(deniedCtx, hero, target, stateB);
    expect(resB.triggeredShuttle).toBe(false);
    expect(stateB.attacksTowardShuttle).toBe(WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE - 1);
    expect(isWayweaverShuttleNext(stateB)).toBe(true);
    expect(hero.attackRange).toBe(baseRange + WAYWEAVER_PASSIVE_BONUS_RANGE);
  });

  it('Audit R7-1: promotes wayweaver pendingFallbacks BEFORE Lv.12 R expiry aftershock damage settles', () => {
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    const boss = createEnemy(10, { x: 600, y: 950 }, { kind: 'boss', hp: 50000, maxHp: 50000, armor: 100, magicResist: 100 });
    const h = createHarness([hero, boss]);
    const state = createWayweaverRuntimeState();

    // t=100: cast Lv.12 R -> 25 mr_shred for 270t (expires at t=370)
    expect(castWayweaverSkill(h.ctx, hero, 'R', state, boss.pos)).toBe(true);
    // Advance 200 ticks to t=300 (R shred has 70t remaining)
    h.stepTicks(200, hero, state);
    // Trigger passive shuttle on CC'd/slowed boss -> queues weaker longer mr_shred=10 for 210t (expires at t=510)
    state.shuttleReady = true;
    state.shuttleDecayTicks = 240;
    expect(onWayweaverBasicAttack(h.ctx, hero, boss, state).triggeredShuttle).toBe(true);

    // Advance 69 ticks to t=369, then simulate Step 1 decay on t=370 so R's 25 mr_shred expires right before tickWayweaver
    h.stepTicks(69, hero, state);
    for (const s of boss.statuses) s.remainingTicks -= 1;
    boss.statuses = boss.statuses.filter((s) => s.remainingTicks > 0);
    expect(boss.statuses.filter((s) => s.kind === 'mr_shred')).toHaveLength(0);

    let observedMrShredOnExpiryBurst = -1;
    const probeCtx: SimContext = {
      ...h.ctx,
      get world() {
        return { ...h.ctx.world, tick: h.ctx.world.tick + 1 };
      },
      applyDamage(req) {
        if (req.targetId === boss.id && req.sourceKind === 'skill') {
          observedMrShredOnExpiryBurst = boss.statuses
            .filter((s) => s.kind === 'mr_shred' && s.remainingTicks > 0)
            .reduce((acc, s) => acc + s.magnitude, 0);
        }
        return h.ctx.applyDamage(req);
      },
    };
    tickWayweaver(probeCtx, hero, state);
    expect(observedMrShredOnExpiryBurst).toBeCloseTo(10, 5);
  });

  it('Audit R7-2: shorter stronger Wayweaver buffs/debuffs queue longer weaker ones instead of extending high magnitude', () => {
    // Part A: Ally Q rally (+18% AS / +15% haste for 180t) -> 1t later brushes Lv.12 R aura (+32% AS / +22% haste for 38t)
    const hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    const ally = createAllyUnit(2, 'hero', { x: 600, y: 1080 });
    const e1 = createEnemy(10, { x: 590, y: 1000 }, { hp: 5000, maxHp: 5000 });
    const e2 = createEnemy(11, { x: 615, y: 1000 }, { hp: 5000, maxHp: 5000 });
    const h = createHarness([hero, ally, e1, e2]);
    const state = createWayweaverRuntimeState();

    expect(castWayweaverSkill(h.ctx, hero, 'Q', state, { x: 600, y: 1000 })).toBe(true);
    h.stepTicks(WAYWEAVER_Q_DELAY_TICKS, hero, state);
    const asAfterQ = ally.statuses.find((s) => s.kind === 'attack_speed_buff');
    expect(asAfterQ?.magnitude).toBeCloseTo(WAYWEAVER_Q_RALLY_AS, 5);
    expect(asAfterQ?.remainingTicks).toBe(WAYWEAVER_Q_RALLY_TICKS); // 180

    // 1 tick later: Q rally has 179t left; cast Lv.12 R over ally (grants 38t aura), then move ally out immediately!
    h.stepTicks(1, hero, state);
    hero.mana = hero.maxMana;
    expect(castWayweaverSkill(h.ctx, hero, 'R', state, ally.pos)).toBe(true);
    ally.pos = { x: 100, y: 1700 }; // leave R array immediately
    const asAfterR = ally.statuses.find((s) => s.kind === 'attack_speed_buff');
    const hasteAfterR = ally.statuses.find((s) => s.kind === 'haste');
    expect(asAfterR?.magnitude).toBeCloseTo(WAYWEAVER_R_ALLY_AS_BY_RANK[1]!, 5);
    expect(asAfterR?.remainingTicks).toBe(WAYWEAVER_R_AURA_REFRESH_TICKS); // 38, NOT 179!
    expect(hasteAfterR?.magnitude).toBeCloseTo(WAYWEAVER_R_ALLY_HASTE, 5);
    expect(hasteAfterR?.remainingTicks).toBe(WAYWEAVER_R_AURA_REFRESH_TICKS); // 38, NOT 179!

    // After 38 ticks, R aura expires and Q rally seamlessly resumes for the remaining 141 ticks
    h.stepTicks(WAYWEAVER_R_AURA_REFRESH_TICKS, hero, state);
    const asAfterStepDown = ally.statuses.find((s) => s.kind === 'attack_speed_buff' && s.remainingTicks > 0);
    const hasteAfterStepDown = ally.statuses.find((s) => s.kind === 'haste' && s.remainingTicks > 0);
    expect(asAfterStepDown?.magnitude).toBeCloseTo(WAYWEAVER_Q_RALLY_AS, 5);
    expect(asAfterStepDown?.remainingTicks).toBe(WAYWEAVER_Q_RALLY_TICKS - 1 - WAYWEAVER_R_AURA_REFRESH_TICKS); // 141
    expect(hasteAfterStepDown?.magnitude).toBeCloseTo(WAYWEAVER_Q_RALLY_HASTE, 5);
    expect(hasteAfterStepDown?.remainingTicks).toBe(WAYWEAVER_Q_RALLY_TICKS - 1 - WAYWEAVER_R_AURA_REFRESH_TICKS); // 141

    // Part B: Enemy heavy unit gets passive armor_shred(10, 210t) + slow(0.20, 120t), 1t later gets W armor_shred(12, 120t) and R slow(0.30, 38t)
    const heavy = createEnemy(12, { x: 600, y: 900 }, {
      minionArchetype: 'shield',
      hp: 20000,
      maxHp: 20000,
      armor: 100,
      magicResist: 100,
    });
    heavy.statuses.push({ id: 'ext_root', kind: 'root', sourceId: 99, remainingTicks: 60, magnitude: 1 });
    const heroB = createWayweaverHero(3, { x: 600, y: 1150 }, 12);
    const hB = createHarness([heroB, heavy]);
    const stateB = createWayweaverRuntimeState();
    stateB.shuttleReady = true;
    stateB.shuttleDecayTicks = 240;
    expect(onWayweaverBasicAttack(hB.ctx, heroB, heavy, stateB).triggeredShuttle).toBe(true);
    expect(heavy.statuses.find((s) => s.kind === 'armor_shred')?.magnitude).toBe(10);
    expect(heavy.statuses.find((s) => s.kind === 'armor_shred')?.remainingTicks).toBe(WAYWEAVER_PASSIVE_SHRED_TICKS); // 210
    expect(heavy.statuses.find((s) => s.kind === 'slow')?.magnitude).toBeCloseTo(WAYWEAVER_PASSIVE_SLOW_MAGNITUDE, 5);
    expect(heavy.statuses.find((s) => s.kind === 'slow')?.remainingTicks).toBe(WAYWEAVER_PASSIVE_SLOW_TICKS); // 120

    // 1 tick later: hit by W banner (armor_shred 12 for 120t), move out immediately
    hB.stepTicks(1, heroB, stateB);
    expect(castWayweaverSkill(hB.ctx, heroB, 'W', stateB, heavy.pos)).toBe(true);
    heavy.pos = { x: 100, y: 100 }; // leave W banner
    const shredAfterW = heavy.statuses.find((s) => s.kind === 'armor_shred' && s.remainingTicks > 0);
    expect(shredAfterW?.magnitude).toBe(12);
    expect(shredAfterW?.remainingTicks).toBe(WAYWEAVER_W_HEAVY_ARMOR_SHRED_TICKS); // 120, NOT 209!

    // Also brush R slow (0.30 for 38t) at same tick, move away immediately
    heroB.mana = heroB.maxMana;
    expect(castWayweaverSkill(hB.ctx, heroB, 'R', stateB, { x: 100, y: 100 })).toBe(true);
    heavy.pos = { x: 1100, y: 1700 };
    const slowAfterR = heavy.statuses.find((s) => s.kind === 'slow' && s.remainingTicks > 0);
    expect(slowAfterR?.magnitude).toBeCloseTo(WAYWEAVER_R_ENEMY_SLOW, 5);
    expect(slowAfterR?.remainingTicks).toBe(WAYWEAVER_R_AURA_REFRESH_TICKS); // 38, NOT 119!

    // After 38t, slow steps down to 0.20 for remaining 81t
    hB.stepTicks(WAYWEAVER_R_AURA_REFRESH_TICKS, heroB, stateB);
    const slowAfterStepDown = heavy.statuses.find((s) => s.kind === 'slow' && s.remainingTicks > 0);
    expect(slowAfterStepDown?.magnitude).toBeCloseTo(WAYWEAVER_PASSIVE_SLOW_MAGNITUDE, 5);
    expect(slowAfterStepDown?.remainingTicks).toBe(WAYWEAVER_PASSIVE_SLOW_TICKS - 1 - WAYWEAVER_R_AURA_REFRESH_TICKS); // 81
  });

  it('[P0-1 fallback] keeps low-level baseValues intact while tightening Lv.12 R rank-2 & high-AP ratios and preserving CC/aura identity', () => {
    const def = getHeroDefinition('wayweaver');
    // Low-level baseValues (Q/W/E all ranks, R rank-1, passive base/level) remain completely untouched
    expect(def.skills.Q.baseValues).toEqual([62, 95, 132]);
    expect(def.skills.W.baseValues).toEqual([100, 150, 210]);
    expect(def.skills.E.baseValues).toEqual([68, 112]);
    expect(def.skills.R.baseValues).toEqual([135, 180]);
    expect(WAYWEAVER_PASSIVE_BASE).toBe(22);
    expect(WAYWEAVER_PASSIVE_LEVEL_DAMAGE).toBe(4);

    // Lv.12 full build (AP=310): 2152.7 -> 1837.0 (-14.7%, total 4-skill AP ratio 3.42 -> 2.72, -20.5%)
    const fullBuildAp = 310;
    const passiveOne = WAYWEAVER_PASSIVE_BASE + WAYWEAVER_PASSIVE_LEVEL_DAMAGE * 12 + WAYWEAVER_PASSIVE_AP_RATIO * fullBuildAp;
    const qDmg = def.skills.Q.baseValues[2]! + (def.skills.Q.apRatio ?? 0) * fullBuildAp;
    const wDmg = def.skills.W.baseValues[2]! + (def.skills.W.apRatio ?? 0) * fullBuildAp;
    const eDmg = def.skills.E.baseValues[1]! + (def.skills.E.apRatio ?? 0) * fullBuildAp;
    const rImpact = def.skills.R.baseValues[1]! + (def.skills.R.apRatio ?? 0) * fullBuildAp;
    const lv12Hero = createWayweaverHero(1, { x: 600, y: 1200 }, 12);
    lv12Hero.abilityPower = fullBuildAp;
    const rPrev = computeWayweaverRPreview(lv12Hero, [lv12Hero], { x: 600, y: 700 });
    const fullCombo = passiveOne + qDmg + wDmg + eDmg + rImpact + rPrev.pulseTotalDamage + rPrev.expiryBurstDamage;
    expect(fullCombo).toBeCloseTo(1837.0, 1);

    // Core CC, 920px cross-lane R, pull, and ally/tower auras untouched
    expect(WAYWEAVER_R_RANGE).toBe(920);
    expect(WAYWEAVER_Q_ROOT_TICKS_BY_RANK).toEqual([66, 81, 96]);
    expect(WAYWEAVER_R_ROOT_TICKS_BY_RANK).toEqual([90, 120]);
    expect(WAYWEAVER_R_LV12_EXPIRY_ROOT_TICKS).toBe(48);
    expect(WAYWEAVER_E_PULL_MAX_DISTANCE).toBe(65);
    expect(WAYWEAVER_W_TOWER_AS).toBe(0.15);
    expect(WAYWEAVER_R_ALLY_AS_BY_RANK).toEqual([0.25, 0.32]);
  });
});
