import { getHeroBuildPaths, HERO_MAP } from '../data/heroes.ts';
import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type CanonicalHeroId,
  type GamePhase,
  type HeroId,
  type SimDoctrineStateView,
} from '../sim/contracts.ts';
import { getDoctrineArchetypeMeta, getDoctrineConfig } from '../sim/core/doctrine.ts';

export type DoctrineChooserTiming = {
  readonly phase: GamePhase;
  readonly phaseRemainingTicks: number;
};

export type DoctrineSynergyMatchKind = 'default' | 'active' | 'alternate';

export interface DoctrineBuildSynergyMatch {
  readonly heroName: string;
  readonly pathId: string;
  readonly pathName: string;
  readonly playstyleTag: string;
  readonly summary: string;
  readonly accentHex: string;
  readonly matchKind: DoctrineSynergyMatchKind;
}

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * Resolves the player hero's build path (if any) whose `synergyDoctrines` explicitly matches
 * a W6/W11 Battlefield Doctrine offer. Disjoint per-hero build-path annotations guarantee at
 * most one matching build path per doctrine. When `selectedBuildPathId` matches one of the
 * hero's valid build paths, classifies the match as `'active'` vs `'alternate'`.
 */
export function findSynergyBuildPathForDoctrine(
  heroId: HeroId | null | undefined,
  doctrineId: BattlefieldDoctrineId,
  selectedBuildPathId?: string | null,
): DoctrineBuildSynergyMatch | null {
  if (!heroId || !Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    return null;
  }
  const hero = HERO_MAP[heroId as CanonicalHeroId];
  const paths = getHeroBuildPaths(hero);
  const validSelectedId =
    selectedBuildPathId && paths.some((p) => p.id === selectedBuildPathId)
      ? selectedBuildPathId
      : null;
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    if (p.synergyDoctrines && p.synergyDoctrines.includes(doctrineId)) {
      const rawColor = p.accentColor ?? hero.signatureColor;
      const accentHex = SAFE_HEX_COLOR_RE.test(rawColor) ? rawColor : '#ffe399';
      const matchKind: DoctrineSynergyMatchKind =
        validSelectedId === null
          ? 'default'
          : validSelectedId === p.id
            ? 'active'
            : 'alternate';
      return {
        heroName: hero.name,
        pathId: p.id,
        pathName: p.name,
        playstyleTag: p.playstyleTag,
        summary: p.summary,
        accentHex,
        matchKind,
      };
    }
  }
  return null;
}

interface ActiveHeroBuildAnchor {
  readonly heroName: string;
  readonly pathId: string;
  readonly pathName: string;
  readonly playstyleTag: string;
  readonly summary: string;
  readonly accentHex: string;
}

function resolveActiveHeroBuildAnchor(
  heroId: HeroId | null | undefined,
  selectedBuildPathId?: string | null,
): ActiveHeroBuildAnchor | null {
  if (!heroId || !Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    return null;
  }
  const hero = HERO_MAP[heroId as CanonicalHeroId];
  const paths = getHeroBuildPaths(hero);
  if (paths.length === 0) {
    return null;
  }
  const matched = selectedBuildPathId
    ? (paths.find((p) => p.id === selectedBuildPathId) ?? null)
    : null;
  const activePath = matched ?? paths[0];
  const rawColor = activePath.accentColor ?? hero.signatureColor;
  const accentHex = SAFE_HEX_COLOR_RE.test(rawColor) ? rawColor : '#ffe399';
  return {
    heroName: hero.name,
    pathId: activePath.id,
    pathName: activePath.name,
    playstyleTag: activePath.playstyleTag,
    summary: activePath.summary,
    accentHex,
  };
}

export interface DoctrineChooserCallbacks {
  readonly onSelectDoctrine: (doctrineId: BattlefieldDoctrineId) => void;
  readonly onOpenChange?: (open: boolean) => void;
}

export interface DoctrineChooserOptions {
  readonly container?: HTMLElement | null;
}

const STYLE_ELEMENT_ID = 'beaconlanes-doctrine-chooser-style';
let activeChooserCount = 0;

const DOCTRINE_CSS = `
.bl-doc-backdrop {
  position: fixed;
  inset: 0;
  z-index: 26;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(5, 9, 22, 0.72);
  pointer-events: auto;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #e8effc;
}
.bl-doc-backdrop.is-open {
  display: flex;
}
.bl-doc-modal {
  width: min(860px, calc(100vw - 28px));
  max-height: calc(100vh - 28px);
  overflow-y: auto;
  padding: 18px 20px 16px;
  border-radius: 13px;
  border: 1px solid rgba(242, 184, 75, 0.64);
  background:
    radial-gradient(ellipse at 50% 0%, rgba(242, 184, 75, 0.14) 0%, rgba(12, 18, 40, 0) 54%),
    linear-gradient(180deg, rgba(16, 24, 52, 0.98), rgba(9, 14, 32, 0.99));
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 236, 178, 0.22);
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.bl-doc-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(132, 158, 214, 0.22);
}
.bl-doc-head-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.bl-doc-title-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.bl-doc-eyebrow {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.68);
  background: rgba(242, 184, 75, 0.16);
  color: #ffe399;
}
.bl-doc-title {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #fff2cc;
}
.bl-doc-sub-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bl-doc-build-anchor {
  display: inline-block;
  max-width: 100%;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--anchor-accent, rgba(110, 231, 183, 0.72));
  background: rgba(16, 48, 56, 0.76);
  color: #e6fff5;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.35;
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 0 1 auto;
}
.bl-doc-build-anchor.is-hidden {
  display: none;
}
.bl-doc-sub {
  font-size: 12px;
  color: #b7c9ea;
}
.bl-doc-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  flex-wrap: nowrap;
}
.bl-doc-timing-pill {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.58);
  background: rgba(242, 184, 75, 0.14);
  color: #ffe399;
  font-size: 11.5px;
  font-weight: 800;
  letter-spacing: 0.03em;
  line-height: 1.2;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bl-doc-timing-pill.is-hidden {
  display: none;
}
.bl-doc-timing-pill.is-urgent {
  border-color: rgba(255, 184, 76, 0.92);
  background: rgba(245, 158, 11, 0.24);
  color: #fff2c6;
  box-shadow: 0 0 12px rgba(245, 158, 11, 0.34);
  animation: bl-doc-urgent-pulse 1s ease-in-out infinite;
}
.bl-doc-timing-pill.is-wave {
  border-color: rgba(196, 134, 255, 0.68);
  background: linear-gradient(90deg, rgba(116, 48, 196, 0.34), rgba(180, 128, 36, 0.24));
  color: #f3dcff;
}
@keyframes bl-doc-urgent-pulse {
  0%, 100% {
    box-shadow: 0 0 8px rgba(245, 158, 11, 0.26);
    border-color: rgba(255, 184, 76, 0.76);
  }
  50% {
    box-shadow: 0 0 16px rgba(255, 196, 86, 0.56);
    border-color: rgba(255, 214, 118, 0.98);
  }
}
@media (prefers-reduced-motion: reduce) {
  .bl-doc-timing-pill.is-urgent {
    animation: none;
  }
}
.bl-doc-defer-btn {
  appearance: none;
  font-family: inherit;
  cursor: pointer;
  flex: 0 0 auto;
  padding: 6px 12px;
  border-radius: 7px;
  border: 1px solid rgba(140, 166, 224, 0.44);
  background: rgba(20, 30, 62, 0.9);
  color: #d6e4ff;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  transition: transform 90ms ease, border-color 120ms ease, background 120ms ease;
}
.bl-doc-defer-btn:hover {
  transform: translateY(-1px);
  border-color: rgba(242, 184, 75, 0.72);
  background: rgba(30, 44, 84, 0.96);
  color: #fff2cc;
}
.bl-doc-defer-btn:focus-visible,
.bl-doc-card:focus-visible {
  outline: 2px solid #ffe294;
  outline-offset: 2px;
}
.bl-doc-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.bl-doc-card {
  appearance: none;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 14px 14px 12px;
  border-radius: 10px;
  border: 1px solid rgba(132, 158, 214, 0.34);
  background: linear-gradient(180deg, rgba(20, 31, 66, 0.94), rgba(12, 19, 44, 0.97));
  color: #e8effc;
  box-shadow: 0 8px 22px rgba(4, 7, 18, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  transition: transform 110ms ease, border-color 130ms ease, box-shadow 130ms ease;
}
.bl-doc-card.is-synergy {
  border-color: rgba(246, 200, 92, 0.54);
  box-shadow: 0 8px 22px rgba(4, 7, 18, 0.48), inset 0 1px 0 rgba(255, 232, 168, 0.16);
}
.bl-doc-card.is-active-path {
  border-color: rgba(110, 231, 183, 0.78);
  box-shadow: 0 10px 26px rgba(4, 7, 18, 0.56), 0 0 0 1px rgba(110, 231, 183, 0.28), inset 0 1px 0 rgba(167, 243, 208, 0.24);
}
.bl-doc-card:hover {
  transform: translateY(-3px);
  border-color: var(--doc-accent, #f2b84b);
  box-shadow: 0 12px 28px rgba(4, 7, 18, 0.62), 0 0 0 1px var(--doc-accent, #f2b84b);
}
.bl-doc-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-doc-keycap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid rgba(242, 184, 75, 0.56);
  background: rgba(242, 184, 75, 0.16);
  color: #ffe399;
  font-size: 11.5px;
  font-weight: 800;
}
.bl-doc-arch {
  font-size: 11px;
  font-weight: 800;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--doc-accent, #f2b84b);
  color: var(--doc-accent, #f2b84b);
  background: rgba(10, 16, 36, 0.72);
  white-space: nowrap;
}
.bl-doc-name {
  font-size: 17px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: #fff6dc;
}
.bl-doc-synergy {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  max-width: 100%;
  font-size: 10.5px;
  font-weight: 800;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--syn-accent, #ffe399);
  background: rgba(12, 20, 46, 0.86);
  color: var(--syn-accent, #ffe399);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-doc-synergy.is-active-path {
  border-color: #6ee7b7;
  background: rgba(16, 66, 54, 0.88);
  color: #a7f3d0;
}
.bl-doc-synergy.is-alt-path {
  border-style: dashed;
  opacity: 0.9;
}
.bl-doc-summary {
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.45;
  color: var(--doc-accent, #ffe399);
}
.bl-doc-detail {
  font-size: 11.5px;
  line-height: 1.52;
  color: #bed0ee;
  flex: 1;
}
.bl-doc-cta {
  margin-top: 4px;
  padding: 6px 10px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #f4f7ff;
  font-size: 11.5px;
  font-weight: 800;
  text-align: center;
  letter-spacing: 0.04em;
}
.bl-doc-card:hover .bl-doc-cta {
  border-color: var(--doc-accent, #f2b84b);
  background: rgba(242, 184, 75, 0.18);
  color: #fff7dc;
}
.bl-doc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid rgba(132, 158, 214, 0.18);
  font-size: 11.5px;
  color: #9cb3dc;
}
.bl-doc-active-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bl-doc-active-pill {
  font-size: 11px;
  font-weight: 800;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.52);
  background: rgba(242, 184, 75, 0.14);
  color: #ffe399;
}
@media (max-width: 780px) {
  .bl-doc-head {
    flex-wrap: wrap;
  }
  .bl-doc-grid {
    grid-template-columns: 1fr;
  }
}
`;

export class DoctrineChooserOverlay {
  private readonly callbacks: DoctrineChooserCallbacks;
  private readonly backdropEl: HTMLDivElement;
  private readonly eyebrowEl: HTMLSpanElement;
  private readonly buildAnchorEl: HTMLSpanElement;
  private readonly subEl: HTMLDivElement;
  private readonly timingPillEl: HTMLSpanElement;
  private readonly deferBtn: HTMLButtonElement;
  private readonly gridEl: HTMLDivElement;
  private readonly activeRowEl: HTMLDivElement;
  private readonly cleanupListeners: Array<() => void> = [];

  private open = false;
  private destroyed = false;
  private pointerDownOnBackdrop = false;
  private currentOptions: BattlefieldDoctrineId[] = [];
  private lastOfferKey = '';
  private lastTimingKey = 'hidden';
  private lastAutoOpenedWave: number | null = null;

  constructor(callbacks: DoctrineChooserCallbacks, options: DoctrineChooserOptions = {}) {
    this.callbacks = callbacks;

    if (typeof document !== 'undefined') {
      activeChooserCount += 1;
      if (!document.getElementById(STYLE_ELEMENT_ID)) {
        const styleEl = document.createElement('style');
        styleEl.id = STYLE_ELEMENT_ID;
        styleEl.textContent = DOCTRINE_CSS;
        document.head.append(styleEl);
      }
    }

    const host = options.container ?? (typeof document !== 'undefined' ? document.body : null);

    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'bl-doc-backdrop';
    this.backdropEl.dataset.testid = 'doctrine-chooser-backdrop';
    this.backdropEl.setAttribute('role', 'dialog');
    this.backdropEl.setAttribute('aria-modal', 'true');
    this.backdropEl.setAttribute('aria-label', '战地军策三选一');

    // Swallow pointerdown so clicks on chooser never leak into Phaser canvas basic_attack,
    // and track whether pointerdown originated directly on backdrop to prevent drag-out mis-closes.
    const swallow = (ev: Event): void => {
      ev.stopPropagation?.();
    };
    const onBackdropPointerDown = (ev: Event): void => {
      ev.stopPropagation?.();
      const button = (ev as { button?: unknown }).button;
      const isPrimaryButton = button === undefined || button === 0;
      this.pointerDownOnBackdrop = isPrimaryButton && ev.target === this.backdropEl;
    };
    const onBackdropPointerUp = (ev: Event): void => {
      if (ev.target !== this.backdropEl) {
        this.pointerDownOnBackdrop = false;
      }
    };
    const onBackdropPointerCancel = (): void => {
      this.pointerDownOnBackdrop = false;
    };
    const onBackdropClick = (ev: Event): void => {
      const shouldClose = this.pointerDownOnBackdrop && ev.target === this.backdropEl;
      this.pointerDownOnBackdrop = false;
      if (shouldClose) {
        this.setOpen(false);
      }
    };
    this.backdropEl.addEventListener('pointerdown', onBackdropPointerDown);
    this.backdropEl.addEventListener('pointerup', onBackdropPointerUp);
    this.backdropEl.addEventListener('pointercancel', onBackdropPointerCancel);
    this.backdropEl.addEventListener('mousedown', swallow);
    this.backdropEl.addEventListener('click', onBackdropClick);
    this.cleanupListeners.push(() => {
      this.backdropEl.removeEventListener('pointerdown', onBackdropPointerDown);
      this.backdropEl.removeEventListener('pointerup', onBackdropPointerUp);
      this.backdropEl.removeEventListener('pointercancel', onBackdropPointerCancel);
      this.backdropEl.removeEventListener('mousedown', swallow);
      this.backdropEl.removeEventListener('click', onBackdropClick);
    });

    const modal = document.createElement('div');
    modal.className = 'bl-doc-modal';
    modal.dataset.testid = 'doctrine-chooser-modal';

    const head = document.createElement('div');
    head.className = 'bl-doc-head';
    const headLeft = document.createElement('div');
    headLeft.className = 'bl-doc-head-left';
    const titleRow = document.createElement('div');
    titleRow.className = 'bl-doc-title-row';

    this.eyebrowEl = document.createElement('span');
    this.eyebrowEl.className = 'bl-doc-eyebrow';
    this.eyebrowEl.textContent = '✦ 第 6 波军策抉择';
    const titleEl = document.createElement('div');
    titleEl.className = 'bl-doc-title';
    titleEl.textContent = '战地军策 · 三选一';
    titleRow.append(this.eyebrowEl, titleEl);

    const subRow = document.createElement('div');
    subRow.className = 'bl-doc-sub-row';
    this.buildAnchorEl = document.createElement('span');
    this.buildAnchorEl.className = 'bl-doc-build-anchor is-hidden';
    this.buildAnchorEl.dataset.testid = 'doctrine-build-anchor';
    this.subEl = document.createElement('div');
    this.subEl.className = 'bl-doc-sub';
    this.subEl.textContent =
      '从阵地工匠 / 狩猎经济 / 游走协同中确立中后期流派（每日挑战同种子同军策池）';
    subRow.append(this.buildAnchorEl, this.subEl);
    headLeft.append(titleRow, subRow);

    const headRight = document.createElement('div');
    headRight.className = 'bl-doc-head-right';

    this.timingPillEl = document.createElement('span');
    this.timingPillEl.className = 'bl-doc-timing-pill is-hidden';
    this.timingPillEl.dataset.testid = 'doctrine-timing-pill';

    this.deferBtn = document.createElement('button');
    this.deferBtn.type = 'button';
    this.deferBtn.className = 'bl-doc-defer-btn';
    this.deferBtn.dataset.testid = 'doctrine-defer-btn';
    this.deferBtn.textContent = '稍后再选 Esc';
    this.deferBtn.title = '暂时收起面板以便查看战场或营市，可随时点击右上「军策待选」重新展开';
    const onDefer = (): void => {
      this.deferBtn.blur();
      this.setOpen(false);
    };
    this.deferBtn.addEventListener('click', onDefer);
    this.cleanupListeners.push(() => {
      this.deferBtn.removeEventListener('click', onDefer);
    });

    headRight.append(this.timingPillEl, this.deferBtn);
    head.append(headLeft, headRight);

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'bl-doc-grid';

    const foot = document.createElement('div');
    foot.className = 'bl-doc-foot';
    this.activeRowEl = document.createElement('div');
    this.activeRowEl.className = 'bl-doc-active-row';
    const keyHint = document.createElement('span');
    keyHint.textContent = '快捷键：按 1 / 2 / 3 秒选 · 按 Esc 或点空白暂收';
    foot.append(this.activeRowEl, keyHint);

    modal.append(head, this.gridEl, foot);
    this.backdropEl.append(modal);
    host?.append(this.backdropEl);
  }

  isOpen(): boolean {
    return this.open;
  }

  hasPendingOffer(): boolean {
    return this.currentOptions.length > 0;
  }

  setOpen(nextOpen: boolean): void {
    if (this.destroyed) {
      return;
    }
    const effective = nextOpen && this.currentOptions.length > 0;
    if (!effective) {
      this.pointerDownOnBackdrop = false;
    }
    if (effective === this.open) {
      return;
    }
    this.open = effective;
    this.pointerDownOnBackdrop = false;
    this.backdropEl.classList.toggle('is-open', effective);
    this.callbacks.onOpenChange?.(effective);
  }

  selectByIndex(index: number): boolean {
    if (this.destroyed || !this.open) {
      return false;
    }
    const doctrineId = this.currentOptions[index];
    if (!doctrineId) {
      return false;
    }
    this.setOpen(false);
    this.callbacks.onSelectDoctrine(doctrineId);
    return true;
  }

  sync(
    doctrines: SimDoctrineStateView | null | undefined,
    allowAutoOpen: boolean,
    heroId?: HeroId | null,
    selectedBuildPathId?: string | null,
    timing?: DoctrineChooserTiming | null,
  ): void {
    if (this.destroyed) {
      return;
    }
    const offer = doctrines?.pendingOffer ?? null;
    if (!offer || offer.options.length === 0) {
      if (this.currentOptions.length > 0 || this.open) {
        this.currentOptions = [];
        this.lastOfferKey = '';
        this.gridEl.textContent = '';
        this.renderBuildAnchor(null, null);
        this.setOpen(false);
      }
      this.syncTiming(null);
      return;
    }

    const active = doctrines?.active ?? [];
    const heroKey = heroId ?? '';
    const pathKey = selectedBuildPathId ?? '';
    const nextKey = `${offer.wave}|${offer.options.join(',')}|${active.join(',')}|H:${heroKey}|P:${pathKey}`;
    if (nextKey !== this.lastOfferKey) {
      this.lastOfferKey = nextKey;
      this.currentOptions = [...offer.options];
      this.eyebrowEl.textContent = `✦ 第 ${offer.wave} 波军策抉择`;
      this.renderBuildAnchor(heroId, selectedBuildPathId);
      this.renderCards(offer.options, heroId, selectedBuildPathId);
      this.renderActiveFooter(active);
    }

    this.syncTiming(timing);

    if (allowAutoOpen && this.lastAutoOpenedWave !== offer.wave) {
      this.lastAutoOpenedWave = offer.wave;
      this.setOpen(true);
    }
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }
    this.currentOptions = [];
    this.lastOfferKey = '';
    this.lastAutoOpenedWave = null;
    this.pointerDownOnBackdrop = false;
    this.gridEl.textContent = '';
    this.activeRowEl.textContent = '';
    this.renderBuildAnchor(null, null);
    this.syncTiming(null);
    this.setOpen(false);
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.open = false;
    this.pointerDownOnBackdrop = false;
    this.destroyed = true;
    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners.length = 0;
    this.backdropEl.remove();

    activeChooserCount = Math.max(0, activeChooserCount - 1);
    if (activeChooserCount === 0 && typeof document !== 'undefined') {
      document.getElementById(STYLE_ELEMENT_ID)?.remove();
    }
  }

  private syncTiming(timing?: DoctrineChooserTiming | null): void {
    if (!timing || (timing.phase !== 'prep' && timing.phase !== 'wave')) {
      if (this.lastTimingKey === 'hidden') {
        return;
      }
      this.lastTimingKey = 'hidden';
      this.timingPillEl.textContent = '';
      this.timingPillEl.classList.toggle('is-hidden', true);
      this.timingPillEl.classList.toggle('is-urgent', false);
      this.timingPillEl.classList.toggle('is-wave', false);
      return;
    }

    if (timing.phase === 'wave') {
      if (this.lastTimingKey === 'wave') {
        return;
      }
      this.lastTimingKey = 'wave';
      this.timingPillEl.textContent = '夜潮激战中 · 选完即生效';
      this.timingPillEl.classList.toggle('is-hidden', false);
      this.timingPillEl.classList.toggle('is-urgent', false);
      this.timingPillEl.classList.toggle('is-wave', true);
      return;
    }

    const rawTicks = Number.isFinite(timing.phaseRemainingTicks) ? timing.phaseRemainingTicks : 0;
    const secLeft = Math.max(0, Math.ceil(rawTicks / SIM_TICK_RATE));
    const nextKey = `prep:${secLeft}`;
    if (nextKey === this.lastTimingKey) {
      return;
    }
    this.lastTimingKey = nextKey;
    this.timingPillEl.textContent = `备战 ${secLeft}s`;
    this.timingPillEl.classList.toggle('is-hidden', false);
    this.timingPillEl.classList.toggle('is-urgent', secLeft >= 1 && secLeft <= 5);
    this.timingPillEl.classList.toggle('is-wave', false);
  }

  private renderBuildAnchor(
    heroId?: HeroId | null,
    selectedBuildPathId?: string | null,
  ): void {
    const anchor = resolveActiveHeroBuildAnchor(heroId, selectedBuildPathId);
    if (!anchor) {
      this.buildAnchorEl.textContent = '';
      this.buildAnchorEl.title = '';
      delete this.buildAnchorEl.dataset.buildPathId;
      this.buildAnchorEl.classList.toggle('is-hidden', true);
      return;
    }
    this.buildAnchorEl.textContent = `当前流派：${anchor.heroName} · ${anchor.pathName}`;
    this.buildAnchorEl.title = `${anchor.heroName}主控流派「${anchor.pathName}」（${anchor.playstyleTag}）：${anchor.summary}`;
    this.buildAnchorEl.dataset.buildPathId = anchor.pathId;
    this.buildAnchorEl.style.setProperty('--anchor-accent', anchor.accentHex);
    this.buildAnchorEl.classList.toggle('is-hidden', false);
  }

  private renderCards(
    options: readonly BattlefieldDoctrineId[],
    heroId?: HeroId | null,
    selectedBuildPathId?: string | null,
  ): void {
    this.gridEl.textContent = '';
    for (let i = 0; i < options.length; i++) {
      const id = options[i];
      const cfg = getDoctrineConfig(id);
      const archMeta = getDoctrineArchetypeMeta(cfg.archetype);
      const synergy = findSynergyBuildPathForDoctrine(heroId, id, selectedBuildPathId);

      const card = document.createElement('button');
      card.type = 'button';
      card.className = synergy
        ? synergy.matchKind === 'active'
          ? 'bl-doc-card is-synergy is-active-path'
          : 'bl-doc-card is-synergy'
        : 'bl-doc-card';
      card.dataset.testid = `doctrine-option-${i}`;
      card.dataset.doctrineId = id;
      card.dataset.archetype = cfg.archetype;
      card.style.setProperty('--doc-accent', cfg.accentHex);

      const top = document.createElement('div');
      top.className = 'bl-doc-card-top';
      const keycap = document.createElement('span');
      keycap.className = 'bl-doc-keycap';
      keycap.textContent = `${i + 1}`;
      const archBadge = document.createElement('span');
      archBadge.className = 'bl-doc-arch';
      archBadge.textContent = archMeta.label;
      top.append(keycap, archBadge);

      const nameEl = document.createElement('div');
      nameEl.className = 'bl-doc-name';
      nameEl.textContent = cfg.label;

      const summaryEl = document.createElement('div');
      summaryEl.className = 'bl-doc-summary';
      summaryEl.textContent = cfg.summary;

      const detailEl = document.createElement('div');
      detailEl.className = 'bl-doc-detail';
      detailEl.textContent = cfg.detail;

      const ctaEl = document.createElement('div');
      ctaEl.className = 'bl-doc-cta';
      ctaEl.textContent = `启用此军策 · 按 ${i + 1}`;

      if (synergy) {
        const synEl = document.createElement('div');
        synEl.className =
          synergy.matchKind === 'active'
            ? 'bl-doc-synergy is-active-path'
            : synergy.matchKind === 'alternate'
              ? 'bl-doc-synergy is-alt-path'
              : 'bl-doc-synergy';
        synEl.dataset.testid = `doctrine-synergy-${i}`;
        synEl.dataset.buildPathId = synergy.pathId;
        synEl.dataset.synergyMatch = synergy.matchKind;
        synEl.style.setProperty('--syn-accent', synergy.accentHex);
        synEl.textContent =
          synergy.matchKind === 'active'
            ? `★ 契合当前「${synergy.pathName}」· ${synergy.playstyleTag}`
            : synergy.matchKind === 'alternate'
              ? `◇ 备选转向「${synergy.pathName}」· ${synergy.playstyleTag}`
              : `★ 契合「${synergy.pathName}」· ${synergy.playstyleTag}`;
        synEl.title = `${synergy.heroName}出装路线「${synergy.pathName}」：${synergy.summary}`;
        card.append(top, nameEl, synEl, summaryEl, detailEl, ctaEl);
      } else {
        card.append(top, nameEl, summaryEl, detailEl, ctaEl);
      }
      card.addEventListener('click', () => {
        if (this.destroyed || !this.open) {
          return;
        }
        card.blur();
        this.setOpen(false);
        this.callbacks.onSelectDoctrine(id);
      });
      this.gridEl.append(card);
    }
  }

  private renderActiveFooter(active: readonly BattlefieldDoctrineId[]): void {
    this.activeRowEl.textContent = '';
    if (active.length === 0) {
      const span = document.createElement('span');
      span.textContent = '本局首张军策（第 11 波将再获第 2 次三选一强化）';
      this.activeRowEl.append(span);
      return;
    }
    const label = document.createElement('span');
    label.textContent = '已激活军策：';
    this.activeRowEl.append(label);
    for (let i = 0; i < active.length; i++) {
      const cfg = getDoctrineConfig(active[i]);
      const pill = document.createElement('span');
      pill.className = 'bl-doc-active-pill';
      pill.textContent = `✦ ${cfg.label}`;
      pill.title = cfg.detail;
      this.activeRowEl.append(pill);
    }
  }
}
