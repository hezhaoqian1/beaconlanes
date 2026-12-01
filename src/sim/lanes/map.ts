import type {
  BattlefieldMapId,
  LaneId,
  LaneWaypointMap,
  Team,
  TowerTier,
  Vec2,
} from '../contracts.ts';

export const DEFAULT_MAP_ID: BattlefieldMapId = 'three_lane';
export const ALL_MAP_IDS: readonly BattlefieldMapId[] = Object.freeze(['three_lane', 'twin_altar']);
const MAP_STORAGE_KEY = 'beaconlanes.map.v1';

export interface MapStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const MAP_WIDTH = 1200;
export const MAP_HEIGHT = 1800;
export const LANE_HALF_WIDTH = 155;

export const M0_MIN_Y = 120;
export const M0_MAX_Y = 1680;
export const THREE_LANE_MARGIN = 40;

const MID_WAYPOINTS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 600, y: 140 }),
  Object.freeze({ x: 600, y: 560 }),
  Object.freeze({ x: 600, y: 1120 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

const LEFT_WAYPOINTS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 200, y: 140 }),
  Object.freeze({ x: 190, y: 580 }),
  Object.freeze({ x: 200, y: 1060 }),
  Object.freeze({ x: 360, y: 1410 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

const RIGHT_WAYPOINTS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 1000, y: 140 }),
  Object.freeze({ x: 1010, y: 580 }),
  Object.freeze({ x: 1000, y: 1060 }),
  Object.freeze({ x: 840, y: 1410 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

export const LANE_WAYPOINTS: LaneWaypointMap = Object.freeze({
  left: LEFT_WAYPOINTS,
  mid: MID_WAYPOINTS,
  right: RIGHT_WAYPOINTS,
});

const ALLY_WAYPOINTS: LaneWaypointMap = Object.freeze({
  left: Object.freeze([...LEFT_WAYPOINTS].reverse()),
  mid: Object.freeze([...MID_WAYPOINTS].reverse()),
  right: Object.freeze([...RIGHT_WAYPOINTS].reverse()),
});

export const BEACON_POS: Readonly<Vec2> = Object.freeze({ x: 600, y: 1620 });
export const M0_TOWER_POS: Readonly<Vec2> = Object.freeze({ x: 600, y: 1140 });
export const HERO_SPAWN_POS: Readonly<Vec2> = Object.freeze({ x: 600, y: 1360 });
/** Frontline opening spawn for standard three-lane mode: frames all 3 outer towers & woodland crossing on Frame 0. */
export const STANDARD_HERO_SPAWN_POS: Readonly<Vec2> = Object.freeze({ x: 600, y: 860 });
export const ALLY_MID_SPAWN: Readonly<Vec2> = Object.freeze({ x: 600, y: 1510 });
export const ENEMY_MID_SPAWN: Readonly<Vec2> = Object.freeze({ x: 600, y: 140 });

export const ALLY_LANE_SPAWNS: Readonly<Record<LaneId, Readonly<Vec2>>> = Object.freeze({
  left: Object.freeze({ x: 435, y: 1500 }),
  mid: ALLY_MID_SPAWN,
  right: Object.freeze({ x: 765, y: 1500 }),
});

export const ENEMY_LANE_SPAWNS: Readonly<Record<LaneId, Readonly<Vec2>>> = Object.freeze({
  left: Object.freeze({ x: 200, y: 140 }),
  mid: ENEMY_MID_SPAWN,
  right: Object.freeze({ x: 1000, y: 140 }),
});

export const COMPANION_LANE_POSTS: Readonly<Record<LaneId, Readonly<Vec2>>> = Object.freeze({
  left: Object.freeze({ x: 225, y: 1120 }),
  mid: Object.freeze({ x: 600, y: 1120 }),
  right: Object.freeze({ x: 975, y: 1120 }),
});

export interface TowerPlacement {
  readonly lane: LaneId;
  readonly tier: TowerTier;
  readonly pos: Readonly<Vec2>;
}

/**
 * Full 9-tower layout for standard three-lane mode:
 * 3 tiers per lane (outer 前哨塔, wall 城墙塔, inner 内城塔), progressively stronger closer to the Beacon.
 */
export const STANDARD_TOWER_PLACEMENTS: readonly TowerPlacement[] = Object.freeze([
  // Left wing
  Object.freeze({ lane: 'left', tier: 'outer', pos: Object.freeze({ x: 192, y: 620 }) }),
  Object.freeze({ lane: 'left', tier: 'wall', pos: Object.freeze({ x: 202, y: 1040 }) }),
  Object.freeze({ lane: 'left', tier: 'inner', pos: Object.freeze({ x: 368, y: 1412 }) }),
  // Mid lane
  Object.freeze({ lane: 'mid', tier: 'outer', pos: Object.freeze({ x: 600, y: 620 }) }),
  Object.freeze({ lane: 'mid', tier: 'wall', pos: Object.freeze({ x: 600, y: 1040 }) }),
  Object.freeze({ lane: 'mid', tier: 'inner', pos: Object.freeze({ x: 600, y: 1430 }) }),
  // Right wing
  Object.freeze({ lane: 'right', tier: 'outer', pos: Object.freeze({ x: 1008, y: 620 }) }),
  Object.freeze({ lane: 'right', tier: 'wall', pos: Object.freeze({ x: 998, y: 1040 }) }),
  Object.freeze({ lane: 'right', tier: 'inner', pos: Object.freeze({ x: 832, y: 1412 }) }),
]);

export interface WoodlandLair {
  readonly id: 'west_grove' | 'east_grove';
  readonly pos: Readonly<Vec2>;
  readonly radius: number;
}

/** Neutral woodland clearings between lanes (cross-lane paths + M2 Night Beast arenas). */
export const WOODLAND_LAIRS: readonly WoodlandLair[] = Object.freeze([
  Object.freeze({ id: 'west_grove', pos: Object.freeze({ x: 398, y: 830 }), radius: 74 }),
  Object.freeze({ id: 'east_grove', pos: Object.freeze({ x: 802, y: 830 }), radius: 74 }),
]);

/** Cross-lane woodland footpaths connecting left <-> mid <-> right for hero rotation. */
export const WOODLAND_CROSSINGS: readonly (readonly Vec2[])[] = Object.freeze([
  Object.freeze([
    Object.freeze({ x: 195, y: 830 }),
    Object.freeze({ x: 398, y: 830 }),
    Object.freeze({ x: 600, y: 830 }),
    Object.freeze({ x: 802, y: 830 }),
    Object.freeze({ x: 1005, y: 830 }),
  ]),
  Object.freeze([
    Object.freeze({ x: 270, y: 1235 }),
    Object.freeze({ x: 600, y: 1235 }),
    Object.freeze({ x: 930, y: 1235 }),
  ]),
]);

function clampAxis(value: number, min: number, max: number): number {
  const mid = (min + max) * 0.5;
  if (!Number.isFinite(value)) {
    return mid;
  }
  if (min > max) {
    return mid;
  }
  return Math.max(min, Math.min(max, value));
}

export function clampToPlayableBounds(
  pos: Vec2,
  radius: number,
  mode: 'm0_single_lane' | 'standard_three_lane',
): Vec2 {
  const out: Vec2 = { x: pos.x, y: pos.y };
  return clampPosInPlace(out, radius, mode);
}

/** In-place playable-bounds clamp for zero-allocation hot movement/separation loops. */
export function clampPosInPlace(
  pos: Vec2,
  radius: number,
  mode: 'm0_single_lane' | 'standard_three_lane',
): Vec2 {
  const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
  if (mode === 'm0_single_lane') {
    const minX = 600 - LANE_HALF_WIDTH + r;
    const maxX = 600 + LANE_HALF_WIDTH - r;
    const minY = M0_MIN_Y + r;
    const maxY = M0_MAX_Y - r;
    pos.x = clampAxis(pos.x, minX, maxX);
    pos.y = clampAxis(pos.y, minY, maxY);
    return pos;
  }

  const minX = THREE_LANE_MARGIN + r;
  const maxX = MAP_WIDTH - THREE_LANE_MARGIN - r;
  const minY = THREE_LANE_MARGIN + r;
  const maxY = MAP_HEIGHT - THREE_LANE_MARGIN - r;
  pos.x = clampAxis(pos.x, minX, maxX);
  pos.y = clampAxis(pos.y, minY, maxY);
  return pos;
}

export function getLaneWaypointsForTeam(
  lane: LaneId,
  team: Team,
  mapId: BattlefieldMapId = DEFAULT_MAP_ID,
): readonly Vec2[] {
  const cfg = getBattlefieldMapConfig(mapId);
  if (team === 'ally') {
    return cfg.allyWaypoints[lane];
  }
  return cfg.laneWaypoints[lane];
}

export interface AstralAltarMapSpec {
  readonly pos: Readonly<Vec2>;
  readonly radius: number;
  readonly raiderSpawnPos: Readonly<Vec2>;
  readonly approachWaypoints: readonly Readonly<Vec2>[];
  readonly surgeWaypoints: readonly Readonly<Vec2>[];
}

export interface BattlefieldMapConfig {
  readonly id: BattlefieldMapId;
  readonly name: string;
  readonly shortLabel: string;
  readonly tag: string;
  readonly description: string;
  readonly activeLanes: readonly LaneId[];
  readonly laneWaypoints: LaneWaypointMap;
  readonly allyWaypoints: LaneWaypointMap;
  readonly towerPlacements: readonly TowerPlacement[];
  readonly allyLaneSpawns: Readonly<Record<LaneId, Readonly<Vec2>>>;
  readonly enemyLaneSpawns: Readonly<Record<LaneId, Readonly<Vec2>>>;
  readonly companionLanePosts: Readonly<Record<LaneId, Readonly<Vec2>>>;
  readonly heroSpawnPos: Readonly<Vec2>;
  readonly woodlandLairs: readonly WoodlandLair[];
  readonly woodlandCrossings: readonly (readonly Vec2[])[];
  readonly altar: AstralAltarMapSpec | null;
}

const TWIN_ALTAR_LEFT_WAYPOINTS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 180, y: 140 }),
  Object.freeze({ x: 165, y: 580 }),
  Object.freeze({ x: 175, y: 1020 }),
  Object.freeze({ x: 340, y: 1400 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

const TWIN_ALTAR_RIGHT_WAYPOINTS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 1020, y: 140 }),
  Object.freeze({ x: 1035, y: 580 }),
  Object.freeze({ x: 1025, y: 1020 }),
  Object.freeze({ x: 860, y: 1400 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

const TWIN_ALTAR_CENTER_AXIS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 600, y: 140 }),
  Object.freeze({ x: 600, y: 500 }),
  Object.freeze({ x: 600, y: 820 }),
  Object.freeze({ x: 600, y: 1240 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

export const TWIN_ALTAR_LANE_WAYPOINTS: LaneWaypointMap = Object.freeze({
  left: TWIN_ALTAR_LEFT_WAYPOINTS,
  mid: TWIN_ALTAR_CENTER_AXIS,
  right: TWIN_ALTAR_RIGHT_WAYPOINTS,
});

const TWIN_ALTAR_ALLY_WAYPOINTS: LaneWaypointMap = Object.freeze({
  left: Object.freeze([...TWIN_ALTAR_LEFT_WAYPOINTS].reverse()),
  mid: Object.freeze([...TWIN_ALTAR_CENTER_AXIS].reverse()),
  right: Object.freeze([...TWIN_ALTAR_RIGHT_WAYPOINTS].reverse()),
});

export const TWIN_ALTAR_TOWER_PLACEMENTS: readonly TowerPlacement[] = Object.freeze([
  // Left wing (3 towers)
  Object.freeze({ lane: 'left', tier: 'outer', pos: Object.freeze({ x: 170, y: 600 }) }),
  Object.freeze({ lane: 'left', tier: 'wall', pos: Object.freeze({ x: 180, y: 1020 }) }),
  Object.freeze({ lane: 'left', tier: 'inner', pos: Object.freeze({ x: 352, y: 1405 }) }),
  // Right wing (3 towers)
  Object.freeze({ lane: 'right', tier: 'outer', pos: Object.freeze({ x: 1030, y: 600 }) }),
  Object.freeze({ lane: 'right', tier: 'wall', pos: Object.freeze({ x: 1020, y: 1020 }) }),
  Object.freeze({ lane: 'right', tier: 'inner', pos: Object.freeze({ x: 848, y: 1405 }) }),
]);

/** Shifted north-west / north-east clearings (>=210px from wings & center raider axis, 383px from Altar). */
export const TWIN_ALTAR_WOODLAND_LAIRS: readonly WoodlandLair[] = Object.freeze([
  Object.freeze({ id: 'west_grove', pos: Object.freeze({ x: 390, y: 500 }), radius: 72 }),
  Object.freeze({ id: 'east_grove', pos: Object.freeze({ x: 810, y: 500 }), radius: 72 }),
]);

export const TWIN_ALTAR_CROSSINGS: readonly (readonly Vec2[])[] = Object.freeze([
  Object.freeze([
    Object.freeze({ x: 175, y: 820 }),
    Object.freeze({ x: 600, y: 820 }),
    Object.freeze({ x: 1025, y: 820 }),
  ]),
  Object.freeze([
    Object.freeze({ x: 265, y: 1240 }),
    Object.freeze({ x: 600, y: 1240 }),
    Object.freeze({ x: 935, y: 1240 }),
  ]),
]);

export const TWIN_ALTAR_SPEC: AstralAltarMapSpec = Object.freeze({
  pos: Object.freeze({ x: 600, y: 820 }),
  radius: 148,
  raiderSpawnPos: Object.freeze({ x: 600, y: 140 }),
  approachWaypoints: Object.freeze([
    Object.freeze({ x: 600, y: 140 }),
    Object.freeze({ x: 600, y: 500 }),
    Object.freeze({ x: 600, y: 820 }),
  ]),
  surgeWaypoints: Object.freeze([
    Object.freeze({ x: 600, y: 820 }),
    Object.freeze({ x: 600, y: 1240 }),
    Object.freeze({ x: 600, y: 1620 }),
  ]),
});

export const BATTLEFIELD_MAPS: Readonly<Record<BattlefieldMapId, BattlefieldMapConfig>> =
  Object.freeze({
    three_lane: Object.freeze({
      id: 'three_lane',
      name: '烽垣三路',
      shortLabel: '三路',
      tag: '经典三线守垣',
      description: '左/中/右三路 9 座防御塔，双林地巨兽，强调均衡分路与多线联动。',
      activeLanes: Object.freeze(['left', 'mid', 'right'] as const),
      laneWaypoints: LANE_WAYPOINTS,
      allyWaypoints: ALLY_WAYPOINTS,
      towerPlacements: STANDARD_TOWER_PLACEMENTS,
      allyLaneSpawns: ALLY_LANE_SPAWNS,
      enemyLaneSpawns: ENEMY_LANE_SPAWNS,
      companionLanePosts: COMPANION_LANE_POSTS,
      heroSpawnPos: STANDARD_HERO_SPAWN_POS,
      woodlandLairs: WOODLAND_LAIRS,
      woodlandCrossings: WOODLAND_CROSSINGS,
      altar: null,
    }),
    twin_altar: Object.freeze({
      id: 'twin_altar',
      name: '双翼星坛',
      shortLabel: '双翼星坛',
      tag: '双路 + 中央争夺',
      description:
        '仅左/右两翼 6 塔且无中路防御塔，中央「星渊古坛」每波爆发夺点拉锯，逼迫主控高频转线争点。',
      activeLanes: Object.freeze(['left', 'right'] as const),
      laneWaypoints: TWIN_ALTAR_LANE_WAYPOINTS,
      allyWaypoints: TWIN_ALTAR_ALLY_WAYPOINTS,
      towerPlacements: TWIN_ALTAR_TOWER_PLACEMENTS,
      allyLaneSpawns: Object.freeze({
        left: Object.freeze({ x: 425, y: 1495 }),
        mid: ALLY_MID_SPAWN,
        right: Object.freeze({ x: 775, y: 1495 }),
      }),
      enemyLaneSpawns: Object.freeze({
        left: Object.freeze({ x: 180, y: 140 }),
        mid: ENEMY_MID_SPAWN,
        right: Object.freeze({ x: 1020, y: 140 }),
      }),
      companionLanePosts: Object.freeze({
        left: Object.freeze({ x: 205, y: 1080 }),
        mid: Object.freeze({ x: 600, y: 1180 }),
        right: Object.freeze({ x: 995, y: 1080 }),
      }),
      heroSpawnPos: Object.freeze({ x: 600, y: 940 }),
      woodlandLairs: TWIN_ALTAR_WOODLAND_LAIRS,
      woodlandCrossings: TWIN_ALTAR_CROSSINGS,
      altar: TWIN_ALTAR_SPEC,
    }),
  });

export function isBattlefieldMapId(value: unknown): value is BattlefieldMapId {
  return value === 'three_lane' || value === 'twin_altar';
}

export function parseMapId(raw: unknown): BattlefieldMapId {
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (isBattlefieldMapId(normalized)) {
      return normalized;
    }
  }
  return DEFAULT_MAP_ID;
}

export function getBattlefieldMapConfig(mapId?: BattlefieldMapId): BattlefieldMapConfig {
  return BATTLEFIELD_MAPS[mapId && isBattlefieldMapId(mapId) ? mapId : DEFAULT_MAP_ID];
}

function resolveDefaultMapStorage(): MapStorageLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadSavedMapId(
  storage: MapStorageLike | null = resolveDefaultMapStorage(),
): BattlefieldMapId {
  if (!storage) {
    return DEFAULT_MAP_ID;
  }
  try {
    return parseMapId(storage.getItem(MAP_STORAGE_KEY));
  } catch {
    return DEFAULT_MAP_ID;
  }
}

export function saveMapId(
  mapId: BattlefieldMapId,
  storage: MapStorageLike | null = resolveDefaultMapStorage(),
): void {
  if (!storage || !isBattlefieldMapId(mapId)) {
    return;
  }
  try {
    storage.setItem(MAP_STORAGE_KEY, mapId);
  } catch {
    // Ignore storage errors safely
  }
}

/**
 * Finds the first waypoint ahead of `pos` along `waypoints` by projecting `pos`
 * onto each consecutive segment and returning the end index of the closest segment.
 * Ties favor the farther-forward segment so units never march backwards on spawn.
 */
export function findInitialWaypointIndex(pos: Vec2, waypoints: readonly Vec2[]): number {
  if (waypoints.length <= 1) {
    return 0;
  }
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    return 1;
  }

  let bestSegment = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const apx = pos.x - a.x;
    const apy = pos.y - a.y;
    const abLenSq = abx * abx + aby * aby;
    const t = abLenSq <= 1e-12 ? 0 : Math.max(0, Math.min(1, (apx * abx + apy * aby) / abLenSq));
    const cx = a.x + abx * t;
    const cy = a.y + aby * t;
    const dx = pos.x - cx;
    const dy = pos.y - cy;
    const dSq = dx * dx + dy * dy;

    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestSegment = i;
    }
  }

  return bestSegment + 1;
}
