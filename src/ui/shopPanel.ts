import { HERO_MAP, getHeroBuildPaths } from '../data/heroes';
import {
  FINISHED_ITEMS,
  ITEM_LIST,
  getItemDefinition,
  getUpgradesFromItem,
  isBootMoveSpeedItem,
  type ItemId,
} from '../data/items';
import {
  MAX_HERO_LEVEL,
  MAX_INVENTORY_SLOTS,
  type EconomyState,
  type HeroDefinition,
  type HeroId,
  type ItemCategory,
  type ItemDefinition,
  type ItemStats,
  type ItemTier,
} from '../data/types';
import type { BattlefieldDoctrineId } from '../sim/contracts';
import { DOCTRINE_CONFIGS } from '../sim/core/doctrine';
import {
  INTEREST_PER_STEP,
  INTEREST_STEP_GOLD,
  MAX_INTEREST,
  calculatePrepInterest,
} from '../sim/items/economy';
import {
  SELL_REFUND_PERCENT,
  getCraftingTreeView,
  getItemSellValue,
  quoteItemPurchase,
  type PurchaseFailureReason,
} from '../sim/items/shop';
import { computeHeroStats } from '../sim/items/stats';
import './shopPanel.css';

export type ShopFilter =
  | 'all'
  | 'recommended'
  | 'basic'
  | 'attack'
  | 'magic'
  | 'defense'
  | 'utility';

export interface ShopFilterMeta {
  readonly id: ShopFilter;
  readonly label: string;
}

export const SHOP_FILTERS: readonly ShopFilterMeta[] = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'recommended', label: '推荐' },
  { id: 'basic', label: '基础件' },
  { id: 'attack', label: '攻击' },
  { id: 'magic', label: '法术' },
  { id: 'defense', label: '防御' },
  { id: 'utility', label: '功能·机动' },
]);

const VALID_SHOP_FILTER_SET: ReadonlySet<string> = new Set<ShopFilter>(
  SHOP_FILTERS.map((entry) => entry.id),
);

const CATEGORY_LABELS: Readonly<Record<ItemCategory, string>> = Object.freeze({
  attack: '攻击',
  magic: '法术',
  defense: '防御',
  mobility: '机动',
  utility: '功能',
});

const SAFE_HEX_COLOR_RE =
  /^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
const DEFAULT_ACCENT_COLOR = '#d8a24a';

/** 全部 16 件 2 阶成品装备已在 stats.ts / passives.ts / hooks.ts 中实装触发的唯一被动 ID */
export const IMPLEMENTED_ITEM_PASSIVE_IDS: ReadonlySet<string> = new Set([
  'siege_breaker',
  'triple_volley',
  'blood_tide',
  'ambush_edge',
  'astral_amplify',
  'shatter_resist',
  'spellblade_verse',
  'ember_blessing',
  'iron_thorns',
  'lifeline_bastion',
  'unyielding_mend',
  'cinder_aura',
  'rapid_march',
  'star_stride',
  'steady_march',
  'rally_aura',
]);

export function isItemPassiveImplemented(passiveId?: string): boolean {
  return typeof passiveId === 'string' && IMPLEMENTED_ITEM_PASSIVE_IDS.has(passiveId);
}

/** 与核心层 `DOCTRINE_PARAMS`（doctrine.ts）对齐的战地军策营市展示常量（不修改标价与结算逻辑） */
const BOUNTY_WARRANT_INTEREST_PER_STEP = 6;
const BOUNTY_WARRANT_MAX_INTEREST = 50;
const QUARTERMASTER_REBATE_GOLD = 85;

export interface ShopPanelInput {
  readonly heroId?: HeroId | (string & {}) | null;
  readonly gold: number;
  readonly inventory: readonly (ItemId | (string & {}))[];
  readonly selectedItemId?: ItemId | (string & {}) | null;
  readonly filter?: ShopFilter;
  readonly shopAccessible?: boolean;
  /** 指定当前展示的英雄推荐出装路线 ID（缺省默认取英雄首条路线；在 mountShopPanel 中会自动记忆玩家局内切换） */
  readonly buildPathId?: string | null;
  /** 当前已激活战地军策（用于同步赏金通缉利息规则与军需返现提示，缺省按基础规则展示） */
  readonly activeDoctrines?: readonly (BattlefieldDoctrineId | (string & {}))[];
  /** 当前战场异象波次利息倍率（如疾潮悬赏 1.3；缺省为 1） */
  readonly waveInterestMult?: number;
}

export interface AlternateBuildPathRef {
  readonly id: string;
  readonly name: string;
  readonly playstyleTag: string;
  readonly accentColor: string;
  /** 该成品在备选路线中的顺位（1~4） */
  readonly order: number;
}

export type ShopBuildStepStatus =
  | 'owned'
  | 'next_ready'
  | 'next_short'
  | 'next_blocked'
  | 'upcoming';

export interface ShopBuildStepViewModel {
  readonly order: number;
  readonly itemId: ItemId;
  readonly item: ItemDefinition;
  readonly status: ShopBuildStepStatus;
  readonly ownedComponentCount: number;
  readonly totalComponentCount: number;
  readonly netCost: number;
  readonly goldShortfall: number;
  readonly canBuy: boolean;
  readonly isSelected: boolean;
}

export interface ShopBuildPathViewModel {
  readonly id: string;
  readonly name: string;
  readonly playstyleTag: string;
  readonly accentColor: string;
  readonly summary: string;
  readonly itemIds: readonly ItemId[];
  readonly steps: readonly ShopBuildStepViewModel[];
  readonly isActive: boolean;
  readonly ownedCount: number;
  readonly totalCount: number;
  readonly matchedDoctrineIds: readonly BattlefieldDoctrineId[];
  readonly matchedDoctrineLabels: readonly string[];
  readonly isDoctrineSynergy: boolean;
  /** 基于 computeHeroStats 满级实算的 4 件套核心属性加成速览（已含星图增幅与 40% 冷却上限） */
  readonly statHighlights: readonly string[];
  /** 当前路线按购入顺序的首件未成型成品 ID（全部 4 件已成型时为 null） */
  readonly nextItemId: ItemId | null;
  /** 当前路线首件未成型成品名称（全部成型时为 null） */
  readonly nextItemName: string | null;
  /** 下件未成型成品当前折抵背包散件后的实付净价（已成型或无下件为 null） */
  readonly nextItemNetCost: number | null;
  /** 下件未成型成品当前仍缺金币数（0 表示金币已足够或已成型） */
  readonly nextItemGoldShortfall: number;
  /** 当前金币是否已足够支付下件未成型成品净价（仅计金币，不计格位或战斗锁定） */
  readonly nextItemCanAfford: boolean;
  /** 当前是否可立即购入/合成下件未成型成品（同时满足备战期可买 + 金币足 + 格位够） */
  readonly nextItemCanBuy: boolean;
  /** 下件未成型成品是否被背包满格阻挡（即使战斗期暂锁也真实暴露满格，不虚假承诺波次结束可买） */
  readonly nextItemBlockedByFullBag: boolean;
  /** 当前路线尚未成型的推荐成品件数（0 表示已全部成型） */
  readonly remainingItemCount: number;
  /** 补齐当前路线全部剩余未成型成品所需的精确净金币（按顺位逐件折抵背包散件，不重复计算同一格位） */
  readonly remainingTotalNetCost: number;
  /** 相对当前生效路线：切换至本路线后换入的新成品名称（当前路线自身为空数组） */
  readonly swapInNames: readonly string[];
  /** 相对当前生效路线：切换至本路线后替换掉的成品名称（当前路线自身为空数组） */
  readonly swapOutNames: readonly string[];
  /** 与当前生效路线共用的核心成品件数（当前路线自身等于 totalCount） */
  readonly sharedItemCount: number;
}

export interface ShopInterestViewModel {
  readonly currentGold: number;
  readonly nextWaveInterest: number;
  readonly maxInterest: number;
  readonly stepGold: number;
  readonly interestPerStep: number;
  readonly interestMult?: number;
  readonly isCapped: boolean;
  readonly nextThresholdGold: number | null;
  readonly goldToNextStep: number;
  readonly nextTierInterest: number;
  readonly filledPips: number;
  readonly totalPips: number;
  readonly progressToNextStepPct: number;
  readonly hintText: string;
}

export interface CatalogComponentSummary {
  readonly itemId: ItemId;
  readonly name: string;
  readonly owned: boolean;
}

export interface BasicComponentRouteTarget {
  readonly order: number;
  readonly itemId: ItemId;
  readonly name: string;
  readonly totalNeed: number;
  readonly stillNeed: number;
}

export interface BasicComponentRouteDemand {
  /** 当前路线剩余未成型成品合计需要该散件的件数 */
  readonly totalRequiredCount: number;
  /** 扣除背包已有散件后，当前路线还需再购入该散件的件数（0 表示已备齐） */
  readonly stillNeededCount: number;
  /** 需要该散件的当前路线剩余未成型成品顺位列表 */
  readonly targets: readonly BasicComponentRouteTarget[];
}

export interface ShopCatalogItemViewModel {
  readonly item: ItemDefinition;
  readonly itemId: ItemId;
  readonly isBasic: boolean;
  readonly isFinished: boolean;
  readonly isRecommended: boolean;
  /** 在当前推荐出装路线中的顺位（1~4；非当前路线推荐件为 null） */
  readonly recommendedOrder: number | null;
  /** 是否为当前出装路线按顺位计的首件未成型推荐成品 */
  readonly isNextRecommended: boolean;
  /** 是否为当前出装路线下一件未成型成品当前仍缺失的 1 阶合成散件 */
  readonly isNextComponent: boolean;
  /** 若为 1 阶散件且当前路线剩余未成型成品需要它，记录跨多件成品的精确需求与是否已备齐 */
  readonly routeComponentDemand?: BasicComponentRouteDemand;
  /** 若非当前路线推荐，但属于同英雄另一条备选路线的推荐成品，则返回该备选路线引用 */
  readonly altBuildPath: AlternateBuildPathRef | null;
  readonly isSelected: boolean;
  readonly isUpgradeTargetForSelected: boolean;
  readonly isComponentOfSelected: boolean;
  readonly ownedCount: number;
  readonly fullCost: number;
  readonly netCost: number;
  readonly savedGold: number;
  readonly consumedComponents: readonly ItemId[];
  readonly missingComponents: readonly ItemId[];
  readonly componentSummary?: readonly CatalogComponentSummary[];
  readonly ownedComponentCount: number;
  readonly totalComponentCount: number;
  readonly canAfford: boolean;
  readonly canBuy: boolean;
  readonly hasMobilityConflict: boolean;
  readonly cannotBuyReason?: PurchaseFailureReason;
  readonly goldShortfall: number;
  readonly resultingSlotCount: number;
}

export interface RecipeNodeViewModel {
  readonly slotPosition: 0 | 1;
  readonly item: ItemDefinition;
  readonly itemId: ItemId;
  readonly owned: boolean;
  readonly matchedSlotIndex: number | null;
  readonly cost: number;
  readonly canAfford: boolean;
  readonly canQuickBuy: boolean;
  readonly hasMobilityConflict: boolean;
  readonly mobilityConflictNames: readonly string[];
  readonly quickBuyReason?: PurchaseFailureReason;
  readonly goldShortfall: number;
}

export interface RecipeTreeViewModel {
  readonly target: ItemDefinition;
  readonly targetId: ItemId;
  readonly components: readonly RecipeNodeViewModel[];
  readonly ownedComponentCount: number;
  readonly totalComponentCount: number;
  readonly consumedComponents: readonly ItemId[];
  readonly missingComponents: readonly ItemId[];
  readonly combineCost: number;
  readonly fullCost: number;
  readonly netCost: number;
  readonly savedGold: number;
  readonly canAfford: boolean;
  readonly canBuy: boolean;
  readonly cannotBuyReason?: PurchaseFailureReason;
  readonly goldShortfall: number;
  readonly resultingSlotCount: number;
}

export interface BasicUpgradeOptionViewModel {
  readonly item: ItemDefinition;
  readonly itemId: ItemId;
  readonly isRecommended: boolean;
  /** 在当前推荐出装路线中的顺位（1~4；非当前路线推荐件为 null） */
  readonly recommendedOrder: number | null;
  /** 是否为当前出装路线按顺位计的首件未成型推荐成品 */
  readonly isNextRecommended: boolean;
  /** 若非当前路线推荐，但属于同英雄备选路线的推荐成品，则返回该备选路线引用 */
  readonly altBuildPath: AlternateBuildPathRef | null;
  readonly ownedCount: number;
  readonly selfOwned: boolean;
  readonly partnerItem: ItemDefinition;
  readonly partnerId: ItemId;
  readonly partnerOwned: boolean;
  readonly partnerCanQuickBuy: boolean;
  readonly primaryHook: string;
  readonly combineCost: number;
  readonly fullCost: number;
  readonly netCost: number;
  readonly savedGold: number;
  readonly canAfford: boolean;
  readonly canBuy: boolean;
  readonly canQuickCraft: boolean;
  readonly hasMobilityConflict: boolean;
  readonly cannotBuyReason?: PurchaseFailureReason;
  readonly goldShortfall: number;
  readonly resultingSlotCount: number;
}

export interface SelectedItemDetailViewModel {
  readonly item: ItemDefinition;
  readonly itemId: ItemId;
  readonly isBasic: boolean;
  readonly isFinished: boolean;
  readonly isRecommended: boolean;
  /** 若非当前路线推荐，但属于同英雄备选路线的推荐成品，则返回该备选路线引用 */
  readonly altBuildPath: AlternateBuildPathRef | null;
  readonly ownedCount: number;
  readonly fullCost: number;
  readonly netCost: number;
  readonly savedGold: number;
  readonly canAfford: boolean;
  readonly canBuy: boolean;
  readonly cannotBuyReason?: PurchaseFailureReason;
  readonly goldShortfall: number;
  readonly resultingSlotCount: number;
  readonly statLabels: readonly string[];
  readonly recipeTree: RecipeTreeViewModel | null;
  readonly buildsInto: readonly BasicUpgradeOptionViewModel[];
  /** 若当前选中 1 阶散件属于英雄当前路线剩余成品的配方部件，记录精确需求与是否已备齐 */
  readonly routeComponentDemand?: BasicComponentRouteDemand;
}

export type InventorySlotRouteRole =
  | 'completed'
  | 'feeds_next'
  | 'feeds_future'
  | 'off_route';

export interface InventorySlotViewModel {
  readonly slotIndex: number;
  readonly item: ItemDefinition | null;
  readonly itemId: ItemId | null;
  readonly sellValue: number;
  readonly sellRefundPercent: number;
  readonly isSelected: boolean;
  readonly isConsumedBySelected: boolean;
  readonly routeRole?: InventorySlotRouteRole;
  readonly routeOrder?: number | null;
  readonly routeTargetItemId?: ItemId | null;
  readonly routeTargetName?: string | null;
  readonly routeTargetCanCraftNow?: boolean;
}

export interface ShopPanelViewModel {
  readonly heroId: HeroId | null;
  readonly heroName: string | null;
  readonly heroTitle: string | null;
  readonly heroColor: string | null;
  readonly gold: number;
  readonly shopAccessible: boolean;
  readonly filter: ShopFilter;
  readonly inventory: readonly ItemId[];
  readonly usedSlots: number;
  readonly maxSlots: number;
  readonly interest: ShopInterestViewModel;
  /** 透传当前已激活战地军策（供 mountShopPanel 内部 selectItem / setFilter 重建 VM 时保真） */
  readonly activeDoctrines?: readonly (BattlefieldDoctrineId | (string & {}))[];
  /** 军需返现激活时购买成品装备的返现金币（未激活为 0；不改变标价与扣费） */
  readonly completedItemRebateGold: number;
  /** 当前英雄可用推荐出装路线列表（无英雄时为空数组） */
  readonly buildPaths: readonly ShopBuildPathViewModel[];
  /** 当前生效的推荐出装路线 ID（无英雄时为 null） */
  readonly activeBuildPathId: string | null;
  /** 当前生效的推荐出装路线视图（无英雄时为 null） */
  readonly activeBuildPath: ShopBuildPathViewModel | null;
  /** 本次构建是否由调用方显式指定 buildPathId（供 mountShopPanel 区分受控更新与局内记忆更新） */
  readonly buildPathExplicit: boolean;
  readonly recommendedItemIds: readonly ItemId[];
  readonly allItems: readonly ShopCatalogItemViewModel[];
  readonly filteredItems: readonly ShopCatalogItemViewModel[];
  readonly selectedItemId: ItemId;
  readonly selectedDetail: SelectedItemDetailViewModel;
  readonly recipeTree: RecipeTreeViewModel | null;
  readonly buildsInto: readonly BasicUpgradeOptionViewModel[];
  readonly inventorySlots: readonly InventorySlotViewModel[];
}

export interface ShopPanelActions {
  readonly onBuyItem: (itemId: ItemId) => void;
  readonly onSellItem: (slotIndex: number) => void;
  readonly onSelectItem?: (itemId: ItemId) => void;
  readonly onFilterChange?: (filter: ShopFilter) => void;
  readonly onSelectBuildPath?: (buildPathId: string) => void;
  readonly onClose?: () => void;
}

export interface ShopPanelHandle {
  update(vm: ShopPanelViewModel): void;
  selectItem(itemId: ItemId): void;
  setFilter(filter: ShopFilter): void;
  setBuildPath(buildPathId: string): void;
  destroy(): void;
}

export function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sanitizeHexColor(
  raw: string,
  fallback: string = DEFAULT_ACCENT_COLOR,
): string {
  const safeFallback =
    typeof fallback === 'string' && SAFE_HEX_COLOR_RE.test(fallback)
      ? fallback
      : DEFAULT_ACCENT_COLOR;
  if (typeof raw !== 'string') {
    return safeFallback;
  }
  return SAFE_HEX_COLOR_RE.test(raw) ? raw : safeFallback;
}

function sanitizeGold(raw: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  return Math.floor(raw);
}

function sanitizeFilter(raw: ShopFilter | string | undefined): ShopFilter {
  if (typeof raw === 'string' && VALID_SHOP_FILTER_SET.has(raw)) {
    return raw as ShopFilter;
  }
  return 'all';
}

function resolveHeroDefinition(
  heroId: HeroId | string | null | undefined,
): HeroDefinition | null {
  if (typeof heroId !== 'string') {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    return null;
  }
  return HERO_MAP[heroId as HeroId];
}

function sanitizeInventory(
  rawInventory: readonly (ItemId | string)[] | null | undefined,
): ItemId[] {
  if (!Array.isArray(rawInventory)) {
    return [];
  }
  const clean: ItemId[] = [];
  for (const entry of rawInventory) {
    if (clean.length >= MAX_INVENTORY_SLOTS) {
      break;
    }
    if (typeof entry === 'string' && getItemDefinition(entry) !== undefined) {
      clean.push(entry as ItemId);
    }
  }
  return clean;
}

function formatNumber(val: number): string {
  if (!Number.isFinite(val)) {
    return '0';
  }
  return Number.isInteger(val) ? String(val) : val.toFixed(1).replace(/\.0$/, '');
}

function isPositiveFinite(val: number | undefined): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function computeBuildPathRemainingPlan(
  itemIds: readonly ItemId[],
  inventory: readonly ItemId[],
): {
  remainingItemCount: number;
  remainingTotalNetCost: number;
  componentDemandByBasicId: Map<ItemId, BasicComponentRouteDemand>;
} {
  const availableFinishedCounts = new Map<ItemId, number>();
  const availableBasicCounts = new Map<ItemId, number>();
  for (const invId of inventory) {
    const def = getItemDefinition(invId);
    if (!def) continue;
    if (def.tier === 2) {
      availableFinishedCounts.set(invId, (availableFinishedCounts.get(invId) ?? 0) + 1);
    } else if (def.tier === 1) {
      availableBasicCounts.set(invId, (availableBasicCounts.get(invId) ?? 0) + 1);
    }
  }

  let remainingItemCount = 0;
  let remainingTotalNetCost = 0;
  const demandAccum = new Map<
    ItemId,
    { totalRequiredCount: number; stillNeededCount: number; targets: BasicComponentRouteTarget[] }
  >();

  for (let i = 0; i < itemIds.length; i += 1) {
    const itemId = itemIds[i]!;
    const itemDef = getItemDefinition(itemId);
    if (!itemDef) continue;

    const ownedFinished = availableFinishedCounts.get(itemId) ?? 0;
    if (ownedFinished > 0) {
      availableFinishedCounts.set(itemId, ownedFinished - 1);
      continue;
    }

    remainingItemCount += 1;
    let itemNetCost = itemDef.cost;
    const perBasicForItem = new Map<ItemId, { totalNeed: number; stillNeed: number }>();

    for (const rawCompId of itemDef.recipe) {
      const compId = rawCompId as ItemId;
      const compDef = getItemDefinition(compId);
      if (!compDef) continue;
      let entry = perBasicForItem.get(compId);
      if (!entry) {
        entry = { totalNeed: 0, stillNeed: 0 };
        perBasicForItem.set(compId, entry);
      }
      entry.totalNeed += 1;
      const availBasic = availableBasicCounts.get(compId) ?? 0;
      if (availBasic > 0) {
        availableBasicCounts.set(compId, availBasic - 1);
        itemNetCost = Math.max(0, itemNetCost - compDef.cost);
      } else {
        entry.stillNeed += 1;
      }
    }

    remainingTotalNetCost += itemNetCost;
    const order = i + 1;
    for (const [compId, counts] of perBasicForItem) {
      let acc = demandAccum.get(compId);
      if (!acc) {
        acc = { totalRequiredCount: 0, stillNeededCount: 0, targets: [] };
        demandAccum.set(compId, acc);
      }
      acc.totalRequiredCount += counts.totalNeed;
      acc.stillNeededCount += counts.stillNeed;
      acc.targets.push({
        order,
        itemId,
        name: itemDef.name,
        totalNeed: counts.totalNeed,
        stillNeed: counts.stillNeed,
      });
    }
  }

  return {
    remainingItemCount,
    remainingTotalNetCost,
    componentDemandByBasicId: demandAccum,
  };
}

interface InventorySlotRouteAssignment {
  readonly routeRole: InventorySlotRouteRole;
  readonly routeOrder: number | null;
  readonly routeTargetItemId: ItemId | null;
  readonly routeTargetName: string | null;
  readonly routeTargetCanCraftNow: boolean;
}

function computeInventoryRouteAssignments(
  activeBuildPath: ShopBuildPathViewModel | null,
  inventory: readonly ItemId[],
  rawCatalogMap: ReadonlyMap<ItemId, ShopCatalogItemViewModel>,
): readonly (InventorySlotRouteAssignment | null)[] {
  const assignments: Array<InventorySlotRouteAssignment | null> = new Array(
    inventory.length,
  ).fill(null);
  if (!activeBuildPath || inventory.length === 0) {
    return assignments;
  }

  const claimedSlots = new Set<number>();

  for (let i = 0; i < activeBuildPath.itemIds.length; i += 1) {
    const targetId = activeBuildPath.itemIds[i]!;
    const targetDef = getItemDefinition(targetId);
    if (!targetDef) {
      continue;
    }
    const order = i + 1;

    // 1. 若背包已持有该成品，按顺位优先认领首个未占用的同名成品槽位
    let completedSlot = -1;
    for (let s = 0; s < inventory.length; s += 1) {
      if (!claimedSlots.has(s) && inventory[s] === targetId) {
        completedSlot = s;
        break;
      }
    }
    if (completedSlot >= 0) {
      claimedSlots.add(completedSlot);
      assignments[completedSlot] = {
        routeRole: 'completed',
        routeOrder: order,
        routeTargetItemId: targetId,
        routeTargetName: targetDef.name,
        routeTargetCanCraftNow: false,
      };
      continue;
    }

    // 2. 未成型步骤：按配方逐格认领背包中的 1 阶散件（绝不重复计数同一槽位）
    const isNextTarget = targetId === activeBuildPath.nextItemId;
    const targetCatalogEntry = rawCatalogMap.get(targetId);
    const canCraftNow = isNextTarget && Boolean(targetCatalogEntry?.canBuy);

    for (const rawCompId of targetDef.recipe) {
      for (let s = 0; s < inventory.length; s += 1) {
        if (!claimedSlots.has(s) && inventory[s] === rawCompId) {
          claimedSlots.add(s);
          assignments[s] = {
            routeRole: isNextTarget ? 'feeds_next' : 'feeds_future',
            routeOrder: order,
            routeTargetItemId: targetId,
            routeTargetName: targetDef.name,
            routeTargetCanCraftNow: canCraftNow,
          };
          break;
        }
      }
    }
  }

  // 3. 其余未被当前路线剩余步骤认领的 1 阶散件标为「路线外」
  for (let s = 0; s < inventory.length; s += 1) {
    if (claimedSlots.has(s)) {
      continue;
    }
    const slotDef = getItemDefinition(inventory[s]!);
    if (slotDef?.tier === 1) {
      assignments[s] = {
        routeRole: 'off_route',
        routeOrder: null,
        routeTargetItemId: null,
        routeTargetName: null,
        routeTargetCanCraftNow: false,
      };
    }
  }

  return assignments;
}

function formatUpgradePrimaryHook(item: ItemDefinition): string {
  const stats = item.stats ?? {};
  const candidates: Array<{ label: string; score: number; order: number }> = [];

  const push = (
    val: number | undefined,
    scale: number,
    order: number,
    fmt: (v: number) => string,
  ): void => {
    if (!isPositiveFinite(val)) {
      return;
    }
    candidates.push({ label: fmt(val), score: val / scale, order });
  };

  if (isPositiveFinite(stats.armor) && isPositiveFinite(stats.magicResist)) {
    candidates.push({
      label: `双抗+${formatNumber(stats.armor)}/${formatNumber(stats.magicResist)}`,
      score: stats.armor / 36 + stats.magicResist / 36,
      order: 0,
    });
  } else {
    push(stats.armor, 28, 3, (v) => `护甲+${formatNumber(v)}`);
    push(stats.magicResist, 26, 4, (v) => `魔抗+${formatNumber(v)}`);
  }

  push(stats.attackSpeedPct, 0.22, 1, (v) => `攻速+${Math.round(v * 100)}%`);
  push(stats.attackDamage, 30, 2, (v) => `攻击+${formatNumber(v)}`);
  push(stats.abilityPower, 45, 5, (v) => `法强+${formatNumber(v)}`);
  push(stats.armorPen, 12, 6, (v) => `物穿+${formatNumber(v)}`);
  push(stats.magicPen, 12, 7, (v) => `法穿+${formatNumber(v)}`);
  push(stats.cdr, 0.14, 8, (v) => `冷却+${Math.round(v * 100)}%`);
  push(stats.tenacity, 0.18, 9, (v) => `韧性+${Math.round(v * 100)}%`);
  push(stats.omnivamp, 0.08, 10, (v) => `吸血+${Math.round(v * 100)}%`);
  push(stats.maxHp, 320, 11, (v) => `生命+${formatNumber(v)}`);
  push(stats.moveSpeed, 50, 12, (v) => `移速+${formatNumber(v)}`);
  push(stats.maxMana, 260, 13, (v) => `法力+${formatNumber(v)}`);

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  const statSummary = candidates[0]?.label ?? '';
  const passiveName = item.passiveName?.trim() ?? '';
  if (statSummary && passiveName) {
    return `${statSummary}·${passiveName}`;
  }
  return statSummary || passiveName;
}

export function formatItemStats(stats: ItemStats): readonly string[] {
  if (!stats || typeof stats !== 'object') {
    return [];
  }
  const labels: string[] = [];
  if (isPositiveFinite(stats.attackDamage)) {
    labels.push(`攻击 +${formatNumber(stats.attackDamage)}`);
  }
  if (isPositiveFinite(stats.abilityPower)) {
    labels.push(`法强 +${formatNumber(stats.abilityPower)}`);
  }
  if (isPositiveFinite(stats.attackSpeedPct)) {
    labels.push(`攻速 +${Math.round(stats.attackSpeedPct * 100)}%`);
  }
  if (isPositiveFinite(stats.maxHp)) {
    labels.push(`生命 +${formatNumber(stats.maxHp)}`);
  }
  if (isPositiveFinite(stats.hpRegen)) {
    labels.push(`生命回复 +${formatNumber(stats.hpRegen)}/秒`);
  }
  if (isPositiveFinite(stats.armor)) {
    labels.push(`护甲 +${formatNumber(stats.armor)}`);
  }
  if (isPositiveFinite(stats.magicResist)) {
    labels.push(`魔抗 +${formatNumber(stats.magicResist)}`);
  }
  if (isPositiveFinite(stats.maxMana)) {
    labels.push(`法力 +${formatNumber(stats.maxMana)}`);
  }
  if (isPositiveFinite(stats.manaRegen)) {
    labels.push(`法力回复 +${formatNumber(stats.manaRegen)}/秒`);
  }
  if (isPositiveFinite(stats.cdr)) {
    labels.push(`冷却缩减 +${Math.round(stats.cdr * 100)}%`);
  }
  if (isPositiveFinite(stats.moveSpeed)) {
    labels.push(`移速 +${formatNumber(stats.moveSpeed)}`);
  }
  if (isPositiveFinite(stats.omnivamp)) {
    labels.push(`全能吸血 +${Math.round(stats.omnivamp * 100)}%`);
  }
  if (isPositiveFinite(stats.armorPen)) {
    labels.push(`护甲穿透 +${formatNumber(stats.armorPen)}`);
  }
  if (isPositiveFinite(stats.magicPen)) {
    labels.push(`法术穿透 +${formatNumber(stats.magicPen)}`);
  }
  if (isPositiveFinite(stats.tenacity)) {
    labels.push(`韧性 +${Math.round(stats.tenacity * 100)}%`);
  }
  return labels;
}

/**
 * 基于真实满级 `computeHeroStats` 差值提取一条推荐出装路线的核心属性加成（自动计入唯一被动如星图增幅与 40% 冷却上限）。
 */
export function formatBuildPathStatHighlights(
  heroDef: HeroDefinition,
  itemIds: readonly string[],
  maxChips = 4,
): readonly string[] {
  const limit = Math.max(1, Math.floor(maxChips));
  const bare = computeHeroStats(heroDef, MAX_HERO_LEVEL, []);
  const full = computeHeroStats(heroDef, MAX_HERO_LEVEL, itemIds);

  const candidates: Array<{
    readonly label: string;
    readonly score: number;
    readonly order: number;
  }> = [];

  const pushStat = (
    delta: number,
    unitScale: number,
    order: number,
    formatFn: (v: number) => string,
  ): void => {
    if (!Number.isFinite(delta) || delta <= 0.5) {
      return;
    }
    candidates.push({
      label: formatFn(delta),
      score: delta / unitScale,
      order,
    });
  };

  pushStat(full.attackDamage - bare.attackDamage, 30, 0, (v) => `攻击 +${Math.round(v)}`);
  pushStat(full.abilityPower - bare.abilityPower, 45, 1, (v) => `法强 +${Math.round(v)}`);
  pushStat(full.maxHp - bare.maxHp, 320, 2, (v) => `生命 +${Math.round(v)}`);
  pushStat(full.armor - bare.armor, 28, 3, (v) => `护甲 +${Math.round(v)}`);
  pushStat(full.magicResist - bare.magicResist, 26, 4, (v) => `魔抗 +${Math.round(v)}`);
  const asPct =
    bare.attackSpeed > 0
      ? Math.round((full.attackSpeed / bare.attackSpeed - 1) * 100)
      : 0;
  pushStat(asPct, 22, 5, (v) => `攻速 +${Math.round(v)}%`);
  pushStat((full.cdr - bare.cdr) * 100, 14, 6, (v) => `冷却 +${Math.round(v)}%`);
  pushStat((full.omnivamp - bare.omnivamp) * 100, 8, 7, (v) => `吸血 +${Math.round(v)}%`);
  pushStat(full.armorPen - bare.armorPen, 10, 8, (v) => `物穿 +${Math.round(v)}`);
  pushStat(full.magicPen - bare.magicPen, 12, 9, (v) => `法穿 +${Math.round(v)}`);
  pushStat((full.tenacity - bare.tenacity) * 100, 18, 10, (v) => `韧性 +${Math.round(v)}%`);
  pushStat(full.moveSpeed - bare.moveSpeed, 55, 11, (v) => `移速 +${Math.round(v)}`);

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates.slice(0, limit).map((c) => c.label);
}

interface InterestRuleOptions {
  readonly hasBountyWarrant?: boolean;
  readonly waveInterestMult?: number;
}

function buildInterestViewModel(
  gold: number,
  options: InterestRuleOptions = {},
): ShopInterestViewModel {
  const safeGold = sanitizeGold(gold);
  const hasBountyWarrant = Boolean(options.hasBountyWarrant);
  const interestPerStep = hasBountyWarrant
    ? BOUNTY_WARRANT_INTEREST_PER_STEP
    : INTEREST_PER_STEP;
  const rawMaxInterest = hasBountyWarrant
    ? BOUNTY_WARRANT_MAX_INTEREST
    : MAX_INTEREST;
  const safeMult =
    typeof options.waveInterestMult === 'number' &&
    Number.isFinite(options.waveInterestMult) &&
    options.waveInterestMult > 0
      ? options.waveInterestMult
      : 1;
  const rawInterest = hasBountyWarrant
    ? Math.min(
        rawMaxInterest,
        Math.floor(safeGold / INTEREST_STEP_GOLD) * interestPerStep,
      )
    : calculatePrepInterest(safeGold);
  const nextWaveInterest =
    safeMult === 1 ? rawInterest : Math.round(rawInterest * safeMult);
  const maxInterest =
    safeMult === 1 ? rawMaxInterest : Math.round(rawMaxInterest * safeMult);
  const totalPips = Math.max(1, Math.ceil(rawMaxInterest / interestPerStep));
  const isCapped = rawInterest >= rawMaxInterest;
  const filledPips = isCapped
    ? totalPips
    : Math.min(totalPips, Math.floor(safeGold / INTEREST_STEP_GOLD));
  const nextThresholdGold = isCapped
    ? null
    : (Math.floor(safeGold / INTEREST_STEP_GOLD) + 1) * INTEREST_STEP_GOLD;
  const goldToNextStep =
    isCapped || nextThresholdGold === null
      ? 0
      : Math.max(0, nextThresholdGold - safeGold);
  const nextRawInterest = isCapped
    ? rawMaxInterest
    : Math.min(rawMaxInterest, rawInterest + interestPerStep);
  const nextTierInterest =
    safeMult === 1 ? nextRawInterest : Math.round(nextRawInterest * safeMult);
  const progressToNextStepPct = isCapped
    ? 100
    : Math.round(((safeGold % INTEREST_STEP_GOLD) / INTEREST_STEP_GOLD) * 100);
  const hintText = isCapped
    ? `已达上限（满 +${maxInterest}g）`
    : `距 +${nextTierInterest}g（${nextThresholdGold}g）差 ${goldToNextStep}g`;

  return {
    currentGold: safeGold,
    nextWaveInterest,
    maxInterest,
    stepGold: INTEREST_STEP_GOLD,
    interestPerStep,
    ...(safeMult !== 1 ? { interestMult: safeMult } : {}),
    isCapped,
    nextThresholdGold,
    goldToNextStep,
    nextTierInterest,
    filledPips,
    totalPips,
    progressToNextStepPct,
    hintText,
  };
}

function matchesShopFilter(
  item: ItemDefinition,
  filter: ShopFilter,
  recommendedSet: ReadonlySet<string>,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'recommended':
      return recommendedSet.has(item.id);
    case 'basic':
      return item.tier === 1;
    case 'attack':
      return item.category === 'attack';
    case 'magic':
      return item.category === 'magic';
    case 'defense':
      return item.category === 'defense';
    case 'utility':
      return item.category === 'utility' || item.category === 'mobility';
  }
}

function getConflictingBootMoveSpeedNames(
  inventory: readonly string[],
  item: ItemDefinition,
  consumedSlotSet: ReadonlySet<number>,
): readonly string[] {
  if (!isBootMoveSpeedItem(item)) {
    return [];
  }
  const names: string[] = [];
  const seenIds = new Set<string>();
  for (let slotIndex = 0; slotIndex < inventory.length; slotIndex += 1) {
    if (consumedSlotSet.has(slotIndex)) {
      continue;
    }
    const slotId = inventory[slotIndex];
    const slotDef = slotId !== undefined ? getItemDefinition(slotId) : undefined;
    if (slotDef && isBootMoveSpeedItem(slotDef) && !seenIds.has(slotDef.id)) {
      seenIds.add(slotDef.id);
      names.push(slotDef.name);
    }
  }
  return names;
}

export function canQuickBuyCatalogEntry(
  vm: Pick<ShopPanelViewModel, 'shopAccessible' | 'allItems'>,
  itemId: string,
): boolean {
  if (!vm.shopAccessible) {
    return false;
  }
  const entry = vm.allItems.find((item) => item.itemId === itemId);
  if (!entry || !entry.canBuy) {
    return false;
  }
  if (entry.isFinished && entry.ownedCount >= 1) {
    return false;
  }
  if (entry.hasMobilityConflict) {
    return false;
  }
  return true;
}

function buildRecipeTreeViewModel(
  economy: EconomyState,
  target: ItemDefinition,
  shopAccessible: boolean,
): RecipeTreeViewModel | null {
  if (target.tier !== 2) {
    return null;
  }
  const tree = getCraftingTreeView(economy, target.id, { shopAccessible });
  if (!tree) {
    return null;
  }

  const components: RecipeNodeViewModel[] = tree.components.map((comp, idx) => {
    const slotPosition: 0 | 1 = idx === 0 ? 0 : 1;
    if (comp.owned) {
      return {
        slotPosition,
        item: comp.item,
        itemId: comp.item.id as ItemId,
        owned: true,
        matchedSlotIndex: comp.matchedSlotIndex,
        cost: comp.cost,
        canAfford: true,
        canQuickBuy: false,
        hasMobilityConflict: false,
        mobilityConflictNames: [],
        goldShortfall: 0,
      };
    }

    const compQuote = quoteItemPurchase(economy, comp.item.id, { shopAccessible });
    const mobilityConflictNames = getConflictingBootMoveSpeedNames(
      economy.inventory,
      comp.item,
      new Set(),
    );
    return {
      slotPosition,
      item: comp.item,
      itemId: comp.item.id as ItemId,
      owned: false,
      matchedSlotIndex: null,
      cost: comp.cost,
      canAfford: economy.gold >= compQuote.netCost,
      canQuickBuy: compQuote.canBuy,
      hasMobilityConflict: mobilityConflictNames.length > 0,
      mobilityConflictNames,
      ...(compQuote.reason !== undefined
        ? { quickBuyReason: compQuote.reason }
        : {}),
      goldShortfall: Math.max(0, compQuote.netCost - economy.gold),
    };
  });

  const consumedComponents: ItemId[] = [];
  const missingComponents: ItemId[] = [];
  for (const node of components) {
    if (node.owned) {
      consumedComponents.push(node.itemId);
    } else {
      missingComponents.push(node.itemId);
    }
  }

  const savedGold = Math.max(0, target.cost - tree.netCost);
  const canAfford = economy.gold >= tree.netCost;
  const goldShortfall = Math.max(0, tree.netCost - economy.gold);

  return {
    target,
    targetId: target.id as ItemId,
    components,
    ownedComponentCount: tree.ownedCount,
    totalComponentCount: tree.totalComponents,
    consumedComponents,
    missingComponents,
    combineCost: tree.combineCost,
    fullCost: target.cost,
    netCost: tree.netCost,
    savedGold,
    canAfford,
    canBuy: tree.canBuyNow,
    ...(tree.reason !== undefined ? { cannotBuyReason: tree.reason } : {}),
    goldShortfall,
    resultingSlotCount: tree.resultingSlotCount,
  };
}

function buildBasicUpgradesViewModel(
  economy: EconomyState,
  basicItem: ItemDefinition,
  recommendedSet: ReadonlySet<string>,
  recommendedOrderMap: ReadonlyMap<string, number>,
  activeNextRecommendedId: ItemId | null,
  altBuildPathByItemId: ReadonlyMap<string, AlternateBuildPathRef>,
  ownedCountMap: ReadonlyMap<string, number>,
  shopAccessible: boolean,
): readonly BasicUpgradeOptionViewModel[] {
  if (basicItem.tier !== 1) {
    return [];
  }

  const upgrades = getUpgradesFromItem(basicItem.id);
  const options: BasicUpgradeOptionViewModel[] = [];

  for (const finished of upgrades) {
    const tree = getCraftingTreeView(economy, finished.id, { shopAccessible });
    if (!tree || tree.components.length < 2) {
      continue;
    }

    const selfIdx = tree.components.findIndex(
      (comp) => comp.item.id === basicItem.id,
    );
    const resolvedSelfIdx = selfIdx >= 0 ? selfIdx : 0;
    const partnerIdx = resolvedSelfIdx === 0 ? 1 : 0;
    const selfComp = tree.components[resolvedSelfIdx]!;
    const partnerComp = tree.components[partnerIdx]!;
    const upgradeConsumedSlots = new Set<number>();
    for (const comp of tree.components) {
      if (comp.owned && comp.matchedSlotIndex !== null) {
        upgradeConsumedSlots.add(comp.matchedSlotIndex);
      }
    }
    const hasMobilityConflict =
      getConflictingBootMoveSpeedNames(
        economy.inventory as readonly ItemId[],
        finished,
        upgradeConsumedSlots,
      ).length > 0;

    const ownedCount = ownedCountMap.get(finished.id) ?? 0;
    const goldShortfall = Math.max(0, tree.netCost - economy.gold);
    const canQuickCraft =
      tree.canBuyNow && ownedCount === 0 && !hasMobilityConflict;
    const partnerQuote = partnerComp.owned
      ? null
      : quoteItemPurchase(economy, partnerComp.item.id, { shopAccessible });
    const partnerMobilityConflict =
      !partnerComp.owned &&
      getConflictingBootMoveSpeedNames(
        economy.inventory,
        partnerComp.item,
        new Set(),
      ).length > 0;
    const partnerCanQuickBuy =
      !partnerComp.owned &&
      Boolean(partnerQuote?.canBuy) &&
      !partnerMobilityConflict;
    const primaryHook = formatUpgradePrimaryHook(finished);

    const isRec = recommendedSet.has(finished.id);
    options.push({
      item: finished,
      itemId: finished.id as ItemId,
      isRecommended: isRec,
      recommendedOrder: recommendedOrderMap.get(finished.id) ?? null,
      isNextRecommended: activeNextRecommendedId === finished.id,
      altBuildPath: isRec ? null : (altBuildPathByItemId.get(finished.id) ?? null),
      ownedCount,
      selfOwned: selfComp.owned,
      partnerItem: partnerComp.item,
      partnerId: partnerComp.item.id as ItemId,
      partnerOwned: partnerComp.owned,
      partnerCanQuickBuy,
      primaryHook,
      combineCost: tree.combineCost,
      fullCost: finished.cost,
      netCost: tree.netCost,
      savedGold: Math.max(0, finished.cost - tree.netCost),
      canAfford: economy.gold >= tree.netCost,
      canBuy: tree.canBuyNow,
      canQuickCraft,
      hasMobilityConflict,
      ...(tree.reason !== undefined ? { cannotBuyReason: tree.reason } : {}),
      goldShortfall,
      resultingSlotCount: tree.resultingSlotCount,
    });
  }

  options.sort((a, b) => {
    if (a.isNextRecommended !== b.isNextRecommended) {
      return a.isNextRecommended ? -1 : 1;
    }
    if (a.isRecommended !== b.isRecommended) {
      return a.isRecommended ? -1 : 1;
    }
    if (a.recommendedOrder !== null && b.recommendedOrder !== null) {
      return a.recommendedOrder - b.recommendedOrder;
    }
    const aHasAlt = a.altBuildPath !== null;
    const bHasAlt = b.altBuildPath !== null;
    if (aHasAlt !== bHasAlt) {
      return aHasAlt ? -1 : 1;
    }
    if (a.altBuildPath !== null && b.altBuildPath !== null) {
      return a.altBuildPath.order - b.altBuildPath.order;
    }
    return 0;
  });
  return options;
}

export function buildShopPanelViewModel(
  input: ShopPanelInput,
): ShopPanelViewModel {
  const heroDef = resolveHeroDefinition(input.heroId);
  const safeGold = sanitizeGold(input.gold);
  const cleanInventory = sanitizeInventory(input.inventory);
  const filter = sanitizeFilter(input.filter);
  const shopAccessible = input.shopAccessible ?? true;

  const economy: EconomyState = {
    gold: safeGold,
    totalEarned: safeGold,
    totalSpent: 0,
    lastInterest: 0,
    inventory: [...cleanInventory],
  };

  const ownedCountMap = new Map<string, number>();
  for (const invId of cleanInventory) {
    ownedCountMap.set(invId, (ownedCountMap.get(invId) ?? 0) + 1);
  }

  const activeDoctrineList = Array.isArray(input.activeDoctrines)
    ? input.activeDoctrines
    : [];
  const activeCanonicalDoctrineSet = new Set<BattlefieldDoctrineId>();
  for (const rawDoc of activeDoctrineList) {
    if (
      typeof rawDoc === 'string' &&
      Object.prototype.hasOwnProperty.call(DOCTRINE_CONFIGS, rawDoc)
    ) {
      activeCanonicalDoctrineSet.add(rawDoc as BattlefieldDoctrineId);
    }
  }
  const hasBountyWarrant = activeCanonicalDoctrineSet.has('bounty_warrant');
  const completedItemRebateGold = activeCanonicalDoctrineSet.has('quartermaster_rebate')
    ? QUARTERMASTER_REBATE_GOLD
    : 0;
  const interest = buildInterestViewModel(safeGold, {
    hasBountyWarrant,
    waveInterestMult: input.waveInterestMult,
  });

  const requestedBuildPathId =
    typeof input.buildPathId === 'string' && input.buildPathId.trim().length > 0
      ? input.buildPathId.trim()
      : null;
  const buildPathExplicit = requestedBuildPathId !== null;

  let buildPaths: readonly ShopBuildPathViewModel[] = [];
  let activeBuildPath: ShopBuildPathViewModel | null = null;
  if (heroDef) {
    const rawPaths = getHeroBuildPaths(heroDef);
    const matchedRaw =
      requestedBuildPathId !== null
        ? rawPaths.find((path) => path.id === requestedBuildPathId)
        : undefined;
    const activeRaw = matchedRaw ?? rawPaths[0]!;
    const activeValidIds = activeRaw.items.filter(
      (id): id is ItemId => getItemDefinition(id) !== undefined,
    );
    const activeValidSet = new Set<string>(activeValidIds);
    buildPaths = rawPaths.map((rawPath) => {
      const validItemIds = rawPath.items.filter(
        (id): id is ItemId => getItemDefinition(id) !== undefined,
      );
      const isActivePath = rawPath.id === activeRaw.id;
      let ownedCount = 0;
      let nextItemId: ItemId | null = null;
      let nextItemName: string | null = null;
      for (const itemId of validItemIds) {
        if ((ownedCountMap.get(itemId) ?? 0) > 0) {
          ownedCount += 1;
        } else if (nextItemId === null) {
          nextItemId = itemId;
          nextItemName = getItemDefinition(itemId)?.name ?? null;
        }
      }
      const matchedDoctrineIds: BattlefieldDoctrineId[] = [];
      const matchedDoctrineLabels: string[] = [];
      for (const docId of rawPath.synergyDoctrines ?? []) {
        if (
          activeCanonicalDoctrineSet.has(docId) &&
          !matchedDoctrineIds.includes(docId)
        ) {
          matchedDoctrineIds.push(docId);
          matchedDoctrineLabels.push(DOCTRINE_CONFIGS[docId].badgeLabel);
        }
      }
      const pathIdSet = new Set<string>(validItemIds);
      const swapInNames: string[] = [];
      const swapOutNames: string[] = [];
      let sharedItemCount = 0;
      if (isActivePath) {
        sharedItemCount = validItemIds.length;
      } else {
        for (const itemId of validItemIds) {
          if (activeValidSet.has(itemId)) {
            sharedItemCount += 1;
          } else {
            swapInNames.push(getItemDefinition(itemId)?.name ?? itemId);
          }
        }
        for (const activeItemId of activeValidIds) {
          if (!pathIdSet.has(activeItemId)) {
            swapOutNames.push(getItemDefinition(activeItemId)?.name ?? activeItemId);
          }
        }
      }
      const pathRemainingPlan = computeBuildPathRemainingPlan(validItemIds, cleanInventory);
      return {
        id: rawPath.id,
        name: rawPath.name,
        playstyleTag: rawPath.playstyleTag,
        accentColor: sanitizeHexColor(
          rawPath.accentColor ?? heroDef.signatureColor,
          heroDef.signatureColor,
        ),
        summary: rawPath.summary,
        itemIds: validItemIds,
        steps: [],
        isActive: isActivePath,
        ownedCount,
        totalCount: validItemIds.length,
        matchedDoctrineIds,
        matchedDoctrineLabels,
        isDoctrineSynergy: matchedDoctrineIds.length > 0,
        statHighlights: formatBuildPathStatHighlights(heroDef, validItemIds, 4),
        nextItemId,
        nextItemName,
        nextItemNetCost: null,
        nextItemGoldShortfall: 0,
        nextItemCanAfford: false,
        nextItemCanBuy: false,
        nextItemBlockedByFullBag: false,
        remainingItemCount: pathRemainingPlan.remainingItemCount,
        remainingTotalNetCost: pathRemainingPlan.remainingTotalNetCost,
        swapInNames,
        swapOutNames,
        sharedItemCount,
      };
    });
    activeBuildPath =
      buildPaths.find((path) => path.isActive) ?? buildPaths[0] ?? null;
  }

  const recommendedItemIds: ItemId[] = activeBuildPath
    ? [...activeBuildPath.itemIds]
    : [];
  const recommendedSet = new Set<string>(recommendedItemIds);
  const recommendedOrderMap = new Map<string, number>();
  for (let i = 0; i < recommendedItemIds.length; i += 1) {
    recommendedOrderMap.set(recommendedItemIds[i]!, i + 1);
  }
  const activeNextRecommendedId = activeBuildPath?.nextItemId ?? null;
  const activeRoutePlan = computeBuildPathRemainingPlan(recommendedItemIds, cleanInventory);
  const altBuildPathByItemId = new Map<string, AlternateBuildPathRef>();
  for (const path of buildPaths) {
    if (path.isActive) {
      continue;
    }
    for (let i = 0; i < path.itemIds.length; i += 1) {
      const id = path.itemIds[i]!;
      if (!recommendedSet.has(id) && !altBuildPathByItemId.has(id)) {
        altBuildPathByItemId.set(id, {
          id: path.id,
          name: path.name,
          playstyleTag: path.playstyleTag,
          accentColor: path.accentColor,
          order: i + 1,
        });
      }
    }
  }

  // 先构建无选中标记的目录项以便决定默认选中件
  const rawCatalogMap = new Map<ItemId, ShopCatalogItemViewModel>();
  const allItemsDraft: ShopCatalogItemViewModel[] = ITEM_LIST.map((item) => {
    const itemId = item.id as ItemId;
    const consumedComponents: ItemId[] = [];
    const missingComponents: ItemId[] = [];
    const componentSummary: CatalogComponentSummary[] = [];

    let netCost: number;
    let canBuy: boolean;
    let cannotBuyReason: PurchaseFailureReason | undefined;
    let resultingSlotCount: number;
    let ownedComponentCount = 0;
    let totalComponentCount = 0;
    const entryConsumedSlots = new Set<number>();

    if (item.tier === 2) {
      const tree = getCraftingTreeView(economy, itemId, { shopAccessible });
      if (tree) {
        netCost = tree.netCost;
        canBuy = tree.canBuyNow;
        cannotBuyReason = tree.reason;
        resultingSlotCount = tree.resultingSlotCount;
        ownedComponentCount = tree.ownedCount;
        totalComponentCount = tree.totalComponents;
        for (const comp of tree.components) {
          componentSummary.push({
            itemId: comp.item.id as ItemId,
            name: comp.item.name,
            owned: comp.owned,
          });
          if (comp.owned) {
            consumedComponents.push(comp.item.id as ItemId);
            if (comp.matchedSlotIndex !== null) {
              entryConsumedSlots.add(comp.matchedSlotIndex);
            }
          } else {
            missingComponents.push(comp.item.id as ItemId);
          }
        }
      } else {
        const quote = quoteItemPurchase(economy, itemId, { shopAccessible });
        netCost = quote.netCost;
        canBuy = quote.canBuy;
        cannotBuyReason = quote.reason;
        resultingSlotCount = quote.resultingSlotCount;
        for (const slotIdx of quote.consumedSlots) {
          entryConsumedSlots.add(slotIdx);
        }
      }
    } else {
      const quote = quoteItemPurchase(economy, itemId, { shopAccessible });
      netCost = quote.netCost;
      canBuy = quote.canBuy;
      cannotBuyReason = quote.reason;
      resultingSlotCount = quote.resultingSlotCount;
    }

    const savedGold = Math.max(0, item.cost - netCost);
    const hasMobilityConflict =
      getConflictingBootMoveSpeedNames(cleanInventory, item, entryConsumedSlots).length > 0;
    const isRec = recommendedSet.has(itemId);
    const routeComponentDemand =
      item.tier === 1 ? activeRoutePlan.componentDemandByBasicId.get(itemId) : undefined;
    const entry: ShopCatalogItemViewModel = {
      item,
      itemId,
      isBasic: item.tier === 1,
      isFinished: item.tier === 2,
      isRecommended: isRec,
      recommendedOrder: recommendedOrderMap.get(itemId) ?? null,
      isNextRecommended: activeNextRecommendedId === itemId,
      isNextComponent: false,
      ...(routeComponentDemand !== undefined ? { routeComponentDemand } : {}),
      altBuildPath:
        item.tier === 2 && !isRec
          ? (altBuildPathByItemId.get(itemId) ?? null)
          : null,
      isSelected: false,
      isUpgradeTargetForSelected: false,
      isComponentOfSelected: false,
      ownedCount: ownedCountMap.get(itemId) ?? 0,
      fullCost: item.cost,
      netCost,
      savedGold,
      consumedComponents,
      missingComponents,
      ...(componentSummary.length > 0 ? { componentSummary } : {}),
      ownedComponentCount,
      totalComponentCount,
      canAfford: safeGold >= netCost,
      canBuy,
      hasMobilityConflict,
      ...(cannotBuyReason !== undefined ? { cannotBuyReason } : {}),
      goldShortfall: Math.max(0, netCost - safeGold),
      resultingSlotCount,
    };
    rawCatalogMap.set(itemId, entry);
    return entry;
  });

  // 过滤目录（推荐栏严格保持英雄推荐顺序）
  const filteredDraft: ShopCatalogItemViewModel[] =
    filter === 'recommended'
      ? recommendedItemIds
          .map((id) => rawCatalogMap.get(id))
          .filter((entry): entry is ShopCatalogItemViewModel => entry !== undefined)
      : allItemsDraft.filter((entry) =>
          matchesShopFilter(entry.item, filter, recommendedSet),
        );

  // 确定当前选中装备（有效入参优先 -> 当前列表中按英雄推荐顺序的首件推荐成品 -> 当前列表首个成品 -> 当前列表首件 -> 兜底首件成品）
  let selectedItemId: ItemId;
  if (
    typeof input.selectedItemId === 'string' &&
    getItemDefinition(input.selectedItemId) !== undefined
  ) {
    selectedItemId = input.selectedItemId as ItemId;
  } else {
    const filteredIds = new Set<ItemId>(filteredDraft.map((entry) => entry.itemId));
    let preferredRecommended: ShopCatalogItemViewModel | undefined;
    for (const recId of recommendedItemIds) {
      if (filteredIds.has(recId)) {
        const candidate = rawCatalogMap.get(recId);
        if (candidate?.isFinished) {
          preferredRecommended = candidate;
          break;
        }
      }
    }
    const preferred =
      preferredRecommended ??
      filteredDraft.find((entry) => entry.isFinished) ??
      filteredDraft[0];
    selectedItemId =
      preferred?.itemId ?? (FINISHED_ITEMS[0]!.id as ItemId);
  }

  // 复用 rawCatalogMap 精准回填每条路线下件净价/差额与 4 步交互轨道（含散件折抵、满格/战斗期守卫与当前选中态）
  if (buildPaths.length > 0) {
    buildPaths = buildPaths.map((path) => {
      const steps: ShopBuildStepViewModel[] = [];
      for (let i = 0; i < path.itemIds.length; i += 1) {
        const stepItemId = path.itemIds[i]!;
        const stepEntry = rawCatalogMap.get(stepItemId);
        if (!stepEntry) {
          continue;
        }
        const isOwned = (ownedCountMap.get(stepItemId) ?? 0) > 0;
        let status: ShopBuildStepStatus;
        if (isOwned) {
          status = 'owned';
        } else if (stepItemId === path.nextItemId) {
          if (stepEntry.canBuy) {
            status = 'next_ready';
          } else if (stepEntry.resultingSlotCount > MAX_INVENTORY_SLOTS) {
            status = 'next_blocked';
          } else if (stepEntry.goldShortfall > 0) {
            status = 'next_short';
          } else {
            status = 'next_blocked';
          }
        } else {
          status = 'upcoming';
        }
        steps.push({
          order: i + 1,
          itemId: stepItemId,
          item: stepEntry.item,
          status,
          ownedComponentCount: stepEntry.ownedComponentCount,
          totalComponentCount: stepEntry.totalComponentCount,
          netCost: stepEntry.netCost,
          goldShortfall: stepEntry.goldShortfall,
          canBuy: stepEntry.canBuy,
          isSelected: stepItemId === selectedItemId,
        });
      }

      const nextEntry =
        path.nextItemId !== null ? rawCatalogMap.get(path.nextItemId) : undefined;
      if (!nextEntry) {
        return {
          ...path,
          steps,
        };
      }
      return {
        ...path,
        steps,
        nextItemNetCost: nextEntry.netCost,
        nextItemGoldShortfall: nextEntry.goldShortfall,
        nextItemCanAfford: nextEntry.canAfford,
        nextItemCanBuy: nextEntry.canBuy,
        nextItemBlockedByFullBag: nextEntry.resultingSlotCount > MAX_INVENTORY_SLOTS,
      };
    });
    activeBuildPath =
      buildPaths.find((path) => path.isActive) ?? buildPaths[0] ?? null;
  }

  const selectedDraft =
    rawCatalogMap.get(selectedItemId) ?? allItemsDraft[0]!;
  const upgradeTargetIdSet = new Set<ItemId>(
    selectedDraft.isBasic
      ? getUpgradesFromItem(selectedDraft.itemId).map((u) => u.id as ItemId)
      : [],
  );
  const selectedComponentIdSet = new Set<ItemId>(
    selectedDraft.isFinished
      ? (selectedDraft.item.recipe as readonly ItemId[])
      : [],
  );

  const nextEntryForComponents =
    activeNextRecommendedId !== null
      ? rawCatalogMap.get(activeNextRecommendedId)
      : undefined;
  const nextMissingComponentSet = new Set<ItemId>(
    nextEntryForComponents?.missingComponents ?? [],
  );

  const decorateCatalogEntry = (
    entry: ShopCatalogItemViewModel,
  ): ShopCatalogItemViewModel => {
    const isSelected = entry.itemId === selectedItemId;
    const isUpgradeTargetForSelected =
      entry.isFinished && upgradeTargetIdSet.has(entry.itemId);
    const isComponentOfSelected =
      entry.isBasic && selectedComponentIdSet.has(entry.itemId);
    const isNextComponent =
      entry.isBasic && nextMissingComponentSet.has(entry.itemId);
    if (
      !isSelected &&
      !isUpgradeTargetForSelected &&
      !isComponentOfSelected &&
      !isNextComponent
    ) {
      return entry;
    }
    return {
      ...entry,
      isSelected,
      isUpgradeTargetForSelected,
      isComponentOfSelected,
      isNextComponent,
    };
  };

  const allItems: ShopCatalogItemViewModel[] = allItemsDraft.map(
    decorateCatalogEntry,
  );
  const filteredItems: ShopCatalogItemViewModel[] = filteredDraft.map(
    decorateCatalogEntry,
  );

  const selectedEntry =
    allItems.find((entry) => entry.itemId === selectedItemId) ?? allItems[0]!;
  const selectedDef = selectedEntry.item;

  const recipeTree = buildRecipeTreeViewModel(
    economy,
    selectedDef,
    shopAccessible,
  );
  const buildsInto = buildBasicUpgradesViewModel(
    economy,
    selectedDef,
    recommendedSet,
    recommendedOrderMap,
    activeNextRecommendedId,
    altBuildPathByItemId,
    ownedCountMap,
    shopAccessible,
  );

  const selectedDetail: SelectedItemDetailViewModel = {
    item: selectedDef,
    itemId: selectedEntry.itemId,
    isBasic: selectedEntry.isBasic,
    isFinished: selectedEntry.isFinished,
    isRecommended: selectedEntry.isRecommended,
    altBuildPath: selectedEntry.altBuildPath,
    ownedCount: selectedEntry.ownedCount,
    fullCost: selectedEntry.fullCost,
    netCost: selectedEntry.netCost,
    savedGold: selectedEntry.savedGold,
    canAfford: selectedEntry.canAfford,
    canBuy: selectedEntry.canBuy,
    ...(selectedEntry.cannotBuyReason !== undefined
      ? { cannotBuyReason: selectedEntry.cannotBuyReason }
      : {}),
    goldShortfall: selectedEntry.goldShortfall,
    resultingSlotCount: selectedEntry.resultingSlotCount,
    statLabels: formatItemStats(selectedDef.stats),
    recipeTree,
    buildsInto,
    ...(selectedEntry.routeComponentDemand !== undefined
      ? { routeComponentDemand: selectedEntry.routeComponentDemand }
      : {}),
  };

  const consumedSlotSet = new Set<number>();
  if (recipeTree) {
    for (const node of recipeTree.components) {
      if (node.matchedSlotIndex !== null) {
        consumedSlotSet.add(node.matchedSlotIndex);
      }
    }
  }

  const inventoryRouteAssignments = computeInventoryRouteAssignments(
    activeBuildPath,
    cleanInventory,
    rawCatalogMap,
  );

  const inventorySlots: InventorySlotViewModel[] = [];
  for (let slotIndex = 0; slotIndex < MAX_INVENTORY_SLOTS; slotIndex += 1) {
    const invId = cleanInventory[slotIndex];
    const item = invId !== undefined ? getItemDefinition(invId) ?? null : null;
    const routeInfo = inventoryRouteAssignments[slotIndex] ?? null;
    inventorySlots.push({
      slotIndex,
      item,
      itemId: item ? (item.id as ItemId) : null,
      sellValue: item ? getItemSellValue(item) : 0,
      sellRefundPercent: SELL_REFUND_PERCENT,
      isSelected: item !== null && item.id === selectedItemId,
      isConsumedBySelected: consumedSlotSet.has(slotIndex),
      ...(routeInfo !== null
        ? {
            routeRole: routeInfo.routeRole,
            routeOrder: routeInfo.routeOrder,
            routeTargetItemId: routeInfo.routeTargetItemId,
            routeTargetName: routeInfo.routeTargetName,
            routeTargetCanCraftNow: routeInfo.routeTargetCanCraftNow,
          }
        : {}),
    });
  }

  return {
    heroId: heroDef ? heroDef.id : null,
    heroName: heroDef ? heroDef.name : null,
    heroTitle: heroDef ? heroDef.title : null,
    heroColor: heroDef ? sanitizeHexColor(heroDef.signatureColor) : null,
    gold: safeGold,
    shopAccessible,
    filter,
    inventory: cleanInventory,
    usedSlots: cleanInventory.length,
    maxSlots: MAX_INVENTORY_SLOTS,
    interest,
    ...(activeDoctrineList.length > 0
      ? { activeDoctrines: Object.freeze([...activeDoctrineList]) }
      : {}),
    completedItemRebateGold,
    buildPaths,
    activeBuildPathId: activeBuildPath ? activeBuildPath.id : null,
    activeBuildPath,
    buildPathExplicit,
    recommendedItemIds,
    allItems,
    filteredItems,
    selectedItemId,
    selectedDetail,
    recipeTree,
    buildsInto,
    inventorySlots,
  };
}

function renderItemGlyphBody(shape: string, c: string): string {
  switch (shape) {
    case 'short_blade':
      return `
        <path d="M12,28 L27,10 L30,13 L16,30 Z" fill="${c}" fill-opacity="0.34" stroke="${c}" stroke-width="1.9"/>
        <line x1="15" y1="26" x2="27" y2="12" stroke="#fff3d1" stroke-width="1.2" stroke-linecap="round"/>
        <line x1="10" y1="24" x2="17" y2="31" stroke="#d8a24a" stroke-width="2.4" stroke-linecap="round"/>
        <line x1="9" y1="31" x2="13" y2="27" stroke="#c89a45" stroke-width="2.4" stroke-linecap="round"/>`;
    case 'bowstring':
      return `
        <path d="M14,9 C28,13 28,27 14,31" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
        <line x1="14" y1="9" x2="14" y2="31" stroke="#fff3d1" stroke-width="1.4" stroke-dasharray="2 2"/>
        <path d="M19,20 L31,20" stroke="${c}" stroke-width="1.8" stroke-linecap="round"/>
        <polygon points="32,20 26,17 27.5,20 26,23" fill="#fff3d1"/>`;
    case 'star_crystal':
      return `
        <polygon points="20,7 24,16 33,20 24,24 20,33 16,24 7,20 16,16" fill="${c}" fill-opacity="0.32" stroke="${c}" stroke-width="1.8"/>
        <polygon points="20,12 22.5,18 28,20 22.5,22 20,28 17.5,22 12,20 17.5,18" fill="#fff3d1" fill-opacity="0.72"/>`;
    case 'brass_bell':
      return `
        <path d="M14,24 C14,16 16,12 20,12 C24,12 26,16 26,24 L29,27 L11,27 Z" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <circle cx="20" cy="10" r="2" fill="none" stroke="#d8a24a" stroke-width="1.6"/>
        <circle cx="20" cy="29.5" r="2.1" fill="#fff3d1"/>
        <path d="M8,19 Q10,21 8,23 M32,19 Q30,21 32,23" fill="none" stroke="#fff3d1" stroke-width="1.2" stroke-linecap="round"/>`;
    case 'oak_shield':
      return `
        <circle cx="20" cy="20" r="11" fill="${c}" fill-opacity="0.25" stroke="${c}" stroke-width="2.1"/>
        <circle cx="20" cy="20" r="6.5" fill="none" stroke="#d8a24a" stroke-width="1.3" stroke-dasharray="3 2"/>
        <circle cx="20" cy="20" r="2.8" fill="#fff3d1"/>`;
    case 'plate_shard':
      return `
        <polygon points="12,11 28,11 31,20 24,30 16,30 9,20" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="2"/>
        <line x1="11" y1="18" x2="29" y2="18" stroke="#fff3d1" stroke-width="1.3" stroke-opacity="0.8"/>
        <line x1="13" y1="24" x2="27" y2="24" stroke="#d8a24a" stroke-width="1.3"/>
        <circle cx="20" cy="14.5" r="1.4" fill="#fff3d1"/>`;
    case 'wind_sandal':
      return `
        <path d="M11,26 L27,26 C30,26 31,23 28,21 L21,19 L18,12 L13,14 L15,21 L11,22 Z" fill="${c}" fill-opacity="0.32" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M9,16 C12,14 14,14 17,12" fill="none" stroke="#fff3d1" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M8,20 C10,19 12,19 14,18" fill="none" stroke="#fff3d1" stroke-width="1.2" stroke-linecap="round"/>`;
    case 'ember_fang':
      return `
        <path d="M13,11 C23,11 29,18 27,30 C22,25 18,22 13,20 Z" fill="${c}" fill-opacity="0.34" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <path d="M17,14 C22,16 24,20 24,25" fill="none" stroke="#fff3d1" stroke-width="1.4" stroke-linecap="round"/>`;
    case 'greatsword':
      return `
        <polygon points="20,6 24,11 23,26 17,26 16,11" fill="${c}" fill-opacity="0.38" stroke="${c}" stroke-width="1.9"/>
        <line x1="20" y1="9" x2="20" y2="25" stroke="#fff3d1" stroke-width="1.4"/>
        <polygon points="11,25 29,25 26,28 14,28" fill="#d8a24a"/>
        <line x1="20" y1="28" x2="20" y2="33" stroke="#fff3d1" stroke-width="2.4" stroke-linecap="round"/>`;
    case 'recurve_bow':
      return `
        <path d="M13,8 C22,11 23,16 27,20 C23,24 22,29 13,32" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
        <line x1="13" y1="8" x2="13" y2="32" stroke="#fff3d1" stroke-width="1.2" stroke-dasharray="2 2"/>
        <line x1="9" y1="20" x2="31" y2="20" stroke="#fff3d1" stroke-width="1.8"/>
        <polygon points="33,20 27,16.5 28.5,20 27,23.5" fill="${c}"/>`;
    case 'crimson_blade':
      return `
        <path d="M12,28 C16,16 22,10 31,9 C29,18 24,25 16,30 Z" fill="${c}" fill-opacity="0.38" stroke="${c}" stroke-width="1.9"/>
        <path d="M15,26 C19,19 23,14 28,12" fill="none" stroke="#fff3d1" stroke-width="1.3" stroke-linecap="round"/>
        <line x1="10" y1="25" x2="17" y2="32" stroke="#d8a24a" stroke-width="2.4" stroke-linecap="round"/>`;
    case 'stiletto':
      return `
        <polygon points="29,9 17,25 14,23 26,7" fill="${c}" fill-opacity="0.38" stroke="${c}" stroke-width="1.8"/>
        <line x1="16" y1="24" x2="28" y2="9" stroke="#fff3d1" stroke-width="1.3"/>
        <path d="M10,20 L19,29 M11,29 L16,24" stroke="#d8a24a" stroke-width="2.1" stroke-linecap="round"/>
        <circle cx="29" cy="9" r="1.8" fill="#fff3d1"/>`;
    case 'astral_scepter':
      return `
        <line x1="12" y1="31" x2="24" y2="17" stroke="#d8a24a" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="25" cy="14" r="6.5" fill="none" stroke="${c}" stroke-width="1.6" stroke-dasharray="3 2"/>
        <polygon points="25,8 26.8,12.2 31,14 26.8,15.8 25,20 23.2,15.8 19,14 23.2,12.2" fill="${c}" stroke="#fff3d1" stroke-width="0.9"/>`;
    case 'void_prism':
      return `
        <polygon points="20,7 31,14 31,26 20,33 9,26 9,14" fill="${c}" fill-opacity="0.26" stroke="${c}" stroke-width="1.9"/>
        <polygon points="20,12 27,24 13,24" fill="${c}" fill-opacity="0.45" stroke="#fff3d1" stroke-width="1.3"/>
        <line x1="9" y1="20" x2="31" y2="20" stroke="#fff3d1" stroke-width="1" stroke-opacity="0.75"/>`;
    case 'star_codex':
      return `
        <rect x="11" y="9" width="18" height="22" rx="1.5" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="1.9"/>
        <line x1="15" y1="9" x2="15" y2="31" stroke="#d8a24a" stroke-width="1.8"/>
        <polygon points="22,14 23.6,18.4 28,20 23.6,21.6 22,26 20.4,21.6 16,20 20.4,18.4" fill="#fff3d1"/>`;
    case 'beacon_censer':
      return `
        <path d="M12,21 L28,21 L25,29 L15,29 Z" fill="${c}" fill-opacity="0.34" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/>
        <line x1="15" y1="29" x2="13" y2="32" stroke="#d8a24a" stroke-width="2" stroke-linecap="round"/>
        <line x1="25" y1="29" x2="27" y2="32" stroke="#d8a24a" stroke-width="2" stroke-linecap="round"/>
        <path d="M20,19 C17,15 19,11 20,8 C21,11 23,15 20,19 Z" fill="${c}" stroke="#fff3d1" stroke-width="1.1"/>
        <circle cx="15" cy="14" r="1.4" fill="#fff3d1"/>
        <circle cx="25" cy="14" r="1.4" fill="#fff3d1"/>`;
    case 'fortress_cuirass':
      return `
        <polygon points="12,11 17,9 20,13 23,9 28,11 30,19 25,31 15,31 10,19" fill="${c}" fill-opacity="0.32" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <line x1="20" y1="13" x2="20" y2="30" stroke="#fff3d1" stroke-width="1.4"/>
        <line x1="12" y1="19" x2="28" y2="19" stroke="#d8a24a" stroke-width="1.4"/>`;
    case 'bastion_aegis':
      return `
        <polygon points="20,7 31,12 29,26 20,33 11,26 9,12" fill="${c}" fill-opacity="0.32" stroke="${c}" stroke-width="2"/>
        <polygon points="20,12 26,15 25,24 20,28 15,24 14,15" fill="none" stroke="#fff3d1" stroke-width="1.2"/>
        <circle cx="20" cy="20" r="2.6" fill="#fff3d1"/>`;
    case 'warden_mantle':
      return `
        <path d="M14,10 L26,10 L31,29 L20,26 L9,29 Z" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <path d="M14,10 Q20,15 26,10" fill="none" stroke="#d8a24a" stroke-width="2"/>
        <polygon points="20,15 23,19 20,23 17,19" fill="#fff3d1"/>`;
    case 'ember_heart':
      return `
        <polygon points="12,11 28,11 30,21 20,32 10,21" fill="${c}" fill-opacity="0.26" stroke="${c}" stroke-width="1.9"/>
        <polygon points="20,15 25,20 20,26 15,20" fill="${c}" stroke="#fff3d1" stroke-width="1.3"/>
        <circle cx="20" cy="20" r="2.1" fill="#fff3d1"/>`;
    case 'strider_greaves':
      return `
        <path d="M13,10 L21,10 L21,22 L30,24 L30,29 L13,29 Z" fill="${c}" fill-opacity="0.32" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <polyline points="23,12 27,15 23,18" fill="none" stroke="#fff3d1" stroke-width="1.6" stroke-linecap="round"/>
        <line x1="13" y1="24" x2="21" y2="24" stroke="#d8a24a" stroke-width="1.6"/>`;
    case 'starstep_boots':
      return `
        <path d="M13,11 L21,11 L21,21 L29,23 L28,28 L13,28 Z" fill="${c}" fill-opacity="0.32" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <polygon points="26,10 27.3,13.2 30.5,14.5 27.3,15.8 26,19 24.7,15.8 21.5,14.5 24.7,13.2" fill="#fff3d1"/>`;
    case 'steadfast_treads':
      return `
        <path d="M12,11 L22,11 L22,22 L30,24 L30,29 L12,29 Z" fill="${c}" fill-opacity="0.34" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>
        <line x1="12" y1="16" x2="22" y2="16" stroke="#fff3d1" stroke-width="1.4"/>
        <line x1="12" y1="21" x2="22" y2="21" stroke="#d8a24a" stroke-width="1.6"/>
        <line x1="12" y1="26" x2="30" y2="26" stroke="#d8a24a" stroke-width="1.6"/>`;
    case 'beacon_horn':
      return `
        <path d="M11,26 C15,26 20,23 25,14 L31,19 C25,27 18,30 11,29 Z" fill="${c}" fill-opacity="0.34" stroke="${c}" stroke-width="1.9" stroke-linejoin="round"/>
        <path d="M27,11 Q31,11 32,15" fill="none" stroke="#fff3d1" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M29,8 Q34,9 35,14" fill="none" stroke="#d8a24a" stroke-width="1.2" stroke-linecap="round"/>`;
    default:
      return `
        <polygon points="20,8 31,20 20,32 9,20" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="1.9"/>
        <circle cx="20" cy="20" r="3.5" fill="#fff3d1"/>`;
  }
}

/**
 * 100% 程序化生成的「烽火与星图」青铜星仪风格装备 SVG 图标（零外部素材、严格 hex 色值校验）。
 */
export function renderItemIconSvg(
  iconShape: string,
  accentColor: string,
  tier: ItemTier = 1,
): string {
  const c = sanitizeHexColor(accentColor, DEFAULT_ACCENT_COLOR);
  const isFinished = tier === 2;
  const frameStroke = isFinished ? '#d8a24a' : '#80622d';
  const starTicks = isFinished
    ? `<circle cx="20" cy="20" r="16.5" fill="none" stroke="${c}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="3 3"/>
       <polygon points="20,1.5 21.8,4 20,5.5 18.2,4" fill="#f2b84b"/>
       <polygon points="20,38.5 21.8,36 20,34.5 18.2,36" fill="#f2b84b"/>`
    : '';
  const glyph = renderItemGlyphBody(iconShape, c);

  return `<svg viewBox="0 0 40 40" aria-hidden="true">
    <polygon points="9,3 31,3 37,9 37,31 31,37 9,37 3,31 3,9" fill="#0d142c" stroke="${frameStroke}" stroke-width="1.4"/>
    ${starTicks}
    ${glyph}
  </svg>`;
}

function renderShopEmblemSvg(): string {
  return `<svg viewBox="0 0 36 36" aria-hidden="true">
    <circle cx="18" cy="18" r="13" fill="none" stroke="#d8a24a" stroke-width="1.5" stroke-dasharray="4 3"/>
    <polygon points="18,5 21.5,14.5 31,18 21.5,21.5 18,31 14.5,21.5 5,18 14.5,14.5" fill="#d8a24a" fill-opacity="0.28" stroke="#fff3d1" stroke-width="1.3"/>
    <circle cx="18" cy="18" r="3" fill="#f2b84b"/>
  </svg>`;
}

function renderCraftingTreeSvg(tree: RecipeTreeViewModel, inPlaceReady = false): string {
  const leftComp = tree.components[0];
  const rightComp = tree.components[1];
  const leftOwned = leftComp?.owned ?? false;
  const rightOwned = rightComp?.owned ?? false;
  const leftBuyable = !leftOwned && (Boolean(leftComp?.canQuickBuy) || inPlaceReady);
  const rightBuyable = !rightOwned && (Boolean(rightComp?.canQuickBuy) || inPlaceReady);

  const renderBranch = (
    pathD: string,
    anchorX: number,
    owned: boolean,
    buyable: boolean,
  ): string => {
    if (owned) {
      return `
        <path d="${pathD}" fill="none" stroke="#4ade80" stroke-width="6.5" stroke-opacity="0.22" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
        <path d="${pathD}" fill="none" stroke="#4ade80" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
        <polygon points="${anchorX},55 ${anchorX + 5},60 ${anchorX},64 ${anchorX - 5},60" fill="#4ade80"/>`;
    }
    if (buyable) {
      return `
        <path d="${pathD}" fill="none" stroke="#e0a458" stroke-width="2" stroke-dasharray="5 3.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        <circle cx="${anchorX}" cy="59" r="3.6" fill="#0b1024" stroke="#e0a458" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`;
    }
    return `
      <path d="${pathD}" fill="none" stroke="#64748b" stroke-width="2" stroke-dasharray="4 4" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      <circle cx="${anchorX}" cy="59" r="3.6" fill="#0b1024" stroke="#64748b" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`;
  };

  let stemHtml: string;
  if (leftOwned && rightOwned) {
    stemHtml = `
      <line x1="180" y1="34" x2="180" y2="10" stroke="#4ade80" stroke-width="6.5" stroke-opacity="0.22" vector-effect="non-scaling-stroke"/>
      <line x1="180" y1="34" x2="180" y2="10" stroke="#4ade80" stroke-width="2.6" vector-effect="non-scaling-stroke"/>
      <polygon points="180,1 173,11 187,11" fill="#4ade80"/>`;
  } else if (leftOwned || rightOwned) {
    stemHtml = `
      <line x1="180" y1="34" x2="180" y2="10" stroke="#f2b84b" stroke-width="2.4" vector-effect="non-scaling-stroke"/>
      <polygon points="180,1 173,11 187,11" fill="#f2b84b"/>`;
  } else {
    const stemColor = tree.canAfford ? '#e0a458' : '#64748b';
    stemHtml = `
      <line x1="180" y1="34" x2="180" y2="10" stroke="${stemColor}" stroke-width="2" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>
      <polygon points="180,1 173,11 187,11" fill="${stemColor}"/>`;
  }

  return `<svg class="bl-shop-tree-svg" viewBox="0 0 360 64" preserveAspectRatio="none" aria-hidden="true">
    ${renderBranch('M90,60 L90,40 L100,34 L180,34', 90, leftOwned, leftBuyable)}
    ${renderBranch('M270,60 L270,40 L260,34 L180,34', 270, rightOwned, rightBuyable)}
    ${stemHtml}
  </svg>`;
}

function describeFailureReason(
  reason: PurchaseFailureReason | undefined,
  goldShortfall: number,
): string {
  switch (reason) {
    case 'shop_unavailable':
      return '当前不可开启营市';
    case 'inventory_full':
      return `背包已满（${MAX_INVENTORY_SLOTS}/${MAX_INVENTORY_SLOTS}）`;
    case 'insufficient_gold':
      return goldShortfall > 0 ? `金币不足（还差 ${goldShortfall}g）` : '金币不足';
    case 'unknown_item':
      return '未知装备';
    default:
      return '暂不可购买';
  }
}

function describeCompactFailureReason(
  reason: PurchaseFailureReason | undefined,
  goldShortfall: number,
): string {
  switch (reason) {
    case 'shop_unavailable':
      return '营市未开';
    case 'inventory_full':
      return '背包已满';
    case 'insufficient_gold':
      return goldShortfall > 0 ? `还差 ${goldShortfall}g` : '金币不足';
    case 'unknown_item':
      return '未知装备';
    default:
      return '不可购买';
  }
}

interface FullBagInPlaceCraftInfo {
  readonly freesSlot: boolean;
  readonly slotTransition: string;
  readonly shortBadge: string;
  readonly detailBadge: string;
  readonly compactPhrase: string;
  readonly ctaTag: string;
}

function resolveFullBagInPlaceCraftInfo(
  usedSlots: number,
  maxSlots: number,
  isFinished: boolean,
  savedGold: number,
  resultingSlotCount: number,
): FullBagInPlaceCraftInfo | null {
  if (
    !isFinished ||
    usedSlots < maxSlots ||
    savedGold <= 0 ||
    resultingSlotCount > maxSlots
  ) {
    return null;
  }
  const freesSlot = resultingSlotCount < maxSlots;
  const slotTransition = `${usedSlots}→${resultingSlotCount}`;
  return {
    freesSlot,
    slotTransition,
    shortBadge: freesSlot ? `腾1格${slotTransition}` : `原位${slotTransition}`,
    detailBadge: freesSlot ? `合1腾1格 ${slotTransition}` : `原位合成 ${slotTransition}`,
    compactPhrase: freesSlot ? `合1腾1格(${slotTransition})` : `原位合成(${slotTransition})`,
    ctaTag: freesSlot ? `腾1格${slotTransition}` : `原位${slotTransition}`,
  };
}

export interface RenderCatalogCardOptions {
  readonly usedSlots?: number;
  readonly maxSlots?: number;
}

export function renderCatalogCardHtml(
  entry: ShopCatalogItemViewModel,
  opts?: RenderCatalogCardOptions,
): string {
  const safeOpts = typeof opts === 'object' && opts !== null ? opts : undefined;
  const usedSlots =
    typeof safeOpts?.usedSlots === 'number' && Number.isFinite(safeOpts.usedSlots)
      ? safeOpts.usedSlots
      : undefined;
  const maxSlots =
    typeof safeOpts?.maxSlots === 'number' && Number.isFinite(safeOpts.maxSlots)
      ? safeOpts.maxSlots
      : MAX_INVENTORY_SLOTS;
  const inPlaceInfo =
    usedSlots !== undefined
      ? resolveFullBagInPlaceCraftInfo(
          usedSlots,
          maxSlots,
          entry.isFinished,
          entry.savedGold,
          entry.resultingSlotCount,
        )
      : null;

  const isDuplicateOwnedFinished = entry.isFinished && entry.ownedCount >= 1;
  const canSafeQuickBuy =
    entry.canBuy && !isDuplicateOwnedFinished && !entry.hasMobilityConflict;
  const isUpgradeLink = Boolean(entry.isUpgradeTargetForSelected);
  const isCompLink = Boolean(entry.isComponentOfSelected);
  const classes = [
    'bl-shop-item-card',
    entry.isSelected ? 'bl-shop-item-card--selected' : '',
    entry.isNextRecommended ? 'bl-shop-item-card--next-rec' : '',
    entry.isNextComponent ? 'bl-shop-item-card--next-comp' : '',
    canSafeQuickBuy ? 'bl-shop-item-card--affordable' : '',
    isUpgradeLink ? 'bl-shop-item-card--upgrade-link' : '',
    isCompLink ? 'bl-shop-item-card--comp-link' : '',
  ]
    .filter(Boolean)
    .join(' ');
  let cardTitle: string;
  if (canSafeQuickBuy) {
    cardTitle = inPlaceInfo
      ? `点击查看 · 双击${inPlaceInfo.compactPhrase} ${entry.item.name}（实付 ${entry.netCost}g，无需卖散件）`
      : `点击查看 · 双击快捷${entry.isFinished && entry.savedGold > 0 ? '合成' : '购买'} ${entry.item.name}（${entry.netCost}g）`;
  } else if (isDuplicateOwnedFinished) {
    cardTitle = `已持有 ${entry.item.name}（唯一被动不叠加，请于右侧详情确认）`;
  } else if (entry.hasMobilityConflict) {
    cardTitle = '背包已有鞋履移速装（移速不叠加，请于右侧详情确认）';
  } else if (!entry.canBuy && entry.cannotBuyReason === 'inventory_full') {
    const shortfallSuffix = entry.goldShortfall > 0 ? `，同时还差 ${entry.goldShortfall}g` : '';
    cardTitle = entry.isBasic
      ? `背包已满（${maxSlots}/${maxSlots}），无法单买散件${shortfallSuffix}；点击查看 2 合 1 去向（已有部件可原位合成）`
      : `背包已满（${maxSlots}/${maxSlots}）且未持有合成部件${shortfallSuffix}，需先腾出 1 格才可购买`;
  } else if (!entry.canBuy && entry.cannotBuyReason === 'insufficient_gold') {
    cardTitle = inPlaceInfo
      ? `金币不足（实付 ${entry.netCost}g，还差 ${entry.goldShortfall}g；够钱可${inPlaceInfo.compactPhrase}，无需卖散件）`
      : `金币不足（净价 ${entry.netCost}g，还差 ${entry.goldShortfall}g）· 点击查看合成路线`;
  } else if (!entry.canBuy && entry.cannotBuyReason === 'shop_unavailable') {
    if (entry.resultingSlotCount > maxSlots) {
      cardTitle =
        entry.goldShortfall > 0
          ? `战斗中营市暂锁 · 背包已满（${maxSlots}/${maxSlots}）且无部件可折抵、还差 ${entry.goldShortfall}g，波次结束后需先腾格并补齐金币`
          : `战斗中营市暂锁 · 背包已满（${maxSlots}/${maxSlots}）且无部件可原位合成，波次结束后需先腾出 1 格`;
    } else if (entry.goldShortfall > 0) {
      cardTitle = inPlaceInfo
        ? `战斗中营市暂锁 · 实付 ${entry.netCost}g，还差 ${entry.goldShortfall}g（波次结束后够钱可${inPlaceInfo.compactPhrase}，无需卖散件）`
        : `战斗中营市暂锁 · 净价 ${entry.netCost}g，还差 ${entry.goldShortfall}g · 点击预览 ${entry.item.name} 合成路线`;
    } else {
      cardTitle = inPlaceInfo
        ? `战斗中营市暂锁 · 金币已够（实付 ${entry.netCost}g，波次结束后可${inPlaceInfo.compactPhrase}）`
        : `战斗中营市暂锁 · 点击预览 ${entry.item.name} 合成路线（净价 ${entry.netCost}g）`;
    }
  } else {
    cardTitle = `点击查看 ${entry.item.name} 合成路线`;
  }

  const pipsHtml = entry.isFinished
    ? `<div class="bl-shop-comp-pips" title="已有合成部件 ${entry.ownedComponentCount}/${entry.totalComponentCount}">
        ${entry.ownedComponentCount > 0 ? `<span class="bl-shop-comp-count">${entry.ownedComponentCount}/${entry.totalComponentCount}</span>` : ''}
        <span class="bl-shop-comp-pip${entry.ownedComponentCount >= 1 ? ' bl-shop-comp-pip--owned' : ''}"></span>
        <span class="bl-shop-comp-pip${entry.ownedComponentCount >= 2 ? ' bl-shop-comp-pip--owned' : ''}"></span>
      </div>`
    : '';

  const routeDemand = entry.routeComponentDemand;
  const routeNeedTargets = routeDemand
    ? routeDemand.targets.filter((t) => t.stillNeed > 0)
    : [];
  const routeNeedOrderLabel = routeNeedTargets.map((t) => t.order).join('/');
  const routeNeedTargetsDesc = routeNeedTargets
    .map((t) => `#${t.order} ${t.name}${t.stillNeed > 1 ? `×${t.stillNeed}` : ''}`)
    .join('、');
  const recBadge = entry.isNextRecommended && entry.recommendedOrder !== null
    ? `<span class="bl-shop-rec-star bl-shop-rec-star--next" data-testid="shop-next-rec-${escapeHtml(entry.itemId)}" title="当前路线第 ${entry.recommendedOrder} 件 · 下一件推荐成品">★下件#${entry.recommendedOrder}</span>`
    : entry.isRecommended && entry.recommendedOrder !== null
      ? `<span class="bl-shop-rec-star" title="当前路线第 ${entry.recommendedOrder} 件推荐">★#${entry.recommendedOrder}</span>`
      : entry.isRecommended
        ? '<span class="bl-shop-rec-star" title="当前英雄推荐">★推荐</span>'
        : entry.isNextComponent
          ? `<span class="bl-shop-rec-star bl-shop-rec-star--next" data-testid="shop-next-comp-${escapeHtml(entry.itemId)}" title="${escapeHtml(
              routeDemand && routeDemand.stillNeededCount > 1
                ? `当前路线下件及剩余成品尚需 ${routeDemand.stillNeededCount} 件：${routeNeedTargetsDesc}`
                : '当前路线下一件成品所需缺件材料',
            )}">下件材料</span>`
          : entry.isBasic && routeDemand && routeDemand.stillNeededCount > 0
            ? `<span class="bl-shop-rec-star bl-shop-rec-star--route-comp" data-testid="shop-route-comp-${escapeHtml(entry.itemId)}" title="${escapeHtml(`当前路线剩余成品尚需 ${routeDemand.stillNeededCount} 件：${routeNeedTargetsDesc}`)}">路线#${escapeHtml(routeNeedOrderLabel)}</span>`
            : entry.isBasic && routeDemand && routeDemand.totalRequiredCount > 0 && routeDemand.stillNeededCount === 0
              ? `<span class="bl-shop-rec-star bl-shop-rec-star--route-done" data-testid="shop-route-done-${escapeHtml(entry.itemId)}" title="${escapeHtml(`当前路线剩余成品所需「${entry.item.name}」（共 ${routeDemand.totalRequiredCount} 件）已在背包备齐，无需多买`)}">已备齐</span>`
              : entry.altBuildPath !== null
                ? `<span class="bl-shop-rec-star bl-shop-rec-star--alt" data-testid="shop-alt-rec-${escapeHtml(entry.itemId)}" title="${escapeHtml(`备选路线「${entry.altBuildPath.name}」（${entry.altBuildPath.playstyleTag}）第 ${entry.altBuildPath.order} 件推荐`)}">◇备选</span>`
                : '';
  const ownedBadge =
    entry.ownedCount > 0
      ? isDuplicateOwnedFinished
        ? `<span class="bl-shop-owned-tag bl-shop-owned-tag--warn" title="已持有（唯一被动不叠加）">已有×${entry.ownedCount}</span>`
        : entry.hasMobilityConflict
          ? `<span class="bl-shop-owned-tag bl-shop-owned-tag--warn" title="已有×${entry.ownedCount} · 与背包鞋履/传令号移速不叠加">已有×${entry.ownedCount}</span>`
          : `<span class="bl-shop-owned-tag">已有×${entry.ownedCount}</span>`
      : entry.hasMobilityConflict
        ? '<span class="bl-shop-owned-tag bl-shop-owned-tag--warn" title="与背包已有鞋履/传令号移速不叠加">移速不叠</span>'
        : '';
  const linkBadgeClasses = [
    'bl-shop-link-badge',
    isUpgradeLink ? 'bl-shop-link-badge--upgrade' : '',
    isCompLink ? 'bl-shop-link-badge--comp' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const linkBadgeText = isUpgradeLink
    ? '可合成'
    : isCompLink
      ? '所需散件'
      : '';
  const linkBadge = `<span class="${linkBadgeClasses}" data-link-badge="1" aria-hidden="${isUpgradeLink || isCompLink ? 'false' : 'true'}">${linkBadgeText}</span>`;

  const recipeSummary =
    entry.isFinished &&
    entry.componentSummary &&
    entry.componentSummary.length > 0
      ? entry.componentSummary
      : null;
  const recipeRowHtml = recipeSummary
    ? `<div class="bl-shop-item-recipe" data-testid="card-recipe-${escapeHtml(entry.itemId)}" title="${escapeHtml(
        `合成配方：${recipeSummary.map((c) => `${c.owned ? '✓' : ''}${c.name}`).join(' + ')}`,
      )}">${recipeSummary
        .map(
          (comp) =>
            `<span class="bl-shop-item-recipe-comp${comp.owned ? ' bl-shop-item-recipe-comp--owned' : ' bl-shop-item-recipe-comp--missing'}">${comp.owned ? '✓' : ''}${escapeHtml(comp.name)}</span>`,
        )
        .join('<span class="bl-shop-item-recipe-sep"> + </span>')}</div>`
    : '';

  const origPrice =
    entry.savedGold > 0
      ? `<span class="bl-shop-orig-price">${entry.fullCost}g</span>`
      : '';
  const fullBagLockTag =
    !entry.canBuy &&
    (entry.cannotBuyReason === 'inventory_full' || entry.resultingSlotCount > maxSlots) &&
    !isDuplicateOwnedFinished &&
    !entry.hasMobilityConflict
      ? `<span class="bl-shop-card-lock-tag" data-testid="shop-card-reason-${escapeHtml(entry.itemId)}">满格</span>`
      : '';
  const fullBagInPlaceTag =
    inPlaceInfo !== null &&
    !isDuplicateOwnedFinished &&
    !entry.hasMobilityConflict
      ? `<span class="bl-shop-card-inplace-tag" data-testid="shop-card-inplace-${escapeHtml(entry.itemId)}">${inPlaceInfo.freesSlot ? '腾1格' : '原位'}</span>`
      : '';

  return `<button type="button" class="${classes}" data-action="select-item" data-catalog-card="1" data-item-id="${escapeHtml(entry.itemId)}" data-testid="shop-card-${escapeHtml(entry.itemId)}" title="${escapeHtml(cardTitle)}" aria-pressed="${entry.isSelected ? 'true' : 'false'}">
    <div class="bl-shop-item-icon">${renderItemIconSvg(entry.item.iconShape, entry.item.accentColor, entry.item.tier)}</div>
    <div class="bl-shop-item-body">
      <div class="bl-shop-item-name-row">
        <span class="bl-shop-item-name">${escapeHtml(entry.item.name)}</span>
        ${recBadge}
        ${ownedBadge}
        ${linkBadge}
      </div>
      ${recipeRowHtml}
      <div class="bl-shop-item-price-row">
        <div class="bl-shop-price-group">
          <span class="bl-shop-net-price${entry.canAfford ? '' : ' bl-shop-net-price--short'}">${entry.netCost}g</span>
          ${origPrice}
          ${fullBagLockTag}
          ${fullBagInPlaceTag}
        </div>
        ${pipsHtml}
      </div>
    </div>
  </button>`;
}

function renderFinishedRecipeSectionHtml(
  tree: RecipeTreeViewModel,
  usedSlots = 0,
  maxSlots = MAX_INVENTORY_SLOTS,
): string {
  const inPlaceInfo = resolveFullBagInPlaceCraftInfo(
    usedSlots,
    maxSlots,
    true,
    tree.savedGold,
    tree.resultingSlotCount,
  );
  const canInPlaceCraft = inPlaceInfo !== null && tree.ownedComponentCount > 0;
  const isInPlaceShopLocked =
    canInPlaceCraft && !tree.canBuy && tree.cannotBuyReason === 'shop_unavailable';
  const isInPlaceShortGold =
    canInPlaceCraft && !tree.canBuy && tree.goldShortfall > 0;
  const nodesHtml = tree.components
    .map((node) => {
      const nodeClasses = [
        'bl-shop-comp-node',
        node.owned
          ? 'bl-shop-comp-node--owned'
          : node.canQuickBuy
            ? 'bl-shop-comp-node--missing-buyable'
            : '',
      ]
        .filter(Boolean)
        .join(' ');

      const isInPlaceFullMissing =
        !node.owned &&
        !node.canQuickBuy &&
        (node.quickBuyReason === 'inventory_full' || isInPlaceShopLocked) &&
        canInPlaceCraft;

      const nameBadge = node.owned
        ? '<span class="bl-shop-comp-owned-badge">✓ 已拥有</span>'
        : `<span class="bl-shop-comp-cost-badge">${node.cost}g</span>`;
      const statusText = node.owned
        ? node.matchedSlotIndex !== null
          ? `槽${node.matchedSlotIndex + 1} · 已折抵 ${node.cost}g`
          : `已拥有 · 已折抵 ${node.cost}g`
        : isInPlaceFullMissing
          ? isInPlaceShopLocked
            ? isInPlaceShortGold
              ? '满格免单买 · 攒够备战合'
              : '满格免单买 · 备战直合'
            : isInPlaceShortGold
              ? '满格免单买 · 攒够直合'
              : '满格免单买 · 点下方直合'
          : node.hasMobilityConflict
            ? `移速不叠 · 已有${node.mobilityConflictNames[0] ?? '鞋履'}`
            : `未拥有 · 需补 ${node.cost}g`;
      const statusClass = node.owned
        ? 'bl-shop-comp-status bl-shop-comp-status--owned'
        : isInPlaceFullMissing
          ? 'bl-shop-comp-status bl-shop-comp-status--inplace'
          : 'bl-shop-comp-status bl-shop-comp-status--missing';

      const isInspectMain = node.owned || !node.canQuickBuy;
      const mainAction = isInspectMain
        ? `data-action="select-item" data-item-id="${escapeHtml(node.itemId)}"`
        : `data-action="quick-buy-component" data-item-id="${escapeHtml(node.itemId)}" data-slot-pos="${node.slotPosition}" data-mobility-conflict="${node.hasMobilityConflict ? '1' : '0'}" aria-disabled="false"`;

      const quickBuyFullReason = node.canQuickBuy
        ? node.hasMobilityConflict
          ? `移速不叠加：已持有 ${node.mobilityConflictNames.join('、')}，重复购入 ${node.item.name}（${node.cost}g）不叠加移速`
          : `快捷购买 ${node.item.name}（${node.cost}g）`
        : isInPlaceFullMissing
          ? isInPlaceShopLocked
            ? isInPlaceShortGold
              ? `战斗中营市暂锁且背包已满（${usedSlots}/${maxSlots}）；已持部件，无需 ${SELL_REFUND_PERCENT}% 折价出售——还差 ${tree.goldShortfall}g，攒够后备战期可直接${inPlaceInfo.compactPhrase}`
              : `战斗中营市暂锁且背包已满（${usedSlots}/${maxSlots}）；已持部件，备战期可直接${inPlaceInfo.compactPhrase}，无需 ${SELL_REFUND_PERCENT}% 折价出售`
            : isInPlaceShortGold
              ? `背包已满（${usedSlots}/${maxSlots}）不可单买散件，但已持部件，无需 ${SELL_REFUND_PERCENT}% 折价出售——还差 ${tree.goldShortfall}g，攒够后直接${inPlaceInfo.compactPhrase}`
              : `背包已满（${usedSlots}/${maxSlots}）不可单买散件，但已持部件，无需 ${SELL_REFUND_PERCENT}% 折价出售——直接点下方按钮${inPlaceInfo.compactPhrase}`
          : node.quickBuyReason === 'shop_unavailable' && usedSlots >= maxSlots
            ? node.goldShortfall > 0
              ? `战斗中营市暂锁 · 背包已满（${usedSlots}/${maxSlots}）且还差 ${node.goldShortfall}g，波次结束后需先腾格并补齐金币`
              : `战斗中营市暂锁 · 背包已满（${usedSlots}/${maxSlots}），波次结束后需先腾出 1 格`
            : node.quickBuyReason === 'inventory_full' && node.goldShortfall > 0
              ? `背包已满（${usedSlots}/${maxSlots}）且还差 ${node.goldShortfall}g，需先腾格并补齐金币`
              : describeFailureReason(node.quickBuyReason, node.goldShortfall);
      const quickBuyLabel = node.canQuickBuy
        ? node.hasMobilityConflict
          ? `仍买 ${node.cost}g·移速不叠`
          : `快捷买单件 ${node.cost}g`
        : isInPlaceFullMissing
          ? isInPlaceShopLocked
            ? isInPlaceShortGold
              ? `差${tree.goldShortfall}g·备战合`
              : '备战原位直合'
            : isInPlaceShortGold
              ? `差${tree.goldShortfall}g原位合`
              : '下方原位直合'
          : node.quickBuyReason === 'shop_unavailable' && usedSlots >= maxSlots
            ? node.goldShortfall > 0
              ? `满格·差 ${node.goldShortfall}g`
              : '满格·需腾格'
            : node.quickBuyReason === 'inventory_full' && node.goldShortfall > 0
              ? `满格·差 ${node.goldShortfall}g`
              : describeCompactFailureReason(node.quickBuyReason, node.goldShortfall);
      const quickBuyClasses =
        node.canQuickBuy && node.hasMobilityConflict
          ? 'bl-shop-comp-quickbuy bl-shop-primary-cta--warn'
          : 'bl-shop-comp-quickbuy';

      const footerActions = node.owned
        ? `<button type="button" class="bl-shop-comp-inspect" data-action="select-item" data-item-id="${escapeHtml(node.itemId)}" data-testid="recipe-comp-inspect-${node.slotPosition}">查看其他合成去向</button>`
        : `<button type="button" class="${quickBuyClasses}" data-action="quick-buy-component" data-item-id="${escapeHtml(node.itemId)}" data-slot-pos="${node.slotPosition}" data-mobility-conflict="${node.hasMobilityConflict ? '1' : '0'}" data-testid="recipe-comp-quickbuy-${node.slotPosition}" title="${escapeHtml(quickBuyFullReason)}" aria-disabled="${node.canQuickBuy ? 'false' : 'true'}">${escapeHtml(quickBuyLabel)}</button>
          <button type="button" class="bl-shop-comp-inspect" data-action="select-item" data-item-id="${escapeHtml(node.itemId)}" data-testid="recipe-comp-inspect-${node.slotPosition}">去向</button>`;

      const mainTitle = node.owned
        ? `查看 ${node.item.name} 的其他合成去向`
        : node.canQuickBuy
          ? quickBuyFullReason
          : `查看 ${node.item.name} 详情与合成去向（${quickBuyFullReason}）`;

      return `<div class="${nodeClasses}" data-testid="recipe-node-${node.slotPosition}">
        <button type="button" class="bl-shop-comp-main" ${mainAction} data-testid="recipe-comp-main-${node.slotPosition}" title="${escapeHtml(mainTitle)}">
          <div class="bl-shop-comp-icon">${renderItemIconSvg(node.item.iconShape, node.item.accentColor, node.item.tier)}</div>
          <div class="bl-shop-comp-info">
            <div class="bl-shop-comp-name-row">
              <span class="bl-shop-comp-name">${escapeHtml(node.item.name)}</span>
              ${nameBadge}
            </div>
            <span class="${statusClass}">${escapeHtml(statusText)}</span>
          </div>
        </button>
        <div class="bl-shop-comp-actions">${footerActions}</div>
      </div>`;
    })
    .join('');

  const renderFormulaComp = (node: RecipeNodeViewModel): string => {
    if (node.owned) {
      return `<span class="bl-shop-formula-chip bl-shop-formula-chip--owned">✓ ${escapeHtml(node.item.name)} <s class="bl-shop-formula-orig">${node.cost}g</s></span>`;
    }
    return `<span class="bl-shop-formula-chip bl-shop-formula-chip--missing">${escapeHtml(node.item.name)} ${node.cost}g</span>`;
  };

  const formulaParts = [
    ...tree.components.map(renderFormulaComp),
    `<span class="bl-shop-formula-chip bl-shop-formula-chip--fee">合成差价 ${tree.combineCost}g</span>`,
  ];
  const formulaLeftHtml = formulaParts.join(
    '<span class="bl-shop-formula-op">+</span>',
  );
  const progressSummaryText =
    canInPlaceCraft && inPlaceInfo
      ? `已备齐 ${tree.ownedComponentCount}/${tree.totalComponentCount} · 实付 ${tree.netCost}g · ${inPlaceInfo.compactPhrase}`
      : tree.savedGold > 0
        ? tree.missingComponents.length > 0
          ? `已备齐 ${tree.ownedComponentCount}/${tree.totalComponentCount} · 实付差价 ${tree.netCost}g（已抵 ${tree.savedGold}g · 含缺件直购）`
          : `已备齐 ${tree.ownedComponentCount}/${tree.totalComponentCount} · 实付差价 ${tree.netCost}g（已抵 ${tree.savedGold}g）`
        : `已备齐 ${tree.ownedComponentCount}/${tree.totalComponentCount} · 总价 ${tree.fullCost}g（缺件可单买或直购）`;
  const progressSummaryClass =
    tree.savedGold > 0
      ? 'bl-shop-tree-progress bl-shop-tree-progress--active'
      : 'bl-shop-tree-progress';
  const progressSummary = `<span class="${progressSummaryClass}" title="${escapeHtml(progressSummaryText)}">${escapeHtml(progressSummaryText)}</span>`;
  const resultChipHtml =
    tree.savedGold > 0
      ? `<span class="bl-shop-formula-chip bl-shop-formula-chip--result">${escapeHtml(tree.target.name)} · 实付 ${tree.netCost}g<em class="bl-shop-formula-saved">（已抵 ${tree.savedGold}g）</em></span>`
      : `<span class="bl-shop-formula-chip bl-shop-formula-chip--result">${escapeHtml(tree.target.name)} ${tree.fullCost}g</span>`;
  let inPlaceHintHtml = '';
  if (canInPlaceCraft && inPlaceInfo) {
    let hintText: string;
    if (tree.canBuy) {
      hintText = `✦ 满格免卖散件：已持 ${tree.ownedComponentCount} 件部件，直接点下方按钮即可${inPlaceInfo.compactPhrase}`;
    } else if (isInPlaceShopLocked && isInPlaceShortGold) {
      hintText = `✦ 满格免卖散件：已持 ${tree.ownedComponentCount} 件部件，还差 ${tree.goldShortfall}g，攒够后波次结束备战期即可${inPlaceInfo.compactPhrase}（无需 ${SELL_REFUND_PERCENT}% 折价出售）`;
    } else if (isInPlaceShopLocked) {
      hintText = `✦ 满格免卖散件：已持 ${tree.ownedComponentCount} 件部件，波次结束后备战期即可${inPlaceInfo.compactPhrase}（无需 ${SELL_REFUND_PERCENT}% 折价出售）`;
    } else if (isInPlaceShortGold) {
      hintText = `✦ 满格免卖散件：已持 ${tree.ownedComponentCount} 件部件，还差 ${tree.goldShortfall}g，攒够即可${inPlaceInfo.compactPhrase}（无需 ${SELL_REFUND_PERCENT}% 折价出售）`;
    } else {
      hintText = `✦ 满格免卖散件：已持 ${tree.ownedComponentCount} 件部件，满足条件后即可${inPlaceInfo.compactPhrase}`;
    }
    inPlaceHintHtml = `<div class="bl-shop-inplace-hint" data-testid="recipe-inplace-hint">${escapeHtml(hintText)}</div>`;
  }

  const apexPayHtml =
    tree.ownedComponentCount >= tree.totalComponentCount
      ? `<span class="bl-shop-tree-apex-pay bl-shop-tree-apex-pay--ready">部件齐·仅付 ${tree.combineCost}g</span>`
      : tree.savedGold > 0
        ? `<span class="bl-shop-tree-apex-pay bl-shop-tree-apex-pay--disc">实付 ${tree.netCost}g<em class="bl-shop-tree-apex-save">省${tree.savedGold}g</em></span>`
        : `<span class="bl-shop-tree-apex-pay">总价 ${tree.fullCost}g</span>`;

  const apexHtml = `<div class="bl-shop-tree-apex${tree.canBuy ? ' bl-shop-tree-apex--ready' : ''}" data-testid="recipe-tree-apex">
    <div class="bl-shop-tree-apex-left">
      <div class="bl-shop-tree-apex-icon">${renderItemIconSvg(tree.target.iconShape, tree.target.accentColor, tree.target.tier)}</div>
      <span class="bl-shop-tree-apex-name">${escapeHtml(tree.target.name)}</span>
    </div>
    <div class="bl-shop-tree-apex-right">
      <span class="bl-shop-tree-apex-dots" title="已有合成部件 ${tree.ownedComponentCount}/${tree.totalComponentCount}">
        <span class="bl-shop-apex-dot${tree.ownedComponentCount >= 1 ? ' bl-shop-apex-dot--owned' : ''}"></span>
        <span class="bl-shop-apex-dot${tree.ownedComponentCount >= 2 ? ' bl-shop-apex-dot--owned' : ''}"></span>
        <span class="bl-shop-apex-count">${tree.ownedComponentCount}/${tree.totalComponentCount}</span>
      </span>
      ${apexPayHtml}
    </div>
  </div>`;

  const inPlaceCraftReady = canInPlaceCraft && !isInPlaceShopLocked && !isInPlaceShortGold;
  const branchTagsHtml = tree.components
    .slice(0, 2)
    .map((node, idx) => {
      const sideClass = idx === 0 ? 'bl-shop-branch-tag--left' : 'bl-shop-branch-tag--right';
      const isInPlaceFullMissing =
        !node.owned &&
        !node.canQuickBuy &&
        (node.quickBuyReason === 'inventory_full' || isInPlaceShopLocked) &&
        canInPlaceCraft;
      const isNodeInPlaceReady = isInPlaceFullMissing && inPlaceCraftReady;
      const stateClass = node.owned
        ? 'bl-shop-branch-tag--owned'
        : node.canQuickBuy || isNodeInPlaceReady
          ? 'bl-shop-branch-tag--buyable'
          : 'bl-shop-branch-tag--blocked';
      const label = node.owned
        ? `✓ -${node.cost}g`
        : node.canQuickBuy
          ? `+${node.cost}g`
          : isNodeInPlaceReady
            ? `直合 +${node.cost}g`
            : node.quickBuyReason === 'shop_unavailable' && node.canAfford
              ? `待备战 ${node.cost}g`
              : node.quickBuyReason === 'inventory_full' && node.canAfford
                ? `满格 ${node.cost}g`
                : `缺 ${node.cost}g`;
      return `<span class="bl-shop-branch-tag ${sideClass} ${stateClass}" data-testid="tree-branch-tag-${idx}">${escapeHtml(label)}</span>`;
    })
    .join('');

  return `<div class="bl-shop-tree-section" data-testid="recipe-tree">
    <div class="bl-shop-tree-label">
      <span class="bl-shop-tree-title">2合1 路线</span>
      ${progressSummary}
    </div>
    ${apexHtml}
    <div class="bl-shop-tree-svg-wrap">
      ${renderCraftingTreeSvg(tree, inPlaceCraftReady)}
      ${branchTagsHtml}
      <div class="bl-shop-combine-pill">+ 合成差价 ${tree.combineCost}g</div>
    </div>
    <div class="bl-shop-tree-nodes">${nodesHtml}</div>
    <div class="bl-shop-formula-strip" data-testid="recipe-formula">
      ${formulaLeftHtml}
      <span class="bl-shop-formula-result-group"><span class="bl-shop-formula-op">=</span>${resultChipHtml}</span>
    </div>
    ${inPlaceHintHtml}
  </div>`;
}

function renderBasicUpgradesSectionHtml(
  selectedItem: ItemDefinition,
  buildsInto: readonly BasicUpgradeOptionViewModel[],
  usedSlots = 0,
  maxSlots = MAX_INVENTORY_SLOTS,
  routeDemand?: BasicComponentRouteDemand,
): string {
  const cardsHtml = buildsInto
    .map((up) => {
      const inPlaceInfo = resolveFullBagInPlaceCraftInfo(
        usedSlots,
        maxSlots,
        true,
        up.savedGold,
        up.resultingSlotCount,
      );
      const recStar =
        up.isNextRecommended && up.recommendedOrder !== null
          ? `<span class="bl-shop-rec-star bl-shop-rec-star--next" data-testid="upgrade-next-rec-${escapeHtml(up.itemId)}" title="当前路线第 ${up.recommendedOrder} 件 · 下一件推荐成品">★下件#${up.recommendedOrder}</span>`
          : up.isRecommended && up.recommendedOrder !== null
            ? `<span class="bl-shop-rec-star" title="当前路线第 ${up.recommendedOrder} 件推荐">★#${up.recommendedOrder}</span>`
            : up.isRecommended
              ? '<span class="bl-shop-rec-star">★推荐</span>'
              : up.altBuildPath !== null
                ? `<span class="bl-shop-rec-star bl-shop-rec-star--alt" data-testid="upgrade-alt-rec-${escapeHtml(up.itemId)}" title="${escapeHtml(`备选路线「${up.altBuildPath.name}」第 ${up.altBuildPath.order} 件推荐`)}">◇备选#${up.altBuildPath.order}</span>`
                : '';
      const ownedWarnBadge =
        up.ownedCount > 0
          ? `<span class="bl-shop-badge bl-shop-badge--owned-warn" title="已持有（唯一被动不叠加）">已有×${up.ownedCount}</span>`
          : up.hasMobilityConflict
            ? '<span class="bl-shop-badge bl-shop-badge--owned-warn" title="与背包已有鞋履/传令号移速不叠加">移速不叠加</span>'
            : '';
      const selfChip = up.selfOwned
        ? `<span class="bl-shop-partner-pill bl-shop-partner-pill--owned">✓ ${escapeHtml(selectedItem.name)}</span>`
        : `<span class="bl-shop-partner-pill bl-shop-partner-pill--missing">${escapeHtml(selectedItem.name)} ${selectedItem.cost}g</span>`;
      const partnerChip = up.partnerOwned
        ? `<span class="bl-shop-partner-pill bl-shop-partner-pill--owned">✓ ${escapeHtml(up.partnerItem.name)}</span>`
        : `<span class="bl-shop-partner-pill bl-shop-partner-pill--missing">${escapeHtml(up.partnerItem.name)} ${up.partnerItem.cost}g</span>`;
      const savedText =
        up.savedGold > 0
          ? `<span class="bl-shop-badge bl-shop-badge--saved">已抵 ${up.savedGold}g</span>`
          : '';
      const inPlaceBadge = inPlaceInfo
        ? `<span class="bl-shop-badge bl-shop-badge--inplace" data-testid="upgrade-inplace-${escapeHtml(up.itemId)}">${escapeHtml(inPlaceInfo.shortBadge)}</span>`
        : '';
      const origPrice =
        up.savedGold > 0
          ? `<span class="bl-shop-orig-price">${up.fullCost}g</span>`
          : '';
      const payPriceLabel =
        up.savedGold > 0 ? `实付 ${up.netCost}g` : `${up.fullCost}g`;

      const canQuickCraft =
        up.canBuy && up.ownedCount === 0 && !up.hasMobilityConflict;
      let rightActionHtml: string;
      if (canQuickCraft) {
        const quickCraftLabel =
          up.savedGold > 0
            ? `一键合成 ${up.netCost}g`
            : `直购 ${up.netCost}g`;
        const quickCraftTitle =
          up.savedGold > 0
            ? inPlaceInfo
              ? `一键合成 ${up.item.name}（实付差价 ${up.netCost}g · 已抵 ${up.savedGold}g · ${inPlaceInfo.compactPhrase}，无需卖散件）`
              : `一键合成 ${up.item.name}（实付差价 ${up.netCost}g · 已抵 ${up.savedGold}g）`
            : `直接购买 ${up.item.name}（${up.netCost}g）`;
        const quickCraftClass =
          up.savedGold > 0
            ? 'bl-shop-upgrade-buy'
            : 'bl-shop-upgrade-buy bl-shop-upgrade-buy--direct';
        rightActionHtml = `<button type="button" class="${quickCraftClass}" data-action="quick-craft-upgrade" data-item-id="${escapeHtml(up.itemId)}" data-testid="upgrade-quick-craft-${escapeHtml(up.itemId)}" title="${escapeHtml(quickCraftTitle)}">${escapeHtml(quickCraftLabel)}</button>`;
      } else {
        let statusLabel: string;
        let statusWarn = false;
        let statusTitleAttr = '';
        if (up.ownedCount > 0) {
          statusLabel = '已有';
          statusWarn = true;
        } else if (up.hasMobilityConflict) {
          statusLabel = '移速不叠';
          statusWarn = true;
        } else if (up.cannotBuyReason === 'shop_unavailable') {
          if (up.resultingSlotCount > maxSlots) {
            statusLabel = '需腾格';
            statusWarn = true;
            statusTitleAttr = ` title="${escapeHtml(
              up.goldShortfall > 0
                ? `战斗中营市暂锁；且当前背包已满（${maxSlots}/${maxSlots}）无本路线部件，另差 ${up.goldShortfall}g，波次结束后需先腾格并补齐金币`
                : `战斗中营市暂锁；且当前背包已满（${maxSlots}/${maxSlots}）无本路线部件，波次结束后需先腾出 1 格才可购入`,
            )}"`;
          } else if (up.goldShortfall > 0) {
            statusLabel = `备战差 ${up.goldShortfall}g`;
            statusTitleAttr = ` title="${escapeHtml(
              inPlaceInfo
                ? `战斗中营市暂锁 · 还差 ${up.goldShortfall}g；波次结束后够钱可直接${inPlaceInfo.compactPhrase}，无需卖散件`
                : `战斗中营市暂锁 · 当前净价 ${up.netCost}g，还差 ${up.goldShortfall}g`,
            )}"`;
          } else {
            statusLabel = '营市未开';
            statusTitleAttr = ` title="${escapeHtml(
              inPlaceInfo
                ? `战斗中营市暂锁 · 金币已够（实付 ${up.netCost}g），波次结束后可直接${inPlaceInfo.compactPhrase}`
                : `战斗中营市暂锁 · 金币已够（净价 ${up.netCost}g），波次结束后即可购买`,
            )}"`;
          }
        } else if (up.cannotBuyReason === 'inventory_full') {
          statusLabel = up.goldShortfall > 0 ? `满格·差 ${up.goldShortfall}g` : '背包已满';
          statusTitleAttr = ` title="${escapeHtml(
            up.goldShortfall > 0
              ? `背包已满（${maxSlots}/${maxSlots}）且未持有本路线部件，需先腾出 1 格（另差 ${up.goldShortfall}g）`
              : `背包已满（${maxSlots}/${maxSlots}）且未持有本路线部件，需先腾出 1 格`,
          )}"`;
        } else if (up.goldShortfall > 0) {
          statusLabel = `差 ${up.goldShortfall}g`;
          if (inPlaceInfo) {
            statusTitleAttr = ` title="${escapeHtml(`还差 ${up.goldShortfall}g，够钱后可直接${inPlaceInfo.compactPhrase}，无需卖散件`)}"`;
          }
        } else {
          statusLabel = '进入合成树 ›';
        }
        const statusSpanHtml = `<span class="bl-shop-upgrade-status${statusWarn ? ' bl-shop-upgrade-status--warn' : ''}"${statusTitleAttr} data-testid="upgrade-status-${escapeHtml(up.itemId)}">${escapeHtml(statusLabel)}</span>`;
        const canBuyPartnerNow =
          up.selfOwned &&
          !up.partnerOwned &&
          up.partnerCanQuickBuy &&
          up.ownedCount === 0 &&
          !up.hasMobilityConflict;
        if (canBuyPartnerNow) {
          const buyPartnerBtnHtml = `<button type="button" class="bl-shop-upgrade-partner-buy" data-action="quick-buy-upgrade-partner" data-item-id="${escapeHtml(up.partnerId)}" data-upgrade-id="${escapeHtml(up.itemId)}" data-testid="upgrade-buy-partner-${escapeHtml(up.itemId)}" title="${escapeHtml(`快捷补齐搭档部件「${up.partnerItem.name}」（${up.partnerItem.cost}g）`)}">补搭档 ${up.partnerItem.cost}g</button>`;
          rightActionHtml = `<div class="bl-shop-upgrade-actions-row">${buyPartnerBtnHtml}${statusSpanHtml}</div>`;
        } else {
          rightActionHtml = statusSpanHtml;
        }
      }

      const hookHtml = up.primaryHook
        ? `<span class="bl-shop-upgrade-hook" data-testid="upgrade-hook-${escapeHtml(up.itemId)}">${escapeHtml(up.primaryHook)}</span>`
        : '';

      return `<div class="bl-shop-upgrade-card${canQuickCraft ? ' bl-shop-upgrade-card--craftable' : ''}${up.isNextRecommended ? ' bl-shop-upgrade-card--next' : ''}">
        <button type="button" class="bl-shop-upgrade-main" data-action="select-item" data-item-id="${escapeHtml(up.itemId)}" data-testid="upgrade-card-${escapeHtml(up.itemId)}" title="查看 ${escapeHtml(up.item.name)} 合成路线">
          <div class="bl-shop-upgrade-icon">${renderItemIconSvg(up.item.iconShape, up.item.accentColor, up.item.tier)}</div>
          <div class="bl-shop-upgrade-mid">
            <div class="bl-shop-upgrade-title">
              <span>${escapeHtml(up.item.name)}</span>
              ${hookHtml}
              ${recStar}
              ${ownedWarnBadge}
              ${savedText}
              ${inPlaceBadge}
            </div>
            <div class="bl-shop-upgrade-partner">
              ${selfChip}
              <span class="bl-shop-formula-op">+</span>
              ${partnerChip}
              <span class="bl-shop-partner-fee">+ 差价 ${up.combineCost}g</span>
            </div>
          </div>
          <span class="bl-shop-upgrade-chevron" aria-hidden="true">›</span>
        </button>
        <div class="bl-shop-upgrade-right">
          <div class="bl-shop-price-group">
            ${origPrice}
            <span class="bl-shop-net-price${up.canAfford ? '' : ' bl-shop-net-price--short'}">${payPriceLabel}</span>
          </div>
          ${rightActionHtml}
        </div>
      </div>`;
    })
    .join('');

  let routeDemandHtml = '';
  if (routeDemand && routeDemand.totalRequiredCount > 0) {
    if (routeDemand.stillNeededCount > 0) {
      const targetText = routeDemand.targets
        .filter((t) => t.stillNeed > 0)
        .map((t) => `#${t.order} ${t.name}${t.stillNeed > 1 ? `×${t.stillNeed}` : ''}`)
        .join('、');
      routeDemandHtml = `<div class="bl-shop-basic-route-demand" data-testid="basic-route-demand">★ 当前路线尚需 ${routeDemand.stillNeededCount} 件：${escapeHtml(targetText)}</div>`;
    } else {
      routeDemandHtml = `<div class="bl-shop-basic-route-demand bl-shop-basic-route-demand--done" data-testid="basic-route-demand">✓ 当前路线所需「${escapeHtml(selectedItem.name)}」（共 ${routeDemand.totalRequiredCount} 件）已备齐，无需多买</div>`;
    }
  }

  const listClass =
    buildsInto.length >= 4
      ? 'bl-shop-upgrades-list bl-shop-upgrades-list--dense'
      : 'bl-shop-upgrades-list';

  return `<div class="bl-shop-upgrades-section" data-testid="builds-into">
    <div class="bl-shop-tree-label">
      <span>可合成去向（2 合 1 成品）</span>
      <span>共 ${buildsInto.length} 条路线</span>
    </div>
    ${routeDemandHtml}
    <div class="${listClass}">${cardsHtml}</div>
  </div>`;
}

/**
 * 渲染营市英雄推荐出装路线切换条 HTML（仅当当前英雄拥有 2 条及以上出装路线时输出，纯函数便于单测校验）。
 */
export function renderShopBuildPathsHtml(vm: ShopPanelViewModel): string {
  if (vm.buildPaths.length < 2 || !vm.activeBuildPath) {
    return '';
  }
  const active = vm.activeBuildPath;
  const pillsHtml = vm.buildPaths
    .map((path) => {
      const accent = sanitizeHexColor(path.accentColor);
      const classes = [
        'bl-shop-build-btn',
        path.isActive ? 'bl-shop-build-btn--active' : '',
        path.isDoctrineSynergy ? 'bl-shop-build-btn--synergy' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const synBadge = path.isDoctrineSynergy
        ? `<span class="bl-shop-build-syn" data-testid="shop-build-synergy-${escapeHtml(path.id)}" aria-label="契合已选军策">✦策</span>`
        : '';
      const synNote = path.isDoctrineSynergy
        ? ` | 契合当前军策：${path.matchedDoctrineLabels.join('、')}`
        : '';
      const statNote =
        path.statHighlights.length > 0
          ? ` | 满装加成：${path.statHighlights.join(' · ')}`
          : '';
      const swapNote =
        !path.isActive && path.swapInNames.length > 0
          ? ` | 换装差异：换入 ${path.swapInNames.join('、')}${path.swapOutNames.length > 0 ? `（替换 ${path.swapOutNames.join('、')}）` : ''}${path.sharedItemCount > 0 ? ` · 共用 ${path.sharedItemCount} 件` : ''}`
          : '';
      const remainNote =
        path.remainingItemCount > 0
          ? ` | 剩余 ${path.remainingItemCount} 件需净金 ${path.remainingTotalNetCost}g`
          : ' | 已满装成型';
      return `<button type="button" class="${classes}" style="--bl-build-accent:${accent}" data-action="select-build-path" data-build-path-btn="1" data-build-path-id="${escapeHtml(path.id)}" data-testid="shop-build-path-${escapeHtml(path.id)}" aria-pressed="${path.isActive ? 'true' : 'false'}" title="${escapeHtml(`${path.name}（${path.playstyleTag}）：${path.summary}${statNote}${swapNote}${remainNote}${synNote}`)}">
        <span class="bl-shop-build-name">${escapeHtml(path.name)}</span>
        <span class="bl-shop-build-tag">${escapeHtml(path.playstyleTag)}</span>
        ${synBadge}
      </button>`;
    })
    .join('');

  const altSynergyPath = !active.isDoctrineSynergy
    ? vm.buildPaths.find((p) => !p.isActive && p.isDoctrineSynergy) ?? null
    : null;
  const summaryPrefixHtml = active.isDoctrineSynergy
    ? `<span class="bl-shop-build-syn-chip" data-testid="shop-build-summary-synergy">✦ 契合·${escapeHtml(active.matchedDoctrineLabels.join(' / '))}</span>`
    : altSynergyPath
      ? `<span class="bl-shop-build-syn-chip bl-shop-build-syn-chip--hint" data-testid="shop-build-synergy-hint">「${escapeHtml(altSynergyPath.name)}」契合${escapeHtml(altSynergyPath.matchedDoctrineLabels.join(' / '))}</span>`
      : '';

  const nextOrder =
    active.nextItemId !== null ? active.itemIds.indexOf(active.nextItemId) + 1 : 0;
  const fullRemainSuffix =
    active.remainingItemCount > 0
      ? `｜整套剩余 ${active.remainingItemCount} 件共需净金 ${active.remainingTotalNetCost}g`
      : '';
  let nextAffordChipHtml = '';
  if (active.nextItemId !== null && active.nextItemName !== null) {
    const orderTag = nextOrder > 0 ? `#${nextOrder} ` : '';
    const netText =
      active.nextItemNetCost !== null ? `${active.nextItemNetCost}g` : '';
    if (active.nextItemCanBuy) {
      nextAffordChipHtml = `<button type="button" class="bl-shop-build-afford bl-shop-build-afford--ready" data-action="select-item" data-item-id="${escapeHtml(active.nextItemId)}" data-testid="shop-build-next-afford" title="${escapeHtml(`下件推荐成品「${active.nextItemName}」当前净价 ${netText}，点击立即聚焦购入/合成${fullRemainSuffix}`)}">★可购 ${escapeHtml(orderTag)}${escapeHtml(active.nextItemName)}${netText ? ` ${escapeHtml(netText)}` : ''}</button>`;
    } else if (active.nextItemBlockedByFullBag) {
      const blockedLabel =
        active.nextItemGoldShortfall > 0
          ? `下件 ${orderTag}满格·差 ${active.nextItemGoldShortfall}g`
          : `下件 ${orderTag}满格`;
      const blockedTip =
        active.nextItemGoldShortfall > 0
          ? vm.shopAccessible
            ? `下件推荐成品「${active.nextItemName}」净价 ${netText}，当前背包已满且无散件可折抵、同时还差 ${active.nextItemGoldShortfall}g，请先腾出格位并补齐金币${fullRemainSuffix}`
            : `下件推荐成品「${active.nextItemName}」净价 ${netText}，当前背包已满且无散件可折抵、同时还差 ${active.nextItemGoldShortfall}g，波次结束后需先腾格并补齐金币${fullRemainSuffix}`
          : vm.shopAccessible
            ? `下件推荐成品「${active.nextItemName}」金币已够（${netText}），但当前背包已满且无散件可折抵，请先腾出格位${fullRemainSuffix}`
            : `下件推荐成品「${active.nextItemName}」金币已够（${netText}），但当前背包已满且无散件可折抵，波次结束后需先腾出格位再购入${fullRemainSuffix}`;
      nextAffordChipHtml = `<button type="button" class="bl-shop-build-afford bl-shop-build-afford--blocked" data-action="select-item" data-item-id="${escapeHtml(active.nextItemId)}" data-testid="shop-build-next-afford" title="${escapeHtml(blockedTip)}">${escapeHtml(blockedLabel)}</button>`;
    } else if (active.nextItemGoldShortfall > 0) {
      nextAffordChipHtml = `<button type="button" class="bl-shop-build-afford bl-shop-build-afford--short" data-action="select-item" data-item-id="${escapeHtml(active.nextItemId)}" data-testid="shop-build-next-afford" title="${escapeHtml(`下件推荐成品「${active.nextItemName}」当前折抵后净价 ${netText}，还差 ${active.nextItemGoldShortfall}g；点击查看合成路线${fullRemainSuffix}`)}">下件 ${escapeHtml(orderTag)}差 ${active.nextItemGoldShortfall}g</button>`;
    } else if (active.nextItemCanAfford) {
      const blockedTip = `下件推荐成品「${active.nextItemName}」金币已够（${netText}），波次结束后即可立即购入${fullRemainSuffix}`;
      nextAffordChipHtml = `<button type="button" class="bl-shop-build-afford bl-shop-build-afford--blocked" data-action="select-item" data-item-id="${escapeHtml(active.nextItemId)}" data-testid="shop-build-next-afford" title="${escapeHtml(blockedTip)}">下件 ${escapeHtml(orderTag)}待备战</button>`;
    }
  }

  const progressBtnClass = active.nextItemCanBuy
    ? 'bl-shop-build-progress bl-shop-build-progress--jump bl-shop-build-progress--ready'
    : 'bl-shop-build-progress bl-shop-build-progress--jump';
  const progressTitle =
    active.nextItemId !== null && active.nextItemName !== null
      ? active.nextItemCanBuy && active.nextItemNetCost !== null
        ? `点击聚焦下件推荐成品：${active.nextItemName}（净价 ${active.nextItemNetCost}g，当前可立即购入）${fullRemainSuffix}`
        : active.nextItemBlockedByFullBag && active.nextItemNetCost !== null
          ? active.nextItemGoldShortfall > 0
            ? `点击聚焦下件推荐成品：${active.nextItemName}（净价 ${active.nextItemNetCost}g，背包已满需腾格且还差 ${active.nextItemGoldShortfall}g）${fullRemainSuffix}`
            : `点击聚焦下件推荐成品：${active.nextItemName}（净价 ${active.nextItemNetCost}g，背包已满需腾格）${fullRemainSuffix}`
          : active.nextItemGoldShortfall > 0 && active.nextItemNetCost !== null
            ? `点击聚焦下件推荐成品：${active.nextItemName}（净价 ${active.nextItemNetCost}g，还差 ${active.nextItemGoldShortfall}g）${fullRemainSuffix}`
            : `点击聚焦下件推荐成品：${active.nextItemName}${fullRemainSuffix}`
      : '当前出装路线已全部成型';

  const progressHtml =
    active.nextItemId !== null && active.nextItemName !== null
      ? `<button type="button" class="${progressBtnClass}" data-action="select-item" data-item-id="${escapeHtml(active.nextItemId)}" data-testid="shop-build-progress" title="${escapeHtml(progressTitle)}">已成型 ${active.ownedCount}/${active.totalCount} ▸</button>`
      : `<span class="bl-shop-build-progress bl-shop-build-progress--done" data-testid="shop-build-progress" title="当前出装路线已全部成型">已成型 ${active.ownedCount}/${active.totalCount} ✓</span>`;

  const steps = active.steps ?? [];
  const railHtml =
    steps.length > 0
      ? `<div class="bl-shop-build-rail" data-testid="shop-build-rail">${steps
          .map((step, idx) => {
            const statusModClass = `bl-shop-rail-step--${step.status.replace('_', '-')}`;
            const stepClasses = [
              'bl-shop-rail-step',
              statusModClass,
              step.isSelected ? 'is-selected' : '',
            ]
              .filter(Boolean)
              .join(' ');
            const statusText =
              step.status === 'owned'
                ? '✓已成'
                : step.status === 'next_ready'
                  ? '可合'
                  : `${step.netCost}g`;
            const dotsHtml =
              step.status !== 'owned' && step.totalComponentCount > 0
                ? `<span class="bl-shop-rail-dots" aria-hidden="true">${Array.from(
                    { length: step.totalComponentCount },
                    (_, dIdx) =>
                      `<span class="bl-shop-rail-dot${dIdx < step.ownedComponentCount ? ' bl-shop-rail-dot--owned' : ''}"></span>`,
                  ).join('')}</span>`
                : '';
            const stepTip =
              step.status === 'owned'
                ? `#${step.order} ${step.item.name}（已成型）· 点击查看详情`
                : step.status === 'next_ready'
                  ? `#${step.order} ${step.item.name}（净价 ${step.netCost}g，当前可立即合成）· 点击查看合成树`
                  : step.status === 'next_short'
                    ? `#${step.order} ${step.item.name}（净价 ${step.netCost}g，还差 ${step.goldShortfall}g，已有部件 ${step.ownedComponentCount}/${step.totalComponentCount}）· 点击查看合成树`
                    : step.status === 'next_blocked'
                      ? `#${step.order} ${step.item.name}（净价 ${step.netCost}g，当前受格位或营市状态限制）· 点击查看合成树`
                      : `#${step.order} ${step.item.name}（净价 ${step.netCost}g，已有部件 ${step.ownedComponentCount}/${step.totalComponentCount}）· 点击查看合成树`;
            const stepBtn = `<button type="button" class="${stepClasses}" data-action="select-item" data-item-id="${escapeHtml(step.itemId)}" data-rail-step="1" data-step-status="${step.status}" data-testid="shop-build-step-${step.order}" aria-pressed="${step.isSelected ? 'true' : 'false'}" title="${escapeHtml(stepTip)}">
              <span class="bl-shop-rail-top">
                <span class="bl-shop-rail-order">#${step.order}</span>
                <span class="bl-shop-rail-icon">${renderItemIconSvg(step.item.iconShape, step.item.accentColor, step.item.tier)}</span>
                <span class="bl-shop-rail-meta">
                  <span class="bl-shop-rail-status">${escapeHtml(statusText)}</span>
                  ${dotsHtml}
                </span>
              </span>
              <span class="bl-shop-rail-name">${escapeHtml(step.item.name)}</span>
            </button>`;
            const arrowHtml =
              idx < steps.length - 1
                ? `<span class="bl-shop-rail-arrow${step.status === 'owned' ? ' bl-shop-rail-arrow--lit' : ''}" aria-hidden="true">›</span>`
                : '';
            return `${stepBtn}${arrowHtml}`;
          })
          .join('')}</div>`
      : '';

  return `
    <div class="bl-shop-build-top">
      <span class="bl-shop-build-label">出装路线</span>
      <div class="bl-shop-build-pills" role="group" aria-label="英雄推荐出装路线切换">${pillsHtml}</div>
      ${progressHtml}
    </div>
    ${railHtml}
    <div class="bl-shop-build-summary" style="--bl-build-accent:${sanitizeHexColor(active.accentColor)}" data-testid="shop-build-summary">${nextAffordChipHtml}${summaryPrefixHtml}<span class="bl-shop-build-summary-text" title="${escapeHtml(active.summary)}">${escapeHtml(active.summary)}</span></div>
  `;
}

/**
 * 渲染营市右侧装备详情与 2 合 1 合成路线区 HTML（纯函数，便于单元测试直接校验合成公式与高亮）。
 */
export function renderShopDetailHtml(vm: ShopPanelViewModel): string {
  const detail = vm.selectedDetail;
  const item = detail.item;
  const accent = sanitizeHexColor(item.accentColor);
  const categoryLabel = CATEGORY_LABELS[item.category] ?? '装备';
  const tierBadge = detail.isFinished
    ? '<span class="bl-shop-badge bl-shop-badge--tier2">2阶 · 成品</span>'
    : '<span class="bl-shop-badge">1阶 · 基础件</span>';
  const recBadge = detail.isRecommended
    ? vm.buildPaths.length >= 2 && vm.activeBuildPath
      ? `<span class="bl-shop-badge bl-shop-badge--rec">★ 路线推荐 · ${escapeHtml(vm.activeBuildPath.name)}</span>`
      : '<span class="bl-shop-badge bl-shop-badge--rec">★ 英雄推荐</span>'
    : detail.altBuildPath !== null
      ? `<button type="button" class="bl-shop-badge bl-shop-badge--alt-path" style="--bl-alt-accent:${sanitizeHexColor(detail.altBuildPath.accentColor)}" data-action="select-build-path" data-build-path-id="${escapeHtml(detail.altBuildPath.id)}" data-testid="shop-detail-alt-path-btn" title="${escapeHtml(`属于备选路线「${detail.altBuildPath.name}」（${detail.altBuildPath.playstyleTag}）第 ${detail.altBuildPath.order} 件；点击立即切换至该路线`)}">◇ 备选·${escapeHtml(detail.altBuildPath.name)} ▸</button>`
      : '';
  const nextOrderIdx =
    vm.activeBuildPath && vm.activeBuildPath.nextItemId === detail.itemId
      ? vm.activeBuildPath.itemIds.indexOf(detail.itemId) + 1
      : 0;
  const nextBadge =
    nextOrderIdx > 0
      ? `<span class="bl-shop-badge bl-shop-badge--next" data-testid="shop-detail-next-badge">下件 #${nextOrderIdx}</span>`
      : '';
  const inPlaceInfo = resolveFullBagInPlaceCraftInfo(
    vm.usedSlots,
    vm.maxSlots,
    detail.isFinished,
    detail.savedGold,
    detail.resultingSlotCount,
  );
  const inPlaceBadge = inPlaceInfo
    ? `<span class="bl-shop-badge bl-shop-badge--inplace" data-testid="shop-detail-inplace-badge">${escapeHtml(inPlaceInfo.detailBadge)}</span>`
    : '';
  const savedBadge =
    detail.savedGold > 0
      ? `<span class="bl-shop-badge bl-shop-badge--saved">已折抵 ${detail.savedGold}g</span>`
      : '';
  const rebateBadge =
    detail.isFinished && vm.completedItemRebateGold > 0
      ? `<span class="bl-shop-badge bl-shop-badge--rebate" data-testid="shop-rebate-badge">军需返现 +${vm.completedItemRebateGold}g</span>`
      : '';
  const isDuplicateFinished = detail.isFinished && detail.ownedCount >= 1;
  const ownedBadge =
    detail.ownedCount > 0
      ? isDuplicateFinished
        ? `<span class="bl-shop-badge bl-shop-badge--owned-warn">背包持有 ×${detail.ownedCount} · 唯一被动不叠加</span>`
        : `<span class="bl-shop-badge">背包持有 ×${detail.ownedCount}</span>`
      : '';
  const origPrice =
    detail.savedGold > 0
      ? `<span class="bl-shop-orig-price">${detail.fullCost}g</span>`
      : '';
  const payTag =
    detail.savedGold > 0
      ? '<span class="bl-shop-detail-pay-tag">实付</span>'
      : '';

  const statsHtml = detail.statLabels
    .map((label) => `<span class="bl-shop-stat-chip">${escapeHtml(label)}</span>`)
    .join('');

  const passiveLive = isItemPassiveImplemented(item.passiveId);
  const passiveStatusTag = isDuplicateFinished
    ? '<span class="bl-shop-passive-status bl-shop-passive-status--warn">已持有 · 唯一被动不叠加</span>'
    : passiveLive
      ? '<span class="bl-shop-passive-status bl-shop-passive-status--live">实战生效</span>'
      : '<span class="bl-shop-passive-status bl-shop-passive-status--planned">属性生效 · 特效待实装</span>';
  const passiveUniqueTag =
    detail.isFinished && !isDuplicateFinished
      ? '<span class="bl-shop-passive-unique">唯一被动</span>'
      : '';
  const passiveBodyDesc = item.passiveDesc
    ? item.passiveDesc.replace(/^唯一被动[:：]\s*/, '')
    : '';
  const passiveBoxClass = isDuplicateFinished
    ? 'bl-shop-passive-box bl-shop-passive-box--warn'
    : 'bl-shop-passive-box';
  const passiveHtml =
    item.passiveName && item.passiveDesc
      ? `<div class="${passiveBoxClass}">
          <span class="bl-shop-passive-title">【${escapeHtml(item.passiveName)}】</span>
          ${passiveUniqueTag}
          ${passiveStatusTag}
          <span>${escapeHtml(passiveBodyDesc)}</span>
        </div>`
      : '';

  const middleSectionHtml = detail.recipeTree
    ? renderFinishedRecipeSectionHtml(detail.recipeTree, vm.usedSlots, vm.maxSlots)
    : renderBasicUpgradesSectionHtml(
        item,
        detail.buildsInto,
        vm.usedSlots,
        vm.maxSlots,
        detail.routeComponentDemand,
      );

  const isSelectedBootMoveSpeed = isBootMoveSpeedItem(item);
  const consumedSlotSet = new Set<number>();
  for (const slot of vm.inventorySlots) {
    if (slot.isConsumedBySelected) {
      consumedSlotSet.add(slot.slotIndex);
    }
  }
  const otherOwnedMobilityNames =
    isSelectedBootMoveSpeed && !isDuplicateFinished
      ? getConflictingBootMoveSpeedNames(vm.inventory, item, consumedSlotSet)
      : [];

  const hasMobilityConflict = otherOwnedMobilityNames.length > 0;
  let purchaseWarningHtml = '';
  if (isDuplicateFinished) {
    const passiveLabel = item.passiveName ? `【${item.passiveName}】` : '';
    const duplicateMsg = isSelectedBootMoveSpeed
      ? `已持有 ${item.name}：再次购买仅叠加非移速基础属性，行风草履派生移速与唯一被动${passiveLabel}均不叠加（避免白亏 ${item.combineCost}g 合成费）。`
      : `已持有 ${item.name}：再次购买仅叠加基础属性，唯一被动${passiveLabel}不会重复生效（避免白亏 ${item.combineCost}g 合成费）。`;
    purchaseWarningHtml = `<div class="bl-shop-dup-warning" data-testid="shop-dup-warning" role="note">${escapeHtml(duplicateMsg)}</div>`;
  } else if (hasMobilityConflict) {
    const mobilityNamesText = otherOwnedMobilityNames.join('、');
    const mobilityMsg = detail.isFinished
      ? `背包已有鞋履移速装（${mobilityNamesText}）：鞋履与烽火传令号的平铺移速及脱战移速均取最高值，不叠加。`
      : `背包已有鞋履移速装（${mobilityNamesText}）：鞋履与烽火传令号移速仅取最高值，不叠加。`;
    purchaseWarningHtml = `<div class="bl-shop-dup-warning" data-testid="shop-mobility-warning" role="note">${escapeHtml(mobilityMsg)}</div>`;
  }

  let primaryCtaLabel: string;
  if (detail.canBuy) {
    if (isDuplicateFinished && detail.savedGold > 0) {
      primaryCtaLabel = `仍要重复合成 · ${item.name}（实付差价 ${detail.netCost}g · 唯一被动不叠加）`;
    } else if (isDuplicateFinished) {
      primaryCtaLabel = `仍要重复购买 · ${item.name}（${detail.netCost}g · 唯一被动不叠加）`;
    } else if (hasMobilityConflict && detail.isFinished && detail.savedGold > 0) {
      primaryCtaLabel = `仍要合成 · ${item.name}（实付差价 ${detail.netCost}g · 移速不叠加）`;
    } else if (hasMobilityConflict) {
      primaryCtaLabel = `仍要购买 · ${item.name}（${detail.netCost}g · 移速不叠加）`;
    } else if (detail.isFinished && detail.savedGold > 0) {
      primaryCtaLabel = inPlaceInfo
        ? `一键合成 · ${item.name}（实付 ${detail.netCost}g · ${inPlaceInfo.ctaTag}）`
        : `一键合成 · ${item.name}（实付差价 ${detail.netCost}g · 已抵 ${detail.savedGold}g）`;
    } else if (detail.isFinished) {
      primaryCtaLabel = `一键购买 · ${item.name}（${detail.netCost}g）`;
    } else {
      primaryCtaLabel = `快捷购买 · ${item.name}（${detail.netCost}g）`;
    }
  } else if (
    detail.cannotBuyReason === 'shop_unavailable' &&
    detail.resultingSlotCount > vm.maxSlots
  ) {
    primaryCtaLabel =
      detail.goldShortfall > 0
        ? `${item.name} · 备战需腾格（满格且差 ${detail.goldShortfall}g）`
        : `${item.name} · 备战需先腾格（背包已满）`;
  } else if (
    detail.cannotBuyReason === 'shop_unavailable' &&
    detail.goldShortfall > 0
  ) {
    primaryCtaLabel =
      detail.isFinished && detail.savedGold > 0 && inPlaceInfo
        ? `${item.name} · 备战可买（还差 ${detail.goldShortfall}g · 可${inPlaceInfo.ctaTag}）`
        : `${item.name} · 备战可买（还差 ${detail.goldShortfall}g）`;
  } else if (
    detail.isFinished &&
    detail.savedGold > 0 &&
    detail.cannotBuyReason === 'insufficient_gold' &&
    detail.goldShortfall > 0
  ) {
    primaryCtaLabel = inPlaceInfo
      ? `${item.name} · 差 ${detail.goldShortfall}g（够钱可${inPlaceInfo.ctaTag}）`
      : `${item.name} · 实付差价 ${detail.netCost}g（还差 ${detail.goldShortfall}g）`;
  } else if (detail.cannotBuyReason === 'inventory_full' && detail.goldShortfall > 0) {
    primaryCtaLabel = `${item.name} · 背包已满（${vm.usedSlots}/${vm.maxSlots} · 另差 ${detail.goldShortfall}g）`;
  } else {
    primaryCtaLabel = `${item.name} · ${describeFailureReason(
      detail.cannotBuyReason,
      detail.goldShortfall,
    )}`;
  }

  const primaryCtaClass =
    detail.canBuy && (isDuplicateFinished || hasMobilityConflict)
      ? 'bl-shop-primary-cta bl-shop-primary-cta--warn'
      : 'bl-shop-primary-cta';

  return `
    <div class="bl-shop-detail-head">
      <div class="bl-shop-detail-emblem" style="--bl-item-accent:${accent}">
        ${renderItemIconSvg(item.iconShape, item.accentColor, item.tier)}
      </div>
      <div class="bl-shop-detail-identity">
        <div class="bl-shop-detail-title-row">
          <span class="bl-shop-detail-name">${escapeHtml(item.name)}</span>
          <div class="bl-shop-detail-price-box">
            ${origPrice}
            ${payTag}
            <span class="bl-shop-detail-net">${detail.netCost}g</span>
          </div>
        </div>
        <div class="bl-shop-detail-badges">
          ${tierBadge}
          <span class="bl-shop-badge">${escapeHtml(categoryLabel)}</span>
          ${recBadge}
          ${nextBadge}
          ${savedBadge}
          ${inPlaceBadge}
          ${rebateBadge}
          ${ownedBadge}
        </div>
      </div>
    </div>
    <div class="bl-shop-stats-row">${statsHtml}</div>
    ${passiveHtml}
    ${middleSectionHtml}
    ${purchaseWarningHtml}
    <button type="button" class="${primaryCtaClass}" data-action="buy-item" data-item-id="${escapeHtml(detail.itemId)}" data-testid="shop-buy-cta" aria-disabled="${detail.canBuy ? 'false' : 'true'}">
      ${escapeHtml(primaryCtaLabel)}
    </button>
  `;
}

export function renderShopInventoryBarHtml(vm: ShopPanelViewModel): string {
  const slotsHtml = vm.inventorySlots
    .map((slot) => {
      if (!slot.item || !slot.itemId) {
        return `<div class="bl-shop-inv-slot" data-testid="inv-slot-${slot.slotIndex}">
              <span class="bl-shop-inv-index">${slot.slotIndex + 1}</span>
              <span class="bl-shop-inv-empty">空槽</span>
            </div>`;
      }

      const slotClasses = [
        'bl-shop-inv-slot',
        'bl-shop-inv-slot--filled',
        slot.isSelected ? 'bl-shop-inv-slot--selected' : '',
        slot.isConsumedBySelected ? 'bl-shop-inv-slot--consumed' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const consumedBadge = `<span class="bl-shop-inv-consumed-tag" aria-hidden="${slot.isConsumedBySelected ? 'false' : 'true'}">折抵</span>`;
      let routeTagHtml = '';
      if (slot.routeRole) {
        let routeTagLabel = '';
        let routeTagClass = 'bl-shop-inv-route-tag';
        let routeTagTitle = '';
        const orderNum = slot.routeOrder ?? 0;
        const targetLabel = slot.routeTargetName ?? '';
        if (slot.routeRole === 'completed' && orderNum > 0) {
          routeTagLabel = `#${orderNum}✓`;
          routeTagClass += ' bl-shop-inv-route-tag--done';
          routeTagTitle = `当前路线第 ${orderNum} 件已成型：${targetLabel}`;
        } else if (slot.routeRole === 'feeds_next' && orderNum > 0) {
          if (slot.routeTargetCanCraftNow) {
            routeTagLabel = `可合#${orderNum}`;
            routeTagClass += ' bl-shop-inv-route-tag--craftable';
            routeTagTitle = `可立即合成当前路线下件 #${orderNum} ${targetLabel}`;
          } else {
            routeTagLabel = `→#${orderNum}`;
            routeTagClass += ' bl-shop-inv-route-tag--next';
            routeTagTitle = `用于合成当前路线下件 #${orderNum} ${targetLabel}`;
          }
        } else if (slot.routeRole === 'feeds_future' && orderNum > 0) {
          routeTagLabel = `→#${orderNum}`;
          routeTagClass += ' bl-shop-inv-route-tag--future';
          routeTagTitle = `用于合成当前路线后续件 #${orderNum} ${targetLabel}`;
        } else if (slot.routeRole === 'off_route') {
          routeTagLabel = '路线外';
          routeTagClass += ' bl-shop-inv-route-tag--off';
          routeTagTitle = '不在当前推荐路线剩余配方中（可查看其他合成去向或出售）';
        }
        if (routeTagLabel) {
          routeTagHtml = `<span class="${routeTagClass}" data-testid="inv-route-tag-${slot.slotIndex}" aria-hidden="${slot.isConsumedBySelected ? 'true' : 'false'}" title="${escapeHtml(routeTagTitle)}">${escapeHtml(routeTagLabel)}</span>`;
        }
      }
      const sellTitle = vm.shopAccessible
        ? `出售 ${slot.item.name}（返还 ${slot.sellValue}g）`
        : '当前不可开启营市（战斗中仅可预览）';

      return `<div class="${slotClasses}" data-slot-index="${slot.slotIndex}" data-testid="inv-slot-${slot.slotIndex}">
            <span class="bl-shop-inv-index">${slot.slotIndex + 1}</span>
            ${consumedBadge}
            ${routeTagHtml}
            <button type="button" class="bl-shop-inv-select" data-action="select-item" data-item-id="${escapeHtml(slot.itemId)}" data-testid="inv-select-${slot.slotIndex}" title="查看 ${escapeHtml(slot.item.name)}" aria-pressed="${slot.isSelected ? 'true' : 'false'}">
              <div class="bl-shop-inv-icon">${renderItemIconSvg(slot.item.iconShape, slot.item.accentColor, slot.item.tier)}</div>
              <span class="bl-shop-inv-name">${escapeHtml(slot.item.name)}</span>
            </button>
            <button type="button" class="bl-shop-inv-sell-btn" data-action="sell-slot" data-slot-index="${slot.slotIndex}" data-testid="inv-sell-${slot.slotIndex}" title="${escapeHtml(sellTitle)}" aria-disabled="${vm.shopAccessible ? 'false' : 'true'}">出售 +${slot.sellValue}g</button>
          </div>`;
    })
    .join('');

  const isFullBag = vm.usedSlots >= vm.maxSlots;
  const hasBasicInBag =
    isFullBag && vm.inventorySlots.some((slot) => slot.item?.tier === 1);
  let inventoryHint: string;
  if (isFullBag && hasBasicInBag) {
    inventoryHint = vm.shopAccessible
      ? `满格免急卖（出售仅返 ${SELL_REFUND_PERCENT}%）：点选散件或目标成品可直接原位合成（${vm.maxSlots}→${vm.maxSlots} / ${vm.maxSlots}→${vm.maxSlots - 1}）`
      : `背包已满（${vm.usedSlots}/${vm.maxSlots}）· 备战期可用散件直接原位合成，无需 ${SELL_REFUND_PERCENT}% 折价出售`;
  } else if (isFullBag) {
    inventoryHint = vm.shopAccessible
      ? `背包已满（${vm.usedSlots}/${vm.maxSlots} 全成品）· 若需换装可按 ${SELL_REFUND_PERCENT}% 原价快捷出售腾格`
      : `背包已满（${vm.usedSlots}/${vm.maxSlots} 全成品）· 备战期可按 ${SELL_REFUND_PERCENT}% 原价快捷出售腾格`;
  } else {
    inventoryHint = vm.shopAccessible
      ? `点击装备查看合成路线 · 快捷出售按 ${SELL_REFUND_PERCENT}% 原价返还`
      : `点击装备预览合成路线 · 备战期可按 ${SELL_REFUND_PERCENT}% 原价快捷出售`;
  }
  const inventoryHintClass =
    isFullBag && hasBasicInBag
      ? 'bl-shop-inventory-hint bl-shop-inventory-hint--inplace'
      : 'bl-shop-inventory-hint';

  return `
        <div class="bl-shop-inventory-head">
          <span class="bl-shop-inventory-title">随身装备栏（${vm.usedSlots} / ${vm.maxSlots}）</span>
          <span class="${inventoryHintClass}" data-testid="shop-inventory-hint">${inventoryHint}</span>
        </div>
        <div class="bl-shop-inventory-grid">${slotsHtml}</div>
      `;
}

/**
 * 计算切换分类页签后的选中装备：
 * 若原选中件仍在目标页签中则无缝保留，否则交由 buildShopPanelViewModel 自动聚焦目标页签的首选推荐/成品/基础件，
 * 避免切换分类后右侧详情滞留旧页签无关装备。
 */
export function resolveShopSelectionForFilter(
  vm: Pick<ShopPanelViewModel, 'selectedItemId' | 'recommendedItemIds'>,
  nextFilter: ShopFilter,
): ItemId | undefined {
  const prevDef = getItemDefinition(vm.selectedItemId);
  if (!prevDef) {
    return undefined;
  }
  const recommendedSet = new Set<string>(vm.recommendedItemIds);
  return matchesShopFilter(prevDef, nextFilter, recommendedSet)
    ? vm.selectedItemId
    : undefined;
}

/**
 * 挂载「烽火与星图」营市与 2 合 1 装备合成树组件（纯 TypeScript + DOM + 程序化 SVG，零第三方依赖）。
 */
export function mountShopPanel(
  container: HTMLElement,
  actions: ShopPanelActions,
): ShopPanelHandle {
  const root = document.createElement('div');
  root.className = 'bl-shop-root';
  root.innerHTML = `
    <section class="bl-shop-shell" data-testid="shop-panel" aria-label="烽垣营市与装备合成树">
      <header class="bl-shop-header" data-role="header"></header>
      <div class="bl-shop-status-banner" data-role="status-banner" style="display:none"></div>
      <div class="bl-shop-main">
        <div class="bl-shop-catalog-pane">
          <div class="bl-shop-build-bar" data-role="build-paths" data-testid="shop-build-paths" style="display:none"></div>
          <div class="bl-shop-filters" data-role="filters" role="tablist" aria-label="装备分类筛选"></div>
          <div class="bl-shop-catalog-scroll" data-role="catalog"></div>
        </div>
        <aside class="bl-shop-detail-pane" data-role="detail" aria-label="装备合成路线图"></aside>
      </div>
      <footer class="bl-shop-inventory-bar" data-role="inventory"></footer>
    </section>
  `;

  container.appendChild(root);

  const headerEl = root.querySelector<HTMLElement>('[data-role="header"]')!;
  const statusBannerEl = root.querySelector<HTMLElement>(
    '[data-role="status-banner"]',
  )!;
  const buildPathsEl = root.querySelector<HTMLElement>(
    '[data-role="build-paths"]',
  )!;
  const filtersEl = root.querySelector<HTMLElement>('[data-role="filters"]')!;
  const catalogEl = root.querySelector<HTMLElement>('[data-role="catalog"]')!;
  const detailEl = root.querySelector<HTMLElement>('[data-role="detail"]')!;
  const inventoryEl = root.querySelector<HTMLElement>(
    '[data-role="inventory"]',
  )!;

  let destroyed = false;
  let currentVm: ShopPanelViewModel | null = null;
  const selectedBuildPathByHero = new Map<string, string>();
  let lastHeaderKey = '';
  let lastBuildPathsKey = '';
  let lastBuildRailSelectedId: ItemId | null = null;
  let filtersRendered = false;
  let lastFilterTab: ShopFilter | null = null;
  let lastCatalogContentKey = '';
  let lastCatalogSelectedId: ItemId | null = null;
  let lastDetailKey = '';
  let lastInventoryContentKey = '';
  let lastInventorySelectedId: ItemId | null = null;
  let lastRenderedFilter: ShopFilter | null = null;
  let lastRenderedSelectedItemId: ItemId | null = null;

  interface CapturedShopFocus {
    readonly testId: string | null;
    readonly wasAriaDisabled: boolean;
  }

  function isElementInsideRoot(el: unknown): el is HTMLElement {
    if (!el || typeof el !== 'object' || typeof root.contains !== 'function') {
      return false;
    }
    return root.contains(el as Node);
  }

  function isAriaDisabledEl(el: HTMLElement | null | undefined): boolean {
    if (!el || typeof el.getAttribute !== 'function') {
      return false;
    }
    return el.getAttribute('aria-disabled') === 'true';
  }

  function captureShopFocus(): CapturedShopFocus | null {
    if (typeof document === 'undefined') {
      return null;
    }
    const active = document.activeElement;
    if (!isElementInsideRoot(active)) {
      return null;
    }
    let resolvedEl: HTMLElement | null = null;
    if (
      typeof active.dataset?.testid === 'string' &&
      active.dataset.testid.length > 0
    ) {
      resolvedEl = active;
    } else if (typeof active.closest === 'function') {
      const ancestor = active.closest<HTMLElement>('[data-testid]');
      if (ancestor && isElementInsideRoot(ancestor)) {
        resolvedEl = ancestor;
      }
    }
    const testId =
      resolvedEl &&
      typeof resolvedEl.dataset?.testid === 'string' &&
      resolvedEl.dataset.testid.length > 0
        ? resolvedEl.dataset.testid
        : null;
    return {
      testId,
      wasAriaDisabled: isAriaDisabledEl(resolvedEl ?? active),
    };
  }

  function isFocusableShopButton(el: HTMLElement): boolean {
    if (el.tagName?.toUpperCase() !== 'BUTTON') {
      return false;
    }
    if (
      Boolean((el as HTMLButtonElement).disabled) ||
      (typeof el.getAttribute === 'function' &&
        el.getAttribute('disabled') !== null)
    ) {
      return false;
    }
    return typeof el.focus === 'function';
  }

  function isEnabledShopButton(el: HTMLElement): boolean {
    return isFocusableShopButton(el) && !isAriaDisabledEl(el);
  }

  function findFocusableByTestId(
    candidates: readonly HTMLElement[],
    testId: string,
    requireEnabled = false,
  ): HTMLElement | null {
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      if (
        candidate.dataset?.testid === testId &&
        (requireEnabled
          ? isEnabledShopButton(candidate)
          : isFocusableShopButton(candidate))
      ) {
        return candidate;
      }
    }
    return null;
  }

  function restoreShopFocus(captured: CapturedShopFocus | null): void {
    if (!captured || typeof document === 'undefined') {
      return;
    }
    // 若原聚焦节点未被本次 innerHTML 替换移除，保持原焦点不变
    if (isElementInsideRoot(document.activeElement)) {
      return;
    }
    if (typeof root.querySelectorAll !== 'function') {
      return;
    }
    const candidates = Array.from(
      root.querySelectorAll<HTMLElement>('[data-testid]'),
    );
    let target: HTMLElement | null = null;

    // 1. 优先按原 data-testid 恢复；若原按钮原本可用但在重绘后失效（aria-disabled="true"），
    //    除主购买/合成按钮 shop-buy-cta 外走后续优雅回落，避免滞留于失效按钮上
    if (captured.testId) {
      const exact = findFocusableByTestId(candidates, captured.testId);
      if (
        exact &&
        (!isAriaDisabledEl(exact) ||
          captured.wasAriaDisabled ||
          captured.testId === 'shop-buy-cta')
      ) {
        target = exact;
      }
    }

    // 2. 已售槽位变空或出售按钮失效时：优先同槽位查看按钮 -> 相邻前槽 -> 首个可用非空槽位
    if (!target && captured.testId) {
      const invMatch = /^inv-(sell|select)-(\d+)$/.exec(captured.testId);
      if (invMatch) {
        const kind = invMatch[1]!;
        const prevIdx = Number(invMatch[2]!);
        if (kind === 'sell') {
          const sameSlotSell = findFocusableByTestId(
            candidates,
            `inv-sell-${prevIdx}`,
          );
          if (sameSlotSell && isAriaDisabledEl(sameSlotSell)) {
            target = findFocusableByTestId(
              candidates,
              `inv-select-${prevIdx}`,
              true,
            );
          }
        }
        if (!target) {
          for (let idx = prevIdx - 1; idx >= 0; idx -= 1) {
            target = findFocusableByTestId(
              candidates,
              `inv-${kind}-${idx}`,
              true,
            );
            if (target) {
              break;
            }
          }
        }
        if (!target) {
          for (let i = 0; i < candidates.length; i += 1) {
            const candidate = candidates[i]!;
            const tid = candidate.dataset?.testid;
            if (
              tid &&
              tid.startsWith(`inv-${kind}-`) &&
              isEnabledShopButton(candidate)
            ) {
              target = candidate;
              break;
            }
          }
        }
        if (!target && kind === 'sell') {
          for (let idx = prevIdx - 1; idx >= 0; idx -= 1) {
            target = findFocusableByTestId(
              candidates,
              `inv-select-${idx}`,
              true,
            );
            if (target) {
              break;
            }
          }
          if (!target) {
            for (let i = 0; i < candidates.length; i += 1) {
              const candidate = candidates[i]!;
              const tid = candidate.dataset?.testid;
              if (
                tid &&
                tid.startsWith('inv-select-') &&
                isEnabledShopButton(candidate)
              ) {
                target = candidate;
                break;
              }
            }
          }
        }
      }
    }

    // 3. 回落至主购买/合成按钮
    if (!target) {
      target = findFocusableByTestId(candidates, 'shop-buy-cta');
    }

    // 4. 若无主按钮，回落至首个非空背包槽位按钮（优先可用）
    if (!target) {
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        const tid = candidate.dataset?.testid;
        if (
          tid &&
          (tid.startsWith('inv-select-') || tid.startsWith('inv-sell-')) &&
          isEnabledShopButton(candidate)
        ) {
          target = candidate;
          break;
        }
      }
    }
    if (!target) {
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        const tid = candidate.dataset?.testid;
        if (
          tid &&
          (tid.startsWith('inv-select-') || tid.startsWith('inv-sell-')) &&
          isFocusableShopButton(candidate)
        ) {
          target = candidate;
          break;
        }
      }
    }

    // 5. 最终兜底至营市内任意可聚焦按钮（优先可用）
    if (!target) {
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        if (isEnabledShopButton(candidate)) {
          target = candidate;
          break;
        }
      }
    }
    if (!target) {
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        if (isFocusableShopButton(candidate)) {
          target = candidate;
          break;
        }
      }
    }

    if (target && document.activeElement !== target) {
      target.focus({ preventScroll: true });
    }
  }

  function render(vm: ShopPanelViewModel): void {
    const capturedFocus = captureShopFocus();
    const headerKey = `${vm.heroId ?? ''}|${vm.gold}|${vm.interest.nextWaveInterest}|${vm.interest.maxInterest}|${vm.interest.interestPerStep}|${vm.interest.interestMult ?? 1}|${vm.interest.filledPips}/${vm.interest.totalPips}|${vm.interest.goldToNextStep}|${vm.interest.hintText}|${Boolean(actions.onClose)}`;
    if (headerKey !== lastHeaderKey) {
      lastHeaderKey = headerKey;
      const heroPill =
        vm.heroName !== null
          ? `<span class="bl-shop-hero-pill" style="--bl-shop-hero-accent:${sanitizeHexColor(vm.heroColor ?? DEFAULT_ACCENT_COLOR)}">${escapeHtml(vm.heroName)}${vm.heroTitle ? ` · ${escapeHtml(vm.heroTitle)}` : ''}</span>`
          : '';

      let pipsHtml = '';
      for (let i = 0; i < vm.interest.totalPips; i += 1) {
        pipsHtml += `<span class="bl-shop-interest-pip${i < vm.interest.filledPips ? ' bl-shop-interest-pip--lit' : ''}"></span>`;
      }

      const closeBtn = actions.onClose
        ? '<button type="button" class="bl-shop-close-btn" data-action="close-shop" data-testid="shop-close-btn" aria-label="关闭营市">关闭</button>'
        : '';

      const multSuffix =
        vm.interest.interestMult !== undefined && vm.interest.interestMult !== 1
          ? ` ×${Number(vm.interest.interestMult.toFixed(2))}`
          : '';
      headerEl.innerHTML = `
        <div class="bl-shop-brand">
          <div class="bl-shop-emblem">${renderShopEmblemSvg()}</div>
          <div class="bl-shop-title-group">
            <div class="bl-shop-title-row">
              <span class="bl-shop-title">烽垣营市</span>
              ${heroPill}
            </div>
            <span class="bl-shop-subtitle">2 合 1 星图锻造 · 已有基础件自动折抵净价 · 双击快捷购入</span>
          </div>
        </div>
        <div class="bl-shop-economy-cluster">
          <div class="bl-shop-gold-box" data-testid="shop-gold">
            <span class="bl-shop-gold-label">持金</span>
            <span class="bl-shop-gold-value">${vm.gold}g</span>
          </div>
          <div class="bl-shop-interest-box${vm.interest.isCapped ? ' bl-shop-interest-box--capped' : ''}" data-testid="shop-interest">
            <div class="bl-shop-interest-top">
              <span class="bl-shop-interest-rate">下波备战利息 +${vm.interest.nextWaveInterest}g / +${vm.interest.maxInterest}g</span>
              <div class="bl-shop-interest-pips">${pipsHtml}</div>
            </div>
            <div class="bl-shop-interest-track">
              <div class="bl-shop-interest-fill" style="width:${vm.interest.progressToNextStepPct}%"></div>
            </div>
            <div class="bl-shop-interest-meta">
              <span>每满 ${vm.interest.stepGold}g 获 +${vm.interest.interestPerStep}g${multSuffix}</span>
              <span>${escapeHtml(vm.interest.hintText)}</span>
            </div>
          </div>
          ${closeBtn}
        </div>
      `;
    }

    if (!vm.shopAccessible) {
      statusBannerEl.style.display = 'block';
      statusBannerEl.textContent =
        '当前处于非营市可交易状态：仍可预览 2 合 1 合成路线与净价，但暂时不可买卖。';
    } else {
      statusBannerEl.style.display = 'none';
    }

    const invKey = vm.inventory.join(',');
    const hasMultiBuildPaths = vm.buildPaths.length >= 2 && vm.activeBuildPath !== null;
    const buildPathsKey = hasMultiBuildPaths
      ? `${vm.heroId ?? ''}|${vm.activeBuildPathId ?? ''}|${vm.gold}|${vm.shopAccessible ? 1 : 0}|${invKey}|${vm.buildPaths.map((p) => `${p.id}:${p.ownedCount}:${p.nextItemId ?? ''}:${p.matchedDoctrineIds.join('+')}`).join(',')}`
      : 'none';
    if (buildPathsKey !== lastBuildPathsKey) {
      lastBuildPathsKey = buildPathsKey;
      lastBuildRailSelectedId = hasMultiBuildPaths ? vm.selectedItemId : null;
      if (hasMultiBuildPaths) {
        buildPathsEl.style.display = '';
        buildPathsEl.innerHTML = renderShopBuildPathsHtml(vm);
      } else {
        buildPathsEl.style.display = 'none';
        buildPathsEl.innerHTML = '';
      }
    } else if (hasMultiBuildPaths && lastBuildRailSelectedId !== vm.selectedItemId) {
      lastBuildRailSelectedId = vm.selectedItemId;
      if (typeof buildPathsEl.querySelectorAll === 'function') {
        const stepBtns = buildPathsEl.querySelectorAll<HTMLElement>('[data-rail-step="1"]');
        for (let i = 0; i < stepBtns.length; i += 1) {
          const stepBtn = stepBtns[i]!;
          const isSelected = stepBtn.dataset.itemId === vm.selectedItemId;
          stepBtn.classList?.toggle('is-selected', isSelected);
          stepBtn.setAttribute?.('aria-pressed', isSelected ? 'true' : 'false');
        }
      }
    }

    if (!filtersRendered) {
      filtersRendered = true;
      lastFilterTab = vm.filter;
      filtersEl.innerHTML = SHOP_FILTERS.map((entry) => {
        const active = entry.id === vm.filter;
        return `<button type="button" role="tab" class="bl-shop-filter-btn${active ? ' bl-shop-filter-btn--active' : ''}" data-action="set-filter" data-filter-tab="1" data-filter="${entry.id}" data-testid="shop-filter-${entry.id}" aria-selected="${active ? 'true' : 'false'}" tabindex="${active ? '0' : '-1'}">${escapeHtml(entry.label)}</button>`;
      }).join('');
    } else if (lastFilterTab !== vm.filter) {
      lastFilterTab = vm.filter;
      if (typeof filtersEl.querySelectorAll === 'function') {
        const tabs = filtersEl.querySelectorAll<HTMLElement>('[data-filter-tab="1"]');
        for (let i = 0; i < tabs.length; i += 1) {
          const tab = tabs[i]!;
          const active = tab.dataset.filter === vm.filter;
          tab.classList?.toggle('bl-shop-filter-btn--active', active);
          tab.setAttribute?.('aria-selected', active ? 'true' : 'false');
          tab.setAttribute?.('tabindex', active ? '0' : '-1');
        }
      }
    }

    const catalogContentKey = `${vm.filter}|${vm.heroId ?? ''}|${vm.activeBuildPathId ?? ''}|${vm.gold}|${vm.shopAccessible}|${invKey}`;
    if (catalogContentKey !== lastCatalogContentKey) {
      lastCatalogContentKey = catalogContentKey;
      lastCatalogSelectedId = vm.selectedItemId;
      if (vm.filteredItems.length === 0) {
        catalogEl.innerHTML = `
          <div class="bl-shop-empty-state">
            <span>当前筛选下暂无装备${vm.filter === 'recommended' && vm.heroId === null ? '（未指定英雄）' : ''}。</span>
            <button type="button" class="bl-shop-filter-btn bl-shop-filter-btn--active" data-action="set-filter" data-filter="all" data-testid="shop-empty-reset-filter">切换至全部装备</button>
          </div>
        `;
      } else {
        const finishedGroup = vm.filteredItems.filter((e) => e.isFinished);
        const basicGroup = vm.filteredItems.filter((e) => e.isBasic);
        const sections: string[] = [];
        if (finishedGroup.length > 0) {
          sections.push(`
            <div>
              <div class="bl-shop-group-title">
                <span>成品装备（2 合 1）</span>
                <span>${finishedGroup.length} 件</span>
              </div>
              <div class="bl-shop-grid">${finishedGroup.map((entry) => renderCatalogCardHtml(entry, { usedSlots: vm.usedSlots, maxSlots: vm.maxSlots })).join('')}</div>
            </div>
          `);
        }
        if (basicGroup.length > 0) {
          sections.push(`
            <div>
              <div class="bl-shop-group-title">
                <span>基础部件（1 阶）</span>
                <span>${basicGroup.length} 件</span>
              </div>
              <div class="bl-shop-grid">${basicGroup.map((entry) => renderCatalogCardHtml(entry, { usedSlots: vm.usedSlots, maxSlots: vm.maxSlots })).join('')}</div>
            </div>
          `);
        }
        catalogEl.innerHTML = sections.join('');
      }
      if (lastRenderedFilter !== vm.filter) {
        lastRenderedFilter = vm.filter;
        catalogEl.scrollTop = 0;
      }
    } else if (lastCatalogSelectedId !== vm.selectedItemId) {
      lastCatalogSelectedId = vm.selectedItemId;
      if (typeof catalogEl.querySelectorAll === 'function') {
        const entryById = new Map<string, ShopCatalogItemViewModel>(
          vm.filteredItems.map((entry) => [entry.itemId, entry]),
        );
        const cards = catalogEl.querySelectorAll<HTMLElement>('[data-catalog-card="1"]');
        for (let i = 0; i < cards.length; i += 1) {
          const card = cards[i]!;
          const itemId = card.dataset.itemId;
          const entryVm = itemId !== undefined ? entryById.get(itemId) : undefined;
          const isSelected = itemId === vm.selectedItemId;
          const isUpgradeLink = Boolean(entryVm?.isUpgradeTargetForSelected);
          const isCompLink = Boolean(entryVm?.isComponentOfSelected);
          card.classList?.toggle('bl-shop-item-card--selected', isSelected);
          card.classList?.toggle('bl-shop-item-card--upgrade-link', isUpgradeLink);
          card.classList?.toggle('bl-shop-item-card--comp-link', isCompLink);
          card.setAttribute?.('aria-pressed', isSelected ? 'true' : 'false');
          const linkBadge = card.querySelector?.<HTMLElement>('[data-link-badge="1"]');
          if (linkBadge) {
            linkBadge.classList?.toggle('bl-shop-link-badge--upgrade', isUpgradeLink);
            linkBadge.classList?.toggle('bl-shop-link-badge--comp', isCompLink);
            linkBadge.setAttribute?.(
              'aria-hidden',
              isUpgradeLink || isCompLink ? 'false' : 'true',
            );
            linkBadge.textContent = isUpgradeLink
              ? '可合成'
              : isCompLink
                ? '所需散件'
                : '';
          }
        }
      }
    }

    const detailKey = `${vm.selectedItemId}|${vm.heroId ?? ''}|${vm.activeBuildPathId ?? ''}|${vm.gold}|${vm.shopAccessible}|${vm.completedItemRebateGold}|${invKey}`;
    if (detailKey !== lastDetailKey) {
      lastDetailKey = detailKey;
      detailEl.innerHTML = renderShopDetailHtml(vm);
      if (lastRenderedSelectedItemId !== vm.selectedItemId) {
        lastRenderedSelectedItemId = vm.selectedItemId;
        detailEl.scrollTop = 0;
      }
    }

    const inventoryContentKey = `${invKey}|${vm.shopAccessible}|${vm.activeBuildPathId ?? ''}|${vm.gold}`;
    if (inventoryContentKey !== lastInventoryContentKey) {
      lastInventoryContentKey = inventoryContentKey;
      lastInventorySelectedId = vm.selectedItemId;
      inventoryEl.innerHTML = renderShopInventoryBarHtml(vm);
    } else if (lastInventorySelectedId !== vm.selectedItemId) {
      lastInventorySelectedId = vm.selectedItemId;
      if (typeof inventoryEl.querySelectorAll === 'function') {
        const slotEls = inventoryEl.querySelectorAll<HTMLElement>('.bl-shop-inv-slot[data-slot-index]');
        for (let i = 0; i < slotEls.length; i += 1) {
          const slotEl = slotEls[i]!;
          const slotIndex = Number(slotEl.dataset.slotIndex);
          const slotVm = vm.inventorySlots[slotIndex];
          if (!slotVm || !slotVm.item) {
            continue;
          }
          slotEl.classList?.toggle('bl-shop-inv-slot--selected', slotVm.isSelected);
          slotEl.classList?.toggle('bl-shop-inv-slot--consumed', slotVm.isConsumedBySelected);
          const consumedTag = slotEl.querySelector?.<HTMLElement>('.bl-shop-inv-consumed-tag');
          consumedTag?.setAttribute?.('aria-hidden', slotVm.isConsumedBySelected ? 'false' : 'true');
          const routeTag = slotEl.querySelector?.<HTMLElement>('.bl-shop-inv-route-tag');
          routeTag?.setAttribute?.('aria-hidden', slotVm.isConsumedBySelected ? 'true' : 'false');
          const selectBtn = slotEl.querySelector?.<HTMLElement>('.bl-shop-inv-select');
          selectBtn?.setAttribute?.('aria-pressed', slotVm.isSelected ? 'true' : 'false');
        }
      }
    }

    restoreShopFocus(capturedFocus);
  }

  function selectItem(itemId: ItemId): void {
    if (destroyed) {
      return;
    }
    if (getItemDefinition(itemId) === undefined) {
      return;
    }
    if (currentVm) {
      currentVm = buildShopPanelViewModel({
        heroId: currentVm.heroId,
        gold: currentVm.gold,
        inventory: currentVm.inventory,
        selectedItemId: itemId,
        filter: currentVm.filter,
        shopAccessible: currentVm.shopAccessible,
        buildPathId: currentVm.activeBuildPathId,
        activeDoctrines: currentVm.activeDoctrines,
        waveInterestMult: currentVm.interest.interestMult,
      });
      render(currentVm);
    }
    actions.onSelectItem?.(itemId);
  }

  function setFilter(filter: ShopFilter): void {
    if (destroyed) {
      return;
    }
    const nextFilter = sanitizeFilter(filter);
    let autoSelectedItemId: ItemId | null = null;
    if (currentVm) {
      const prevSelectedId = currentVm.selectedItemId;
      const preservedId = resolveShopSelectionForFilter(currentVm, nextFilter);
      currentVm = buildShopPanelViewModel({
        heroId: currentVm.heroId,
        gold: currentVm.gold,
        inventory: currentVm.inventory,
        ...(preservedId !== undefined ? { selectedItemId: preservedId } : {}),
        filter: nextFilter,
        shopAccessible: currentVm.shopAccessible,
        buildPathId: currentVm.activeBuildPathId,
        activeDoctrines: currentVm.activeDoctrines,
        waveInterestMult: currentVm.interest.interestMult,
      });
      if (
        currentVm.filteredItems.length > 0 &&
        currentVm.selectedItemId !== prevSelectedId
      ) {
        autoSelectedItemId = currentVm.selectedItemId;
      }
      render(currentVm);
    }
    if (autoSelectedItemId !== null) {
      actions.onSelectItem?.(autoSelectedItemId);
    }
    actions.onFilterChange?.(nextFilter);
  }

  function setBuildPath(buildPathId: string): void {
    if (destroyed || !currentVm || currentVm.heroId === null) {
      return;
    }
    const targetPath = currentVm.buildPaths.find((p) => p.id === buildPathId);
    if (!targetPath) {
      return;
    }
    selectedBuildPathByHero.set(currentVm.heroId, targetPath.id);
    const prevSelectedId = currentVm.selectedItemId;
    const preserveSelection =
      currentVm.filter !== 'recommended' ||
      targetPath.itemIds.includes(prevSelectedId);
    currentVm = buildShopPanelViewModel({
      heroId: currentVm.heroId,
      gold: currentVm.gold,
      inventory: currentVm.inventory,
      ...(preserveSelection ? { selectedItemId: prevSelectedId } : {}),
      filter: currentVm.filter,
      shopAccessible: currentVm.shopAccessible,
      buildPathId: targetPath.id,
      activeDoctrines: currentVm.activeDoctrines,
      waveInterestMult: currentVm.interest.interestMult,
    });
    const autoSelectedItemId =
      currentVm.selectedItemId !== prevSelectedId
        ? currentVm.selectedItemId
        : null;
    render(currentVm);
    if (autoSelectedItemId !== null) {
      actions.onSelectItem?.(autoSelectedItemId);
    }
    actions.onSelectBuildPath?.(targetPath.id);
  }

  function handleClick(event: Event): void {
    if (destroyed) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const actionEl = target.closest<HTMLElement>('[data-action]');
    if (!actionEl) {
      return;
    }

    const action = actionEl.dataset.action;
    switch (action) {
      case 'set-filter': {
        const filterVal = actionEl.dataset.filter;
        if (filterVal) {
          setFilter(sanitizeFilter(filterVal));
        }
        break;
      }
      case 'select-build-path': {
        const pathId = actionEl.dataset.buildPathId;
        if (pathId) {
          setBuildPath(pathId);
        }
        break;
      }
      case 'select-item': {
        const itemId = actionEl.dataset.itemId;
        if (itemId && getItemDefinition(itemId) !== undefined) {
          selectItem(itemId as ItemId);
        }
        break;
      }
      case 'buy-item': {
        if (!currentVm || !currentVm.selectedDetail.canBuy) {
          return;
        }
        const itemId = actionEl.dataset.itemId;
        if (itemId && itemId === currentVm.selectedDetail.itemId) {
          actions.onBuyItem(itemId as ItemId);
        }
        break;
      }
      case 'quick-buy-component': {
        if (!currentVm || !currentVm.recipeTree) {
          return;
        }
        const slotPosRaw = Number(actionEl.dataset.slotPos);
        const node = currentVm.recipeTree.components[slotPosRaw];
        if (node && !node.owned && node.canQuickBuy) {
          actions.onBuyItem(node.itemId);
        }
        break;
      }
      case 'quick-craft-upgrade': {
        if (!currentVm || !currentVm.shopAccessible) {
          return;
        }
        const itemId = actionEl.dataset.itemId;
        if (!itemId) {
          return;
        }
        const upgrade = currentVm.buildsInto.find((u) => u.itemId === itemId);
        if (
          upgrade &&
          upgrade.canBuy &&
          upgrade.ownedCount === 0 &&
          !upgrade.hasMobilityConflict
        ) {
          actions.onBuyItem(upgrade.itemId);
        }
        break;
      }
      case 'quick-buy-upgrade-partner': {
        if (!currentVm || !currentVm.shopAccessible) {
          return;
        }
        const partnerId = actionEl.dataset.itemId;
        if (!partnerId) {
          return;
        }
        const upgradeId = actionEl.dataset.upgradeId;
        const matchedUpgrade = currentVm.buildsInto.find(
          (u) =>
            u.partnerId === partnerId &&
            (upgradeId === undefined || u.itemId === upgradeId) &&
            !u.canQuickCraft &&
            u.selfOwned &&
            !u.partnerOwned &&
            u.partnerCanQuickBuy &&
            u.ownedCount === 0 &&
            !u.hasMobilityConflict,
        );
        if (matchedUpgrade) {
          actions.onBuyItem(matchedUpgrade.partnerId);
        }
        break;
      }
      case 'sell-slot': {
        if (!currentVm || !currentVm.shopAccessible) {
          return;
        }
        const slotIndex = Number(actionEl.dataset.slotIndex);
        if (
          Number.isInteger(slotIndex) &&
          slotIndex >= 0 &&
          slotIndex < currentVm.inventorySlots.length &&
          currentVm.inventorySlots[slotIndex]?.item !== null
        ) {
          actions.onSellItem(slotIndex);
        }
        break;
      }
      case 'close-shop': {
        actions.onClose?.();
        break;
      }
    }
  }

  function handleDoubleClick(event: Event): void {
    if (destroyed || !currentVm) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const actionEl = target.closest<HTMLElement>('[data-action]');
    if (
      !actionEl ||
      actionEl.dataset.action !== 'select-item' ||
      actionEl.dataset.catalogCard !== '1'
    ) {
      return;
    }
    const itemId = actionEl.dataset.itemId;
    if (itemId && canQuickBuyCatalogEntry(currentVm, itemId)) {
      actions.onBuyItem(itemId as ItemId);
    }
  }

  function handleKeyDown(event: Event): void {
    if (destroyed) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const actionEl = target.closest<HTMLElement>('[data-action]');
    if (!actionEl) {
      return;
    }
    const key = (event as KeyboardEvent).key;
    if (
      actionEl.dataset.action === 'select-build-path' &&
      actionEl.dataset.buildPathBtn === '1' &&
      currentVm &&
      currentVm.buildPaths.length >= 2
    ) {
      const currentPathId = actionEl.dataset.buildPathId;
      const currentIdx = currentVm.buildPaths.findIndex(
        (p) => p.id === currentPathId,
      );
      if (currentIdx < 0) {
        return;
      }
      let nextIdx = -1;
      if (key === 'ArrowRight') {
        nextIdx = (currentIdx + 1) % currentVm.buildPaths.length;
      } else if (key === 'ArrowLeft') {
        nextIdx =
          (currentIdx - 1 + currentVm.buildPaths.length) %
          currentVm.buildPaths.length;
      } else if (key === 'Home') {
        nextIdx = 0;
      } else if (key === 'End') {
        nextIdx = currentVm.buildPaths.length - 1;
      } else {
        return;
      }
      (event as KeyboardEvent).preventDefault?.();
      const nextPathId = currentVm.buildPaths[nextIdx]!.id;
      setBuildPath(nextPathId);
      if (typeof buildPathsEl.querySelectorAll === 'function') {
        const btns = buildPathsEl.querySelectorAll<HTMLElement>(
          '[data-build-path-btn="1"]',
        );
        for (let i = 0; i < btns.length; i += 1) {
          const btn = btns[i]!;
          if (btn.dataset.buildPathId === nextPathId) {
            btn.focus?.();
            break;
          }
        }
      }
      return;
    }
    if (
      actionEl.dataset.action !== 'set-filter' ||
      actionEl.dataset.filterTab !== '1'
    ) {
      return;
    }
    const currentFilter = actionEl.dataset.filter;
    const currentIdx = SHOP_FILTERS.findIndex((entry) => entry.id === currentFilter);
    if (currentIdx < 0) {
      return;
    }
    let nextIdx = -1;
    if (key === 'ArrowRight') {
      nextIdx = (currentIdx + 1) % SHOP_FILTERS.length;
    } else if (key === 'ArrowLeft') {
      nextIdx = (currentIdx - 1 + SHOP_FILTERS.length) % SHOP_FILTERS.length;
    } else if (key === 'Home') {
      nextIdx = 0;
    } else if (key === 'End') {
      nextIdx = SHOP_FILTERS.length - 1;
    } else {
      return;
    }

    (event as KeyboardEvent).preventDefault?.();
    const nextFilter = SHOP_FILTERS[nextIdx]!.id;
    setFilter(nextFilter);
    if (typeof filtersEl.querySelectorAll === 'function') {
      const tabs = filtersEl.querySelectorAll<HTMLElement>('[data-filter-tab="1"]');
      for (let i = 0; i < tabs.length; i += 1) {
        const tab = tabs[i]!;
        if (tab.dataset.filter === nextFilter) {
          tab.focus?.();
          break;
        }
      }
    }
  }

  root.addEventListener('click', handleClick);
  root.addEventListener('dblclick', handleDoubleClick);
  root.addEventListener('keydown', handleKeyDown);

  return {
    update(vm: ShopPanelViewModel): void {
      if (destroyed) {
        return;
      }
      let effectiveVm = vm;
      if (vm.heroId !== null && vm.activeBuildPathId !== null) {
        if (vm.buildPathExplicit) {
          selectedBuildPathByHero.set(vm.heroId, vm.activeBuildPathId);
        } else {
          const rememberedPathId = selectedBuildPathByHero.get(vm.heroId);
          const rememberedPath = rememberedPathId
            ? vm.buildPaths.find((p) => p.id === rememberedPathId)
            : undefined;
          if (rememberedPath && rememberedPath.id !== vm.activeBuildPathId) {
            const defaultFirstItem = vm.buildPaths[0]?.itemIds[0];
            const isStaleDefaultSelection =
              vm.filter === 'recommended' &&
              defaultFirstItem !== undefined &&
              vm.selectedItemId === defaultFirstItem &&
              !rememberedPath.itemIds.includes(vm.selectedItemId);
            effectiveVm = buildShopPanelViewModel({
              heroId: vm.heroId,
              gold: vm.gold,
              inventory: vm.inventory,
              ...(isStaleDefaultSelection ? {} : { selectedItemId: vm.selectedItemId }),
              filter: vm.filter,
              shopAccessible: vm.shopAccessible,
              buildPathId: rememberedPath.id,
              activeDoctrines: vm.activeDoctrines,
              waveInterestMult: vm.interest.interestMult,
            });
          }
        }
      }
      currentVm = effectiveVm;
      render(effectiveVm);
    },
    selectItem,
    setFilter,
    setBuildPath,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      currentVm = null;
      selectedBuildPathByHero.clear();
      root.removeEventListener('click', handleClick);
      root.removeEventListener('dblclick', handleDoubleClick);
      root.removeEventListener('keydown', handleKeyDown);
      root.remove();
    },
  };
}
