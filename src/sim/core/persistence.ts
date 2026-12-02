import type {
  BattlefieldDoctrineId,
  BattlefieldMapId,
  BattlefieldMutatorId,
  CanonicalHeroId,
  HeroId,
  LaneId,
} from '../contracts.ts';
import {
  DEFAULT_DIFFICULTY,
  isGameDifficulty,
  type GameDifficulty,
} from './difficulty.ts';
import { isBattlefieldDoctrineId } from './doctrine.ts';
import { DEFAULT_MUTATOR, isBattlefieldMutatorId } from './mutator.ts';
import { DEFAULT_MAP_ID, isBattlefieldMapId } from '../lanes/map.ts';
export type { CanonicalHeroId };

export const PROFILE_STORAGE_KEY = 'beaconlanes:profile:v1';
export const PROFILE_SCHEMA_VERSION = 1;
export const MAX_DAILY_RECORDS = 30;
export const MAX_RECENT_RUNS = 8;
const MAX_RECENT_RUN_DOCTRINES = 2;

export type MilestoneBadgeId =
  | 'first_sortie'
  | 'ironmaw_slayer'
  | 'duskweaver_slayer'
  | 'cinderhusk_slayer'
  | 'beacon_victor'
  | 'flawless_beacon'
  | 'beast_hunter'
  | 'daily_victor';

export interface MilestoneBadgeDefinition {
  readonly id: MilestoneBadgeId;
  readonly name: string;
  readonly desc: string;
  readonly symbol: string;
}

export const MILESTONE_BADGES: readonly MilestoneBadgeDefinition[] = Object.freeze([
  {
    id: 'first_sortie',
    name: '初入烽垣',
    desc: '完成任意 1 场守垣对局',
    symbol: '✦',
  },
  {
    id: 'ironmaw_slayer',
    name: '破铁颚',
    desc: '三路守垣中击退第 5 波首领裂垣铁颚',
    symbol: '⚔',
  },
  {
    id: 'duskweaver_slayer',
    name: '断暮影',
    desc: '三路守垣中击退第 10 波首领暮影织潮者',
    symbol: '◈',
  },
  {
    id: 'cinderhusk_slayer',
    name: '熄焚夜',
    desc: '三路守垣中击退第 15 波首领焚夜巨骸',
    symbol: '✹',
  },
  {
    id: 'beacon_victor',
    name: '烽垣长明',
    desc: '三路守垣通关全部 20 波夜潮',
    symbol: '★',
  },
  {
    id: 'flawless_beacon',
    name: '金汤无缺',
    desc: '烽火台满血通关全部 20 波',
    symbol: '♛',
  },
  {
    id: 'beast_hunter',
    name: '星林猎手',
    desc: '单局击败林地中立夜幕巨兽',
    symbol: '❖',
  },
  {
    id: 'daily_victor',
    name: '每日守垣',
    desc: '通关当日每日挑战（固定种子）',
    symbol: '☀',
  },
]);

const MILESTONE_BADGE_MAP: ReadonlyMap<MilestoneBadgeId, MilestoneBadgeDefinition> = new Map(
  MILESTONE_BADGES.map((badge) => [badge.id, badge]),
);

export interface DailyFeaturedSquad {
  readonly id: string;
  readonly title: string;
  readonly mainHeroId: CanonicalHeroId;
  readonly companionHeroIds: readonly [CanonicalHeroId, CanonicalHeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
}

export const DAILY_FEATURED_SQUADS: readonly DailyFeaturedSquad[] = Object.freeze([
  {
    id: 'daily_windplume',
    title: '风翎巡垣阵',
    mainHeroId: 'windplume',
    companionHeroIds: ['ironwall', 'starspark'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_ironwall',
    title: '铁壁固垣阵',
    mainHeroId: 'ironwall',
    companionHeroIds: ['starspark', 'lanternkeeper'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_tidebreaker',
    title: '断潮破阵队',
    mainHeroId: 'tidebreaker',
    companionHeroIds: ['ironwall', 'windplume'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_starspark',
    title: '星火焚潮阵',
    mainHeroId: 'starspark',
    companionHeroIds: ['ironwall', 'lanternkeeper'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_nightswallow',
    title: '夜燕奇袭队',
    mainHeroId: 'nightswallow',
    companionHeroIds: ['ironwall', 'windplume'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_lanternkeeper',
    title: '灯语双核阵',
    mainHeroId: 'lanternkeeper',
    companionHeroIds: ['tidebreaker', 'starspark'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_duskbell',
    title: '暮钟镇垣阵',
    mainHeroId: 'duskbell',
    companionHeroIds: ['windplume', 'starspark'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'daily_wayweaver',
    title: '经纬司阵队',
    mainHeroId: 'wayweaver',
    companionHeroIds: ['ironwall', 'windplume'],
    companionLanes: ['left', 'right'],
  },
]);

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface HeroCareerStats {
  readonly runs: number;
  readonly wins: number;
  readonly bestWave: number;
  readonly totalKills: number;
}

export interface HeroMapProgress {
  readonly runs: number;
  readonly wins: number;
  readonly hardWins: number;
  readonly bestWave: number;
}

export function makeHeroMapKey(heroId: string, mapId: BattlefieldMapId): string {
  return `${heroId}:${mapId}`;
}

export interface DailyChallengeRecord {
  readonly dateKey: string;
  readonly seed: number;
  readonly attempts: number;
  readonly cleared: boolean;
  readonly bestWave: number;
  readonly bestKills: number;
  readonly bestHeroId: HeroId | null;
}

export interface RecentRunRecord {
  readonly victory: boolean;
  readonly wave: number;
  readonly maxWaves: number;
  readonly kills: number;
  readonly mainHeroId: HeroId;
  readonly mapId: BattlefieldMapId;
  readonly difficulty: GameDifficulty;
  readonly mutator?: BattlefieldMutatorId;
  readonly doctrines?: readonly BattlefieldDoctrineId[];
  readonly seed: number;
  readonly dailyDateKey: string | null;
  readonly finishedAtIso: string | null;
}

export interface CareerProfile {
  readonly version: typeof PROFILE_SCHEMA_VERSION;
  readonly totalRuns: number;
  readonly totalWins: number;
  readonly bestWave: number;
  readonly totalKills: number;
  readonly totalBeastsSlain: number;
  readonly unlockedBadges: readonly MilestoneBadgeId[];
  readonly heroStats: Readonly<Record<string, HeroCareerStats>>;
  readonly heroMapStats: Readonly<Record<string, HeroMapProgress>>;
  readonly dailyRecords: Readonly<Record<string, DailyChallengeRecord>>;
  readonly recentRuns: readonly RecentRunRecord[];
  readonly updatedAtIso: string | null;
}

export interface MatchRecordInput {
  readonly mode: 'm0_single_lane' | 'standard_three_lane';
  readonly mapId?: BattlefieldMapId;
  readonly difficulty?: GameDifficulty;
  readonly mutator?: BattlefieldMutatorId;
  readonly doctrines?: readonly BattlefieldDoctrineId[];
  readonly victory: boolean;
  readonly wave: number;
  readonly maxWaves: number;
  readonly kills: number;
  readonly lastHits: number;
  readonly totalGold: number;
  readonly beaconHp: number;
  readonly beaconMaxHp: number;
  readonly mainHeroId: HeroId;
  readonly beastsSlain: number;
  readonly seed: number;
  readonly dailyDateKey?: string | null;
  readonly nowIso?: string;
}

export interface MatchRecordOutcome {
  readonly profile: CareerProfile;
  readonly newlyUnlockedBadges: readonly MilestoneBadgeDefinition[];
  readonly isNewBestWave: boolean;
  readonly previousBestWave: number;
  readonly dailyDateKey: string | null;
  readonly dailyJustCleared: boolean;
  readonly dailyCleared: boolean;
  readonly dailyBestWave: number;
}

export function createEmptyProfile(): CareerProfile {
  return {
    version: PROFILE_SCHEMA_VERSION,
    totalRuns: 0,
    totalWins: 0,
    bestWave: 0,
    totalKills: 0,
    totalBeastsSlain: 0,
    unlockedBadges: [],
    heroStats: {},
    heroMapStats: {},
    dailyRecords: {},
    recentRuns: [],
    updatedAtIso: null,
  };
}

/**
 * Formats a Date into local calendar `YYYY-MM-DD` for Daily Challenge seeds and records.
 */
export function formatDailyDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isValidDailyDateKey(dateKey: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Computes a deterministic, non-zero uint32 seed for a given YYYY-MM-DD daily challenge key.
 * Uses FNV-1a 32-bit hashing followed by Murmur3-style finalization so consecutive calendar days
 * produce well-separated seeds.
 */
export function computeDailyChallengeSeed(dateKey: string): number {
  const input = `beaconlanes:daily:${dateKey}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  const unsigned = h >>> 0;
  return unsigned > 0 ? unsigned : 1;
}

export function getDailyFeaturedSquad(dateKey: string): DailyFeaturedSquad {
  const seed = computeDailyChallengeSeed(dateKey);
  const idx = seed % DAILY_FEATURED_SQUADS.length;
  return DAILY_FEATURED_SQUADS[idx];
}

export function getBadgeDefinition(id: MilestoneBadgeId): MilestoneBadgeDefinition {
  return MILESTONE_BADGE_MAP.get(id)!;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function clampNonNegInt(value: unknown, max = 1_000_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(max, Math.trunc(value));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeRecordKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= 48 &&
    key !== '__proto__' &&
    key !== 'constructor' &&
    key !== 'prototype'
  );
}

function sanitizeRecentDoctrines(raw: unknown): BattlefieldDoctrineId[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: BattlefieldDoctrineId[] = [];
  for (let i = 0; i < raw.length && result.length < MAX_RECENT_RUN_DOCTRINES; i++) {
    const id = raw[i];
    if (isBattlefieldDoctrineId(id) && !result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

function sanitizeProfile(raw: unknown): CareerProfile {
  if (!isPlainRecord(raw) || raw.version !== PROFILE_SCHEMA_VERSION) {
    return createEmptyProfile();
  }

  const unlockedSet = new Set<MilestoneBadgeId>();
  if (Array.isArray(raw.unlockedBadges)) {
    for (let i = 0; i < raw.unlockedBadges.length; i++) {
      const candidate = raw.unlockedBadges[i];
      if (typeof candidate === 'string' && MILESTONE_BADGE_MAP.has(candidate as MilestoneBadgeId)) {
        unlockedSet.add(candidate as MilestoneBadgeId);
      }
    }
  }
  const unlockedBadges: MilestoneBadgeId[] = [];
  for (let i = 0; i < MILESTONE_BADGES.length; i++) {
    const id = MILESTONE_BADGES[i].id;
    if (unlockedSet.has(id)) {
      unlockedBadges.push(id);
    }
  }

  const heroStats: Record<string, HeroCareerStats> = {};
  if (isPlainRecord(raw.heroStats)) {
    const keys = Object.keys(raw.heroStats);
    for (let i = 0; i < keys.length; i++) {
      const heroId = keys[i].trim();
      if (!isSafeRecordKey(heroId)) continue;
      const entry = raw.heroStats[keys[i]];
      if (!isPlainRecord(entry)) continue;
      const runs = clampNonNegInt(entry.runs);
      if (runs <= 0) continue;
      const wins = Math.min(runs, clampNonNegInt(entry.wins));
      heroStats[heroId] = {
        runs,
        wins,
        bestWave: clampNonNegInt(entry.bestWave, 999),
        totalKills: clampNonNegInt(entry.totalKills),
      };
    }
  }

  const rawDailyEntries: DailyChallengeRecord[] = [];
  if (isPlainRecord(raw.dailyRecords)) {
    const keys = Object.keys(raw.dailyRecords);
    for (let i = 0; i < keys.length; i++) {
      const dateKey = keys[i];
      if (!isValidDailyDateKey(dateKey)) continue;
      const entry = raw.dailyRecords[dateKey];
      if (!isPlainRecord(entry)) continue;
      rawDailyEntries.push({
        dateKey,
        seed: computeDailyChallengeSeed(dateKey),
        attempts: Math.max(1, clampNonNegInt(entry.attempts)),
        cleared: Boolean(entry.cleared),
        bestWave: clampNonNegInt(entry.bestWave, 999),
        bestKills: clampNonNegInt(entry.bestKills),
        bestHeroId:
          typeof entry.bestHeroId === 'string' && entry.bestHeroId.trim().length > 0
            ? entry.bestHeroId.trim()
            : null,
      });
    }
  }
  rawDailyEntries.sort((a, b) => (a.dateKey < b.dateKey ? 1 : a.dateKey > b.dateKey ? -1 : 0));
  const dailyRecords: Record<string, DailyChallengeRecord> = {};
  const limit = Math.min(rawDailyEntries.length, MAX_DAILY_RECORDS);
  for (let i = 0; i < limit; i++) {
    dailyRecords[rawDailyEntries[i].dateKey] = rawDailyEntries[i];
  }

  const recentRuns: RecentRunRecord[] = [];
  if (Array.isArray(raw.recentRuns)) {
    for (let i = 0; i < raw.recentRuns.length && recentRuns.length < MAX_RECENT_RUNS; i++) {
      const entry = raw.recentRuns[i];
      if (!isPlainRecord(entry)) continue;
      const heroId = typeof entry.mainHeroId === 'string' ? entry.mainHeroId.trim() : '';
      if (!isSafeRecordKey(heroId)) continue;
      const rawSeed =
        typeof entry.seed === 'number' &&
        Number.isFinite(entry.seed) &&
        entry.seed >= 1 &&
        entry.seed <= 0xffffffff
          ? Math.trunc(entry.seed) >>> 0
          : 0;
      if (rawSeed <= 0) continue;
      const maxWaves = Math.max(1, clampNonNegInt(entry.maxWaves, 999) || 20);
      const wave = Math.max(1, Math.min(maxWaves, clampNonNegInt(entry.wave, 999) || 1));
      const dailyDateKey =
        typeof entry.dailyDateKey === 'string' && isValidDailyDateKey(entry.dailyDateKey)
          ? entry.dailyDateKey
          : null;
      const sanitizedMutator =
        isBattlefieldMutatorId(entry.mutator) && entry.mutator !== DEFAULT_MUTATOR
          ? entry.mutator
          : undefined;
      const sanitizedDoctrines = sanitizeRecentDoctrines(entry.doctrines);
      recentRuns.push({
        victory: Boolean(entry.victory),
        wave,
        maxWaves,
        kills: clampNonNegInt(entry.kills),
        mainHeroId: heroId,
        mapId: isBattlefieldMapId(entry.mapId) ? entry.mapId : DEFAULT_MAP_ID,
        difficulty: isGameDifficulty(entry.difficulty) ? entry.difficulty : DEFAULT_DIFFICULTY,
        ...(sanitizedMutator ? { mutator: sanitizedMutator } : {}),
        ...(sanitizedDoctrines.length > 0 ? { doctrines: sanitizedDoctrines } : {}),
        seed: rawSeed,
        dailyDateKey,
        finishedAtIso: typeof entry.finishedAtIso === 'string' ? entry.finishedAtIso : null,
      });
    }
  }

  const totalRuns = clampNonNegInt(raw.totalRuns);
  const totalWins = Math.min(totalRuns, clampNonNegInt(raw.totalWins));

  const heroMapStats: Record<string, HeroMapProgress> = {};
  if (isPlainRecord(raw.heroMapStats)) {
    const keys = Object.keys(raw.heroMapStats);
    for (let i = 0; i < keys.length; i++) {
      const compositeKey = keys[i].trim();
      const sepIdx = compositeKey.indexOf(':');
      if (sepIdx <= 0) continue;
      const heroId = compositeKey.slice(0, sepIdx).trim();
      const mapIdRaw = compositeKey.slice(sepIdx + 1).trim();
      if (!isSafeRecordKey(heroId) || !isBattlefieldMapId(mapIdRaw)) continue;
      const entry = raw.heroMapStats[keys[i]];
      if (!isPlainRecord(entry)) continue;
      const runs = clampNonNegInt(entry.runs);
      if (runs <= 0) continue;
      const wins = Math.min(runs, clampNonNegInt(entry.wins));
      const hardWins = Math.min(wins, clampNonNegInt(entry.hardWins));
      heroMapStats[makeHeroMapKey(heroId, mapIdRaw)] = {
        runs,
        wins,
        hardWins,
        bestWave: clampNonNegInt(entry.bestWave, 999),
      };
    }
  } else if (recentRuns.length > 0) {
    // Gracefully backfill Hero x Map clear progress for legacy v1 profiles from recentRuns
    for (let i = 0; i < recentRuns.length; i++) {
      const run = recentRuns[i];
      const key = makeHeroMapKey(run.mainHeroId, run.mapId);
      const prev = heroMapStats[key] ?? { runs: 0, wins: 0, hardWins: 0, bestWave: 0 };
      heroMapStats[key] = {
        runs: prev.runs + 1,
        wins: prev.wins + (run.victory ? 1 : 0),
        hardWins: prev.hardWins + (run.victory && run.difficulty === 'hard' ? 1 : 0),
        bestWave: Math.max(prev.bestWave, run.wave),
      };
    }
  }

  return {
    version: PROFILE_SCHEMA_VERSION,
    totalRuns,
    totalWins,
    bestWave: clampNonNegInt(raw.bestWave, 999),
    totalKills: clampNonNegInt(raw.totalKills),
    totalBeastsSlain: clampNonNegInt(raw.totalBeastsSlain),
    unlockedBadges,
    heroStats,
    heroMapStats,
    dailyRecords,
    recentRuns,
    updatedAtIso: typeof raw.updatedAtIso === 'string' ? raw.updatedAtIso : null,
  };
}

export function loadProfile(storage: StorageLike | null = getDefaultStorage()): CareerProfile {
  if (!storage) {
    return createEmptyProfile();
  }
  try {
    const raw = storage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) {
      return createEmptyProfile();
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeProfile(parsed);
  } catch {
    return createEmptyProfile();
  }
}

export function saveProfile(
  profile: CareerProfile,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

function evaluateEarnedBadges(input: MatchRecordInput, validDailyKey: string | null): MilestoneBadgeId[] {
  const earned: MilestoneBadgeId[] = ['first_sortie'];
  const isStandard = input.mode === 'standard_three_lane';
  const waveReached = Math.max(1, clampNonNegInt(input.wave, 999));
  const maxWaves = Math.max(1, clampNonNegInt(input.maxWaves, 999));

  if (isStandard) {
    if (input.victory || waveReached >= 6) {
      earned.push('ironmaw_slayer');
    }
    if (input.victory || waveReached >= 11) {
      earned.push('duskweaver_slayer');
    }
    if (input.victory || waveReached >= 16) {
      earned.push('cinderhusk_slayer');
    }
    if (input.victory && maxWaves >= 20) {
      earned.push('beacon_victor');
      if (input.beaconMaxHp > 0 && input.beaconHp >= input.beaconMaxHp - 0.5) {
        earned.push('flawless_beacon');
      }
    }
    if (validDailyKey && input.victory) {
      earned.push('daily_victor');
    }
  }

  if (clampNonNegInt(input.beastsSlain) > 0) {
    earned.push('beast_hunter');
  }

  return earned;
}

/**
 * Pure state transition: folds a completed match into a CareerProfile and returns both
 * the updated profile and settlement metadata (new badges, personal best, daily clear status).
 */
export function recordMatchResult(
  current: CareerProfile,
  input: MatchRecordInput,
): MatchRecordOutcome {
  const isStandard = input.mode === 'standard_three_lane';
  // Keep M0 single-lane debug mode completely isolated from 3-lane career stats, win rate, and badges
  if (!isStandard) {
    return {
      profile: current,
      newlyUnlockedBadges: [],
      isNewBestWave: false,
      previousBestWave: current.bestWave,
      dailyDateKey: null,
      dailyJustCleared: false,
      dailyCleared: false,
      dailyBestWave: 0,
    };
  }
  const maxWaves = Math.max(1, clampNonNegInt(input.maxWaves, 999));
  const waveReached = Math.max(1, Math.min(maxWaves, clampNonNegInt(input.wave, 999) || 1));
  const kills = clampNonNegInt(input.kills);
  const beastsSlain = clampNonNegInt(input.beastsSlain);
  const validDailyKey =
    input.dailyDateKey && isValidDailyDateKey(input.dailyDateKey) ? input.dailyDateKey : null;

  const previousBestWave = current.bestWave;
  const nextBestWave = Math.max(previousBestWave, waveReached);
  const isNewBestWave = waveReached > previousBestWave;

  // Update per-hero and per-(hero, map) career records (standard three-lane runs only)
  const nextHeroStats: Record<string, HeroCareerStats> = { ...current.heroStats };
  const nextHeroMapStats: Record<string, HeroMapProgress> = { ...(current.heroMapStats ?? {}) };
  const resolvedMapId: BattlefieldMapId = isBattlefieldMapId(input.mapId)
    ? input.mapId
    : DEFAULT_MAP_ID;
  const resolvedDifficulty: GameDifficulty = isGameDifficulty(input.difficulty)
    ? input.difficulty
    : DEFAULT_DIFFICULTY;
  const safeMainHeroId = typeof input.mainHeroId === 'string' ? input.mainHeroId.trim() : '';
  if (isSafeRecordKey(safeMainHeroId)) {
    const prev = nextHeroStats[safeMainHeroId] ?? {
      runs: 0,
      wins: 0,
      bestWave: 0,
      totalKills: 0,
    };
    nextHeroStats[safeMainHeroId] = {
      runs: prev.runs + 1,
      wins: prev.wins + (input.victory ? 1 : 0),
      bestWave: Math.max(prev.bestWave, waveReached),
      totalKills: prev.totalKills + kills,
    };

    const mapKey = makeHeroMapKey(safeMainHeroId, resolvedMapId);
    const prevMap = nextHeroMapStats[mapKey] ?? {
      runs: 0,
      wins: 0,
      hardWins: 0,
      bestWave: 0,
    };
    nextHeroMapStats[mapKey] = {
      runs: prevMap.runs + 1,
      wins: prevMap.wins + (input.victory ? 1 : 0),
      hardWins: prevMap.hardWins + (input.victory && resolvedDifficulty === 'hard' ? 1 : 0),
      bestWave: Math.max(prevMap.bestWave, waveReached),
    };
  }

  // Update Daily Challenge record (capped at MAX_DAILY_RECORDS most recent calendar days)
  const dailyMap: Record<string, DailyChallengeRecord> = { ...current.dailyRecords };
  let dailyJustCleared = false;
  let dailyCleared = false;
  let dailyBestWave = 0;

  if (validDailyKey) {
    const prevDaily = dailyMap[validDailyKey];
    const wasCleared = prevDaily?.cleared ?? false;
    dailyCleared = wasCleared || input.victory;
    dailyJustCleared = !wasCleared && input.victory;
    dailyBestWave = Math.max(prevDaily?.bestWave ?? 0, waveReached);
    const canCompeteForBestHero = !wasCleared || input.victory;
    const shouldReplaceBestHero =
      canCompeteForBestHero &&
      (!prevDaily ||
        (input.victory && !wasCleared) ||
        waveReached > prevDaily.bestWave ||
        (waveReached === prevDaily.bestWave && kills > prevDaily.bestKills));

    dailyMap[validDailyKey] = {
      dateKey: validDailyKey,
      seed: computeDailyChallengeSeed(validDailyKey),
      attempts: (prevDaily?.attempts ?? 0) + 1,
      cleared: dailyCleared,
      bestWave: dailyBestWave,
      bestKills: Math.max(prevDaily?.bestKills ?? 0, kills),
      bestHeroId: shouldReplaceBestHero ? input.mainHeroId : (prevDaily?.bestHeroId ?? input.mainHeroId),
    };

    const sortedKeys = Object.keys(dailyMap).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    if (sortedKeys.length > MAX_DAILY_RECORDS) {
      for (let i = MAX_DAILY_RECORDS; i < sortedKeys.length; i++) {
        delete dailyMap[sortedKeys[i]];
      }
    }
  }

  // Evaluate milestone badges in canonical order, recording only newly unlocked ones
  const existingBadges = new Set<MilestoneBadgeId>(current.unlockedBadges);
  const earnedIds = evaluateEarnedBadges(input, validDailyKey);
  const newlyUnlockedIds = new Set<MilestoneBadgeId>();
  for (let i = 0; i < earnedIds.length; i++) {
    const id = earnedIds[i];
    if (!existingBadges.has(id)) {
      existingBadges.add(id);
      newlyUnlockedIds.add(id);
    }
  }

  const unlockedBadges: MilestoneBadgeId[] = [];
  const newlyUnlockedBadges: MilestoneBadgeDefinition[] = [];
  for (let i = 0; i < MILESTONE_BADGES.length; i++) {
    const def = MILESTONE_BADGES[i];
    if (existingBadges.has(def.id)) {
      unlockedBadges.push(def.id);
    }
    if (newlyUnlockedIds.has(def.id)) {
      newlyUnlockedBadges.push(def);
    }
  }

  const finishedAtIso = input.nowIso ?? new Date().toISOString();
  const normalizedSeed =
    typeof input.seed === 'number' && Number.isFinite(input.seed)
      ? Math.trunc(input.seed) >>> 0 || 1
      : 1;
  const sanitizedMutator =
    isBattlefieldMutatorId(input.mutator) && input.mutator !== DEFAULT_MUTATOR
      ? input.mutator
      : undefined;
  const sanitizedDoctrines = sanitizeRecentDoctrines(input.doctrines);
  const nextRecentRuns: RecentRunRecord[] = isSafeRecordKey(safeMainHeroId)
    ? [
        {
          victory: input.victory,
          wave: waveReached,
          maxWaves,
          kills,
          mainHeroId: safeMainHeroId,
          mapId: isBattlefieldMapId(input.mapId) ? input.mapId : DEFAULT_MAP_ID,
          difficulty: isGameDifficulty(input.difficulty) ? input.difficulty : DEFAULT_DIFFICULTY,
          ...(sanitizedMutator ? { mutator: sanitizedMutator } : {}),
          ...(sanitizedDoctrines.length > 0 ? { doctrines: sanitizedDoctrines } : {}),
          seed: validDailyKey ? computeDailyChallengeSeed(validDailyKey) : normalizedSeed,
          dailyDateKey: validDailyKey,
          finishedAtIso,
        },
        ...current.recentRuns,
      ].slice(0, MAX_RECENT_RUNS)
    : [...current.recentRuns].slice(0, MAX_RECENT_RUNS);

  const nextProfile: CareerProfile = {
    version: PROFILE_SCHEMA_VERSION,
    totalRuns: current.totalRuns + 1,
    totalWins: current.totalWins + (input.victory ? 1 : 0),
    bestWave: nextBestWave,
    totalKills: current.totalKills + kills,
    totalBeastsSlain: current.totalBeastsSlain + beastsSlain,
    unlockedBadges,
    heroStats: nextHeroStats,
    heroMapStats: nextHeroMapStats,
    dailyRecords: dailyMap,
    recentRuns: nextRecentRuns,
    updatedAtIso: finishedAtIso,
  };

  return {
    profile: nextProfile,
    newlyUnlockedBadges,
    isNewBestWave,
    previousBestWave,
    dailyDateKey: validDailyKey,
    dailyJustCleared,
    dailyCleared,
    dailyBestWave,
  };
}

/**
 * Convenience helper: loads profile from storage, records the match, persists it, and returns outcome.
 */
export function recordAndSaveMatch(
  input: MatchRecordInput,
  storage: StorageLike | null = getDefaultStorage(),
): MatchRecordOutcome {
  const current = loadProfile(storage);
  const outcome = recordMatchResult(current, input);
  if (outcome.profile !== current) {
    saveProfile(outcome.profile, storage);
  }
  return outcome;
}
