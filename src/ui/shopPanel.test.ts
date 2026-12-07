import { describe, expect, it } from 'vitest';
import { HERO_LIST } from '../data/heroes';
import {
  BASIC_ITEMS,
  FINISHED_ITEMS,
  ITEM_LIST,
  getUpgradesFromItem,
  type ItemId,
} from '../data/items';
import { MAX_INVENTORY_SLOTS } from '../data/types';
import type { HeroModuleHooks, SimContext, UnitState } from '../sim/contracts';
import { SimWorld } from '../sim/core/world';
import { createHeroSystem } from '../sim/heroes/hooks';
import { SELL_REFUND_PERCENT } from '../sim/items/shop';
import {
  IMPLEMENTED_ITEM_PASSIVE_IDS,
  SHOP_FILTERS,
  buildShopPanelViewModel,
  canQuickBuyCatalogEntry,
  escapeHtml,
  formatBuildPathStatHighlights,
  isItemPassiveImplemented,
  mountShopPanel,
  renderCatalogCardHtml,
  renderItemIconSvg,
  renderShopBuildPathsHtml,
  renderShopDetailHtml,
  renderShopInventoryBarHtml,
  resolveShopSelectionForFilter,
  sanitizeHexColor,
  type ShopFilter,
} from './shopPanel';

describe('ShopPanel view model & 2-to-1 crafting tree', () => {
  it('computes 0 / 1 / 2 component net-cost deductions and recipeTree nodes accurately for distinct recipes', () => {
    // 追风反曲弓：1150g = 精铁短刃(300) + 疾弦(300) + 合成费(550)
    const vm0 = buildShopPanelViewModel({
      gold: 1149,
      inventory: [],
      selectedItemId: 'gale_recurve',
      filter: 'all',
    });

    expect(vm0.selectedItemId).toBe('gale_recurve');
    expect(vm0.buildsInto).toEqual([]);
    expect(vm0.recipeTree).not.toBeNull();
    expect(vm0.recipeTree?.fullCost).toBe(1150);
    expect(vm0.recipeTree?.combineCost).toBe(550);
    expect(vm0.recipeTree?.netCost).toBe(1150);
    expect(vm0.recipeTree?.savedGold).toBe(0);
    expect(vm0.recipeTree?.ownedComponentCount).toBe(0);
    expect(vm0.recipeTree?.consumedComponents).toEqual([]);
    expect(vm0.recipeTree?.missingComponents).toEqual([
      'iron_blade',
      'swift_bowstring',
    ]);
    expect(vm0.recipeTree?.canAfford).toBe(false);
    expect(vm0.recipeTree?.canBuy).toBe(false);
    expect(vm0.recipeTree?.cannotBuyReason).toBe('insufficient_gold');
    expect(vm0.recipeTree?.goldShortfall).toBe(1);
    expect(vm0.recipeTree?.components[0]?.canQuickBuy).toBe(true);
    expect(vm0.recipeTree?.components[1]?.canQuickBuy).toBe(true);

    // 拥有 1 件基础件：折抵 300g，净价 850g
    const vm1 = buildShopPanelViewModel({
      gold: 850,
      inventory: ['iron_blade'],
      selectedItemId: 'gale_recurve',
      filter: 'all',
    });

    expect(vm1.recipeTree?.netCost).toBe(850);
    expect(vm1.recipeTree?.savedGold).toBe(300);
    expect(vm1.recipeTree?.ownedComponentCount).toBe(1);
    expect(vm1.recipeTree?.consumedComponents).toEqual(['iron_blade']);
    expect(vm1.recipeTree?.missingComponents).toEqual(['swift_bowstring']);
    expect(vm1.recipeTree?.canAfford).toBe(true);
    expect(vm1.recipeTree?.canBuy).toBe(true);
    expect(vm1.recipeTree?.components[0]).toMatchObject({
      itemId: 'iron_blade',
      owned: true,
      matchedSlotIndex: 0,
      canQuickBuy: false,
    });
    expect(vm1.recipeTree?.components[1]).toMatchObject({
      itemId: 'swift_bowstring',
      owned: false,
      matchedSlotIndex: null,
      canQuickBuy: true,
      goldShortfall: 0,
    });
    expect(vm1.inventorySlots[0]?.isConsumedBySelected).toBe(true);
    expect(vm1.inventorySlots[1]?.isConsumedBySelected).toBe(false);

    // 拥有 2 件基础件：折抵 600g，净价等于合成费 550g
    const vm2 = buildShopPanelViewModel({
      gold: 550,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'gale_recurve',
      filter: 'all',
    });

    expect(vm2.recipeTree?.netCost).toBe(550);
    expect(vm2.recipeTree?.savedGold).toBe(600);
    expect(vm2.recipeTree?.ownedComponentCount).toBe(2);
    expect(vm2.recipeTree?.consumedComponents).toEqual([
      'iron_blade',
      'swift_bowstring',
    ]);
    expect(vm2.recipeTree?.missingComponents).toEqual([]);
    expect(vm2.recipeTree?.canAfford).toBe(true);
    expect(vm2.recipeTree?.canBuy).toBe(true);
    expect(vm2.inventorySlots[0]?.isConsumedBySelected).toBe(true);
    expect(vm2.inventorySlots[1]?.isConsumedBySelected).toBe(true);
  });

  it('handles duplicate-component recipes, full 6-slot crafting, and shop unavailability correctly', () => {
    // 破城重剑：1200g = 精铁短刃(300) + 精铁短刃(300) + 合成费(600)
    const oneBlade = buildShopPanelViewModel({
      gold: 250,
      inventory: ['iron_blade'],
      selectedItemId: 'breaker_greatsword',
    });

    expect(oneBlade.recipeTree?.netCost).toBe(900);
    expect(oneBlade.recipeTree?.savedGold).toBe(300);
    expect(oneBlade.recipeTree?.consumedComponents).toEqual(['iron_blade']);
    expect(oneBlade.recipeTree?.missingComponents).toEqual(['iron_blade']);
    expect(oneBlade.recipeTree?.components[0]?.owned).toBe(true);
    expect(oneBlade.recipeTree?.components[0]?.matchedSlotIndex).toBe(0);
    expect(oneBlade.recipeTree?.components[1]?.owned).toBe(false);
    expect(oneBlade.recipeTree?.components[1]?.canQuickBuy).toBe(false);
    expect(oneBlade.recipeTree?.components[1]?.quickBuyReason).toBe(
      'insufficient_gold',
    );
    expect(oneBlade.recipeTree?.components[1]?.goldShortfall).toBe(50);

    // 背包里多于 2 把短刃时，仅消耗槽位 0 与 1，不误标记槽位 2
    const threeBlades = buildShopPanelViewModel({
      gold: 600,
      inventory: ['iron_blade', 'iron_blade', 'iron_blade'],
      selectedItemId: 'breaker_greatsword',
    });
    expect(threeBlades.recipeTree?.netCost).toBe(600);
    expect(threeBlades.recipeTree?.savedGold).toBe(600);
    expect(threeBlades.inventorySlots[0]?.isConsumedBySelected).toBe(true);
    expect(threeBlades.inventorySlots[1]?.isConsumedBySelected).toBe(true);
    expect(threeBlades.inventorySlots[2]?.isConsumedBySelected).toBe(false);

    // 满 6 格背包：持有 1 把短刃时可直接买成品（消耗 1 占 1 仍为 6 格），但不能再单买第 2 把基础件
    const fullBagWithComponent = buildShopPanelViewModel({
      gold: 1000,
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'breaker_greatsword',
    });
    expect(fullBagWithComponent.recipeTree?.canBuy).toBe(true);
    expect(fullBagWithComponent.recipeTree?.resultingSlotCount).toBe(6);
    expect(fullBagWithComponent.recipeTree?.components[1]?.canAfford).toBe(true);
    expect(fullBagWithComponent.recipeTree?.components[1]?.canQuickBuy).toBe(
      false,
    );
    expect(fullBagWithComponent.recipeTree?.components[1]?.quickBuyReason).toBe(
      'inventory_full',
    );

    // 满 6 格且无部件时买成品应因背包已满被拒，但 canAfford 仍准确反映金币充足
    const fullBagNoComponent = buildShopPanelViewModel({
      gold: 1500,
      inventory: [
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'astral_scepter',
    });
    expect(fullBagNoComponent.recipeTree?.canAfford).toBe(true);
    expect(fullBagNoComponent.recipeTree?.canBuy).toBe(false);
    expect(fullBagNoComponent.recipeTree?.cannotBuyReason).toBe('inventory_full');

    // 非营市可交易状态
    const closedShop = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    expect(closedShop.shopAccessible).toBe(false);
    expect(closedShop.selectedDetail.canAfford).toBe(true);
    expect(closedShop.selectedDetail.canBuy).toBe(false);
    expect(closedShop.selectedDetail.cannotBuyReason).toBe('shop_unavailable');
  });

  it('builds basic item buildsInto upgrade paths with accurate partner ownership & net cost', () => {
    const vm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 700,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'iron_blade',
    });

    expect(vm.recipeTree).toBeNull();
    expect(vm.selectedDetail.isBasic).toBe(true);
    expect(vm.buildsInto).toHaveLength(getUpgradesFromItem('iron_blade').length);
    expect(vm.buildsInto).toHaveLength(3);

    const byId = new Map(vm.buildsInto.map((u) => [u.itemId, u]));
    // 追风反曲弓：已有自身 + 已有搭档(疾弦) -> 净价 550，可买
    expect(byId.get('gale_recurve')).toMatchObject({
      isRecommended: true,
      selfOwned: true,
      partnerId: 'swift_bowstring',
      partnerOwned: true,
      netCost: 550,
      savedGold: 600,
      canAfford: true,
      canBuy: true,
    });
    // 破城重剑（双相同基础件）：背包仅 1 把短刃，故另一半搭档件为未拥有，净价 900
    expect(byId.get('breaker_greatsword')).toMatchObject({
      isRecommended: true,
      selfOwned: true,
      partnerId: 'iron_blade',
      partnerOwned: false,
      netCost: 900,
      savedGold: 300,
      canAfford: false,
      canBuy: false,
    });
    // 赤潮饮血刃：搭档(余烬利齿)未拥有 -> 净价 950
    expect(byId.get('crimson_cleaver')).toMatchObject({
      isRecommended: false,
      selfOwned: true,
      partnerId: 'ember_fang',
      partnerOwned: false,
      netCost: 950,
      savedGold: 300,
      canAfford: false,
    });

    // 推荐成品排在 buildsInto 前部
    expect(vm.buildsInto[0]?.isRecommended).toBe(true);
    expect(vm.buildsInto[1]?.isRecommended).toBe(true);
    expect(vm.buildsInto[2]?.isRecommended).toBe(false);

    // 拥有 2 把短刃时，破城重剑的另一半搭档件也标记为已拥有
    const twoBlades = buildShopPanelViewModel({
      gold: 650,
      inventory: ['iron_blade', 'iron_blade'],
      selectedItemId: 'iron_blade',
    });
    const breakerOption = twoBlades.buildsInto.find(
      (u) => u.itemId === 'breaker_greatsword',
    );
    expect(breakerOption).toMatchObject({
      selfOwned: true,
      partnerId: 'iron_blade',
      partnerOwned: true,
      netCost: 600,
      savedGold: 600,
      canBuy: true,
    });

    // 全部 8 件基础装备均有至少 1 条可合成去向
    for (const basic of BASIC_ITEMS) {
      const basicVm = buildShopPanelViewModel({
        gold: 500,
        inventory: [],
        selectedItemId: basic.id as ItemId,
      });
      expect(basicVm.buildsInto.length).toBe(
        getUpgradesFromItem(basic.id).length,
      );
      expect(basicVm.buildsInto.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('filters hero recommended items accurately across all heroes and supports all category tabs', () => {
    for (const hero of HERO_LIST) {
      const vm = buildShopPanelViewModel({
        heroId: hero.id,
        gold: 500,
        inventory: [],
        filter: 'recommended',
      });
      expect(vm.heroId).toBe(hero.id);
      expect(vm.heroName).toBe(hero.name);
      expect(vm.recommendedItemIds).toEqual(hero.recommendedItems);
      expect(vm.filteredItems.map((entry) => entry.itemId)).toEqual(
        hero.recommendedItems,
      );
      expect(vm.filteredItems.every((entry) => entry.isRecommended)).toBe(true);
      // 未指定 selectedItemId 时默认选中首个推荐成品
      expect(vm.selectedItemId).toBe(hero.recommendedItems[0]);
    }

    // 确认不同英雄推荐互有区分（风翎 vs 星火术士 vs 铁壁）
    const wpRec = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [],
      filter: 'recommended',
    });
    const ssRec = buildShopPanelViewModel({
      heroId: 'starspark',
      gold: 500,
      inventory: [],
      filter: 'recommended',
    });
    const iwRec = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 500,
      inventory: [],
      filter: 'recommended',
    });
    expect(wpRec.filteredItems.map((e) => e.itemId)).toEqual([
      'strider_greaves',
      'gale_recurve',
      'breaker_greatsword',
      'night_stiletto',
    ]);
    expect(ssRec.filteredItems.map((e) => e.itemId)).toEqual([
      'starstep_boots',
      'chronicle_codex',
      'void_prism',
      'astral_scepter',
    ]);
    expect(iwRec.filteredItems.map((e) => e.itemId)).toEqual([
      'steadfast_treads',
      'fortress_cuirass',
      'warden_mantle',
      'bastion_aegis',
    ]);

    // 校验 7 个筛选标签完整性与全量覆盖
    expect(SHOP_FILTERS.map((f) => f.id)).toEqual([
      'all',
      'recommended',
      'basic',
      'attack',
      'magic',
      'defense',
      'utility',
    ]);
    const allVm = buildShopPanelViewModel({ gold: 500, inventory: [], filter: 'all' });
    const basicVm = buildShopPanelViewModel({ gold: 500, inventory: [], filter: 'basic' });
    const atkVm = buildShopPanelViewModel({ gold: 500, inventory: [], filter: 'attack' });
    const magVm = buildShopPanelViewModel({ gold: 500, inventory: [], filter: 'magic' });
    const defVm = buildShopPanelViewModel({ gold: 500, inventory: [], filter: 'defense' });
    const utilVm = buildShopPanelViewModel({ gold: 500, inventory: [], filter: 'utility' });

    expect(allVm.filteredItems).toHaveLength(24);
    expect(basicVm.filteredItems).toHaveLength(8);
    expect(basicVm.filteredItems.every((e) => e.isBasic)).toBe(true);
    expect(
      atkVm.filteredItems.length +
        magVm.filteredItems.length +
        defVm.filteredItems.length +
        utilVm.filteredItems.length,
    ).toBe(24);
    // 机动鞋履可在「功能·机动」页签下访问
    expect(utilVm.filteredItems.some((e) => e.itemId === 'wind_boots')).toBe(true);
    expect(utilVm.filteredItems.some((e) => e.itemId === 'strider_greaves')).toBe(
      true,
    );
  });

  it('computes 0 / 165 / 500+ prep interest and sanitizes malformed or non-finite inputs', () => {
    const at0 = buildShopPanelViewModel({ gold: 0, inventory: [] });
    expect(at0.interest).toMatchObject({
      currentGold: 0,
      nextWaveInterest: 0,
      maxInterest: 25,
      isCapped: false,
      nextThresholdGold: 100,
      goldToNextStep: 100,
      nextTierInterest: 5,
      filledPips: 0,
      totalPips: 5,
      progressToNextStepPct: 0,
    });

    const at165 = buildShopPanelViewModel({ gold: 165, inventory: [] });
    expect(at165.interest).toMatchObject({
      currentGold: 165,
      nextWaveInterest: 5,
      isCapped: false,
      nextThresholdGold: 200,
      goldToNextStep: 35,
      nextTierInterest: 10,
      filledPips: 1,
      progressToNextStepPct: 65,
    });

    const at499 = buildShopPanelViewModel({ gold: 499, inventory: [] });
    expect(at499.interest).toMatchObject({
      nextWaveInterest: 20,
      isCapped: false,
      nextThresholdGold: 500,
      goldToNextStep: 1,
      nextTierInterest: 25,
      filledPips: 4,
    });

    const at500 = buildShopPanelViewModel({ gold: 500, inventory: [] });
    expect(at500.interest).toMatchObject({
      currentGold: 500,
      nextWaveInterest: 25,
      isCapped: true,
      nextThresholdGold: null,
      goldToNextStep: 0,
      nextTierInterest: 25,
      filledPips: 5,
      progressToNextStepPct: 100,
    });
    expect(at500.interest.hintText).toContain('上限');
    expect(at500.interest.hintText).toContain('25');

    const at780 = buildShopPanelViewModel({ gold: 780, inventory: [] });
    expect(at780.interest).toMatchObject({
      currentGold: 780,
      nextWaveInterest: 25,
      isCapped: true,
      nextThresholdGold: null,
      goldToNextStep: 0,
      filledPips: 5,
    });

    // 非法/非有限值清洗（NaN、负数、Infinity、原型链键、越界背包、非法筛选）
    for (const badGold of [Number.NaN, -120, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const clean = buildShopPanelViewModel({
        heroId: '__proto__',
        gold: badGold,
        inventory: ['toString', 'iron_blade', 'not_a_real_item', 'mana_bell'],
        selectedItemId: 'constructor',
        filter: 'malicious_tab' as ShopFilter,
      });
      expect(clean.gold).toBe(0);
      expect(clean.heroId).toBeNull();
      expect(clean.recommendedItemIds).toEqual([]);
      expect(clean.filter).toBe('all');
      expect(clean.inventory).toEqual(['iron_blade', 'mana_bell']);
      expect(clean.usedSlots).toBe(2);
      expect(clean.maxSlots).toBe(MAX_INVENTORY_SLOTS);
      expect(clean.interest.nextWaveInterest).toBe(0);
      expect(clean.interest.goldToNextStep).toBe(100);
      expect(clean.selectedItemId).toBe('breaker_greatsword');
    }

    // 小数金币向下取整，保证门槛差额与利息完全一致
    const fractional = buildShopPanelViewModel({ gold: 165.9, inventory: [] });
    expect(fractional.gold).toBe(165);
    expect(fractional.interest.goldToNextStep).toBe(35);

    // 底部 6 格背包与 70% 出售返还金额校验
    const bagVm = buildShopPanelViewModel({
      gold: 400,
      inventory: ['iron_blade', 'mana_bell', 'breaker_greatsword'],
      selectedItemId: 'breaker_greatsword',
    });
    expect(bagVm.inventorySlots).toHaveLength(MAX_INVENTORY_SLOTS);
    expect(bagVm.inventorySlots[0]).toMatchObject({
      slotIndex: 0,
      itemId: 'iron_blade',
      sellValue: 210,
      sellRefundPercent: SELL_REFUND_PERCENT,
      isConsumedBySelected: true,
    });
    expect(bagVm.inventorySlots[1]).toMatchObject({
      slotIndex: 1,
      itemId: 'mana_bell',
      sellValue: 196,
      isConsumedBySelected: false,
    });
    expect(bagVm.inventorySlots[2]).toMatchObject({
      slotIndex: 2,
      itemId: 'breaker_greatsword',
      sellValue: 840,
      isSelected: true,
    });
    expect(bagVm.inventorySlots[3]?.item).toBeNull();
    expect(bagVm.inventorySlots[3]?.sellValue).toBe(0);
  });
});

describe('renderItemIconSvg & XSS sanitization', () => {
  it('renders 24 distinct procedural bronze-astrolabe SVGs for all catalog items', () => {
    const rendered = new Set<string>();
    for (const item of ITEM_LIST) {
      const svg = renderItemIconSvg(item.iconShape, item.accentColor, item.tier);
      expect(svg).toContain('<svg');
      expect(svg).toContain('</svg>');
      expect(svg).toContain(item.accentColor);
      if (item.tier === 2) {
        expect(svg).toContain('stroke-dasharray');
      }
      rendered.add(svg);
    }
    expect(rendered.size).toBe(24);
  });

  it('rejects XSS payloads and malformed colors in renderItemIconSvg, sanitizeHexColor, and escapeHtml', () => {
    const xssPayloads = [
      '"><script>alert(1)</script>',
      '" onload="alert(1)',
      'javascript:alert(1)',
      'url(#malicious)',
      '#12345',
      '#ZZZZZZ',
      'red',
      '',
    ];

    for (const payload of xssPayloads) {
      expect(sanitizeHexColor(payload)).toBe('#d8a24a');
      const svg = renderItemIconSvg('greatsword', payload, 2);
      expect(svg).toContain('<svg');
      expect(svg).toContain('#d8a24a');
      expect(svg).not.toContain('<script');
      expect(svg).not.toContain('onload=');
      expect(svg).not.toContain('javascript:');
      expect(svg).not.toContain('url(');
    }

    // 恶意 iconShape 不会插值进 SVG，退回安全几何星盘图腾
    const badShapeSvg = renderItemIconSvg(
      '<img src=x onerror=alert(1)>',
      '#60A5FA',
      1,
    );
    expect(badShapeSvg).toContain('<svg');
    expect(badShapeSvg).toContain('#60A5FA');
    expect(badShapeSvg).not.toContain('<img');
    expect(badShapeSvg).not.toContain('onerror');

    // escapeHtml 严格转义所有 HTML 关键字符
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );
  });
});

describe('Camp Market end-to-end SimWorld buy / craft / sell flow', () => {
  it('buys components, applies 2-to-1 net discount, crafts finished item boosting stats, and refunds 70% on sell', () => {
    const heroSystem = createHeroSystem();
    let grantedBudget = false;
    const hooks: HeroModuleHooks = {
      ...heroSystem.hooks,
      onHeroTick(ctx: SimContext, hero: UnitState): void {
        if (hero.isPlayer && !grantedBudget) {
          grantedBudget = true;
          ctx.addGold(1200, 'test_shop_budget');
        }
        heroSystem.hooks.onHeroTick?.(ctx, hero);
      },
    };

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['windplume'],
      hooks,
    });
    world.step();

    const v0 = world.getWorldView();
    const heroId = v0.playerHeroId;
    const hero0 = v0.units.find((u) => u.id === heroId)!;
    const baseAd = hero0.attackDamage;
    const baseAs = hero0.attackSpeed;
    expect(v0.economy.gold).toBe(1350);

    // 1. 买基础件：精铁短刃 (300g) + 疾弦 (300g) -> 剩 750g
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'iron_blade' });
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'swift_bowstring' });
    world.step();

    const v1 = world.getWorldView();
    const hero1 = v1.units.find((u) => u.id === heroId)!;
    expect(v1.economy.gold).toBe(750);
    expect(hero1.items).toEqual(['iron_blade', 'swift_bowstring']);

    // 视图模型实时反映 2/2 部件已备齐、自动折抵 600g、净价 550g 且两格槽位标折抵
    const vmPreCraft = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: v1.economy.gold,
      inventory: hero1.items ?? [],
      selectedItemId: 'gale_recurve',
    });
    expect(vmPreCraft.recipeTree?.ownedComponentCount).toBe(2);
    expect(vmPreCraft.recipeTree?.savedGold).toBe(600);
    expect(vmPreCraft.recipeTree?.netCost).toBe(550);
    expect(vmPreCraft.recipeTree?.canBuy).toBe(true);
    expect(vmPreCraft.inventorySlots[0]?.isConsumedBySelected).toBe(true);
    expect(vmPreCraft.inventorySlots[1]?.isConsumedBySelected).toBe(true);

    // 2. 一键合成追风反曲弓：扣净价 550g -> 剩 200g，2 格部件合并为 1 格成品，属性跃升
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'gale_recurve' });
    world.step();

    const v2 = world.getWorldView();
    const hero2 = v2.units.find((u) => u.id === heroId)!;
    expect(v2.economy.gold).toBe(200);
    expect(hero2.items).toEqual(['gale_recurve']);
    expect(hero2.attackDamage).toBeGreaterThan(baseAd + 20);
    expect(hero2.attackSpeed).toBeGreaterThan(baseAs + 0.3);

    // 3. 出售成品：按 70% 原价返还 805g -> 持金 1005g，清空背包并回调基础属性
    world.enqueueCommand({ type: 'sell_item', heroId, slotIndex: 0 });
    world.step();

    const v3 = world.getWorldView();
    const hero3 = v3.units.find((u) => u.id === heroId)!;
    expect(v3.economy.gold).toBe(1005);
    expect(hero3.items).toEqual([]);
    expect(hero3.attackDamage).toBeCloseTo(baseAd, 5);
    expect(hero3.attackSpeed).toBeCloseTo(baseAs, 5);
  });

  it('flags all 16 finished item passives as implemented and rejects unknown passive IDs', () => {
    expect(FINISHED_ITEMS).toHaveLength(16);
    expect(IMPLEMENTED_ITEM_PASSIVE_IDS.size).toBe(16);
    for (const item of FINISHED_ITEMS) {
      expect(typeof item.passiveId).toBe('string');
      expect(isItemPassiveImplemented(item.passiveId)).toBe(true);
    }
    expect(isItemPassiveImplemented('unknown_passive')).toBe(false);
    expect(isItemPassiveImplemented('')).toBe(false);
    expect(isItemPassiveImplemented(undefined)).toBe(false);
  });

  it('renders clear A + B + combine-fee = finished item equations, owned checkmarks, and net payable difference in detail HTML', () => {
    // 0 件已有部件：展示完整 精铁短刃 300g + 疾弦 300g + 合成差价 550g = 追风反曲弓 1150g
    const vm0 = buildShopPanelViewModel({
      gold: 1200,
      inventory: [],
      selectedItemId: 'gale_recurve',
    });
    const html0 = renderShopDetailHtml(vm0);
    expect(html0).toContain('data-testid="recipe-formula"');
    expect(html0).toContain('精铁短刃 300g');
    expect(html0).toContain('疾弦 300g');
    expect(html0).toContain('合成差价 550g');
    expect(html0).toContain('>=');
    expect(html0).toContain('追风反曲弓 1150g');
    expect(html0).not.toContain('bl-shop-comp-owned-badge');

    // 1 件已有部件：已拥有小件高亮打勾 + 删除线原价 + 实付差价 850g（已抵 300g）
    const vm1 = buildShopPanelViewModel({
      gold: 900,
      inventory: ['iron_blade'],
      selectedItemId: 'gale_recurve',
    });
    const html1 = renderShopDetailHtml(vm1);
    expect(html1).toContain('bl-shop-comp-node--owned');
    expect(html1).toContain('✓ 已拥有');
    expect(html1).toContain('槽1 · 已折抵 300g');
    expect(html1).toContain('✓ 精铁短刃 <s class="bl-shop-formula-orig">300g</s>');
    expect(html1).toContain('疾弦 300g');
    expect(html1).toContain('实付 850g');
    expect(html1).toContain('已抵 300g');
    expect(html1).toContain('实付差价 850g');
    expect(html1).toContain('bl-shop-detail-pay-tag');

    // 2 件全齐：两个小件均打勾高亮，实付差价等于合成差价 550g
    const vm2 = buildShopPanelViewModel({
      gold: 600,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'gale_recurve',
    });
    const html2 = renderShopDetailHtml(vm2);
    expect(html2).toContain('✓ 精铁短刃 <s class="bl-shop-formula-orig">300g</s>');
    expect(html2).toContain('✓ 疾弦 <s class="bl-shop-formula-orig">300g</s>');
    expect(html2).toContain('已备齐 2/2 · 实付差价 550g');
    expect(html2).toContain('实付 550g');
    expect(html2).toContain('已抵 600g');

    // 双相同小件配方（破城重剑）仅持 1 把短刃时：仅槽 0 打勾高亮，槽 1 标未拥有需补 300g
    const dupVm = buildShopPanelViewModel({
      gold: 900,
      inventory: ['iron_blade'],
      selectedItemId: 'breaker_greatsword',
    });
    const dupHtml = renderShopDetailHtml(dupVm);
    expect(dupHtml).toContain('✓ 精铁短刃 <s class="bl-shop-formula-orig">300g</s>');
    expect(dupHtml).toContain('未拥有 · 需补 300g');
    expect(dupHtml).toContain('合成差价 600g');
    expect(dupHtml).toContain('实付 900g');

    // 基础件视角（buildsInto）：同时标出本件打勾、搭档打勾/标价、合成差价与实付价
    const basicVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 700,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'iron_blade',
    });
    const basicHtml = renderShopDetailHtml(basicVm);
    expect(basicHtml).toContain('data-testid="builds-into"');
    expect(basicHtml).toContain('✓ 精铁短刃');
    expect(basicHtml).toContain('✓ 疾弦');
    expect(basicHtml).toContain('+ 差价 550g');
    expect(basicHtml).toContain('实付 550g');
    expect(basicHtml).toContain('余烬利齿 350g');
    expect(basicHtml).toContain('+ 差价 600g');
    expect(basicHtml).toContain('实付 950g');

    // 低金币场景：单件快捷按钮用紧凑「还差 Xg」（完整原因在 title），主按钮显式标出「实付差价 Xg（还差 Yg）」
    const lowGoldVm = buildShopPanelViewModel({
      gold: 150,
      inventory: ['iron_blade'],
      selectedItemId: 'breaker_greatsword',
    });
    const lowGoldHtml = renderShopDetailHtml(lowGoldVm);
    expect(lowGoldHtml).toContain('title="金币不足（还差 150g）"');
    expect(lowGoldHtml).toContain('>还差 150g</button>');
    expect(lowGoldHtml).toContain('破城重剑 · 实付差价 900g（还差 750g）');

    // 边界：已拥有部件若 matchedSlotIndex 为 null，不误标为「槽1」
    const nullSlotVm = {
      ...vm1,
      selectedDetail: {
        ...vm1.selectedDetail,
        recipeTree: vm1.selectedDetail.recipeTree
          ? {
              ...vm1.selectedDetail.recipeTree,
              components: vm1.selectedDetail.recipeTree.components.map((c) =>
                c.owned ? { ...c, matchedSlotIndex: null } : c,
              ),
            }
          : null,
      },
    };
    const nullSlotHtml = renderShopDetailHtml(nullSlotVm);
    expect(nullSlotHtml).toContain('已拥有 · 已折抵 300g');
    expect(nullSlotHtml).not.toContain('槽1 · 已折抵');

    // 未持有基础件视角：本件与搭档件未拥有样式一致
    const unownedBasicVm = buildShopPanelViewModel({
      gold: 500,
      inventory: [],
      selectedItemId: 'iron_blade',
    });
    const unownedBasicHtml = renderShopDetailHtml(unownedBasicVm);
    expect(unownedBasicHtml).toContain(
      'class="bl-shop-partner-pill bl-shop-partner-pill--missing">精铁短刃 300g<',
    );
  });

  it('[P1-4b] switches finished passive badge from live green to amber warning when owned, warns on duplicate buys & extra boots, and keeps recipe clarity', () => {
    // 1. 全部 16 件成品：未持有时均亮绿色「实战生效」并标「唯一被动」；已持有（ownedCount >= 1）时切换为琥珀警告且不再误亮 --live
    for (const finished of FINISHED_ITEMS) {
      const unownedVm = buildShopPanelViewModel({
        gold: 2000,
        inventory: [],
        selectedItemId: finished.id as ItemId,
      });
      const unownedHtml = renderShopDetailHtml(unownedVm);
      expect(unownedHtml).toContain(
        '<span class="bl-shop-passive-unique">唯一被动</span>',
      );
      expect(unownedHtml).toContain(
        '<span class="bl-shop-passive-status bl-shop-passive-status--live">实战生效</span>',
      );
      expect(unownedHtml).not.toContain('bl-shop-passive-status--warn');
      expect(unownedHtml).not.toContain('已持有 · 唯一被动不叠加');
      expect(unownedHtml).not.toContain('data-testid="shop-dup-warning"');
      expect(unownedHtml).not.toContain('bl-shop-primary-cta--warn');

      const ownedVm = buildShopPanelViewModel({
        gold: 2000,
        inventory: [finished.id as ItemId],
        selectedItemId: finished.id as ItemId,
      });
      const ownedHtml = renderShopDetailHtml(ownedVm);
      expect(ownedHtml).toContain(
        '<span class="bl-shop-passive-status bl-shop-passive-status--warn">已持有 · 唯一被动不叠加</span>',
      );
      expect(ownedHtml).not.toContain('bl-shop-passive-status--live');
      expect(ownedHtml).not.toContain('>实战生效<');
      expect(ownedHtml).toContain('bl-shop-passive-box--warn');
      expect(ownedHtml).toContain('bl-shop-badge--owned-warn');
      expect(ownedHtml).toContain('data-testid="shop-dup-warning"');
      expect(ownedHtml).toContain(`${finished.combineCost}g 合成费`);
      expect(ownedHtml).toContain('bl-shop-primary-cta--warn');
      expect(ownedHtml).toContain('仍要重复购买');
      expect(ownedHtml).toContain('唯一被动不叠加');
    }

    // 2. 已持有成品且同时持有散件可折抵合成时，主按钮清晰标出「仍要重复合成」与差价提示
    const ownedWithCompVm = buildShopPanelViewModel({
      gold: 1000,
      inventory: ['breaker_greatsword', 'iron_blade'],
      selectedItemId: 'breaker_greatsword',
    });
    const ownedWithCompHtml = renderShopDetailHtml(ownedWithCompVm);
    expect(ownedWithCompHtml).toContain(
      '<span class="bl-shop-passive-status bl-shop-passive-status--warn">已持有 · 唯一被动不叠加</span>',
    );
    expect(ownedWithCompHtml).toContain(
      '仍要重复合成 · 破城重剑（实付差价 900g · 唯一被动不叠加）',
    );
    expect(ownedWithCompHtml).toContain('已备齐 1/2 · 实付差价 900g（已抵 300g · 含缺件直购）');
    expect(ownedWithCompHtml).toContain('bl-shop-formula-chip--missing');

    // 3. 已持有成品但金币不足（不可买）时，同样不得误亮绿色 --live，必须显示琥珀警告
    const ownedBrokeVm = buildShopPanelViewModel({
      gold: 100,
      inventory: ['astral_scepter'],
      selectedItemId: 'astral_scepter',
    });
    const ownedBrokeHtml = renderShopDetailHtml(ownedBrokeVm);
    expect(ownedBrokeHtml).toContain(
      '<span class="bl-shop-passive-status bl-shop-passive-status--warn">已持有 · 唯一被动不叠加</span>',
    );
    expect(ownedBrokeHtml).not.toContain('bl-shop-passive-status--live');
    expect(ownedBrokeHtml).toContain('data-testid="shop-dup-warning"');

    // 4. 鞋履移速唯一取最高规则提示：
    //    - 持有风履并查看奔雷行军靴（风履将被消耗升级）-> 无多余鞋履警告，保持绿标实战生效
    const upgradingBootVm = buildShopPanelViewModel({
      gold: 1000,
      inventory: ['wind_boots'],
      selectedItemId: 'strider_greaves',
    });
    const upgradingBootHtml = renderShopDetailHtml(upgradingBootVm);
    expect(upgradingBootHtml).toContain('bl-shop-passive-status--live');
    expect(upgradingBootHtml).not.toContain('data-testid="shop-mobility-warning"');
    expect(upgradingBootHtml).not.toContain('data-testid="shop-dup-warning"');

    //    - 已持有奔雷行军靴时查看另一双成靴（踏星法履）-> 踏星法履被动本身未持有保持实战生效，同时弹出移速不叠加提示
    const secondDifferentBootVm = buildShopPanelViewModel({
      gold: 1500,
      inventory: ['strider_greaves'],
      selectedItemId: 'starstep_boots',
    });
    const secondDifferentBootHtml = renderShopDetailHtml(secondDifferentBootVm);
    expect(secondDifferentBootHtml).toContain('bl-shop-passive-status--live');
    expect(secondDifferentBootHtml).toContain('data-testid="shop-mobility-warning"');
    expect(secondDifferentBootHtml).toContain('奔雷行军靴');
    expect(secondDifferentBootHtml).toContain('鞋履与烽火传令号的平铺移速及脱战移速均取最高值，不叠加');

    //    - 已持有奔雷行军靴时查看同属行风草履派生的烽火传令号 -> 弹出移速不叠加提示（不再放任双移速装误导）
    const hornWithBootVm = buildShopPanelViewModel({
      gold: 1500,
      inventory: ['strider_greaves'],
      selectedItemId: 'beacon_horn',
    });
    const hornWithBootHtml = renderShopDetailHtml(hornWithBootVm);
    expect(hornWithBootHtml).toContain('bl-shop-passive-status--live');
    expect(hornWithBootHtml).toContain('data-testid="shop-mobility-warning"');
    expect(hornWithBootHtml).toContain('奔雷行军靴');

    //    - 持有行风草履并升级烽火传令号（行风草履将被消耗）-> 无多余移速警告，保持绿标实战生效
    const upgradingHornVm = buildShopPanelViewModel({
      gold: 1200,
      inventory: ['wind_boots'],
      selectedItemId: 'beacon_horn',
    });
    const upgradingHornHtml = renderShopDetailHtml(upgradingHornVm);
    expect(upgradingHornHtml).toContain('bl-shop-passive-status--live');
    expect(upgradingHornHtml).not.toContain('data-testid="shop-mobility-warning"');
    expect(upgradingHornHtml).not.toContain('data-testid="shop-dup-warning"');

    //    - 已持有烽火传令号再重复看烽火传令号 -> 警告明确指出行风草履派生移速与唯一被动均不叠加
    const dupHornVm = buildShopPanelViewModel({
      gold: 1500,
      inventory: ['beacon_horn'],
      selectedItemId: 'beacon_horn',
    });
    const dupHornHtml = renderShopDetailHtml(dupHornVm);
    expect(dupHornHtml).toContain('data-testid="shop-dup-warning"');
    expect(dupHornHtml).toContain('行风草履派生移速与唯一被动');

    //    - 已持有奔雷行军靴时查看非鞋履派生移速装（追风反曲弓，+15 MS）-> 无鞋履不叠加误报
    const recurveWithBootVm = buildShopPanelViewModel({
      gold: 1500,
      inventory: ['strider_greaves'],
      selectedItemId: 'gale_recurve',
    });
    const recurveWithBootHtml = renderShopDetailHtml(recurveWithBootVm);
    expect(recurveWithBootHtml).toContain('bl-shop-passive-status--live');
    expect(recurveWithBootHtml).not.toContain('data-testid="shop-mobility-warning"');

    //    - 已持有行风草履时再看行风草履 -> 弹出多双鞋履移速不叠加提示
    const dupWindBootsVm = buildShopPanelViewModel({
      gold: 500,
      inventory: ['wind_boots'],
      selectedItemId: 'wind_boots',
    });
    const dupWindBootsHtml = renderShopDetailHtml(dupWindBootsVm);
    expect(dupWindBootsHtml).toContain('data-testid="shop-mobility-warning"');
    expect(dupWindBootsHtml).toContain('行风草履');
  });

  it('[Shop Validation · 攻击品类] validates all 6 attack items: catalog filter, 2-to-1 recipes, basic upgrade owned badges, and duplicate-owned amber consistency', () => {
    // 1. 攻击分类精确覆盖 2 件基础件 + 4 件成品 = 6 件
    const attackTabVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'attack',
      heroId: 'windplume',
    });
    const attackIds = attackTabVm.filteredItems.map((entry) => entry.itemId);
    expect(attackIds).toEqual([
      'iron_blade',
      'swift_bowstring',
      'breaker_greatsword',
      'gale_recurve',
      'crimson_cleaver',
      'night_stiletto',
    ]);

    // 2. 逐件校验全部 4 件攻击成品在 0/1/2 散件与已持有状态下的价格、折抵、被动标与重复购买警示
    const attackFinishedSpecs: readonly {
      id: ItemId;
      recipe: readonly [ItemId, ItemId];
      fullCost: number;
      combineCost: number;
      firstDiscount: number;
      secondDiscount: number;
    }[] = [
      {
        id: 'breaker_greatsword',
        recipe: ['iron_blade', 'iron_blade'],
        fullCost: 1200,
        combineCost: 600,
        firstDiscount: 300,
        secondDiscount: 600,
      },
      {
        id: 'gale_recurve',
        recipe: ['iron_blade', 'swift_bowstring'],
        fullCost: 1150,
        combineCost: 550,
        firstDiscount: 300,
        secondDiscount: 600,
      },
      {
        id: 'crimson_cleaver',
        recipe: ['iron_blade', 'ember_fang'],
        fullCost: 1250,
        combineCost: 600,
        firstDiscount: 300,
        secondDiscount: 650,
      },
      {
        id: 'night_stiletto',
        recipe: ['swift_bowstring', 'ember_fang'],
        fullCost: 1200,
        combineCost: 550,
        firstDiscount: 300,
        secondDiscount: 650,
      },
    ];

    for (const spec of attackFinishedSpecs) {
      const vm0 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [],
        filter: 'attack',
        selectedItemId: spec.id,
      });
      expect(vm0.recipeTree?.fullCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.combineCost).toBe(spec.combineCost);
      expect(vm0.recipeTree?.netCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.savedGold).toBe(0);
      expect(renderShopDetailHtml(vm0)).toContain('bl-shop-passive-status--live');

      const vm1 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.recipe[0]],
        filter: 'attack',
        selectedItemId: spec.id,
      });
      expect(vm1.recipeTree?.ownedComponentCount).toBe(1);
      expect(vm1.recipeTree?.savedGold).toBe(spec.firstDiscount);
      expect(vm1.recipeTree?.netCost).toBe(spec.fullCost - spec.firstDiscount);

      const vm2 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [...spec.recipe],
        filter: 'attack',
        selectedItemId: spec.id,
      });
      expect(vm2.recipeTree?.ownedComponentCount).toBe(2);
      expect(vm2.recipeTree?.savedGold).toBe(spec.secondDiscount);
      expect(vm2.recipeTree?.netCost).toBe(spec.combineCost);

      // 已持有该攻击成品时：右侧切琥珀警告 + 零 --live；点击基础件查看去向时升级卡亦显琥珀已有标记
      const vmOwned = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.id],
        filter: 'attack',
        selectedItemId: spec.id,
      });
      const ownedHtml = renderShopDetailHtml(vmOwned);
      expect(ownedHtml).toContain('bl-shop-passive-status--warn');
      expect(ownedHtml).not.toContain('bl-shop-passive-status--live');
      expect(ownedHtml).toContain('data-testid="shop-dup-warning"');
      expect(ownedHtml).toContain(`避免白亏 ${spec.combineCost}g 合成费`);
    }

    // 3. 基础攻击件「精铁短刃」的升级去向列表在已持有破城重剑/追风反曲弓时，升级卡显示琥珀已有标记且未持有项不误标
    const ironBladeWithOwnedVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['breaker_greatsword', 'gale_recurve', 'iron_blade'],
      filter: 'attack',
      selectedItemId: 'iron_blade',
    });
    const upgradeById = new Map(
      ironBladeWithOwnedVm.buildsInto.map((u) => [u.itemId, u]),
    );
    expect(upgradeById.get('breaker_greatsword')?.ownedCount).toBe(1);
    expect(upgradeById.get('gale_recurve')?.ownedCount).toBe(1);
    expect(upgradeById.get('crimson_cleaver')?.ownedCount).toBe(0);
    const ironBladeDetailHtml = renderShopDetailHtml(ironBladeWithOwnedVm);
    expect(ironBladeDetailHtml).toContain('bl-shop-badge--owned-warn');
    expect(ironBladeDetailHtml).toContain('已有×1');

    // 4. 左侧目录卡对已持有攻击成品使用琥珀已有标并关闭绿框诱购高亮；基础件仍保持正常绿标
    const catalogVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['gale_recurve', 'iron_blade'],
      filter: 'attack',
      selectedItemId: 'gale_recurve',
      heroId: 'windplume',
    });
    const galeEntry = catalogVm.filteredItems.find((e) => e.itemId === 'gale_recurve')!;
    const galeCardHtml = renderCatalogCardHtml(galeEntry);
    expect(galeCardHtml).not.toContain('bl-shop-item-card--affordable');
    expect(galeCardHtml).toContain('bl-shop-owned-tag--warn');
    expect(galeCardHtml).toContain('已有×1');

    const bladeEntry = catalogVm.filteredItems.find((e) => e.itemId === 'iron_blade')!;
    const bladeCardHtml = renderCatalogCardHtml(bladeEntry);
    expect(bladeCardHtml).not.toContain('bl-shop-owned-tag--warn');
    expect(bladeCardHtml).toContain('bl-shop-owned-tag');
    expect(bladeCardHtml).toContain('已有×1');

    // 未持有但买得起的攻击成品仍亮绿框诱购提示
    const breakerEntry = catalogVm.filteredItems.find((e) => e.itemId === 'breaker_greatsword')!;
    const breakerCardHtml = renderCatalogCardHtml(breakerEntry);
    expect(breakerCardHtml).toContain('bl-shop-item-card--affordable');
    expect(breakerCardHtml).not.toContain('bl-shop-owned-tag--warn');
  });

  it('[Shop Validation · 法术品类] validates all 4 magic items: catalog filter, recommended defaults, duplicate-shard astral_scepter 0/1/2 discounts, progress tooltip, and owned amber consistency', () => {
    // 1. 法术分类精确覆盖 1 件基础件 + 3 件成品 = 4 件；星火术士与灯语者默认按推荐顺序选中编年星典
    const starsparkMagicVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'magic',
      heroId: 'starspark',
    });
    expect(starsparkMagicVm.filteredItems.map((entry) => entry.itemId)).toEqual([
      'star_shard',
      'astral_scepter',
      'void_prism',
      'chronicle_codex',
    ]);
    expect(starsparkMagicVm.selectedItemId).toBe('chronicle_codex');
    expect(
      starsparkMagicVm.filteredItems
        .filter((e) => e.isRecommended)
        .map((e) => e.itemId),
    ).toEqual(['astral_scepter', 'void_prism', 'chronicle_codex']);

    const lanternMagicVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'magic',
      heroId: 'lanternkeeper',
    });
    expect(lanternMagicVm.selectedItemId).toBe('chronicle_codex');
    expect(
      lanternMagicVm.filteredItems
        .filter((e) => e.isRecommended)
        .map((e) => e.itemId),
    ).toEqual(['void_prism', 'chronicle_codex']);

    // 2. 逐件校验全部 3 件法术成品在 0/1/2 散件（含星图权杖双星尘碎晶同散件配方）与已持有态的折抵、title 提示与琥珀警告
    const magicFinishedSpecs: readonly {
      id: ItemId;
      recipe: readonly [ItemId, ItemId];
      fullCost: number;
      combineCost: number;
      firstDiscount: number;
      secondDiscount: number;
      expectedStatLabel: string;
    }[] = [
      {
        id: 'astral_scepter',
        recipe: ['star_shard', 'star_shard'],
        fullCost: 1250,
        combineCost: 650,
        firstDiscount: 300,
        secondDiscount: 600,
        expectedStatLabel: '法强 +72',
      },
      {
        id: 'void_prism',
        recipe: ['star_shard', 'ember_fang'],
        fullCost: 1200,
        combineCost: 550,
        firstDiscount: 300,
        secondDiscount: 650,
        expectedStatLabel: '法术穿透 +20',
      },
      {
        id: 'chronicle_codex',
        recipe: ['star_shard', 'mana_bell'],
        fullCost: 1100,
        combineCost: 520,
        firstDiscount: 300,
        secondDiscount: 580,
        expectedStatLabel: '冷却缩减 +18%',
      },
    ];

    for (const spec of magicFinishedSpecs) {
      const vm0 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [],
        filter: 'magic',
        selectedItemId: spec.id,
      });
      expect(vm0.recipeTree?.fullCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.combineCost).toBe(spec.combineCost);
      expect(vm0.recipeTree?.netCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.savedGold).toBe(0);
      const html0 = renderShopDetailHtml(vm0);
      expect(html0).toContain('bl-shop-passive-status--live');
      expect(html0).toContain(spec.expectedStatLabel);
      expect(html0).toContain('class="bl-shop-tree-progress" title="已备齐 0/2');

      const vm1 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.recipe[0]],
        filter: 'magic',
        selectedItemId: spec.id,
      });
      expect(vm1.recipeTree?.ownedComponentCount).toBe(1);
      expect(vm1.recipeTree?.savedGold).toBe(spec.firstDiscount);
      expect(vm1.recipeTree?.netCost).toBe(spec.fullCost - spec.firstDiscount);
      expect(vm1.recipeTree?.components[0]?.owned).toBe(true);
      expect(vm1.recipeTree?.components[1]?.owned).toBe(false);
      expect(renderShopDetailHtml(vm1)).toContain(
        `title="已备齐 1/2 · 实付差价 ${spec.fullCost - spec.firstDiscount}g（已抵 ${spec.firstDiscount}g · 含缺件直购）"`,
      );

      const vm2 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [...spec.recipe],
        filter: 'magic',
        selectedItemId: spec.id,
      });
      expect(vm2.recipeTree?.ownedComponentCount).toBe(2);
      expect(vm2.recipeTree?.savedGold).toBe(spec.secondDiscount);
      expect(vm2.recipeTree?.netCost).toBe(spec.combineCost);
      expect(vm2.recipeTree?.components.every((c) => c.owned)).toBe(true);

      const vmOwned = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.id],
        filter: 'magic',
        selectedItemId: spec.id,
      });
      const ownedHtml = renderShopDetailHtml(vmOwned);
      expect(ownedHtml).toContain('bl-shop-passive-status--warn');
      expect(ownedHtml).not.toContain('bl-shop-passive-status--live');
      expect(ownedHtml).toContain('data-testid="shop-dup-warning"');
      expect(ownedHtml).toContain(`避免白亏 ${spec.combineCost}g 合成费`);
    }

    // 3. 基础件「星尘碎晶」升级去向列表精确覆盖 3 件法术成品，同散件星图权杖仅 1 枚星尘碎晶时 selfOwned=true 且 partnerOwned=false
    const shardUpgradeVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['astral_scepter', 'star_shard'],
      filter: 'magic',
      selectedItemId: 'star_shard',
      heroId: 'starspark',
    });
    const magicUpgradeById = new Map(
      shardUpgradeVm.buildsInto.map((u) => [u.itemId, u]),
    );
    expect([...magicUpgradeById.keys()].sort()).toEqual([
      'astral_scepter',
      'chronicle_codex',
      'void_prism',
    ]);
    expect(magicUpgradeById.get('astral_scepter')?.ownedCount).toBe(1);
    expect(magicUpgradeById.get('astral_scepter')?.selfOwned).toBe(true);
    expect(magicUpgradeById.get('astral_scepter')?.partnerOwned).toBe(false);
    expect(magicUpgradeById.get('astral_scepter')?.netCost).toBe(950);
    expect(magicUpgradeById.get('void_prism')?.ownedCount).toBe(0);
    expect(magicUpgradeById.get('chronicle_codex')?.ownedCount).toBe(0);

    // 4. 左侧目录卡：已持有星图权杖切琥珀标并关绿框诱购，未持有破界星棱与基础星尘碎晶状态正确
    const astralEntry = shardUpgradeVm.filteredItems.find(
      (e) => e.itemId === 'astral_scepter',
    )!;
    const astralCardHtml = renderCatalogCardHtml(astralEntry);
    expect(astralCardHtml).not.toContain('bl-shop-item-card--affordable');
    expect(astralCardHtml).toContain('bl-shop-owned-tag--warn');

    const prismEntry = shardUpgradeVm.filteredItems.find((e) => e.itemId === 'void_prism')!;
    const prismCardHtml = renderCatalogCardHtml(prismEntry);
    expect(prismCardHtml).toContain('bl-shop-item-card--affordable');
    expect(prismCardHtml).not.toContain('bl-shop-owned-tag--warn');
  });

  it('[Shop Validation · 防御品类] validates all 6 defense items: catalog filter, hero defaults, duplicate-plate bastion_aegis, 5-upgrade oak_buckler, and owned amber consistency', () => {
    // 1. 防御分类精确覆盖 2 件基础件 + 4 件成品 = 6 件；铁壁默认选中烽垣重铠，断潮客默认选中余烬暖心甲
    const ironwallDefVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'defense',
      heroId: 'ironwall',
    });
    expect(ironwallDefVm.filteredItems.map((entry) => entry.itemId)).toEqual([
      'oak_buckler',
      'bronze_plate',
      'fortress_cuirass',
      'bastion_aegis',
      'warden_mantle',
      'ember_heart',
    ]);
    expect(ironwallDefVm.selectedItemId).toBe('fortress_cuirass');
    expect(
      ironwallDefVm.filteredItems
        .filter((e) => e.isRecommended)
        .map((e) => e.itemId),
    ).toEqual(['fortress_cuirass', 'bastion_aegis', 'warden_mantle']);

    const tidebreakerDefVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'defense',
      heroId: 'tidebreaker',
    });
    expect(tidebreakerDefVm.selectedItemId).toBe('ember_heart');
    expect(
      tidebreakerDefVm.filteredItems
        .filter((e) => e.isRecommended)
        .map((e) => e.itemId),
    ).toEqual(['ember_heart']);

    // 2. 逐件校验全部 4 件防御成品的 0/1/2 散件折抵（含星磐卫盾双青铜甲片同散件配方）、属性胶囊、进度 title 与重复持有琥珀警告
    const defenseFinishedSpecs: readonly {
      id: ItemId;
      recipe: readonly [ItemId, ItemId];
      fullCost: number;
      combineCost: number;
      firstDiscount: number;
      secondDiscount: number;
      expectedStatLabel: string;
    }[] = [
      {
        id: 'fortress_cuirass',
        recipe: ['oak_buckler', 'bronze_plate'],
        fullCost: 1150,
        combineCost: 530,
        firstDiscount: 300,
        secondDiscount: 620,
        expectedStatLabel: '护甲 +42',
      },
      {
        id: 'bastion_aegis',
        recipe: ['bronze_plate', 'bronze_plate'],
        fullCost: 1200,
        combineCost: 560,
        firstDiscount: 320,
        secondDiscount: 640,
        expectedStatLabel: '魔抗 +45',
      },
      {
        id: 'warden_mantle',
        recipe: ['oak_buckler', 'mana_bell'],
        fullCost: 1050,
        combineCost: 470,
        firstDiscount: 300,
        secondDiscount: 580,
        expectedStatLabel: '韧性 +25%',
      },
      {
        id: 'ember_heart',
        recipe: ['oak_buckler', 'ember_fang'],
        fullCost: 1150,
        combineCost: 500,
        firstDiscount: 300,
        secondDiscount: 650,
        expectedStatLabel: '生命 +360',
      },
    ];

    for (const spec of defenseFinishedSpecs) {
      const vm0 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [],
        filter: 'defense',
        selectedItemId: spec.id,
      });
      expect(vm0.recipeTree?.fullCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.combineCost).toBe(spec.combineCost);
      expect(vm0.recipeTree?.netCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.savedGold).toBe(0);
      const html0 = renderShopDetailHtml(vm0);
      expect(html0).toContain('bl-shop-passive-status--live');
      expect(html0).toContain(spec.expectedStatLabel);
      expect(html0).toContain('class="bl-shop-tree-progress" title="已备齐 0/2');

      const vm1 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.recipe[0]],
        filter: 'defense',
        selectedItemId: spec.id,
      });
      expect(vm1.recipeTree?.ownedComponentCount).toBe(1);
      expect(vm1.recipeTree?.savedGold).toBe(spec.firstDiscount);
      expect(vm1.recipeTree?.netCost).toBe(spec.fullCost - spec.firstDiscount);
      expect(vm1.recipeTree?.components[0]?.owned).toBe(true);
      expect(vm1.recipeTree?.components[1]?.owned).toBe(false);

      const vm2 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [...spec.recipe],
        filter: 'defense',
        selectedItemId: spec.id,
      });
      expect(vm2.recipeTree?.ownedComponentCount).toBe(2);
      expect(vm2.recipeTree?.savedGold).toBe(spec.secondDiscount);
      expect(vm2.recipeTree?.netCost).toBe(spec.combineCost);
      expect(vm2.recipeTree?.components.every((c) => c.owned)).toBe(true);

      const vmOwned = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.id],
        filter: 'defense',
        selectedItemId: spec.id,
      });
      const ownedHtml = renderShopDetailHtml(vmOwned);
      expect(ownedHtml).toContain('bl-shop-passive-status--warn');
      expect(ownedHtml).not.toContain('bl-shop-passive-status--live');
      expect(ownedHtml).toContain('data-testid="shop-dup-warning"');
      expect(ownedHtml).toContain(`避免白亏 ${spec.combineCost}g 合成费`);
    }

    // 3. 基础防御件升级去向：玄木圆盾覆盖全部 5 件成品（铁壁推荐排前），青铜甲片覆盖 3 件且双甲片星磐卫盾单件折抵精确
    const bucklerVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['fortress_cuirass', 'oak_buckler'],
      filter: 'defense',
      selectedItemId: 'oak_buckler',
      heroId: 'ironwall',
    });
    expect(bucklerVm.buildsInto.map((u) => u.itemId).sort()).toEqual([
      'beacon_censer',
      'beacon_horn',
      'ember_heart',
      'fortress_cuirass',
      'warden_mantle',
    ]);
    expect(bucklerVm.buildsInto.slice(0, 2).every((u) => u.isRecommended)).toBe(true);
    const bucklerById = new Map(bucklerVm.buildsInto.map((u) => [u.itemId, u]));
    expect(bucklerById.get('fortress_cuirass')?.ownedCount).toBe(1);
    expect(bucklerById.get('warden_mantle')?.ownedCount).toBe(0);

    const plateVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['bastion_aegis', 'bronze_plate'],
      filter: 'defense',
      selectedItemId: 'bronze_plate',
      heroId: 'ironwall',
    });
    const plateById = new Map(plateVm.buildsInto.map((u) => [u.itemId, u]));
    expect([...plateById.keys()].sort()).toEqual([
      'bastion_aegis',
      'fortress_cuirass',
      'steadfast_treads',
    ]);
    expect(plateById.get('bastion_aegis')?.ownedCount).toBe(1);
    expect(plateById.get('bastion_aegis')?.selfOwned).toBe(true);
    expect(plateById.get('bastion_aegis')?.partnerOwned).toBe(false);
    expect(plateById.get('bastion_aegis')?.netCost).toBe(880);

    // 4. 左侧目录卡：已持有星磐卫盾关绿框切琥珀标，未持有烽垣重铠亮绿框
    const aegisCardHtml = renderCatalogCardHtml(
      plateVm.filteredItems.find((e) => e.itemId === 'bastion_aegis')!,
    );
    expect(aegisCardHtml).not.toContain('bl-shop-item-card--affordable');
    expect(aegisCardHtml).toContain('bl-shop-owned-tag--warn');

    const cuirassCardHtml = renderCatalogCardHtml(
      plateVm.filteredItems.find((e) => e.itemId === 'fortress_cuirass')!,
    );
    expect(cuirassCardHtml).toContain('bl-shop-item-card--affordable');
    expect(cuirassCardHtml).not.toContain('bl-shop-owned-tag--warn');
  });

  it('[Shop Validation · 功能·机动品类] validates all 8 utility/mobility items, 24/24 full-catalog partition, reverse horn->boot warning, and 4-upgrade basic trees', () => {
    // 1. 功能·机动页签精确覆盖 3 件基础件 + 5 件成品 = 8 件；四大品类（攻击6+法术4+防御6+功能机动8）无重叠完整划分全库 24 件装备
    const lanternUtilVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'utility',
      heroId: 'lanternkeeper',
    });
    const utilIds = lanternUtilVm.filteredItems.map((e) => e.itemId);
    expect(utilIds).toEqual([
      'mana_bell',
      'wind_boots',
      'ember_fang',
      'beacon_censer',
      'strider_greaves',
      'starstep_boots',
      'steadfast_treads',
      'beacon_horn',
    ]);
    // 灯语者推荐出装去双鞋后，功能·机动页签默认选中烽火传令号，推荐仅含祝祷炉与传令号
    expect(lanternUtilVm.selectedItemId).toBe('beacon_horn');
    expect(
      lanternUtilVm.filteredItems
        .filter((e) => e.isRecommended)
        .map((e) => e.itemId),
    ).toEqual(['beacon_censer', 'beacon_horn']);

    const partitionedIds = (['attack', 'magic', 'defense', 'utility'] as const).flatMap(
      (f) =>
        buildShopPanelViewModel({ gold: 2000, inventory: [], filter: f }).filteredItems.map(
          (e) => e.itemId,
        ),
    );
    expect(partitionedIds).toHaveLength(ITEM_LIST.length);
    expect(new Set(partitionedIds).size).toBe(ITEM_LIST.length);

    // 2. 逐件校验全部 5 件功能·机动作成品的 0/1/2 折抵、属性胶囊、进度 title 与重复持有琥珀警告
    const utilityFinishedSpecs: readonly {
      id: ItemId;
      recipe: readonly [ItemId, ItemId];
      fullCost: number;
      combineCost: number;
      firstDiscount: number;
      secondDiscount: number;
      expectedStatLabel: string;
    }[] = [
      {
        id: 'beacon_censer',
        recipe: ['mana_bell', 'oak_buckler'],
        fullCost: 1050,
        combineCost: 470,
        firstDiscount: 280,
        secondDiscount: 580,
        expectedStatLabel: '法力回复 +4.8/秒',
      },
      {
        id: 'strider_greaves',
        recipe: ['wind_boots', 'swift_bowstring'],
        fullCost: 1000,
        combineCost: 440,
        firstDiscount: 260,
        secondDiscount: 560,
        expectedStatLabel: '移速 +65',
      },
      {
        id: 'starstep_boots',
        recipe: ['wind_boots', 'mana_bell'],
        fullCost: 1000,
        combineCost: 460,
        firstDiscount: 260,
        secondDiscount: 540,
        expectedStatLabel: '冷却缩减 +15%',
      },
      {
        id: 'steadfast_treads',
        recipe: ['wind_boots', 'bronze_plate'],
        fullCost: 1000,
        combineCost: 420,
        firstDiscount: 260,
        secondDiscount: 580,
        expectedStatLabel: '韧性 +25%',
      },
      {
        id: 'beacon_horn',
        recipe: ['wind_boots', 'oak_buckler'],
        fullCost: 1050,
        combineCost: 490,
        firstDiscount: 260,
        secondDiscount: 560,
        expectedStatLabel: '移速 +55',
      },
    ];

    for (const spec of utilityFinishedSpecs) {
      const vm0 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [],
        filter: 'utility',
        selectedItemId: spec.id,
      });
      expect(vm0.recipeTree?.fullCost).toBe(spec.fullCost);
      expect(vm0.recipeTree?.combineCost).toBe(spec.combineCost);
      expect(vm0.recipeTree?.netCost).toBe(spec.fullCost);
      const html0 = renderShopDetailHtml(vm0);
      expect(html0).toContain('bl-shop-passive-status--live');
      expect(html0).toContain(spec.expectedStatLabel);
      expect(html0).toContain('class="bl-shop-tree-progress" title="已备齐 0/2');

      const vm1 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.recipe[0]],
        filter: 'utility',
        selectedItemId: spec.id,
      });
      expect(vm1.recipeTree?.ownedComponentCount).toBe(1);
      expect(vm1.recipeTree?.savedGold).toBe(spec.firstDiscount);
      expect(vm1.recipeTree?.netCost).toBe(spec.fullCost - spec.firstDiscount);

      const vm2 = buildShopPanelViewModel({
        gold: 2000,
        inventory: [...spec.recipe],
        filter: 'utility',
        selectedItemId: spec.id,
      });
      expect(vm2.recipeTree?.ownedComponentCount).toBe(2);
      expect(vm2.recipeTree?.savedGold).toBe(spec.secondDiscount);
      expect(vm2.recipeTree?.netCost).toBe(spec.combineCost);

      const vmOwned = buildShopPanelViewModel({
        gold: 2000,
        inventory: [spec.id],
        filter: 'utility',
        selectedItemId: spec.id,
      });
      const ownedHtml = renderShopDetailHtml(vmOwned);
      expect(ownedHtml).toContain('bl-shop-passive-status--warn');
      expect(ownedHtml).not.toContain('bl-shop-passive-status--live');
      expect(ownedHtml).toContain('data-testid="shop-dup-warning"');
      expect(ownedHtml).toContain(`避免白亏 ${spec.combineCost}g 合成费`);
    }

    // 3. 反向对称跨鞋告警：已持有烽火传令号查看任意成靴（踏星法履/奔雷/磐步）均弹 shop-mobility-warning；查看非移速功能装烽火祝祷炉无误报
    for (const bootId of ['strider_greaves', 'starstep_boots', 'steadfast_treads'] as const) {
      const reverseVm = buildShopPanelViewModel({
        gold: 2000,
        inventory: ['beacon_horn'],
        filter: 'utility',
        selectedItemId: bootId,
        heroId: 'lanternkeeper',
      });
      const reverseHtml = renderShopDetailHtml(reverseVm);
      expect(reverseHtml).toContain('data-testid="shop-mobility-warning"');
      expect(reverseHtml).toContain('烽火传令号');
    }
    const censerWithHornVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['beacon_horn'],
      filter: 'utility',
      selectedItemId: 'beacon_censer',
      heroId: 'lanternkeeper',
    });
    const censerWithHornHtml = renderShopDetailHtml(censerWithHornVm);
    expect(censerWithHornHtml).toContain('bl-shop-passive-status--live');
    expect(censerWithHornHtml).not.toContain('data-testid="shop-mobility-warning"');

    // 4. 全部 3 件功能·机动基础件各覆盖 4 条升级去向，且已持有成品正确显示琥珀已有标
    const bellVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['beacon_censer', 'mana_bell'],
      filter: 'utility',
      selectedItemId: 'mana_bell',
      heroId: 'lanternkeeper',
    });
    expect(bellVm.buildsInto.map((u) => u.itemId).sort()).toEqual([
      'beacon_censer',
      'chronicle_codex',
      'starstep_boots',
      'warden_mantle',
    ]);
    expect(
      bellVm.buildsInto.find((u) => u.itemId === 'beacon_censer')?.ownedCount,
    ).toBe(1);

    const bootsVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['beacon_horn'],
      filter: 'utility',
      selectedItemId: 'wind_boots',
      heroId: 'lanternkeeper',
    });
    expect(bootsVm.buildsInto.map((u) => u.itemId).sort()).toEqual([
      'beacon_horn',
      'starstep_boots',
      'steadfast_treads',
      'strider_greaves',
    ]);
    expect(bootsVm.buildsInto[0]?.itemId).toBe('beacon_horn');

    const fangVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      filter: 'utility',
      selectedItemId: 'ember_fang',
      heroId: 'nightswallow',
    });
    expect(fangVm.buildsInto.map((u) => u.itemId).sort()).toEqual([
      'crimson_cleaver',
      'ember_heart',
      'night_stiletto',
      'void_prism',
    ]);

    // 目录卡已持有烽火传令号关闭绿框切琥珀标，未持有烽火祝祷炉保持绿框
    const hornCardHtml = renderCatalogCardHtml(
      bootsVm.filteredItems.find((e) => e.itemId === 'beacon_horn')!,
    );
    expect(hornCardHtml).not.toContain('bl-shop-item-card--affordable');
    expect(hornCardHtml).toContain('bl-shop-owned-tag--warn');

    const censerCardHtml = renderCatalogCardHtml(
      bootsVm.filteredItems.find((e) => e.itemId === 'beacon_censer')!,
    );
    expect(censerCardHtml).toContain('bl-shop-item-card--affordable');
    expect(censerCardHtml).not.toContain('bl-shop-owned-tag--warn');
  });

  it('[Shop Closeout] validates all 6 hero recommended paths with zero warnings, tab auto-selection sync, and wave-combat lockout across detail/inventory/mountShopPanel', () => {
    // 1. 全 6 英雄 4 件推荐出装顺序走查：按推荐顺序逐件购入全程零 shop-mobility-warning、零 shop-dup-warning
    for (const hero of HERO_LIST) {
      const recBag: ItemId[] = [];
      for (const nextRecId of hero.recommendedItems) {
        const vm = buildShopPanelViewModel({
          gold: 2000,
          inventory: recBag,
          filter: 'recommended',
          heroId: hero.id,
          selectedItemId: nextRecId as ItemId,
        });
        expect(vm.filteredItems.map((e) => e.itemId)).toEqual(hero.recommendedItems);
        const detailHtml = renderShopDetailHtml(vm);
        expect(detailHtml).toContain('bl-shop-passive-status--live');
        expect(detailHtml).not.toContain('data-testid="shop-mobility-warning"');
        expect(detailHtml).not.toContain('data-testid="shop-dup-warning"');
        recBag.push(nextRecId as ItemId);
      }
    }

    // 2. resolveShopSelectionForFilter：切换跨分类页签自动清空旧选中以聚焦目标页签，同分类则无缝保留
    const iwAttackVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [],
      heroId: 'ironwall',
      filter: 'attack',
      selectedItemId: 'gale_recurve',
    });
    expect(resolveShopSelectionForFilter(iwAttackVm, 'attack')).toBe('gale_recurve');
    expect(resolveShopSelectionForFilter(iwAttackVm, 'all')).toBe('gale_recurve');
    expect(resolveShopSelectionForFilter(iwAttackVm, 'defense')).toBeUndefined();
    expect(resolveShopSelectionForFilter(iwAttackVm, 'basic')).toBeUndefined();
    expect(resolveShopSelectionForFilter(iwAttackVm, 'recommended')).toBeUndefined();

    // 3. 备战可买 vs 战斗锁定（shopAccessible: false）的随身装备栏提示与禁用态
    const openInvVm = buildShopPanelViewModel({
      gold: 1500,
      inventory: ['breaker_greatsword', 'iron_blade'],
      heroId: 'windplume',
      filter: 'recommended',
      selectedItemId: 'breaker_greatsword',
      shopAccessible: true,
    });
    const openInvHtml = renderShopInventoryBarHtml(openInvVm);
    expect(openInvHtml).toContain('点击装备查看合成路线 · 快捷出售按 70% 原价返还');
    expect(openInvHtml).toContain('title="出售 破城重剑（返还 840g）"');
    expect(openInvHtml).toContain('aria-disabled="false"');

    const lockedVm = buildShopPanelViewModel({
      gold: 1500,
      inventory: ['breaker_greatsword', 'iron_blade'],
      heroId: 'windplume',
      filter: 'recommended',
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    const lockedInvHtml = renderShopInventoryBarHtml(lockedVm);
    expect(lockedInvHtml).toContain('点击装备预览合成路线 · 备战期可按 70% 原价快捷出售');
    expect(lockedInvHtml).toContain('title="当前不可开启营市（战斗中仅可预览）"');
    expect(lockedInvHtml).toContain('aria-disabled="true"');
    const lockedDetailHtml = renderShopDetailHtml(lockedVm);
    expect(lockedDetailHtml).toContain('data-testid="shop-buy-cta" aria-disabled="true"');
    expect(lockedDetailHtml).toContain('当前不可开启营市');
    expect(lockedDetailHtml).toContain('营市未开');

    // 4. mountShopPanel 轻量 DOM 交互测试：验证 setFilter 自动选品回调顺序（onSelectItem 先于 onFilterChange）与战斗锁定拦截买卖
    class StubElement {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: StubElement[] = [];
      parent: StubElement | null = null;
      listeners = new Map<string, ((ev: Event) => void)[]>();
      private readonly roleEls = new Map<string, StubElement>();

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      appendChild(child: StubElement): StubElement {
        child.parent = this;
        this.children.push(child);
        return child;
      }
      remove(): void {
        if (this.parent) {
          this.parent.children = this.parent.children.filter((c) => c !== this);
          this.parent = null;
        }
      }
      addEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      }
      querySelector(selector: string): StubElement | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new StubElement('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      closest(selector: string): StubElement | null {
        if (selector === '[data-action]' && this.dataset.action) {
          return this;
        }
        return null;
      }
      dispatchClick(target: StubElement): void {
        const ev = { target } as unknown as Event;
        for (const fn of this.listeners.get('click') ?? []) {
          fn(ev);
        }
      }
    }

    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevElement = (globalThis as Record<string, unknown>).Element;
    (globalThis as Record<string, unknown>).Element = StubElement;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new StubElement(tag),
    };
    try {
      const container = new StubElement('div');
      const callLog: string[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: (id) => callLog.push(`buy:${id}`),
        onSellItem: (slot) => callLog.push(`sell:${slot}`),
        onSelectItem: (id) => callLog.push(`select:${id}`),
        onFilterChange: (f) => callLog.push(`filter:${f}`),
      });

      const root = container.children[0]!;
      handle.update(iwAttackVm);

      // 切换 attack(gale_recurve) -> defense(ironwall)：必须先回调 onSelectItem('fortress_cuirass') 再回调 onFilterChange('defense')
      handle.setFilter('defense');
      expect(callLog).toEqual(['select:fortress_cuirass', 'filter:defense']);

      // 切换 defense(fortress_cuirass) -> all：原选中件仍在目标页签中，无缝保留且不冗余触发 onSelectItem
      callLog.length = 0;
      handle.setFilter('all');
      expect(callLog).toEqual(['filter:all']);

      // 切换 all(fortress_cuirass) -> basic：自动选基础件首项 iron_blade
      callLog.length = 0;
      handle.setFilter('basic');
      expect(callLog).toEqual(['select:iron_blade', 'filter:basic']);

      // 切换至空推荐页签（heroId: null）安全降级，不误触发 onSelectItem
      callLog.length = 0;
      handle.update(
        buildShopPanelViewModel({
          gold: 1000,
          inventory: [],
          heroId: null,
          filter: 'all',
          selectedItemId: 'iron_blade',
        }),
      );
      handle.setFilter('recommended');
      expect(callLog).toEqual(['filter:recommended']);

      // 战斗锁定（shopAccessible: false）下点击购买、快购散件、出售均被严格拦截，仅允许选品预览
      callLog.length = 0;
      handle.update(lockedVm);
      const buyBtn = new StubElement('button');
      buyBtn.dataset = { action: 'buy-item', itemId: 'gale_recurve' };
      const quickBuyBtn = new StubElement('button');
      quickBuyBtn.dataset = { action: 'quick-buy-component', itemId: 'swift_bowstring', slotPos: '1' };
      const sellBtn = new StubElement('button');
      sellBtn.dataset = { action: 'sell-slot', slotIndex: '0' };
      const selectBtn = new StubElement('button');
      selectBtn.dataset = { action: 'select-item', itemId: 'night_stiletto' };

      root.dispatchClick(buyBtn);
      root.dispatchClick(quickBuyBtn);
      root.dispatchClick(sellBtn);
      expect(callLog).toEqual([]);

      root.dispatchClick(selectBtn);
      expect(callLog).toEqual(['select:night_stiletto']);

      // 恢复备战可买态后，点击出售正常触发
      callLog.length = 0;
      handle.update(openInvVm);
      root.dispatchClick(sellBtn);
      expect(callLog).toEqual(['sell:0']);

      handle.destroy();
      expect(container.children).toHaveLength(0);
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevElement === undefined) {
        delete (globalThis as Record<string, unknown>).Element;
      } else {
        (globalThis as Record<string, unknown>).Element = prevElement;
      }
    }
  });

  it('[Shop Closeout] guards double-click quick-buy against duplicate passives & boot conflicts and resets catalog/detail scroll on tab & item changes', () => {
    // 1. 升级已有行风草履为奔雷行军靴或烽火传令号不冲突，可安全双击快购并带可购高亮与提示
    const upgradeBootsVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: ['wind_boots'],
      filter: 'utility',
      selectedItemId: 'gale_recurve',
    });
    const striderUpEntry = upgradeBootsVm.allItems.find((e) => e.itemId === 'strider_greaves')!;
    const hornUpEntry = upgradeBootsVm.allItems.find((e) => e.itemId === 'beacon_horn')!;
    const secondSandalsEntry = upgradeBootsVm.allItems.find((e) => e.itemId === 'wind_boots')!;
    expect(striderUpEntry.hasMobilityConflict).toBe(false);
    expect(hornUpEntry.hasMobilityConflict).toBe(false);
    expect(secondSandalsEntry.hasMobilityConflict).toBe(true);
    expect(canQuickBuyCatalogEntry(upgradeBootsVm, 'strider_greaves')).toBe(true);
    expect(canQuickBuyCatalogEntry(upgradeBootsVm, 'beacon_horn')).toBe(true);
    expect(canQuickBuyCatalogEntry(upgradeBootsVm, 'wind_boots')).toBe(false);

    const striderCardHtml = renderCatalogCardHtml(striderUpEntry);
    expect(striderCardHtml).toContain('data-catalog-card="1"');
    expect(striderCardHtml).toContain('bl-shop-item-card--affordable');
    expect(striderCardHtml).toContain('双击快捷合成 奔雷行军靴（740g）');

    const secondSandalsHtml = renderCatalogCardHtml(secondSandalsEntry);
    expect(secondSandalsHtml).not.toContain('bl-shop-item-card--affordable');
    expect(secondSandalsHtml).toContain('背包已有鞋履移速装（移速不叠加，请于右侧详情确认）');

    // 2. 同时持有行风草履 + 烽火传令号时，升级奔雷行军靴仍会与传令号移速冲突，必须禁用双击快购
    const bootsAndHornVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 2000,
      inventory: ['wind_boots', 'beacon_horn', 'gale_recurve'],
      filter: 'all',
      selectedItemId: 'beacon_censer',
    });
    expect(
      bootsAndHornVm.allItems.find((e) => e.itemId === 'strider_greaves')!.hasMobilityConflict,
    ).toBe(true);
    expect(canQuickBuyCatalogEntry(bootsAndHornVm, 'strider_greaves')).toBe(false);
    expect(canQuickBuyCatalogEntry(bootsAndHornVm, 'starstep_boots')).toBe(false);
    expect(canQuickBuyCatalogEntry(bootsAndHornVm, 'beacon_horn')).toBe(false);
    expect(canQuickBuyCatalogEntry(bootsAndHornVm, 'gale_recurve')).toBe(false);
    expect(canQuickBuyCatalogEntry(bootsAndHornVm, 'beacon_censer')).toBe(true);

    // 2b. 移速冲突主按钮视觉与文案一致：持有行风草履+烽火传令号合成奔雷行军靴（实付差价）-> 琥珀警告按钮「仍要合成 · 移速不叠加」；
    //     持有奔雷行军靴直购踏星法履 -> 琥珀警告按钮「仍要购买 · 移速不叠加」；无冲突升级行风草履 -> 保持常规主色「一键合成」
    const conflictCraftHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        heroId: 'lanternkeeper',
        gold: 2000,
        inventory: ['wind_boots', 'beacon_horn'],
        filter: 'utility',
        selectedItemId: 'strider_greaves',
      }),
    );
    expect(conflictCraftHtml).toContain('bl-shop-primary-cta--warn');
    expect(conflictCraftHtml).toContain('仍要合成 · 奔雷行军靴（实付差价 740g · 移速不叠加）');

    const conflictBuyHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        heroId: 'lanternkeeper',
        gold: 2000,
        inventory: ['strider_greaves'],
        filter: 'utility',
        selectedItemId: 'starstep_boots',
      }),
    );
    expect(conflictBuyHtml).toContain('bl-shop-primary-cta--warn');
    expect(conflictBuyHtml).toContain('仍要购买 · 踏星法履（1000g · 移速不叠加）');

    const conflictBrokeHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        heroId: 'lanternkeeper',
        gold: 100,
        inventory: ['strider_greaves'],
        filter: 'utility',
        selectedItemId: 'starstep_boots',
      }),
    );
    expect(conflictBrokeHtml).not.toContain('bl-shop-primary-cta--warn');

    const cleanUpgradeHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 2000,
        inventory: ['wind_boots'],
        filter: 'utility',
        selectedItemId: 'strider_greaves',
      }),
    );
    expect(cleanUpgradeHtml).not.toContain('bl-shop-primary-cta--warn');
    expect(cleanUpgradeHtml).toContain('一键合成 · 奔雷行军靴（实付差价 740g · 已抵 260g）');

    // 3. 合成树散件主区域补齐悬停 title 提示（已拥有/不可购均清晰说明原因）
    const lockedTreeVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 200,
      inventory: ['iron_blade'],
      filter: 'attack',
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    const lockedTreeHtml = renderShopDetailHtml(lockedTreeVm);
    expect(lockedTreeHtml).toContain('title="查看 精铁短刃 的其他合成去向"');
    expect(lockedTreeHtml).toContain('title="当前不可开启营市"');

    // 4. mountShopPanel DOM 交互验证：双击目录卡安全快购 + 拦截冲突/重复/非目录元素/战斗锁 + 切页/切装备重置滚动 + destroy 清理监听
    class ScrollStubElement {
      tagName: string;
      className = '';
      private _innerHTML = '';
      innerHTMLSetCount = 0;
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      classes = new Set<string>();
      classList = {
        toggle: (cls: string, force?: boolean) => {
          const next = force ?? !this.classes.has(cls);
          if (next) {
            this.classes.add(cls);
          } else {
            this.classes.delete(cls);
          }
          return next;
        },
        contains: (cls: string) => this.classes.has(cls),
      };
      children: ScrollStubElement[] = [];
      parent: ScrollStubElement | null = null;
      listeners = new Map<string, ((ev: Event) => void)[]>();
      focused = false;
      private readonly roleEls = new Map<string, ScrollStubElement>();
      private readonly selectorChildren = new Map<string, ScrollStubElement>();
      private catalogCards: ScrollStubElement[] = [];
      private filterTabs: ScrollStubElement[] = [];
      private invSlots: ScrollStubElement[] = [];

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      focus(): void {
        this.focused = true;
      }
      get innerHTML(): string {
        return this._innerHTML;
      }
      set innerHTML(val: string) {
        this._innerHTML = val;
        this.innerHTMLSetCount += 1;
        this.catalogCards = [];
        this.filterTabs = [];
        this.invSlots = [];
        const cardRe =
          /<button[^>]*class="([^"]*)"[^>]*data-catalog-card="1"[^>]*data-item-id="([^"]+)"[^>]*aria-pressed="(true|false)"/g;
        let match: RegExpExecArray | null;
        while ((match = cardRe.exec(val)) !== null) {
          const card = new ScrollStubElement('button');
          for (const c of match[1]!.split(/\s+/).filter(Boolean)) {
            card.classes.add(c);
          }
          card.dataset = { action: 'select-item', catalogCard: '1', itemId: match[2]! };
          card.attrs['aria-pressed'] = match[3]!;
          this.catalogCards.push(card);
        }
        const tabRe =
          /<button[^>]*class="([^"]*)"[^>]*data-filter-tab="1"[^>]*data-filter="([^"]+)"[^>]*aria-selected="(true|false)"[^>]*tabindex="([^"]+)"/g;
        while ((match = tabRe.exec(val)) !== null) {
          const tab = new ScrollStubElement('button');
          for (const c of match[1]!.split(/\s+/).filter(Boolean)) {
            tab.classes.add(c);
          }
          tab.dataset = { action: 'set-filter', filterTab: '1', filter: match[2]! };
          tab.attrs['aria-selected'] = match[3]!;
          tab.attrs['tabindex'] = match[4]!;
          this.filterTabs.push(tab);
        }
        const slotRe =
          /<div class="([^"]*)" data-slot-index="(\d+)"[\s\S]*?class="bl-shop-inv-consumed-tag" aria-hidden="(true|false)"[\s\S]*?class="bl-shop-inv-select"[^>]*aria-pressed="(true|false)"/g;
        while ((match = slotRe.exec(val)) !== null) {
          const slot = new ScrollStubElement('div');
          for (const c of match[1]!.split(/\s+/).filter(Boolean)) {
            slot.classes.add(c);
          }
          slot.dataset = { slotIndex: match[2]! };
          const consumedTag = new ScrollStubElement('span');
          consumedTag.attrs['aria-hidden'] = match[3]!;
          const selectBtn = new ScrollStubElement('button');
          selectBtn.attrs['aria-pressed'] = match[4]!;
          slot.selectorChildren.set('.bl-shop-inv-consumed-tag', consumedTag);
          slot.selectorChildren.set('.bl-shop-inv-select', selectBtn);
          this.invSlots.push(slot);
        }
      }
      setAttribute(name: string, value: string): void {
        this.attrs[name] = value;
      }
      appendChild(child: ScrollStubElement): ScrollStubElement {
        child.parent = this;
        this.children.push(child);
        return child;
      }
      remove(): void {
        if (this.parent) {
          this.parent.children = this.parent.children.filter((c) => c !== this);
          this.parent = null;
        }
      }
      addEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      }
      querySelector(selector: string): ScrollStubElement | null {
        const directChild = this.selectorChildren.get(selector);
        if (directChild) return directChild;
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new ScrollStubElement('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      querySelectorAll(selector: string): ScrollStubElement[] {
        if (selector === '[data-catalog-card="1"]') {
          return this.catalogCards;
        }
        if (selector === '[data-filter-tab="1"]') {
          return this.filterTabs;
        }
        if (selector === '.bl-shop-inv-slot[data-slot-index]') {
          return this.invSlots;
        }
        return [];
      }
      closest(selector: string): ScrollStubElement | null {
        if (selector === '[data-action]' && this.dataset.action) {
          return this;
        }
        return null;
      }
      dispatchEvent(type: string, target: ScrollStubElement, extra?: Record<string, unknown>): void {
        const ev = { target, ...extra } as unknown as Event;
        for (const fn of this.listeners.get(type) ?? []) {
          fn(ev);
        }
      }
    }

    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevElement = (globalThis as Record<string, unknown>).Element;
    (globalThis as Record<string, unknown>).Element = ScrollStubElement;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new ScrollStubElement(tag),
    };
    try {
      const container = new ScrollStubElement('div');
      const boughtIds: string[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: (id) => boughtIds.push(id),
        onSellItem: () => {},
      });
      const root = container.children[0]!;
      const filtersEl = root.querySelector('[data-role="filters"]')!;
      const catalogEl = root.querySelector('[data-role="catalog"]')!;
      const detailEl = root.querySelector('[data-role="detail"]')!;
      const inventoryEl = root.querySelector('[data-role="inventory"]')!;

      handle.update(bootsAndHornVm);

      // 安全双击可购且无冲突成品 -> 触发 onBuyItem
      const safeCard = new ScrollStubElement('button');
      safeCard.dataset = {
        action: 'select-item',
        catalogCard: '1',
        itemId: 'beacon_censer',
      };
      root.dispatchEvent('dblclick', safeCard);
      expect(boughtIds).toEqual(['beacon_censer']);

      // 双击已持有成品、移速冲突鞋履、非目录槽位按钮均被严格拦截
      boughtIds.length = 0;
      const dupCard = new ScrollStubElement('button');
      dupCard.dataset = {
        action: 'select-item',
        catalogCard: '1',
        itemId: 'gale_recurve',
      };
      const conflictBootCard = new ScrollStubElement('button');
      conflictBootCard.dataset = {
        action: 'select-item',
        catalogCard: '1',
        itemId: 'strider_greaves',
      };
      const invSlotBtn = new ScrollStubElement('button');
      invSlotBtn.dataset = {
        action: 'select-item',
        itemId: 'beacon_censer',
      };
      root.dispatchEvent('dblclick', dupCard);
      root.dispatchEvent('dblclick', conflictBootCard);
      root.dispatchEvent('dblclick', invSlotBtn);
      expect(boughtIds).toEqual([]);

      // 战斗期锁定（shopAccessible: false）下双击目录卡也被拦截
      handle.update(lockedTreeVm);
      const lockedCard = new ScrollStubElement('button');
      lockedCard.dataset = {
        action: 'select-item',
        catalogCard: '1',
        itemId: 'iron_blade',
      };
      root.dispatchEvent('dblclick', lockedCard);
      expect(boughtIds).toEqual([]);

      // 同页签同选中件仅金币变化时不重置滚动位置；切换页签重置目录滚动，切换选中件重置详情滚动
      handle.update(bootsAndHornVm);
      catalogEl.scrollTop = 180;
      detailEl.scrollTop = 95;
      handle.update(
        buildShopPanelViewModel({
          heroId: 'lanternkeeper',
          gold: 2100,
          inventory: ['wind_boots', 'beacon_horn', 'gale_recurve'],
          filter: 'all',
          selectedItemId: 'beacon_censer',
        }),
      );
      expect(catalogEl.scrollTop).toBe(180);
      expect(detailEl.scrollTop).toBe(95);

      // 同页签仅切换选中件时，就地切换目录与随身装备栏选中/折抵态，绝不重刷 catalogEl / inventoryEl 的 innerHTML
      const catalogBuildsBeforeSelect = catalogEl.innerHTMLSetCount;
      const invBuildsBeforeSelect = inventoryEl.innerHTMLSetCount;
      const cardsBeforeSelect = catalogEl.querySelectorAll('[data-catalog-card="1"]');
      const censerCardBefore = cardsBeforeSelect.find((c) => c.dataset.itemId === 'beacon_censer')!;
      const bucklerCardBefore = cardsBeforeSelect.find((c) => c.dataset.itemId === 'oak_buckler')!;
      const slot0Before = inventoryEl.querySelectorAll('.bl-shop-inv-slot[data-slot-index]')[0]!;
      expect(censerCardBefore.classList.contains('bl-shop-item-card--selected')).toBe(true);
      expect(censerCardBefore.attrs['aria-pressed']).toBe('true');
      expect(bucklerCardBefore.classList.contains('bl-shop-item-card--selected')).toBe(false);
      expect(slot0Before.classList.contains('bl-shop-inv-slot--consumed')).toBe(false);
      expect(slot0Before.querySelector('.bl-shop-inv-consumed-tag')!.attrs['aria-hidden']).toBe('true');

      // 选中奔雷行军靴 -> 槽 1 行风草履就地亮起「折抵」且 inventoryEl 零重绘
      handle.selectItem('strider_greaves');
      expect(catalogEl.innerHTMLSetCount).toBe(catalogBuildsBeforeSelect);
      expect(inventoryEl.innerHTMLSetCount).toBe(invBuildsBeforeSelect);
      expect(slot0Before.classList.contains('bl-shop-inv-slot--consumed')).toBe(true);
      expect(slot0Before.querySelector('.bl-shop-inv-consumed-tag')!.attrs['aria-hidden']).toBe('false');
      expect(slot0Before.querySelector('.bl-shop-inv-select')!.attrs['aria-pressed']).toBe('false');

      // 选中行风草履 -> 槽 1 就地切换 selected + aria-pressed="true" 并取消 consumed
      handle.selectItem('wind_boots');
      expect(inventoryEl.innerHTMLSetCount).toBe(invBuildsBeforeSelect);
      expect(slot0Before.classList.contains('bl-shop-inv-slot--selected')).toBe(true);
      expect(slot0Before.classList.contains('bl-shop-inv-slot--consumed')).toBe(false);
      expect(slot0Before.querySelector('.bl-shop-inv-select')!.attrs['aria-pressed']).toBe('true');

      handle.selectItem('oak_buckler');
      expect(catalogEl.innerHTMLSetCount).toBe(catalogBuildsBeforeSelect);
      expect(inventoryEl.innerHTMLSetCount).toBe(invBuildsBeforeSelect);
      expect(censerCardBefore.classList.contains('bl-shop-item-card--selected')).toBe(false);
      expect(censerCardBefore.attrs['aria-pressed']).toBe('false');
      expect(bucklerCardBefore.classList.contains('bl-shop-item-card--selected')).toBe(true);
      expect(bucklerCardBefore.attrs['aria-pressed']).toBe('true');
      expect(catalogEl.scrollTop).toBe(180);
      expect(detailEl.scrollTop).toBe(0);

      // 页签栏仅首次渲染 1 次，后续切页就地更新 active / aria-selected / tabindex，并支持 WAI-ARIA 方向键与 Home/End 切换聚焦
      expect(filtersEl.innerHTMLSetCount).toBe(1);
      detailEl.scrollTop = 64;
      handle.setFilter('defense');
      expect(filtersEl.innerHTMLSetCount).toBe(1);
      expect(catalogEl.innerHTMLSetCount).toBe(catalogBuildsBeforeSelect + 1);
      expect(catalogEl.scrollTop).toBe(0);
      expect(detailEl.scrollTop).toBe(64);

      const filterTabs = filtersEl.querySelectorAll('[data-filter-tab="1"]');
      const defenseTab = filterTabs.find((t) => t.dataset.filter === 'defense')!;
      const utilityTab = filterTabs.find((t) => t.dataset.filter === 'utility')!;
      const allTab = filterTabs.find((t) => t.dataset.filter === 'all')!;
      expect(defenseTab.classList.contains('bl-shop-filter-btn--active')).toBe(true);
      expect(defenseTab.attrs['aria-selected']).toBe('true');
      expect(defenseTab.attrs['tabindex']).toBe('0');
      expect(utilityTab.attrs['tabindex']).toBe('-1');

      // ArrowRight: defense -> utility，移动焦点并阻断默认滚动；忽略 Space/b 等游戏全局键
      let prevented = 0;
      root.dispatchEvent('keydown', defenseTab, {
        key: ' ',
        preventDefault: () => {
          prevented += 1;
        },
      });
      expect(prevented).toBe(0);
      expect(defenseTab.attrs['aria-selected']).toBe('true');

      root.dispatchEvent('keydown', defenseTab, {
        key: 'ArrowRight',
        preventDefault: () => {
          prevented += 1;
        },
      });
      expect(prevented).toBe(1);
      expect(filtersEl.innerHTMLSetCount).toBe(1);
      expect(utilityTab.classList.contains('bl-shop-filter-btn--active')).toBe(true);
      expect(utilityTab.attrs['aria-selected']).toBe('true');
      expect(utilityTab.attrs['tabindex']).toBe('0');
      expect(utilityTab.focused).toBe(true);

      // ArrowRight 末尾回环：utility -> all；End 直达 utility；Home 直达 all
      root.dispatchEvent('keydown', utilityTab, {
        key: 'ArrowRight',
        preventDefault: () => {
          prevented += 1;
        },
      });
      expect(allTab.attrs['aria-selected']).toBe('true');
      expect(allTab.focused).toBe(true);

      utilityTab.focused = false;
      root.dispatchEvent('keydown', allTab, {
        key: 'ArrowLeft',
        preventDefault: () => {
          prevented += 1;
        },
      });
      expect(utilityTab.attrs['aria-selected']).toBe('true');
      expect(utilityTab.focused).toBe(true);

      allTab.focused = false;
      root.dispatchEvent('keydown', utilityTab, {
        key: 'Home',
        preventDefault: () => {
          prevented += 1;
        },
      });
      expect(allTab.attrs['aria-selected']).toBe('true');
      expect(allTab.focused).toBe(true);

      utilityTab.focused = false;
      root.dispatchEvent('keydown', allTab, {
        key: 'End',
        preventDefault: () => {
          prevented += 1;
        },
      });
      expect(utilityTab.attrs['aria-selected']).toBe('true');
      expect(utilityTab.focused).toBe(true);

      // 切换至 magic 时自动切换选品至 astral_scepter：目录与详情滚动均归零
      catalogEl.scrollTop = 120;
      handle.setFilter('magic');
      expect(filtersEl.innerHTMLSetCount).toBe(1);
      expect(catalogEl.scrollTop).toBe(0);
      expect(detailEl.scrollTop).toBe(0);

      handle.destroy();
      expect(root.listeners.get('click') ?? []).toHaveLength(0);
      expect(root.listeners.get('dblclick') ?? []).toHaveLength(0);
      expect(root.listeners.get('keydown') ?? []).toHaveLength(0);
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevElement === undefined) {
        delete (globalThis as Record<string, unknown>).Element;
      } else {
        (globalThis as Record<string, unknown>).Element = prevElement;
      }
    }
  });

  it('[Shop Validation · 基础件/推荐/全部品类收尾] validates all 8 basic items buildsInto & boot-conflict badges, 6-hero recommended SimWorld build, and full 24-item catalog partition', () => {
    // 1. 「基础件」品类：精确包含全部 8 件 1 阶散件，且 buildsInto 覆盖全部 16 件成品
    const basicTabVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: [],
      filter: 'basic',
    });
    expect(basicTabVm.filteredItems).toHaveLength(8);
    expect(basicTabVm.filteredItems.every((e) => e.isBasic && e.item.tier === 1)).toBe(true);
    expect(basicTabVm.filteredItems.map((e) => e.itemId).sort()).toEqual(
      BASIC_ITEMS.map((b) => b.id).sort(),
    );

    const reachableFinished = new Set<string>();
    for (const basic of BASIC_ITEMS) {
      const vm = buildShopPanelViewModel({
        heroId: 'ironwall',
        gold: 2000,
        inventory: [],
        filter: 'basic',
        selectedItemId: basic.id as ItemId,
      });
      expect(vm.buildsInto).toHaveLength(getUpgradesFromItem(basic.id).length);
      for (const up of vm.buildsInto) {
        reachableFinished.add(up.itemId);
        expect(up.hasMobilityConflict).toBe(false);
      }
      const html = renderShopDetailHtml(vm);
      expect(html).toContain(`共 ${vm.buildsInto.length} 条路线`);
    }
    expect(reachableFinished.size).toBe(FINISHED_ITEMS.length);

    // 2. 「基础件」行风草履三态移速冲突精度：
    // 2a. 仅持有行风草履：4 条升级路均消耗槽 1，零误报移速冲突；但目录卡行风草履自身标琥珀「已有×1」防误买第二双
    const ownSandalsOnlyVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: ['wind_boots'],
      filter: 'basic',
      selectedItemId: 'wind_boots',
    });
    expect(ownSandalsOnlyVm.buildsInto.every((u) => !u.hasMobilityConflict)).toBe(true);
    const sandalsOnlyDetailHtml = renderShopDetailHtml(ownSandalsOnlyVm);
    const upgradesSlice = sandalsOnlyDetailHtml.slice(
      sandalsOnlyDetailHtml.indexOf('data-testid="builds-into"'),
      sandalsOnlyDetailHtml.indexOf('data-testid="shop-mobility-warning"'),
    );
    expect(upgradesSlice).not.toContain('bl-shop-badge--owned-warn');
    expect(upgradesSlice).not.toContain('移速不叠加');
    expect(sandalsOnlyDetailHtml).toContain('仍要购买 · 行风草履（260g · 移速不叠加）');
    const sandalsCardWhenOwned = renderCatalogCardHtml(
      ownSandalsOnlyVm.filteredItems.find((e) => e.itemId === 'wind_boots')!,
    );
    expect(sandalsCardWhenOwned).toContain('bl-shop-owned-tag--warn');
    expect(sandalsCardWhenOwned).toContain('已有×1');

    // 2b. 已持有奔雷行军靴查看行风草履：奔雷行军靴标「已有×1」，另 3 条鞋履/传令号去向标「移速不叠加」，目录未持有冲突鞋履卡标「移速不叠」
    const ownGreavesVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 2000,
      inventory: ['strider_greaves'],
      filter: 'basic',
      selectedItemId: 'wind_boots',
    });
    const greavesUpMap = new Map(ownGreavesVm.buildsInto.map((u) => [u.itemId, u]));
    expect(greavesUpMap.get('strider_greaves')?.ownedCount).toBe(1);
    expect(greavesUpMap.get('starstep_boots')?.hasMobilityConflict).toBe(true);
    expect(greavesUpMap.get('steadfast_treads')?.hasMobilityConflict).toBe(true);
    expect(greavesUpMap.get('beacon_horn')?.hasMobilityConflict).toBe(true);
    const greavesDetailHtml = renderShopDetailHtml(ownGreavesVm);
    expect(greavesDetailHtml).toContain('已有×1');
    expect(greavesDetailHtml).toContain('移速不叠加');

    const starstepConflictCardHtml = renderCatalogCardHtml(
      ownGreavesVm.allItems.find((e) => e.itemId === 'starstep_boots')!,
    );
    expect(starstepConflictCardHtml).toContain('bl-shop-owned-tag--warn');
    expect(starstepConflictCardHtml).toContain('移速不叠');

    // 2c. 同时持有行风草履 + 烽火传令号查看行风草履：消耗草履后传令号仍在，3 双成品鞋均标「移速不叠加」
    const sandalsAndHornVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 2000,
      inventory: ['wind_boots', 'beacon_horn'],
      filter: 'basic',
      selectedItemId: 'wind_boots',
    });
    const shMap = new Map(sandalsAndHornVm.buildsInto.map((u) => [u.itemId, u]));
    expect(shMap.get('beacon_horn')?.ownedCount).toBe(1);
    expect(shMap.get('strider_greaves')?.hasMobilityConflict).toBe(true);
    expect(shMap.get('starstep_boots')?.hasMobilityConflict).toBe(true);
    expect(shMap.get('steadfast_treads')?.hasMobilityConflict).toBe(true);

    // 3. 「全部」品类：精确包含 16 成品 + 8 基础件 = 24 件，与四大属性品类互斥完全划分一致
    const allTabVm = buildShopPanelViewModel({
      heroId: 'starspark',
      gold: 2000,
      inventory: [],
      filter: 'all',
    });
    expect(allTabVm.filteredItems).toHaveLength(ITEM_LIST.length);
    expect(allTabVm.filteredItems.filter((e) => e.isFinished)).toHaveLength(16);
    expect(allTabVm.filteredItems.filter((e) => e.isBasic)).toHaveLength(8);
    expect(allTabVm.selectedItemId).toBe('starstep_boots');

    const partitionIds = new Set<string>();
    for (const cat of ['attack', 'magic', 'defense', 'utility'] as const) {
      const catVm = buildShopPanelViewModel({ gold: 2000, inventory: [], filter: cat });
      for (const entry of catVm.filteredItems) {
        expect(partitionIds.has(entry.itemId)).toBe(false);
        partitionIds.add(entry.itemId);
      }
    }
    expect(partitionIds.size).toBe(allTabVm.filteredItems.length);

    // 4. 「推荐」品类：真实 SimWorld 备战期按灯语者推荐路线（先买基础件再折抵合成）完成全 4 件成品出装校验
    const heroSystem = createHeroSystem();
    let prepGoldInjected = false;
    const hooks: HeroModuleHooks = {
      ...heroSystem.hooks,
      onHeroTick(ctx: SimContext, hero: UnitState) {
        if (hero.isPlayer && !prepGoldInjected) {
          prepGoldInjected = true;
          ctx.addGold(5000, 'test_grant');
        }
        return heroSystem.hooks.onHeroTick?.(ctx, hero);
      },
    };
    const world = new SimWorld({
      seed: 20261130,
      mode: 'm0_single_lane',
      heroIds: ['lanternkeeper'],
      hooks,
    });
    world.step();
    const lkId = world.getWorldView().playerHeroId;
    const beforeMs = world.getWorldView().units.find((u) => u.id === lkId)!.moveSpeed;
    const beforeAp = world.getWorldView().units.find((u) => u.id === lkId)!.abilityPower;

    // 先购入行风草履(260) + 玄木圆盾(300)，再以折抵差价 490g 合成烽火传令号(1050)
    const goldStart = world.getWorldView().economy.gold;
    world.enqueueCommand({ type: 'buy_item', heroId: lkId, itemId: 'wind_boots' });
    world.enqueueCommand({ type: 'buy_item', heroId: lkId, itemId: 'oak_buckler' });
    world.enqueueCommand({ type: 'buy_item', heroId: lkId, itemId: 'beacon_horn' });
    // 再依次补齐其余 3 件推荐装：烽火祝祷炉(1100)、编年星典(1100)、星芒权杖(1200)
    world.enqueueCommand({ type: 'buy_item', heroId: lkId, itemId: 'beacon_censer' });
    world.enqueueCommand({ type: 'buy_item', heroId: lkId, itemId: 'chronicle_codex' });
    world.enqueueCommand({ type: 'buy_item', heroId: lkId, itemId: 'astral_scepter' });
    world.step();

    const afterView = world.getWorldView();
    const lkAfter = afterView.units.find((u) => u.id === lkId)!;
    expect(lkAfter.items).toEqual([
      'beacon_horn',
      'beacon_censer',
      'chronicle_codex',
      'astral_scepter',
    ]);
    // 净支出精确等于 4 件推荐装标价之和（1050 + 1100 + 1100 + 1200 = 4450g，2 件散件 100% 折抵无损耗）
    const expectedRecommendedTotal = [
      'beacon_horn',
      'beacon_censer',
      'chronicle_codex',
      'astral_scepter',
    ].reduce((sum, id) => sum + ITEM_LIST.find((it) => it.id === id)!.cost, 0);
    expect(expectedRecommendedTotal).toBe(4450);
    expect(goldStart - afterView.economy.gold).toBe(expectedRecommendedTotal);
    expect(lkAfter.moveSpeed).toBeGreaterThan(beforeMs);
    expect(lkAfter.abilityPower).toBeGreaterThan(beforeAp + 140);
  });

  it('[Audit-6a] surfaces amber mobility-conflict warning on recipe-tree component quick-buy when player already owns a boot-lineage item', () => {
    // 已有「奔雷行军靴」，查看「烽火传令号」合成树：缺失的「行风草履」必须标明移速不叠冲突警告，
    // 而非无预警直接展示普通快捷买单件；同棵树上的「玄木圆盾」无冲突
    const conflictVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 800,
      inventory: ['strider_greaves'],
      selectedItemId: 'beacon_horn',
      shopAccessible: true,
    });
    expect(conflictVm.recipeTree).not.toBeNull();
    const windBootsNode = conflictVm.recipeTree!.components.find(
      (n) => n.itemId === 'wind_boots',
    )!;
    const bucklerNode = conflictVm.recipeTree!.components.find(
      (n) => n.itemId === 'oak_buckler',
    )!;
    expect(windBootsNode.owned).toBe(false);
    expect(windBootsNode.hasMobilityConflict).toBe(true);
    expect(windBootsNode.mobilityConflictNames).toEqual(['奔雷行军靴']);
    expect(bucklerNode.hasMobilityConflict).toBe(false);

    const conflictHtml = renderShopDetailHtml(conflictVm);
    const node0Slice = conflictHtml.slice(
      conflictHtml.indexOf('data-testid="recipe-node-0"'),
      conflictHtml.indexOf('data-testid="recipe-node-1"'),
    );
    expect(node0Slice).toContain('data-mobility-conflict="1"');
    expect(node0Slice).toContain('移速不叠');
    expect(node0Slice).toContain('bl-shop-primary-cta--warn');

    // 未持有任何鞋履时，合成树「行风草履」无冲突，显示正常快捷买单件
    const cleanVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 800,
      inventory: [],
      selectedItemId: 'beacon_horn',
      shopAccessible: true,
    });
    const cleanBootsNode = cleanVm.recipeTree!.components.find(
      (n) => n.itemId === 'wind_boots',
    )!;
    expect(cleanBootsNode.hasMobilityConflict).toBe(false);
    const cleanHtml = renderShopDetailHtml(cleanVm);
    const cleanNode0 = cleanHtml.slice(
      cleanHtml.indexOf('data-testid="recipe-node-0"'),
      cleanHtml.indexOf('data-testid="recipe-node-1"'),
    );
    expect(cleanNode0).toContain('data-mobility-conflict="0"');
    expect(cleanNode0).toContain('快捷买单件 260g');
    expect(cleanNode0).not.toContain('移速不叠');
  });

  it('[Crafting Clarity 1] renders compact 2-component recipe subtitle with live 0/2, 1/2, 2/2 and duplicate-component ownership ticks on finished catalog cards', () => {
    // 1. 0/2 散件：所有 16 件成品均有 2 项 componentSummary；所有 8 件基础件不含 recipe 副行
    const vm0 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: [],
      filter: 'all',
      selectedItemId: 'gale_recurve',
    });
    for (const entry of vm0.allItems) {
      const cardHtml = renderCatalogCardHtml(entry);
      if (entry.isFinished) {
        expect(entry.componentSummary).toHaveLength(2);
        expect(cardHtml).toContain(`data-testid="card-recipe-${entry.itemId}"`);
        expect(cardHtml).toContain('class="bl-shop-item-recipe"');
      } else {
        expect(entry.componentSummary).toBeUndefined();
        expect(cardHtml).not.toContain('class="bl-shop-item-recipe"');
      }
    }

    const gale0 = vm0.allItems.find((e) => e.itemId === 'gale_recurve')!;
    expect(gale0.componentSummary).toEqual([
      { itemId: 'iron_blade', name: '精铁短刃', owned: false },
      { itemId: 'swift_bowstring', name: '疾弦', owned: false },
    ]);
    const gale0Html = renderCatalogCardHtml(gale0);
    expect(gale0Html).toContain(
      '<span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--missing">精铁短刃</span>',
    );
    expect(gale0Html).toContain(
      '<span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--missing">疾弦</span>',
    );
    expect(gale0Html).not.toContain('bl-shop-item-recipe-comp--owned');
    expect(gale0Html).not.toContain('✓精铁短刃');

    // 2. 1/2 散件（持有精铁短刃）：追风反曲弓显示 ✓精铁短刃(--owned) + 疾弦(--missing)；双相同散件破城重剑仅第 1 槽打勾
    const vm1 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: ['iron_blade'],
      filter: 'all',
      selectedItemId: 'gale_recurve',
    });
    const gale1 = vm1.allItems.find((e) => e.itemId === 'gale_recurve')!;
    expect(gale1.componentSummary).toEqual([
      { itemId: 'iron_blade', name: '精铁短刃', owned: true },
      { itemId: 'swift_bowstring', name: '疾弦', owned: false },
    ]);
    const gale1Html = renderCatalogCardHtml(gale1);
    expect(gale1Html).toContain(
      '<span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--owned">✓精铁短刃</span><span class="bl-shop-item-recipe-sep"> + </span><span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--missing">疾弦</span>',
    );

    const breaker1 = vm1.allItems.find((e) => e.itemId === 'breaker_greatsword')!;
    expect(breaker1.componentSummary).toEqual([
      { itemId: 'iron_blade', name: '精铁短刃', owned: true },
      { itemId: 'iron_blade', name: '精铁短刃', owned: false },
    ]);
    const breaker1Html = renderCatalogCardHtml(breaker1);
    expect(breaker1Html).toContain(
      '<span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--owned">✓精铁短刃</span><span class="bl-shop-item-recipe-sep"> + </span><span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--missing">精铁短刃</span>',
    );

    // 3. 2/2 散件全齐：两件均亮翠绿打勾
    const vm2 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: ['iron_blade', 'swift_bowstring'],
      filter: 'all',
      selectedItemId: 'gale_recurve',
    });
    const gale2 = vm2.allItems.find((e) => e.itemId === 'gale_recurve')!;
    expect(gale2.componentSummary).toEqual([
      { itemId: 'iron_blade', name: '精铁短刃', owned: true },
      { itemId: 'swift_bowstring', name: '疾弦', owned: true },
    ]);
    const gale2Html = renderCatalogCardHtml(gale2);
    expect(gale2Html).toContain(
      '<span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--owned">✓精铁短刃</span><span class="bl-shop-item-recipe-sep"> + </span><span class="bl-shop-item-recipe-comp bl-shop-item-recipe-comp--owned">✓疾弦</span>',
    );
    expect(gale2Html).not.toContain('bl-shop-item-recipe-comp--missing');

    // 4. 向后兼容：若外部传入无 componentSummary 的目录项，安全跳过副行不崩溃
    const { componentSummary: _omitted, ...legacyEntry } = gale2;
    const legacyHtml = renderCatalogCardHtml(legacyEntry);
    expect(legacyHtml).toContain('追风反曲弓');
    expect(legacyHtml).not.toContain('class="bl-shop-item-recipe"');
  });

  it('[Crafting Clarity 2] highlights two-way catalog links (upgrade targets when basic selected, components when finished selected) and updates in-place on selection without catalog redraw', () => {
    // 1. 选中 1 阶基础件「精铁短刃」：精确亮出 3 件可合成大件（isUpgradeTargetForSelected）
    const basicSelectedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: ['iron_blade'],
      filter: 'all',
      selectedItemId: 'iron_blade',
    });
    const upgradeTargets = basicSelectedVm.allItems
      .filter((e) => e.isUpgradeTargetForSelected)
      .map((e) => e.itemId)
      .sort();
    expect(upgradeTargets).toEqual([
      'breaker_greatsword',
      'crimson_cleaver',
      'gale_recurve',
    ]);
    expect(basicSelectedVm.allItems.some((e) => e.isComponentOfSelected)).toBe(false);

    const linkedGaleHtml = renderCatalogCardHtml(
      basicSelectedVm.allItems.find((e) => e.itemId === 'gale_recurve')!,
    );
    expect(linkedGaleHtml).toContain('bl-shop-item-card--upgrade-link');
    expect(linkedGaleHtml).toContain('bl-shop-link-badge--upgrade');
    expect(linkedGaleHtml).toContain('aria-hidden="false">可合成</span>');
    expect(linkedGaleHtml).not.toContain('所需散件');

    const unrelatedScepterHtml = renderCatalogCardHtml(
      basicSelectedVm.allItems.find((e) => e.itemId === 'astral_scepter')!,
    );
    expect(unrelatedScepterHtml).not.toContain('bl-shop-item-card--upgrade-link');
    expect(unrelatedScepterHtml).not.toContain('bl-shop-item-card--comp-link');
    expect(unrelatedScepterHtml).not.toContain('可合成');
    expect(unrelatedScepterHtml).not.toContain('所需散件');

    // 2. 选中 2 阶成品「追风反曲弓」：精确亮出 2 件所需散件（isComponentOfSelected）
    const finishedSelectedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: ['iron_blade'],
      filter: 'all',
      selectedItemId: 'gale_recurve',
    });
    const compLinks = finishedSelectedVm.allItems
      .filter((e) => e.isComponentOfSelected)
      .map((e) => e.itemId)
      .sort();
    expect(compLinks).toEqual(['iron_blade', 'swift_bowstring']);
    expect(
      finishedSelectedVm.allItems.some((e) => e.isUpgradeTargetForSelected),
    ).toBe(false);

    const linkedBladeHtml = renderCatalogCardHtml(
      finishedSelectedVm.allItems.find((e) => e.itemId === 'iron_blade')!,
    );
    expect(linkedBladeHtml).toContain('bl-shop-item-card--comp-link');
    expect(linkedBladeHtml).toContain('bl-shop-link-badge--comp');
    expect(linkedBladeHtml).toContain('aria-hidden="false">所需散件</span>');
    expect(linkedBladeHtml).not.toContain('可合成');

    const unrelatedBellHtml = renderCatalogCardHtml(
      finishedSelectedVm.allItems.find((e) => e.itemId === 'mana_bell')!,
    );
    expect(unrelatedBellHtml).not.toContain('bl-shop-item-card--comp-link');
    expect(unrelatedBellHtml).not.toContain('所需散件');

    // 3. 双相同散件成品「破城重剑」：精确亮出「精铁短刃」
    const dupRecipeVm = buildShopPanelViewModel({
      gold: 1200,
      inventory: [],
      filter: 'all',
      selectedItemId: 'breaker_greatsword',
    });
    expect(
      dupRecipeVm.allItems
        .filter((e) => e.isComponentOfSelected)
        .map((e) => e.itemId),
    ).toEqual(['iron_blade']);

    // 4. mountShopPanel 真实就地 DOM 切换校验（含从底部 6 格背包点击基础件 -> 零 catalogEl.innerHTML 重绘同步亮出/切换双向关联徽标）
    class LinkStubElement {
      tagName: string;
      className = '';
      private _innerHTML = '';
      innerHTMLSetCount = 0;
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      classes = new Set<string>();
      classList = {
        toggle: (cls: string, force?: boolean) => {
          const next = force ?? !this.classes.has(cls);
          if (next) this.classes.add(cls);
          else this.classes.delete(cls);
          return next;
        },
        contains: (cls: string) => this.classes.has(cls),
      };
      children: LinkStubElement[] = [];
      parent: LinkStubElement | null = null;
      listeners = new Map<string, ((ev: Event) => void)[]>();
      private readonly roleEls = new Map<string, LinkStubElement>();
      private readonly selectorChildren = new Map<string, LinkStubElement>();
      private catalogCards: LinkStubElement[] = [];

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      get innerHTML(): string {
        return this._innerHTML;
      }
      set innerHTML(val: string) {
        this._innerHTML = val;
        this.innerHTMLSetCount += 1;
        this.catalogCards = [];
        const cardRe =
          /<button[^>]*class="([^"]*)"[^>]*data-catalog-card="1"[^>]*data-item-id="([^"]+)"[^>]*aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g;
        let match: RegExpExecArray | null;
        while ((match = cardRe.exec(val)) !== null) {
          const card = new LinkStubElement('button');
          for (const c of match[1]!.split(/\s+/).filter(Boolean)) {
            card.classes.add(c);
          }
          card.dataset = { action: 'select-item', catalogCard: '1', itemId: match[2]! };
          card.attrs['aria-pressed'] = match[3]!;
          const badgeMatch =
            /<span class="([^"]*)" data-link-badge="1" aria-hidden="(true|false)">([^<]*)<\/span>/.exec(
              match[4]!,
            );
          if (badgeMatch) {
            const badge = new LinkStubElement('span');
            for (const c of badgeMatch[1]!.split(/\s+/).filter(Boolean)) {
              badge.classes.add(c);
            }
            badge.attrs['aria-hidden'] = badgeMatch[2]!;
            badge.textContent = badgeMatch[3]!;
            card.selectorChildren.set('[data-link-badge="1"]', badge);
          }
          this.catalogCards.push(card);
        }
      }
      setAttribute(name: string, value: string): void {
        this.attrs[name] = value;
      }
      appendChild(child: LinkStubElement): LinkStubElement {
        child.parent = this;
        this.children.push(child);
        return child;
      }
      remove(): void {
        if (this.parent) {
          this.parent.children = this.parent.children.filter((c) => c !== this);
          this.parent = null;
        }
      }
      addEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      }
      querySelector(selector: string): LinkStubElement | null {
        const direct = this.selectorChildren.get(selector);
        if (direct) return direct;
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new LinkStubElement('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      querySelectorAll(selector: string): LinkStubElement[] {
        if (selector === '[data-catalog-card="1"]') {
          return this.catalogCards;
        }
        return [];
      }
      closest(selector: string): LinkStubElement | null {
        if (selector === '[data-action]' && this.dataset.action) {
          return this;
        }
        return null;
      }
      dispatchClick(target: LinkStubElement): void {
        const ev = { target } as unknown as Event;
        for (const fn of this.listeners.get('click') ?? []) {
          fn(ev);
        }
      }
    }

    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevElement = (globalThis as Record<string, unknown>).Element;
    (globalThis as Record<string, unknown>).Element = LinkStubElement;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new LinkStubElement(tag),
    };
    try {
      const container = new LinkStubElement('div');
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
      });
      const root = container.children[0]!;
      const catalogEl = root.querySelector('[data-role="catalog"]')!;

      // 初始选中成品「追风反曲弓」：精铁短刃、疾弦亮「所需散件」
      handle.update(finishedSelectedVm);
      const initialBuilds = catalogEl.innerHTMLSetCount;
      const cards = catalogEl.querySelectorAll('[data-catalog-card="1"]');
      const bladeCard = cards.find((c) => c.dataset.itemId === 'iron_blade')!;
      const bowCard = cards.find((c) => c.dataset.itemId === 'swift_bowstring')!;
      const galeCard = cards.find((c) => c.dataset.itemId === 'gale_recurve')!;
      const breakerCard = cards.find((c) => c.dataset.itemId === 'breaker_greatsword')!;
      const scepterCard = cards.find((c) => c.dataset.itemId === 'astral_scepter')!;

      expect(bladeCard.classList.contains('bl-shop-item-card--comp-link')).toBe(true);
      expect(bladeCard.querySelector('[data-link-badge="1"]')!.textContent).toBe('所需散件');
      expect(bowCard.classList.contains('bl-shop-item-card--comp-link')).toBe(true);
      expect(galeCard.classList.contains('bl-shop-item-card--upgrade-link')).toBe(false);

      // 模拟点击底部 6 格背包里的「精铁短刃」-> 零重绘就地切为：追风反曲弓 & 破城重剑亮「可合成」，精铁短刃/疾弦取消「所需散件」
      const backpackBladeBtn = new LinkStubElement('button');
      backpackBladeBtn.dataset = { action: 'select-item', itemId: 'iron_blade' };
      root.dispatchClick(backpackBladeBtn);

      expect(catalogEl.innerHTMLSetCount).toBe(initialBuilds);
      expect(bladeCard.classList.contains('bl-shop-item-card--selected')).toBe(true);
      expect(bladeCard.classList.contains('bl-shop-item-card--comp-link')).toBe(false);
      expect(bladeCard.querySelector('[data-link-badge="1"]')!.textContent).toBe('');
      expect(bladeCard.querySelector('[data-link-badge="1"]')!.attrs['aria-hidden']).toBe('true');
      expect(bowCard.classList.contains('bl-shop-item-card--comp-link')).toBe(false);

      expect(galeCard.classList.contains('bl-shop-item-card--upgrade-link')).toBe(true);
      expect(galeCard.querySelector('[data-link-badge="1"]')!.textContent).toBe('可合成');
      expect(galeCard.querySelector('[data-link-badge="1"]')!.attrs['aria-hidden']).toBe('false');
      expect(breakerCard.classList.contains('bl-shop-item-card--upgrade-link')).toBe(true);
      expect(breakerCard.querySelector('[data-link-badge="1"]')!.textContent).toBe('可合成');
      expect(scepterCard.classList.contains('bl-shop-item-card--upgrade-link')).toBe(false);
      expect(scepterCard.querySelector('[data-link-badge="1"]')!.textContent).toBe('');

      handle.destroy();
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevElement === undefined) {
        delete (globalThis as Record<string, unknown>).Element;
      } else {
        (globalThis as Record<string, unknown>).Element = prevElement;
      }
    }
  });

  it('[Crafting Clarity 3] supports direct one-click quick-craft-upgrade inside buildsInto cards with valid non-nested buttons and duplicate/mobility/combat safety guards', () => {
    // 1. 持有精铁短刃 + 疾弦、持金 700g：
    //    - 追风反曲弓（实付 550g，savedGold 600g）：可一键合成「一键合成 550g」
    //    - 破城重剑（实付 900g，差 200g）：无快合按钮，显安全状态标「差 200g」
    //    - 赤潮饮血刃（实付 950g，差 250g）：无快合按钮，显安全状态标「差 250g」
    const craftVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 700,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'iron_blade',
    });
    const craftById = new Map(craftVm.buildsInto.map((u) => [u.itemId, u]));
    expect(craftById.get('gale_recurve')?.canQuickCraft).toBe(true);
    expect(craftById.get('gale_recurve')?.goldShortfall).toBe(0);
    expect(craftById.get('breaker_greatsword')?.canQuickCraft).toBe(false);
    expect(craftById.get('breaker_greatsword')?.goldShortfall).toBe(200);
    expect(craftById.get('crimson_cleaver')?.canQuickCraft).toBe(false);
    expect(craftById.get('crimson_cleaver')?.goldShortfall).toBe(250);

    const craftHtml = renderShopDetailHtml(craftVm);
    // 校验合法非嵌套结构：外层是 <div class="bl-shop-upgrade-card...">，不含 button 套 button
    expect(craftHtml).toContain('<div class="bl-shop-upgrade-card bl-shop-upgrade-card--craftable">');
    expect(craftHtml).toContain(
      'class="bl-shop-upgrade-main" data-action="select-item" data-item-id="gale_recurve" data-testid="upgrade-card-gale_recurve"',
    );
    expect(craftHtml).toContain(
      'data-action="quick-craft-upgrade" data-item-id="gale_recurve" data-testid="upgrade-quick-craft-gale_recurve"',
    );
    expect(craftHtml).toContain('>一键合成 550g</button>');
    expect(craftHtml).not.toContain('data-testid="upgrade-quick-craft-breaker_greatsword"');
    expect(craftHtml).toContain('data-testid="upgrade-status-breaker_greatsword">差 200g</span>');
    expect(craftHtml).toContain('data-testid="upgrade-status-crimson_cleaver">差 250g</span>');
    // 确认任何 <button ...>...</button> 内都不存在嵌套 <button
    const buttonBodies = [...craftHtml.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)];
    expect(buttonBodies.length).toBeGreaterThan(0);
    for (const match of buttonBodies) {
      expect(match[1]).not.toContain('<button');
    }

    // 2. 0 散件直购场景（savedGold === 0 且金币充足）：展示「直购 ${netCost}g」
    const directBuyVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: [],
      selectedItemId: 'iron_blade',
    });
    const directHtml = renderShopDetailHtml(directBuyVm);
    expect(directHtml).toContain(
      'data-testid="upgrade-quick-craft-gale_recurve"',
    );
    expect(directHtml).toContain('>直购 1150g</button>');
    expect(directHtml).toContain('bl-shop-upgrade-buy--direct');

    // 3. 安全护栏：已持有成品（重复被动）标「已有」无快合按钮；已有成靴看行风草履时冲突鞋履标「移速不叠」无快合按钮
    const dupGuardVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: ['gale_recurve', 'iron_blade'],
      selectedItemId: 'iron_blade',
    });
    expect(
      dupGuardVm.buildsInto.find((u) => u.itemId === 'gale_recurve')?.canQuickCraft,
    ).toBe(false);
    expect(
      dupGuardVm.buildsInto.find((u) => u.itemId === 'breaker_greatsword')?.canQuickCraft,
    ).toBe(true);
    const dupGuardHtml = renderShopDetailHtml(dupGuardVm);
    expect(dupGuardHtml).not.toContain('data-testid="upgrade-quick-craft-gale_recurve"');
    expect(dupGuardHtml).toContain('data-testid="upgrade-status-gale_recurve">已有</span>');
    expect(dupGuardHtml).toContain('data-testid="upgrade-quick-craft-breaker_greatsword"');
    expect(dupGuardHtml).toContain('>一键合成 900g</button>');

    const bootConflictVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 2000,
      inventory: ['strider_greaves'],
      selectedItemId: 'wind_boots',
    });
    expect(bootConflictVm.buildsInto.every((u) => !u.canQuickCraft)).toBe(true);
    const bootConflictHtml = renderShopDetailHtml(bootConflictVm);
    expect(bootConflictHtml).not.toContain('data-action="quick-craft-upgrade"');
    expect(bootConflictHtml).toContain('data-testid="upgrade-status-strider_greaves">已有</span>');
    expect(bootConflictHtml).toContain('data-testid="upgrade-status-starstep_boots">移速不叠</span>');
    expect(bootConflictHtml).toContain('data-testid="upgrade-status-beacon_horn">移速不叠</span>');

    // 仅持有行风草履时（升级消耗自身，无移速冲突）：全部 4 条路线允许安全一键合成
    const cleanBootUpVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: ['wind_boots'],
      selectedItemId: 'wind_boots',
    });
    expect(cleanBootUpVm.buildsInto.every((u) => u.canQuickCraft)).toBe(true);
    const cleanBootUpHtml = renderShopDetailHtml(cleanBootUpVm);
    expect(cleanBootUpHtml).toContain('data-testid="upgrade-quick-craft-strider_greaves"');
    expect(cleanBootUpHtml).toContain('>一键合成 740g</button>');

    // 4. 满 6 格背包（无散件）与战斗期锁定均禁用快合按钮
    const fullBagVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: [
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'iron_blade',
    });
    expect(fullBagVm.buildsInto.every((u) => !u.canQuickCraft)).toBe(true);
    expect(renderShopDetailHtml(fullBagVm)).toContain(
      'data-testid="upgrade-status-gale_recurve">背包已满</span>',
    );

    const lockedVm = buildShopPanelViewModel({
      gold: 2000,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'iron_blade',
      shopAccessible: false,
    });
    expect(lockedVm.buildsInto.every((u) => !u.canQuickCraft)).toBe(true);
    expect(renderShopDetailHtml(lockedVm)).toContain(
      'data-testid="upgrade-status-gale_recurve">营市未开</span>',
    );

    // 5. mountShopPanel DOM 点击事件分派：一键合成直调 onBuyItem，主卡点击走 onSelectItem，非法/冲突/重复/锁定点击严格拦截
    class CraftStubElement {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: CraftStubElement[] = [];
      parent: CraftStubElement | null = null;
      listeners = new Map<string, ((ev: Event) => void)[]>();
      private readonly roleEls = new Map<string, CraftStubElement>();

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      appendChild(child: CraftStubElement): CraftStubElement {
        child.parent = this;
        this.children.push(child);
        return child;
      }
      remove(): void {
        if (this.parent) {
          this.parent.children = this.parent.children.filter((c) => c !== this);
          this.parent = null;
        }
      }
      addEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      }
      querySelector(selector: string): CraftStubElement | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new CraftStubElement('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      closest(selector: string): CraftStubElement | null {
        if (selector === '[data-action]' && this.dataset.action) {
          return this;
        }
        return null;
      }
      dispatchClick(target: CraftStubElement): void {
        const ev = { target } as unknown as Event;
        for (const fn of this.listeners.get('click') ?? []) {
          fn(ev);
        }
      }
    }

    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevElement = (globalThis as Record<string, unknown>).Element;
    (globalThis as Record<string, unknown>).Element = CraftStubElement;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new CraftStubElement(tag),
    };
    try {
      const container = new CraftStubElement('div');
      const events: string[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: (id) => events.push(`buy:${id}`),
        onSellItem: () => {},
        onSelectItem: (id) => events.push(`select:${id}`),
      });
      const root = container.children[0]!;

      // 安全一键合成：点击 quick-craft-upgrade 直接触发 onBuyItem('gale_recurve')
      handle.update(craftVm);
      const quickCraftGale = new CraftStubElement('button');
      quickCraftGale.dataset = {
        action: 'quick-craft-upgrade',
        itemId: 'gale_recurve',
      };
      root.dispatchClick(quickCraftGale);
      expect(events).toEqual(['buy:gale_recurve']);

      // 点击金币不足项或非当前 buildsInto 项：拦截
      events.length = 0;
      const unaffordableCraft = new CraftStubElement('button');
      unaffordableCraft.dataset = {
        action: 'quick-craft-upgrade',
        itemId: 'breaker_greatsword',
      };
      const unrelatedCraft = new CraftStubElement('button');
      unrelatedCraft.dataset = {
        action: 'quick-craft-upgrade',
        itemId: 'astral_scepter',
      };
      root.dispatchClick(unaffordableCraft);
      root.dispatchClick(unrelatedCraft);
      expect(events).toEqual([]);

      // 点击主卡片区域：只切换选中，不触发购买
      const inspectBreaker = new CraftStubElement('button');
      inspectBreaker.dataset = {
        action: 'select-item',
        itemId: 'breaker_greatsword',
      };
      root.dispatchClick(inspectBreaker);
      expect(events).toEqual(['select:breaker_greatsword']);

      // 重复成品护栏：已持有 gale_recurve 时强制拦截 quick-craft-upgrade
      events.length = 0;
      handle.update(dupGuardVm);
      root.dispatchClick(quickCraftGale);
      expect(events).toEqual([]);
      // 未持有破城重剑可正常触发一键合成
      root.dispatchClick(unaffordableCraft);
      expect(events).toEqual(['buy:breaker_greatsword']);

      // 移速冲突护栏：已有奔雷行军靴时强制拦截踏星法履与奔雷行军靴 quick-craft-upgrade
      events.length = 0;
      handle.update(bootConflictVm);
      const conflictStarstep = new CraftStubElement('button');
      conflictStarstep.dataset = {
        action: 'quick-craft-upgrade',
        itemId: 'starstep_boots',
      };
      const dupGreaves = new CraftStubElement('button');
      dupGreaves.dataset = {
        action: 'quick-craft-upgrade',
        itemId: 'strider_greaves',
      };
      root.dispatchClick(conflictStarstep);
      root.dispatchClick(dupGreaves);
      expect(events).toEqual([]);

      // 战斗锁定护栏：shopAccessible: false 强制拦截
      events.length = 0;
      handle.update(lockedVm);
      root.dispatchClick(quickCraftGale);
      expect(events).toEqual([]);

      handle.destroy();
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevElement === undefined) {
        delete (globalThis as Record<string, unknown>).Element;
      } else {
        (globalThis as Record<string, unknown>).Element = prevElement;
      }
    }
  });

  it('[Slice B / P2-3] turns unbuyable recipe-tree component cards into inspectable select-item targets while preserving quickbuy mobility-conflict markers and restores keyboard focus inside root across buy/sell redraws', () => {
    // 1. 三类不可快购场景（波次只读、金币不足、6 格满包）下，.bl-shop-comp-main 均绑定 select-item（无 aria-disabled="true"），
    //    且保留 .bl-shop-comp-quickbuy（含 aria-disabled="true" 与 data-mobility-conflict 标记）
    const unbuyableCases = [
      {
        label: 'readonly_wave',
        vm: buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 2000,
          inventory: [],
          selectedItemId: 'gale_recurve',
          shopAccessible: false,
        }),
      },
      {
        label: 'insufficient_gold',
        vm: buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 100,
          inventory: [],
          selectedItemId: 'gale_recurve',
          shopAccessible: true,
        }),
      },
      {
        label: 'inventory_full',
        vm: buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 2000,
          inventory: [
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
          ],
          selectedItemId: 'gale_recurve',
          shopAccessible: true,
        }),
      },
    ];

    for (const testCase of unbuyableCases) {
      const html = renderShopDetailHtml(testCase.vm);
      const node0Slice = html.slice(
        html.indexOf('data-testid="recipe-node-0"'),
        html.indexOf('data-testid="recipe-node-1"'),
      );
      const mainBtnMatch = /<button[^>]*class="bl-shop-comp-main"[^>]*>/.exec(
        node0Slice,
      );
      expect(mainBtnMatch, testCase.label).not.toBeNull();
      expect(mainBtnMatch![0], testCase.label).toContain(
        'data-action="select-item"',
      );
      expect(mainBtnMatch![0], testCase.label).toContain(
        'data-item-id="iron_blade"',
      );
      expect(mainBtnMatch![0], testCase.label).not.toContain(
        'aria-disabled="true"',
      );

      const quickBuyMatch =
        /<button[^>]*class="[^"]*bl-shop-comp-quickbuy[^"]*"[^>]*>/.exec(
          node0Slice,
        );
      expect(quickBuyMatch, testCase.label).not.toBeNull();
      expect(quickBuyMatch![0], testCase.label).toContain(
        'data-action="quick-buy-component"',
      );
      expect(quickBuyMatch![0], testCase.label).toContain(
        'data-mobility-conflict="0"',
      );
      expect(quickBuyMatch![0], testCase.label).toContain(
        'aria-disabled="true"',
      );
    }

    // 移速冲突 + 不可快购（缺钱）：主卡可点击查看行风草履，底部快购按钮仍保留 data-mobility-conflict="1"
    const conflictShortGoldVm = buildShopPanelViewModel({
      heroId: 'lanternkeeper',
      gold: 100,
      inventory: ['strider_greaves'],
      selectedItemId: 'beacon_horn',
      shopAccessible: true,
    });
    const conflictShortHtml = renderShopDetailHtml(conflictShortGoldVm);
    const conflictNode0 = conflictShortHtml.slice(
      conflictShortHtml.indexOf('data-testid="recipe-node-0"'),
      conflictShortHtml.indexOf('data-testid="recipe-node-1"'),
    );
    const conflictMainMatch = /<button[^>]*class="bl-shop-comp-main"[^>]*>/.exec(
      conflictNode0,
    );
    expect(conflictMainMatch).not.toBeNull();
    expect(conflictMainMatch![0]).toContain('data-action="select-item"');
    expect(conflictMainMatch![0]).toContain('data-item-id="wind_boots"');
    const conflictQbMatch =
      /<button[^>]*class="[^"]*bl-shop-comp-quickbuy[^"]*"[^>]*>/.exec(
        conflictNode0,
      );
    expect(conflictQbMatch).not.toBeNull();
    expect(conflictQbMatch![0]).toContain('data-mobility-conflict="1"');
    expect(conflictQbMatch![0]).toContain('aria-disabled="true"');

    // 可快购态下，主卡仍保留 quick-buy-component 行为不回归
    const buyableVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [],
      selectedItemId: 'gale_recurve',
      shopAccessible: true,
    });
    const buyableHtml = renderShopDetailHtml(buyableVm);
    const buyableNode0 = buyableHtml.slice(
      buyableHtml.indexOf('data-testid="recipe-node-0"'),
      buyableHtml.indexOf('data-testid="recipe-node-1"'),
    );
    const buyableMainMatch = /<button[^>]*class="bl-shop-comp-main"[^>]*>/.exec(
      buyableNode0,
    );
    expect(buyableMainMatch).not.toBeNull();
    expect(buyableMainMatch![0]).toContain('data-action="quick-buy-component"');

    // 2. DOM 实机校验：
    //    (a) 只读/缺钱/满包态点击合成树 .bl-shop-comp-main 正确选中该散件，点击 .bl-shop-comp-quickbuy 仍被拦截；
    //    (b) 买卖重绘替换 innerHTML 时，若焦点位于 root 内则平滑恢复（原按钮仍在 -> 精确恢复；已售槽位变空 -> 相邻/首非空槽位或 shop-buy-cta；快购组件消失 -> shop-buy-cta），
    //        绝不掉落至 document.body，且绝不抢占 root 外部（工坊/画布/body）的焦点。
    class ShopFocusStubElement {
      readonly tagName: string;
      className = '';
      scrollTop = 0;
      textContent = '';
      style: Record<string, string> = {};
      readonly dataset: Record<string, string> = {};
      readonly attributes: Record<string, string> = {};
      children: ShopFocusStubElement[] = [];
      parent: ShopFocusStubElement | null = null;
      private _innerHTML = '';
      private readonly listeners = new Map<string, Set<(ev: Event) => void>>();
      private readonly doc: ShopFocusStubDocument;

      readonly classList = {
        contains: (token: string): boolean =>
          this.className.split(/\s+/).filter(Boolean).includes(token),
        toggle: (token: string, force?: boolean): boolean => {
          const tokens = new Set(this.className.split(/\s+/).filter(Boolean));
          const next = force === undefined ? !tokens.has(token) : Boolean(force);
          if (next) tokens.add(token);
          else tokens.delete(token);
          this.className = [...tokens].join(' ');
          this.attributes.class = this.className;
          return next;
        },
      };

      constructor(tagName: string, doc: ShopFocusStubDocument) {
        this.tagName = tagName.toUpperCase();
        this.doc = doc;
      }

      setAttribute(name: string, value: string): void {
        this.attributes[name] = value;
        if (name === 'class') {
          this.className = value;
        } else if (name.startsWith('data-')) {
          const camel = name
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          this.dataset[camel] = value;
        }
      }

      getAttribute(name: string): string | null {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]!
          : null;
      }

      get innerHTML(): string {
        return this._innerHTML;
      }

      set innerHTML(html: string) {
        // 模拟真实浏览器：替换包含 activeElement 的子树时焦点掉落至 document.body
        if (
          this.doc.activeElement &&
          this.contains(this.doc.activeElement) &&
          this.doc.activeElement !== this
        ) {
          this.doc.activeElement = this.doc.body;
        }
        this._innerHTML = html;
        this.children = [];
        this.parseMarkup(html);
      }

      private parseMarkup(html: string): void {
        const tagRe =
          /<(\/?)(section|header|footer|aside|div|button|span)\b([^>]*)>/gi;
        const stack: ShopFocusStubElement[] = [this];
        let match: RegExpExecArray | null = tagRe.exec(html);
        while (match !== null) {
          const isClosing = match[1] === '/';
          const tag = match[2]!.toUpperCase();
          const attrText = match[3] ?? '';
          if (isClosing) {
            for (let i = stack.length - 1; i >= 1; i -= 1) {
              if (stack[i]!.tagName === tag) {
                stack.length = i;
                break;
              }
            }
          } else {
            const parent = stack[stack.length - 1]!;
            const child = new ShopFocusStubElement(tag, this.doc);
            const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
            let attrMatch: RegExpExecArray | null = attrRe.exec(attrText);
            while (attrMatch !== null) {
              child.setAttribute(attrMatch[1]!, attrMatch[2]!);
              attrMatch = attrRe.exec(attrText);
            }
            child.parent = parent;
            parent.children.push(child);
            if (!attrText.trim().endsWith('/')) {
              stack.push(child);
            }
          }
          match = tagRe.exec(html);
        }
      }

      appendChild(child: ShopFocusStubElement): ShopFocusStubElement {
        child.parent = this;
        this.children.push(child);
        return child;
      }

      remove(): void {
        if (this.parent) {
          this.parent.children = this.parent.children.filter((c) => c !== this);
          this.parent = null;
        }
      }

      contains(node: ShopFocusStubElement | null): boolean {
        if (!node) return false;
        if (node === this) return true;
        for (const child of this.children) {
          if (child.contains(node)) return true;
        }
        return false;
      }

      matches(selector: string): boolean {
        if (selector === '[data-action]') {
          return typeof this.dataset.action === 'string';
        }
        if (selector === '[data-testid]') {
          return typeof this.dataset.testid === 'string';
        }
        if (selector === '[data-catalog-card="1"]') {
          return this.dataset.catalogCard === '1';
        }
        if (selector === '[data-filter-tab="1"]') {
          return this.dataset.filterTab === '1';
        }
        if (selector === '.bl-shop-inv-slot[data-slot-index]') {
          return (
            this.classList.contains('bl-shop-inv-slot') &&
            typeof this.dataset.slotIndex === 'string'
          );
        }
        const clsMatch = /^\.([a-zA-Z0-9_-]+)$/.exec(selector);
        if (clsMatch) {
          return this.classList.contains(clsMatch[1]!);
        }
        const roleMatch = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (roleMatch) {
          return this.dataset.role === roleMatch[1];
        }
        const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(selector);
        if (testIdMatch) {
          return this.dataset.testid === testIdMatch[1];
        }
        return false;
      }

      closest(selector: string): ShopFocusStubElement | null {
        let cur: ShopFocusStubElement | null = this;
        while (cur) {
          if (cur.matches(selector)) return cur;
          cur = cur.parent;
        }
        return null;
      }

      querySelector(selector: string): ShopFocusStubElement | null {
        for (const child of this.children) {
          if (child.matches(selector)) return child;
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
        return null;
      }

      querySelectorAll(selector: string): ShopFocusStubElement[] {
        const res: ShopFocusStubElement[] = [];
        for (const child of this.children) {
          if (child.matches(selector)) res.push(child);
          res.push(...child.querySelectorAll(selector));
        }
        return res;
      }

      focus(): void {
        this.doc.activeElement = this;
      }

      addEventListener(type: string, fn: (ev: Event) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(fn);
      }

      removeEventListener(type: string, fn: (ev: Event) => void): void {
        this.listeners.get(type)?.delete(fn);
      }

      dispatchClick(target: ShopFocusStubElement): void {
        const ev = { target } as unknown as Event;
        for (const fn of [...(this.listeners.get('click') ?? [])]) {
          fn(ev);
        }
      }
    }

    class ShopFocusStubDocument {
      readonly body: ShopFocusStubElement;
      activeElement: ShopFocusStubElement | null;
      constructor() {
        this.body = new ShopFocusStubElement('body', this);
        this.activeElement = this.body;
      }
      createElement(tag: string): ShopFocusStubElement {
        return new ShopFocusStubElement(tag, this);
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const doc = new ShopFocusStubDocument();
    g.document = doc;
    g.Element = ShopFocusStubElement;
    g.HTMLElement = ShopFocusStubElement;
    try {
      const container = doc.createElement('div');
      doc.body.appendChild(container);
      const events: string[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: (id) => events.push(`buy:${id}`),
        onSellItem: (slot) => events.push(`sell:${slot}`),
        onSelectItem: (id) => events.push(`select:${id}`),
      });
      const root = container.children[0]!;

      // (a) 波次只读、缺钱、满包三类不可快购态下点击合成树节点 0 的 .bl-shop-comp-main -> 选中散件 iron_blade，不触发购买；
      //     点击 .bl-shop-comp-quickbuy 仍拦截
      for (const testCase of unbuyableCases) {
        events.length = 0;
        handle.update(testCase.vm);
        const node0 = root.querySelector('[data-testid="recipe-node-0"]')!;
        const compQuickBuyBtn = node0.querySelector('.bl-shop-comp-quickbuy')!;
        const compMainBtn = node0.querySelector('.bl-shop-comp-main')!;
        expect(compQuickBuyBtn, testCase.label).not.toBeNull();
        expect(compMainBtn, testCase.label).not.toBeNull();

        root.dispatchClick(compQuickBuyBtn);
        expect(events, testCase.label).toEqual([]);

        compMainBtn.focus();
        root.dispatchClick(compMainBtn);
        expect(events, testCase.label).toEqual(['select:iron_blade']);
        expect(
          root.querySelector('[data-testid="builds-into"]'),
          testCase.label,
        ).not.toBeNull();
        // 点击不可快购散件卡切入详情页后，焦点也平滑落于营市 root 内而非 document.body
        expect(doc.activeElement, testCase.label).not.toBe(doc.body);
        expect(root.contains(doc.activeElement), testCase.label).toBe(true);
        expect(doc.activeElement?.dataset.testid, testCase.label).toBe(
          'shop-buy-cta',
        );
      }

      // (b1) 聚焦于主购买按钮 shop-buy-cta 触发购买重绘后，焦点仍留在新的 shop-buy-cta 上，不掉到 document.body
      const beforeBuyVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 500,
        inventory: [],
        selectedItemId: 'iron_blade',
        shopAccessible: true,
      });
      handle.update(beforeBuyVm);
      const buyCtaBefore = root.querySelector('[data-testid="shop-buy-cta"]')!;
      buyCtaBefore.focus();
      expect(doc.activeElement).toBe(buyCtaBefore);

      const afterBuyVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 200,
        inventory: ['iron_blade'],
        selectedItemId: 'iron_blade',
        shopAccessible: true,
      });
      handle.update(afterBuyVm);
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('shop-buy-cta');
      expect(doc.activeElement).not.toBe(buyCtaBefore);

      // (b2) 聚焦于非末槽出售按钮 inv-sell-0（双件背包 [iron_blade, swift_bowstring]），出售槽 0 后焦点保持在 inv-sell-0
      const twoItemVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 200,
        inventory: ['iron_blade', 'swift_bowstring'],
        selectedItemId: 'gale_recurve',
        shopAccessible: true,
      });
      handle.update(twoItemVm);
      const sellSlot0 = root.querySelector('[data-testid="inv-sell-0"]')!;
      sellSlot0.focus();
      const oneItemVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 410,
        inventory: ['swift_bowstring'],
        selectedItemId: 'gale_recurve',
        shopAccessible: true,
      });
      handle.update(oneItemVm);
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('inv-sell-0');

      // (b3) 聚焦于末槽出售按钮 inv-sell-1，出售槽 1 使槽 1 变空 -> 优雅回落至前一个非空槽位 inv-sell-0
      handle.update(twoItemVm);
      const sellSlot1 = root.querySelector('[data-testid="inv-sell-1"]')!;
      sellSlot1.focus();
      const remainSlot0Vm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 410,
        inventory: ['iron_blade'],
        selectedItemId: 'gale_recurve',
        shopAccessible: true,
      });
      handle.update(remainSlot0Vm);
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('inv-sell-0');

      // (b4) 聚焦于最后一件装备的出售按钮 inv-sell-0，售空全部背包 -> 优雅回落至主购买/合成按钮 shop-buy-cta
      const lastSellBtn = root.querySelector('[data-testid="inv-sell-0"]')!;
      lastSellBtn.focus();
      const emptyBagVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 620,
        inventory: [],
        selectedItemId: 'gale_recurve',
        shopAccessible: true,
      });
      handle.update(emptyBagVm);
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('shop-buy-cta');

      // (b5) 聚焦于合成树散件快购按钮，购入后该按钮消失 -> 优雅回落至 shop-buy-cta
      const compQbBefore = root.querySelector(
        '[data-testid="recipe-comp-quickbuy-0"]',
      )!;
      expect(compQbBefore).not.toBeNull();
      compQbBefore.focus();
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 320,
          inventory: ['iron_blade'],
          selectedItemId: 'gale_recurve',
          shopAccessible: true,
        }),
      );
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('shop-buy-cta');

      // (b6) 重复散件成品（破城重剑：双铁刃）在 5/6 格时聚焦可用快购按钮 recipe-comp-quickbuy-1，
      //      购入铁刃后满 6 格导致 recipe-comp-quickbuy-1 仍存在但变为 aria-disabled="true"（原按钮失效），
      //      而主合成按钮 shop-buy-cta 因可折抵仍可用 -> 焦点不得滞留在失效按钮上，应优雅回落至 shop-buy-cta
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 1200,
          inventory: [
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
          ],
          selectedItemId: 'breaker_greatsword',
          shopAccessible: true,
        }),
      );
      const dupCompQb1 = root.querySelector(
        '[data-testid="recipe-comp-quickbuy-1"]',
      )!;
      expect(dupCompQb1).not.toBeNull();
      expect(dupCompQb1.getAttribute('aria-disabled')).toBe('false');
      dupCompQb1.focus();
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 900,
          inventory: [
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'oak_buckler',
            'iron_blade',
          ],
          selectedItemId: 'breaker_greatsword',
          shopAccessible: true,
        }),
      );
      const disabledQb1After = root.querySelector(
        '[data-testid="recipe-comp-quickbuy-1"]',
      )!;
      expect(disabledQb1After).not.toBeNull();
      expect(disabledQb1After.getAttribute('aria-disabled')).toBe('true');
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('shop-buy-cta');
      expect(doc.activeElement?.getAttribute('aria-disabled')).toBe('false');

      // (b7) 聚焦可用出售按钮 inv-sell-0 后进入波次只读态（inv-sell-0 变为 aria-disabled="true"），
      //      焦点优雅回落至同槽位可用的查看按钮 inv-select-0
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 500,
          inventory: ['iron_blade'],
          selectedItemId: 'gale_recurve',
          shopAccessible: true,
        }),
      );
      const sellBtnBeforeWave = root.querySelector('[data-testid="inv-sell-0"]')!;
      expect(sellBtnBeforeWave.getAttribute('aria-disabled')).toBe('false');
      sellBtnBeforeWave.focus();
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 500,
          inventory: ['iron_blade'],
          selectedItemId: 'gale_recurve',
          shopAccessible: false,
        }),
      );
      expect(doc.activeElement).not.toBe(doc.body);
      expect(root.contains(doc.activeElement)).toBe(true);
      expect(doc.activeElement?.dataset.testid).toBe('inv-select-0');

      // (b8) 若玩家原本主动停留在已置灰（aria-disabled="true"）按钮上浏览，被动金币跳动重绘不擅自跳走焦点
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 100,
          inventory: [],
          selectedItemId: 'breaker_greatsword',
          shopAccessible: true,
        }),
      );
      const alreadyDisabledQb1 = root.querySelector(
        '[data-testid="recipe-comp-quickbuy-1"]',
      )!;
      expect(alreadyDisabledQb1.getAttribute('aria-disabled')).toBe('true');
      alreadyDisabledQb1.focus();
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 150,
          inventory: [],
          selectedItemId: 'breaker_greatsword',
          shopAccessible: true,
        }),
      );
      expect(doc.activeElement?.dataset.testid).toBe('recipe-comp-quickbuy-1');

      // (b9) 当焦点在 root 外部（如工坊按钮或画布/body）时，营市重绘绝不抢占焦点
      const externalWorkshopBtn = doc.createElement('button');
      externalWorkshopBtn.setAttribute('data-testid', 'workshop-upgrade-btn');
      doc.body.appendChild(externalWorkshopBtn);
      externalWorkshopBtn.focus();
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 999,
          inventory: ['iron_blade', 'swift_bowstring'],
          selectedItemId: 'gale_recurve',
          shopAccessible: true,
        }),
      );
      expect(doc.activeElement).toBe(externalWorkshopBtn);

      doc.body.focus();
      handle.update(beforeBuyVm);
      expect(doc.activeElement).toBe(doc.body);

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('[Slice F2] reflects bounty_warrant (6g/100g, cap 50g, 9 pips), swift_bounty interestMult, and quartermaster_rebate (+85g finished badge without altering upfront netCost)', () => {
    // 1) bounty_warrant at 500g -> +30g / +50g (NOT capped at 25g!), 5/9 pips lit
    const bw500 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [],
      selectedItemId: 'gale_recurve',
      activeDoctrines: ['bounty_warrant'],
    });
    expect(bw500.interest.interestPerStep).toBe(6);
    expect(bw500.interest.maxInterest).toBe(50);
    expect(bw500.interest.nextWaveInterest).toBe(30);
    expect(bw500.interest.isCapped).toBe(false);
    expect(bw500.interest.totalPips).toBe(9);
    expect(bw500.interest.filledPips).toBe(5);
    expect(bw500.interest.nextThresholdGold).toBe(600);
    expect(bw500.interest.nextTierInterest).toBe(36);

    // 2) bounty_warrant at 900g -> capped at +50g with ALL 9/9 pips lit (avoids Math.floor(50/6)=8 bug!)
    const bw900 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 900,
      inventory: [],
      selectedItemId: 'gale_recurve',
      activeDoctrines: ['bounty_warrant'],
    });
    expect(bw900.interest.nextWaveInterest).toBe(50);
    expect(bw900.interest.isCapped).toBe(true);
    expect(bw900.interest.totalPips).toBe(9);
    expect(bw900.interest.filledPips).toBe(9);
    expect(bw900.interest.hintText).toContain('+50g');

    // 3) swift_bounty waveInterestMult = 1.3 combined with bounty_warrant at 500g -> Math.round(30 * 1.3) = 39 / 65, 5/9 pips
    const swiftBw = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [],
      selectedItemId: 'gale_recurve',
      activeDoctrines: ['bounty_warrant'],
      waveInterestMult: 1.3,
    });
    expect(swiftBw.interest.nextWaveInterest).toBe(39);
    expect(swiftBw.interest.maxInterest).toBe(65);
    expect(swiftBw.interest.filledPips).toBe(5);
    expect(swiftBw.interest.totalPips).toBe(9);

    // 4) quartermaster_rebate shows +85g badge on finished item ONLY, preserving upfront netCost/canAfford
    const qmFinished = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1100,
      inventory: [],
      selectedItemId: 'gale_recurve', // cost 1150g -> still unaffordable upfront!
      activeDoctrines: ['quartermaster_rebate'],
    });
    expect(qmFinished.completedItemRebateGold).toBe(85);
    expect(qmFinished.selectedDetail.netCost).toBe(1150);
    expect(qmFinished.selectedDetail.canBuy).toBe(false);
    const finishedHtml = renderShopDetailHtml(qmFinished);
    expect(finishedHtml).toContain('data-testid="shop-rebate-badge"');
    expect(finishedHtml).toContain('+85g');

    const qmBasic = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1100,
      inventory: [],
      selectedItemId: 'iron_blade',
      activeDoctrines: ['quartermaster_rebate'],
    });
    expect(renderShopDetailHtml(qmBasic)).not.toContain('shop-rebate-badge');

    // 5) mountShopPanel re-renders header & detail live when picking doctrines mid-prep at same gold (<100g)
    class DoctrineStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: DoctrineStubEl[] = [];
      scrollTop = 0;
      private readonly roleEls = new Map<string, DoctrineStubEl>();
      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      appendChild(child: DoctrineStubEl): DoctrineStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      setAttribute(): void {}
      querySelector(selector: string): DoctrineStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new DoctrineStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      contains(): boolean {
        return false;
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const container = new DoctrineStubEl('div');
    g.document = {
      activeElement: null,
      createElement(tag: string) {
        return new DoctrineStubEl(tag);
      },
    };
    g.Element = DoctrineStubEl;
    g.HTMLElement = DoctrineStubEl;
    try {
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
      });
      const beforeVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 50,
        inventory: [],
        selectedItemId: 'gale_recurve',
      });
      handle.update(beforeVm);
      const root = container.children[0]!;
      const headerEl = root.querySelector('[data-role="header"]')!;
      const detailEl = root.querySelector('[data-role="detail"]')!;
      expect(headerEl.innerHTML).toContain('/ +25g');
      expect(detailEl.innerHTML).not.toContain('shop-rebate-badge');

      // Same 50g gold, now doctrines picked mid-prep -> headerKey & detailKey MUST invalidate!
      const afterVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 50,
        inventory: [],
        selectedItemId: 'gale_recurve',
        activeDoctrines: ['bounty_warrant', 'quartermaster_rebate'],
      });
      handle.update(afterVm);
      expect(headerEl.innerHTML).toContain('/ +50g');
      expect(headerEl.innerHTML).toContain('每满 100g 获 +6g');
      expect(detailEl.innerHTML).toContain('data-testid="shop-rebate-badge"');

      // Verify swift_bounty waveInterestMult suffix renders & invalidates headerKey
      const swiftVm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 50,
        inventory: [],
        selectedItemId: 'gale_recurve',
        activeDoctrines: ['bounty_warrant', 'quartermaster_rebate'],
        waveInterestMult: 1.3,
      });
      handle.update(swiftVm);
      expect(headerEl.innerHTML).toContain('/ +65g');
      expect(headerEl.innerHTML).toContain('×1.3');

      // Interactive selectItem & setFilter MUST preserve activeDoctrines & waveInterestMult
      handle.selectItem('breaker_greatsword');
      expect(headerEl.innerHTML).toContain('/ +65g');
      expect(headerEl.innerHTML).toContain('每满 100g 获 +6g ×1.3');
      expect(detailEl.innerHTML).toContain('破城重剑');
      expect(detailEl.innerHTML).toContain('data-testid="shop-rebate-badge"');

      handle.setFilter('magic');
      expect(headerEl.innerHTML).toContain('/ +65g');
      expect(headerEl.innerHTML).toContain('每满 100g 获 +6g ×1.3');
      expect(detailEl.innerHTML).toContain('data-testid="shop-rebate-badge"');

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('resolves hero buildPaths, updates recommendations/owned progress, and guards unknown buildPathId inputs', () => {
    const tbDefault = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1100,
      inventory: ['beacon_horn', 'ember_heart'],
      filter: 'recommended',
    });
    expect(tbDefault.buildPaths).toHaveLength(2);
    expect(tbDefault.activeBuildPathId).toBe('tidebreaker_push');
    expect(tbDefault.activeBuildPath?.name).toBe('狂潮破城');
    expect(tbDefault.buildPathExplicit).toBe(false);
    expect(tbDefault.recommendedItemIds).toEqual([
      'strider_greaves',
      'crimson_cleaver',
      'ember_heart',
      'breaker_greatsword',
    ]);
    expect(tbDefault.activeBuildPath?.ownedCount).toBe(1); // ember_heart
    expect(tbDefault.buildPaths[1]?.ownedCount).toBe(2); // beacon_horn + ember_heart

    const tbFortress = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1100,
      inventory: ['beacon_horn', 'ember_heart'],
      filter: 'recommended',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(tbFortress.activeBuildPathId).toBe('tidebreaker_fortress');
    expect(tbFortress.activeBuildPath?.name).toBe('铁潮镇垣');
    expect(tbFortress.buildPathExplicit).toBe(true);
    expect(tbFortress.recommendedItemIds).toEqual([
      'beacon_horn',
      'fortress_cuirass',
      'ember_heart',
      'bastion_aegis',
    ]);
    expect(tbFortress.filteredItems.map((e) => e.itemId)).toEqual([
      'beacon_horn',
      'fortress_cuirass',
      'ember_heart',
      'bastion_aegis',
    ]);
    expect(tbFortress.selectedItemId).toBe('beacon_horn');
    expect(tbFortress.selectedDetail.isRecommended).toBe(true);
    expect(tbFortress.activeBuildPath?.ownedCount).toBe(2);
    expect(tbFortress.activeBuildPath?.totalCount).toBe(4);

    // Basic item buildsInto recommendations also follow the active build path!
    const plateInPush = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1200,
      inventory: [],
      selectedItemId: 'bronze_plate',
      buildPathId: 'tidebreaker_push',
    });
    const plateInFortress = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1200,
      inventory: [],
      selectedItemId: 'bronze_plate',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(
      plateInPush.buildsInto.find((u) => u.itemId === 'fortress_cuirass')?.isRecommended,
    ).toBe(false);
    expect(
      plateInFortress.buildsInto.find((u) => u.itemId === 'fortress_cuirass')?.isRecommended,
    ).toBe(true);

    // Unknown or prototype-key buildPathId safely falls back to default path
    for (const badPathId of ['nonexistent', '__proto__', 'constructor', '']) {
      const safeVm = buildShopPanelViewModel({
        heroId: 'wayweaver',
        gold: 900,
        inventory: [],
        filter: 'recommended',
        buildPathId: badPathId,
      });
      expect(safeVm.activeBuildPathId).toBe('wayweaver_bastion');
      expect(safeVm.recommendedItemIds).toEqual([
        'beacon_horn',
        'chronicle_codex',
        'void_prism',
        'astral_scepter',
      ]);
    }

    // HTML rendering for dual-path hero vs null hero
    const pathsHtml = renderShopBuildPathsHtml(tbFortress);
    expect(pathsHtml).toContain('data-testid="shop-build-path-tidebreaker_push"');
    expect(pathsHtml).toContain('data-testid="shop-build-path-tidebreaker_fortress"');
    expect(pathsHtml).toContain('狂潮破城');
    expect(pathsHtml).toContain('铁潮镇垣');
    expect(pathsHtml).toContain('已成型 2/4');
    expect(renderShopDetailHtml(tbFortress)).toContain('★ 路线推荐 · 铁潮镇垣');

    const noHeroVm = buildShopPanelViewModel({
      heroId: null,
      gold: 500,
      inventory: [],
      filter: 'all',
    });
    expect(noHeroVm.buildPaths).toEqual([]);
    expect(noHeroVm.activeBuildPathId).toBeNull();
    expect(renderShopBuildPathsHtml(noHeroVm)).toBe('');
  });

  it('persists selected buildPath across implicit prepCampOverlay update() calls, updates recommendations live, and isolates state per hero', () => {
    class BuildPathStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: BuildPathStubEl[] = [];
      scrollTop = 0;
      private readonly roleEls = new Map<string, BuildPathStubEl>();
      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      appendChild(child: BuildPathStubEl): BuildPathStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      setAttribute(): void {}
      querySelector(selector: string): BuildPathStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new BuildPathStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      contains(): boolean {
        return false;
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const container = new BuildPathStubEl('div');
    g.document = {
      activeElement: null,
      createElement(tag: string) {
        return new BuildPathStubEl(tag);
      },
    };
    g.Element = BuildPathStubEl;
    g.HTMLElement = BuildPathStubEl;

    const selectedPaths: string[] = [];
    const selectedItems: ItemId[] = [];
    try {
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
        onSelectItem: (id) => selectedItems.push(id),
        onSelectBuildPath: (pathId) => selectedPaths.push(pathId),
      });

      // Initial implicit update (like prepCampOverlay.ts without buildPathId)
      handle.update(
        buildShopPanelViewModel({
          heroId: 'tidebreaker',
          gold: 1100,
          inventory: [],
          filter: 'recommended',
        }),
      );
      const root = container.children[0]!;
      const buildPathsEl = root.querySelector('[data-role="build-paths"]')!;
      const catalogEl = root.querySelector('[data-role="catalog"]')!;
      const detailEl = root.querySelector('[data-role="detail"]')!;

      expect(buildPathsEl.style.display).not.toBe('none');
      expect(buildPathsEl.innerHTML).toContain('狂潮破城');
      expect(buildPathsEl.innerHTML).toContain('铁潮镇垣');
      expect(catalogEl.innerHTML).toContain('shop-card-strider_greaves');
      expect(catalogEl.innerHTML).not.toContain('shop-card-fortress_cuirass');

      // Switch to Path B -> auto-focuses beacon_horn, updates catalog + detail, notifies callbacks
      handle.setBuildPath('tidebreaker_fortress');
      expect(selectedPaths).toEqual(['tidebreaker_fortress']);
      expect(selectedItems).toEqual(['beacon_horn']);
      expect(catalogEl.innerHTML).toContain('shop-card-beacon_horn');
      expect(catalogEl.innerHTML).toContain('shop-card-fortress_cuirass');
      expect(catalogEl.innerHTML).not.toContain('shop-card-strider_greaves');
      expect(detailEl.innerHTML).toContain('★ 路线推荐 · 铁潮镇垣');

      // Simulate prepCampOverlay.ts refreshing shop AFTER buying beacon_horn WITHOUT passing buildPathId!
      handle.update(
        buildShopPanelViewModel({
          heroId: 'tidebreaker',
          gold: 50,
          inventory: ['beacon_horn'],
          selectedItemId: 'beacon_horn',
          filter: 'recommended',
        }),
      );
      expect(buildPathsEl.innerHTML).toContain('已成型 1/4');
      expect(catalogEl.innerHTML).toContain('shop-card-fortress_cuirass');
      expect(catalogEl.innerHTML).not.toContain('shop-card-strider_greaves');
      expect(detailEl.innerHTML).toContain('★ 路线推荐 · 铁潮镇垣');

      // selectItem & setFilter preserve active build path too
      handle.selectItem('fortress_cuirass');
      expect(detailEl.innerHTML).toContain('烽垣重铠');
      expect(detailEl.innerHTML).toContain('★ 路线推荐 · 铁潮镇垣');

      handle.setFilter('all');
      expect(buildPathsEl.innerHTML).toContain('已成型 1/4');
      handle.setFilter('recommended');
      expect(catalogEl.innerHTML).toContain('shop-card-fortress_cuirass');

      // Switching to another hero (wayweaver) uses Wayweaver's own route cleanly
      handle.update(
        buildShopPanelViewModel({
          heroId: 'wayweaver',
          gold: 1000,
          inventory: [],
          filter: 'recommended',
        }),
      );
      expect(buildPathsEl.innerHTML).toContain('策旗星枢');
      expect(buildPathsEl.innerHTML).toContain('踏星织梭');
      expect(catalogEl.innerHTML).toContain('shop-card-astral_scepter');

      // Cross-match reset() reuse: prepCampOverlay passes default Path A's first item on fresh match
      // while sticky memory still holds Path B -> auto-refocuses Path B's first item cleanly!
      handle.update(
        buildShopPanelViewModel({
          heroId: 'tidebreaker',
          gold: 500,
          inventory: [],
          filter: 'recommended',
        }),
      );
      expect(catalogEl.innerHTML).toContain('shop-card-beacon_horn');
      expect(detailEl.innerHTML).toContain('烽火传令号');
      expect(detailEl.innerHTML).toContain('★ 路线推荐 · 铁潮镇垣');

      // Explicit buildPathId overrides sticky memory (controlled mode)
      handle.update(
        buildShopPanelViewModel({
          heroId: 'tidebreaker',
          gold: 1000,
          inventory: [],
          filter: 'recommended',
          buildPathId: 'tidebreaker_push',
        }),
      );
      expect(catalogEl.innerHTML).toContain('shop-card-strider_greaves');
      expect(catalogEl.innerHTML).not.toContain('shop-card-fortress_cuirass');

      // Every single canonical hero (8/8) exposes 2 build paths & renders the shop route bar
      for (const hero of HERO_LIST) {
        const heroVm = buildShopPanelViewModel({
          heroId: hero.id,
          gold: 1000,
          inventory: [],
          filter: 'recommended',
        });
        expect(heroVm.buildPaths).toHaveLength(2);
        const barHtml = renderShopBuildPathsHtml(heroVm);
        expect(barHtml).toContain(`shop-build-path-${heroVm.buildPaths[0]!.id}`);
        expect(barHtml).toContain(`shop-build-path-${heroVm.buildPaths[1]!.id}`);
      }

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('highlights W6/W11 doctrine-synergistic build paths without force-switching, handles W11 1:1 ties, and invalidates mounted bar live', () => {
    // 1. No active doctrines -> zero synergy badges
    const plainVm = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 800,
      inventory: [],
      filter: 'recommended',
    });
    expect(plainVm.buildPaths[0]?.isDoctrineSynergy).toBe(false);
    expect(plainVm.buildPaths[1]?.isDoctrineSynergy).toBe(false);
    expect(plainVm.buildPaths[0]?.matchedDoctrineLabels).toEqual([]);
    expect(renderShopBuildPathsHtml(plainVm)).not.toContain('shop-build-synergy-');

    // 2. W6 rapid_turrets matches Path B (铁潮镇垣) while Path A remains active (no forced route flip)
    const fortressDocVm = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 800,
      inventory: [],
      filter: 'recommended',
      activeDoctrines: ['rapid_turrets', 'rapid_turrets', 'unknown_doc', '__proto__'],
    });
    expect(fortressDocVm.activeBuildPathId).toBe('tidebreaker_push');
    expect(fortressDocVm.buildPaths[0]?.isDoctrineSynergy).toBe(false);
    expect(fortressDocVm.buildPaths[1]?.isDoctrineSynergy).toBe(true);
    expect(fortressDocVm.buildPaths[1]?.matchedDoctrineIds).toEqual(['rapid_turrets']);
    expect(fortressDocVm.buildPaths[1]?.matchedDoctrineLabels).toEqual(['连弩哨塔']);
    const hintHtml = renderShopBuildPathsHtml(fortressDocVm);
    expect(hintHtml).toContain('data-testid="shop-build-synergy-tidebreaker_fortress"');
    expect(hintHtml).not.toContain('data-testid="shop-build-synergy-tidebreaker_push"');
    expect(hintHtml).toContain('data-testid="shop-build-synergy-hint"');
    expect(hintHtml).toContain('铁潮镇垣');
    expect(hintHtml).toContain('连弩哨塔');

    // Switching to Path B shows active synergy badge and drops alternate hint
    const activeFortressVm = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 800,
      inventory: [],
      filter: 'recommended',
      buildPathId: 'tidebreaker_fortress',
      activeDoctrines: ['rapid_turrets'],
    });
    const activeSynHtml = renderShopBuildPathsHtml(activeFortressVm);
    expect(activeSynHtml).toContain('data-testid="shop-build-summary-synergy"');
    expect(activeSynHtml).toContain('连弩哨塔');
    expect(activeSynHtml).toContain(`title="${escapeHtml(activeFortressVm.activeBuildPath!.summary)}"`);
    expect(activeSynHtml).not.toContain('data-testid="shop-build-synergy-hint"');

    // 3. W11 1:1 tie (woodland_ambush -> Path A, rapid_turrets -> Path B): both pills light up cleanly, no force-switch
    const tieVm = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 800,
      inventory: [],
      filter: 'recommended',
      activeDoctrines: ['rapid_turrets', 'woodland_ambush'],
    });
    expect(tieVm.activeBuildPathId).toBe('tidebreaker_push');
    expect(tieVm.buildPaths[0]?.isDoctrineSynergy).toBe(true);
    expect(tieVm.buildPaths[0]?.matchedDoctrineLabels).toEqual(['踏林奔袭']);
    expect(tieVm.buildPaths[1]?.isDoctrineSynergy).toBe(true);
    expect(tieVm.buildPaths[1]?.matchedDoctrineLabels).toEqual(['连弩哨塔']);
    const tieHtml = renderShopBuildPathsHtml(tieVm);
    expect(tieHtml).toContain('data-testid="shop-build-synergy-tidebreaker_push"');
    expect(tieHtml).toContain('data-testid="shop-build-synergy-tidebreaker_fortress"');
    expect(tieHtml).toContain('data-testid="shop-build-summary-synergy"');
    expect(tieHtml).toContain('踏林奔袭');
    expect(tieHtml).not.toContain('data-testid="shop-build-synergy-hint"');

    // 4. Mounted shopPanel invalidates buildPathsKey immediately when activeDoctrines arrives mid-prep
    class SynStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: SynStubEl[] = [];
      scrollTop = 0;
      private readonly roleEls = new Map<string, SynStubEl>();
      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      appendChild(child: SynStubEl): SynStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      setAttribute(): void {}
      querySelector(selector: string): SynStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(selector);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new SynStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      contains(): boolean {
        return false;
      }
    }
    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const container = new SynStubEl('div');
    g.document = {
      activeElement: null,
      createElement(tag: string) {
        return new SynStubEl(tag);
      },
    };
    g.Element = SynStubEl;
    g.HTMLElement = SynStubEl;
    try {
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
      });
      handle.update(plainVm);
      const buildPathsEl = container.children[0]!.querySelector('[data-role="build-paths"]')!;
      expect(buildPathsEl.innerHTML).not.toContain('shop-build-synergy-');

      handle.update(fortressDocVm);
      expect(buildPathsEl.innerHTML).toContain('data-testid="shop-build-synergy-tidebreaker_fortress"');
      expect(buildPathsEl.innerHTML).toContain('连弩哨塔');
      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('computes combat-truth Lv15 statHighlights (respecting astral_amplify & 40% CDR cap) and embeds them in build-path tooltips across all 8 heroes', () => {
    for (const hero of HERO_LIST) {
      const vm = buildShopPanelViewModel({
        heroId: hero.id,
        gold: 1000,
        inventory: [],
        filter: 'recommended',
      });
      expect(vm.buildPaths).toHaveLength(2);
      const [pathA, pathB] = vm.buildPaths;
      expect(pathA!.statHighlights.length).toBeGreaterThanOrEqual(3);
      expect(pathB!.statHighlights.length).toBeGreaterThanOrEqual(3);
      expect(pathA!.statHighlights).not.toEqual(pathB!.statHighlights);
    }

    // Tidebreaker Path A (AD/Vamp/Pen) vs Path B (HP/Armor/MR)
    const tbVm = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1000,
      inventory: [],
    });
    expect(tbVm.buildPaths[0]!.statHighlights.join(' ')).toContain('攻击 +117');
    expect(tbVm.buildPaths[1]!.statHighlights.join(' ')).toContain('生命 +1300');
    expect(tbVm.buildPaths[1]!.statHighlights.join(' ')).toContain('护甲 +90');
    const tbBarHtml = renderShopBuildPathsHtml(tbVm);
    expect(tbBarHtml).toContain('满装加成：');
    expect(tbBarHtml).toContain('生命 +1300');

    // Lanternkeeper Path A respects exact 40% CDR cap (not raw 44%)
    const lk = HERO_LIST.find((h) => h.id === 'lanternkeeper')!;
    const lkAHl = formatBuildPathStatHighlights(lk, lk.recommendedItems, 6);
    expect(lkAHl).toContain('冷却 +40%');
    // Lanternkeeper Path B reflects astral_amplify +18% total AP (> raw 185 AP)
    const lkBHl = formatBuildPathStatHighlights(lk, lk.buildPaths![1]!.items, 6);
    const apChip = lkBHl.find((s) => s.startsWith('法强 +'));
    expect(apChip).toBeDefined();
    expect(Number(apChip!.replace('法强 +', ''))).toBeGreaterThan(200);
  });

  it('tracks sequential #1-#4 recommendedOrder, highlights first unowned nextItemId, and supports 1-click jump from build-progress button', () => {
    // 1. Empty inventory -> #1 (beacon_horn) is nextItemId for tidebreaker_fortress
    const vm0 = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1200,
      inventory: [],
      filter: 'recommended',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(vm0.activeBuildPath?.nextItemId).toBe('beacon_horn');
    expect(vm0.activeBuildPath?.nextItemName).toBe('烽火传令号');
    expect(vm0.filteredItems.map((e) => e.recommendedOrder)).toEqual([1, 2, 3, 4]);
    expect(vm0.filteredItems.map((e) => e.isNextRecommended)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(
      vm0.allItems.find((e) => e.itemId === 'strider_greaves')?.recommendedOrder,
    ).toBeNull();
    expect(renderCatalogCardHtml(vm0.filteredItems[0]!)).toContain('★下件#1');
    expect(renderCatalogCardHtml(vm0.filteredItems[1]!)).toContain('★#2');
    expect(renderShopDetailHtml(vm0)).toContain('data-testid="shop-detail-next-badge"');

    // 2. Owning #1 + #3 (skipping #2) -> nextItemId targets first missing (#2 fortress_cuirass)
    const vmSkip = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1200,
      inventory: ['beacon_horn', 'ember_heart'],
      filter: 'recommended',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(vmSkip.activeBuildPath?.nextItemId).toBe('fortress_cuirass');
    expect(vmSkip.activeBuildPath?.nextItemName).toBe('烽垣重铠');
    expect(vmSkip.filteredItems.map((e) => e.isNextRecommended)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    const barHtmlSkip = renderShopBuildPathsHtml(vmSkip);
    expect(barHtmlSkip).toContain('data-action="select-item"');
    expect(barHtmlSkip).toContain('data-item-id="fortress_cuirass"');
    expect(barHtmlSkip).toContain('已成型 2/4 ▸');

    // 3. Owning all 4/4 finished items -> nextItemId is null, badge shows ✓
    const vmFull = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 1200,
      inventory: ['beacon_horn', 'fortress_cuirass', 'ember_heart', 'bastion_aegis'],
      filter: 'recommended',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(vmFull.activeBuildPath?.nextItemId).toBeNull();
    expect(vmFull.filteredItems.every((e) => !e.isNextRecommended)).toBe(true);
    const barHtmlFull = renderShopBuildPathsHtml(vmFull);
    expect(barHtmlFull).toContain('已成型 4/4 ✓');
    expect(barHtmlFull).not.toContain('bl-shop-build-progress--jump');
  });

  it('highlights missing tier-1 components of the active next build-path item and ranks basic-item upgrades by next-recommended order', () => {
    // 1. Tidebreaker Path B (#1 beacon_horn = wind_boots + oak_buckler) with empty bag
    const vm0 = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 400,
      inventory: [],
      filter: 'basic',
      selectedItemId: 'oak_buckler',
      buildPathId: 'tidebreaker_fortress',
    });
    const nextCompIds0 = vm0.filteredItems
      .filter((e) => e.isNextComponent)
      .map((e) => e.itemId);
    expect(nextCompIds0).toEqual(['oak_buckler', 'wind_boots']);
    expect(renderCatalogCardHtml(vm0.filteredItems.find((e) => e.itemId === 'wind_boots')!)).toContain(
      '下件材料',
    );
    expect(vm0.buildsInto[0]!.itemId).toBe('beacon_horn');
    expect(vm0.buildsInto[0]!.recommendedOrder).toBe(1);
    expect(vm0.buildsInto[0]!.isNextRecommended).toBe(true);
    expect(vm0.buildsInto[1]!.itemId).toBe('fortress_cuirass');
    expect(vm0.buildsInto[1]!.recommendedOrder).toBe(2);
    expect(vm0.buildsInto[1]!.isNextRecommended).toBe(false);
    const detailHtml0 = renderShopDetailHtml(vm0);
    expect(detailHtml0).toContain('★下件#1');
    expect(detailHtml0).toContain('★#2');
    expect(detailHtml0).toContain('bl-shop-upgrade-card--next');

    // 2. After buying oak_buckler -> ONLY wind_boots stays flagged as isNextComponent for #1 beacon_horn
    const vm1 = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 400,
      inventory: ['oak_buckler'],
      filter: 'basic',
      selectedItemId: 'oak_buckler',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(
      vm1.filteredItems.filter((e) => e.isNextComponent).map((e) => e.itemId),
    ).toEqual(['wind_boots']);

    // 3. After completing #1 beacon_horn -> nextItem is #2 fortress_cuirass (oak_buckler + bronze_plate);
    // oak_buckler buildsInto puts #2 fortress_cuirass FIRST as ★下件#2 above owned #1 beacon_horn
    const vm2 = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 600,
      inventory: ['beacon_horn'],
      filter: 'basic',
      selectedItemId: 'oak_buckler',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(
      vm2.filteredItems.filter((e) => e.isNextComponent).map((e) => e.itemId),
    ).toEqual(['oak_buckler', 'bronze_plate']);
    expect(vm2.buildsInto[0]!.itemId).toBe('fortress_cuirass');
    expect(vm2.buildsInto[0]!.isNextRecommended).toBe(true);
    expect(vm2.buildsInto[0]!.recommendedOrder).toBe(2);
    const detailHtml2 = renderShopDetailHtml(vm2);
    expect(detailHtml2).toContain('★下件#2');
    expect(detailHtml2).toContain('★#1');

    // 4. Duplicate-component recipe (#4 bastion_aegis = bronze_plate + bronze_plate):
    // owning 1 bronze_plate keeps bronze_plate flagged until 2 are owned
    const vmDup1 = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 600,
      inventory: ['beacon_horn', 'fortress_cuirass', 'ember_heart', 'bronze_plate'],
      filter: 'basic',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(
      vmDup1.filteredItems.filter((e) => e.isNextComponent).map((e) => e.itemId),
    ).toEqual(['bronze_plate']);
    const vmDup2 = buildShopPanelViewModel({
      heroId: 'tidebreaker',
      gold: 600,
      inventory: ['beacon_horn', 'fortress_cuirass', 'ember_heart', 'bronze_plate', 'bronze_plate'],
      filter: 'basic',
      buildPathId: 'tidebreaker_fortress',
    });
    expect(vmDup2.filteredItems.some((e) => e.isNextComponent)).toBe(false);
  });

  it('Slice G2: computes dual-route swap diffs, marks alternate-route items in catalog/upgrades, and switches routes cleanly from detail badge', () => {
    // 1. All 8 heroes: active path has empty swap arrays & full sharedItemCount; inactive path has accurate swapIn/swapOut/sharedItemCount
    for (const hero of HERO_LIST) {
      const vm = buildShopPanelViewModel({
        heroId: hero.id,
        gold: 1200,
        inventory: [],
        filter: 'all',
      });
      expect(vm.buildPaths).toHaveLength(2);
      const [pathA, pathB] = vm.buildPaths;
      expect(pathA!.isActive).toBe(true);
      expect(pathA!.swapInNames).toEqual([]);
      expect(pathA!.swapOutNames).toEqual([]);
      expect(pathA!.sharedItemCount).toBe(pathA!.totalCount);

      expect(pathB!.isActive).toBe(false);
      expect(pathB!.swapInNames.length).toBeGreaterThanOrEqual(2);
      expect(pathB!.swapOutNames.length).toBeGreaterThanOrEqual(2);
      expect(pathB!.sharedItemCount + pathB!.swapInNames.length).toBe(pathB!.totalCount);
      expect(pathB!.sharedItemCount + pathB!.swapOutNames.length).toBe(pathA!.totalCount);

      // Inactive build path pill tooltip embeds exact swap diff
      const barHtml = renderShopBuildPathsHtml(vm);
      expect(barHtml).toContain('换装差异：换入');
      expect(barHtml).toContain(pathB!.swapInNames[0]!);
    }

    // 2. Ironwall on Path A (玄甲镇岳): Path B exclusive items (beacon_horn, beacon_censer) carry altBuildPath; Path A recommended items (e.g. fortress_cuirass, shared warden_mantle / bastion_aegis) do NOT
    const iwPathA = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 1200,
      inventory: [],
      filter: 'all',
      selectedItemId: 'beacon_censer',
    });
    const censerEntry = iwPathA.allItems.find((e) => e.itemId === 'beacon_censer')!;
    const hornEntry = iwPathA.allItems.find((e) => e.itemId === 'beacon_horn')!;
    const cuirassEntry = iwPathA.allItems.find((e) => e.itemId === 'fortress_cuirass')!;
    const basicBellEntry = iwPathA.allItems.find((e) => e.itemId === 'mana_bell')!;

    expect(censerEntry.isRecommended).toBe(false);
    expect(censerEntry.altBuildPath).not.toBeNull();
    expect(censerEntry.altBuildPath!.id).toBe('ironwall_bastion_aura');
    expect(censerEntry.altBuildPath!.order).toBe(2);
    expect(hornEntry.altBuildPath!.id).toBe('ironwall_bastion_aura');
    expect(hornEntry.altBuildPath!.order).toBe(1);
    expect(cuirassEntry.isRecommended).toBe(true);
    expect(cuirassEntry.altBuildPath).toBeNull();
    expect(basicBellEntry.altBuildPath).toBeNull();

    // Catalog card & detail panel render muted ◇备选 and clickable ◇ 备选·<name> ▸ button
    const censerCardHtml = renderCatalogCardHtml(censerEntry);
    expect(censerCardHtml).toContain('data-testid="shop-alt-rec-beacon_censer"');
    expect(censerCardHtml).toContain('◇备选');
    const detailHtmlA = renderShopDetailHtml(iwPathA);
    expect(detailHtmlA).toContain('data-testid="shop-detail-alt-path-btn"');
    expect(detailHtmlA).toContain('data-action="select-build-path"');
    expect(detailHtmlA).toContain('data-build-path-id="ironwall_bastion_aura"');
    expect(detailHtmlA).toContain('◇ 备选·');

    // 3. Basic item buildsInto: mana_bell on Ironwall Path A ranks active-route warden_mantle FIRST, then alt-route beacon_censer SECOND ahead of non-route items
    const bellVm = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 1200,
      inventory: [],
      filter: 'basic',
      selectedItemId: 'mana_bell',
    });
    expect(bellVm.buildsInto[0]!.itemId).toBe('warden_mantle');
    expect(bellVm.buildsInto[0]!.isRecommended).toBe(true);
    expect(bellVm.buildsInto[1]!.itemId).toBe('beacon_censer');
    expect(bellVm.buildsInto[1]!.isRecommended).toBe(false);
    expect(bellVm.buildsInto[1]!.altBuildPath!.id).toBe('ironwall_bastion_aura');
    expect(bellVm.buildsInto[2]!.isRecommended).toBe(false);
    expect(bellVm.buildsInto[2]!.altBuildPath).toBeNull();
    expect(renderShopDetailHtml(bellVm)).toContain('data-testid="upgrade-alt-rec-beacon_censer"');
    expect(renderShopDetailHtml(bellVm)).toContain('◇备选#2');

    // 4. Live mounted ShopPanel: clicking ◇ 备选·<name> ▸ switches to Path B, fires onSelectBuildPath, and keeps beacon_censer selected as ★ 路线推荐
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevElement = (globalThis as Record<string, unknown>).Element;
    const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
    class AltStubEl {
      tagName: string;
      className = '';
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      textContent = '';
      innerHTML = '';
      children: AltStubEl[] = [];
      parentElement: AltStubEl | null = null;
      attrs: Record<string, string> = {};
      listeners: Record<string, Array<(e: unknown) => void>> = {};
      scrollTop = 0;
      private readonly roleEls = new Map<string, AltStubEl>();
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      appendChild(child: AltStubEl): AltStubEl {
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      remove(): void {}
      contains(): boolean {
        return false;
      }
      setAttribute(name: string, val: string): void {
        this.attrs[name] = val;
        if (name.startsWith('data-')) {
          const camel = name
            .slice(5)
            .replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
          this.dataset[camel] = val;
        }
      }
      getAttribute(name: string): string | null {
        return this.attrs[name] ?? null;
      }
      addEventListener(type: string, fn: (e: unknown) => void): void {
        (this.listeners[type] ??= []).push(fn);
      }
      removeEventListener(type: string, fn: (e: unknown) => void): void {
        const list = this.listeners[type];
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      }
      closest(sel: string): AltStubEl | null {
        let cur: AltStubEl | null = this;
        while (cur) {
          if (sel === '[data-action]' && cur.dataset.action) return cur;
          cur = cur.parentElement;
        }
        return null;
      }
      querySelector(sel: string): AltStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new AltStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      querySelectorAll(): AltStubEl[] {
        return [];
      }
      dispatchClick(target: AltStubEl): void {
        for (const fn of this.listeners.click ?? []) {
          fn({ target });
        }
      }
    }
    const g = globalThis as Record<string, unknown>;
    const container = new AltStubEl('div');
    g.document = {
      activeElement: null,
      createElement(tag: string) {
        return new AltStubEl(tag);
      },
    };
    g.Element = AltStubEl;
    g.HTMLElement = AltStubEl;
    try {
      const switchedPaths: string[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
        onSelectBuildPath: (id) => switchedPaths.push(id),
      });
      handle.update(iwPathA);
      const root = container.children[0]!;
      const detailEl = root.querySelector('[data-role="detail"]')!;
      expect(detailEl.innerHTML).toContain('data-testid="shop-detail-alt-path-btn"');

      // Simulate clicking ◇ 备选·传令祝祷 ▸ inside detail panel
      const syntheticAltBtn = new AltStubEl('button');
      syntheticAltBtn.setAttribute('data-action', 'select-build-path');
      syntheticAltBtn.setAttribute('data-build-path-id', 'ironwall_bastion_aura');
      root.dispatchClick(syntheticAltBtn);

      expect(switchedPaths).toEqual(['ironwall_bastion_aura']);
      expect(detailEl.innerHTML).toContain('★ 路线推荐 · ');
      expect(detailEl.innerHTML).not.toContain('data-testid="shop-detail-alt-path-btn"');
      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('Slice I2: surfaces next build-path item net cost, shortfall, and ready-to-buy CTA with live gold/component cache invalidation', () => {
    // 1. Shortfall state: Ironwall Path B (#1 beacon_horn = 1050g = wind_boots 260 + oak_buckler 300 + 490) with 600g -> short 450g
    const vmShort = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 600,
      inventory: [],
      filter: 'recommended',
      buildPathId: 'ironwall_bastion_aura',
    });
    expect(vmShort.activeBuildPath!.nextItemId).toBe('beacon_horn');
    expect(vmShort.activeBuildPath!.nextItemNetCost).toBe(1050);
    expect(vmShort.activeBuildPath!.nextItemGoldShortfall).toBe(450);
    expect(vmShort.activeBuildPath!.nextItemCanAfford).toBe(false);
    expect(vmShort.activeBuildPath!.nextItemCanBuy).toBe(false);
    const barShortHtml = renderShopBuildPathsHtml(vmShort);
    expect(barShortHtml).toContain('已成型 0/4 ▸');
    expect(barShortHtml).toContain('data-testid="shop-build-next-afford"');
    expect(barShortHtml).toContain('下件 #1 差 450g');
    expect(barShortHtml).not.toContain('★可购');

    // 2. Owning tier-1 component oak_buckler (300g) deducts netCost to 750g; with 800g -> ready to craft immediately!
    const vmReady = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 800,
      inventory: ['oak_buckler'],
      filter: 'recommended',
      buildPathId: 'ironwall_bastion_aura',
    });
    expect(vmReady.activeBuildPath!.nextItemNetCost).toBe(750);
    expect(vmReady.activeBuildPath!.nextItemGoldShortfall).toBe(0);
    expect(vmReady.activeBuildPath!.nextItemCanAfford).toBe(true);
    expect(vmReady.activeBuildPath!.nextItemCanBuy).toBe(true);
    const barReadyHtml = renderShopBuildPathsHtml(vmReady);
    expect(barReadyHtml).toContain('bl-shop-build-progress--ready');
    expect(barReadyHtml).toContain('★可购 #1 烽火传令号 750g');

    // 3. Combat lock guard: enough gold during wave combat (shopAccessible=false) must NOT show ★可购
    const vmLocked = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 1200,
      inventory: ['oak_buckler'],
      filter: 'recommended',
      shopAccessible: false,
      buildPathId: 'ironwall_bastion_aura',
    });
    expect(vmLocked.activeBuildPath!.nextItemCanAfford).toBe(true);
    expect(vmLocked.activeBuildPath!.nextItemCanBuy).toBe(false);
    const barLockedHtml = renderShopBuildPathsHtml(vmLocked);
    expect(barLockedHtml).not.toContain('★可购');
    expect(barLockedHtml).toContain('下件 #1 待备战');

    // 4. 6-slot full bag guard without matching component: canAfford=true but canBuy=false -> shows 满格 instead of ★可购
    const vmFull = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 2000,
      inventory: ['iron_blade', 'iron_blade', 'iron_blade', 'iron_blade', 'iron_blade', 'iron_blade'],
      filter: 'recommended',
      buildPathId: 'ironwall_bastion_aura',
    });
    expect(vmFull.activeBuildPath!.nextItemCanAfford).toBe(true);
    expect(vmFull.activeBuildPath!.nextItemCanBuy).toBe(false);
    const barFullHtml = renderShopBuildPathsHtml(vmFull);
    expect(barFullHtml).not.toContain('★可购');
    expect(barFullHtml).toContain('下件 #1 满格');

    // 5. All 4 items completed: chip omitted, shows 已成型 4/4 ✓
    const vmDone = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 1000,
      inventory: ['beacon_horn', 'beacon_censer', 'warden_mantle', 'bastion_aegis'],
      filter: 'recommended',
      buildPathId: 'ironwall_bastion_aura',
    });
    expect(vmDone.activeBuildPath!.nextItemNetCost).toBeNull();
    expect(vmDone.activeBuildPath!.nextItemCanBuy).toBe(false);
    const barDoneHtml = renderShopBuildPathsHtml(vmDone);
    expect(barDoneHtml).toContain('已成型 4/4 ✓');
    expect(barDoneHtml).not.toContain('data-testid="shop-build-next-afford"');

    // 6. Mounted mountShopPanel invalidates buildPathsEl live when gold rises OR tier-1 component is bought (even though ownedCount & nextItemId stay unchanged)
    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    class AffordStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: AffordStubEl[] = [];
      scrollTop = 0;
      private readonly roleEls = new Map<string, AffordStubEl>();
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      appendChild(child: AffordStubEl): AffordStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      setAttribute(): void {}
      contains(): boolean {
        return false;
      }
      querySelector(sel: string): AffordStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new AffordStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
    }
    const container = new AffordStubEl('div');
    g.document = {
      activeElement: null,
      createElement(tag: string) {
        return new AffordStubEl(tag);
      },
    };
    g.Element = AffordStubEl;
    g.HTMLElement = AffordStubEl;
    try {
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
      });
      const root = container.children[0]!;
      const buildPathsEl = root.querySelector('[data-role="build-paths"]')!;

      handle.update(vmShort);
      expect(buildPathsEl.innerHTML).toContain('下件 #1 差 450g');

      // Buying oak_buckler + gaining gold keeps ownedCount=0 & nextItemId='beacon_horn', yet buildPathsEl updates immediately to ★可购!
      handle.update(vmReady);
      expect(buildPathsEl.innerHTML).toContain('★可购 #1 烽火传令号 750g');

      // Entering combat locks shop -> switches immediately to 待备战
      handle.update(vmLocked);
      expect(buildPathsEl.innerHTML).toContain('下件 #1 待备战');

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('Slice I5: guides 6/6 full-bag in-place crafting (6→6 & 6→5), prevents panic-selling, and clarifies unbuyable catalog reasons', () => {
    // 1. 6/6 holding 1 component (iron_blade) -> gale_recurve crafts in-place (6→6); missing swift_bowstring cannot be bought singly
    const fullOneCompVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'gale_recurve',
    });
    expect(fullOneCompVm.usedSlots).toBe(6);
    expect(fullOneCompVm.selectedDetail.resultingSlotCount).toBe(6);
    expect(fullOneCompVm.recipeTree?.resultingSlotCount).toBe(6);
    expect(fullOneCompVm.selectedDetail.canBuy).toBe(true);

    const oneCompDetailHtml = renderShopDetailHtml(fullOneCompVm);
    expect(oneCompDetailHtml).toContain('data-testid="shop-detail-inplace-badge">原位合成 6→6</span>');
    expect(oneCompDetailHtml).toContain('原位合成(6→6)');
    expect(oneCompDetailHtml).toContain('data-testid="recipe-inplace-hint"');
    expect(oneCompDetailHtml).toContain('满格免卖散件：已持 1 件部件');
    expect(oneCompDetailHtml).toContain('满格免单买 · 点下方直合');
    expect(oneCompDetailHtml).toContain('>下方原位直合</button>');
    expect(oneCompDetailHtml).toContain('无需 70% 折价出售');
    expect(oneCompDetailHtml).toContain('一键合成 · 追风反曲弓（实付 850g · 原位6→6）');
    expect(oneCompDetailHtml).toContain('data-testid="shop-buy-cta" aria-disabled="false"');

    // 2. 6/6 holding both components (iron_blade + swift_bowstring) -> gale_recurve frees 1 slot (6→5)
    const fullTwoCompVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: [
        'iron_blade',
        'swift_bowstring',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'gale_recurve',
    });
    expect(fullTwoCompVm.selectedDetail.resultingSlotCount).toBe(5);
    expect(fullTwoCompVm.recipeTree?.resultingSlotCount).toBe(5);

    const twoCompDetailHtml = renderShopDetailHtml(fullTwoCompVm);
    expect(twoCompDetailHtml).toContain('data-testid="shop-detail-inplace-badge">合1腾1格 6→5</span>');
    expect(twoCompDetailHtml).toContain('合1腾1格(6→5)');
    expect(twoCompDetailHtml).toContain('满格免卖散件：已持 2 件部件');
    expect(twoCompDetailHtml).toContain('一键合成 · 追风反曲弓（实付 550g · 腾1格6→5）');

    // 3. 6/6 holding 1 component but short on gold -> still tells player NOT to panic-sell!
    const fullShortGoldVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'gale_recurve',
    });
    expect(fullShortGoldVm.selectedDetail.canBuy).toBe(false);
    expect(fullShortGoldVm.selectedDetail.cannotBuyReason).toBe('insufficient_gold');
    const shortGoldDetailHtml = renderShopDetailHtml(fullShortGoldVm);
    expect(shortGoldDetailHtml).toContain('data-testid="shop-detail-inplace-badge">原位合成 6→6</span>');
    expect(shortGoldDetailHtml).toContain('追风反曲弓 · 差 350g（够钱可原位6→6）');
    expect(shortGoldDetailHtml).toContain('data-testid="recipe-inplace-hint"');
    expect(shortGoldDetailHtml).toContain('还差 350g，攒够即可原位合成(6→6)');
    expect(shortGoldDetailHtml).not.toContain('直接点下方按钮即可');
    expect(shortGoldDetailHtml).toContain('满格免单买 · 攒够直合');
    expect(shortGoldDetailHtml).toContain('>差350g原位合</button>');

    // 4. 6/6 holding 0 components of gale_recurve -> NO misleading in-place craft badge/hint
    const fullZeroCompVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: [
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'gale_recurve',
    });
    expect(fullZeroCompVm.selectedDetail.resultingSlotCount).toBe(7);
    const zeroCompDetailHtml = renderShopDetailHtml(fullZeroCompVm);
    expect(zeroCompDetailHtml).not.toContain('shop-detail-inplace-badge');
    expect(zeroCompDetailHtml).not.toContain('recipe-inplace-hint');
    expect(zeroCompDetailHtml).not.toContain('下方原位直合');

    // 5. Basic-item builds-into cards at 6/6 show 原位6→6 (1 comp) & 腾1格6→5 (2 comps)
    const basicFullBagVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: [
        'iron_blade',
        'swift_bowstring',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'iron_blade',
    });
    const galeUp = basicFullBagVm.buildsInto.find((u) => u.itemId === 'gale_recurve')!;
    const breakerUp = basicFullBagVm.buildsInto.find((u) => u.itemId === 'breaker_greatsword')!;
    expect(galeUp.resultingSlotCount).toBe(5);
    expect(breakerUp.resultingSlotCount).toBe(6);
    const basicFullHtml = renderShopDetailHtml(basicFullBagVm);
    expect(basicFullHtml).toContain('data-testid="upgrade-inplace-gale_recurve">腾1格6→5</span>');
    expect(basicFullHtml).toContain('data-testid="upgrade-inplace-breaker_greatsword">原位6→6</span>');
    expect(basicFullHtml).toContain('合1腾1格(6→5)，无需卖散件');
    expect(basicFullHtml).toContain('原位合成(6→6)，无需卖散件');

    // 6. Inventory bar guidance: 6/6 with basic items (open & locked) vs 6/6 all finished items
    const invBasicOpenHtml = renderShopInventoryBarHtml(fullOneCompVm);
    expect(invBasicOpenHtml).toContain('bl-shop-inventory-hint--inplace');
    expect(invBasicOpenHtml).toContain('满格免急卖（出售仅返 70%）');
    expect(invBasicOpenHtml).toContain('6→6 / 6→5');

    const invBasicLockedHtml = renderShopInventoryBarHtml(
      buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 1200,
        inventory: fullOneCompVm.inventory,
        selectedItemId: 'gale_recurve',
        shopAccessible: false,
      }),
    );
    expect(invBasicLockedHtml).toContain('备战期可用散件直接原位合成，无需 70% 折价出售');

    const invAllFinishedHtml = renderShopInventoryBarHtml(
      buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 1200,
        inventory: [
          'strider_greaves',
          'gale_recurve',
          'breaker_greatsword',
          'crimson_cleaver',
          'warden_mantle',
          'bastion_aegis',
        ],
        selectedItemId: 'gale_recurve',
      }),
    );
    expect(invAllFinishedHtml).not.toContain('bl-shop-inventory-hint--inplace');
    expect(invAllFinishedHtml).toContain('背包已满（6/6 全成品）');

    // 7. Catalog cards: clear unbuyable titles, 满格 lock tag, 5/6→5 NOT mislabeled as 6→5, and .map() index safety
    const galeCard6to5 = fullTwoCompVm.filteredItems.find((e) => e.itemId === 'gale_recurve')!;
    const galeCardHtml = renderCatalogCardHtml(galeCard6to5, { usedSlots: 6, maxSlots: 6 });
    expect(galeCardHtml).toContain('双击合1腾1格(6→5) 追风反曲弓（实付 550g，无需卖散件）');
    expect(galeCardHtml).not.toContain('shop-card-reason-gale_recurve');

    const fullZeroGaleCard = fullZeroCompVm.filteredItems.find((e) => e.itemId === 'gale_recurve')!;
    const fullZeroGaleHtml = renderCatalogCardHtml(fullZeroGaleCard, { usedSlots: 6, maxSlots: 6 });
    expect(fullZeroGaleHtml).toContain('背包已满（6/6）且未持有合成部件，需先腾出 1 格才可购买');
    expect(fullZeroGaleHtml).toContain('data-testid="shop-card-reason-gale_recurve">满格</span>');

    const fullZeroBasicCard = fullZeroCompVm.filteredItems.find((e) => e.itemId === 'iron_blade')!;
    const fullZeroBasicHtml = renderCatalogCardHtml(fullZeroBasicCard, { usedSlots: 6, maxSlots: 6 });
    expect(fullZeroBasicHtml).toContain('无法单买散件；点击查看 2 合 1 去向（已有部件可原位合成）');
    expect(fullZeroBasicHtml).toContain('data-testid="shop-card-reason-iron_blade">满格</span>');

    const fiveOfSixVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: ['iron_blade', 'oak_buckler', 'oak_buckler', 'oak_buckler', 'oak_buckler'],
      selectedItemId: 'gale_recurve',
    });
    const fiveGale = fiveOfSixVm.filteredItems.find((e) => e.itemId === 'gale_recurve')!;
    expect(fiveGale.resultingSlotCount).toBe(5);
    const fiveGaleHtml = renderCatalogCardHtml(fiveGale, { usedSlots: 5, maxSlots: 6 });
    expect(fiveGaleHtml).not.toContain('原位');
    expect(fiveGaleHtml).not.toContain('腾1格');

    // Guard against Array.prototype.map(renderCatalogCardHtml) passing numeric index as 2nd argument
    const mappedHtml = [galeCard6to5].map(
      renderCatalogCardHtml as unknown as (e: typeof galeCard6to5, idx: number) => string,
    )[0]!;
    expect(mappedHtml).not.toContain('原位');
    expect(mappedHtml).not.toContain('腾1格');
  });

  it('Slice K2: aligns 6/6 short-gold & combat-locked in-place copy, renders compact catalog in-place badges, and preserves mounted 6/6 zero-redraw contract', () => {
    const fullBagOneComp = [
      'iron_blade',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
    ] as const;
    const fullBagTwoComps = [
      'iron_blade',
      'swift_bowstring',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
    ] as const;

    // 1. Combat-locked 6/6 holding 1 comp: hint & missing node never tell player to click disabled CTA
    const lockedFullVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: [...fullBagOneComp],
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    const lockedDetailHtml = renderShopDetailHtml(lockedFullVm);
    expect(lockedDetailHtml).toContain('波次结束后备战期即可原位合成(6→6)');
    expect(lockedDetailHtml).not.toContain('直接点下方按钮即可');
    expect(lockedDetailHtml).toContain('满格免单买 · 备战直合');
    expect(lockedDetailHtml).toContain('>备战原位直合</button>');

    // 2. Compact catalog in-place tags: 原位 (6->6) vs 腾1格 (6->5); absent on 5/6, 0-comp, duplicate finished
    const vm6to6 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: [...fullBagOneComp],
      selectedItemId: 'gale_recurve',
    });
    const vm6to5 = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: [...fullBagTwoComps],
      selectedItemId: 'gale_recurve',
    });
    const card6to6Html = renderCatalogCardHtml(
      vm6to6.filteredItems.find((e) => e.itemId === 'gale_recurve')!,
      { usedSlots: 6, maxSlots: 6 },
    );
    const card6to5Html = renderCatalogCardHtml(
      vm6to5.filteredItems.find((e) => e.itemId === 'gale_recurve')!,
      { usedSlots: 6, maxSlots: 6 },
    );
    expect(card6to6Html).toContain('data-testid="shop-card-inplace-gale_recurve">原位</span>');
    expect(card6to5Html).toContain('data-testid="shop-card-inplace-gale_recurve">腾1格</span>');

    const dupFinishedFullVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1500,
      inventory: ['gale_recurve', 'iron_blade', 'oak_buckler', 'oak_buckler', 'oak_buckler', 'oak_buckler'],
      selectedItemId: 'gale_recurve',
    });
    const dupCardHtml = renderCatalogCardHtml(
      dupFinishedFullVm.filteredItems.find((e) => e.itemId === 'gale_recurve')!,
      { usedSlots: 6, maxSlots: 6 },
    );
    expect(dupCardHtml).not.toContain('shop-card-inplace-gale_recurve');

    // 3. Mounted mountShopPanel 6/6 transitions: 5/6 -> 6/6 catalog badges, ready -> short -> locked detail refresh, zero inventory redraw on selection switch
    const g = globalThis as unknown as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    class FullBagStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: FullBagStubEl[] = [];
      private readonly roleEls = new Map<string, FullBagStubEl>();
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      appendChild(child: FullBagStubEl) {
        this.children.push(child);
        return child;
      }
      remove() {}
      addEventListener() {}
      removeEventListener() {}
      setAttribute() {}
      getAttribute() {
        return null;
      }
      classList = { toggle() {}, add() {}, remove() {} };
      querySelector(sel: string): FullBagStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new FullBagStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
    }
    const container = new FullBagStubEl('div');
    g.document = {
      activeElement: null,
      createElement(tag: string) {
        return new FullBagStubEl(tag);
      },
    };
    g.Element = FullBagStubEl;
    g.HTMLElement = FullBagStubEl;
    try {
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
      });
      const root = container.children[0]!;
      const catalogEl = root.querySelector('[data-role="catalog"]')!;
      const detailEl = root.querySelector('[data-role="detail"]')!;
      const inventoryEl = root.querySelector('[data-role="inventory"]')!;

      // 5/6 -> no in-place catalog badge yet
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 1500,
          inventory: ['iron_blade', 'oak_buckler', 'oak_buckler', 'oak_buckler', 'oak_buckler'],
          selectedItemId: 'gale_recurve',
          filter: 'all',
        }),
      );
      expect(catalogEl.innerHTML).not.toContain('shop-card-inplace-gale_recurve');

      // 6/6 ready -> catalog gets 原位 on gale_recurve & 满格 on iron_blade; detail shows ready hint
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 1500,
          inventory: [...fullBagOneComp],
          selectedItemId: 'gale_recurve',
          filter: 'all',
        }),
      );
      expect(catalogEl.innerHTML).toContain('data-testid="shop-card-inplace-gale_recurve">原位</span>');
      expect(catalogEl.innerHTML).toContain('data-testid="shop-card-reason-iron_blade">满格</span>');
      expect(detailEl.innerHTML).toContain('直接点下方按钮即可原位合成(6→6)');
      const invHtmlBeforeSelect = inventoryEl.innerHTML;
      expect(invHtmlBeforeSelect).toContain('满格免急卖（出售仅返 70%）');

      // Switching selectedItemId at 6/6 refreshes detailEl without rewriting inventoryEl
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 500,
          inventory: [...fullBagOneComp],
          selectedItemId: 'gale_recurve',
          filter: 'all',
        }),
      );
      expect(detailEl.innerHTML).toContain('还差 350g，攒够即可原位合成(6→6)');
      expect(inventoryEl.innerHTML).toBe(invHtmlBeforeSelect);

      // Combat lock updates both detailEl & inventoryEl immediately
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 1500,
          inventory: [...fullBagOneComp],
          selectedItemId: 'gale_recurve',
          filter: 'all',
          shopAccessible: false,
        }),
      );
      expect(detailEl.innerHTML).toContain('波次结束后备战期即可原位合成(6→6)');
      expect(inventoryEl.innerHTML).toContain('备战期可用散件直接原位合成');
      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('Audit P1-6: surfaces full-bag block and gold shortfall honestly during combat lock (shopAccessible=false) at 6/6 slots', () => {
    // Scene A: 6/6 bag with NO component for next recommended item (#1 strider_greaves), enough gold, combat locked
    const sceneAVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: [
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      filter: 'all',
      shopAccessible: false,
    });
    const buildBarHtmlA = renderShopBuildPathsHtml(sceneAVm);
    expect(buildBarHtmlA).toContain('下件 #1 满格');
    expect(buildBarHtmlA).not.toContain('下件 #1 待备战');
    expect(buildBarHtmlA).not.toContain('波次结束后即可立即购入');

    // Control A2: 6/6 bag WITH 1 component (wind_boots) for #1 strider_greaves (6->6 in-place!), enough gold, combat locked -> genuinely waits for prep
    const sceneAInPlaceVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: [
        'wind_boots',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      filter: 'all',
      shopAccessible: false,
    });
    const buildBarHtmlAInPlace = renderShopBuildPathsHtml(sceneAInPlaceVm);
    expect(buildBarHtmlAInPlace).toContain('下件 #1 待备战');
    expect(buildBarHtmlAInPlace).toContain('波次结束后即可立即购入');

    // Scene B: 6/6 bag WITH 1 component (iron_blade) for gale_recurve (netCost=850, 6->6), SHORT gold (500g -> shortfall 350g), combat locked
    const sceneBVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'gale_recurve',
      filter: 'all',
      shopAccessible: false,
    });
    const detailHtmlB = renderShopDetailHtml(sceneBVm);
    expect(detailHtmlB).toContain('满格免单买 · 攒够备战合');
    expect(detailHtmlB).toContain('差350g·备战合');
    expect(detailHtmlB).toContain('还差 350g，攒够后波次结束备战期即可原位合成(6→6)');
    expect(detailHtmlB).not.toContain('已持 1 件部件，波次结束后备战期即可原位合成(6→6)');
    expect(detailHtmlB).toContain('追风反曲弓 · 备战可买（还差 350g');

    // Scene C: 6/6 bag with ZERO components for selected item (night_stiletto 1200g), combat locked -> NEVER promise 备战可买!
    const sceneCShortVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 650,
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'night_stiletto',
      filter: 'all',
      shopAccessible: false,
    });
    const detailHtmlCShort = renderShopDetailHtml(sceneCShortVm);
    expect(detailHtmlCShort).toContain('暗夜穿云刺 · 备战需腾格（满格且差 550g）');
    expect(detailHtmlCShort).not.toContain('备战可买');
    const nightStilettoCardHtml = renderCatalogCardHtml(
      sceneCShortVm.filteredItems.find((e) => e.itemId === 'night_stiletto')!,
      { usedSlots: 6, maxSlots: 6 },
    );
    expect(nightStilettoCardHtml).toContain('data-testid="shop-card-reason-night_stiletto">满格</span>');

    const sceneCEvenVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: [
        'iron_blade',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'night_stiletto',
      filter: 'all',
      shopAccessible: false,
    });
    expect(renderShopDetailHtml(sceneCEvenVm)).toContain('暗夜穿云刺 · 备战需先腾格（背包已满）');
  });

  it('Block L2: computes sequential non-double-counted remaining full-route net gold and surfaces multi-item basic component demand & fulfilled badges', () => {
    // Windplume Route A (windplume_siege):
    // #1 strider_greaves (1000: wind_boots 260 + swift_bowstring 300)
    // #2 gale_recurve (1150: iron_blade 300 + swift_bowstring 300)
    // #3 breaker_greatsword (1200: iron_blade 300 + iron_blade 300)
    // #4 night_stiletto (1200: swift_bowstring 300 + ember_fang 300)
    // Full 4-item cost = 4550g
    const emptyVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: [],
      filter: 'basic',
      selectedItemId: 'iron_blade',
    });
    const activeEmpty = emptyVm.activeBuildPath!;
    expect(activeEmpty.remainingItemCount).toBe(4);
    expect(activeEmpty.remainingTotalNetCost).toBe(4550);
    const barHtmlEmpty = renderShopBuildPathsHtml(emptyVm);
    expect(barHtmlEmpty).toContain('剩余 4 件需净金 4550g');
    expect(barHtmlEmpty).toContain('整套剩余 4 件共需净金 4550g');

    // iron_blade is NOT in #1 strider_greaves, but IS needed by #2 gale_recurve (x1) & #3 breaker_greatsword (x2) = 3 total!
    const ironBladeEmpty = emptyVm.filteredItems.find((e) => e.itemId === 'iron_blade')!;
    expect(ironBladeEmpty.routeComponentDemand?.totalRequiredCount).toBe(3);
    expect(ironBladeEmpty.routeComponentDemand?.stillNeededCount).toBe(3);
    const ironBladeCardHtml = renderCatalogCardHtml(ironBladeEmpty);
    expect(ironBladeCardHtml).toContain('data-testid="shop-route-comp-iron_blade"');
    expect(ironBladeCardHtml).toContain('>路线#2/3</span>');
    const ironBladeDetailHtml = renderShopDetailHtml(emptyVm);
    expect(ironBladeDetailHtml).toContain('data-testid="basic-route-demand"');
    expect(ironBladeDetailHtml).toContain('★ 当前路线尚需 3 件：#2 追风反曲弓、#3 破城重剑×2');

    // Sequential deduction with NO double-counting: own #1 strider_greaves + 2x iron_blade -> remaining 3 items (3550g) - 600g = 2950g!
    // iron_blade still needs 1 more copy for #3 breaker_greatsword (only #3, NOT #2!)
    const partialVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: ['strider_greaves', 'iron_blade', 'iron_blade'],
      filter: 'basic',
      selectedItemId: 'iron_blade',
    });
    expect(partialVm.activeBuildPath!.remainingItemCount).toBe(3);
    expect(partialVm.activeBuildPath!.remainingTotalNetCost).toBe(2950);
    const ironBladePartial = partialVm.filteredItems.find((e) => e.itemId === 'iron_blade')!;
    expect(ironBladePartial.routeComponentDemand?.totalRequiredCount).toBe(3);
    expect(ironBladePartial.routeComponentDemand?.stillNeededCount).toBe(1);
    expect(renderShopDetailHtml(partialVm)).toContain('★ 当前路线尚需 1 件：#3 破城重剑');

    // Own 3x iron_blade -> ALL 3 copies for #2 + #3 are now covered! Shows 已备齐 badge & anti-overbuy strip!
    const fulfilledVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: ['strider_greaves', 'iron_blade', 'iron_blade', 'iron_blade'],
      filter: 'basic',
      selectedItemId: 'iron_blade',
    });
    expect(fulfilledVm.activeBuildPath!.remainingTotalNetCost).toBe(2650);
    const ironBladeFulfilled = fulfilledVm.filteredItems.find((e) => e.itemId === 'iron_blade')!;
    expect(ironBladeFulfilled.routeComponentDemand?.stillNeededCount).toBe(0);
    expect(renderCatalogCardHtml(ironBladeFulfilled)).toContain('data-testid="shop-route-done-iron_blade"');
    expect(renderCatalogCardHtml(ironBladeFulfilled)).toContain('>已备齐</span>');
    expect(renderShopDetailHtml(fulfilledVm)).toContain('✓ 当前路线所需「精铁短刃」（共 3 件）已备齐，无需多买');

    // Own all 4 route items -> remainingItemCount === 0, remainingTotalNetCost === 0, shows 已满装成型
    const completeVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: ['strider_greaves', 'gale_recurve', 'breaker_greatsword', 'night_stiletto'],
      filter: 'basic',
      selectedItemId: 'iron_blade',
    });
    expect(completeVm.activeBuildPath!.remainingItemCount).toBe(0);
    expect(completeVm.activeBuildPath!.remainingTotalNetCost).toBe(0);
    expect(renderShopBuildPathsHtml(completeVm)).toContain('已满装成型');
    expect(renderShopDetailHtml(completeVm)).not.toContain('data-testid="basic-route-demand"');
  });

  it('Audit R5 BUG-4: keeps top build chip, catalog cardTitle, and basic upgrade cards honest on 6/6 full-bag + shortfall and combat-locked shop', () => {
    const fullBag = [
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
    ];

    // 1) 6/6 full-bag + 50g short for #1 strider_greaves (1000g, 0 components) — both prep & combat-locked!
    for (const shopAccessible of [true, false]) {
      const vm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 950,
        inventory: fullBag,
        filter: 'all',
        selectedItemId: 'iron_blade',
        shopAccessible,
      });
      const pathsHtml = renderShopBuildPathsHtml(vm);
      expect(pathsHtml).toContain('bl-shop-build-afford--blocked');
      expect(pathsHtml).toContain('>下件 #1 满格·差 50g</button>');
      expect(pathsHtml).toContain('当前背包已满且无散件可折抵、同时还差 50g');
      expect(pathsHtml).toContain('整套剩余 4 件共需净金 4550g');

      if (!shopAccessible) {
        // Catalog card title must match the visible red 满格 tag + shortfall instead of hiding behind generic 战斗中营市暂锁
        const striderEntry = vm.filteredItems.find((e) => e.itemId === 'strider_greaves')!;
        const cardHtml = renderCatalogCardHtml(striderEntry, {
          usedSlots: vm.usedSlots,
          maxSlots: vm.maxSlots,
        });
        expect(cardHtml).toContain('背包已满（6/6）');
        expect(cardHtml).toContain('还差 50g');

        // Basic upgrade card under combat-lock + 6/6 full-bag must show 需腾格 warn badge (NOT bare 营市未开)
        const detailHtml = renderShopDetailHtml(vm);
        expect(detailHtml).toContain('bl-shop-upgrade-status--warn');
        expect(detailHtml).toContain('data-testid="upgrade-status-gale_recurve">需腾格</span>');
        expect(detailHtml).toContain('另差 200g');
      }
    }

    // 2) Combat-locked non-full bag with gold shortfall -> basic upgrade shows 备战差 Xg & catalog cardTitle notes shortfall
    const shortLockedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: ['iron_blade'],
      filter: 'all',
      selectedItemId: 'iron_blade',
      shopAccessible: false,
    });
    const shortDetailHtml = renderShopDetailHtml(shortLockedVm);
    // gale_recurve = 1150g - 300g (iron_blade) = 850g net -> short 350g
    expect(shortDetailHtml).toContain('data-testid="upgrade-status-gale_recurve">备战差 350g</span>');
    const shortStriderEntry = shortLockedVm.filteredItems.find((e) => e.itemId === 'strider_greaves')!;
    const shortCardHtml = renderCatalogCardHtml(shortStriderEntry, {
      usedSlots: shortLockedVm.usedSlots,
      maxSlots: shortLockedVm.maxSlots,
    });
    expect(shortCardHtml).toContain('还差 500g');
  });

  it('Audit R7-7: surfaces full-bag + goldShortfall on combat-locked recipe quickbuy (0 owned parts) and prep-phase inventory_full CTA/upgrade/catalog hints', () => {
    const fullBag = [
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
      'oak_buckler',
    ];

    // 1) Combat-locked (shopAccessible: false) + 6/6 full-bag + 50g gold viewing 0-component finished item gale_recurve (iron_blade 300g, swift_bowstring 300g -> short 250g each)
    const lockedFullVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 50,
      inventory: fullBag,
      filter: 'all',
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    const lockedDetailHtml = renderShopDetailHtml(lockedFullVm);
    expect(lockedDetailHtml).toContain('data-testid="recipe-comp-quickbuy-0"');
    expect(lockedDetailHtml).toContain('>满格·差 250g</button>');
    expect(lockedDetailHtml).toContain('背包已满（6/6）且还差 250g');

    // Combat-locked + 6/6 full-bag + enough gold (500g >= 300g) -> still flags full-bag, not bare 营市未开
    const lockedFullRichVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: fullBag,
      filter: 'all',
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    expect(renderShopDetailHtml(lockedFullRichVm)).toContain('>满格·需腾格</button>');

    // 2) Prep phase (shopAccessible: true) + 6/6 full-bag + 50g gold -> CTA, recipe quickbuy, catalog cardTitle, and basic upgrade badge all disclose goldShortfall
    const prepFullFinishedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 50,
      inventory: fullBag,
      filter: 'all',
      selectedItemId: 'gale_recurve', // 1150g -> short 1100g
      shopAccessible: true,
    });
    const prepDetailHtml = renderShopDetailHtml(prepFullFinishedVm);
    expect(prepDetailHtml).toContain('追风反曲弓 · 背包已满（6/6 · 另差 1100g）');
    expect(prepDetailHtml).toContain('>满格·差 250g</button>');

    const galeEntry = prepFullFinishedVm.filteredItems.find((e) => e.itemId === 'gale_recurve')!;
    const galeCardHtml = renderCatalogCardHtml(galeEntry, {
      usedSlots: prepFullFinishedVm.usedSlots,
      maxSlots: prepFullFinishedVm.maxSlots,
    });
    expect(galeCardHtml).toContain('背包已满（6/6）');
    expect(galeCardHtml).toContain('还差 1100g');

    const prepFullBasicVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 50,
      inventory: fullBag,
      filter: 'all',
      selectedItemId: 'iron_blade',
      shopAccessible: true,
    });
    const basicDetailHtml = renderShopDetailHtml(prepFullBasicVm);
    expect(basicDetailHtml).toContain('data-testid="upgrade-status-gale_recurve">满格·差 1100g</span>');
    expect(basicDetailHtml).toContain('另差 1100g');
  });

  it('Slice P1-1: renders 4-step interactive build-path rail statuses, arrow glow, and syncs is-selected in-place with zero build-bar redraw', () => {
    // 1. Windplume Path A: #1 strider_greaves (owned), #2 gale_recurve (next_ready, 1/2 comp, 850g <= 900g), #3 breaker_greatsword (upcoming), #4 night_stiletto (upcoming)
    const readyVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 900,
      inventory: ['strider_greaves', 'iron_blade'],
      filter: 'recommended',
      selectedItemId: 'gale_recurve',
    });
    const steps = readyVm.activeBuildPath!.steps;
    expect(steps).toHaveLength(4);
    expect(steps[0]).toMatchObject({
      order: 1,
      itemId: 'strider_greaves',
      status: 'owned',
      isSelected: false,
    });
    expect(steps[1]).toMatchObject({
      order: 2,
      itemId: 'gale_recurve',
      status: 'next_ready',
      ownedComponentCount: 1,
      totalComponentCount: 2,
      netCost: 850,
      goldShortfall: 0,
      canBuy: true,
      isSelected: true,
    });
    expect(steps[2]).toMatchObject({
      order: 3,
      itemId: 'breaker_greatsword',
      status: 'upcoming',
      ownedComponentCount: 1,
      totalComponentCount: 2,
      netCost: 900,
      isSelected: false,
    });
    expect(steps[3]).toMatchObject({
      order: 4,
      itemId: 'night_stiletto',
      status: 'upcoming',
      ownedComponentCount: 0,
      totalComponentCount: 2,
      netCost: 1200,
      isSelected: false,
    });

    const readyBarHtml = renderShopBuildPathsHtml(readyVm);
    expect(readyBarHtml).toContain('data-testid="shop-build-rail"');
    expect(readyBarHtml).toContain('data-testid="shop-build-step-1"');
    expect(readyBarHtml).toContain('data-testid="shop-build-step-2"');
    expect(readyBarHtml).toContain('data-testid="shop-build-step-3"');
    expect(readyBarHtml).toContain('data-testid="shop-build-step-4"');
    expect(readyBarHtml).toContain('✓已成');
    expect(readyBarHtml).toContain('>可合</span>');
    expect(readyBarHtml).toContain('bl-shop-rail-step--next-ready is-selected');
    // Arrow after owned step #1 glows emerald; arrows after unowned #2/#3 stay unlit
    expect(readyBarHtml.match(/bl-shop-rail-arrow--lit/g)).toHaveLength(1);
    expect(readyBarHtml.match(/class="bl-shop-rail-arrow"/g)).toHaveLength(2);

    // 2. next_short vs next_blocked (combat-locked & 6/6 full bag)
    const shortVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: ['strider_greaves', 'iron_blade'],
      selectedItemId: 'gale_recurve',
    });
    expect(shortVm.activeBuildPath!.steps[1]).toMatchObject({
      status: 'next_short',
      netCost: 850,
      goldShortfall: 350,
      canBuy: false,
    });
    expect(renderShopBuildPathsHtml(shortVm)).toContain('bl-shop-rail-step--next-short');

    const combatLockedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 1200,
      inventory: ['strider_greaves', 'iron_blade'],
      selectedItemId: 'gale_recurve',
      shopAccessible: false,
    });
    expect(combatLockedVm.activeBuildPath!.steps[1]).toMatchObject({
      status: 'next_blocked',
      canBuy: false,
    });

    const fullBagBlockedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 2000,
      inventory: [
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
        'oak_buckler',
      ],
      selectedItemId: 'strider_greaves',
    });
    expect(fullBagBlockedVm.activeBuildPath!.steps[0]).toMatchObject({
      status: 'next_blocked',
      canBuy: false,
    });

    // 3. Mounted zero-redraw selection sync on buildPathsEl (is-selected & aria-pressed toggle in-place)
    class RailStubEl {
      tagName: string;
      className = '';
      private _innerHTML = '';
      innerHTMLSetCount = 0;
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      classes = new Set<string>();
      classList = {
        toggle: (cls: string, force?: boolean) => {
          const next = force ?? !this.classes.has(cls);
          if (next) this.classes.add(cls);
          else this.classes.delete(cls);
          return next;
        },
        contains: (cls: string) => this.classes.has(cls),
      };
      children: RailStubEl[] = [];
      listeners = new Map<string, ((ev: Event) => void)[]>();
      private readonly roleEls = new Map<string, RailStubEl>();
      private railSteps: RailStubEl[] = [];

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      get innerHTML(): string {
        return this._innerHTML;
      }
      set innerHTML(val: string) {
        this._innerHTML = val;
        this.innerHTMLSetCount += 1;
        this.railSteps = [];
        const stepRe =
          /<button[^>]*class="([^"]*bl-shop-rail-step[^"]*)"[^>]*data-item-id="([^"]+)"[^>]*data-rail-step="1"[^>]*aria-pressed="(true|false)"/g;
        let match: RegExpExecArray | null;
        while ((match = stepRe.exec(val)) !== null) {
          const btn = new RailStubEl('button');
          for (const c of match[1]!.split(/\s+/).filter(Boolean)) {
            btn.classes.add(c);
          }
          btn.dataset = { action: 'select-item', itemId: match[2]!, railStep: '1' };
          btn.attrs['aria-pressed'] = match[3]!;
          this.railSteps.push(btn);
        }
      }
      setAttribute(name: string, value: string): void {
        this.attrs[name] = value;
      }
      appendChild(child: RailStubEl): RailStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      contains(): boolean {
        return false;
      }
      addEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      }
      querySelector(sel: string): RailStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new RailStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      querySelectorAll(sel: string): RailStubEl[] {
        if (sel === '[data-rail-step="1"]') {
          return this.railSteps;
        }
        return [];
      }
      closest(sel: string): RailStubEl | null {
        if (sel === '[data-action]' && this.dataset.action) {
          return this;
        }
        return null;
      }
      dispatchClick(target: RailStubEl): void {
        for (const fn of this.listeners.get('click') ?? []) {
          fn({ target } as unknown as Event);
        }
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const container = new RailStubEl('div');
    g.document = {
      activeElement: null,
      createElement: (tag: string) => new RailStubEl(tag),
    };
    g.Element = RailStubEl;
    g.HTMLElement = RailStubEl;
    try {
      const selectedLog: ItemId[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
        onSelectItem: (id) => selectedLog.push(id),
      });
      const root = container.children[0]!;
      const buildPathsEl = root.querySelector('[data-role="build-paths"]')!;
      const detailEl = root.querySelector('[data-role="detail"]')!;

      handle.update(readyVm);
      const initialBuildRenders = buildPathsEl.innerHTMLSetCount;
      const stepBtns = buildPathsEl.querySelectorAll('[data-rail-step="1"]');
      expect(stepBtns).toHaveLength(4);
      const step2 = stepBtns[1]!;
      const step3 = stepBtns[2]!;
      expect(step2.classList.contains('is-selected')).toBe(true);
      expect(step2.attrs['aria-pressed']).toBe('true');
      expect(step3.classList.contains('is-selected')).toBe(false);

      // Clicking step #3 selects breaker_greatsword with ZERO buildPathsEl redraw
      root.dispatchClick(step3);
      expect(selectedLog).toEqual(['breaker_greatsword']);
      expect(buildPathsEl.innerHTMLSetCount).toBe(initialBuildRenders);
      expect(step2.classList.contains('is-selected')).toBe(false);
      expect(step2.attrs['aria-pressed']).toBe('false');
      expect(step3.classList.contains('is-selected')).toBe(true);
      expect(step3.attrs['aria-pressed']).toBe('true');
      expect(detailEl.innerHTML).toContain('破城重剑');

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('Slice P1-2: assigns non-double-counted bag-slot route-feed tags (#k✓ / 可合#k / →#k / 路线外), keeps 折抵 priority, and updates live on gold/path changes', () => {
    // Windplume Path A: #1 strider_greaves, #2 gale_recurve (iron_blade + swift_bowstring), #3 breaker_greatsword (2x iron_blade), #4 night_stiletto (swift_bowstring + ember_fang)
    // Bag has #1 completed + 4x iron_blade (1 feeds #2, 2 feed #3, 4th excess is off_route!) + 1x oak_buckler (off_route)
    const bagVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 900, // enough for #2 gale_recurve (net 850g, in-place 6->6!)
      inventory: [
        'strider_greaves',
        'iron_blade',
        'iron_blade',
        'iron_blade',
        'iron_blade',
        'oak_buckler',
      ],
      selectedItemId: 'night_stiletto', // consumes NONE of the 6 slots
    });

    expect(bagVm.inventorySlots[0]).toMatchObject({
      routeRole: 'completed',
      routeOrder: 1,
      routeTargetItemId: 'strider_greaves',
      routeTargetCanCraftNow: false,
    });
    expect(bagVm.inventorySlots[1]).toMatchObject({
      routeRole: 'feeds_next',
      routeOrder: 2,
      routeTargetItemId: 'gale_recurve',
      routeTargetCanCraftNow: true,
    });
    expect(bagVm.inventorySlots[2]).toMatchObject({
      routeRole: 'feeds_future',
      routeOrder: 3,
      routeTargetItemId: 'breaker_greatsword',
      routeTargetCanCraftNow: false,
    });
    expect(bagVm.inventorySlots[3]).toMatchObject({
      routeRole: 'feeds_future',
      routeOrder: 3,
      routeTargetItemId: 'breaker_greatsword',
      routeTargetCanCraftNow: false,
    });
    expect(bagVm.inventorySlots[4]).toMatchObject({
      routeRole: 'off_route',
      routeOrder: null,
      routeTargetItemId: null,
    });
    expect(bagVm.inventorySlots[5]).toMatchObject({
      routeRole: 'off_route',
      routeOrder: null,
      routeTargetItemId: null,
    });

    const invHtml = renderShopInventoryBarHtml(bagVm);
    expect(invHtml).toContain('data-testid="inv-route-tag-0" aria-hidden="false"');
    expect(invHtml).toContain('>#1✓</span>');
    expect(invHtml).toContain('data-testid="inv-route-tag-1" aria-hidden="false"');
    expect(invHtml).toContain('>可合#2</span>');
    expect(invHtml).toContain('data-testid="inv-route-tag-2" aria-hidden="false"');
    expect(invHtml).toContain('>→#3</span>');
    expect(invHtml).toContain('data-testid="inv-route-tag-4" aria-hidden="false"');
    expect(invHtml).toContain('>路线外</span>');
    expect(invHtml).toContain('data-testid="inv-route-tag-5" aria-hidden="false"');

    // When gold drops below 850g, slot 1 switches from 可合#2 to →#2
    const shortBagVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 500,
      inventory: ['strider_greaves', 'iron_blade', 'oak_buckler'],
      selectedItemId: 'night_stiletto',
    });
    expect(shortBagVm.inventorySlots[1]).toMatchObject({
      routeRole: 'feeds_next',
      routeOrder: 2,
      routeTargetCanCraftNow: false,
    });
    const shortInvHtml = renderShopInventoryBarHtml(shortBagVm);
    expect(shortInvHtml).toContain('data-testid="inv-route-tag-1" aria-hidden="false"');
    expect(shortInvHtml).toContain('>→#2</span>');
    expect(shortInvHtml).not.toContain('可合#2');

    // When selectedItemId consumes slot 1 (gale_recurve), 折抵 takes top priority (aria-hidden="false") and route tag is hidden (aria-hidden="true")
    const consumedVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 900,
      inventory: ['strider_greaves', 'iron_blade', 'oak_buckler'],
      selectedItemId: 'gale_recurve',
    });
    expect(consumedVm.inventorySlots[1]?.isConsumedBySelected).toBe(true);
    const consumedHtml = renderShopInventoryBarHtml(consumedVm);
    const slot1Idx = consumedHtml.indexOf('data-testid="inv-slot-1"');
    const slot1Start = consumedHtml.lastIndexOf('<div ', slot1Idx);
    const slot1Slice = consumedHtml.slice(
      slot1Start,
      consumedHtml.indexOf('data-testid="inv-slot-2"'),
    );
    expect(slot1Slice).toContain('bl-shop-inv-slot--consumed');
    expect(slot1Slice).toContain('class="bl-shop-inv-consumed-tag" aria-hidden="false">折抵</span>');
    expect(slot1Slice).toContain('data-testid="inv-route-tag-1" aria-hidden="true"');

    // No hero -> no active build path -> no inv-route-tag rendered
    const noHeroVm = buildShopPanelViewModel({
      heroId: null,
      gold: 900,
      inventory: ['iron_blade'],
      selectedItemId: 'astral_scepter',
    });
    expect(noHeroVm.inventorySlots[0]?.routeRole).toBeUndefined();
    expect(renderShopInventoryBarHtml(noHeroVm)).not.toContain('inv-route-tag-');

    // Mounted inventoryContentKey updates live when gold increases or build path switches
    class InvRouteStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: InvRouteStubEl[] = [];
      private readonly roleEls = new Map<string, InvRouteStubEl>();
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      appendChild(child: InvRouteStubEl): InvRouteStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      contains(): boolean {
        return false;
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      setAttribute(): void {}
      querySelector(sel: string): InvRouteStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new InvRouteStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
    }
    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const container = new InvRouteStubEl('div');
    g.document = {
      activeElement: null,
      createElement: (tag: string) => new InvRouteStubEl(tag),
    };
    g.Element = InvRouteStubEl;
    g.HTMLElement = InvRouteStubEl;
    try {
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: () => {},
        onSellItem: () => {},
      });
      const root = container.children[0]!;
      const inventoryEl = root.querySelector('[data-role="inventory"]')!;

      // 500g -> iron_blade shows →#2
      handle.update(shortBagVm);
      expect(inventoryEl.innerHTML).toContain('>→#2</span>');

      // Gold rises to 900g -> inventoryContentKey invalidates and updates to 可合#2!
      handle.update(
        buildShopPanelViewModel({
          heroId: 'windplume',
          gold: 900,
          inventory: ['strider_greaves', 'iron_blade', 'oak_buckler'],
          selectedItemId: 'night_stiletto',
        }),
      );
      expect(inventoryEl.innerHTML).toContain('>可合#2</span>');

      // Switching Tidebreaker Path A -> Path B updates oak_buckler from →#3 (ember_heart) to →#1 (beacon_horn)!
      handle.update(
        buildShopPanelViewModel({
          heroId: 'tidebreaker',
          gold: 500,
          inventory: ['oak_buckler'],
          selectedItemId: 'astral_scepter',
          buildPathId: 'tidebreaker_push',
        }),
      );
      expect(inventoryEl.innerHTML).toContain('>→#3</span>');

      handle.setBuildPath('tidebreaker_fortress');
      expect(inventoryEl.innerHTML).toContain('>→#1</span>');

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('Slice P1-3: renders anchored pyramid apex node, solid/dashed non-scaling SVG connectors, branch cost micro-tags, and non-dangling formula', () => {
    // 1. 0/2 owned & low gold (100g): apex shows 总价 1150g, both branches dashed slate + hollow ring + 缺 300g, no buried center circle
    const vm0 = buildShopPanelViewModel({
      gold: 100,
      inventory: [],
      selectedItemId: 'gale_recurve',
    });
    const html0 = renderShopDetailHtml(vm0);
    expect(html0).toContain('data-testid="recipe-tree-apex"');
    expect(html0).not.toContain('bl-shop-tree-apex--ready');
    expect(html0).toContain('总价 1150g');
    expect(html0).toContain('vector-effect="non-scaling-stroke"');
    expect(html0).toContain('stroke="#64748b"');
    expect(html0).toContain('stroke-dasharray="4 4"');
    expect(html0).not.toContain('cx="180" cy="34"');
    expect(html0).toContain('+ 合成差价 550g');
    expect(html0).toContain('data-testid="tree-branch-tag-0">缺 300g</span>');
    expect(html0).toContain('data-testid="tree-branch-tag-1">缺 300g</span>');
    expect(html0).toContain(
      '<span class="bl-shop-formula-result-group"><span class="bl-shop-formula-op">=</span>',
    );

    // 2. 1/2 owned (iron_blade) & 400g: left branch solid emerald + halo + diamond (✓ -300g); right branch dashed amber + hollow ring (+300g); apex shows 实付 850g + 省300g
    const vm1 = buildShopPanelViewModel({
      gold: 400,
      inventory: ['iron_blade'],
      selectedItemId: 'gale_recurve',
    });
    const html1 = renderShopDetailHtml(vm1);
    expect(html1).toContain('实付 850g');
    expect(html1).toContain('省300g');
    expect(html1).not.toContain('bl-shop-tree-apex--ready');
    expect(html1).toContain('stroke="#4ade80" stroke-width="6.5" stroke-opacity="0.22"');
    expect(html1).toContain('stroke="#4ade80" stroke-width="2.6"');
    expect(html1).toContain('stroke="#e0a458" stroke-width="2" stroke-dasharray="5 3.5"');
    expect(html1).toContain('data-testid="tree-branch-tag-0">✓ -300g</span>');
    expect(html1).toContain('data-testid="tree-branch-tag-1">+300g</span>');

    // 3. 2/2 owned & 600g: apex gains --ready & shows 部件齐·仅付 550g, both branch tags show ✓ -300g
    const vm2 = buildShopPanelViewModel({
      gold: 600,
      inventory: ['iron_blade', 'swift_bowstring'],
      selectedItemId: 'gale_recurve',
    });
    const html2 = renderShopDetailHtml(vm2);
    expect(html2).toContain('bl-shop-tree-apex bl-shop-tree-apex--ready');
    expect(html2).toContain('部件齐·仅付 550g');
    expect(html2).toContain('data-testid="tree-branch-tag-0">✓ -300g</span>');
    expect(html2).toContain('data-testid="tree-branch-tag-1">✓ -300g</span>');
  });

  it('Slice P1-4: surfaces basic-item primaryHook, 1-click quick-buy-upgrade-partner with safety guards, and dense class for >=4 upgrades', () => {
    // 1. Every finished item reachable from basic items has a concise primaryHook; check exact examples
    const seenHooks = new Map<ItemId, string>();
    for (const basic of BASIC_ITEMS) {
      const vm = buildShopPanelViewModel({
        heroId: 'windplume',
        gold: 500,
        inventory: [],
        selectedItemId: basic.id as ItemId,
      });
      for (const up of vm.buildsInto) {
        expect(up.primaryHook.length).toBeGreaterThan(2);
        seenHooks.set(up.itemId, up.primaryHook);
      }
    }
    expect(seenHooks.size).toBe(FINISHED_ITEMS.length);
    expect(seenHooks.get('gale_recurve')).toBe('攻速+38%·连矢');
    expect(seenHooks.get('bastion_aegis')).toBe('双抗+48/45·镇岳');

    // 2. Dense list class applied for oak_buckler (5 upgrades >= 4), omitted for iron_blade (3 upgrades < 4)
    const bucklerVm = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 400,
      inventory: ['oak_buckler'],
      selectedItemId: 'oak_buckler',
    });
    expect(bucklerVm.buildsInto).toHaveLength(5);
    const bucklerHtml = renderShopDetailHtml(bucklerVm);
    expect(bucklerHtml).toContain('bl-shop-upgrades-list bl-shop-upgrades-list--dense');
    expect(bucklerHtml).toContain('bl-shop-upgrade-chevron');

    // 3. Holding iron_blade + 400g: cannot craft gale_recurve (850g) yet, but CAN quick-buy partner swift_bowstring (300g)!
    const partnerReadyVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 400,
      inventory: ['iron_blade'],
      selectedItemId: 'iron_blade',
    });
    const galeUp = partnerReadyVm.buildsInto.find((u) => u.itemId === 'gale_recurve')!;
    expect(galeUp.selfOwned).toBe(true);
    expect(galeUp.partnerOwned).toBe(false);
    expect(galeUp.canQuickCraft).toBe(false);
    expect(galeUp.partnerCanQuickBuy).toBe(true);
    const partnerHtml = renderShopDetailHtml(partnerReadyVm);
    expect(partnerHtml).not.toContain('bl-shop-upgrades-list--dense');
    expect(partnerHtml).toContain('data-testid="upgrade-hook-gale_recurve">攻速+38%·连矢</span>');
    expect(partnerHtml).toContain(
      'data-action="quick-buy-upgrade-partner" data-item-id="swift_bowstring" data-upgrade-id="gale_recurve" data-testid="upgrade-buy-partner-gale_recurve"',
    );
    expect(partnerHtml).toContain('>补搭档 300g</button>');
    expect(partnerHtml).toContain('data-testid="upgrade-status-gale_recurve">差 450g</span>');
    // Strictly zero nested <button> tags
    for (const match of partnerHtml.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
      expect(match[1]).not.toContain('<button');
    }

    // 4. Guards: boot conflict blocks partnerCanQuickBuy (oak_buckler + strider_greaves -> beacon_horn partner wind_boots blocked)
    const bootConflictPartnerVm = buildShopPanelViewModel({
      heroId: 'ironwall',
      gold: 400,
      inventory: ['oak_buckler', 'strider_greaves'],
      selectedItemId: 'oak_buckler',
    });
    const hornUp = bootConflictPartnerVm.buildsInto.find((u) => u.itemId === 'beacon_horn')!;
    expect(hornUp.hasMobilityConflict).toBe(true);
    expect(hornUp.partnerCanQuickBuy).toBe(false);
    expect(renderShopDetailHtml(bootConflictPartnerVm)).not.toContain(
      'data-testid="upgrade-buy-partner-beacon_horn"',
    );

    // Combat lock blocks partnerCanQuickBuy
    const lockedPartnerVm = buildShopPanelViewModel({
      heroId: 'windplume',
      gold: 400,
      inventory: ['iron_blade'],
      selectedItemId: 'iron_blade',
      shopAccessible: false,
    });
    expect(
      lockedPartnerVm.buildsInto.find((u) => u.itemId === 'gale_recurve')?.partnerCanQuickBuy,
    ).toBe(false);
    expect(renderShopDetailHtml(lockedPartnerVm)).not.toContain(
      'data-testid="upgrade-buy-partner-gale_recurve"',
    );

    // 5. Mounted handleClick dispatches quick-buy-upgrade-partner and respects shopAccessible guard
    class PartnerStubEl {
      tagName: string;
      className = '';
      innerHTML = '';
      textContent = '';
      scrollTop = 0;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      children: PartnerStubEl[] = [];
      listeners = new Map<string, ((ev: Event) => void)[]>();
      private readonly roleEls = new Map<string, PartnerStubEl>();
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      appendChild(child: PartnerStubEl): PartnerStubEl {
        this.children.push(child);
        return child;
      }
      remove(): void {}
      contains(): boolean {
        return false;
      }
      addEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Event) => void): void {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      }
      setAttribute(): void {}
      querySelector(sel: string): PartnerStubEl | null {
        const m = /^\[data-role="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const role = m[1]!;
        let el = this.roleEls.get(role);
        if (!el) {
          el = new PartnerStubEl('div');
          this.roleEls.set(role, el);
        }
        return el;
      }
      closest(sel: string): PartnerStubEl | null {
        if (sel === '[data-action]' && this.dataset.action) {
          return this;
        }
        return null;
      }
      dispatchClick(target: PartnerStubEl): void {
        for (const fn of this.listeners.get('click') ?? []) {
          fn({ target } as unknown as Event);
        }
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevElement = g.Element;
    const prevHtmlElement = g.HTMLElement;
    const container = new PartnerStubEl('div');
    g.document = {
      activeElement: null,
      createElement: (tag: string) => new PartnerStubEl(tag),
    };
    g.Element = PartnerStubEl;
    g.HTMLElement = PartnerStubEl;
    try {
      const bought: ItemId[] = [];
      const handle = mountShopPanel(container as unknown as HTMLElement, {
        onBuyItem: (id) => bought.push(id),
        onSellItem: () => {},
      });
      const root = container.children[0]!;

      handle.update(partnerReadyVm);
      const buyPartnerBtn = new PartnerStubEl('button');
      buyPartnerBtn.dataset = {
        action: 'quick-buy-upgrade-partner',
        itemId: 'swift_bowstring',
        upgradeId: 'gale_recurve',
      };
      root.dispatchClick(buyPartnerBtn);
      expect(bought).toEqual(['swift_bowstring']);

      // Unrelated partner or combat-locked shop is strictly blocked
      bought.length = 0;
      const bogusPartnerBtn = new PartnerStubEl('button');
      bogusPartnerBtn.dataset = {
        action: 'quick-buy-upgrade-partner',
        itemId: 'star_shard',
        upgradeId: 'gale_recurve',
      };
      root.dispatchClick(bogusPartnerBtn);
      expect(bought).toEqual([]);

      handle.update(lockedPartnerVm);
      root.dispatchClick(buyPartnerBtn);
      expect(bought).toEqual([]);

      handle.destroy();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevElement === undefined) delete g.Element;
      else g.Element = prevElement;
      if (prevHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlElement;
    }
  });

  it('R8-UI-2: does not mislabel affordable recipe branch tags as 缺 Xg under combat lock, full bag, or ready in-place craft', () => {
    // 1) Combat lock with 1200g -> must show 待备战 300g, never 缺 300g
    const lockedHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        gold: 1200,
        inventory: [],
        selectedItemId: 'gale_recurve',
        shopAccessible: false,
      }),
    );
    expect(lockedHtml).not.toContain('data-testid="tree-branch-tag-0">缺 300g</span>');
    expect(lockedHtml).toContain('data-testid="tree-branch-tag-0">待备战 300g</span>');

    // 2) Full 6/6 bag with 1/2 component & 1200g (in-place craft ready) -> 直合 +300g & amber leg (#e0a458)
    const inPlaceHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        gold: 1200,
        inventory: [
          'iron_blade',
          'oak_buckler',
          'bronze_plate',
          'star_shard',
          'mana_bell',
          'wind_boots',
        ],
        selectedItemId: 'gale_recurve',
      }),
    );
    expect(inPlaceHtml).toContain('bl-shop-tree-apex bl-shop-tree-apex--ready');
    expect(inPlaceHtml).not.toContain('data-testid="tree-branch-tag-1">缺 300g</span>');
    expect(inPlaceHtml).toContain('bl-shop-branch-tag--buyable" data-testid="tree-branch-tag-1">直合 +300g</span>');
    expect(inPlaceHtml).toContain('stroke="#e0a458"');

    // 3) Full 6/6 bag with 0/2 components & 1200g -> 满格 300g, never 缺 300g
    const fullHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        gold: 1200,
        inventory: [
          'oak_buckler',
          'bronze_plate',
          'star_shard',
          'mana_bell',
          'wind_boots',
          'ember_fang',
        ],
        selectedItemId: 'gale_recurve',
      }),
    );
    expect(fullHtml).not.toContain('data-testid="tree-branch-tag-0">缺 300g</span>');
    expect(fullHtml).toContain('data-testid="tree-branch-tag-0">满格 300g</span>');

    // 4) Truly unaffordable (100g) still shows 缺 300g
    const poorHtml = renderShopDetailHtml(
      buildShopPanelViewModel({
        gold: 100,
        inventory: [],
        selectedItemId: 'gale_recurve',
      }),
    );
    expect(poorHtml).toContain('data-testid="tree-branch-tag-0">缺 300g</span>');
  });
});
