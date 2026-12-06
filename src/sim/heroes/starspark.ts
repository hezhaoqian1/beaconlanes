import {
  getHeroDefinition,
  getHeroSkillRankAtLevel,
} from '../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type SimContext,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../contracts';
import { computeEffectiveCooldown } from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel } from './leveling';

// ── 观星焚烬·星火术士主题色 ──────────────────────────────────────────
export const STARSPARK_SIGNATURE_COLOR = 0xf5c443;
export const STARSPARK_ACCENT_COLOR = 0xfef08a;

// ── 被动「余烬星链」常量 ────────────────────────────────────────────
export const STARSPARK_MAX_BURN_STACKS = 3;
export const STARSPARK_BURN_DURATION_TICKS = 3 * SIM_TICK_RATE; // 3.0s = 180 ticks
export const STARSPARK_BURN_DPS_PER_STACK_BASE = 3.7;
export const STARSPARK_BURN_DPS_PER_STACK_AP_RATIO = 0.033;
export const STARSPARK_CHAIN_DETONATE_RADIUS = 140;
export const STARSPARK_CHAIN_BASE_DAMAGE = 15;
export const STARSPARK_CHAIN_LEVEL_DAMAGE = 3;
export const STARSPARK_CHAIN_AP_RATIO = 0.14;
export const STARSPARK_CHAIN_VFX_TICKS = 20;
export const STARSPARK_CHAIN_FLASH_TICKS = Math.round(2.2 * SIM_TICK_RATE); // 2.2s = 132 ticks
export const STARSPARK_MAX_CHAIN_DEPTH = 6;

// ── Q「星弧爆裂」常量 ───────────────────────────────────────────────
export const STARSPARK_Q_RANGE = 380;
export const STARSPARK_Q_DELAY_TICKS = Math.round(0.25 * SIM_TICK_RATE); // 0.25s = 15 ticks
export const STARSPARK_Q_BASE_RADIUS = 115;
export const STARSPARK_Q_EXPANDED_RADIUS = 140;
export const STARSPARK_Q_VFX_TICKS = 18;

// ── W「炽焰星轨」（键位 F）常量 ─────────────────────────────────────
export const STARSPARK_W_RANGE = 400;
export const STARSPARK_W_HALF_WIDTH = 60; // width 120 / 2
export const STARSPARK_W_DURATION_TICKS = 3 * SIM_TICK_RATE; // 3.0s = 180 ticks
export const STARSPARK_W_PULSE_INTERVAL_TICKS = 30; // 0.5s 跳一次（t=0,30,...,180 共 7 跳覆盖全 3.0s）
export const STARSPARK_W_TOTAL_PULSES = 7;
export const STARSPARK_W_SLOW_MAGNITUDE = 0.15;
export const STARSPARK_W_SLOW_TICKS = 36; // 0.6s 原地刷新不堆叠

// ── E「聚星折跃」常量 ───────────────────────────────────────────────
export const STARSPARK_E_RANGE = 360;
export const STARSPARK_E_RADIUS = 165;
export const STARSPARK_E_PULL_RATIO = 0.5;
export const STARSPARK_E_PULL_MAX_DISTANCE = 88;
export const STARSPARK_E_MANA_PER_HIT: readonly number[] = Object.freeze([10, 15]);
export const STARSPARK_E_MANA_MAX_TARGETS = 5;
export const STARSPARK_E_VFX_TICKS = 20;
export const STARSPARK_E_REFUND_FLASH_TICKS = Math.round(2.2 * SIM_TICK_RATE); // 2.2s = 132 ticks

// ── R「陨星天坠」常量 ───────────────────────────────────────────────
export const STARSPARK_R_RANGE = 460;
export const STARSPARK_R_DELAY_TICKS = Math.round(0.85 * SIM_TICK_RATE); // 0.85s = 51 ticks
export const STARSPARK_R_RADIUS = 210;
export const STARSPARK_R_STUN_TICKS = Math.round(0.75 * SIM_TICK_RATE); // 0.75s = 45 ticks
export const STARSPARK_R_CRATER_DURATION_TICKS = 2 * SIM_TICK_RATE; // 2.0s = 120 ticks
export const STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS = 30;
export const STARSPARK_R_CRATER_PULSE_BASE = 8.5;
export const STARSPARK_R_CRATER_PULSE_AP_RATIO = 0.042;
export const STARSPARK_R_MINI_METEOR_COUNT = 3;
export const STARSPARK_R_MINI_METEOR_OFFSET = 145;
export const STARSPARK_R_MINI_METEOR_RADIUS = 105;
export const STARSPARK_R_MINI_METEOR_DELAY_TICKS = Math.round(0.45 * SIM_TICK_RATE); // 0.45s = 27 ticks
export const STARSPARK_R_MINI_METEOR_DAMAGE_RATIO = 0.13;

export interface StarsparkBurnEntry {
  stacks: number;
  expiresTick: number;
  lastPos: Vec2;
  burnStatusId: string | null;
  magicPen: number;
  heroLevel: number;
  heroAp: number;
}

export interface StarsparkPendingOrb {
  pos: Vec2;
  detonateTick: number;
  damage: number;
  magicPen: number;
  heroLevel: number;
  heroAp: number;
}

export interface StarsparkTrail {
  start: Vec2;
  end: Vec2;
  nextPulseTick: number;
  pulsesRemaining: number;
  pulseIndex: number;
  damagePerPulse: number;
  magicPen: number;
  heroLevel: number;
  heroAp: number;
}

export interface StarsparkPendingMeteor {
  pos: Vec2;
  impactTick: number;
  radius: number;
  damage: number;
  magicPen: number;
  heroLevel: number;
  heroAp: number;
  isPrimary: boolean;
  spawnMiniMeteors: boolean;
}

export interface StarsparkCrater {
  pos: Vec2;
  radius: number;
  nextPulseTick: number;
  pulsesRemaining: number;
  damagePerPulse: number;
  magicPen: number;
  heroLevel: number;
  heroAp: number;
}

export interface StarsparkRuntimeState {
  burnTargets: Map<EntityId, StarsparkBurnEntry>;
  wSlowStatusByTarget: Map<EntityId, string>;
  pendingOrbs: StarsparkPendingOrb[];
  trails: StarsparkTrail[];
  pendingMeteors: StarsparkPendingMeteor[];
  craters: StarsparkCrater[];
  /** 当前同步链式引爆嵌套深度（跨 onHeroKill 同步重入共享，严格封顶 STARSPARK_MAX_CHAIN_DEPTH） */
  activeChainDepth: number;
  chainDetonationCount: number;
  lastChainDetonationCount: number;
  chainFlashTicks: number;
  lastQExpanded: boolean;
  lastEManaRestored: number;
  eRefundFlashTicks: number;
  lastKnownTick: number;
}

export interface StarsparkHudSnapshot {
  burningEnemyCount: number;
  maxStackEnemyCount: number;
  pendingOrbCount: number;
  activeTrailCount: number;
  pendingMeteorCount: number;
  activeCraterCount: number;
  chainDetonationCount: number;
  lastQExpanded: boolean;
  lastEManaRestored: number;
  /** 活跃「星灼」层数表（targetId -> 1..3），供渲染层绘制 1/2/3 层星灼点与 3 层 140 码殉爆圈 */
  readonly burnStacksByTarget?: Readonly<Record<number, number>>;
  /** 当前连锁闪耀窗口内累计触发的「余烬星链」殉爆次数（闪耀期结束后归零） */
  readonly lastChainDetonationCount?: number;
  /** 触发「余烬星链」后的闪耀反馈剩余秒数（无闪耀时为 0） */
  readonly chainFlashRemainingSeconds?: number;
  /** 当前待落主陨星中最短剩余预警倒计时秒数（无待落主陨星时为 0） */
  readonly activeMeteorCountdownSeconds?: number;
  /** 当前场上「炽焰星轨」焦土带最长剩余持续秒数（无焦土带时为 0） */
  readonly activeTrailRemainingSeconds?: number;
  /** 当前场上「陨星焦坑」最长剩余灼烧秒数（无陨坑时为 0） */
  readonly activeCraterRemainingSeconds?: number;
  /** E「聚星折跃」回蓝成功（>0）后的回蓝闪耀剩余秒数（无闪耀时为 0） */
  readonly eRefundFlashRemainingSeconds?: number;
}

export interface StarsparkPlayBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface StarsparkQPreview {
  readonly center: Vec2;
  readonly baseRadius: number;
  readonly effectiveRadius: number;
  readonly willExpand: boolean;
  readonly hitTargetIds: readonly EntityId[];
  /** 命中后将达到 3 层「星灼」（具备 140 码「余烬星链」殉爆条件）的目标 ID */
  readonly chainPrimedTargetIds: readonly EntityId[];
  /** 命中范围内敌军结算后的预计星灼层数（1..3） */
  readonly projectedStacksByTarget: Readonly<Record<number, number>>;
  readonly expectedDamage: number;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface StarsparkWPreview {
  readonly startPos: Vec2;
  readonly endPos: Vec2;
  readonly aimDir: Vec2;
  readonly range: number;
  readonly halfWidth: number;
  readonly hitTargetIds: readonly EntityId[];
  /** 焦土瞬发首跳后即达到 3 层「星灼」（具备 140 码殉爆条件）的目标 ID */
  readonly willReachMaxBurnTargetIds: readonly EntityId[];
  readonly damagePerPulse: number;
  readonly totalTrailDamage: number;
  readonly durationSeconds: number;
  readonly slowPercent: number;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface StarsparkEPullPreview {
  readonly targetId: EntityId;
  readonly fromPos: Vec2;
  readonly toPos: Vec2;
}

export interface StarsparkEPreview {
  readonly center: Vec2;
  readonly range: number;
  readonly radius: number;
  readonly hitTargetIds: readonly EntityId[];
  readonly pullPreviews: readonly StarsparkEPullPreview[];
  /** 命中后将达到 3 层「星灼」（具备 140 码殉爆条件）的目标 ID */
  readonly willTriggerMaxBurnTargetIds: readonly EntityId[];
  readonly manaPerHit: number;
  readonly maxManaTargets: number;
  readonly expectedManaRefund: number;
  readonly expectedDamage: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface StarsparkRMiniMeteorPreview {
  readonly pos: Vec2;
  readonly radius: number;
  readonly hitTargetIds: readonly EntityId[];
}

export interface StarsparkRPreview {
  readonly center: Vec2;
  readonly range: number;
  readonly primaryRadius: number;
  readonly delaySeconds: number;
  readonly stunSeconds: number;
  readonly craterDurationSeconds: number;
  readonly primaryHitTargetIds: readonly EntityId[];
  readonly miniMeteors: readonly StarsparkRMiniMeteorPreview[];
  readonly totalUniqueHitTargetIds: readonly EntityId[];
  /** 陨星主爆（直接满 3 层）或小星陨叠满 3 层后具备 140 码殉爆条件的目标 ID */
  readonly chainPrimedTargetIds: readonly EntityId[];
  readonly primaryDamage: number;
  readonly miniMeteorDamage: number;
  readonly craterTotalDamage: number;
  readonly spawnsMiniMeteors: boolean;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export function createStarsparkRuntimeState(): StarsparkRuntimeState {
  return {
    burnTargets: new Map(),
    wSlowStatusByTarget: new Map(),
    pendingOrbs: [],
    trails: [],
    pendingMeteors: [],
    craters: [],
    activeChainDepth: 0,
    chainDetonationCount: 0,
    lastChainDetonationCount: 0,
    chainFlashTicks: 0,
    lastQExpanded: false,
    lastEManaRestored: 0,
    eRefundFlashTicks: 0,
    lastKnownTick: 0,
  };
}

export function snapshotStarsparkRuntime(
  state?: StarsparkRuntimeState,
  currentTick?: number,
): StarsparkHudSnapshot {
  if (!state) {
    return {
      burningEnemyCount: 0,
      maxStackEnemyCount: 0,
      pendingOrbCount: 0,
      activeTrailCount: 0,
      pendingMeteorCount: 0,
      activeCraterCount: 0,
      chainDetonationCount: 0,
      lastQExpanded: false,
      lastEManaRestored: 0,
      burnStacksByTarget: {},
      lastChainDetonationCount: 0,
      chainFlashRemainingSeconds: 0,
      activeMeteorCountdownSeconds: 0,
      activeTrailRemainingSeconds: 0,
      activeCraterRemainingSeconds: 0,
      eRefundFlashRemainingSeconds: 0,
    };
  }
  const refTick =
    typeof currentTick === 'number' && Number.isFinite(currentTick)
      ? currentTick
      : state.lastKnownTick;
  let burningEnemyCount = 0;
  let maxStackEnemyCount = 0;
  const burnStacksByTarget: Record<number, number> = {};
  for (const [targetId, entry] of state.burnTargets) {
    if (entry.expiresTick >= refTick && entry.stacks > 0) {
      burningEnemyCount += 1;
      burnStacksByTarget[targetId] = entry.stacks;
      if (entry.stacks >= STARSPARK_MAX_BURN_STACKS) {
        maxStackEnemyCount += 1;
      }
    }
  }

  let minPrimaryMeteorTicks = Number.POSITIVE_INFINITY;
  for (const meteor of state.pendingMeteors) {
    if (meteor.isPrimary) {
      const rem = Math.max(0, meteor.impactTick - refTick);
      if (rem < minPrimaryMeteorTicks) {
        minPrimaryMeteorTicks = rem;
      }
    }
  }
  const activeMeteorCountdownSeconds = Number.isFinite(minPrimaryMeteorTicks)
    ? Number((minPrimaryMeteorTicks / SIM_TICK_RATE).toFixed(2))
    : 0;

  let maxTrailTicks = 0;
  for (const trail of state.trails) {
    if (trail.pulsesRemaining > 0) {
      const endTick =
        trail.nextPulseTick + (trail.pulsesRemaining - 1) * STARSPARK_W_PULSE_INTERVAL_TICKS;
      const rem = Math.max(0, endTick - refTick);
      if (rem > maxTrailTicks) {
        maxTrailTicks = rem;
      }
    }
  }
  const activeTrailRemainingSeconds = Number((maxTrailTicks / SIM_TICK_RATE).toFixed(2));

  let maxCraterTicks = 0;
  for (const crater of state.craters) {
    if (crater.pulsesRemaining > 0) {
      const endTick =
        crater.nextPulseTick +
        (crater.pulsesRemaining - 1) * STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS;
      const rem = Math.max(0, endTick - refTick);
      if (rem > maxCraterTicks) {
        maxCraterTicks = rem;
      }
    }
  }
  const activeCraterRemainingSeconds = Number((maxCraterTicks / SIM_TICK_RATE).toFixed(2));

  return {
    burningEnemyCount,
    maxStackEnemyCount,
    pendingOrbCount: state.pendingOrbs.length,
    activeTrailCount: state.trails.length,
    pendingMeteorCount: state.pendingMeteors.length,
    activeCraterCount: state.craters.length,
    chainDetonationCount: state.chainDetonationCount,
    lastQExpanded: state.lastQExpanded,
    lastEManaRestored: state.lastEManaRestored,
    burnStacksByTarget,
    lastChainDetonationCount:
      safeNonNegative(state.chainFlashTicks) > 0
        ? safeNonNegative(state.lastChainDetonationCount)
        : 0,
    chainFlashRemainingSeconds: Number(
      (safeNonNegative(state.chainFlashTicks) / SIM_TICK_RATE).toFixed(2),
    ),
    activeMeteorCountdownSeconds,
    activeTrailRemainingSeconds,
    activeCraterRemainingSeconds,
    eRefundFlashRemainingSeconds: Number(
      (safeNonNegative(state.eRefundFlashTicks) / SIM_TICK_RATE).toFixed(2),
    ),
  };
}

function isUnitLiving(unit: UnitState): boolean {
  return unit.alive && Number.isFinite(unit.hp) && unit.hp > 0;
}

function isValidVec2(v?: Vec2): v is Vec2 {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function safeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function hasInvulnerableStatus(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0);
}

function clampToMap(pos: Vec2, mapWidth: number, mapHeight: number, pad = 16): Vec2 {
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  const safePadX = Math.min(safeNonNegative(pad), safeW * 0.5);
  const safePadY = Math.min(safeNonNegative(pad), safeH * 0.5);
  const safeX = Number.isFinite(pos.x) ? pos.x : safeW * 0.5;
  const safeY = Number.isFinite(pos.y) ? pos.y : safeH * 0.5;
  return {
    x: clamp(safeX, safePadX, safeW - safePadX),
    y: clamp(safeY, safePadY, safeH - safePadY),
  };
}

function clampPosToBounds(
  pos: Vec2,
  radius: number,
  mapWidth: number,
  mapHeight: number,
  playBounds?: StarsparkPlayBounds,
): Vec2 {
  const safeR = safeNonNegative(radius);
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  let minX = Math.min(safeR, safeW * 0.5);
  let maxX = Math.max(minX, safeW - safeR);
  let minY = Math.min(safeR, safeH * 0.5);
  let maxY = Math.max(minY, safeH - safeR);
  if (
    playBounds &&
    Number.isFinite(playBounds.minX) &&
    Number.isFinite(playBounds.maxX) &&
    Number.isFinite(playBounds.minY) &&
    Number.isFinite(playBounds.maxY)
  ) {
    const bMinX = playBounds.minX + safeR;
    const bMaxX = playBounds.maxX - safeR;
    const bMinY = playBounds.minY + safeR;
    const bMaxY = playBounds.maxY - safeR;
    minX = bMinX <= bMaxX ? bMinX : (playBounds.minX + playBounds.maxX) * 0.5;
    maxX = bMinX <= bMaxX ? bMaxX : minX;
    minY = bMinY <= bMaxY ? bMinY : (playBounds.minY + playBounds.maxY) * 0.5;
    maxY = bMinY <= bMaxY ? bMaxY : minY;
  }
  const safeX = Number.isFinite(pos.x) ? pos.x : (minX + maxX) * 0.5;
  const safeY = Number.isFinite(pos.y) ? pos.y : (minY + maxY) * 0.5;
  return {
    x: clamp(safeX, minX, maxX),
    y: clamp(safeY, minY, maxY),
  };
}

function getPreviewBurnStacks(
  heroId: EntityId,
  unit: UnitState,
  burnStacksByTarget?: Readonly<Record<number, number>>,
): number {
  const fromSnap = burnStacksByTarget?.[unit.id];
  if (typeof fromSnap === 'number' && Number.isFinite(fromSnap) && fromSnap > 0) {
    return clamp(Math.round(fromSnap), 0, STARSPARK_MAX_BURN_STACKS);
  }
  if (
    unit.statuses.some((s) => s.kind === 'burn' && s.sourceId === heroId && s.remainingTicks > 0)
  ) {
    return 1;
  }
  return 0;
}

function hasControlLock(hero: UnitState): boolean {
  return hero.statuses.some(
    (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
  );
}

function isSkillReady(hero: UnitState, slot: SkillSlot): boolean {
  return (hero.skillCooldownTicks?.[slot] ?? 0) <= 0;
}

function setSkillCooldown(hero: UnitState, slot: SkillSlot, ticks: number): void {
  if (!hero.skillCooldownTicks) {
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
  }
  hero.skillCooldownTicks[slot] = Math.max(0, Math.round(ticks));
}

function normalizeDir(dx: number, dy: number, fallbackFacing: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (Number.isFinite(len) && len > 1e-5) {
    return { x: dx / len, y: dy / len };
  }
  const safeFacing = Number.isFinite(fallbackFacing) ? fallbackFacing : -Math.PI / 2;
  return { x: Math.cos(safeFacing), y: Math.sin(safeFacing) };
}

function clampPointInRange(origin: Vec2, target: Vec2, maxRange: number): Vec2 {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist <= maxRange) {
    return { x: target.x, y: target.y };
  }
  return {
    x: origin.x + (dx / dist) * maxRange,
    y: origin.y + (dy / dist) * maxRange,
  };
}

function displaceUnitSafe(ctx: SimContext, unit: UnitState, delta: Vec2): void {
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
    return;
  }
  if (typeof ctx.displaceUnit === 'function') {
    ctx.displaceUnit(unit.id, delta);
    return;
  }
  const pad = Math.max(12, unit.radius);
  unit.pos.x = clamp(unit.pos.x + delta.x, pad, ctx.world.mapWidth - pad);
  unit.pos.y = clamp(unit.pos.y + delta.y, pad, ctx.world.mapHeight - pad);
}

function distancePointToSegment(p: Vec2, a: Vec2, b: Vec2): { dist: number; t: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq <= 1e-6) {
    return { dist: Math.hypot(p.x - a.x, p.y - a.y), t: 0 };
  }
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / abLenSq, 0, 1);
  const cx = a.x + abx * t;
  const cy = a.y + aby * t;
  return { dist: Math.hypot(p.x - cx, p.y - cy), t };
}

function getBurnStacksForTarget(
  state: StarsparkRuntimeState,
  target: UnitState,
  heroId: EntityId,
  nowTick: number,
): number {
  const entry = state.burnTargets.get(target.id);
  if (entry && entry.expiresTick >= nowTick) {
    return entry.stacks;
  }
  if (target.statuses.some((s) => s.kind === 'burn' && s.sourceId === heroId && s.remainingTicks > 0)) {
    return 1;
  }
  return 0;
}

/**
 * 星火术士地面指向技能唯一事实源落点解析（sim 实算与 UI 预览共享）：
 * 1) 传入有效 `targetPos` 时按 `maxRange` 与地图边界裁剪；
 * 2) 未传 `targetPos` 时优先锁定圆心距 `<= maxRange` 内最近存活敌军（与 `SimWorld.getUnitsInRadius(hero.pos, maxRange)` 100% 等价）；
 * 3) 射程内无敌军时沿面朝方向取 `0.7 * maxRange`。
 */
export function resolveStarsparkAimPoint(
  hero: UnitState,
  units: readonly UnitState[],
  maxRange: number,
  mapWidth = 1200,
  mapHeight = 1800,
  targetPos?: Vec2,
): Vec2 {
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  const safeRange = safeNonNegative(maxRange);
  const originValid = isValidVec2(hero.pos);
  const safeOrigin: Vec2 = originValid ? hero.pos : { x: safeW * 0.5, y: safeH * 0.5 };

  if (isValidVec2(targetPos)) {
    const clampedRange = clampPointInRange(safeOrigin, targetPos, safeRange);
    return clampToMap(clampedRange, safeW, safeH, 16);
  }
  if (originValid) {
    const nearest = units
      .filter(
        (u) =>
          isUnitLiving(u) &&
          u.team !== hero.team &&
          isValidVec2(u.pos) &&
          !shouldSkipDormantNeutralBeast(hero, u, { isSelfCenteredAoe: true }) &&
          Math.hypot(u.pos.x - safeOrigin.x, u.pos.y - safeOrigin.y) <= safeRange,
      )
      .sort((a, b) => {
        const da = Math.hypot(a.pos.x - safeOrigin.x, a.pos.y - safeOrigin.y);
        const db = Math.hypot(b.pos.x - safeOrigin.x, b.pos.y - safeOrigin.y);
        if (Math.abs(da - db) > 1e-4) return da - db;
        return a.id - b.id;
      })[0];
    if (nearest) {
      return clampToMap(nearest.pos, safeW, safeH, 16);
    }
  }
  const dir = normalizeDir(0, 0, hero.facing);
  return clampToMap(
    {
      x: safeOrigin.x + dir.x * (safeRange * 0.7),
      y: safeOrigin.y + dir.y * (safeRange * 0.7),
    },
    safeW,
    safeH,
    16,
  );
}

/**
 * 计算星火术士 Q「星弧爆裂」的实时落点与扩爆预判（115 码 vs 命中已灼烧目标扩至 140 码，
 * 以及命中后将达到 3 层「星灼」触发 140 码殉爆的目标列表），与 `resolveAimPoint` / `resolvePendingOrb` 1:1 对齐。
 */
export function computeStarsparkQPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  burnStacksByTarget?: Readonly<Record<number, number>>,
): StarsparkQPreview {
  const def = getHeroDefinition('starspark');
  const skill = def.skills.Q;
  const level = sanitizeHeroLevel(hero.level);
  const rank = getHeroSkillRankAtLevel('Q', level);
  const effectiveIdx = clamp(rank - 1, 0, skill.maxRank - 1);
  const safeAp = safeNonNegative(hero.abilityPower);
  const expectedDamage = (skill.baseValues[effectiveIdx] ?? 49) + (skill.apRatio ?? 0.39) * safeAp;
  const originValid = isValidVec2(hero.pos);
  const blockedByControl = hasControlLock(hero);
  const canCast = isUnitLiving(hero) && originValid && rank > 0 && !blockedByControl;
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  const center = resolveStarsparkAimPoint(
    hero,
    units,
    STARSPARK_Q_RANGE,
    safeW,
    safeH,
    targetPos,
  );

  if (!originValid) {
    return {
      center,
      baseRadius: STARSPARK_Q_BASE_RADIUS,
      effectiveRadius: STARSPARK_Q_BASE_RADIUS,
      willExpand: false,
      hitTargetIds: [],
      chainPrimedTargetIds: [],
      projectedStacksByTarget: {},
      expectedDamage,
      blockedByControl,
      canCast: false,
    };
  }

  const enemies = units.filter(
    (u) =>
      isUnitLiving(u) &&
      u.team !== hero.team &&
      isValidVec2(u.pos) &&
      !hasInvulnerableStatus(u) &&
      !shouldSkipDormantNeutralBeast(hero, u),
  );
  const willExpand = enemies.some(
    (u) =>
      Math.hypot(u.pos.x - center.x, u.pos.y - center.y) <=
        STARSPARK_Q_BASE_RADIUS + safeNonNegative(u.radius) &&
      getPreviewBurnStacks(hero.id, u, burnStacksByTarget) > 0,
  );
  const effectiveRadius = willExpand ? STARSPARK_Q_EXPANDED_RADIUS : STARSPARK_Q_BASE_RADIUS;

  const hitTargets = enemies
    .filter(
      (u) =>
        Math.hypot(u.pos.x - center.x, u.pos.y - center.y) <=
        effectiveRadius + safeNonNegative(u.radius),
    )
    .sort((a, b) => a.id - b.id);

  const hitTargetIds: EntityId[] = [];
  const chainPrimedTargetIds: EntityId[] = [];
  const projectedStacksByTarget: Record<number, number> = {};

  for (const enemy of hitTargets) {
    hitTargetIds.push(enemy.id);
    const projected = clamp(
      getPreviewBurnStacks(hero.id, enemy, burnStacksByTarget) + 1,
      1,
      STARSPARK_MAX_BURN_STACKS,
    );
    projectedStacksByTarget[enemy.id] = projected;
    if (projected >= STARSPARK_MAX_BURN_STACKS) {
      chainPrimedTargetIds.push(enemy.id);
    }
  }

  return {
    center,
    baseRadius: STARSPARK_Q_BASE_RADIUS,
    effectiveRadius,
    willExpand,
    hitTargetIds,
    chainPrimedTargetIds,
    projectedStacksByTarget,
    expectedDamage,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算星火术士 W(F)「炽焰星轨」400×120 焦土带走廊、命中目标、首跳达 3 层星灼目标与 7 跳伤害预览（与实算 1:1 对齐）。
 */
export function computeStarsparkWPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  burnStacksByTarget?: Readonly<Record<number, number>>,
): StarsparkWPreview {
  const def = getHeroDefinition('starspark');
  const skill = def.skills.W;
  const level = sanitizeHeroLevel(hero.level);
  const rank = getHeroSkillRankAtLevel('W', level);
  const effectiveIdx = clamp(rank - 1, 0, skill.maxRank - 1);
  const originValid = isValidVec2(hero.pos);
  const blockedByControl = hasControlLock(hero);
  const canCast = isUnitLiving(hero) && originValid && rank > 0 && !blockedByControl;
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  const startPos: Vec2 = originValid ? { x: hero.pos.x, y: hero.pos.y } : { x: 0, y: 0 };
  const aimPoint = resolveStarsparkAimPoint(
    hero,
    units,
    STARSPARK_W_RANGE,
    safeW,
    safeH,
    targetPos,
  );
  const aimDir = originValid
    ? normalizeDir(aimPoint.x - startPos.x, aimPoint.y - startPos.y, hero.facing)
    : normalizeDir(0, 0, hero.facing);
  const endPos = clampToMap(
    {
      x: startPos.x + aimDir.x * STARSPARK_W_RANGE,
      y: startPos.y + aimDir.y * STARSPARK_W_RANGE,
    },
    safeW,
    safeH,
    16,
  );

  const safeAp = safeNonNegative(hero.abilityPower);
  const totalTrailDamage =
    (skill.baseValues[effectiveIdx] ?? 55) + (skill.apRatio ?? 0.37) * safeAp;
  const damagePerPulse = totalTrailDamage / STARSPARK_W_TOTAL_PULSES;
  const durationSeconds = skill.duration?.[effectiveIdx] ?? STARSPARK_W_DURATION_TICKS / SIM_TICK_RATE;

  const hitTargetIds: EntityId[] = [];
  const willReachMaxBurnTargetIds: EntityId[] = [];

  if (originValid) {
    const enemies = units
      .filter(
        (u) =>
          isUnitLiving(u) &&
          u.team !== hero.team &&
          isValidVec2(u.pos) &&
          !hasInvulnerableStatus(u) &&
          !shouldSkipDormantNeutralBeast(hero, u),
      )
      .sort((a, b) => a.id - b.id);

    for (const enemy of enemies) {
      const { dist } = distancePointToSegment(enemy.pos, startPos, endPos);
      if (!Number.isFinite(dist) || dist > STARSPARK_W_HALF_WIDTH + safeNonNegative(enemy.radius)) {
        continue;
      }
      hitTargetIds.push(enemy.id);
      if (
        getPreviewBurnStacks(hero.id, enemy, burnStacksByTarget) + 1 >=
        STARSPARK_MAX_BURN_STACKS
      ) {
        willReachMaxBurnTargetIds.push(enemy.id);
      }
    }
  }

  return {
    startPos,
    endPos,
    aimDir,
    range: STARSPARK_W_RANGE,
    halfWidth: STARSPARK_W_HALF_WIDTH,
    hitTargetIds,
    willReachMaxBurnTargetIds,
    damagePerPulse,
    totalTrailDamage,
    durationSeconds,
    slowPercent: Math.round(STARSPARK_W_SLOW_MAGNITUDE * 100),
    blockedByControl,
    canCast,
  };
}

/**
 * 计算星火术士 E「聚星折跃」360 码内 165 码引力星涡落点、牵引位移预览（含 playBounds 裁剪，首领/巨兽/防御塔免疫）、
 * 3 层星灼达标目标及上限 5 敌的精准回蓝预览（与实算 1:1 对齐）。
 */
export function computeStarsparkEPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  playBounds?: StarsparkPlayBounds,
  burnStacksByTarget?: Readonly<Record<number, number>>,
): StarsparkEPreview {
  const def = getHeroDefinition('starspark');
  const skill = def.skills.E;
  const level = sanitizeHeroLevel(hero.level);
  const rank = getHeroSkillRankAtLevel('E', level);
  const unlocked = rank > 0;
  const effectiveIdx = clamp(rank - 1, 0, skill.maxRank - 1);
  const originValid = isValidVec2(hero.pos);
  const blockedByControl = hasControlLock(hero);
  const canCast = isUnitLiving(hero) && originValid && unlocked && !blockedByControl;
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  const center = resolveStarsparkAimPoint(
    hero,
    units,
    STARSPARK_E_RANGE,
    safeW,
    safeH,
    targetPos,
  );

  const safeAp = safeNonNegative(hero.abilityPower);
  const expectedDamage =
    (skill.baseValues[effectiveIdx] ?? 56) + (skill.apRatio ?? 0.34) * safeAp;
  const manaPerHit = STARSPARK_E_MANA_PER_HIT[effectiveIdx] ?? STARSPARK_E_MANA_PER_HIT[0]!;

  const hitTargetIds: EntityId[] = [];
  const pullPreviews: StarsparkEPullPreview[] = [];
  const willTriggerMaxBurnTargetIds: EntityId[] = [];

  if (originValid) {
    const enemies = units
      .filter(
        (u) =>
          isUnitLiving(u) &&
          u.team !== hero.team &&
          isValidVec2(u.pos) &&
          !hasInvulnerableStatus(u) &&
          !shouldSkipDormantNeutralBeast(hero, u) &&
          Math.hypot(u.pos.x - center.x, u.pos.y - center.y) <=
            STARSPARK_E_RADIUS + safeNonNegative(u.radius),
      )
      .sort((a, b) => a.id - b.id);

    for (const enemy of enemies) {
      hitTargetIds.push(enemy.id);
      if (
        getPreviewBurnStacks(hero.id, enemy, burnStacksByTarget) + 1 >=
        STARSPARK_MAX_BURN_STACKS
      ) {
        willTriggerMaxBurnTargetIds.push(enemy.id);
      }
      if (
        enemy.kind !== 'boss' &&
        enemy.kind !== 'beast' &&
        enemy.kind !== 'tower' &&
        enemy.kind !== 'beacon'
      ) {
        const toCenterX = center.x - enemy.pos.x;
        const toCenterY = center.y - enemy.pos.y;
        const dist = Math.hypot(toCenterX, toCenterY);
        let toPos: Vec2 = { x: enemy.pos.x, y: enemy.pos.y };
        if (Number.isFinite(dist) && dist > 10) {
          const pullDist = Math.min(STARSPARK_E_PULL_MAX_DISTANCE, dist * STARSPARK_E_PULL_RATIO);
          toPos = clampPosToBounds(
            {
              x: enemy.pos.x + (toCenterX / dist) * pullDist,
              y: enemy.pos.y + (toCenterY / dist) * pullDist,
            },
            enemy.radius,
            safeW,
            safeH,
            playBounds,
          );
        }
        pullPreviews.push({
          targetId: enemy.id,
          fromPos: { x: enemy.pos.x, y: enemy.pos.y },
          toPos,
        });
      }
    }
  }

  const expectedManaRefund = Math.min(STARSPARK_E_MANA_MAX_TARGETS, hitTargetIds.length) * manaPerHit;

  return {
    center,
    range: STARSPARK_E_RANGE,
    radius: STARSPARK_E_RADIUS,
    hitTargetIds,
    pullPreviews,
    willTriggerMaxBurnTargetIds,
    manaPerHit,
    maxManaTargets: STARSPARK_E_MANA_MAX_TARGETS,
    expectedManaRefund,
    expectedDamage,
    unlocked,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算星火术士 R「陨星天坠」460 码主陨星（210 码、0.85s 预警、0.75s 眩晕、2s 灼烧陨坑）与 12 级 3 颗确定性小星陨
 * （0° / 120° / 240° 偏移 145 码、半径 105 码）的落点与命中伤害预览（与实算 1:1 对齐）。
 */
export function computeStarsparkRPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  burnStacksByTarget?: Readonly<Record<number, number>>,
): StarsparkRPreview {
  const def = getHeroDefinition('starspark');
  const skill = def.skills.R;
  const level = sanitizeHeroLevel(hero.level);
  const rank = getHeroSkillRankAtLevel('R', level);
  const unlocked = rank > 0;
  const effectiveIdx = clamp(rank - 1, 0, skill.maxRank - 1);
  const originValid = isValidVec2(hero.pos);
  const blockedByControl = hasControlLock(hero);
  const canCast = isUnitLiving(hero) && originValid && unlocked && !blockedByControl;
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  const center = resolveStarsparkAimPoint(
    hero,
    units,
    STARSPARK_R_RANGE,
    safeW,
    safeH,
    targetPos,
  );

  const safeAp = safeNonNegative(hero.abilityPower);
  const primaryDamage =
    (skill.baseValues[effectiveIdx] ?? 180) + (skill.apRatio ?? 0.66) * safeAp;
  const spawnsMiniMeteors = rank >= 2;
  const miniMeteorDamage = spawnsMiniMeteors
    ? primaryDamage * STARSPARK_R_MINI_METEOR_DAMAGE_RATIO
    : 0;
  const craterPulses = Math.floor(
    STARSPARK_R_CRATER_DURATION_TICKS / STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
  );
  const craterDamagePerPulse =
    STARSPARK_R_CRATER_PULSE_BASE + STARSPARK_R_CRATER_PULSE_AP_RATIO * safeAp;
  const craterTotalDamage = craterDamagePerPulse * craterPulses;

  const eligibleEnemies = originValid
    ? units
        .filter(
          (u) =>
            isUnitLiving(u) &&
            u.team !== hero.team &&
            isValidVec2(u.pos) &&
            !hasInvulnerableStatus(u) &&
            !shouldSkipDormantNeutralBeast(hero, u),
        )
        .sort((a, b) => a.id - b.id)
    : [];

  const primaryHitSet = new Set<EntityId>();
  const primaryHitTargetIds: EntityId[] = [];
  const uniqueHitSet = new Set<EntityId>();
  const miniHitCountByTarget = new Map<EntityId, number>();

  for (const enemy of eligibleEnemies) {
    const dist = Math.hypot(enemy.pos.x - center.x, enemy.pos.y - center.y);
    if (Number.isFinite(dist) && dist <= STARSPARK_R_RADIUS + safeNonNegative(enemy.radius)) {
      primaryHitTargetIds.push(enemy.id);
      primaryHitSet.add(enemy.id);
      uniqueHitSet.add(enemy.id);
    }
  }

  const miniMeteors: StarsparkRMiniMeteorPreview[] = [];
  if (spawnsMiniMeteors) {
    for (let k = 0; k < STARSPARK_R_MINI_METEOR_COUNT; k += 1) {
      const angle = (k * Math.PI * 2) / STARSPARK_R_MINI_METEOR_COUNT;
      const miniPos = clampToMap(
        {
          x: center.x + Math.cos(angle) * STARSPARK_R_MINI_METEOR_OFFSET,
          y: center.y + Math.sin(angle) * STARSPARK_R_MINI_METEOR_OFFSET,
        },
        safeW,
        safeH,
        24,
      );
      const miniHitTargetIds: EntityId[] = [];
      for (const enemy of eligibleEnemies) {
        const dist = Math.hypot(enemy.pos.x - miniPos.x, enemy.pos.y - miniPos.y);
        if (
          Number.isFinite(dist) &&
          dist <= STARSPARK_R_MINI_METEOR_RADIUS + safeNonNegative(enemy.radius)
        ) {
          miniHitTargetIds.push(enemy.id);
          uniqueHitSet.add(enemy.id);
          miniHitCountByTarget.set(enemy.id, (miniHitCountByTarget.get(enemy.id) ?? 0) + 1);
        }
      }
      miniMeteors.push({
        pos: miniPos,
        radius: STARSPARK_R_MINI_METEOR_RADIUS,
        hitTargetIds: miniHitTargetIds,
      });
    }
  }

  const totalUniqueHitTargetIds = Array.from(uniqueHitSet).sort((a, b) => a - b);
  const chainPrimedTargetIds: EntityId[] = [];
  for (const enemy of eligibleEnemies) {
    if (!uniqueHitSet.has(enemy.id)) {
      continue;
    }
    if (primaryHitSet.has(enemy.id)) {
      chainPrimedTargetIds.push(enemy.id);
      continue;
    }
    const miniHits = miniHitCountByTarget.get(enemy.id) ?? 0;
    if (
      miniHits > 0 &&
      getPreviewBurnStacks(hero.id, enemy, burnStacksByTarget) + miniHits >=
        STARSPARK_MAX_BURN_STACKS
    ) {
      chainPrimedTargetIds.push(enemy.id);
    }
  }

  return {
    center,
    range: STARSPARK_R_RANGE,
    primaryRadius: STARSPARK_R_RADIUS,
    delaySeconds: Number((STARSPARK_R_DELAY_TICKS / SIM_TICK_RATE).toFixed(2)),
    stunSeconds: Number((STARSPARK_R_STUN_TICKS / SIM_TICK_RATE).toFixed(2)),
    craterDurationSeconds: Number(
      (STARSPARK_R_CRATER_DURATION_TICKS / SIM_TICK_RATE).toFixed(2),
    ),
    primaryHitTargetIds,
    miniMeteors,
    totalUniqueHitTargetIds,
    chainPrimedTargetIds,
    primaryDamage,
    miniMeteorDamage,
    craterTotalDamage,
    spawnsMiniMeteors,
    unlocked,
    blockedByControl,
    canCast,
  };
}

function applyStarBurnStacks(
  ctx: SimContext,
  heroId: EntityId,
  target: UnitState,
  state: StarsparkRuntimeState,
  addStacks: number,
  heroLevel: number,
  heroAp: number,
  magicPen: number,
): number {
  if (!isUnitLiving(target)) {
    return 0;
  }
  const nowTick = ctx.world.tick;
  const prev = state.burnTargets.get(target.id);
  const activePrevStacks = prev && prev.expiresTick >= nowTick ? prev.stacks : 0;
  const nextStacks = clamp(activePrevStacks + Math.max(0, addStacks), 1, STARSPARK_MAX_BURN_STACKS);
  const safeHeroAp = safeNonNegative(heroAp);
  const totalBurnDps =
    nextStacks * (STARSPARK_BURN_DPS_PER_STACK_BASE + STARSPARK_BURN_DPS_PER_STACK_AP_RATIO * safeHeroAp);

  let burnStatusId = prev?.burnStatusId ?? null;
  let refreshed = false;
  if (burnStatusId !== null) {
    const existing = target.statuses.find((s) => s.id === burnStatusId && s.kind === 'burn');
    if (existing && existing.remainingTicks > 0) {
      existing.remainingTicks = Math.max(existing.remainingTicks, STARSPARK_BURN_DURATION_TICKS);
      existing.magnitude = totalBurnDps;
      refreshed = true;
    }
  }
  if (!refreshed) {
    const prevLen = target.statuses.length;
    ctx.applyStatus(target.id, {
      kind: 'burn',
      sourceId: heroId,
      remainingTicks: STARSPARK_BURN_DURATION_TICKS,
      magnitude: totalBurnDps,
    });
    burnStatusId = null;
    for (let i = target.statuses.length - 1; i >= prevLen; i -= 1) {
      const added = target.statuses[i];
      if (added && added.kind === 'burn' && added.sourceId === heroId) {
        burnStatusId = added.id;
        break;
      }
    }
  }

  state.burnTargets.set(target.id, {
    stacks: nextStacks,
    expiresTick: nowTick + STARSPARK_BURN_DURATION_TICKS,
    lastPos: { x: target.pos.x, y: target.pos.y },
    burnStatusId,
    magicPen,
    heroLevel,
    heroAp: safeHeroAp,
  });
  return nextStacks;
}

/**
 * 唯一幂等入口：消费 `state.burnTargets` 中的 3 层星灼目标并触发「余烬星链」140 码殉爆。
 * 无论死因来自技能直伤同步触发的 `onHeroKill`、技能内联补检、DoT 末跳，还是友军/塔击杀，
 * 每具尸体都严格至多引爆一次；超出 `STARSPARK_MAX_CHAIN_DEPTH` 也会消耗条目避免下帧重复引爆。
 */
function triggerStarChainDetonation(
  ctx: SimContext,
  hero: UnitState,
  victimId: EntityId,
  deathPos: Vec2,
  state: StarsparkRuntimeState,
): boolean {
  const liveEntry = state.burnTargets.get(victimId);
  if (!liveEntry) {
    return false;
  }
  // Always consume entry immediately (idempotency across inline + onHeroKill + tickStarspark + depth cap)
  state.burnTargets.delete(victimId);

  const nowTick = ctx.world.tick;
  if (liveEntry.expiresTick < nowTick || liveEntry.stacks < STARSPARK_MAX_BURN_STACKS) {
    return false;
  }
  if (state.activeChainDepth >= STARSPARK_MAX_CHAIN_DEPTH) {
    return false;
  }

  state.activeChainDepth += 1;
  try {
    state.chainDetonationCount += 1;
    if (isUnitLiving(hero)) {
      state.lastChainDetonationCount =
        state.chainFlashTicks > 0 ? state.lastChainDetonationCount + 1 : 1;
      state.chainFlashTicks = STARSPARK_CHAIN_FLASH_TICKS;
    }

    const chainDamage =
      STARSPARK_CHAIN_BASE_DAMAGE +
      STARSPARK_CHAIN_LEVEL_DAMAGE * liveEntry.heroLevel +
      STARSPARK_CHAIN_AP_RATIO * liveEntry.heroAp;

    const nearbyEnemies = ctx
      .getUnitsInRadius(deathPos, STARSPARK_CHAIN_DETONATE_RADIUS + 48)
      .filter(
        (u) =>
          isUnitLiving(u) &&
          u.team !== hero.team &&
          u.id !== victimId &&
          !shouldSkipDormantNeutralBeast(hero, u, { isPassiveAura: true }) &&
          Math.hypot(u.pos.x - deathPos.x, u.pos.y - deathPos.y) <=
            STARSPARK_CHAIN_DETONATE_RADIUS + u.radius,
      )
      .sort((a, b) => a.id - b.id);

    ctx.spawnZone({
      team: hero.team,
      sourceId: hero.id,
      pos: { x: deathPos.x, y: deathPos.y },
      radius: STARSPARK_CHAIN_DETONATE_RADIUS,
      remainingTicks: STARSPARK_CHAIN_VFX_TICKS,
      totalTicks: STARSPARK_CHAIN_VFX_TICKS,
      color: STARSPARK_ACCENT_COLOR,
      isDangerToPlayer: false,
      label: '余烬星链',
    });

    const cascadeDeaths: Array<{ id: EntityId; pos: Vec2 }> = [];
    for (const enemy of nearbyEnemies) {
      commitStarsparkHit(
        ctx,
        hero,
        enemy,
        state,
        {
          sourceId: hero.id,
          targetId: enemy.id,
          amount: chainDamage,
          damageType: 'magic',
          magicPen: liveEntry.magicPen,
          sourceKind: 'skill',
          originPos: deathPos,
        },
        1,
        liveEntry.heroLevel,
        liveEntry.heroAp,
        liveEntry.magicPen,
        cascadeDeaths,
      );
    }

    for (const dead of cascadeDeaths) {
      triggerStarChainDetonation(ctx, hero, dead.id, dead.pos, state);
    }
    return true;
  } finally {
    state.activeChainDepth -= 1;
  }
}

/**
 * 统一以 `ctx.applyDamage(...) > 0` 为前提结算星火技能命中后的「星灼」叠层与 3 层致死连锁殉爆，
 * 避免 345px 外休眠夜幕巨兽、归巢无敌巨兽或无敌单位在零伤害时写入本地灼烧缓存或计入命中回蓝。
 */
function commitStarsparkHit(
  ctx: SimContext,
  hero: UnitState,
  enemy: UnitState,
  state: StarsparkRuntimeState,
  damageReq: DamageRequest,
  addStacks: number,
  heroLevel: number,
  heroAp: number,
  magicPen: number,
  deferCascade?: Array<{ id: EntityId; pos: Vec2 }>,
): boolean {
  if (!isUnitLiving(enemy)) {
    return false;
  }
  const nowTick = ctx.world.tick;
  const prevStacks = getBurnStacksForTarget(state, enemy, hero.id, nowTick);
  const enemyPos = { x: enemy.pos.x, y: enemy.pos.y };
  const dealt = ctx.applyDamage(damageReq);
  if (dealt <= 0) {
    return false;
  }
  if (isUnitLiving(enemy)) {
    applyStarBurnStacks(ctx, hero.id, enemy, state, addStacks, heroLevel, heroAp, magicPen);
    return true;
  }
  const finalStacks = clamp(prevStacks + Math.max(0, addStacks), 1, STARSPARK_MAX_BURN_STACKS);
  if (prevStacks < STARSPARK_MAX_BURN_STACKS && finalStacks >= STARSPARK_MAX_BURN_STACKS) {
    state.burnTargets.set(enemy.id, {
      stacks: finalStacks,
      expiresTick: nowTick + STARSPARK_BURN_DURATION_TICKS,
      lastPos: enemyPos,
      burnStatusId: null,
      magicPen,
      heroLevel,
      heroAp: safeNonNegative(heroAp),
    });
  } else if (finalStacks < STARSPARK_MAX_BURN_STACKS) {
    state.burnTargets.delete(enemy.id);
  }
  if (state.burnTargets.has(enemy.id)) {
    if (deferCascade) {
      deferCascade.push({ id: enemy.id, pos: enemyPos });
    } else {
      triggerStarChainDetonation(ctx, hero, enemy.id, enemyPos, state);
    }
  }
  return true;
}

/**
 * 击杀回调入口（涵盖直伤、末跳 DoT、及任意友军/防御塔击杀 3 层星灼目标的情况）。
 */
export function onStarsparkVictimDied(
  ctx: SimContext,
  hero: UnitState,
  victim: UnitState,
  state: StarsparkRuntimeState,
): boolean {
  if (victim.team === hero.team) {
    return false;
  }
  return triggerStarChainDetonation(
    ctx,
    hero,
    victim.id,
    { x: victim.pos.x, y: victim.pos.y },
    state,
  );
}

function resolvePendingOrb(
  ctx: SimContext,
  hero: UnitState,
  orb: StarsparkPendingOrb,
  state: StarsparkRuntimeState,
): void {
  const nowTick = ctx.world.tick;
  const baseCandidates = ctx
    .getUnitsInRadius(orb.pos, STARSPARK_Q_BASE_RADIUS + 48)
    .filter(
      (u) =>
        isUnitLiving(u) &&
        u.team !== hero.team &&
        !hasInvulnerableStatus(u) &&
        !shouldSkipDormantNeutralBeast(hero, u) &&
        Math.hypot(u.pos.x - orb.pos.x, u.pos.y - orb.pos.y) <=
          STARSPARK_Q_BASE_RADIUS + u.radius,
    );

  const expanded = baseCandidates.some(
    (u) => getBurnStacksForTarget(state, u, hero.id, nowTick) > 0,
  );
  state.lastQExpanded = expanded;
  const effectiveRadius = expanded ? STARSPARK_Q_EXPANDED_RADIUS : STARSPARK_Q_BASE_RADIUS;

  const targets = ctx
    .getUnitsInRadius(orb.pos, effectiveRadius + 48)
    .filter(
      (u) =>
        isUnitLiving(u) &&
        u.team !== hero.team &&
        !hasInvulnerableStatus(u) &&
        !shouldSkipDormantNeutralBeast(hero, u) &&
        Math.hypot(u.pos.x - orb.pos.x, u.pos.y - orb.pos.y) <= effectiveRadius + u.radius,
    )
    .sort((a, b) => a.id - b.id);

  for (const enemy of targets) {
    commitStarsparkHit(
      ctx,
      hero,
      enemy,
      state,
      {
        sourceId: hero.id,
        targetId: enemy.id,
        amount: orb.damage,
        damageType: 'magic',
        magicPen: orb.magicPen,
        sourceKind: 'skill',
        originPos: orb.pos,
      },
      1,
      orb.heroLevel,
      orb.heroAp,
      orb.magicPen,
    );
  }

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: { x: orb.pos.x, y: orb.pos.y },
    radius: effectiveRadius,
    remainingTicks: STARSPARK_Q_VFX_TICKS,
    totalTicks: STARSPARK_Q_VFX_TICKS,
    color: expanded ? STARSPARK_ACCENT_COLOR : STARSPARK_SIGNATURE_COLOR,
    isDangerToPlayer: false,
    label: expanded ? '星弧扩爆' : '星弧爆裂',
  });
}

function pulseScorchedTrail(
  ctx: SimContext,
  hero: UnitState,
  trail: StarsparkTrail,
  state: StarsparkRuntimeState,
): void {
  const midPos: Vec2 = {
    x: (trail.start.x + trail.end.x) * 0.5,
    y: (trail.start.y + trail.end.y) * 0.5,
  };
  const searchRadius =
    Math.hypot(trail.end.x - trail.start.x, trail.end.y - trail.start.y) * 0.5 +
    STARSPARK_W_HALF_WIDTH +
    48;
  const enemies = ctx
    .getUnitsInRadius(midPos, searchRadius)
    .filter((u) => isUnitLiving(u) && u.team !== hero.team && !shouldSkipDormantNeutralBeast(hero, u))
    .sort((a, b) => a.id - b.id);

  // Add a fresh burn stack on every other pulse (0, 2, 4, 6 -> ramps smoothly 1->2->3); refresh every pulse
  const addStackThisPulse = trail.pulseIndex % 2 === 0 ? 1 : 0;

  for (const enemy of enemies) {
    if (!isUnitLiving(enemy)) {
      continue;
    }
    const { dist } = distancePointToSegment(enemy.pos, trail.start, trail.end);
    if (dist > STARSPARK_W_HALF_WIDTH + enemy.radius) {
      continue;
    }
    const hit = commitStarsparkHit(
      ctx,
      hero,
      enemy,
      state,
      {
        sourceId: hero.id,
        targetId: enemy.id,
        amount: trail.damagePerPulse,
        damageType: 'magic',
        magicPen: trail.magicPen,
        sourceKind: 'dot',
      },
      addStackThisPulse,
      trail.heroLevel,
      trail.heroAp,
      trail.magicPen,
    );
    if (!hit || !isUnitLiving(enemy)) {
      continue;
    }
    // 原地刷新 W 焦土减速状态，避免 36-tick 窗口每 30 tick 叠出多条 slow
    const prevSlowId = state.wSlowStatusByTarget.get(enemy.id);
    const existingSlow = prevSlowId
      ? enemy.statuses.find((s) => s.id === prevSlowId && s.kind === 'slow' && s.remainingTicks > 0)
      : undefined;
    if (existingSlow) {
      existingSlow.remainingTicks = Math.max(existingSlow.remainingTicks, STARSPARK_W_SLOW_TICKS);
      existingSlow.magnitude = Math.max(existingSlow.magnitude, STARSPARK_W_SLOW_MAGNITUDE);
    } else {
      const prevLen = enemy.statuses.length;
      ctx.applyStatus(enemy.id, {
        kind: 'slow',
        sourceId: hero.id,
        remainingTicks: STARSPARK_W_SLOW_TICKS,
        magnitude: STARSPARK_W_SLOW_MAGNITUDE,
      });
      for (let k = enemy.statuses.length - 1; k >= prevLen; k -= 1) {
        const added = enemy.statuses[k];
        if (added && added.kind === 'slow' && added.sourceId === hero.id) {
          state.wSlowStatusByTarget.set(enemy.id, added.id);
          break;
        }
      }
    }
  }
}

function resolveMeteorImpact(
  ctx: SimContext,
  hero: UnitState,
  meteor: StarsparkPendingMeteor,
  state: StarsparkRuntimeState,
): void {
  const targets = ctx
    .getUnitsInRadius(meteor.pos, meteor.radius + 48)
    .filter(
      (u) =>
        isUnitLiving(u) &&
        u.team !== hero.team &&
        !shouldSkipDormantNeutralBeast(hero, u) &&
        Math.hypot(u.pos.x - meteor.pos.x, u.pos.y - meteor.pos.y) <= meteor.radius + u.radius,
    )
    .sort((a, b) => a.id - b.id);

  for (const enemy of targets) {
    const hit = commitStarsparkHit(
      ctx,
      hero,
      enemy,
      state,
      {
        sourceId: hero.id,
        targetId: enemy.id,
        amount: meteor.damage,
        damageType: 'magic',
        magicPen: meteor.magicPen,
        sourceKind: 'skill',
        originPos: meteor.pos,
      },
      meteor.isPrimary ? STARSPARK_MAX_BURN_STACKS : 1,
      meteor.heroLevel,
      meteor.heroAp,
      meteor.magicPen,
    );
    if (hit && meteor.isPrimary && isUnitLiving(enemy)) {
      ctx.applyStatus(enemy.id, {
        kind: 'stun',
        sourceId: hero.id,
        remainingTicks: STARSPARK_R_STUN_TICKS,
        magnitude: 1,
      });
    }
  }

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: { x: meteor.pos.x, y: meteor.pos.y },
    radius: meteor.radius,
    remainingTicks: meteor.isPrimary ? STARSPARK_R_CRATER_DURATION_TICKS : 20,
    totalTicks: meteor.isPrimary ? STARSPARK_R_CRATER_DURATION_TICKS : 20,
    color: meteor.isPrimary ? STARSPARK_SIGNATURE_COLOR : STARSPARK_ACCENT_COLOR,
    isDangerToPlayer: false,
    label: meteor.isPrimary ? '陨星焦坑' : '小星陨',
  });

  if (meteor.isPrimary) {
    const craterDamagePerPulse =
      STARSPARK_R_CRATER_PULSE_BASE + STARSPARK_R_CRATER_PULSE_AP_RATIO * meteor.heroAp;
    state.craters.push({
      pos: { x: meteor.pos.x, y: meteor.pos.y },
      radius: meteor.radius,
      nextPulseTick: ctx.world.tick + STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
      pulsesRemaining: Math.floor(
        STARSPARK_R_CRATER_DURATION_TICKS / STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
      ),
      damagePerPulse: craterDamagePerPulse,
      magicPen: meteor.magicPen,
      heroLevel: meteor.heroLevel,
      heroAp: meteor.heroAp,
    });

    // Lv12 (Rank 2): scatter 3 deterministic mini-meteors around the main impact
    if (meteor.spawnMiniMeteors) {
      const miniDamage = meteor.damage * STARSPARK_R_MINI_METEOR_DAMAGE_RATIO;
      for (let k = 0; k < STARSPARK_R_MINI_METEOR_COUNT; k += 1) {
        const angle = (k * Math.PI * 2) / STARSPARK_R_MINI_METEOR_COUNT;
        const miniPos = clampToMap(
          {
            x: meteor.pos.x + Math.cos(angle) * STARSPARK_R_MINI_METEOR_OFFSET,
            y: meteor.pos.y + Math.sin(angle) * STARSPARK_R_MINI_METEOR_OFFSET,
          },
          ctx.world.mapWidth,
          ctx.world.mapHeight,
          24,
        );
        state.pendingMeteors.push({
          pos: miniPos,
          impactTick: ctx.world.tick + STARSPARK_R_MINI_METEOR_DELAY_TICKS,
          radius: STARSPARK_R_MINI_METEOR_RADIUS,
          damage: miniDamage,
          magicPen: meteor.magicPen,
          heroLevel: meteor.heroLevel,
          heroAp: meteor.heroAp,
          isPrimary: false,
          spawnMiniMeteors: false,
        });
        ctx.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: miniPos,
          radius: STARSPARK_R_MINI_METEOR_RADIUS,
          remainingTicks: STARSPARK_R_MINI_METEOR_DELAY_TICKS,
          totalTicks: STARSPARK_R_MINI_METEOR_DELAY_TICKS,
          color: STARSPARK_ACCENT_COLOR,
          isDangerToPlayer: false,
          label: '小星陨预警',
        });
      }
    }
  }
}

/**
 * 60Hz 每帧驱动：结算延迟星核 Q、焦土星轨 W、陨星/小星陨 R、陨坑持续灼烧，
 * 并检测任意来源击杀的 3 层「星灼」目标触发「余烬星链」连锁殉爆。
 */
export function tickStarspark(
  ctx: SimContext,
  hero: UnitState,
  state: StarsparkRuntimeState,
): void {
  const nowTick = ctx.world.tick;
  state.lastKnownTick = nowTick;

  // 0) Decrement transient HUD flash counters BEFORE resolving chains/orbs/trails/meteors/craters
  //    so any newly triggered flash on this tick starts at exact full duration; clear flashes on hero death.
  if (!isUnitLiving(hero)) {
    state.chainFlashTicks = 0;
    state.lastChainDetonationCount = 0;
    state.eRefundFlashTicks = 0;
  } else {
    if (state.chainFlashTicks > 0) {
      state.chainFlashTicks -= 1;
      if (state.chainFlashTicks === 0) {
        state.lastChainDetonationCount = 0;
      }
    }
    if (state.eRefundFlashTicks > 0) {
      state.eRefundFlashTicks -= 1;
    }
  }

  // 1) Update cached positions of living burned enemies and catch any 3-stack deaths caused by DoT/towers/allies
  const newlyDeadChains: Array<{ id: EntityId; pos: Vec2 }> = [];
  for (const [targetId, entry] of state.burnTargets) {
    const unit = ctx.getUnit(targetId);
    if (!unit || !unit.alive) {
      if (entry.expiresTick >= nowTick && entry.stacks >= STARSPARK_MAX_BURN_STACKS) {
        newlyDeadChains.push({
          id: targetId,
          pos: unit ? { x: unit.pos.x, y: unit.pos.y } : { ...entry.lastPos },
        });
      } else {
        state.burnTargets.delete(targetId);
      }
    } else if (entry.expiresTick < nowTick) {
      state.burnTargets.delete(targetId);
    } else {
      entry.lastPos.x = unit.pos.x;
      entry.lastPos.y = unit.pos.y;
    }
  }
  for (const dead of newlyDeadChains) {
    triggerStarChainDetonation(ctx, hero, dead.id, dead.pos, state);
  }

  // 2) Resolve Q pending star orbs
  for (let i = state.pendingOrbs.length - 1; i >= 0; i -= 1) {
    const orb = state.pendingOrbs[i]!;
    if (nowTick >= orb.detonateTick) {
      state.pendingOrbs.splice(i, 1);
      resolvePendingOrb(ctx, hero, orb, state);
    }
  }

  // 3) Pulse W scorched star trails
  for (let i = state.trails.length - 1; i >= 0; i -= 1) {
    const trail = state.trails[i]!;
    if (nowTick >= trail.nextPulseTick && trail.pulsesRemaining > 0) {
      pulseScorchedTrail(ctx, hero, trail, state);
      trail.pulsesRemaining -= 1;
      trail.pulseIndex += 1;
      trail.nextPulseTick += STARSPARK_W_PULSE_INTERVAL_TICKS;
    }
    if (trail.pulsesRemaining <= 0) {
      state.trails.splice(i, 1);
    }
  }

  // 4) Resolve R primary & Lv12 mini-meteor impacts
  const impacted: StarsparkPendingMeteor[] = [];
  for (let i = state.pendingMeteors.length - 1; i >= 0; i -= 1) {
    const meteor = state.pendingMeteors[i]!;
    if (nowTick >= meteor.impactTick) {
      state.pendingMeteors.splice(i, 1);
      impacted.push(meteor);
    }
  }
  for (const meteor of impacted) {
    resolveMeteorImpact(ctx, hero, meteor, state);
  }

  // 5) Pulse R burning craters
  for (let i = state.craters.length - 1; i >= 0; i -= 1) {
    const crater = state.craters[i]!;
    if (nowTick >= crater.nextPulseTick && crater.pulsesRemaining > 0) {
      const enemies = ctx
        .getUnitsInRadius(crater.pos, crater.radius + 48)
        .filter(
          (u) =>
            isUnitLiving(u) &&
            u.team !== hero.team &&
            !shouldSkipDormantNeutralBeast(hero, u) &&
            Math.hypot(u.pos.x - crater.pos.x, u.pos.y - crater.pos.y) <= crater.radius + u.radius,
        )
        .sort((a, b) => a.id - b.id);
      for (const enemy of enemies) {
        commitStarsparkHit(
          ctx,
          hero,
          enemy,
          state,
          {
            sourceId: hero.id,
            targetId: enemy.id,
            amount: crater.damagePerPulse,
            damageType: 'magic',
            magicPen: crater.magicPen,
            sourceKind: 'dot',
          },
          0, // refresh duration while standing inside crater
          crater.heroLevel,
          crater.heroAp,
          crater.magicPen,
        );
      }
      crater.pulsesRemaining -= 1;
      crater.nextPulseTick += STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS;
    }
    if (crater.pulsesRemaining <= 0) {
      state.craters.splice(i, 1);
    }
  }
}

function resolveAimPoint(
  ctx: SimContext,
  hero: UnitState,
  maxRange: number,
  targetPos?: Vec2,
): Vec2 {
  const candidates = isValidVec2(targetPos) ? [] : ctx.getUnitsInRadius(hero.pos, maxRange);
  return resolveStarsparkAimPoint(
    hero,
    candidates,
    maxRange,
    ctx.world.mapWidth,
    ctx.world.mapHeight,
    targetPos,
  );
}

/**
 * 施放星火术士 Q / W(F) / E / R。严格对齐 src/data/heroes.ts L485-633。
 */
export function castStarsparkSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: StarsparkRuntimeState,
  cdr: number,
  magicPen: number,
  targetPos?: Vec2,
): boolean {
  if (!isUnitLiving(hero) || hasControlLock(hero)) {
    return false;
  }

  const def = getHeroDefinition('starspark');
  const skill = def.skills[slot];
  const level = sanitizeHeroLevel(hero.level);
  const rank = getHeroSkillRankAtLevel(slot, level);
  if (rank <= 0) {
    return false;
  }
  if (!isSkillReady(hero, slot)) {
    return false;
  }

  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const manaCost = skill.manaCost[idx] ?? 0;
  if (!Number.isFinite(hero.mana) || hero.mana < manaCost) {
    return false;
  }
  const cdSec = computeEffectiveCooldown(skill.cooldown[idx] ?? 1, cdr);
  const cdTicks = Math.max(1, Math.round(cdSec * SIM_TICK_RATE));
  const nowTick = ctx.world.tick;
  state.lastKnownTick = nowTick;
  const safeAp = safeNonNegative(hero.abilityPower);

  switch (slot) {
    case 'Q': {
      // 星弧爆裂：0.25s 延迟爆裂（115 码，命中已灼烧目标扩至 140 码）
      const aimPoint = resolveAimPoint(ctx, hero, STARSPARK_Q_RANGE, targetPos);
      const dir = normalizeDir(aimPoint.x - hero.pos.x, aimPoint.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'Q', cdTicks);

      const damage = (skill.baseValues[idx] ?? 49) + (skill.apRatio ?? 0.39) * safeAp;
      state.pendingOrbs.push({
        pos: aimPoint,
        detonateTick: nowTick + STARSPARK_Q_DELAY_TICKS,
        damage,
        magicPen,
        heroLevel: level,
        heroAp: safeAp,
      });

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: aimPoint,
        radius: STARSPARK_Q_BASE_RADIUS,
        remainingTicks: STARSPARK_Q_DELAY_TICKS,
        totalTicks: STARSPARK_Q_DELAY_TICKS,
        color: STARSPARK_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '星弧聚能',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'Q',
        pos: { x: hero.pos.x, y: hero.pos.y },
        targetPos: aimPoint,
      });
      return true;
    }

    case 'W': {
      // 炽焰星轨（F）：沿方向铺设 400×120 焦土带持续 3 秒，持续魔伤、叠星灼并减速 15%
      const aimPoint = resolveAimPoint(ctx, hero, STARSPARK_W_RANGE, targetPos);
      const dir = normalizeDir(aimPoint.x - hero.pos.x, aimPoint.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'W', cdTicks);

      const startPos = { x: hero.pos.x, y: hero.pos.y };
      const endPos = clampToMap(
        {
          x: startPos.x + dir.x * STARSPARK_W_RANGE,
          y: startPos.y + dir.y * STARSPARK_W_RANGE,
        },
        ctx.world.mapWidth,
        ctx.world.mapHeight,
        16,
      );
      const totalDamage =
        (skill.baseValues[idx] ?? 55) + (skill.apRatio ?? 0.37) * safeAp;
      const trail: StarsparkTrail = {
        start: startPos,
        end: endPos,
        nextPulseTick: nowTick + STARSPARK_W_PULSE_INTERVAL_TICKS,
        pulsesRemaining: STARSPARK_W_TOTAL_PULSES - 1,
        pulseIndex: 1,
        damagePerPulse: totalDamage / STARSPARK_W_TOTAL_PULSES,
        magicPen,
        heroLevel: level,
        heroAp: safeAp,
      };
      // Immediate pulse 0 so enemies standing on the scorched track feel instant impact & slow
      pulseScorchedTrail(ctx, hero, { ...trail, pulseIndex: 0 }, state);
      state.trails.push(trail);

      for (const distAlong of [75, 200, 325]) {
        const zonePos = clampToMap(
          {
            x: startPos.x + dir.x * distAlong,
            y: startPos.y + dir.y * distAlong,
          },
          ctx.world.mapWidth,
          ctx.world.mapHeight,
          16,
        );
        ctx.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: zonePos,
          radius: STARSPARK_W_HALF_WIDTH + 6,
          remainingTicks: STARSPARK_W_DURATION_TICKS,
          totalTicks: STARSPARK_W_DURATION_TICKS,
          color: STARSPARK_SIGNATURE_COLOR,
          isDangerToPlayer: false,
          label: '炽焰星轨',
        });
      }
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'W',
        pos: startPos,
        targetPos: endPos,
      });
      return true;
    }

    case 'E': {
      // 聚星折跃：360 码内唤出 165 码引力星涡拉向中心并造成魔伤，每拉中 1 敌回 10/15 蓝（上限 5 名）
      const vortexPos = resolveAimPoint(ctx, hero, STARSPARK_E_RANGE, targetPos);
      const dir = normalizeDir(vortexPos.x - hero.pos.x, vortexPos.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'E', cdTicks);

      const damage = (skill.baseValues[idx] ?? 56) + (skill.apRatio ?? 0.34) * safeAp;
      const enemies = ctx
        .getUnitsInRadius(vortexPos, STARSPARK_E_RADIUS + 48)
        .filter(
          (u) =>
            isUnitLiving(u) &&
            u.team !== hero.team &&
            !hasInvulnerableStatus(u) &&
            !shouldSkipDormantNeutralBeast(hero, u) &&
            Math.hypot(u.pos.x - vortexPos.x, u.pos.y - vortexPos.y) <=
              STARSPARK_E_RADIUS + u.radius,
        )
        .sort((a, b) => a.id - b.id);

      // Pass 1: gather all pullable enemies symmetrically BEFORE damage/chain-detonations resolve
      for (const enemy of enemies) {
        if (
          enemy.kind !== 'boss' &&
          enemy.kind !== 'beast' &&
          enemy.kind !== 'tower' &&
          enemy.kind !== 'beacon'
        ) {
          const toCenterX = vortexPos.x - enemy.pos.x;
          const toCenterY = vortexPos.y - enemy.pos.y;
          const dist = Math.hypot(toCenterX, toCenterY);
          if (dist > 10) {
            const pullDist = Math.min(STARSPARK_E_PULL_MAX_DISTANCE, dist * STARSPARK_E_PULL_RATIO);
            displaceUnitSafe(ctx, enemy, {
              x: (toCenterX / dist) * pullDist,
              y: (toCenterY / dist) * pullDist,
            });
          }
        }
      }

      // Pass 2: apply magic damage first and only count hits/burn/mana when damage lands (> 0),
      // while still crediting vortex targets slain mid-loop by an earlier synchronous chain detonation.
      let hitCount = 0;
      for (const enemy of enemies) {
        if (!isUnitLiving(enemy)) {
          hitCount += 1;
          continue;
        }
        const hit = commitStarsparkHit(
          ctx,
          hero,
          enemy,
          state,
          {
            sourceId: hero.id,
            targetId: enemy.id,
            amount: damage,
            damageType: 'magic',
            magicPen,
            sourceKind: 'skill',
            originPos: vortexPos,
          },
          1,
          level,
          safeAp,
          magicPen,
        );
        if (hit) {
          hitCount += 1;
        }
      }

      const manaPerHit = STARSPARK_E_MANA_PER_HIT[idx] ?? STARSPARK_E_MANA_PER_HIT[0]!;
      const manaGain = Math.min(STARSPARK_E_MANA_MAX_TARGETS, hitCount) * manaPerHit;
      const manaBefore = hero.mana;
      hero.mana = Math.min(hero.maxMana, hero.mana + manaGain);
      state.lastEManaRestored = Math.round(hero.mana - manaBefore);
      state.eRefundFlashTicks =
        state.lastEManaRestored > 0 ? STARSPARK_E_REFUND_FLASH_TICKS : 0;

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: vortexPos,
        radius: STARSPARK_E_RADIUS,
        remainingTicks: STARSPARK_E_VFX_TICKS,
        totalTicks: STARSPARK_E_VFX_TICKS,
        color: STARSPARK_ACCENT_COLOR,
        isDangerToPlayer: false,
        label: '聚星折跃',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'E',
        pos: { x: hero.pos.x, y: hero.pos.y },
        targetPos: vortexPos,
      });
      return true;
    }

    case 'R': {
      // 陨星天坠：0.85s 星图预警后砸落 210 码巨型陨星（魔伤 + 0.75s 眩晕 + 满 3 层星灼 + 2s 陨坑；12 级额外散落 3 颗小星陨）
      const impactPos = resolveAimPoint(ctx, hero, STARSPARK_R_RANGE, targetPos);
      const dir = normalizeDir(impactPos.x - hero.pos.x, impactPos.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'R', cdTicks);

      const damage = (skill.baseValues[idx] ?? 180) + (skill.apRatio ?? 0.66) * safeAp;
      state.pendingMeteors.push({
        pos: impactPos,
        impactTick: nowTick + STARSPARK_R_DELAY_TICKS,
        radius: STARSPARK_R_RADIUS,
        damage,
        magicPen,
        heroLevel: level,
        heroAp: safeAp,
        isPrimary: true,
        spawnMiniMeteors: rank >= 2,
      });

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: impactPos,
        radius: STARSPARK_R_RADIUS,
        remainingTicks: STARSPARK_R_DELAY_TICKS,
        totalTicks: STARSPARK_R_DELAY_TICKS,
        color: STARSPARK_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '陨星预警',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'R',
        pos: { x: hero.pos.x, y: hero.pos.y },
        targetPos: impactPos,
      });
      return true;
    }
  }
}
