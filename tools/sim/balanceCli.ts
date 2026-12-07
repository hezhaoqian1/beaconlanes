import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHeroBuildPaths, HERO_MAP } from '../../src/data/heroes.ts';
import { getItemDefinition, type ItemId } from '../../src/data/items.ts';
import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineArchetype,
  type BattlefieldDoctrineId,
  type BattlefieldMapId,
  type BattlefieldMutatorId,
  type CanonicalHeroId,
  type HeroId,
  type LaneId,
  type SimCommand,
  type SimWorldView,
  type SkillSlot,
  type SkillTargetType,
  type UnitState,
} from '../../src/sim/contracts.ts';
import { computeWorldDigest } from '../../src/sim/core/replay.ts';
import { getDoctrineConfig } from '../../src/sim/core/doctrine.ts';
import {
  DEFAULT_DIFFICULTY,
  parseDifficulty,
  type GameDifficulty,
} from '../../src/sim/core/difficulty.ts';
import { DEFAULT_MUTATOR, parseMutator } from '../../src/sim/core/mutator.ts';
import { DEFAULT_MAP_ID, parseMapId } from '../../src/sim/lanes/map.ts';
import { SimWorld } from '../../src/sim/core/world.ts';
import { createHeroSystem } from '../../src/sim/heroes/hooks.ts';
import { quoteItemPurchase } from '../../src/sim/items/index.ts';

const TOWER_REBUILD_COST = 180;
const MAX_PREP_ACTION_TICKS = 8;

export const ALL_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
export const DEFAULT_SEEDS: readonly number[] = [20261128, 20261129, 20261130];

export interface BalancePreset {
  readonly id: string;
  readonly label: string;
  readonly heroIds: readonly [HeroId, HeroId, HeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
}

/** Canonical 3 recommended squads aligned with HeroSelectScene presets. */
export const BALANCE_PRESETS: readonly BalancePreset[] = [
  {
    id: 'balanced_lanes',
    label: '三路稳健（风翎 / 铁壁左 / 星火右）',
    heroIds: ['windplume', 'ironwall', 'starspark'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'fortress_sustain',
    label: '铁壁续航（断潮客 / 铁壁左 / 灯语者右）',
    heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'dual_carry_roam',
    label: '双核游走（夜燕 / 星火左 / 灯语者右）',
    heroIds: ['nightswallow', 'starspark', 'lanternkeeper'],
    companionLanes: ['left', 'right'],
  },
];

/** Optional all-hero coverage presets so every hero can be benchmarked as player main. */
export const ALL_HERO_PRESETS: readonly BalancePreset[] = [
  ...BALANCE_PRESETS,
  {
    id: 'main_starspark',
    label: '星火主控（星火 / 铁壁左 / 风翎右）',
    heroIds: ['starspark', 'ironwall', 'windplume'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'main_ironwall',
    label: '铁壁主控（铁壁 / 风翎左 / 星火右）',
    heroIds: ['ironwall', 'windplume', 'starspark'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'main_lanternkeeper',
    label: '灯语主控（灯语者 / 铁壁左 / 风翎右）',
    heroIds: ['lanternkeeper', 'ironwall', 'windplume'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'main_duskbell',
    label: '暮钟主控（暮钟 / 风翎左 / 星火右）',
    heroIds: ['duskbell', 'windplume', 'starspark'],
    companionLanes: ['left', 'right'],
  },
  {
    id: 'main_wayweaver',
    label: '织路主控（织路师 / 铁壁左 / 风翎右）',
    heroIds: ['wayweaver', 'ironwall', 'windplume'],
    companionLanes: ['left', 'right'],
  },
];

export type DoctrinePolicy = 'none' | BattlefieldDoctrineArchetype | 'auto';

export interface HeadlessMatchOptions {
  readonly preset: BalancePreset;
  readonly seed: number;
  readonly mapId?: BattlefieldMapId;
  readonly difficulty?: GameDifficulty;
  readonly mutator?: BattlefieldMutatorId;
  /** Optional mid-game W6/W11 doctrine selection policy (defaults to 'none' for zero baseline drift). */
  readonly doctrinePolicy?: DoctrinePolicy;
  /** Optional player-hero build path selector (exact HeroBuildPath.id or 0-based index; defaults to recommendedItems). */
  readonly buildPath?: string;
  /** Stop cleanly once `wave > maxWaves` (defaults to full 20 waves). */
  readonly maxWaves?: number;
  /** When true, player hero detours to hunt W6/12/18 Woodland Night Beasts when no lane is leaking. */
  readonly huntBeasts?: boolean;
  readonly autoRepair?: boolean;
  readonly autoRebuild?: boolean;
  readonly maxTicks?: number;
}

export interface LanePressureReport {
  readonly w13TowerDmg: number;
  readonly w3OuterHpPct: number;
  readonly firstOuterFallWave: number | null;
  readonly totalTowerDmg: number;
  readonly towersLost: number;
  readonly leakSec: number;
  readonly beaconDmg: number;
}

export interface HeadlessMatchReport {
  readonly presetId: string;
  readonly seed: number;
  readonly endPhase: SimWorldView['phase'];
  readonly endWave: number;
  readonly elapsedSec: number;
  readonly beaconHp: number;
  readonly towersAliveEnd: number;
  readonly firstContactSec: number;
  readonly playerDeaths: number;
  readonly totalKills: number;
  readonly totalGoldEarned: number;
  readonly beastsSlain: number;
  readonly bossesSlain: number;
  readonly altarAllyCaptures?: number;
  readonly altarEnemyCaptures?: number;
  readonly doctrinesPicked?: readonly BattlefieldDoctrineId[];
  readonly buildPathId?: string;
  readonly lanes: Readonly<Record<LaneId, LanePressureReport>>;
  readonly digest: string;
}

export interface PresetAggregate {
  readonly presetId: string;
  readonly matches: number;
  readonly wins: number;
  readonly winRate: number;
  readonly avgEndWave: number;
  readonly avgBeaconHp: number;
  readonly avgFirstContactSec: number;
  readonly avgDeaths: number;
  readonly avgBeastsSlain: number;
}

export interface LaneAggregate {
  readonly avgW13TowerDmg: number;
  readonly avgW3OuterHpPct: number;
  readonly avgTotalTowerDmg: number;
  readonly avgTowersLost: number;
  readonly avgLeakSec: number;
  readonly avgBeaconDmg: number;
}

export interface BalanceBatchReport {
  readonly matches: readonly HeadlessMatchReport[];
  readonly totalMatches: number;
  readonly wins: number;
  readonly winRate: number;
  readonly avgEndWave: number;
  readonly byPreset: readonly PresetAggregate[];
  readonly byLane: Readonly<Record<LaneId, LaneAggregate>>;
}

export interface CliConfig {
  readonly presets: readonly BalancePreset[];
  readonly seeds: readonly number[];
  readonly mapId?: BattlefieldMapId;
  readonly difficulty?: GameDifficulty;
  readonly mutator?: BattlefieldMutatorId;
  readonly doctrinePolicy?: DoctrinePolicy;
  readonly buildPath?: string;
  readonly maxWaves: number;
  readonly huntBeasts: boolean;
  readonly json: boolean;
}

/**
 * Builds a SkillTargetType-faithful cast command for the headless player bot, mirroring
 * BattleScene's 5-way contract (`self`, `ally_or_tower`, `unit`, `point`, `direction` +
 * Windplume W / low-HP Nightswallow W peel-away disengage) so supportive and positional
 * skills never pass hostile targetIds or blink into enemies when critically low.
 */
export function buildBotSkillCastCommand(
  player: Pick<UnitState, 'id' | 'pos'> & Partial<Pick<UnitState, 'hp' | 'maxHp'>>,
  target: Pick<UnitState, 'id' | 'pos'>,
  slot: SkillSlot,
  skillMeta?: { readonly id: string; readonly targetType: SkillTargetType | 'enemy_unit' },
): Extract<SimCommand, { type: 'cast_skill' }> {
  const targetType = skillMeta?.targetType ?? 'direction';
  if (targetType === 'ally_or_tower') {
    return {
      type: 'cast_skill',
      heroId: player.id,
      slot,
    };
  }
  if (targetType === 'self') {
    return {
      type: 'cast_skill',
      heroId: player.id,
      slot,
      targetPos: { x: player.pos.x, y: player.pos.y },
    };
  }
  if (skillMeta?.id === 'windplume_w') {
    const awayX = player.pos.x - target.pos.x;
    const awayY = Math.max(90, player.pos.y - target.pos.y);
    const awayLen = Math.hypot(awayX, awayY);
    const dirX = awayLen > 1e-4 ? awayX / awayLen : 0;
    const dirY = awayLen > 1e-4 ? awayY / awayLen : 1;
    return {
      type: 'cast_skill',
      heroId: player.id,
      slot,
      targetPos: {
        x: player.pos.x + dirX * 200,
        y: player.pos.y + dirY * 200,
      },
    };
  }
  if (
    skillMeta?.id === 'nightswallow_w' &&
    typeof player.hp === 'number' &&
    typeof player.maxHp === 'number' &&
    Number.isFinite(player.hp) &&
    Number.isFinite(player.maxHp) &&
    player.maxHp > 0 &&
    player.hp / player.maxHp < 0.35
  ) {
    // Critically low Nightswallow retreats south/away from the enemy pack instead of face-diving.
    const awayX = player.pos.x - target.pos.x;
    const awayY = Math.max(90, Math.abs(awayX), player.pos.y - target.pos.y);
    const awayLen = Math.hypot(awayX, awayY);
    const dirX = awayLen > 1e-4 ? awayX / awayLen : 0;
    const dirY = awayLen > 1e-4 ? awayY / awayLen : 1;
    return {
      type: 'cast_skill',
      heroId: player.id,
      slot,
      targetPos: {
        x: player.pos.x + dirX * 260,
        y: player.pos.y + dirY * 260,
      },
    };
  }
  if (targetType === 'unit' || targetType === 'enemy_unit') {
    return {
      type: 'cast_skill',
      heroId: player.id,
      slot,
      targetPos: { x: target.pos.x, y: target.pos.y },
      targetId: target.id,
    };
  }
  return {
    type: 'cast_skill',
    heroId: player.id,
    slot,
    targetPos: { x: target.pos.x, y: target.pos.y },
  };
}

function hasDamagedAllyOrTowerInRange(
  units: readonly UnitState[],
  origin: UnitState['pos'],
  range: number,
  hpRatioThreshold = 0.85,
): boolean {
  const rangeSq = range * range;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u.alive || u.team !== 'ally' || (u.kind !== 'hero' && u.kind !== 'tower')) {
      continue;
    }
    if (u.maxHp <= 0 || u.hp / u.maxHp >= hpRatioThreshold) {
      continue;
    }
    const dx = u.pos.x - origin.x;
    const dy = u.pos.y - origin.y;
    if (dx * dx + dy * dy <= rangeSq) {
      return true;
    }
  }
  return false;
}

function hasEnemyWithinRange(
  units: readonly UnitState[],
  origin: UnitState['pos'],
  range: number,
): boolean {
  const rangeSq = range * range;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u.alive || u.team !== 'enemy') {
      continue;
    }
    const dx = u.pos.x - origin.x;
    const dy = u.pos.y - origin.y;
    if (dx * dx + dy * dy < rangeSq) {
      return true;
    }
  }
  return false;
}

function hasCriticalAllyHero(units: readonly UnitState[], hpRatioThreshold = 0.45): boolean {
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.alive && u.team === 'ally' && u.kind === 'hero' && u.maxHp > 0) {
      if (u.hp / u.maxHp < hpRatioThreshold) {
        return true;
      }
    }
  }
  return false;
}

export interface ResolvedHeroBuildPath {
  readonly items: readonly ItemId[];
  readonly pathId?: string;
}

/**
 * Resolves a hero's recommended purchase sequence for the headless bot.
 * When `buildPath` is omitted or `'default'`, returns `hero.recommendedItems` directly
 * (with `pathId` omitted) to guarantee 100% zero baseline drift.
 * Accepts either an exact `HeroBuildPath.id` (case-insensitive) or a 0-based index string
 * (`'0'`, `'1'`, ...); gracefully falls back to `hero.recommendedItems` if unmatched.
 */
export function resolveHeroBuildPath(
  heroId: HeroId,
  buildPath?: string,
): ResolvedHeroBuildPath {
  if (!Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    return { items: [] };
  }
  const def = HERO_MAP[heroId as CanonicalHeroId];
  const raw = buildPath?.trim();
  if (!raw || raw.toLowerCase() === 'default') {
    return { items: def.recommendedItems as readonly ItemId[] };
  }

  const paths = getHeroBuildPaths(def);
  const lower = raw.toLowerCase();
  const byId = paths.find((p) => p.id === raw || p.id.toLowerCase() === lower);
  if (byId) {
    return {
      items: byId.items as readonly ItemId[],
      pathId: byId.id,
    };
  }
  if (/^\d+$/.test(raw)) {
    const idx = Number.parseInt(raw, 10);
    if (idx >= 0 && idx < paths.length) {
      return {
        items: paths[idx].items as readonly ItemId[],
        pathId: paths[idx].id,
      };
    }
  }
  return { items: def.recommendedItems as readonly ItemId[] };
}

function pickNextRecommendedPurchase(
  heroId: HeroId,
  inventory: readonly string[],
  gold: number,
  buildPath?: string,
): ItemId | null {
  const resolved = resolveHeroBuildPath(heroId, buildPath);
  if (resolved.items.length === 0) {
    return null;
  }
  const pseudoEcon = {
    gold,
    totalEarned: gold,
    totalSpent: 0,
    lastInterest: 0,
    inventory: [...inventory],
  };

  for (let i = 0; i < resolved.items.length; i++) {
    const targetId = resolved.items[i];
    if (inventory.includes(targetId)) {
      continue;
    }
    const targetQuote = quoteItemPurchase(pseudoEcon, targetId, { shopAccessible: true });
    if (targetQuote.canBuy) {
      return targetId;
    }
    const itemDef = getItemDefinition(targetId);
    if (itemDef?.recipe && itemDef.recipe.length > 0) {
      const ownedCounts = new Map<string, number>();
      for (let k = 0; k < inventory.length; k++) {
        ownedCounts.set(inventory[k], (ownedCounts.get(inventory[k]) ?? 0) + 1);
      }
      for (let r = 0; r < itemDef.recipe.length; r++) {
        const compId = itemDef.recipe[r] as ItemId;
        const owned = ownedCounts.get(compId) ?? 0;
        if (owned > 0) {
          ownedCounts.set(compId, owned - 1);
          continue;
        }
        const compQuote = quoteItemPurchase(pseudoEcon, compId, { shopAccessible: true });
        if (compQuote.canBuy) {
          return compId;
        }
      }
    }
    // Focus on completing one recommended item at a time before saving for the next
    break;
  }
  return null;
}

function computeLaneLeakThreshold(units: readonly UnitState[], lane: LaneId): number {
  let livingCount = 0;
  let missingCount = 0;
  let shallowestMissingY = Infinity;
  let deepestLivingY = -Infinity;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.kind !== 'tower' || u.lane !== lane) continue;
    if (u.alive) {
      livingCount += 1;
      if (u.pos.y > deepestLivingY) deepestLivingY = u.pos.y;
    } else {
      missingCount += 1;
      if (u.pos.y < shallowestMissingY) shallowestMissingY = u.pos.y;
    }
  }
  if (missingCount > 0) {
    return livingCount === 0
      ? -Infinity
      : Math.min(shallowestMissingY - 80, deepestLivingY + 40);
  }
  return livingCount > 0 ? deepestLivingY + 40 : Infinity;
}

export function parseDoctrinePolicy(raw: string | undefined): DoctrinePolicy {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (
    normalized === 'fortress' ||
    normalized === 'hunter' ||
    normalized === 'skirmish' ||
    normalized === 'auto'
  ) {
    return normalized;
  }
  return 'none';
}

function chooseDoctrineForPolicy(
  policy: DoctrinePolicy,
  options: readonly BattlefieldDoctrineId[],
  seed: number,
  wave: number,
): BattlefieldDoctrineId | null {
  if (policy === 'none' || options.length === 0) {
    return null;
  }
  if (policy === 'auto') {
    const idx = Math.abs(Math.trunc(seed) + Math.trunc(wave)) % options.length;
    return options[idx] ?? options[0];
  }
  for (let i = 0; i < options.length; i++) {
    if (getDoctrineConfig(options[i]).archetype === policy) {
      return options[i];
    }
  }
  return options[0];
}

export function runHeadlessMatch(options: HeadlessMatchOptions): HeadlessMatchReport {
  const {
    preset,
    seed,
    mapId = DEFAULT_MAP_ID,
    difficulty = DEFAULT_DIFFICULTY,
    mutator = DEFAULT_MUTATOR,
    doctrinePolicy = 'none',
    buildPath,
    maxWaves = 20,
    huntBeasts = false,
    autoRepair = true,
    autoRebuild = true,
    maxTicks = 180000,
  } = options;

  const heroSys = createHeroSystem();
  const world = new SimWorld({
    seed,
    mode: 'standard_three_lane',
    mapId,
    difficulty,
    mutator,
    heroIds: preset.heroIds,
    companionLanes: preset.companionLanes,
    hooks: heroSys.hooks,
  });
  const towerRepairCost = world.getTowerRepairCost();
  const resolvedBuildPath = resolveHeroBuildPath(preset.heroIds[0], buildPath);

  const laneStats: Record<
    LaneId,
    {
      w13TowerDmg: number;
      w3OuterHpPct: number;
      firstOuterFallWave: number | null;
      totalTowerDmg: number;
      towersLost: number;
      leakTicks: number;
      beaconDmg: number;
    }
  > = {
    left: { w13TowerDmg: 0, w3OuterHpPct: 100, firstOuterFallWave: null, totalTowerDmg: 0, towersLost: 0, leakTicks: 0, beaconDmg: 0 },
    mid: { w13TowerDmg: 0, w3OuterHpPct: 100, firstOuterFallWave: null, totalTowerDmg: 0, towersLost: 0, leakTicks: 0, beaconDmg: 0 },
    right: { w13TowerDmg: 0, w3OuterHpPct: 100, firstOuterFallWave: null, totalTowerDmg: 0, towersLost: 0, leakTicks: 0, beaconDmg: 0 },
  };

  const towerLaneById = new Map<number, LaneId>();
  const enemyLaneById = new Map<number, LaneId>();
  let w1StartTick = -1;
  let firstContactTick = -1;
  let capturedW3 = false;
  let prevPlayerAlive = true;
  let playerDeaths = 0;
  let beastsSlain = 0;
  let bossesSlain = 0;
  let lastPrepWave = -1;
  let prepActionTicksThisWave = 0;
  let nightswallowRetreatUntilTick = -1;

  for (let tick = 0; tick < maxTicks; tick++) {
    const v = world.getReadOnlyWorldView();
    if (v.phase === 'victory' || v.phase === 'defeat') {
      break;
    }
    if (v.wave > maxWaves) {
      break;
    }

    if (w1StartTick < 0 && v.wave === 1 && v.phase === 'wave') {
      w1StartTick = v.tick;
    }
    if (!capturedW3 && v.wave >= 4) {
      capturedW3 = true;
      for (let l = 0; l < ALL_LANES.length; l++) {
        const lane = ALL_LANES[l];
        const outer = v.units.find(
          (u) => u.kind === 'tower' && u.lane === lane && u.towerTier === 'outer',
        );
        laneStats[lane].w3OuterHpPct =
          outer && outer.alive ? Math.round((outer.hp / Math.max(1, outer.maxHp)) * 100) : 0;
      }
    }

    for (let i = 0; i < v.units.length; i++) {
      const u = v.units[i];
      if (u.kind === 'tower' && u.lane) {
        towerLaneById.set(u.id, u.lane);
        if (u.towerTier === 'outer' && !u.alive && laneStats[u.lane].firstOuterFallWave === null) {
          laneStats[u.lane].firstOuterFallWave = v.wave;
        }
      } else if (u.team === 'enemy' && u.lane) {
        enemyLaneById.set(u.id, u.lane);
      }
    }

    let anyLaneLeaking = false;
    if (v.phase === 'wave') {
      for (let l = 0; l < ALL_LANES.length; l++) {
        const lane = ALL_LANES[l];
        const thresholdY = computeLaneLeakThreshold(v.units, lane);
        let leaking = false;
        for (let i = 0; i < v.units.length; i++) {
          const u = v.units[i];
          if (u.alive && u.team === 'enemy' && u.lane === lane && u.pos.y >= thresholdY) {
            leaking = true;
            break;
          }
        }
        if (leaking) {
          laneStats[lane].leakTicks += 1;
          anyLaneLeaking = true;
        }
      }
    }

    const player = v.units.find((u) => u.id === v.playerHeroId);
    if (player) {
      if (prevPlayerAlive && !player.alive) {
        playerDeaths += 1;
        nightswallowRetreatUntilTick = -1;
      }
      prevPlayerAlive = player.alive;
    }

    if (v.phase === 'prep') {
      nightswallowRetreatUntilTick = -1;
      if (v.wave !== lastPrepWave) {
        lastPrepWave = v.wave;
        prepActionTicksThisWave = 0;
      }
      let remainingGold = v.economy.gold;
      let issuedPrepAction = false;

      if (doctrinePolicy !== 'none' && v.doctrines?.pendingOffer) {
        const chosen = chooseDoctrineForPolicy(
          doctrinePolicy,
          v.doctrines.pendingOffer.options,
          seed,
          v.doctrines.pendingOffer.wave,
        );
        if (chosen) {
          world.enqueueCommand({ type: 'select_doctrine', doctrineId: chosen });
        }
      }

      if (autoRebuild && remainingGold >= 340) {
        const ruined = v.units.find(
          (u) => u.kind === 'tower' && !u.alive && (u.towerRebuildWavesLeft ?? 0) === 0,
        );
        if (ruined) {
          world.enqueueCommand({ type: 'rebuild_tower', towerId: ruined.id });
          remainingGold -= TOWER_REBUILD_COST;
          issuedPrepAction = true;
        }
      }
      if (autoRepair && remainingGold >= towerRepairCost + 100) {
        let worstTower: UnitState | null = null;
        let worstRatio = 0.75;
        for (let i = 0; i < v.units.length; i++) {
          const u = v.units[i];
          if (u.kind === 'tower' && u.alive && u.maxHp > 0) {
            const ratio = u.hp / u.maxHp;
            if (ratio < worstRatio) {
              worstRatio = ratio;
              worstTower = u;
            }
          }
        }
        if (worstTower) {
          world.enqueueCommand({ type: 'repair_tower', towerId: worstTower.id });
          remainingGold -= towerRepairCost;
          issuedPrepAction = true;
        }
      }
      if (player) {
        const nextItem = pickNextRecommendedPurchase(
          player.heroId ?? preset.heroIds[0],
          player.items ?? [],
          remainingGold,
          buildPath,
        );
        if (nextItem) {
          world.enqueueCommand({ type: 'buy_item', heroId: player.id, itemId: nextItem });
          issuedPrepAction = true;
        }
      }
      if (!issuedPrepAction || prepActionTicksThisWave >= MAX_PREP_ACTION_TICKS) {
        world.enqueueCommand({ type: 'start_wave_early' });
      } else {
        prepActionTicksThisWave += 1;
      }
    } else if (v.phase === 'wave' && tick % 10 === 0 && player && player.alive) {
      let target: UnitState | null = null;
      let moveToAltarOnly = false;
      const altarView = world.getAltarView();
      let urgentBeaconThreat = false;
      if (altarView && altarView.active && altarView.owner === 'neutral') {
        for (let i = 0; i < v.units.length; i++) {
          const u = v.units[i];
          if (u.alive && u.team === 'enemy' && u.pos.y >= 1360) {
            urgentBeaconThreat = true;
            break;
          }
        }
        if (!urgentBeaconThreat) {
          let bestRaiderDist = Infinity;
          for (let i = 0; i < v.units.length; i++) {
            const u = v.units[i];
            if (!u.alive || u.team !== 'enemy') continue;
            const dAltar = Math.hypot(u.pos.x - altarView.pos.x, u.pos.y - altarView.pos.y);
            if ((u.lane === null || dAltar <= altarView.radius + 95) && dAltar < bestRaiderDist) {
              bestRaiderDist = dAltar;
              target = u;
            }
          }
          if (!target) {
            const dPlayerAltar = Math.hypot(
              player.pos.x - altarView.pos.x,
              player.pos.y - altarView.pos.y,
            );
            if (dPlayerAltar > altarView.radius - 34) {
              moveToAltarOnly = true;
            } else {
              moveToAltarOnly = true;
              for (let i = 0; i < v.units.length; i++) {
                const u = v.units[i];
                if (!u.alive || u.team !== 'enemy') continue;
                const d = Math.hypot(u.pos.x - player.pos.x, u.pos.y - player.pos.y);
                if (d <= Math.max(90, player.attackRange)) {
                  target = u;
                  moveToAltarOnly = false;
                  break;
                }
              }
            }
          }
        }
      }

      const playerHpRatio = player.hp / Math.max(1, player.maxHp);
      if (playerHpRatio >= 0.5) {
        nightswallowRetreatUntilTick = -1;
      }
      const nightswallowRetreating =
        player.heroId === 'nightswallow' &&
        v.tick < nightswallowRetreatUntilTick &&
        playerHpRatio < 0.5;
      if (moveToAltarOnly && altarView && !nightswallowRetreating) {
        const dx = altarView.pos.x - player.pos.x;
        const dy = altarView.pos.y - player.pos.y;
        if (Math.hypot(dx, dy) > 22) {
          world.enqueueCommand({ type: 'move', heroId: player.id, dir: { x: dx, y: dy } });
        } else {
          world.enqueueCommand({ type: 'move', heroId: player.id, dir: { x: 0, y: 0 } });
        }
      } else {
        if (!target && huntBeasts && !anyLaneLeaking && player.hp / Math.max(1, player.maxHp) >= 0.55) {
          const liveBeast = v.units.find((u) => u.alive && u.kind === 'beast');
          if (liveBeast) {
            target = liveBeast;
          }
        }

        if (!target) {
          let bestScore = -Infinity;
          for (let i = 0; i < v.units.length; i++) {
            const u = v.units[i];
            if (!u.alive || u.team !== 'enemy') continue;
            const d = Math.hypot(u.pos.x - player.pos.x, u.pos.y - player.pos.y);
            const bonus =
              (u.kind === 'boss' ? 450 : 0) +
              (u.eliteAffix === 'splitter' ? 280 : 0) +
              (u.name === '夜潮分裂体' ? 160 : 0);
            const score = u.pos.y * 1.45 - d * 0.35 + bonus;
            if (score > bestScore) {
              bestScore = score;
              target = u;
            }
          }
        }

        if (target) {
          const dx = target.pos.x - player.pos.x;
          const dy = target.pos.y - player.pos.y;
          const d = Math.hypot(dx, dy);
          const hpRatio = player.hp / Math.max(1, player.maxHp);
          const lowHp = hpRatio < 0.35;
          const cds = player.skillCooldownTicks;
          const ranks = player.skillRanks;
          const heroDef = player.heroId ? HERO_MAP[player.heroId as CanonicalHeroId] : undefined;
          const skillQ = heroDef?.skills.Q;
          const skillW = heroDef?.skills.W;
          const skillE = heroDef?.skills.E;
          const skillR = heroDef?.skills.R;
          const windplumeEmergencyPeelW =
            skillW?.id === 'windplume_w' &&
            lowHp &&
            (cds?.W ?? 0) === 0 &&
            player.mana >= 50 &&
            !player.statuses.some(
              (s) =>
                (s.kind === 'root' || s.kind === 'stun' || s.kind === 'silence') &&
                s.remainingTicks > 0,
            );
          const nightswallowEmergencyRetreatW =
            skillW?.id === 'nightswallow_w' &&
            lowHp &&
            (cds?.W ?? 0) === 0 &&
            player.mana >= 45 &&
            !player.statuses.some(
              (s) =>
                (s.kind === 'root' || s.kind === 'stun' || s.kind === 'silence') &&
                s.remainingTicks > 0,
            );
          const lanternkeeperCcFree =
            (skillR?.id === 'lanternkeeper_r' || skillW?.id === 'lanternkeeper_w') &&
            !player.statuses.some(
              (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
            );
          const lanternkeeperRCost =
            skillR?.id === 'lanternkeeper_r'
              ? (skillR.manaCost[
                  Math.min(skillR.manaCost.length - 1, Math.max(0, (ranks?.R ?? 1) - 1))
                ] ?? 125)
              : 125;
          const lanternkeeperWCost =
            skillW?.id === 'lanternkeeper_w'
              ? (skillW.manaCost[
                  Math.min(skillW.manaCost.length - 1, Math.max(0, (ranks?.W ?? 1) - 1))
                ] ?? 76)
              : 76;
          const lanternkeeperEmergencyR =
            skillR?.id === 'lanternkeeper_r' &&
            lowHp &&
            (ranks?.R ?? 0) > 0 &&
            (cds?.R ?? 0) === 0 &&
            player.mana >= lanternkeeperRCost &&
            lanternkeeperCcFree;
          const lanternkeeperEmergencyW =
            skillW?.id === 'lanternkeeper_w' &&
            lowHp &&
            (cds?.W ?? 0) === 0 &&
            player.mana >= lanternkeeperWCost &&
            lanternkeeperCcFree;
          let castLanternkeeperEmergency = false;
          if (
            (lanternkeeperEmergencyR || lanternkeeperEmergencyW) &&
            (d < 220 || hasEnemyWithinRange(v.units, player.pos, 220))
          ) {
            world.enqueueCommand(
              lanternkeeperEmergencyR
                ? buildBotSkillCastCommand(player, target, 'R', skillR)
                : buildBotSkillCastCommand(player, target, 'W', skillW),
            );
            castLanternkeeperEmergency = true;
          }
          if (
            nightswallowEmergencyRetreatW &&
            (d < 220 || hasEnemyWithinRange(v.units, player.pos, 220))
          ) {
            world.enqueueCommand(buildBotSkillCastCommand(player, target, 'W', skillW));
            nightswallowRetreatUntilTick = v.tick + 180;
            world.enqueueCommand({
              type: 'move',
              heroId: player.id,
              dir: { x: -dx, y: Math.max(90, -dy) },
            });
          } else if (nightswallowRetreating) {
            if (d < 240) {
              world.enqueueCommand({
                type: 'move',
                heroId: player.id,
                dir: { x: -dx, y: Math.max(90, -dy) },
              });
            } else {
              world.enqueueCommand({ type: 'move', heroId: player.id, dir: { x: 0, y: 0 } });
              if ((cds?.Q ?? 0) === 0 && player.mana >= 55 && d <= (skillQ?.range ?? 360)) {
                world.enqueueCommand(buildBotSkillCastCommand(player, target, 'Q', skillQ));
              }
            }
          } else if (lowHp && d < 220 && player.attackRange > 130) {
            if (windplumeEmergencyPeelW) {
              world.enqueueCommand(buildBotSkillCastCommand(player, target, 'W', skillW));
            }
            world.enqueueCommand({
              type: 'move',
              heroId: player.id,
              dir: { x: -dx, y: Math.max(90, -dy) },
            });
          } else if (d > Math.max(55, player.attackRange * 0.85)) {
            world.enqueueCommand({ type: 'move', heroId: player.id, dir: { x: dx, y: dy } });
          } else {
            world.enqueueCommand({ type: 'move', heroId: player.id, dir: { x: 0, y: 0 } });
            world.enqueueCommand({ type: 'basic_attack', heroId: player.id, targetId: target.id });
            if (castLanternkeeperEmergency) {
              // Emergency R/W already enqueued this tick; skip redundant skill cast
            } else {
              const shouldCastW =
                skillW?.targetType === 'ally_or_tower'
                  ? lowHp || hasDamagedAllyOrTowerInRange(v.units, player.pos, skillW.range, 0.85)
                  : skillW?.id === 'starspark_w' || skillW?.id === 'wayweaver_w'
                    ? player.mana >= 75
                    : skillW?.id === 'nightswallow_w'
                      ? lowHp || hpRatio >= 0.5
                      : lowHp;
              const shouldCastR =
                skillR?.id === 'lanternkeeper_r'
                  ? lowHp ||
                    hasCriticalAllyHero(v.units, 0.45) ||
                    target.kind === 'boss'
                  : target.kind === 'boss' ||
                    target.kind === 'beast' ||
                    target.minionArchetype === 'elite';
              const ironwallWCost =
                skillW?.id === 'ironwall_w'
                  ? (skillW.manaCost[
                      Math.min(skillW.manaCost.length - 1, Math.max(0, (ranks?.W ?? 1) - 1))
                    ] ?? 65)
                  : 65;
              const ironwallEmergencyShieldW =
                skillW?.id === 'ironwall_w' &&
                lowHp &&
                (cds?.W ?? 0) === 0 &&
                player.mana >= ironwallWCost;
              const blockIronwallUnshieldedLowHpQ =
                skillQ?.id === 'ironwall_q' && lowHp && player.shield <= 0;
              if (
                nightswallowEmergencyRetreatW ||
                ironwallEmergencyShieldW ||
                windplumeEmergencyPeelW
              ) {
                world.enqueueCommand(buildBotSkillCastCommand(player, target, 'W', skillW));
                if (nightswallowEmergencyRetreatW) {
                  nightswallowRetreatUntilTick = v.tick + 180;
                }
              } else if (
                (cds?.Q ?? 0) === 0 &&
                player.mana >= 55 &&
                !blockIronwallUnshieldedLowHpQ
              ) {
                world.enqueueCommand(buildBotSkillCastCommand(player, target, 'Q', skillQ));
              } else if ((cds?.W ?? 0) === 0 && player.mana >= 60 && shouldCastW) {
                world.enqueueCommand(buildBotSkillCastCommand(player, target, 'W', skillW));
              } else if ((cds?.E ?? 0) === 0 && player.mana >= 60 && (ranks?.E ?? 0) > 0) {
                world.enqueueCommand(buildBotSkillCastCommand(player, target, 'E', skillE));
              } else if (
                (cds?.R ?? 0) === 0 &&
                player.mana >= 100 &&
                (ranks?.R ?? 0) > 0 &&
                shouldCastR
              ) {
                world.enqueueCommand(buildBotSkillCastCommand(player, target, 'R', skillR));
              }
            }
          }
        }
      }
    }

    // Capture wave before step() because liveWorldView is mutated on refresh and
    // wave increments at step 7 (after combat damage in the closing wave resolves).
    const preStepWave = v.wave;
    const events = world.step();
    const postView = world.getReadOnlyWorldView();
    if (w1StartTick < 0 && postView.wave === 1 && postView.phase === 'wave') {
      w1StartTick = postView.tick;
    }
    for (let i = 0; i < postView.units.length; i++) {
      const u = postView.units[i];
      if (u.team === 'enemy' && u.lane && !enemyLaneById.has(u.id)) {
        enemyLaneById.set(u.id, u.lane);
      }
    }
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'damage') {
        if (firstContactTick < 0 && w1StartTick >= 0 && ev.sourceId === postView.playerHeroId) {
          firstContactTick = ev.tick;
        }
        const dmg = ev.amount + ev.blocked;
        const twLane = towerLaneById.get(ev.targetId);
        if (twLane) {
          laneStats[twLane].totalTowerDmg += dmg;
          if (preStepWave <= 3) {
            laneStats[twLane].w13TowerDmg += dmg;
          }
        } else if (ev.targetId === postView.beaconId) {
          const srcLane = enemyLaneById.get(ev.sourceId) ?? 'mid';
          laneStats[srcLane].beaconDmg += dmg;
        }
      } else if (ev.type === 'tower_destroyed') {
        const twLane = towerLaneById.get(ev.towerId);
        if (twLane) {
          laneStats[twLane].towersLost += 1;
        }
      } else if (ev.type === 'beast_slain') {
        beastsSlain += 1;
      } else if (ev.type === 'kill' && ev.victimKind === 'boss') {
        bossesSlain += 1;
      }
    }
  }

  const finalView = world.getWorldView();
  if (!capturedW3) {
    for (let l = 0; l < ALL_LANES.length; l++) {
      const lane = ALL_LANES[l];
      const outer = finalView.units.find(
        (u) => u.kind === 'tower' && u.lane === lane && u.towerTier === 'outer',
      );
      laneStats[lane].w3OuterHpPct =
        outer && outer.alive ? Math.round((outer.hp / Math.max(1, outer.maxHp)) * 100) : 0;
    }
  }

  const beacon = finalView.units.find((u) => u.id === finalView.beaconId);
  const towersAliveEnd = finalView.units.filter((u) => u.kind === 'tower' && u.alive).length;

  const finalAltar = world.getAltarView();
  return {
    presetId: preset.id,
    seed,
    endPhase: finalView.phase,
    endWave: finalView.wave,
    elapsedSec: Number((finalView.tick / SIM_TICK_RATE).toFixed(1)),
    beaconHp: Math.round(beacon?.hp ?? 0),
    towersAliveEnd,
    firstContactSec:
      w1StartTick >= 0 && firstContactTick >= 0
        ? Number(((firstContactTick - w1StartTick) / SIM_TICK_RATE).toFixed(1))
        : -1,
    playerDeaths,
    totalKills: finalView.economy.kills,
    totalGoldEarned: Math.round(finalView.economy.totalEarned),
    beastsSlain,
    bossesSlain,
    ...(finalAltar
      ? {
          altarAllyCaptures: finalAltar.allyCaptures,
          altarEnemyCaptures: finalAltar.enemyCaptures,
        }
      : {}),
    ...(finalView.doctrines && finalView.doctrines.active.length > 0
      ? { doctrinesPicked: [...finalView.doctrines.active] }
      : {}),
    ...(resolvedBuildPath.pathId ? { buildPathId: resolvedBuildPath.pathId } : {}),
    lanes: {
      left: {
        w13TowerDmg: Math.round(laneStats.left.w13TowerDmg),
        w3OuterHpPct: laneStats.left.w3OuterHpPct,
        firstOuterFallWave: laneStats.left.firstOuterFallWave,
        totalTowerDmg: Math.round(laneStats.left.totalTowerDmg),
        towersLost: laneStats.left.towersLost,
        leakSec: Number((laneStats.left.leakTicks / SIM_TICK_RATE).toFixed(1)),
        beaconDmg: Math.round(laneStats.left.beaconDmg),
      },
      mid: {
        w13TowerDmg: Math.round(laneStats.mid.w13TowerDmg),
        w3OuterHpPct: laneStats.mid.w3OuterHpPct,
        firstOuterFallWave: laneStats.mid.firstOuterFallWave,
        totalTowerDmg: Math.round(laneStats.mid.totalTowerDmg),
        towersLost: laneStats.mid.towersLost,
        leakSec: Number((laneStats.mid.leakTicks / SIM_TICK_RATE).toFixed(1)),
        beaconDmg: Math.round(laneStats.mid.beaconDmg),
      },
      right: {
        w13TowerDmg: Math.round(laneStats.right.w13TowerDmg),
        w3OuterHpPct: laneStats.right.w3OuterHpPct,
        firstOuterFallWave: laneStats.right.firstOuterFallWave,
        totalTowerDmg: Math.round(laneStats.right.totalTowerDmg),
        towersLost: laneStats.right.towersLost,
        leakSec: Number((laneStats.right.leakTicks / SIM_TICK_RATE).toFixed(1)),
        beaconDmg: Math.round(laneStats.right.beaconDmg),
      },
    },
    digest: computeWorldDigest(finalView),
  };
}

export function runBalanceBatch(config: Omit<CliConfig, 'json'>): BalanceBatchReport {
  const matches: HeadlessMatchReport[] = [];
  for (let p = 0; p < config.presets.length; p++) {
    const preset = config.presets[p];
    for (let s = 0; s < config.seeds.length; s++) {
      matches.push(
        runHeadlessMatch({
          preset,
          seed: config.seeds[s],
          mapId: config.mapId,
          difficulty: config.difficulty,
          mutator: config.mutator,
          doctrinePolicy: config.doctrinePolicy,
          buildPath: config.buildPath,
          maxWaves: config.maxWaves,
          huntBeasts: config.huntBeasts,
        }),
      );
    }
  }

  const totalMatches = matches.length;
  const wins = matches.filter((m) => m.endPhase === 'victory').length;
  const winRate = totalMatches > 0 ? wins / totalMatches : 0;
  const avgEndWave =
    totalMatches > 0 ? matches.reduce((a, m) => a + m.endWave, 0) / totalMatches : 0;

  const byPreset: PresetAggregate[] = config.presets.map((preset) => {
    const rows = matches.filter((m) => m.presetId === preset.id);
    const n = Math.max(1, rows.length);
    const pWins = rows.filter((r) => r.endPhase === 'victory').length;
    return {
      presetId: preset.id,
      matches: rows.length,
      wins: pWins,
      winRate: pWins / n,
      avgEndWave: rows.reduce((a, r) => a + r.endWave, 0) / n,
      avgBeaconHp: rows.reduce((a, r) => a + r.beaconHp, 0) / n,
      avgFirstContactSec: rows.reduce((a, r) => a + Math.max(0, r.firstContactSec), 0) / n,
      avgDeaths: rows.reduce((a, r) => a + r.playerDeaths, 0) / n,
      avgBeastsSlain: rows.reduce((a, r) => a + r.beastsSlain, 0) / n,
    };
  });

  const denom = Math.max(1, totalMatches);
  const summarizeLane = (lane: LaneId): LaneAggregate => ({
    avgW13TowerDmg: matches.reduce((a, m) => a + m.lanes[lane].w13TowerDmg, 0) / denom,
    avgW3OuterHpPct: matches.reduce((a, m) => a + m.lanes[lane].w3OuterHpPct, 0) / denom,
    avgTotalTowerDmg: matches.reduce((a, m) => a + m.lanes[lane].totalTowerDmg, 0) / denom,
    avgTowersLost: matches.reduce((a, m) => a + m.lanes[lane].towersLost, 0) / denom,
    avgLeakSec: matches.reduce((a, m) => a + m.lanes[lane].leakSec, 0) / denom,
    avgBeaconDmg: matches.reduce((a, m) => a + m.lanes[lane].beaconDmg, 0) / denom,
  });

  return {
    matches,
    totalMatches,
    wins,
    winRate,
    avgEndWave,
    byPreset,
    byLane: {
      left: summarizeLane('left'),
      mid: summarizeLane('mid'),
      right: summarizeLane('right'),
    },
  };
}

export function parseCliArgs(argv: readonly string[]): CliConfig {
  let useAllHeroes = false;
  let presetFilter: string[] | null = null;
  let seeds: number[] = [...DEFAULT_SEEDS];
  let maxWaves = 20;
  let mapId: BattlefieldMapId = DEFAULT_MAP_ID;
  let difficulty: GameDifficulty = DEFAULT_DIFFICULTY;
  let mutator: BattlefieldMutatorId = DEFAULT_MUTATOR;
  let doctrinePolicy: DoctrinePolicy = 'none';
  let buildPath: string | undefined;
  let huntBeasts = false;
  let json = false;
  let baseSeed = 20261128;
  let count: number | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all-heroes') {
      useAllHeroes = true;
    } else if (arg === '--hunt-beasts') {
      huntBeasts = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--presets=')) {
      presetFilter = arg
        .slice('--presets='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--seeds=')) {
      const parsed = arg
        .slice('--seeds='.length)
        .split(',')
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));
      if (parsed.length > 0) {
        seeds = parsed;
      }
    } else if (arg.startsWith('--base-seed=')) {
      const parsed = Number.parseInt(arg.slice('--base-seed='.length), 10);
      if (Number.isFinite(parsed)) baseSeed = parsed;
    } else if (arg.startsWith('--count=')) {
      const parsed = Number.parseInt(arg.slice('--count='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) count = parsed;
    } else if (arg.startsWith('--map=')) {
      mapId = parseMapId(arg.slice('--map='.length));
    } else if (arg.startsWith('--difficulty=')) {
      difficulty = parseDifficulty(arg.slice('--difficulty='.length));
    } else if (arg.startsWith('--mutator=')) {
      mutator = parseMutator(arg.slice('--mutator='.length));
    } else if (arg.startsWith('--doctrine-policy=')) {
      doctrinePolicy = parseDoctrinePolicy(arg.slice('--doctrine-policy='.length));
    } else if (arg.startsWith('--build-path=')) {
      const parsed = arg.slice('--build-path='.length).trim();
      if (parsed.length > 0) {
        buildPath = parsed;
      }
    } else if (arg.startsWith('--max-waves=')) {
      const parsed = Number.parseInt(arg.slice('--max-waves='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 20) {
        maxWaves = parsed;
      }
    }
  }

  if (count !== null) {
    seeds = Array.from({ length: count }, (_, idx) => baseSeed + idx);
  }

  const pool = useAllHeroes ? ALL_HERO_PRESETS : BALANCE_PRESETS;
  const presets = presetFilter
    ? ALL_HERO_PRESETS.filter((p) => presetFilter!.includes(p.id))
    : pool;

  return {
    presets: presets.length > 0 ? presets : BALANCE_PRESETS,
    seeds,
    mapId,
    difficulty,
    mutator,
    doctrinePolicy,
    ...(buildPath !== undefined ? { buildPath } : {}),
    maxWaves,
    huntBeasts,
    json,
  };
}

export function formatBalanceSummary(batch: BalanceBatchReport): string {
  const lines: string[] = [];
  lines.push(
    `=== Beacon Lanes Headless Balance Summary (${batch.totalMatches} matches) ===`,
  );
  lines.push(
    `Overall: ${batch.wins}/${batch.totalMatches} wins (${(batch.winRate * 100).toFixed(1)}%) | avgEndWave=${batch.avgEndWave.toFixed(1)}`,
  );
  lines.push('');
  lines.push('--- Matches ---');
  for (let i = 0; i < batch.matches.length; i++) {
    const m = batch.matches[i];
    const buildTag = m.buildPathId ? ` | build=${m.buildPathId}` : '';
    lines.push(
      `[${m.presetId.padEnd(18)}] seed=${m.seed} => ${m.endPhase.toUpperCase().padEnd(7)}@W${String(m.endWave).padStart(2)} | beacon=${String(m.beaconHp).padStart(4)} | contact=${m.firstContactSec.toFixed(1)}s | deaths=${m.playerDeaths} | beasts=${m.beastsSlain}${buildTag} | L/M/R W3=${m.lanes.left.w3OuterHpPct}%/${m.lanes.mid.w3OuterHpPct}%/${m.lanes.right.w3OuterHpPct}% | totTDmg=${m.lanes.left.totalTowerDmg}/${m.lanes.mid.totalTowerDmg}/${m.lanes.right.totalTowerDmg}`,
    );
  }
  lines.push('');
  lines.push('--- By Preset ---');
  for (let i = 0; i < batch.byPreset.length; i++) {
    const p = batch.byPreset[i];
    lines.push(
      `  ${p.presetId.padEnd(18)} | wins=${p.wins}/${p.matches} (${(p.winRate * 100).toFixed(0)}%) | avgW=${p.avgEndWave.toFixed(1)} | beacon=${p.avgBeaconHp.toFixed(0)} | contact=${p.avgFirstContactSec.toFixed(1)}s | deaths=${p.avgDeaths.toFixed(1)} | beasts=${p.avgBeastsSlain.toFixed(1)}`,
    );
  }
  lines.push('');
  lines.push('--- 3-Lane Pressure Avg ---');
  for (let l = 0; l < ALL_LANES.length; l++) {
    const lane = ALL_LANES[l];
    const s = batch.byLane[lane];
    lines.push(
      `  ${lane.padEnd(5)} | W1-3塔伤=${s.avgW13TowerDmg.toFixed(0).padStart(4)} | W3外塔=${s.avgW3OuterHpPct.toFixed(0).padStart(3)}% | 总塔伤=${s.avgTotalTowerDmg.toFixed(0).padStart(5)} | 破塔=${s.avgTowersLost.toFixed(2)} | 漏兵=${s.avgLeakSec.toFixed(1).padStart(5)}s | 伤烽火=${s.avgBeaconDmg.toFixed(0).padStart(4)}`,
    );
  }
  return lines.join('\n');
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectExecution()) {
  const cfg = parseCliArgs(process.argv.slice(2));
  const batch = runBalanceBatch(cfg);
  if (cfg.json) {
    console.log(JSON.stringify(batch, null, 2));
  } else {
    console.log(formatBalanceSummary(batch));
  }
}
