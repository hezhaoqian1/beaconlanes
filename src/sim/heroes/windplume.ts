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
import {
  computeEffectiveCooldown,
  type ComputeHeroStatsOptions,
} from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel, syncHeroUnitStats } from './leveling';

// ── 被动「顺风连弦」常量 ────────────────────────────────────────────
export const WINDPLUME_MAX_STACKS = 6;
export const WINDPLUME_STACK_AS_PER_STACK = 0.035;
export const WINDPLUME_STACK_MS_PER_STACK = 0.03;
export const WINDPLUME_STACK_DURATION_TICKS = 4 * SIM_TICK_RATE; // 4.0s
export const WINDPLUME_KITE_MOVE_THRESHOLD = 18;
export const WINDPLUME_PIERCING_SHOT_INTERVAL = 4;
export const WINDPLUME_PIERCING_SHOT_AD_RATIO = 0.6;
export const WINDPLUME_PIERCE_EXTRA_RANGE = 200;
export const WINDPLUME_PIERCE_HALF_WIDTH = 28;
export const WINDPLUME_PIERCE_VFX_TICKS = 14;
export const WINDPLUME_PIERCE_FLASH_TICKS = Math.round(1.8 * SIM_TICK_RATE); // 1.8s = 108 ticks

// ── Q「疾羽齐射」常量 ───────────────────────────────────────────────
export const WINDPLUME_Q_SPREAD_ANGLES_RAD: readonly number[] = Object.freeze([
  (-24 * Math.PI) / 180,
  (-12 * Math.PI) / 180,
  0,
  (12 * Math.PI) / 180,
  (24 * Math.PI) / 180,
]);
export const WINDPLUME_Q_ARROW_HALF_WIDTH = 20;
export const WINDPLUME_Q_MAX_PIERCE_TARGETS = 3;
export const WINDPLUME_Q_PIERCE_DAMAGE_FALLOFF = 0.8;
export const WINDPLUME_Q_REPEAT_HIT_MULT = 0.35;
export const WINDPLUME_Q_SLOW_MAGNITUDE = 0.2;

// ── W「回风踏步」常量 ───────────────────────────────────────────────
export const WINDPLUME_W_DASH_DISTANCE = 240;
export const WINDPLUME_W_KNOCKBACK_DISTANCE = 70;
export const WINDPLUME_W_SLOW_MAGNITUDE = 0.35;
export const WINDPLUME_W_RANGE_BONUS = 45;
export const WINDPLUME_W_RANGE_BUFF_TICKS = 2 * SIM_TICK_RATE; // 2.0s

// ── E「猎风印羽」常量 ───────────────────────────────────────────────
// 保留既有导出名以兼容调用方，单次上限对所有高血目标（精英、攻城车、首领、巨兽）统一生效
export const WINDPLUME_E_BOSS_DAMAGE_CAPS: readonly number[] = Object.freeze([60, 85]);
export const WINDPLUME_E_SPECIAL_ARMOR_PEN: readonly number[] = Object.freeze([18, 28]);

// ── R「长风贯岳」常量 ───────────────────────────────────────────────
export const WINDPLUME_R_LONG_RANGE_THRESHOLD = 450;
export const WINDPLUME_R_BONUS_MULT = 1.2;
export const WINDPLUME_R_TAILWIND_TICKS = 4 * SIM_TICK_RATE; // 4.0s
export const WINDPLUME_R_TAILWIND_HASTE = 0.25;
export const WINDPLUME_R_SNIPE_VFX_TICKS = 18;
export const WINDPLUME_R_SNIPE_FLASH_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 2.5s = 150 ticks

interface ActiveCyclone {
  remainingTicks: number;
  createdTick: number;
}

interface ActiveTailwindCorridor {
  start: Vec2;
  dir: Vec2;
  length: number;
  halfWidth: number;
  remainingTicks: number;
  pulseCountdown: number;
  createdTick: number;
}

export interface WindplumeRuntimeState {
  windStacks: number;
  windDecayTicks: number;
  windDecayUpdatedTick: number;
  lastPos: Vec2 | null;
  movedSinceLastAttack: number;
  attackCounter: number;
  wRangeBuffTicks: number;
  wRangeBuffUpdatedTick: number;
  eBuffTicks: number;
  eBuffUpdatedTick: number;
  eRankIndex: number;
  lastPierceHitCount: number;
  pierceFlashTicks: number;
  lastRHitCount: number;
  lastRBonusHitCount: number;
  rSummaryFlashTicks: number;
  cyclones: ActiveCyclone[];
  tailwinds: ActiveTailwindCorridor[];
}

export interface WindplumeHudSnapshot {
  readonly windStacks: number;
  readonly maxWindStacks: number;
  readonly windRemainingSeconds: number;
  readonly kiteReady: boolean;
  readonly shotsUntilPiercing: number;
  readonly nextShotIsPiercing: boolean;
  readonly wRangeBuffRemainingSeconds: number;
  readonly eBuffRemainingSeconds: number;
  readonly activeCyclones: number;
  readonly activeTailwinds: number;
  /** 距离下一次走 A 刷新风势阈值（18 码）的位移进度 0~1。 */
  readonly kiteMoveProgressRatio?: number;
  /** 当前「风势」提供的攻速百分比（0~21，每层 +3.5%）。 */
  readonly bonusAttackSpeedPercent?: number;
  /** 当前「风势」提供的移速百分比（0~18，每层 +3%）。 */
  readonly bonusMoveSpeedPercent?: number;
  /** 最近一次第 4 箭「贯风箭」穿透命中的敌军数量（闪耀期内有效）。 */
  readonly lastPierceHitCount?: number;
  /** 第 4 箭「贯风箭」射出后的简洁反馈剩余秒数。 */
  readonly pierceFlashRemainingSeconds?: number;
  /** 当前 12 级 R「顺风加速带」最长剩余秒数（无生效风带时为 0）。 */
  readonly tailwindRemainingSeconds?: number;
  /** 最近一次 R「长风贯岳」穿透命中总数（闪耀期内有效）。 */
  readonly lastRHitCount?: number;
  /** 最近一次 R 触发对空/远距（>=450 码）+20% 狙击加成的目标数。 */
  readonly lastRBonusHitCount?: number;
  /** 最近一次 R 贯通战报剩余秒数。 */
  readonly rSummaryFlashRemainingSeconds?: number;
}

export function createWindplumeRuntimeState(): WindplumeRuntimeState {
  return {
    windStacks: 0,
    windDecayTicks: 0,
    windDecayUpdatedTick: -1,
    lastPos: null,
    movedSinceLastAttack: 0,
    attackCounter: 0,
    wRangeBuffTicks: 0,
    wRangeBuffUpdatedTick: -1,
    eBuffTicks: 0,
    eBuffUpdatedTick: -1,
    eRankIndex: 0,
    lastPierceHitCount: 0,
    pierceFlashTicks: 0,
    lastRHitCount: 0,
    lastRBonusHitCount: 0,
    rSummaryFlashTicks: 0,
    cyclones: [],
    tailwinds: [],
  };
}

export function snapshotWindplumeRuntime(
  state: WindplumeRuntimeState | undefined,
): WindplumeHudSnapshot {
  if (!state) {
    return {
      windStacks: 0,
      maxWindStacks: WINDPLUME_MAX_STACKS,
      windRemainingSeconds: 0,
      kiteReady: false,
      shotsUntilPiercing: WINDPLUME_PIERCING_SHOT_INTERVAL,
      nextShotIsPiercing: false,
      wRangeBuffRemainingSeconds: 0,
      eBuffRemainingSeconds: 0,
      activeCyclones: 0,
      activeTailwinds: 0,
      kiteMoveProgressRatio: 0,
      bonusAttackSpeedPercent: 0,
      bonusMoveSpeedPercent: 0,
      lastPierceHitCount: 0,
      pierceFlashRemainingSeconds: 0,
      tailwindRemainingSeconds: 0,
      lastRHitCount: 0,
      lastRBonusHitCount: 0,
      rSummaryFlashRemainingSeconds: 0,
    };
  }
  const mod = state.attackCounter % WINDPLUME_PIERCING_SHOT_INTERVAL;
  const shotsUntilPiercing = WINDPLUME_PIERCING_SHOT_INTERVAL - mod;
  let maxTailwindTicks = 0;
  for (const corridor of state.tailwinds) {
    if (corridor.remainingTicks > maxTailwindTicks) {
      maxTailwindTicks = corridor.remainingTicks;
    }
  }
  const kiteMoveProgressRatio = Number(
    Math.max(0, Math.min(1, state.movedSinceLastAttack / WINDPLUME_KITE_MOVE_THRESHOLD)).toFixed(2),
  );
  return {
    windStacks: state.windStacks,
    maxWindStacks: WINDPLUME_MAX_STACKS,
    windRemainingSeconds: Number((state.windDecayTicks / SIM_TICK_RATE).toFixed(2)),
    kiteReady: state.movedSinceLastAttack >= WINDPLUME_KITE_MOVE_THRESHOLD,
    shotsUntilPiercing,
    nextShotIsPiercing: shotsUntilPiercing === 1,
    wRangeBuffRemainingSeconds: Number((state.wRangeBuffTicks / SIM_TICK_RATE).toFixed(2)),
    eBuffRemainingSeconds: Number((state.eBuffTicks / SIM_TICK_RATE).toFixed(2)),
    activeCyclones: state.cyclones.length,
    activeTailwinds: state.tailwinds.length,
    kiteMoveProgressRatio,
    bonusAttackSpeedPercent:
      Math.round(state.windStacks * WINDPLUME_STACK_AS_PER_STACK * 1000) / 10,
    bonusMoveSpeedPercent: Math.round(state.windStacks * WINDPLUME_STACK_MS_PER_STACK * 100),
    lastPierceHitCount: state.pierceFlashTicks > 0 ? state.lastPierceHitCount : 0,
    pierceFlashRemainingSeconds: Number((state.pierceFlashTicks / SIM_TICK_RATE).toFixed(2)),
    tailwindRemainingSeconds: Number((maxTailwindTicks / SIM_TICK_RATE).toFixed(2)),
    lastRHitCount: state.rSummaryFlashTicks > 0 ? state.lastRHitCount : 0,
    lastRBonusHitCount: state.rSummaryFlashTicks > 0 ? state.lastRBonusHitCount : 0,
    rSummaryFlashRemainingSeconds: Number((state.rSummaryFlashTicks / SIM_TICK_RATE).toFixed(2)),
  };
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

function rotateDir(dir: Vec2, angleRad: number): Vec2 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: dir.x * c - dir.y * s,
    y: dir.x * s + dir.y * c,
  };
}

function distanceToRay(
  origin: Vec2,
  dir: Vec2,
  point: Vec2,
): { along: number; perp: number } {
  const rx = point.x - origin.x;
  const ry = point.y - origin.y;
  const along = rx * dir.x + ry * dir.y;
  const perp = Math.abs(rx * -dir.y + ry * dir.x);
  return { along, perp };
}

/**
 * 叠加「风势」层数。仅在 0→1 起表或 refreshTimer === true（如走 A 普攻或有效滑步的 W 命中）时将时长刷新为 4s，
 * 避免原地站桩无限续期满层风势。
 */
function addWindStacks(
  state: WindplumeRuntimeState,
  count: number,
  refreshTimer: boolean,
  currentTick: number,
): void {
  if (count <= 0) {
    return;
  }
  const wasEmpty = state.windStacks === 0 || state.windDecayTicks <= 0;
  state.windStacks = Math.min(WINDPLUME_MAX_STACKS, state.windStacks + count);
  if (wasEmpty || refreshTimer) {
    state.windDecayTicks = WINDPLUME_STACK_DURATION_TICKS;
    state.windDecayUpdatedTick = currentTick;
  }
}

export function getWindplumeStatOptions(
  state: WindplumeRuntimeState | undefined,
): ComputeHeroStatsOptions | undefined {
  if (!state) {
    return undefined;
  }
  const bonusAttackSpeedPct = state.windStacks * WINDPLUME_STACK_AS_PER_STACK;
  const moveSpeedMultiplier = 1 + state.windStacks * WINDPLUME_STACK_MS_PER_STACK;
  const bonusAttackRange = state.wRangeBuffTicks > 0 ? WINDPLUME_W_RANGE_BONUS : 0;
  if (bonusAttackSpeedPct === 0 && moveSpeedMultiplier === 1 && bonusAttackRange === 0) {
    return undefined;
  }
  return {
    ...(bonusAttackSpeedPct > 0 ? { bonusStats: { attackSpeedPct: bonusAttackSpeedPct } } : {}),
    moveSpeedMultiplier,
    bonusAttackRange,
  };
}

export function syncWindplumeDynamicStats(
  hero: UnitState,
  state: WindplumeRuntimeState,
  extraStatOpts?: ComputeHeroStatsOptions,
): void {
  const wpOpts = getWindplumeStatOptions(state);
  syncHeroUnitStats(
    hero,
    extraStatOpts || wpOpts ? { ...extraStatOpts, ...wpOpts } : undefined,
  );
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
  if (hasControlLock(hero)) {
    return { ok: false };
  }
  // Root blocks movement/dash skills (W「回风踏步」), matching SimWorld's root semantics
  if (
    slot === 'W' &&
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
  const skillDef = getHeroDefinition('windplume').skills[slot];
  const manaCost = skillDef.manaCost[rankIdx] ?? 0;
  const baseCd = skillDef.cooldown[rankIdx] ?? 1;
  if (!Number.isFinite(hero.mana) || hero.mana < manaCost) {
    return { ok: false };
  }
  return { ok: true, rankIdx, manaCost, baseCd };
}

function commitSkillCostAndCooldown(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  manaCost: number,
  baseCd: number,
  cdr: number,
  targetPos?: Vec2,
): void {
  hero.mana = Math.max(0, hero.mana - manaCost);
  const cooldowns = ensureSkillCooldownRecord(hero);
  const effectiveCd = computeEffectiveCooldown(baseCd, cdr);
  cooldowns[slot] = Math.max(1, Math.round(effectiveCd * SIM_TICK_RATE));
  ctx.emitEvent({
    type: 'skill_cast',
    tick: ctx.world.tick,
    heroId: hero.id,
    slot,
    pos: { x: hero.pos.x, y: hero.pos.y },
    ...(targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)
      ? { targetPos: { x: targetPos.x, y: targetPos.y } }
      : {}),
  });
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

function getLiveEnemies(ctx: SimContext, caster: UnitState): UnitState[] {
  const result: UnitState[] = [];
  for (const snapshot of ctx.world.units) {
    const live = ctx.getUnit(snapshot.id) ?? snapshot;
    if (
      live.alive &&
      live.hp > 0 &&
      live.team !== caster.team &&
      !shouldSkipDormantNeutralBeast(caster, live)
    ) {
      result.push(live);
    }
  }
  return result;
}

function applyTailwindHastePulse(
  ctx: SimContext,
  hero: UnitState,
  corridor: ActiveTailwindCorridor,
): void {
  const duration = Math.min(20, corridor.remainingTicks);
  if (duration <= 0) {
    return;
  }
  for (const snapshot of ctx.world.units) {
    const ally = ctx.getUnit(snapshot.id) ?? snapshot;
    if (!ally.alive || ally.hp <= 0 || ally.team !== hero.team) continue;
    if (ally.kind !== 'hero' && ally.kind !== 'minion') continue;
    const proj = distanceToRay(corridor.start, corridor.dir, ally.pos);
    if (
      proj.along >= 0 &&
      proj.along <= corridor.length &&
      proj.perp <= corridor.halfWidth + ally.radius
    ) {
      // Refresh in-place so haste never stacks additively past +25%
      const existing = ally.statuses.find(
        (s) =>
          s.kind === 'haste' &&
          s.sourceId === hero.id &&
          s.magnitude === WINDPLUME_R_TAILWIND_HASTE,
      );
      if (existing) {
        existing.remainingTicks = Math.max(existing.remainingTicks, duration);
      } else {
        ctx.applyStatus(ally.id, {
          kind: 'haste',
          sourceId: hero.id,
          remainingTicks: duration,
          magnitude: WINDPLUME_R_TAILWIND_HASTE,
        });
      }
    }
  }
}

function tickPersistentZones(
  ctx: SimContext,
  hero: UnitState,
  state: WindplumeRuntimeState,
): void {
  const currentTick = ctx.world.tick;
  // Active W origin cyclones rely on ZoneEffectState.slowMagnitude inside SimWorld;
  // track remainingTicks here solely for accurate HUD snapshots (zero duplicate status stacking).
  for (let i = state.cyclones.length - 1; i >= 0; i -= 1) {
    const cyclone = state.cyclones[i];
    if (!cyclone) continue;
    if (cyclone.createdTick === currentTick) {
      cyclone.createdTick = -1;
      continue;
    }
    cyclone.remainingTicks -= 1;
    if (cyclone.remainingTicks <= 0) {
      state.cyclones.splice(i, 1);
    }
  }

  // Active Lv12 R tailwind corridors continue ticking and expire cleanly on final tick
  for (let i = state.tailwinds.length - 1; i >= 0; i -= 1) {
    const corridor = state.tailwinds[i];
    if (!corridor) continue;
    if (corridor.createdTick === currentTick) {
      corridor.createdTick = -1;
      continue;
    }
    corridor.remainingTicks -= 1;
    if (corridor.remainingTicks <= 0) {
      state.tailwinds.splice(i, 1);
      continue;
    }
    corridor.pulseCountdown -= 1;
    if (corridor.pulseCountdown <= 0) {
      corridor.pulseCountdown = 15;
      applyTailwindHastePulse(ctx, hero, corridor);
    }
  }
}

/**
 * 风翎每帧更新：持续推进已铺设的 W 气旋/12 级 R 顺风带，追踪走 A 位移、衰减风势并重算动态属性。
 */
export function tickWindplume(
  ctx: SimContext,
  hero: UnitState,
  state: WindplumeRuntimeState,
  extraStatOpts?: ComputeHeroStatsOptions,
): void {
  const currentTick = ctx.world.tick;
  // Persistent battlefield zones always tick down regardless of hero alive state
  tickPersistentZones(ctx, hero, state);

  if (state.rSummaryFlashTicks > 0) {
    state.rSummaryFlashTicks -= 1;
    if (state.rSummaryFlashTicks === 0) {
      state.lastRHitCount = 0;
      state.lastRBonusHitCount = 0;
    }
  }

  if (!hero.alive) {
    const hadRuntimeBuffs =
      state.windStacks > 0 ||
      state.windDecayTicks > 0 ||
      state.wRangeBuffTicks > 0 ||
      state.eBuffTicks > 0 ||
      state.attackCounter > 0;
    state.windStacks = 0;
    state.windDecayTicks = 0;
    state.windDecayUpdatedTick = -1;
    state.movedSinceLastAttack = 0;
    state.attackCounter = 0;
    state.wRangeBuffTicks = 0;
    state.wRangeBuffUpdatedTick = -1;
    state.eBuffTicks = 0;
    state.eBuffUpdatedTick = -1;
    state.lastPierceHitCount = 0;
    state.pierceFlashTicks = 0;
    state.lastPos = null;
    if (hadRuntimeBuffs) {
      syncWindplumeDynamicStats(hero, state, extraStatOpts);
    }
    return;
  }

  if (state.pierceFlashTicks > 0) {
    state.pierceFlashTicks -= 1;
    if (state.pierceFlashTicks === 0) {
      state.lastPierceHitCount = 0;
    }
  }

  // Track kiting movement since last basic attack
  if (state.lastPos !== null) {
    const moved = Math.hypot(
      hero.pos.x - state.lastPos.x,
      hero.pos.y - state.lastPos.y,
    );
    if (Number.isFinite(moved)) {
      state.movedSinceLastAttack += moved;
    }
  }
  state.lastPos = { x: hero.pos.x, y: hero.pos.y };

  // Tick personal timers
  if (state.windDecayTicks > 0) {
    if (state.windDecayUpdatedTick === currentTick) {
      state.windDecayUpdatedTick = -1;
    } else {
      state.windDecayTicks -= 1;
      if (state.windDecayTicks === 0) {
        state.windStacks = 0;
        state.windDecayUpdatedTick = -1;
      }
    }
  }
  if (state.wRangeBuffTicks > 0) {
    if (state.wRangeBuffUpdatedTick === currentTick) {
      state.wRangeBuffUpdatedTick = -1;
    } else {
      state.wRangeBuffTicks -= 1;
      if (state.wRangeBuffTicks === 0) {
        state.wRangeBuffUpdatedTick = -1;
      }
    }
  }
  if (state.eBuffTicks > 0) {
    if (state.eBuffUpdatedTick === currentTick) {
      state.eBuffUpdatedTick = -1;
    } else {
      state.eBuffTicks -= 1;
      if (state.eBuffTicks === 0) {
        state.eBuffUpdatedTick = -1;
      }
    }
  }

  // Sync dynamic attackSpeed / moveSpeed / attackRange (preserving global blood_tide / OOC boots options)
  syncWindplumeDynamicStats(hero, state, extraStatOpts);
}

export interface WindplumeBasicAttackOutcome {
  readonly windStacks: number;
  readonly kited: boolean;
  readonly triggeredPiercingShot: boolean;
  readonly piercingHitIds: readonly EntityId[];
  readonly hunterBonusDamage: number;
}

/**
 * 风翎普攻命中后触发：
 * - 被动「顺风连弦」：命中叠加风势，仅在起表或移动走 A (≥18 码) 后刷新全部层数至 4 秒；每第 4 箭射出穿透「贯风箭」
 * - E「猎风印羽」激活时：附带目标最大生命值百分比物理伤（单次上限 60/85 统一生效）与对空/攻城车额外固定穿甲
 */
export function onWindplumeBasicAttack(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: WindplumeRuntimeState,
  baseArmorPen: number = 0,
  extraStatOpts?: ComputeHeroStatsOptions,
  onBasicAttackDeltaDealt?: (targetId: EntityId, dealt: number) => void,
): WindplumeBasicAttackOutcome {
  if (!hero.alive || target.team === hero.team) {
    return {
      windStacks: state.windStacks,
      kited: false,
      triggeredPiercingShot: false,
      piercingHitIds: [],
      hunterBonusDamage: 0,
    };
  }

  const kited = state.movedSinceLastAttack >= WINDPLUME_KITE_MOVE_THRESHOLD;
  state.movedSinceLastAttack = 0;

  // Standing still adds stacks within the current 4s window; kiting refreshes the full 4s timer
  addWindStacks(state, 1, kited, ctx.world.tick);

  // E「猎风印羽」 bonus % max HP physical damage + anti-air / anti-siege flat armor pen
  let hunterBonusDamage = 0;
  let activeSpecialArmorPen = 0;
  if (state.eBuffTicks > 0) {
    const skillE = getHeroDefinition('windplume').skills.E;
    const rankIdx = Math.min(state.eRankIndex, skillE.baseValues.length - 1);
    activeSpecialArmorPen = WINDPLUME_E_SPECIAL_ARMOR_PEN[rankIdx] ?? 18;
    if (target.alive && target.hp > 0) {
      const pct = skillE.baseValues[rankIdx] ?? 0.03;
      const cap = WINDPLUME_E_BOSS_DAMAGE_CAPS[rankIdx] ?? 60;
      const rawBonus = Math.min(target.maxHp * pct, cap);
      const isSpecialTarget = target.flying || target.minionArchetype === 'siege';
      const extraPen = isSpecialTarget ? activeSpecialArmorPen : 0;

      // 补齐普攻本体对飞行/攻城目标吃到的额外护穿差额（避免普攻本体漏吃 E 护穿；对齐 combat.ts 过滤非有限与 <=0 状态幅值）
      if (extraPen > 0 && Number.isFinite(target.armor) && target.armor > 0) {
        const shred = target.statuses
          .filter(
            (s) =>
              s.kind === 'armor_shred' &&
              s.remainingTicks > 0 &&
              Number.isFinite(s.magnitude) &&
              s.magnitude > 0,
          )
          .reduce((acc, s) => acc + s.magnitude, 0);
        const safeBaseArmorPen = safeNonNegative(baseArmorPen);
        const effWithout = Math.max(0, target.armor - shred - safeBaseArmorPen);
        const effWith = Math.max(0, target.armor - shred - (safeBaseArmorPen + extraPen));
        if (effWithout > effWith) {
          const dr = Math.min(
            0.8,
            target.statuses
              .filter(
                (s) =>
                  s.kind === 'damage_reduction' &&
                  s.remainingTicks > 0 &&
                  Number.isFinite(s.magnitude) &&
                  s.magnitude > 0,
              )
              .reduce((acc, s) => acc + s.magnitude, 0),
          );
          const penDelta =
            safeNonNegative(hero.attackDamage) *
            (100 / (100 + effWith) - 100 / (100 + effWithout)) *
            (1 - dr);
          if (Number.isFinite(penDelta) && penDelta > 0) {
            const penDeltaDealt = ctx.applyDamage({
              sourceId: hero.id,
              targetId: target.id,
              amount: penDelta,
              damageType: 'true',
              sourceKind: 'other',
              originPos: { x: hero.pos.x, y: hero.pos.y },
            });
            if (penDeltaDealt > 0) {
              onBasicAttackDeltaDealt?.(target.id, penDeltaDealt);
            }
          }
        }
      }

      if (target.alive && target.hp > 0) {
        hunterBonusDamage = ctx.applyDamage({
          sourceId: hero.id,
          targetId: target.id,
          amount: rawBonus,
          damageType: 'physical',
          armorPen: baseArmorPen + extraPen,
          sourceKind: 'skill',
          originPos: { x: hero.pos.x, y: hero.pos.y },
        });
      }
    }
  }

  // Every 4th attack triggers「贯风箭」piercing line damage behind & through the shot axis
  state.attackCounter += 1;
  const triggeredPiercingShot =
    state.attackCounter % WINDPLUME_PIERCING_SHOT_INTERVAL === 0;
  const piercingHitIds: EntityId[] = [];

  if (triggeredPiercingShot) {
    const dir = resolveAimDirection(hero, target.pos);
    const pierceLength = hero.attackRange + WINDPLUME_PIERCE_EXTRA_RANGE;
    const pierceDamage = safeNonNegative(hero.attackDamage) * WINDPLUME_PIERCING_SHOT_AD_RATIO;

    ctx.spawnProjectile({
      team: hero.team,
      sourceId: hero.id,
      targetId: null,
      pos: { x: hero.pos.x, y: hero.pos.y },
      vel: { x: dir.x * 840, y: dir.y * 840 },
      speed: 840,
      radius: 10,
      damage: 0, // Damage resolved deterministically below to avoid double-hit
      damageType: 'physical',
      ttlTicks: Math.max(8, Math.round((pierceLength / 840) * SIM_TICK_RATE)),
      color: 0x6ee7b7,
      piercing: true,
    });

    const enemies = getLiveEnemies(ctx, hero);
    let pierceDealtCount = 0;
    for (const enemy of enemies) {
      const proj = distanceToRay(hero.pos, dir, enemy.pos);
      if (
        proj.along >= 0 &&
        proj.along <= pierceLength &&
        proj.perp <= enemy.radius + WINDPLUME_PIERCE_HALF_WIDTH
      ) {
        const enemySpecialPen =
          activeSpecialArmorPen > 0 && (enemy.flying || enemy.minionArchetype === 'siege')
            ? activeSpecialArmorPen
            : 0;
        const dealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: pierceDamage,
          damageType: 'physical',
          armorPen: baseArmorPen + enemySpecialPen,
          sourceKind: 'skill',
          originPos: { x: hero.pos.x, y: hero.pos.y },
        });
        if (dealt > 0) {
          pierceDealtCount += 1;
        }
        piercingHitIds.push(enemy.id);
      }
    }

    state.lastPierceHitCount = pierceDealtCount;
    state.pierceFlashTicks = WINDPLUME_PIERCE_FLASH_TICKS;
    ctx.spawnZone({
      team: hero.team,
      sourceId: hero.id,
      pos: {
        x: hero.pos.x + dir.x * (pierceLength * 0.45),
        y: hero.pos.y + dir.y * (pierceLength * 0.45),
      },
      radius: 42,
      remainingTicks: WINDPLUME_PIERCE_VFX_TICKS,
      totalTicks: WINDPLUME_PIERCE_VFX_TICKS,
      color: 0x6ee7b7,
      isDangerToPlayer: false,
      label: '贯风穿刺',
    });
  }

  syncWindplumeDynamicStats(hero, state, extraStatOpts);

  return {
    windStacks: state.windStacks,
    kited,
    triggeredPiercingShot,
    piercingHitIds,
    hunterBonusDamage,
  };
}

/**
 * 施放风翎 Q / W / E / R 技能。返回 true 表示成功施放。
 */
export function castWindplumeSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: WindplumeRuntimeState,
  cdr: number,
  armorPen: number,
  targetPos?: Vec2,
  extraStatOpts?: ComputeHeroStatsOptions,
): boolean {
  const check = canCastSkill(hero, slot);
  if (!check.ok) {
    return false;
  }

  const def = getHeroDefinition('windplume');
  const skill = def.skills[slot];
  const { rankIdx, manaCost, baseCd } = check;
  const safeAd = safeNonNegative(hero.attackDamage);
  const aimDir = resolveAimDirection(hero, targetPos);
  hero.facing = Math.atan2(aimDir.y, aimDir.x);

  switch (slot) {
    case 'Q': {
      // 疾羽齐射：5 箭扇形（每箭最多穿透 3 敌、后续 80% 衰减），单目标多箭命中后续 35% 伤害 + 1.5s 20% 减速
      commitSkillCostAndCooldown(ctx, hero, 'Q', manaCost, baseCd, cdr, targetPos);

      const baseArrowDmg =
        (skill.baseValues[rankIdx] ?? 76) + safeAd * (skill.adRatio ?? 0.62);
      const slowTicks = Math.round((skill.duration?.[rankIdx] ?? 1.5) * SIM_TICK_RATE);
      const range = skill.range;
      const enemies = getLiveEnemies(ctx, hero);
      const hitsPerTarget = new Map<EntityId, number>();
      let anyHit = false;

      for (const angleOffset of WINDPLUME_Q_SPREAD_ANGLES_RAD) {
        const rayDir = rotateDir(aimDir, angleOffset);

        // Visual emerald arrow tracer (damage=0 so core projectile pass never double-hits)
        ctx.spawnProjectile({
          team: hero.team,
          sourceId: hero.id,
          targetId: null,
          pos: { x: hero.pos.x, y: hero.pos.y },
          vel: { x: rayDir.x * 760, y: rayDir.y * 760 },
          speed: 760,
          radius: 7,
          damage: 0,
          damageType: 'physical',
          ttlTicks: Math.max(8, Math.round((range / 760) * SIM_TICK_RATE)),
          color: 0x4ade80,
          piercing: true,
        });

        // Pierce up to WINDPLUME_Q_MAX_PIERCE_TARGETS enemies along this ray (nearest first)
        const rayHits: Array<{ enemy: UnitState; along: number }> = [];
        for (const enemy of enemies) {
          if (!isUnitAlive(ctx, enemy)) continue;
          const proj = distanceToRay(hero.pos, rayDir, enemy.pos);
          if (
            proj.along >= 0 &&
            proj.along <= range &&
            proj.perp <= enemy.radius + WINDPLUME_Q_ARROW_HALF_WIDTH
          ) {
            rayHits.push({ enemy, along: proj.along });
          }
        }
        rayHits.sort((a, b) => (a.along !== b.along ? a.along - b.along : a.enemy.id - b.enemy.id));

        const pierceCount = Math.min(WINDPLUME_Q_MAX_PIERCE_TARGETS, rayHits.length);
        for (let pIdx = 0; pIdx < pierceCount; pIdx += 1) {
          const hitEnemy = rayHits[pIdx]!.enemy;
          if (!isUnitAlive(ctx, hitEnemy)) continue;
          const pierceMult = pIdx === 0 ? 1 : Math.pow(WINDPLUME_Q_PIERCE_DAMAGE_FALLOFF, pIdx);
          const priorHits = hitsPerTarget.get(hitEnemy.id) ?? 0;
          const repeatMult = priorHits === 0 ? 1 : WINDPLUME_Q_REPEAT_HIT_MULT;
          const arrowDamage = baseArrowDmg * pierceMult * repeatMult;

          const dealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: hitEnemy.id,
            amount: arrowDamage,
            damageType: 'physical',
            armorPen,
            sourceKind: 'skill',
            originPos: { x: hero.pos.x, y: hero.pos.y },
          });

          if (dealt > 0) {
            anyHit = true;
            hitsPerTarget.set(hitEnemy.id, priorHits + 1);
            if (priorHits === 0 && isUnitAlive(ctx, hitEnemy)) {
              ctx.applyStatus(hitEnemy.id, {
                kind: 'slow',
                sourceId: hero.id,
                remainingTicks: slowTicks,
                magnitude: WINDPLUME_Q_SLOW_MAGNITUDE,
              });
            }
          }
        }
      }

      if (anyHit) {
        addWindStacks(state, 1, false, ctx.world.tick);
      }
      syncWindplumeDynamicStats(hero, state, extraStatOpts);
      return true;
    }

    case 'W': {
      // 回风踏步：滑步 240 码 + 起点 2.5s 气旋击退并减速近身敌军 + 自身 2s 射程 +45
      commitSkillCostAndCooldown(ctx, hero, 'W', manaCost, baseCd, cdr, targetPos);

      const origin: Vec2 = { x: hero.pos.x, y: hero.pos.y };
      displaceUnitSafe(ctx, hero, {
        x: aimDir.x * WINDPLUME_W_DASH_DISTANCE,
        y: aimDir.y * WINDPLUME_W_DASH_DISTANCE,
      });
      const updatedHero = ctx.getUnit(hero.id) ?? hero;
      const dashTarget: Vec2 = { x: updatedHero.pos.x, y: updatedHero.pos.y };
      const actualDashDist = Math.hypot(dashTarget.x - origin.x, dashTarget.y - origin.y);
      state.lastPos = { x: dashTarget.x, y: dashTarget.y };
      state.movedSinceLastAttack += actualDashDist;
      state.wRangeBuffTicks = WINDPLUME_W_RANGE_BUFF_TICKS;
      state.wRangeBuffUpdatedTick = ctx.world.tick;

      const cycloneRadius = skill.radius ?? 125;
      const cycloneTicks = Math.round((skill.duration?.[rankIdx] ?? 2.5) * SIM_TICK_RATE);
      const cycloneDamage =
        (skill.baseValues[rankIdx] ?? 50) + safeAd * (skill.adRatio ?? 0.4);

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: origin,
        radius: cycloneRadius,
        remainingTicks: cycloneTicks,
        totalTicks: cycloneTicks,
        color: 0x4ade80,
        isDangerToPlayer: false,
        slowMagnitude: WINDPLUME_W_SLOW_MAGNITUDE,
        label: '回风气旋',
      });

      state.cyclones.push({
        remainingTicks: cycloneTicks,
        createdTick: ctx.world.tick,
      });

      const nearbyEnemies = ctx
        .getUnitsInRadius(origin, cycloneRadius)
        .filter(
          (u) =>
            u.alive &&
            u.team !== hero.team &&
            !shouldSkipDormantNeutralBeast(hero, u, { isSelfCenteredAoe: true, originPos: origin }),
        );

      let wHitAny = false;
      for (const enemy of nearbyEnemies) {
        const dealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: cycloneDamage,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: origin,
        });
        if (dealt <= 0) {
          continue;
        }
        wHitAny = true;
        if (!isUnitAlive(ctx, enemy)) {
          continue;
        }
        ctx.applyStatus(enemy.id, {
          kind: 'slow',
          sourceId: hero.id,
          remainingTicks: cycloneTicks,
          magnitude: WINDPLUME_W_SLOW_MAGNITUDE,
        });

        // Knock living non-structure enemy away from Windplume's dash destination so divers get peeled cleanly
        if (enemy.kind !== 'tower' && enemy.kind !== 'beacon') {
          const pushDx = enemy.pos.x - dashTarget.x;
          const pushDy = enemy.pos.y - dashTarget.y;
          const pushLen = Math.hypot(pushDx, pushDy);
          const pushDir =
            pushLen > 1e-4
              ? { x: pushDx / pushLen, y: pushDy / pushLen }
              : { x: -aimDir.x, y: -aimDir.y };
          displaceUnitSafe(ctx, enemy, {
            x: pushDir.x * WINDPLUME_W_KNOCKBACK_DISTANCE,
            y: pushDir.y * WINDPLUME_W_KNOCKBACK_DISTANCE,
          });
        }
      }

      if (wHitAny) {
        addWindStacks(state, 1, actualDashDist >= WINDPLUME_KITE_MOVE_THRESHOLD, ctx.world.tick);
      }
      syncWindplumeDynamicStats(hero, state, extraStatOpts);
      return true;
    }

    case 'E': {
      // 猎风印羽：6s 强化普攻（百分比最大生命伤 + 对空/攻城车额外穿甲）
      commitSkillCostAndCooldown(ctx, hero, 'E', manaCost, baseCd, cdr);

      const durationTicks = Math.round((skill.duration?.[rankIdx] ?? 6) * SIM_TICK_RATE);
      state.eBuffTicks = durationTicks;
      state.eBuffUpdatedTick = ctx.world.tick;
      state.eRankIndex = rankIdx;

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: { x: hero.pos.x, y: hero.pos.y },
        radius: hero.radius + 26,
        remainingTicks: 24,
        totalTicks: 24,
        color: 0xbbf7d0,
        isDangerToPlayer: false,
        label: '猎风印羽',
      });

      syncWindplumeDynamicStats(hero, state, extraStatOpts);
      return true;
    }

    case 'R': {
      // 长风贯岳：860x140 全路穿透巨箭，飞行兵或 450 码外目标 +20% 伤害；12 级留 4s 顺风带
      commitSkillCostAndCooldown(ctx, hero, 'R', manaCost, baseCd, cdr, targetPos);

      const range = skill.range;
      const halfWidth = (skill.width ?? 140) / 2;
      const baseUltDmg =
        (skill.baseValues[rankIdx] ?? 225) + safeAd * (skill.adRatio ?? 0.95);

      // Visual piercing lance projectile
      ctx.spawnProjectile({
        team: hero.team,
        sourceId: hero.id,
        targetId: null,
        pos: { x: hero.pos.x, y: hero.pos.y },
        vel: { x: aimDir.x * 1350, y: aimDir.y * 1350 },
        speed: 1350,
        radius: 24,
        damage: 0,
        damageType: 'physical',
        ttlTicks: Math.max(12, Math.round((range / 1350) * SIM_TICK_RATE)),
        color: 0x86efac,
        piercing: true,
      });

      const enemies = getLiveEnemies(ctx, hero);
      let hitCount = 0;
      let bonusHitCount = 0;
      let furthestBonusPos: Vec2 | null = null;
      let furthestBonusAlong = -1;

      for (const enemy of enemies) {
        const proj = distanceToRay(hero.pos, aimDir, enemy.pos);
        if (
          proj.along >= 0 &&
          proj.along <= range &&
          proj.perp <= halfWidth + enemy.radius
        ) {
          const isBonusTarget =
            enemy.flying || proj.along >= WINDPLUME_R_LONG_RANGE_THRESHOLD;
          const finalDamage = isBonusTarget
            ? baseUltDmg * WINDPLUME_R_BONUS_MULT
            : baseUltDmg;

          const dealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: enemy.id,
            amount: finalDamage,
            damageType: 'physical',
            armorPen,
            sourceKind: 'skill',
            originPos: { x: hero.pos.x, y: hero.pos.y },
          });
          if (dealt > 0) {
            hitCount += 1;
            if (isBonusTarget) {
              bonusHitCount += 1;
              if (proj.along > furthestBonusAlong) {
                furthestBonusAlong = proj.along;
                furthestBonusPos = { x: enemy.pos.x, y: enemy.pos.y };
              }
            }
          }
        }
      }

      if (hitCount > 0) {
        addWindStacks(state, 1, false, ctx.world.tick);
        state.lastRHitCount = hitCount;
        state.lastRBonusHitCount = bonusHitCount;
        state.rSummaryFlashTicks = WINDPLUME_R_SNIPE_FLASH_TICKS;
        if (bonusHitCount > 0 && furthestBonusPos) {
          ctx.spawnZone({
            team: hero.team,
            sourceId: hero.id,
            pos: furthestBonusPos,
            radius: 64,
            remainingTicks: WINDPLUME_R_SNIPE_VFX_TICKS,
            totalTicks: WINDPLUME_R_SNIPE_VFX_TICKS,
            color: 0xbbf7d0,
            isDangerToPlayer: false,
            label: '长风远狙',
          });
        }
      } else {
        state.lastRHitCount = 0;
        state.lastRBonusHitCount = 0;
        state.rSummaryFlashTicks = 0;
      }

      // Rank 2 (Level 12): 4s tailwind corridor boosting ally move speed by +25% immediately
      if (rankIdx >= 1) {
        const corridor: ActiveTailwindCorridor = {
          start: { x: hero.pos.x, y: hero.pos.y },
          dir: aimDir,
          length: range,
          halfWidth,
          remainingTicks: WINDPLUME_R_TAILWIND_TICKS,
          pulseCountdown: 15,
          createdTick: ctx.world.tick,
        };
        state.tailwinds.push(corridor);
        applyTailwindHastePulse(ctx, hero, corridor);

        // Visual corridor markers along the path
        for (const frac of [0.25, 0.55, 0.85]) {
          ctx.spawnZone({
            team: hero.team,
            sourceId: hero.id,
            pos: {
              x: hero.pos.x + aimDir.x * (range * frac),
              y: hero.pos.y + aimDir.y * (range * frac),
            },
            radius: halfWidth,
            remainingTicks: WINDPLUME_R_TAILWIND_TICKS,
            totalTicks: WINDPLUME_R_TAILWIND_TICKS,
            color: 0x86efac,
            isDangerToPlayer: false,
            label: '顺风加速带',
          });
        }
      }

      syncWindplumeDynamicStats(hero, state, extraStatOpts);
      return true;
    }
  }
}

// ── 风翎技能 1:1 战术预览助手（与 castWindplumeSkill 共享精确判定口径） ──

export interface WindplumePlayBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface WindplumeQTargetHitPreview {
  readonly targetId: EntityId;
  readonly arrowCount: number;
  readonly expectedDamage: number;
  readonly multiplier: number;
}

export interface WindplumeQPreview {
  readonly origin: Vec2;
  readonly aimDir: Vec2;
  readonly range: number;
  readonly rayDirs: readonly Vec2[];
  readonly targetHits: readonly WindplumeQTargetHitPreview[];
  readonly maxArrowsOnSingleTarget: number;
  readonly totalTargetIds: readonly EntityId[];
  readonly singleArrowDamage: number;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface WindplumeWKnockbackPreview {
  readonly targetId: EntityId;
  readonly fromPos: Vec2;
  readonly toPos: Vec2;
}

export interface WindplumeWPreview {
  readonly startPos: Vec2;
  readonly endPos: Vec2;
  readonly aimDir: Vec2;
  readonly actualDashDist: number;
  readonly cycloneRadius: number;
  readonly boostedAttackRange: number;
  readonly cycloneHitTargetIds: readonly EntityId[];
  readonly knockbackPreviews: readonly WindplumeWKnockbackPreview[];
  readonly expectedDamage: number;
  readonly willRefreshWindStacks: boolean;
  readonly blockedByRoot: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface WindplumeEPreview {
  readonly attackRange: number;
  readonly inRangeTargetIds: readonly EntityId[];
  readonly specialPenTargetIds: readonly EntityId[];
  readonly highHpCapTargetIds: readonly EntityId[];
  readonly percentMaxHpRatio: number;
  readonly perHitCap: number;
  readonly specialArmorPen: number;
  readonly durationSeconds: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

export interface WindplumeRPreview {
  readonly origin: Vec2;
  readonly aimDir: Vec2;
  readonly range: number;
  readonly halfWidth: number;
  readonly longRangeThreshold: number;
  readonly hitTargetIds: readonly EntityId[];
  readonly bonusTargetIds: readonly EntityId[];
  readonly tailwindAllyIds: readonly EntityId[];
  readonly baseDamage: number;
  readonly bonusDamage: number;
  readonly createsTailwind: boolean;
  readonly tailwindDurationSeconds: number;
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
}

function safeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function hasInvulnerableStatus(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0);
}

function hasRootStatus(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);
}

function hasControlLock(unit: UnitState): boolean {
  return unit.statuses.some(
    (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
  );
}

function clampPosToBounds(
  pos: Vec2,
  radius: number,
  mapWidth: number,
  mapHeight: number,
  playBounds?: WindplumePlayBounds,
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
 * 计算风翎 Q「疾羽齐射」5 箭扇面穿透命中（每箭最多穿透 3 敌）、多箭贴脸衰减倍率与预计伤预览（与实算 1:1 对齐）。
 */
export function computeWindplumeQPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
): WindplumeQPreview {
  const def = getHeroDefinition('windplume');
  const skill = def.skills.Q;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('Q', level);
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const blockedByControl = hasControlLock(hero);
  const canCast = hero.alive && hero.hp > 0 && rankIdx >= 0 && !blockedByControl;

  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const origin: Vec2 = originValid ? { x: hero.pos.x, y: hero.pos.y } : { x: 0, y: 0 };
  const aimDir = resolveAimDirection(hero, targetPos);
  const range = skill.range;
  const singleArrowDamage =
    (skill.baseValues[effectiveIdx] ?? 76) +
    safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.62);

  const rayDirs = WINDPLUME_Q_SPREAD_ANGLES_RAD.map((offset) => rotateDir(aimDir, offset));
  const hitsPerTarget = new Map<EntityId, number>();
  const multPerTarget = new Map<EntityId, number>();

  if (originValid) {
    const candidates = units.filter(
      (u) =>
        u.alive &&
        u.hp > 0 &&
        u.team !== hero.team &&
        Number.isFinite(u.pos.x) &&
        Number.isFinite(u.pos.y) &&
        !shouldSkipDormantNeutralBeast(hero, u),
    );
    for (const rayDir of rayDirs) {
      const rayHits: Array<{ enemy: UnitState; along: number }> = [];
      for (const enemy of candidates) {
        const proj = distanceToRay(origin, rayDir, enemy.pos);
        if (
          Number.isFinite(proj.along) &&
          Number.isFinite(proj.perp) &&
          proj.along >= 0 &&
          proj.along <= range &&
          proj.perp <= safeNonNegative(enemy.radius) + WINDPLUME_Q_ARROW_HALF_WIDTH
        ) {
          rayHits.push({ enemy, along: proj.along });
        }
      }
      rayHits.sort((a, b) => (a.along !== b.along ? a.along - b.along : a.enemy.id - b.enemy.id));

      // Match castWindplumeSkill('Q') 1:1: each arrow pierces up to WINDPLUME_Q_MAX_PIERCE_TARGETS
      // enemies (invulnerable units consume a pierce slot without taking damage)
      const pierceCount = Math.min(WINDPLUME_Q_MAX_PIERCE_TARGETS, rayHits.length);
      for (let pIdx = 0; pIdx < pierceCount; pIdx += 1) {
        const hitEnemy = rayHits[pIdx]!.enemy;
        if (hasInvulnerableStatus(hitEnemy)) {
          continue;
        }
        const pierceMult = pIdx === 0 ? 1 : Math.pow(WINDPLUME_Q_PIERCE_DAMAGE_FALLOFF, pIdx);
        const priorHits = hitsPerTarget.get(hitEnemy.id) ?? 0;
        const repeatMult = priorHits === 0 ? 1 : WINDPLUME_Q_REPEAT_HIT_MULT;
        hitsPerTarget.set(hitEnemy.id, priorHits + 1);
        multPerTarget.set(
          hitEnemy.id,
          (multPerTarget.get(hitEnemy.id) ?? 0) + pierceMult * repeatMult,
        );
      }
    }
  }

  const targetHits: WindplumeQTargetHitPreview[] = [];
  let maxArrowsOnSingleTarget = 0;
  for (const [targetId, arrowCount] of hitsPerTarget.entries()) {
    if (arrowCount > maxArrowsOnSingleTarget) {
      maxArrowsOnSingleTarget = arrowCount;
    }
    const rawMult = multPerTarget.get(targetId) ?? 0;
    const multiplier = Number(rawMult.toFixed(2));
    targetHits.push({
      targetId,
      arrowCount,
      expectedDamage: singleArrowDamage * rawMult,
      multiplier,
    });
  }
  targetHits.sort((a, b) => a.targetId - b.targetId);

  return {
    origin,
    aimDir,
    range,
    rayDirs,
    targetHits,
    maxArrowsOnSingleTarget,
    totalTargetIds: targetHits.map((t) => t.targetId),
    singleArrowDamage,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算风翎 W(F)「回风踏步」240 码滑步落点（含 playBounds 裁剪）、125 码气旋击退与 +45 射程预览（与实算 1:1 对齐）。
 */
export function computeWindplumeWPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
  playBounds?: WindplumePlayBounds,
): WindplumeWPreview {
  const def = getHeroDefinition('windplume');
  const skill = def.skills.W;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('W', level);
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const blockedByRoot = hasRootStatus(hero);
  const blockedByControl = hasControlLock(hero);
  const canCast =
    hero.alive && hero.hp > 0 && rankIdx >= 0 && !blockedByRoot && !blockedByControl;

  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const startPos = clampPosToBounds(hero.pos, hero.radius, mapWidth, mapHeight, playBounds);
  const aimDir = resolveAimDirection(hero, targetPos);
  const endPos = clampPosToBounds(
    {
      x: startPos.x + aimDir.x * WINDPLUME_W_DASH_DISTANCE,
      y: startPos.y + aimDir.y * WINDPLUME_W_DASH_DISTANCE,
    },
    hero.radius,
    mapWidth,
    mapHeight,
    playBounds,
  );
  const actualDashDist = Math.hypot(endPos.x - startPos.x, endPos.y - startPos.y);
  const cycloneRadius = skill.radius ?? 125;
  const cycloneRadiusSq = cycloneRadius * cycloneRadius;
  const expectedDamage =
    (skill.baseValues[effectiveIdx] ?? 50) +
    safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.4);
  const boostedAttackRange = safeNonNegative(hero.attackRange) + WINDPLUME_W_RANGE_BONUS;

  const cycloneHitTargetIds: EntityId[] = [];
  const knockbackPreviews: WindplumeWKnockbackPreview[] = [];

  if (originValid) {
    for (const enemy of units) {
      if (
        !enemy.alive ||
        enemy.hp <= 0 ||
        enemy.team === hero.team ||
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
      if (!Number.isFinite(distSq) || distSq > cycloneRadiusSq) {
        continue;
      }
      cycloneHitTargetIds.push(enemy.id);
      if (enemy.kind !== 'tower' && enemy.kind !== 'beacon') {
        const pushDx = enemy.pos.x - endPos.x;
        const pushDy = enemy.pos.y - endPos.y;
        const pushLen = Math.hypot(pushDx, pushDy);
        const pushDir =
          pushLen > 1e-4
            ? { x: pushDx / pushLen, y: pushDy / pushLen }
            : { x: -aimDir.x, y: -aimDir.y };
        const toPos = clampPosToBounds(
          {
            x: enemy.pos.x + pushDir.x * WINDPLUME_W_KNOCKBACK_DISTANCE,
            y: enemy.pos.y + pushDir.y * WINDPLUME_W_KNOCKBACK_DISTANCE,
          },
          enemy.radius,
          mapWidth,
          mapHeight,
          playBounds,
        );
        knockbackPreviews.push({
          targetId: enemy.id,
          fromPos: { x: enemy.pos.x, y: enemy.pos.y },
          toPos,
        });
      }
    }
  }

  cycloneHitTargetIds.sort((a, b) => a - b);
  knockbackPreviews.sort((a, b) => a.targetId - b.targetId);

  return {
    startPos,
    endPos,
    aimDir,
    actualDashDist,
    cycloneRadius,
    boostedAttackRange,
    cycloneHitTargetIds,
    knockbackPreviews,
    expectedDamage,
    willRefreshWindStacks:
      cycloneHitTargetIds.length > 0 && actualDashDist >= WINDPLUME_KITE_MOVE_THRESHOLD,
    blockedByRoot,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算风翎 E「猎风印羽」射程内特化破甲目标（飞行/攻城车）与满额高血目标预览（与实算 1:1 对齐）。
 */
export function computeWindplumeEPreview(
  hero: UnitState,
  units: readonly UnitState[],
): WindplumeEPreview {
  const def = getHeroDefinition('windplume');
  const skill = def.skills.E;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('E', level);
  const unlocked = rankIdx >= 0;
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const blockedByControl = hasControlLock(hero);
  const canCast = hero.alive && hero.hp > 0 && unlocked && !blockedByControl;

  const attackRange = safeNonNegative(hero.attackRange) || (skill.range ?? 315);
  const percentMaxHpRatio = skill.baseValues[effectiveIdx] ?? 0.03;
  const perHitCap = WINDPLUME_E_BOSS_DAMAGE_CAPS[effectiveIdx] ?? 60;
  const specialArmorPen = WINDPLUME_E_SPECIAL_ARMOR_PEN[effectiveIdx] ?? 18;
  const durationSeconds = skill.duration?.[effectiveIdx] ?? 6;

  const inRangeTargetIds: EntityId[] = [];
  const specialPenTargetIds: EntityId[] = [];
  const highHpCapTargetIds: EntityId[] = [];

  if (Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y)) {
    for (const enemy of units) {
      if (
        !enemy.alive ||
        enemy.hp <= 0 ||
        enemy.team === hero.team ||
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
      const reach = Math.max(
        attackRange,
        safeNonNegative(hero.radius) + safeNonNegative(enemy.radius) + 12,
      );
      if (!Number.isFinite(distSq) || distSq > reach * reach) {
        continue;
      }
      inRangeTargetIds.push(enemy.id);
      if (enemy.flying || enemy.minionArchetype === 'siege') {
        specialPenTargetIds.push(enemy.id);
      }
      if (safeNonNegative(enemy.maxHp) * percentMaxHpRatio >= perHitCap) {
        highHpCapTargetIds.push(enemy.id);
      }
    }
  }

  inRangeTargetIds.sort((a, b) => a - b);
  specialPenTargetIds.sort((a, b) => a - b);
  highHpCapTargetIds.sort((a, b) => a - b);

  return {
    attackRange,
    inRangeTargetIds,
    specialPenTargetIds,
    highHpCapTargetIds,
    percentMaxHpRatio,
    perHitCap,
    specialArmorPen,
    durationSeconds,
    unlocked,
    blockedByControl,
    canCast,
  };
}

/**
 * 计算风翎 R「长风贯岳」860×140 穿透走廊、对空/远距（>=450 码）+20% 狙击目标及 12 级顺风带友军预览（与实算 1:1 对齐）。
 */
export function computeWindplumeRPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
): WindplumeRPreview {
  const def = getHeroDefinition('windplume');
  const skill = def.skills.R;
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex('R', level);
  const unlocked = rankIdx >= 0;
  const effectiveIdx = Math.max(0, Math.min(skill.maxRank - 1, rankIdx));
  const blockedByControl = hasControlLock(hero);
  const canCast = hero.alive && hero.hp > 0 && unlocked && !blockedByControl;

  const originValid = Number.isFinite(hero.pos.x) && Number.isFinite(hero.pos.y);
  const origin: Vec2 = originValid ? { x: hero.pos.x, y: hero.pos.y } : { x: 0, y: 0 };
  const aimDir = resolveAimDirection(hero, targetPos);
  const range = skill.range;
  const halfWidth = (skill.width ?? 140) / 2;
  const baseDamage =
    (skill.baseValues[effectiveIdx] ?? 225) +
    safeNonNegative(hero.attackDamage) * (skill.adRatio ?? 0.95);
  const bonusDamage = baseDamage * WINDPLUME_R_BONUS_MULT;
  const createsTailwind = rankIdx >= 1;

  const hitTargetIds: EntityId[] = [];
  const bonusTargetIds: EntityId[] = [];
  const tailwindAllyIds: EntityId[] = [];

  if (originValid) {
    for (const u of units) {
      if (!u.alive || u.hp <= 0 || !Number.isFinite(u.pos.x) || !Number.isFinite(u.pos.y)) {
        continue;
      }
      const proj = distanceToRay(origin, aimDir, u.pos);
      if (
        !Number.isFinite(proj.along) ||
        !Number.isFinite(proj.perp) ||
        proj.along < 0 ||
        proj.along > range ||
        proj.perp > halfWidth + safeNonNegative(u.radius)
      ) {
        continue;
      }
      if (u.team !== hero.team) {
        if (hasInvulnerableStatus(u) || shouldSkipDormantNeutralBeast(hero, u)) {
          continue;
        }
        hitTargetIds.push(u.id);
        if (u.flying || proj.along >= WINDPLUME_R_LONG_RANGE_THRESHOLD) {
          bonusTargetIds.push(u.id);
        }
      } else if (createsTailwind && (u.kind === 'hero' || u.kind === 'minion')) {
        tailwindAllyIds.push(u.id);
      }
    }
  }

  hitTargetIds.sort((a, b) => a - b);
  bonusTargetIds.sort((a, b) => a - b);
  tailwindAllyIds.sort((a, b) => a - b);

  return {
    origin,
    aimDir,
    range,
    halfWidth,
    longRangeThreshold: WINDPLUME_R_LONG_RANGE_THRESHOLD,
    hitTargetIds,
    bonusTargetIds,
    tailwindAllyIds,
    baseDamage,
    bonusDamage,
    createsTailwind,
    tailwindDurationSeconds: createsTailwind ? WINDPLUME_R_TAILWIND_TICKS / SIM_TICK_RATE : 0,
    unlocked,
    blockedByControl,
    canCast,
  };
}
