import {
  getHeroDefinition,
  getSkillRankIndex,
} from '../../data/heroes';
import {
  SIM_TICK_RATE,
  type EntityId,
  type SimContext,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../contracts';
import { computeEffectiveCooldown } from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel } from './leveling';

// ── 磐石卫·铁壁主题色 ──────────────────────────────────────────────
export const IRONWALL_SIGNATURE_COLOR = 0xc89b54;
export const IRONWALL_ACCENT_COLOR = 0xf3d08a;

// ── 被动「磐岩承压」常量 ────────────────────────────────────────────
export const IRONWALL_MAX_ROCK_STACKS = 10;
export const IRONWALL_PASSIVE_DR_PER_STACK = 0.01;
export const IRONWALL_PASSIVE_DECAY_TICKS = 5 * SIM_TICK_RATE; // 5.0s = 300 ticks
export const IRONWALL_PASSIVE_SHOCKWAVE_RADIUS = 190;
export const IRONWALL_PASSIVE_SHOCKWAVE_BASE = 32;
export const IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO = 0.035;
export const IRONWALL_PASSIVE_SLOW_MAGNITUDE = 0.3;
export const IRONWALL_PASSIVE_SLOW_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 1.5s = 90 ticks
export const IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS = 20;
export const IRONWALL_PASSIVE_SHIELD_BASE = 32;
export const IRONWALL_PASSIVE_SHIELD_HP_RATIO = 0.035;
export const IRONWALL_PASSIVE_SHIELD_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks

// ── Q「裂垣震步」常量 ───────────────────────────────────────────────
export const IRONWALL_Q_DASH_DISTANCE = 260;
export const IRONWALL_Q_HALF_WIDTH = 55;
export const IRONWALL_Q_END_RADIUS = 120;
export const IRONWALL_Q_GATHER_AHEAD = 32;
export const IRONWALL_Q_PULL_RATIO = 0.65;
export const IRONWALL_Q_PULL_MAX_DISTANCE = 110;
export const IRONWALL_Q_REFUND_MIN_HITS = 3;
export const IRONWALL_Q_REFUND_RATIO = 0.35;
export const IRONWALL_Q_VFX_RADIUS = 120;
export const IRONWALL_Q_VFX_TICKS = 18;

// ── W「玄甲壁垒」常量 ───────────────────────────────────────────────
export const IRONWALL_W_DAMAGE_REDUCTION = 0.12;
export const IRONWALL_W_TOWER_SHARE_RADIUS = 260;
export const IRONWALL_W_TOWER_SHIELD_RATIO = 0.5;
export const IRONWALL_W_VFX_TICKS = 24;

// ── E「战吼聚潮」常量 ───────────────────────────────────────────────
export const IRONWALL_E_ARMOR_SHRED_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks
export const IRONWALL_E_ARMOR_SHRED_RATIOS: readonly number[] = Object.freeze([0.18, 0.28]);
export const IRONWALL_E_VFX_TICKS = 20;

// ── R「千钧封岳」常量 ───────────────────────────────────────────────
export const IRONWALL_R_INITIAL_RATIO = 0.4;
export const IRONWALL_R_PERIODIC_RATIO = 0.6;
export const IRONWALL_R_PULSE_INTERVAL_TICKS = 30;
export const IRONWALL_R_DETONATE_RATIO = 0.5;
export const IRONWALL_R_DETONATE_SLOW_MAGNITUDE = 0.35;
export const IRONWALL_R_DETONATE_SLOW_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 1.5s = 90 ticks
export const IRONWALL_R_DETONATE_VFX_TICKS = 22;

interface ActiveSealRing {
  center: Vec2;
  radius: number;
  remainingTicks: number;
  createdTick: number;
  pulseCountdown: number;
  pulseDamage: number;
  detonateOnExpire: boolean;
  detonateDamage: number;
  armorPen: number;
}

export interface IronwallRuntimeState {
  rockStacks: number;
  rockDecayTicks: number;
  passiveDrStatusId: string | null;
  wFortifyTicks: number;
  wDrStatusId: string | null;
  towerShieldShareTicks: number;
  lastSharedTowerId: EntityId | null;
  sharedTowerShieldStatusId: string | null;
  lastQHitCount: number;
  lastQRefunded: boolean;
  lastTauntCount: number;
  tauntRemainingTicks: number;
  shockwaveFlashTicks: number;
  inShockwave: boolean;
  sealRings: ActiveSealRing[];
}

export interface IronwallHudSnapshot {
  readonly rockStacks: number;
  readonly maxRockStacks: number;
  readonly rockDecayRemainingSeconds: number;
  /** 当前「岩契」提供的被动减伤百分比（0~9，对应 0%~9%）。 */
  readonly passiveDrPercent: number;
  readonly wFortifyRemainingSeconds: number;
  readonly towerShieldShareActive: boolean;
  readonly lastSharedTowerId: EntityId | null;
  readonly lastQHitCount: number;
  readonly lastQRefunded: boolean;
  readonly lastTauntCount: number;
  readonly activeSealRings: number;
  readonly shockwaveFlashRemainingSeconds: number;
}

export interface IronwallDamageTakenOutcome {
  readonly rockStacks: number;
  readonly triggeredShockwave: boolean;
  readonly shockwaveHitIds: readonly EntityId[];
  readonly shieldGranted: number;
}

export function createIronwallRuntimeState(): IronwallRuntimeState {
  return {
    rockStacks: 0,
    rockDecayTicks: 0,
    passiveDrStatusId: null,
    wFortifyTicks: 0,
    wDrStatusId: null,
    towerShieldShareTicks: 0,
    lastSharedTowerId: null,
    sharedTowerShieldStatusId: null,
    lastQHitCount: 0,
    lastQRefunded: false,
    lastTauntCount: 0,
    tauntRemainingTicks: 0,
    shockwaveFlashTicks: 0,
    inShockwave: false,
    sealRings: [],
  };
}

export function snapshotIronwallRuntime(
  state: IronwallRuntimeState | undefined,
): IronwallHudSnapshot {
  if (!state) {
    return {
      rockStacks: 0,
      maxRockStacks: IRONWALL_MAX_ROCK_STACKS,
      rockDecayRemainingSeconds: 0,
      passiveDrPercent: 0,
      wFortifyRemainingSeconds: 0,
      towerShieldShareActive: false,
      lastSharedTowerId: null,
      lastQHitCount: 0,
      lastQRefunded: false,
      lastTauntCount: 0,
      activeSealRings: 0,
      shockwaveFlashRemainingSeconds: 0,
    };
  }
  return {
    rockStacks: state.rockStacks,
    maxRockStacks: IRONWALL_MAX_ROCK_STACKS,
    rockDecayRemainingSeconds: Number((state.rockDecayTicks / SIM_TICK_RATE).toFixed(2)),
    passiveDrPercent: Math.round(state.rockStacks * IRONWALL_PASSIVE_DR_PER_STACK * 100),
    wFortifyRemainingSeconds: Number((state.wFortifyTicks / SIM_TICK_RATE).toFixed(2)),
    towerShieldShareActive: state.towerShieldShareTicks > 0,
    lastSharedTowerId: state.lastSharedTowerId,
    lastQHitCount: state.lastQHitCount,
    lastQRefunded: state.lastQRefunded,
    lastTauntCount: state.lastTauntCount,
    activeSealRings: state.sealRings.length,
    shockwaveFlashRemainingSeconds: Number(
      (state.shockwaveFlashTicks / SIM_TICK_RATE).toFixed(2),
    ),
  };
}

function safeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function resolveAimDirection(hero: UnitState, targetPos?: Vec2): Vec2 {
  if (targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)) {
    const dx = targetPos.x - hero.pos.x;
    const dy = targetPos.y - hero.pos.y;
    const len = Math.hypot(dx, dy);
    if (Number.isFinite(len) && len > 1e-4) {
      return { x: dx / len, y: dy / len };
    }
  }
  const facing = Number.isFinite(hero.facing) ? hero.facing : 0;
  return { x: Math.cos(facing), y: Math.sin(facing) };
}

function distanceToSegment(a: Vec2, b: Vec2, p: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-8) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq));
  const cx = a.x + abx * t;
  const cy = a.y + aby * t;
  return Math.hypot(p.x - cx, p.y - cy);
}

function isUnitAlive(ctx: SimContext, unit: UnitState): boolean {
  const live = ctx.getUnit(unit.id) ?? unit;
  return live.alive && live.hp > 0;
}

function displaceUnitSafe(ctx: SimContext, unit: UnitState, delta: Vec2): void {
  if (ctx.displaceUnit) {
    ctx.displaceUnit(unit.id, delta);
    return;
  }
  const live = ctx.getUnit(unit.id) ?? unit;
  if (!live.alive || live.hp <= 0 || live.kind === 'tower' || live.kind === 'beacon') {
    return;
  }
  const dx = Number.isFinite(delta.x) ? delta.x : 0;
  const dy = Number.isFinite(delta.y) ? delta.y : 0;
  const radius = safeNonNegative(live.radius);
  const minX = Math.min(radius, ctx.world.mapWidth / 2);
  const maxX = Math.max(minX, ctx.world.mapWidth - radius);
  const minY = Math.min(radius, ctx.world.mapHeight / 2);
  const maxY = Math.max(minY, ctx.world.mapHeight - radius);
  live.pos = {
    x: Math.min(maxX, Math.max(minX, live.pos.x + dx)),
    y: Math.min(maxY, Math.max(minY, live.pos.y + dy)),
  };
}

function getLiveEnemies(
  ctx: SimContext,
  caster: UnitState,
  options?: { readonly isSelfCenteredAoe?: boolean; readonly originPos?: Vec2 },
): UnitState[] {
  const result: UnitState[] = [];
  for (const snapshot of ctx.world.units) {
    const live = ctx.getUnit(snapshot.id) ?? snapshot;
    if (
      live.alive &&
      live.hp > 0 &&
      live.team !== caster.team &&
      !shouldSkipDormantNeutralBeast(caster, live, options)
    ) {
      result.push(live);
    }
  }
  return result;
}

function getHostileUnitsInRadius(
  ctx: SimContext,
  center: Vec2,
  radius: number,
  caster: UnitState,
  options?: { readonly isSelfCenteredAoe?: boolean; readonly originPos?: Vec2 },
): UnitState[] {
  const result: UnitState[] = [];
  const nearby = ctx.getUnitsInRadius(center, radius);
  for (const unit of nearby) {
    const live = ctx.getUnit(unit.id) ?? unit;
    if (
      live.alive &&
      live.hp > 0 &&
      live.team !== caster.team &&
      !shouldSkipDormantNeutralBeast(caster, live, options)
    ) {
      result.push(live);
    }
  }
  return result;
}

function removeStatusById(unit: UnitState, statusId: string | null): void {
  if (statusId === null) {
    return;
  }
  const idx = unit.statuses.findIndex((s) => s.id === statusId);
  if (idx >= 0) {
    unit.statuses.splice(idx, 1);
  }
}

function upsertDamageReductionStatus(
  ctx: SimContext,
  hero: UnitState,
  currentStatusId: string | null,
  magnitude: number,
  durationTicks: number,
): string | null {
  if (currentStatusId !== null) {
    const existing = hero.statuses.find(
      (s) =>
        s.id === currentStatusId &&
        s.kind === 'damage_reduction' &&
        s.remainingTicks > 0,
    );
    if (existing) {
      existing.magnitude = magnitude;
      existing.remainingTicks = durationTicks;
      return existing.id;
    }
  }

  const beforeCount = hero.statuses.length;
  ctx.applyStatus(hero.id, {
    kind: 'damage_reduction',
    sourceId: hero.id,
    remainingTicks: durationTicks,
    magnitude,
  });

  for (let i = hero.statuses.length - 1; i >= beforeCount; i -= 1) {
    const candidate = hero.statuses[i];
    if (
      candidate &&
      candidate.kind === 'damage_reduction' &&
      candidate.sourceId === hero.id
    ) {
      return candidate.id;
    }
  }
  return null;
}

function ensureSkillCooldownRecord(hero: UnitState): Record<SkillSlot, number> {
  if (!hero.skillCooldownTicks) {
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
  }
  return hero.skillCooldownTicks;
}

function canCastSkill(
  hero: UnitState,
  slot: SkillSlot,
): { ok: true; rankIdx: number; manaCost: number; baseCd: number } | { ok: false } {
  if (!hero.alive || hero.hp <= 0) {
    return { ok: false };
  }
  // Root blocks movement/dash skills (Q「裂垣震步」), matching SimWorld's root semantics
  if (
    slot === 'Q' &&
    hero.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0)
  ) {
    return { ok: false };
  }
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex(slot, level);
  if (rankIdx < 0) {
    return { ok: false };
  }
  const cooldowns = ensureSkillCooldownRecord(hero);
  if (!Number.isFinite(cooldowns[slot]) || cooldowns[slot] > 0) {
    return { ok: false };
  }
  const skillDef = getHeroDefinition('ironwall').skills[slot];
  const manaCost = skillDef.manaCost[rankIdx] ?? 0;
  const baseCd = skillDef.cooldown[rankIdx] ?? 1;
  if (!Number.isFinite(hero.mana) || hero.mana < manaCost) {
    return { ok: false };
  }
  return { ok: true, rankIdx, manaCost, baseCd };
}

function tickSealRings(
  ctx: SimContext,
  hero: UnitState,
  state: IronwallRuntimeState,
): void {
  for (let i = state.sealRings.length - 1; i >= 0; i -= 1) {
    const ring = state.sealRings[i];
    if (!ring) continue;

    // Align with SimWorld.updateZones: skip decrement on the same tick the ring was cast
    if (ring.createdTick === ctx.world.tick) {
      ring.createdTick = -1;
      continue;
    }

    ring.remainingTicks -= 1;
    ring.pulseCountdown -= 1;

    if (ring.pulseCountdown <= 0) {
      ring.pulseCountdown = IRONWALL_R_PULSE_INTERVAL_TICKS;
      const enemies = getHostileUnitsInRadius(ctx, ring.center, ring.radius, hero, {
        isSelfCenteredAoe: true,
        originPos: ring.center,
      });
      for (const enemy of enemies) {
        if (!isUnitAlive(ctx, enemy)) continue;
        ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: ring.pulseDamage,
          damageType: 'physical',
          armorPen: ring.armorPen,
          sourceKind: 'dot',
        });
      }
    }

    if (ring.remainingTicks <= 0) {
      if (ring.detonateOnExpire) {
        ctx.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: { x: ring.center.x, y: ring.center.y },
          radius: ring.radius,
          remainingTicks: IRONWALL_R_DETONATE_VFX_TICKS,
          totalTicks: IRONWALL_R_DETONATE_VFX_TICKS,
          color: IRONWALL_ACCENT_COLOR,
          isDangerToPlayer: false,
          label: '千钧引爆',
        });

        const enemies = getHostileUnitsInRadius(ctx, ring.center, ring.radius, hero, {
        isSelfCenteredAoe: true,
        originPos: ring.center,
      });
        for (const enemy of enemies) {
          if (!isUnitAlive(ctx, enemy)) continue;
          const dealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: enemy.id,
            amount: ring.detonateDamage,
            damageType: 'physical',
            armorPen: ring.armorPen,
            sourceKind: 'skill',
            originPos: ring.center,
          });
          if (dealt > 0 && isUnitAlive(ctx, enemy)) {
            ctx.applyStatus(enemy.id, {
              kind: 'slow',
              sourceId: hero.id,
              remainingTicks: IRONWALL_R_DETONATE_SLOW_TICKS,
              magnitude: IRONWALL_R_DETONATE_SLOW_MAGNITUDE,
            });
          }
        }
      }
      state.sealRings.splice(i, 1);
    }
  }
}

/**
 * 铁壁每帧更新：先推进持久 R 封印岩圈（与阵亡状态无关），再推进护盾分担/震波闪光并处理阵亡与被动衰减清理。
 */
export function tickIronwall(
  ctx: SimContext,
  hero: UnitState,
  state: IronwallRuntimeState,
): void {
  const liveHero = ctx.getUnit(hero.id) ?? hero;

  // Persistent R seal rings always advance regardless of hero alive state
  tickSealRings(ctx, liveHero, state);

  if (state.shockwaveFlashTicks > 0) {
    state.shockwaveFlashTicks -= 1;
  }

  if (state.tauntRemainingTicks > 0) {
    state.tauntRemainingTicks -= 1;
    if (state.tauntRemainingTicks <= 0) {
      state.tauntRemainingTicks = 0;
      state.lastTauntCount = 0;
    }
  }

  if (state.towerShieldShareTicks > 0) {
    state.towerShieldShareTicks -= 1;
    if (state.lastSharedTowerId !== null) {
      const tower = ctx.getUnit(state.lastSharedTowerId);
      if (!tower || !tower.alive || tower.hp <= 0) {
        state.towerShieldShareTicks = 0;
        state.sharedTowerShieldStatusId = null;
      } else if (
        state.sharedTowerShieldStatusId !== null &&
        !tower.statuses.some(
          (s) =>
            s.id === state.sharedTowerShieldStatusId &&
            s.remainingTicks > 0 &&
            s.magnitude > 0,
        )
      ) {
        state.towerShieldShareTicks = 0;
        state.sharedTowerShieldStatusId = null;
      }
    }
    if (state.towerShieldShareTicks === 0) {
      state.sharedTowerShieldStatusId = null;
    }
  }

  if (!liveHero.alive) {
    removeStatusById(liveHero, state.passiveDrStatusId);
    removeStatusById(liveHero, state.wDrStatusId);
    state.rockStacks = 0;
    state.tauntRemainingTicks = 0;
    state.lastTauntCount = 0;
    state.rockDecayTicks = 0;
    state.passiveDrStatusId = null;
    state.wFortifyTicks = 0;
    state.wDrStatusId = null;
    return;
  }

  if (state.rockDecayTicks > 0) {
    state.rockDecayTicks -= 1;
    if (state.rockDecayTicks === 0) {
      state.rockStacks = 0;
      removeStatusById(liveHero, state.passiveDrStatusId);
      state.passiveDrStatusId = null;
    }
  }

  if (state.wFortifyTicks > 0) {
    state.wFortifyTicks -= 1;
    if (state.wFortifyTicks === 0) {
      removeStatusById(liveHero, state.wDrStatusId);
      state.wDrStatusId = null;
    }
  }
}

/**
 * 铁壁被动「磐岩承压」：承受有效伤害叠 1 层「岩契」（1~9 层每层 +1% 减伤原地刷新）；
 * 满 10 层先清层移除被动减伤再震出 190 码物理岩波 + 30% 减速 1.5s，最后获 4s 护盾。
 */
export function onIronwallDamageTaken(
  ctx: SimContext,
  hero: UnitState,
  source: UnitState | undefined,
  amount: number,
  state: IronwallRuntimeState,
  armorPen: number = 0,
): IronwallDamageTakenOutcome {
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  if (
    !liveHero.alive ||
    liveHero.hp <= 0 ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    source?.id === liveHero.id ||
    state.inShockwave
  ) {
    return {
      rockStacks: state.rockStacks,
      triggeredShockwave: false,
      shockwaveHitIds: [],
      shieldGranted: 0,
    };
  }

  const nextStacks = state.rockStacks + 1;
  if (nextStacks < IRONWALL_MAX_ROCK_STACKS) {
    state.rockStacks = nextStacks;
    state.rockDecayTicks = IRONWALL_PASSIVE_DECAY_TICKS;
    state.passiveDrStatusId = upsertDamageReductionStatus(
      ctx,
      liveHero,
      state.passiveDrStatusId,
      state.rockStacks * IRONWALL_PASSIVE_DR_PER_STACK,
      IRONWALL_PASSIVE_DECAY_TICKS,
    );
    return {
      rockStacks: state.rockStacks,
      triggeredShockwave: false,
      shockwaveHitIds: [],
      shieldGranted: 0,
    };
  }

  // Reach 10 stacks: clear stacks & remove passive DR status FIRST to prevent re-entrancy
  state.rockStacks = 0;
  state.rockDecayTicks = 0;
  removeStatusById(liveHero, state.passiveDrStatusId);
  state.passiveDrStatusId = null;
  state.shockwaveFlashTicks = IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS;

  const shockwaveHitIds: EntityId[] = [];
  let shieldGranted = 0;

  state.inShockwave = true;
  try {
    const maxHp = safeNonNegative(liveHero.maxHp);
    const shockwaveDamage =
      IRONWALL_PASSIVE_SHOCKWAVE_BASE + maxHp * IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO;

    ctx.spawnZone({
      team: liveHero.team,
      sourceId: liveHero.id,
      pos: { x: liveHero.pos.x, y: liveHero.pos.y },
      radius: IRONWALL_PASSIVE_SHOCKWAVE_RADIUS,
      remainingTicks: IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS,
      totalTicks: IRONWALL_PASSIVE_SHOCKWAVE_VFX_TICKS,
      color: IRONWALL_SIGNATURE_COLOR,
      isDangerToPlayer: false,
      label: '磐岩承压',
    });

    const enemies = getHostileUnitsInRadius(
      ctx,
      liveHero.pos,
      IRONWALL_PASSIVE_SHOCKWAVE_RADIUS,
      liveHero,
      { isSelfCenteredAoe: true, originPos: liveHero.pos },
    );

    for (const enemy of enemies) {
      if (!isUnitAlive(ctx, enemy)) continue;
      const dealt = ctx.applyDamage({
        sourceId: liveHero.id,
        targetId: enemy.id,
        amount: shockwaveDamage,
        damageType: 'physical',
        armorPen,
        sourceKind: 'skill',
        originPos: { x: liveHero.pos.x, y: liveHero.pos.y },
      });
      if (dealt <= 0) continue;
      shockwaveHitIds.push(enemy.id);
      if (isUnitAlive(ctx, enemy)) {
        ctx.applyStatus(enemy.id, {
          kind: 'slow',
          sourceId: liveHero.id,
          remainingTicks: IRONWALL_PASSIVE_SLOW_TICKS,
          magnitude: IRONWALL_PASSIVE_SLOW_MAGNITUDE,
        });
      }
    }

    if (isUnitAlive(ctx, liveHero)) {
      shieldGranted =
        IRONWALL_PASSIVE_SHIELD_BASE + maxHp * IRONWALL_PASSIVE_SHIELD_HP_RATIO;
      ctx.applyStatus(liveHero.id, {
        kind: 'shield',
        sourceId: liveHero.id,
        remainingTicks: IRONWALL_PASSIVE_SHIELD_TICKS,
        magnitude: shieldGranted,
      });
    }
  } finally {
    state.inShockwave = false;
  }

  return {
    rockStacks: state.rockStacks,
    triggeredShockwave: true,
    shockwaveHitIds,
    shieldGranted,
  };
}

/**
 * 施放铁壁 Q / W / E / R 技能。返回 true 表示成功施放。
 */
export function castIronwallSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: IronwallRuntimeState,
  cdr: number,
  armorPen: number,
  targetPos?: Vec2,
): boolean {
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  const check = canCastSkill(liveHero, slot);
  if (!check.ok) {
    return false;
  }

  const def = getHeroDefinition('ironwall');
  const skill = def.skills[slot];
  const { rankIdx, manaCost, baseCd } = check;
  const effectiveCd = computeEffectiveCooldown(baseCd, cdr);
  const baseCdTicks = Math.max(1, Math.round(effectiveCd * SIM_TICK_RATE));
  const maxHp = safeNonNegative(liveHero.maxHp);
  const attackDamage = safeNonNegative(liveHero.attackDamage);

  switch (slot) {
    case 'Q': {
      // 裂垣震步：沿方向冲锋 260 码，撞伤沿途胶囊与终点 95 码敌军并聚拢；命中 >=3 返还 35% CD
      const aimDir = resolveAimDirection(liveHero, targetPos);
      liveHero.facing = Math.atan2(aimDir.y, aimDir.x);

      const startPos: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };
      const dashDist = skill.range || IRONWALL_Q_DASH_DISTANCE;
      displaceUnitSafe(ctx, liveHero, {
        x: aimDir.x * dashDist,
        y: aimDir.y * dashDist,
      });
      const endPos: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };

      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      const cooldowns = ensureSkillCooldownRecord(liveHero);
      cooldowns.Q = baseCdTicks;

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'Q',
        pos: { x: startPos.x, y: startPos.y },
        targetPos: { x: endPos.x, y: endPos.y },
      });

      const halfWidth = (skill.width ?? IRONWALL_Q_HALF_WIDTH * 2) / 2;
      const qDamage =
        (skill.baseValues[rankIdx] ?? 54) +
        attackDamage * (skill.adRatio ?? 0.38) +
        maxHp * (skill.hpRatio ?? 0.03);
      const gatherPoint: Vec2 = {
        x: endPos.x + aimDir.x * IRONWALL_Q_GATHER_AHEAD,
        y: endPos.y + aimDir.y * IRONWALL_Q_GATHER_AHEAD,
      };

      const enemies = getLiveEnemies(ctx, liveHero);
      let hitCount = 0;

      for (const enemy of enemies) {
        if (!isUnitAlive(ctx, enemy)) continue;
        const segDist = distanceToSegment(startPos, endPos, enemy.pos);
        const endDist = Math.hypot(enemy.pos.x - endPos.x, enemy.pos.y - endPos.y);
        if (segDist <= halfWidth + enemy.radius || endDist <= IRONWALL_Q_END_RADIUS) {
          const dealt = ctx.applyDamage({
            sourceId: liveHero.id,
            targetId: enemy.id,
            amount: qDamage,
            damageType: 'physical',
            armorPen,
            sourceKind: 'skill',
            originPos: startPos,
          });
          if (dealt <= 0) continue;
          hitCount += 1;

          if (
            isUnitAlive(ctx, enemy) &&
            enemy.kind !== 'tower' &&
            enemy.kind !== 'beacon'
          ) {
            const dx = gatherPoint.x - enemy.pos.x;
            const dy = gatherPoint.y - enemy.pos.y;
            const d = Math.hypot(dx, dy);
            if (d > 1e-4) {
              const pullDist = Math.min(
                IRONWALL_Q_PULL_MAX_DISTANCE,
                d * IRONWALL_Q_PULL_RATIO,
              );
              displaceUnitSafe(ctx, enemy, {
                x: (dx / d) * pullDist,
                y: (dy / d) * pullDist,
              });
            }
          }
        }
      }

      const refunded = hitCount >= IRONWALL_Q_REFUND_MIN_HITS;
      if (refunded) {
        cooldowns.Q = Math.max(
          1,
          Math.round(baseCdTicks * (1 - IRONWALL_Q_REFUND_RATIO)),
        );
      }
      state.lastQHitCount = hitCount;
      state.lastQRefunded = refunded;

      ctx.spawnZone({
        team: liveHero.team,
        sourceId: liveHero.id,
        pos: { x: endPos.x, y: endPos.y },
        radius: IRONWALL_Q_VFX_RADIUS,
        remainingTicks: IRONWALL_Q_VFX_TICKS,
        totalTicks: IRONWALL_Q_VFX_TICKS,
        color: IRONWALL_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '裂垣震步',
      });

      return true;
    }

    case 'W': {
      // 玄甲壁垒：自身获护盾 + 12% 减伤（210 ticks）；260 码内最近存活我方防御塔同步获 50% 等额护盾
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      ensureSkillCooldownRecord(liveHero).W = baseCdTicks;

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'W',
        pos: { x: liveHero.pos.x, y: liveHero.pos.y },
      });

      const durationTicks = Math.round(
        (skill.duration?.[rankIdx] ?? 3.5) * SIM_TICK_RATE,
      );
      const shieldAmount =
        (skill.baseValues[rankIdx] ?? 75) + maxHp * (skill.hpRatio ?? 0.065);

      ctx.applyStatus(liveHero.id, {
        kind: 'shield',
        sourceId: liveHero.id,
        remainingTicks: durationTicks,
        magnitude: shieldAmount,
      });

      state.wDrStatusId = upsertDamageReductionStatus(
        ctx,
        liveHero,
        state.wDrStatusId,
        IRONWALL_W_DAMAGE_REDUCTION,
        durationTicks,
      );
      state.wFortifyTicks = durationTicks;

      ctx.spawnZone({
        team: liveHero.team,
        sourceId: liveHero.id,
        pos: { x: liveHero.pos.x, y: liveHero.pos.y },
        radius: liveHero.radius + 32,
        remainingTicks: IRONWALL_W_VFX_TICKS,
        totalTicks: IRONWALL_W_VFX_TICKS,
        color: IRONWALL_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '玄甲壁垒',
      });

      const shareRadius = skill.radius ?? IRONWALL_W_TOWER_SHARE_RADIUS;
      const nearbyAllies = ctx.getUnitsInRadius(liveHero.pos, shareRadius, liveHero.team);
      let nearestTower: UnitState | null = null;
      let nearestDist = Number.POSITIVE_INFINITY;

      for (const candidate of nearbyAllies) {
        const liveTower = ctx.getUnit(candidate.id) ?? candidate;
        if (
          liveTower.kind !== 'tower' ||
          liveTower.team !== liveHero.team ||
          !liveTower.alive ||
          liveTower.hp <= 0
        ) {
          continue;
        }
        const d = Math.hypot(
          liveTower.pos.x - liveHero.pos.x,
          liveTower.pos.y - liveHero.pos.y,
        );
        if (d > shareRadius) {
          continue;
        }
        if (
          nearestTower === null ||
          d < nearestDist ||
          (d === nearestDist && liveTower.id < nearestTower.id)
        ) {
          nearestTower = liveTower;
          nearestDist = d;
        }
      }

      if (nearestTower) {
        const sharedShield = shieldAmount * IRONWALL_W_TOWER_SHIELD_RATIO;
        const beforeCount = nearestTower.statuses.length;
        ctx.applyStatus(nearestTower.id, {
          kind: 'shield',
          sourceId: liveHero.id,
          remainingTicks: durationTicks,
          magnitude: sharedShield,
        });
        let createdShieldId: string | null = null;
        for (let i = nearestTower.statuses.length - 1; i >= beforeCount; i -= 1) {
          const st = nearestTower.statuses[i];
          if (st && st.kind === 'shield' && st.sourceId === liveHero.id) {
            createdShieldId = st.id;
            break;
          }
        }
        state.towerShieldShareTicks = durationTicks;
        state.lastSharedTowerId = nearestTower.id;
        state.sharedTowerShieldStatusId = createdShieldId;

        ctx.spawnZone({
          team: liveHero.team,
          sourceId: liveHero.id,
          pos: { x: nearestTower.pos.x, y: nearestTower.pos.y },
          radius: nearestTower.radius + 26,
          remainingTicks: IRONWALL_W_VFX_TICKS,
          totalTicks: IRONWALL_W_VFX_TICKS,
          color: IRONWALL_ACCENT_COLOR,
          isDangerToPlayer: false,
          label: '玄甲护塔',
        });
      } else {
        state.towerShieldShareTicks = 0;
        state.lastSharedTowerId = null;
        state.sharedTowerShieldStatusId = null;
      }

      return true;
    }

    case 'E': {
      // 战吼聚潮：220 码物理伤 + 存活敌军嘲讽 2.0/2.8s + 4s 固定破甲（按目标护甲 18%/28% 原地刷新）
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      ensureSkillCooldownRecord(liveHero).E = baseCdTicks;

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'E',
        pos: { x: liveHero.pos.x, y: liveHero.pos.y },
      });

      const warcryRadius = skill.radius ?? 220;
      const warcryDamage =
        (skill.baseValues[rankIdx] ?? 42) + maxHp * (skill.hpRatio ?? 0.02);
      const tauntTicks = Math.round((skill.duration?.[rankIdx] ?? 2.0) * SIM_TICK_RATE);
      const shredRatio =
        IRONWALL_E_ARMOR_SHRED_RATIOS[
          Math.min(rankIdx, IRONWALL_E_ARMOR_SHRED_RATIOS.length - 1)
        ] ?? 0.18;

      ctx.spawnZone({
        team: liveHero.team,
        sourceId: liveHero.id,
        pos: { x: liveHero.pos.x, y: liveHero.pos.y },
        radius: warcryRadius,
        remainingTicks: IRONWALL_E_VFX_TICKS,
        totalTicks: IRONWALL_E_VFX_TICKS,
        color: IRONWALL_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '战吼聚潮',
      });

      const enemies = getHostileUnitsInRadius(
        ctx,
        liveHero.pos,
        warcryRadius,
        liveHero,
        { isSelfCenteredAoe: true, originPos: liveHero.pos },
      );
      let tauntCount = 0;

      for (const enemy of enemies) {
        if (!isUnitAlive(ctx, enemy)) continue;
        const dealt = ctx.applyDamage({
          sourceId: liveHero.id,
          targetId: enemy.id,
          amount: warcryDamage,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: { x: liveHero.pos.x, y: liveHero.pos.y },
        });
        if (dealt <= 0) continue;

        const liveEnemy = ctx.getUnit(enemy.id) ?? enemy;
        if (!liveEnemy.alive || liveEnemy.hp <= 0) {
          continue;
        }

        if (liveEnemy.kind !== 'tower' && liveEnemy.kind !== 'beacon') {
          ctx.applyStatus(liveEnemy.id, {
            kind: 'taunt',
            sourceId: liveHero.id,
            remainingTicks: tauntTicks,
            magnitude: 1,
          });
          tauntCount += 1;
        }

        const shredMagnitude = safeNonNegative(liveEnemy.armor) * shredRatio;
        if (shredMagnitude > 0) {
          const existingShred = liveEnemy.statuses.find(
            (s) =>
              s.kind === 'armor_shred' &&
              s.sourceId === liveHero.id &&
              s.remainingTicks > 0,
          );
          if (existingShred) {
            existingShred.magnitude = Math.max(existingShred.magnitude, shredMagnitude);
            existingShred.remainingTicks = Math.max(
              existingShred.remainingTicks,
              IRONWALL_E_ARMOR_SHRED_TICKS,
            );
          } else {
            ctx.applyStatus(liveEnemy.id, {
              kind: 'armor_shred',
              sourceId: liveHero.id,
              remainingTicks: IRONWALL_E_ARMOR_SHRED_TICKS,
              magnitude: shredMagnitude,
            });
          }
        }
      }

      state.lastTauntCount = tauntCount;
      state.tauntRemainingTicks = tauntCount > 0 ? tauntTicks : 0;
      return true;
    }

    case 'R': {
      // 千钧封岳：半径 300 码，瞬发 40% 伤 + 定身 3.0/3.8s；每 30 ticks 均分 60% 震伤；12 级到期 50% 二次引爆 + 35% 减速 1.5s
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      ensureSkillCooldownRecord(liveHero).R = baseCdTicks;

      const center: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };
      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'R',
        pos: { x: center.x, y: center.y },
      });

      const ringRadius = skill.radius ?? 300;
      const durationTicks = Math.round(
        (skill.duration?.[rankIdx] ?? 3.0) * SIM_TICK_RATE,
      );
      const totalDmg =
        (skill.baseValues[rankIdx] ?? 120) +
        attackDamage * (skill.adRatio ?? 0.38) +
        maxHp * (skill.hpRatio ?? 0.055);
      const initialDamage = totalDmg * IRONWALL_R_INITIAL_RATIO;

      const enemies = getHostileUnitsInRadius(ctx, center, ringRadius, liveHero, {
        isSelfCenteredAoe: true,
        originPos: center,
      });
      for (const enemy of enemies) {
        if (!isUnitAlive(ctx, enemy)) continue;
        const dealt = ctx.applyDamage({
          sourceId: liveHero.id,
          targetId: enemy.id,
          amount: initialDamage,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: center,
        });
        if (dealt <= 0) continue;
        const liveEnemy = ctx.getUnit(enemy.id) ?? enemy;
        if (
          liveEnemy.alive &&
          liveEnemy.hp > 0 &&
          liveEnemy.kind !== 'tower' &&
          liveEnemy.kind !== 'beacon'
        ) {
          ctx.applyStatus(liveEnemy.id, {
            kind: 'root',
            sourceId: liveHero.id,
            remainingTicks: durationTicks,
            magnitude: 1,
          });
        }
      }

      // Pure visual zone — periodic tremors and Lv12 detonation are driven solely by tickIronwall
      ctx.spawnZone({
        team: liveHero.team,
        sourceId: liveHero.id,
        pos: { x: center.x, y: center.y },
        radius: ringRadius,
        remainingTicks: durationTicks,
        totalTicks: durationTicks,
        color: IRONWALL_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '千钧封岳',
      });

      const pulseCount = Math.max(
        1,
        Math.floor(durationTicks / IRONWALL_R_PULSE_INTERVAL_TICKS),
      );
      state.sealRings.push({
        center: { x: center.x, y: center.y },
        radius: ringRadius,
        remainingTicks: durationTicks,
        createdTick: ctx.world.tick,
        pulseCountdown: IRONWALL_R_PULSE_INTERVAL_TICKS,
        pulseDamage: (totalDmg * IRONWALL_R_PERIODIC_RATIO) / pulseCount,
        detonateOnExpire: rankIdx >= 1,
        detonateDamage: totalDmg * IRONWALL_R_DETONATE_RATIO,
        armorPen,
      });

      return true;
    }
  }
}
