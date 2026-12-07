import Phaser from 'phaser';
import type {
  BattlefieldMapId,
  BattlefieldMutatorId,
  CanonicalHeroId,
  HeroId,
  LaneId,
} from '../sim/contracts.ts';
import {
  ALL_DIFFICULTIES,
  DEFAULT_DIFFICULTY,
  getDifficultyConfig,
  isGameDifficulty,
  loadSavedDifficulty,
  parseDifficulty,
  saveDifficulty,
  type GameDifficulty,
} from '../sim/core/difficulty.ts';
import {
  ACTIVE_MUTATORS,
  ALL_MUTATORS,
  DEFAULT_MUTATOR,
  getDailyMutatorForDate,
  getMutatorConfig,
  isBattlefieldMutatorId,
  loadSavedMutator,
  parseMutator,
  saveMutator,
} from '../sim/core/mutator.ts';
import { createRng } from '../sim/core/rng.ts';
import {
  ALL_MAP_IDS,
  DEFAULT_MAP_ID,
  getBattlefieldMapConfig,
  isBattlefieldMapId,
  loadSavedMapId,
  parseMapId,
  saveMapId,
} from '../sim/lanes/map.ts';
import {
  MILESTONE_BADGES,
  computeDailyChallengeSeed,
  formatDailyDateKey,
  getDailyFeaturedSquad,
  isValidDailyDateKey,
  loadProfile,
  type CareerProfile,
} from '../sim/core/persistence.ts';
import {
  CareerArchiveOverlay,
  type LoadArchivedSeedPayload,
} from '../render/careerArchiveOverlay.ts';
import {
  mountHeroSelect,
  sanitizeSquadSelection,
  type HeroSelectHandle,
  type HeroSelectInput,
  type SquadSelection,
} from '../ui/heroSelect.ts';

export interface HeroSelectSceneInitData {
  forceShow?: boolean;
  initialSquad?: SquadSelection;
  seed?: number;
  dailyChallengeDateKey?: string;
  difficulty?: GameDifficulty;
  mapId?: BattlefieldMapId;
  mutator?: BattlefieldMutatorId;
}

export interface RandomLaunchRoll {
  readonly squad: SquadSelection;
  readonly mapId: BattlefieldMapId;
  readonly mutator: BattlefieldMutatorId;
  readonly seed: number;
}

const RANDOM_HERO_POOL: readonly CanonicalHeroId[] = Object.freeze([
  'windplume',
  'ironwall',
  'nightswallow',
  'starspark',
  'lanternkeeper',
  'tidebreaker',
  'duskbell',
  'wayweaver',
]);

/**
 * Deterministically rolls a fresh 3-hero squad + map + active battlefield mutator from a seed,
 * optionally avoiding repeating the previous main hero so consecutive "随机搭配" clicks always feel fresh.
 */
export function rollRandomLaunchConfig(
  rollSeed: number,
  avoidMainHeroId?: HeroId | null,
): RandomLaunchRoll {
  const normalizedSeed = (Math.trunc(Number.isFinite(rollSeed) ? rollSeed : 1) >>> 0) || 1;
  const rng = createRng(normalizedSeed);
  const pool = [...RANDOM_HERO_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  if (avoidMainHeroId && pool[0] === avoidMainHeroId && pool.length >= 2) {
    const tmp = pool[0];
    pool[0] = pool[1];
    pool[1] = tmp;
  }
  const mapId: BattlefieldMapId = ALL_MAP_IDS[rng.int(0, ALL_MAP_IDS.length - 1)];
  const flipLanes = rng.int(0, 1) === 1;
  const companionLanes: readonly [LaneId, LaneId] = flipLanes
    ? ['right', 'left']
    : ['left', 'right'];
  const mutator: BattlefieldMutatorId = ACTIVE_MUTATORS[rng.int(0, ACTIVE_MUTATORS.length - 1)];
  const matchSeed = rng.int(100000, 999999999);
  return {
    squad: {
      mainHeroId: pool[0],
      companionHeroIds: [pool[1], pool[2]],
      companionLanes,
    },
    mapId,
    mutator,
    seed: matchSeed,
  };
}

type RunLaunchMode = 'standard' | 'daily';

const STYLE_ELEMENT_ID = 'bl-hero-select-scene-styles';

const OVERLAY_CSS = `
.bl-hs-scene-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 10px;
  overflow: hidden;
  background:
    radial-gradient(circle at 22% 16%, rgba(77, 224, 208, 0.12), transparent 44%),
    radial-gradient(circle at 82% 84%, rgba(242, 184, 75, 0.14), transparent 48%),
    linear-gradient(180deg, rgba(8, 12, 28, 0.94) 0%, rgba(5, 8, 20, 0.98) 100%);
}
.bl-hs-scene-stage {
  width: min(1248px, 100%);
  margin: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex-shrink: 0;
  transform-origin: center center;
}
.bl-hs-m3-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 4px 10px;
  border-radius: 9px;
  border: 1px solid rgba(216, 162, 74, 0.36);
  background: linear-gradient(90deg, rgba(16, 23, 49, 0.94), rgba(11, 16, 36, 0.95));
  box-shadow: 0 6px 20px rgba(3, 6, 16, 0.45), inset 0 1px 0 rgba(255, 236, 184, 0.12);
  color: #e6eefc;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.bl-hs-m3-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.bl-hs-m3-toggle {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: rgba(7, 11, 25, 0.85);
  border: 1px solid rgba(132, 158, 214, 0.28);
}
.bl-hs-m3-mode-btn {
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 4px 10px;
  background: transparent;
  color: #a9bee6;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.bl-hs-m3-mode-btn:hover {
  color: #fff0c7;
}
.bl-hs-m3-mode-btn.is-active {
  background: rgba(242, 184, 75, 0.2);
  border-color: rgba(242, 184, 75, 0.72);
  color: #ffe399;
}
.bl-hs-m3-diff-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.bl-hs-m3-diff-label {
  font-size: 11px;
  font-weight: 700;
  color: #9bb2dc;
  white-space: nowrap;
}
.bl-hs-m3-diff-btn {
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 4px 8px;
  background: transparent;
  color: #a9bee6;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.bl-hs-m3-diff-btn:hover {
  color: #f4f7ff;
}
.bl-hs-m3-diff-btn.is-easy.is-active {
  background: rgba(61, 224, 154, 0.2);
  border-color: rgba(61, 224, 154, 0.72);
  color: #8bf7c7;
}
.bl-hs-m3-diff-btn.is-normal.is-active {
  background: rgba(242, 184, 75, 0.2);
  border-color: rgba(242, 184, 75, 0.72);
  color: #ffe399;
}
.bl-hs-m3-diff-btn.is-hard.is-active {
  background: rgba(255, 88, 118, 0.22);
  border-color: rgba(255, 92, 120, 0.76);
  color: #ff9eb0;
}
.bl-hs-m3-daily-meta {
  font-size: 11px;
  color: #c2d4f4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.bl-hs-m3-daily-meta.is-hidden,
.bl-hs-m3-seed-group.is-hidden,
.bl-hs-m3-seed-clear.is-hidden {
  display: none;
}
.bl-hs-m3-seed-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.bl-hs-m3-seed-box {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px 2px 7px;
  border-radius: 6px;
  border: 1px solid rgba(132, 158, 214, 0.34);
  background: rgba(7, 11, 25, 0.88);
  transition: border-color 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.bl-hs-m3-seed-box:focus-within {
  border-color: rgba(242, 184, 75, 0.85);
  box-shadow: 0 0 0 2px rgba(242, 184, 75, 0.16);
}
.bl-hs-m3-seed-box.is-custom {
  border-color: rgba(242, 184, 75, 0.72);
  background: rgba(34, 28, 16, 0.78);
}
.bl-hs-m3-seed-box.is-invalid {
  border-color: rgba(240, 160, 96, 0.9);
  background: rgba(54, 30, 16, 0.82);
}
.bl-hs-m3-seed-hash {
  font-size: 11px;
  font-weight: 800;
  color: #8ea6d6;
  user-select: none;
}
.bl-hs-m3-seed-box.is-custom .bl-hs-m3-seed-hash {
  color: #f6c85c;
}
.bl-hs-m3-seed-input {
  width: 94px;
  border: none;
  outline: none;
  background: transparent;
  color: #f2f6ff;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  padding: 2px 0;
}
.bl-hs-m3-seed-input::placeholder {
  color: #7c93bf;
  font-weight: 600;
}
.bl-hs-m3-seed-clear {
  cursor: pointer;
  border: none;
  border-radius: 4px;
  padding: 0 4px;
  background: rgba(132, 158, 214, 0.18);
  color: #c2d4f4;
  font-family: inherit;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.45;
  transition: background 120ms ease, color 120ms ease;
}
.bl-hs-m3-seed-clear:hover {
  background: rgba(242, 184, 75, 0.28);
  color: #fff2cc;
}
.bl-hs-m3-daily-status {
  font-size: 11px;
  font-weight: 800;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.48);
  background: rgba(242, 184, 75, 0.14);
  color: #ffe49c;
  font-variant-numeric: tabular-nums;
}
.bl-hs-m3-daily-status.is-cleared {
  border-color: rgba(61, 224, 154, 0.68);
  background: rgba(61, 224, 154, 0.16);
  color: #8af7c4;
}
.bl-hs-m3-quick-btn {
  cursor: pointer;
  border: 1px solid rgba(246, 200, 92, 0.78);
  border-radius: 6px;
  padding: 4px 10px;
  background: linear-gradient(135deg, rgba(168, 114, 26, 0.85), rgba(112, 74, 18, 0.92));
  color: #fff6db;
  font-family: inherit;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.03em;
  transition: filter 120ms ease, transform 90ms ease;
}
.bl-hs-m3-quick-btn:hover {
  filter: brightness(1.12);
  transform: translateY(-1px);
}
.bl-hs-m3-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}
.bl-hs-m3-career-btn {
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 2px 6px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  transition: border-color 120ms ease, background 120ms ease;
}
.bl-hs-m3-career-btn:hover {
  border-color: rgba(242, 184, 75, 0.56);
  background: rgba(242, 184, 75, 0.1);
}
.bl-hs-m3-career {
  font-size: 12px;
  font-weight: 600;
  color: #c6d7f7;
  font-variant-numeric: tabular-nums;
}
.bl-hs-m3-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.bl-hs-m3-badge {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  border: 1px solid rgba(120, 142, 194, 0.3);
  background: rgba(14, 20, 42, 0.82);
  color: rgba(142, 164, 210, 0.45);
  user-select: none;
}
.bl-hs-m3-badge.is-unlocked {
  border-color: rgba(246, 200, 92, 0.88);
  background: linear-gradient(145deg, rgba(96, 68, 20, 0.92), rgba(38, 48, 86, 0.94));
  color: #ffe599;
  box-shadow: 0 0 8px rgba(242, 184, 75, 0.34);
}
.bl-hs-m3-badge-count {
  font-size: 11px;
  font-weight: 700;
  color: #f2c96b;
  margin-left: 2px;
  font-variant-numeric: tabular-nums;
}
.bl-hs-m3-select-host {
  width: 100%;
}
.bl-hs-mutator-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(132, 158, 214, 0.28);
  background: linear-gradient(90deg, rgba(13, 20, 44, 0.94), rgba(10, 16, 36, 0.95));
  box-shadow: 0 4px 14px rgba(3, 6, 16, 0.36);
  color: #dce7fc;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.bl-hs-mutator-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.bl-hs-mutator-btn {
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 3px 8px;
  background: transparent;
  color: #a9bee6;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.bl-hs-mutator-btn:hover {
  color: #f4f7ff;
}
.bl-hs-mutator-btn.is-active {
  background: rgba(94, 212, 232, 0.16);
  border-color: rgba(94, 212, 232, 0.65);
  color: #9bf2ff;
}
.bl-hs-mutator-btn.is-mutator.is-active {
  background: rgba(242, 184, 75, 0.2);
  border-color: rgba(242, 184, 75, 0.78);
  color: #ffe399;
}
.bl-hs-daily-mutator-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgba(246, 200, 92, 0.78);
  background: rgba(96, 68, 20, 0.48);
  color: #ffe69c;
  font-size: 11.5px;
  font-weight: 800;
  white-space: nowrap;
}
.bl-hs-daily-mutator-pill.is-hidden,
.bl-hs-mutator-toggle.is-hidden {
  display: none;
}
.bl-hs-mutator-desc {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11.5px;
  font-weight: 600;
  color: #cfe0ff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-hs-mutator-desc.is-active-twist {
  color: #ffeaad;
}
.bl-hs-random-btn {
  cursor: pointer;
  flex-shrink: 0;
  border: 1px solid rgba(94, 224, 192, 0.72);
  border-radius: 6px;
  padding: 3px 10px;
  background: linear-gradient(135deg, rgba(22, 68, 66, 0.92), rgba(14, 44, 52, 0.95));
  color: #c8fff1;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 800;
  letter-spacing: 0.02em;
  white-space: nowrap;
  transition: filter 120ms ease, transform 90ms ease, border-color 120ms ease;
}
.bl-hs-random-btn:hover {
  filter: brightness(1.14);
  border-color: #9bfce2;
  transform: translateY(-1px);
}
`;

function ensureOverlayStyles(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const existing = document.getElementById(STYLE_ELEMENT_ID);
  if (!existing) {
    const style = document.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = OVERLAY_CSS;
    document.head.append(style);
  } else if (existing.textContent !== OVERLAY_CSS) {
    existing.textContent = OVERLAY_CSS;
  }
}

function parseDailyDateKeyFromQuery(): string | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('daily')?.trim();
  if (!raw) {
    return null;
  }
  if (raw === '1' || raw === 'true') {
    return formatDailyDateKey();
  }
  return isValidDailyDateKey(raw) ? raw : null;
}

function parseDifficultyFromQuery(): GameDifficulty | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('difficulty')?.trim().toLowerCase();
  return raw && isGameDifficulty(raw) ? raw : null;
}

export const MAX_CUSTOM_SEED = 0xffffffff;

/**
 * Parses a user-entered or pasted deterministic seed string (accepting optional leading `#`
 * and whitespace). Returns an unsigned 32-bit integer in `[1, 4294967295]`, or `null` when
 * blank or invalid.
 */
export function parseCustomSeedInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/^#+/, '').trim();
  if (cleaned === '' || !/^\d+$/.test(cleaned)) {
    return null;
  }
  const parsed = Number(cleaned);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_CUSTOM_SEED) {
    return null;
  }
  return parsed >>> 0;
}

function parseSeedFromQuery(): number | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('seed');
  return raw !== null ? parseCustomSeedInput(raw) : null;
}

function parseMapIdFromQuery(): BattlefieldMapId | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('map')?.trim().toLowerCase();
  return raw && isBattlefieldMapId(raw) ? raw : null;
}

function parseMutatorFromQuery(): BattlefieldMutatorId | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get('mutator')?.trim().toLowerCase();
  if (!raw) {
    return null;
  }
  return parseMutator(raw);
}

function shouldSkipHeroSelectByQuery(): {
  skip: boolean;
  mode?: 'm0_single_lane' | 'standard_three_lane';
  heroId?: HeroId;
  dailyChallengeDateKey?: string;
  difficulty?: GameDifficulty;
  mapId?: BattlefieldMapId;
  mutator?: BattlefieldMutatorId;
} {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return { skip: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawMode = params.get('mode');
  const queryDifficulty = parseDifficultyFromQuery();
  const queryMapId = parseMapIdFromQuery();
  const queryMutator = parseMutatorFromQuery();
  if (rawMode === 'm0' || rawMode === 'm0_single_lane') {
    return { skip: true, mode: 'm0_single_lane' };
  }
  const rawHero = params.get('hero')?.trim();
  const autostart = params.get('autostart');
  const queryDailyKey = parseDailyDateKeyFromQuery();
  if (autostart === '1' || autostart === 'true' || (rawHero && rawHero.length > 0)) {
    return {
      skip: true,
      mode: 'standard_three_lane',
      ...(rawHero ? { heroId: rawHero } : {}),
      ...(queryDailyKey ? { dailyChallengeDateKey: queryDailyKey } : {}),
      ...(queryDifficulty ? { difficulty: queryDifficulty } : {}),
      ...(queryMapId ? { mapId: queryMapId } : {}),
      ...(queryMutator ? { mutator: queryMutator } : {}),
    };
  }
  return { skip: false };
}

export interface ResolvedHeroSelectDailyContext {
  readonly todayDateKey: string;
  readonly todayDailySeed: number;
  readonly runMode: RunLaunchMode;
}

/**
 * Resolves the active date key, deterministic daily seed, and run mode for HeroSelectScene.
 * Preserves an explicit `initData.dailyChallengeDateKey` (e.g. returning from a `?daily=YYYY-MM-DD`
 * run via "更换阵容" with `forceShow: true`) instead of silently drifting to the local clock date.
 */
export function resolveHeroSelectDailyContext(
  initData: HeroSelectSceneInitData,
  queryDailyKey: string | null = !initData.forceShow ? parseDailyDateKeyFromQuery() : null,
  fallbackTodayKey: string = formatDailyDateKey(),
): ResolvedHeroSelectDailyContext {
  const validInitDailyKey =
    initData.dailyChallengeDateKey && isValidDailyDateKey(initData.dailyChallengeDateKey)
      ? initData.dailyChallengeDateKey
      : null;
  const validQueryDailyKey =
    queryDailyKey && isValidDailyDateKey(queryDailyKey) ? queryDailyKey : null;
  const todayDateKey = validInitDailyKey ?? validQueryDailyKey ?? fallbackTodayKey;
  return {
    todayDateKey,
    todayDailySeed: computeDailyChallengeSeed(todayDateKey),
    runMode: validInitDailyKey !== null || validQueryDailyKey !== null ? 'daily' : 'standard',
  };
}

/**
 * Opening 1-main + 2-companion Hero Select & lane-deployment scene for 《烽垣三路》.
 * Mounts the Battlefield M3 Daily Challenge & Career Archive bar above the shared
 * Heroes-Team `mountHeroSelect` UI, handing confirmed runs straight into `BattleScene`.
 * Respects direct-launch query params (`?mode=m0`, `?hero=...`, `?autostart=1`, `?daily=1`) so
 * automated tests and quick-launch URLs continue jumping directly into battle.
 */
export class HeroSelectScene extends Phaser.Scene {
  private backdropEl: HTMLDivElement | null = null;
  private stageEl: HTMLDivElement | null = null;
  private heroSelectHandle: HeroSelectHandle | null = null;
  private careerArchiveOverlay: CareerArchiveOverlay | null = null;
  private initData: HeroSelectSceneInitData = {};
  private runMode: RunLaunchMode = 'standard';
  private difficulty: GameDifficulty = DEFAULT_DIFFICULTY;
  private mapId: BattlefieldMapId = DEFAULT_MAP_ID;
  private mutator: BattlefieldMutatorId = DEFAULT_MUTATOR;
  private randomRollCounter = 0;
  private customSeed: number | null = null;
  private todayDateKey = formatDailyDateKey();
  private todayDailySeed = computeDailyChallengeSeed(this.todayDateKey);
  private fitRafId: number | null = null;
  private cleanupListeners: Array<() => void> = [];
  private cleanedUp = false;

  constructor() {
    super('HeroSelectScene');
  }

  init(data?: HeroSelectSceneInitData): void {
    this.initData = data ?? {};
  }

  create(): void {
    this.cleanedUp = false;
    this.cleanupListeners = [];

    if (!this.initData.forceShow) {
      const bypass = shouldSkipHeroSelectByQuery();
      if (bypass.skip) {
        this.scene.start('BattleScene', {
          mode: bypass.mode,
          heroId: bypass.heroId,
          seed: this.initData.seed,
          ...(bypass.dailyChallengeDateKey
            ? { dailyChallengeDateKey: bypass.dailyChallengeDateKey }
            : {}),
          ...(bypass.difficulty
            ? { difficulty: bypass.difficulty }
            : this.initData.difficulty
              ? { difficulty: this.initData.difficulty }
              : {}),
          ...(bypass.mapId
            ? { mapId: bypass.mapId }
            : this.initData.mapId
              ? { mapId: this.initData.mapId }
              : {}),
          ...(bypass.mutator
            ? { mutator: bypass.mutator }
            : this.initData.mutator
              ? { mutator: this.initData.mutator }
              : {}),
        });
        return;
      }
    }

    const dailyCtx = resolveHeroSelectDailyContext(this.initData);
    this.todayDateKey = dailyCtx.todayDateKey;
    this.todayDailySeed = dailyCtx.todayDailySeed;
    this.runMode = dailyCtx.runMode;
    this.difficulty = this.initData.difficulty
      ? parseDifficulty(this.initData.difficulty)
      : (parseDifficultyFromQuery() ?? loadSavedDifficulty());
    this.mapId = this.initData.mapId
      ? parseMapId(this.initData.mapId)
      : (parseMapIdFromQuery() ?? loadSavedMapId());
    this.mutator = this.initData.mutator && isBattlefieldMutatorId(this.initData.mutator)
      ? this.initData.mutator
      : (parseMutatorFromQuery() ?? loadSavedMutator());
    const querySeed = !this.initData.forceShow ? parseSeedFromQuery() : null;
    this.customSeed = this.runMode === 'standard' ? querySeed : null;

    this.cameras.main.setBackgroundColor('#090d1f');
    this.drawBackdropAstrolabe();

    ensureOverlayStyles();

    const backdrop = document.createElement('div');
    backdrop.className = 'bl-hs-scene-backdrop';
    backdrop.dataset.testid = 'hero-select-backdrop';

    const stage = document.createElement('div');
    stage.className = 'bl-hs-scene-stage';

    const profile = loadProfile();
    const { m3Bar, mutatorStrip } = this.buildCareerAndDailyBar(profile);

    const heroSelectHost = document.createElement('div');
    heroSelectHost.className = 'bl-hs-m3-select-host';

    stage.append(m3Bar, mutatorStrip, heroSelectHost);
    backdrop.append(stage);
    document.body.append(backdrop);
    this.backdropEl = backdrop;
    this.stageEl = stage;

    const initialActiveLanes = getBattlefieldMapConfig(this.mapId).activeLanes;
    const initialInput: HeroSelectInput = this.initData.initialSquad
      ? {
          mainHeroId: this.initData.initialSquad.mainHeroId,
          companionHeroIds: this.initData.initialSquad.companionHeroIds,
          companionLanes: this.initData.initialSquad.companionLanes,
          inspectedHeroId: this.initData.initialSquad.mainHeroId,
          activeLanes: initialActiveLanes,
          ...(this.initData.initialSquad.mainBuildPathId
            ? { mainBuildPathId: this.initData.initialSquad.mainBuildPathId }
            : {}),
        }
      : { activeLanes: initialActiveLanes };

    this.heroSelectHandle = mountHeroSelect(
      heroSelectHost,
      {
        onConfirm: (selection) => {
          this.launchBattle(selection, this.runMode);
        },
        onSelectionChange: () => {
          this.scheduleFitStage();
        },
        onInspectHero: () => {
          this.scheduleFitStage();
        },
        onApplyPreset: () => {
          this.scheduleFitStage();
        },
        onDossierModeChange: () => {
          this.scheduleFitStage();
        },
      },
      initialInput,
    );

    const onResize = (): void => {
      this.scheduleFitStage();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onResize);
      this.fitStageToViewport();
      this.scheduleFitStage();
      this.cleanupListeners.push(() => {
        window.removeEventListener('resize', onResize);
      });
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanup, this);
  }

  private scheduleFitStage(): void {
    if (this.cleanedUp || typeof window === 'undefined' || this.fitRafId !== null) {
      return;
    }
    this.fitRafId = window.requestAnimationFrame(() => {
      this.fitRafId = null;
      this.fitStageToViewport();
    });
  }

  private fitStageToViewport(): void {
    if (this.cleanedUp || !this.stageEl || !this.backdropEl || typeof window === 'undefined') {
      return;
    }
    this.stageEl.style.transform = '';
    this.stageEl.style.margin = 'auto';
    this.backdropEl.style.alignItems = 'center';
    const naturalW = this.stageEl.scrollWidth || this.stageEl.offsetWidth;
    const naturalH = this.stageEl.scrollHeight || this.stageEl.offsetHeight;
    if (naturalW <= 0 || naturalH <= 0) {
      return;
    }
    const availW = Math.max(320, window.innerWidth - 16);
    const availH = Math.max(320, window.innerHeight - 10);
    const scale = Math.min(1, availW / naturalW, availH / naturalH);
    if (scale < 0.999) {
      this.backdropEl.style.alignItems = 'flex-start';
      const scaledH = naturalH * scale;
      const topGap = Math.max(4, Math.floor((window.innerHeight - scaledH) * 0.5) - 4);
      this.stageEl.style.margin = `${topGap}px auto 0`;
      this.stageEl.style.transformOrigin = 'top center';
      this.stageEl.style.transform = `scale(${scale.toFixed(4)})`;
    }
  }

  private buildCareerAndDailyBar(profile: CareerProfile): {
    m3Bar: HTMLDivElement;
    mutatorStrip: HTMLDivElement;
  } {
    const bar = document.createElement('div');
    bar.className = 'bl-hs-m3-bar';
    bar.dataset.testid = 'm3-career-bar';

    const left = document.createElement('div');
    left.className = 'bl-hs-m3-left';

    const toggle = document.createElement('div');
    toggle.className = 'bl-hs-m3-toggle';
    toggle.setAttribute('role', 'tablist');
    toggle.setAttribute('aria-label', '出征模式切换');

    const standardBtn = document.createElement('button');
    standardBtn.type = 'button';
    standardBtn.className = 'bl-hs-m3-mode-btn';
    standardBtn.dataset.testid = 'mode-standard-btn';
    standardBtn.textContent = '常规';
    standardBtn.title = '常规出征（随机确定性种子）';

    const dailyBtn = document.createElement('button');
    dailyBtn.type = 'button';
    dailyBtn.className = 'bl-hs-m3-mode-btn';
    dailyBtn.dataset.testid = 'mode-daily-btn';
    dailyBtn.textContent = `☀ 每日 · ${this.todayDateKey.slice(5)}`;
    dailyBtn.title = `每日挑战 · ${this.todayDateKey}（固定种子 #${this.todayDailySeed}）`;

    let seedGroupRef: HTMLDivElement | null = null;
    let dailyMetaRef: HTMLDivElement | null = null;
    let syncMutatorUiRef: (() => void) | null = null;
    const syncToggleUi = (): void => {
      const isDaily = this.runMode === 'daily';
      standardBtn.classList.toggle('is-active', !isDaily);
      dailyBtn.classList.toggle('is-active', isDaily);
      standardBtn.setAttribute('aria-selected', String(!isDaily));
      dailyBtn.setAttribute('aria-selected', String(isDaily));
      seedGroupRef?.classList.toggle('is-hidden', isDaily);
      dailyMetaRef?.classList.toggle('is-hidden', !isDaily);
      syncMutatorUiRef?.();
      this.scheduleFitStage();
    };

    const onSelectStandard = (): void => {
      this.runMode = 'standard';
      syncToggleUi();
    };
    const onSelectDaily = (): void => {
      this.runMode = 'daily';
      syncToggleUi();
    };
    standardBtn.addEventListener('click', onSelectStandard);
    dailyBtn.addEventListener('click', onSelectDaily);
    this.cleanupListeners.push(() => {
      standardBtn.removeEventListener('click', onSelectStandard);
      dailyBtn.removeEventListener('click', onSelectDaily);
    });
    syncToggleUi();
    toggle.append(standardBtn, dailyBtn);

    // Compact 2-way Battlefield Map switcher ([三路 | 双翼星坛])
    const mapGroup = document.createElement('div');
    mapGroup.className = 'bl-hs-m3-diff-group';
    mapGroup.dataset.testid = 'map-selector';
    const mapLabel = document.createElement('span');
    mapLabel.className = 'bl-hs-m3-diff-label';
    mapLabel.textContent = '地图';
    const mapToggle = document.createElement('div');
    mapToggle.className = 'bl-hs-m3-toggle';
    mapToggle.setAttribute('role', 'radiogroup');
    mapToggle.setAttribute('aria-label', '战场地图选择');

    const mapButtons: Array<{ id: BattlefieldMapId; el: HTMLButtonElement }> = [];
    const syncMapUi = (): void => {
      for (let i = 0; i < mapButtons.length; i++) {
        const { id, el } = mapButtons[i];
        const active = this.mapId === id;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-checked', String(active));
      }
      this.heroSelectHandle?.setActiveLanes?.(getBattlefieldMapConfig(this.mapId).activeLanes);
      this.scheduleFitStage();
    };
    for (let i = 0; i < ALL_MAP_IDS.length; i++) {
      const mId = ALL_MAP_IDS[i];
      const cfg = getBattlefieldMapConfig(mId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bl-hs-m3-diff-btn';
      btn.dataset.testid = `map-btn-${mId}`;
      btn.dataset.mapId = mId;
      btn.setAttribute('role', 'radio');
      btn.textContent = cfg.shortLabel;
      btn.title = `${cfg.name}（${cfg.tag}）：${cfg.description}`;
      const onMapClick = (): void => {
        this.mapId = mId;
        saveMapId(mId);
        syncMapUi();
      };
      btn.addEventListener('click', onMapClick);
      this.cleanupListeners.push(() => {
        btn.removeEventListener('click', onMapClick);
      });
      mapButtons.push({ id: mId, el: btn });
      mapToggle.append(btn);
    }
    syncMapUi();
    mapGroup.append(mapLabel, mapToggle);

    const diffGroup = document.createElement('div');
    diffGroup.className = 'bl-hs-m3-diff-group';
    diffGroup.dataset.testid = 'difficulty-selector';
    const diffLabel = document.createElement('span');
    diffLabel.className = 'bl-hs-m3-diff-label';
    diffLabel.textContent = '难度';
    const diffToggle = document.createElement('div');
    diffToggle.className = 'bl-hs-m3-toggle';
    diffToggle.setAttribute('role', 'radiogroup');
    diffToggle.setAttribute('aria-label', '关卡难度选择');

    const diffButtons: Array<{ id: GameDifficulty; el: HTMLButtonElement }> = [];
    const syncDiffUi = (): void => {
      for (let i = 0; i < diffButtons.length; i++) {
        const { id, el } = diffButtons[i];
        const active = this.difficulty === id;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-checked', String(active));
      }
    };
    for (let i = 0; i < ALL_DIFFICULTIES.length; i++) {
      const diffId = ALL_DIFFICULTIES[i];
      const cfg = getDifficultyConfig(diffId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bl-hs-m3-diff-btn is-${diffId}`;
      btn.dataset.testid = `difficulty-btn-${diffId}`;
      btn.dataset.difficulty = diffId;
      btn.setAttribute('role', 'radio');
      btn.textContent = cfg.label;
      btn.title = `${cfg.badgeLabel}（${cfg.shortTag}）：${cfg.description}`;
      const onClick = (): void => {
        this.difficulty = diffId;
        saveDifficulty(diffId);
        syncDiffUi();
      };
      btn.addEventListener('click', onClick);
      this.cleanupListeners.push(() => {
        btn.removeEventListener('click', onClick);
      });
      diffButtons.push({ id: diffId, el: btn });
      diffToggle.append(btn);
    }
    syncDiffUi();
    diffGroup.append(diffLabel, diffToggle);

    const seedGroup = document.createElement('div');
    seedGroup.className = 'bl-hs-m3-seed-group';
    seedGroup.dataset.testid = 'custom-seed-group';
    const seedLabel = document.createElement('span');
    seedLabel.className = 'bl-hs-m3-diff-label';
    seedLabel.textContent = '种子';
    const seedBox = document.createElement('div');
    seedBox.className = 'bl-hs-m3-seed-box';
    const seedHash = document.createElement('span');
    seedHash.className = 'bl-hs-m3-seed-hash';
    seedHash.textContent = '#';
    const seedInput = document.createElement('input');
    seedInput.type = 'text';
    seedInput.inputMode = 'numeric';
    seedInput.maxLength = 16;
    seedInput.className = 'bl-hs-m3-seed-input';
    seedInput.dataset.testid = 'custom-seed-input';
    seedInput.placeholder = '默认 / 粘贴种子';
    seedInput.setAttribute('aria-label', '自定义确定性种子');
    if (this.customSeed !== null) {
      seedInput.value = String(this.customSeed);
    }
    const seedClearBtn = document.createElement('button');
    seedClearBtn.type = 'button';
    seedClearBtn.className = 'bl-hs-m3-seed-clear is-hidden';
    seedClearBtn.dataset.testid = 'custom-seed-clear';
    seedClearBtn.title = '清除自定义种子，恢复默认';
    seedClearBtn.textContent = '×';

    const syncSeedUi = (): void => {
      const raw = seedInput.value.trim();
      const parsed = parseCustomSeedInput(raw);
      this.customSeed = parsed;
      const hasRaw = raw.length > 0;
      seedBox.classList.toggle('is-custom', parsed !== null);
      seedBox.classList.toggle('is-invalid', hasRaw && parsed === null);
      seedClearBtn.classList.toggle('is-hidden', !hasRaw);
      seedBox.title =
        parsed !== null
          ? `已锁定自定义种子 #${parsed}（支持从结算页复制粘贴）`
          : hasRaw
            ? '请输入 1 ~ 4294967295 的整数种子号（支持带 # 粘贴）'
            : '留空使用默认种子，或粘贴结算页复制的确定性种子号（如 #20261201）';
    };
    const onSeedInput = (): void => {
      if (/^\s*#/.test(seedInput.value)) {
        seedInput.value = seedInput.value.replace(/^\s*#+/, '');
      }
      syncSeedUi();
    };
    const onClearSeed = (): void => {
      seedInput.value = '';
      syncSeedUi();
      seedInput.focus();
    };
    seedInput.addEventListener('input', onSeedInput);
    seedClearBtn.addEventListener('click', onClearSeed);
    this.cleanupListeners.push(() => {
      seedInput.removeEventListener('input', onSeedInput);
      seedClearBtn.removeEventListener('click', onClearSeed);
    });
    syncSeedUi();
    seedBox.append(seedHash, seedInput, seedClearBtn);
    seedGroup.append(seedLabel, seedBox);

    const featured = getDailyFeaturedSquad(this.todayDateKey);
    const dailyRecord = profile.dailyRecords[this.todayDateKey];

    const dailyMeta = document.createElement('div');
    dailyMeta.className = 'bl-hs-m3-daily-meta';

    const statusPill = document.createElement('span');
    statusPill.className = dailyRecord?.cleared
      ? 'bl-hs-m3-daily-status is-cleared'
      : 'bl-hs-m3-daily-status';
    statusPill.dataset.testid = 'daily-status-pill';
    if (dailyRecord?.cleared) {
      statusPill.textContent = `今日已通关（${dailyRecord.attempts}次）`;
    } else if (dailyRecord) {
      statusPill.textContent = `今日最高 W${dailyRecord.bestWave}`;
    } else {
      statusPill.textContent = `固定种子 #${this.todayDailySeed}`;
    }

    const featuredText = document.createElement('span');
    featuredText.textContent = `推荐：${featured.title}`;
    dailyMeta.append(statusPill, featuredText);

    seedGroupRef = seedGroup;
    dailyMetaRef = dailyMeta;
    syncToggleUi();

    const quickDailyBtn = document.createElement('button');
    quickDailyBtn.type = 'button';
    quickDailyBtn.className = 'bl-hs-m3-quick-btn';
    quickDailyBtn.dataset.testid = 'daily-quick-launch';
    quickDailyBtn.title = `使用当日固定种子 #${this.todayDailySeed} 与推荐阵容「${featured.title}」立即出征`;
    quickDailyBtn.textContent = '每日速战';
    const onQuickDaily = (): void => {
      this.launchBattle(
        {
          mainHeroId: featured.mainHeroId,
          companionHeroIds: [featured.companionHeroIds[0], featured.companionHeroIds[1]],
          companionLanes: [featured.companionLanes[0], featured.companionLanes[1]],
        },
        'daily',
      );
    };
    quickDailyBtn.addEventListener('click', onQuickDaily);
    this.cleanupListeners.push(() => {
      quickDailyBtn.removeEventListener('click', onQuickDaily);
    });

    left.append(toggle, mapGroup, diffGroup, seedGroup, dailyMeta, quickDailyBtn);

    const right = document.createElement('button');
    right.type = 'button';
    right.className = 'bl-hs-m3-right bl-hs-m3-career-btn';
    right.dataset.testid = 'career-archive-trigger';
    right.title = '点击查看完整守垣生涯档案：勋章条件、各英雄胜率与近期战报复盘';

    const careerText = document.createElement('span');
    careerText.className = 'bl-hs-m3-career';
    careerText.dataset.testid = 'career-summary-text';
    if (profile.totalRuns === 0) {
      careerText.textContent = '守垣档案：新兵首次出征';
    } else {
      const bestLabel = profile.bestWave > 0 ? `最高 W${profile.bestWave}` : '待破波次';
      careerText.textContent = `守垣档案：出征 ${profile.totalRuns} · 胜 ${profile.totalWins} · ${bestLabel}`;
    }

    const badgesStrip = document.createElement('span');
    badgesStrip.className = 'bl-hs-m3-badges';
    badgesStrip.dataset.testid = 'career-badges-strip';
    const unlockedSet = new Set(profile.unlockedBadges);
    for (let i = 0; i < MILESTONE_BADGES.length; i++) {
      const badge = MILESTONE_BADGES[i];
      const unlocked = unlockedSet.has(badge.id);
      const badgeEl = document.createElement('span');
      badgeEl.className = unlocked ? 'bl-hs-m3-badge is-unlocked' : 'bl-hs-m3-badge';
      badgeEl.dataset.badgeId = badge.id;
      badgeEl.dataset.unlocked = unlocked ? '1' : '0';
      badgeEl.textContent = badge.symbol;
      badgeEl.title = `【${badge.name}】${badge.desc}（${unlocked ? '已解锁' : '未解锁'}）`;
      badgesStrip.append(badgeEl);
    }

    const badgeCount = document.createElement('span');
    badgeCount.className = 'bl-hs-m3-badge-count';
    badgeCount.dataset.testid = 'career-badge-count';
    badgeCount.textContent = `${profile.unlockedBadges.length}/${MILESTONE_BADGES.length}`;
    badgesStrip.append(badgeCount);

    const onOpenArchive = (): void => {
      right.blur();
      if (!this.careerArchiveOverlay) {
        this.careerArchiveOverlay = new CareerArchiveOverlay({
          onLoadRunSeed: (payload: LoadArchivedSeedPayload) => {
            this.mapId = payload.mapId;
            saveMapId(payload.mapId);
            syncMapUi();
            this.difficulty = payload.difficulty;
            saveDifficulty(payload.difficulty);
            syncDiffUi();
            this.mutator = payload.mutator ?? DEFAULT_MUTATOR;
            saveMutator(this.mutator);
            this.runMode = 'standard';
            syncToggleUi();
            seedInput.value = String(payload.seed);
            syncSeedUi();
          },
        });
      }
      this.careerArchiveOverlay.openWithProfile(loadProfile());
    };
    right.addEventListener('click', onOpenArchive);
    this.cleanupListeners.push(() => {
      right.removeEventListener('click', onOpenArchive);
    });

    right.append(careerText, badgesStrip);
    bar.append(left, right);

    // Compact second strip: Battlefield Mutator selector + 1-sentence explanation + Random Launch
    const mutatorStrip = document.createElement('div');
    mutatorStrip.className = 'bl-hs-mutator-strip';
    mutatorStrip.dataset.testid = 'hs-mutator-bar';

    const mutLeft = document.createElement('div');
    mutLeft.className = 'bl-hs-mutator-left';
    const mutLabel = document.createElement('span');
    mutLabel.className = 'bl-hs-m3-diff-label';
    mutLabel.textContent = '异象';

    const mutToggle = document.createElement('div');
    mutToggle.className = 'bl-hs-m3-toggle bl-hs-mutator-toggle';
    mutToggle.setAttribute('role', 'radiogroup');
    mutToggle.setAttribute('aria-label', '战场异象词条选择');

    const dailyMutatorPill = document.createElement('span');
    dailyMutatorPill.className = 'bl-hs-daily-mutator-pill is-hidden';
    dailyMutatorPill.dataset.testid = 'daily-mutator-badge';

    const mutDescEl = document.createElement('span');
    mutDescEl.className = 'bl-hs-mutator-desc';
    mutDescEl.dataset.testid = 'hs-mutator-desc';

    const mutButtons: Array<{ id: BattlefieldMutatorId; el: HTMLButtonElement }> = [];
    const syncMutatorUi = (): void => {
      const isDaily = this.runMode === 'daily';
      const activeId: BattlefieldMutatorId = isDaily
        ? getDailyMutatorForDate(this.todayDateKey)
        : this.mutator;
      const cfg = getMutatorConfig(activeId);

      mutToggle.classList.toggle('is-hidden', isDaily);
      dailyMutatorPill.classList.toggle('is-hidden', !isDaily);
      if (isDaily) {
        dailyMutatorPill.textContent = `☀ 今日异象 · ${cfg.label}`;
      }
      for (let i = 0; i < mutButtons.length; i++) {
        const { id, el } = mutButtons[i];
        const active = !isDaily && this.mutator === id;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-checked', String(active));
      }
      mutDescEl.textContent = cfg.description;
      mutDescEl.title = cfg.description;
      mutDescEl.classList.toggle('is-active-twist', activeId !== DEFAULT_MUTATOR);
    };

    for (let i = 0; i < ALL_MUTATORS.length; i++) {
      const mId = ALL_MUTATORS[i];
      const cfg = getMutatorConfig(mId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        mId === DEFAULT_MUTATOR ? 'bl-hs-mutator-btn' : 'bl-hs-mutator-btn is-mutator';
      btn.dataset.testid = `mutator-btn-${mId}`;
      btn.dataset.mutatorId = mId;
      btn.setAttribute('role', 'radio');
      btn.textContent = cfg.label;
      btn.title = `${cfg.label}：${cfg.description}`;
      const onMutClick = (): void => {
        this.mutator = mId;
        saveMutator(mId);
        syncMutatorUi();
      };
      btn.addEventListener('click', onMutClick);
      this.cleanupListeners.push(() => {
        btn.removeEventListener('click', onMutClick);
      });
      mutButtons.push({ id: mId, el: btn });
      mutToggle.append(btn);
    }

    syncMutatorUiRef = syncMutatorUi;
    syncMutatorUi();
    mutLeft.append(mutLabel, mutToggle, dailyMutatorPill);

    const randomBtn = document.createElement('button');
    randomBtn.type = 'button';
    randomBtn.className = 'bl-hs-random-btn';
    randomBtn.dataset.testid = 'hs-random-launch';
    randomBtn.textContent = '随机开局';
    randomBtn.title = '一键随机主控与随从阵容、地图及一条战场异象，立即预览并随时出战';
    const onRandomRoll = (): void => {
      randomBtn.blur();
      this.randomRollCounter += 1;
      const currentMain = this.heroSelectHandle?.getSelection().mainHeroId ?? null;
      const rollSeed =
        ((Date.now() & 0xffffffff) ^ Math.imul(this.randomRollCounter, 0x9e3779b1)) >>> 0 || 1;
      const roll = rollRandomLaunchConfig(rollSeed, currentMain);

      this.mapId = roll.mapId;
      saveMapId(roll.mapId);
      syncMapUi();

      if (this.heroSelectHandle) {
        this.heroSelectHandle.assignHero(roll.squad.mainHeroId, 'main');
        this.heroSelectHandle.assignHero(roll.squad.companionHeroIds[0], 'companion1');
        this.heroSelectHandle.assignHero(roll.squad.companionHeroIds[1], 'companion2');
        this.heroSelectHandle.setCompanionLane(0, roll.squad.companionLanes[0]);
        this.heroSelectHandle.setCompanionLane(1, roll.squad.companionLanes[1]);
        this.heroSelectHandle.inspectHero(roll.squad.mainHeroId);
      }

      if (this.runMode === 'standard') {
        this.mutator = roll.mutator;
        saveMutator(roll.mutator);
        syncMutatorUi();
        seedInput.value = '';
        syncSeedUi();
        this.initData = { ...this.initData, seed: roll.seed };
      }
      randomBtn.textContent = '再换一组';
      this.scheduleFitStage();
    };
    randomBtn.addEventListener('click', onRandomRoll);
    this.cleanupListeners.push(() => {
      randomBtn.removeEventListener('click', onRandomRoll);
    });

    mutatorStrip.append(mutLeft, mutDescEl, randomBtn);
    return { m3Bar: bar, mutatorStrip };
  }

  private drawBackdropAstrolabe(): void {
    const g = this.add.graphics();
    const cx = this.scale.width * 0.5;
    const cy = this.scale.height * 0.5;
    const rings = [240, 380, 520];
    const segments = 64;
    g.lineStyle(1, 0x2a3b6e, 0.25);
    for (let r = 0; r < rings.length; r++) {
      const radius = rings[r];
      g.beginPath();
      for (let i = 0; i < segments; i++) {
        const ang = (i / segments) * Math.PI * 2;
        const px = cx + Math.cos(ang) * radius;
        const py = cy + Math.sin(ang) * radius;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.closePath();
      g.strokePath();
    }
  }

  private launchBattle(selection: SquadSelection, mode: RunLaunchMode): void {
    if (this.cleanedUp) {
      return;
    }
    const activeLanes = getBattlefieldMapConfig(this.mapId).activeLanes;
    const confirmed = sanitizeSquadSelection({
      mainHeroId: selection.mainHeroId,
      companionHeroIds: [selection.companionHeroIds[0], selection.companionHeroIds[1]],
      companionLanes: [selection.companionLanes[0], selection.companionLanes[1]],
      activeLanes,
      ...(selection.mainBuildPathId ? { mainBuildPathId: selection.mainBuildPathId } : {}),
    });
    const isDaily = mode === 'daily';
    const safeStandardSeed =
      this.customSeed !== null
        ? this.customSeed
        : this.initData.seed !== undefined && this.initData.seed !== this.todayDailySeed
          ? this.initData.seed
          : undefined;
    const seed = isDaily ? this.todayDailySeed : safeStandardSeed;
    const dailyChallengeDateKey = isDaily ? this.todayDateKey : null;
    const effectiveMutator: BattlefieldMutatorId = isDaily
      ? getDailyMutatorForDate(this.todayDateKey)
      : this.mutator;
    this.cleanup();
    this.scene.start('BattleScene', {
      mode: 'standard_three_lane',
      seed,
      squad: confirmed,
      dailyChallengeDateKey,
      difficulty: this.difficulty,
      mapId: this.mapId,
      mutator: effectiveMutator,
    });
  }

  private cleanup(): void {
    if (this.cleanedUp) {
      return;
    }
    this.cleanedUp = true;
    if (this.fitRafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.fitRafId);
      this.fitRafId = null;
    }
    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners = [];
    this.heroSelectHandle?.destroy();
    this.heroSelectHandle = null;
    this.careerArchiveOverlay?.destroy();
    this.careerArchiveOverlay = null;
    this.backdropEl?.remove();
    this.backdropEl = null;
    this.stageEl = null;
  }
}
