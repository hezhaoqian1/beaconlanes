import Phaser from 'phaser';
import {
  SIM_DT,
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type BattlefieldMapId,
  type BattlefieldMutatorId,
  type CanonicalHeroId,
  type EntityId,
  type GamePhase,
  type HeroId,
  type ItemId,
  type LaneId,
  type SimAltarView,
  type SimEvent,
  type SimWorldView,
  type SkillSlot,
  type SkillTargetType,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import { SimWorld, type AstralAltarView } from '../sim/core/world.ts';
import { DOCTRINE_PARAMS } from '../sim/core/doctrine.ts';
import {
  DEFAULT_DIFFICULTY,
  getDifficultyConfig,
  isGameDifficulty,
  loadSavedDifficulty,
  parseDifficulty,
  type GameDifficulty,
} from '../sim/core/difficulty.ts';
import {
  DEFAULT_MUTATOR,
  getDailyMutatorForDate,
  getMutatorConfig,
  isBattlefieldMutatorId,
  loadSavedMutator,
  parseMutator,
} from '../sim/core/mutator.ts';
import {
  DEFAULT_MAP_ID,
  getBattlefieldMapConfig,
  isBattlefieldMapId,
  loadSavedMapId,
  parseMapId,
  TWIN_ALTAR_SPEC,
} from '../sim/lanes/map.ts';
import type { UpcomingWaveIntel } from '../sim/lanes/waves.ts';
import {
  computeDailyChallengeSeed,
  formatDailyDateKey,
  isValidDailyDateKey,
  loadProfile,
  recordAndSaveMatch,
  type StorageLike,
} from '../sim/core/persistence.ts';
import { HERO_MAP } from '../data/heroes.ts';
import { createHeroSystem, type HeroSystem } from '../sim/heroes/hooks.ts';
import { resolveNightswallowRTarget } from '../sim/heroes/nightswallow.ts';
import {
  SoundEngine,
  syncBattleMilestoneAudio,
  syncHeroZoneAudio,
} from '../audio/soundEngine.ts';
import {
  BattlefieldRenderer,
  type AimPreviewState,
  type HeroCadenceRenderHint,
  type HeroRenderHints,
  type TowerWorkPreview,
  type TowerWorkPreviewKind,
  type WayweaverRenderHint,
  type WindplumeRenderHint,
} from '../render/battlefieldRenderer.ts';
import {
  M0Hud,
  MINIMAP_LONG_RANGE_THRESHOLD,
  type MinimapSkillRangePreview,
  type SkillCardSpec,
  type SkillCastRejectReason,
} from '../render/m0Hud.ts';
import type { ViewportRect } from '../render/laneAlerts.ts';
import {
  loadOnboardingCompleted,
  saveOnboardingCompleted,
  shouldSkipOnboardingForPlayer,
} from '../render/onboardingGuide.ts';
import {
  CAMP_TOWER_REBUILD_COST,
  CAMP_TOWER_REPAIR_COST,
  CAMP_TOWER_REPAIR_HEAL,
  PrepCampOverlay,
} from '../render/prepCampOverlay.ts';
import { LiveScoreboardOverlay } from '../render/liveScoreboardOverlay.ts';
import { PauseOverlay } from '../render/pauseOverlay.ts';
import { DoctrineChooserOverlay } from '../render/doctrineChooserOverlay.ts';
import type { SquadSelection } from '../ui/heroSelect.ts';

export interface BattleSceneInitData {
  seed?: number;
  mode?: 'm0_single_lane' | 'standard_three_lane';
  mapId?: BattlefieldMapId;
  difficulty?: GameDifficulty;
  mutator?: BattlefieldMutatorId;
  heroId?: HeroId;
  squad?: SquadSelection;
  dailyChallengeDateKey?: string | null;
}

interface MovementKeys {
  w: Phaser.Input.Keyboard.Key;
  a: Phaser.Input.Keyboard.Key;
  s: Phaser.Input.Keyboard.Key;
  d: Phaser.Input.Keyboard.Key;
  up: Phaser.Input.Keyboard.Key;
  down: Phaser.Input.Keyboard.Key;
  left: Phaser.Input.Keyboard.Key;
  right: Phaser.Input.Keyboard.Key;
}

interface SkillAimMeta {
  skillId?: string;
  range: number;
  aoeRadius?: number;
  corridorWidth?: number;
  color: number;
  colorHex: string;
  targetType: SkillTargetType;
  disengageAwayFromEnemy?: boolean;
  blockedByRoot?: boolean;
  manaCost: number;
  manaCosts?: readonly number[];
  unlockLevel: number;
}

const DEFAULT_SEED = 20261128;
const DIAG_COMPONENT = 0.7071;
const MAX_FRAME_DT = 0.1;
const MAX_STEPS_PER_FRAME = 6;
const CLICK_ASSIST_PADDING = 46;
const CAMERA_LERP_RATE = 8.5;
const LOOKAHEAD_X = 48;
const LOOKAHEAD_Y = 72;
const CAST_PREVIEW_DURATION = 0.36;
const THREE_LANE_DEFAULT_ZOOM = 0.86;
const MIN_CAMERA_ZOOM = 0.7;
const MAX_CAMERA_ZOOM = 1.08;
const LANE_PEEK_DURATION = 1.65;
const TOWER_CRITICAL_ENTER_RATIO = 0.3;
const TOWER_CRITICAL_EXIT_RATIO = 0.4;

const M0_SKILL_AIM_META: Readonly<Record<SkillSlot, SkillAimMeta>> = {
  Q: { range: 320, aoeRadius: 95, color: 0x4de0d0, colorHex: '#4de0d0', targetType: 'direction', manaCost: 35, unlockLevel: 1 },
  W: { range: 96, color: 0xf2b84b, colorHex: '#f2b84b', targetType: 'self', manaCost: 40, unlockLevel: 1 },
  E: { range: 220, aoeRadius: 90, color: 0xf2b84b, colorHex: '#f2b84b', targetType: 'direction', blockedByRoot: true, manaCost: 35, unlockLevel: 1 },
  R: { range: 420, aoeRadius: 165, color: 0xffa630, colorHex: '#ffa630', targetType: 'point', manaCost: 80, unlockLevel: 1 },
};

const M0_DEFAULT_SKILL_CARDS: readonly SkillCardSpec[] = [
  { slot: 'Q', name: '星弧斩', manaCost: 35, fallbackCooldownSec: 4.5, unlockLevel: 1 },
  { slot: 'W', name: '烽火护壁', manaCost: 40, fallbackCooldownSec: 8, unlockLevel: 1 },
  { slot: 'E', name: '踏星步', manaCost: 35, fallbackCooldownSec: 7, unlockLevel: 1 },
  { slot: 'R', name: '炽垣星落', manaCost: 80, fallbackCooldownSec: 18, unlockLevel: 1 },
];

function parseInitialMode(initMode?: 'm0_single_lane' | 'standard_three_lane'): 'm0_single_lane' | 'standard_three_lane' {
  if (initMode) return initMode;
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('mode');
    if (raw === 'm0' || raw === 'm0_single_lane') {
      return 'm0_single_lane';
    }
  }
  return 'standard_three_lane';
}

function parseInitialDifficulty(
  initDifficulty: GameDifficulty | undefined,
  mode: 'm0_single_lane' | 'standard_three_lane',
): GameDifficulty {
  if (mode !== 'standard_three_lane') {
    return DEFAULT_DIFFICULTY;
  }
  if (initDifficulty && isGameDifficulty(initDifficulty)) {
    return initDifficulty;
  }
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('difficulty')?.trim().toLowerCase();
    if (raw && isGameDifficulty(raw)) {
      return raw;
    }
  }
  return loadSavedDifficulty();
}

function parseInitialMapId(
  initMapId: BattlefieldMapId | undefined,
  mode: 'm0_single_lane' | 'standard_three_lane',
): BattlefieldMapId {
  if (mode !== 'standard_three_lane') {
    return DEFAULT_MAP_ID;
  }
  if (initMapId && isBattlefieldMapId(initMapId)) {
    return initMapId;
  }
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('map')?.trim().toLowerCase();
    if (raw && isBattlefieldMapId(raw)) {
      return raw;
    }
  }
  return loadSavedMapId();
}

function parseInitialHeroId(initHeroId?: HeroId): HeroId | undefined {
  if (initHeroId) return initHeroId;
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('hero');
    if (raw && raw.trim() !== '') {
      return raw.trim();
    }
  }
  return undefined;
}

function parseInitialDailyDateKey(
  initDateKey: string | null | undefined,
  mode: 'm0_single_lane' | 'standard_three_lane',
): string | null {
  if (mode !== 'standard_three_lane' || initDateKey === null) {
    return null;
  }
  if (typeof initDateKey === 'string') {
    return isValidDailyDateKey(initDateKey) ? initDateKey : null;
  }
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('daily');
    if (raw === '1' || raw === 'true') {
      return formatDailyDateKey();
    }
    if (raw && isValidDailyDateKey(raw)) {
      return raw;
    }
  }
  return null;
}

function parseInitialMutator(
  initMutator: BattlefieldMutatorId | undefined,
  mode: 'm0_single_lane' | 'standard_three_lane',
  dailyDateKey: string | null,
): BattlefieldMutatorId {
  if (mode !== 'standard_three_lane') {
    return DEFAULT_MUTATOR;
  }
  if (dailyDateKey) {
    return getDailyMutatorForDate(dailyDateKey);
  }
  if (initMutator && isBattlefieldMutatorId(initMutator)) {
    return initMutator;
  }
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('mutator')?.trim().toLowerCase();
    if (raw) {
      return parseMutator(raw);
    }
  }
  return loadSavedMutator();
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

const TOWER_TIER_REPAIR_PRIORITY: Readonly<Record<string, number>> = {
  inner: 3,
  wall: 2,
  outer: 1,
};

/**
 * Picks the living ally tower with the lowest HP ratio that qualifies for repair
 * (`ceil(hp) < ceil(maxHp)`), breaking ties by lower absolute HP then inner > wall > outer.
 */
export function findMostDamagedRepairableTower(units: readonly UnitState[]): UnitState | null {
  let best: UnitState | null = null;
  let bestRatio = Infinity;
  let bestHp = Infinity;
  let bestPriority = -1;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.kind !== 'tower' || u.team !== 'ally' || !u.alive) {
      continue;
    }
    if (Math.ceil(u.hp) >= Math.ceil(u.maxHp)) {
      continue;
    }
    const ratio = u.hp / Math.max(1, u.maxHp);
    const prio = u.towerTier ? (TOWER_TIER_REPAIR_PRIORITY[u.towerTier] ?? 0) : 0;
    if (
      ratio < bestRatio - 1e-6 ||
      (Math.abs(ratio - bestRatio) <= 1e-6 &&
        (u.hp < bestHp - 1e-6 || (Math.abs(u.hp - bestHp) <= 1e-6 && prio > bestPriority)))
    ) {
      best = u;
      bestRatio = ratio;
      bestHp = u.hp;
      bestPriority = prio;
    }
  }
  return best;
}

function parseInitialSeed(initSeed?: number): number {
  if (typeof initSeed === 'number' && Number.isFinite(initSeed)) {
    const normalized = Math.trunc(initSeed) >>> 0;
    return normalized > 0 ? normalized : DEFAULT_SEED;
  }

  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('seed');
    if (raw !== null && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && Number.isInteger(parsed)) {
        const normalized = parsed >>> 0;
        return normalized > 0 ? normalized : DEFAULT_SEED;
      }
    }
  }

  return DEFAULT_SEED;
}

function nextDeterministicSeed(seed: number): number {
  const next = ((seed >>> 0) + 1) >>> 0;
  return next > 0 ? next : 1;
}

function parseForceTutorialFromQuery(): boolean {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('tutorial') ?? params.get('onboarding');
  if (!raw) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

/**
 * Playable BattleScene for 《烽垣三路》 (Beacon Lanes), supporting both three-lane standard
 * mode and M0 single-lane mode. Drives SimWorld strictly with a fixed 60Hz SIM_DT accumulator,
 * renders via BattlefieldRenderer + M0Hud, and synthesizes audio cues via SoundEngine.
 */
export class BattleScene extends Phaser.Scene {
  private world!: SimWorld;
  private heroSystem: HeroSystem | null = null;
  private battlefieldRenderer!: BattlefieldRenderer;
  private hud!: M0Hud;
  private prepCamp!: PrepCampOverlay;
  private liveScoreboard?: LiveScoreboardOverlay;
  private pauseOverlay?: PauseOverlay;
  private doctrineChooser?: DoctrineChooserOverlay;
  private soundEngine!: SoundEngine;
  private paused = false;

  private currentSeed = DEFAULT_SEED;
  private lastStandardSeed = DEFAULT_SEED;
  private currentMode: 'm0_single_lane' | 'standard_three_lane' = 'standard_three_lane';
  private currentMapId: BattlefieldMapId = DEFAULT_MAP_ID;
  private currentDifficulty: GameDifficulty = DEFAULT_DIFFICULTY;
  private currentMutator: BattlefieldMutatorId = DEFAULT_MUTATOR;
  private dailyChallengeDateKey: string | null = null;
  private preferredHeroId: HeroId | undefined;
  private selectedSquad: SquadSelection | undefined;
  private activeSkillAimMeta: Record<SkillSlot, SkillAimMeta> = { ...M0_SKILL_AIM_META };
  private latestView!: SimWorldView;
  private accumulator = 0;
  private matchRecorded = false;
  private bossesSlainThisMatch = 0;
  private beastsSlainThisMatch = 0;
  private profileStorage: StorageLike | null | undefined = undefined;
  private forceTutorial = false;

  private moveKeys: MovementKeys | null = null;
  private lastMoveX = 0;
  private lastMoveY = 0;
  private prevPlayerHeroAlive = true;
  private prevLifelineArmed = false;
  private prevUnyieldingArmed = false;
  private lastPrepCountdownSec: number | null = null;
  private prevPlayerUltCdTicks = 0;
  private prevAltarContested = false;

  private camFocusX = 600;
  private camFocusY = 860;
  private cameraZoom = THREE_LANE_DEFAULT_ZOOM;
  private lanePeekTarget: Vec2 | null = null;
  private lanePeekTimer = 0;
  private lanePeekHold = false;
  private readonly tempWorldPoint = new Phaser.Math.Vector2();
  private readonly minimapRangeTargetScratch: { x: number; y: number } = { x: 0, y: 0 };
  private readonly viewportRectScratch: {
    x: number;
    y: number;
    width: number;
    height: number;
  } = { x: 0, y: 0, width: 0, height: 0 };
  private readonly minimapRangePreviewScratch: {
    range: number;
    colorHex: string;
    aoeRadius: number;
    targetPos: Vec2 | null;
  } = { range: 0, colorHex: '#a3e635', aoeRadius: 0, targetPos: null };
  private readonly aimPreviewTargetScratch: { x: number; y: number } = { x: 0, y: 0 };
  private readonly aimPreviewScratch: {
    origin: Vec2;
    range: number;
    targetPos: Vec2;
    aoeRadius?: number;
    targetType: SkillTargetType;
    corridorWidth?: number;
    color: number;
    alpha: number;
  } = {
    origin: { x: 0, y: 0 },
    range: 0,
    targetPos: this.aimPreviewTargetScratch,
    targetType: 'point',
    color: 0xf2b84b,
    alpha: 0.42,
  };
  private lastAimPreviewColorHex = '#a3e635';

  private hoveredSkill: SkillSlot | null = null;
  private hasHoveredTowerWork = false;
  private readonly hoveredTowerWorkScratch: {
    towerId: EntityId;
    kind: TowerWorkPreviewKind;
  } = { towerId: -1, kind: 'inspect' };
  private readonly towerWorkPreviewScratch: {
    towerId: EntityId;
    kind: TowerWorkPreviewKind;
    healAmount?: number;
    shieldGain?: number;
    cost?: number;
    affordable?: boolean;
  } = { towerId: -1, kind: 'inspect' };
  private activeCastPreviewSlot: SkillSlot | null = null;
  private activeCastPreviewTimer = 0;
  private activeCastPreviewTarget: Vec2 | null = null;
  private hasPointerMoved = false;
  private readonly seenAudioZoneIds = new Set<EntityId>();
  private readonly announcedBossIds = new Set<EntityId>();
  private readonly announcedBeastIds = new Set<EntityId>();
  private readonly criticalAlertedTowerIds = new Set<EntityId>();
  private readonly suppressedUltHeroIdsScratch = new Set<EntityId>();
  private readonly tickEventsScratch: SimEvent[] = [];
  private readonly soundEventsScratch: SimEvent[] = [];
  private readonly windplumeHintsScratch = new Map<EntityId, WindplumeRenderHint>();
  private readonly windplumeHintEntryScratch: {
    shotsUntilPiercing: number;
    nextShotIsPiercing: boolean;
  } = { shotsUntilPiercing: 4, nextShotIsPiercing: false };
  private readonly wayweaverHintsScratch = new Map<EntityId, WayweaverRenderHint>();
  private readonly wayweaverHintEntryScratch: {
    attacksTowardShuttle: number;
    attacksPerShuttle: number;
    shuttleReady: boolean;
  } = { attacksTowardShuttle: 0, attacksPerShuttle: 4, shuttleReady: false };
  private readonly starsparkBurnStacksScratch = new Map<EntityId, number>();
  private readonly cadenceHintsScratch = new Map<EntityId, HeroCadenceRenderHint>();
  private readonly cadencePoolScratch: Array<{
    stacks?: number;
    maxStacks?: number;
    armed?: boolean;
    windowRatio?: number;
    color?: number;
    peakColor?: number;
  }> = [{}, {}, {}];
  private cadencePoolUsed = 0;
  private readonly heroRenderHintsScratch: {
    readonly windplumeByUnitId: ReadonlyMap<EntityId, WindplumeRenderHint>;
    readonly wayweaverByUnitId: ReadonlyMap<EntityId, WayweaverRenderHint>;
    readonly starsparkBurnStacksByTarget: ReadonlyMap<EntityId, number>;
    readonly cadenceByUnitId: ReadonlyMap<EntityId, HeroCadenceRenderHint>;
    playerFocusTargetId: EntityId | null;
  } = {
    windplumeByUnitId: this.windplumeHintsScratch,
    wayweaverByUnitId: this.wayweaverHintsScratch,
    starsparkBurnStacksByTarget: this.starsparkBurnStacksScratch,
    cadenceByUnitId: this.cadenceHintsScratch,
    playerFocusTargetId: null,
  };
  private heroHintsDirty = true;
  private hudStateDirty = true;
  private lastSyncedPrepCampOpen = false;
  private lastSyncedDoctrineOfferWave = -1;
  private cachedHeroRenderHints: HeroRenderHints | null = null;
  private cachedPlayerHeroIdx = -1;
  private lastIntelPhase: GamePhase | '' = '';
  private lastIntelWave = -1;
  private lastIntelSeed = -1;
  private cachedUpcomingWaveIntel: UpcomingWaveIntel | null = null;

  private cleanedUp = false;

  constructor() {
    super('BattleScene');
  }

  init(data?: BattleSceneInitData): void {
    this.currentMode = parseInitialMode(data?.mode);
    this.currentMapId = parseInitialMapId(data?.mapId, this.currentMode);
    this.currentDifficulty = parseInitialDifficulty(data?.difficulty, this.currentMode);
    this.dailyChallengeDateKey = parseInitialDailyDateKey(
      data?.dailyChallengeDateKey,
      this.currentMode,
    );
    this.currentMutator = parseInitialMutator(
      data?.mutator,
      this.currentMode,
      this.dailyChallengeDateKey,
    );
    const parsedSeed = parseInitialSeed(data?.seed);
    if (this.dailyChallengeDateKey) {
      const dailySeed = computeDailyChallengeSeed(this.dailyChallengeDateKey);
      this.currentSeed = dailySeed;
      if (data?.seed !== undefined && parsedSeed !== dailySeed) {
        this.lastStandardSeed = parsedSeed;
      }
    } else {
      this.currentSeed = parsedSeed;
      this.lastStandardSeed = parsedSeed;
    }
    const initBuildPathId =
      typeof data?.squad?.mainBuildPathId === 'string' &&
      data.squad.mainBuildPathId.trim().length > 0
        ? data.squad.mainBuildPathId.trim()
        : undefined;
    this.selectedSquad = data?.squad
      ? {
          mainHeroId: data.squad.mainHeroId,
          companionHeroIds: [data.squad.companionHeroIds[0], data.squad.companionHeroIds[1]],
          companionLanes: [data.squad.companionLanes[0], data.squad.companionLanes[1]],
          ...(initBuildPathId ? { mainBuildPathId: initBuildPathId } : {}),
        }
      : undefined;
    this.preferredHeroId = this.selectedSquad?.mainHeroId ?? parseInitialHeroId(data?.heroId);
  }

  create(): void {
    this.cleanedUp = false;
    this.accumulator = 0;
    this.lastMoveX = 0;
    this.lastMoveY = 0;
    this.prevPlayerHeroAlive = true;
    this.prevLifelineArmed = false;
    this.prevUnyieldingArmed = false;
    this.lastPrepCountdownSec = null;
    this.prevPlayerUltCdTicks = 0;
    this.prevAltarContested = false;
    this.criticalAlertedTowerIds.clear();
    this.tickEventsScratch.length = 0;
    this.soundEventsScratch.length = 0;
    this.heroHintsDirty = true;
    this.hudStateDirty = true;
    this.lastSyncedPrepCampOpen = false;
    this.lastSyncedDoctrineOfferWave = -1;
    this.cachedHeroRenderHints = null;
    this.hoveredSkill = null;
    this.hasHoveredTowerWork = false;
    this.activeCastPreviewSlot = null;
    this.activeCastPreviewTimer = 0;
    this.activeCastPreviewTarget = null;
    this.hasPointerMoved = false;
    this.lanePeekTarget = null;
    this.lanePeekTimer = 0;
    this.lanePeekHold = false;
    this.cameraZoom = this.currentMode === 'standard_three_lane' ? THREE_LANE_DEFAULT_ZOOM : 1.0;

    this.soundEngine = new SoundEngine({ persist: true });
    this.battlefieldRenderer = new BattlefieldRenderer(this);
    this.hud = new M0Hud({
      onCastSkill: (slot) => {
        this.castSkill(slot, 'hud');
      },
      onStartWaveEarly: () => {
        this.requestStartWaveEarly();
      },
      onRepairTower: (towerId) => {
        this.requestRepairTower(towerId);
      },
      onRebuildTower: (towerId) => {
        this.requestRebuildTower(towerId);
      },
      onToggleCamp: () => {
        this.togglePrepCamp();
      },
      onToggleScoreboard: () => {
        this.toggleScoreboard();
      },
      onTogglePause: () => {
        this.togglePause();
      },
      onOpenDoctrineChooser: () => {
        this.openDoctrineChooser();
      },
      onFocusLane: (lane) => {
        this.peekLane(lane);
      },
      onFocusPoint: (pos, hold) => {
        this.peekPoint(pos, Boolean(hold));
      },
      onLaneLeak: () => {
        this.soundEngine.triggerAlertCue('lane_leak', this.latestView.tick);
      },
      onToggleMute: () => {
        this.toggleMute();
      },
      onRestart: () => {
        this.restartBattle(false);
      },
      onRetrySameSeed: () => {
        this.restartBattle(true);
      },
      onChangeSquad:
        this.currentMode === 'standard_three_lane'
          ? () => {
              this.returnToHeroSelect();
            }
          : undefined,
      onSkillHover: (slot) => {
        this.hoveredSkill = slot;
      },
      onHoverTowerWork: (intent) => {
        if (intent === null) {
          this.hasHoveredTowerWork = false;
          return;
        }
        this.hoveredTowerWorkScratch.towerId = intent.towerId;
        this.hoveredTowerWorkScratch.kind = intent.kind;
        this.hasHoveredTowerWork = true;
      },
      onOnboardingComplete: () => {
        if (this.currentMode === 'standard_three_lane') {
          saveOnboardingCompleted(true, this.profileStorage);
        }
      },
    });
    this.forceTutorial = parseForceTutorialFromQuery();
    if (this.shouldSuppressOnboarding()) {
      this.hud.setOnboardingInitiallyDismissed(true);
    }
    this.prepCamp = new PrepCampOverlay({
      onBuyItem: (itemId) => {
        this.requestBuyItem(itemId);
      },
      onSellItem: (slotIndex) => {
        this.requestSellItem(slotIndex);
      },
      onRepairTower: (towerId) => {
        this.requestRepairTower(towerId);
      },
      onUpgradeTower: (towerId) => {
        this.requestUpgradeTower(towerId);
      },
      onRebuildTower: (towerId) => {
        this.requestRebuildTower(towerId);
      },
      onAssignCompanionLane: (heroId, lane) => {
        this.requestAssignCompanionLane(heroId, lane);
      },
      onStartWaveEarly: () => {
        this.requestStartWaveEarly();
      },
      onOpenChange: (open) => {
        this.hudStateDirty = true;
        this.hud.setCampOpen(open);
        if (open) {
          this.liveScoreboard?.setOpen(false);
          this.doctrineChooser?.setOpen(false);
          this.lanePeekHold = false;
          this.hoveredSkill = null;
          this.hasHoveredTowerWork = false;
          this.pushQuantizedMove(0, 0);
        }
      },
    });
    this.prepCamp.setPreferredBuildPathId(this.selectedSquad?.mainBuildPathId ?? null);
    this.doctrineChooser = new DoctrineChooserOverlay({
      onSelectDoctrine: (doctrineId) => {
        this.requestSelectDoctrine(doctrineId);
      },
      onOpenChange: (open) => {
        this.hudStateDirty = true;
        if (open) {
          this.liveScoreboard?.setOpen(false);
          this.prepCamp?.setOpen(false);
          this.lanePeekHold = false;
          this.hoveredSkill = null;
          this.hasHoveredTowerWork = false;
          this.pushQuantizedMove(0, 0);
        }
      },
    });
    this.liveScoreboard = new LiveScoreboardOverlay({
      onFocusLane: (lane) => {
        this.liveScoreboard?.setOpen(false);
        this.peekLane(lane);
      },
      onFocusPoint: (pos) => {
        this.liveScoreboard?.setOpen(false);
        this.peekPoint(pos);
      },
      onOpenChange: (open) => {
        this.hudStateDirty = true;
        if (open) {
          if (this.prepCamp?.isOpen()) {
            this.prepCamp.setOpen(false);
          }
          if (this.doctrineChooser?.isOpen()) {
            this.doctrineChooser.setOpen(false);
          }
          this.hoveredSkill = null;
          this.hasHoveredTowerWork = false;
        }
        this.hud.setScoreboardOpen?.(open);
      },
    });
    this.pauseOverlay = new PauseOverlay({
      onResume: () => {
        this.setPaused(false);
      },
      onRestart: () => {
        this.restartBattle(false);
      },
      onRetrySameSeed: () => {
        this.restartBattle(true);
      },
      onChangeSquad:
        this.currentMode === 'standard_three_lane'
          ? () => {
              this.returnToHeroSelect();
            }
          : undefined,
      onToggleMute: () => {
        this.toggleMute();
      },
      onVolumeChange: (volumePct) => {
        this.setAudioVolumePct(volumePct);
      },
    });
    this.hud.setMuted(this.soundEngine.isMuted());
    this.pauseOverlay.setMuted(this.soundEngine.isMuted());
    this.pauseOverlay.setVolumePct(this.soundEngine.getVolumePct());

    this.startWorld(this.currentSeed);
    this.bindInputs();

    this.scale.on('resize', this.handleScaleResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanup, this);

    // Render opening snapshot immediately on frame 0
    const altarView = this.getLiveAltarView();
    this.hud.setAltarView?.(altarView);
    const openingUpcomingIntel = this.syncUpcomingWaveIntel(this.latestView, true);
    this.syncPlayerSkillOverrides(this.latestView);
    this.syncPlayerItemPassivesHud(this.latestView);
    this.cachedHeroRenderHints = this.collectHeroRenderHints(this.latestView);
    this.heroHintsDirty = false;
    this.doctrineChooser?.sync(
      this.latestView.doctrines,
      false,
      this.findPlayerHero(this.latestView)?.heroId ?? null,
      this.getActiveMainBuildPathId(),
      this.latestView,
    );
    this.hud.update(this.latestView, this.tickEventsScratch, this.getCameraViewportRect());
    this.hudStateDirty = false;
    this.lastSyncedPrepCampOpen = this.prepCamp.isOpen();
    this.lastSyncedDoctrineOfferWave = this.latestView.doctrines?.pendingOffer?.wave ?? -1;
    this.battlefieldRenderer.render(
      this.latestView,
      this.tickEventsScratch,
      0,
      null,
      this.hud.getOnboardingWorldCue?.() ?? null,
      this.cachedHeroRenderHints,
      altarView,
      openingUpcomingIntel,
    );
  }

  update(_time: number, delta: number): void {
    if (this.cleanedUp || this.paused) {
      return;
    }

    const frameDt = Math.min(Math.max(delta, 0) / 1000, MAX_FRAME_DT);
    this.accumulator += frameDt;

    const playerAliveBeforeStep = this.findPlayerHero(this.latestView)?.alive ?? false;
    if (playerAliveBeforeStep !== this.prevPlayerHeroAlive) {
      this.prevPlayerHeroAlive = playerAliveBeforeStep;
      this.lastMoveX = 0;
      this.lastMoveY = 0;
    }

    this.syncMovementInput();

    const tickEvents = this.tickEventsScratch;
    tickEvents.length = 0;
    this.soundEventsScratch.length = 0;
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
      this.accumulator -= SIM_DT;
      const stepEvents = this.world.step();
      for (let i = 0; i < stepEvents.length; i++) {
        tickEvents.push(stepEvents[i]);
      }
      steps += 1;
    }

    this.suppressedUltHeroIdsScratch.clear();
    if (steps > 0) {
      this.latestView = this.world.getReadOnlyWorldView();
      const playerAliveAfterStep = this.findPlayerHero(this.latestView)?.alive ?? false;
      if (playerAliveAfterStep !== this.prevPlayerHeroAlive) {
        this.prevPlayerHeroAlive = playerAliveAfterStep;
        this.lastMoveX = 0;
        this.lastMoveY = 0;
        if (playerAliveAfterStep) {
          // Immediately re-enqueue held movement keys on respawn frame so player never stalls at spawn
          this.syncMovementInput();
          if (this.latestView.phase === 'prep' || this.latestView.phase === 'wave') {
            this.soundEngine.triggerAlertCue('hero_revived', this.latestView.tick);
          }
        }
      }
      syncHeroZoneAudio(
        this.latestView.zones,
        this.latestView.tick,
        this.seenAudioZoneIds,
        this.soundEngine,
        this.suppressedUltHeroIdsScratch,
      );
    }

    if (tickEvents.length > 0) {
      let soundEvents: readonly SimEvent[] = tickEvents;
      if (this.suppressedUltHeroIdsScratch.size > 0) {
        const filtered = this.soundEventsScratch;
        filtered.length = 0;
        for (let i = 0; i < tickEvents.length; i++) {
          const ev = tickEvents[i];
          if (
            !(
              ev.type === 'skill_cast' &&
              ev.slot === 'R' &&
              this.suppressedUltHeroIdsScratch.has(ev.heroId)
            )
          ) {
            filtered.push(ev);
          }
        }
        soundEvents = filtered;
      }
      if (soundEvents.length > 0) {
        this.soundEngine.processEvents(soundEvents, this.latestView.playerHeroId);
      }
      syncBattleMilestoneAudio(
        this.latestView,
        tickEvents,
        this.announcedBossIds,
        this.announcedBeastIds,
        this.soundEngine,
      );
      let closedCamp = false;
      for (let i = 0; i < tickEvents.length; i++) {
        const ev = tickEvents[i];
        if (ev.type === 'beast_slain') {
          this.beastsSlainThisMatch += 1;
        } else if (ev.type === 'kill' && ev.victimKind === 'boss') {
          this.bossesSlainThisMatch += 1;
        } else if (!closedCamp && ev.type === 'phase_change' && ev.phase === 'wave') {
          if (this.prepCamp.isOpen()) {
            this.prepCamp.setOpen(false);
          }
          if (this.doctrineChooser?.isOpen()) {
            this.doctrineChooser.setOpen(false);
          }
          closedCamp = true;
        }
      }
    }

    const altarView = this.getLiveAltarView();
    if (steps > 0) {
      this.syncBattlePacingAudio(this.latestView, altarView);
    }

    if (
      !this.matchRecorded &&
      (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat')
    ) {
      this.recenterCamera();
      if (this.prepCamp?.isOpen()) {
        this.prepCamp.setOpen(false);
      }
      if (this.liveScoreboard?.isOpen()) {
        this.liveScoreboard.setOpen(false);
      }
      if (this.doctrineChooser?.isOpen()) {
        this.doctrineChooser.setOpen(false);
      }
      this.recordCompletedMatch(this.latestView);
    }

    if (this.activeCastPreviewTimer > 0) {
      this.activeCastPreviewTimer = Math.max(0, this.activeCastPreviewTimer - frameDt);
      if (this.activeCastPreviewTimer === 0) {
        this.activeCastPreviewSlot = null;
        this.activeCastPreviewTarget = null;
      }
    }

    if (this.lanePeekTimer > 0 && !this.lanePeekHold) {
      this.lanePeekTimer = Math.max(0, this.lanePeekTimer - frameDt);
      if (this.lanePeekTimer === 0) {
        this.lanePeekTarget = null;
      }
    }

    this.updateCamera(frameDt);

    const prepCampOpen = this.prepCamp.isOpen();
    const aimPreview =
      prepCampOpen || this.doctrineChooser?.isOpen() ? null : this.buildAimPreview();
    if (
      aimPreview !== null &&
      aimPreview.targetType !== 'self' &&
      aimPreview.range >= MINIMAP_LONG_RANGE_THRESHOLD
    ) {
      this.minimapRangeTargetScratch.x = aimPreview.targetPos.x;
      this.minimapRangeTargetScratch.y = aimPreview.targetPos.y;
      this.minimapRangePreviewScratch.range = aimPreview.range;
      this.minimapRangePreviewScratch.colorHex = this.lastAimPreviewColorHex;
      this.minimapRangePreviewScratch.aoeRadius = aimPreview.aoeRadius ?? 0;
      this.minimapRangePreviewScratch.targetPos = this.minimapRangeTargetScratch;
      this.hud.setMinimapSkillRangePreview?.(
        this.minimapRangePreviewScratch as MinimapSkillRangePreview,
      );
    } else {
      this.hud.setMinimapSkillRangePreview?.(null);
    }
    const simOrUiDirty = steps > 0 || this.heroHintsDirty || this.hudStateDirty;
    if (simOrUiDirty) {
      this.hud.setAltarView?.(altarView);
    }
    const upcomingIntel = this.syncUpcomingWaveIntel(this.latestView);
    if (steps > 0 || this.heroHintsDirty) {
      this.syncPlayerSkillOverrides(this.latestView);
      this.syncPlayerItemPassivesHud(this.latestView);
      this.cachedHeroRenderHints = this.collectHeroRenderHints(this.latestView);
      this.heroHintsDirty = false;
    }
    const pendingOfferWave = this.latestView.doctrines?.pendingOffer?.wave ?? -1;
    if (
      simOrUiDirty ||
      prepCampOpen !== this.lastSyncedPrepCampOpen ||
      pendingOfferWave !== this.lastSyncedDoctrineOfferWave ||
      this.doctrineChooser?.isOpen()
    ) {
      this.lastSyncedPrepCampOpen = prepCampOpen;
      this.lastSyncedDoctrineOfferWave = pendingOfferWave;
      this.doctrineChooser?.sync(
        this.latestView.doctrines,
        !this.paused && !prepCampOpen && this.latestView.phase === 'prep',
        this.findPlayerHero(this.latestView)?.heroId ?? null,
        this.getActiveMainBuildPathId(),
        this.latestView,
      );
    }
    const viewportRect = this.getCameraViewportRect();
    if (
      !simOrUiDirty &&
      tickEvents.length === 0 &&
      typeof this.hud.updateViewportOnly === 'function'
    ) {
      this.hud.updateViewportOnly(this.latestView, viewportRect);
    } else {
      this.hud.update(this.latestView, tickEvents, viewportRect);
      this.hudStateDirty = false;
    }
    const onboardingCue = prepCampOpen
      ? null
      : (this.hud.getOnboardingWorldCue?.() ?? null);
    const towerWorkPreview = this.resolveTowerWorkPreview(this.latestView, prepCampOpen);
    this.battlefieldRenderer.render(
      this.latestView,
      tickEvents,
      frameDt,
      aimPreview,
      onboardingCue,
      this.cachedHeroRenderHints,
      altarView,
      upcomingIntel,
      towerWorkPreview,
    );
    if (prepCampOpen) {
      this.prepCamp.update(this.latestView, this.canTradeInCamp(), upcomingIntel);
    }
    if (this.liveScoreboard?.isOpen() && this.liveScoreboard.needsRefresh(this.latestView)) {
      this.liveScoreboard.update(
        this.latestView,
        this.world.getMatchSummary(),
        altarView,
      );
    }
  }

  private startWorld(seed: number): void {
    this.currentSeed = seed;
    this.heroSystem?.reset();

    const useThreeLane = this.currentMode === 'standard_three_lane';
    const playerHeroId: HeroId =
      this.selectedSquad && useThreeLane
        ? this.selectedSquad.mainHeroId
        : (this.preferredHeroId ?? (useThreeLane ? 'windplume' : 'temp_vanguard'));
    const companions: readonly HeroId[] =
      this.selectedSquad && useThreeLane
        ? this.selectedSquad.companionHeroIds
        : (['ironwall', 'starspark', 'tidebreaker'] as const)
            .filter((id) => id !== playerHeroId)
            .slice(0, 2);
    const companionLanes: readonly LaneId[] | undefined =
      this.selectedSquad && useThreeLane ? this.selectedSquad.companionLanes : undefined;
    const heroIds: readonly HeroId[] = useThreeLane
      ? [playerHeroId, ...companions]
      : [playerHeroId];

    const needsHeroHooks = heroIds.some((id) => id !== 'temp_vanguard');
    this.heroSystem = needsHeroHooks ? createHeroSystem() : null;

    this.world = new SimWorld({
      seed,
      mode: this.currentMode,
      mapId: this.currentMapId,
      difficulty: this.currentDifficulty,
      mutator: this.currentMutator,
      heroIds,
      ...(companionLanes ? { companionLanes } : {}),
      hooks: this.heroSystem?.hooks,
    });
    this.accumulator = 0;
    this.paused = false;
    this.matchRecorded = false;
    this.bossesSlainThisMatch = 0;
    this.beastsSlainThisMatch = 0;
    this.lastMoveX = 0;
    this.lastMoveY = 0;
    this.prevPlayerHeroAlive = true;
    this.prevLifelineArmed = false;
    this.prevUnyieldingArmed = false;
    this.lastPrepCountdownSec = null;
    this.prevPlayerUltCdTicks = 0;
    this.prevAltarContested = false;
    this.hoveredSkill = null;
    this.hasHoveredTowerWork = false;
    this.activeCastPreviewSlot = null;
    this.activeCastPreviewTimer = 0;
    this.activeCastPreviewTarget = null;
    this.hasPointerMoved = false;
    this.lanePeekTarget = null;
    this.lanePeekTimer = 0;
    this.lanePeekHold = false;
    this.seenAudioZoneIds.clear();
    this.announcedBossIds.clear();
    this.announcedBeastIds.clear();
    this.criticalAlertedTowerIds.clear();
    this.suppressedUltHeroIdsScratch.clear();
    this.tickEventsScratch.length = 0;
    this.soundEventsScratch.length = 0;
    this.windplumeHintsScratch.clear();
    this.wayweaverHintsScratch.clear();
    this.starsparkBurnStacksScratch.clear();
    this.cadenceHintsScratch.clear();
    this.heroRenderHintsScratch.playerFocusTargetId = null;
    this.aimPreviewScratch.origin = { x: 0, y: 0 };
    this.lastAimPreviewColorHex = '#a3e635';
    this.heroHintsDirty = true;
    this.hudStateDirty = true;
    this.lastSyncedPrepCampOpen = false;
    this.lastSyncedDoctrineOfferWave = -1;
    this.cachedHeroRenderHints = null;
    this.cachedPlayerHeroIdx = -1;
    this.lastIntelPhase = '';
    this.lastIntelWave = -1;
    this.lastIntelSeed = -1;
    this.cachedUpcomingWaveIntel = null;
    this.syncHeroSkillMetadata(playerHeroId);
    const diffCfg = getDifficultyConfig(this.currentDifficulty);
    const mapCfg = getBattlefieldMapConfig(this.currentMapId);
    const mutCfg = getMutatorConfig(this.currentMutator);
    const mapTag = this.currentMapId !== DEFAULT_MAP_ID ? `${mapCfg.name} · ` : '';
    const mutTag = this.currentMutator !== DEFAULT_MUTATOR ? ` · ${mutCfg.badgeLabel}` : '';
    let runBadge: string | null = null;
    if (this.dailyChallengeDateKey) {
      runBadge = `☀ 每日 · ${this.dailyChallengeDateKey} · ${mapTag}${diffCfg.badgeLabel}${mutTag}`;
    } else if (
      this.currentMode === 'standard_three_lane' &&
      (this.currentDifficulty !== 'normal' ||
        this.currentMapId !== DEFAULT_MAP_ID ||
        this.currentMutator !== DEFAULT_MUTATOR)
    ) {
      runBadge = `✦ ${mapTag}${diffCfg.badgeLabel}${mutTag || ` · ${diffCfg.shortTag}`}`;
    }
    this.hud.setRunModeBadge(runBadge);
    this.hud.setCanRetrySameSeed?.(!this.dailyChallengeDateKey);
    this.hud.setPaused?.(false);
    this.pauseOverlay?.reset();
    this.pauseOverlay?.setCanRetrySameSeed(!this.dailyChallengeDateKey);
    this.hud.setMatchDifficulty?.(this.currentDifficulty);
    this.hud.setMatchMutator?.(this.currentMutator);
    this.liveScoreboard?.setMatchMutator(this.currentMutator);
    const repairCost = this.world.getTowerRepairCost();
    const repairHeal = this.world.getTowerRepairHeal();
    this.hud.setTowerRepairProfile?.(repairCost, repairHeal);
    this.prepCamp.setTowerRepairProfile?.(repairCost, repairHeal);
    this.prepCamp.setWaveInterestMult?.(mutCfg.waveInterestMult);
    this.hud.setAltarView?.(this.getLiveAltarView());
    this.hud.setMatchCounters({ bossesSlain: 0, beastsSlain: 0 });
    this.hud.setSettlementSummary(null, null);

    this.latestView = this.world.getReadOnlyWorldView();
    this.configureCameraBounds();
    this.snapCameraToPlayerHero();
  }

  private recordCompletedMatch(view: SimWorldView): void {
    this.matchRecorded = true;
    this.hudStateDirty = true;
    const summary = this.world.getMatchSummary();
    this.hud.setMatchCounters({
      bossesSlain: this.bossesSlainThisMatch,
      beastsSlain: this.beastsSlainThisMatch,
    });
    if (this.currentMode !== 'standard_three_lane') {
      this.hud.setSettlementSummary(null, summary);
      return;
    }
    let beaconHp = 0;
    let beaconMaxHp = 2500;
    let mainHeroId: HeroId = this.preferredHeroId ?? 'windplume';

    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (u.id === view.beaconId) {
        beaconHp = u.hp;
        beaconMaxHp = u.maxHp;
      } else if (u.id === view.playerHeroId && u.heroId) {
        mainHeroId = u.heroId;
      }
    }

    const outcome = recordAndSaveMatch(
      {
        mode: this.currentMode,
        mapId: this.currentMapId,
        difficulty: this.currentDifficulty,
        mutator: this.currentMutator,
        doctrines: view.doctrines?.active,
        victory: view.phase === 'victory',
        wave: view.wave,
        maxWaves: view.maxWaves,
        kills: view.economy.kills,
        lastHits: view.economy.lastHits,
        totalGold: Math.floor(view.economy.totalEarned),
        beaconHp,
        beaconMaxHp,
        mainHeroId,
        beastsSlain: this.beastsSlainThisMatch,
        seed: view.seed,
        dailyDateKey: this.dailyChallengeDateKey,
      },
      this.profileStorage,
    );
    if (!this.forceTutorial) {
      saveOnboardingCompleted(true, this.profileStorage);
      this.hud.setOnboardingInitiallyDismissed?.(true);
    }
    this.hud.setSettlementSummary(outcome, summary);
  }

  private syncHeroSkillMetadata(playerHeroId: HeroId): void {
    this.heroHintsDirty = true;
    this.hudStateDirty = true;
    const def = this.heroSystem?.hooks.getHeroDefinition?.(playerHeroId);
    if (!def) {
      this.activeSkillAimMeta = { ...M0_SKILL_AIM_META };
      this.hud.setHeroSkills(M0_DEFAULT_SKILL_CARDS);
      return;
    }

    const slots: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];
    const cards: SkillCardSpec[] = [];
    const nextMeta = { ...M0_SKILL_AIM_META };
    const dataDef = HERO_MAP[playerHeroId as CanonicalHeroId];
    const accentHex = `#${((def.accentColor >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const sk = def.skills[slot];
      const dataSkill = dataDef?.skills[slot];
      cards.push({
        slot,
        name: sk.name,
        manaCost: sk.manaCosts[0] ?? 0,
        manaCosts: sk.manaCosts,
        fallbackCooldownSec: sk.cooldowns[0] ?? 6,
        unlockLevel: sk.unlockLevel,
      });
      nextMeta[slot] = {
        skillId: sk.id,
        range: sk.range,
        aoeRadius: sk.radius,
        corridorWidth: dataSkill?.width,
        color: def.accentColor,
        colorHex: accentHex,
        targetType: sk.targetType,
        disengageAwayFromEnemy: sk.id === 'windplume_w',
        // Note: nightswallow_r is conditionally root-blocked in getSkillCastRejectReason when target exceeds melee reach
        blockedByRoot:
          sk.id === 'ironwall_q' ||
          sk.id === 'windplume_w' ||
          sk.id === 'nightswallow_w' ||
          sk.id === 'tidebreaker_q',
        manaCost: sk.manaCosts[0] ?? 0,
        manaCosts: sk.manaCosts,
        unlockLevel: sk.unlockLevel,
      };
    }
    this.activeSkillAimMeta = nextMeta;
    this.hud.setHeroSkills(cards);
  }

  private shouldSuppressOnboarding(): boolean {
    if (this.currentMode !== 'standard_three_lane' || this.forceTutorial) {
      return false;
    }
    const existingTotalRuns = loadProfile(this.profileStorage).totalRuns;
    const suppress = shouldSkipOnboardingForPlayer(
      this.profileStorage,
      this.forceTutorial,
      existingTotalRuns,
    );
    if (suppress && !loadOnboardingCompleted(this.profileStorage)) {
      saveOnboardingCompleted(true, this.profileStorage);
    }
    return suppress;
  }

  private restartBattle(keepSeed = false): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    this.battlefieldRenderer.reset();
    const playedPastWave1 = Boolean(this.latestView && this.latestView.wave >= 2);
    if (
      this.currentMode === 'standard_three_lane' &&
      !this.forceTutorial &&
      (playedPastWave1 || this.shouldSuppressOnboarding())
    ) {
      if (playedPastWave1) {
        saveOnboardingCompleted(true, this.profileStorage);
      }
      this.hud.setOnboardingInitiallyDismissed?.(true);
    }
    this.paused = false;
    this.lastPrepCountdownSec = null;
    this.prevPlayerUltCdTicks = 0;
    this.prevAltarContested = false;
    this.criticalAlertedTowerIds.clear();
    this.hud.reset();
    this.prepCamp.reset();
    this.liveScoreboard?.reset();
    this.pauseOverlay?.reset();
    this.doctrineChooser?.reset();
    const retrySeed = this.dailyChallengeDateKey
      ? computeDailyChallengeSeed(this.dailyChallengeDateKey)
      : keepSeed
        ? this.currentSeed
        : nextDeterministicSeed(this.currentSeed);
    this.tickEventsScratch.length = 0;
    this.soundEventsScratch.length = 0;
    this.heroHintsDirty = true;
    this.hudStateDirty = true;
    this.lastSyncedPrepCampOpen = false;
    this.lastSyncedDoctrineOfferWave = -1;
    this.cachedHeroRenderHints = null;
    this.startWorld(retrySeed);
    const altarView = this.getLiveAltarView();
    this.hud.setAltarView?.(altarView);
    const retryUpcomingIntel = this.syncUpcomingWaveIntel(this.latestView, true);
    this.syncPlayerSkillOverrides(this.latestView);
    this.syncPlayerItemPassivesHud(this.latestView);
    this.cachedHeroRenderHints = this.collectHeroRenderHints(this.latestView);
    this.heroHintsDirty = false;
    this.doctrineChooser?.sync(
      this.latestView.doctrines,
      false,
      this.findPlayerHero(this.latestView)?.heroId ?? null,
      this.getActiveMainBuildPathId(),
      this.latestView,
    );
    this.hud.update(this.latestView, this.tickEventsScratch, this.getCameraViewportRect());
    this.hudStateDirty = false;
    this.lastSyncedPrepCampOpen = this.prepCamp.isOpen();
    this.lastSyncedDoctrineOfferWave = this.latestView.doctrines?.pendingOffer?.wave ?? -1;
    this.battlefieldRenderer.render(
      this.latestView,
      this.tickEventsScratch,
      0,
      null,
      this.hud.getOnboardingWorldCue?.() ?? null,
      this.cachedHeroRenderHints,
      altarView,
      retryUpcomingIntel,
    );
  }

  private syncPlayerSkillOverrides(view: SimWorldView): void {
    const playerHero = this.findPlayerHero(view);
    const tidebreakerQ2Free =
      playerHero !== null &&
      playerHero.alive &&
      playerHero.heroId === 'tidebreaker' &&
      this.heroSystem?.getTidebreakerSnapshot?.(playerHero.id, playerHero)?.q2Ready === true;
    this.hud.setSkillSlotOverride?.(
      'Q',
      tidebreakerQ2Free,
      tidebreakerQ2Free ? '回潮斩' : undefined,
    );
  }

  private syncPlayerItemPassivesHud(view: SimWorldView): void {
    if (view.phase !== 'prep' && view.phase !== 'wave') {
      this.prevLifelineArmed = false;
      this.prevUnyieldingArmed = false;
      this.hud.setItemPassivesSnapshot?.(null);
      return;
    }
    const playerHero = this.findPlayerHero(view);
    if (
      !playerHero ||
      !playerHero.items ||
      playerHero.items.length === 0 ||
      !this.heroSystem?.getItemPassivesSnapshot
    ) {
      this.prevLifelineArmed = false;
      this.prevUnyieldingArmed = false;
      this.hud.setItemPassivesSnapshot?.(null);
      return;
    }
    const snap = this.heroSystem.getItemPassivesSnapshot(playerHero, view.tick);
    if (view.phase === 'wave' && playerHero.alive) {
      if (
        this.prevLifelineArmed &&
        snap.hasLifelineBastion &&
        !snap.lifelineReady &&
        snap.lifelineCooldownRemainingSeconds > 0
      ) {
        this.soundEngine.triggerAlertCue('item_lifeline_proc', view.tick);
        this.battlefieldRenderer?.showItemPassiveProc?.(playerHero.pos, 'lifeline');
      }
      if (
        this.prevUnyieldingArmed &&
        snap.hasUnyieldingMend &&
        !snap.unyieldingReady &&
        snap.unyieldingCooldownRemainingSeconds > 0
      ) {
        this.soundEngine.triggerAlertCue('item_unyielding_proc', view.tick);
        this.battlefieldRenderer?.showItemPassiveProc?.(playerHero.pos, 'unyielding');
      }
    }
    this.prevLifelineArmed = playerHero.alive && snap.hasLifelineBastion && snap.lifelineReady;
    this.prevUnyieldingArmed = playerHero.alive && snap.hasUnyieldingMend && snap.unyieldingReady;
    this.hud.setItemPassivesSnapshot?.(snap);
  }

  private getLiveAltarView(): AstralAltarView | null {
    return typeof this.world?.getReadOnlyAltarView === 'function'
      ? this.world.getReadOnlyAltarView()
      : (this.world?.getAltarView?.() ?? null);
  }

  private syncBattlePacingAudio(
    view: SimWorldView,
    altarView?: SimAltarView | null,
  ): void {
    if (this.cleanedUp || this.paused) {
      return;
    }

    // 1. Prep-phase final 3-second ascending countdown (audible even when PrepCamp is open)
    if (view.phase === 'prep' && Number.isFinite(view.phaseRemainingTicks)) {
      const secLeft = Math.ceil(view.phaseRemainingTicks / SIM_TICK_RATE);
      if (secLeft >= 1 && secLeft <= 3) {
        if (secLeft !== this.lastPrepCountdownSec) {
          this.lastPrepCountdownSec = secLeft;
          const pitch = secLeft === 3 ? 0.94 : secLeft === 2 ? 1.02 : 1.14;
          this.soundEngine?.triggerAlertCue?.('prep_countdown', view.tick, pitch);
        }
      } else {
        this.lastPrepCountdownSec = null;
      }
    } else {
      this.lastPrepCountdownSec = null;
    }

    // 2. Ally tower critical-HP (<= 30%, hysteresis reset > 40% or destroyed) urgent bronze bell (priority 84)
    // Track hysteresis across prep so unrepaired critical towers do not false-alarm on Wave N+1 tick 1,
    // while repairing a tower > 40% during prep cleanly re-arms the alert for the next wave.
    if (view.phase === 'wave' || view.phase === 'prep') {
      let shouldTriggerTowerCritical = false;
      for (let i = 0; i < view.units.length; i++) {
        const u = view.units[i];
        if (u.kind !== 'tower' || u.team !== 'ally') {
          continue;
        }
        if (!u.alive) {
          this.criticalAlertedTowerIds.delete(u.id);
          continue;
        }
        if (!(u.maxHp > 0) || !Number.isFinite(u.hp) || !Number.isFinite(u.maxHp)) {
          continue;
        }
        const ratio = u.hp / u.maxHp;
        if (ratio <= TOWER_CRITICAL_ENTER_RATIO) {
          if (!this.criticalAlertedTowerIds.has(u.id)) {
            this.criticalAlertedTowerIds.add(u.id);
            if (view.phase === 'wave') {
              shouldTriggerTowerCritical = true;
            }
          }
        } else if (ratio > TOWER_CRITICAL_EXIT_RATIO) {
          this.criticalAlertedTowerIds.delete(u.id);
        }
      }
      if (shouldTriggerTowerCritical) {
        this.soundEngine?.triggerAlertCue?.('tower_critical', view.tick);
      }
    } else if (this.criticalAlertedTowerIds.size > 0) {
      this.criticalAlertedTowerIds.clear();
    }

    // 3. Player hero Ultimate (R) cooldown-ready star-chime (strictly unlocked, alive, >0 -> 0; priority 78)
    const hero = this.findPlayerHero(view);
    if ((view.phase === 'prep' || view.phase === 'wave') && hero && hero.alive) {
      const rUnlocked = hero.skillRanks
        ? (hero.skillRanks.R ?? 0) > 0
        : (hero.level ?? 1) >= (this.activeSkillAimMeta?.R?.unlockLevel ?? 6);
      const rawUltCd = hero.skillCooldownTicks?.R;
      if (rawUltCd !== undefined && !Number.isFinite(rawUltCd)) {
        this.prevPlayerUltCdTicks = 0;
      } else {
        const curUltCd = rawUltCd !== undefined && rawUltCd > 0 ? rawUltCd : 0;
        if (rUnlocked && this.prevPlayerUltCdTicks > 0 && curUltCd === 0) {
          this.soundEngine?.triggerAlertCue?.('ult_ready', view.tick);
        }
        this.prevPlayerUltCdTicks = rUnlocked ? curUltCd : 0;
      }
    } else {
      this.prevPlayerUltCdTicks = 0;
    }

    // 4. Twin-Altar central Astral Altar contested rising-edge chime (priority 76)
    const altar =
      altarView !== undefined
        ? altarView
        : (view.altar ?? this.getLiveAltarView());
    const isContestedNow =
      view.phase === 'wave' &&
      Boolean(altar && altar.active && altar.owner === 'neutral' && altar.contested);
    if (isContestedNow && !this.prevAltarContested) {
      this.soundEngine?.triggerAlertCue?.('altar_contested', view.tick);
    }
    this.prevAltarContested = isContestedNow;
  }

  private putCadenceHint(
    unitId: EntityId,
    stacks: number | undefined,
    maxStacks: number | undefined,
    armed: boolean | undefined,
    windowRatio: number | undefined,
    color: number,
    peakColor: number,
  ): void {
    const slot =
      this.cadencePoolUsed < this.cadencePoolScratch.length
        ? this.cadencePoolScratch[this.cadencePoolUsed++]
        : {};
    slot.stacks = stacks;
    slot.maxStacks = maxStacks;
    slot.armed = armed;
    slot.windowRatio = windowRatio;
    slot.color = color;
    slot.peakColor = peakColor;
    this.cadenceHintsScratch.set(unitId, slot);
  }

  private collectHeroRenderHints(view: SimWorldView): HeroRenderHints | null {
    this.windplumeHintsScratch.clear();
    this.wayweaverHintsScratch.clear();
    this.starsparkBurnStacksScratch.clear();
    this.cadenceHintsScratch.clear();
    this.cadencePoolUsed = 0;
    const playerFocusTargetId =
      view.phase === 'victory' || view.phase === 'defeat'
        ? null
        : (this.world?.getHeroBasicTargetId?.(view.playerHeroId) ?? null);
    this.heroRenderHintsScratch.playerFocusTargetId = playerFocusTargetId;
    if (this.heroSystem) {
      for (let i = 0; i < view.units.length; i++) {
        const unit = view.units[i];
        if (unit.kind !== 'hero') {
          continue;
        }
        if (unit.heroId === 'starspark' && this.heroSystem.getStarsparkSnapshot) {
          const snap = this.heroSystem.getStarsparkSnapshot(unit.id, view.tick);
          const byTarget = snap.burnStacksByTarget;
          if (byTarget) {
            for (const key in byTarget) {
              const targetId = Number(key);
              const stacks = byTarget[targetId];
              if (!Number.isFinite(targetId) || !Number.isFinite(stacks) || stacks <= 0) {
                continue;
              }
              const prev = this.starsparkBurnStacksScratch.get(targetId) ?? 0;
              if (stacks > prev) {
                this.starsparkBurnStacksScratch.set(targetId, stacks);
              }
            }
          }
          continue;
        }
        if (!unit.alive) {
          continue;
        }
        if (unit.heroId === 'windplume') {
          const snap = this.heroSystem.getWindplumeSnapshot(unit.id);
          if (this.windplumeHintsScratch.size === 0) {
            this.windplumeHintEntryScratch.shotsUntilPiercing = snap.shotsUntilPiercing;
            this.windplumeHintEntryScratch.nextShotIsPiercing = snap.nextShotIsPiercing;
            this.windplumeHintsScratch.set(unit.id, this.windplumeHintEntryScratch);
          } else {
            this.windplumeHintsScratch.set(unit.id, {
              shotsUntilPiercing: snap.shotsUntilPiercing,
              nextShotIsPiercing: snap.nextShotIsPiercing,
            });
          }
        } else if (unit.heroId === 'wayweaver' && this.heroSystem.getWayweaverSnapshot) {
          const snap = this.heroSystem.getWayweaverSnapshot(unit.id, unit.alive);
          if (this.wayweaverHintsScratch.size === 0) {
            this.wayweaverHintEntryScratch.attacksTowardShuttle = snap.attacksTowardShuttle;
            this.wayweaverHintEntryScratch.attacksPerShuttle = snap.attacksPerShuttle;
            this.wayweaverHintEntryScratch.shuttleReady = snap.shuttleReady;
            this.wayweaverHintsScratch.set(unit.id, this.wayweaverHintEntryScratch);
          } else {
            this.wayweaverHintsScratch.set(unit.id, {
              attacksTowardShuttle: snap.attacksTowardShuttle,
              attacksPerShuttle: snap.attacksPerShuttle,
              shuttleReady: snap.shuttleReady,
            });
          }
        } else if (unit.heroId === 'ironwall' && this.heroSystem.getIronwallSnapshot) {
          const snap = this.heroSystem.getIronwallSnapshot(unit.id);
          this.putCadenceHint(
            unit.id,
            snap.rockStacks,
            snap.maxRockStacks,
            undefined,
            undefined,
            0xf59e0b,
            0xfef3c7,
          );
        } else if (unit.heroId === 'duskbell' && this.heroSystem.getDuskbellSnapshot) {
          const snap = this.heroSystem.getDuskbellSnapshot(unit.id);
          this.putCadenceHint(
            unit.id,
            snap.chimeStacks,
            snap.maxChimeStacks,
            undefined,
            undefined,
            0x5eead4,
            0xfef3c7,
          );
        } else if (unit.heroId === 'tidebreaker' && this.heroSystem.getTidebreakerSnapshot) {
          const snap = this.heroSystem.getTidebreakerSnapshot(unit.id, unit);
          if (snap.q2Ready && snap.q2RemainingSeconds > 0) {
            this.putCadenceHint(
              unit.id,
              undefined,
              undefined,
              true,
              clamp(snap.q2RemainingSeconds / 3, 0, 1),
              0xff9f43,
              0xffe08a,
            );
          }
        } else if (unit.heroId === 'nightswallow' && this.heroSystem.getNightswallowSnapshot) {
          const snap = this.heroSystem.getNightswallowSnapshot(unit.id, view.tick);
          if (snap.featherReady) {
            this.putCadenceHint(unit.id, undefined, undefined, true, undefined, 0x38bdf8, 0xe0f2fe);
          }
        } else if (unit.heroId === 'lanternkeeper' && this.heroSystem.getLanternkeeperSnapshot) {
          const snap = this.heroSystem.getLanternkeeperSnapshot(unit.id, view.tick);
          if (snap.afterglowAttackReady) {
            this.putCadenceHint(unit.id, undefined, undefined, true, undefined, 0xfde68a, 0xfffbeb);
          }
        }
      }
    }
    return playerFocusTargetId !== null ||
      this.windplumeHintsScratch.size > 0 ||
      this.wayweaverHintsScratch.size > 0 ||
      this.starsparkBurnStacksScratch.size > 0 ||
      this.cadenceHintsScratch.size > 0
      ? this.heroRenderHintsScratch
      : null;
  }

  private getActiveMainBuildPathId(): string | null {
    return this.prepCamp?.getSelectedBuildPathId?.() ?? this.selectedSquad?.mainBuildPathId ?? null;
  }

  private returnToHeroSelect(): void {
    if (this.cleanedUp) {
      return;
    }
    if (!this.scene.manager.keys['HeroSelectScene']) {
      return;
    }
    if (
      this.currentMode === 'standard_three_lane' &&
      !this.forceTutorial &&
      this.latestView &&
      this.latestView.wave >= 2
    ) {
      saveOnboardingCompleted(true, this.profileStorage);
    }
    const nextStandardSeed = this.dailyChallengeDateKey
      ? this.lastStandardSeed
      : nextDeterministicSeed(this.currentSeed);
    const activeBuildPathId = this.getActiveMainBuildPathId();
    const initialSquad = this.selectedSquad
      ? {
          ...this.selectedSquad,
          ...(activeBuildPathId ? { mainBuildPathId: activeBuildPathId } : {}),
        }
      : undefined;
    this.scene.start('HeroSelectScene', {
      forceShow: true,
      seed: nextStandardSeed,
      difficulty: parseDifficulty(this.currentDifficulty),
      mapId: parseMapId(this.currentMapId),
      ...(!this.dailyChallengeDateKey ? { mutator: parseMutator(this.currentMutator) } : {}),
      ...(initialSquad ? { initialSquad } : {}),
      ...(this.dailyChallengeDateKey
        ? { dailyChallengeDateKey: this.dailyChallengeDateKey }
        : {}),
    });
  }

  private configureCameraBounds(): void {
    const cam = this.cameras.main;
    const view = this.latestView;
    cam.setZoom(this.cameraZoom);

    const visibleW = cam.width / Math.max(0.25, this.cameraZoom);
    const visibleH = cam.height / Math.max(0.25, this.cameraZoom);
    const boundsX = view.mapWidth < visibleW ? (view.mapWidth - visibleW) / 2 : 0;
    const boundsW = Math.max(view.mapWidth, visibleW);
    const boundsY = view.mapHeight < visibleH ? (view.mapHeight - visibleH) / 2 : 0;
    const boundsH = Math.max(view.mapHeight, visibleH);
    cam.setBounds(boundsX, boundsY, boundsW, boundsH);
  }

  private getCameraViewportRect(): ViewportRect {
    const cam = this.cameras.main;
    const zoomX = cam.zoomX > 0 ? cam.zoomX : 1;
    const zoomY = cam.zoomY > 0 ? cam.zoomY : 1;
    const width = cam.width / zoomX;
    const height = cam.height / zoomY;
    const midX = cam.scrollX + cam.width * 0.5;
    const midY = cam.scrollY + cam.height * 0.5;
    const rect = this.viewportRectScratch;
    rect.x = midX - width * 0.5;
    rect.y = midY - height * 0.5;
    rect.width = width;
    rect.height = height;
    return rect;
  }

  private peekLane(lane: LaneId): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    if (lane === 'mid' && !this.latestView.activeLanes.includes('mid')) {
      const altarPos = this.world.getAltarView?.()?.pos ?? TWIN_ALTAR_SPEC.pos;
      this.hud?.notifyOnboardingAction?.('focused_lane');
      this.peekPoint(altarPos, false);
      return;
    }
    // Focus on: (1) furthest-down enemy in that lane, (2) deepest destroyed tower gap,
    // (3) outermost living tower, or (4) lane midpoint
    let focus: Vec2 | null = null;
    let deepestY = -Infinity;
    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (u.alive && u.team === 'enemy' && u.lane === lane && u.pos.y > deepestY) {
        deepestY = u.pos.y;
        focus = u.pos;
      }
    }
    if (!focus) {
      let maxBreachY = -Infinity;
      for (let i = 0; i < this.latestView.units.length; i++) {
        const u = this.latestView.units[i];
        if (!u.alive && u.kind === 'tower' && u.lane === lane && u.pos.y > maxBreachY) {
          maxBreachY = u.pos.y;
          focus = u.pos;
        }
      }
    }
    if (!focus) {
      let minTowerY = Infinity;
      for (let i = 0; i < this.latestView.units.length; i++) {
        const u = this.latestView.units[i];
        if (u.alive && u.kind === 'tower' && u.lane === lane && u.pos.y < minTowerY) {
          minTowerY = u.pos.y;
          focus = u.pos;
        }
      }
    }
    if (!focus) {
      const pts = this.latestView.laneWaypoints[lane];
      focus = pts[Math.floor(pts.length / 2)] ?? { x: 600, y: 900 };
    }
    this.lanePeekTarget = { x: focus.x, y: focus.y };
    this.lanePeekHold = false;
    this.lanePeekTimer = LANE_PEEK_DURATION;
    this.hud?.notifyOnboardingAction?.('focused_lane');
    this.hud?.pingMinimapPoint?.(this.lanePeekTarget, this.latestView.tick);
    this.hudStateDirty = true;
  }

  private peekPoint(pos: Vec2, hold = false): void {
    if (this.cleanedUp || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      return;
    }
    this.soundEngine.unlock();
    this.lanePeekTarget = {
      x: clamp(pos.x, 0, this.latestView.mapWidth),
      y: clamp(pos.y, 0, this.latestView.mapHeight),
    };
    this.lanePeekHold = hold;
    this.lanePeekTimer = LANE_PEEK_DURATION;
    if (!hold) {
      this.hud?.pingMinimapPoint?.(this.lanePeekTarget, this.latestView.tick);
    }
    this.hudStateDirty = true;
  }

  private recenterCamera(): void {
    if (this.cleanedUp) {
      return;
    }
    this.lanePeekHold = false;
    this.lanePeekTarget = null;
    this.lanePeekTimer = 0;
  }

  private snapCameraToPlayerHero(): void {
    const hero = this.findPlayerHero(this.latestView);
    if (hero) {
      this.camFocusX = hero.pos.x;
      this.camFocusY = hero.pos.y;
    } else {
      this.camFocusX = this.latestView.mapWidth * 0.5;
      this.camFocusY = this.latestView.mapHeight * 0.72;
    }
    this.cameras.main.centerOn(this.camFocusX, this.camFocusY);
  }

  private updateCamera(frameDt: number): void {
    const hero = this.findPlayerHero(this.latestView);
    if (!hero) {
      return;
    }

    const cam = this.cameras.main;
    let targetX = hero.pos.x;
    let targetY = hero.pos.y;

    if (this.lanePeekTarget !== null && (this.lanePeekHold || this.lanePeekTimer > 0)) {
      targetX = this.lanePeekTarget.x;
      targetY = this.lanePeekTarget.y;
    } else {
      const pointer = this.input.activePointer;
      if (
        this.hasPointerMoved &&
        pointer &&
        pointer.x >= 0 &&
        pointer.x <= cam.width &&
        pointer.y >= 0 &&
        pointer.y <= cam.height
      ) {
        const normX = clamp((pointer.x / Math.max(1, cam.width) - 0.5) * 2, -1, 1);
        const normY = clamp((pointer.y / Math.max(1, cam.height) - 0.5) * 2, -1, 1);
        targetX += normX * LOOKAHEAD_X;
        targetY += normY * LOOKAHEAD_Y;
      }
    }

    const alpha = 1 - Math.exp(-CAMERA_LERP_RATE * frameDt);

    this.camFocusX += (targetX - this.camFocusX) * alpha;
    this.camFocusY += (targetY - this.camFocusY) * alpha;
    cam.centerOn(this.camFocusX, this.camFocusY);
  }

  private bindInputs(): void {
    this.input.mouse?.disableContextMenu();
    this.input.on('pointerdown', this.handlePointerDown, this);
    this.input.on('pointermove', this.handlePointerMove, this);
    this.input.on('wheel', this.handleMouseWheel, this);

    const kb = this.input.keyboard;
    if (kb) {
      kb.addCapture?.(Phaser.Input.Keyboard.KeyCodes.TAB);
      this.moveKeys = {
        w: kb.addKey(Phaser.Input.Keyboard.KeyCodes.W, false),
        a: kb.addKey(Phaser.Input.Keyboard.KeyCodes.A, false),
        s: kb.addKey(Phaser.Input.Keyboard.KeyCodes.S, false),
        d: kb.addKey(Phaser.Input.Keyboard.KeyCodes.D, false),
        up: kb.addKey(Phaser.Input.Keyboard.KeyCodes.UP, false),
        down: kb.addKey(Phaser.Input.Keyboard.KeyCodes.DOWN, false),
        left: kb.addKey(Phaser.Input.Keyboard.KeyCodes.LEFT, false),
        right: kb.addKey(Phaser.Input.Keyboard.KeyCodes.RIGHT, false),
      };
      kb.on('keydown', this.handleKeyDown, this);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this.handleWindowBlur);
    }
  }

  private readonly handleWindowBlur = (): void => {
    if (this.cleanedUp) {
      return;
    }
    this.lanePeekHold = false;
    this.pushQuantizedMove(0, 0);
  };

  private handleScaleResize(): void {
    if (this.cleanedUp) {
      return;
    }
    this.configureCameraBounds();
  }

  private syncMovementInput(): void {
    if (!this.moveKeys) {
      return;
    }

    if (
      this.latestView.phase === 'victory' ||
      this.latestView.phase === 'defeat' ||
      this.prepCamp?.isOpen() ||
      this.doctrineChooser?.isOpen()
    ) {
      this.pushQuantizedMove(0, 0);
      return;
    }

    const left = this.moveKeys.a.isDown || this.moveKeys.left.isDown;
    const right = this.moveKeys.d.isDown || this.moveKeys.right.isDown;
    const up = this.moveKeys.w.isDown || this.moveKeys.up.isDown;
    const down = this.moveKeys.s.isDown || this.moveKeys.down.isDown;

    const rawX = (right ? 1 : 0) - (left ? 1 : 0);
    const rawY = (down ? 1 : 0) - (up ? 1 : 0);

    let qx = 0;
    let qy = 0;
    if (rawX !== 0 && rawY !== 0) {
      qx = rawX * DIAG_COMPONENT;
      qy = rawY * DIAG_COMPONENT;
    } else {
      qx = rawX;
      qy = rawY;
    }

    this.pushQuantizedMove(qx, qy);
  }

  private pushQuantizedMove(qx: number, qy: number): void {
    if (qx !== 0 || qy !== 0) {
      this.lanePeekHold = false;
      this.lanePeekTarget = null;
      this.lanePeekTimer = 0;
    }
    if (qx === this.lastMoveX && qy === this.lastMoveY) {
      return;
    }
    this.lastMoveX = qx;
    this.lastMoveY = qy;
    this.world.enqueueCommand({
      type: 'move',
      heroId: this.latestView.playerHeroId,
      dir: { x: qx, y: qy },
    });
  }

  private handleMouseWheel(
    _pointer: Phaser.Input.Pointer,
    _currentlyOver: Phaser.GameObjects.GameObject[],
    _deltaX: number,
    deltaY: number,
  ): void {
    if (
      this.cleanedUp ||
      this.paused ||
      this.currentMode !== 'standard_three_lane' ||
      deltaY === 0 ||
      this.prepCamp?.isOpen() ||
      this.doctrineChooser?.isOpen()
    ) {
      return;
    }
    const step = deltaY > 0 ? -0.05 : 0.05;
    this.cameraZoom = clamp(this.cameraZoom + step, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM);
    this.configureCameraBounds();
  }

  private handlePointerMove(): void {
    if (this.paused || this.prepCamp?.isOpen() || this.doctrineChooser?.isOpen()) {
      return;
    }
    this.hasPointerMoved = true;
  }

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    if (
      this.cleanedUp ||
      this.paused ||
      pointer.button !== 0 ||
      this.prepCamp?.isOpen() ||
      this.doctrineChooser?.isOpen()
    ) {
      return;
    }

    // Ignore clicks on DOM HUD overlays if an event ever bubbles into Phaser
    if (pointer.event && pointer.event.target !== this.game.canvas) {
      return;
    }

    this.hasPointerMoved = true;
    this.soundEngine.unlock();

    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      return;
    }

    const worldPos = this.getPointerWorldPos(pointer);
    const enemy = this.findNearestEnemyNearPoint(worldPos, CLICK_ASSIST_PADDING);
    this.battlefieldRenderer.showTargetPulse(enemy ? enemy.pos : worldPos, enemy !== null);

    if (enemy) {
      this.world.enqueueCommand({
        type: 'basic_attack',
        heroId: this.latestView.playerHeroId,
        targetId: enemy.id,
        targetPos: worldPos,
      });
    } else {
      this.world.enqueueCommand({
        type: 'basic_attack',
        heroId: this.latestView.playerHeroId,
        targetPos: worldPos,
      });
    }
    this.heroHintsDirty = true;
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.cleanedUp) {
      return;
    }
    if (event.code === 'Tab') {
      if (this.paused || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) {
        this.toggleScoreboard();
      }
      return;
    }
    if (event.code === 'F1' || event.code === 'F2' || event.code === 'F3') {
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      if (
        !event.repeat &&
        !this.paused &&
        !this.prepCamp?.isOpen() &&
        !this.doctrineChooser?.isOpen()
      ) {
        this.quickPeekByFunctionKey(event.code);
      }
      return;
    }
    if (event.repeat) {
      return;
    }

    if (event.code === 'Escape') {
      if (this.paused) {
        this.setPaused(false);
        return;
      }
      if (this.doctrineChooser?.isOpen()) {
        this.doctrineChooser.setOpen(false);
        return;
      }
      if (this.prepCamp?.isOpen()) {
        this.prepCamp.setOpen(false);
        return;
      }
      if (this.liveScoreboard?.isOpen()) {
        this.liveScoreboard.setOpen(false);
        return;
      }
      if (this.latestView.phase === 'prep' || this.latestView.phase === 'wave') {
        this.setPaused(true);
        return;
      }
      return;
    }
    if (
      event.code === 'KeyP' &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      this.togglePause();
      return;
    }
    if (
      event.code === 'KeyM' &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      this.toggleMute();
      return;
    }
    if (this.paused) {
      return;
    }
    if (
      this.doctrineChooser?.isOpen() &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      if (event.code === 'Digit1') {
        event.preventDefault();
        this.doctrineChooser.selectByIndex(0);
        return;
      }
      if (event.code === 'Digit2') {
        event.preventDefault();
        this.doctrineChooser.selectByIndex(1);
        return;
      }
      if (event.code === 'Digit3') {
        event.preventDefault();
        this.doctrineChooser.selectByIndex(2);
        return;
      }
    }
    if (event.code === 'KeyB') {
      this.togglePrepCamp();
      return;
    }
    if (event.code === 'Space') {
      event.preventDefault();
      if (this.prepCamp?.isOpen() && this.latestView.phase === 'prep') {
        this.prepCamp.setOpen(false);
      }
      if (this.doctrineChooser?.isOpen() && this.latestView.phase === 'prep') {
        this.doctrineChooser.setOpen(false);
      }
      this.requestStartWaveEarly();
      return;
    }

    if (this.prepCamp?.isOpen() || this.doctrineChooser?.isOpen()) {
      return;
    }

    switch (event.code) {
      case 'KeyQ':
      case 'Digit1':
        this.castSkill('Q', 'keyboard');
        break;
      case 'KeyF':
      case 'Digit2':
        this.castSkill('W', 'keyboard');
        break;
      case 'KeyE':
      case 'Digit3':
        this.castSkill('E', 'keyboard');
        break;
      case 'KeyR':
      case 'Digit4':
        this.castSkill('R', 'keyboard');
        break;
      case 'KeyC':
        if (!event.ctrlKey && !event.altKey && !event.metaKey) {
          this.recenterCamera();
        }
        break;
      case 'KeyH':
        if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
          this.requestQuickRepairMostDamagedTower();
        }
        break;
      default:
        break;
    }
  }

  private castSkill(slot: SkillSlot, source: 'keyboard' | 'hud'): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();

    if (this.latestView.phase !== 'prep' && this.latestView.phase !== 'wave') {
      return;
    }

    const hero = this.findPlayerHero(this.latestView);
    if (!hero) {
      return;
    }
    if (!hero.alive) {
      this.hud?.flashSkillCastRejected?.(slot, 'fallen');
      return;
    }

    const aimMeta = this.activeSkillAimMeta[slot];
    const useAutoTarget = source === 'hud' || !this.hasPointerMoved;
    let targetPos: Vec2 | undefined;
    let targetId: EntityId | undefined;
    let previewTargetPos: Vec2 = { x: hero.pos.x, y: hero.pos.y };

    if (useAutoTarget || aimMeta.targetType === 'self') {
      const resolved = this.resolveAutoSkillTarget(hero, aimMeta);
      targetPos = resolved.targetPos;
      targetId = resolved.targetId;
      previewTargetPos = resolved.previewTargetPos;
    } else if (aimMeta.targetType === 'ally_or_tower') {
      const ptrPos = this.getPointerWorldPos(this.input.activePointer);
      targetPos = ptrPos;
      const allyUnderCursor = this.findNearestAllyOrTowerNearPoint(ptrPos, CLICK_ASSIST_PADDING);
      if (allyUnderCursor) {
        targetId = allyUnderCursor.id;
        previewTargetPos = { x: allyUnderCursor.pos.x, y: allyUnderCursor.pos.y };
      } else {
        previewTargetPos = ptrPos;
      }
    } else if (aimMeta.targetType === 'unit') {
      targetPos = this.getPointerWorldPos(this.input.activePointer);
      const enemyUnderCursor = this.findNearestEnemyNearPoint(targetPos, CLICK_ASSIST_PADDING);
      if (enemyUnderCursor) {
        targetId = enemyUnderCursor.id;
      }
      previewTargetPos = targetPos;
    } else {
      // 'point' or 'direction': keyboard casts strictly honor cursor targetPos (zero enemy magnet hijack!)
      targetPos = this.getPointerWorldPos(this.input.activePointer);
      previewTargetPos = targetPos;
    }

    const rejectReason = this.getSkillCastRejectReason(
      hero,
      slot,
      aimMeta,
      this.latestView,
      targetId,
      targetPos,
    );
    if (rejectReason === 'root') {
      this.hud?.flashSkillCastRejected?.(slot, rejectReason);
      return;
    }

    this.world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot,
      ...(targetPos !== undefined ? { targetPos } : {}),
      ...(targetId !== undefined ? { targetId } : {}),
    });
    this.heroHintsDirty = true;
    this.hudStateDirty = true;

    // Only flash ground cast telegraph when the skill is genuinely castable (unlocked, off CD, enough mana, not hard-CC'd)
    if (rejectReason === null) {
      this.activeCastPreviewSlot = slot;
      this.activeCastPreviewTimer = CAST_PREVIEW_DURATION;
      this.activeCastPreviewTarget = this.clampToSkillRange(hero.pos, previewTargetPos, aimMeta.range);
    } else {
      this.hud?.flashSkillCastRejected?.(slot, rejectReason);
    }
  }

  private getSkillCastRejectReason(
    hero: UnitState,
    slot: SkillSlot,
    aimMeta: SkillAimMeta = this.activeSkillAimMeta[slot],
    view: SimWorldView = this.latestView,
    targetId?: EntityId,
    targetPos?: Vec2,
  ): SkillCastRejectReason | null {
    if (!hero.alive) {
      return 'fallen';
    }
    if (hero.skillRanks) {
      if ((hero.skillRanks[slot] ?? 0) <= 0) {
        return 'locked';
      }
    } else if ((hero.level ?? 1) < aimMeta.unlockLevel) {
      return 'locked';
    }
    const tidebreakerQ2Free =
      aimMeta.skillId === 'tidebreaker_q' &&
      this.heroSystem?.getTidebreakerSnapshot?.(hero.id, hero)?.q2Ready === true;
    let hasHardCc = false;
    let hasRoot = false;
    const statuses = hero.statuses;
    if (statuses) {
      for (let i = 0; i < statuses.length; i++) {
        const st = statuses[i];
        if (!st || !Number.isFinite(st.remainingTicks) || st.remainingTicks <= 0) {
          continue;
        }
        if (st.kind === 'stun' || st.kind === 'silence' || st.kind === 'taunt') {
          hasHardCc = true;
          break;
        }
        if (st.kind === 'root') {
          hasRoot = true;
        }
      }
    }
    if (hasHardCc) {
      return 'cc';
    }
    if (hasRoot && aimMeta.blockedByRoot && !tidebreakerQ2Free) {
      return 'root';
    }
    if (
      hasRoot &&
      aimMeta.skillId === 'nightswallow_r' &&
      this.isRootedNightswallowRBlocked(hero, view, targetId, targetPos)
    ) {
      return 'root';
    }
    if (!tidebreakerQ2Free && (hero.skillCooldownTicks?.[slot] ?? 0) > 0) {
      return 'cd';
    }
    const rawRank = hero.skillRanks?.[slot];
    const rank =
      typeof rawRank === 'number' && Number.isFinite(rawRank)
        ? Math.max(1, Math.floor(rawRank))
        : 1;
    const rankCosts = aimMeta.manaCosts;
    const effectiveManaCost = tidebreakerQ2Free
      ? 0
      : rankCosts && rankCosts.length > 0
        ? rankCosts[Math.min(rank - 1, rankCosts.length - 1)]
        : aimMeta.manaCost;
    if (
      effectiveManaCost > 0 &&
      (!Number.isFinite(hero.mana) || hero.mana + 1e-6 < effectiveManaCost)
    ) {
      return 'oom';
    }
    return null;
  }

  private isRootedNightswallowRBlocked(
    hero: UnitState,
    view: SimWorldView | undefined,
    targetId?: EntityId,
    targetPos?: Vec2,
  ): boolean {
    const units = view?.units;
    if (!units || units.length === 0) {
      return true;
    }
    const attackRange = Number.isFinite(hero.attackRange) ? Math.max(0, hero.attackRange) : 0;

    // Explicit cast aim (keyboard cursor or HUD auto-target): delegate target resolution to
    // Nightswallow's single-source resolver so BattleScene matches castNightswallowSkill('R') 1:1.
    if (targetId !== undefined || targetPos !== undefined) {
      const resolvedTarget = resolveNightswallowRTarget(hero, units, targetPos, targetId);
      if (!resolvedTarget) {
        return true;
      }
      const dist = Math.hypot(resolvedTarget.pos.x - hero.pos.x, resolvedTarget.pos.y - hero.pos.y);
      const targetRadius = Number.isFinite(resolvedTarget.radius)
        ? Math.max(0, resolvedTarget.radius)
        : 0;
      return !Number.isFinite(dist) || dist > attackRange + targetRadius;
    }

    // Generic availability query (no explicit aim): allowed iff any living hostile stands inside melee reach.
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (!u.alive || !Number.isFinite(u.hp) || u.hp <= 0 || u.team === hero.team) {
        continue;
      }
      const dist = Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y);
      const targetRadius = Number.isFinite(u.radius) ? Math.max(0, u.radius) : 0;
      if (Number.isFinite(dist) && dist <= attackRange + targetRadius) {
        return false;
      }
    }
    return true;
  }

  private resolveAutoSkillTarget(
    hero: UnitState,
    aimMeta: SkillAimMeta,
  ): { targetPos?: Vec2; targetId?: EntityId; previewTargetPos: Vec2 } {
    if (aimMeta.targetType === 'self') {
      const selfPos = { x: hero.pos.x, y: hero.pos.y };
      return { targetPos: selfPos, previewTargetPos: selfPos };
    }
    if (aimMeta.targetType === 'ally_or_tower') {
      // Omit targetPos & targetId on cast so ally-shield skills run smart lowest-HP% selection;
      // preview highlights that same lowest-HP% ally or tower in range (never the bottom-right HUD corner).
      const smartAlly = this.findLowestHpRatioAllyOrTowerInRange(hero, aimMeta.range);
      return {
        targetPos: undefined,
        targetId: undefined,
        previewTargetPos: smartAlly
          ? { x: smartAlly.pos.x, y: smartAlly.pos.y }
          : { x: hero.pos.x, y: hero.pos.y },
      };
    }
    if (aimMeta.targetType === 'unit') {
      const nearestEnemy = this.findNearestEnemyToHero(hero, aimMeta.range + 220);
      if (nearestEnemy) {
        const pos = { x: nearestEnemy.pos.x, y: nearestEnemy.pos.y };
        return { targetPos: pos, targetId: nearestEnemy.id, previewTargetPos: pos };
      }
      const fallback = this.buildFacingFallbackTarget(hero, aimMeta.range);
      return { targetPos: fallback, previewTargetPos: fallback };
    }
    const nearestEnemy = this.findNearestEnemyToHero(hero, aimMeta.range + 220);
    if (aimMeta.disengageAwayFromEnemy && nearestEnemy) {
      const awayDx = hero.pos.x - nearestEnemy.pos.x;
      const awayDy = hero.pos.y - nearestEnemy.pos.y;
      const awayDist = Math.hypot(awayDx, awayDy);
      const dirX = awayDist > 1e-4 ? awayDx / awayDist : Math.cos(hero.facing);
      const dirY = awayDist > 1e-4 ? awayDy / awayDist : Math.sin(hero.facing);
      const dashDist = Math.max(120, Math.min(aimMeta.range, 260));
      const pos = {
        x: clamp(hero.pos.x + dirX * dashDist, 0, this.latestView.mapWidth),
        y: clamp(hero.pos.y + dirY * dashDist, 0, this.latestView.mapHeight),
      };
      return { targetPos: pos, previewTargetPos: pos };
    }
    if (nearestEnemy) {
      const pos = { x: nearestEnemy.pos.x, y: nearestEnemy.pos.y };
      return { targetPos: pos, previewTargetPos: pos };
    }
    const fallback = this.buildFacingFallbackTarget(hero, aimMeta.range);
    return { targetPos: fallback, previewTargetPos: fallback };
  }

  private findLowestHpRatioAllyOrTowerInRange(hero: UnitState, range: number): UnitState | null {
    const maxDistSq = range * range;
    let best: UnitState | null = null;
    let bestRatio = 1.01;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (!u.alive || u.team !== 'ally' || (u.kind !== 'hero' && u.kind !== 'tower')) {
        continue;
      }
      const dx = u.pos.x - hero.pos.x;
      const dy = u.pos.y - hero.pos.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxDistSq) {
        continue;
      }
      const ratio = u.maxHp > 0 ? u.hp / u.maxHp : 1;
      if (ratio < bestRatio - 1e-4 || (Math.abs(ratio - bestRatio) <= 1e-4 && distSq < bestDistSq)) {
        bestRatio = ratio;
        bestDistSq = distSq;
        best = u;
      }
    }
    return best;
  }

  private buildFacingFallbackTarget(hero: UnitState, range: number): Vec2 {
    const dist = Math.min(range, 220);
    return {
      x: clamp(hero.pos.x + Math.cos(hero.facing) * dist, 0, this.latestView.mapWidth),
      y: clamp(hero.pos.y + Math.sin(hero.facing) * dist, 0, this.latestView.mapHeight),
    };
  }

  private requestStartWaveEarly(): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep') {
      if (this.liveScoreboard?.isOpen?.() !== false) {
        this.liveScoreboard?.setOpen(false);
      }
      this.world.enqueueCommand({ type: 'start_wave_early' });
      this.hudStateDirty = true;
    }
  }

  private requestRepairTower(towerId: EntityId): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep' || this.latestView.phase === 'wave') {
      this.world.enqueueCommand({ type: 'repair_tower', towerId });
      this.hudStateDirty = true;
    }
  }

  private quickPeekByFunctionKey(code: 'F1' | 'F2' | 'F3'): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      return;
    }
    if (this.liveScoreboard?.isOpen()) {
      this.liveScoreboard.setOpen(false);
    }
    const activeLanes = this.latestView.activeLanes;
    if (code === 'F1') {
      const targetLane = activeLanes.includes('left') ? 'left' : (activeLanes[0] ?? 'mid');
      this.peekLane(targetLane);
    } else if (code === 'F2') {
      if (activeLanes.includes('mid')) {
        this.peekLane('mid');
      } else {
        this.hud?.notifyOnboardingAction?.('focused_lane');
        this.peekPoint(this.world.getAltarView?.()?.pos ?? TWIN_ALTAR_SPEC.pos, false);
      }
    } else {
      const targetLane = activeLanes.includes('right')
        ? 'right'
        : (activeLanes[activeLanes.length - 1] ?? 'mid');
      this.peekLane(targetLane);
    }
  }

  private requestQuickRepairMostDamagedTower(): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    if (this.latestView.phase !== 'prep' && this.latestView.phase !== 'wave') {
      return;
    }
    const repairCost = this.world.getTowerRepairCost?.() ?? CAMP_TOWER_REPAIR_COST;
    if (this.latestView.economy.gold < repairCost) {
      return;
    }
    const target = findMostDamagedRepairableTower(this.latestView.units);
    if (target) {
      this.requestRepairTower(target.id);
    }
  }

  private requestRebuildTower(towerId: EntityId): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep') {
      this.world.enqueueCommand({ type: 'rebuild_tower', towerId });
      this.hudStateDirty = true;
    }
  }

  private requestUpgradeTower(towerId: EntityId): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep' || this.latestView.phase === 'wave') {
      this.world.enqueueCommand({ type: 'upgrade_tower', towerId });
      this.hudStateDirty = true;
    }
  }

  private canTradeInCamp(): boolean {
    if (!this.heroSystem) {
      return false;
    }
    const hero = this.findPlayerHero(this.latestView);
    return Boolean(hero?.heroId && this.heroSystem.hooks.getHeroDefinition?.(hero.heroId));
  }

  private requestBuyItem(itemId: ItemId): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep' && this.canTradeInCamp()) {
      this.world.enqueueCommand({
        type: 'buy_item',
        heroId: this.latestView.playerHeroId,
        itemId,
      });
      this.heroHintsDirty = true;
      this.hudStateDirty = true;
    }
  }

  private requestSellItem(slotIndex: number): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep' && this.canTradeInCamp()) {
      this.world.enqueueCommand({
        type: 'sell_item',
        heroId: this.latestView.playerHeroId,
        slotIndex,
      });
      this.heroHintsDirty = true;
      this.hudStateDirty = true;
    }
  }

  private requestAssignCompanionLane(heroId: EntityId, lane: LaneId): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep' || this.latestView.phase === 'wave') {
      this.world.enqueueCommand({ type: 'assign_companion_lane', heroId, lane });
    }
  }

  private syncUpcomingWaveIntel(
    view: SimWorldView,
    forceNotify = false,
  ): UpcomingWaveIntel | null {
    const changed =
      view.phase !== this.lastIntelPhase ||
      view.wave !== this.lastIntelWave ||
      view.seed !== this.lastIntelSeed;
    if (changed) {
      this.lastIntelPhase = view.phase;
      this.lastIntelWave = view.wave;
      this.lastIntelSeed = view.seed;
      this.cachedUpcomingWaveIntel =
        view.phase === 'prep' ? (this.world.getUpcomingWaveIntel?.() ?? null) : null;
    }
    if (changed || forceNotify) {
      this.hud.setUpcomingWaveIntel?.(this.cachedUpcomingWaveIntel);
    }
    return this.cachedUpcomingWaveIntel;
  }

  private togglePrepCamp(): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      return;
    }
    this.soundEngine.unlock();
    const upcomingIntel = this.syncUpcomingWaveIntel(this.latestView);
    this.prepCamp.toggle(this.latestView, this.canTradeInCamp(), upcomingIntel);
  }

  private toggleScoreboard(): void {
    if (this.cleanedUp || this.paused || !this.liveScoreboard) {
      return;
    }
    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      return;
    }
    this.soundEngine.unlock();
    if (!this.liveScoreboard.isOpen() && this.prepCamp?.isOpen()) {
      this.prepCamp.setOpen(false);
    }
    this.liveScoreboard.toggle(
      this.latestView,
      this.world.getMatchSummary(),
      this.world.getAltarView(),
    );
  }

  private togglePause(): void {
    if (this.cleanedUp) {
      return;
    }
    this.setPaused(!this.paused);
  }

  private openDoctrineChooser(): void {
    if (this.cleanedUp || this.paused || !this.doctrineChooser) {
      return;
    }
    if (this.latestView.phase !== 'prep' && this.latestView.phase !== 'wave') {
      return;
    }
    this.soundEngine.unlock();
    this.doctrineChooser.sync(
      this.latestView.doctrines,
      false,
      this.findPlayerHero(this.latestView)?.heroId ?? null,
      this.getActiveMainBuildPathId(),
      this.latestView,
    );
    if (this.doctrineChooser.hasPendingOffer()) {
      this.doctrineChooser.setOpen(true);
    }
  }

  private requestSelectDoctrine(doctrineId: BattlefieldDoctrineId): void {
    if (this.cleanedUp || this.paused) {
      return;
    }
    if (this.latestView.phase !== 'prep' && this.latestView.phase !== 'wave') {
      return;
    }
    this.soundEngine.unlock();
    this.world.enqueueCommand({ type: 'select_doctrine', doctrineId });
    this.heroHintsDirty = true;
    this.hudStateDirty = true;
  }

  private setPaused(paused: boolean): void {
    if (this.cleanedUp) {
      return;
    }
    if (paused && (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat')) {
      return;
    }
    if (paused === this.paused) {
      return;
    }
    this.paused = paused;
    if (paused) {
      if (this.prepCamp?.isOpen()) {
        this.prepCamp.setOpen(false);
      }
      if (this.liveScoreboard?.isOpen()) {
        this.liveScoreboard.setOpen(false);
      }
      if (this.doctrineChooser?.isOpen()) {
        this.doctrineChooser.setOpen(false);
      }
      this.hoveredSkill = null;
      this.hasHoveredTowerWork = false;
      this.lanePeekHold = false;
      this.pushQuantizedMove(0, 0);
      this.pauseOverlay?.setOpen(true, {
        mode: this.currentMode,
        mapId: this.currentMapId,
        difficulty: this.currentDifficulty,
        mutator: this.currentMutator,
        activeDoctrines: this.latestView.doctrines?.active,
        phase: this.latestView.phase,
        wave: this.latestView.wave,
        maxWaves: this.latestView.maxWaves,
        durationSec: this.latestView.tick / SIM_TICK_RATE,
        seed: this.latestView.seed,
        dailyChallengeDateKey: this.dailyChallengeDateKey,
      });
    } else {
      this.accumulator = 0;
      this.pauseOverlay?.setOpen(false);
    }
    this.hud.setPaused?.(paused);
    this.hudStateDirty = true;
  }

  private toggleMute(): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    const nextMuted = !this.soundEngine.isMuted();
    this.soundEngine.setMuted(nextMuted);
    this.hud.setMuted(nextMuted);
    this.pauseOverlay?.setMuted(nextMuted);
    if (!nextMuted && (this.soundEngine.getVolumePct?.() ?? 100) > 0) {
      this.soundEngine.triggerAlertCue?.('ui_volume_preview', this.latestView.tick);
    }
  }

  private setAudioVolumePct(volumePct: number): void {
    if (this.cleanedUp || !Number.isFinite(volumePct)) {
      return;
    }
    this.soundEngine.unlock();
    const prevPct = this.soundEngine.getVolumePct();
    const wasMuted = this.soundEngine.isMuted();
    this.soundEngine.setVolumePct(volumePct);
    const actualPct = this.soundEngine.getVolumePct();
    if (actualPct > 0 && wasMuted) {
      this.soundEngine.setMuted(false);
      this.hud.setMuted(false);
      this.pauseOverlay?.setMuted(false);
    }
    this.pauseOverlay?.setVolumePct(actualPct);
    if (actualPct > 0 && (actualPct !== prevPct || wasMuted)) {
      this.soundEngine.triggerAlertCue?.('ui_volume_preview', this.latestView.tick);
    }
  }

  private buildAimPreview(): AimPreviewState | null {
    const hero = this.findPlayerHero(this.latestView);
    if (!hero || !hero.alive) {
      return null;
    }

    if (this.hoveredSkill !== null) {
      const meta = this.activeSkillAimMeta[this.hoveredSkill];
      // HUD skill cards sit in the bottom-right corner; preview the actual smart auto-target
      // that clicking that HUD card casts toward instead of projecting the bottom-right HUD cursor.
      const resolved = this.resolveAutoSkillTarget(hero, meta);
      const outTarget = this.aimPreviewTargetScratch;
      if (meta.targetType === 'self') {
        outTarget.x = hero.pos.x;
        outTarget.y = hero.pos.y;
      } else {
        this.clampToSkillRangeInto(hero.pos, resolved.previewTargetPos, meta.range, outTarget);
      }
      const out = this.aimPreviewScratch;
      out.origin = hero.pos;
      out.range = meta.range;
      out.targetPos = outTarget;
      out.aoeRadius = meta.aoeRadius;
      out.targetType = meta.targetType;
      out.corridorWidth = meta.corridorWidth;
      out.color = meta.color;
      out.alpha = 0.42;
      this.lastAimPreviewColorHex =
        meta.colorHex ?? `#${((meta.color >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`;
      return out;
    }

    if (this.activeCastPreviewSlot !== null && this.activeCastPreviewTimer > 0) {
      const meta = this.activeSkillAimMeta[this.activeCastPreviewSlot];
      const fade = clamp(this.activeCastPreviewTimer / CAST_PREVIEW_DURATION, 0, 1);
      const castTarget = this.activeCastPreviewTarget ?? hero.pos;
      const outTarget = this.aimPreviewTargetScratch;
      outTarget.x = castTarget.x;
      outTarget.y = castTarget.y;
      const out = this.aimPreviewScratch;
      out.origin = hero.pos;
      out.range = meta.range;
      out.targetPos = outTarget;
      out.aoeRadius = meta.aoeRadius;
      out.targetType = meta.targetType;
      out.corridorWidth = meta.corridorWidth;
      out.color = meta.color;
      out.alpha = 0.38 * fade;
      this.lastAimPreviewColorHex =
        meta.colorHex ?? `#${((meta.color >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`;
      return out;
    }

    return null;
  }

  private resolveTowerWorkPreview(
    view: SimWorldView,
    prepCampOpen: boolean,
  ): TowerWorkPreview | null {
    if (
      !this.hasHoveredTowerWork ||
      this.paused ||
      prepCampOpen ||
      this.liveScoreboard?.isOpen() ||
      this.doctrineChooser?.isOpen() ||
      (view.phase !== 'prep' && view.phase !== 'wave')
    ) {
      return null;
    }

    const intent = this.hoveredTowerWorkScratch;
    let tower: UnitState | null = null;
    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (u.id === intent.towerId) {
        tower = u;
        break;
      }
    }
    if (tower === null || tower.kind !== 'tower' || tower.team !== 'ally') {
      return null;
    }

    const out = this.towerWorkPreviewScratch;
    out.towerId = tower.id;
    out.kind = intent.kind;
    out.healAmount = undefined;
    out.shieldGain = undefined;
    out.cost = undefined;
    out.affordable = true;

    if (intent.kind === 'repair') {
      if (!tower.alive || Math.ceil(tower.hp) >= Math.ceil(tower.maxHp)) {
        return null;
      }
      const repairCost =
        typeof this.world?.getTowerRepairCost === 'function'
          ? this.world.getTowerRepairCost()
          : CAMP_TOWER_REPAIR_COST;
      const repairHeal =
        typeof this.world?.getTowerRepairHeal === 'function'
          ? this.world.getTowerRepairHeal()
          : CAMP_TOWER_REPAIR_HEAL;
      const hasFortifyCraft = Boolean(view.doctrines?.active?.includes('fortify_craft'));
      out.cost = repairCost;
      out.healAmount = repairHeal;
      out.shieldGain = hasFortifyCraft ? DOCTRINE_PARAMS.fortifyRepairShield : 0;
      out.affordable = view.economy.gold >= repairCost;
      return out;
    }

    if (intent.kind === 'rebuild') {
      if (
        view.phase !== 'prep' ||
        tower.alive ||
        (tower.towerRebuildWavesLeft !== undefined && tower.towerRebuildWavesLeft > 0)
      ) {
        return null;
      }
      out.cost = CAMP_TOWER_REBUILD_COST;
      out.affordable = view.economy.gold >= CAMP_TOWER_REBUILD_COST;
      return out;
    }

    return out;
  }

  private clampToSkillRangeInto(
    origin: Vec2,
    target: Vec2,
    maxRange: number,
    out: { x: number; y: number },
  ): void {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const d = Math.hypot(dx, dy);
    if (d <= maxRange || d <= 1e-6) {
      out.x = target.x;
      out.y = target.y;
      return;
    }
    const scale = maxRange / d;
    out.x = origin.x + dx * scale;
    out.y = origin.y + dy * scale;
  }

  private getPointerWorldPos(pointer: Phaser.Input.Pointer): Vec2 {
    const worldPt = this.cameras.main.getWorldPoint(pointer.x, pointer.y, this.tempWorldPoint);
    return {
      x: clamp(worldPt.x, 0, this.latestView.mapWidth),
      y: clamp(worldPt.y, 0, this.latestView.mapHeight),
    };
  }

  private clampToSkillRange(origin: Vec2, target: Vec2, maxRange: number): Vec2 {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const d = Math.hypot(dx, dy);
    if (d <= maxRange || d <= 1e-6) {
      return { x: target.x, y: target.y };
    }
    const scale = maxRange / d;
    return {
      x: origin.x + dx * scale,
      y: origin.y + dy * scale,
    };
  }

  private findPlayerHero(view: SimWorldView): UnitState | null {
    const idx = this.cachedPlayerHeroIdx;
    if (idx >= 0 && idx < view.units.length && view.units[idx].id === view.playerHeroId) {
      return view.units[idx];
    }
    for (let i = 0; i < view.units.length; i++) {
      if (view.units[i].id === view.playerHeroId) {
        this.cachedPlayerHeroIdx = i;
        return view.units[i];
      }
    }
    this.cachedPlayerHeroIdx = -1;
    return null;
  }

  private findNearestAllyOrTowerNearPoint(point: Vec2, padding: number): UnitState | null {
    let best: UnitState | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;

    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (!u.alive || u.team !== 'ally' || (u.kind !== 'hero' && u.kind !== 'tower')) {
        continue;
      }
      const dx = u.pos.x - point.x;
      const dy = u.pos.y - point.y;
      const distSq = dx * dx + dy * dy;
      const maxR = u.radius + padding;
      if (
        distSq <= maxR * maxR &&
        (best === null || distSq < bestDistSq || (distSq === bestDistSq && u.id < best.id))
      ) {
        bestDistSq = distSq;
        best = u;
      }
    }
    return best;
  }

  private findNearestEnemyNearPoint(point: Vec2, padding: number): UnitState | null {
    let best: UnitState | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;

    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (!u.alive || u.team === 'ally') {
        continue;
      }
      const dx = u.pos.x - point.x;
      const dy = u.pos.y - point.y;
      const distSq = dx * dx + dy * dy;
      const maxR = u.radius + padding;
      if (distSq <= maxR * maxR && distSq < bestDistSq) {
        bestDistSq = distSq;
        best = u;
      }
    }
    return best;
  }

  private findNearestEnemyToHero(hero: UnitState, maxDist: number): UnitState | null {
    let bestEnemy: UnitState | null = null;
    let bestEnemyDistSq = maxDist * maxDist;
    let bestBeast: UnitState | null = null;
    const beastCloseMax = Math.min(maxDist, 190);
    const beastCloseMaxSq = beastCloseMax * beastCloseMax;
    let bestBeastDistSq = maxDist * maxDist;

    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (!u.alive || u.team === 'ally') {
        continue;
      }
      const dx = u.pos.x - hero.pos.x;
      const dy = u.pos.y - hero.pos.y;
      const distSq = dx * dx + dy * dy;
      if (u.team === 'enemy') {
        if (distSq < bestEnemyDistSq) {
          bestEnemyDistSq = distSq;
          bestEnemy = u;
        }
      } else if (u.kind === 'beast') {
        const isAlreadyDamaged = u.maxHp > 0 && u.hp < u.maxHp - 0.5;
        const allowedSq = isAlreadyDamaged ? bestBeastDistSq : Math.min(bestBeastDistSq, beastCloseMaxSq);
        if (distSq < allowedSq) {
          bestBeastDistSq = distSq;
          bestBeast = u;
        }
      }
    }
    return bestEnemy ?? bestBeast;
  }

  private cleanup(): void {
    if (this.cleanedUp) {
      return;
    }
    this.cleanedUp = true;

    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this.handleWindowBlur);
    }

    this.input.off('pointerdown', this.handlePointerDown, this);
    this.input.off('pointermove', this.handlePointerMove, this);
    this.input.off('wheel', this.handleMouseWheel, this);
    this.input.keyboard?.off('keydown', this.handleKeyDown, this);
    this.input.keyboard?.removeCapture?.(Phaser.Input.Keyboard.KeyCodes.TAB);
    this.scale.off('resize', this.handleScaleResize, this);

    this.moveKeys = null;
    this.paused = false;
    this.lastPrepCountdownSec = null;
    this.prevPlayerUltCdTicks = 0;
    this.prevAltarContested = false;
    this.lanePeekHold = false;
    this.lanePeekTarget = null;
    this.lanePeekTimer = 0;
    this.seenAudioZoneIds.clear();
    this.announcedBossIds.clear();
    this.announcedBeastIds.clear();
    this.criticalAlertedTowerIds.clear();
    this.suppressedUltHeroIdsScratch.clear();
    this.tickEventsScratch.length = 0;
    this.soundEventsScratch.length = 0;
    this.windplumeHintsScratch.clear();
    this.wayweaverHintsScratch.clear();
    this.starsparkBurnStacksScratch.clear();
    this.cadenceHintsScratch.clear();
    this.heroRenderHintsScratch.playerFocusTargetId = null;
    this.hoveredSkill = null;
    this.hasHoveredTowerWork = false;
    this.aimPreviewScratch.origin = { x: 0, y: 0 };
    this.lastAimPreviewColorHex = '#a3e635';
    this.heroHintsDirty = true;
    this.hudStateDirty = true;
    this.lastSyncedPrepCampOpen = false;
    this.lastSyncedDoctrineOfferWave = -1;
    this.cachedHeroRenderHints = null;
    this.cachedPlayerHeroIdx = -1;
    this.lastIntelPhase = '';
    this.lastIntelWave = -1;
    this.lastIntelSeed = -1;
    this.cachedUpcomingWaveIntel = null;
    this.battlefieldRenderer?.destroy();
    this.hud?.destroy();
    this.prepCamp?.destroy();
    this.liveScoreboard?.destroy();
    this.pauseOverlay?.destroy();
    this.doctrineChooser?.destroy();
    this.soundEngine?.dispose();
  }
}
