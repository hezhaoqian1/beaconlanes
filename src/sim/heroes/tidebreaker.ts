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
import { calculateMitigatedDamage } from '../core/combat';
import {
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  heroHasItemPassive,
} from '../items/passives';
import {
  BLOOD_TIDE_HP_THRESHOLD,
  computeEffectiveCooldown,
  type ComputeHeroStatsOptions,
} from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel, syncHeroUnitStats } from './leveling';

// ── 断潮客（逆浪孤锋）核心机制常量（严格对齐 src/data/heroes.ts） ──────────
export const TIDEBREAKER_MAX_MISSING_HP_RATIO = 0.7;
export const TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO = 0.5; // 满层 +35% 全伤害
export const TIDEBREAKER_PASSIVE_AS_PER_MISSING_RATIO = 0.28; // 满层 +19.6% 攻速

export const TIDEBREAKER_Q_MIN_DASH_DISTANCE = 80;
export const TIDEBREAKER_Q_DASH_DISTANCE = 250;
export const TIDEBREAKER_Q_CAPSULE_HALF_WIDTH = 65; // width 130 / 2
export const TIDEBREAKER_Q_END_RADIUS = 135;
export const TIDEBREAKER_Q2_RADIUS = 145;
export const TIDEBREAKER_Q2_EXECUTE_HP_RATIO = 0.35;
export const TIDEBREAKER_Q2_EXECUTE_MULT = 1.3;
export const TIDEBREAKER_Q2_EXECUTE_VFX_TICKS = 14;
export const TIDEBREAKER_Q2_EXECUTE_FLASH_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 2.5s = 150 ticks

/**
 * 计算断潮客 Q1「踏浪斩」受光标距离控制的实际突进距离（[80, 250] 码）：
 * - 未传 targetPos 时按朝向满距突进 250 码；
 * - 传入合法 targetPos 时按目标距离截断在 [80, 250] 码之间，近身拼刀不再强行穿飞 190 码导致二段回潮斩与近战普攻双双空挥。
 */
export function resolveTidebreakerQDashDistance(
  hero: UnitState,
  targetPos?: Vec2,
): number {
  if (!targetPos || !Number.isFinite(targetPos.x) || !Number.isFinite(targetPos.y)) {
    return TIDEBREAKER_Q_DASH_DISTANCE;
  }
  const rawDist = Math.hypot(targetPos.x - hero.pos.x, targetPos.y - hero.pos.y);
  if (!Number.isFinite(rawDist)) {
    return TIDEBREAKER_Q_DASH_DISTANCE;
  }
  return Math.max(
    TIDEBREAKER_Q_MIN_DASH_DISTANCE,
    Math.min(TIDEBREAKER_Q_DASH_DISTANCE, rawDist),
  );
}

export const TIDEBREAKER_W_DR = 0.2;
export const TIDEBREAKER_W_RECORD_RATIO = 0.14;
export const TIDEBREAKER_W_HEAL_RATIO_BY_RANK: readonly number[] = Object.freeze([0.6, 0.8, 1.0]);
export const TIDEBREAKER_W_MAX_STORED_HP_RATIO = 0.6;
export const TIDEBREAKER_W_BURST_RADIUS = 190;
export const TIDEBREAKER_W_COUNTER_FLASH_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 2.5s = 150 ticks

export const TIDEBREAKER_E_RANGE = 380;
export const TIDEBREAKER_E_HALF_WIDTH = 35; // width 70 / 2
export const TIDEBREAKER_E_SLOW_BY_RANK: readonly number[] = Object.freeze([0.3, 0.4]);
export const TIDEBREAKER_E_SLOW_TICKS = 2 * SIM_TICK_RATE; // 120 ticks
export const TIDEBREAKER_E_MARK_TICKS = 3 * SIM_TICK_RATE; // 180 ticks
export const TIDEBREAKER_E_PULL_MAX_DISTANCE = 200;
export const TIDEBREAKER_E_MARK_HEAL_BASE = 3;
export const TIDEBREAKER_E_MARK_HEAL_HP_RATIO = 0.006;
export const TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS = Math.round(0.6 * SIM_TICK_RATE); // 0.6s = 36 ticks

export const TIDEBREAKER_R_RANGE = 620;
export const TIDEBREAKER_R_HALF_WIDTH = 82.5; // width 165 / 2
export const TIDEBREAKER_R_MAX_MISSING_BONUS = 0.3; // 与被动相加叠加（满损血总计 1 + 0.35 + 0.30 = 1.65x，防双乘区爆炸）
export const TIDEBREAKER_R_MULTI_TARGET_DECAY_PER_HIT = 0.12; // 每多命中 1 个目标衰减 12%
export const TIDEBREAKER_R_MULTI_TARGET_MIN_MULT = 0.55; // 多目标伤害衰减下限 55%
export const TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO = 0.35; // 对首领/夜幕巨兽按当前护盾 35% 削盾（不直接清空机制减伤）
export const TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS: readonly number[] = Object.freeze([320, 480]);
export const TIDEBREAKER_R_KILL_REFUND_PER_KILL = 0.06;
export const TIDEBREAKER_R_MAX_KILL_REFUND = 0.3;
export const TIDEBREAKER_R_BANNER_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks（大招斩杀返 CD 状态胶囊过期时长）
export const TIDEBREAKER_R_SHATTER_VFX_TICKS = 16;
export const TIDEBREAKER_R_SUMMARY_FLASH_TICKS = TIDEBREAKER_R_BANNER_TICKS; // 4.0s = 240 ticks（大招破盾/斩杀战报闪耀时长）
const BEAST_BUFF_DAMAGE_MULT = 1.18;

/**
 * 计算断潮客大招「沧海一断」沿兵线贯通命中第 hitIndex（0 起始）名敌人时的多目标伤害系数：
 * 首个目标 100%，后续每个目标递减 12%，最低保留 55%。
 */
export function computeTidebreakerRTargetMultiplier(hitIndex: number): number {
  if (!Number.isFinite(hitIndex) || hitIndex <= 0) {
    return 1;
  }
  return Math.max(
    TIDEBREAKER_R_MULTI_TARGET_MIN_MULT,
    1 - Math.floor(hitIndex) * TIDEBREAKER_R_MULTI_TARGET_DECAY_PER_HIT,
  );
}

// 与 SimWorld (src/sim/core/world.ts) 玄冥盾卫正面 45% 减伤判定对齐，供大招「沧海一断」真实破盾
const SHIELD_MINION_FRONT_REDUCTION = 0.45;
const SHIELD_MINION_FRONT_COS_THRESHOLD = 0.342;

export interface TidebreakerPassiveBonuses {
  readonly missingHpRatio: number;
  readonly damageMult: number;
  readonly attackSpeedBonus: number;
}

export interface TidebreakerRuntimeState {
  q2WindowTicks: number;
  q2CreatedTick: number;
  q2PendingCdTicks: number;
  q2RankIndex: number;
  stanceTicks: number;
  stanceCreatedTick: number;
  stanceRankIndex: number;
  stanceStoredDamage: number;
  stanceArmorPen: number;
  stanceDrStatusId: string | null;
  lastSyncedAsBonus: number;
  lastSyncedBelowHalfHp: boolean | null;
  lastRKillCount: number;
  lastRRefundPct: number;
  lastRBannerTicks: number;
  lastQ2ExecuteCount: number;
  q2ExecuteFlashTicks: number;
  lastWCounterHitCount: number;
  lastWCounterHeal: number;
  wCounterFlashTicks: number;
  lastRShieldShatterCount: number;
  rSummaryFlashTicks: number;
}

export interface TidebreakerHudSnapshot {
  readonly missingHpPercent: number;
  readonly passiveDamageBonusPercent: number;
  readonly passiveAttackSpeedBonusPercent: number;
  readonly q2Ready: boolean;
  readonly q2RemainingSeconds: number;
  readonly stanceRemainingSeconds: number;
  readonly stanceStoredDamage: number;
  readonly lastRKillCount: number;
  readonly lastRRefundPercent: number;
  /** 最近一次 Q2「回潮斩」命中 <35% 血斩杀目标数（闪耀期内有效）。 */
  readonly lastQ2ExecuteCount?: number;
  /** Q2「回潮斩」斩杀反馈闪耀剩余秒数。 */
  readonly q2ExecuteFlashRemainingSeconds?: number;
  /** 最近一次 W「饮潮反震」到期引爆命中的敌军数量（闪耀期内有效）。 */
  readonly lastWCounterHitCount?: number;
  /** 最近一次 W「饮潮反震」到期按阶回血量（60%/80%/100%，四舍五入，闪耀期内有效）。 */
  readonly lastWCounterHeal?: number;
  /** W「饮潮反震」到期反震反馈闪耀剩余秒数。 */
  readonly wCounterFlashRemainingSeconds?: number;
  /** 最近一次 R「沧海一断」破盾/破盾兵正面减伤的目标数量（闪耀期内有效）。 */
  readonly lastRShieldShatterCount?: number;
  /** R「沧海一断」破盾/斩杀战报闪耀剩余秒数。 */
  readonly rSummaryFlashRemainingSeconds?: number;
}

export interface TidebreakerBasicAttackOutcome {
  readonly passiveBonusDamageDealt: number;
  readonly markProcced: boolean;
  readonly markHealAmount: number;
  readonly qCooldownReducedTicks: number;
}

export function createTidebreakerRuntimeState(): TidebreakerRuntimeState {
  return {
    q2WindowTicks: 0,
    q2CreatedTick: -1,
    q2PendingCdTicks: 0,
    q2RankIndex: 0,
    stanceTicks: 0,
    stanceCreatedTick: -1,
    stanceRankIndex: 0,
    stanceStoredDamage: 0,
    stanceArmorPen: 0,
    stanceDrStatusId: null,
    lastSyncedAsBonus: -1,
    lastSyncedBelowHalfHp: null,
    lastRKillCount: 0,
    lastRRefundPct: 0,
    lastRBannerTicks: 0,
    lastQ2ExecuteCount: 0,
    q2ExecuteFlashTicks: 0,
    lastWCounterHitCount: 0,
    lastWCounterHeal: 0,
    wCounterFlashTicks: 0,
    lastRShieldShatterCount: 0,
    rSummaryFlashTicks: 0,
  };
}

export function getTidebreakerPassiveBonuses(hero: UnitState): TidebreakerPassiveBonuses {
  if (!hero.alive) {
    return {
      missingHpRatio: 0,
      damageMult: 1,
      attackSpeedBonus: 0,
    };
  }
  const maxHp = Number.isFinite(hero.maxHp) && hero.maxHp > 0 ? hero.maxHp : 1;
  const hp = Number.isFinite(hero.hp) ? Math.max(0, Math.min(maxHp, hero.hp)) : maxHp;
  const rawMissing = (maxHp - hp) / maxHp;
  const missingHpRatio = Math.max(0, Math.min(TIDEBREAKER_MAX_MISSING_HP_RATIO, rawMissing));
  return {
    missingHpRatio,
    damageMult: 1 + missingHpRatio * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO,
    attackSpeedBonus: missingHpRatio * TIDEBREAKER_PASSIVE_AS_PER_MISSING_RATIO,
  };
}

export function getTidebreakerStatOptions(hero: UnitState): ComputeHeroStatsOptions {
  if (!hero.alive) {
    return {
      bonusStats: { attackSpeedPct: 0 },
      currentHpRatio: 1,
    };
  }
  const { attackSpeedBonus } = getTidebreakerPassiveBonuses(hero);
  const maxHp = Number.isFinite(hero.maxHp) && hero.maxHp > 0 ? hero.maxHp : 1;
  const hp = Number.isFinite(hero.hp) ? Math.max(0, Math.min(maxHp, hero.hp)) : maxHp;
  return {
    bonusStats: { attackSpeedPct: attackSpeedBonus },
    currentHpRatio: hp / maxHp,
  };
}

export function snapshotTidebreakerRuntime(
  hero: UnitState | undefined,
  state: TidebreakerRuntimeState | undefined,
): TidebreakerHudSnapshot {
  const bonuses = hero
    ? getTidebreakerPassiveBonuses(hero)
    : { missingHpRatio: 0, damageMult: 1, attackSpeedBonus: 0 };
  if (!state) {
    return {
      missingHpPercent: Math.round(bonuses.missingHpRatio * 100),
      passiveDamageBonusPercent: Math.round((bonuses.damageMult - 1) * 100),
      passiveAttackSpeedBonusPercent: Math.round(bonuses.attackSpeedBonus * 1000) / 10,
      q2Ready: false,
      q2RemainingSeconds: 0,
      stanceRemainingSeconds: 0,
      stanceStoredDamage: 0,
      lastRKillCount: 0,
      lastRRefundPercent: 0,
      lastQ2ExecuteCount: 0,
      q2ExecuteFlashRemainingSeconds: 0,
      lastWCounterHitCount: 0,
      lastWCounterHeal: 0,
      wCounterFlashRemainingSeconds: 0,
      lastRShieldShatterCount: 0,
      rSummaryFlashRemainingSeconds: 0,
    };
  }
  const isAlive = hero ? Boolean(hero.alive) : true;
  const q2FlashTicks = safeNonNegative(state.q2ExecuteFlashTicks);
  const wFlashTicks = safeNonNegative(state.wCounterFlashTicks);
  const rFlashTicks = safeNonNegative(state.rSummaryFlashTicks);
  return {
    missingHpPercent: Math.round(bonuses.missingHpRatio * 100),
    passiveDamageBonusPercent: Math.round((bonuses.damageMult - 1) * 100),
    passiveAttackSpeedBonusPercent: Math.round(bonuses.attackSpeedBonus * 1000) / 10,
    q2Ready: isAlive && state.q2WindowTicks > 0,
    q2RemainingSeconds: isAlive ? Math.round((state.q2WindowTicks / SIM_TICK_RATE) * 10) / 10 : 0,
    stanceRemainingSeconds: isAlive ? Math.round((state.stanceTicks / SIM_TICK_RATE) * 10) / 10 : 0,
    stanceStoredDamage: isAlive ? Math.round(state.stanceStoredDamage) : 0,
    lastRKillCount: state.lastRKillCount,
    lastRRefundPercent: Math.round(state.lastRRefundPct * 100),
    lastQ2ExecuteCount: q2FlashTicks > 0 ? Math.round(safeNonNegative(state.lastQ2ExecuteCount)) : 0,
    q2ExecuteFlashRemainingSeconds: Number((q2FlashTicks / SIM_TICK_RATE).toFixed(2)),
    lastWCounterHitCount:
      wFlashTicks > 0 ? Math.round(safeNonNegative(state.lastWCounterHitCount)) : 0,
    lastWCounterHeal: wFlashTicks > 0 ? Math.round(safeNonNegative(state.lastWCounterHeal)) : 0,
    wCounterFlashRemainingSeconds: Number((wFlashTicks / SIM_TICK_RATE).toFixed(2)),
    lastRShieldShatterCount:
      rFlashTicks > 0 ? Math.round(safeNonNegative(state.lastRShieldShatterCount)) : 0,
    rSummaryFlashRemainingSeconds: Number((rFlashTicks / SIM_TICK_RATE).toFixed(2)),
  };
}

function getLiveUnit(ctx: SimContext, unit: UnitState): UnitState {
  return ctx.getUnit(unit.id) ?? unit;
}

function isUnitAlive(ctx: SimContext, unit: UnitState): boolean {
  const live = ctx.getUnit(unit.id);
  if (live) {
    return live.alive && live.hp > 0;
  }
  return unit.alive && unit.hp > 0;
}

function hasActiveStatus(unit: UnitState, kind: StatusEffectKind): boolean {
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const s = unit.statuses[i];
    if (s && s.kind === kind && s.remainingTicks > 0) {
      return true;
    }
  }
  return false;
}

function ensureSkillCooldownRecord(hero: UnitState): Record<SkillSlot, number> {
  if (!hero.skillCooldownTicks) {
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
  }
  return hero.skillCooldownTicks;
}

function resolveAimDirection(hero: UnitState, targetPos?: Vec2): Vec2 {
  if (
    targetPos &&
    Number.isFinite(targetPos.x) &&
    Number.isFinite(targetPos.y) &&
    Number.isFinite(hero.pos.x) &&
    Number.isFinite(hero.pos.y)
  ) {
    const dx = targetPos.x - hero.pos.x;
    const dy = targetPos.y - hero.pos.y;
    const len = Math.hypot(dx, dy);
    if (Number.isFinite(len) && len > 1e-4) {
      return { x: dx / len, y: dy / len };
    }
  }
  const facing = Number.isFinite(hero.facing) ? hero.facing : -Math.PI / 2;
  return { x: Math.cos(facing), y: Math.sin(facing) };
}

function displaceUnitSafe(ctx: SimContext, unit: UnitState, delta: Vec2): void {
  if (!unit.alive || unit.kind === 'tower' || unit.kind === 'beacon') {
    return;
  }
  const dx = Number.isFinite(delta.x) ? delta.x : 0;
  const dy = Number.isFinite(delta.y) ? delta.y : 0;
  if (ctx.displaceUnit) {
    ctx.displaceUnit(unit.id, { x: dx, y: dy });
    return;
  }
  const { mapWidth, mapHeight } = ctx.world;
  const r = Number.isFinite(unit.radius) ? Math.max(0, unit.radius) : 0;
  const maxX = Math.max(r, mapWidth - r);
  const maxY = Math.max(r, mapHeight - r);
  unit.pos = {
    x: Math.max(r, Math.min(maxX, unit.pos.x + dx)),
    y: Math.max(r, Math.min(maxY, unit.pos.y + dy)),
  };
}

function pointToSegmentDistSq(p: Vec2, a: Vec2, b: Vec2): { distSq: number; t: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq <= 1e-8) {
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    return { distSq: dx * dx + dy * dy, t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / abLenSq));
  const projX = a.x + abx * t;
  const projY = a.y + aby * t;
  const dx = p.x - projX;
  const dy = p.y - projY;
  return { distSq: dx * dx + dy * dy, t };
}

function computeCdTicks(baseSeconds: number, cdr: number): number {
  const effectiveSec = computeEffectiveCooldown(baseSeconds, cdr);
  return Math.max(1, Math.round(effectiveSec * SIM_TICK_RATE));
}

function isSkillOnCooldown(cds: Record<SkillSlot, number>, slot: SkillSlot): boolean {
  const val = cds[slot];
  return !Number.isFinite(val) || val > 0;
}

function removeStatusById(unit: UnitState, statusId: string | null): void {
  if (!statusId) {
    return;
  }
  const idx = unit.statuses.findIndex((s) => s.id === statusId);
  if (idx >= 0) {
    unit.statuses.splice(idx, 1);
  }
}

function upsertStanceDrStatus(
  ctx: SimContext,
  hero: UnitState,
  state: TidebreakerRuntimeState,
  remainingTicks: number,
): void {
  if (state.stanceDrStatusId) {
    const existing = hero.statuses.find(
      (s) => s.id === state.stanceDrStatusId && s.kind === 'damage_reduction',
    );
    if (existing) {
      existing.magnitude = TIDEBREAKER_W_DR;
      existing.remainingTicks = Math.max(1, Math.round(remainingTicks));
      return;
    }
  }
  state.stanceDrStatusId = null;
  const beforeCount = hero.statuses.length;
  ctx.applyStatus(hero.id, {
    kind: 'damage_reduction',
    sourceId: hero.id,
    remainingTicks: Math.max(1, Math.round(remainingTicks)),
    magnitude: TIDEBREAKER_W_DR,
  });
  if (hero.statuses.length > beforeCount) {
    const created = hero.statuses[hero.statuses.length - 1];
    state.stanceDrStatusId = created?.kind === 'damage_reduction' ? created.id : null;
  }
}

function upsertMarkStatus(
  ctx: SimContext,
  target: UnitState,
  sourceId: EntityId,
  durationTicks: number,
): void {
  const existing = target.statuses.find(
    (s) => s.kind === 'mark' && s.sourceId === sourceId && s.remainingTicks > 0,
  );
  if (existing) {
    existing.remainingTicks = Math.max(existing.remainingTicks, durationTicks);
    return;
  }
  ctx.applyStatus(target.id, {
    kind: 'mark',
    sourceId,
    remainingTicks: durationTicks,
    magnitude: 1,
  });
}

function isPullAndMarkPriorityTarget(unit: UnitState): boolean {
  return (
    unit.minionArchetype === 'elite' ||
    unit.minionArchetype === 'siege' ||
    unit.kind === 'boss' ||
    unit.kind === 'beast'
  );
}

function safeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function hasInvulnerableStatus(unit: UnitState): boolean {
  return hasActiveStatus(unit, 'invulnerable');
}

function hasRootStatus(unit: UnitState): boolean {
  return hasActiveStatus(unit, 'root');
}

function hasControlLock(unit: UnitState): boolean {
  return hasActiveStatus(unit, 'stun') || hasActiveStatus(unit, 'silence');
}

function isHittingShieldFront(attackerPos: Vec2, target: UnitState): boolean {
  if (target.minionArchetype !== 'shield' || !Number.isFinite(target.facing)) {
    return false;
  }
  const toSrcX = attackerPos.x - target.pos.x;
  const toSrcY = attackerPos.y - target.pos.y;
  const len = Math.hypot(toSrcX, toSrcY);
  if (!Number.isFinite(len) || len <= 1e-6) {
    return false;
  }
  const dot =
    (toSrcX / len) * Math.cos(target.facing) + (toSrcY / len) * Math.sin(target.facing);
  return dot >= SHIELD_MINION_FRONT_COS_THRESHOLD;
}

function willTidebreakerRShatterTarget(startPos: Vec2, target: UnitState): boolean {
  const isMajor = target.kind === 'boss' || target.kind === 'beast';
  const hasActiveShield =
    (Number.isFinite(target.shield) && target.shield > 0) ||
    target.statuses.some(
      (s) =>
        s.kind === 'shield' &&
        s.remainingTicks > 0 &&
        Number.isFinite(s.magnitude) &&
        s.magnitude > 0,
    );
  if (isMajor) {
    return hasActiveShield;
  }
  return (
    hasActiveShield ||
    target.statuses.some((s) => s.kind === 'damage_reduction' && s.remainingTicks > 0) ||
    isHittingShieldFront(startPos, target)
  );
}

export interface TidebreakerRPreviewTarget {
  readonly unitId: EntityId;
  readonly hitOrder: number;
  readonly falloffMultiplier: number;
  readonly expectedDamage: number;
  readonly willKill: boolean;
  readonly shattersShieldOrDr: boolean;
}

export interface TidebreakerRPreview {
  readonly canCast: boolean;
  readonly startPos: Vec2;
  readonly endPos: Vec2;
  readonly missingHpRatio: number;
  readonly totalDamageMultiplier: number;
  readonly targets: readonly TidebreakerRPreviewTarget[];
  readonly estimatedKills: number;
  readonly estimatedCdRefundPercent: number;
}

/**
 * 计算断潮客 R「沧海一断」沿 620×165 通道的命中排序、多目标衰减阶梯（100%/88%/76%/64%/55%）、
 * 已损血增伤倍率、破盾/破减伤标记及 12 级击杀返还冷却预估（与 `castTidebreakerSkill('R')` 1:1 对齐）。
 */
export function computeTidebreakerRPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  armorPen = hero.armorPen ?? 0,
): TidebreakerRPreview {
  const def = getHeroDefinition('tidebreaker');
  const skill = def.skills.R;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('R', level);
  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const aimDir = resolveAimDirection(hero, targetPos);
  const startPos: Vec2 = originValid ? { x: hero.pos.x, y: hero.pos.y } : { x: 0, y: 0 };
  const endPos: Vec2 = {
    x: startPos.x + aimDir.x * TIDEBREAKER_R_RANGE,
    y: startPos.y + aimDir.y * TIDEBREAKER_R_RANGE,
  };
  const { missingHpRatio, damageMult } = getTidebreakerPassiveBonuses(hero);
  const ultExtraMissingBonus =
    (missingHpRatio / TIDEBREAKER_MAX_MISSING_HP_RATIO) * TIDEBREAKER_R_MAX_MISSING_BONUS;
  const totalDamageMultiplier = damageMult + ultExtraMissingBonus;

  if (rankIdx < 0) {
    return {
      canCast: false,
      startPos,
      endPos,
      missingHpRatio,
      totalDamageMultiplier,
      targets: [],
      estimatedKills: 0,
      estimatedCdRefundPercent: 0,
    };
  }

  const safeArmorPen = safeNonNegative(armorPen);
  const beastBuffMult = hasActiveStatus(hero, 'beast_buff') ? BEAST_BUFF_DAMAGE_MULT : 1;
  const baseUltDamage =
    ((skill.baseValues[rankIdx] ?? 195) +
      safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.92)) *
    totalDamageMultiplier *
    beastBuffMult;

  const targetsInCorridor: Array<{ unit: UnitState; t: number }> = [];
  if (originValid) {
    for (let i = 0; i < units.length; i += 1) {
      const enemy = units[i]!;
      if (
        !enemy.alive ||
        !Number.isFinite(enemy.hp) ||
        enemy.hp <= 0 ||
        !Number.isFinite(enemy.maxHp) ||
        enemy.maxHp <= 0 ||
        enemy.team === hero.team ||
        !Number.isFinite(enemy.pos.x) ||
        !Number.isFinite(enemy.pos.y) ||
        hasInvulnerableStatus(enemy) ||
        shouldSkipDormantNeutralBeast(hero, enemy)
      ) {
        continue;
      }
      const { distSq, t } = pointToSegmentDistSq(enemy.pos, startPos, endPos);
      const hitR = TIDEBREAKER_R_HALF_WIDTH + safeNonNegative(enemy.radius);
      if (Number.isFinite(distSq) && Number.isFinite(t) && distSq <= hitR * hitR) {
        targetsInCorridor.push({ unit: enemy, t });
      }
    }
  }
  targetsInCorridor.sort((a, b) => a.t - b.t || a.unit.id - b.unit.id);

  const targets: TidebreakerRPreviewTarget[] = [];
  let estimatedKills = 0;
  for (let hitOrder = 0; hitOrder < targetsInCorridor.length; hitOrder += 1) {
    const enemy = targetsInCorridor[hitOrder]!.unit;
    const falloffMultiplier = computeTidebreakerRTargetMultiplier(hitOrder);
    const perTargetDamage = baseUltDamage * falloffMultiplier;
    const isMajor = enemy.kind === 'boss' || enemy.kind === 'beast';
    const shattersShieldOrDr = willTidebreakerRShatterTarget(startPos, enemy);

    // 与 shatterTargetDefenses 1:1 对齐：
    // 普通/盾卫目标击碎全部护盾与常规减伤；首领/夜幕巨兽按 35%（上限 320/480）削盾并保留机制减伤
    let remainingShield = 0;
    let previewView: UnitState;
    if (isMajor) {
      const cap =
        TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS[
          Math.min(rankIdx, TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS.length - 1)
        ] ?? 480;
      let statusShieldSum = 0;
      for (const s of enemy.statuses) {
        if (s.kind === 'shield' && s.remainingTicks > 0 && Number.isFinite(s.magnitude) && s.magnitude > 0) {
          statusShieldSum += s.magnitude;
        }
      }
      const curShield = Math.max(statusShieldSum, Number.isFinite(enemy.shield) ? enemy.shield : 0);
      const shred = Math.min(curShield * TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO, cap);
      remainingShield = Math.max(0, curShield - shred);
      previewView = {
        ...enemy,
        shield: remainingShield,
      };
    } else {
      previewView = {
        ...enemy,
        shield: 0,
        statuses: enemy.statuses.filter((s) => s.kind !== 'shield' && s.kind !== 'damage_reduction'),
      };
    }
    const expectedDamage = calculateMitigatedDamage(
      perTargetDamage,
      'physical',
      previewView,
      safeArmorPen,
      0,
    );
    const willKill = expectedDamage >= enemy.hp + remainingShield && enemy.hp > 0;
    if (willKill) {
      estimatedKills += 1;
    }
    targets.push({
      unitId: enemy.id,
      hitOrder,
      falloffMultiplier,
      expectedDamage,
      willKill,
      shattersShieldOrDr,
    });
  }

  const estimatedCdRefundPercent =
    rankIdx >= 1 && estimatedKills > 0
      ? Math.round(
          Math.min(
            TIDEBREAKER_R_MAX_KILL_REFUND,
            estimatedKills * TIDEBREAKER_R_KILL_REFUND_PER_KILL,
          ) * 100,
        )
      : 0;

  return {
    canCast:
      hero.alive &&
      Number.isFinite(hero.hp) &&
      hero.hp > 0 &&
      originValid &&
      !hasControlLock(hero),
    startPos,
    endPos,
    missingHpRatio,
    totalDamageMultiplier,
    targets,
    estimatedKills,
    estimatedCdRefundPercent,
  };
}

function shatterTargetDefenses(target: UnitState, rankIdx: number): void {
  // 对首领/夜幕巨兽封顶削盾（按当前护盾 35%、上限 320/480）且不清除机制性减伤，防止单发 R 白嫖终末首领 1,600 护盾与破冠易伤
  if (target.kind === 'boss' || target.kind === 'beast') {
    const cap =
      TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS[
        Math.min(Math.max(0, rankIdx), TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS.length - 1)
      ] ?? 480;
    const statusShieldSum = target.statuses.reduce(
      (acc, s) =>
        s && s.kind === 'shield' && s.remainingTicks > 0 && Number.isFinite(s.magnitude) && s.magnitude > 0
          ? acc + s.magnitude
          : acc,
      0,
    );
    const curShield = Math.max(
      statusShieldSum,
      Number.isFinite(target.shield) && target.shield > 0 ? target.shield : 0,
    );
    if (curShield <= 0) {
      return;
    }
    let shredRemaining = Math.min(curShield * TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO, cap);
    let newStatusShieldSum = 0;
    for (let i = target.statuses.length - 1; i >= 0; i -= 1) {
      const s = target.statuses[i];
      if (!s || s.kind !== 'shield' || s.remainingTicks <= 0 || !Number.isFinite(s.magnitude) || s.magnitude <= 0) {
        continue;
      }
      if (shredRemaining > 0) {
        const take = Math.min(s.magnitude, shredRemaining);
        s.magnitude -= take;
        shredRemaining -= take;
      }
      if (s.magnitude <= 1e-6) {
        target.statuses.splice(i, 1);
      } else {
        newStatusShieldSum += s.magnitude;
      }
    }
    target.shield = statusShieldSum > 0 ? newStatusShieldSum : Math.max(0, curShield - Math.min(curShield * TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO, cap));
    return;
  }

  let changed = false;
  for (let i = target.statuses.length - 1; i >= 0; i -= 1) {
    const s = target.statuses[i];
    if (s && (s.kind === 'shield' || s.kind === 'damage_reduction')) {
      target.statuses.splice(i, 1);
      changed = true;
    }
  }
  if (changed || target.shield > 0) {
    target.shield = 0;
  }
}

function queryHostilesInRadius(
  ctx: SimContext,
  center: Vec2,
  radius: number,
  caster: UnitState,
  options?: { readonly isSelfCenteredAoe?: boolean; readonly originPos?: Vec2 },
): UnitState[] {
  const raw = ctx.getUnitsInRadius(center, radius);
  const enemies: UnitState[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const candidate = getLiveUnit(ctx, raw[i]!);
    if (
      candidate.alive &&
      candidate.hp > 0 &&
      candidate.team !== caster.team &&
      !shouldSkipDormantNeutralBeast(caster, candidate, options)
    ) {
      enemies.push(candidate);
    }
  }
  enemies.sort((a, b) => a.id - b.id);
  return enemies;
}

function fireStanceCounterBurst(
  ctx: SimContext,
  hero: UnitState,
  state: TidebreakerRuntimeState,
): void {
  const def = getHeroDefinition('tidebreaker');
  const wSkill = def.skills.W;
  const rankIdx = Math.max(0, Math.min(wSkill.baseValues.length - 1, state.stanceRankIndex));
  const stored = state.stanceStoredDamage;
  state.stanceStoredDamage = 0;

  removeStatusById(hero, state.stanceDrStatusId);
  state.stanceDrStatusId = null;

  const { damageMult } = getTidebreakerPassiveBonuses(hero);
  const rawBurst =
    ((wSkill.baseValues[rankIdx] ?? 58) +
      safeNonNegative(hero.attackDamage) * (wSkill.adRatio ?? 0.4) +
      stored) *
    damageMult;

  const enemies = queryHostilesInRadius(ctx, hero.pos, TIDEBREAKER_W_BURST_RADIUS, hero, {
    isSelfCenteredAoe: true,
    originPos: hero.pos,
  });
  let hitCount = 0;
  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i]!;
    const dealt = ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: rawBurst,
      damageType: 'physical',
      armorPen: state.stanceArmorPen,
      sourceKind: 'skill',
      originPos: { x: hero.pos.x, y: hero.pos.y },
    });
    if (dealt > 0) {
      hitCount += 1;
    }
  }

  let healed = 0;
  const healRatio =
    TIDEBREAKER_W_HEAL_RATIO_BY_RANK[rankIdx] ??
    TIDEBREAKER_W_HEAL_RATIO_BY_RANK[TIDEBREAKER_W_HEAL_RATIO_BY_RANK.length - 1] ??
    1;
  const healAmount = stored * healRatio;
  if (healAmount > 0 && isUnitAlive(ctx, hero)) {
    healed = ctx.applyHeal(hero.id, hero.id, healAmount);
  }

  state.lastWCounterHitCount = hitCount;
  state.lastWCounterHeal = healed;
  state.wCounterFlashTicks =
    hitCount > 0 || healed > 0 ? TIDEBREAKER_W_COUNTER_FLASH_TICKS : 0;

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: { x: hero.pos.x, y: hero.pos.y },
    radius: TIDEBREAKER_W_BURST_RADIUS,
    remainingTicks: 18,
    totalTicks: 18,
    color: 0xe67e22,
    isDangerToPlayer: false,
    label: '饮潮反震',
  });
}

export function onTidebreakerDamageTaken(
  _ctx: SimContext,
  hero: UnitState,
  source: UnitState | undefined,
  amount: number,
  state: TidebreakerRuntimeState,
): void {
  if (
    state.stanceTicks <= 0 ||
    !hero.alive ||
    hero.hp <= 0 ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    source?.id === hero.id
  ) {
    return;
  }
  const maxStored =
    Number.isFinite(hero.maxHp) && hero.maxHp > 0
      ? hero.maxHp * TIDEBREAKER_W_MAX_STORED_HP_RATIO
      : 400;
  state.stanceStoredDamage = Math.min(
    maxStored,
    state.stanceStoredDamage + amount * TIDEBREAKER_W_RECORD_RATIO,
  );
}

/**
 * 断潮客普攻命中钩子：
 * 1. 「孤舟逆潮」被动按已损生命比例对普攻追加额外物理伤害；
 * 2. 若命中带「裂浪」印记目标，回复生命并缩短 Q 技能 0.6 秒冷却。
 */
export function onTidebreakerBasicAttack(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: TidebreakerRuntimeState,
  armorPen = 0,
  hadMarkOverride = false,
  onBasicAttackDeltaDealt?: (targetId: EntityId, dealt: number) => void,
): TidebreakerBasicAttackOutcome {
  const liveHero = getLiveUnit(ctx, hero);
  const liveTarget = getLiveUnit(ctx, target);

  if (!liveHero.alive || liveHero.hp <= 0 || liveTarget.team === liveHero.team) {
    return {
      passiveBonusDamageDealt: 0,
      markProcced: false,
      markHealAmount: 0,
      qCooldownReducedTicks: 0,
    };
  }

  // 先快照命中瞬间的残血增伤倍率，避免「裂浪」回血拉高当前血量后压低当次普攻被动伤害
  const { damageMult } = getTidebreakerPassiveBonuses(liveHero);

  // 检查「裂浪」印记（SimWorld 在 handleUnitDeath 清理 statuses 之前调用 onHeroDamageDealt，
  // 且 hooks.ts 在装备被动补刀致死前快照 hadMarkOverride，确保击杀带印记目标当帧稳定回血与缩 Q 冷却）
  let markProcced = false;
  let markHealAmount = 0;
  let qCooldownReducedTicks = 0;

  const hasMark =
    hadMarkOverride ||
    liveTarget.statuses.some(
      (s) => s.kind === 'mark' && s.sourceId === liveHero.id && s.remainingTicks > 0,
    );
  if (hasMark) {
    markProcced = true;
    const rawHeal =
      TIDEBREAKER_E_MARK_HEAL_BASE + liveHero.maxHp * TIDEBREAKER_E_MARK_HEAL_HP_RATIO;
    markHealAmount = ctx.applyHeal(liveHero.id, liveHero.id, rawHeal);

    const cds = ensureSkillCooldownRecord(liveHero);
    if (cds.Q > 0) {
      const before = cds.Q;
      cds.Q = Math.max(0, before - TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS);
      qCooldownReducedTicks = before - cds.Q;
    } else if (state.q2WindowTicks > 0 && state.q2PendingCdTicks > 1) {
      const before = state.q2PendingCdTicks;
      state.q2PendingCdTicks = Math.max(1, before - TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS);
      qCooldownReducedTicks = before - state.q2PendingCdTicks;
    }
  }

  let passiveBonusDamageDealt = 0;
  if (damageMult > 1 && isUnitAlive(ctx, liveTarget)) {
    const bonusRaw = safeNonNegative(liveHero.attackDamage) * (damageMult - 1);
    if (bonusRaw > 0) {
      passiveBonusDamageDealt = ctx.applyDamage({
        sourceId: liveHero.id,
        targetId: liveTarget.id,
        amount: bonusRaw,
        damageType: 'physical',
        armorPen,
        sourceKind: 'other',
        originPos: { x: liveHero.pos.x, y: liveHero.pos.y },
      });
      if (passiveBonusDamageDealt > 0) {
        onBasicAttackDeltaDealt?.(liveTarget.id, passiveBonusDamageDealt);
      }
    }
  }

  return {
    passiveBonusDamageDealt,
    markProcced,
    markHealAmount,
    qCooldownReducedTicks,
  };
}

export function tickTidebreaker(
  ctx: SimContext,
  hero: UnitState,
  state: TidebreakerRuntimeState,
  extraStatOpts?: ComputeHeroStatsOptions,
): void {
  const liveHero = getLiveUnit(ctx, hero);
  const currentTick = ctx.world.tick;

  if (!liveHero.alive) {
    if (state.q2WindowTicks > 0) {
      const cds = ensureSkillCooldownRecord(liveHero);
      cds.Q = Math.max(cds.Q, state.q2PendingCdTicks);
      state.q2WindowTicks = 0;
      state.q2PendingCdTicks = 0;
    }
    if (state.stanceTicks > 0) {
      removeStatusById(liveHero, state.stanceDrStatusId);
      state.stanceTicks = 0;
      state.stanceStoredDamage = 0;
      state.stanceDrStatusId = null;
    }
    if (state.lastSyncedAsBonus !== -1 || state.lastSyncedBelowHalfHp !== null) {
      syncHeroUnitStats(liveHero, { ...extraStatOpts, ...getTidebreakerStatOptions(liveHero) });
      state.lastSyncedAsBonus = -1;
      state.lastSyncedBelowHalfHp = null;
    }
    state.lastRBannerTicks = 0;
    state.lastRKillCount = 0;
    state.lastRRefundPct = 0;
    state.lastRShieldShatterCount = 0;
    state.rSummaryFlashTicks = 0;
    state.lastQ2ExecuteCount = 0;
    state.q2ExecuteFlashTicks = 0;
    state.lastWCounterHitCount = 0;
    state.lastWCounterHeal = 0;
    state.wCounterFlashTicks = 0;
    return;
  }

  // Decrement transient HUD flash counters BEFORE fireStanceCounterBurst so fresh W bursts start at exact full duration
  if (state.lastRBannerTicks > 0) {
    state.lastRBannerTicks -= 1;
    if (state.lastRBannerTicks <= 0) {
      state.lastRBannerTicks = 0;
      state.lastRKillCount = 0;
      state.lastRRefundPct = 0;
    }
  }

  if (state.rSummaryFlashTicks > 0) {
    state.rSummaryFlashTicks -= 1;
    if (state.rSummaryFlashTicks <= 0) {
      state.rSummaryFlashTicks = 0;
      state.lastRShieldShatterCount = 0;
    }
  }

  if (state.q2ExecuteFlashTicks > 0) {
    state.q2ExecuteFlashTicks -= 1;
    if (state.q2ExecuteFlashTicks <= 0) {
      state.q2ExecuteFlashTicks = 0;
      state.lastQ2ExecuteCount = 0;
    }
  }

  if (state.wCounterFlashTicks > 0) {
    state.wCounterFlashTicks -= 1;
    if (state.wCounterFlashTicks <= 0) {
      state.wCounterFlashTicks = 0;
      state.lastWCounterHitCount = 0;
      state.lastWCounterHeal = 0;
    }
  }

  // 同步被动「孤舟逆潮」低血攻速加成与 <50% 血装备被动（如赤潮饮血刃 blood_tide）及脱战鞋履
  const { attackSpeedBonus } = getTidebreakerPassiveBonuses(liveHero);
  const maxHp = Number.isFinite(liveHero.maxHp) && liveHero.maxHp > 0 ? liveHero.maxHp : 1;
  const hpRatio = Number.isFinite(liveHero.hp) ? Math.max(0, Math.min(1, liveHero.hp / maxHp)) : 1;
  const belowHalfHp = hpRatio < BLOOD_TIDE_HP_THRESHOLD;
  if (
    Math.abs(attackSpeedBonus - state.lastSyncedAsBonus) > 1e-4 ||
    belowHalfHp !== state.lastSyncedBelowHalfHp
  ) {
    syncHeroUnitStats(liveHero, { ...extraStatOpts, ...getTidebreakerStatOptions(liveHero) });
    state.lastSyncedAsBonus = attackSpeedBonus;
    state.lastSyncedBelowHalfHp = belowHalfHp;
  }

  // 推进 Q 二段「回潮斩」3 秒窗口；过期未释放则自动转入完整 Q 冷却
  if (state.q2WindowTicks > 0 && currentTick !== state.q2CreatedTick) {
    state.q2WindowTicks -= 1;
    if (state.q2WindowTicks <= 0) {
      state.q2WindowTicks = 0;
      const cds = ensureSkillCooldownRecord(liveHero);
      cds.Q = Math.max(cds.Q, state.q2PendingCdTicks);
      state.q2PendingCdTicks = 0;
    }
  }

  // 推进 W「饮潮架势」1.5 秒蓄势；到期引爆半径 190 码反震并按 1/2/3 阶回复 60%/80%/100% 记录承伤
  if (state.stanceTicks > 0 && currentTick !== state.stanceCreatedTick) {
    state.stanceTicks -= 1;
    if (state.stanceTicks <= 0) {
      state.stanceTicks = 0;
      if (liveHero.hp > 0) {
        fireStanceCounterBurst(ctx, liveHero, state);
      } else {
        removeStatusById(liveHero, state.stanceDrStatusId);
        state.stanceDrStatusId = null;
        state.stanceStoredDamage = 0;
      }
    }
  }
}

export function castTidebreakerSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: TidebreakerRuntimeState,
  cdr = 0,
  armorPen = 0,
  targetPos?: Vec2,
  onTargetShieldMutated?: (target: UnitState) => void,
): boolean {
  const liveHero = getLiveUnit(ctx, hero);
  if (!liveHero.alive || liveHero.hp <= 0) {
    return false;
  }
  if (hasActiveStatus(liveHero, 'stun') || hasActiveStatus(liveHero, 'silence')) {
    return false;
  }

  const def = getHeroDefinition('tidebreaker');
  const level = sanitizeHeroLevel(liveHero.level);
  const rankIdx = getSkillRankIndex(slot, level);
  if (rankIdx < 0) {
    return false;
  }

  const skill = def.skills[slot];
  const cds = ensureSkillCooldownRecord(liveHero);
  const aimDir = resolveAimDirection(liveHero, targetPos);
  const { missingHpRatio, damageMult } = getTidebreakerPassiveBonuses(liveHero);
  const safeAd = safeNonNegative(liveHero.attackDamage);

  switch (slot) {
    case 'Q': {
      // 二段「回潮斩」：零蓝耗、不要求位移（定身状态仍可原地回旋斩），对 <35% 血目标追加 +30% 斩杀伤
      if (state.q2WindowTicks > 0) {
        const q2RankIdx = Math.max(
          0,
          Math.min(skill.baseValues.length - 1, state.q2RankIndex),
        );
        const pendingCd = Math.max(1, state.q2PendingCdTicks);
        state.q2WindowTicks = 0;
        state.q2PendingCdTicks = 0;
        cds.Q = pendingCd;

        ctx.emitEvent({
          type: 'skill_cast',
          tick: ctx.world.tick,
          heroId: liveHero.id,
          slot: 'Q',
          pos: { x: liveHero.pos.x, y: liveHero.pos.y },
        });

        const baseSlash =
          ((skill.baseValues[q2RankIdx] ?? 60) + safeAd * (skill.adRatio ?? 0.54)) *
          damageMult;
        const targets = queryHostilesInRadius(ctx, liveHero.pos, TIDEBREAKER_Q2_RADIUS, liveHero, {
          isSelfCenteredAoe: true,
          originPos: liveHero.pos,
        });
        let executeHitCount = 0;
        for (let i = 0; i < targets.length; i += 1) {
          const enemy = targets[i]!;
          const hpRatio = enemy.hp / Math.max(1, enemy.maxHp);
          const isExecuteTarget = hpRatio < TIDEBREAKER_Q2_EXECUTE_HP_RATIO;
          const dmg = isExecuteTarget
            ? baseSlash * TIDEBREAKER_Q2_EXECUTE_MULT
            : baseSlash;
          const dealt = ctx.applyDamage({
            sourceId: liveHero.id,
            targetId: enemy.id,
            amount: dmg,
            damageType: 'physical',
            armorPen,
            sourceKind: 'skill',
            originPos: { x: liveHero.pos.x, y: liveHero.pos.y },
          });
          if (dealt > 0 && isExecuteTarget) {
            executeHitCount += 1;
          }
        }

        ctx.spawnZone({
          team: liveHero.team,
          sourceId: liveHero.id,
          pos: { x: liveHero.pos.x, y: liveHero.pos.y },
          radius: TIDEBREAKER_Q2_RADIUS,
          remainingTicks: 16,
          totalTicks: 16,
          color: 0xffba7a,
          isDangerToPlayer: false,
          label: '回潮斩',
        });

        if (executeHitCount > 0) {
          state.lastQ2ExecuteCount = executeHitCount;
          state.q2ExecuteFlashTicks = TIDEBREAKER_Q2_EXECUTE_FLASH_TICKS;
          ctx.spawnZone({
            team: liveHero.team,
            sourceId: liveHero.id,
            pos: { x: liveHero.pos.x, y: liveHero.pos.y },
            radius: TIDEBREAKER_Q2_RADIUS + 14,
            remainingTicks: TIDEBREAKER_Q2_EXECUTE_VFX_TICKS,
            totalTicks: TIDEBREAKER_Q2_EXECUTE_VFX_TICKS,
            color: 0xf2b84b,
            isDangerToPlayer: false,
            label: '破浪斩杀',
          });
        } else {
          state.lastQ2ExecuteCount = 0;
          state.q2ExecuteFlashTicks = 0;
        }
        return true;
      }

      // 一段「踏浪斩」：被定身阻断；耗蓝按光标距离突进 80~250 码横斩；命中 >=1 敌开启 3 秒零蓝耗二段窗口
      if (hasActiveStatus(liveHero, 'root')) {
        return false;
      }
      if (isSkillOnCooldown(cds, 'Q')) {
        return false;
      }
      const manaCost = skill.manaCost[rankIdx] ?? 40;
      if (!Number.isFinite(liveHero.mana) || liveHero.mana < manaCost) {
        return false;
      }

      const baseCd = skill.cooldown[rankIdx] ?? 9.5;
      const cdTicks = computeCdTicks(baseCd, cdr);
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      liveHero.facing = Math.atan2(aimDir.y, aimDir.x);

      const startPos: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };
      const dashDist = resolveTidebreakerQDashDistance(liveHero, targetPos);
      displaceUnitSafe(ctx, liveHero, {
        x: aimDir.x * dashDist,
        y: aimDir.y * dashDist,
      });
      const endPos: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'Q',
        pos: startPos,
        targetPos: endPos,
      });

      const midPos: Vec2 = {
        x: (startPos.x + endPos.x) * 0.5,
        y: (startPos.y + endPos.y) * 0.5,
      };
      const searchRadius =
        Math.hypot(endPos.x - startPos.x, endPos.y - startPos.y) * 0.5 +
        TIDEBREAKER_Q_END_RADIUS +
        40;
      const candidates = queryHostilesInRadius(ctx, midPos, searchRadius, liveHero);
      const slashDmg =
        ((skill.baseValues[rankIdx] ?? 60) + safeAd * (skill.adRatio ?? 0.54)) *
        damageMult;

      let hitCount = 0;
      for (let i = 0; i < candidates.length; i += 1) {
        const enemy = candidates[i]!;
        const { distSq } = pointToSegmentDistSq(enemy.pos, startPos, endPos);
        const capRad = TIDEBREAKER_Q_CAPSULE_HALF_WIDTH + enemy.radius;
        const endDist = Math.hypot(enemy.pos.x - endPos.x, enemy.pos.y - endPos.y);
        if (distSq <= capRad * capRad || endDist <= TIDEBREAKER_Q_END_RADIUS + enemy.radius) {
          const dealt = ctx.applyDamage({
            sourceId: liveHero.id,
            targetId: enemy.id,
            amount: slashDmg,
            damageType: 'physical',
            armorPen,
            sourceKind: 'skill',
            originPos: startPos,
          });
          if (dealt > 0) {
            hitCount += 1;
          }
        }
      }

      if (hitCount >= 1) {
        const windowTicks = Math.round((skill.duration?.[rankIdx] ?? 3) * SIM_TICK_RATE);
        state.q2WindowTicks = windowTicks;
        state.q2CreatedTick = ctx.world.tick;
        state.q2PendingCdTicks = cdTicks;
        state.q2RankIndex = rankIdx;
        cds.Q = 0;
      } else {
        cds.Q = cdTicks;
      }

      ctx.spawnZone({
        team: liveHero.team,
        sourceId: liveHero.id,
        pos: endPos,
        radius: TIDEBREAKER_Q_END_RADIUS,
        remainingTicks: 16,
        totalTicks: 16,
        color: 0xe67e22,
        isDangerToPlayer: false,
        label: '踏浪斩',
      });
      return true;
    }

    case 'W': {
      // 饮潮架势（F 键）：1.5 秒 20% 减伤蓄势，记录 14% 承伤，到期反震 190 码并按阶回血（60%/80%/100%）
      if (isSkillOnCooldown(cds, 'W')) {
        return false;
      }
      const manaCost = skill.manaCost[rankIdx] ?? 45;
      if (!Number.isFinite(liveHero.mana) || liveHero.mana < manaCost) {
        return false;
      }

      const baseCd = skill.cooldown[rankIdx] ?? 15.5;
      const durationTicks = Math.round((skill.duration?.[rankIdx] ?? 1.5) * SIM_TICK_RATE);
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      cds.W = computeCdTicks(baseCd, cdr);

      state.stanceTicks = durationTicks;
      state.stanceCreatedTick = ctx.world.tick;
      state.stanceRankIndex = rankIdx;
      state.stanceStoredDamage = 0;
      state.stanceArmorPen = armorPen;
      upsertStanceDrStatus(ctx, liveHero, state, durationTicks);

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'W',
        pos: { x: liveHero.pos.x, y: liveHero.pos.y },
      });

      ctx.spawnZone({
        team: liveHero.team,
        sourceId: liveHero.id,
        pos: { x: liveHero.pos.x, y: liveHero.pos.y },
        radius: 75,
        remainingTicks: durationTicks,
        totalTicks: durationTicks,
        color: 0xffba7a,
        isDangerToPlayer: false,
        label: '饮潮架势',
      });
      return true;
    }

    case 'E': {
      // 断流锁刃：380×70 直线穿透物理伤 + 30%/40% 减速；命中精英/首领/攻城车拉近并挂 3s「裂浪」印记
      if (isSkillOnCooldown(cds, 'E')) {
        return false;
      }
      const manaCost = skill.manaCost[rankIdx] ?? 55;
      if (!Number.isFinite(liveHero.mana) || liveHero.mana < manaCost) {
        return false;
      }

      const baseCd = skill.cooldown[rankIdx] ?? 15;
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      cds.E = computeCdTicks(baseCd, cdr);
      liveHero.facing = Math.atan2(aimDir.y, aimDir.x);

      const startPos: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };
      const endPos: Vec2 = {
        x: startPos.x + aimDir.x * TIDEBREAKER_E_RANGE,
        y: startPos.y + aimDir.y * TIDEBREAKER_E_RANGE,
      };

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'E',
        pos: startPos,
        targetPos: endPos,
      });

      ctx.spawnProjectile({
        team: liveHero.team,
        sourceId: liveHero.id,
        targetId: null,
        pos: startPos,
        vel: { x: aimDir.x * 1600, y: aimDir.y * 1600 },
        speed: 1600,
        radius: 10,
        damage: 0,
        damageType: 'physical',
        piercing: true,
        ttlTicks: 14,
        color: 0xffba7a,
      });

      const midPos: Vec2 = {
        x: (startPos.x + endPos.x) * 0.5,
        y: (startPos.y + endPos.y) * 0.5,
      };
      const candidates = queryHostilesInRadius(
        ctx,
        midPos,
        TIDEBREAKER_E_RANGE * 0.5 + TIDEBREAKER_E_HALF_WIDTH + 40,
        liveHero,
      );
      const chainDmg =
        ((skill.baseValues[rankIdx] ?? 72) + safeAd * (skill.adRatio ?? 0.56)) *
        damageMult;
      const slowMag = TIDEBREAKER_E_SLOW_BY_RANK[rankIdx] ?? 0.3;

      for (let i = 0; i < candidates.length; i += 1) {
        const enemy = candidates[i]!;
        const { distSq } = pointToSegmentDistSq(enemy.pos, startPos, endPos);
        const hitR = TIDEBREAKER_E_HALF_WIDTH + enemy.radius;
        if (distSq > hitR * hitR) {
          continue;
        }
        const dealt = ctx.applyDamage({
          sourceId: liveHero.id,
          targetId: enemy.id,
          amount: chainDmg,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: startPos,
        });
        if (dealt <= 0 || !isUnitAlive(ctx, enemy)) {
          continue;
        }
        ctx.applyStatus(enemy.id, {
          kind: 'slow',
          sourceId: liveHero.id,
          remainingTicks: TIDEBREAKER_E_SLOW_TICKS,
          magnitude: slowMag,
        });

        if (isPullAndMarkPriorityTarget(enemy)) {
          const toHeroX = liveHero.pos.x - enemy.pos.x;
          const toHeroY = liveHero.pos.y - enemy.pos.y;
          const curDist = Math.hypot(toHeroX, toHeroY);
          const minGap = liveHero.radius + enemy.radius + 14;
          const pullDist = Math.min(
            TIDEBREAKER_E_PULL_MAX_DISTANCE,
            Math.max(0, curDist - minGap),
          );
          if (curDist > 1e-4 && pullDist > 0) {
            displaceUnitSafe(ctx, enemy, {
              x: (toHeroX / curDist) * pullDist,
              y: (toHeroY / curDist) * pullDist,
            });
          }
          upsertMarkStatus(ctx, enemy, liveHero.id, TIDEBREAKER_E_MARK_TICKS);
        }
      }
      return true;
    }

    case 'R': {
      // 沧海一断：620×165 宽幅贯路潮刃，按已损血额外增伤最高 +30%（与被动加法叠加），击碎护盾与玄冥盾卫正面减伤；
      // 沿波次方向多目标依次衰减 12%（下限 55%）；12 级击杀返 6% CD（上限 30%）
      if (isSkillOnCooldown(cds, 'R')) {
        return false;
      }
      const manaCost = skill.manaCost[rankIdx] ?? 95;
      if (!Number.isFinite(liveHero.mana) || liveHero.mana < manaCost) {
        return false;
      }

      const baseCd = skill.cooldown[rankIdx] ?? 48;
      const baseCdTicks = computeCdTicks(baseCd, cdr);
      liveHero.mana = Math.max(0, liveHero.mana - manaCost);
      cds.R = baseCdTicks;
      liveHero.facing = Math.atan2(aimDir.y, aimDir.x);

      const startPos: Vec2 = { x: liveHero.pos.x, y: liveHero.pos.y };
      const endPos: Vec2 = {
        x: startPos.x + aimDir.x * TIDEBREAKER_R_RANGE,
        y: startPos.y + aimDir.y * TIDEBREAKER_R_RANGE,
      };

      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: liveHero.id,
        slot: 'R',
        pos: startPos,
        targetPos: endPos,
      });

      const midPos: Vec2 = {
        x: (startPos.x + endPos.x) * 0.5,
        y: (startPos.y + endPos.y) * 0.5,
      };
      const candidates = queryHostilesInRadius(
        ctx,
        midPos,
        TIDEBREAKER_R_RANGE * 0.5 + TIDEBREAKER_R_HALF_WIDTH + 45,
        liveHero,
      );

      const ultExtraMissingBonus =
        (missingHpRatio / TIDEBREAKER_MAX_MISSING_HP_RATIO) * TIDEBREAKER_R_MAX_MISSING_BONUS;
      // 被动低血增伤与大招额外低血增伤采用相加而非双乘区叠乘，防止残血破盾一击超模
      const baseUltDamage =
        ((skill.baseValues[rankIdx] ?? 195) + safeAd * (skill.adRatio ?? 0.92)) *
        (damageMult + ultExtraMissingBonus);

      const targetsInCorridor: Array<{ unit: UnitState; t: number }> = [];
      for (let i = 0; i < candidates.length; i += 1) {
        const enemy = candidates[i]!;
        const { distSq, t } = pointToSegmentDistSq(enemy.pos, startPos, endPos);
        const hitR = TIDEBREAKER_R_HALF_WIDTH + enemy.radius;
        if (distSq <= hitR * hitR) {
          targetsInCorridor.push({ unit: enemy, t });
        }
      }
      targetsInCorridor.sort((a, b) => a.t - b.t || a.unit.id - b.unit.id);

      let kills = 0;
      let hitOrder = 0;
      let shieldShatterCount = 0;
      let firstShatterPos: Vec2 | null = null;
      for (let i = 0; i < targetsInCorridor.length; i += 1) {
        const enemy = targetsInCorridor[i]!.unit;
        if (!isUnitAlive(ctx, enemy) || hasActiveStatus(enemy, 'invulnerable')) {
          continue;
        }
        const isBeast = enemy.kind === 'beast';
        const prevShield = isBeast ? enemy.shield : 0;
        const prevStatuses = isBeast ? enemy.statuses.map((s) => ({ ...s })) : null;
        const willShatter = willTidebreakerRShatterTarget(startPos, enemy);
        shatterTargetDefenses(enemy, rankIdx);
        onTargetShieldMutated?.(enemy);
        const perTargetDamage = baseUltDamage * computeTidebreakerRTargetMultiplier(hitOrder);
        const effectiveAmount = isHittingShieldFront(startPos, enemy)
          ? perTargetDamage / (1 - SHIELD_MINION_FRONT_REDUCTION)
          : perTargetDamage;
        const dealt = ctx.applyDamage({
          sourceId: liveHero.id,
          targetId: enemy.id,
          amount: effectiveAmount,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: startPos,
        });
        if (dealt <= 0) {
          if (isBeast && prevStatuses) {
            enemy.shield = prevShield;
            enemy.statuses = prevStatuses;
            onTargetShieldMutated?.(enemy);
          }
          continue;
        }
        hitOrder += 1;
        if (willShatter) {
          shieldShatterCount += 1;
          if (!firstShatterPos) {
            firstShatterPos = { x: enemy.pos.x, y: enemy.pos.y };
          }
        }
        if (!isUnitAlive(ctx, enemy)) {
          kills += 1;
        }
      }

      state.lastRKillCount = kills;
      let refundFraction = 0;
      if (rankIdx >= 1 && kills > 0) {
        refundFraction = Math.min(
          TIDEBREAKER_R_MAX_KILL_REFUND,
          kills * TIDEBREAKER_R_KILL_REFUND_PER_KILL,
        );
        cds.R = Math.max(1, Math.round(baseCdTicks * (1 - refundFraction)));
      }
      state.lastRRefundPct = refundFraction;
      state.lastRBannerTicks = kills > 0 ? TIDEBREAKER_R_BANNER_TICKS : 0;
      state.lastRShieldShatterCount = shieldShatterCount;
      state.rSummaryFlashTicks =
        kills > 0 || shieldShatterCount > 0 ? TIDEBREAKER_R_SUMMARY_FLASH_TICKS : 0;

      // 沿 620 码兵线铺开 3 段半透明潮刃光域
      for (const distAlong of [140, 320, 500]) {
        ctx.spawnZone({
          team: liveHero.team,
          sourceId: liveHero.id,
          pos: {
            x: startPos.x + aimDir.x * distAlong,
            y: startPos.y + aimDir.y * distAlong,
          },
          radius: 88,
          remainingTicks: 24,
          totalTicks: 24,
          color: 0xe67e22,
          isDangerToPlayer: false,
          label: '沧海一断',
        });
      }

      if (shieldShatterCount > 0 && firstShatterPos) {
        ctx.spawnZone({
          team: liveHero.team,
          sourceId: liveHero.id,
          pos: firstShatterPos,
          radius: 74,
          remainingTicks: TIDEBREAKER_R_SHATTER_VFX_TICKS,
          totalTicks: TIDEBREAKER_R_SHATTER_VFX_TICKS,
          color: 0xffba7a,
          isDangerToPlayer: false,
          label: '断潮破盾',
        });
      }
      return true;
    }
  }
}

// ── 断潮客技能 1:1 战术预览助手（与 castTidebreakerSkill / fireStanceCounterBurst 共享唯一事实源） ──

export interface TidebreakerPlayBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface TidebreakerQPreview {
  readonly isQ2: boolean;
  readonly startPos: Vec2;
  readonly endPos: Vec2;
  readonly aimDir: Vec2;
  readonly dashDistance: number;
  readonly radius: number;
  readonly hitTargetIds: readonly EntityId[];
  readonly executeTargetIds: readonly EntityId[];
  readonly expectedDamage: number;
  readonly executeDamage: number;
  readonly passiveDamageMultiplier: number;
  readonly blockedByRoot: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface TidebreakerWPreview {
  readonly radius: number;
  readonly hitTargetIds: readonly EntityId[];
  readonly damageReductionPercent: number;
  readonly recordRatioPercent: number;
  readonly maxStorableDamage: number;
  readonly currentStoredDamage: number;
  readonly expectedBurstDamage: number;
  readonly expectedHeal: number;
  readonly passiveDamageMultiplier: number;
  readonly durationSeconds: number;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface TidebreakerEPullPreview {
  readonly targetId: EntityId;
  readonly fromPos: Vec2;
  readonly toPos: Vec2;
}

export interface TidebreakerEPreview {
  readonly startPos: Vec2;
  readonly endPos: Vec2;
  readonly aimDir: Vec2;
  readonly range: number;
  readonly halfWidth: number;
  readonly hitTargetIds: readonly EntityId[];
  readonly pullAndMarkTargetIds: readonly EntityId[];
  readonly pullPreviews: readonly TidebreakerEPullPreview[];
  readonly expectedDamage: number;
  readonly passiveDamageMultiplier: number;
  readonly slowPercent: number;
  readonly markDurationSeconds: number;
  readonly markHealPerAttack: number;
  readonly qCdReduceSeconds: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

function clampPosToBounds(
  pos: Vec2,
  radius: number,
  mapWidth: number,
  mapHeight: number,
  playBounds?: TidebreakerPlayBounds,
): Vec2 {
  const safeR = safeNonNegative(radius);
  const safeW = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : 1200;
  const safeH = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : 1800;
  let minX = Math.min(safeR, safeW / 2);
  let maxX = Math.max(minX, safeW - safeR);
  let minY = Math.min(safeR, safeH / 2);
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
    x: Math.min(maxX, Math.max(minX, safeX)),
    y: Math.min(maxY, Math.max(minY, safeY)),
  };
}

/**
 * 计算断潮客 Q1「踏浪斩」动态突进（[80, 250] 码，含 playBounds 裁剪）与 Q2「回潮斩」145 码环斩/35% 斩杀预览（与实算 1:1 对齐）。
 */
export function computeTidebreakerQPreview(
  hero: UnitState,
  units: readonly UnitState[],
  q2Ready = false,
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  playBounds?: TidebreakerPlayBounds,
): TidebreakerQPreview {
  const def = getHeroDefinition('tidebreaker');
  const skill = def.skills.Q;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('Q', level);
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const isQ2 = Boolean(q2Ready);
  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const blockedByRoot = !isQ2 && hasRootStatus(hero);
  const blockedByControl = hasControlLock(hero);
  const heroAlive = hero.alive && Number.isFinite(hero.hp) && hero.hp > 0;
  const canCast = heroAlive && originValid && rankIdx >= 0 && !blockedByRoot && !blockedByControl;

  const startPos = clampPosToBounds(hero.pos, hero.radius, mapWidth, mapHeight, playBounds);
  const aimDir = resolveAimDirection(hero, targetPos);
  const { damageMult } = getTidebreakerPassiveBonuses(hero);
  const expectedDamage =
    ((skill.baseValues[effectiveIdx] ?? 55) +
      safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.5)) *
    damageMult;
  const executeDamage = isQ2
    ? expectedDamage * TIDEBREAKER_Q2_EXECUTE_MULT
    : expectedDamage;

  const hitTargetIds: EntityId[] = [];
  const executeTargetIds: EntityId[] = [];

  if (isQ2) {
    if (originValid) {
      const radiusSq = TIDEBREAKER_Q2_RADIUS * TIDEBREAKER_Q2_RADIUS;
      for (let i = 0; i < units.length; i += 1) {
        const enemy = units[i]!;
        if (
          !enemy.alive ||
          !Number.isFinite(enemy.hp) ||
          enemy.hp <= 0 ||
          !Number.isFinite(enemy.maxHp) ||
          enemy.maxHp <= 0 ||
          enemy.team === hero.team ||
          !Number.isFinite(enemy.pos.x) ||
          !Number.isFinite(enemy.pos.y) ||
          hasInvulnerableStatus(enemy) ||
          shouldSkipDormantNeutralBeast(hero, enemy, {
            isSelfCenteredAoe: true,
            originPos: hero.pos,
          })
        ) {
          continue;
        }
        const dx = enemy.pos.x - hero.pos.x;
        const dy = enemy.pos.y - hero.pos.y;
        const distSq = dx * dx + dy * dy;
        if (!Number.isFinite(distSq) || distSq > radiusSq) {
          continue;
        }
        hitTargetIds.push(enemy.id);
        if (enemy.hp / Math.max(1, enemy.maxHp) < TIDEBREAKER_Q2_EXECUTE_HP_RATIO) {
          executeTargetIds.push(enemy.id);
        }
      }
    }

    hitTargetIds.sort((a, b) => a - b);
    executeTargetIds.sort((a, b) => a - b);

    return {
      isQ2: true,
      startPos,
      endPos: { x: startPos.x, y: startPos.y },
      aimDir,
      dashDistance: 0,
      radius: TIDEBREAKER_Q2_RADIUS,
      hitTargetIds,
      executeTargetIds,
      expectedDamage,
      executeDamage,
      passiveDamageMultiplier: damageMult,
      blockedByRoot: false,
      blockedByControl,
      canCast,
    };
  }

  const rawDashDist = resolveTidebreakerQDashDistance(hero, targetPos);
  const endPos = clampPosToBounds(
    {
      x: startPos.x + aimDir.x * rawDashDist,
      y: startPos.y + aimDir.y * rawDashDist,
    },
    hero.radius,
    mapWidth,
    mapHeight,
    playBounds,
  );
  const dashDistance = Math.hypot(endPos.x - startPos.x, endPos.y - startPos.y);

  if (originValid) {
    for (let i = 0; i < units.length; i += 1) {
      const enemy = units[i]!;
      if (
        !enemy.alive ||
        !Number.isFinite(enemy.hp) ||
        enemy.hp <= 0 ||
        !Number.isFinite(enemy.maxHp) ||
        enemy.maxHp <= 0 ||
        enemy.team === hero.team ||
        !Number.isFinite(enemy.pos.x) ||
        !Number.isFinite(enemy.pos.y) ||
        hasInvulnerableStatus(enemy) ||
        shouldSkipDormantNeutralBeast(hero, enemy)
      ) {
        continue;
      }
      const enemyRadius = safeNonNegative(enemy.radius);
      const { distSq } = pointToSegmentDistSq(enemy.pos, startPos, endPos);
      const capRad = TIDEBREAKER_Q_CAPSULE_HALF_WIDTH + enemyRadius;
      const endDist = Math.hypot(enemy.pos.x - endPos.x, enemy.pos.y - endPos.y);
      if (
        Number.isFinite(distSq) &&
        Number.isFinite(endDist) &&
        (distSq <= capRad * capRad || endDist <= TIDEBREAKER_Q_END_RADIUS + enemyRadius)
      ) {
        hitTargetIds.push(enemy.id);
      }
    }
  }

  hitTargetIds.sort((a, b) => a - b);

  return {
    isQ2: false,
    startPos,
    endPos,
    aimDir,
    dashDistance,
    radius: TIDEBREAKER_Q_END_RADIUS,
    hitTargetIds,
    executeTargetIds,
    expectedDamage,
    executeDamage,
    passiveDamageMultiplier: damageMult,
    blockedByRoot,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算断潮客 W(F)「饮潮架势」190 码反震命中范围、减伤/记录比例、存储上限及叠加被动残血倍率的预计反震伤与按阶回血（60%/80%/100%，与实算 1:1 对齐）。
 */
export function computeTidebreakerWPreview(
  hero: UnitState,
  units: readonly UnitState[],
  currentStoredDamage = 0,
): TidebreakerWPreview {
  const def = getHeroDefinition('tidebreaker');
  const skill = def.skills.W;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('W', level);
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const blockedByControl = hasControlLock(hero);
  const heroAlive = hero.alive && Number.isFinite(hero.hp) && hero.hp > 0;
  const canCast = heroAlive && originValid && rankIdx >= 0 && !blockedByControl;

  const maxStorableDamage =
    Number.isFinite(hero.maxHp) && hero.maxHp > 0
      ? hero.maxHp * TIDEBREAKER_W_MAX_STORED_HP_RATIO
      : 400;
  const sanitizedStoredDamage = Math.min(
    maxStorableDamage,
    safeNonNegative(currentStoredDamage),
  );
  const { damageMult } = getTidebreakerPassiveBonuses(hero);
  const expectedBurstDamage =
    ((skill.baseValues[effectiveIdx] ?? 58) +
      safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.4) +
      sanitizedStoredDamage) *
    damageMult;
  const healRatio =
    TIDEBREAKER_W_HEAL_RATIO_BY_RANK[effectiveIdx] ??
    TIDEBREAKER_W_HEAL_RATIO_BY_RANK[TIDEBREAKER_W_HEAL_RATIO_BY_RANK.length - 1] ??
    1;
  const emberHealMult = heroHasItemPassive(hero, 'ember_blessing')
    ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
    : 1;
  const expectedHeal = sanitizedStoredDamage * healRatio * emberHealMult;
  const durationSeconds = skill.duration?.[effectiveIdx] ?? 1.5;

  const hitTargetIds: EntityId[] = [];
  if (originValid) {
    const radiusSq = TIDEBREAKER_W_BURST_RADIUS * TIDEBREAKER_W_BURST_RADIUS;
    for (let i = 0; i < units.length; i += 1) {
      const enemy = units[i]!;
      if (
        !enemy.alive ||
        !Number.isFinite(enemy.hp) ||
        enemy.hp <= 0 ||
        !Number.isFinite(enemy.maxHp) ||
        enemy.maxHp <= 0 ||
        enemy.team === hero.team ||
        !Number.isFinite(enemy.pos.x) ||
        !Number.isFinite(enemy.pos.y) ||
        hasInvulnerableStatus(enemy) ||
        shouldSkipDormantNeutralBeast(hero, enemy, {
          isSelfCenteredAoe: true,
          originPos: hero.pos,
        })
      ) {
        continue;
      }
      const dx = enemy.pos.x - hero.pos.x;
      const dy = enemy.pos.y - hero.pos.y;
      const distSq = dx * dx + dy * dy;
      if (!Number.isFinite(distSq) || distSq > radiusSq) {
        continue;
      }
      hitTargetIds.push(enemy.id);
    }
  }
  hitTargetIds.sort((a, b) => a - b);

  return {
    radius: TIDEBREAKER_W_BURST_RADIUS,
    hitTargetIds,
    damageReductionPercent: Math.round(TIDEBREAKER_W_DR * 100),
    recordRatioPercent: Math.round(TIDEBREAKER_W_RECORD_RATIO * 100),
    maxStorableDamage,
    currentStoredDamage: sanitizedStoredDamage,
    expectedBurstDamage,
    expectedHeal,
    passiveDamageMultiplier: damageMult,
    durationSeconds,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算断潮客 E「断流锁刃」380×70 穿透走廊、精英/攻城车/首领/巨兽拉近位移（含 playBounds 裁剪）与「裂浪」印记收益预览（与实算 1:1 对齐）。
 */
export function computeTidebreakerEPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  playBounds?: TidebreakerPlayBounds,
): TidebreakerEPreview {
  const def = getHeroDefinition('tidebreaker');
  const skill = def.skills.E;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('E', level);
  const unlocked = rankIdx >= 0;
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const blockedByControl = hasControlLock(hero);
  const heroAlive = hero.alive && Number.isFinite(hero.hp) && hero.hp > 0;
  const canCast = heroAlive && originValid && unlocked && !blockedByControl;

  const startPos: Vec2 = originValid ? { x: hero.pos.x, y: hero.pos.y } : { x: 0, y: 0 };
  const aimDir = resolveAimDirection(hero, targetPos);
  const endPos: Vec2 = {
    x: startPos.x + aimDir.x * TIDEBREAKER_E_RANGE,
    y: startPos.y + aimDir.y * TIDEBREAKER_E_RANGE,
  };
  const { damageMult } = getTidebreakerPassiveBonuses(hero);
  const expectedDamage =
    ((skill.baseValues[effectiveIdx] ?? 72) +
      safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.56)) *
    damageMult;
  const slowPercent = Math.round((TIDEBREAKER_E_SLOW_BY_RANK[effectiveIdx] ?? 0.3) * 100);
  const markDurationSeconds = Number((TIDEBREAKER_E_MARK_TICKS / SIM_TICK_RATE).toFixed(2));
  const heroMaxHp = Number.isFinite(hero.maxHp) && hero.maxHp > 0 ? hero.maxHp : 0;
  const emberHealMult = heroHasItemPassive(hero, 'ember_blessing')
    ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
    : 1;
  const markHealPerAttack =
    (TIDEBREAKER_E_MARK_HEAL_BASE + heroMaxHp * TIDEBREAKER_E_MARK_HEAL_HP_RATIO) *
    emberHealMult;
  const qCdReduceSeconds = Number(
    (TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS / SIM_TICK_RATE).toFixed(2),
  );

  const hitTargetIds: EntityId[] = [];
  const pullAndMarkTargetIds: EntityId[] = [];
  const pullPreviews: TidebreakerEPullPreview[] = [];

  if (originValid) {
    const heroRadius = safeNonNegative(hero.radius);
    for (let i = 0; i < units.length; i += 1) {
      const enemy = units[i]!;
      if (
        !enemy.alive ||
        !Number.isFinite(enemy.hp) ||
        enemy.hp <= 0 ||
        !Number.isFinite(enemy.maxHp) ||
        enemy.maxHp <= 0 ||
        enemy.team === hero.team ||
        !Number.isFinite(enemy.pos.x) ||
        !Number.isFinite(enemy.pos.y) ||
        hasInvulnerableStatus(enemy) ||
        shouldSkipDormantNeutralBeast(hero, enemy)
      ) {
        continue;
      }
      const enemyRadius = safeNonNegative(enemy.radius);
      const { distSq } = pointToSegmentDistSq(enemy.pos, startPos, endPos);
      const hitR = TIDEBREAKER_E_HALF_WIDTH + enemyRadius;
      if (!Number.isFinite(distSq) || distSq > hitR * hitR) {
        continue;
      }
      hitTargetIds.push(enemy.id);

      if (isPullAndMarkPriorityTarget(enemy)) {
        pullAndMarkTargetIds.push(enemy.id);
        if (enemy.kind !== 'tower' && enemy.kind !== 'beacon') {
          const toHeroX = startPos.x - enemy.pos.x;
          const toHeroY = startPos.y - enemy.pos.y;
          const curDist = Math.hypot(toHeroX, toHeroY);
          const minGap = heroRadius + enemyRadius + 14;
          const pullDist = Math.min(
            TIDEBREAKER_E_PULL_MAX_DISTANCE,
            Math.max(0, curDist - minGap),
          );
          let toPos: Vec2 = { x: enemy.pos.x, y: enemy.pos.y };
          if (Number.isFinite(curDist) && curDist > 1e-4 && pullDist > 0) {
            toPos = clampPosToBounds(
              {
                x: enemy.pos.x + (toHeroX / curDist) * pullDist,
                y: enemy.pos.y + (toHeroY / curDist) * pullDist,
              },
              enemyRadius,
              mapWidth,
              mapHeight,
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
  }

  hitTargetIds.sort((a, b) => a - b);
  pullAndMarkTargetIds.sort((a, b) => a - b);
  pullPreviews.sort((a, b) => a.targetId - b.targetId);

  return {
    startPos,
    endPos,
    aimDir,
    range: TIDEBREAKER_E_RANGE,
    halfWidth: TIDEBREAKER_E_HALF_WIDTH,
    hitTargetIds,
    pullAndMarkTargetIds,
    pullPreviews,
    expectedDamage,
    passiveDamageMultiplier: damageMult,
    slowPercent,
    markDurationSeconds,
    markHealPerAttack,
    qCdReduceSeconds,
    unlocked,
    blockedByControl,
    canCast,
  };
}
