import type { BattlefieldMutatorId } from '../contracts.ts';

export type ActiveBattlefieldMutatorId = Exclude<BattlefieldMutatorId, 'none'>;

export const DEFAULT_MUTATOR: BattlefieldMutatorId = 'none';

export const ACTIVE_MUTATORS: readonly ActiveBattlefieldMutatorId[] = Object.freeze([
  'swift_bounty',
  'fragile_fortress',
  'sky_siege',
  'blood_moon',
]);

export const ALL_MUTATORS: readonly BattlefieldMutatorId[] = Object.freeze([
  'none',
  ...ACTIVE_MUTATORS,
]);

const MUTATOR_STORAGE_KEY = 'beaconlanes.mutator.v1';

export interface MutatorStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MutatorConfig {
  readonly id: BattlefieldMutatorId;
  readonly label: string;
  readonly badgeLabel: string;
  readonly description: string;
  /** Bonus starting gold in standard_three_lane mode (exact 0 on none). */
  readonly startingGoldBonus: number;
  /** Ally tower max HP multiplier (exact 1 on none). */
  readonly towerMaxHpMult: number;
  /** Ally tower attack speed multiplier (exact 1 on none). */
  readonly towerAttackSpeedMult: number;
  /** Ally tower repair gold cost (exact 60 on none). */
  readonly towerRepairCost: number;
  /** Ally tower repair heal multiplier (exact 1 on none). */
  readonly towerRepairHealMult: number;
  /** Bonus tower damage multiplier vs flying & siege enemies (exact 1 on none). */
  readonly towerAntiAirSiegeDamageMult: number;
  /** Enemy unit move speed multiplier (exact 1 on none). */
  readonly enemyMoveSpeedMult: number;
  /** Flying & siege enemy max HP multiplier (exact 1 on none). */
  readonly airSiegeHpMult: number;
  /** Flying & siege enemy attack damage multiplier (exact 1 on none). */
  readonly airSiegeDamageMult: number;
  /** Global ally outgoing damage multiplier (exact 1 on none). */
  readonly allyDamageMult: number;
  /** Global enemy outgoing damage multiplier (exact 1 on none). */
  readonly enemyDamageMult: number;
  /** Enemy kill bounty gold multiplier (exact 1 on none). */
  readonly killBountyMult: number;
  /** Wave-end gold interest multiplier (exact 1 on none). */
  readonly waveInterestMult: number;
  /** Woodland Night Beast max HP multiplier (exact 1 on none). */
  readonly beastMaxHpMult: number;
  /** Woodland Night Beast buff duration multiplier (exact 1 on none). */
  readonly beastBuffDurationMult: number;
}

export const MUTATOR_CONFIGS: Readonly<Record<BattlefieldMutatorId, MutatorConfig>> = Object.freeze({
  none: Object.freeze({
    id: 'none',
    label: '标准',
    badgeLabel: '',
    description: '标准守垣规则，无额外战场异象（30%–40% 基准平衡）。',
    startingGoldBonus: 0,
    towerMaxHpMult: 1,
    towerAttackSpeedMult: 1,
    towerRepairCost: 60,
    towerRepairHealMult: 1,
    towerAntiAirSiegeDamageMult: 1,
    enemyMoveSpeedMult: 1,
    airSiegeHpMult: 1,
    airSiegeDamageMult: 1,
    allyDamageMult: 1,
    enemyDamageMult: 1,
    killBountyMult: 1,
    waveInterestMult: 1,
    beastMaxHpMult: 1,
    beastBuffDurationMult: 1,
  }),
  swift_bounty: Object.freeze({
    id: 'swift_bounty',
    label: '疾潮悬赏',
    badgeLabel: '异象·疾潮悬赏',
    description: '敌军移速 +8% 压线更急，但开局 +100g、击杀赏金 +22%、波次利息 +30%，装备成型更快。',
    startingGoldBonus: 100,
    towerMaxHpMult: 1,
    towerAttackSpeedMult: 1,
    towerRepairCost: 60,
    towerRepairHealMult: 1,
    towerAntiAirSiegeDamageMult: 1,
    enemyMoveSpeedMult: 1.08,
    airSiegeHpMult: 1,
    airSiegeDamageMult: 1,
    allyDamageMult: 1,
    enemyDamageMult: 1,
    killBountyMult: 1.22,
    waveInterestMult: 1.3,
    beastMaxHpMult: 1,
    beastBuffDurationMult: 1,
  }),
  fragile_fortress: Object.freeze({
    id: 'fragile_fortress',
    label: '孤垒工匠',
    badgeLabel: '异象·孤垒工匠',
    description: '防塔耐久上限 -10%，但开局 +180g、修塔仅需 35g 且回复 +30%，考验勤修防线。',
    startingGoldBonus: 180,
    towerMaxHpMult: 0.9,
    towerAttackSpeedMult: 1,
    towerRepairCost: 35,
    towerRepairHealMult: 1.3,
    towerAntiAirSiegeDamageMult: 1,
    enemyMoveSpeedMult: 1,
    airSiegeHpMult: 1,
    airSiegeDamageMult: 1,
    allyDamageMult: 1,
    enemyDamageMult: 1,
    killBountyMult: 1,
    waveInterestMult: 1,
    beastMaxHpMult: 1,
    beastBuffDurationMult: 1,
  }),
  sky_siege: Object.freeze({
    id: 'sky_siege',
    label: '空袭重械',
    badgeLabel: '异象·空袭重械',
    description: '飞蝠与攻城车血量 +25%、攻击 +18%，但防塔攻速 +5% 且对空/攻城伤害 +25%。',
    startingGoldBonus: 0,
    towerMaxHpMult: 1,
    towerAttackSpeedMult: 1.05,
    towerRepairCost: 60,
    towerRepairHealMult: 1,
    towerAntiAirSiegeDamageMult: 1.25,
    enemyMoveSpeedMult: 1,
    airSiegeHpMult: 1.25,
    airSiegeDamageMult: 1.18,
    allyDamageMult: 1,
    enemyDamageMult: 1,
    killBountyMult: 1,
    waveInterestMult: 1,
    beastMaxHpMult: 1,
    beastBuffDurationMult: 1,
  }),
  blood_moon: Object.freeze({
    id: 'blood_moon',
    label: '血月锋芒',
    badgeLabel: '异象·血月锋芒',
    description: '敌我伤害同步飙升（友军 +12%、敌军 +14%），且林地巨兽血量 -15%、夜佑时长 +30%。',
    startingGoldBonus: 0,
    towerMaxHpMult: 1,
    towerAttackSpeedMult: 1,
    towerRepairCost: 60,
    towerRepairHealMult: 1,
    towerAntiAirSiegeDamageMult: 1,
    enemyMoveSpeedMult: 1,
    airSiegeHpMult: 1,
    airSiegeDamageMult: 1,
    allyDamageMult: 1.12,
    enemyDamageMult: 1.14,
    killBountyMult: 1,
    waveInterestMult: 1,
    beastMaxHpMult: 0.85,
    beastBuffDurationMult: 1.3,
  }),
});

export function isBattlefieldMutatorId(value: unknown): value is BattlefieldMutatorId {
  return (
    value === 'none' ||
    value === 'swift_bounty' ||
    value === 'fragile_fortress' ||
    value === 'sky_siege' ||
    value === 'blood_moon'
  );
}

export function parseMutator(raw: unknown): BattlefieldMutatorId {
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'standard' || normalized === 'default') {
      return DEFAULT_MUTATOR;
    }
    if (isBattlefieldMutatorId(normalized)) {
      return normalized;
    }
  }
  return DEFAULT_MUTATOR;
}

export function getMutatorConfig(mutator?: BattlefieldMutatorId): MutatorConfig {
  return MUTATOR_CONFIGS[
    mutator && isBattlefieldMutatorId(mutator) ? mutator : DEFAULT_MUTATOR
  ];
}

/**
 * Deterministic daily battlefield mutator mapped from calendar `YYYY-MM-DD`,
 * rotating across the 4 active mutators so every Daily Challenge has a distinct twist.
 */
export function getDailyMutatorForDate(dateKey: string): ActiveBattlefieldMutatorId {
  let h = 0x811c9dc5;
  for (let i = 0; i < dateKey.length; i++) {
    h ^= dateKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ACTIVE_MUTATORS[(h >>> 0) % ACTIVE_MUTATORS.length];
}

function resolveDefaultStorage(): MutatorStorageLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadSavedMutator(
  storage: MutatorStorageLike | null = resolveDefaultStorage(),
): BattlefieldMutatorId {
  if (!storage) {
    return DEFAULT_MUTATOR;
  }
  try {
    return parseMutator(storage.getItem(MUTATOR_STORAGE_KEY));
  } catch {
    return DEFAULT_MUTATOR;
  }
}

export function saveMutator(
  mutator: BattlefieldMutatorId,
  storage: MutatorStorageLike | null = resolveDefaultStorage(),
): void {
  if (!storage || !isBattlefieldMutatorId(mutator)) {
    return;
  }
  try {
    storage.setItem(MUTATOR_STORAGE_KEY, mutator);
  } catch {
    // Ignore storage quota or privacy-mode errors cleanly
  }
}
