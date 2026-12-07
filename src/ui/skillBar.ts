import { getHeroDefinition, getSkillRankIndex } from '../data/heroes';
import type {
  HeroDefinition,
  HeroId,
  HeroRole,
  SkillDefinition,
  SkillSlot,
  SkillTargetType,
} from '../data/types';
import {
  SIM_TICK_RATE,
  type SimWorldView,
  type UnitState,
} from '../sim/contracts';
import {
  DUSKBELL_E_PULL_DISTANCE,
  DUSKBELL_E_RADIUS,
  DUSKBELL_E_SILENCE_TICKS_BY_RANK,
  DUSKBELL_MAX_CHIME_STACKS,
  DUSKBELL_PASSIVE_AP_RATIO,
  DUSKBELL_PASSIVE_BASE,
  DUSKBELL_PASSIVE_DR_PER_STACK,
  DUSKBELL_PASSIVE_GUARD_DR,
  DUSKBELL_PASSIVE_HITS_PER_STACK,
  DUSKBELL_PASSIVE_HP_RATIO,
  DUSKBELL_PASSIVE_LEVEL_DAMAGE,
  DUSKBELL_PASSIVE_RADIUS,
  DUSKBELL_PASSIVE_SHIELD_BASE,
  DUSKBELL_PASSIVE_SHIELD_HP_RATIO,
  DUSKBELL_PASSIVE_SLOW_MAGNITUDE,
  DUSKBELL_PASSIVE_SLOW_TICKS,
  DUSKBELL_Q_KNOCKBACK_DISTANCE,
  DUSKBELL_Q_MR_SHRED_RATIO,
  DUSKBELL_Q_MR_SHRED_TICKS,
  DUSKBELL_Q_RANGE,
  DUSKBELL_R_ALLY_DR,
  DUSKBELL_R_DURATION_TICKS,
  DUSKBELL_R_EXPIRY_BURST_RATIO,
  DUSKBELL_R_EXPIRY_SHIELD_BASE,
  DUSKBELL_R_EXPIRY_SHIELD_HP_RATIO,
  DUSKBELL_R_PULSE_AP_RATIO,
  DUSKBELL_R_PULSE_BASE,
  DUSKBELL_R_PULSE_HP_RATIO,
  DUSKBELL_R_PULSE_INTERVAL_TICKS,
  DUSKBELL_R_RADIUS,
  DUSKBELL_R_STUN_TICKS_BY_RANK,
  DUSKBELL_R_ZONE_SLOW,
  DUSKBELL_W_ALLY_SHIELD_RATIO,
  DUSKBELL_W_DAMAGE_REDUCTION,
  DUSKBELL_W_ENEMY_SLOW_MAGNITUDE,
  DUSKBELL_W_RADIUS,
  DUSKBELL_W_TOWER_SHIELD_RATIO,
  type DuskbellHudSnapshot,
} from '../sim/heroes/duskbell';
import {
  WAYWEAVER_E_PULL_MAX_DISTANCE,
  WAYWEAVER_E_RANGE,
  WAYWEAVER_E_SELF_HASTE,
  WAYWEAVER_E_SLOW_MAGNITUDE,
  WAYWEAVER_PASSIVE_AP_RATIO,
  WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE,
  WAYWEAVER_PASSIVE_BASE,
  WAYWEAVER_PASSIVE_BONUS_RANGE,
  WAYWEAVER_PASSIVE_LEVEL_DAMAGE,
  WAYWEAVER_PASSIVE_MANA_REFUND,
  WAYWEAVER_PASSIVE_SHRED_RATIO,
  WAYWEAVER_PASSIVE_SLOW_MAGNITUDE,
  WAYWEAVER_PASSIVE_SPLASH_RADIUS,
  WAYWEAVER_Q_DELAY_TICKS,
  WAYWEAVER_Q_RADIUS,
  WAYWEAVER_Q_RALLY_AS,
  WAYWEAVER_Q_RALLY_HASTE,
  WAYWEAVER_Q_RALLY_MIN_ENEMIES,
  WAYWEAVER_Q_ROOT_TICKS_BY_RANK,
  WAYWEAVER_R_ALLY_AS_BY_RANK,
  WAYWEAVER_R_DURATION_TICKS,
  WAYWEAVER_R_LV12_EXPIRY_RATIO,
  WAYWEAVER_R_PULSE_AP_RATIO,
  WAYWEAVER_R_PULSE_BASE_BY_RANK,
  WAYWEAVER_R_PULSE_INTERVAL_TICKS,
  WAYWEAVER_R_RADIUS,
  WAYWEAVER_R_RANGE,
  WAYWEAVER_R_ROOT_TICKS_BY_RANK,
  WAYWEAVER_R_SHRED_RATIO_BY_RANK,
  WAYWEAVER_W_ALLY_AS_BY_RANK,
  WAYWEAVER_W_DURATION_TICKS,
  WAYWEAVER_W_HEAVY_ARMOR_SHRED_RATIO,
  WAYWEAVER_W_TOTAL_PULSES,
  WAYWEAVER_W_TOWER_AS,
  type WayweaverHudSnapshot,
} from '../sim/heroes/wayweaver';
import {
  IRONWALL_E_ARMOR_SHRED_RATIOS,
  IRONWALL_E_ARMOR_SHRED_TICKS,
  IRONWALL_MAX_ROCK_STACKS,
  IRONWALL_PASSIVE_DR_PER_STACK,
  IRONWALL_PASSIVE_SHIELD_BASE,
  IRONWALL_PASSIVE_SHIELD_HP_RATIO,
  IRONWALL_PASSIVE_SHOCKWAVE_BASE,
  IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO,
  IRONWALL_PASSIVE_SHOCKWAVE_RADIUS,
  IRONWALL_PASSIVE_SLOW_MAGNITUDE,
  IRONWALL_PASSIVE_SLOW_TICKS,
  IRONWALL_Q_DASH_DISTANCE,
  IRONWALL_Q_REFUND_MIN_HITS,
  IRONWALL_Q_REFUND_RATIO,
  IRONWALL_R_DETONATE_RATIO,
  IRONWALL_R_INITIAL_RATIO,
  IRONWALL_R_PERIODIC_RATIO,
  IRONWALL_W_DAMAGE_REDUCTION,
  IRONWALL_W_TOWER_SHARE_RADIUS,
  IRONWALL_W_TOWER_SHIELD_RATIO,
  type IronwallHudSnapshot,
} from '../sim/heroes/ironwall';
import {
  LANTERNKEEPER_AFTERGLOW_HASTE,
  LANTERNKEEPER_AFTERGLOW_MANA_PER_SEC,
  LANTERNKEEPER_AFTERGLOW_TICKS,
  LANTERNKEEPER_E_ALLY_AS,
  LANTERNKEEPER_E_ALLY_HASTE,
  LANTERNKEEPER_E_DURATION_TICKS,
  LANTERNKEEPER_E_ENEMY_SLOW,
  LANTERNKEEPER_E_TOTAL_PULSES,
  LANTERNKEEPER_MARK_ALLY_DMG_AMP,
  LANTERNKEEPER_PASSIVE_AP_RATIO,
  LANTERNKEEPER_PASSIVE_BASE_DAMAGE,
  LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE,
  LANTERNKEEPER_Q_DAMAGE_RATIO,
  LANTERNKEEPER_Q_LOW_HP_HEAL_MULT,
  LANTERNKEEPER_R_BLOCKED_HEAL_RATIO,
  LANTERNKEEPER_R_DURATION_TICKS,
  LANTERNKEEPER_R_LV12_TOWER_DR,
  LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO,
  LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE,
  LANTERNKEEPER_R_TOWER_RADIUS,
  LANTERNKEEPER_W_DURATION_TICKS,
  LANTERNKEEPER_W_HERO_HASTE,
  LANTERNKEEPER_W_TOWER_AS_BUFF,
  LANTERNKEEPER_W_TOWER_SHIELD_MULT,
  type LanternkeeperHudSnapshot,
} from '../sim/heroes/lanternkeeper';
import { isCanonicalHeroId, sanitizeHeroLevel } from '../sim/heroes/leveling';
import {
  NIGHTSWALLOW_E_DR_MAGNITUDE,
  NIGHTSWALLOW_E_SILENCE_TICKS,
  NIGHTSWALLOW_OUT_OF_COMBAT_TICKS,
  NIGHTSWALLOW_PASSIVE_AD_RATIO,
  NIGHTSWALLOW_PASSIVE_AP_RATIO,
  NIGHTSWALLOW_PASSIVE_BASE_DAMAGE,
  NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE,
  NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO,
  NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO,
  NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS,
  NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS,
  NIGHTSWALLOW_R_LV12_STUN_TICKS,
  NIGHTSWALLOW_R_SPLASH_RADIUS,
  type NightswallowHudSnapshot,
} from '../sim/heroes/nightswallow';
import {
  STARSPARK_BURN_DPS_PER_STACK_AP_RATIO,
  STARSPARK_BURN_DPS_PER_STACK_BASE,
  STARSPARK_BURN_DURATION_TICKS,
  STARSPARK_CHAIN_AP_RATIO,
  STARSPARK_CHAIN_BASE_DAMAGE,
  STARSPARK_CHAIN_DETONATE_RADIUS,
  STARSPARK_CHAIN_LEVEL_DAMAGE,
  STARSPARK_E_MANA_MAX_TARGETS,
  STARSPARK_E_MANA_PER_HIT,
  STARSPARK_E_RADIUS,
  STARSPARK_MAX_BURN_STACKS,
  STARSPARK_Q_BASE_RADIUS,
  STARSPARK_Q_DELAY_TICKS,
  STARSPARK_Q_EXPANDED_RADIUS,
  STARSPARK_R_CRATER_DURATION_TICKS,
  STARSPARK_R_CRATER_PULSE_AP_RATIO,
  STARSPARK_R_CRATER_PULSE_BASE,
  STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
  STARSPARK_R_DELAY_TICKS,
  STARSPARK_R_MINI_METEOR_COUNT,
  STARSPARK_R_MINI_METEOR_DAMAGE_RATIO,
  STARSPARK_R_RADIUS,
  STARSPARK_R_STUN_TICKS,
  STARSPARK_W_DURATION_TICKS,
  STARSPARK_W_SLOW_MAGNITUDE,
  STARSPARK_W_TOTAL_PULSES,
  type StarsparkHudSnapshot,
} from '../sim/heroes/starspark';
import {
  TIDEBREAKER_E_MARK_HEAL_BASE,
  TIDEBREAKER_E_MARK_HEAL_HP_RATIO,
  TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS,
  TIDEBREAKER_E_MARK_TICKS,
  TIDEBREAKER_E_RANGE,
  TIDEBREAKER_E_SLOW_BY_RANK,
  TIDEBREAKER_MAX_MISSING_HP_RATIO,
  TIDEBREAKER_PASSIVE_AS_PER_MISSING_RATIO,
  TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO,
  TIDEBREAKER_Q2_EXECUTE_HP_RATIO,
  TIDEBREAKER_Q2_EXECUTE_MULT,
  TIDEBREAKER_Q2_RADIUS,
  TIDEBREAKER_Q_DASH_DISTANCE,
  TIDEBREAKER_Q_MIN_DASH_DISTANCE,
  TIDEBREAKER_R_KILL_REFUND_PER_KILL,
  TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS,
  TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO,
  TIDEBREAKER_R_MAX_KILL_REFUND,
  TIDEBREAKER_R_MAX_MISSING_BONUS,
  TIDEBREAKER_R_MULTI_TARGET_DECAY_PER_HIT,
  TIDEBREAKER_R_MULTI_TARGET_MIN_MULT,
  TIDEBREAKER_R_RANGE,
  TIDEBREAKER_W_BURST_RADIUS,
  TIDEBREAKER_W_DR,
  TIDEBREAKER_W_HEAL_RATIO_BY_RANK,
  TIDEBREAKER_W_MAX_STORED_HP_RATIO,
  TIDEBREAKER_W_RECORD_RATIO,
  type TidebreakerHudSnapshot,
} from '../sim/heroes/tidebreaker';
import {
  WINDPLUME_E_BOSS_DAMAGE_CAPS,
  WINDPLUME_E_SPECIAL_ARMOR_PEN,
  WINDPLUME_KITE_MOVE_THRESHOLD,
  WINDPLUME_MAX_STACKS,
  WINDPLUME_PIERCING_SHOT_AD_RATIO,
  WINDPLUME_PIERCING_SHOT_INTERVAL,
  WINDPLUME_Q_MAX_PIERCE_TARGETS,
  WINDPLUME_Q_REPEAT_HIT_MULT,
  WINDPLUME_Q_SPREAD_ANGLES_RAD,
  WINDPLUME_R_BONUS_MULT,
  WINDPLUME_R_LONG_RANGE_THRESHOLD,
  WINDPLUME_R_TAILWIND_HASTE,
  WINDPLUME_R_TAILWIND_TICKS,
  WINDPLUME_STACK_AS_PER_STACK,
  WINDPLUME_STACK_DURATION_TICKS,
  WINDPLUME_STACK_MS_PER_STACK,
  WINDPLUME_W_DASH_DISTANCE,
  WINDPLUME_W_RANGE_BONUS,
  WINDPLUME_W_RANGE_BUFF_TICKS,
  WINDPLUME_W_SLOW_MAGNITUDE,
  type WindplumeHudSnapshot,
} from '../sim/heroes/windplume';
import {
  AMBUSH_EDGE_BONUS_DAMAGE_RATIO,
  AMBUSH_EDGE_HP_THRESHOLD,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
  LIFELINE_BASTION_HP_THRESHOLD,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
  TRIPLE_VOLLEY_CURRENT_HP_RATIO,
  UNYIELDING_MEND_HEAL_HP_RATIO,
  heroHasItemPassive,
  type ItemPassivesHudSnapshot,
} from '../sim/items/passives';
import { computeEffectiveCooldown } from '../sim/items/stats';
import { renderHeroSilhouetteSvg, renderSkillGlyphSvg } from './icons';
import './skillBar.css';

export interface HeroHudSnapshots {
  readonly windplume?: WindplumeHudSnapshot;
  readonly ironwall?: IronwallHudSnapshot;
  readonly tidebreaker?: TidebreakerHudSnapshot;
  readonly nightswallow?: NightswallowHudSnapshot;
  readonly starspark?: StarsparkHudSnapshot;
  readonly lanternkeeper?: LanternkeeperHudSnapshot;
  readonly duskbell?: DuskbellHudSnapshot;
  readonly wayweaver?: WayweaverHudSnapshot;
  readonly itemPassives?: ItemPassivesHudSnapshot;
}

export type SkillBlockedReason =
  | 'dead'
  | 'locked'
  | 'control'
  | 'root'
  | 'cooldown'
  | 'oom';

export interface SkillSlotViewModel {
  readonly slot: SkillSlot;
  readonly keyLabel: 'Q' | 'F' | 'E' | 'R';
  readonly def: SkillDefinition;
  readonly unlocked: boolean;
  readonly rank: number;
  readonly maxRank: number;
  readonly manaCost: number;
  readonly hasEnoughMana: boolean;
  readonly cooldownSeconds: number;
  readonly maxCooldownSeconds: number;
  readonly activeBuffSeconds: number;
  readonly activeBuffMaxSeconds?: number;
  readonly freeRecast?: boolean;
  readonly blockedReason: SkillBlockedReason | null;
  readonly ready: boolean;
  readonly castShapeTag?: string;
  readonly rangeLabel?: string;
}

export type SkillFormulaKind = 'damage' | 'shield' | 'heal' | 'percent_hp' | 'utility';
export type SkillFormulaTone = 'physical' | 'magic' | 'true' | 'shield' | 'heal' | 'utility';

export interface SkillFormulaLiveStats {
  readonly rank: number;
  readonly unlocked: boolean;
  readonly attackDamage: number;
  readonly abilityPower: number;
  readonly maxHp: number;
  /** 英雄当前等级（用于夜燕 F 同步估算伴随触发的「衔羽破绽」被动魔法伤害） */
  readonly level?: number;
  /** 当前生命值（用于断潮客「逆潮」低血增伤与大招残血加成实时估算） */
  readonly hp?: number;
  /** 英雄是否存活（断潮客阵亡时与实机一致，不计低血增伤） */
  readonly alive?: boolean;
  /** 断潮客 W「饮潮架势」当前已蓄存反震伤害 */
  readonly stanceStoredDamage?: number;
  /** 断潮客是否处于二段「回潮斩」免费窗口（显示 <35% 血 +30% 斩杀估算） */
  readonly tidebreakerQ2Ready?: boolean;
  /** 是否持有「烽火祝祷炉（薪火相传）」唯一被动（英雄治/盾 +22%、护塔盾 +11%） */
  readonly hasEmberBlessing?: boolean;
}

export interface SkillFormulaDisplay {
  readonly kind: SkillFormulaKind;
  readonly tone: SkillFormulaTone;
  readonly label: string;
  readonly expression: string;
  readonly formulaText: string;
  readonly estimateText: string | null;
  readonly estimateValue: number | null;
}

export type PassiveFormulaTone = 'physical' | 'magic' | 'defense' | 'utility';

export interface PassiveFormulaLiveStats {
  readonly level: number;
  readonly maxHp: number;
  readonly attackDamage: number;
  readonly abilityPower: number;
  /** 当前生命值（断潮客「孤舟逆潮」低血增伤实时估算用，省略时按满血处理） */
  readonly hp?: number;
  /** 是否存活（断潮客阵亡时与实机一致，不计低血增伤；省略时默认存活） */
  readonly alive?: boolean;
  /** 是否持有「烽火祝祷炉（薪火相传）」唯一被动（铁壁/暮钟被动护盾 +22%） */
  readonly hasEmberBlessing?: boolean;
}

export interface FormattedPassiveFormula {
  readonly formulaText: string;
  readonly estimateText?: string;
  readonly tone: PassiveFormulaTone;
}

export interface SkillBarViewModel {
  readonly heroDef: HeroDefinition;
  readonly level: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly mana: number;
  readonly maxMana: number;
  readonly attackDamage?: number;
  readonly abilityPower?: number;
  readonly hasEmberBlessing?: boolean;
  readonly xp: number;
  readonly xpToNext: number;
  readonly alive: boolean;
  readonly slots: readonly SkillSlotViewModel[];
  readonly windplume?: WindplumeHudSnapshot;
  readonly ironwall?: IronwallHudSnapshot;
  readonly tidebreaker?: TidebreakerHudSnapshot;
  readonly nightswallow?: NightswallowHudSnapshot;
  readonly starspark?: StarsparkHudSnapshot;
  readonly lanternkeeper?: LanternkeeperHudSnapshot;
  readonly duskbell?: DuskbellHudSnapshot;
  readonly wayweaver?: WayweaverHudSnapshot;
  readonly itemPassives?: ItemPassivesHudSnapshot;
}

export interface SkillBarActions {
  readonly onCastSkill: (slot: SkillSlot) => void;
  readonly onHoverSkill?: (slot: SkillSlot | null) => void;
}

export interface SkillBarHandle {
  update(vm: SkillBarViewModel): void;
  setTooltipSlot(slot: SkillSlot | 'P' | null): void;
  destroy(): void;
}

const SLOTS: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];

/**
 * 键位规范（制作人 20:02 拍板）：WASD 移动占用 W 键，二技能（W 槽）键帽统一显示为 F。
 */
export const SKILL_KEY_LABEL: Readonly<Record<SkillSlot, 'Q' | 'F' | 'E' | 'R'>> = Object.freeze({
  Q: 'Q',
  W: 'F',
  E: 'E',
  R: 'R',
});

const ALL_HERO_ROLES: readonly HeroRole[] = [
  'tank',
  'fighter',
  'assassin',
  'mage',
  'marksman',
  'support',
];

const SKILLBAR_ROLE_LABELS: Readonly<Record<HeroRole, string>> = Object.freeze({
  tank: '坦克',
  fighter: '战士',
  assassin: '刺客',
  mage: '法师',
  marksman: '射手',
  support: '辅助',
});

const ROOT_BLOCKED_MOBILITY_SKILL_IDS: ReadonlySet<string> = new Set([
  'ironwall_q',
  'tidebreaker_q',
  'windplume_w',
  'nightswallow_w',
]);

const CONE_CAST_SKILL_IDS: ReadonlySet<string> = new Set([
  'windplume_q',
  'duskbell_q',
]);

const TARGET_TYPE_TOOLTIP_LABELS: Readonly<Record<SkillTargetType, string>> = Object.freeze({
  direction: '方向',
  point: '落点',
  self: '自身',
  enemy_unit: '锁敌',
  ally_or_tower: '友军/塔',
});

function hasActiveHeroStatus(
  hero: Pick<UnitState, 'statuses'>,
  kind: 'stun' | 'silence' | 'root',
): boolean {
  if (!Array.isArray(hero.statuses)) {
    return false;
  }
  for (let i = 0; i < hero.statuses.length; i += 1) {
    const st = hero.statuses[i];
    if (st && st.kind === kind && Number.isFinite(st.remainingTicks) && st.remainingTicks > 0) {
      return true;
    }
  }
  return false;
}

function isSkillBlockedByRoot(def: SkillDefinition, isFreeQ2: boolean): boolean {
  if (def.id === 'tidebreaker_q' && isFreeQ2) {
    return false;
  }
  return ROOT_BLOCKED_MOBILITY_SKILL_IDS.has(def.id);
}

function resolveSkillCastShapeTag(def: SkillDefinition, isFreeQ2: boolean): string {
  if (def.id === 'tidebreaker_q' && isFreeQ2) {
    return '自身';
  }
  if (ROOT_BLOCKED_MOBILITY_SKILL_IDS.has(def.id)) {
    return '突进';
  }
  if (CONE_CAST_SKILL_IDS.has(def.id)) {
    return '扇形';
  }
  switch (def.targetType) {
    case 'direction':
      return '方向';
    case 'point':
      return '落点';
    case 'self':
      return '自身';
    case 'enemy_unit':
      return '锁敌';
    case 'ally_or_tower':
      return '护友';
    default:
      return '技能';
  }
}

function resolveSkillRangeLabel(def: SkillDefinition, isFreeQ2: boolean): string {
  if (def.id === 'tidebreaker_q' && isFreeQ2) {
    return `自身 · ${TIDEBREAKER_Q2_RADIUS}码`;
  }
  const shapeLabel = TARGET_TYPE_TOOLTIP_LABELS[def.targetType] ?? '技能';
  if (def.id === 'lanternkeeper_r') {
    return `${shapeLabel} · 全图`;
  }
  if (def.targetType === 'self') {
    const safeRadius = finiteNonNegative(def.radius, 0);
    return safeRadius > 0 ? `${shapeLabel} · ${Math.round(safeRadius)}码` : `${shapeLabel} · 强化`;
  }
  const safeRange = finiteNonNegative(def.range, 0);
  if (safeRange > 0) {
    return `${shapeLabel} · ${Math.round(safeRange)}码`;
  }
  const safeRadius = finiteNonNegative(def.radius, 0);
  if (safeRadius > 0) {
    return `${shapeLabel} · ${Math.round(safeRadius)}码`;
  }
  return shapeLabel;
}

function finiteNonNegative(val: number | undefined, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.max(0, val) : fallback;
}

function formatFormulaNumber(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(Number(rounded.toFixed(2)));
}

function formatPercentRatio(ratio: number): string {
  const pct = Math.round(ratio * 10000) / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(2))}%`;
}

function getSkillFormulaClarificationSuffix(def: SkillDefinition): string {
  switch (def.id) {
    case 'windplume_q': {
      const arrows = WINDPLUME_Q_SPREAD_ANGLES_RAD.length;
      const maxMult = formatFormulaNumber(1 + (arrows - 1) * WINDPLUME_Q_REPEAT_HIT_MULT);
      return `（单箭最多穿透${WINDPLUME_Q_MAX_PIERCE_TARGETS}敌 · ${arrows}箭贴脸最高 ${maxMult}×）`;
    }
    case 'windplume_w': {
      const slowPct = formatPercentRatio(WINDPLUME_W_SLOW_MAGNITUDE);
      const rangeSec = formatFormulaNumber(WINDPLUME_W_RANGE_BUFF_TICKS / SIM_TICK_RATE);
      return `（滑步${WINDPLUME_W_DASH_DISTANCE}码 · 气旋${slowPct}减速击退 · ${rangeSec}s射程+${WINDPLUME_W_RANGE_BONUS}）`;
    }
    case 'windplume_e': {
      const caps = WINDPLUME_E_BOSS_DAMAGE_CAPS.map(formatFormulaNumber).join('/');
      const pens = WINDPLUME_E_SPECIAL_ARMOR_PEN.map((p) => `+${formatFormulaNumber(p)}`).join('/');
      return `（单次上限 ${caps} · 对空/攻城车 ${pens} 穿甲）`;
    }
    case 'windplume_r': {
      const bonusPct = formatPercentRatio(WINDPLUME_R_BONUS_MULT - 1);
      const twSec = formatFormulaNumber(WINDPLUME_R_TAILWIND_TICKS / SIM_TICK_RATE);
      const twHaste = formatPercentRatio(WINDPLUME_R_TAILWIND_HASTE);
      return `（${formatFormulaNumber(def.range)}码贯通 · 对空/${WINDPLUME_R_LONG_RANGE_THRESHOLD}码外+${bonusPct} · 12级${twSec}s顺风+${twHaste}移速）`;
    }
    case 'ironwall_q':
      return `（${IRONWALL_Q_DASH_DISTANCE}码顶盾聚拢 · 命中≥${IRONWALL_Q_REFUND_MIN_HITS}敌返${formatPercentRatio(IRONWALL_Q_REFUND_RATIO)}冷却）`;
    case 'ironwall_w':
      return `（护盾+${formatPercentRatio(IRONWALL_W_DAMAGE_REDUCTION)}减伤 · ${IRONWALL_W_TOWER_SHARE_RADIUS}码护塔+${formatPercentRatio(IRONWALL_W_TOWER_SHIELD_RATIO)}分盾）`;
    case 'ironwall_e': {
      const radius = formatFormulaNumber(def.radius ?? 220);
      const durs = (def.duration && def.duration.length > 0 ? def.duration : [2, 2.8])
        .map(formatFormulaNumber)
        .join('/');
      const shreds = IRONWALL_E_ARMOR_SHRED_RATIOS.map(formatPercentRatio).join('/');
      const shredSec = formatFormulaNumber(IRONWALL_E_ARMOR_SHRED_TICKS / SIM_TICK_RATE);
      return `（${radius}码嘲讽 ${durs}s · 破甲 ${shreds} 持续${shredSec}s）`;
    }
    case 'ironwall_r':
      return `（${formatPercentRatio(IRONWALL_R_INITIAL_RATIO)}瞬发+${formatPercentRatio(IRONWALL_R_PERIODIC_RATIO)}震伤 · 12级+${formatPercentRatio(IRONWALL_R_DETONATE_RATIO)}二爆）`;
    case 'nightswallow_q':
      return `（单刃 · 交汇主目标 ${formatFormulaNumber(1 + NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO)}×）`;
    case 'nightswallow_w':
      return '（背刺/印记触发 · 另附衔羽破绽）';
    case 'nightswallow_e': {
      const silences = NIGHTSWALLOW_E_SILENCE_TICKS.map((t) =>
        formatFormulaNumber(t / SIM_TICK_RATE),
      ).join('/');
      const drPct = formatPercentRatio(NIGHTSWALLOW_E_DR_MAGNITUDE);
      return `（沉默 ${silences}s · ${drPct}闪避减伤）`;
    }
    case 'nightswallow_r': {
      const execPcts = NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS.map(formatPercentRatio).join('/');
      const caps = NIGHTSWALLOW_R_BOSS_EXECUTE_CAPS.map(formatFormulaNumber).join('/');
      const stunSec = formatFormulaNumber(NIGHTSWALLOW_R_LV12_STUN_TICKS / SIM_TICK_RATE);
      return `（三段总伤 · +${execPcts}已损血斩杀，首领上限 ${caps} · 12级${stunSec}s眩晕+${NIGHTSWALLOW_R_SPLASH_RADIUS}码溢出真伤）`;
    }
    case 'starspark_q': {
      const delaySec = formatFormulaNumber(STARSPARK_Q_DELAY_TICKS / SIM_TICK_RATE);
      return `（${delaySec}s延迟 · ${STARSPARK_Q_BASE_RADIUS}码 / 命中星灼扩至${STARSPARK_Q_EXPANDED_RADIUS}码）`;
    }
    case 'starspark_w': {
      const durSec = formatFormulaNumber(STARSPARK_W_DURATION_TICKS / SIM_TICK_RATE);
      return `（${durSec}秒${STARSPARK_W_TOTAL_PULSES}跳总伤）`;
    }
    case 'starspark_e': {
      const manas = STARSPARK_E_MANA_PER_HIT.map(formatFormulaNumber).join('/');
      return `（${STARSPARK_E_RADIUS}码聚怪 · 每敌回${manas}蓝，上限${STARSPARK_E_MANA_MAX_TARGETS}敌）`;
    }
    case 'starspark_r': {
      const delaySec = formatFormulaNumber(STARSPARK_R_DELAY_TICKS / SIM_TICK_RATE);
      const stunSec = formatFormulaNumber(STARSPARK_R_STUN_TICKS / SIM_TICK_RATE);
      const craterSec = formatFormulaNumber(STARSPARK_R_CRATER_DURATION_TICKS / SIM_TICK_RATE);
      return `（${delaySec}s预警 · ${STARSPARK_R_RADIUS}码${stunSec}s眩晕+${craterSec}s陨坑 · 12级+${STARSPARK_R_MINI_METEOR_COUNT}颗小星陨）`;
    }
    case 'lanternkeeper_q': {
      const lowHpBonus = formatPercentRatio(LANTERNKEEPER_Q_LOW_HP_HEAL_MULT - 1);
      const dmgRatio = formatPercentRatio(LANTERNKEEPER_Q_DAMAGE_RATIO);
      return `（低血治疗+${lowHpBonus} · 对敌${dmgRatio}魔伤）`;
    }
    case 'lanternkeeper_w': {
      const durSec = formatFormulaNumber(LANTERNKEEPER_W_DURATION_TICKS / SIM_TICK_RATE);
      const towerShieldPct = formatPercentRatio(LANTERNKEEPER_W_TOWER_SHIELD_MULT - 1);
      const towerAsPct = formatPercentRatio(LANTERNKEEPER_W_TOWER_AS_BUFF);
      const heroHastePct = formatPercentRatio(LANTERNKEEPER_W_HERO_HASTE);
      return `（${durSec}秒护盾 · 护塔+${towerShieldPct}盾/+${towerAsPct}攻速 · 友军+${heroHastePct}移速）`;
    }
    case 'lanternkeeper_e': {
      const durSec = formatFormulaNumber(LANTERNKEEPER_E_DURATION_TICKS / SIM_TICK_RATE);
      const allyHaste = formatPercentRatio(LANTERNKEEPER_E_ALLY_HASTE);
      const allyAs = formatPercentRatio(LANTERNKEEPER_E_ALLY_AS);
      const enemySlow = formatPercentRatio(LANTERNKEEPER_E_ENEMY_SLOW);
      return `（${durSec}秒${LANTERNKEEPER_E_TOTAL_PULSES}跳总伤 · 友军+${allyHaste}移速/+${allyAs}攻速 · 敌${enemySlow}减速/打断冲锋）`;
    }
    case 'lanternkeeper_r': {
      const durs = LANTERNKEEPER_R_DURATION_TICKS.map((t) =>
        formatFormulaNumber(t / SIM_TICK_RATE),
      ).join('/');
      const blockedPct = formatPercentRatio(LANTERNKEEPER_R_BLOCKED_HEAL_RATIO);
      const towerDr = formatPercentRatio(LANTERNKEEPER_R_LV12_TOWER_DR);
      const towerShieldApPct = formatPercentRatio(LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO);
      return `（全图友军 ${durs}s无敌+驱散 · 结束回血+${blockedPct}抵挡伤害 · 12级 ${LANTERNKEEPER_R_TOWER_RADIUS}码护塔${LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE}+${towerShieldApPct}法强盾/+${towerDr}减伤）`;
    }
    case 'tidebreaker_q': {
      const execHp = formatPercentRatio(TIDEBREAKER_Q2_EXECUTE_HP_RATIO);
      const execBonus = formatPercentRatio(TIDEBREAKER_Q2_EXECUTE_MULT - 1);
      return `（一段${TIDEBREAKER_Q_MIN_DASH_DISTANCE}~${TIDEBREAKER_Q_DASH_DISTANCE}码突进 · 免费二段${TIDEBREAKER_Q2_RADIUS}码环斩，低于${execHp}血+${execBonus}斩杀）`;
    }
    case 'tidebreaker_w': {
      const drPct = formatPercentRatio(TIDEBREAKER_W_DR);
      const recPct = formatPercentRatio(TIDEBREAKER_W_RECORD_RATIO);
      const capPct = formatPercentRatio(TIDEBREAKER_W_MAX_STORED_HP_RATIO);
      const healPcts = TIDEBREAKER_W_HEAL_RATIO_BY_RANK.map(formatPercentRatio).join('/');
      return `（${drPct}减伤 · 蓄伤${recPct}上限${capPct}生命 · ${TIDEBREAKER_W_BURST_RADIUS}码反震+按阶${healPcts}回血）`;
    }
    case 'tidebreaker_e': {
      const slows = TIDEBREAKER_E_SLOW_BY_RANK.map(formatPercentRatio).join('/');
      const markSec = formatFormulaNumber(TIDEBREAKER_E_MARK_TICKS / SIM_TICK_RATE);
      const qRedSec = formatFormulaNumber(TIDEBREAKER_E_MARK_Q_CD_REDUCE_TICKS / SIM_TICK_RATE);
      return `（${TIDEBREAKER_E_RANGE}码穿透${slows}减速 · 拉近精英/攻城并${markSec}s裂浪印记减Q冷${qRedSec}s）`;
    }
    case 'tidebreaker_r': {
      const decayPct = formatPercentRatio(TIDEBREAKER_R_MULTI_TARGET_DECAY_PER_HIT);
      const minPct = formatPercentRatio(TIDEBREAKER_R_MULTI_TARGET_MIN_MULT);
      const shredPct = formatPercentRatio(TIDEBREAKER_R_MAJOR_SHIELD_SHRED_RATIO);
      const caps = TIDEBREAKER_R_MAJOR_SHIELD_SHRED_CAPS.map(formatFormulaNumber).join('/');
      const killPct = formatPercentRatio(TIDEBREAKER_R_KILL_REFUND_PER_KILL);
      const maxRefundPct = formatPercentRatio(TIDEBREAKER_R_MAX_KILL_REFUND);
      return `（${TIDEBREAKER_R_RANGE}码破盾贯通 · 多目标每敌-${decayPct}下限${minPct} · 首领削盾${shredPct}上限${caps} · 12级每斩返${killPct}冷上限${maxRefundPct}）`;
    }
    case 'duskbell_q': {
      const shredPct = formatPercentRatio(DUSKBELL_Q_MR_SHRED_RATIO);
      const shredSec = formatFormulaNumber(DUSKBELL_Q_MR_SHRED_TICKS / SIM_TICK_RATE);
      return `（${DUSKBELL_Q_RANGE}码扇形震退${DUSKBELL_Q_KNOCKBACK_DISTANCE}码 · 攻城/精英/首领/巨兽削${shredPct}魔抗${shredSec}s）`;
    }
    case 'duskbell_w': {
      const drPct = formatPercentRatio(DUSKBELL_W_DAMAGE_REDUCTION);
      const allyPct = formatPercentRatio(DUSKBELL_W_ALLY_SHIELD_RATIO);
      const towerPct = formatPercentRatio(DUSKBELL_W_TOWER_SHIELD_RATIO);
      const slowPct = formatPercentRatio(DUSKBELL_W_ENEMY_SLOW_MAGNITUDE);
      return `（自盾+${drPct}减伤 · ${DUSKBELL_W_RADIUS}码友军${allyPct}/护塔${towerPct}分盾 · 周围${slowPct}减速）`;
    }
    case 'duskbell_e': {
      const silSecs = DUSKBELL_E_SILENCE_TICKS_BY_RANK.map((t) =>
        formatFormulaNumber(t / SIM_TICK_RATE),
      ).join('/');
      return `（${DUSKBELL_E_RADIUS}码瞬时沉默${silSecs}s · 向钟心聚拢${DUSKBELL_E_PULL_DISTANCE}码）`;
    }
    case 'duskbell_r': {
      const stunSecs = DUSKBELL_R_STUN_TICKS_BY_RANK.map((t) =>
        formatFormulaNumber(t / SIM_TICK_RATE),
      ).join('/');
      const zoneSec = formatFormulaNumber(DUSKBELL_R_DURATION_TICKS / SIM_TICK_RATE);
      const pulseCount = Math.floor(DUSKBELL_R_DURATION_TICKS / DUSKBELL_R_PULSE_INTERVAL_TICKS);
      const slowPct = formatPercentRatio(DUSKBELL_R_ZONE_SLOW);
      const allyDr = formatPercentRatio(DUSKBELL_R_ALLY_DR);
      const expPct = formatPercentRatio(DUSKBELL_R_EXPIRY_BURST_RATIO);
      const expShieldHpPct = formatPercentRatio(DUSKBELL_R_EXPIRY_SHIELD_HP_RATIO);
      return `（${DUSKBELL_R_RADIUS}码眩晕${stunSecs}s · ${zoneSec}s结界${pulseCount}跳敌${slowPct}减速/友${allyDr}减伤 · 12级结束+${expPct}二震及${DUSKBELL_R_EXPIRY_SHIELD_BASE}+${expShieldHpPct}最大生命护友盾）`;
    }
    case 'wayweaver_q': {
      const delaySec = formatFormulaNumber(WAYWEAVER_Q_DELAY_TICKS / SIM_TICK_RATE);
      const roots = WAYWEAVER_Q_ROOT_TICKS_BY_RANK.map((t) =>
        formatFormulaNumber(t / SIM_TICK_RATE),
      ).join('/');
      const asPct = formatPercentRatio(WAYWEAVER_Q_RALLY_AS);
      const msPct = formatPercentRatio(WAYWEAVER_Q_RALLY_HASTE);
      return `（${delaySec}s延迟 · ${WAYWEAVER_Q_RADIUS}码禁锢${roots}s · 命中≥${WAYWEAVER_Q_RALLY_MIN_ENEMIES}敌反哺友军/小兵+${asPct}攻速/+${msPct}移速）`;
    }
    case 'wayweaver_w': {
      const durSec = formatFormulaNumber(WAYWEAVER_W_DURATION_TICKS / SIM_TICK_RATE);
      const allyAs = WAYWEAVER_W_ALLY_AS_BY_RANK.map(formatPercentRatio).join('/');
      const towerAs = formatPercentRatio(WAYWEAVER_W_TOWER_AS);
      const shredPct = formatPercentRatio(WAYWEAVER_W_HEAVY_ARMOR_SHRED_RATIO);
      return `（${durSec}秒${WAYWEAVER_W_TOTAL_PULSES}跳总伤 · 友军/小兵+${allyAs}攻速 · 防塔+${towerAs}攻速 · 飞蝠/攻城/盾兵-${shredPct}护甲）`;
    }
    case 'wayweaver_e': {
      const slowPct = formatPercentRatio(WAYWEAVER_E_SLOW_MAGNITUDE);
      const selfMs = formatPercentRatio(WAYWEAVER_E_SELF_HASTE);
      return `（${WAYWEAVER_E_RANGE}码廊道${slowPct}减速 · 聚束牵引${WAYWEAVER_E_PULL_MAX_DISTANCE}码 · 自身+${selfMs}移速）`;
    }
    case 'wayweaver_r': {
      const roots = WAYWEAVER_R_ROOT_TICKS_BY_RANK.map((t) =>
        formatFormulaNumber(t / SIM_TICK_RATE),
      ).join('/');
      const shreds = WAYWEAVER_R_SHRED_RATIO_BY_RANK.map(formatPercentRatio).join('/');
      const allyAs = WAYWEAVER_R_ALLY_AS_BY_RANK.map(formatPercentRatio).join('/');
      const durSec = formatFormulaNumber(WAYWEAVER_R_DURATION_TICKS / SIM_TICK_RATE);
      const pulseCount = Math.floor(
        (WAYWEAVER_R_DURATION_TICKS - 1) / WAYWEAVER_R_PULSE_INTERVAL_TICKS,
      );
      const expPct = formatPercentRatio(WAYWEAVER_R_LV12_EXPIRY_RATIO);
      return `（${WAYWEAVER_R_RANGE}码跨路投阵 · ${WAYWEAVER_R_RADIUS}码禁锢${roots}s并削${shreds}双抗 · ${durSec}s${pulseCount}跳阵压/友方+${allyAs}攻速 · 12级结束+${expPct}再震）`;
    }
    default:
      return '';
  }
}

function resolveTidebreakerLiveModifiers(
  skillId: string,
  liveStats: SkillFormulaLiveStats,
  isUnlocked: boolean,
): {
  readonly mult: number;
  readonly passiveBonusPct: number;
  readonly ultBonusPct: number;
  readonly extraFlat: number;
} {
  if (!isUnlocked || !skillId.startsWith('tidebreaker_') || liveStats.alive === false) {
    return { mult: 1, passiveBonusPct: 0, ultBonusPct: 0, extraFlat: 0 };
  }
  const safeMaxHp = finiteNonNegative(liveStats.maxHp, 0);
  let passiveBonus = 0;
  let ultExtraBonus = 0;
  if (liveStats.hp !== undefined && safeMaxHp > 0) {
    const safeHp = Math.min(safeMaxHp, finiteNonNegative(liveStats.hp, safeMaxHp));
    const rawMissing = (safeMaxHp - safeHp) / safeMaxHp;
    const missingHpRatio = Math.max(
      0,
      Math.min(TIDEBREAKER_MAX_MISSING_HP_RATIO, rawMissing),
    );
    passiveBonus = missingHpRatio * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO;
    if (skillId === 'tidebreaker_r') {
      ultExtraBonus =
        (missingHpRatio / TIDEBREAKER_MAX_MISSING_HP_RATIO) *
        TIDEBREAKER_R_MAX_MISSING_BONUS;
    }
  }
  const extraFlat =
    skillId === 'tidebreaker_w' ? finiteNonNegative(liveStats.stanceStoredDamage, 0) : 0;
  return {
    mult: 1 + passiveBonus + ultExtraBonus,
    passiveBonusPct: Math.round(passiveBonus * 100),
    ultBonusPct: Math.round(ultExtraBonus * 100),
    extraFlat,
  };
}

/**
 * 纯函数数据驱动的技能数值公式格式化器：
 * 直接读取 SkillDefinition 的 baseValues / adRatio / apRatio / hpRatio / damageType，
 * 零硬编码英雄数值，精确适配物理/魔法/真实伤害、护盾、治疗、基础回复与目标最大生命百分比附伤；
 * 对多段/持续/双效技能补充实机口径说明，传入 liveStats 时精确计算实时估算值（含断潮客低血「逆潮」/大招加成与灯语者 Q 对敌伤害）。
 */
export function formatSkillFormula(
  def: SkillDefinition,
  liveStats?: SkillFormulaLiveStats,
): SkillFormulaDisplay {
  const rawBaseValues = Array.isArray(def.baseValues) ? def.baseValues : [];
  const validValues = rawBaseValues.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  );
  const adRatio =
    typeof def.adRatio === 'number' && Number.isFinite(def.adRatio) && def.adRatio > 0
      ? def.adRatio
      : 0;
  const apRatio =
    typeof def.apRatio === 'number' && Number.isFinite(def.apRatio) && def.apRatio > 0
      ? def.apRatio
      : 0;
  const hpRatio =
    typeof def.hpRatio === 'number' && Number.isFinite(def.hpRatio) && def.hpRatio > 0
      ? def.hpRatio
      : 0;

  const isPercentBase =
    validValues.length > 0 && validValues.every((v) => v > 0 && v < 1);
  const descText = `${def.summary ?? ''} ${def.detail ?? ''}`;

  let kind: SkillFormulaKind;
  let tone: SkillFormulaTone;
  let label: string;

  if (isPercentBase) {
    kind = 'percent_hp';
    tone =
      def.damageType === 'magic'
        ? 'magic'
        : def.damageType === 'true'
          ? 'true'
          : 'physical';
    label = '附伤';
  } else if (/(?:^|[，。；,\s])治疗(?!兵)/.test(descText)) {
    kind = 'heal';
    tone = 'heal';
    label = '治疗';
  } else if (!def.damageType) {
    if (/(回复生命|回血)/.test(descText)) {
      kind = 'heal';
      tone = 'heal';
      label = '基础回复';
    } else if (/护盾/.test(descText)) {
      kind = 'shield';
      tone = 'shield';
      label = '护盾';
    } else {
      kind = 'utility';
      tone = 'utility';
      label = '效果';
    }
  } else if (def.damageType === 'physical') {
    kind = 'damage';
    tone = 'physical';
    label = '物理伤害';
  } else if (def.damageType === 'magic') {
    kind = 'damage';
    tone = 'magic';
    label = '魔法伤害';
  } else if (def.damageType === 'true') {
    kind = 'damage';
    tone = 'true';
    label = '真实伤害';
  } else {
    kind = 'utility';
    tone = 'utility';
    label = '效果';
  }

  const ratioParts: string[] = [];
  if (adRatio > 0) {
    ratioParts.push(`${formatPercentRatio(adRatio)} 攻击`);
  }
  if (apRatio > 0) {
    ratioParts.push(`${formatPercentRatio(apRatio)} 法强`);
  }
  if (hpRatio > 0) {
    ratioParts.push(`${formatPercentRatio(hpRatio)} 最大生命`);
  }

  let expression = '';
  if (isPercentBase) {
    const pctSeries = validValues.map(formatPercentRatio).join(' / ');
    expression = [`${pctSeries} 目标最大生命`, ...ratioParts].join(' + ');
  } else {
    const basePart =
      validValues.length > 0 ? validValues.map(formatFormulaNumber).join(' / ') : '';
    expression = [basePart, ...ratioParts].filter(Boolean).join(' + ');
  }

  const clarificationSuffix = getSkillFormulaClarificationSuffix(def);
  const formulaText = expression ? `${label}：${expression}${clarificationSuffix}` : '';

  let estimateText: string | null = null;
  let estimateValue: number | null = null;
  if (liveStats && expression) {
    const safeRank = Math.round(finiteNonNegative(liveStats.rank, 0));
    const isUnlocked = Boolean(liveStats.unlocked) && safeRank > 0;
    const rankIdx =
      validValues.length > 0
        ? Math.max(0, Math.min(validValues.length - 1, isUnlocked ? safeRank - 1 : 0))
        : 0;
    const displayRank = isUnlocked ? rankIdx + 1 : 1;

    if (isPercentBase) {
      const pctRatio = validValues[rankIdx] ?? 0;
      estimateValue = Math.round(pctRatio * 10000) / 100;
      const pctStr = formatPercentRatio(pctRatio);
      const capVal = def.id === 'windplume_e' ? WINDPLUME_E_BOSS_DAMAGE_CAPS[rankIdx] : undefined;
      const capSuffix = capVal !== undefined ? `（单次上限 ${formatFormulaNumber(capVal)}）` : '';
      estimateText = isUnlocked
        ? `当前 ${displayRank} 阶 ${pctStr} 目标最大生命${capSuffix}`
        : `1 阶 ${pctStr} 目标最大生命${capSuffix}`;
    } else {
      const baseVal = validValues[rankIdx] ?? 0;
      const safeAd = finiteNonNegative(liveStats.attackDamage, 0);
      const safeAp = finiteNonNegative(liveStats.abilityPower, 0);
      const safeHp = finiteNonNegative(liveStats.maxHp, 0);
      const tbMods = resolveTidebreakerLiveModifiers(def.id, liveStats, isUnlocked);
      const hasEmberBlessing = Boolean(liveStats.hasEmberBlessing);
      const emberHeroMult = hasEmberBlessing
        ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
        : 1;
      const emberTowerMult = hasEmberBlessing
        ? 1 + EMBER_BLESSING_TOWER_SHIELD_BONUS
        : 1;
      const appliesEmberToTotal = kind === 'heal' || kind === 'shield';
      const rawSubtotal =
        baseVal + safeAd * adRatio + safeAp * apRatio + safeHp * hpRatio + tbMods.extraFlat;
      const total = Math.round(
        rawSubtotal * tbMods.mult * (appliesEmberToTotal ? emberHeroMult : 1),
      );
      estimateValue = total;

      const noteParts: string[] = [];
      if (kind === 'damage' && (tone === 'physical' || tone === 'magic')) {
        noteParts.push('税前');
      }
      if (def.id === 'windplume_q') {
        const maxMult = 1 + (WINDPLUME_Q_SPREAD_ANGLES_RAD.length - 1) * WINDPLUME_Q_REPEAT_HIT_MULT;
        noteParts.push(`贴脸满箭约 ${Math.round(rawSubtotal * maxMult)}`);
      }
      if (def.id === 'windplume_r') {
        noteParts.push(`远距/对空约 ${Math.round(rawSubtotal * WINDPLUME_R_BONUS_MULT)}`);
      }
      if (def.id === 'ironwall_w') {
        const sharedTowerShield = Math.round(
          rawSubtotal * IRONWALL_W_TOWER_SHIELD_RATIO * emberTowerMult,
        );
        noteParts.push(`护塔分盾约 ${sharedTowerShield}`);
      }
      if (def.id === 'ironwall_e') {
        const tauntSec = formatFormulaNumber(def.duration?.[rankIdx] ?? 2.0);
        const shredRatio =
          IRONWALL_E_ARMOR_SHRED_RATIOS[
            Math.min(rankIdx, IRONWALL_E_ARMOR_SHRED_RATIOS.length - 1)
          ] ?? 0.18;
        noteParts.push(`嘲讽 ${tauntSec}s · 破甲 ${formatPercentRatio(shredRatio)}`);
      }
      if (def.id === 'ironwall_r') {
        const rootSec = formatFormulaNumber(def.duration?.[rankIdx] ?? 3.0);
        noteParts.push(`定身 ${rootSec}s`);
        if (rankIdx >= 1) {
          noteParts.push(`12级二爆约 ${Math.round(rawSubtotal * IRONWALL_R_DETONATE_RATIO)}`);
        }
      }
      if (def.id === 'duskbell_w') {
        noteParts.push(
          `友军约 ${Math.round(rawSubtotal * DUSKBELL_W_ALLY_SHIELD_RATIO * emberHeroMult)} · 护塔约 ${Math.round(rawSubtotal * DUSKBELL_W_TOWER_SHIELD_RATIO * emberTowerMult)}`,
        );
      }
      if (def.id === 'duskbell_e') {
        const silSec = formatFormulaNumber(
          (DUSKBELL_E_SILENCE_TICKS_BY_RANK[rankIdx] ?? DUSKBELL_E_SILENCE_TICKS_BY_RANK[0]!) /
            SIM_TICK_RATE,
        );
        noteParts.push(`沉默 ${silSec}s · 聚拢 ${DUSKBELL_E_PULL_DISTANCE}码`);
      }
      if (def.id === 'duskbell_r') {
        const stunSec = formatFormulaNumber(
          (DUSKBELL_R_STUN_TICKS_BY_RANK[rankIdx] ?? DUSKBELL_R_STUN_TICKS_BY_RANK[0]!) /
            SIM_TICK_RATE,
        );
        const pulseCount = Math.floor(DUSKBELL_R_DURATION_TICKS / DUSKBELL_R_PULSE_INTERVAL_TICKS);
        const pulseBase = DUSKBELL_R_PULSE_BASE[rankIdx] ?? DUSKBELL_R_PULSE_BASE[0]!;
        const pulseTotal =
          (pulseBase + DUSKBELL_R_PULSE_AP_RATIO * safeAp + DUSKBELL_R_PULSE_HP_RATIO * safeHp) *
          pulseCount;
        noteParts.push(`眩晕 ${stunSec}s`);
        noteParts.push(`${pulseCount}跳结界总伤约 ${Math.round(pulseTotal)}`);
        if (rankIdx >= 1) {
          const expiryShield = Math.round(
            (DUSKBELL_R_EXPIRY_SHIELD_BASE + DUSKBELL_R_EXPIRY_SHIELD_HP_RATIO * safeHp) *
              emberHeroMult,
          );
          const emberTag = hasEmberBlessing
            ? `(含祝祷+${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)})`
            : '';
          noteParts.push(
            `12级二震约 ${Math.round(rawSubtotal * DUSKBELL_R_EXPIRY_BURST_RATIO)} · 护友盾约 ${expiryShield}${emberTag}`,
          );
        }
      }
      if (def.id === 'wayweaver_q') {
        const rootSec = formatFormulaNumber(
          (WAYWEAVER_Q_ROOT_TICKS_BY_RANK[rankIdx] ?? WAYWEAVER_Q_ROOT_TICKS_BY_RANK[0]!) /
            SIM_TICK_RATE,
        );
        noteParts.push(`禁锢 ${rootSec}s`);
      }
      if (def.id === 'wayweaver_w') {
        noteParts.push(`每跳约 ${Math.round(rawSubtotal / WAYWEAVER_W_TOTAL_PULSES)}`);
      }
      if (def.id === 'wayweaver_r') {
        const rootSec = formatFormulaNumber(
          (WAYWEAVER_R_ROOT_TICKS_BY_RANK[rankIdx] ?? WAYWEAVER_R_ROOT_TICKS_BY_RANK[0]!) /
            SIM_TICK_RATE,
        );
        const pulseCount = Math.floor(
          (WAYWEAVER_R_DURATION_TICKS - 1) / WAYWEAVER_R_PULSE_INTERVAL_TICKS,
        );
        const pulseBase =
          WAYWEAVER_R_PULSE_BASE_BY_RANK[rankIdx] ?? WAYWEAVER_R_PULSE_BASE_BY_RANK[0]!;
        const pulseTotal = (pulseBase + WAYWEAVER_R_PULSE_AP_RATIO * safeAp) * pulseCount;
        noteParts.push(`禁锢 ${rootSec}s`);
        noteParts.push(`${pulseCount}跳阵压总伤约 ${Math.round(pulseTotal)}`);
        if (rankIdx >= 1) {
          noteParts.push(`12级收束再震约 ${Math.round(rawSubtotal * WAYWEAVER_R_LV12_EXPIRY_RATIO)}`);
        }
      }
      if (def.id === 'nightswallow_q') {
        const convergeTotal = Math.round(rawSubtotal * (1 + NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO));
        noteParts.push(`交汇约 ${convergeTotal}`);
      }
      if (def.id === 'nightswallow_w' && liveStats.level !== undefined) {
        const safeLv = sanitizeHeroLevel(liveStats.level);
        const passiveRaw =
          NIGHTSWALLOW_PASSIVE_BASE_DAMAGE +
          NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE * safeLv +
          NIGHTSWALLOW_PASSIVE_AD_RATIO * safeAd +
          NIGHTSWALLOW_PASSIVE_AP_RATIO * safeAp;
        noteParts.push(`含衔羽合计约 ${Math.round(rawSubtotal + passiveRaw)}`);
      }
      if (def.id === 'nightswallow_r') {
        const execRatio =
          NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[rankIdx] ??
          NIGHTSWALLOW_R_EXECUTE_MISSING_RATIOS[0]!;
        noteParts.push(`+${formatPercentRatio(execRatio)}已损血斩杀`);
        if (liveStats.level !== undefined) {
          const safeLv = sanitizeHeroLevel(liveStats.level);
          const passiveRaw =
            NIGHTSWALLOW_PASSIVE_BASE_DAMAGE +
            NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE * safeLv +
            NIGHTSWALLOW_PASSIVE_AD_RATIO * safeAd +
            NIGHTSWALLOW_PASSIVE_AP_RATIO * safeAp;
          noteParts.push(`含衔羽起手约 ${Math.round(rawSubtotal + passiveRaw)}`);
        }
        if (rankIdx >= 1) {
          const stunSec = formatFormulaNumber(NIGHTSWALLOW_R_LV12_STUN_TICKS / SIM_TICK_RATE);
          noteParts.push(`12级眩晕 ${stunSec}s`);
        }
      }
      if (def.id === 'starspark_w') {
        noteParts.push(`每跳约 ${Math.round(rawSubtotal / STARSPARK_W_TOTAL_PULSES)}`);
        noteParts.push(`${formatPercentRatio(STARSPARK_W_SLOW_MAGNITUDE)}减速`);
      }
      if (def.id === 'starspark_e') {
        const manaPerHit =
          STARSPARK_E_MANA_PER_HIT[Math.min(rankIdx, STARSPARK_E_MANA_PER_HIT.length - 1)] ??
          STARSPARK_E_MANA_PER_HIT[0]!;
        noteParts.push(`满${STARSPARK_E_MANA_MAX_TARGETS}敌回蓝 +${manaPerHit * STARSPARK_E_MANA_MAX_TARGETS}`);
      }
      if (def.id === 'starspark_r') {
        const craterPulses = Math.floor(
          STARSPARK_R_CRATER_DURATION_TICKS / STARSPARK_R_CRATER_PULSE_INTERVAL_TICKS,
        );
        const craterTotal =
          (STARSPARK_R_CRATER_PULSE_BASE + STARSPARK_R_CRATER_PULSE_AP_RATIO * safeAp) *
          craterPulses;
        noteParts.push(`陨坑总伤约 ${Math.round(craterTotal)}`);
        if (rankIdx >= 1) {
          noteParts.push(
            `12级小星陨各约 ${Math.round(rawSubtotal * STARSPARK_R_MINI_METEOR_DAMAGE_RATIO)}`,
          );
        }
      }
      if (def.id === 'lanternkeeper_q') {
        const lowHpHeal = Math.round(
          rawSubtotal * LANTERNKEEPER_Q_LOW_HP_HEAL_MULT * emberHeroMult,
        );
        const enemyDmg = Math.round(rawSubtotal * LANTERNKEEPER_Q_DAMAGE_RATIO);
        noteParts.push(`低血约 ${lowHpHeal}`);
        noteParts.push(`对敌 ${enemyDmg} 税前魔伤`);
      }
      if (def.id === 'lanternkeeper_w') {
        const towerShield = Math.round(
          rawSubtotal * LANTERNKEEPER_W_TOWER_SHIELD_MULT * emberTowerMult,
        );
        noteParts.push(`护塔约 ${towerShield}`);
      }
      if (def.id === 'lanternkeeper_e') {
        noteParts.push(`每跳约 ${Math.round(rawSubtotal / LANTERNKEEPER_E_TOTAL_PULSES)}`);
      }
      if (def.id === 'lanternkeeper_r') {
        const durSec = formatFormulaNumber(
          (LANTERNKEEPER_R_DURATION_TICKS[rankIdx] ?? LANTERNKEEPER_R_DURATION_TICKS[0]!) /
            SIM_TICK_RATE,
        );
        noteParts.push(`${durSec}s全队无敌`);
        if (rankIdx >= 1) {
          const lv12TowerShield = Math.round(
            (LANTERNKEEPER_R_LV12_TOWER_SHIELD_BASE +
              LANTERNKEEPER_R_LV12_TOWER_SHIELD_AP_RATIO * safeAp) *
              emberTowerMult,
          );
          noteParts.push(`12级护塔约 ${lv12TowerShield}`);
        }
      }
      if (def.id === 'tidebreaker_e') {
        const markHeal = Math.round(
          (TIDEBREAKER_E_MARK_HEAL_BASE + safeHp * TIDEBREAKER_E_MARK_HEAL_HP_RATIO) *
            emberHeroMult,
        );
        noteParts.push(`裂浪回血约 +${markHeal}/击`);
      }
      if (hasEmberBlessing && appliesEmberToTotal) {
        const heroPct = formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS);
        const towerPct = formatPercentRatio(EMBER_BLESSING_TOWER_SHIELD_BONUS);
        if (
          def.id === 'ironwall_w' ||
          def.id === 'lanternkeeper_w' ||
          def.id === 'duskbell_w' ||
          (def.id === 'lanternkeeper_r' && rankIdx >= 1)
        ) {
          noteParts.push(`含祝祷 +${heroPct}/护塔+${towerPct}`);
        } else {
          noteParts.push(`含祝祷 +${heroPct}`);
        }
      }
      if (tbMods.extraFlat > 0) {
        noteParts.push(`含蓄伤 +${Math.round(tbMods.extraFlat)}`);
        if (def.id === 'tidebreaker_w') {
          const healRatio =
            TIDEBREAKER_W_HEAL_RATIO_BY_RANK[
              Math.min(rankIdx, TIDEBREAKER_W_HEAL_RATIO_BY_RANK.length - 1)
            ] ?? 1;
          const expectedHeal = Math.round(tbMods.extraFlat * healRatio * emberHeroMult);
          const emberTag = hasEmberBlessing
            ? `(含祝祷+${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)})`
            : '';
          noteParts.push(`预计回血约 ${expectedHeal}${emberTag}`);
        }
      }
      if (tbMods.passiveBonusPct > 0 && tbMods.ultBonusPct > 0) {
        noteParts.push(`含逆潮 +${tbMods.passiveBonusPct}% & 残血 +${tbMods.ultBonusPct}%`);
      } else if (tbMods.passiveBonusPct > 0) {
        noteParts.push(`含逆潮 +${tbMods.passiveBonusPct}%`);
      }
      if (def.id === 'tidebreaker_q' && liveStats.tidebreakerQ2Ready) {
        const executeTotal = Math.round(rawSubtotal * tbMods.mult * TIDEBREAKER_Q2_EXECUTE_MULT);
        const executeThresholdPct = formatPercentRatio(TIDEBREAKER_Q2_EXECUTE_HP_RATIO);
        noteParts.push(`<${executeThresholdPct}血斩杀约 ${executeTotal}`);
      }
      const noteSuffix = noteParts.length > 0 ? `（${noteParts.join(' · ')}）` : '';
      estimateText = isUnlocked
        ? `当前 ${displayRank} 阶约 ${total}${noteSuffix}`
        : `1 阶预计约 ${total}${noteSuffix}`;
    }
  }

  return {
    kind,
    tone,
    label,
    expression,
    formulaText,
    estimateText,
    estimateValue,
  };
}

/**
 * 纯函数被动数值公式格式化器（唯一真相源，供技能栏悬停浮卡与选人页被动详情页签共享）：
 * 覆盖全 8 名规范英雄，传入 liveStats 时按实机口径计算实时估值（含断潮客残血/阵亡口径）。
 */
export function formatPassiveFormula(
  heroDef: HeroDefinition,
  liveStats?: PassiveFormulaLiveStats,
): FormattedPassiveFormula {
  if (!heroDef) {
    return { formulaText: '', tone: 'utility' };
  }

  const safeStats = liveStats
    ? (() => {
        const level = sanitizeHeroLevel(liveStats.level);
        const maxHp = finiteNonNegative(liveStats.maxHp, 0);
        const attackDamage = finiteNonNegative(liveStats.attackDamage, 0);
        const abilityPower = finiteNonNegative(liveStats.abilityPower, 0);
        const hp =
          liveStats.hp === undefined
            ? maxHp
            : Math.min(maxHp, finiteNonNegative(liveStats.hp, maxHp));
        const alive = liveStats.alive !== false;
        const hasEmberBlessing = Boolean(liveStats.hasEmberBlessing);
        return { level, maxHp, attackDamage, abilityPower, hp, alive, hasEmberBlessing };
      })()
    : null;

  switch (heroDef.id) {
    case 'nightswallow': {
      const formulaText = `魔法伤害：${NIGHTSWALLOW_PASSIVE_BASE_DAMAGE} + ${NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE}×等级 + ${formatPercentRatio(NIGHTSWALLOW_PASSIVE_AD_RATIO)} 攻击 + ${formatPercentRatio(NIGHTSWALLOW_PASSIVE_AP_RATIO)} 法强（无视 ${formatPercentRatio(NIGHTSWALLOW_PASSIVE_MR_IGNORE_RATIO)} 魔抗）`;
      if (!safeStats) {
        return { formulaText, tone: 'magic' };
      }
      const passiveEst = Math.round(
        NIGHTSWALLOW_PASSIVE_BASE_DAMAGE +
          NIGHTSWALLOW_PASSIVE_LEVEL_DAMAGE * safeStats.level +
          NIGHTSWALLOW_PASSIVE_AD_RATIO * safeStats.attackDamage +
          NIGHTSWALLOW_PASSIVE_AP_RATIO * safeStats.abilityPower,
      );
      return {
        formulaText,
        estimateText: `当前 Lv.${safeStats.level} 约 ${passiveEst}（税前）`,
        tone: 'magic',
      };
    }
    case 'lanternkeeper': {
      const agSec = formatFormulaNumber(LANTERNKEEPER_AFTERGLOW_TICKS / SIM_TICK_RATE);
      const agHaste = formatPercentRatio(LANTERNKEEPER_AFTERGLOW_HASTE);
      const ampPct = formatPercentRatio(LANTERNKEEPER_MARK_ALLY_DMG_AMP);
      const formulaText = `魔法伤害：${LANTERNKEEPER_PASSIVE_BASE_DAMAGE} + ${LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE}×等级 + ${formatPercentRatio(LANTERNKEEPER_PASSIVE_AP_RATIO)} 法强（光尘普攻 · 友军+${ampPct}增伤 · ${agSec}s +${agHaste}移速/+${LANTERNKEEPER_AFTERGLOW_MANA_PER_SEC}回蓝）`;
      if (!safeStats) {
        return { formulaText, tone: 'magic' };
      }
      const passiveEst = Math.round(
        LANTERNKEEPER_PASSIVE_BASE_DAMAGE +
          LANTERNKEEPER_PASSIVE_LEVEL_DAMAGE * safeStats.level +
          LANTERNKEEPER_PASSIVE_AP_RATIO * safeStats.abilityPower,
      );
      return {
        formulaText,
        estimateText: `当前 Lv.${safeStats.level} 约 ${passiveEst}（税前）`,
        tone: 'magic',
      };
    }
    case 'ironwall': {
      const drPerStack = formatPercentRatio(IRONWALL_PASSIVE_DR_PER_STACK);
      const slowPct = formatPercentRatio(IRONWALL_PASSIVE_SLOW_MAGNITUDE);
      const slowSec = formatFormulaNumber(IRONWALL_PASSIVE_SLOW_TICKS / SIM_TICK_RATE);
      const formulaText = `满${IRONWALL_MAX_ROCK_STACKS}层岩波：${IRONWALL_PASSIVE_SHOCKWAVE_BASE} + ${formatPercentRatio(IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO)} 最大生命（${IRONWALL_PASSIVE_SHOCKWAVE_RADIUS}码+${slowPct}减速${slowSec}s · 附盾 ${IRONWALL_PASSIVE_SHIELD_BASE} + ${formatPercentRatio(IRONWALL_PASSIVE_SHIELD_HP_RATIO)} 最大生命 · 每层岩契+${drPerStack}减伤）`;
      if (!safeStats) {
        return { formulaText, tone: 'physical' };
      }
      const waveEst = Math.round(
        IRONWALL_PASSIVE_SHOCKWAVE_BASE + safeStats.maxHp * IRONWALL_PASSIVE_SHOCKWAVE_HP_RATIO,
      );
      const emberMult = safeStats.hasEmberBlessing
        ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
        : 1;
      const shieldEst = Math.round(
        (IRONWALL_PASSIVE_SHIELD_BASE + safeStats.maxHp * IRONWALL_PASSIVE_SHIELD_HP_RATIO) *
          emberMult,
      );
      const emberTag = safeStats.hasEmberBlessing
        ? `（含祝祷+${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)}）`
        : '';
      return {
        formulaText,
        estimateText: `当前岩波约 ${waveEst}（税前） · 护盾约 ${shieldEst}${emberTag}`,
        tone: 'physical',
      };
    }
    case 'windplume': {
      const stackAsPct = formatPercentRatio(WINDPLUME_STACK_AS_PER_STACK);
      const stackMsPct = formatPercentRatio(WINDPLUME_STACK_MS_PER_STACK);
      const stackDurSec = formatFormulaNumber(WINDPLUME_STACK_DURATION_TICKS / SIM_TICK_RATE);
      const formulaText = `第${WINDPLUME_PIERCING_SHOT_INTERVAL}箭贯风：${formatPercentRatio(WINDPLUME_PIERCING_SHOT_AD_RATIO)} 攻击穿透物理伤害（每层风势+${stackAsPct}攻速/+${stackMsPct}移速 · 上限${WINDPLUME_MAX_STACKS}层 ${stackDurSec}s · 走位≥${WINDPLUME_KITE_MOVE_THRESHOLD}码普攻刷新）`;
      if (!safeStats) {
        return { formulaText, tone: 'physical' };
      }
      const pierceEst = Math.round(safeStats.attackDamage * WINDPLUME_PIERCING_SHOT_AD_RATIO);
      const maxAsPct = formatPercentRatio(WINDPLUME_MAX_STACKS * WINDPLUME_STACK_AS_PER_STACK);
      const maxMsPct = formatPercentRatio(WINDPLUME_MAX_STACKS * WINDPLUME_STACK_MS_PER_STACK);
      return {
        formulaText,
        estimateText: `当前贯风约 ${pierceEst}（税前） · 满层 +${maxAsPct}攻速/+${maxMsPct}移速`,
        tone: 'physical',
      };
    }
    case 'starspark': {
      const maxBurnBase = STARSPARK_BURN_DPS_PER_STACK_BASE * STARSPARK_MAX_BURN_STACKS;
      const maxBurnAp = STARSPARK_BURN_DPS_PER_STACK_AP_RATIO * STARSPARK_MAX_BURN_STACKS;
      const burnDurSec = formatFormulaNumber(STARSPARK_BURN_DURATION_TICKS / SIM_TICK_RATE);
      const formulaText = `${STARSPARK_MAX_BURN_STACKS}层星灼每秒：${formatFormulaNumber(maxBurnBase)} + ${formatPercentRatio(maxBurnAp)} 法强（${burnDurSec}s） · ${STARSPARK_CHAIN_DETONATE_RADIUS}码殉爆：${formatFormulaNumber(STARSPARK_CHAIN_BASE_DAMAGE)} + ${formatFormulaNumber(STARSPARK_CHAIN_LEVEL_DAMAGE)}×等级 + ${formatPercentRatio(STARSPARK_CHAIN_AP_RATIO)} 法强`;
      if (!safeStats) {
        return { formulaText, tone: 'magic' };
      }
      const burn3Dps = Math.round(maxBurnBase + maxBurnAp * safeStats.abilityPower);
      const chainEst = Math.round(
        STARSPARK_CHAIN_BASE_DAMAGE +
          STARSPARK_CHAIN_LEVEL_DAMAGE * safeStats.level +
          STARSPARK_CHAIN_AP_RATIO * safeStats.abilityPower,
      );
      return {
        formulaText,
        estimateText: `当前 Lv.${safeStats.level} 满层约 ${burn3Dps}/s · 殉爆约 ${chainEst}（税前）`,
        tone: 'magic',
      };
    }
    case 'tidebreaker': {
      const stepDmgPct = formatPercentRatio(TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO * 0.1);
      const stepAsPct = formatPercentRatio(TIDEBREAKER_PASSIVE_AS_PER_MISSING_RATIO * 0.1);
      const maxMissingPct = formatPercentRatio(TIDEBREAKER_MAX_MISSING_HP_RATIO);
      const maxDmgPct = formatPercentRatio(
        TIDEBREAKER_MAX_MISSING_HP_RATIO * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO,
      );
      const maxAsPct = formatPercentRatio(
        TIDEBREAKER_MAX_MISSING_HP_RATIO * TIDEBREAKER_PASSIVE_AS_PER_MISSING_RATIO,
      );
      const formulaText = `每损10%血：+${stepDmgPct}全伤 / +${stepAsPct}攻速（上限${maxMissingPct}损血：+${maxDmgPct}伤/+${maxAsPct}攻速）`;
      if (!safeStats) {
        return { formulaText, tone: 'physical' };
      }
      const missingRatio =
        safeStats.alive && safeStats.maxHp > 0
          ? Math.max(
              0,
              Math.min(
                TIDEBREAKER_MAX_MISSING_HP_RATIO,
                (safeStats.maxHp - safeStats.hp) / safeStats.maxHp,
              ),
            )
          : 0;
      const curMissingPct = Math.round(missingRatio * 100);
      const curDmgPct = Math.round(
        missingRatio * TIDEBREAKER_PASSIVE_DMG_PER_MISSING_RATIO * 100,
      );
      const curAsPct =
        Math.round(missingRatio * TIDEBREAKER_PASSIVE_AS_PER_MISSING_RATIO * 1000) / 10;
      return {
        formulaText,
        estimateText: `当前已损 ${curMissingPct}% 血 · +${curDmgPct}%伤 / +${formatFormulaNumber(curAsPct)}%攻速`,
        tone: 'physical',
      };
    }
    case 'duskbell': {
      const slowPct = formatPercentRatio(DUSKBELL_PASSIVE_SLOW_MAGNITUDE);
      const slowSec = formatFormulaNumber(DUSKBELL_PASSIVE_SLOW_TICKS / SIM_TICK_RATE);
      const drPerStackPct = formatPercentRatio(DUSKBELL_PASSIVE_DR_PER_STACK);
      const guardDrPct = formatPercentRatio(DUSKBELL_PASSIVE_GUARD_DR);
      const shieldHpPct = formatPercentRatio(DUSKBELL_PASSIVE_SHIELD_HP_RATIO);
      const formulaText = `每层钟波：${DUSKBELL_PASSIVE_BASE} + ${DUSKBELL_PASSIVE_LEVEL_DAMAGE}×等级 + ${formatPercentRatio(DUSKBELL_PASSIVE_HP_RATIO)} 最大生命 + ${formatPercentRatio(DUSKBELL_PASSIVE_AP_RATIO)} 法强（${DUSKBELL_PASSIVE_RADIUS}码 · 施法/受${DUSKBELL_PASSIVE_HITS_PER_STACK}击叠层每层+${drPerStackPct}减伤 · 护盾 ${DUSKBELL_PASSIVE_SHIELD_BASE}+${shieldHpPct}最大生命×1/1.35/1.7+${guardDrPct}护体减伤 · 满${DUSKBELL_MAX_CHIME_STACKS}层+${slowPct}减速${slowSec}s）`;
      if (!safeStats) {
        return { formulaText, tone: 'magic' };
      }
      const perStackDmg =
        DUSKBELL_PASSIVE_BASE +
        DUSKBELL_PASSIVE_LEVEL_DAMAGE * safeStats.level +
        safeStats.maxHp * DUSKBELL_PASSIVE_HP_RATIO +
        safeStats.abilityPower * DUSKBELL_PASSIVE_AP_RATIO;
      const maxWaveEst = Math.round(perStackDmg * DUSKBELL_MAX_CHIME_STACKS);
      const emberMult = safeStats.hasEmberBlessing
        ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS
        : 1;
      const maxShieldEst = Math.round(
        (DUSKBELL_PASSIVE_SHIELD_BASE + safeStats.maxHp * DUSKBELL_PASSIVE_SHIELD_HP_RATIO) *
          (0.65 + 0.35 * DUSKBELL_MAX_CHIME_STACKS) *
          emberMult,
      );
      const emberTag = safeStats.hasEmberBlessing
        ? `（含祝祷+${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)}）`
        : '';
      return {
        formulaText,
        estimateText: `当前 Lv.${safeStats.level} 满${DUSKBELL_MAX_CHIME_STACKS}层约 ${maxWaveEst}（税前） · 护盾约 ${maxShieldEst}${emberTag}`,
        tone: 'magic',
      };
    }
    case 'wayweaver': {
      const slowPct = formatPercentRatio(WAYWEAVER_PASSIVE_SLOW_MAGNITUDE);
      const shredPct = formatPercentRatio(WAYWEAVER_PASSIVE_SHRED_RATIO);
      const formulaText = `织星梭魔伤：${WAYWEAVER_PASSIVE_BASE} + ${WAYWEAVER_PASSIVE_LEVEL_DAMAGE}×等级 + ${formatPercentRatio(WAYWEAVER_PASSIVE_AP_RATIO)} 法强（施法或每${WAYWEAVER_PASSIVE_ATTACKS_PER_SHUTTLE}攻触发 · +${WAYWEAVER_PASSIVE_BONUS_RANGE}射程 · ${WAYWEAVER_PASSIVE_SPLASH_RADIUS}码${slowPct}减速 · 命中受控/减速敌削${shredPct}双抗并回${WAYWEAVER_PASSIVE_MANA_REFUND}蓝）`;
      if (!safeStats) {
        return { formulaText, tone: 'magic' };
      }
      const shuttleEst = Math.round(
        WAYWEAVER_PASSIVE_BASE +
          WAYWEAVER_PASSIVE_LEVEL_DAMAGE * safeStats.level +
          WAYWEAVER_PASSIVE_AP_RATIO * safeStats.abilityPower,
      );
      return {
        formulaText,
        estimateText: `当前 Lv.${safeStats.level} 织星梭约 ${shuttleEst}（税前） · 受控目标削${shredPct}双抗`,
        tone: 'magic',
      };
    }
    default:
      return { formulaText: '', tone: 'utility' };
  }
}

function resolveLiveHeroStats(vm: SkillBarViewModel): {
  level: number;
  attackDamage: number;
  abilityPower: number;
  maxHp: number;
  hp: number;
  alive: boolean;
  stanceStoredDamage: number;
  hasEmberBlessing: boolean;
} {
  const safeLevel = sanitizeHeroLevel(vm.level);
  const levelOffset = Math.max(0, safeLevel - 1);
  const fallbackAd = finiteNonNegative(
    vm.heroDef.baseStats.attackDamage + levelOffset * vm.heroDef.growthStats.attackDamage,
    0,
  );
  const fallbackAp = finiteNonNegative(
    vm.heroDef.baseStats.abilityPower + levelOffset * vm.heroDef.growthStats.abilityPower,
    0,
  );
  const maxHp = finiteNonNegative(vm.maxHp, 0);
  const hp = Math.min(maxHp, finiteNonNegative(vm.hp, maxHp));
  return {
    level: safeLevel,
    attackDamage:
      vm.attackDamage === undefined
        ? fallbackAd
        : finiteNonNegative(vm.attackDamage, 0),
    abilityPower:
      vm.abilityPower === undefined
        ? fallbackAp
        : finiteNonNegative(vm.abilityPower, 0),
    maxHp,
    hp,
    alive: Boolean(vm.alive),
    stanceStoredDamage: finiteNonNegative(vm.tidebreaker?.stanceStoredDamage, 0),
    hasEmberBlessing: Boolean(vm.hasEmberBlessing),
  };
}

function normalizeSnapshots(
  extra?: WindplumeHudSnapshot | HeroHudSnapshots,
): HeroHudSnapshots {
  if (!extra) {
    return {};
  }
  if ('windStacks' in extra) {
    return { windplume: extra };
  }
  return extra;
}

export function buildSkillBarViewModel(
  hero: UnitState,
  extra?: WindplumeHudSnapshot | HeroHudSnapshots,
): SkillBarViewModel | null {
  if (!isCanonicalHeroId(hero.heroId)) {
    return null;
  }
  const heroDef = getHeroDefinition(hero.heroId);
  const level = sanitizeHeroLevel(hero.level);
  const cooldowns = hero.skillCooldownTicks ?? { Q: 0, W: 0, E: 0, R: 0 };
  const safeMana = finiteNonNegative(hero.mana, 0);
  const cdr = finiteNonNegative(hero.cooldownReduction, 0);
  const snaps = normalizeSnapshots(extra);
  const windplume = heroDef.id === 'windplume' ? snaps.windplume : undefined;
  const ironwall = heroDef.id === 'ironwall' ? snaps.ironwall : undefined;
  const tidebreaker = heroDef.id === 'tidebreaker' ? snaps.tidebreaker : undefined;
  const nightswallow = heroDef.id === 'nightswallow' ? snaps.nightswallow : undefined;
  const starspark = heroDef.id === 'starspark' ? snaps.starspark : undefined;
  const lanternkeeper = heroDef.id === 'lanternkeeper' ? snaps.lanternkeeper : undefined;
  const duskbell = heroDef.id === 'duskbell' ? snaps.duskbell : undefined;
  const wayweaver = heroDef.id === 'wayweaver' ? snaps.wayweaver : undefined;

  const isAlive = Boolean(hero.alive);
  const hasHardControl =
    hasActiveHeroStatus(hero, 'stun') || hasActiveHeroStatus(hero, 'silence');
  const hasRoot = hasActiveHeroStatus(hero, 'root');

  const slots: SkillSlotViewModel[] = SLOTS.map((slot) => {
    const def = heroDef.skills[slot];
    const rankIdx = getSkillRankIndex(slot, level);
    const unlocked = rankIdx >= 0;
    const rank = unlocked ? rankIdx + 1 : 0;
    const isFreeQ2 =
      isAlive &&
      heroDef.id === 'tidebreaker' &&
      slot === 'Q' &&
      Boolean(tidebreaker?.q2Ready);
    const manaCost = isFreeQ2
      ? 0
      : unlocked
        ? (def.manaCost[rankIdx] ?? 0)
        : (def.manaCost[0] ?? 0);
    const baseCd = unlocked ? (def.cooldown[rankIdx] ?? 1) : (def.cooldown[0] ?? 1);
    const maxCooldownSeconds = Math.max(0.01, computeEffectiveCooldown(baseCd, cdr));
    const cdTicks = finiteNonNegative(cooldowns[slot], 0);
    const cooldownSeconds = cdTicks / SIM_TICK_RATE;
    const hasEnoughMana = safeMana >= manaCost;
    const blockedByRoot = hasRoot && isSkillBlockedByRoot(def, isFreeQ2);
    const blockedReason: SkillBlockedReason | null = !isAlive
      ? 'dead'
      : !unlocked
        ? 'locked'
        : hasHardControl
          ? 'control'
          : blockedByRoot
            ? 'root'
            : cooldownSeconds > 0
              ? 'cooldown'
              : !hasEnoughMana
                ? 'oom'
                : null;
    const ready = blockedReason === null;

    let activeBuffSeconds = 0;
    let activeBuffMaxSeconds = 0;
    const rankDurationFallback = unlocked
      ? finiteNonNegative(def.duration?.[rankIdx], 0)
      : finiteNonNegative(def.duration?.[0], 0);
    if (windplume) {
      if (slot === 'W') {
        activeBuffSeconds = finiteNonNegative(windplume.wRangeBuffRemainingSeconds);
        activeBuffMaxSeconds = WINDPLUME_W_RANGE_BUFF_TICKS / SIM_TICK_RATE;
      }
      if (slot === 'E') {
        activeBuffSeconds = finiteNonNegative(windplume.eBuffRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 6;
      }
      if (slot === 'R' && windplume.activeTailwinds > 0) {
        activeBuffSeconds = Math.max(
          0.1,
          finiteNonNegative(windplume.tailwindRemainingSeconds, 1),
        );
        activeBuffMaxSeconds = WINDPLUME_R_TAILWIND_TICKS / SIM_TICK_RATE;
      }
    } else if (ironwall) {
      if (slot === 'W') {
        activeBuffSeconds = finiteNonNegative(ironwall.wFortifyRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 3.5;
      }
      if (slot === 'E') {
        activeBuffSeconds = finiteNonNegative(ironwall.tauntRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 2.8;
      }
      if (slot === 'R' && ironwall.activeSealRings > 0) {
        activeBuffSeconds = Math.max(
          0.1,
          finiteNonNegative(ironwall.sealRingRemainingSeconds, 1),
        );
        activeBuffMaxSeconds =
          finiteNonNegative(ironwall.sealRingTotalDurationSeconds, 0) ||
          rankDurationFallback ||
          3.8;
      }
    } else if (tidebreaker) {
      if (slot === 'Q' && isAlive && tidebreaker.q2Ready) {
        activeBuffSeconds = Math.max(0.1, finiteNonNegative(tidebreaker.q2RemainingSeconds));
        activeBuffMaxSeconds = rankDurationFallback || 3;
      }
      if (slot === 'W') {
        activeBuffSeconds = finiteNonNegative(tidebreaker.stanceRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 1.5;
      }
    } else if (nightswallow) {
      if (slot === 'W') {
        activeBuffSeconds = finiteNonNegative(nightswallow.wBuffRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 2.5;
      }
      if (slot === 'E') {
        activeBuffSeconds = finiteNonNegative(nightswallow.eVeilRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 1.5;
      }
      if (slot === 'R') {
        activeBuffSeconds = finiteNonNegative(nightswallow.rEscapeRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 2.5;
      }
    } else if (starspark) {
      if (slot === 'W' && starspark.activeTrailCount > 0) {
        activeBuffSeconds = Math.max(
          0.1,
          finiteNonNegative(starspark.activeTrailRemainingSeconds, 1),
        );
        activeBuffMaxSeconds = STARSPARK_W_DURATION_TICKS / SIM_TICK_RATE;
      }
      if (slot === 'R') {
        if (starspark.pendingMeteorCount > 0) {
          activeBuffSeconds = Math.max(
            0.1,
            finiteNonNegative(starspark.activeMeteorCountdownSeconds, 1),
          );
          activeBuffMaxSeconds = STARSPARK_R_DELAY_TICKS / SIM_TICK_RATE;
        } else if (starspark.activeCraterCount > 0) {
          activeBuffSeconds = Math.max(
            0.1,
            finiteNonNegative(starspark.activeCraterRemainingSeconds, 1),
          );
          activeBuffMaxSeconds = STARSPARK_R_CRATER_DURATION_TICKS / SIM_TICK_RATE;
        }
      }
    } else if (lanternkeeper) {
      if (slot === 'W') {
        activeBuffSeconds = finiteNonNegative(lanternkeeper.wShieldRemainingSeconds);
        activeBuffMaxSeconds = LANTERNKEEPER_W_DURATION_TICKS / SIM_TICK_RATE;
      }
      if (slot === 'E' && lanternkeeper.activePathCount > 0) {
        activeBuffSeconds = Math.max(
          0.1,
          finiteNonNegative(lanternkeeper.activePathRemainingSeconds, 1),
        );
        activeBuffMaxSeconds = LANTERNKEEPER_E_DURATION_TICKS / SIM_TICK_RATE;
      }
      if (slot === 'R' && lanternkeeper.eternalInvulnActiveCount > 0) {
        activeBuffSeconds = Math.max(0.1, finiteNonNegative(lanternkeeper.eternalRemainingSeconds, 1));
        activeBuffMaxSeconds =
          finiteNonNegative(lanternkeeper.eternalTotalDurationSeconds, 0) ||
          (LANTERNKEEPER_R_DURATION_TICKS[Math.max(0, rankIdx)] ??
            LANTERNKEEPER_R_DURATION_TICKS[0]!) /
            SIM_TICK_RATE;
      }
    } else if (duskbell) {
      if (slot === 'W') {
        activeBuffSeconds = finiteNonNegative(duskbell.wFortifyRemainingSeconds);
        activeBuffMaxSeconds = rankDurationFallback || 3.5;
      }
      if (slot === 'R' && duskbell.activeSanctuaries > 0) {
        activeBuffSeconds = Math.max(0.1, finiteNonNegative(duskbell.sanctuaryRemainingSeconds, 1));
        activeBuffMaxSeconds =
          finiteNonNegative(duskbell.sanctuaryTotalDurationSeconds, 0) ||
          DUSKBELL_R_DURATION_TICKS / SIM_TICK_RATE;
      }
    } else if (wayweaver) {
      if (slot === 'W' && wayweaver.bannerActive) {
        activeBuffSeconds = Math.max(0.1, finiteNonNegative(wayweaver.bannerRemainingSeconds, 1));
        activeBuffMaxSeconds =
          finiteNonNegative(wayweaver.bannerTotalDurationSeconds, 0) ||
          WAYWEAVER_W_DURATION_TICKS / SIM_TICK_RATE;
      }
      if (slot === 'R' && wayweaver.activeArrays > 0) {
        activeBuffSeconds = Math.max(0.1, finiteNonNegative(wayweaver.arrayRemainingSeconds, 1));
        activeBuffMaxSeconds =
          finiteNonNegative(wayweaver.arrayTotalDurationSeconds, 0) ||
          WAYWEAVER_R_DURATION_TICKS / SIM_TICK_RATE;
      }
    }
    if (activeBuffSeconds > 0) {
      activeBuffMaxSeconds = Math.max(activeBuffSeconds, activeBuffMaxSeconds, 0.1);
    } else {
      activeBuffMaxSeconds = 0;
    }

    return {
      slot,
      keyLabel: SKILL_KEY_LABEL[slot],
      def,
      unlocked,
      rank,
      maxRank: def.maxRank,
      manaCost,
      hasEnoughMana,
      cooldownSeconds,
      maxCooldownSeconds,
      activeBuffSeconds,
      activeBuffMaxSeconds,
      freeRecast: isFreeQ2,
      blockedReason,
      ready,
      castShapeTag: resolveSkillCastShapeTag(def, isFreeQ2),
      rangeLabel: resolveSkillRangeLabel(def, isFreeQ2),
    };
  });

  return {
    heroDef,
    level,
    hp: Math.round(finiteNonNegative(hero.hp, 0)),
    maxHp: Math.max(1, Math.round(finiteNonNegative(hero.maxHp, 1))),
    shield: Math.round(finiteNonNegative(hero.shield, 0)),
    mana: Math.round(safeMana),
    maxMana: Math.max(1, Math.round(finiteNonNegative(hero.maxMana, 1))),
    attackDamage: finiteNonNegative(hero.attackDamage, 0),
    abilityPower: finiteNonNegative(hero.abilityPower, 0),
    hasEmberBlessing: heroHasItemPassive(hero, 'ember_blessing'),
    xp: Math.round(finiteNonNegative(hero.xp, 0)),
    xpToNext: Math.round(finiteNonNegative(hero.xpToNext, 0)),
    alive: Boolean(hero.alive),
    slots,
    ...(windplume ? { windplume } : {}),
    ...(ironwall ? { ironwall } : {}),
    ...(tidebreaker ? { tidebreaker } : {}),
    ...(nightswallow ? { nightswallow } : {}),
    ...(starspark ? { starspark } : {}),
    ...(lanternkeeper ? { lanternkeeper } : {}),
    ...(duskbell ? { duskbell } : {}),
    ...(wayweaver ? { wayweaver } : {}),
    ...(snaps.itemPassives ? { itemPassives: snaps.itemPassives } : {}),
  };
}

export function buildPlayerSkillBarFromWorld(
  world: SimWorldView,
  extra?: WindplumeHudSnapshot | HeroHudSnapshots,
): SkillBarViewModel | null {
  const playerHero = world.units.find((u) => u.id === world.playerHeroId);
  if (!playerHero) {
    return null;
  }
  return buildSkillBarViewModel(playerHero, extra);
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatItemPassiveCooldownText(seconds: number): string {
  const safe = finiteNonNegative(seconds, 0);
  if (safe >= 10) {
    return `${Math.ceil(safe)}s`;
  }
  return `${Math.max(0.1, safe).toFixed(1)}s`;
}

export interface ItemPassivePillsLiveStats {
  readonly maxHp?: number;
  readonly abilityPower?: number;
  readonly hasEmberBlessing?: boolean;
}

/**
 * 渲染已装备核心冷却/计数型成品被动的克制状态胶囊（零空闲杂讯，供战中技能栏与单测复用）。
 * 传入可选 liveStats 时，在悬停 title 中补充当前法强/生命与烽火祝祷炉（+22%）联动后的实战估值。
 */
export function renderItemPassivePillsHtml(
  snap: ItemPassivesHudSnapshot | undefined,
  liveStats?: ItemPassivePillsLiveStats,
): string {
  if (!snap) {
    return '';
  }
  const safeStats = typeof liveStats === 'object' && liveStats !== null ? liveStats : undefined;
  const hasValidAp =
    typeof safeStats?.abilityPower === 'number' &&
    Number.isFinite(safeStats.abilityPower) &&
    safeStats.abilityPower >= 0;
  const hasValidMaxHp =
    typeof safeStats?.maxHp === 'number' &&
    Number.isFinite(safeStats.maxHp) &&
    safeStats.maxHp > 0;
  const hasEmberBlessing = Boolean(safeStats?.hasEmberBlessing);
  const emberMult = hasEmberBlessing ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS : 1;
  const emberSuffix = hasEmberBlessing
    ? `，含祝祷+${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)}`
    : '';
  const pills: string[] = [];

  if (snap.hasSpellbladeVerse) {
    const cd = finiteNonNegative(snap.spellbladeCooldownRemainingSeconds, 0);
    const spellbladeEst = hasValidAp
      ? Math.round(
          SPELLBLADE_VERSE_BASE_DAMAGE + safeStats!.abilityPower! * SPELLBLADE_VERSE_AP_RATIO,
        )
      : null;
    if (snap.spellbladeReady) {
      const title =
        spellbladeEst !== null
          ? `编年星典「连章」：下次普攻附带额外魔法爆发（当前约 ${spellbladeEst} 税前魔伤）`
          : '编年星典「连章」：下次普攻附带额外魔法爆发';
      pills.push(
        `<span class="bl-pill bl-pill--gold" data-testid="item-passive-spellblade" title="${escapeHtml(title)}">连章就绪!</span>`,
      );
    } else if (cd > 0) {
      const title =
        spellbladeEst !== null
          ? `编年星典「连章」冷却中（下次触发约 ${spellbladeEst} 税前魔伤）`
          : '编年星典「连章」冷却中';
      pills.push(
        `<span class="bl-pill bl-pill--item-cd" data-testid="item-passive-spellblade" title="${escapeHtml(title)}">连章 ${formatItemPassiveCooldownText(cd)}</span>`,
      );
    }
  }

  if (snap.hasTripleVolley) {
    const interval = Math.max(2, Math.round(finiteNonNegative(snap.tripleVolleyInterval, 3)));
    const hits = Math.max(0, Math.min(interval - 1, Math.round(finiteNonNegative(snap.tripleVolleyHits, 0))));
    const volleyPct = formatPercentRatio(TRIPLE_VOLLEY_CURRENT_HP_RATIO);
    if (hits >= interval - 1) {
      pills.push(
        `<span class="bl-pill bl-pill--gold" data-testid="item-passive-volley" title="追风反曲弓「连矢」：下一箭触发 ${volleyPct} 当前生命物理附伤（单次上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}）">连矢就绪!</span>`,
      );
    } else if (hits > 0) {
      pills.push(
        `<span class="bl-pill bl-pill--item" data-testid="item-passive-volley" title="追风反曲弓「连矢」普攻计数（满 ${interval} 箭触发 ${volleyPct} 当前生命物理附伤，上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}）">连矢 ${hits}/${interval}</span>`,
      );
    }
  }

  if (snap.hasAmbushEdge) {
    const cd = finiteNonNegative(snap.ambushCooldownRemainingSeconds, 0);
    const hpPct = formatPercentRatio(AMBUSH_EDGE_HP_THRESHOLD);
    const bonusPct = formatPercentRatio(AMBUSH_EDGE_BONUS_DAMAGE_RATIO);
    if (snap.ambushReady && cd <= 0) {
      pills.push(
        `<span class="bl-pill bl-pill--item-ready" data-testid="item-passive-ambush" title="暗夜穿云刺「绝影」：对 &gt;${hpPct} 血精英/首领/巨兽首击 +${bonusPct} 爆发">绝影就绪</span>`,
      );
    } else if (cd > 0) {
      pills.push(
        `<span class="bl-pill bl-pill--item-cd" data-testid="item-passive-ambush" title="暗夜穿云刺「绝影」冷却中">绝影 ${formatItemPassiveCooldownText(cd)}</span>`,
      );
    }
  }

  if (snap.hasLifelineBastion) {
    const cd = finiteNonNegative(snap.lifelineCooldownRemainingSeconds, 0);
    const hpThresholdPct = formatPercentRatio(LIFELINE_BASTION_HP_THRESHOLD);
    const lifelineEst = hasValidMaxHp
      ? Math.round(
          (LIFELINE_BASTION_SHIELD_BASE +
            safeStats!.maxHp! * LIFELINE_BASTION_SHIELD_HP_RATIO) *
            emberMult,
        )
      : null;
    if (snap.lifelineReady && cd <= 0) {
      const title =
        lifelineEst !== null
          ? `星磐卫盾「镇岳」：血量跌破 ${hpThresholdPct} 自动触发护盾（当前约 ${lifelineEst}${emberSuffix}）`
          : `星磐卫盾「镇岳」：血量跌破 ${hpThresholdPct} 自动触发护盾`;
      pills.push(
        `<span class="bl-pill bl-pill--item-ready" data-testid="item-passive-lifeline" title="${escapeHtml(title)}">镇岳就绪</span>`,
      );
    } else if (cd > 0) {
      const title =
        lifelineEst !== null
          ? `星磐卫盾「镇岳」冷却中（就绪护盾约 ${lifelineEst}${emberSuffix}）`
          : '星磐卫盾「镇岳」冷却中';
      pills.push(
        `<span class="bl-pill bl-pill--item-cd" data-testid="item-passive-lifeline" title="${escapeHtml(title)}">镇岳 ${formatItemPassiveCooldownText(cd)}</span>`,
      );
    }
  }

  if (snap.hasUnyieldingMend) {
    const cd = finiteNonNegative(snap.unyieldingCooldownRemainingSeconds, 0);
    const healPct = formatPercentRatio(UNYIELDING_MEND_HEAL_HP_RATIO);
    const mendEst = hasValidMaxHp
      ? Math.round(safeStats!.maxHp! * UNYIELDING_MEND_HEAL_HP_RATIO * emberMult)
      : null;
    if (snap.unyieldingReady && cd <= 0) {
      const title =
        mendEst !== null
          ? `坚韧战袍「不屈」：受控或吃重击自动回复 ${healPct} 最大生命（当前约 ${mendEst}${emberSuffix}）`
          : `坚韧战袍「不屈」：受控或吃重击自动回复 ${healPct} 最大生命`;
      pills.push(
        `<span class="bl-pill bl-pill--item-ready" data-testid="item-passive-unyielding" title="${escapeHtml(title)}">不屈就绪</span>`,
      );
    } else if (cd > 0) {
      const title =
        mendEst !== null
          ? `坚韧战袍「不屈」冷却中（就绪回血约 ${mendEst}${emberSuffix}）`
          : '坚韧战袍「不屈」冷却中';
      pills.push(
        `<span class="bl-pill bl-pill--item-cd" data-testid="item-passive-unyielding" title="${escapeHtml(title)}">不屈 ${formatItemPassiveCooldownText(cd)}</span>`,
      );
    }
  }

  return pills.join('');
}

function buildStackPipsHtml(litCount: number, maxCount: number): string {
  let html = '';
  for (let i = 0; i < maxCount; i += 1) {
    html += `<span class="bl-stack-pip${i < litCount ? ' bl-stack-pip--lit' : ''}"></span>`;
  }
  return html;
}

/**
 * 渲染技能栏悬停战术提示浮卡 HTML（纯函数，主动技能展示完整 detail + 阶位强化要点，键位严格 Q/F/E/R）。
 */
export function renderSkillBarTooltipHtml(
  vm: SkillBarViewModel,
  target: SkillSlot | 'P',
): string {
  if (target === 'P') {
    const passiveDetail =
      (vm.heroDef.passive.detail ?? '').trim() || vm.heroDef.passive.summary;
    const passiveFormula = formatPassiveFormula(vm.heroDef, resolveLiveHeroStats(vm));
    const passiveFormulaHtml = passiveFormula.formulaText
      ? `<div class="bl-tooltip-formula bl-tooltip-formula--${passiveFormula.tone}" data-role="tooltip-formula">
        <span class="bl-tooltip-formula-main">${escapeHtml(passiveFormula.formulaText)}</span>
        ${
          passiveFormula.estimateText
            ? `<span class="bl-tooltip-formula-est" data-role="tooltip-formula-estimate">${escapeHtml(passiveFormula.estimateText)}</span>`
            : ''
        }
      </div>`
      : '';
    return `
      <div class="bl-tooltip-head">
        <span class="bl-tooltip-title">[被动] ${escapeHtml(vm.heroDef.passive.name)}</span>
        <span class="bl-tooltip-meta">${escapeHtml(vm.heroDef.name)} · ${escapeHtml(vm.heroDef.title)}</span>
      </div>
      ${passiveFormulaHtml}
      <div class="bl-tooltip-summary">${escapeHtml(passiveDetail)}</div>
    `;
  }

  const slotVm = vm.slots.find((s) => s.slot === target);
  if (!slotVm) {
    return '';
  }

  const isTidebreakerQ2 =
    Boolean(vm.alive) &&
    vm.heroDef.id === 'tidebreaker' &&
    slotVm.slot === 'Q' &&
    Boolean(vm.tidebreaker?.q2Ready);
  const displayName = isTidebreakerQ2 ? '回潮斩' : slotVm.def.name;
  const safeMaxCd = finiteNonNegative(slotVm.maxCooldownSeconds, 0);
  const cdText = `${safeMaxCd.toFixed(1).replace(/\.0$/, '')}s`;
  const safeQ2Remaining = Math.max(0.1, finiteNonNegative(vm.tidebreaker?.q2RemainingSeconds, 0));
  const q2RemainingText = `${safeQ2Remaining.toFixed(1).replace(/\.0$/, '')}s`;
  const safeRank = Math.round(finiteNonNegative(slotVm.rank, 0));
  const safeMaxRank = Math.round(finiteNonNegative(slotVm.maxRank, 0));
  const safeUnlockLevel = Math.round(finiteNonNegative(slotVm.def.unlockLevel, 1));
  const safeManaCost = Math.round(finiteNonNegative(slotVm.manaCost, 0));
  const rankLabel = slotVm.unlocked
    ? `${safeRank}/${safeMaxRank} 阶`
    : `Lv.${safeUnlockLevel} 解锁`;
  const metaTail = isTidebreakerQ2
    ? `免费二段 · 窗口 ${q2RemainingText}`
    : `法力 ${safeManaCost} · 冷却 ${cdText}`;
  const detailText =
    (slotVm.def.detail ?? '').trim() || slotVm.def.summary;
  const upgradeNoteText = (slotVm.def.upgradeNote ?? '').trim();
  const isUlt = slotVm.slot === 'R';
  const upgradeHtml = upgradeNoteText
    ? `<div class="bl-tooltip-upgrade${isUlt ? ' bl-tooltip-upgrade--ult' : ''}" data-role="tooltip-upgrade">
        <span class="bl-tooltip-upgrade-tag">${isUlt ? '阶位亮点' : '阶位强化'}</span>
        <span class="bl-tooltip-upgrade-text">${escapeHtml(upgradeNoteText)}</span>
      </div>`
    : '';
  const keyLabel = escapeHtml(SKILL_KEY_LABEL[slotVm.slot] ?? slotVm.keyLabel ?? '');
  const shapeRangeText = resolveSkillRangeLabel(slotVm.def, isTidebreakerQ2);
  const shapeRangeHtml = shapeRangeText
    ? `<span class="bl-tooltip-shape" data-testid="tooltip-shape-range">${escapeHtml(shapeRangeText)}</span>`
    : '';
  const liveStats = resolveLiveHeroStats(vm);
  const formula = formatSkillFormula(slotVm.def, {
    rank: safeRank,
    unlocked: slotVm.unlocked,
    ...liveStats,
    tidebreakerQ2Ready: isTidebreakerQ2,
  });
  const formulaHtml = formula.formulaText
    ? `<div class="bl-tooltip-formula bl-tooltip-formula--${formula.tone}" data-role="tooltip-formula">
        <span class="bl-tooltip-formula-main">${escapeHtml(formula.formulaText)}</span>
        ${
          formula.estimateText
            ? `<span class="bl-tooltip-formula-est" data-role="tooltip-formula-estimate">${escapeHtml(formula.estimateText)}</span>`
            : ''
        }
      </div>`
    : '';

  return `
    <div class="bl-tooltip-head">
      <div class="bl-tooltip-title-row">
        <span class="bl-tooltip-title">[${keyLabel}] ${escapeHtml(displayName)}</span>
        ${shapeRangeHtml}
      </div>
      <span class="bl-tooltip-meta">${rankLabel} · ${metaTail}</span>
    </div>
    ${formulaHtml}
    <div class="bl-tooltip-summary">${escapeHtml(detailText)}</div>
    ${upgradeHtml}
    <div class="bl-tooltip-tactics">
      <div class="bl-tactic-box bl-tactic-box--do">
        <span class="bl-tactic-label">何时施放</span>
        ${escapeHtml(slotVm.def.whenToCast)}
      </div>
      <div class="bl-tactic-box bl-tactic-box--dont">
        <span class="bl-tactic-label">何时留手</span>
        ${escapeHtml(slotVm.def.whenNotToCast)}
      </div>
    </div>
  `;
}

/**
 * 挂载「烽火与星图」技能栏组件（零外部依赖，纯 DOM + 程序化 SVG，键位统一 Q/F/E/R）。
 * 使用 aria-disabled 替代原生 button.disabled，确保未解锁/冷却/缺蓝技能始终可悬停查看战术提示且不卡死浮卡。
 */
export function mountSkillBar(
  container: HTMLElement,
  actions: SkillBarActions,
): SkillBarHandle {
  const root = document.createElement('div');
  root.className = 'bl-skillbar-root';
  root.innerHTML = `
    <div class="bl-tooltip" data-role="tooltip" aria-live="polite"></div>
    <div class="bl-skillbar-shell" data-testid="skillbar-shell">
      <div class="bl-hero-panel" data-role="hero-panel">
        <div class="bl-hero-emblem-wrap">
          <div class="bl-hero-emblem" data-role="emblem">
            <div data-role="emblem-svg"></div>
          </div>
          <span class="bl-level-badge" data-role="level">Lv.1</span>
        </div>
        <div class="bl-hero-vitals">
          <div class="bl-hero-header">
            <div class="bl-hero-identity">
              <span class="bl-hero-name" data-role="hero-name"></span>
              <span class="bl-hero-role" data-role="hero-role" data-testid="skillbar-hero-role"></span>
              <span class="bl-hero-dead-pill" data-role="hero-dead" data-testid="skillbar-hero-dead" style="display:none">阵亡</span>
            </div>
            <span class="bl-hero-title" data-role="hero-title"></span>
          </div>
          <div class="bl-bar-track">
            <div class="bl-bar-fill bl-bar-fill--hp" data-role="hp-fill" style="width:100%"></div>
            <div class="bl-bar-shield" data-role="shield-fill" style="display:none;left:0%;width:0%"></div>
            <div class="bl-bar-label"><span>生命</span><span data-role="hp-text">0 / 0</span></div>
          </div>
          <div class="bl-bar-track">
            <div class="bl-bar-fill bl-bar-fill--mana" data-role="mana-fill" style="width:100%"></div>
            <div class="bl-bar-label"><span>法力</span><span data-role="mana-text">0 / 0</span></div>
          </div>
          <div class="bl-xp-track" title="经验进度">
            <div class="bl-xp-fill" data-role="xp-fill" style="width:0%"></div>
          </div>
        </div>
      </div>

      <div class="bl-skills-column">
        <div class="bl-passive-row" data-role="passive-row" tabindex="0" aria-label="查看被动技能详情">
          <div class="bl-passive-identity">
            <span data-role="passive-svg"></span>
            <span class="bl-passive-name" data-role="passive-name"></span>
            <div class="bl-stack-pips" data-role="stack-pips"></div>
          </div>
          <div class="bl-status-tags" data-role="status-tags"></div>
        </div>
        <div class="bl-slots-row" data-role="slots-row"></div>
      </div>
    </div>
  `;

  container.appendChild(root);

  const shell = root.querySelector<HTMLElement>('[data-testid="skillbar-shell"]')!;
  const heroPanelEl = root.querySelector<HTMLElement>('[data-role="hero-panel"]')!;
  const tooltipEl = root.querySelector<HTMLElement>('[data-role="tooltip"]')!;
  const emblemSvgEl = root.querySelector<HTMLElement>('[data-role="emblem-svg"]')!;
  const levelEl = root.querySelector<HTMLElement>('[data-role="level"]')!;
  const heroNameEl = root.querySelector<HTMLElement>('[data-role="hero-name"]')!;
  const heroRoleEl = root.querySelector<HTMLElement>('[data-role="hero-role"]')!;
  const heroDeadEl = root.querySelector<HTMLElement>('[data-role="hero-dead"]')!;
  heroDeadEl.textContent = '阵亡';
  const heroTitleEl = root.querySelector<HTMLElement>('[data-role="hero-title"]')!;
  const hpFillEl = root.querySelector<HTMLElement>('[data-role="hp-fill"]')!;
  const shieldFillEl = root.querySelector<HTMLElement>('[data-role="shield-fill"]')!;
  const hpTextEl = root.querySelector<HTMLElement>('[data-role="hp-text"]')!;
  const manaFillEl = root.querySelector<HTMLElement>('[data-role="mana-fill"]')!;
  const manaTextEl = root.querySelector<HTMLElement>('[data-role="mana-text"]')!;
  const xpFillEl = root.querySelector<HTMLElement>('[data-role="xp-fill"]')!;
  const passiveRowEl = root.querySelector<HTMLElement>('[data-role="passive-row"]')!;
  const passiveSvgEl = root.querySelector<HTMLElement>('[data-role="passive-svg"]')!;
  const passiveNameEl = root.querySelector<HTMLElement>('[data-role="passive-name"]')!;
  const stackPipsEl = root.querySelector<HTMLElement>('[data-role="stack-pips"]')!;
  const statusTagsEl = root.querySelector<HTMLElement>('[data-role="status-tags"]')!;
  const slotsRowEl = root.querySelector<HTMLElement>('[data-role="slots-row"]')!;

  let lastVm: SkillBarViewModel | null = null;
  let renderedHeroId: HeroId | null = null;
  let hoveredTarget: SkillSlot | 'P' | null = null;
  let lastTooltipKey = '';
  let lastPipsKey = '';
  let lastTagsHtml = '';
  let lastPassiveName = '';
  let lastPassiveAriaLabel = '查看被动技能详情';

  interface SlotEls {
    button: HTMLButtonElement;
    manaEl: HTMLElement;
    iconEl: HTMLElement;
    nameEl: HTMLElement;
    shapeTagEl: HTMLElement;
    ranksEl: HTMLElement;
    cdCurtainEl: HTMLElement;
    cdBarEl: HTMLElement;
    cdTextEl: HTMLElement;
    blockBadgeEl: HTMLElement;
    buffBadgeEl: HTMLElement;
    buffProgressEl: HTMLElement;
    buffProgressFillEl: HTMLElement;
    ready: boolean;
    lastRankKey: string;
  }

  const slotElements = new Map<SkillSlot, SlotEls>();

  function setHovered(target: SkillSlot | 'P' | null): void {
    if (hoveredTarget === target && target === null) {
      return;
    }
    hoveredTarget = target;
    actions.onHoverSkill?.(target === 'P' ? null : target);
    renderTooltip();
  }

  passiveRowEl.addEventListener('mouseenter', () => setHovered('P'));
  passiveRowEl.addEventListener('mouseleave', () => {
    if (hoveredTarget === 'P') setHovered(null);
  });
  passiveRowEl.addEventListener('focus', () => setHovered('P'));
  passiveRowEl.addEventListener('blur', () => {
    if (hoveredTarget === 'P') setHovered(null);
  });

  for (const slot of SLOTS) {
    const keyLabel = SKILL_KEY_LABEL[slot];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bl-skill-btn${slot === 'R' ? ' bl-skill-btn--ult' : ''}`;
    btn.dataset.slot = slot;
    btn.dataset.key = keyLabel;
    btn.dataset.testid = `skill-btn-${slot}`;
    btn.setAttribute('aria-disabled', 'false');
    btn.innerHTML = `
      <div class="bl-skill-top">
        <span class="bl-keycap">${keyLabel}</span>
        <span class="bl-mana-tag" data-role="mana">0</span>
      </div>
      <div class="bl-skill-icon" data-role="icon"></div>
      <div class="bl-skill-name" data-role="name"></div>
      <div class="bl-skill-footer">
        <div class="bl-rank-dots" data-role="ranks"></div>
        <span class="bl-shape-tag" data-role="shape-tag" data-testid="skill-shape-tag-${slot}"></span>
      </div>
      <div class="bl-cd-curtain" data-role="cd-curtain" style="display:none">
        <div class="bl-cd-bar" data-role="cd-bar" style="height:0%"></div>
        <span class="bl-cd-text" data-role="cd-text"></span>
      </div>
      <span class="bl-block-badge" data-role="block-badge" data-testid="skill-block-badge-${slot}" style="display:none"></span>
      <span class="bl-buff-badge" data-role="buff-badge" data-testid="skill-buff-badge-${slot}" style="display:none"></span>
      <div class="bl-buff-progress" data-role="buff-progress" style="display:none">
        <div class="bl-buff-progress-fill" data-role="buff-progress-fill" style="width:0%"></div>
      </div>
    `;

    const els: SlotEls = {
      button: btn,
      manaEl: btn.querySelector<HTMLElement>('[data-role="mana"]')!,
      iconEl: btn.querySelector<HTMLElement>('[data-role="icon"]')!,
      nameEl: btn.querySelector<HTMLElement>('[data-role="name"]')!,
      shapeTagEl: btn.querySelector<HTMLElement>('[data-role="shape-tag"]')!,
      ranksEl: btn.querySelector<HTMLElement>('[data-role="ranks"]')!,
      cdCurtainEl: btn.querySelector<HTMLElement>('[data-role="cd-curtain"]')!,
      cdBarEl: btn.querySelector<HTMLElement>('[data-role="cd-bar"]')!,
      cdTextEl: btn.querySelector<HTMLElement>('[data-role="cd-text"]')!,
      blockBadgeEl: btn.querySelector<HTMLElement>('[data-role="block-badge"]')!,
      buffBadgeEl: btn.querySelector<HTMLElement>('[data-role="buff-badge"]')!,
      buffProgressEl: btn.querySelector<HTMLElement>('[data-role="buff-progress"]')!,
      buffProgressFillEl: btn.querySelector<HTMLElement>('[data-role="buff-progress-fill"]')!,
      ready: false,
      lastRankKey: '',
    };

    btn.addEventListener('click', () => {
      btn.blur();
      if (els.ready) {
        actions.onCastSkill(slot);
      }
    });
    btn.addEventListener('mouseenter', () => setHovered(slot));
    btn.addEventListener('mouseleave', () => {
      if (hoveredTarget === slot) setHovered(null);
    });
    btn.addEventListener('focus', () => setHovered(slot));
    btn.addEventListener('blur', () => {
      if (hoveredTarget === slot) setHovered(null);
    });

    slotsRowEl.appendChild(btn);
    slotElements.set(slot, els);
  }

  function renderTooltip(): void {
    if (!hoveredTarget || !lastVm) {
      if (lastTooltipKey !== '') {
        lastTooltipKey = '';
        tooltipEl.classList.remove('bl-tooltip--visible');
      }
      return;
    }

    if (hoveredTarget === 'P') {
      const pFormula = formatPassiveFormula(lastVm.heroDef, resolveLiveHeroStats(lastVm));
      const pKey = `${lastVm.heroDef.id}:P:${lastVm.heroDef.passive.name}:${lastVm.heroDef.passive.detail}:${lastVm.heroDef.passive.summary}:${pFormula.tone}:${pFormula.formulaText}:${pFormula.estimateText ?? ''}`;
      if (pKey !== lastTooltipKey) {
        lastTooltipKey = pKey;
        tooltipEl.innerHTML = renderSkillBarTooltipHtml(lastVm, 'P');
      }
      tooltipEl.classList.add('bl-tooltip--visible');
      return;
    }

    const slotVm = lastVm.slots.find((s) => s.slot === hoveredTarget);
    if (!slotVm) {
      lastTooltipKey = '';
      tooltipEl.classList.remove('bl-tooltip--visible');
      return;
    }
    const isTidebreakerQ2 =
      Boolean(lastVm.alive) &&
      lastVm.heroDef.id === 'tidebreaker' &&
      slotVm.slot === 'Q' &&
      Boolean(lastVm.tidebreaker?.q2Ready);
    const displayName = isTidebreakerQ2 ? '回潮斩' : slotVm.def.name;
    const safeMaxCd = finiteNonNegative(slotVm.maxCooldownSeconds, 0);
    const q2RemKey = isTidebreakerQ2
      ? `q2:${Math.max(0.1, finiteNonNegative(lastVm.tidebreaker?.q2RemainingSeconds, 0)).toFixed(1)}`
      : safeMaxCd.toFixed(1);
    const liveStats = resolveLiveHeroStats(lastVm);
    const formula = formatSkillFormula(slotVm.def, {
      rank: Math.round(finiteNonNegative(slotVm.rank, 0)),
      unlocked: slotVm.unlocked,
      ...liveStats,
      tidebreakerQ2Ready: isTidebreakerQ2,
    });
    const shapeRangeKey = resolveSkillRangeLabel(slotVm.def, isTidebreakerQ2);
    const tooltipKey = `${lastVm.heroDef.id}:${slotVm.slot}:${displayName}:${shapeRangeKey}:${slotVm.unlocked}:${slotVm.rank}:${slotVm.manaCost}:${q2RemKey}:${formula.formulaText}:${formula.estimateText ?? ''}:${slotVm.def.detail}:${slotVm.def.upgradeNote}`;
    if (tooltipKey === lastTooltipKey) {
      tooltipEl.classList.add('bl-tooltip--visible');
      return;
    }
    lastTooltipKey = tooltipKey;

    tooltipEl.innerHTML = renderSkillBarTooltipHtml(lastVm, hoveredTarget);
    tooltipEl.classList.add('bl-tooltip--visible');
  }

  function update(vm: SkillBarViewModel): void {
    lastVm = vm;

    if (renderedHeroId !== vm.heroDef.id) {
      renderedHeroId = vm.heroDef.id;
      lastTooltipKey = '';
      lastPipsKey = '';
      lastTagsHtml = '';
      stackPipsEl.innerHTML = '';
      statusTagsEl.innerHTML = '';
      shell.style.setProperty('--bl-hero-color', vm.heroDef.signatureColor);
      emblemSvgEl.innerHTML = renderHeroSilhouetteSvg(
        vm.heroDef.silhouette,
        vm.heroDef.signatureColor,
        vm.heroDef.accentColor,
      );
      heroNameEl.textContent = vm.heroDef.name;
      heroRoleEl.textContent = SKILLBAR_ROLE_LABELS[vm.heroDef.role] ?? vm.heroDef.role;
      for (const r of ALL_HERO_ROLES) {
        heroRoleEl.classList.toggle(`bl-hero-role--${r}`, r === vm.heroDef.role);
      }
      heroTitleEl.textContent = vm.heroDef.title;
      passiveSvgEl.innerHTML = renderSkillGlyphSvg(
        vm.heroDef.id,
        'P',
        vm.heroDef.signatureColor,
      );

      for (const slotVm of vm.slots) {
        const els = slotElements.get(slotVm.slot);
        if (!els) continue;
        els.iconEl.innerHTML = renderSkillGlyphSvg(
          vm.heroDef.id,
          slotVm.slot,
          slotVm.slot === 'R' ? '#f2b84b' : vm.heroDef.signatureColor,
        );
        els.nameEl.textContent = slotVm.def.name;
        els.lastRankKey = '';
      }
    }

    const rawPassiveName = vm.heroDef.passive.name ?? '';
    if (rawPassiveName !== lastPassiveName) {
      lastPassiveName = rawPassiveName;
      passiveNameEl.textContent = rawPassiveName;
    }
    const trimmedPassiveName = rawPassiveName.trim();
    const nextPassiveAriaLabel = trimmedPassiveName
      ? `查看被动「${trimmedPassiveName}」详情`
      : '查看被动技能详情';
    if (nextPassiveAriaLabel !== lastPassiveAriaLabel) {
      lastPassiveAriaLabel = nextPassiveAriaLabel;
      passiveRowEl.setAttribute('aria-label', nextPassiveAriaLabel);
    }

    heroPanelEl.classList.toggle('bl-hero-panel--dead', !vm.alive);
    heroDeadEl.style.display = vm.alive ? 'none' : 'inline-flex';
    levelEl.textContent = `Lv.${vm.level}`;
    const safeMaxHp = Math.max(1, finiteNonNegative(vm.maxHp, 1));
    const safeHp = finiteNonNegative(vm.hp, 0);
    const safeShield = finiteNonNegative(vm.shield, 0);
    const safeMaxMana = Math.max(1, finiteNonNegative(vm.maxMana, 1));
    const safeMana = finiteNonNegative(vm.mana, 0);
    const hpPct = Math.min(100, Math.max(0, (safeHp / safeMaxHp) * 100));
    const shieldPct = Math.min(100, Math.max(0, (safeShield / safeMaxHp) * 100));
    const shieldLeftPct = Math.max(0, Math.min(hpPct, 100 - shieldPct));
    const manaPct = Math.min(100, Math.max(0, (safeMana / safeMaxMana) * 100));
    const xpPct =
      vm.xpToNext > 0 ? Math.min(100, Math.max(0, (vm.xp / vm.xpToNext) * 100)) : 100;

    hpFillEl.style.width = `${hpPct.toFixed(1)}%`;
    shieldFillEl.style.display = safeShield > 0 ? 'block' : 'none';
    shieldFillEl.style.left = `${shieldLeftPct.toFixed(1)}%`;
    shieldFillEl.style.width = `${shieldPct.toFixed(1)}%`;
    hpTextEl.textContent =
      safeShield > 0 ? `${vm.hp}+${vm.shield} / ${vm.maxHp}` : `${vm.hp} / ${vm.maxHp}`;
    manaFillEl.style.width = `${manaPct.toFixed(1)}%`;
    manaTextEl.textContent = `${vm.mana} / ${vm.maxMana}`;
    xpFillEl.style.width = `${xpPct.toFixed(1)}%`;

    let heroTagsHtml = '';
    if (vm.windplume) {
      const wp = vm.windplume;
      const pipsKey = `wp:${wp.windStacks}/${wp.maxWindStacks}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(wp.windStacks, wp.maxWindStacks);
      }

      const tags: string[] = [];
      const windSec = finiteNonNegative(wp.windRemainingSeconds, 0);
      const timerSuffix =
        wp.windStacks > 0 && windSec > 0 ? `·${Math.max(0.1, windSec).toFixed(1)}s` : '';
      const kiteSuffix = wp.windStacks > 0 && wp.kiteReady ? '·走A续风' : '';
      tags.push(
        `<span class="bl-pill${wp.windStacks > 0 ? ' bl-pill--active' : ''}">风势 ${wp.windStacks}/${wp.maxWindStacks}${timerSuffix}${kiteSuffix}</span>`,
      );
      tags.push(
        `<span class="bl-pill${wp.nextShotIsPiercing ? ' bl-pill--gold' : ''}">${wp.nextShotIsPiercing ? '贯风就绪' : `贯风 ${wp.shotsUntilPiercing}箭`}</span>`,
      );
      const pierceFlashSec = finiteNonNegative(wp.pierceFlashRemainingSeconds, 0);
      const pierceHits = Math.round(finiteNonNegative(wp.lastPierceHitCount, 0));
      if (pierceFlashSec > 0 && pierceHits > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">贯风穿刺 ${pierceHits}敌</span>`);
      }
      const eBuffSec = finiteNonNegative(wp.eBuffRemainingSeconds, 0);
      if (eBuffSec > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">猎风 ${Math.max(0.1, eBuffSec).toFixed(1)}s</span>`,
        );
      }
      const wRangeSec = finiteNonNegative(wp.wRangeBuffRemainingSeconds, 0);
      if (wRangeSec > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--active">射程+${WINDPLUME_W_RANGE_BONUS} · ${Math.max(0.1, wRangeSec).toFixed(1)}s</span>`,
        );
      }
      if (wp.activeTailwinds > 0) {
        const twSec = finiteNonNegative(wp.tailwindRemainingSeconds, 0);
        const twPart = twSec > 0 ? ` ${Math.max(0.1, twSec).toFixed(1)}s` : '';
        tags.push(`<span class="bl-pill bl-pill--active">顺风带${twPart}</span>`);
      }
      const rSummarySec = finiteNonNegative(wp.rSummaryFlashRemainingSeconds, 0);
      const rHits = Math.round(finiteNonNegative(wp.lastRHitCount, 0));
      if (rSummarySec > 0 && rHits > 0) {
        const rBonus = Math.round(finiteNonNegative(wp.lastRBonusHitCount, 0));
        tags.push(
          `<span class="bl-pill bl-pill--gold">贯岳 ${rHits}敌${rBonus > 0 ? ` · 远狙${rBonus}` : ''}</span>`,
        );
      }
      heroTagsHtml = tags.join('');
    } else if (vm.ironwall) {
      const iw = vm.ironwall;
      const pipsKey = `iw:${iw.rockStacks}/${iw.maxRockStacks}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(iw.rockStacks, iw.maxRockStacks);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${iw.rockStacks > 0 ? ' bl-pill--gold' : ''}">岩契 ${iw.rockStacks}/${iw.maxRockStacks}${iw.passiveDrPercent > 0 ? ` (-${iw.passiveDrPercent}%伤)` : ''}</span>`,
      );
      if (finiteNonNegative(iw.shockwaveFlashRemainingSeconds, 0) > 0) {
        tags.push('<span class="bl-pill bl-pill--gold">磐岩震波!</span>');
      }
      if (finiteNonNegative(iw.qRefundFlashRemainingSeconds, 0) > 0 && iw.lastQRefunded) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">裂垣聚敌 ${Math.round(finiteNonNegative(iw.lastQHitCount, 0))} · -${formatPercentRatio(IRONWALL_Q_REFUND_RATIO)}CD!</span>`,
        );
      }
      if (iw.towerShieldShareActive) {
        const towerAmt = Math.round(finiteNonNegative(iw.lastSharedTowerShieldAmount, 0));
        const towerSec = finiteNonNegative(iw.towerShieldShareRemainingSeconds, 0);
        const amtPart = towerAmt > 0 ? ` +${towerAmt}` : '';
        const secPart = towerSec > 0 ? ` · ${Math.max(0.1, towerSec).toFixed(1)}s` : '';
        tags.push(`<span class="bl-pill bl-pill--active">护塔分盾${amtPart}${secPart}</span>`);
      }
      const wFortifySec = finiteNonNegative(iw.wFortifyRemainingSeconds);
      if (wFortifySec > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">玄甲 ${Math.max(0.1, wFortifySec).toFixed(1)}s</span>`,
        );
      }
      if (iw.lastTauntCount > 0) {
        const tauntSec = finiteNonNegative(iw.tauntRemainingSeconds, 0);
        const tauntSecPart = tauntSec > 0 ? ` · ${Math.max(0.1, tauntSec).toFixed(1)}s` : '';
        tags.push(
          `<span class="bl-pill bl-pill--gold">嘲讽 ${Math.round(finiteNonNegative(iw.lastTauntCount, 0))}敌${tauntSecPart}</span>`,
        );
      }
      if (iw.activeSealRings > 0) {
        const ringSec = finiteNonNegative(iw.sealRingRemainingSeconds, 0);
        const rooted = Math.round(finiteNonNegative(iw.sealRingRootedCount, 0));
        const rootedPart = rooted > 0 ? ` ${rooted}敌` : '';
        const secPart = ringSec > 0 ? ` · ${Math.max(0.1, ringSec).toFixed(1)}s` : '';
        const detPart = iw.sealRingDetonatesOnExpire ? '（蓄二爆）' : '';
        tags.push(
          `<span class="bl-pill bl-pill--active">封岳定身${rootedPart}${secPart}${detPart}</span>`,
        );
      } else if (finiteNonNegative(iw.rDetonateFlashRemainingSeconds, 0) > 0) {
        const detHits = Math.round(finiteNonNegative(iw.lastRDetonateHitCount, 0));
        tags.push(
          `<span class="bl-pill bl-pill--gold">千钧引爆${detHits > 0 ? `命中 ${detHits}敌!` : '!'}</span>`,
        );
      }
      heroTagsHtml = tags.join('');
    } else if (vm.tidebreaker) {
      const tb = vm.tidebreaker;
      const litPips = Math.max(
        0,
        Math.min(7, Math.floor(finiteNonNegative(tb.missingHpPercent, 0) / 10)),
      );
      const pipsKey = `tb:${litPips}/7`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 7);
      }

      const tags: string[] = [];
      const dmgBonus = Math.round(finiteNonNegative(tb.passiveDamageBonusPercent, 0));
      const asBonus = finiteNonNegative(tb.passiveAttackSpeedBonusPercent, 0);
      const asSuffix = asBonus > 0 ? `/+${formatFormulaNumber(asBonus)}%攻速` : '';
      tags.push(
        `<span class="bl-pill${dmgBonus > 0 ? ' bl-pill--gold' : ''}">逆潮 +${dmgBonus}%伤${asSuffix}</span>`,
      );
      if (vm.alive && tb.q2Ready) {
        const q2Sec = Math.max(0.1, finiteNonNegative(tb.q2RemainingSeconds, 0));
        tags.push(
          `<span class="bl-pill bl-pill--active">二段回潮 ${q2Sec.toFixed(1)}s</span>`,
        );
      }
      const q2ExecFlashSec = finiteNonNegative(tb.q2ExecuteFlashRemainingSeconds, 0);
      const q2ExecCount = Math.round(finiteNonNegative(tb.lastQ2ExecuteCount, 0));
      if (q2ExecFlashSec > 0 && q2ExecCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">破浪斩杀 ${q2ExecCount}敌!</span>`);
      }
      const stanceSec = finiteNonNegative(tb.stanceRemainingSeconds, 0);
      const wCounterFlashSec = finiteNonNegative(tb.wCounterFlashRemainingSeconds, 0);
      const wCounterHits = Math.round(finiteNonNegative(tb.lastWCounterHitCount, 0));
      const wCounterHeal = Math.round(finiteNonNegative(tb.lastWCounterHeal, 0));
      if (stanceSec > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">饮潮 ${Math.max(0.1, stanceSec).toFixed(1)}s (蓄${Math.round(finiteNonNegative(tb.stanceStoredDamage, 0))})</span>`,
        );
      } else if (wCounterFlashSec > 0 && (wCounterHits > 0 || wCounterHeal > 0)) {
        const healPart = wCounterHeal > 0 ? `·回+${wCounterHeal}` : '';
        tags.push(
          `<span class="bl-pill bl-pill--active">饮潮反震 ${wCounterHits}敌${healPart}</span>`,
        );
      }
      const rKills = Math.round(finiteNonNegative(tb.lastRKillCount, 0));
      const rRefundPct = Math.round(finiteNonNegative(tb.lastRRefundPercent, 0));
      const rFlashSec = finiteNonNegative(tb.rSummaryFlashRemainingSeconds, 0);
      const rShatters = Math.round(finiteNonNegative(tb.lastRShieldShatterCount, 0));
      if (rKills > 0) {
        const refundPart = rRefundPct > 0 ? ` · 返${rRefundPct}%CD` : '';
        const shatterPart = rFlashSec > 0 && rShatters > 0 ? ` · 破盾 ${rShatters}` : '';
        tags.push(
          `<span class="bl-pill bl-pill--gold">斩杀 ${rKills}${refundPart}${shatterPart}</span>`,
        );
      } else if (rFlashSec > 0 && rShatters > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">沧海破盾 ${rShatters}敌!</span>`);
      }
      heroTagsHtml = tags.join('');
    } else if (vm.nightswallow) {
      const ns = vm.nightswallow;
      const clampedProgress = Math.max(0, Math.min(1, finiteNonNegative(ns.outOfCombatProgressRatio, 0)));
      const litPips = ns.featherReady
        ? 4
        : Math.max(0, Math.min(4, Math.floor(clampedProgress * 4)));
      const pipsKey = `ns:${litPips}/4`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 4);
      }

      const tags: string[] = [];
      const oocTotalSec = NIGHTSWALLOW_OUT_OF_COMBAT_TICKS / SIM_TICK_RATE;
      const oocRemainingSec = Math.max(0.1, (1 - clampedProgress) * oocTotalSec);
      tags.push(
        `<span class="bl-pill${ns.featherReady ? ' bl-pill--gold' : ''}">${ns.featherReady ? '衔羽就绪' : `脱战蓄羽 ${oocRemainingSec.toFixed(1)}s`}</span>`,
      );
      if (ns.activeMarkedCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">印记 ${ns.activeMarkedCount}</span>`);
      }
      const wBuffSec = finiteNonNegative(ns.wBuffRemainingSeconds);
      if (wBuffSec > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">掠影 ${Math.max(0.1, wBuffSec).toFixed(1)}s</span>`);
      }
      const eVeilSec = finiteNonNegative(ns.eVeilRemainingSeconds);
      if (eVeilSec > 0) {
        const eSilencePart =
          ns.lastESilenceCount > 0 ? ` · 沉默 ${Math.round(finiteNonNegative(ns.lastESilenceCount))}敌` : '';
        tags.push(
          `<span class="bl-pill bl-pill--gold">羽幕 ${Math.max(0.1, eVeilSec).toFixed(1)}s${eSilencePart}</span>`,
        );
      }
      const rEscapeSec = finiteNonNegative(ns.rEscapeRemainingSeconds);
      if (rEscapeSec > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">脱身 ${Math.max(0.1, rEscapeSec).toFixed(1)}s</span>`);
      }
      if (ns.wResetCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">重置F ×${ns.wResetCount}</span>`);
      }
      heroTagsHtml = tags.join('');
    } else if (vm.starspark) {
      const ss = vm.starspark;
      const litPips =
        ss.maxStackEnemyCount > 0 ? 3 : Math.max(0, Math.min(2, ss.burningEnemyCount));
      const pipsKey = `ss:${litPips}/3`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 3);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${ss.burningEnemyCount > 0 ? ' bl-pill--gold' : ''}">星灼 ${ss.burningEnemyCount}敌</span>`,
      );
      if (ss.maxStackEnemyCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">满层殉爆 ${ss.maxStackEnemyCount}</span>`);
      }
      if (ss.activeTrailCount > 0) {
        const trailSec = finiteNonNegative(ss.activeTrailRemainingSeconds, 0);
        const trailPart = trailSec > 0 ? ` ${Math.max(0.1, trailSec).toFixed(1)}s` : '';
        tags.push(`<span class="bl-pill bl-pill--active">焦土星轨${trailPart}</span>`);
      }
      const eRefundSec = finiteNonNegative(ss.eRefundFlashRemainingSeconds, 0);
      const eRestored = Math.round(finiteNonNegative(ss.lastEManaRestored, 0));
      if (eRefundSec > 0 && eRestored > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">聚星回蓝 +${eRestored}</span>`);
      }
      if (ss.pendingMeteorCount > 0) {
        const meteorSec = finiteNonNegative(ss.activeMeteorCountdownSeconds, 0);
        const meteorPart = meteorSec > 0 ? ` ${Math.max(0.1, meteorSec).toFixed(1)}s` : '';
        tags.push(`<span class="bl-pill bl-pill--gold">陨星预警${meteorPart}</span>`);
      } else if (ss.activeCraterCount > 0) {
        const craterSec = finiteNonNegative(ss.activeCraterRemainingSeconds, 0);
        const craterPart = craterSec > 0 ? ` ${Math.max(0.1, craterSec).toFixed(1)}s` : '';
        tags.push(`<span class="bl-pill bl-pill--active">灼烧陨坑${craterPart}</span>`);
      }
      const chainFlashSec = finiteNonNegative(ss.chainFlashRemainingSeconds, 0);
      const recentChain = Math.round(finiteNonNegative(ss.lastChainDetonationCount, 0));
      if (chainFlashSec > 0 && recentChain > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">余烬连锁 ×${recentChain}!</span>`);
      } else if (ss.chainDetonationCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">星链 ×${ss.chainDetonationCount}</span>`);
      }
      heroTagsHtml = tags.join('');
    } else if (vm.lanternkeeper) {
      const lk = vm.lanternkeeper;
      const litPips = (lk.afterglowActive ? 1 : 0) + (lk.afterglowAttackReady ? 1 : 0);
      const pipsKey = `lk:${litPips}/2`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 2);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${lk.afterglowAttackReady ? ' bl-pill--gold' : lk.afterglowActive ? ' bl-pill--active' : ''}">${lk.afterglowAttackReady ? '光尘普攻就绪' : lk.afterglowActive ? '余辉回蓝中' : '余辉待触发'}</span>`,
      );
      if (lk.eternalInvulnActiveCount > 0) {
        const remSecRaw = finiteNonNegative(lk.eternalRemainingSeconds, 0);
        const blocked = Math.round(finiteNonNegative(lk.eternalBlockedDamage, 0));
        const saves = Math.round(finiteNonNegative(lk.eternalLethalSaveCount, 0));
        const invulnLabel =
          lk.eternalRemainingSeconds !== undefined && remSecRaw > 0
            ? `长明无敌 ${Math.max(0.1, remSecRaw).toFixed(1)}s${blocked > 0 ? ` · 挡 ${blocked}` : ` (${lk.eternalInvulnActiveCount}人)`}`
            : `长明无敌 ${lk.eternalInvulnActiveCount}人`;
        tags.push(`<span class="bl-pill bl-pill--gold">${invulnLabel}</span>`);
        if (saves > 0) {
          tags.push(`<span class="bl-pill bl-pill--gold">绝境救下 ${saves}人!</span>`);
        }
        if (lk.lastRCleanseCount > 0) {
          tags.push(`<span class="bl-pill bl-pill--active">驱散 ${Math.round(finiteNonNegative(lk.lastRCleanseCount))}控</span>`);
        }
      } else if (finiteNonNegative(lk.lastRSummaryFlashSeconds, 0) > 0) {
        const totalBlocked = Math.round(finiteNonNegative(lk.lastRTotalBlocked, 0));
        const totalHeal = Math.round(finiteNonNegative(lk.lastRTotalHeal, 0));
        const totalSaves = Math.round(finiteNonNegative(lk.lastRLethalSaveCount, 0));
        const summaryParts: string[] = [
          totalSaves > 0 ? `绝境救下 ${totalSaves}人` : '长明绽放',
        ];
        if (totalBlocked > 0) {
          summaryParts.push(`挡 ${totalBlocked}`);
        }
        if (totalHeal > 0) {
          summaryParts.push(`回血 +${totalHeal}`);
        }
        tags.push(`<span class="bl-pill bl-pill--gold">${summaryParts.join(' · ')}</span>`);
      }
      if (lk.markedEnemyCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">余辉增伤 ${lk.markedEnemyCount}敌</span>`);
      }
      if (lk.activePathCount > 0) {
        const pathSec = finiteNonNegative(lk.activePathRemainingSeconds, 0);
        const pathPart = pathSec > 0 ? ` ${Math.max(0.1, pathSec).toFixed(1)}s` : '';
        tags.push(`<span class="bl-pill bl-pill--active">引路风灯${pathPart}</span>`);
      }
      const wShieldSec = finiteNonNegative(lk.wShieldRemainingSeconds, 0);
      if (lk.lastWTargetKind === 'tower' && wShieldSec > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">星盾护塔 ${Math.max(0.1, wShieldSec).toFixed(1)}s</span>`);
      } else if (lk.lastWTargetKind === 'hero' && wShieldSec > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">星盾护友 ${Math.max(0.1, wShieldSec).toFixed(1)}s</span>`);
      }
      heroTagsHtml = tags.join('');
    } else if (vm.duskbell) {
      const db = vm.duskbell;
      const maxStacks = Math.max(1, Math.round(finiteNonNegative(db.maxChimeStacks, 3)));
      const curStacks = Math.min(maxStacks, Math.round(finiteNonNegative(db.chimeStacks, 0)));
      const pipsKey = `db:${curStacks}/${maxStacks}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(curStacks, maxStacks);
      }

      const tags: string[] = [];
      const decaySec = finiteNonNegative(db.chimeDecayRemainingSeconds, 0);
      const decayPart = curStacks > 0 && decaySec > 0 ? `·${Math.max(0.1, decaySec).toFixed(1)}s` : '';
      const drPct = Math.round(finiteNonNegative(db.passiveDrPercent, 0));
      const drPart = drPct > 0 ? `·${drPct}%减伤` : '';
      tags.push(
        `<span class="bl-pill${curStacks > 0 || drPct > 0 ? ' bl-pill--gold' : ''}">钟韵 ${curStacks}/${maxStacks}${drPart}${decayPart}</span>`,
      );
      if (finiteNonNegative(db.passiveFlashRemainingSeconds, 0) > 0 && db.lastPassiveStacksConsumed > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">余韵震波 ×${Math.round(db.lastPassiveStacksConsumed)}!</span>`,
        );
      }
      const wSec = finiteNonNegative(db.wFortifyRemainingSeconds, 0);
      if (wSec > 0) {
        const towerPart = db.lastWSharedTowerId !== null ? '·护塔' : '';
        tags.push(
          `<span class="bl-pill bl-pill--active">青钟护垣 ${Math.max(0.1, wSec).toFixed(1)}s${towerPart}</span>`,
        );
      }
      if (db.activeSanctuaries > 0) {
        const sSec = finiteNonNegative(db.sanctuaryRemainingSeconds, 0);
        const burstPart = db.sanctuaryBurstsOnExpire ? '（蓄二震）' : '';
        tags.push(
          `<span class="bl-pill bl-pill--active">镇垣结界 ${Math.max(0.1, sSec).toFixed(1)}s${burstPart}</span>`,
        );
      } else if (finiteNonNegative(db.rExpiryFlashRemainingSeconds, 0) > 0) {
        const hits = Math.round(finiteNonNegative(db.lastRExpiryHitCount, 0));
        tags.push(
          `<span class="bl-pill bl-pill--gold">镇岳余震${hits > 0 ? ` ${hits}敌!` : '!'}</span>`,
        );
      }
      heroTagsHtml = tags.join('');
    } else if (vm.wayweaver) {
      const ww = vm.wayweaver;
      const maxPips = Math.max(1, Math.round(finiteNonNegative(ww.attacksPerShuttle, 4)));
      const filledPips = ww.shuttleReady
        ? maxPips
        : Math.min(maxPips, Math.round(finiteNonNegative(ww.attacksTowardShuttle, 0)));
      const pipsKey = `ww:${filledPips}/${maxPips}:${ww.shuttleReady ? 1 : 0}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(filledPips, maxPips);
      }

      const tags: string[] = [];
      if (ww.shuttleReady) {
        const decaySec = finiteNonNegative(ww.shuttleDecayRemainingSeconds, 0);
        const decayPart = decaySec > 0 ? ` ${Math.max(0.1, decaySec).toFixed(1)}s` : '';
        tags.push(
          `<span class="bl-pill bl-pill--gold">织星梭 +${WAYWEAVER_PASSIVE_BONUS_RANGE}码${decayPart}</span>`,
        );
      } else {
        tags.push(`<span class="bl-pill">织星梭 ${filledPips}/${maxPips}</span>`);
      }
      if (finiteNonNegative(ww.passiveFlashRemainingSeconds, 0) > 0 && ww.lastPassiveShredApplied) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">破防 -${formatPercentRatio(WAYWEAVER_PASSIVE_SHRED_RATIO)}双抗</span>`,
        );
      }
      if (ww.bannerActive) {
        const wSec = finiteNonNegative(ww.bannerRemainingSeconds, 0);
        tags.push(`<span class="bl-pill bl-pill--active">策旗 ${Math.max(0.1, wSec).toFixed(1)}s</span>`);
      }
      if (ww.activeArrays > 0) {
        const rSec = finiteNonNegative(ww.arrayRemainingSeconds, 0);
        const burstPart = ww.arrayBurstsOnExpire ? '·再震' : '';
        tags.push(`<span class="bl-pill bl-pill--active">天枢 ${Math.max(0.1, rSec).toFixed(1)}s${burstPart}</span>`);
      } else if (finiteNonNegative(ww.rExpiryFlashRemainingSeconds, 0) > 0) {
        const hits = Math.round(finiteNonNegative(ww.lastRExpiryHitCount, 0));
        tags.push(`<span class="bl-pill bl-pill--gold">归枢余震${hits > 0 ? ` ${hits}敌!` : '!'}</span>`);
      }
      heroTagsHtml = tags.join('');
    } else if (lastPipsKey !== '') {
      lastPipsKey = '';
      stackPipsEl.innerHTML = '';
    }

    const itemPillsHtml = vm.itemPassives
      ? renderItemPassivePillsHtml(vm.itemPassives, resolveLiveHeroStats(vm))
      : '';
    const nextTagsHtml = `${heroTagsHtml}${itemPillsHtml}`;
    if (nextTagsHtml !== lastTagsHtml) {
      lastTagsHtml = nextTagsHtml;
      statusTagsEl.innerHTML = nextTagsHtml;
    }

    for (const slotVm of vm.slots) {
      const els = slotElements.get(slotVm.slot);
      if (!els) continue;

      const isTidebreakerQ2 =
        Boolean(vm.alive) &&
        vm.heroDef.id === 'tidebreaker' &&
        slotVm.slot === 'Q' &&
        Boolean(vm.tidebreaker?.q2Ready);
      const onCd = slotVm.cooldownSeconds > 0;
      const effectiveBlockedReason: SkillBlockedReason | null = !vm.alive
        ? 'dead'
        : !slotVm.unlocked
          ? 'locked'
          : slotVm.blockedReason === 'control' || slotVm.blockedReason === 'root'
            ? slotVm.blockedReason
            : onCd
              ? 'cooldown'
              : !slotVm.hasEnoughMana
                ? 'oom'
                : null;
      const ready = effectiveBlockedReason === null;
      const isControlBlocked = effectiveBlockedReason === 'control';
      const isRootBlocked = effectiveBlockedReason === 'root';
      const isDeadBlocked = effectiveBlockedReason === 'dead';
      const isFreeRecast = Boolean(vm.alive) && Boolean(slotVm.freeRecast ?? isTidebreakerQ2);
      const activeBuffSec =
        !vm.alive && slotVm.freeRecast ? 0 : finiteNonNegative(slotVm.activeBuffSeconds, 0);
      const hasActiveBuff = activeBuffSec > 0;
      els.ready = ready;

      els.button.setAttribute('aria-disabled', ready ? 'false' : 'true');
      els.button.classList.toggle('bl-skill-btn--unavailable', !ready);
      els.button.classList.toggle('bl-skill-btn--dead', isDeadBlocked);
      els.button.classList.toggle('bl-skill-btn--locked', !slotVm.unlocked);
      els.button.classList.toggle('bl-skill-btn--control', isControlBlocked);
      els.button.classList.toggle('bl-skill-btn--root', isRootBlocked);
      els.button.classList.toggle('bl-skill-btn--oom', effectiveBlockedReason === 'oom');
      els.button.classList.toggle('bl-skill-btn--cooldown', slotVm.unlocked && onCd);
      els.button.classList.toggle('bl-skill-btn--buff-active', hasActiveBuff);
      els.button.classList.toggle('bl-skill-btn--recast-active', hasActiveBuff && isFreeRecast);

      els.manaEl.textContent = `${Math.round(finiteNonNegative(slotVm.manaCost, 0))}`;
      els.manaEl.classList.toggle(
        'bl-mana-tag--short',
        slotVm.unlocked && !slotVm.hasEnoughMana,
      );

      if (vm.heroDef.id === 'tidebreaker' && slotVm.slot === 'Q') {
        els.nameEl.textContent = isTidebreakerQ2 ? '回潮斩' : slotVm.def.name;
        els.shapeTagEl.textContent = resolveSkillCastShapeTag(slotVm.def, isTidebreakerQ2);
      } else {
        els.shapeTagEl.textContent =
          slotVm.castShapeTag ?? resolveSkillCastShapeTag(slotVm.def, false);
      }

      const rankKey = slotVm.unlocked
        ? `${slotVm.rank}/${slotVm.maxRank}`
        : `L${slotVm.def.unlockLevel}`;
      if (rankKey !== els.lastRankKey) {
        els.lastRankKey = rankKey;
        if (!slotVm.unlocked) {
          els.ranksEl.innerHTML = `<span class="bl-rank-locked-text">Lv.${slotVm.def.unlockLevel}解锁</span>`;
        } else {
          let dots = '';
          for (let r = 0; r < slotVm.maxRank; r += 1) {
            dots += `<span class="bl-rank-dot${r < slotVm.rank ? ' bl-rank-dot--filled' : ''}"></span>`;
          }
          els.ranksEl.innerHTML = dots;
        }
      }

      if (slotVm.unlocked && onCd) {
        const pct = Math.min(
          100,
          Math.max(0, (slotVm.cooldownSeconds / slotVm.maxCooldownSeconds) * 100),
        );
        els.cdCurtainEl.style.display = 'grid';
        els.cdBarEl.style.height = `${pct.toFixed(1)}%`;
        els.cdTextEl.textContent =
          slotVm.cooldownSeconds >= 10
            ? `${Math.ceil(slotVm.cooldownSeconds)}`
            : Math.max(0.1, slotVm.cooldownSeconds).toFixed(1);
      } else {
        els.cdCurtainEl.style.display = 'none';
      }

      els.blockBadgeEl.classList.toggle('bl-block-badge--control', isControlBlocked);
      els.blockBadgeEl.classList.toggle('bl-block-badge--root', isRootBlocked);
      if (isControlBlocked) {
        els.blockBadgeEl.style.display = 'inline-flex';
        els.blockBadgeEl.textContent = '受控';
      } else if (isRootBlocked) {
        els.blockBadgeEl.style.display = 'inline-flex';
        els.blockBadgeEl.textContent = '定身';
      } else {
        els.blockBadgeEl.style.display = 'none';
        els.blockBadgeEl.textContent = '';
      }

      els.buffBadgeEl.classList.toggle('bl-buff-badge--recast', hasActiveBuff && isFreeRecast);
      els.buffProgressFillEl.classList.toggle(
        'bl-buff-progress-fill--recast',
        hasActiveBuff && isFreeRecast,
      );
      if (hasActiveBuff) {
        const buffSecText = `${Math.max(0.1, activeBuffSec).toFixed(1)}s`;
        const maxBuffSec = Math.max(
          activeBuffSec,
          finiteNonNegative(slotVm.activeBuffMaxSeconds, activeBuffSec),
          0.1,
        );
        const buffPct = Math.min(100, Math.max(0, (activeBuffSec / maxBuffSec) * 100));
        els.buffBadgeEl.style.display = 'inline-flex';
        els.buffBadgeEl.textContent = isFreeRecast
          ? `免费 ${buffSecText}`
          : `生效 ${buffSecText}`;
        els.buffProgressEl.style.display = 'block';
        els.buffProgressFillEl.style.width = `${buffPct.toFixed(1)}%`;
      } else {
        els.buffBadgeEl.style.display = 'none';
        els.buffBadgeEl.textContent = '';
        els.buffProgressEl.style.display = 'none';
        els.buffProgressFillEl.style.width = '0%';
      }
    }

    if (hoveredTarget) {
      renderTooltip();
    }
  }

  return {
    update,
    setTooltipSlot(slot) {
      setHovered(slot);
    },
    destroy() {
      if (hoveredTarget !== null) {
        hoveredTarget = null;
        actions.onHoverSkill?.(null);
      }
      root.remove();
    },
  };
}
