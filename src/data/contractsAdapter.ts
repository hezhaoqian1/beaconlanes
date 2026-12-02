import type {
  HeroDefinition as ContractHeroDefinition,
  HeroId as ContractHeroId,
  HeroSilhouette as ContractHeroSilhouette,
  ItemDefinition as ContractItemDefinition,
  ItemId as ContractItemId,
  ItemStatBonus,
  SkillDefinition as ContractSkillDefinition,
  SkillSlot,
  SkillTargetType as ContractSkillTargetType,
} from '../sim/contracts';
import { deepFreeze } from './deepFreeze';
import { HERO_MAP } from './heroes';
import { ITEM_MAP } from './items';
import type {
  HeroDefinition,
  HeroId,
  HeroSilhouette,
  ItemDefinition,
  SkillDefinition,
  SkillTargetType,
} from './types';

export function toContractSilhouette(silhouette: HeroSilhouette): ContractHeroSilhouette {
  // Phase A transitional bridge until contracts.ts adds 'compass' in Phase B.
  return silhouette === 'compass' ? 'star' : silhouette;
}

const STRICT_HEX_COLOR_RE = /^#?[0-9A-Fa-f]{6}$/;

export function parseHexColor(hex: string): number {
  if (!STRICT_HEX_COLOR_RE.test(hex)) {
    return 0xffffff;
  }
  const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
  return Number.parseInt(normalized, 16);
}

function mapSkillTargetType(targetType: SkillTargetType): ContractSkillTargetType {
  return targetType === 'enemy_unit' ? 'unit' : targetType;
}

function formatContractPercent(ratio: number): string {
  const pct = Math.round(ratio * 10000) / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(2))}%`;
}

function formatContractSkillFormula(skill: SkillDefinition): string {
  const values = Array.isArray(skill.baseValues)
    ? skill.baseValues.filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
      )
    : [];
  const isPercentBase = values.length > 0 && values.every((v) => v > 0 && v < 1);
  const parts: string[] = [];
  if (isPercentBase) {
    parts.push(`${values.map(formatContractPercent).join('/')}目标最大生命`);
  } else if (values.length > 0) {
    parts.push(
      values
        .map((v) => {
          const rounded = Math.round(v * 100) / 100;
          return Number.isInteger(rounded) ? String(rounded) : String(Number(rounded.toFixed(2)));
        })
        .join('/'),
    );
  }
  if (typeof skill.adRatio === 'number' && Number.isFinite(skill.adRatio) && skill.adRatio > 0) {
    parts.push(`${formatContractPercent(skill.adRatio)}攻击`);
  }
  if (typeof skill.apRatio === 'number' && Number.isFinite(skill.apRatio) && skill.apRatio > 0) {
    parts.push(`${formatContractPercent(skill.apRatio)}法强`);
  }
  if (typeof skill.hpRatio === 'number' && Number.isFinite(skill.hpRatio) && skill.hpRatio > 0) {
    parts.push(`${formatContractPercent(skill.hpRatio)}最大生命`);
  }
  return parts.join('+');
}

function toContractSkillDefinition(skill: SkillDefinition): ContractSkillDefinition {
  const formula = formatContractSkillFormula(skill);
  const formulaSegment = formula ? `［数值：${formula}］` : '';
  const upgradeSegment = skill.upgradeNote ? ` 阶位：${skill.upgradeNote}` : '';
  const base: ContractSkillDefinition = {
    slot: skill.slot,
    id: skill.id,
    name: skill.name,
    description: `${skill.summary}${formulaSegment}${upgradeSegment}（何时施放：${skill.whenToCast}；何时留手：${skill.whenNotToCast}）`,
    targetType: mapSkillTargetType(skill.targetType),
    range: skill.range,
    cooldowns: [...skill.cooldown],
    manaCosts: [...skill.manaCost],
    unlockLevel: skill.unlockLevel,
  };
  if (skill.radius !== undefined) {
    return { ...base, radius: skill.radius };
  }
  return base;
}

/**
 * Converts HeroDefinition into the shared src/sim/contracts.ts shape, including all 9
 * HeroGrowthStats fields (abilityPowerPerLevel, hpRegenPerLevel, manaRegenPerLevel).
 * Authoritative hero stat aggregation runs through computeHeroStats / syncHeroUnitStats.
 */
export function toContractHeroDefinition(hero: HeroDefinition): ContractHeroDefinition {
  const skills: Record<SkillSlot, ContractSkillDefinition> = {
    Q: toContractSkillDefinition(hero.skills.Q),
    W: toContractSkillDefinition(hero.skills.W),
    E: toContractSkillDefinition(hero.skills.E),
    R: toContractSkillDefinition(hero.skills.R),
  };

  return deepFreeze({
    id: hero.id,
    name: hero.name,
    title: hero.title,
    role: hero.role,
    accentColor: parseHexColor(hero.signatureColor),
    silhouette: toContractSilhouette(hero.silhouette),
    baseStats: {
      maxHp: hero.baseStats.maxHp,
      hpRegen: hero.baseStats.hpRegen,
      maxMana: hero.baseStats.maxMana,
      manaRegen: hero.baseStats.manaRegen,
      attackDamage: hero.baseStats.attackDamage,
      abilityPower: hero.baseStats.abilityPower,
      armor: hero.baseStats.armor,
      magicResist: hero.baseStats.magicResist,
      attackSpeed: hero.baseStats.attackSpeed,
      attackRange: hero.baseStats.attackRange,
      moveSpeed: hero.baseStats.moveSpeed,
      radius: hero.baseStats.radius,
      cooldownReduction: 0,
      lifeSteal: 0,
      armorPen: 0,
      magicPen: 0,
      tenacity: 0,
    },
    growth: {
      hpPerLevel: hero.growthStats.maxHp,
      manaPerLevel: hero.growthStats.maxMana,
      attackDamagePerLevel: hero.growthStats.attackDamage,
      abilityPowerPerLevel: hero.growthStats.abilityPower,
      hpRegenPerLevel: hero.growthStats.hpRegen,
      manaRegenPerLevel: hero.growthStats.manaRegen,
      armorPerLevel: hero.growthStats.armor,
      magicResistPerLevel: hero.growthStats.magicResist,
      attackSpeedPerLevel: hero.growthStats.attackSpeed,
    },
    passive: {
      id: hero.passive.id,
      name: hero.passive.name,
      description: hero.passive.detail,
    },
    skills,
  });
}

/**
 * Converts ItemDefinition into the shared src/sim/contracts.ts shape.
 * Note: ItemStatBonus.attackSpeed represents fractional bonus AS% (e.g. 0.28 = +28% AS),
 * while armorPen / magicPen are flat penetration values matching contracts.ts v1.1.
 */
export function toContractItemDefinition(item: ItemDefinition): ContractItemDefinition {
  const stats: ItemStatBonus = {};
  if (item.stats.maxHp !== undefined) stats.maxHp = item.stats.maxHp;
  if (item.stats.hpRegen !== undefined) stats.hpRegen = item.stats.hpRegen;
  if (item.stats.maxMana !== undefined) stats.maxMana = item.stats.maxMana;
  if (item.stats.manaRegen !== undefined) stats.manaRegen = item.stats.manaRegen;
  if (item.stats.attackDamage !== undefined) stats.attackDamage = item.stats.attackDamage;
  if (item.stats.abilityPower !== undefined) stats.abilityPower = item.stats.abilityPower;
  if (item.stats.armor !== undefined) stats.armor = item.stats.armor;
  if (item.stats.magicResist !== undefined) stats.magicResist = item.stats.magicResist;
  if (item.stats.attackSpeedPct !== undefined) stats.attackSpeed = item.stats.attackSpeedPct;
  if (item.stats.moveSpeed !== undefined) stats.moveSpeed = item.stats.moveSpeed;
  if (item.stats.cdr !== undefined) stats.cooldownReduction = item.stats.cdr;
  if (item.stats.omnivamp !== undefined) stats.lifeSteal = item.stats.omnivamp;
  if (item.stats.armorPen !== undefined) stats.armorPen = item.stats.armorPen;
  if (item.stats.magicPen !== undefined) stats.magicPen = item.stats.magicPen;
  if (item.stats.tenacity !== undefined) stats.tenacity = item.stats.tenacity;

  const contractItem: ContractItemDefinition = {
    id: item.id,
    name: item.name,
    category: item.category,
    tier: item.tier === 1 ? 'basic' : 'completed',
    cost: item.cost,
    stats,
  };

  if (item.recipe.length > 0) {
    contractItem.recipe = [...item.recipe];
  }
  if (item.passiveDesc !== undefined) {
    contractItem.passiveDesc = item.passiveName
      ? `【${item.passiveName}】${item.passiveDesc}`
      : item.passiveDesc;
  }

  return deepFreeze(contractItem);
}

const CONTRACT_HERO_CACHE: Partial<Record<HeroId, ContractHeroDefinition>> = {};
const CONTRACT_ITEM_CACHE: Record<string, ContractItemDefinition> = {};

export function getContractHeroDefinition(
  heroId: ContractHeroId,
): ContractHeroDefinition | undefined {
  if (!Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    return undefined;
  }
  const canonicalId = heroId as HeroId;
  let cached = CONTRACT_HERO_CACHE[canonicalId];
  if (!cached) {
    cached = toContractHeroDefinition(HERO_MAP[canonicalId]);
    CONTRACT_HERO_CACHE[canonicalId] = cached;
  }
  return cached;
}

export function getContractItemDefinition(
  itemId: ContractItemId,
): ContractItemDefinition | undefined {
  if (!Object.prototype.hasOwnProperty.call(ITEM_MAP, itemId)) {
    return undefined;
  }
  let cached = CONTRACT_ITEM_CACHE[itemId];
  if (!cached) {
    const def = ITEM_MAP[itemId];
    if (!def) {
      return undefined;
    }
    cached = toContractItemDefinition(def);
    CONTRACT_ITEM_CACHE[itemId] = cached;
  }
  return cached;
}
