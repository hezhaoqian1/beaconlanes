import { getItemDefinition } from '../data/items.ts';
import {
  AMBUSH_EDGE_BONUS_DAMAGE_RATIO,
  AMBUSH_EDGE_COOLDOWN_SECONDS,
  AMBUSH_EDGE_HP_THRESHOLD,
  CINDER_AURA_BASE_DPS,
  CINDER_AURA_MAX_HP_RATIO,
  CINDER_AURA_RADIUS,
  EMBER_BLESSING_ATTACK_SPEED_BUFF,
  EMBER_BLESSING_DURATION_SECONDS,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
  IRON_THORNS_AS_SLOW_DURATION_SECONDS,
  IRON_THORNS_AS_SLOW_RATIO,
  IRON_THORNS_BASE_DAMAGE,
  IRON_THORNS_MAX_HP_RATIO,
  LIFELINE_BASTION_HP_THRESHOLD,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  SPELLBLADE_VERSE_COOLDOWN_SECONDS,
  TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
  TRIPLE_VOLLEY_CURRENT_HP_RATIO,
  TRIPLE_VOLLEY_HIT_INTERVAL,
  UNYIELDING_MEND_HEAL_HP_RATIO,
  UNYIELDING_MEND_HEAVY_HIT_HP_RATIO,
} from '../sim/items/passives.ts';
import {
  ASTRAL_AMPLIFY_MULTIPLIER,
  BLOOD_TIDE_BONUS_AD,
  BLOOD_TIDE_BONUS_OMNIVAMP,
  BLOOD_TIDE_HP_THRESHOLD,
} from '../sim/items/stats.ts';

export interface ItemTooltipHeroStats {
  readonly maxHp?: number;
  readonly abilityPower?: number;
  readonly hasEmberBlessing?: boolean;
}

export function formatPercentRatio(ratio: number): string {
  const pct = Math.round(ratio * 10000) / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(2))}%`;
}

const EMBER_BLESSING_BONUS_PCT = formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS);
const EMBER_BLESSING_TOWER_SHIELD_PCT = formatPercentRatio(EMBER_BLESSING_TOWER_SHIELD_BONUS);
const EMBER_BLESSING_AS_PCT = formatPercentRatio(EMBER_BLESSING_ATTACK_SPEED_BUFF);
const IRON_THORNS_SLOW_PCT = formatPercentRatio(IRON_THORNS_AS_SLOW_RATIO);
const BLOOD_TIDE_OMNIVAMP_PCT = formatPercentRatio(BLOOD_TIDE_BONUS_OMNIVAMP);
const ASTRAL_AMPLIFY_PCT = formatPercentRatio(ASTRAL_AMPLIFY_MULTIPLIER - 1);
const TRIPLE_VOLLEY_HP_PCT = formatPercentRatio(TRIPLE_VOLLEY_CURRENT_HP_RATIO);
const AMBUSH_HP_THRESHOLD_PCT = formatPercentRatio(AMBUSH_EDGE_HP_THRESHOLD);
const AMBUSH_BONUS_PCT = formatPercentRatio(AMBUSH_EDGE_BONUS_DAMAGE_RATIO);

/**
 * Formats single-source passive valuation copy for all 10 hero-scaled / tactical finished item passives.
 * Shared across live scoreboard (`当前估值`) and post-match settlement modal (`终局估值`).
 */
export function formatItemPassiveValuation(
  passiveId: string | undefined,
  heroStats: ItemTooltipHeroStats | undefined,
  prefixLabel: string = '当前估值',
): string | null {
  if (!passiveId || !heroStats || typeof heroStats !== 'object') {
    return null;
  }
  const label = prefixLabel.length > 0 ? prefixLabel : '当前估值';
  const hasValidMaxHp =
    typeof heroStats.maxHp === 'number' &&
    Number.isFinite(heroStats.maxHp) &&
    heroStats.maxHp > 0;
  const hasValidAp =
    typeof heroStats.abilityPower === 'number' &&
    Number.isFinite(heroStats.abilityPower) &&
    heroStats.abilityPower >= 0;
  const hasEmberBlessing = Boolean(heroStats.hasEmberBlessing);
  const emberMult = hasEmberBlessing ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS : 1;
  const emberSuffix = hasEmberBlessing ? `，含祝祷+${EMBER_BLESSING_BONUS_PCT}` : '';

  switch (passiveId) {
    case 'lifeline_bastion': {
      if (!hasValidMaxHp) return null;
      const shield = Math.round(
        (LIFELINE_BASTION_SHIELD_BASE + heroStats.maxHp! * LIFELINE_BASTION_SHIELD_HP_RATIO) *
          emberMult,
      );
      const triggerHp = Math.round(heroStats.maxHp! * LIFELINE_BASTION_HP_THRESHOLD);
      return `${label}：护盾约 ${shield}（血量 <${triggerHp} 触发${emberSuffix}）`;
    }
    case 'unyielding_mend': {
      if (!hasValidMaxHp) return null;
      const heal = Math.round(heroStats.maxHp! * UNYIELDING_MEND_HEAL_HP_RATIO * emberMult);
      const heavyHitHp = Math.round(heroStats.maxHp! * UNYIELDING_MEND_HEAVY_HIT_HP_RATIO);
      return `${label}：回复约 ${heal}（受控或单次伤 ≥${heavyHitHp} 触发${emberSuffix}）`;
    }
    case 'spellblade_verse': {
      if (!hasValidAp) return null;
      const bonusMagic = Math.round(
        SPELLBLADE_VERSE_BASE_DAMAGE + heroStats.abilityPower! * SPELLBLADE_VERSE_AP_RATIO,
      );
      return `${label}：附加魔伤约 ${bonusMagic}（税前，冷却 ${SPELLBLADE_VERSE_COOLDOWN_SECONDS}s）`;
    }
    case 'iron_thorns': {
      if (!hasValidMaxHp) return null;
      const reflect = Math.round(
        IRON_THORNS_BASE_DAMAGE + heroStats.maxHp! * IRON_THORNS_MAX_HP_RATIO,
      );
      return `${label}：反震魔伤约 ${reflect}（税前，降攻速 ${IRON_THORNS_SLOW_PCT} 持续 ${IRON_THORNS_AS_SLOW_DURATION_SECONDS}s）`;
    }
    case 'cinder_aura': {
      if (!hasValidMaxHp) return null;
      const burnDps = Math.round(
        CINDER_AURA_BASE_DPS + heroStats.maxHp! * CINDER_AURA_MAX_HP_RATIO,
      );
      return `${label}：每秒灼烧魔伤约 ${burnDps}（税前，${CINDER_AURA_RADIUS}码内）`;
    }
    case 'blood_tide': {
      if (!hasValidMaxHp) return null;
      const triggerHp = Math.round(heroStats.maxHp! * BLOOD_TIDE_HP_THRESHOLD);
      return `${label}：血量 <${triggerHp} 触发（攻击 +${BLOOD_TIDE_BONUS_AD} · 全能吸血 +${BLOOD_TIDE_OMNIVAMP_PCT}）`;
    }
    case 'astral_amplify': {
      if (!hasValidAp || heroStats.abilityPower! <= 0) return null;
      const bonusAp = Math.round(
        heroStats.abilityPower! * (1 - 1 / ASTRAL_AMPLIFY_MULTIPLIER),
      );
      return `${label}：增幅已提供约 +${bonusAp} 法强（总法强 +${ASTRAL_AMPLIFY_PCT}）`;
    }
    case 'triple_volley':
      return `${label}：每 ${TRIPLE_VOLLEY_HIT_INTERVAL} 击附带 ${TRIPLE_VOLLEY_HP_PCT} 目标当前生命物伤（单次上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}）`;
    case 'ambush_edge':
      return `${label}：对 >${AMBUSH_HP_THRESHOLD_PCT} 血精英/首领/巨兽首击 +${AMBUSH_BONUS_PCT} 额外真伤（冷却 ${AMBUSH_EDGE_COOLDOWN_SECONDS}s）`;
    case 'ember_blessing':
      return `${label}：治/盾效果 +${EMBER_BLESSING_BONUS_PCT}（护塔盾 +${EMBER_BLESSING_TOWER_SHIELD_PCT}）· 受助攻速 +${EMBER_BLESSING_AS_PCT}（${EMBER_BLESSING_DURATION_SECONDS}s）`;
    default:
      return null;
  }
}

/**
 * Formats a multi-line plain-text tooltip for an equipped item (header, stats, passive description,
 * and optional hero-scaled passive valuation line).
 */
export function formatHeroItemTooltip(
  itemId: string,
  heroStats?: ItemTooltipHeroStats,
  prefixLabel: string = '当前估值',
): string {
  const def = getItemDefinition(itemId);
  if (!def) {
    return itemId;
  }
  const tierLabel = def.tier === 2 ? '成装' : '基础装';
  const statParts: string[] = [];
  const s = def.stats;
  if (s.attackDamage) statParts.push(`攻击 +${s.attackDamage}`);
  if (s.abilityPower) statParts.push(`法强 +${s.abilityPower}`);
  if (s.maxHp) statParts.push(`生命 +${s.maxHp}`);
  if (s.armor) statParts.push(`护甲 +${s.armor}`);
  if (s.magicResist) statParts.push(`魔抗 +${s.magicResist}`);
  if (s.attackSpeedPct) statParts.push(`攻速 +${Math.round(s.attackSpeedPct * 100)}%`);
  if (s.moveSpeed) statParts.push(`移速 +${s.moveSpeed}`);
  if (s.maxMana) statParts.push(`法力 +${s.maxMana}`);
  if (s.hpRegen) statParts.push(`回血 +${s.hpRegen}/s`);
  if (s.manaRegen) statParts.push(`回蓝 +${s.manaRegen}/s`);
  if (s.cdr) statParts.push(`冷却 +${Math.round(s.cdr * 100)}%`);
  if (s.omnivamp) statParts.push(`全能吸血 +${Math.round(s.omnivamp * 100)}%`);
  if (s.armorPen) statParts.push(`物穿 +${s.armorPen}`);
  if (s.magicPen) statParts.push(`法穿 +${s.magicPen}`);
  if (s.tenacity) statParts.push(`韧性 +${Math.round(s.tenacity * 100)}%`);

  const lines: string[] = [`${def.name}（${tierLabel} · ${def.cost}g）`];
  if (statParts.length > 0) {
    lines.push(statParts.join(' · '));
  }
  if (def.passiveDesc) {
    lines.push(def.passiveName ? `${def.passiveName}：${def.passiveDesc}` : def.passiveDesc);
  }
  if (heroStats && typeof heroStats === 'object') {
    const valuation = formatItemPassiveValuation(def.passiveId, heroStats, prefixLabel);
    if (valuation) {
      lines.push(valuation);
    }
  }
  return lines.join('\n');
}
