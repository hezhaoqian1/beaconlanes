import type {
  BattlefieldMapId,
  EliteAffix,
  LaneId,
  MinionArchetype,
  SeededRng,
  Vec2,
} from '../contracts.ts';
import { getBossForWave } from '../../data/enemies.ts';
import { getBeastForWave, pickBeastLair } from '../core/beasts.ts';
import { getBattlefieldMapConfig, type WoodlandLair } from './map.ts';

export interface MinionSpawnEntry {
  readonly archetype: MinionArchetype;
  readonly count: number;
  readonly eliteAffix?: EliteAffix;
  /** Optional Phase-3 tactical enemy variant without altering shared MinionArchetype contract. */
  readonly variant?: 'spire_hexer' | 'rift_caller';
}

export interface WavePlan {
  readonly wave: number;
  readonly totalSquads: number;
  readonly primaryLane: LaneId;
  readonly secondaryLane: LaneId;
  readonly lightLane: LaneId;
  readonly squads: readonly Readonly<Record<LaneId, readonly MinionSpawnEntry[]>>[];
  /** Optional per-squad central Astral Altar raider entries (Map 2: twin_altar). */
  readonly altarRaiderSquads?: readonly (readonly MinionSpawnEntry[])[];
}

export interface WaveThreatTag {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly tone: 'standard' | 'warn' | 'boss' | 'beast' | 'altar';
}

export interface UpcomingWaveIntel {
  readonly wave: number;
  readonly maxWaves: number;
  readonly mapId: BattlefieldMapId;
  readonly primaryLane: LaneId;
  readonly secondaryLane: LaneId | null;
  readonly totalSquads: number;
  readonly boss: {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly lane: LaneId;
  } | null;
  readonly beast: {
    readonly id: string;
    readonly name: string;
    readonly lairName: string;
    readonly pos: Vec2;
  } | null;
  readonly altarContestActive: boolean;
  readonly altarDoubleWave: boolean;
  readonly threats: readonly WaveThreatTag[];
}

export interface UpcomingWaveIntelParams {
  readonly wave: number;
  readonly maxWaves: number;
  readonly mapId: BattlefieldMapId;
  readonly mode: 'm0_single_lane' | 'standard_three_lane';
  readonly seed: number;
  readonly laneRotationOffset?: number;
  readonly woodlandLairs?: readonly WoodlandLair[];
}

const ALL_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
const TWIN_WING_LANES: readonly LaneId[] = ['left', 'right'];
const ALL_AFFIXES: readonly EliteAffix[] = ['frenzy', 'fortified', 'swift', 'splitter'];

function resolveWaveTotalSquads(
  clampedWave: number,
  mode: 'm0_single_lane' | 'standard_three_lane',
): number {
  if (mode === 'm0_single_lane') {
    return 3;
  }
  return clampedWave <= 5 ? 3 : clampedWave <= 12 ? 4 : 5;
}

/**
 * Single source of truth for deterministic primary-pressure lane calculation shared by
 * createStandardWavePlan, createTwinAltarWavePlan, and buildUpcomingWaveIntel.
 * Zero RNG consumption so prep-phase previews never drift from live wave spawns.
 */
export function resolveDeterministicPrimaryLane(
  wave: number,
  mapId: BattlefieldMapId,
  mode: 'm0_single_lane' | 'standard_three_lane',
  laneRotationOffset: number,
): LaneId {
  if (mode === 'm0_single_lane') {
    return 'mid';
  }
  const safeWave = Number.isFinite(wave) ? wave : 1;
  const clampedWave = Math.max(1, Math.min(20, Math.floor(safeWave)));
  if (mapId === 'twin_altar') {
    const baseOffset = Number.isFinite(laneRotationOffset)
      ? ((Math.floor(laneRotationOffset) % 2) + 2) % 2
      : 0;
    const primaryIdx = (clampedWave - 1 + baseOffset) % 2;
    return TWIN_WING_LANES[primaryIdx];
  }
  const baseOffset = Number.isFinite(laneRotationOffset)
    ? ((Math.floor(laneRotationOffset) % 3) + 3) % 3
    : 0;
  const primaryIdx = (clampedWave - 1 + baseOffset) % 3;
  return ALL_LANES[primaryIdx];
}

function resolveWoodlandLairName(lairId: WoodlandLair['id']): string {
  return lairId === 'west_grove' ? '西渊林隙' : '东渊林隙';
}

/**
 * Builds deterministic, zero-RNG prep-phase tactical intel for the upcoming wave.
 * For Map 2 (twin_altar), secondaryLane is deterministically the opposite wing.
 * For Map 1 (three_lane), secondaryLane is intentionally null because live secondary/light
 * lane pairing consumes RNG at wave start.
 */
export function buildUpcomingWaveIntel(params: UpcomingWaveIntelParams): UpcomingWaveIntel {
  const safeMaxWaves = Number.isFinite(params.maxWaves)
    ? Math.max(1, Math.floor(params.maxWaves))
    : params.mode === 'm0_single_lane'
      ? 5
      : 20;
  const safeWave = Number.isFinite(params.wave) ? Math.floor(params.wave) : 1;
  const clampedWave = Math.max(1, Math.min(safeMaxWaves, safeWave));
  const laneCount = params.mode === 'm0_single_lane' ? 1 : params.mapId === 'twin_altar' ? 2 : 3;
  const normalizedSeed = Number.isFinite(params.seed) ? Math.trunc(params.seed) >>> 0 : 0;
  const offset =
    params.laneRotationOffset !== undefined && Number.isFinite(params.laneRotationOffset)
      ? params.laneRotationOffset
      : normalizedSeed % laneCount;

  const primaryLane = resolveDeterministicPrimaryLane(
    clampedWave,
    params.mapId,
    params.mode,
    offset,
  );
  const isStandard = params.mode === 'standard_three_lane';
  const isTwinAltar = isStandard && params.mapId === 'twin_altar';
  const secondaryLane: LaneId | null = isTwinAltar
    ? primaryLane === 'left'
      ? 'right'
      : 'left'
    : null;
  const totalSquads = resolveWaveTotalSquads(clampedWave, params.mode);

  let boss: UpcomingWaveIntel['boss'] = null;
  let beast: UpcomingWaveIntel['beast'] = null;
  if (isStandard) {
    const bossDef = getBossForWave(clampedWave);
    if (bossDef) {
      boss = {
        id: bossDef.id,
        name: bossDef.name,
        title: bossDef.title,
        lane: primaryLane,
      };
    }

    const beastDef = getBeastForWave(clampedWave);
    if (beastDef) {
      const lairs =
        params.woodlandLairs && params.woodlandLairs.length > 0
          ? params.woodlandLairs
          : getBattlefieldMapConfig(params.mapId).woodlandLairs;
      const lair = pickBeastLair(normalizedSeed, clampedWave, lairs);
      beast = {
        id: beastDef.id,
        name: beastDef.name,
        lairName: resolveWoodlandLairName(lair.id),
        pos: { x: lair.pos.x, y: lair.pos.y },
      };
    }
  }

  const altarContestActive = isTwinAltar && clampedWave >= 2;
  const altarDoubleWave = isTwinAltar && clampedWave >= 8;

  const threats: WaveThreatTag[] = [];
  if (!isStandard) {
    threats.push({
      id: 'm0_lane_push',
      label: '中路兵潮',
      hint: '近战步卒与远程弓手沿中路推进',
      tone: 'standard',
    });
  } else {
    if (clampedWave === 4) {
      threats.push({
        id: 'splitter_elite',
        label: '分裂精英',
        hint: '死后分裂双幼体 · 沉默击杀可打断',
        tone: 'warn',
      });
    }
    if (clampedWave >= 7) {
      threats.push({
        id: 'spire_hexer',
        label: '蚀塔使',
        hint: '红线削塔 · 可打断',
        tone: 'warn',
      });
    }
    if (clampedWave >= 8 && clampedWave % 2 === 0) {
      threats.push({
        id: 'rift_caller',
        label: '唤潮者',
        hint: '裂隙召唤幼影 · 可打断',
        tone: 'warn',
      });
    }
    if (clampedWave >= 3) {
      threats.push({
        id: 'siege',
        label: '攻城车',
        hint: '优先拆塔',
        tone: 'warn',
      });
    }
    if (clampedWave >= 2) {
      threats.push({
        id: 'shield',
        label: '盾卫',
        hint: '正面 45% 减伤',
        tone: 'standard',
      });
    }
    if (clampedWave >= 3) {
      threats.push({
        id: 'flying',
        label: '夜蝠',
        hint: '空中单位无视地形',
        tone: 'standard',
      });
    }
    if (clampedWave >= 4) {
      threats.push({
        id: 'bomber',
        label: '自爆体',
        hint: '高伤自爆 · 可沉默打断',
        tone: 'warn',
      });
      threats.push({
        id: 'healer',
        label: '祭司',
        hint: '治疗敌军',
        tone: 'standard',
      });
    }
    if (clampedWave === 1) {
      threats.push(
        isTwinAltar
          ? {
              id: 'twin_opening',
              label: '双翼热身',
              hint: '双翼步弓推进 · 第 2 波开启中央星坛争夺',
              tone: 'standard',
            }
          : {
              id: 'three_lane_opening',
              label: '三路压线',
              hint: '三路同步步弓压进 · 关注主攻路防线',
              tone: 'standard',
            },
      );
    }
  }

  return {
    wave: clampedWave,
    maxWaves: safeMaxWaves,
    mapId: params.mapId,
    primaryLane,
    secondaryLane,
    totalSquads,
    boss,
    beast,
    altarContestActive,
    altarDoubleWave,
    threats: threats.slice(0, 5),
  };
}

/**
 * Deterministic 20-wave asymmetric three-lane choreography.
 * Every wave designates a heavy primary pressure lane, secondary lane, and light lane
 * with distinct unit compositions so the player faces real cross-lane rotation decisions.
 */
export function createStandardWavePlan(
  wave: number,
  rng: SeededRng,
  laneRotationOffset?: number,
): WavePlan {
  const safeWave = Number.isFinite(wave) ? wave : 1;
  const clampedWave = Math.max(1, Math.min(20, Math.floor(safeWave)));
  // Step squad volume smoothly (3 -> 4 at W6, 4 -> 5 at W13) instead of stacking 5-squad jump on W15 Boss
  const totalSquads = resolveWaveTotalSquads(clampedWave, 'standard_three_lane');

  // Deterministic asymmetric lane pressure rotation:
  // when a per-match offset is supplied, every 3-wave cycle rotates primary pressure across all 3 lanes once.
  const resolvedOffset =
    laneRotationOffset !== undefined && Number.isFinite(laneRotationOffset)
      ? laneRotationOffset
      : rng.int(0, 2);
  const primaryLane = resolveDeterministicPrimaryLane(
    clampedWave,
    'three_lane',
    'standard_three_lane',
    resolvedOffset,
  );
  const primaryIdx = ALL_LANES.indexOf(primaryLane);
  const secondaryIdx = (primaryIdx + 1 + rng.int(0, 1)) % 3;
  const lightIdx = 3 - primaryIdx - secondaryIdx;

  const secondaryLane = ALL_LANES[secondaryIdx];
  const lightLane = ALL_LANES[lightIdx];

  const isMilestoneWave = clampedWave % 5 === 0;
  const squads: Readonly<Record<LaneId, readonly MinionSpawnEntry[]>>[] = [];

  for (let s = 0; s < totalSquads; s++) {
    const isFirst = s === 0;
    const isFinal = s === totalSquads - 1;

    const primaryEntries: MinionSpawnEntry[] = [];
    const secondaryEntries: MinionSpawnEntry[] = [];
    const lightEntries: MinionSpawnEntry[] = [];

    // Core infantry pressure scaled smoothly across waves 1..20 so ALL 3 lanes create immediate Wave 1-3 pressure
    // while staggering W5/W9/W11 infantry bumps to fill mid-game lulls and smooth W9->W10 & W14->W15 transitions.
    const baseMelee = clampedWave <= 8 ? 4 : 5;
    const baseRanged = clampedWave <= 10 ? 2 : 3;
    const openingRangedBonus = clampedWave <= 3 && isFirst ? 1 : 0;
    const w5EscortBonus = clampedWave === 5 && (isFirst || isFinal) ? 1 : 0;

    primaryEntries.push({ archetype: 'melee', count: baseMelee + 1 + w5EscortBonus });
    primaryEntries.push({ archetype: 'ranged', count: baseRanged + openingRangedBonus });

    secondaryEntries.push({ archetype: 'melee', count: baseMelee + w5EscortBonus });
    secondaryEntries.push({ archetype: 'ranged', count: baseRanged + openingRangedBonus });

    lightEntries.push({ archetype: 'melee', count: clampedWave >= 16 ? 4 : 3 });
    lightEntries.push({ archetype: 'ranged', count: 2 + openingRangedBonus });

    // Wave 2+: Shield bearers anchor the frontline on primary lane (doubling at W11 to prevent post-W10 dropoff),
    // with secondary lane escalating from single-squad (W3-W7) to dual-squad (W8+) to keep W8-W9 lively.
    if (clampedWave >= 2) {
      primaryEntries.push({ archetype: 'shield', count: clampedWave >= 11 ? 2 : 1 });
      const secondaryHasShield =
        clampedWave >= 8
          ? isFirst || isFinal
          : clampedWave >= 6
            ? isFirst
            : clampedWave >= 3 && isFinal;
      if (secondaryHasShield) {
        secondaryEntries.push({ archetype: 'shield', count: 1 });
      }
      if (clampedWave >= 4 && isFinal) {
        lightEntries.push({ archetype: 'shield', count: 1 });
      }
    }

    // Wave 3+: Siege engines target towers & Flying bats flank secondary/light lanes
    if (clampedWave >= 3) {
      if (isFirst || isFinal) {
        primaryEntries.push({ archetype: 'siege', count: clampedWave >= 12 ? 2 : 1 });
      }
      if (clampedWave === 5 && isFinal) {
        secondaryEntries.push({ archetype: 'siege', count: 1 });
      }
      if (clampedWave >= 6 || isFirst || isFinal) {
        secondaryEntries.push({ archetype: 'flying', count: clampedWave >= 9 ? 2 : 1 });
      }
      if (isFinal) {
        lightEntries.push({ archetype: 'flying', count: 1 });
        if (clampedWave >= 15) {
          lightEntries.push({ archetype: 'siege', count: 1 });
        }
      }
    }

    // Wave 4+: Fast bombers pressure towers/heroes & Healer priests sustain pushes
    if (clampedWave >= 4) {
      if (s % 2 === 0) {
        primaryEntries.push({ archetype: 'healer', count: 1 });
      }
      if (isFinal || (clampedWave >= 8 && s === 1)) {
        secondaryEntries.push({ archetype: 'bomber', count: 1 });
      }
      if (clampedWave >= 11 && isFirst) {
        primaryEntries.push({ archetype: 'bomber', count: 1 });
      }
    }

    // Wave 4 guaranteed Phase-2 Splitting Elite debut on primary lane final squad;
    // Milestone waves (5/10/15/20) and late waves (7+): Elite commanders with deterministic affix
    // (secondary lane Elite debuts at W14 to smooth the W14->W15 Boss transition).
    if (clampedWave === 4 && isFinal) {
      primaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: 'splitter' });
    } else if (isMilestoneWave && (isFirst || isFinal)) {
      const affix = rng.pick(ALL_AFFIXES);
      primaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: affix });
    } else if (clampedWave >= 7 && isFinal) {
      const affix = rng.pick(ALL_AFFIXES);
      primaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: affix });
      if (clampedWave >= 14) {
        secondaryEntries.push({
          archetype: 'elite',
          count: 1,
          eliteAffix: rng.pick(ALL_AFFIXES),
        });
      }
    }

    // Phase-3 Rift Spire-Hexer (`夜潮蚀塔使`): guaranteed Wave 7 debut on primary lane final squad,
    // escalating to secondary lane final squad from Wave 12+ (W1-W6 strictly untouched).
    if (clampedWave >= 7 && isFinal) {
      primaryEntries.push({ archetype: 'healer', count: 1, variant: 'spire_hexer' });
      if (clampedWave >= 12) {
        secondaryEntries.push({ archetype: 'healer', count: 1, variant: 'spire_hexer' });
      }
    }

    // Phase-3b Summoner — Rift Caller (`夜隙唤潮者`): guaranteed Wave 8 debut on primary lane opening squad,
    // appearing on even waves (W8/10/12/14/16/18/20) on primary lane only to keep late-game swarm count readable.
    if (clampedWave >= 8 && clampedWave % 2 === 0 && isFirst) {
      primaryEntries.push({ archetype: 'healer', count: 1, variant: 'rift_caller' });
    }

    const squad: Record<LaneId, readonly MinionSpawnEntry[]> = {
      left: [],
      mid: [],
      right: [],
    };
    squad[primaryLane] = primaryEntries;
    squad[secondaryLane] = secondaryEntries;
    squad[lightLane] = lightEntries;
    squads.push(squad);
  }

  return {
    wave: clampedWave,
    totalSquads,
    primaryLane,
    secondaryLane,
    lightLane,
    squads,
  };
}

/**
 * Deterministic 20-wave choreography for Map 2 (`twin_altar` — 双翼星坛):
 * - Two concentrated wing lanes (`left` / `right`) alternating Heavy Wing vs Pressure Wing every wave.
 * - No mid-lane minions; instead Waves 2..20 dispatch agile central Astral Altar raider packs
 *   (`altarRaiderSquads`) that rush the center ring `(600, 820)` and surge into the undefended Beacon if uncontested.
 */
export function createTwinAltarWavePlan(
  wave: number,
  rng: SeededRng,
  laneRotationOffset?: number,
): WavePlan {
  const safeWave = Number.isFinite(wave) ? wave : 1;
  const clampedWave = Math.max(1, Math.min(20, Math.floor(safeWave)));
  const totalSquads = resolveWaveTotalSquads(clampedWave, 'standard_three_lane');

  const resolvedOffset =
    laneRotationOffset !== undefined && Number.isFinite(laneRotationOffset)
      ? laneRotationOffset
      : rng.int(0, 1);
  const primaryLane = resolveDeterministicPrimaryLane(
    clampedWave,
    'twin_altar',
    'standard_three_lane',
    resolvedOffset,
  );
  const secondaryLane: LaneId = primaryLane === 'left' ? 'right' : 'left';

  const isMilestoneWave = clampedWave % 5 === 0;
  const squads: Readonly<Record<LaneId, readonly MinionSpawnEntry[]>>[] = [];
  const altarRaiderSquads: (readonly MinionSpawnEntry[])[] = [];

  for (let s = 0; s < totalSquads; s++) {
    const isFirst = s === 0;
    const isFinal = s === totalSquads - 1;

    const primaryEntries: MinionSpawnEntry[] = [];
    const secondaryEntries: MinionSpawnEntry[] = [];
    const raiderEntries: MinionSpawnEntry[] = [];

    // Two concentrated wings: steady infantry density tuned for 6-tower flank defense + central Altar tug-of-war
    const baseMelee = clampedWave <= 8 ? 4 : 5;
    const baseRanged = clampedWave <= 10 ? 2 : 3;
    const openingRangedBonus = clampedWave <= 3 && isFirst ? 1 : 0;

    primaryEntries.push({ archetype: 'melee', count: baseMelee + 1 });
    primaryEntries.push({ archetype: 'ranged', count: baseRanged + openingRangedBonus });

    secondaryEntries.push({ archetype: 'melee', count: baseMelee });
    secondaryEntries.push({ archetype: 'ranged', count: baseRanged + openingRangedBonus });

    // Wave 2+: Shield bearers on heavy wing & staggered on secondary wing
    if (clampedWave >= 2) {
      primaryEntries.push({ archetype: 'shield', count: clampedWave >= 12 ? 2 : 1 });
      if (clampedWave >= 6 ? isFirst || isFinal : isFinal) {
        secondaryEntries.push({ archetype: 'shield', count: 1 });
      }
    }

    // Wave 3+: Siege & Flying pressure across both wings
    if (clampedWave >= 3) {
      if (isFirst || isFinal) {
        primaryEntries.push({ archetype: 'siege', count: clampedWave >= 13 ? 2 : 1 });
      }
      if (clampedWave >= 5 && isFinal) {
        secondaryEntries.push({ archetype: 'siege', count: 1 });
      }
      if (clampedWave >= 6 || isFirst || isFinal) {
        secondaryEntries.push({ archetype: 'flying', count: clampedWave >= 10 ? 2 : 1 });
      }
      if (clampedWave >= 9 && isFinal) {
        primaryEntries.push({ archetype: 'flying', count: 1 });
      }
    }

    // Wave 4+: Healers & Bombers
    if (clampedWave >= 4) {
      if (s % 2 === 0) {
        primaryEntries.push({ archetype: 'healer', count: 1 });
      }
      if (isFinal || (clampedWave >= 9 && s === 1)) {
        secondaryEntries.push({ archetype: 'bomber', count: 1 });
      }
      if (clampedWave >= 12 && isFirst) {
        primaryEntries.push({ archetype: 'bomber', count: 1 });
      }
    }

    // Wave 4 Splitter Elite debut + Milestone / Late Elites
    if (clampedWave === 4 && isFinal) {
      primaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: 'splitter' });
    } else if (isMilestoneWave && (isFirst || isFinal)) {
      primaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: rng.pick(ALL_AFFIXES) });
    } else if (clampedWave >= 7 && isFinal) {
      primaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: rng.pick(ALL_AFFIXES) });
      if (clampedWave >= 15) {
        secondaryEntries.push({ archetype: 'elite', count: 1, eliteAffix: rng.pick(ALL_AFFIXES) });
      }
    }

    // Phase-3 Spire-Hexer (W7+ primary final, W13+ secondary final)
    if (clampedWave >= 7 && isFinal) {
      primaryEntries.push({ archetype: 'healer', count: 1, variant: 'spire_hexer' });
      if (clampedWave >= 13) {
        secondaryEntries.push({ archetype: 'healer', count: 1, variant: 'spire_hexer' });
      }
    }

    // Phase-3b Rift Caller (even waves W8+ primary opening)
    if (clampedWave >= 8 && clampedWave % 2 === 0 && isFirst) {
      primaryEntries.push({ archetype: 'healer', count: 1, variant: 'rift_caller' });
    }

    // Central Astral Altar Raider packs (W2..W20):
    // Opening pack (squad 0) rushes the central altar; from W8+, a second contest wave arrives on squad 2
    if (clampedWave >= 2 && (isFirst || (clampedWave >= 8 && s === 2))) {
      raiderEntries.push({ archetype: 'melee', count: clampedWave >= 13 ? 3 : 2 });
      raiderEntries.push({ archetype: 'ranged', count: clampedWave >= 11 ? 2 : 1 });
      raiderEntries.push({ archetype: 'shield', count: 1 });
      if (clampedWave >= 6 && isFirst) {
        raiderEntries.push({ archetype: 'healer', count: 1 });
      }
      if (clampedWave >= 10 && isFirst && clampedWave % 2 === 0) {
        raiderEntries.push({
          archetype: 'elite',
          count: 1,
          eliteAffix: clampedWave === 10 ? 'swift' : rng.pick(ALL_AFFIXES),
        });
      }
    }

    const squad: Record<LaneId, readonly MinionSpawnEntry[]> = {
      left: [],
      mid: [],
      right: [],
    };
    squad[primaryLane] = primaryEntries;
    squad[secondaryLane] = secondaryEntries;
    squads.push(squad);
    altarRaiderSquads.push(raiderEntries);
  }

  return {
    wave: clampedWave,
    totalSquads,
    primaryLane,
    secondaryLane,
    lightLane: secondaryLane,
    squads,
    altarRaiderSquads,
  };
}
