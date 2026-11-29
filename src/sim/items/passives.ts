import { FINISHED_ITEMS, getItemDefinition } from '../../data/items';
import {
  SIM_TICK_RATE,
  type DamageSourceKind,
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
  steadyMarchCompHasteStatusId: string | null;
  cinderNextPulseTick: number;
}

export interface AttackSpeedSlowEntry {
  originalAs: number;
  expectedReducedAs: number;
  appliedDelta: number;
  expiresTick: number;
}

export interface ItemPassivesRuntimeState {
  readonly perHero: Map<EntityId, HeroItemPassiveState>;
  /** 全局非叠加魔抗削弱状态 ID 追踪（`shatter_resist`）。 */
  readonly shatterResistStatusByTarget: Map<EntityId, string>;
  /** 全局非叠加受助攻速增益状态 ID 追踪（`ember_blessing`）。 */
  readonly emberBlessingAsStatusByTarget: Map<EntityId, string>;
  /** 全局非叠加攻击者攻速降低追踪（`iron_thorns`）。 */
  readonly attackSpeedSlows: Map<EntityId, AttackSpeedSlowEntry>;
  /** 全局非叠加友军移速光环状态 ID 追踪（`rally_aura`）。 */
  readonly rallyAllyHasteStatusByTarget: Map<EntityId, string>;
  /** 全局非叠加防御塔攻速光环状态 ID 追踪（`rally_aura`）。 */
  readonly rallyTowerAsStatusByTarget: Map<EntityId, string>;
  /** 上一帧仍持有护盾的敌方单位集合，确保击破护盾当击仍触发 `siege_breaker`。 */
  readonly knownShieldedTargets: Set<EntityId>;
  lastGlobalMaintenanceTick: number;
  lastShieldScanTick: number;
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
}

export function createItemPassivesRuntimeState(): ItemPassivesRuntimeState {
  return {
    perHero: new Map(),
    shatterResistStatusByTarget: new Map(),
    emberBlessingAsStatusByTarget: new Map(),
    attackSpeedSlows: new Map(),
    rallyAllyHasteStatusByTarget: new Map(),
    rallyTowerAsStatusByTarget: new Map(),
    knownShieldedTargets: new Set(),
    lastGlobalMaintenanceTick: Number.NEGATIVE_INFINITY,
    lastShieldScanTick: Number.NEGATIVE_INFINITY,
  };
}

export function resetItemPassivesRuntimeState(state: ItemPassivesRuntimeState): void {
  state.perHero.clear();
  state.shatterResistStatusByTarget.clear();
  state.emberBlessingAsStatusByTarget.clear();
  state.attackSpeedSlows.clear();
  state.rallyAllyHasteStatusByTarget.clear();
  state.rallyTowerAsStatusByTarget.clear();
  state.knownShieldedTargets.clear();
  state.lastGlobalMaintenanceTick = Number.NEGATIVE_INFINITY;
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
    steadyMarchCompHasteStatusId: null,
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

export function hasActiveShield(unit: Pick<UnitState, 'shield' | 'statuses'>): boolean {
  if (Number.isFinite(unit.shield) && unit.shield > 0) {
    return true;
  }
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const st = unit.statuses[i];
    if (
      st &&
      st.kind === 'shield' &&
      st.remainingTicks > 0 &&
      Number.isFinite(st.magnitude) &&
      st.magnitude > 0
    ) {
      return true;
    }
  }
  return false;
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
): void {
  if (!isUnitLiving(unit) || !Number.isFinite(durationTicks) || durationTicks <= 0) {
    return;
  }
  if (!Number.isFinite(magnitude) || magnitude <= 0) {
    return;
  }

  const existingId = map.get(unit.id);
  if (existingId) {
    const existing = unit.statuses.find(
      (s) => s.id === existingId && s.kind === kind && s.remainingTicks > 0,
    );
    if (existing) {
      existing.remainingTicks = Math.max(existing.remainingTicks, Math.round(durationTicks));
      existing.magnitude = replaceMagnitude
        ? magnitude
        : Math.max(existing.magnitude, magnitude);
      if (kind === 'shield') {
        recomputeUnitShieldLocal(unit);
      }
      return;
    }
  }

  const prevLen = unit.statuses.length;
  ctx.applyStatus(unit.id, {
    kind,
    sourceId,
    remainingTicks: Math.round(durationTicks),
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
    if (heroState.steadyMarchCompHasteStatusId) {
      removeTrackedStatusById(hero, heroState.steadyMarchCompHasteStatusId);
      heroState.steadyMarchCompHasteStatusId = null;
    }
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
    return;
  }

  heroState.unyieldingMendNextReadyTick = nowTick + UNYIELDING_MEND_COOLDOWN_TICKS;
  for (const id of unseenHostileCcIds) {
    heroState.seenCcStatusIds.add(id);
  }
  ctx.applyHeal(hero.id, hero.id, maxHp * UNYIELDING_MEND_HEAL_HP_RATIO);
}

const ZONE_REFRESH_SLOW_MAX_TICKS = 4;
const STEADY_MARCH_MAX_ZONE_SLOW_CLAMP = 0.85;

function removeTrackedStatusById(unit: UnitState, statusId: string | null): void {
  if (!statusId) return;
  const idx = unit.statuses.findIndex((s) => s.id === statusId);
  if (idx >= 0) {
    unit.statuses.splice(idx, 1);
  }
}

/**
 * 12. 磐步铁靴（`steady_march`「稳行」）：
 * - 对常规敌方 `slow`（`remainingTicks > 4`）按状态 ID 幂等将减速幅度削弱 30%；
 * - 对区域每帧刷新型短时 `slow`（`remainingTicks <= 4`，与 `world.ts:updateZones` 精确 `magnitude` 去重协同）
 *   不原地改写 `st.magnitude`（杜绝每帧重复新建减速状态及误触坚韧战袍），改由唯一追踪 `haste` 精确抵消 30% 减速幅度。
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
  let maxScaledNormalSlow = 0;
  let maxUnscaledZoneSlow = 0;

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
      if (mag > maxScaledNormalSlow) {
        maxScaledNormalSlow = mag;
      }
      continue;
    }

    if (st.remainingTicks <= ZONE_REFRESH_SLOW_MAX_TICKS) {
      // 区域每帧刷新短减速：保持原 magnitude 完整不破坏 world.ts 去重，记录后以等效 haste 抵消 30%
      if (mag > maxUnscaledZoneSlow) {
        maxUnscaledZoneSlow = mag;
      }
      continue;
    }

    activeHeroState.seenSlowStatusIds.add(st.id);
    st.magnitude = Math.max(0, mag * slowFactor);
    if (st.magnitude > maxScaledNormalSlow) {
      maxScaledNormalSlow = st.magnitude;
    }
  }

  const clampedZoneSlow = Math.min(STEADY_MARCH_MAX_ZONE_SLOW_CLAMP, maxUnscaledZoneSlow);
  const desiredSlow = Math.max(maxScaledNormalSlow, clampedZoneSlow * slowFactor);
  if (clampedZoneSlow > desiredSlow + 1e-6) {
    const compHaste = (clampedZoneSlow - desiredSlow) / (1 - clampedZoneSlow);
    const existing = activeHeroState.steadyMarchCompHasteStatusId
      ? hero.statuses.find(
          (s) =>
            s.id === activeHeroState.steadyMarchCompHasteStatusId &&
            s.kind === 'haste' &&
            s.remainingTicks > 0,
        )
      : undefined;
    if (existing) {
      existing.magnitude = compHaste;
      existing.remainingTicks = Math.max(existing.remainingTicks, 2);
    } else {
      const beforeLen = hero.statuses.length;
      ctx.applyStatus(hero.id, {
        kind: 'haste',
        sourceId: hero.id,
        remainingTicks: 2,
        magnitude: compHaste,
      });
      const added = hero.statuses.length > beforeLen ? hero.statuses[hero.statuses.length - 1] : undefined;
      activeHeroState.steadyMarchCompHasteStatusId = added?.kind === 'haste' ? added.id : null;
    }
  } else if (activeHeroState.steadyMarchCompHasteStatusId) {
    removeTrackedStatusById(hero, activeHeroState.steadyMarchCompHasteStatusId);
    activeHeroState.steadyMarchCompHasteStatusId = null;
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
): void {
  const nowTick = ctx.world.tick;
  if (state.lastShieldScanTick === nowTick) {
    return;
  }
  state.lastShieldScanTick = nowTick;
  state.knownShieldedTargets.clear();
  const units = ctx.world.units;
  for (let i = 0; i < units.length; i += 1) {
    const u = ctx.getUnit(units[i]!.id) ?? units[i]!;
    if (isUnitLiving(u) && u.team !== heroTeam && hasActiveShield(u)) {
      state.knownShieldedTargets.add(u.id);
    }
  }
}

/**
 * 每帧（60Hz）装备被动驱动入口：
 * - 维护 `iron_thorns` 全局攻速降低恢复；
 * - 英雄阵亡时立即停止所有光环/灼烧/触发并重置临时态；
 * - 驱动 `siege_breaker` 护盾缓存、`lifeline_bastion` 双检、`unyielding_mend` 受控检测、`cinder_aura` 每秒灼烧与 `rally_aura` 光环。
 */
export function onItemPassiveTick(
  ctx: SimContext,
  hero: UnitState,
  state: ItemPassivesRuntimeState,
  magicPen: number,
): void {
  maintainGlobalAttackSpeedSlows(ctx, state);

  if (!isUnitLiving(hero)) {
    const heroState = state.perHero.get(hero.id);
    if (heroState) {
      heroState.tripleVolleyHits = 0;
      heroState.spellbladeReady = false;
      heroState.cinderNextPulseTick = Number.NEGATIVE_INFINITY;
      heroState.seenCcStatusIds.clear();
      heroState.seenSlowStatusIds.clear();
      if (heroState.steadyMarchCompHasteStatusId) {
        removeTrackedStatusById(hero, heroState.steadyMarchCompHasteStatusId);
        heroState.steadyMarchCompHasteStatusId = null;
      }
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

  // 4. 破界星棱 (`shatter_resist`)：技能及持续法伤（星火 W/R 陨坑、灯语者 E）命中敌人 3 秒内降低其 15% 魔抗（原地刷新不叠加）
  if (
    (isSkillHit || effectiveSourceKind === 'dot') &&
    isUnitLiving(target) &&
    heroHasItemPassive(hero, 'shatter_resist')
  ) {
    const mrShred = safeNonNegative(target.magicResist) * SHATTER_RESIST_MR_SHRED_RATIO;
    if (mrShred > 0) {
      upsertTrackedMapStatus(
        ctx,
        target,
        state.shatterResistStatusByTarget,
        'mr_shred',
        hero.id,
        SHATTER_RESIST_DURATION_TICKS,
        mrShred,
      );
    }
  }

  // amount 已经由 SimWorld.applyDamage 吃过一次星林夜佑 (×1.18)，
  // 后置比例真伤需除以 beastBuffDivisor 抵消 applyDamage 对 true 伤害的二次乘算（防 1.18² 叠加）。
  const beastBuffDivisor = hero.statuses.some(
    (s) => s.kind === 'beast_buff' && s.remainingTicks > 0,
  )
    ? BEAST_BUFF_DAMAGE_MULT
    : 1;

  // 1. 破城重剑 (`siege_breaker`)：对护盾、盾兵和攻城车额外造成 20% 伤害
  if (
    effectiveSourceKind !== 'other' &&
    isUnitLiving(target) &&
    heroHasItemPassive(hero, 'siege_breaker')
  ) {
    const currentlyShielded = hasActiveShield(target);
    const wasTrackedShielded = state.knownShieldedTargets.has(target.id);
    const hasShieldBonus =
      currentlyShielded || options.targetHadShield === true || wasTrackedShielded;
    const isSiegeOrShieldMinion =
      target.minionArchetype === 'shield' || target.minionArchetype === 'siege';

    if (hasShieldBonus || isSiegeOrShieldMinion) {
      ctx.applyDamage({
        sourceId: hero.id,
        targetId: target.id,
        amount: (amount * SIEGE_BREAKER_BONUS_DAMAGE_RATIO) / beastBuffDivisor,
        damageType: 'true',
        sourceKind: 'other',
        originPos,
      });
    }
  }

  // 若本击已击碎护盾，统一清理护盾缓存，避免同帧后续攻击误判仍有盾
  if (!hasActiveShield(target) && state.knownShieldedTargets.has(target.id)) {
    state.knownShieldedTargets.delete(target.id);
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
      const maxHp = safeNonNegative(target.maxHp);
      const hpRatio =
        options.targetHpRatio !== undefined
          ? options.targetHpRatio
          : maxHp > 0
            ? (hasActiveShield(target)
                ? safeNonNegative(target.hp)
                : Math.min(maxHp, safeNonNegative(target.hp) + amount)) / maxHp
            : 0;
      const heroState = getOrCreateHeroState(state, hero.id);
      if (hpRatio > AMBUSH_EDGE_HP_THRESHOLD && nowTick >= heroState.ambushNextReadyTick) {
        heroState.ambushNextReadyTick = nowTick + AMBUSH_EDGE_COOLDOWN_TICKS;
        ctx.applyDamage({
          sourceId: hero.id,
          targetId: target.id,
          amount: (amount * AMBUSH_EDGE_BONUS_DAMAGE_RATIO) / beastBuffDivisor,
          damageType: 'true',
          sourceKind: 'other',
          originPos,
        });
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
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: bonusPhysical,
            damageType: 'physical',
            armorPen: safeNonNegative(options.armorPen),
            sourceKind: 'other',
            originPos,
          });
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
      ctx.applyDamage({
        sourceId: hero.id,
        targetId: target.id,
        amount: bonusMagic,
        damageType: 'magic',
        magicPen: safeNonNegative(options.magicPen),
        sourceKind: 'other',
        originPos,
      });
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

  // 7. 烽垣重铠 (`iron_thorns`)：近战反伤 + 攻速降低
  if (
    options.allowThornsReflect &&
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
