import {
  getHeroDefinition,
  getHeroSkillRankAtLevel,
  HERO_MAP,
} from '../../data/heroes';
import type { HeroId } from '../../data/types';
import {
  MAX_HERO_LEVEL,
  type SimContext,
  type SkillSlot,
  type UnitState,
} from '../contracts';
import {
  computeHeroStats,
  type ComputedHeroStats,
  type ComputeHeroStatsOptions,
} from '../items/stats';

/**
 * 1~15 级升级所需经验（当前等级 → 下一级；15 级满级返回 0）。
 * 节奏目标：第 1 波中段升 2 级解锁 E，第 3 波升 4 级，第 5 波首领前达 6 级解锁大招 R，
 * 第 10 波前后达 9 级全小技能满阶，第 15 波首领前后达 12 级大招质变强化。
 */
export const HERO_XP_TO_NEXT: readonly number[] = Object.freeze([
  0, // index 0 unused
  140, // Lv 1 -> 2
  200, // Lv 2 -> 3
  270, // Lv 3 -> 4
  350, // Lv 4 -> 5
  440, // Lv 5 -> 6
  540, // Lv 6 -> 7
  650, // Lv 7 -> 8
  770, // Lv 8 -> 9
  900, // Lv 9 -> 10
  1040, // Lv 10 -> 11
  1190, // Lv 11 -> 12
  1350, // Lv 12 -> 13
  1520, // Lv 13 -> 14
  1700, // Lv 14 -> 15
  0, // Lv 15 max
]);

export function sanitizeHeroLevel(level: number | undefined): number {
  if (typeof level !== 'number' || !Number.isFinite(level)) {
    return 1;
  }
  return Math.min(MAX_HERO_LEVEL, Math.max(1, Math.floor(level)));
}

export function getXpToNextLevel(level: number): number {
  const clamped = sanitizeHeroLevel(level);
  return HERO_XP_TO_NEXT[clamped] ?? 0;
}

export function getSkillRanksForLevel(level: number): Record<SkillSlot, number> {
  const clamped = sanitizeHeroLevel(level);
  return {
    Q: getHeroSkillRankAtLevel('Q', clamped),
    W: getHeroSkillRankAtLevel('W', clamped),
    E: getHeroSkillRankAtLevel('E', clamped),
    R: getHeroSkillRankAtLevel('R', clamped),
  };
}

export function isCanonicalHeroId(id: string | undefined): id is HeroId {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(HERO_MAP, id);
}

/**
 * 根据英雄当前等级、装备栏与临时增益，将衍生属性同步写回 UnitState。
 * 升级或换装时保持当前生命/法力不会异常溢出或凭空回满。
 */
export function syncHeroUnitStats(
  hero: UnitState,
  options?: ComputeHeroStatsOptions,
): ComputedHeroStats | undefined {
  if (!isCanonicalHeroId(hero.heroId)) {
    return undefined;
  }
  const def = getHeroDefinition(hero.heroId);
  const level = sanitizeHeroLevel(hero.level);
  hero.level = level;
  const computed = computeHeroStats(def, level, hero.items ?? [], options);

  const prevMaxHp = Number.isFinite(hero.maxHp) && hero.maxHp > 0 ? hero.maxHp : computed.maxHp;
  const prevMaxMana =
    Number.isFinite(hero.maxMana) && hero.maxMana > 0 ? hero.maxMana : computed.maxMana;
  const hpGain = Math.max(0, computed.maxHp - prevMaxHp);
  const manaGain = Math.max(0, computed.maxMana - prevMaxMana);
  const currentHp = Number.isFinite(hero.hp) ? hero.hp : hero.alive ? computed.maxHp : 0;
  const currentMana = Number.isFinite(hero.mana) ? hero.mana : computed.maxMana;

  hero.maxHp = computed.maxHp;
  hero.maxMana = computed.maxMana;
  if (hero.alive) {
    // Preserve lethal 0 HP (SimWorld calls onHeroDamageTaken before handleUnitDeath sets alive=false)
    // and preserve sub-1 fractional HP so <60 DPS DoTs can still kill.
    hero.hp = currentHp > 0 ? Math.min(computed.maxHp, currentHp + hpGain) : 0;
  } else {
    hero.hp = Math.min(computed.maxHp, Math.max(0, currentHp));
  }
  hero.mana = Math.min(computed.maxMana, Math.max(0, currentMana + manaGain));

  hero.hpRegen = computed.hpRegen;
  hero.manaRegen = computed.manaRegen;
  hero.attackDamage = computed.attackDamage;
  hero.abilityPower = computed.abilityPower;
  hero.armor = computed.armor;
  hero.magicResist = computed.magicResist;
  hero.attackSpeed = computed.attackSpeed;
  hero.attackRange = computed.attackRange;
  hero.moveSpeed = computed.moveSpeed;
  hero.radius = computed.radius;
  hero.cooldownReduction = computed.cdr;
  hero.lifeSteal = computed.omnivamp;
  hero.armorPen = computed.armorPen;
  hero.magicPen = computed.magicPen;
  hero.tenacity = computed.tenacity;
  hero.skillRanks = getSkillRanksForLevel(level);
  hero.xpToNext = getXpToNextLevel(level);

  return computed;
}

export interface GrantXpResult {
  readonly leveledUp: boolean;
  readonly levelsGained: number;
  readonly newLevel: number;
}

export function grantHeroXp(
  hero: UnitState,
  xpAmount: number,
  ctx?: Pick<SimContext, 'world' | 'emitEvent'>,
  statOptions?: ComputeHeroStatsOptions,
): GrantXpResult {
  const startLevel = sanitizeHeroLevel(hero.level);
  hero.level = startLevel;
  hero.xp = Math.max(0, typeof hero.xp === 'number' && Number.isFinite(hero.xp) ? hero.xp : 0);
  hero.xpToNext = getXpToNextLevel(startLevel);

  if (!Number.isFinite(xpAmount) || xpAmount <= 0 || startLevel >= MAX_HERO_LEVEL) {
    if (startLevel >= MAX_HERO_LEVEL) {
      hero.xp = 0;
      hero.xpToNext = 0;
    }
    return { leveledUp: false, levelsGained: 0, newLevel: startLevel };
  }

  hero.xp += Math.floor(xpAmount);
  let level = startLevel;
  let levelsGained = 0;

  while (level < MAX_HERO_LEVEL) {
    const needed = getXpToNextLevel(level);
    if (needed <= 0 || hero.xp < needed) {
      break;
    }
    hero.xp -= needed;
    level += 1;
    levelsGained += 1;
    hero.level = level;
    hero.skillRanks = getSkillRanksForLevel(level);
    hero.xpToNext = getXpToNextLevel(level);
    if (ctx) {
      ctx.emitEvent({
        type: 'level_up',
        tick: ctx.world.tick,
        heroId: hero.id,
        newLevel: level,
      });
    }
  }

  if (level >= MAX_HERO_LEVEL) {
    hero.xp = 0;
    hero.xpToNext = 0;
  }

  if (levelsGained > 0) {
    syncHeroUnitStats(hero, statOptions);
  }

  return {
    leveledUp: levelsGained > 0,
    levelsGained,
    newLevel: level,
  };
}
