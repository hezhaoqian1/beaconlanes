import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineArchetype,
  type BattlefieldDoctrineId,
  type BattlefieldMapId,
} from '../contracts.ts';
import { createRng } from './rng.ts';

export const DOCTRINE_OFFER_WAVES: readonly number[] = Object.freeze([6, 11]);

export const ALL_DOCTRINE_ARCHETYPES: readonly BattlefieldDoctrineArchetype[] = Object.freeze([
  'fortress',
  'hunter',
  'skirmish',
]);

export const ALL_DOCTRINE_IDS: readonly BattlefieldDoctrineId[] = Object.freeze([
  'rapid_turrets',
  'fortify_craft',
  'beacon_resonance',
  'bounty_warrant',
  'grove_hunter',
  'quartermaster_rebate',
  'companion_protocol',
  'ult_aftershock',
  'woodland_ambush',
]);

export interface DoctrineArchetypeMeta {
  readonly id: BattlefieldDoctrineArchetype;
  readonly label: string;
  readonly shortLabel: string;
  readonly accentHex: string;
}

export const DOCTRINE_ARCHETYPE_META: Readonly<
  Record<BattlefieldDoctrineArchetype, DoctrineArchetypeMeta>
> = Object.freeze({
  fortress: Object.freeze({
    id: 'fortress',
    label: '阵地工匠',
    shortLabel: '阵地',
    accentHex: '#f2b84b',
  }),
  hunter: Object.freeze({
    id: 'hunter',
    label: '狩猎经济',
    shortLabel: '经济',
    accentHex: '#4ce8a9',
  }),
  skirmish: Object.freeze({
    id: 'skirmish',
    label: '游走协同',
    shortLabel: '协同',
    accentHex: '#63dcf2',
  }),
});

/** Single source of truth for all 9 mid-game doctrine numeric parameters. */
export const DOCTRINE_PARAMS = Object.freeze({
  // 1. rapid_turrets — 连弩哨塔
  rapidTurretsAsMult: 1.12,
  rapidTurretsSplashEveryN: 4,
  rapidTurretsSplashRadius: 66,
  rapidTurretsSplashRatio: 0.45,
  // 2. fortify_craft — 紧急加固
  fortifyRepairShield: 200,
  fortifyRepairShieldTicks: 6 * SIM_TICK_RATE,
  fortifyTowerSalvageGold: 75,
  // 3. beacon_resonance — 烽垣共鸣 (flat armor/MR + periodic shield + mana regen; zero linear DR)
  resonanceTowerRadius: 280,
  resonanceAltarExtraRadius: 140,
  resonanceBonusArmor: 10,
  resonanceBonusMr: 10,
  resonanceManaRegenPerSec: 2.5,
  resonanceShieldAmount: 75,
  resonanceShieldDurationTicks: 8 * SIM_TICK_RATE,
  resonanceShieldIntervalTicks: 10 * SIM_TICK_RATE,
  // 4. bounty_warrant — 赏金通缉
  bountyEliteBossMult: 1.45,
  bountyInterestPer100: 6,
  bountyMaxWaveInterest: 50,
  // 5. grove_hunter — 星林猎手
  groveBeastDamageMult: 1.35,
  groveBossDamageMult: 1.15,
  groveBeastBuffDurationMult: 1.45,
  groveBeastSlainTowerHeal: 150,
  // 6. quartermaster_rebate — 军需返利 (rebate on completed buy + next-wave shield; no shop price edits)
  quartermasterRebateGold: 85,
  quartermasterWaveShieldRatio: 0.16,
  quartermasterWaveShieldTicks: 10 * SIM_TICK_RATE,
  // 7. companion_protocol — 随从铁律 (MS + AS + flat armor/MR only, strictly no skill CD reduction or linear DR)
  companionMoveSpeedMult: 1.12,
  companionAttackSpeedMult: 1.12,
  companionBonusArmor: 10,
  companionBonusMr: 10,
  // 8. ult_aftershock — 破阵余波 (respects global MAX_EFFECTIVE_ATTACK_SPEED = 3.0)
  ultAftershockDurationTicks: Math.round(4.5 * SIM_TICK_RATE),
  ultAftershockAsBonus: 0.18,
  ultAftershockShieldDamageMult: 1.3,
  // 9. woodland_ambush — 踏林奔袭
  ambushHasteMagnitude: 0.2,
  ambushHasteTicks: 4 * SIM_TICK_RATE,
  ambushShieldAmount: 85,
  ambushShieldTicks: 4 * SIM_TICK_RATE,
  ambushEmpowerWindowTicks: 5 * SIM_TICK_RATE,
  ambushCooldownTicks: 10 * SIM_TICK_RATE,
  ambushBaseTrueDamage: 65,
  ambushPerLevelTrueDamage: 4,
});

export interface DoctrineConfig {
  readonly id: BattlefieldDoctrineId;
  readonly archetype: BattlefieldDoctrineArchetype;
  readonly label: string;
  readonly badgeLabel: string;
  readonly summary: string;
  readonly detail: string;
  readonly accentHex: string;
}

export const DOCTRINE_CONFIGS: Readonly<Record<BattlefieldDoctrineId, DoctrineConfig>> =
  Object.freeze({
    rapid_turrets: Object.freeze({
      id: 'rapid_turrets',
      archetype: 'fortress',
      label: '连弩哨塔',
      badgeLabel: '连弩哨塔',
      summary: '防塔攻速 +12%，每第 4 发炮击触发范围溅射',
      detail: '所有友方防御塔攻速 +12%，且每第 4 次攻击对目标周围 66 码内敌军造成 45% 物理溅射伤害。',
      accentHex: DOCTRINE_ARCHETYPE_META.fortress.accentHex,
    }),
    fortify_craft: Object.freeze({
      id: 'fortify_craft',
      archetype: 'fortress',
      label: '紧急加固',
      badgeLabel: '紧急加固',
      summary: '修塔附带 6s 200 护盾，破塔返还 +75g 抢修款',
      detail: '每次修塔额外为该塔施加 6 秒 200 点护盾；任意友方防御塔被摧毁时返还 +75g 战损回收金。',
      accentHex: DOCTRINE_ARCHETYPE_META.fortress.accentHex,
    }),
    beacon_resonance: Object.freeze({
      id: 'beacon_resonance',
      archetype: 'fortress',
      label: '烽垣共鸣',
      badgeLabel: '烽垣共鸣',
      summary: '塔/友方星坛圈内双抗 +10、回蓝 +2.5/s 与周期护盾',
      detail: '处于友方防御塔 280 码或友方占领星坛附近时，友军英雄获 +10 护甲/+10 魔抗、+2.5 法力/秒，并每 10 秒刷新 75 点护盾。',
      accentHex: DOCTRINE_ARCHETYPE_META.fortress.accentHex,
    }),
    bounty_warrant: Object.freeze({
      id: 'bounty_warrant',
      archetype: 'hunter',
      label: '赏金通缉',
      badgeLabel: '赏金通缉',
      summary: '首领/精英/巨兽赏金 +45%，利息上限由 25g 提至 50g',
      detail: '击杀首领、精英与林地巨兽基础赏金 +45%；每波结算利息提升至 6g/100g（上限由 25g 提至 50g）。',
      accentHex: DOCTRINE_ARCHETYPE_META.hunter.accentHex,
    }),
    grove_hunter: Object.freeze({
      id: 'grove_hunter',
      archetype: 'hunter',
      label: '星林猎手',
      badgeLabel: '星林猎手',
      summary: '对巨兽 +35% / 首领 +15% 伤，夜佑 +45% 时长且全塔回血',
      detail: '友军对林地巨兽增伤 +35%、对里程碑首领增伤 +15%；击杀巨兽的「星林夜佑」时长 +45%，并立即为全部存活防御塔回复 150 耐久。',
      accentHex: DOCTRINE_ARCHETYPE_META.hunter.accentHex,
    }),
    quartermaster_rebate: Object.freeze({
      id: 'quartermaster_rebate',
      archetype: 'hunter',
      label: '军需返利',
      badgeLabel: '军需返利',
      summary: '合成成品装返现 +85g，每波开波全队获 16% 护盾',
      detail: '每购入 1 件成品装备立返 +85g 军需补贴（不改商店标价）；此后每波开波瞬间全队存活英雄获 10 秒 16% 最大生命护盾。',
      accentHex: DOCTRINE_ARCHETYPE_META.hunter.accentHex,
    }),
    companion_protocol: Object.freeze({
      id: 'companion_protocol',
      archetype: 'skirmish',
      label: '随从铁律',
      badgeLabel: '随从铁律',
      summary: '2 名 AI 随从移速/攻速 +12%，且双抗 +10 更耐守线',
      detail: '我方两名 AI 随从英雄移速 +12%、攻速 +12%（遵循全局 3.0 攻速上限）并获 +10 护甲/+10 魔抗，全面强化边路守线与转线支援。',
      accentHex: DOCTRINE_ARCHETYPE_META.skirmish.accentHex,
    }),
    ult_aftershock: Object.freeze({
      id: 'ult_aftershock',
      archetype: 'skirmish',
      label: '破阵余波',
      badgeLabel: '破阵余波',
      summary: '施放 [R] 后 4.5s 全队攻速 +18% 且破盾 +30%',
      detail: '任意友军英雄施放终极技能 [R] 后 4.5 秒内，全队存活英雄攻速 +18%（3.0 封顶）且友军对敌方护盾造成 +30% 破盾伤害。',
      accentHex: DOCTRINE_ARCHETYPE_META.skirmish.accentHex,
    }),
    woodland_ambush: Object.freeze({
      id: 'woodland_ambush',
      archetype: 'skirmish',
      label: '踏林奔袭',
      badgeLabel: '踏林奔袭',
      summary: '跨路穿林获 4s +20% 移速与 85 护盾，下次命中附真伤',
      detail: '波次战斗中跨路或穿越林地/星坛后，英雄获 4 秒 +20% 移速与 85 点护盾，并强化 5 秒内下次普攻/技能附加 65+4×等级 真伤（10 秒冷却）。',
      accentHex: DOCTRINE_ARCHETYPE_META.skirmish.accentHex,
    }),
  });

const DOCTRINES_BY_ARCHETYPE: Readonly<
  Record<BattlefieldDoctrineArchetype, readonly BattlefieldDoctrineId[]>
> = Object.freeze({
  fortress: Object.freeze<readonly BattlefieldDoctrineId[]>([
    'rapid_turrets',
    'fortify_craft',
    'beacon_resonance',
  ]),
  hunter: Object.freeze<readonly BattlefieldDoctrineId[]>([
    'bounty_warrant',
    'grove_hunter',
    'quartermaster_rebate',
  ]),
  skirmish: Object.freeze<readonly BattlefieldDoctrineId[]>([
    'companion_protocol',
    'ult_aftershock',
    'woodland_ambush',
  ]),
});

export function isBattlefieldDoctrineId(value: unknown): value is BattlefieldDoctrineId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(DOCTRINE_CONFIGS, value)
  );
}

export function isDoctrineOfferWave(wave: number): boolean {
  return wave === 6 || wave === 11;
}

export function getDoctrineConfig(id: BattlefieldDoctrineId): DoctrineConfig {
  return DOCTRINE_CONFIGS[id];
}

export function getDoctrineArchetypeMeta(
  archetype: BattlefieldDoctrineArchetype,
): DoctrineArchetypeMeta {
  return DOCTRINE_ARCHETYPE_META[archetype];
}

export function getDoctrinesByArchetype(
  archetype: BattlefieldDoctrineArchetype,
): readonly BattlefieldDoctrineId[] {
  return DOCTRINES_BY_ARCHETYPE[archetype];
}

/**
 * Deterministically draws 3 distinct mid-game doctrine choices (1 from each archetype:
 * fortress / hunter / skirmish) using an isolated PRNG stream derived purely from
 * `(seed, wave, mapId)` so it NEVER perturbs combat `SimWorld.rng` or existing replays.
 */
export function rollDoctrineOffer(
  seed: number,
  wave: number,
  mapId: BattlefieldMapId,
  alreadyActive: readonly BattlefieldDoctrineId[] = [],
): BattlefieldDoctrineId[] {
  const safeSeed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 1;
  const safeWave = Number.isFinite(wave) ? Math.trunc(wave) >>> 0 : 6;
  const mapSalt = mapId === 'twin_altar' ? 0x2a7f1935 : 0x13c57b91;
  let mixed = (safeSeed ^ Math.imul(safeWave, 0x9e3779b1) ^ mapSalt ^ 0x5d0c7e13) >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b) >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35) >>> 0;
  const derivedSeed = ((mixed ^ (mixed >>> 16)) >>> 0) || 1;
  const rng = createRng(derivedSeed);

  const activeSet = new Set<BattlefieldDoctrineId>(alreadyActive);
  const picks: BattlefieldDoctrineId[] = [];
  for (let i = 0; i < ALL_DOCTRINE_ARCHETYPES.length; i++) {
    const archetype = ALL_DOCTRINE_ARCHETYPES[i];
    const pool = DOCTRINES_BY_ARCHETYPE[archetype].filter((id) => !activeSet.has(id));
    if (pool.length > 0) {
      picks.push(rng.pick(pool));
    }
  }
  return picks;
}
