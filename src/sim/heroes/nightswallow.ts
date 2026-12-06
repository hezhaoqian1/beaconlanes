import {
  getHeroDefinition,
  getHeroSkillRankAtLevel,
} from '../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageType,
  type EntityId,
  type SimContext,
  type SkillSlot,
  type StatusEffectKind,
  type UnitState,
  type Vec2,
} from '../contracts';
import { computeEffectiveCooldown } from '../items/stats';
import { shouldSkipDormantNeutralBeast } from './beastGuard';
import { sanitizeHeroLevel } from './leveling';

// ── 掠影暗羽·夜燕主题色 ──────────────────────────────────────────────
export const NIGHTSWALLOW_SIGNATURE_COLOR = 0x38bdf8;
export const NIGHTSWALLOW_ACCENT_COLOR = 0xa5f3fc;

// ── 被动「衔羽破绽」常量 ────────────────────────────────────────────
export const NIGHTSWALLOW_OUT_OF_COMBAT_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks
export const NIGHTSWALLOW_MARK_DURATION_TICKS = Math.round(4.5 * SIM_TICK_RATE); // 4.5s = 270 ticks
export const NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO = 0.3;
export const NIGHTSWALLOW_PASSIVE_BASE_DAMAGE = 30;
export const NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE = 8;
export const NIGHTSWALLOW_PASSIVE_AD_RATIO = 0.24;
export const NIGHTSWALLOW_PASSIVE_AP_RATIO = 0.35;
export const NIGHTSWALLOW_MARK_KILL_MANA_RESTORE = 35;

// ── Q「双燕穿云」常量 ───────────────────────────────────────────────
export const NIGHTSWALLOW_Q_RANGE = 360;
export const NIGHTSWALLOW_Q_CONVERGE_RADIUS = 72;
/** 左右两柄弧线飞刃外展包络半宽（对应 heroes.ts 走廊全宽 width=92 的半宽） */
export const NIGHTSWALLOW_Q_CORRIDOR_HALF_WIDTH = 46;
export const NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO = 0.65; // 双刃交汇核心目标额外 +65%（总计 1.65x）
/** 交汇区第 2 名起副目标相对单刃基础伤的保底倍率（1.0× 单刃保底，杜绝交汇副目标低于单刃走廊伤害，同时严守单体爆发定位） */
export const NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT = 1;
export const NIGHTSWALLOW_Q_SLOW_MAGNITUDE = 0.35;
export const NIGHTSWALLOW_Q_SLOW_TICKS = 2 * SIM_TICK_RATE; // 2.0s = 120 ticks
export const NIGHTSWALLOW_Q_VFX_TICKS = 18;

// ── W「掠影步」（键位 F）常量 ───────────────────────────────────────
export const NIGHTSWALLOW_W_RANGE = 320;
export const NIGHTSWALLOW_W_STRIKE_RADIUS = 90;
export const NIGHTSWALLOW_W_BUFF_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 2.5s = 150 ticks
export const NIGHTSWALLOW_W_HASTE_MAGNITUDE = 0.25;
export const NIGHTSWALLOW_W_AS_MAGNITUDE = 0.22;
export const NIGHTSWALLOW_W_BACKSTAB_DOT_THRESHOLD = -0.15;
export const NIGHTSWALLOW_W_VFX_TICKS = 18;

// ── E「暗羽幕」常量 ─────────────────────────────────────────────────
export const NIGHTSWALLOW_E_RADIUS = 180;
export const NIGHTSWALLOW_E_DURATION_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 1.5s = 90 ticks
export const NIGHTSWALLOW_E_DR_MAGNITUDE = 0.55;
export const NIGHTSWALLOW_E_HASTE_MAGNITUDE = 0.3;
export const NIGHTSWALLOW_E_SILENCE_TICKS: readonly number[] = Object.freeze([
  Math.round(1.6 * SIM_TICK_RATE), // 1阶：1.6s = 96 ticks（略长于 1.5s 羽幕，给足打断分裂精英/自爆兵的清晰反制窗）
  Math.round(2.2 * SIM_TICK_RATE), // 2阶：2.2s = 132 ticks
]);
export const NIGHTSWALLOW_E_VFX_TICKS = 24;

// ── R「孤燕绝影」常量 ───────────────────────────────────────────────
export const NIGHTSWALLOW_R_RANGE = 380;
/** R 手动鼠标准星锁敌拾取半径（像素）：必须把准星移到目标附近才锁定，严禁全 380 码自动瞄准。 */
export const NIGHTSWALLOW_R_AIM_PICK_RADIUS = 80;
export const NIGHTSWALLOW_R_SPLASH_RADIUS = 140;
export const NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS: readonly number[] = Object.freeze([
  0.18, // 1阶 (Lv6)
  0.24, // 2阶 (Lv12)
]);
/** 粗调首领/夜幕巨兽斩杀额外伤害上限（防单发融化，等兵线/无头模拟器阶段再细调） */
export const NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS: readonly number[] = Object.freeze([420, 620]);
export const NIGHTSWALLOW_R_ESCAPE_HASTE_MAGNITUDE = 0.4;
export const NIGHTSWALLOW_R_ESCAPE_HASTE_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 2.5s = 150 ticks
export const NIGHTSWALLOW_R_LV12_STUN_TICKS = Math.round(0.8 * SIM_TICK_RATE); // 0.8s = 48 ticks
export const NIGHTSWALLOW_R_VFX_TICKS = 26;

const MAX_DAMAGE_REDUCTION_CAP = 0.8;
const SHIELD_MINION_FRONT_REDUCTION = 0.45;
const SHIELD_MINION_FRONT_COS_THRESHOLD = 0.342;
const BEAST_BUFF_DAMAGE_MULT = 1.18;
/** 与核心层 `DOCTRINE_PARAMS`（doctrine.ts）对齐，仅用于 12 级 R 溢出溅射的前置减免估算 */
const GROVE_HUNTER_BEAST_DAMAGE_MULT = 1.35;
const GROVE_HUNTER_BOSS_DAMAGE_MULT = 1.15;
const ULT_AFTERSHOCK_SHIELD_DAMAGE_MULT = 1.3;

function getBeastBuffDamageMult(hero: Pick<UnitState, 'statuses'>): number {
  return hero.statuses.some((s) => s.kind === 'beast_buff' && s.remainingTicks > 0)
    ? BEAST_BUFF_DAMAGE_MULT
    : 1;
}

function getGroveHunterDamageMult(
  ctx: Pick<SimContext, 'world'>,
  hero: Pick<UnitState, 'team'>,
  target: Pick<UnitState, 'kind'>,
): number {
  if (hero.team !== 'ally' || !ctx.world.doctrines?.active.includes('grove_hunter')) {
    return 1;
  }
  if (target.kind === 'beast') {
    return GROVE_HUNTER_BEAST_DAMAGE_MULT;
  }
  if (target.kind === 'boss') {
    return GROVE_HUNTER_BOSS_DAMAGE_MULT;
  }
  return 1;
}

function getUltAftershockShieldCostDivisor(
  ctx: Pick<SimContext, 'world'>,
  hero: Pick<UnitState, 'team'>,
  target: Pick<UnitState, 'team'>,
): number {
  if (
    hero.team === 'ally' &&
    target.team !== 'ally' &&
    ctx.world.doctrines?.active.includes('ult_aftershock')
  ) {
    return ULT_AFTERSHOCK_SHIELD_DAMAGE_MULT;
  }
  return 1;
}

export interface NightswallowPlayBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface NightswallowRExecutePreview {
  /** 当前是否可成功施放 R（存活、已解锁、在 380 码射程内、未被定身阻断于近战距离外、且未处于眩晕/沉默硬控态） */
  readonly canCast: boolean;
  /** 是否处于定身态且目标超出近战攻击距离（此时按 R 会被拦截，防误报可斩杀） */
  readonly blockedByRoot: boolean;
  /** 是否处于眩晕/沉默硬控态 */
  readonly blockedByControl: boolean;
  /** 目标是否处于无敌态（此时 R 三段与斩杀均被完全免疫，避免误标斩杀线为 0） */
  readonly targetInvulnerable: boolean;
  /** 目标是否处于 R 380 码锁定射程内 */
  readonly inRange: boolean;
  /** R 三段（含就绪被动与斩杀线）对该目标估算可造成的减免后总伤害 */
  readonly totalExpectedDamage: number;
  /** 当前立即按 R 是否可成功施放并一击必杀（`canCast && effectiveHp <= totalExpectedDamage`） */
  readonly canExecute: boolean;
  /** 仅针对该目标当前最大生命与抗性，单凭 R 即可必杀的血量阈值（供 HUD 血条斩杀线刻度展示，未进射程也显示方便预判走位） */
  readonly executeHpThreshold: number;
  /** 12 级（2 阶）大招完成斩杀时，击杀那一段精确溢出的真实溅射伤害估算（与实算四段逐次击杀 1:1 对齐；非 12 级或未必杀时为 0） */
  readonly expectedOverkillDamage: number;
  /** 施放 R 后的明确瞬步落点（位于目标身后，已按可通行边界裁剪） */
  readonly blinkDest: Vec2;
}

export interface NightswallowEPreview {
  /** E 是否已在当前等级解锁（Lv.2 解锁） */
  readonly unlocked: boolean;
  /** 是否处于眩晕/沉默硬控态 */
  readonly blockedByControl: boolean;
  /** 当前是否可施放 E「暗羽幕」（已解锁且未处于眩晕/沉默硬控态） */
  readonly canCast: boolean;
  /** 当前阶位税前魔法伤害（未解锁为 0） */
  readonly expectedDamage: number;
  /** 180 码内实际将被沉默并受伤的敌军 ID（严格排除无敌与兽巢外休眠巨兽，与实算 1:1 对齐） */
  readonly affectedTargetIds: readonly EntityId[];
  /** 180 码内高价值打断目标 ID（自爆兵 / 治疗祭司 / 分裂精英） */
  readonly priorityInterruptTargetIds: readonly EntityId[];
  /** 当前阶位沉默时长（秒；未解锁为 0） */
  readonly silenceDurationSeconds: number;
}

export interface NightswallowWBlinkPreview {
  /** 当前是否允许施放 F「掠影步」（存活、非定身、非硬控且已解锁） */
  readonly canCast: boolean;
  /** 是否因定身禁止瞬步 */
  readonly blockedByRoot: boolean;
  /** 是否处于眩晕/沉默硬控态 */
  readonly blockedByControl: boolean;
  /** 施放 F 后的明确瞬步落点（严格跟随玩家鼠标落点并按 320 码与可通行边界裁剪，绝不磁吸劫持） */
  readonly blinkDest: Vec2;
  /** 落地 90 码内将触发背刺或印记爆发的目标 EntityId（无触发时为 null） */
  readonly strikeTargetId: EntityId | null;
  /** 与 strikeTargetId 保持一致的兼容字段 */
  readonly snappedTargetId: EntityId | null;
  /** 触发爆发原因：背刺 / 印记 / 无 */
  readonly burstReason: 'backstab' | 'mark' | 'none';
  /** 落地后是否触发背刺或印记固定魔法爆发（含被动「衔羽破绽」） */
  readonly triggersBurst: boolean;
  /** 触发爆发时估算造成的减免后总伤害 */
  readonly totalExpectedDamage: number;
  /** 本次 F 爆发是否足以直接击杀目标从而立即刷新 F 冷却 */
  readonly canKillForReset: boolean;
}

export interface NightswallowRuntimeState {
  /** 脱战 4 秒或位移后就绪的「衔羽破绽」强化标记 */
  featherReady: boolean;
  /** 最近一次参与战斗（造成或承受伤害）的 tick */
  lastCombatTick: number;
  /** 最近一次已知的模拟器 tick（用于未显式传 currentTick 的 HUD 快照回退） */
  lastKnownTick: number;
  /** 当前带有夜燕「衔羽」印记的目标 -> 过期 tick */
  markedTargets: Map<EntityId, number>;
  /** W 落地疾行/攻速增益剩余 tick 及施放帧（防同帧倒扣） */
  wBuffRemainingTicks: number;
  wBuffCreatedTick: number;
  wHasteStatusId: string | null;
  wAsStatusId: string | null;
  /** E 暗羽幕持续剩余 tick 及施放帧 */
  eVeilRemainingTicks: number;
  eVeilCreatedTick: number;
  eDrStatusId: string | null;
  eHasteStatusId: string | null;
  /** R 击杀脱身疾行剩余 tick 及施放帧 */
  rEscapeRemainingTicks: number;
  rEscapeCreatedTick: number;
  rEscapeHasteStatusId: string | null;
  /** 最近一次 Q 双刃交汇命中敌人数 */
  lastQDoubleHits: number;
  /** 最近一次 E 沉默敌人数 */
  lastESilenceCount: number;
  /** 累计触发「衔羽」击杀重置 W 次数 */
  wResetCount: number;
  /** 阵亡态追踪，用于复活时干净重置 */
  wasDead: boolean;
}

export interface NightswallowHudSnapshot {
  featherReady: boolean;
  outOfCombatProgressRatio: number;
  activeMarkedCount: number;
  wBuffRemainingSeconds: number;
  eVeilRemainingSeconds: number;
  rEscapeRemainingSeconds: number;
  lastQDoubleHits: number;
  lastESilenceCount: number;
  wResetCount: number;
}

export function createNightswallowRuntimeState(): NightswallowRuntimeState {
  return {
    featherReady: true,
    lastCombatTick: -NIGHTSWALLOW_OUT_OF_COMBAT_TICKS,
    lastKnownTick: 0,
    markedTargets: new Map(),
    wBuffRemainingTicks: 0,
    wBuffCreatedTick: -1,
    wHasteStatusId: null,
    wAsStatusId: null,
    eVeilRemainingTicks: 0,
    eVeilCreatedTick: -1,
    eDrStatusId: null,
    eHasteStatusId: null,
    rEscapeRemainingTicks: 0,
    rEscapeCreatedTick: -1,
    rEscapeHasteStatusId: null,
    lastQDoubleHits: 0,
    lastESilenceCount: 0,
    wResetCount: 0,
    wasDead: false,
  };
}

export function snapshotNightswallowRuntime(
  state?: NightswallowRuntimeState,
  currentTick?: number,
): NightswallowHudSnapshot {
  if (!state) {
    return {
      featherReady: true,
      outOfCombatProgressRatio: 1,
      activeMarkedCount: 0,
      wBuffRemainingSeconds: 0,
      eVeilRemainingSeconds: 0,
      rEscapeRemainingSeconds: 0,
      lastQDoubleHits: 0,
      lastESilenceCount: 0,
      wResetCount: 0,
    };
  }
  const refTick =
    typeof currentTick === 'number' && Number.isFinite(currentTick)
      ? currentTick
      : state.lastKnownTick;
  const ticksSinceCombat = Math.max(0, refTick - state.lastCombatTick);
  const progress = state.featherReady
    ? 1
    : Math.min(1, ticksSinceCombat / NIGHTSWALLOW_OUT_OF_COMBAT_TICKS);
  let activeMarkedCount = 0;
  for (const expTick of state.markedTargets.values()) {
    if (expTick > refTick) {
      activeMarkedCount += 1;
    }
  }
  return {
    featherReady: state.featherReady,
    outOfCombatProgressRatio: Number(progress.toFixed(2)),
    activeMarkedCount,
    wBuffRemainingSeconds: Number((state.wBuffRemainingTicks / SIM_TICK_RATE).toFixed(2)),
    eVeilRemainingSeconds: Number((state.eVeilRemainingTicks / SIM_TICK_RATE).toFixed(2)),
    rEscapeRemainingSeconds: Number((state.rEscapeRemainingTicks / SIM_TICK_RATE).toFixed(2)),
    lastQDoubleHits: state.lastQDoubleHits,
    lastESilenceCount: state.lastESilenceCount,
    wResetCount: state.wResetCount,
  };
}

function getAuthoritativeSkillRank(hero: Pick<UnitState, 'level'>, slot: SkillSlot): number {
  return getHeroSkillRankAtLevel(slot, sanitizeHeroLevel(hero.level));
}

function isSkillReady(hero: UnitState, slot: SkillSlot): boolean {
  const cd = hero.skillCooldownTicks?.[slot] ?? 0;
  return cd <= 0;
}

function setSkillCooldown(hero: UnitState, slot: SkillSlot, ticks: number): void {
  if (!hero.skillCooldownTicks) {
    hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
  }
  hero.skillCooldownTicks[slot] = Math.max(0, Math.round(ticks));
}

function isUnitLiving(unit: UnitState): boolean {
  return unit.alive && Number.isFinite(unit.hp) && unit.hp > 0;
}

function hasControlLock(hero: Pick<UnitState, 'statuses'>): boolean {
  return hero.statuses.some(
    (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
  );
}

function hasRootStatus(hero: UnitState): boolean {
  return hero.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);
}

function hasInvulnerableStatus(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0);
}

function isValidVec2(v?: Vec2): v is Vec2 {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function safeNonNegative(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0;
}

function normalizeDir(dx: number, dy: number, fallbackFacing: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (Number.isFinite(len) && len > 1e-5) {
    return { x: dx / len, y: dy / len };
  }
  const safeFacing = Number.isFinite(fallbackFacing) ? fallbackFacing : -Math.PI / 2;
  return { x: Math.cos(safeFacing), y: Math.sin(safeFacing) };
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

/**
 * 原地刷新或新建同源增益状态，避免 W 重置连放或 E/R 连招叠出多份同技能 buff。
 */
function upsertTrackedStatus(
  ctx: SimContext,
  unit: UnitState,
  trackedId: string | null,
  kind: StatusEffectKind,
  sourceId: EntityId,
  durationTicks: number,
  magnitude: number,
): string | null {
  if (trackedId !== null) {
    const existing = unit.statuses.find((s) => s.id === trackedId && s.kind === kind);
    if (existing && existing.remainingTicks > 0) {
      existing.remainingTicks = Math.max(existing.remainingTicks, durationTicks);
      existing.magnitude = magnitude;
      return existing.id;
    }
  }
  const prevLen = unit.statuses.length;
  ctx.applyStatus(unit.id, {
    kind,
    sourceId,
    remainingTicks: durationTicks,
    magnitude,
  });
  for (let i = unit.statuses.length - 1; i >= prevLen; i -= 1) {
    const added = unit.statuses[i];
    if (added && added.kind === kind && added.sourceId === sourceId) {
      return added.id;
    }
  }
  const fallback = unit.statuses.find(
    (s) => s.kind === kind && s.sourceId === sourceId && s.remainingTicks >= durationTicks,
  );
  return fallback?.id ?? null;
}

function isHittingShieldFront(originPos: Vec2, defender: UnitState): boolean {
  if (defender.minionArchetype !== 'shield') {
    return false;
  }
  const dx = originPos.x - defender.pos.x;
  const dy = originPos.y - defender.pos.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-5) {
    return false;
  }
  const dot = (dx / len) * Math.cos(defender.facing) + (dy / len) * Math.sin(defender.facing);
  return dot >= SHIELD_MINION_FRONT_COS_THRESHOLD;
}

/**
 * 与 SimWorld/combat.ts 一致的纯前置伤害减免估算（在目标 statuses 尚未因死亡清空前调用，含玄冥盾卫正面 45% 减伤），
 * 用于精确计算 12 级 R「孤燕绝影」击杀溢出溅射伤害与玩家可预判的 R 斩杀线。
 */
function estimateMitigatedDamage(
  amount: number,
  damageType: DamageType,
  defender: UnitState,
  armorPen = 0,
  magicPen = 0,
  originPos?: Vec2,
): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0;
  }
  if (defender.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
    return 0;
  }
  if (damageType === 'true') {
    return amount;
  }
  const shredKind: StatusEffectKind = damageType === 'physical' ? 'armor_shred' : 'mr_shred';
  let totalShred = 0;
  let totalDr = 0;
  for (let i = 0; i < defender.statuses.length; i += 1) {
    const st = defender.statuses[i]!;
    if (st.remainingTicks <= 0 || !Number.isFinite(st.magnitude) || st.magnitude <= 0) {
      continue;
    }
    if (st.kind === shredKind) {
      totalShred += st.magnitude;
    } else if (st.kind === 'damage_reduction') {
      totalDr += st.magnitude;
    }
  }
  const rawPen = damageType === 'physical' ? armorPen : magicPen;
  const flatPen = Number.isFinite(rawPen) ? Math.max(0, rawPen) : 0;
  const rawBaseDef = damageType === 'physical' ? defender.armor : defender.magicResist;
  const baseDef = Number.isFinite(rawBaseDef) ? rawBaseDef : 0;
  const effDef = Math.max(0, baseDef - totalShred - flatPen);
  const clampedDr = Math.min(MAX_DAMAGE_REDUCTION_CAP, totalDr);
  let mitigated = amount * (100 / (100 + effDef)) * (1 - clampedDr);
  if (originPos && isHittingShieldFront(originPos, defender)) {
    mitigated *= 1 - SHIELD_MINION_FRONT_REDUCTION;
  }
  return Math.max(0, mitigated);
}

/**
 * 裁剪落点至可通行边界（同时支持三路全图与 M0 单路栈道边界，使 HUD 落点预览与 SimWorld 实算 1:1 对齐）。
 */
function clampBlinkDest(
  rawDest: Vec2,
  heroRadius: number,
  mapWidth: number,
  mapHeight: number,
  playBounds?: NightswallowPlayBounds,
): Vec2 {
  const pad = Math.max(12, heroRadius);
  const minX = playBounds ? playBounds.minX : pad;
  const maxX = playBounds ? playBounds.maxX : Math.max(pad, mapWidth - pad);
  const minY = playBounds ? playBounds.minY : pad;
  const maxY = playBounds ? playBounds.maxY : Math.max(pad, mapHeight - pad);
  return {
    x: clamp(rawDest.x, minX, Math.max(minX, maxX)),
    y: clamp(rawDest.y, minY, Math.max(minY, maxY)),
  };
}

/**
 * 夜燕 R「孤燕绝影」手动准星锁敌解析（模拟器实算与 UI 预览唯一事实源）：
 * - 若显式传入 `targetId`（如点选单位或随从 AI 指令），锁定该射程内存活敌军；
 * - 若传入玩家鼠标落点 `targetPos`，仅锁定同时位于英雄 380 码射程内且落入鼠标准星 `NIGHTSWALLOW_R_AIM_PICK_RADIUS` (80px) 内的最近敌军；
 * - 鼠标指向空地或未给目标时返回 `undefined`，绝不跨屏自动瞄准。
 */
export function resolveNightswallowRTarget(
  hero: Pick<UnitState, 'pos' | 'team'>,
  units: readonly UnitState[],
  targetPos?: Vec2,
  targetId?: EntityId,
): UnitState | undefined {
  if (targetId !== undefined) {
    const direct = units.find(
      (u) =>
        u.id === targetId &&
        isUnitLiving(u) &&
        u.team !== hero.team &&
        Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
          NIGHTSWALLOW_R_RANGE + u.radius,
    );
    if (direct) {
      return direct;
    }
  }

  if (!isValidVec2(targetPos)) {
    return undefined;
  }

  const candidates = units.filter(
    (u) =>
      isUnitLiving(u) &&
      u.team !== hero.team &&
      Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
        NIGHTSWALLOW_R_RANGE + u.radius &&
      Math.hypot(u.pos.x - targetPos.x, u.pos.y - targetPos.y) <=
        NIGHTSWALLOW_R_AIM_PICK_RADIUS + u.radius,
  );
  if (candidates.length === 0) {
    return undefined;
  }

  candidates.sort((a, b) => {
    const da = Math.hypot(a.pos.x - targetPos.x, a.pos.y - targetPos.y);
    const db = Math.hypot(b.pos.x - targetPos.x, b.pos.y - targetPos.y);
    if (Math.abs(da - db) > 1e-4) return da - db;
    return a.id - b.id;
  });
  return candidates[0];
}

/**
 * 计算夜燕大招「孤燕绝影」对目标的明确瞬步落点与可预判斩杀线（供 HUD 血条斩杀刻度与实战预判展示）。
 */
export function computeNightswallowRExecuteThreshold(
  hero: UnitState,
  target: UnitState,
  armorPen = 0,
  magicPen = 0,
  featherReady = true,
  playBounds?: NightswallowPlayBounds,
): NightswallowRExecutePreview {
  const def = getHeroDefinition('nightswallow');
  const skill = def.skills.R;
  const rank = getAuthoritativeSkillRank(hero, 'R');
  const isRooted = hasRootStatus(hero);
  const isControlLocked = hasControlLock(hero);
  const targetInvulnerable = hasInvulnerableStatus(target);
  const distToTarget = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
  const inRange = distToTarget <= NIGHTSWALLOW_R_RANGE + target.radius;
  const blockedByRoot = isRooted && distToTarget > hero.attackRange + target.radius;
  const canCast = isUnitLiving(hero) && rank > 0 && inRange && !blockedByRoot && !isControlLocked;

  const offset = target.radius + hero.radius + 8;
  const rawBlinkDest: Vec2 = isRooted
    ? { x: hero.pos.x, y: hero.pos.y }
    : {
        x: target.pos.x - Math.cos(target.facing) * offset,
        y: target.pos.y - Math.sin(target.facing) * offset,
      };
  const blinkDest: Vec2 = playBounds
    ? clampBlinkDest(rawBlinkDest, hero.radius, 1200, 1800, playBounds)
    : rawBlinkDest;

  if (rank <= 0) {
    return {
      canCast: false,
      blockedByRoot,
      blockedByControl: isControlLocked,
      targetInvulnerable,
      inRange,
      totalExpectedDamage: 0,
      canExecute: false,
      executeHpThreshold: 0,
      expectedOverkillDamage: 0,
      blinkDest,
    };
  }
  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const totalBase = (skill.baseValues[idx] ?? 215) + (skill.adRatio ?? 1.0) * safeNonNegative(hero.attackDamage);
  const strike1Amt = totalBase * 0.3;
  const strike2Amt = totalBase * 0.3;
  const strike3BaseAmt = totalBase * 0.4;
  const executeRatio =
    NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[idx] ?? NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[0]!;
  const bossCap =
    NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[idx] ?? NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[0]!;

  // 模拟三段与被动的真实顺序估算当前血量下能否斩杀（同步计入 M2.2 星林夜佑 +18% 增伤）
  const beastMult = getBeastBuffDamageMult(hero);
  const effectiveOrigin = blinkDest;
  const passiveExpected =
    featherReady || !isRooted
      ? estimateMitigatedDamage(
          computeFeatherPassiveDamage(hero) * beastMult,
          'magic',
          target,
          0,
          Math.max(0, magicPen) + Math.max(0, target.magicResist * NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO),
          effectiveOrigin,
        )
      : 0;
  const s1Expected = estimateMitigatedDamage(strike1Amt * beastMult, 'physical', target, armorPen, 0, effectiveOrigin);
  const s2Expected = estimateMitigatedDamage(strike2Amt * beastMult, 'physical', target, armorPen, 0, effectiveOrigin);
  const physFactor = estimateMitigatedDamage(1, 'physical', target, armorPen, 0, effectiveOrigin) * beastMult;

  const shield = Math.max(0, Number.isFinite(target.shield) ? target.shield : 0);
  const hpLossBeforeS3 = Math.max(0, passiveExpected + s1Expected + s2Expected - shield);
  const hpBeforeS3 = Math.max(0, target.hp - hpLossBeforeS3);
  const missingBeforeS3 = Math.max(0, target.maxHp - hpBeforeS3);
  let execBonus = missingBeforeS3 * executeRatio;
  if (target.kind === 'boss' || target.kind === 'beast') {
    execBonus = Math.min(execBonus, bossCap);
  }
  const s3Expected = (strike3BaseAmt + execBonus) * physFactor;
  const totalExpectedDamage = passiveExpected + s1Expected + s2Expected + s3Expected;
  const currentEffectiveHp = Math.max(0, target.hp) + shield;
  // 只有当前确实可施放（未因定身超距或硬控被拦且在 380 码内）才点亮可斩杀锁环，避免假阳性吞技能
  const canExecute = canCast && currentEffectiveHp > 0 && totalExpectedDamage >= currentEffectiveHp;

  // 12 级（2 阶）击杀溢出溅射精准逐段结算：提前在被动 / 1段 / 2段击杀时，后续段数不会触发，溢出值与实算 1:1 对齐
  let expectedOverkillDamage = 0;
  if (rank >= 2 && canExecute) {
    if (passiveExpected >= currentEffectiveHp) {
      expectedOverkillDamage = Math.max(0, passiveExpected - currentEffectiveHp);
    } else if (passiveExpected + s1Expected >= currentEffectiveHp) {
      expectedOverkillDamage = Math.max(0, passiveExpected + s1Expected - currentEffectiveHp);
    } else if (passiveExpected + s1Expected + s2Expected >= currentEffectiveHp) {
      expectedOverkillDamage = Math.max(
        0,
        passiveExpected + s1Expected + s2Expected - currentEffectiveHp,
      );
    } else {
      expectedOverkillDamage = Math.max(0, totalExpectedDamage - currentEffectiveHp);
    }
  }

  // 精确闭式解出含盾/含首领上限的斩杀血量阈值，确保与上方 canExecute 对任意 shield >= 0 严格等价
  const preS3Dmg = passiveExpected + s1Expected + s2Expected;
  const s3BaseMit = strike3BaseAmt * physFactor;
  const rf = executeRatio * physFactor;
  const uncappedThreshold =
    preS3Dmg >= shield
      ? preS3Dmg - shield + (s3BaseMit + target.maxHp * rf) / (1 + rf)
      : (preS3Dmg - shield + s3BaseMit + target.maxHp * rf) / (1 + rf);
  const cappedThreshold =
    target.kind === 'boss' || target.kind === 'beast'
      ? Math.min(uncappedThreshold, preS3Dmg + s3BaseMit + bossCap * physFactor - shield)
      : uncappedThreshold;
  const executeHpThreshold = targetInvulnerable ? 0 : clamp(cappedThreshold, 0, target.maxHp);

  return {
    canCast,
    blockedByRoot,
    blockedByControl: isControlLocked,
    targetInvulnerable,
    inRange,
    totalExpectedDamage,
    canExecute,
    executeHpThreshold,
    expectedOverkillDamage,
    blinkDest,
  };
}

/**
 * 计算 12 级夜燕 R「孤燕绝影」击杀目标后，140 码内实际将承受溢出真实伤害溅射的邻近敌军 ID 列表（与实算 1:1 对齐）。
 */
export function computeNightswallowRSplashTargets(
  hero: Pick<UnitState, 'team' | 'pos'> & Partial<Pick<UnitState, 'isPlayer'>>,
  target: Pick<UnitState, 'id' | 'pos'>,
  units: readonly UnitState[],
): readonly EntityId[] {
  const caster = { isPlayer: hero.isPlayer ?? true, pos: hero.pos };
  const ids: EntityId[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (
      !isUnitLiving(u) ||
      u.team === hero.team ||
      u.id === target.id ||
      hasInvulnerableStatus(u) ||
      shouldSkipDormantNeutralBeast(caster, u, { isPassiveAura: true })
    ) {
      continue;
    }
    const d = Math.hypot(u.pos.x - target.pos.x, u.pos.y - target.pos.y);
    if (d <= NIGHTSWALLOW_R_SPLASH_RADIUS + u.radius) {
      ids.push(u.id);
    }
  }
  ids.sort((a, b) => a - b);
  return ids;
}

/**
 * 计算夜燕 E「暗羽幕」180 码内将被沉默与命中的敌军列表及高危打断目标（自爆兵 / 治疗祭司 / 分裂精英），与实算 1:1 对齐。
 */
export function computeNightswallowEPreview(
  hero: Pick<UnitState, 'pos' | 'team' | 'level' | 'statuses'> &
    Partial<Pick<UnitState, 'isPlayer' | 'abilityPower' | 'alive' | 'hp'>>,
  units: readonly UnitState[],
): NightswallowEPreview {
  const def = getHeroDefinition('nightswallow');
  const skill = def.skills.E;
  const rank = getAuthoritativeSkillRank(hero, 'E');
  const unlocked = rank > 0;
  const blockedByControl = hasControlLock(hero);
  const heroLiving =
    (hero.alive ?? true) && (hero.hp === undefined || (Number.isFinite(hero.hp) && hero.hp > 0));
  const canCast = heroLiving && unlocked && !blockedByControl;
  const idx = unlocked ? clamp(rank - 1, 0, skill.maxRank - 1) : 0;
  const safeAp = safeNonNegative(hero.abilityPower);
  const expectedDamage = unlocked
    ? (skill.baseValues[idx] ?? 60) + (skill.apRatio ?? 0.5) * safeAp
    : 0;
  const silenceTicks =
    unlocked ? (NIGHTSWALLOW_E_SILENCE_TICKS[idx] ?? NIGHTSWALLOW_E_SILENCE_TICKS[0]!) : 0;
  const caster = { isPlayer: hero.isPlayer ?? true, pos: hero.pos };

  const affectedTargetIds: EntityId[] = [];
  const priorityInterruptTargetIds: EntityId[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (
      !isUnitLiving(u) ||
      u.team === hero.team ||
      hasInvulnerableStatus(u) ||
      shouldSkipDormantNeutralBeast(caster, u, {
        isSelfCenteredAoe: true,
        originPos: hero.pos,
      })
    ) {
      continue;
    }
    const d = Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y);
    if (d <= NIGHTSWALLOW_E_RADIUS + u.radius) {
      affectedTargetIds.push(u.id);
      if (
        u.minionArchetype === 'bomber' ||
        u.minionArchetype === 'healer' ||
        u.eliteAffix === 'splitter'
      ) {
        priorityInterruptTargetIds.push(u.id);
      }
    }
  }
  affectedTargetIds.sort((a, b) => a - b);
  priorityInterruptTargetIds.sort((a, b) => a - b);
  return {
    unlocked,
    blockedByControl,
    canCast,
    expectedDamage,
    affectedTargetIds,
    priorityInterruptTargetIds,
    silenceDurationSeconds: Number((silenceTicks / SIM_TICK_RATE).toFixed(2)),
  };
}

/**
 * 计算夜燕 F「掠影步」落地后 90 码内可触发背刺或印记爆发的目标（与 castNightswallowSkill('W') 唯一共享判定）。
 */
function findWLandingBurstTarget(
  hero: Pick<UnitState, 'id' | 'team'>,
  blinkDest: Vec2,
  livingEnemies: readonly UnitState[],
  explicitTarget?: UnitState,
  state?: NightswallowRuntimeState,
  currentTick = 0,
): { target: UnitState; reason: 'backstab' | 'mark' } | null {
  const checkEligible = (u: UnitState): 'backstab' | 'mark' | null => {
    if (hasInvulnerableStatus(u)) {
      return null;
    }
    const d = Math.hypot(u.pos.x - blinkDest.x, u.pos.y - blinkDest.y);
    if (d > NIGHTSWALLOW_W_STRIKE_RADIUS + u.radius) {
      return null;
    }
    const isBehind = isHeroBehindTarget(blinkDest, u);
    const wasMarked = state
      ? isTargetMarkedByNightswallow(state, hero.id, u, currentTick)
      : u.statuses.some((s) => s.kind === 'mark' && s.sourceId === hero.id && s.remainingTicks > 0);
    if (isBehind) {
      return 'backstab';
    }
    if (wasMarked) {
      return 'mark';
    }
    return null;
  };

  if (explicitTarget && isUnitLiving(explicitTarget) && explicitTarget.team !== hero.team) {
    const reason = checkEligible(explicitTarget);
    if (reason) {
      return { target: explicitTarget, reason };
    }
  }

  let best: { target: UnitState; reason: 'backstab' | 'mark'; dist: number } | null = null;
  for (let i = 0; i < livingEnemies.length; i += 1) {
    const u = livingEnemies[i]!;
    if (!isUnitLiving(u) || u.team === hero.team) {
      continue;
    }
    const reason = checkEligible(u);
    if (!reason) {
      continue;
    }
    const d = Math.hypot(u.pos.x - blinkDest.x, u.pos.y - blinkDest.y);
    if (
      best === null ||
      d < best.dist - 1e-4 ||
      (Math.abs(d - best.dist) <= 1e-4 && u.id < best.target.id)
    ) {
      best = { target: u, reason, dist: d };
    }
  }
  return best ? { target: best.target, reason: best.reason } : null;
}

/**
 * 计算夜燕 F「掠影步」的明确手动瞬步落点与背刺/印记击杀重置预判（零自动磁吸，与实算 1:1 对齐）：
 * - 玩家仅传鼠标落点 `targetPos` 时，严格瞬步至 320 码与可通行边界裁剪后的精确鼠标点，绝不擅自磁吸劫持至附近敌人；
 * - 仅在显式指定 `targetId`（如随从 AI / 点选单位）时瞬步至目标身后；
 * - 落地后在 90 码内自动检测处于背后或带有「衔羽」印记的目标并给出精确爆发与击杀重置预判。
 */
export function computeNightswallowWBlinkPreview(
  hero: UnitState,
  targetPos: Vec2 | undefined,
  enemies: readonly UnitState[],
  magicPen = 0,
  mapWidth = 1200,
  mapHeight = 1800,
  targetId?: EntityId,
  playBounds?: NightswallowPlayBounds,
): NightswallowWBlinkPreview {
  const def = getHeroDefinition('nightswallow');
  const skill = def.skills.W;
  const rank = getAuthoritativeSkillRank(hero, 'W');
  const blockedByRoot = hasRootStatus(hero);
  const blockedByControl = hasControlLock(hero);
  if (!isUnitLiving(hero) || rank <= 0 || blockedByRoot || blockedByControl) {
    return {
      canCast: false,
      blockedByRoot,
      blockedByControl,
      blinkDest: { x: hero.pos.x, y: hero.pos.y },
      strikeTargetId: null,
      snappedTargetId: null,
      burstReason: 'none',
      triggersBurst: false,
      totalExpectedDamage: 0,
      canKillForReset: false,
    };
  }

  const fallbackDir = normalizeDir(0, 0, hero.facing);
  let desiredPoint: Vec2;
  if (isValidVec2(targetPos)) {
    const dx = targetPos.x - hero.pos.x;
    const dy = targetPos.y - hero.pos.y;
    const d = Math.hypot(dx, dy);
    desiredPoint =
      d > NIGHTSWALLOW_W_RANGE
        ? {
            x: hero.pos.x + (dx / d) * NIGHTSWALLOW_W_RANGE,
            y: hero.pos.y + (dy / d) * NIGHTSWALLOW_W_RANGE,
          }
        : { x: targetPos.x, y: targetPos.y };
  } else {
    desiredPoint = {
      x: hero.pos.x + fallbackDir.x * NIGHTSWALLOW_W_RANGE,
      y: hero.pos.y + fallbackDir.y * NIGHTSWALLOW_W_RANGE,
    };
  }

  const livingEnemies = enemies.filter((u) => isUnitLiving(u) && u.team !== hero.team);
  let explicitTarget: UnitState | undefined;
  if (targetId !== undefined) {
    explicitTarget = livingEnemies.find(
      (u) =>
        u.id === targetId &&
        !shouldSkipDormantNeutralBeast(hero, u) &&
        Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= NIGHTSWALLOW_W_RANGE + u.radius,
    );
  }

  // 手动鼠标释放严格瞬步至 desiredPoint（零磁吸劫持）；仅显式传 targetId 时瞬步至其身后
  let rawDest = desiredPoint;
  if (explicitTarget) {
    const offset = explicitTarget.radius + hero.radius + 10;
    const behindPoint: Vec2 = {
      x: explicitTarget.pos.x - Math.cos(explicitTarget.facing) * offset,
      y: explicitTarget.pos.y - Math.sin(explicitTarget.facing) * offset,
    };
    const bdx = behindPoint.x - hero.pos.x;
    const bdy = behindPoint.y - hero.pos.y;
    const bDist = Math.hypot(bdx, bdy);
    rawDest =
      bDist > NIGHTSWALLOW_W_RANGE
        ? {
            x: hero.pos.x + (bdx / bDist) * NIGHTSWALLOW_W_RANGE,
            y: hero.pos.y + (bdy / bDist) * NIGHTSWALLOW_W_RANGE,
          }
        : behindPoint;
  }

  const blinkDest = clampBlinkDest(rawDest, hero.radius, mapWidth, mapHeight, playBounds);
  const landingEnemies = livingEnemies.filter(
    (u) =>
      !shouldSkipDormantNeutralBeast(hero, u, {
        isSelfCenteredAoe: true,
        originPos: blinkDest,
      }),
  );
  const strikeHit = findWLandingBurstTarget(hero, blinkDest, landingEnemies, explicitTarget);
  if (!strikeHit) {
    return {
      canCast: true,
      blockedByRoot: false,
      blockedByControl: false,
      blinkDest,
      strikeTargetId: null,
      snappedTargetId: null,
      burstReason: 'none',
      triggersBurst: false,
      totalExpectedDamage: 0,
      canKillForReset: false,
    };
  }

  const beastMult = getBeastBuffDamageMult(hero);
  const { target: strikeTarget, reason: burstReason } = strikeHit;
  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const ignoredMr = Math.max(0, strikeTarget.magicResist * NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO);
  const passiveExpected = estimateMitigatedDamage(
    computeFeatherPassiveDamage(hero) * beastMult,
    'magic',
    strikeTarget,
    0,
    Math.max(0, magicPen) + ignoredMr,
    blinkDest,
  );
  const bonusBurst =
    (skill.baseValues[idx] ?? 54) +
    (skill.adRatio ?? 0.36) * safeNonNegative(hero.attackDamage) +
    (skill.apRatio ?? 0.45) * safeNonNegative(hero.abilityPower);
  const burstExpected = estimateMitigatedDamage(
    bonusBurst * beastMult,
    'magic',
    strikeTarget,
    0,
    Math.max(0, magicPen),
    blinkDest,
  );
  const totalExpectedDamage = passiveExpected + burstExpected;
  const effectiveHp = Math.max(0, strikeTarget.hp) + Math.max(0, strikeTarget.shield);
  return {
    canCast: true,
    blockedByRoot: false,
    blockedByControl: false,
    blinkDest,
    strikeTargetId: strikeTarget.id,
    snappedTargetId: strikeTarget.id,
    burstReason,
    triggersBurst: true,
    totalExpectedDamage,
    canKillForReset: effectiveHp > 0 && totalExpectedDamage >= effectiveHp,
  };
}

export interface NightswallowQPreview {
  readonly blockedByControl: boolean;
  readonly canCast: boolean;
  readonly singleBladeDamage: number;
  readonly primaryConvergeDamage: number;
  readonly aimPoint: Vec2;
  /** 交汇点 72 码内吃满 1.65× 双刃爆发的核心主目标 ID（距离交汇点最近，同距取小 ID；跳过无敌与休眠野怪）。 */
  readonly primaryConvergeTargetId: EntityId | null;
  /** 交汇点 72 码内承受单刃保底伤害（1.0×）并同享 35% 减速的副目标 ID 列表。 */
  readonly secondaryConvergeTargetIds: readonly EntityId[];
  /** 交汇区外但落入双刃飞行走廊（半宽 46 码）内承受 1.0× 单刃伤害的目标 ID 列表。 */
  readonly corridorTargetIds: readonly EntityId[];
}

/**
 * 统一解析夜燕 Q「双燕穿云」落点（预览与实算共用，确保鼠标重合自身坐标时同样前投 0.65×射程）。
 */
function resolveNightswallowQAimPoint(
  hero: Pick<UnitState, 'pos' | 'facing'>,
  targetPos?: Vec2,
): Vec2 {
  if (isValidVec2(targetPos)) {
    const dx = targetPos.x - hero.pos.x;
    const dy = targetPos.y - hero.pos.y;
    const d = Math.hypot(dx, dy);
    if (d > NIGHTSWALLOW_Q_RANGE) {
      return {
        x: hero.pos.x + (dx / d) * NIGHTSWALLOW_Q_RANGE,
        y: hero.pos.y + (dy / d) * NIGHTSWALLOW_Q_RANGE,
      };
    }
    if (d > 1e-4) {
      return { x: targetPos.x, y: targetPos.y };
    }
    const dirFallback = normalizeDir(0, 0, hero.facing);
    return {
      x: hero.pos.x + dirFallback.x * (NIGHTSWALLOW_Q_RANGE * 0.65),
      y: hero.pos.y + dirFallback.y * (NIGHTSWALLOW_Q_RANGE * 0.65),
    };
  }
  const dirFallback = normalizeDir(0, 0, hero.facing);
  return {
    x: hero.pos.x + dirFallback.x * (NIGHTSWALLOW_Q_RANGE * 0.75),
    y: hero.pos.y + dirFallback.y * (NIGHTSWALLOW_Q_RANGE * 0.75),
  };
}

/**
 * 计算夜燕 Q「双燕穿云」在悬停交汇点处的主/副交汇目标（与 castNightswallowSkill('Q') 1:1 对齐）。
 */
export function computeNightswallowQPreview(
  hero: Pick<UnitState, 'pos' | 'team' | 'facing'> &
    Partial<Pick<UnitState, 'isPlayer' | 'level' | 'attackDamage' | 'statuses' | 'alive' | 'hp'>>,
  units: readonly UnitState[],
  targetPos?: Vec2,
): NightswallowQPreview {
  const def = getHeroDefinition('nightswallow');
  const skill = def.skills.Q;
  const rank = Math.max(
    1,
    getHeroSkillRankAtLevel('Q', sanitizeHeroLevel(hero.level)),
  );
  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const safeAd = safeNonNegative(hero.attackDamage);
  const singleBladeDamage = (skill.baseValues[idx] ?? 58) + (skill.adRatio ?? 0.56) * safeAd;
  const primaryConvergeDamage = singleBladeDamage * (1 + NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO);
  const blockedByControl = hero.statuses ? hasControlLock({ statuses: hero.statuses }) : false;
  const heroLiving =
    (hero.alive ?? true) && (hero.hp === undefined || (Number.isFinite(hero.hp) && hero.hp > 0));
  const aimPoint = resolveNightswallowQAimPoint(hero, targetPos);
  const caster = { isPlayer: hero.isPlayer ?? true, pos: hero.pos };

  let primaryId: EntityId | null = null;
  let primaryDist = Number.POSITIVE_INFINITY;
  const inConvergeIds: EntityId[] = [];
  const corridorIds: EntityId[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (
      !isUnitLiving(u) ||
      u.team === hero.team ||
      hasInvulnerableStatus(u) ||
      shouldSkipDormantNeutralBeast(caster, u)
    ) {
      continue;
    }
    const d = Math.hypot(u.pos.x - aimPoint.x, u.pos.y - aimPoint.y);
    if (d <= NIGHTSWALLOW_Q_CONVERGE_RADIUS + u.radius) {
      inConvergeIds.push(u.id);
      if (
        d < primaryDist - 1e-4 ||
        (Math.abs(d - primaryDist) <= 1e-4 && (primaryId === null || u.id < primaryId))
      ) {
        primaryDist = d;
        primaryId = u.id;
      }
      continue;
    }
    const { dist: segDist } = distancePointToSegment(u.pos, hero.pos, aimPoint);
    if (segDist <= NIGHTSWALLOW_Q_CORRIDOR_HALF_WIDTH + u.radius) {
      corridorIds.push(u.id);
    }
  }
  inConvergeIds.sort((a, b) => a - b);
  corridorIds.sort((a, b) => a - b);
  return {
    blockedByControl,
    canCast: heroLiving && !blockedByControl,
    singleBladeDamage,
    primaryConvergeDamage,
    aimPoint,
    primaryConvergeTargetId: primaryId,
    secondaryConvergeTargetIds: inConvergeIds.filter((id) => id !== primaryId),
    corridorTargetIds: corridorIds,
  };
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

export function isTargetMarkedByNightswallow(
  state: NightswallowRuntimeState,
  heroId: EntityId,
  target: Pick<UnitState, 'id' | 'statuses'>,
  currentTick: number,
): boolean {
  const expTick = state.markedTargets.get(target.id);
  if (expTick !== undefined && expTick > currentTick) {
    return true;
  }
  return target.statuses.some(
    (s) => s.kind === 'mark' && s.sourceId === heroId && s.remainingTicks > 0,
  );
}

export function isHeroBehindTarget(heroPos: Vec2, target: Pick<UnitState, 'pos' | 'facing'>): boolean {
  const dx = heroPos.x - target.pos.x;
  const dy = heroPos.y - target.pos.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-5) {
    return false;
  }
  const fx = Math.cos(target.facing);
  const fy = Math.sin(target.facing);
  const dot = (dx / len) * fx + (dy / len) * fy;
  return dot <= NIGHTSWALLOW_W_BACKSTAB_DOT_THRESHOLD;
}

function applyFeatherMark(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: NightswallowRuntimeState,
): void {
  state.markedTargets.set(target.id, ctx.world.tick + NIGHTSWALLOW_MARK_DURATION_TICKS);
  const existingMark = target.statuses.find(
    (s) => s.kind === 'mark' && s.sourceId === hero.id && s.remainingTicks > 0,
  );
  if (existingMark) {
    existingMark.remainingTicks = Math.max(
      existingMark.remainingTicks,
      NIGHTSWALLOW_MARK_DURATION_TICKS,
    );
    return;
  }
  ctx.applyStatus(target.id, {
    kind: 'mark',
    sourceId: hero.id,
    remainingTicks: NIGHTSWALLOW_MARK_DURATION_TICKS,
    magnitude: 1,
  });
}

function computeFeatherPassiveDamage(hero: UnitState): number {
  const level = sanitizeHeroLevel(hero.level);
  return (
    NIGHTSWALLOW_PASSIVE_BASE_DAMAGE +
    NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE * level +
    NIGHTSWALLOW_PASSIVE_AD_RATIO * safeNonNegative(hero.attackDamage) +
    NIGHTSWALLOW_PASSIVE_AP_RATIO * safeNonNegative(hero.abilityPower)
  );
}

/**
 * 触发被动「衔羽破绽」：先挂「衔羽」印记，再造成无视 30% 魔抗的额外魔法爆发。
 * 返回本次造成的实际伤害与前置估算减免后伤害（供 12 级 R 计算溢出溅射）。
 */
function triggerFeatherPassiveProc(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: NightswallowRuntimeState,
  magicPen: number,
): { dealt: number; expectedMitigated: number } {
  if (!state.featherReady || !target.alive || target.team === hero.team) {
    return { dealt: 0, expectedMitigated: 0 };
  }
  const prevMarkExpiry = state.markedTargets.get(target.id);
  const prevStatusLen = target.statuses.length;
  state.featherReady = false;
  state.lastCombatTick = ctx.world.tick;
  state.lastKnownTick = ctx.world.tick;
  applyFeatherMark(ctx, hero, target, state);

  // In SimWorld.applyDamage, a lethal basic attack invokes onHeroDamageDealt while
  // target.hp === 0 and target.alive === true right before handleUnitDeath -> onHeroKill.
  // Mark was applied above so onHeroKill cleanly resets W; skip redundant damage on 0-HP targets.
  if (!Number.isFinite(target.hp) || target.hp <= 0) {
    return { dealt: 0, expectedMitigated: 0 };
  }

  const ignoredMr = Math.max(0, target.magicResist * NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO);
  const totalMagicPen = Math.max(0, magicPen) + ignoredMr;
  const damage = computeFeatherPassiveDamage(hero);
  const originPos = { x: hero.pos.x, y: hero.pos.y };
  const expectedMitigated = estimateMitigatedDamage(
    damage * getBeastBuffDamageMult(hero) * getGroveHunterDamageMult(ctx, hero, target),
    'magic',
    target,
    0,
    totalMagicPen,
    originPos,
  );
  const dealt = ctx.applyDamage({
    sourceId: hero.id,
    targetId: target.id,
    amount: damage,
    damageType: 'magic',
    magicPen: totalMagicPen,
    sourceKind: 'skill',
    originPos,
  });
  if (dealt <= 0 && target.alive && target.hp > 0) {
    // Damage was fully negated (e.g. invulnerable target or returning/out-of-leash beast):
    // restore passive charge and roll back the freshly-added mark.
    state.featherReady = true;
    if (prevMarkExpiry === undefined) {
      state.markedTargets.delete(target.id);
    } else {
      state.markedTargets.set(target.id, prevMarkExpiry);
    }
    for (let i = target.statuses.length - 1; i >= prevStatusLen; i -= 1) {
      if (target.statuses[i]?.kind === 'mark' && target.statuses[i]?.sourceId === hero.id) {
        target.statuses.splice(i, 1);
      }
    }
    return { dealt: 0, expectedMitigated: 0 };
  }
  return { dealt, expectedMitigated };
}

/**
 * 若目标带「衔羽」印记且由夜燕亲自击杀，立刻重置 W「掠影步」冷却并回复 35 点法力。
 * 幂等保护：消耗掉 `markedTargets` 记录与目标 `mark` 状态，防止同一次击杀在技能内与 `onHeroKill` 双重触发。
 */
export function onNightswallowKill(
  ctx: SimContext,
  hero: UnitState,
  victim: UnitState,
  state: NightswallowRuntimeState,
): boolean {
  if (!isUnitLiving(hero) || victim.team === hero.team) {
    return false;
  }
  state.lastKnownTick = ctx.world.tick;
  const hasTrackedMark =
    (state.markedTargets.get(victim.id) ?? -1) > ctx.world.tick;
  const hasStatusMark = victim.statuses.some(
    (s) => s.kind === 'mark' && s.sourceId === hero.id && s.remainingTicks > 0,
  );
  if (!hasTrackedMark && !hasStatusMark) {
    return false;
  }

  // Consume mark record immediately for idempotency across inline + hook kill callbacks
  state.markedTargets.delete(victim.id);
  for (const st of victim.statuses) {
    if (st.kind === 'mark' && st.sourceId === hero.id) {
      st.remainingTicks = 0;
    }
  }

  setSkillCooldown(hero, 'W', 0);
  hero.mana = Math.min(hero.maxMana, hero.mana + NIGHTSWALLOW_MARK_KILL_MANA_RESTORE);
  state.wResetCount += 1;

  ctx.spawnZone({
    team: hero.team,
    sourceId: hero.id,
    pos: { x: hero.pos.x, y: hero.pos.y },
    radius: 56,
    remainingTicks: 16,
    totalTicks: 16,
    color: NIGHTSWALLOW_ACCENT_COLOR,
    isDangerToPlayer: false,
    label: '衔羽刷新',
  });
  return true;
}

/**
 * 夜燕普攻命中回调：刷新战斗时间戳；若「衔羽破绽」就绪则立刻挂印记并触发破防魔伤爆发。
 */
export function onNightswallowBasicAttack(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  state: NightswallowRuntimeState,
  magicPen: number,
): number {
  if (!isUnitLiving(hero) || !target.alive || target.team === hero.team) {
    return 0;
  }
  state.lastCombatTick = ctx.world.tick;
  state.lastKnownTick = ctx.world.tick;
  if (!state.featherReady) {
    return 0;
  }
  const { dealt } = triggerFeatherPassiveProc(ctx, hero, target, state, magicPen);
  if (!target.alive) {
    onNightswallowKill(ctx, hero, target, state);
  }
  return dealt;
}

/**
 * 夜燕承伤回调：刷新最近战斗 tick，重置 4 秒脱战计秒。
 */
export function onNightswallowDamageTaken(
  ctx: SimContext,
  hero: UnitState,
  amount: number,
  state: NightswallowRuntimeState,
): void {
  if (!isUnitLiving(hero) || !Number.isFinite(amount) || amount <= 0) {
    return;
  }
  state.lastCombatTick = ctx.world.tick;
  state.lastKnownTick = ctx.world.tick;
}

/**
 * 60Hz 每帧驱动：维护脱战 4 秒自动装填「衔羽破绽」、清理过期与已阵亡印记，以及阵亡复活复位。
 */
export function tickNightswallow(
  ctx: SimContext,
  hero: UnitState,
  state: NightswallowRuntimeState,
): void {
  const nowTick = ctx.world.tick;
  state.lastKnownTick = nowTick;

  if (!isUnitLiving(hero)) {
    state.wasDead = true;
    state.wBuffRemainingTicks = 0;
    state.wBuffCreatedTick = -1;
    state.wHasteStatusId = null;
    state.wAsStatusId = null;
    state.eVeilRemainingTicks = 0;
    state.eVeilCreatedTick = -1;
    state.eDrStatusId = null;
    state.eHasteStatusId = null;
    state.rEscapeRemainingTicks = 0;
    state.rEscapeCreatedTick = -1;
    state.rEscapeHasteStatusId = null;
    state.markedTargets.clear();
    return;
  }

  if (state.wasDead) {
    state.wasDead = false;
    state.featherReady = true;
    state.lastCombatTick = nowTick - NIGHTSWALLOW_OUT_OF_COMBAT_TICKS;
    state.markedTargets.clear();
  }

  if (state.wBuffRemainingTicks > 0 && nowTick > state.wBuffCreatedTick) {
    state.wBuffRemainingTicks -= 1;
    if (state.wBuffRemainingTicks <= 0) {
      state.wHasteStatusId = null;
      state.wAsStatusId = null;
    }
  }
  if (state.eVeilRemainingTicks > 0 && nowTick > state.eVeilCreatedTick) {
    state.eVeilRemainingTicks -= 1;
    if (state.eVeilRemainingTicks <= 0) {
      state.eDrStatusId = null;
      state.eHasteStatusId = null;
    }
  }
  if (state.rEscapeRemainingTicks > 0 && nowTick > state.rEscapeCreatedTick) {
    state.rEscapeRemainingTicks -= 1;
    if (state.rEscapeRemainingTicks <= 0) {
      state.rEscapeHasteStatusId = null;
    }
  }

  if (
    !state.featherReady &&
    nowTick - state.lastCombatTick >= NIGHTSWALLOW_OUT_OF_COMBAT_TICKS
  ) {
    state.featherReady = true;
  }

  for (const [targetId, expTick] of state.markedTargets) {
    const trackedUnit = ctx.getUnit(targetId);
    if (expTick <= nowTick || !trackedUnit || !trackedUnit.alive) {
      state.markedTargets.delete(targetId);
    }
  }
}

function resolveUltimateTarget(
  ctx: SimContext,
  hero: UnitState,
  targetPos?: Vec2,
  targetId?: EntityId,
): UnitState | undefined {
  if (targetId !== undefined) {
    const direct = ctx.getUnit(targetId);
    if (
      direct &&
      isUnitLiving(direct) &&
      direct.team !== hero.team &&
      Math.hypot(direct.pos.x - hero.pos.x, direct.pos.y - hero.pos.y) <=
        NIGHTSWALLOW_R_RANGE + direct.radius
    ) {
      return direct;
    }
  }

  const nearby = ctx.getUnitsInRadius(hero.pos, NIGHTSWALLOW_R_RANGE + 48);
  return resolveNightswallowRTarget(hero, nearby, targetPos, undefined);
}

export interface NightswallowSkillCastGuards {
  /** 隔离 W/R 顺带触发的被动「衔羽破绽」，避免小额被动抢占「暗夜穿云刺」6s 首击增伤。 */
  readonly runWithoutItemProcs?: <T>(fn: () => T) => T;
  /** 隔离 12 级 R 已结算溢出真伤溅射，避免二次叠乘装备被动与灯语者「守望余辉」+8% 增伤。 */
  readonly runWithoutAmplifiers?: <T>(fn: () => T) => T;
}

/**
 * 施放夜燕 Q / W(F) / E / R。严格对齐 src/data/heroes.ts L330-482。
 */
export function castNightswallowSkill(
  ctx: SimContext,
  hero: UnitState,
  slot: SkillSlot,
  state: NightswallowRuntimeState,
  cdr: number,
  armorPen: number,
  magicPen: number,
  targetPos?: Vec2,
  targetId?: EntityId,
  guards?: NightswallowSkillCastGuards,
): boolean {
  if (!isUnitLiving(hero) || hasControlLock(hero)) {
    return false;
  }

  const def = getHeroDefinition('nightswallow');
  const skill = def.skills[slot];
  const rank = getAuthoritativeSkillRank(hero, slot);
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
  const safeTargetPos = isValidVec2(targetPos) ? targetPos : undefined;
  state.lastKnownTick = ctx.world.tick;

  switch (slot) {
    case 'Q': {
      // 双燕穿云：两柄交错飞刃于 360 码内目标点交汇，交汇区 72 码 +65% 撕裂伤与 35% 减速 2 秒
      const aimPoint = resolveNightswallowQAimPoint(hero, safeTargetPos);

      const dir = normalizeDir(aimPoint.x - hero.pos.x, aimPoint.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'Q', cdTicks);
      state.lastCombatTick = ctx.world.tick;

      const baseDamage = (skill.baseValues[idx] ?? 58) + (skill.adRatio ?? 0.56) * safeNonNegative(hero.attackDamage);
      const doubleDamage = baseDamage * (1 + NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO);

      const searchCenter: Vec2 = {
        x: (hero.pos.x + aimPoint.x) * 0.5,
        y: (hero.pos.y + aimPoint.y) * 0.5,
      };
      const searchRadius =
        Math.hypot(aimPoint.x - hero.pos.x, aimPoint.y - hero.pos.y) * 0.5 +
        NIGHTSWALLOW_Q_CONVERGE_RADIUS +
        48;
      const enemies = ctx
        .getUnitsInRadius(searchCenter, searchRadius)
        .filter((u) => isUnitLiving(u) && u.team !== hero.team && !shouldSkipDormantNeutralBeast(hero, u))
        .sort((a, b) => a.id - b.id);

      const convergeEntries: Array<{ enemy: UnitState; distToConverge: number }> = [];
      const corridorOnlyEnemies: UnitState[] = [];
      for (const enemy of enemies) {
        const distToConverge = Math.hypot(enemy.pos.x - aimPoint.x, enemy.pos.y - aimPoint.y);
        const inConverge = distToConverge <= NIGHTSWALLOW_Q_CONVERGE_RADIUS + enemy.radius;
        if (inConverge) {
          convergeEntries.push({ enemy, distToConverge });
          continue;
        }
        const { dist: segDist } = distancePointToSegment(enemy.pos, hero.pos, aimPoint);
        if (segDist <= NIGHTSWALLOW_Q_CORRIDOR_HALF_WIDTH + enemy.radius) {
          corridorOnlyEnemies.push(enemy);
        }
      }
      // 按距交汇点由近及远结算交汇区敌人，仅在 dealt > 0 时锁定 1.65x 主目标，
      // 避免更近的无敌单位或越界休眠/归巢野怪吞掉真实敌人的 1.65x 交汇撕裂伤。
      convergeEntries.sort(
        (a, b) =>
          (Math.abs(a.distToConverge - b.distToConverge) > 1e-4
            ? a.distToConverge - b.distToConverge
            : a.enemy.id - b.enemy.id),
      );

      let doubleHits = 0;
      let primaryConvergeClaimed = false;
      for (const { enemy } of convergeEntries) {
        const dmgAmount = !primaryConvergeClaimed
          ? doubleDamage
          : baseDamage * NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT;

        const dealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: dmgAmount,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
        });
        if (dealt <= 0) {
          continue;
        }

        primaryConvergeClaimed = true;
        doubleHits += 1;
        if (isUnitLiving(enemy)) {
          ctx.applyStatus(enemy.id, {
            kind: 'slow',
            sourceId: hero.id,
            remainingTicks: NIGHTSWALLOW_Q_SLOW_TICKS,
            magnitude: NIGHTSWALLOW_Q_SLOW_MAGNITUDE,
          });
        }

        if (!enemy.alive) {
          onNightswallowKill(ctx, hero, enemy, state);
        }
      }
      for (const enemy of corridorOnlyEnemies) {
        const dealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: baseDamage,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
        });
        if (dealt <= 0) {
          continue;
        }
        if (!enemy.alive) {
          onNightswallowKill(ctx, hero, enemy, state);
        }
      }
      state.lastQDoubleHits = doubleHits;

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: { x: aimPoint.x, y: aimPoint.y },
        radius: NIGHTSWALLOW_Q_CONVERGE_RADIUS,
        remainingTicks: NIGHTSWALLOW_Q_VFX_TICKS,
        totalTicks: NIGHTSWALLOW_Q_VFX_TICKS,
        color: NIGHTSWALLOW_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '双燕穿云',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: hero.id,
        slot: 'Q',
        pos: { x: hero.pos.x, y: hero.pos.y },
        targetPos: aimPoint,
      });
      return true;
    }

    case 'W': {
      // 掠影步（F）：定身禁放；瞬步至 320 码内目标点或敌军身后，获 2.5s +25% 移速 +22% 攻速，
      // 装填「衔羽破绽」，对背后或已带「衔羽」印记目标必定附带固定额外魔法爆发（零随机）。
      if (hasRootStatus(hero)) {
        return false;
      }

      const startPos = { x: hero.pos.x, y: hero.pos.y };
      const fallbackDir = normalizeDir(0, 0, hero.facing);
      let desiredPoint: Vec2;
      if (safeTargetPos) {
        const dx = safeTargetPos.x - hero.pos.x;
        const dy = safeTargetPos.y - hero.pos.y;
        const dist = Math.hypot(dx, dy);
        desiredPoint =
          dist > NIGHTSWALLOW_W_RANGE
            ? {
                x: hero.pos.x + (dx / dist) * NIGHTSWALLOW_W_RANGE,
                y: hero.pos.y + (dy / dist) * NIGHTSWALLOW_W_RANGE,
              }
            : { x: safeTargetPos.x, y: safeTargetPos.y };
      } else {
        desiredPoint = {
          x: hero.pos.x + fallbackDir.x * NIGHTSWALLOW_W_RANGE,
          y: hero.pos.y + fallbackDir.y * NIGHTSWALLOW_W_RANGE,
        };
      }

      // 仅显式传入 targetId（如随从 AI 或单位点选）时瞬步至目标身后；
      // 玩家手动鼠标释放严格瞬步至 320 码内精确鼠标落点（绝不磁吸劫持），落地后 90 码内背刺或印记目标触发爆发。
      let explicitTarget: UnitState | undefined;
      if (targetId !== undefined) {
        const direct = ctx.getUnit(targetId);
        if (
          direct &&
          isUnitLiving(direct) &&
          direct.team !== hero.team &&
          !shouldSkipDormantNeutralBeast(hero, direct) &&
          Math.hypot(direct.pos.x - hero.pos.x, direct.pos.y - hero.pos.y) <=
            NIGHTSWALLOW_W_RANGE + direct.radius
        ) {
          explicitTarget = direct;
        }
      }

      let blinkDest = desiredPoint;
      if (explicitTarget) {
        const offset = explicitTarget.radius + hero.radius + 10;
        const behindPoint: Vec2 = {
          x: explicitTarget.pos.x - Math.cos(explicitTarget.facing) * offset,
          y: explicitTarget.pos.y - Math.sin(explicitTarget.facing) * offset,
        };
        const bdx = behindPoint.x - hero.pos.x;
        const bdy = behindPoint.y - hero.pos.y;
        const bDist = Math.hypot(bdx, bdy);
        blinkDest =
          bDist > NIGHTSWALLOW_W_RANGE
            ? {
                x: hero.pos.x + (bdx / bDist) * NIGHTSWALLOW_W_RANGE,
                y: hero.pos.y + (bdy / bDist) * NIGHTSWALLOW_W_RANGE,
              }
            : behindPoint;
      }

      hero.mana = Math.max(0, hero.mana - manaCost);
      // Set W cooldown BEFORE dealing damage so a marked-kill reset inside this cast cleanly clears W CD!
      setSkillCooldown(hero, 'W', cdTicks);

      displaceUnitSafe(ctx, hero, {
        x: blinkDest.x - hero.pos.x,
        y: blinkDest.y - hero.pos.y,
      });

      const landingEnemies = ctx
        .getUnitsInRadius(hero.pos, NIGHTSWALLOW_W_STRIKE_RADIUS + 48)
        .filter(
          (u) =>
            isUnitLiving(u) &&
            u.team !== hero.team &&
            !shouldSkipDormantNeutralBeast(hero, u, {
              isSelfCenteredAoe: true,
              originPos: hero.pos,
            }),
        );
      const strikeHit = findWLandingBurstTarget(
        hero,
        hero.pos,
        landingEnemies,
        explicitTarget,
        state,
        ctx.world.tick,
      );
      const strikeTarget = strikeHit?.target;

      if (strikeTarget) {
        const lookDir = normalizeDir(
          strikeTarget.pos.x - hero.pos.x,
          strikeTarget.pos.y - hero.pos.y,
          hero.facing,
        );
        hero.facing = Math.atan2(lookDir.y, lookDir.x);
      } else {
        const moveDir = normalizeDir(
          hero.pos.x - startPos.x,
          hero.pos.y - startPos.y,
          hero.facing,
        );
        hero.facing = Math.atan2(moveDir.y, moveDir.x);
      }

      // Displacement arms passive「衔羽破绽」and refreshes (non-stacking) 2.5s haste + AS buff
      state.featherReady = true;
      state.wBuffRemainingTicks = NIGHTSWALLOW_W_BUFF_TICKS;
      state.wBuffCreatedTick = ctx.world.tick;
      state.wHasteStatusId = upsertTrackedStatus(
        ctx,
        hero,
        state.wHasteStatusId,
        'haste',
        hero.id,
        NIGHTSWALLOW_W_BUFF_TICKS,
        NIGHTSWALLOW_W_HASTE_MAGNITUDE,
      );
      state.wAsStatusId = upsertTrackedStatus(
        ctx,
        hero,
        state.wAsStatusId,
        'attack_speed_buff',
        hero.id,
        NIGHTSWALLOW_W_BUFF_TICKS,
        NIGHTSWALLOW_W_AS_MAGNITUDE,
      );

      // Deterministic zero-RNG backstab or marked-target fixed magic burst
      if (strikeTarget && isUnitLiving(strikeTarget)) {
        state.lastCombatTick = ctx.world.tick;
        const runPassive = guards?.runWithoutItemProcs;
        if (runPassive) {
          runPassive(() => triggerFeatherPassiveProc(ctx, hero, strikeTarget, state, magicPen));
        } else {
          triggerFeatherPassiveProc(ctx, hero, strikeTarget, state, magicPen);
        }
        if (isUnitLiving(strikeTarget)) {
          const bonusBurst =
            (skill.baseValues[idx] ?? 54) +
            (skill.adRatio ?? 0.36) * safeNonNegative(hero.attackDamage) +
            (skill.apRatio ?? 0.45) * safeNonNegative(hero.abilityPower);
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: strikeTarget.id,
            amount: bonusBurst,
            damageType: 'magic',
            magicPen,
            sourceKind: 'skill',
            originPos: { x: hero.pos.x, y: hero.pos.y },
          });
        }
        if (!strikeTarget.alive) {
          onNightswallowKill(ctx, hero, strikeTarget, state);
        }
      }

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: { x: hero.pos.x, y: hero.pos.y },
        radius: 68,
        remainingTicks: NIGHTSWALLOW_W_VFX_TICKS,
        totalTicks: NIGHTSWALLOW_W_VFX_TICKS,
        color: NIGHTSWALLOW_ACCENT_COLOR,
        isDangerToPlayer: false,
        label: '掠影步',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: hero.id,
        slot: 'W',
        pos: startPos,
        targetPos: { x: hero.pos.x, y: hero.pos.y },
      });
      return true;
    }

    case 'E': {
      // 暗羽幕：1.5s 55% 闪避减伤 + 30% 移速，震击 180 码内敌军造成魔伤并沉默 1.6/2.2 秒
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'E', cdTicks);
      state.eVeilRemainingTicks = NIGHTSWALLOW_E_DURATION_TICKS;
      state.eVeilCreatedTick = ctx.world.tick;
      state.lastCombatTick = ctx.world.tick;

      state.eDrStatusId = upsertTrackedStatus(
        ctx,
        hero,
        state.eDrStatusId,
        'damage_reduction',
        hero.id,
        NIGHTSWALLOW_E_DURATION_TICKS,
        NIGHTSWALLOW_E_DR_MAGNITUDE,
      );
      state.eHasteStatusId = upsertTrackedStatus(
        ctx,
        hero,
        state.eHasteStatusId,
        'haste',
        hero.id,
        NIGHTSWALLOW_E_DURATION_TICKS,
        NIGHTSWALLOW_E_HASTE_MAGNITUDE,
      );

      const silenceTicks =
        NIGHTSWALLOW_E_SILENCE_TICKS[idx] ?? NIGHTSWALLOW_E_SILENCE_TICKS[0]!;
      const damage = (skill.baseValues[idx] ?? 60) + (skill.apRatio ?? 0.5) * safeNonNegative(hero.abilityPower);
      const enemies = ctx
        .getUnitsInRadius(hero.pos, NIGHTSWALLOW_E_RADIUS + 48)
        .filter(
          (u) =>
            isUnitLiving(u) &&
            u.team !== hero.team &&
            !shouldSkipDormantNeutralBeast(hero, u, { isSelfCenteredAoe: true, originPos: hero.pos }) &&
            Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
              NIGHTSWALLOW_E_RADIUS + u.radius,
        )
        .sort((a, b) => a.id - b.id);

      let silenceCount = 0;
      for (const enemy of enemies) {
        if (hasInvulnerableStatus(enemy)) {
          continue;
        }
        // Apply silence before damage so lethal E still suppresses Splitter Elite death-cleave;
        // SimWorld.applyStatus already blocks dormant/returning beasts and dealt > 0 guards silenceCount.
        ctx.applyStatus(enemy.id, {
          kind: 'silence',
          sourceId: hero.id,
          remainingTicks: silenceTicks,
          magnitude: 1,
        });

        const dealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: damage,
          damageType: 'magic',
          magicPen,
          sourceKind: 'skill',
        });
        if (dealt <= 0) {
          continue;
        }
        silenceCount += 1;

        if (!enemy.alive) {
          onNightswallowKill(ctx, hero, enemy, state);
        }
      }
      state.lastESilenceCount = silenceCount;

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: { x: hero.pos.x, y: hero.pos.y },
        radius: NIGHTSWALLOW_E_RADIUS,
        remainingTicks: NIGHTSWALLOW_E_VFX_TICKS,
        totalTicks: NIGHTSWALLOW_E_VFX_TICKS,
        color: NIGHTSWALLOW_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '暗羽幕',
      });
      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: hero.id,
        slot: 'E',
        pos: { x: hero.pos.x, y: hero.pos.y },
      });
      return true;
    }

    case 'R': {
      // 孤燕绝影：锁定 380 码内单体三段瞬影穿刺，末段附加 18%/24% 已损血斩杀伤，
      // 击杀获 2.5s +40% 移速脱身疾行；12 级附 0.8s 眩晕与击杀溢出伤害溅射 140 码。
      const target = resolveUltimateTarget(ctx, hero, safeTargetPos, targetId);
      if (!target) {
        return false;
      }

      const distToTarget = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
      const isRooted = hasRootStatus(hero);
      if (isRooted && distToTarget > hero.attackRange + target.radius) {
        return false;
      }

      const startPos = { x: hero.pos.x, y: hero.pos.y };
      const targetDeathPos = { x: target.pos.x, y: target.pos.y };
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'R', cdTicks);
      state.lastCombatTick = ctx.world.tick;

      if (!isRooted) {
        const offset = target.radius + hero.radius + 8;
        const behindPoint: Vec2 = {
          x: target.pos.x - Math.cos(target.facing) * offset,
          y: target.pos.y - Math.sin(target.facing) * offset,
        };
        displaceUnitSafe(ctx, hero, {
          x: behindPoint.x - hero.pos.x,
          y: behindPoint.y - hero.pos.y,
        });
        state.featherReady = true;
      }

      const faceDir = normalizeDir(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(faceDir.y, faceDir.x);

      // 与其余 5 名伤害大招英雄一致：在扣蓝/进冷/落位后、伤害结算前派发 skill_cast R，
      // 确保战地军策「破阵余波」（ult_aftershock）即时生效并覆盖夜燕 R 自身 4 段破盾。
      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: hero.id,
        slot: 'R',
        pos: startPos,
        targetPos: targetDeathPos,
      });

      // Lv12 (Rank 2): 0.8s stun
      const isRank2 = rank >= 2;
      if (isRank2 && isUnitLiving(target) && !hasInvulnerableStatus(target)) {
        ctx.applyStatus(target.id, {
          kind: 'stun',
          sourceId: hero.id,
          remainingTicks: NIGHTSWALLOW_R_LV12_STUN_TICKS,
          magnitude: 1,
        });
      }

      const totalBase = (skill.baseValues[idx] ?? 215) + (skill.adRatio ?? 1.0) * safeNonNegative(hero.attackDamage);
      const strike1Amt = totalBase * 0.3;
      const strike2Amt = totalBase * 0.3;
      const strike3BaseAmt = totalBase * 0.4;
      const executeRatio =
        NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[idx] ?? NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[0]!;
      const bossCap =
        NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[idx] ?? NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[0]!;

      let overkillDamage = 0;
      const rBeastMult = getBeastBuffDamageMult(hero);
      const rDamageMult = rBeastMult * getGroveHunterDamageMult(ctx, hero, target);
      const rShieldCostDiv = getUltAftershockShieldCostDivisor(ctx, hero, target);

      // Strike 1 + guaranteed「衔羽破绽」proc if ready (marks target before lethal check)
      if (isUnitLiving(target)) {
        const prePassiveEffectiveHp =
          Math.max(0, target.hp) + Math.max(0, target.shield) / rShieldCostDiv;
        if (state.featherReady) {
          const runPassive = guards?.runWithoutItemProcs;
          const { expectedMitigated } = runPassive
            ? runPassive(() => triggerFeatherPassiveProc(ctx, hero, target, state, magicPen))
            : triggerFeatherPassiveProc(ctx, hero, target, state, magicPen);
          if (!target.alive) {
            overkillDamage = Math.max(0, expectedMitigated - prePassiveEffectiveHp);
          }
        } else if (!hasInvulnerableStatus(target)) {
          applyFeatherMark(ctx, hero, target, state);
        }

        if (isUnitLiving(target)) {
          const strikeOrigin = { x: hero.pos.x, y: hero.pos.y };
          const preStrikeHp =
            Math.max(0, target.hp) + Math.max(0, target.shield) / rShieldCostDiv;
          const expectedMitigated = estimateMitigatedDamage(
            strike1Amt * rDamageMult,
            'physical',
            target,
            armorPen,
            0,
            strikeOrigin,
          );
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: strike1Amt,
            damageType: 'physical',
            armorPen,
            sourceKind: 'skill',
            originPos: strikeOrigin,
          });
          if (!target.alive) {
            overkillDamage = Math.max(0, expectedMitigated - preStrikeHp);
          }
        }
      }

      // Strike 2
      if (isUnitLiving(target)) {
        const strikeOrigin = { x: hero.pos.x, y: hero.pos.y };
        const preStrikeHp =
          Math.max(0, target.hp) + Math.max(0, target.shield) / rShieldCostDiv;
        const expectedMitigated = estimateMitigatedDamage(
          strike2Amt * rDamageMult,
          'physical',
          target,
          armorPen,
          0,
          strikeOrigin,
        );
        ctx.applyDamage({
          sourceId: hero.id,
          targetId: target.id,
          amount: strike2Amt,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: strikeOrigin,
        });
        if (!target.alive) {
          overkillDamage = Math.max(0, expectedMitigated - preStrikeHp);
        }
      }

      // Strike 3: finisher with missing-HP execute damage (capped vs boss & beast)
      if (isUnitLiving(target)) {
        const strikeOrigin = { x: hero.pos.x, y: hero.pos.y };
        const preStrikeHp =
          Math.max(0, target.hp) + Math.max(0, target.shield) / rShieldCostDiv;
        const missingHp = Math.max(0, target.maxHp - target.hp);
        let executeBonus = missingHp * executeRatio;
        if (target.kind === 'boss' || target.kind === 'beast') {
          executeBonus = Math.min(executeBonus, bossCap);
        }
        const strike3Total = strike3BaseAmt + executeBonus;
        const expectedMitigated = estimateMitigatedDamage(
          strike3Total * rDamageMult,
          'physical',
          target,
          armorPen,
          0,
          strikeOrigin,
        );
        ctx.applyDamage({
          sourceId: hero.id,
          targetId: target.id,
          amount: strike3Total,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
          originPos: strikeOrigin,
        });
        if (!target.alive) {
          overkillDamage = Math.max(0, expectedMitigated - preStrikeHp);
        }
      }

      // On kill: 2.5s +40% haste escape + W reset (+ Lv12 overkill splash in 140px)
      if (!target.alive) {
        state.rEscapeRemainingTicks = NIGHTSWALLOW_R_ESCAPE_HASTE_TICKS;
        state.rEscapeCreatedTick = ctx.world.tick;
        state.rEscapeHasteStatusId = upsertTrackedStatus(
          ctx,
          hero,
          state.rEscapeHasteStatusId,
          'haste',
          hero.id,
          NIGHTSWALLOW_R_ESCAPE_HASTE_TICKS,
          NIGHTSWALLOW_R_ESCAPE_HASTE_MAGNITUDE,
        );
        onNightswallowKill(ctx, hero, target, state);

        if (isRank2 && overkillDamage > 0) {
          const splashTargets = ctx
            .getUnitsInRadius(targetDeathPos, NIGHTSWALLOW_R_SPLASH_RADIUS + 40)
            .filter(
              (u) =>
                isUnitLiving(u) &&
                u.team !== hero.team &&
                u.id !== target.id &&
                !shouldSkipDormantNeutralBeast(hero, u, { isPassiveAura: true }) &&
                Math.hypot(u.pos.x - targetDeathPos.x, u.pos.y - targetDeathPos.y) <=
                  NIGHTSWALLOW_R_SPLASH_RADIUS + u.radius,
            )
            .sort((a, b) => a.id - b.id);
          // overkillDamage 已在主目标上算完抗性、减伤、星林夜佑与星林猎手增伤，溅射改走真实伤害避免二次吃甲；
          // 因本次 applyDamage 位于 damageHookDepth === 0，按各溅射目标分别除以 (rBeastMult * splashGroveMult)
          // 以抵消 SimWorld.applyDamage 的二次乘算（防 1.18² / 1.35² / 1.15² 叠加）
          const runSplash = guards?.runWithoutAmplifiers;
          const applyOverkillSplash = (): void => {
            for (const splashEnemy of splashTargets) {
              const splashDiv = rBeastMult * getGroveHunterDamageMult(ctx, hero, splashEnemy);
              const splashAmount = splashDiv > 0 ? overkillDamage / splashDiv : overkillDamage;
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: splashEnemy.id,
                amount: splashAmount,
                damageType: 'true',
                sourceKind: 'other',
                originPos: targetDeathPos,
              });
              if (!splashEnemy.alive) {
                onNightswallowKill(ctx, hero, splashEnemy, state);
              }
            }
          };
          if (runSplash) {
            runSplash(applyOverkillSplash);
          } else {
            applyOverkillSplash();
          }
          ctx.spawnZone({
            team: hero.team,
            sourceId: hero.id,
            pos: targetDeathPos,
            radius: NIGHTSWALLOW_R_SPLASH_RADIUS,
            remainingTicks: NIGHTSWALLOW_R_VFX_TICKS,
            totalTicks: NIGHTSWALLOW_R_VFX_TICKS,
            color: NIGHTSWALLOW_ACCENT_COLOR,
            isDangerToPlayer: false,
            label: '绝影溅射',
          });
        }
      }

      ctx.spawnZone({
        team: hero.team,
        sourceId: hero.id,
        pos: targetDeathPos,
        radius: 82,
        remainingTicks: NIGHTSWALLOW_R_VFX_TICKS,
        totalTicks: NIGHTSWALLOW_R_VFX_TICKS,
        color: NIGHTSWALLOW_SIGNATURE_COLOR,
        isDangerToPlayer: false,
        label: '孤燕绝影',
      });
      return true;
    }
  }
}
