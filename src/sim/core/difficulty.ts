export type GameDifficulty = 'easy' | 'normal' | 'hard';

export const DEFAULT_DIFFICULTY: GameDifficulty = 'normal';
export const ALL_DIFFICULTIES: readonly GameDifficulty[] = ['easy', 'normal', 'hard'];

const DIFFICULTY_STORAGE_KEY = 'beaconlanes.difficulty.v1';

export interface DifficultyStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface DifficultyConfig {
  readonly id: GameDifficulty;
  readonly label: string;
  readonly shortTag: string;
  readonly badgeLabel: string;
  readonly description: string;
  /** Multiplier applied to standard enemy wave scaling (exact 1.0 on normal). */
  readonly enemyScaleMult: number;
  /** Multiplier applied to milestone Boss max HP and attack damage (exact 1.0 on normal). */
  readonly bossStatMult: number;
  /** Bonus starting gold in standard 3-lane mode (exact 0 on normal). */
  readonly startingGoldBonus: number;
}

export const DIFFICULTY_CONFIGS: Readonly<Record<GameDifficulty, DifficultyConfig>> = {
  easy: {
    id: 'easy',
    label: '简单',
    shortTag: '新手推荐',
    badgeLabel: '简单难度',
    description: '敌军属性 -8% · 首领 -12% · 初始金币 +120（适合新手熟悉三路节奏）',
    enemyScaleMult: 0.92,
    bossStatMult: 0.88,
    startingGoldBonus: 120,
  },
  normal: {
    id: 'normal',
    label: '普通',
    shortTag: '标准守垣',
    badgeLabel: '普通难度',
    description: '标准三路平衡曲线，30%–40% 基准通关率（设计标准体验）',
    enemyScaleMult: 1,
    bossStatMult: 1,
    startingGoldBonus: 0,
  },
  hard: {
    id: 'hard',
    label: '困难',
    shortTag: '老兵挑战',
    badgeLabel: '困难难度',
    description: '敌军属性 +6.5% · 首领 +12%（适合老玩家冲击极限守线）',
    enemyScaleMult: 1.065,
    bossStatMult: 1.12,
    startingGoldBonus: 0,
  },
};

export function isGameDifficulty(value: unknown): value is GameDifficulty {
  return value === 'easy' || value === 'normal' || value === 'hard';
}

export function parseDifficulty(raw: unknown): GameDifficulty {
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (isGameDifficulty(normalized)) {
      return normalized;
    }
  }
  return DEFAULT_DIFFICULTY;
}

export function getDifficultyConfig(difficulty?: GameDifficulty): DifficultyConfig {
  return DIFFICULTY_CONFIGS[difficulty && isGameDifficulty(difficulty) ? difficulty : DEFAULT_DIFFICULTY];
}

function resolveDefaultStorage(): DifficultyStorageLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadSavedDifficulty(
  storage: DifficultyStorageLike | null = resolveDefaultStorage(),
): GameDifficulty {
  if (!storage) {
    return DEFAULT_DIFFICULTY;
  }
  try {
    return parseDifficulty(storage.getItem(DIFFICULTY_STORAGE_KEY));
  } catch {
    return DEFAULT_DIFFICULTY;
  }
}

export function saveDifficulty(
  difficulty: GameDifficulty,
  storage: DifficultyStorageLike | null = resolveDefaultStorage(),
): void {
  if (!storage || !isGameDifficulty(difficulty)) {
    return;
  }
  try {
    storage.setItem(DIFFICULTY_STORAGE_KEY, difficulty);
  } catch {
    // Ignore storage quota or privacy-mode errors cleanly
  }
}
