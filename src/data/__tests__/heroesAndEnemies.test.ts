import { describe, it, expect } from 'vitest';
import {
  HERO_LIST,
  HERO_MAP,
  SKILL_RANK_MILESTONES,
  getHeroBuildPaths,
  getHeroDefinition,
  getHeroSkillRankAtLevel,
  getSkillRankIndex,
} from '../heroes';
import {
  BOSS_LIST,
  BOSS_MAP,
  ELITE_AFFIX_LIST,
  ELITE_AFFIX_MAP,
  MINION_LIST,
  MINION_MAP,
  getBossForWave,
  getEliteAffixDefinition,
  getMinionDefinition,
} from '../enemies';
import { ITEM_LIST, getItemDefinition, isBootMoveSpeedItem } from '../items';
import {
  getContractHeroDefinition,
  getContractItemDefinition,
  parseHexColor,
} from '../contractsAdapter';
import { MAX_HERO_LEVEL } from '../types';
import { ALL_DOCTRINE_IDS } from '../../sim/core/doctrine';
import { MAX_ATTACK_SPEED, MAX_CDR, computeHeroStats } from '../../sim/items/stats';
import type {
  BossDefinition,
  BossId,
  EliteAffix,
  HeroId,
  HeroRole,
  HeroSilhouette,
  MinionArchetype,
  SkillSlot,
} from '../types';

const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function isBrightRed(hex: string): boolean {
  const { r, g, b } = parseHexRgb(hex);
  return r >= 200 && g <= 105 && b <= 95;
}

function expectDeepFrozen(value: unknown, path = 'root'): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  expect(Object.isFrozen(value), `expected ${path} to be frozen`).toBe(true);
  for (const key of Object.keys(value)) {
    expectDeepFrozen((value as Record<string, unknown>)[key], `${path}.${key}`);
  }
}

describe('Hero Data Catalog & Skill Invariants', () => {
  const expectedHeroIds: readonly HeroId[] = [
    'ironwall',
    'tidebreaker',
    'nightswallow',
    'starspark',
    'windplume',
    'lanternkeeper',
    'duskbell',
    'wayweaver',
  ];

  const expectedRoles: readonly HeroRole[] = [
    'tank',
    'fighter',
    'assassin',
    'mage',
    'marksman',
    'support',
  ];

  const skillSlots: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];

  it('defines all 8 original heroes covering all 6 distinct roles, unique silhouettes, and unique colors', () => {
    expect(HERO_LIST).toHaveLength(8);
    expect(Object.keys(HERO_MAP).sort()).toEqual([...expectedHeroIds].sort());

    const roles = HERO_LIST.map((h) => h.role);
    expect(new Set(roles).size).toBe(6);
    for (const role of expectedRoles) {
      expect(roles).toContain(role);
    }

    const silhouettes = HERO_LIST.map((h) => h.silhouette);
    expect(new Set(silhouettes).size).toBe(8);

    const signatureColors = HERO_LIST.map((h) => h.signatureColor);
    const accentColors = HERO_LIST.map((h) => h.accentColor);
    expect(new Set(signatureColors).size).toBe(8);
    expect(new Set(accentColors).size).toBe(8);

    for (const hero of HERO_LIST) {
      expect(hero.signatureColor).toMatch(HEX_COLOR_PATTERN);
      expect(hero.accentColor).toMatch(HEX_COLOR_PATTERN);
      expect(isBrightRed(hero.signatureColor)).toBe(false);
      expect(isBrightRed(hero.accentColor)).toBe(false);
      expect(hero.name.trim().length).toBeGreaterThan(0);
      expect(hero.title.trim().length).toBeGreaterThan(0);
      expect(hero.oneLineRole.trim().length).toBeGreaterThanOrEqual(8);
      expect(hero.oneLineRole.trim().length).toBeLessThanOrEqual(20);
      expect(Number.isInteger(hero.difficulty)).toBe(true);
      expect(hero.difficulty).toBeGreaterThanOrEqual(1);
      expect(hero.difficulty).toBeLessThanOrEqual(5);
      expect(hero.recommendedPairing.companionHeroIds).toHaveLength(2);
      expect(hero.recommendedPairing.companionLanes).toHaveLength(2);
      expect(hero.recommendedPairing.companionHeroIds[0]).not.toBe(hero.id);
      expect(hero.recommendedPairing.companionHeroIds[1]).not.toBe(hero.id);
      expect(hero.recommendedPairing.companionHeroIds[0]).not.toBe(
        hero.recommendedPairing.companionHeroIds[1],
      );
      expect(
        Object.prototype.hasOwnProperty.call(
          HERO_MAP,
          hero.recommendedPairing.companionHeroIds[0],
        ),
      ).toBe(true);
      expect(
        Object.prototype.hasOwnProperty.call(
          HERO_MAP,
          hero.recommendedPairing.companionHeroIds[1],
        ),
      ).toBe(true);
      expect(hero.recommendedPairing.companionLanes[0]).not.toBe(
        hero.recommendedPairing.companionLanes[1],
      );
      expect(hero.recommendedPairing.synergyReason.trim().length).toBeGreaterThan(0);
      expect(hero.summary.trim().length).toBeGreaterThan(0);
      expect(hero.tradeoff.trim().length).toBeGreaterThan(0);
      expect(hero.strengths.length).toBeGreaterThanOrEqual(2);
      expect(hero.recommendedItems.length).toBe(4);
      expect(new Set(hero.recommendedItems).size).toBe(4);
      expect(getHeroDefinition(hero.id)).toBe(hero);
      expect(HERO_MAP[hero.id]).toBe(hero);
    }

    const difficulties = HERO_LIST.map((h) => h.difficulty);
    expect(Math.min(...difficulties)).toBeLessThanOrEqual(2);
    expect(Math.max(...difficulties)).toBeGreaterThanOrEqual(4);
  });

  it('matches exact spec identities, colors, silhouettes, skill names, and recommended items for all 7 heroes', () => {
    const expectedHeroes: readonly {
      readonly id: HeroId;
      readonly role: HeroRole;
      readonly silhouette: HeroSilhouette;
      readonly signatureColor: string;
      readonly accentColor: string;
      readonly passiveName: string;
      readonly skillNames: Readonly<Record<SkillSlot, string>>;
      readonly recommendedItems: readonly string[];
    }[] = [
      {
        id: 'ironwall',
        role: 'tank',
        silhouette: 'shield',
        signatureColor: '#C89B54',
        accentColor: '#F3D08A',
        passiveName: '磐岩承压',
        skillNames: { Q: '裂垣震步', W: '玄甲壁垒', E: '战吼聚潮', R: '千钧封岳' },
        recommendedItems: [
          'steadfast_treads',
          'fortress_cuirass',
          'warden_mantle',
          'bastion_aegis',
        ],
      },
      {
        id: 'tidebreaker',
        role: 'fighter',
        silhouette: 'blade',
        signatureColor: '#E67E22',
        accentColor: '#FFBA7A',
        passiveName: '孤舟逆潮',
        skillNames: { Q: '踏浪斩', W: '饮潮架势', E: '断流锁刃', R: '沧海一断' },
        recommendedItems: [
          'strider_greaves',
          'crimson_cleaver',
          'ember_heart',
          'breaker_greatsword',
        ],
      },
      {
        id: 'nightswallow',
        role: 'assassin',
        silhouette: 'wing',
        signatureColor: '#38BDF8',
        accentColor: '#A5F3FC',
        passiveName: '衔羽破绽',
        skillNames: { Q: '双燕穿云', W: '掠影步', E: '暗羽幕', R: '孤燕绝影' },
        recommendedItems: [
          'strider_greaves',
          'night_stiletto',
          'ember_heart',
          'crimson_cleaver',
        ],
      },
      {
        id: 'starspark',
        role: 'mage',
        silhouette: 'star',
        signatureColor: '#F5C443',
        accentColor: '#FEF08A',
        passiveName: '余烬星链',
        skillNames: { Q: '星弧爆裂', W: '炽焰星轨', E: '聚星折跃', R: '陨星天坠' },
        recommendedItems: [
          'starstep_boots',
          'chronicle_codex',
          'void_prism',
          'astral_scepter',
        ],
      },
      {
        id: 'windplume',
        role: 'marksman',
        silhouette: 'bow',
        signatureColor: '#4ADE80',
        accentColor: '#BBF7D0',
        passiveName: '顺风连弦',
        skillNames: { Q: '疾羽齐射', W: '回风踏步', E: '猎风印羽', R: '长风贯岳' },
        recommendedItems: [
          'strider_greaves',
          'gale_recurve',
          'breaker_greatsword',
          'night_stiletto',
        ],
      },
      {
        id: 'lanternkeeper',
        role: 'support',
        silhouette: 'lantern',
        signatureColor: '#FFF3B0',
        accentColor: '#FDBA74',
        passiveName: '守望余辉',
        skillNames: { Q: '明灯甘露', W: '烽垣星盾', E: '引路风灯', R: '不灭长明' },
        recommendedItems: [
          'beacon_horn',
          'chronicle_codex',
          'void_prism',
          'beacon_censer',
        ],
      },
      {
        id: 'duskbell',
        role: 'tank',
        silhouette: 'bell',
        signatureColor: '#2DD4BF',
        accentColor: '#99F6E4',
        passiveName: '余韵镇魂',
        skillNames: { Q: '鸣铎震波', W: '青钟护垣', E: '定音镇魂', R: '巨钟镇岳' },
        recommendedItems: [
          'steadfast_treads',
          'fortress_cuirass',
          'warden_mantle',
          'bastion_aegis',
        ],
      },
      {
        id: 'wayweaver',
        role: 'mage',
        silhouette: 'compass',
        signatureColor: '#A3E635',
        accentColor: '#ECFCCB',
        passiveName: '经纬余脉',
        skillNames: { Q: '经纬缚阵', W: '巡路策旗', E: '折纬牵引', R: '天枢驰援阵' },
        recommendedItems: [
          'beacon_horn',
          'chronicle_codex',
          'void_prism',
          'astral_scepter',
        ],
      },
    ];

    for (const spec of expectedHeroes) {
      const hero = getHeroDefinition(spec.id);
      expect(hero.role).toBe(spec.role);
      expect(hero.silhouette).toBe(spec.silhouette);
      expect(hero.signatureColor).toBe(spec.signatureColor);
      expect(hero.accentColor).toBe(spec.accentColor);
      expect(hero.passive.name).toBe(spec.passiveName);
      expect(hero.recommendedItems).toEqual(spec.recommendedItems);
      for (const slot of skillSlots) {
        expect(hero.skills[slot].name).toBe(spec.skillNames[slot]);
      }
    }
  });

  it('throws on unknown, nullish, or prototype hero id / skill slot lookup', () => {
    for (const badId of [
      'nonexistent',
      'toString',
      'constructor',
      '__proto__',
      null,
      undefined,
    ]) {
      expect(() => getHeroDefinition(badId as unknown as HeroId)).toThrow(/Unknown hero id/);
    }
    for (const badSlot of ['P', 'toString', 'constructor', null, undefined]) {
      expect(() => getHeroSkillRankAtLevel(badSlot as unknown as SkillSlot, 1)).toThrow(
        /Unknown skill slot/,
      );
      expect(() => getSkillRankIndex(badSlot as unknown as SkillSlot, 1)).toThrow(
        /Unknown skill slot/,
      );
    }
  });

  it('deeply freezes static hero data tables and references valid tier-2 items in recommendedItems', () => {
    expectDeepFrozen(HERO_LIST, 'HERO_LIST');
    expectDeepFrozen(HERO_MAP, 'HERO_MAP');
    expectDeepFrozen(SKILL_RANK_MILESTONES, 'SKILL_RANK_MILESTONES');

    const ironwall = getHeroDefinition('ironwall');
    expect(() => {
      (ironwall.baseStats as { maxHp: number }).maxHp = 1;
    }).toThrow(TypeError);
    expect(() => {
      (ironwall.skills.Q.cooldown as number[])[0] = 0;
    }).toThrow(TypeError);

    for (const hero of HERO_LIST) {
      for (const itemId of hero.recommendedItems) {
        const item = getItemDefinition(itemId);
        expect(item).toBeDefined();
        expect(item?.tier).toBe(2);
      }
    }
  });

  it('keeps slot-1 boot-lineage items across all 8 heroes and equips lanternkeeper with early AP/mana core, MR-shred support, non-bloated Lv12 AP, and 40% full-build CDR cap', () => {
    expect(HERO_LIST).toHaveLength(8);
    for (const hero of HERO_LIST) {
      const slot1Item = getItemDefinition(hero.recommendedItems[0]!);
      expect(slot1Item).toBeDefined();
      expect(slot1Item!.tier).toBe(2);
      expect(isBootMoveSpeedItem(slot1Item!)).toBe(true);
      for (const laterId of hero.recommendedItems.slice(1)) {
        const laterItem = getItemDefinition(laterId);
        expect(laterItem).toBeDefined();
        expect(isBootMoveSpeedItem(laterItem!)).toBe(false);
      }
    }

    const lanternkeeper = getHeroDefinition('lanternkeeper');
    const earlyTwo = lanternkeeper.recommendedItems.slice(0, 2);
    expect(earlyTwo).toContain('chronicle_codex');
    expect(lanternkeeper.recommendedItems).toContain('void_prism');
    expect(lanternkeeper.recommendedItems).toContain('beacon_censer');

    const nakedLv6 = computeHeroStats(lanternkeeper, 6, []);
    const twoItemLv6 = computeHeroStats(lanternkeeper, 6, earlyTwo);
    expect(twoItemLv6.abilityPower).toBeGreaterThan(nakedLv6.abilityPower);
    expect(twoItemLv6.maxMana).toBeGreaterThan(nakedLv6.maxMana);
    expect(twoItemLv6.manaRegen).toBeGreaterThan(nakedLv6.manaRegen);
    expect(twoItemLv6.activePassives.has('spellblade_verse')).toBe(true);

    const fullLv12 = computeHeroStats(lanternkeeper, 12, lanternkeeper.recommendedItems);
    const legacyFullLv12 = computeHeroStats(lanternkeeper, 12, [
      'beacon_horn',
      'beacon_censer',
      'chronicle_codex',
      'astral_scepter',
    ]);
    expect(fullLv12.activePassives.has('shatter_resist')).toBe(true);
    expect(fullLv12.activePassives.has('ember_blessing')).toBe(true);
    expect(fullLv12.activePassives.has('astral_amplify')).toBe(false);
    expect(fullLv12.abilityPower).toBeLessThan(legacyFullLv12.abilityPower);
    expect(fullLv12.magicPen).toBeGreaterThan(0);
    expect(fullLv12.omnivamp).toBeGreaterThan(0);
    expect(fullLv12.cdr).toBeCloseTo(MAX_CDR, 8);
  });

  it('equips nightswallow with strider_greaves (#1), night_stiletto (#2), and ember_heart (#3) for higher Lv9/Lv12 survivability/sustain while activating ambush_edge, cinder_aura, and blood_tide', () => {
    const nightswallow = getHeroDefinition('nightswallow');
    expect(nightswallow.recommendedItems).toEqual([
      'strider_greaves',
      'night_stiletto',
      'ember_heart',
      'crimson_cleaver',
    ]);

    const threeItemLv9 = computeHeroStats(nightswallow, 9, nightswallow.recommendedItems.slice(0, 3));
    const legacyThreeItemLv9 = computeHeroStats(nightswallow, 9, [
      'strider_greaves',
      'night_stiletto',
      'breaker_greatsword',
    ]);
    expect(threeItemLv9.maxHp).toBeGreaterThan(legacyThreeItemLv9.maxHp);
    expect(threeItemLv9.omnivamp).toBeGreaterThan(legacyThreeItemLv9.omnivamp);
    expect(threeItemLv9.activePassives.has('ambush_edge')).toBe(true);
    expect(threeItemLv9.activePassives.has('cinder_aura')).toBe(true);
    expect(threeItemLv9.activePassives.has('siege_breaker')).toBe(false);

    const nakedLv12 = computeHeroStats(nightswallow, 12, []);
    const fullLv12 = computeHeroStats(nightswallow, 12, nightswallow.recommendedItems);
    const legacyFullLv12 = computeHeroStats(nightswallow, 12, [
      'strider_greaves',
      'night_stiletto',
      'breaker_greatsword',
      'crimson_cleaver',
    ]);
    expect(legacyFullLv12.maxHp).toBe(nakedLv12.maxHp);
    expect(fullLv12.maxHp).toBeGreaterThan(legacyFullLv12.maxHp);
    expect(fullLv12.omnivamp).toBeGreaterThan(legacyFullLv12.omnivamp);
    expect(fullLv12.activePassives.has('rapid_march')).toBe(true);
    expect(fullLv12.activePassives.has('ambush_edge')).toBe(true);
    expect(fullLv12.activePassives.has('cinder_aura')).toBe(true);
    expect(fullLv12.activePassives.has('blood_tide')).toBe(true);
    expect(fullLv12.activePassives.has('siege_breaker')).toBe(false);
  });

  it('orders starspark recommended items with void_prism (#3) before astral_scepter (#4) for Lv9 3-item pen/omnivamp/shatter_resist while keeping Lv12 full-build stats identical', () => {
    const starspark = getHeroDefinition('starspark');
    expect(starspark.recommendedItems).toEqual([
      'starstep_boots',
      'chronicle_codex',
      'void_prism',
      'astral_scepter',
    ]);
    expect(starspark.recommendedItems.indexOf('void_prism')).toBeLessThan(
      starspark.recommendedItems.indexOf('astral_scepter'),
    );

    const threeItemLv9 = computeHeroStats(starspark, 9, starspark.recommendedItems.slice(0, 3));
    const legacyThreeItemLv9 = computeHeroStats(starspark, 9, [
      'starstep_boots',
      'chronicle_codex',
      'astral_scepter',
    ]);
    expect(legacyThreeItemLv9.magicPen).toBe(0);
    expect(legacyThreeItemLv9.omnivamp).toBe(0);
    expect(legacyThreeItemLv9.activePassives.has('shatter_resist')).toBe(false);
    expect(threeItemLv9.magicPen).toBeGreaterThan(0);
    expect(threeItemLv9.omnivamp).toBeGreaterThan(0);
    expect(threeItemLv9.activePassives.has('shatter_resist')).toBe(true);

    const fullLv12 = computeHeroStats(starspark, 12, starspark.recommendedItems);
    const legacyFullLv12 = computeHeroStats(starspark, 12, [
      'starstep_boots',
      'chronicle_codex',
      'astral_scepter',
      'void_prism',
    ]);
    for (const statKey of [
      'maxHp',
      'maxMana',
      'hpRegen',
      'manaRegen',
      'attackDamage',
      'abilityPower',
      'armor',
      'magicResist',
      'attackSpeed',
      'attackRange',
      'moveSpeed',
      'cdr',
      'omnivamp',
      'armorPen',
      'magicPen',
      'tenacity',
    ] as const) {
      expect(fullLv12[statKey]).toBeCloseTo(legacyFullLv12[statKey], 8);
    }
    expect(fullLv12.activePassives).toEqual(legacyFullLv12.activePassives);
  });

  it('defines 2 distinct, boot-valid, non-danger-red, deep-frozen build paths for ALL 8 heroes aligned with recommendedItems', () => {
    expect(HERO_LIST).toHaveLength(8);

    for (const hero of HERO_LIST) {
      const paths = getHeroBuildPaths(hero);
      expect(hero.buildPaths).toBeDefined();
      expect(paths).toHaveLength(2);
      expect(paths[0]!.items).toEqual(hero.recommendedItems);

      const seenIds = new Set<string>();
      const seenNames = new Set<string>();
      for (const path of paths) {
        expect(path.id.trim().length).toBeGreaterThan(0);
        expect(path.name.trim().length).toBeGreaterThan(0);
        expect(path.playstyleTag.trim().length).toBeGreaterThan(0);
        expect(path.summary.trim().length).toBeGreaterThan(0);
        expect(path.accentColor).toBeDefined();
        expect(HEX_COLOR_PATTERN.test(path.accentColor!)).toBe(true);
        // Avoid enemy-danger bright red in allied build accents
        expect(isBrightRed(path.accentColor!)).toBe(false);

        expect(seenIds.has(path.id)).toBe(false);
        expect(seenNames.has(path.name)).toBe(false);
        seenIds.add(path.id);
        seenNames.add(path.name);

        expect(path.items).toHaveLength(4);
        expect(new Set(path.items).size).toBe(4);
        const slot0 = getItemDefinition(path.items[0]!);
        expect(slot0).toBeDefined();
        expect(slot0!.tier).toBe(2);
        expect(isBootMoveSpeedItem(slot0!)).toBe(true);
        for (const laterId of path.items.slice(1)) {
          const laterItem = getItemDefinition(laterId);
          expect(laterItem).toBeDefined();
          expect(laterItem!.tier).toBe(2);
          expect(isBootMoveSpeedItem(laterItem!)).toBe(false);
        }
      }

      // Path A & Path B must swap at least 2 of 4 finished items AND differ in slot-0 mobility item
      const pathASet = new Set(paths[0]!.items);
      const distinctCount = paths[1]!.items.filter((id) => !pathASet.has(id)).length;
      expect(distinctCount).toBeGreaterThanOrEqual(2);
      expect(paths[0]!.items[0]).not.toBe(paths[1]!.items[0]);

      // Both paths must activate 4 unique item passives at Lv15
      const statsA = computeHeroStats(hero, MAX_HERO_LEVEL, paths[0]!.items);
      const statsB = computeHeroStats(hero, MAX_HERO_LEVEL, paths[1]!.items);
      expect(statsA.activePassives.size).toBe(4);
      expect(statsB.activePassives.size).toBe(4);
    }

    // Hero-specific playstyle stat/passive divergence checks across all 8 heroes
    const statsPair = (heroId: HeroId) => {
      const hero = getHeroDefinition(heroId);
      const paths = getHeroBuildPaths(hero);
      return {
        a: computeHeroStats(hero, MAX_HERO_LEVEL, paths[0]!.items),
        b: computeHeroStats(hero, MAX_HERO_LEVEL, paths[1]!.items),
      };
    };

    // 1. Ironwall: pure armor/tenacity tank vs 36% CDR rally+censer tower-shield tank
    const iw = statsPair('ironwall');
    expect(iw.a.armor).toBeGreaterThan(iw.b.armor + 40);
    expect(iw.b.cdr).toBeGreaterThan(iw.a.cdr + 0.2);
    expect(iw.b.activePassives.has('rally_aura')).toBe(true);
    expect(iw.b.activePassives.has('ember_blessing')).toBe(true);

    // 2. Tidebreaker: push/AD bruiser vs fortress/tank-aura juggernaut
    const tb = statsPair('tidebreaker');
    expect(tb.a.attackDamage).toBeGreaterThan(tb.b.attackDamage + 60);
    expect(tb.a.armorPen).toBeGreaterThan(tb.b.armorPen);
    expect(tb.b.maxHp).toBeGreaterThan(tb.a.maxHp + 700);
    expect(tb.b.armor).toBeGreaterThan(tb.a.armor + 70);
    expect(tb.b.magicResist).toBeGreaterThan(tb.a.magicResist + 50);
    expect(tb.b.activePassives.has('rally_aura')).toBe(true);
    expect(tb.b.activePassives.has('iron_thorns')).toBe(true);
    expect(tb.b.activePassives.has('lifeline_bastion')).toBe(true);

    // 3. Nightswallow: fast roam burn-assassin vs tower-aura armored counter-assassin
    const ns = statsPair('nightswallow');
    expect(ns.a.attackDamage).toBeGreaterThan(ns.b.attackDamage + 20);
    expect(ns.b.armor).toBeGreaterThan(ns.a.armor + 35);
    expect(ns.b.cdr).toBeGreaterThan(ns.a.cdr);
    expect(ns.b.activePassives.has('rally_aura')).toBe(true);
    expect(ns.b.activePassives.has('iron_thorns')).toBe(true);

    // 4. Starspark: glass-cannon AP burst vs tower-aura armored battle-mage
    const ss = statsPair('starspark');
    expect(ss.a.abilityPower).toBeGreaterThan(ss.b.abilityPower + 90);
    expect(ss.b.maxHp).toBeGreaterThan(ss.a.maxHp + 600);
    expect(ss.b.armor).toBeGreaterThan(ss.a.armor + 35);
    expect(ss.b.activePassives.has('rally_aura')).toBe(true);
    expect(ss.b.activePassives.has('iron_thorns')).toBe(true);

    // 5. Windplume: rapid AD/APen siege marksman vs starstep 25% CDR vamp-kiter
    const wp = statsPair('windplume');
    expect(wp.a.armorPen).toBeGreaterThan(wp.b.armorPen + 10);
    expect(wp.a.activePassives.has('siege_breaker')).toBe(true);
    expect(wp.b.cdr).toBeGreaterThan(wp.a.cdr + 0.1);
    expect(wp.b.omnivamp).toBeGreaterThan(wp.a.omnivamp + 0.08);
    expect(wp.b.activePassives.has('star_stride')).toBe(true);

    // 6. Lanternkeeper: 40% CDR rally+censer protector vs starstep high-AP battle-enchanter
    const lk = statsPair('lanternkeeper');
    expect(lk.a.maxHp).toBeGreaterThan(lk.b.maxHp + 500);
    expect(lk.a.activePassives.has('ember_blessing')).toBe(true);
    expect(lk.b.abilityPower).toBeGreaterThan(lk.a.abilityPower + 100);
    expect(lk.b.activePassives.has('astral_amplify')).toBe(true);

    // 7. Duskbell: pure anti-CC tank vs starstep astral AP spell-bell tank
    const db = statsPair('duskbell');
    expect(db.a.magicResist).toBeGreaterThan(db.b.magicResist + 50);
    expect(db.b.abilityPower).toBeGreaterThan(db.a.abilityPower + 100);
    expect(db.b.cdr).toBeGreaterThan(db.a.cdr + 0.1);
    expect(db.b.activePassives.has('astral_amplify')).toBe(true);

    // 8. Wayweaver: tower-aura high-AP strategist vs starstep AS passive-weaver
    const ww = statsPair('wayweaver');
    expect(ww.a.abilityPower).toBeGreaterThan(ww.b.abilityPower + 60);
    expect(ww.a.activePassives.has('rally_aura')).toBe(true);
    expect(ww.a.activePassives.has('astral_amplify')).toBe(true);
    expect(ww.b.attackSpeed).toBeGreaterThan(ww.a.attackSpeed + 0.25);
    expect(ww.b.moveSpeed).toBeGreaterThan(ww.a.moveSpeed);
    expect(ww.b.activePassives.has('star_stride')).toBe(true);
    expect(ww.b.activePassives.has('triple_volley')).toBe(true);

    // Fallback helper returns a deeply-frozen single default path when buildPaths is absent
    const syntheticHero = { ...getHeroDefinition('ironwall'), buildPaths: undefined };
    const fallbackPaths = getHeroBuildPaths(syntheticHero);
    expect(fallbackPaths).toHaveLength(1);
    expect(fallbackPaths[0]!.items).toEqual(syntheticHero.recommendedItems);
    expectDeepFrozen(fallbackPaths, 'fallbackPaths');
  });

  it('annotates all 8 heroes buildPaths with valid, disjoint W6/W11 synergyDoctrines covering all 9 canonical doctrines', () => {
    const validDoctrineSet = new Set<string>(ALL_DOCTRINE_IDS);
    const coveredDoctrines = new Set<string>();

    for (const hero of HERO_LIST) {
      const paths = getHeroBuildPaths(hero);
      expect(paths).toHaveLength(2);
      const [pathA, pathB] = paths;
      for (const path of paths) {
        expect(path.synergyDoctrines).toBeDefined();
        expect(path.synergyDoctrines!.length).toBeGreaterThanOrEqual(3);
        expect(new Set(path.synergyDoctrines).size).toBe(
          path.synergyDoctrines!.length,
        );
        for (const docId of path.synergyDoctrines!) {
          expect(validDoctrineSet.has(docId)).toBe(true);
          coveredDoctrines.add(docId);
        }
      }
      // Path A and Path B must have disjoint doctrine affinities so active W6/W11 doctrines guide a crisp route choice
      const setA = new Set<string>(pathA!.synergyDoctrines!);
      const overlap = pathB!.synergyDoctrines!.filter((id) => setA.has(id));
      expect(overlap).toEqual([]);
    }

    // All 9 canonical doctrines must be referenced across the 8-hero dual-build roster
    expect(coveredDoctrines.size).toBe(ALL_DOCTRINE_IDS.length);
  });

  it('maintains coherent base stats, growth curves, and role differentiation', () => {
    for (const hero of HERO_LIST) {
      const { baseStats, growthStats } = hero;
      expect(baseStats.maxHp).toBeGreaterThan(0);
      expect(baseStats.maxMana).toBeGreaterThan(0);
      expect(baseStats.hpRegen).toBeGreaterThan(0);
      expect(baseStats.manaRegen).toBeGreaterThan(0);
      expect(baseStats.attackDamage).toBeGreaterThan(0);
      expect(baseStats.abilityPower).toBeGreaterThanOrEqual(0);
      expect(baseStats.armor).toBeGreaterThan(0);
      expect(baseStats.magicResist).toBeGreaterThan(0);
      expect(baseStats.attackSpeed).toBeGreaterThan(0);
      expect(baseStats.attackRange).toBeGreaterThan(0);
      expect(baseStats.moveSpeed).toBeGreaterThan(0);
      expect(baseStats.radius).toBeGreaterThan(0);

      expect(growthStats.maxHp).toBeGreaterThan(0);
      expect(growthStats.maxMana).toBeGreaterThan(0);
      expect(growthStats.hpRegen).toBeGreaterThan(0);
      expect(growthStats.manaRegen).toBeGreaterThan(0);
      expect(growthStats.attackDamage).toBeGreaterThan(0);
      expect(growthStats.abilityPower).toBeGreaterThanOrEqual(0);
      expect(growthStats.armor).toBeGreaterThan(0);
      expect(growthStats.magicResist).toBeGreaterThan(0);
      expect(growthStats.attackSpeed).toBeGreaterThan(0);
    }

    const ironwall = getHeroDefinition('ironwall');
    const tidebreaker = getHeroDefinition('tidebreaker');
    const nightswallow = getHeroDefinition('nightswallow');
    const starspark = getHeroDefinition('starspark');
    const windplume = getHeroDefinition('windplume');
    const lanternkeeper = getHeroDefinition('lanternkeeper');

    // Tank has highest base HP and armor
    for (const other of HERO_LIST) {
      if (other.id !== 'ironwall') {
        expect(ironwall.baseStats.maxHp).toBeGreaterThan(other.baseStats.maxHp);
        expect(ironwall.baseStats.armor).toBeGreaterThan(other.baseStats.armor);
      }
    }

    // Assassin has highest base move speed
    for (const other of HERO_LIST) {
      if (other.id !== 'nightswallow') {
        expect(nightswallow.baseStats.moveSpeed).toBeGreaterThan(other.baseStats.moveSpeed);
      }
    }

    // Marksman has longest base attack range; melee heroes have shorter range than ranged heroes
    for (const other of HERO_LIST) {
      if (other.id !== 'windplume') {
        expect(windplume.baseStats.attackRange).toBeGreaterThan(other.baseStats.attackRange);
      }
    }
    const maxMeleeRange = Math.max(
      ironwall.baseStats.attackRange,
      tidebreaker.baseStats.attackRange,
      nightswallow.baseStats.attackRange,
    );
    const wayweaver = getHeroDefinition('wayweaver');
    const minRangedRange = Math.min(
      starspark.baseStats.attackRange,
      windplume.baseStats.attackRange,
      lanternkeeper.baseStats.attackRange,
      wayweaver.baseStats.attackRange,
    );
    expect(maxMeleeRange).toBeLessThan(minRangedRange);

    // Marksman has highest base attack speed at level 1
    for (const other of HERO_LIST) {
      if (other.id !== 'windplume') {
        expect(windplume.baseStats.attackSpeed).toBeGreaterThan(other.baseStats.attackSpeed);
      }
    }

    // Melee heroes comfortably clear center-to-center touching distance against the largest boss
    const maxBossRadius = Math.max(...BOSS_LIST.map((b) => b.radius));
    const duskbell = getHeroDefinition('duskbell');
    for (const meleeHero of [ironwall, tidebreaker, nightswallow, duskbell]) {
      expect(meleeHero.baseStats.attackRange).toBeGreaterThan(
        meleeHero.baseStats.radius + maxBossRadius,
      );
    }
  });

  it('integrates cleanly with computeHeroStats for mana affordability and attack speed cap headroom', () => {
    for (const hero of HERO_LIST) {
      // Every skill is affordable at its unlock level with zero items
      for (const slot of skillSlots) {
        const skill = hero.skills[slot];
        const statsAtUnlock = computeHeroStats(hero, skill.unlockLevel, []);
        expect(skill.manaCost[0] ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
          statsAtUnlock.maxMana,
        );
      }

      // Full Q+W+E+R rotation fits within level-6 naked maxMana
      const statsAtLv6 = computeHeroStats(hero, 6, []);
      const lv6ComboMana = skillSlots.reduce((sum, slot) => {
        const idx = getSkillRankIndex(slot, 6);
        return sum + (hero.skills[slot].manaCost[idx] ?? 0);
      }, 0);
      expect(lv6ComboMana).toBeLessThanOrEqual(statsAtLv6.maxMana);

      // Level-15 recommended 4-item build leaves headroom below MAX_ATTACK_SPEED before kit buffs
      const statsAtLv15Rec = computeHeroStats(hero, MAX_HERO_LEVEL, hero.recommendedItems);
      expect(statsAtLv15Rec.attackSpeed).toBeLessThan(MAX_ATTACK_SPEED);
    }

    // Windplume's 6-stack passive (+36% AS) still yields real attack speed gain at Lv15 + recommended build
    const windplume = getHeroDefinition('windplume');
    const windplumeRec = computeHeroStats(windplume, MAX_HERO_LEVEL, windplume.recommendedItems);
    const windplumeWithPassive = computeHeroStats(
      windplume,
      MAX_HERO_LEVEL,
      windplume.recommendedItems,
      { bonusStats: { attackSpeedPct: 0.36 } },
    );
    expect(windplumeWithPassive.attackSpeed).toBeGreaterThan(windplumeRec.attackSpeed);
    expect(windplumeWithPassive.attackSpeed).toBeLessThanOrEqual(MAX_ATTACK_SPEED);
  });

  it('enforces skill unlock milestones, array length matching maxRank, and scaling monotonicity', () => {
    const expectedContract: Readonly<
      Record<SkillSlot, { unlockLevel: number; maxRank: number }>
    > = {
      Q: { unlockLevel: 1, maxRank: 3 },
      W: { unlockLevel: 1, maxRank: 3 },
      E: { unlockLevel: 2, maxRank: 2 },
      R: { unlockLevel: 6, maxRank: 2 },
    };

    const allSkillIds = new Set<string>();
    const allPassiveIds = new Set<string>();

    for (const hero of HERO_LIST) {
      expect(hero.passive.id.trim().length).toBeGreaterThan(0);
      expect(hero.passive.name.trim().length).toBeGreaterThan(0);
      expect(hero.passive.summary.trim().length).toBeGreaterThan(0);
      expect(hero.passive.detail.trim().length).toBeGreaterThan(0);
      allPassiveIds.add(hero.passive.id);

      for (const slot of skillSlots) {
        const skill = hero.skills[slot];
        const contract = expectedContract[slot];

        expect(skill.slot).toBe(slot);
        expect(skill.unlockLevel).toBe(contract.unlockLevel);
        expect(skill.maxRank).toBe(contract.maxRank);
        expect(SKILL_RANK_MILESTONES[slot]).toHaveLength(contract.maxRank);
        expect(SKILL_RANK_MILESTONES[slot][0]).toBe(contract.unlockLevel);

        allSkillIds.add(skill.id);
        expect(skill.name.trim().length).toBeGreaterThan(0);
        expect(skill.summary.trim().length).toBeGreaterThan(0);
        expect(skill.detail.trim().length).toBeGreaterThan(0);
        expect(skill.whenToCast.trim().length).toBeGreaterThan(0);
        expect(skill.whenNotToCast.trim().length).toBeGreaterThan(0);
        expect(skill.whenToCast).not.toBe(skill.whenNotToCast);
        expect(skill.upgradeNote.trim().length).toBeGreaterThan(0);
        expect(skill.range).toBeGreaterThanOrEqual(0);

        // Optional numeric geometry / scaling fields must be finite and positive when present
        for (const optNum of [
          skill.radius,
          skill.width,
          skill.adRatio,
          skill.apRatio,
          skill.hpRatio,
        ]) {
          if (optNum !== undefined) {
            expect(Number.isFinite(optNum)).toBe(true);
            expect(optNum).toBeGreaterThan(0);
          }
        }

        // Strict array length checks
        expect(skill.manaCost).toHaveLength(skill.maxRank);
        expect(skill.cooldown).toHaveLength(skill.maxRank);
        expect(skill.baseValues).toHaveLength(skill.maxRank);
        if (skill.duration !== undefined) {
          expect(skill.duration).toHaveLength(skill.maxRank);
          for (const sec of skill.duration) {
            expect(sec).toBeGreaterThan(0);
          }
        }

        // Value sanity & rank progression
        let prevCooldown: number | undefined;
        let prevBaseValue: number | undefined;
        for (let i = 0; i < skill.maxRank; i += 1) {
          const mana = skill.manaCost[i];
          const cd = skill.cooldown[i];
          const baseVal = skill.baseValues[i];
          expect(mana).toBeDefined();
          expect(cd).toBeDefined();
          expect(baseVal).toBeDefined();
          if (mana === undefined || cd === undefined || baseVal === undefined) {
            throw new Error(`Missing rank entry at index ${i} for skill ${skill.id}`);
          }
          expect(mana).toBeGreaterThanOrEqual(0);
          expect(cd).toBeGreaterThan(0);
          expect(baseVal).toBeGreaterThan(0);
          if (prevCooldown !== undefined && prevBaseValue !== undefined) {
            expect(cd).toBeLessThan(prevCooldown);
            expect(baseVal).toBeGreaterThan(prevBaseValue);
          }
          prevCooldown = cd;
          prevBaseValue = baseVal;
        }

        // Ultimate cooldown window (34~56s, strictly <= 60s so 1~2 casts per 60~90s wave)
        if (slot === 'R') {
          for (const cd of skill.cooldown) {
            expect(cd).toBeGreaterThanOrEqual(34);
            expect(cd).toBeLessThanOrEqual(56);
            expect(cd).toBeLessThanOrEqual(60);
          }
        }
      }
    }

    expect(allPassiveIds.size).toBe(8);
    expect(allSkillIds.size).toBe(32);
  });

  it('verifies key tactical skill target types and signature parameters', () => {
    const ironwall = getHeroDefinition('ironwall');
    expect(ironwall.skills.Q.targetType).toBe('direction');
    expect(ironwall.skills.W.targetType).toBe('self');
    expect(ironwall.skills.W.radius).toBe(260);
    expect(ironwall.skills.E.duration).toEqual([2.0, 2.8]);
    expect(ironwall.skills.R.duration).toEqual([3.0, 3.8]);

    const tidebreaker = getHeroDefinition('tidebreaker');
    expect(tidebreaker.skills.Q.targetType).toBe('direction');
    expect(tidebreaker.skills.W.duration).toEqual([1.5, 1.5, 1.5]);
    expect(tidebreaker.skills.E.targetType).toBe('direction');
    expect(tidebreaker.skills.R.targetType).toBe('direction');

    const nightswallow = getHeroDefinition('nightswallow');
    expect(nightswallow.skills.Q.targetType).toBe('point');
    expect(nightswallow.skills.W.targetType).toBe('point');
    expect(nightswallow.skills.E.targetType).toBe('self');
    expect(nightswallow.skills.R.targetType).toBe('enemy_unit');

    const starspark = getHeroDefinition('starspark');
    expect(starspark.skills.Q.targetType).toBe('point');
    expect(starspark.skills.W.targetType).toBe('direction');
    expect(starspark.skills.E.targetType).toBe('point');
    expect(starspark.skills.R.targetType).toBe('point');

    const windplume = getHeroDefinition('windplume');
    expect(windplume.skills.Q.targetType).toBe('direction');
    expect(windplume.skills.W.targetType).toBe('direction');
    expect(windplume.skills.E.targetType).toBe('self');
    expect(windplume.skills.E.duration).toEqual([6, 6]);
    for (const pct of windplume.skills.E.baseValues) {
      expect(pct).toBeGreaterThan(0);
      expect(pct).toBeLessThan(1);
    }
    expect(windplume.skills.R.targetType).toBe('direction');

    const lanternkeeper = getHeroDefinition('lanternkeeper');
    expect(lanternkeeper.skills.Q.targetType).toBe('point');
    expect(lanternkeeper.skills.W.targetType).toBe('ally_or_tower');
    expect(lanternkeeper.skills.E.targetType).toBe('direction');
    expect(lanternkeeper.skills.R.targetType).toBe('self');
    expect(lanternkeeper.skills.R.duration).toEqual([2.0, 2.4]);

    const duskbell = getHeroDefinition('duskbell');
    expect(duskbell.skills.Q.targetType).toBe('direction');
    expect(duskbell.skills.W.targetType).toBe('self');
    expect(duskbell.skills.W.radius).toBe(260);
    expect(duskbell.skills.E.targetType).toBe('point');
    expect(duskbell.skills.E.duration).toEqual([1.4, 2.0]);
    expect(duskbell.skills.R.targetType).toBe('point');
    expect(duskbell.skills.R.duration).toEqual([4.0, 4.0]);

    const wayweaver = getHeroDefinition('wayweaver');
    expect(wayweaver.skills.Q.targetType).toBe('point');
    expect(wayweaver.skills.Q.radius).toBe(135);
    expect(wayweaver.skills.W.targetType).toBe('point');
    expect(wayweaver.skills.W.radius).toBe(185);
    expect(wayweaver.skills.E.targetType).toBe('direction');
    expect(wayweaver.skills.E.width).toBe(130);
    expect(wayweaver.skills.R.targetType).toBe('point');
    expect(wayweaver.skills.R.range).toBe(920);
    expect(wayweaver.skills.R.radius).toBe(240);
    expect(wayweaver.skills.R.duration).toEqual([4.5, 4.5]);
  });

  it('computes exact skill ranks and array indices across milestones 1/2/4/6/9/12 and edge cases', () => {
    const expectedByLevel: readonly (readonly [number, Readonly<Record<SkillSlot, number>>])[] = [
      [1, { Q: 1, W: 1, E: 0, R: 0 }],
      [2, { Q: 1, W: 1, E: 1, R: 0 }],
      [3, { Q: 1, W: 1, E: 1, R: 0 }],
      [4, { Q: 2, W: 2, E: 1, R: 0 }],
      [5, { Q: 2, W: 2, E: 1, R: 0 }],
      [6, { Q: 2, W: 2, E: 1, R: 1 }],
      [7, { Q: 2, W: 2, E: 1, R: 1 }],
      [8, { Q: 2, W: 2, E: 1, R: 1 }],
      [9, { Q: 3, W: 3, E: 2, R: 1 }],
      [10, { Q: 3, W: 3, E: 2, R: 1 }],
      [11, { Q: 3, W: 3, E: 2, R: 1 }],
      [12, { Q: 3, W: 3, E: 2, R: 2 }],
      [13, { Q: 3, W: 3, E: 2, R: 2 }],
      [14, { Q: 3, W: 3, E: 2, R: 2 }],
      [15, { Q: 3, W: 3, E: 2, R: 2 }],
    ];

    expect(expectedByLevel).toHaveLength(MAX_HERO_LEVEL);

    for (const [level, expectedSlots] of expectedByLevel) {
      for (const slot of skillSlots) {
        const expectedRank = expectedSlots[slot];
        expect(getHeroSkillRankAtLevel(slot, level)).toBe(expectedRank);
        expect(getSkillRankIndex(slot, level)).toBe(
          expectedRank > 0 ? expectedRank - 1 : -1,
        );

        // Verify computed index is always safe against every hero's skill arrays
        const idx = getSkillRankIndex(slot, level);
        for (const hero of HERO_LIST) {
          const skill = hero.skills[slot];
          if (idx === -1) {
            expect(level).toBeLessThan(skill.unlockLevel);
          } else {
            expect(idx).toBeGreaterThanOrEqual(0);
            expect(idx).toBeLessThan(skill.maxRank);
            expect(skill.cooldown[idx] ?? 0).toBeGreaterThan(0);
            expect(skill.baseValues[idx] ?? 0).toBeGreaterThan(0);
          }
        }
      }
    }

    // Invalid and boundary levels
    for (const invalidLevel of [
      0,
      -0,
      0.5,
      -1,
      -99,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      for (const slot of skillSlots) {
        expect(getHeroSkillRankAtLevel(slot, invalidLevel)).toBe(0);
        expect(getSkillRankIndex(slot, invalidLevel)).toBe(-1);
      }
    }

    // Fractional levels floor cleanly; levels above MAX_HERO_LEVEL clamp to max rank
    expect(getHeroSkillRankAtLevel('Q', 3.9)).toBe(1);
    expect(getHeroSkillRankAtLevel('Q', 4.1)).toBe(2);
    expect(getHeroSkillRankAtLevel('R', 5.99)).toBe(0);
    expect(getSkillRankIndex('R', 5.99)).toBe(-1);
    expect(getHeroSkillRankAtLevel('R', 11.99)).toBe(1);
    expect(getHeroSkillRankAtLevel('R', 20)).toBe(2);
    expect(getSkillRankIndex('R', 20)).toBe(1);
    expect(getHeroSkillRankAtLevel('Q', Number.MAX_SAFE_INTEGER)).toBe(3);
    expect(getSkillRankIndex('Q', Number.MAX_SAFE_INTEGER)).toBe(2);
  });

  it('bridges all 7 heroes and 24 items cleanly to deeply-frozen src/sim/contracts.ts definitions', () => {
    expect(parseHexColor('#4ADE80')).toBe(0x4ade80);
    expect(parseHexColor('4ADE80')).toBe(0x4ade80);
    expect(parseHexColor('#-ff')).toBe(0xffffff);
    expect(parseHexColor('#123456zz')).toBe(0xffffff);

    for (const hero of HERO_LIST) {
      const contractHero = getContractHeroDefinition(hero.id);
      expect(contractHero).toBeDefined();
      expectDeepFrozen(contractHero, `contractHero.${hero.id}`);
      expect(contractHero?.id).toBe(hero.id);
      expect(contractHero?.role).toBe(hero.role);
      expect(contractHero?.silhouette).toBe(hero.silhouette);
      expect(contractHero?.accentColor).toBe(parseHexColor(hero.signatureColor));
      expect(contractHero?.growth).toEqual({
        hpPerLevel: hero.growthStats.maxHp,
        manaPerLevel: hero.growthStats.maxMana,
        attackDamagePerLevel: hero.growthStats.attackDamage,
        abilityPowerPerLevel: hero.growthStats.abilityPower,
        hpRegenPerLevel: hero.growthStats.hpRegen,
        manaRegenPerLevel: hero.growthStats.manaRegen,
        armorPerLevel: hero.growthStats.armor,
        magicResistPerLevel: hero.growthStats.magicResist,
        attackSpeedPerLevel: hero.growthStats.attackSpeed,
      });
      expect(contractHero?.growth.hpRegenPerLevel).toBeGreaterThan(0);
      expect(contractHero?.growth.manaRegenPerLevel).toBeGreaterThan(0);
      expect(contractHero?.growth.abilityPowerPerLevel).toBe(hero.growthStats.abilityPower);
      expect(contractHero?.skills.Q.cooldowns).toEqual(hero.skills.Q.cooldown);
      expect(contractHero?.skills.R.manaCosts).toEqual(hero.skills.R.manaCost);
      expect(contractHero?.skills.Q.description).toContain('何时施放');
      expect(contractHero?.skills.Q.description).toContain('何时留手');
      for (const slot of ['Q', 'W', 'E', 'R'] as const) {
        const desc = contractHero?.skills[slot].description ?? '';
        expect(desc).toContain('［数值：');
        expect(desc).toContain('阶位：');
        expect(desc).not.toContain('0.03');
        expect(desc).not.toContain('0.045');
      }
    }
    expect(getContractHeroDefinition('nightswallow')?.skills.R.targetType).toBe('unit');
    expect(getContractHeroDefinition('unknown_hero')).toBeUndefined();

    for (const item of ITEM_LIST) {
      const contractItem = getContractItemDefinition(item.id);
      expect(contractItem).toBeDefined();
      expectDeepFrozen(contractItem, `contractItem.${item.id}`);
      expect(contractItem?.id).toBe(item.id);
      expect(contractItem?.cost).toBe(item.cost);
      expect(contractItem?.tier).toBe(item.tier === 1 ? 'basic' : 'completed');
      if (item.tier === 1) {
        expect(contractItem?.recipe).toBeUndefined();
      } else {
        expect(contractItem?.recipe).toEqual(item.recipe);
        expect(contractItem?.passiveDesc).toContain(`【${item.passiveName ?? ''}】`);
        expect(contractItem?.passiveDesc).not.toContain('：唯一被动：');
      }
      if (item.stats.attackSpeedPct !== undefined) {
        expect(contractItem?.stats.attackSpeed).toBe(item.stats.attackSpeedPct);
      }
      if (item.stats.cdr !== undefined) {
        expect(contractItem?.stats.cooldownReduction).toBe(item.stats.cdr);
      }
      if (item.stats.omnivamp !== undefined) {
        expect(contractItem?.stats.lifeSteal).toBe(item.stats.omnivamp);
      }
      if (item.stats.armorPen !== undefined) {
        expect(contractItem?.stats.armorPen).toBe(item.stats.armorPen);
      }
      if (item.stats.magicPen !== undefined) {
        expect(contractItem?.stats.magicPen).toBe(item.stats.magicPen);
      }
      if (item.stats.tenacity !== undefined) {
        expect(contractItem?.stats.tenacity).toBe(item.stats.tenacity);
      }
    }
    expect(getContractItemDefinition('unknown_item')).toBeUndefined();
  });
});

describe('Enemy Minion, Elite Affix, and Boss Data Invariants', () => {
  const expectedArchetypes: readonly MinionArchetype[] = [
    'melee',
    'ranged',
    'siege',
    'flying',
    'shield',
    'bomber',
    'healer',
    'elite',
  ];

  const expectedAffixes: readonly EliteAffix[] = [
    'frenzy',
    'fortified',
    'swift',
    'splitter',
  ];

  const expectedBossIds: readonly BossId[] = [
    'boss_ironmaw',
    'boss_duskweaver',
    'boss_cinderhusk',
    'boss_eclipse_sovereign',
  ];

  it('defines all 8 minion archetypes with distinct silhouettes, Night Tide purple palette, and valid stats', () => {
    expect(MINION_LIST).toHaveLength(8);
    expect(Object.keys(MINION_MAP).sort()).toEqual([...expectedArchetypes].sort());

    const heroColors = new Set(HERO_LIST.map((h) => h.signatureColor.toUpperCase()));
    const silhouettes = new Set<string>();
    const minionColors = new Set<string>();

    for (const minion of MINION_LIST) {
      expect(getMinionDefinition(minion.archetype)).toBe(minion);
      expect(MINION_MAP[minion.archetype]).toBe(minion);

      expect(minion.name.trim().length).toBeGreaterThan(0);
      expect(minion.description.trim().length).toBeGreaterThan(0);
      expect(minion.primaryColor).toMatch(HEX_COLOR_PATTERN);
      expect(isBrightRed(minion.primaryColor)).toBe(false);
      expect(heroColors.has(minion.primaryColor.toUpperCase())).toBe(false);

      // Night Tide palette: deep purple / indigo-violet / dark plum (strong blue channel, muted green)
      const rgb = parseHexRgb(minion.primaryColor);
      expect(rgb.b).toBeGreaterThanOrEqual(95);
      expect(rgb.b).toBeGreaterThan(rgb.g);

      silhouettes.add(minion.silhouette);
      minionColors.add(minion.primaryColor.toUpperCase());

      expect(minion.maxHp).toBeGreaterThan(0);
      expect(minion.attackDamage).toBeGreaterThan(0);
      expect(minion.armor).toBeGreaterThanOrEqual(0);
      expect(minion.magicResist).toBeGreaterThanOrEqual(0);
      expect(minion.attackSpeed).toBeGreaterThan(0);
      expect(minion.attackRange).toBeGreaterThan(0);
      expect(minion.moveSpeed).toBeGreaterThan(0);
      expect(minion.radius).toBeGreaterThan(0);
      expect(minion.goldReward).toBeGreaterThan(0);
      expect(minion.xpReward).toBeGreaterThan(0);
    }

    expect(silhouettes.size).toBe(8);
    expect(minionColors.size).toBe(8);

    // Verify exact spec names and melee center-to-center reach margin against towers (r=32) & tanks
    const expectedMinionNames: Readonly<Record<MinionArchetype, string>> = {
      melee: '夜潮步卒',
      ranged: '蚀影弓手',
      siege: '破垣攻城车',
      flying: '夜蝠掠空者',
      shield: '玄冥盾卫',
      bomber: '黯火自爆体',
      healer: '幽烛祭司',
      elite: '夜潮精锐',
    };
    const towerReferenceRadius = 32;
    const maxHeroRadius = Math.max(...HERO_LIST.map((h) => h.baseStats.radius));
    for (const archetype of expectedArchetypes) {
      const minion = getMinionDefinition(archetype);
      expect(minion.name).toBe(expectedMinionNames[archetype]);
      expect(minion.attackRange).toBeGreaterThan(minion.radius + towerReferenceRadius);
      expect(minion.attackRange).toBeGreaterThan(minion.radius + maxHeroRadius);
    }
  });

  it('enforces specialized minion trait fields and exclusivity (flying, siege, shield, bomber, healer)', () => {
    const flying = getMinionDefinition('flying');
    expect(flying.isFlying).toBe(true);

    const siege = getMinionDefinition('siege');
    expect(siege.prioritizesTowers).toBe(true);

    const shield = getMinionDefinition('shield');
    expect(shield.frontDamageReduction).toBe(0.45);
    expect(shield.frontDamageReduction ?? 0).toBeGreaterThan(0);
    expect(shield.frontDamageReduction ?? 1).toBeLessThan(1);

    const bomber = getMinionDefinition('bomber');
    expect(bomber.explodeRadius).toBeDefined();
    expect(bomber.explodeDamage).toBeDefined();
    expect(bomber.explodeRadius ?? 0).toBeGreaterThan(0);
    expect(bomber.explodeDamage ?? 0).toBeGreaterThan(0);

    const healer = getMinionDefinition('healer');
    expect(healer.healRadius).toBeDefined();
    expect(healer.healAmount).toBeDefined();
    expect(healer.healInterval).toBeDefined();
    expect(healer.healRadius ?? 0).toBeGreaterThan(0);
    expect(healer.healAmount ?? 0).toBeGreaterThan(0);
    expect(healer.healInterval ?? 0).toBeGreaterThan(0);

    for (const minion of MINION_LIST) {
      if (minion.archetype !== 'flying') {
        expect(minion.isFlying).toBe(false);
      }
      if (minion.archetype !== 'siege') {
        expect(minion.prioritizesTowers).toBe(false);
      }
      if (minion.archetype !== 'shield') {
        expect(minion.frontDamageReduction).toBeUndefined();
      }
      if (minion.archetype !== 'bomber') {
        expect(minion.explodeRadius).toBeUndefined();
        expect(minion.explodeDamage).toBeUndefined();
      }
      if (minion.archetype !== 'healer') {
        expect(minion.healRadius).toBeUndefined();
        expect(minion.healAmount).toBeUndefined();
        expect(minion.healInterval).toBeUndefined();
      }
    }
  });

  it('defines all 4 elite affixes with distinct Night Tide colors and clear mechanical modifiers', () => {
    expect(ELITE_AFFIX_LIST).toHaveLength(4);
    expect(Object.keys(ELITE_AFFIX_MAP).sort()).toEqual([...expectedAffixes].sort());

    const heroColors = new Set(HERO_LIST.map((h) => h.signatureColor.toUpperCase()));
    const expectedAffixNames: Readonly<Record<EliteAffix, string>> = {
      frenzy: '狂暴',
      fortified: '坚韧',
      swift: '迅捷',
      splitter: '分裂',
    };

    const colors = new Set<string>();
    for (const affix of ELITE_AFFIX_LIST) {
      expect(getEliteAffixDefinition(affix.id)).toBe(affix);
      expect(ELITE_AFFIX_MAP[affix.id]).toBe(affix);
      expect(affix.name).toBe(expectedAffixNames[affix.id]);
      expect(affix.description.trim().length).toBeGreaterThan(0);
      expect(affix.color).toMatch(HEX_COLOR_PATTERN);
      expect(isBrightRed(affix.color)).toBe(false);
      expect(heroColors.has(affix.color.toUpperCase())).toBe(false);
      const rgb = parseHexRgb(affix.color);
      expect(rgb.b).toBeGreaterThanOrEqual(95);
      expect(rgb.b).toBeGreaterThan(rgb.g);
      expect(affix.hpMultiplier).toBeGreaterThan(0);
      expect(affix.damageMultiplier).toBeGreaterThan(0);
      expect(affix.speedMultiplier).toBeGreaterThan(0);
      expect(affix.armorBonus).toBeGreaterThanOrEqual(0);
      if (affix.id !== 'splitter') {
        expect(affix.splitCount).toBeUndefined();
      }
      colors.add(affix.color.toUpperCase());
    }
    expect(colors.size).toBe(4);

    expect(getEliteAffixDefinition('frenzy').damageMultiplier).toBeGreaterThan(1);
    expect(getEliteAffixDefinition('fortified').hpMultiplier).toBeGreaterThan(1);
    expect(getEliteAffixDefinition('fortified').armorBonus).toBeGreaterThan(0);
    expect(getEliteAffixDefinition('swift').speedMultiplier).toBeGreaterThan(1);
    expect(getEliteAffixDefinition('splitter').splitCount).toBe(2);
  });

  it('defines all 4 wave bosses at waves 5/10/15/20 with monotonic scaling, Night Tide palette, and 2~3 unique abilities each', () => {
    expect(BOSS_LIST).toHaveLength(4);
    expect(Object.keys(BOSS_MAP).sort()).toEqual([...expectedBossIds].sort());

    const expectedWaves: readonly (5 | 10 | 15 | 20)[] = [5, 10, 15, 20];
    expect(BOSS_LIST.map((b) => b.waveNumber)).toEqual(expectedWaves);

    const expectedBossNames: Readonly<Record<BossId, string>> = {
      boss_ironmaw: '裂垣铁颚',
      boss_duskweaver: '暮影织潮者',
      boss_cinderhusk: '焚夜巨骸',
      boss_eclipse_sovereign: '永夜蚀主',
    };
    const heroColors = new Set(HERO_LIST.map((h) => h.signatureColor.toUpperCase()));

    const abilityIds = new Set<string>();
    const bossColors = new Set<string>();
    let prevBoss: BossDefinition | undefined;

    for (const boss of BOSS_LIST) {
      expect(BOSS_MAP[boss.id]).toBe(boss);
      expect(getBossForWave(boss.waveNumber)).toBe(boss);

      expect(boss.name).toBe(expectedBossNames[boss.id]);
      expect(boss.title.trim().length).toBeGreaterThan(0);
      expect(boss.mechanicSummary.trim().length).toBeGreaterThan(0);
      expect(boss.primaryColor).toMatch(HEX_COLOR_PATTERN);
      expect(isBrightRed(boss.primaryColor)).toBe(false);
      expect(heroColors.has(boss.primaryColor.toUpperCase())).toBe(false);
      const rgb = parseHexRgb(boss.primaryColor);
      expect(rgb.b).toBeGreaterThanOrEqual(95);
      expect(rgb.b).toBeGreaterThan(rgb.g);
      bossColors.add(boss.primaryColor.toUpperCase());

      expect(boss.maxHp).toBeGreaterThan(0);
      expect(boss.attackDamage).toBeGreaterThan(0);
      expect(boss.armor).toBeGreaterThan(0);
      expect(boss.magicResist).toBeGreaterThan(0);
      expect(boss.attackSpeed).toBeGreaterThan(0);
      expect(boss.attackRange).toBeGreaterThan(0);
      expect(boss.moveSpeed).toBeGreaterThan(0);
      expect(boss.radius).toBeGreaterThan(0);
      expect(boss.goldReward).toBeGreaterThan(0);
      expect(boss.xpReward).toBeGreaterThan(0);

      expect(boss.abilities.length).toBeGreaterThanOrEqual(2);
      expect(boss.abilities.length).toBeLessThanOrEqual(3);
      for (const ability of boss.abilities) {
        expect(ability.id.trim().length).toBeGreaterThan(0);
        expect(ability.name.trim().length).toBeGreaterThan(0);
        expect(ability.description.trim().length).toBeGreaterThan(0);
        expect(ability.cooldown).toBeGreaterThan(0);
        abilityIds.add(ability.id);
      }

      if (prevBoss !== undefined) {
        expect(boss.maxHp).toBeGreaterThan(prevBoss.maxHp);
        expect(boss.attackDamage).toBeGreaterThan(prevBoss.attackDamage);
        expect(boss.goldReward).toBeGreaterThan(prevBoss.goldReward);
        expect(boss.xpReward).toBeGreaterThan(prevBoss.xpReward);
      }
      prevBoss = boss;
    }

    expect(bossColors.size).toBe(4);
    const totalAbilities = BOSS_LIST.reduce((sum, b) => sum + b.abilities.length, 0);
    expect(abilityIds.size).toBe(totalAbilities);

    // Exact wave-to-boss mapping
    expect(getBossForWave(5)?.id).toBe('boss_ironmaw');
    expect(getBossForWave(10)?.id).toBe('boss_duskweaver');
    expect(getBossForWave(15)?.id).toBe('boss_cinderhusk');
    expect(getBossForWave(20)?.id).toBe('boss_eclipse_sovereign');

    // Non-boss waves and invalid wave inputs return undefined
    for (const nonBossWave of [
      -5,
      0,
      1,
      4,
      6,
      9,
      11,
      14,
      16,
      19,
      21,
      25,
      5.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(getBossForWave(nonBossWave)).toBeUndefined();
    }
  });

  it('throws on unknown, nullish, or prototype minion/affix lookup and deeply freezes enemy tables', () => {
    expectDeepFrozen(MINION_LIST, 'MINION_LIST');
    expectDeepFrozen(MINION_MAP, 'MINION_MAP');
    expectDeepFrozen(ELITE_AFFIX_LIST, 'ELITE_AFFIX_LIST');
    expectDeepFrozen(ELITE_AFFIX_MAP, 'ELITE_AFFIX_MAP');
    expectDeepFrozen(BOSS_LIST, 'BOSS_LIST');
    expectDeepFrozen(BOSS_MAP, 'BOSS_MAP');

    const melee = getMinionDefinition('melee');
    expect(() => {
      (melee as { maxHp: number }).maxHp = 1;
    }).toThrow(TypeError);
    const ironmaw = BOSS_MAP.boss_ironmaw;
    expect(() => {
      (ironmaw.abilities[0] as { cooldown: number }).cooldown = 0;
    }).toThrow(TypeError);

    for (const badKey of [
      'unknown_creep',
      'toString',
      'constructor',
      '__proto__',
      null,
      undefined,
    ]) {
      expect(() =>
        getMinionDefinition(badKey as unknown as MinionArchetype),
      ).toThrow(/Unknown minion archetype/);
      expect(() =>
        getEliteAffixDefinition(badKey as unknown as EliteAffix),
      ).toThrow(/Unknown elite affix/);
    }
  });
});
