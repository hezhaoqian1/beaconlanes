import { getHeroDefinition, getSkillRankIndex } from '../../data/heroes';
import {
  SIM_TICK_RATE,
  type EntityId,
  type SimContext,
  type SkillSlot,
  type StatusEffectKind,
  type UnitState,
  type Vec2,
} from '../contracts';
import {
  MAX_MAGIC_PEN,
  computeEffectiveCooldown,
  type ComputeHeroStatsOptions,
} from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { isCanonicalHeroId, sanitizeHeroLevel, syncHeroUnitStats } from './leveling';

// ── 经纬司阵·织路师主题色（苍玉青瓷 / 玉辉高亮，色环 84°，与暗紫敌兵及现有 7 英雄零撞色） ──
export const WAYWEAVER_SIGNATURE_COLOR = 0xa3e635;
export const WAYWEAVER_ACCENT_COLOR = 0xecfccb;

// ── 被动「经纬余脉」常量 ────────────────────────────────────────────
export const WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE = 4;
export const WAYWEAVER_PASSIVE_BONUS_RANGE = 35;
export const WAYWEAVER_PASSIVE_BASE = 22;
export const WAYWEAVER_PASSIVE_LEVEL_DAMAGE = 4;
export const WAYWEAVER_PASSIVE_AP_RATIO = 0.25;
export const WAYWEAVER_PASSIVE_SPLASH_RADIUS = 120;
export const WAYWEAVER_PASSIVE_SLOW_MAGNITUDE = 0.2;
export const WAYWEAVER_PASSIVE_SLOW_TICKS = 2 * SIM_TICK_RATE; // 2.0s = 120 ticks
export const WAYWEAVER_PASSIVE_SHRED_RATIO = 0.1;
export const WAYWEAVER_PASSIVE_SHRED_MIN_FLAT = 6;
export const WAYWEAVER_PASSIVE_SHRED_TICKS = Math.round(3.5 * SIM_TICK_RATE); // 3.5s = 210 ticks
export const WAYWEAVER_PASSIVE_MANA_REFUND = 12;
export const WAYWEAVER_PASSIVE_SHUTTLE_DECAY_TICKS = 7 * SIM_TICK_RATE; // 7.0s = 420 ticks
export const WAYWEAVER_PASSIVE_VFX_TICKS = 20;
export const WAYWEAVER_PASSIVE_FLASH_TICKS = Math.round(1.8 * SIM_TICK_RATE);

// ── Q「经纬缚阵」常量 ───────────────────────────────────────────────
export const WAYWEAVER_Q_RANGE = 400;
export const WAYWEAVER_Q_RADIUS = 135;
export const WAYWEAVER_Q_DELAY_TICKS = Math.round(0.35 * SIM_TICK_RATE); // 0.35s = 21 ticks
export const WAYWEAVER_Q_ROOT_TICKS_BY_RANK: readonly number[] = Object.freeze([
  Math.round(1.1 * SIM_TICK_RATE),
  Math.round(1.35 * SIM_TICK_RATE),
  Math.round(1.6 * SIM_TICK_RATE),
]);
export const WAYWEAVER_Q_RALLY_MIN_ENEMIES = 2;
export const WAYWEAVER_Q_RALLY_RADIUS = 180;
export const WAYWEAVER_Q_RALLY_AS = 0.18;
export const WAYWEAVER_Q_RALLY_HASTE = 0.15;
export const WAYWEAVER_Q_RALLY_TICKS = 3 * SIM_TICK_RATE; // 3.0s = 180 ticks
export const WAYWEAVER_Q_VFX_TICKS = 22;

// ── F〔槽位 W〕「巡路策旗」常量 ──────────────────────────────────────
export const WAYWEAVER_W_RANGE = 420;
export const WAYWEAVER_W_RADIUS = 185;
export const WAYWEAVER_W_DURATION_TICKS = 5 * SIM_TICK_RATE; // 5.0s = 300 ticks
export const WAYWEAVER_W_TOTAL_PULSES = 5; // t=0,1,2,3,4s 共 5 跳
export const WAYWEAVER_W_AURA_INTERVAL_TICKS = 30; // 0.5s
export const WAYWEAVER_W_PULSE_INTERVAL_TICKS = SIM_TICK_RATE; // 1.0s
export const WAYWEAVER_W_AURA_REFRESH_TICKS = 38;
export const WAYWEAVER_W_ALLY_AS_BY_RANK: readonly number[] = Object.freeze([0.2, 0.24, 0.28]);
export const WAYWEAVER_W_ALLY_HASTE = 0.18;
export const WAYWEAVER_W_TOWER_AS = 0.15;
export const WAYWEAVER_W_ENEMY_SLOW = 0.2;
export const WAYWEAVER_W_ENEMY_SLOW_TICKS = Math.round(1.2 * SIM_TICK_RATE); // 72 ticks
export const WAYWEAVER_W_HEAVY_ARMOR_SHRED_RATIO = 0.12;
export const WAYWEAVER_W_HEAVY_ARMOR_SHRED_MIN_FLAT = 8;
export const WAYWEAVER_W_HEAVY_ARMOR_SHRED_TICKS = 2 * SIM_TICK_RATE; // 120 ticks
export const WAYWEAVER_W_VFX_RING_TICKS = 62;

// ── E「折纬牵引」常量 ───────────────────────────────────────────────
export const WAYWEAVER_E_RANGE = 460;
export const WAYWEAVER_E_HALF_WIDTH = 65; // width 130 / 2
export const WAYWEAVER_E_SLOW_MAGNITUDE = 0.3;
export const WAYWEAVER_E_SLOW_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 150 ticks
export const WAYWEAVER_E_PULL_MAX_DISTANCE = 65;
export const WAYWEAVER_E_SELF_HASTE = 0.28;
export const WAYWEAVER_E_SELF_HASTE_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 150 ticks
export const WAYWEAVER_E_VFX_TICKS = 24;

// ── R「天枢驰援阵」常量 ──────────────────────────────────────────────
export const WAYWEAVER_R_RANGE = 920;
export const WAYWEAVER_R_RADIUS = 240;
export const WAYWEAVER_R_DURATION_TICKS = Math.round(4.5 * SIM_TICK_RATE); // 4.5s = 270 ticks
export const WAYWEAVER_R_ROOT_TICKS_BY_RANK: readonly number[] = Object.freeze([
  Math.round(1.5 * SIM_TICK_RATE),
  Math.round(2.0 * SIM_TICK_RATE),
]);
export const WAYWEAVER_R_SHRED_RATIO_BY_RANK: readonly number[] = Object.freeze([0.18, 0.25]);
export const WAYWEAVER_R_SHRED_MIN_FLAT_BY_RANK: readonly number[] = Object.freeze([10, 14]);
export const WAYWEAVER_R_SHRED_TICKS = Math.round(4.5 * SIM_TICK_RATE); // 270 ticks
export const WAYWEAVER_R_AURA_INTERVAL_TICKS = 30; // 0.5s
export const WAYWEAVER_R_PULSE_INTERVAL_TICKS = SIM_TICK_RATE; // 1.0s
export const WAYWEAVER_R_AURA_REFRESH_TICKS = 38;
export const WAYWEAVER_R_PULSE_BASE_BY_RANK: readonly number[] = Object.freeze([28, 44]);
export const WAYWEAVER_R_PULSE_AP_RATIO = 0.14;
export const WAYWEAVER_R_ALLY_AS_BY_RANK: readonly number[] = Object.freeze([0.25, 0.32]);
export const WAYWEAVER_R_ALLY_HASTE = 0.22;
export const WAYWEAVER_R_ENEMY_SLOW = 0.3;
export const WAYWEAVER_R_LV12_EXPIRY_RATIO = 0.5;
export const WAYWEAVER_R_LV12_EXPIRY_ROOT_TICKS = Math.round(0.8 * SIM_TICK_RATE); // 48 ticks
export const WAYWEAVER_R_LV12_ALLY_EXTEND_TICKS = 2 * SIM_TICK_RATE; // 120 ticks
export const WAYWEAVER_R_VFX_TICKS = 24;
export const WAYWEAVER_R_EXPIRY_FLASH_TICKS = Math.round(2.5 * SIM_TICK_RATE);

const MAP_CLAMP_MARGIN = 16;

interface PendingWayweaverQ {
  center: Vec2;
  radius: number;
  remainingTicks: number;
  damage: number;
  rootTicks: number;
  magicPen: number;
  createdTick: number;
}

interface ActiveWayweaverBanner {
  center: Vec2;
  radius: number;
  remainingTicks: number;
  totalTicks: number;
  auraCountdown: number;
  pulseCountdown: number;
  pulsesLeft: number;
  pulseDamage: number;
  allyAsBonus: number;
  magicPen: number;
  createdTick: number;
}

interface ActiveWayweaverArray {
  center: Vec2;
  radius: number;
  remainingTicks: number;
  totalTicks: number;
  auraCountdown: number;
  pulseCountdown: number;
  pulseDamage: number;
  allyAsBonus: number;
  burstOnExpire: boolean;
  expiryBurstDamage: number;
  magicPen: number;
  createdTick: number;
}

interface PendingWayweaverStatusFallback {
  readonly targetId: EntityId;
  readonly kind: StatusEffectKind;
  readonly isTrackedBuff: boolean;
  magnitude: number;
  expireTick: number;
}

export interface WayweaverRuntimeState {
  attacksTowardShuttle: number;
  shuttleReady: boolean;
  shuttleDecayTicks: number;
  shuttleDecayUpdatedTick: number;
  passiveFlashTicks: number;
  passiveFlashUpdatedTick: number;
  lastPassiveShredApplied: boolean;
  lastQRootedCount: number;
  lastQRallyTriggered: boolean;
  lastEPulledCount: number;
  lastRRootedCount: number;
  rExpiryFlashTicks: number;
  lastRExpiryHitCount: number;
  pendingQs: PendingWayweaverQ[];
  activeBanner: ActiveWayweaverBanner | null;
  activeArrays: ActiveWayweaverArray[];
  /** 独立按状态 ID 追踪织路师自身施加的攻速/移速状态，绝不触碰 beacon_horn (rally_aura) 等装备光环 ID */
  asBuffStatusByTarget: Map<EntityId, string>;
  hasteStatusByTarget: Map<EntityId, string>;
  /** 较弱但更长时的同源增益/减益非支配帕累托回落队列（按幅值降序、过期时刻严格升序，绝不跨档串延时长） */
  pendingFallbacks: Map<string, PendingWayweaverStatusFallback[]>;
}

export interface WayweaverHudSnapshot {
  readonly attacksTowardShuttle: number;
  readonly attacksPerShuttle: number;
  readonly shuttleReady: boolean;
  readonly shuttleDecayRemainingSeconds: number;
  readonly passiveFlashRemainingSeconds: number;
  readonly lastPassiveShredApplied: boolean;
  readonly pendingQCount: number;
  readonly lastQRootedCount: number;
  readonly lastQRallyTriggered: boolean;
  readonly bannerActive: boolean;
  readonly bannerRemainingSeconds: number;
  readonly bannerTotalDurationSeconds: number;
  readonly bannerPos: Vec2 | null;
  readonly lastEPulledCount: number;
  readonly activeArrays: number;
  readonly arrayRemainingSeconds: number;
  readonly arrayTotalDurationSeconds: number;
  readonly arrayBurstsOnExpire: boolean;
  readonly lastRRootedCount: number;
  readonly rExpiryFlashRemainingSeconds: number;
  readonly lastRExpiryHitCount: number;
}

export interface WayweaverBasicAttackOutcome {
  readonly triggeredShuttle: boolean;
  readonly slowedEnemyIds: readonly EntityId[];
  readonly appliedDualShred: boolean;
  readonly manaRefunded: number;
  readonly bonusDamageDealt: number;
}

export interface WayweaverQPreview {
  readonly center: Vec2;
  readonly radius: number;
  readonly rallyRadius: number;
  readonly blockedByControl: boolean;
  readonly hitEnemyIds: readonly EntityId[];
  readonly willTriggerRally: boolean;
  readonly rallyShortfall: number;
  readonly rallyAllyIds: readonly EntityId[];
}

export interface WayweaverWPreview {
  readonly center: Vec2;
  readonly radius: number;
  readonly blockedByControl: boolean;
  readonly allyUnitIds: readonly EntityId[];
  readonly allyTowerIds: readonly EntityId[];
  readonly hitEnemyIds: readonly EntityId[];
  readonly armorShredEnemyIds: readonly EntityId[];
}

export interface WayweaverEPullPreview {
  readonly targetId: EntityId;
  readonly fromPos: Vec2;
  readonly toPos: Vec2;
}

export interface WayweaverEPreview {
  readonly start: Vec2;
  readonly end: Vec2;
  readonly direction: Vec2;
  readonly range: number;
  readonly halfWidth: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly hitEnemyIds: readonly EntityId[];
  readonly pullableEnemyIds: readonly EntityId[];
  readonly pullPreviews: readonly WayweaverEPullPreview[];
}

export interface WayweaverRPreview {
  readonly center: Vec2;
  readonly radius: number;
  readonly range: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly hitEnemyIds: readonly EntityId[];
  readonly allyUnitIds: readonly EntityId[];
  readonly allyTowerIds: readonly EntityId[];
  readonly burstsOnExpire: boolean;
  readonly pulseTotalDamage: number;
  readonly expiryBurstDamage: number;
}

export function createWayweaverRuntimeState(): WayweaverRuntimeState {
  return {
    attacksTowardShuttle: 0,
    shuttleReady: false,
    shuttleDecayTicks: 0,
    shuttleDecayUpdatedTick: -1,
    passiveFlashTicks: 0,
    passiveFlashUpdatedTick: -1,
    lastPassiveShredApplied: false,
    lastQRootedCount: 0,
    lastQRallyTriggered: false,
    lastEPulledCount: 0,
    lastRRootedCount: 0,
    rExpiryFlashTicks: 0,
    lastRExpiryHitCount: 0,
    pendingQs: [],
    activeBanner: null,
    activeArrays: [],
    asBuffStatusByTarget: new Map<EntityId, string>(),
    hasteStatusByTarget: new Map<EntityId, string>(),
    pendingFallbacks: new Map<string, PendingWayweaverStatusFallback[]>(),
  };
}

/**
 * 统一判定下一次普攻是否为「织星梭」（施法激活或已累计 3 次普攻、下 1 下即第 4 攻）。
 * 由射程动态同步、普攻触发与 HUD 快照唯一共享。
 */
export function isWayweaverShuttleNext(state: WayweaverRuntimeState | undefined): boolean {
  if (!state) return false;
  return state.shuttleReady || state.attacksTowardShuttle >= WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE - 1;
}

export function getWayweaverStatOptions(
  state: WayweaverRuntimeState | undefined,
): ComputeHeroStatsOptions {
  if (!isWayweaverShuttleNext(state)) {
    return {};
  }
  return {
    bonusAttackRange: WAYWEAVER_PASSIVE_BONUS_RANGE,
  };
}

function syncWayweaverDynamicStats(
  hero: UnitState,
  state: WayweaverRuntimeState,
  reactiveOpts?: ComputeHeroStatsOptions,
): void {
  if (!isCanonicalHeroId(hero.heroId)) {
    return;
  }
  syncHeroUnitStats(hero, {
    ...(reactiveOpts ?? {}),
    ...getWayweaverStatOptions(state),
  });
}

export function snapshotWayweaverRuntime(
  state: WayweaverRuntimeState | undefined,
  heroAlive = true,
): WayweaverHudSnapshot {
  if (!state) {
    return {
      attacksTowardShuttle: 0,
      attacksPerShuttle: WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE,
      shuttleReady: false,
      shuttleDecayRemainingSeconds: 0,
      passiveFlashRemainingSeconds: 0,
      lastPassiveShredApplied: false,
      pendingQCount: 0,
      lastQRootedCount: 0,
      lastQRallyTriggered: false,
      bannerActive: false,
      bannerRemainingSeconds: 0,
      bannerTotalDurationSeconds: WAYWEAVER_W_DURATION_TICKS / SIM_TICK_RATE,
      bannerPos: null,
      lastEPulledCount: 0,
      activeArrays: 0,
      arrayRemainingSeconds: 0,
      arrayTotalDurationSeconds: WAYWEAVER_R_DURATION_TICKS / SIM_TICK_RATE,
      arrayBurstsOnExpire: false,
      lastRRootedCount: 0,
      rExpiryFlashRemainingSeconds: 0,
      lastRExpiryHitCount: 0,
    };
  }
  let maxArrayTicks = 0;
  let maxArrayTotal = WAYWEAVER_R_DURATION_TICKS;
  let anyArrayBursts = false;
  for (let i = 0; i < state.activeArrays.length; i += 1) {
    const arr = state.activeArrays[i]!;
    if (arr.remainingTicks > maxArrayTicks) {
      maxArrayTicks = arr.remainingTicks;
      maxArrayTotal = arr.totalTicks;
    }
    if (arr.burstOnExpire) {
      anyArrayBursts = true;
    }
  }

  const banner = state.activeBanner;
  const shuttleNext = heroAlive && isWayweaverShuttleNext(state);
  return {
    attacksTowardShuttle: heroAlive ? state.attacksTowardShuttle : 0,
    attacksPerShuttle: WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE,
    shuttleReady: shuttleNext,
    shuttleDecayRemainingSeconds:
      heroAlive && state.shuttleReady ? state.shuttleDecayTicks / SIM_TICK_RATE : 0,
    passiveFlashRemainingSeconds: heroAlive ? state.passiveFlashTicks / SIM_TICK_RATE : 0,
    lastPassiveShredApplied: heroAlive ? state.lastPassiveShredApplied : false,
    pendingQCount: state.pendingQs.length,
    lastQRootedCount: state.lastQRootedCount,
    lastQRallyTriggered: state.lastQRallyTriggered,
    bannerActive: banner !== null && banner.remainingTicks > 0,
    bannerRemainingSeconds:
      banner && banner.remainingTicks > 0 ? banner.remainingTicks / SIM_TICK_RATE : 0,
    bannerTotalDurationSeconds:
      (banner?.totalTicks ?? WAYWEAVER_W_DURATION_TICKS) / SIM_TICK_RATE,
    bannerPos: banner && banner.remainingTicks > 0 ? { x: banner.center.x, y: banner.center.y } : null,
    lastEPulledCount: state.lastEPulledCount,
    activeArrays: state.activeArrays.length,
    arrayRemainingSeconds: maxArrayTicks / SIM_TICK_RATE,
    arrayTotalDurationSeconds: maxArrayTotal / SIM_TICK_RATE,
    arrayBurstsOnExpire: anyArrayBursts,
    lastRRootedCount: state.lastRRootedCount,
    rExpiryFlashRemainingSeconds: state.rExpiryFlashTicks / SIM_TICK_RATE,
    lastRExpiryHitCount: state.lastRExpiryHitCount,
  };
}

function safeNonNegative(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isUnitLiving(unit: UnitState | undefined): unit is UnitState {
  return Boolean(unit && unit.alive && unit.hp > 0);
}

function hasActiveStatus(unit: UnitState, kind: StatusEffectKind): boolean {
  return unit.statuses.some((s) => s.kind === kind && s.remainingTicks > 0);
}

function isSkillBlockedByCrowdControl(hero: UnitState): boolean {
  return hasActiveStatus(hero, 'stun') || hasActiveStatus(hero, 'silence');
}

function hasControlOrSlowStatus(unit: UnitState): boolean {
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const s = unit.statuses[i]!;
    if (s.remainingTicks <= 0) continue;
    if (
      s.kind === 'root' ||
      s.kind === 'stun' ||
      s.kind === 'slow' ||
      s.kind === 'silence' ||
      s.kind === 'taunt'
    ) {
      return true;
    }
  }
  return false;
}

function isHeavyOrAerialArmorShredTarget(unit: UnitState): boolean {
  return (
    unit.flying ||
    unit.minionArchetype === 'flying' ||
    unit.minionArchetype === 'siege' ||
    unit.minionArchetype === 'shield'
  );
}

function isPullableEnemy(unit: UnitState): boolean {
  return (
    unit.kind !== 'boss' &&
    unit.kind !== 'beast' &&
    unit.kind !== 'tower' &&
    unit.kind !== 'beacon'
  );
}

function distanceBetween(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function clampToMap(pos: Vec2, mapWidth: number, mapHeight: number, margin = MAP_CLAMP_MARGIN): Vec2 {
  const safeW = Number.isFinite(mapWidth) && mapWidth > margin * 2 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > margin * 2 ? mapHeight : 1800;
  return {
    x: clampValue(pos.x, margin, safeW - margin),
    y: clampValue(pos.y, margin, safeH - margin),
  };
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

function resolveTargetPointInRange(
  hero: UnitState,
  targetPos: Vec2 | undefined,
  maxRange: number,
  fallbackForward: number,
  mapWidth: number,
  mapHeight: number,
): Vec2 {
  if (targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)) {
    const dx = targetPos.x - hero.pos.x;
    const dy = targetPos.y - hero.pos.y;
    const dist = Math.hypot(dx, dy);
    const raw =
      dist <= maxRange || dist <= 1e-4
        ? { x: targetPos.x, y: targetPos.y }
        : {
            x: hero.pos.x + (dx / dist) * maxRange,
            y: hero.pos.y + (dy / dist) * maxRange,
          };
    return clampToMap(raw, mapWidth, mapHeight);
  }
  const dir = resolveAimDirection(hero, undefined);
  return clampToMap(
    {
      x: hero.pos.x + dir.x * fallbackForward,
      y: hero.pos.y + dir.y * fallbackForward,
    },
    mapWidth,
    mapHeight,
  );
}

function fallbackKey(targetId: EntityId, kind: StatusEffectKind): string {
  return `${targetId}:${kind}`;
}

function queueStatusFallback(
  state: WayweaverRuntimeState,
  targetId: EntityId,
  kind: StatusEffectKind,
  magnitude: number,
  expireTick: number,
  isTrackedBuff: boolean,
  nowTick: number,
): void {
  if (
    !Number.isFinite(magnitude) ||
    magnitude <= 0 ||
    !Number.isFinite(expireTick) ||
    expireTick <= nowTick
  ) {
    return;
  }
  const key = fallbackKey(targetId, kind);
  const existingList = state.pendingFallbacks.get(key);
  const nextList: PendingWayweaverStatusFallback[] = [];
  if (existingList) {
    for (let i = 0; i < existingList.length; i += 1) {
      const e = existingList[i]!;
      if (e.expireTick <= nowTick) {
        continue;
      }
      // 已有条目在幅值与过期时刻均不弱于新条目 -> 新条目完全被支配，无需入队
      if (e.magnitude >= magnitude - 1e-6 && e.expireTick >= expireTick) {
        return;
      }
      // 移除被新条目完全支配的旧条目（幅值更弱且过期不晚于新条目）
      if (magnitude >= e.magnitude - 1e-6 && expireTick >= e.expireTick) {
        continue;
      }
      nextList.push(e);
    }
  }
  nextList.push({
    targetId,
    kind,
    isTrackedBuff,
    magnitude,
    expireTick,
  });
  nextList.sort((a, b) => b.magnitude - a.magnitude || b.expireTick - a.expireTick);
  state.pendingFallbacks.set(key, nextList);
}

function pruneDominatedFallback(
  state: WayweaverRuntimeState,
  targetId: EntityId,
  kind: StatusEffectKind,
  magnitude: number,
  expireTick: number,
): void {
  const key = fallbackKey(targetId, kind);
  const list = state.pendingFallbacks.get(key);
  if (!list) {
    return;
  }
  let write = 0;
  for (let i = 0; i < list.length; i += 1) {
    const fb = list[i]!;
    if (magnitude >= fb.magnitude - 1e-6 && expireTick >= fb.expireTick) {
      continue;
    }
    list[write] = fb;
    write += 1;
  }
  list.length = write;
  if (list.length === 0) {
    state.pendingFallbacks.delete(key);
  }
}

export function flushWayweaverPendingFallbacks(
  ctx: SimContext,
  heroId: EntityId,
  state: WayweaverRuntimeState,
): void {
  promotePendingFallbacks(ctx, heroId, state, ctx.world.tick);
}

function promotePendingFallbacks(
  ctx: SimContext,
  heroId: EntityId,
  state: WayweaverRuntimeState,
  nowTick: number,
): void {
  if (state.pendingFallbacks.size === 0) {
    return;
  }
  const entries = Array.from(state.pendingFallbacks.entries());
  for (let i = 0; i < entries.length; i += 1) {
    const [key, list] = entries[i]!;
    // 先清理已过期条目
    let write = 0;
    for (let j = 0; j < list.length; j += 1) {
      const fb = list[j]!;
      if (fb.expireTick > nowTick) {
        list[write] = fb;
        write += 1;
      }
    }
    list.length = write;
    if (list.length === 0) {
      state.pendingFallbacks.delete(key);
      continue;
    }

    const head = list[0]!;
    const liveTarget = ctx.getUnit(head.targetId);
    if (!liveTarget || !isUnitLiving(liveTarget)) {
      state.pendingFallbacks.delete(key);
      continue;
    }
    if (head.isTrackedBuff) {
      const kind = head.kind as 'attack_speed_buff' | 'haste';
      const trackedMap =
        kind === 'attack_speed_buff' ? state.asBuffStatusByTarget : state.hasteStatusByTarget;
      const trackedId = trackedMap.get(head.targetId);
      const stillActive =
        trackedId !== undefined &&
        liveTarget.statuses.some(
          (s) => s.id === trackedId && s.kind === kind && s.remainingTicks > 0,
        );
      if (!stillActive) {
        const promoted = list.shift()!;
        if (list.length === 0) {
          state.pendingFallbacks.delete(key);
        }
        const rem = promoted.expireTick - nowTick;
        if (rem > 0) {
          upsertTrackedHeroBuff(
            ctx,
            trackedMap,
            liveTarget,
            kind,
            heroId,
            promoted.magnitude,
            rem,
            state,
          );
        }
      }
    } else {
      const existing = liveTarget.statuses.find(
        (s) => s.kind === head.kind && s.sourceId === heroId && s.remainingTicks > 0,
      );
      const prevMag = existing ? safeNonNegative(existing.magnitude) : 0;
      const prevRem = existing ? safeNonNegative(existing.remainingTicks) : 0;
      if (existing && prevMag >= head.magnitude - 1e-6) {
        pruneDominatedFallback(state, head.targetId, head.kind, prevMag, nowTick + prevRem);
      } else {
        if (hasActiveStatus(liveTarget, 'invulnerable')) {
          // 目标处于无敌态：不施加敌对减益，待无敌结束若仍在有效期内再接管
          continue;
        }
        const promoted = list.shift()!;
        if (list.length === 0) {
          state.pendingFallbacks.delete(key);
        }
        const rem = promoted.expireTick - nowTick;
        if (rem > 0) {
          if (existing) {
            existing.magnitude = promoted.magnitude;
            if (rem < prevRem) {
              existing.remainingTicks = rem;
              pruneDominatedFallback(
                state,
                head.targetId,
                head.kind,
                promoted.magnitude,
                nowTick + rem,
              );
              if (prevMag > 0) {
                queueStatusFallback(
                  state,
                  head.targetId,
                  head.kind,
                  prevMag,
                  nowTick + prevRem,
                  false,
                  nowTick,
                );
              }
            } else {
              existing.remainingTicks = Math.max(prevRem, rem);
              pruneDominatedFallback(
                state,
                head.targetId,
                head.kind,
                promoted.magnitude,
                nowTick + existing.remainingTicks,
              );
            }
          } else {
            const prevLen = liveTarget.statuses.length;
            ctx.applyStatus(liveTarget.id, {
              kind: promoted.kind,
              sourceId: heroId,
              remainingTicks: rem,
              magnitude: promoted.magnitude,
            });
            // expireTick 已在入队时折算过韧性，此处回写精准残余帧避免对 slow 二次乘算韧性
            if (promoted.kind === 'slow') {
              for (let k = liveTarget.statuses.length - 1; k >= prevLen; k -= 1) {
                const added = liveTarget.statuses[k];
                if (added && added.kind === 'slow' && added.sourceId === heroId) {
                  added.remainingTicks = rem;
                  break;
                }
              }
            }
          }
        }
      }
    }
  }
}

/**
 * 同源状态刷新（按 kind + sourceId 去重，用于护甲/魔抗削弱与减速；与 void_prism adoptSameSource:true 自然融合）：
 * - 仅当入参幅值 >= 已有同源状态幅值时才更新幅值并延长剩余时长；
 * - 严防较弱的周期光环/被动（如 W 12% 破甲、被动 10% 双抗削弱）无限续期更强的同源大招（R 25% 双抗削弱）；
 * - 若较弱状态持续更久，则记入 pendingFallbacks 待强状态到期当帧无缝接管剩余时长，既不双叠也不吞掉；
 * - 刷新 `slow` 时按目标韧性（tenacity，上限 0.75）折算持续时间，与 SimWorld.applyStatus 口径一致。
 */
function upsertStatusBySourceMax(
  ctx: SimContext,
  target: UnitState,
  kind: StatusEffectKind,
  sourceId: EntityId,
  magnitude: number,
  remainingTicks: number,
  state?: WayweaverRuntimeState,
): void {
  if (
    !isUnitLiving(target) ||
    !Number.isFinite(remainingTicks) ||
    remainingTicks <= 0 ||
    !Number.isFinite(magnitude) ||
    magnitude <= 0
  ) {
    return;
  }
  const nowTick = ctx.world.tick;
  const effectiveTicks =
    kind === 'slow'
      ? Math.max(
          1,
          Math.round(
            remainingTicks *
              (1 - clampValue(safeNonNegative(target.tenacity, 0), 0, 0.75)),
          ),
        )
      : Math.max(1, Math.round(remainingTicks));
  const existing = target.statuses.find(
    (s) => s.kind === kind && s.sourceId === sourceId && s.remainingTicks > 0,
  );
  if (existing) {
    const prevMag = safeNonNegative(existing.magnitude);
    const prevRem = safeNonNegative(existing.remainingTicks);
    if (magnitude > prevMag + 1e-6 && effectiveTicks < prevRem) {
      existing.magnitude = magnitude;
      existing.remainingTicks = effectiveTicks;
      if (state) {
        pruneDominatedFallback(state, target.id, kind, magnitude, nowTick + effectiveTicks);
        if (prevMag > 0) {
          queueStatusFallback(state, target.id, kind, prevMag, nowTick + prevRem, false, nowTick);
        }
      }
    } else if (magnitude >= prevMag - 1e-6) {
      existing.magnitude = Math.max(prevMag, magnitude);
      existing.remainingTicks = Math.max(prevRem, effectiveTicks);
      if (state) {
        pruneDominatedFallback(
          state,
          target.id,
          kind,
          existing.magnitude,
          nowTick + existing.remainingTicks,
        );
      }
    } else if (state && effectiveTicks > prevRem) {
      queueStatusFallback(
        state,
        target.id,
        kind,
        magnitude,
        nowTick + effectiveTicks,
        false,
        nowTick,
      );
    }
    return;
  }
  if (state) {
    pruneDominatedFallback(state, target.id, kind, magnitude, nowTick + effectiveTicks);
  }
  ctx.applyStatus(target.id, {
    kind,
    sourceId,
    remainingTicks,
    magnitude,
  });
}

/**
 * 按独立追踪状态 ID 刷新织路师自身施加的友军/防塔增益（`attack_speed_buff` / `haste`）：
 * - 绝不触碰 `beacon_horn`（`rally_aura`）或 `beacon_censer`（`ember_blessing`）持有的状态 ID，
 *   彻底杜绝「友军移速被 rally_aura 覆写降级」与「防塔被 rally_aura 永久续期 +32% 攻速」双向冲突；
 * - 织路师自身多技能之间（Q / W / E / R）仍按幅值 `>= prevMag` 严防弱光环续期强增益；
 * - 若长时低幅值增益（如 Q 3s 齐袭、12 级 R 2s 延长）被短时高幅值增益暂压，则记入 pendingFallbacks 无缝接管。
 */
function upsertTrackedHeroBuff(
  ctx: SimContext,
  trackedMap: Map<EntityId, string>,
  target: UnitState,
  kind: 'attack_speed_buff' | 'haste',
  sourceId: EntityId,
  magnitude: number,
  remainingTicks: number,
  state?: WayweaverRuntimeState,
): void {
  if (
    !isUnitLiving(target) ||
    !Number.isFinite(remainingTicks) ||
    remainingTicks <= 0 ||
    !Number.isFinite(magnitude) ||
    magnitude <= 0
  ) {
    return;
  }
  const nowTick = ctx.world.tick;
  const roundedTicks = Math.max(1, Math.round(remainingTicks));
  const trackedId = trackedMap.get(target.id);
  if (trackedId !== undefined) {
    const existing = target.statuses.find(
      (s) => s.id === trackedId && s.kind === kind && s.remainingTicks > 0,
    );
    if (existing) {
      const prevMag = safeNonNegative(existing.magnitude);
      const prevRem = safeNonNegative(existing.remainingTicks);
      if (magnitude > prevMag + 1e-6 && roundedTicks < prevRem) {
        existing.magnitude = magnitude;
        existing.remainingTicks = roundedTicks;
        if (state) {
          pruneDominatedFallback(state, target.id, kind, magnitude, nowTick + roundedTicks);
          if (prevMag > 0) {
            queueStatusFallback(state, target.id, kind, prevMag, nowTick + prevRem, true, nowTick);
          }
        }
      } else if (magnitude >= prevMag - 1e-6) {
        existing.magnitude = Math.max(prevMag, magnitude);
        existing.remainingTicks = Math.max(prevRem, roundedTicks);
        if (state) {
          pruneDominatedFallback(
            state,
            target.id,
            kind,
            existing.magnitude,
            nowTick + existing.remainingTicks,
          );
        }
      } else if (state && roundedTicks > prevRem) {
        queueStatusFallback(
          state,
          target.id,
          kind,
          magnitude,
          nowTick + roundedTicks,
          true,
          nowTick,
        );
      }
      return;
    }
    trackedMap.delete(target.id);
  }

  if (state) {
    pruneDominatedFallback(state, target.id, kind, magnitude, nowTick + roundedTicks);
  }
  const prevIds = new Set(target.statuses.map((s) => s.id));
  ctx.applyStatus(target.id, {
    kind,
    sourceId,
    remainingTicks: roundedTicks,
    magnitude,
  });
  for (let i = target.statuses.length - 1; i >= 0; i -= 1) {
    const s = target.statuses[i]!;
    if (!prevIds.has(s.id) && s.kind === kind && s.sourceId === sourceId) {
      trackedMap.set(target.id, s.id);
      break;
    }
  }
}

function displaceUnitSafe(
  ctx: SimContext,
  unit: UnitState,
  delta: Vec2,
  mapWidth: number,
  mapHeight: number,
): void {
  if (ctx.displaceUnit) {
    ctx.displaceUnit(unit.id, delta);
    return;
  }
  const clamped = clampToMap(
    { x: unit.pos.x + delta.x, y: unit.pos.y + delta.y },
    mapWidth,
    mapHeight,
  );
  unit.pos.x = clamped.x;
  unit.pos.y = clamped.y;
}

function getLivingHostilesSorted(
  units: readonly UnitState[],
  hero: UnitState,
  opts?: { readonly isPassiveAura?: boolean },
): UnitState[] {
  const hostiles: UnitState[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (
      !isUnitLiving(u) ||
      u.team === hero.team ||
      shouldSkipDormantNeutralBeast(hero, u, opts)
    ) {
      continue;
    }
    hostiles.push(u);
  }
  hostiles.sort((a, b) => a.id - b.id);
  return hostiles;
}

function getLivingAlliesInRadiusSorted(
  units: readonly UnitState[],
  team: UnitState['team'],
  center: Vec2,
  radius: number,
  includeTowers: boolean,
): UnitState[] {
  const allies: UnitState[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (!isUnitLiving(u) || u.team !== team) continue;
    const isAllyMobile = u.kind === 'hero' || u.kind === 'minion';
    const isAllyTower = includeTowers && u.kind === 'tower';
    if (!isAllyMobile && !isAllyTower) continue;
    if (distanceBetween(center, u.pos) <= radius + u.radius) {
      allies.push(u);
    }
  }
  allies.sort((a, b) => a.id - b.id);
  return allies;
}

/**
 * 1:1 共享几何判定：E「折纬牵引」460×130 廊道（沿轴 [-r*0.5, range+r]，法向 <= halfWidth+r）。
 */
export function isUnitInWayweaverECorridor(
  origin: Vec2,
  dir: Vec2,
  targetPos: Vec2,
  targetRadius: number,
): { readonly inside: boolean; readonly along: number; readonly signedPerp: number } {
  const rx = targetPos.x - origin.x;
  const ry = targetPos.y - origin.y;
  const along = rx * dir.x + ry * dir.y;
  const signedPerp = rx * -dir.y + ry * dir.x;
  const inside =
    along >= -targetRadius * 0.5 &&
    along <= WAYWEAVER_E_RANGE + targetRadius &&
    Math.abs(signedPerp) <= WAYWEAVER_E_HALF_WIDTH + targetRadius;
  return { inside, along, signedPerp };
}

function armShuttle(state: WayweaverRuntimeState, currentTick: number): void {
  state.shuttleReady = true;
  state.attacksTowardShuttle = 0;
  state.shuttleDecayTicks = WAYWEAVER_PASSIVE_SHUTTLE_DECAY_TICKS;
  state.shuttleDecayUpdatedTick = currentTick;
}

function applyDualShred(
  ctx: SimContext,
  hero: UnitState,
  enemy: UnitState,
  ratio: number,
  minFlat: number,
  durationTicks: number,
  state: WayweaverRuntimeState,
): void {
  const armorFlat = Math.max(minFlat, Math.round(safeNonNegative(enemy.armor) * ratio));
  const mrFlat = Math.max(minFlat, Math.round(safeNonNegative(enemy.magicResist) * ratio));
  upsertStatusBySourceMax(ctx, enemy, 'armor_shred', hero.id, armorFlat, durationTicks, state);
  upsertStatusBySourceMax(ctx, enemy, 'mr_shred', hero.id, mrFlat, durationTicks, state);
}

/**
 * 织路师普攻被动「经纬余脉」：
 * - 每第 4 次普攻或任意施法后，下次普攻化为「织星梭」（+35 射程、附额外魔伤 + 120 码 20% 减速 2s）；
 * - 若目标已处于受控或减速状态，额外削弱其 10% 护甲与 10% 魔抗（下限 6，同源不叠层，3.5s）并返还 12 法力；
 * - 完整兼容致死补刀（外层普攻已将 target.hp 打至 0 时仍结算 120 码溅射减速与受控目标 +12 回蓝），并严守无敌/休眠巨兽零误触。
 */
export function onWayweaverBasicAttack(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: WayweaverRuntimeState,
  magicPenOverride?: number,
  reactiveOpts?: ComputeHeroStatsOptions,
  hadControlBeforeItems?: boolean,
  allowRecentlySlainTarget = false,
): WayweaverBasicAttackOutcome {
  const targetEligible = target.alive || allowRecentlySlainTarget;
  if (
    !isUnitLiving(hero) ||
    !targetEligible ||
    target.team === hero.team ||
    shouldSkipDormantNeutralBeast(hero, target) ||
    hasActiveStatus(target, 'invulnerable')
  ) {
    return {
      triggeredShuttle: false,
      slowedEnemyIds: [],
      appliedDualShred: false,
      manaRefunded: 0,
      bonusDamageDealt: 0,
    };
  }

  const prevShuttleReady = state.shuttleReady;
  const prevAttacksTowardShuttle = state.attacksTowardShuttle;
  const prevShuttleDecayTicks = state.shuttleDecayTicks;
  const prevShuttleDecayUpdatedTick = state.shuttleDecayUpdatedTick;
  const prevShuttleNext = isWayweaverShuttleNext(state);
  let triggered = state.shuttleReady;
  if (!triggered) {
    state.attacksTowardShuttle += 1;
    if (state.attacksTowardShuttle >= WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE) {
      state.attacksTowardShuttle = 0;
      triggered = true;
    }
  }

  if (!triggered) {
    if (isWayweaverShuttleNext(state) !== prevShuttleNext) {
      syncWayweaverDynamicStats(hero, state, reactiveOpts);
    }
    return {
      triggeredShuttle: false,
      slowedEnemyIds: [],
      appliedDualShred: false,
      manaRefunded: 0,
      bonusDamageDealt: 0,
    };
  }

  state.shuttleReady = false;
  state.shuttleDecayTicks = 0;
  state.shuttleDecayUpdatedTick = -1;
  if (isWayweaverShuttleNext(state) !== prevShuttleNext) {
    syncWayweaverDynamicStats(hero, state, reactiveOpts);
  }

  // Must check CC/slow BEFORE applying shuttle's own slow!
  const targetAlreadyControlled = Boolean(hadControlBeforeItems) || hasControlOrSlowStatus(target);
  const targetHadHp = target.alive && Number.isFinite(target.hp) && target.hp > 0;

  const level = sanitizeHeroLevel(hero.level);
  const ap = safeNonNegative(hero.abilityPower);
  const rawMagicPen =
    magicPenOverride !== undefined ? safeNonNegative(magicPenOverride) : safeNonNegative(hero.magicPen);
  const magicPen = Math.min(MAX_MAGIC_PEN, rawMagicPen);
  const bonusRaw =
    WAYWEAVER_PASSIVE_BASE +
    WAYWEAVER_PASSIVE_LEVEL_DAMAGE * level +
    WAYWEAVER_PASSIVE_AP_RATIO * ap;

  const bonusDamageDealt = targetHadHp
    ? ctx.applyDamage({
        sourceId: hero.id,
        targetId: target.id,
        amount: bonusRaw,
        damageType: 'magic',
        magicPen,
        sourceKind: 'skill',
        originPos: { x: hero.pos.x, y: hero.pos.y },
      })
    : 0;

  // If the target was still alive with HP before shuttle bonus damage, require dealt > 0
  // (guards against late invulnerability / beast-leash denial). If the outer basic attack
  // already slew the target (targetHadHp === false), the lethal hit already connected cleanly.
  const shuttleConnected = !targetHadHp || bonusDamageDealt > 0;
  if (!shuttleConnected) {
    state.shuttleReady = prevShuttleReady;
    state.attacksTowardShuttle = prevAttacksTowardShuttle;
    state.shuttleDecayTicks = prevShuttleDecayTicks;
    state.shuttleDecayUpdatedTick = prevShuttleDecayUpdatedTick;
    syncWayweaverDynamicStats(hero, state, reactiveOpts);
    return {
      triggeredShuttle: false,
      slowedEnemyIds: [],
      appliedDualShred: false,
      manaRefunded: 0,
      bonusDamageDealt: 0,
    };
  }

  const slowedEnemyIds: EntityId[] = [];
  // 主目标已确认命中，周围 120 码溅射按 isPassiveAura:true 严格跳过休眠巨兽防误拉！
  const hostiles = getLivingHostilesSorted(ctx.world.units, hero);
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    const isPrimary = enemy.id === target.id;
    if (!isPrimary && shouldSkipDormantNeutralBeast(hero, enemy, { isPassiveAura: true })) {
      continue;
    }
    if (
      isPrimary ||
      distanceBetween(target.pos, enemy.pos) <= WAYWEAVER_PASSIVE_SPLASH_RADIUS + enemy.radius
    ) {
      if (hasActiveStatus(enemy, 'invulnerable')) continue;
      upsertStatusBySourceMax(
        ctx,
        enemy,
        'slow',
        hero.id,
        WAYWEAVER_PASSIVE_SLOW_MAGNITUDE,
        WAYWEAVER_PASSIVE_SLOW_TICKS,
        state,
      );
      slowedEnemyIds.push(enemy.id);
    }
  }

  let appliedDualShred = false;
  let manaRefunded = 0;
  if (targetAlreadyControlled) {
    if (isUnitLiving(target) && !hasActiveStatus(target, 'invulnerable')) {
      applyDualShred(
        ctx,
        hero,
        target,
        WAYWEAVER_PASSIVE_SHRED_RATIO,
        WAYWEAVER_PASSIVE_SHRED_MIN_FLAT,
        WAYWEAVER_PASSIVE_SHRED_TICKS,
        state,
      );
      appliedDualShred = true;
    }
    const maxMana = safeNonNegative(hero.maxMana);
    const curMana = safeNonNegative(hero.mana);
    const nextMana = Math.min(maxMana, curMana + WAYWEAVER_PASSIVE_MANA_REFUND);
    manaRefunded = Math.max(0, nextMana - curMana);
    hero.mana = nextMana;
  }

  state.passiveFlashTicks = WAYWEAVER_PASSIVE_FLASH_TICKS;
  state.passiveFlashUpdatedTick = ctx.world.tick;
  state.lastPassiveShredApplied = appliedDualShred;

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: { x: target.pos.x, y: target.pos.y },
    radius: WAYWEAVER_PASSIVE_SPLASH_RADIUS,
    remainingTicks: WAYWEAVER_PASSIVE_VFX_TICKS,
    totalTicks: WAYWEAVER_PASSIVE_VFX_TICKS,
    color: WAYWEAVER_ACCENT_COLOR,
    isDangerToPlayer: false,
    label: appliedDualShred ? '经纬破防' : '织星梭',
  });

  return {
    triggeredShuttle: true,
    slowedEnemyIds,
    appliedDualShred,
    manaRefunded,
    bonusDamageDealt,
  };
}

function applyBannerAura(
  ctx: SimContext,
  hero: UnitState,
  banner: ActiveWayweaverBanner,
  state: WayweaverRuntimeState,
): void {
  const allies = getLivingAlliesInRadiusSorted(
    ctx.world.units,
    hero.team,
    banner.center,
    banner.radius,
    true,
  );
  for (let i = 0; i < allies.length; i += 1) {
    const ally = allies[i]!;
    if (ally.kind === 'tower') {
      upsertTrackedHeroBuff(
        ctx,
        state.asBuffStatusByTarget,
        ally,
        'attack_speed_buff',
        hero.id,
        WAYWEAVER_W_TOWER_AS,
        WAYWEAVER_W_AURA_REFRESH_TICKS,
        state,
      );
    } else {
      upsertTrackedHeroBuff(
        ctx,
        state.asBuffStatusByTarget,
        ally,
        'attack_speed_buff',
        hero.id,
        banner.allyAsBonus,
        WAYWEAVER_W_AURA_REFRESH_TICKS,
        state,
      );
      upsertTrackedHeroBuff(
        ctx,
        state.hasteStatusByTarget,
        ally,
        'haste',
        hero.id,
        WAYWEAVER_W_ALLY_HASTE,
        WAYWEAVER_W_AURA_REFRESH_TICKS,
        state,
      );
    }
  }
}

function applyBannerPulse(
  ctx: SimContext,
  hero: UnitState,
  banner: ActiveWayweaverBanner,
  isPeriodicPulse: boolean,
  state: WayweaverRuntimeState,
): void {
  const hostiles = getLivingHostilesSorted(
    ctx.world.units,
    hero,
    isPeriodicPulse ? { isPassiveAura: true } : undefined,
  );
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (distanceBetween(banner.center, enemy.pos) > banner.radius + enemy.radius) {
      continue;
    }
    const dealt = ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: banner.pulseDamage,
      damageType: 'magic',
      magicPen: banner.magicPen,
      sourceKind: 'dot',
      originPos: banner.center,
    });
    if (dealt > 0 && isUnitLiving(enemy)) {
      upsertStatusBySourceMax(
        ctx,
        enemy,
        'slow',
        hero.id,
        WAYWEAVER_W_ENEMY_SLOW,
        WAYWEAVER_W_ENEMY_SLOW_TICKS,
        state,
      );
      if (isHeavyOrAerialArmorShredTarget(enemy)) {
        const shredFlat = Math.max(
          WAYWEAVER_W_HEAVY_ARMOR_SHRED_MIN_FLAT,
          Math.round(safeNonNegative(enemy.armor) * WAYWEAVER_W_HEAVY_ARMOR_SHRED_RATIO),
        );
        upsertStatusBySourceMax(
          ctx,
          enemy,
          'armor_shred',
          hero.id,
          shredFlat,
          WAYWEAVER_W_HEAVY_ARMOR_SHRED_TICKS,
          state,
        );
      }
    }
  }
}

function applyArrayAllyBuffs(
  ctx: SimContext,
  hero: UnitState,
  arr: ActiveWayweaverArray,
  state: WayweaverRuntimeState,
  durationTicks: number,
): void {
  const allies = getLivingAlliesInRadiusSorted(
    ctx.world.units,
    hero.team,
    arr.center,
    arr.radius,
    true,
  );
  for (let i = 0; i < allies.length; i += 1) {
    const ally = allies[i]!;
    upsertTrackedHeroBuff(
      ctx,
      state.asBuffStatusByTarget,
      ally,
      'attack_speed_buff',
      hero.id,
      arr.allyAsBonus,
      durationTicks,
      state,
    );
    if (ally.kind !== 'tower') {
      upsertTrackedHeroBuff(
        ctx,
        state.hasteStatusByTarget,
        ally,
        'haste',
        hero.id,
        WAYWEAVER_R_ALLY_HASTE,
        durationTicks,
        state,
      );
    }
  }
}

function applyArrayEnemySlow(
  ctx: SimContext,
  hero: UnitState,
  arr: ActiveWayweaverArray,
  state: WayweaverRuntimeState,
): void {
  const hostiles = getLivingHostilesSorted(ctx.world.units, hero, { isPassiveAura: true });
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (
      distanceBetween(arr.center, enemy.pos) > arr.radius + enemy.radius ||
      hasActiveStatus(enemy, 'invulnerable')
    ) {
      continue;
    }
    upsertStatusBySourceMax(
      ctx,
      enemy,
      'slow',
      hero.id,
      WAYWEAVER_R_ENEMY_SLOW,
      WAYWEAVER_R_AURA_REFRESH_TICKS,
      state,
    );
  }
}

function applyArrayAura(
  ctx: SimContext,
  hero: UnitState,
  arr: ActiveWayweaverArray,
  state: WayweaverRuntimeState,
  durationTicks: number,
): void {
  applyArrayAllyBuffs(ctx, hero, arr, state, durationTicks);
  applyArrayEnemySlow(ctx, hero, arr, state);
}

function detonatePendingQ(
  ctx: SimContext,
  hero: UnitState,
  pending: PendingWayweaverQ,
  state: WayweaverRuntimeState,
): void {
  const hostiles = getLivingHostilesSorted(ctx.world.units, hero);
  let rootedCount = 0;
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (distanceBetween(pending.center, enemy.pos) > pending.radius + enemy.radius) {
      continue;
    }
    const dealt = ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: pending.damage,
      damageType: 'magic',
      magicPen: pending.magicPen,
      sourceKind: 'skill',
      originPos: pending.center,
    });
    if (dealt > 0) {
      rootedCount += 1;
      if (isUnitLiving(enemy)) {
        ctx.applyStatus(enemy.id, {
          kind: 'root',
          sourceId: hero.id,
          remainingTicks: pending.rootTicks,
          magnitude: 1,
        });
      }
    }
  }

  const triggeredRally = rootedCount >= WAYWEAVER_Q_RALLY_MIN_ENEMIES;
  state.lastQRootedCount = rootedCount;
  state.lastQRallyTriggered = triggeredRally;

  if (triggeredRally) {
    const allies = getLivingAlliesInRadiusSorted(
      ctx.world.units,
      hero.team,
      pending.center,
      WAYWEAVER_Q_RALLY_RADIUS,
      false,
    );
    for (let i = 0; i < allies.length; i += 1) {
      const ally = allies[i]!;
      upsertTrackedHeroBuff(
        ctx,
        state.asBuffStatusByTarget,
        ally,
        'attack_speed_buff',
        hero.id,
        WAYWEAVER_Q_RALLY_AS,
        WAYWEAVER_Q_RALLY_TICKS,
        state,
      );
      upsertTrackedHeroBuff(
        ctx,
        state.hasteStatusByTarget,
        ally,
        'haste',
        hero.id,
        WAYWEAVER_Q_RALLY_HASTE,
        WAYWEAVER_Q_RALLY_TICKS,
        state,
      );
    }
  }

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: pending.center,
    radius: triggeredRally ? WAYWEAVER_Q_RALLY_RADIUS : pending.radius,
    remainingTicks: WAYWEAVER_Q_VFX_TICKS,
    totalTicks: WAYWEAVER_Q_VFX_TICKS,
    color: triggeredRally ? WAYWEAVER_ACCENT_COLOR : WAYWEAVER_SIGNATURE_COLOR,
    isDangerToPlayer: false,
    label: triggeredRally ? '缚阵驰援' : '经纬缚阵',
  });
}

/**
 * 施放织路师技能（Q 经纬缚阵 / W 巡路策旗 / E 折纬牵引 / R 天枢驰援阵）。
 */
export function castWayweaverSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: WayweaverRuntimeState,
  targetPos?: Vec2,
  cdrOverride?: number,
  magicPenOverride?: number,
  reactiveOpts?: ComputeHeroStatsOptions,
): boolean {
  if (!isUnitLiving(hero) || isSkillBlockedByCrowdControl(hero)) {
    return false;
  }

  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex(slot, level);
  if (rankIdx < 0) {
    return false;
  }

  const cds = hero.skillCooldownTicks ?? { Q: 0, W: 0, E: 0, R: 0 };
  const rawCd = cds[slot] ?? 0;
  if (!Number.isFinite(rawCd) || rawCd > 0) {
    return false;
  }

  const def = getHeroDefinition('wayweaver');
  const skill = def.skills[slot];
  const manaCost = skill.manaCost[rankIdx] ?? 0;
  if (!Number.isFinite(hero.mana) || hero.mana < manaCost) {
    return false;
  }

  const baseCd = skill.cooldown[rankIdx] ?? 10;
  const effectiveCdr =
    cdrOverride !== undefined ? safeNonNegative(cdrOverride) : safeNonNegative(hero.cooldownReduction);
  const effectiveCd = computeEffectiveCooldown(baseCd, effectiveCdr);
  const cdTicks = Math.max(1, Math.round(effectiveCd * SIM_TICK_RATE));
  const ap = safeNonNegative(hero.abilityPower);
  const rawMagicPen =
    magicPenOverride !== undefined ? safeNonNegative(magicPenOverride) : safeNonNegative(hero.magicPen);
  const magicPen = Math.min(MAX_MAGIC_PEN, rawMagicPen);
  const nowTick = ctx.world.tick;
  const mapWidth = ctx.world.mapWidth;
  const mapHeight = ctx.world.mapHeight;

  const prevShuttleNext = isWayweaverShuttleNext(state);
  hero.mana = Math.max(0, hero.mana - manaCost);
  if (!hero.skillCooldownTicks) {
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
  }
  hero.skillCooldownTicks[slot] = cdTicks;
  armShuttle(state, nowTick);
  if (isWayweaverShuttleNext(state) !== prevShuttleNext) {
    syncWayweaverDynamicStats(hero, state, reactiveOpts);
  }

  if (slot === 'Q') {
    const center = resolveTargetPointInRange(
      hero,
      targetPos,
      WAYWEAVER_Q_RANGE,
      200,
      mapWidth,
      mapHeight,
    );
    const dir = resolveAimDirection(hero, center);
    hero.facing = Math.atan2(dir.y, dir.x);

    const damage = (skill.baseValues[rankIdx] ?? 62) + (skill.apRatio ?? 0.75) * ap;
    const rootTicks =
      WAYWEAVER_Q_ROOT_TICKS_BY_RANK[
        clampValue(rankIdx, 0, WAYWEAVER_Q_ROOT_TICKS_BY_RANK.length - 1)
      ] ?? WAYWEAVER_Q_ROOT_TICKS_BY_RANK[0]!;

    ctx.emitEvent({
      type: 'skill_cast',
      tick: nowTick,
      heroId: hero.id,
      slot: 'Q',
      pos: { x: hero.pos.x, y: hero.pos.y },
      targetPos: center,
    });

    state.pendingQs.push({
      center,
      radius: WAYWEAVER_Q_RADIUS,
      remainingTicks: WAYWEAVER_Q_DELAY_TICKS,
      damage,
      rootTicks,
      magicPen,
      createdTick: nowTick,
    });

    ctx.spawnZone({
      team: hero.team,
      sourceId: hero.id,
      pos: center,
      radius: WAYWEAVER_Q_RADIUS,
      remainingTicks: WAYWEAVER_Q_DELAY_TICKS,
      totalTicks: WAYWEAVER_Q_DELAY_TICKS,
      color: WAYWEAVER_SIGNATURE_COLOR,
      isDangerToPlayer: false,
      label: '经纬缚阵·蓄纹',
    });
    return true;
  }

  if (slot === 'W') {
    const center = resolveTargetPointInRange(
      hero,
      targetPos,
      WAYWEAVER_W_RANGE,
      180,
      mapWidth,
      mapHeight,
    );
    const dir = resolveAimDirection(hero, center);
    hero.facing = Math.atan2(dir.y, dir.x);

    const totalDmg = (skill.baseValues[rankIdx] ?? 100) + (skill.apRatio ?? 0.7) * ap;
    const pulseDamage = totalDmg / WAYWEAVER_W_TOTAL_PULSES;
    const allyAsBonus =
      WAYWEAVER_W_ALLY_AS_BY_RANK[
        clampValue(rankIdx, 0, WAYWEAVER_W_ALLY_AS_BY_RANK.length - 1)
      ] ?? WAYWEAVER_W_ALLY_AS_BY_RANK[0]!;

    ctx.emitEvent({
      type: 'skill_cast',
      tick: nowTick,
      heroId: hero.id,
      slot: 'W',
      pos: { x: hero.pos.x, y: hero.pos.y },
      targetPos: center,
    });

    // Replace any active banner cleanly (max 1 banner active per Wayweaver)
    const banner: ActiveWayweaverBanner = {
      center,
      radius: WAYWEAVER_W_RADIUS,
      remainingTicks: WAYWEAVER_W_DURATION_TICKS,
      totalTicks: WAYWEAVER_W_DURATION_TICKS,
      auraCountdown: WAYWEAVER_W_AURA_INTERVAL_TICKS,
      pulseCountdown: WAYWEAVER_W_PULSE_INTERVAL_TICKS,
      pulsesLeft: WAYWEAVER_W_TOTAL_PULSES - 1,
      pulseDamage,
      allyAsBonus,
      magicPen,
      createdTick: nowTick,
    };
    state.activeBanner = banner;

    // Immediate opening aura + pulse #1 (remaining 4 pulses fire at t=1,2,3,4s)
    applyBannerAura(ctx, hero, banner, state);
    applyBannerPulse(ctx, hero, banner, false, state);

    ctx.spawnZone({
      team: hero.team,
      sourceId: hero.id,
      pos: center,
      radius: WAYWEAVER_W_RADIUS,
      remainingTicks: WAYWEAVER_W_VFX_RING_TICKS,
      totalTicks: WAYWEAVER_W_VFX_RING_TICKS,
      color: WAYWEAVER_SIGNATURE_COLOR,
      isDangerToPlayer: false,
      label: '巡路策旗',
    });
    return true;
  }

  if (slot === 'E') {
    const dir = resolveAimDirection(hero, targetPos);
    hero.facing = Math.atan2(dir.y, dir.x);
    const origin = { x: hero.pos.x, y: hero.pos.y };
    const endPos = clampToMap(
      {
        x: origin.x + dir.x * WAYWEAVER_E_RANGE,
        y: origin.y + dir.y * WAYWEAVER_E_RANGE,
      },
      mapWidth,
      mapHeight,
    );
    const damage = (skill.baseValues[rankIdx] ?? 68) + (skill.apRatio ?? 0.48) * ap;

    ctx.emitEvent({
      type: 'skill_cast',
      tick: nowTick,
      heroId: hero.id,
      slot: 'E',
      pos: origin,
      targetPos: endPos,
    });

    const hostiles = getLivingHostilesSorted(ctx.world.units, hero);
    let pulledCount = 0;
    const normalX = -dir.y;
    const normalY = dir.x;

    for (let i = 0; i < hostiles.length; i += 1) {
      const enemy = hostiles[i]!;
      const geom = isUnitInWayweaverECorridor(origin, dir, enemy.pos, enemy.radius);
      if (!geom.inside) continue;

      const dealt = ctx.applyDamage({
        sourceId: hero.id,
        targetId: enemy.id,
        amount: damage,
        damageType: 'magic',
        magicPen,
        sourceKind: 'skill',
        originPos: origin,
      });
      if (dealt > 0 && isUnitLiving(enemy)) {
        upsertStatusBySourceMax(
          ctx,
          enemy,
          'slow',
          hero.id,
          WAYWEAVER_E_SLOW_MAGNITUDE,
          WAYWEAVER_E_SLOW_TICKS,
          state,
        );
        if (isPullableEnemy(enemy)) {
          const pullMag = Math.min(Math.abs(geom.signedPerp), WAYWEAVER_E_PULL_MAX_DISTANCE);
          if (pullMag > 1e-3) {
            const sign = geom.signedPerp > 0 ? -1 : 1;
            const targetDest = clampToMap(
              {
                x: enemy.pos.x + normalX * sign * pullMag,
                y: enemy.pos.y + normalY * sign * pullMag,
              },
              mapWidth,
              mapHeight,
            );
            const dx = targetDest.x - enemy.pos.x;
            const dy = targetDest.y - enemy.pos.y;
            if (Math.hypot(dx, dy) > 1e-3) {
              displaceUnitSafe(ctx, enemy, { x: dx, y: dy }, mapWidth, mapHeight);
              pulledCount += 1;
            }
          }
        }
      }
    }

    state.lastEPulledCount = pulledCount;
    upsertTrackedHeroBuff(
      ctx,
      state.hasteStatusByTarget,
      hero,
      'haste',
      hero.id,
      WAYWEAVER_E_SELF_HASTE,
      WAYWEAVER_E_SELF_HASTE_TICKS,
      state,
    );

    // 3 evenly spaced luminous corridor segments along the 460px ribbon
    for (const frac of [0.22, 0.54, 0.86]) {
      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: clampToMap(
          {
            x: origin.x + dir.x * WAYWEAVER_E_RANGE * frac,
            y: origin.y + dir.y * WAYWEAVER_E_RANGE * frac,
          },
          mapWidth,
          mapHeight,
        ),
        radius: WAYWEAVER_E_HALF_WIDTH,
        remainingTicks: WAYWEAVER_E_VFX_TICKS,
        totalTicks: WAYWEAVER_E_VFX_TICKS,
        color: WAYWEAVER_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '折纬牵引',
      });
    }
    return true;
  }

  // R: 「天枢驰援阵」 — 920px cross-lane tactical root + dual-shred + ally/minion/tower AS/haste array
  const center = resolveTargetPointInRange(
    hero,
    targetPos,
    WAYWEAVER_R_RANGE,
    360,
    mapWidth,
    mapHeight,
  );
  const dir = resolveAimDirection(hero, center);
  hero.facing = Math.atan2(dir.y, dir.x);

  const impactDamage = (skill.baseValues[rankIdx] ?? 135) + (skill.apRatio ?? 0.62) * ap;
  const clampedRankIdx = clampValue(rankIdx, 0, WAYWEAVER_R_ROOT_TICKS_BY_RANK.length - 1);
  const rootTicks = WAYWEAVER_R_ROOT_TICKS_BY_RANK[clampedRankIdx] ?? WAYWEAVER_R_ROOT_TICKS_BY_RANK[0]!;
  const shredRatio = WAYWEAVER_R_SHRED_RATIO_BY_RANK[clampedRankIdx] ?? 0.18;
  const shredMinFlat = WAYWEAVER_R_SHRED_MIN_FLAT_BY_RANK[clampedRankIdx] ?? 10;
  const pulseDamage =
    (WAYWEAVER_R_PULSE_BASE_BY_RANK[clampedRankIdx] ?? 28) + WAYWEAVER_R_PULSE_AP_RATIO * ap;
  const allyAsBonus = WAYWEAVER_R_ALLY_AS_BY_RANK[clampedRankIdx] ?? 0.25;
  const burstOnExpire = rankIdx >= 1;

  // Emit skill_cast BEFORE impact damage so ult_aftershock (+30% shield shred) applies to R's own hit!
  ctx.emitEvent({
    type: 'skill_cast',
    tick: nowTick,
    heroId: hero.id,
    slot: 'R',
    pos: { x: hero.pos.x, y: hero.pos.y },
    targetPos: center,
  });

  const hostiles = getLivingHostilesSorted(ctx.world.units, hero);
  let rootedCount = 0;
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (distanceBetween(center, enemy.pos) > WAYWEAVER_R_RADIUS + enemy.radius) {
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
    if (dealt > 0 && isUnitLiving(enemy)) {
      ctx.applyStatus(enemy.id, {
        kind: 'root',
        sourceId: hero.id,
        remainingTicks: rootTicks,
        magnitude: 1,
      });
      applyDualShred(ctx, hero, enemy, shredRatio, shredMinFlat, WAYWEAVER_R_SHRED_TICKS, state);
      rootedCount += 1;
    }
  }
  state.lastRRootedCount = rootedCount;

  const arr: ActiveWayweaverArray = {
    center,
    radius: WAYWEAVER_R_RADIUS,
    remainingTicks: WAYWEAVER_R_DURATION_TICKS,
    totalTicks: WAYWEAVER_R_DURATION_TICKS,
    auraCountdown: WAYWEAVER_R_AURA_INTERVAL_TICKS,
    pulseCountdown: WAYWEAVER_R_PULSE_INTERVAL_TICKS,
    pulseDamage,
    allyAsBonus,
    burstOnExpire,
    expiryBurstDamage: impactDamage * WAYWEAVER_R_LV12_EXPIRY_RATIO,
    magicPen,
    createdTick: nowTick,
  };
  state.activeArrays.push(arr);
  applyArrayAura(ctx, hero, arr, state, WAYWEAVER_R_AURA_REFRESH_TICKS);

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: center,
    radius: WAYWEAVER_R_RADIUS,
    remainingTicks: WAYWEAVER_R_DURATION_TICKS,
    totalTicks: WAYWEAVER_R_DURATION_TICKS,
    color: WAYWEAVER_SIGNATURE_COLOR,
    isDangerToPlayer: false,
    label: '天枢驰援阵',
  });
  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: center,
    radius: WAYWEAVER_R_RADIUS,
    remainingTicks: WAYWEAVER_R_VFX_TICKS,
    totalTicks: WAYWEAVER_R_VFX_TICKS,
    color: WAYWEAVER_ACCENT_COLOR,
    isDangerToPlayer: false,
    label: '天枢落阵',
  });

  return true;
}

/**
 * 织路师每帧推进：
 * - 阵亡时清零自身织星梭运行态；
 * - 推进已抛出的 Q 延迟符印、已插下的 W 巡路策旗、以及已展开的 R 天枢驰援阵（含 12 级归枢余震）。
 */
export function tickWayweaver(
  ctx: SimContext,
  hero: UnitState,
  state: WayweaverRuntimeState,
  reactiveOpts?: ComputeHeroStatsOptions,
): void {
  const liveHero = ctx.getUnit(hero.id) ?? hero;
  const nowTick = ctx.world.tick;
  const prevShuttleNext = isWayweaverShuttleNext(state);

  if (!isUnitLiving(liveHero)) {
    state.attacksTowardShuttle = 0;
    state.shuttleReady = false;
    state.shuttleDecayTicks = 0;
    state.shuttleDecayUpdatedTick = -1;
    state.passiveFlashTicks = 0;
    state.passiveFlashUpdatedTick = -1;
    state.lastPassiveShredApplied = false;
    if (prevShuttleNext) {
      syncWayweaverDynamicStats(liveHero, state, reactiveOpts);
    }
  } else {
    if (state.shuttleReady && state.shuttleDecayTicks > 0) {
      if (state.shuttleDecayUpdatedTick === nowTick) {
        state.shuttleDecayUpdatedTick = -1;
      } else {
        state.shuttleDecayTicks -= 1;
        if (state.shuttleDecayTicks === 0) {
          state.shuttleReady = false;
          state.shuttleDecayUpdatedTick = -1;
          if (isWayweaverShuttleNext(state) !== prevShuttleNext) {
            syncWayweaverDynamicStats(liveHero, state, reactiveOpts);
          }
        }
      }
    }
    if (state.passiveFlashTicks > 0) {
      if (state.passiveFlashUpdatedTick === nowTick) {
        state.passiveFlashUpdatedTick = -1;
      } else {
        state.passiveFlashTicks -= 1;
        if (state.passiveFlashTicks === 0) {
          state.passiveFlashUpdatedTick = -1;
        }
      }
    }
  }

  if (state.rExpiryFlashTicks > 0) {
    state.rExpiryFlashTicks -= 1;
  }

  // 0. Promote any queued longer lower-magnitude buff/debuff fallbacks BEFORE delayed Q/W/R & Lv.12 R expiry damage
  promotePendingFallbacks(ctx, liveHero.id, state, nowTick);

  // 1. Pending Q snares (0.35s delay)
  for (let i = state.pendingQs.length - 1; i >= 0; i -= 1) {
    const q = state.pendingQs[i]!;
    if (q.createdTick === nowTick) {
      continue;
    }
    q.remainingTicks -= 1;
    if (q.remainingTicks <= 0) {
      state.pendingQs.splice(i, 1);
      detonatePendingQ(ctx, liveHero, q, state);
    }
  }

  // 2. Active W Tactical Banner (max 1)
  const banner = state.activeBanner;
  if (banner && banner.createdTick !== nowTick) {
    banner.remainingTicks -= 1;
    banner.auraCountdown -= 1;
    if (banner.auraCountdown <= 0 && banner.remainingTicks > 0) {
      banner.auraCountdown = WAYWEAVER_W_AURA_INTERVAL_TICKS;
      applyBannerAura(ctx, liveHero, banner, state);
    }
    banner.pulseCountdown -= 1;
    if (banner.pulseCountdown <= 0 && banner.pulsesLeft > 0) {
      banner.pulseCountdown = WAYWEAVER_W_PULSE_INTERVAL_TICKS;
      banner.pulsesLeft -= 1;
      applyBannerPulse(ctx, liveHero, banner, true, state);
      if (banner.remainingTicks > 0) {
        ctx.spawnZone({
          team: liveHero.team,
          sourceId: liveHero.id,
          pos: banner.center,
          radius: banner.radius,
          remainingTicks: Math.min(WAYWEAVER_W_VFX_RING_TICKS, banner.remainingTicks + 2),
          totalTicks: Math.min(WAYWEAVER_W_VFX_RING_TICKS, banner.remainingTicks + 2),
          color: WAYWEAVER_SIGNATURE_COLOR,
          isDangerToPlayer: false,
          label: '巡路策旗',
        });
      }
    }
    if (banner.remainingTicks <= 0) {
      state.activeBanner = null;
    }
  }

  // 3. Active R Cross-Lane Arrays
  for (let i = state.activeArrays.length - 1; i >= 0; i -= 1) {
    const arr = state.activeArrays[i]!;
    if (arr.createdTick === nowTick) {
      continue;
    }
    arr.remainingTicks -= 1;

    arr.auraCountdown -= 1;
    if (arr.auraCountdown <= 0 && arr.remainingTicks > 0) {
      arr.auraCountdown = WAYWEAVER_R_AURA_INTERVAL_TICKS;
      applyArrayAura(ctx, liveHero, arr, state, WAYWEAVER_R_AURA_REFRESH_TICKS);
    }

    arr.pulseCountdown -= 1;
    if (arr.pulseCountdown <= 0 && arr.remainingTicks > 0) {
      arr.pulseCountdown = WAYWEAVER_R_PULSE_INTERVAL_TICKS;
      const hostiles = getLivingHostilesSorted(ctx.world.units, liveHero, { isPassiveAura: true });
      for (let j = 0; j < hostiles.length; j += 1) {
        const enemy = hostiles[j]!;
        if (distanceBetween(arr.center, enemy.pos) > arr.radius + enemy.radius) {
          continue;
        }
        ctx.applyDamage({
          sourceId: liveHero.id,
          targetId: enemy.id,
          amount: arr.pulseDamage,
          damageType: 'magic',
          magicPen: arr.magicPen,
          sourceKind: 'dot',
          originPos: arr.center,
        });
      }
    }

    if (arr.remainingTicks <= 0) {
      state.activeArrays.splice(i, 1);
      if (arr.burstOnExpire) {
        const hostiles = getLivingHostilesSorted(ctx.world.units, liveHero, { isPassiveAura: true });
        let hits = 0;
        for (let j = 0; j < hostiles.length; j += 1) {
          const enemy = hostiles[j]!;
          if (distanceBetween(arr.center, enemy.pos) > arr.radius + enemy.radius) {
            continue;
          }
          const dealt = ctx.applyDamage({
            sourceId: liveHero.id,
            targetId: enemy.id,
            amount: arr.expiryBurstDamage,
            damageType: 'magic',
            magicPen: arr.magicPen,
            sourceKind: 'skill',
            originPos: arr.center,
          });
          if (dealt > 0 && isUnitLiving(enemy)) {
            ctx.applyStatus(enemy.id, {
              kind: 'root',
              sourceId: liveHero.id,
              remainingTicks: WAYWEAVER_R_LV12_EXPIRY_ROOT_TICKS,
              magnitude: 1,
            });
            hits += 1;
          }
        }
        // Extend ally buff by 2.0s on Lv12 convergence (strictly ally-only, no extra enemy slow!)
        applyArrayAllyBuffs(ctx, liveHero, arr, state, WAYWEAVER_R_LV12_ALLY_EXTEND_TICKS);
        state.rExpiryFlashTicks = WAYWEAVER_R_EXPIRY_FLASH_TICKS;
        state.lastRExpiryHitCount = hits;

        ctx.spawnZone({
          team: liveHero.team,
          sourceId: liveHero.id,
          pos: arr.center,
          radius: arr.radius,
          remainingTicks: WAYWEAVER_R_VFX_TICKS,
          totalTicks: WAYWEAVER_R_VFX_TICKS,
          color: WAYWEAVER_ACCENT_COLOR,
          isDangerToPlayer: false,
          label: '归枢余震',
        });
      }
    }
  }
}

// ── 1:1 预览助手（与实算共享唯一几何/过滤事实源） ───────────────────

export function computeWayweaverQPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
): WayweaverQPreview {
  const center = resolveTargetPointInRange(
    hero,
    targetPos,
    WAYWEAVER_Q_RANGE,
    200,
    mapWidth,
    mapHeight,
  );
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      center,
      radius: WAYWEAVER_Q_RADIUS,
      rallyRadius: WAYWEAVER_Q_RALLY_RADIUS,
      blockedByControl,
      hitEnemyIds: [],
      willTriggerRally: false,
      rallyShortfall: WAYWEAVER_Q_RALLY_MIN_ENEMIES,
      rallyAllyIds: [],
    };
  }
  const hostiles = getLivingHostilesSorted(units, hero);
  const hitEnemyIds: EntityId[] = [];
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (
      !hasActiveStatus(enemy, 'invulnerable') &&
      distanceBetween(center, enemy.pos) <= WAYWEAVER_Q_RADIUS + enemy.radius
    ) {
      hitEnemyIds.push(enemy.id);
    }
  }
  const willTriggerRally = hitEnemyIds.length >= WAYWEAVER_Q_RALLY_MIN_ENEMIES;
  const rallyShortfall = Math.max(0, WAYWEAVER_Q_RALLY_MIN_ENEMIES - hitEnemyIds.length);
  const rallyAllyIds = willTriggerRally
    ? getLivingAlliesInRadiusSorted(
        units,
        hero.team,
        center,
        WAYWEAVER_Q_RALLY_RADIUS,
        false,
      ).map((u) => u.id)
    : [];
  return {
    center,
    radius: WAYWEAVER_Q_RADIUS,
    rallyRadius: WAYWEAVER_Q_RALLY_RADIUS,
    blockedByControl,
    hitEnemyIds,
    willTriggerRally,
    rallyShortfall,
    rallyAllyIds,
  };
}

export function computeWayweaverWPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
): WayweaverWPreview {
  const center = resolveTargetPointInRange(
    hero,
    targetPos,
    WAYWEAVER_W_RANGE,
    180,
    mapWidth,
    mapHeight,
  );
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      center,
      radius: WAYWEAVER_W_RADIUS,
      blockedByControl,
      allyUnitIds: [],
      allyTowerIds: [],
      hitEnemyIds: [],
      armorShredEnemyIds: [],
    };
  }
  const allies = getLivingAlliesInRadiusSorted(units, hero.team, center, WAYWEAVER_W_RADIUS, true);
  const allyUnitIds: EntityId[] = [];
  const allyTowerIds: EntityId[] = [];
  for (let i = 0; i < allies.length; i += 1) {
    const a = allies[i]!;
    if (a.kind === 'tower') {
      allyTowerIds.push(a.id);
    } else {
      allyUnitIds.push(a.id);
    }
  }
  const hostiles = getLivingHostilesSorted(units, hero);
  const hitEnemyIds: EntityId[] = [];
  const armorShredEnemyIds: EntityId[] = [];
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (
      !hasActiveStatus(enemy, 'invulnerable') &&
      distanceBetween(center, enemy.pos) <= WAYWEAVER_W_RADIUS + enemy.radius
    ) {
      hitEnemyIds.push(enemy.id);
      if (isHeavyOrAerialArmorShredTarget(enemy)) {
        armorShredEnemyIds.push(enemy.id);
      }
    }
  }
  return {
    center,
    radius: WAYWEAVER_W_RADIUS,
    blockedByControl,
    allyUnitIds,
    allyTowerIds,
    hitEnemyIds,
    armorShredEnemyIds,
  };
}

export function computeWayweaverEPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
): WayweaverEPreview {
  const origin = { x: hero.pos.x, y: hero.pos.y };
  const direction = resolveAimDirection(hero, targetPos);
  const end = clampToMap(
    {
      x: origin.x + direction.x * WAYWEAVER_E_RANGE,
      y: origin.y + direction.y * WAYWEAVER_E_RANGE,
    },
    mapWidth,
    mapHeight,
  );
  const unlocked = getSkillRankIndex('E', sanitizeHeroLevel(hero.level)) >= 0;
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      start: origin,
      end,
      direction,
      range: WAYWEAVER_E_RANGE,
      halfWidth: WAYWEAVER_E_HALF_WIDTH,
      unlocked,
      blockedByControl,
      hitEnemyIds: [],
      pullableEnemyIds: [],
      pullPreviews: [],
    };
  }
  const hostiles = getLivingHostilesSorted(units, hero);
  const hitEnemyIds: EntityId[] = [];
  const pullableEnemyIds: EntityId[] = [];
  const pullPreviews: WayweaverEPullPreview[] = [];
  const normalX = -direction.y;
  const normalY = direction.x;
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (hasActiveStatus(enemy, 'invulnerable')) continue;
    const geom = isUnitInWayweaverECorridor(origin, direction, enemy.pos, enemy.radius);
    if (geom.inside) {
      hitEnemyIds.push(enemy.id);
      if (isPullableEnemy(enemy)) {
        const pullMag = Math.min(Math.abs(geom.signedPerp), WAYWEAVER_E_PULL_MAX_DISTANCE);
        if (pullMag > 1e-3) {
          const sign = geom.signedPerp > 0 ? -1 : 1;
          const targetDest = clampToMap(
            {
              x: enemy.pos.x + normalX * sign * pullMag,
              y: enemy.pos.y + normalY * sign * pullMag,
            },
            mapWidth,
            mapHeight,
          );
          if (Math.hypot(targetDest.x - enemy.pos.x, targetDest.y - enemy.pos.y) > 1e-3) {
            pullableEnemyIds.push(enemy.id);
            pullPreviews.push({
              targetId: enemy.id,
              fromPos: { x: enemy.pos.x, y: enemy.pos.y },
              toPos: targetDest,
            });
          }
        }
      }
    }
  }
  return {
    start: origin,
    end,
    direction,
    range: WAYWEAVER_E_RANGE,
    halfWidth: WAYWEAVER_E_HALF_WIDTH,
    unlocked,
    blockedByControl,
    hitEnemyIds,
    pullableEnemyIds,
    pullPreviews,
  };
}

export function computeWayweaverRPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
): WayweaverRPreview {
  const center = resolveTargetPointInRange(
    hero,
    targetPos,
    WAYWEAVER_R_RANGE,
    360,
    mapWidth,
    mapHeight,
  );
  const rawRankIdx = getSkillRankIndex('R', sanitizeHeroLevel(hero.level));
  const unlocked = rawRankIdx >= 0;
  const blockedByControl = isSkillBlockedByCrowdControl(hero);
  if (!isUnitLiving(hero)) {
    return {
      center,
      radius: WAYWEAVER_R_RADIUS,
      range: WAYWEAVER_R_RANGE,
      unlocked,
      blockedByControl,
      hitEnemyIds: [],
      allyUnitIds: [],
      allyTowerIds: [],
      burstsOnExpire: false,
      pulseTotalDamage: 0,
      expiryBurstDamage: 0,
    };
  }
  const allies = getLivingAlliesInRadiusSorted(units, hero.team, center, WAYWEAVER_R_RADIUS, true);
  const allyUnitIds: EntityId[] = [];
  const allyTowerIds: EntityId[] = [];
  for (let i = 0; i < allies.length; i += 1) {
    const a = allies[i]!;
    if (a.kind === 'tower') {
      allyTowerIds.push(a.id);
    } else {
      allyUnitIds.push(a.id);
    }
  }
  const hostiles = getLivingHostilesSorted(units, hero);
  const hitEnemyIds: EntityId[] = [];
  for (let i = 0; i < hostiles.length; i += 1) {
    const enemy = hostiles[i]!;
    if (
      !hasActiveStatus(enemy, 'invulnerable') &&
      distanceBetween(center, enemy.pos) <= WAYWEAVER_R_RADIUS + enemy.radius
    ) {
      hitEnemyIds.push(enemy.id);
    }
  }
  const burstsOnExpire = rawRankIdx >= 1;
  let pulseTotalDamage = 0;
  let expiryBurstDamage = 0;
  if (unlocked) {
    const skill = getHeroDefinition('wayweaver').skills.R;
    const rankIdx = clampValue(rawRankIdx, 0, skill.maxRank - 1);
    const ap = safeNonNegative(hero.abilityPower);
    const pulseCount = Math.floor(
      (WAYWEAVER_R_DURATION_TICKS - 1) / WAYWEAVER_R_PULSE_INTERVAL_TICKS,
    );
    const pulseBase =
      WAYWEAVER_R_PULSE_BASE_BY_RANK[
        clampValue(rankIdx, 0, WAYWEAVER_R_PULSE_BASE_BY_RANK.length - 1)
      ] ?? 28;
    pulseTotalDamage = (pulseBase + WAYWEAVER_R_PULSE_AP_RATIO * ap) * pulseCount;
    if (burstsOnExpire) {
      const impactDamage = (skill.baseValues[rankIdx] ?? 135) + (skill.apRatio ?? 0.62) * ap;
      expiryBurstDamage = impactDamage * WAYWEAVER_R_LV12_EXPIRY_RATIO;
    }
  }
  return {
    center,
    radius: WAYWEAVER_R_RADIUS,
    range: WAYWEAVER_R_RANGE,
    unlocked,
    blockedByControl,
    hitEnemyIds,
    allyUnitIds,
    allyTowerIds,
    burstsOnExpire,
    pulseTotalDamage,
    expiryBurstDamage,
  };
}
