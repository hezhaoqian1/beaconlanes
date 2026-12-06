import { FINISHED_ITEMS, getItemDefinition } from '../../data/items';
import {
  SIM_TICK_RATE,
  type DamageSourceKind,
  type DamageType,
  type EntityId,
  type SimContext,
  type StatusEffect,
  type StatusEffectKind,
  type UnitState,
} from '../contracts';
import { shouldSkipDormantNeutralBeast } from '../heroes/beastGuard';
import { STEADY_MARCH_SLOW_REDUCTION } from './stats';

// ── 1. 破城重剑 breaker_greatsword (`siege_breaker`「破垒」) ──────────
export const SIEGE_BREAKER_BONUS_DAMAGE_RATIO = 0.2;
/** 与核心层 `BEAST_BUFF_DAMAGE_MULT`（beasts.ts）对齐，用于抵消后置比例真伤被 `SimWorld.applyDamage` 二次乘算。 */
const BEAST_BUFF_DAMAGE_MULT = 1.18;

// ── 2. 追风反曲弓 gale_recurve (`triple_volley`「连矢」) ────────────────
export const TRIPLE_VOLLEY_HIT_INTERVAL = 3;
export const TRIPLE_VOLLEY_CURRENT_HP_RATIO = 0.04;
/** 避免高血精英、攻城车、首领与夜幕巨兽被高攻速射手百分比当前生命瞬融的统一单次上限（保留既有导出名兼容）。 */
export const TRIPLE_VOLLEY_BOSS_DAMAGE_CAP = 85;

// ── 3. 暗夜穿云刺 night_stiletto (`ambush_edge`「绝影」) ──────────────
export const AMBUSH_EDGE_HP_THRESHOLD = 0.7;
export const AMBUSH_EDGE_BONUS_DAMAGE_RATIO = 0.15;
export const AMBUSH_EDGE_COOLDOWN_SECONDS = 6;
export const AMBUSH_EDGE_COOLDOWN_TICKS = AMBUSH_EDGE_COOLDOWN_SECONDS * SIM_TICK_RATE;

// ── 4. 破界星棱 void_prism (`shatter_resist`「蚀甲星光」) ─────────────
export const SHATTER_RESIST_MR_SHRED_RATIO = 0.15;
export const SHATTER_RESIST_DURATION_SECONDS = 3;
export const SHATTER_RESIST_DURATION_TICKS = SHATTER_RESIST_DURATION_SECONDS * SIM_TICK_RATE;

// ── 5. 编年星典 chronicle_codex (`spellblade_verse`「连章」) ──────────
export const SPELLBLADE_VERSE_BASE_DAMAGE = 25;
export const SPELLBLADE_VERSE_AP_RATIO = 0.25;
export const SPELLBLADE_VERSE_COOLDOWN_SECONDS = 2;
export const SPELLBLADE_VERSE_COOLDOWN_TICKS =
  SPELLBLADE_VERSE_COOLDOWN_SECONDS * SIM_TICK_RATE;

// ── 6. 烽火祝祷炉 beacon_censer (`ember_blessing`「薪火相传」) ────────
export const EMBER_BLESSING_HEAL_SHIELD_BONUS = 0.22;
/** 对防御塔护盾增幅减半（+11%），且攻速加成仅作用于友方英雄与小兵，防止灯语者护塔三叠超模。 */
export const EMBER_BLESSING_TOWER_SHIELD_BONUS = 0.11;
export const EMBER_BLESSING_ATTACK_SPEED_BUFF = 0.12;
export const EMBER_BLESSING_DURATION_SECONDS = 3;
export const EMBER_BLESSING_DURATION_TICKS =
  EMBER_BLESSING_DURATION_SECONDS * SIM_TICK_RATE;

// ── 7. 烽垣重铠 fortress_cuirass (`iron_thorns`「铁壁反震」) ──────────
export const IRON_THORNS_BASE_DAMAGE = 14;
export const IRON_THORNS_MAX_HP_RATIO = 0.015;
export const IRON_THORNS_AS_SLOW_RATIO = 0.15;
export const IRON_THORNS_AS_SLOW_DURATION_SECONDS = 2;
export const IRON_THORNS_AS_SLOW_DURATION_TICKS =
  IRON_THORNS_AS_SLOW_DURATION_SECONDS * SIM_TICK_RATE;
/** 与 SimWorld 英雄/小兵近战判定对齐的近战最大攻击射程（像素）。 */
export const IRON_THORNS_MELEE_MAX_RANGE = 130;
/** 对同一攻击者的短内置冷却，防高频反伤循环（0.25s = 15 ticks）。 */
export const IRON_THORNS_COOLDOWN_TICKS = 15;
const MIN_EFFECTIVE_ATTACK_SPEED_FLOOR = 0.1;

// ── 8. 星磐卫盾 bastion_aegis (`lifeline_bastion`「镇岳」) ────────────
export const LIFELINE_BASTION_HP_THRESHOLD = 0.35;
export const LIFELINE_BASTION_SHIELD_BASE = 220;
export const LIFELINE_BASTION_SHIELD_HP_RATIO = 0.18;
export const LIFELINE_BASTION_DURATION_SECONDS = 4;
export const LIFELINE_BASTION_DURATION_TICKS =
  LIFELINE_BASTION_DURATION_SECONDS * SIM_TICK_RATE;
export const LIFELINE_BASTION_COOLDOWN_SECONDS = 35;
export const LIFELINE_BASTION_COOLDOWN_TICKS =
  LIFELINE_BASTION_COOLDOWN_SECONDS * SIM_TICK_RATE;

// ── 9. 坚韧战袍 warden_mantle (`unyielding_mend`「不屈」) ─────────────
export const UNYIELDING_MEND_HEAL_HP_RATIO = 0.06;
export const UNYIELDING_MEND_HEAVY_HIT_HP_RATIO = 0.12;
export const UNYIELDING_MEND_COOLDOWN_SECONDS = 8;
export const UNYIELDING_MEND_COOLDOWN_TICKS =
  UNYIELDING_MEND_COOLDOWN_SECONDS * SIM_TICK_RATE;
export const UNYIELDING_MEND_CC_KINDS: ReadonlySet<StatusEffectKind> = new Set<StatusEffectKind>([
  'stun',
  'root',
  'slow',
  'silence',
  'taunt',
]);

// ── 10. 余烬暖心甲 ember_heart (`cinder_aura`「燃血」) ────────────────
export const CINDER_AURA_RADIUS = 165;
export const CINDER_AURA_INTERVAL_TICKS = SIM_TICK_RATE;
export const CINDER_AURA_BASE_DPS = 10;
export const CINDER_AURA_MAX_HP_RATIO = 0.01;

// ── 11. 烽火传令号 beacon_horn (`rally_aura`「驰援光环」) ─────────────
export const RALLY_AURA_ALLY_RADIUS = 320;
export const RALLY_AURA_ALLY_MOVE_SPEED_BONUS = 20;
export const RALLY_AURA_TOWER_RADIUS = 260;
export const RALLY_AURA_TOWER_ATTACK_SPEED_BUFF = 0.12;
export const RALLY_AURA_STATUS_DURATION_TICKS = 10;
const MAX_HASTE_MAGNITUDE = 1.5;

/** 由本模块（运行时战斗/光环/状态钩子）驱动的 12 个成品装备唯一被动 ID（11 件实战被动 + 磐步铁靴 `steady_march` 减速削弱）。 */
export const RUNTIME_ITEM_PASSIVE_IDS: ReadonlySet<string> = new Set([
  'siege_breaker',
  'triple_volley',
  'ambush_edge',
  'shatter_resist',
  'spellblade_verse',
  'ember_blessing',
  'iron_thorns',
  'lifeline_bastion',
  'unyielding_mend',
  'cinder_aura',
  'rally_aura',
  'steady_march',
]);

/** 全部 16 件成品装备唯一被动 ID（5 件 stats.ts 属性被动 + 11 件 passives.ts 实战被动）。 */
export const ALL_IMPLEMENTED_ITEM_PASSIVE_IDS: ReadonlySet<string> = new Set(
  FINISHED_ITEMS.map((item) => item.passiveId).filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  ),
);

const RANGED_MINION_ARCHETYPES: ReadonlySet<string> = new Set([
  'ranged',
  'siege',
  'flying',
  'healer',
]);

export interface HeroItemPassiveState {
  tripleVolleyHits: number;
  ambushNextReadyTick: number;
  spellbladeReady: boolean;
  spellbladeNextReadyTick: number;
  ironThornsNextReadyByAttacker: Map<EntityId, number>;
  lifelineNextReadyTick: number;
  lifelineShieldStatusId: string | null;
  unyieldingMendNextReadyTick: number;
  seenCcStatusIds: Set<string>;
  seenSlowStatusIds: Set<string>;
  cinderNextPulseTick: number;
}

export interface AttackSpeedSlowEntry {
  originalAs: number;
  expectedReducedAs: number;
  appliedDelta: number;
  expiresTick: number;
}

export interface ShatterResistFallbackEntry {
  readonly sourceId: EntityId;
  readonly magnitude: number;
  readonly expireTick: number;
}

export interface ItemPassivesRuntimeState {
  readonly perHero: Map<EntityId, HeroItemPassiveState>;
  /** 全局非叠加魔抗削弱状态 ID 追踪（`shatter_resist`）。 */
  readonly shatterResistStatusByTarget: Map<EntityId, string>;
  /** 强魔抗削弱（如织路师 R 25%）提前到期时的 `shatter_resist` 15% 降级接管队列，防止 3 秒装备被动被静默吞掉。 */
  readonly shatterResistFallbackByTarget: Map<EntityId, ShatterResistFallbackEntry>;
  /** 全局非叠加受助攻速增益状态 ID 追踪（`ember_blessing`）。 */
  readonly emberBlessingAsStatusByTarget: Map<EntityId, string>;
  /** 全局非叠加攻击者攻速降低追踪（`iron_thorns`）。 */
  readonly attackSpeedSlows: Map<EntityId, AttackSpeedSlowEntry>;
  /** 全局非叠加友军移速光环状态 ID 追踪（`rally_aura`）。 */
  readonly rallyAllyHasteStatusByTarget: Map<EntityId, string>;
  /** 全局非叠加防御塔攻速光环状态 ID 追踪（`rally_aura`）。 */
  readonly rallyTowerAsStatusByTarget: Map<EntityId, string>;
  /** 上次快照时仍持有护盾的敌方单位护盾总量，确保击破护盾当击准确触发 `siege_breaker` 并精确反推 `ambush_edge` 受击前血量。 */
  readonly knownShieldAmounts: Map<EntityId, number>;
  lastGlobalMaintenanceTick: number;
  lastShatterFallbackTick: number;
  lastShieldScanTick: number;
}

/** 供战中技能栏 HUD 展示的装备被动只读遥测快照（零副作用、零状态写入）。 */
export interface ItemPassivesHudSnapshot {
  readonly hasLifelineBastion: boolean;
  readonly lifelineReady: boolean;
  readonly lifelineCooldownRemainingSeconds: number;
  readonly hasUnyieldingMend: boolean;
  readonly unyieldingReady: boolean;
  readonly unyieldingCooldownRemainingSeconds: number;
  readonly hasSpellbladeVerse: boolean;
  readonly spellbladeReady: boolean;
  readonly spellbladeCooldownRemainingSeconds: number;
  readonly hasTripleVolley: boolean;
  readonly tripleVolleyHits: number;
  readonly tripleVolleyInterval: number;
  readonly hasAmbushEdge: boolean;
  readonly ambushReady: boolean;
  readonly ambushCooldownRemainingSeconds: number;
}

function computeRemainingCooldownSeconds(nextReadyTick: number | undefined, nowTick: number): number {
  if (
    typeof nextReadyTick !== 'number' ||
    !Number.isFinite(nextReadyTick) ||
    !Number.isFinite(nowTick) ||
    nextReadyTick <= nowTick
  ) {
    return 0;
  }
  return (nextReadyTick - nowTick) / SIM_TICK_RATE;
}

/**
 * 纯只读导出指定英雄已装备核心冷却/计数型成品被动的实时状态（星磐卫盾、坚韧战袍、编年星典、追风反曲弓、暗夜穿云刺）。
 */
export function snapshotHeroItemPassives(
  hero: Pick<UnitState, 'id' | 'items' | 'alive'> | undefined,
  state: ItemPassivesRuntimeState,
  currentTick: number,
): ItemPassivesHudSnapshot {
  if (!hero) {
    return {
      hasLifelineBastion: false,
      lifelineReady: false,
      lifelineCooldownRemainingSeconds: 0,
      hasUnyieldingMend: false,
      unyieldingReady: false,
      unyieldingCooldownRemainingSeconds: 0,
      hasSpellbladeVerse: false,
      spellbladeReady: false,
      spellbladeCooldownRemainingSeconds: 0,
      hasTripleVolley: false,
      tripleVolleyHits: 0,
      tripleVolleyInterval: TRIPLE_VOLLEY_HIT_INTERVAL,
      hasAmbushEdge: false,
      ambushReady: false,
      ambushCooldownRemainingSeconds: 0,
    };
  }

  const nowTick = Number.isFinite(currentTick) ? currentTick : 0;
  const heroState = state.perHero.get(hero.id);
  const alive = Boolean(hero.alive);

  const hasLifelineBastion = heroHasItemPassive(hero, 'lifeline_bastion');
  const lifelineCooldownRemainingSeconds = hasLifelineBastion
    ? computeRemainingCooldownSeconds(heroState?.lifelineNextReadyTick, nowTick)
    : 0;

  const hasUnyieldingMend = heroHasItemPassive(hero, 'unyielding_mend');
  const unyieldingCooldownRemainingSeconds = hasUnyieldingMend
    ? computeRemainingCooldownSeconds(heroState?.unyieldingMendNextReadyTick, nowTick)
    : 0;

  const hasSpellbladeVerse = heroHasItemPassive(hero, 'spellblade_verse');
  const spellbladeCooldownRemainingSeconds = hasSpellbladeVerse
    ? computeRemainingCooldownSeconds(heroState?.spellbladeNextReadyTick, nowTick)
    : 0;
  const spellbladeReady = hasSpellbladeVerse && alive && Boolean(heroState?.spellbladeReady);

  const hasTripleVolley = heroHasItemPassive(hero, 'triple_volley');
  const rawVolleyHits = hasTripleVolley && alive ? (heroState?.tripleVolleyHits ?? 0) : 0;
  const tripleVolleyHits = Math.max(0, Math.min(TRIPLE_VOLLEY_HIT_INTERVAL - 1, Math.floor(rawVolleyHits)));

  const hasAmbushEdge = heroHasItemPassive(hero, 'ambush_edge');
  const ambushCooldownRemainingSeconds = hasAmbushEdge
    ? computeRemainingCooldownSeconds(heroState?.ambushNextReadyTick, nowTick)
    : 0;

  return {
    hasLifelineBastion,
    lifelineReady: hasLifelineBastion && lifelineCooldownRemainingSeconds <= 0,
    lifelineCooldownRemainingSeconds,
    hasUnyieldingMend,
    unyieldingReady: hasUnyieldingMend && unyieldingCooldownRemainingSeconds <= 0,
    unyieldingCooldownRemainingSeconds,
    hasSpellbladeVerse,
    spellbladeReady,
    spellbladeCooldownRemainingSeconds,
    hasTripleVolley,
    tripleVolleyHits,
    tripleVolleyInterval: TRIPLE_VOLLEY_HIT_INTERVAL,
    hasAmbushEdge,
    ambushReady: hasAmbushEdge && ambushCooldownRemainingSeconds <= 0,
    ambushCooldownRemainingSeconds,
  };
}

export interface ItemDamageDealtOptions {
  readonly armorPen: number;
  readonly magicPen: number;
  /** 在其他钩子修改目标护盾前采样的护盾状态。 */
  readonly targetHadShield?: boolean;
  /** 在其他钩子修改目标生命前采样的生命比例。 */
  readonly targetHpRatio?: number;
}

export interface ItemDamageTakenOptions {
  readonly magicPen: number;
  /** 仅允许非装备反伤触发 `iron_thorns`，杜绝双反甲循环反弹。 */
  readonly allowThornsReflect: boolean;
  /** 本次受击伤害类型；`iron_thorns` 仅对 `physical` 近战伤害触发，排除法术爆发、灼烧/焦土 DoT 与自爆兵魔伤。 */
  readonly damageType?: DamageType;
}

export function createItemPassivesRuntimeState(): ItemPassivesRuntimeState {
  return {
    perHero: new Map(),
    shatterResistStatusByTarget: new Map(),
    shatterResistFallbackByTarget: new Map(),
    emberBlessingAsStatusByTarget: new Map(),
    attackSpeedSlows: new Map(),
    rallyAllyHasteStatusByTarget: new Map(),
    rallyTowerAsStatusByTarget: new Map(),
    knownShieldAmounts: new Map(),
    lastGlobalMaintenanceTick: Number.NEGATIVE_INFINITY,
    lastShatterFallbackTick: Number.NEGATIVE_INFINITY,
    lastShieldScanTick: Number.NEGATIVE_INFINITY,
  };
}

export function resetItemPassivesRuntimeState(state: ItemPassivesRuntimeState): void {
  state.perHero.clear();
  state.shatterResistStatusByTarget.clear();
  state.shatterResistFallbackByTarget.clear();
  state.emberBlessingAsStatusByTarget.clear();
  state.attackSpeedSlows.clear();
  state.rallyAllyHasteStatusByTarget.clear();
  state.rallyTowerAsStatusByTarget.clear();
  state.knownShieldAmounts.clear();
  state.lastGlobalMaintenanceTick = Number.NEGATIVE_INFINITY;
  state.lastShatterFallbackTick = Number.NEGATIVE_INFINITY;
  state.lastShieldScanTick = Number.NEGATIVE_INFINITY;
}

function createHeroItemPassiveState(): HeroItemPassiveState {
  return {
    tripleVolleyHits: 0,
    ambushNextReadyTick: Number.NEGATIVE_INFINITY,
    spellbladeReady: false,
    spellbladeNextReadyTick: Number.NEGATIVE_INFINITY,
    ironThornsNextReadyByAttacker: new Map(),
    lifelineNextReadyTick: Number.NEGATIVE_INFINITY,
    lifelineShieldStatusId: null,
    unyieldingMendNextReadyTick: Number.NEGATIVE_INFINITY,
    seenCcStatusIds: new Set(),
    seenSlowStatusIds: new Set(),
    cinderNextPulseTick: Number.NEGATIVE_INFINITY,
  };
}

function getOrCreateHeroState(
  state: ItemPassivesRuntimeState,
  heroId: EntityId,
): HeroItemPassiveState {
  let heroState = state.perHero.get(heroId);
  if (!heroState) {
    heroState = createHeroItemPassiveState();
    state.perHero.set(heroId, heroState);
  }
  return heroState;
}

function isUnitLiving(unit: UnitState): boolean {
  return unit.alive && Number.isFinite(unit.hp) && unit.hp > 0;
}

function safeNonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function getTotalShieldAmount(unit: Pick<UnitState, 'shield' | 'statuses'>): number {
  let statusSum = 0;
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const st = unit.statuses[i];
    if (
      st &&
      st.kind === 'shield' &&
      st.remainingTicks > 0 &&
      Number.isFinite(st.magnitude) &&
      st.magnitude > 0
    ) {
      statusSum += st.magnitude;
    }
  }
  const cachedShield = Number.isFinite(unit.shield) && unit.shield > 0 ? unit.shield : 0;
  return Math.max(statusSum, cachedShield);
}

export function hasActiveShield(unit: Pick<UnitState, 'shield' | 'statuses'>): boolean {
  return getTotalShieldAmount(unit) > 0;
}

/**
 * 根据受击前缓存护盾量、受击后剩余护盾与总伤害 `damageAmount`（`hpDamage + shieldAbsorbed`），
 * 精确反推目标受击前生命值比例（严格对齐 `applyShieldAndHpDamage` 先扣盾后扣血规则）：
 * - 若受击后仍有护盾（`curShield > 0`），说明本击全部被护盾吸收，损血为 0，直接返回 `curHp / maxHp`；
 * - 若护盾被击破或本无护盾（`curShield === 0`），实际生命损血为 `max(0, damageAmount - prevTrackedShield)`，
 *   既避免残血破盾虚高血线误触发 `ambush_edge`，又确保满血带薄盾首领吃爆发破盾时正确触发。
 */
export function estimatePreHitTargetHpRatio(
  target: Pick<UnitState, 'hp' | 'maxHp' | 'shield' | 'statuses'>,
  damageAmount: number,
  prevTrackedShield: number,
): number {
  const maxHp = safeNonNegative(target.maxHp);
  if (maxHp <= 0) {
    return 0;
  }
  const curHp = safeNonNegative(target.hp);
  const curShield = getTotalShieldAmount(target);
  if (curShield > 0) {
    return Math.min(1, curHp / maxHp);
  }
  const safePrevShield = safeNonNegative(prevTrackedShield);
  const safeAmount = safeNonNegative(damageAmount);
  const hpLost = Math.max(0, safeAmount - safePrevShield);
  return Math.min(1, (curHp + hpLost) / maxHp);
}

/** 检查英雄是否持有指定唯一装备被动（同名装备多件只按单件生效）。 */
export function heroHasItemPassive(
  hero: Pick<UnitState, 'items'>,
  passiveId: string,
): boolean {
  const items = hero.items;
  if (!items || items.length === 0) {
    return false;
  }
  for (let i = 0; i < items.length; i += 1) {
    const def = getItemDefinition(items[i]!);
    if (def?.passiveId === passiveId) {
      return true;
    }
  }
  return false;
}

/** 快速判定英雄背包中是否存在至少一件由本模块驱动的成品被动（无装备零分配早退）。 */
export function hasAnyRuntimeItemPassive(hero: Pick<UnitState, 'items'>): boolean {
  const items = hero.items;
  if (!items || items.length === 0) {
    return false;
  }
  for (let i = 0; i < items.length; i += 1) {
    const passiveId = getItemDefinition(items[i]!)?.passiveId;
    if (passiveId && RUNTIME_ITEM_PASSIVE_IDS.has(passiveId)) {
      return true;
    }
  }
  return false;
}

function recomputeUnitShieldLocal(unit: UnitState): void {
  let total = 0;
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const st = unit.statuses[i];
    if (
      st &&
      st.kind === 'shield' &&
      st.remainingTicks > 0 &&
      Number.isFinite(st.magnitude) &&
      st.magnitude > 0
    ) {
      total += st.magnitude;
    }
  }
  unit.shield = total;
}

/**
 * 原地刷新或新建由追踪 Map 管理的唯一状态，防止多帧光环或重复触发叠出多条同名状态。
 * 当 `adoptSameSource` 为 true 且追踪 Map 尚未登记（或旧记录已失效）时，回退复用目标上已存在的同源活动同类状态，
 * 避免英雄技能先挂减抗、中途购入装备后再命中叠出两条同源状态（绝不干扰异源状态）。
 */
function upsertTrackedMapStatus(
  ctx: SimContext,
  unit: UnitState,
  map: Map<EntityId, string>,
  kind: StatusEffectKind,
  sourceId: EntityId,
  durationTicks: number,
  magnitude: number,
  replaceMagnitude: boolean = false,
  adoptSameSource: boolean = false,
): void {
  if (!isUnitLiving(unit) || !Number.isFinite(durationTicks) || durationTicks <= 0) {
    return;
  }
  if (!Number.isFinite(magnitude) || magnitude <= 0) {
    return;
  }
  const roundedDuration = Math.round(durationTicks);
  if (roundedDuration <= 0) {
    return;
  }

  const existingId = map.get(unit.id);
  let existing: StatusEffect | undefined;
  if (existingId) {
    existing = unit.statuses.find(
      (s) => s.id === existingId && s.kind === kind && s.remainingTicks > 0,
    );
    if (!existing) {
      map.delete(unit.id);
    }
  }
  if (!existing && adoptSameSource) {
    existing = unit.statuses.find(
      (s) => s.kind === kind && s.sourceId === sourceId && s.remainingTicks > 0,
    );
    if (existing) {
      map.set(unit.id, existing.id);
    }
  }
  if (existing) {
    const prevMag = safeNonNegative(existing.magnitude);
    if (!Number.isFinite(existing.remainingTicks)) {
      existing.remainingTicks = roundedDuration;
    }
    if (replaceMagnitude || magnitude >= prevMag - 1e-6) {
      existing.remainingTicks = Math.max(
        safeNonNegative(existing.remainingTicks),
        roundedDuration,
      );
      existing.magnitude = replaceMagnitude
        ? magnitude
        : Math.max(prevMag, magnitude);
      if (adoptSameSource) {
        existing.sourceId = sourceId;
      }
    }
    if (kind === 'shield') {
      recomputeUnitShieldLocal(unit);
    }
    return;
  }

  const prevLen = unit.statuses.length;
  ctx.applyStatus(unit.id, {
    kind,
    sourceId,
    remainingTicks: roundedDuration,
    magnitude,
  });
  for (let i = unit.statuses.length - 1; i >= prevLen; i -= 1) {
    const added = unit.statuses[i];
    if (added && added.kind === kind && added.sourceId === sourceId) {
      map.set(unit.id, added.id);
      return;
    }
  }
}

function upsertSingleTrackedShield(
  ctx: SimContext,
  unit: UnitState,
  existingStatusId: string | null,
  sourceId: EntityId,
  durationTicks: number,
  magnitude: number,
): string | null {
  if (!isUnitLiving(unit) || !Number.isFinite(magnitude) || magnitude <= 0) {
    return existingStatusId;
  }
  if (existingStatusId) {
    const existing = unit.statuses.find(
      (s) => s.id === existingStatusId && s.kind === 'shield' && s.remainingTicks > 0,
    );
    if (existing) {
      existing.remainingTicks = Math.max(existing.remainingTicks, Math.round(durationTicks));
      existing.magnitude = Math.max(existing.magnitude, magnitude);
      recomputeUnitShieldLocal(unit);
      return existing.id;
    }
  }

  const prevLen = unit.statuses.length;
  ctx.applyStatus(unit.id, {
    kind: 'shield',
    sourceId,
    remainingTicks: Math.round(durationTicks),
    magnitude,
  });
  for (let i = unit.statuses.length - 1; i >= prevLen; i -= 1) {
    const added = unit.statuses[i];
    if (added && added.kind === 'shield' && added.sourceId === sourceId) {
      return added.id;
    }
  }
  return null;
}

/**
 * 6. 烽火祝祷炉（`ember_blessing`「薪火相传」）：
 * 仅在英雄存活且持有该装备时轻量代理 `applyHeal` / `applyStatus`，
 * 将该英雄施加给友方的治疗与护盾提高 22%，并为受助目标原地刷新 3 秒 +12% 攻速（严格防递归、唯一不叠加）。
 * 未持有该装备时原样返回 `ctx` 零开销早退。
 */
export function wrapContextWithItemPassives(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): SimContext {
  if (!isUnitLiving(hero) || !heroHasItemPassive(hero, 'ember_blessing')) {
    return ctx;
  }

  const grantEmberBlessingAttackSpeed = (targetId: EntityId): void => {
    const liveTarget = ctx.getUnit(targetId);
    if (
      !liveTarget ||
      !isUnitLiving(liveTarget) ||
      liveTarget.team !== hero.team ||
      (liveTarget.kind !== 'hero' && liveTarget.kind !== 'minion')
    ) {
      return;
    }
    // 使用原始未包装 ctx 施加 attack_speed_buff，物理断绝任何递归可能（排除防御塔防三叠攻速超模）
    upsertTrackedMapStatus(
      ctx,
      liveTarget,
      state.emberBlessingAsStatusByTarget,
      'attack_speed_buff',
      hero.id,
      EMBER_BLESSING_DURATION_TICKS,
      EMBER_BLESSING_ATTACK_SPEED_BUFF,
    );
  };

  return {
    get world() {
      return ctx.world;
    },
    rng: ctx.rng,
    applyDamage: (req) => ctx.applyDamage(req),
    applyHeal: (sourceId: EntityId, targetId: EntityId, amount: number): number => {
      const liveHero = ctx.getUnit(hero.id) ?? hero;
      const liveTarget = ctx.getUnit(targetId);
      if (
        sourceId === hero.id &&
        isUnitLiving(liveHero) &&
        heroHasItemPassive(liveHero, 'ember_blessing') &&
        liveTarget &&
        isUnitLiving(liveTarget) &&
        liveTarget.team === liveHero.team &&
        Number.isFinite(amount) &&
        amount > 0
      ) {
        const boostedAmount = amount * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS);
        const healed = ctx.applyHeal(sourceId, targetId, boostedAmount);
        grantEmberBlessingAttackSpeed(targetId);
        return healed;
      }
      return ctx.applyHeal(sourceId, targetId, amount);
    },
    applyStatus: (targetId: EntityId, effect: Omit<StatusEffect, 'id'>): void => {
      const liveHero = ctx.getUnit(hero.id) ?? hero;
      const liveTarget = ctx.getUnit(targetId);
      if (
        effect.kind === 'shield' &&
        effect.sourceId === hero.id &&
        isUnitLiving(liveHero) &&
        heroHasItemPassive(liveHero, 'ember_blessing') &&
        liveTarget &&
        isUnitLiving(liveTarget) &&
        liveTarget.team === liveHero.team &&
        Number.isFinite(effect.magnitude) &&
        effect.magnitude > 0
      ) {
        const shieldBonus =
          liveTarget.kind === 'tower'
            ? EMBER_BLESSING_TOWER_SHIELD_BONUS
            : EMBER_BLESSING_HEAL_SHIELD_BONUS;
        ctx.applyStatus(targetId, {
          ...effect,
          magnitude: effect.magnitude * (1 + shieldBonus),
        });
        grantEmberBlessingAttackSpeed(targetId);
        return;
      }
      ctx.applyStatus(targetId, effect);
    },
    ...(ctx.displaceUnit
      ? { displaceUnit: (unitId, delta) => ctx.displaceUnit!(unitId, delta) }
      : {}),
    spawnProjectile: (spec) => ctx.spawnProjectile(spec),
    spawnZone: (spec) => ctx.spawnZone(spec),
    emitEvent: (event) => ctx.emitEvent(event),
    getUnit: (id) => ctx.getUnit(id),
    getUnitsInRadius: (pos, radius, team) => ctx.getUnitsInRadius(pos, radius, team),
    addGold: (delta, reason) => ctx.addGold(delta, reason),
  };
}

/** 背包买卖变更后清理已卸下装备的瞬态计数（保留内置冷却防止反复买卖重置 CD）。 */
export function onItemPassiveInventoryChanged(
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  const heroState = state.perHero.get(hero.id);
  if (!heroState) {
    return;
  }
  if (!heroHasItemPassive(hero, 'triple_volley')) {
    heroState.tripleVolleyHits = 0;
  }
  if (!heroHasItemPassive(hero, 'spellblade_verse')) {
    heroState.spellbladeReady = false;
  }
  if (!heroHasItemPassive(hero, 'cinder_aura')) {
    heroState.cinderNextPulseTick = Number.NEGATIVE_INFINITY;
  }
  if (!heroHasItemPassive(hero, 'unyielding_mend')) {
    heroState.seenCcStatusIds.clear();
  }
  if (!heroHasItemPassive(hero, 'steady_march')) {
    heroState.seenSlowStatusIds.clear();
  }
}

/**
 * 5. 编年星典（`spellblade_verse`「连章」）：
 * 施放技能成功时，若冷却已就绪则装填下次普攻强化（同一冷却窗口内重复放技能不叠加）。
 */
export function onItemPassiveSkillCast(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  if (!isUnitLiving(hero) || !heroHasItemPassive(hero, 'spellblade_verse')) {
    return;
  }
  const heroState = getOrCreateHeroState(state, hero.id);
  const nowTick = ctx.world.tick;
  if (nowTick >= heroState.spellbladeNextReadyTick) {
    heroState.spellbladeReady = true;
  }
}

/** 8. 星磐卫盾（`lifeline_bastion`「镇岳」）：双检入口（承伤 & 每帧），不覆盖他源盾、不堆叠自盾。 */
function tryTriggerLifelineBastion(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  if (!isUnitLiving(hero) || !heroHasItemPassive(hero, 'lifeline_bastion')) {
    return;
  }
  const maxHp = safeNonNegative(hero.maxHp);
  if (maxHp <= 0 || hero.hp / maxHp >= LIFELINE_BASTION_HP_THRESHOLD) {
    return;
  }
  const heroState = getOrCreateHeroState(state, hero.id);
  const nowTick = ctx.world.tick;
  if (nowTick < heroState.lifelineNextReadyTick) {
    return;
  }

  // 先写入冷却，防止任何同步回调重入
  heroState.lifelineNextReadyTick = nowTick + LIFELINE_BASTION_COOLDOWN_TICKS;
  const shieldAmount = LIFELINE_BASTION_SHIELD_BASE + maxHp * LIFELINE_BASTION_SHIELD_HP_RATIO;
  heroState.lifelineShieldStatusId = upsertSingleTrackedShield(
    ctx,
    hero,
    heroState.lifelineShieldStatusId,
    hero.id,
    LIFELINE_BASTION_DURATION_TICKS,
    shieldAmount,
  );
}

/** 9. 坚韧战袍（`unyielding_mend`「不屈」）：受到敌方控制效果或单次 ≥12% 最大生命高额伤害时回复 6% 最大生命值（冷却 8 秒）。 */
function tryTriggerUnyieldingMend(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
  incomingDamage = 0,
  source?: UnitState,
): void {
  if (!isUnitLiving(hero) || !heroHasItemPassive(hero, 'unyielding_mend')) {
    return;
  }
  const heroState = getOrCreateHeroState(state, hero.id);
  const nowTick = ctx.world.tick;

  // 清理已过期/已驱散的控制 ID，避免集合无限增长
  if (heroState.seenCcStatusIds.size > 0) {
    const activeIds = new Set<string>();
    for (let i = 0; i < hero.statuses.length; i += 1) {
      const st = hero.statuses[i];
      if (st && st.remainingTicks > 0 && UNYIELDING_MEND_CC_KINDS.has(st.kind)) {
        activeIds.add(st.id);
      }
    }
    for (const oldId of heroState.seenCcStatusIds) {
      if (!activeIds.has(oldId)) {
        heroState.seenCcStatusIds.delete(oldId);
      }
    }
  }

  const unseenHostileCcIds: string[] = [];
  for (let i = 0; i < hero.statuses.length; i += 1) {
    const st = hero.statuses[i];
    if (!st || st.remainingTicks <= 0 || !UNYIELDING_MEND_CC_KINDS.has(st.kind)) {
      continue;
    }
    if (heroState.seenCcStatusIds.has(st.id)) {
      continue;
    }
    if (st.sourceId === hero.id) {
      continue;
    }
    const sourceUnit = ctx.getUnit(st.sourceId);
    if (sourceUnit && sourceUnit.team === hero.team) {
      continue;
    }
    unseenHostileCcIds.push(st.id);
  }

  const maxHp = safeNonNegative(hero.maxHp);
  const isHostileHeavyHit =
    maxHp > 0 &&
    Number.isFinite(incomingDamage) &&
    incomingDamage >= maxHp * UNYIELDING_MEND_HEAVY_HIT_HP_RATIO &&
    (!source || (source.id !== hero.id && source.team !== hero.team));

  if (unseenHostileCcIds.length === 0 && !isHostileHeavyHit) {
    return;
  }

  if (nowTick < heroState.unyieldingMendNextReadyTick) {
    // 冷却中受到的控制记为已观测，防止冷却转好后对残留旧控误触发
    for (const id of unseenHostileCcIds) {
      heroState.seenCcStatusIds.add(id);
    }
    return;
  }

  if (maxHp <= 0 || hero.hp >= maxHp) {
    // 满血承控同样记为已观测，防止后续轻微蹭伤对残留旧控误触 6% 回血并打入 8s 冷却
    for (const id of unseenHostileCcIds) {
      heroState.seenCcStatusIds.add(id);
    }
    return;
  }

  heroState.unyieldingMendNextReadyTick = nowTick + UNYIELDING_MEND_COOLDOWN_TICKS;
  for (const id of unseenHostileCcIds) {
    heroState.seenCcStatusIds.add(id);
  }
  ctx.applyHeal(hero.id, hero.id, maxHp * UNYIELDING_MEND_HEAL_HP_RATIO);
}

/**
 * 12. 磐步铁靴（`steady_march`「稳行」）：
 * 对所有未观测过的敌方 `slow`（含 `world.ts:updateZones` 按状态 ID 追踪去重的区域减速）
 * 按状态 ID 原地幂等削弱 30% 减速幅度，确保与任意加速 / 星林夜佑叠加时严格遵循
 * `(1 - 0.7S) × (1 + H)`，不触发加速上限封顶且不破坏区域状态去重。
 */
function applySteadyMarchSlowReduction(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  const activeHeroState = getOrCreateHeroState(state, hero.id);
  if (activeHeroState.seenSlowStatusIds.size > 0) {
    const activeSlowIds = new Set<string>();
    for (let i = 0; i < hero.statuses.length; i += 1) {
      const st = hero.statuses[i];
      if (st && st.kind === 'slow' && st.remainingTicks > 0) {
        activeSlowIds.add(st.id);
      }
    }
    for (const oldId of activeHeroState.seenSlowStatusIds) {
      if (!activeSlowIds.has(oldId)) {
        activeHeroState.seenSlowStatusIds.delete(oldId);
      }
    }
  }

  const slowFactor = 1 - STEADY_MARCH_SLOW_REDUCTION;

  for (let i = 0; i < hero.statuses.length; i += 1) {
    const st = hero.statuses[i];
    if (!st || st.kind !== 'slow' || st.remainingTicks <= 0) {
      continue;
    }
    if (st.sourceId === hero.id) {
      continue;
    }
    const sourceUnit = ctx.getUnit(st.sourceId);
    if (sourceUnit && sourceUnit.team === hero.team) {
      continue;
    }
    const mag = Number.isFinite(st.magnitude) && st.magnitude > 0 ? st.magnitude : 0;
    if (mag <= 0) {
      continue;
    }
    if (activeHeroState.seenSlowStatusIds.has(st.id)) {
      continue;
    }

    activeHeroState.seenSlowStatusIds.add(st.id);
    st.magnitude = Math.max(0, mag * slowFactor);
  }
}

/** 10. 余烬暖心甲（`cinder_aura`「燃血」）：每秒对周围 165 码内敌军造成 10 + 1% 最大生命值持续魔伤。 */
function tickCinderAura(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
  magicPen: number,
): void {
  if (!isUnitLiving(hero) || !heroHasItemPassive(hero, 'cinder_aura')) {
    return;
  }
  const heroState = getOrCreateHeroState(state, hero.id);
  const nowTick = ctx.world.tick;
  if (nowTick < heroState.cinderNextPulseTick) {
    return;
  }

  const nearby = ctx.getUnitsInRadius(hero.pos, CINDER_AURA_RADIUS);
  const enemies: UnitState[] = [];
  for (let i = 0; i < nearby.length; i += 1) {
    const candidate = ctx.getUnit(nearby[i]!.id) ?? nearby[i]!;
    if (
      isUnitLiving(candidate) &&
      candidate.team !== hero.team &&
      !shouldSkipDormantNeutralBeast(hero, candidate, { isPassiveAura: true })
    ) {
      enemies.push(candidate);
    }
  }
  if (enemies.length === 0) {
    return;
  }

  enemies.sort((a, b) => a.id - b.id);
  heroState.cinderNextPulseTick = nowTick + CINDER_AURA_INTERVAL_TICKS;

  const damage = CINDER_AURA_BASE_DPS + safeNonNegative(hero.maxHp) * CINDER_AURA_MAX_HP_RATIO;
  const originPos = { x: hero.pos.x, y: hero.pos.y };
  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i]!;
    if (!isUnitLiving(enemy)) {
      continue;
    }
    ctx.applyDamage({
      sourceId: hero.id,
      targetId: enemy.id,
      amount: damage,
      damageType: 'magic',
      magicPen,
      sourceKind: 'dot',
      originPos,
    });
  }
}

/**
 * 11. 烽火传令号（`rally_aura`「驰援光环」）：
 * 周围 320 码内友军移速 +20；位于防御塔 260 码内时提升该塔 12% 攻速（原地刷新、全局唯一不叠加）。
 */
function tickRallyAura(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  if (!isUnitLiving(hero) || !heroHasItemPassive(hero, 'rally_aura')) {
    return;
  }

  const allies = ctx.getUnitsInRadius(hero.pos, RALLY_AURA_ALLY_RADIUS, hero.team);
  for (let i = 0; i < allies.length; i += 1) {
    const ally = ctx.getUnit(allies[i]!.id) ?? allies[i]!;
    if (!isUnitLiving(ally) || ally.team !== hero.team || ally.id === hero.id) {
      continue;
    }
    if ((ally.kind === 'hero' || ally.kind === 'minion') && safeNonNegative(ally.moveSpeed) > 0) {
      const hasteRatio = Math.min(
        MAX_HASTE_MAGNITUDE,
        RALLY_AURA_ALLY_MOVE_SPEED_BONUS / ally.moveSpeed,
      );
      upsertTrackedMapStatus(
        ctx,
        ally,
        state.rallyAllyHasteStatusByTarget,
        'haste',
        hero.id,
        RALLY_AURA_STATUS_DURATION_TICKS,
        hasteRatio,
        true,
      );
    }
  }

  const nearbyTowers = ctx.getUnitsInRadius(hero.pos, RALLY_AURA_TOWER_RADIUS, hero.team);
  for (let i = 0; i < nearbyTowers.length; i += 1) {
    const tower = ctx.getUnit(nearbyTowers[i]!.id) ?? nearbyTowers[i]!;
    if (!isUnitLiving(tower) || tower.team !== hero.team || tower.kind !== 'tower') {
      continue;
    }
    upsertTrackedMapStatus(
      ctx,
      tower,
      state.rallyTowerAsStatusByTarget,
      'attack_speed_buff',
      hero.id,
      RALLY_AURA_STATUS_DURATION_TICKS,
      RALLY_AURA_TOWER_ATTACK_SPEED_BUFF,
    );
  }
}

/** 维护全局攻速降低到期恢复（每 tick 至多执行一次，即使施加者已阵亡或卖装也能准时恢复）。 */
function maintainGlobalAttackSpeedSlows(
  ctx: SimContext,
  state: ItemPassivesRuntimeState,
): void {
  if (state.attackSpeedSlows.size === 0) {
    return;
  }
  const nowTick = ctx.world.tick;
  if (state.lastGlobalMaintenanceTick === nowTick) {
    return;
  }
  state.lastGlobalMaintenanceTick = nowTick;

  for (const [targetId, entry] of state.attackSpeedSlows) {
    const unit = ctx.getUnit(targetId);
    if (!unit || !unit.alive) {
      state.attackSpeedSlows.delete(targetId);
      continue;
    }
    if (nowTick >= entry.expiresTick) {
      // 若攻击者在减速期间已通过 syncHeroUnitStats 重算恢复攻速，则不再盲加 appliedDelta 防止永久攻速膨胀
      if (unit.attackSpeed <= entry.expectedReducedAs + 1e-4) {
        unit.attackSpeed = Math.max(
          MIN_EFFECTIVE_ATTACK_SPEED_FLOOR,
          Math.min(entry.originalAs, unit.attackSpeed + entry.appliedDelta),
        );
      }
      state.attackSpeedSlows.delete(targetId);
    }
  }
}

function refreshKnownShieldedTargets(
  ctx: SimContext,
  heroTeam: UnitState['team'],
  state: ItemPassivesRuntimeState,
  force = false,
): void {
  const nowTick = ctx.world.tick;
  if (!force && state.lastShieldScanTick === nowTick) {
    return;
  }
  state.lastShieldScanTick = nowTick;
  state.knownShieldAmounts.clear();
  const units = ctx.world.units;
  for (let i = 0; i < units.length; i += 1) {
    const u = ctx.getUnit(units[i]!.id) ?? units[i]!;
    if (isUnitLiving(u) && u.team !== heroTeam) {
      const shieldAmount = getTotalShieldAmount(u);
      if (shieldAmount > 0) {
        state.knownShieldAmounts.set(u.id, shieldAmount);
      }
    }
  }
}

/**
 * Step 2 玩家/英雄施法（`onHeroSkillCast`）入口前同步敌方护盾快照：
 * 避免上一帧 Step 5（首领/巨兽套盾）后、本帧 Step 3（`onHeroTick`）执行前高伤技能一击破盾，
 * 导致 `siege_breaker` 漏触 +20% 或 `ambush_edge` 将破盾伤害误倒加回血量而误触 6s CD。
 */
export function syncItemPassivesBeforeSkillCast(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  if (
    !isUnitLiving(hero) ||
    (!heroHasItemPassive(hero, 'siege_breaker') && !heroHasItemPassive(hero, 'ambush_edge'))
  ) {
    return;
  }
  refreshKnownShieldedTargets(ctx, hero.team, state, true);
}

/**
 * Step 3 英雄每帧钩子（`onHeroTick`）执行延时技能引爆（星火 Q/W/R、断潮客 W 反震、铁壁 R 余震、暮钟 R、灯语者 E）前
 * 同步敌方护盾快照（非强制，每帧至多扫描一次）：避免上一帧 Step 5（首领/巨兽套盾）后、本帧 `onItemPassiveTick` 执行前
 * 延时爆发一击破盾漏触 `siege_breaker` +20% 或误触 `ambush_edge` 6s CD。
 */
export function syncItemPassivesBeforeHeroTick(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
): void {
  if (
    !isUnitLiving(hero) ||
    (!heroHasItemPassive(hero, 'siege_breaker') && !heroHasItemPassive(hero, 'ambush_edge'))
  ) {
    return;
  }
  refreshKnownShieldedTargets(ctx, hero.team, state, false);
}

/**
 * 每帧（60Hz）装备被动驱动入口：
 * - 维护 `iron_thorns` 全局攻速降低恢复；
 * - 英雄阵亡时立即停止所有光环/灼烧/触发并重置临时态；
 * - 驱动 `siege_breaker` 护盾缓存、`lifeline_bastion` 双检、`unyielding_mend` 受控检测、`cinder_aura` 每秒灼烧与 `rally_aura` 光环。
 */
function queueShatterResistFallback(
  state: ItemPassivesRuntimeState,
  targetId: EntityId,
  sourceId: EntityId,
  magnitude: number,
  expireTick: number,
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
  const prevFb = state.shatterResistFallbackByTarget.get(targetId);
  if (
    !prevFb ||
    expireTick > prevFb.expireTick ||
    (expireTick === prevFb.expireTick && magnitude >= prevFb.magnitude)
  ) {
    state.shatterResistFallbackByTarget.set(targetId, {
      sourceId,
      magnitude,
      expireTick,
    });
  }
}

function pruneDominatedShatterResistFallback(
  state: ItemPassivesRuntimeState,
  targetId: EntityId,
  magnitude: number,
  expireTick: number,
): void {
  const prevFb = state.shatterResistFallbackByTarget.get(targetId);
  if (
    prevFb &&
    prevFb.expireTick <= expireTick &&
    prevFb.magnitude <= magnitude + 1e-6
  ) {
    state.shatterResistFallbackByTarget.delete(targetId);
  }
}

/**
 * 统一写入 `void_prism` `mr_shred`（同时支持直接命中与 fallback 晋升）：
 * - 弱于当前激活减抗且更长 -> 保持强值不变，将弱值记入 `shatterResistFallbackByTarget`；
 * - 强于当前激活减抗且更短 -> 先将旧弱值剩余时长记入 `shatterResistFallbackByTarget`，再切换为短时强值，严防非法续期；
 * - 其余情况 -> 原地刷新并清理被完全支配的旧 fallback。
 */
function applyShatterResistStatus(
  ctx: SimContext,
  state: ItemPassivesRuntimeState,
  target: UnitState,
  sourceId: EntityId,
  magnitude: number,
  durationTicks: number,
  nowTick: number,
): void {
  if (
    !isUnitLiving(target) ||
    !Number.isFinite(magnitude) ||
    magnitude <= 0 ||
    !Number.isFinite(durationTicks) ||
    durationTicks <= 0
  ) {
    return;
  }
  const roundedDuration = Math.max(1, Math.round(durationTicks));
  const trackedId = state.shatterResistStatusByTarget.get(target.id);
  let existing = trackedId
    ? target.statuses.find(
        (s) => s.id === trackedId && s.kind === 'mr_shred' && s.remainingTicks > 0,
      )
    : undefined;
  if (!existing) {
    if (trackedId) {
      state.shatterResistStatusByTarget.delete(target.id);
    }
    existing = target.statuses.find(
      (s) => s.kind === 'mr_shred' && s.sourceId === sourceId && s.remainingTicks > 0,
    );
  }
  if (existing) {
    state.shatterResistStatusByTarget.set(target.id, existing.id);
    const prevMag = safeNonNegative(existing.magnitude);
    const existingRem = Number.isFinite(existing.remainingTicks)
      ? safeNonNegative(existing.remainingTicks)
      : roundedDuration;
    if (prevMag > magnitude + 1e-6) {
      if (roundedDuration > existingRem) {
        queueShatterResistFallback(
          state,
          target.id,
          sourceId,
          magnitude,
          nowTick + roundedDuration,
          nowTick,
        );
      }
      return;
    }
    if (magnitude > prevMag + 1e-6 && roundedDuration < existingRem) {
      const prevSourceId = existing.sourceId;
      existing.magnitude = magnitude;
      existing.remainingTicks = roundedDuration;
      existing.sourceId = sourceId;
      pruneDominatedShatterResistFallback(
        state,
        target.id,
        magnitude,
        nowTick + roundedDuration,
      );
      if (prevMag > 0 && prevSourceId !== undefined) {
        queueShatterResistFallback(
          state,
          target.id,
          prevSourceId,
          prevMag,
          nowTick + existingRem,
          nowTick,
        );
      }
      return;
    }
    existing.magnitude = Math.max(prevMag, magnitude);
    existing.remainingTicks = Math.max(existingRem, roundedDuration);
    existing.sourceId = sourceId;
    pruneDominatedShatterResistFallback(
      state,
      target.id,
      existing.magnitude,
      nowTick + existing.remainingTicks,
    );
    return;
  }

  upsertTrackedMapStatus(
    ctx,
    target,
    state.shatterResistStatusByTarget,
    'mr_shred',
    sourceId,
    roundedDuration,
    magnitude,
    false,
    true,
  );
  pruneDominatedShatterResistFallback(
    state,
    target.id,
    magnitude,
    nowTick + roundedDuration,
  );
}

/**
 * 幂等排空 `void_prism` 到期减抗降级接管队列（每 tick 至多扫描一次）：
 * 供 `hooks.ts` 在 Step 2 `onHeroSkillCast` 与 Step 3 `onHeroTick` 英雄延时结算前提前调用，
 * 消除强减抗到期当帧的 0 减抗空窗。
 */
export function flushShatterResistFallbacks(
  ctx: SimContext,
  state: ItemPassivesRuntimeState,
): void {
  if (state.shatterResistFallbackByTarget.size === 0) {
    return;
  }
  const nowTick = ctx.world.tick;
  if (state.lastShatterFallbackTick === nowTick) {
    return;
  }
  state.lastShatterFallbackTick = nowTick;

  const entries = Array.from(state.shatterResistFallbackByTarget.entries());
  for (let i = 0; i < entries.length; i += 1) {
    const [targetId, fb] = entries[i]!;
    const unit = ctx.getUnit(targetId);
    if (!unit || !isUnitLiving(unit) || fb.expireTick <= nowTick) {
      state.shatterResistFallbackByTarget.delete(targetId);
      continue;
    }
    const trackedId = state.shatterResistStatusByTarget.get(targetId);
    const activeTracked = trackedId
      ? unit.statuses.find(
          (s) => s.id === trackedId && s.kind === 'mr_shred' && s.remainingTicks > 0,
        )
      : undefined;
    if (activeTracked && safeNonNegative(activeTracked.magnitude) > fb.magnitude + 1e-6) {
      continue;
    }
    const strongerSameSource = unit.statuses.find(
      (s) =>
        s.kind === 'mr_shred' &&
        s.sourceId === fb.sourceId &&
        s.remainingTicks > 0 &&
        safeNonNegative(s.magnitude) > fb.magnitude + 1e-6,
    );
    if (strongerSameSource) {
      state.shatterResistStatusByTarget.set(targetId, strongerSameSource.id);
      continue;
    }
    if (unit.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
      continue;
    }
    state.shatterResistFallbackByTarget.delete(targetId);
    const remTicks = fb.expireTick - nowTick;
    if (remTicks > 0) {
      applyShatterResistStatus(
        ctx,
        state,
        unit,
        fb.sourceId,
        fb.magnitude,
        remTicks,
        nowTick,
      );
    }
  }
}

export function onItemPassiveTick(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
  magicPen: number,
): void {
  maintainGlobalAttackSpeedSlows(ctx, state);
  flushShatterResistFallbacks(ctx, state);

  if (!isUnitLiving(hero)) {
    const heroState = state.perHero.get(hero.id);
    if (heroState) {
      heroState.tripleVolleyHits = 0;
      heroState.spellbladeReady = false;
      heroState.cinderNextPulseTick = Number.NEGATIVE_INFINITY;
      heroState.seenCcStatusIds.clear();
      heroState.seenSlowStatusIds.clear();
    }
    return;
  }

  if (!hasAnyRuntimeItemPassive(hero)) {
    return;
  }

  if (heroHasItemPassive(hero, 'siege_breaker') || heroHasItemPassive(hero, 'ambush_edge')) {
    refreshKnownShieldedTargets(ctx, hero.team, state);
  }
  if (heroHasItemPassive(hero, 'steady_march')) {
    applySteadyMarchSlowReduction(ctx, hero, state);
  }
  if (heroHasItemPassive(hero, 'lifeline_bastion')) {
    tryTriggerLifelineBastion(ctx, hero, state);
  }
  if (heroHasItemPassive(hero, 'unyielding_mend')) {
    tryTriggerUnyieldingMend(ctx, hero, state);
  }
  if (heroHasItemPassive(hero, 'cinder_aura')) {
    tickCinderAura(ctx, hero, state, magicPen);
  }
  if (heroHasItemPassive(hero, 'rally_aura')) {
    tickRallyAura(ctx, hero, state);
  }
}

export interface SiegeBreakerAttackDeltaOptions {
  /** 外层主普攻命中前采样的目标护盾状态，避免主普攻或同步补差刚击破护盾后漏触破垒。 */
  readonly targetHadShield?: boolean;
}

function getBeastBuffDamageDivisor(hero: Pick<UnitState, 'statuses'>): number {
  return hero.statuses.some((s) => s.kind === 'beast_buff' && s.remainingTicks > 0)
    ? BEAST_BUFF_DAMAGE_MULT
    : 1;
}

function applySiegeBreakerBonusIfEligible(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  amount: number,
  hasShieldBonus: boolean,
  beastBuffDivisor: number,
  originPos: { x: number; y: number },
): number {
  if (
    !isUnitLiving(hero) ||
    !isUnitLiving(target) ||
    target.team === hero.team ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !heroHasItemPassive(hero, 'siege_breaker')
  ) {
    return 0;
  }
  const isSiegeOrShieldMinion =
    target.minionArchetype === 'shield' || target.minionArchetype === 'siege';
  if (!hasShieldBonus && !isSiegeOrShieldMinion) {
    return 0;
  }
  return ctx.applyDamage({
    sourceId: hero.id,
    targetId: target.id,
    amount: (amount * SIEGE_BREAKER_BONUS_DAMAGE_RATIO) / beastBuffDivisor,
    damageType: 'true',
    sourceKind: 'other',
    originPos,
  });
}

/**
 * 为英雄普攻同步补伤（风翎 E 护穿补差 `penDelta`、断潮客被动低血普攻增伤）补吃「破城重剑 (`siege_breaker`)」+20% 纯真伤。
 * 调用方必须在 `itemProcDepth` & `internalSkillOrProcDepth` & `lanternAmpDepth` 保护块内执行，
 * 确保零副作用（不双叠 `triple_volley`、不误耗 `spellblade_verse`、不误触 `void_prism`/`ambush_edge`、星林夜佑不出现 `1.18²`）。
 */
export function syncTargetShieldCache(
  state: ItemPassivesRuntimeState,
  target: Pick<UnitState, 'id' | 'shield' | 'statuses'>,
): number {
  const curShield = getTotalShieldAmount(target);
  if (curShield > 0) {
    state.knownShieldAmounts.set(target.id, curShield);
  } else {
    state.knownShieldAmounts.delete(target.id);
  }
  return curShield;
}

export function applySiegeBreakerBonusForAttackDelta(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  dealt: number,
  state: ItemPassivesRuntimeState,
  options?: SiegeBreakerAttackDeltaOptions,
): number {
  if (
    !isUnitLiving(hero) ||
    !isUnitLiving(target) ||
    target.team === hero.team ||
    !Number.isFinite(dealt) ||
    dealt <= 0 ||
    !heroHasItemPassive(hero, 'siege_breaker')
  ) {
    return 0;
  }

  const prevTrackedShield = state.knownShieldAmounts.get(target.id) ?? 0;
  const curShieldAfterHit = syncTargetShieldCache(state, target);

  const hasShieldBonus =
    curShieldAfterHit > 0 || options?.targetHadShield === true || prevTrackedShield > 0;
  const bonusDealt = applySiegeBreakerBonusIfEligible(
    ctx,
    hero,
    target,
    dealt,
    hasShieldBonus,
    getBeastBuffDamageDivisor(hero),
    { x: hero.pos.x, y: hero.pos.y },
  );
  if (bonusDealt > 0) {
    syncTargetShieldCache(state, target);
  }
  return bonusDealt;
}

/**
 * 造成伤害时的装备被动入口（调用方必须在 `itemProcDepth` & `internalSkillOrProcDepth` 保护块内执行）：
 * - `shatter_resist`（破界星棱）：技能命中降低 15% 魔抗 3 秒（原地刷新不叠加）；
 * - `siege_breaker`（破城重剑）：对护盾/盾兵/攻城车额外 +20% 伤害；
 * - `ambush_edge`（暗夜穿云刺）：对 >70% 生命精英/首领/巨兽首击 +15% 伤害（冷却 6 秒）；
 * - `triple_volley`（追风反曲弓）：每第 3 次普攻附带目标 4% 当前生命额外物伤（首领/巨兽封顶 85）；
 * - `spellblade_verse`（编年星典）：施放技能后下次普攻附带 25 + 25% 法强额外魔伤（冷却 2 秒）。
 */
export function onItemPassiveDamageDealt(
  ctx: SimContext,
  hero: UnitState,
  target: UnitState,
  amount: number,
  effectiveSourceKind: DamageSourceKind,
  state: ItemPassivesRuntimeState,
  options: ItemDamageDealtOptions,
): void {
  if (
    !isUnitLiving(hero) ||
    target.team === hero.team ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !hasAnyRuntimeItemPassive(hero)
  ) {
    return;
  }

  const nowTick = ctx.world.tick;
  const originPos = { x: hero.pos.x, y: hero.pos.y };
  const isBasicAttack = effectiveSourceKind === 'basic_attack';
  const isSkillHit = effectiveSourceKind === 'skill';

  // 4. 破界星棱 (`shatter_resist`)：技能及持续法伤（星火 W/R 陨坑、灯语者 E）命中敌人 3 秒内降低其 15% 魔抗（原地刷新不叠加；
  //    若已有更强同源/已追踪减抗且剩余时长更短，则绝不延长强减抗，而是入队待强减抗到期当帧无缝接管剩余 15% 时长）
  if (
    (isSkillHit || effectiveSourceKind === 'dot') &&
    isUnitLiving(target) &&
    heroHasItemPassive(hero, 'shatter_resist')
  ) {
    const mrShred = safeNonNegative(target.magicResist) * SHATTER_RESIST_MR_SHRED_RATIO;
    if (mrShred > 0) {
      applyShatterResistStatus(
        ctx,
        state,
        target,
        hero.id,
        mrShred,
        SHATTER_RESIST_DURATION_TICKS,
        nowTick,
      );
    }
  }

  // amount 已经由 SimWorld.applyDamage 吃过一次星林夜佑 (×1.18)，
  // 后置比例真伤需除以 beastBuffDivisor 抵消 applyDamage 对 true 伤害的二次乘算（防 1.18² 叠加）。
  const beastBuffDivisor = getBeastBuffDamageDivisor(hero);

  const prevTrackedShield = state.knownShieldAmounts.get(target.id) ?? 0;
  const preHitHpRatio =
    options.targetHpRatio !== undefined
      ? options.targetHpRatio
      : estimatePreHitTargetHpRatio(target, amount, prevTrackedShield);
  // 命中后立即刷新护盾缓存，兼容同帧多段连击（夜燕 R / 风翎 Q）及多英雄集火
  const curShieldAfterHit = syncTargetShieldCache(state, target);

  // 1. 破城重剑 (`siege_breaker`)：对护盾、盾兵和攻城车额外造成 20% 伤害
  if (effectiveSourceKind !== 'other') {
    const hasShieldBonus =
      curShieldAfterHit > 0 || options.targetHadShield === true || prevTrackedShield > 0;
    const siegeBonusDealt = applySiegeBreakerBonusIfEligible(
      ctx,
      hero,
      target,
      amount,
      hasShieldBonus,
      beastBuffDivisor,
      originPos,
    );
    if (siegeBonusDealt > 0) {
      syncTargetShieldCache(state, target);
    }
  }

  // 3. 暗夜穿云刺 (`ambush_edge`)：对生命值高于 70% 的精英或首领的首击额外造成 15% 伤害（冷却 6 秒）
  if (
    (isBasicAttack || isSkillHit) &&
    isUnitLiving(target) &&
    heroHasItemPassive(hero, 'ambush_edge')
  ) {
    const isPriorityTarget =
      target.minionArchetype === 'elite' ||
      target.kind === 'boss' ||
      target.kind === 'beast';
    if (isPriorityTarget) {
      const heroState = getOrCreateHeroState(state, hero.id);
      if (preHitHpRatio > AMBUSH_EDGE_HP_THRESHOLD && nowTick >= heroState.ambushNextReadyTick) {
        heroState.ambushNextReadyTick = nowTick + AMBUSH_EDGE_COOLDOWN_TICKS;
        const ambushDealt = ctx.applyDamage({
          sourceId: hero.id,
          targetId: target.id,
          amount: (amount * AMBUSH_EDGE_BONUS_DAMAGE_RATIO) / beastBuffDivisor,
          damageType: 'true',
          sourceKind: 'other',
          originPos,
        });
        if (ambushDealt > 0) {
          syncTargetShieldCache(state, target);
        }
      }
    }
  }

  // 2. 追风反曲弓 (`triple_volley`)：每第 3 次普攻附带目标 4% 当前生命值的额外物理伤害（全目标统一单次上限 85）
  if (isBasicAttack && heroHasItemPassive(hero, 'triple_volley')) {
    const heroState = getOrCreateHeroState(state, hero.id);
    heroState.tripleVolleyHits += 1;
    if (heroState.tripleVolleyHits >= TRIPLE_VOLLEY_HIT_INTERVAL) {
      heroState.tripleVolleyHits = 0;
      if (isUnitLiving(target)) {
        const bonusPhysical = Math.min(
          safeNonNegative(target.hp) * TRIPLE_VOLLEY_CURRENT_HP_RATIO,
          TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
        );
        if (bonusPhysical > 0) {
          const tripleDealt = ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: bonusPhysical,
            damageType: 'physical',
            armorPen: safeNonNegative(options.armorPen),
            sourceKind: 'other',
            originPos,
          });
          if (tripleDealt > 0) {
            syncTargetShieldCache(state, target);
          }
        }
      }
    }
  }

  // 5. 编年星典 (`spellblade_verse`)：施放技能后下次普攻附带 25 + 25% 法强的额外魔法伤害（冷却 2 秒）
  if (isBasicAttack && isUnitLiving(target) && heroHasItemPassive(hero, 'spellblade_verse')) {
    const heroState = state.perHero.get(hero.id);
    if (heroState?.spellbladeReady) {
      heroState.spellbladeReady = false;
      heroState.spellbladeNextReadyTick = nowTick + SPELLBLADE_VERSE_COOLDOWN_TICKS;
      const bonusMagic =
        SPELLBLADE_VERSE_BASE_DAMAGE +
        safeNonNegative(hero.abilityPower) * SPELLBLADE_VERSE_AP_RATIO;
      const spellbladeDealt = ctx.applyDamage({
        sourceId: hero.id,
        targetId: target.id,
        amount: bonusMagic,
        damageType: 'magic',
        magicPen: safeNonNegative(options.magicPen),
        sourceKind: 'other',
        originPos,
      });
      if (spellbladeDealt > 0) {
        syncTargetShieldCache(state, target);
      }
    }
  }
}

function isMeleeDamageSource(hero: UnitState, source: UnitState): boolean {
  if (source.id === hero.id || source.team === hero.team || !isUnitLiving(source)) {
    return false;
  }
  if (source.kind === 'tower' || source.kind === 'beacon') {
    return false;
  }
  if (source.minionArchetype && RANGED_MINION_ARCHETYPES.has(source.minionArchetype)) {
    return false;
  }
  const range = safeNonNegative(source.attackRange);
  if (range > IRON_THORNS_MELEE_MAX_RANGE) {
    return false;
  }
  const distance = Math.hypot(source.pos.x - hero.pos.x, source.pos.y - hero.pos.y);
  const maxContactDist =
    Math.max(IRON_THORNS_MELEE_MAX_RANGE, range) +
    safeNonNegative(source.radius) +
    safeNonNegative(hero.radius) +
    24;
  return Number.isFinite(distance) && distance <= maxContactDist;
}

function applyNonStackingAttackSpeedSlow(
  attacker: UnitState,
  nowTick: number,
  state: ItemPassivesRuntimeState,
): void {
  if (!isUnitLiving(attacker) || safeNonNegative(attacker.attackSpeed) <= 0) {
    return;
  }
  const expiresTick = nowTick + IRON_THORNS_AS_SLOW_DURATION_TICKS;
  const existing = state.attackSpeedSlows.get(attacker.id);
  if (existing) {
    existing.expiresTick = Math.max(existing.expiresTick, expiresTick);
    return;
  }
  const currentAs = attacker.attackSpeed;
  const reducedAs = Math.max(
    MIN_EFFECTIVE_ATTACK_SPEED_FLOOR,
    currentAs * (1 - IRON_THORNS_AS_SLOW_RATIO),
  );
  const appliedDelta = Math.max(0, currentAs - reducedAs);
  if (appliedDelta <= 0) {
    return;
  }
  attacker.attackSpeed = reducedAs;
  state.attackSpeedSlows.set(attacker.id, {
    originalAs: currentAs,
    expectedReducedAs: reducedAs,
    appliedDelta,
    expiresTick,
  });
}

/**
 * 承受伤害时的装备被动入口：
 * - `steady_march`（磐步铁靴）：即时削弱同帧施加的敌方减速幅度 30%；
 * - `lifeline_bastion`（星磐卫盾）：生命值跌破 35% 生成 220 + 18% 最大生命护盾 4 秒（冷却 35 秒）；
 * - `unyielding_mend`（坚韧战袍）：即时补检受控或单次高伤（≥12% 最大生命）回复 6% 最大生命（冷却 8 秒）；
 * - `iron_thorns`（烽垣重铠）：受近战伤害反震 14 + 1.5% 最大生命魔伤并降攻击者 15% 攻速 2 秒（非自身、短 CD 防循环）。
 */
export function onItemPassiveDamageTaken(
  ctx: SimContext,
  hero: UnitState,
  source: UnitState | undefined,
  amount: number,
  state: ItemPassivesRuntimeState,
  options: ItemDamageTakenOptions,
): void {
  if (
    !isUnitLiving(hero) ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !hasAnyRuntimeItemPassive(hero)
  ) {
    return;
  }

  // 12. 磐步铁靴 (`steady_march`)：同帧补检减速削弱
  if (heroHasItemPassive(hero, 'steady_march')) {
    applySteadyMarchSlowReduction(ctx, hero, state);
  }

  // 8. 星磐卫盾 (`lifeline_bastion`)：生命值跌破 35% 即时生成护盾
  if (heroHasItemPassive(hero, 'lifeline_bastion')) {
    tryTriggerLifelineBastion(ctx, hero, state);
  }

  // 9. 坚韧战袍 (`unyielding_mend`)：即时补检同帧受控或单次高额伤害回复
  if (heroHasItemPassive(hero, 'unyielding_mend')) {
    tryTriggerUnyieldingMend(ctx, hero, state, amount, source);
  }

  // 7. 烽垣重铠 (`iron_thorns`)：仅对近战物理伤害反伤 + 攻速降低（排除近战首领的法术爆发、灼烧/焦土与自爆兵爆炸）
  if (
    options.allowThornsReflect &&
    options.damageType === 'physical' &&
    source &&
    heroHasItemPassive(hero, 'iron_thorns') &&
    isMeleeDamageSource(hero, source)
  ) {
    const heroState = getOrCreateHeroState(state, hero.id);
    const nowTick = ctx.world.tick;
    const nextReady =
      heroState.ironThornsNextReadyByAttacker.get(source.id) ?? Number.NEGATIVE_INFINITY;
    if (nowTick >= nextReady) {
      heroState.ironThornsNextReadyByAttacker.set(
        source.id,
        nowTick + IRON_THORNS_COOLDOWN_TICKS,
      );
      const reflectDamage =
        IRON_THORNS_BASE_DAMAGE + safeNonNegative(hero.maxHp) * IRON_THORNS_MAX_HP_RATIO;
      ctx.applyDamage({
        sourceId: hero.id,
        targetId: source.id,
        amount: reflectDamage,
        damageType: 'magic',
        magicPen: safeNonNegative(options.magicPen),
        sourceKind: 'other',
        originPos: { x: hero.pos.x, y: hero.pos.y },
      });
      const liveSource = ctx.getUnit(source.id) ?? source;
      if (isUnitLiving(liveSource)) {
        applyNonStackingAttackSpeedSlow(liveSource, nowTick, state);
      }
    }
  }
}
