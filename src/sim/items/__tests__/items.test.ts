import { describe, expect, it } from 'vitest';
import { HERO_LIST } from '../../../data/heroes';
import {
  BASIC_ITEMS,
  FINISHED_ITEMS,
  ITEM_LIST,
  ITEM_MAP,
  getItemDefinition,
  getItemsByCategory,
  getUpgradesFromItem,
  isBootMoveSpeedItem,
} from '../../../data/items';
import type { HeroDefinition, ItemCategory } from '../../../data/types';
import {
  ASTRAL_AMPLIFY_MULTIPLIER,
  BEAST_BOUNTY_GOLD,
  MAX_ARMOR_PEN,
  MAX_ATTACK_SPEED,
  MAX_CDR,
  MAX_INVENTORY_SLOTS,
  MAX_MAGIC_PEN,
  MAX_OMNIVAMP,
  MAX_TENACITY,
  RAPID_MARCH_OUT_OF_COMBAT_SECONDS,
  STARTING_GOLD,
  applyPrepInterest,
  awardGold,
  buyItem,
  calculateKillGold,
  calculatePrepInterest,
  calculateTowerSurvivalBonus,
  computeEffectiveCooldown,
  computeHeroStats,
  computeMitigatedDamage,
  createEconomyState,
  getCraftingTreeView,
  getItemSellValue,
  quoteItemPurchase,
  sellItem,
} from '../index';

function isBrightDangerRed(hex: string): boolean {
  const clean = hex.slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return r >= 200 && g <= 105 && b <= 95;
}

const TEST_HERO: Pick<HeroDefinition, 'baseStats' | 'growthStats'> = {
  baseStats: {
    maxHp: 600,
    maxMana: 320,
    hpRegen: 6,
    manaRegen: 4,
    attackDamage: 58,
    abilityPower: 0,
    armor: 30,
    magicResist: 25,
    attackSpeed: 0.75,
    attackRange: 175,
    moveSpeed: 330,
    radius: 22,
  },
  growthStats: {
    maxHp: 85,
    maxMana: 40,
    hpRegen: 0.8,
    manaRegen: 0.5,
    attackDamage: 4,
    abilityPower: 2,
    armor: 3.5,
    magicResist: 2,
    attackSpeed: 0.03,
  },
};

describe('Item Catalog (24 original items)', () => {
  it('contains strictly 24 items: 8 basic (tier 1) and 16 finished (tier 2)', () => {
    expect(ITEM_LIST).toHaveLength(24);
    expect(BASIC_ITEMS).toHaveLength(8);
    expect(FINISHED_ITEMS).toHaveLength(16);

    const ids = new Set(ITEM_LIST.map((item) => item.id));
    const names = new Set(ITEM_LIST.map((item) => item.name));
    const shapes = new Set(ITEM_LIST.map((item) => item.iconShape));
    const accentColors = new Set(
      ITEM_LIST.map((item) => item.accentColor.toUpperCase()),
    );
    expect(ids.size).toBe(24);
    expect(names.size).toBe(24);
    expect(shapes.size).toBe(24);
    expect(accentColors.size).toBe(24);

    expect(Object.isFrozen(BASIC_ITEMS)).toBe(true);
    expect(Object.isFrozen(FINISHED_ITEMS)).toBe(true);
    expect(Object.isFrozen(ITEM_LIST)).toBe(true);
    expect(Object.isFrozen(ITEM_MAP)).toBe(true);

    for (const item of ITEM_LIST) {
      expect(ITEM_MAP[item.id]).toBe(item);
      expect(getItemDefinition(item.id)).toBe(item);
      expect(Object.isFrozen(item)).toBe(true);
      expect(Object.isFrozen(item.recipe)).toBe(true);
      expect(Object.isFrozen(item.stats)).toBe(true);
      expect(item.cost).toBeGreaterThan(0);
      expect(item.accentColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(isBrightDangerRed(item.accentColor)).toBe(false);
    }

    // Every basic item upgrades into at least one finished item
    for (const basic of BASIC_ITEMS) {
      expect(getUpgradesFromItem(basic.id).length).toBeGreaterThanOrEqual(1);
    }
  });

  it('enforces valid acyclic 2-to-1 recipes and exact cost = sum(recipe) + combineCost', () => {
    for (const basic of BASIC_ITEMS) {
      expect(basic.tier).toBe(1);
      expect(basic.recipe).toHaveLength(0);
      expect(basic.combineCost).toBe(0);
    }

    const passiveIds = new Set<string>();
    for (const finished of FINISHED_ITEMS) {
      expect(finished.tier).toBe(2);
      expect(finished.recipe).toHaveLength(2);
      expect(finished.combineCost).toBeGreaterThan(0);

      let componentSum = 0;
      for (const componentId of finished.recipe) {
        const component = getItemDefinition(componentId);
        expect(component).toBeDefined();
        expect(component?.tier).toBe(1);
        componentSum += component?.cost ?? 0;
      }

      expect(componentSum + finished.combineCost).toBe(finished.cost);
      // Every finished item must preserve or exceed every numeric stat contributed by its basic components
      const requiredStats: Record<string, number> = {};
      for (const componentId of finished.recipe) {
        const component = getItemDefinition(componentId);
        if (component) {
          for (const [statKey, val] of Object.entries(component.stats)) {
            if (typeof val === 'number') {
              requiredStats[statKey] = (requiredStats[statKey] ?? 0) + val;
            }
          }
        }
      }
      for (const [statKey, minVal] of Object.entries(requiredStats)) {
        const actualVal = (finished.stats as Record<string, number | undefined>)[statKey] ?? 0;
        expect(
          actualVal,
          `finished item ${finished.id} must not regress component stat ${statKey}`,
        ).toBeGreaterThanOrEqual(minVal - 1e-9);
      }
      expect(finished.passiveId).toBeTruthy();
      expect(finished.passiveName).toBeTruthy();
      expect(finished.passiveDesc).toBeTruthy();
      expect(finished.passiveDesc).toContain('唯一被动');
      if (finished.passiveId) {
        passiveIds.add(finished.passiveId);
      }
    }
    expect(passiveIds.size).toBe(16);

    // Explicit DFS cycle check across the entire item recipe graph
    const visitState = new Map<string, 'visiting' | 'visited'>();
    const hasCycle = (id: string): boolean => {
      const state = visitState.get(id);
      if (state === 'visiting') {
        return true;
      }
      if (state === 'visited') {
        return false;
      }
      visitState.set(id, 'visiting');
      const def = getItemDefinition(id);
      if (def) {
        for (const depId of def.recipe) {
          if (hasCycle(depId)) {
            return true;
          }
        }
      }
      visitState.set(id, 'visited');
      return false;
    };

    for (const item of ITEM_LIST) {
      expect(hasCycle(item.id)).toBe(false);
    }
  });

  it('supports lookup helpers safely without prototype pollution or duplicate upgrades', () => {
    expect(getItemDefinition('nonexistent_item')).toBeUndefined();
    expect(getItemDefinition('toString')).toBeUndefined();
    expect(getItemDefinition('constructor')).toBeUndefined();
    expect(getItemDefinition('__proto__')).toBeUndefined();
    expect(getUpgradesFromItem('toString')).toEqual([]);
    expect(getUpgradesFromItem('__proto__')).toEqual([]);

    const categories: readonly ItemCategory[] = [
      'attack',
      'magic',
      'defense',
      'mobility',
      'utility',
    ];
    const categorizedTotal = categories.reduce(
      (sum, cat) => sum + getItemsByCategory(cat).length,
      0,
    );
    expect(categorizedTotal).toBe(24);

    // Duplicate-component recipes should not cause duplicate upgrade entries
    const ironBladeUpgrades = getUpgradesFromItem('iron_blade').map(
      (item) => item.id,
    );
    expect(ironBladeUpgrades).toEqual([
      'breaker_greatsword',
      'gale_recurve',
      'crimson_cleaver',
    ]);

    const starShardUpgrades = getUpgradesFromItem('star_shard').map(
      (item) => item.id,
    );
    expect(starShardUpgrades).toEqual([
      'astral_scepter',
      'void_prism',
      'chronicle_codex',
    ]);

    expect(getUpgradesFromItem('unknown_id')).toEqual([]);
    expect(getUpgradesFromItem('breaker_greatsword')).toEqual([]);
  });
});

describe('Shop & Crafting Logic', () => {
  it('discounts duplicate-component recipes accurately when holding 0, 1, or 2 copies', () => {
    // breaker_greatsword: 1200g = iron_blade (300) + iron_blade (300) + combine (600)
    const eco0 = createEconomyState(2000);
    const quote0 = quoteItemPurchase(eco0, 'breaker_greatsword');
    expect(quote0.canBuy).toBe(true);
    expect(quote0.netCost).toBe(1200);
    expect(quote0.consumedSlots).toEqual([]);
    expect(quote0.consumedItemIds).toEqual([]);
    expect(quote0.resultingSlotCount).toBe(1);

    // Holding 1 iron_blade -> only discounts 1 copy (1200 - 300 = 900)
    const eco1 = {
      ...createEconomyState(2000),
      inventory: ['wind_boots', 'iron_blade'],
    };
    const quote1 = quoteItemPurchase(eco1, 'breaker_greatsword');
    expect(quote1.canBuy).toBe(true);
    expect(quote1.netCost).toBe(900);
    expect(quote1.consumedSlots).toEqual([1]);
    expect(quote1.consumedItemIds).toEqual(['iron_blade']);
    expect(quote1.resultingSlotCount).toBe(2);

    const buy1 = buyItem(eco1, 'breaker_greatsword');
    expect(buy1.ok).toBe(true);
    expect(buy1.netCost).toBe(900);
    expect(buy1.economy.gold).toBe(1100);
    expect(buy1.economy.totalSpent).toBe(900);
    expect(buy1.economy.inventory).toEqual([
      'wind_boots',
      'breaker_greatsword',
    ]);
    // Original state untouched
    expect(eco1.inventory).toEqual(['wind_boots', 'iron_blade']);
    expect(eco1.gold).toBe(2000);

    // Holding 2 iron_blades interleaved -> discounts both (1200 - 600 = 600)
    const eco2 = {
      ...createEconomyState(2000),
      inventory: ['wind_boots', 'iron_blade', 'oak_buckler', 'iron_blade'],
    };
    const buy2 = buyItem(eco2, 'breaker_greatsword');
    expect(buy2.ok).toBe(true);
    expect(buy2.netCost).toBe(600);
    expect(buy2.consumedSlots).toEqual([1, 3]);
    expect(buy2.consumedItemIds).toEqual(['iron_blade', 'iron_blade']);
    expect(buy2.economy.gold).toBe(1400);
    expect(buy2.economy.inventory).toEqual([
      'wind_boots',
      'oak_buckler',
      'breaker_greatsword',
    ]);

    // Holding 3 copies of iron_blade consumes only 2 and preserves the 3rd
    const eco3 = {
      ...createEconomyState(2000),
      inventory: ['iron_blade', 'iron_blade', 'iron_blade'],
    };
    const buy3 = buyItem(eco3, 'breaker_greatsword');
    expect(buy3.ok).toBe(true);
    expect(buy3.netCost).toBe(600);
    expect(buy3.consumedSlots).toEqual([0, 1]);
    expect(buy3.consumedItemIds).toEqual(['iron_blade', 'iron_blade']);
    expect(buy3.economy.inventory).toEqual(['iron_blade', 'breaker_greatsword']);

    // Reversed inventory component order matches both components accurately
    const ecoReversed = {
      ...createEconomyState(2000),
      inventory: ['mana_bell', 'oak_buckler'],
    };
    const buyReversed = buyItem(ecoReversed, 'warden_mantle');
    expect(buyReversed.ok).toBe(true);
    expect(buyReversed.netCost).toBe(470);
    expect(buyReversed.consumedSlots).toEqual([1, 0]);
    expect(buyReversed.consumedItemIds).toEqual(['oak_buckler', 'mana_bell']);
    expect(buyReversed.economy.inventory).toEqual(['warden_mantle']);
  });

  it('handles full 6-slot inventory: rejects basic or unrelated items, allows crafting with owned components', () => {
    const fullWithOneBlade = {
      ...createEconomyState(2000),
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
    };
    expect(fullWithOneBlade.inventory).toHaveLength(MAX_INVENTORY_SLOTS);

    // Buying a basic item must fail
    const basicFail = buyItem(fullWithOneBlade, 'wind_boots');
    expect(basicFail.ok).toBe(false);
    expect(basicFail.reason).toBe('inventory_full');
    expect(basicFail.economy).toBe(fullWithOneBlade);

    // Buying a finished item with 0 matching components in bag must fail
    const unrelatedFail = buyItem(fullWithOneBlade, 'astral_scepter');
    expect(unrelatedFail.ok).toBe(false);
    expect(unrelatedFail.reason).toBe('inventory_full');
    expect(unrelatedFail.economy).toBe(fullWithOneBlade);

    // Buying breaker_greatsword consumes 1 iron_blade -> 6 - 1 + 1 = 6 slots -> allowed!
    const upgradeFromOne = buyItem(fullWithOneBlade, 'breaker_greatsword');
    expect(upgradeFromOne.ok).toBe(true);
    expect(upgradeFromOne.netCost).toBe(900);
    expect(upgradeFromOne.economy.inventory).toHaveLength(6);
    expect(upgradeFromOne.economy.inventory).toContain('breaker_greatsword');

    // Buying breaker_greatsword when 2 blades are in a 6-slot bag shrinks bag from 6 to 5
    const fullWithTwoBlades = {
      ...createEconomyState(2000),
      inventory: [
        'iron_blade',
        'oak_buckler',
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
    };
    const upgradeFromTwo = buyItem(fullWithTwoBlades, 'breaker_greatsword');
    expect(upgradeFromTwo.ok).toBe(true);
    expect(upgradeFromTwo.netCost).toBe(600);
    expect(upgradeFromTwo.economy.inventory).toHaveLength(5);
    expect(upgradeFromTwo.economy.gold).toBe(1400);

    // Full bag with matching component but insufficient gold -> insufficient_gold, not inventory_full
    const brokeWithComponent = {
      ...fullWithOneBlade,
      gold: 899,
    };
    const brokeUpgrade = buyItem(brokeWithComponent, 'breaker_greatsword');
    expect(brokeUpgrade.ok).toBe(false);
    expect(brokeUpgrade.reason).toBe('insufficient_gold');
    expect(brokeUpgrade.economy).toBe(brokeWithComponent);
  });

  it('causes zero state corruption on failed purchases, shop lockouts, and invalid sells', () => {
    const start = createEconomyState(250);
    const snapshot = { ...start, inventory: [...start.inventory] };

    const tooExpensive = buyItem(start, 'iron_blade');
    expect(tooExpensive.ok).toBe(false);
    expect(tooExpensive.reason).toBe('insufficient_gold');
    expect(tooExpensive.netCost).toBe(0);
    expect(tooExpensive.consumedSlots).toEqual([]);
    expect(tooExpensive.consumedItemIds).toEqual([]);
    expect(tooExpensive.economy).toEqual(snapshot);

    // Failed upgrade with an owned component must report 0 netCost and [] consumed items/slots
    const brokeUpgradeWithOwned = {
      ...createEconomyState(100),
      inventory: ['iron_blade'],
    };
    const failedUpgrade = buyItem(brokeUpgradeWithOwned, 'breaker_greatsword');
    expect(failedUpgrade.ok).toBe(false);
    expect(failedUpgrade.reason).toBe('insufficient_gold');
    expect(failedUpgrade.netCost).toBe(0);
    expect(failedUpgrade.consumedSlots).toEqual([]);
    expect(failedUpgrade.consumedItemIds).toEqual([]);
    expect(failedUpgrade.economy).toBe(brokeUpgradeWithOwned);

    const closedUpgrade = buyItem(
      { ...createEconomyState(5000), inventory: ['iron_blade'] },
      'breaker_greatsword',
      { shopAccessible: false },
    );
    expect(closedUpgrade.ok).toBe(false);
    expect(closedUpgrade.reason).toBe('shop_unavailable');
    expect(closedUpgrade.netCost).toBe(0);
    expect(closedUpgrade.consumedSlots).toEqual([]);
    expect(closedUpgrade.consumedItemIds).toEqual([]);

    const unknownRes = buyItem(createEconomyState(5000), 'mystery_sword');
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.reason).toBe('unknown_item');
    expect(unknownRes.netCost).toBe(0);
    expect(unknownRes.consumedSlots).toEqual([]);
    expect(unknownRes.consumedItemIds).toEqual([]);

    const protoBuy = buyItem(createEconomyState(5000), '__proto__');
    expect(protoBuy.ok).toBe(false);
    expect(protoBuy.reason).toBe('unknown_item');

    const closedShop = buyItem(createEconomyState(5000), 'iron_blade', {
      shopAccessible: false,
    });
    expect(closedShop.ok).toBe(false);
    expect(closedShop.reason).toBe('shop_unavailable');
    expect(closedShop.netCost).toBe(0);
    expect(closedShop.economy.gold).toBe(5000);
    expect(closedShop.economy.inventory).toEqual([]);

    // Exact gold buy succeeds and drops gold to 0
    const exactBuy = buyItem(createEconomyState(300), 'iron_blade');
    expect(exactBuy.ok).toBe(true);
    expect(exactBuy.economy.gold).toBe(0);
    expect(exactBuy.economy.inventory).toEqual(['iron_blade']);

    // Selling refunds exact 70% (including 350 -> 245 without IEEE-754 floor drift)
    expect(getItemSellValue('iron_blade')).toBe(210);
    expect(getItemSellValue('ember_fang')).toBe(245);
    expect(getItemSellValue('gale_recurve')).toBe(805);
    expect(getItemSellValue('breaker_greatsword')).toBe(840);
    expect(getItemSellValue('nonexistent_item')).toBe(0);

    const withTwoItems = {
      ...createEconomyState(100),
      inventory: ['ember_fang', 'breaker_greatsword'],
    };
    const sold0 = sellItem(withTwoItems, 0);
    expect(sold0.ok).toBe(true);
    expect(sold0.soldItemId).toBe('ember_fang');
    expect(sold0.refund).toBe(245);
    expect(sold0.economy.gold).toBe(345);
    expect(sold0.economy.inventory).toEqual(['breaker_greatsword']);
    // Original economy unchanged
    expect(withTwoItems.inventory).toEqual([
      'ember_fang',
      'breaker_greatsword',
    ]);

    // Invalid slot indices & closed shop sell
    for (const badSlot of [-1, 2, 99, 0.5, Number.NaN]) {
      const badSell = sellItem(withTwoItems, badSlot);
      expect(badSell.ok).toBe(false);
      expect(badSell.reason).toBe('invalid_slot');
      expect(badSell.refund).toBe(0);
      expect(badSell.economy).toBe(withTwoItems);
    }

    const closedSell = sellItem(withTwoItems, 0, { shopAccessible: false });
    expect(closedSell.ok).toBe(false);
    expect(closedSell.reason).toBe('shop_unavailable');
    expect(closedSell.economy).toBe(withTwoItems);

    // Corrupted/unknown item id in inventory rejects sell with zero side effects
    const corruptBag = {
      ...createEconomyState(300),
      inventory: ['nonexistent_relic'],
    };
    const corruptSell = sellItem(corruptBag, 0);
    expect(corruptSell.ok).toBe(false);
    expect(corruptSell.reason).toBe('unknown_item');
    expect(corruptSell.refund).toBe(0);
    expect(corruptSell.economy).toBe(corruptBag);
  });

  it('produces an accurate crafting tree view for duplicate and mixed recipes', () => {
    expect(
      getCraftingTreeView(createEconomyState(), 'unknown_item'),
    ).toBeUndefined();
    expect(
      getCraftingTreeView(createEconomyState(), '__proto__'),
    ).toBeUndefined();

    const ecoWithOneBlade = {
      ...createEconomyState(900),
      inventory: ['wind_boots', 'iron_blade'],
    };
    const tree = getCraftingTreeView(ecoWithOneBlade, 'breaker_greatsword');
    expect(tree).toBeDefined();
    expect(tree?.target.id).toBe('breaker_greatsword');
    expect(tree?.totalComponents).toBe(2);
    expect(tree?.ownedCount).toBe(1);
    expect(tree?.combineCost).toBe(600);
    expect(tree?.netCost).toBe(900);
    expect(tree?.canBuyNow).toBe(true);
    expect(tree?.components[0]?.owned).toBe(true);
    expect(tree?.components[0]?.matchedSlotIndex).toBe(1);
    expect(tree?.components[1]?.owned).toBe(false);
    expect(tree?.components[1]?.matchedSlotIndex).toBeNull();

    const ecoWithTwoBlades = {
      ...createEconomyState(500),
      inventory: ['iron_blade', 'wind_boots', 'iron_blade'],
    };
    const tree2 = getCraftingTreeView(ecoWithTwoBlades, 'breaker_greatsword');
    expect(tree2?.ownedCount).toBe(2);
    expect(tree2?.netCost).toBe(600);
    expect(tree2?.canBuyNow).toBe(false);
    expect(tree2?.reason).toBe('insufficient_gold');
    expect(tree2?.components[0]?.matchedSlotIndex).toBe(0);
    expect(tree2?.components[1]?.matchedSlotIndex).toBe(2);

    // Full 6-slot bag: crafting tree reflects craftability with vs without owned component
    const fullBag = {
      ...createEconomyState(2000),
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
    };
    const fullCanCraft = getCraftingTreeView(fullBag, 'breaker_greatsword');
    expect(fullCanCraft?.canBuyNow).toBe(true);
    expect(fullCanCraft?.resultingSlotCount).toBe(6);

    const fullCannotCraft = getCraftingTreeView(fullBag, 'astral_scepter');
    expect(fullCannotCraft?.canBuyNow).toBe(false);
    expect(fullCannotCraft?.reason).toBe('inventory_full');
    expect(fullCannotCraft?.resultingSlotCount).toBe(7);

    // Closed shop reflected in crafting tree
    const closedTree = getCraftingTreeView(ecoWithOneBlade, 'breaker_greatsword', {
      shopAccessible: false,
    });
    expect(closedTree?.canBuyNow).toBe(false);
    expect(closedTree?.reason).toBe('shop_unavailable');
    expect(closedTree?.netCost).toBe(900);

    // Basic item tree view has 0 components and full base cost
    const basicTree = getCraftingTreeView(createEconomyState(500), 'iron_blade');
    expect(basicTree?.components).toHaveLength(0);
    expect(basicTree?.ownedCount).toBe(0);
    expect(basicTree?.netCost).toBe(300);
    expect(basicTree?.canBuyNow).toBe(true);
  });
});

describe('Hero Stat Aggregation, Caps & Unique Passives', () => {
  it('aggregates base stats, level growth, clamping, and inventory items', () => {
    const lvl1 = computeHeroStats(TEST_HERO, 1, []);
    expect(lvl1.level).toBe(1);
    expect(lvl1.maxHp).toBe(600);
    expect(lvl1.attackDamage).toBe(58);
    expect(lvl1.attackSpeed).toBeCloseTo(0.75, 6);

    const lvl6 = computeHeroStats(TEST_HERO, 6, ['iron_blade', 'gale_recurve']);
    expect(lvl6.level).toBe(6);
    expect(lvl6.maxHp).toBe(600 + 5 * 85);
    expect(lvl6.attackDamage).toBe(58 + 5 * 4 + 14 + 24);
    expect(lvl6.moveSpeed).toBe(330 + 15);
    // base AS at level 6 = 0.75 + 5 * 0.03 = 0.90; bonus AS% = 0.38
    expect(lvl6.attackSpeed).toBeCloseTo(0.9 * 1.38, 6);
    expect(lvl6.activePassives.has('triple_volley')).toBe(true);

    // Out-of-range levels clamp cleanly to [1, 15]
    expect(computeHeroStats(TEST_HERO, 0, []).level).toBe(1);
    expect(computeHeroStats(TEST_HERO, 99, []).level).toBe(15);

    // Unknown and prototype inventory IDs are ignored safely; non-finite levels clamp to 1
    const withUnknown = computeHeroStats(TEST_HERO, 1, [
      'iron_blade',
      'does_not_exist',
      'toString',
      'constructor',
      '__proto__',
    ]);
    expect(withUnknown.attackDamage).toBe(58 + 14);
    expect(computeHeroStats(TEST_HERO, Number.NaN, []).level).toBe(1);
    expect(computeHeroStats(TEST_HERO, Number.POSITIVE_INFINITY, []).level).toBe(
      1,
    );
    expect(computeHeroStats(TEST_HERO, Number.NEGATIVE_INFINITY, []).level).toBe(
      1,
    );

    // Real catalog heroes compute cleanly at level 15 with all recommended items
    for (const hero of HERO_LIST) {
      const stats15 = computeHeroStats(hero, 15, hero.recommendedItems, {
        outOfCombat: true,
        currentHpRatio: 0.4,
      });
      expect(stats15.level).toBe(15);
      expect(stats15.maxHp).toBeGreaterThan(hero.baseStats.maxHp);
      expect(stats15.attackSpeed).toBeLessThanOrEqual(MAX_ATTACK_SPEED);
      expect(stats15.cdr).toBeLessThanOrEqual(MAX_CDR);
      expect(stats15.omnivamp).toBeLessThanOrEqual(MAX_OMNIVAMP);
      expect(stats15.armorPen).toBeLessThanOrEqual(MAX_ARMOR_PEN);
      expect(stats15.magicPen).toBeLessThanOrEqual(MAX_MAGIC_PEN);
      expect(stats15.tenacity).toBeLessThanOrEqual(MAX_TENACITY);
      expect(stats15.activePassives.size).toBe(hero.recommendedItems.length);
    }
  });

  it('enforces hard caps on CDR, omnivamp, armorPen, magicPen, tenacity, and attackSpeed', () => {
    const cdrStacked = computeHeroStats(TEST_HERO, 1, [
      'chronicle_codex', // 0.18
      'beacon_censer', // 0.16
      'starstep_boots', // 0.15 -> raw 0.49
    ]);
    expect(cdrStacked.cdr).toBe(MAX_CDR);

    const penStacked = computeHeroStats(TEST_HERO, 1, [
      'breaker_greatsword', // 18 flat armorPen
      'breaker_greatsword', // 18
      'breaker_greatsword', // 18
      'night_stiletto', // 14 -> raw 68 flat armorPen (capped at 60)
      'void_prism', // 20 flat magicPen
      'void_prism', // 20
      'void_prism', // 20
      'void_prism', // 20 -> raw 80 flat magicPen (capped at 60)
    ]);
    expect(penStacked.armorPen).toBe(MAX_ARMOR_PEN);
    expect(penStacked.magicPen).toBe(MAX_MAGIC_PEN);

    const vampStacked = computeHeroStats(TEST_HERO, 1, [
      'crimson_cleaver', // 0.11
      'crimson_cleaver', // 0.11
      'crimson_cleaver', // 0.11
      'crimson_cleaver', // 0.11
      'ember_heart', // 0.08 -> raw 0.52 (capped at 0.50)
    ]);
    expect(vampStacked.omnivamp).toBe(MAX_OMNIVAMP);

    const tenacityStacked = computeHeroStats(TEST_HERO, 1, [
      'warden_mantle', // 0.25
      'steadfast_treads', // 0.25
      'steadfast_treads', // 0.25 -> raw 0.75 (capped at 0.60)
    ]);
    expect(tenacityStacked.tenacity).toBe(MAX_TENACITY);

    const attackSpeedStacked = computeHeroStats(
      TEST_HERO,
      15,
      [
        'gale_recurve',
        'gale_recurve',
        'gale_recurve',
        'strider_greaves',
        'strider_greaves',
        'strider_greaves',
      ],
      { bonusStats: { attackSpeedPct: 2.0 } },
    );
    expect(attackSpeedStacked.attackSpeed).toBe(MAX_ATTACK_SPEED);
  });

  it('deduplicates unique passives (two Astral Scepters apply +18% AP only once)', () => {
    const oneScepter = computeHeroStats(TEST_HERO, 1, ['astral_scepter']);
    expect(oneScepter.activePassives.size).toBe(1);
    expect(oneScepter.activePassives.has('astral_amplify')).toBe(true);
    expect(oneScepter.abilityPower).toBeCloseTo(
      72 * ASTRAL_AMPLIFY_MULTIPLIER,
      6,
    );

    const twoScepters = computeHeroStats(TEST_HERO, 1, [
      'astral_scepter',
      'astral_scepter',
    ]);
    expect(twoScepters.activePassives.size).toBe(1);
    // Raw AP stacks (72 + 72 = 144), unique passive multiplies once (* 1.18), NOT * 1.18 * 1.18
    expect(twoScepters.abilityPower).toBeCloseTo(
      144 * ASTRAL_AMPLIFY_MULTIPLIER,
      6,
    );
    expect(twoScepters.abilityPower).not.toBeCloseTo(144 * 1.18 * 1.18, 2);

    // Conditional blood_tide passive triggers only once below 50% HP and not at 50%
    const twoCleaversHealthy = computeHeroStats(
      TEST_HERO,
      1,
      ['crimson_cleaver', 'crimson_cleaver'],
      { currentHpRatio: 0.5 },
    );
    const twoCleaversLowHp = computeHeroStats(
      TEST_HERO,
      1,
      ['crimson_cleaver', 'crimson_cleaver'],
      { currentHpRatio: 0.45 },
    );
    expect(twoCleaversLowHp.attackDamage - twoCleaversHealthy.attackDamage).toBe(
      10,
    );
    expect(
      twoCleaversLowHp.omnivamp - twoCleaversHealthy.omnivamp,
    ).toBeCloseTo(0.05, 6);

    // blood_tide +0.05 omnivamp still respects MAX_OMNIVAMP cap (5 cleavers = 0.55 + 0.05 -> 0.50)
    const fiveCleaversLowHp = computeHeroStats(
      TEST_HERO,
      1,
      ['crimson_cleaver', 'crimson_cleaver', 'crimson_cleaver', 'crimson_cleaver', 'crimson_cleaver'],
      { currentHpRatio: 0.3 },
    );
    expect(fiveCleaversLowHp.omnivamp).toBe(MAX_OMNIVAMP);

    // Out-of-combat boot passives & slow reduction from steady_march
    const inCombatBoots = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'strider_greaves'],
      { outOfCombat: false },
    );
    const outOfCombatBoots = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'strider_greaves'],
      { outOfCombat: true },
    );
    expect(outOfCombatBoots.moveSpeed - inCombatBoots.moveSpeed).toBe(45);

    // outOfCombatSeconds respects rapid_march 3s delay while star_stride/steady_march activate immediately
    // Multi-boot flat MS (max(65, 60) = 65) and OOC boot MS (max(45, 35) = 45) are unique-max, never stacked!
    const earlyOoc = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots'],
      { outOfCombatSeconds: RAPID_MARCH_OUT_OF_COMBAT_SECONDS - 0.5 },
    );
    const readyOoc = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots'],
      { outOfCombatSeconds: RAPID_MARCH_OUT_OF_COMBAT_SECONDS },
    );
    const forcedInCombat = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots'],
      { outOfCombat: false, outOfCombatSeconds: 10 },
    );
    expect(earlyOoc.moveSpeed).toBe(330 + 65 + 35); // max flat 65 + star_stride 35 (rapid_march not yet ready)
    expect(earlyOoc.manaRegen).toBeCloseTo((4 + 3.5) * 2, 6);
    expect(readyOoc.moveSpeed).toBe(330 + 65 + 45); // max flat 65 + max OOC (45 vs 35) = 45
    expect(readyOoc.manaRegen).toBeCloseTo((4 + 3.5) * 2, 6); // star_stride 2x OOC mana regen preserved
    expect(forcedInCombat.moveSpeed).toBe(330 + 65); // explicit outOfCombat:false wins, unique-max flat MS
    expect(forcedInCombat.manaRegen).toBeCloseTo(4 + 3.5, 6);

    const slowedTreads = computeHeroStats(TEST_HERO, 1, ['steadfast_treads'], {
      moveSpeedMultiplier: 0.6, // 40% slow -> reduced by 30% -> 28% slow -> 0.72x
    });
    expect(slowedTreads.moveSpeed).toBeCloseTo((330 + 50) * 0.72, 6);

    // Two starstep_boots double manaRegen, take unique-max flat MS (+60) and OOC MS (+35) only once
    const twoStarstepsOoc = computeHeroStats(
      TEST_HERO,
      1,
      ['starstep_boots', 'starstep_boots'],
      { outOfCombat: true },
    );
    expect(twoStarstepsOoc.manaRegen).toBeCloseTo((4 + 3.5 + 3.5) * 2, 6);
    expect(twoStarstepsOoc.moveSpeed).toBe(330 + 60 + 35);
  });

  it('[P1-4a] enforces unique-max mobility boot MS & OOC boot MS while preserving non-mobility MS stacking and all 7 hero recommended builds', () => {
    // 1. Two basic wind_boots (+35 each) take max (+35), never stack to +70
    const oneWindBoot = computeHeroStats(TEST_HERO, 1, ['wind_boots']);
    const twoWindBoots = computeHeroStats(TEST_HERO, 1, [
      'wind_boots',
      'wind_boots',
    ]);
    expect(oneWindBoot.moveSpeed).toBe(330 + 35);
    expect(twoWindBoots.moveSpeed).toBe(330 + 35);

    // Basic boot + finished boot takes the higher boot flat MS (+65 / +50)
    expect(
      computeHeroStats(TEST_HERO, 1, ['wind_boots', 'strider_greaves'], {
        outOfCombat: false,
      }).moveSpeed,
    ).toBe(330 + 65);
    expect(
      computeHeroStats(TEST_HERO, 1, ['steadfast_treads', 'wind_boots'], {
        outOfCombat: false,
      }).moveSpeed,
    ).toBe(330 + 50);

    // 2. All 3 finished boots (strider +65/+45, starstep +60/+35, steadfast +50/+35):
    //    strictly unique-max flat MS (+65) and unique-max OOC MS (+35 before 3s, +45 at >=3s),
    //    while preserving star_stride 2x OOC manaRegen and steady_march slow reduction
    const allThreeInCombat = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots', 'steadfast_treads'],
      { outOfCombat: false },
    );
    expect(allThreeInCombat.moveSpeed).toBe(330 + 65);
    expect(allThreeInCombat.manaRegen).toBeCloseTo(4 + 3.5, 6);

    const allThreeEarlyOoc = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots', 'steadfast_treads'],
      { outOfCombatSeconds: 1.5 },
    );
    expect(allThreeEarlyOoc.moveSpeed).toBe(330 + 65 + 35);
    expect(allThreeEarlyOoc.manaRegen).toBeCloseTo((4 + 3.5) * 2, 6);

    const allThreeReadyOoc = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots', 'steadfast_treads'],
      { outOfCombat: true },
    );
    expect(allThreeReadyOoc.moveSpeed).toBe(330 + 65 + 45);
    expect(allThreeReadyOoc.manaRegen).toBeCloseTo((4 + 3.5) * 2, 6);

    const allThreeSlowed = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'starstep_boots', 'steadfast_treads'],
      { outOfCombat: false, moveSpeedMultiplier: 0.6 },
    );
    expect(allThreeSlowed.moveSpeed).toBeCloseTo((330 + 65) * 0.72, 6);

    // Nightswallow exploit regression:
    // - 3 finished boots + beacon_horn OOC must be 318 MS (max(65,60,50,55) + max(45,35,35)), NEVER 373 or 553 MS
    // - 6x beacon_horn must cap flat boot-lineage MS at +55 (263 MS), NEVER 538 MS!
    const nightswallow = HERO_LIST.find((h) => h.id === 'nightswallow')!;
    const nsExploitStats = computeHeroStats(
      nightswallow,
      15,
      ['strider_greaves', 'starstep_boots', 'steadfast_treads', 'beacon_horn'],
      { outOfCombat: true },
    );
    expect(nsExploitStats.moveSpeed).toBe(208 + 65 + 45);
    expect(nsExploitStats.moveSpeed).toBe(318);

    const nsSixHorns = computeHeroStats(
      nightswallow,
      15,
      ['beacon_horn', 'beacon_horn', 'beacon_horn', 'beacon_horn', 'beacon_horn', 'beacon_horn'],
      { outOfCombat: false },
    );
    expect(nsSixHorns.moveSpeed).toBe(208 + 55);
    expect(nsSixHorns.moveSpeed).toBe(263);
    expect(isBootMoveSpeedItem(getItemDefinition('beacon_horn')!)).toBe(true);
    expect(isBootMoveSpeedItem(getItemDefinition('gale_recurve')!)).toBe(false);

    // 3. Non-boot MS items (gale_recurve +15) stack normally with 1 boot or beacon_horn,
    //    while boot + beacon_horn take unique-max flat MS (max(65, 55) = 65)
    const bootPlusNonMobilityInCombat = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'beacon_horn', 'gale_recurve'],
      { outOfCombat: false },
    );
    expect(bootPlusNonMobilityInCombat.moveSpeed).toBe(330 + 65 + 15);
    const bootPlusNonMobilityOoc = computeHeroStats(
      TEST_HERO,
      1,
      ['strider_greaves', 'beacon_horn', 'gale_recurve'],
      { outOfCombat: true },
    );
    expect(bootPlusNonMobilityOoc.moveSpeed).toBe(330 + 65 + 15 + 45);
    expect(
      computeHeroStats(TEST_HERO, 1, ['beacon_horn', 'gale_recurve'], {
        outOfCombat: false,
      }).moveSpeed,
    ).toBe(330 + 55 + 15);

    // 4. All 8 heroes' 4-item recommended builds obey unique-max boot-lineage moveSpeed
    expect(HERO_LIST).toHaveLength(8);
    const expectedRecommendedMoveSpeeds: Record<
      string,
      { readonly inCombat: number; readonly ooc: number }
    > = {
      // base + unique-max boot-lineage MS + non-boot MS (+ OOC boot passive)
      ironwall: { inCombat: 178 + 50, ooc: 178 + 50 + 35 },
      tidebreaker: { inCombat: 194 + 65, ooc: 194 + 65 + 45 },
      nightswallow: { inCombat: 208 + 65, ooc: 208 + 65 + 45 },
      starspark: { inCombat: 182 + 60, ooc: 182 + 60 + 35 },
      windplume: { inCombat: 188 + 65 + 15, ooc: 188 + 65 + 15 + 45 },
      lanternkeeper: { inCombat: 186 + 55, ooc: 186 + 55 },
      duskbell: { inCombat: 182 + 50, ooc: 182 + 50 + 35 },
      wayweaver: { inCombat: 188 + 55, ooc: 188 + 55 },
    };

    for (const hero of HERO_LIST) {
      // Every hero's recommended build must carry exactly ONE boot-lineage moveSpeed item (zero wasted MS / shop warning conflict)
      const bootLineageItems = hero.recommendedItems.filter((id) => {
        const def = getItemDefinition(id);
        return def !== undefined && isBootMoveSpeedItem(def);
      });
      expect(bootLineageItems).toHaveLength(1);

      const expectedMs = expectedRecommendedMoveSpeeds[hero.id]!;
      const inCombat = computeHeroStats(hero, 15, hero.recommendedItems, {
        outOfCombat: false,
      });
      const ooc = computeHeroStats(hero, 15, hero.recommendedItems, {
        outOfCombat: true,
      });
      expect(inCombat.moveSpeed).toBe(expectedMs.inCombat);
      expect(ooc.moveSpeed).toBe(expectedMs.ooc);
      // Verify manaRegen doubling for starstep_boots recommended heroes (starspark)
      if (hero.recommendedItems.includes('starstep_boots')) {
        expect(ooc.manaRegen).toBeCloseTo(inCombat.manaRegen * 2, 8);
      } else {
        expect(ooc.manaRegen).toBe(inCombat.manaRegen);
      }

      // Every declared alternate buildPath must also carry exactly 1 boot-lineage item & activate all 4 unique passives
      for (const path of hero.buildPaths ?? []) {
        const pathBoots = path.items.filter((id) => {
          const def = getItemDefinition(id);
          return def !== undefined && isBootMoveSpeedItem(def);
        });
        expect(pathBoots).toHaveLength(1);
        const pathInCombat = computeHeroStats(hero, 15, path.items, { outOfCombat: false });
        const pathOoc = computeHeroStats(hero, 15, path.items, { outOfCombat: true });
        expect(pathInCombat.activePassives.size).toBe(path.items.length);
        if (path.items.includes('starstep_boots')) {
          expect(pathOoc.manaRegen).toBeCloseTo(pathInCombat.manaRegen * 2, 8);
        } else {
          expect(pathOoc.manaRegen).toBe(pathInCombat.manaRegen);
        }
      }
    }
  });

  it('computes effective cooldowns and mitigated physical/magic/true damage accurately', () => {
    expect(computeEffectiveCooldown(10, 0)).toBe(10);
    expect(computeEffectiveCooldown(10, 0.25)).toBeCloseTo(7.5, 6);
    expect(computeEffectiveCooldown(10, 0.75)).toBeCloseTo(6.0, 6); // capped at 40%
    expect(computeEffectiveCooldown(10, -0.5)).toBe(10);
    expect(computeEffectiveCooldown(0, 0.3)).toBe(0);

    // True damage ignores armor/MR
    expect(computeMitigatedDamage(200, 'true', 500, 500, 0, 0)).toBe(200);

    // Physical damage: 100 armor -> 50% damage
    expect(computeMitigatedDamage(100, 'physical', 100, 0, 0, 0)).toBeCloseTo(
      50,
      6,
    );
    // 100 armor with 25 flat armorPen -> 75 effective armor -> 100 / 175
    expect(computeMitigatedDamage(175, 'physical', 100, 0, 25, 0)).toBeCloseTo(
      100,
      6,
    );
    // Flat armor pen capped at 60: 100 armor with 95 pen -> 40 effective armor -> 100 / 140
    expect(computeMitigatedDamage(140, 'physical', 100, 0, 95, 0)).toBeCloseTo(
      100,
      6,
    );
    // Flat pen cannot reduce positive armor below 0
    expect(computeMitigatedDamage(100, 'physical', 15, 0, 30, 0)).toBeCloseTo(
      100,
      6,
    );

    // Magic damage with 30 flat magicPen: 100 MR -> 70 effective MR -> 100 / 170
    expect(computeMitigatedDamage(170, 'magic', 0, 100, 0, 30)).toBeCloseTo(
      100,
      6,
    );

    // Shredded negative resist amplifies damage smoothly without divide-by-zero
    expect(computeMitigatedDamage(100, 'magic', 0, -100, 0, 20)).toBeCloseTo(
      150,
      6,
    );
    expect(computeMitigatedDamage(0, 'physical', 50, 50)).toBe(0);
    expect(computeMitigatedDamage(-50, 'physical', 50, 50)).toBe(0);
    expect(computeMitigatedDamage(Number.NaN, 'physical', 50, 50)).toBe(0);
    expect(
      computeMitigatedDamage(Number.POSITIVE_INFINITY, 'true', 0, 0),
    ).toBe(0);
    expect(computeEffectiveCooldown(Number.NaN, 0.2)).toBe(0);
    expect(computeEffectiveCooldown(10, Number.NaN)).toBe(10);
  });
});

describe('Economy, Prep Interest & Gold Rewards', () => {
  it('initializes economy state cleanly and enforces prep interest boundaries', () => {
    const eco = createEconomyState();
    expect(eco.gold).toBe(STARTING_GOLD);
    expect(eco.totalEarned).toBe(STARTING_GOLD);
    expect(eco.totalSpent).toBe(0);
    expect(eco.lastInterest).toBe(0);
    expect(eco.inventory).toEqual([]);
    expect(BEAST_BOUNTY_GOLD).toBe(220);

    expect(createEconomyState(-50).gold).toBe(0);
    expect(createEconomyState(Number.NaN).gold).toBe(STARTING_GOLD);
    expect(createEconomyState(Number.POSITIVE_INFINITY).gold).toBe(
      STARTING_GOLD,
    );

    // Exact interest boundary checkpoints: 0/99/100/499/500/900 -> 0/0/5/20/25/25
    expect(calculatePrepInterest(Number.NaN)).toBe(0);
    expect(calculatePrepInterest(Number.POSITIVE_INFINITY)).toBe(0);
    expect(calculatePrepInterest(-100)).toBe(0);
    expect(calculatePrepInterest(0)).toBe(0);
    expect(calculatePrepInterest(99)).toBe(0);
    expect(calculatePrepInterest(100)).toBe(5);
    expect(calculatePrepInterest(199)).toBe(5);
    expect(calculatePrepInterest(499)).toBe(20);
    expect(calculatePrepInterest(500)).toBe(25);
    expect(calculatePrepInterest(900)).toBe(25);

    const applied500 = applyPrepInterest(eco);
    expect(applied500.interest).toBe(25);
    expect(applied500.economy.gold).toBe(525);
    expect(applied500.economy.totalEarned).toBe(525);
    expect(applied500.economy.lastInterest).toBe(25);
    // Input not mutated
    expect(eco.gold).toBe(500);

    // When gold drops below 100, lastInterest resets to 0
    const lowGold = { ...applied500.economy, gold: 80 };
    const appliedLow = applyPrepInterest(lowGold);
    expect(appliedLow.interest).toBe(0);
    expect(appliedLow.economy.gold).toBe(80);
    expect(appliedLow.economy.lastInterest).toBe(0);
  });

  it('awards gold safely, applies +35% last-hit bonus, and scales tower survival bonus', () => {
    const eco = createEconomyState(500);
    expect(awardGold(eco, 0)).toEqual(eco);
    expect(awardGold(eco, 0.9)).toEqual(eco);
    expect(awardGold(eco, -100)).toEqual(eco);
    expect(awardGold(eco, Number.NaN)).toEqual(eco);
    expect(awardGold(eco, Number.POSITIVE_INFINITY)).toEqual(eco);

    const rewarded = awardGold(eco, 125);
    expect(rewarded.gold).toBe(625);
    expect(rewarded.totalEarned).toBe(625);
    expect(eco.gold).toBe(500);

    // Kill gold with +35% last-hit bonus (floored)
    expect(calculateKillGold(Number.NaN, true)).toBe(0);
    expect(calculateKillGold(0, true)).toBe(0);
    expect(calculateKillGold(-20, true)).toBe(0);
    expect(calculateKillGold(20, false)).toBe(20);
    expect(calculateKillGold(20, true)).toBe(27);
    expect(calculateKillGold(15, true)).toBe(20);
    expect(calculateKillGold(25, true)).toBe(33);
    expect(calculateKillGold(100, true)).toBe(135);

    // Tower survival bonus: 0 if no towers or non-positive wave; monotonically scales with towers & wave
    expect(calculateTowerSurvivalBonus(Number.NaN, 5)).toBe(0);
    expect(calculateTowerSurvivalBonus(9, Number.POSITIVE_INFINITY)).toBe(0);
    expect(calculateTowerSurvivalBonus(0, 5)).toBe(0);
    expect(calculateTowerSurvivalBonus(9, 0)).toBe(0);
    expect(calculateTowerSurvivalBonus(-1, 5)).toBe(0);

    const w1NineTowers = calculateTowerSurvivalBonus(9, 1);
    const w1SixTowers = calculateTowerSurvivalBonus(6, 1);
    const w10NineTowers = calculateTowerSurvivalBonus(9, 10);
    const w20NineTowers = calculateTowerSurvivalBonus(9, 20);
    expect(w1SixTowers).toBeGreaterThan(0);
    expect(w1NineTowers).toBeGreaterThan(w1SixTowers);
    expect(w10NineTowers).toBeGreaterThan(w1NineTowers);
    expect(w20NineTowers).toBeGreaterThan(w10NineTowers);
  });

  it('supports a full prep -> wave -> interest -> upgrade -> stat computation flow', () => {
    let eco = createEconomyState(); // 500g
    // Opening choice: buy 1 iron_blade (300g) and bank 200g for interest
    const firstBuy = buyItem(eco, 'iron_blade');
    expect(firstBuy.ok).toBe(true);
    eco = firstBuy.economy;
    expect(eco.gold).toBe(200);

    // Earn wave kills (last hits) + tower survival bonus + beast bounty
    const waveIncome =
      calculateKillGold(20, true) * 10 +
      calculateTowerSurvivalBonus(9, 1) +
      BEAST_BOUNTY_GOLD;
    eco = awardGold(eco, waveIncome);

    // Prep interest next wave
    const prep = applyPrepInterest(eco);
    expect(prep.interest).toBe(25);
    eco = prep.economy;

    // Upgrade iron_blade + enough gold into gale_recurve (1150 - 300 = 850)
    eco = awardGold(eco, 200);
    const upgrade = buyItem(eco, 'gale_recurve');
    expect(upgrade.ok).toBe(true);
    expect(upgrade.netCost).toBe(850);
    expect(upgrade.consumedItemIds).toEqual(['iron_blade']);
    eco = upgrade.economy;

    const stats = computeHeroStats(TEST_HERO, 4, eco.inventory);
    expect(stats.activePassives.has('triple_volley')).toBe(true);
    expect(stats.attackDamage).toBe(58 + 3 * 4 + 24);
    expect(stats.moveSpeed).toBe(330 + 15);
  });

  it('[Shop Validation · 攻击品类] verifies exact buy/sell/full-slot crafting math for all 6 attack items', () => {
    const attackItems = getItemsByCategory('attack');
    expect(attackItems.map((i) => i.id)).toEqual([
      'iron_blade',
      'swift_bowstring',
      'breaker_greatsword',
      'gale_recurve',
      'crimson_cleaver',
      'night_stiletto',
    ]);

    for (const item of attackItems) {
      // Exact 70% sell refund check
      expect(getItemSellValue(item.id)).toBe(Math.floor(item.cost * 0.7));

      if (item.tier === 2) {
        // 0-component direct buy + sell back exact gold delta
        const eco0 = createEconomyState(2000);
        const bought = buyItem(eco0, item.id);
        expect(bought.ok).toBe(true);
        expect(bought.netCost).toBe(item.cost);
        expect(bought.economy.inventory).toEqual([item.id]);
        const sold = sellItem(bought.economy, 0);
        expect(sold.ok).toBe(true);
        expect(sold.refund).toBe(Math.floor(item.cost * 0.7));
        expect(sold.economy.inventory).toEqual([]);

        // Full 6-slot bag with 1 matching component: can still craft (consumes 1, adds 1 => stays 6 slots)
        const fullWithOne = {
          ...createEconomyState(2000),
          inventory: [
            item.recipe[0]!,
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
          ],
        };
        const craftedFromFull = buyItem(fullWithOne, item.id);
        expect(craftedFromFull.ok).toBe(true);
        expect(craftedFromFull.economy.inventory).toHaveLength(6);
        expect(craftedFromFull.consumedSlots).toEqual([0]);
        expect(craftedFromFull.netCost).toBe(
          item.cost - (getItemDefinition(item.recipe[0]!)?.cost ?? 0),
        );

        // Full 6-slot bag with 0 matching components: rejected cleanly with inventory_full
        const fullNoMatch = {
          ...createEconomyState(2000),
          inventory: [
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
          ],
        };
        const blocked = quoteItemPurchase(fullNoMatch, item.id);
        expect(blocked.canBuy).toBe(false);
        expect(blocked.reason).toBe('inventory_full');
      }
    }
  });

  it('[Shop Validation · 法术品类] verifies exact buy/sell/full-slot duplicate-shard crafting and unique passive/cap math for all 4 magic items', () => {
    const magicItems = getItemsByCategory('magic');
    expect(magicItems.map((i) => i.id)).toEqual([
      'star_shard',
      'astral_scepter',
      'void_prism',
      'chronicle_codex',
    ]);

    for (const item of magicItems) {
      expect(getItemSellValue(item.id)).toBe(Math.floor(item.cost * 0.7));

      if (item.tier === 2) {
        // 0-component direct buy & 70% sell refund
        const bought = buyItem(createEconomyState(2000), item.id);
        expect(bought.ok).toBe(true);
        expect(bought.netCost).toBe(item.cost);
        expect(bought.economy.inventory).toEqual([item.id]);
        const sold = sellItem(bought.economy, 0);
        expect(sold.ok).toBe(true);
        expect(sold.refund).toBe(Math.floor(item.cost * 0.7));
        expect(sold.economy.inventory).toEqual([]);

        // Full 6-slot bag with 1 matching component crafts in-place (6 -> 6 slots)
        const fullWithOne = {
          ...createEconomyState(2000),
          inventory: [
            item.recipe[0]!,
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
          ],
        };
        const craftedOne = buyItem(fullWithOne, item.id);
        expect(craftedOne.ok).toBe(true);
        expect(craftedOne.economy.inventory).toHaveLength(6);
        expect(craftedOne.consumedSlots).toEqual([0]);
        expect(craftedOne.netCost).toBe(
          item.cost - (getItemDefinition(item.recipe[0]!)?.cost ?? 0),
        );

        // Full 6-slot bag with both components (including duplicate star_shard + star_shard) shrinks 6 -> 5 slots
        const fullWithTwo = {
          ...createEconomyState(2000),
          inventory: [
            item.recipe[0]!,
            item.recipe[1]!,
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
          ],
        };
        const craftedTwo = buyItem(fullWithTwo, item.id);
        expect(craftedTwo.ok).toBe(true);
        expect(craftedTwo.economy.inventory).toHaveLength(5);
        expect(craftedTwo.consumedSlots).toEqual([0, 1]);
        expect(craftedTwo.netCost).toBe(item.combineCost);

        // Full 6-slot bag with 0 matching components is cleanly blocked
        const blocked = quoteItemPurchase(
          {
            ...createEconomyState(2000),
            inventory: [
              'oak_buckler',
              'oak_buckler',
              'oak_buckler',
              'oak_buckler',
              'oak_buckler',
              'oak_buckler',
            ],
          },
          item.id,
        );
        expect(blocked.canBuy).toBe(false);
        expect(blocked.reason).toBe('inventory_full');
      }
    }

    // Magic stat caps & unique astral_amplify non-stacking check:
    // - 2x astral_scepter: flat AP stacks (+144), unique astral_amplify multiplies ONCE (x1.18, never x1.18^2)
    const twoScepters = computeHeroStats(TEST_HERO, 1, ['astral_scepter', 'astral_scepter']);
    expect(twoScepters.abilityPower).toBeCloseTo(
      (TEST_HERO.baseStats.abilityPower + 72 * 2) * ASTRAL_AMPLIFY_MULTIPLIER,
      6,
    );
    // - 4x void_prism: magicPen caps at MAX_MAGIC_PEN (60), not 80
    const fourPrisms = computeHeroStats(TEST_HERO, 1, [
      'void_prism',
      'void_prism',
      'void_prism',
      'void_prism',
    ]);
    expect(fourPrisms.magicPen).toBe(MAX_MAGIC_PEN);
    expect(fourPrisms.omnivamp).toBeCloseTo(0.4, 6);
    // - 3x chronicle_codex: CDR caps at MAX_CDR (0.40), not 0.54
    const threeCodices = computeHeroStats(TEST_HERO, 1, [
      'chronicle_codex',
      'chronicle_codex',
      'chronicle_codex',
    ]);
    expect(threeCodices.cdr).toBe(MAX_CDR);
  });

  it('[Shop Validation · 防御品类] verifies exact buy/sell/full-slot duplicate-plate crafting and tenacity/omnivamp caps for all 6 defense items', () => {
    const defenseItems = getItemsByCategory('defense');
    expect(defenseItems.map((i) => i.id)).toEqual([
      'oak_buckler',
      'bronze_plate',
      'fortress_cuirass',
      'bastion_aegis',
      'warden_mantle',
      'ember_heart',
    ]);

    for (const item of defenseItems) {
      expect(getItemSellValue(item.id)).toBe(Math.floor(item.cost * 0.7));

      if (item.tier === 2) {
        const bought = buyItem(createEconomyState(2000), item.id);
        expect(bought.ok).toBe(true);
        expect(bought.netCost).toBe(item.cost);
        expect(bought.economy.inventory).toEqual([item.id]);
        const sold = sellItem(bought.economy, 0);
        expect(sold.ok).toBe(true);
        expect(sold.refund).toBe(Math.floor(item.cost * 0.7));
        expect(sold.economy.inventory).toEqual([]);

        // Full 6-slot bag with 1 matching component crafts in-place (6 -> 6 slots)
        const craftedOne = buyItem(
          {
            ...createEconomyState(2000),
            inventory: [
              item.recipe[0]!,
              'iron_blade',
              'iron_blade',
              'iron_blade',
              'iron_blade',
              'iron_blade',
            ],
          },
          item.id,
        );
        expect(craftedOne.ok).toBe(true);
        expect(craftedOne.economy.inventory).toHaveLength(6);
        expect(craftedOne.consumedSlots).toEqual([0]);
        expect(craftedOne.netCost).toBe(
          item.cost - (getItemDefinition(item.recipe[0]!)?.cost ?? 0),
        );

        // Full 6-slot bag with both components (including duplicate bronze_plate + bronze_plate) shrinks 6 -> 5 slots
        const craftedTwo = buyItem(
          {
            ...createEconomyState(2000),
            inventory: [
              item.recipe[0]!,
              item.recipe[1]!,
              'iron_blade',
              'iron_blade',
              'iron_blade',
              'iron_blade',
            ],
          },
          item.id,
        );
        expect(craftedTwo.ok).toBe(true);
        expect(craftedTwo.economy.inventory).toHaveLength(5);
        expect(craftedTwo.consumedSlots).toEqual([0, 1]);
        expect(craftedTwo.netCost).toBe(item.combineCost);

        // Full 6-slot bag with 0 matching components rejected with inventory_full
        const blocked = quoteItemPurchase(
          {
            ...createEconomyState(2000),
            inventory: [
              'iron_blade',
              'iron_blade',
              'iron_blade',
              'iron_blade',
              'iron_blade',
              'iron_blade',
            ],
          },
          item.id,
        );
        expect(blocked.canBuy).toBe(false);
        expect(blocked.reason).toBe('inventory_full');
      }
    }

    // Defense stat caps:
    // - 3x warden_mantle: tenacity caps at MAX_TENACITY (0.60), not 0.75
    const threeMantles = computeHeroStats(TEST_HERO, 1, [
      'warden_mantle',
      'warden_mantle',
      'warden_mantle',
    ]);
    expect(threeMantles.tenacity).toBe(MAX_TENACITY);
    expect(threeMantles.cdr).toBeCloseTo(0.3, 6);

    // - 5x ember_heart + crimson_cleaver: omnivamp caps at MAX_OMNIVAMP (0.50), not 0.51
    const maxVampDefense = computeHeroStats(TEST_HERO, 1, [
      'ember_heart',
      'ember_heart',
      'ember_heart',
      'ember_heart',
      'ember_heart',
      'crimson_cleaver',
    ]);
    expect(maxVampDefense.omnivamp).toBe(MAX_OMNIVAMP);
  });

  it('[Shop Validation · 功能·机动品类] verifies exact buy/sell/full-slot crafting and CDR/tenacity/MS caps for all 8 utility & mobility items', () => {
    const utilityAndMobility = [
      ...getItemsByCategory('utility'),
      ...getItemsByCategory('mobility'),
    ];
    expect(utilityAndMobility.map((i) => i.id).sort()).toEqual([
      'beacon_censer',
      'beacon_horn',
      'ember_fang',
      'mana_bell',
      'starstep_boots',
      'steadfast_treads',
      'strider_greaves',
      'wind_boots',
    ]);

    for (const item of utilityAndMobility) {
      const expectedSellRefund = Math.floor((item.cost * 70) / 100);
      expect(getItemSellValue(item.id)).toBe(expectedSellRefund);

      if (item.tier === 2) {
        const bought = buyItem(createEconomyState(2000), item.id);
        expect(bought.ok).toBe(true);
        expect(bought.netCost).toBe(item.cost);
        expect(bought.economy.inventory).toEqual([item.id]);
        const sold = sellItem(bought.economy, 0);
        expect(sold.ok).toBe(true);
        expect(sold.refund).toBe(expectedSellRefund);
        expect(sold.economy.inventory).toEqual([]);

        // Full 6-slot bag with 1 matching component (star_shard never appears in utility/mobility recipes) crafts 6 -> 6
        const craftedOne = buyItem(
          {
            ...createEconomyState(2000),
            inventory: [
              item.recipe[0]!,
              'star_shard',
              'star_shard',
              'star_shard',
              'star_shard',
              'star_shard',
            ],
          },
          item.id,
        );
        expect(craftedOne.ok).toBe(true);
        expect(craftedOne.economy.inventory).toHaveLength(6);
        expect(craftedOne.consumedSlots).toEqual([0]);
        expect(craftedOne.netCost).toBe(
          item.cost - (getItemDefinition(item.recipe[0]!)?.cost ?? 0),
        );

        // Full 6-slot bag with both components shrinks 6 -> 5 slots
        const craftedTwo = buyItem(
          {
            ...createEconomyState(2000),
            inventory: [
              item.recipe[0]!,
              item.recipe[1]!,
              'star_shard',
              'star_shard',
              'star_shard',
              'star_shard',
            ],
          },
          item.id,
        );
        expect(craftedTwo.ok).toBe(true);
        expect(craftedTwo.economy.inventory).toHaveLength(5);
        expect(craftedTwo.consumedSlots).toEqual([0, 1]);
        expect(craftedTwo.netCost).toBe(item.combineCost);

        // Full 6-slot bag with 0 matching components cleanly rejected
        const blocked = quoteItemPurchase(
          {
            ...createEconomyState(2000),
            inventory: [
              'star_shard',
              'star_shard',
              'star_shard',
              'star_shard',
              'star_shard',
              'star_shard',
            ],
          },
          item.id,
        );
        expect(blocked.canBuy).toBe(false);
        expect(blocked.reason).toBe('inventory_full');
      }
    }

    // Utility & mobility cap checks:
    // - 3x beacon_censer caps CDR at MAX_CDR (0.40), not 0.48
    const threeCensers = computeHeroStats(TEST_HERO, 1, [
      'beacon_censer',
      'beacon_censer',
      'beacon_censer',
    ]);
    expect(threeCensers.cdr).toBe(MAX_CDR);
    expect(threeCensers.maxHp).toBe(TEST_HERO.baseStats.maxHp + 900);

    // - 3x steadfast_treads caps tenacity at MAX_TENACITY (0.60) and boot MS at +50
    const threeTreads = computeHeroStats(
      TEST_HERO,
      1,
      ['steadfast_treads', 'steadfast_treads', 'steadfast_treads'],
      { outOfCombat: true },
    );
    expect(threeTreads.tenacity).toBe(MAX_TENACITY);
    expect(threeTreads.moveSpeed).toBe(TEST_HERO.baseStats.moveSpeed + 50 + 35);
  });
});
