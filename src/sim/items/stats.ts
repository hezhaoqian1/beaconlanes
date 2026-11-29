import { getItemDefinition, isBootMoveSpeedItem } from '../../data/items';
import {
  MAX_HERO_LEVEL,
  type DamageType,
  type HeroDefinition,
  type ItemStats,
} from '../../data/types';

export const MAX_CDR = 0.4;
export const MAX_ARMOR_PEN = 60;
export const MAX_MAGIC_PEN = 60;
export const MAX_OMNIVAMP = 0.5;
export const MAX_TENACITY = 0.6;
export const MAX_ATTACK_SPEED = 3.0;
export const MIN_ATTACK_SPEED = 0.1;

export const ASTRAL_AMPLIFY_MULTIPLIER = 1.18;
export const BLOOD_TIDE_HP_THRESHOLD = 0.5;
export const BLOOD_TIDE_BONUS_AD = 10;
export const BLOOD_TIDE_BONUS_OMNIVAMP = 0.05;
export const RAPID_MARCH_BONUS_MOVE_SPEED = 45;
export const RAPID_MARCH_OUT_OF_COMBAT_SECONDS = 3;
export const STAR_STRIDE_BONUS_MOVE_SPEED = 35;
export const STEADY_MARCH_BONUS_MOVE_SPEED = 35;
export const STEADY_MARCH_SLOW_REDUCTION = 0.3;

export interface ComputeHeroStatsOptions {
  /** Additional flat stat modifiers from active buffs, auras, or debuffs. */
  readonly bonusStats?: ItemStats;
  /** Additional flat attack range modifier. */
  readonly bonusAttackRange?: number;
  /** Multiplicative modifier applied to total attack damage (default 1). */
  readonly attackDamageMultiplier?: number;
  /** Multiplicative modifier applied to total ability power (default 1). */
  readonly abilityPowerMultiplier?: number;
  /** Multiplicative modifier applied to total move speed (default 1; <1 is slow, >1 is haste). */
  readonly moveSpeedMultiplier?: number;
  /** Current HP / maxHp ratio in [0, 1]; used by conditional passives such as `blood_tide`. */
  readonly currentHpRatio?: number;
  /** Whether the hero is out of combat (when `outOfCombatSeconds` is omitted, triggers all out-of-combat boot passives). */
  readonly outOfCombat?: boolean;
  /** Seconds spent out of combat; distinguishes immediate OOC passives (`star_stride`, `steady_march`) from `rapid_march` (3s). */
  readonly outOfCombatSeconds?: number;
}

export interface ComputedHeroStats {
  readonly level: number;
  readonly maxHp: number;
  readonly maxMana: number;
  readonly hpRegen: number;
  readonly manaRegen: number;
  readonly attackDamage: number;
  readonly abilityPower: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly attackSpeed: number;
  readonly bonusAttackSpeedPct: number;
  readonly attackRange: number;
  readonly moveSpeed: number;
  readonly radius: number;
  readonly cdr: number;
  readonly omnivamp: number;
  readonly armorPen: number;
  readonly magicPen: number;
  readonly tenacity: number;
  readonly activePassives: ReadonlySet<string>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOrZero(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function computeHeroStats(
  heroDef: Pick<HeroDefinition, 'baseStats' | 'growthStats'>,
  level: number,
  inventoryIds: readonly string[],
  options?: ComputeHeroStatsOptions,
): ComputedHeroStats {
  const clampedLevel = Number.isFinite(level)
    ? clamp(Math.floor(level), 1, MAX_HERO_LEVEL)
    : 1;
  const growthSteps = clampedLevel - 1;

  const { baseStats, growthStats } = heroDef;

  let maxHp = baseStats.maxHp + growthSteps * growthStats.maxHp;
  let maxMana = baseStats.maxMana + growthSteps * growthStats.maxMana;
  let hpRegen = baseStats.hpRegen + growthSteps * growthStats.hpRegen;
  let manaRegen = baseStats.manaRegen + growthSteps * growthStats.manaRegen;
  let attackDamage =
    baseStats.attackDamage + growthSteps * growthStats.attackDamage;
  let abilityPower =
    baseStats.abilityPower + growthSteps * growthStats.abilityPower;
  let armor = baseStats.armor + growthSteps * growthStats.armor;
  let magicResist =
    baseStats.magicResist + growthSteps * growthStats.magicResist;
  const baseAttackSpeedAtLevel =
    baseStats.attackSpeed + growthSteps * growthStats.attackSpeed;
  let attackRange = baseStats.attackRange;
  let moveSpeed = baseStats.moveSpeed;
  const radius = baseStats.radius;

  let bonusAttackSpeedPct = 0;
  let cdr = 0;
  let omnivamp = 0;
  let armorPen = 0;
  let magicPen = 0;
  let tenacity = 0;

  const activePassives = new Set<string>();

  const applyItemStats = (
    stats: ItemStats,
    includeMoveSpeed: boolean = true,
  ): void => {
    maxHp += finiteOrZero(stats.maxHp);
    maxMana += finiteOrZero(stats.maxMana);
    hpRegen += finiteOrZero(stats.hpRegen);
    manaRegen += finiteOrZero(stats.manaRegen);
    attackDamage += finiteOrZero(stats.attackDamage);
    abilityPower += finiteOrZero(stats.abilityPower);
    armor += finiteOrZero(stats.armor);
    magicResist += finiteOrZero(stats.magicResist);
    bonusAttackSpeedPct += finiteOrZero(stats.attackSpeedPct);
    if (includeMoveSpeed) {
      moveSpeed += finiteOrZero(stats.moveSpeed);
    }
    cdr += finiteOrZero(stats.cdr);
    omnivamp += finiteOrZero(stats.omnivamp);
    armorPen += finiteOrZero(stats.armorPen);
    magicPen += finiteOrZero(stats.magicPen);
    tenacity += finiteOrZero(stats.tenacity);
  };

  let bestMobilityMoveSpeed = 0;

  for (const itemId of inventoryIds) {
    const item = getItemDefinition(itemId);
    if (!item) {
      continue;
    }
    if (isBootMoveSpeedItem(item)) {
      applyItemStats(item.stats, false);
      bestMobilityMoveSpeed = Math.max(
        bestMobilityMoveSpeed,
        finiteOrZero(item.stats.moveSpeed),
      );
    } else {
      applyItemStats(item.stats, true);
    }
    if (item.passiveId) {
      activePassives.add(item.passiveId);
    }
  }

  moveSpeed += bestMobilityMoveSpeed;

  if (options?.bonusStats) {
    applyItemStats(options.bonusStats, true);
  }
  attackRange += finiteOrZero(options?.bonusAttackRange);

  if (
    activePassives.has('blood_tide') &&
    typeof options?.currentHpRatio === 'number' &&
    Number.isFinite(options.currentHpRatio) &&
    options.currentHpRatio >= 0 &&
    options.currentHpRatio < BLOOD_TIDE_HP_THRESHOLD
  ) {
    attackDamage += BLOOD_TIDE_BONUS_AD;
    omnivamp += BLOOD_TIDE_BONUS_OMNIVAMP;
  }

  const rawOocSeconds = options?.outOfCombatSeconds;
  const oocSeconds =
    typeof rawOocSeconds === 'number' && Number.isFinite(rawOocSeconds)
      ? rawOocSeconds
      : undefined;
  const isOutOfCombat =
    options?.outOfCombat === false
      ? false
      : options?.outOfCombat === true ||
        (oocSeconds !== undefined && oocSeconds > 0);
  const isRapidMarchReady =
    options?.outOfCombat === false
      ? false
      : oocSeconds !== undefined
        ? oocSeconds >= RAPID_MARCH_OUT_OF_COMBAT_SECONDS
        : options?.outOfCombat === true;

  let oocBootMoveSpeedBonus = 0;
  if (isRapidMarchReady && activePassives.has('rapid_march')) {
    oocBootMoveSpeedBonus = Math.max(
      oocBootMoveSpeedBonus,
      RAPID_MARCH_BONUS_MOVE_SPEED,
    );
  }
  if (isOutOfCombat) {
    if (activePassives.has('star_stride')) {
      oocBootMoveSpeedBonus = Math.max(
        oocBootMoveSpeedBonus,
        STAR_STRIDE_BONUS_MOVE_SPEED,
      );
      manaRegen = Math.max(0, manaRegen) * 2;
    }
    if (activePassives.has('steady_march')) {
      oocBootMoveSpeedBonus = Math.max(
        oocBootMoveSpeedBonus,
        STEADY_MARCH_BONUS_MOVE_SPEED,
      );
    }
  }
  moveSpeed += oocBootMoveSpeedBonus;

  if (activePassives.has('astral_amplify')) {
    abilityPower = Math.max(0, abilityPower) * ASTRAL_AMPLIFY_MULTIPLIER;
  }

  if (
    typeof options?.attackDamageMultiplier === 'number' &&
    Number.isFinite(options.attackDamageMultiplier)
  ) {
    attackDamage =
      Math.max(0, attackDamage) * Math.max(0, options.attackDamageMultiplier);
  }

  if (
    typeof options?.abilityPowerMultiplier === 'number' &&
    Number.isFinite(options.abilityPowerMultiplier)
  ) {
    abilityPower =
      Math.max(0, abilityPower) * Math.max(0, options.abilityPowerMultiplier);
  }

  if (
    typeof options?.moveSpeedMultiplier === 'number' &&
    Number.isFinite(options.moveSpeedMultiplier)
  ) {
    const rawMoveMult = Math.max(0, options.moveSpeedMultiplier);
    const effectiveMoveMult =
      rawMoveMult < 1 && activePassives.has('steady_march')
        ? 1 - (1 - rawMoveMult) * (1 - STEADY_MARCH_SLOW_REDUCTION)
        : rawMoveMult;
    moveSpeed = Math.max(0, moveSpeed) * effectiveMoveMult;
  }

  const rawAttackSpeed = baseAttackSpeedAtLevel * (1 + bonusAttackSpeedPct);
  const minAttackSpeed = Math.min(MIN_ATTACK_SPEED, baseAttackSpeedAtLevel);
  const attackSpeed =
    baseAttackSpeedAtLevel > 0
      ? clamp(rawAttackSpeed, minAttackSpeed, MAX_ATTACK_SPEED)
      : 0;

  return {
    level: clampedLevel,
    maxHp: Math.max(1, maxHp),
    maxMana: Math.max(0, maxMana),
    hpRegen: Math.max(0, hpRegen),
    manaRegen: Math.max(0, manaRegen),
    attackDamage: Math.max(0, attackDamage),
    abilityPower: Math.max(0, abilityPower),
    armor,
    magicResist,
    attackSpeed,
    bonusAttackSpeedPct,
    attackRange: Math.max(0, attackRange),
    moveSpeed: Math.max(0, moveSpeed),
    radius,
    cdr: clamp(cdr, 0, MAX_CDR),
    omnivamp: clamp(omnivamp, 0, MAX_OMNIVAMP),
    armorPen: clamp(armorPen, 0, MAX_ARMOR_PEN),
    magicPen: clamp(magicPen, 0, MAX_MAGIC_PEN),
    tenacity: clamp(tenacity, 0, MAX_TENACITY),
    activePassives,
  };
}

export function computeEffectiveCooldown(baseCd: number, cdr: number): number {
  if (!Number.isFinite(baseCd) || baseCd <= 0) {
    return 0;
  }
  const effectiveCdr = clamp(finiteOrZero(cdr), 0, MAX_CDR);
  return baseCd * (1 - effectiveCdr);
}

export function computeMitigatedDamage(
  rawDamage: number,
  damageType: DamageType,
  armor: number,
  magicResist: number,
  armorPen: number = 0,
  magicPen: number = 0,
): number {
  if (!Number.isFinite(rawDamage) || rawDamage <= 0) {
    return 0;
  }
  if (damageType === 'true') {
    return rawDamage;
  }

  const resist =
    damageType === 'physical'
      ? finiteOrZero(armor)
      : finiteOrZero(magicResist);
  const penCap = damageType === 'physical' ? MAX_ARMOR_PEN : MAX_MAGIC_PEN;
  const rawPen =
    damageType === 'physical'
      ? finiteOrZero(armorPen)
      : finiteOrZero(magicPen);
  const effectivePen = clamp(rawPen, 0, penCap);

  const effectiveResist = resist > 0 ? Math.max(0, resist - effectivePen) : resist;
  const multiplier =
    effectiveResist >= 0
      ? 100 / (100 + effectiveResist)
      : 2 - 100 / (100 - effectiveResist);

  return rawDamage * multiplier;
}
