import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HERO_LIST, HERO_MAP } from '../data/heroes';
import {
  SIM_TICK_RATE,
  type SimWorldView,
  type SkillSlot,
  type UnitState,
} from '../sim/contracts';
import type { IronwallHudSnapshot } from '../sim/heroes/ironwall';
import {
  LANTERNKEEPER_E_DURATION_TICKS,
  LANTERNKEEPER_Q_LOW_HP_HEAL_MULT,
  LANTERNKEEPER_W_TOWER_SHIELD_MULT,
} from '../sim/heroes/lanternkeeper';
import {
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
} from '../sim/items/passives';
import type { TidebreakerHudSnapshot } from '../sim/heroes/tidebreaker';
import type { WindplumeHudSnapshot } from '../sim/heroes/windplume';
import { renderHeroSilhouetteSvg, renderSkillGlyphSvg } from './icons';
import {
  SKILL_KEY_LABEL,
  buildPlayerSkillBarFromWorld,
  buildSkillBarViewModel,
  formatPassiveFormula,
  formatSkillFormula,
  mountSkillBar,
  renderItemPassivePillsHtml,
  renderSkillBarTooltipHtml,
  type FormattedPassiveFormula,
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

  it('renders transparent data-driven skill formulas with live estimates for physical, magic, shield, heal, and percent max-HP skills', () => {
    // 铁壁：W 护盾实时最大生命估算 + Q/R 攻击+最大生命混伤
    const iwVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 6,
        maxHp: 990,
        hp: 990,
        attackDamage: 77,
        abilityPower: 0,
      }),
    )!;
    expect(iwVm.attackDamage).toBe(77);
    expect(iwVm.abilityPower).toBe(0);

    const iwWTooltip = renderSkillBarTooltipHtml(iwVm, 'W');
    expect(iwWTooltip).toContain('data-role="tooltip-formula"');
    expect(iwWTooltip).toContain('护盾：70 / 106 / 142 + 6% 最大生命');
    expect(iwWTooltip).toContain('当前 2 阶约 165');
    expect(iwWTooltip).toContain('6% 最大生命值');

    const iwQTooltip = renderSkillBarTooltipHtml(iwVm, 'Q');
    expect(iwQTooltip).toContain('物理伤害：54 / 80 / 110 + 38% 攻击 + 3% 最大生命');
    expect(iwQTooltip).toContain('当前 2 阶约 139（税前）');

    const iwRTooltip = renderSkillBarTooltipHtml(iwVm, 'R');
    expect(iwRTooltip).toContain('物理伤害：120 / 195 + 38% 攻击 + 5.5% 最大生命');
    expect(iwRTooltip).toContain('当前 1 阶约 204（税前 · 定身 3s）');

    // 夜燕：W 攻击 + 法强混伤魔法爆发、E 法强魔法伤害
    const nsVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'nightswallow',
        level: 4,
        attackDamage: 100,
        abilityPower: 40,
      }),
    )!;
    const nsWTooltip = renderSkillBarTooltipHtml(nsVm, 'W');
    expect(nsWTooltip).toContain('魔法伤害：54 / 86 / 122 + 36% 攻击 + 45% 法强（背刺/印记触发 · 另附衔羽破绽）');
    expect(nsWTooltip).toContain('当前 2 阶约 140（税前 · 含衔羽合计约 240）');

    const nsETooltip = renderSkillBarTooltipHtml(nsVm, 'E');
    expect(nsETooltip).toContain('魔法伤害：60 / 105 + 50% 法强（沉默 1.6/2.2s · 55%闪避减伤）');
    expect(nsETooltip).toContain('当前 1 阶约 80（税前）');

    // 风翎 E：baseValues [0.03, 0.045] 格式化为百分比附伤，绝不打印裸小数 0.03 / 0.045
    const wpLv9Vm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'windplume', level: 9 }))!;
    const wpETooltip = renderSkillBarTooltipHtml(wpLv9Vm, 'E');
    expect(wpETooltip).toContain('data-role="tooltip-formula"');
    expect(wpETooltip).toContain('附伤：3% / 4.5% 目标最大生命');
    expect(wpETooltip).toContain('当前 2 阶 4.5% 目标最大生命');
    expect(wpETooltip).toContain('3.0%/4.5%');
    expect(wpETooltip).not.toContain('0.03');
    expect(wpETooltip).not.toContain('0.045');

    const wpLv1Vm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'windplume', level: 1 }))!;
    const wpLockedETooltip = renderSkillBarTooltipHtml(wpLv1Vm, 'E');
    expect(wpLockedETooltip).toContain('附伤：3% / 4.5% 目标最大生命');
    expect(wpLockedETooltip).toContain('1 阶 3% 目标最大生命');
    expect(wpLockedETooltip).not.toContain('0.03');

    // 灯语者：Q 治疗、W 护盾、R 基础回复、E 魔法伤害
    const lkVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        level: 6,
        abilityPower: 100,
      }),
    )!;
    const lkQTooltip = renderSkillBarTooltipHtml(lkVm, 'Q');
    expect(lkQTooltip).toContain('治疗：64 / 96 / 132 + 65% 法强');
    expect(lkQTooltip).toContain('当前 2 阶约 161');

    const lkWTooltip = renderSkillBarTooltipHtml(lkVm, 'W');
    expect(lkWTooltip).toContain('护盾：98 / 146 / 195 + 44% 法强');
    expect(lkWTooltip).toContain('当前 2 阶约 190');

    const lkRTooltip = renderSkillBarTooltipHtml(lkVm, 'R');
    expect(lkRTooltip).toContain('基础回复：120 / 165 + 55% 法强');
    expect(lkRTooltip).toContain('当前 1 阶约 175');

    const lkETooltip = renderSkillBarTooltipHtml(lkVm, 'E');
    expect(lkETooltip).toContain('魔法伤害：75 / 130 + 80% 法强');
    expect(lkETooltip).toContain('当前 1 阶约 155（税前 · 每跳约 31）');

    // 遍历全部 6 英雄 × 4 主动技能：每张浮卡均渲染数值公式，零 NaN、零裸小数 0.03
    for (const hero of HERO_LIST) {
      const vm = buildSkillBarViewModel(
        makeHeroUnit({
          heroId: hero.id,
          level: 12,
          maxHp: hero.baseStats.maxHp + 11 * hero.growthStats.maxHp,
          attackDamage: hero.baseStats.attackDamage + 11 * hero.growthStats.attackDamage,
          abilityPower: hero.baseStats.abilityPower + 11 * hero.growthStats.abilityPower,
        }),
      )!;
      for (const slot of ['Q', 'W', 'E', 'R'] as const) {
        const html = renderSkillBarTooltipHtml(vm, slot);
        const formula = formatSkillFormula(hero.skills[slot]);
        expect(formula.formulaText.length).toBeGreaterThan(0);
        expect(html).toContain('data-role="tooltip-formula"');
        expect(html).toContain(formula.formulaText);
        expect(html).not.toContain('NaN');
        expect(html).not.toContain('0.03');
        expect(html).not.toContain('0.045');
      }
    }

    // 向后兼容：省略 attackDamage / abilityPower 的旧构造 SkillBarViewModel 与非有限数值均安全估算
    const { attackDamage: _omittedAd, abilityPower: _omittedAp, ...legacyVm } = nsVm;
    const legacyWTooltip = renderSkillBarTooltipHtml(legacyVm, 'W');
    expect(legacyWTooltip).toContain('魔法伤害：54 / 86 / 122 + 36% 攻击 + 45% 法强');
    expect(legacyWTooltip).not.toContain('NaN');

    const nanStatsVm: SkillBarViewModel = {
      ...iwVm,
      maxHp: Number.NaN,
      attackDamage: Number.NaN,
      abilityPower: Number.POSITIVE_INFINITY,
    };
    const nanTooltip = renderSkillBarTooltipHtml(nanStatsVm, 'Q');
    expect(nanTooltip).toContain('物理伤害：54 / 80 / 110 + 38% 攻击 + 3% 最大生命');
    expect(nanTooltip).toContain('当前 2 阶约 80（税前）');
    expect(nanTooltip).not.toContain('NaN');

    // 纯函数校验：星火术士 R 魔法公式
    const ssRFormula = formatSkillFormula(HERO_MAP.starspark.skills.R, {
      rank: 2,
      unlocked: true,
      attackDamage: 90,
      abilityPower: 200,
      maxHp: 1100,
    });
    expect(ssRFormula.formulaText).toBe(
      '魔法伤害：180 / 270 + 66% 法强（0.85s预警 · 210码0.75s眩晕+2s陨坑 · 12级+3颗小星陨）',
    );
    expect(ssRFormula.estimateValue).toBe(402);
    expect(ssRFormula.estimateText).toBe(
      '当前 2 阶约 402（税前 · 陨坑总伤约 68 · 12级小星陨各约 52）',
    );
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
  private readonly listeners = new Map<string, Array<() => void>>();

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

  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type);
    if (list) {
      list.push(listener);
    } else {
      this.listeners.set(type, [listener]);
    }
  }

  dispatchEvent(type: string): void {
    const list = this.listeners.get(type);
    if (!list) return;
    for (const listener of [...list]) {
      listener();
    }
  }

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
      expect(tooltipEl.innerHTML).toContain('6% 最大生命值');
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

  it('renders Ironwall passive formula bar, Q/F/E/R clarification estimates, and separate E-taunt vs R-seal countdown & Lv12 detonation pills', () => {
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      const iwRichSnap: IronwallHudSnapshot = {
        rockStacks: 8,
        maxRockStacks: 10,
        rockDecayRemainingSeconds: 4.1,
        passiveDrPercent: 8,
        wFortifyRemainingSeconds: 2.6,
        towerShieldShareActive: true,
        lastSharedTowerId: 2,
        lastSharedTowerShieldAmount: 112,
        towerShieldShareRemainingSeconds: 2.6,
        lastQHitCount: 5,
        lastQRefunded: true,
        qRefundFlashRemainingSeconds: 2.2,
        lastTauntCount: 5,
        tauntRemainingSeconds: 2.4,
        activeSealRings: 1,
        sealRingRemainingSeconds: 3.6,
        sealRingTotalDurationSeconds: 3.8,
        sealRingDetonatesOnExpire: true,
        sealRingRootedCount: 5,
        shockwaveFlashRemainingSeconds: 0.3,
        rDetonateFlashRemainingSeconds: 0,
        lastRDetonateHitCount: 0,
      };
      const baseHero = makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 12,
        maxHp: 2000,
        hp: 1800,
        attackDamage: 120,
        shield: 280,
      });
      const iwVm = buildSkillBarViewModel(baseHero, { ironwall: iwRichSnap })!;
      // Both E taunt & R seal ring report independent activeBuffSeconds
      expect(iwVm.slots[2]?.activeBuffSeconds).toBeCloseTo(2.4, 3);
      expect(iwVm.slots[3]?.activeBuffSeconds).toBeCloseTo(3.6, 3);

      handle.update(iwVm);
      expect(statusTagsEl.innerHTML).toContain('岩契 8/10 (-8%伤)');
      expect(statusTagsEl.innerHTML).toContain('磐岩震波!');
      expect(statusTagsEl.innerHTML).toContain('裂垣聚敌 5 · -35%CD!');
      expect(statusTagsEl.innerHTML).toContain('护塔分盾 +112 · 2.6s');
      expect(statusTagsEl.innerHTML).toContain('嘲讽 5敌 · 2.4s');
      expect(statusTagsEl.innerHTML).toContain('封岳定身 5敌 · 3.6s（蓄二爆）');

      // Passive 'P' tooltip displays live rock-wave & shield formula and refreshes when maxHp increases
      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain('满10层岩波：32 + 3.5% 最大生命');
      expect(tooltipEl.innerHTML).toContain('当前岩波约 102（税前） · 护盾约 88');

      const tankierVm = buildSkillBarViewModel(
        { ...baseHero, maxHp: 3000, hp: 2800 },
        { ironwall: iwRichSnap },
      )!;
      handle.update(tankierVm);
      expect(tooltipEl.innerHTML).toContain('当前岩波约 137（税前） · 护盾约 118');

      // Q / W / E / R tooltips include clarification suffixes & live estimates
      handle.setTooltipSlot('Q');
      expect(tooltipEl.innerHTML).toContain('260码顶盾聚拢 · 命中≥3敌返35%冷却');
      handle.setTooltipSlot('W');
      expect(tooltipEl.innerHTML).toContain('260码护塔+40%分盾');
      expect(tooltipEl.innerHTML).toContain('护塔分盾约');
      handle.setTooltipSlot('E');
      expect(tooltipEl.innerHTML).toContain('破甲 18%/28% 持续4s');
      expect(tooltipEl.innerHTML).toContain('嘲讽 2.8s · 破甲 28%');
      handle.setTooltipSlot('R');
      expect(tooltipEl.innerHTML).toContain('定身 3.8s');
      expect(tooltipEl.innerHTML).toContain('12级二爆约');

      // Post-detonation celebration pill after seal ring expires
      handle.update(
        buildSkillBarViewModel(baseHero, {
          ironwall: {
            ...iwRichSnap,
            activeSealRings: 0,
            sealRingRemainingSeconds: 0,
            lastTauntCount: 0,
            tauntRemainingSeconds: 0,
            rDetonateFlashRemainingSeconds: 2.8,
            lastRDetonateHitCount: 7,
          },
        })!,
      );
      expect(statusTagsEl.innerHTML).toContain('千钧引爆命中 7敌!');
      expect(statusTagsEl.innerHTML).not.toContain('封岳定身');

      handle.destroy();
    });
  });

  it('anchors shield bar dynamically to HP bar right edge when low HP and clamps cleanly on overflow, plus invalidates tooltip estimate on stat changes', () => {
    // CSS 回归守卫：.bl-bar-shield 严禁保留 right: 0，且必须含 left 80ms linear 过渡
    const cssText = readFileSync(new URL('./skillBar.css', import.meta.url), 'utf8');
    const shieldRuleMatch = /\.bl-bar-shield\s*\{([^}]*)\}/.exec(cssText);
    expect(shieldRuleMatch).not.toBeNull();
    const shieldRuleBody = shieldRuleMatch![1]!;
    expect(shieldRuleBody).not.toMatch(/\bright\s*:\s*0/);
    expect(shieldRuleBody).toContain('left 80ms linear');

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const hpFillEl = root.querySelector('[data-role="hp-fill"]')!;
      const shieldFillEl = root.querySelector('[data-role="shield-fill"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      // [Audit2 P1-5] 挂载初态（尚未调用 update 前）护盾条必须 display:none，杜绝 1.5px 亮色左边框伪影
      expect(shieldFillEl.attributes.style).toContain('display:none');

      // 残血 40% 血 + 20% 盾 -> 护盾无缝紧贴血条右端 left = 40.0%, width = 20.0%
      const lowHpVm = buildSkillBarViewModel(
        makeHeroUnit({
          heroId: 'ironwall',
          level: 6,
          hp: 400,
          maxHp: 1000,
          shield: 200,
        }),
      )!;
      handle.update(lowHpVm);
      expect(hpFillEl.style.width).toBe('40.0%');
      expect(shieldFillEl.style.display).toBe('block');
      expect(shieldFillEl.style.left).toBe('40.0%');
      expect(shieldFillEl.style.width).toBe('20.0%');

      // 满血/高血溢出 90% 血 + 25% 盾 -> 自动贴右对齐不越界 left = 75.0%, width = 25.0%
      handle.update({ ...lowHpVm, hp: 900, maxHp: 1000, shield: 250 });
      expect(hpFillEl.style.width).toBe('90.0%');
      expect(shieldFillEl.style.display).toBe('block');
      expect(shieldFillEl.style.left).toBe('75.0%');
      expect(shieldFillEl.style.width).toBe('25.0%');

      // 满血 100% + 15% 盾 -> left = 85.0%, width = 15.0%
      handle.update({ ...lowHpVm, hp: 1000, maxHp: 1000, shield: 150 });
      expect(shieldFillEl.style.left).toBe('85.0%');
      expect(shieldFillEl.style.width).toBe('15.0%');

      // 超额大盾（>= 100% 最大生命） -> 夹紧在 left = 0.0%, width = 100.0%
      handle.update({ ...lowHpVm, hp: 500, maxHp: 1000, shield: 1200 });
      expect(shieldFillEl.style.left).toBe('0.0%');
      expect(shieldFillEl.style.width).toBe('100.0%');

      // 护盾耗尽隐藏
      handle.update({ ...lowHpVm, hp: 500, maxHp: 1000, shield: 0 });
      expect(shieldFillEl.style.display).toBe('none');

      // 悬停铁壁 W 时最大生命变化应立即刷新浮卡估算值（106 + 990*0.06=165 -> 106 + 1300*0.06=184）
      handle.update({ ...lowHpVm, maxHp: 990, hp: 990 });
      handle.setTooltipSlot('W');
      expect(tooltipEl.innerHTML).toContain('护盾：70 / 106 / 142 + 6% 最大生命');
      expect(tooltipEl.innerHTML).toContain('当前 2 阶约 165');

      handle.update({ ...lowHpVm, maxHp: 1300, hp: 1300 });
      expect(tooltipEl.innerHTML).toContain('当前 2 阶约 184');

      // [Audit2 P1-5] 断潮客残血实时估算 1:1 对齐实机（6 级 30% 血 AD=85 大招 393 而非 238，满血/阵亡不误算，血量变动即时刷新浮卡缓存）
      const tbLowHpVm = buildSkillBarViewModel(
        makeHeroUnit({
          heroId: 'tidebreaker',
          level: 6,
          hp: 279,
          maxHp: 930,
          attackDamage: 85,
          alive: true,
        }),
        {
          tidebreaker: {
            missingHpPercent: 70,
            passiveDamageBonusPercent: 35,
            passiveAttackSpeedBonusPercent: 19.6,
            q2Ready: false,
            q2RemainingSeconds: 0,
            stanceRemainingSeconds: 1.0,
            stanceStoredDamage: 140,
            lastRKillCount: 0,
            lastRRefundPercent: 0,
          },
        },
      )!;
      handle.update(tbLowHpVm);
      handle.setTooltipSlot('R');
      expect(tooltipEl.innerHTML).toContain('当前 1 阶约 393（税前 · 含逆潮 +35% &amp; 残血 +30%）');

      // 切回满血 -> 浮卡缓存立即失效并回归基础估算 238
      handle.update({ ...tbLowHpVm, hp: 930 });
      expect(tooltipEl.innerHTML).toContain('当前 1 阶约 238（税前）');
      expect(tooltipEl.innerHTML).not.toContain('含逆潮');

      // 阵亡（alive: false, hp: 0）不误加残血增伤
      handle.update({ ...tbLowHpVm, hp: 0, alive: false });
      expect(tooltipEl.innerHTML).toContain('当前 1 阶约 238（税前）');
      expect(tooltipEl.innerHTML).not.toContain('含逆潮');

      // 断潮客 W 残血 + 蓄伤 140：2 阶 (82 + 85*0.39 + 140) * 1.35 = 255.15 * 1.35 = 344.45 -> 344；2 阶回血 140 * 0.8 = 112
      handle.update(tbLowHpVm);
      handle.setTooltipSlot('W');
      expect(tooltipEl.innerHTML).toContain('当前 2 阶约 344（税前 · 含蓄伤 +140 · 预计回血约 112 · 含逆潮 +35%）');

      // 灯语者 Q 双效（治疗 + 90% 对敌魔伤）与多段/持续/二爆技能口径
      const lkQFormula = formatSkillFormula(HERO_MAP.lanternkeeper.skills.Q, {
        rank: 2,
        unlocked: true,
        attackDamage: 60,
        abilityPower: 100,
        maxHp: 800,
      });
      expect(lkQFormula.formulaText).toBe(
        '治疗：64 / 96 / 132 + 65% 法强（低血治疗+30% · 对敌90%魔伤）',
      );
      expect(lkQFormula.estimateText).toBe('当前 2 阶约 161（低血约 209 · 对敌 145 税前魔伤）');

      expect(formatSkillFormula(HERO_MAP.windplume.skills.Q).formulaText).toContain(
        '（单箭最多穿透3敌 · 5箭贴脸最高 2.4×）',
      );
      expect(formatSkillFormula(HERO_MAP.ironwall.skills.R).formulaText).toContain(
        '（40%瞬发+60%震伤 · 12级+50%二爆）',
      );
      expect(formatSkillFormula(HERO_MAP.nightswallow.skills.Q).formulaText).toContain(
        '（单刃 · 交汇主目标 1.65×）',
      );
      expect(formatSkillFormula(HERO_MAP.starspark.skills.W).formulaText).toContain('（3秒7跳总伤）');
      expect(formatSkillFormula(HERO_MAP.lanternkeeper.skills.E).formulaText).toContain(
        '（4秒5跳总伤 · 友军+30%移速/+15%攻速 · 敌30%减速/打断冲锋）',
      );

      handle.destroy();
    });
  });

  it('[Audit-6b] renders Tidebreaker Q2 free-window meta & <35% execute estimate and Windplume E damage cap / special armor-pen clarification', () => {
    // 1) 断潮客 Q2「回潮斩」免费二段窗口：不误标「冷却 9.5s」，精确展示剩余窗口与 <35% 血 +30% 斩杀估算
    const tbQ2Vm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        level: 6,
        hp: 930,
        maxHp: 930,
        attackDamage: 100,
        skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
      }),
      {
        tidebreaker: {
          missingHpPercent: 0,
          passiveDamageBonusPercent: 0,
          passiveAttackSpeedBonusPercent: 0,
          q2Ready: true,
          q2RemainingSeconds: 2.4,
          stanceRemainingSeconds: 0,
          stanceStoredDamage: 0,
          lastRKillCount: 0,
          lastRRefundPercent: 0,
        },
      },
    )!;
    const tbQ2Html = renderSkillBarTooltipHtml(tbQ2Vm, 'Q');
    expect(tbQ2Html).toContain('[Q] 回潮斩');
    expect(tbQ2Html).toContain('免费二段 · 窗口 2.4s');
    expect(tbQ2Html).not.toContain('冷却 ');
    // 2 阶 base 75 + 100 * 0.45 = 120；<35% 血斩杀 = round(120 * 1.3) = 156
    expect(tbQ2Html).toContain('当前 2 阶约 120（税前 · &lt;35%血斩杀约 156）');

    // 2) 风翎 E「猎风印羽」公式明确标注单次上限 60/85 与对空/攻城车 +18/+28 穿甲
    const wpLv9Vm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'windplume', level: 9 }))!;
    const wpEHtml = renderSkillBarTooltipHtml(wpLv9Vm, 'E');
    expect(wpEHtml).toContain('附伤：3% / 4.5% 目标最大生命（单次上限 60/85 · 对空/攻城车 +18/+28 穿甲）');
    expect(wpEHtml).toContain('当前 2 阶 4.5% 目标最大生命（单次上限 85）');

    // 3) 断潮客 Q2 最后 1~2 帧剩余时间 < 0.05s 同样保底显示 0.1s，不闪现 0s
    const tbQ2EdgeHtml = renderSkillBarTooltipHtml(
      {
        ...tbQ2Vm,
        tidebreaker: { ...tbQ2Vm.tidebreaker!, q2RemainingSeconds: 0.02 },
      },
      'Q',
    );
    expect(tbQ2EdgeHtml).toContain('免费二段 · 窗口 0.1s');
    expect(tbQ2EdgeHtml).not.toContain('窗口 0s');
  });

  it('renders Nightswallow passive live formula, Q/W/E/R skill clarifications, and HUD OOC countdown & E silence-count pills cleanly', () => {
    const nsLv12Vm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'nightswallow',
        name: '夜燕',
        silhouette: 'wing',
        level: 12,
        attackDamage: 120,
        abilityPower: 60,
      }),
      {
        nightswallow: {
          featherReady: false,
          outOfCombatProgressRatio: 0.5,
          activeMarkedCount: 2,
          wBuffRemainingSeconds: 0.02,
          eVeilRemainingSeconds: 1.2,
          rEscapeRemainingSeconds: 0.03,
          lastQDoubleHits: 1,
          lastESilenceCount: 3,
          wResetCount: 2,
        },
      },
    )!;

    // 被动「衔羽破绽」展示实时公式（30 + 8*12 + 0.24*120 + 0.35*60 = 175.8 -> 176）与无视 30% 魔抗
    const pHtml = renderSkillBarTooltipHtml(nsLv12Vm, 'P');
    expect(pHtml).toContain('魔法伤害：30 + 8×等级 + 24% 攻击 + 35% 法强（无视 30% 魔抗）');
    expect(pHtml).toContain('当前 Lv.12 约 176（税前）');

    // Q：单刃 + 1.65x 交汇主目标实时预估（124 + 0.56*120 = 191.2 -> 191；交汇 191.2*1.65 = 315.48 -> 315）
    const qHtml = renderSkillBarTooltipHtml(nsLv12Vm, 'Q');
    expect(qHtml).toContain('物理伤害：58 / 88 / 124 + 56% 攻击（单刃 · 交汇主目标 1.65×）');
    expect(qHtml).toContain('当前 3 阶约 191（税前 · 交汇约 315）');

    // W(F)：背刺/印记魔伤（122 + 43.2 + 27 = 192.2）+ 同步衔羽破绽（175.8）= 368
    const wHtml = renderSkillBarTooltipHtml(nsLv12Vm, 'W');
    expect(wHtml).toContain('魔法伤害：54 / 86 / 122 + 36% 攻击 + 45% 法强（背刺/印记触发 · 另附衔羽破绽）');
    expect(wHtml).toContain('当前 3 阶约 192（税前 · 含衔羽合计约 368）');

    // E：沉默时长与 55% 闪避减伤口径
    const eHtml = renderSkillBarTooltipHtml(nsLv12Vm, 'E');
    expect(eHtml).toContain('魔法伤害：60 / 105 + 50% 法强（沉默 1.6/2.2s · 55%闪避减伤）');
    expect(eHtml).toContain('当前 2 阶约 135（税前）');

    // R：三段总伤 + 18%/24% 已损血斩杀 + 首领上限 420/620 + 12 级 0.8s 眩晕与 140 码溢出真伤 + 含衔羽起手合计
    const rHtml = renderSkillBarTooltipHtml(nsLv12Vm, 'R');
    expect(rHtml).toContain(
      '物理伤害：215 / 335 + 100% 攻击（三段总伤 · +18%/24%已损血斩杀，首领上限 420/620 · 12级0.8s眩晕+140码溢出真伤）',
    );
    expect(rHtml).toContain('当前 2 阶约 455（税前 · +24%已损血斩杀 · 含衔羽起手约 631 · 12级眩晕 0.8s）');

    // DOM 挂载校验：脱战蓄羽倒计时、羽幕+沉默数合并胶囊、残帧 0.1s 保底，以及被动悬停中攻强变动立刻失效重绘
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      handle.update(nsLv12Vm);
      expect(statusTagsEl.innerHTML).toContain('脱战蓄羽 2.0s');
      expect(statusTagsEl.innerHTML).toContain('印记 2');
      expect(statusTagsEl.innerHTML).toContain('掠影 0.1s');
      expect(statusTagsEl.innerHTML).toContain('羽幕 1.2s · 沉默 3敌');
      expect(statusTagsEl.innerHTML).toContain('脱身 0.1s');
      expect(statusTagsEl.innerHTML).toContain('重置F ×2');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain('当前 Lv.12 约 176（税前）');
      handle.update({ ...nsLv12Vm, attackDamage: 160, abilityPower: 100 });
      // 30 + 96 + 38.4 + 35 = 199.4 -> 199
      expect(tooltipEl.innerHTML).toContain('当前 Lv.12 约 199（税前）');

      handle.destroy();
    });
  });

  it('renders Lanternkeeper passive live formula, W/E/R skill clarifications, and live R rescue/post-bloom HUD pills', () => {
    const lkActiveVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: '灯语者',
        silhouette: 'lantern',
        level: 12,
        abilityPower: 100,
      }),
      {
        lanternkeeper: {
          afterglowAttackReady: true,
          afterglowActive: true,
          markedEnemyCount: 1,
          activePathCount: 1,
          eternalInvulnActiveCount: 2,
          lastWTargetKind: 'tower',
          lastRCleanseCount: 2,
          eternalRemainingSeconds: 1.8,
          eternalTotalDurationSeconds: 2.4,
          eternalBlockedDamage: 540,
          eternalLethalSaveCount: 1,
          lastRTotalBlocked: 0,
          lastRTotalHeal: 0,
          lastRLethalSaveCount: 0,
          lastRSummaryFlashSeconds: 0,
          wShieldRemainingSeconds: 2.7,
        },
      },
    )!;

    // 被动「守望余辉」公式（28 + 5*12 + 0.50*100 = 138）
    const pHtml = renderSkillBarTooltipHtml(lkActiveVm, 'P');
    expect(pHtml).toContain('魔法伤害：28 + 5×等级 + 50% 法强（光尘普攻 · 友军+8%增伤 · 3s +15%移速/+6回蓝）');
    expect(pHtml).toContain('当前 Lv.12 约 138（税前）');

    // W(F) 护盾与护塔 +18% 实时估算（195 + 44 = 239；护塔 239*1.18 = 282）
    const wHtml = renderSkillBarTooltipHtml(lkActiveVm, 'W');
    expect(wHtml).toContain('护盾：98 / 146 / 195 + 44% 法强（4秒护盾 · 护塔+18%盾/+20%攻速 · 友军+25%移速）');
    expect(wHtml).toContain('当前 3 阶约 239（护塔约 282）');

    // R 全图无敌+32%抵挡回血+12级护塔盾/减伤说明与当前阶位无敌时长/护塔实算（210 + 0.52*100 = 262）
    const rHtml = renderSkillBarTooltipHtml(lkActiveVm, 'R');
    expect(rHtml).toContain(
      '基础回复：120 / 165 + 55% 法强（全图友军 2/2.4s无敌+驱散 · 结束回血+32%抵挡伤害 · 12级 420码护塔210+52%法强盾/+25%减伤）',
    );
    expect(rHtml).toContain('当前 2 阶约 220（2.4s全队无敌 · 12级护塔约 262）');

    // DOM 状态栏：R 生效期（倒计时+挡伤+绝境救下+驱散+星盾护塔计时）-> R 结束战报闪耀（绝境救下+挡伤+回血）
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      handle.update(lkActiveVm);
      expect(statusTagsEl.innerHTML).toContain('长明无敌 1.8s · 挡 540');
      expect(statusTagsEl.innerHTML).toContain('绝境救下 1人!');
      expect(statusTagsEl.innerHTML).toContain('驱散 2控');
      expect(statusTagsEl.innerHTML).toContain('星盾护塔 2.7s');

      handle.update({
        ...lkActiveVm,
        lanternkeeper: {
          ...lkActiveVm.lanternkeeper!,
          eternalInvulnActiveCount: 0,
          eternalRemainingSeconds: 0,
          lastRTotalBlocked: 620,
          lastRTotalHeal: 418,
          lastRLethalSaveCount: 1,
          lastRSummaryFlashSeconds: 3.2,
          lastWTargetKind: 'hero',
          wShieldRemainingSeconds: 0.02,
        },
      });
      expect(statusTagsEl.innerHTML).toContain('绝境救下 1人 · 挡 620 · 回血 +418');
      expect(statusTagsEl.innerHTML).toContain('星盾护友 0.1s');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      // 被动悬停中法强变动立刻刷新估算
      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain('当前 Lv.12 约 138（税前）');
      handle.update({ ...lkActiveVm, abilityPower: 200 });
      // 28 + 60 + 100 = 188
      expect(tooltipEl.innerHTML).toContain('当前 Lv.12 约 188（税前）');

      handle.destroy();
    });
  });

  it('renders Windplume passive live formula, Q/W/E/R clarifications, tailwind R highlight, and restrained 4th-arrow / pierce / snipe HUD pills', () => {
    const wpLv12Vm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'windplume',
        name: '风翎',
        silhouette: 'bow',
        level: 12,
        attackDamage: 120,
        abilityPower: 0,
      }),
      {
        windplume: {
          windStacks: 6,
          maxWindStacks: 6,
          windRemainingSeconds: 3.4,
          kiteReady: true,
          kiteMoveProgressRatio: 1,
          bonusAttackSpeedPercent: 21,
          bonusMoveSpeedPercent: 18,
          shotsUntilPiercing: 1,
          nextShotIsPiercing: true,
          lastPierceHitCount: 3,
          pierceFlashRemainingSeconds: 1.4,
          wRangeBuffRemainingSeconds: 0.02,
          eBuffRemainingSeconds: 4.2,
          activeCyclones: 1,
          activeTailwinds: 1,
          tailwindRemainingSeconds: 3.6,
          lastRHitCount: 5,
          lastRBonusHitCount: 2,
          rSummaryFlashRemainingSeconds: 2.5,
        },
      },
    )!;

    // W / E / R independent activeBuffSeconds
    expect(wpLv12Vm.slots[1]?.activeBuffSeconds).toBeCloseTo(0.02, 3);
    expect(wpLv12Vm.slots[2]?.activeBuffSeconds).toBeCloseTo(4.2, 3);
    expect(wpLv12Vm.slots[3]?.activeBuffSeconds).toBeCloseTo(3.6, 3);

    // Passive「顺风连弦」formula bar: 120 * 0.6 = 72
    const pHtml = renderSkillBarTooltipHtml(wpLv12Vm, 'P');
    expect(pHtml).toContain('第4箭贯风：60% 攻击穿透物理伤害');
    expect(pHtml).toContain('每层风势+3.5%攻速/+3%移速 · 上限6层 4s · 走位≥18码普攻刷新');
    expect(pHtml).toContain('当前贯风约 72（税前） · 满层 +21%攻速/+18%移速');

    // Q: 165 + 0.62 * 120 = 239.4 -> 239; 5-arrow max = 239.4 * 2.4 = 574.56 -> 575
    const qHtml = renderSkillBarTooltipHtml(wpLv12Vm, 'Q');
    expect(qHtml).toContain('（单箭最多穿透3敌 · 5箭贴脸最高 2.4×）');
    expect(qHtml).toContain('当前 3 阶约 239（税前 · 贴脸满箭约 575）');

    // W(F): 130 + 0.4 * 120 = 178
    const wHtml = renderSkillBarTooltipHtml(wpLv12Vm, 'W');
    expect(wHtml).toContain('（滑步240码 · 气旋35%减速击退 · 2s射程+45）');
    expect(wHtml).toContain('当前 3 阶约 178（税前）');

    // R: 355 + 0.95 * 120 = 469; +20% bonus = 562.8 -> 563
    const rHtml = renderSkillBarTooltipHtml(wpLv12Vm, 'R');
    expect(rHtml).toContain('（860码贯通 · 对空/450码外+20% · 12级4s顺风+25%移速）');
    expect(rHtml).toContain('当前 2 阶约 469（税前 · 远距/对空约 563）');

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      handle.update(wpLv12Vm);
      expect(statusTagsEl.innerHTML).toContain('风势 6/6·3.4s·走A续风');
      expect(statusTagsEl.innerHTML).toContain('贯风就绪');
      expect(statusTagsEl.innerHTML).toContain('贯风穿刺 3敌');
      expect(statusTagsEl.innerHTML).toContain('猎风 4.2s');
      expect(statusTagsEl.innerHTML).toContain('射程+45 · 0.1s');
      expect(statusTagsEl.innerHTML).toContain('顺风带 3.6s');
      expect(statusTagsEl.innerHTML).toContain('贯岳 5敌 · 远狙2');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      // Passive tooltip refreshes live when attackDamage rises (120 -> 200 => 72 -> 120)
      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain('当前贯风约 72（税前）');
      handle.update({ ...wpLv12Vm, attackDamage: 200 });
      expect(tooltipEl.innerHTML).toContain('当前贯风约 120（税前）');

      // When not piercing ready and no active flashes, falls back to restrained shot counter
      handle.update({
        ...wpLv12Vm,
        windplume: {
          ...wpLv12Vm.windplume!,
          windStacks: 2,
          windRemainingSeconds: 0.02,
          kiteReady: false,
          shotsUntilPiercing: 3,
          nextShotIsPiercing: false,
          pierceFlashRemainingSeconds: 0,
          wRangeBuffRemainingSeconds: 0,
          eBuffRemainingSeconds: 0,
          activeTailwinds: 0,
          tailwindRemainingSeconds: 0,
          rSummaryFlashRemainingSeconds: 0,
        },
      });
      expect(statusTagsEl.innerHTML).toContain('风势 2/6·0.1s');
      expect(statusTagsEl.innerHTML).toContain('贯风 3箭');
      expect(statusTagsEl.innerHTML).not.toContain('贯风就绪');
      expect(statusTagsEl.innerHTML).not.toContain('贯风穿刺');
      expect(statusTagsEl.innerHTML).not.toContain('顺风带');

      handle.destroy();
    });
  });

  it('renders Starspark passive live formula, Q/W/E/R clarifications, live W/R countdown highlights, and E-refund / meteor / chain HUD pills', () => {
    const ssLv12Vm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'starspark',
        name: '星火术士',
        silhouette: 'star',
        level: 12,
        attackDamage: 80,
        abilityPower: 200,
      }),
      {
        starspark: {
          burningEnemyCount: 5,
          maxStackEnemyCount: 3,
          pendingOrbCount: 1,
          activeTrailCount: 1,
          pendingMeteorCount: 1,
          activeCraterCount: 0,
          chainDetonationCount: 4,
          lastQExpanded: true,
          lastEManaRestored: 80,
          lastChainDetonationCount: 2,
          chainFlashRemainingSeconds: 1.8,
          activeMeteorCountdownSeconds: 0.65,
          activeTrailRemainingSeconds: 3.2,
          activeCraterRemainingSeconds: 0,
          eRefundFlashRemainingSeconds: 1.5,
        },
      },
    )!;

    // W trail & R pending meteor countdown highlights
    expect(ssLv12Vm.slots[1]?.activeBuffSeconds).toBeCloseTo(3.2, 3);
    expect(ssLv12Vm.slots[3]?.activeBuffSeconds).toBeCloseTo(0.65, 3);

    // Passive「余烬星链」formula: 3-stack DPS = 11.1 + 0.099*200 = 30.9 -> 31/s; chain = 15 + 36 + 28 = 79
    const pHtml = renderSkillBarTooltipHtml(ssLv12Vm, 'P');
    expect(pHtml).toContain('3层星灼每秒：11.1 + 9.9% 法强（3s） · 140码殉爆：15 + 3×等级 + 14% 法强');
    expect(pHtml).toContain('当前 Lv.12 满层约 31/s · 殉爆约 79（税前）');

    // Q/W/E/R clarifications & live estimates
    const qHtml = renderSkillBarTooltipHtml(ssLv12Vm, 'Q');
    expect(qHtml).toContain('（0.25s延迟 · 115码 / 命中星灼扩至140码）');
    // W: 116 + 0.37*200 = 190; per pulse = round(190/7) = 27
    const wHtml = renderSkillBarTooltipHtml(ssLv12Vm, 'W');
    expect(wHtml).toContain('（3秒7跳总伤）');
    expect(wHtml).toContain('当前 3 阶约 190（税前 · 每跳约 27 · 15%减速）');
    // E: 88 + 0.34*200 = 156; max 5-hit refund = 75
    const eHtml = renderSkillBarTooltipHtml(ssLv12Vm, 'E');
    expect(eHtml).toContain('（165码聚怪 · 每敌回10/15蓝，上限5敌）');
    expect(eHtml).toContain('当前 2 阶约 156（税前 · 满5敌回蓝 +75）');
    // R: 270 + 0.66*200 = 402; crater = round((8.5 + 0.042*200)*4) = 68; mini = round(402*0.13) = 52
    const rHtml = renderSkillBarTooltipHtml(ssLv12Vm, 'R');
    expect(rHtml).toContain('（0.85s预警 · 210码0.75s眩晕+2s陨坑 · 12级+3颗小星陨）');
    expect(rHtml).toContain('当前 2 阶约 402（税前 · 陨坑总伤约 68 · 12级小星陨各约 52）');

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      handle.update(ssLv12Vm);
      expect(statusTagsEl.innerHTML).toContain('星灼 5敌');
      expect(statusTagsEl.innerHTML).toContain('满层殉爆 3');
      expect(statusTagsEl.innerHTML).toContain('焦土星轨 3.2s');
      expect(statusTagsEl.innerHTML).toContain('聚星回蓝 +80');
      expect(statusTagsEl.innerHTML).toContain('陨星预警 0.7s');
      expect(statusTagsEl.innerHTML).toContain('余烬连锁 ×2!');

      // Passive tooltip refreshes immediately when AP rises (200 -> 300 => burn 41/s, chain 93)
      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain('当前 Lv.12 满层约 31/s · 殉爆约 79（税前）');
      handle.update({ ...ssLv12Vm, abilityPower: 300 });
      expect(tooltipEl.innerHTML).toContain('当前 Lv.12 满层约 41/s · 殉爆约 93（税前）');

      // Crater active + 0.1s floor + chain flash expired falls back to total chain count
      handle.update({
        ...ssLv12Vm,
        starspark: {
          ...ssLv12Vm.starspark!,
          activeTrailRemainingSeconds: 0.02,
          pendingMeteorCount: 0,
          activeMeteorCountdownSeconds: 0,
          activeCraterCount: 1,
          activeCraterRemainingSeconds: 0.03,
          eRefundFlashRemainingSeconds: 0,
          chainFlashRemainingSeconds: 0,
          lastChainDetonationCount: 0,
        },
      });
      expect(statusTagsEl.innerHTML).toContain('焦土星轨 0.1s');
      expect(statusTagsEl.innerHTML).toContain('灼烧陨坑 0.1s');
      expect(statusTagsEl.innerHTML).toContain('星链 ×4');
      expect(statusTagsEl.innerHTML).not.toContain('聚星回蓝');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      handle.destroy();
    });
  });

  it('renders Tidebreaker passive live formula with HP/alive refresh, Q/W/E/R clarifications, and Q2/W/R payoff HUD pills', () => {
    const tbLv12Vm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: '断潮客',
        silhouette: 'blade',
        level: 12,
        hp: 700,
        maxHp: 2000,
        attackDamage: 120,
        alive: true,
      }),
      {
        tidebreaker: {
          missingHpPercent: 65,
          passiveDamageBonusPercent: 33,
          passiveAttackSpeedBonusPercent: 18.2,
          q2Ready: true,
          q2RemainingSeconds: 2.3,
          stanceRemainingSeconds: 1.1,
          stanceStoredDamage: 185,
          lastRKillCount: 2,
          lastRRefundPercent: 12,
          lastQ2ExecuteCount: 2,
          q2ExecuteFlashRemainingSeconds: 1.8,
          lastWCounterHitCount: 0,
          lastWCounterHeal: 0,
          wCounterFlashRemainingSeconds: 0,
          lastRShieldShatterCount: 3,
          rSummaryFlashRemainingSeconds: 3.1,
        },
      },
    )!;

    // Passive「孤舟逆潮」at 65% missing HP (1300/2000): +33% dmg (round(0.65*50)=33), +18.2% AS
    const pHtml = renderSkillBarTooltipHtml(tbLv12Vm, 'P');
    expect(pHtml).toContain('每损10%血：+5%全伤 / +2.8%攻速（上限70%损血：+35%伤/+19.6%攻速）');
    expect(pHtml).toContain('当前已损 65% 血 · +33%伤 / +18.2%攻速');

    // Q/W/E/R clarifications & E live mark heal estimate (3 + 2000*0.006 = 15)
    const qHtml = renderSkillBarTooltipHtml(tbLv12Vm, 'Q');
    expect(qHtml).toContain('（一段80~250码突进 · 免费二段145码环斩，低于35%血+30%斩杀）');
    const wHtml = renderSkillBarTooltipHtml(tbLv12Vm, 'W');
    expect(wHtml).toContain('（20%减伤 · 蓄伤14%上限60%生命 · 190码反震+按阶60%/80%/100%回血）');
    const eHtml = renderSkillBarTooltipHtml(tbLv12Vm, 'E');
    expect(eHtml).toContain('（380码穿透30%/40%减速 · 拉近精英/攻城并3s裂浪印记减Q冷0.6s）');
    expect(eHtml).toContain('裂浪回血约 +15/击');
    const rHtml = renderSkillBarTooltipHtml(tbLv12Vm, 'R');
    expect(rHtml).toContain(
      '（620码破盾贯通 · 多目标每敌-12%下限55% · 首领削盾35%上限320/480 · 12级每斩返6%冷上限30%）',
    );

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      handle.update(tbLv12Vm);
      expect(statusTagsEl.innerHTML).toContain('逆潮 +33%伤/+18.2%攻速');
      expect(statusTagsEl.innerHTML).toContain('二段回潮 2.3s');
      expect(statusTagsEl.innerHTML).toContain('破浪斩杀 2敌!');
      expect(statusTagsEl.innerHTML).toContain('饮潮 1.1s (蓄185)');
      expect(statusTagsEl.innerHTML).toContain('斩杀 2 · 返12%CD · 破盾 3');

      // Passive tooltip immediately refreshes on HP change & death (alive: false -> 0%)
      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain('当前已损 65% 血 · +33%伤 / +18.2%攻速');
      handle.update({ ...tbLv12Vm, hp: 2000 });
      expect(tooltipEl.innerHTML).toContain('当前已损 0% 血 · +0%伤 / +0%攻速');
      handle.update({ ...tbLv12Vm, hp: 0, alive: false });
      expect(tooltipEl.innerHTML).toContain('当前已损 0% 血 · +0%伤 / +0%攻速');

      // W stance expired -> counter burst flash pill; R shatter-only pill (0 kills); 0.1s floor
      handle.update({
        ...tbLv12Vm,
        tidebreaker: {
          ...tbLv12Vm.tidebreaker!,
          q2RemainingSeconds: 0.02,
          stanceRemainingSeconds: 0,
          stanceStoredDamage: 0,
          lastWCounterHitCount: 4,
          lastWCounterHeal: 210,
          wCounterFlashRemainingSeconds: 1.6,
          lastRKillCount: 0,
          lastRRefundPercent: 0,
          lastRShieldShatterCount: 2,
          rSummaryFlashRemainingSeconds: 2.0,
        },
      });
      expect(statusTagsEl.innerHTML).toContain('二段回潮 0.1s');
      expect(statusTagsEl.innerHTML).toContain('饮潮反震 4敌·回+210');
      expect(statusTagsEl.innerHTML).toContain('沧海破盾 2敌!');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      handle.destroy();
    });
  });

  it('renders Duskbell bell silhouette, 5 bespoke skill glyphs, passive/active formulas, and HUD telemetry pills', () => {
    const dbDef = HERO_MAP.duskbell;
    const silSvg = renderHeroSilhouetteSvg(dbDef.silhouette, dbDef.signatureColor, dbDef.accentColor);
    expect(silSvg).toContain('<svg');
    expect(silSvg).toContain(dbDef.signatureColor);

    const slots: Array<'P' | SkillSlot> = ['P', 'Q', 'W', 'E', 'R'];
    const glyphSet = new Set(
      slots.map((slot) => renderSkillGlyphSvg('duskbell', slot, dbDef.signatureColor)),
    );
    expect(glyphSet.size).toBe(5);

    const dbHero = makeHeroUnit({
      heroId: 'duskbell',
      name: dbDef.name,
      silhouette: 'shield',
      level: 12,
      hp: 1500,
      maxHp: 1500,
      mana: 600,
      maxMana: 600,
      abilityPower: 120,
    });
    const dbVm = buildSkillBarViewModel(dbHero, {
      duskbell: {
        chimeStacks: 3,
        maxChimeStacks: 3,
        chimeDecayRemainingSeconds: 4.5,
        passiveDrPercent: 6,
        wFortifyRemainingSeconds: 2.2,
        lastWAllyShieldedCount: 1,
        lastWSharedTowerId: 7,
        lastQHitCount: 3,
        lastQShredCount: 1,
        lastESilenceCount: 2,
        lastRStunCount: 4,
        activeSanctuaries: 1,
        sanctuaryRemainingSeconds: 3.1,
        sanctuaryTotalDurationSeconds: 4.0,
        sanctuaryBurstsOnExpire: true,
        passiveFlashRemainingSeconds: 1.2,
        lastPassiveStacksConsumed: 3,
        rExpiryFlashRemainingSeconds: 0,
        lastRExpiryHitCount: 0,
      },
    })!;

    expect(renderSkillBarTooltipHtml(dbVm, 'P')).toContain('满3层');
    expect(renderSkillBarTooltipHtml(dbVm, 'Q')).toContain('300码扇形震退45码');
    expect(renderSkillBarTooltipHtml(dbVm, 'W')).toContain('友军50%/护塔25%分盾');
    expect(renderSkillBarTooltipHtml(dbVm, 'E')).toContain('150码瞬时沉默1.4/2s');
    expect(renderSkillBarTooltipHtml(dbVm, 'R')).toContain('230码眩晕1/1.4s');

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;
      handle.update(dbVm);
      expect(statusTagsEl.innerHTML).toContain('钟韵 3/3·6%减伤·4.5s');
      expect(statusTagsEl.innerHTML).toContain('余韵震波 ×3!');
      expect(statusTagsEl.innerHTML).toContain('青钟护垣 2.2s·护塔');
      expect(statusTagsEl.innerHTML).toContain('镇垣结界 3.1s（蓄二震）');

      // 悬停被动 P 期间升级或堆高血量/法强时，缓存键刷新并实时更新估算
      handle.setTooltipSlot('P');
      const beforePassiveTooltip = tooltipEl.innerHTML;
      expect(beforePassiveTooltip).toContain('当前 Lv.12');
      handle.update({ ...dbVm, maxHp: 2400, abilityPower: 220 });
      expect(tooltipEl.innerHTML).not.toBe(beforePassiveTooltip);

      // 0.02s 倒计时下限防 0.0s 闪烁，且结界结束后展示镇岳余震胶囊
      handle.update({
        ...dbVm,
        duskbell: {
          ...dbVm.duskbell!,
          chimeDecayRemainingSeconds: 0.02,
          wFortifyRemainingSeconds: 0.02,
          activeSanctuaries: 0,
          sanctuaryRemainingSeconds: 0,
          rExpiryFlashRemainingSeconds: 1.5,
          lastRExpiryHitCount: 3,
        },
      });
      expect(statusTagsEl.innerHTML).toContain('钟韵 3/3·6%减伤·0.1s');
      expect(statusTagsEl.innerHTML).toContain('青钟护垣 0.1s·护塔');
      expect(statusTagsEl.innerHTML).toContain('镇岳余震 3敌!');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      handle.destroy();
    });
  });

  it('[P2-7] hides misleading 返0%CD on Lv.6-11 Tidebreaker R kills while preserving shatter count and Lv.12 refund tag', () => {
    const baseTb = makeHeroUnit({
      heroId: 'tidebreaker',
      name: '断潮客',
      silhouette: 'blade',
      level: 6,
      hp: 1000,
      maxHp: 1500,
      attackDamage: 95,
      alive: true,
    });
    const lv6KillOnlyVm = buildSkillBarViewModel(baseTb, {
      tidebreaker: {
        missingHpPercent: 33,
        passiveDamageBonusPercent: 17,
        passiveAttackSpeedBonusPercent: 9.2,
        q2Ready: false,
        q2RemainingSeconds: 0,
        stanceRemainingSeconds: 0,
        stanceStoredDamage: 0,
        lastRKillCount: 2,
        lastRRefundPercent: 0,
        lastRShieldShatterCount: 0,
        rSummaryFlashRemainingSeconds: 0,
      },
    })!;

    const lv6KillWithShatterVm = buildSkillBarViewModel(baseTb, {
      tidebreaker: {
        ...lv6KillOnlyVm.tidebreaker!,
        lastRKillCount: 2,
        lastRRefundPercent: 0,
        lastRShieldShatterCount: 3,
        rSummaryFlashRemainingSeconds: 2.5,
      },
    })!;

    const lv12RefundVm = buildSkillBarViewModel(
      makeHeroUnit({
        ...baseTb,
        level: 12,
      }),
      {
        tidebreaker: {
          ...lv6KillOnlyVm.tidebreaker!,
          lastRKillCount: 2,
          lastRRefundPercent: 40,
          lastRShieldShatterCount: 0,
          rSummaryFlashRemainingSeconds: 0,
        },
      },
    )!;

    const lv12RefundWithShatterVm = buildSkillBarViewModel(
      makeHeroUnit({
        ...baseTb,
        level: 12,
      }),
      {
        tidebreaker: {
          ...lv6KillOnlyVm.tidebreaker!,
          lastRKillCount: 2,
          lastRRefundPercent: 40,
          lastRShieldShatterCount: 1,
          rSummaryFlashRemainingSeconds: 1.8,
        },
      },
    )!;

    const dirtyRefundVm = buildSkillBarViewModel(baseTb, {
      tidebreaker: {
        ...lv6KillOnlyVm.tidebreaker!,
        lastRKillCount: 1,
        lastRRefundPercent: Number.NaN,
      },
    })!;

    const subOneRefundVm = buildSkillBarViewModel(baseTb, {
      tidebreaker: {
        ...lv6KillOnlyVm.tidebreaker!,
        lastRKillCount: 2,
        lastRRefundPercent: 0.4,
      },
    })!;

    const negativeRefundVm = buildSkillBarViewModel(baseTb, {
      tidebreaker: {
        ...lv6KillOnlyVm.tidebreaker!,
        lastRKillCount: 2,
        lastRRefundPercent: -10,
      },
    })!;

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;

      // Lv.6–11: lastRKillCount = 2, lastRRefundPercent = 0 -> shows 斩杀 2 without 返0%CD
      handle.update(lv6KillOnlyVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 2');
      expect(statusTagsEl.innerHTML).not.toContain('返0%CD');
      expect(statusTagsEl.innerHTML).not.toContain('返');

      // Lv.6–11 with shield shatter: preserves 破盾 3 while hiding 返0%CD
      handle.update(lv6KillWithShatterVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 2 · 破盾 3');
      expect(statusTagsEl.innerHTML).not.toContain('返0%CD');

      // Lv.12: lastRKillCount = 2, lastRRefundPercent = 40 -> shows 斩杀 2 · 返40%CD
      handle.update(lv12RefundVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 2 · 返40%CD');

      // Lv.12 with shield shatter: shows both refund and shatter cleanly
      handle.update(lv12RefundWithShatterVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 2 · 返40%CD · 破盾 1');

      // Non-finite, negative, and sub-0.5% rounding-to-0 refund values safely suppressed
      handle.update(dirtyRefundVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 1');
      expect(statusTagsEl.innerHTML).not.toContain('返');
      expect(statusTagsEl.innerHTML).not.toContain('NaN');

      handle.update(subOneRefundVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 2');
      expect(statusTagsEl.innerHTML).not.toContain('返0%CD');
      expect(statusTagsEl.innerHTML).not.toContain('返');

      handle.update(negativeRefundVm);
      expect(statusTagsEl.innerHTML).toContain('斩杀 2');
      expect(statusTagsEl.innerHTML).not.toContain('返');

      handle.destroy();
    });
  });

  it('[P2-4] makes passiveRowEl keyboard focusable (tabindex=0, aria-label, focus-visible ring) and toggles passive tooltip on focus/blur', () => {
    const cssText = readFileSync(new URL('./skillBar.css', import.meta.url), 'utf8');
    const passiveFocusMatch = /\.bl-passive-row:focus-visible\s*\{([^}]*)\}/.exec(cssText);
    expect(passiveFocusMatch).not.toBeNull();
    expect(passiveFocusMatch![1]).toMatch(/\boutline\s*:/);

    const lkVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: HERO_MAP.lanternkeeper.name,
        silhouette: 'lantern',
        level: 9,
        abilityPower: 100,
      }),
    )!;

    const hoveredCalls: Array<SkillSlot | null> = [];
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
        onHoverSkill: (slot) => hoveredCalls.push(slot),
      });
      const root = container.children[0]!;
      const passiveRowEl = root.querySelector('[data-role="passive-row"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;
      const qBtn = root.querySelector('[data-testid="skill-btn-Q"]')!;

      expect(passiveRowEl.attributes.tabindex).toBe('0');
      expect(passiveRowEl.attributes['aria-label']).toBe('查看被动技能详情');

      handle.update(lkVm);
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(false);

      passiveRowEl.dispatchEvent('focus');
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(true);
      expect(tooltipEl.innerHTML).toContain('守望余辉');
      expect(tooltipEl.innerHTML).toContain('data-role="tooltip-formula"');
      expect(hoveredCalls[hoveredCalls.length - 1]).toBeNull();

      passiveRowEl.dispatchEvent('blur');
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(false);

      // 焦点从被动行移到主动技能 Q 时，passiveRowEl blur 不应误关闭 Q 浮卡
      passiveRowEl.dispatchEvent('focus');
      qBtn.dispatchEvent('mouseenter');
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(true);
      expect(tooltipEl.innerHTML).toContain('[Q] 明灯甘露');
      passiveRowEl.dispatchEvent('blur');
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(true);
      expect(tooltipEl.innerHTML).toContain('[Q] 明灯甘露');
      qBtn.dispatchEvent('mouseleave');
      expect(tooltipEl.classList.contains('bl-tooltip--visible')).toBe(false);

      handle.destroy();
    });
  });

  it('[P2-5-1] renders dynamic Lanternkeeper E countdown pill and real activeBuffSeconds with safe fallback for legacy mocks', () => {
    const lkHero = makeHeroUnit({
      heroId: 'lanternkeeper',
      name: HERO_MAP.lanternkeeper.name,
      silhouette: 'lantern',
      level: 9,
      abilityPower: 100,
    });
    const lkLiveVm = buildSkillBarViewModel(lkHero, {
      lanternkeeper: {
        afterglowAttackReady: true,
        afterglowActive: true,
        markedEnemyCount: 0,
        activePathCount: 1,
        activePathRemainingSeconds: 3.4,
        eternalInvulnActiveCount: 0,
        lastWTargetKind: null,
        lastRCleanseCount: 0,
        wShieldRemainingSeconds: 0,
      },
    })!;
    expect(lkLiveVm.slots[2]?.activeBuffSeconds).toBeCloseTo(3.4, 3);

    // 缺省 activePathRemainingSeconds 的旧 mock snapshot 仍安全降级为 1s 且不报错
    const lkLegacyMockVm = buildSkillBarViewModel(lkHero, {
      lanternkeeper: {
        afterglowAttackReady: false,
        afterglowActive: false,
        markedEnemyCount: 0,
        activePathCount: 1,
        eternalInvulnActiveCount: 0,
        lastWTargetKind: null,
        lastRCleanseCount: 0,
      },
    })!;
    expect(lkLegacyMockVm.slots[2]?.activeBuffSeconds).toBe(1);

    // 残帧 0.02s 保持 0.1s 保底高亮，避免槽位与胶囊闪烁 0.0s
    const lkEdgeVm = buildSkillBarViewModel(lkHero, {
      lanternkeeper: {
        afterglowAttackReady: false,
        afterglowActive: true,
        markedEnemyCount: 0,
        activePathCount: 1,
        activePathRemainingSeconds: 0.02,
        eternalInvulnActiveCount: 0,
        lastWTargetKind: null,
        lastRCleanseCount: 0,
        wShieldRemainingSeconds: 0,
      },
    })!;
    expect(lkEdgeVm.slots[2]?.activeBuffSeconds).toBeCloseTo(0.1, 3);

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;

      handle.update(lkLiveVm);
      expect(statusTagsEl.innerHTML).toContain('引路风灯 3.4s');

      handle.update(lkEdgeVm);
      expect(statusTagsEl.innerHTML).toContain('引路风灯 0.1s');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      handle.update(lkLegacyMockVm);
      expect(statusTagsEl.innerHTML).toContain('>引路风灯<');
      expect(statusTagsEl.innerHTML).not.toContain('NaN');
      expect(statusTagsEl.innerHTML).not.toContain('undefined');

      handle.update({
        ...lkLiveVm,
        lanternkeeper: {
          ...lkLiveVm.lanternkeeper!,
          activePathCount: 0,
          activePathRemainingSeconds: 0,
        },
      });
      expect(statusTagsEl.innerHTML).not.toContain('引路风灯');

      handle.destroy();
    });
  });

  it('[P2-5-2] suppresses expired Lanternkeeper W tower shield pill when wShieldRemainingSeconds is 0, undefined, or NaN', () => {
    const lkBaseVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: HERO_MAP.lanternkeeper.name,
        silhouette: 'lantern',
        level: 9,
        abilityPower: 100,
      }),
      {
        lanternkeeper: {
          afterglowAttackReady: false,
          afterglowActive: false,
          markedEnemyCount: 0,
          activePathCount: 0,
          activePathRemainingSeconds: 0,
          eternalInvulnActiveCount: 0,
          lastWTargetKind: 'tower',
          lastRCleanseCount: 0,
          wShieldRemainingSeconds: 2.5,
        },
      },
    )!;

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;

      handle.update(lkBaseVm);
      expect(statusTagsEl.innerHTML).toContain('星盾护塔 2.5s');

      handle.update({
        ...lkBaseVm,
        lanternkeeper: { ...lkBaseVm.lanternkeeper!, wShieldRemainingSeconds: 0.02 },
      });
      expect(statusTagsEl.innerHTML).toContain('星盾护塔 0.1s');
      expect(statusTagsEl.innerHTML).not.toContain('0.0s');

      handle.update({
        ...lkBaseVm,
        lanternkeeper: { ...lkBaseVm.lanternkeeper!, wShieldRemainingSeconds: 0 },
      });
      expect(statusTagsEl.innerHTML).not.toContain('星盾护塔');

      handle.update({
        ...lkBaseVm,
        lanternkeeper: { ...lkBaseVm.lanternkeeper!, wShieldRemainingSeconds: Number.NaN },
      });
      expect(statusTagsEl.innerHTML).not.toContain('星盾护塔');

      handle.update({
        ...lkBaseVm,
        lanternkeeper: { ...lkBaseVm.lanternkeeper!, wShieldRemainingSeconds: undefined },
      });
      expect(statusTagsEl.innerHTML).not.toContain('星盾护塔');

      handle.destroy();
    });
  });

  it('[P2-5-3 & Duskbell Q copy] aligns Duskbell Q tooltip shred formula with beast target and derives Lanternkeeper E duration', () => {
    const dbVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'duskbell',
        name: HERO_MAP.duskbell.name,
        silhouette: 'bell',
        level: 6,
        abilityPower: 80,
      }),
    )!;
    expect(formatSkillFormula(HERO_MAP.duskbell.skills.Q).formulaText).toContain(
      '攻城/精英/首领/巨兽削15%魔抗4s',
    );
    expect(renderSkillBarTooltipHtml(dbVm, 'Q')).toContain('攻城/精英/首领/巨兽削15%魔抗4s');

    const lkVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: HERO_MAP.lanternkeeper.name,
        silhouette: 'lantern',
        level: 9,
        abilityPower: 100,
      }),
    )!;
    const lkEDurSec = LANTERNKEEPER_E_DURATION_TICKS / SIM_TICK_RATE;
    expect(renderSkillBarTooltipHtml(lkVm, 'E')).toContain(
      `${lkEDurSec}秒5跳总伤 · 友军+30%移速/+15%攻速 · 敌30%减速/打断冲锋`,
    );
  });

  it('[Slice D] exports formatPassiveFormula as single source of truth across all 8 heroes and dynamically syncs passiveRowEl aria-label on hero switch', () => {
    expect(HERO_LIST).toHaveLength(8);

    const liveInput = {
      level: 12,
      maxHp: 2000,
      attackDamage: 120,
      abilityPower: 150,
    };

    const expectedByHero: Record<
      (typeof HERO_LIST)[number]['id'],
      { tone: FormattedPassiveFormula['tone']; snippet: string; estimate: string }
    > = {
      windplume: {
        tone: 'physical',
        snippet: '第4箭贯风：60% 攻击穿透物理伤害',
        estimate: '当前贯风约 72（税前） · 满层 +21%攻速/+18%移速',
      },
      ironwall: {
        tone: 'physical',
        snippet: '满10层岩波：32 + 3.5% 最大生命',
        estimate: '当前岩波约 102（税前） · 护盾约 88',
      },
      tidebreaker: {
        tone: 'physical',
        snippet: '每损10%血：+5%全伤 / +2.8%攻速',
        estimate: '当前已损 0% 血 · +0%伤 / +0%攻速',
      },
      nightswallow: {
        tone: 'magic',
        snippet: '魔法伤害：30 + 8×等级 + 24% 攻击 + 35% 法强',
        estimate: '当前 Lv.12 约 207（税前）',
      },
      starspark: {
        tone: 'magic',
        snippet: '3层星灼每秒：11.1 + 9.9% 法强（3s）',
        estimate: '当前 Lv.12 满层约 26/s · 殉爆约 72（税前）',
      },
      lanternkeeper: {
        tone: 'magic',
        snippet: '魔法伤害：28 + 5×等级 + 50% 法强',
        estimate: '当前 Lv.12 约 163（税前）',
      },
      duskbell: {
        tone: 'magic',
        snippet: '每层钟波：10 + 2×等级 + 1.2% 最大生命 + 12% 法强',
        estimate: '当前 Lv.12 满3层约 228（税前） · 护盾约 143',
      },
      wayweaver: {
        tone: 'magic',
        snippet: '织星梭魔伤：22 + 4×等级 + 18% 法强',
        estimate: '当前 Lv.12 织星梭约 97（税前） · 受控目标削10%双抗',
      },
    };

    for (const hero of HERO_LIST) {
      // 1) 静态模式（不传 liveStats）：全 8 名英雄均返回非空准确公式文本且不含 estimateText
      const staticFormula: FormattedPassiveFormula = formatPassiveFormula(hero);
      expect(staticFormula.formulaText.length).toBeGreaterThan(0);
      expect(staticFormula.estimateText).toBeUndefined();
      expect(staticFormula.tone).toBe(expectedByHero[hero.id].tone);
      expect(staticFormula.formulaText).toContain(expectedByHero[hero.id].snippet);
      expect(staticFormula.formulaText).not.toContain('NaN');
      expect(staticFormula.formulaText).not.toContain('undefined');

      // 2) 实时模式（传 4 字段 liveStats）：精确核验全 8 名英雄估值并与 renderSkillBarTooltipHtml(vm, 'P') 1:1 一致
      const liveFormula = formatPassiveFormula(hero, liveInput);
      expect(liveFormula.formulaText).toBe(staticFormula.formulaText);
      expect(liveFormula.tone).toBe(staticFormula.tone);
      expect(liveFormula.estimateText).toBe(expectedByHero[hero.id].estimate);
      expect(liveFormula.estimateText).not.toContain('NaN');

      const vm = buildSkillBarViewModel(
        makeHeroUnit({
          heroId: hero.id,
          name: hero.name,
          silhouette: hero.silhouette,
          level: liveInput.level,
          hp: liveInput.maxHp,
          maxHp: liveInput.maxHp,
          attackDamage: liveInput.attackDamage,
          abilityPower: liveInput.abilityPower,
          alive: true,
        }),
      )!;
      const tooltipHtml = renderSkillBarTooltipHtml(vm, 'P');
      expect(tooltipHtml).toContain(`bl-tooltip-formula--${liveFormula.tone}`);
      expect(tooltipHtml).toContain('data-role="tooltip-formula"');
      expect(tooltipHtml).toContain(liveFormula.formulaText);
      expect(tooltipHtml).toContain(liveFormula.estimateText!);
    }

    // 断潮客残血、阵亡与脏 hp 边界：formatPassiveFormula 与实机浮卡估算 1:1 一致
    const tbDamaged = formatPassiveFormula(HERO_MAP.tidebreaker, {
      level: 12,
      maxHp: 2000,
      hp: 700,
      attackDamage: 120,
      abilityPower: 0,
      alive: true,
    });
    expect(tbDamaged.estimateText).toBe('当前已损 65% 血 · +33%伤 / +18.2%攻速');
    const tbDamagedVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: HERO_MAP.tidebreaker.name,
        silhouette: 'blade',
        level: 12,
        hp: 700,
        maxHp: 2000,
        attackDamage: 120,
        alive: true,
      }),
    )!;
    expect(renderSkillBarTooltipHtml(tbDamagedVm, 'P')).toContain(tbDamaged.estimateText!);

    const tbDead = formatPassiveFormula(HERO_MAP.tidebreaker, {
      level: 12,
      maxHp: 2000,
      hp: 0,
      attackDamage: 120,
      abilityPower: 0,
      alive: false,
    });
    expect(tbDead.estimateText).toBe('当前已损 0% 血 · +0%伤 / +0%攻速');
    const tbDeadVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: HERO_MAP.tidebreaker.name,
        silhouette: 'blade',
        level: 12,
        hp: 0,
        maxHp: 2000,
        attackDamage: 120,
        alive: false,
      }),
    )!;
    expect(renderSkillBarTooltipHtml(tbDeadVm, 'P')).toContain(tbDead.estimateText!);

    expect(
      formatPassiveFormula(HERO_MAP.tidebreaker, {
        level: 12,
        maxHp: 2000,
        hp: -50,
        attackDamage: 120,
        abilityPower: 0,
      }).estimateText,
    ).toBe('当前已损 70% 血 · +35%伤 / +19.6%攻速');
    expect(
      formatPassiveFormula(HERO_MAP.tidebreaker, {
        level: 12,
        maxHp: 2000,
        hp: 5000,
        attackDamage: 120,
        abilityPower: 0,
      }).estimateText,
    ).toBe('当前已损 0% 血 · +0%伤 / +0%攻速');
    expect(
      formatPassiveFormula(HERO_MAP.tidebreaker, {
        level: 12,
        maxHp: 0,
        hp: Number.NaN,
        attackDamage: 120,
        abilityPower: 0,
      }).estimateText,
    ).toBe('当前已损 0% 血 · +0%伤 / +0%攻速');

    // 边界：空 heroDef / 未知英雄返回空公式 + utility，非有限与越界等级/属性安全消毒无 NaN
    expect(formatPassiveFormula(undefined as unknown as (typeof HERO_LIST)[number])).toEqual({
      formulaText: '',
      tone: 'utility',
    });
    const unknownFormula = formatPassiveFormula({
      ...HERO_MAP.ironwall,
      id: 'unknown_hero' as unknown as (typeof HERO_LIST)[number]['id'],
    });
    expect(unknownFormula).toEqual({ formulaText: '', tone: 'utility' });
    const dirtyStatsFormula = formatPassiveFormula(HERO_MAP.duskbell, {
      level: Number.NaN,
      maxHp: -100,
      attackDamage: Number.NaN,
      abilityPower: Number.POSITIVE_INFINITY,
    });
    expect(dirtyStatsFormula.estimateText).toContain('当前 Lv.1');
    expect(dirtyStatsFormula.estimateText).not.toContain('NaN');
    expect(dirtyStatsFormula.estimateText).not.toContain('Infinity');
    expect(
      formatPassiveFormula(HERO_MAP.nightswallow, {
        level: 99,
        maxHp: 1000,
        attackDamage: 0,
        abilityPower: 0,
      }).estimateText,
    ).toBe('当前 Lv.15 约 150（税前）');

    // 3) mountSkillBar.update(vm) 切换全 8 名英雄与同英雄被动名变更时动态更新 passiveRowEl aria-label，且初始挂载保持兼容文案
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const passiveRowEl = root.querySelector('[data-role="passive-row"]')!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;

      // 初态未调用 update 前保持兼容既有单测的默认读屏文案
      expect(passiveRowEl.attributes['aria-label']).toBe('查看被动技能详情');

      for (const hero of HERO_LIST) {
        const vm = buildSkillBarViewModel(
          makeHeroUnit({
            heroId: hero.id,
            name: hero.name,
            silhouette: hero.silhouette,
            level: 6,
          }),
        )!;
        handle.update(vm);
        expect(passiveRowEl.attributes['aria-label']).toBe(
          `查看被动「${hero.passive.name}」详情`,
        );
      }

      // 悬停被动浮卡状态下切换英雄，浮卡公式与 aria-label 同步刷新（循环末位现为第 8 位英雄织路师）
      handle.setTooltipSlot('P');
      expect(tooltipEl.innerHTML).toContain(formatPassiveFormula(HERO_MAP.wayweaver).formulaText);
      const ironwallVm = buildSkillBarViewModel(
        makeHeroUnit({ heroId: 'ironwall', level: 6 }),
      )!;
      handle.update(ironwallVm);
      expect(passiveRowEl.attributes['aria-label']).toBe(
        `查看被动「${HERO_MAP.ironwall.passive.name}」详情`,
      );
      expect(tooltipEl.innerHTML).toContain(formatPassiveFormula(HERO_MAP.ironwall).formulaText);

      // 边界：同英雄 heroDef.id 下原地改为空白被动名亦安全回退默认读屏文案，并可恢复
      handle.update({
        ...ironwallVm,
        heroDef: {
          ...ironwallVm.heroDef,
          passive: { ...ironwallVm.heroDef.passive, name: '   ' },
        },
      });
      expect(passiveRowEl.attributes['aria-label']).toBe('查看被动技能详情');
      handle.update(ironwallVm);
      expect(passiveRowEl.attributes['aria-label']).toBe(
        `查看被动「${HERO_MAP.ironwall.passive.name}」详情`,
      );

      handle.destroy();
    });
  });

  it('[Slice F1] guards Tidebreaker Q2 0-mana and 回潮斩 label with hero.alive parity when dead', () => {
    const deadTb = makeHeroUnit({
      heroId: 'tidebreaker',
      level: 6,
      hp: 0,
      alive: false,
      mana: 100,
      maxMana: 300,
    });
    const staleQ2Snap = {
      tidebreaker: {
        missingHpPercent: 100,
        passiveDamageBonusPercent: 0,
        passiveAttackSpeedBonusPercent: 0,
        q2Ready: true,
        q2RemainingSeconds: 2.5,
        stanceRemainingSeconds: 0,
        stanceStoredDamage: 0,
        lastRKillCount: 0,
        lastRRefundPercent: 0,
      },
    };
    const vm = buildSkillBarViewModel(deadTb, staleQ2Snap)!;
    const qSlot = vm.slots.find((s) => s.slot === 'Q')!;
    expect(qSlot.manaCost).toBeGreaterThan(0);
    expect(qSlot.activeBuffSeconds).toBe(0);
    const qTooltip = renderSkillBarTooltipHtml(vm, 'Q');
    expect(qTooltip).toContain('[Q] 踏浪斩');
    expect(qTooltip).toContain('法力 45');
    expect(qTooltip).not.toContain('[Q] 回潮斩');
    expect(qTooltip).not.toContain('免费二段 · 窗口');

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      handle.update(vm);
      const root = container.children[0]!;
      const qBtn = root.querySelector('[data-testid="skill-btn-Q"]')!;
      const nameEl = qBtn.querySelector('[data-role="name"]')!;
      const manaEl = qBtn.querySelector('[data-role="mana"]')!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      expect(nameEl.textContent).toBe(HERO_MAP.tidebreaker.skills.Q.name);
      expect(manaEl.textContent).toBe('45');
      expect(statusTagsEl.innerHTML).not.toContain('二段回潮');
      handle.destroy();
    });
  });

  it('renders Wayweaver compass silhouette, 5 bespoke skill glyphs, passive/active formulas, and HUD telemetry pills', () => {
    const wwDef = HERO_MAP.wayweaver;
    const silSvg = renderHeroSilhouetteSvg(wwDef.silhouette, wwDef.signatureColor, wwDef.accentColor);
    expect(silSvg).toContain('<svg');
    expect(silSvg).toContain(wwDef.signatureColor);

    const slots: Array<'P' | SkillSlot> = ['P', 'Q', 'W', 'E', 'R'];
    const glyphSet = new Set(
      slots.map((slot) => renderSkillGlyphSvg('wayweaver', slot, wwDef.signatureColor)),
    );
    expect(glyphSet.size).toBe(5);

    const wwHero = makeHeroUnit({
      heroId: 'wayweaver',
      name: wwDef.name,
      silhouette: wwDef.silhouette,
      level: 12,
      hp: 1600,
      maxHp: 1600,
      mana: 650,
      maxMana: 650,
      abilityPower: 180,
    });
    const wwVm = buildSkillBarViewModel(wwHero, {
      wayweaver: {
        attacksTowardShuttle: 0,
        attacksPerShuttle: 4,
        shuttleReady: true,
        shuttleDecayRemainingSeconds: 5.2,
        passiveFlashRemainingSeconds: 1.1,
        lastPassiveShredApplied: true,
        pendingQCount: 1,
        lastQRootedCount: 2,
        lastQRallyTriggered: true,
        bannerActive: true,
        bannerRemainingSeconds: 3.4,
        bannerTotalDurationSeconds: 5.0,
        bannerPos: { x: 600, y: 800 },
        lastEPulledCount: 3,
        activeArrays: 1,
        arrayRemainingSeconds: 2.9,
        arrayTotalDurationSeconds: 4.5,
        arrayBurstsOnExpire: true,
        lastRRootedCount: 4,
        rExpiryFlashRemainingSeconds: 0,
        lastRExpiryHitCount: 0,
      },
    })!;

    expect(wwVm.slots.find((s) => s.slot === 'W')!.activeBuffSeconds).toBeCloseTo(3.4, 2);
    expect(wwVm.slots.find((s) => s.slot === 'R')!.activeBuffSeconds).toBeCloseTo(2.9, 2);
    expect(renderSkillBarTooltipHtml(wwVm, 'P')).toContain('织星梭约 102');
    expect(renderSkillBarTooltipHtml(wwVm, 'Q')).toContain('135码禁锢1.1/1.35/1.6s');
    expect(renderSkillBarTooltipHtml(wwVm, 'W')).toContain('每跳约');
    expect(renderSkillBarTooltipHtml(wwVm, 'E')).toContain('聚束牵引65码');
    expect(renderSkillBarTooltipHtml(wwVm, 'R')).toContain('920码跨路投阵');

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      handle.update(wwVm);
      const root = container.children[0]!;
      const statusTagsEl = root.querySelector('[data-role="status-tags"]')!;
      expect(statusTagsEl.innerHTML).toContain('织星梭 +35码 5.2s');
      expect(statusTagsEl.innerHTML).toContain('破防 -10%双抗');
      expect(statusTagsEl.innerHTML).toContain('策旗 3.4s');
      expect(statusTagsEl.innerHTML).toContain('天枢 2.9s·再震');
      handle.destroy();
    });
  });

  it('reflects combat-truth beacon_censer (+22% hero heal/shield, +11% tower shield) in live skill & passive tooltips without amplifying damage', () => {
    // 1. Ironwall Path B (传令祝祷) with beacon_censer vs without (same maxHp = 2000)
    const iwBase = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 12,
        hp: 2000,
        maxHp: 2000,
        items: ['beacon_horn'],
      }),
    )!;
    const iwCenser = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 12,
        hp: 2000,
        maxHp: 2000,
        items: ['beacon_horn', 'beacon_censer'],
      }),
    )!;
    const iwDupCenser = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 12,
        hp: 2000,
        maxHp: 2000,
        items: ['beacon_censer', 'beacon_censer'],
      }),
    )!;

    expect(iwBase.hasEmberBlessing).toBe(false);
    expect(iwCenser.hasEmberBlessing).toBe(true);
    expect(iwDupCenser.hasEmberBlessing).toBe(true);

    // W shield: exact combat-truth +22% self shield & +11% shared tower shield (derived from HERO_MAP)
    const iwWRaw =
      HERO_MAP.ironwall.skills.W.baseValues[2]! +
      (HERO_MAP.ironwall.skills.W.hpRatio ?? 0) * 2000;
    const iwWSelfBase = Math.round(iwWRaw);
    const iwWSelfCenser = Math.round(iwWRaw * 1.22);
    const iwWTowerBase = Math.round(iwWRaw * 0.4);
    const iwWTowerCenser = Math.round(iwWRaw * 0.4 * 1.11);
    const iwWBase = renderSkillBarTooltipHtml(iwBase, 'W');
    const iwWCenser = renderSkillBarTooltipHtml(iwCenser, 'W');
    expect(iwWBase).toContain(`约 ${iwWSelfBase}`);
    expect(iwWBase).toContain(`护塔分盾约 ${iwWTowerBase}`);
    expect(iwWBase).not.toContain('祝祷');
    expect(iwWCenser).toContain(`约 ${iwWSelfCenser}`);
    expect(iwWCenser).toContain(`护塔分盾约 ${iwWTowerCenser}`);
    expect(iwWCenser).toContain('含祝祷 +22%/护塔+11%');
    // Unique passive does not double-stack with 2x beacon_censer
    expect(renderSkillBarTooltipHtml(iwDupCenser, 'W')).toBe(iwWCenser);

    // Passive: shockwave damage untouched, passive shield boosted +22%
    const iwPBase = renderSkillBarTooltipHtml(iwBase, 'P');
    const iwPCenser = renderSkillBarTooltipHtml(iwCenser, 'P');
    const iwPBaseMatch = /当前岩波约 (\d+)（税前） · 护盾约 (\d+)/.exec(iwPBase);
    const iwPCenserMatch = /当前岩波约 (\d+)（税前） · 护盾约 (\d+)（含祝祷\+22%）/.exec(
      iwPCenser,
    );
    expect(iwPBaseMatch).not.toBeNull();
    expect(iwPCenserMatch).not.toBeNull();
    expect(iwPCenserMatch![1]).toBe(iwPBaseMatch![1]);
    expect(Number(iwPCenserMatch![2])).toBeGreaterThan(Number(iwPBaseMatch![2]));

    // Damage skill Q untouched by beacon_censer
    expect(renderSkillBarTooltipHtml(iwCenser, 'Q')).toBe(
      renderSkillBarTooltipHtml(iwBase, 'Q'),
    );

    // 2. Lanternkeeper Path A (明灯护垣) with beacon_censer (AP = 150, Lv12)
    const lkBase = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: '灯语者',
        silhouette: 'lantern',
        level: 12,
        hp: 1600,
        maxHp: 1600,
        abilityPower: 150,
        items: ['beacon_horn'],
      }),
    )!;
    const lkCenser = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: '灯语者',
        silhouette: 'lantern',
        level: 12,
        hp: 1600,
        maxHp: 1600,
        abilityPower: 150,
        items: ['beacon_horn', 'beacon_censer'],
      }),
    )!;

    // Q: heal & low-HP heal +22%, enemy magic damage untouched
    const lkQRaw =
      HERO_MAP.lanternkeeper.skills.Q.baseValues[2]! +
      (HERO_MAP.lanternkeeper.skills.Q.apRatio ?? 0) * 150;
    const lkQBase = renderSkillBarTooltipHtml(lkBase, 'Q');
    const lkQCenser = renderSkillBarTooltipHtml(lkCenser, 'Q');
    const lkQBaseDmg = /对敌 (\d+) 税前魔伤/.exec(lkQBase);
    expect(lkQBaseDmg).not.toBeNull();
    expect(lkQCenser).toContain(
      `约 ${Math.round(lkQRaw * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS))}`,
    );
    expect(lkQCenser).toContain(
      `低血约 ${Math.round(lkQRaw * LANTERNKEEPER_Q_LOW_HP_HEAL_MULT * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS))}`,
    );
    expect(lkQCenser).toContain(`对敌 ${lkQBaseDmg![1]} 税前魔伤`);
    expect(lkQCenser).toContain('含祝祷 +22%');

    // W: hero shield +22%, tower shield +11%
    const lkWRaw =
      HERO_MAP.lanternkeeper.skills.W.baseValues[2]! +
      (HERO_MAP.lanternkeeper.skills.W.apRatio ?? 0) * 150;
    const lkWCenser = renderSkillBarTooltipHtml(lkCenser, 'W');
    expect(lkWCenser).toContain(
      `约 ${Math.round(lkWRaw * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS))}`,
    );
    expect(lkWCenser).toContain(
      `护塔约 ${Math.round(lkWRaw * LANTERNKEEPER_W_TOWER_SHIELD_MULT * (1 + EMBER_BLESSING_TOWER_SHIELD_BONUS))}`,
    );
    expect(lkWCenser).toContain('含祝祷 +22%/护塔+11%');

    // R: base heal +22%
    const lkRRaw =
      HERO_MAP.lanternkeeper.skills.R.baseValues[1]! +
      (HERO_MAP.lanternkeeper.skills.R.apRatio ?? 0) * 150;
    const lkRCenser = renderSkillBarTooltipHtml(lkCenser, 'R');
    expect(lkRCenser).toContain(`约 ${Math.round(lkRRaw * 1.22)}`);
    expect(lkRCenser).toContain('含祝祷 +22%');

    // 3. Duskbell W + passive and Tidebreaker E mark heal with beacon_censer
    const dbCenser = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'duskbell',
        name: '暮钟',
        silhouette: 'bell',
        level: 12,
        hp: 2000,
        maxHp: 2000,
        abilityPower: 100,
        items: ['beacon_censer'],
      }),
    )!;
    const dbWRaw =
      HERO_MAP.duskbell.skills.W.baseValues[2]! +
      (HERO_MAP.duskbell.skills.W.hpRatio ?? 0) * 2000 +
      (HERO_MAP.duskbell.skills.W.apRatio ?? 0) * 100;
    const dbWCenser = renderSkillBarTooltipHtml(dbCenser, 'W');
    expect(dbWCenser).toContain(`约 ${Math.round(dbWRaw * 1.22)}`);
    expect(dbWCenser).toContain(
      `友军约 ${Math.round(dbWRaw * 0.5 * 1.22)} · 护塔约 ${Math.round(dbWRaw * 0.25 * 1.11)}`,
    );
    expect(dbWCenser).toContain('含祝祷 +22%/护塔+11%');
    expect(renderSkillBarTooltipHtml(dbCenser, 'P')).toContain('含祝祷+22%');

    const tbBase = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: '断潮客',
        silhouette: 'blade',
        level: 12,
        hp: 2000,
        maxHp: 2000,
        items: [],
      }),
    )!;
    const tbCenser = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: '断潮客',
        silhouette: 'blade',
        level: 12,
        hp: 2000,
        maxHp: 2000,
        items: ['beacon_censer'],
      }),
    )!;
    const tbEBaseHeal = /裂浪回血约 \+(\d+)\/击/.exec(renderSkillBarTooltipHtml(tbBase, 'E'));
    const tbECenserHeal = /裂浪回血约 \+(\d+)\/击/.exec(
      renderSkillBarTooltipHtml(tbCenser, 'E'),
    );
    expect(tbEBaseHeal).not.toBeNull();
    expect(tbECenserHeal).not.toBeNull();
    expect(Number(tbECenserHeal![1])).toBeGreaterThan(Number(tbEBaseHeal![1]));

    // 4. Live mountSkillBar tooltip invalidates immediately upon buying beacon_censer
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const tooltipEl = root.querySelector('[data-role="tooltip"]')!;
      handle.update(iwBase);
      handle.setTooltipSlot('W');
      expect(tooltipEl.innerHTML).toContain(`约 ${iwWSelfBase}`);
      handle.update(iwCenser);
      expect(tooltipEl.innerHTML).toContain(`约 ${iwWSelfCenser}`);
      expect(tooltipEl.innerHTML).toContain('含祝祷 +22%/护塔+11%');
      handle.destroy();
    });
  });

  it('renders restrained live item-passive cooldown and ready pills beside hero telemetry without cluttering idle states', () => {
    expect(renderItemPassivePillsHtml(undefined)).toBe('');

    // Idle armed-on-trigger passives (spellblade idle, triple_volley 0/3) stay silent; defensive/opener CDs show ready
    const readyHtml = renderItemPassivePillsHtml({
      hasLifelineBastion: true,
      lifelineReady: true,
      lifelineCooldownRemainingSeconds: 0,
      hasUnyieldingMend: true,
      unyieldingReady: true,
      unyieldingCooldownRemainingSeconds: 0,
      hasSpellbladeVerse: true,
      spellbladeReady: false,
      spellbladeCooldownRemainingSeconds: 0,
      hasTripleVolley: true,
      tripleVolleyHits: 0,
      tripleVolleyInterval: 3,
      hasAmbushEdge: true,
      ambushReady: true,
      ambushCooldownRemainingSeconds: 0,
    });
    expect(readyHtml).toContain('镇岳就绪');
    expect(readyHtml).toContain('不屈就绪');
    expect(readyHtml).toContain('绝影就绪');
    expect(readyHtml).not.toContain('连章');
    expect(readyHtml).not.toContain('连矢');

    // Armed spellblade + 2/3 triple_volley glow gold; >=10s CD rounds up to integer, <10s shows 1 decimal with 0.1s floor
    const activeHtml = renderItemPassivePillsHtml({
      hasLifelineBastion: true,
      lifelineReady: false,
      lifelineCooldownRemainingSeconds: 17.2,
      hasUnyieldingMend: true,
      unyieldingReady: false,
      unyieldingCooldownRemainingSeconds: 4.2,
      hasSpellbladeVerse: true,
      spellbladeReady: true,
      spellbladeCooldownRemainingSeconds: 0,
      hasTripleVolley: true,
      tripleVolleyHits: 2,
      tripleVolleyInterval: 3,
      hasAmbushEdge: true,
      ambushReady: false,
      ambushCooldownRemainingSeconds: 0.02,
    });
    expect(activeHtml).toContain('镇岳 18s');
    expect(activeHtml).toContain('不屈 4.2s');
    expect(activeHtml).toContain('连章就绪!');
    expect(activeHtml).toContain('连矢就绪!');
    expect(activeHtml).toContain('绝影 0.1s');
    expect(activeHtml).not.toContain('0.0s');

    // Mid-counter triple_volley (1/3) and cooling spellblade (1.4s)
    const midHtml = renderItemPassivePillsHtml({
      hasLifelineBastion: false,
      lifelineReady: false,
      lifelineCooldownRemainingSeconds: 0,
      hasUnyieldingMend: false,
      unyieldingReady: false,
      unyieldingCooldownRemainingSeconds: 0,
      hasSpellbladeVerse: true,
      spellbladeReady: false,
      spellbladeCooldownRemainingSeconds: 1.4,
      hasTripleVolley: true,
      tripleVolleyHits: 1,
      tripleVolleyInterval: 3,
      hasAmbushEdge: false,
      ambushReady: false,
      ambushCooldownRemainingSeconds: 0,
    });
    expect(midHtml).toContain('连章 1.4s');
    expect(midHtml).toContain('连矢 1/3');

    // Mounted SkillBar appends item pills beside Ironwall hero pills and refreshes live
    const iwHero = makeHeroUnit({
      heroId: 'ironwall',
      name: '铁壁',
      silhouette: 'shield',
      level: 12,
      items: ['beacon_horn', 'beacon_censer', 'warden_mantle', 'bastion_aegis'],
    });
    const iwBaseSnap: IronwallHudSnapshot = {
      rockStacks: 3,
      maxRockStacks: 10,
      rockDecayRemainingSeconds: 3.5,
      passiveDrPercent: 3,
      shockwaveFlashRemainingSeconds: 0,
      wFortifyRemainingSeconds: 0,
      towerShieldShareActive: false,
      lastSharedTowerId: null,
      lastQHitCount: 0,
      lastQRefunded: false,
      lastTauntCount: 0,
      activeSealRings: 0,
    };
    const vmReady = buildSkillBarViewModel(iwHero, {
      ironwall: iwBaseSnap,
      itemPassives: {
        hasLifelineBastion: true,
        lifelineReady: true,
        lifelineCooldownRemainingSeconds: 0,
        hasUnyieldingMend: true,
        unyieldingReady: true,
        unyieldingCooldownRemainingSeconds: 0,
        hasSpellbladeVerse: false,
        spellbladeReady: false,
        spellbladeCooldownRemainingSeconds: 0,
        hasTripleVolley: false,
        tripleVolleyHits: 0,
        tripleVolleyInterval: 3,
        hasAmbushEdge: false,
        ambushReady: false,
        ambushCooldownRemainingSeconds: 0,
      },
    })!;
    const vmCooling = buildSkillBarViewModel(iwHero, {
      ironwall: iwBaseSnap,
      itemPassives: {
        ...vmReady.itemPassives!,
        lifelineReady: false,
        lifelineCooldownRemainingSeconds: 34.4,
      },
    })!;

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const statusTagsEl = container.children[0]!.querySelector('[data-role="status-tags"]')!;
      handle.update(vmReady);
      expect(statusTagsEl.innerHTML).toContain('岩契 3/10');
      expect(statusTagsEl.innerHTML).toContain('镇岳就绪');
      expect(statusTagsEl.innerHTML).toContain('不屈就绪');
      handle.update(vmCooling);
      expect(statusTagsEl.innerHTML).toContain('镇岳 35s');
      expect(statusTagsEl.innerHTML).not.toContain('镇岳就绪');

      // Slice G3: switching to another hero without snapshots/item passives must synchronously clear stale pips & status tags
      const bareStarsparkVm = buildSkillBarViewModel(
        makeHeroUnit({ heroId: 'starspark', level: 6 }),
      )!;
      const stackPipsEl = container.children[0]!.querySelector('[data-role="stack-pips"]')!;
      handle.update(bareStarsparkVm);
      expect(stackPipsEl.innerHTML).toBe('');
      expect(statusTagsEl.innerHTML).toBe('');
      handle.destroy();
    });

    // Slice G3: Ambush Edge hover tooltip literally matches >70% HP elite/boss/beast combat truth
    const ambushReadyHtml = renderItemPassivePillsHtml({
      hasLifelineBastion: false,
      lifelineReady: false,
      lifelineCooldownRemainingSeconds: 0,
      hasUnyieldingMend: false,
      unyieldingReady: false,
      unyieldingCooldownRemainingSeconds: 0,
      hasSpellbladeVerse: false,
      spellbladeReady: false,
      spellbladeCooldownRemainingSeconds: 0,
      hasTripleVolley: false,
      tripleVolleyHits: 0,
      tripleVolleyInterval: 3,
      hasAmbushEdge: true,
      ambushReady: true,
      ambushCooldownRemainingSeconds: 0,
    });
    expect(ambushReadyHtml).toContain('&gt;70% 血精英/首领/巨兽首击 +15% 爆发');
  });

  it('Slice I4: surfaces 4-ultimate combat-truth DoT/shield/opener estimates and Duskbell passive shield formula', () => {
    // 1. Lanternkeeper R: Lv6 omits Lv12 tower shield & shows +22% only; Lv12 adds tower shield + 11% censer parity
    const lkLv6Censer = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: '灯语',
        silhouette: 'lantern',
        level: 6,
        abilityPower: 150,
        items: ['beacon_censer'],
      }),
    )!;
    const lkLv6RHtml = renderSkillBarTooltipHtml(lkLv6Censer, 'R');
    expect(lkLv6RHtml).toContain('2s全队无敌');
    expect(lkLv6RHtml).not.toContain('12级护塔约');
    expect(lkLv6RHtml).toContain('含祝祷 +22%');
    expect(lkLv6RHtml).not.toContain('护塔+11%');

    const lkLv12Censer = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'lanternkeeper',
        name: '灯语',
        silhouette: 'lantern',
        level: 12,
        abilityPower: 150,
        items: ['beacon_censer'],
      }),
    )!;
    const lkLv12RHtml = renderSkillBarTooltipHtml(lkLv12Censer, 'R');
    // (210 + 0.52 * 150) * 1.11 = 288 * 1.11 = 319.68 -> 320
    expect(lkLv12RHtml).toContain('12级 420码护塔210+52%法强盾/+25%减伤');
    expect(lkLv12RHtml).toContain('12级护塔约 320');
    expect(lkLv12RHtml).toContain('含祝祷 +22%/护塔+11%');

    // 2. Duskbell R (8-pulse sanctuary total + Lv12 expiry ally shield w/ and w/o beacon_censer) & passive shield formula
    const dbLv6 = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'duskbell',
        name: '暮钟',
        silhouette: 'bell',
        level: 6,
        maxHp: 1500,
        hp: 1500,
        abilityPower: 100,
      }),
    )!;
    const dbLv6RHtml = renderSkillBarTooltipHtml(dbLv6, 'R');
    // Lv6 8 pulses: (8 + 0.04*100 + 0.004*1500) * 8 = (8 + 4 + 6) * 8 = 144
    expect(dbLv6RHtml).toContain('4s结界8跳敌25%减速/友18%减伤');
    expect(dbLv6RHtml).toContain('12级结束+35%二震及50+3%最大生命护友盾');
    expect(dbLv6RHtml).toContain('8跳结界总伤约 144');
    expect(dbLv6RHtml).not.toContain('12级二震约');
    expect(renderSkillBarTooltipHtml(dbLv6, 'P')).toContain('护盾 28+2.8%最大生命×1/1.35/1.7');

    const dbLv12NoCenser = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'duskbell',
        name: '暮钟',
        silhouette: 'bell',
        level: 12,
        maxHp: 2000,
        hp: 2000,
        abilityPower: 100,
      }),
    )!;
    const dbLv12NoCenserR = renderSkillBarTooltipHtml(dbLv12NoCenser, 'R');
    // Lv12 8 pulses: (12 + 4 + 8) * 8 = 192; expiry shield = 50 + 60 = 110
    expect(dbLv12NoCenserR).toContain('8跳结界总伤约 192');
    expect(dbLv12NoCenserR).toContain('护友盾约 110');
    expect(dbLv12NoCenserR).not.toContain('含祝祷');

    const dbLv12Censer = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'duskbell',
        name: '暮钟',
        silhouette: 'bell',
        level: 12,
        maxHp: 2000,
        hp: 2000,
        abilityPower: 100,
        items: ['beacon_censer'],
      }),
    )!;
    const dbLv12CenserR = renderSkillBarTooltipHtml(dbLv12Censer, 'R');
    // 110 * 1.22 = 134.2 -> 134
    expect(dbLv12CenserR).toContain('护友盾约 134(含祝祷+22%)');

    // 3. Wayweaver R: 4-pulse domain damage at Lv6 & Lv12
    const wwLv6 = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'wayweaver',
        name: '织路师',
        silhouette: 'compass',
        level: 6,
        abilityPower: 100,
      }),
    )!;
    // Lv6 4 pulses: (28 + 11) * 4 = 156
    expect(renderSkillBarTooltipHtml(wwLv6, 'R')).toContain('4.5s4跳阵压');
    expect(renderSkillBarTooltipHtml(wwLv6, 'R')).toContain('4跳阵压总伤约 156');

    const wwLv12 = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'wayweaver',
        name: '织路师',
        silhouette: 'compass',
        level: 12,
        abilityPower: 200,
      }),
    )!;
    // Lv12 4 pulses: (36 + 22) * 4 = 232
    const wwLv12R = renderSkillBarTooltipHtml(wwLv12, 'R');
    expect(wwLv12R).toContain('4跳阵压总伤约 232');
    expect(wwLv12R).toContain('12级收束再震约');

    // 4. Nightswallow R: Lv6 shows Feather opener total without Lv12 stun; Lv12 adds 0.8s stun
    const nsLv6 = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'nightswallow',
        name: '夜燕',
        silhouette: HERO_MAP.nightswallow.silhouette,
        level: 6,
        attackDamage: 100,
        abilityPower: 50,
      }),
    )!;
    const nsLv6R = renderSkillBarTooltipHtml(nsLv6, 'R');
    // raw = 215 + 100 = 315; passive = 30 + 48 + 24 + 17.5 = 119.5 -> sum = 434.5 -> 435
    expect(nsLv6R).toContain('含衔羽起手约 435');
    expect(nsLv6R).not.toContain('12级眩晕');
  });

  it('Slice I6: enriches item passive pill tooltips with live AP/HP and Ember Blessing (+22%) estimates while preserving short labels', () => {
    const snapReady = {
      hasLifelineBastion: true,
      lifelineReady: true,
      lifelineCooldownRemainingSeconds: 0,
      hasUnyieldingMend: true,
      unyieldingReady: true,
      unyieldingCooldownRemainingSeconds: 0,
      hasSpellbladeVerse: true,
      spellbladeReady: true,
      spellbladeCooldownRemainingSeconds: 0,
      hasTripleVolley: true,
      tripleVolleyHits: 2,
      tripleVolleyInterval: 3,
      hasAmbushEdge: true,
      ambushReady: true,
      ambushCooldownRemainingSeconds: 0,
    };

    // 1. Without liveStats -> clean static fallback (no NaN / undefined)
    const staticHtml = renderItemPassivePillsHtml(snapReady);
    expect(staticHtml).toContain('title="编年星典「连章」：下次普攻附带额外魔法爆发"');
    expect(staticHtml).toContain('单次上限 85');
    expect(staticHtml).toContain('title="星磐卫盾「镇岳」：血量跌破 35% 自动触发护盾"');
    expect(staticHtml).toContain('title="坚韧战袍「不屈」：受控或吃重击自动回复 6% 最大生命"');
    expect(staticHtml).not.toContain('当前约');

    // 2. With liveStats (no beacon_censer): AP=200 -> 25+50=75; maxHp=2000 -> lifeline 220+360=580, mend 120
    const liveBaseHtml = renderItemPassivePillsHtml(snapReady, {
      abilityPower: 200,
      maxHp: 2000,
      hasEmberBlessing: false,
    });
    expect(liveBaseHtml).toContain('当前约 75 税前魔伤');
    expect(liveBaseHtml).toContain('当前约 580');
    expect(liveBaseHtml).toContain('当前约 120');
    expect(liveBaseHtml).not.toContain('含祝祷');

    // 3. With beacon_censer (+22%): lifeline 580*1.22=707.6->708; mend 120*1.22=146.4->146; spellblade unaffected (75)
    const liveCenserHtml = renderItemPassivePillsHtml(snapReady, {
      abilityPower: 200,
      maxHp: 2000,
      hasEmberBlessing: true,
    });
    expect(liveCenserHtml).toContain('当前约 75 税前魔伤');
    expect(liveCenserHtml).toContain('当前约 708，含祝祷+22%');
    expect(liveCenserHtml).toContain('当前约 146，含祝祷+22%');

    // 4. Cooldown state & non-finite guard
    const coolingHtml = renderItemPassivePillsHtml(
      {
        ...snapReady,
        spellbladeReady: false,
        spellbladeCooldownRemainingSeconds: 1.5,
        lifelineReady: false,
        lifelineCooldownRemainingSeconds: 22,
        unyieldingReady: false,
        unyieldingCooldownRemainingSeconds: 5.2,
      },
      { abilityPower: 160, maxHp: 1500, hasEmberBlessing: false },
    );
    // 25 + 40 = 65; 220 + 270 = 490; 1500 * 0.06 = 90
    expect(coolingHtml).toContain('下次触发约 65 税前魔伤');
    expect(coolingHtml).toContain('就绪护盾约 490');
    expect(coolingHtml).toContain('就绪回血约 90');

    const nanHtml = renderItemPassivePillsHtml(snapReady, {
      abilityPower: Number.NaN,
      maxHp: 0,
      hasEmberBlessing: true,
    });
    expect(nanHtml).not.toContain('NaN');
    expect(nanHtml).not.toContain('当前约');

    // 5. Mounted SkillBar refreshes status-tag title immediately when hero equips beacon_censer
    const baseVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 12,
        maxHp: 2000,
        hp: 2000,
        items: ['bastion_aegis', 'warden_mantle'],
      }),
      {
        itemPassives: {
          ...snapReady,
          hasSpellbladeVerse: false,
          hasTripleVolley: false,
          hasAmbushEdge: false,
        },
      },
    )!;
    const censerVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 12,
        maxHp: 2000,
        hp: 2000,
        items: ['bastion_aegis', 'warden_mantle', 'beacon_censer'],
      }),
      {
        itemPassives: {
          ...snapReady,
          hasSpellbladeVerse: false,
          hasTripleVolley: false,
          hasAmbushEdge: false,
        },
      },
    )!;

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const statusTagsEl = container.children[0]!.querySelector('[data-role="status-tags"]')!;
      handle.update(baseVm);
      expect(statusTagsEl.innerHTML).toContain('当前约 580');
      expect(statusTagsEl.innerHTML).toContain('当前约 120');
      handle.update(censerVm);
      expect(statusTagsEl.innerHTML).toContain('当前约 708，含祝祷+22%');
      expect(statusTagsEl.innerHTML).toContain('当前约 146，含祝祷+22%');
      handle.destroy();
    });
  });

  it('Slice P2: detects stun/silence/root/dead/oom cast-block states accurately and renders unmistakable overlays & click guards', () => {
    const stunnedHero = makeHeroUnit({
      heroId: 'ironwall',
      name: '铁壁',
      silhouette: 'shield',
      level: 6,
      mana: 300,
      maxMana: 300,
      statuses: [
        { id: 'st-stun', kind: 'stun', sourceId: 99, remainingTicks: 30, magnitude: 1 },
      ],
    });
    const stunnedVm = buildSkillBarViewModel(stunnedHero)!;
    for (const s of stunnedVm.slots) {
      expect(s.blockedReason).toBe('control');
      expect(s.ready).toBe(false);
    }

    const silencedVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'starspark',
        name: '星火术士',
        silhouette: 'star',
        level: 6,
        mana: 400,
        maxMana: 400,
        statuses: [
          { id: 'st-sil', kind: 'silence', sourceId: 99, remainingTicks: 45, magnitude: 1 },
        ],
      }),
    )!;
    for (const s of silencedVm.slots) {
      expect(s.blockedReason).toBe('control');
      expect(s.ready).toBe(false);
    }

    // Expired statuses (remainingTicks <= 0) do not block casting
    const expiredControlVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 6,
        mana: 300,
        maxMana: 300,
        statuses: [
          { id: 'st-exp', kind: 'stun', sourceId: 99, remainingTicks: 0, magnitude: 1 },
        ],
      }),
    )!;
    for (const s of expiredControlVm.slots) {
      expect(s.blockedReason).toBeNull();
      expect(s.ready).toBe(true);
    }

    // Lv.1 hero under stun: unlocked Q/W are control-blocked, locked E/R retain locked state
    const lv1StunnedVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 1,
        mana: 300,
        maxMana: 300,
        statuses: [
          { id: 'st-lv1', kind: 'stun', sourceId: 99, remainingTicks: 20, magnitude: 1 },
        ],
      }),
    )!;
    expect(lv1StunnedVm.slots.map((s) => s.blockedReason)).toEqual([
      'control',
      'control',
      'locked',
      'locked',
    ]);

    // Root blocks ONLY mobility cast skills (ironwall_q, tidebreaker_q Q1, windplume_w, nightswallow_w)
    const rootStatus = [
      { id: 'st-root', kind: 'root' as const, sourceId: 99, remainingTicks: 60, magnitude: 1 },
    ];
    const iwRootVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'ironwall', level: 6, mana: 300, maxMana: 300, statuses: rootStatus }),
    )!;
    expect(iwRootVm.slots.map((s) => s.blockedReason)).toEqual(['root', null, null, null]);
    expect(iwRootVm.slots.map((s) => s.ready)).toEqual([false, true, true, true]);

    const wpRootVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'windplume', level: 6, mana: 300, maxMana: 300, statuses: rootStatus }),
    )!;
    expect(wpRootVm.slots.map((s) => s.blockedReason)).toEqual([null, 'root', null, null]);
    expect(wpRootVm.slots.map((s) => s.ready)).toEqual([true, false, true, true]);

    const nsRootVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'nightswallow', level: 6, mana: 300, maxMana: 300, statuses: rootStatus }),
    )!;
    expect(nsRootVm.slots.map((s) => s.blockedReason)).toEqual([null, 'root', null, null]);
    expect(nsRootVm.slots.map((s) => s.ready)).toEqual([true, false, true, true]);

    // Tidebreaker Q1 is root-blocked, whereas Q2 free recast window is NOT root-blocked (1:1 sim parity)
    const tbRootQ1Vm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'tidebreaker', level: 6, mana: 300, maxMana: 300, statuses: rootStatus }),
      {
        tidebreaker: {
          missingHpPercent: 0,
          passiveDamageBonusPercent: 0,
          passiveAttackSpeedBonusPercent: 0,
          q2Ready: false,
          q2RemainingSeconds: 0,
          stanceRemainingSeconds: 0,
          stanceStoredDamage: 0,
          lastRKillCount: 0,
          lastRRefundPercent: 0,
        },
      },
    )!;
    expect(tbRootQ1Vm.slots.map((s) => s.blockedReason)).toEqual(['root', null, null, null]);

    const tbRootQ2Vm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'tidebreaker', level: 6, mana: 0, maxMana: 300, statuses: rootStatus }),
      {
        tidebreaker: {
          missingHpPercent: 0,
          passiveDamageBonusPercent: 0,
          passiveAttackSpeedBonusPercent: 0,
          q2Ready: true,
          q2RemainingSeconds: 2.4,
          stanceRemainingSeconds: 0,
          stanceStoredDamage: 0,
          lastRKillCount: 0,
          lastRRefundPercent: 0,
        },
      },
    )!;
    expect(tbRootQ2Vm.slots[0]?.blockedReason).toBeNull();
    expect(tbRootQ2Vm.slots[0]?.ready).toBe(true);
    expect(tbRootQ2Vm.slots[0]?.freeRecast).toBe(true);

    // Non-mobility hero under root keeps all 4 skills ready
    const wwRootVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'wayweaver', level: 6, mana: 400, maxMana: 400, statuses: rootStatus }),
    )!;
    expect(wwRootVm.slots.every((s) => s.blockedReason === null && s.ready)).toBe(true);

    // Dead hero overrides all slots to blockedReason: 'dead' even with stale stun status
    const deadVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 6,
        hp: 0,
        alive: false,
        statuses: [
          { id: 'st-dead-stun', kind: 'stun', sourceId: 99, remainingTicks: 30, magnitude: 1 },
        ],
      }),
    )!;
    expect(deadVm.slots.every((s) => s.blockedReason === 'dead' && !s.ready)).toBe(true);

    // OOM state sets blockedReason: 'oom' and ready: false
    const oomVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'ironwall', level: 6, mana: 10, maxMana: 300 }),
    )!;
    expect(oomVm.slots.every((s) => s.blockedReason === 'oom' && !s.ready)).toBe(true);

    // DOM overlay, aria-disabled, click-guard, and hero header dead pill assertions
    const castCalls: SkillSlot[] = [];
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: (slot) => castCalls.push(slot),
      });
      const root = container.children[0]!;
      const heroDeadEl = root.querySelector('[data-testid="skillbar-hero-dead"]')!;
      const qBtn = root.querySelector('[data-testid="skill-btn-Q"]')!;
      const wBtn = root.querySelector('[data-testid="skill-btn-W"]')!;
      const qBadge = root.querySelector('[data-testid="skill-block-badge-Q"]')!;
      const wBadge = root.querySelector('[data-testid="skill-block-badge-W"]')!;

      // 1) Stunned: all 4 slots aria-disabled, 受控 badge shown, click blocked
      handle.update(stunnedVm);
      expect(heroDeadEl.style.display).toBe('none');
      expect(qBtn.attributes['aria-disabled']).toBe('true');
      expect(qBtn.classList.contains('bl-skill-btn--control')).toBe(true);
      expect(qBadge.style.display).toBe('inline-flex');
      expect(qBadge.textContent).toBe('受控');
      expect(wBadge.textContent).toBe('受控');
      qBtn.dispatchEvent('click');
      expect(castCalls).toHaveLength(0);

      // 2) Rooted on Ironwall: Q shows 定身 & blocks click, W stays ready & fires onCastSkill
      handle.update(iwRootVm);
      expect(qBtn.attributes['aria-disabled']).toBe('true');
      expect(qBtn.classList.contains('bl-skill-btn--root')).toBe(true);
      expect(qBadge.style.display).toBe('inline-flex');
      expect(qBadge.textContent).toBe('定身');
      expect(wBtn.attributes['aria-disabled']).toBe('false');
      expect(wBadge.style.display).toBe('none');
      qBtn.dispatchEvent('click');
      wBtn.dispatchEvent('click');
      expect(castCalls).toEqual(['W']);

      // 3) Rooted Tidebreaker Q2: Q is ready & no 定身 badge
      handle.update(tbRootQ2Vm);
      expect(qBtn.attributes['aria-disabled']).toBe('false');
      expect(qBtn.classList.contains('bl-skill-btn--root')).toBe(false);
      expect(qBadge.style.display).toBe('none');
      qBtn.dispatchEvent('click');
      expect(castCalls).toEqual(['W', 'Q']);

      // 4) Dead hero: desaturated dead class + 阵亡 pill, no stale 受控 badge
      handle.update(deadVm);
      expect(heroDeadEl.style.display).toBe('inline-flex');
      expect(heroDeadEl.textContent).toBe('阵亡');
      expect(qBtn.attributes['aria-disabled']).toBe('true');
      expect(qBtn.classList.contains('bl-skill-btn--dead')).toBe(true);
      expect(qBadge.style.display).toBe('none');

      // 5) OOM hero: icy-blue oom class, aria-disabled, mana text preserved
      handle.update(oomVm);
      expect(heroDeadEl.style.display).toBe('none');
      expect(qBtn.attributes['aria-disabled']).toBe('true');
      expect(qBtn.classList.contains('bl-skill-btn--oom')).toBe(true);
      expect(qBtn.classList.contains('bl-skill-btn--dead')).toBe(false);
      expect(qBtn.querySelector('[data-role="mana"]')!.textContent).toBe('50');

      handle.destroy();
    });
  });

  it('Slice P2: renders above-curtain active-buff & Tidebreaker Q2 free-recast badges with progress bar and non-occluding right-docked tooltip CSS', () => {
    // CSS regression guards for above-curtain z-index hierarchy and right-docked tooltip
    const cssText = readFileSync(new URL('./skillBar.css', import.meta.url), 'utf8');
    const cdCurtainRule = /\.bl-cd-curtain\s*\{([^}]*)\}/.exec(cssText);
    const buffBadgeRule = /\.bl-buff-badge\s*\{([^}]*)\}/.exec(cssText);
    const buffProgressRule = /\.bl-buff-progress\s*\{([^}]*)\}/.exec(cssText);
    const tooltipRule = /\.bl-tooltip\s*\{([^}]*)\}/.exec(cssText);
    expect(cdCurtainRule).not.toBeNull();
    expect(buffBadgeRule).not.toBeNull();
    expect(buffProgressRule).not.toBeNull();
    expect(tooltipRule).not.toBeNull();

    const cdZ = Number(/z-index\s*:\s*(\d+)/.exec(cdCurtainRule![1]!)?.[1] ?? 0);
    const badgeZ = Number(/z-index\s*:\s*(\d+)/.exec(buffBadgeRule![1]!)?.[1] ?? 0);
    const progZ = Number(/z-index\s*:\s*(\d+)/.exec(buffProgressRule![1]!)?.[1] ?? 0);
    expect(badgeZ).toBeGreaterThan(cdZ);
    expect(progZ).toBeGreaterThan(cdZ);

    const tooltipBody = tooltipRule![1]!;
    expect(tooltipBody).toMatch(/\bright\s*:\s*0\b/);
    expect(tooltipBody).toMatch(/\bleft\s*:\s*auto\b/);
    expect(tooltipBody).toMatch(/\btransform\s*:\s*none\b/);
    expect(tooltipBody).toContain('width: min(410px, 46vw)');

    const wwActiveVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'wayweaver',
        name: '织路师',
        silhouette: 'compass',
        level: 12,
        skillCooldownTicks: { Q: 0, W: 8 * SIM_TICK_RATE, E: 0, R: 0 },
      }),
      {
        wayweaver: {
          attacksTowardShuttle: 0,
          attacksPerShuttle: 4,
          shuttleReady: false,
          shuttleDecayRemainingSeconds: 0,
          passiveFlashRemainingSeconds: 0,
          lastPassiveShredApplied: false,
          pendingQCount: 0,
          lastQRootedCount: 0,
          lastQRallyTriggered: false,
          bannerActive: true,
          bannerRemainingSeconds: 3.4,
          bannerTotalDurationSeconds: 5.0,
          bannerPos: { x: 600, y: 800 },
          lastEPulledCount: 0,
          activeArrays: 0,
          arrayRemainingSeconds: 0,
          arrayTotalDurationSeconds: 0,
          arrayBurstsOnExpire: false,
          lastRRootedCount: 0,
          rExpiryFlashRemainingSeconds: 0,
          lastRExpiryHitCount: 0,
        },
      },
    )!;

    const iwActiveVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        name: '铁壁',
        silhouette: 'shield',
        level: 6,
        skillCooldownTicks: { Q: 0, W: 10 * SIM_TICK_RATE, E: 0, R: 0 },
      }),
      {
        ironwall: {
          rockStacks: 3,
          maxRockStacks: 10,
          rockDecayRemainingSeconds: 2.0,
          passiveDrPercent: 3,
          wFortifyRemainingSeconds: 2.8,
          towerShieldShareActive: false,
          lastSharedTowerId: null,
          lastQHitCount: 0,
          lastQRefunded: false,
          lastTauntCount: 0,
          activeSealRings: 0,
          shockwaveFlashRemainingSeconds: 0,
        },
      },
    )!;

    const tbQ2Vm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'tidebreaker',
        name: '断潮客',
        silhouette: 'blade',
        level: 6,
      }),
      {
        tidebreaker: {
          missingHpPercent: 0,
          passiveDamageBonusPercent: 0,
          passiveAttackSpeedBonusPercent: 0,
          q2Ready: true,
          q2RemainingSeconds: 2.4,
          stanceRemainingSeconds: 0,
          stanceStoredDamage: 0,
          lastRKillCount: 0,
          lastRRefundPercent: 0,
        },
      },
    )!;

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const qBtn = root.querySelector('[data-testid="skill-btn-Q"]')!;
      const wBtn = root.querySelector('[data-testid="skill-btn-W"]')!;
      const qBuffBadge = root.querySelector('[data-testid="skill-buff-badge-Q"]')!;
      const wBuffBadge = root.querySelector('[data-testid="skill-buff-badge-W"]')!;
      const wCdCurtain = wBtn.querySelector('[data-role="cd-curtain"]')!;
      const wBuffProgress = wBtn.querySelector('[data-role="buff-progress"]')!;
      const wBuffFill = wBtn.querySelector('[data-role="buff-progress-fill"]')!;
      const qShapeTag = root.querySelector('[data-testid="skill-shape-tag-Q"]')!;

      // 1) Wayweaver W active banner while on cooldown -> both curtain & above-curtain 生效 3.4s visible
      handle.update(wwActiveVm);
      expect(wCdCurtain.style.display).toBe('grid');
      expect(wBuffBadge.style.display).toBe('inline-flex');
      expect(wBuffBadge.textContent).toBe('生效 3.4s');
      expect(wBuffBadge.classList.contains('bl-buff-badge--recast')).toBe(false);
      expect(wBuffProgress.style.display).toBe('block');
      expect(wBuffFill.style.width).toBe('68.0%');

      // 2) Ironwall W active fortify while on cooldown -> 生效 2.8s (2.8 / 3.5 = 80.0%)
      handle.update(iwActiveVm);
      expect(wCdCurtain.style.display).toBe('grid');
      expect(wBuffBadge.style.display).toBe('inline-flex');
      expect(wBuffBadge.textContent).toBe('生效 2.8s');
      expect(wBuffFill.style.width).toBe('80.0%');

      // 3) Tidebreaker Q2 free recast -> golden 免费 2.4s badge & Q shape switches to 自身
      handle.update(tbQ2Vm);
      expect(qBtn.classList.contains('bl-skill-btn--recast-active')).toBe(true);
      expect(qBuffBadge.style.display).toBe('inline-flex');
      expect(qBuffBadge.classList.contains('bl-buff-badge--recast')).toBe(true);
      expect(qBuffBadge.textContent).toBe('免费 2.4s');
      expect(qShapeTag.textContent).toBe('自身');
      expect(wBuffBadge.style.display).toBe('none');

      // Sub-0.05s residual floors to 0.1s; 0s hides badge cleanly
      handle.update({
        ...iwActiveVm,
        slots: iwActiveVm.slots.map((s) =>
          s.slot === 'W' ? { ...s, activeBuffSeconds: 0.02 } : s,
        ),
      });
      expect(wBuffBadge.textContent).toBe('生效 0.1s');
      expect(wBuffBadge.textContent).not.toContain('0.0s');

      handle.update({
        ...iwActiveVm,
        slots: iwActiveVm.slots.map((s) =>
          s.slot === 'W' ? { ...s, activeBuffSeconds: 0 } : s,
        ),
      });
      expect(wBuffBadge.style.display).toBe('none');
      expect(wBuffProgress.style.display).toBe('none');

      handle.destroy();
    });
  });

  it('Slice P2: renders hero role pill, cast-shape tags, tooltip shape/range chip, Lanternkeeper E per-pulse estimate, and Tidebreaker W expected heal with Ember Blessing parity', () => {
    // 1) Tooltip shape-range chip across all 5 target types + Tidebreaker Q2 + global Lanternkeeper R
    const wwVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'wayweaver', level: 12 }))!;
    expect(renderSkillBarTooltipHtml(wwVm, 'E')).toContain(
      'data-testid="tooltip-shape-range">方向 · 460码<',
    );
    expect(renderSkillBarTooltipHtml(wwVm, 'R')).toContain(
      'data-testid="tooltip-shape-range">落点 · 920码<',
    );

    const iwVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'ironwall', level: 12 }))!;
    expect(renderSkillBarTooltipHtml(iwVm, 'E')).toContain(
      'data-testid="tooltip-shape-range">自身 · 220码<',
    );

    const nsVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'nightswallow', level: 12 }))!;
    expect(renderSkillBarTooltipHtml(nsVm, 'R')).toContain(
      'data-testid="tooltip-shape-range">锁敌 · 380码<',
    );

    const lkVm = buildSkillBarViewModel(
      makeHeroUnit({ heroId: 'lanternkeeper', level: 12, abilityPower: 150 }),
    )!;
    expect(renderSkillBarTooltipHtml(lkVm, 'W')).toContain(
      'data-testid="tooltip-shape-range">友军/塔 · 400码<',
    );
    const lkRHtml = renderSkillBarTooltipHtml(lkVm, 'R');
    expect(lkRHtml).toContain('data-testid="tooltip-shape-range">自身 · 全图<');
    expect(lkRHtml).not.toContain('· 0码');

    const tbQ1Vm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'tidebreaker', level: 6 }))!;
    expect(renderSkillBarTooltipHtml(tbQ1Vm, 'Q')).toContain(
      'data-testid="tooltip-shape-range">方向 · 250码<',
    );
    const tbQ2Vm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'tidebreaker', level: 6 }), {
      tidebreaker: {
        missingHpPercent: 0,
        passiveDamageBonusPercent: 0,
        passiveAttackSpeedBonusPercent: 0,
        q2Ready: true,
        q2RemainingSeconds: 2.1,
        stanceRemainingSeconds: 0,
        stanceStoredDamage: 0,
        lastRKillCount: 0,
        lastRRefundPercent: 0,
      },
    })!;
    expect(renderSkillBarTooltipHtml(tbQ2Vm, 'Q')).toContain(
      'data-testid="tooltip-shape-range">自身 · 145码<',
    );

    // 2) Lanternkeeper E per-pulse estimate (5 pulses): Lv12 AP=150 -> total 130+120=250, per pulse = 50
    const lkEHtml = renderSkillBarTooltipHtml(lkVm, 'E');
    expect(lkEHtml).toContain('当前 2 阶约 250（税前 · 每跳约 50）');

    // 3) Tidebreaker W expected heal (60%/80%/100% by rank, ×1.22 with ember_blessing, damage unaffected)
    const tbWBaseR1 = formatSkillFormula(HERO_MAP.tidebreaker.skills.W, {
      rank: 1,
      unlocked: true,
      attackDamage: 80,
      abilityPower: 0,
      maxHp: 1200,
      hp: 1200,
      alive: true,
      stanceStoredDamage: 100,
      hasEmberBlessing: false,
    });
    expect(tbWBaseR1.estimateText).toContain('含蓄伤 +100 · 预计回血约 60');
    expect(tbWBaseR1.estimateText).not.toContain('含祝祷');

    const tbWCenserR1 = formatSkillFormula(HERO_MAP.tidebreaker.skills.W, {
      rank: 1,
      unlocked: true,
      attackDamage: 80,
      abilityPower: 0,
      maxHp: 1200,
      hp: 1200,
      alive: true,
      stanceStoredDamage: 100,
      hasEmberBlessing: true,
    });
    expect(tbWCenserR1.estimateValue).toBe(tbWBaseR1.estimateValue);
    expect(tbWCenserR1.estimateText).toContain('含蓄伤 +100 · 预计回血约 73(含祝祷+22%)');

    const tbWBaseR3 = formatSkillFormula(HERO_MAP.tidebreaker.skills.W, {
      rank: 3,
      unlocked: true,
      attackDamage: 120,
      abilityPower: 0,
      maxHp: 2000,
      hp: 2000,
      alive: true,
      stanceStoredDamage: 200,
      hasEmberBlessing: false,
    });
    expect(tbWBaseR3.estimateText).toContain('含蓄伤 +200 · 预计回血约 200');

    const tbWCenserR3 = formatSkillFormula(HERO_MAP.tidebreaker.skills.W, {
      rank: 3,
      unlocked: true,
      attackDamage: 120,
      abilityPower: 0,
      maxHp: 2000,
      hp: 2000,
      alive: true,
      stanceStoredDamage: 200,
      hasEmberBlessing: true,
    });
    expect(tbWCenserR3.estimateValue).toBe(tbWBaseR3.estimateValue);
    expect(tbWCenserR3.estimateText).toContain('含蓄伤 +200 · 预计回血约 244(含祝祷+22%)');

    // Stored damage === 0 or dead hero omits 预计回血约
    const tbWEmpty = formatSkillFormula(HERO_MAP.tidebreaker.skills.W, {
      rank: 2,
      unlocked: true,
      attackDamage: 100,
      abilityPower: 0,
      maxHp: 1500,
      hp: 1500,
      alive: true,
      stanceStoredDamage: 0,
      hasEmberBlessing: true,
    });
    expect(tbWEmpty.estimateText).not.toContain('预计回血约');

    const tbWDead = formatSkillFormula(HERO_MAP.tidebreaker.skills.W, {
      rank: 2,
      unlocked: true,
      attackDamage: 100,
      abilityPower: 0,
      maxHp: 1500,
      hp: 0,
      alive: false,
      stanceStoredDamage: 150,
      hasEmberBlessing: true,
    });
    expect(tbWDead.estimateText).not.toContain('预计回血约');

    // 4) Mounted SkillBar renders hero role pill & slot cast-shape micro-tags across hero switches
    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, {
        onCastSkill: () => {},
      });
      const root = container.children[0]!;
      const heroRoleEl = root.querySelector('[data-testid="skillbar-hero-role"]')!;
      const qShape = root.querySelector('[data-testid="skill-shape-tag-Q"]')!;
      const wShape = root.querySelector('[data-testid="skill-shape-tag-W"]')!;
      const rShape = root.querySelector('[data-testid="skill-shape-tag-R"]')!;

      handle.update(iwVm);
      expect(heroRoleEl.textContent).toBe('坦克');
      expect(heroRoleEl.classList.contains('bl-hero-role--tank')).toBe(true);
      expect(qShape.textContent).toBe('突进');
      expect(wShape.textContent).toBe('自身');

      handle.update(nsVm);
      expect(heroRoleEl.textContent).toBe('刺客');
      expect(heroRoleEl.classList.contains('bl-hero-role--assassin')).toBe(true);
      expect(wShape.textContent).toBe('突进');
      expect(rShape.textContent).toBe('锁敌');

      handle.update(lkVm);
      expect(heroRoleEl.textContent).toBe('辅助');
      expect(heroRoleEl.classList.contains('bl-hero-role--support')).toBe(true);
      expect(wShape.textContent).toBe('护友');

      const wpVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'windplume', level: 12 }))!;
      handle.update(wpVm);
      expect(heroRoleEl.textContent).toBe('射手');
      expect(qShape.textContent).toBe('扇形');
      expect(wShape.textContent).toBe('突进');

      handle.destroy();
    });
  });

  it('R8-UI-3: aligns Windplume E range label with HeroSelect (自身 · 强化) and keeps OOM class from clobbering CC/root buttons', () => {
    const wpVm = buildSkillBarViewModel(makeHeroUnit({ heroId: 'windplume', level: 6 }))!;
    const wpEHtml = renderSkillBarTooltipHtml(wpVm, 'E');
    expect(wpEHtml).toContain('data-testid="tooltip-shape-range">自身 · 强化<');
    expect(wpEHtml).not.toContain('315码');

    const stunnedOomVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 6,
        mana: 10,
        maxMana: 300,
        statuses: [{ id: 'st-1', kind: 'stun', sourceId: 99, remainingTicks: 60, magnitude: 1 }],
      }),
    )!;
    const rootedOomVm = buildSkillBarViewModel(
      makeHeroUnit({
        heroId: 'ironwall',
        level: 6,
        mana: 10,
        maxMana: 300,
        statuses: [{ id: 'st-2', kind: 'root', sourceId: 99, remainingTicks: 60, magnitude: 1 }],
      }),
    )!;

    withSkillBarStubDom((container) => {
      const handle = mountSkillBar(container as unknown as HTMLElement, { onCastSkill: () => {} });
      const root = container.children[0]!;
      const qBtn = root.querySelector('[data-testid="skill-btn-Q"]')!;
      const wBtn = root.querySelector('[data-testid="skill-btn-W"]')!;

      handle.update(stunnedOomVm);
      expect(qBtn.classList.contains('bl-skill-btn--control')).toBe(true);
      expect(qBtn.classList.contains('bl-skill-btn--oom')).toBe(false);

      handle.update(rootedOomVm);
      expect(qBtn.classList.contains('bl-skill-btn--root')).toBe(true);
      expect(qBtn.classList.contains('bl-skill-btn--oom')).toBe(false);
      expect(wBtn.classList.contains('bl-skill-btn--oom')).toBe(true);

      handle.destroy();
    });
  });
});
