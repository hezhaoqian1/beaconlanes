import type {
  BattlefieldDoctrineId,
  BattlefieldMapId,
  BattlefieldMutatorId,
  GamePhase,
} from '../sim/contracts.ts';
import { getDifficultyConfig, type GameDifficulty } from '../sim/core/difficulty.ts';
import { getDoctrineConfig } from '../sim/core/doctrine.ts';
import { formatMatchDuration, type MatchSummaryMode } from '../sim/core/matchSummary.ts';
import { DEFAULT_MUTATOR, getMutatorConfig } from '../sim/core/mutator.ts';
import { getBattlefieldMapConfig } from '../sim/lanes/map.ts';

export interface PauseOverlayCallbacks {
  readonly onResume: () => void;
  readonly onRestart: () => void;
  readonly onRetrySameSeed?: () => void;
  readonly onChangeSquad?: () => void;
  readonly onToggleMute: () => void;
  readonly onVolumeChange?: (volumePct: number) => void;
}

export interface PauseOverlayOptions {
  readonly container?: HTMLElement | null;
}

export interface PauseOverlaySnapshot {
  readonly mode: MatchSummaryMode;
  readonly mapId: BattlefieldMapId;
  readonly difficulty: GameDifficulty;
  readonly mutator?: BattlefieldMutatorId;
  readonly activeDoctrines?: readonly BattlefieldDoctrineId[];
  readonly phase: GamePhase;
  readonly wave: number;
  readonly maxWaves: number;
  readonly durationSec: number;
  readonly seed: number;
  readonly dailyChallengeDateKey: string | null;
}

interface KeybindEntry {
  readonly key: string;
  readonly label: string;
}

const KEYBIND_ENTRIES: readonly KeybindEntry[] = [
  { key: 'WASD / 方向键', label: '移动英雄并回位镜头' },
  { key: '左键点击', label: '普攻 / 锁定敌军' },
  { key: 'Q / F / E / R', label: '释放技能（支持 1-4）' },
  { key: 'Space', label: '备战期提前开启夜潮' },
  { key: 'B', label: '开关营市（买装/修塔/分路）' },
  { key: 'Tab', label: '实时战况板（不暂停）' },
  { key: 'F1 / F2 / F3', label: '速览左翼 / 中路(星坛) / 右翼' },
  { key: 'H', label: '一键修补最残防御塔' },
  { key: 'C / 小地图', label: '回位 / 拖拽侦察 / 滚轮缩放' },
  { key: 'Esc / P / M', label: '暂停菜单 / 切换静音' },
];

const STYLE_ELEMENT_ID = 'beaconlanes-pause-overlay-style';
let activePauseOverlayCount = 0;

const PAUSE_CSS = `
.bl-pause-backdrop {
  position: fixed;
  inset: 0;
  z-index: 28;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(5, 9, 22, 0.82);
  pointer-events: auto;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #e8effc;
}
.bl-pause-backdrop.is-open {
  display: flex;
}
.bl-pause-card {
  width: min(620px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 18px 22px 16px;
  border-radius: 12px;
  border: 1px solid rgba(242, 184, 75, 0.62);
  background:
    radial-gradient(ellipse at 50% 0%, rgba(242, 184, 75, 0.14) 0%, rgba(12, 18, 40, 0) 56%),
    linear-gradient(180deg, rgba(16, 23, 49, 0.97), rgba(9, 14, 32, 0.98));
  box-shadow: 0 20px 54px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 236, 178, 0.2);
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.bl-pause-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(132, 158, 214, 0.22);
}
.bl-pause-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.bl-pause-title-left {
  display: flex;
  align-items: center;
  gap: 10px;
}
.bl-pause-title {
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #ffe399;
}
.bl-pause-phase-pill {
  font-size: 11px;
  font-weight: 800;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.65);
  background: rgba(242, 184, 75, 0.16);
  color: #ffe399;
  letter-spacing: 0.04em;
}
.bl-pause-phase-pill.is-wave {
  border-color: rgba(154, 184, 245, 0.55);
  background: rgba(58, 86, 156, 0.28);
  color: #cfe0ff;
}
.bl-pause-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.bl-pause-meta {
  font-size: 12px;
  color: #a9bee6;
  font-variant-numeric: tabular-nums;
}
.bl-pause-copy-seed {
  pointer-events: auto;
  cursor: pointer;
  padding: 2px 9px;
  border-radius: 5px;
  border: 1px solid rgba(154, 178, 232, 0.36);
  background: rgba(20, 30, 62, 0.88);
  color: #c2d6f8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.45;
  white-space: nowrap;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.bl-pause-copy-seed:hover {
  border-color: rgba(242, 184, 75, 0.78);
  background: rgba(42, 54, 96, 0.94);
  color: #ffe8ad;
}
.bl-pause-copy-seed.is-copied {
  border-color: rgba(61, 224, 154, 0.85);
  background: rgba(18, 62, 48, 0.84);
  color: #8bf7c7;
}
.bl-pause-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bl-pause-doctrine-strip {
  display: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border-radius: 7px;
  border: 1px solid rgba(99, 220, 242, 0.36);
  background: rgba(16, 28, 56, 0.78);
  font-size: 11.5px;
  color: #cde2ff;
}
.bl-pause-doctrine-strip.is-visible {
  display: flex;
}
.bl-pause-doctrine-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.52);
  background: rgba(242, 184, 75, 0.14);
  color: #ffe399;
  font-weight: 800;
  font-size: 11px;
}
.bl-pause-primary-btn {
  width: 100%;
  cursor: pointer;
  border-radius: 8px;
  border: 1px solid rgba(246, 200, 92, 0.88);
  background: linear-gradient(180deg, rgba(178, 124, 38, 0.62), rgba(114, 76, 22, 0.74));
  color: #fff6dc;
  font-family: inherit;
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.08em;
  padding: 10px 16px;
  transition: transform 90ms ease, filter 120ms ease, border-color 120ms ease;
}
.bl-pause-primary-btn:hover {
  filter: brightness(1.1);
  border-color: #ffe399;
  transform: translateY(-1px);
}
.bl-pause-sub-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bl-pause-btn {
  flex: 1 1 116px;
  cursor: pointer;
  border-radius: 7px;
  border: 1px solid rgba(242, 184, 75, 0.44);
  background: linear-gradient(180deg, rgba(32, 44, 80, 0.92), rgba(18, 26, 52, 0.94));
  color: #f4e2bc;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 700;
  padding: 7px 10px;
  white-space: nowrap;
  transition: transform 90ms ease, border-color 120ms ease, background 120ms ease;
}
.bl-pause-btn:hover {
  border-color: #ffd778;
  background: linear-gradient(180deg, rgba(52, 66, 110, 0.95), rgba(26, 36, 70, 0.96));
  transform: translateY(-1px);
}
.bl-pause-btn.is-hidden {
  display: none;
}
.bl-pause-volume-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 11px;
  border-radius: 7px;
  background: rgba(14, 21, 46, 0.84);
  border: 1px solid rgba(132, 158, 214, 0.24);
}
.bl-pause-volume-label {
  font-size: 12px;
  font-weight: 700;
  color: #cddcf6;
  white-space: nowrap;
}
.bl-pause-volume-slider {
  flex: 1;
  min-width: 0;
  height: 5px;
  accent-color: #f2b84b;
  cursor: pointer;
}
.bl-pause-volume-val {
  min-width: 44px;
  text-align: right;
  font-size: 12px;
  font-weight: 800;
  color: #ffe399;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-pause-volume-val.is-muted {
  color: #8fa6d4;
}
.bl-pause-keys-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(12, 19, 42, 0.84);
  border: 1px solid rgba(132, 158, 214, 0.22);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bl-pause-keys-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 800;
  color: #e4eeff;
  letter-spacing: 0.04em;
}
.bl-pause-keys-note {
  font-size: 11px;
  font-weight: 600;
  color: #8ea6d6;
}
.bl-pause-keys-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 12px;
}
.bl-pause-key-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  padding: 4px 7px;
  border-radius: 5px;
  background: rgba(19, 28, 58, 0.72);
  border: 1px solid rgba(120, 146, 204, 0.16);
}
.bl-pause-key-cap {
  font-size: 11px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid rgba(242, 184, 75, 0.48);
  background: rgba(242, 184, 75, 0.12);
  color: #ffe399;
  white-space: nowrap;
}
.bl-pause-key-desc {
  color: #c8d8f6;
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-pause-mutator-strip {
  display: none;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid rgba(242, 184, 75, 0.45);
  background: rgba(58, 42, 16, 0.52);
  font-size: 11.5px;
  line-height: 1.35;
}
.bl-pause-mutator-strip.is-visible {
  display: flex;
}
.bl-pause-mutator-tag {
  font-weight: 800;
  color: #ffe399;
  white-space: nowrap;
}
.bl-pause-mutator-desc {
  color: #dce7fc;
  min-width: 0;
}
`;

export class PauseOverlay {
  private readonly callbacks: PauseOverlayCallbacks;
  private readonly backdropEl: HTMLDivElement;
  private readonly cardEl: HTMLDivElement;
  private readonly phasePillEl: HTMLSpanElement;
  private readonly metaEl: HTMLSpanElement;
  private readonly mutatorStripEl: HTMLDivElement;
  private readonly mutatorTagEl: HTMLSpanElement;
  private readonly mutatorDescEl: HTMLSpanElement;
  private readonly doctrineStripEl: HTMLDivElement;
  private readonly copySeedBtn: HTMLButtonElement;
  private readonly retrySameSeedBtn: HTMLButtonElement | null;
  private readonly muteBtn: HTMLButtonElement;
  private readonly volumeSliderEl: HTMLInputElement | null;
  private readonly volumeValueEl: HTMLSpanElement | null;
  private readonly cleanupListeners: Array<() => void> = [];

  private open = false;
  private pointerDownOnBackdrop = false;
  private muted = false;
  private volumePct = 100;
  private canRetrySameSeed = true;
  private currentSeed: number | null = null;
  private copySeedTimer: number | null = null;
  private destroyed = false;

  constructor(callbacks: PauseOverlayCallbacks, options: PauseOverlayOptions = {}) {
    this.callbacks = callbacks;
    this.ensureStylesInjected();

    const host = options.container ?? document.getElementById('app') ?? document.body;

    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'bl-pause-backdrop';
    this.backdropEl.dataset.testid = 'pause-overlay-backdrop';
    this.backdropEl.setAttribute('role', 'dialog');
    this.backdropEl.setAttribute('aria-modal', 'true');
    this.backdropEl.setAttribute('aria-label', '战局暂停菜单');

    this.bindListener(this.backdropEl, 'pointerdown', (ev) => {
      ev.stopPropagation();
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
      const shouldResume = this.pointerDownOnBackdrop && ev.target === this.backdropEl && this.open;
      this.pointerDownOnBackdrop = false;
      if (shouldResume) {
        this.callbacks.onResume();
      }
    });

    this.cardEl = document.createElement('div');
    this.cardEl.className = 'bl-pause-card';
    this.cardEl.dataset.testid = 'pause-overlay-card';
    this.bindListener(this.cardEl, 'pointerdown', (ev) => {
      this.pointerDownOnBackdrop = false;
      ev.stopPropagation();
    });

    // Header
    const head = document.createElement('div');
    head.className = 'bl-pause-head';

    const titleRow = document.createElement('div');
    titleRow.className = 'bl-pause-title-row';
    const titleLeft = document.createElement('div');
    titleLeft.className = 'bl-pause-title-left';
    const titleEl = document.createElement('div');
    titleEl.className = 'bl-pause-title';
    titleEl.textContent = '战局已暂停';
    this.phasePillEl = document.createElement('span');
    this.phasePillEl.className = 'bl-pause-phase-pill';
    this.phasePillEl.textContent = '备战阶段';
    titleLeft.append(titleEl, this.phasePillEl);
    titleRow.append(titleLeft);

    const metaRow = document.createElement('div');
    metaRow.className = 'bl-pause-meta-row';
    this.metaEl = document.createElement('span');
    this.metaEl.className = 'bl-pause-meta';
    this.metaEl.dataset.testid = 'pause-meta-text';
    this.metaEl.textContent = '烽垣三路 · 第 1/20 波';

    this.copySeedBtn = document.createElement('button');
    this.copySeedBtn.type = 'button';
    this.copySeedBtn.className = 'bl-pause-copy-seed';
    this.copySeedBtn.dataset.testid = 'pause-copy-seed';
    this.copySeedBtn.textContent = '复制种子';
    this.copySeedBtn.title = '复制当前确定性种子号';
    this.bindListener(this.copySeedBtn, 'click', () => {
      this.copySeedBtn.blur();
      this.copyCurrentSeed();
    });
    metaRow.append(this.metaEl, this.copySeedBtn);

    this.mutatorStripEl = document.createElement('div');
    this.mutatorStripEl.className = 'bl-pause-mutator-strip';
    this.mutatorStripEl.dataset.testid = 'pause-mutator-strip';
    this.mutatorTagEl = document.createElement('span');
    this.mutatorTagEl.className = 'bl-pause-mutator-tag';
    this.mutatorDescEl = document.createElement('span');
    this.mutatorDescEl.className = 'bl-pause-mutator-desc';
    this.mutatorStripEl.append(this.mutatorTagEl, this.mutatorDescEl);

    this.doctrineStripEl = document.createElement('div');
    this.doctrineStripEl.className = 'bl-pause-doctrine-strip';
    this.doctrineStripEl.dataset.testid = 'pause-doctrine-strip';

    head.append(titleRow, metaRow, this.mutatorStripEl, this.doctrineStripEl);

    // Actions
    const actions = document.createElement('div');
    actions.className = 'bl-pause-actions';

    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'bl-pause-primary-btn';
    resumeBtn.dataset.testid = 'pause-resume';
    resumeBtn.textContent = '继续守垣（Esc / P）';
    this.bindListener(resumeBtn, 'click', () => {
      resumeBtn.blur();
      this.callbacks.onResume();
    });

    const subActions = document.createElement('div');
    subActions.className = 'bl-pause-sub-actions';

    if (this.callbacks.onRetrySameSeed) {
      const retrySameBtn = document.createElement('button');
      retrySameBtn.type = 'button';
      retrySameBtn.className = 'bl-pause-btn';
      retrySameBtn.dataset.testid = 'pause-retry-same-seed';
      retrySameBtn.textContent = '同种子重开';
      retrySameBtn.title = '使用当前确定性种子立刻重新开始本局';
      this.bindListener(retrySameBtn, 'click', () => {
        retrySameBtn.blur();
        this.callbacks.onRetrySameSeed?.();
      });
      subActions.append(retrySameBtn);
      this.retrySameSeedBtn = retrySameBtn;
    } else {
      this.retrySameSeedBtn = null;
    }

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'bl-pause-btn';
    restartBtn.dataset.testid = 'pause-restart';
    restartBtn.textContent = '重开一局';
    this.bindListener(restartBtn, 'click', () => {
      restartBtn.blur();
      this.callbacks.onRestart();
    });
    subActions.append(restartBtn);

    if (this.callbacks.onChangeSquad) {
      const changeSquadBtn = document.createElement('button');
      changeSquadBtn.type = 'button';
      changeSquadBtn.className = 'bl-pause-btn';
      changeSquadBtn.dataset.testid = 'pause-change-squad';
      changeSquadBtn.textContent = '更换阵容';
      this.bindListener(changeSquadBtn, 'click', () => {
        changeSquadBtn.blur();
        this.callbacks.onChangeSquad?.();
      });
      subActions.append(changeSquadBtn);
    }

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'bl-pause-btn';
    this.muteBtn.dataset.testid = 'pause-toggle-mute';
    this.muteBtn.textContent = '音效开 M';
    this.bindListener(this.muteBtn, 'click', () => {
      this.muteBtn.blur();
      this.callbacks.onToggleMute();
    });
    subActions.append(this.muteBtn);

    actions.append(resumeBtn, subActions);

    if (this.callbacks.onVolumeChange) {
      const volRow = document.createElement('div');
      volRow.className = 'bl-pause-volume-row';
      volRow.dataset.testid = 'pause-volume-row';

      const volLabel = document.createElement('span');
      volLabel.className = 'bl-pause-volume-label';
      volLabel.textContent = '音效音量';

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'bl-pause-volume-slider';
      slider.dataset.testid = 'pause-volume-slider';
      slider.setAttribute('min', '0');
      slider.setAttribute('max', '100');
      slider.setAttribute('step', '5');
      slider.setAttribute('aria-label', '音效音量');
      slider.value = '100';

      const valEl = document.createElement('span');
      valEl.className = 'bl-pause-volume-val';
      valEl.dataset.testid = 'pause-volume-value';
      valEl.textContent = '100%';

      this.bindListener(slider, 'input', () => {
        const parsed = Number(slider.value);
        if (Number.isFinite(parsed)) {
          const clamped = Math.max(0, Math.min(100, Math.round(parsed)));
          this.volumePct = clamped;
          this.syncVolumeReadout();
          this.callbacks.onVolumeChange?.(clamped);
        }
      });

      volRow.append(volLabel, slider, valEl);
      actions.append(volRow);
      this.volumeSliderEl = slider;
      this.volumeValueEl = valEl;
    } else {
      this.volumeSliderEl = null;
      this.volumeValueEl = null;
    }

    // Keybind reference card
    const keysBox = document.createElement('div');
    keysBox.className = 'bl-pause-keys-box';
    keysBox.dataset.testid = 'pause-keybinds';
    const keysHead = document.createElement('div');
    keysHead.className = 'bl-pause-keys-head';
    const keysTitle = document.createElement('span');
    keysTitle.textContent = '战场操作与快捷键一览';
    const keysNote = document.createElement('span');
    keysNote.className = 'bl-pause-keys-note';
    keysNote.textContent = '暂停期间确定性时间完全冻结';
    keysHead.append(keysTitle, keysNote);

    const keysGrid = document.createElement('div');
    keysGrid.className = 'bl-pause-keys-grid';
    for (let i = 0; i < KEYBIND_ENTRIES.length; i++) {
      const entry = KEYBIND_ENTRIES[i];
      const row = document.createElement('div');
      row.className = 'bl-pause-key-row';
      const cap = document.createElement('span');
      cap.className = 'bl-pause-key-cap';
      cap.textContent = entry.key;
      const desc = document.createElement('span');
      desc.className = 'bl-pause-key-desc';
      desc.textContent = entry.label;
      row.append(cap, desc);
      keysGrid.append(row);
    }
    keysBox.append(keysHead, keysGrid);

    this.cardEl.append(head, actions, keysBox);
    this.backdropEl.append(this.cardEl);
    host.append(this.backdropEl);
  }

  isOpen(): boolean {
    return !this.destroyed && this.open;
  }

  setOpen(open: boolean, snapshot?: PauseOverlaySnapshot): void {
    if (this.destroyed) {
      return;
    }
    this.open = open;
    this.pointerDownOnBackdrop = false;
    this.backdropEl.classList.toggle('is-open', open);
    if (!open) {
      this.clearCopySeedFeedback();
      return;
    }
    if (snapshot) {
      this.syncSnapshot(snapshot);
    }
  }

  setMuted(muted: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.muted = Boolean(muted);
    this.muteBtn.textContent = this.muted ? '音效关 M' : '音效开 M';
    this.syncVolumeReadout();
  }

  setVolumePct(volumePct: number): void {
    if (this.destroyed || !Number.isFinite(volumePct)) {
      return;
    }
    this.volumePct = Math.max(0, Math.min(100, Math.round(volumePct)));
    if (this.volumeSliderEl) {
      this.volumeSliderEl.value = String(this.volumePct);
    }
    this.syncVolumeReadout();
  }

  private syncVolumeReadout(): void {
    if (!this.volumeValueEl) {
      return;
    }
    const effectivelyMuted = this.muted || this.volumePct <= 0;
    this.volumeValueEl.classList.toggle('is-muted', effectivelyMuted);
    this.volumeValueEl.textContent = this.muted ? '已静音' : `${this.volumePct}%`;
  }

  setCanRetrySameSeed(canRetry: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.canRetrySameSeed = canRetry;
    this.retrySameSeedBtn?.classList.toggle('is-hidden', !canRetry);
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }
    this.open = false;
    this.pointerDownOnBackdrop = false;
    this.currentSeed = null;
    this.clearCopySeedFeedback();
    this.mutatorStripEl.classList.remove('is-visible');
    this.doctrineStripEl.classList.remove('is-visible');
    this.doctrineStripEl.textContent = '';
    this.backdropEl.classList.remove('is-open');
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.clearCopySeedFeedback();
    this.open = false;
    this.pointerDownOnBackdrop = false;
    this.destroyed = true;

    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners.length = 0;
    this.backdropEl.remove();

    activePauseOverlayCount = Math.max(0, activePauseOverlayCount - 1);
    if (activePauseOverlayCount === 0 && typeof document !== 'undefined') {
      document.getElementById(STYLE_ELEMENT_ID)?.remove();
    }
  }

  private syncSnapshot(snapshot: PauseOverlaySnapshot): void {
    const isWave = snapshot.phase === 'wave';
    this.phasePillEl.textContent = isWave ? '夜潮交战中' : '备战阶段';
    this.phasePillEl.classList.toggle('is-wave', isWave);

    const mapName =
      snapshot.mode === 'm0_single_lane' ? '单路演武' : getBattlefieldMapConfig(snapshot.mapId).name;
    const diffCfg = getDifficultyConfig(snapshot.difficulty);
    const dailyPrefix = snapshot.dailyChallengeDateKey
      ? `每日 ${snapshot.dailyChallengeDateKey} · `
      : '';
    const diffPart = snapshot.mode === 'standard_three_lane' ? `${diffCfg.badgeLabel} · ` : '';
    const timeText = formatMatchDuration(snapshot.durationSec);
    this.metaEl.textContent = `${dailyPrefix}${mapName} · ${diffPart}第 ${snapshot.wave}/${snapshot.maxWaves} 波 · ${timeText} · 种子 #${snapshot.seed}`;

    const activeMutator =
      snapshot.mode === 'standard_three_lane' &&
      snapshot.mutator &&
      snapshot.mutator !== DEFAULT_MUTATOR
        ? getMutatorConfig(snapshot.mutator)
        : null;
    this.mutatorStripEl.classList.toggle('is-visible', activeMutator !== null);
    if (activeMutator) {
      this.mutatorTagEl.textContent = `✦ ${activeMutator.badgeLabel}`;
      this.mutatorDescEl.textContent = activeMutator.description;
    }

    const activeDoctrines =
      snapshot.mode === 'standard_three_lane' && snapshot.activeDoctrines
        ? snapshot.activeDoctrines
        : [];
    this.doctrineStripEl.classList.toggle('is-visible', activeDoctrines.length > 0);
    this.doctrineStripEl.textContent = '';
    if (activeDoctrines.length > 0) {
      const lbl = document.createElement('span');
      lbl.textContent = '已激活军策：';
      this.doctrineStripEl.append(lbl);
      for (let i = 0; i < activeDoctrines.length; i++) {
        const cfg = getDoctrineConfig(activeDoctrines[i]);
        const pill = document.createElement('span');
        pill.className = 'bl-pause-doctrine-pill';
        pill.textContent = `✦ ${cfg.label}`;
        pill.title = cfg.detail;
        this.doctrineStripEl.append(pill);
      }
    }

    if (this.currentSeed !== snapshot.seed) {
      this.currentSeed = snapshot.seed;
      this.clearCopySeedFeedback();
    }
    this.copySeedBtn.title = `复制本局确定性种子 #${snapshot.seed}`;
    this.retrySameSeedBtn?.classList.toggle(
      'is-hidden',
      !this.canRetrySameSeed || snapshot.dailyChallengeDateKey !== null,
    );
  }

  private clearCopySeedFeedback(): void {
    if (this.copySeedTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.copySeedTimer);
    }
    this.copySeedTimer = null;
    this.copySeedBtn.textContent = '复制种子';
    this.copySeedBtn.classList.remove('is-copied');
  }

  private copyCurrentSeed(): void {
    if (this.destroyed || this.currentSeed === null) {
      return;
    }
    const seedText = String(this.currentSeed);
    const showCopied = (): void => {
      if (this.destroyed) {
        return;
      }
      if (this.copySeedTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(this.copySeedTimer);
      }
      this.copySeedBtn.textContent = '已复制 ✓';
      this.copySeedBtn.classList.add('is-copied');
      if (typeof window !== 'undefined') {
        this.copySeedTimer = window.setTimeout(() => {
          this.copySeedTimer = null;
          if (!this.destroyed) {
            this.copySeedBtn.textContent = '复制种子';
            this.copySeedBtn.classList.remove('is-copied');
          }
        }, 1800);
      }
    };
    const fallbackCopy = (): void => {
      if (typeof document === 'undefined' || !document.body) {
        return;
      }
      const ta = document.createElement('textarea');
      ta.value = seedText;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.append(ta);
      let copied = false;
      try {
        ta.select();
        copied = document.execCommand?.('copy') === true;
      } catch {
        copied = false;
      } finally {
        ta.remove();
      }
      if (copied) {
        showCopied();
      }
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(seedText).then(showCopied, fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  private ensureStylesInjected(): void {
    activePauseOverlayCount += 1;
    if (typeof document === 'undefined') {
      return;
    }
    const existing = document.getElementById(STYLE_ELEMENT_ID);
    if (!existing) {
      const style = document.createElement('style');
      style.id = STYLE_ELEMENT_ID;
      style.textContent = PAUSE_CSS;
      document.head.append(style);
    } else if (existing.textContent !== PAUSE_CSS) {
      existing.textContent = PAUSE_CSS;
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
