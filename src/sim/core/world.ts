import {
  CANONICAL_HERO_XP_TO_NEXT,
  MAX_HERO_LEVEL,
  SIM_DT,
  SIM_TICK_RATE,
  TOTAL_WAVES,
  type AltarOwner,
  type BattlefieldDoctrineId,
  type BattlefieldMapId,
  type BattlefieldMutatorId,
  type DamageRequest,
  type DamageType,
  type EconomyState,
  type EntityId,
  type GamePhase,
  type HeroId,
  type HeroModuleHooks,
  type LaneId,
  type ProjectileState,
  type ReplayFrame,
  type ReplayLog,
  type SeededRng,
  type SimAltarView,
  type SimCommand,
  type SimContext,
  type SimDoctrineStateView,
  type SimEvent,
  type SimWorldView,
  type SkillSlot,
  type StatusEffect,
  type StatusEffectKind,
  type Team,
  type Tick,
  type TowerTier,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../contracts.ts';
import {
  DEFAULT_DIFFICULTY,
  getDifficultyConfig,
  parseDifficulty,
  type DifficultyConfig,
  type GameDifficulty,
} from './difficulty.ts';
import {
  DEFAULT_MUTATOR,
  getMutatorConfig,
  parseMutator,
  type MutatorConfig,
} from './mutator.ts';
import {
  DOCTRINE_PARAMS,
  isBattlefieldDoctrineId,
  isDoctrineOfferWave,
  rollDoctrineOffer,
} from './doctrine.ts';
import {
  ALL_SUMMARY_LANES,
  ALL_TOWER_TIERS,
  buildMatchSummaryReport,
  inferLaneFromWorldX,
  type MatchSummaryReport,
  type TowerTierSummary,
  type WaveMatchSample,
} from './matchSummary.ts';
import {
  BEACON_POS,
  clampPosInPlace,
  clampToPlayableBounds,
  DEFAULT_MAP_ID,
  findInitialWaypointIndex,
  getBattlefieldMapConfig,
  getLaneWaypointsForTeam,
  HERO_SPAWN_POS,
  LANE_WAYPOINTS,
  M0_TOWER_POS,
  MAP_HEIGHT,
  MAP_WIDTH,
  parseMapId,
  type BattlefieldMapConfig,
} from '../lanes/map.ts';
import { getBossForWave, getEliteAffixDefinition } from '../../data/enemies.ts';
import {
  createBeacon,
  createBeast,
  createBoss,
  createHeroFromDefinition,
  createMinion,
  createRiftCallerMinion,
  createRiftWispMinion,
  createSpireHexerMinion,
  createSplitlingMinion,
  createTempVanguardHero,
  createTower,
  isRiftCaller,
  isSpireHexer,
} from '../lanes/units.ts';
import {
  buildUpcomingWaveIntel,
  createStandardWavePlan,
  createTwinAltarWavePlan,
  type UpcomingWaveIntel,
  type WavePlan,
} from '../lanes/waves.ts';
import {
  BEAST_BUFF_DAMAGE_MULT,
  BEAST_BUFF_DURATION_TICKS,
  BEAST_BUFF_HP_REGEN_PER_SEC,
  BEAST_BUFF_MAGNITUDE,
  BEAST_BUFF_MANA_REGEN_PER_SEC,
  BEAST_LEASH_ATTACKER_RADIUS,
  BEAST_LEASH_PROXIMITY_RADIUS,
  BEAST_LEASH_SELF_RADIUS,
  createBeastRuntimeState,
  getBeastForWave,
  pickBeastLair,
  tickSingleBeast,
  type BeastHostContext,
  type BeastRuntimeState,
} from './beasts.ts';
import {
  createBossRuntimeState,
  tickSingleBoss,
  type BossHostContext,
  type BossRuntimeState,
} from './bosses.ts';
import {
  applyShieldAndHpDamage,
  calculateMitigatedDamage,
  getActiveTauntSourceId,
  getEffectiveAttackSpeed,
  getEffectiveMoveSpeed,
  hasActiveStatus,
  MAX_MOVE_SPEED_MULT,
  recomputeUnitShield,
  tickUnitStatuses,
} from './combat.ts';
import { createRng } from './rng.ts';

export type { AltarOwner, SimAltarView };

export interface AstralAltarView extends SimAltarView {
  readonly buffRemainingTicks: number;
  readonly buffTotalTicks: number;
  readonly allyHeroesInside: number;
  readonly enemiesInside: number;
  readonly allyCaptures: number;
  readonly enemyCaptures: number;
}

export interface SimWorldOptions {
  seed: number;
  mode: 'm0_single_lane' | 'standard_three_lane';
  mapId?: BattlefieldMapId;
  difficulty?: GameDifficulty;
  mutator?: BattlefieldMutatorId;
  heroIds?: readonly HeroId[];
  /** Optional initial lane assignments for companion heroes (index 0 -> heroIds[1], index 1 -> heroIds[2]). */
  companionLanes?: readonly LaneId[];
  hooks?: HeroModuleHooks;
}

const M0_MAX_WAVES = 5;
const PREP_DURATION_TICKS = 4 * SIM_TICK_RATE; // 240 ticks (M0)
const STANDARD_PREP_DURATION_TICKS = 15 * SIM_TICK_RATE; // 900 ticks (M1 15s prep)
const ALLY_WAVE_INTERVAL_TICKS = 14 * SIM_TICK_RATE; // 840 ticks (M0)
const STANDARD_ALLY_WAVE_INTERVAL_TICKS = 15 * SIM_TICK_RATE; // 900 ticks (3-lane balanced tempo)
const ENEMY_SQUAD_INTERVAL_TICKS = 12 * SIM_TICK_RATE; // 720 ticks
const STANDARD_ENEMY_SQUAD_INTERVAL_TICKS = 10 * SIM_TICK_RATE; // 600 ticks
const STANDARD_LATE_ENEMY_SQUAD_INTERVAL_TICKS = Math.round(9.4 * SIM_TICK_RATE); // 564 ticks (keeps 5-squad W13+ waves brisk without DPS spike)
const M0_SQUADS_PER_WAVE = 3;
const STARTING_GOLD = 150;
const STANDARD_STARTING_GOLD = 500;
const TOWER_REPAIR_HEAL = 350;
const TOWER_REBUILD_COST = 180;
const TOWER_REBUILD_WAVES = 2;
const TOWER_SURVIVAL_BONUS = 25;
const MAX_WAVE_INTEREST = 25;
const HERO_RESPAWN_TICKS = 6 * SIM_TICK_RATE; // 360 ticks
const MINION_AGGRO_RANGE = 220;
const SIEGE_TOWER_AGGRO_RANGE = 320;
const TOWER_HERO_PROTECT_RANGE = 180;
const WAYPOINT_REACH_EPS = 18;
const WAYPOINT_ADVANCE_MAX_DIST = 135;
const BEACON_DEFEND_RADIUS = 360;
const MAX_ALLY_MINIONS_PER_LANE = 9;
const STANDARD_MAX_ALLY_MINIONS_PER_LANE = 5;
/** Forward vanguard hold band [320, 400] & rift exclusion (y < 250) in 3-lane mode so waves clash cleanly in open lane without rift spawn-camping or facing jitter. */
const ALLY_VANGUARD_HOLD_Y = 400;
const ALLY_VANGUARD_RETREAT_Y = 320;
const ALLY_RIFT_EXCLUSION_Y = 250;
const ASSIST_WINDOW_TICKS = 5 * SIM_TICK_RATE; // 300 ticks
const ZONE_DPS_INTERVAL_TICKS = 15;
const MAX_CDR = 0.45;
const MAX_TENACITY = 0.75;
const MAX_DAMAGE_HOOK_DEPTH = 4;
const SHIELD_FRONT_REDUCTION = 0.45;
const SHIELD_FRONT_COS_THRESHOLD = 0.342; // cos(70 deg)
const BOMBER_EXPLODE_RADIUS = 135;
const BOMBER_BASE_EXPLODE_DAMAGE = 165;
const HEALER_INTERVAL_TICKS = Math.round(4.2 * SIM_TICK_RATE); // 252 ticks
const HEALER_RADIUS = 185;
const HEALER_BASE_AMOUNT = 68;
export const SPIRE_HEX_CAST_RANGE = 320;
export const SPIRE_HEX_TETHER_BREAK_RANGE = 400;
export const SPIRE_HEX_CHANNEL_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 90 ticks
export const SPIRE_HEX_DEBUFF_TICKS = 4 * SIM_TICK_RATE; // 240 ticks
export const SPIRE_HEX_COOLDOWN_TICKS = 9 * SIM_TICK_RATE; // 540 ticks
export const SPIRE_HEX_INTERRUPT_COOLDOWN_TICKS = 6 * SIM_TICK_RATE; // 360 ticks
export const SPIRE_HEX_INITIAL_DELAY_TICKS = Math.round(1.5 * SIM_TICK_RATE); // 90 ticks
export const SPIRE_HEX_AS_SLOW_MULT = 0.65;
export const SPIRE_HEX_DAMAGE_AMP = 1.25;
export const RIFT_CALLER_INITIAL_DELAY_TICKS = Math.round(2.5 * SIM_TICK_RATE); // 150 ticks
export const RIFT_CALLER_CHANNEL_TICKS = Math.round(1.2 * SIM_TICK_RATE); // 72 ticks
export const RIFT_CALLER_COOLDOWN_TICKS = Math.round(7.5 * SIM_TICK_RATE); // 450 ticks
export const RIFT_CALLER_INTERRUPT_COOLDOWN_TICKS = Math.round(5.0 * SIM_TICK_RATE); // 300 ticks
export const RIFT_CALLER_SUMMON_COUNT = 2;
export const RIFT_CALLER_MAX_ACTIVE_SUMMONS = 2;
export const RIFT_CALLER_ENGAGE_MIN_Y = 300;
const RIFT_CALLER_PORTAL_OFFSET_Y = 48;
const SEPARATION_SPACING_MULT = 1.4;
const SEPARATION_COMBAT_SPACING_MULT = 1.18;
const SEPARATION_MAX_PUSH = 0.85;
const TARGET_GRID_CELL_SIZE = 120;
const TARGET_GRID_MOVE_SLACK = 12; // Covers intra-tick minion movement (up to 720 px/s) across cell lines
const TARGET_GRID_COLS = Math.ceil(MAP_WIDTH / TARGET_GRID_CELL_SIZE);
const TARGET_GRID_ROWS = Math.ceil(MAP_HEIGHT / TARGET_GRID_CELL_SIZE);
const TARGET_GRID_SIZE = TARGET_GRID_COLS * TARGET_GRID_ROWS;
const SEP_GRID_CELL_SIZE = 64;
const SEP_GRID_COLS = Math.ceil(MAP_WIDTH / SEP_GRID_CELL_SIZE);
const SEP_GRID_ROWS = Math.ceil(MAP_HEIGHT / SEP_GRID_CELL_SIZE);
const SEP_GRID_SIZE = SEP_GRID_COLS * SEP_GRID_ROWS;

const HERO_BOLT_SPEED = 620;
const RANGED_MINION_PROJ_SPEED = 420;
const TOWER_PROJ_SPEED = 680;

const CC_STATUS_KINDS: ReadonlySet<StatusEffectKind> = new Set<StatusEffectKind>([
  'stun',
  'root',
  'slow',
  'silence',
  'taunt',
]);

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Returns the earliest parameter t in [0, 1] along segment start -> end where
 * a point enters the circle (center, hitRadius), or null if no intersection.
 */
function rayCircleEntryT(
  center: Vec2,
  hitRadius: number,
  start: Vec2,
  end: Vec2,
): number | null {
  const fx = start.x - center.x;
  const fy = start.y - center.y;
  const rSq = hitRadius * hitRadius;
  const c = fx * fx + fy * fy - rSq;
  if (c <= 0) {
    return 0;
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const a = dx * dx + dy * dy;
  if (a <= 1e-12) {
    return null;
  }

  const b = fx * dx + fy * dy;
  const disc = b * b - a * c;
  if (disc < 0) {
    return null;
  }

  const t = (-b - Math.sqrt(disc)) / a;
  if (t >= 0 && t <= 1) {
    return t;
  }
  return null;
}

function isHostile(a: Team, b: Team): boolean {
  if (a === b) {
    return false;
  }
  // Neutral woodland beasts are contested solely by ally heroes; Night-Tide enemies ignore them.
  if ((a === 'enemy' && b === 'neutral') || (a === 'neutral' && b === 'enemy')) {
    return false;
  }
  return true;
}

function effectiveAttackReach(attacker: UnitState, target: UnitState): number {
  return Math.max(attacker.attackRange, attacker.radius + target.radius + 12);
}

const DOCTRINE_SOURCE_RESONANCE_SHIELD: EntityId = -9101;
const DOCTRINE_SOURCE_FORTIFY_SHIELD: EntityId = -9102;
const DOCTRINE_SOURCE_REBATE_SHIELD: EntityId = -9103;
const DOCTRINE_SOURCE_ULT_AS: EntityId = -9104;
const DOCTRINE_SOURCE_AMBUSH_HASTE: EntityId = -9105;
const DOCTRINE_SOURCE_AMBUSH_SHIELD: EntityId = -9106;
const DOCTRINE_SOURCE_GROVE_TOWER_HEAL: EntityId = -9107;
const MAX_DOCTRINE_ATTACK_SPEED = 3.0;

type AmbushMapZone = 'left' | 'mid' | 'right' | 'woodland';

function cloneVec2(v: Vec2): Vec2 {
  return { x: v.x, y: v.y };
}

function cloneCommand(cmd: SimCommand): SimCommand {
  switch (cmd.type) {
    case 'move':
      return { type: 'move', heroId: cmd.heroId, dir: cloneVec2(cmd.dir) };
    case 'cast_skill':
      return {
        type: 'cast_skill',
        heroId: cmd.heroId,
        slot: cmd.slot,
        targetPos: cmd.targetPos ? cloneVec2(cmd.targetPos) : undefined,
        targetId: cmd.targetId,
      };
    case 'basic_attack':
      return {
        type: 'basic_attack',
        heroId: cmd.heroId,
        targetId: cmd.targetId,
        targetPos: cmd.targetPos ? cloneVec2(cmd.targetPos) : undefined,
      };
    case 'assign_companion_lane':
      return { type: 'assign_companion_lane', heroId: cmd.heroId, lane: cmd.lane };
    case 'buy_item':
      return { type: 'buy_item', heroId: cmd.heroId, itemId: cmd.itemId };
    case 'sell_item':
      return { type: 'sell_item', heroId: cmd.heroId, slotIndex: cmd.slotIndex };
    case 'repair_tower':
      return { type: 'repair_tower', towerId: cmd.towerId };
    case 'upgrade_tower':
      return { type: 'upgrade_tower', towerId: cmd.towerId };
    case 'rebuild_tower':
      return { type: 'rebuild_tower', towerId: cmd.towerId };
    case 'select_doctrine':
      return { type: 'select_doctrine', doctrineId: cmd.doctrineId };
    case 'start_wave_early':
      return { type: 'start_wave_early' };
  }
}

function cloneUnit(unit: UnitState): UnitState {
  const copy: UnitState = {
    ...unit,
    pos: cloneVec2(unit.pos),
    vel: cloneVec2(unit.vel),
    statuses: unit.statuses.map((s) => ({ ...s })),
  };
  if (unit.skillCooldownTicks) {
    copy.skillCooldownTicks = { ...unit.skillCooldownTicks };
  }
  if (unit.skillRanks) {
    copy.skillRanks = { ...unit.skillRanks };
  }
  if (unit.items) {
    copy.items = [...unit.items];
  }
  return copy;
}

function cloneProjectile(proj: ProjectileState): ProjectileState {
  return {
    ...proj,
    pos: cloneVec2(proj.pos),
    vel: cloneVec2(proj.vel),
    hitIds: proj.hitIds ? [...proj.hitIds] : undefined,
  };
}

function cloneZone(zone: ZoneEffectState): ZoneEffectState {
  return {
    ...zone,
    pos: cloneVec2(zone.pos),
  };
}

const ALTAR_ALLY_RATE_PER_SEC = 16;
const ALTAR_ENEMY_RATE_1 = 9.5;
const ALTAR_ENEMY_RATE_2 = 15;
const ALTAR_ENEMY_RATE_3PLUS = 19;
const ALTAR_ALLY_BUFF_TICKS = 28 * SIM_TICK_RATE;
const ALTAR_ENEMY_BUFF_TICKS = 22 * SIM_TICK_RATE;
const ALTAR_SKYLANCE_INITIAL_TICKS = SIM_TICK_RATE;
const ALTAR_SKYLANCE_INTERVAL_TICKS = 3 * SIM_TICK_RATE;
const ALTAR_ALLY_AS_BUFF = 0.18;
const ALTAR_ALLY_HASTE = 0.14;
const ALTAR_ENEMY_HASTE = 0.16;
const ALTAR_ENEMY_AS_BUFF = 0.14;
const ALTAR_RAIDER_HOLD_RADIUS = 82;

export class SimWorld {
  private readonly mode: 'm0_single_lane' | 'standard_three_lane';
  private readonly mapId: BattlefieldMapId;
  private readonly mapConfig: BattlefieldMapConfig;
  private readonly difficulty: GameDifficulty;
  private readonly difficultyConfig: DifficultyConfig;
  private readonly mutator: BattlefieldMutatorId;
  private readonly mutatorConfig: MutatorConfig;
  private readonly rng: SeededRng;
  private readonly hooks?: HeroModuleHooks;
  private readonly activeLanes: readonly LaneId[];
  private readonly maxWaves: number;
  private readonly heroIds: readonly HeroId[];
  private readonly initialCompanionLanes?: readonly LaneId[];
  private readonly waveLaneOffset: number;

  private altarControl = 0;
  private altarOwner: AltarOwner = 'neutral';
  private altarContested = false;
  private altarBuffRemainingTicks = 0;
  private altarAllyBuffUntilTick: Tick = -1;
  private altarBuffTotalTicks = 0;
  private altarSkyLanceCooldownTicks = 0;
  private altarAllyHeroesInside = 0;
  private altarEnemiesInside = 0;
  private altarAllyCaptures = 0;
  private altarEnemyCaptures = 0;
  private readonly altarRaiderIds = new Set<EntityId>();

  private nextEntityId: EntityId = 1;
  private nextStatusSeq = 1;
  private tick: Tick = 0;
  private phase: GamePhase = 'prep';
  private wave = 1;
  private phaseRemainingTicks = PREP_DURATION_TICKS;

  private waveTotalSquads = 0;
  private waveSquadsSpawned = 0;
  private nextEnemySquadTicks = 0;
  private nextAllyWaveTicks = 0;
  private waveStartedThisTick = false;
  private currentWavePlan: WavePlan | null = null;

  private readonly beaconId: EntityId;
  private readonly playerHeroId: EntityId;

  private units: UnitState[] = [];
  private readonly unitById = new Map<EntityId, UnitState>();
  private projectiles: ProjectileState[] = [];
  private readonly projectileLastTargetPos = new Map<EntityId, Vec2>();
  private readonly projPrevPosScratch: Vec2 = { x: 0, y: 0 };
  private readonly projHitsScratch: Array<{ unit: UnitState; tEnter: number }> = [];
  private readonly projHitIdSetScratch = new Set<EntityId>();
  private readonly zoneTargetsScratch: UnitState[] = [];
  private zones: ZoneEffectState[] = [];
  private readonly zoneCreatedTick = new Map<EntityId, Tick>();
  private readonly zoneSlowStatusByZone = new Map<EntityId, Map<EntityId, string>>();

  private readonly heroMoveDirs = new Map<EntityId, Vec2>();
  private readonly heroBasicTargets = new Map<EntityId, EntityId>();
  private readonly heroDamageCredit = new Map<EntityId, Map<EntityId, Tick>>();
  private readonly healerCooldownTicks = new Map<EntityId, number>();
  private readonly hexerCooldownTicks = new Map<EntityId, number>();
  private readonly hexerChannels = new Map<
    EntityId,
    { targetTowerId: EntityId; remainingTicks: number; zoneId: EntityId }
  >();
  private readonly towerHexUntilTick = new Map<EntityId, Tick>();
  private readonly callerCooldownTicks = new Map<EntityId, number>();
  private readonly callerChannels = new Map<
    EntityId,
    { remainingTicks: number; zoneId: EntityId; portalPos: Vec2 }
  >();
  private readonly callerLiveWispCounts = new Map<EntityId, number>();
  private readonly wispOwnerById = new Map<EntityId, EntityId>();
  private readonly detonatedBomberIds = new Set<EntityId>();
  private readonly companionHookControlledTick = new Map<EntityId, Tick>();
  private readonly bossStates = new Map<EntityId, BossRuntimeState>();
  private readonly bossHost: BossHostContext;
  private readonly beastStates = new Map<EntityId, BeastRuntimeState>();
  private readonly beastHost: BeastHostContext;
  private readonly burnSourceTeam = new WeakMap<StatusEffect, Team>();
  private teamBeastBuffUntilTick: Tick = 0;
  private activeCompanionTickHeroId: EntityId | null = null;

  // Passive observational match telemetry for post-match settlement (zero impact on sim/replay determinism)
  private readonly heroStatsTelemetry = new Map<
    EntityId,
    {
      kills: number;
      deaths: number;
      damageDealt: number;
      damageTaken: number;
      healingDone: number;
      shieldGranted: number;
    }
  >();
  private readonly laneTelemetry: Record<
    LaneId,
    {
      towerDamageTaken: number;
      towersLost: number;
      towersRebuilt: number;
      beaconDamageTaken: number;
      firstInnerFallWave: number | null;
      minInnerTowerHpPct: number;
      tiers: Record<TowerTier, { lostWave: number | null; rebuiltCount: number }>;
    }
  > = {
    left: {
      towerDamageTaken: 0,
      towersLost: 0,
      towersRebuilt: 0,
      beaconDamageTaken: 0,
      firstInnerFallWave: null,
      minInnerTowerHpPct: 100,
      tiers: {
        outer: { lostWave: null, rebuiltCount: 0 },
        wall: { lostWave: null, rebuiltCount: 0 },
        inner: { lostWave: null, rebuiltCount: 0 },
      },
    },
    mid: {
      towerDamageTaken: 0,
      towersLost: 0,
      towersRebuilt: 0,
      beaconDamageTaken: 0,
      firstInnerFallWave: null,
      minInnerTowerHpPct: 100,
      tiers: {
        outer: { lostWave: null, rebuiltCount: 0 },
        wall: { lostWave: null, rebuiltCount: 0 },
        inner: { lostWave: null, rebuiltCount: 0 },
      },
    },
    right: {
      towerDamageTaken: 0,
      towersLost: 0,
      towersRebuilt: 0,
      beaconDamageTaken: 0,
      firstInnerFallWave: null,
      minInnerTowerHpPct: 100,
      tiers: {
        outer: { lostWave: null, rebuiltCount: 0 },
        wall: { lostWave: null, rebuiltCount: 0 },
        inner: { lostWave: null, rebuiltCount: 0 },
      },
    },
  };
  private readonly waveTelemetryByWave = new Map<
    number,
    {
      wave: number;
      isBossWave: boolean;
      bossName: string | null;
      bossSlain: boolean;
      crownShattered: boolean;
      beastSlain: boolean;
      towerDamageByLane: Record<LaneId, number>;
      towersLostByLane: Record<LaneId, number>;
      beaconDamageByLane: Record<LaneId, number>;
      totalBeaconDamage: number;
      minBeaconHpAfterWave: number;
      minInnerHpPctByLane: Record<LaneId, number>;
      heroDeaths: number;
      playerDeaths: number;
    }
  >();
  private matchBossesSlain = 0;
  private matchBeastsSlain = 0;
  private fatalWave: number | null = null;
  private fatalLane: LaneId | null = null;
  private fatalAttackerName: string | null = null;

  private readonly economy: EconomyState = {
    gold: STARTING_GOLD,
    totalEarned: STARTING_GOLD,
    lastWaveInterest: 0,
    kills: 0,
    lastHits: 0,
  };

  private pendingCommands: SimCommand[] = [];
  private readonly replayFrames: ReplayFrame[] = [];
  private tickEvents: SimEvent[] = [];
  private damageHookDepth = 0;

  // Mid-game Battlefield Doctrines (W6 & W11 3-choose-1, standard_three_lane only)
  private readonly activeDoctrines: BattlefieldDoctrineId[] = [];
  private readonly activeDoctrineSet = new Set<BattlefieldDoctrineId>();
  private pendingDoctrineOffer: { wave: number; options: BattlefieldDoctrineId[] } | null = null;
  private readonly offeredDoctrineWaves = new Set<number>();
  private readonly doctrineTowerShotCount = new Map<EntityId, number>();
  private readonly doctrineSplashProjectileIds = new Set<EntityId>();
  private readonly doctrineResonanceActiveHeroes = new Set<EntityId>();
  private readonly doctrineResonanceShieldNextTick = new Map<EntityId, Tick>();
  private doctrineUltAftershockUntilTick: Tick = -1;
  private readonly doctrineHeroLastZone = new Map<EntityId, AmbushMapZone>();
  private readonly doctrineAmbushCooldownUntil = new Map<EntityId, Tick>();
  private readonly doctrineAmbushEmpoweredUntil = new Map<EntityId, Tick>();
  private readonly liveDoctrineView: {
    active: readonly BattlefieldDoctrineId[];
    pendingOffer: { readonly wave: number; readonly options: readonly BattlefieldDoctrineId[] } | null;
  } = {
    active: [],
    pendingOffer: null,
  };

  private readonly liveAltarView?: {
    readonly pos: Readonly<Vec2>;
    readonly radius: number;
    active: boolean;
    control: number;
    owner: AltarOwner;
    contested: boolean;
  };

  private readonly liveFullAltarView?: {
    readonly pos: Readonly<Vec2>;
    readonly radius: number;
    active: boolean;
    control: number;
    owner: AltarOwner;
    contested: boolean;
    buffRemainingTicks: number;
    buffTotalTicks: number;
    allyHeroesInside: number;
    enemiesInside: number;
    allyCaptures: number;
    enemyCaptures: number;
  };

  private readonly liveWorldView: {
    readonly seed: number;
    tick: Tick;
    phase: GamePhase;
    wave: number;
    readonly maxWaves: number;
    phaseRemainingTicks: number;
    readonly mapWidth: number;
    readonly mapHeight: number;
    readonly activeLanes: readonly LaneId[];
    readonly laneWaypoints: typeof LANE_WAYPOINTS;
    beaconId: EntityId;
    playerHeroId: EntityId;
    units: readonly UnitState[];
    projectiles: readonly ProjectileState[];
    zones: readonly ZoneEffectState[];
    readonly economy: EconomyState;
    readonly altar?: SimAltarView;
    doctrines?: SimDoctrineStateView;
  };

  // Reusable zero-alloc spatial grids & per-tick scratch buffers (keeps 300-unit ticks < 1ms)
  private readonly heroesScratch: UnitState[] = [];
  private readonly livingAllyHeroesScratch: UnitState[] = [];
  private readonly allyMobileGrid: UnitState[][] = Array.from(
    { length: TARGET_GRID_SIZE },
    () => [],
  );
  private readonly enemyMobileGrid: UnitState[][] = Array.from(
    { length: TARGET_GRID_SIZE },
    () => [],
  );
  private readonly dirtyAllyCells: number[] = [];
  private readonly dirtyEnemyCells: number[] = [];
  private readonly allyStructuresScratch: UnitState[] = [];
  private readonly enemyStructuresScratch: UnitState[] = [];
  private readonly neutralUnitsScratch: UnitState[] = [];
  private maxAllyMobileRadius = 0;
  private maxEnemyMobileRadius = 0;
  private minionTargetGridActive = false;
  private targetGridDirty = false;
  private targetGridMoveSlack = 0;

  private readonly sepGroundMinions: UnitState[] = [];
  private readonly sepStructures: UnitState[] = [];
  private readonly sepGrid: number[][] = Array.from({ length: SEP_GRID_SIZE }, () => []);
  private readonly dirtySepCells: number[] = [];
  private sepPushX = new Float64Array(64);
  private sepPushY = new Float64Array(64);
  private sepWeight = new Float64Array(64);
  private sepTouchedStruct = new Uint8Array(64);

  private readonly ctx: SimContext;

  constructor(options: SimWorldOptions) {
    this.mode = options.mode;
    this.mapId =
      options.mode === 'm0_single_lane'
        ? DEFAULT_MAP_ID
        : options.mapId
          ? parseMapId(options.mapId)
          : DEFAULT_MAP_ID;
    this.mapConfig = getBattlefieldMapConfig(this.mapId);
    this.difficulty =
      options.mode === 'm0_single_lane'
        ? DEFAULT_DIFFICULTY
        : options.difficulty
          ? parseDifficulty(options.difficulty)
          : DEFAULT_DIFFICULTY;
    this.difficultyConfig = getDifficultyConfig(this.difficulty);
    this.mutator =
      options.mode === 'm0_single_lane'
        ? DEFAULT_MUTATOR
        : options.mutator
          ? parseMutator(options.mutator)
          : DEFAULT_MUTATOR;
    this.mutatorConfig = getMutatorConfig(this.mutator);
    this.rng = createRng(options.seed);
    this.activeLanes =
      options.mode === 'm0_single_lane' ? ['mid'] : this.mapConfig.activeLanes;
    this.waveLaneOffset = this.rng.seed % Math.max(1, this.activeLanes.length);
    this.hooks = options.hooks;
    this.hooks?.onMatchReset?.();
    this.maxWaves = options.mode === 'm0_single_lane' ? M0_MAX_WAVES : TOTAL_WAVES;
    this.phaseRemainingTicks =
      options.mode === 'm0_single_lane' ? PREP_DURATION_TICKS : STANDARD_PREP_DURATION_TICKS;
    const initialGold =
      options.mode === 'm0_single_lane'
        ? STARTING_GOLD
        : STANDARD_STARTING_GOLD +
          this.difficultyConfig.startingGoldBonus +
          this.mutatorConfig.startingGoldBonus;
    this.economy.gold = initialGold;
    this.economy.totalEarned = initialGold;
    this.heroIds =
      options.heroIds && options.heroIds.length > 0
        ? [...options.heroIds]
        : ['temp_vanguard'];
    this.initialCompanionLanes =
      options.companionLanes && options.companionLanes.length > 0
        ? [...options.companionLanes]
        : undefined;

    const altarSpec = this.mode === 'standard_three_lane' ? this.mapConfig.altar : null;
    if (altarSpec) {
      const frozenPos = Object.freeze({ x: altarSpec.pos.x, y: altarSpec.pos.y });
      this.liveAltarView = {
        pos: frozenPos,
        radius: altarSpec.radius,
        active: false,
        control: 0,
        owner: 'neutral',
        contested: false,
      };
      this.liveFullAltarView = {
        pos: frozenPos,
        radius: altarSpec.radius,
        active: false,
        control: 0,
        owner: 'neutral',
        contested: false,
        buffRemainingTicks: 0,
        buffTotalTicks: 0,
        allyHeroesInside: 0,
        enemiesInside: 0,
        allyCaptures: 0,
        enemyCaptures: 0,
      };
    }

    this.liveWorldView = {
      seed: this.rng.seed,
      tick: this.tick,
      phase: this.phase,
      wave: this.wave,
      maxWaves: this.maxWaves,
      phaseRemainingTicks: this.phaseRemainingTicks,
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      activeLanes: this.activeLanes,
      laneWaypoints: this.mapConfig.laneWaypoints,
      beaconId: 0,
      playerHeroId: 0,
      units: this.units,
      projectiles: this.projectiles,
      zones: this.zones,
      economy: this.economy,
      ...(this.liveAltarView ? { altar: this.liveAltarView } : {}),
    };

    const self = this;
    this.ctx = {
      get world(): SimWorldView {
        return self.getReadOnlyWorldView();
      },
      rng: this.rng,
      applyDamage: (req) => this.applyDamage(req),
      applyHeal: (sourceId, targetId, amount) => this.applyHeal(sourceId, targetId, amount),
      applyStatus: (targetId, effect) => this.applyStatus(targetId, effect),
      displaceUnit: (unitId, delta) => this.displaceUnit(unitId, delta),
      spawnProjectile: (spec) => this.spawnProjectile(spec),
      spawnZone: (spec) => this.spawnZone(spec),
      emitEvent: (event) => this.emitEvent(event),
      getUnit: (id) => this.unitById.get(id),
      getUnitsInRadius: (pos, radius, team) => this.getUnitsInRadius(pos, radius, team),
      addGold: (delta, reason) => this.addGold(delta, reason),
    };

    this.bossHost = {
      get tick(): Tick {
        return self.tick;
      },
      rng: this.rng,
      get units(): readonly UnitState[] {
        return self.units;
      },
      laneWaypoints: this.mapConfig.laneWaypoints,
      getUnit: (id) => this.unitById.get(id),
      getHostileUnitsInRadius: (pos, radius, team) =>
        this.getHostileUnitsInRadius(pos, radius, team),
      applyDamage: (req) => this.applyDamage(req),
      applyStatus: (targetId, effect) => this.applyStatus(targetId, effect),
      displaceUnit: (unitId, delta) => this.displaceUnit(unitId, delta),
      spawnZone: (spec) => this.spawnZone(spec),
      spawnBossProjectile: (boss, target, speed, color) => {
        const dx = target.pos.x - boss.pos.x;
        const dy = target.pos.y - boss.pos.y;
        const d = Math.hypot(dx, dy);
        this.spawnProjectile({
          team: 'enemy',
          sourceId: boss.id,
          targetId: target.id,
          pos: cloneVec2(boss.pos),
          vel: {
            x: d > 1e-6 ? (dx / d) * speed : 0,
            y: d > 1e-6 ? (dy / d) * speed : speed,
          },
          speed,
          radius: 8,
          damage: boss.attackDamage,
          damageType: 'magic',
          ttlTicks: 90,
          color,
          sourceKind: 'basic_attack',
        });
      },
      spawnLaneMinion: (lane, archetype, pos, affix) => {
        const clamped = clampToPlayableBounds(pos, 16, this.mode);
        const m = createMinion(
          this.allocateId(),
          'enemy',
          lane,
          archetype,
          clamped,
          this.getWaveScale(),
          affix,
          this.mode,
        );
        this.applyMutatorToSpawnedEnemy(m);
        this.addUnit(m);
      },
      clampPos: (pos, radius) => clampToPlayableBounds(pos, radius, this.mode),
    };

    this.beastHost = {
      get tick(): Tick {
        return self.tick;
      },
      get units(): readonly UnitState[] {
        return self.units;
      },
      getUnit: (id) => this.unitById.get(id),
      getAllyHeroesInRadius: (pos, radius) => {
        const res: UnitState[] = [];
        const rSq = radius * radius;
        for (let i = 0; i < this.units.length; i++) {
          const u = this.units[i];
          if (!u.alive || u.team !== 'ally' || u.kind !== 'hero') {
            continue;
          }
          const dx = u.pos.x - pos.x;
          const dy = u.pos.y - pos.y;
          if (dx * dx + dy * dy <= rSq) {
            res.push(u);
          }
        }
        return res;
      },
      hasRecentHeroDamageCredit: (beastId, heroId, windowTicks) => {
        const hitTick = this.heroDamageCredit.get(beastId)?.get(heroId);
        return hitTick !== undefined && this.tick - hitTick <= windowTicks;
      },
      applyDamage: (req) => this.applyDamage(req),
      applyStatus: (targetId, effect) => this.applyStatus(targetId, effect),
      displaceUnit: (unitId, delta) => this.displaceUnit(unitId, delta),
      spawnZone: (spec) => this.spawnZone(spec),
      cancelWindupZones: (sourceId) => this.cancelUnitWindupZones(sourceId),
      spawnBeastProjectile: (beast, target, speed, color) => {
        const dx = target.pos.x - beast.pos.x;
        const dy = target.pos.y - beast.pos.y;
        const d = Math.hypot(dx, dy);
        this.spawnProjectile({
          team: 'neutral',
          sourceId: beast.id,
          targetId: target.id,
          pos: cloneVec2(beast.pos),
          vel: {
            x: d > 1e-6 ? (dx / d) * speed : 0,
            y: d > 1e-6 ? (dy / d) * speed : speed,
          },
          speed,
          radius: 7,
          damage: beast.attackDamage,
          damageType: 'magic',
          ttlTicks: 90,
          color,
          sourceKind: 'basic_attack',
        });
      },
      clampPos: (pos, radius) => clampToPlayableBounds(pos, radius, this.mode),
    };

    // 1. Spawn Beacon
    const beacon = createBeacon(this.allocateId());
    this.beaconId = beacon.id;
    this.addUnit(beacon);

    // 2. Spawn Towers
    if (this.mode === 'm0_single_lane') {
      const midTower = createTower(this.allocateId(), 'mid', 'outer', M0_TOWER_POS);
      this.addUnit(midTower);
    } else {
      for (const placement of this.mapConfig.towerPlacements) {
        const tower = createTower(
          this.allocateId(),
          placement.lane,
          placement.tier,
          placement.pos,
          'standard_three_lane',
        );
        if (this.mutatorConfig.towerMaxHpMult !== 1) {
          tower.maxHp = Math.max(1, Math.round(tower.maxHp * this.mutatorConfig.towerMaxHpMult));
          tower.hp = tower.maxHp;
        }
        if (this.mutatorConfig.towerAttackSpeedMult !== 1) {
          tower.attackSpeed = Number(
            (tower.attackSpeed * this.mutatorConfig.towerAttackSpeedMult).toFixed(4),
          );
        }
        this.addUnit(tower);
      }
    }

    // 3. Spawn Heroes (first is player hero; any additional heroes are companions)
    const defaultCompanionLanes: readonly LaneId[] =
      this.mapId === 'twin_altar' ? ['left', 'right'] : ['left', 'right', 'mid'];
    const laneCompanionCounts: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
    let playerHeroId: EntityId = 0;

    for (let i = 0; i < this.heroIds.length; i++) {
      const heroId = this.heroIds[i];
      const isPlayer = i === 0;
      const requestedLane = !isPlayer ? options.companionLanes?.[i - 1] : undefined;
      const assignedLane: LaneId = isPlayer
        ? 'mid'
        : this.mode === 'm0_single_lane'
          ? 'mid'
          : requestedLane && this.activeLanes.includes(requestedLane)
            ? requestedLane
            : defaultCompanionLanes[(i - 1) % defaultCompanionLanes.length];

      let spawnPos: Vec2;
      if (isPlayer) {
        spawnPos =
          this.mode === 'standard_three_lane' ? this.mapConfig.heroSpawnPos : HERO_SPAWN_POS;
      } else if (this.mode === 'standard_three_lane') {
        const sameLaneOrder = laneCompanionCounts[assignedLane];
        laneCompanionCounts[assignedLane] += 1;
        const post = this.mapConfig.companionLanePosts[assignedLane];
        const xOffset = sameLaneOrder === 0 ? 0 : sameLaneOrder % 2 === 1 ? 30 : -30;
        spawnPos = clampToPlayableBounds({ x: post.x + xOffset, y: post.y }, 18, this.mode);
      } else {
        spawnPos = clampToPlayableBounds(
          { x: HERO_SPAWN_POS.x + (i % 2 === 1 ? -90 : 90), y: HERO_SPAWN_POS.y + 20 },
          18,
          this.mode,
        );
      }

      const def = this.hooks?.getHeroDefinition?.(heroId);
      const hero = def
        ? createHeroFromDefinition(this.allocateId(), def, spawnPos, isPlayer, assignedLane)
        : createTempVanguardHero(this.allocateId(), spawnPos, heroId);

      if (!isPlayer) {
        hero.isPlayer = false;
        hero.assignedLane = assignedLane;
        hero.lane = assignedLane;
      }

      this.addUnit(hero);
      this.heroMoveDirs.set(hero.id, { x: 0, y: 0 });
      this.heroStatsTelemetry.set(hero.id, {
        kills: 0,
        deaths: 0,
        damageDealt: 0,
        damageTaken: 0,
        healingDone: 0,
        shieldGranted: 0,
      });
      if (isPlayer) {
        playerHeroId = hero.id;
      }
    }

    this.playerHeroId = playerHeroId;
    this.liveWorldView.beaconId = this.beaconId;
    this.liveWorldView.playerHeroId = this.playerHeroId;
  }

  enqueueCommand(cmd: SimCommand): void {
    this.pendingCommands.push(cloneCommand(cmd));
  }

  step(): SimEvent[] {
    this.tick += 1;
    this.tickEvents = [];
    this.waveStartedThisTick = false;

    const commands = this.pendingCommands;
    this.pendingCommands = [];

    if (commands.length > 0) {
      this.replayFrames.push({
        tick: this.tick,
        commands: commands.map(cloneCommand),
      });
    }

    if (this.phase === 'victory' || this.phase === 'defeat') {
      return [];
    }

    // 1. Cooldowns, regen, respawns, and statuses from prior tick
    this.updateUnitTimersAndStatuses();

    // 2. Process queued player/system commands
    for (let i = 0; i < commands.length; i++) {
      this.executeCommand(commands[i]);
    }

    // 3. Invoke hero tick hooks (e.g. passives, companion AI)
    if (this.hooks?.onHeroTick) {
      const heroes = this.heroesScratch;
      heroes.length = 0;
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (u.kind === 'hero') {
          heroes.push(u);
        }
      }
      for (let i = 0; i < heroes.length; i++) {
        const hero = heroes[i];
        this.activeCompanionTickHeroId = hero.isPlayer ? null : hero.id;
        let returned: SimCommand[] | void;
        try {
          returned = this.hooks.onHeroTick(this.ctx, hero);
        } finally {
          this.activeCompanionTickHeroId = null;
        }
        if (returned && returned.length > 0) {
          for (let j = 0; j < returned.length; j++) {
            const cmd = returned[j];
            if (cmd.type === 'move') {
              this.companionHookControlledTick.set(cmd.heroId, this.tick);
            }
            this.executeCommand(cmd);
          }
        }
      }
    }

    // Short-circuit before spawning/combat if Beacon was already destroyed during Steps 1-3
    if (this.isBeaconDead()) {
      this.checkWinLossAndWaveClear();
      this.cleanupDeadMinions();
      return this.tickEvents;
    }

    // 4. Advance prep/wave timers and spawn squads
    this.updatePhaseAndSpawns();

    // 5. Unit movement & combat AI
    this.updateDefaultCompanionAI();
    this.updateHeroes();
    this.updateDoctrineAuras();
    this.updateMinions();
    this.updateBosses();
    this.updateBeasts();
    this.applyGroundUnitSeparation();

    // [R7-BUG-4] Build post-movement spatial hash grid once for towers, linear skillshots, and zones
    this.rebuildMinionTargetGrid();
    this.minionTargetGridActive = true;
    this.targetGridDirty = false;
    this.targetGridMoveSlack = 0;
    try {
      this.updateTowers();

      // 6. Projectiles & zone effects
      this.updateProjectiles();
      this.updateZones();
      this.updateAstralAltar();
    } finally {
      this.minionTargetGridActive = false;
      this.targetGridDirty = false;
      this.targetGridMoveSlack = 0;
    }

    // 7. Win / loss check
    this.checkWinLossAndWaveClear();

    // 8. Prune dead minions to keep active unit list compact
    this.cleanupDeadMinions();

    return this.tickEvents;
  }

  private isBeaconDead(): boolean {
    const beacon = this.unitById.get(this.beaconId);
    return !beacon || !beacon.alive || beacon.hp <= 0;
  }

  /**
   * Zero-clone live read-only view reused across ticks for hot readers (hero hooks,
   * BattleScene renderer, HUD). Consumers MUST NOT mutate returned arrays or unit objects.
   * For isolated snapshots across ticks or replay digests, use `getWorldView()`.
   */
  getReadOnlyWorldView(): SimWorldView {
    this.liveWorldView.tick = this.tick;
    this.liveWorldView.phase = this.phase;
    this.liveWorldView.wave = this.wave;
    this.liveWorldView.phaseRemainingTicks = this.phaseRemainingTicks;
    this.liveWorldView.units = this.units;
    this.liveWorldView.projectiles = this.projectiles;
    this.liveWorldView.zones = this.zones;
    if (this.liveAltarView) {
      this.liveAltarView.active = this.phase === 'wave' && this.wave >= 2;
      this.liveAltarView.control = this.altarControl;
      this.liveAltarView.owner = this.altarOwner;
      this.liveAltarView.contested = this.altarContested;
    }
    if (this.activeDoctrines.length > 0 || this.pendingDoctrineOffer !== null) {
      this.liveDoctrineView.active = this.activeDoctrines;
      this.liveDoctrineView.pendingOffer = this.pendingDoctrineOffer;
      this.liveWorldView.doctrines = this.liveDoctrineView;
    } else if (this.liveWorldView.doctrines !== undefined) {
      delete this.liveWorldView.doctrines;
    }
    return this.liveWorldView;
  }

  getWorldView(): SimWorldView {
    const altar = this.mode === 'standard_three_lane' ? this.mapConfig.altar : null;
    const hasDoctrines = this.activeDoctrines.length > 0 || this.pendingDoctrineOffer !== null;
    return {
      seed: this.rng.seed,
      tick: this.tick,
      phase: this.phase,
      wave: this.wave,
      maxWaves: this.maxWaves,
      phaseRemainingTicks: this.phaseRemainingTicks,
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      activeLanes: [...this.activeLanes],
      laneWaypoints: this.mapConfig.laneWaypoints,
      beaconId: this.beaconId,
      playerHeroId: this.playerHeroId,
      units: this.units.map(cloneUnit),
      projectiles: this.projectiles.map(cloneProjectile),
      zones: this.zones.map(cloneZone),
      economy: { ...this.economy },
      ...(altar
        ? {
            altar: {
              pos: { x: altar.pos.x, y: altar.pos.y },
              radius: altar.radius,
              active: this.phase === 'wave' && this.wave >= 2,
              control: this.altarControl,
              owner: this.altarOwner,
              contested: this.altarContested,
            },
          }
        : {}),
      ...(hasDoctrines
        ? {
            doctrines: {
              active: [...this.activeDoctrines],
              pendingOffer: this.pendingDoctrineOffer
                ? {
                    wave: this.pendingDoctrineOffer.wave,
                    options: [...this.pendingDoctrineOffer.options],
                  }
                : null,
            },
          }
        : {}),
    };
  }

  getDoctrineView(): SimDoctrineStateView {
    return {
      active: [...this.activeDoctrines],
      pendingOffer: this.pendingDoctrineOffer
        ? {
            wave: this.pendingDoctrineOffer.wave,
            options: [...this.pendingDoctrineOffer.options],
          }
        : null,
    };
  }

  private hasDoctrine(id: BattlefieldDoctrineId): boolean {
    return this.activeDoctrineSet.has(id);
  }

  getReplayLog(): ReplayLog {
    return {
      seed: this.rng.seed,
      mode: this.mode,
      heroIds: [...this.heroIds],
      ...(this.initialCompanionLanes
        ? { companionLanes: [...this.initialCompanionLanes] }
        : {}),
      ...(this.difficulty !== DEFAULT_DIFFICULTY ? { difficulty: this.difficulty } : {}),
      ...(this.mapId !== DEFAULT_MAP_ID ? { mapId: this.mapId } : {}),
      ...(this.mutator !== DEFAULT_MUTATOR ? { mutator: this.mutator } : {}),
      frames: this.replayFrames.map((frame) => ({
        tick: frame.tick,
        commands: frame.commands.map(cloneCommand),
      })),
    };
  }

  getMapId(): BattlefieldMapId {
    return this.mapId;
  }

  getUpcomingWaveIntel(): UpcomingWaveIntel | null {
    if (this.phase !== 'prep') {
      return null;
    }
    return buildUpcomingWaveIntel({
      wave: this.wave,
      maxWaves: this.maxWaves,
      mapId: this.mapId,
      mode: this.mode,
      seed: this.rng.seed,
      laneRotationOffset: this.waveLaneOffset,
      woodlandLairs: this.mapConfig.woodlandLairs,
    });
  }

  /**
   * Zero-clone live read-only altar telemetry reused across frames for 60Hz HUD/renderer readers.
   * For isolated snapshots across ticks, use `getAltarView()`.
   */
  getReadOnlyAltarView(): AstralAltarView | null {
    const live = this.liveFullAltarView;
    if (!live) {
      return null;
    }
    live.active = this.phase === 'wave' && this.wave >= 2;
    live.control = this.altarControl;
    live.owner = this.altarOwner;
    live.contested = this.altarContested;
    live.buffRemainingTicks = this.altarBuffRemainingTicks;
    live.buffTotalTicks = this.altarBuffTotalTicks;
    live.allyHeroesInside = this.altarAllyHeroesInside;
    live.enemiesInside = this.altarEnemiesInside;
    live.allyCaptures = this.altarAllyCaptures;
    live.enemyCaptures = this.altarEnemyCaptures;
    return live;
  }

  getAltarView(): AstralAltarView | null {
    const altar = this.mapConfig.altar;
    if (!altar || this.mode !== 'standard_three_lane') {
      return null;
    }
    return {
      pos: this.liveAltarView ? this.liveAltarView.pos : { x: altar.pos.x, y: altar.pos.y },
      radius: altar.radius,
      active: this.phase === 'wave' && this.wave >= 2,
      control: this.altarControl,
      owner: this.altarOwner,
      contested: this.altarContested,
      buffRemainingTicks: this.altarBuffRemainingTicks,
      buffTotalTicks: this.altarBuffTotalTicks,
      allyHeroesInside: this.altarAllyHeroesInside,
      enemiesInside: this.altarEnemiesInside,
      allyCaptures: this.altarAllyCaptures,
      enemyCaptures: this.altarEnemyCaptures,
    };
  }

  /**
   * Read-only query returning the hero's currently locked basic-attack target ID when that
   * target is alive, hostile, and (for woodland beasts) non-returning and affectable.
   * Mirrors `acquireHeroAttackTarget` eligibility without mutating `heroBasicTargets`.
   */
  getHeroBasicTargetId(heroId: EntityId): EntityId | null {
    const hero = this.unitById.get(heroId);
    if (!hero || hero.kind !== 'hero' || !hero.alive) {
      return null;
    }
    const targetId = this.heroBasicTargets.get(heroId);
    if (targetId === undefined) {
      return null;
    }
    const target = this.unitById.get(targetId);
    if (!target || !target.alive || !isHostile(hero.team, target.team)) {
      return null;
    }
    if (target.kind === 'beast') {
      if (this.beastStates.get(target.id)?.returning) {
        return null;
      }
      if (!this.canHostileAffectBeast(target, hero, hero.pos, false)) {
        return null;
      }
    }
    return target.id;
  }

  private ensureWaveTelemetry(wave: number) {
    let entry = this.waveTelemetryByWave.get(wave);
    if (!entry) {
      const beacon = this.unitById.get(this.beaconId);
      const curBeaconHp = beacon ? Math.max(0, beacon.hp) : 2500;
      const minInner: Record<LaneId, number> = { left: 100, mid: 100, right: 100 };
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (u.kind === 'tower' && u.team === 'ally' && u.lane && u.towerTier === 'inner') {
          minInner[u.lane] = u.alive && u.maxHp > 0 ? Math.max(0, (u.hp / u.maxHp) * 100) : 0;
        }
      }
      entry = {
        wave,
        isBossWave: false,
        bossName: null,
        bossSlain: false,
        crownShattered: false,
        beastSlain: false,
        towerDamageByLane: { left: 0, mid: 0, right: 0 },
        towersLostByLane: { left: 0, mid: 0, right: 0 },
        beaconDamageByLane: { left: 0, mid: 0, right: 0 },
        totalBeaconDamage: 0,
        minBeaconHpAfterWave: curBeaconHp,
        minInnerHpPctByLane: minInner,
        heroDeaths: 0,
        playerDeaths: 0,
      };
      this.waveTelemetryByWave.set(wave, entry);
    }
    return entry;
  }

  getMatchSummary(): MatchSummaryReport {
    const beacon = this.unitById.get(this.beaconId);
    const beaconHp = beacon ? Math.max(0, beacon.hp) : 0;
    const beaconMaxHp = beacon ? Math.max(1, beacon.maxHp) : 2500;

    // Collect heroes in deployment order (player first, then companions)
    const heroUnits: UnitState[] = [];
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (u.kind === 'hero' && u.team === 'ally') {
        heroUnits.push(u);
      }
    }
    heroUnits.sort((a, b) => (a.isPlayer === b.isPlayer ? a.id - b.id : a.isPlayer ? -1 : 1));

    // Map each lane to its assigned defender (companions first; remaining open lane to player main)
    const defenderByLane: Partial<Record<LaneId, string>> = {};
    const playerHero = heroUnits.find((h) => h.isPlayer) ?? null;
    for (let i = 0; i < heroUnits.length; i++) {
      const h = heroUnits[i];
      if (!h.isPlayer && h.assignedLane && !defenderByLane[h.assignedLane]) {
        defenderByLane[h.assignedLane] = h.name;
      }
    }
    if (playerHero) {
      let playerLane: LaneId | null = null;
      for (let i = 0; i < this.activeLanes.length; i++) {
        const lane = this.activeLanes[i];
        if (!defenderByLane[lane]) {
          playerLane = lane;
          break;
        }
      }
      const resolvedPlayerLane = playerLane ?? playerHero.assignedLane ?? 'mid';
      if (!defenderByLane[resolvedPlayerLane]) {
        defenderByLane[resolvedPlayerLane] = playerHero.name;
      }
    }

    const lanes = this.activeLanes.map((lane) => {
      const lt = this.laneTelemetry[lane];
      const tiers: TowerTierSummary[] = [];
      let towersAlive = 0;
      let towersTotal = 0;
      for (let t = 0; t < ALL_TOWER_TIERS.length; t++) {
        const tier = ALL_TOWER_TIERS[t];
        const tower = this.units.find(
          (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === lane && u.towerTier === tier,
        );
        if (!tower) {
          continue;
        }
        towersTotal += 1;
        if (tower.alive) {
          towersAlive += 1;
        }
        const hpPct =
          tower.alive && tower.maxHp > 0
            ? Math.max(1, Math.min(100, Math.round((tower.hp / tower.maxHp) * 100)))
            : 0;
        const rawTowerLevel = tower.towerLevel;
        const towerLevel =
          tower.alive && typeof rawTowerLevel === 'number' && Number.isFinite(rawTowerLevel)
            ? Math.max(1, Math.min(3, Math.floor(rawTowerLevel)))
            : 1;
        tiers.push({
          tier,
          alive: tower.alive,
          hpPct,
          towerLevel,
          lostWave: lt.tiers[tier].lostWave,
          rebuiltCount: lt.tiers[tier].rebuiltCount,
        });
      }
      return {
        lane,
        defenderHeroName: defenderByLane[lane] ?? null,
        towersAlive,
        towersTotal,
        tiers,
        towerDamageTaken: Math.round(lt.towerDamageTaken),
        towersLost: lt.towersLost,
        towersRebuilt: lt.towersRebuilt,
        beaconDamageTaken: Math.round(lt.beaconDamageTaken),
        firstInnerFallWave: lt.firstInnerFallWave,
        minInnerTowerHpPct: Math.round(lt.minInnerTowerHpPct),
      };
    });

    const heroes = heroUnits.map((h) => {
      const stats = this.heroStatsTelemetry.get(h.id);
      let heroLane: LaneId = h.assignedLane ?? h.lane ?? 'mid';
      if (h.isPlayer) {
        const openLane = ALL_SUMMARY_LANES.find((l) => defenderByLane[l] === h.name);
        if (openLane) {
          heroLane = openLane;
        }
      }
      return {
        entityId: h.id,
        heroId: h.heroId ?? 'temp_vanguard',
        name: h.name,
        isPlayer: Boolean(h.isPlayer),
        assignedLane: heroLane,
        level: h.level ?? 1,
        kills: stats?.kills ?? 0,
        deaths: stats?.deaths ?? 0,
        damageDealt: Math.round(stats?.damageDealt ?? 0),
        damageTaken: Math.round(stats?.damageTaken ?? 0),
        healingDone: Math.round(stats?.healingDone ?? 0),
        shieldGranted: Math.round(stats?.shieldGranted ?? 0),
      };
    });

    const waves: WaveMatchSample[] = [...this.waveTelemetryByWave.values()]
      .sort((a, b) => a.wave - b.wave)
      .map((w) => ({
        wave: w.wave,
        isBossWave: w.isBossWave,
        bossName: w.bossName,
        bossSlain: w.bossSlain,
        crownShattered: w.crownShattered,
        beastSlain: w.beastSlain,
        towerDamageByLane: { ...w.towerDamageByLane },
        towersLostByLane: { ...w.towersLostByLane },
        beaconDamageByLane: { ...w.beaconDamageByLane },
        totalBeaconDamage: w.totalBeaconDamage,
        minBeaconHpAfterWave: w.minBeaconHpAfterWave,
        minInnerHpPctByLane: { ...w.minInnerHpPctByLane },
        heroDeaths: w.heroDeaths,
        playerDeaths: w.playerDeaths,
      }));

    return buildMatchSummaryReport({
      mode: this.mode,
      mapId: this.mapId,
      difficulty: this.difficulty,
      victory: this.phase === 'victory',
      wave: this.wave,
      maxWaves: this.maxWaves,
      durationSec: this.tick / SIM_TICK_RATE,
      seed: this.rng.seed,
      kills: this.economy.kills,
      lastHits: this.economy.lastHits,
      totalGold: this.economy.totalEarned,
      beaconHp,
      beaconMaxHp,
      bossesSlain: this.matchBossesSlain,
      beastsSlain: this.matchBeastsSlain,
      altarAllyCaptures: this.altarAllyCaptures,
      altarEnemyCaptures: this.altarEnemyCaptures,
      fatalWave: this.fatalWave,
      fatalLane: this.fatalLane,
      fatalAttackerName: this.fatalAttackerName,
      lanes,
      heroes,
      waves,
    });
  }

  private allocateId(): EntityId {
    return this.nextEntityId++;
  }

  private addUnit(unit: UnitState): void {
    this.units.push(unit);
    this.unitById.set(unit.id, unit);
    if (this.minionTargetGridActive && unit.alive) {
      this.insertUnitIntoTargetGrid(unit);
    }
  }

  private emitEvent(event: SimEvent): void {
    this.tickEvents.push(event);
    if (
      event.type === 'skill_cast' &&
      event.slot === 'R' &&
      this.hasDoctrine('ult_aftershock')
    ) {
      const caster = this.unitById.get(event.heroId);
      if (caster && caster.kind === 'hero' && caster.team === 'ally') {
        this.triggerUltAftershock();
      }
    }
  }

  private addGold(delta: number, reason: string): void {
    if (!Number.isFinite(delta) || delta === 0) {
      return;
    }
    const prev = this.economy.gold;
    this.economy.gold = Math.max(0, prev + delta);
    const actualDelta = this.economy.gold - prev;
    if (actualDelta > 0 && reason !== 'sell_item' && !reason.startsWith('sell_item:')) {
      this.economy.totalEarned += actualDelta;
    }
    this.emitEvent({
      type: 'gold_change',
      tick: this.tick,
      delta: actualDelta,
      total: this.economy.gold,
      reason,
    });
  }

  private ensureActiveTargetGrid(): boolean {
    if (!this.minionTargetGridActive) {
      return false;
    }
    if (this.targetGridDirty) {
      this.rebuildMinionTargetGrid();
      this.targetGridDirty = false;
    }
    return true;
  }

  private forEachGridMobileInAabb(
    grid: readonly UnitState[][],
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    pad: number,
    visitor: (u: UnitState) => void,
  ): void {
    const rawMinCx = Math.floor((minX - pad) / TARGET_GRID_CELL_SIZE);
    const rawMaxCx = Math.floor((maxX + pad) / TARGET_GRID_CELL_SIZE);
    const rawMinCy = Math.floor((minY - pad) / TARGET_GRID_CELL_SIZE);
    const rawMaxCy = Math.floor((maxY + pad) / TARGET_GRID_CELL_SIZE);
    const minCx = rawMinCx >= 0 ? (rawMinCx < TARGET_GRID_COLS ? rawMinCx : TARGET_GRID_COLS - 1) : 0;
    const maxCx = rawMaxCx >= 0 ? (rawMaxCx < TARGET_GRID_COLS ? rawMaxCx : TARGET_GRID_COLS - 1) : 0;
    const minCy = rawMinCy >= 0 ? (rawMinCy < TARGET_GRID_ROWS ? rawMinCy : TARGET_GRID_ROWS - 1) : 0;
    const maxCy = rawMaxCy >= 0 ? (rawMaxCy < TARGET_GRID_ROWS ? rawMaxCy : TARGET_GRID_ROWS - 1) : 0;

    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOffset = cy * TARGET_GRID_COLS;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = grid[rowOffset + cx];
        for (let b = 0; b < bucket.length; b++) {
          const u = bucket[b];
          if (u.alive) {
            visitor(u);
          }
        }
      }
    }
  }

  private forEachHostileInAabb(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    attackerTeam: Team,
    padUnitRadius: boolean,
    visitor: (u: UnitState) => void,
  ): void {
    if (!this.ensureActiveTargetGrid()) {
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (u.alive && isHostile(attackerTeam, u.team)) {
          visitor(u);
        }
      }
      return;
    }

    if (attackerTeam === 'ally') {
      this.forEachGridMobileInAabb(
        this.enemyMobileGrid,
        minX,
        minY,
        maxX,
        maxY,
        (padUnitRadius ? this.maxEnemyMobileRadius : 0) + this.targetGridMoveSlack,
        visitor,
      );
      for (let i = 0; i < this.enemyStructuresScratch.length; i++) {
        const u = this.enemyStructuresScratch[i];
        if (u.alive) visitor(u);
      }
      for (let i = 0; i < this.neutralUnitsScratch.length; i++) {
        const u = this.neutralUnitsScratch[i];
        if (u.alive) visitor(u);
      }
    } else {
      // Both 'enemy' and 'neutral' are hostile solely to 'ally' (see isHostile)
      this.forEachGridMobileInAabb(
        this.allyMobileGrid,
        minX,
        minY,
        maxX,
        maxY,
        (padUnitRadius ? this.maxAllyMobileRadius : 0) + this.targetGridMoveSlack,
        visitor,
      );
      for (let i = 0; i < this.allyStructuresScratch.length; i++) {
        const u = this.allyStructuresScratch[i];
        if (u.alive) visitor(u);
      }
    }
  }

  private getUnitsInRadius(pos: Vec2, radius: number, team?: Team): UnitState[] {
    if (
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(radius) ||
      radius < 0
    ) {
      return [];
    }
    const result: UnitState[] = [];
    const rSq = radius * radius;
    const ox = pos.x;
    const oy = pos.y;
    const companionHeroId = this.activeCompanionTickHeroId;
    const checkUnit = (unit: UnitState): void => {
      if (!unit.alive) {
        return;
      }
      if (team !== undefined && unit.team !== team) {
        return;
      }
      // Keep lane companions from spontaneously wandering into unprovoked woodland beast camps.
      if (
        companionHeroId !== null &&
        unit.kind === 'beast' &&
        !this.beastStates.get(unit.id)?.engaged
      ) {
        return;
      }
      const dx = unit.pos.x - ox;
      const dy = unit.pos.y - oy;
      if (dx > radius || dx < -radius || dy > radius || dy < -radius) {
        return;
      }
      if (dx * dx + dy * dy <= rSq) {
        result.push(unit);
      }
    };

    if (this.ensureActiveTargetGrid()) {
      const minX = ox - radius;
      const maxX = ox + radius;
      const minY = oy - radius;
      const maxY = oy + radius;
      if (team === undefined || team === 'ally') {
        this.forEachGridMobileInAabb(
          this.allyMobileGrid,
          minX,
          minY,
          maxX,
          maxY,
          this.targetGridMoveSlack,
          checkUnit,
        );
        for (let i = 0; i < this.allyStructuresScratch.length; i++) {
          checkUnit(this.allyStructuresScratch[i]);
        }
      }
      if (team === undefined || team === 'enemy') {
        this.forEachGridMobileInAabb(
          this.enemyMobileGrid,
          minX,
          minY,
          maxX,
          maxY,
          this.targetGridMoveSlack,
          checkUnit,
        );
        for (let i = 0; i < this.enemyStructuresScratch.length; i++) {
          checkUnit(this.enemyStructuresScratch[i]);
        }
      }
      if (team === undefined || team === 'neutral') {
        for (let i = 0; i < this.neutralUnitsScratch.length; i++) {
          checkUnit(this.neutralUnitsScratch[i]);
        }
      }
      if (result.length > 1) {
        result.sort((a, b) => a.id - b.id);
      }
      return result;
    }

    for (let i = 0; i < this.units.length; i++) {
      checkUnit(this.units[i]);
    }
    return result;
  }

  private getHostileUnitsInRadius(pos: Vec2, radius: number, attackerTeam: Team): UnitState[] {
    const result: UnitState[] = [];
    this.fillHostileUnitsInRadius(pos, radius, attackerTeam, result);
    return result;
  }

  private fillHostileUnitsInRadius(
    pos: Vec2,
    radius: number,
    attackerTeam: Team,
    out: UnitState[],
  ): void {
    out.length = 0;
    if (
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(radius) ||
      radius < 0
    ) {
      return;
    }
    const rSq = radius * radius;
    const ox = pos.x;
    const oy = pos.y;
    const useGrid = this.ensureActiveTargetGrid();
    const visit = (unit: UnitState): void => {
      const dx = unit.pos.x - ox;
      const dy = unit.pos.y - oy;
      if (dx > radius || dx < -radius || dy > radius || dy < -radius) {
        return;
      }
      if (dx * dx + dy * dy <= rSq) {
        out.push(unit);
      }
    };
    if (useGrid) {
      this.forEachHostileInAabb(
        ox - radius,
        oy - radius,
        ox + radius,
        oy + radius,
        attackerTeam,
        false,
        visit,
      );
      if (out.length > 1) {
        out.sort((a, b) => a.id - b.id);
      }
      return;
    }
    for (let i = 0; i < this.units.length; i++) {
      const unit = this.units[i];
      if (!unit.alive || !isHostile(attackerTeam, unit.team)) {
        continue;
      }
      visit(unit);
    }
  }

  private applyHeal(sourceId: EntityId, targetId: EntityId, amount: number): number {
    const target = this.unitById.get(targetId);
    if (!target || !target.alive || target.hp <= 0 || !Number.isFinite(amount) || amount <= 0) {
      return 0;
    }
    const missing = target.maxHp - target.hp;
    if (missing <= 0) {
      return 0;
    }
    const healed = Math.min(missing, amount);
    target.hp += healed;
    if (target.team === 'ally' && healed > 0) {
      const healerStats = this.heroStatsTelemetry.get(sourceId);
      if (healerStats) {
        healerStats.healingDone += healed;
      }
    }
    this.emitEvent({
      type: 'heal',
      tick: this.tick,
      sourceId,
      targetId,
      amount: healed,
      pos: cloneVec2(target.pos),
    });
    return healed;
  }

  private canHostileAffectBeast(
    beast: UnitState,
    source: UnitState | undefined,
    originPos: Vec2 | undefined,
    engageOnSuccess: boolean,
  ): boolean {
    const beastState = this.beastStates.get(beast.id);
    if (!beastState) {
      return true;
    }
    if (beastState.returning) {
      return false;
    }
    if (!beastState.engaged) {
      if (source?.kind !== 'hero' || source.team !== 'ally') {
        return false;
      }
      const selfDx = beast.pos.x - beastState.lairPos.x;
      const selfDy = beast.pos.y - beastState.lairPos.y;
      if (selfDx * selfDx + selfDy * selfDy > BEAST_LEASH_SELF_RADIUS * BEAST_LEASH_SELF_RADIUS) {
        return false;
      }
      const attackerPos = source.pos ?? originPos;
      let attackerInLeash = false;
      if (attackerPos && Number.isFinite(attackerPos.x) && Number.isFinite(attackerPos.y)) {
        const adx = attackerPos.x - beastState.lairPos.x;
        const ady = attackerPos.y - beastState.lairPos.y;
        attackerInLeash =
          adx * adx + ady * ady <= BEAST_LEASH_ATTACKER_RADIUS * BEAST_LEASH_ATTACKER_RADIUS;
      }
      if (!attackerInLeash) {
        let allyInClearing = false;
        const proxSq = BEAST_LEASH_PROXIMITY_RADIUS * BEAST_LEASH_PROXIMITY_RADIUS;
        for (let i = 0; i < this.units.length; i++) {
          const u = this.units[i];
          if (u.alive && u.kind === 'hero' && u.team === 'ally') {
            const hdx = u.pos.x - beastState.lairPos.x;
            const hdy = u.pos.y - beastState.lairPos.y;
            if (hdx * hdx + hdy * hdy <= proxSq) {
              allyInClearing = true;
              break;
            }
          }
        }
        if (!allyInClearing) {
          return false;
        }
      }
      if (engageOnSuccess) {
        beastState.engaged = true;
      }
    }
    return true;
  }

  private applyStatus(
    targetId: EntityId,
    effect: Omit<StatusEffect, 'id'>,
    minDurationTicks = 1,
  ): StatusEffect | null {
    const target = this.unitById.get(targetId);
    if (
      !target ||
      !target.alive ||
      target.hp <= 0 ||
      !Number.isFinite(effect.remainingTicks) ||
      effect.remainingTicks <= 0 ||
      !Number.isFinite(effect.magnitude)
    ) {
      return null;
    }
    if (effect.kind === 'shield' && effect.magnitude <= 0) {
      return null;
    }

    // Woodland Night Beast leash protection for hostile statuses (blocks out-of-leash debuffs & returning CC)
    if (target.kind === 'beast') {
      const source = effect.sourceId !== undefined ? this.unitById.get(effect.sourceId) : undefined;
      const isBeneficial =
        effect.kind === 'shield' ||
        effect.kind === 'haste' ||
        effect.kind === 'invulnerable' ||
        effect.kind === 'beast_buff';
      const isHostile = source ? source.team !== target.team : !isBeneficial;
      if (isHostile && !this.canHostileAffectBeast(target, source, undefined, false)) {
        return null;
      }
    }

    const rawTenacity = target.tenacity ?? 0;
    const tenacity = Number.isFinite(rawTenacity)
      ? Math.max(0, Math.min(MAX_TENACITY, rawTenacity))
      : 0;
    const durationTicks = CC_STATUS_KINDS.has(effect.kind)
      ? Math.max(minDurationTicks, Math.round(effect.remainingTicks * (1 - tenacity)))
      : Math.max(1, Math.round(effect.remainingTicks));

    const status: StatusEffect = {
      ...effect,
      id: `st_${this.nextStatusSeq++}`,
      remainingTicks: durationTicks,
    };

    if (status.kind === 'burn') {
      const burnSource = this.unitById.get(status.sourceId);
      if (burnSource) {
        this.burnSourceTeam.set(status, burnSource.team);
      }
    }

    target.statuses.push(status);
    if (status.kind === 'shield') {
      recomputeUnitShield(target);
      if (target.team === 'ally' && status.sourceId !== undefined && status.magnitude > 0) {
        const shielderStats = this.heroStatsTelemetry.get(status.sourceId);
        if (shielderStats) {
          shielderStats.shieldGranted += status.magnitude;
        }
      }
    }

    this.emitEvent({
      type: 'status_applied',
      tick: this.tick,
      targetId,
      kind: status.kind,
      durationTicks,
    });
    return status;
  }

  private ejectUnitFromLivingStructures(
    unit: UnitState,
    structures?: readonly UnitState[],
    skipFriendlyMobileHero = false,
  ): void {
    if (!unit.alive || unit.flying || unit.kind === 'tower' || unit.kind === 'beacon') {
      return;
    }
    const isMobileHero =
      skipFriendlyMobileHero &&
      unit.kind === 'hero' &&
      !hasActiveStatus(unit, 'root') &&
      !hasActiveStatus(unit, 'stun');
    const list = structures ?? this.units;
    for (let s = 0; s < list.length; s++) {
      const st = list[s];
      if (!st.alive || (st.kind !== 'tower' && st.kind !== 'beacon')) {
        continue;
      }
      if (isMobileHero && st.team === unit.team) {
        continue;
      }
      const dx = unit.pos.x - st.pos.x;
      const dy = unit.pos.y - st.pos.y;
      const minR = st.radius;
      const dSq = dx * dx + dy * dy;
      if (dSq < minR * minR) {
        const d = dSq > 1e-8 ? Math.sqrt(dSq) : 0;
        const nx = d > 1e-6 ? dx / d : 0;
        const ny = d > 1e-6 ? dy / d : -1;
        unit.pos.x = st.pos.x + nx * minR;
        unit.pos.y = st.pos.y + ny * minR;
        clampPosInPlace(unit.pos, unit.radius, this.mode);
      }
    }
  }

  private displaceUnit(unitId: EntityId, delta: Vec2): void {
    const unit = this.unitById.get(unitId);
    if (!unit || !unit.alive) {
      return;
    }
    if (unit.kind === 'tower' || unit.kind === 'beacon') {
      return;
    }
    const dx = Number.isFinite(delta.x) ? delta.x : 0;
    const dy = Number.isFinite(delta.y) ? delta.y : 0;
    let nextX = unit.pos.x + dx;
    let nextY = unit.pos.y + dy;
    // Prevent knockback/pull skills from pulling dormant/returning Beasts or dragging engaged Beasts outside leash
    if (unit.kind === 'beast') {
      const beastState = this.beastStates.get(unit.id);
      if (!beastState || !beastState.engaged || beastState.returning) {
        return;
      }
      const ldx = nextX - beastState.lairPos.x;
      const ldy = nextY - beastState.lairPos.y;
      const ld = Math.hypot(ldx, ldy);
      const maxSelf = BEAST_LEASH_SELF_RADIUS - 10;
      if (ld > maxSelf && ld > 1e-4) {
        nextX = beastState.lairPos.x + (ldx / ld) * maxSelf;
        nextY = beastState.lairPos.y + (ldy / ld) * maxSelf;
      }
    }
    unit.pos.x = nextX;
    unit.pos.y = nextY;
    clampPosInPlace(unit.pos, unit.radius, this.mode);
    // [R7-BUG-2] Never leave displaced non-flying minions/bosses or CC'd/hostile units embedded inside living structures
    this.ejectUnitFromLivingStructures(unit, undefined, true);
    if (this.minionTargetGridActive) {
      this.targetGridDirty = true;
    }
  }

  private spawnProjectile(spec: Omit<ProjectileState, 'id'>): EntityId {
    const id = this.allocateId();
    const ttlTicks = Number.isFinite(spec.ttlTicks) ? Math.max(0, Math.floor(spec.ttlTicks)) : 0;
    const speed = Number.isFinite(spec.speed) ? Math.max(0, spec.speed) : 0;
    const radius = Number.isFinite(spec.radius) ? Math.max(0, spec.radius) : 0;
    const velX = Number.isFinite(spec.vel.x) ? spec.vel.x : 0;
    const velY = Number.isFinite(spec.vel.y) ? spec.vel.y : 0;
    const proj: ProjectileState = {
      ...spec,
      id,
      pos: cloneVec2(spec.pos),
      vel: { x: velX, y: velY },
      speed,
      radius,
      ttlTicks,
      hitIds: spec.hitIds ? [...spec.hitIds] : [],
    };
    this.projectiles.push(proj);
    if (proj.targetId !== null) {
      const target = this.unitById.get(proj.targetId);
      if (target) {
        this.projectileLastTargetPos.set(id, cloneVec2(target.pos));
      }
    }
    return id;
  }

  private spawnZone(spec: Omit<ZoneEffectState, 'id'>): EntityId {
    const id = this.allocateId();
    const remainingTicks = Number.isFinite(spec.remainingTicks)
      ? Math.max(0, Math.floor(spec.remainingTicks))
      : 0;
    const totalTicks = Number.isFinite(spec.totalTicks)
      ? Math.max(remainingTicks, Math.floor(spec.totalTicks))
      : remainingTicks;
    const zone: ZoneEffectState = {
      ...spec,
      id,
      pos: cloneVec2(spec.pos),
      remainingTicks,
      totalTicks,
    };
    this.zones.push(zone);
    this.zoneCreatedTick.set(id, this.tick);
    return id;
  }

  private applyDamage(
    req: DamageRequest,
    fallbackSourceTeam?: Team,
    isIndependentFlatProc = false,
  ): number {
    if (!Number.isFinite(req.amount) || req.amount <= 0) {
      return 0;
    }
    const target = this.unitById.get(req.targetId);
    if (!target || !target.alive || target.hp <= 0) {
      return 0;
    }

    const source = this.unitById.get(req.sourceId);
    const armorPen = req.armorPen ?? source?.armorPen ?? 0;
    const magicPen = req.magicPen ?? source?.magicPen ?? 0;

    let incomingAmount = req.amount;
    const directionalOrigin =
      req.originPos && Number.isFinite(req.originPos.x) && Number.isFinite(req.originPos.y)
        ? req.originPos
        : source?.pos;
    if (
      target.minionArchetype === 'shield' &&
      req.sourceId !== target.id &&
      req.damageType !== 'true' &&
      req.sourceKind !== 'dot' &&
      directionalOrigin
    ) {
      const toSrcX = directionalOrigin.x - target.pos.x;
      const toSrcY = directionalOrigin.y - target.pos.y;
      const toSrcLen = Math.hypot(toSrcX, toSrcY);
      if (toSrcLen > 1e-6) {
        const dot =
          (toSrcX / toSrcLen) * Math.cos(target.facing) +
          (toSrcY / toSrcLen) * Math.sin(target.facing);
        if (dot >= SHIELD_FRONT_COS_THRESHOLD) {
          incomingAmount *= 1 - SHIELD_FRONT_REDUCTION;
        }
      }
    }

    const effectiveSourceTeam = source?.team ?? fallbackSourceTeam;
    const effectiveIndependentFlatProc =
      isIndependentFlatProc || req.isIndependentFlatProc === true;
    const isReentrantBonusTrueDmg =
      !effectiveIndependentFlatProc &&
      this.damageHookDepth > 0 &&
      req.damageType === 'true' &&
      req.sourceKind === 'other';

    // Invulnerable units negate all HP/shield damage, but ally heroes still notify
    // onHeroDamageTaken with the post-mitigation blocked amount (e.g. Lanternkeeper R 35% end-heal).
    if (hasActiveStatus(target, 'invulnerable')) {
      if (
        target.kind === 'hero' &&
        this.hooks?.onHeroDamageTaken &&
        this.damageHookDepth < MAX_DAMAGE_HOOK_DEPTH
      ) {
        let invulnIncoming = incomingAmount;
        if (source && hasActiveStatus(source, 'beast_buff')) {
          invulnIncoming *= BEAST_BUFF_DAMAGE_MULT;
        }
        if (this.mutator !== DEFAULT_MUTATOR && !isReentrantBonusTrueDmg) {
          if (effectiveSourceTeam === 'ally' && this.mutatorConfig.allyDamageMult !== 1) {
            invulnIncoming *= this.mutatorConfig.allyDamageMult;
          } else if (effectiveSourceTeam === 'enemy' && this.mutatorConfig.enemyDamageMult !== 1) {
            invulnIncoming *= this.mutatorConfig.enemyDamageMult;
          }
        }
        const invulnBonusDef = this.getDoctrineBonusDefense(target, req.damageType);
        const blockedMitigated = calculateMitigatedDamage(
          invulnIncoming,
          req.damageType,
          target,
          armorPen,
          magicPen,
          true,
          invulnBonusDef,
        );
        if (blockedMitigated > 0) {
          if (target.team === 'ally') {
            const targetStats = this.heroStatsTelemetry.get(target.id);
            if (targetStats) {
              targetStats.damageTaken += blockedMitigated;
            }
          }
          this.damageHookDepth += 1;
          try {
            this.hooks.onHeroDamageTaken(
              this.ctx,
              target,
              source,
              blockedMitigated,
              req.damageType,
            );
          } finally {
            this.damageHookDepth -= 1;
          }
        }
      }
      return 0;
    }

    // Woodland Night Beast leash protection:
    // 1) Returning beasts resetting to their lair ignore damage and never re-aggro mid-reset.
    // 2) Dormant/disengaged beasts negate out-of-leash (>BEAST_LEASH_ATTACKER_RADIUS) ranged poke/DoT
    //    when no ally hero is contesting inside the woodland clearing, preventing oscillation cheese-kills.
    if (target.kind === 'beast' && !this.canHostileAffectBeast(target, source, req.originPos, true)) {
      return 0;
    }

    // Teamwide Woodland Night Beast blessing (+18% outgoing damage for 60s).
    // NOTE: Cross-module invariant — `src/sim/items/passives.ts` (siege_breaker / ambush_edge) and
    // `src/sim/heroes/hooks.ts` (lanternkeeper mark) explicitly divide re-entrant proportional true
    // damage by `beastBuffDivisor = BEAST_BUFF_DAMAGE_MULT` (1.18). Do NOT add `!isReentrantBonusTrueDmg`
    // here unilaterally or those 3 passives will be double-divided (-15.25%) under beast_buff.
    if (source && hasActiveStatus(source, 'beast_buff')) {
      incomingAmount *= BEAST_BUFF_DAMAGE_MULT;
    }

    // Eclipse Sovereign Crown Shatter vulnerability (+25% incoming damage for 2s).
    // Skip re-entrant post-hit `other` true damage inside onHeroDamageDealt because its
    // base `totalDealt` already received the +25% vulnerability multiplier.
    if (target.kind === 'boss' && !isReentrantBonusTrueDmg) {
      const bState = this.bossStates.get(target.id);
      if (bState && this.tick < bState.vulnerableUntilTick) {
        incomingAmount *= 1.25;
      }
    }

    // Phase-3 Spire-Hexer Tower Hex vulnerability (+25% incoming enemy damage for 4s)
    if (
      target.kind === 'tower' &&
      effectiveSourceTeam === 'enemy' &&
      this.tick < (this.towerHexUntilTick.get(target.id) ?? 0)
    ) {
      incomingAmount *= SPIRE_HEX_DAMAGE_AMP;
    }

    // Optional battlefield mutator combat damage modifiers (skip re-entrant post-hit bonus true damage)
    if (this.mutator !== DEFAULT_MUTATOR && !isReentrantBonusTrueDmg) {
      if (effectiveSourceTeam === 'ally' && this.mutatorConfig.allyDamageMult !== 1) {
        incomingAmount *= this.mutatorConfig.allyDamageMult;
      } else if (effectiveSourceTeam === 'enemy' && this.mutatorConfig.enemyDamageMult !== 1) {
        incomingAmount *= this.mutatorConfig.enemyDamageMult;
      }
      if (
        source?.kind === 'tower' &&
        (target.flying || target.minionArchetype === 'siege') &&
        this.mutatorConfig.towerAntiAirSiegeDamageMult !== 1
      ) {
        incomingAmount *= this.mutatorConfig.towerAntiAirSiegeDamageMult;
      }
    }

    // Mid-game doctrine:「星林猎手」+35% ally damage vs Beasts, +15% vs Milestone Bosses
    if (
      !isReentrantBonusTrueDmg &&
      effectiveSourceTeam === 'ally' &&
      this.hasDoctrine('grove_hunter')
    ) {
      if (target.kind === 'beast') {
        incomingAmount *= DOCTRINE_PARAMS.groveBeastDamageMult;
      } else if (target.kind === 'boss') {
        incomingAmount *= DOCTRINE_PARAMS.groveBossDamageMult;
      }
    }

    // Mid-game doctrines:「烽垣共鸣」(+10/+10 in aura) &「随从铁律」(+10/+10 on companions) — flat defense only, zero linear DR
    const bonusDefense = this.getDoctrineBonusDefense(target, req.damageType);

    const mitigated = calculateMitigatedDamage(
      incomingAmount,
      req.damageType,
      target,
      armorPen,
      magicPen,
      false,
      bonusDefense,
    );
    if (mitigated <= 0) {
      return 0;
    }

    // Mid-game doctrine:「破阵余波」+30% damage against enemy shields during 4.5s post-R window
    const shieldDamageMult =
      !isReentrantBonusTrueDmg &&
      effectiveSourceTeam === 'ally' &&
      target.team !== 'ally' &&
      target.shield > 0 &&
      this.tick < this.doctrineUltAftershockUntilTick &&
      this.hasDoctrine('ult_aftershock')
        ? DOCTRINE_PARAMS.ultAftershockShieldDamageMult
        : 1;

    const { hpDamage, shieldAbsorbed } = applyShieldAndHpDamage(target, mitigated, shieldDamageMult);
    const totalDealt = hpDamage + shieldAbsorbed;
    if (totalDealt <= 0) {
      return 0;
    }
    // [R7-BUG-7] Track exact shield depletion caused by damage on Bosses so Step-6 hits
    // on the final valid shield tick grant Crown Shatter / cancel Carapace recoil reliably.
    if (target.kind === 'boss' && shieldAbsorbed > 0 && target.shield <= 1e-6) {
      const bState = this.bossStates.get(target.id);
      if (bState) {
        if (bState.carapaceActive) {
          bState.carapaceShatteredByDamage = true;
        }
        if (bState.aegisActive) {
          bState.aegisShatteredByDamage = true;
          this.ensureWaveTelemetry(this.wave).crownShattered = true;
        }
      }
    }
    const wasFatal = target.hp <= 0;

    // Record passive match telemetry (heroes, towers, beacon, wave crisis metrics)
    if (target.team === 'enemy' || target.kind === 'beast') {
      const attackerStats = this.heroStatsTelemetry.get(req.sourceId);
      if (attackerStats) {
        attackerStats.damageDealt += totalDealt;
      }
    } else if (target.kind === 'hero' && target.team === 'ally') {
      const targetStats = this.heroStatsTelemetry.get(target.id);
      if (targetStats) {
        targetStats.damageTaken += totalDealt;
      }
    } else if (target.kind === 'tower' && target.team === 'ally' && target.lane) {
      const lane = target.lane;
      const lt = this.laneTelemetry[lane];
      lt.towerDamageTaken += totalDealt;
      const wt = this.ensureWaveTelemetry(this.wave);
      wt.towerDamageByLane[lane] += totalDealt;
      if (target.towerTier === 'inner' && target.maxHp > 0) {
        const innerPct = Math.max(0, (Math.max(0, target.hp) / target.maxHp) * 100);
        if (innerPct < lt.minInnerTowerHpPct) {
          lt.minInnerTowerHpPct = innerPct;
        }
        if (innerPct < wt.minInnerHpPctByLane[lane]) {
          wt.minInnerHpPctByLane[lane] = innerPct;
        }
      }
    } else if (target.id === this.beaconId && hpDamage > 0) {
      const attackerLane: LaneId =
        source?.lane ?? inferLaneFromWorldX(directionalOrigin?.x ?? source?.pos.x ?? BEACON_POS.x);
      this.laneTelemetry[attackerLane].beaconDamageTaken += hpDamage;
      const wt = this.ensureWaveTelemetry(this.wave);
      wt.beaconDamageByLane[attackerLane] += hpDamage;
      wt.totalBeaconDamage += hpDamage;
      wt.minBeaconHpAfterWave = Math.min(wt.minBeaconHpAfterWave, Math.max(0, target.hp));
      if (wasFatal && this.fatalWave === null) {
        this.fatalWave = this.wave;
        this.fatalLane = attackerLane;
        this.fatalAttackerName = source?.name ?? '夜潮敌军';
      }
    }

    if (source?.kind === 'hero' && (target.team === 'enemy' || target.kind === 'beast')) {
      let credit = this.heroDamageCredit.get(target.id);
      if (!credit) {
        credit = new Map<EntityId, Tick>();
        this.heroDamageCredit.set(target.id, credit);
      }
      credit.set(source.id, this.tick);
    }

    this.emitEvent({
      type: 'damage',
      tick: this.tick,
      sourceId: req.sourceId,
      targetId: target.id,
      amount: hpDamage,
      damageType: req.damageType,
      blocked: shieldAbsorbed,
      pos: cloneVec2(target.pos),
    });

    const rawLifeSteal = source?.lifeSteal ?? 0;
    const lifeSteal = Number.isFinite(rawLifeSteal) ? Math.max(0, Math.min(1, rawLifeSteal)) : 0;
    if (
      source &&
      source.alive &&
      source.hp > 0 &&
      source.id !== target.id &&
      req.damageType !== 'true' &&
      lifeSteal > 0 &&
      hpDamage > 0
    ) {
      this.applyHeal(source.id, source.id, hpDamage * lifeSteal);
    }

    if (this.damageHookDepth < MAX_DAMAGE_HOOK_DEPTH) {
      this.damageHookDepth += 1;
      try {
        if (source?.kind === 'hero') {
          this.hooks?.onHeroDamageDealt?.(
            this.ctx,
            source,
            target,
            totalDealt,
            req.damageType,
            req.sourceKind,
          );
        }

        if (target.kind === 'hero') {
          this.hooks?.onHeroDamageTaken?.(this.ctx, target, source, totalDealt, req.damageType);
        }

        // Mid-game doctrine:「踏林奔袭」empowered next basic attack / skill deals bonus true damage.
        // Runs strictly AFTER onHeroDamageDealt/onHeroDamageTaken so hero/item passives observe the
        // outer hit's exact shield/HP/status snapshot and target.alive before bonus ambush damage,
        // and avoids wasting the 10s ambush empower on targets already killed by outer procs.
        if (
          this.damageHookDepth === 1 &&
          source?.kind === 'hero' &&
          source.team === 'ally' &&
          (target.team === 'enemy' || target.kind === 'beast') &&
          target.alive &&
          target.hp > 0 &&
          (req.sourceKind === 'basic_attack' || req.sourceKind === 'skill') &&
          this.hasDoctrine('woodland_ambush')
        ) {
          const empUntil = this.doctrineAmbushEmpoweredUntil.get(source.id) ?? -1;
          if (this.tick < empUntil) {
            this.doctrineAmbushEmpoweredUntil.delete(source.id);
            const bonusTrue =
              DOCTRINE_PARAMS.ambushBaseTrueDamage +
              DOCTRINE_PARAMS.ambushPerLevelTrueDamage * (source.level ?? 1);
            this.applyDamage(
              {
                sourceId: source.id,
                targetId: target.id,
                amount: bonusTrue,
                damageType: 'true',
                sourceKind: 'other',
              },
              undefined,
              true,
            );
          }
        }
      } finally {
        this.damageHookDepth -= 1;
      }
    }

    if ((wasFatal || target.hp <= 0) && target.alive) {
      this.handleUnitDeath(target, req.sourceId, source);
    }

    return totalDealt;
  }

  private handleUnitDeath(
    victim: UnitState,
    killerId: EntityId,
    killer: UnitState | undefined,
  ): void {
    const wasSilenced = hasActiveStatus(victim, 'silence');
    victim.hp = 0;
    victim.alive = false;
    victim.vel.x = 0;
    victim.vel.y = 0;
    victim.statuses = [];
    victim.shield = 0;
    for (const tracked of this.zoneSlowStatusByZone.values()) {
      tracked.delete(victim.id);
    }

    if (victim.team === 'enemy' || victim.kind === 'beast') {
      // Cancel active un-detonated windup telegraph zones if a boss or beast is slain mid-cast
      if (victim.kind === 'boss') {
        const bState = this.bossStates.get(victim.id);
        if (bState) {
          bState.pendingTelegraphs.length = 0;
        }
        this.cancelUnitWindupZones(victim.id);
      } else if (victim.kind === 'beast') {
        const beastState = this.beastStates.get(victim.id);
        if (beastState) {
          beastState.lastTargetId = null;
          beastState.pendingTelegraphs.length = 0;
        }
        this.cancelUnitWindupZones(victim.id);
      }

      // Cancel active Spire-Hexer channel cleanly if slain mid-cast (rewarding assassination/snipe)
      const activeHexChannel = this.hexerChannels.get(victim.id);
      if (activeHexChannel) {
        this.hexerChannels.delete(victim.id);
        this.cancelZoneById(activeHexChannel.zoneId);
        this.spawnZone({
          team: 'enemy',
          sourceId: victim.id,
          pos: cloneVec2(victim.pos),
          radius: 46,
          remainingTicks: 22,
          totalTicks: 22,
          color: 0x70e4ff,
          isDangerToPlayer: false,
          label: '蚀塔打断',
        });
      }

      // Cancel active Rift Caller summon channel if slain mid-ritual
      const activeCallerChannel = this.callerChannels.get(victim.id);
      if (activeCallerChannel) {
        this.callerChannels.delete(victim.id);
        this.cancelZoneById(activeCallerChannel.zoneId);
        this.spawnZone({
          team: 'enemy',
          sourceId: victim.id,
          pos: cloneVec2(victim.pos),
          radius: 46,
          remainingTicks: 22,
          totalTicks: 22,
          color: 0x70e4ff,
          isDangerToPlayer: false,
          label: '唤潮打断',
        });
      }

      // Maintain O(1) per-caller live wisp count when a summoned Rift Wisp falls
      const wispOwnerId = this.wispOwnerById.get(victim.id);
      if (wispOwnerId !== undefined) {
        this.wispOwnerById.delete(victim.id);
        const prevCount = this.callerLiveWispCounts.get(wispOwnerId) ?? 0;
        if (prevCount <= 1) {
          this.callerLiveWispCounts.delete(wispOwnerId);
        } else {
          this.callerLiveWispCounts.set(wispOwnerId, prevCount - 1);
        }
      }

      // Bomber death detonation (suppressed by silence or if already detonated via melee attack)
      if (
        victim.minionArchetype === 'bomber' &&
        !wasSilenced &&
        !this.detonatedBomberIds.has(victim.id)
      ) {
        this.detonateBomber(victim);
      }

      // Splitter elite cleaves into agile splitlings on death (suppressed if slain while silenced)
      if (victim.minionArchetype === 'elite' && victim.eliteAffix === 'splitter') {
        if (wasSilenced) {
          this.spawnZone({
            team: 'enemy',
            sourceId: victim.id,
            pos: cloneVec2(victim.pos),
            radius: 46,
            remainingTicks: 16,
            totalTicks: 16,
            color: 0xa68eff,
            isDangerToPlayer: false,
            label: '裂解打断',
          });
        } else {
          const splitCount = Math.max(1, getEliteAffixDefinition('splitter').splitCount ?? 2);
          const waveScale = this.getWaveScale();
          const wasAltarRaider = this.altarRaiderIds.has(victim.id);
          const lane = victim.lane ?? 'mid';
          const wpIdx = victim.waypointIndex ?? 1;
          const laneWaypoints =
            wasAltarRaider && this.mapConfig.altar
              ? this.altarOwner === 'neutral'
                ? this.mapConfig.altar.approachWaypoints
                : this.mapConfig.altar.surgeWaypoints
              : getLaneWaypointsForTeam(lane, 'enemy', this.mapId);
          this.spawnZone({
            team: 'enemy',
            sourceId: victim.id,
            pos: cloneVec2(victim.pos),
            radius: 68,
            remainingTicks: 22,
            totalTicks: 22,
            color: 0xe680ff,
            isDangerToPlayer: false,
            label: '夜隙裂解',
          });
          for (let i = 0; i < splitCount; i++) {
            const frac = splitCount === 1 ? 0 : (i / (splitCount - 1)) * 2 - 1;
            const splitPos = clampToPlayableBounds(
              {
                x: victim.pos.x + frac * 28,
                y: victim.pos.y + (i % 2 === 0 ? -8 : 8),
              },
              10,
              this.mode,
            );
            const splitWpIdx = Math.max(
              wpIdx,
              findInitialWaypointIndex(splitPos, laneWaypoints),
            );
            const splitling = createSplitlingMinion(
              this.allocateId(),
              lane,
              splitPos,
              waveScale,
              splitWpIdx,
            );
            if (wasAltarRaider) {
              splitling.lane = null;
              this.altarRaiderIds.add(splitling.id);
            }
            this.applyMutatorToSpawnedEnemy(splitling);
            this.addUnit(splitling);
            this.applyStatus(splitling.id, {
              kind: 'haste',
              sourceId: victim.id,
              remainingTicks: 2 * SIM_TICK_RATE,
              magnitude: 0.3,
            });
          }
        }
      }

      const credit = this.heroDamageCredit.get(victim.id);
      let hasRecentHeroCredit = false;
      if (credit) {
        for (const hitTick of credit.values()) {
          if (this.tick - hitTick <= ASSIST_WINDOW_TICKS) {
            hasRecentHeroCredit = true;
            break;
          }
        }
      }

      const isUnassistedSuicide = killerId === victim.id && !hasRecentHeroCredit;
      const isLastHitByPlayer =
        !isUnassistedSuicide && killer?.kind === 'hero' && killer.isPlayer === true;
      const baseGold = victim.bountyGold ?? 0;
      const mutatorBaseGold =
        this.mutatorConfig.killBountyMult === 1 || baseGold <= 0
          ? baseGold
          : Math.round(baseGold * this.mutatorConfig.killBountyMult);
      const isHighValueTarget =
        victim.kind === 'boss' ||
        victim.kind === 'beast' ||
        victim.minionArchetype === 'elite' ||
        victim.eliteAffix !== undefined;
      const effectiveBaseGold =
        mutatorBaseGold > 0 && isHighValueTarget && this.hasDoctrine('bounty_warrant')
          ? Math.round(mutatorBaseGold * DOCTRINE_PARAMS.bountyEliteBossMult)
          : mutatorBaseGold;
      const goldAwarded = isUnassistedSuicide
        ? 0
        : isLastHitByPlayer
          ? Math.round(effectiveBaseGold * 1.5)
          : effectiveBaseGold;
      const xpAwarded = isUnassistedSuicide ? 0 : (victim.bountyXp ?? 0);

      if (!isUnassistedSuicide) {
        this.economy.kills += 1;
        if (isLastHitByPlayer) {
          this.economy.lastHits += 1;
        }
        const killerStats = this.heroStatsTelemetry.get(killerId);
        if (killerStats) {
          killerStats.kills += 1;
        }
        if (victim.kind === 'boss') {
          this.matchBossesSlain += 1;
          const wt = this.ensureWaveTelemetry(this.wave);
          wt.bossSlain = true;
          wt.bossName = victim.name;
        } else if (victim.kind === 'beast') {
          this.matchBeastsSlain += 1;
          this.ensureWaveTelemetry(this.wave).beastSlain = true;
        }
      }

      if (goldAwarded > 0) {
        this.addGold(goldAwarded, isLastHitByPlayer ? 'last_hit' : 'kill');
      }

      if (xpAwarded > 0) {
        for (let i = 0; i < this.units.length; i++) {
          const unit = this.units[i];
          if (unit.kind === 'hero' && unit.team === 'ally' && unit.alive) {
            this.grantHeroXp(unit, xpAwarded);
          }
        }
      }

      this.emitEvent({
        type: 'kill',
        tick: this.tick,
        killerId,
        victimId: victim.id,
        victimKind: victim.kind,
        isLastHitByPlayer,
        goldAwarded,
        xpAwarded,
        pos: cloneVec2(victim.pos),
      });

      // Slaying a Woodland Night Beast grants teamwide「星林夜佑」buff to all living ally heroes & towers
      if (victim.kind === 'beast' && !isUnassistedSuicide) {
        const mutatorBeastDurationTicks =
          this.mutatorConfig.beastBuffDurationMult === 1
            ? BEAST_BUFF_DURATION_TICKS
            : Math.round(BEAST_BUFF_DURATION_TICKS * this.mutatorConfig.beastBuffDurationMult);
        const hasGroveHunter = this.hasDoctrine('grove_hunter');
        const beastBuffDurationTicks = hasGroveHunter
          ? Math.round(mutatorBeastDurationTicks * DOCTRINE_PARAMS.groveBeastBuffDurationMult)
          : mutatorBeastDurationTicks;
        this.teamBeastBuffUntilTick = this.tick + beastBuffDurationTicks;
        for (let i = 0; i < this.units.length; i++) {
          const unit = this.units[i];
          if (
            unit.alive &&
            unit.team === 'ally' &&
            (unit.kind === 'hero' || unit.kind === 'tower')
          ) {
            this.applyOrRefreshBeastBuff(unit, beastBuffDurationTicks);
            if (hasGroveHunter && unit.kind === 'tower' && unit.hp < unit.maxHp) {
              this.applyHeal(
                DOCTRINE_SOURCE_GROVE_TOWER_HEAL,
                unit.id,
                DOCTRINE_PARAMS.groveBeastSlainTowerHeal,
              );
            }
          }
        }
        this.emitEvent({
          type: 'beast_slain',
          tick: this.tick,
          buffDurationTicks: beastBuffDurationTicks,
          pos: cloneVec2(victim.pos),
        });
      }

      if (this.hooks?.onHeroKill) {
        if (killer?.kind === 'hero' && killer.alive) {
          this.hooks.onHeroKill(this.ctx, killer, victim, true);
        }
        if (credit) {
          for (const [assistHeroId, hitTick] of credit.entries()) {
            if (assistHeroId === killer?.id) {
              continue;
            }
            if (this.tick - hitTick > ASSIST_WINDOW_TICKS) {
              continue;
            }
            const assistHero = this.unitById.get(assistHeroId);
            if (assistHero && assistHero.kind === 'hero' && assistHero.alive) {
              this.hooks.onHeroKill(this.ctx, assistHero, victim, false);
            }
          }
        }
      }

      this.heroDamageCredit.delete(victim.id);
      return;
    }

    this.heroDamageCredit.delete(victim.id);

    if (victim.kind === 'tower') {
      victim.towerRebuildWavesLeft = 0;
      this.towerHexUntilTick.delete(victim.id);
      for (let z = 0; z < this.zones.length; z++) {
        const zn = this.zones[z];
        if (zn.sourceId === victim.id && zn.label === '塔基蚀弱') {
          zn.remainingTicks = 0;
        }
      }
      for (const [hexerId, ch] of this.hexerChannels.entries()) {
        if (ch.targetTowerId === victim.id) {
          this.cancelZoneById(ch.zoneId);
          this.hexerChannels.delete(hexerId);
          this.hexerCooldownTicks.set(hexerId, 30);
        }
      }
      const fallenLane = victim.lane ?? 'mid';
      const fallenTier = victim.towerTier ?? 'outer';
      const lt = this.laneTelemetry[fallenLane];
      lt.towersLost += 1;
      lt.tiers[fallenTier].lostWave = this.wave;
      const wt = this.ensureWaveTelemetry(this.wave);
      wt.towersLostByLane[fallenLane] += 1;
      if (fallenTier === 'inner') {
        if (lt.firstInnerFallWave === null) {
          lt.firstInnerFallWave = this.wave;
        }
        lt.minInnerTowerHpPct = 0;
        wt.minInnerHpPctByLane[fallenLane] = 0;
      }
      this.emitEvent({
        type: 'tower_destroyed',
        tick: this.tick,
        towerId: victim.id,
        lane: fallenLane,
        tier: fallenTier,
        pos: cloneVec2(victim.pos),
      });
      if (victim.team === 'ally' && this.hasDoctrine('fortify_craft')) {
        this.addGold(DOCTRINE_PARAMS.fortifyTowerSalvageGold, 'doctrine_salvage');
      }
      if (victim.team === 'ally' && this.doctrineResonanceActiveHeroes.size > 0) {
        this.pruneDoctrineResonanceMembership();
      }
    } else if (victim.kind === 'hero') {
      this.doctrineResonanceActiveHeroes.delete(victim.id);
      this.doctrineAmbushEmpoweredUntil.delete(victim.id);
      this.doctrineHeroLastZone.delete(victim.id);
      if (victim.team === 'ally') {
        const heroStats = this.heroStatsTelemetry.get(victim.id);
        if (heroStats) {
          heroStats.deaths += 1;
        }
        const wt = this.ensureWaveTelemetry(this.wave);
        wt.heroDeaths += 1;
        if (victim.isPlayer) {
          wt.playerDeaths += 1;
        }
      }
      victim.respawnTicks = HERO_RESPAWN_TICKS;
      this.heroBasicTargets.delete(victim.id);
      this.heroMoveDirs.set(victim.id, { x: 0, y: 0 });
    }

    this.emitEvent({
      type: 'kill',
      tick: this.tick,
      killerId,
      victimId: victim.id,
      victimKind: victim.kind,
      isLastHitByPlayer: false,
      goldAwarded: 0,
      xpAwarded: 0,
      pos: cloneVec2(victim.pos),
    });
  }

  private grantHeroXp(hero: UnitState, xpGain: number): void {
    if (!Number.isFinite(xpGain) || xpGain <= 0) {
      return;
    }
    const currentLevel = hero.level ?? 1;
    if (currentLevel >= MAX_HERO_LEVEL) {
      hero.xp = 0;
      return;
    }

    hero.level = currentLevel;
    hero.xp = (hero.xp ?? 0) + xpGain;
    hero.xpToNext =
      hero.xpToNext ?? CANONICAL_HERO_XP_TO_NEXT[currentLevel] ?? CANONICAL_HERO_XP_TO_NEXT[1];

    const def = hero.heroId ? this.hooks?.getHeroDefinition?.(hero.heroId) : undefined;

    while (hero.level < MAX_HERO_LEVEL && hero.xp >= hero.xpToNext && hero.xpToNext > 0) {
      hero.xp -= hero.xpToNext;
      hero.level += 1;
      hero.xpToNext = CANONICAL_HERO_XP_TO_NEXT[hero.level] ?? 0;

      const hpGain = def ? def.growth.hpPerLevel : 72;
      const manaGain = def ? def.growth.manaPerLevel : 28;
      const adGain = def ? def.growth.attackDamagePerLevel : 5;
      const apGain =
        def &&
        typeof def.growth.abilityPowerPerLevel === 'number' &&
        Number.isFinite(def.growth.abilityPowerPerLevel)
          ? def.growth.abilityPowerPerLevel
          : 0;
      const hpRegenGain =
        def &&
        typeof def.growth.hpRegenPerLevel === 'number' &&
        Number.isFinite(def.growth.hpRegenPerLevel)
          ? def.growth.hpRegenPerLevel
          : 0;
      const manaRegenGain =
        def &&
        typeof def.growth.manaRegenPerLevel === 'number' &&
        Number.isFinite(def.growth.manaRegenPerLevel)
          ? def.growth.manaRegenPerLevel
          : 0;
      const armorGain = def ? def.growth.armorPerLevel : 3;
      const mrGain = def ? def.growth.magicResistPerLevel : 2;
      const asGain = def ? def.growth.attackSpeedPerLevel : 0.03;

      hero.maxHp += hpGain;
      hero.hp = Math.min(hero.maxHp, hero.hp + hpGain);
      hero.maxMana += manaGain;
      hero.mana = Math.min(hero.maxMana, hero.mana + manaGain);
      hero.attackDamage += adGain;
      if (apGain !== 0) {
        hero.abilityPower += apGain;
      }
      if (hpRegenGain !== 0) {
        hero.hpRegen = (hero.hpRegen ?? 0) + hpRegenGain;
      }
      if (manaRegenGain !== 0) {
        hero.manaRegen = (hero.manaRegen ?? 0) + manaRegenGain;
      }
      hero.armor += armorGain;
      hero.magicResist += mrGain;
      hero.attackSpeed += asGain;

      if (def && hero.skillRanks) {
        const slots: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];
        for (const slot of slots) {
          if (def.skills[slot].unlockLevel <= hero.level && hero.skillRanks[slot] === 0) {
            hero.skillRanks[slot] = 1;
          }
        }
      }

      this.emitEvent({
        type: 'level_up',
        tick: this.tick,
        heroId: hero.id,
        newLevel: hero.level,
      });
    }

    if (hero.level >= MAX_HERO_LEVEL) {
      hero.xp = 0;
    }
  }

  private updateUnitTimersAndStatuses(): void {
    for (let i = 0; i < this.units.length; i++) {
      const unit = this.units[i];
      if (!unit.alive) {
        if (unit.kind === 'hero') {
          if (unit.skillCooldownTicks) {
            if (unit.skillCooldownTicks.Q > 0) unit.skillCooldownTicks.Q -= 1;
            if (unit.skillCooldownTicks.W > 0) unit.skillCooldownTicks.W -= 1;
            if (unit.skillCooldownTicks.E > 0) unit.skillCooldownTicks.E -= 1;
            if (unit.skillCooldownTicks.R > 0) unit.skillCooldownTicks.R -= 1;
          }
          if ((unit.respawnTicks ?? 0) > 0) {
            unit.respawnTicks = (unit.respawnTicks ?? 1) - 1;
            if (unit.respawnTicks <= 0) {
              unit.respawnTicks = 0;
              unit.alive = true;
              unit.hp = unit.maxHp;
              unit.mana = unit.maxMana;
              unit.shield = 0;
              unit.statuses = [];
              unit.vel = { x: 0, y: 0 };
              unit.attackCooldownTicks = 0;
              unit.pos = this.getHeroRespawnPos(unit);
              this.heroMoveDirs.set(unit.id, { x: 0, y: 0 });
              if (unit.team === 'ally') {
                const remainingBeastTicks = this.teamBeastBuffUntilTick - this.tick;
                if (remainingBeastTicks > 0) {
                  this.applyOrRefreshBeastBuff(unit, remainingBeastTicks);
                }
                const remainingAltarTicks = this.altarAllyBuffUntilTick - this.tick;
                if (
                  this.altarOwner === 'ally' &&
                  this.altarBuffRemainingTicks > 0 &&
                  remainingAltarTicks > 0
                ) {
                  this.upsertDoctrineStatus(
                    unit,
                    this.beaconId,
                    'attack_speed_buff',
                    ALTAR_ALLY_AS_BUFF,
                    remainingAltarTicks,
                  );
                  this.upsertDoctrineStatus(
                    unit,
                    this.beaconId,
                    'haste',
                    ALTAR_ALLY_HASTE,
                    remainingAltarTicks,
                  );
                }
                const remainingUltAftershockTicks = this.doctrineUltAftershockUntilTick - this.tick;
                if (this.hasDoctrine('ult_aftershock') && remainingUltAftershockTicks > 0) {
                  this.upsertDoctrineStatus(
                    unit,
                    DOCTRINE_SOURCE_ULT_AS,
                    'attack_speed_buff',
                    DOCTRINE_PARAMS.ultAftershockAsBonus,
                    remainingUltAftershockTicks,
                  );
                }
              }
            }
          }
        }
        continue;
      }

      if (unit.attackCooldownTicks > 0) {
        unit.attackCooldownTicks -= 1;
      }

      if (unit.kind === 'hero') {
        if (unit.skillCooldownTicks) {
          if (unit.skillCooldownTicks.Q > 0) unit.skillCooldownTicks.Q -= 1;
          if (unit.skillCooldownTicks.W > 0) unit.skillCooldownTicks.W -= 1;
          if (unit.skillCooldownTicks.E > 0) unit.skillCooldownTicks.E -= 1;
          if (unit.skillCooldownTicks.R > 0) unit.skillCooldownTicks.R -= 1;
        }
        const hasBeastBuff = hasActiveStatus(unit, 'beast_buff');
        const hpRegenRate = (unit.hpRegen ?? 0) + (hasBeastBuff ? BEAST_BUFF_HP_REGEN_PER_SEC : 0);
        if (hpRegenRate > 0 && unit.hp < unit.maxHp) {
          unit.hp = Math.min(unit.maxHp, unit.hp + hpRegenRate * SIM_DT);
        }
        const manaRegenRate =
          (unit.manaRegen ?? 0) +
          (hasBeastBuff ? BEAST_BUFF_MANA_REGEN_PER_SEC : 0) +
          (this.doctrineResonanceActiveHeroes.has(unit.id)
            ? DOCTRINE_PARAMS.resonanceManaRegenPerSec
            : 0);
        if (manaRegenRate > 0 && unit.mana < unit.maxMana) {
          unit.mana = Math.min(unit.maxMana, unit.mana + manaRegenRate * SIM_DT);
        }
      }

      if (unit.statuses.length > 0) {
        tickUnitStatuses(unit, (sourceId, damage, status) => {
          const fallbackTeam = status ? this.burnSourceTeam.get(status) : undefined;
          this.applyDamage(
            {
              sourceId,
              targetId: unit.id,
              amount: damage,
              damageType: 'magic',
              sourceKind: 'dot',
            },
            fallbackTeam,
          );
        });
      }
    }
  }

  private executeCommand(cmd: SimCommand): void {
    switch (cmd.type) {
      case 'move': {
        const hero = this.unitById.get(cmd.heroId);
        if (!hero || hero.kind !== 'hero') {
          return;
        }
        const len = Math.hypot(cmd.dir.x, cmd.dir.y);
        if (!Number.isFinite(len) || len <= 1e-6) {
          this.heroMoveDirs.set(hero.id, { x: 0, y: 0 });
        } else {
          this.heroMoveDirs.set(hero.id, { x: cmd.dir.x / len, y: cmd.dir.y / len });
        }
        return;
      }

      case 'basic_attack': {
        const hero = this.unitById.get(cmd.heroId);
        if (!hero || hero.kind !== 'hero' || !hero.alive) {
          return;
        }
        if (cmd.targetId !== undefined) {
          const explicit = this.unitById.get(cmd.targetId);
          if (explicit && explicit.alive && isHostile(hero.team, explicit.team)) {
            this.heroBasicTargets.set(hero.id, explicit.id);
            return;
          }
          if (!cmd.targetPos) {
            return;
          }
        }
        const searchOrigin =
          cmd.targetPos && Number.isFinite(cmd.targetPos.x) && Number.isFinite(cmd.targetPos.y)
            ? cmd.targetPos
            : hero.pos;
        const acquired = this.findNearestHostile(
          searchOrigin,
          hero.attackRange + 80,
          hero.team,
        );
        if (acquired) {
          this.heroBasicTargets.set(hero.id, acquired.id);
        }
        return;
      }

      case 'cast_skill': {
        const hero = this.unitById.get(cmd.heroId);
        if (!hero || hero.kind !== 'hero' || !hero.alive) {
          return;
        }
        if (
          hasActiveStatus(hero, 'stun') ||
          hasActiveStatus(hero, 'silence') ||
          this.getActiveHostileTaunter(hero) !== null
        ) {
          return;
        }
        const validTargetPos =
          cmd.targetPos && Number.isFinite(cmd.targetPos.x) && Number.isFinite(cmd.targetPos.y)
            ? cmd.targetPos
            : undefined;
        if (this.hooks?.onHeroSkillCast) {
          const handled = this.hooks.onHeroSkillCast(
            this.ctx,
            hero,
            cmd.slot,
            validTargetPos,
            cmd.targetId,
          );
          if (handled || hero.heroId !== 'temp_vanguard') {
            return;
          }
        }
        this.castTempVanguardSkill(hero, cmd.slot, validTargetPos, cmd.targetId);
        return;
      }

      case 'start_wave_early': {
        if (this.phase === 'prep') {
          this.startWave();
        }
        return;
      }

      case 'repair_tower': {
        const tower = this.unitById.get(cmd.towerId);
        if (
          !tower ||
          tower.kind !== 'tower' ||
          tower.team !== 'ally' ||
          !tower.alive ||
          Math.ceil(tower.hp) >= Math.ceil(tower.maxHp)
        ) {
          return;
        }
        const repairCost = this.getTowerRepairCost();
        if (this.economy.gold < repairCost) {
          return;
        }
        this.addGold(-repairCost, 'repair_tower');
        this.applyHeal(tower.id, tower.id, this.getTowerRepairHeal());
        if (this.hasDoctrine('fortify_craft')) {
          this.upsertDoctrineStatus(
            tower,
            DOCTRINE_SOURCE_FORTIFY_SHIELD,
            'shield',
            DOCTRINE_PARAMS.fortifyRepairShield,
            DOCTRINE_PARAMS.fortifyRepairShieldTicks,
          );
        }
        return;
      }

      case 'upgrade_tower': {
        const tower = this.unitById.get(cmd.towerId);
        if (!tower || tower.kind !== 'tower' || tower.team !== 'ally' || !tower.alive) {
          return;
        }
        const level = tower.towerLevel ?? 1;
        if (level >= 3) {
          return;
        }
        const cost = 120 * level;
        if (this.economy.gold < cost) {
          return;
        }
        this.addGold(-cost, 'upgrade_tower');
        const hpGain =
          this.mutatorConfig.towerMaxHpMult === 1
            ? 300
            : Math.max(1, Math.round(300 * this.mutatorConfig.towerMaxHpMult));
        tower.towerLevel = level + 1;
        tower.maxHp += hpGain;
        tower.hp = Math.min(tower.maxHp, tower.hp + hpGain);
        tower.attackDamage += 15;
        return;
      }

      case 'rebuild_tower': {
        const tower = this.unitById.get(cmd.towerId);
        if (
          !tower ||
          tower.kind !== 'tower' ||
          tower.team !== 'ally' ||
          tower.alive ||
          this.phase !== 'prep' ||
          (tower.towerRebuildWavesLeft ?? 0) > 0
        ) {
          return;
        }
        if (this.economy.gold < TOWER_REBUILD_COST) {
          return;
        }
        this.addGold(-TOWER_REBUILD_COST, 'rebuild_tower');
        tower.towerRebuildWavesLeft = TOWER_REBUILD_WAVES;
        this.emitEvent({
          type: 'tower_rebuild_started',
          tick: this.tick,
          towerId: tower.id,
          lane: tower.lane ?? 'mid',
          tier: tower.towerTier ?? 'outer',
          wavesLeft: TOWER_REBUILD_WAVES,
          cost: TOWER_REBUILD_COST,
          pos: cloneVec2(tower.pos),
        });
        return;
      }

      case 'assign_companion_lane': {
        const hero = this.unitById.get(cmd.heroId);
        if (!hero || hero.kind !== 'hero' || hero.isPlayer) {
          return;
        }
        if (!this.activeLanes.includes(cmd.lane)) {
          return;
        }
        hero.assignedLane = cmd.lane;
        hero.lane = cmd.lane;
        return;
      }

      case 'buy_item': {
        const hero = this.unitById.get(cmd.heroId);
        if (!hero || hero.kind !== 'hero') {
          return;
        }
        const bought = this.hooks?.onBuyItem?.(this.ctx, hero, cmd.itemId) === true;
        if (bought && this.hasDoctrine('quartermaster_rebate')) {
          const itemDef = this.hooks?.getItemDefinition?.(cmd.itemId);
          if (itemDef?.tier === 'completed') {
            this.addGold(DOCTRINE_PARAMS.quartermasterRebateGold, 'doctrine_rebate');
          }
        }
        return;
      }

      case 'sell_item': {
        const hero = this.unitById.get(cmd.heroId);
        if (!hero || hero.kind !== 'hero') {
          return;
        }
        this.hooks?.onSellItem?.(this.ctx, hero, cmd.slotIndex);
        return;
      }

      case 'select_doctrine': {
        if (
          this.mode !== 'standard_three_lane' ||
          this.pendingDoctrineOffer === null ||
          !isBattlefieldDoctrineId(cmd.doctrineId)
        ) {
          return;
        }
        if (
          !this.pendingDoctrineOffer.options.includes(cmd.doctrineId) ||
          this.activeDoctrineSet.has(cmd.doctrineId)
        ) {
          return;
        }
        const offerWave = this.pendingDoctrineOffer.wave;
        this.activeDoctrines.push(cmd.doctrineId);
        this.activeDoctrineSet.add(cmd.doctrineId);
        this.pendingDoctrineOffer = null;
        this.emitEvent({
          type: 'doctrine_selected',
          tick: this.tick,
          wave: offerWave,
          doctrineId: cmd.doctrineId,
        });
        this.updateDoctrineAuras();
        return;
      }
    }
  }

  private resolveTargetPoint(
    hero: UnitState,
    maxRange: number,
    defaultDist: number,
    targetPos?: Vec2,
    targetId?: EntityId,
  ): Vec2 {
    let raw: Vec2;
    if (targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)) {
      raw = targetPos;
    } else if (targetId !== undefined) {
      const target = this.unitById.get(targetId);
      if (target && target.alive) {
        raw = target.pos;
      } else {
        raw = {
          x: hero.pos.x + Math.cos(hero.facing) * defaultDist,
          y: hero.pos.y + Math.sin(hero.facing) * defaultDist,
        };
      }
    } else {
      raw = {
        x: hero.pos.x + Math.cos(hero.facing) * defaultDist,
        y: hero.pos.y + Math.sin(hero.facing) * defaultDist,
      };
    }

    const dx = raw.x - hero.pos.x;
    const dy = raw.y - hero.pos.y;
    const d = Math.hypot(dx, dy);
    if (d > maxRange && d > 1e-6) {
      const scale = maxRange / d;
      return { x: hero.pos.x + dx * scale, y: hero.pos.y + dy * scale };
    }
    return { x: raw.x, y: raw.y };
  }

  private castTempVanguardSkill(
    hero: UnitState,
    slot: SkillSlot,
    targetPos?: Vec2,
    targetId?: EntityId,
  ): void {
    const rank = hero.skillRanks?.[slot] ?? 0;
    if (rank <= 0) {
      return;
    }
    if (!hero.skillCooldownTicks) {
      hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    }
    if (hero.skillCooldownTicks[slot] > 0) {
      return;
    }

    const rawCdr = Number.isFinite(hero.cooldownReduction) ? hero.cooldownReduction! : 0;
    const cdr = Math.max(0, Math.min(MAX_CDR, rawCdr));
    const toCdTicks = (seconds: number): number =>
      Math.max(1, Math.round(seconds * (1 - cdr) * SIM_TICK_RATE));

    switch (slot) {
      case 'Q': {
        const manaCost = 35;
        if (hero.mana < manaCost) return;

        const point = clampToPlayableBounds(
          this.resolveTargetPoint(hero, 320, 140, targetPos, targetId),
          0,
          this.mode,
        );
        hero.mana -= manaCost;
        hero.skillCooldownTicks.Q = toCdTicks(4.5);

        const dx = point.x - hero.pos.x;
        const dy = point.y - hero.pos.y;
        if (Math.hypot(dx, dy) > 1e-6) {
          hero.facing = Math.atan2(dy, dx);
        }

        this.emitEvent({
          type: 'skill_cast',
          tick: this.tick,
          heroId: hero.id,
          slot: 'Q',
          pos: cloneVec2(hero.pos),
          targetPos: cloneVec2(point),
        });

        const damage = 95 + 0.8 * hero.abilityPower;
        const victims = this.getHostileUnitsInRadius(point, 95, hero.team);
        for (let i = 0; i < victims.length; i++) {
          this.applyDamage({
            sourceId: hero.id,
            targetId: victims[i].id,
            amount: damage,
            damageType: 'magic',
            sourceKind: 'skill',
            originPos: point,
          });
        }

        this.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: point,
          radius: 95,
          remainingTicks: 18,
          totalTicks: 18,
          color: 0x4de0d0,
          isDangerToPlayer: false,
          label: '星弧斩',
        });
        return;
      }

      case 'W': {
        const manaCost = 40;
        if (hero.mana < manaCost) return;

        hero.mana -= manaCost;
        hero.skillCooldownTicks.W = toCdTicks(8);

        this.emitEvent({
          type: 'skill_cast',
          tick: this.tick,
          heroId: hero.id,
          slot: 'W',
          pos: cloneVec2(hero.pos),
        });

        this.applyStatus(hero.id, {
          kind: 'shield',
          sourceId: hero.id,
          remainingTicks: 180,
          magnitude: 140,
        });
        this.applyStatus(hero.id, {
          kind: 'haste',
          sourceId: hero.id,
          remainingTicks: 180,
          magnitude: 0.25,
        });
        return;
      }

      case 'E': {
        const manaCost = 35;
        if (hero.mana < manaCost || hasActiveStatus(hero, 'root')) return;

        const targetPoint = this.resolveTargetPoint(hero, 220, 220, targetPos, targetId);
        const delta = {
          x: targetPoint.x - hero.pos.x,
          y: targetPoint.y - hero.pos.y,
        };
        if (Math.hypot(delta.x, delta.y) > 1e-6) {
          hero.facing = Math.atan2(delta.y, delta.x);
        }

        hero.mana -= manaCost;
        hero.skillCooldownTicks.E = toCdTicks(7);

        this.displaceUnit(hero.id, delta);
        const landingPos = cloneVec2(hero.pos);

        this.emitEvent({
          type: 'skill_cast',
          tick: this.tick,
          heroId: hero.id,
          slot: 'E',
          pos: landingPos,
          targetPos: cloneVec2(landingPos),
        });

        const damage = 65 + 0.6 * hero.attackDamage;
        const victims = this.getHostileUnitsInRadius(landingPos, 90, hero.team);
        for (let i = 0; i < victims.length; i++) {
          this.applyDamage({
            sourceId: hero.id,
            targetId: victims[i].id,
            amount: damage,
            damageType: 'physical',
            sourceKind: 'skill',
            originPos: landingPos,
          });
        }

        this.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: landingPos,
          radius: 90,
          remainingTicks: 14,
          totalTicks: 14,
          color: 0xf2b84b,
          isDangerToPlayer: false,
          label: '踏星步',
        });
        return;
      }

      case 'R': {
        const manaCost = 80;
        if (hero.mana < manaCost) return;

        const point = clampToPlayableBounds(
          this.resolveTargetPoint(hero, 420, 240, targetPos, targetId),
          0,
          this.mode,
        );

        hero.mana -= manaCost;
        hero.skillCooldownTicks.R = toCdTicks(18);

        const dx = point.x - hero.pos.x;
        const dy = point.y - hero.pos.y;
        if (Math.hypot(dx, dy) > 1e-6) {
          hero.facing = Math.atan2(dy, dx);
        }

        this.spawnZone({
          team: hero.team,
          sourceId: hero.id,
          pos: point,
          radius: 165,
          remainingTicks: 28,
          totalTicks: 28,
          color: 0xffa630,
          isDangerToPlayer: false,
          label: '炽垣星落',
          detonateDamage: 240 + 1.1 * hero.abilityPower,
          detonateRootTicks: 72,
          damageType: 'magic',
        });

        this.emitEvent({
          type: 'skill_cast',
          tick: this.tick,
          heroId: hero.id,
          slot: 'R',
          pos: cloneVec2(hero.pos),
          targetPos: cloneVec2(point),
        });
        return;
      }
    }
  }

  getDifficulty(): GameDifficulty {
    return this.difficulty;
  }

  getMutator(): BattlefieldMutatorId {
    return this.mutator;
  }

  getTowerRepairCost(): number {
    return this.mutatorConfig.towerRepairCost;
  }

  getTowerRepairHeal(): number {
    return this.mutatorConfig.towerRepairHealMult === 1
      ? TOWER_REPAIR_HEAL
      : Math.round(TOWER_REPAIR_HEAL * this.mutatorConfig.towerRepairHealMult);
  }

  private applyMutatorToSpawnedEnemy(unit: UnitState): void {
    if (this.mutator === DEFAULT_MUTATOR) {
      return;
    }
    if (this.mutatorConfig.enemyMoveSpeedMult !== 1 && unit.moveSpeed > 0) {
      unit.moveSpeed = Math.max(1, Math.round(unit.moveSpeed * this.mutatorConfig.enemyMoveSpeedMult));
    }
    if (unit.flying || unit.minionArchetype === 'siege') {
      if (this.mutatorConfig.airSiegeHpMult !== 1) {
        unit.maxHp = Math.max(1, Math.round(unit.maxHp * this.mutatorConfig.airSiegeHpMult));
        unit.hp = unit.maxHp;
      }
      if (this.mutatorConfig.airSiegeDamageMult !== 1) {
        unit.attackDamage = Math.max(
          1,
          Math.round(unit.attackDamage * this.mutatorConfig.airSiegeDamageMult),
        );
      }
    }
  }

  private getWaveScale(): number {
    if (this.mode === 'm0_single_lane') {
      return 1 + (this.wave - 1) * 0.15;
    }
    const w = this.wave;
    // W1-W4 preserve exact early 3-lane balance & FTUE cadence (1.18 -> 1.405);
    // W5 steps gently to 1.495 so 1st Boss Ironmaw feels stronger than W3-W4;
    // W6-W12 ramp smoothly at +0.060/wave (1.555 -> 1.915) to eliminate W7-W9 & W11-W12 lulls;
    // W13-W14 ease to +0.055/wave (1.970 -> 2.025) as 5-squad waves & W14 secondary Elite debut smoothly;
    // W15-W20 continue evenly (+0.072/wave -> 2.457 at W20) to keep 3-squad win rate inside 30%-40% with zero vertical cliff.
    let baseScale: number;
    if (w <= 4) {
      baseScale = 1.18 + (w - 1) * 0.075;
    } else if (w === 5) {
      baseScale = 1.495;
    } else if (w <= 12) {
      baseScale = 1.555 + (w - 6) * 0.06;
    } else if (w <= 14) {
      baseScale = 1.915 + (w - 12) * 0.055;
    } else {
      baseScale = 2.025 + (w - 14) * 0.072;
    }
    const mapMult = this.mapId === 'twin_altar' ? 0.938 : 1;
    const mult = this.difficultyConfig.enemyScaleMult * mapMult;
    return mult === 1 ? baseScale : baseScale * mult;
  }

  private getEnemySquadIntervalTicks(): number {
    if (this.mode !== 'standard_three_lane') {
      return ENEMY_SQUAD_INTERVAL_TICKS;
    }
    return this.waveTotalSquads >= 5
      ? STANDARD_LATE_ENEMY_SQUAD_INTERVAL_TICKS
      : STANDARD_ENEMY_SQUAD_INTERVAL_TICKS;
  }

  private detonateBomber(bomber: UnitState): void {
    if (this.detonatedBomberIds.has(bomber.id)) {
      return;
    }
    this.detonatedBomberIds.add(bomber.id);

    const blastDamage = BOMBER_BASE_EXPLODE_DAMAGE * this.getWaveScale();
    this.spawnZone({
      team: bomber.team,
      sourceId: bomber.id,
      pos: cloneVec2(bomber.pos),
      radius: BOMBER_EXPLODE_RADIUS,
      remainingTicks: 16,
      totalTicks: 16,
      color: 0xff3b5c,
      isDangerToPlayer: true,
      label: '黯火自爆',
    });

    const victims = this.getHostileUnitsInRadius(
      bomber.pos,
      BOMBER_EXPLODE_RADIUS,
      bomber.team,
    );
    for (let i = 0; i < victims.length; i++) {
      this.applyDamage({
        sourceId: bomber.id,
        targetId: victims[i].id,
        amount: blastDamage,
        damageType: 'magic',
      });
    }
  }

  private startWave(): void {
    this.phase = 'wave';
    this.waveStartedThisTick = true;
    this.ensureWaveTelemetry(this.wave);
    if (this.mapConfig.altar) {
      this.altarControl = 0;
      this.altarOwner = 'neutral';
      this.altarContested = false;
      this.altarBuffRemainingTicks = 0;
      this.altarAllyBuffUntilTick = -1;
      this.altarBuffTotalTicks = 0;
      this.altarSkyLanceCooldownTicks = 0;
      this.altarAllyHeroesInside = 0;
      this.altarEnemiesInside = 0;
    }
    if (this.mode === 'm0_single_lane') {
      this.currentWavePlan = null;
      this.waveTotalSquads = M0_SQUADS_PER_WAVE;
    } else if (this.mapId === 'twin_altar') {
      this.currentWavePlan = createTwinAltarWavePlan(this.wave, this.rng, this.waveLaneOffset);
      this.waveTotalSquads = this.currentWavePlan.totalSquads;
    } else {
      this.currentWavePlan = createStandardWavePlan(this.wave, this.rng, this.waveLaneOffset);
      this.waveTotalSquads = this.currentWavePlan.totalSquads;
    }
    this.waveSquadsSpawned = 0;

    this.spawnAllyWave();
    this.spawnEnemySquad();

    if (this.hasDoctrine('quartermaster_rebate')) {
      for (let i = 0; i < this.units.length; i++) {
        const unit = this.units[i];
        if (unit.alive && unit.kind === 'hero' && unit.team === 'ally' && unit.maxHp > 0) {
          const shieldAmt = Math.round(unit.maxHp * DOCTRINE_PARAMS.quartermasterWaveShieldRatio);
          if (shieldAmt > 0) {
            this.upsertDoctrineStatus(
              unit,
              DOCTRINE_SOURCE_REBATE_SHIELD,
              'shield',
              shieldAmt,
              DOCTRINE_PARAMS.quartermasterWaveShieldTicks,
            );
          }
        }
      }
    }

    this.nextAllyWaveTicks =
      this.mode === 'standard_three_lane'
        ? STANDARD_ALLY_WAVE_INTERVAL_TICKS
        : ALLY_WAVE_INTERVAL_TICKS;
    const enemySquadInterval = this.getEnemySquadIntervalTicks();
    this.nextEnemySquadTicks =
      this.waveSquadsSpawned < this.waveTotalSquads ? enemySquadInterval : 0;
    this.phaseRemainingTicks = this.nextEnemySquadTicks;

    this.emitEvent({
      type: 'phase_change',
      tick: this.tick,
      phase: 'wave',
      wave: this.wave,
    });
    this.hooks?.onWavePhaseChange?.(this.ctx, 'wave', this.wave);
  }

  private spawnAllyWave(): void {
    const allyScale =
      this.mode === 'm0_single_lane'
        ? 1
        : 1 + Math.min(this.wave - 1, 9) * 0.055 + Math.max(0, this.wave - 10) * 0.042;
    const maxAllyPerLane =
      this.mode === 'standard_three_lane'
        ? STANDARD_MAX_ALLY_MINIONS_PER_LANE
        : MAX_ALLY_MINIONS_PER_LANE;
    for (let l = 0; l < this.activeLanes.length; l++) {
      const lane = this.activeLanes[l];
      let livingInLane = 0;
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (u.alive && u.kind === 'minion' && u.team === 'ally' && u.lane === lane) {
          livingInLane += 1;
        }
      }
      if (livingInLane >= maxAllyPerLane) {
        continue;
      }
      const base = this.mapConfig.allyLaneSpawns[lane];

      // 2 melee + 1 ranged per lane in clear staggered rank formation
      for (let i = 0; i < 2; i++) {
        const offsetX = (i === 0 ? -36 : 36) + this.rng.int(-6, 6);
        const offsetY = -16 + this.rng.int(-5, 5);
        const pos = clampToPlayableBounds(
          { x: base.x + offsetX, y: base.y + offsetY },
          13,
          this.mode,
        );
        const allyMelee = createMinion(
          this.allocateId(),
          'ally',
          lane,
          'melee',
          pos,
          allyScale,
          undefined,
          this.mode,
        );
        if (this.mapId !== DEFAULT_MAP_ID) {
          allyMelee.waypointIndex = findInitialWaypointIndex(pos, this.mapConfig.allyWaypoints[lane]);
        }
        this.addUnit(allyMelee);
      }

      const rangedPos = clampToPlayableBounds(
        { x: base.x + this.rng.int(-16, 16), y: base.y + 24 + this.rng.int(-5, 5) },
        11,
        this.mode,
      );
      const allyRanged = createMinion(
        this.allocateId(),
        'ally',
        lane,
        'ranged',
        rangedPos,
        allyScale,
        undefined,
        this.mode,
      );
      if (this.mapId !== DEFAULT_MAP_ID) {
        allyRanged.waypointIndex = findInitialWaypointIndex(
          rangedPos,
          this.mapConfig.allyWaypoints[lane],
        );
      }
      this.addUnit(allyRanged);
    }
  }

  private spawnEnemySquad(): void {
    const squadIndex = this.waveSquadsSpawned;
    this.waveSquadsSpawned += 1;
    const waveScale = this.getWaveScale();

    if (this.mode === 'standard_three_lane' && this.currentWavePlan) {
      const squadMap =
        this.currentWavePlan.squads[
          Math.min(squadIndex, this.currentWavePlan.squads.length - 1)
        ];

      for (let l = 0; l < this.activeLanes.length; l++) {
        const lane = this.activeLanes[l];
        const base = this.mapConfig.enemyLaneSpawns[lane];
        const entries = squadMap[lane];
        // Frontline archetypes (melee/shield/elite/bomber) lead south (larger Y); backline (ranged/siege/healer/flying) follow north
        let frontCount = 0;
        let backCount = 0;
        for (let e = 0; e < entries.length; e++) {
          const entry = entries[e];
          const isBackline =
            entry.archetype === 'ranged' ||
            entry.archetype === 'siege' ||
            entry.archetype === 'healer' ||
            entry.archetype === 'flying';
          for (let c = 0; c < entry.count; c++) {
            const idx = isBackline ? backCount++ : frontCount++;
            const col = idx % 3;
            const row = Math.floor(idx / 3);
            const spreadX = (col - 1) * 40 + this.rng.int(-6, 6);
            const spreadY = isBackline
              ? -12 - row * 30 + this.rng.int(-5, 5)
              : 24 + row * 30 + this.rng.int(-5, 5);

            const pos = clampToPlayableBounds(
              { x: base.x + spreadX, y: base.y + spreadY },
              16,
              this.mode,
            );
            const unit =
              entry.variant === 'spire_hexer'
                ? createSpireHexerMinion(this.allocateId(), lane, pos, waveScale, this.mode)
                : entry.variant === 'rift_caller'
                  ? createRiftCallerMinion(this.allocateId(), lane, pos, waveScale, this.mode)
                  : createMinion(
                      this.allocateId(),
                      'enemy',
                      lane,
                      entry.archetype,
                      pos,
                      waveScale,
                      entry.eliteAffix,
                      this.mode,
                    );
            if (this.mapId !== DEFAULT_MAP_ID) {
              unit.waypointIndex = findInitialWaypointIndex(pos, this.mapConfig.laneWaypoints[lane]);
            }
            this.applyMutatorToSpawnedEnemy(unit);
            this.addUnit(unit);
            if (entry.variant === 'spire_hexer') {
              this.hexerCooldownTicks.set(unit.id, SPIRE_HEX_INITIAL_DELAY_TICKS);
            } else if (entry.variant === 'rift_caller') {
              this.callerCooldownTicks.set(unit.id, RIFT_CALLER_INITIAL_DELAY_TICKS);
            } else if (entry.archetype === 'healer') {
              this.healerCooldownTicks.set(unit.id, Math.round(HEALER_INTERVAL_TICKS * 0.5));
            }
          }
        }
      }

      // Map 2 (twin_altar): spawn central Astral Altar raider squad marching to contest (600, 820)
      const altarSpec = this.mapConfig.altar;
      const raiderEntries = this.currentWavePlan.altarRaiderSquads?.[squadIndex];
      if (altarSpec && raiderEntries && raiderEntries.length > 0) {
        let raiderFront = 0;
        let raiderBack = 0;
        for (let e = 0; e < raiderEntries.length; e++) {
          const entry = raiderEntries[e];
          const isBackline =
            entry.archetype === 'ranged' ||
            entry.archetype === 'siege' ||
            entry.archetype === 'healer' ||
            entry.archetype === 'flying';
          for (let c = 0; c < entry.count; c++) {
            const idx = isBackline ? raiderBack++ : raiderFront++;
            const col = idx % 3;
            const row = Math.floor(idx / 3);
            const spreadX = (col - 1) * 38 + this.rng.int(-6, 6);
            const spreadY = isBackline
              ? -12 - row * 28 + this.rng.int(-5, 5)
              : 24 + row * 28 + this.rng.int(-5, 5);
            const pos = clampToPlayableBounds(
              { x: altarSpec.raiderSpawnPos.x + spreadX, y: altarSpec.raiderSpawnPos.y + spreadY },
              16,
              this.mode,
            );
            const raider = createMinion(
              this.allocateId(),
              'enemy',
              'mid',
              entry.archetype,
              pos,
              waveScale,
              entry.eliteAffix,
              this.mode,
            );
            raider.lane = null;
            raider.waypointIndex = 1;
            this.applyMutatorToSpawnedEnemy(raider);
            this.altarRaiderIds.add(raider.id);
            this.addUnit(raider);
            if (entry.archetype === 'healer') {
              this.healerCooldownTicks.set(raider.id, Math.round(HEALER_INTERVAL_TICKS * 0.5));
            }
          }
        }
      }

      // Milestone waves (5 / 10 / 15 / 20): spawn the canonical Night-Tide Boss on the primary lane on squad 0
      if (squadIndex === 0) {
        const bossDef = getBossForWave(this.wave);
        if (bossDef) {
          const bossLane = this.currentWavePlan.primaryLane;
          const riftBase = this.mapConfig.enemyLaneSpawns[bossLane];
          const bossPos = clampToPlayableBounds(
            { x: riftBase.x, y: riftBase.y + 18 },
            bossDef.radius,
            this.mode,
          );
          const boss = createBoss(this.allocateId(), bossDef, bossLane, bossPos);
          if (this.mapId !== DEFAULT_MAP_ID) {
            boss.waypointIndex = findInitialWaypointIndex(
              bossPos,
              this.mapConfig.laneWaypoints[bossLane],
            );
          }
          const bossMult = this.difficultyConfig.bossStatMult;
          if (bossMult !== 1) {
            boss.maxHp = Math.max(1, Math.round(boss.maxHp * bossMult));
            boss.hp = boss.maxHp;
            boss.attackDamage = Math.max(1, Math.round(boss.attackDamage * bossMult));
          }
          this.applyMutatorToSpawnedEnemy(boss);
          this.addUnit(boss);
          this.bossStates.set(boss.id, createBossRuntimeState(bossDef.id));
          const wt = this.ensureWaveTelemetry(this.wave);
          wt.isBossWave = true;
          wt.bossName = boss.name;
        }

        // Woodland Night Beasts (Waves 6 / 12 / 18): spawn optional neutral boss in west/east woodland lair
        const beastDef = getBeastForWave(this.wave);
        if (beastDef) {
          // Despawn any unslain older Beast cleanly before spawning the new tier
          for (let b = 0; b < this.units.length; b++) {
            const old = this.units[b];
            if (old.alive && old.kind === 'beast') {
              old.alive = false;
              old.hp = 0;
              old.vel = { x: 0, y: 0 };
              old.statuses = [];
              old.shield = 0;
              this.cancelUnitWindupZones(old.id);
              this.beastStates.delete(old.id);
            }
          }
          const lair = pickBeastLair(this.rng.seed, this.wave, this.mapConfig.woodlandLairs);
          const beast = createBeast(this.allocateId(), beastDef, lair.pos);
          if (this.mutatorConfig.beastMaxHpMult !== 1) {
            beast.maxHp = Math.max(1, Math.round(beast.maxHp * this.mutatorConfig.beastMaxHpMult));
            beast.hp = beast.maxHp;
          }
          this.addUnit(beast);
          this.beastStates.set(beast.id, createBeastRuntimeState(beastDef.id, lair));
        }
      }
      return;
    }

    for (let l = 0; l < this.activeLanes.length; l++) {
      const lane = this.activeLanes[l];
      const base = this.mapConfig.enemyLaneSpawns[lane];

      // 3 melee + 1~2 ranged in wider readable formation
      for (let i = 0; i < 3; i++) {
        const spreadX = (i - 1) * 40 + this.rng.int(-8, 8);
        const spreadY = 20 + this.rng.int(-6, 6);
        const pos = clampToPlayableBounds(
          { x: base.x + spreadX, y: base.y + spreadY },
          13,
          this.mode,
        );
        this.addUnit(
          createMinion(this.allocateId(), 'enemy', lane, 'melee', pos, waveScale, undefined, this.mode),
        );
      }

      const rangedCount = this.rng.int(1, 2);
      for (let i = 0; i < rangedCount; i++) {
        const spreadX =
          rangedCount === 1
            ? this.rng.int(-18, 18)
            : (i === 0 ? -32 : 32) + this.rng.int(-6, 6);
        const spreadY = -16 + this.rng.int(-5, 5);
        const pos = clampToPlayableBounds(
          { x: base.x + spreadX, y: base.y + spreadY },
          11,
          this.mode,
        );
        this.addUnit(
          createMinion(this.allocateId(), 'enemy', lane, 'ranged', pos, waveScale, undefined, this.mode),
        );
      }
    }
  }

  private updatePhaseAndSpawns(): void {
    if (this.phase === 'prep') {
      this.phaseRemainingTicks -= 1;
      if (this.phaseRemainingTicks <= 0) {
        this.startWave();
      }
      return;
    }

    if (this.phase !== 'wave' || this.waveStartedThisTick) {
      return;
    }

    const allyWaveInterval =
      this.mode === 'standard_three_lane'
        ? STANDARD_ALLY_WAVE_INTERVAL_TICKS
        : ALLY_WAVE_INTERVAL_TICKS;
    const enemySquadInterval = this.getEnemySquadIntervalTicks();

    this.nextAllyWaveTicks -= 1;
    if (this.nextAllyWaveTicks <= 0) {
      this.spawnAllyWave();
      this.nextAllyWaveTicks = allyWaveInterval;
    }

    if (this.waveSquadsSpawned < this.waveTotalSquads) {
      this.nextEnemySquadTicks -= 1;
      if (this.nextEnemySquadTicks <= 0) {
        this.spawnEnemySquad();
        this.nextEnemySquadTicks =
          this.waveSquadsSpawned < this.waveTotalSquads ? enemySquadInterval : 0;
      }
      this.phaseRemainingTicks = this.nextEnemySquadTicks;
    } else {
      this.phaseRemainingTicks = 0;
    }
  }

  private findNearestHostile(origin: Vec2, maxDist: number, team: Team): UnitState | null {
    let best: UnitState | null = null;
    let bestDist = maxDist;
    let bestDistSq = maxDist * maxDist;
    const ox = origin.x;
    const oy = origin.y;

    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive || !isHostile(team, u.team)) {
        continue;
      }
      const dx = u.pos.x - ox;
      const dy = u.pos.y - oy;
      if (dx > bestDist || dx < -bestDist || dy > bestDist || dy < -bestDist) {
        continue;
      }
      const dSq = dx * dx + dy * dy;
      if (dSq > bestDistSq) {
        continue;
      }
      const d = Math.sqrt(dSq);
      // Never accidentally pull a dormant woodland beast on a broad lane ground-click;
      // require clicking directly near the beast (or passing explicit targetId).
      if (u.kind === 'beast' && !this.beastStates.get(u.id)?.engaged && d > u.radius + 56) {
        continue;
      }
      if (d <= bestDist && (best === null || d < bestDist || (d === bestDist && u.id < best.id))) {
        best = u;
        bestDist = d;
        bestDistSq = dSq;
      }
    }
    return best;
  }

  private getActiveHostileTaunter(unit: UnitState): UnitState | null {
    const tauntId = getActiveTauntSourceId(unit);
    if (tauntId === null) {
      return null;
    }
    const taunter = this.unitById.get(tauntId);
    if (taunter && taunter.alive && isHostile(unit.team, taunter.team)) {
      return taunter;
    }
    return null;
  }

  private hasLivingEnemyWithin(point: Vec2, radius: number): boolean {
    const rSq = radius * radius;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive || u.team !== 'enemy') {
        continue;
      }
      const dx = u.pos.x - point.x;
      const dy = u.pos.y - point.y;
      if (dx * dx + dy * dy <= rSq) {
        return true;
      }
    }
    return false;
  }

  private getHeroRespawnPos(hero: UnitState): Vec2 {
    if (hero.isPlayer || hero.id === this.playerHeroId) {
      if (this.mode !== 'standard_three_lane') {
        return cloneVec2(HERO_SPAWN_POS);
      }
      if (this.mapId === 'twin_altar') {
        const altarRespawns: readonly Vec2[] = [
          { x: 600, y: 1240 },
          { x: 600, y: 1410 },
          { x: BEACON_POS.x, y: BEACON_POS.y - 110 },
        ];
        for (let r = 0; r < altarRespawns.length; r++) {
          const candidate = clampToPlayableBounds(altarRespawns[r], hero.radius, this.mode);
          if (!this.hasLivingEnemyWithin(candidate, 240)) {
            return candidate;
          }
        }
        return clampToPlayableBounds(
          { x: BEACON_POS.x, y: BEACON_POS.y - 110 },
          hero.radius,
          this.mode,
        );
      }
      // Smart frontline respawn: behind the outermost living Mid tower that has no enemy crowding it
      const midTierOffsets: ReadonlyArray<{ tier: 'outer' | 'wall' | 'inner'; southOffset: number }> = [
        { tier: 'outer', southOffset: 180 },
        { tier: 'wall', southOffset: 140 },
        { tier: 'inner', southOffset: 70 },
      ];
      for (let t = 0; t < midTierOffsets.length; t++) {
        const entry = midTierOffsets[t];
        for (let i = 0; i < this.units.length; i++) {
          const u = this.units[i];
          if (u.kind !== 'tower' || !u.alive || u.lane !== 'mid' || u.towerTier !== entry.tier) {
            continue;
          }
          const candidate = clampToPlayableBounds(
            { x: u.pos.x, y: u.pos.y + entry.southOffset },
            hero.radius,
            this.mode,
          );
          if (!this.hasLivingEnemyWithin(candidate, 240)) {
            return candidate;
          }
          break;
        }
      }
      return clampToPlayableBounds(
        { x: BEACON_POS.x, y: BEACON_POS.y - 110 },
        hero.radius,
        this.mode,
      );
    }
    const lane: LaneId = hero.assignedLane ?? 'mid';
    if (this.mode === 'standard_three_lane') {
      const offsetByLane: Readonly<Record<LaneId, Vec2>> = {
        left: { x: BEACON_POS.x - 95, y: BEACON_POS.y - 105 },
        mid: { x: BEACON_POS.x, y: BEACON_POS.y - 140 },
        right: { x: BEACON_POS.x + 95, y: BEACON_POS.y - 105 },
      };
      return clampToPlayableBounds(offsetByLane[lane], hero.radius, this.mode);
    }
    const side = hero.id % 2 === 0 ? -75 : 75;
    return clampToPlayableBounds(
      { x: HERO_SPAWN_POS.x + side, y: HERO_SPAWN_POS.y + 18 },
      hero.radius,
      this.mode,
    );
  }

  private updateDefaultCompanionAI(): void {
    let beaconThreatComputed = false;
    let beaconThreat: UnitState | null = null;

    for (let i = 0; i < this.units.length; i++) {
      const hero = this.units[i];
      if (hero.kind !== 'hero' || hero.isPlayer || !hero.alive) {
        continue;
      }
      if (this.companionHookControlledTick.get(hero.id) === this.tick) {
        continue;
      }
      if (!beaconThreatComputed) {
        beaconThreatComputed = true;
        beaconThreat = this.findNearestEnemyToPoint(BEACON_POS, BEACON_DEFEND_RADIUS);
      }

      const lane: LaneId = hero.assignedLane ?? 'mid';
      // Find the furthest-down enemy on the companion's assigned lane
      let threat: UnitState | null = null;
      let maxThreatY = -Infinity;
      for (let j = 0; j < this.units.length; j++) {
        const u = this.units[j];
        if (!u.alive || !isHostile(hero.team, u.team)) {
          continue;
        }
        if (u.lane === lane && u.pos.y > maxThreatY) {
          maxThreatY = u.pos.y;
          threat = u;
        }
      }

      // Guard post: just behind outermost living tower in assigned lane, or Beacon-adjacent fallback when all lane towers fall
      const beaconGuardPost: Vec2 =
        lane === 'left'
          ? { x: BEACON_POS.x - 95, y: BEACON_POS.y - 110 }
          : lane === 'right'
            ? { x: BEACON_POS.x + 95, y: BEACON_POS.y - 110 }
            : { x: BEACON_POS.x, y: BEACON_POS.y - 130 };
      let guardPos: Vec2 =
        this.mode === 'standard_three_lane'
          ? beaconGuardPost
          : this.mapConfig.companionLanePosts[lane];
      let outermostTowerY = Infinity;
      for (let j = 0; j < this.units.length; j++) {
        const tw = this.units[j];
        if (tw.kind === 'tower' && tw.alive && tw.lane === lane && tw.pos.y < outermostTowerY) {
          outermostTowerY = tw.pos.y;
          guardPos = { x: tw.pos.x, y: Math.min(tw.pos.y + 68, MAP_HEIGHT - 120) };
        }
      }

      // Beacon emergency override: defend Beacon if any hostile is attacking/near it
      const laneTowerThreatened =
        threat !== null && outermostTowerY < Infinity && threat.pos.y >= outermostTowerY - 240;
      const activeThreat: UnitState | null =
        beaconThreat !== null && (!laneTowerThreatened || outermostTowerY === Infinity)
          ? beaconThreat
          : threat;

      let dest: Vec2 = guardPos;
      if (activeThreat) {
        const reach = effectiveAttackReach(hero, activeThreat);
        const d = dist(hero.pos, activeThreat.pos);
        if (d <= reach * 0.92) {
          this.heroMoveDirs.set(hero.id, { x: 0, y: 0 });
          continue;
        }
        if (
          activeThreat === beaconThreat ||
          activeThreat.pos.y >= outermostTowerY - 240 ||
          outermostTowerY === Infinity
        ) {
          dest = activeThreat.pos;
        }
      }

      const dx = dest.x - hero.pos.x;
      const dy = dest.y - hero.pos.y;
      const d = Math.hypot(dx, dy);
      if (d > 24) {
        this.heroMoveDirs.set(hero.id, { x: dx / d, y: dy / d });
      } else {
        this.heroMoveDirs.set(hero.id, { x: 0, y: 0 });
      }
    }
  }

  private findNearestEnemyToPoint(center: Vec2, radius: number): UnitState | null {
    let best: UnitState | null = null;
    let bestDSq = radius * radius;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive || u.team !== 'enemy') {
        continue;
      }
      const dx = u.pos.x - center.x;
      const dy = u.pos.y - center.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestDSq && (best === null || dSq < bestDSq || u.id < best.id)) {
        bestDSq = dSq;
        best = u;
      }
    }
    return best;
  }

  private updateHeroes(): void {
    for (let i = 0; i < this.units.length; i++) {
      const hero = this.units[i];
      if (hero.kind !== 'hero' || !hero.alive) {
        continue;
      }

      const taunter = this.getActiveHostileTaunter(hero);
      let isMoving = false;

      if (taunter) {
        const reach = effectiveAttackReach(hero, taunter);
        if (dist(hero.pos, taunter.pos) > reach) {
          this.moveUnitToward(hero, taunter.pos);
          isMoving = hero.vel.x !== 0 || hero.vel.y !== 0;
        } else {
          hero.vel = { x: 0, y: 0 };
        }
      } else {
        const dir = this.heroMoveDirs.get(hero.id) ?? { x: 0, y: 0 };
        let speed = getEffectiveMoveSpeed(hero);
        if (
          speed > 0 &&
          hero.team === 'ally' &&
          !hero.isPlayer &&
          this.hasDoctrine('companion_protocol')
        ) {
          speed = Math.min(
            hero.moveSpeed * MAX_MOVE_SPEED_MULT,
            speed * DOCTRINE_PARAMS.companionMoveSpeedMult,
          );
        }
        isMoving = speed > 0 && (Math.abs(dir.x) > 1e-6 || Math.abs(dir.y) > 1e-6);

        if (isMoving) {
          hero.vel.x = dir.x * speed;
          hero.vel.y = dir.y * speed;
          hero.pos.x += hero.vel.x * SIM_DT;
          hero.pos.y += hero.vel.y * SIM_DT;
          clampPosInPlace(hero.pos, hero.radius, this.mode);
          hero.facing = Math.atan2(dir.y, dir.x);
        } else {
          hero.vel.x = 0;
          hero.vel.y = 0;
        }
      }

      if (hero.attackCooldownTicks > 0 || hasActiveStatus(hero, 'stun')) {
        continue;
      }

      const target = this.acquireHeroAttackTarget(hero, taunter);
      if (!target) {
        continue;
      }

      if (!isMoving) {
        hero.facing = Math.atan2(target.pos.y - hero.pos.y, target.pos.x - hero.pos.x);
      }
      this.performHeroBasicAttack(hero, target);
    }
  }

  private acquireHeroAttackTarget(hero: UnitState, taunter: UnitState | null): UnitState | null {
    // 1. Taunt override: while taunted by a living hostile unit, hero may ONLY attack that taunter
    if (taunter) {
      if (dist(hero.pos, taunter.pos) <= effectiveAttackReach(hero, taunter)) {
        return taunter;
      }
      return null;
    }

    // 2. Explicit basic_attack target if alive, affectable, and in range
    const explicitId = this.heroBasicTargets.get(hero.id);
    if (explicitId !== undefined) {
      const explicit = this.unitById.get(explicitId);
      if (!explicit || !explicit.alive || !isHostile(hero.team, explicit.team)) {
        this.heroBasicTargets.delete(hero.id);
      } else if (explicit.kind === 'beast') {
        // [R7-BUG-3] Never lock hero into a 0-damage basic-attack loop on returning or out-of-leash Beasts
        if (this.beastStates.get(explicit.id)?.returning) {
          this.heroBasicTargets.delete(hero.id);
        } else if (
          this.canHostileAffectBeast(explicit, hero, hero.pos, false) &&
          dist(hero.pos, explicit.pos) <= effectiveAttackReach(hero, explicit)
        ) {
          return explicit;
        }
      } else if (dist(hero.pos, explicit.pos) <= effectiveAttackReach(hero, explicit)) {
        return explicit;
      }
    }

    // 3. Auto-acquire nearest hostile in attackRange (never auto-pull a dormant neutral beast from a lane)
    let best: UnitState | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive || !isHostile(hero.team, u.team)) {
        continue;
      }
      if (u.kind === 'beast' && !this.beastStates.get(u.id)?.engaged) {
        continue;
      }
      const d = dist(hero.pos, u.pos);
      if (d <= effectiveAttackReach(hero, u)) {
        if (best === null || d < bestDist || (d === bestDist && u.id < best.id)) {
          best = u;
          bestDist = d;
        }
      }
    }
    return best;
  }

  private performHeroBasicAttack(hero: UnitState, target: UnitState): void {
    let effAs = getEffectiveAttackSpeed(hero);
    if (effAs <= 0) {
      return;
    }
    if (hero.team === 'ally' && !hero.isPlayer && this.hasDoctrine('companion_protocol')) {
      effAs = Math.min(MAX_DOCTRINE_ATTACK_SPEED, effAs * DOCTRINE_PARAMS.companionAttackSpeedMult);
    }

    if (hero.attackRange > 130) {
      const dx = target.pos.x - hero.pos.x;
      const dy = target.pos.y - hero.pos.y;
      const d = Math.hypot(dx, dy);
      const vx = d > 1e-6 ? (dx / d) * HERO_BOLT_SPEED : 0;
      const vy = d > 1e-6 ? (dy / d) * HERO_BOLT_SPEED : -HERO_BOLT_SPEED;

      this.spawnProjectile({
        team: hero.team,
        sourceId: hero.id,
        targetId: target.id,
        pos: cloneVec2(hero.pos),
        vel: { x: vx, y: vy },
        speed: HERO_BOLT_SPEED,
        radius: 6,
        damage: hero.attackDamage,
        damageType: 'physical',
        ttlTicks: 90,
        color: 0x62f0d8,
        sourceKind: 'basic_attack',
      });
    } else {
      this.applyDamage({
        sourceId: hero.id,
        targetId: target.id,
        amount: hero.attackDamage,
        damageType: 'physical',
        sourceKind: 'basic_attack',
      });
    }

    hero.attackCooldownTicks = Math.max(1, Math.round(SIM_TICK_RATE / effAs));
  }

  private insertUnitIntoTargetGrid(u: UnitState): void {
    if (u.kind === 'tower' || u.kind === 'beacon') {
      if (u.team === 'ally') {
        this.allyStructuresScratch.push(u);
      } else if (u.team === 'enemy') {
        this.enemyStructuresScratch.push(u);
      } else {
        this.neutralUnitsScratch.push(u);
      }
      return;
    }
    if (u.team === 'neutral') {
      this.neutralUnitsScratch.push(u);
      return;
    }
    const rawCx = Math.floor(u.pos.x / TARGET_GRID_CELL_SIZE);
    const rawCy = Math.floor(u.pos.y / TARGET_GRID_CELL_SIZE);
    const cx = rawCx >= 0 ? (rawCx < TARGET_GRID_COLS ? rawCx : TARGET_GRID_COLS - 1) : 0;
    const cy = rawCy >= 0 ? (rawCy < TARGET_GRID_ROWS ? rawCy : TARGET_GRID_ROWS - 1) : 0;
    const idx = cy * TARGET_GRID_COLS + cx;
    if (u.team === 'ally') {
      const bucket = this.allyMobileGrid[idx];
      if (bucket.length === 0) {
        this.dirtyAllyCells.push(idx);
      }
      bucket.push(u);
      if (u.radius > this.maxAllyMobileRadius) {
        this.maxAllyMobileRadius = u.radius;
      }
    } else {
      const bucket = this.enemyMobileGrid[idx];
      if (bucket.length === 0) {
        this.dirtyEnemyCells.push(idx);
      }
      bucket.push(u);
      if (u.radius > this.maxEnemyMobileRadius) {
        this.maxEnemyMobileRadius = u.radius;
      }
    }
  }

  private rebuildMinionTargetGrid(): void {
    for (let i = 0; i < this.dirtyAllyCells.length; i++) {
      this.allyMobileGrid[this.dirtyAllyCells[i]].length = 0;
    }
    this.dirtyAllyCells.length = 0;
    for (let i = 0; i < this.dirtyEnemyCells.length; i++) {
      this.enemyMobileGrid[this.dirtyEnemyCells[i]].length = 0;
    }
    this.dirtyEnemyCells.length = 0;
    this.allyStructuresScratch.length = 0;
    this.enemyStructuresScratch.length = 0;
    this.neutralUnitsScratch.length = 0;
    this.maxAllyMobileRadius = 0;
    this.maxEnemyMobileRadius = 0;

    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (u.alive) {
        this.insertUnitIntoTargetGrid(u);
      }
    }
  }

  private updateMinions(): void {
    this.rebuildMinionTargetGrid();
    this.minionTargetGridActive = true;
    this.targetGridDirty = false;
    this.targetGridMoveSlack = TARGET_GRID_MOVE_SLACK;
    try {
      this.updateMinionsInner();
    } finally {
      this.minionTargetGridActive = false;
      this.targetGridDirty = false;
      this.targetGridMoveSlack = 0;
    }
  }

  private isNearForwardLaneCorridor(
    pos: Vec2,
    waypoints: readonly Vec2[],
    fromIndex: number,
  ): boolean {
    const maxDistSq = WAYPOINT_ADVANCE_MAX_DIST * WAYPOINT_ADVANCE_MAX_DIST;
    for (let k = fromIndex; k < waypoints.length - 1; k++) {
      const a = waypoints[k];
      const b = waypoints[k + 1];
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const abLenSq = abx * abx + aby * aby;
      const t =
        abLenSq <= 1e-12
          ? 0
          : Math.max(0, Math.min(1, ((pos.x - a.x) * abx + (pos.y - a.y) * aby) / abLenSq));
      const cx = a.x + abx * t;
      const cy = a.y + aby * t;
      const dx = pos.x - cx;
      const dy = pos.y - cy;
      if (dx * dx + dy * dy <= maxDistSq) {
        return true;
      }
    }
    return false;
  }

  private advanceMinionWaypointIndex(minion: UnitState, waypoints: readonly Vec2[]): number {
    const maxWpIdx = Math.max(0, waypoints.length - 1);
    let wpIndex = Math.max(0, Math.min(minion.waypointIndex ?? 0, maxWpIdx));
    while (wpIndex < waypoints.length - 1) {
      const curWp = waypoints[wpIndex];
      const dToCur = dist(minion.pos, curWp);
      if (dToCur <= WAYPOINT_REACH_EPS) {
        wpIndex += 1;
        continue;
      }
      // Test crossing plane against incoming segment (or outgoing at wp 0).
      // Allow advancement either near the corner (<= 135px) OR anywhere inside a forward
      // lane-segment corridor so kiting/chasing past a waypoint never triggers a 180° north U-turn,
      // while laterally off-lane units (e.g. pulled east past left wall tower) still return to wp[2].
      const refPrev = wpIndex > 0 ? waypoints[wpIndex - 1] : curWp;
      const refNext = wpIndex > 0 ? curWp : waypoints[wpIndex + 1];
      const segDx = refNext.x - refPrev.x;
      const segDy = refNext.y - refPrev.y;
      const passedPlane =
        (minion.pos.x - curWp.x) * segDx + (minion.pos.y - curWp.y) * segDy >= 0;
      if (
        passedPlane &&
        (dToCur <= WAYPOINT_ADVANCE_MAX_DIST ||
          this.isNearForwardLaneCorridor(minion.pos, waypoints, wpIndex))
      ) {
        wpIndex += 1;
      } else {
        break;
      }
    }
    minion.waypointIndex = wpIndex;
    return wpIndex;
  }

  private updateMinionsInner(): void {
    const altar = this.mapConfig.altar;
    for (let i = 0; i < this.units.length; i++) {
      const minion = this.units[i];
      if (minion.kind !== 'minion' || !minion.alive) {
        continue;
      }

      const isAltarRaider = altar !== null && this.altarRaiderIds.has(minion.id);
      const waypoints = isAltarRaider
        ? this.altarOwner === 'neutral'
          ? altar.approachWaypoints
          : altar.surgeWaypoints
        : getLaneWaypointsForTeam(minion.lane ?? 'mid', minion.team, this.mapId);
      const wpIndex = this.advanceMinionWaypointIndex(minion, waypoints);

      // Phase-3 Rift Spire-Hexer (`夜潮蚀塔使`): channels a 1.5s danger-red siphon beam onto nearby towers
      if (isSpireHexer(minion)) {
        if (this.updateSpireHexer(minion)) {
          continue;
        }
      } else if (isRiftCaller(minion)) {
        // Phase-3b Summoner (`夜隙唤潮者`): periodically opens a 1.2s danger-red rift portal to summon Rift Wisps
        if (this.updateRiftCaller(minion)) {
          continue;
        }
      } else if (minion.minionArchetype === 'healer') {
        // Healer priest periodic AoE heal pulse
        const cd = (this.healerCooldownTicks.get(minion.id) ?? HEALER_INTERVAL_TICKS) - 1;
        if (cd <= 0 && !hasActiveStatus(minion, 'stun') && !hasActiveStatus(minion, 'silence')) {
          const healAmount = HEALER_BASE_AMOUNT * this.getWaveScale();
          const allies = this.getUnitsInRadius(minion.pos, HEALER_RADIUS, minion.team);
          let healedAny = false;
          for (let a = 0; a < allies.length; a++) {
            const ally = allies[a];
            if (ally.alive && ally.hp < ally.maxHp - 0.5) {
              const applied = this.applyHeal(minion.id, ally.id, healAmount);
              if (applied > 0) {
                healedAny = true;
              }
            }
          }
          if (healedAny) {
            this.spawnZone({
              team: minion.team,
              sourceId: minion.id,
              pos: cloneVec2(minion.pos),
              radius: HEALER_RADIUS,
              remainingTicks: 18,
              totalTicks: 18,
              color: 0x69f0ae,
              isDangerToPlayer: false,
            });
            this.healerCooldownTicks.set(minion.id, HEALER_INTERVAL_TICKS);
          } else {
            this.healerCooldownTicks.set(minion.id, 30);
          }
        } else {
          this.healerCooldownTicks.set(minion.id, Math.max(0, cd));
        }
      }

      const target = this.acquireMinionTarget(minion);
      if (target) {
        const reach = effectiveAttackReach(minion, target);
        const d = dist(minion.pos, target.pos);
        if (d <= reach) {
          minion.vel.x = 0;
          minion.vel.y = 0;
          minion.facing = Math.atan2(target.pos.y - minion.pos.y, target.pos.x - minion.pos.x);
          if (minion.attackCooldownTicks === 0 && !hasActiveStatus(minion, 'stun')) {
            this.performMinionAttack(minion, target);
          }
          continue;
        }
        this.moveUnitToward(minion, target.pos);
        continue;
      }

      // In 3-lane mode, ally minions hold the forward vanguard perimeter [320, 400] north of outer towers
      // instead of marching into the enemy Night Tide Rift to spawn-camp between waves.
      if (
        this.mode === 'standard_three_lane' &&
        minion.team === 'ally' &&
        minion.pos.y <= ALLY_VANGUARD_HOLD_Y
      ) {
        if (minion.pos.y < ALLY_VANGUARD_RETREAT_Y) {
          const laneX = this.mapConfig.enemyLaneSpawns[minion.lane ?? 'mid'].x;
          const targetX = Math.max(laneX - 64, Math.min(laneX + 64, minion.pos.x));
          this.moveUnitToward(minion, { x: targetX, y: ALLY_VANGUARD_HOLD_Y });
        } else {
          minion.vel.x = 0;
          minion.vel.y = 0;
          minion.facing = -Math.PI / 2;
        }
        continue;
      }

      // Altar Raiders hold inside the Astral Altar ring while the Altar is still neutral/contested
      if (
        isAltarRaider &&
        altar &&
        this.altarOwner === 'neutral' &&
        dist(minion.pos, altar.pos) <= ALTAR_RAIDER_HOLD_RADIUS
      ) {
        minion.vel.x = 0;
        minion.vel.y = 0;
        minion.facing = Math.PI / 2;
        continue;
      }

      const wp = waypoints[wpIndex];
      if (dist(minion.pos, wp) > 4) {
        this.moveUnitToward(minion, wp);
      } else {
        minion.vel.x = 0;
        minion.vel.y = 0;
      }
    }
  }

  /**
   * Deterministic soft lateral separation for ground minions so waves march and clash
   * in readable ranks instead of overlapping on identical coordinates.
   * Flying units ignore ground separation cleanly.
   */
  private applyGroundUnitSeparation(): void {
    const groundMinions = this.sepGroundMinions;
    const structures = this.sepStructures;
    groundMinions.length = 0;
    structures.length = 0;

    let maxGroundRadius = 0;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive) continue;
      if (u.kind === 'minion' && !u.flying && getEffectiveMoveSpeed(u) > 0) {
        groundMinions.push(u);
        if (u.radius > maxGroundRadius) {
          maxGroundRadius = u.radius;
        }
      } else if (u.kind === 'tower' || u.kind === 'beacon') {
        structures.push(u);
      }
    }

    const n = groundMinions.length;
    if (n > 0) {
      if (this.sepPushX.length < n) {
      let nextCap = this.sepPushX.length;
      while (nextCap < n) nextCap *= 2;
      this.sepPushX = new Float64Array(nextCap);
      this.sepPushY = new Float64Array(nextCap);
      this.sepWeight = new Float64Array(nextCap);
      this.sepTouchedStruct = new Uint8Array(nextCap);
    }

    const pushX = this.sepPushX;
    const pushY = this.sepPushY;
    const weight = this.sepWeight;
    const touchedStructure = this.sepTouchedStruct;

    // Clear dirty separation cells from previous tick
    for (let i = 0; i < this.dirtySepCells.length; i++) {
      this.sepGrid[this.dirtySepCells[i]].length = 0;
    }
    this.dirtySepCells.length = 0;

    for (let i = 0; i < n; i++) {
      const u = groundMinions[i];
      pushX[i] = 0;
      pushY[i] = 0;
      touchedStructure[i] = 0;
      // Engaged stationary attackers resist being bulldozed by crowds behind them
      const isEngaged = Math.abs(u.vel.x) <= 1e-4 && Math.abs(u.vel.y) <= 1e-4;
      weight[i] = isEngaged ? 0.2 : 1.0;

      const rawCx = Math.floor(u.pos.x / SEP_GRID_CELL_SIZE);
      const rawCy = Math.floor(u.pos.y / SEP_GRID_CELL_SIZE);
      const cx = rawCx >= 0 ? (rawCx < SEP_GRID_COLS ? rawCx : SEP_GRID_COLS - 1) : 0;
      const cy = rawCy >= 0 ? (rawCy < SEP_GRID_ROWS ? rawCy : SEP_GRID_ROWS - 1) : 0;
      const cellIdx = cy * SEP_GRID_COLS + cx;
      const bucket = this.sepGrid[cellIdx];
      if (bucket.length === 0) {
        this.dirtySepCells.push(cellIdx);
      }
      bucket.push(i);
    }

    const maxPairSep = maxGroundRadius * 2 * SEPARATION_SPACING_MULT;
    const cellSpan = Math.max(1, Math.ceil(maxPairSep / SEP_GRID_CELL_SIZE));

    for (let i = 0; i < n; i++) {
      const a = groundMinions[i];
      const rawCx = Math.floor(a.pos.x / SEP_GRID_CELL_SIZE);
      const rawCy = Math.floor(a.pos.y / SEP_GRID_CELL_SIZE);
      const cx = rawCx >= 0 ? (rawCx < SEP_GRID_COLS ? rawCx : SEP_GRID_COLS - 1) : 0;
      const cy = rawCy >= 0 ? (rawCy < SEP_GRID_ROWS ? rawCy : SEP_GRID_ROWS - 1) : 0;

      const minCx = cx - cellSpan < 0 ? 0 : cx - cellSpan;
      const maxCx = cx + cellSpan >= SEP_GRID_COLS ? SEP_GRID_COLS - 1 : cx + cellSpan;
      const minCy = cy - cellSpan < 0 ? 0 : cy - cellSpan;
      const maxCy = cy + cellSpan >= SEP_GRID_ROWS ? SEP_GRID_ROWS - 1 : cy + cellSpan;

      for (let gy = minCy; gy <= maxCy; gy++) {
        const rowBase = gy * SEP_GRID_COLS;
        for (let gx = minCx; gx <= maxCx; gx++) {
          const bucket = this.sepGrid[rowBase + gx];
          for (let k = 0; k < bucket.length; k++) {
            const j = bucket[k];
            if (j <= i) {
              continue;
            }
            const b = groundMinions[j];
            // Tighter spacing for engaged fighters; wider ranks while marching; contact spacing between opposing teams
            const bothMoving = weight[i] > 0.5 && weight[j] > 0.5;
            const spacingMult =
              a.team === b.team
                ? bothMoving
                  ? SEPARATION_SPACING_MULT
                  : SEPARATION_COMBAT_SPACING_MULT
                : 1.0;
            const minSep = (a.radius + b.radius) * spacingMult;
            const dx = b.pos.x - a.pos.x;
            const dy = b.pos.y - a.pos.y;
            if (dx >= minSep || dx <= -minSep || dy >= minSep || dy <= -minSep) {
              continue;
            }
            const dSq = dx * dx + dy * dy;
            if (dSq >= minSep * minSep) {
              continue;
            }

            let nx: number;
            let ny: number;
            let overlap: number;
            if (dSq <= 1e-8) {
              nx = a.id < b.id ? 1 : -1;
              ny = 0;
              overlap = minSep;
            } else {
              const d = Math.sqrt(dSq);
              nx = dx / d;
              ny = dy / d;
              overlap = minSep - d;
            }

            const baseForce = Math.min(SEPARATION_MAX_PUSH, overlap * 0.28);
            pushX[i] -= nx * baseForce * weight[i];
            pushY[i] -= ny * baseForce * weight[i];
            pushX[j] += nx * baseForce * weight[j];
            pushY[j] += ny * baseForce * weight[j];
          }
        }
      }
    }

    // Cap pure minion-vs-minion push at SEPARATION_MAX_PUSH before adding structure push-out/slide
    for (let i = 0; i < n; i++) {
      const mag = Math.hypot(pushX[i], pushY[i]);
      if (mag > SEPARATION_MAX_PUSH) {
        const s = SEPARATION_MAX_PUSH / mag;
        pushX[i] *= s;
        pushY[i] *= s;
      }
    }

    // One-way soft push-out + tangential slide against living structures (towers & Beacon)
    // so minions neither clip inside structures nor get wedged head-on walking around a tower (e.g. when taunted)
    for (let i = 0; i < n; i++) {
      const u = groundMinions[i];
      const isMoving = weight[i] > 0.5;
      for (let s = 0; s < structures.length; s++) {
        const st = structures[s];
        const minDist = st.radius + (isMoving ? 1 : u.radius * 0.45);
        const dx = u.pos.x - st.pos.x;
        const dy = u.pos.y - st.pos.y;
        if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) {
          continue;
        }
        const dSq = dx * dx + dy * dy;
        if (dSq >= minDist * minDist) {
          continue;
        }
        touchedStructure[i] = 1;
        const d = dSq > 1e-8 ? Math.sqrt(dSq) : 0;
        const nx = d > 1e-6 ? dx / d : 0;
        const ny = d > 1e-6 ? dy / d : -1;
        const overlap = minDist - d;
        const outForce = Math.min(2.2, overlap * 0.65);
        pushX[i] += nx * outForce;
        pushY[i] += ny * outForce;

        if (isMoving) {
          // Redirect only the inward-blocked portion of walking velocity along the circle tangent
          const stepX = u.vel.x * SIM_DT;
          const stepY = u.vel.y * SIM_DT;
          const inwardDot = -(stepX * nx + stepY * ny);
          if (inwardDot > 1e-4) {
            const tx = -ny;
            const ty = nx;
            const cross = stepX * tx + stepY * ty;
            const slideSign = Math.abs(cross) > 1e-4 ? (cross > 0 ? 1 : -1) : u.id % 2 === 0 ? 1 : -1;
            const slideMag = Math.min(2.2, inwardDot);
            pushX[i] += tx * slideSign * slideMag;
            pushY[i] += ty * slideSign * slideMag;
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      const px = pushX[i];
      const py = pushY[i];
      const hasPush = Math.abs(px) > 1e-5 || Math.abs(py) > 1e-5;
      const hitStruct = touchedStructure[i] === 1;
      if (hasPush || hitStruct) {
        const u = groundMinions[i];
        if (hasPush) {
          const mag = Math.hypot(px, py);
          const maxCap = hitStruct ? 2.2 : SEPARATION_MAX_PUSH;
          const scale = mag > maxCap ? maxCap / mag : 1;
          u.pos.x += px * scale;
          u.pos.y += py * scale;
          clampPosInPlace(u.pos, u.radius, this.mode);
        }
        // Hard floor: never end inside any living tower/beacon radius
        this.ejectUnitFromLivingStructures(u, structures);
      }
    }
    }

    // [R7-BUG-2] Also enforce structure hard-floor for rooted/stunned ground minions, bosses, and beasts;
    // moving ground bosses/beasts use the same deterministic tangential circle-sliding around living
    // structures as moving minions so they never deadlock head-on or clip into living tower plinths.
    if (structures.length > 0) {
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (!u.alive || u.flying) continue;
        if (u.kind === 'boss' || u.kind === 'beast') {
          const isMoving =
            getEffectiveMoveSpeed(u) > 0 &&
            (Math.abs(u.vel.x) > 1e-4 || Math.abs(u.vel.y) > 1e-4);
          if (isMoving) {
            const beastState = u.kind === 'beast' ? this.beastStates.get(u.id) : undefined;
            const engagedBeast =
              beastState !== undefined && beastState.engaged && !beastState.returning;
            const beastTarget =
              engagedBeast && beastState.lastTargetId !== null
                ? this.unitById.get(beastState.lastTargetId)
                : undefined;
            const maxBeastSelf = BEAST_LEASH_SELF_RADIUS - 10;
            let pushX = 0;
            let pushY = 0;
            let hitStruct = false;
            let extraSlideBudget = 0;
            for (let s = 0; s < structures.length; s++) {
              const st = structures[s];
              const minDist = st.radius + 1;
              const dx = u.pos.x - st.pos.x;
              const dy = u.pos.y - st.pos.y;
              if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) {
                continue;
              }
              const dSq = dx * dx + dy * dy;
              if (dSq >= minDist * minDist) {
                continue;
              }
              hitStruct = true;
              const d = dSq > 1e-8 ? Math.sqrt(dSq) : 0;
              const nx = d > 1e-6 ? dx / d : 0;
              const ny = d > 1e-6 ? dy / d : -1;
              const overlap = minDist - d;
              const outForce = Math.min(2.2, overlap * 0.65);
              pushX += nx * outForce;
              pushY += ny * outForce;

              // Redirect only the inward-blocked portion of walking velocity along the circle tangent
              const stepX = u.vel.x * SIM_DT;
              const stepY = u.vel.y * SIM_DT;
              const inwardDot = -(stepX * nx + stepY * ny);
              if (inwardDot > 1e-4) {
                const tx = -ny;
                const ty = nx;
                const cross = stepX * tx + stepY * ty;
                let slideSign =
                  Math.abs(cross) > 1e-4 ? (cross > 0 ? 1 : -1) : u.id % 2 === 0 ? 1 : -1;
                if (engagedBeast && beastState && beastTarget && beastTarget.alive) {
                  const lair = beastState.lairPos;
                  const ax = st.pos.x - lair.x;
                  const ay = st.pos.y - lair.y;
                  if (Math.hypot(ax, ay) + st.radius > maxBeastSelf) {
                    const crossU = ax * (u.pos.y - lair.y) - ay * (u.pos.x - lair.x);
                    const crossT =
                      ax * (beastTarget.pos.y - lair.y) - ay * (beastTarget.pos.x - lair.x);
                    if (crossU * crossT < 0) {
                      const lairDot = tx * (lair.x - u.pos.x) + ty * (lair.y - u.pos.y);
                      if (Math.abs(lairDot) > 1e-4) {
                        slideSign = lairDot > 0 ? 1 : -1;
                      } else {
                        const axisCrossT = ax * ty - ay * tx;
                        if (Math.abs(axisCrossT) > 1e-4) {
                          slideSign = axisCrossT * crossT > 0 ? 1 : -1;
                        }
                      }
                    } else if (Math.abs(crossU) <= 1e-3 && Math.abs(crossT) > 1e-3) {
                      const axisCrossT = ax * ty - ay * tx;
                      if (Math.abs(axisCrossT) > 1e-4) {
                        slideSign = axisCrossT * crossT > 0 ? 1 : -1;
                      }
                    }
                  }
                }
                const opposingTangent = cross * slideSign < 0 ? -cross * slideSign : 0;
                const desiredSlide = Math.min(2.2, inwardDot);
                const slideMag =
                  opposingTangent > 0 ? opposingTangent + desiredSlide : desiredSlide;
                if (opposingTangent > extraSlideBudget) {
                  extraSlideBudget = opposingTangent;
                }
                pushX += tx * slideSign * slideMag;
                pushY += ty * slideSign * slideMag;
              }
            }
            if (hitStruct && (Math.abs(pushX) > 1e-5 || Math.abs(pushY) > 1e-5)) {
              const mag = Math.hypot(pushX, pushY);
              const maxPush = 2.2 + extraSlideBudget;
              const scale = mag > maxPush ? maxPush / mag : 1;
              u.pos.x += pushX * scale;
              u.pos.y += pushY * scale;
              if (engagedBeast && beastState) {
                const ldx = u.pos.x - beastState.lairPos.x;
                const ldy = u.pos.y - beastState.lairPos.y;
                const ld = Math.hypot(ldx, ldy);
                if (ld > maxBeastSelf && ld > 1e-4) {
                  u.pos.x = beastState.lairPos.x + (ldx / ld) * maxBeastSelf;
                  u.pos.y = beastState.lairPos.y + (ldy / ld) * maxBeastSelf;
                }
              }
              clampPosInPlace(u.pos, u.radius, this.mode);
            }
          }
          this.ejectUnitFromLivingStructures(u, structures);
        } else if (u.kind === 'minion' && getEffectiveMoveSpeed(u) <= 0) {
          this.ejectUnitFromLivingStructures(u, structures);
        }
      }
    }
  }

  private acquireMinionTarget(minion: UnitState): UnitState | null {
    const tauntId = getActiveTauntSourceId(minion);
    if (tauntId !== null) {
      const taunter = this.unitById.get(tauntId);
      if (taunter && taunter.alive && isHostile(minion.team, taunter.team)) {
        return taunter;
      }
    }

    const prioritizesTowers = minion.minionArchetype === 'siege';
    const isThreeLane = this.mode === 'standard_three_lane';
    const mx = minion.pos.x;
    const my = minion.pos.y;
    const enemyInRift = isThreeLane && minion.team === 'enemy' && my < ALLY_RIFT_EXCLUSION_Y;

    let bestMobile: UnitState | null = null;
    let bestMobileDist = Infinity;
    let bestStructure: UnitState | null = null;
    let bestStructureDist = Infinity;

    // 1. Check nearby hostile mobile units via O(1) spatial hash grid cells
    this.ensureActiveTargetGrid();
    const hostileGrid = minion.team === 'ally' ? this.enemyMobileGrid : this.allyMobileGrid;
    const maxHostileR =
      minion.team === 'ally' ? this.maxEnemyMobileRadius : this.maxAllyMobileRadius;
    const searchRadius =
      Math.max(
        MINION_AGGRO_RANGE,
        minion.attackRange + minion.radius + maxHostileR + 12,
      ) + TARGET_GRID_MOVE_SLACK;
    const rawMinCx = Math.floor((mx - searchRadius) / TARGET_GRID_CELL_SIZE);
    const rawMaxCx = Math.floor((mx + searchRadius) / TARGET_GRID_CELL_SIZE);
    const rawMinCy = Math.floor((my - searchRadius) / TARGET_GRID_CELL_SIZE);
    const rawMaxCy = Math.floor((my + searchRadius) / TARGET_GRID_CELL_SIZE);
    const minCx = rawMinCx >= 0 ? (rawMinCx < TARGET_GRID_COLS ? rawMinCx : TARGET_GRID_COLS - 1) : 0;
    const maxCx = rawMaxCx >= 0 ? (rawMaxCx < TARGET_GRID_COLS ? rawMaxCx : TARGET_GRID_COLS - 1) : 0;
    const minCy = rawMinCy >= 0 ? (rawMinCy < TARGET_GRID_ROWS ? rawMinCy : TARGET_GRID_ROWS - 1) : 0;
    const maxCy = rawMaxCy >= 0 ? (rawMaxCy < TARGET_GRID_ROWS ? rawMaxCy : TARGET_GRID_ROWS - 1) : 0;

    for (let gy = minCy; gy <= maxCy; gy++) {
      const rowBase = gy * TARGET_GRID_COLS;
      for (let gx = minCx; gx <= maxCx; gx++) {
        const bucket = hostileGrid[rowBase + gx];
        for (let k = 0; k < bucket.length; k++) {
          const other = bucket[k];
          if (!other.alive) {
            continue;
          }
          if (isThreeLane) {
            if (minion.team === 'ally' && other.pos.y < ALLY_RIFT_EXCLUSION_Y) {
              continue;
            }
            if (enemyInRift && other.kind === 'minion') {
              continue;
            }
          }
          const aggroLimit = Math.max(MINION_AGGRO_RANGE, effectiveAttackReach(minion, other));
          const dx = other.pos.x - mx;
          const dy = other.pos.y - my;
          if (dx > aggroLimit || dx < -aggroLimit || dy > aggroLimit || dy < -aggroLimit) {
            continue;
          }
          const dSq = dx * dx + dy * dy;
          if (dSq > aggroLimit * aggroLimit) {
            continue;
          }
          const d = Math.sqrt(dSq);
          if (
            bestMobile === null ||
            d < bestMobileDist ||
            (d === bestMobileDist && other.id < bestMobile.id)
          ) {
            bestMobile = other;
            bestMobileDist = d;
          }
        }
      }
    }

    // 1b. [Audit8 P1-1] Prevent twin_altar contest stalemate: when the Altar is contested, holding
    // Altar Raiders acquire any living ally hero standing inside the Altar ring even if >220px away.
    if (
      bestMobile === null &&
      this.altarContested &&
      minion.team === 'enemy' &&
      this.altarRaiderIds.has(minion.id) &&
      this.mapConfig.altar !== null
    ) {
      const altar = this.mapConfig.altar;
      const altarRSq = altar.radius * altar.radius;
      for (let i = 0; i < this.units.length; i++) {
        const other = this.units[i];
        if (!other.alive || other.team !== 'ally' || other.kind !== 'hero') {
          continue;
        }
        const adx = other.pos.x - altar.pos.x;
        const ady = other.pos.y - altar.pos.y;
        if (adx * adx + ady * ady > altarRSq) {
          continue;
        }
        const d = Math.hypot(other.pos.x - mx, other.pos.y - my);
        if (
          bestMobile === null ||
          d < bestMobileDist ||
          (d === bestMobileDist && other.id < bestMobile.id)
        ) {
          bestMobile = other;
          bestMobileDist = d;
        }
      }
    }

    // 2. Check any living neutral mobile targets (skip woodland beasts: minions stay strictly on lanes)
    for (let i = 0; i < this.neutralUnitsScratch.length; i++) {
      const other = this.neutralUnitsScratch[i];
      if (!other.alive || other.kind === 'beast' || !isHostile(minion.team, other.team)) {
        continue;
      }
      const aggroLimit = Math.max(MINION_AGGRO_RANGE, effectiveAttackReach(minion, other));
      const dx = other.pos.x - mx;
      const dy = other.pos.y - my;
      if (dx > aggroLimit || dx < -aggroLimit || dy > aggroLimit || dy < -aggroLimit) {
        continue;
      }
      const dSq = dx * dx + dy * dy;
      if (dSq > aggroLimit * aggroLimit) {
        continue;
      }
      const d = Math.sqrt(dSq);
      if (
        bestMobile === null ||
        d < bestMobileDist ||
        (d === bestMobileDist && other.id < bestMobile.id)
      ) {
        bestMobile = other;
        bestMobileDist = d;
      }
    }

    // 3. Check living hostile structures (towers & Beacon, at most 10 total)
    const hostileStructures =
      minion.team === 'ally' ? this.enemyStructuresScratch : this.allyStructuresScratch;
    const baseStructAggro = prioritizesTowers ? SIEGE_TOWER_AGGRO_RANGE : MINION_AGGRO_RANGE;
    for (let i = 0; i < hostileStructures.length; i++) {
      const other = hostileStructures[i];
      if (!other.alive) {
        continue;
      }
      const aggroLimit = Math.max(baseStructAggro, effectiveAttackReach(minion, other));
      const dx = other.pos.x - mx;
      const dy = other.pos.y - my;
      if (dx > aggroLimit || dx < -aggroLimit || dy > aggroLimit || dy < -aggroLimit) {
        continue;
      }
      const dSq = dx * dx + dy * dy;
      if (dSq > aggroLimit * aggroLimit) {
        continue;
      }
      const d = Math.sqrt(dSq);
      if (
        bestStructure === null ||
        d < bestStructureDist ||
        (d === bestStructureDist && other.id < bestStructure.id)
      ) {
        bestStructure = other;
        bestStructureDist = d;
      }
    }

    if (prioritizesTowers && bestStructure) {
      return bestStructure;
    }

    if (bestMobile && bestStructure) {
      const inStructureReach = bestStructureDist <= effectiveAttackReach(minion, bestStructure);
      if (bestMobileDist <= bestStructureDist || !inStructureReach) {
        return bestMobile;
      }
      return bestStructure;
    }

    return bestMobile ?? bestStructure;
  }

  private performMinionAttack(minion: UnitState, target: UnitState): void {
    const effAs = getEffectiveAttackSpeed(minion);
    if (effAs <= 0) {
      return;
    }

    if (minion.minionArchetype === 'bomber' && !hasActiveStatus(minion, 'silence')) {
      this.detonateBomber(minion);
      if (minion.alive) {
        this.handleUnitDeath(minion, minion.id, minion);
      }
      return;
    }

    if (
      minion.minionArchetype === 'ranged' ||
      minion.minionArchetype === 'siege' ||
      minion.minionArchetype === 'flying' ||
      minion.minionArchetype === 'healer' ||
      minion.attackRange > 110
    ) {
      const dx = target.pos.x - minion.pos.x;
      const dy = target.pos.y - minion.pos.y;
      const d = Math.hypot(dx, dy);
      const vx = d > 1e-6 ? (dx / d) * RANGED_MINION_PROJ_SPEED : 0;
      const vy = d > 1e-6 ? (dy / d) * RANGED_MINION_PROJ_SPEED : 0;

      this.spawnProjectile({
        team: minion.team,
        sourceId: minion.id,
        targetId: target.id,
        pos: cloneVec2(minion.pos),
        vel: { x: vx, y: vy },
        speed: RANGED_MINION_PROJ_SPEED,
        radius: 5,
        damage: minion.attackDamage,
        damageType: 'physical',
        ttlTicks: 90,
        color: minion.accentColor,
      });
    } else {
      this.applyDamage({
        sourceId: minion.id,
        targetId: target.id,
        amount: minion.attackDamage,
        damageType: 'physical',
      });
    }

    minion.attackCooldownTicks = Math.max(1, Math.round(SIM_TICK_RATE / effAs));
  }

  private moveUnitToward(unit: UnitState, dest: Vec2): void {
    let speed = getEffectiveMoveSpeed(unit);
    if (speed <= 0) {
      unit.vel.x = 0;
      unit.vel.y = 0;
      return;
    }
    if (
      unit.kind === 'hero' &&
      unit.team === 'ally' &&
      !unit.isPlayer &&
      this.hasDoctrine('companion_protocol')
    ) {
      speed = Math.min(
        unit.moveSpeed * MAX_MOVE_SPEED_MULT,
        speed * DOCTRINE_PARAMS.companionMoveSpeedMult,
      );
    }

    const dx = dest.x - unit.pos.x;
    const dy = dest.y - unit.pos.y;
    const d = Math.hypot(dx, dy);
    if (d <= 1e-6) {
      unit.vel.x = 0;
      unit.vel.y = 0;
      return;
    }

    const nx = dx / d;
    const ny = dy / d;
    const step = Math.min(d, speed * SIM_DT);
    unit.vel.x = nx * speed;
    unit.vel.y = ny * speed;
    unit.facing = Math.atan2(ny, nx);
    unit.pos.x += nx * step;
    unit.pos.y += ny * step;
    clampPosInPlace(unit.pos, unit.radius, this.mode);
  }

  private updateTowers(): void {
    const livingAllyHeroes = this.livingAllyHeroesScratch;
    livingAllyHeroes.length = 0;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (u.kind === 'hero' && u.team === 'ally' && u.alive) {
        livingAllyHeroes.push(u);
      }
    }

    for (let i = 0; i < this.units.length; i++) {
      const tower = this.units[i];
      if (tower.kind !== 'tower' || !tower.alive) {
        continue;
      }
      if (tower.attackCooldownTicks > 0 || hasActiveStatus(tower, 'stun')) {
        continue;
      }

      const target = this.acquireTowerTarget(tower, livingAllyHeroes);
      if (!target) {
        continue;
      }

      let effAs = getEffectiveAttackSpeed(tower);
      if (effAs <= 0) {
        continue;
      }
      const hasRapidTurrets = tower.team === 'ally' && this.hasDoctrine('rapid_turrets');
      if (hasRapidTurrets) {
        effAs = Math.min(MAX_DOCTRINE_ATTACK_SPEED, effAs * DOCTRINE_PARAMS.rapidTurretsAsMult);
      }
      if (this.tick < (this.towerHexUntilTick.get(tower.id) ?? 0)) {
        effAs *= SPIRE_HEX_AS_SLOW_MULT;
      }

      const dx = target.pos.x - tower.pos.x;
      const dy = target.pos.y - tower.pos.y;
      const d = Math.hypot(dx, dy);
      tower.facing = Math.atan2(dy, dx);

      let isSplashShot = false;
      if (hasRapidTurrets) {
        const nextShot = (this.doctrineTowerShotCount.get(tower.id) ?? 0) + 1;
        this.doctrineTowerShotCount.set(tower.id, nextShot);
        isSplashShot = nextShot % DOCTRINE_PARAMS.rapidTurretsSplashEveryN === 0;
      }

      const projId = this.spawnProjectile({
        team: tower.team,
        sourceId: tower.id,
        targetId: target.id,
        pos: cloneVec2(tower.pos),
        vel: {
          x: d > 1e-6 ? (dx / d) * TOWER_PROJ_SPEED : 0,
          y: d > 1e-6 ? (dy / d) * TOWER_PROJ_SPEED : -TOWER_PROJ_SPEED,
        },
        speed: TOWER_PROJ_SPEED,
        radius: isSplashShot ? 9 : 7,
        damage: tower.attackDamage,
        damageType: 'physical',
        ttlTicks: 90,
        color: isSplashShot ? 0xffe484 : 0xf7b731,
      });
      if (isSplashShot) {
        this.doctrineSplashProjectileIds.add(projId);
      }

      tower.attackCooldownTicks = Math.max(1, Math.round(SIM_TICK_RATE / effAs));
    }
  }

  private acquireTowerTarget(
    tower: UnitState,
    livingAllyHeroes: readonly UnitState[],
  ): UnitState | null {
    let bestPriority: UnitState | null = null;
    let bestPriorityDist = Infinity;
    let bestAny: UnitState | null = null;
    let bestAnyDist = Infinity;
    const tx = tower.pos.x;
    const ty = tower.pos.y;
    const range = tower.attackRange;
    const rangeSq = range * range;
    const protectSq = TOWER_HERO_PROTECT_RANGE * TOWER_HERO_PROTECT_RANGE;

    const considerTowerTarget = (enemy: UnitState): void => {
      if (!enemy.alive || enemy.kind === 'beast' || !isHostile(tower.team, enemy.team)) {
        return;
      }
      const dx = enemy.pos.x - tx;
      const dy = enemy.pos.y - ty;
      if (dx > range || dx < -range || dy > range || dy < -range) {
        return;
      }
      const dSq = dx * dx + dy * dy;
      if (dSq > rangeSq) {
        return;
      }
      const d = Math.sqrt(dSq);

      if (
        bestAny === null ||
        d < bestAnyDist ||
        (d === bestAnyDist && enemy.id < bestAny.id)
      ) {
        bestAny = enemy;
        bestAnyDist = d;
      }

      let nearHero = false;
      for (let h = 0; h < livingAllyHeroes.length; h++) {
        const hx = enemy.pos.x - livingAllyHeroes[h].pos.x;
        const hy = enemy.pos.y - livingAllyHeroes[h].pos.y;
        if (hx * hx + hy * hy <= protectSq) {
          nearHero = true;
          break;
        }
      }

      if (
        nearHero &&
        (bestPriority === null ||
          d < bestPriorityDist ||
          (d === bestPriorityDist && enemy.id < bestPriority.id))
      ) {
        bestPriority = enemy;
        bestPriorityDist = d;
      }
    };

    this.forEachHostileInAabb(
      tx - range,
      ty - range,
      tx + range,
      ty + range,
      tower.team,
      false,
      considerTowerTarget,
    );

    return bestPriority ?? bestAny;
  }

  private updateProjectiles(): void {
    const remaining: ProjectileState[] = [];
    const initialCount = this.projectiles.length;

    for (let i = 0; i < initialCount; i++) {
      const proj = this.projectiles[i];
      if (proj.ttlTicks <= 0) {
        this.projectileLastTargetPos.delete(proj.id);
        this.doctrineSplashProjectileIds.delete(proj.id);
        continue;
      }

      const stepDist = proj.speed * SIM_DT;

      if (proj.targetId !== null) {
        const target = this.unitById.get(proj.targetId);
        if (target && target.alive) {
          const cachedLast = this.projectileLastTargetPos.get(proj.id);
          if (cachedLast) {
            cachedLast.x = target.pos.x;
            cachedLast.y = target.pos.y;
          } else {
            this.projectileLastTargetPos.set(proj.id, cloneVec2(target.pos));
          }
          const dx = target.pos.x - proj.pos.x;
          const dy = target.pos.y - proj.pos.y;
          const d = Math.hypot(dx, dy);
          const hitDist = target.radius + proj.radius;

          if (d <= hitDist || d <= stepDist + hitDist) {
            proj.pos.x = target.pos.x;
            proj.pos.y = target.pos.y;
            this.resolveProjectileImpact(proj, target);
            this.projectileLastTargetPos.delete(proj.id);
            this.doctrineSplashProjectileIds.delete(proj.id);
            continue;
          }

          const nx = dx / d;
          const ny = dy / d;
          proj.vel.x = nx * proj.speed;
          proj.vel.y = ny * proj.speed;
          proj.pos.x += nx * stepDist;
          proj.pos.y += ny * stepDist;
          proj.ttlTicks -= 1;
          if (proj.ttlTicks > 0) {
            remaining.push(proj);
          } else {
            this.projectileLastTargetPos.delete(proj.id);
            this.doctrineSplashProjectileIds.delete(proj.id);
          }
        } else {
          // Target died in flight: fly to last known position and dissipate
          const lastPos = this.projectileLastTargetPos.get(proj.id);
          if (!lastPos) {
            this.projectileLastTargetPos.delete(proj.id);
            this.doctrineSplashProjectileIds.delete(proj.id);
            continue;
          }
          const dx = lastPos.x - proj.pos.x;
          const dy = lastPos.y - proj.pos.y;
          const d = Math.hypot(dx, dy);
          if (d <= stepDist + proj.radius) {
            this.projectileLastTargetPos.delete(proj.id);
            this.doctrineSplashProjectileIds.delete(proj.id);
            continue;
          }
          const nx = dx / d;
          const ny = dy / d;
          proj.vel.x = nx * proj.speed;
          proj.vel.y = ny * proj.speed;
          proj.pos.x += nx * stepDist;
          proj.pos.y += ny * stepDist;
          proj.ttlTicks -= 1;
          if (proj.ttlTicks > 0) {
            remaining.push(proj);
          } else {
            this.projectileLastTargetPos.delete(proj.id);
            this.doctrineSplashProjectileIds.delete(proj.id);
          }
        }
      } else {
        // Linear skillshot
        const prevPos = this.projPrevPosScratch;
        prevPos.x = proj.pos.x;
        prevPos.y = proj.pos.y;
        proj.pos.x += proj.vel.x * SIM_DT;
        proj.pos.y += proj.vel.y * SIM_DT;
        const nextPos = proj.pos;

        let consumed = false;
        if (Number.isFinite(proj.damage) && proj.damage > 0) {
          const hitIds = proj.hitIds ?? (proj.hitIds = []);
          const projSource = this.unitById.get(proj.sourceId);
          const segMinX = prevPos.x < nextPos.x ? prevPos.x : nextPos.x;
          const segMaxX = prevPos.x > nextPos.x ? prevPos.x : nextPos.x;
          const segMinY = prevPos.y < nextPos.y ? prevPos.y : nextPos.y;
          const segMaxY = prevPos.y > nextPos.y ? prevPos.y : nextPos.y;
          const useHitSet = hitIds.length >= 6;
          if (useHitSet) {
            this.projHitIdSetScratch.clear();
            for (let h = 0; h < hitIds.length; h++) {
              this.projHitIdSetScratch.add(hitIds[h]);
            }
          }

          if (proj.piercing) {
            const hits = this.projHitsScratch;
            hits.length = 0;
            this.forEachHostileInAabb(
              segMinX - proj.radius,
              segMinY - proj.radius,
              segMaxX + proj.radius,
              segMaxY + proj.radius,
              proj.team,
              true,
              (unit) => {
                const hitR = unit.radius + proj.radius;
                if (
                  unit.pos.x + hitR < segMinX ||
                  unit.pos.x - hitR > segMaxX ||
                  unit.pos.y + hitR < segMinY ||
                  unit.pos.y - hitR > segMaxY
                ) {
                  return;
                }
                if (
                  hitIds.length > 0 &&
                  (useHitSet ? this.projHitIdSetScratch.has(unit.id) : hitIds.includes(unit.id))
                ) {
                  return;
                }
                if (
                  unit.kind === 'beast' &&
                  !this.canHostileAffectBeast(unit, projSource, proj.pos, false)
                ) {
                  return;
                }
                const tEnter = rayCircleEntryT(unit.pos, hitR, prevPos, nextPos);
                if (tEnter !== null) {
                  hits.push({ unit, tEnter });
                }
              },
            );
            if (hits.length > 1) {
              hits.sort((a, b) => a.tEnter - b.tEnter || a.unit.id - b.unit.id);
            }
            for (let h = 0; h < hits.length; h++) {
              const unit = hits[h].unit;
              if (!unit.alive) {
                continue;
              }
              hitIds.push(unit.id);
              this.resolveProjectileImpact(proj, unit);
            }
            hits.length = 0;
          } else {
            // Non-piercing skillshot hits the unit whose hitbox is entered earliest along prevPos -> nextPos
            let firstHit: UnitState | null = null;
            let firstHitT = Infinity;
            let firstHitDistSq = Infinity;
            this.forEachHostileInAabb(
              segMinX - proj.radius,
              segMinY - proj.radius,
              segMaxX + proj.radius,
              segMaxY + proj.radius,
              proj.team,
              true,
              (unit) => {
                const hitR = unit.radius + proj.radius;
                if (
                  unit.pos.x + hitR < segMinX ||
                  unit.pos.x - hitR > segMaxX ||
                  unit.pos.y + hitR < segMinY ||
                  unit.pos.y - hitR > segMaxY
                ) {
                  return;
                }
                if (
                  hitIds.length > 0 &&
                  (useHitSet ? this.projHitIdSetScratch.has(unit.id) : hitIds.includes(unit.id))
                ) {
                  return;
                }
                if (
                  unit.kind === 'beast' &&
                  !this.canHostileAffectBeast(unit, projSource, proj.pos, false)
                ) {
                  return;
                }
                const tEnter = rayCircleEntryT(unit.pos, hitR, prevPos, nextPos);
                if (tEnter !== null) {
                  const dx = unit.pos.x - prevPos.x;
                  const dy = unit.pos.y - prevPos.y;
                  const dSq = dx * dx + dy * dy;
                  if (
                    firstHit === null ||
                    tEnter < firstHitT - 1e-9 ||
                    (Math.abs(tEnter - firstHitT) <= 1e-9 &&
                      (dSq < firstHitDistSq || (dSq === firstHitDistSq && unit.id < firstHit.id)))
                  ) {
                    firstHit = unit;
                    firstHitT = tEnter;
                    firstHitDistSq = dSq;
                  }
                }
              },
            );
            if (firstHit) {
              const hitUnit: UnitState = firstHit;
              hitIds.push(hitUnit.id);
              this.resolveProjectileImpact(proj, hitUnit);
              consumed = true;
            }
          }
        }

        if (consumed) {
          this.projectileLastTargetPos.delete(proj.id);
          this.doctrineSplashProjectileIds.delete(proj.id);
          continue;
        }

        if (
          proj.pos.x < -100 ||
          proj.pos.x > MAP_WIDTH + 100 ||
          proj.pos.y < -100 ||
          proj.pos.y > MAP_HEIGHT + 100
        ) {
          this.projectileLastTargetPos.delete(proj.id);
          this.doctrineSplashProjectileIds.delete(proj.id);
          continue;
        }

        proj.ttlTicks -= 1;
        if (proj.ttlTicks > 0) {
          remaining.push(proj);
        } else {
          this.projectileLastTargetPos.delete(proj.id);
          this.doctrineSplashProjectileIds.delete(proj.id);
        }
      }
    }

    // Preserve any new projectiles spawned by impact callbacks for the next tick
    for (let i = initialCount; i < this.projectiles.length; i++) {
      remaining.push(this.projectiles[i]);
    }

    this.projectiles = remaining;
  }

  private resolveProjectileImpact(proj: ProjectileState, hitUnit: UnitState): void {
    const hasVel = Math.abs(proj.vel.x) > 1e-6 || Math.abs(proj.vel.y) > 1e-6;
    const impactOrigin: Vec2 | undefined = hasVel
      ? { x: hitUnit.pos.x - proj.vel.x, y: hitUnit.pos.y - proj.vel.y }
      : undefined;
    if (proj.aoeRadius && proj.aoeRadius > 0) {
      const center = cloneVec2(hitUnit.pos);
      const targets = this.getHostileUnitsInRadius(center, proj.aoeRadius, proj.team);
      for (let i = 0; i < targets.length; i++) {
        const origin = targets[i].id === hitUnit.id ? impactOrigin : center;
        this.applyDamage(
          {
            sourceId: proj.sourceId,
            targetId: targets[i].id,
            amount: proj.damage,
            damageType: proj.damageType,
            ...(proj.sourceKind !== undefined ? { sourceKind: proj.sourceKind } : {}),
            ...(origin !== undefined ? { originPos: origin } : {}),
          },
          proj.team,
        );
      }
    } else {
      const isRapidSplash = this.doctrineSplashProjectileIds.delete(proj.id);
      const splashCenter = isRapidSplash ? cloneVec2(hitUnit.pos) : null;
      const splashTargets =
        isRapidSplash && splashCenter
          ? this.getHostileUnitsInRadius(
              splashCenter,
              DOCTRINE_PARAMS.rapidTurretsSplashRadius,
              proj.team,
            )
          : null;
      this.applyDamage(
        {
          sourceId: proj.sourceId,
          targetId: hitUnit.id,
          amount: proj.damage,
          damageType: proj.damageType,
          ...(proj.sourceKind !== undefined ? { sourceKind: proj.sourceKind } : {}),
          ...(impactOrigin !== undefined ? { originPos: impactOrigin } : {}),
        },
        proj.team,
      );
      if (isRapidSplash && splashCenter && splashTargets) {
        const splashDamage = proj.damage * DOCTRINE_PARAMS.rapidTurretsSplashRatio;
        for (let i = 0; i < splashTargets.length; i++) {
          const other = splashTargets[i];
          if (other.id === hitUnit.id || !other.alive || other.kind === 'beast') {
            continue;
          }
          this.applyDamage(
            {
              sourceId: proj.sourceId,
              targetId: other.id,
              amount: splashDamage,
              damageType: proj.damageType,
              originPos: splashCenter,
            },
            proj.team,
          );
        }
        this.spawnZone({
          team: proj.team,
          sourceId: proj.sourceId,
          pos: splashCenter,
          radius: DOCTRINE_PARAMS.rapidTurretsSplashRadius,
          remainingTicks: 10,
          totalTicks: 10,
          color: 0xf6c95b,
          isDangerToPlayer: false,
          label: '连弩溅射',
        });
      }
    }
  }

  private updateZones(): void {
    if (this.zones.length === 0) {
      return;
    }
    const remaining: ZoneEffectState[] = [];
    const zoneTargets = this.zoneTargetsScratch;

    for (let i = 0; i < this.zones.length; i++) {
      const zone = this.zones[i];
      if (zone.remainingTicks <= 0) {
        this.zoneCreatedTick.delete(zone.id);
        this.zoneSlowStatusByZone.delete(zone.id);
        continue;
      }
      if (this.zoneCreatedTick.get(zone.id) === this.tick) {
        remaining.push(zone);
        continue;
      }

      zone.remainingTicks -= 1;
      const elapsed = zone.totalTicks - zone.remainingTicks;
      const dmgType: DamageType = zone.damageType ?? 'magic';

      if (zone.remainingTicks > 0 && zone.slowMagnitude && zone.slowMagnitude > 0) {
        this.fillHostileUnitsInRadius(zone.pos, zone.radius, zone.team, zoneTargets);
        const slowDuration = Math.max(1, Math.min(4, zone.remainingTicks));
        const minZoneSlowTicks = zone.remainingTicks >= 2 ? 2 : 1;
        let trackedMap = this.zoneSlowStatusByZone.get(zone.id);
        if (!trackedMap) {
          trackedMap = new Map<EntityId, string>();
          this.zoneSlowStatusByZone.set(zone.id, trackedMap);
        }
        for (let u = 0; u < zoneTargets.length; u++) {
          const target = zoneTargets[u];
          if (target.kind === 'tower' || target.kind === 'beacon') {
            continue;
          }
          const trackedStatusId = trackedMap.get(target.id);
          let existing: StatusEffect | undefined;
          if (trackedStatusId !== undefined) {
            for (let sIdx = 0; sIdx < target.statuses.length; sIdx++) {
              const st = target.statuses[sIdx];
              if (st.id === trackedStatusId && st.remainingTicks > 0) {
                existing = st;
                break;
              }
            }
          }
          if (existing) {
            const rawTenacity = target.tenacity ?? 0;
            const tenacity = Number.isFinite(rawTenacity)
              ? Math.max(0, Math.min(MAX_TENACITY, rawTenacity))
              : 0;
            const refreshTicks = Math.max(
              minZoneSlowTicks,
              Math.round(slowDuration * (1 - tenacity)),
            );
            existing.remainingTicks = Math.max(existing.remainingTicks, refreshTicks);
          } else {
            const created = this.applyStatus(
              target.id,
              {
                kind: 'slow',
                sourceId: zone.sourceId,
                remainingTicks: slowDuration,
                magnitude: zone.slowMagnitude,
              },
              minZoneSlowTicks,
            );
            if (created) {
              trackedMap.set(target.id, created.id);
            }
          }
        }
        zoneTargets.length = 0;
      }

      if (zone.dps && zone.dps > 0 && elapsed > 0 && elapsed % ZONE_DPS_INTERVAL_TICKS === 0) {
        this.fillHostileUnitsInRadius(zone.pos, zone.radius, zone.team, zoneTargets);
        const tickDamage = zone.dps * 0.25;
        for (let u = 0; u < zoneTargets.length; u++) {
          this.applyDamage(
            {
              sourceId: zone.sourceId,
              targetId: zoneTargets[u].id,
              amount: tickDamage,
              damageType: dmgType,
              sourceKind: 'skill',
              originPos: zone.pos,
            },
            zone.team,
          );
        }
        zoneTargets.length = 0;
      }

      if (zone.remainingTicks <= 0) {
        if (
          (zone.detonateDamage && zone.detonateDamage > 0) ||
          (zone.detonateRootTicks && zone.detonateRootTicks > 0)
        ) {
          const inside = this.getHostileUnitsInRadius(zone.pos, zone.radius, zone.team);
          for (let u = 0; u < inside.length; u++) {
            const target = inside[u];
            if (zone.detonateDamage && zone.detonateDamage > 0) {
              this.applyDamage(
                {
                  sourceId: zone.sourceId,
                  targetId: target.id,
                  amount: zone.detonateDamage,
                  damageType: dmgType,
                  sourceKind: 'skill',
                  originPos: zone.pos,
                },
                zone.team,
              );
            }
            if (target.alive && zone.detonateRootTicks && zone.detonateRootTicks > 0) {
              this.applyStatus(target.id, {
                kind: 'root',
                sourceId: zone.sourceId,
                remainingTicks: zone.detonateRootTicks,
                magnitude: 1,
              });
            }
          }
        }
        this.zoneCreatedTick.delete(zone.id);
        this.zoneSlowStatusByZone.delete(zone.id);
        continue;
      }

      remaining.push(zone);
    }

    this.zones = remaining;
  }

  private checkWinLossAndWaveClear(): void {
    const beacon = this.unitById.get(this.beaconId);
    if (!beacon || !beacon.alive || beacon.hp <= 0) {
      this.phase = 'defeat';
      this.phaseRemainingTicks = 0;
      this.emitEvent({
        type: 'phase_change',
        tick: this.tick,
        phase: 'defeat',
        wave: this.wave,
      });
      this.emitEvent({
        type: 'game_over',
        tick: this.tick,
        result: 'defeat',
        wave: this.wave,
      });
      this.hooks?.onWavePhaseChange?.(this.ctx, 'defeat', this.wave);
      return;
    }

    if (this.phase !== 'wave') {
      return;
    }
    if (this.waveSquadsSpawned < this.waveTotalSquads) {
      return;
    }

    for (let i = 0; i < this.units.length; i++) {
      const unit = this.units[i];
      if (unit.alive && unit.team === 'enemy') {
        return;
      }
    }

    // All enemy squads spawned and all enemy units defeated!
    if (this.wave >= this.maxWaves) {
      this.phase = 'victory';
      this.phaseRemainingTicks = 0;
      this.emitEvent({
        type: 'phase_change',
        tick: this.tick,
        phase: 'victory',
        wave: this.wave,
      });
      this.emitEvent({
        type: 'game_over',
        tick: this.tick,
        result: 'victory',
        wave: this.wave,
      });
      this.hooks?.onWavePhaseChange?.(this.ctx, 'victory', this.wave);
      return;
    }

    const hasBountyWarrant = this.hasDoctrine('bounty_warrant');
    const rawInterest = hasBountyWarrant
      ? Math.min(
          DOCTRINE_PARAMS.bountyMaxWaveInterest,
          Math.floor(this.economy.gold / 100) * DOCTRINE_PARAMS.bountyInterestPer100,
        )
      : Math.min(MAX_WAVE_INTEREST, Math.floor(this.economy.gold / 100) * 5);
    const interest =
      this.mutatorConfig.waveInterestMult === 1
        ? rawInterest
        : Math.round(rawInterest * this.mutatorConfig.waveInterestMult);
    let livingTowers = 0;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (u.kind === 'tower' && u.team === 'ally') {
        if (u.alive) {
          livingTowers += 1;
        } else if ((u.towerRebuildWavesLeft ?? 0) > 0) {
          const nextWavesLeft = (u.towerRebuildWavesLeft ?? 1) - 1;
          u.towerRebuildWavesLeft = nextWavesLeft;
          if (nextWavesLeft === 0) {
            u.alive = true;
            u.hp = u.maxHp;
            u.shield = 0;
            u.statuses = [];
            u.attackCooldownTicks = 0;
            this.towerHexUntilTick.delete(u.id);
            const remainingBeastTicks = this.teamBeastBuffUntilTick - this.tick;
            if (remainingBeastTicks > 0) {
              this.applyOrRefreshBeastBuff(u, remainingBeastTicks);
            }
            const remainingAltarTicks = this.altarAllyBuffUntilTick - this.tick;
            if (
              this.altarOwner === 'ally' &&
              this.altarBuffRemainingTicks > 0 &&
              remainingAltarTicks > 0
            ) {
              this.upsertDoctrineStatus(
                u,
                this.beaconId,
                'attack_speed_buff',
                ALTAR_ALLY_AS_BUFF,
                remainingAltarTicks,
              );
            }
            // [R7-BUG-2] Eject any living non-flying units standing on the newly rebuilt tower plinth
            for (let j = 0; j < this.units.length; j++) {
              const other = this.units[j];
              if (other.alive && !other.flying && other.kind !== 'tower' && other.kind !== 'beacon') {
                this.ejectUnitFromLivingStructures(other, [u]);
              }
            }
            const rebuiltLane = u.lane ?? 'mid';
            const rebuiltTier = u.towerTier ?? 'outer';
            this.laneTelemetry[rebuiltLane].towersRebuilt += 1;
            this.laneTelemetry[rebuiltLane].tiers[rebuiltTier].rebuiltCount += 1;
            this.emitEvent({
              type: 'tower_rebuilt',
              tick: this.tick,
              towerId: u.id,
              lane: rebuiltLane,
              tier: rebuiltTier,
              pos: cloneVec2(u.pos),
            });
          }
        }
      }
    }
    const towerBonus = livingTowers * TOWER_SURVIVAL_BONUS;

    this.economy.lastWaveInterest = interest;
    if (interest > 0) {
      this.addGold(interest, 'wave_interest');
    }
    if (towerBonus > 0) {
      this.addGold(towerBonus, 'tower_survival_bonus');
    }

    this.wave += 1;
    this.phase = 'prep';
    this.phaseRemainingTicks =
      this.mode === 'm0_single_lane' ? PREP_DURATION_TICKS : STANDARD_PREP_DURATION_TICKS;

    // Immediately drop Altar-only beacon_resonance membership when leaving wave phase so
    // the first tick of prep never leaks stale Altar Armor/MR/manaRegen.
    if (this.mapConfig.altar !== null) {
      this.pruneDoctrineResonanceMembership();
    }

    if (
      this.mode === 'standard_three_lane' &&
      isDoctrineOfferWave(this.wave) &&
      !this.offeredDoctrineWaves.has(this.wave)
    ) {
      this.offeredDoctrineWaves.add(this.wave);
      const options = rollDoctrineOffer(
        this.rng.seed,
        this.wave,
        this.mapId,
        this.activeDoctrines,
      );
      if (options.length > 0) {
        this.pendingDoctrineOffer = { wave: this.wave, options };
      }
    }

    this.emitEvent({
      type: 'phase_change',
      tick: this.tick,
      phase: 'prep',
      wave: this.wave,
    });
    this.hooks?.onWavePhaseChange?.(this.ctx, 'prep', this.wave);
  }

  private cancelZoneById(zoneId: EntityId): void {
    this.zoneSlowStatusByZone.delete(zoneId);
    for (let z = 0; z < this.zones.length; z++) {
      if (this.zones[z].id === zoneId) {
        this.zones[z].remainingTicks = 0;
        return;
      }
    }
  }

  private applyOrRefreshTowerHexZone(tower: UnitState): void {
    for (let z = 0; z < this.zones.length; z++) {
      const zn = this.zones[z];
      if (zn.sourceId === tower.id && zn.label === '塔基蚀弱' && zn.remainingTicks > 0) {
        zn.remainingTicks = SPIRE_HEX_DEBUFF_TICKS;
        zn.totalTicks = SPIRE_HEX_DEBUFF_TICKS;
        // [R7-BUG-9b] Mark refreshed on current tick so updateZones skips immediate same-tick decrement
        this.zoneCreatedTick.set(zn.id, this.tick);
        return;
      }
    }
    this.spawnZone({
      team: 'enemy',
      sourceId: tower.id,
      pos: cloneVec2(tower.pos),
      radius: tower.radius + 22,
      remainingTicks: SPIRE_HEX_DEBUFF_TICKS,
      totalTicks: SPIRE_HEX_DEBUFF_TICKS,
      color: 0x9b4dff,
      isDangerToPlayer: false,
      label: '塔基蚀弱',
    });
  }

  /**
   * Drives a Phase-3 Rift Spire-Hexer (`夜潮蚀塔使`).
   * Returns `true` when the Hexer is actively channeling this tick (suppresses movement & basic attack).
   */
  private updateSpireHexer(hexer: UnitState): boolean {
    const channel = this.hexerChannels.get(hexer.id);
    if (channel) {
      const tower = this.unitById.get(channel.targetTowerId);
      if (!tower || !tower.alive) {
        this.cancelZoneById(channel.zoneId);
        this.hexerChannels.delete(hexer.id);
        this.hexerCooldownTicks.set(hexer.id, 30);
        return false;
      }

      const interruptedByCc =
        hasActiveStatus(hexer, 'stun') ||
        hasActiveStatus(hexer, 'silence') ||
        this.getActiveHostileTaunter(hexer) !== null;
      const brokenTether = dist(hexer.pos, tower.pos) > SPIRE_HEX_TETHER_BREAK_RANGE;

      if (interruptedByCc || brokenTether) {
        this.cancelZoneById(channel.zoneId);
        this.hexerChannels.delete(hexer.id);
        this.hexerCooldownTicks.set(hexer.id, SPIRE_HEX_INTERRUPT_COOLDOWN_TICKS);
        this.spawnZone({
          team: 'enemy',
          sourceId: hexer.id,
          pos: cloneVec2(hexer.pos),
          radius: 44,
          remainingTicks: 24,
          totalTicks: 24,
          color: 0x70e4ff,
          isDangerToPlayer: false,
          label: '蚀塔打断',
        });
        return false;
      }

      hexer.vel.x = 0;
      hexer.vel.y = 0;
      hexer.facing = Math.atan2(tower.pos.y - hexer.pos.y, tower.pos.x - hexer.pos.x);
      channel.remainingTicks -= 1;

      if (channel.remainingTicks <= 0) {
        this.cancelZoneById(channel.zoneId);
        this.hexerChannels.delete(hexer.id);
        this.hexerCooldownTicks.set(hexer.id, SPIRE_HEX_COOLDOWN_TICKS);
        const prevUntil = this.towerHexUntilTick.get(tower.id) ?? 0;
        const nextUntil = this.tick + SPIRE_HEX_DEBUFF_TICKS;
        this.towerHexUntilTick.set(tower.id, nextUntil > prevUntil ? nextUntil : prevUntil);
        this.applyOrRefreshTowerHexZone(tower);
      }
      return true;
    }

    const cd = (this.hexerCooldownTicks.get(hexer.id) ?? 0) - 1;
    if (cd > 0) {
      this.hexerCooldownTicks.set(hexer.id, cd);
      return false;
    }
    this.hexerCooldownTicks.set(hexer.id, 0);

    if (
      hasActiveStatus(hexer, 'stun') ||
      hasActiveStatus(hexer, 'silence') ||
      this.getActiveHostileTaunter(hexer) !== null
    ) {
      return false;
    }

    // Find closest living friendly tower within cast range (strictly preferring the Hexer's own lane)
    const maxRangeSq = SPIRE_HEX_CAST_RANGE * SPIRE_HEX_CAST_RANGE;
    let bestTower: UnitState | null = null;
    let bestSameLane = false;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.allyStructuresScratch.length; i++) {
      const s = this.allyStructuresScratch[i];
      if (!s.alive || s.kind !== 'tower') {
        continue;
      }
      const dx = s.pos.x - hexer.pos.x;
      const dy = s.pos.y - hexer.pos.y;
      const dSq = dx * dx + dy * dy;
      if (dSq > maxRangeSq) {
        continue;
      }
      const sameLane = s.lane === hexer.lane;
      if (
        !bestTower ||
        (sameLane && !bestSameLane) ||
        (sameLane === bestSameLane &&
          (dSq < bestDistSq || (dSq === bestDistSq && s.id < bestTower.id)))
      ) {
        bestTower = s;
        bestSameLane = sameLane;
        bestDistSq = dSq;
      }
    }

    if (!bestTower) {
      return false;
    }

    const zoneId = this.spawnZone({
      team: 'enemy',
      sourceId: hexer.id,
      pos: cloneVec2(bestTower.pos),
      radius: bestTower.radius + 24,
      remainingTicks: SPIRE_HEX_CHANNEL_TICKS + 2,
      totalTicks: SPIRE_HEX_CHANNEL_TICKS,
      color: 0xff3b5c,
      isDangerToPlayer: true,
      label: '蚀塔咏唱',
    });
    this.hexerChannels.set(hexer.id, {
      targetTowerId: bestTower.id,
      remainingTicks: SPIRE_HEX_CHANNEL_TICKS,
      zoneId,
    });
    hexer.vel.x = 0;
    hexer.vel.y = 0;
    hexer.facing = Math.atan2(bestTower.pos.y - hexer.pos.y, bestTower.pos.x - hexer.pos.x);
    return true;
  }

  /**
   * Drives a Phase-3b Summoner — Rift Caller (`夜隙唤潮者`).
   * Returns `true` when the Caller is actively channeling its summoning portal this tick.
   */
  private updateRiftCaller(caller: UnitState): boolean {
    const channel = this.callerChannels.get(caller.id);
    if (channel) {
      const interruptedByCc =
        hasActiveStatus(caller, 'stun') ||
        hasActiveStatus(caller, 'silence') ||
        this.getActiveHostileTaunter(caller) !== null;
      const brokenPortalLink = dist(caller.pos, channel.portalPos) > 220;
      if (interruptedByCc || brokenPortalLink) {
        this.cancelZoneById(channel.zoneId);
        this.callerChannels.delete(caller.id);
        this.callerCooldownTicks.set(caller.id, RIFT_CALLER_INTERRUPT_COOLDOWN_TICKS);
        this.spawnZone({
          team: 'enemy',
          sourceId: caller.id,
          pos: cloneVec2(caller.pos),
          radius: 46,
          remainingTicks: 24,
          totalTicks: 24,
          color: 0x70e4ff,
          isDangerToPlayer: false,
          label: '唤潮打断',
        });
        return false;
      }

      caller.vel.x = 0;
      caller.vel.y = 0;
      caller.facing = Math.atan2(
        channel.portalPos.y - caller.pos.y,
        channel.portalPos.x - caller.pos.x,
      );
      channel.remainingTicks -= 1;

      if (channel.remainingTicks <= 0) {
        this.cancelZoneById(channel.zoneId);
        this.callerChannels.delete(caller.id);
        this.callerCooldownTicks.set(caller.id, RIFT_CALLER_COOLDOWN_TICKS);

        const currentLive = this.callerLiveWispCounts.get(caller.id) ?? 0;
        const available = Math.max(0, RIFT_CALLER_MAX_ACTIVE_SUMMONS - currentLive);
        const toSpawn = Math.min(RIFT_CALLER_SUMMON_COUNT, available);

        if (toSpawn > 0) {
          const waveScale = this.getWaveScale();
          const lane = caller.lane ?? 'mid';
          const wpIdx = caller.waypointIndex ?? 1;
          const laneWaypoints = getLaneWaypointsForTeam(lane, 'enemy', this.mapId);
          this.spawnZone({
            team: 'enemy',
            sourceId: caller.id,
            pos: cloneVec2(channel.portalPos),
            radius: 56,
            remainingTicks: 24,
            totalTicks: 24,
            color: 0x9c6bff,
            isDangerToPlayer: false,
            label: '夜隙唤潮',
          });
          for (let i = 0; i < toSpawn; i++) {
            const frac = toSpawn === 1 ? 0 : (i / (toSpawn - 1)) * 2 - 1;
            const wispPos = clampToPlayableBounds(
              {
                x: channel.portalPos.x + frac * 24,
                y: channel.portalPos.y + (i % 2 === 0 ? -6 : 6),
              },
              10,
              this.mode,
            );
            const wispWpIdx = Math.max(wpIdx, findInitialWaypointIndex(wispPos, laneWaypoints));
            const wisp = createRiftWispMinion(
              this.allocateId(),
              lane,
              wispPos,
              waveScale,
              wispWpIdx,
            );
            this.applyMutatorToSpawnedEnemy(wisp);
            this.addUnit(wisp);
            this.wispOwnerById.set(wisp.id, caller.id);
          }
          this.callerLiveWispCounts.set(caller.id, currentLive + toSpawn);
        }
      }
      return true;
    }

    const cd = (this.callerCooldownTicks.get(caller.id) ?? 0) - 1;
    if (cd > 0) {
      this.callerCooldownTicks.set(caller.id, cd);
      return false;
    }
    this.callerCooldownTicks.set(caller.id, 0);

    if (
      caller.pos.y < RIFT_CALLER_ENGAGE_MIN_Y ||
      (this.callerLiveWispCounts.get(caller.id) ?? 0) >= RIFT_CALLER_MAX_ACTIVE_SUMMONS ||
      hasActiveStatus(caller, 'stun') ||
      hasActiveStatus(caller, 'silence') ||
      this.getActiveHostileTaunter(caller) !== null
    ) {
      return false;
    }

    const portalPos = clampToPlayableBounds(
      { x: caller.pos.x, y: caller.pos.y + RIFT_CALLER_PORTAL_OFFSET_Y },
      24,
      this.mode,
    );
    const zoneId = this.spawnZone({
      team: 'enemy',
      sourceId: caller.id,
      pos: portalPos,
      radius: 48,
      remainingTicks: RIFT_CALLER_CHANNEL_TICKS + 2,
      totalTicks: RIFT_CALLER_CHANNEL_TICKS,
      color: 0xff3b5c,
      isDangerToPlayer: true,
      label: '唤潮裂隙',
    });
    this.callerChannels.set(caller.id, {
      remainingTicks: RIFT_CALLER_CHANNEL_TICKS,
      zoneId,
      portalPos,
    });
    caller.vel.x = 0;
    caller.vel.y = 0;
    caller.facing = Math.atan2(portalPos.y - caller.pos.y, portalPos.x - caller.pos.x);
    return true;
  }

  private cancelUnitWindupZones(sourceId: EntityId): void {
    for (let z = 0; z < this.zones.length; z++) {
      const zn = this.zones[z];
      if (zn.sourceId === sourceId && !zn.dps && !zn.slowMagnitude) {
        zn.remainingTicks = 0;
      }
    }
  }

  private applyOrRefreshBeastBuff(unit: UnitState, durationTicks: number): void {
    if (!unit.alive || durationTicks <= 0) {
      return;
    }
    for (let i = 0; i < unit.statuses.length; i++) {
      const st = unit.statuses[i];
      if (st.kind === 'beast_buff') {
        st.remainingTicks = Math.max(st.remainingTicks, durationTicks);
        st.magnitude = Math.max(st.magnitude, BEAST_BUFF_MAGNITUDE);
        return;
      }
    }
    this.applyStatus(unit.id, {
      kind: 'beast_buff',
      sourceId: unit.id,
      remainingTicks: durationTicks,
      magnitude: BEAST_BUFF_MAGNITUDE,
    });
  }

  private getDoctrineBonusDefense(target: UnitState, damageType: DamageType): number {
    if (
      this.activeDoctrines.length === 0 ||
      target.kind !== 'hero' ||
      target.team !== 'ally' ||
      damageType === 'true'
    ) {
      return 0;
    }
    let bonus = 0;
    if (this.doctrineResonanceActiveHeroes.has(target.id)) {
      bonus +=
        damageType === 'physical'
          ? DOCTRINE_PARAMS.resonanceBonusArmor
          : DOCTRINE_PARAMS.resonanceBonusMr;
    }
    if (!target.isPlayer && this.hasDoctrine('companion_protocol')) {
      bonus +=
        damageType === 'physical'
          ? DOCTRINE_PARAMS.companionBonusArmor
          : DOCTRINE_PARAMS.companionBonusMr;
    }
    return bonus;
  }

  private upsertDoctrineStatus(
    unit: UnitState,
    sourceId: EntityId,
    kind: StatusEffectKind,
    magnitude: number,
    durationTicks: number,
  ): void {
    if (!unit.alive || durationTicks <= 0 || !Number.isFinite(magnitude) || magnitude <= 0) {
      return;
    }
    for (let i = 0; i < unit.statuses.length; i++) {
      const st = unit.statuses[i];
      if (st.kind === kind && st.sourceId === sourceId) {
        st.remainingTicks = Math.max(st.remainingTicks, durationTicks);
        st.magnitude = Math.max(st.magnitude, magnitude);
        if (kind === 'shield') {
          recomputeUnitShield(unit);
        }
        return;
      }
    }
    this.applyStatus(unit.id, {
      kind,
      sourceId,
      remainingTicks: durationTicks,
      magnitude,
    });
  }

  private triggerUltAftershock(): void {
    const duration = DOCTRINE_PARAMS.ultAftershockDurationTicks;
    this.doctrineUltAftershockUntilTick = Math.max(
      this.doctrineUltAftershockUntilTick,
      this.tick + duration,
    );
    for (let i = 0; i < this.units.length; i++) {
      const unit = this.units[i];
      if (unit.alive && unit.kind === 'hero' && unit.team === 'ally') {
        this.upsertDoctrineStatus(
          unit,
          DOCTRINE_SOURCE_ULT_AS,
          'attack_speed_buff',
          DOCTRINE_PARAMS.ultAftershockAsBonus,
          duration,
        );
      }
    }
  }

  private classifyAmbushZone(pos: Vec2, prevZone: AmbushMapZone | undefined): AmbushMapZone {
    const x = pos.x;
    if (x < 310) return 'left';
    if (x > 890) return 'right';
    if (this.mapId === 'twin_altar') {
      if (x >= 360 && x <= 840) return 'woodland';
      return prevZone ?? (x < 600 ? 'left' : 'right');
    }
    if (x >= 490 && x <= 710) return 'mid';
    if ((x >= 360 && x <= 450) || (x >= 750 && x <= 840)) return 'woodland';
    if (prevZone) return prevZone;
    return x < 400 ? 'left' : x > 800 ? 'right' : 'mid';
  }

  private pruneDoctrineResonanceMembership(): void {
    if (this.doctrineResonanceActiveHeroes.size === 0) {
      return;
    }
    const towerRadiusSq =
      DOCTRINE_PARAMS.resonanceTowerRadius * DOCTRINE_PARAMS.resonanceTowerRadius;
    const altar = this.mapConfig.altar;
    const altarActiveForAlly =
      altar !== null && this.phase === 'wave' && this.wave >= 2 && this.altarOwner === 'ally';
    const altarRadius = altar ? altar.radius + DOCTRINE_PARAMS.resonanceAltarExtraRadius : 0;
    const altarRadiusSq = altarRadius * altarRadius;

    for (const heroId of this.doctrineResonanceActiveHeroes) {
      const hero = this.unitById.get(heroId);
      let stillInRange = false;
      if (hero && hero.alive) {
        if (altarActiveForAlly && altar) {
          const adx = hero.pos.x - altar.pos.x;
          const ady = hero.pos.y - altar.pos.y;
          if (adx * adx + ady * ady <= altarRadiusSq) {
            stillInRange = true;
          }
        }
        if (!stillInRange) {
          for (let j = 0; j < this.units.length; j++) {
            const tw = this.units[j];
            if (!tw.alive || tw.kind !== 'tower' || tw.team !== 'ally') {
              continue;
            }
            const tdx = hero.pos.x - tw.pos.x;
            const tdy = hero.pos.y - tw.pos.y;
            if (tdx * tdx + tdy * tdy <= towerRadiusSq) {
              stillInRange = true;
              break;
            }
          }
        }
      }
      if (!stillInRange) {
        this.doctrineResonanceActiveHeroes.delete(heroId);
      }
    }
  }

  private updateDoctrineAuras(): void {
    if (this.activeDoctrines.length === 0) {
      return;
    }

    const hasResonance = this.hasDoctrine('beacon_resonance');
    const hasAmbush = this.hasDoctrine('woodland_ambush');
    if (!hasResonance && !hasAmbush) {
      return;
    }

    if (hasResonance) {
      this.doctrineResonanceActiveHeroes.clear();
      const towerRadiusSq =
        DOCTRINE_PARAMS.resonanceTowerRadius * DOCTRINE_PARAMS.resonanceTowerRadius;
      const altar = this.mapConfig.altar;
      const altarActiveForAlly =
        altar !== null && this.phase === 'wave' && this.wave >= 2 && this.altarOwner === 'ally';
      const altarRadiusSq = altar
        ? (altar.radius + DOCTRINE_PARAMS.resonanceAltarExtraRadius) *
          (altar.radius + DOCTRINE_PARAMS.resonanceAltarExtraRadius)
        : 0;

      for (let i = 0; i < this.units.length; i++) {
        const hero = this.units[i];
        if (!hero.alive || hero.kind !== 'hero' || hero.team !== 'ally') {
          continue;
        }
        let inRange = false;
        if (altarActiveForAlly && altar) {
          const adx = hero.pos.x - altar.pos.x;
          const ady = hero.pos.y - altar.pos.y;
          if (adx * adx + ady * ady <= altarRadiusSq) {
            inRange = true;
          }
        }
        if (!inRange) {
          for (let j = 0; j < this.units.length; j++) {
            const tw = this.units[j];
            if (!tw.alive || tw.kind !== 'tower' || tw.team !== 'ally') {
              continue;
            }
            const tdx = hero.pos.x - tw.pos.x;
            const tdy = hero.pos.y - tw.pos.y;
            if (tdx * tdx + tdy * tdy <= towerRadiusSq) {
              inRange = true;
              break;
            }
          }
        }
        if (inRange) {
          this.doctrineResonanceActiveHeroes.add(hero.id);
          const nextShieldTick = this.doctrineResonanceShieldNextTick.get(hero.id) ?? 0;
          if (this.tick >= nextShieldTick) {
            this.upsertDoctrineStatus(
              hero,
              DOCTRINE_SOURCE_RESONANCE_SHIELD,
              'shield',
              DOCTRINE_PARAMS.resonanceShieldAmount,
              DOCTRINE_PARAMS.resonanceShieldDurationTicks,
            );
            this.doctrineResonanceShieldNextTick.set(
              hero.id,
              this.tick + DOCTRINE_PARAMS.resonanceShieldIntervalTicks,
            );
          }
        }
      }
    }

    if (hasAmbush) {
      for (let i = 0; i < this.units.length; i++) {
        const hero = this.units[i];
        if (!hero.alive || hero.kind !== 'hero' || hero.team !== 'ally') {
          continue;
        }
        const prevZone = this.doctrineHeroLastZone.get(hero.id);
        const nextZone = this.classifyAmbushZone(hero.pos, prevZone);
        if (prevZone === undefined) {
          this.doctrineHeroLastZone.set(hero.id, nextZone);
          continue;
        }
        if (nextZone !== prevZone) {
          this.doctrineHeroLastZone.set(hero.id, nextZone);
          if (this.phase === 'wave') {
            const cdUntil = this.doctrineAmbushCooldownUntil.get(hero.id) ?? -1;
            if (this.tick >= cdUntil) {
              this.doctrineAmbushCooldownUntil.set(
                hero.id,
                this.tick + DOCTRINE_PARAMS.ambushCooldownTicks,
              );
              this.doctrineAmbushEmpoweredUntil.set(
                hero.id,
                this.tick + DOCTRINE_PARAMS.ambushEmpowerWindowTicks,
              );
              this.upsertDoctrineStatus(
                hero,
                DOCTRINE_SOURCE_AMBUSH_HASTE,
                'haste',
                DOCTRINE_PARAMS.ambushHasteMagnitude,
                DOCTRINE_PARAMS.ambushHasteTicks,
              );
              this.upsertDoctrineStatus(
                hero,
                DOCTRINE_SOURCE_AMBUSH_SHIELD,
                'shield',
                DOCTRINE_PARAMS.ambushShieldAmount,
                DOCTRINE_PARAMS.ambushShieldTicks,
              );
            }
          }
        }
      }
    }
  }

  private updateBosses(): void {
    if (this.bossStates.size === 0) {
      return;
    }
    const bossCount = this.units.length;
    for (let i = 0; i < bossCount; i++) {
      const unit = this.units[i];
      if (!unit.alive || unit.kind !== 'boss') {
        continue;
      }
      const state = this.bossStates.get(unit.id);
      if (!state) {
        continue;
      }
      tickSingleBoss(unit, state, this.bossHost);
    }
  }

  private updateBeasts(): void {
    if (this.beastStates.size === 0) {
      return;
    }
    const unitCount = this.units.length;
    for (let i = 0; i < unitCount; i++) {
      const unit = this.units[i];
      if (!unit.alive || unit.kind !== 'beast') {
        continue;
      }
      const state = this.beastStates.get(unit.id);
      if (!state) {
        continue;
      }
      tickSingleBeast(unit, state, this.beastHost);
    }
  }

  private updateAstralAltar(): void {
    const altar = this.mapConfig.altar;
    if (!altar || this.mode !== 'standard_three_lane') {
      return;
    }
    if (this.phase !== 'wave' || this.wave < 2) {
      this.altarAllyHeroesInside = 0;
      this.altarEnemiesInside = 0;
      this.altarContested = false;
      return;
    }

    const rSq = altar.radius * altar.radius;
    let allyInside = 0;
    let enemiesInside = 0;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive) continue;
      const dx = u.pos.x - altar.pos.x;
      const dy = u.pos.y - altar.pos.y;
      if (dx * dx + dy * dy > rSq) continue;
      if (u.team === 'ally' && u.kind === 'hero') {
        allyInside += 1;
      } else if (u.team === 'enemy' && (u.kind === 'minion' || u.kind === 'boss')) {
        enemiesInside += 1;
      }
    }
    this.altarAllyHeroesInside = allyInside;
    this.altarEnemiesInside = enemiesInside;

    if (this.altarOwner === 'neutral') {
      if (allyInside > 0 && enemiesInside > 0) {
        this.altarContested = true;
      } else if (allyInside > 0) {
        this.altarContested = false;
        this.altarControl = Math.min(100, this.altarControl + ALTAR_ALLY_RATE_PER_SEC * allyInside * SIM_DT);
      } else if (enemiesInside > 0) {
        this.altarContested = false;
        const rate =
          enemiesInside === 1
            ? ALTAR_ENEMY_RATE_1
            : enemiesInside === 2
              ? ALTAR_ENEMY_RATE_2
              : ALTAR_ENEMY_RATE_3PLUS;
        this.altarControl = Math.max(-100, this.altarControl - rate * SIM_DT);
      } else {
        this.altarContested = false;
      }

      if (this.altarControl >= 100) {
        this.altarControl = 100;
        this.altarOwner = 'ally';
        this.altarContested = false;
        this.altarAllyCaptures += 1;
        this.altarBuffRemainingTicks = ALTAR_ALLY_BUFF_TICKS;
        this.altarAllyBuffUntilTick = this.tick + ALTAR_ALLY_BUFF_TICKS;
        this.altarBuffTotalTicks = ALTAR_ALLY_BUFF_TICKS;
        this.altarSkyLanceCooldownTicks = ALTAR_SKYLANCE_INITIAL_TICKS;

        const bounty = 75 + Math.floor(this.wave / 4) * 5;
        this.addGold(bounty, 'altar_capture');

        // Heal most-damaged living tower on each active wing by +8% maxHp
        for (let l = 0; l < this.activeLanes.length; l++) {
          const lane = this.activeLanes[l];
          let worstTower: UnitState | null = null;
          let worstRatio = 1;
          for (let i = 0; i < this.units.length; i++) {
            const u = this.units[i];
            if (u.alive && u.kind === 'tower' && u.lane === lane && u.maxHp > 0) {
              const ratio = u.hp / u.maxHp;
              if (ratio < worstRatio) {
                worstRatio = ratio;
                worstTower = u;
              }
            }
          }
          if (worstTower && worstRatio < 0.999) {
            this.applyHeal(
              this.beaconId,
              worstTower.id,
              Math.max(1, Math.round(worstTower.maxHp * 0.08)),
            );
          }
        }

        // Apply or refresh 28s teamwide Astral Resonance (+18% AS to heroes & towers, +14% MS to heroes)
        // without double-stacking across consecutive waves.
        for (let i = 0; i < this.units.length; i++) {
          const u = this.units[i];
          if (!u.alive || u.team !== 'ally') continue;
          if (u.kind === 'hero' || u.kind === 'tower') {
            this.upsertDoctrineStatus(
              u,
              this.beaconId,
              'attack_speed_buff',
              ALTAR_ALLY_AS_BUFF,
              ALTAR_ALLY_BUFF_TICKS,
            );
          }
          if (u.kind === 'hero') {
            this.upsertDoctrineStatus(
              u,
              this.beaconId,
              'haste',
              ALTAR_ALLY_HASTE,
              ALTAR_ALLY_BUFF_TICKS,
            );
          }
        }

        // Switch any remaining Altar Raiders onto surge path so wave clear never stalls
        for (let i = 0; i < this.units.length; i++) {
          const u = this.units[i];
          if (u.alive && this.altarRaiderIds.has(u.id)) {
            u.waypointIndex = findInitialWaypointIndex(u.pos, altar.surgeWaypoints);
          }
        }

        this.spawnZone({
          team: 'ally',
          sourceId: this.beaconId,
          pos: cloneVec2(altar.pos),
          radius: altar.radius,
          remainingTicks: 36,
          totalTicks: 36,
          color: 0x3de09a,
          isDangerToPlayer: false,
          label: '星坛共鸣',
        });
      } else if (this.altarControl <= -100) {
        this.altarControl = -100;
        this.altarOwner = 'enemy';
        this.altarContested = false;
        this.altarEnemyCaptures += 1;
        this.altarBuffRemainingTicks = ALTAR_ENEMY_BUFF_TICKS;
        this.altarBuffTotalTicks = ALTAR_ENEMY_BUFF_TICKS;

        // Apply or refresh 22s Night-Surge (+16% MS & +14% AS) to all living enemies & launch Altar Raiders at Beacon
        for (let i = 0; i < this.units.length; i++) {
          const u = this.units[i];
          if (!u.alive || u.team !== 'enemy') continue;
          if (u.kind === 'minion' || u.kind === 'boss') {
            this.upsertDoctrineStatus(
              u,
              this.beaconId,
              'haste',
              ALTAR_ENEMY_HASTE,
              ALTAR_ENEMY_BUFF_TICKS,
            );
            this.upsertDoctrineStatus(
              u,
              this.beaconId,
              'attack_speed_buff',
              ALTAR_ENEMY_AS_BUFF,
              ALTAR_ENEMY_BUFF_TICKS,
            );
          }
          if (this.altarRaiderIds.has(u.id)) {
            u.waypointIndex = findInitialWaypointIndex(u.pos, altar.surgeWaypoints);
          }
        }

        this.spawnZone({
          team: 'enemy',
          sourceId: this.beaconId,
          pos: cloneVec2(altar.pos),
          radius: altar.radius,
          remainingTicks: 36,
          totalTicks: 36,
          color: 0xff3b5c,
          isDangerToPlayer: true,
          label: '夜潮蚀坛',
        });
      }
      return;
    }

    // Active post-capture buff window
    this.altarContested = false;
    if (this.altarBuffRemainingTicks > 0) {
      this.altarBuffRemainingTicks -= 1;
      if (this.altarOwner === 'ally') {
        this.altarSkyLanceCooldownTicks -= 1;
        if (this.altarSkyLanceCooldownTicks <= 0) {
          let target: UnitState | null = null;
          let bestDistSq = Infinity;
          for (let i = 0; i < this.units.length; i++) {
            const u = this.units[i];
            if (!u.alive || u.team !== 'enemy' || (u.kind !== 'minion' && u.kind !== 'boss')) {
              continue;
            }
            const dx = u.pos.x - BEACON_POS.x;
            const dy = u.pos.y - BEACON_POS.y;
            const dSq = dx * dx + dy * dy;
            if (dSq < bestDistSq || (dSq === bestDistSq && target !== null && u.id < target.id)) {
              bestDistSq = dSq;
              target = u;
            }
          }
          if (target) {
            const lanceDamage = 90 + this.wave * 15;
            this.applyDamage({
              sourceId: this.beaconId,
              targetId: target.id,
              amount: lanceDamage,
              damageType: 'magic',
              sourceKind: 'other',
              originPos: altar.pos,
            });
            this.spawnZone({
              team: 'ally',
              sourceId: this.beaconId,
              pos: cloneVec2(target.pos),
              radius: 54,
              remainingTicks: 18,
              totalTicks: 18,
              color: 0x6ee7b7,
              isDangerToPlayer: false,
              label: '星坛天矛',
            });
            this.altarSkyLanceCooldownTicks = ALTAR_SKYLANCE_INTERVAL_TICKS;
          } else {
            this.altarSkyLanceCooldownTicks = 30;
          }
        }
      }
    }
  }

  private cleanupDeadMinions(): void {
    let write = 0;
    for (let i = 0; i < this.units.length; i++) {
      const unit = this.units[i];
      if (!unit.alive && (unit.kind === 'minion' || unit.kind === 'boss' || unit.kind === 'beast')) {
        this.unitById.delete(unit.id);
        this.heroDamageCredit.delete(unit.id);
        this.healerCooldownTicks.delete(unit.id);
        this.hexerCooldownTicks.delete(unit.id);
        this.hexerChannels.delete(unit.id);
        this.callerCooldownTicks.delete(unit.id);
        this.callerChannels.delete(unit.id);
        this.callerLiveWispCounts.delete(unit.id);
        this.wispOwnerById.delete(unit.id);
        this.detonatedBomberIds.delete(unit.id);
        this.altarRaiderIds.delete(unit.id);
        for (const tracked of this.zoneSlowStatusByZone.values()) {
          tracked.delete(unit.id);
        }
        if (unit.kind === 'boss') {
          this.bossStates.delete(unit.id);
        } else if (unit.kind === 'beast') {
          this.beastStates.delete(unit.id);
        }
        continue;
      }
      this.units[write++] = unit;
    }
    this.units.length = write;
  }
}
