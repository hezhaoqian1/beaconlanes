import { getItemDefinition } from '../../data/items';
import {
  MAX_INVENTORY_SLOTS,
  type EconomyState,
  type ItemDefinition,
} from '../../data/types';

export { MAX_INVENTORY_SLOTS };

export const SELL_REFUND_PERCENT = 70;
export const SELL_REFUND_RATE = SELL_REFUND_PERCENT / 100;

export type PurchaseFailureReason =
  | 'unknown_item'
  | 'shop_unavailable'
  | 'inventory_full'
  | 'insufficient_gold';

export type SellFailureReason =
  | 'shop_unavailable'
  | 'invalid_slot'
  | 'unknown_item';

export interface PurchaseOptions {
  readonly shopAccessible?: boolean;
}

export interface ItemPurchaseQuote {
  readonly itemId: string;
  readonly canBuy: boolean;
  readonly reason?: PurchaseFailureReason;
  readonly netCost: number;
  readonly consumedSlots: readonly number[];
  readonly consumedItemIds: readonly string[];
  readonly resultingSlotCount: number;
}

export interface PurchaseResult {
  readonly ok: boolean;
  readonly economy: EconomyState;
  readonly netCost: number;
  readonly consumedSlots: readonly number[];
  readonly consumedItemIds: readonly string[];
  readonly reason?: PurchaseFailureReason;
}

export interface SellResult {
  readonly ok: boolean;
  readonly economy: EconomyState;
  readonly soldItemId?: string;
  readonly refund: number;
  readonly reason?: SellFailureReason;
}

export interface CraftingComponentStatus {
  readonly item: ItemDefinition;
  readonly owned: boolean;
  readonly matchedSlotIndex: number | null;
  readonly cost: number;
}

export interface CraftingTreeView {
  readonly target: ItemDefinition;
  readonly components: readonly CraftingComponentStatus[];
  readonly ownedCount: number;
  readonly totalComponents: number;
  readonly combineCost: number;
  readonly netCost: number;
  readonly canBuyNow: boolean;
  readonly reason?: PurchaseFailureReason;
  readonly resultingSlotCount: number;
}

interface RecipeMatchSummary {
  readonly components: readonly CraftingComponentStatus[];
  readonly consumedSlots: readonly number[];
  readonly consumedItemIds: readonly string[];
  readonly netCost: number;
}

function matchRecipeComponents(
  inventory: readonly string[],
  item: ItemDefinition,
): RecipeMatchSummary {
  const usedSlots = new Set<number>();
  const components: CraftingComponentStatus[] = [];
  const consumedSlots: number[] = [];
  const consumedItemIds: string[] = [];
  let consumedValue = 0;

  for (const reqId of item.recipe) {
    const reqDef = getItemDefinition(reqId);
    let matchedSlotIndex: number | null = null;

    for (let i = 0; i < inventory.length; i += 1) {
      if (inventory[i] === reqId && !usedSlots.has(i)) {
        matchedSlotIndex = i;
        usedSlots.add(i);
        break;
      }
    }

    const owned = matchedSlotIndex !== null;
    const componentCost = reqDef ? reqDef.cost : 0;

    if (owned && matchedSlotIndex !== null) {
      consumedSlots.push(matchedSlotIndex);
      consumedItemIds.push(reqId);
      consumedValue += componentCost;
    }

    if (reqDef) {
      components.push({
        item: reqDef,
        owned,
        matchedSlotIndex,
        cost: componentCost,
      });
    }
  }

  return {
    components,
    consumedSlots,
    consumedItemIds,
    netCost: Math.max(0, item.cost - consumedValue),
  };
}

export function getItemSellValue(itemOrId: ItemDefinition | string): number {
  const item =
    typeof itemOrId === 'string' ? getItemDefinition(itemOrId) : itemOrId;
  if (!item || !Number.isFinite(item.cost) || item.cost <= 0) {
    return 0;
  }
  return Math.floor((item.cost * SELL_REFUND_PERCENT) / 100);
}

function buildPurchaseQuote(
  economy: EconomyState,
  item: ItemDefinition,
  match: RecipeMatchSummary,
  options?: PurchaseOptions,
): ItemPurchaseQuote {
  const resultingSlotCount =
    economy.inventory.length - match.consumedSlots.length + 1;
  const shopAccessible = options?.shopAccessible ?? true;

  if (!shopAccessible) {
    return {
      itemId: item.id,
      canBuy: false,
      reason: 'shop_unavailable',
      netCost: match.netCost,
      consumedSlots: match.consumedSlots,
      consumedItemIds: match.consumedItemIds,
      resultingSlotCount,
    };
  }

  if (resultingSlotCount > MAX_INVENTORY_SLOTS) {
    return {
      itemId: item.id,
      canBuy: false,
      reason: 'inventory_full',
      netCost: match.netCost,
      consumedSlots: match.consumedSlots,
      consumedItemIds: match.consumedItemIds,
      resultingSlotCount,
    };
  }

  if (!Number.isFinite(economy.gold) || economy.gold < match.netCost) {
    return {
      itemId: item.id,
      canBuy: false,
      reason: 'insufficient_gold',
      netCost: match.netCost,
      consumedSlots: match.consumedSlots,
      consumedItemIds: match.consumedItemIds,
      resultingSlotCount,
    };
  }

  return {
    itemId: item.id,
    canBuy: true,
    netCost: match.netCost,
    consumedSlots: match.consumedSlots,
    consumedItemIds: match.consumedItemIds,
    resultingSlotCount,
  };
}

export function quoteItemPurchase(
  economy: EconomyState,
  itemId: string,
  options?: PurchaseOptions,
): ItemPurchaseQuote {
  const item = getItemDefinition(itemId);
  if (!item) {
    return {
      itemId,
      canBuy: false,
      reason: 'unknown_item',
      netCost: 0,
      consumedSlots: [],
      consumedItemIds: [],
      resultingSlotCount: economy.inventory.length,
    };
  }

  const match = matchRecipeComponents(economy.inventory, item);
  return buildPurchaseQuote(economy, item, match, options);
}

export function buyItem(
  economy: EconomyState,
  itemId: string,
  options?: PurchaseOptions,
): PurchaseResult {
  const quote = quoteItemPurchase(economy, itemId, options);
  if (!quote.canBuy) {
    const failedResult: PurchaseResult =
      quote.reason !== undefined
        ? {
            ok: false,
            economy,
            netCost: 0,
            consumedSlots: [],
            consumedItemIds: [],
            reason: quote.reason,
          }
        : {
            ok: false,
            economy,
            netCost: 0,
            consumedSlots: [],
            consumedItemIds: [],
          };
    return failedResult;
  }

  const consumedSlotSet = new Set<number>(quote.consumedSlots);
  const nextInventory: string[] = [];
  for (let i = 0; i < economy.inventory.length; i += 1) {
    const existingId = economy.inventory[i];
    if (existingId !== undefined && !consumedSlotSet.has(i)) {
      nextInventory.push(existingId);
    }
  }
  nextInventory.push(quote.itemId);

  const baseSpent = Number.isFinite(economy.totalSpent) ? economy.totalSpent : 0;
  const nextEconomy: EconomyState = {
    gold: economy.gold - quote.netCost,
    totalEarned: economy.totalEarned,
    totalSpent: baseSpent + quote.netCost,
    lastInterest: economy.lastInterest,
    inventory: nextInventory,
  };

  return {
    ok: true,
    economy: nextEconomy,
    netCost: quote.netCost,
    consumedSlots: quote.consumedSlots,
    consumedItemIds: quote.consumedItemIds,
  };
}

export function sellItem(
  economy: EconomyState,
  slotIndex: number,
  options?: PurchaseOptions,
): SellResult {
  const shopAccessible = options?.shopAccessible ?? true;
  if (!shopAccessible) {
    return {
      ok: false,
      economy,
      refund: 0,
      reason: 'shop_unavailable',
    };
  }

  if (
    !Number.isInteger(slotIndex) ||
    slotIndex < 0 ||
    slotIndex >= economy.inventory.length
  ) {
    return {
      ok: false,
      economy,
      refund: 0,
      reason: 'invalid_slot',
    };
  }

  const itemId = economy.inventory[slotIndex];
  const item = itemId !== undefined ? getItemDefinition(itemId) : undefined;
  if (!item) {
    return {
      ok: false,
      economy,
      refund: 0,
      reason: 'unknown_item',
    };
  }

  const refund = getItemSellValue(item);
  const baseGold = Number.isFinite(economy.gold) ? economy.gold : 0;
  const nextInventory: string[] = [];
  for (let i = 0; i < economy.inventory.length; i += 1) {
    const existingId = economy.inventory[i];
    if (existingId !== undefined && i !== slotIndex) {
      nextInventory.push(existingId);
    }
  }

  const nextEconomy: EconomyState = {
    gold: baseGold + refund,
    totalEarned: economy.totalEarned,
    totalSpent: economy.totalSpent,
    lastInterest: economy.lastInterest,
    inventory: nextInventory,
  };

  return {
    ok: true,
    economy: nextEconomy,
    soldItemId: item.id,
    refund,
  };
}

export function getCraftingTreeView(
  economy: EconomyState,
  itemId: string,
  options?: PurchaseOptions,
): CraftingTreeView | undefined {
  const item = getItemDefinition(itemId);
  if (!item) {
    return undefined;
  }

  const match = matchRecipeComponents(economy.inventory, item);
  const quote = buildPurchaseQuote(economy, item, match, options);
  const ownedCount = match.components.filter((comp) => comp.owned).length;

  const baseView = {
    target: item,
    components: match.components,
    ownedCount,
    totalComponents: match.components.length,
    combineCost: item.combineCost,
    netCost: quote.netCost,
    canBuyNow: quote.canBuy,
    resultingSlotCount: quote.resultingSlotCount,
  };

  if (quote.reason !== undefined) {
    return {
      ...baseView,
      reason: quote.reason,
    };
  }

  return baseView;
}
