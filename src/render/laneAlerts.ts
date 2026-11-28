import type { LaneId, SimEvent, SimWorldView, UnitState, Vec2 } from '../sim/contracts.ts';
import { SIM_TICK_RATE } from '../sim/contracts.ts';

export type LaneUrgency = 'safe' | 'pressure' | 'critical';

export interface LaneAlertStatus {
  readonly lane: LaneId;
  readonly urgency: LaneUrgency;
  readonly reason: string;
  readonly enemyCount: number;
  readonly allyCount: number;
  readonly livingTowers: number;
  readonly focusPos: Vec2;
}

export interface ViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LaneAlertTracker {
  readonly laneTowerHitTick: Map<LaneId, number>;
  readonly towerLaneById: Map<number, LaneId>;
  indexedSeed: number | null;
  beaconHitTick: number;
}

const ALL_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
const HIT_ALERT_WINDOW_TICKS = 3 * SIM_TICK_RATE; // 3s after tower/beacon takes damage
const INNER_DANGER_Y = 1240;
const MIDFIELD_PRESSURE_Y = 700;

export function createLaneAlertTracker(): LaneAlertTracker {
  return {
    laneTowerHitTick: new Map<LaneId, number>(),
    towerLaneById: new Map<number, LaneId>(),
    indexedSeed: null,
    beaconHitTick: -99999,
  };
}

export function resetLaneAlertTracker(tracker: LaneAlertTracker): void {
  tracker.laneTowerHitTick.clear();
  tracker.towerLaneById.clear();
  tracker.indexedSeed = null;
  tracker.beaconHitTick = -99999;
}

export function recordLaneAlertEvents(
  tracker: LaneAlertTracker,
  view: SimWorldView,
  events: readonly SimEvent[],
): void {
  if (events.length === 0) {
    return;
  }

  let towersIndexedThisCall = false;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'tower_destroyed') {
      tracker.laneTowerHitTick.set(ev.lane, ev.tick);
      continue;
    }
    if (ev.type !== 'damage' || (ev.amount <= 0 && ev.blocked <= 0)) {
      continue;
    }
    if (ev.targetId === view.beaconId) {
      tracker.beaconHitTick = ev.tick;
      continue;
    }
    if (!towersIndexedThisCall && (tracker.indexedSeed !== view.seed || tracker.towerLaneById.size === 0)) {
      tracker.towerLaneById.clear();
      for (let u = 0; u < view.units.length; u++) {
        const unit = view.units[u];
        if (unit.kind === 'tower' && unit.lane !== null) {
          tracker.towerLaneById.set(unit.id, unit.lane);
        }
      }
      tracker.indexedSeed = view.seed;
      towersIndexedThisCall = true;
    }
    const towerLane = tracker.towerLaneById.get(ev.targetId);
    if (towerLane !== undefined) {
      tracker.laneTowerHitTick.set(towerLane, ev.tick);
    }
  }
}

export function evaluateLaneAlerts(
  view: SimWorldView,
  tracker: LaneAlertTracker,
): Record<LaneId, LaneAlertStatus> {
  const playerHero = view.units.find((u) => u.id === view.playerHeroId) ?? null;
  const beacon = view.units.find((u) => u.id === view.beaconId) ?? null;
  const beaconUnderAttack = view.tick - tracker.beaconHitTick <= HIT_ALERT_WINDOW_TICKS;

  const result = {} as Record<LaneId, LaneAlertStatus>;

  for (let i = 0; i < ALL_LANES.length; i++) {
    const lane = ALL_LANES[i];
    const waypoints = view.laneWaypoints[lane];
    const defaultPos =
      waypoints && waypoints.length > 0
        ? waypoints[Math.floor(waypoints.length / 2)]
        : { x: view.mapWidth * 0.5, y: view.mapHeight * 0.5 };

    let enemyCount = 0;
    let allyCount = 0;
    let deepestEnemyY = -Infinity;
    let deepestEnemyPos: Vec2 | null = null;
    let livingTowers = 0;
    let damagedLowTower: UnitState | null = null;
    let frontTower: UnitState | null = null;

    for (let u = 0; u < view.units.length; u++) {
      const unit = view.units[u];
      if (!unit.alive) {
        continue;
      }
      if (unit.kind === 'tower' && unit.lane === lane) {
        livingTowers += 1;
        if (!frontTower || unit.pos.y < frontTower.pos.y) {
          frontTower = unit;
        }
        if (unit.maxHp > 0 && unit.hp / unit.maxHp <= 0.5) {
          if (!damagedLowTower || unit.hp / unit.maxHp < damagedLowTower.hp / damagedLowTower.maxHp) {
            damagedLowTower = unit;
          }
        }
        continue;
      }
      if (unit.lane !== lane) {
        continue;
      }
      if (unit.team === 'enemy') {
        enemyCount += 1;
        if (unit.pos.y > deepestEnemyY) {
          deepestEnemyY = unit.pos.y;
          deepestEnemyPos = unit.pos;
        }
      } else if (unit.team === 'ally' && unit.kind === 'minion') {
        allyCount += 1;
      }
    }

    const lastTowerHit = tracker.laneTowerHitTick.get(lane) ?? -99999;
    const towerUnderAttack = view.tick - lastTowerHit <= HIT_ALERT_WINDOW_TICKS;
    const playerNearLane =
      playerHero !== null &&
      playerHero.alive &&
      deepestEnemyPos !== null &&
      Math.hypot(playerHero.pos.x - deepestEnemyPos.x, playerHero.pos.y - deepestEnemyPos.y) <= 360;

    let urgency: LaneUrgency = 'safe';
    let reason = '稳固';
    let focusPos: Vec2 = deepestEnemyPos ?? frontTower?.pos ?? defaultPos;

    if (beaconUnderAttack && beacon && (lane === 'mid' || deepestEnemyY >= INNER_DANGER_Y)) {
      urgency = 'critical';
      reason = '烽火台受袭';
      focusPos = beacon.pos;
    } else if (towerUnderAttack && enemyCount > 0) {
      urgency = 'critical';
      reason = frontTower ? `${frontTower.name}受袭` : '防御塔受袭';
      focusPos = frontTower?.pos ?? deepestEnemyPos ?? defaultPos;
    } else if (deepestEnemyY >= INNER_DANGER_Y && enemyCount > 0) {
      urgency = 'critical';
      reason = '敌军逼近内城';
      focusPos = deepestEnemyPos ?? defaultPos;
    } else if (damagedLowTower !== null && enemyCount >= 2 && deepestEnemyY >= damagedLowTower.pos.y - 320) {
      urgency = 'critical';
      reason = `${damagedLowTower.name}危急`;
      focusPos = damagedLowTower.pos;
    } else if (livingTowers === 0 && enemyCount > 0 && view.activeLanes.includes(lane)) {
      urgency = 'critical';
      reason = '防线失守';
      focusPos = deepestEnemyPos ?? defaultPos;
    } else if (
      enemyCount > 0 &&
      ((enemyCount - allyCount >= 2 && deepestEnemyY >= MIDFIELD_PRESSURE_Y) ||
        (enemyCount >= 5 && !playerNearLane && deepestEnemyY >= 420))
    ) {
      urgency = 'pressure';
      reason = '兵线承压';
      focusPos = deepestEnemyPos ?? frontTower?.pos ?? defaultPos;
    }

    result[lane] = {
      lane,
      urgency,
      reason,
      enemyCount,
      allyCount,
      livingTowers,
      focusPos: { x: focusPos.x, y: focusPos.y },
    };
  }

  return result;
}

export function isPointOutsideViewport(pos: Vec2, viewport: ViewportRect | null, margin = 36): boolean {
  if (!viewport || viewport.width <= 0 || viewport.height <= 0) {
    return false;
  }
  return (
    pos.x < viewport.x + margin ||
    pos.x > viewport.x + viewport.width - margin ||
    pos.y < viewport.y + margin ||
    pos.y > viewport.y + viewport.height - margin
  );
}
