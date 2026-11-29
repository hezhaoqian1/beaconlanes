import { describe, expect, it } from 'vitest';
import { HERO_LIST } from '../data/heroes';
import {
  SIM_TICK_RATE,
  type SimWorldView,
  type SkillSlot,
  type UnitState,
} from '../sim/contracts';
import type { IronwallHudSnapshot } from '../sim/heroes/ironwall';
import type { TidebreakerHudSnapshot } from '../sim/heroes/tidebreaker';
import type { WindplumeHudSnapshot } from '../sim/heroes/windplume';
import { renderHeroSilhouetteSvg, renderSkillGlyphSvg } from './icons';
import {
  SKILL_KEY_LABEL,
  buildPlayerSkillBarFromWorld,
  buildSkillBarViewModel,
  mountSkillBar,
  renderSkillBarTooltipHtml,
  type SkillBarViewModel,
} from './skillBar';

function makeHeroUnit(overrides: Partial<UnitState> = {}): UnitState {
  return {
    id: 1,
    kind: 'hero',
    team: 'ally',
    lane: 'mid',
    pos: { x: 600, y: 1200 },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 17,
    hp: 510,
    maxHp: 510,
    shield: 0,
    mana: 310,
    maxMana: 310,
    attackDamage: 64,
    abilityPower: 0,
    armor: 20,
    magicResist: 20,
    attackSpeed: 0.98,
    attackRange: 315,
    moveSpeed: 188,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x4ade80,
    name: '风翎',
    heroId: 'windplume',
    silhouette: 'bow',
    isPlayer: true,
    level: 1,
    xp: 40,
    xpToNext: 140,
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 1, W: 1, E: 0, R: 0 },
    items: [],
    ...overrides,
  };
}

describe('SkillBar view model & procedural SVG icons', () => {
  it('maps second skill slot (W) to keycap F and enforces Q/F/E/R across all milestones', () => {
    expect(SKILL_KEY_LABEL).toEqual({ Q: 'Q', W: 'F', E: 'E', R: 'R' });

    const lv1 = buildSkillBarViewModel(makeHeroUnit({ level: 1 }))!;
    expect(lv1.slots.map((s) => s.keyLabel)).toEqual(['Q', 'F', 'E', 'R']);
    expect(lv1.slots.map((s) => s.unlocked)).toEqual([true, true, false, false]);
    expect(lv1.slots.map((s) => s.rank)).toEqual([1, 1, 0, 0]);

    const lv6 = buildSkillBarViewModel(makeHeroUnit({ level: 6 }))!;
    expect(lv6.slots.map((s) => s.unlocked)).toEqual([true, true, true, true]);
    expect(lv6.slots.map((s) => s.rank)).toEqual([2, 2, 1, 1]);

    const lv12 = buildSkillBarViewModel(makeHeroUnit({ level: 12 }))!;
    expect(lv12.slots.map((s) => s.rank)).toEqual([3, 3, 2, 2]);
  });

  it('tracks mana sufficiency, cooldown seconds, Windplume W/E active buffs, and sanitizes non-finite inputs', () => {
    const wpSnap: WindplumeHudSnapshot = {
      windStacks: 4,
      maxWindStacks: 6,
      windRemainingSeconds: 3.2,
      kiteReady: true,
      shotsUntilPiercing: 1,
      nextShotIsPiercing: true,
      wRangeBuffRemainingSeconds: 1.5,
      eBuffRemainingSeconds: 4.8,
      activeCyclones: 1,
      activeTailwinds: 0,
    };

    const vm = buildSkillBarViewModel(
      makeHeroUnit({
        level: 6,
        mana: 52, // enough for Q(50) & W(50), short for E(55) & R(100)
        skillCooldownTicks: { Q: 3 * SIM_TICK_RATE, W: 0, E: 15, R: 0 },
      }),
      wpSnap,
    )!;

    expect(vm.slots[0]?.cooldownSeconds).toBeCloseTo(3, 5);
    expect(vm.slots[0]?.hasEnoughMana).toBe(true);
    expect(vm.slots[1]?.activeBuffSeconds).toBeCloseTo(1.5, 5);
    expect(vm.slots[2]?.hasEnoughMana).toBe(false);
    expect(vm.slots[2]?.cooldownSeconds).toBeCloseTo(0.25, 5);
    expect(vm.slots[2]?.activeBuffSeconds).toBeCloseTo(4.8, 5);
    expect(vm.slots[3]?.hasEnoughMana).toBe(false);

    // Non-finite stats and non-canonical heroId are handled cleanly
    const broken = buildSkillBarViewModel(
      makeHeroUnit({
        level: Number.NaN,
        hp: Number.NaN,
        maxHp: 0,
        mana: -10,
        maxMana: Number.NaN,
      }),
    )!;
    expect(broken.level).toBe(1);
    expect(broken.hp).toBe(0);
    expect(broken.maxHp).toBe(1);
    expect(broken.mana).toBe(0);

    expect(buildSkillBarViewModel(makeHeroUnit({ heroId: 'temp_vanguard' }))).toBeNull();
  });

  it('extracts player hero cleanly from SimWorldView and renders safe procedural SVGs', () => {
    const hero = makeHeroUnit({ id: 7, level: 4 });
    const worldView: SimWorldView = {
      seed: 1,
      tick: 10,
      phase: 'wave',
      wave: 1,
      maxWaves: 5,
      phaseRemainingTicks: 1000,
      mapWidth: 1200,
      mapHeight: 1800,
      activeLanes: ['mid'],
      laneWaypoints: { left: [], mid: [], right: [] },
      beaconId: 99,
      playerHeroId: 7,
      units: [hero],
      projectiles: [],
      zones: [],
      economy: { gold: 200, totalEarned: 200, lastWaveInterest: 0, kills: 0, lastHits: 0 },
    };

    const vm = buildPlayerSkillBarFromWorld(worldView);
    expect(vm?.heroDef.id).toBe('windplume');
    expect(vm?.level).toBe(4);
    expect(buildPlayerSkillBarFromWorld({ ...worldView, playerHeroId: 999 })).toBeNull();

    // All 6 silhouettes & Windplume glyphs render valid SVGs and reject XSS/malformed color inputs
    for (const def of HERO_LIST) {
      const svg = renderHeroSilhouetteSvg(def.silhouette, def.signatureColor, def.accentColor);
      expect(svg).toContain('<svg');
      expect(svg).toContain(def.signatureColor);
    }
    const slots: readonly (SkillSlot | 'P')[] = ['P', 'Q', 'W', 'E', 'R'];
    for (const slot of slots) {
      const glyph = renderSkillGlyphSvg('windplume', slot, '#4ADE80');
      expect(glyph).toContain('<svg');
      expect(glyph).toContain('#4ADE80');
    }
    const injected = renderSkillGlyphSvg('windplume', 'Q', '"><script>alert(1)</script>');
    expect(injected).not.toContain('<script>');
    expect(injected).toContain('#d8a24a');
  });

  it('supports Ironwall shield/rock snapshots, Tidebreaker Q2 free recast, CDR-adjusted maxCooldownSeconds, and distinct SVGs', () => {
    const iwSnap: IronwallHudSnapshot = {
      rockStacks: 6,
      maxRockStacks: 10,
      rockDecayRemainingSeconds: 3.4,
      passiveDrPercent: 6,
      wFortifyRemainingSeconds: 2.8,
      towerShieldShareActive: true,
      lastSharedTowerId: 2,
      lastQHitCount: 3,
      lastQRefunded: true,
      lastTauntCount: 4,
      activeSealRings: 1,
      shockwaveFlashRemainingSeconds: 0,
    };
    const iwVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 6,
        shield: 320,
        cooldownReduction: 0.2,
      }),
      { ironwall: iwSnap },
    )!;
    expect(iwVm.shield).toBe(320);
    expect(iwVm.ironwall?.lastTauntCount).toBe(4);
    expect(iwVm.windplume).toBeUndefined();
    // Ironwall Lv6 Q base CD = 8s, with 20% CDR -> 6.4s
    expect(iwVm.slots[0]?.maxCooldownSeconds).toBeCloseTo(6.4, 4);
    expect(iwVm.slots[1]?.activeBuffSeconds).toBeCloseTo(2.8, 4);
    expect(iwVm.slots[3]?.activeBuffSeconds).toBeGreaterThan(0);

    const tbSnap: TidebreakerHudSnapshot = {
      missingHpPercent: 60,
      passiveDamageBonusPercent: 36,
      passiveAttackSpeedBonusPercent: 21,
      q2Ready: true,
      q2RemainingSeconds: 2.4,
      stanceRemainingSeconds: 1.2,
      stanceStoredDamage: 140,
      lastRKillCount: 3,
      lastRRefundPercent: 18,
    };
    const tbVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: '断潮客',
        silhouette: 'blade',
        level: 6,
        mana: 0,
      }),
      { tidebreaker: tbSnap },
    )!;
    // Q2 is zero-mana even when hero has 0 mana
    expect(tbVm.slots[0]?.manaCost).toBe(0);
    expect(tbVm.slots[0]?.hasEnoughMana).toBe(true);
    expect(tbVm.slots[0]?.activeBuffSeconds).toBeCloseTo(2.4, 4);
    expect(tbVm.slots[1]?.activeBuffSeconds).toBeCloseTo(1.2, 4);

    // All 6 heroes each have 5 distinct non-default procedural SVG skill glyphs
    const slots: readonly (SkillSlot | 'P')[] = ['P', 'Q', 'W', 'E', 'R'];
    for (const hero of HERO_LIST) {
      const svgs = new Set(slots.map((s) => renderSkillGlyphSvg(hero.id, s, hero.signatureColor)));
      expect(svgs.size).toBe(5);
    }

    // Nightswallow, Starspark, and Lanternkeeper HUD snapshots bind cleanly to activeBuffSeconds
    const nsVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'nightswallow', level: 6 }),
      {
        nightswallow: {
          featherReady: true,
          outOfCombatProgressRatio: 1,
          activeMarkedCount: 1,
          wBuffRemainingSeconds: 2.1,
          eVeilRemainingSeconds: 1.3,
          rEscapeRemainingSeconds: 2.0,
          lastQDoubleHits: 2,
          lastESilenceCount: 1,
          wResetCount: 2,
        },
      },
    )!;
    expect(nsVm.nightswallow?.wResetCount).toBe(2);
    expect(nsVm.slots[1]?.activeBuffSeconds).toBeCloseTo(2.1, 4);
    expect(nsVm.slots[2]?.activeBuffSeconds).toBeCloseTo(1.3, 4);
    expect(nsVm.slots[3]?.activeBuffSeconds).toBeCloseTo(2.0, 4);

    const ssVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'starspark', level: 6 }),
      {
        starspark: {
          burningEnemyCount: 3,
          maxStackEnemyCount: 1,
          pendingOrbCount: 0,
          activeTrailCount: 1,
          pendingMeteorCount: 1,
          activeCraterCount: 0,
          chainDetonationCount: 2,
          lastQExpanded: true,
          lastEManaRestored: 70,
        },
      },
    )!;
    expect(ssVm.starspark?.maxStackEnemyCount).toBe(1);
    expect(ssVm.slots[1]?.activeBuffSeconds).toBeGreaterThan(0);
    expect(ssVm.slots[3]?.activeBuffSeconds).toBeGreaterThan(0);

    const lkVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'lanternkeeper', level: 6 }),
      {
        lanternkeeper: {
          afterglowAttackReady: true,
          afterglowActive: true,
          markedEnemyCount: 1,
          activePathCount: 1,
          eternalInvulnActiveCount: 3,
          lastWTargetKind: 'tower',
          lastRCleanseCount: 2,
        },
      },
    )!;
    expect(lkVm.lanternkeeper?.eternalInvulnActiveCount).toBe(3);
    expect(lkVm.slots[2]?.activeBuffSeconds).toBeGreaterThan(0);
    expect(lkVm.slots[3]?.activeBuffSeconds).toBeGreaterThan(0);

    // CDR above 40% cap clamps strictly at 40% (8s * 0.6 = 4.8s), and q2Ready with 0s left still highlights Q
    const cappedVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 6,
        cooldownReduction: 0.9,
      }),
    )!;
    expect(cappedVm.slots[0]?.maxCooldownSeconds).toBeCloseTo(4.8, 4);

    const tbEdgeVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'tidebreaker', level: 6, mana: 0 }),
      { tidebreaker: { ...tbSnap, q2Ready: true, q2RemainingSeconds: 0 } },
    )!;
    expect(tbEdgeVm.slots[0]?.activeBuffSeconds).toBeGreaterThan(0);

    // Silhouette SVG rejects injected color payloads
    const unsafeSilhouette = renderHeroSilhouetteSvg(
      'shield',
      '"><script>alert(1)</script>',
      'javascript:evil()',
    );
    expect(unsafeSilhouette).not.toContain('<script>');
    expect(unsafeSilhouette).not.toContain('javascript:');
  });

  it('renders active skill tooltip with full detail, upgradeNote, Q/F/E/R keycaps, and XSS escaping', () => {
    // 风翎 E：展示具体百分比 3.0%/4.5%、统一上限 60/85 与阶位强化说明
    const wpVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'windplume', level: 9 }))!;
    const wpETooltip = renderSkillBarTooltipHtml(wpVm, 'E');
    expect(wpETooltip).toContain('[E] 猎风印羽');
    expect(wpETooltip).toContain('3.0%/4.5%');
    expect(wpETooltip).toContain('60/85');
    expect(wpETooltip).toContain('阶位强化');
    expect(wpETooltip).toContain(wpVm.heroDef.skills.E.upgradeNote);
    expect(wpETooltip).toContain('何时施放');
    expect(wpETooltip).toContain('何时留手');

    // 夜燕 R：展示已损血斩杀 18%/24%、首领上限 420/620、12 级眩晕溅射与「阶位亮点」
    const nsVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'nightswallow', level: 12 }))!;
    const nsRTooltip = renderSkillBarTooltipHtml(nsVm, 'R');
    expect(nsRTooltip).toContain('[R] 孤燕绝影');
    expect(nsRTooltip).toContain('18%/24%');
    expect(nsRTooltip).toContain('420/620');
    expect(nsRTooltip).toContain('0.8 秒眩晕');
    expect(nsRTooltip).toContain('阶位亮点');
    expect(nsRTooltip).toContain('bl-tooltip-upgrade--ult');
    expect(nsRTooltip).toContain(nsVm.heroDef.skills.R.upgradeNote);

    // 全部 6 名英雄 × 4 主动技能均完整渲染 detail 与 upgradeNote，且二技能严格显示 [F] 绝无 [W]
    for (const hero of HERO_LIST) {
      const vm = buildSkillBarViewModel(makeHeroUnit({ heroId: hero.id, level: 12 }))!;
      for (const slot of ['Q', 'W', 'E', 'R'] as const) {
        const html = renderSkillBarTooltipHtml(vm, slot);
        const def = hero.skills[slot];
        expect(html).toContain(def.detail);
        expect(html).toContain(def.upgradeNote);
        expect(html).toContain(`[${SKILL_KEY_LABEL[slot]}]`);
        expect(html).not.toContain('[W]');
      }
      const passiveHtml = renderSkillBarTooltipHtml(vm, 'P');
      expect(passiveHtml).toContain(hero.passive.detail);
    }

    // 边界：detail 为空时回退 summary；upgradeNote 为空时省略阶位区块；XSS 载荷严格转义
    const xss = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
    const fallbackVm: SkillBarViewModel = {
      ...wpVm,
      slots: wpVm.slots.map((s) =>
        s.slot === 'W'
          ? {
              ...s,
              def: {
                ...s.def,
                detail: '   ',
                summary: '兜底简要说明',
                upgradeNote: '',
              },
            }
          : s.slot === 'Q'
            ? {
                ...s,
                def: {
                  ...s.def,
                  detail: xss,
                  upgradeNote: xss,
                  whenToCast: xss,
                  whenNotToCast: xss,
                },
              }
            : s,
      ),
    };
    const wFallbackHtml = renderSkillBarTooltipHtml(fallbackVm, 'W');
    expect(wFallbackHtml).toContain('[F] 回风踏步');
    expect(wFallbackHtml).toContain('兜底简要说明');
    expect(wFallbackHtml).not.toContain('bl-tooltip-upgrade');

    const qXssHtml = renderSkillBarTooltipHtml(fallbackVm, 'Q');
    expect(qXssHtml).not.toContain('<script');
    expect(qXssHtml).not.toContain('<img');
    expect(qXssHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    // 边界：非有限冷却值、负蓝耗/负阶位/NaN 最大阶位与异常 keyLabel 均严格净化转义
    const malformedSlot = {
      ...wpVm.slots[0]!,
      slot: 'X' as unknown as SkillSlot,
      keyLabel: '<img src=x onerror=alert(1)>' as unknown as 'Q',
      rank: -3,
      maxRank: Number.NaN,
      manaCost: -15,
      maxCooldownSeconds: Number.NaN,
    };
    const malformedVm: SkillBarViewModel = {
      ...wpVm,
      slots: [malformedSlot, ...wpVm.slots.slice(1)],
    };
    const malformedHtml = renderSkillBarTooltipHtml(malformedVm, 'X' as unknown as SkillSlot);
    expect(malformedHtml).toContain('0/0 阶 · 法力 0 · 冷却 0s');
    expect(malformedHtml).not.toContain('<img');
    expect(malformedHtml).not.toContain('NaN');
    expect(malformedHtml).not.toContain('-15');
  });
});

class SkillBarStubClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.set.add(t);
    }
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class SkillBarStubElement {
  readonly tagName: string;
  className = '';
  type = '';
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly classList = new SkillBarStubClassList();
  readonly style: Record<string, string> & { setProperty(k: string, v: string): void } = Object.assign(
    {} as Record<string, string>,
    {
      setProperty(this: Record<string, string>, k: string, v: string): void {
        this[k] = v;
      },
    },
  );
  children: SkillBarStubElement[] = [];
  parent: SkillBarStubElement | null = null;
  private _innerHTML = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this.children = [];
    const tagRe = /<(div|span|button)\b([^>]*)>/gi;
    let match: RegExpExecArray | null = tagRe.exec(html);
    while (match !== null) {
      const child = new SkillBarStubElement(match[1]!);
      const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
      let attrMatch: RegExpExecArray | null = attrRe.exec(match[2] ?? '');
      while (attrMatch !== null) {
        const name = attrMatch[1]!;
        const value = attrMatch[2]!;
        child.attributes[name] = value;
        if (name === 'class') {
          child.className = value;
          for (const cls of value.split(/\s+/)) child.classList.add(cls);
        } else if (name.startsWith('data-')) {
          const camelKey = name
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          child.dataset[camelKey] = value;
        }
        attrMatch = attrRe.exec(match[2] ?? '');
      }
      child.parent = this;
      this.children.push(child);
      match = tagRe.exec(html);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  appendChild(child: SkillBarStubElement): SkillBarStubElement {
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

  addEventListener(): void {}
  blur(): void {}

  matches(selector: string): boolean {
    const roleMatch = /^\[data-role="([^"]+)"\]$/.exec(selector);
    if (roleMatch) return this.dataset.role === roleMatch[1];
    const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(selector);
    if (testIdMatch) return this.dataset.testid === testIdMatch[1];
    return false;
  }

  querySelector(selector: string): SkillBarStubElement | null {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

function withSkillBarStubDom(run: (container: SkillBarStubElement) => void): void {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  g.document = {
    createElement(tag: string): SkillBarStubElement {
      return new SkillBarStubElement(tag);
    },
  };
  try {
    run(new SkillBarStubElement('div'));
  } finally {
    g.document = prevDoc;
  }
}

describe('mountSkillBar DOM status pills & tooltip rendering', () => {
  it('renders Ironwall tower shield share and fortify countdown pills simultaneously without masking', () => {
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      const iwSnap: IronwallHudSnapshot = {
        rockStacks: 6,
        maxRockStacks: 10,
        rockDecayRemainingSeconds: 3.4,
        passiveDrPercent: 6,
        wFortifyRemainingSeconds: 2.8,
        towerShieldShareActive: true,
        lastSharedTowerId: 2,
        lastQHitCount: 3,
        lastQRefunded: true,
        lastTauntCount: 4,
        activeSealRings: 1,
        shockwaveFlashRemainingSeconds: 0,
      };
      const iwVm = buildSkillBarViewModel(
        makeHeroUnit({
          heroId: 'ironwall',
          name: '铁壁',
          silhouette: 'shield',
          level: 6,
          shield: 320,
        }),
        { ironwall: iwSnap },
      )!;

      handle.update(iwVm);
      expect(statusTagsEl.innerHTML).toContain('岩契 6/10 (-6%伤)');
      expect(statusTagsEl.innerHTML).toContain('护塔分盾');
      expect(statusTagsEl.innerHTML).toContain('玄甲 2.8s');
      expect(statusTagsEl.innerHTML).toContain('嘲讽 4敌');
      expect(statusTagsEl.innerHTML).toContain('封岳定身');

      // 仅护塔分盾（玄甲倒计时为 0）与仅玄甲（未护塔）各自独立显示，且非有限倒计时安全过滤
      handle.update({
        ...iwVm,
        ironwall: { ...iwSnap, wFortifyRemainingSeconds: 0, towerShieldShareActive: true },
      });
      expect(statusTagsEl.innerHTML).toContain('护塔分盾');
      expect(statusTagsEl.innerHTML).not.toContain('玄甲');

      handle.update({
        ...iwVm,
        ironwall: { ...iwSnap, wFortifyRemainingSeconds: 3.5, towerShieldShareActive: false },
      });
      expect(statusTagsEl.innerHTML).not.toContain('护塔分盾');
      expect(statusTagsEl.innerHTML).toContain('玄甲 3.5s');

      handle.update({
        ...iwVm,
        ironwall: { ...iwSnap, wFortifyRemainingSeconds: 0.02, towerShieldShareActive: true },
      });
      expect(statusTagsEl.innerHTML).toContain('护塔分盾');
      expect(statusTagsEl.innerHTML).toContain('玄甲 0.1s');
      expect(statusTagsEl.innerHTML).not.toContain('玄甲 0.0s');

      handle.update({
        ...iwVm,
        ironwall: { ...iwSnap, wFortifyRemainingSeconds: Number.NaN, towerShieldShareActive: true },
      });
      expect(statusTagsEl.innerHTML).toContain('护塔分盾');
      expect(statusTagsEl.innerHTML).not.toContain('玄甲');

      // 悬停 F(W 槽) 技能浮卡展示玄甲壁垒完整 detail 与 upgradeNote，键帽显示 [F]
      handle.setTooltipSlot('W');
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(true);
      expect(tooltipEl.innerHTML).toContain('[F] 玄甲壁垒');
      expect(tooltipEl.innerHTML).not.toContain('[W]');
      expect(tooltipEl.innerHTML).toContain('6.5% 最大生命值');
      expect(tooltipEl.innerHTML).toContain('12% 伤害减免');
      expect(tooltipEl.innerHTML).toContain(iwVm.heroDef.skills.W.upgradeNote);

      // 悬停中若 detail/upgradeNote 更新，浮卡缓存应立即失效重绘
      handle.update({
        ...iwVm,
        slots: iwVm.slots.map((s) =>
          s.slot === 'W'
            ? {
                ...s,
                def: {
                  ...s.def,
                  detail: '更新后玄甲详述',
                  upgradeNote: '更新后阶位说明',
                },
              }
            : s,
        ),
      });
      expect(tooltipEl.innerHTML).toContain('更新后玄甲详述');
      expect(tooltipEl.innerHTML).toContain('更新后阶位说明');

      handle.destroy();
      expect(container.children).toHaveLength(0);
    });
  });
});
