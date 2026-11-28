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
import { sanitizeHeroLevel } from './leveling';

// ── 掠影暗羽·夜燕主题色 ──────────────────────────────────────────────
export const NIGHTSWALLOW_SIGNATURE_COLOR = 0x38bdf8;
export const NIGHTSWALLOW_ACCENT_COLOR = 0xa5f3fc;

// ── 被动「衔羽破绽」常量 ────────────────────────────────────────────
export const NIGHTSWALLOW_OUT_OF_COMBAT_TICKS = 4 * SIM_TICK_RATE; // 4.0s = 240 ticks
export const NIGHTSWALLOW_MARK_DURATION_TICKS = Math.round(4.5 * SIM_TICK_RATE); // 4.5s = 270 ticks
export const NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO = 0.3;
export const NIGHTSWALLOW_PASSIVE_BASE_DAMAGE = 35;
export const NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE = 8;
export const NIGHTSWALLOW_PASSIVE_AD_RATIO = 0.35;
export const NIGHTSWALLOW_PASSIVE_AP_RATIO = 0.35;
export const NIGHTSWALLOW_MARK_KILL_MANA_RESTORE = 35;

// ── Q「双燕穿云」常量 ───────────────────────────────────────────────
export const NIGHTSWALLOW_Q_RANGE = 360;
export const NIGHTSWALLOW_Q_CONVERGE_RADIUS = 85;
/** 左右两柄弧线飞刃外展包络半宽（对应 heroes.ts 单刃 width=55 的双刃外侧覆盖带） */
export const NIGHTSWALLOW_Q_CORRIDOR_HALF_WIDTH = 55;
export const NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO = 0.65; // 双刃交汇额外 +65%（总计 1.65x）
export const NIGHTSWALLOW_Q_SLOW_MAGNITUDE = 0.35;
export const NIGHTSWALLOW_Q_SLOW_TICKS = 2 * SIM_TICK_RATE; // 2.0s = 120 ticks
export const NIGHTSWALLOW_Q_VFX_TICKS = 18;

// ── W「掠影步」（键位 F）常量 ───────────────────────────────────────
export const NIGHTSWALLOW_W_RANGE = 320;
export const NIGHTSWALLOW_W_STRIKE_RADIUS = 90;
export const NIGHTSWALLOW_W_BUFF_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 2.5s = 150 ticks
export const NIGHTSWALLOW_W_HASTE_MAGNITUDE = 0.25;
export const NIGHTSWALLOW_W_AS_MAGNITUDE = 0.3;
export const NIGHTSWALLOW_W_BACKSTAB_DOT_THRESHOLD = -0.15;
export const NIGHTSWALLOW_W_VFX_TICKS = 18;

// ── E「暗羽幕」常量 ─────────────────────────────────────────────────
export const NIGHTSWALLOW_E_RADIUS = 180;
export const NIGHTSWALLOW_E_DURATION_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 1.5s = 90 ticks
export const NIGHTSWALLOW_E_DR_MAGNITUDE = 0.55;
export const NIGHTSWALLOW_E_HASTE_MAGNITUDE = 0.3;
export const NIGHTSWALLOW_E_SILENCE_TICKS: readonly number[] = Object.freeze([
  Math.round(1.0 * SIM_TICK_RATE), // 1阶：1.0s = 60 ticks
  Math.round(1.4 * SIM_TICK_RATE), // 2阶：1.4s = 84 ticks
]);
export const NIGHTSWALLOW_E_VFX_TICKS = 24;

// ── R「孤燕绝影」常量 ───────────────────────────────────────────────
export const NIGHTSWALLOW_R_RANGE = 380;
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

export interface NightswallowRExecutePreview {
  /** R 三段（含就绪被动与斩杀线）对该目标估算可造成的减免后总伤害 */
  readonly totalExpectedDamage: number;
  /** 目标当前有效血量（HP + 护盾）是否已落入 R 必斩杀线 */
  readonly canExecute: boolean;
  /** 仅针对该目标当前最大生命与抗性，单凭 R 即可必杀的血量阈值（供 HUD 血条斩杀线刻度展示） */
  readonly executeHpThreshold: number;
  /** 施放 R 后的明确瞬步落点（位于目标身后） */
  readonly blinkDest: Vec2;
}

export interface NightswallowWBlinkPreview {
  /** 当前是否允许施放 F「掠影步」（非定身且已解锁） */
  readonly canCast: boolean;
  /** 是否因定身禁止瞬步 */
  readonly blockedByRoot: boolean;
  /** 施放 F 后的明确瞬步落点（含 320 码上限、敌后吸附与地图边界裁剪） */
  readonly blinkDest: Vec2;
  /** 若目标点 90 码内有敌军吸附，则为其 EntityId */
  readonly snappedTargetId: EntityId | null;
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

function getAuthoritativeSkillRank(hero: UnitState, slot: SkillSlot): number {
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

function hasControlLock(hero: UnitState): boolean {
  return hero.statuses.some(
    (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
  );
}

function hasRootStatus(hero: UnitState): boolean {
  return hero.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);
}

function isValidVec2(v?: Vec2): v is Vec2 {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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
 * 计算夜燕大招「孤燕绝影」对目标的明确瞬步落点与可预判斩杀线（供 HUD 血条斩杀刻度与实战预判展示）。
 */
export function computeNightswallowRExecuteThreshold(
  hero: UnitState,
  target: UnitState,
  armorPen = 0,
  magicPen = 0,
  featherReady = true,
): NightswallowRExecutePreview {
  const def = getHeroDefinition('nightswallow');
  const skill = def.skills.R;
  const rank = getAuthoritativeSkillRank(hero, 'R');
  const isRooted = hasRootStatus(hero);
  const offset = target.radius + hero.radius + 8;
  const blinkDest: Vec2 = isRooted
    ? { x: hero.pos.x, y: hero.pos.y }
    : {
        x: target.pos.x - Math.cos(target.facing) * offset,
        y: target.pos.y - Math.sin(target.facing) * offset,
      };

  if (rank <= 0) {
    return { totalExpectedDamage: 0, canExecute: false, executeHpThreshold: 0, blinkDest };
  }
  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const totalBase = (skill.baseValues[idx] ?? 260) + (skill.adRatio ?? 1.25) * hero.attackDamage;
  const strike1Amt = totalBase * 0.3;
  const strike2Amt = totalBase * 0.3;
  const strike3BaseAmt = totalBase * 0.4;
  const executeRatio =
    NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[idx] ?? NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[0]!;
  const bossCap =
    NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[idx] ?? NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[0]!;

  // 模拟三段与被动的真实顺序估算当前血量下能否斩杀
  const effectiveOrigin = blinkDest;
  const passiveExpected =
    featherReady || !isRooted
      ? estimateMitigatedDamage(
          computeFeatherPassiveDamage(hero),
          'magic',
          target,
          0,
          Math.max(0, magicPen) + Math.max(0, target.magicResist * NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO),
          effectiveOrigin,
        )
      : 0;
  const s1Expected = estimateMitigatedDamage(strike1Amt, 'physical', target, armorPen, 0, effectiveOrigin);
  const s2Expected = estimateMitigatedDamage(strike2Amt, 'physical', target, armorPen, 0, effectiveOrigin);
  const physFactor = estimateMitigatedDamage(1, 'physical', target, armorPen, 0, effectiveOrigin);

  const hpLossBeforeS3 = Math.max(0, passiveExpected + s1Expected + s2Expected - target.shield);
  const hpBeforeS3 = Math.max(0, target.hp - hpLossBeforeS3);
  const missingBeforeS3 = Math.max(0, target.maxHp - hpBeforeS3);
  let execBonus = missingBeforeS3 * executeRatio;
  if (target.kind === 'boss' || target.kind === 'beast') {
    execBonus = Math.min(execBonus, bossCap);
  }
  const s3Expected = (strike3BaseAmt + execBonus) * physFactor;
  const totalExpectedDamage = passiveExpected + s1Expected + s2Expected + s3Expected;
  const currentEffectiveHp = Math.max(0, target.hp) + Math.max(0, target.shield);
  const canExecute = currentEffectiveHp > 0 && totalExpectedDamage >= currentEffectiveHp;

  // 精确闭式解出含盾/含首领上限的斩杀血量阈值，确保与上方 canExecute 对任意 shield >= 0 严格等价
  const shield = Math.max(0, Number.isFinite(target.shield) ? target.shield : 0);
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
  const executeHpThreshold = clamp(cappedThreshold, 0, target.maxHp);

  return {
    totalExpectedDamage,
    canExecute,
    executeHpThreshold,
    blinkDest,
  };
}

/**
 * 计算夜燕 F「掠影步」的明确瞬步落点、敌后吸附与击杀重置斩杀预判（供 HUD 预览与单测与实算 1:1 对齐）。
 */
export function computeNightswallowWBlinkPreview(
  hero: UnitState,
  targetPos: Vec2 | undefined,
  enemies: readonly UnitState[],
  magicPen = 0,
  mapWidth = 1200,
  mapHeight = 1800,
  targetId?: EntityId,
): NightswallowWBlinkPreview {
  const def = getHeroDefinition('nightswallow');
  const skill = def.skills.W;
  const rank = getAuthoritativeSkillRank(hero, 'W');
  const blockedByRoot = hasRootStatus(hero);
  if (rank <= 0 || blockedByRoot) {
    return {
      canCast: false,
      blockedByRoot,
      blinkDest: { x: hero.pos.x, y: hero.pos.y },
      snappedTargetId: null,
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
  let strikeTarget: UnitState | undefined;
  if (targetId !== undefined) {
    const direct = livingEnemies.find(
      (u) =>
        u.id === targetId &&
        Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= NIGHTSWALLOW_W_RANGE + u.radius,
    );
    if (direct) {
      strikeTarget = direct;
    }
  }
  if (!strikeTarget) {
    const nearDesired = livingEnemies
      .filter(
        (u) =>
          Math.hypot(u.pos.x - desiredPoint.x, u.pos.y - desiredPoint.y) <=
          NIGHTSWALLOW_W_STRIKE_RADIUS,
      )
      .sort((a, b) => {
        const da = Math.hypot(a.pos.x - desiredPoint.x, a.pos.y - desiredPoint.y);
        const db = Math.hypot(b.pos.x - desiredPoint.x, b.pos.y - desiredPoint.y);
        if (Math.abs(da - db) > 1e-4) return da - db;
        return a.id - b.id;
      })[0];
    if (nearDesired) {
      strikeTarget = nearDesired;
    }
  }

  let rawDest = desiredPoint;
  if (strikeTarget) {
    const offset = strikeTarget.radius + hero.radius + 10;
    const behindPoint: Vec2 = {
      x: strikeTarget.pos.x - Math.cos(strikeTarget.facing) * offset,
      y: strikeTarget.pos.y - Math.sin(strikeTarget.facing) * offset,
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

  const pad = Math.max(12, hero.radius);
  const blinkDest: Vec2 = {
    x: clamp(rawDest.x, pad, Math.max(pad, mapWidth - pad)),
    y: clamp(rawDest.y, pad, Math.max(pad, mapHeight - pad)),
  };

  if (!strikeTarget) {
    return {
      canCast: true,
      blockedByRoot: false,
      blinkDest,
      snappedTargetId: null,
      triggersBurst: false,
      totalExpectedDamage: 0,
      canKillForReset: false,
    };
  }

  const inStrikeRange =
    Math.hypot(strikeTarget.pos.x - blinkDest.x, strikeTarget.pos.y - blinkDest.y) <=
    NIGHTSWALLOW_W_STRIKE_RADIUS + strikeTarget.radius;
  const wasMarked = strikeTarget.statuses.some(
    (s) => s.kind === 'mark' && s.sourceId === hero.id && s.remainingTicks > 0,
  );
  const triggersBurst = inStrikeRange && (wasMarked || isHeroBehindTarget(blinkDest, strikeTarget));
  if (!triggersBurst) {
    return {
      canCast: true,
      blockedByRoot: false,
      blinkDest,
      snappedTargetId: strikeTarget.id,
      triggersBurst: false,
      totalExpectedDamage: 0,
      canKillForReset: false,
    };
  }

  const idx = clamp(rank - 1, 0, skill.maxRank - 1);
  const ignoredMr = Math.max(0, strikeTarget.magicResist * NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO);
  const passiveExpected = estimateMitigatedDamage(
    computeFeatherPassiveDamage(hero),
    'magic',
    strikeTarget,
    0,
    Math.max(0, magicPen) + ignoredMr,
    blinkDest,
  );
  const bonusBurst =
    (skill.baseValues[idx] ?? 65) +
    (skill.adRatio ?? 0.5) * hero.attackDamage +
    (skill.apRatio ?? 0.45) * hero.abilityPower;
  const burstExpected = estimateMitigatedDamage(
    bonusBurst,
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
    blinkDest,
    snappedTargetId: strikeTarget.id,
    triggersBurst: true,
    totalExpectedDamage,
    canKillForReset: effectiveHp > 0 && totalExpectedDamage >= effectiveHp,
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
    NIGHTSWALLOW_PASSIVE_AD_RATIO * hero.attackDamage +
    NIGHTSWALLOW_PASSIVE_AP_RATIO * hero.abilityPower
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
    damage,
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

function getUltimateTargetPriority(u: UnitState): number {
  if (u.kind === 'boss') return 5;
  if (u.kind === 'beast') return 4.5;
  if (u.minionArchetype === 'elite') return 4;
  if (u.minionArchetype === 'healer') return 3;
  if (u.minionArchetype === 'bomber') return 2;
  return 1;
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

  const candidates = ctx
    .getUnitsInRadius(hero.pos, NIGHTSWALLOW_R_RANGE + 48)
    .filter(
      (u) =>
        isUnitLiving(u) &&
        u.team !== hero.team &&
        Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
          NIGHTSWALLOW_R_RANGE + u.radius,
    );
  if (candidates.length === 0) {
    return undefined;
  }

  if (isValidVec2(targetPos)) {
    candidates.sort((a, b) => {
      const da = Math.hypot(a.pos.x - targetPos.x, a.pos.y - targetPos.y);
      const db = Math.hypot(b.pos.x - targetPos.x, b.pos.y - targetPos.y);
      if (Math.abs(da - db) > 1e-4) return da - db;
      return a.id - b.id;
    });
    return candidates[0];
  }

  candidates.sort((a, b) => {
    const priDiff = getUltimateTargetPriority(b) - getUltimateTargetPriority(a);
    if (priDiff !== 0) return priDiff;
    const hpRatioDiff = a.hp / Math.max(1, a.maxHp) - b.hp / Math.max(1, b.maxHp);
    if (Math.abs(hpRatioDiff) > 1e-4) return hpRatioDiff;
    return a.id - b.id;
  });
  return candidates[0];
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
      // 双燕穿云：两柄交错飞刃于 360 码内目标点交汇，交汇区 85 码 +65% 撕裂伤与 35% 减速 2 秒
      let aimPoint: Vec2;
      if (safeTargetPos) {
        const dx = safeTargetPos.x - hero.pos.x;
        const dy = safeTargetPos.y - hero.pos.y;
        const dist = Math.hypot(dx, dy);
        if (dist > NIGHTSWALLOW_Q_RANGE) {
          aimPoint = {
            x: hero.pos.x + (dx / dist) * NIGHTSWALLOW_Q_RANGE,
            y: hero.pos.y + (dy / dist) * NIGHTSWALLOW_Q_RANGE,
          };
        } else if (dist > 1e-4) {
          aimPoint = { x: safeTargetPos.x, y: safeTargetPos.y };
        } else {
          const dirFallback = normalizeDir(0, 0, hero.facing);
          aimPoint = {
            x: hero.pos.x + dirFallback.x * (NIGHTSWALLOW_Q_RANGE * 0.65),
            y: hero.pos.y + dirFallback.y * (NIGHTSWALLOW_Q_RANGE * 0.65),
          };
        }
      } else {
        const nearest = ctx
          .getUnitsInRadius(hero.pos, NIGHTSWALLOW_Q_RANGE)
          .filter((u) => isUnitLiving(u) && u.team !== hero.team)
          .sort((a, b) => {
            const da = Math.hypot(a.pos.x - hero.pos.x, a.pos.y - hero.pos.y);
            const db = Math.hypot(b.pos.x - hero.pos.x, b.pos.y - hero.pos.y);
            if (Math.abs(da - db) > 1e-4) return da - db;
            return a.id - b.id;
          })[0];
        const dirFallback = normalizeDir(0, 0, hero.facing);
        aimPoint = nearest
          ? { x: nearest.pos.x, y: nearest.pos.y }
          : {
              x: hero.pos.x + dirFallback.x * (NIGHTSWALLOW_Q_RANGE * 0.75),
              y: hero.pos.y + dirFallback.y * (NIGHTSWALLOW_Q_RANGE * 0.75),
            };
      }

      const dir = normalizeDir(aimPoint.x - hero.pos.x, aimPoint.y - hero.pos.y, hero.facing);
      hero.facing = Math.atan2(dir.y, dir.x);
      hero.mana = Math.max(0, hero.mana - manaCost);
      setSkillCooldown(hero, 'Q', cdTicks);
      state.lastCombatTick = ctx.world.tick;

      const baseDamage = (skill.baseValues[idx] ?? 70) + (skill.adRatio ?? 0.7) * hero.attackDamage;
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
        .filter((u) => isUnitLiving(u) && u.team !== hero.team)
        .sort((a, b) => a.id - b.id);

      let doubleHits = 0;
      for (const enemy of enemies) {
        const distToConverge = Math.hypot(enemy.pos.x - aimPoint.x, enemy.pos.y - aimPoint.y);
        const inConverge = distToConverge <= NIGHTSWALLOW_Q_CONVERGE_RADIUS + enemy.radius;
        const { dist: segDist } = distancePointToSegment(enemy.pos, hero.pos, aimPoint);
        const inCorridor = segDist <= NIGHTSWALLOW_Q_CORRIDOR_HALF_WIDTH + enemy.radius;

        if (!inConverge && !inCorridor) {
          continue;
        }

        if (inConverge) {
          doubleHits += 1;
          ctx.applyStatus(enemy.id, {
            kind: 'slow',
            sourceId: hero.id,
            remainingTicks: NIGHTSWALLOW_Q_SLOW_TICKS,
            magnitude: NIGHTSWALLOW_Q_SLOW_MAGNITUDE,
          });
        }

        ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: inConverge ? doubleDamage : baseDamage,
          damageType: 'physical',
          armorPen,
          sourceKind: 'skill',
        });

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
      // 掠影步（F）：定身禁放；瞬步至 320 码内目标点或敌军身后，获 2.5s +25% 移速 +30% 攻速，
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

      let strikeTarget: UnitState | undefined;
      if (targetId !== undefined) {
        const direct = ctx.getUnit(targetId);
        if (
          direct &&
          isUnitLiving(direct) &&
          direct.team !== hero.team &&
          Math.hypot(direct.pos.x - hero.pos.x, direct.pos.y - hero.pos.y) <=
            NIGHTSWALLOW_W_RANGE + direct.radius
        ) {
          strikeTarget = direct;
        }
      }
      if (!strikeTarget) {
        const nearDesired = ctx
          .getUnitsInRadius(desiredPoint, NIGHTSWALLOW_W_STRIKE_RADIUS)
          .filter((u) => isUnitLiving(u) && u.team !== hero.team)
          .sort((a, b) => {
            const da = Math.hypot(a.pos.x - desiredPoint.x, a.pos.y - desiredPoint.y);
            const db = Math.hypot(b.pos.x - desiredPoint.x, b.pos.y - desiredPoint.y);
            if (Math.abs(da - db) > 1e-4) return da - db;
            return a.id - b.id;
          })[0];
        if (nearDesired) {
          strikeTarget = nearDesired;
        }
      }

      let blinkDest = desiredPoint;
      if (strikeTarget) {
        const offset = strikeTarget.radius + hero.radius + 10;
        const behindPoint: Vec2 = {
          x: strikeTarget.pos.x - Math.cos(strikeTarget.facing) * offset,
          y: strikeTarget.pos.y - Math.sin(strikeTarget.facing) * offset,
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
      if (
        strikeTarget &&
        isUnitLiving(strikeTarget) &&
        Math.hypot(strikeTarget.pos.x - hero.pos.x, strikeTarget.pos.y - hero.pos.y) <=
          NIGHTSWALLOW_W_STRIKE_RADIUS + strikeTarget.radius
      ) {
        const wasMarked = isTargetMarkedByNightswallow(
          state,
          hero.id,
          strikeTarget,
          ctx.world.tick,
        );
        const isBehind = isHeroBehindTarget(hero.pos, strikeTarget);
        if (wasMarked || isBehind) {
          state.lastCombatTick = ctx.world.tick;
          triggerFeatherPassiveProc(ctx, hero, strikeTarget, state, magicPen);
          if (isUnitLiving(strikeTarget)) {
            const bonusBurst =
              (skill.baseValues[idx] ?? 65) +
              (skill.adRatio ?? 0.5) * hero.attackDamage +
              (skill.apRatio ?? 0.45) * hero.abilityPower;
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
      // 暗羽幕：1.5s 55% 闪避减伤 + 30% 移速，震击 180 码内敌军造成魔伤并沉默 1.0/1.4 秒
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
      const damage = (skill.baseValues[idx] ?? 60) + (skill.apRatio ?? 0.5) * hero.abilityPower;
      const enemies = ctx
        .getUnitsInRadius(hero.pos, NIGHTSWALLOW_E_RADIUS + 48)
        .filter(
          (u) =>
            isUnitLiving(u) &&
            u.team !== hero.team &&
            Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <=
              NIGHTSWALLOW_E_RADIUS + u.radius,
        )
        .sort((a, b) => a.id - b.id);

      let silenceCount = 0;
      for (const enemy of enemies) {
        ctx.applyStatus(enemy.id, {
          kind: 'silence',
          sourceId: hero.id,
          remainingTicks: silenceTicks,
          magnitude: 1,
        });
        silenceCount += 1;

        ctx.applyDamage({
          sourceId: hero.id,
          targetId: enemy.id,
          amount: damage,
          damageType: 'magic',
          magicPen,
          sourceKind: 'skill',
        });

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

      // Lv12 (Rank 2): 0.8s stun
      const isRank2 = rank >= 2;
      if (isRank2 && isUnitLiving(target)) {
        ctx.applyStatus(target.id, {
          kind: 'stun',
          sourceId: hero.id,
          remainingTicks: NIGHTSWALLOW_R_LV12_STUN_TICKS,
          magnitude: 1,
        });
      }

      const totalBase = (skill.baseValues[idx] ?? 260) + (skill.adRatio ?? 1.25) * hero.attackDamage;
      const strike1Amt = totalBase * 0.3;
      const strike2Amt = totalBase * 0.3;
      const strike3BaseAmt = totalBase * 0.4;
      const executeRatio =
        NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[idx] ?? NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[0]!;
      const bossCap =
        NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[idx] ?? NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS[0]!;

      let overkillDamage = 0;

      // Strike 1 + guaranteed「衔羽破绽」proc if ready (marks target before lethal check)
      if (isUnitLiving(target)) {
        const prePassiveEffectiveHp = Math.max(0, target.hp) + Math.max(0, target.shield);
        if (state.featherReady) {
          const { expectedMitigated } = triggerFeatherPassiveProc(ctx, hero, target, state, magicPen);
          if (!target.alive) {
            overkillDamage = Math.max(0, expectedMitigated - prePassiveEffectiveHp);
          }
        } else {
          applyFeatherMark(ctx, hero, target, state);
        }

        if (isUnitLiving(target)) {
          const strikeOrigin = { x: hero.pos.x, y: hero.pos.y };
          const preStrikeHp = Math.max(0, target.hp) + Math.max(0, target.shield);
          const expectedMitigated = estimateMitigatedDamage(
            strike1Amt,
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
        const preStrikeHp = Math.max(0, target.hp) + Math.max(0, target.shield);
        const expectedMitigated = estimateMitigatedDamage(
          strike2Amt,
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
        const preStrikeHp = Math.max(0, target.hp) + Math.max(0, target.shield);
        const missingHp = Math.max(0, target.maxHp - target.hp);
        let executeBonus = missingHp * executeRatio;
        if (target.kind === 'boss' || target.kind === 'beast') {
          executeBonus = Math.min(executeBonus, bossCap);
        }
        const strike3Total = strike3BaseAmt + executeBonus;
        const expectedMitigated = estimateMitigatedDamage(
          strike3Total,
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
                Math.hypot(u.pos.x - targetDeathPos.x, u.pos.y - targetDeathPos.y) <=
                  NIGHTSWALLOW_R_SPLASH_RADIUS + u.radius,
            )
            .sort((a, b) => a.id - b.id);
          // overkillDamage 已在主目标上算完抗性与减伤，溅射改走真实伤害避免二次吃甲
          for (const splashEnemy of splashTargets) {
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: splashEnemy.id,
              amount: overkillDamage,
              damageType: 'true',
              sourceKind: 'skill',
              originPos: targetDeathPos,
            });
            if (!splashEnemy.alive) {
              onNightswallowKill(ctx, hero, splashEnemy, state);
            }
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
      ctx.emitEvent({
        type: 'skill_cast',
        tick: ctx.world.tick,
        heroId: hero.id,
        slot: 'R',
        pos: startPos,
        targetPos: targetDeathPos,
      });
      return true;
    }
  }
}
