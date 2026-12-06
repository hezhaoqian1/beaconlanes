import {
  getHeroDefinition,
  getHeroSkillRankAtLevel,
} from '../../data/heroes';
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
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
  heroHasItemPassive,
} from '../items/passives';
import { computeEffectiveCooldown } from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel } from './leveling';

// ── 灯语者（提灯守夜）主题色（与 src/data/heroes.ts:791-792 严格一致） ──
export const LANTERNKEEPER_SIGNATURE_COLOR = 0xfff3b0;
export const LANTERNKEEPER_ACCENT_COLOR = 0xfdba74;

// ── 被动「守望余辉」常量 ────────────────────────────────────────────
export const LANTERNKEEPER_AFTERGLOW_TICKS = 3 * SIM_TICK_RATE; // 3.0s = 180 ticks
export const LANTERNKEEPER_AFTERGLOW_HASTE = 0.15;
export const LANTERNKEEPER_AFTERGLOW_MANA_PER_SEC = 6;
export const LANTERNKEEPER_MARK_DURATION_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks
export const LANTERNKEEPER_MARK_ALLY_DMG_AMP = 0.08; // 友军对标记目标 +8% 增伤
export const LANTERNKEEPER_PASSIVE_BASE_DAMAGE = 28;
export const LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE = 5;
export const LANTERNKEEPER_PASSIVE_AP_RATIO = 0.3;

// ── Q「明灯甘露」常量 ───────────────────────────────────────────────
export const LANTERNKEEPER_Q_RANGE = 380;
export const LANTERNKEEPER_Q_RADIUS = 195;
export const LANTERNKEEPER_Q_LOW_HP_THRESHOLD = 0.4;
export const LANTERNKEEPER_Q_LOW_HP_HEAL_MULT = 1.3;
export const LANTERNKEEPER_Q_DAMAGE_RATIO = 0.72;
export const LANTERNKEEPER_Q_SLOW_MAGNITUDE = 0.25;
export const LANTERNKEEPER_Q_SLOW_TICKS = 2 * SIM_TICK_RATE; // 2.0s = 120 ticks
export const LANTERNKEEPER_Q_VFX_TICKS = 24;

// ── W「烽垣星盾」（键位 F）常量 ─────────────────────────────────────
export const LANTERNKEEPER_W_RANGE = 400;
export const LANTERNKEEPER_W_DURATION_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks（满 CDR 覆盖率约 55%，防止永动）
export const LANTERNKEEPER_W_TOWER_SHIELD_MULT = 1.18; // 给塔护盾 +18%
export const LANTERNKEEPER_W_TOWER_AS_BUFF = 0.2; // 给塔攻速 +20%
export const LANTERNKEEPER_W_HERO_HASTE = 0.25; // 给英雄移速 +25%
export const LANTERNKEEPER_W_VFX_TICKS = 24;

// ── E「引路风灯」常量 ───────────────────────────────────────────────
export const LANTERNKEEPER_E_RANGE = 440;
export const LANTERNKEEPER_E_HALF_WIDTH = 70; // width 140 / 2
export const LANTERNKEEPER_E_DURATION_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks
export const LANTERNKEEPER_E_AURA_INTERVAL_TICKS = 15; // 0.25s 刷新通道移速/攻速/减速
export const LANTERNKEEPER_E_PULSE_INTERVAL_TICKS = SIM_TICK_RATE; // 1.0s 灼光魔伤与打断冲锋（t=0,60,120,180,240 共 5 跳覆盖全 4.0s）
export const LANTERNKEEPER_E_TOTAL_PULSES = 5;
export const LANTERNKEEPER_E_ALLY_HASTE = 0.3;
export const LANTERNKEEPER_E_ALLY_AS = 0.15;
export const LANTERNKEEPER_E_ENEMY_SLOW = 0.3;
export const LANTERNKEEPER_E_INTERRUPT_ROOT_TICKS = 15; // 0.25s 间歇打断冲锋（豁免 boss/beast）
export const LANTERNKEEPER_E_INTERRUPT_MIN_SPEED = 95;

// ── R「不灭长明」常量 ───────────────────────────────────────────────
export const LANTERNKEEPER_R_DURATION_TICKS: readonly number[] = Object.freeze([
  Math.round(2.0 * SIM_TICK_RATE), // 1阶 (Lv6): 2.0s = 120 ticks
  Math.round(2.4 * SIM_TICK_RATE), // 2阶 (Lv12): 2.4s = 144 ticks
]);
export const LANTERNKEEPER_R_BLOCKED_HEAL_RATIO = 0.32;
export const LANTERNKEEPER_R_TOWER_RADIUS = 420;
export const LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE = 210;
export const LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO = 0.52;
export const LANTERNKEEPER_R_LV12_TOWER_SHIELD_TICKS = 5 * SIM_TICK_RATE;
export const LANTERNKEEPER_R_LV12_TOWER_DR = 0.25;
export const LANTERNKEEPER_R_LV12_TOWER_DR_TICKS = 3 * SIM_TICK_RATE; // 3.0s = 180 ticks
export const LANTERNKEEPER_R_VFX_TICKS = 30;
export const LANTERNKEEPER_R_ALLY_HALO_VFX_TICKS = 24;
export const LANTERNKEEPER_R_DEFLECT_VFX_TICKS = 14;
export const LANTERNKEEPER_R_DEFLECT_THROTTLE_TICKS = 18; // 0.3s 节流，避免高频连击刷爆光圈
export const LANTERNKEEPER_R_DEFLECT_MIN_DAMAGE = 35;
export const LANTERNKEEPER_R_SAVE_VFX_TICKS = 26;
export const LANTERNKEEPER_R_BLOOM_VFX_TICKS = 28;
export const LANTERNKEEPER_R_SUMMARY_FLASH_TICKS = Math.round(3.5 * SIM_TICK_RATE); // 3.5s 救场战报展示窗

const CLEANSEABLE_KINDS: ReadonlySet<StatusEffectKind> = new Set<StatusEffectKind>([
  'stun',
  'root',
  'silence',
  'slow',
  'taunt',
  'burn',
  'armor_shred',
  'mr_shred',
  'mark',
]);

export interface LanternAfterglowEntry {
  expiresTick: number;
  hasteStatusId: string | null;
}

export interface LanternPathInstance {
  start: Vec2;
  end: Vec2;
  expiresTick: number;
  nextAuraTick: number;
  nextPulseTick: number;
  pulsesRemaining: number;
  damagePerPulse: number;
  magicPen: number;
}

export interface LanternEternalBuff {
  targetId: EntityId;
  expiresTick: number;
  totalDurationTicks: number;
  baseHeal: number;
  blockedDamage: number;
  blockedHitCount: number;
  minEffectiveHp: number;
  lethalSaved: boolean;
  lastDeflectZoneTick: number;
  invulnStatusId: string | null;
}

export interface LanternkeeperRuntimeState {
  afterglowAttackReady: boolean;
  afterglowUnits: Map<EntityId, LanternAfterglowEntry>;
  markedEnemies: Map<EntityId, number>;
  wShieldStatusByTarget: Map<EntityId, string>;
  wSecondaryStatusByTarget: Map<EntityId, string>;
  eAllyHasteByTarget: Map<EntityId, string>;
  eAllyAsByTarget: Map<EntityId, string>;
  eEnemySlowByTarget: Map<EntityId, string>;
  rTowerShieldByTarget: Map<EntityId, string>;
  rTowerDrByTarget: Map<EntityId, string>;
  paths: LanternPathInstance[];
  eternalBuffs: LanternEternalBuff[];
  lastWTargetKind: 'tower' | 'hero' | null;
  lastWTargetExpiresTick: number;
  lastRCleanseCount: number;
  lastRTotalBlocked: number;
  lastRTotalHeal: number;
  lastRLethalSaveCount: number;
  lastRSummaryExpiresTick: number;
  lastKnownTick: number;
  wasDead: boolean;
}

export interface LanternkeeperHudSnapshot {
  afterglowAttackReady: boolean;
  afterglowActive: boolean;
  markedEnemyCount: number;
  activePathCount: number;
  /** 当前 E「引路风灯」光路最长剩余持续秒数（无存活光路时为 0） */
  readonly activePathRemainingSeconds?: number;
  eternalInvulnActiveCount: number;
  lastWTargetKind: 'tower' | 'hero' | null;
  lastRCleanseCount: number;
  /** 当前 R「不灭长明」剩余无敌秒数（无生效大招时为 0） */
  eternalRemainingSeconds?: number;
  /** 当前 R「不灭长明」本阶总无敌时长（2.0 或 2.4 秒；无生效大招时为 0） */
  eternalTotalDurationSeconds?: number;
  /** 当前 R 持续期间全队累计已抵挡伤害 */
  eternalBlockedDamage?: number;
  /** 当前 R 持续期间已触发「绝境救下」（抵挡量 >= 队友有效生命）的人数 */
  eternalLethalSaveCount?: number;
  /** 最近一次 R 结束结算的全队总抵挡伤害 */
  lastRTotalBlocked?: number;
  /** 最近一次 R 结束「长明绽放」实际回血总量 */
  lastRTotalHeal?: number;
  /** 最近一次 R 结束结算的「绝境救下」人数 */
  lastRLethalSaveCount?: number;
  /** R 结束战报闪耀剩余秒数（最长 3.5s，便于玩家清晰看到救场成果） */
  lastRSummaryFlashSeconds?: number;
  /** 最近一次 F「烽垣星盾」剩余护盾秒数 */
  wShieldRemainingSeconds?: number;
}

export function createLanternkeeperRuntimeState(): LanternkeeperRuntimeState {
  return {
    afterglowAttackReady: false,
    afterglowUnits: new Map(),
    markedEnemies: new Map(),
    wShieldStatusByTarget: new Map(),
    wSecondaryStatusByTarget: new Map(),
    eAllyHasteByTarget: new Map(),
    eAllyAsByTarget: new Map(),
    eEnemySlowByTarget: new Map(),
    rTowerShieldByTarget: new Map(),
    rTowerDrByTarget: new Map(),
    paths: [],
    eternalBuffs: [],
    lastWTargetKind: null,
    lastWTargetExpiresTick: -1,
    lastRCleanseCount: 0,
    lastRTotalBlocked: 0,
    lastRTotalHeal: 0,
    lastRLethalSaveCount: 0,
    lastRSummaryExpiresTick: -1,
    lastKnownTick: 0,
    wasDead: false,
  };
}

export function snapshotLanternkeeperRuntime(
  heroId: EntityId,
  state?: LanternkeeperRuntimeState,
  currentTick?: number,
): LanternkeeperHudSnapshot {
  if (!state) {
    return {
      afterglowAttackReady: false,
      afterglowActive: false,
      markedEnemyCount: 0,
      activePathCount: 0,
      activePathRemainingSeconds: 0,
      eternalInvulnActiveCount: 0,
      lastWTargetKind: null,
      lastRCleanseCount: 0,
      eternalRemainingSeconds: 0,
      eternalTotalDurationSeconds: 0,
      eternalBlockedDamage: 0,
      eternalLethalSaveCount: 0,
      lastRTotalBlocked: 0,
      lastRTotalHeal: 0,
      lastRLethalSaveCount: 0,
      lastRSummaryFlashSeconds: 0,
      wShieldRemainingSeconds: 0,
    };
  }
  const refTick =
    typeof currentTick === 'number' && Number.isFinite(currentTick)
      ? currentTick
      : state.lastKnownTick;
  const selfAfterglow = state.afterglowUnits.get(heroId);
  let markedEnemyCount = 0;
  for (const expTick of state.markedEnemies.values()) {
    if (expTick >= refTick) {
      markedEnemyCount += 1;
    }
  }
  let activePathCount = 0;
  let maxPathRemainingTicks = 0;
  for (const path of state.paths) {
    if (!Number.isFinite(path.expiresTick)) {
      continue;
    }
    const rem = Math.max(0, path.expiresTick - refTick);
    if (rem > 0) {
      activePathCount += 1;
      if (rem > maxPathRemainingTicks) {
        maxPathRemainingTicks = rem;
      }
    }
  }
  const activePathRemainingSeconds = Number((maxPathRemainingTicks / SIM_TICK_RATE).toFixed(2));
  let maxEternalRemainingTicks = 0;
  let maxEternalTotalTicks = 0;
  let eternalBlockedDamage = 0;
  let eternalLethalSaveCount = 0;
  for (const buff of state.eternalBuffs) {
    const rem = Math.max(0, buff.expiresTick - refTick);
    if (rem > maxEternalRemainingTicks) {
      maxEternalRemainingTicks = rem;
    }
    if (buff.totalDurationTicks > maxEternalTotalTicks) {
      maxEternalTotalTicks = buff.totalDurationTicks;
    }
    eternalBlockedDamage += buff.blockedDamage;
    if (buff.lethalSaved) {
      eternalLethalSaveCount += 1;
    }
  }
  const lastRSummaryTicks =
    state.lastRSummaryExpiresTick > refTick ? state.lastRSummaryExpiresTick - refTick : 0;
  const wShieldTicks =
    state.lastWTargetKind !== null &&
    Number.isFinite(state.lastWTargetExpiresTick) &&
    state.lastWTargetExpiresTick > refTick
      ? state.lastWTargetExpiresTick - refTick
      : 0;
  const wShieldRemainingSeconds = Number((wShieldTicks / SIM_TICK_RATE).toFixed(2));
  return {
    afterglowAttackReady: state.afterglowAttackReady,
    afterglowActive: Boolean(selfAfterglow && selfAfterglow.expiresTick >= refTick),
    markedEnemyCount,
    activePathCount: activePathRemainingSeconds > 0 ? activePathCount : 0,
    activePathRemainingSeconds,
    eternalInvulnActiveCount: state.eternalBuffs.length,
    lastWTargetKind: wShieldRemainingSeconds > 0 ? state.lastWTargetKind : null,
    lastRCleanseCount: state.lastRCleanseCount,
    eternalRemainingSeconds: Number((maxEternalRemainingTicks / SIM_TICK_RATE).toFixed(2)),
    eternalTotalDurationSeconds: Number((maxEternalTotalTicks / SIM_TICK_RATE).toFixed(2)),
    eternalBlockedDamage: Math.round(eternalBlockedDamage),
    eternalLethalSaveCount,
    lastRTotalBlocked: Math.round(state.lastRTotalBlocked),
    lastRTotalHeal: Math.round(state.lastRTotalHeal),
    lastRLethalSaveCount: state.lastRLethalSaveCount,
    lastRSummaryFlashSeconds: Number((lastRSummaryTicks / SIM_TICK_RATE).toFixed(2)),
    wShieldRemainingSeconds,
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

function safeNonNegative(v: number): number {
  return Number.isFinite(v) ? Math.max(0, v) : 0;
}

function clampToMap(pos: Vec2, mapWidth: number, mapHeight: number, pad = 16): Vec2 {
  return {
    x: clamp(pos.x, pad, mapWidth - pad),
    y: clamp(pos.y, pad, mapHeight - pad),
  };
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

function normalizeDir(dx: number, dy: number, fallbackFacing: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (Number.isFinite(len) && len > 1e-5) {
    return { x: dx / len, y: dy / len };
  }
  const safeFacing = Number.isFinite(fallbackFacing) ? fallbackFacing : -Math.PI / 2;
  return { x: Math.cos(safeFacing), y: Math.sin(safeFacing) };
}

function hasControlLock(hero: Pick<UnitState, 'statuses'>): boolean {
  return hero.statuses.some(
    (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
  );
}

function hasInvulnerableStatus(unit: Pick<UnitState, 'statuses'>): boolean {
  return unit.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0);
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

function distancePointToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq <= 1e-6) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / abLenSq, 0, 1);
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

function recomputeShieldTotal(unit: UnitState): void {
  let total = 0;
  for (const st of unit.statuses) {
    if (st.kind === 'shield' && st.remainingTicks > 0 && Number.isFinite(st.magnitude) && st.magnitude > 0) {
      total += st.magnitude;
    }
  }
  unit.shield = total;
}

function upsertMapTrackedStatus(
  ctx: SimContext,
  unit: UnitState,
  map: Map<EntityId, string>,
  kind: StatusEffectKind,
  sourceId: EntityId,
  durationTicks: number,
  magnitude: number,
): void {
  const existingId = map.get(unit.id);
  let prevShieldMagnitude = 0;
  let effectiveDuration = durationTicks;
  if (existingId) {
    const existingIdx = unit.statuses.findIndex((s) => s.id === existingId && s.kind === kind);
    const existing = existingIdx >= 0 ? unit.statuses[existingIdx] : undefined;
    if (existing && existing.remainingTicks > 0) {
      if (kind === 'shield') {
        // 护盾刷新必须重走 ctx.applyStatus，确保烽火祝祷炉等代理钩子稳定施加增幅与攻速刷新，同时不堆叠旧盾
        prevShieldMagnitude = existing.magnitude;
        effectiveDuration = Math.max(existing.remainingTicks, durationTicks);
        unit.statuses.splice(existingIdx, 1);
        recomputeShieldTotal(unit);
      } else {
        existing.remainingTicks = Math.max(existing.remainingTicks, durationTicks);
        existing.magnitude = Math.max(existing.magnitude, magnitude);
        return;
      }
    }
  }
  const prevLen = unit.statuses.length;
  ctx.applyStatus(unit.id, {
    kind,
    sourceId,
    remainingTicks: effectiveDuration,
    magnitude,
  });
  for (let i = unit.statuses.length - 1; i >= prevLen; i -= 1) {
    const added = unit.statuses[i];
    if (added && added.kind === kind && added.sourceId === sourceId) {
      if (kind === 'shield' && prevShieldMagnitude > added.magnitude) {
        added.magnitude = prevShieldMagnitude;
        recomputeShieldTotal(unit);
      }
      map.set(unit.id, added.id);
      return;
    }
  }
}

function grantAfterglowToUnit(
  ctx: SimContext,
  sourceHero: UnitState,
  target: UnitState,
  state: LanternkeeperRuntimeState,
): void {
  if (!isUnitLiving(target) || target.kind === 'tower' || target.kind === 'beacon') {
    return;
  }
  const nowTick = ctx.world.tick;
  const prev = state.afterglowUnits.get(target.id);
  let hasteId = prev?.hasteStatusId ?? null;
  let refreshed = false;
  if (hasteId) {
    const existing = target.statuses.find((s) => s.id === hasteId && s.kind === 'haste');
    if (existing && existing.remainingTicks > 0) {
      existing.remainingTicks = Math.max(existing.remainingTicks, LANTERNKEEPER_AFTERGLOW_TICKS);
      existing.magnitude = Math.max(existing.magnitude, LANTERNKEEPER_AFTERGLOW_HASTE);
      refreshed = true;
    }
  }
  if (!refreshed) {
    const prevLen = target.statuses.length;
    ctx.applyStatus(target.id, {
      kind: 'haste',
      sourceId: sourceHero.id,
      remainingTicks: LANTERNKEEPER_AFTERGLOW_TICKS,
      magnitude: LANTERNKEEPER_AFTERGLOW_HASTE,
    });
    hasteId = null;
    for (let i = target.statuses.length - 1; i >= prevLen; i -= 1) {
      const added = target.statuses[i];
      if (added && added.kind === 'haste' && added.sourceId === sourceHero.id) {
        hasteId = added.id;
        break;
      }
    }
  }
  state.afterglowUnits.set(target.id, {
    expiresTick: nowTick + LANTERNKEEPER_AFTERGLOW_TICKS,
    hasteStatusId: hasteId,
  });
}

function triggerAfterglowOnAid(
  ctx: SimContext,
  hero: UnitState,
  aidedUnit: UnitState | undefined,
  state: LanternkeeperRuntimeState,
): void {
  state.afterglowAttackReady = true;
  grantAfterglowToUnit(ctx, hero, hero, state);
  if (aidedUnit && aidedUnit.id !== hero.id && aidedUnit.kind === 'hero') {
    grantAfterglowToUnit(ctx, hero, aidedUnit, state);
  }
}

/**
 * 灯语者普攻命中：若「守望余辉」强化普攻就绪，对目标施加 4 秒「余辉印记」（全友军 +8% 增伤）
 * 并附加光尘魔法伤害（兼容 SimWorld 致死普攻 target.hp === 0 时序）。
 */
export function onLanternkeeperBasicAttack(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: LanternkeeperRuntimeState,
  magicPen: number,
): number {
  if (!isUnitLiving(hero) || !target.alive || target.team === hero.team) {
    return 0;
  }
  state.lastKnownTick = ctx.world.tick;
  if (!state.afterglowAttackReady) {
    return 0;
  }
  state.afterglowAttackReady = false;

  const nowTick = ctx.world.tick;
  state.markedEnemies.set(target.id, nowTick + LANTERNKEEPER_MARK_DURATION_TICKS);
  const existingMark = target.statuses.find(
    (s) => s.kind === 'mark' && s.sourceId === hero.id && s.remainingTicks > 0,
  );
  if (existingMark) {
    existingMark.remainingTicks = Math.max(
      existingMark.remainingTicks,
      LANTERNKEEPER_MARK_DURATION_TICKS,
    );
  } else {
    ctx.applyStatus(target.id, {
      kind: 'mark',
      sourceId: hero.id,
      remainingTicks: LANTERNKEEPER_MARK_DURATION_TICKS,
      magnitude: LANTERNKEEPER_MARK_ALLY_DMG_AMP,
    });
  }

  if (!Number.isFinite(target.hp) || target.hp <= 0) {
    return 0;
  }
  const level = sanitizeHeroLevel(hero.level);
  const bonusMagic =
    LANTERNKEEPER_PASSIVE_BASE_DAMAGE +
    LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE * level +
    LANTERNKEEPER_PASSIVE_AP_RATIO * safeNonNegative(hero.abilityPower);
  return ctx.applyDamage({
    sourceId: hero.id,
    targetId: target.id,
    amount: bonusMagic,
    damageType: 'magic',
    magicPen,
    sourceKind: 'skill',
    originPos: { x: hero.pos.x, y: hero.pos.y },
  });
}

/**
 * 检查某敌方目标是否带有灯语者「守望余辉」印记，若有则令友军伤害额外增伤 8%。
 */
export function isMarkedByLanternkeeper(
  state: LanternkeeperRuntimeState,
  targetId: EntityId,
  currentTick: number,
): boolean {
  const expTick = state.markedEnemies.get(targetId);
  return expTick !== undefined && expTick >= currentTick;
}

/**
 * 记录友军英雄在 R「不灭长明」无敌期间抵挡的伤害（供无敌结束按 32% 比例转回血），
 * 并在累计抵挡达到或超过该队友有效生命时触发一次「绝境救下」金环反馈，以及节流生成「长明抵挡」格挡波纹。
 */
export function recordEternalBlockedDamage(
  state: LanternkeeperRuntimeState,
  targetId: EntityId,
  amount: number,
  targetEffectiveHp?: number,
  ctx?: SimContext,
  targetUnit?: UnitState,
): void {
  if (!Number.isFinite(amount) || amount <= 0) {
    return;
  }
  const nowTick = ctx ? ctx.world.tick : state.lastKnownTick;
  for (const buff of state.eternalBuffs) {
    if (buff.targetId !== targetId) {
      continue;
    }
    buff.blockedDamage += amount;
    buff.blockedHitCount += 1;
    if (targetEffectiveHp !== undefined && Number.isFinite(targetEffectiveHp) && targetEffectiveHp >= 0) {
      buff.minEffectiveHp = Math.min(buff.minEffectiveHp, targetEffectiveHp);
    }
    const lethalThreshold = Math.max(1, buff.minEffectiveHp);
    const justSavedFromDeath = !buff.lethalSaved && buff.blockedDamage >= lethalThreshold;
    if (justSavedFromDeath) {
      buff.lethalSaved = true;
    }
    if (ctx && targetUnit) {
      if (justSavedFromDeath) {
        buff.lastDeflectZoneTick = nowTick;
        ctx.spawnZone({
          team: targetUnit.team,
          sourceId: targetUnit.id,
          pos: { x: targetUnit.pos.x, y: targetUnit.pos.y },
          radius: targetUnit.radius + 42,
          remainingTicks: LANTERNKEEPER_R_SAVE_VFX_TICKS,
          totalTicks: LANTERNKEEPER_R_SAVE_VFX_TICKS,
          color: LANTERNKEEPER_SIGNATURE_COLOR,
          isDangerToPlayer: false,
          label: '绝境救下',
        });
      } else if (
        amount >= LANTERNKEEPER_R_DEFLECT_MIN_DAMAGE &&
        nowTick - buff.lastDeflectZoneTick >= LANTERNKEEPER_R_DEFLECT_THROTTLE_TICKS
      ) {
        buff.lastDeflectZoneTick = nowTick;
        ctx.spawnZone({
          team: targetUnit.team,
          sourceId: targetUnit.id,
          pos: { x: targetUnit.pos.x, y: targetUnit.pos.y },
          radius: targetUnit.radius + 26,
          remainingTicks: LANTERNKEEPER_R_DEFLECT_VFX_TICKS,
          totalTicks: LANTERNKEEPER_R_DEFLECT_VFX_TICKS,
          color: LANTERNKEEPER_ACCENT_COLOR,
          isDangerToPlayer: false,
          label: '长明抵挡',
        });
      }
    }
  }
}

function applyLanternPathAura(
  ctx: SimContext,
  hero: UnitState,
  path: LanternPathInstance,
  state: LanternkeeperRuntimeState,
): void {
  const midPos: Vec2 = {
    x: (path.start.x + path.end.x) * 0.5,
    y: (path.start.y + path.end.y) * 0.5,
  };
  const searchRadius =
    Math.hypot(path.end.x - path.start.x, path.end.y - path.start.y) * 0.5 +
    LANTERNKEEPER_E_HALF_WIDTH +
    48;
  const units = ctx
    .getUnitsInRadius(midPos, searchRadius)
    .filter((u) => isUnitLiving(u) && u.kind !== 'tower' && u.kind !== 'beacon')
    .sort((a, b) => a.id - b.id);

  const auraTicks = LANTERNKEEPER_E_AURA_INTERVAL_TICKS + 12;
  for (const unit of units) {
    const dist = distancePointToSegment(unit.pos, path.start, path.end);
    if (dist > LANTERNKEEPER_E_HALF_WIDTH + unit.radius) {
      continue;
    }
    if (unit.team === hero.team) {
      upsertMapTrackedStatus(
        ctx,
        unit,
        state.eAllyHasteByTarget,
        'haste',
        hero.id,
        auraTicks,
        LANTERNKEEPER_E_ALLY_HASTE,
      );
      upsertMapTrackedStatus(
        ctx,
        unit,
        state.eAllyAsByTarget,
        'attack_speed_buff',
        hero.id,
        auraTicks,
        LANTERNKEEPER_E_ALLY_AS,
      );
    } else {
      if (
        shouldSkipDormantNeutralBeast(hero, unit) ||
        unit.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)
      ) {
        continue;
      }
      // 涵盖 enemy 与已激怒的 neutral 夜幕巨兽，与其余 5 英雄敌对判定一致
      upsertMapTrackedStatus(
        ctx,
        unit,
        state.eEnemySlowByTarget,
        'slow',
        hero.id,
        auraTicks,
        LANTERNKEEPER_E_ENEMY_SLOW,
      );
    }
  }
}

function pulseLanternPathDamage(
  ctx: SimContext,
  hero: UnitState,
  path: LanternPathInstance,
): void {
  const midPos: Vec2 = {
    x: (path.start.x + path.end.x) * 0.5,
    y: (path.start.y + path.end.y) * 0.5,
  };
  const searchRadius =
    Math.hypot(path.end.x - path.start.x, path.end.y - path.start.y) * 0.5 +
    LANTERNKEEPER_E_HALF_WIDTH +
    48;
  const enemies = ctx
    .getUnitsInRadius(midPos, searchRadius)
    .filter(
      (u) =>
        isUnitLiving(u) &&
        u.team !== hero.team &&
        !shouldSkipDormantNeutralBeast(hero, u),
    )
    .sort((a, b) => a.id - b.id);

  for (const enemy of enemies) {
    if (!isUnitLiving(enemy)) {
      continue;
    }
    const dist = distancePointToSegment(enemy.pos, path.start, path.end);
    if (dist > LANTERNKEEPER_E_HALF_WIDTH + enemy.radius) {
      continue;
    }
    const dealt = ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: path.damagePerPulse,
      damageType: 'magic',
      magicPen: path.magicPen,
      sourceKind: 'dot',
    });
    if (dealt <= 0 || !isUnitLiving(enemy)) {
      continue;
    }
    // 间歇灼光仅打断非首领/非巨兽的冲锋/高速敌军，避免无条件每秒定身首领
    if (
      enemy.kind !== 'boss' &&
      enemy.kind !== 'beast' &&
      enemy.moveSpeed >= LANTERNKEEPER_E_INTERRUPT_MIN_SPEED
    ) {
      ctx.applyStatus(enemy.id, {
        kind: 'root',
        sourceId: hero.id,
        remainingTicks: LANTERNKEEPER_E_INTERRUPT_ROOT_TICKS,
        magnitude: 1,
      });
    }
  }
}

/**
 * 60Hz 每帧驱动：维护「守望余辉」回蓝、E 引路风灯持续通道光环与每秒灼光打断、R 无敌结束按比例回血。
 */
export function tickLanternkeeper(
  ctx: SimContext,
  hero: UnitState,
  state: LanternkeeperRuntimeState,
): void {
  const nowTick = ctx.world.tick;
  state.lastKnownTick = nowTick;

  if (!isUnitLiving(hero)) {
    state.wasDead = true;
    state.afterglowAttackReady = false;
  } else if (state.wasDead) {
    state.wasDead = false;
    state.afterglowUnits.clear();
  }

  if (state.lastWTargetKind !== null && state.lastWTargetExpiresTick >= 0 && nowTick >= state.lastWTargetExpiresTick) {
    state.lastWTargetKind = null;
    state.lastWTargetExpiresTick = -1;
  }

  // 1) Afterglow mana regeneration tick (+6 mana/s for affected living heroes)
  const manaPerTick = LANTERNKEEPER_AFTERGLOW_MANA_PER_SEC / SIM_TICK_RATE;
  for (const [unitId, entry] of state.afterglowUnits) {
    const unit = ctx.getUnit(unitId);
    if (!unit || !isUnitLiving(unit) || entry.expiresTick < nowTick) {
      state.afterglowUnits.delete(unitId);
      continue;
    }
    if (unit.maxMana > 0) {
      unit.mana = Math.min(unit.maxMana, unit.mana + manaPerTick);
    }
  }

  // 2) Prune expired or dead marked enemies
  for (const [enemyId, expTick] of state.markedEnemies) {
    const u = ctx.getUnit(enemyId);
    if (expTick < nowTick || !u || !u.alive) {
      state.markedEnemies.delete(enemyId);
    }
  }

  // 3) Update active E lantern paths (aura refresh + 1s radiant burn/interrupt pulse)
  for (let i = state.paths.length - 1; i >= 0; i -= 1) {
    const path = state.paths[i]!;
    if (nowTick >= path.nextAuraTick && nowTick <= path.expiresTick) {
      applyLanternPathAura(ctx, hero, path, state);
      path.nextAuraTick += LANTERNKEEPER_E_AURA_INTERVAL_TICKS;
    }
    if (nowTick >= path.nextPulseTick && path.pulsesRemaining > 0) {
      pulseLanternPathDamage(ctx, hero, path);
      path.pulsesRemaining -= 1;
      path.nextPulseTick += LANTERNKEEPER_E_PULSE_INTERVAL_TICKS;
    }
    if (nowTick > path.expiresTick && path.pulsesRemaining <= 0) {
      state.paths.splice(i, 1);
    }
  }

  // 4) Resolve R eternal invulnerability end-of-duration heal, emit golden「长明绽放」bloom zones,
  //    record rescue summary telemetry, then clear this buff's +1 buffer invulnerable status before
  //    Step 5 combat so Step 1 expiry-tick burn is still blocked & converted into 32% heal while
  //    total combat invulnerability stays strictly `invulnTicks`.
  let resolvedAnyR = false;
  let resolvedBlocked = 0;
  let resolvedHeal = 0;
  let resolvedLethalSaves = 0;
  for (let i = state.eternalBuffs.length - 1; i >= 0; i -= 1) {
    const buff = state.eternalBuffs[i]!;
    if (nowTick >= buff.expiresTick) {
      state.eternalBuffs.splice(i, 1);
      resolvedAnyR = true;
      resolvedBlocked += buff.blockedDamage;
      if (buff.lethalSaved) {
        resolvedLethalSaves += 1;
      }
      const ally = ctx.getUnit(buff.targetId);
      if (ally) {
        if (isUnitLiving(ally)) {
          const healAmount = buff.baseHeal + buff.blockedDamage * LANTERNKEEPER_R_BLOCKED_HEAL_RATIO;
          const actualHealed = ctx.applyHeal(hero.id, ally.id, healAmount);
          resolvedHeal += Number.isFinite(actualHealed) ? Math.max(0, actualHealed) : 0;
          ctx.spawnZone({
            team: ally.team,
            sourceId: hero.id,
            pos: { x: ally.pos.x, y: ally.pos.y },
            radius: ally.radius + 46,
            remainingTicks: LANTERNKEEPER_R_BLOOM_VFX_TICKS,
            totalTicks: LANTERNKEEPER_R_BLOOM_VFX_TICKS,
            color: LANTERNKEEPER_SIGNATURE_COLOR,
            isDangerToPlayer: false,
            label: '长明绽放',
          });
          if (isUnitLiving(hero)) {
            triggerAfterglowOnAid(ctx, hero, ally, state);
          }
        }
        if (buff.invulnStatusId) {
          const statusIdx = ally.statuses.findIndex(
            (s) => s.id === buff.invulnStatusId && s.kind === 'invulnerable',
          );
          if (statusIdx >= 0) {
            ally.statuses.splice(statusIdx, 1);
          }
        }
      }
    }
  }
  if (resolvedAnyR) {
    state.lastRTotalBlocked = resolvedBlocked;
    state.lastRTotalHeal = resolvedHeal;
    state.lastRLethalSaveCount = resolvedLethalSaves;
    state.lastRSummaryExpiresTick = nowTick + LANTERNKEEPER_R_SUMMARY_FLASH_TICKS;
  }
}

export interface LanternkeeperQPreview {
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
  readonly aimPoint: Vec2;
  /** 195 码内将被治疗的友方英雄/小兵 ID（升序） */
  readonly allyTargetIds: readonly EntityId[];
  /** 其中生命值低于 40%、享受 +30% 低血急救加成的友方目标 ID */
  readonly criticalAllyTargetIds: readonly EntityId[];
  /** 195 码内将被伤害并减速 25% 的敌军 ID（排除无敌与休眠野怪） */
  readonly enemyTargetIds: readonly EntityId[];
  /** 常规目标治疗量（含烽火祝祷炉增幅） */
  readonly normalHealAmount: number;
  /** 低血目标（<40% HP）+30% 急救治疗量（含烽火祝祷炉增幅） */
  readonly lowHpHealAmount: number;
  /** 对敌税前魔法伤害（72%） */
  readonly enemyMagicDamage: number;
}

export interface LanternkeeperEPreview {
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
  readonly expectedTotalDamage: number;
  readonly start: Vec2;
  readonly end: Vec2;
  /** 440×140 通道内享受 +30% 移速与 +15% 攻速的友军 ID */
  readonly allyTargetIds: readonly EntityId[];
  /** 通道内受 30% 减速与 5 跳灼光伤害的敌军 ID（排除无敌与休眠巨兽） */
  readonly enemyTargetIds: readonly EntityId[];
  /** 其中满足冲锋打断条件（非首领/非巨兽且移速 >= 95）的高速敌军 ID */
  readonly interruptibleEnemyIds: readonly EntityId[];
}

export interface LanternkeeperRPreview {
  readonly unlocked: boolean;
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
  readonly invulnDurationSeconds: number;
  readonly baseEndHeal: number;
  /** 全图将获无敌与驱散的存活友方英雄 ID */
  readonly allyHeroIds: readonly EntityId[];
  /** 其中处于濒危（<40% HP）的友方英雄 ID */
  readonly criticalAllyHeroIds: readonly EntityId[];
  /** 其中身上存在可驱散敌方负面状态的友方英雄 ID */
  readonly cleansableAllyHeroIds: readonly EntityId[];
  /** 本次施放预计可驱散的敌方控制/负面状态总数 */
  readonly totalCleansableStatuses: number;
  /** 12 级（2 阶）时 420 码内将同步获得护盾与 25% 减伤的我方防御塔 ID */
  readonly fortifiedTowerIds: readonly EntityId[];
  /** 12 级护塔护盾量（含烽火祝祷炉护塔增幅；12 级前为 0） */
  readonly lv12TowerShieldAmount: number;
}

/**
 * 计算灯语者 Q「明灯甘露」落点、低血急救友军与减速敌军预览（与 castLanternkeeperSkill('Q') 1:1 对齐）。
 */
export function computeLanternkeeperQPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
): LanternkeeperQPreview {
  const aimPoint = isValidVec2(targetPos)
    ? clampToMap(clampPointInRange(hero.pos, targetPos, LANTERNKEEPER_Q_RANGE), mapWidth, mapHeight, 16)
    : clampToMap(
        {
          x: hero.pos.x + Math.cos(hero.facing) * 180,
          y: hero.pos.y + Math.sin(hero.facing) * 180,
        },
        mapWidth,
        mapHeight,
        16,
      );
  const def = getHeroDefinition('lanternkeeper');
  const skill = def.skills.Q;
  const rank = Math.max(1, getHeroSkillRankAtLevel('Q', sanitizeHeroLevel(hero.level)));
  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const safeAp = safeNonNegative(hero.abilityPower);
  const basePower = (skill.baseValues[idx] ?? 64) + (skill.apRatio ?? 0.65) * safeAp;
  const emberAmp = heroHasItemPassive(hero, 'ember_blessing')
    ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
    : 1;

  const allyTargetIds: EntityId[] = [];
  const criticalAllyTargetIds: EntityId[] = [];
  const enemyTargetIds: EntityId[] = [];
  for (const u of units) {
    if (!isUnitLiving(u)) continue;
    const dist = Math.hypot(u.pos.x - aimPoint.x, u.pos.y - aimPoint.y);
    if (dist > LANTERNKEEPER_Q_RADIUS + u.radius) continue;
    if (u.team === hero.team && (u.kind === 'hero' || u.kind === 'minion')) {
      allyTargetIds.push(u.id);
      if (u.hp / Math.max(1, u.maxHp) < LANTERNKEEPER_Q_LOW_HP_THRESHOLD) {
        criticalAllyTargetIds.push(u.id);
      }
    } else if (
      u.team !== hero.team &&
      !hasInvulnerableStatus(u) &&
      !shouldSkipDormantNeutralBeast(hero, u)
    ) {
      enemyTargetIds.push(u.id);
    }
  }
  allyTargetIds.sort((a, b) => a - b);
  criticalAllyTargetIds.sort((a, b) => a - b);
  enemyTargetIds.sort((a, b) => a - b);
  const blockedByControl = hasControlLock(hero);
  return {
    blockedByControl,
    canCast: isUnitLiving(hero) && !blockedByControl,
    aimPoint,
    allyTargetIds,
    criticalAllyTargetIds,
    enemyTargetIds,
    normalHealAmount: basePower * emberAmp,
    lowHpHealAmount: basePower * LANTERNKEEPER_Q_LOW_HP_HEAL_MULT * emberAmp,
    enemyMagicDamage: basePower * LANTERNKEEPER_Q_DAMAGE_RATIO,
  };
}

/**
 * 计算灯语者 E「引路风灯」440×140 通道内加速友军与减速/打断高速敌军预览（与 castLanternkeeperSkill('E') 1:1 对齐）。
 */
export function computeLanternkeeperEPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  mapWidth = 1200,
  mapHeight = 1800,
): LanternkeeperEPreview {
  const def = getHeroDefinition('lanternkeeper');
  const skill = def.skills.E;
  const rank = getHeroSkillRankAtLevel('E', sanitizeHeroLevel(hero.level));
  const unlocked = rank > 0;
  const blockedByControl = hasControlLock(hero);
  const canCast = isUnitLiving(hero) && unlocked && !blockedByControl;
  const safeAp = safeNonNegative(hero.abilityPower);
  const idx = unlocked ? clamp(rank - 1, 0, skill.maxRank - 1) : 0;
  const expectedTotalDamage = unlocked
    ? (skill.baseValues[idx] ?? 75) + (skill.apRatio ?? 0.45) * safeAp
    : 0;
  const aimDir = isValidVec2(targetPos)
    ? normalizeDir(targetPos.x - hero.pos.x, targetPos.y - hero.pos.y, hero.facing)
    : normalizeDir(0, 0, hero.facing);
  const start = { x: hero.pos.x, y: hero.pos.y };
  const end = clampToMap(
    {
      x: start.x + aimDir.x * LANTERNKEEPER_E_RANGE,
      y: start.y + aimDir.y * LANTERNKEEPER_E_RANGE,
    },
    mapWidth,
    mapHeight,
    16,
  );
  const allyTargetIds: EntityId[] = [];
  const enemyTargetIds: EntityId[] = [];
  const interruptibleEnemyIds: EntityId[] = [];
  for (const u of units) {
    if (!isUnitLiving(u) || u.kind === 'tower' || u.kind === 'beacon') continue;
    const dist = distancePointToSegment(u.pos, start, end);
    if (dist > LANTERNKEEPER_E_HALF_WIDTH + u.radius) continue;
    if (u.team === hero.team) {
      allyTargetIds.push(u.id);
    } else if (!hasInvulnerableStatus(u) && !shouldSkipDormantNeutralBeast(hero, u)) {
      enemyTargetIds.push(u.id);
      if (
        u.kind !== 'boss' &&
        u.kind !== 'beast' &&
        u.moveSpeed >= LANTERNKEEPER_E_INTERRUPT_MIN_SPEED
      ) {
        interruptibleEnemyIds.push(u.id);
      }
    }
  }
  allyTargetIds.sort((a, b) => a - b);
  enemyTargetIds.sort((a, b) => a - b);
  interruptibleEnemyIds.sort((a, b) => a - b);
  return {
    unlocked,
    blockedByControl,
    canCast,
    expectedTotalDamage,
    start,
    end,
    allyTargetIds,
    enemyTargetIds,
    interruptibleEnemyIds,
  };
}

/**
 * 计算灯语者 R「不灭长明」全图庇护人数、濒危急救人数、可驱散控制数与 12 级护塔范围预览（与 castLanternkeeperSkill('R') 1:1 对齐）。
 */
export function computeLanternkeeperRPreview(
  hero: UnitState,
  units: readonly UnitState[],
): LanternkeeperRPreview {
  const def = getHeroDefinition('lanternkeeper');
  const skill = def.skills.R;
  const rank = getHeroSkillRankAtLevel('R', sanitizeHeroLevel(hero.level));
  const unlocked = rank > 0;
  const blockedByControl = hasControlLock(hero);
  const canCast = isUnitLiving(hero) && unlocked && !blockedByControl;
  const safeAp = safeNonNegative(hero.abilityPower);
  const idx = rank > 0 ? clamp(rank - 1, 0, skill.maxRank - 1) : 0;
  const invulnTicks =
    rank > 0 ? (LANTERNKEEPER_R_DURATION_TICKS[idx] ?? LANTERNKEEPER_R_DURATION_TICKS[0]!) : 0;
  const emberHealAmp = heroHasItemPassive(hero, 'ember_blessing')
    ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
    : 1;
  const emberTowerAmp = heroHasItemPassive(hero, 'ember_blessing')
    ? 1 + EMBER_BLESSING_TOWER_SHIELD_BONUS
    : 1;
  const baseEndHeal =
    rank > 0
      ? ((skill.baseValues[idx] ?? 120) + (skill.apRatio ?? 0.55) * safeAp) * emberHealAmp
      : 0;
  const lv12TowerShieldAmount =
    rank >= 2
      ? (LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE +
          LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO * safeAp) *
        emberTowerAmp
      : 0;

  const unitTeamById = new Map<EntityId, UnitState['team']>();
  for (const u of units) {
    unitTeamById.set(u.id, u.team);
  }

  const allyHeroIds: EntityId[] = [];
  const criticalAllyHeroIds: EntityId[] = [];
  const cleansableAllyHeroIds: EntityId[] = [];
  const fortifiedTowerIds: EntityId[] = [];
  let totalCleansableStatuses = 0;

  for (const u of units) {
    if (!isUnitLiving(u) || u.team !== hero.team) continue;
    if (u.kind === 'hero') {
      allyHeroIds.push(u.id);
      if (u.hp / Math.max(1, u.maxHp) < LANTERNKEEPER_Q_LOW_HP_THRESHOLD) {
        criticalAllyHeroIds.push(u.id);
      }
      let cleansable = 0;
      for (const st of u.statuses) {
        if (st.remainingTicks <= 0 || !CLEANSEABLE_KINDS.has(st.kind)) continue;
        const srcTeam = unitTeamById.get(st.sourceId);
        if (srcTeam !== hero.team) {
          cleansable += 1;
        }
      }
      if (cleansable > 0) {
        cleansableAllyHeroIds.push(u.id);
        totalCleansableStatuses += cleansable;
      }
    } else if (rank >= 2 && u.kind === 'tower') {
      const dist = Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y);
      if (dist <= LANTERNKEEPER_R_TOWER_RADIUS + u.radius) {
        fortifiedTowerIds.push(u.id);
      }
    }
  }
  allyHeroIds.sort((a, b) => a - b);
  criticalAllyHeroIds.sort((a, b) => a - b);
  cleansableAllyHeroIds.sort((a, b) => a - b);
  fortifiedTowerIds.sort((a, b) => a - b);

  return {
    unlocked,
    blockedByControl,
    canCast,
    invulnDurationSeconds: Number((invulnTicks / SIM_TICK_RATE).toFixed(2)),
    baseEndHeal,
    allyHeroIds,
    criticalAllyHeroIds,
    cleansableAllyHeroIds,
    totalCleansableStatuses,
    fortifiedTowerIds,
    lv12TowerShieldAmount,
  };
}

export interface LanternkeeperWPreview {
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
  readonly targetId: EntityId;
  readonly targetKind: 'tower' | 'hero';
  readonly shieldAmount: number;
  readonly grantsTowerAsBuff: boolean;
  readonly grantsHeroHaste: boolean;
}

/**
 * 灯语者 W(F)「烽垣星盾」唯一事实源选敌逻辑（sim 实算与 UI 高亮预览共享）：
 * 1) 若显式传入范围内存活友方英雄/防御塔 `targetId`，直接锁定；
 * 2) 若传入鼠标坐标 `targetPos`，在 400 码范围内选距离鼠标最近的友方英雄/防御塔；
 * 3) 否则默认选范围内当前生命百分比最低的友方防御塔或英雄，范围内无其他目标时回落至自身。
 */
export function resolveLanternkeeperWTarget(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  targetId?: EntityId,
): UnitState {
  if (targetId !== undefined) {
    const direct = units.find((u) => u.id === targetId);
    if (
      direct &&
      isUnitLiving(direct) &&
      direct.team === hero.team &&
      (direct.kind === 'hero' || direct.kind === 'tower') &&
      Math.hypot(direct.pos.x - hero.pos.x, direct.pos.y - hero.pos.y) <=
        LANTERNKEEPER_W_RANGE + direct.radius
    ) {
      return direct;
    }
  }

  const candidates = units.filter(
    (u) =>
      isUnitLiving(u) &&
      u.team === hero.team &&
      (u.kind === 'hero' || u.kind === 'tower') &&
      Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
        LANTERNKEEPER_W_RANGE + u.radius,
  );

  if (candidates.length === 0) {
    return hero;
  }

  if (isValidVec2(targetPos)) {
    candidates.sort((a, b) => {
      const da = Math.hypot(a.pos.x - targetPos.x, a.pos.y - targetPos.y);
      const db = Math.hypot(b.pos.x - targetPos.x, b.pos.y - targetPos.y);
      if (Math.abs(da - db) > 1e-4) return da - db;
      return a.id - b.id;
    });
    return candidates[0]!;
  }

  // Default smart target: lowest HP% allied tower or hero in range
  candidates.sort((a, b) => {
    const ra = a.hp / Math.max(1, a.maxHp);
    const rb = b.hp / Math.max(1, b.maxHp);
    if (Math.abs(ra - rb) > 1e-4) return ra - rb;
    return a.id - b.id;
  });
  return candidates[0]!;
}

/**
 * 计算灯语者 W(F)「烽垣星盾」的实时护盾目标与数值预览（与 castLanternkeeperSkill('W') 1:1 对齐）。
 */
export function computeLanternkeeperWPreview(
  hero: UnitState,
  units: readonly UnitState[],
  targetPos?: Vec2,
  targetId?: EntityId,
): LanternkeeperWPreview {
  const target = resolveLanternkeeperWTarget(hero, units, targetPos, targetId);
  const def = getHeroDefinition('lanternkeeper');
  const skill = def.skills.W;
  const level = sanitizeHeroLevel(hero.level);
  const rank = Math.max(1, getHeroSkillRankAtLevel('W', level));
  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const safeAp = safeNonNegative(hero.abilityPower);
  const baseShield = (skill.baseValues[idx] ?? 98) + (skill.apRatio ?? 0.44) * safeAp;
  const isTower = target.kind === 'tower';
  const rawShield = isTower ? baseShield * LANTERNKEEPER_W_TOWER_SHIELD_MULT : baseShield;
  const emberAmp = heroHasItemPassive(hero, 'ember_blessing')
    ? 1 + (isTower ? EMBER_BLESSING_TOWER_SHIELD_BONUS : EMBER_BLESSING_HEAL_SHIELD_BONUS)
    : 1;
  const blockedByControl = hasControlLock(hero);
  return {
    blockedByControl,
    canCast: isUnitLiving(hero) && !blockedByControl,
    targetId: target.id,
    targetKind: isTower ? 'tower' : 'hero',
    shieldAmount: rawShield * emberAmp,
    grantsTowerAsBuff: isTower,
    grantsHeroHaste: !isTower,
  };
}

function resolveShieldTarget(
  ctx: SimContext,
  hero: UnitState,
  targetPos?: Vec2,
  targetId?: EntityId,
): UnitState {
  const candidates = ctx.getUnitsInRadius(hero.pos, LANTERNKEEPER_W_RANGE + 48, hero.team);
  if (targetId !== undefined) {
    const direct = ctx.getUnit(targetId);
    if (direct && !candidates.some((u) => u.id === direct.id)) {
      candidates.push(direct);
    }
  }
  return resolveLanternkeeperWTarget(hero, candidates, targetPos, targetId);
}

/**
 * 施放灯语者 Q / W(F) / E / R。严格对齐 src/data/heroes.ts L795-935。
 */
export function castLanternkeeperSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: LanternkeeperRuntimeState,
  cdr: number,
  magicPen: number,
  targetPos?: Vec2,
  targetId?: EntityId,
): boolean {
  if (!isUnitLiving(hero)) {
    return false;
  }
  // R「不灭长明」允许自身在非死亡但被沉默外的控制下解控？保持与其余英雄一致：眩晕/沉默禁放
  if (hasControlLock(hero)) {
    return false;
  }

  const def = getHeroDefinition('lanternkeeper');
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
      // 明灯甘露：380 码内投灯照亮 195 码，治疗友方英雄/小兵（<40% 血 +30%）并伤敌减速 25% 持续 2 秒
      const aimPoint = isValidVec2(targetPos)
        ? clampToMap(
            clampPointInRange(hero.pos, targetPos, LANTERNKEEPER_Q_RANGE),
            ctx.world.mapWidth,
            ctx.world.mapHeight,
            16,
          )
        : clampToMap(
            {
              x: hero.pos.x + Math.cos(hero.facing) * 180,
              y: hero.pos.y + Math.sin(hero.facing) * 180,
            },
            ctx.world.mapWidth,
            ctx.world.mapHeight,
            16,
          );

      const dir = normalizeDir(aimPoint.x - hero.pos.x, aimPoint.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'Q', cdTicks);

      const basePower = (skill.baseValues[idx] ?? 64) + (skill.apRatio ?? 0.65) * safeAp;
      const enemyDamage = basePower * LANTERNKEEPER_Q_DAMAGE_RATIO;

      const units = ctx
        .getUnitsInRadius(aimPoint, LANTERNKEEPER_Q_RADIUS + 48)
        .filter(
          (u) =>
            isUnitLiving(u) &&
            Math.hypot(u.pos.x - aimPoint.x, u.pos.y - aimPoint.y) <=
              LANTERNKEEPER_Q_RADIUS + u.radius,
        )
        .sort((a, b) => a.id - b.id);

      for (const u of units) {
        if (!isUnitLiving(u)) {
          continue;
        }
        if (u.team === hero.team && (u.kind === 'hero' || u.kind === 'minion')) {
          const isLowHp = u.hp / Math.max(1, u.maxHp) < LANTERNKEEPER_Q_LOW_HP_THRESHOLD;
          const healAmt = isLowHp ? basePower * LANTERNKEEPER_Q_LOW_HP_HEAL_MULT : basePower;
          ctx.applyHeal(hero.id, u.id, healAmt);
          triggerAfterglowOnAid(ctx, hero, u, state);
        } else if (u.team !== hero.team && !shouldSkipDormantNeutralBeast(hero, u)) {
          const dealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: u.id,
            amount: enemyDamage,
            damageType: 'magic',
            magicPen,
            sourceKind: 'skill',
            originPos: aimPoint,
          });
          if (dealt > 0 && isUnitLiving(u)) {
            ctx.applyStatus(u.id, {
              kind: 'slow',
              sourceId: hero.id,
              remainingTicks: LANTERNKEEPER_Q_SLOW_TICKS,
              magnitude: LANTERNKEEPER_Q_SLOW_MAGNITUDE,
            });
          }
        }
      }

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: aimPoint,
        radius: LANTERNKEEPER_Q_RADIUS,
        remainingTicks: LANTERNKEEPER_Q_VFX_TICKS,
        totalTicks: LANTERNKEEPER_Q_VFX_TICKS,
        color: LANTERNKEEPER_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '明灯甘露',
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
      // 烽垣星盾（F）：400 码内友军英雄或我方防御塔 4 秒琥珀护盾；给塔护盾 +18% 且攻速 +20%，给英雄移速 +25%
      const target = resolveShieldTarget(ctx, hero, targetPos, targetId);
      const dir = normalizeDir(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'W', cdTicks);

      const baseShield = (skill.baseValues[idx] ?? 98) + (skill.apRatio ?? 0.44) * safeAp;
      if (target.kind === 'tower') {
        const towerShield = baseShield * LANTERNKEEPER_W_TOWER_SHIELD_MULT;
        upsertMapTrackedStatus(
          ctx,
          target,
          state.wShieldStatusByTarget,
          'shield',
          hero.id,
          LANTERNKEEPER_W_DURATION_TICKS,
          towerShield,
        );
        upsertMapTrackedStatus(
          ctx,
          target,
          state.wSecondaryStatusByTarget,
          'attack_speed_buff',
          hero.id,
          LANTERNKEEPER_W_DURATION_TICKS,
          LANTERNKEEPER_W_TOWER_AS_BUFF,
        );
        state.lastWTargetKind = 'tower';
        state.lastWTargetExpiresTick = nowTick + LANTERNKEEPER_W_DURATION_TICKS;
      } else {
        upsertMapTrackedStatus(
          ctx,
          target,
          state.wShieldStatusByTarget,
          'shield',
          hero.id,
          LANTERNKEEPER_W_DURATION_TICKS,
          baseShield,
        );
        upsertMapTrackedStatus(
          ctx,
          target,
          state.wSecondaryStatusByTarget,
          'haste',
          hero.id,
          LANTERNKEEPER_W_DURATION_TICKS,
          LANTERNKEEPER_W_HERO_HASTE,
        );
        state.lastWTargetKind = 'hero';
        state.lastWTargetExpiresTick = nowTick + LANTERNKEEPER_W_DURATION_TICKS;
      }

      triggerAfterglowOnAid(ctx, hero, target, state);

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: { x: target.pos.x, y: target.pos.y },
        radius: target.radius + 36,
        remainingTicks: LANTERNKEEPER_W_VFX_TICKS,
        totalTicks: LANTERNKEEPER_W_VFX_TICKS,
        color: LANTERNKEEPER_ACCENT_COLOR,
        isDangerToPlayer: false,
        label: target.kind === 'tower' ? '护塔星盾' : '烽垣星盾',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'W',
        pos: { x: hero.pos.x, y: hero.pos.y },
        targetPos: { x: target.pos.x, y: target.pos.y },
      });
      return true;
    }

    case 'E': {
      // 引路风灯：沿方向铺设 440×140 星灯通道持续 4 秒（友军 +30% 移速 +15% 攻速，敌军 30% 减速 + 每秒灼光魔伤与打断冲锋）
      const aimDir = isValidVec2(targetPos)
        ? normalizeDir(targetPos.x - hero.pos.x, targetPos.y - hero.pos.y, hero.facing)
        : normalizeDir(0, 0, hero.facing);
      hero.facing = Math.atan2(aimDir.y, aimDir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'E', cdTicks);

      const startPos = { x: hero.pos.x, y: hero.pos.y };
      const endPos = clampToMap(
        {
          x: startPos.x + aimDir.x * LANTERNKEEPER_E_RANGE,
          y: startPos.y + aimDir.y * LANTERNKEEPER_E_RANGE,
        },
        ctx.world.mapWidth,
        ctx.world.mapHeight,
        16,
      );
      const totalDamage =
        (skill.baseValues[idx] ?? 75) + (skill.apRatio ?? 0.45) * safeAp;
      const path: LanternPathInstance = {
        start: startPos,
        end: endPos,
        expiresTick: nowTick + LANTERNKEEPER_E_DURATION_TICKS,
        nextAuraTick: nowTick + LANTERNKEEPER_E_AURA_INTERVAL_TICKS,
        nextPulseTick: nowTick + LANTERNKEEPER_E_PULSE_INTERVAL_TICKS,
        pulsesRemaining: LANTERNKEEPER_E_TOTAL_PULSES - 1,
        damagePerPulse: totalDamage / LANTERNKEEPER_E_TOTAL_PULSES,
        magicPen,
      };
      // Apply immediate aura & pulse 0 on cast
      applyLanternPathAura(ctx, hero, path, state);
      pulseLanternPathDamage(ctx, hero, path);
      state.paths.push(path);

      for (const distAlong of [80, 220, 360]) {
        const zonePos = clampToMap(
          {
            x: startPos.x + aimDir.x * distAlong,
            y: startPos.y + aimDir.y * distAlong,
          },
          ctx.world.mapWidth,
          ctx.world.mapHeight,
          16,
        );
        ctx.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: zonePos,
          radius: LANTERNKEEPER_E_HALF_WIDTH + 4,
          remainingTicks: LANTERNKEEPER_E_DURATION_TICKS,
          totalTicks: LANTERNKEEPER_E_DURATION_TICKS,
          color: LANTERNKEEPER_SIGNATURE_COLOR,
          isDangerToPlayer: false,
          label: '引路风灯',
        });
      }
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'E',
        pos: startPos,
        targetPos: endPos,
      });
      return true;
    }

    case 'R': {
      // 不灭长明：全图所有存活友方英雄立即驱散控制并获 2.0/2.4 秒无敌，结束时按基础值 + 35% 抵挡伤害回血；
      // 12 级（2 阶）同步为 420 码内我方防御塔施加高额护盾与 3 秒 25% 减伤。
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'R', cdTicks);

      const invulnTicks =
        LANTERNKEEPER_R_DURATION_TICKS[idx] ?? LANTERNKEEPER_R_DURATION_TICKS[0]!;
      const baseHeal = (skill.baseValues[idx] ?? 120) + (skill.apRatio ?? 0.55) * safeAp;

      let totalCleansed = 0;
      const allyHeroIds = ctx.world.units
        .filter((u) => u.alive && u.team === hero.team && u.kind === 'hero')
        .map((u) => u.id)
        .sort((a, b) => a - b);

      for (const allyId of allyHeroIds) {
        const ally = ctx.getUnit(allyId);
        if (!ally || !isUnitLiving(ally)) {
          continue;
        }
        // Cleanse all negative statuses from opposing sources
        const beforeLen = ally.statuses.length;
        ally.statuses = ally.statuses.filter((st) => {
          if (!CLEANSEABLE_KINDS.has(st.kind)) return true;
          const src = ctx.getUnit(st.sourceId);
          return Boolean(src && src.team === hero.team);
        });
        totalCleansed += beforeLen - ally.statuses.length;

        const prevLen = ally.statuses.length;
        ctx.applyStatus(ally.id, {
          kind: 'invulnerable',
          sourceId: hero.id,
          remainingTicks: invulnTicks + 1,
          magnitude: 1,
        });
        let invulnStatusId: string | null = null;
        for (let si = ally.statuses.length - 1; si >= prevLen; si -= 1) {
          const added = ally.statuses[si];
          if (added && added.kind === 'invulnerable' && added.sourceId === hero.id) {
            invulnStatusId = added.id;
            break;
          }
        }
        state.eternalBuffs.push({
          targetId: ally.id,
          expiresTick: nowTick + invulnTicks,
          totalDurationTicks: invulnTicks,
          baseHeal,
          blockedDamage: 0,
          blockedHitCount: 0,
          minEffectiveHp: Math.max(0, ally.hp) + Math.max(0, Number.isFinite(ally.shield) ? ally.shield : 0),
          lethalSaved: false,
          lastDeflectZoneTick: nowTick - LANTERNKEEPER_R_DEFLECT_THROTTLE_TICKS,
          invulnStatusId,
        });
        ctx.spawnZone({
          team: ally.team,
          sourceId: hero.id,
          pos: { x: ally.pos.x, y: ally.pos.y },
          radius: ally.radius + 32,
          remainingTicks: LANTERNKEEPER_R_ALLY_HALO_VFX_TICKS,
          totalTicks: LANTERNKEEPER_R_ALLY_HALO_VFX_TICKS,
          color: LANTERNKEEPER_SIGNATURE_COLOR,
          isDangerToPlayer: false,
          label: '长明庇护',
        });
        triggerAfterglowOnAid(ctx, hero, ally, state);
      }
      state.lastRCleanseCount = totalCleansed;
      state.lastRSummaryExpiresTick = -1;

      // Lv12 (Rank 2): nearby allied towers within 420px get high shield + 3s 25% DR
      if (rank >= 2) {
        const towerShield =
          LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE +
          LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO * safeAp;
        const nearbyTowers = ctx
          .getUnitsInRadius(hero.pos, LANTERNKEEPER_R_TOWER_RADIUS + 48, hero.team)
          .filter(
            (u) =>
              isUnitLiving(u) &&
              u.kind === 'tower' &&
              Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
                LANTERNKEEPER_R_TOWER_RADIUS + u.radius,
          )
          .sort((a, b) => a.id - b.id);
        for (const tower of nearbyTowers) {
          upsertMapTrackedStatus(
            ctx,
            tower,
            state.rTowerShieldByTarget,
            'shield',
            hero.id,
            LANTERNKEEPER_R_LV12_TOWER_SHIELD_TICKS,
            towerShield,
          );
          upsertMapTrackedStatus(
            ctx,
            tower,
            state.rTowerDrByTarget,
            'damage_reduction',
            hero.id,
            LANTERNKEEPER_R_LV12_TOWER_DR_TICKS,
            LANTERNKEEPER_R_LV12_TOWER_DR,
          );
        }
      }

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: { x: hero.pos.x, y: hero.pos.y },
        radius: LANTERNKEEPER_R_TOWER_RADIUS,
        remainingTicks: LANTERNKEEPER_R_VFX_TICKS,
        totalTicks: LANTERNKEEPER_R_VFX_TICKS,
        color: LANTERNKEEPER_ACCENT_COLOR,
        isDangerToPlayer: false,
        label: '不灭长明',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: nowTick,
        heroId: hero.id,
        slot: 'R',
        pos: { x: hero.pos.x, y: hero.pos.y },
      });
      return true;
    }
  }
}
