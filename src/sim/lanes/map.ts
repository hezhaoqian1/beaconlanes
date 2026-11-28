import type { LaneId, LaneWaypointMap, Team, TowerTier, Vec2 } from '../contracts.ts';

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
  Object.freeze({ x: 220, y: 140 }),
  Object.freeze({ x: 190, y: 600 }),
  Object.freeze({ x: 200, y: 1160 }),
  Object.freeze({ x: 390, y: 1480 }),
  Object.freeze({ x: 600, y: 1620 }),
]);

const RIGHT_WAYPOINTS: readonly Vec2[] = Object.freeze([
  Object.freeze({ x: 980, y: 140 }),
  Object.freeze({ x: 1010, y: 600 }),
  Object.freeze({ x: 1000, y: 1160 }),
  Object.freeze({ x: 810, y: 1480 }),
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
export const ALLY_MID_SPAWN: Readonly<Vec2> = Object.freeze({ x: 600, y: 1510 });
export const ENEMY_MID_SPAWN: Readonly<Vec2> = Object.freeze({ x: 600, y: 140 });

export const ALLY_LANE_SPAWNS: Readonly<Record<LaneId, Readonly<Vec2>>> = Object.freeze({
  left: Object.freeze({ x: 430, y: 1500 }),
  mid: ALLY_MID_SPAWN,
  right: Object.freeze({ x: 770, y: 1500 }),
});

export const ENEMY_LANE_SPAWNS: Readonly<Record<LaneId, Readonly<Vec2>>> = Object.freeze({
  left: Object.freeze({ x: 220, y: 140 }),
  mid: ENEMY_MID_SPAWN,
  right: Object.freeze({ x: 980, y: 140 }),
});

export interface TowerPlacement {
  readonly lane: LaneId;
  readonly tier: TowerTier;
  readonly pos: Readonly<Vec2>;
}

export const STANDARD_TOWER_PLACEMENTS: readonly TowerPlacement[] = Object.freeze([
  Object.freeze({ lane: 'left', tier: 'outer', pos: Object.freeze({ x: 200, y: 1140 }) }),
  Object.freeze({ lane: 'mid', tier: 'outer', pos: M0_TOWER_POS }),
  Object.freeze({ lane: 'right', tier: 'outer', pos: Object.freeze({ x: 1000, y: 1140 }) }),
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
  const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
  if (mode === 'm0_single_lane') {
    const minX = 600 - LANE_HALF_WIDTH + r;
    const maxX = 600 + LANE_HALF_WIDTH - r;
    const minY = M0_MIN_Y + r;
    const maxY = M0_MAX_Y - r;
    return {
      x: clampAxis(pos.x, minX, maxX),
      y: clampAxis(pos.y, minY, maxY),
    };
  }

  const minX = THREE_LANE_MARGIN + r;
  const maxX = MAP_WIDTH - THREE_LANE_MARGIN - r;
  const minY = THREE_LANE_MARGIN + r;
  const maxY = MAP_HEIGHT - THREE_LANE_MARGIN - r;
  return {
    x: clampAxis(pos.x, minX, maxX),
    y: clampAxis(pos.y, minY, maxY),
  };
}

export function getLaneWaypointsForTeam(lane: LaneId, team: Team): readonly Vec2[] {
  if (team === 'ally') {
    return ALLY_WAYPOINTS[lane];
  }
  return LANE_WAYPOINTS[lane];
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

    // <= breaks exact vertex ties in favor of the farther-forward segment
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestSegment = i;
    }
  }

  return bestSegment + 1;
}
