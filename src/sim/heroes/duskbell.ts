import { getHeroDefinition, getSkillRankIndex } from '../../data/heroes';
import {
  SIM_TICK_RATE,
  type EntityId,
  type SimContext,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../contracts';
import {
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
  heroHasItemPassive,
} from '../items/passives';
import { computeEffectiveCooldown } from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel } from './leveling';

// ── 守垣青铎·暮钟主题色（青铜翠青 / 寒玉清辉，与夜潮紫敌兵高反差） ────
export const DUSKBELL_SIGNATURE_COLOR = 0x2dd4bf;
export const DUSKBELL_ACCENT_COLOR = 0x99f6e4;

// ── 被动「余韵镇魂」常量 ────────────────────────────────────────────
export const DUSKBELL_MAX_CHIME_STACKS = 3;
export const DUSKBELL_CHIME_DECAY_TICKS = 7 * SIM_TICK_RATE; // 7.0s = 420 ticks
export const DUSKBELL_PASSIVE_HITS_PER_STACK = 6;
export const DUSKBELL_PASSIVE_HIT_ICD_TICKS = Math.round(0.25 * SIM_TICK_RATE); // 0.25s = 15 ticks 受击计次防多段瞬叠
export const DUSKBELL_PASSIVE_DR_PER_STACK = 0.02; // 每层钟韵 +2% 常驻减伤（满 3 层 6%）
export const DUSKBELL_PASSIVE_GUARD_DR = 0.05; // 普攻清层震波后的 3.5s 护盾期保留 5% 余韵护体减伤
export const DUSKBELL_PASSIVE_RADIUS = 175;
export const DUSKBELL_PASSIVE_BASE = 10;
export const DUSKBELL_PASSIVE_LEVEL_DAMAGE = 2;
export const DUSKBELL_PASSIVE_HP_RATIO = 0.012;
export const DUSKBELL_PASSIVE_AP_RATIO = 0.12;
export const DUSKBELL_PASSIVE_SHIELD_BASE = 28;
export const DUSKBELL_PASSIVE_SHIELD_HP_RATIO = 0.028;
export const DUSKBELL_PASSIVE_SHIELD_TICKS = Math.round(3.5 * SIM_TICK_RATE); // 210 ticks
export const DUSKBELL_PASSIVE_SLOW_MAGNITUDE = 0.25;
export const DUSKBELL_PASSIVE_SLOW_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 90 ticks
export const DUSKBELL_PASSIVE_VFX_TICKS = 20;
export const DUSKBELL_PASSIVE_FLASH_TICKS = Math.round(1.8 * SIM_TICK_RATE);

// ── Q「鸣铎震波」常量 ───────────────────────────────────────────────
export const DUSKBELL_Q_RANGE = 300;
export const DUSKBELL_Q_NEAR_HALF_WIDTH = 50;
export const DUSKBELL_Q_FAR_HALF_WIDTH = 95;
export const DUSKBELL_Q_SLOW_MAGNITUDE = 0.25;
export const DUSKBELL_Q_SLOW_TICKS = 2 * SIM_TICK_RATE; // 120 ticks
export const DUSKBELL_Q_KNOCKBACK_DISTANCE = 45;
export const DUSKBELL_Q_MR_SHRED_RATIO = 0.15;
export const DUSKBELL_Q_MR_SHRED_MIN_FLAT = 4;
export const DUSKBELL_Q_MR_SHRED_TICKS = 4 * SIM_TICK_RATE; // 240 ticks
export const DUSKBELL_Q_VFX_TICKS = 20;

// ── F〔槽位 W〕「青钟护垣」常量 ──────────────────────────────────────
export const DUSKBELL_W_RADIUS = 260;
export const DUSKBELL_W_ENEMY_SLOW_RADIUS = 220;
export const DUSKBELL_W_DAMAGE_REDUCTION = 0.15;
export const DUSKBELL_W_ALLY_SHIELD_RATIO = 0.5;
export const DUSKBELL_W_TOWER_SHIELD_RATIO = 0.25;
export const DUSKBELL_W_ENEMY_SLOW_MAGNITUDE = 0.2;
export const DUSKBELL_W_ENEMY_SLOW_TICKS = 2 * SIM_TICK_RATE; // 120 ticks
export const DUSKBELL_W_VFX_TICKS = 24;

// ── E「定音镇魂」常量 ───────────────────────────────────────────────
export const DUSKBELL_E_RANGE = 360;
export const DUSKBELL_E_RADIUS = 150;
export const DUSKBELL_E_PULL_DISTANCE = 45;
export const DUSKBELL_E_SILENCE_TICKS_BY_RANK: readonly number[] = Object.freeze([
  Math.round(1.4 * SIM_TICK_RATE),
  Math.round(2.0 * SIM_TICK_RATE),
]);
export const DUSKBELL_E_VFX_TICKS = 22;

// ── R「巨钟镇岳」常量 ───────────────────────────────────────────────
export const DUSKBELL_R_RANGE = 380;
export const DUSKBELL_R_RADIUS = 230;
export const DUSKBELL_R_STUN_TICKS_BY_RANK: readonly number[] = Object.freeze([
  Math.round(1.0 * SIM_TICK_RATE),
  Math.round(1.4 * SIM_TICK_RATE),
]);
export const DUSKBELL_R_DURATION_TICKS = 4 * SIM_TICK_RATE; // 240 ticks
export const DUSKBELL_R_PULSE_INTERVAL_TICKS = 30; // 0.5s
export const DUSKBELL_R_PULSE_BASE: readonly number[] = Object.freeze([8, 12]);
export const DUSKBELL_R_PULSE_AP_RATIO = 0.04;
export const DUSKBELL_R_PULSE_HP_RATIO = 0.004;
export const DUSKBELL_R_ZONE_SLOW = 0.25;
export const DUSKBELL_R_ZONE_STATUS_TICKS = 36;
export const DUSKBELL_R_ALLY_DR = 0.18;
export const DUSKBELL_R_EXPIRY_BURST_RATIO = 0.35;
export const DUSKBELL_R_EXPIRY_SHIELD_BASE = 50;
export const DUSKBELL_R_EXPIRY_SHIELD_HP_RATIO = 0.03;
export const DUSKBELL_R_EXPIRY_SHIELD_TICKS = 3 * SIM_TICK_RATE; // 180 ticks
export const DUSKBELL_R_VFX_TICKS = 22;
export const DUSKBELL_R_EXPIRY_FLASH_TICKS = Math.round(2.5 * SIM_TICK_RATE);

interface ActiveBellSanctuary {
  center: Vec2;
  radius: number;
  remainingTicks: number;
  totalTicks: number;
  pulseCountdown: number;
  pulseDamage: number;
  burstOnExpire: boolean;
  expiryBurstDamage: number;
  expiryShieldAmount: number;
  magicPen: number;
  createdTick: number;
}

export interface DuskbellRuntimeState {
  chimeStacks: number;
  chimeDecayTicks: number;
  chimeDecayUpdatedTick: number;
  passiveHitsTowardChime: number;
  passiveHitIcdTicks: number;
  passiveGuardTicks: number;
  passiveGuardUpdatedTick: number;
  passiveDrStatusId: string | null;
  passiveShieldStatusId: string | null;
  wFortifyTicks: number;
  wFortifyUpdatedTick: number;
  lastWAllyShieldedCount: number;
  lastWSharedTowerId: EntityId | null;
  lastQHitCount: number;
  lastQShredCount: number;
  lastESilenceCount: number;
  lastRStunCount: number;
  passiveFlashTicks: number;
  passiveFlashUpdatedTick: number;
  lastPassiveStacksConsumed: number;
  rExpiryFlashTicks: number;
  lastRExpiryHitCount: number;
  sanctuaries: ActiveBellSanctuary[];
}

export interface DuskbellHudSnapshot {
  readonly chimeStacks: number;
  readonly maxChimeStacks: number;
  readonly chimeDecayRemainingSeconds: number;
  /** 当前被动「余韵镇魂」提供的常驻/余韵护体减伤百分比（0 / 2 / 4 / 5 / 6）。 */
  readonly passiveDrPercent?: number;
  readonly wFortifyRemainingSeconds: number;
  readonly lastWAllyShieldedCount: number;
  readonly lastWSharedTowerId: EntityId | null;
  readonly lastQHitCount: number;
  readonly lastQShredCount: number;
  readonly lastESilenceCount: number;
  readonly lastRStunCount: number;
  readonly activeSanctuaries: number;
  readonly sanctuaryRemainingSeconds: number;
  readonly sanctuaryTotalDurationSeconds: number;
  readonly sanctuaryBurstsOnExpire: boolean;
  readonly passiveFlashRemainingSeconds: number;
  readonly lastPassiveStacksConsumed: number;
  readonly rExpiryFlashRemainingSeconds: number;
  readonly lastRExpiryHitCount: number;
}

export interface DuskbellBasicAttackOutcome {
  readonly triggeredChimeWave: boolean;
  readonly stacksConsumed: number;
  readonly hitEnemyIds: readonly EntityId[];
  readonly shieldGranted: number;
  readonly appliedSlow: boolean;
}

export interface DuskbellQPreview {
  readonly origin: Vec2;
  readonly direction: Vec2;
  readonly range: number;
  readonly nearHalfWidth: number;
  readonly farHalfWidth: number;
  readonly blockedByControl: boolean;
  readonly hitEnemyIds: readonly EntityId[];
  readonly shredEnemyIds: readonly EntityId[];
}

export interface DuskbellWPreview {
  readonly center: Vec2;
  readonly shieldRadius: number;
  readonly enemySlowRadius: number;
  readonly blockedByControl: boolean;
  readonly selfShieldAmount: number;
  readonly sharedAllyShieldAmount: number;
  readonly sharedTowerShieldAmount: number;
  readonly allyHeroIds: readonly EntityId[];
  readonly sharedTowerId: EntityId | null;
  readonly slowedEnemyIds: readonly EntityId[];
}

export interface DuskbellEPreview {
  readonly center: Vec2;
  readonly radius: number;
  readonly range: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly hitEnemyIds: readonly EntityId[];
  readonly priorityInterruptTargetIds: readonly EntityId[];
}

export interface DuskbellRPreview {
  readonly center: Vec2;
  readonly radius: number;
  readonly range: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly burstsOnExpire: boolean;
  readonly pulseTotalDamage: number;
  readonly expiryBurstDamage: number;
  readonly expiryAllyShieldAmount: number;
  readonly stunnedEnemyIds: readonly EntityId[];
  readonly protectedAllyIds: readonly EntityId[];
}

export function createDuskbellRuntimeState(): DuskbellRuntimeState {
  return {
    chimeStacks: 0,
    chimeDecayTicks: 0,
    chimeDecayUpdatedTick: -1,
    passiveHitsTowardChime: 0,
    passiveHitIcdTicks: 0,
    passiveGuardTicks: 0,
    passiveGuardUpdatedTick: -1,
    passiveDrStatusId: null,
    passiveShieldStatusId: null,
    wFortifyTicks: 0,
    wFortifyUpdatedTick: -1,
    lastWAllyShieldedCount: 0,
    lastWSharedTowerId: null,
    lastQHitCount: 0,
    lastQShredCount: 0,
    lastESilenceCount: 0,
    lastRStunCount: 0,
    passiveFlashTicks: 0,
    passiveFlashUpdatedTick: -1,
    lastPassiveStacksConsumed: 0,
    rExpiryFlashTicks: 0,
    lastRExpiryHitCount: 0,
    sanctuaries: [],
  };
}

function getEffectiveDuskbellPassiveDr(state: DuskbellRuntimeState): number {
  const stackDr = Math.max(0, state.chimeStacks) * DUSKBELL_PASSIVE_DR_PER_STACK;
  const guardDr = state.passiveGuardTicks > 0 ? DUSKBELL_PASSIVE_GUARD_DR : 0;
  return Math.max(stackDr, guardDr);
}

export function snapshotDuskbellRuntime(
  state: DuskbellRuntimeState | undefined,
): DuskbellHudSnapshot {
  if (!state) {
    return {
      chimeStacks: 0,
      maxChimeStacks: DUSKBELL_MAX_CHIME_STACKS,
      chimeDecayRemainingSeconds: 0,
      passiveDrPercent: 0,
      wFortifyRemainingSeconds: 0,
      lastWAllyShieldedCount: 0,
      lastWSharedTowerId: null,
      lastQHitCount: 0,
      lastQShredCount: 0,
      lastESilenceCount: 0,
      lastRStunCount: 0,
      activeSanctuaries: 0,
      sanctuaryRemainingSeconds: 0,
      sanctuaryTotalDurationSeconds: 0,
      sanctuaryBurstsOnExpire: false,
      passiveFlashRemainingSeconds: 0,
      lastPassiveStacksConsumed: 0,
      rExpiryFlashRemainingSeconds: 0,
      lastRExpiryHitCount: 0,
    };
  }
  let longestSanctuary: ActiveBellSanctuary | undefined;
  for (let i = 0; i < state.sanctuaries.length; i += 1) {
    const cur = state.sanctuaries[i]!;
    if (!longestSanctuary || cur.remainingTicks > longestSanctuary.remainingTicks) {
      longestSanctuary = cur;
    }
  }
  return {
    chimeStacks: state.chimeStacks,
    maxChimeStacks: DUSKBELL_MAX_CHIME_STACKS,
    chimeDecayRemainingSeconds: state.chimeDecayTicks / SIM_TICK_RATE,
    passiveDrPercent: Math.round(getEffectiveDuskbellPassiveDr(state) * 100),
    wFortifyRemainingSeconds: state.wFortifyTicks / SIM_TICK_RATE,
    lastWAllyShieldedCount: state.lastWAllyShieldedCount,
    lastWSharedTowerId: state.lastWSharedTowerId,
    lastQHitCount: state.lastQHitCount,
    lastQShredCount: state.lastQShredCount,
    lastESilenceCount: state.lastESilenceCount,
    lastRStunCount: state.lastRStunCount,
    activeSanctuaries: state.sanctuaries.length,
    sanctuaryRemainingSeconds: longestSanctuary
      ? longestSanctuary.remainingTicks / SIM_TICK_RATE
      : 0,
    sanctuaryTotalDurationSeconds: longestSanctuary
      ? longestSanctuary.totalTicks / SIM_TICK_RATE
      : 0,
    sanctuaryBurstsOnExpire: Boolean(longestSanctuary?.burstOnExpire),
    passiveFlashRemainingSeconds: state.passiveFlashTicks / SIM_TICK_RATE,
    lastPassiveStacksConsumed:
      state.passiveFlashTicks > 0 ? state.lastPassiveStacksConsumed : 0,
    rExpiryFlashRemainingSeconds: state.rExpiryFlashTicks / SIM_TICK_RATE,
    lastRExpiryHitCount: state.rExpiryFlashTicks > 0 ? state.lastRExpiryHitCount : 0,
  };
}

function safeNonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function sanitizePos(pos: Vec2 | undefined): Vec2 {
  if (!pos) {
    return { x: 0, y: 0 };
  }
  return {
    x: Number.isFinite(pos.x) ? pos.x : 0,
    y: Number.isFinite(pos.y) ? pos.y : 0,
  };
}

function isUnitLiving(unit: UnitState | undefined): unit is UnitState {
  return Boolean(unit && unit.alive && unit.hp > 0);
}

function ensureSkillCooldownRecord(hero: UnitState): Record<SkillSlot, number> {
  if (!hero.skillCooldownTicks) {
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
  }
  return hero.skillCooldownTicks;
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
  const radius = Number.isFinite(live.radius) && live.radius > 0 ? live.radius : 0;
  const minX = Math.min(radius, ctx.world.mapWidth / 2);
  const maxX = Math.max(minX, ctx.world.mapWidth - radius);
  const minY = Math.min(radius, ctx.world.mapHeight / 2);
  const maxY = Math.max(minY, ctx.world.mapHeight - radius);
  live.pos = {
    x: Math.min(maxX, Math.max(minX, live.pos.x + dx)),
    y: Math.min(maxY, Math.max(minY, live.pos.y + dy)),
  };
}

function upsertStatusBySourceAndMagnitude(
  ctx: SimContext,
  target: UnitState,
  kind: UnitState['statuses'][number]['kind'],
  sourceId: EntityId,
  magnitude: number,
  remainingTicks: number,
): void {
  const existing = target.statuses.find(
    (s) =>
      s.kind === kind &&
      s.sourceId === sourceId &&
      Math.abs(s.magnitude - magnitude) < 1e-4 &&
      s.remainingTicks > 0,
  );
  if (existing) {
    existing.remainingTicks = Math.max(existing.remainingTicks, remainingTicks);
    return;
  }
  ctx.applyStatus(target.id, {
    kind,
    sourceId,
    remainingTicks,
    magnitude,
  });
}

function hasActiveStatus(
  unit: UnitState,
  kind: UnitState['statuses'][number]['kind'],
): boolean {
  return unit.statuses.some((s) => s.kind === kind && s.remainingTicks > 0);
}

function isSkillBlockedByCrowdControl(hero: UnitState): boolean {
  return hasActiveStatus(hero, 'stun') || hasActiveStatus(hero, 'silence');
}

function distanceBetween(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function resolveAimDirection(hero: UnitState, targetPos?: Vec2): Vec2 {
  if (targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)) {
    const dx = targetPos.x - hero.pos.x;
    const dy = targetPos.y - hero.pos.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) {
      return { x: dx / len, y: dy / len };
    }
  }
  if (Number.isFinite(hero.facing)) {
    return { x: Math.cos(hero.facing), y: Math.sin(hero.facing) };
  }
  return { x: 0, y: -1 };
}

function clampTargetPoint(origin: Vec2, targetPos: Vec2 | undefined, maxRange: number): Vec2 {
  if (!targetPos || !Number.isFinite(targetPos.x) || !Number.isFinite(targetPos.y)) {
    return { x: origin.x, y: origin.y };
  }
  const dx = targetPos.x - origin.x;
  const dy = targetPos.y - origin.y;
  const d = Math.hypot(dx, dy);
  if (d <= maxRange || d <= 1e-4) {
    return { x: targetPos.x, y: targetPos.y };
  }
  const scale = maxRange / d;
  return {
    x: origin.x + dx * scale,
    y: origin.y + dy * scale,
  };
}

function isHighValueMrShredTarget(unit: UnitState): boolean {
  return (
    unit.minionArchetype === 'siege' ||
    unit.minionArchetype === 'elite' ||
    unit.eliteAffix !== undefined ||
    unit.kind === 'boss' ||
    unit.kind === 'beast'
  );
}

/**
 * 1:1 共享扇形判定：Q「鸣铎震波」由近端半宽 50 渐展至 300 码远端半宽 95。
 */
export function isUnitInDuskbellQFan(
  origin: Vec2,
  dir: Vec2,
  targetPos: Vec2,
  targetRadius: number,
): boolean {
  const rx = targetPos.x - origin.x;
  const ry = targetPos.y - origin.y;
  const along = rx * dir.x + ry * dir.y;
  if (along < -targetRadius * 0.5 || along > DUSKBELL_Q_RANGE + targetRadius) {
    return false;
  }
  const t = Math.max(0, Math.min(1, along / DUSKBELL_Q_RANGE));
  const halfWidthAtDist =
    DUSKBELL_Q_NEAR_HALF_WIDTH +
    (DUSKBELL_Q_FAR_HALF_WIDTH - DUSKBELL_Q_NEAR_HALF_WIDTH) * t;
  const perp = Math.abs(rx * -dir.y + ry * dir.x);
  return perp <= halfWidthAtDist + targetRadius;
}

function getLivingHostilesSorted(ctx: SimContext, hero: UnitState): UnitState[] {
  const hostiles: UnitState[] = [];
  for (let i = 0; i < ctx.world.units.length; i += 1) {
    const unit = ctx.world.units[i]!;
    if (
      !isUnitLiving(unit) ||
      unit.team === hero.team ||
      shouldSkipDormantNeutralBeast(hero, unit)
    ) {
      continue;
    }
    hostiles.push(unit);
  }
  hostiles.sort((a, b) => a.id - b.id);
  return hostiles;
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

function recomputeUnitShieldLocal(unit: UnitState): void {
  let total = 0;
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const status = unit.statuses[i]!;
    if (
      status.kind === 'shield' &&
      status.remainingTicks > 0 &&
      Number.isFinite(status.magnitude) &&
      status.magnitude > 0
    ) {
      total += status.magnitude;
    }
  }
  unit.shield = total;
}

function syncDuskbellPassiveDr(
  ctx: SimContext,
  hero: UnitState,
  state: DuskbellRuntimeState,
): void {
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  if (!isUnitLiving(liveHero)) {
    removeStatusById(liveHero, state.passiveDrStatusId);
    state.passiveDrStatusId = null;
    return;
  }
  const effectiveDr = getEffectiveDuskbellPassiveDr(state);
  if (effectiveDr <= 0) {
    removeStatusById(liveHero, state.passiveDrStatusId);
    state.passiveDrStatusId = null;
    return;
  }
  const durationTicks = Math.max(
    state.chimeStacks > 0 ? state.chimeDecayTicks : 0,
    state.passiveGuardTicks,
    1,
  );
  if (state.passiveDrStatusId !== null) {
    const existing = liveHero.statuses.find(
      (s) =>
        s.id === state.passiveDrStatusId &&
        s.kind === 'damage_reduction' &&
        s.remainingTicks > 0,
    );
    if (existing) {
      existing.magnitude = effectiveDr;
      existing.remainingTicks = durationTicks;
      return;
    }
  }
  const beforeCount = liveHero.statuses.length;
  ctx.applyStatus(liveHero.id, {
    kind: 'damage_reduction',
    sourceId: liveHero.id,
    remainingTicks: durationTicks,
    magnitude: effectiveDr,
  });
  for (let i = liveHero.statuses.length - 1; i >= beforeCount; i -= 1) {
    const candidate = liveHero.statuses[i];
    if (candidate && candidate.kind === 'damage_reduction' && candidate.sourceId === liveHero.id) {
      state.passiveDrStatusId = candidate.id;
      return;
    }
  }
  state.passiveDrStatusId = null;
}

function addChimeStack(
  ctx: SimContext,
  hero: UnitState,
  state: DuskbellRuntimeState,
): void {
  state.chimeStacks = Math.min(DUSKBELL_MAX_CHIME_STACKS, state.chimeStacks + 1);
  state.chimeDecayTicks = DUSKBELL_CHIME_DECAY_TICKS;
  state.chimeDecayUpdatedTick = ctx.world.tick;
  syncDuskbellPassiveDr(ctx, hero, state);
}

/**
 * 被动「余韵镇魂」受击回响：暮钟每承受 6 次敌方伤害（含 0.25s 计次间隔防瞬叠）积蓄 1 层「钟韵」（上限 3 层）并刷新衰减计时，
 * 让正面顶线的新手玩家无需纯靠技能蓝耗即可维持 2%~6% 常驻青铜护体减伤与周期钟波护盾。
 */
export function onDuskbellDamageTaken(
  ctx: SimContext,
  hero: UnitState,
  source: UnitState | undefined,
  amount: number,
  state: DuskbellRuntimeState,
): void {
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  if (!isUnitLiving(liveHero) || !Number.isFinite(amount) || amount <= 0) {
    return;
  }
  if (source && source.team === liveHero.team) {
    return;
  }
  if (state.chimeStacks > 0) {
    state.chimeDecayTicks = DUSKBELL_CHIME_DECAY_TICKS;
    state.chimeDecayUpdatedTick = ctx.world.tick;
  }
  if (state.passiveHitIcdTicks > 0) {
    if (state.chimeStacks > 0) {
      syncDuskbellPassiveDr(ctx, liveHero, state);
    }
    return;
  }
  state.passiveHitIcdTicks = DUSKBELL_PASSIVE_HIT_ICD_TICKS;
  state.passiveHitsTowardChime += 1;
  if (state.passiveHitsTowardChime >= DUSKBELL_PASSIVE_HITS_PER_STACK) {
    state.passiveHitsTowardChime = 0;
    addChimeStack(ctx, liveHero, state);
  } else if (state.chimeStacks > 0) {
    syncDuskbellPassiveDr(ctx, liveHero, state);
  }
}

/**
 * 被动「余韵镇魂」：普攻命中实血敌军时消耗全部「钟韵」层数震出范围钟波并自获护盾。
 */
export function onDuskbellBasicAttack(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: DuskbellRuntimeState,
  magicPen = 0,
): DuskbellBasicAttackOutcome {
  if (
    !isUnitLiving(hero) ||
    state.chimeStacks <= 0 ||
    target.team === hero.team ||
    shouldSkipDormantNeutralBeast(hero, target) ||
    hasActiveStatus(target, 'invulnerable')
  ) {
    return {
      triggeredChimeWave: false,
      stacksConsumed: 0,
      hitEnemyIds: [],
      shieldGranted: 0,
      appliedSlow: false,
    };
  }

  const stacks = state.chimeStacks;
  state.chimeStacks = 0;
  state.chimeDecayTicks = 0;
  state.chimeDecayUpdatedTick = -1;
  state.lastPassiveStacksConsumed = stacks;
  state.passiveFlashTicks = DUSKBELL_PASSIVE_FLASH_TICKS;
  state.passiveFlashUpdatedTick = ctx.world.tick;

  const level = sanitizeHeroLevel(hero.level);
  const heroMaxHp = safeNonNegative(hero.maxHp);
  const heroAp = safeNonNegative(hero.abilityPower);
  const perStackDamage =
    DUSKBELL_PASSIVE_BASE +
    DUSKBELL_PASSIVE_LEVEL_DAMAGE * level +
    heroMaxHp * DUSKBELL_PASSIVE_HP_RATIO +
    heroAp * DUSKBELL_PASSIVE_AP_RATIO;
  const waveDamage = perStackDamage * stacks;
  const center: Vec2 = sanitizePos(target.pos);

  const hostiles = getLivingHostilesSorted(ctx, hero);
  const hitEnemyIds: EntityId[] = [];
  let appliedSlow = false;
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (
      enemy.id !== target.id &&
      shouldSkipDormantNeutralBeast(hero, enemy, { isPassiveAura: true })
    ) {
      continue;
    }
    if (distanceBetween(center, enemy.pos) > DUSKBELL_PASSIVE_RADIUS + enemy.radius) {
      continue;
    }
    const dealt = ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: waveDamage,
      damageType: 'magic',
      magicPen,
      sourceKind: 'skill',
      originPos: center,
    });
    if (dealt > 0) {
      hitEnemyIds.push(enemy.id);
      if (stacks >= DUSKBELL_MAX_CHIME_STACKS && isUnitLiving(enemy)) {
        ctx.applyStatus(enemy.id, {
          kind: 'slow',
          sourceId: hero.id,
          remainingTicks: DUSKBELL_PASSIVE_SLOW_TICKS,
          magnitude: DUSKBELL_PASSIVE_SLOW_MAGNITUDE,
        });
        appliedSlow = true;
      }
    }
  }

  const shieldScale = 0.65 + 0.35 * stacks;
  let shieldGranted = 0;
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  if (isUnitLiving(liveHero)) {
    shieldGranted =
      (DUSKBELL_PASSIVE_SHIELD_BASE + heroMaxHp * DUSKBELL_PASSIVE_SHIELD_HP_RATIO) *
      shieldScale;
    // 刷新而非叠层叠加被动护盾；严禁把已受香炉（ember_blessing）增幅过的 prevRemaining 再喂给 applyStatus，
    // 仅传本次原始 shieldGranted 让装备增幅单次生效，随后按 max(prevRemaining, cand.magnitude) 就地保底并重算总盾。
    let prevRemaining = 0;
    if (state.passiveShieldStatusId !== null) {
      const prev = liveHero.statuses.find(
        (s) => s.id === state.passiveShieldStatusId && s.kind === 'shield' && s.remainingTicks > 0,
      );
      if (prev && Number.isFinite(prev.magnitude) && prev.magnitude > 0) {
        prevRemaining = prev.magnitude;
      }
      removeStatusById(liveHero, state.passiveShieldStatusId);
      state.passiveShieldStatusId = null;
    }
    const beforeLen = liveHero.statuses.length;
    ctx.applyStatus(liveHero.id, {
      kind: 'shield',
      sourceId: liveHero.id,
      remainingTicks: DUSKBELL_PASSIVE_SHIELD_TICKS,
      magnitude: shieldGranted,
    });
    for (let i = liveHero.statuses.length - 1; i >= beforeLen; i -= 1) {
      const cand = liveHero.statuses[i];
      if (cand && cand.kind === 'shield' && cand.sourceId === liveHero.id) {
        state.passiveShieldStatusId = cand.id;
        if (prevRemaining > cand.magnitude) {
          cand.magnitude = prevRemaining;
        }
        break;
      }
    }
    recomputeUnitShieldLocal(liveHero);
    state.passiveGuardTicks = DUSKBELL_PASSIVE_SHIELD_TICKS;
    state.passiveGuardUpdatedTick = ctx.world.tick;
    syncDuskbellPassiveDr(ctx, liveHero, state);
  } else {
    state.passiveGuardTicks = 0;
    state.passiveGuardUpdatedTick = -1;
    removeStatusById(liveHero, state.passiveShieldStatusId);
    state.passiveShieldStatusId = null;
    recomputeUnitShieldLocal(liveHero);
    syncDuskbellPassiveDr(ctx, liveHero, state);
  }

  ctx.spawnZone({
    sourceId: hero.id,
    team: hero.team,
    pos: center,
    radius: DUSKBELL_PASSIVE_RADIUS,
    remainingTicks: DUSKBELL_PASSIVE_VFX_TICKS,
    totalTicks: DUSKBELL_PASSIVE_VFX_TICKS,
    color: DUSKBELL_SIGNATURE_COLOR,
    isDangerToPlayer: false,
    label: '余韵镇魂',
  });

  return {
    triggeredChimeWave: true,
    stacksConsumed: stacks,
    hitEnemyIds,
    shieldGranted,
    appliedSlow,
  };
}

/**
 * 暮钟主技能施放入口（Q / W[F] / E / R），统一扣蓝、计冷却、叠被动「钟韵」并结算效果。
 */
export function castDuskbellSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: DuskbellRuntimeState,
  cdr: number,
  magicPen: number,
  targetPos?: Vec2,
): boolean {
  if (!isUnitLiving(hero) || isSkillBlockedByCrowdControl(hero)) {
    return false;
  }

  const heroDef = getHeroDefinition('duskbell');
  const skillDef = heroDef.skills[slot];
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex(slot, level);
  if (rankIdx < 0) {
    return false;
  }

  const cooldownTicks = hero.skillCooldownTicks?.[slot] ?? 0;
  if (!Number.isFinite(cooldownTicks) || cooldownTicks > 0) {
    return false;
  }

  const manaCost = skillDef.manaCost[rankIdx] ?? 0;
  if (!Number.isFinite(hero.mana) || hero.mana < manaCost) {
    return false;
  }

  hero.mana = Math.max(0, hero.mana - manaCost);
  const baseCd = skillDef.cooldown[rankIdx] ?? 0;
  const effCd = computeEffectiveCooldown(baseCd, cdr);
  ensureSkillCooldownRecord(hero)[slot] = Math.max(1, Math.round(effCd * SIM_TICK_RATE));
  addChimeStack(ctx, hero, state);

  const heroMaxHp = safeNonNegative(hero.maxHp);
  const heroAp = safeNonNegative(hero.abilityPower);

  if (slot === 'Q') {
    const dir = resolveAimDirection(hero, targetPos);
    hero.facing = Math.atan2(dir.y, dir.x);
    ctx.emitEvent({
      type: 'skill_cast',
      tick: ctx.world.tick,
      heroId: hero.id,
      slot: 'Q',
      pos: { x: hero.pos.x, y: hero.pos.y },
      targetPos: {
        x: hero.pos.x + dir.x * DUSKBELL_Q_RANGE * 0.5,
        y: hero.pos.y + dir.y * DUSKBELL_Q_RANGE * 0.5,
      },
    });
    const damage =
      (skillDef.baseValues[rankIdx] ?? 0) +
      heroAp * (skillDef.apRatio ?? 0) +
      heroMaxHp * (skillDef.hpRatio ?? 0);

    const hostiles = getLivingHostilesSorted(ctx, hero);
    let hitCount = 0;
    let shredCount = 0;
    for (let i = 0; i < hostiles.length; i += 1) {
      const enemy = hostiles[i]!;
      if (!isUnitInDuskbellQFan(hero.pos, dir, enemy.pos, enemy.radius)) {
        continue;
      }
      const dealt = ctx.applyDamage({
        sourceId: hero.id,
        targetId: enemy.id,
        amount: damage,
        damageType: 'magic',
        magicPen,
        sourceKind: 'skill',
        originPos: { x: hero.pos.x, y: hero.pos.y },
      });
      if (dealt <= 0) {
        continue;
      }
      hitCount += 1;
      if (isUnitLiving(enemy)) {
        ctx.applyStatus(enemy.id, {
          kind: 'slow',
          sourceId: hero.id,
          remainingTicks: DUSKBELL_Q_SLOW_TICKS,
          magnitude: DUSKBELL_Q_SLOW_MAGNITUDE,
        });
        if (isHighValueMrShredTarget(enemy)) {
          const shredFlat = Math.max(
            DUSKBELL_Q_MR_SHRED_MIN_FLAT,
            Math.round(safeNonNegative(enemy.magicResist) * DUSKBELL_Q_MR_SHRED_RATIO),
          );
          const existingShred = enemy.statuses.find(
            (s) =>
              s.kind === 'mr_shred' &&
              s.sourceId === hero.id &&
              s.remainingTicks > 0,
          );
          if (existingShred) {
            existingShred.magnitude = Math.max(
              safeNonNegative(existingShred.magnitude),
              shredFlat,
            );
            existingShred.remainingTicks = Math.max(
              safeNonNegative(existingShred.remainingTicks),
              DUSKBELL_Q_MR_SHRED_TICKS,
            );
          } else {
            ctx.applyStatus(enemy.id, {
              kind: 'mr_shred',
              sourceId: hero.id,
              remainingTicks: DUSKBELL_Q_MR_SHRED_TICKS,
              magnitude: shredFlat,
            });
          }
          shredCount += 1;
        }
        if (enemy.kind !== 'boss' && enemy.kind !== 'tower' && enemy.kind !== 'beacon') {
          const awayDx = enemy.pos.x - hero.pos.x;
          const awayDy = enemy.pos.y - hero.pos.y;
          const awayLen = Math.hypot(awayDx, awayDy);
          const pushDir =
            awayLen > 1e-4 ? { x: awayDx / awayLen, y: awayDy / awayLen } : dir;
          displaceUnitSafe(ctx, enemy, {
            x: pushDir.x * DUSKBELL_Q_KNOCKBACK_DISTANCE,
            y: pushDir.y * DUSKBELL_Q_KNOCKBACK_DISTANCE,
          });
        }
      }
    }

    state.lastQHitCount = hitCount;
    state.lastQShredCount = shredCount;
    ctx.spawnZone({
      sourceId: hero.id,
      team: hero.team,
      pos: {
        x: hero.pos.x + dir.x * (DUSKBELL_Q_RANGE * 0.45),
        y: hero.pos.y + dir.y * (DUSKBELL_Q_RANGE * 0.45),
      },
      radius: 135,
      remainingTicks: DUSKBELL_Q_VFX_TICKS,
      totalTicks: DUSKBELL_Q_VFX_TICKS,
      color: DUSKBELL_SIGNATURE_COLOR,
      isDangerToPlayer: false,
      label: '鸣铎震波',
    });
    return true;
  }

  if (slot === 'W') {
    const durationTicks = Math.round((skillDef.duration?.[rankIdx] ?? 3.5) * SIM_TICK_RATE);
    const selfShield =
      (skillDef.baseValues[rankIdx] ?? 0) + heroMaxHp * (skillDef.hpRatio ?? 0);

    ctx.emitEvent({
      type: 'skill_cast',
      tick: ctx.world.tick,
      heroId: hero.id,
      slot: 'W',
      pos: { x: hero.pos.x, y: hero.pos.y },
    });

    ctx.applyStatus(hero.id, {
      kind: 'shield',
      sourceId: hero.id,
      remainingTicks: durationTicks,
      magnitude: selfShield,
    });
    upsertStatusBySourceAndMagnitude(
      ctx,
      hero,
      'damage_reduction',
      hero.id,
      DUSKBELL_W_DAMAGE_REDUCTION,
      durationTicks,
    );
    state.wFortifyTicks = durationTicks;
    state.wFortifyUpdatedTick = ctx.world.tick;

    // 260 码内友军英雄获 50% 等额护盾、最近存活防御塔获 25% 等额护盾
    const allyHeroes: UnitState[] = [];
    let nearestTower: UnitState | null = null;
    let nearestTowerDist = Infinity;
    for (let i = 0; i < ctx.world.units.length; i += 1) {
      const unit = ctx.world.units[i]!;
      if (!isUnitLiving(unit) || unit.team !== hero.team || unit.id === hero.id) {
        continue;
      }
      const d = distanceBetween(hero.pos, unit.pos);
      if (d > DUSKBELL_W_RADIUS) {
        continue;
      }
      if (unit.kind === 'hero') {
        allyHeroes.push(unit);
      } else if (
        unit.kind === 'tower' &&
        (d < nearestTowerDist ||
          (d === nearestTowerDist && nearestTower !== null && unit.id < nearestTower.id))
      ) {
        nearestTower = unit;
        nearestTowerDist = d;
      }
    }
    allyHeroes.sort((a, b) => a.id - b.id);
    const allyShieldAmount = selfShield * DUSKBELL_W_ALLY_SHIELD_RATIO;
    for (let i = 0; i < allyHeroes.length; i += 1) {
      const ally = allyHeroes[i]!;
      ctx.applyStatus(ally.id, {
        kind: 'shield',
        sourceId: hero.id,
        remainingTicks: durationTicks,
        magnitude: allyShieldAmount,
      });
    }
    state.lastWAllyShieldedCount = allyHeroes.length;

    if (nearestTower) {
      ctx.applyStatus(nearestTower.id, {
        kind: 'shield',
        sourceId: hero.id,
        remainingTicks: durationTicks,
        magnitude: selfShield * DUSKBELL_W_TOWER_SHIELD_RATIO,
      });
      state.lastWSharedTowerId = nearestTower.id;
    } else {
      state.lastWSharedTowerId = null;
    }

    // 220 码内敌军减速 20% 持续 2 秒（自身中心无指向 AoE：跳过兽巢外休眠巨兽与无敌单位）
    const hostiles = getLivingHostilesSorted(ctx, hero);
    for (let i = 0; i < hostiles.length; i += 1) {
      const enemy = hostiles[i]!;
      if (
        shouldSkipDormantNeutralBeast(hero, enemy, { isSelfCenteredAoe: true }) ||
        hasActiveStatus(enemy, 'invulnerable') ||
        distanceBetween(hero.pos, enemy.pos) > DUSKBELL_W_ENEMY_SLOW_RADIUS + enemy.radius
      ) {
        continue;
      }
      ctx.applyStatus(enemy.id, {
        kind: 'slow',
        sourceId: hero.id,
        remainingTicks: DUSKBELL_W_ENEMY_SLOW_TICKS,
        magnitude: DUSKBELL_W_ENEMY_SLOW_MAGNITUDE,
      });
    }

    ctx.spawnZone({
      sourceId: hero.id,
      team: hero.team,
      pos: { x: hero.pos.x, y: hero.pos.y },
      radius: DUSKBELL_W_RADIUS,
      remainingTicks: DUSKBELL_W_VFX_TICKS,
      totalTicks: DUSKBELL_W_VFX_TICKS,
      color: DUSKBELL_ACCENT_COLOR,
      isDangerToPlayer: false,
      label: '青钟护垣',
    });
    return true;
  }

  if (slot === 'E') {
    const center = clampTargetPoint(hero.pos, targetPos, DUSKBELL_E_RANGE);
    const dir = resolveAimDirection(hero, center);
    hero.facing = Math.atan2(dir.y, dir.x);
    ctx.emitEvent({
      type: 'skill_cast',
      tick: ctx.world.tick,
      heroId: hero.id,
      slot: 'E',
      pos: { x: hero.pos.x, y: hero.pos.y },
      targetPos: { x: center.x, y: center.y },
    });
    const damage =
      (skillDef.baseValues[rankIdx] ?? 0) +
      heroAp * (skillDef.apRatio ?? 0) +
      heroMaxHp * (skillDef.hpRatio ?? 0);
    const silenceTicks =
      DUSKBELL_E_SILENCE_TICKS_BY_RANK[rankIdx] ?? DUSKBELL_E_SILENCE_TICKS_BY_RANK[0]!;

    const hostiles = getLivingHostilesSorted(ctx, hero);
    let silencedCount = 0;
    for (let i = 0; i < hostiles.length; i += 1) {
      const enemy = hostiles[i]!;
      if (
        hasActiveStatus(enemy, 'invulnerable') ||
        distanceBetween(center, enemy.pos) > DUSKBELL_E_RADIUS + enemy.radius
      ) {
        continue;
      }
      // 仅对非巨兽的分裂精英/自爆体先挂沉默再结算伤害，确保斩杀时干净压制亡语；
      // 其余目标（含巨兽与无敌态）严格在 dealt > 0 后再挂沉默与拉拽，杜绝越栓绳空挂负面状态。
      const needsPreDeathSilence =
        enemy.kind !== 'beast' &&
        (enemy.eliteAffix === 'splitter' || enemy.minionArchetype === 'bomber');
      if (needsPreDeathSilence) {
        ctx.applyStatus(enemy.id, {
          kind: 'silence',
          sourceId: hero.id,
          remainingTicks: silenceTicks,
          magnitude: 1,
        });
      }
      const dealt = ctx.applyDamage({
        sourceId: hero.id,
        targetId: enemy.id,
        amount: damage,
        damageType: 'magic',
        magicPen,
        sourceKind: 'skill',
        originPos: center,
      });
      if (dealt <= 0) {
        continue;
      }
      if (!needsPreDeathSilence && isUnitLiving(enemy)) {
        ctx.applyStatus(enemy.id, {
          kind: 'silence',
          sourceId: hero.id,
          remainingTicks: silenceTicks,
          magnitude: 1,
        });
      }
      silencedCount += 1;
      if (
        isUnitLiving(enemy) &&
        enemy.kind !== 'boss' &&
        enemy.kind !== 'tower' &&
        enemy.kind !== 'beacon'
      ) {
        const toCenterX = center.x - enemy.pos.x;
        const toCenterY = center.y - enemy.pos.y;
        const distToCenter = Math.hypot(toCenterX, toCenterY);
        if (distToCenter > 8) {
          const pullDist = Math.min(DUSKBELL_E_PULL_DISTANCE, distToCenter - 6);
          displaceUnitSafe(ctx, enemy, {
            x: (toCenterX / distToCenter) * pullDist,
            y: (toCenterY / distToCenter) * pullDist,
          });
        }
      }
    }

    state.lastESilenceCount = silencedCount;
    ctx.spawnZone({
      sourceId: hero.id,
      team: hero.team,
      pos: center,
      radius: DUSKBELL_E_RADIUS,
      remainingTicks: DUSKBELL_E_VFX_TICKS,
      totalTicks: DUSKBELL_E_VFX_TICKS,
      color: DUSKBELL_SIGNATURE_COLOR,
      isDangerToPlayer: false,
      label: '定音镇魂',
    });
    return true;
  }

  // R「巨钟镇岳」
  const center = clampTargetPoint(hero.pos, targetPos, DUSKBELL_R_RANGE);
  const dir = resolveAimDirection(hero, center);
  hero.facing = Math.atan2(dir.y, dir.x);
  ctx.emitEvent({
    type: 'skill_cast',
    tick: ctx.world.tick,
    heroId: hero.id,
    slot: 'R',
    pos: { x: hero.pos.x, y: hero.pos.y },
    targetPos: { x: center.x, y: center.y },
  });
  const impactDamage =
    (skillDef.baseValues[rankIdx] ?? 0) +
    heroAp * (skillDef.apRatio ?? 0) +
    heroMaxHp * (skillDef.hpRatio ?? 0);
  const stunTicks =
    DUSKBELL_R_STUN_TICKS_BY_RANK[rankIdx] ?? DUSKBELL_R_STUN_TICKS_BY_RANK[0]!;

  const hostiles = getLivingHostilesSorted(ctx, hero);
  let stunCount = 0;
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (distanceBetween(center, enemy.pos) > DUSKBELL_R_RADIUS + enemy.radius) {
      continue;
    }
    const dealt = ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: impactDamage,
      damageType: 'magic',
      magicPen,
      sourceKind: 'skill',
      originPos: center,
    });
    if (dealt <= 0) {
      continue;
    }
    if (isUnitLiving(enemy)) {
      ctx.applyStatus(enemy.id, {
        kind: 'stun',
        sourceId: hero.id,
        remainingTicks: stunTicks,
        magnitude: 1,
      });
      ctx.applyStatus(enemy.id, {
        kind: 'slow',
        sourceId: hero.id,
        remainingTicks: DUSKBELL_R_ZONE_STATUS_TICKS,
        magnitude: DUSKBELL_R_ZONE_SLOW,
      });
      stunCount += 1;
    }
  }
  state.lastRStunCount = stunCount;

  // 落钟即刻为结界内友军英雄刷上 18% 减伤
  applySanctuaryAllyDr(ctx, hero, center, DUSKBELL_R_RADIUS);

  const pulseDamage =
    (DUSKBELL_R_PULSE_BASE[rankIdx] ?? DUSKBELL_R_PULSE_BASE[0]!) +
    heroAp * DUSKBELL_R_PULSE_AP_RATIO +
    heroMaxHp * DUSKBELL_R_PULSE_HP_RATIO;

  state.sanctuaries.push({
    center,
    radius: DUSKBELL_R_RADIUS,
    remainingTicks: DUSKBELL_R_DURATION_TICKS,
    totalTicks: DUSKBELL_R_DURATION_TICKS,
    pulseCountdown: DUSKBELL_R_PULSE_INTERVAL_TICKS,
    pulseDamage,
    burstOnExpire: rankIdx >= 1,
    expiryBurstDamage: impactDamage * DUSKBELL_R_EXPIRY_BURST_RATIO,
    expiryShieldAmount:
      DUSKBELL_R_EXPIRY_SHIELD_BASE + heroMaxHp * DUSKBELL_R_EXPIRY_SHIELD_HP_RATIO,
    magicPen,
    createdTick: ctx.world.tick,
  });

  ctx.spawnZone({
    sourceId: hero.id,
    team: hero.team,
    pos: center,
    radius: DUSKBELL_R_RADIUS,
    remainingTicks: DUSKBELL_R_DURATION_TICKS,
    totalTicks: DUSKBELL_R_DURATION_TICKS,
    color: DUSKBELL_SIGNATURE_COLOR,
    isDangerToPlayer: false,
    label: '镇垣结界',
  });
  ctx.spawnZone({
    sourceId: hero.id,
    team: hero.team,
    pos: center,
    radius: DUSKBELL_R_RADIUS,
    remainingTicks: DUSKBELL_R_VFX_TICKS,
    totalTicks: DUSKBELL_R_VFX_TICKS,
    color: DUSKBELL_ACCENT_COLOR,
    isDangerToPlayer: false,
    label: '巨钟镇岳',
  });

  return true;
}

function applySanctuaryAllyDr(
  ctx: SimContext,
  hero: UnitState,
  center: Vec2,
  radius: number,
): void {
  const allies: UnitState[] = [];
  for (let i = 0; i < ctx.world.units.length; i += 1) {
    const unit = ctx.world.units[i]!;
    if (
      !isUnitLiving(unit) ||
      unit.team !== hero.team ||
      unit.kind !== 'hero' ||
      distanceBetween(center, unit.pos) > radius
    ) {
      continue;
    }
    allies.push(unit);
  }
  allies.sort((a, b) => a.id - b.id);
  for (let i = 0; i < allies.length; i += 1) {
    upsertStatusBySourceAndMagnitude(
      ctx,
      allies[i]!,
      'damage_reduction',
      hero.id,
      DUSKBELL_R_ALLY_DR,
      DUSKBELL_R_ZONE_STATUS_TICKS,
    );
  }
}

/**
 * 暮钟每帧推进：阵亡时清零自身运行态、衰减「钟韵」与护垣计时、驱动已落地的「镇垣结界」0.5s 脉动与 12 级结束二震护盾波。
 */
export function tickDuskbell(
  ctx: SimContext,
  hero: UnitState,
  state: DuskbellRuntimeState,
): void {
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  const currentTick = ctx.world.tick;
  if (!isUnitLiving(liveHero)) {
    state.chimeStacks = 0;
    state.chimeDecayTicks = 0;
    state.chimeDecayUpdatedTick = -1;
    state.passiveHitsTowardChime = 0;
    state.passiveHitIcdTicks = 0;
    state.passiveGuardTicks = 0;
    state.passiveGuardUpdatedTick = -1;
    removeStatusById(liveHero, state.passiveShieldStatusId);
    state.passiveShieldStatusId = null;
    recomputeUnitShieldLocal(liveHero);
    state.wFortifyTicks = 0;
    state.wFortifyUpdatedTick = -1;
    state.passiveFlashTicks = 0;
    state.passiveFlashUpdatedTick = -1;
    state.lastPassiveStacksConsumed = 0;
    syncDuskbellPassiveDr(ctx, liveHero, state);
  } else {
    let passiveDrChanged = false;
    if (state.passiveHitIcdTicks > 0) {
      state.passiveHitIcdTicks -= 1;
    }
    if (state.chimeDecayTicks > 0) {
      if (state.chimeDecayUpdatedTick === currentTick) {
        state.chimeDecayUpdatedTick = -1;
      } else {
        state.chimeDecayTicks -= 1;
        if (state.chimeDecayTicks === 0) {
          state.chimeStacks = 0;
          state.chimeDecayUpdatedTick = -1;
          passiveDrChanged = true;
        }
      }
    }
    if (state.passiveGuardTicks > 0) {
      if (state.passiveGuardUpdatedTick === currentTick) {
        state.passiveGuardUpdatedTick = -1;
      } else {
        state.passiveGuardTicks -= 1;
        if (state.passiveGuardTicks === 0) {
          state.passiveGuardUpdatedTick = -1;
          passiveDrChanged = true;
        }
      }
    }
    if (passiveDrChanged) {
      syncDuskbellPassiveDr(ctx, hero, state);
    }
    if (state.wFortifyTicks > 0) {
      if (state.wFortifyUpdatedTick === currentTick) {
        state.wFortifyUpdatedTick = -1;
      } else {
        state.wFortifyTicks -= 1;
        if (state.wFortifyTicks === 0) {
          state.wFortifyUpdatedTick = -1;
        }
      }
    }
    if (state.passiveFlashTicks > 0) {
      if (state.passiveFlashUpdatedTick === currentTick) {
        state.passiveFlashUpdatedTick = -1;
      } else {
        state.passiveFlashTicks -= 1;
        if (state.passiveFlashTicks === 0) {
          state.passiveFlashUpdatedTick = -1;
          state.lastPassiveStacksConsumed = 0;
        }
      }
    }
  }
  if (state.rExpiryFlashTicks > 0) {
    state.rExpiryFlashTicks -= 1;
    if (state.rExpiryFlashTicks === 0) {
      state.lastRExpiryHitCount = 0;
    }
  }

  for (let sIdx = state.sanctuaries.length - 1; sIdx >= 0; sIdx -= 1) {
    const zone = state.sanctuaries[sIdx]!;
    if (zone.createdTick === currentTick) {
      zone.createdTick = -1;
      continue;
    }
    zone.remainingTicks -= 1;
    zone.pulseCountdown -= 1;

    if (zone.pulseCountdown <= 0) {
      zone.pulseCountdown = DUSKBELL_R_PULSE_INTERVAL_TICKS;
      applySanctuaryAllyDr(ctx, hero, zone.center, zone.radius);
      const hostiles = getLivingHostilesSorted(ctx, hero);
      for (let i = 0; i < hostiles.length; i += 1) {
        const enemy = hostiles[i]!;
        if (
          shouldSkipDormantNeutralBeast(hero, enemy, { isPassiveAura: true }) ||
          distanceBetween(zone.center, enemy.pos) > zone.radius + enemy.radius
        ) {
          continue;
        }
        const dealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: zone.pulseDamage,
          damageType: 'magic',
          magicPen: zone.magicPen,
          sourceKind: 'dot',
          originPos: zone.center,
        });
        if (dealt > 0 && isUnitLiving(enemy)) {
          upsertStatusBySourceAndMagnitude(
            ctx,
            enemy,
            'slow',
            hero.id,
            DUSKBELL_R_ZONE_SLOW,
            DUSKBELL_R_ZONE_STATUS_TICKS,
          );
        }
      }
    }

    if (zone.remainingTicks <= 0) {
      if (zone.burstOnExpire) {
        const hostiles = getLivingHostilesSorted(ctx, hero);
        let expiryHits = 0;
        for (let i = 0; i < hostiles.length; i += 1) {
          const enemy = hostiles[i]!;
          if (
            shouldSkipDormantNeutralBeast(hero, enemy, { isPassiveAura: true }) ||
            distanceBetween(zone.center, enemy.pos) > zone.radius + enemy.radius
          ) {
            continue;
          }
          const dealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: enemy.id,
            amount: zone.expiryBurstDamage,
            damageType: 'magic',
            magicPen: zone.magicPen,
            sourceKind: 'skill',
            originPos: zone.center,
          });
          if (dealt > 0) {
            expiryHits += 1;
          }
        }
        const expiryAllies: UnitState[] = [];
        for (let i = 0; i < ctx.world.units.length; i += 1) {
          const unit = ctx.world.units[i]!;
          if (
            !isUnitLiving(unit) ||
            unit.team !== hero.team ||
            unit.kind !== 'hero' ||
            distanceBetween(zone.center, unit.pos) > zone.radius
          ) {
            continue;
          }
          expiryAllies.push(unit);
        }
        expiryAllies.sort((a, b) => a.id - b.id);
        for (let i = 0; i < expiryAllies.length; i += 1) {
          ctx.applyStatus(expiryAllies[i]!.id, {
            kind: 'shield',
            sourceId: hero.id,
            remainingTicks: DUSKBELL_R_EXPIRY_SHIELD_TICKS,
            magnitude: zone.expiryShieldAmount,
          });
        }
        state.lastRExpiryHitCount = expiryHits;
        state.rExpiryFlashTicks = DUSKBELL_R_EXPIRY_FLASH_TICKS;
        ctx.spawnZone({
          sourceId: hero.id,
          team: hero.team,
          pos: zone.center,
          radius: zone.radius,
          remainingTicks: DUSKBELL_R_VFX_TICKS,
          totalTicks: DUSKBELL_R_VFX_TICKS,
          color: DUSKBELL_ACCENT_COLOR,
          isDangerToPlayer: false,
          label: '巨钟镇岳',
        });
      }
      state.sanctuaries.splice(sIdx, 1);
    }
  }
}

// ── 1:1 技能预览几何纯函数（供沙盒与主战场 1:1 对齐命中预测） ──────────
export function computeDuskbellQPreview(
  hero: UnitState,
  targetPos: Vec2 | undefined,
  units: readonly UnitState[],
): DuskbellQPreview {
  const origin = sanitizePos(hero.pos);
  const safeHero = { ...hero, pos: origin };
  const dir = resolveAimDirection(safeHero, targetPos);
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      origin,
      direction: dir,
      range: DUSKBELL_Q_RANGE,
      nearHalfWidth: DUSKBELL_Q_NEAR_HALF_WIDTH,
      farHalfWidth: DUSKBELL_Q_FAR_HALF_WIDTH,
      blockedByControl,
      hitEnemyIds: [],
      shredEnemyIds: [],
    };
  }
  const hitEnemyIds: EntityId[] = [];
  const shredEnemyIds: EntityId[] = [];
  const sorted = [...units].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sorted.length; i += 1) {
    const unit = sorted[i]!;
    if (
      !isUnitLiving(unit) ||
      unit.team === hero.team ||
      shouldSkipDormantNeutralBeast(safeHero, unit) ||
      hasActiveStatus(unit, 'invulnerable')
    ) {
      continue;
    }
    if (isUnitInDuskbellQFan(origin, dir, sanitizePos(unit.pos), safeNonNegative(unit.radius))) {
      hitEnemyIds.push(unit.id);
      if (isHighValueMrShredTarget(unit)) {
        shredEnemyIds.push(unit.id);
      }
    }
  }
  return {
    origin,
    direction: dir,
    range: DUSKBELL_Q_RANGE,
    nearHalfWidth: DUSKBELL_Q_NEAR_HALF_WIDTH,
    farHalfWidth: DUSKBELL_Q_FAR_HALF_WIDTH,
    blockedByControl,
    hitEnemyIds,
    shredEnemyIds,
  };
}

export function computeDuskbellWPreview(
  hero: UnitState,
  units: readonly UnitState[],
): DuskbellWPreview {
  const origin = sanitizePos(hero.pos);
  const safeHero = { ...hero, pos: origin };
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      center: origin,
      shieldRadius: DUSKBELL_W_RADIUS,
      enemySlowRadius: DUSKBELL_W_ENEMY_SLOW_RADIUS,
      blockedByControl,
      selfShieldAmount: 0,
      sharedAllyShieldAmount: 0,
      sharedTowerShieldAmount: 0,
      allyHeroIds: [],
      sharedTowerId: null,
      slowedEnemyIds: [],
    };
  }
  const allyHeroIds: EntityId[] = [];
  const slowedEnemyIds: EntityId[] = [];
  let sharedTowerId: EntityId | null = null;
  let nearestTowerDist = Infinity;
  const sorted = [...units].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sorted.length; i += 1) {
    const unit = sorted[i]!;
    if (!isUnitLiving(unit) || unit.id === hero.id) {
      continue;
    }
    const d = distanceBetween(origin, sanitizePos(unit.pos));
    if (unit.team === hero.team) {
      if (unit.kind === 'hero' && d <= DUSKBELL_W_RADIUS) {
        allyHeroIds.push(unit.id);
      } else if (unit.kind === 'tower' && d <= DUSKBELL_W_RADIUS && d < nearestTowerDist) {
        sharedTowerId = unit.id;
        nearestTowerDist = d;
      }
    } else if (
      !shouldSkipDormantNeutralBeast(safeHero, unit, { isSelfCenteredAoe: true }) &&
      !hasActiveStatus(unit, 'invulnerable') &&
      d <= DUSKBELL_W_ENEMY_SLOW_RADIUS + safeNonNegative(unit.radius)
    ) {
      slowedEnemyIds.push(unit.id);
    }
  }
  const level = sanitizeHeroLevel(hero.level);
  const skillDef = getHeroDefinition('duskbell').skills.W;
  const rankIdx = Math.max(
    0,
    Math.min(skillDef.maxRank - 1, getSkillRankIndex('W', level)),
  );
  const heroMaxHp = safeNonNegative(hero.maxHp);
  const rawSelfShield =
    (skillDef.baseValues[rankIdx] ?? 0) + heroMaxHp * (skillDef.hpRatio ?? 0);
  const hasEmberBlessing = heroHasItemPassive(hero, 'ember_blessing');
  const heroEmberMult = hasEmberBlessing ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS : 1;
  const towerEmberMult = hasEmberBlessing ? 1 + EMBER_BLESSING_TOWER_SHIELD_BONUS : 1;
  const selfShieldAmount = rawSelfShield * heroEmberMult;
  const sharedAllyShieldAmount =
    allyHeroIds.length > 0
      ? rawSelfShield * DUSKBELL_W_ALLY_SHIELD_RATIO * heroEmberMult
      : 0;
  const sharedTowerShieldAmount =
    sharedTowerId !== null
      ? rawSelfShield * DUSKBELL_W_TOWER_SHIELD_RATIO * towerEmberMult
      : 0;

  return {
    center: origin,
    shieldRadius: DUSKBELL_W_RADIUS,
    enemySlowRadius: DUSKBELL_W_ENEMY_SLOW_RADIUS,
    blockedByControl,
    selfShieldAmount,
    sharedAllyShieldAmount,
    sharedTowerShieldAmount,
    allyHeroIds,
    sharedTowerId,
    slowedEnemyIds,
  };
}

export function computeDuskbellEPreview(
  hero: UnitState,
  targetPos: Vec2 | undefined,
  units: readonly UnitState[],
): DuskbellEPreview {
  const origin = sanitizePos(hero.pos);
  const safeHero = { ...hero, pos: origin };
  const center = clampTargetPoint(origin, targetPos, DUSKBELL_E_RANGE);
  const level = sanitizeHeroLevel(hero.level);
  const unlocked = getSkillRankIndex('E', level) >= 0;
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      center,
      radius: DUSKBELL_E_RADIUS,
      range: DUSKBELL_E_RANGE,
      unlocked,
      blockedByControl,
      hitEnemyIds: [],
      priorityInterruptTargetIds: [],
    };
  }
  const hitEnemyIds: EntityId[] = [];
  const priorityInterruptTargetIds: EntityId[] = [];
  const sorted = [...units].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sorted.length; i += 1) {
    const unit = sorted[i]!;
    if (
      !isUnitLiving(unit) ||
      unit.team === hero.team ||
      shouldSkipDormantNeutralBeast(safeHero, unit) ||
      hasActiveStatus(unit, 'invulnerable')
    ) {
      continue;
    }
    if (distanceBetween(center, sanitizePos(unit.pos)) <= DUSKBELL_E_RADIUS + safeNonNegative(unit.radius)) {
      hitEnemyIds.push(unit.id);
      if (
        unit.kind !== 'beast' &&
        (unit.minionArchetype === 'bomber' ||
          unit.minionArchetype === 'healer' ||
          unit.eliteAffix === 'splitter')
      ) {
        priorityInterruptTargetIds.push(unit.id);
      }
    }
  }
  return {
    center,
    radius: DUSKBELL_E_RADIUS,
    range: DUSKBELL_E_RANGE,
    unlocked,
    blockedByControl,
    hitEnemyIds,
    priorityInterruptTargetIds,
  };
}

export function computeDuskbellRPreview(
  hero: UnitState,
  targetPos: Vec2 | undefined,
  units: readonly UnitState[],
): DuskbellRPreview {
  const origin = sanitizePos(hero.pos);
  const safeHero = { ...hero, pos: origin };
  const center = clampTargetPoint(origin, targetPos, DUSKBELL_R_RANGE);
  const level = sanitizeHeroLevel(hero.level);
  const rawRankIdx = getSkillRankIndex('R', level);
  const unlocked = rawRankIdx >= 0;
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      center,
      radius: DUSKBELL_R_RADIUS,
      range: DUSKBELL_R_RANGE,
      unlocked,
      blockedByControl,
      burstsOnExpire: false,
      pulseTotalDamage: 0,
      expiryBurstDamage: 0,
      expiryAllyShieldAmount: 0,
      stunnedEnemyIds: [],
      protectedAllyIds: [],
    };
  }
  const stunnedEnemyIds: EntityId[] = [];
  const protectedAllyIds: EntityId[] = [];
  const sorted = [...units].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sorted.length; i += 1) {
    const unit = sorted[i]!;
    if (!isUnitLiving(unit)) {
      continue;
    }
    const d = distanceBetween(center, sanitizePos(unit.pos));
    if (unit.team === hero.team) {
      if (unit.kind === 'hero' && d <= DUSKBELL_R_RADIUS) {
        protectedAllyIds.push(unit.id);
      }
    } else if (
      !shouldSkipDormantNeutralBeast(safeHero, unit) &&
      !hasActiveStatus(unit, 'invulnerable') &&
      d <= DUSKBELL_R_RADIUS + safeNonNegative(unit.radius)
    ) {
      stunnedEnemyIds.push(unit.id);
    }
  }

  let burstsOnExpire = false;
  let pulseTotalDamage = 0;
  let expiryBurstDamage = 0;
  let expiryAllyShieldAmount = 0;
  if (unlocked) {
    const skillDef = getHeroDefinition('duskbell').skills.R;
    const rankIdx = Math.max(0, Math.min(skillDef.maxRank - 1, rawRankIdx));
    const heroMaxHp = safeNonNegative(hero.maxHp);
    const heroAp = safeNonNegative(hero.abilityPower);
    const pulseCount = Math.floor(DUSKBELL_R_DURATION_TICKS / DUSKBELL_R_PULSE_INTERVAL_TICKS);
    const pulseDamage =
      (DUSKBELL_R_PULSE_BASE[rankIdx] ?? DUSKBELL_R_PULSE_BASE[0]!) +
      heroAp * DUSKBELL_R_PULSE_AP_RATIO +
      heroMaxHp * DUSKBELL_R_PULSE_HP_RATIO;
    pulseTotalDamage = pulseDamage * pulseCount;
    burstsOnExpire = rankIdx >= 1;
    if (burstsOnExpire) {
      const impactDamage =
        (skillDef.baseValues[rankIdx] ?? 0) +
        heroAp * (skillDef.apRatio ?? 0) +
        heroMaxHp * (skillDef.hpRatio ?? 0);
      expiryBurstDamage = impactDamage * DUSKBELL_R_EXPIRY_BURST_RATIO;
      if (protectedAllyIds.length > 0) {
        const heroEmberMult = heroHasItemPassive(hero, 'ember_blessing')
          ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
          : 1;
        expiryAllyShieldAmount =
          (DUSKBELL_R_EXPIRY_SHIELD_BASE + heroMaxHp * DUSKBELL_R_EXPIRY_SHIELD_HP_RATIO) *
          heroEmberMult;
      }
    }
  }

  return {
    center,
    radius: DUSKBELL_R_RADIUS,
    range: DUSKBELL_R_RANGE,
    unlocked,
    blockedByControl,
    burstsOnExpire,
    pulseTotalDamage,
    expiryBurstDamage,
    expiryAllyShieldAmount,
    stunnedEnemyIds,
    protectedAllyIds,
  };
}
