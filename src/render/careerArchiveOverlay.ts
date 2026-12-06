import { HERO_LIST, HERO_MAP } from '../data/heroes.ts';
import type {
  BattlefieldMapId,
  BattlefieldMutatorId,
  CanonicalHeroId,
} from '../sim/contracts.ts';
import { getDifficultyConfig, type GameDifficulty } from '../sim/core/difficulty.ts';
import { getDoctrineConfig, isBattlefieldDoctrineId } from '../sim/core/doctrine.ts';
import { formatCompactStat } from '../sim/core/matchSummary.ts';
import { DEFAULT_MUTATOR, getMutatorConfig } from '../sim/core/mutator.ts';
import {
  MILESTONE_BADGES,
  makeHeroMapKey,
  type CareerProfile,
  type DailyChallengeRecord,
  type HeroCareerStats,
  type HeroMapProgress,
  type MilestoneBadgeId,
  type RecentRunRecord,
} from '../sim/core/persistence.ts';
import { ALL_MAP_IDS, getBattlefieldMapConfig } from '../sim/lanes/map.ts';

export interface LoadArchivedSeedPayload {
  readonly seed: number;
  readonly mapId: BattlefieldMapId;
  readonly difficulty: GameDifficulty;
  readonly mutator?: BattlefieldMutatorId;
  readonly dailyDateKey: string | null;
}

export interface CareerArchiveCallbacks {
  readonly onLoadRunSeed: (payload: LoadArchivedSeedPayload) => void;
  readonly onClose?: () => void;
}

export interface CareerArchiveOptions {
  readonly container?: HTMLElement | null;
}

export type ArchiveRunsFilter = 'all' | 'victory' | 'three_lane' | 'twin_altar';

export function filterArchivedRuns(
  runs: readonly RecentRunRecord[],
  filter: ArchiveRunsFilter,
  heroId: string | null = null,
): readonly RecentRunRecord[] {
  const out: RecentRunRecord[] = [];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (heroId !== null && r.mainHeroId !== heroId) {
      continue;
    }
    if (filter === 'victory' && !r.victory) {
      continue;
    }
    if (filter === 'three_lane' && r.mapId !== 'three_lane') {
      continue;
    }
    if (filter === 'twin_altar' && r.mapId !== 'twin_altar') {
      continue;
    }
    out.push(r);
  }
  return out;
}

interface HeroDisplayMeta {
  readonly name: string;
  readonly accentHex: string;
}

const STYLE_ELEMENT_ID = 'beaconlanes-career-archive-style';
let activeArchiveCount = 0;

const ARCHIVE_CSS = `
.bl-arch-backdrop {
  position: fixed;
  inset: 0;
  z-index: 35;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 14px;
  background: rgba(5, 9, 22, 0.86);
  pointer-events: auto;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #e8effc;
}
.bl-arch-backdrop.is-open {
  display: flex;
}
.bl-arch-card {
  width: min(880px, calc(100vw - 28px));
  max-height: calc(100vh - 28px);
  overflow-y: auto;
  padding: 16px 20px 15px;
  border-radius: 12px;
  border: 1px solid rgba(242, 184, 75, 0.62);
  background:
    radial-gradient(ellipse at 50% 0%, rgba(242, 184, 75, 0.14) 0%, rgba(12, 18, 40, 0) 54%),
    linear-gradient(180deg, rgba(16, 23, 49, 0.97), rgba(9, 14, 32, 0.98));
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 236, 178, 0.2);
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.bl-arch-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 9px;
  border-bottom: 1px solid rgba(132, 158, 214, 0.22);
}
.bl-arch-head-left {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bl-arch-title {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #ffe399;
}
.bl-arch-sub {
  font-size: 11.5px;
  color: #a9bee6;
}
.bl-arch-kpis {
  display: grid;
  grid-template-columns: repeat(5, minmax(72px, auto));
  gap: 6px;
}
.bl-arch-kpi {
  padding: 5px 9px;
  border-radius: 6px;
  background: rgba(19, 28, 58, 0.84);
  border: 1px solid rgba(242, 184, 75, 0.24);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
}
.bl-arch-kpi-lbl {
  font-size: 10.5px;
  color: #9bb2dc;
}
.bl-arch-kpi-val {
  font-size: 13.5px;
  font-weight: 800;
  color: #fff0c7;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-arch-close {
  cursor: pointer;
  border-radius: 7px;
  border: 1px solid rgba(154, 178, 232, 0.36);
  background: rgba(20, 30, 62, 0.9);
  color: #c6d8f8;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  padding: 6px 11px;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background 120ms ease;
}
.bl-arch-close:hover {
  border-color: #ffd778;
  background: rgba(42, 54, 96, 0.94);
  color: #fff2cc;
}
.bl-arch-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 11px;
  border-radius: 8px;
  background: rgba(12, 19, 42, 0.84);
  border: 1px solid rgba(132, 158, 214, 0.22);
}
.bl-arch-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 800;
  color: #e4eeff;
  letter-spacing: 0.03em;
}
.bl-arch-sec-meta {
  font-size: 11px;
  font-weight: 600;
  color: #9cb2df;
  font-variant-numeric: tabular-nums;
}
.bl-arch-badges-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.bl-arch-badge-card {
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(120, 146, 204, 0.22);
  background: rgba(18, 26, 52, 0.68);
  display: flex;
  align-items: flex-start;
  gap: 7px;
  opacity: 0.68;
}
.bl-arch-badge-card.is-unlocked {
  opacity: 1;
  border-color: rgba(246, 200, 92, 0.68);
  background: linear-gradient(135deg, rgba(64, 48, 16, 0.66), rgba(22, 32, 64, 0.88));
}
.bl-arch-badge-sym {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  flex: 0 0 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  border: 1px solid rgba(120, 146, 204, 0.36);
  background: rgba(10, 16, 36, 0.88);
  color: #8fa6d4;
}
.bl-arch-badge-card.is-unlocked .bl-arch-badge-sym {
  border-color: #f6c85c;
  color: #ffe599;
  box-shadow: 0 0 8px rgba(242, 184, 75, 0.34);
}
.bl-arch-badge-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.bl-arch-badge-name {
  font-size: 11.5px;
  font-weight: 800;
  color: #d6e4ff;
}
.bl-arch-badge-card.is-unlocked .bl-arch-badge-name {
  color: #ffeaad;
}
.bl-arch-badge-desc {
  font-size: 10.5px;
  line-height: 1.3;
  color: #9cb2df;
}
.bl-arch-body {
  display: grid;
  grid-template-columns: minmax(276px, 0.92fr) minmax(0, 1.28fr);
  gap: 10px;
}
.bl-arch-body > .bl-arch-section {
  min-width: 0;
}
.bl-arch-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 224px;
  overflow-y: auto;
}
.bl-arch-filter-bar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.bl-arch-filter-bar.is-hidden {
  display: none;
}
.bl-arch-filter-btn {
  cursor: pointer;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(132, 158, 214, 0.34);
  background: rgba(16, 24, 50, 0.86);
  color: #a9bee6;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.45;
  white-space: nowrap;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.bl-arch-filter-btn:hover {
  border-color: rgba(242, 184, 75, 0.65);
  color: #ffe8a8;
}
.bl-arch-filter-btn.is-active {
  border-color: rgba(246, 200, 92, 0.85);
  background: rgba(68, 52, 20, 0.88);
  color: #fff0b8;
}
.bl-arch-filter-btn.is-hero-clear {
  border-color: rgba(110, 224, 196, 0.68);
  background: rgba(16, 56, 52, 0.82);
  color: #9bf7df;
}
.bl-arch-filter-btn.is-hidden {
  display: none;
}
.bl-arch-empty {
  padding: 18px 12px;
  border-radius: 7px;
  border: 1px dashed rgba(132, 158, 214, 0.26);
  background: rgba(15, 22, 46, 0.54);
  font-size: 12px;
  line-height: 1.5;
  color: #96aed8;
  text-align: center;
}
.bl-arch-hero-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 6px;
  background: rgba(19, 28, 58, 0.78);
  border: 1px solid rgba(132, 158, 214, 0.2);
  font-family: inherit;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}
.bl-arch-hero-row:hover {
  border-color: rgba(242, 184, 75, 0.56);
  background: rgba(26, 38, 74, 0.88);
}
.bl-arch-hero-row.is-selected {
  border-color: rgba(246, 200, 92, 0.88);
  background: rgba(56, 44, 18, 0.82);
}
.bl-arch-hero-ident {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  white-space: nowrap;
}
.bl-arch-hero-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.bl-arch-hero-name {
  font-weight: 800;
  color: #f0f5ff;
  white-space: nowrap;
}
.bl-arch-hero-stats {
  color: #b8ccf0;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-arch-run-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  background: rgba(19, 28, 58, 0.8);
  border: 1px solid rgba(132, 158, 214, 0.22);
  font-size: 11.5px;
}
.bl-arch-run-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  flex-wrap: nowrap;
}
.bl-arch-run-tag {
  font-size: 10.5px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid rgba(240, 122, 144, 0.55);
  background: rgba(112, 26, 46, 0.48);
  color: #ffb4c2;
  white-space: nowrap;
  flex-shrink: 0;
}
.bl-arch-run-tag.is-win {
  border-color: rgba(61, 224, 154, 0.68);
  background: rgba(20, 74, 56, 0.62);
  color: #8bf7c7;
}
.bl-arch-run-info {
  color: #d6e4ff;
  font-weight: 600;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-arch-run-seed {
  font-size: 11px;
  color: #95add8;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-arch-run-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.bl-arch-load-btn {
  cursor: pointer;
  border-radius: 5px;
  border: 1px solid rgba(242, 184, 75, 0.58);
  background: rgba(46, 38, 18, 0.82);
  color: #ffe399;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  white-space: nowrap;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.bl-arch-load-btn:hover {
  border-color: #ffe8ad;
  background: rgba(142, 98, 28, 0.86);
  color: #fff8e2;
}
.bl-arch-matrix-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}
.bl-arch-matrix-col {
  padding: 5px 6px;
  border-radius: 7px;
  border: 1px solid rgba(132, 158, 214, 0.22);
  background: rgba(18, 26, 52, 0.72);
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}
.bl-arch-matrix-col:hover {
  border-color: rgba(242, 184, 75, 0.55);
}
.bl-arch-matrix-col.is-selected {
  border-color: rgba(246, 200, 92, 0.9);
  background: rgba(52, 42, 18, 0.82);
}
.bl-arch-matrix-hero {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 800;
  color: #eef4ff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-arch-matrix-cells {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bl-arch-matrix-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
  padding: 2px 5px;
  border-radius: 4px;
  border: 1px solid rgba(120, 146, 204, 0.2);
  background: rgba(11, 17, 36, 0.78);
  font-size: 10px;
  font-weight: 700;
  color: #7c93bf;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-arch-matrix-cell.is-attempted {
  border-color: rgba(110, 168, 240, 0.48);
  background: rgba(20, 36, 68, 0.82);
  color: #b8d6ff;
}
.bl-arch-matrix-cell.is-cleared {
  border-color: rgba(61, 224, 154, 0.72);
  background: rgba(16, 64, 52, 0.72);
  color: #96fad0;
}
.bl-arch-matrix-cell.is-hard {
  border-color: rgba(246, 200, 92, 0.88);
  background: linear-gradient(135deg, rgba(84, 58, 16, 0.82), rgba(38, 48, 86, 0.88));
  color: #ffe89e;
  box-shadow: 0 0 8px rgba(242, 184, 75, 0.25);
}
`;

export function getCareerHeroMeta(heroId: string): HeroDisplayMeta {
  if (Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    const def = HERO_MAP[heroId as CanonicalHeroId];
    return {
      name: def.name,
      accentHex: def.signatureColor.toLowerCase(),
    };
  }
  return { name: heroId, accentHex: '#8bb4ff' };
}

function getHeroMeta(heroId: string): HeroDisplayMeta {
  return getCareerHeroMeta(heroId);
}

export class CareerArchiveOverlay {
  private readonly callbacks: CareerArchiveCallbacks;
  private readonly backdropEl: HTMLDivElement;
  private readonly kpiRunsEl: HTMLDivElement;
  private readonly kpiWinsEl: HTMLDivElement;
  private readonly kpiBestWaveEl: HTMLDivElement;
  private readonly kpiKillsEl: HTMLDivElement;
  private readonly kpiBeastsEl: HTMLDivElement;
  private readonly badgesCountEl: HTMLSpanElement;
  private readonly badgesGridEl: HTMLDivElement;
  private readonly matrixCountEl: HTMLSpanElement;
  private readonly matrixGridEl: HTMLDivElement;
  private readonly heroesListEl: HTMLDivElement;
  private readonly runsListEl: HTMLDivElement;
  private readonly runsMetaEl: HTMLSpanElement;
  private readonly runsFilterBarEl: HTMLDivElement;
  private readonly runsFilterBtns: Record<ArchiveRunsFilter, HTMLButtonElement>;
  private readonly heroFilterClearBtn: HTMLButtonElement;
  private readonly cleanupListeners: Array<() => void> = [];

  private currentProfile: CareerProfile | null = null;
  private runsFilter: ArchiveRunsFilter = 'all';
  private selectedHeroId: string | null = null;
  private open = false;
  private pointerDownOnBackdrop = false;
  private destroyed = false;

  constructor(callbacks: CareerArchiveCallbacks, options: CareerArchiveOptions = {}) {
    this.callbacks = callbacks;
    this.ensureStylesInjected();

    const host = options.container ?? document.body;

    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'bl-arch-backdrop';
    this.backdropEl.dataset.testid = 'career-archive-backdrop';
    this.backdropEl.setAttribute('role', 'dialog');
    this.backdropEl.setAttribute('aria-modal', 'true');
    this.backdropEl.setAttribute('aria-label', '守垣生涯档案');

    this.bindListener(this.backdropEl, 'pointerdown', (ev) => {
      const button = (ev as { button?: unknown }).button;
      const isPrimaryButton = button === undefined || button === 0;
      this.pointerDownOnBackdrop = isPrimaryButton && ev.target === this.backdropEl;
    });
    this.bindListener(this.backdropEl, 'pointerup', (ev) => {
      if (ev.target !== this.backdropEl) {
        this.pointerDownOnBackdrop = false;
      }
    });
    this.bindListener(this.backdropEl, 'pointercancel', () => {
      this.pointerDownOnBackdrop = false;
    });
    this.bindListener(this.backdropEl, 'click', (ev) => {
      const shouldClose = this.pointerDownOnBackdrop && ev.target === this.backdropEl && this.open;
      this.pointerDownOnBackdrop = false;
      if (shouldClose) {
        this.close();
      }
    });

    const card = document.createElement('div');
    card.className = 'bl-arch-card';
    card.dataset.testid = 'career-archive-card';

    // Header
    const head = document.createElement('div');
    head.className = 'bl-arch-head';

    const headLeft = document.createElement('div');
    headLeft.className = 'bl-arch-head-left';
    const titleEl = document.createElement('div');
    titleEl.className = 'bl-arch-title';
    titleEl.textContent = '守垣生涯档案';
    const subEl = document.createElement('div');
    subEl.className = 'bl-arch-sub';
    subEl.textContent = '本地永久留档 · 里程碑勋章、英雄战绩与历史种子复盘';
    headLeft.append(titleEl, subEl);

    const kpis = document.createElement('div');
    kpis.className = 'bl-arch-kpis';
    this.kpiRunsEl = this.createKpi(kpis, '总出征');
    this.kpiWinsEl = this.createKpi(kpis, '胜场 / 胜率');
    this.kpiBestWaveEl = this.createKpi(kpis, '最高波次');
    this.kpiKillsEl = this.createKpi(kpis, '累计击杀');
    this.kpiBeastsEl = this.createKpi(kpis, '猎杀巨兽');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'bl-arch-close';
    closeBtn.dataset.testid = 'career-archive-close';
    closeBtn.textContent = '关闭 Esc';
    this.bindListener(closeBtn, 'click', () => {
      closeBtn.blur();
      this.close();
    });

    head.append(headLeft, kpis, closeBtn);

    // Badges section
    const badgesSec = document.createElement('div');
    badgesSec.className = 'bl-arch-section';
    badgesSec.dataset.testid = 'career-archive-badges';
    const badgesHead = document.createElement('div');
    badgesHead.className = 'bl-arch-sec-head';
    const badgesTitle = document.createElement('span');
    badgesTitle.textContent = '里程碑勋章';
    this.badgesCountEl = document.createElement('span');
    this.badgesCountEl.className = 'bl-arch-sec-meta';
    badgesHead.append(badgesTitle, this.badgesCountEl);
    this.badgesGridEl = document.createElement('div');
    this.badgesGridEl.className = 'bl-arch-badges-grid';
    badgesSec.append(badgesHead, this.badgesGridEl);

    // Hero x Map Completion Matrix (dynamically covers all canonical heroes x 2 maps)
    const matrixSec = document.createElement('div');
    matrixSec.className = 'bl-arch-section';
    matrixSec.dataset.testid = 'career-archive-matrix';
    const matrixHead = document.createElement('div');
    matrixHead.className = 'bl-arch-sec-head';
    const matrixTitle = document.createElement('span');
    matrixTitle.textContent = `双图制霸矩阵（${HERO_LIST.length} 英雄 × ${ALL_MAP_IDS.length} 地图）`;
    this.matrixCountEl = document.createElement('span');
    this.matrixCountEl.className = 'bl-arch-sec-meta';
    this.matrixCountEl.dataset.testid = 'career-matrix-count';
    matrixHead.append(matrixTitle, this.matrixCountEl);
    this.matrixGridEl = document.createElement('div');
    this.matrixGridEl.className = 'bl-arch-matrix-grid';
    matrixSec.append(matrixHead, this.matrixGridEl);

    // Two-column body: Per-Hero Stats | Recent Runs & Daily History
    const body = document.createElement('div');
    body.className = 'bl-arch-body';

    const heroesSec = document.createElement('div');
    heroesSec.className = 'bl-arch-section';
    heroesSec.dataset.testid = 'career-archive-heroes';
    const heroesHead = document.createElement('div');
    heroesHead.className = 'bl-arch-sec-head';
    const heroesTitle = document.createElement('span');
    heroesTitle.textContent = '英雄出征战绩';
    const heroesMeta = document.createElement('span');
    heroesMeta.className = 'bl-arch-sec-meta';
    heroesMeta.textContent = '按场次排序 · 点击筛选战报';
    heroesHead.append(heroesTitle, heroesMeta);
    this.heroesListEl = document.createElement('div');
    this.heroesListEl.className = 'bl-arch-list';
    heroesSec.append(heroesHead, this.heroesListEl);

    const runsSec = document.createElement('div');
    runsSec.className = 'bl-arch-section';
    runsSec.dataset.testid = 'career-archive-runs';
    const runsHead = document.createElement('div');
    runsHead.className = 'bl-arch-sec-head';
    const runsTitle = document.createElement('span');
    runsTitle.textContent = '近期战报与历史种子';
    this.runsMetaEl = document.createElement('span');
    this.runsMetaEl.className = 'bl-arch-sec-meta';
    this.runsMetaEl.textContent = '点击「载入种子」立刻重开复盘';
    runsHead.append(runsTitle, this.runsMetaEl);

    this.runsFilterBarEl = document.createElement('div');
    this.runsFilterBarEl.className = 'bl-arch-filter-bar is-hidden';
    this.runsFilterBarEl.dataset.testid = 'archive-runs-filters';
    const filterSpecs: ReadonlyArray<{ id: ArchiveRunsFilter; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'victory', label: '仅凯旋' },
      { id: 'three_lane', label: '三路' },
      { id: 'twin_altar', label: '双翼星坛' },
    ];
    const filterBtnsPartial: Partial<Record<ArchiveRunsFilter, HTMLButtonElement>> = {};
    for (let i = 0; i < filterSpecs.length; i++) {
      const spec = filterSpecs[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = spec.id === 'all' ? 'bl-arch-filter-btn is-active' : 'bl-arch-filter-btn';
      btn.dataset.testid = `archive-filter-${spec.id}`;
      btn.textContent = spec.label;
      this.bindListener(btn, 'click', () => {
        btn.blur();
        this.setRunsFilter(spec.id);
      });
      this.runsFilterBarEl.append(btn);
      filterBtnsPartial[spec.id] = btn;
    }
    this.runsFilterBtns = filterBtnsPartial as Record<ArchiveRunsFilter, HTMLButtonElement>;

    this.heroFilterClearBtn = document.createElement('button');
    this.heroFilterClearBtn.type = 'button';
    this.heroFilterClearBtn.className = 'bl-arch-filter-btn is-hero-clear is-hidden';
    this.heroFilterClearBtn.dataset.testid = 'archive-hero-filter-clear';
    this.bindListener(this.heroFilterClearBtn, 'click', () => {
      this.heroFilterClearBtn.blur();
      this.toggleHeroFilter(null);
    });
    this.runsFilterBarEl.append(this.heroFilterClearBtn);

    this.runsListEl = document.createElement('div');
    this.runsListEl.className = 'bl-arch-list';
    runsSec.append(runsHead, this.runsFilterBarEl, this.runsListEl);

    body.append(heroesSec, runsSec);
    card.append(head, badgesSec, matrixSec, body);
    this.backdropEl.append(card);
    host.append(this.backdropEl);

    if (typeof window !== 'undefined') {
      const onKeyDown = (ev: KeyboardEvent): void => {
        if (this.open && ev.code === 'Escape') {
          ev.preventDefault();
          this.close();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      this.cleanupListeners.push(() => {
        window.removeEventListener('keydown', onKeyDown);
      });
    }
  }

  isOpen(): boolean {
    return !this.destroyed && this.open;
  }

  openWithProfile(profile: CareerProfile): void {
    if (this.destroyed) {
      return;
    }
    this.currentProfile = profile;
    this.pointerDownOnBackdrop = false;
    this.runsFilter = 'all';
    this.selectedHeroId = null;
    this.renderProfile(profile);
    this.open = true;
    this.backdropEl.classList.add('is-open');
  }

  private setRunsFilter(filter: ArchiveRunsFilter): void {
    if (this.destroyed || this.runsFilter === filter || !this.currentProfile) {
      return;
    }
    this.runsFilter = filter;
    this.renderRunsSection(this.currentProfile);
  }

  private hasSourceRuns(profile: CareerProfile): boolean {
    if (profile.recentRuns && profile.recentRuns.length > 0) {
      return true;
    }
    return Object.keys(profile.dailyRecords).length > 0;
  }

  private toggleHeroFilter(heroId: string | null): void {
    if (this.destroyed || !this.currentProfile) {
      return;
    }
    if (heroId !== null && !this.hasSourceRuns(this.currentProfile)) {
      return;
    }
    this.selectedHeroId = heroId !== null && this.selectedHeroId === heroId ? null : heroId;
    this.syncSelectedHeroHighlight();
    this.renderRunsSection(this.currentProfile);
  }

  private syncSelectedHeroHighlight(): void {
    const selected = this.selectedHeroId;
    const matrixCols = this.matrixGridEl.children;
    for (let i = 0; i < matrixCols.length; i++) {
      const el = matrixCols[i] as HTMLElement;
      el.classList.toggle('is-selected', selected !== null && el.dataset?.matrixHeroId === selected);
    }
    const heroRows = this.heroesListEl.children;
    for (let i = 0; i < heroRows.length; i++) {
      const el = heroRows[i] as HTMLElement;
      el.classList.toggle('is-selected', selected !== null && el.dataset?.heroId === selected);
    }
  }

  close(): void {
    if (this.destroyed || !this.open) {
      return;
    }
    this.open = false;
    this.pointerDownOnBackdrop = false;
    this.backdropEl.classList.remove('is-open');
    this.callbacks.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.open = false;
    this.pointerDownOnBackdrop = false;
    this.destroyed = true;
    this.currentProfile = null;
    this.selectedHeroId = null;
    this.runsFilter = 'all';

    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners.length = 0;
    this.backdropEl.remove();

    activeArchiveCount = Math.max(0, activeArchiveCount - 1);
    if (activeArchiveCount === 0 && typeof document !== 'undefined') {
      document.getElementById(STYLE_ELEMENT_ID)?.remove();
    }
  }

  private renderProfile(profile: CareerProfile): void {
    const winRate =
      profile.totalRuns > 0 ? Math.round((profile.totalWins / profile.totalRuns) * 100) : 0;
    this.kpiRunsEl.textContent = `${profile.totalRuns} 局`;
    this.kpiWinsEl.textContent =
      profile.totalRuns > 0 ? `${profile.totalWins} 胜 (${winRate}%)` : '0 胜';
    this.kpiBestWaveEl.textContent = profile.bestWave > 0 ? `第 ${profile.bestWave} 波` : '—';
    this.kpiKillsEl.textContent = formatCompactStat(profile.totalKills);
    this.kpiBeastsEl.textContent = `${profile.totalBeastsSlain} 头`;

    // 1. Badges 4x2 grid
    const unlockedSet = new Set<MilestoneBadgeId>(profile.unlockedBadges);
    this.badgesCountEl.textContent = `已解锁 ${unlockedSet.size} / ${MILESTONE_BADGES.length}`;
    this.badgesGridEl.textContent = '';
    for (let i = 0; i < MILESTONE_BADGES.length; i++) {
      const badge = MILESTONE_BADGES[i];
      const unlocked = unlockedSet.has(badge.id);
      const card = document.createElement('div');
      card.className = unlocked ? 'bl-arch-badge-card is-unlocked' : 'bl-arch-badge-card';
      card.dataset.badgeId = badge.id;
      card.dataset.unlocked = unlocked ? '1' : '0';

      const sym = document.createElement('span');
      sym.className = 'bl-arch-badge-sym';
      sym.textContent = badge.symbol;

      const body = document.createElement('div');
      body.className = 'bl-arch-badge-body';
      const nameEl = document.createElement('div');
      nameEl.className = 'bl-arch-badge-name';
      nameEl.textContent = badge.name;
      const descEl = document.createElement('div');
      descEl.className = 'bl-arch-badge-desc';
      descEl.textContent = badge.desc;
      body.append(nameEl, descEl);

      card.append(sym, body);
      this.badgesGridEl.append(card);
    }

    // 1b. Hero x Map completion matrix (all canonical heroes x all maps)
    const heroMapStats: Readonly<Record<string, HeroMapProgress>> = profile.heroMapStats ?? {};
    const totalMatrixCells = HERO_LIST.length * ALL_MAP_IDS.length;
    let clearedCells = 0;
    let hardClearedCells = 0;
    this.matrixGridEl.style.gridTemplateColumns = `repeat(${Math.max(1, HERO_LIST.length)}, minmax(0, 1fr))`;
    this.matrixGridEl.textContent = '';

    for (let h = 0; h < HERO_LIST.length; h++) {
      const heroDef = HERO_LIST[h];
      const meta = getHeroMeta(heroDef.id);
      const col = document.createElement('div');
      col.className =
        this.selectedHeroId === heroDef.id
          ? 'bl-arch-matrix-col is-selected'
          : 'bl-arch-matrix-col';
      col.dataset.matrixHeroId = heroDef.id;
      col.title = `点击按「${heroDef.name}」筛选下方战报`;
      col.addEventListener('click', () => {
        this.toggleHeroFilter(heroDef.id);
      });

      const heroHead = document.createElement('div');
      heroHead.className = 'bl-arch-matrix-hero';
      const dot = document.createElement('span');
      dot.className = 'bl-arch-hero-dot';
      dot.style.background = meta.accentHex;
      const heroName = document.createElement('span');
      heroName.textContent = heroDef.name;
      heroHead.append(dot, heroName);

      const cellsWrap = document.createElement('div');
      cellsWrap.className = 'bl-arch-matrix-cells';

      for (let m = 0; m < ALL_MAP_IDS.length; m++) {
        const mapId = ALL_MAP_IDS[m];
        const mapCfg = getBattlefieldMapConfig(mapId);
        const rec = heroMapStats[makeHeroMapKey(heroDef.id, mapId)];
        const isHard = Boolean(rec && rec.hardWins > 0);
        const isCleared = Boolean(rec && rec.wins > 0);
        const isAttempted = Boolean(rec && rec.runs > 0);
        if (isCleared) clearedCells += 1;
        if (isHard) hardClearedCells += 1;

        const state = isHard
          ? 'hard'
          : isCleared
            ? 'cleared'
            : isAttempted
              ? 'attempted'
              : 'unlit';

        const cell = document.createElement('div');
        cell.className =
          state === 'hard'
            ? 'bl-arch-matrix-cell is-hard'
            : state === 'cleared'
              ? 'bl-arch-matrix-cell is-cleared'
              : state === 'attempted'
                ? 'bl-arch-matrix-cell is-attempted'
                : 'bl-arch-matrix-cell';
        cell.dataset.testid = `matrix-cell-${heroDef.id}-${mapId}`;
        cell.dataset.state = state;

        const mapLbl = document.createElement('span');
        mapLbl.textContent = mapId === 'twin_altar' ? '星坛' : mapCfg.shortLabel;
        const statusLbl = document.createElement('span');
        statusLbl.textContent =
          state === 'hard'
            ? '★困难'
            : state === 'cleared'
              ? '✓'
              : state === 'attempted'
                ? `W${rec!.bestWave}`
                : '·';

        cell.title = rec
          ? `${heroDef.name} × ${mapCfg.name}：出征 ${rec.runs} 局 · 通关 ${rec.wins} 胜（困难 ${rec.hardWins} 胜）· 最高 W${rec.bestWave}`
          : `${heroDef.name} × ${mapCfg.name}：尚未出征`;

        cell.append(mapLbl, statusLbl);
        cellsWrap.append(cell);
      }

      col.append(heroHead, cellsWrap);
      this.matrixGridEl.append(col);
    }

    const hardSuffix = hardClearedCells > 0 ? ` · 困难 ★${hardClearedCells}` : '';
    this.matrixCountEl.textContent = `已点亮 ${clearedCells} / ${totalMatrixCells}${hardSuffix}`;

    // 2. Per-hero career stats
    this.heroesListEl.textContent = '';
    const heroEntries: Array<[string, HeroCareerStats]> = Object.entries(profile.heroStats).sort(
      (a, b) => {
        if (b[1].runs !== a[1].runs) return b[1].runs - a[1].runs;
        if (b[1].wins !== a[1].wins) return b[1].wins - a[1].wins;
        return b[1].bestWave - a[1].bestWave;
      },
    );
    if (heroEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'bl-arch-empty';
      empty.textContent = '尚未有主控出征记录。完成任意一局常规或每日守垣后，此处将统计各英雄胜率、最高波次与累计击杀。';
      this.heroesListEl.append(empty);
    } else {
      const limit = Math.min(heroEntries.length, Math.max(7, HERO_LIST.length));
      for (let i = 0; i < limit; i++) {
        const [heroId, stats] = heroEntries[i];
        const meta = getHeroMeta(heroId);
        const wr = stats.runs > 0 ? Math.round((stats.wins / stats.runs) * 100) : 0;

        const row = document.createElement('button');
        row.type = 'button';
        row.className =
          this.selectedHeroId === heroId ? 'bl-arch-hero-row is-selected' : 'bl-arch-hero-row';
        row.dataset.heroId = heroId;
        row.title = `点击按主控「${meta.name}」筛选右侧战报`;
        row.addEventListener('click', () => {
          row.blur();
          this.toggleHeroFilter(heroId);
        });

        const ident = document.createElement('div');
        ident.className = 'bl-arch-hero-ident';
        const dot = document.createElement('span');
        dot.className = 'bl-arch-hero-dot';
        dot.style.background = meta.accentHex;
        const nameEl = document.createElement('span');
        nameEl.className = 'bl-arch-hero-name';
        nameEl.textContent = meta.name;
        ident.append(dot, nameEl);

        const statsEl = document.createElement('span');
        statsEl.className = 'bl-arch-hero-stats';
        statsEl.textContent = `${stats.runs}局 · ${stats.wins}胜 (${wr}%) · 最高W${stats.bestWave} · ${formatCompactStat(stats.totalKills)}杀`;

        row.append(ident, statsEl);
        this.heroesListEl.append(row);
      }
    }

    // 3. Recent runs (interactive filter pills + per-hero filter + legacy dailyRecords fallback)
    this.renderRunsSection(profile);
  }

  private renderRunsSection(profile: CareerProfile): void {
    this.runsListEl.textContent = '';

    const allFilterIds: readonly ArchiveRunsFilter[] = ['all', 'victory', 'three_lane', 'twin_altar'];
    for (let i = 0; i < allFilterIds.length; i++) {
      const fid = allFilterIds[i];
      this.runsFilterBtns[fid].classList.toggle('is-active', this.runsFilter === fid);
    }

    if (this.selectedHeroId !== null) {
      this.heroFilterClearBtn.textContent = `× ${getHeroMeta(this.selectedHeroId).name}`;
      this.heroFilterClearBtn.classList.remove('is-hidden');
    } else {
      this.heroFilterClearBtn.textContent = '';
      this.heroFilterClearBtn.classList.add('is-hidden');
    }

    const recentRuns: readonly RecentRunRecord[] = profile.recentRuns ?? [];
    let sourceRuns: readonly RecentRunRecord[] = recentRuns;
    let isLegacyDaily = false;
    if (sourceRuns.length === 0) {
      const dailyList: DailyChallengeRecord[] = Object.values(profile.dailyRecords).sort((a, b) =>
        a.dateKey < b.dateKey ? 1 : a.dateKey > b.dateKey ? -1 : 0,
      );
      if (dailyList.length > 0) {
        isLegacyDaily = true;
        sourceRuns = dailyList.map((rec) => ({
          victory: rec.cleared,
          wave: rec.bestWave,
          maxWaves: 20,
          kills: rec.bestKills,
          mainHeroId: rec.bestHeroId ?? 'windplume',
          mapId: 'three_lane',
          difficulty: 'normal',
          seed: rec.seed,
          dailyDateKey: rec.dateKey,
          finishedAtIso: null,
        }));
      }
    }

    if (sourceRuns.length === 0) {
      this.runsFilterBarEl.classList.add('is-hidden');
      this.runsMetaEl.textContent = '暂无历史对局';
      const empty = document.createElement('div');
      empty.className = 'bl-arch-empty';
      empty.textContent = '完成首场出征后，此处自动保存最近 8 局的地图、难度、波次与确定性种子，随时一键载入复盘。';
      this.runsListEl.append(empty);
      return;
    }

    this.runsFilterBarEl.classList.remove('is-hidden');
    const filteredRuns = filterArchivedRuns(sourceRuns, this.runsFilter, this.selectedHeroId);
    const isFiltered = this.runsFilter !== 'all' || this.selectedHeroId !== null;
    if (isFiltered) {
      this.runsMetaEl.textContent = `筛选命中 ${filteredRuns.length} / ${sourceRuns.length} 局`;
    } else if (isLegacyDaily) {
      this.runsMetaEl.textContent = `历史每日挑战 ${Math.min(sourceRuns.length, 8)} 天`;
    } else {
      this.runsMetaEl.textContent = `最近 ${Math.min(sourceRuns.length, 8)} 局 · 点「载入种子」复盘`;
    }

    if (filteredRuns.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'bl-arch-empty';
      empty.textContent = '当前筛选条件下暂无匹配战报，可切回「全部」或清除英雄筛选。';
      this.runsListEl.append(empty);
      return;
    }

    const showCount = Math.min(filteredRuns.length, 8);
    for (let i = 0; i < showCount; i++) {
      this.runsListEl.append(this.buildRecentRunRow(filteredRuns[i]));
    }
  }

  private buildRecentRunRow(run: RecentRunRecord): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'bl-arch-run-row';
    row.dataset.testid = 'archive-run-row';

    const left = document.createElement('div');
    left.className = 'bl-arch-run-left';

    const tag = document.createElement('span');
    tag.className = run.victory ? 'bl-arch-run-tag is-win' : 'bl-arch-run-tag';
    tag.textContent = run.victory ? '凯旋' : `W${run.wave}`;

    const mapShort = getBattlefieldMapConfig(run.mapId).shortLabel;
    const diffLabel = getDifficultyConfig(run.difficulty).label;
    const heroName = getHeroMeta(run.mainHeroId).name;
    const mutatorLabel =
      run.mutator && run.mutator !== DEFAULT_MUTATOR ? getMutatorConfig(run.mutator).label : '';
    const mutatorSuffix = mutatorLabel ? ` · ${mutatorLabel}` : '';
    const doctrineNames =
      run.doctrines && run.doctrines.length > 0
        ? run.doctrines
            .filter((id) => isBattlefieldDoctrineId(id))
            .map((id) => getDoctrineConfig(id).label)
            .join('/')
        : '';
    const doctrineSuffix = doctrineNames ? ` · 军策:${doctrineNames}` : '';
    const dailySuffix = run.dailyDateKey ? ` · 每日${run.dailyDateKey.slice(5)}` : '';

    const info = document.createElement('span');
    info.className = 'bl-arch-run-info';
    info.textContent = `${heroName} · ${mapShort}·${diffLabel}${mutatorSuffix}${doctrineSuffix}${dailySuffix}`;
    info.title = info.textContent;

    left.append(tag, info);

    const right = document.createElement('div');
    right.className = 'bl-arch-run-right';

    const seedEl = document.createElement('span');
    seedEl.className = 'bl-arch-run-seed';
    seedEl.textContent = `#${run.seed}`;

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'bl-arch-load-btn';
    loadBtn.dataset.testid = 'archive-load-seed';
    loadBtn.textContent = '载入种子';
    loadBtn.title = `将种子 #${run.seed} 与对应地图/难度${mutatorLabel ? `/异象(${mutatorLabel})` : ''}填入出征页复盘`;
    loadBtn.addEventListener('click', () => {
      loadBtn.blur();
      this.callbacks.onLoadRunSeed({
        seed: run.seed,
        mapId: run.mapId,
        difficulty: run.difficulty,
        ...(run.mutator && run.mutator !== DEFAULT_MUTATOR ? { mutator: run.mutator } : {}),
        dailyDateKey: run.dailyDateKey,
      });
      this.close();
    });

    right.append(seedEl, loadBtn);
    row.append(left, right);
    return row;
  }

  private createKpi(parent: HTMLElement, label: string): HTMLDivElement {
    const box = document.createElement('div');
    box.className = 'bl-arch-kpi';
    const lbl = document.createElement('div');
    lbl.className = 'bl-arch-kpi-lbl';
    lbl.textContent = label;
    const val = document.createElement('div');
    val.className = 'bl-arch-kpi-val';
    val.textContent = '—';
    box.append(lbl, val);
    parent.append(box);
    return val;
  }

  private ensureStylesInjected(): void {
    activeArchiveCount += 1;
    if (typeof document === 'undefined') {
      return;
    }
    const existing = document.getElementById(STYLE_ELEMENT_ID);
    if (!existing) {
      const style = document.createElement('style');
      style.id = STYLE_ELEMENT_ID;
      style.textContent = ARCHIVE_CSS;
      document.head.append(style);
    } else if (existing.textContent !== ARCHIVE_CSS) {
      existing.textContent = ARCHIVE_CSS;
    }
  }

  private bindListener<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    event: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void {
    el.addEventListener(event, handler);
    this.cleanupListeners.push(() => {
      el.removeEventListener(event, handler);
    });
  }
}
