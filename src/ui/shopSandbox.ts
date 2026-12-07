import { HERO_LIST, getHeroBuildPaths, getHeroDefinition } from '../data/heroes';
import { getItemDefinition, type ItemId } from '../data/items';
import { MAX_INVENTORY_SLOTS, type HeroId } from '../data/types';
import type { BattlefieldDoctrineId, HeroModuleHooks, SimContext, UnitState } from '../sim/contracts';
import { DOCTRINE_PARAMS } from '../sim/core/doctrine';
import { SimWorld } from '../sim/core/world';
import { createHeroSystem, type HeroSystem } from '../sim/heroes/hooks';
import { getXpToNextLevel } from '../sim/heroes/leveling';
import { RUNTIME_ITEM_PASSIVE_IDS } from '../sim/items/passives';
import { getItemSellValue, quoteItemPurchase } from '../sim/items/shop';
import { computeHeroStats } from '../sim/items/stats';
import { renderHeroSilhouetteSvg } from './icons';
import {
  SHOP_FILTERS,
  buildShopPanelViewModel,
  escapeHtml,
  mountShopPanel,
  type ShopFilter,
  type ShopPanelHandle,
} from './shopPanel';

interface LedgerEntry {
  readonly kind: 'buy' | 'craft' | 'sell' | 'interest';
  readonly text: string;
}

const INITIAL_SANDBOX_GOLD = 950;
const MAX_LEDGER_ITEMS = 8;

const shopMountEl = document.getElementById('shop-mount') as HTMLElement;
const heroControlsEl = document.getElementById('hero-controls') as HTMLElement;
const levelControlsEl = document.getElementById('level-controls') as HTMLElement;
const btnAddGold = document.getElementById('btn-add-gold') as HTMLButtonElement;
const btnEquipRoute = document.getElementById('btn-equip-route') as HTMLButtonElement;
const btnSettleInterest = document.getElementById('btn-settle-interest') as HTMLButtonElement;
const btnTogglePhase = document.getElementById('btn-toggle-phase') as HTMLButtonElement;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
const heroEmblemEl = document.getElementById('hero-emblem') as HTMLElement;
const heroNameEl = document.getElementById('hero-name') as HTMLElement;
const heroSubEl = document.getElementById('hero-sub') as HTMLElement;
const heroLevelPillEl = document.getElementById('hero-level-pill') as HTMLElement;
const heroStatGridEl = document.getElementById('hero-stat-grid') as HTMLElement;
const heroPassivesStripEl = document.getElementById('hero-passives-strip') as HTMLElement;
const ledgerListEl = document.getElementById('ledger-list') as HTMLElement;
const txCountEl = document.getElementById('tx-count') as HTMLElement;

let selectedHeroId: HeroId = 'tidebreaker';
let selectedLevel = 6;
let selectedFilter: ShopFilter = 'recommended';
let selectedBuildPathId: string | null = null;
let selectedItemId: ItemId | null = 'strider_greaves';
let shopAccessible = true;
let doctrinePresetIndex = 0;
let lastComputedInterest = 0;
let ledger: LedgerEntry[] = [];

const SANDBOX_DOCTRINE_PRESETS: readonly {
  readonly label: string;
  readonly doctrines: readonly BattlefieldDoctrineId[];
}[] = [
  { label: '军策：无', doctrines: [] },
  { label: '军策：连弩哨塔', doctrines: ['rapid_turrets'] },
  { label: '军策：踏林奔袭', doctrines: ['woodland_ambush'] },
  { label: '军策：赏金通缉', doctrines: ['bounty_warrant'] },
  { label: '军策：军需返现', doctrines: ['quartermaster_rebate'] },
  { label: '双军策：连弩+踏林', doctrines: ['rapid_turrets', 'woodland_ambush'] },
];

const btnCycleDoctrine = document.createElement('button');
btnCycleDoctrine.type = 'button';
btnCycleDoctrine.className = 'ctrl-btn';
btnCycleDoctrine.id = 'btn-cycle-doctrine';
btnCycleDoctrine.dataset.testid = 'btn-cycle-doctrine';
btnReset.parentElement?.insertBefore(btnCycleDoctrine, btnReset);

let heroSystem: HeroSystem;
let simWorld: SimWorld;
let pendingGoldDelta = 0;
let pendingGoldReason = '';
let pendingTargetLevel: number | null = null;
let shopHandle: ShopPanelHandle;

function createSandboxHooks(baseSystem: HeroSystem): HeroModuleHooks {
  return {
    ...baseSystem.hooks,
    onHeroTick(ctx: SimContext, hero: UnitState): void {
      if (hero.isPlayer) {
        if (pendingTargetLevel !== null && (hero.level ?? 1) < pendingTargetLevel) {
          let safety = 0;
          while ((hero.level ?? 1) < pendingTargetLevel && safety < 20) {
            const need = getXpToNextLevel(hero.level ?? 1);
            if (need <= 0) break;
            baseSystem.grantXp(hero, need, ctx);
            safety += 1;
          }
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
          pendingTargetLevel = null;
        }
        if (pendingGoldDelta !== 0) {
          const delta = pendingGoldDelta;
          const reason = pendingGoldReason || 'sandbox_grant';
          pendingGoldDelta = 0;
          pendingGoldReason = '';
          ctx.addGold(delta, reason);
        }
      }
      baseSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

function initSession(heroId: HeroId, level: number): void {
  selectedHeroId = heroId;
  selectedLevel = level;
  shopAccessible = true;
  ledger = [];

  const heroDef = getHeroDefinition(heroId);
  selectedBuildPathId = heroDef.buildPaths?.[0]?.id ?? null;
  selectedItemId = (heroDef.recommendedItems[0] as ItemId | undefined) ?? 'gale_recurve';
  selectedFilter = 'recommended';

  heroSystem = createHeroSystem();
  simWorld = new SimWorld({
    seed: 20261128,
    mode: 'm0_single_lane',
    heroIds: [heroId],
    hooks: createSandboxHooks(heroSystem),
  });

  // Top up starting gold from SimWorld's 150g to 950g so user can test multi-step 2-to-1 crafting immediately
  const initialView = simWorld.getWorldView();
  pendingGoldDelta = Math.max(0, INITIAL_SANDBOX_GOLD - initialView.economy.gold);
  pendingGoldReason = 'sandbox_starting_budget';
  pendingTargetLevel = level > 1 ? level : null;
  simWorld.step();

  syncControlsUi();
  renderAll();
}

function getPlayerHeroFromView(): {
  hero: UnitState;
  gold: number;
  inventory: ItemId[];
} {
  const view = simWorld.getWorldView();
  const hero = view.units.find((u) => u.id === view.playerHeroId)!;
  return {
    hero,
    gold: Math.floor(view.economy.gold),
    inventory: [...((hero.items ?? []) as ItemId[])],
  };
}

function getActiveQuartermasterRebateGold(): number {
  const preset = SANDBOX_DOCTRINE_PRESETS[doctrinePresetIndex];
  return preset?.doctrines.includes('quartermaster_rebate')
    ? DOCTRINE_PARAMS.quartermasterRebateGold
    : 0;
}

function pushLedger(entry: LedgerEntry): void {
  ledger = [entry, ...ledger].slice(0, MAX_LEDGER_ITEMS);
}

function handleBuyItem(itemId: ItemId): void {
  if (!shopAccessible) {
    return;
  }
  const before = getPlayerHeroFromView();
  const quote = quoteItemPurchase(
    {
      gold: before.gold,
      totalEarned: before.gold,
      totalSpent: 0,
      lastInterest: 0,
      inventory: before.inventory,
    },
    itemId,
  );
  const itemDef = getItemDefinition(itemId);
  if (!quote.canBuy || !itemDef) {
    return;
  }

  simWorld.enqueueCommand({
    type: 'buy_item',
    heroId: before.hero.id,
    itemId,
  });
  simWorld.step();

  const after = getPlayerHeroFromView();
  if (
    after.gold !== before.gold ||
    after.inventory.length !== before.inventory.length ||
    after.inventory.join(',') !== before.inventory.join(',')
  ) {
    const rebateGold = itemDef.tier === 2 ? getActiveQuartermasterRebateGold() : 0;
    if (rebateGold > 0) {
      pendingGoldDelta += rebateGold;
      pendingGoldReason = 'quartermaster_rebate';
      simWorld.step();
    }
    const rebateSuffix = rebateGold > 0 ? `（军需返现 +${rebateGold}g）` : '';
    const saved = Math.max(0, itemDef.cost - quote.netCost);
    if (itemDef.tier === 2 && saved > 0) {
      const consumedNames = quote.consumedItemIds
        .map((id) => getItemDefinition(id)?.name ?? id)
        .join(' + ');
      pushLedger({
        kind: 'craft',
        text: `合成「${itemDef.name}」：净付 ${quote.netCost}g（自动折抵 ${consumedNames} 省 ${saved}g）${rebateSuffix}`,
      });
    } else {
      pushLedger({
        kind: itemDef.tier === 2 ? 'craft' : 'buy',
        text: `购入「${itemDef.name}」：花费 ${quote.netCost}g（背包 ${after.inventory.length}/6）${rebateSuffix}`,
      });
    }
  }
  renderAll();
}

function handleSellItem(slotIndex: number): void {
  if (!shopAccessible) {
    return;
  }
  const before = getPlayerHeroFromView();
  const soldId = before.inventory[slotIndex];
  const soldDef = soldId ? getItemDefinition(soldId) : undefined;
  if (!soldId || !soldDef) {
    return;
  }

  const refund = getItemSellValue(soldId);
  simWorld.enqueueCommand({
    type: 'sell_item',
    heroId: before.hero.id,
    slotIndex,
  });
  simWorld.step();

  const after = getPlayerHeroFromView();
  if (after.inventory.length !== before.inventory.length) {
    pushLedger({
      kind: 'sell',
      text: `出售「${soldDef.name}」（槽 ${slotIndex + 1}）：返还 +${refund}g（70%）`,
    });
  }
  renderAll();
}

function grantSandboxGold(amount: number, reason: string, ledgerText: string, kind: LedgerEntry['kind']): void {
  pendingGoldDelta += amount;
  pendingGoldReason = reason;
  simWorld.step();
  pushLedger({ kind, text: ledgerText });
  renderAll();
}

function handleEquipCurrentRoute(): void {
  shopAccessible = true;
  const heroDef = getHeroDefinition(selectedHeroId);
  const paths = getHeroBuildPaths(heroDef);
  const targetPath =
    paths.find((p) => p.id === selectedBuildPathId) ?? paths[0];
  if (!targetPath) {
    return;
  }
  const routeItemIds = targetPath.items.filter(
    (id): id is ItemId => getItemDefinition(id) !== undefined,
  );
  if (routeItemIds.length === 0) {
    return;
  }

  // Clear existing inventory via canonical SimWorld sell_item
  let snap = getPlayerHeroFromView();
  let safety = 0;
  while (snap.inventory.length > 0 && safety < 12) {
    simWorld.enqueueCommand({
      type: 'sell_item',
      heroId: snap.hero.id,
      slotIndex: 0,
    });
    simWorld.step();
    snap = getPlayerHeroFromView();
    safety += 1;
  }

  // Top up exact gold required for all route items
  let totalCost = 0;
  for (const id of routeItemIds) {
    totalCost += getItemDefinition(id)?.cost ?? 0;
  }
  const shortfall = Math.max(0, totalCost - snap.gold);
  if (shortfall > 0) {
    pendingGoldDelta += shortfall;
    pendingGoldReason = 'sandbox_equip_route';
    simWorld.step();
  }

  // Purchase every finished item sequentially via canonical SimWorld buy_item
  const rebatePerItem = getActiveQuartermasterRebateGold();
  const boughtNames: string[] = [];
  let totalRebateGold = 0;
  for (const id of routeItemIds) {
    const cur = getPlayerHeroFromView();
    const beforeCount = cur.inventory.filter((invId) => invId === id).length;
    simWorld.enqueueCommand({
      type: 'buy_item',
      heroId: cur.hero.id,
      itemId: id,
    });
    simWorld.step();
    const after = getPlayerHeroFromView();
    const afterCount = after.inventory.filter((invId) => invId === id).length;
    if (afterCount > beforeCount) {
      const boughtDef = getItemDefinition(id);
      boughtNames.push(boughtDef?.name ?? id);
      if (boughtDef?.tier === 2 && rebatePerItem > 0) {
        totalRebateGold += rebatePerItem;
      }
    }
  }
  if (totalRebateGold > 0) {
    pendingGoldDelta += totalRebateGold;
    pendingGoldReason = 'quartermaster_rebate';
    simWorld.step();
  }

  selectedBuildPathId = targetPath.id;
  selectedItemId = routeItemIds[0]!;
  if (boughtNames.length > 0) {
    const rebateSuffix = totalRebateGold > 0 ? `（军需返现 +${totalRebateGold}g）` : '';
    pushLedger({
      kind: 'craft',
      text: `一键满装「${targetPath.name}」（${boughtNames.length}件）：${boughtNames.join(' · ')}${rebateSuffix}`,
    });
  }
  renderAll();
}

function renderEquippedPassivesStrip(inventory: readonly ItemId[]): void {
  const passiveEntries = new Map<
    string,
    { name: string; desc: string; count: number; isRuntime: boolean }
  >();
  for (const id of inventory) {
    const def = getItemDefinition(id);
    if (!def || def.tier !== 2 || !def.passiveId || !def.passiveName) {
      continue;
    }
    const existing = passiveEntries.get(def.passiveId);
    if (existing) {
      existing.count += 1;
    } else {
      passiveEntries.set(def.passiveId, {
        name: def.passiveName,
        desc: def.passiveDesc ?? '',
        count: 1,
        isRuntime: RUNTIME_ITEM_PASSIVE_IDS.has(def.passiveId),
      });
    }
  }
  if (passiveEntries.size === 0) {
    heroPassivesStripEl.innerHTML =
      '<span class="passive-chip passive-chip--empty">尚未装备成品唯一被动</span>';
    return;
  }
  heroPassivesStripEl.innerHTML = [...passiveEntries.entries()]
    .map(([pid, entry]) => {
      const cls =
        entry.count > 1
          ? 'passive-chip passive-chip--dup'
          : entry.isRuntime
            ? 'passive-chip'
            : 'passive-chip passive-chip--stat';
      const suffix = entry.count > 1 ? ` ×${entry.count} 不叠` : '';
      const tip = `【${entry.name}】${entry.desc}${entry.count > 1 ? '（已重复持有，唯一被动不叠加）' : ''}`;
      return `<span class="${cls}" data-testid="equipped-passive-${escapeHtml(pid)}" title="${escapeHtml(tip)}">${escapeHtml(entry.name)}${escapeHtml(suffix)}</span>`;
    })
    .join('');
}

function fmtStat(val: number, digits = 0): string {
  if (!Number.isFinite(val)) return '0';
  return digits === 0 ? String(Math.round(val)) : val.toFixed(digits);
}

function renderHeroStatsPanel(hero: UnitState): void {
  const heroDef = getHeroDefinition(selectedHeroId);
  const level = hero.level ?? selectedLevel;
  const baseOnly = computeHeroStats(heroDef, level, []);

  heroEmblemEl.innerHTML = renderHeroSilhouetteSvg(
    heroDef.silhouette,
    heroDef.signatureColor,
    heroDef.accentColor,
  );
  heroNameEl.textContent = heroDef.name;
  heroSubEl.textContent = `${heroDef.title} · 背包 ${(hero.items ?? []).length}/6`;
  heroLevelPillEl.textContent = `Lv.${level}`;

  const rows: Array<{
    label: string;
    value: string;
    deltaText: string;
  }> = [
    {
      label: '最大生命',
      value: fmtStat(hero.maxHp),
      deltaText:
        hero.maxHp - baseOnly.maxHp >= 1 ? `+${fmtStat(hero.maxHp - baseOnly.maxHp)}` : '',
    },
    {
      label: '最大法力',
      value: fmtStat(hero.maxMana),
      deltaText:
        hero.maxMana - baseOnly.maxMana >= 1 ? `+${fmtStat(hero.maxMana - baseOnly.maxMana)}` : '',
    },
    {
      label: '攻击力',
      value: fmtStat(hero.attackDamage, 1),
      deltaText:
        hero.attackDamage - baseOnly.attackDamage >= 0.5
          ? `+${fmtStat(hero.attackDamage - baseOnly.attackDamage, 1)}`
          : '',
    },
    {
      label: '法术强度',
      value: fmtStat(hero.abilityPower, 1),
      deltaText:
        hero.abilityPower - baseOnly.abilityPower >= 0.5
          ? `+${fmtStat(hero.abilityPower - baseOnly.abilityPower, 1)}`
          : '',
    },
    {
      label: '攻击速度',
      value: `${fmtStat(hero.attackSpeed, 2)}/s`,
      deltaText:
        hero.attackSpeed - baseOnly.attackSpeed >= 0.02
          ? `+${fmtStat(hero.attackSpeed - baseOnly.attackSpeed, 2)}`
          : '',
    },
    {
      label: '移动速度',
      value: fmtStat(hero.moveSpeed),
      deltaText:
        hero.moveSpeed - baseOnly.moveSpeed >= 1
          ? `+${fmtStat(hero.moveSpeed - baseOnly.moveSpeed)}`
          : '',
    },
    {
      label: '护甲 / 魔抗',
      value: `${fmtStat(hero.armor)} / ${fmtStat(hero.magicResist)}`,
      deltaText:
        hero.armor - baseOnly.armor >= 1 || hero.magicResist - baseOnly.magicResist >= 1
          ? `+${fmtStat(hero.armor - baseOnly.armor)}/+${fmtStat(hero.magicResist - baseOnly.magicResist)}`
          : '',
    },
    {
      label: '冷却缩减',
      value: `${Math.round((hero.cooldownReduction ?? 0) * 100)}%`,
      deltaText:
        (hero.cooldownReduction ?? 0) > 0.005
          ? `+${Math.round((hero.cooldownReduction ?? 0) * 100)}%`
          : '',
    },
    {
      label: '物穿 / 法穿',
      value: `${fmtStat(hero.armorPen ?? 0)} / ${fmtStat(hero.magicPen ?? 0)}`,
      deltaText:
        (hero.armorPen ?? 0) > 0 || (hero.magicPen ?? 0) > 0
          ? `+${fmtStat(hero.armorPen ?? 0)}/+${fmtStat(hero.magicPen ?? 0)}`
          : '',
    },
    {
      label: '吸血 / 韧性',
      value: `${Math.round((hero.lifeSteal ?? 0) * 100)}% / ${Math.round((hero.tenacity ?? 0) * 100)}%`,
      deltaText:
        (hero.lifeSteal ?? 0) > 0.005 || (hero.tenacity ?? 0) > 0.005
          ? '已激活'
          : '',
    },
  ];

  heroStatGridEl.innerHTML = rows
    .map(
      (row) => `<div class="stat-cell${row.deltaText ? ' stat-cell--boosted' : ''}">
        <span class="stat-label">${escapeHtml(row.label)}</span>
        <div class="stat-val-row">
          <span class="stat-val">${escapeHtml(row.value)}</span>
          ${row.deltaText ? `<span class="stat-delta">${escapeHtml(row.deltaText)}</span>` : ''}
        </div>
      </div>`,
    )
    .join('');
}

function renderLedger(): void {
  txCountEl.textContent = `${ledger.length} 笔`;
  if (ledger.length === 0) {
    ledgerListEl.innerHTML =
      '<li class="ledger-empty">点击左侧基础件或成品「一键合成 / 出售」体验完整买卖流程。</li>';
    return;
  }
  ledgerListEl.innerHTML = ledger
    .map(
      (entry) =>
        `<li class="ledger-item ledger-item--${entry.kind}">${escapeHtml(entry.text)}</li>`,
    )
    .join('');
}

function renderAll(): void {
  const { hero, gold, inventory } = getPlayerHeroFromView();
  const activeDoctrines = SANDBOX_DOCTRINE_PRESETS[doctrinePresetIndex]!.doctrines;
  const vm = buildShopPanelViewModel({
    heroId: selectedHeroId,
    gold,
    inventory,
    selectedItemId,
    filter: selectedFilter,
    shopAccessible,
    buildPathId: selectedBuildPathId,
    activeDoctrines,
  });
  selectedBuildPathId = vm.activeBuildPathId;
  selectedItemId = vm.selectedItemId;
  shopHandle.update(vm);
  renderHeroStatsPanel(hero);
  renderEquippedPassivesStrip(inventory);
  renderLedger();

  lastComputedInterest = vm.interest.nextWaveInterest;
  btnSettleInterest.textContent = `结算利息 (+${lastComputedInterest}g)`;
  btnEquipRoute.textContent = vm.activeBuildPath
    ? `一键满装·${vm.activeBuildPath.name}`
    : '一键满装';
  btnTogglePhase.textContent = shopAccessible ? '当前：备战期可买' : '当前：战斗期只读';
  btnTogglePhase.classList.toggle('ctrl-btn--active', !shopAccessible);
  btnCycleDoctrine.textContent = SANDBOX_DOCTRINE_PRESETS[doctrinePresetIndex]!.label;
  btnCycleDoctrine.classList.toggle('ctrl-btn--active', activeDoctrines.length > 0);
}

function syncControlsUi(): void {
  for (const btn of heroControlsEl.querySelectorAll<HTMLButtonElement>('[data-hero-id]')) {
    btn.classList.toggle('ctrl-btn--active', btn.dataset.heroId === selectedHeroId);
  }
  for (const btn of levelControlsEl.querySelectorAll<HTMLButtonElement>('[data-level]')) {
    btn.classList.toggle('ctrl-btn--active', Number(btn.dataset.level) === selectedLevel);
  }
}

// Build hero switcher buttons
heroControlsEl.innerHTML = HERO_LIST.map(
  (h) =>
    `<button type="button" class="ctrl-btn" data-hero-id="${escapeHtml(h.id)}" data-testid="hero-switch-${escapeHtml(h.id)}">${escapeHtml(h.name)}</button>`,
).join('');

heroControlsEl.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement)) return;
  const heroId = target.dataset.heroId as HeroId | undefined;
  if (heroId) {
    target.blur();
    initSession(heroId, selectedLevel);
  }
});

levelControlsEl.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement)) return;
  const level = Number(target.dataset.level);
  if (Number.isInteger(level) && level >= 1 && level <= 15) {
    target.blur();
    initSession(selectedHeroId, level);
  }
});

btnAddGold.addEventListener('click', () => {
  btnAddGold.blur();
  grantSandboxGold(500, 'sandbox_loot', '领取波次战利品：+500g', 'interest');
});

btnEquipRoute.addEventListener('click', () => {
  btnEquipRoute.blur();
  handleEquipCurrentRoute();
});

btnSettleInterest.addEventListener('click', () => {
  btnSettleInterest.blur();
  const { gold } = getPlayerHeroFromView();
  const interest = lastComputedInterest;
  if (interest <= 0) {
    pushLedger({ kind: 'interest', text: `当前持金 ${gold}g 不足 100g，本波备战利息 +0g` });
    renderLedger();
    return;
  }
  grantSandboxGold(
    interest,
    'prep_interest',
    `备战期利息结算（持金 ${gold}g）：+${interest}g`,
    'interest',
  );
});

btnTogglePhase.addEventListener('click', () => {
  btnTogglePhase.blur();
  shopAccessible = !shopAccessible;
  renderAll();
});

btnCycleDoctrine.addEventListener('click', () => {
  btnCycleDoctrine.blur();
  doctrinePresetIndex = (doctrinePresetIndex + 1) % SANDBOX_DOCTRINE_PRESETS.length;
  renderAll();
});

btnReset.addEventListener('click', () => {
  btnReset.blur();
  doctrinePresetIndex = 0;
  initSession(selectedHeroId, selectedLevel);
});

shopHandle = mountShopPanel(shopMountEl, {
  onBuyItem: handleBuyItem,
  onSellItem: handleSellItem,
  onSelectItem(itemId) {
    selectedItemId = itemId;
  },
  onFilterChange(filter) {
    selectedFilter = filter;
  },
  onSelectBuildPath(pathId) {
    selectedBuildPathId = pathId;
    const heroDef = getHeroDefinition(selectedHeroId);
    const chosen = getHeroBuildPaths(heroDef).find((p) => p.id === pathId);
    btnEquipRoute.textContent = chosen ? `一键满装·${chosen.name}` : '一键满装';
  },
});

function bootFromUrlParams(): void {
  const params = new URLSearchParams(window.location.search);
  const rawHero = params.get('hero');
  const heroMatch = HERO_LIST.find((h) => h.id === rawHero);
  const heroId: HeroId = heroMatch ? heroMatch.id : selectedHeroId;

  const rawLv = Number(params.get('lv'));
  const level =
    Number.isInteger(rawLv) && rawLv >= 1 && rawLv <= 15 ? rawLv : selectedLevel;

  initSession(heroId, level);

  let needsRender = false;

  const rawBuild = params.get('build');
  if (rawBuild !== null && rawBuild.trim().length > 0) {
    const paths = getHeroBuildPaths(getHeroDefinition(heroId));
    const idx = Number(rawBuild);
    const matched =
      Number.isInteger(idx) && idx >= 0 && idx < paths.length
        ? paths[idx]
        : paths.find((p) => p.id === rawBuild.trim());
    if (matched) {
      selectedBuildPathId = matched.id;
      selectedItemId = (matched.items[0] as ItemId | undefined) ?? selectedItemId;
      needsRender = true;
    }
  }

  const equipFlag = params.get('equip') === '1';
  if (equipFlag) {
    handleEquipCurrentRoute();
    needsRender = false;
  }

  const rawInv = params.get('inv');
  if (!equipFlag && rawInv !== null && rawInv.trim().length > 0) {
    const parsedIds = rawInv
      .split(',')
      .map((s) => s.trim())
      .filter((s): s is ItemId => s.length > 0 && getItemDefinition(s) !== undefined)
      .slice(0, MAX_INVENTORY_SLOTS);
    if (parsedIds.length > 0) {
      const tier2Ids: ItemId[] = [];
      const tier1Ids: ItemId[] = [];
      for (const id of parsedIds) {
        const def = getItemDefinition(id);
        if (def?.tier === 2) {
          tier2Ids.push(id);
        } else if (def) {
          tier1Ids.push(id);
        }
      }
      const orderedIds = [...tier2Ids, ...tier1Ids];
      const beforeGold = getPlayerHeroFromView().gold;
      const totalSeedCost = orderedIds.reduce(
        (sum, id) => sum + (getItemDefinition(id)?.cost ?? 0),
        0,
      );
      if (totalSeedCost > beforeGold) {
        pendingGoldDelta += totalSeedCost - beforeGold;
        pendingGoldReason = 'sandbox_url_inv_seed';
        simWorld.step();
      }
      for (const id of orderedIds) {
        const cur = getPlayerHeroFromView();
        simWorld.enqueueCommand({
          type: 'buy_item',
          heroId: cur.hero.id,
          itemId: id,
        });
        simWorld.step();
      }
      needsRender = true;
    }
  }

  const rawGold = params.get('gold');
  if (rawGold !== null && rawGold.trim().length > 0) {
    const parsedGold = Number(rawGold.trim());
    if (Number.isFinite(parsedGold) && parsedGold >= 0) {
      const targetGold = Math.floor(parsedGold);
      const curGold = getPlayerHeroFromView().gold;
      const delta = targetGold - curGold;
      if (delta !== 0) {
        pendingGoldDelta += delta;
        pendingGoldReason = 'sandbox_url_gold';
        simWorld.step();
      }
      needsRender = true;
    }
  }

  const rawFilter = params.get('filter')?.trim();
  const rawItem = params.get('item')?.trim();
  if (rawFilter && SHOP_FILTERS.some((f) => f.id === rawFilter)) {
    selectedFilter = rawFilter as ShopFilter;
    if (!rawItem) {
      selectedItemId = null;
    }
    needsRender = true;
  }

  if (rawItem && getItemDefinition(rawItem) !== undefined) {
    selectedItemId = rawItem as ItemId;
    needsRender = true;
  }

  if (needsRender) {
    renderAll();
  }
}

bootFromUrlParams();
