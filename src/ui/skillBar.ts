import { getHeroDefinition, getSkillRankIndex } from '../data/heroes';
import type { HeroDefinition, HeroId, SkillDefinition, SkillSlot } from '../data/types';
import {
  SIM_TICK_RATE,
  type SimWorldView,
  type UnitState,
} from '../sim/contracts';
import { isCanonicalHeroId, sanitizeHeroLevel } from '../sim/heroes/leveling';
import type { WindplumeHudSnapshot } from '../sim/heroes/windplume';
import { renderHeroSilhouetteSvg, renderSkillGlyphSvg } from './icons';
import './skillBar.css';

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
  readonly mana: number;
  readonly maxMana: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly alive: boolean;
  readonly slots: readonly SkillSlotViewModel[];
  readonly windplume?: WindplumeHudSnapshot;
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

export function buildSkillBarViewModel(
  hero: UnitState,
  windplume?: WindplumeHudSnapshot,
): SkillBarViewModel | null {
  if (!isCanonicalHeroId(hero.heroId)) {
    return null;
  }
  const heroDef = getHeroDefinition(hero.heroId);
  const level = sanitizeHeroLevel(hero.level);
  const cooldowns = hero.skillCooldownTicks ?? { Q: 0, W: 0, E: 0, R: 0 };
  const safeMana = finiteNonNegative(hero.mana, 0);

  const slots: SkillSlotViewModel[] = SLOTS.map((slot) => {
    const def = heroDef.skills[slot];
    const rankIdx = getSkillRankIndex(slot, level);
    const unlocked = rankIdx >= 0;
    const rank = unlocked ? rankIdx + 1 : 0;
    const manaCost = unlocked ? (def.manaCost[rankIdx] ?? 0) : (def.manaCost[0] ?? 0);
    const maxCooldownSeconds = Math.max(
      0.01,
      unlocked ? (def.cooldown[rankIdx] ?? 1) : (def.cooldown[0] ?? 1),
    );
    const cdTicks = finiteNonNegative(cooldowns[slot], 0);
    const cooldownSeconds = cdTicks / SIM_TICK_RATE;

    let activeBuffSeconds = 0;
    if (heroDef.id === 'windplume' && windplume) {
      if (slot === 'W') activeBuffSeconds = finiteNonNegative(windplume.wRangeBuffRemainingSeconds);
      if (slot === 'E') activeBuffSeconds = finiteNonNegative(windplume.eBuffRemainingSeconds);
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
    mana: Math.round(safeMana),
    maxMana: Math.max(1, Math.round(finiteNonNegative(hero.maxMana, 1))),
    xp: Math.round(finiteNonNegative(hero.xp, 0)),
    xpToNext: Math.round(finiteNonNegative(hero.xpToNext, 0)),
    alive: Boolean(hero.alive),
    slots,
    ...(windplume ? { windplume } : {}),
  };
}

export function buildPlayerSkillBarFromWorld(
  world: SimWorldView,
  windplume?: WindplumeHudSnapshot,
): SkillBarViewModel | null {
  const playerHero = world.units.find((u) => u.id === world.playerHeroId);
  if (!playerHero) {
    return null;
  }
  return buildSkillBarViewModel(playerHero, windplume);
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * 挂载最简版「烽火与星图」技能栏组件（零外部依赖，纯 DOM + 程序化 SVG，键位统一 Q/F/E/R）。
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
  const hpTextEl = root.querySelector<HTMLElement>('[data-role="hp-text"]')!;
  const manaFillEl = root.querySelector<HTMLElement>('[data-role="mana-fill"]')!;
  const manaTextEl = root.querySelector<HTMLElement>('[data-role="mana-text"]')!;
  const xpFillEl = root.querySelector<HTMLElement>('[data-role="xp-fill"]')!;
  const passiveSvgEl = root.querySelector<HTMLElement>('[data-role="passive-svg"]')!;
  const passiveNameEl = root.querySelector<HTMLElement>('[data-role="passive-name"]')!;
  const stackPipsEl = root.querySelector<HTMLElement>('[data-role="stack-pips"]')!;
  const statusTagsEl = root.querySelector<HTMLElement>('[data-role="status-tags"]')!;
  const slotsRowEl = root.querySelector<HTMLElement>('[data-role="slots-row"]')!;

  let lastVm: SkillBarViewModel | null = null;
  let renderedHeroId: HeroId | null = null;
  let hoveredSlot: SkillSlot | null = null;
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

  function setHovered(slot: SkillSlot | null): void {
    if (hoveredSlot === slot && slot === null) {
      return;
    }
    hoveredSlot = slot;
    actions.onHoverSkill?.(slot);
    renderTooltip();
  }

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
      if (hoveredSlot === slot) setHovered(null);
    });
    btn.addEventListener('focus', () => setHovered(slot));
    btn.addEventListener('blur', () => {
      if (hoveredSlot === slot) setHovered(null);
    });

    slotsRowEl.appendChild(btn);
    slotElements.set(slot, els);
  }

  function renderTooltip(): void {
    if (!hoveredSlot || !lastVm) {
      if (lastTooltipKey !== '') {
        lastTooltipKey = '';
        tooltipEl.classList.remove('bl-tooltip--visible');
      }
      return;
    }
    const slotVm = lastVm.slots.find((s) => s.slot === hoveredSlot);
    if (!slotVm) {
      lastTooltipKey = '';
      tooltipEl.classList.remove('bl-tooltip--visible');
      return;
    }
    const tooltipKey = `${lastVm.heroDef.id}:${slotVm.slot}:${slotVm.unlocked}:${slotVm.rank}:${slotVm.manaCost}:${slotVm.maxCooldownSeconds}`;
    if (tooltipKey === lastTooltipKey) {
      tooltipEl.classList.add('bl-tooltip--visible');
      return;
    }
    lastTooltipKey = tooltipKey;

    const cdText = `${slotVm.maxCooldownSeconds.toFixed(1).replace(/\.0$/, '')}s`;
    const rankLabel = slotVm.unlocked
      ? `${slotVm.rank}/${slotVm.maxRank} 阶`
      : `Lv.${slotVm.def.unlockLevel} 解锁`;

    tooltipEl.innerHTML = `
      <div class="bl-tooltip-head">
        <span class="bl-tooltip-title">[${slotVm.keyLabel}] ${escapeHtml(slotVm.def.name)}</span>
        <span class="bl-tooltip-meta">${rankLabel} · 法力 ${slotVm.manaCost} · 冷却 ${cdText}</span>
      </div>
      <div class="bl-tooltip-summary">${escapeHtml(slotVm.def.summary)}</div>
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
    tooltipEl.classList.add('bl-tooltip--visible');
  }

  function update(vm: SkillBarViewModel): void {
    lastVm = vm;

    if (renderedHeroId !== vm.heroDef.id) {
      renderedHeroId = vm.heroDef.id;
      lastTooltipKey = '';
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
    const manaPct = Math.min(100, Math.max(0, (vm.mana / vm.maxMana) * 100));
    const xpPct =
      vm.xpToNext > 0 ? Math.min(100, Math.max(0, (vm.xp / vm.xpToNext) * 100)) : 100;

    hpFillEl.style.width = `${hpPct.toFixed(1)}%`;
    hpTextEl.textContent = `${vm.hp} / ${vm.maxHp}`;
    manaFillEl.style.width = `${manaPct.toFixed(1)}%`;
    manaTextEl.textContent = `${vm.mana} / ${vm.maxMana}`;
    xpFillEl.style.width = `${xpPct.toFixed(1)}%`;

    if (vm.windplume) {
      const wp = vm.windplume;
      const pipsKey = `${wp.windStacks}/${wp.maxWindStacks}`;
      if (pipsKey !== lastPipsKey) {
        lastPipsKey = pipsKey;
        let pipsHtml = '';
        for (let i = 0; i < wp.maxWindStacks; i += 1) {
          pipsHtml += `<span class="bl-stack-pip${i < wp.windStacks ? ' bl-stack-pip--lit' : ''}"></span>`;
        }
        stackPipsEl.innerHTML = pipsHtml;
      }

      const tags: string[] = [];
      tags.push(
        `<span class="bl-pill${wp.windStacks > 0 ? ' bl-pill--active' : ''}">风势 ${wp.windStacks}/${wp.maxWindStacks}</span>`,
      );
      tags.push(
        `<span class="bl-pill${wp.nextShotIsPiercing ? ' bl-pill--gold' : ''}">${wp.nextShotIsPiercing ? '下箭·贯风穿透' : `贯风 ${wp.shotsUntilPiercing}箭`}</span>`,
      );
      if (wp.kiteReady) {
        tags.push('<span class="bl-pill bl-pill--active">走A就绪</span>');
      }
      if (wp.eBuffRemainingSeconds > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--gold">猎风 ${wp.eBuffRemainingSeconds.toFixed(1)}s</span>`,
        );
      }
      if (wp.wRangeBuffRemainingSeconds > 0) {
        tags.push(
          `<span class="bl-pill bl-pill--active">射程+45 (${wp.wRangeBuffRemainingSeconds.toFixed(1)}s)</span>`,
        );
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

      els.manaEl.textContent = `${slotVm.manaCost}`;
      els.manaEl.classList.toggle(
        'bl-mana-tag--short',
        slotVm.unlocked && !slotVm.hasEnoughMana,
      );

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

    if (hoveredSlot) {
      renderTooltip();
    }
  }

  return {
    update,
    setTooltipSlot(slot) {
      setHovered(slot);
    },
    destroy() {
      if (hoveredSlot !== null) {
        hoveredSlot = null;
        actions.onHoverSkill?.(null);
      }
      root.remove();
    },
  };
}
