import { deepFreeze } from './deepFreeze';
import type {
  BossDefinition,
  BossId,
  EliteAffix,
  EliteAffixDefinition,
  MinionArchetype,
  MinionArchetypeDefinition,
} from './types';

/**
 * 8 种常规夜潮敌兵数据表（第 1 波基线数值，波次成长由战场模拟层统一缩放）。
 * 配色遵循「暗紫色夜潮」主题（深紫/靛紫/暗品红系），与 6 名我方英雄形成鲜明冷暖对比，不使用亮红描边作为主体色。
 */
const MINION_DEFINITIONS: readonly MinionArchetypeDefinition[] = [
  {
    archetype: 'melee',
    name: '夜潮步卒',
    silhouette: 'blade_husk',
    primaryColor: '#5B3A82',
    maxHp: 210,
    attackDamage: 18,
    armor: 10,
    magicResist: 8,
    attackSpeed: 0.95,
    attackRange: 60,
    moveSpeed: 118,
    radius: 14,
    goldReward: 14,
    xpReward: 18,
    isFlying: false,
    prioritizesTowers: false,
    description: '夜潮前锋近战兵，成群沿兵线推进并缠斗我方前排，是兵潮的基础兵力。',
  },
  {
    archetype: 'ranged',
    name: '蚀影弓手',
    silhouette: 'thorn_dart',
    primaryColor: '#70429E',
    maxHp: 135,
    attackDamage: 24,
    armor: 5,
    magicResist: 10,
    attackSpeed: 1.0,
    attackRange: 215,
    moveSpeed: 114,
    radius: 12,
    goldReward: 16,
    xpReward: 20,
    isFlying: false,
    prioritizesTowers: false,
    description: '躲在步卒身后的远程侵蚀射手，身板脆弱但集火伤害极高，适合切入或范围清剿。',
  },
  {
    archetype: 'siege',
    name: '破垣攻城车',
    silhouette: 'battering_hull',
    primaryColor: '#48316D',
    maxHp: 560,
    attackDamage: 48,
    armor: 24,
    magicResist: 14,
    attackSpeed: 0.55,
    attackRange: 230,
    moveSpeed: 84,
    radius: 22,
    goldReward: 42,
    xpReward: 46,
    isFlying: false,
    prioritizesTowers: true,
    description: '重装暗紫攻城重械，优先锁定我方防御塔与烽火台轰击，高甲高伤，必须尽快拦杀。',
  },
  {
    archetype: 'flying',
    name: '夜蝠掠空者',
    silhouette: 'night_bat',
    primaryColor: '#6346A8',
    maxHp: 175,
    attackDamage: 26,
    armor: 8,
    magicResist: 14,
    attackSpeed: 1.1,
    attackRange: 155,
    moveSpeed: 148,
    radius: 14,
    goldReward: 22,
    xpReward: 26,
    isFlying: true,
    prioritizesTowers: false,
    description: '振翼掠空的飞行魔蝠，无视地面阻挡直扑后排与防御塔，易被风翎等对空火力克制。',
  },
  {
    archetype: 'shield',
    name: '玄冥盾卫',
    silhouette: 'bastion_slab',
    primaryColor: '#3E2A63',
    maxHp: 420,
    attackDamage: 20,
    armor: 28,
    magicResist: 18,
    attackSpeed: 0.75,
    attackRange: 64,
    moveSpeed: 92,
    radius: 18,
    goldReward: 28,
    xpReward: 32,
    isFlying: false,
    prioritizesTowers: false,
    frontDamageReduction: 0.45,
    description: '手持玄冥重盾的前排壁垒，来自正面的伤害降低 45%，需绕后输出或以破盾技能瓦解。',
  },
  {
    archetype: 'bomber',
    name: '黯火自爆体',
    silhouette: 'volatile_orb',
    primaryColor: '#82316F',
    maxHp: 150,
    attackDamage: 12,
    armor: 6,
    magicResist: 6,
    attackSpeed: 0.8,
    attackRange: 58,
    moveSpeed: 154,
    radius: 13,
    goldReward: 24,
    xpReward: 28,
    isFlying: false,
    prioritizesTowers: false,
    explodeRadius: 135,
    explodeDamage: 165,
    description: '高速奔袭的黯火躯壳，贴近目标或临终引爆造成半径 135 码范围重创，需远程点杀或沉默打断。',
  },
  {
    archetype: 'healer',
    name: '幽烛祭司',
    silhouette: 'censer_spire',
    primaryColor: '#6B3A8C',
    maxHp: 195,
    attackDamage: 14,
    armor: 8,
    magicResist: 20,
    attackSpeed: 0.8,
    attackRange: 200,
    moveSpeed: 106,
    radius: 14,
    goldReward: 30,
    xpReward: 34,
    isFlying: false,
    prioritizesTowers: false,
    healRadius: 185,
    healAmount: 68,
    healInterval: 4.2,
    description: '随兵潮行进的幽烛祭司，每 4.2 秒治疗半径 185 码内敌军，是刺客与打断技能的首要目标。',
  },
  {
    archetype: 'elite',
    name: '夜潮精锐',
    silhouette: 'crowned_glaive',
    primaryColor: '#522B7A',
    maxHp: 680,
    attackDamage: 44,
    armor: 22,
    magicResist: 20,
    attackSpeed: 1.0,
    attackRange: 74,
    moveSpeed: 124,
    radius: 20,
    goldReward: 65,
    xpReward: 75,
    isFlying: false,
    prioritizesTowers: false,
    description: '携带随机精英词缀的夜潮统领精锐，综合威胁度极高，击杀可获丰厚金币与经验赏金。',
  },
];

export const MINION_LIST: readonly MinionArchetypeDefinition[] =
  deepFreeze(MINION_DEFINITIONS);

export const MINION_MAP: Readonly<Record<MinionArchetype, MinionArchetypeDefinition>> =
  deepFreeze(
    MINION_LIST.reduce(
      (acc, minion) => {
        acc[minion.archetype] = minion;
        return acc;
      },
      {} as Record<MinionArchetype, MinionArchetypeDefinition>,
    ),
  );

/**
 * 4 种精英词缀定义：狂暴、坚韧、迅捷、分裂。
 */
const ELITE_AFFIX_DEFINITIONS: readonly EliteAffixDefinition[] = [
  {
    id: 'frenzy',
    name: '狂暴',
    color: '#9B3B7E',
    description: '攻势极度凶猛，攻击伤害提升 35% 且移速提高 12%，需尽快控场或集火清除。',
    hpMultiplier: 1.0,
    damageMultiplier: 1.35,
    speedMultiplier: 1.12,
    armorBonus: 0,
  },
  {
    id: 'fortified',
    name: '坚韧',
    color: '#4F468F',
    description: '夜石护体，最大生命值提升 45% 并额外获得 18 点护甲，极耐消耗，需破甲或百分比伤害应对。',
    hpMultiplier: 1.45,
    damageMultiplier: 1.0,
    speedMultiplier: 0.94,
    armorBonus: 18,
  },
  {
    id: 'swift',
    name: '迅捷',
    color: '#6D5BD0',
    description: '疾行突进，移动速度提升 35% 且攻击略增，极易绕过前排强冲防御塔，需减速或定身拦截。',
    hpMultiplier: 0.95,
    damageMultiplier: 1.08,
    speedMultiplier: 1.35,
    armorBonus: 0,
  },
  {
    id: 'splitter',
    name: '分裂',
    color: '#7E3AA6',
    description: '阵亡时躯壳沿夜隙裂解，立刻分裂出 2 只小型夜潮分裂体继续推进；在沉默状态下击杀可直接打断裂解（如夜燕 E「暗羽幕」）。',
    hpMultiplier: 1.1,
    damageMultiplier: 1.0,
    speedMultiplier: 1.0,
    armorBonus: 6,
    splitCount: 2,
  },
];

export const ELITE_AFFIX_LIST: readonly EliteAffixDefinition[] =
  deepFreeze(ELITE_AFFIX_DEFINITIONS);

export const ELITE_AFFIX_MAP: Readonly<Record<EliteAffix, EliteAffixDefinition>> =
  deepFreeze(
    ELITE_AFFIX_LIST.reduce(
      (acc, affix) => {
        acc[affix.id] = affix;
        return acc;
      },
      {} as Record<EliteAffix, EliteAffixDefinition>,
    ),
  );

/**
 * 4 名夜潮首领（第 5 / 10 / 15 / 20 波强推一路）。
 */
const BOSS_DEFINITIONS: readonly BossDefinition[] = [
  {
    id: 'boss_ironmaw',
    name: '裂垣铁颚',
    title: '破城巨兽',
    waveNumber: 5,
    primaryColor: '#4A2C72',
    maxHp: 3600,
    attackDamage: 95,
    armor: 28,
    magicResist: 20,
    attackSpeed: 0.72,
    attackRange: 82,
    moveSpeed: 96,
    radius: 32,
    goldReward: 220,
    xpReward: 260,
    mechanicSummary: '第 5 波重甲破塔首领，周期蓄力重捶击退英雄并重创防御塔，护盾未破时会反震击退周围。',
    abilities: [
      {
        id: 'ironmaw_siege_slam',
        name: '破垣重捶',
        cooldown: 10,
        description:
          '蓄力 1.1 秒后朝前方 200 码扇形砸下重击，造成 180 点物理伤害并击退命中英雄；对防御塔额外造成 50% 破城伤害。',
      },
      {
        id: 'ironmaw_carapace',
        name: '玄铁甲壳',
        cooldown: 16,
        description:
          '展开持续 4 秒的 520 点吸收护盾并获得 25% 减伤；若持续结束护盾仍未被击破，震退 180 码内敌人并造成 110 点物理伤害。',
      },
    ],
  },
  {
    id: 'boss_duskweaver',
    name: '暮影织潮者',
    title: '裂隙织命师',
    waveNumber: 10,
    primaryColor: '#5D328A',
    maxHp: 6200,
    attackDamage: 128,
    armor: 32,
    magicResist: 38,
    attackSpeed: 0.85,
    attackRange: 240,
    moveSpeed: 104,
    radius: 30,
    goldReward: 340,
    xpReward: 380,
    mechanicSummary: '第 10 波远程召唤与控场首领，开启次级裂隙增兵并铺设蚀影减速法阵，半血后可向后折跃规避集火。',
    abilities: [
      {
        id: 'duskweaver_rift_call',
        name: '次级裂隙',
        cooldown: 14,
        description:
          '在身侧撕开持续 2 秒的暗紫裂隙，召唤 2 名夜潮步卒与 1 名夜蝠掠空者立刻加入当前兵线推进。',
      },
      {
        id: 'duskweaver_gloom_web',
        name: '暮影织网',
        cooldown: 11,
        description:
          '在敌方防线位置织出半径 190 码的蚀影法阵持续 4 秒，每秒造成 65 点魔法伤害并减速 35%。',
      },
      {
        id: 'duskweaver_veil_shift',
        name: '影幕折跃',
        cooldown: 18,
        description:
          '生命值低于 60% 时激活，向后折跃 220 码拉开距离并在原地触发 160 点范围魔法影爆。',
      },
    ],
  },
  {
    id: 'boss_cinderhusk',
    name: '焚夜巨骸',
    title: '黯火余烬主',
    waveNumber: 15,
    primaryColor: '#6E2A6E',
    maxHp: 9800,
    attackDamage: 168,
    armor: 42,
    magicResist: 34,
    attackSpeed: 0.8,
    attackRange: 110,
    moveSpeed: 102,
    radius: 36,
    goldReward: 480,
    xpReward: 520,
    mechanicSummary: '第 15 波范围灼烧与狂暴首领，周期引爆黯烬震波并抛出自爆余烬，半血狂暴后持续留下焦土。',
    abilities: [
      {
        id: 'cinderhusk_ash_nova',
        name: '黯烬爆发',
        cooldown: 12,
        description:
          '蓄力 1.0 秒后释放半径 240 码黯火震波，造成 260 点魔法伤害并附加 4 秒灼烧（每秒 45 点魔法伤害）。',
      },
      {
        id: 'cinderhusk_ember_spawn',
        name: '余烬裂体',
        cooldown: 15,
        description:
          '向四周兵线抛射 2 枚黯火核，落地 1.2 秒后化为黯火自爆体冲向最近的我方英雄或防御塔。',
      },
      {
        id: 'cinderhusk_pyre_frenzy',
        name: '焚骸狂潮',
        cooldown: 20,
        description:
          '生命值降至 50% 以下触发，6 秒内获得 +30% 攻速与 +20% 移速，并在行进路径留下持续灼伤焦土。',
      },
    ],
  },
  {
    id: 'boss_eclipse_sovereign',
    name: '永夜蚀主',
    title: '终末夜潮君王',
    waveNumber: 20,
    primaryColor: '#3B1F6B',
    maxHp: 15200,
    attackDamage: 220,
    armor: 54,
    magicResist: 50,
    attackSpeed: 0.95,
    attackRange: 170,
    moveSpeed: 108,
    radius: 40,
    goldReward: 800,
    xpReward: 900,
    mechanicSummary: '第 20 波终末首领，兼具多点蚀月轰击、全军夜潮增幅与双阶段护盾破防机制，决定整局胜负。',
    abilities: [
      {
        id: 'eclipse_moonfall',
        name: '蚀月天陨',
        cooldown: 11,
        description:
          '锁定多名英雄与前方防御塔位置，1.2 秒预警后落下 3 道半径 150 码蚀月光柱，每道造成 340 点魔法伤害与 1.0 秒眩晕。',
      },
      {
        id: 'eclipse_night_edict',
        name: '永夜敕令',
        cooldown: 16,
        description:
          '令战场全部存活夜潮单位获得 5 秒 +25% 移速与 +20% 攻速，并在身侧召唤 1 名携带随机词缀的夜潮精锐。',
      },
      {
        id: 'eclipse_umbral_aegis',
        name: '蚀界王冠',
        cooldown: 22,
        description:
          '在 70% 与 35% 生命值阶段展开持续 5 秒的 1600 点永夜护盾；若护盾被击破则令蚀主陷入 2 秒易伤（承受伤害 +25%）。',
      },
    ],
  },
];

export const BOSS_LIST: readonly BossDefinition[] = deepFreeze(BOSS_DEFINITIONS);

export const BOSS_MAP: Readonly<Record<BossId, BossDefinition>> = deepFreeze(
  BOSS_LIST.reduce(
    (acc, boss) => {
      acc[boss.id] = boss;
      return acc;
    },
    {} as Record<BossId, BossDefinition>,
  ),
);

export function getMinionDefinition(archetype: MinionArchetype): MinionArchetypeDefinition {
  if (!Object.prototype.hasOwnProperty.call(MINION_MAP, archetype)) {
    throw new Error(`Unknown minion archetype: ${String(archetype)}`);
  }
  return MINION_MAP[archetype];
}

export function getEliteAffixDefinition(id: EliteAffix): EliteAffixDefinition {
  if (!Object.prototype.hasOwnProperty.call(ELITE_AFFIX_MAP, id)) {
    throw new Error(`Unknown elite affix: ${String(id)}`);
  }
  return ELITE_AFFIX_MAP[id];
}

export function getBossForWave(wave: number): BossDefinition | undefined {
  if (!Number.isInteger(wave)) {
    return undefined;
  }
  return BOSS_LIST.find((boss) => boss.waveNumber === wave);
}
