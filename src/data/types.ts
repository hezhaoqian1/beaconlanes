/**
 * Pure TypeScript domain types for Beacon Lanes (Hero Team scope).
 * Shared core primitives and enums are re-exported directly from src/sim/contracts.ts
 * so battlefield core, hero/item simulation, and UI share a single source of truth.
 */

import {
  MAX_HERO_LEVEL,
  MAX_ITEM_SLOTS,
  SIM_DT,
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type DamageType,
  type EliteAffix,
  type EntityId,
  type GamePhase,
  type HeroRole,
  type HeroSilhouette,
  type ItemCategory,
  type LaneId,
  type MinionArchetype,
  type SkillSlot,
  type StatusEffectKind as ContractStatusEffectKind,
  type Team,
  type TowerTier,
  type Vec2,
} from '../sim/contracts';

export { SIM_TICK_RATE, SIM_DT, MAX_HERO_LEVEL, MAX_ITEM_SLOTS };
export const MAX_INVENTORY_SLOTS = MAX_ITEM_SLOTS;

export type {
  EntityId,
  LaneId,
  Team,
  DamageType,
  TowerTier,
  Vec2,
  HeroRole,
  HeroSilhouette,
  SkillSlot,
  ItemCategory,
  MinionArchetype,
  EliteAffix,
};

export type WavePhase = GamePhase;

export type HeroId =
  | 'ironwall'
  | 'tidebreaker'
  | 'nightswallow'
  | 'starspark'
  | 'windplume'
  | 'lanternkeeper'
  | 'duskbell'
  | 'wayweaver';

export type SkillTargetType =
  | 'self'
  | 'point'
  | 'direction'
  | 'enemy_unit'
  | 'ally_or_tower';

export type StatusEffectKind =
  | ContractStatusEffectKind
  | 'silence'
  | 'damage_reduction'
  | 'mark'
  | 'armor_shred'
  | 'mr_shred'
  | 'attack_speed_buff';

export type ItemTier = 1 | 2;

export type BossId =
  | 'boss_ironmaw'
  | 'boss_duskweaver'
  | 'boss_cinderhusk'
  | 'boss_eclipse_sovereign';

export interface HeroBaseStats {
  readonly maxHp: number;
  readonly maxMana: number;
  readonly hpRegen: number;
  readonly manaRegen: number;
  readonly attackDamage: number;
  readonly abilityPower: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly attackSpeed: number;
  readonly attackRange: number;
  readonly moveSpeed: number;
  readonly radius: number;
}

export interface HeroGrowthStats {
  readonly maxHp: number;
  readonly maxMana: number;
  readonly hpRegen: number;
  readonly manaRegen: number;
  readonly attackDamage: number;
  readonly abilityPower: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly attackSpeed: number;
}

export interface PassiveDefinition {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly detail: string;
}

export interface SkillDefinition {
  readonly slot: SkillSlot;
  readonly id: string;
  readonly name: string;
  readonly targetType: SkillTargetType;
  readonly summary: string;
  readonly detail: string;
  /** 明确说明该技能的最佳施放时机（战术收益最大化的场景） */
  readonly whenToCast: string;
  /** 明确说明该技能不应随意交出的场景（避免浪费冷却、法力或丧失关键保命/反制牌） */
  readonly whenNotToCast: string;
  readonly unlockLevel: number;
  readonly maxRank: number;
  readonly manaCost: readonly number[];
  readonly cooldown: readonly number[];
  readonly range: number;
  readonly radius?: number;
  readonly width?: number;
  readonly duration?: readonly number[];
  readonly damageType?: DamageType;
  readonly baseValues: readonly number[];
  readonly adRatio?: number;
  readonly apRatio?: number;
  readonly hpRatio?: number;
  readonly upgradeNote: string;
}

export type HeroDifficulty = 1 | 2 | 3 | 4 | 5;

export interface HeroRecommendedPairing {
  readonly companionHeroIds: readonly [HeroId, HeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
  /** 一句话说明为何这样搭配（阵容互补理由） */
  readonly synergyReason: string;
}

export interface HeroBuildPath {
  /** 路线稳定 ID（同一英雄内唯一，供商店推荐切换与局内记忆使用） */
  readonly id: string;
  /** 路线名称（2~5 字，如「狂潮破城」「铁潮镇垣」） */
  readonly name: string;
  /** 玩法倾向短标签（如「推线·斩杀」「守塔·反震」） */
  readonly playstyleTag: string;
  /** 可选强调色（安全 hex，用于在营市与选人面板区分两条路线视觉气质） */
  readonly accentColor?: string;
  /** 一句话说明该路线核心玩法、属性倾向与手感差异 */
  readonly summary: string;
  /** 按购入顺序排列的 4 件 2 阶成品装备（首件为鞋履/传令号移速系，后 3 件非鞋履） */
  readonly items: readonly string[];
  /** 与该出装路线机制契合的 W6/W11 战地军策 ID（同一英雄双路线互不重叠，供营市局内高亮引导） */
  readonly synergyDoctrines?: readonly BattlefieldDoctrineId[];
}

export interface HeroDefinition {
  readonly id: HeroId;
  readonly name: string;
  readonly title: string;
  readonly role: HeroRole;
  readonly signatureColor: string;
  readonly accentColor: string;
  readonly silhouette: HeroSilhouette;
  /** 一句话说清核心定位（用于选人卡片与档案首行，简洁完整不截断） */
  readonly oneLineRole: string;
  /** 操作上手难度星级（1 = 上手极易 ~ 5 = 高手专精） */
  readonly difficulty: HeroDifficulty;
  /** 以该英雄为主控时的推荐 2 名随从与分路搭配 */
  readonly recommendedPairing: HeroRecommendedPairing;
  readonly summary: string;
  readonly strengths: readonly string[];
  readonly tradeoff: string;
  readonly baseStats: HeroBaseStats;
  readonly growthStats: HeroGrowthStats;
  readonly passive: PassiveDefinition;
  readonly skills: Readonly<Record<SkillSlot, SkillDefinition>>;
  readonly recommendedItems: readonly string[];
  /** 可选多套差异化推荐出装路线（首条与 recommendedItems 保持一致） */
  readonly buildPaths?: readonly HeroBuildPath[];
}

export interface ItemStats {
  readonly maxHp?: number;
  readonly maxMana?: number;
  readonly hpRegen?: number;
  readonly manaRegen?: number;
  readonly attackDamage?: number;
  readonly abilityPower?: number;
  readonly armor?: number;
  readonly magicResist?: number;
  readonly attackSpeedPct?: number;
  readonly moveSpeed?: number;
  readonly cdr?: number;
  readonly omnivamp?: number;
  /** 固定护甲穿透（与 contracts.ts 单位约定一致） */
  readonly armorPen?: number;
  /** 固定法术穿透（与 contracts.ts 单位约定一致） */
  readonly magicPen?: number;
  readonly tenacity?: number;
}

export interface ItemDefinition {
  readonly id: string;
  readonly name: string;
  readonly tier: ItemTier;
  readonly category: ItemCategory;
  readonly cost: number;
  readonly recipe: readonly string[];
  readonly combineCost: number;
  readonly stats: ItemStats;
  readonly passiveId?: string;
  readonly passiveName?: string;
  readonly passiveDesc?: string;
  readonly iconShape: string;
  readonly accentColor: string;
}

export interface EconomyState {
  gold: number;
  totalEarned: number;
  totalSpent: number;
  lastInterest: number;
  inventory: string[];
}

export interface MinionArchetypeDefinition {
  readonly archetype: MinionArchetype;
  readonly name: string;
  readonly silhouette: string;
  readonly primaryColor: string;
  readonly maxHp: number;
  readonly attackDamage: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly attackSpeed: number;
  readonly attackRange: number;
  readonly moveSpeed: number;
  readonly radius: number;
  readonly goldReward: number;
  readonly xpReward: number;
  readonly isFlying: boolean;
  readonly prioritizesTowers: boolean;
  readonly frontDamageReduction?: number;
  readonly explodeRadius?: number;
  readonly explodeDamage?: number;
  readonly healRadius?: number;
  readonly healAmount?: number;
  readonly healInterval?: number;
  readonly description: string;
}

export interface EliteAffixDefinition {
  readonly id: EliteAffix;
  readonly name: string;
  readonly color: string;
  readonly description: string;
  readonly hpMultiplier: number;
  readonly damageMultiplier: number;
  readonly speedMultiplier: number;
  readonly armorBonus: number;
  readonly splitCount?: number;
}

export interface BossDefinition {
  readonly id: BossId;
  readonly name: string;
  readonly title: string;
  readonly waveNumber: 5 | 10 | 15 | 20;
  readonly primaryColor: string;
  readonly maxHp: number;
  readonly attackDamage: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly attackSpeed: number;
  readonly attackRange: number;
  readonly moveSpeed: number;
  readonly radius: number;
  readonly goldReward: number;
  readonly xpReward: number;
  readonly mechanicSummary: string;
  readonly abilities: readonly {
    readonly id: string;
    readonly name: string;
    readonly cooldown: number;
    readonly description: string;
  }[];
}
