import type {
  CanonicalHeroId,
  EntityId,
  GamePhase,
  LaneId,
  SimWorldView,
  TowerTier,
  UnitState,
} from '../sim/contracts.ts';
import { SIM_TICK_RATE } from '../sim/contracts.ts';
import { DOCTRINE_PARAMS } from '../sim/core/doctrine.ts';
import type { UpcomingWaveIntel } from '../sim/lanes/waves.ts';
import { getHeroBuildPaths, HERO_MAP } from '../data/heroes.ts';
import type { ItemId } from '../data/items.ts';
import {
  buildShopPanelViewModel,
  mountShopPanel,
  type ShopFilter,
  type ShopPanelHandle,
} from '../ui/shopPanel.ts';

export const CAMP_TOWER_REPAIR_COST = 60;
export const CAMP_TOWER_REPAIR_HEAL = 350;
export const CAMP_TOWER_REBUILD_COST = 180;
export const CAMP_TOWER_MAX_LEVEL = 3;

export function getTowerUpgradeCost(level: number): number | null {
  if (!Number.isFinite(level) || level < 1 || level >= CAMP_TOWER_MAX_LEVEL) {
    return null;
  }
  return 120 * Math.floor(level);
}

export interface TowerWorksCardViewModel {
  readonly towerId: EntityId;
  readonly lane: LaneId;
  readonly tier: TowerTier;
  readonly name: string;
  readonly status: 'alive' | 'ruined' | 'rebuilding';
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly shieldPct: number;
  readonly hpPct: number;
  readonly level: number;
  readonly wavesLeft: number;
  readonly buildPct: number;
  readonly repairCost: number;
  readonly canRepair: boolean;
  readonly upgradeCost: number | null;
  readonly canUpgrade: boolean;
  readonly rebuildCost: number;
  readonly canRebuild: boolean;
}

export interface TowerWorksLaneGroup {
  readonly lane: LaneId;
  readonly label: string;
  readonly towers: readonly TowerWorksCardViewModel[];
}

export interface TowerWorksViewModel {
  readonly phase: GamePhase;
  readonly gold: number;
  readonly livingCount: number;
  readonly totalCount: number;
  readonly damagedCount: number;
  readonly ruinedCount: number;
  readonly rebuildingCount: number;
  readonly fortifiedCount: number;
  readonly hasFortifyCraft: boolean;
  readonly repairAllTowerIds: readonly EntityId[];
  readonly repairAllTotalCost: number;
  readonly lanes: readonly TowerWorksLaneGroup[];
}

export interface CompanionLaneRowViewModel {
  readonly heroId: EntityId;
  readonly name: string;
  readonly assignedLane: LaneId;
  readonly alive: boolean;
  readonly hpPct: number;
  readonly respawnSec: number;
  readonly accentHex: string;
}

export interface PrepCampCallbacks {
  readonly onBuyItem: (itemId: ItemId) => void;
  readonly onSellItem: (slotIndex: number) => void;
  readonly onRepairTower: (towerId: EntityId) => void;
  readonly onUpgradeTower: (towerId: EntityId) => void;
  readonly onRebuildTower: (towerId: EntityId) => void;
  readonly onAssignCompanionLane: (heroId: EntityId, lane: LaneId) => void;
  readonly onStartWaveEarly: () => void;
  readonly onOpenChange?: (open: boolean) => void;
}

const LANE_LABELS: Readonly<Record<LaneId, string>> = {
  left: '左翼',
  mid: '中路',
  right: '右翼',
};

const TIER_ORDER: readonly TowerTier[] = ['outer', 'wall', 'inner'];

const TIER_NAMES: Readonly<Record<TowerTier, string>> = {
  outer: '前哨塔',
  wall: '城墙塔',
  inner: '内城塔',
};

const TIER_REPAIR_PRIORITY: Readonly<Record<TowerTier, number>> = {
  inner: 3,
  wall: 2,
  outer: 1,
};

const CAMP_STYLE_ID = 'beaconlanes-prep-camp-style';
const FORTIFY_REPAIR_SHIELD_SEC = Math.max(
  1,
  Math.round(DOCTRINE_PARAMS.fortifyRepairShieldTicks / SIM_TICK_RATE),
);
let activeCampCount = 0;

function clamp(v: number, min: number, max: number): number {
  if (Number.isNaN(v) || v < min) return min;
  if (v > max) return max;
  return v;
}

function toHexColor(color: number | undefined, fallback: string): string {
  if (color === undefined || !Number.isFinite(color)) {
    return fallback;
  }
  return `#${Math.max(0, Math.min(0xffffff, Math.floor(color)))
    .toString(16)
    .padStart(6, '0')}`;
}

function computeCompanionHpPct(u: UnitState): number {
  if (!u.alive) return 0;
  const safeMaxHp = Number.isFinite(u.maxHp) && u.maxHp > 0 ? u.maxHp : 1;
  const safeHp = Number.isFinite(u.hp) ? Math.max(0, u.hp) : 0;
  return clamp(Math.round((safeHp / Math.max(1, safeMaxHp)) * 100), 1, 100);
}

function computeCompanionRespawnSec(u: UnitState): number {
  if (u.alive) return 0;
  const rawTicks =
    typeof u.respawnTicks === 'number' && Number.isFinite(u.respawnTicks)
      ? u.respawnTicks
      : 0;
  return Math.max(0, Math.ceil(rawTicks / SIM_TICK_RATE));
}

export function buildTowerWorksViewModel(
  view: SimWorldView,
  repairCost: number = CAMP_TOWER_REPAIR_COST,
): TowerWorksViewModel {
  const effectiveRepairCost =
    Number.isFinite(repairCost) && repairCost > 0 ? Math.round(repairCost) : CAMP_TOWER_REPAIR_COST;
  const gold = Math.floor(view.economy.gold);
  const canMaintain = view.phase === 'prep' || view.phase === 'wave';
  const isPrep = view.phase === 'prep';
  const hasFortifyCraft = Boolean(view.doctrines?.active?.includes('fortify_craft'));
  const towersByLane = new Map<LaneId, UnitState[]>();

  let livingCount = 0;
  let totalCount = 0;
  let damagedCount = 0;
  let ruinedCount = 0;
  let rebuildingCount = 0;
  let fortifiedCount = 0;
  const damagedTowers: Array<{
    id: EntityId;
    ratio: number;
    hp: number;
    tierPriority: number;
  }> = [];

  for (let i = 0; i < view.units.length; i++) {
    const u = view.units[i];
    if (u.kind !== 'tower' || u.team !== 'ally' || u.lane === null) {
      continue;
    }
    totalCount += 1;
    let bucket = towersByLane.get(u.lane);
    if (!bucket) {
      bucket = [];
      towersByLane.set(u.lane, bucket);
    }
    bucket.push(u);

    if (u.alive) {
      livingCount += 1;
      const rawLv = u.towerLevel;
      if (typeof rawLv === 'number' && Number.isFinite(rawLv) && Math.floor(rawLv) >= 2) {
        fortifiedCount += 1;
      }
      const safeMaxHp = Number.isFinite(u.maxHp) && u.maxHp > 0 ? u.maxHp : 1;
      const safeHp = Number.isFinite(u.hp) ? Math.max(0, u.hp) : 0;
      const visibleMaxHp = Math.max(1, Math.ceil(safeMaxHp));
      const visibleHp = Math.max(0, Math.ceil(safeHp));
      if (visibleHp < visibleMaxHp) {
        damagedCount += 1;
        damagedTowers.push({
          id: u.id,
          ratio: safeHp / Math.max(1, safeMaxHp),
          hp: safeHp,
          tierPriority: u.towerTier ? TIER_REPAIR_PRIORITY[u.towerTier] : 0,
        });
      }
    } else if ((u.towerRebuildWavesLeft ?? 0) > 0) {
      rebuildingCount += 1;
    } else {
      ruinedCount += 1;
    }
  }

  let repairAllTowerIds: EntityId[] = [];
  if (canMaintain && damagedTowers.length > 0 && gold >= effectiveRepairCost) {
    damagedTowers.sort((a, b) => {
      if (Math.abs(a.ratio - b.ratio) > 1e-4) return a.ratio - b.ratio;
      if (Math.abs(a.hp - b.hp) > 1e-4) return a.hp - b.hp;
      if (a.tierPriority !== b.tierPriority) return b.tierPriority - a.tierPriority;
      return a.id - b.id;
    });
    const maxAffordable = Math.floor(gold / effectiveRepairCost);
    repairAllTowerIds = damagedTowers.slice(0, maxAffordable).map((t) => t.id);
  }
  const repairAllTotalCost = repairAllTowerIds.length * effectiveRepairCost;

  const lanes: TowerWorksLaneGroup[] = [];
  for (let l = 0; l < view.activeLanes.length; l++) {
    const lane = view.activeLanes[l];
    const laneTowers = towersByLane.get(lane) ?? [];
    const cards: TowerWorksCardViewModel[] = [];

    for (let t = 0; t < TIER_ORDER.length; t++) {
      const tier = TIER_ORDER[t];
      const tw = laneTowers.find((candidate) => candidate.towerTier === tier);
      if (!tw) {
        continue;
      }
      const rawLv = tw.towerLevel;
      const level =
        typeof rawLv === 'number' && Number.isFinite(rawLv)
          ? Math.max(1, Math.floor(rawLv))
          : 1;
      const wavesLeft = tw.alive ? 0 : (tw.towerRebuildWavesLeft ?? 0);
      const status: 'alive' | 'ruined' | 'rebuilding' = tw.alive
        ? 'alive'
        : wavesLeft > 0
          ? 'rebuilding'
          : 'ruined';
      const safeMaxHp = Number.isFinite(tw.maxHp) && tw.maxHp > 0 ? tw.maxHp : 1;
      const safeHp = Number.isFinite(tw.hp) ? Math.max(0, tw.hp) : 0;
      const maxHp = Math.max(1, Math.ceil(safeMaxHp));
      const hp = tw.alive ? Math.max(0, Math.ceil(safeHp)) : 0;
      const rawShield = Number.isFinite(tw.shield) ? Math.max(0, tw.shield) : 0;
      const shield = tw.alive ? Math.ceil(rawShield) : 0;
      const shieldPct = tw.alive
        ? clamp(Math.round((shield / Math.max(1, maxHp)) * 100), 0, 100)
        : 0;
      const hpPct = tw.alive
        ? Math.round(clamp((safeHp / Math.max(1, safeMaxHp)) * 100, 0, 100))
        : 0;
      const buildPct = status === 'rebuilding' ? (wavesLeft >= 2 ? 28 : 68) : 0;
      const upgradeCost = tw.alive ? getTowerUpgradeCost(level) : null;

      cards.push({
        towerId: tw.id,
        lane,
        tier,
        name: tw.name || TIER_NAMES[tier],
        status,
        hp,
        maxHp,
        shield,
        shieldPct,
        hpPct,
        level,
        wavesLeft,
        buildPct,
        repairCost: effectiveRepairCost,
        canRepair:
          tw.alive &&
          canMaintain &&
          hp < maxHp &&
          gold >= effectiveRepairCost,
        upgradeCost,
        canUpgrade:
          tw.alive &&
          canMaintain &&
          upgradeCost !== null &&
          gold >= upgradeCost,
        rebuildCost: CAMP_TOWER_REBUILD_COST,
        canRebuild:
          status === 'ruined' &&
          isPrep &&
          gold >= CAMP_TOWER_REBUILD_COST,
      });
    }

    lanes.push({
      lane,
      label: LANE_LABELS[lane],
      towers: cards,
    });
  }

  return {
    phase: view.phase,
    gold,
    livingCount,
    totalCount,
    damagedCount,
    ruinedCount,
    rebuildingCount,
    fortifiedCount,
    hasFortifyCraft,
    repairAllTowerIds,
    repairAllTotalCost,
    lanes,
  };
}

export function buildCompanionLaneViewModel(view: SimWorldView): CompanionLaneRowViewModel[] {
  const rows: CompanionLaneRowViewModel[] = [];
  for (let i = 0; i < view.units.length; i++) {
    const u = view.units[i];
    if (u.kind !== 'hero' || u.team !== 'ally' || u.isPlayer || u.id === view.playerHeroId) {
      continue;
    }
    rows.push({
      heroId: u.id,
      name: u.name || '随从英雄',
      assignedLane: u.assignedLane ?? u.lane ?? 'mid',
      alive: u.alive,
      hpPct: computeCompanionHpPct(u),
      respawnSec: computeCompanionRespawnSec(u),
      accentHex: toHexColor(u.accentColor, '#7fe0c8'),
    });
  }
  return rows;
}

function createCampCrestSvg(): string {
  return `<svg viewBox="0 0 36 36" width="24" height="24" aria-hidden="true">
    <polygon points="18,3 31,10.5 31,25.5 18,33 5,25.5 5,10.5" fill="#182347" stroke="#f2b84b" stroke-width="2"/>
    <circle cx="18" cy="18" r="8" fill="none" stroke="#ffd878" stroke-width="1.3" stroke-dasharray="3 2"/>
    <polygon points="18,9 21,15 27,18 21,21 18,27 15,21 9,18 15,15" fill="#f5c356"/>
    <circle cx="18" cy="18" r="2.2" fill="#fff7df"/>
  </svg>`;
}

const CAMP_CSS = `
.bl-camp-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 7px;
  background: radial-gradient(circle at 50% 35%, rgba(16, 26, 58, 0.84), rgba(5, 8, 22, 0.92));
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  color: #f4ead2;
  user-select: none;
  box-sizing: border-box;
}
.bl-camp-backdrop.is-open {
  display: flex;
}
.bl-camp-backdrop *,
.bl-camp-backdrop *::before,
.bl-camp-backdrop *::after {
  box-sizing: border-box;
}
.bl-camp-shell {
  width: min(1248px, calc(100vw - 14px));
  height: min(706px, calc(100vh - 14px));
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1.5px solid rgba(242, 184, 75, 0.62);
  background: linear-gradient(180deg, rgba(12, 18, 40, 0.98), rgba(8, 12, 28, 0.99));
  box-shadow: 0 22px 60px rgba(2, 5, 16, 0.86), inset 0 1px 0 rgba(255, 232, 174, 0.16);
  overflow: hidden;
}
.bl-camp-topbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 12px;
  border-bottom: 1px solid rgba(242, 184, 75, 0.34);
  background: linear-gradient(90deg, rgba(24, 34, 68, 0.94), rgba(14, 21, 46, 0.96));
}
.bl-camp-brand {
  display: flex;
  align-items: center;
  gap: 9px;
}
.bl-camp-title {
  font-size: 16px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #ffe29a;
}
.bl-camp-phase-badge {
  font-size: 12px;
  font-weight: 700;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.6);
  background: rgba(242, 184, 75, 0.16);
  color: #ffd97d;
}
.bl-camp-phase-badge.is-wave {
  border-color: rgba(182, 114, 255, 0.65);
  background: rgba(124, 52, 206, 0.28);
  color: #e6c6ff;
}
.bl-camp-top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bl-camp-btn {
  appearance: none;
  cursor: pointer;
  border-radius: 7px;
  border: 1px solid rgba(242, 184, 75, 0.52);
  background: linear-gradient(180deg, rgba(35, 48, 86, 0.92), rgba(18, 26, 52, 0.94));
  color: #f6e4bc;
  font-size: 12px;
  font-weight: 700;
  padding: 5px 11px;
  transition: transform 90ms ease, border-color 120ms ease, background 120ms ease;
}
.bl-camp-btn:hover:not(:disabled) {
  border-color: #ffe08a;
  background: linear-gradient(180deg, rgba(56, 72, 116, 0.96), rgba(28, 38, 72, 0.96));
  transform: translateY(-1px);
}
.bl-camp-btn:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}
.bl-camp-btn.is-primary {
  border-color: rgba(242, 184, 75, 0.88);
  background: linear-gradient(180deg, rgba(176, 124, 38, 0.56), rgba(108, 74, 22, 0.66));
  color: #fff3d1;
}
.bl-camp-btn.is-hidden {
  display: none;
}
.bl-camp-body {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 338px;
  gap: 0;
}
.bl-camp-shop-col {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 6px 8px;
  border-right: 1px solid rgba(242, 184, 75, 0.28);
  background: rgba(8, 12, 28, 0.65);
}
.bl-camp-shop-col .bl-shop-root {
  height: 100%;
}
.bl-camp-shop-col .bl-shop-shell {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 10px;
  border-width: 1px;
  box-shadow: none;
}
.bl-camp-shop-col .bl-shop-header {
  flex: 0 0 auto;
  padding: 0 2px 7px;
  gap: 8px;
}
.bl-camp-shop-col .bl-shop-status-banner {
  flex: 0 0 auto;
  margin: 0;
  padding: 4px 10px;
  font-size: 11.5px;
}
.bl-camp-shop-col .bl-shop-main {
  flex: 1 1 auto;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr);
  align-items: stretch;
  overflow: hidden;
  padding: 0;
  gap: 10px;
}
.bl-camp-shop-col .bl-shop-catalog-pane {
  min-height: 0;
  overflow: hidden;
  gap: 7px;
}
.bl-camp-shop-col .bl-shop-catalog-scroll {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
.bl-camp-shop-col .bl-shop-detail-pane {
  min-height: 0;
  max-height: 100%;
  padding: 8px 10px;
  gap: 6px;
  overflow-y: auto;
}
.bl-camp-shop-col .bl-shop-detail-emblem {
  width: 46px;
  height: 46px;
}
.bl-camp-shop-col .bl-shop-detail-emblem svg {
  width: 38px;
  height: 38px;
}
.bl-camp-shop-col .bl-shop-passive-box {
  padding: 5px 8px;
  font-size: 11px;
  line-height: 1.4;
}
.bl-camp-shop-col .bl-shop-tree-section {
  padding: 7px 8px;
  gap: 4px;
}
.bl-camp-shop-col .bl-shop-tree-svg-wrap,
.bl-camp-shop-col .bl-shop-tree-svg {
  height: 46px;
}
.bl-camp-shop-col .bl-shop-comp-node {
  padding: 6px 7px;
  gap: 4px;
}
.bl-camp-shop-col .bl-shop-primary-cta {
  padding: 6px 12px;
}
.bl-camp-shop-col .bl-shop-inventory-bar {
  flex: 0 0 auto;
  padding: 6px 0 0;
  gap: 5px;
}
.bl-camp-shop-col .bl-shop-inv-slot {
  min-height: 50px;
  padding: 4px 5px;
}
.bl-camp-works-col {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, rgba(13, 20, 44, 0.95), rgba(9, 14, 32, 0.98));
}
.bl-camp-works-head {
  flex: 0 0 auto;
  padding: 7px 10px 6px;
  border-bottom: 1px solid rgba(242, 184, 75, 0.24);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bl-camp-works-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.bl-camp-works-title {
  font-size: 12.5px;
  font-weight: 800;
  color: #ffe094;
  letter-spacing: 0.03em;
  white-space: nowrap;
  flex: 0 0 auto;
}
.bl-camp-works-summary {
  font-size: 10px;
  font-weight: 700;
  color: #a9d5ff;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.bl-camp-works-legend {
  font-size: 10px;
  color: #9cb2db;
}
.bl-camp-works-batch-row {
  margin-top: 3px;
  padding-top: 4px;
  border-top: 1px dashed rgba(242, 184, 75, 0.22);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-camp-works-batch-row.is-hidden {
  display: none;
}
.bl-camp-works-batch-note {
  font-size: 10px;
  font-weight: 700;
  color: #ffd87a;
}
.bl-camp-batch-btn {
  cursor: pointer;
  border: 1px solid rgba(94, 227, 184, 0.72);
  background: linear-gradient(180deg, rgba(24, 74, 66, 0.94), rgba(15, 48, 46, 0.96));
  color: #dcfff3;
  border-radius: 5px;
  padding: 2px 8px;
  font-size: 10px;
  font-weight: 800;
  line-height: 1.4;
  white-space: nowrap;
  transition: border-color 110ms ease, filter 110ms ease, opacity 110ms ease;
}
.bl-camp-batch-btn:hover:not(:disabled) {
  border-color: #9bf7da;
  filter: brightness(1.1);
}
.bl-camp-batch-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
  border-color: rgba(132, 156, 214, 0.32);
  background: rgba(24, 34, 62, 0.8);
  color: #9cb2db;
}
.bl-camp-works-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 5px 8px 6px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.bl-camp-lane-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bl-camp-lane-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 800;
  color: #d8be84;
  letter-spacing: 0.06em;
  padding-bottom: 1px;
  border-bottom: 1px dashed rgba(242, 184, 75, 0.2);
}
.bl-camp-tower-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 7px;
  border-radius: 6px;
  border: 1px solid rgba(132, 156, 214, 0.24);
  background: rgba(18, 27, 56, 0.78);
  contain: layout style;
}
.bl-camp-tower-card.is-lv2 {
  border-color: rgba(242, 198, 102, 0.62);
  background: linear-gradient(180deg, rgba(36, 33, 56, 0.86), rgba(20, 27, 54, 0.84));
  box-shadow: inset 0 1px 0 rgba(255, 227, 153, 0.14);
}
.bl-camp-tower-card.is-lv3 {
  border-color: rgba(255, 232, 163, 0.86);
  background: linear-gradient(180deg, rgba(52, 42, 58, 0.9), rgba(24, 28, 54, 0.88));
  box-shadow: inset 0 1px 0 rgba(255, 243, 196, 0.28), 0 0 8px rgba(255, 224, 130, 0.22);
}
.bl-camp-tower-card.is-ruined {
  border-style: dashed;
  border-color: rgba(246, 198, 92, 0.7);
  background: rgba(52, 34, 18, 0.65);
}
.bl-camp-tower-card.is-building {
  border-color: rgba(110, 234, 255, 0.78);
  background: rgba(14, 38, 56, 0.78);
}
.bl-camp-tower-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.bl-camp-tower-name-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
  font-weight: 700;
  color: #f6e7c4;
}
.bl-camp-lv-pill {
  font-size: 9px;
  font-weight: 700;
  padding: 0px 4px;
  border-radius: 4px;
  background: rgba(242, 184, 75, 0.16);
  border: 1px solid rgba(242, 184, 75, 0.4);
  color: #ffd87a;
}
.bl-camp-lv-pill.is-lv2 {
  background: rgba(242, 198, 102, 0.24);
  border-color: rgba(246, 204, 108, 0.72);
  color: #ffe399;
  font-weight: 800;
}
.bl-camp-lv-pill.is-lv3 {
  background: linear-gradient(180deg, rgba(242, 196, 92, 0.44), rgba(168, 118, 32, 0.46));
  border-color: #fff0b3;
  color: #fff7d6;
  font-weight: 800;
  box-shadow: 0 0 6px rgba(255, 224, 130, 0.34);
}
.bl-camp-state-pill {
  font-size: 9px;
  font-weight: 700;
  padding: 0px 5px;
  border-radius: 999px;
}
.bl-camp-state-pill.is-ruined {
  background: rgba(246, 196, 86, 0.18);
  border: 1px solid rgba(246, 196, 86, 0.6);
  color: #ffe08a;
}
.bl-camp-state-pill.is-building {
  background: rgba(92, 228, 255, 0.16);
  border: 1px solid rgba(110, 234, 255, 0.68);
  color: #96f4ff;
}
.bl-camp-tower-hp-text {
  font-size: 10px;
  color: #b7cae8;
  font-variant-numeric: tabular-nums;
}
.bl-camp-bar-track {
  position: relative;
  height: 5px;
  border-radius: 3px;
  overflow: hidden;
  background: rgba(7, 11, 24, 0.92);
  border: 1px solid rgba(132, 156, 214, 0.22);
  contain: layout style;
}
.bl-camp-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, #2cc793, #5beab8);
}
.bl-camp-bar-fill.is-warn {
  background: linear-gradient(90deg, #d98e2b, #ffd066);
}
.bl-camp-bar-fill.is-low {
  background: linear-gradient(90deg, #d92b4c, #ff5e78);
}
.bl-camp-bar-fill.is-building {
  background: linear-gradient(90deg, #249fc4, #70eeff 72%, #ffe28c);
}
.bl-camp-bar-shield {
  position: absolute;
  top: 0;
  bottom: 0;
  background: linear-gradient(90deg, #5ce8f5 0%, #c8fbff 48%, #ffe99e 100%);
  box-shadow: 0 0 4px rgba(132, 242, 255, 0.55);
  pointer-events: none;
}
.bl-camp-bar-shield.is-hidden {
  display: none;
}
.bl-camp-tower-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}
.bl-camp-mini-btn {
  flex: 1 1 0;
  appearance: none;
  cursor: pointer;
  border-radius: 5px;
  border: 1px solid rgba(242, 184, 75, 0.48);
  background: linear-gradient(180deg, rgba(36, 52, 92, 0.92), rgba(20, 30, 58, 0.95));
  color: #f6e4bc;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 5px;
  transition: border-color 100ms ease, background 100ms ease;
}
.bl-camp-mini-btn:hover:not(:disabled) {
  border-color: #ffe08a;
  background: linear-gradient(180deg, rgba(58, 76, 124, 0.96), rgba(32, 44, 82, 0.96));
}
.bl-camp-mini-btn:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}
.bl-camp-mini-btn.is-rebuild {
  border-color: rgba(255, 210, 96, 0.88);
  background: linear-gradient(180deg, rgba(172, 118, 34, 0.58), rgba(108, 72, 20, 0.68));
  color: #fff3d1;
}
.bl-camp-build-note {
  font-size: 11px;
  color: #9beeff;
  font-weight: 600;
}
.bl-camp-tower-actions.is-hidden,
.bl-camp-mini-btn.is-hidden,
.bl-camp-build-note.is-hidden {
  display: none;
}
.bl-camp-companions {
  flex: 0 0 auto;
  padding: 5px 9px 6px;
  border-top: 1px solid rgba(242, 184, 75, 0.26);
  background: rgba(11, 17, 38, 0.95);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bl-camp-wave-intel {
  flex: 0 0 auto;
  padding: 4px 9px 5px;
  border-top: 1px solid rgba(242, 184, 75, 0.36);
  background: linear-gradient(90deg, rgba(22, 32, 66, 0.94), rgba(13, 20, 44, 0.96));
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bl-camp-wave-intel.is-boss-wave {
  border-top-color: rgba(255, 59, 92, 0.68);
  background: linear-gradient(90deg, rgba(46, 18, 48, 0.94), rgba(18, 16, 40, 0.96));
}
.bl-camp-wave-intel.is-hidden {
  display: none;
}
.bl-camp-intel-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.bl-camp-intel-primary {
  font-size: 10.5px;
  font-weight: 800;
  color: #ffe29a;
  white-space: nowrap;
  flex: 0 0 auto;
}
.bl-camp-intel-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
}
.bl-camp-intel-badge {
  font-size: 9.5px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  white-space: nowrap;
  flex: 0 0 auto;
}
.bl-camp-intel-badge.is-hidden {
  display: none;
}
.bl-camp-intel-badge.is-boss {
  border: 1px solid rgba(224, 134, 255, 0.74);
  background: rgba(114, 34, 170, 0.48);
  color: #ffe8ff;
}
.bl-camp-intel-badge.is-beast {
  border: 1px solid rgba(98, 230, 197, 0.7);
  background: rgba(18, 74, 70, 0.56);
  color: #bcfff1;
}
.bl-camp-intel-badge.is-altar {
  border: 1px solid rgba(118, 224, 238, 0.7);
  background: rgba(22, 62, 76, 0.58);
  color: #d8f8ff;
}
.bl-camp-intel-threats {
  font-size: 10px;
  color: #b7cceb;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-camp-companions.is-hidden {
  display: none;
}
.bl-camp-companions-head {
  font-size: 11px;
  font-weight: 800;
  color: #d8be84;
  letter-spacing: 0.05em;
}
.bl-camp-companion-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.bl-camp-companion-name {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-weight: 700;
  color: #e4eefc;
}
.bl-camp-companion-label {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.bl-camp-companion-label.is-low-hp {
  color: #ffd479;
}
.bl-camp-companion-label.is-dead {
  color: #c9b896;
}
.bl-camp-companion-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: 0 0 8px;
}
.bl-camp-lane-switch {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
}
.bl-camp-lane-btn {
  appearance: none;
  cursor: pointer;
  border-radius: 4px;
  border: 1px solid rgba(132, 156, 214, 0.34);
  background: rgba(20, 30, 62, 0.86);
  color: #b7c8eb;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
}
.bl-camp-lane-btn.is-active {
  border-color: #f2b84b;
  background: rgba(172, 120, 36, 0.42);
  color: #fff2cc;
}
.bl-camp-lane-btn.is-primary-intel {
  border-color: rgba(242, 184, 75, 0.78);
  color: #ffe399;
  box-shadow: inset 0 0 0 1px rgba(242, 184, 75, 0.26);
}
.bl-camp-lane-btn.is-active.is-primary-intel {
  border-color: #ffe08a;
  background: rgba(188, 132, 38, 0.56);
  color: #fff6db;
  box-shadow: 0 0 8px rgba(242, 184, 75, 0.34);
}
@media (max-width: 1020px) {
  .bl-camp-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .bl-camp-shop-col {
    border-right: none;
    border-bottom: 1px solid rgba(242, 184, 75, 0.28);
    overflow: visible;
  }
}
`;

interface TowerWorkCardRefs {
  cardEl: HTMLDivElement;
  nameEl: HTMLSpanElement;
  pillEl: HTMLSpanElement;
  hpTextEl: HTMLSpanElement;
  barFillEl: HTMLDivElement;
  barShieldEl: HTMLDivElement;
  actionsEl: HTMLDivElement;
  repairBtn: HTMLButtonElement;
  upgradeBtn: HTMLButtonElement;
  rebuildBtn: HTMLButtonElement;
  buildNoteEl: HTMLDivElement;
}

interface CompanionRowRefs {
  dotEl: HTMLSpanElement;
  labelEl: HTMLSpanElement;
  laneBtns: Map<LaneId, HTMLButtonElement>;
}

function mixCampHash1(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) | 0;
}

function mixCampHash2(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 2246822519) | 0;
}

function encodeLaneCode(lane: LaneId | null | undefined): number {
  return lane === 'left' ? 1 : lane === 'mid' ? 2 : lane === 'right' ? 3 : 0;
}

function sameReadonlyStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function copyStringsInto(src: readonly string[], dst: string[]): void {
  dst.length = src.length;
  for (let i = 0; i < src.length; i++) {
    dst[i] = src[i];
  }
}

/**
 * Unified Prep-Phase Camp Market & Citadel Tower Works overlay ("烽火与星图" original style).
 * Mounts Heroes Team's 2-to-1 Camp Shop alongside live 3-lane Tower Repair/Upgrade/Rebuild
 * controls and companion lane assignment in one cohesive prep war-room.
 */
export class PrepCampOverlay {
  private readonly callbacks: PrepCampCallbacks;
  private readonly backdrop: HTMLDivElement;
  private readonly phaseBadgeEl: HTMLSpanElement;
  private readonly startWaveBtn: HTMLButtonElement;
  private readonly worksSummaryEl: HTMLSpanElement;
  private readonly worksLegendEl: HTMLDivElement;
  private readonly worksBatchRowEl: HTMLDivElement;
  private readonly worksBatchNoteEl: HTMLSpanElement;
  private readonly repairAllBtn: HTMLButtonElement;
  private readonly worksScrollEl: HTMLDivElement;
  private readonly campIntelEl: HTMLDivElement;
  private readonly campIntelPrimaryEl: HTMLSpanElement;
  private readonly campIntelBossEl: HTMLSpanElement;
  private readonly campIntelBeastEl: HTMLSpanElement;
  private readonly campIntelAltarEl: HTMLSpanElement;
  private readonly campIntelThreatsEl: HTMLDivElement;
  private readonly companionsWrapEl: HTMLDivElement;
  private readonly companionsListEl: HTMLDivElement;
  private readonly shopHandle: ShopPanelHandle;
  private readonly cleanupListeners: Array<() => void> = [];
  private readonly worksLaneCountEls = new Map<LaneId, HTMLSpanElement>();
  private readonly worksCardRefs = new Map<EntityId, TowerWorkCardRefs>();
  private readonly companionRowRefs = new Map<EntityId, CompanionRowRefs>();

  private open = false;
  private destroyed = false;
  private pointerDownOnBackdrop = false;
  private currentRepairAllIds: EntityId[] = [];
  private repairCost = CAMP_TOWER_REPAIR_COST;
  private repairHeal = CAMP_TOWER_REPAIR_HEAL;
  private hasFortifyCraft = false;
  private waveInterestMult = 1;
  private selectedFilter: ShopFilter = 'recommended';
  private selectedItemId: ItemId | null = null;
  private preferredBuildPathId: string | null = null;
  private selectedBuildPathId: string | null = null;
  private lastShopHeroId: string | null = null;
  private lastPhaseWave = -1;
  private lastPhaseMaxWaves = -1;
  private lastPhaseName = '';
  private lastPhaseSec = -1;
  private lastPhaseShopEnabled = false;
  private shopStateSynced = false;
  private lastShopGold = -1;
  private lastShopFilter: ShopFilter = 'recommended';
  private lastShopItemId: ItemId | null = null;
  private lastShopBuildPathId: string | null = null;
  private lastShopAccessible = false;
  private lastShopInterestMult = 1;
  private readonly lastShopInv: string[] = [];
  private readonly lastShopDoctrines: string[] = [];
  private lastWorksStructureKey = '';
  private lastWorksKey = '';
  private lastWorksPreH1 = 0;
  private lastWorksPreH2 = 0;
  private lastWorksPreCount = -1;
  private lastIntelKey = '';
  private lastCompanionsStructureKey = '';
  private lastCompanionsKey = '';
  private lastCompPreH1 = 0;
  private lastCompPreH2 = 0;
  private lastCompPreCount = -1;

  constructor(callbacks: PrepCampCallbacks, mountTarget?: HTMLElement) {
    this.callbacks = callbacks;
    this.ensureStylesInjected();

    const host = mountTarget ?? document.body;
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'bl-camp-backdrop';
    this.backdrop.setAttribute('role', 'dialog');
    this.backdrop.setAttribute('aria-modal', 'true');
    this.backdrop.setAttribute('aria-label', '烽垣备战营市与防线工坊');
    this.swallowInputEvents(this.backdrop);

    this.bindListener(this.backdrop, 'pointerdown', (ev) => {
      const button = (ev as { button?: unknown }).button;
      const isPrimaryButton = button === undefined || button === 0;
      this.pointerDownOnBackdrop = isPrimaryButton && ev.target === this.backdrop;
    });
    this.bindListener(this.backdrop, 'pointerup', (ev) => {
      if (ev.target !== this.backdrop) {
        this.pointerDownOnBackdrop = false;
      }
    });
    this.bindListener(this.backdrop, 'pointercancel', () => {
      this.pointerDownOnBackdrop = false;
    });
    this.bindListener(this.backdrop, 'click', (ev) => {
      const shouldClose = this.pointerDownOnBackdrop && ev.target === this.backdrop && this.open;
      this.pointerDownOnBackdrop = false;
      if (shouldClose) {
        this.setOpen(false);
      }
    });

    const shell = document.createElement('div');
    shell.className = 'bl-camp-shell';

    // Top bar
    const topBar = document.createElement('header');
    topBar.className = 'bl-camp-topbar';

    const brand = document.createElement('div');
    brand.className = 'bl-camp-brand';
    const crest = document.createElement('span');
    crest.innerHTML = createCampCrestSvg();
    const title = document.createElement('span');
    title.className = 'bl-camp-title';
    title.textContent = '烽垣备战营市';
    this.phaseBadgeEl = document.createElement('span');
    this.phaseBadgeEl.className = 'bl-camp-phase-badge';
    this.phaseBadgeEl.textContent = '第 1 / 20 波 · 备战';
    brand.append(crest, title, this.phaseBadgeEl);

    const topActions = document.createElement('div');
    topActions.className = 'bl-camp-top-actions';

    this.startWaveBtn = document.createElement('button');
    this.startWaveBtn.type = 'button';
    this.startWaveBtn.className = 'bl-camp-btn is-primary';
    this.startWaveBtn.textContent = '提前开波 Space';
    this.bindListener(this.startWaveBtn, 'click', () => {
      this.startWaveBtn.blur();
      this.setOpen(false);
      this.callbacks.onStartWaveEarly();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'bl-camp-btn';
    closeBtn.textContent = '关闭营市 B / Esc';
    this.bindListener(closeBtn, 'click', () => {
      closeBtn.blur();
      this.setOpen(false);
    });

    topActions.append(this.startWaveBtn, closeBtn);
    topBar.append(brand, topActions);

    // Split body: Left = 2-to-1 Camp Shop, Right = Tower Works + Companion Lane Switch
    const body = document.createElement('div');
    body.className = 'bl-camp-body';

    const shopCol = document.createElement('div');
    shopCol.className = 'bl-camp-shop-col';
    this.shopHandle = mountShopPanel(shopCol, {
      onBuyItem: (itemId) => {
        this.callbacks.onBuyItem(itemId);
      },
      onSellItem: (slotIndex) => {
        this.callbacks.onSellItem(slotIndex);
      },
      onSelectItem: (itemId) => {
        this.selectedItemId = itemId;
      },
      onFilterChange: (filter) => {
        this.selectedFilter = filter;
      },
      onSelectBuildPath: (buildPathId) => {
        this.selectedBuildPathId = buildPathId;
      },
    });

    const worksCol = document.createElement('aside');
    worksCol.className = 'bl-camp-works-col';
    worksCol.setAttribute('aria-label', '烽垣工坊防线修缮');

    const worksHead = document.createElement('div');
    worksHead.className = 'bl-camp-works-head';
    const worksTitleRow = document.createElement('div');
    worksTitleRow.className = 'bl-camp-works-title-row';
    const worksTitle = document.createElement('span');
    worksTitle.className = 'bl-camp-works-title';
    worksTitle.textContent = '烽垣工坊 · 防线修缮';
    this.worksSummaryEl = document.createElement('span');
    this.worksSummaryEl.className = 'bl-camp-works-summary';
    this.worksSummaryEl.textContent = '存活 9/9';
    worksTitleRow.append(worksTitle, this.worksSummaryEl);
    this.worksLegendEl = document.createElement('div');
    this.worksLegendEl.className = 'bl-camp-works-legend';
    this.worksLegendEl.textContent = this.formatWorksLegendText();

    this.worksBatchRowEl = document.createElement('div');
    this.worksBatchRowEl.className = 'bl-camp-works-batch-row is-hidden';
    this.worksBatchRowEl.dataset.testid = 'camp-repair-batch-row';
    this.worksBatchNoteEl = document.createElement('span');
    this.worksBatchNoteEl.className = 'bl-camp-works-batch-note';
    this.repairAllBtn = document.createElement('button');
    this.repairAllBtn.type = 'button';
    this.repairAllBtn.className = 'bl-camp-batch-btn';
    this.repairAllBtn.dataset.testid = 'camp-repair-all-btn';
    this.repairAllBtn.textContent = '一键修残塔';
    this.repairAllBtn.title = this.formatRepairAllTitle();
    this.bindListener(this.repairAllBtn, 'click', () => {
      if (this.destroyed || this.repairAllBtn.disabled || this.currentRepairAllIds.length === 0) {
        return;
      }
      this.repairAllBtn.blur();
      const ids = this.currentRepairAllIds.slice();
      for (let i = 0; i < ids.length; i++) {
        this.callbacks.onRepairTower(ids[i]);
      }
    });
    this.worksBatchRowEl.append(this.worksBatchNoteEl, this.repairAllBtn);

    worksHead.append(worksTitleRow, this.worksLegendEl, this.worksBatchRowEl);

    this.worksScrollEl = document.createElement('div');
    this.worksScrollEl.className = 'bl-camp-works-scroll';
    this.bindListener(this.worksScrollEl, 'click', (ev) => {
      this.handleWorksClick(ev);
    });

    this.campIntelEl = document.createElement('div');
    this.campIntelEl.className = 'bl-camp-wave-intel is-hidden';
    this.campIntelEl.dataset.testid = 'camp-wave-intel';

    const intelTopRow = document.createElement('div');
    intelTopRow.className = 'bl-camp-intel-row';
    this.campIntelPrimaryEl = document.createElement('span');
    this.campIntelPrimaryEl.className = 'bl-camp-intel-primary';
    const intelBadges = document.createElement('span');
    intelBadges.className = 'bl-camp-intel-badges';
    this.campIntelBossEl = document.createElement('span');
    this.campIntelBossEl.className = 'bl-camp-intel-badge is-boss is-hidden';
    this.campIntelBeastEl = document.createElement('span');
    this.campIntelBeastEl.className = 'bl-camp-intel-badge is-beast is-hidden';
    this.campIntelAltarEl = document.createElement('span');
    this.campIntelAltarEl.className = 'bl-camp-intel-badge is-altar is-hidden';
    intelBadges.append(this.campIntelBossEl, this.campIntelBeastEl, this.campIntelAltarEl);
    intelTopRow.append(this.campIntelPrimaryEl, intelBadges);

    this.campIntelThreatsEl = document.createElement('div');
    this.campIntelThreatsEl.className = 'bl-camp-intel-threats';
    this.campIntelEl.append(intelTopRow, this.campIntelThreatsEl);

    this.companionsWrapEl = document.createElement('div');
    this.companionsWrapEl.className = 'bl-camp-companions is-hidden';
    const compHead = document.createElement('div');
    compHead.className = 'bl-camp-companions-head';
    compHead.textContent = '随从分路调度';
    this.companionsListEl = document.createElement('div');
    this.companionsListEl.style.display = 'flex';
    this.companionsListEl.style.flexDirection = 'column';
    this.companionsListEl.style.gap = '5px';
    this.bindListener(this.companionsListEl, 'click', (ev) => {
      this.handleCompanionClick(ev);
    });
    this.companionsWrapEl.append(compHead, this.companionsListEl);

    worksCol.append(worksHead, this.worksScrollEl, this.campIntelEl, this.companionsWrapEl);
    body.append(shopCol, worksCol);
    shell.append(topBar, body);
    this.backdrop.append(shell);
    host.append(this.backdrop);
  }

  isOpen(): boolean {
    return this.open;
  }

  getSelectedBuildPathId(): string | null {
    return this.selectedBuildPathId;
  }

  setPreferredBuildPathId(buildPathId: string | null): void {
    if (this.destroyed) {
      return;
    }
    const next =
      typeof buildPathId === 'string' && buildPathId.trim().length > 0
        ? buildPathId.trim()
        : null;
    if (next === this.preferredBuildPathId) {
      return;
    }
    this.preferredBuildPathId = next;
    if (this.selectedBuildPathId === null) {
      this.shopStateSynced = false;
    }
  }

  setOpen(
    nextOpen: boolean,
    view?: SimWorldView,
    shopEnabled = true,
    intel?: UpcomingWaveIntel | null,
  ): void {
    if (this.destroyed) {
      return;
    }
    if (!nextOpen) {
      this.pointerDownOnBackdrop = false;
    }
    if (this.open === nextOpen) {
      if (nextOpen && view) {
        this.update(view, shopEnabled, intel);
      }
      return;
    }
    this.open = nextOpen;
    this.pointerDownOnBackdrop = false;
    this.backdrop.classList.toggle('is-open', nextOpen);
    this.callbacks.onOpenChange?.(nextOpen);
    if (nextOpen && view) {
      this.update(view, shopEnabled, intel);
    }
  }

  toggle(
    view?: SimWorldView,
    shopEnabled = true,
    intel?: UpcomingWaveIntel | null,
  ): boolean {
    this.setOpen(!this.open, view, shopEnabled, intel);
    return this.open;
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }
    this.pointerDownOnBackdrop = false;
    this.repairCost = CAMP_TOWER_REPAIR_COST;
    this.repairHeal = CAMP_TOWER_REPAIR_HEAL;
    this.hasFortifyCraft = false;
    this.waveInterestMult = 1;
    this.selectedFilter = 'recommended';
    this.selectedItemId = null;
    this.selectedBuildPathId = null;
    this.lastShopHeroId = null;
    this.lastPhaseWave = -1;
    this.lastPhaseMaxWaves = -1;
    this.lastPhaseName = '';
    this.lastPhaseSec = -1;
    this.lastPhaseShopEnabled = false;
    this.shopStateSynced = false;
    this.lastShopGold = -1;
    this.lastShopFilter = 'recommended';
    this.lastShopItemId = null;
    this.lastShopBuildPathId = null;
    this.lastShopAccessible = false;
    this.lastShopInterestMult = 1;
    this.lastShopInv.length = 0;
    this.lastShopDoctrines.length = 0;
    this.lastWorksStructureKey = '';
    this.lastWorksKey = '';
    this.lastWorksPreH1 = 0;
    this.lastWorksPreH2 = 0;
    this.lastWorksPreCount = -1;
    this.lastIntelKey = '';
    this.lastCompanionsStructureKey = '';
    this.lastCompanionsKey = '';
    this.lastCompPreH1 = 0;
    this.lastCompPreH2 = 0;
    this.lastCompPreCount = -1;
    this.worksLaneCountEls.clear();
    this.worksCardRefs.clear();
    this.companionRowRefs.clear();
    this.currentRepairAllIds = [];
    this.worksSummaryEl.textContent = '存活 9/9';
    this.worksSummaryEl.title = '';
    this.worksLegendEl.textContent = this.formatWorksLegendText();
    this.repairAllBtn.title = this.formatRepairAllTitle();
    this.worksBatchRowEl.classList.add('is-hidden');
    this.worksScrollEl.textContent = '';
    this.companionsListEl.textContent = '';
    this.campIntelEl.classList.add('is-hidden');
    this.campIntelEl.classList.remove('is-boss-wave');
    this.setOpen(false);
  }

  update(
    view: SimWorldView,
    shopEnabled = true,
    intel?: UpcomingWaveIntel | null,
  ): void {
    if (this.destroyed || !this.open) {
      return;
    }

    // Close automatically on match end so victory/defeat modal is unobstructed
    if (view.phase === 'victory' || view.phase === 'defeat') {
      this.setOpen(false);
      return;
    }

    const isPrep = view.phase === 'prep';
    const secLeft = isPrep ? Math.max(0, Math.ceil(view.phaseRemainingTicks / SIM_TICK_RATE)) : 0;
    if (
      view.wave !== this.lastPhaseWave ||
      view.maxWaves !== this.lastPhaseMaxWaves ||
      view.phase !== this.lastPhaseName ||
      secLeft !== this.lastPhaseSec ||
      shopEnabled !== this.lastPhaseShopEnabled
    ) {
      this.lastPhaseWave = view.wave;
      this.lastPhaseMaxWaves = view.maxWaves;
      this.lastPhaseName = view.phase;
      this.lastPhaseSec = secLeft;
      this.lastPhaseShopEnabled = shopEnabled;
      this.phaseBadgeEl.textContent = isPrep
        ? shopEnabled
          ? `第 ${view.wave} / ${view.maxWaves} 波 · 备战 ${secLeft}s`
          : `第 ${view.wave} / ${view.maxWaves} 波 · 备战 ${secLeft}s（仅工坊防务）`
        : `第 ${view.wave} / ${view.maxWaves} 波 · 夜潮激战（备战期可交易）`;
      this.phaseBadgeEl.classList.toggle('is-wave', !isPrep);
      this.startWaveBtn.classList.toggle('is-hidden', !isPrep);
    }

    const gold = Math.floor(view.economy.gold);
    const activeDoctrines = view.doctrines?.active ?? [];
    let hasFortifyCraft = false;
    for (let i = 0; i < activeDoctrines.length; i++) {
      if (activeDoctrines[i] === 'fortify_craft') {
        hasFortifyCraft = true;
        break;
      }
    }

    let laneMask = 0;
    for (let i = 0; i < view.activeLanes.length; i++) {
      laneMask = (laneMask << 2) | encodeLaneCode(view.activeLanes[i]);
    }

    const activeIntel = isPrep && intel ? intel : null;
    const primaryIntelLane = activeIntel ? activeIntel.primaryLane : null;
    const phaseCode = isPrep ? 1 : 2;

    // Single linear scan over view.units: locate playerHero and compute zero-allocation 64-bit
    // tower & companion pre-check signatures so steady 60Hz live-wave frames allocate zero strings.
    let playerHero: UnitState | null = null;
    let worksH1 = mixCampHash1(2166136261 | 0, phaseCode);
    let worksH2 = mixCampHash2(2654435761 | 0, phaseCode);
    worksH1 = mixCampHash1(worksH1, gold);
    worksH2 = mixCampHash2(worksH2, gold);
    worksH1 = mixCampHash1(worksH1, hasFortifyCraft ? 1 : 0);
    worksH2 = mixCampHash2(worksH2, hasFortifyCraft ? 1 : 0);
    worksH1 = mixCampHash1(worksH1, laneMask);
    worksH2 = mixCampHash2(worksH2, laneMask);
    let worksCount = 0;

    let compH1 = mixCampHash1(2166136261 | 0, laneMask);
    let compH2 = mixCampHash2(2654435761 | 0, laneMask);
    const intelLaneCode = encodeLaneCode(primaryIntelLane);
    compH1 = mixCampHash1(compH1, intelLaneCode);
    compH2 = mixCampHash2(compH2, intelLaneCode);
    let compCount = 0;

    const units = view.units;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (u.id === view.playerHeroId) {
        playerHero = u;
      }
      if (u.kind === 'tower' && u.team === 'ally') {
        worksCount += 1;
        const hpCeil = Number.isFinite(u.hp) ? Math.ceil(u.hp) : 0;
        const maxHpCeil = Number.isFinite(u.maxHp) ? Math.ceil(u.maxHp) : 0;
        const shieldCeil = Number.isFinite(u.shield) && u.shield > 0 ? Math.ceil(u.shield) : 0;
        const towerLv = u.towerLevel ?? 1;
        const rebuildLeft = u.towerRebuildWavesLeft ?? 0;
        const packedFlags = (u.alive ? 1 : 0) | ((towerLv & 7) << 1) | ((rebuildLeft & 15) << 4);
        worksH1 = mixCampHash1(worksH1, u.id);
        worksH2 = mixCampHash2(worksH2, u.id);
        worksH1 = mixCampHash1(worksH1, packedFlags);
        worksH2 = mixCampHash2(worksH2, packedFlags);
        worksH1 = mixCampHash1(worksH1, hpCeil);
        worksH2 = mixCampHash2(worksH2, hpCeil);
        worksH1 = mixCampHash1(worksH1, maxHpCeil);
        worksH2 = mixCampHash2(worksH2, maxHpCeil);
        worksH1 = mixCampHash1(worksH1, shieldCeil);
        worksH2 = mixCampHash2(worksH2, shieldCeil);
      } else if (u.kind === 'hero' && u.team === 'ally' && !u.isPlayer && u.id !== view.playerHeroId) {
        compCount += 1;
        const laneCode = encodeLaneCode(u.assignedLane ?? u.lane ?? 'mid');
        let vitalCode: number;
        if (u.alive) {
          const pct = computeCompanionHpPct(u);
          vitalCode = pct <= 55 ? 1000 + pct : 2000;
        } else {
          vitalCode = 3000 + computeCompanionRespawnSec(u);
        }
        compH1 = mixCampHash1(compH1, u.id);
        compH2 = mixCampHash2(compH2, u.id);
        compH1 = mixCampHash1(compH1, laneCode);
        compH2 = mixCampHash2(compH2, laneCode);
        compH1 = mixCampHash1(compH1, vitalCode);
        compH2 = mixCampHash2(compH2, vitalCode);
      }
    }

    // 1) Update Heroes Team's mounted 2-to-1 Camp Shop panel
    const heroId = playerHero?.heroId ?? null;
    if (heroId !== this.lastShopHeroId) {
      this.lastShopHeroId = heroId;
      this.selectedBuildPathId = null;
      this.selectedItemId = null;
      this.shopStateSynced = false;
    }
    let effectiveBuildPathId = this.selectedBuildPathId;
    if (
      effectiveBuildPathId === null &&
      heroId !== null &&
      Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)
    ) {
      const heroPaths = getHeroBuildPaths(heroId as CanonicalHeroId);
      const preferred =
        this.preferredBuildPathId !== null &&
        heroPaths.some((p) => p.id === this.preferredBuildPathId)
          ? this.preferredBuildPathId
          : null;
      effectiveBuildPathId = preferred ?? heroPaths[0]?.id ?? null;
    }
    const inv = playerHero?.items ?? [];
    const shopAccessible = isPrep && shopEnabled;
    const shopChanged =
      !this.shopStateSynced ||
      gold !== this.lastShopGold ||
      this.selectedFilter !== this.lastShopFilter ||
      this.selectedItemId !== this.lastShopItemId ||
      effectiveBuildPathId !== this.lastShopBuildPathId ||
      shopAccessible !== this.lastShopAccessible ||
      this.waveInterestMult !== this.lastShopInterestMult ||
      !sameReadonlyStrings(inv, this.lastShopInv) ||
      !sameReadonlyStrings(activeDoctrines, this.lastShopDoctrines);
    if (shopChanged) {
      let shopVm = buildShopPanelViewModel({
        heroId,
        gold,
        inventory: inv,
        selectedItemId: this.selectedItemId,
        filter: this.selectedFilter,
        shopAccessible,
        buildPathId: effectiveBuildPathId,
        activeDoctrines,
        waveInterestMult: this.waveInterestMult,
      });
      // For non-canonical/M0 heroes without hero recommendations, switch cleanly to 'all' so the catalog is browseable
      if (this.selectedFilter === 'recommended' && shopVm.heroId === null) {
        this.selectedFilter = 'all';
        shopVm = buildShopPanelViewModel({
          heroId: null,
          gold,
          inventory: inv,
          selectedItemId: this.selectedItemId,
          filter: 'all',
          shopAccessible,
          activeDoctrines,
          waveInterestMult: this.waveInterestMult,
        });
      }
      this.selectedItemId = shopVm.selectedItemId;
      this.selectedBuildPathId = shopVm.activeBuildPathId;
      this.shopStateSynced = true;
      this.lastShopGold = gold;
      this.lastShopFilter = this.selectedFilter;
      this.lastShopItemId = this.selectedItemId;
      this.lastShopBuildPathId = this.selectedBuildPathId;
      this.lastShopAccessible = shopAccessible;
      this.lastShopInterestMult = this.waveInterestMult;
      copyStringsInto(inv, this.lastShopInv);
      copyStringsInto(activeDoctrines, this.lastShopDoctrines);
      this.shopHandle.update(shopVm);
    }

    // 2) Update Wave Intel banner
    this.renderCampWaveIntel(activeIntel);

    // 2a) Update Tower Works panel only when tower/gold/phase signature changed
    if (
      worksCount !== this.lastWorksPreCount ||
      worksH1 !== this.lastWorksPreH1 ||
      worksH2 !== this.lastWorksPreH2
    ) {
      this.lastWorksPreCount = worksCount;
      this.lastWorksPreH1 = worksH1;
      this.lastWorksPreH2 = worksH2;
      const worksVm = buildTowerWorksViewModel(view, this.repairCost);
      const worksKey = this.computeWorksKey(worksVm);
      if (worksKey !== this.lastWorksKey) {
        this.lastWorksKey = worksKey;
        this.renderTowerWorks(worksVm);
      }
    }

    // 3) Update Companion Lane Switcher only when companion/lane signature changed
    if (
      compCount !== this.lastCompPreCount ||
      compH1 !== this.lastCompPreH1 ||
      compH2 !== this.lastCompPreH2
    ) {
      this.lastCompPreCount = compCount;
      this.lastCompPreH1 = compH1;
      this.lastCompPreH2 = compH2;
      const companions = buildCompanionLaneViewModel(view);
      const showCompanions = view.activeLanes.length > 1 && companions.length > 0;
      this.companionsWrapEl.classList.toggle('is-hidden', !showCompanions);
      if (showCompanions) {
        const compKey = `${view.activeLanes.join(',')}|${primaryIntelLane ?? ''}|${companions
          .map(
            (c) =>
              `${c.heroId}:${c.name}:${c.accentHex}:${c.assignedLane}:${c.alive ? (c.hpPct <= 55 ? `H${c.hpPct}` : 'OK') : `D${c.respawnSec}`}`,
          )
          .join('|')}`;
        if (compKey !== this.lastCompanionsKey) {
          this.lastCompanionsKey = compKey;
          this.renderCompanions(companions, view.activeLanes, primaryIntelLane);
        }
      }
    }
  }

  setTowerRepairProfile(cost: number, heal: number): void {
    if (this.destroyed) {
      return;
    }
    const nextCost =
      Number.isFinite(cost) && cost > 0 ? Math.round(cost) : CAMP_TOWER_REPAIR_COST;
    const nextHeal =
      Number.isFinite(heal) && heal > 0 ? Math.round(heal) : CAMP_TOWER_REPAIR_HEAL;
    if (nextCost === this.repairCost && nextHeal === this.repairHeal) {
      return;
    }
    this.repairCost = nextCost;
    this.repairHeal = nextHeal;
    this.worksLegendEl.textContent = this.formatWorksLegendText();
    this.repairAllBtn.title = this.formatRepairAllTitle();
    this.lastWorksPreCount = -1;
    this.lastWorksKey = '';
  }

  setWaveInterestMult(mult: number): void {
    if (this.destroyed) {
      return;
    }
    const next = Number.isFinite(mult) && mult > 0 ? mult : 1;
    if (next === this.waveInterestMult) {
      return;
    }
    this.waveInterestMult = next;
    this.shopStateSynced = false;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.open = false;
    this.pointerDownOnBackdrop = false;
    this.shopHandle.destroy();

    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners.length = 0;
    this.worksLaneCountEls.clear();
    this.worksCardRefs.clear();
    this.companionRowRefs.clear();
    this.currentRepairAllIds = [];
    this.backdrop.remove();

    activeCampCount = Math.max(0, activeCampCount - 1);
    if (activeCampCount === 0 && typeof document !== 'undefined') {
      const styleEl = document.getElementById(CAMP_STYLE_ID);
      if (styleEl) {
        styleEl.remove();
      }
    }
  }

  private formatWorksLegendText(): string {
    const shieldTag = this.hasFortifyCraft ? `+${DOCTRINE_PARAMS.fortifyRepairShield}盾` : '';
    return `修缮 ${this.repairCost}g(+${this.repairHeal}${shieldTag}) · 加固 120/240g · 重建 ${CAMP_TOWER_REBUILD_COST}g(2波)`;
  }

  private formatRepairAllTitle(): string {
    return this.hasFortifyCraft
      ? `按最残优先一键修缮（每塔 ${this.repairCost}g：+${this.repairHeal}生命 +${DOCTRINE_PARAMS.fortifyRepairShield}盾）`
      : `按最残优先一键修缮（每塔 ${this.repairCost}g：+${this.repairHeal}生命）`;
  }

  private computeWorksKey(vm: TowerWorksViewModel): string {
    const parts: string[] = [
      `${vm.phase}|${vm.gold}|${vm.livingCount}/${vm.totalCount}|f${vm.fortifiedCount}|fc${vm.hasFortifyCraft ? 1 : 0}|d${vm.damagedCount}|r${vm.ruinedCount}|b${vm.rebuildingCount}|all:${vm.repairAllTowerIds.join(',')}`,
    ];
    for (let l = 0; l < vm.lanes.length; l++) {
      const grp = vm.lanes[l];
      for (let t = 0; t < grp.towers.length; t++) {
        const c = grp.towers[t];
        parts.push(
          `${c.towerId}:${c.status}:${c.hp}/${c.maxHp}:s${c.shield}(${c.shieldPct}):L${c.level}:W${c.wavesLeft}:${c.canRepair ? 1 : 0}${c.canUpgrade ? 1 : 0}${c.canRebuild ? 1 : 0}`,
        );
      }
    }
    return parts.join(';');
  }

  private rebuildTowerWorksDom(vm: TowerWorksViewModel): void {
    this.worksLaneCountEls.clear();
    this.worksCardRefs.clear();
    this.worksScrollEl.textContent = '';

    for (let l = 0; l < vm.lanes.length; l++) {
      const grp = vm.lanes[l];
      const section = document.createElement('section');
      section.className = 'bl-camp-lane-group';

      const header = document.createElement('div');
      header.className = 'bl-camp-lane-header';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = `${grp.label}防线`;
      const countSpan = document.createElement('span');
      header.append(labelSpan, countSpan);
      section.append(header);
      this.worksLaneCountEls.set(grp.lane, countSpan);

      for (let t = 0; t < grp.towers.length; t++) {
        const c = grp.towers[t];
        const cardEl = document.createElement('div');
        cardEl.className = 'bl-camp-tower-card';
        cardEl.dataset.testid = `camp-tower-${c.lane}-${c.tier}`;

        const topRow = document.createElement('div');
        topRow.className = 'bl-camp-tower-top';
        const nameWrap = document.createElement('span');
        nameWrap.className = 'bl-camp-tower-name-wrap';
        const nameEl = document.createElement('span');
        nameEl.textContent = c.name;
        const pillEl = document.createElement('span');
        nameWrap.append(nameEl, pillEl);
        const hpTextEl = document.createElement('span');
        hpTextEl.className = 'bl-camp-tower-hp-text';
        topRow.append(nameWrap, hpTextEl);

        const barTrack = document.createElement('div');
        barTrack.className = 'bl-camp-bar-track';
        const barFillEl = document.createElement('div');
        barFillEl.className = 'bl-camp-bar-fill';
        const barShieldEl = document.createElement('div');
        barShieldEl.className = 'bl-camp-bar-shield is-hidden';
        barTrack.append(barFillEl, barShieldEl);

        const actionsEl = document.createElement('div');
        actionsEl.className = 'bl-camp-tower-actions';

        const repairBtn = document.createElement('button');
        repairBtn.type = 'button';
        repairBtn.className = 'bl-camp-mini-btn';
        repairBtn.dataset.worksAction = 'repair';
        repairBtn.dataset.towerId = String(c.towerId);

        const upgradeBtn = document.createElement('button');
        upgradeBtn.type = 'button';
        upgradeBtn.className = 'bl-camp-mini-btn';
        upgradeBtn.dataset.worksAction = 'upgrade';
        upgradeBtn.dataset.towerId = String(c.towerId);

        const rebuildBtn = document.createElement('button');
        rebuildBtn.type = 'button';
        rebuildBtn.className = 'bl-camp-mini-btn is-rebuild';
        rebuildBtn.dataset.worksAction = 'rebuild';
        rebuildBtn.dataset.towerId = String(c.towerId);

        actionsEl.append(repairBtn, upgradeBtn, rebuildBtn);

        const buildNoteEl = document.createElement('div');
        buildNoteEl.className = 'bl-camp-build-note is-hidden';

        cardEl.append(topRow, barTrack, actionsEl, buildNoteEl);
        section.append(cardEl);

        this.worksCardRefs.set(c.towerId, {
          cardEl,
          nameEl,
          pillEl,
          hpTextEl,
          barFillEl,
          barShieldEl,
          actionsEl,
          repairBtn,
          upgradeBtn,
          rebuildBtn,
          buildNoteEl,
        });
      }

      this.worksScrollEl.append(section);
    }
  }

  private renderTowerWorks(vm: TowerWorksViewModel): void {
    this.hasFortifyCraft = vm.hasFortifyCraft;
    this.worksLegendEl.textContent = this.formatWorksLegendText();

    const summaryParts: string[] = [`存活 ${vm.livingCount}/${vm.totalCount}`];
    if (vm.rebuildingCount > 0) summaryParts.push(`施工 ${vm.rebuildingCount}`);
    if (vm.ruinedCount > 0) summaryParts.push(`待建 ${vm.ruinedCount}`);
    if (vm.fortifiedCount > 0) summaryParts.push(`加固 ${vm.fortifiedCount}座`);
    const summaryText = summaryParts.join(' · ');
    this.worksSummaryEl.textContent = summaryText;
    this.worksSummaryEl.title = summaryText;

    this.currentRepairAllIds = [...vm.repairAllTowerIds];
    this.repairAllBtn.title = this.formatRepairAllTitle();
    const showBatchRepair = vm.damagedCount > 0 && (vm.phase === 'prep' || vm.phase === 'wave');
    this.worksBatchRowEl.classList.toggle('is-hidden', !showBatchRepair);
    if (showBatchRepair) {
      this.worksBatchNoteEl.textContent = `待修残塔 ${vm.damagedCount} 座`;
      const affordableCount = vm.repairAllTowerIds.length;
      if (affordableCount <= 0) {
        this.repairAllBtn.disabled = true;
        this.repairAllBtn.textContent = `金币不足 (需 ${this.repairCost}g)`;
      } else if (affordableCount >= vm.damagedCount) {
        this.repairAllBtn.disabled = false;
        this.repairAllBtn.textContent =
          vm.damagedCount === 1
            ? `一键修残塔 ${vm.repairAllTotalCost}g`
            : `一键全修 ${affordableCount} 塔 (${vm.repairAllTotalCost}g)`;
      } else {
        this.repairAllBtn.disabled = false;
        this.repairAllBtn.textContent = `先修最残 ${affordableCount}/${vm.damagedCount} 塔 (${vm.repairAllTotalCost}g)`;
      }
    }

    // Only rebuild Tower Works DOM when lane/tower structure changes so mid-wave gold/HP ticks
    // update buttons in place and never detach a pressed button between mousedown and mouseup.
    const structureKey = vm.lanes
      .map((grp) => `${grp.lane}:${grp.towers.map((c) => `${c.towerId}-${c.tier}`).join(',')}`)
      .join(';');
    if (structureKey !== this.lastWorksStructureKey) {
      this.lastWorksStructureKey = structureKey;
      this.rebuildTowerWorksDom(vm);
    }

    for (let l = 0; l < vm.lanes.length; l++) {
      const grp = vm.lanes[l];
      let aliveInLane = 0;
      for (let t = 0; t < grp.towers.length; t++) {
        const c = grp.towers[t];
        if (c.status === 'alive') {
          aliveInLane += 1;
        }
        const ref = this.worksCardRefs.get(c.towerId);
        if (!ref) {
          continue;
        }
        ref.nameEl.textContent = c.name;
        ref.cardEl.classList.toggle('is-lv2', c.status === 'alive' && c.level === 2);
        ref.cardEl.classList.toggle('is-lv3', c.status === 'alive' && c.level >= 3);
        ref.cardEl.classList.toggle('is-building', c.status === 'rebuilding');
        ref.cardEl.classList.toggle('is-ruined', c.status === 'ruined');

        if (c.status === 'alive') {
          ref.pillEl.className =
            c.level >= 3
              ? 'bl-camp-lv-pill is-lv3'
              : c.level === 2
                ? 'bl-camp-lv-pill is-lv2'
                : 'bl-camp-lv-pill';
          ref.pillEl.textContent = `Lv.${c.level}`;
          ref.hpTextEl.textContent =
            c.shield > 0 ? `${c.hp} (+${c.shield}) / ${c.maxHp}` : `${c.hp} / ${c.maxHp}`;
          ref.barFillEl.className =
            c.hpPct <= 30
              ? 'bl-camp-bar-fill is-low'
              : c.hpPct <= 60
                ? 'bl-camp-bar-fill is-warn'
                : 'bl-camp-bar-fill';
          ref.barFillEl.style.width = `${c.hpPct}%`;

          const showShield = c.shieldPct > 0;
          ref.barShieldEl.classList.toggle('is-hidden', !showShield);
          if (showShield) {
            const shieldLeft = Math.max(0, Math.min(c.hpPct, 100 - c.shieldPct));
            ref.barShieldEl.style.left = `${shieldLeft}%`;
            ref.barShieldEl.style.width = `${c.shieldPct}%`;
          } else {
            ref.barShieldEl.style.left = '0%';
            ref.barShieldEl.style.width = '0%';
          }

          ref.actionsEl.classList.remove('is-hidden');
          ref.repairBtn.classList.remove('is-hidden');
          ref.repairBtn.disabled = !c.canRepair;
          ref.repairBtn.textContent = c.hp >= c.maxHp ? '满血' : `修缮 ${c.repairCost}g`;
          const shieldTitleNote = vm.hasFortifyCraft
            ? ` +${DOCTRINE_PARAMS.fortifyRepairShield}盾`
            : '';
          ref.repairBtn.title =
            c.hp >= c.maxHp
              ? `满血无需修缮（修缮 ${c.repairCost}g：+${this.repairHeal}生命${shieldTitleNote}）`
              : vm.hasFortifyCraft
                ? `修缮 ${c.repairCost}g：回复 +${this.repairHeal} 生命 +${DOCTRINE_PARAMS.fortifyRepairShield}盾（${FORTIFY_REPAIR_SHIELD_SEC}s 紧急加固）`
                : `修缮 ${c.repairCost}g：回复 +${this.repairHeal} 生命`;

          ref.upgradeBtn.classList.remove('is-hidden');
          ref.upgradeBtn.disabled = !c.canUpgrade;
          ref.upgradeBtn.textContent =
            c.upgradeCost !== null ? `加固 Lv.${c.level + 1} (${c.upgradeCost}g)` : '已满级';

          ref.rebuildBtn.classList.add('is-hidden');
          ref.buildNoteEl.classList.add('is-hidden');
        } else if (c.status === 'rebuilding') {
          ref.pillEl.className = 'bl-camp-state-pill is-building';
          ref.pillEl.textContent = `施工中 · 余${c.wavesLeft}波`;
          ref.hpTextEl.textContent = `${c.buildPct}%`;
          ref.barFillEl.className = 'bl-camp-bar-fill is-building';
          ref.barFillEl.style.width = `${c.buildPct}%`;
          ref.barShieldEl.classList.add('is-hidden');
          ref.barShieldEl.style.left = '0%';
          ref.barShieldEl.style.width = '0%';

          ref.actionsEl.classList.add('is-hidden');
          ref.buildNoteEl.classList.remove('is-hidden');
          ref.buildNoteEl.textContent = `已投入 ${c.rebuildCost}g · 再守 ${c.wavesLeft} 波自动满血完工`;
        } else {
          ref.pillEl.className = 'bl-camp-state-pill is-ruined';
          ref.pillEl.textContent = '已摧毁';
          ref.hpTextEl.textContent = `0 / ${c.maxHp}`;
          ref.barFillEl.className = 'bl-camp-bar-fill';
          ref.barFillEl.style.width = '0%';
          ref.barShieldEl.classList.add('is-hidden');
          ref.barShieldEl.style.left = '0%';
          ref.barShieldEl.style.width = '0%';

          ref.actionsEl.classList.remove('is-hidden');
          ref.repairBtn.classList.add('is-hidden');
          ref.upgradeBtn.classList.add('is-hidden');
          ref.rebuildBtn.classList.remove('is-hidden');
          ref.rebuildBtn.disabled = !c.canRebuild;
          ref.rebuildBtn.textContent =
            vm.phase === 'prep'
              ? `开工重建 ${c.rebuildCost}g（2波完工）`
              : `备战期可重建 ${c.rebuildCost}g`;
          ref.buildNoteEl.classList.add('is-hidden');
        }
      }

      const countEl = this.worksLaneCountEls.get(grp.lane);
      if (countEl) {
        countEl.textContent = `${aliveInLane} / ${grp.towers.length}`;
      }
    }
  }

  private rebuildCompanionsDom(
    companions: readonly CompanionLaneRowViewModel[],
    activeLanes: readonly LaneId[],
  ): void {
    this.companionRowRefs.clear();
    this.companionsListEl.textContent = '';

    for (let i = 0; i < companions.length; i++) {
      const c = companions[i];
      const row = document.createElement('div');
      row.className = 'bl-camp-companion-row';

      const nameWrap = document.createElement('span');
      nameWrap.className = 'bl-camp-companion-name';
      const dotEl = document.createElement('span');
      dotEl.className = 'bl-camp-companion-dot';
      dotEl.style.background = c.accentHex;
      const labelEl = document.createElement('span');
      labelEl.className = 'bl-camp-companion-label';
      nameWrap.append(dotEl, labelEl);

      const switchWrap = document.createElement('span');
      switchWrap.className = 'bl-camp-lane-switch';
      const laneBtns = new Map<LaneId, HTMLButtonElement>();
      for (let l = 0; l < activeLanes.length; l++) {
        const lane = activeLanes[l];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bl-camp-lane-btn';
        btn.dataset.compHero = String(c.heroId);
        btn.dataset.compLane = lane;
        btn.textContent = LANE_LABELS[lane];
        switchWrap.append(btn);
        laneBtns.set(lane, btn);
      }

      row.append(nameWrap, switchWrap);
      this.companionsListEl.append(row);
      this.companionRowRefs.set(c.heroId, { dotEl, labelEl, laneBtns });
    }
  }

  private renderCampWaveIntel(intel: UpcomingWaveIntel | null): void {
    if (!intel) {
      if (this.lastIntelKey !== 'hidden') {
        this.lastIntelKey = 'hidden';
        this.campIntelEl.classList.add('is-hidden');
        this.campIntelEl.classList.remove('is-boss-wave');
      }
      return;
    }

    const topThreats = intel.threats.slice(0, 3);
    const threatText = topThreats.map((t) => t.label).join(' · ');
    const key = `${intel.wave}|${intel.mapId}|${intel.primaryLane}|${intel.boss?.id ?? ''}|${intel.beast ? `${intel.beast.id}:${intel.beast.lairName}` : ''}|${intel.altarContestActive ? 1 : 0}|${threatText}`;
    if (key === this.lastIntelKey) {
      return;
    }
    this.lastIntelKey = key;

    this.campIntelEl.classList.remove('is-hidden');
    this.campIntelEl.classList.toggle('is-boss-wave', intel.boss !== null);

    const primaryVerb = intel.mapId === 'twin_altar' ? '主压' : '主攻';
    this.campIntelPrimaryEl.textContent = `第 ${intel.wave} 波${primaryVerb}：${LANE_LABELS[intel.primaryLane]}`;

    if (intel.boss) {
      this.campIntelBossEl.classList.remove('is-hidden');
      this.campIntelBossEl.textContent = `首领·${intel.boss.name}`;
      this.campIntelBossEl.title = `${intel.boss.name}（${intel.boss.title}）将沿${LANE_LABELS[intel.boss.lane]}强推`;
    } else {
      this.campIntelBossEl.classList.add('is-hidden');
    }

    if (intel.beast) {
      this.campIntelBeastEl.classList.remove('is-hidden');
      this.campIntelBeastEl.textContent = `巨兽·${intel.beast.name}`;
      this.campIntelBeastEl.title = `${intel.beast.name}将在${intel.beast.lairName}苏醒`;
    } else {
      this.campIntelBeastEl.classList.add('is-hidden');
    }

    if (intel.altarContestActive) {
      this.campIntelAltarEl.classList.remove('is-hidden');
      this.campIntelAltarEl.textContent = '星坛开争';
      this.campIntelAltarEl.title = intel.altarDoubleWave
        ? '中央星渊古坛双轮夺点突袭'
        : '中央星渊古坛开启争夺';
    } else {
      this.campIntelAltarEl.classList.add('is-hidden');
    }

    this.campIntelThreatsEl.textContent = threatText ? `关键威胁：${threatText}` : '';
    this.campIntelThreatsEl.title = topThreats.map((t) => `${t.label}：${t.hint}`).join(' / ');
  }

  private renderCompanions(
    companions: readonly CompanionLaneRowViewModel[],
    activeLanes: readonly LaneId[],
    primaryIntelLane: LaneId | null,
  ): void {
    // [R7-BUG-13] Update companion rows in place so mid-click death/respawn never detaches lane buttons
    const structureKey = `${activeLanes.join(',')}|${companions.map((c) => c.heroId).join(',')}`;
    if (structureKey !== this.lastCompanionsStructureKey) {
      this.lastCompanionsStructureKey = structureKey;
      this.rebuildCompanionsDom(companions, activeLanes);
    }
    for (let i = 0; i < companions.length; i++) {
      const c = companions[i];
      const ref = this.companionRowRefs.get(c.heroId);
      if (!ref) {
        continue;
      }
      const isLowHp = c.alive && c.hpPct <= 35;
      ref.dotEl.style.background = c.accentHex;
      ref.dotEl.style.opacity = c.alive ? '1' : '0.45';
      ref.labelEl.classList.toggle('is-low-hp', isLowHp);
      ref.labelEl.classList.toggle('is-dead', !c.alive);
      if (!c.alive) {
        ref.labelEl.textContent =
          c.respawnSec > 0 ? `${c.name}（重聚 ${c.respawnSec}s）` : `${c.name}（重聚中）`;
      } else if (c.hpPct <= 55) {
        ref.labelEl.textContent = `${c.name} · ${c.hpPct}%`;
      } else {
        ref.labelEl.textContent = c.name;
      }
      for (const [lane, btn] of ref.laneBtns) {
        const isPrimary = primaryIntelLane === lane;
        btn.classList.toggle('is-active', c.assignedLane === lane);
        btn.classList.toggle('is-primary-intel', isPrimary);
        btn.textContent = isPrimary ? `${LANE_LABELS[lane]}★` : LANE_LABELS[lane];
        btn.title = isPrimary
          ? `下一波主攻路（${LANE_LABELS[lane]}）`
          : `派遣随从防守${LANE_LABELS[lane]}`;
      }
    }
  }

  private handleWorksClick(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return;
    }
    const btn = target.closest<HTMLButtonElement>('button[data-works-action]');
    if (!btn || btn.disabled) {
      return;
    }
    btn.blur();
    const towerId = Number(btn.dataset.towerId);
    if (!Number.isInteger(towerId) || towerId <= 0) {
      return;
    }
    const action = btn.dataset.worksAction;
    if (action === 'repair') {
      this.callbacks.onRepairTower(towerId);
    } else if (action === 'upgrade') {
      this.callbacks.onUpgradeTower(towerId);
    } else if (action === 'rebuild') {
      this.callbacks.onRebuildTower(towerId);
    }
  }

  private handleCompanionClick(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return;
    }
    const btn = target.closest<HTMLButtonElement>('button[data-comp-hero]');
    if (!btn) {
      return;
    }
    btn.blur();
    const heroId = Number(btn.dataset.compHero);
    const lane = btn.dataset.compLane as LaneId | undefined;
    if (!Number.isInteger(heroId) || heroId <= 0) {
      return;
    }
    if (lane === 'left' || lane === 'mid' || lane === 'right') {
      this.callbacks.onAssignCompanionLane(heroId, lane);
    }
  }

  private ensureStylesInjected(): void {
    activeCampCount += 1;
    if (typeof document === 'undefined') {
      return;
    }
    if (!document.getElementById(CAMP_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = CAMP_STYLE_ID;
      style.textContent = CAMP_CSS;
      document.head.append(style);
    }
  }

  private bindListener<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void {
    el.addEventListener(type, handler);
    this.cleanupListeners.push(() => {
      el.removeEventListener(type, handler);
    });
  }

  private swallowInputEvents(el: HTMLElement): void {
    const stop = (ev: Event) => {
      ev.stopPropagation();
    };
    this.bindListener(el, 'pointerdown', stop);
    this.bindListener(el, 'mousedown', stop);
    this.bindListener(el, 'wheel', stop);
  }
}
