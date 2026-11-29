import { getHeroDefinition, getSkillRankIndex } from '../data/heroes';
import type { HeroDefinition, HeroId, SkillDefinition, SkillSlot } from '../data/types';
import {
  SIM_TICK_RATE,
  type SimWorldView,
  type UnitState,
} from '../sim/contracts';
import type { IronwallHudSnapshot } from '../sim/heroes/ironwall';
import type { LanternkeeperHudSnapshot } from '../sim/heroes/lanternkeeper';
import { isCanonicalHeroId, sanitizeHeroLevel } from '../sim/heroes/leveling';
import type { NightswallowHudSnapshot } from '../sim/heroes/nightswallow';
import type { StarsparkHudSnapshot } from '../sim/heroes/starspark';
import type { TidebreakerHudSnapshot } from '../sim/heroes/tidebreaker';
import type { WindplumeHudSnapshot } from '../sim/heroes/windplume';
import { computeEffectiveCooldown } from '../sim/items/stats';
import { renderHeroSilhouetteSvg, renderSkillGlyphSvg } from './icons';
import './skillBar.css';

export interface HeroHudSnapshots {
  readonly windplume?: WindplumeHudSnapshot;
  readonly ironwall?: IronwallHudSnapshot;
  readonly tidebreaker?: TidebreakerHudSnapshot;
  readonly nightswallow?: NightswallowHudSnapshot;
  readonly starspark?: StarsparkHudSnapshot;
  readonly lanternkeeper?: LanternkeeperHudSnapshot;
}

export interface SkillSlotViewModel {
  readonly slot: SkillSlot;
  readonly keyLabel: 'Q' | 'F' | 'E' | 'R';
  readonly def: SkillDefinition;
  readonly unlocked: boolean;
  readonly rank: number;
  readonly maxRank: number;
  readonly manaCost: number;
  readonly hasEnoughMana: boolean;
  readonly cooldownSeconds: number;
  readonly maxCooldownSeconds: number;
  readonly activeBuffSeconds: number;
}

export interface SkillBarViewModel {
  readonly heroDef: HeroDefinition;
  readonly level: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly mana: number;
  readonly maxMana: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly alive: boolean;
  readonly slots: readonly SkillSlotViewModel[];
  readonly windplume?: WindplumeHudSnapshot;
  readonly ironwall?: IronwallHudSnapshot;
  readonly tidebreaker?: TidebreakerHudSnapshot;
  readonly nightswallow?: NightswallowHudSnapshot;
  readonly starspark?: StarsparkHudSnapshot;
  readonly lanternkeeper?: LanternkeeperHudSnapshot;
}

export interface SkillBarActions {
  readonly onCastSkill: (slot: SkillSlot) => void;
  readonly onHoverSkill?: (slot: SkillSlot | null) => void;
}

export interface SkillBarHandle {
  update(vm: SkillBarViewModel): void;
  setTooltipSlot(slot: SkillSlot | null): void;
  destroy(): void;
}

const SLOTS: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];

/**
 * 键位规范（制作人 20:02 拍板）：WASD 移动占用 W 键，二技能（W 槽）键帽统一显示为 F。
 */
export const SKILL_KEY_LABEL: Readonly<Record<SkillSlot, 'Q' | 'F' | 'E' | 'R'>> = Object.freeze({
  Q: 'Q',
  W: 'F',
  E: 'E',
  R: 'R',
});

function finiteNonNegative(val: number | undefined, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.max(0, val) : fallback;
}

function normalizeSnapshots(
  extra?: WindplumeHudSnapshot | HeroHudSnapshots,
): HeroHudSnapshots {
  if (!extra) {
    return {};
  }
  if ('windStacks' in extra) {
    return { windplume: extra };
  }
  return extra;
}

export function buildSkillBarViewModel(
  hero: UnitState,
  extra?: WindplumeHudSnapshot | HeroHudSnapshots,
): SkillBarViewModel | null {
  if (!isCanonicalHeroId(hero.heroId)) {
    return null;
  }
  const heroDef = getHeroDefinition(hero.heroId);
  const level = sanitizeHeroLevel(hero.level);
  const cooldowns = hero.skillCooldownTicks ?? { Q: 0, W: 0, E: 0, R: 0 };
  const safeMana = finiteNonNegative(hero.mana, 0);
  const cdr = finiteNonNegative(hero.cooldownReduction, 0);
  const snaps = normalizeSnapshots(extra);
  const windplume = heroDef.id === 'windplume' ? snaps.windplume : undefined;
  const ironwall = heroDef.id === 'ironwall' ? snaps.ironwall : undefined;
  const tidebreaker = heroDef.id === 'tidebreaker' ? snaps.tidebreaker : undefined;
  const nightswallow = heroDef.id === 'nightswallow' ? snaps.nightswallow : undefined;
  const starspark = heroDef.id === 'starspark' ? snaps.starspark : undefined;
  const lanternkeeper = heroDef.id === 'lanternkeeper' ? snaps.lanternkeeper : undefined;

  const slots: SkillSlotViewModel[] = SLOTS.map((slot) => {
    const def = heroDef.skills[slot];
    const rankIdx = getSkillRankIndex(slot, level);
    const unlocked = rankIdx >= 0;
    const rank = unlocked ? rankIdx + 1 : 0;
    const isFreeQ2 = heroDef.id === 'tidebreaker' && slot === 'Q' && Boolean(tidebreaker?.q2Ready);
    const manaCost = isFreeQ2
      ? 0
      : unlocked
        ? (def.manaCost[rankIdx] ?? 0)
        : (def.manaCost[0] ?? 0);
    const baseCd = unlocked ? (def.cooldown[rankIdx] ?? 1) : (def.cooldown[0] ?? 1);
    const maxCooldownSeconds = Math.max(0.01, computeEffectiveCooldown(baseCd, cdr));
    const cdTicks = finiteNonNegative(cooldowns[slot], 0);
    const cooldownSeconds = cdTicks / SIM_TICK_RATE;

    let activeBuffSeconds = 0;
    if (windplume) {
      if (slot === 'W') activeBuffSeconds = finiteNonNegative(windplume.wRangeBuffRemainingSeconds);
      if (slot === 'E') activeBuffSeconds = finiteNonNegative(windplume.eBuffRemainingSeconds);
    } else if (ironwall) {
      if (slot === 'W') activeBuffSeconds = finiteNonNegative(ironwall.wFortifyRemainingSeconds);
      if (slot === 'R' && ironwall.activeSealRings > 0) activeBuffSeconds = 1;
    } else if (tidebreaker) {
      if (slot === 'Q' && tidebreaker.q2Ready) {
        activeBuffSeconds = Math.max(0.1, finiteNonNegative(tidebreaker.q2RemainingSeconds));
      }
      if (slot === 'W') activeBuffSeconds = finiteNonNegative(tidebreaker.stanceRemainingSeconds);
    } else if (nightswallow) {
      if (slot === 'W') activeBuffSeconds = finiteNonNegative(nightswallow.wBuffRemainingSeconds);
      if (slot === 'E') activeBuffSeconds = finiteNonNegative(nightswallow.eVeilRemainingSeconds);
      if (slot === 'R') activeBuffSeconds = finiteNonNegative(nightswallow.rEscapeRemainingSeconds);
    } else if (starspark) {
      if (slot === 'W' && starspark.activeTrailCount > 0) activeBuffSeconds = 1;
      if (slot === 'R' && (starspark.pendingMeteorCount > 0 || starspark.activeCraterCount > 0)) {
        activeBuffSeconds = 1;
      }
    } else if (lanternkeeper) {
      if (slot === 'E' && lanternkeeper.activePathCount > 0) activeBuffSeconds = 1;
      if (slot === 'R' && lanternkeeper.eternalInvulnActiveCount > 0) activeBuffSeconds = 1;
    }

    return {
      slot,
      keyLabel: SKILL_KEY_LABEL[slot],
      def,
      unlocked,
      rank,
      maxRank: def.maxRank,
      manaCost,
      hasEnoughMana: safeMana >= manaCost,
      cooldownSeconds,
      maxCooldownSeconds,
      activeBuffSeconds,
    };
  });

  return {
    heroDef,
    level,
    hp: Math.round(finiteNonNegative(hero.hp, 0)),
    maxHp: Math.max(1, Math.round(finiteNonNegative(hero.maxHp, 1))),
    shield: Math.round(finiteNonNegative(hero.shield, 0)),
    mana: Math.round(safeMana),
    maxMana: Math.max(1, Math.round(finiteNonNegative(hero.maxMana, 1))),
    xp: Math.round(finiteNonNegative(hero.xp, 0)),
    xpToNext: Math.round(finiteNonNegative(hero.xpToNext, 0)),
    alive: Boolean(hero.alive),
    slots,
    ...(windplume ? { windplume } : {}),
    ...(ironwall ? { ironwall } : {}),
    ...(tidebreaker ? { tidebreaker } : {}),
    ...(nightswallow ? { nightswallow } : {}),
    ...(starspark ? { starspark } : {}),
    ...(lanternkeeper ? { lanternkeeper } : {}),
  };
}

export function buildPlayerSkillBarFromWorld(
  world: SimWorldView,
  extra?: WindplumeHudSnapshot | HeroHudSnapshots,
): SkillBarViewModel | null {
  const playerHero = world.units.find((u) => u.id === world.playerHeroId);
  if (!playerHero) {
    return null;
  }
  return buildSkillBarViewModel(playerHero, extra);
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildStackPipsHtml(litCount: number, maxCount: number): string {
  let html = '';
  for (let i = 0; i < maxCount; i += 1) {
    html += `<span class="bl-stack-pip${i < litCount ? ' bl-stack-pip--lit' : ''}"></span>`;
  }
  return html;
}

/**
 * 渲染技能栏悬停战术提示浮卡 HTML（纯函数，主动技能展示完整 detail + 阶位强化要点，键位严格 Q/F/E/R）。
 */
export function renderSkillBarTooltipHtml(
  vm: SkillBarViewModel,
  target: SkillSlot | 'P',
): string {
  if (target === 'P') {
    const passiveDetail =
      (vm.heroDef.passive.detail ?? '').trim() || vm.heroDef.passive.summary;
    return `
      <div class="bl-tooltip-head">
        <span class="bl-tooltip-title">[被动] ${escapeHtml(vm.heroDef.passive.name)}</span>
        <span class="bl-tooltip-meta">${escapeHtml(vm.heroDef.name)} · ${escapeHtml(vm.heroDef.title)}</span>
      </div>
      <div class="bl-tooltip-summary">${escapeHtml(passiveDetail)}</div>
    `;
  }

  const slotVm = vm.slots.find((s) => s.slot === target);
  if (!slotVm) {
    return '';
  }

  const displayName =
    vm.heroDef.id === 'tidebreaker' &&
    slotVm.slot === 'Q' &&
    vm.tidebreaker?.q2Ready
      ? '回潮斩'
      : slotVm.def.name;
  const safeMaxCd = finiteNonNegative(slotVm.maxCooldownSeconds, 0);
  const cdText = `${safeMaxCd.toFixed(1).replace(/\.0$/, '')}s`;
  const safeRank = Math.round(finiteNonNegative(slotVm.rank, 0));
  const safeMaxRank = Math.round(finiteNonNegative(slotVm.maxRank, 0));
  const safeUnlockLevel = Math.round(finiteNonNegative(slotVm.def.unlockLevel, 1));
  const safeManaCost = Math.round(finiteNonNegative(slotVm.manaCost, 0));
  const rankLabel = slotVm.unlocked
    ? `${safeRank}/${safeMaxRank} 阶`
    : `Lv.${safeUnlockLevel} 解锁`;
  const detailText =
    (slotVm.def.detail ?? '').trim() || slotVm.def.summary;
  const upgradeNoteText = (slotVm.def.upgradeNote ?? '').trim();
  const isUlt = slotVm.slot === 'R';
  const upgradeHtml = upgradeNoteText
    ? `<div class="bl-tooltip-upgrade${isUlt ? ' bl-tooltip-upgrade--ult' : ''}" data-role="tooltip-upgrade">
        <span class="bl-tooltip-upgrade-tag">${isUlt ? '阶位亮点' : '阶位强化'}</span>
        <span class="bl-tooltip-upgrade-text">${escapeHtml(upgradeNoteText)}</span>
      </div>`
    : '';
  const keyLabel = escapeHtml(SKILL_KEY_LABEL[slotVm.slot] ?? slotVm.keyLabel ?? '');

  return `
    <div class="bl-tooltip-head">
      <span class="bl-tooltip-title">[${keyLabel}] ${escapeHtml(displayName)}</span>
      <span class="bl-tooltip-meta">${rankLabel} · 法力 ${safeManaCost} · 冷却 ${cdText}</span>
    </div>
    <div class="bl-tooltip-summary">${escapeHtml(detailText)}</div>
    ${upgradeHtml}
    <div class="bl-tooltip-tactics">
      <div class="bl-tactic-box bl-tactic-box--do">
        <span class="bl-tactic-label">何时施放</span>
        ${escapeHtml(slotVm.def.whenToCast)}
      </div>
      <div class="bl-tactic-box bl-tactic-box--dont">
        <span class="bl-tactic-label">何时留手</span>
        ${escapeHtml(slotVm.def.whenNotToCast)}
      </div>
    </div>
  `;
}

/**
 * 挂载「烽火与星图」技能栏组件（零外部依赖，纯 DOM + 程序化 SVG，键位统一 Q/F/E/R）。
 * 使用 aria-disabled 替代原生 button.disabled，确保未解锁/冷却/缺蓝技能始终可悬停查看战术提示且不卡死浮卡。
 */
export function mountSkillBar(
  container: HTMLElement,
  actions: SkillBarActions,
): SkillBarHandle {
  const root = document.createElement('div');
  root.className = 'bl-skillbar-root';
  root.innerHTML = `
    <div class="bl-tooltip" data-role="tooltip" aria-live="polite"></div>
    <div class="bl-skillbar-shell" data-testid="skillbar-shell">
      <div class="bl-hero-panel">
        <div class="bl-hero-emblem-wrap">
          <div class="bl-hero-emblem" data-role="emblem">
            <div data-role="emblem-svg"></div>
          </div>
          <span class="bl-level-badge" data-role="level">Lv.1</span>
        </div>
        <div class="bl-hero-vitals">
          <div class="bl-hero-header">
            <span class="bl-hero-name" data-role="hero-name"></span>
            <span class="bl-hero-title" data-role="hero-title"></span>
          </div>
          <div class="bl-bar-track">
            <div class="bl-bar-fill bl-bar-fill--hp" data-role="hp-fill" style="width:100%"></div>
            <div class="bl-bar-shield" data-role="shield-fill" style="width:0%"></div>
            <div class="bl-bar-label"><span>生命</span><span data-role="hp-text">0 / 0</span></div>
          </div>
          <div class="bl-bar-track">
            <div class="bl-bar-fill bl-bar-fill--mana" data-role="mana-fill" style="width:100%"></div>
            <div class="bl-bar-label"><span>法力</span><span data-role="mana-text">0 / 0</span></div>
          </div>
          <div class="bl-xp-track" title="经验进度">
            <div class="bl-xp-fill" data-role="xp-fill" style="width:0%"></div>
          </div>
        </div>
      </div>

      <div class="bl-skills-column">
        <div class="bl-passive-row" data-role="passive-row">
          <div class="bl-passive-identity">
            <span data-role="passive-svg"></span>
            <span class="bl-passive-name" data-role="passive-name"></span>
            <div class="bl-stack-pips" data-role="stack-pips"></div>
          </div>
          <div class="bl-status-tags" data-role="status-tags"></div>
        </div>
        <div class="bl-slots-row" data-role="slots-row"></div>
      </div>
    </div>
  `;

  container.appendChild(root);

  const shell = root.querySelector<HTMLElement>('[data-testid="skillbar-shell"]')!;
  const tooltipEl = root.querySelector<HTMLElement>('[data-role="tooltip"]')!;
  const emblemSvgEl = root.querySelector<HTMLElement>('[data-role="emblem-svg"]')!;
  const levelEl = root.querySelector<HTMLElement>('[data-role="level"]')!;
  const heroNameEl = root.querySelector<HTMLElement>('[data-role="hero-name"]')!;
  const heroTitleEl = root.querySelector<HTMLElement>('[data-role="hero-title"]')!;
  const hpFillEl = root.querySelector<HTMLElement>('[data-role="hp-fill"]')!;
  const shieldFillEl = root.querySelector<HTMLElement>('[data-role="shield-fill"]')!;
  const hpTextEl = root.querySelector<HTMLElement>('[data-role="hp-text"]')!;
  const manaFillEl = root.querySelector<HTMLElement>('[data-role="mana-fill"]')!;
  const manaTextEl = root.querySelector<HTMLElement>('[data-role="mana-text"]')!;
  const xpFillEl = root.querySelector<HTMLElement>('[data-role="xp-fill"]')!;
  const passiveRowEl = root.querySelector<HTMLElement>('[data-role="passive-row"]')!;
  const passiveSvgEl = root.querySelector<HTMLElement>('[data-role="passive-svg"]')!;
  const passiveNameEl = root.querySelector<HTMLElement>('[data-role="passive-name"]')!;
  const stackPipsEl = root.querySelector<HTMLElement>('[data-role="stack-pips"]')!;
  const statusTagsEl = root.querySelector<HTMLElement>('[data-role="status-tags"]')!;
  const slotsRowEl = root.querySelector<HTMLElement>('[data-role="slots-row"]')!;

  let lastVm: SkillBarViewModel | null = null;
  let renderedHeroId: HeroId | null = null;
  let hoveredTarget: SkillSlot | 'P' | null = null;
  let lastTooltipKey = '';
  let lastPipsKey = '';
  let lastTagsHtml = '';

  interface SlotEls {
    button: HTMLButtonElement;
    manaEl: HTMLElement;
    iconEl: HTMLElement;
    nameEl: HTMLElement;
    ranksEl: HTMLElement;
    cdCurtainEl: HTMLElement;
    cdBarEl: HTMLElement;
    cdTextEl: HTMLElement;
    ready: boolean;
    lastRankKey: string;
  }

  const slotElements = new Map<SkillSlot, SlotEls>();

  function setHovered(target: SkillSlot | 'P' | null): void {
    if (hoveredTarget === target && target === null) {
      return;
    }
    hoveredTarget = target;
    actions.onHoverSkill?.(target === 'P' ? null : target);
    renderTooltip();
  }

  passiveRowEl.addEventListener('mouseenter', () => setHovered('P'));
  passiveRowEl.addEventListener('mouseleave', () => {
    if (hoveredTarget === 'P') setHovered(null);
  });

  for (const slot of SLOTS) {
    const keyLabel = SKILL_KEY_LABEL[slot];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bl-skill-btn${slot === 'R' ? ' bl-skill-btn--ult' : ''}`;
    btn.dataset.slot = slot;
    btn.dataset.key = keyLabel;
    btn.dataset.testid = `skill-btn-${slot}`;
    btn.setAttribute('aria-disabled', 'false');
    btn.innerHTML = `
      <div class="bl-skill-top">
        <span class="bl-keycap">${keyLabel}</span>
        <span class="bl-mana-tag" data-role="mana">0</span>
      </div>
      <div class="bl-skill-icon" data-role="icon"></div>
      <div class="bl-skill-name" data-role="name"></div>
      <div class="bl-rank-dots" data-role="ranks"></div>
      <div class="bl-cd-curtain" data-role="cd-curtain" style="display:none">
        <div class="bl-cd-bar" data-role="cd-bar" style="height:0%"></div>
        <span class="bl-cd-text" data-role="cd-text"></span>
      </div>
    `;

    const els: SlotEls = {
      button: btn,
      manaEl: btn.querySelector<HTMLElement>('[data-role="mana"]')!,
      iconEl: btn.querySelector<HTMLElement>('[data-role="icon"]')!,
      nameEl: btn.querySelector<HTMLElement>('[data-role="name"]')!,
      ranksEl: btn.querySelector<HTMLElement>('[data-role="ranks"]')!,
      cdCurtainEl: btn.querySelector<HTMLElement>('[data-role="cd-curtain"]')!,
      cdBarEl: btn.querySelector<HTMLElement>('[data-role="cd-bar"]')!,
      cdTextEl: btn.querySelector<HTMLElement>('[data-role="cd-text"]')!,
      ready: false,
      lastRankKey: '',
    };

    btn.addEventListener('click', () => {
      btn.blur();
      if (els.ready) {
        actions.onCastSkill(slot);
      }
    });
    btn.addEventListener('mouseenter', () => setHovered(slot));
    btn.addEventListener('mouseleave', () => {
      if (hoveredTarget === slot) setHovered(null);
    });
    btn.addEventListener('focus', () => setHovered(slot));
    btn.addEventListener('blur', () => {
      if (hoveredTarget === slot) setHovered(null);
    });

    slotsRowEl.appendChild(btn);
    slotElements.set(slot, els);
  }

  function renderTooltip(): void {
    if (!hoveredTarget || !lastVm) {
      if (lastTooltipKey !== '') {
        lastTooltipKey = '';
        tooltipEl.classList.remove('bl-tooltip--visible');
      }
      return;
    }

    if (hoveredTarget === 'P') {
      const pKey = `${lastVm.heroDef.id}:P:${lastVm.heroDef.passive.name}:${lastVm.heroDef.passive.detail}:${lastVm.heroDef.passive.summary}`;
      if (pKey !== lastTooltipKey) {
        lastTooltipKey = pKey;
        tooltipEl.innerHTML = renderSkillBarTooltipHtml(lastVm, 'P');
      }
      tooltipEl.classList.add('bl-tooltip--visible');
      return;
    }

    const slotVm = lastVm.slots.find((s) => s.slot === hoveredTarget);
    if (!slotVm) {
      lastTooltipKey = '';
      tooltipEl.classList.remove('bl-tooltip--visible');
      return;
    }
    const displayName =
      lastVm.heroDef.id === 'tidebreaker' &&
      slotVm.slot === 'Q' &&
      lastVm.tidebreaker?.q2Ready
        ? '回潮斩'
        : slotVm.def.name;
    const safeMaxCd = finiteNonNegative(slotVm.maxCooldownSeconds, 0);
    const tooltipKey = `${lastVm.heroDef.id}:${slotVm.slot}:${displayName}:${slotVm.unlocked}:${slotVm.rank}:${slotVm.manaCost}:${safeMaxCd.toFixed(1)}:${slotVm.def.detail}:${slotVm.def.upgradeNote}`;
    if (tooltipKey === lastTooltipKey) {
      tooltipEl.classList.add('bl-tooltip--visible');
      return;
    }
    lastTooltipKey = tooltipKey;

    tooltipEl.innerHTML = renderSkillBarTooltipHtml(lastVm, hoveredTarget);
    tooltipEl.classList.add('bl-tooltip--visible');
  }

  function update(vm: SkillBarViewModel): void {
    lastVm = vm;

    if (renderedHeroId !== vm.heroDef.id) {
      renderedHeroId = vm.heroDef.id;
      lastTooltipKey = '';
      lastPipsKey = '';
      lastTagsHtml = '';
      shell.style.setProperty('--bl-hero-color', vm.heroDef.signatureColor);
      emblemSvgEl.innerHTML = renderHeroSilhouetteSvg(
        vm.heroDef.silhouette,
        vm.heroDef.signatureColor,
        vm.heroDef.accentColor,
      );
      heroNameEl.textContent = vm.heroDef.name;
      heroTitleEl.textContent = vm.heroDef.title;
      passiveSvgEl.innerHTML = renderSkillGlyphSvg(
        vm.heroDef.id,
        'P',
        vm.heroDef.signatureColor,
      );
      passiveNameEl.textContent = vm.heroDef.passive.name;

      for (const slotVm of vm.slots) {
        const els = slotElements.get(slotVm.slot);
        if (!els) continue;
        els.iconEl.innerHTML = renderSkillGlyphSvg(
          vm.heroDef.id,
          slotVm.slot,
          slotVm.slot === 'R' ? '#f2b84b' : vm.heroDef.signatureColor,
        );
        els.nameEl.textContent = slotVm.def.name;
        els.lastRankKey = '';
      }
    }

    levelEl.textContent = `Lv.${vm.level}`;
    const hpPct = Math.min(100, Math.max(0, (vm.hp / vm.maxHp) * 100));
    const shieldPct = Math.min(100, Math.max(0, (vm.shield / vm.maxHp) * 100));
    const manaPct = Math.min(100, Math.max(0, (vm.mana / vm.maxMana) * 100));
    const xpPct =
      vm.xpToNext > 0 ? Math.min(100, Math.max(0, (vm.xp / vm.xpToNext) * 100)) : 100;

    hpFillEl.style.width = `${hpPct.toFixed(1)}%`;
    shieldFillEl.style.display = vm.shield > 0 ? 'block' : 'none';
    shieldFillEl.style.width = `${shieldPct.toFixed(1)}%`;
    hpTextEl.textContent =
      vm.shield > 0 ? `${vm.hp}+${vm.shield} / ${vm.maxHp}` : `${vm.hp} / ${vm.maxHp}`;
    manaFillEl.style.width = `${manaPct.toFixed(1)}%`;
    manaTextEl.textContent = `${vm.mana} / ${vm.maxMana}`;
    xpFillEl.style.width = `${xpPct.toFixed(1)}%`;

    if (vm.windplume) {
      const wp = vm.windplume;
      const pipsKey = `wp:${wp.windStacks}/${wp.maxWindStacks}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(wp.windStacks, wp.maxWindStacks);
      }

      const tags: string[] = [];
      const timerSuffix =
        wp.windStacks > 0 && wp.windRemainingSeconds > 0
          ? `·${wp.windRemainingSeconds.toFixed(1)}s`
          : '';
      tags.push(
        `<span class="bl-pill${wp.windStacks > 0 ? ' bl-pill--active' : ''}">风势 ${wp.windStacks}/${wp.maxWindStacks}${timerSuffix}</span>`,
      );
      tags.push(
        `<span class="bl-pill${wp.nextShotIsPiercing ? ' bl-pill--gold' : ''}">${wp.nextShotIsPiercing ? '贯风就绪' : `贯风 ${wp.shotsUntilPiercing}箭`}</span>`,
      );
      if (wp.eBuffRemainingSeconds > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">猎风 ${wp.eBuffRemainingSeconds.toFixed(1)}s</span>`,
        );
      }
      if (wp.wRangeBuffRemainingSeconds > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--active">射程+45</span>`,
        );
      }
      const nextTagsHtml = tags.join('');
      if (nextTagsHtml !== lastTagsHtml) {
        lastTagsHtml = nextTagsHtml;
        statusTagsEl.innerHTML = nextTagsHtml;
      }
    } else if (vm.ironwall) {
      const iw = vm.ironwall;
      const pipsKey = `iw:${iw.rockStacks}/${iw.maxRockStacks}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(iw.rockStacks, iw.maxRockStacks);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${iw.rockStacks > 0 ? ' bl-pill--gold' : ''}">岩契 ${iw.rockStacks}/${iw.maxRockStacks}${iw.passiveDrPercent > 0 ? ` (-${iw.passiveDrPercent}%伤)` : ''}</span>`,
      );
      if (iw.towerShieldShareActive) {
        tags.push('<span class="bl-pill bl-pill--active">护塔分盾</span>');
      }
      const wFortifySec = finiteNonNegative(iw.wFortifyRemainingSeconds);
      if (wFortifySec > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">玄甲 ${Math.max(0.1, wFortifySec).toFixed(1)}s</span>`,
        );
      }
      if (iw.lastTauntCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">嘲讽 ${iw.lastTauntCount}敌</span>`);
      }
      if (iw.activeSealRings > 0) {
        tags.push('<span class="bl-pill bl-pill--active">封岳定身</span>');
      }
      const nextTagsHtml = tags.join('');
      if (nextTagsHtml !== lastTagsHtml) {
        lastTagsHtml = nextTagsHtml;
        statusTagsEl.innerHTML = nextTagsHtml;
      }
    } else if (vm.tidebreaker) {
      const tb = vm.tidebreaker;
      const litPips = Math.max(0, Math.min(7, Math.floor(tb.missingHpPercent / 10)));
      const pipsKey = `tb:${litPips}/7`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 7);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${tb.passiveDamageBonusPercent > 0 ? ' bl-pill--gold' : ''}">逆潮 +${tb.passiveDamageBonusPercent}%伤</span>`,
      );
      if (tb.q2Ready) {
        tags.push(
          `<span class="bl-pill bl-pill--active">二段回潮 ${tb.q2RemainingSeconds.toFixed(1)}s</span>`,
        );
      }
      if (tb.stanceRemainingSeconds > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">饮潮 ${tb.stanceRemainingSeconds.toFixed(1)}s (蓄${tb.stanceStoredDamage})</span>`,
        );
      }
      if (tb.lastRKillCount > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">斩杀 ${tb.lastRKillCount} · 返${tb.lastRRefundPercent}%CD</span>`,
        );
      }
      const nextTagsHtml = tags.join('');
      if (nextTagsHtml !== lastTagsHtml) {
        lastTagsHtml = nextTagsHtml;
        statusTagsEl.innerHTML = nextTagsHtml;
      }
    } else if (vm.nightswallow) {
      const ns = vm.nightswallow;
      const litPips = ns.featherReady
        ? 4
        : Math.max(0, Math.min(4, Math.floor(ns.outOfCombatProgressRatio * 4)));
      const pipsKey = `ns:${litPips}/4`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 4);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${ns.featherReady ? ' bl-pill--gold' : ''}">${ns.featherReady ? '衔羽就绪' : `脱战蓄羽 ${Math.round(ns.outOfCombatProgressRatio * 100)}%`}</span>`,
      );
      if (ns.activeMarkedCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">印记 ${ns.activeMarkedCount}</span>`);
      }
      if (ns.wBuffRemainingSeconds > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">掠影 ${ns.wBuffRemainingSeconds.toFixed(1)}s</span>`);
      }
      if (ns.eVeilRemainingSeconds > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">羽幕 ${ns.eVeilRemainingSeconds.toFixed(1)}s</span>`);
      }
      if (ns.rEscapeRemainingSeconds > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">脱身 ${ns.rEscapeRemainingSeconds.toFixed(1)}s</span>`);
      }
      if (ns.wResetCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">重置F ×${ns.wResetCount}</span>`);
      }
      const nextTagsHtml = tags.join('');
      if (nextTagsHtml !== lastTagsHtml) {
        lastTagsHtml = nextTagsHtml;
        statusTagsEl.innerHTML = nextTagsHtml;
      }
    } else if (vm.starspark) {
      const ss = vm.starspark;
      const litPips =
        ss.maxStackEnemyCount > 0 ? 3 : Math.max(0, Math.min(2, ss.burningEnemyCount));
      const pipsKey = `ss:${litPips}/3`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 3);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${ss.burningEnemyCount > 0 ? ' bl-pill--gold' : ''}">星灼 ${ss.burningEnemyCount}敌</span>`,
      );
      if (ss.maxStackEnemyCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--active">满层殉爆 ${ss.maxStackEnemyCount}</span>`);
      }
      if (ss.activeTrailCount > 0) {
        tags.push('<span class="bl-pill bl-pill--active">焦土星轨</span>');
      }
      if (ss.pendingMeteorCount > 0) {
        tags.push('<span class="bl-pill bl-pill--gold">陨星预警</span>');
      } else if (ss.activeCraterCount > 0) {
        tags.push('<span class="bl-pill bl-pill--active">灼烧陨坑</span>');
      }
      if (ss.chainDetonationCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">星链 ×${ss.chainDetonationCount}</span>`);
      }
      const nextTagsHtml = tags.join('');
      if (nextTagsHtml !== lastTagsHtml) {
        lastTagsHtml = nextTagsHtml;
        statusTagsEl.innerHTML = nextTagsHtml;
      }
    } else if (vm.lanternkeeper) {
      const lk = vm.lanternkeeper;
      const litPips = (lk.afterglowActive ? 1 : 0) + (lk.afterglowAttackReady ? 1 : 0);
      const pipsKey = `lk:${litPips}/2`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        stackPipsEl.innerHTML = buildStackPipsHtml(litPips, 2);
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${lk.afterglowAttackReady ? ' bl-pill--gold' : lk.afterglowActive ? ' bl-pill--active' : ''}">${lk.afterglowAttackReady ? '光尘普攻就绪' : lk.afterglowActive ? '余辉回蓝中' : '余辉待触发'}</span>`,
      );
      if (lk.markedEnemyCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">余辉增伤 ${lk.markedEnemyCount}敌</span>`);
      }
      if (lk.activePathCount > 0) {
        tags.push('<span class="bl-pill bl-pill--active">引路风灯</span>');
      }
      if (lk.eternalInvulnActiveCount > 0) {
        tags.push(`<span class="bl-pill bl-pill--gold">长明无敌 ${lk.eternalInvulnActiveCount}人</span>`);
      }
      if (lk.lastWTargetKind === 'tower') {
        tags.push('<span class="bl-pill bl-pill--active">星盾护塔</span>');
      }
      const nextTagsHtml = tags.join('');
      if (nextTagsHtml !== lastTagsHtml) {
        lastTagsHtml = nextTagsHtml;
        statusTagsEl.innerHTML = nextTagsHtml;
      }
    } else if (lastPipsKey !== '' || lastTagsHtml !== '') {
      lastPipsKey = '';
      lastTagsHtml = '';
      stackPipsEl.innerHTML = '';
      statusTagsEl.innerHTML = '';
    }

    for (const slotVm of vm.slots) {
      const els = slotElements.get(slotVm.slot);
      if (!els) continue;

      const onCd = slotVm.cooldownSeconds > 0;
      const ready = vm.alive && slotVm.unlocked && !onCd && slotVm.hasEnoughMana;
      els.ready = ready;

      els.button.setAttribute('aria-disabled', ready ? 'false' : 'true');
      els.button.classList.toggle('bl-skill-btn--unavailable', !ready);
      els.button.classList.toggle('bl-skill-btn--locked', !slotVm.unlocked);
      els.button.classList.toggle(
        'bl-skill-btn--oom',
        slotVm.unlocked && !slotVm.hasEnoughMana,
      );
      els.button.classList.toggle('bl-skill-btn--cooldown', slotVm.unlocked && onCd);
      els.button.classList.toggle(
        'bl-skill-btn--buff-active',
        slotVm.activeBuffSeconds > 0,
      );

      els.manaEl.textContent = `${Math.round(finiteNonNegative(slotVm.manaCost, 0))}`;
      els.manaEl.classList.toggle(
        'bl-mana-tag--short',
        slotVm.unlocked && !slotVm.hasEnoughMana,
      );

      if (vm.heroDef.id === 'tidebreaker' && slotVm.slot === 'Q') {
        els.nameEl.textContent = vm.tidebreaker?.q2Ready ? '回潮斩' : slotVm.def.name;
      }

      const rankKey = slotVm.unlocked
        ? `${slotVm.rank}/${slotVm.maxRank}`
        : `L${slotVm.def.unlockLevel}`;
      if (rankKey !== els.lastRankKey) {
        els.lastRankKey = rankKey;
        if (!slotVm.unlocked) {
          els.ranksEl.innerHTML = `<span class="bl-rank-locked-text">Lv.${slotVm.def.unlockLevel}解锁</span>`;
        } else {
          let dots = '';
          for (let r = 0; r < slotVm.maxRank; r += 1) {
            dots += `<span class="bl-rank-dot${r < slotVm.rank ? ' bl-rank-dot--filled' : ''}"></span>`;
          }
          els.ranksEl.innerHTML = dots;
        }
      }

      if (slotVm.unlocked && onCd) {
        const pct = Math.min(
          100,
          Math.max(0, (slotVm.cooldownSeconds / slotVm.maxCooldownSeconds) * 100),
        );
        els.cdCurtainEl.style.display = 'grid';
        els.cdBarEl.style.height = `${pct.toFixed(1)}%`;
        els.cdTextEl.textContent =
          slotVm.cooldownSeconds >= 10
            ? `${Math.ceil(slotVm.cooldownSeconds)}`
            : Math.max(0.1, slotVm.cooldownSeconds).toFixed(1);
      } else {
        els.cdCurtainEl.style.display = 'none';
      }
    }

    if (hoveredTarget) {
      renderTooltip();
    }
  }

  return {
    update,
    setTooltipSlot(slot) {
      setHovered(slot);
    },
    destroy() {
      if (hoveredTarget !== null) {
        hoveredTarget = null;
        actions.onHoverSkill?.(null);
      }
      root.remove();
    },
  };
}
