import type { ItemCategory, ItemDefinition } from './types';

export type BasicItemId =
  | 'iron_blade'
  | 'swift_bowstring'
  | 'star_shard'
  | 'mana_bell'
  | 'oak_buckler'
  | 'bronze_plate'
  | 'wind_boots'
  | 'ember_fang';

export type FinishedItemId =
  | 'breaker_greatsword'
  | 'gale_recurve'
  | 'crimson_cleaver'
  | 'night_stiletto'
  | 'astral_scepter'
  | 'void_prism'
  | 'chronicle_codex'
  | 'beacon_censer'
  | 'fortress_cuirass'
  | 'bastion_aegis'
  | 'warden_mantle'
  | 'ember_heart'
  | 'strider_greaves'
  | 'starstep_boots'
  | 'steadfast_treads'
  | 'beacon_horn';

export type ItemId = BasicItemId | FinishedItemId;

function freezeItem(item: ItemDefinition): ItemDefinition {
  Object.freeze(item.recipe);
  Object.freeze(item.stats);
  return Object.freeze(item);
}

const BASIC_ITEM_DEFINITIONS: readonly ItemDefinition[] = [
  {
    id: 'iron_blade',
    name: '精铁短刃',
    tier: 1,
    category: 'attack',
    cost: 300,
    recipe: [],
    combineCost: 0,
    stats: {
      attackDamage: 14,
    },
    iconShape: 'short_blade',
    accentColor: '#E07A5F',
  },
  {
    id: 'swift_bowstring',
    name: '疾弦',
    tier: 1,
    category: 'attack',
    cost: 300,
    recipe: [],
    combineCost: 0,
    stats: {
      attackSpeedPct: 0.18,
    },
    iconShape: 'bowstring',
    accentColor: '#F4A261',
  },
  {
    id: 'star_shard',
    name: '星尘碎晶',
    tier: 1,
    category: 'magic',
    cost: 300,
    recipe: [],
    combineCost: 0,
    stats: {
      abilityPower: 22,
    },
    iconShape: 'star_crystal',
    accentColor: '#60A5FA',
  },
  {
    id: 'mana_bell',
    name: '清心铜铃',
    tier: 1,
    category: 'utility',
    cost: 280,
    recipe: [],
    combineCost: 0,
    stats: {
      maxMana: 120,
      manaRegen: 2.5,
      cdr: 0.08,
    },
    iconShape: 'brass_bell',
    accentColor: '#93C5FD',
  },
  {
    id: 'oak_buckler',
    name: '玄木圆盾',
    tier: 1,
    category: 'defense',
    cost: 300,
    recipe: [],
    combineCost: 0,
    stats: {
      maxHp: 180,
    },
    iconShape: 'oak_shield',
    accentColor: '#4ADE80',
  },
  {
    id: 'bronze_plate',
    name: '青铜甲片',
    tier: 1,
    category: 'defense',
    cost: 320,
    recipe: [],
    combineCost: 0,
    stats: {
      armor: 18,
      magicResist: 14,
    },
    iconShape: 'plate_shard',
    accentColor: '#C89B54',
  },
  {
    id: 'wind_boots',
    name: '行风草履',
    tier: 1,
    category: 'mobility',
    cost: 260,
    recipe: [],
    combineCost: 0,
    stats: {
      moveSpeed: 35,
    },
    iconShape: 'wind_sandal',
    accentColor: '#2DD4BF',
  },
  {
    id: 'ember_fang',
    name: '余烬利齿',
    tier: 1,
    category: 'utility',
    cost: 350,
    recipe: [],
    combineCost: 0,
    stats: {
      attackDamage: 8,
      omnivamp: 0.08,
    },
    iconShape: 'ember_fang',
    accentColor: '#FB7185',
  },
];

const FINISHED_ITEM_DEFINITIONS: readonly ItemDefinition[] = [
  {
    id: 'breaker_greatsword',
    name: '破城重剑',
    tier: 2,
    category: 'attack',
    cost: 1200,
    recipe: ['iron_blade', 'iron_blade'],
    combineCost: 600,
    stats: {
      attackDamage: 45,
      armorPen: 18,
    },
    passiveId: 'siege_breaker',
    passiveName: '破垒',
    passiveDesc: '唯一被动：对护盾、盾兵和攻城车额外造成 20% 伤害。',
    iconShape: 'greatsword',
    accentColor: '#D97706',
  },
  {
    id: 'gale_recurve',
    name: '追风反曲弓',
    tier: 2,
    category: 'attack',
    cost: 1150,
    recipe: ['iron_blade', 'swift_bowstring'],
    combineCost: 550,
    stats: {
      attackDamage: 24,
      attackSpeedPct: 0.38,
      moveSpeed: 15,
    },
    passiveId: 'triple_volley',
    passiveName: '连矢',
    passiveDesc: '唯一被动：每第 3 次普攻附带目标 4% 当前生命值的额外物理伤害（单次上限 85）。',
    iconShape: 'recurve_bow',
    accentColor: '#F59E0B',
  },
  {
    id: 'crimson_cleaver',
    name: '赤潮饮血刃',
    tier: 2,
    category: 'attack',
    cost: 1250,
    recipe: ['iron_blade', 'ember_fang'],
    combineCost: 600,
    stats: {
      attackDamage: 42,
      omnivamp: 0.11,
    },
    passiveId: 'blood_tide',
    passiveName: '浴潮',
    passiveDesc: '唯一被动：生命值低于 50% 时，额外获得 +5% 全能吸血与 +10 攻击力。',
    iconShape: 'crimson_blade',
    accentColor: '#BE6B8A',
  },
  {
    id: 'night_stiletto',
    name: '暗夜穿云刺',
    tier: 2,
    category: 'attack',
    cost: 1200,
    recipe: ['swift_bowstring', 'ember_fang'],
    combineCost: 550,
    stats: {
      attackDamage: 20,
      attackSpeedPct: 0.22,
      armorPen: 12,
      omnivamp: 0.08,
      cdr: 0.1,
    },
    passiveId: 'ambush_edge',
    passiveName: '绝影',
    passiveDesc: '唯一被动：对生命值高于 70% 的精英、首领或夜幕巨兽的首击额外造成 15% 伤害（冷却 6 秒）。',
    iconShape: 'stiletto',
    accentColor: '#38BDF8',
  },
  {
    id: 'astral_scepter',
    name: '星图权杖',
    tier: 2,
    category: 'magic',
    cost: 1250,
    recipe: ['star_shard', 'star_shard'],
    combineCost: 650,
    stats: {
      abilityPower: 72,
      maxMana: 150,
    },
    passiveId: 'astral_amplify',
    passiveName: '星辉增幅',
    passiveDesc: '唯一被动：总法术强度额外提高 18%。',
    iconShape: 'astral_scepter',
    accentColor: '#F5C443',
  },
  {
    id: 'void_prism',
    name: '破界星棱',
    tier: 2,
    category: 'magic',
    cost: 1200,
    recipe: ['star_shard', 'ember_fang'],
    combineCost: 550,
    stats: {
      attackDamage: 8,
      abilityPower: 48,
      magicPen: 20,
      omnivamp: 0.1,
    },
    passiveId: 'shatter_resist',
    passiveName: '蚀甲星光',
    passiveDesc: '唯一被动：技能命中敌人时在 3 秒内降低其 15% 魔抗。',
    iconShape: 'void_prism',
    accentColor: '#A78BFA',
  },
  {
    id: 'chronicle_codex',
    name: '编年星典',
    tier: 2,
    category: 'magic',
    cost: 1100,
    recipe: ['star_shard', 'mana_bell'],
    combineCost: 520,
    stats: {
      abilityPower: 45,
      maxMana: 240,
      manaRegen: 4.5,
      cdr: 0.18,
    },
    passiveId: 'spellblade_verse',
    passiveName: '连章',
    passiveDesc: '唯一被动：施放技能后下次普攻附带 25 + 25% 法强的额外魔法伤害（冷却 2 秒）。',
    iconShape: 'star_codex',
    accentColor: '#3B82F6',
  },
  {
    id: 'beacon_censer',
    name: '烽火祝祷炉',
    tier: 2,
    category: 'utility',
    cost: 1050,
    recipe: ['mana_bell', 'oak_buckler'],
    combineCost: 470,
    stats: {
      maxHp: 300,
      maxMana: 240,
      manaRegen: 4.8,
      cdr: 0.16,
    },
    passiveId: 'ember_blessing',
    passiveName: '薪火相传',
    passiveDesc: '唯一被动：施加的治疗和护盾效果提高 22%（对防御塔护盾 +11%），受助友军英雄/小兵 3 秒内攻速 +12%。',
    iconShape: 'beacon_censer',
    accentColor: '#FFF3B0',
  },
  {
    id: 'fortress_cuirass',
    name: '烽垣重铠',
    tier: 2,
    category: 'defense',
    cost: 1150,
    recipe: ['oak_buckler', 'bronze_plate'],
    combineCost: 530,
    stats: {
      maxHp: 420,
      armor: 42,
      magicResist: 24,
    },
    passiveId: 'iron_thorns',
    passiveName: '铁壁反震',
    passiveDesc: '唯一被动：受近战伤害时反震 14 + 1.5% 最大生命值的魔法伤害并降低攻击者 15% 攻速 2 秒。',
    iconShape: 'fortress_cuirass',
    accentColor: '#D8A24A',
  },
  {
    id: 'bastion_aegis',
    name: '星磐卫盾',
    tier: 2,
    category: 'defense',
    cost: 1200,
    recipe: ['bronze_plate', 'bronze_plate'],
    combineCost: 560,
    stats: {
      maxHp: 240,
      armor: 48,
      magicResist: 45,
    },
    passiveId: 'lifeline_bastion',
    passiveName: '镇岳',
    passiveDesc: '唯一被动：生命值跌破 35% 时生成 220 + 18% 最大生命值的护盾，持续 4 秒（冷却 35 秒）。',
    iconShape: 'bastion_aegis',
    accentColor: '#94A3B8',
  },
  {
    id: 'warden_mantle',
    name: '坚韧战袍',
    tier: 2,
    category: 'defense',
    cost: 1050,
    recipe: ['oak_buckler', 'mana_bell'],
    combineCost: 470,
    stats: {
      maxHp: 300,
      maxMana: 180,
      manaRegen: 2.5,
      cdr: 0.1,
      tenacity: 0.25,
    },
    passiveId: 'unyielding_mend',
    passiveName: '不屈',
    passiveDesc: '唯一被动：受到控制效果或单次 ≥12% 最大生命高额伤害时回复 6% 最大生命值（冷却 8 秒）。',
    iconShape: 'warden_mantle',
    accentColor: '#34D399',
  },
  {
    id: 'ember_heart',
    name: '余烬暖心甲',
    tier: 2,
    category: 'defense',
    cost: 1150,
    recipe: ['oak_buckler', 'ember_fang'],
    combineCost: 500,
    stats: {
      maxHp: 360,
      attackDamage: 20,
      omnivamp: 0.08,
    },
    passiveId: 'cinder_aura',
    passiveName: '燃血',
    passiveDesc: '唯一被动：每秒对周围近身敌人造成 10 + 1% 最大生命值的持续魔法灼烧。',
    iconShape: 'ember_heart',
    accentColor: '#F97316',
  },
  {
    id: 'strider_greaves',
    name: '奔雷行军靴',
    tier: 2,
    category: 'mobility',
    cost: 1000,
    recipe: ['wind_boots', 'swift_bowstring'],
    combineCost: 440,
    stats: {
      moveSpeed: 65,
      attackSpeedPct: 0.28,
      attackDamage: 10,
    },
    passiveId: 'rapid_march',
    passiveName: '疾行支援',
    passiveDesc: '唯一被动：脱战 3 秒后移速额外 +45（鞋履移速与脱战移速均取最高值，不叠加）。',
    iconShape: 'strider_greaves',
    accentColor: '#22D3EE',
  },
  {
    id: 'starstep_boots',
    name: '踏星法履',
    tier: 2,
    category: 'mobility',
    cost: 1000,
    recipe: ['wind_boots', 'mana_bell'],
    combineCost: 460,
    stats: {
      moveSpeed: 60,
      abilityPower: 20,
      cdr: 0.15,
      maxMana: 180,
      manaRegen: 3.5,
    },
    passiveId: 'star_stride',
    passiveName: '星途',
    passiveDesc: '唯一被动：脱战时法力回复翻倍且移速额外 +35（鞋履移速与脱战移速均取最高值，不叠加）。',
    iconShape: 'starstep_boots',
    accentColor: '#818CF8',
  },
  {
    id: 'steadfast_treads',
    name: '磐步铁靴',
    tier: 2,
    category: 'mobility',
    cost: 1000,
    recipe: ['wind_boots', 'bronze_plate'],
    combineCost: 420,
    stats: {
      moveSpeed: 50,
      armor: 22,
      magicResist: 22,
      tenacity: 0.25,
    },
    passiveId: 'steady_march',
    passiveName: '稳行',
    passiveDesc: '唯一被动：受减速效果削弱 30%，脱战移速额外 +35（鞋履移速与脱战移速均取最高值，不叠加）。',
    iconShape: 'steadfast_treads',
    accentColor: '#A8A29E',
  },
  {
    id: 'beacon_horn',
    name: '烽火传令号',
    tier: 2,
    category: 'utility',
    cost: 1050,
    recipe: ['wind_boots', 'oak_buckler'],
    combineCost: 490,
    stats: {
      moveSpeed: 55,
      maxHp: 280,
      cdr: 0.1,
    },
    passiveId: 'rally_aura',
    passiveName: '驰援光环',
    passiveDesc: '唯一被动：周围友军移速 +20；位于防御塔 260 码内时提升该塔 12% 攻速（行风草履派生移速与鞋履取最高值，不叠加）。',
    iconShape: 'beacon_horn',
    accentColor: '#FBBF24',
  },
];

export const BASIC_ITEMS: readonly ItemDefinition[] = Object.freeze(
  BASIC_ITEM_DEFINITIONS.map(freezeItem),
);

export const FINISHED_ITEMS: readonly ItemDefinition[] = Object.freeze(
  FINISHED_ITEM_DEFINITIONS.map(freezeItem),
);

export const ITEM_LIST: readonly ItemDefinition[] = Object.freeze([
  ...BASIC_ITEMS,
  ...FINISHED_ITEMS,
]);

const itemMapBuilder: Record<string, ItemDefinition> = {};
for (const item of ITEM_LIST) {
  itemMapBuilder[item.id] = item;
}

export const ITEM_MAP: Readonly<Record<string, ItemDefinition>> =
  Object.freeze(itemMapBuilder);

export function getItemDefinition(id: string): ItemDefinition | undefined {
  if (!Object.prototype.hasOwnProperty.call(ITEM_MAP, id)) {
    return undefined;
  }
  return ITEM_MAP[id];
}

export function getItemsByCategory(
  category: ItemCategory,
): readonly ItemDefinition[] {
  return ITEM_LIST.filter((item) => item.category === category);
}

export function getUpgradesFromItem(basicId: string): readonly ItemDefinition[] {
  if (!Object.prototype.hasOwnProperty.call(ITEM_MAP, basicId)) {
    return [];
  }
  return FINISHED_ITEMS.filter((item) => item.recipe.includes(basicId));
}

/**
 * 判定装备是否属于「行风草履」派生鞋履移速体系（含 `wind_boots`、全部 `mobility` 鞋履与 `beacon_horn`）。
 * 该体系装备的平铺移速在角色属性汇总时统一取最高值，杜绝多鞋 / 多传令号移速超模。
 */
export function isBootMoveSpeedItem(
  item: Pick<ItemDefinition, 'id' | 'category' | 'recipe'>,
): boolean {
  return (
    item.category === 'mobility' ||
    item.id === 'wind_boots' ||
    item.recipe.includes('wind_boots')
  );
}
