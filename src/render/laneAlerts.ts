import type {
  LaneId,
  SimEvent,
  SimWorldView,
  TowerTier,
  UnitState,
  Vec2,
} from '../sim/contracts.ts';
import { SIM_TICK_RATE } from '../sim/contracts.ts';

export type LaneUrgency = 'safe' | 'pressure' | 'critical';
export type LaneLeakKind = 'none' | 'breach' | 'bypass';

export interface LaneAlertStatus {
  readonly lane: LaneId;
  readonly urgency: LaneUrgency;
  readonly reason: string;
  readonly enemyCount: number;
  readonly allyCount: number;
  readonly livingTowers: number;
  readonly missingTowers: number;
  readonly rebuildingTowers: number;
  readonly minRebuildWavesLeft: number;
  readonly breachedTier: TowerTier | null;
  readonly breachTowerPos: Vec2 | null;
  readonly isLeaking: boolean;
  readonly leakKind: LaneLeakKind;
  readonly leakingEnemyCount: number;
  readonly hasBoss?: boolean;
  readonly bossName?: string | null;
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
  readonly laneLastHitTowerId: Map<LaneId, number>;
  readonly laneTowerDestroyedTick: Map<LaneId, number>;
  readonly towerLaneById: Map<number, LaneId>;
  indexedSeed: number | null;
  beaconHitTick: number;
}

interface LaneAccumulator {
  enemyCount: number;
  allyCount: number;
  deepestEnemyY: number;
  deepestEnemyPos: Vec2 | null;
  enemyYs: number[];
  livingTowers: number;
  missingTowers: number;
  rebuildingTowers: number;
  minRebuildWavesLeft: number;
  shallowestBreachY: number;
  deepestLivingTowerY: number;
  deepestBreachRank: number;
  breachedTier: TowerTier | null;
  breachTowerPos: Vec2 | null;
  damagedLowTower: UnitState | null;
  frontTower: UnitState | null;
  lastHitLivingTower: UnitState | null;
  bossUnit: UnitState | null;
}

const ALL_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
const HIT_ALERT_WINDOW_TICKS = 3 * SIM_TICK_RATE; // 3s after tower/beacon takes damage
const INNER_DANGER_Y = 1240;
const MIDFIELD_PRESSURE_Y = 700;
const BREACH_LEAK_MARGIN = 80;
const BYPASS_TOWER_MARGIN = 40;

const TIER_DEPTH_RANK: Readonly<Record<TowerTier, number>> = {
  outer: 1,
  wall: 2,
  inner: 3,
};

const TIER_NAMES: Readonly<Record<TowerTier, string>> = {
  outer: '前哨塔',
  wall: '城墙塔',
  inner: '内城塔',
};

interface MutableVec2 {
  x: number;
  y: number;
}

interface MutableLaneAlertStatus {
  lane: LaneId;
  urgency: LaneUrgency;
  reason: string;
  enemyCount: number;
  allyCount: number;
  livingTowers: number;
  missingTowers: number;
  rebuildingTowers: number;
  minRebuildWavesLeft: number;
  breachedTier: TowerTier | null;
  breachTowerPos: MutableVec2 | null;
  isLeaking: boolean;
  leakKind: LaneLeakKind;
  leakingEnemyCount: number;
  hasBoss: boolean;
  bossName: string | null;
  readonly focusPos: MutableVec2;
}

interface LaneAlertScratchEntry {
  readonly statuses: Record<LaneId, MutableLaneAlertStatus>;
  readonly breachPosBufs: Record<LaneId, MutableVec2>;
}

const trackerScratchByInstance = new WeakMap<
  LaneAlertTracker,
  Record<LaneId, LaneAccumulator>
>();
const trackerResultScratchByInstance = new WeakMap<
  LaneAlertTracker,
  LaneAlertScratchEntry
>();

function createMutableLaneAlertStatus(lane: LaneId): MutableLaneAlertStatus {
  return {
    lane,
    urgency: 'safe',
    reason: '稳固',
    enemyCount: 0,
    allyCount: 0,
    livingTowers: 0,
    missingTowers: 0,
    rebuildingTowers: 0,
    minRebuildWavesLeft: 0,
    breachedTier: null,
    breachTowerPos: null,
    isLeaking: false,
    leakKind: 'none',
    leakingEnemyCount: 0,
    hasBoss: false,
    bossName: null,
    focusPos: { x: 0, y: 0 },
  };
}

function acquireScratchResults(tracker: LaneAlertTracker): LaneAlertScratchEntry {
  let entry = trackerResultScratchByInstance.get(tracker);
  if (!entry) {
    entry = {
      statuses: {
        left: createMutableLaneAlertStatus('left'),
        mid: createMutableLaneAlertStatus('mid'),
        right: createMutableLaneAlertStatus('right'),
      },
      breachPosBufs: {
        left: { x: 0, y: 0 },
        mid: { x: 0, y: 0 },
        right: { x: 0, y: 0 },
      },
    };
    trackerResultScratchByInstance.set(tracker, entry);
  }
  return entry;
}

function createLaneAccumulator(): LaneAccumulator {
  return {
    enemyCount: 0,
    allyCount: 0,
    deepestEnemyY: -Infinity,
    deepestEnemyPos: null,
    enemyYs: [],
    livingTowers: 0,
    missingTowers: 0,
    rebuildingTowers: 0,
    minRebuildWavesLeft: 0,
    shallowestBreachY: Infinity,
    deepestLivingTowerY: -Infinity,
    deepestBreachRank: 0,
    breachedTier: null,
    breachTowerPos: null,
    damagedLowTower: null,
    frontTower: null,
    lastHitLivingTower: null,
    bossUnit: null,
  };
}

function resetLaneAccumulator(acc: LaneAccumulator): void {
  acc.enemyCount = 0;
  acc.allyCount = 0;
  acc.deepestEnemyY = -Infinity;
  acc.deepestEnemyPos = null;
  acc.enemyYs.length = 0;
  acc.livingTowers = 0;
  acc.missingTowers = 0;
  acc.rebuildingTowers = 0;
  acc.minRebuildWavesLeft = 0;
  acc.shallowestBreachY = Infinity;
  acc.deepestLivingTowerY = -Infinity;
  acc.deepestBreachRank = 0;
  acc.breachedTier = null;
  acc.breachTowerPos = null;
  acc.damagedLowTower = null;
  acc.frontTower = null;
  acc.lastHitLivingTower = null;
  acc.bossUnit = null;
}

function acquireScratchAccumulators(tracker: LaneAlertTracker): Record<LaneId, LaneAccumulator> {
  let accByLane = trackerScratchByInstance.get(tracker);
  if (!accByLane) {
    accByLane = {
      left: createLaneAccumulator(),
      mid: createLaneAccumulator(),
      right: createLaneAccumulator(),
    };
    trackerScratchByInstance.set(tracker, accByLane);
  } else {
    resetLaneAccumulator(accByLane.left);
    resetLaneAccumulator(accByLane.mid);
    resetLaneAccumulator(accByLane.right);
  }
  return accByLane;
}

export function createLaneAlertTracker(): LaneAlertTracker {
  return {
    laneTowerHitTick: new Map<LaneId, number>(),
    laneLastHitTowerId: new Map<LaneId, number>(),
    laneTowerDestroyedTick: new Map<LaneId, number>(),
    towerLaneById: new Map<number, LaneId>(),
    indexedSeed: null,
    beaconHitTick: -99999,
  };
}

export function resetLaneAlertTracker(tracker: LaneAlertTracker): void {
  tracker.laneTowerHitTick.clear();
  tracker.laneLastHitTowerId.clear();
  tracker.laneTowerDestroyedTick.clear();
  tracker.towerLaneById.clear();
  tracker.indexedSeed = null;
  tracker.beaconHitTick = -99999;
}

export function recordLaneAlertEvents(
  tracker: LaneAlertTracker,
  view: SimWorldView,
  events: readonly SimEvent[],
): void {
  if (tracker.indexedSeed !== null && tracker.indexedSeed !== view.seed) {
    resetLaneAlertTracker(tracker);
  }
  if (events.length === 0) {
    return;
  }

  let towersIndexedThisCall = false;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'tower_destroyed') {
      tracker.laneTowerDestroyedTick.set(ev.lane, ev.tick);
      if (tracker.laneLastHitTowerId.get(ev.lane) === ev.towerId) {
        tracker.laneLastHitTowerId.delete(ev.lane);
      }
      continue;
    }
    if (ev.type !== 'damage' || (ev.amount <= 0 && ev.blocked <= 0)) {
      continue;
    }
    if (ev.targetId === view.beaconId) {
      tracker.beaconHitTick = ev.tick;
      continue;
    }
    if (
      !towersIndexedThisCall &&
      (tracker.indexedSeed !== view.seed || tracker.towerLaneById.size === 0)
    ) {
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
      tracker.laneLastHitTowerId.set(towerLane, ev.targetId);
    }
  }
}

/**
 * Zero-allocation 60Hz variant of `evaluateLaneAlerts` that writes into per-tracker scratch
 * objects (valid until the next call with the same `tracker`).
 */
export function evaluateLaneAlertsScratch(
  view: SimWorldView,
  tracker: LaneAlertTracker,
): Readonly<Record<LaneId, LaneAlertStatus>> {
  const entry = acquireScratchResults(tracker);
  computeLaneAlerts(view, tracker, entry.statuses, entry.breachPosBufs);
  return entry.statuses;
}

export function evaluateLaneAlerts(
  view: SimWorldView,
  tracker: LaneAlertTracker,
): Record<LaneId, LaneAlertStatus> {
  const out: Record<LaneId, MutableLaneAlertStatus> = {
    left: createMutableLaneAlertStatus('left'),
    mid: createMutableLaneAlertStatus('mid'),
    right: createMutableLaneAlertStatus('right'),
  };
  const breachBufs: Record<LaneId, MutableVec2> = {
    left: { x: 0, y: 0 },
    mid: { x: 0, y: 0 },
    right: { x: 0, y: 0 },
  };
  computeLaneAlerts(view, tracker, out, breachBufs);
  return out;
}

function computeLaneAlerts(
  view: SimWorldView,
  tracker: LaneAlertTracker,
  result: Record<LaneId, MutableLaneAlertStatus>,
  breachPosBufs: Record<LaneId, MutableVec2>,
): void {
  if (tracker.indexedSeed !== null && tracker.indexedSeed !== view.seed) {
    resetLaneAlertTracker(tracker);
  }

  let playerHero: UnitState | null = null;
  let beacon: UnitState | null = null;

  const accByLane = acquireScratchAccumulators(tracker);

  // Single pass over view.units to collect hero, beacon, towers (alive + ruined), and minions
  for (let u = 0; u < view.units.length; u++) {
    const unit = view.units[u];
    if (unit.id === view.playerHeroId) {
      playerHero = unit;
    } else if (unit.id === view.beaconId) {
      beacon = unit;
    }

    const lane = unit.lane;
    if (lane === null) {
      continue;
    }
    const acc = accByLane[lane];
    if (!acc) {
      continue;
    }

    if (unit.kind === 'tower') {
      if (unit.alive) {
        acc.livingTowers += 1;
        if (tracker.laneLastHitTowerId.get(lane) === unit.id) {
          acc.lastHitLivingTower = unit;
        }
        if (!acc.frontTower || unit.pos.y < acc.frontTower.pos.y) {
          acc.frontTower = unit;
        }
        if (unit.pos.y > acc.deepestLivingTowerY) {
          acc.deepestLivingTowerY = unit.pos.y;
        }
        if (unit.maxHp > 0 && unit.hp / unit.maxHp <= 0.5) {
          if (
            !acc.damagedLowTower ||
            unit.hp / unit.maxHp < acc.damagedLowTower.hp / acc.damagedLowTower.maxHp
          ) {
            acc.damagedLowTower = unit;
          }
        }
      } else {
        acc.missingTowers += 1;
        const wavesLeft = unit.towerRebuildWavesLeft ?? 0;
        if (wavesLeft > 0) {
          acc.rebuildingTowers += 1;
          if (acc.minRebuildWavesLeft === 0 || wavesLeft < acc.minRebuildWavesLeft) {
            acc.minRebuildWavesLeft = wavesLeft;
          }
        }
        if (unit.pos.y < acc.shallowestBreachY) {
          acc.shallowestBreachY = unit.pos.y;
        }
        const tier: TowerTier = unit.towerTier ?? 'outer';
        const rank = TIER_DEPTH_RANK[tier];
        if (rank >= acc.deepestBreachRank) {
          acc.deepestBreachRank = rank;
          acc.breachedTier = tier;
          acc.breachTowerPos = unit.pos;
        }
      }
      continue;
    }

    if (!unit.alive) {
      continue;
    }

    if (unit.team === 'enemy') {
      acc.enemyCount += 1;
      acc.enemyYs.push(unit.pos.y);
      if (unit.pos.y > acc.deepestEnemyY) {
        acc.deepestEnemyY = unit.pos.y;
        acc.deepestEnemyPos = unit.pos;
      }
      if (unit.kind === 'boss') {
        if (!acc.bossUnit || unit.pos.y > acc.bossUnit.pos.y) {
          acc.bossUnit = unit;
        }
      }
    } else if (unit.team === 'ally' && unit.kind === 'minion') {
      acc.allyCount += 1;
    }
  }

  const beaconDelta = view.tick - tracker.beaconHitTick;
  const beaconUnderAttack = beaconDelta >= 0 && beaconDelta <= HIT_ALERT_WINDOW_TICKS;

  for (let i = 0; i < ALL_LANES.length; i++) {
    const lane = ALL_LANES[i];
    const acc = accByLane[lane];
    const isActiveLane = view.activeLanes.includes(lane);
    const waypoints = view.laneWaypoints[lane];
    const defaultPosX =
      waypoints && waypoints.length > 0
        ? waypoints[Math.floor(waypoints.length / 2)].x
        : view.mapWidth * 0.5;
    const defaultPosY =
      waypoints && waypoints.length > 0
        ? waypoints[Math.floor(waypoints.length / 2)].y
        : view.mapHeight * 0.5;

    // Count enemies actively leaking past a destroyed tower gap OR bypassing the deepest living tower
    let leakingEnemyCount = 0;
    let leakKind: LaneLeakKind = 'none';
    if (isActiveLane && acc.enemyCount > 0) {
      if (acc.missingTowers > 0) {
        if (acc.livingTowers === 0) {
          leakingEnemyCount = acc.enemyCount;
        } else {
          const leakThresholdY = acc.shallowestBreachY - BREACH_LEAK_MARGIN;
          for (let k = 0; k < acc.enemyYs.length; k++) {
            if (acc.enemyYs[k] >= leakThresholdY) {
              leakingEnemyCount += 1;
            }
          }
        }
        if (leakingEnemyCount > 0) {
          leakKind = 'breach';
        }
      }
      if (leakingEnemyCount === 0 && acc.livingTowers > 0 && acc.deepestLivingTowerY > -Infinity) {
        const bypassThresholdY = acc.deepestLivingTowerY + BYPASS_TOWER_MARGIN;
        for (let k = 0; k < acc.enemyYs.length; k++) {
          if (acc.enemyYs[k] >= bypassThresholdY) {
            leakingEnemyCount += 1;
          }
        }
        if (leakingEnemyCount > 0) {
          leakKind = 'bypass';
        }
      }
    }
    const isLeaking = leakingEnemyCount > 0;

    const hitDelta = view.tick - (tracker.laneTowerHitTick.get(lane) ?? -99999);
    const towerUnderAttack =
      acc.lastHitLivingTower !== null && hitDelta >= 0 && hitDelta <= HIT_ALERT_WINDOW_TICKS;
    const destroyedDelta = view.tick - (tracker.laneTowerDestroyedTick.get(lane) ?? -99999);
    const towerJustFell =
      isActiveLane &&
      acc.missingTowers > 0 &&
      destroyedDelta >= 0 &&
      destroyedDelta <= HIT_ALERT_WINDOW_TICKS;
    const playerNearLane =
      playerHero !== null &&
      playerHero.alive &&
      acc.deepestEnemyPos !== null &&
      Math.hypot(
        playerHero.pos.x - acc.deepestEnemyPos.x,
        playerHero.pos.y - acc.deepestEnemyPos.y,
      ) <= 360;

    let urgency: LaneUrgency = 'safe';
    let reason = '稳固';
    let focusPos: Vec2 | null = acc.deepestEnemyPos ?? acc.breachTowerPos ?? acc.frontTower?.pos ?? null;

    if (beaconUnderAttack && beacon && (lane === 'mid' || acc.deepestEnemyY >= INNER_DANGER_Y)) {
      urgency = 'critical';
      reason = '烽火台受袭';
      focusPos = beacon.pos;
    } else if (isLeaking) {
      urgency = 'critical';
      if (leakKind === 'bypass') {
        reason = '防线漏怪·直扑烽火台!';
      } else if (acc.livingTowers === 0) {
        reason = '防线全破·正在漏兵!';
      } else if (acc.breachedTier === 'inner') {
        reason = '内城缺口·正在漏兵!';
      } else if (acc.breachedTier === 'wall') {
        reason = '城墙缺口·正在漏兵!';
      } else {
        reason = '前哨缺口·正在漏兵!';
      }
      focusPos = acc.deepestEnemyPos ?? acc.breachTowerPos ?? null;
    } else if (towerJustFell) {
      urgency = 'critical';
      reason = `${TIER_NAMES[acc.breachedTier ?? 'outer']}刚失守·快补防!`;
      focusPos = acc.deepestEnemyPos ?? acc.breachTowerPos ?? null;
    } else if (towerUnderAttack && acc.lastHitLivingTower !== null && acc.enemyCount > 0) {
      urgency = 'critical';
      reason = `${acc.lastHitLivingTower.name}受袭`;
      focusPos = acc.lastHitLivingTower.pos;
    } else if (acc.deepestEnemyY >= INNER_DANGER_Y && acc.enemyCount > 0) {
      urgency = 'critical';
      reason = '敌军逼近内城';
      focusPos = acc.deepestEnemyPos ?? null;
    } else if (acc.bossUnit !== null) {
      urgency = 'critical';
      reason = `★ ${acc.bossUnit.name || '首领'}压境!`;
      focusPos = acc.bossUnit.pos;
    } else if (
      acc.damagedLowTower !== null &&
      acc.enemyCount >= 2 &&
      acc.deepestEnemyY >= acc.damagedLowTower.pos.y - 320
    ) {
      urgency = 'critical';
      reason = `${acc.damagedLowTower.name}危急`;
      focusPos = acc.damagedLowTower.pos;
    } else if (acc.livingTowers === 0 && acc.enemyCount > 0 && isActiveLane) {
      urgency = 'critical';
      reason = '防线失守';
      focusPos = acc.deepestEnemyPos ?? null;
    } else if (isActiveLane && acc.missingTowers > 0) {
      urgency = 'pressure';
      if (acc.rebuildingTowers === acc.missingTowers) {
        reason = '缺口施工中·注意协防';
      } else if (acc.breachedTier === 'inner') {
        reason = '内城塔失守·防线缺口';
      } else if (acc.breachedTier === 'wall') {
        reason = '城墙塔失守·防线缺口';
      } else {
        reason = '前哨塔失守·防线缺口';
      }
      focusPos = acc.deepestEnemyPos ?? acc.breachTowerPos ?? null;
    } else if (
      acc.enemyCount > 0 &&
      ((acc.enemyCount - acc.allyCount >= 2 && acc.deepestEnemyY >= MIDFIELD_PRESSURE_Y) ||
        (acc.enemyCount >= 5 && !playerNearLane && acc.deepestEnemyY >= 420))
    ) {
      urgency = 'pressure';
      reason = '兵线承压';
      focusPos = acc.deepestEnemyPos ?? acc.frontTower?.pos ?? null;
    }

    const slot = result[lane];
    slot.urgency = urgency;
    slot.reason = reason;
    slot.enemyCount = acc.enemyCount;
    slot.allyCount = acc.allyCount;
    slot.livingTowers = acc.livingTowers;
    slot.missingTowers = acc.missingTowers;
    slot.rebuildingTowers = acc.rebuildingTowers;
    slot.minRebuildWavesLeft = acc.minRebuildWavesLeft;
    slot.breachedTier = acc.breachedTier;
    if (acc.breachTowerPos) {
      const buf = breachPosBufs[lane];
      buf.x = acc.breachTowerPos.x;
      buf.y = acc.breachTowerPos.y;
      slot.breachTowerPos = buf;
    } else {
      slot.breachTowerPos = null;
    }
    slot.isLeaking = isLeaking;
    slot.leakKind = leakKind;
    slot.leakingEnemyCount = leakingEnemyCount;
    slot.hasBoss = acc.bossUnit !== null;
    slot.bossName = acc.bossUnit ? acc.bossUnit.name || '首领' : null;
    slot.focusPos.x = focusPos ? focusPos.x : defaultPosX;
    slot.focusPos.y = focusPos ? focusPos.y : defaultPosY;
  }
}

export function isPointOutsideViewport(
  pos: Vec2,
  viewport: ViewportRect | null,
  margin = 36,
): boolean {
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
