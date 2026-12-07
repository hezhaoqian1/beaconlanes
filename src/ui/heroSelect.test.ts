import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { HERO_LIST, HERO_MAP } from '../data/heroes';
import { getItemDefinition } from '../data/items';
import type { HeroId, HeroRole, LaneId } from '../data/types';
import {
  BEGINNER_RECOMMENDED_HERO_ID,
  COVERAGE_DIMENSIONS,
  DEFAULT_COMPANION_HERO_IDS,
  DEFAULT_COMPANION_LANES,
  DEFAULT_MAIN_HERO_ID,
  HERO_ARCHETYPE_TAGS,
  HERO_DIFFICULTY_LABELS,
  ROLE_LABELS,
  SKILL_TARGET_FEEL_LABELS,
  SQUAD_PRESETS,
  analyzeSquadCoverage,
  applyHeroRecommendedPairing,
  applySquadPreset,
  assignHeroToSlot,
  buildHeroRecommendedItems,
  buildHeroSelectViewModel,
  escapeHtml,
  formatCompactItemStats,
  formatDifficultyStars,
  getHeroArchetypeTag,
  mountHeroSelect,
  renderHeroSelectHeaderHtml,
  renderHeroSelectHtml,
  renderInspectedDossierHtml,
  renderRosterPaneHtml,
  renderSkillDetailHtml,
  renderSquadFooterHtml,
  resolvePresetDisplayName,
  sanitizeHexColor,
  sanitizeSquadSelection,
  setCompanionLane,
  setMainBuildPath,
  type CompanionIndex,
  type DossierViewMode,
  type HeroDossierMode,
  type HeroSelectInput,
  type HeroSelectViewModel,
  type InspectedSkillSlot,
  type SquadSelection,
  type SquadSlot,
} from './heroSelect';
import { formatPassiveFormula, formatSkillFormula } from './skillBar';

const FORBIDDEN_DANGER_RED = `#${'ff3b5c'}`;

describe('HeroSelect ViewModel sanitization & deduplication', () => {
  it('defaults to beginner-friendly 1-star ironwall + [windplume, starspark] on [left, right] with full 5/5 coverage', () => {
    const vm = buildHeroSelectViewModel();

    expect(vm.mainHeroId).toBe(DEFAULT_MAIN_HERO_ID);
    expect(vm.mainHeroId).toBe(BEGINNER_RECOMMENDED_HERO_ID);
    expect(vm.mainHeroId).toBe('ironwall');
    expect(vm.companionHeroIds).toEqual(DEFAULT_COMPANION_HERO_IDS);
    expect(vm.companionHeroIds).toEqual(['windplume', 'starspark']);
    expect(vm.companionLanes).toEqual(DEFAULT_COMPANION_LANES);
    expect(vm.companionLanes).toEqual(['left', 'right']);
    expect(vm.inspectedHeroId).toBe('ironwall');
    expect(vm.inspectedHero.isBeginnerRecommended).toBe(true);
    expect(vm.inspectedHero.difficulty).toBe(1);
    expect(vm.inspectedHero.recommendedPairing.isActiveInSquad).toBe(true);
    expect(vm.coverage.coveredCount).toBe(5);
    expect(vm.roster).toHaveLength(8);
    expect(vm.roster.filter((c) => c.isBeginnerRecommended).map((c) => c.heroId)).toEqual([
      'ironwall',
      'duskbell',
    ]);
    expect(vm.roster.find((c) => c.heroId === 'duskbell')?.difficulty).toBe(2);
    expect(vm.squadMembers.map((m) => m.heroId)).toEqual([
      'ironwall',
      'windplume',
      'starspark',
    ]);
    expect(vm.hasDuplicateCompanionLane).toBe(false);
  });

  it('deduplicates duplicate heroes and sanitizes dirty / prototype-pollution inputs into 3 unique canonical heroes', () => {
    // 全部填同一名英雄 -> 自动去重补齐 3 名互不重复的规范英雄
    const allSame = buildHeroSelectViewModel({
      mainHeroId: 'ironwall',
      companionHeroIds: ['ironwall', 'ironwall'],
      companionLanes: ['mid', 'mid'],
    });
    expect(allSame.mainHeroId).toBe('ironwall');
    expect(new Set([allSame.mainHeroId, ...allSame.companionHeroIds]).size).toBe(3);
    expect(allSame.companionLanes).toEqual(['mid', 'mid']);
    expect(allSame.hasDuplicateCompanionLane).toBe(true);

    // 随从 1 与主控冲突但随从 2 合法 -> 保留随从 2 原槽位英雄，仅重分配随从 1
    const preserveSlot2 = sanitizeSquadSelection({
      mainHeroId: 'windplume',
      companionHeroIds: ['windplume', 'ironwall'],
      companionLanes: ['left', 'right'],
    });
    expect(preserveSlot2.mainHeroId).toBe('windplume');
    expect(preserveSlot2.companionHeroIds[1]).toBe('ironwall');
    expect(preserveSlot2.companionHeroIds[0]).not.toBe('windplume');
    expect(preserveSlot2.companionHeroIds[0]).not.toBe('ironwall');

    // 随从 1 与随从 2 互为重复 -> 保留随从 1，补齐随从 2
    const dupCompanions = sanitizeSquadSelection({
      mainHeroId: 'windplume',
      companionHeroIds: ['tidebreaker', 'tidebreaker'],
    });
    expect(dupCompanions.mainHeroId).toBe('windplume');
    expect(dupCompanions.companionHeroIds[0]).toBe('tidebreaker');
    expect(dupCompanions.companionHeroIds[1]).not.toBe('tidebreaker');
    expect(dupCompanions.companionHeroIds[1]).not.toBe('windplume');

    // 原型链键 / 非法字符串 / 空值 / XSS 字符串全部消毒回规范英雄与分路
    const dirty = buildHeroSelectViewModel({
      mainHeroId: '__proto__',
      companionHeroIds: ['constructor', '<script>alert(1)</script>'],
      companionLanes: ['top', 'toString'],
      inspectedHeroId: 'valueOf',
    });
    expect(dirty.mainHeroId).toBe('ironwall');
    expect(dirty.companionHeroIds).toEqual(['windplume', 'starspark']);
    expect(dirty.companionLanes).toEqual(['left', 'right']);
    expect(dirty.inspectedHeroId).toBe('ironwall');
  });

  it('respects valid inspectedHeroId independently from squad selection', () => {
    const vm = buildHeroSelectViewModel({
      mainHeroId: 'windplume',
      companionHeroIds: ['ironwall', 'starspark'],
      inspectedHeroId: 'lanternkeeper',
    });
    expect(vm.inspectedHeroId).toBe('lanternkeeper');
    expect(vm.inspectedHero.heroId).toBe('lanternkeeper');
    expect(vm.inspectedHero.assignedSlot).toBeNull();
    expect(vm.inspectedHero.slotLabel).toBe('未编入阵容');
    expect(
      vm.roster.find((c) => c.heroId === 'lanternkeeper')?.isInspected,
    ).toBe(true);
    expect(vm.roster.find((c) => c.heroId === 'windplume')?.isInspected).toBe(
      false,
    );
  });
});

describe('HeroSelect slot assignment swap & companion lane switching', () => {
  const baseSelection: SquadSelection = {
    mainHeroId: 'windplume',
    companionHeroIds: ['ironwall', 'starspark'],
    companionLanes: ['left', 'right'],
  };

  it('swaps positions cleanly without duplicates when assigning a hero already in another slot', () => {
    // 随从1 -> 主控（主控与随从1互换）
    const c1ToMain = assignHeroToSlot(baseSelection, 'ironwall', 'main');
    expect(c1ToMain).toEqual({
      mainHeroId: 'ironwall',
      companionHeroIds: ['windplume', 'starspark'],
      companionLanes: ['left', 'right'],
    });

    // 随从2 -> 主控（主控与随从2互换）
    const c2ToMain = assignHeroToSlot(baseSelection, 'starspark', 'main');
    expect(c2ToMain).toEqual({
      mainHeroId: 'starspark',
      companionHeroIds: ['ironwall', 'windplume'],
      companionLanes: ['left', 'right'],
    });

    // 主控 -> 随从1（主控与随从1互换）
    const mainToC1 = assignHeroToSlot(baseSelection, 'windplume', 'companion1');
    expect(mainToC1).toEqual({
      mainHeroId: 'ironwall',
      companionHeroIds: ['windplume', 'starspark'],
      companionLanes: ['left', 'right'],
    });

    // 主控 -> 随从2（主控与随从2互换）
    const mainToC2 = assignHeroToSlot(baseSelection, 'windplume', 'companion2');
    expect(mainToC2).toEqual({
      mainHeroId: 'starspark',
      companionHeroIds: ['ironwall', 'windplume'],
      companionLanes: ['left', 'right'],
    });

    // 随从1 <-> 随从2 互换
    const c1ToC2 = assignHeroToSlot(baseSelection, 'ironwall', 'companion2');
    expect(c1ToC2).toEqual({
      mainHeroId: 'windplume',
      companionHeroIds: ['starspark', 'ironwall'],
      companionLanes: ['left', 'right'],
    });

    const c2ToC1 = assignHeroToSlot(baseSelection, 'starspark', 'companion1');
    expect(c2ToC1).toEqual(c1ToC2);

    // 替补英雄编入主控/随从 -> 直接替换目标槽位
    const benchToMain = assignHeroToSlot(baseSelection, 'tidebreaker', 'main');
    expect(benchToMain.mainHeroId).toBe('tidebreaker');
    expect(benchToMain.companionHeroIds).toEqual(['ironwall', 'starspark']);

    const benchToC2 = assignHeroToSlot(
      baseSelection,
      'lanternkeeper',
      'companion2',
    );
    expect(benchToC2.mainHeroId).toBe('windplume');
    expect(benchToC2.companionHeroIds).toEqual(['ironwall', 'lanternkeeper']);

    // 非法英雄 ID 忽略不破坏阵容
    const badAssign = assignHeroToSlot(baseSelection, '__proto__', 'main');
    expect(badAssign).toEqual(baseSelection);

    // 穷举全部 6 英雄 × 3 槽位，始终保持 3 名互不重复的规范英雄
    const slots: readonly SquadSlot[] = ['main', 'companion1', 'companion2'];
    for (const hero of HERO_LIST) {
      for (const slot of slots) {
        const next = assignHeroToSlot(baseSelection, hero.id, slot);
        const ids = [next.mainHeroId, ...next.companionHeroIds];
        expect(new Set(ids).size).toBe(3);
        expect(ids.every((id) => Object.prototype.hasOwnProperty.call(HERO_MAP, id))).toBe(true);
      }
    }
  });

  it('switches companion 1 & companion 2 lanes independently and rejects invalid lanes', () => {
    const comp1Mid = setCompanionLane(baseSelection, 0, 'mid');
    expect(comp1Mid.companionLanes).toEqual(['mid', 'right']);

    const comp2Left = setCompanionLane(comp1Mid, 1, 'left');
    expect(comp2Left.companionLanes).toEqual(['mid', 'left']);

    // 切换分路后不再匹配预设的默认左右分路
    const vmCustomLane = buildHeroSelectViewModel(comp1Mid);
    expect(vmCustomLane.activePresetId).toBeNull();
    expect(
      vmCustomLane.roster.find((c) => c.heroId === 'ironwall')?.slotBadgeText,
    ).toBe('随从1·中路');

    // 双随从同路给出提醒标记
    const sameLane = setCompanionLane(baseSelection, 1, 'left');
    const vmSameLane = buildHeroSelectViewModel(sameLane);
    expect(vmSameLane.hasDuplicateCompanionLane).toBe(true);
    expect(vmSameLane.laneDeployNote).toContain('双随从同守左路');

    // 非法分路被安全忽略
    const badLane = setCompanionLane(
      baseSelection,
      0,
      'top' as unknown as LaneId,
    );
    expect(badLane.companionLanes).toEqual(['left', 'right']);
  });
});

describe('HeroSelect 3 squad presets & 5-dimension coverage analysis', () => {
  it('defines the 3 canonical recommended squad presets accurately and applies them cleanly', () => {
    expect(SQUAD_PRESETS).toHaveLength(3);
    expect(SQUAD_PRESETS.map((p) => p.name)).toEqual([
      '稳健三路守线',
      '高压护塔持久',
      '双核游走斩首',
    ]);

    const p1 = applySquadPreset('balanced_lanes');
    expect(p1).toEqual({
      mainHeroId: 'windplume',
      companionHeroIds: ['ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });

    const p2 = applySquadPreset('fortress_sustain');
    expect(p2).toEqual({
      mainHeroId: 'tidebreaker',
      companionHeroIds: ['ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
    });

    const p3 = applySquadPreset('dual_carry_roam');
    expect(p3).toEqual({
      mainHeroId: 'nightswallow',
      companionHeroIds: ['starspark', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
    });

    expect(applySquadPreset('__proto__')).toBeNull();
    expect(applySquadPreset('nonexistent')).toBeNull();

    // 应用预设后 ViewModel 自动点亮对应预设 ID
    const vm2 = buildHeroSelectViewModel(p2!);
    expect(vm2.activePresetId).toBe('fortress_sustain');
    const vm3 = buildHeroSelectViewModel(p3!);
    expect(vm3.activePresetId).toBe('dual_carry_roam');
  });

  it('evaluates 5-dimension role coverage scores and emits actionable missing-role warnings', () => {
    // 1. 稳健三路守线：风翎(marksman) + 铁壁(tank) + 星火术士(mage) -> 5/5 满覆盖
    const covBalanced = analyzeSquadCoverage([
      'windplume',
      'ironwall',
      'starspark',
    ]);
    expect(covBalanced.coveredCount).toBe(5);
    expect(covBalanced.totalCount).toBe(5);
    expect(covBalanced.scorePercent).toBe(100);
    expect(covBalanced.grade).toBe('complete');
    expect(covBalanced.warnings).toEqual([]);

    // 2. 双核游走斩首：夜燕(assassin) + 星火术士(mage) + 灯语者(support) -> 缺前排承伤
    const covNoFrontline = analyzeSquadCoverage([
      'nightswallow',
      'starspark',
      'lanternkeeper',
    ]);
    expect(covNoFrontline.coveredCount).toBe(4);
    expect(covNoFrontline.scorePercent).toBe(80);
    expect(covNoFrontline.grade).toBe('balanced');
    expect(covNoFrontline.missingDimensions.map((d) => d.id)).toEqual([
      'frontline',
    ]);
    expect(covNoFrontline.warnings[0]).toBe(
      '缺少前排承伤：建议随从编入铁壁、暮钟或断潮客',
    );

    // 3. 高压护塔持久：断潮客(fighter) + 铁壁(tank) + 灯语者(support) -> 缺持续/爆发输出
    const covNoDps = analyzeSquadCoverage([
      'tidebreaker',
      'ironwall',
      'lanternkeeper',
    ]);
    expect(covNoDps.coveredCount).toBe(4);
    expect(covNoDps.missingDimensions.map((d) => d.id)).toEqual(['dps']);
    expect(covNoDps.warnings[0]).toContain('缺少持续/爆发输出');

    // 4. 缺保塔续航：断潮客 + 风翎 + 夜燕
    const covNoSustain = analyzeSquadCoverage([
      'tidebreaker',
      'windplume',
      'nightswallow',
    ]);
    expect(covNoSustain.coveredCount).toBe(4);
    expect(covNoSustain.missingDimensions.map((d) => d.id)).toEqual([
      'sustain',
    ]);
    expect(covNoSustain.warnings[0]).toContain('缺少保塔续航');

    // 5. 缺群体清潮：铁壁 + 夜燕 + 灯语者
    const covNoWaveclear = analyzeSquadCoverage([
      'ironwall',
      'nightswallow',
      'lanternkeeper',
    ]);
    expect(covNoWaveclear.coveredCount).toBe(4);
    expect(covNoWaveclear.missingDimensions.map((d) => d.id)).toEqual([
      'waveclear',
    ]);
    expect(covNoWaveclear.warnings[0]).toContain('缺少群体清潮');

    // 6. 仅传入无控制无续航组合时触发多维告警（grade === 'warning'）
    const covMultiMiss = analyzeSquadCoverage(['windplume', 'tidebreaker']);
    expect(covMultiMiss.coveredCount).toBe(3);
    expect(covMultiMiss.grade).toBe('warning');
    expect(covMultiMiss.missingDimensions.map((d) => d.id)).toEqual([
      'control',
      'sustain',
    ]);
    expect(covMultiMiss.warnings).toHaveLength(2);
  });
});

describe('HeroSelect recommended 2-to-1 item routes, Q/F/E/R keycaps & XSS safety', () => {
  it('loads 4 core finished recommended items with accurate 2-to-1 component + combine fee routes for all 7 heroes', () => {
    for (const hero of HERO_LIST) {
      const items = buildHeroRecommendedItems(hero);
      expect(items).toHaveLength(4);
      for (const rec of items) {
        expect(rec.item.tier).toBe(2);
        expect(rec.components).toHaveLength(2);
        const sumCost =
          rec.components[0]!.cost + rec.components[1]!.cost + rec.combineCost;
        expect(sumCost).toBe(rec.totalCost);
        expect(rec.routeText).toContain(rec.components[0]!.name);
        expect(rec.routeText).toContain(rec.components[1]!.name);
        expect(rec.routeText).toContain(`合成费 ${rec.combineCost}g`);
      }

      // 技能键帽严格为 Q / F / E / R（绝不出现 W）
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      expect(vm.inspectedHero.skills.map((s) => s.keyLabel)).toEqual([
        'Q',
        'F',
        'E',
        'R',
      ]);
    }

    // 风翎 4 件推荐出装明细校验（含双相同基础件 破城重剑）
    const wpItems = buildHeroRecommendedItems(HERO_MAP.windplume);
    expect(wpItems.map((i) => i.itemId)).toEqual([
      'strider_greaves',
      'gale_recurve',
      'breaker_greatsword',
      'night_stiletto',
    ]);
    expect(wpItems[1]?.routeText).toBe('精铁短刃(300) + 疾弦(300) + 合成费 550g');
    expect(wpItems[2]?.routeText).toBe('精铁短刃(300) + 精铁短刃(300) + 合成费 600g');
  });

  it('defaults right dossier to clean overview (4 1-line skill briefs) and folds formulas, tactics, and items into detailed data with zero forbidden red', () => {
    const vm = buildHeroSelectViewModel({
      mainHeroId: 'windplume',
      companionHeroIds: ['ironwall', 'starspark'],
      inspectedHeroId: 'windplume',
    });

    // 默认概览态：展示定位/星级/推荐搭配与 4 个技能各一行简介，不平铺公式/何时施放/出装网格
    const htmlOverview = renderHeroSelectHtml(vm, 'Q');
    expect(htmlOverview).toContain('data-testid="dossier-overview-panel"');
    expect(htmlOverview).toContain('data-testid="toggle-detailed-data"');
    expect(htmlOverview).toContain('aria-expanded="false"');
    for (const slot of ['Q', 'W', 'E', 'R'] as const) {
      expect(htmlOverview).toContain(`data-testid="skill-brief-${slot}"`);
      expect(htmlOverview).toContain(vm.inspectedHero.hero.skills[slot].summary);
    }
    expect(htmlOverview).not.toContain('data-role="skill-formula"');
    expect(htmlOverview).not.toContain('何时施放');
    expect(htmlOverview).not.toContain('data-testid="recommended-items-grid"');

    // 展开「详细数据」态：呈现全部 5 技能 Tab、Q/F/E/R 键帽、公式、何时施放/留手与 4 件推荐出装
    const htmlQ = renderHeroSelectHtml(vm, 'Q', 'details');
    const htmlW = renderHeroSelectHtml(vm, 'W', 'details');
    const htmlP = renderHeroSelectHtml(vm, 'P', 'details');

    // 键帽显示 Q / F / E / R，选 W 槽时标题显示 [F] 而非 [W]
    expect(htmlQ).toContain('data-testid="dossier-details-panel"');
    expect(htmlQ).toContain('aria-expanded="true"');
    expect(htmlQ).toContain('>[Q]');
    expect(htmlW).toContain('>[F] 回风踏步<');
    expect(htmlW).not.toContain('>[W]');
    expect(htmlQ).toContain('何时施放');
    expect(htmlQ).toContain('何时留手');
    expect(htmlP).toContain('[被动] 顺风连弦');

    // 全部 6 张名册卡、5 枚技能 tab、4 件推荐装、3 套预设、5 维覆率灯均存在
    for (const hero of HERO_LIST) {
      expect(htmlQ).toContain(`data-testid="hero-card-${hero.id}"`);
    }
    for (const slot of ['P', 'Q', 'W', 'E', 'R']) {
      expect(htmlQ).toContain(`data-testid="skill-tab-${slot}"`);
    }
    for (const rec of vm.inspectedHero.recommendedItems) {
      expect(htmlQ).toContain(`data-testid="rec-item-${rec.itemId}"`);
      expect(htmlQ).toContain(`合成费 ${rec.combineCost}g`);
    }
    for (const preset of SQUAD_PRESETS) {
      expect(htmlQ).toContain(`data-testid="preset-${preset.id}"`);
    }

    // 严禁危险红出现在渲染 HTML、CSS 与沙盒页中，且零外部 http/https CDN
    const cssText = readFileSync(
      new URL('./heroSelect.css', import.meta.url),
      'utf8',
    );
    const sandboxHtml = readFileSync(
      new URL('./hero-select-sandbox.html', import.meta.url),
      'utf8',
    );
    for (const artifact of [htmlOverview, htmlQ, htmlW, htmlP, cssText, sandboxHtml]) {
      const normalized = artifact
        .toLowerCase()
        .replaceAll('http://www.w3.org/2000/svg', '');
      expect(normalized).not.toContain(FORBIDDEN_DANGER_RED);
      expect(normalized).not.toContain('https://');
      expect(normalized).not.toContain('http://');
    }
  });

  it('renders full skill detail and tier upgradeNote highlights across all 7 heroes in detailed mode with fallback and XSS safety', () => {
    // 风翎 E：包含关键数值 3.0%/4.5%、统一上限 60/85 与阶位强化
    const wpVm = buildHeroSelectViewModel({ inspectedHeroId: 'windplume' });
    const wpEHtml = renderInspectedDossierHtml(wpVm, 'E', 'details');
    expect(wpEHtml).toContain('data-testid="skill-detail-text"');
    expect(wpEHtml).toContain('3.0%/4.5%');
    expect(wpEHtml).toContain('60/85');
    expect(wpEHtml).toContain('data-testid="skill-detail-upgrade"');
    expect(wpEHtml).toContain('阶位强化');
    expect(wpEHtml).toContain(HERO_MAP.windplume.skills.E.upgradeNote);

    // 夜燕 R：包含 18%/24% 斩杀、12 级眩晕溅射与「阶位亮点」强调样式
    const nsVm = buildHeroSelectViewModel({ inspectedHeroId: 'nightswallow' });
    const nsRHtml = renderInspectedDossierHtml(nsVm, 'R', 'details');
    expect(nsRHtml).toContain('18%/24%');
    expect(nsRHtml).toContain('420/620');
    expect(nsRHtml).toContain('0.8 秒眩晕');
    expect(nsRHtml).toContain('阶位亮点');
    expect(nsRHtml).toContain('bl-hs-skill-upgrade--ult');
    expect(nsRHtml).toContain(HERO_MAP.nightswallow.skills.R.upgradeNote);

    // 全部 6 英雄 × 4 主动技能均完整渲染 detail 与 upgradeNote，且二技能严格显示 [F]
    for (const hero of HERO_LIST) {
      const heroVm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      for (const slot of ['Q', 'W', 'E', 'R'] as const) {
        const html = renderInspectedDossierHtml(heroVm, slot, 'details');
        expect(html).toContain(hero.skills[slot].detail);
        expect(html).toContain(hero.skills[slot].upgradeNote);
        expect(html).not.toContain('>[W]');
      }
    }

    // 边界：detail 空白回退 summary，upgradeNote 为空省略阶位条，且 detail/upgradeNote XSS 严格转义
    const xss = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
    const edgeVm: HeroSelectViewModel = {
      ...wpVm,
      inspectedHero: {
        ...wpVm.inspectedHero,
        skills: wpVm.inspectedHero.skills.map((sk) =>
          sk.slot === 'W'
            ? {
                ...sk,
                def: {
                  ...sk.def,
                  detail: '  ',
                  summary: '回退摘要说明',
                  upgradeNote: '',
                },
              }
            : sk.slot === 'Q'
              ? {
                  ...sk,
                  def: {
                    ...sk.def,
                    detail: xss,
                    upgradeNote: xss,
                  },
                }
              : sk,
        ),
      },
    };
    const wFallback = renderInspectedDossierHtml(edgeVm, 'W', 'details');
    expect(wFallback).toContain('>[F] 回风踏步<');
    expect(wFallback).toContain('回退摘要说明');
    expect(wFallback).not.toContain('data-testid="skill-detail-upgrade"');

    const qXss = renderInspectedDossierHtml(edgeVm, 'Q', 'details');
    expect(qXss).not.toContain('<script');
    expect(qXss).not.toContain('<img');
    expect(qXss).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    // 边界：被动 detail 为空时回退 summary；即便视图模型里 W 槽 keyLabel 被篡改，界面仍严格显示 F
    const passiveAndKeyVm: HeroSelectViewModel = {
      ...wpVm,
      inspectedHero: {
        ...wpVm.inspectedHero,
        passive: {
          ...wpVm.inspectedHero.passive,
          detail: '   ',
          summary: '被动兜底摘要',
        },
        skills: wpVm.inspectedHero.skills.map((sk) =>
          sk.slot === 'W'
            ? { ...sk, keyLabel: 'W' as unknown as 'F' }
            : sk,
        ),
      },
    };
    const pFallback = renderInspectedDossierHtml(passiveAndKeyVm, 'P', 'details');
    expect(pFallback).toContain('被动兜底摘要');
    const wKeyGuard = renderInspectedDossierHtml(passiveAndKeyVm, 'W', 'details');
    expect(wKeyGuard).toContain('>[F] 回风踏步<');
    expect(wKeyGuard).not.toContain('>[W]');
    expect(wKeyGuard).not.toContain('data-key-label="W"');
  });

  it('renders clear data-driven skill formulas across all 7 heroes and 28 active skills with zero NaN or bare decimals', () => {
    // 全部 6 名英雄 × 4 主动技能 = 24 张技能卡片均渲染 data-role="skill-formula" 且无 NaN / 裸小数 0.03
    let checkedCount = 0;
    for (const hero of HERO_LIST) {
      const heroVm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      expect(heroVm.inspectedHero.skills).toHaveLength(4);

      for (const slot of ['Q', 'W', 'E', 'R'] as const) {
        const skillVm = heroVm.inspectedHero.skills.find((s) => s.slot === slot)!;
        const expectedFormula = formatSkillFormula(hero.skills[slot]);
        expect(skillVm.formulaText).toBe(expectedFormula.formulaText);
        expect(skillVm.formulaText.length).toBeGreaterThan(0);

        const html = renderInspectedDossierHtml(heroVm, slot, 'details');
        expect(html).toContain('data-role="skill-formula"');
        expect(html).toContain(expectedFormula.formulaText);
        expect(html).not.toContain('NaN');
        expect(html).not.toContain('0.03');
        expect(html).not.toContain('0.045');
        expect(html).not.toContain('>[W]');
        checkedCount += 1;
      }

      // 被动技能卡不误渲染主动数值公式条
      const passiveHtml = renderInspectedDossierHtml(heroVm, 'P', 'details');
      expect(passiveHtml).not.toContain('data-role="skill-formula"');
    }
    expect(checkedCount).toBe(32);

    // 确认第 8 位英雄织路师（wayweaver）主动公式与 920 码跨路投阵准确渲染
    const wwVm = buildHeroSelectViewModel({ inspectedHeroId: 'wayweaver' });
    expect(renderInspectedDossierHtml(wwVm, 'Q', 'details')).toContain(
      '魔法伤害：62 / 95 / 132 + 60% 法强',
    );
    expect(renderInspectedDossierHtml(wwVm, 'R', 'details')).toContain('920码跨路投阵');

    // 确认暮钟（第 7 位英雄）护盾与镇岳公式正确渲染
    const dbVm = buildHeroSelectViewModel({ inspectedHeroId: 'duskbell' });
    expect(renderInspectedDossierHtml(dbVm, 'W', 'details')).toContain(
      '护盾：75 / 112 / 152 + 5.5% 最大生命',
    );
    expect(renderInspectedDossierHtml(dbVm, 'R', 'details')).toContain(
      '魔法伤害：125 / 190 + 38% 法强 + 4.2% 最大生命',
    );

    // 关键语义逐项精确核验（覆盖护盾、治疗、基础回复、百分比附伤、混伤与物理/魔法）
    const iwVm = buildHeroSelectViewModel({ inspectedHeroId: 'ironwall' });
    expect(renderInspectedDossierHtml(iwVm, 'Q', 'details')).toContain(
      '物理伤害：54 / 80 / 110 + 38% 攻击 + 3% 最大生命',
    );
    expect(renderInspectedDossierHtml(iwVm, 'W', 'details')).toContain(
      '护盾：70 / 106 / 142 + 6% 最大生命',
    );
    expect(renderInspectedDossierHtml(iwVm, 'R', 'details')).toContain(
      '物理伤害：120 / 195 + 38% 攻击 + 5.5% 最大生命',
    );

    const nsVm = buildHeroSelectViewModel({ inspectedHeroId: 'nightswallow' });
    expect(renderInspectedDossierHtml(nsVm, 'W', 'details')).toContain(
      '魔法伤害：54 / 86 / 122 + 36% 攻击 + 45% 法强',
    );
    expect(renderInspectedDossierHtml(nsVm, 'E', 'details')).toContain(
      '魔法伤害：60 / 105 + 50% 法强',
    );

    const wpVm = buildHeroSelectViewModel({ inspectedHeroId: 'windplume' });
    const wpEHtml = renderInspectedDossierHtml(wpVm, 'E', 'details');
    expect(wpEHtml).toContain('附伤：3% / 4.5% 目标最大生命');
    expect(wpEHtml).toContain('3.0%/4.5%');
    expect(wpEHtml).not.toContain('0.03');

    const lkVm = buildHeroSelectViewModel({ inspectedHeroId: 'lanternkeeper' });
    expect(renderInspectedDossierHtml(lkVm, 'Q', 'details')).toContain(
      '治疗：64 / 96 / 132 + 65% 法强',
    );
    expect(renderInspectedDossierHtml(lkVm, 'W', 'details')).toContain(
      '护盾：98 / 146 / 195 + 44% 法强',
    );
    expect(renderInspectedDossierHtml(lkVm, 'R', 'details')).toContain(
      '基础回复：120 / 165 + 55% 法强',
    );
  });

  it('escapes XSS payloads in text and rejects malicious colors in all render functions', () => {
    const xss = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
    const badColor = `javascript:alert(1);" onload="alert(1)`;

    expect(escapeHtml(xss)).not.toContain('<script');
    expect(escapeHtml(xss)).not.toContain('<img');
    expect(sanitizeHexColor(badColor)).toBe('#d8a24a');

    const base = buildHeroSelectViewModel();
    const evilHero = {
      ...base.inspectedHero.hero,
      name: xss,
      title: xss,
      oneLineRole: xss,
      summary: xss,
      strengths: [xss],
      tradeoff: xss,
      signatureColor: badColor,
      accentColor: badColor,
      recommendedPairing: {
        ...base.inspectedHero.hero.recommendedPairing,
        synergyReason: xss,
      },
      passive: {
        ...base.inspectedHero.passive,
        name: xss,
        summary: xss,
        detail: xss,
      },
    };
    const evilSkills = base.inspectedHero.skills.map((sk) => ({
      ...sk,
      def: {
        ...sk.def,
        name: xss,
        summary: xss,
        whenToCast: xss,
        whenNotToCast: xss,
      },
    }));
    const evilItems = base.inspectedHero.recommendedItems.map((rec) => ({
      ...rec,
      accentColor: badColor,
      item: {
        ...rec.item,
        name: xss,
        accentColor: badColor,
        passiveName: xss,
        passiveDesc: xss,
      },
      components: rec.components.map((comp) => ({
        ...comp,
        name: xss,
      })),
    }));

    const evilVm: HeroSelectViewModel = {
      ...base,
      laneDeployNote: xss,
      roster: base.roster.map((card, idx) =>
        idx === 0
          ? {
              ...card,
              hero: evilHero,
              oneLineRole: xss,
              recommendedPairingNames: xss,
              signatureColor: badColor,
              accentColor: badColor,
              slotBadgeText: xss,
            }
          : card,
      ),
      inspectedHero: {
        ...base.inspectedHero,
        hero: evilHero,
        oneLineRole: xss,
        recommendedPairing: {
          ...base.inspectedHero.recommendedPairing,
          synergyReason: xss,
          summaryNames: xss,
          companions: [
            {
              ...base.inspectedHero.recommendedPairing.companions[0],
              name: xss,
              roleLabel: xss,
              signatureColor: badColor,
              accentColor: badColor,
            },
            base.inspectedHero.recommendedPairing.companions[1],
          ],
        },
        signatureColor: badColor,
        accentColor: badColor,
        slotLabel: xss,
        passive: evilHero.passive,
        skills: evilSkills,
        recommendedItems: evilItems,
      },
      coverage: {
        ...base.coverage,
        summaryText: xss,
        warnings: [xss],
      },
      squadMembers: [
        {
          ...base.squadMembers[0],
          hero: evilHero,
          signatureColor: badColor,
          accentColor: badColor,
        },
        base.squadMembers[1],
        base.squadMembers[2],
      ],
    };

    const renderedParts = [
      renderHeroSelectHeaderHtml(evilVm),
      renderRosterPaneHtml(evilVm),
      renderInspectedDossierHtml(evilVm, 'Q', 'overview'),
      renderInspectedDossierHtml(evilVm, 'Q', 'details'),
      renderInspectedDossierHtml(evilVm, 'P', 'details'),
      renderSquadFooterHtml(evilVm),
      renderHeroSelectHtml(evilVm, 'W', 'details'),
    ];

    for (const markup of renderedParts) {
      expect(markup).not.toContain('<script');
      expect(markup).not.toContain('<img');
      expect(markup).not.toContain('onload=');
      expect(markup).not.toContain('javascript:');
      expect(markup).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(markup).toContain('#d8a24a');
    }

    // 确认 HeroId 类型边界
    const validIds: readonly HeroId[] = HERO_LIST.map((h) => h.id);
    expect(validIds).toHaveLength(8);
  });

  it('survives null/dirty inputs, avoids accidental duplicate fallback lanes, supports F skill alias, and blocks tampered slot/keyLabel XSS', () => {
    // null 入参不抛异常（默认回退至新手推荐铁壁 + 风翎/星火）
    const fromNull = buildHeroSelectViewModel(null as unknown as HeroSelectInput);
    expect(fromNull.mainHeroId).toBe('ironwall');
    expect(fromNull.companionHeroIds).toEqual(['windplume', 'starspark']);
    expect(fromNull.inspectedHeroId).toBe('ironwall');

    const emptyCov = analyzeSquadCoverage(null as unknown as HeroId[]);
    expect(emptyCov.coveredCount).toBe(0);
    expect(emptyCov.grade).toBe('warning');
    expect(emptyCov.warnings).toHaveLength(5);

    // 真实 3 人全脆皮组合触发双维缺失（3/5）
    const tripleCarry = analyzeSquadCoverage([
      'windplume',
      'starspark',
      'nightswallow',
    ]);
    expect(tripleCarry.coveredCount).toBe(3);
    expect(tripleCarry.grade).toBe('warning');
    expect(tripleCarry.missingDimensions.map((d) => d.id)).toEqual([
      'frontline',
      'sustain',
    ]);

    // 单侧分路缺失或非法时，兜底分路自动避开另一随从分路，避免无意制造双随从同路
    expect(
      sanitizeSquadSelection({
        companionLanes: ['right', 'invalid_lane'],
      }).companionLanes,
    ).toEqual(['right', 'left']);
    expect(
      sanitizeSquadSelection({
        companionLanes: ['invalid_lane', 'left'],
      }).companionLanes,
    ).toEqual(['right', 'left']);
    expect(
      sanitizeSquadSelection({
        companionLanes: ['mid', undefined],
      }).companionLanes,
    ).toEqual(['mid', 'right']);

    // assignHeroToSlot / setCompanionLane 遇到脏槽位或非法随从下标安全返回原编队
    const baseSel = sanitizeSquadSelection();
    expect(
      assignHeroToSlot(baseSel, 'tidebreaker', 'invalid_slot' as SquadSlot),
    ).toEqual(baseSel);
    expect(
      setCompanionLane(baseSel, 2 as unknown as CompanionIndex, 'mid'),
    ).toEqual(baseSel);
    expect(
      setCompanionLane(baseSel, -1 as unknown as CompanionIndex, 'mid'),
    ).toEqual(baseSel);

    // 'F' 别名映射到 W 技能槽，且展示键帽仍为 [F]
    const htmlF = renderInspectedDossierHtml(
      fromNull,
      'F' as unknown as InspectedSkillSlot,
      'details',
    );
    expect(htmlF).toContain('>[F] 玄甲壁垒<');
    expect(htmlF).toContain('role="tabpanel"');

    // 被篡改的 slot / keyLabel 不会注入未转义属性
    const xss = `" onclick="alert(1)"><script>x</script>`;
    const tamperedVm: HeroSelectViewModel = {
      ...fromNull,
      roster: fromNull.roster.map((card, i) =>
        i === 0 ? { ...card, assignedSlot: xss as unknown as SquadSlot } : card,
      ),
      inspectedHero: {
        ...fromNull.inspectedHero,
        assignedSlot: xss as unknown as SquadSlot,
        skills: fromNull.inspectedHero.skills.map((sk, i) =>
          i === 0
            ? { ...sk, keyLabel: xss as unknown as 'Q' }
            : sk,
        ),
      },
      squadMembers: [
        { ...fromNull.squadMembers[0], slot: xss as unknown as SquadSlot },
        fromNull.squadMembers[1],
        fromNull.squadMembers[2],
      ],
    };
    const tamperedMarkup = renderHeroSelectHtml(tamperedVm, 'Q');
    expect(tamperedMarkup).not.toContain('onclick="alert(1)"');
    expect(tamperedMarkup).not.toContain('<script>');
  });
});

/**
 * 轻量纯 Node DOM 桩（零第三方依赖），用于真机验证 mountHeroSelect 的
 * 点击委托、槽位互换、分路切换、预设切换、技能 Tab 键盘导航、焦点保持与 destroy 清理。
 */
class StubElement {
  readonly tagName: string;
  className = '';
  scrollTop = 0;
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  children: StubElement[] = [];
  parent: StubElement | null = null;
  private _innerHTML = '';
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();
  private readonly doc: StubDocument;
  focusVisible = false;

  readonly classList = {
    contains: (token: string): boolean => {
      return this.className.split(/\s+/).filter(Boolean).includes(token);
    },
    add: (...tokens: string[]): void => {
      const current = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const token of tokens) {
        if (token) current.add(token);
      }
      this.className = [...current].join(' ');
      this.attributes.class = this.className;
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      const next = this.className
        .split(/\s+/)
        .filter((t) => Boolean(t) && !drop.has(t));
      this.className = next.join(' ');
      this.attributes.class = this.className;
    },
    toggle: (token: string, force?: boolean): boolean => {
      const has = this.classList.contains(token);
      const shouldHave = force === undefined ? !has : Boolean(force);
      if (shouldHave) {
        this.classList.add(token);
      } else {
        this.classList.remove(token);
      }
      return shouldHave;
    },
  };

  constructor(tagName: string, doc: StubDocument) {
    this.tagName = tagName.toUpperCase();
    this.doc = doc;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    if (name === 'class') {
      this.className = value;
    } else if (name.startsWith('data-')) {
      const camelKey = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camelKey] = value;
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
    // 模拟浏览器：若当前聚焦节点位于将被替换的子树内，清空 activeElement
    if (this.doc.activeElement && this.contains(this.doc.activeElement) && this.doc.activeElement !== this) {
      this.doc.activeElement = null;
    }
    this._innerHTML = html;
    this.children = [];
    this.parseMarkupIntoChildren(html);
  }

  private parseMarkupIntoChildren(html: string): void {
    const tagRe = /<(\/?)(section|header|footer|aside|div|article|button)\b([^>]*)>/gi;
    const stack: StubElement[] = [this];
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
        const child = new StubElement(tag, this.doc);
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

  contains(node: StubElement | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    for (const child of this.children) {
      if (child.contains(node)) return true;
    }
    return false;
  }

  matches(selector: string): boolean {
    if (selector === ':focus-visible') {
      return this.focusVisible;
    }
    if (selector === '[data-action]') {
      return typeof this.dataset.action === 'string';
    }
    if (selector === '[data-testid]') {
      return typeof this.dataset.testid === 'string';
    }
    if (selector === '[role="tab"][data-action="inspect-skill"]') {
      return (
        this.attributes.role === 'tab' &&
        this.dataset.action === 'inspect-skill'
      );
    }
    const classMatch = /^\.([a-zA-Z0-9_-]+)$/.exec(selector);
    if (classMatch) {
      return this.classList.contains(classMatch[1]!);
    }
    const actionMatch = /^\[data-action="([^"]+)"\]$/.exec(selector);
    if (actionMatch) {
      return this.dataset.action === actionMatch[1];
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

  closest(selector: string): StubElement | null {
    let cursor: StubElement | null = this;
    while (cursor) {
      if (cursor.matches(selector)) {
        return cursor;
      }
      cursor = cursor.parent;
    }
    return null;
  }

  querySelector(selector: string): StubElement | null {
    for (const child of this.children) {
      if (child.matches(selector)) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested) {
        return nested;
      }
    }
    return null;
  }

  querySelectorAll(selector: string): StubElement[] {
    const found: StubElement[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) {
        found.push(child);
      }
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }

  focus(): void {
    this.doc.activeElement = this;
  }

  addEventListener(type: string, fn: (event: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (event: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    const handlers = this.listeners.get(type);
    if (!handlers) return;
    for (const fn of [...handlers]) {
      fn(event as unknown as Event);
    }
  }
}

class StubDocument {
  activeElement: StubElement | null = null;
  createElement(tag: string): StubElement {
    return new StubElement(tag, this);
  }
}

function withStubDom(run: (doc: StubDocument, container: StubElement) => void): void {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevEl = g.Element;
  const prevHtmlEl = g.HTMLElement;
  const doc = new StubDocument();
  g.document = doc;
  g.Element = StubElement;
  g.HTMLElement = StubElement;
  try {
    const container = doc.createElement('div');
    run(doc, container);
  } finally {
    g.document = prevDoc;
    g.Element = prevEl;
    g.HTMLElement = prevHtmlEl;
  }
}

describe('HeroSelect mountHeroSelect DOM interactions, keyboard focus & callbacks', () => {
  it('handles click delegation for inspect, swap, lane toggle, presets, skill tabs, confirm, no-op suppression, and destroy', () => {
    withStubDom((doc, container) => {
      const onConfirm = vi.fn();
      const onSelectionChange = vi.fn();
      const onInspectHero = vi.fn();
      const onApplyPreset = vi.fn();

      const handle = mountHeroSelect(container as unknown as HTMLElement, {
        onConfirm,
        onSelectionChange,
        onInspectHero,
        onApplyPreset,
      });

      const root = container.children[0]!;
      const clickByTestId = (testId: string): void => {
        const el = root.querySelector(`[data-testid="${testId}"]`);
        expect(el).not.toBeNull();
        root.dispatch('pointerdown', { target: el });
        root.dispatch('click', { target: el });
      };

      // 初始为新手推荐默认编队（铁壁主控 + 风翎/星火）且默认处于简洁概览态；重复点击已检视/已占槽按钮不触发多余回调
      expect(handle.getDossierMode()).toBe('overview');
      expect(root.querySelector('[data-testid="dossier-overview-panel"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="dossier-details-panel"]')).toBeNull();
      expect(
        root.querySelector('[data-role="roster"]')?.innerHTML,
      ).toContain('data-testid="beginner-recommended-badge-ironwall"');
      clickByTestId('inspect-hero-ironwall');
      clickByTestId('assign-ironwall-main');
      clickByTestId('lane-comp1-left');
      expect(onInspectHero).not.toHaveBeenCalled();
      expect(onSelectionChange).not.toHaveBeenCalled();

      // 点击名册检视夜燕 -> 更新右侧详情并触发 onInspectHero（仍保持简洁概览态）
      clickByTestId('inspect-hero-nightswallow');
      expect(handle.getViewModel().inspectedHeroId).toBe('nightswallow');
      expect(handle.getDossierMode()).toBe('overview');
      expect(onInspectHero).toHaveBeenCalledTimes(1);
      expect(onInspectHero).toHaveBeenLastCalledWith('nightswallow');

      // 点击概览里的 F (W 槽) 技能简介行（模拟键盘 Enter 触发）-> 展开「详细数据」定位至 W 槽且平滑交接焦点至 skill-tab-W
      const briefWBtn = root.querySelector('[data-testid="skill-brief-W"]')!;
      expect(briefWBtn).not.toBeNull();
      briefWBtn.focusVisible = true;
      briefWBtn.focus();
      root.dispatch('keydown', {
        target: briefWBtn,
        key: 'Enter',
        preventDefault: vi.fn(),
      });
      root.dispatch('click', { target: briefWBtn });
      expect(handle.getDossierMode()).toBe('details');
      expect(handle.getInspectedSkillSlot()).toBe('W');
      expect(doc.activeElement?.dataset.testid).toBe('skill-tab-W');
      clickByTestId('skill-tab-P');
      expect(handle.getInspectedSkillSlot()).toBe('P');

      // 点击「收起详细数据」折叠回简洁概览，再点击展开恢复详细数据
      clickByTestId('toggle-detailed-data');
      expect(handle.getDossierMode()).toBe('overview');
      expect(root.querySelector('[data-testid="dossier-overview-panel"]')).not.toBeNull();
      clickByTestId('toggle-detailed-data');
      expect(handle.getDossierMode()).toBe('details');

      // 在名册点击风翎「设为主控」-> 风翎与铁壁自动互换，不重复，重置技能 tab 至 Q
      clickByTestId('assign-windplume-main');
      expect(handle.getSelection()).toEqual({
        mainHeroId: 'windplume',
        companionHeroIds: ['ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
      });
      expect(handle.getInspectedSkillSlot()).toBe('Q');
      expect(onSelectionChange).toHaveBeenCalledTimes(1);

      // getSelection 返回独立副本，外部修改不污染内部状态
      const snap = handle.getSelection();
      (snap.companionLanes as unknown as LaneId[])[0] = 'mid';
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);

      // 调整随从 2 分路为左路（触发双随从同路提醒）
      clickByTestId('lane-comp2-left');
      expect(handle.getSelection().companionLanes).toEqual(['left', 'left']);
      expect(handle.getViewModel().hasDuplicateCompanionLane).toBe(true);
      expect(onSelectionChange).toHaveBeenCalledTimes(2);

      // 一键套用「双核游走斩首」预设
      clickByTestId('preset-dual_carry_roam');
      expect(handle.getSelection()).toEqual({
        mainHeroId: 'nightswallow',
        companionHeroIds: ['starspark', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
      });
      expect(handle.getViewModel().coverage.warnings[0]).toBe(
        '缺少前排承伤：建议随从编入铁壁、暮钟或断潮客',
      );
      expect(onApplyPreset).toHaveBeenCalledTimes(1);

      // 点击「确认编队 · 登垣出战」触发 onConfirm
      clickByTestId('hero-select-confirm');
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onConfirm).toHaveBeenLastCalledWith({
        mainHeroId: 'nightswallow',
        companionHeroIds: ['starspark', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
      });

      // 键盘焦点恢复：在底部随从卡片按 Enter 检视随从1（星火术士）后焦点不丢失
      const comp1FooterBtn = root.querySelector(
        '[data-testid="squad-inspect-companion1"]',
      )!;
      expect(comp1FooterBtn).not.toBeNull();
      comp1FooterBtn.focusVisible = true;
      comp1FooterBtn.focus();
      root.dispatch('keydown', {
        target: comp1FooterBtn,
        key: 'Enter',
        preventDefault: vi.fn(),
      });
      root.dispatch('click', { target: comp1FooterBtn });
      expect(handle.getViewModel().inspectedHeroId).toBe('starspark');
      expect(doc.activeElement?.dataset.testid).toBe(
        'squad-inspect-companion1',
      );

      // 技能 tablist 键盘 ArrowRight / ArrowLeft / Home / End 导航并同步移动焦点
      const tabQ = root.querySelector('[data-testid="skill-tab-Q"]')!;
      tabQ.focusVisible = true;
      tabQ.focus();
      const preventDefault = vi.fn();
      root.dispatch('keydown', {
        target: tabQ,
        key: 'ArrowRight',
        preventDefault,
      });
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(handle.getInspectedSkillSlot()).toBe('W');
      expect(doc.activeElement?.dataset.testid).toBe('skill-tab-W');

      const tabW = root.querySelector('[data-testid="skill-tab-W"]')!;
      root.dispatch('keydown', {
        target: tabW,
        key: 'End',
        preventDefault,
      });
      expect(handle.getInspectedSkillSlot()).toBe('R');
      expect(doc.activeElement?.dataset.testid).toBe('skill-tab-R');

      const tabR = root.querySelector('[data-testid="skill-tab-R"]')!;
      root.dispatch('keydown', {
        target: tabR,
        key: 'Home',
        preventDefault,
      });
      expect(handle.getInspectedSkillSlot()).toBe('P');
      expect(doc.activeElement?.dataset.testid).toBe('skill-tab-P');

      // destroy 后移除节点并忽略后续事件与 API 回调
      handle.destroy();
      expect(container.children).toHaveLength(0);
      handle.confirm();
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });
  });

  it('updates roster, footer, and skill tabs in-place with zero DOM churn and WAI-ARIA roving tabindex', () => {
    withStubDom((doc, container) => {
      const handle = mountHeroSelect(container as unknown as HTMLElement, {
        onConfirm: vi.fn(),
      });
      const root = container.children[0]!;

      // 默认进入简洁概览态；展开「详细数据」后验证 5 枚技能 Tab 与推荐出装零重建及 WAI-ARIA roving tabindex
      expect(handle.getDossierMode()).toBe('overview');
      handle.setDossierMode('details');
      expect(handle.getDossierMode()).toBe('details');

      // 初始 Q 技能 tab 为唯一 tabindex="0"，其余 P/W/E/R 均为 tabindex="-1"
      const tabRefs = {
        P: root.querySelector('[data-testid="skill-tab-P"]')!,
        Q: root.querySelector('[data-testid="skill-tab-Q"]')!,
        W: root.querySelector('[data-testid="skill-tab-W"]')!,
        E: root.querySelector('[data-testid="skill-tab-E"]')!,
        R: root.querySelector('[data-testid="skill-tab-R"]')!,
      };
      const firstRecItem = root.querySelector('[data-testid="rec-item-steadfast_treads"]')!;
      expect(tabRefs.Q.getAttribute('tabindex')).toBe('0');
      expect(tabRefs.Q.getAttribute('aria-selected')).toBe('true');
      for (const slot of ['P', 'W', 'E', 'R'] as const) {
        expect(tabRefs[slot].getAttribute('tabindex')).toBe('-1');
        expect(tabRefs[slot].getAttribute('aria-selected')).toBe('false');
      }

      // 模拟技能详情框已向下滚动，切换技能 tab 时仅替换 skill-detail-host，不重刷 5 个 tab 与 4 件推荐装节点
      const initialPanel = root.querySelector('[data-testid="skill-detail-panel"]')!;
      initialPanel.scrollTop = 48;

      tabRefs.Q.focusVisible = true;
      tabRefs.Q.focus();
      root.dispatch('keydown', {
        target: tabRefs.Q,
        key: 'ArrowRight',
        preventDefault: vi.fn(),
      });
      expect(handle.getInspectedSkillSlot()).toBe('W');
      // 同一 DOM 节点引用零重建
      expect(root.querySelector('[data-testid="skill-tab-P"]')).toBe(tabRefs.P);
      expect(root.querySelector('[data-testid="skill-tab-Q"]')).toBe(tabRefs.Q);
      expect(root.querySelector('[data-testid="skill-tab-W"]')).toBe(tabRefs.W);
      expect(root.querySelector('[data-testid="skill-tab-E"]')).toBe(tabRefs.E);
      expect(root.querySelector('[data-testid="skill-tab-R"]')).toBe(tabRefs.R);
      expect(root.querySelector('[data-testid="rec-item-steadfast_treads"]')).toBe(
        firstRecItem,
      );
      // roving tabindex / aria-selected / active class 就地同步
      expect(tabRefs.W.getAttribute('tabindex')).toBe('0');
      expect(tabRefs.W.getAttribute('aria-selected')).toBe('true');
      expect(tabRefs.W.classList.contains('bl-hs-skill-tab--active')).toBe(true);
      expect(tabRefs.Q.getAttribute('tabindex')).toBe('-1');
      expect(tabRefs.Q.getAttribute('aria-selected')).toBe('false');
      expect(tabRefs.Q.classList.contains('bl-hs-skill-tab--active')).toBe(false);
      expect(doc.activeElement).toBe(tabRefs.W);

      const updatedPanels = root.querySelectorAll('[data-testid="skill-detail-panel"]');
      expect(updatedPanels).toHaveLength(1);
      expect(updatedPanels[0]!.scrollTop).toBe(0);
      expect(updatedPanels[0]!.attributes['aria-labelledby']).toBe('bl-hs-tab-W');

      // 捕获名册 6 张卡片与底部 3 张出征卡节点引用：切换检视英雄（铁壁 -> 风翎）时名册与底部零 innerHTML 重建
      const iwCard = root.querySelector('[data-testid="hero-card-ironwall"]')!;
      const wpCard = root.querySelector('[data-testid="hero-card-windplume"]')!;
      const iwInspectBtn = root.querySelector('[data-testid="inspect-hero-ironwall"]')!;
      const wpInspectBtn = root.querySelector('[data-testid="inspect-hero-windplume"]')!;
      const mainFooterCard = root.querySelector('[data-testid="squad-slot-main"]')!;
      const comp1FooterCard = root.querySelector('[data-testid="squad-slot-companion1"]')!;

      expect(iwCard.classList.contains('bl-hs-card--inspected')).toBe(true);
      expect(wpCard.classList.contains('bl-hs-card--inspected')).toBe(false);
      expect(mainFooterCard.classList.contains('bl-hs-member-card--inspected')).toBe(true);
      expect(comp1FooterCard.classList.contains('bl-hs-member-card--inspected')).toBe(false);

      wpInspectBtn.focusVisible = true;
      wpInspectBtn.focus();
      root.dispatch('click', { target: wpInspectBtn });

      expect(handle.getViewModel().inspectedHeroId).toBe('windplume');
      expect(handle.getInspectedSkillSlot()).toBe('Q');
      // 名册与底部均保持原 DOM 节点引用不变
      expect(root.querySelector('[data-testid="hero-card-ironwall"]')).toBe(iwCard);
      expect(root.querySelector('[data-testid="hero-card-windplume"]')).toBe(wpCard);
      expect(root.querySelector('[data-testid="inspect-hero-windplume"]')).toBe(wpInspectBtn);
      expect(root.querySelector('[data-testid="squad-slot-main"]')).toBe(mainFooterCard);
      expect(root.querySelector('[data-testid="squad-slot-companion1"]')).toBe(comp1FooterCard);
      // 聚焦态与 aria-pressed / 高亮类就地翻转
      expect(iwCard.classList.contains('bl-hs-card--inspected')).toBe(false);
      expect(iwInspectBtn.getAttribute('aria-pressed')).toBe('false');
      expect(wpCard.classList.contains('bl-hs-card--inspected')).toBe(true);
      expect(wpInspectBtn.getAttribute('aria-pressed')).toBe('true');
      expect(mainFooterCard.classList.contains('bl-hs-member-card--inspected')).toBe(false);
      expect(comp1FooterCard.classList.contains('bl-hs-member-card--inspected')).toBe(true);
      expect(doc.activeElement).toBe(wpInspectBtn);

      // 切换至未上阵英雄（夜燕）时底部 3 卡均取消 inspected 高亮
      handle.inspectHero('nightswallow');
      expect(mainFooterCard.classList.contains('bl-hs-member-card--inspected')).toBe(false);
      expect(comp1FooterCard.classList.contains('bl-hs-member-card--inspected')).toBe(false);

      // 直接验证 renderSkillDetailHtml 独立导出契约
      const detailHtml = renderSkillDetailHtml(
        handle.getViewModel().inspectedHero,
        'R',
      );
      expect(detailHtml).toContain('>[R] 孤燕绝影<');
      expect(detailHtml).toContain('18%/24%');

      handle.destroy();
    });
  });

  it('[Audit-6c] labels targetType=self skills as self-radius or self-buff instead of misleading 射程 XXX', () => {
    // 铁壁 W/E/R、断潮客 W、夜燕 E -> 自身范围 XXX；风翎 E -> 自身强化；灯语者 R -> 全图友军 · 塔圈 420
    const iwVm = buildHeroSelectViewModel({ inspectedHeroId: 'ironwall' });
    expect(iwVm.inspectedHero.skills.find((s) => s.slot === 'W')!.rangeLabel).toBe('自身范围 260');
    expect(iwVm.inspectedHero.skills.find((s) => s.slot === 'E')!.rangeLabel).toBe('自身范围 220');
    expect(iwVm.inspectedHero.skills.find((s) => s.slot === 'R')!.rangeLabel).toBe('自身范围 300');
    expect(iwVm.inspectedHero.skills.find((s) => s.slot === 'Q')!.rangeLabel).toBe('射程 260');

    const tbVm = buildHeroSelectViewModel({ inspectedHeroId: 'tidebreaker' });
    expect(tbVm.inspectedHero.skills.find((s) => s.slot === 'W')!.rangeLabel).toBe('自身范围 190');

    const nsVm = buildHeroSelectViewModel({ inspectedHeroId: 'nightswallow' });
    expect(nsVm.inspectedHero.skills.find((s) => s.slot === 'E')!.rangeLabel).toBe('自身范围 180');

    const wpVm = buildHeroSelectViewModel({ inspectedHeroId: 'windplume' });
    expect(wpVm.inspectedHero.skills.find((s) => s.slot === 'E')!.rangeLabel).toBe('自身强化');
    expect(renderSkillDetailHtml(wpVm.inspectedHero, 'E')).toContain('自身强化');
    expect(renderSkillDetailHtml(wpVm.inspectedHero, 'E')).not.toContain('射程 315');

    const lkVm = buildHeroSelectViewModel({ inspectedHeroId: 'lanternkeeper' });
    expect(lkVm.inspectedHero.skills.find((s) => s.slot === 'R')!.rangeLabel).toBe(
      '全图友军 · 塔圈 420',
    );

    const dbVm = buildHeroSelectViewModel({ inspectedHeroId: 'duskbell' });
    expect(dbVm.inspectedHero.skills.find((s) => s.slot === 'W')!.rangeLabel).toBe('自身范围 260');
    const fullHtml = renderHeroSelectHtml(dbVm);
    expect(fullHtml).toContain('aria-label="8 名英雄名册"');
    // 8 人偶数名册刚好铺满 2×4 网格，自动隐藏补位新手指引卡；奇数 7 人时仍保留补位指引卡
    expect(fullHtml).not.toContain('data-testid="roster-beginner-tip"');
    const oddRosterHtml = renderHeroSelectHtml({
      ...dbVm,
      roster: dbVm.roster.slice(0, 7),
    });
    expect(oddRosterHtml).toContain('data-testid="roster-beginner-tip"');

    // 套用暮钟推荐搭配后顶栏同样点亮「新手推荐编队」
    const dbPairingSelection = applyHeroRecommendedPairing('duskbell');
    expect(dbPairingSelection).not.toBeNull();
    const dbSquadVm = buildHeroSelectViewModel(dbPairingSelection!);
    expect(renderHeroSelectHeaderHtml(dbSquadVm)).toContain('新手推荐编队');
  });

  it('surfaces one-line role positioning, 1-5 star difficulty ratings, and one-click per-hero recommended pairings', () => {
    // 难度星级边界消毒与文案映射
    expect(formatDifficultyStars(1)).toEqual({
      level: 1,
      filled: 1,
      empty: 4,
      starsText: '★☆☆☆☆',
      label: HERO_DIFFICULTY_LABELS[1],
    });
    expect(formatDifficultyStars(5)).toEqual({
      level: 5,
      filled: 5,
      empty: 0,
      starsText: '★★★★★',
      label: HERO_DIFFICULTY_LABELS[5],
    });
    expect(formatDifficultyStars(0).level).toBe(1);
    expect(formatDifficultyStars(99).level).toBe(5);
    expect(formatDifficultyStars(Number.NaN).level).toBe(3);

    // 全部 8 名英雄：一句话定位、1~5 星难度与推荐搭配均完整渲染且互不重复
    for (const hero of HERO_LIST) {
      const pairingSel = applyHeroRecommendedPairing(hero.id);
      expect(pairingSel).not.toBeNull();
      expect(pairingSel!.mainHeroId).toBe(hero.id);
      expect(new Set([pairingSel!.mainHeroId, ...pairingSel!.companionHeroIds]).size).toBe(3);

      const vm = buildHeroSelectViewModel({
        ...pairingSel!,
        inspectedHeroId: hero.id,
      });
      expect(vm.inspectedHero.oneLineRole).toBe(hero.oneLineRole);
      expect(vm.inspectedHero.difficulty).toBe(hero.difficulty);
      expect(vm.inspectedHero.difficultyStars).toHaveLength(5);
      expect(vm.inspectedHero.recommendedPairing.isActiveInSquad).toBe(true);
      expect(vm.inspectedHero.recommendedPairing.synergyReason).toBe(
        hero.recommendedPairing.synergyReason,
      );

      // 随从 1/2 对调（保持相同英雄与相同分路）同样识别为已套用推荐搭配
      const swappedVm = buildHeroSelectViewModel({
        mainHeroId: pairingSel!.mainHeroId,
        companionHeroIds: [
          pairingSel!.companionHeroIds[1],
          pairingSel!.companionHeroIds[0],
        ],
        companionLanes: [
          pairingSel!.companionLanes[1],
          pairingSel!.companionLanes[0],
        ],
        inspectedHeroId: hero.id,
      });
      expect(swappedVm.inspectedHero.recommendedPairing.isActiveInSquad).toBe(true);

      const html = renderHeroSelectHtml(vm, 'Q');
      expect(html).toContain('data-testid="pick-flow-steps"');
      expect(html).toContain(`data-testid="hero-difficulty-${hero.id}"`);
      expect(html).toContain(`data-testid="hero-oneliner-${hero.id}"`);
      expect(html).toContain(`data-testid="hero-card-pairing-${hero.id}"`);
      expect(html).toContain('data-testid="dossier-difficulty"');
      expect(html).toContain('data-testid="dossier-oneliner"');
      expect(html).toContain('data-testid="dossier-recommended-pairing"');
      expect(html).toContain(hero.oneLineRole);
      expect(html).toContain(hero.recommendedPairing.synergyReason);
    }

    // 非法 / 原型链英雄 ID 安全返回 null
    expect(applyHeroRecommendedPairing('__proto__')).toBeNull();
    expect(applyHeroRecommendedPairing('unknown_hero')).toBeNull();

    // DOM 实机交互：点推荐搭档筹码跳检视，点「一键套用搭配」应用星火术士推荐组合
    withStubDom((_doc, container) => {
      const onSelectionChange = vi.fn();
      const onInspectHero = vi.fn();
      const handle = mountHeroSelect(container as unknown as HTMLElement, {
        onConfirm: vi.fn(),
        onSelectionChange,
        onInspectHero,
      });
      const root = container.children[0]!;
      const clickByTestId = (testId: string): void => {
        const el = root.querySelector(`[data-testid="${testId}"]`);
        expect(el).not.toBeNull();
        root.dispatch('pointerdown', { target: el });
        root.dispatch('click', { target: el });
      };

      // 默认铁壁（1★ 新手推荐）配风翎+星火，推荐搭配默认已激活
      expect(handle.getViewModel().inspectedHeroId).toBe('ironwall');
      expect(handle.getViewModel().inspectedHero.isBeginnerRecommended).toBe(true);
      expect(handle.getViewModel().inspectedHero.recommendedPairing.isActiveInSquad).toBe(true);
      expect(
        root.querySelector('[data-testid="apply-hero-pairing"]')?.getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        root.querySelector('[data-role="dossier"]')?.innerHTML,
      ).toContain('data-testid="dossier-beginner-badge"');

      // 点击推荐搭配里的「星火术士」筹码 -> 切去检视星火术士
      clickByTestId('pairing-chip-starspark');
      expect(handle.getViewModel().inspectedHeroId).toBe('starspark');
      expect(onInspectHero).toHaveBeenLastCalledWith('starspark');
      expect(
        handle.getViewModel().inspectedHero.recommendedPairing.isActiveInSquad,
      ).toBe(false);

      // 点击「一键套用搭配」-> 立即切换为 星火术士主控 + 铁壁(左路) + 灯语者(右路)
      clickByTestId('apply-hero-pairing');
      expect(handle.getSelection()).toEqual({
        mainHeroId: 'starspark',
        companionHeroIds: ['ironwall', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
      });
      expect(
        handle.getViewModel().inspectedHero.recommendedPairing.isActiveInSquad,
      ).toBe(true);
      expect(onSelectionChange).toHaveBeenCalledTimes(1);

      // Handle API 直接套用断潮客推荐搭配 -> 自动匹配 fortress_sustain 预设
      handle.applyRecommendedPairing('tidebreaker');
      expect(handle.getSelection()).toEqual({
        mainHeroId: 'tidebreaker',
        companionHeroIds: ['ironwall', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
      });
      expect(handle.getViewModel().activePresetId).toBe('fortress_sustain');

      // 非法 heroId 调用 applyRecommendedPairing 应安全无操作，不篡改当前编队
      handle.applyRecommendedPairing('__proto__' as unknown as HeroId);
      expect(handle.getSelection().mainHeroId).toBe('tidebreaker');

      handle.destroy();
    });
  });

  it('[P2-10] supports activeLanes and dynamic setActiveLanes with twin-wing normalization and full 3-lane backward compatibility', () => {
    // 1. 默认三路零改动，空数组或全非法值回退至三路，乱序重复输入自动去重并按左/中/右规范排序
    const defaultVm = buildHeroSelectViewModel();
    expect(defaultVm.activeLanes).toEqual(['left', 'mid', 'right']);
    expect(buildHeroSelectViewModel({ activeLanes: [] }).activeLanes).toEqual([
      'left',
      'mid',
      'right',
    ]);
    expect(
      buildHeroSelectViewModel({
        activeLanes: ['top', '__proto__', null, undefined] as unknown as LaneId[],
      }).activeLanes,
    ).toEqual(['left', 'mid', 'right']);
    expect(
      buildHeroSelectViewModel({
        activeLanes: ['right', 'left', 'right', 'invalid'] as unknown as LaneId[],
      }).activeLanes,
    ).toEqual(['left', 'right']);

    // 2. 双翼星坛 ['left', 'right'] 分路自动归一化：优先补位到另一随从未占用的那一翼
    expect(
      buildHeroSelectViewModel({
        companionLanes: ['mid', 'right'],
        activeLanes: ['left', 'right'],
      }).companionLanes,
    ).toEqual(['left', 'right']);
    expect(
      buildHeroSelectViewModel({
        companionLanes: ['left', 'mid'],
        activeLanes: ['left', 'right'],
      }).companionLanes,
    ).toEqual(['left', 'right']);
    expect(
      buildHeroSelectViewModel({
        companionLanes: ['mid', 'left'],
        activeLanes: ['left', 'right'],
      }).companionLanes,
    ).toEqual(['right', 'left']);
    expect(
      buildHeroSelectViewModel({
        companionLanes: ['right', 'mid'],
        activeLanes: ['left', 'right'],
      }).companionLanes,
    ).toEqual(['right', 'left']);
    expect(
      buildHeroSelectViewModel({
        companionLanes: ['mid', 'mid'],
        activeLanes: ['left', 'right'],
      }).companionLanes,
    ).toEqual(['left', 'right']);

    // 双翼模式下显式双随从同路保留选择，并给出精准的另一翼提醒（非「其余两路」）
    const twinSameLaneVm = buildHeroSelectViewModel({
      companionLanes: ['left', 'left'],
      activeLanes: ['left', 'right'],
    });
    expect(twinSameLaneVm.companionLanes).toEqual(['left', 'left']);
    expect(twinSameLaneVm.hasDuplicateCompanionLane).toBe(true);
    expect(twinSameLaneVm.laneDeployNote).toContain('双随从同守左路');
    expect(twinSameLaneVm.laneDeployNote).toContain('右路需主控留意');
    expect(twinSameLaneVm.laneDeployNote).not.toContain('其余两路');

    // 单路边界 ['mid']：全部随从归一化到 'mid'，仅渲染中路按钮，且无多余重复路告警
    const singleMidVm = buildHeroSelectViewModel({
      companionLanes: ['left', 'right'],
      activeLanes: ['mid'],
    });
    expect(singleMidVm.activeLanes).toEqual(['mid']);
    expect(singleMidVm.companionLanes).toEqual(['mid', 'mid']);
    expect(singleMidVm.hasDuplicateCompanionLane).toBe(false);
    const singleMidFooter = renderSquadFooterHtml(singleMidVm);
    expect(singleMidFooter).toContain('data-testid="lane-comp1-mid"');
    expect(singleMidFooter).toContain('data-testid="lane-comp2-mid"');
    expect(singleMidFooter).not.toContain('data-testid="lane-comp1-left"');
    expect(singleMidFooter).not.toContain('data-testid="lane-comp2-right"');

    // 3. 初始化传 activeLanes: ['left', 'right'] 隐藏中路按钮并自动归一化 ['mid', 'right'] -> ['left', 'right']
    withStubDom((_doc, container) => {
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm: vi.fn() },
        {
          companionLanes: ['mid', 'right'],
          activeLanes: ['left', 'right'],
        },
      );
      const root = container.children[0]!;

      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);
      expect(handle.getViewModel().activeLanes).toEqual(['left', 'right']);
      expect(root.querySelector('[data-testid="lane-comp1-left"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp1-right"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-left"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-right"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-mid"]')).toBeNull();

      // 双翼模式下强制调用 setCompanionLane(_, 'mid') 被安全拒绝
      handle.setCompanionLane(0, 'mid');
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);

      // 双翼模式下检视/换将/切换全部推荐预设与推荐搭配，均不产生 'mid' 且不重新渲染中路按钮
      handle.inspectHero('windplume');
      handle.assignHero('tidebreaker', 'main');
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();

      for (const preset of SQUAD_PRESETS) {
        const presetBtn = root.querySelector(`[data-testid="preset-${preset.id}"]`);
        expect(presetBtn).not.toBeNull();
        root.dispatch('click', { target: presetBtn });
        const sel = handle.getSelection();
        expect(sel.companionLanes).not.toContain('mid');
        expect(sel.companionLanes).toEqual(['left', 'right']);
        expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();
        expect(root.querySelector('[data-testid="lane-comp2-mid"]')).toBeNull();
      }

      handle.applyRecommendedPairing('duskbell');
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();

      handle.destroy();
    });

    // 4. 动态 setActiveLanes：三路 -> 双翼（归一化 + 回调 + 隐藏中路）-> 切回三路（恢复 3 按钮不报错）
    withStubDom((_doc, container) => {
      const onSelectionChange = vi.fn();
      const handle = mountHeroSelect(container as unknown as HTMLElement, {
        onConfirm: vi.fn(),
        onSelectionChange,
      });
      const root = container.children[0]!;

      // 默认三路：3 按钮全部可见
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-mid"]')).not.toBeNull();

      // 未改分路（保持 ['left', 'right']）直接切双翼：缓存键刷新，中路按钮立刻消失且不误触发 onSelectionChange
      handle.setActiveLanes(['left', 'right']);
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-mid"]')).toBeNull();
      expect(onSelectionChange).not.toHaveBeenCalled();

      // 切回三路：恢复 3 按钮且不误触发 onSelectionChange
      handle.setActiveLanes(['left', 'mid', 'right']);
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-mid"]')).not.toBeNull();
      expect(onSelectionChange).not.toHaveBeenCalled();

      // 玩家将随从 1 切到中路 -> ['mid', 'right']
      const comp1MidBtn = root.querySelector('[data-testid="lane-comp1-mid"]')!;
      root.dispatch('click', { target: comp1MidBtn });
      expect(handle.getSelection().companionLanes).toEqual(['mid', 'right']);
      expect(onSelectionChange).toHaveBeenCalledTimes(1);

      // 此时切换地图到双翼星坛 ['left', 'right']：随从 1 自动归一化至 'left'，触发 onSelectionChange，隐藏中路按钮
      handle.setActiveLanes(['left', 'right']);
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);
      expect(onSelectionChange).toHaveBeenCalledTimes(2);
      expect(onSelectionChange.mock.calls[1]?.[0].companionLanes).toEqual([
        'left',
        'right',
      ]);
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();
      expect(root.querySelector('[data-testid="lane-comp2-mid"]')).toBeNull();
      expect(
        root.querySelector('[data-testid="lane-comp1-left"]')?.getAttribute('aria-pressed'),
      ).toBe('true');

      // 切换到单路 ['mid'] -> 双随从均归一化到 ['mid', 'mid'] 并触发 onSelectionChange
      handle.setActiveLanes(['mid']);
      expect(handle.getSelection().companionLanes).toEqual(['mid', 'mid']);
      expect(onSelectionChange).toHaveBeenCalledTimes(3);
      expect(root.querySelector('[data-testid="lane-comp1-left"]')).toBeNull();
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).not.toBeNull();

      // 单路下切换预设也不会产生非法分路
      handle.applyPreset('balanced_lanes');
      expect(handle.getSelection().companionLanes).toEqual(['mid', 'mid']);

      // 切回三路 -> 3 个分路按钮完整恢复且可正常点击
      handle.setActiveLanes(['left', 'mid', 'right']);
      expect(root.querySelector('[data-testid="lane-comp1-left"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="lane-comp1-right"]')).not.toBeNull();
      root.dispatch('click', {
        target: root.querySelector('[data-testid="lane-comp2-right"]')!,
      });
      expect(handle.getSelection().companionLanes).toEqual(['mid', 'right']);

      // destroy 后调用 setActiveLanes 安全无副作用
      handle.destroy();
      expect(() => handle.setActiveLanes(['left', 'right'])).not.toThrow();
    });
  });

  it('[P2-10 edge cases] preserves keyboard focus when active lane disappears, aligns vm.presets with activeLanes, and heals stale lanes on setActiveLanes / assignHero', () => {
    // 1. vm.presets 在单路 / 左中双路下不含非活跃分路；三路与双翼保持 SQUAD_PRESETS 引用
    expect(buildHeroSelectViewModel().presets).toBe(SQUAD_PRESETS);
    expect(buildHeroSelectViewModel({ activeLanes: ['left', 'right'] }).presets).toBe(
      SQUAD_PRESETS,
    );
    const singleMidPresets = buildHeroSelectViewModel({ activeLanes: ['mid'] }).presets;
    for (const preset of singleMidPresets) {
      expect(preset.companionLanes).toEqual(['mid', 'mid']);
    }
    const leftMidPresets = buildHeroSelectViewModel({
      activeLanes: ['left', 'mid'],
    }).presets;
    for (const preset of leftMidPresets) {
      expect(preset.companionLanes).toEqual(['left', 'mid']);
    }

    // 2. assignHeroToSlot 支持可选 activeLanes，不残留非活跃分路
    const reassignedTwin = assignHeroToSlot(
      {
        mainHeroId: 'ironwall',
        companionHeroIds: ['windplume', 'starspark'],
        companionLanes: ['mid', 'right'],
      },
      'duskbell',
      'main',
      ['left', 'right'],
    );
    expect(reassignedTwin.mainHeroId).toBe('duskbell');
    expect(reassignedTwin.companionLanes).toEqual(['left', 'right']);

    // 3. 键盘焦点落在将被隐藏的 lane-comp1-mid 按钮上时，切双翼应平滑回落到合法激活分路按钮而不丢失焦点；
    //    若焦点在组件外部（如 HeroSelectScene 的地图切换按钮），不得窃取焦点。
    withStubDom((doc, container) => {
      const onSelectionChange = vi.fn();
      const handle = mountHeroSelect(container as unknown as HTMLElement, {
        onConfirm: vi.fn(),
        onSelectionChange,
      });
      const root = container.children[0]!;

      // 场景 A：companionLanes 已为 ['left', 'right']，但键盘焦点停在 lane-comp1-mid
      const midBtn = root.querySelector('[data-testid="lane-comp1-mid"]')!;
      expect(midBtn).not.toBeNull();
      midBtn.focusVisible = true;
      midBtn.focus();
      root.dispatch('keydown', { target: midBtn, key: 'Tab', preventDefault: vi.fn() });
      handle.setActiveLanes(['left', 'right']);
      expect(root.querySelector('[data-testid="lane-comp1-mid"]')).toBeNull();
      expect(doc.activeElement?.dataset.testid).toBe('lane-comp1-left');

      // 切回三路 -> 将随从1切至中路并保持焦点在 lane-comp1-mid -> 再切双翼：归一化 + 焦点落至 lane-comp1-left + 名册徽章同步
      handle.setActiveLanes(['left', 'mid', 'right']);
      handle.setCompanionLane(0, 'mid');
      expect(
        root.querySelector('[data-testid="hero-slot-badge-windplume"]')?.innerHTML ??
          root.querySelector('[data-role="roster"]')?.innerHTML,
      ).toContain('随从1·中路');
      const comp1MidAgain = root.querySelector('[data-testid="lane-comp1-mid"]')!;
      comp1MidAgain.focusVisible = true;
      comp1MidAgain.focus();
      root.dispatch('keydown', { target: comp1MidAgain, key: 'Tab', preventDefault: vi.fn() });
      handle.setActiveLanes(['left', 'right']);
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);
      expect(doc.activeElement?.dataset.testid).toBe('lane-comp1-left');
      expect(root.querySelector('[data-role="roster"]')?.innerHTML).toContain('随从1·左路');

      // 场景 B：焦点位于组件外部的地图切换按钮时，setActiveLanes 不应抢占焦点
      const externalMapBtn = doc.createElement('button');
      externalMapBtn.setAttribute('data-testid', 'map-btn-three_lane');
      externalMapBtn.focusVisible = true;
      externalMapBtn.focus();
      handle.setActiveLanes(['left', 'mid', 'right']);
      expect(doc.activeElement).toBe(externalMapBtn);

      // 场景 C：双随从同守左路 ['left', 'left'] 从三路切双翼：不误触发 onSelectionChange，但顶栏与底栏文案从「其余两路」刷新为「右路」
      handle.setCompanionLane(1, 'left');
      expect(handle.getSelection().companionLanes).toEqual(['left', 'left']);
      const callsBeforeTwin = onSelectionChange.mock.calls.length;
      handle.setActiveLanes(['left', 'right']);
      expect(onSelectionChange).toHaveBeenCalledTimes(callsBeforeTwin);
      expect(root.querySelector('[data-role="header"]')?.innerHTML).toContain('右路需主控留意');
      expect(root.querySelector('[data-role="footer"]')?.innerHTML).toContain('右路需主控留意');
      expect(root.querySelector('[data-role="header"]')?.innerHTML).not.toContain('其余两路');

      // 场景 D：切单路 ['mid'] 时右侧推荐搭档筹码标签同步显示「中路」；传空数组回退三路；外部篡改原数组不污染内部状态
      handle.setActiveLanes(['mid']);
      expect(root.querySelector('[data-role="dossier"]')?.innerHTML).toContain('中路·');
      const callerArr: LaneId[] = ['left', 'right'];
      handle.setActiveLanes(callerArr);
      callerArr.push('mid');
      expect(handle.getViewModel().activeLanes).toEqual(['left', 'right']);
      handle.setActiveLanes([]);
      expect(handle.getViewModel().activeLanes).toEqual(['left', 'mid', 'right']);

      // 场景 E：受控 update(vm) 写入脏分路 ['mid', 'right']（而 activeLanes 为 ['left', 'right']）后，
      //         setActiveLanes(['left', 'right']) 与 assignHero 均能自愈至 ['left', 'right'] 并通知 onSelectionChange
      const baseThreeLane = buildHeroSelectViewModel({
        companionLanes: ['mid', 'right'],
        activeLanes: ['left', 'mid', 'right'],
      });
      const staleTwinVm: HeroSelectViewModel = {
        ...baseThreeLane,
        activeLanes: ['left', 'right'],
      };
      handle.update(staleTwinVm);
      const callsBeforeHeal = onSelectionChange.mock.calls.length;
      handle.setActiveLanes(['left', 'right']);
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);
      expect(onSelectionChange).toHaveBeenCalledTimes(callsBeforeHeal + 1);

      handle.update(staleTwinVm);
      const callsBeforeAssignHeal = onSelectionChange.mock.calls.length;
      handle.assignHero('ironwall', 'main');
      expect(handle.getSelection().companionLanes).toEqual(['left', 'right']);
      expect(onSelectionChange).toHaveBeenCalledTimes(callsBeforeAssignHeal + 1);

      handle.destroy();
    });
  });

  it('[Slice B] eliminates 3-lane wording in twin-wing mode while preserving SQUAD_PRESETS reference, keeps pairing-chip keyboard focus, includes duskbell in missingHints, and routes all dossier mode switches through onDossierModeChange', () => {
    // 1. P1-1：双翼模式满职责摘要与预设展示文案切换，且严守 vm.presets === SQUAD_PRESETS 引用契约
    const fullSquad: readonly HeroId[] = ['windplume', 'ironwall', 'starspark'];
    expect(analyzeSquadCoverage(fullSquad).summaryText).toBe(
      '五维职责完备 · 三路守垣攻守均衡',
    );
    expect(
      analyzeSquadCoverage(fullSquad, ['left', 'mid', 'right']).summaryText,
    ).toBe('五维职责完备 · 三路守垣攻守均衡');
    expect(analyzeSquadCoverage(fullSquad, ['left', 'right']).summaryText).toBe(
      '五维职责完备 · 双翼争坛攻守均衡',
    );
    expect(analyzeSquadCoverage(fullSquad, ['right', 'left']).summaryText).toBe(
      '五维职责完备 · 双翼争坛攻守均衡',
    );
    expect(analyzeSquadCoverage(fullSquad, ['mid']).summaryText).toBe(
      '五维职责完备 · 三路守垣攻守均衡',
    );

    const balancedPreset = SQUAD_PRESETS[0]!;
    expect(resolvePresetDisplayName(balancedPreset, ['left', 'mid', 'right'])).toBe(
      '稳健三路守线',
    );
    expect(resolvePresetDisplayName(balancedPreset, ['left', 'right'])).toBe(
      '稳健双翼守线',
    );
    expect(resolvePresetDisplayName(SQUAD_PRESETS[1]!, ['left', 'right'])).toBe(
      '高压护塔持久',
    );

    const twinBalancedVm = buildHeroSelectViewModel({
      mainHeroId: 'windplume',
      companionHeroIds: ['ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      activeLanes: ['left', 'right'],
    });
    expect(twinBalancedVm.presets).toBe(SQUAD_PRESETS);
    expect(SQUAD_PRESETS[0]!.id).toBe('balanced_lanes');
    expect(SQUAD_PRESETS[0]!.name).toBe('稳健三路守线');
    expect(twinBalancedVm.activePresetId).toBe('balanced_lanes');
    expect(twinBalancedVm.coverage.summaryText).toBe(
      '五维职责完备 · 双翼争坛攻守均衡',
    );
    const twinHeaderHtml = renderHeroSelectHeaderHtml(twinBalancedVm);
    const twinFooterHtml = renderSquadFooterHtml(twinBalancedVm);
    expect(twinHeaderHtml).toContain('预设：稳健双翼守线');
    expect(twinHeaderHtml).not.toContain('稳健三路守线');
    expect(twinFooterHtml).toContain('data-testid="preset-balanced_lanes"');
    expect(twinFooterHtml).toContain('>稳健双翼守线</button>');
    expect(twinFooterHtml).not.toContain('稳健三路守线');
    expect(twinFooterHtml).toContain('五维职责完备 · 双翼争坛攻守均衡');
    expect(twinFooterHtml).not.toContain('三路守垣');

    // 2. P2-2a：frontline / control / sustain 三处 missingHint 均包含「暮钟」，dps / waveclear / control 三处 missingHint 均包含「织路师」
    const dimById = new Map(COVERAGE_DIMENSIONS.map((d) => [d.id, d]));
    expect(dimById.get('frontline')?.missingHint).toContain('暮钟');
    expect(dimById.get('control')?.missingHint).toContain('暮钟');
    expect(dimById.get('sustain')?.missingHint).toContain('暮钟');
    expect(dimById.get('dps')?.missingHint).toContain('织路师');
    expect(dimById.get('waveclear')?.missingHint).toContain('织路师');
    expect(dimById.get('control')?.missingHint).toContain('织路师');

    const duskbellCov = analyzeSquadCoverage(['duskbell']);
    expect(
      duskbellCov.dimensions.filter((d) => d.covered).map((d) => d.id),
    ).toEqual(['frontline', 'control', 'sustain']);

    const noFrontlineCov = analyzeSquadCoverage([
      'nightswallow',
      'starspark',
      'lanternkeeper',
    ]);
    expect(noFrontlineCov.warnings[0]).toContain('暮钟');
    const noControlAndSustainCov = analyzeSquadCoverage([
      'windplume',
      'tidebreaker',
    ]);
    expect(
      noControlAndSustainCov.missingDimensions.find((d) => d.id === 'control')
        ?.missingHint,
    ).toContain('暮钟');
    expect(
      noControlAndSustainCov.missingDimensions.find((d) => d.id === 'sustain')
        ?.missingHint,
    ).toContain('暮钟');

    // 3. DOM 实机：动态 setActiveLanes 三路↔双翼实时切换顶/底栏文案与名册缓存键刷新，
    //    键盘激活 pairing-chip-* 焦点平滑落至目标英雄名册可聚焦按钮，
    //    以及点击技能概览行/切换详情按钮统一触发 onDossierModeChange
    withStubDom((doc, container) => {
      const onDossierModeChange = vi.fn();
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        {
          onConfirm: vi.fn(),
          onDossierModeChange,
        },
        {
          mainHeroId: 'windplume',
          companionHeroIds: ['ironwall', 'starspark'],
          companionLanes: ['left', 'right'],
          activeLanes: ['left', 'mid', 'right'],
        },
      );
      const root = container.children[0]!;

      // 初始三路态展示「稳健三路守线」与「五维职责完备 · 三路守垣攻守均衡」
      expect(root.querySelector('[data-role="header"]')?.innerHTML).toContain(
        '预设：稳健三路守线',
      );
      expect(root.querySelector('[data-role="footer"]')?.innerHTML).toContain(
        '>稳健三路守线</button>',
      );
      expect(root.querySelector('[data-role="footer"]')?.innerHTML).toContain(
        '五维职责完备 · 三路守垣攻守均衡',
      );
      const rosterCardBeforeSwitch = root.querySelector(
        '[data-testid="hero-card-windplume"]',
      );

      // 切到双翼（squadKey 未变）：顶栏、底栏文案实时更新，名册缓存键含 activeLanesKey 正常刷新
      handle.setActiveLanes(['left', 'right']);
      expect(root.querySelector('[data-role="header"]')?.innerHTML).toContain(
        '预设：稳健双翼守线',
      );
      expect(root.querySelector('[data-role="header"]')?.innerHTML).not.toContain(
        '稳健三路守线',
      );
      expect(root.querySelector('[data-role="footer"]')?.innerHTML).toContain(
        '>稳健双翼守线</button>',
      );
      expect(root.querySelector('[data-role="footer"]')?.innerHTML).toContain(
        '五维职责完备 · 双翼争坛攻守均衡',
      );
      expect(
        root.querySelector('[data-testid="hero-card-windplume"]'),
      ).not.toBe(rosterCardBeforeSwitch);

      // 切回三路：立即恢复三路文案
      handle.setActiveLanes(['left', 'mid', 'right']);
      expect(root.querySelector('[data-role="header"]')?.innerHTML).toContain(
        '预设：稳健三路守线',
      );
      expect(root.querySelector('[data-role="footer"]')?.innerHTML).toContain(
        '五维职责完备 · 三路守垣攻守均衡',
      );

      // P2-1：键盘激活推荐搭档筹码 pairing-chip-starspark -> 焦点平滑移至目标英雄卡内可聚焦按钮 inspect-hero-starspark（非空、非不可聚焦 article）
      handle.inspectHero('ironwall');
      const pairingChip = root.querySelector(
        '[data-testid="pairing-chip-starspark"]',
      )!;
      expect(pairingChip).not.toBeNull();
      pairingChip.focusVisible = true;
      pairingChip.focus();
      root.dispatch('keydown', {
        target: pairingChip,
        key: 'Enter',
        preventDefault: vi.fn(),
      });
      root.dispatch('click', { target: pairingChip });
      expect(handle.getViewModel().inspectedHeroId).toBe('starspark');
      const starsparkCard = root.querySelector(
        '[data-testid="hero-card-starspark"]',
      )!;
      expect(doc.activeElement).not.toBeNull();
      expect(doc.activeElement?.tagName).toBe('BUTTON');
      expect(doc.activeElement?.dataset.testid).toBe('inspect-hero-starspark');
      expect(starsparkCard.contains(doc.activeElement)).toBe(true);

      // 鼠标点击推荐搭档筹码不强行拉走焦点
      const mouseChip = root.querySelector(
        '[data-testid="pairing-chip-ironwall"]',
      )!;
      expect(mouseChip).not.toBeNull();
      const getActiveElement = (): StubElement | null => doc.activeElement;
      doc.activeElement = null;
      root.dispatch('pointerdown', { target: mouseChip });
      root.dispatch('click', { target: mouseChip });
      expect(handle.getViewModel().inspectedHeroId).toBe('ironwall');
      expect(getActiveElement()).toBeNull();

      // P2-1 边界：键盘焦点停留在 pairing-chip-windplume 时，程序切换检视至不含 windplume 搭档的夜燕 ->
      // 经由 restoreKeyboardFocus 的 pairing-chip 兜底平滑落至 inspect-hero-nightswallow 而不掉焦
      const windplumeChip = root.querySelector(
        '[data-testid="pairing-chip-windplume"]',
      )!;
      expect(windplumeChip).not.toBeNull();
      windplumeChip.focusVisible = true;
      windplumeChip.focus();
      root.dispatch('keydown', {
        target: windplumeChip,
        key: 'Tab',
        preventDefault: vi.fn(),
      });
      handle.inspectHero('nightswallow');
      expect(getActiveElement()?.tagName).toBe('BUTTON');
      expect(getActiveElement()?.dataset.testid).toBe('inspect-hero-nightswallow');
      handle.inspectHero('ironwall');

      // P2-2b：点击概览技能行 open-skill-details 与切换详情按钮均经由 setDossierMode 统一触发 onDossierModeChange
      const typedModeCheck: HeroDossierMode = handle.getDossierMode();
      const compatModeCheck: DossierViewMode = typedModeCheck;
      expect(compatModeCheck).toBe('overview');
      expect(onDossierModeChange).not.toHaveBeenCalled();
      expect(handle.getDossierMode()).toBe('overview');

      const briefE = root.querySelector('[data-testid="skill-brief-E"]')!;
      expect(briefE).not.toBeNull();
      briefE.focusVisible = true;
      briefE.focus();
      root.dispatch('keydown', {
        target: briefE,
        key: 'Enter',
        preventDefault: vi.fn(),
      });
      root.dispatch('click', { target: briefE });
      expect(handle.getDossierMode()).toBe('details');
      expect(handle.getInspectedSkillSlot()).toBe('E');
      expect(getActiveElement()?.dataset.testid).toBe('skill-tab-E');
      expect(onDossierModeChange).toHaveBeenCalledTimes(1);
      expect(onDossierModeChange).toHaveBeenLastCalledWith('details');

      // 重复设为相同模式不误触发回调
      handle.setDossierMode('details');
      expect(onDossierModeChange).toHaveBeenCalledTimes(1);

      // 通过切换按钮收起 -> 触发 'overview'；点击被动概览行 skill-brief-P 展开 -> 触发 'details' 并聚焦 skill-tab-P
      const toggleCollapse = root.querySelector(
        '[data-testid="toggle-detailed-data"]',
      )!;
      root.dispatch('click', { target: toggleCollapse });
      expect(handle.getDossierMode()).toBe('overview');
      expect(onDossierModeChange).toHaveBeenCalledTimes(2);
      expect(onDossierModeChange).toHaveBeenLastCalledWith('overview');

      const briefP = root.querySelector('[data-testid="skill-brief-P"]')!;
      expect(briefP).not.toBeNull();
      briefP.focusVisible = true;
      briefP.focus();
      root.dispatch('keydown', {
        target: briefP,
        key: 'Enter',
        preventDefault: vi.fn(),
      });
      root.dispatch('click', { target: briefP });
      expect(handle.getDossierMode()).toBe('details');
      expect(handle.getInspectedSkillSlot()).toBe('P');
      expect(getActiveElement()?.dataset.testid).toBe('skill-tab-P');
      expect(onDossierModeChange).toHaveBeenCalledTimes(3);
      expect(onDossierModeChange).toHaveBeenLastCalledWith('details');

      // 再次经切换按钮收起再展开
      const toggleCollapse2 = root.querySelector(
        '[data-testid="toggle-detailed-data"]',
      )!;
      root.dispatch('click', { target: toggleCollapse2 });
      expect(handle.getDossierMode()).toBe('overview');
      expect(onDossierModeChange).toHaveBeenCalledTimes(4);
      expect(onDossierModeChange).toHaveBeenLastCalledWith('overview');

      const toggleExpand = root.querySelector(
        '[data-testid="toggle-detailed-data"]',
      )!;
      root.dispatch('click', { target: toggleExpand });
      expect(handle.getDossierMode()).toBe('details');
      expect(onDossierModeChange).toHaveBeenCalledTimes(5);
      expect(onDossierModeChange).toHaveBeenLastCalledWith('details');

      // 边界：已在 details 态时再次触发 open-skill-details 仅切换技能槽而不重复触发 onDossierModeChange
      const syntheticBriefR = doc.createElement('button');
      syntheticBriefR.setAttribute('data-action', 'open-skill-details');
      syntheticBriefR.setAttribute('data-skill-slot', 'R');
      syntheticBriefR.focusVisible = true;
      root.dispatch('click', { target: syntheticBriefR });
      expect(handle.getDossierMode()).toBe('details');
      expect(handle.getInspectedSkillSlot()).toBe('R');
      expect(getActiveElement()?.dataset.testid).toBe('skill-tab-R');
      expect(onDossierModeChange).toHaveBeenCalledTimes(5);

      // destroy 后不触发回调
      handle.destroy();
      handle.setDossierMode('overview');
      expect(onDossierModeChange).toHaveBeenCalledTimes(5);
    });
  });

  it('[Slice D] renders unified passive formula bar from formatPassiveFormula across all 8 heroes including wayweaver while preserving passive layout and overview cleanliness', () => {
    expect(HERO_LIST).toHaveLength(8);

    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      const expected = formatPassiveFormula(hero);
      expect(expected.formulaText.length).toBeGreaterThan(0);
      expect(expected.estimateText).toBeUndefined();

      const passiveDetailHtml = renderSkillDetailHtml(vm.inspectedHero, 'P');
      expect(passiveDetailHtml).toContain(
        `class="bl-hs-skill-formula bl-hs-skill-formula--${expected.tone}"`,
      );
      expect(passiveDetailHtml).toContain('data-role="passive-formula"');
      expect(passiveDetailHtml).toContain('data-testid="skill-detail-formula"');
      expect(passiveDetailHtml).toContain('<span class="bl-hs-skill-formula-tag">数值公式</span>');
      expect(passiveDetailHtml).toContain(escapeHtml(expected.formulaText));

      // 保留既有摘要与「机制详述 / 编队配合注意」双框布局，且不含实时税前估值或 NaN
      expect(passiveDetailHtml).toContain(`[被动] ${escapeHtml(hero.passive.name)}`);
      expect(passiveDetailHtml).toContain(escapeHtml(hero.passive.summary));
      expect(passiveDetailHtml).toContain('机制详述');
      expect(passiveDetailHtml).toContain(escapeHtml(hero.passive.detail));
      expect(passiveDetailHtml).toContain('编队配合注意');
      expect(passiveDetailHtml).toContain(escapeHtml(hero.tradeoff));
      expect(passiveDetailHtml).not.toContain('税前');
      expect(passiveDetailHtml).not.toContain('NaN');
      expect(passiveDetailHtml).not.toContain('undefined');

      // 详情态与概览态：详情态完整呈现被动公式与 Tab 悬停提示，概览态仍保持简洁不平铺公式条
      const detailsHtml = renderInspectedDossierHtml(vm, 'P', 'details');
      expect(detailsHtml).toContain('data-testid="skill-detail-formula"');
      expect(detailsHtml).toContain(`data-testid="skill-tab-P"`);
      expect(detailsHtml).toContain(`title="${escapeHtml(expected.formulaText)}"`);
      expect(detailsHtml).toContain(escapeHtml(expected.formulaText));
      const overviewHtml = renderInspectedDossierHtml(vm, 'P', 'overview');
      expect(overviewHtml).not.toContain('data-role="passive-formula"');
      expect(overviewHtml).not.toContain('data-testid="skill-detail-formula"');
    }

    // 显式核验第 7 位英雄暮钟（duskbell）被动公式条与色系
    const duskbellVm = buildHeroSelectViewModel({ inspectedHeroId: 'duskbell' });
    const duskbellPassiveHtml = renderSkillDetailHtml(duskbellVm.inspectedHero, 'P');
    expect(duskbellPassiveHtml).toContain('bl-hs-skill-formula--magic');
    expect(duskbellPassiveHtml).toContain(
      '每层钟波：10 + 2×等级 + 1.2% 最大生命 + 12% 法强',
    );
    expect(duskbellPassiveHtml).toContain(escapeHtml(formatPassiveFormula(HERO_MAP.duskbell).formulaText));

    // 边界：未知 hero.id 安全省略公式条与被动 Tab title，不崩溃且保留被动摘要与双框
    const unknownDetail = {
      ...duskbellVm.inspectedHero,
      hero: {
        ...duskbellVm.inspectedHero.hero,
        id: 'unknown_hero' as unknown as HeroId,
      },
    };
    const unknownPassiveHtml = renderSkillDetailHtml(unknownDetail, 'P');
    expect(unknownPassiveHtml).not.toContain('data-testid="skill-detail-formula"');
    expect(unknownPassiveHtml).toContain('机制详述');
    expect(unknownPassiveHtml).toContain('编队配合注意');
    const unknownDossierHtml = renderInspectedDossierHtml(
      { ...duskbellVm, inspectedHero: unknownDetail },
      'P',
      'details',
    );
    const unknownPassiveTabMatch = /id="bl-hs-tab-P"[^>]*>/.exec(unknownDossierHtml);
    expect(unknownPassiveTabMatch).not.toBeNull();
    expect(unknownPassiveTabMatch![0]).not.toContain('title="');

    // DOM 实机交互：概览态直点被动简介展开 → 验证公式条与 Tab title → 切 Q 再切回 P 验证就地同步
    withStubDom((_doc, container) => {
      const handle = mountHeroSelect(container as unknown as HTMLElement, {
        onConfirm: vi.fn(),
      });
      const root = container.children[0]!;
      handle.inspectHero('duskbell');
      const passiveBrief = root.querySelector('[data-testid="skill-brief-P"]')!;
      expect(passiveBrief).not.toBeNull();
      root.dispatch('click', { target: passiveBrief });
      expect(handle.getDossierMode()).toBe('details');
      expect(handle.getInspectedSkillSlot()).toBe('P');

      const passiveTab = root.querySelector('[data-testid="skill-tab-P"]')!;
      expect(passiveTab).not.toBeNull();
      expect(passiveTab.attributes.title).toBe(formatPassiveFormula(HERO_MAP.duskbell).formulaText);

      const formulaEl = root.querySelector('[data-testid="skill-detail-formula"]');
      expect(formulaEl).not.toBeNull();
      expect(formulaEl?.dataset.role).toBe('passive-formula');
      expect(formulaEl?.classList.contains('bl-hs-skill-formula--magic')).toBe(true);
      expect(
        root.querySelector('[data-role="dossier"]')?.innerHTML,
      ).toContain(escapeHtml(formatPassiveFormula(HERO_MAP.duskbell).formulaText));

      // 切换至 Q 技能页签（主动公式）后再切回 P（被动公式），确认 syncDossierSkillInPlace 正确切换
      const qTab = root.querySelector('[data-testid="skill-tab-Q"]')!;
      root.dispatch('click', { target: qTab });
      expect(handle.getInspectedSkillSlot()).toBe('Q');
      expect(
        root.querySelector('[data-testid="skill-detail-formula"]')?.dataset.role,
      ).toBe('skill-formula');

      root.dispatch('click', { target: passiveTab });
      expect(handle.getInspectedSkillSlot()).toBe('P');
      const backFormulaEl = root.querySelector('[data-testid="skill-detail-formula"]');
      expect(backFormulaEl?.dataset.role).toBe('passive-formula');
      expect(backFormulaEl?.classList.contains('bl-hs-skill-formula--magic')).toBe(true);
      expect(
        root.querySelector('[data-role="skill-detail-host"]')?.innerHTML,
      ).toContain(escapeHtml(formatPassiveFormula(HERO_MAP.duskbell).formulaText));
      handle.destroy();
    });
  });

  it('exposes dual build paths in Hero Select detailed dossier across all 8 heroes with click & keyboard route switching', () => {
    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      expect(vm.inspectedHero.buildPaths).toHaveLength(2);
      expect(vm.inspectedHero.buildPaths[0]!.items.map((r) => r.itemId)).toEqual(
        vm.inspectedHero.recommendedItems.map((r) => r.itemId),
      );
      expect(vm.inspectedHero.buildPaths[1]!.items).toHaveLength(4);
    }

    const tbVm = buildHeroSelectViewModel({ inspectedHeroId: 'tidebreaker' });
    expect(tbVm.inspectedHero.buildPaths[0]!.statHighlights.length).toBeGreaterThanOrEqual(3);
    expect(tbVm.inspectedHero.buildPaths[1]!.statHighlights.join(' ')).toContain('生命 +1300');
    const pathBHtml = renderInspectedDossierHtml(
      tbVm,
      'Q',
      'details',
      'tidebreaker_fortress',
    );
    expect(pathBHtml).toContain('data-testid="dossier-build-path-tidebreaker_push"');
    expect(pathBHtml).toContain('data-testid="dossier-build-path-tidebreaker_fortress"');
    expect(pathBHtml).toContain('data-testid="dossier-build-summary"');
    expect(pathBHtml).toContain('data-testid="dossier-build-stats"');
    expect(pathBHtml).toContain('生命 +1300');
    expect(pathBHtml).toContain('data-testid="rec-item-beacon_horn"');
    expect(pathBHtml).toContain('data-testid="rec-item-fortress_cuirass"');
    expect(pathBHtml).not.toContain('data-testid="rec-item-strider_greaves"');

    withStubDom((doc, container) => {
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm: vi.fn() },
        { inspectedHeroId: 'tidebreaker' },
      );
      const root = container.children[0]!;
      handle.setDossierMode('details');
      expect(root.querySelector('[data-testid="rec-item-strider_greaves"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="rec-item-beacon_horn"]')).toBeNull();

      // Click Path B pill -> updates 2x2 recommended item grid & summary live
      const pathBBtn = root.querySelector(
        '[data-testid="dossier-build-path-tidebreaker_fortress"]',
      )!;
      expect(pathBBtn).not.toBeNull();
      root.dispatch('click', { target: pathBBtn });
      expect(root.querySelector('[data-testid="rec-item-beacon_horn"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="rec-item-fortress_cuirass"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="rec-item-strider_greaves"]')).toBeNull();
      const dossierHtmlAfter =
        root.querySelector('[data-role="dossier"]')?.innerHTML ?? '';
      expect(dossierHtmlAfter).toContain('data-testid="dossier-build-summary"');
      expect(dossierHtmlAfter).toContain('镇岳护盾');

      // Keyboard ArrowRight cycles back to Path A and restores focus on Path A pill
      const focusedPathB = root.querySelector(
        '[data-testid="dossier-build-path-tidebreaker_fortress"]',
      )!;
      focusedPathB.focus();
      root.dispatch('keydown', {
        target: focusedPathB,
        key: 'ArrowRight',
        preventDefault: vi.fn(),
      });
      expect(root.querySelector('[data-testid="rec-item-strider_greaves"]')).not.toBeNull();
      expect(doc.activeElement?.dataset.testid).toBe(
        'dossier-build-path-tidebreaker_push',
      );

      handle.destroy();
    });
  });

  it('surfaces dual build-path quick-jump strip in Hero Select overview and W6/W11 synergy doctrine labels in details', () => {
    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      const [pathA, pathB] = vm.inspectedHero.buildPaths;
      expect(pathA!.synergyDoctrineLabels.length).toBeGreaterThanOrEqual(3);
      expect(pathB!.synergyDoctrineLabels.length).toBeGreaterThanOrEqual(3);
      const setA = new Set(pathA!.synergyDoctrineLabels);
      for (const label of pathB!.synergyDoctrineLabels) {
        expect(setA.has(label)).toBe(false);
      }

      const overviewHtml = renderInspectedDossierHtml(vm, 'Q', 'overview');
      expect(overviewHtml).toContain('data-testid="overview-build-paths"');
      expect(overviewHtml).toContain(`data-testid="overview-build-path-${pathA!.id}"`);
      expect(overviewHtml).toContain(`data-testid="overview-build-path-${pathB!.id}"`);
      expect(overviewHtml).toContain(pathA!.name);
      expect(overviewHtml).toContain(pathB!.name);
      expect(overviewHtml).not.toContain('data-testid="recommended-items-grid"');
      expect(overviewHtml).not.toContain('data-testid="skill-detail-formula"');

      const detailsHtml = renderInspectedDossierHtml(vm, 'Q', 'details', pathB!.id);
      expect(detailsHtml).toContain('data-testid="dossier-build-doctrines"');
      expect(detailsHtml).toContain(pathB!.synergyDoctrineLabels[0]!);
    }

    // Empty buildPaths fallback safely omits overview build-path strip
    const tbVm = buildHeroSelectViewModel({ inspectedHeroId: 'tidebreaker' });
    const noBuildOverview = renderInspectedDossierHtml(
      {
        ...tbVm,
        inspectedHero: { ...tbVm.inspectedHero, buildPaths: [] },
      },
      'Q',
      'overview',
    );
    expect(noBuildOverview).not.toContain('data-testid="overview-build-paths"');

    // Interactive DOM: clicking Path B directly in overview opens details to Path B and restores keyboard focus
    withStubDom((doc, container) => {
      const onDossierModeChange = vi.fn();
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm: vi.fn(), onDossierModeChange },
        { inspectedHeroId: 'tidebreaker' },
      );
      const root = container.children[0]!;
      expect(handle.getDossierMode()).toBe('overview');

      const overviewPathB = root.querySelector(
        '[data-testid="overview-build-path-tidebreaker_fortress"]',
      )!;
      expect(overviewPathB).not.toBeNull();
      overviewPathB.focusVisible = true;
      overviewPathB.focus();
      root.dispatch('keydown', {
        target: overviewPathB,
        key: 'Enter',
        preventDefault: vi.fn(),
      });
      root.dispatch('click', { target: overviewPathB });

      expect(handle.getDossierMode()).toBe('details');
      expect(onDossierModeChange).toHaveBeenCalledTimes(1);
      expect(onDossierModeChange).toHaveBeenLastCalledWith('details');
      expect(root.querySelector('[data-testid="rec-item-beacon_horn"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="rec-item-fortress_cuirass"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="rec-item-strider_greaves"]')).toBeNull();
      expect(doc.activeElement?.dataset.testid).toBe(
        'dossier-build-path-tidebreaker_fortress',
      );

      // Synthetic open-build-path-details while already in details switches route without re-firing onDossierModeChange
      const syntheticPathA = doc.createElement('button');
      syntheticPathA.setAttribute('data-action', 'open-build-path-details');
      syntheticPathA.setAttribute('data-build-path-id', 'tidebreaker_push');
      root.dispatch('click', { target: syntheticPathA });
      expect(onDossierModeChange).toHaveBeenCalledTimes(1);
      expect(root.querySelector('[data-testid="rec-item-strider_greaves"]')).not.toBeNull();

      handle.destroy();
    });
  });

  it('Slice G1: details mode inlines base stats strip in mode bar and renders inline tactic labels across all 8 heroes x 5 slots', () => {
    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });

      const overviewHtml = renderInspectedDossierHtml(vm, 'Q', 'overview');
      expect(overviewHtml).not.toContain('bl-hs-mode-bar--details');
      expect(overviewHtml).not.toContain('data-testid="dossier-stats-strip"');

      const detailsHtml = renderInspectedDossierHtml(vm, 'R', 'details');
      expect(detailsHtml).toContain('bl-hs-mode-bar--details');
      expect(detailsHtml).toContain('data-testid="dossier-stats-strip"');
      // Base stats strip sits inline inside the mode bar ahead of dossier-details-panel (reclaiming 720p vertical budget)
      const statsIdx = detailsHtml.indexOf('data-testid="dossier-stats-strip"');
      const panelIdx = detailsHtml.indexOf('data-testid="dossier-details-panel"');
      expect(statsIdx).toBeGreaterThan(-1);
      expect(panelIdx).toBeGreaterThan(statsIdx);

      for (const slot of ['P', 'Q', 'W', 'E', 'R'] as const) {
        const detailHtml = renderSkillDetailHtml(vm.inspectedHero, slot);
        if (slot === 'P') {
          expect(detailHtml).toContain(
            '<p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">机制详述</span>',
          );
          expect(detailHtml).toContain(
            '<p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">编队配合注意</span>',
          );
        } else {
          expect(detailHtml).toContain(
            '<p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">何时施放</span>',
          );
          expect(detailHtml).toContain(
            '<p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">何时留手</span>',
          );
        }
      }
    }
  });

  it('Slice G4: highlights #1-#4 build order, route-exclusive items, and inactive-route swap diffs in Hero Select details across all 8 heroes', () => {
    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      const [pathA, pathB] = vm.inspectedHero.buildPaths;
      const htmlA = renderInspectedDossierHtml(vm, 'Q', 'details', pathA!.id);
      const htmlB = renderInspectedDossierHtml(vm, 'Q', 'details', pathB!.id);

      // Inactive build pill tooltips embed exact swap diff
      expect(htmlA).toContain('换装差异：换入');
      expect(htmlB).toContain('换装差异：换入');

      const setB = new Set(pathB!.items.map((it) => it.itemId));
      pathA!.items.forEach((it, idx) => {
        expect(htmlA).toContain(`data-testid="rec-item-order-${it.itemId}">#${idx + 1}<`);
        if (!setB.has(it.itemId)) {
          expect(htmlA).toContain(`data-testid="rec-item-${it.itemId}" data-route-exclusive="1"`);
          expect(htmlA).toContain(`专属变阵件（#${idx + 1}）`);
        } else {
          expect(htmlA).not.toContain(`data-testid="rec-item-${it.itemId}" data-route-exclusive="1"`);
          expect(htmlA).toContain(`双路线共用核心件（#${idx + 1}）`);
        }
      });
    }

    // Ironwall Path B (传令祝祷): #1 beacon_horn & #2 beacon_censer are route-exclusive; #3 warden_mantle & #4 bastion_aegis are shared
    const iwVm = buildHeroSelectViewModel({ inspectedHeroId: 'ironwall' });
    const iwHtmlB = renderInspectedDossierHtml(iwVm, 'W', 'details', 'ironwall_bastion_aura');
    expect(iwHtmlB).toContain('data-testid="rec-item-beacon_horn" data-route-exclusive="1"');
    expect(iwHtmlB).toContain('data-testid="rec-item-beacon_censer" data-route-exclusive="1"');
    expect(iwHtmlB).not.toContain('data-testid="rec-item-warden_mantle" data-route-exclusive="1"');
    expect(iwHtmlB).not.toContain('data-testid="rec-item-bastion_aegis" data-route-exclusive="1"');
    expect(iwHtmlB).toContain('换装差异：换入 磐步铁靴、烽垣重铠（替换 烽火传令号、烽火祝祷炉） · 共用 2 件');
  });

  it('Slice I1: supports main-hero starting build-path selection in footer, SquadSelection.mainBuildPathId handover, and bidirectional dossier sync', () => {
    // 1. sanitizeSquadSelection: preserves 3-key shape when omitted, retains valid mainBuildPathId, strips cross-hero / malformed IDs
    const plain = sanitizeSquadSelection({ mainHeroId: 'ironwall' });
    expect('mainBuildPathId' in plain).toBe(false);

    const validPathB = sanitizeSquadSelection({
      mainHeroId: 'ironwall',
      mainBuildPathId: 'ironwall_bastion_aura',
    });
    expect(validPathB.mainBuildPathId).toBe('ironwall_bastion_aura');

    const crossHeroInvalid = sanitizeSquadSelection({
      mainHeroId: 'ironwall',
      mainBuildPathId: 'tidebreaker_fortress',
    });
    expect('mainBuildPathId' in crossHeroInvalid).toBe(false);

    const protoInvalid = sanitizeSquadSelection({
      mainHeroId: 'ironwall',
      mainBuildPathId: '__proto__',
    });
    expect('mainBuildPathId' in protoInvalid).toBe(false);

    // 2. setMainBuildPath / setCompanionLane / assignHeroToSlot preserve vs clear mainBuildPathId safely
    const withPathB = setMainBuildPath(plain, 'ironwall_bastion_aura');
    expect(withPathB.mainBuildPathId).toBe('ironwall_bastion_aura');
    expect(setMainBuildPath(plain, 'invalid_route')).toEqual(plain);

    const laneChanged = setCompanionLane(withPathB, 0, 'mid');
    expect(laneChanged.mainBuildPathId).toBe('ironwall_bastion_aura');

    const compChanged = assignHeroToSlot(withPathB, 'duskbell', 'companion2');
    expect(compChanged.mainBuildPathId).toBe('ironwall_bastion_aura');

    const mainChanged = assignHeroToSlot(withPathB, 'tidebreaker', 'main');
    expect(mainChanged.mainHeroId).toBe('tidebreaker');
    expect('mainBuildPathId' in mainChanged).toBe(false);

    // 3. All 8 heroes render footer 2-path toggle & route-aware laneDeployNote
    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ mainHeroId: hero.id, inspectedHeroId: hero.id });
      expect(vm.mainBuildPaths).toHaveLength(2);
      const [pA, pB] = vm.mainBuildPaths;
      expect(vm.mainBuildPathId).toBe(pA!.id);
      expect(vm.laneDeployNote).toContain(`${hero.name}主控(${pA!.name})`);
      const footerHtml = renderSquadFooterHtml(vm);
      expect(footerHtml).toContain('主控 · 全路游走');
      expect(footerHtml).toContain('data-testid="footer-main-build-paths"');
      expect(footerHtml).toContain(`data-testid="footer-main-build-path-${pA!.id}"`);
      expect(footerHtml).toContain(`data-testid="footer-main-build-path-${pB!.id}"`);

      const vmB = buildHeroSelectViewModel({
        mainHeroId: hero.id,
        inspectedHeroId: hero.id,
        mainBuildPathId: pB!.id,
      });
      expect(vmB.mainBuildPathId).toBe(pB!.id);
      expect(vmB.laneDeployNote).toContain(`${hero.name}主控(${pB!.name})`);
    }

    // 4. Interactive mountHeroSelect: footer toggle <-> dossier sync, onSelectionChange, onConfirm handover, hero-switch memory, and ArrowRight keyboard navigation
    withStubDom((doc, container) => {
      const onConfirm = vi.fn();
      const onSelectionChange = vi.fn();
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm, onSelectionChange },
        { mainHeroId: 'ironwall', inspectedHeroId: 'ironwall' },
      );
      const root = container.children[0]!;
      expect('mainBuildPathId' in handle.getSelection()).toBe(false);

      // Click Path B directly in footer
      const footerPathB = root.querySelector(
        '[data-testid="footer-main-build-path-ironwall_bastion_aura"]',
      )!;
      expect(footerPathB).not.toBeNull();
      root.dispatch('click', { target: footerPathB });

      expect(handle.getSelection().mainBuildPathId).toBe('ironwall_bastion_aura');
      expect(onSelectionChange).toHaveBeenCalledTimes(1);
      expect(onSelectionChange.mock.calls[0]![0].mainBuildPathId).toBe(
        'ironwall_bastion_aura',
      );
      expect(root.querySelector('[data-role="footer"]')!.innerHTML).toContain(
        '铁壁主控(传令祝祷)',
      );
      expect(root.querySelector('[data-role="header"]')!.innerHTML).toContain(
        '铁壁主控(传令祝祷)',
      );
      expect(
        root
          .querySelector('[data-testid="overview-build-path-ironwall_bastion_aura"]')!
          .getAttribute('aria-pressed'),
      ).toBe('true');

      // Opening details dossier reflects Path B automatically
      handle.setDossierMode('details');
      expect(root.querySelector('[data-testid="rec-item-beacon_censer"]')).not.toBeNull();

      // Keyboard ArrowRight on footer Path B button cycles back to Path A & restores focus
      const activeFooterPathB = root.querySelector(
        '[data-testid="footer-main-build-path-ironwall_bastion_aura"]',
      )!;
      activeFooterPathB.focusVisible = true;
      activeFooterPathB.focus();
      const preventDefault = vi.fn();
      root.dispatch('keydown', {
        target: activeFooterPathB,
        key: 'ArrowRight',
        preventDefault,
      });
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(handle.getSelection().mainBuildPathId).toBe('ironwall_bulwark');
      expect(doc.activeElement?.dataset.testid).toBe(
        'footer-main-build-path-ironwall_bulwark',
      );
      expect(root.querySelector('[data-testid="rec-item-fortress_cuirass"]')).not.toBeNull();

      // Clicking dossier Path B pill while inspecting main hero syncs footer & selection back to Path B
      const dossierPathB = root.querySelector(
        '[data-testid="dossier-build-path-ironwall_bastion_aura"]',
      )!;
      root.dispatch('click', { target: dossierPathB });
      expect(handle.getSelection().mainBuildPathId).toBe('ironwall_bastion_aura');
      expect(
        root
          .querySelector('[data-testid="footer-main-build-path-ironwall_bastion_aura"]')!
          .getAttribute('aria-pressed'),
      ).toBe('true');

      // Switching main hero to tidebreaker clears ironwall's build path; switching back restores it
      handle.assignHero('tidebreaker', 'main');
      expect(handle.getSelection().mainHeroId).toBe('tidebreaker');
      expect('mainBuildPathId' in handle.getSelection()).toBe(false);

      handle.assignHero('ironwall', 'main');
      expect(handle.getSelection().mainHeroId).toBe('ironwall');
      expect(handle.getSelection().mainBuildPathId).toBe('ironwall_bastion_aura');

      // Confirm hands over mainBuildPathId cleanly
      const confirmed = handle.confirm();
      expect(confirmed.mainBuildPathId).toBe('ironwall_bastion_aura');
      expect(onConfirm).toHaveBeenCalledWith(
        expect.objectContaining({
          mainHeroId: 'ironwall',
          mainBuildPathId: 'ironwall_bastion_aura',
        }),
      );

      handle.destroy();
    });

    // 5. Returning to HeroSelect with initialSquad.mainBuildPathId restores Path B immediately
    withStubDom((_doc, container) => {
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm: vi.fn() },
        {
          mainHeroId: 'tidebreaker',
          inspectedHeroId: 'tidebreaker',
          mainBuildPathId: 'tidebreaker_fortress',
        },
      );
      const root = container.children[0]!;
      expect(handle.getSelection().mainBuildPathId).toBe('tidebreaker_fortress');
      expect(
        root
          .querySelector('[data-testid="footer-main-build-path-tidebreaker_fortress"]')!
          .getAttribute('aria-pressed'),
      ).toBe('true');
      handle.setDossierMode('details');
      expect(root.querySelector('[data-testid="rec-item-beacon_horn"]')).not.toBeNull();

      // Controlled update() resetting mainBuildPathId to undefined syncs dossier back to Path A cleanly
      handle.update(
        buildHeroSelectViewModel({
          mainHeroId: 'tidebreaker',
          inspectedHeroId: 'tidebreaker',
        }),
      );
      expect(root.querySelector('[data-testid="rec-item-strider_greaves"]')).not.toBeNull();
      handle.destroy();
    });

    // 6. Preset matching (activePresetId) stays intact when switching main hero's build path (Paths A & B), pure renderHeroSelectHtml syncs dossier automatically, and roster DOM does not churn
    const presetB = buildHeroSelectViewModel({
      mainHeroId: 'windplume',
      companionHeroIds: ['ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      inspectedHeroId: 'windplume',
      mainBuildPathId: 'windplume_sustain',
    });
    expect(presetB.activePresetId).toBe('balanced_lanes');
    const pureHtmlB = renderHeroSelectHtml(presetB, 'Q', 'details');
    expect(pureHtmlB).toContain('data-testid="rec-item-crimson_cleaver"');
    expect(pureHtmlB).toContain('预设：稳健三路守线');

    withStubDom((_doc, container) => {
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm: vi.fn() },
        { mainHeroId: 'ironwall', inspectedHeroId: 'ironwall' },
      );
      const root = container.children[0]!;
      const rosterEl = root.querySelector('[data-role="roster"]')!;

      // Path A: Apply preset -> switch main build path -> activePresetId stays 'balanced_lanes' & roster does not redraw
      handle.applyPreset('balanced_lanes');
      expect(handle.getViewModel().activePresetId).toBe('balanced_lanes');
      const rosterCardBefore = rosterEl.querySelector('[data-testid="hero-card-windplume"]');
      handle.setMainBuildPath('windplume_sustain');
      expect(handle.getViewModel().activePresetId).toBe('balanced_lanes');
      expect(root.querySelector('[data-role="header"]')!.innerHTML).toContain('预设：稳健三路守线');
      expect(rosterEl.querySelector('[data-testid="hero-card-windplume"]')).toBe(rosterCardBefore);

      // Path B: Switch to another main hero, then re-apply preset with remembered windplume_sustain -> still matches 'balanced_lanes'
      handle.assignHero('tidebreaker', 'main');
      expect(handle.getViewModel().activePresetId).toBeNull();
      handle.applyPreset('balanced_lanes');
      expect(handle.getSelection().mainBuildPathId).toBe('windplume_sustain');
      expect(handle.getViewModel().activePresetId).toBe('balanced_lanes');
      expect(root.querySelector('[data-role="header"]')!.innerHTML).toContain('预设：稳健三路守线');
      handle.destroy();
    });
  });

  it('Slice J3: surfaces explicit unique passive name and 变阵· exclusive tags on dossier item cards across all 8 heroes x 2 routes', () => {
    for (const hero of HERO_LIST) {
      const paths = hero.buildPaths ?? [];
      expect(paths.length).toBeGreaterThanOrEqual(2);
      const otherIdsByPath = [
        new Set<string>(paths[1]!.items),
        new Set<string>(paths[0]!.items),
      ];

      for (let pIdx = 0; pIdx < 2; pIdx += 1) {
        const path = paths[pIdx]!;
        const otherSet = otherIdsByPath[pIdx]!;
        const vm = buildHeroSelectViewModel({
          mainHeroId: hero.id,
          inspectedHeroId: hero.id,
          mainBuildPathId: path.id,
        });
        const html = renderHeroSelectHtml(vm, 'P', 'details');

        for (const itemId of path.items) {
          const itemDef = getItemDefinition(itemId)!;
          const isExclusive = !otherSet.has(itemId);
          const expectedText = isExclusive
            ? `变阵·${itemDef.passiveName}`
            : itemDef.passiveName!;
          expect(html, `${hero.id}/${path.id}/${itemId}`).toContain(
            `data-testid="rec-item-passive-${itemId}"`,
          );
          expect(html, `${hero.id}/${path.id}/${itemId}`).toContain(
            `>${expectedText}</span>`,
          );
          if (isExclusive) {
            expect(html, `${hero.id}/${path.id}/${itemId}`).toContain(
              `class="bl-hs-item-passive bl-hs-item-passive--exclusive" data-testid="rec-item-passive-${itemId}"`,
            );
          } else {
            expect(html, `${hero.id}/${path.id}/${itemId}`).toContain(
              `class="bl-hs-item-passive" data-testid="rec-item-passive-${itemId}"`,
            );
          }
        }
      }
    }

    // Switching Path A -> Path B on mounted HeroSelect updates exclusive passive tags dynamically
    withStubDom((_doc, container) => {
      const handle = mountHeroSelect(
        container as unknown as HTMLElement,
        { onConfirm: vi.fn() },
        { mainHeroId: 'ironwall', inspectedHeroId: 'ironwall' },
      );
      handle.setDossierMode('details');
      const dossierEl = container.children[0]!.querySelector('[data-role="dossier"]')!;
      // Ironwall Path A (ironwall_bulwark) exclusive: fortress_cuirass (铁壁反震), shared: warden_mantle (不屈)
      expect(dossierEl.innerHTML).toContain('data-testid="rec-item-passive-fortress_cuirass"');
      expect(dossierEl.innerHTML).toContain('>变阵·');
      expect(dossierEl.innerHTML).toContain('data-testid="rec-item-passive-warden_mantle"');

      // Switch to Path B (ironwall_bastion_aura): beacon_censer (薪火相传) becomes exclusive 变阵·薪火相传
      handle.setMainBuildPath('ironwall_bastion_aura');
      expect(dossierEl.innerHTML).toContain('>变阵·薪火相传</span>');
      handle.destroy();
    });
  });

  it('Slice P3: renders semantic role color classes and 8 distinct 4-char sub-archetype tags across roster and dossier', () => {
    const seenTags = new Set<string>();
    const expectedArchetypes: Record<HeroId, string> = {
      ironwall: '重盾强控',
      duskbell: '阵地反制',
      tidebreaker: '残血反打',
      nightswallow: '切后斩首',
      starspark: '爆破清潮',
      wayweaver: '跨路控阵',
      windplume: '走A速射',
      lanternkeeper: '护塔无敌',
    };

    for (const hero of HERO_LIST) {
      const tag = getHeroArchetypeTag(hero.id);
      expect(tag).toBe(expectedArchetypes[hero.id]);
      expect(HERO_ARCHETYPE_TAGS[hero.id]).toBe(tag);
      expect(tag.length).toBe(4);
      seenTags.add(tag);

      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      const rosterCard = vm.roster.find((entry) => entry.heroId === hero.id)!;
      expect(rosterCard.archetypeTag).toBe(tag);
      expect(vm.inspectedHero.archetypeTag).toBe(tag);

      const rosterHtml = renderRosterPaneHtml(vm);
      expect(rosterHtml).toContain(`bl-hs-role-tag--${hero.role}`);
      expect(rosterHtml).toContain(`data-role="${hero.role}"`);
      expect(rosterHtml).toContain(ROLE_LABELS[hero.role]);
      expect(rosterHtml).toContain(
        `data-testid="hero-archetype-tag-${hero.id}">${tag}</span>`,
      );

      const dossierHtml = renderInspectedDossierHtml(vm, 'Q', 'overview');
      expect(dossierHtml).toContain(
        `class="bl-hs-role-tag bl-hs-role-tag--dossier bl-hs-role-tag--${hero.role}" data-role="${hero.role}"`,
      );
      expect(dossierHtml).toContain(
        `data-testid="hero-archetype-tag">${tag}</span>`,
      );
    }

    // All 8 heroes have strictly unique sub-archetypes (distinguishing tank & mage pairs)
    expect(seenTags.size).toBe(8);
    expect(getHeroArchetypeTag('__proto__')).toBe('');
    expect(getHeroArchetypeTag('unknown_hero')).toBe('');

    // CSS defines all 6 semantic HeroRole color classes
    const cssText = readFileSync(
      new URL('./heroSelect.css', import.meta.url),
      'utf8',
    );
    for (const role of [
      'tank',
      'fighter',
      'assassin',
      'mage',
      'marksman',
      'support',
    ] as const) {
      expect(cssText).toContain(`.bl-hs-role-tag--${role}`);
    }
  });

  it('Slice P3: renders formulaTone accent classes, cast-feel/range/CD micro-chips, and build-path stat hints in overview mode', () => {
    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });
      const overviewHtml = renderInspectedDossierHtml(vm, 'Q', 'overview');

      for (const sk of vm.inspectedHero.skills) {
        expect(sk.castFeelLabel).toBe(SKILL_TARGET_FEEL_LABELS[sk.def.targetType]);
        expect(overviewHtml).toContain(`bl-hs-brief-row--${sk.formulaTone}`);
        expect(overviewHtml).toContain(`data-formula-tone="${sk.formulaTone}"`);
        expect(overviewHtml).toContain(
          `data-testid="brief-skill-meta-${sk.slot}">${sk.castFeelLabel} · ${sk.rangeShort} · ${sk.cooldownShort}</span>`,
        );
      }

      for (const path of vm.inspectedHero.buildPaths) {
        expect(overviewHtml).toContain(`data-testid="overview-build-hint-${path.id}"`);
        const firstCompactStat = path.statHighlights[0]!.replace(/\s+\+/g, '+');
        expect(overviewHtml).toContain(firstCompactStat);
      }

      // Overview stays clean: no details-only identity pills or formulas
      expect(overviewHtml).not.toContain('data-testid="dossier-identity-pills"');
      expect(overviewHtml).not.toContain('data-testid="skill-detail-formula"');
    }

    // Spot-check key cast-feel + range + CD cues across distinct skill types
    const iwOverview = renderInspectedDossierHtml(
      buildHeroSelectViewModel({ inspectedHeroId: 'ironwall' }),
      'Q',
      'overview',
    );
    expect(iwOverview).toContain('data-testid="brief-skill-meta-Q">方向 · 260码 · 9s</span>');
    expect(iwOverview).toContain('data-testid="brief-skill-meta-W">自身 · 260码 · 15.5s</span>');

    const wwOverview = renderInspectedDossierHtml(
      buildHeroSelectViewModel({ inspectedHeroId: 'wayweaver' }),
      'Q',
      'overview',
    );
    expect(wwOverview).toContain('data-testid="brief-skill-meta-R">落点 · 920码 · 50s</span>');

    const nsOverview = renderInspectedDossierHtml(
      buildHeroSelectViewModel({ inspectedHeroId: 'nightswallow' }),
      'Q',
      'overview',
    );
    expect(nsOverview).toContain('data-testid="brief-skill-meta-R">锁敌 · 380码 · 44s</span>');

    const wpOverview = renderInspectedDossierHtml(
      buildHeroSelectViewModel({ inspectedHeroId: 'windplume' }),
      'Q',
      'overview',
    );
    expect(wpOverview).toContain('data-testid="brief-skill-meta-E">自身 · 强化 · 17s</span>');
    expect(wpOverview).not.toContain('315码');

    const lkOverview = renderInspectedDossierHtml(
      buildHeroSelectViewModel({ inspectedHeroId: 'lanternkeeper' }),
      'Q',
      'overview',
    );
    expect(lkOverview).toContain('data-testid="brief-skill-meta-W">友/塔 · 400码 · 14s</span>');
    expect(lkOverview).toContain('data-testid="brief-skill-meta-R">自身 · 全图 · 56s</span>');
  });

  it('Slice P3: renders details-mode identity pills, inline cast-feel chip, compact non-truncating item stats with passive badge, and sanitizes tampered role/tone', () => {
    const expectedRange: Record<HeroId, '近战' | '远程'> = {
      ironwall: '近战',
      duskbell: '近战',
      tidebreaker: '近战',
      nightswallow: '近战',
      starspark: '远程',
      wayweaver: '远程',
      windplume: '远程',
      lanternkeeper: '远程',
    };
    const expectedScaling: Record<HeroId, '物理' | '法术' | '生命护盾'> = {
      ironwall: '生命护盾',
      duskbell: '生命护盾',
      tidebreaker: '物理',
      nightswallow: '物理',
      windplume: '物理',
      starspark: '法术',
      wayweaver: '法术',
      lanternkeeper: '法术',
    };

    for (const hero of HERO_LIST) {
      const vm = buildHeroSelectViewModel({ inspectedHeroId: hero.id });

      for (const path of vm.inspectedHero.buildPaths) {
        const detailsHtml = renderInspectedDossierHtml(vm, 'Q', 'details', path.id);

        // Top summary row identity pills (range + primary scaling + concise tactical takeaway)
        expect(detailsHtml).toContain('data-testid="dossier-identity-pills"');
        expect(detailsHtml).toContain(
          `data-testid="dossier-range-pill">${expectedRange[hero.id]}</span>`,
        );
        expect(detailsHtml).toContain(
          `data-testid="dossier-scaling-pill">${expectedScaling[hero.id]}</span>`,
        );
        expect(detailsHtml).toContain('data-testid="dossier-takeaway-pill"');

        // All 4 item cards show >= 2 compact readable stat tokens without verbose prefixes while preserving passive badge
        for (const rec of path.items) {
          const compact = formatCompactItemStats(rec.item);
          expect(compact).toBe(rec.statSummary);
          const statTokens = compact.split(' ').filter(Boolean);
          expect(statTokens.length).toBeGreaterThanOrEqual(2);
          expect(compact.length).toBeLessThanOrEqual(16);
          expect(compact).not.toContain(' · ');
          expect(compact).not.toContain('冷却缩减');
          expect(compact).not.toContain('全能吸血');
          expect(compact).not.toContain('护甲穿透');
          expect(compact).not.toContain('法术穿透');
          expect(detailsHtml).toContain(
            `data-testid="rec-item-stats-${rec.itemId}">${compact}</span>`,
          );
          expect(detailsHtml).toContain(`data-testid="rec-item-passive-${rec.itemId}"`);
        }
      }

      // Details skill header includes inline cast-feel chip for active skills Q/W/E/R, omitted for passive P
      for (const sk of vm.inspectedHero.skills) {
        const skillHtml = renderSkillDetailHtml(vm.inspectedHero, sk.slot);
        expect(skillHtml).toContain(
          `data-testid="detail-skill-feel">${sk.castFeelLabel}</span>`,
        );
      }
      const passiveHtml = renderSkillDetailHtml(vm.inspectedHero, 'P');
      expect(passiveHtml).not.toContain('data-testid="detail-skill-feel"');
    }

    // Specific regression check for ironwall Path B (20261206-0632)
    const iwPathB = renderInspectedDossierHtml(
      buildHeroSelectViewModel({ inspectedHeroId: 'ironwall' }),
      'W',
      'details',
      'ironwall_bastion_aura',
    );
    expect(iwPathB).toContain('data-testid="rec-item-stats-beacon_horn">生命+280 冷却+10%</span>');
    expect(iwPathB).toContain('data-testid="rec-item-stats-beacon_censer">生命+300 冷却+16%</span>');
    expect(iwPathB).toContain('data-testid="rec-item-stats-warden_mantle">生命+300 冷却+10%</span>');
    expect(iwPathB).toContain('data-testid="rec-item-stats-bastion_aegis">生命+240 护甲+48</span>');
    expect(iwPathB).toContain('>变阵·驰援光环</span>');
    expect(iwPathB).toContain('>变阵·薪火相传</span>');

    // Tampered role/formulaTone/strengths cannot inject unescaped attributes or scripts
    const xss = `" onclick="alert(1)"><script>x</script>`;
    const baseVm = buildHeroSelectViewModel({ inspectedHeroId: 'ironwall' });
    const tamperedVm: HeroSelectViewModel = {
      ...baseVm,
      inspectedHero: {
        ...baseVm.inspectedHero,
        hero: {
          ...baseVm.inspectedHero.hero,
          role: xss as unknown as HeroRole,
          strengths: [xss],
        },
        skills: baseVm.inspectedHero.skills.map((sk) => ({
          ...sk,
          formulaTone: xss as unknown as typeof sk.formulaTone,
        })),
      },
    };
    const tamperedOverview = renderInspectedDossierHtml(tamperedVm, 'Q', 'overview');
    const tamperedDetails = renderInspectedDossierHtml(tamperedVm, 'Q', 'details');
    for (const html of [tamperedOverview, tamperedDetails]) {
      expect(html).not.toContain('onclick="alert(1)"');
      expect(html).not.toContain('<script>');
    }

    // Sandbox records mainBuildPathId on lastConfirmed without stripping it
    const sandboxTs = readFileSync(
      new URL('./heroSelectSandbox.ts', import.meta.url),
      'utf8',
    );
    expect(sandboxTs).toContain('mainBuildPathId');
  });
});
