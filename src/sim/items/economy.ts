import type { EconomyState } from '../../data/types';

export const STARTING_GOLD = 500;
export const INTEREST_STEP_GOLD = 100;
export const INTEREST_PER_STEP = 5;
export const MAX_INTEREST = 25;
export const LAST_HIT_BONUS_PERCENT = 35;
export const LAST_HIT_BONUS_RATE = LAST_HIT_BONUS_PERCENT / 100;
export const BEAST_BOUNTY_GOLD = 220;
/** M2.2 第 6/12/18 波林地夜幕巨兽三档赏金（与 src/sim/core/beasts.ts 保持一致）。 */
export const BEAST_BOUNTY_BY_WAVE: Readonly<Record<6 | 12 | 18, number>> = Object.freeze({
  6: 180,
  12: 280,
  18: 400,
});

export const TOWER_BONUS_BASE_PER_TOWER = 6;
export const TOWER_BONUS_PER_WAVE_STEP = 2;

export interface PrepInterestResult {
  readonly economy: EconomyState;
  readonly interest: number;
}

export function createEconomyState(
  startingGold: number = STARTING_GOLD,
): EconomyState {
  const initialGold = Number.isFinite(startingGold)
    ? Math.max(0, Math.floor(startingGold))
    : STARTING_GOLD;

  return {
    gold: initialGold,
    totalEarned: initialGold,
    totalSpent: 0,
    lastInterest: 0,
    inventory: [],
  };
}

export function calculatePrepInterest(gold: number): number {
  if (!Number.isFinite(gold) || gold <= 0) {
    return 0;
  }
  const steps = Math.floor(gold / INTEREST_STEP_GOLD);
  return Math.min(MAX_INTEREST, steps * INTEREST_PER_STEP);
}

export function applyPrepInterest(economy: EconomyState): PrepInterestResult {
  const baseGold = Number.isFinite(economy.gold) ? economy.gold : 0;
  const baseEarned = Number.isFinite(economy.totalEarned)
    ? economy.totalEarned
    : 0;
  const interest = calculatePrepInterest(baseGold);
  const nextEconomy: EconomyState = {
    gold: baseGold + interest,
    totalEarned: baseEarned + interest,
    totalSpent: economy.totalSpent,
    lastInterest: interest,
    inventory: [...economy.inventory],
  };
  return {
    economy: nextEconomy,
    interest,
  };
}

export function awardGold(economy: EconomyState, amount: number): EconomyState {
  const baseGold = Number.isFinite(economy.gold) ? economy.gold : 0;
  const baseEarned = Number.isFinite(economy.totalEarned)
    ? economy.totalEarned
    : 0;
  if (!Number.isFinite(amount)) {
    return {
      ...economy,
      gold: baseGold,
      totalEarned: baseEarned,
      inventory: [...economy.inventory],
    };
  }
  const delta = Math.floor(amount);
  if (delta <= 0) {
    return {
      ...economy,
      gold: baseGold,
      totalEarned: baseEarned,
      inventory: [...economy.inventory],
    };
  }
  return {
    gold: baseGold + delta,
    totalEarned: baseEarned + delta,
    totalSpent: economy.totalSpent,
    lastInterest: economy.lastInterest,
    inventory: [...economy.inventory],
  };
}

export function calculateKillGold(
  baseGold: number,
  isLastHit: boolean,
): number {
  if (!Number.isFinite(baseGold) || baseGold <= 0) {
    return 0;
  }
  if (!isLastHit) {
    return Math.floor(baseGold);
  }
  return Math.floor((baseGold * (100 + LAST_HIT_BONUS_PERCENT)) / 100);
}

export function calculateTowerSurvivalBonus(
  survivingTowers: number,
  waveNumber: number,
): number {
  if (!Number.isFinite(survivingTowers) || !Number.isFinite(waveNumber)) {
    return 0;
  }
  const towers = Math.floor(survivingTowers);
  const wave = Math.floor(waveNumber);
  if (towers <= 0 || wave <= 0) {
    return 0;
  }
  const bonusPerTower =
    TOWER_BONUS_BASE_PER_TOWER + wave * TOWER_BONUS_PER_WAVE_STEP;
  return towers * bonusPerTower;
}
