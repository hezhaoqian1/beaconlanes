import { getHeroDefinition, getSkillRankIndex } from '../../data/heroes';
import type { SkillDefinition } from '../../data/types';
import type {
  EntityId,
  LaneId,
  SimCommand,
  SimContext,
  SimWorldView,
  SkillSlot,
  StatusEffectKind,
  Team,
  UnitState,
  Vec2,
} from '../contracts';
import { TWIN_ALTAR_SPEC } from '../lanes/map';
import { isDormantNeutralBeast } from './beastGuard';
import {
  DUSKBELL_E_RADIUS,
  DUSKBELL_E_RANGE,
  DUSKBELL_Q_RANGE,
  DUSKBELL_R_RADIUS,
  DUSKBELL_R_RANGE,
  DUSKBELL_W_ENEMY_SLOW_RADIUS,
  DUSKBELL_W_RADIUS,
  isUnitInDuskbellQFan,
} from './duskbell';
import {
  LANTERNKEEPER_E_HALF_WIDTH,
  LANTERNKEEPER_E_RANGE,
  LANTERNKEEPER_Q_RADIUS,
  LANTERNKEEPER_Q_RANGE,
} from './lanternkeeper';
import {
  NIGHTSWALLOW_Q_CONVERGE_RADIUS,
  NIGHTSWALLOW_Q_RANGE,
  NIGHTSWALLOW_W_RANGE,
} from './nightswallow';
import {
  STARSPARK_Q_BASE_RADIUS,
  STARSPARK_Q_RANGE,
  STARSPARK_W_HALF_WIDTH,
  STARSPARK_W_RANGE,
} from './starspark';
import {
  TIDEBREAKER_E_HALF_WIDTH,
  TIDEBREAKER_E_RANGE,
  TIDEBREAKER_Q2_RADIUS,
  TIDEBREAKER_Q_DASH_DISTANCE,
  TIDEBREAKER_Q_END_RADIUS,
} from './tidebreaker';
import {
  WAYWEAVER_E_RANGE,
  WAYWEAVER_Q_DELAY_TICKS,
  WAYWEAVER_Q_RADIUS,
  WAYWEAVER_Q_RANGE,
  WAYWEAVER_R_RADIUS,
  WAYWEAVER_R_RANGE,
  WAYWEAVER_W_RADIUS,
  WAYWEAVER_W_RANGE,
  isUnitInWayweaverECorridor,
} from './wayweaver';
import { isCanonicalHeroId, sanitizeHeroLevel } from './leveling';

// ── 随从 AI 确定性行为常量 ────────────────────────────────────────────
const VISION_RADIUS = 460;
const BEACON_EMERGENCY_RADIUS = 360;
const RETREAT_SAFE_HOLD_RADIUS = 360;
const RETREAT_ANCHOR_RETURN_RADIUS = 450;
const THREE_LANE_TOWER_ENGAGE_AHEAD = 30; // 三路外塔正常守线：迎击外塔前 30px 以内进犯敌兵（保持第 1 波真实外塔压力）
const THREE_LANE_IMMINENT_WAVE_AHEAD = 260; // 本路敌兵已逼近外塔前 260px 内时不再跨路驰援邻路，防止跑半程空返往返绕圈
const THREE_LANE_TOWER_ANCHOR_OFFSET = 35; // 三路模式锚定在外塔前 35px（避免提前截停第 1 波兵线）
const THREE_LANE_SELF_DEFENSE_RADIUS = 70;
const THREE_LANE_STALLED_MIN_Y = 260; // 高于敌方裂隙禁区 (y=250)，用于前压清剿滞留的攻城/远程残兵
const THREE_LANE_STALLED_MAX_VEL_Y = 35; // 敌兵向南推进速度低于 35px/s 视为滞留交战残兵
const RETREAT_HP_RATIO = 0.28;
const TOWER_ANCHOR_OFFSET = 90;
const BEACON_ANCHOR_OFFSET = 130;
const ANCHOR_STOP_RADIUS = 28;
const BEACON_SAFE_STOP_RADIUS = 48;
const BEACON_SAFE_ENEMY_RADIUS = 340;
const BEACON_SAFE_POINT_STOP_RADIUS = 12;
const TWIN_ALTAR_MIN_ASSIST_Y = 720;
const TWIN_ALTAR_BEAST_AVOID_RADIUS = 120; // > BEAST_LAIR_PROVOKE_RADIUS (100px) 留足安全余量
const TWIN_ALTAR_BEAST_TANGENT_RADIUS = 132;
const TWIN_ALTAR_SURGE_INTERCEPT_Y = 960;
const TWIN_ALTAR_DEEP_SURGE_Y = 1060;
const TWIN_ALTAR_WING_GUARD_RADIUS = 360;
const TWIN_ALTAR_URGENT_CONTROL_THRESHOLD = -25;
const RANGED_ATTACK_THRESHOLD = 140;
const RANGED_KITE_RATIO = 0.55;
const RANGED_APPROACH_RATIO = 0.9;
const MELEE_STOP_RATIO = 0.85;
const STRUCTURE_THREAT_BUFFER = 25;
const GENERIC_MANA_RESERVE_RATIO = 0.2;
const ALLY_DANGER_ENEMY_RADIUS = 420;
const SPIRE_HEXER_TOWER_THREAT_RADIUS = 340;
const RIFT_CALLER_LEASH_ENGAGE_DIST = 260;
const STARSPARK_R_DELAY_TICKS = 51; // 对齐 starspark.ts 0.85s 陨星落地延迟
// Core 预警区带 +2 帧余量（zone.remainingTicks === channel.remainingTicks + 2），且 Step 3 施法早于 Step 5 读条递减 (+1 帧)，
// 故仅当 zone.remainingTicks >= 51 + 3 = 54 时，陨星落地挂眩晕才能抢在读条完成前至少 1 帧生效
const STARSPARK_R_MIN_CHANNEL_ZONE_TICKS = STARSPARK_R_DELAY_TICKS + 3;
/** 已带 >= 0.5s 同类/更高优先级硬控时暂缓叠控，保留末段 < 0.5s 无缝接控窗口 */
const CC_OVERLAP_GUARD_TICKS = 30;
const TIDEBREAKER_R_LINE_RANGE = 620;
const TIDEBREAKER_R_LINE_HALF_WIDTH = 82.5;
const TOWER_LOCAL_THREAT_SCAN_RADIUS = 380;

const SPIRE_HEX_CHANNEL_LABEL = '蚀塔咏唱';
const RIFT_CALLER_CHANNEL_LABEL = '唤潮裂隙';
const SPIRE_HEXER_UNIT_NAME = '夜潮蚀塔使';
const RIFT_CALLER_UNIT_NAME = '夜隙唤潮者';
const ACTIVE_CHANNEL_ZONE_LABELS: ReadonlySet<string> = new Set([
  SPIRE_HEX_CHANNEL_LABEL,
  RIFT_CALLER_CHANNEL_LABEL,
]);

function isChannelerSpecialUnit(unit: UnitState): boolean {
  return unit.name === SPIRE_HEXER_UNIT_NAME || unit.name === RIFT_CALLER_UNIT_NAME;
}

interface ActiveChannelerZoneInfo {
  readonly label: string;
  readonly remainingTicks: number;
}

export interface CompanionAiOptions {
  /** 断潮客是否处于二段「回潮斩」免费窗口内（0 蓝且无视定身，由 HeroSystem 运行态传入） */
  readonly tidebreakerQ2Ready?: boolean;
}

// ── 铁壁技能决策常量 ──────────────────────────────────────────────────
const IRONWALL_E_RADIUS = 220;
const IRONWALL_E_TOWER_THREAT_RADIUS = 180;
const IRONWALL_W_HP_THRESHOLD = 0.75;
const IRONWALL_W_TOWER_RADIUS = 260;
const IRONWALL_Q_MIN_DIST = 110;
const IRONWALL_Q_MAX_DIST = 250;
const IRONWALL_Q_CLUSTER_RADIUS = 140;
const IRONWALL_R_RADIUS = getHeroDefinition('ironwall').skills.R.radius ?? 300;

// ── 风翎技能决策常量（从英雄定义单一真相源读取）─────────────────────────
const WINDPLUME_W_PEEL_DISTANCE = 145;
const WINDPLUME_W_DASH_DISTANCE = 240;
const WINDPLUME_Q_CAST_RANGE = getHeroDefinition('windplume').skills.Q.range;
const WINDPLUME_E_HIGH_HP_THRESHOLD = 320;
const WINDPLUME_R_RANGE = getHeroDefinition('windplume').skills.R.range;
const WINDPLUME_R_HALF_WIDTH = (getHeroDefinition('windplume').skills.R.width ?? 140) * 0.5;
// 对齐 world.ts:200 BOMBER_EXPLODE_RADIUS = 135，用于夜燕 E 就绪时避免远距 Q 抢杀贴塔/贴友未沉默自爆体
const BOMBER_EXPLODE_RADIUS_GUARD = 135;

function zeroVec(): Vec2 {
  return { x: 0, y: 0 };
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function distancePointToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-8) {
    return dist(p, a);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq));
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

function normalize(dx: number, dy: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || len <= 1e-6) {
    return { x: 0, y: 0 };
  }
  return { x: dx / len, y: dy / len };
}

function safeUnitRadius(unit: UnitState): number {
  return Number.isFinite(unit.radius) ? Math.max(0, unit.radius) : 0;
}

function isAlreadyControlled(
  unit: UnitState,
  kinds: readonly StatusEffectKind[],
  minRemainingTicks = CC_OVERLAP_GUARD_TICKS,
): boolean {
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const s = unit.statuses[i]!;
    if (s.remainingTicks >= minRemainingTicks && kinds.includes(s.kind)) {
      return true;
    }
  }
  return false;
}

function hasAnyUncontrolledInCircle(
  center: Vec2,
  radius: number,
  enemies: readonly UnitState[],
  kinds: readonly StatusEffectKind[],
  includeUnitRadius = true,
  minRemainingTicks = CC_OVERLAP_GUARD_TICKS,
): boolean {
  for (let i = 0; i < enemies.length; i += 1) {
    const e = enemies[i]!;
    const reach = includeUnitRadius ? radius + safeUnitRadius(e) : radius;
    if (dist(center, e.pos) <= reach && !isAlreadyControlled(e, kinds, minRemainingTicks)) {
      return true;
    }
  }
  return false;
}

function clampPointToRange(origin: Vec2, target: Vec2, maxRange: number): Vec2 {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const d = Math.hypot(dx, dy);
  if (!Number.isFinite(d) || d <= maxRange || d <= 1e-6) {
    return { x: target.x, y: target.y };
  }
  const scale = maxRange / d;
  return {
    x: origin.x + dx * scale,
    y: origin.y + dy * scale,
  };
}

function isTwinAltarRaider(unit: UnitState, heroTeam: Team): boolean {
  return (
    unit.alive &&
    unit.hp > 0 &&
    unit.team !== heroTeam &&
    unit.lane == null &&
    unit.kind !== 'beast'
  );
}

function isInTwinAltarAssistZone(pos: Vec2): boolean {
  return pos.y >= TWIN_ALTAR_MIN_ASSIST_Y;
}

/**
 * 全图休眠夜幕巨兽（第 6/12/18 波，兽巢激怒半径 100px）安全避让方向计算：
 * 若直达线段距任一存活休眠巨兽 <= 120px，则沿 132px 安全圆切线平滑绕开兽巢，绝不直线穿巢误拉。
 * 当场上无休眠巨兽（如 1–5 波或 M0）时零改动直通 `directDir`。
 */
function computeBeastSafeMoveDir(
  heroPos: Vec2,
  targetPos: Vec2,
  world: SimWorldView,
): Vec2 {
  const directDir = normalize(targetPos.x - heroPos.x, targetPos.y - heroPos.y);
  if (directDir.x === 0 && directDir.y === 0) {
    return directDir;
  }
  let blockingBeast: UnitState | null = null;
  let blockingDist = Infinity;
  for (let i = 0; i < world.units.length; i += 1) {
    const u = world.units[i]!;
    if (!u.alive || u.hp <= 0 || !isDormantNeutralBeast(u)) {
      continue;
    }
    const segDist = distancePointToSegment(u.pos, heroPos, targetPos);
    if (segDist <= TWIN_ALTAR_BEAST_AVOID_RADIUS) {
      const dHero = dist(heroPos, u.pos);
      if (
        blockingBeast === null ||
        dHero < blockingDist ||
        (dHero === blockingDist && u.id < blockingBeast.id)
      ) {
        blockingBeast = u;
        blockingDist = dHero;
      }
    }
  }
  if (!blockingBeast) {
    return directDir;
  }
  if (blockingDist <= TWIN_ALTAR_BEAST_AVOID_RADIUS) {
    const awayDir = normalize(
      heroPos.x - blockingBeast.pos.x,
      heroPos.y - blockingBeast.pos.y,
    );
    return awayDir.x !== 0 || awayDir.y !== 0 ? awayDir : { x: 0, y: 1 };
  }
  const toBeast = normalize(
    blockingBeast.pos.x - heroPos.x,
    blockingBeast.pos.y - heroPos.y,
  );
  const sinTheta = Math.min(1, TWIN_ALTAR_BEAST_TANGENT_RADIUS / blockingDist);
  const cosTheta = Math.sqrt(Math.max(0, 1 - sinTheta * sinTheta));
  const tangentA: Vec2 = {
    x: toBeast.x * cosTheta - toBeast.y * sinTheta,
    y: toBeast.x * sinTheta + toBeast.y * cosTheta,
  };
  const tangentB: Vec2 = {
    x: toBeast.x * cosTheta + toBeast.y * sinTheta,
    y: -toBeast.x * sinTheta + toBeast.y * cosTheta,
  };
  const dotA = tangentA.x * directDir.x + tangentA.y * directDir.y;
  const dotB = tangentB.x * directDir.x + tangentB.y * directDir.y;
  if (Math.abs(dotA - dotB) > 1e-4) {
    return dotA > dotB ? tangentA : tangentB;
  }
  if (Math.abs(tangentA.y - tangentB.y) > 1e-4) {
    return tangentA.y > tangentB.y ? tangentA : tangentB;
  }
  return tangentA.x <= tangentB.x ? tangentA : tangentB;
}

function effectiveAttackReach(attacker: UnitState, target: UnitState): number {
  const range = Number.isFinite(attacker.attackRange) ? Math.max(0, attacker.attackRange) : 0;
  const attackerRadius = Number.isFinite(attacker.radius) ? Math.max(0, attacker.radius) : 0;
  const targetRadius = Number.isFinite(target.radius) ? Math.max(0, target.radius) : 0;
  return Math.max(range, attackerRadius + targetRadius + 12);
}

function hasActiveStatus(unit: UnitState, kind: StatusEffectKind): boolean {
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const status = unit.statuses[i];
    if (status && status.kind === kind && status.remainingTicks > 0) {
      return true;
    }
  }
  return false;
}

/**
 * 与 SimWorld.getActiveHostileTaunter 保持一致：
 * 取首个有效 taunt 状态并校验施法者存活且敌对。
 */
function hasActiveHostileTaunter(
  ctx: SimContext,
  hero: UnitState,
  minRemainingTicks = 1,
): boolean {
  for (let i = 0; i < hero.statuses.length; i += 1) {
    const status = hero.statuses[i];
    if (status && status.kind === 'taunt' && status.remainingTicks > 0) {
      const taunter = ctx.getUnit(status.sourceId);
      return Boolean(
        status.remainingTicks >= minRemainingTicks &&
          taunter &&
          taunter.alive &&
          taunter.hp > 0 &&
          taunter.team !== hero.team,
      );
    }
  }
  return false;
}

/**
 * 与 SimWorld Step 5 读条打断条件（world.ts:6032-6035, 6150-6153）一致：
 * 任意 remainingTicks > 0 的 stun/silence 或存活敌对 taunt 均会在本帧 Step 5 立刻取消咏唱。
 */
function isChannelAlreadyInterrupted(ctx: SimContext, unit: UnitState): boolean {
  return (
    hasActiveStatus(unit, 'stun') ||
    hasActiveStatus(unit, 'silence') ||
    hasActiveHostileTaunter(ctx, unit)
  );
}

function isDashBlockedByRoot(hero: UnitState, slot: SkillSlot): boolean {
  if (!hasActiveStatus(hero, 'root')) {
    return false;
  }
  return (
    (hero.heroId === 'ironwall' && slot === 'Q') ||
    (hero.heroId === 'tidebreaker' && slot === 'Q') ||
    (hero.heroId === 'windplume' && slot === 'W') ||
    (hero.heroId === 'nightswallow' && slot === 'W')
  );
}

/**
 * 解析随从有效守线路线（防 m0_single_lane 非法分路回退）。
 */
export function resolveCompanionLane(world: SimWorldView, hero: UnitState): LaneId {
  const preferred = hero.assignedLane ?? hero.lane;
  if (preferred && world.activeLanes.includes(preferred)) {
    return preferred;
  }
  return world.activeLanes[0] ?? 'mid';
}

interface PolylineProjection {
  readonly segIdx: number;
  readonly projPos: Vec2;
  readonly distFromStart: number;
}

function projectOnPolyline(pos: Vec2, waypoints: readonly Vec2[]): PolylineProjection {
  let bestSegIdx = 0;
  let bestProj: Vec2 = waypoints[0] ?? pos;
  let bestDistSq = Infinity;
  let bestDistFromStart = 0;
  let cumulative = 0;

  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const segLenSq = abx * abx + aby * aby;
    const segLen = Math.sqrt(segLenSq);
    const t =
      segLenSq <= 1e-8
        ? 0
        : Math.max(0, Math.min(1, ((pos.x - a.x) * abx + (pos.y - a.y) * aby) / segLenSq));
    const px = a.x + abx * t;
    const py = a.y + aby * t;
    const dx = pos.x - px;
    const dy = pos.y - py;
    const dSq = dx * dx + dy * dy;

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestSegIdx = i;
      bestProj = { x: px, y: py };
      bestDistFromStart = cumulative + segLen * t;
    }
    cumulative += segLen;
  }

  return {
    segIdx: bestSegIdx,
    projPos: bestProj,
    distFromStart: bestDistFromStart,
  };
}

/**
 * 沿路点折线朝敌方方向（索引 0 方向）前移 offset 像素。
 */
function stepAlongPolylineTowardStart(
  waypoints: readonly Vec2[],
  segIdx: number,
  startPos: Vec2,
  offset: number,
): Vec2 {
  let cur = startPos;
  let remaining = offset;

  for (let i = segIdx; i >= 0 && remaining > 1e-4; i -= 1) {
    const vertex = waypoints[i];
    const dx = vertex.x - cur.x;
    const dy = vertex.y - cur.y;
    const segDist = Math.hypot(dx, dy);
    if (segDist <= 1e-6) {
      cur = vertex;
      continue;
    }
    if (segDist >= remaining) {
      return {
        x: cur.x + (dx / segDist) * remaining,
        y: cur.y + (dy / segDist) * remaining,
      };
    }
    remaining -= segDist;
    cur = vertex;
  }

  return cur;
}

function clampToMap(pos: Vec2, world: SimWorldView): Vec2 {
  const margin = 40;
  return {
    x: Math.max(margin, Math.min(world.mapWidth - margin, pos.x)),
    y: Math.max(margin, Math.min(world.mapHeight - margin, pos.y)),
  };
}

function findAllyBeacon(
  ctx: SimContext,
  world: SimWorldView,
  team: Team,
): UnitState | undefined {
  const direct = ctx.getUnit(world.beaconId);
  if (direct && direct.alive && direct.hp > 0 && direct.team === team) {
    return direct;
  }
  for (let i = 0; i < world.units.length; i += 1) {
    const unit = world.units[i];
    if (unit.kind === 'beacon' && unit.team === team && unit.alive && unit.hp > 0) {
      return unit;
    }
  }
  return undefined;
}

function computeDefenseAnchor(
  world: SimWorldView,
  lane: LaneId,
  allyTowers: readonly UnitState[],
  beacon: UnitState | undefined,
): Vec2 {
  const waypoints = world.laneWaypoints[lane];
  let frontTower: UnitState | null = null;
  let frontTowerProgress = Infinity;

  for (let i = 0; i < allyTowers.length; i += 1) {
    const tower = allyTowers[i];
    if (tower.lane !== lane) {
      continue;
    }
    const progress =
      waypoints.length >= 2
        ? projectOnPolyline(tower.pos, waypoints).distFromStart
        : tower.pos.y;
    if (
      frontTower === null ||
      progress < frontTowerProgress ||
      (progress === frontTowerProgress && tower.id < frontTower.id)
    ) {
      frontTower = tower;
      frontTowerProgress = progress;
    }
  }

  const baseUnit = frontTower ?? beacon;
  const towerOffset =
    world.activeLanes.length > 1 ? THREE_LANE_TOWER_ANCHOR_OFFSET : TOWER_ANCHOR_OFFSET;
  const offset = frontTower ? towerOffset : BEACON_ANCHOR_OFFSET;

  if (!baseUnit) {
    if (waypoints.length > 0) {
      const last = waypoints[waypoints.length - 1];
      return clampToMap({ x: last.x, y: last.y - offset }, world);
    }
    return clampToMap({ x: world.mapWidth * 0.5, y: world.mapHeight - 220 }, world);
  }

  if (waypoints.length < 2) {
    return clampToMap({ x: baseUnit.pos.x, y: baseUnit.pos.y - offset }, world);
  }

  const proj = projectOnPolyline(baseUnit.pos, waypoints);
  const ahead = stepAlongPolylineTowardStart(waypoints, proj.segIdx, proj.projPos, offset);
  return clampToMap(ahead, world);
}

function getLivingHostilesInRadius(
  ctx: SimContext,
  pos: Vec2,
  radius: number,
  heroTeam: Team,
): UnitState[] {
  const nearby = ctx.getUnitsInRadius(pos, radius);
  const hostiles: UnitState[] = [];
  for (let i = 0; i < nearby.length; i += 1) {
    const unit = nearby[i];
    if (
      unit.alive &&
      unit.hp > 0 &&
      unit.team !== heroTeam &&
      !isDormantNeutralBeast(unit) &&
      !hasActiveStatus(unit, 'invulnerable')
    ) {
      hostiles.push(unit);
    }
  }
  return hostiles;
}

function findNearestUnit(origin: Vec2, units: readonly UnitState[]): UnitState | null {
  let best: UnitState | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i];
    const d = dist(origin, u.pos);
    if (best === null || d < bestDist || (d === bestDist && u.id < best.id)) {
      best = u;
      bestDist = d;
    }
  }
  return best;
}

function isThreateningStructure(enemy: UnitState, structures: readonly UnitState[]): boolean {
  for (let i = 0; i < structures.length; i += 1) {
    const structure = structures[i];
    const threatDist = effectiveAttackReach(enemy, structure) + STRUCTURE_THREAT_BUFFER;
    if (dist(enemy.pos, structure.pos) <= threatDist) {
      return true;
    }
  }
  return false;
}

function isNearAnyStructure(
  enemy: UnitState,
  structures: readonly UnitState[],
  radius: number,
): boolean {
  for (let i = 0; i < structures.length; i += 1) {
    if (dist(enemy.pos, structures[i].pos) <= radius) {
      return true;
    }
  }
  return false;
}

function getActiveChannelerZones(
  world: SimWorldView,
  heroTeam: Team,
): ReadonlyMap<EntityId, ActiveChannelerZoneInfo> {
  const bySource = new Map<EntityId, ActiveChannelerZoneInfo>();
  for (let i = 0; i < world.zones.length; i += 1) {
    const zone = world.zones[i]!;
    if (
      zone.remainingTicks > 0 &&
      zone.team !== heroTeam &&
      zone.label &&
      ACTIVE_CHANNEL_ZONE_LABELS.has(zone.label)
    ) {
      const prev = bySource.get(zone.sourceId);
      if (
        !prev ||
        (zone.label === SPIRE_HEX_CHANNEL_LABEL && prev.label !== SPIRE_HEX_CHANNEL_LABEL) ||
        (zone.label === prev.label && zone.remainingTicks > prev.remainingTicks)
      ) {
        bySource.set(zone.sourceId, {
          label: zone.label,
          remainingTicks: zone.remainingTicks,
        });
      }
    }
  }
  return bySource;
}

function isTowerUnderThreat(
  tower: UnitState,
  nearbyEnemies: readonly UnitState[],
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): boolean {
  for (let i = 0; i < nearbyEnemies.length; i += 1) {
    const enemy = nearbyEnemies[i]!;
    const hexingTower =
      activeChannelerZones.get(enemy.id)?.label === SPIRE_HEX_CHANNEL_LABEL &&
      dist(enemy.pos, tower.pos) <= SPIRE_HEXER_TOWER_THREAT_RADIUS;
    if (
      isThreateningStructure(enemy, [tower]) ||
      dist(enemy.pos, tower.pos) <= IRONWALL_E_TOWER_THREAT_RADIUS ||
      hexingTower
    ) {
      return true;
    }
  }
  return false;
}

function isAllyHeroInActiveDanger(ally: UnitState, world: SimWorldView): boolean {
  if (world.phase !== 'wave') {
    return false;
  }
  if (hasActiveStatus(ally, 'burn')) {
    return true;
  }
  for (let i = 0; i < world.units.length; i += 1) {
    const u = world.units[i]!;
    if (
      u.alive &&
      u.hp > 0 &&
      u.team !== ally.team &&
      !isDormantNeutralBeast(u) &&
      dist(ally.pos, u.pos) <= ALLY_DANGER_ENEMY_RADIUS
    ) {
      return true;
    }
  }
  for (let i = 0; i < world.zones.length; i += 1) {
    const z = world.zones[i]!;
    if (
      z.remainingTicks > 0 &&
      z.team !== ally.team &&
      z.isDangerToPlayer &&
      dist(ally.pos, z.pos) <= z.radius + ally.radius + 32
    ) {
      return true;
    }
  }
  return false;
}

function selectPrimaryTarget(
  hero: UnitState,
  enemies: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
): UnitState | null {
  let bestChanneler: UnitState | null = null;
  let bestChannelerDist = Infinity;
  let bestThreat: UnitState | null = null;
  let bestThreatDist = Infinity;
  let bestNearest: UnitState | null = null;
  let bestNearestDist = Infinity;

  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i];
    const d = dist(hero.pos, enemy.pos);

    if (
      bestNearest === null ||
      d < bestNearestDist ||
      (d === bestNearestDist && enemy.id < bestNearest.id)
    ) {
      bestNearest = enemy;
      bestNearestDist = d;
    }

    if (activeChannelerIds.has(enemy.id)) {
      if (
        bestChanneler === null ||
        d < bestChannelerDist ||
        (d === bestChannelerDist && enemy.id < bestChanneler.id)
      ) {
        bestChanneler = enemy;
        bestChannelerDist = d;
      }
    }

    if (isThreateningStructure(enemy, allyStructures)) {
      if (
        bestThreat === null ||
        d < bestThreatDist ||
        (d === bestThreatDist && enemy.id < bestThreat.id)
      ) {
        bestThreat = enemy;
        bestThreatDist = d;
      }
    }
  }

  return bestChanneler ?? bestThreat ?? bestNearest;
}

function getReadySkill(
  hero: UnitState,
  slot: SkillSlot,
  reserveManaRatio = 0,
): SkillDefinition | null {
  if (!isCanonicalHeroId(hero.heroId)) {
    return null;
  }
  if (hasActiveStatus(hero, 'silence') || isDashBlockedByRoot(hero, slot)) {
    return null;
  }
  const level = sanitizeHeroLevel(hero.level);
  const rankIdx = getSkillRankIndex(slot, level);
  if (rankIdx < 0) {
    return null;
  }
  const cd = hero.skillCooldownTicks?.[slot] ?? 0;
  if (!Number.isFinite(cd) || cd > 0) {
    return null;
  }
  const skill = getHeroDefinition(hero.heroId).skills[slot];
  const manaCost = skill.manaCost[rankIdx] ?? 0;
  const maxMana = Number.isFinite(hero.maxMana) && hero.maxMana > 0 ? hero.maxMana : 0;
  const reserve = maxMana * reserveManaRatio;
  if (!Number.isFinite(hero.mana) || hero.mana < manaCost || hero.mana - manaCost < reserve) {
    return null;
  }
  return skill;
}

function computeRetreatDirection(
  ctx: SimContext,
  hero: UnitState,
  beaconPos: Vec2,
  nearestEnemy: UnitState | null,
  world: SimWorldView,
): Vec2 {
  const heroPos = hero.pos;
  const distToBeacon = dist(heroPos, beaconPos);
  const beaconThreats = getLivingHostilesInRadius(
    ctx,
    beaconPos,
    BEACON_SAFE_ENEMY_RADIUS,
    hero.team,
  );
  const enemyNearBeacon = beaconThreats.length > 0;
  const enemyNearHero = nearestEnemy !== null && dist(nearestEnemy.pos, heroPos) <= 320;

  if (enemyNearBeacon || enemyNearHero) {
    let away: Vec2;
    if (enemyNearBeacon) {
      // 严格按静态烽火台坐标加权计算威胁质心反方向，与英雄自身微步完全解耦，根除双侧夹击 60Hz 高频抽搐
      let sumX = 0;
      let sumY = 0;
      for (let i = 0; i < beaconThreats.length; i += 1) {
        const threat = beaconThreats[i]!;
        const dBeacon = dist(threat.pos, beaconPos);
        const awayDir = normalize(beaconPos.x - threat.pos.x, beaconPos.y - threat.pos.y);
        const weight = 1 / Math.max(40, dBeacon);
        sumX += awayDir.x * weight;
        sumY += awayDir.y * weight;
      }
      away = normalize(sumX, sumY);
      if (away.x === 0 && away.y === 0) {
        away = { x: 0, y: 1 };
      }
    } else {
      away = normalize(beaconPos.x - nearestEnemy!.pos.x, beaconPos.y - nearestEnemy!.pos.y);
      if (away.x === 0 && away.y === 0) {
        away = normalize(heroPos.x - nearestEnemy!.pos.x, heroPos.y - nearestEnemy!.pos.y);
      }
      if (away.x === 0 && away.y === 0) {
        away = { x: 0, y: 1 };
      }
    }
    const safePoint = clampToMap(
      {
        x: beaconPos.x + away.x * BEACON_SAFE_STOP_RADIUS,
        y: beaconPos.y + away.y * BEACON_SAFE_STOP_RADIUS,
      },
      world,
    );
    const safeDist = dist(heroPos, safePoint);
    if (safeDist <= BEACON_SAFE_POINT_STOP_RADIUS) {
      return zeroVec();
    }
    const toSafePoint = normalize(safePoint.x - heroPos.x, safePoint.y - heroPos.y);
    if (
      nearestEnemy !== null &&
      distToBeacon > BEACON_SAFE_STOP_RADIUS + 80 &&
      dist(heroPos, nearestEnemy.pos) <= 280
    ) {
      const awayFromHeroEnemy = normalize(
        heroPos.x - nearestEnemy.pos.x,
        heroPos.y - nearestEnemy.pos.y,
      );
      const blended = normalize(
        toSafePoint.x * 0.7 + awayFromHeroEnemy.x * 0.3,
        toSafePoint.y * 0.7 + awayFromHeroEnemy.y * 0.3,
      );
      if (blended.x !== 0 || blended.y !== 0) {
        return computeBeastSafeMoveDir(
          heroPos,
          { x: heroPos.x + blended.x * safeDist, y: heroPos.y + blended.y * safeDist },
          world,
        );
      }
    }
    return computeBeastSafeMoveDir(heroPos, safePoint, world);
  }

  if (distToBeacon <= BEACON_SAFE_STOP_RADIUS) {
    return zeroVec();
  }

  return computeBeastSafeMoveDir(heroPos, beaconPos, world);
}

function computeWindplumePeelDirection(
  heroPos: Vec2,
  nearestEnemy: UnitState,
  beaconPos: Vec2,
): Vec2 {
  const away = normalize(heroPos.x - nearestEnemy.pos.x, heroPos.y - nearestEnemy.pos.y);
  const toBeacon = normalize(beaconPos.x - heroPos.x, beaconPos.y - heroPos.y);

  if (away.x === 0 && away.y === 0) {
    return toBeacon.x !== 0 || toBeacon.y !== 0 ? toBeacon : { x: 0, y: 1 };
  }

  // 若远离方向与回防烽火台方向不冲突，轻微向安全后方修正，避免侧撞窄道边界
  const dot = away.x * toBeacon.x + away.y * toBeacon.y;
  if (dot >= 0 && (toBeacon.x !== 0 || toBeacon.y !== 0)) {
    const blended = normalize(away.x * 0.75 + toBeacon.x * 0.25, away.y * 0.75 + toBeacon.y * 0.25);
    if (blended.x !== 0 || blended.y !== 0) {
      return blended;
    }
  }
  return away;
}

function isEliteOrBoss(unit: UnitState): boolean {
  return unit.kind === 'boss' || unit.kind === 'beast' || unit.minionArchetype === 'elite';
}

function isWindplumeEHighValueTarget(unit: UnitState): boolean {
  return (
    unit.kind === 'boss' ||
    unit.kind === 'beast' ||
    unit.flying ||
    unit.minionArchetype === 'flying' ||
    unit.minionArchetype === 'siege' ||
    unit.minionArchetype === 'elite' ||
    unit.maxHp >= WINDPLUME_E_HIGH_HP_THRESHOLD ||
    unit.hp >= WINDPLUME_E_HIGH_HP_THRESHOLD
  );
}

function hasThreatenedTowerInShareRadius(
  ctx: SimContext,
  hero: UnitState,
  allyTowers: readonly UnitState[],
  shareRadius: number,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): boolean {
  for (let i = 0; i < allyTowers.length; i += 1) {
    const tower = allyTowers[i]!;
    if (dist(hero.pos, tower.pos) > shareRadius) {
      continue;
    }
    const localThreats = getLivingHostilesInRadius(
      ctx,
      tower.pos,
      TOWER_LOCAL_THREAT_SCAN_RADIUS,
      hero.team,
    );
    if (isTowerUnderThreat(tower, localThreats, activeChannelerZones)) {
      return true;
    }
  }
  return false;
}

function decideIronwallSkill(
  ctx: SimContext,
  hero: UnitState,
  hpRatio: number,
  nearbyEnemies: readonly UnitState[],
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  // 1. R：半径 280 内有 >= 3 名尚未被硬控（眩晕/定身 >= 0.5s）的敌军，或有未硬控首领/已激怒巨兽时封岳定身
  if (getReadySkill(hero, 'R')) {
    let countInR = 0;
    let majorInR = false;
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const enemy = nearbyEnemies[i]!;
      if (
        dist(hero.pos, enemy.pos) <= IRONWALL_R_RADIUS &&
        !isAlreadyControlled(enemy, ['stun', 'root'])
      ) {
        countInR += 1;
        if (enemy.kind === 'boss' || enemy.kind === 'beast') {
          majorInR = true;
        }
      }
    }
    if (countInR >= 3 || majorInR) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'R' };
    }
  }

  // 2. E：半径 220 内有 >= 2 名未处于眩晕/嘲讽（>= 0.5s）的敌军、首领/巨兽、活跃读条敌人或贴塔敌军时嘲讽接控
  if (getReadySkill(hero, 'E')) {
    let countInE = 0;
    let towerHuggerInE = false;
    let majorInE = false;
    let channelerInE = false;
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const enemy = nearbyEnemies[i]!;
      if (
        dist(hero.pos, enemy.pos) <= IRONWALL_E_RADIUS &&
        !isAlreadyControlled(enemy, ['stun']) &&
        !hasActiveHostileTaunter(ctx, enemy, CC_OVERLAP_GUARD_TICKS)
      ) {
        countInE += 1;
        if (enemy.kind === 'boss' || enemy.kind === 'beast') {
          majorInE = true;
        }
        if (activeChannelerIds.has(enemy.id) && !isChannelAlreadyInterrupted(ctx, enemy)) {
          channelerInE = true;
        }
        if (isNearAnyStructure(enemy, allyStructures, IRONWALL_E_TOWER_THREAT_RADIUS)) {
          towerHuggerInE = true;
        }
      }
    }
    if (countInE >= 2 || towerHuggerInE || majorInE || channelerInE) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'E' };
    }
  }

  // 3. W：自身血量 < 75%，或附近 260 码内我方防御塔周围正在受敌军威胁（塔周独立扫描防 460 码视野盲区）时护盾分担
  if (getReadySkill(hero, 'W')) {
    const nearbyTowerNeedsShield = hasThreatenedTowerInShareRadius(
      ctx,
      hero,
      allyTowers,
      IRONWALL_W_TOWER_RADIUS,
      activeChannelerZones,
    );

    if (hpRatio < IRONWALL_W_HP_THRESHOLD || nearbyTowerNeedsShield) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'W' };
    }
  }

  // 4. Q：距离敌群 110~250 码且有敌军聚集（>= 2 名）时顶盾冲锋聚怪
  if (getReadySkill(hero, 'Q')) {
    const qAnchors = selectClusterAnchors(hero.pos, nearbyEnemies, MAX_CLUSTER_ANCHORS);
    let bestAnchor: UnitState | null = null;
    let bestClusterCount = 0;
    let bestDist = Infinity;
    let bestCenter: Vec2 | null = null;

    for (let i = 0; i < qAnchors.length; i += 1) {
      const candidate = qAnchors[i]!;
      const d = dist(hero.pos, candidate.pos);
      if (d < IRONWALL_Q_MIN_DIST || d > IRONWALL_Q_MAX_DIST) {
        continue;
      }
      let clusterCount = 0;
      let sumX = 0;
      let sumY = 0;
      for (let j = 0; j < nearbyEnemies.length; j += 1) {
        const other = nearbyEnemies[j]!;
        if (dist(candidate.pos, other.pos) <= IRONWALL_Q_CLUSTER_RADIUS) {
          clusterCount += 1;
          sumX += other.pos.x;
          sumY += other.pos.y;
        }
      }
      if (
        clusterCount >= 2 &&
        (clusterCount > bestClusterCount ||
          (clusterCount === bestClusterCount && d < bestDist) ||
          (clusterCount === bestClusterCount &&
            d === bestDist &&
            bestAnchor !== null &&
            candidate.id < bestAnchor.id))
      ) {
        bestAnchor = candidate;
        bestClusterCount = clusterCount;
        bestDist = d;
        bestCenter = { x: sumX / clusterCount, y: sumY / clusterCount };
      }
    }

    if (bestCenter) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: bestCenter,
      };
    }
  }

  return null;
}

/**
 * 暮钟（守垣青铎）随从技能决策：
 * 1. E「定音镇魂」优先瞬断读条怪（蚀塔使/唤潮者，0 留蓝）、残血分裂精英、爆破/治愈兵或聚团压塔敌军；
 * 2. R「巨钟镇岳」在 >=4 敌军聚团、首领/激怒巨兽或 >=2 敌威胁塔/队友时落钟定控并展开减伤结界；
 * 3. W「青钟护垣」在自身/附近友军受压、260 码内我方防御塔受威胁或 >=4 敌近身时同步套盾与减速；
 * 4. Q「鸣铎震波」沿 300 码扇形震退护塔、削减精英/攻城/首领魔抗并叠加被动「钟韵」（至少 score >= 2）。
 */
function decideDuskbellSkill(
  ctx: SimContext,
  hero: UnitState,
  world: SimWorldView,
  hpRatio: number,
  _primaryTarget: UnitState,
  nearbyEnemies: readonly UnitState[],
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  const towerThreatEnemies = nearbyEnemies.filter((e) =>
    isThreateningStructure(e, allyStructures),
  );

  // 1. E「定音镇魂」：优先打断活跃读条（蚀塔使/唤潮者，豁免留蓝）与压制残血未沉默分裂精英
  if (getReadySkill(hero, 'E')) {
    let priorityInterrupt: UnitState | null = null;
    let priorityScore = -1;
    let priorityDist = Infinity;

    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const enemy = nearbyEnemies[i]!;
      const d = dist(hero.pos, enemy.pos);
      if (d > DUSKBELL_E_RANGE + DUSKBELL_E_RADIUS + safeUnitRadius(enemy)) {
        continue;
      }
      const isChanneling =
        activeChannelerIds.has(enemy.id) && !isChannelAlreadyInterrupted(ctx, enemy);
      // 残血分裂精英仅能靠沉默阻止阵亡裂解（眩晕无法阻止死亡分裂），故只要未沉默即可打断
      const isDyingSplitter =
        enemy.eliteAffix === 'splitter' &&
        !hasActiveStatus(enemy, 'silence') &&
        enemy.hp / Math.max(1, enemy.maxHp) <= 0.42;
      // 自爆体阵亡引爆与分裂精英同理，仅沉默可阻断（眩晕无法阻止死亡自爆）；常规非读条祭司则避开已眩晕 >=0.5s 目标防叠控
      const isSpecialDisrupt =
        !hasActiveStatus(enemy, 'silence') &&
        (enemy.minionArchetype === 'bomber' ||
          (enemy.minionArchetype === 'healer' &&
            !isChannelerSpecialUnit(enemy) &&
            !isAlreadyControlled(enemy, ['stun'])));
      if (!isChanneling && !isDyingSplitter && !isSpecialDisrupt) {
        continue;
      }
      const score = isChanneling ? 3 : isDyingSplitter ? 2 : 1;
      if (
        priorityInterrupt === null ||
        score > priorityScore ||
        (score === priorityScore && d < priorityDist) ||
        (score === priorityScore && d === priorityDist && enemy.id < priorityInterrupt.id)
      ) {
        priorityInterrupt = enemy;
        priorityScore = score;
        priorityDist = d;
      }
    }

    if (priorityInterrupt) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'E',
        targetPos: clampPointToRange(hero.pos, priorityInterrupt.pos, DUSKBELL_E_RANGE),
      };
    }

    if (getReadySkill(hero, 'E', 0.1)) {
      const eUncontrolled = nearbyEnemies.filter(
        (e) => !isAlreadyControlled(e, ['stun', 'silence']),
      );
      if (eUncontrolled.length > 0) {
        const eThreats = towerThreatEnemies.filter(
          (e) => !isAlreadyControlled(e, ['stun', 'silence']),
        );
        const rawECluster = findBestClusterCenter(
          hero.pos,
          eUncontrolled,
          DUSKBELL_E_RANGE,
          DUSKBELL_E_RADIUS,
          true,
        );
        const scopedECluster = findScopedThreatCluster(
          hero.pos,
          eUncontrolled,
          eThreats,
          DUSKBELL_E_RANGE,
          DUSKBELL_E_RADIUS,
          rawECluster,
          1,
        );
        if (scopedECluster && (scopedECluster.count >= 3 || scopedECluster.coversThreat)) {
          return {
            type: 'cast_skill',
            heroId: hero.id,
            slot: 'E',
            targetPos: scopedECluster.center,
          };
        }
      }
    }
  }

  // 2. R「巨钟镇岳」：380 码内有 >=4 敌军、首领/巨兽，或 >=2 敌军威胁防御塔时落钟镇控（留 15% 蓝底线，且至少命中 1 名未带 >=0.5s 眩晕敌军防叠晕）
  if (getReadySkill(hero, 'R', 0.15)) {
    let majorInR: UnitState | null = null;
    let majorDist = Infinity;
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const enemy = nearbyEnemies[i]!;
      if (
        (enemy.kind !== 'boss' && enemy.kind !== 'beast') ||
        isAlreadyControlled(enemy, ['stun'])
      ) {
        continue;
      }
      const d = dist(hero.pos, enemy.pos);
      if (
        d <= DUSKBELL_R_RANGE + DUSKBELL_R_RADIUS + safeUnitRadius(enemy) &&
        (majorInR === null || d < majorDist || (d === majorDist && enemy.id < majorInR.id))
      ) {
        majorInR = enemy;
        majorDist = d;
      }
    }
    const rUncontrolled = nearbyEnemies.filter((e) => !isAlreadyControlled(e, ['stun']));
    const rawRCluster = findBestClusterCenter(
      hero.pos,
      nearbyEnemies,
      DUSKBELL_R_RANGE,
      DUSKBELL_R_RADIUS,
      true,
    );
    const effectiveRawRCluster =
      rawRCluster &&
      rawRCluster.count >= 4 &&
      hasAnyUncontrolledInCircle(rawRCluster.center, DUSKBELL_R_RADIUS, nearbyEnemies, ['stun'])
        ? rawRCluster
        : rUncontrolled.length >= 4
          ? findBestClusterCenter(hero.pos, rUncontrolled, DUSKBELL_R_RANGE, DUSKBELL_R_RADIUS, true)
          : null;
    if (effectiveRawRCluster && effectiveRawRCluster.count >= 4) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetPos: effectiveRawRCluster.center,
      };
    }
    if (majorInR) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetPos: clampPointToRange(hero.pos, majorInR.pos, DUSKBELL_R_RANGE),
      };
    }
    const scopedRCluster = findScopedThreatCluster(
      hero.pos,
      nearbyEnemies,
      towerThreatEnemies,
      DUSKBELL_R_RANGE,
      DUSKBELL_R_RADIUS,
      rawRCluster,
      2,
    );
    const rUncontrolledThreats = towerThreatEnemies.filter(
      (e) => !isAlreadyControlled(e, ['stun']),
    );
    const effectiveScopedRCluster =
      scopedRCluster &&
      scopedRCluster.coversThreat &&
      scopedRCluster.count >= 2 &&
      hasAnyUncontrolledInCircle(scopedRCluster.center, DUSKBELL_R_RADIUS, nearbyEnemies, ['stun'])
        ? scopedRCluster
        : rUncontrolled.length >= 2 && rUncontrolledThreats.length > 0
          ? findScopedThreatCluster(
              hero.pos,
              rUncontrolled,
              rUncontrolledThreats,
              DUSKBELL_R_RANGE,
              DUSKBELL_R_RADIUS,
              null,
              2,
            )
          : null;
    if (
      effectiveScopedRCluster &&
      effectiveScopedRCluster.coversThreat &&
      effectiveScopedRCluster.count >= 2
    ) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetPos: effectiveScopedRCluster.center,
      };
    }
  }

  // 3. W「青钟护垣」：自身/友军受压、260 码内防御塔受威胁或 >=4 敌军近身时施放
  if (getReadySkill(hero, 'W')) {
    let closeEnemiesInW = 0;
    let enemiesInSlowRing = 0;
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const enemy = nearbyEnemies[i]!;
      const d = dist(hero.pos, enemy.pos);
      if (d <= DUSKBELL_W_RADIUS) {
        closeEnemiesInW += 1;
      }
      if (d <= DUSKBELL_W_ENEMY_SLOW_RADIUS + enemy.radius) {
        enemiesInSlowRing += 1;
      }
    }

    const nearbyTowerNeedsShield = hasThreatenedTowerInShareRadius(
      ctx,
      hero,
      allyTowers,
      DUSKBELL_W_RADIUS,
      activeChannelerZones,
    );

    let nearbyAllyNeedsShield = false;
    if (closeEnemiesInW > 0) {
      for (let i = 0; i < world.units.length; i += 1) {
        const unit = world.units[i]!;
        if (
          unit.alive &&
          unit.hp > 0 &&
          unit.team === hero.team &&
          unit.kind === 'hero' &&
          unit.id !== hero.id &&
          dist(hero.pos, unit.pos) <= DUSKBELL_W_RADIUS &&
          unit.hp < unit.maxHp * 0.7
        ) {
          nearbyAllyNeedsShield = true;
          break;
        }
      }
    }

    if (
      (hpRatio < 0.65 && closeEnemiesInW > 0) ||
      nearbyTowerNeedsShield ||
      nearbyAllyNeedsShield ||
      enemiesInSlowRing >= 4
    ) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'W' };
    }
  }

  // 4. Q「鸣铎震波」：300 码扇形震退护塔、破防魔抗并叠「钟韵」（至少命中 >=2 敌或精英/攻城/护塔目标，不对单只普通小兵空刷）
  if (getReadySkill(hero, 'Q', 0.25)) {
    const qAnchors = selectClusterAnchors(hero.pos, nearbyEnemies, MAX_CLUSTER_ANCHORS);
    let bestTarget: UnitState | null = null;
    let bestScore = 0;
    let bestDist = Infinity;

    for (let i = 0; i < qAnchors.length; i += 1) {
      const candidate = qAnchors[i]!;
      const d = dist(hero.pos, candidate.pos);
      if (d > DUSKBELL_Q_RANGE + candidate.radius) {
        continue;
      }
      const aimDir = normalize(candidate.pos.x - hero.pos.x, candidate.pos.y - hero.pos.y);
      if (aimDir.x === 0 && aimDir.y === 0) {
        continue;
      }
      let score = 0;
      for (let j = 0; j < nearbyEnemies.length; j += 1) {
        const other = nearbyEnemies[j]!;
        if (!isUnitInDuskbellQFan(hero.pos, aimDir, other.pos, other.radius)) {
          continue;
        }
        score += 1;
        if (isEliteOrBoss(other) || other.minionArchetype === 'siege') {
          score += 2;
        }
        if (isThreateningStructure(other, allyStructures)) {
          score += 2;
        }
      }
      if (
        score > bestScore ||
        (score === bestScore && d < bestDist) ||
        (score === bestScore && d === bestDist && bestTarget !== null && candidate.id < bestTarget.id)
      ) {
        bestTarget = candidate;
        bestScore = score;
        bestDist = d;
      }
    }

    if (bestTarget && bestScore >= 2) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: { x: bestTarget.pos.x, y: bestTarget.pos.y },
      };
    }
  }

  return null;
}

function decideWindplumeRSkill(
  hero: UnitState,
  rCandidates: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
): SimCommand | null {
  if (!getReadySkill(hero, 'R') || rCandidates.length === 0) {
    return null;
  }
  const rAnchors = selectClusterAnchors(hero.pos, rCandidates, MAX_CLUSTER_ANCHORS);
  let bestTarget: UnitState | null = null;
  let bestHitsPriority = false;
  let bestHits = 0;
  let bestDist = Infinity;

  for (let i = 0; i < rAnchors.length; i += 1) {
    const candidate = rAnchors[i]!;
    const aimDir = normalize(candidate.pos.x - hero.pos.x, candidate.pos.y - hero.pos.y);
    if (aimDir.x === 0 && aimDir.y === 0) {
      continue;
    }
    let hits = 0;
    let hitsPriority = false;
    for (let j = 0; j < rCandidates.length; j += 1) {
      const other = rCandidates[j]!;
      const rx = other.pos.x - hero.pos.x;
      const ry = other.pos.y - hero.pos.y;
      const along = rx * aimDir.x + ry * aimDir.y;
      const perp = Math.abs(rx * -aimDir.y + ry * aimDir.x);
      if (
        along >= 0 &&
        along <= WINDPLUME_R_RANGE &&
        perp <= WINDPLUME_R_HALF_WIDTH + safeUnitRadius(other)
      ) {
        hits += 1;
        if (other.kind === 'boss' || other.kind === 'beast' || activeChannelerIds.has(other.id)) {
          hitsPriority = true;
        }
      }
    }
    if (hits < 2 && !hitsPriority) {
      continue;
    }
    const d = dist(hero.pos, candidate.pos);
    const better =
      bestTarget === null ||
      (hitsPriority && !bestHitsPriority) ||
      (hitsPriority === bestHitsPriority && hits > bestHits) ||
      (hitsPriority === bestHitsPriority && hits === bestHits && d < bestDist) ||
      (hitsPriority === bestHitsPriority && hits === bestHits && d === bestDist && candidate.id < bestTarget.id);
    if (better) {
      bestTarget = candidate;
      bestHitsPriority = hitsPriority;
      bestHits = hits;
      bestDist = d;
    }
  }

  return bestTarget
    ? {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetPos: { x: bestTarget.pos.x, y: bestTarget.pos.y },
      }
    : null;
}

function decideWindplumeSkill(
  hero: UnitState,
  primaryTarget: UnitState,
  nearestEnemy: UnitState,
  nearestDist: number,
  nearbyEnemies: readonly UnitState[],
  rCandidates: readonly UnitState[],
  beaconPos: Vec2,
  activeChannelerIds: ReadonlySet<EntityId>,
): SimCommand | null {
  // 1. W：敌军贴脸 < 145 码时向安全反方向滑步拉开
  if (nearestDist < WINDPLUME_W_PEEL_DISTANCE && getReadySkill(hero, 'W')) {
    const dashDir = computeWindplumePeelDirection(hero.pos, nearestEnemy, beaconPos);
    return {
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'W',
      targetPos: {
        x: hero.pos.x + dashDir.x * WINDPLUME_W_DASH_DISTANCE,
        y: hero.pos.y + dashDir.y * WINDPLUME_W_DASH_DISTANCE,
      },
    };
  }

  // 2. R：直线 650 码内有 >= 2 敌军、首领或活跃读条敌人（蚀塔使/唤潮者）时释放穿透巨箭（严格服从三路栓绳/星坛边界）
  const rCmd = decideWindplumeRSkill(hero, rCandidates, activeChannelerIds);
  if (rCmd) {
    return rCmd;
  }

  // 3. E：面对高血/攻城/飞行/首领目标且在射程内开启猎风印羽
  if (getReadySkill(hero, 'E')) {
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const enemy = nearbyEnemies[i];
      if (
        isWindplumeEHighValueTarget(enemy) &&
        dist(hero.pos, enemy.pos) <= effectiveAttackReach(hero, enemy)
      ) {
        return { type: 'cast_skill', heroId: hero.id, slot: 'E' };
      }
    }
  }

  // 4. Q：前方 350 码内有敌军时释放扇形齐射
  if (getReadySkill(hero, 'Q')) {
    const qTarget =
      dist(hero.pos, primaryTarget.pos) <= WINDPLUME_Q_CAST_RANGE
        ? primaryTarget
        : nearestDist <= WINDPLUME_Q_CAST_RANGE
          ? nearestEnemy
          : null;
    if (qTarget) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: { x: qTarget.pos.x, y: qTarget.pos.y },
      };
    }
  }

  return null;
}

function findSupportAllyOrTowerTarget(
  hero: UnitState,
  world: SimWorldView,
  range: number,
  filter?: (unit: UnitState) => boolean,
): UnitState | null {
  let best: UnitState | null = null;
  let bestRatio = Infinity;

  for (let i = 0; i < world.units.length; i += 1) {
    const unit = world.units[i]!;
    if (
      !unit.alive ||
      unit.hp <= 0 ||
      unit.team !== hero.team ||
      (unit.kind !== 'hero' && unit.kind !== 'tower')
    ) {
      continue;
    }
    if (dist(hero.pos, unit.pos) > range) {
      continue;
    }
    if (filter && !filter(unit)) {
      continue;
    }
    const ratio = unit.maxHp > 0 ? unit.hp / unit.maxHp : 1;
    if (best === null || ratio < bestRatio || (ratio === bestRatio && unit.id < best.id)) {
      best = unit;
      bestRatio = ratio;
    }
  }

  return best;
}

const MAX_CLUSTER_ANCHORS = 32;

/**
 * 限制 O(M²) 聚团/穿透枚举的外层锚点数上限（常规波次 <= 32 时零开销原样返回；
 * 极端 200+ 单位混战时优先保留 Boss/巨兽/精英与最近敌军，将复杂度收敛至 O(32·M) 且严格确定性）。
 */
function selectClusterAnchors(
  heroPos: Vec2,
  enemies: readonly UnitState[],
  maxCount: number,
): readonly UnitState[] {
  if (enemies.length <= maxCount) {
    return enemies;
  }
  const scored = enemies.map((u) => ({
    u,
    priority:
      u.kind === 'boss' || u.kind === 'beast'
        ? 0
        : isEliteOrBoss(u)
          ? 1
          : 2,
    d: dist(heroPos, u.pos),
  }));
  scored.sort((a, b) => a.priority - b.priority || a.d - b.d || a.u.id - b.u.id);
  return scored.slice(0, maxCount).map((entry) => entry.u);
}

function findBestClusterCenter(
  heroPos: Vec2,
  enemies: readonly UnitState[],
  castRange: number,
  clusterRadius: number,
  includeTargetRadius = false,
): { center: Vec2; count: number } | null {
  const anchors = selectClusterAnchors(heroPos, enemies, MAX_CLUSTER_ANCHORS);
  let bestCount = 0;
  let bestDist = Infinity;
  let bestId = Infinity;
  let bestCenter: Vec2 | null = null;

  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i]!;
    const d = dist(heroPos, anchor.pos);
    if (d > castRange) continue;
    let anchorCount = 0;
    let sumX = 0;
    let sumY = 0;
    for (let j = 0; j < enemies.length; j += 1) {
      const other = enemies[j]!;
      const reach = includeTargetRadius ? clusterRadius + safeUnitRadius(other) : clusterRadius;
      if (dist(anchor.pos, other.pos) <= reach) {
        anchorCount += 1;
        sumX += other.pos.x;
        sumY += other.pos.y;
      }
    }
    if (anchorCount === 0) continue;

    const centroid: Vec2 = { x: sumX / anchorCount, y: sumY / anchorCount };
    const clampedCenter = clampPointToRange(heroPos, centroid, castRange);
    let clampedCount = 0;
    for (let j = 0; j < enemies.length; j += 1) {
      const other = enemies[j]!;
      const reach = includeTargetRadius ? clusterRadius + safeUnitRadius(other) : clusterRadius;
      if (dist(clampedCenter, other.pos) <= reach) {
        clampedCount += 1;
      }
    }

    const candidateCount = clampedCount >= anchorCount ? clampedCount : anchorCount;
    const candidateCenter =
      clampedCount >= anchorCount ? clampedCenter : { x: anchor.pos.x, y: anchor.pos.y };

    if (
      candidateCount > bestCount ||
      (candidateCount === bestCount && (d < bestDist || (d === bestDist && anchor.id < bestId)))
    ) {
      bestCount = candidateCount;
      bestDist = d;
      bestId = anchor.id;
      bestCenter = candidateCenter;
    }
  }
  return bestCenter ? { center: bestCenter, count: bestCount } : null;
}

/**
 * 星火术士随从克制放招：严格遵守 heroes.ts 何时施放/何时留手规则，
 * 不对零散小兵挥霍 E/W/Q 耗空法力或前期直接秒空整波，聚焦 >=4/5 敌聚团、读条打断或首领威胁。
 */
function clusterCoversAny(
  center: Vec2,
  radius: number,
  targets: readonly UnitState[],
): boolean {
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i]!;
    if (dist(center, t.pos) <= radius + safeUnitRadius(t)) {
      return true;
    }
  }
  return false;
}

function findScopedThreatCluster(
  heroPos: Vec2,
  enemies: readonly UnitState[],
  threatTargets: readonly UnitState[],
  castRange: number,
  clusterRadius: number,
  baseCluster: { center: Vec2; count: number } | null,
  minTotal = 3,
): { center: Vec2; count: number; coversThreat: boolean } | null {
  const baseCoversThreat =
    baseCluster !== null &&
    threatTargets.length > 0 &&
    clusterCoversAny(baseCluster.center, clusterRadius, threatTargets);
  if (baseCluster && baseCluster.count >= minTotal && baseCoversThreat) {
    return { ...baseCluster, coversThreat: true };
  }
  if (threatTargets.length > 0) {
    const threatAnchors = selectClusterAnchors(heroPos, threatTargets, MAX_CLUSTER_ANCHORS);
    const enemyAnchors = selectClusterAnchors(heroPos, enemies, MAX_CLUSTER_ANCHORS);
    const seen = new Set<EntityId>();
    const anchors: UnitState[] = [];
    for (let i = 0; i < threatAnchors.length; i += 1) {
      const a = threatAnchors[i]!;
      if (!seen.has(a.id)) {
        seen.add(a.id);
        anchors.push(a);
      }
    }
    for (let i = 0; i < enemyAnchors.length; i += 1) {
      const a = enemyAnchors[i]!;
      if (!seen.has(a.id)) {
        seen.add(a.id);
        anchors.push(a);
      }
    }

    let bestCenter: Vec2 | null = null;
    let bestCount = 0;
    let bestDist = Infinity;
    let bestId = Infinity;

    const considerCandidate = (center: Vec2, anchorId: EntityId): void => {
      if (!clusterCoversAny(center, clusterRadius, threatTargets)) {
        return;
      }
      let totalCovered = 0;
      for (let j = 0; j < enemies.length; j += 1) {
        const other = enemies[j]!;
        if (dist(center, other.pos) <= clusterRadius + safeUnitRadius(other)) {
          totalCovered += 1;
        }
      }
      if (totalCovered < minTotal) {
        return;
      }
      const d = dist(heroPos, center);
      if (
        totalCovered > bestCount ||
        (totalCovered === bestCount && (d < bestDist || (d === bestDist && anchorId < bestId)))
      ) {
        bestCount = totalCovered;
        bestDist = d;
        bestId = anchorId;
        bestCenter = center;
      }
    };

    for (let i = 0; i < anchors.length; i += 1) {
      const anchor = anchors[i]!;
      if (dist(heroPos, anchor.pos) > castRange + clusterRadius + safeUnitRadius(anchor)) {
        continue;
      }
      const clampedAnchor = clampPointToRange(heroPos, anchor.pos, castRange);
      considerCandidate(clampedAnchor, anchor.id);

      let sumX = 0;
      let sumY = 0;
      let nearCount = 0;
      for (let j = 0; j < enemies.length; j += 1) {
        const other = enemies[j]!;
        if (dist(clampedAnchor, other.pos) <= clusterRadius + safeUnitRadius(other)) {
          sumX += other.pos.x;
          sumY += other.pos.y;
          nearCount += 1;
        }
      }
      if (nearCount >= minTotal) {
        const clampedCentroid = clampPointToRange(
          heroPos,
          { x: sumX / nearCount, y: sumY / nearCount },
          castRange,
        );
        considerCandidate(clampedCentroid, anchor.id);
      }
    }

    if (bestCenter) {
      return { center: bestCenter, count: bestCount, coversThreat: true };
    }
  }
  return baseCluster ? { ...baseCluster, coversThreat: baseCoversThreat } : null;
}

function findBestLineCorridor(
  heroPos: Vec2,
  enemies: readonly UnitState[],
  range: number,
  halfWidth: number,
  priorityIds?: ReadonlySet<EntityId>,
  isQualified?: (hits: number, priorityHits: number) => boolean,
): { targetPos: Vec2; hits: number; priorityHits: number } | null {
  const anchors = selectClusterAnchors(heroPos, enemies, MAX_CLUSTER_ANCHORS);
  let bestTarget: Vec2 | null = null;
  let bestHits = 0;
  let bestPriorityHits = 0;
  let bestDist = Infinity;
  let bestId = Infinity;

  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i]!;
    const d = dist(heroPos, anchor.pos);
    if (d > range + safeUnitRadius(anchor)) continue;
    const dir = normalize(anchor.pos.x - heroPos.x, anchor.pos.y - heroPos.y);
    if (dir.x === 0 && dir.y === 0) continue;

    let hits = 0;
    let priorityHits = 0;
    for (let j = 0; j < enemies.length; j += 1) {
      const other = enemies[j]!;
      const rx = other.pos.x - heroPos.x;
      const ry = other.pos.y - heroPos.y;
      const along = rx * dir.x + ry * dir.y;
      const perp = Math.abs(rx * -dir.y + ry * dir.x);
      if (along >= 0 && along <= range && perp <= halfWidth + safeUnitRadius(other)) {
        hits += 1;
        if (priorityIds?.has(other.id)) {
          priorityHits += 1;
        }
      }
    }
    if (hits === 0) continue;
    if (isQualified && !isQualified(hits, priorityHits)) continue;

    const better =
      bestTarget === null ||
      priorityHits > bestPriorityHits ||
      (priorityHits === bestPriorityHits && hits > bestHits) ||
      (priorityHits === bestPriorityHits &&
        hits === bestHits &&
        (d < bestDist || (d === bestDist && anchor.id < bestId)));
    if (better) {
      bestTarget = { x: anchor.pos.x, y: anchor.pos.y };
      bestHits = hits;
      bestPriorityHits = priorityHits;
      bestDist = d;
      bestId = anchor.id;
    }
  }
  return bestTarget
    ? { targetPos: bestTarget, hits: bestHits, priorityHits: bestPriorityHits }
    : null;
}

function decideStarsparkSkill(
  ctx: SimContext,
  hero: UnitState,
  nearbyEnemies: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  const towerThreatTargets = nearbyEnemies.filter(
    (e) => isThreateningStructure(e, allyStructures) || isEliteOrBoss(e),
  );
  const towerThreatIdSet = new Set<EntityId>(towerThreatTargets.map((e) => e.id));
  // 陨星天坠需在读条完成前落地挂眩晕：要求预警区剩余 >= STARSPARK_R_MIN_CHANNEL_ZONE_TICKS (54 tick = 51 落地 + 2 预警余量 + 1 帧序)，
  // 多读条怪同框时确定性优先打断「蚀塔咏唱」，同类别取更近/更小 ID
  let channelerTarget: UnitState | null = null;
  let channelerIsSpireHex = false;
  let channelerDist = Infinity;
  for (let i = 0; i < nearbyEnemies.length; i += 1) {
    const e = nearbyEnemies[i]!;
    const info = activeChannelerZones.get(e.id);
    if (
      !info ||
      info.remainingTicks < STARSPARK_R_MIN_CHANNEL_ZONE_TICKS ||
      isChannelAlreadyInterrupted(ctx, e)
    ) {
      continue;
    }
    const d = dist(hero.pos, e.pos);
    if (d > 460 + 210 + safeUnitRadius(e)) {
      continue;
    }
    const isSpireHex = info.label === SPIRE_HEX_CHANNEL_LABEL;
    if (
      channelerTarget === null ||
      (isSpireHex && !channelerIsSpireHex) ||
      (isSpireHex === channelerIsSpireHex &&
        (d < channelerDist || (d === channelerDist && e.id < channelerTarget.id)))
    ) {
      channelerTarget = e;
      channelerIsSpireHex = isSpireHex;
      channelerDist = d;
    }
  }
  let majorTarget: UnitState | null = null;
  let majorDist = Infinity;
  for (let i = 0; i < nearbyEnemies.length; i += 1) {
    const e = nearbyEnemies[i]!;
    if (e.kind !== 'boss' && e.kind !== 'beast') {
      continue;
    }
    const d = dist(hero.pos, e.pos);
    if (d > 460 + 210 + safeUnitRadius(e)) {
      continue;
    }
    if (majorTarget === null || d < majorDist || (d === majorDist && e.id < majorTarget.id)) {
      majorTarget = e;
      majorDist = d;
    }
  }

  // 1. R 陨星天坠：优先及时打断可来得及落地的活跃读条怪（读条打断豁免留蓝底线），其次 >=5 敌聚集、>=3 敌且真实覆盖攻塔/精英威胁或单体首领/巨兽（保留 28% 法力底线，防止随从星火过度抢清线）
  if (getReadySkill(hero, 'R')) {
    const rawRCluster = findBestClusterCenter(hero.pos, nearbyEnemies, 460, 210);
    const scopedRCluster = findScopedThreatCluster(
      hero.pos,
      nearbyEnemies,
      towerThreatTargets,
      460,
      210,
      rawRCluster,
    );
    if (channelerTarget) {
      if (
        scopedRCluster &&
        (scopedRCluster.count >= 5 || (scopedRCluster.count >= 3 && scopedRCluster.coversThreat)) &&
        dist(scopedRCluster.center, channelerTarget.pos) <= 210 + safeUnitRadius(channelerTarget)
      ) {
        return { type: 'cast_skill', heroId: hero.id, slot: 'R', targetPos: scopedRCluster.center };
      }
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetPos: clampPointToRange(hero.pos, channelerTarget.pos, 460),
      };
    }
    if (getReadySkill(hero, 'R', 0.28)) {
      const starRStunGuard = STARSPARK_R_DELAY_TICKS + CC_OVERLAP_GUARD_TICKS;
      const qualifiesStarR = (c: { center: Vec2; count: number; coversThreat: boolean } | null): boolean =>
        Boolean(c && (c.count >= 5 || (c.count >= 3 && c.coversThreat)));
      let effectiveStarR =
        qualifiesStarR(scopedRCluster) &&
        hasAnyUncontrolledInCircle(
          scopedRCluster!.center,
          210,
          nearbyEnemies,
          ['stun'],
          true,
          starRStunGuard,
        )
          ? scopedRCluster
          : null;
      if (!effectiveStarR) {
        const starRUncontrolled = nearbyEnemies.filter(
          (e) => !isAlreadyControlled(e, ['stun'], starRStunGuard),
        );
        if (starRUncontrolled.length >= 3) {
          const starRUncontrolledThreats = towerThreatTargets.filter(
            (e) => !isAlreadyControlled(e, ['stun'], starRStunGuard),
          );
          const fallbackRaw = findBestClusterCenter(hero.pos, starRUncontrolled, 460, 210);
          const fallbackScoped = findScopedThreatCluster(
            hero.pos,
            starRUncontrolled,
            starRUncontrolledThreats,
            460,
            210,
            fallbackRaw,
          );
          if (qualifiesStarR(fallbackScoped)) {
            effectiveStarR = fallbackScoped;
          }
        }
      }
      if (effectiveStarR) {
        return { type: 'cast_skill', heroId: hero.id, slot: 'R', targetPos: effectiveStarR.center };
      }
      if (majorTarget && !isAlreadyControlled(majorTarget, ['stun'], starRStunGuard)) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'R',
          targetPos: clampPointToRange(hero.pos, majorTarget.pos, 460),
        };
      }
    }
  }

  // 2. E 聚星折跃：至少聚中 >= 4 名敌人回蓝续航（绝不拉 1~3 敌亏蓝过度爆发）
  if (getReadySkill(hero, 'E', 0.34)) {
    const cluster = findBestClusterCenter(hero.pos, nearbyEnemies, 360, 165);
    if (cluster && cluster.count >= 4) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'E', targetPos: cluster.center };
    }
  }

  // 3. W 炽焰星轨（400×120 直线焦土）：优先按真实直线走廊识别纵队 >= 4 敌或 >= 3 敌且覆盖压塔/精英，其次按 380/160 预判进圈聚团（严格绑定局部威胁），或 380 码内单体首领/巨兽
  if (getReadySkill(hero, 'W', 0.36)) {
    const wCorridor = findBestLineCorridor(
      hero.pos,
      nearbyEnemies,
      STARSPARK_W_RANGE,
      STARSPARK_W_HALF_WIDTH,
      towerThreatIdSet,
      (hits, priorityHits) => hits >= 4 || (hits >= 3 && priorityHits > 0),
    );
    if (wCorridor) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'W', targetPos: wCorridor.targetPos };
    }
    const rawWCluster = findBestClusterCenter(hero.pos, nearbyEnemies, 380, 160);
    const scopedWCluster = findScopedThreatCluster(
      hero.pos,
      nearbyEnemies,
      towerThreatTargets,
      380,
      160,
      rawWCluster,
    );
    if (
      scopedWCluster &&
      (scopedWCluster.count >= 4 || (scopedWCluster.count >= 3 && scopedWCluster.coversThreat))
    ) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'W', targetPos: scopedWCluster.center };
    }
    if (majorTarget && majorDist <= STARSPARK_W_RANGE + safeUnitRadius(majorTarget)) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'W',
        targetPos: clampPointToRange(hero.pos, majorTarget.pos, STARSPARK_W_RANGE),
      };
    }
  }

  // 4. Q 星弧爆裂：>= 4 敌聚团、>= 3 敌且真实覆盖贴塔/精英威胁，或 380+115 码外缘内单体首领/巨兽时投放（留蓝不砸零散小兵）
  if (getReadySkill(hero, 'Q', 0.44)) {
    const rawQCluster = findBestClusterCenter(hero.pos, nearbyEnemies, STARSPARK_Q_RANGE, 130);
    const scopedQCluster = findScopedThreatCluster(
      hero.pos,
      nearbyEnemies,
      towerThreatTargets,
      STARSPARK_Q_RANGE,
      130,
      rawQCluster,
    );
    if (
      scopedQCluster &&
      (scopedQCluster.count >= 4 || (scopedQCluster.count >= 3 && scopedQCluster.coversThreat))
    ) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: scopedQCluster.center };
    }
    if (majorTarget && majorDist <= STARSPARK_Q_RANGE + STARSPARK_Q_BASE_RADIUS + safeUnitRadius(majorTarget)) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: clampPointToRange(hero.pos, majorTarget.pos, STARSPARK_Q_RANGE),
      };
    }
  }

  return null;
}

/**
 * 灯语者脱战/备战及视野盲区辅助决策：
 * 1) 波次内 400 码内有受威胁防御塔（按塔周 380 码实时敌军判定，不受灯语者自身 460 码视野截断）时立即交 W 护塔；
 * 2) 脱战/备战期间 380 码内有 <70% 血友方英雄时交 Q 治疗（与走位指令并存，避免默认 AI 接管）。
 */
function decideLanternkeeperOutOfCombatSkill(
  ctx: SimContext,
  hero: UnitState,
  world: SimWorldView,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  if (hasActiveStatus(hero, 'silence')) {
    return null;
  }
  if (world.phase === 'wave' && getReadySkill(hero, 'W', 0.2)) {
    const threatenedTower = findSupportAllyOrTowerTarget(hero, world, 400, (unit) => {
      if (unit.kind !== 'tower') return false;
      const towerHostiles = getLivingHostilesInRadius(
        ctx,
        unit.pos,
        TOWER_LOCAL_THREAT_SCAN_RADIUS,
        hero.team,
      );
      return isTowerUnderThreat(unit, towerHostiles, activeChannelerZones);
    });
    if (threatenedTower) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'W',
        targetId: threatenedTower.id,
        targetPos: { x: threatenedTower.pos.x, y: threatenedTower.pos.y },
      };
    }
  }
  if (getReadySkill(hero, 'Q', 0.25)) {
    let injuredAllyHero: UnitState | null = null;
    for (let i = 0; i < world.units.length; i += 1) {
      const u = world.units[i]!;
      if (
        !u.alive ||
        u.hp <= 0 ||
        u.team !== hero.team ||
        u.kind !== 'hero' ||
        dist(hero.pos, u.pos) > 380
      ) {
        continue;
      }
      const ratio = u.hp / Math.max(1, u.maxHp);
      if (
        ratio < 0.7 &&
        (!injuredAllyHero ||
          ratio < injuredAllyHero.hp / Math.max(1, injuredAllyHero.maxHp) ||
          (ratio === injuredAllyHero.hp / Math.max(1, injuredAllyHero.maxHp) &&
            u.id < injuredAllyHero.id))
      ) {
        injuredAllyHero = u;
      }
    }
    if (injuredAllyHero) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: { x: injuredAllyHero.pos.x, y: injuredAllyHero.pos.y },
      };
    }
  }
  return null;
}

/**
 * 灯语者随从技能决策：优先护塔/救残血队友与低血小兵兵线（全局急救 R 已在入口阶段按波次与真实受险校验优先判定）。
 */
function decideLanternkeeperSkill(
  ctx: SimContext,
  hero: UnitState,
  world: SimWorldView,
  nearbyEnemies: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  // 1. W 烽垣星盾：仅筛选受威胁防御塔（按塔周 380 码敌军判定攻塔/贴塔/蚀塔咏唱，不再受灯语者自身 460 码视野截断）
  //    或真正处于危险中（<50% 血或周围 420 码内有敌军）的 <85% 血友方英雄，避免给完全安全的 80% 后排浪费护盾冷却
  if (getReadySkill(hero, 'W', 0.2)) {
    const shieldTarget = findSupportAllyOrTowerTarget(hero, world, 400, (unit) => {
      if (unit.kind === 'tower') {
        const towerHostiles = getLivingHostilesInRadius(
          ctx,
          unit.pos,
          TOWER_LOCAL_THREAT_SCAN_RADIUS,
          hero.team,
        );
        return isTowerUnderThreat(unit, towerHostiles, activeChannelerZones);
      }
      if (unit.hp >= unit.maxHp * 0.85) {
        return false;
      }
      return unit.hp < unit.maxHp * 0.5 || isAllyHeroInActiveDanger(unit, world);
    });
    if (shieldTarget) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'W',
        targetId: shieldTarget.id,
        targetPos: { x: shieldTarget.pos.x, y: shieldTarget.pos.y },
      };
    }
  }

  // 2. Q 明灯甘露：380 码内有 <70% 血友方英雄、或 >=2 只 <55% 血友军小兵交战、或 >=3 敌压塔时施放
  if (getReadySkill(hero, 'Q', 0.25)) {
    let injuredAllyHero: UnitState | null = null;
    const lowMinions: UnitState[] = [];
    for (let i = 0; i < world.units.length; i += 1) {
      const u = world.units[i]!;
      if (!u.alive || u.hp <= 0 || u.team !== hero.team || dist(hero.pos, u.pos) > LANTERNKEEPER_Q_RANGE) {
        continue;
      }
      const ratio = u.hp / Math.max(1, u.maxHp);
      if (u.kind === 'hero' && ratio < 0.7) {
        const prevRatio = injuredAllyHero
          ? injuredAllyHero.hp / Math.max(1, injuredAllyHero.maxHp)
          : Infinity;
        if (
          !injuredAllyHero ||
          ratio < prevRatio ||
          (ratio === prevRatio && u.id < injuredAllyHero.id)
        ) {
          injuredAllyHero = u;
        }
      } else if (u.kind === 'minion' && ratio < 0.55) {
        lowMinions.push(u);
      }
    }
    if (injuredAllyHero) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: { x: injuredAllyHero.pos.x, y: injuredAllyHero.pos.y },
      };
    }
    if (lowMinions.length >= 2 && nearbyEnemies.length > 0) {
      const minionCluster = findBestClusterCenter(
        hero.pos,
        lowMinions,
        LANTERNKEEPER_Q_RANGE,
        LANTERNKEEPER_Q_RADIUS,
        true,
      );
      if (minionCluster && minionCluster.count >= 2) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'Q',
          targetPos: minionCluster.center,
        };
      }
    }
    const towerThreats = nearbyEnemies.filter((e) => isThreateningStructure(e, allyStructures));
    const rawEnemyCluster = findBestClusterCenter(hero.pos, nearbyEnemies, LANTERNKEEPER_Q_RANGE, 155);
    const scopedEnemyCluster = findScopedThreatCluster(
      hero.pos,
      nearbyEnemies,
      towerThreats,
      LANTERNKEEPER_Q_RANGE,
      155,
      rawEnemyCluster,
    );
    if (scopedEnemyCluster && scopedEnemyCluster.count >= 3 && scopedEnemyCluster.coversThreat) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: scopedEnemyCluster.center };
    }
  }

  // 3. E 引路风灯（440×140 直线走廊）：真实走廊内 >= 3 敌推进或命中压塔威胁时铺设减速打断通道
  if (getReadySkill(hero, 'E', 0.25)) {
    const towerThreatIds = new Set<EntityId>(
      nearbyEnemies.filter((e) => isThreateningStructure(e, allyStructures)).map((e) => e.id),
    );
    const corridor = findBestLineCorridor(
      hero.pos,
      nearbyEnemies,
      LANTERNKEEPER_E_RANGE,
      LANTERNKEEPER_E_HALF_WIDTH,
      towerThreatIds,
      (hits, priorityHits) => hits >= 3 || priorityHits > 0,
    );
    if (corridor) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'E', targetPos: corridor.targetPos };
    }
  }

  return null;
}

/**
 * 织路师（经纬司阵）920 码独立跨路 R「天枢驰援阵」决策：
 * 遍历全部候选聚团按真实落阵半径（240 + u.radius）与交战/压塔价值评分，
 * 避免北侧刚刷兵潮遮蔽星坛/边塔救急，也防止开波未接战时 0 友军/0 塔吃增益提前空大；
 * 同时严格跳过休眠巨兽并遵守夜隙唤潮者栓绳（y >= frontLaneTowerY - 260）。
 */
function decideWayweaverCrossLaneR(
  ctx: SimContext,
  hero: UnitState,
  world: SimWorldView,
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  if (!getReadySkill(hero, 'R', 0.15)) {
    return null;
  }
  const rawCandidates = getLivingHostilesInRadius(ctx, hero.pos, WAYWEAVER_R_RANGE, hero.team);
  if (rawCandidates.length === 0) {
    return null;
  }
  const candidates: UnitState[] = [];
  for (let i = 0; i < rawCandidates.length; i += 1) {
    const e = rawCandidates[i]!;
    const chInfo = activeChannelerZones.get(e.id);
    if (chInfo?.label === '唤潮裂隙') {
      const eTower = e.lane ? getFrontTowerForLane(allyTowers, e.lane) : null;
      if (eTower && e.pos.y < eTower.pos.y - 260) {
        continue;
      }
    }
    candidates.push(e);
  }
  if (candidates.length === 0) {
    return null;
  }

  const alliedHeroesAndTowers = world.units.filter(
    (u) =>
      u.alive &&
      u.hp > 0 &&
      u.team === hero.team &&
      (u.kind === 'hero' || u.kind === 'tower'),
  );
  const anchors = selectClusterAnchors(hero.pos, candidates, MAX_CLUSTER_ANCHORS);
  const selfEngageReach = Math.max(hero.attackRange, 265) + 35;

  let bestScore = -1;
  let bestDist = Infinity;
  let bestAnchorId = Infinity;
  let bestTarget: Vec2 | null = null;

  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i]!;
    if (dist(hero.pos, anchor.pos) > WAYWEAVER_R_RANGE) {
      continue;
    }

    let anchorCount = 0;
    let sumX = 0;
    let sumY = 0;
    for (let j = 0; j < candidates.length; j += 1) {
      const other = candidates[j]!;
      if (dist(anchor.pos, other.pos) <= WAYWEAVER_R_RADIUS + safeUnitRadius(other)) {
        anchorCount += 1;
        sumX += other.pos.x;
        sumY += other.pos.y;
      }
    }
    if (anchorCount === 0) {
      continue;
    }

    const centroid: Vec2 = { x: sumX / anchorCount, y: sumY / anchorCount };
    const clampedCenter = clampPointToRange(hero.pos, centroid, WAYWEAVER_R_RANGE);
    let clampedCount = 0;
    for (let j = 0; j < candidates.length; j += 1) {
      const other = candidates[j]!;
      if (dist(clampedCenter, other.pos) <= WAYWEAVER_R_RADIUS + safeUnitRadius(other)) {
        clampedCount += 1;
      }
    }
    const center = clampedCount >= anchorCount ? clampedCenter : { x: anchor.pos.x, y: anchor.pos.y };

    let hitCount = 0;
    let hasUncontrolledEnemy = false;
    let hasHighPriorityEnemy = false;
    let threatensStructure = false;
    let engagedNearSelf = false;
    for (let j = 0; j < candidates.length; j += 1) {
      const e = candidates[j]!;
      if (dist(center, e.pos) > WAYWEAVER_R_RADIUS + safeUnitRadius(e)) {
        continue;
      }
      hitCount += 1;
      if (!isAlreadyControlled(e, ['stun', 'root'])) {
        hasUncontrolledEnemy = true;
      }
      if (
        e.kind === 'boss' ||
        e.kind === 'beast' ||
        e.minionArchetype === 'elite' ||
        activeChannelerIds.has(e.id)
      ) {
        hasHighPriorityEnemy = true;
      }
      if (isThreateningStructure(e, allyStructures)) {
        threatensStructure = true;
      }
      if (dist(hero.pos, e.pos) <= selfEngageReach) {
        engagedNearSelf = true;
      }
    }

    let buffedOtherCount = 0;
    let buffedSelf = false;
    for (let j = 0; j < alliedHeroesAndTowers.length; j += 1) {
      const u = alliedHeroesAndTowers[j]!;
      if (dist(center, u.pos) <= WAYWEAVER_R_RADIUS + safeUnitRadius(u)) {
        if (u.id === hero.id) {
          buffedSelf = true;
        } else {
          buffedOtherCount += 1;
        }
      }
    }

    const hasValidAllySupport =
      buffedOtherCount > 0 || (buffedSelf && (threatensStructure || engagedNearSelf));
    const isValid =
      hasUncontrolledEnemy &&
      ((hasValidAllySupport && (hasHighPriorityEnemy || hitCount >= 3)) ||
        (threatensStructure && hitCount >= 4));
    if (!isValid) {
      continue;
    }

    const score =
      (threatensStructure ? 1000 : 0) +
      (hasHighPriorityEnemy ? 400 : 0) +
      (buffedOtherCount > 0 ? 200 : 0) +
      hitCount * 40 +
      buffedOtherCount * 30;
    const centerDist = dist(hero.pos, center);
    if (
      score > bestScore ||
      (score === bestScore &&
        (centerDist < bestDist || (centerDist === bestDist && anchor.id < bestAnchorId)))
    ) {
      bestScore = score;
      bestDist = centerDist;
      bestAnchorId = anchor.id;
      bestTarget = center;
    }
  }

  if (bestTarget) {
    return {
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'R',
      targetPos: bestTarget,
    };
  }
  return null;
}

/**
 * 织路师（经纬司阵）随从技能决策：
 * 1. R「天枢驰援阵」：920 码跨路/团战高价值控场与友军/防塔攻速赋能；
 * 2. E「折纬牵引」：按真实 460×130 矩形廊道枚举最高覆盖方向，对高威压塔/聚团敌军法线聚束减速；
 * 3. Q「经纬缚阵」：命中 >=2 敌军触发 180 码友军/小兵攻速移速反哺，或精准定身首领/精英；
 * 4. W「巡路策旗」：在交火敌群/防塔处插下 5s 阵旗（>=2 敌或精准瞄准飞蝠/攻城/盾兵/首领）。
 */
function decideWayweaverSkill(
  ctx: SimContext,
  hero: UnitState,
  world: SimWorldView,
  nearbyEnemies: readonly UnitState[],
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): SimCommand | null {
  const rCmd = decideWayweaverCrossLaneR(
    ctx,
    hero,
    world,
    allyTowers,
    allyStructures,
    activeChannelerIds,
    activeChannelerZones,
  );
  if (rCmd) {
    return rCmd;
  }

  // 2. E 折纬牵引：按真实 460×130 矩形廊道（isUnitInWayweaverECorridor）选择最高覆盖方向
  if (getReadySkill(hero, 'E', 0.2)) {
    const eAnchors = selectClusterAnchors(hero.pos, nearbyEnemies, MAX_CLUSTER_ANCHORS);
    let bestHits = 0;
    let bestThreatHits = 0;
    let bestDist = Infinity;
    let bestId = Infinity;
    let bestPos: Vec2 | null = null;

    for (let i = 0; i < eAnchors.length; i += 1) {
      const anchor = eAnchors[i]!;
      const d = dist(hero.pos, anchor.pos);
      if (d > WAYWEAVER_E_RANGE || d <= 1e-6) {
        continue;
      }
      const dir: Vec2 = {
        x: (anchor.pos.x - hero.pos.x) / d,
        y: (anchor.pos.y - hero.pos.y) / d,
      };
      let hits = 0;
      let threatHits = 0;
      for (let j = 0; j < nearbyEnemies.length; j += 1) {
        const other = nearbyEnemies[j]!;
        if (isUnitInWayweaverECorridor(hero.pos, dir, other.pos, safeUnitRadius(other)).inside) {
          hits += 1;
          if (isThreateningStructure(other, allyStructures)) {
            threatHits += 1;
          }
        }
      }
      if (
        hits > bestHits ||
        (hits === bestHits &&
          (threatHits > bestThreatHits ||
            (threatHits === bestThreatHits &&
              (d < bestDist || (d === bestDist && anchor.id < bestId)))))
      ) {
        bestHits = hits;
        bestThreatHits = threatHits;
        bestDist = d;
        bestId = anchor.id;
        bestPos = { x: anchor.pos.x, y: anchor.pos.y };
      }
    }
    if (bestPos && (bestHits >= 3 || (bestHits >= 2 && bestThreatHits > 0))) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'E', targetPos: bestPos };
    }
  }

  // 3. Q 经纬缚阵：优先控 >=2 敌军触发 180 码友兵/友军攻速移速反哺，单高优目标时严格瞄准首领/精英（计入 0.35s 延迟防叠控）
  if (getReadySkill(hero, 'Q', 0.2)) {
    const wayweaverQGuard = WAYWEAVER_Q_DELAY_TICKS + CC_OVERLAP_GUARD_TICKS;
    const qCluster = findBestClusterCenter(
      hero.pos,
      nearbyEnemies,
      WAYWEAVER_Q_RANGE,
      WAYWEAVER_Q_RADIUS,
    );
    let effectiveQCluster =
      qCluster &&
      qCluster.count >= 2 &&
      hasAnyUncontrolledInCircle(
        qCluster.center,
        WAYWEAVER_Q_RADIUS,
        nearbyEnemies,
        ['stun', 'root'],
        true,
        wayweaverQGuard,
      )
        ? qCluster
        : null;
    if (!effectiveQCluster) {
      const qUncontrolled = nearbyEnemies.filter(
        (e) => !isAlreadyControlled(e, ['stun', 'root'], wayweaverQGuard),
      );
      if (qUncontrolled.length >= 2) {
        const fallbackQ = findBestClusterCenter(
          hero.pos,
          qUncontrolled,
          WAYWEAVER_Q_RANGE,
          WAYWEAVER_Q_RADIUS,
        );
        if (fallbackQ && fallbackQ.count >= 2) {
          effectiveQCluster = fallbackQ;
        }
      }
    }
    if (effectiveQCluster) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: effectiveQCluster.center };
    }
    const majors = nearbyEnemies.filter(
      (e) =>
        (e.kind === 'boss' || e.kind === 'beast' || e.minionArchetype === 'elite') &&
        !isAlreadyControlled(e, ['stun', 'root'], wayweaverQGuard) &&
        dist(hero.pos, e.pos) <= WAYWEAVER_Q_RANGE + WAYWEAVER_Q_RADIUS + safeUnitRadius(e),
    );
    if (majors.length > 0) {
      const majorCluster = findBestClusterCenter(
        hero.pos,
        majors,
        WAYWEAVER_Q_RANGE,
        WAYWEAVER_Q_RADIUS,
        true,
      );
      if (majorCluster) {
        return { type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: majorCluster.center };
      }
      let edgeMajor: UnitState | null = null;
      let edgeTier = Infinity;
      let edgeDist = Infinity;
      for (let i = 0; i < majors.length; i += 1) {
        const m = majors[i]!;
        const tier = m.kind === 'boss' || m.kind === 'beast' ? 0 : 1;
        const d = dist(hero.pos, m.pos);
        if (
          edgeMajor === null ||
          tier < edgeTier ||
          (tier === edgeTier && (d < edgeDist || (d === edgeDist && m.id < edgeMajor.id)))
        ) {
          edgeMajor = m;
          edgeTier = tier;
          edgeDist = d;
        }
      }
      if (edgeMajor) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'Q',
          targetPos: clampPointToRange(hero.pos, edgeMajor.pos, WAYWEAVER_Q_RANGE),
        };
      }
    }
  }

  // 4. W 巡路策旗：>=2 敌落旗，单高优目标时严格瞄准空袭/重甲/首领
  if (getReadySkill(hero, 'W', 0.2)) {
    const wCluster = findBestClusterCenter(
      hero.pos,
      nearbyEnemies,
      WAYWEAVER_W_RANGE,
      WAYWEAVER_W_RADIUS,
    );
    if (wCluster && wCluster.count >= 2) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'W', targetPos: wCluster.center };
    }
    const heavyOrAir = nearbyEnemies.filter(
      (e) =>
        (e.flying ||
          e.minionArchetype === 'flying' ||
          e.minionArchetype === 'siege' ||
          e.minionArchetype === 'shield' ||
          e.kind === 'boss') &&
        dist(hero.pos, e.pos) <= WAYWEAVER_W_RANGE + WAYWEAVER_W_RADIUS + safeUnitRadius(e),
    );
    if (heavyOrAir.length > 0) {
      const priorityCluster = findBestClusterCenter(
        hero.pos,
        heavyOrAir,
        WAYWEAVER_W_RANGE,
        WAYWEAVER_W_RADIUS,
        true,
      );
      if (priorityCluster) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'W',
          targetPos: priorityCluster.center,
        };
      }
      let edgeHeavy: UnitState | null = null;
      let edgeTier = Infinity;
      let edgeDist = Infinity;
      for (let i = 0; i < heavyOrAir.length; i += 1) {
        const t = heavyOrAir[i]!;
        const tier = t.kind === 'boss' ? 0 : t.flying || t.minionArchetype === 'flying' ? 1 : 2;
        const d = dist(hero.pos, t.pos);
        if (
          edgeHeavy === null ||
          tier < edgeTier ||
          (tier === edgeTier && (d < edgeDist || (d === edgeDist && t.id < edgeHeavy.id)))
        ) {
          edgeHeavy = t;
          edgeTier = tier;
          edgeDist = d;
        }
      }
      if (edgeHeavy) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'W',
          targetPos: clampPointToRange(hero.pos, edgeHeavy.pos, WAYWEAVER_W_RANGE),
        };
      }
    }
  }

  return null;
}

function decideTidebreakerRSkill(
  hero: UnitState,
  hpRatio: number,
  rCandidates: readonly UnitState[],
): SimCommand | null {
  if (rCandidates.length === 0 || !getReadySkill(hero, 'R', 0.15)) {
    return null;
  }
  let shieldedBoss: UnitState | null = null;
  let shieldedBossDist = Infinity;
  for (let i = 0; i < rCandidates.length; i += 1) {
    const e = rCandidates[i]!;
    if ((e.kind !== 'boss' && e.kind !== 'beast') || e.shield <= 0) {
      continue;
    }
    const d = dist(hero.pos, e.pos);
    if (
      d <= 580 &&
      (shieldedBoss === null ||
        d < shieldedBossDist ||
        (d === shieldedBossDist && e.id < shieldedBoss.id))
    ) {
      shieldedBoss = e;
      shieldedBossDist = d;
    }
  }
  if (shieldedBoss) {
    return {
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'R',
      targetPos: { x: shieldedBoss.pos.x, y: shieldedBoss.pos.y },
    };
  }
  if (hpRatio <= 0.72) {
    // 沿 620×165 直线通道评分，确保触发大招的盾兵/精英/首领严格处于弹道走廊内，避免圆形聚团偏射空大
    const baseAnchors = selectClusterAnchors(hero.pos, rCandidates, MAX_CLUSTER_ANCHORS);
    const anchorSeen = new Set<EntityId>(baseAnchors.map((u) => u.id));
    const rAnchors: UnitState[] = [...baseAnchors];
    for (let i = 0; i < rCandidates.length; i += 1) {
      const e = rCandidates[i]!;
      if (
        !anchorSeen.has(e.id) &&
        (e.minionArchetype === 'shield' || isEliteOrBoss(e)) &&
        dist(hero.pos, e.pos) <= 580
      ) {
        anchorSeen.add(e.id);
        rAnchors.push(e);
      }
    }
    let bestRTarget: UnitState | null = null;
    let bestRScore = 0;
    let bestRHighValueHits = 0;
    let bestRHits = 0;
    let bestRDist = Infinity;
    for (let i = 0; i < rAnchors.length; i += 1) {
      const candidate = rAnchors[i]!;
      const d = dist(hero.pos, candidate.pos);
      if (d > 580) continue;
      const aimDir = normalize(candidate.pos.x - hero.pos.x, candidate.pos.y - hero.pos.y);
      if (aimDir.x === 0 && aimDir.y === 0) continue;
      let hits = 0;
      let highValueHits = 0;
      for (let j = 0; j < rCandidates.length; j += 1) {
        const other = rCandidates[j]!;
        const rx = other.pos.x - hero.pos.x;
        const ry = other.pos.y - hero.pos.y;
        const along = rx * aimDir.x + ry * aimDir.y;
        const perp = Math.abs(rx * -aimDir.y + ry * aimDir.x);
        if (
          along >= 0 &&
          along <= TIDEBREAKER_R_LINE_RANGE &&
          perp <= TIDEBREAKER_R_LINE_HALF_WIDTH + other.radius
        ) {
          hits += 1;
          if (other.minionArchetype === 'shield' || isEliteOrBoss(other)) {
            highValueHits += 1;
          }
        }
      }
      if (highValueHits < 1 && hits < 3) continue;
      const score = highValueHits * 3 + hits;
      const isBetter =
        bestRTarget === null ||
        score > bestRScore ||
        (score === bestRScore &&
          (highValueHits > bestRHighValueHits ||
            (highValueHits === bestRHighValueHits &&
              (hits > bestRHits ||
                (hits === bestRHits &&
                  (d < bestRDist || (d === bestRDist && candidate.id < bestRTarget.id)))))));
      if (isBetter) {
        bestRTarget = candidate;
        bestRScore = score;
        bestRHighValueHits = highValueHits;
        bestRHits = hits;
        bestRDist = d;
      }
    }
    if (bestRTarget) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetPos: { x: bestRTarget.pos.x, y: bestRTarget.pos.y },
      };
    }
  }
  return null;
}

/**
 * 断潮客随从技能决策：严守低血增伤与破盾纵列策略，绝不满血空大，并放行免费二段 Q2。
 */
function decideTidebreakerSkill(
  hero: UnitState,
  hpRatio: number,
  primaryTarget: UnitState,
  nearbyEnemies: readonly UnitState[],
  rCandidates: readonly UnitState[],
  tidebreakerQ2Ready: boolean,
): SimCommand | null {
  // 1. R 沧海一断：半血左右（<=72%）面对盾兵/精英/首领或 >=3 敌纵列时施放，或直面举盾首领/巨兽时立即破盾（其余场景绝不满血空大）
  const rCmd = decideTidebreakerRSkill(hero, hpRatio, rCandidates);
  if (rCmd) {
    return rCmd;
  }

  // 2. W 饮潮架势：血量 <66% 且 200 码内有 >=2 敌或首领/巨兽近身交战时开启减伤反震回血
  if (getReadySkill(hero, 'W', 0.2) && hpRatio < 0.66) {
    let closeCount = 0;
    let closeMajor = false;
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const e = nearbyEnemies[i]!;
      if (dist(hero.pos, e.pos) <= 200) {
        closeCount += 1;
        if (e.kind === 'boss' || e.kind === 'beast') {
          closeMajor = true;
        }
      }
    }
    if (closeCount >= 2 || closeMajor) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'W' };
    }
  }

  // 3. E 断流锁刃：优先拉精英/攻城车/首领/巨兽（确定性按优先级+最近距离+ID 择优，完整对齐 380+r 锁链射程），其次直线命中 >=2 敌减速清线
  if (getReadySkill(hero, 'E', 0.2)) {
    let pullPriority: UnitState | null = null;
    let pullTier = Infinity;
    let pullDist = Infinity;
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const e = nearbyEnemies[i]!;
      const tier =
        e.kind === 'boss' || e.kind === 'beast'
          ? 0
          : e.minionArchetype === 'elite'
            ? 1
            : e.minionArchetype === 'siege'
              ? 2
              : 99;
      if (tier >= 99) continue;
      const d = dist(hero.pos, e.pos);
      if (d > TIDEBREAKER_E_RANGE + safeUnitRadius(e)) continue;
      if (
        pullPriority === null ||
        tier < pullTier ||
        (tier === pullTier && (d < pullDist || (d === pullDist && e.id < pullPriority.id)))
      ) {
        pullPriority = e;
        pullTier = tier;
        pullDist = d;
      }
    }
    if (pullPriority) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'E',
        targetPos: { x: pullPriority.pos.x, y: pullPriority.pos.y },
      };
    }

    const eAnchors = selectClusterAnchors(hero.pos, nearbyEnemies, MAX_CLUSTER_ANCHORS);
    let bestLineTarget: UnitState | null = null;
    let bestLineHits = 0;
    let bestLineDist = Infinity;
    for (let i = 0; i < eAnchors.length; i += 1) {
      const candidate = eAnchors[i]!;
      const d = dist(hero.pos, candidate.pos);
      if (d > TIDEBREAKER_E_RANGE + safeUnitRadius(candidate)) continue;
      const aimDir = normalize(candidate.pos.x - hero.pos.x, candidate.pos.y - hero.pos.y);
      if (aimDir.x === 0 && aimDir.y === 0) continue;
      const endPos: Vec2 = {
        x: hero.pos.x + aimDir.x * TIDEBREAKER_E_RANGE,
        y: hero.pos.y + aimDir.y * TIDEBREAKER_E_RANGE,
      };
      let hits = 0;
      for (let j = 0; j < nearbyEnemies.length; j += 1) {
        const other = nearbyEnemies[j]!;
        if (
          distancePointToSegment(other.pos, hero.pos, endPos) <=
          TIDEBREAKER_E_HALF_WIDTH + safeUnitRadius(other)
        ) {
          hits += 1;
        }
      }
      if (
        hits >= 2 &&
        (hits > bestLineHits ||
          (hits === bestLineHits &&
            (d < bestLineDist ||
              (d === bestLineDist && bestLineTarget !== null && candidate.id < bestLineTarget.id))))
      ) {
        bestLineTarget = candidate;
        bestLineHits = hits;
        bestLineDist = d;
      }
    }
    if (bestLineTarget) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'E',
        targetPos: { x: bestLineTarget.pos.x, y: bestLineTarget.pos.y },
      };
    }
  }

  // 4. Q 踏浪斩 / 二段回潮斩：处于 Q2 免费窗口时 0 蓝且无视定身，145 码内有敌即挥出；非 Q2 严守留蓝与定身拦截，主目标超距时回退最近可斩敌人
  if (!hasActiveStatus(hero, 'silence')) {
    if (tidebreakerQ2Ready) {
      let q2LowTarget: UnitState | null = null;
      let q2LowDist = Infinity;
      let q2NearTarget: UnitState | null = null;
      let q2NearDist = Infinity;
      for (let i = 0; i < nearbyEnemies.length; i += 1) {
        const e = nearbyEnemies[i]!;
        const d = dist(hero.pos, e.pos);
        if (d > TIDEBREAKER_Q2_RADIUS) continue;
        if (e.hp / Math.max(1, e.maxHp) < 0.35) {
          if (
            q2LowTarget === null ||
            d < q2LowDist ||
            (d === q2LowDist && e.id < q2LowTarget.id)
          ) {
            q2LowTarget = e;
            q2LowDist = d;
          }
        }
        if (
          q2NearTarget === null ||
          d < q2NearDist ||
          (d === q2NearDist && e.id < q2NearTarget.id)
        ) {
          q2NearTarget = e;
          q2NearDist = d;
        }
      }
      const q2Target = q2LowTarget ?? q2NearTarget;
      if (q2Target) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'Q',
          targetPos: { x: q2Target.pos.x, y: q2Target.pos.y },
        };
      }
    } else if (getReadySkill(hero, 'Q', 0.15)) {
      let q1Target: UnitState | null = null;
      if (dist(hero.pos, primaryTarget.pos) <= TIDEBREAKER_Q_DASH_DISTANCE + safeUnitRadius(primaryTarget)) {
        q1Target = primaryTarget;
      } else {
        let bestDashTarget: UnitState | null = null;
        let bestDashDist = Infinity;
        for (let i = 0; i < nearbyEnemies.length; i += 1) {
          const e = nearbyEnemies[i]!;
          const d = dist(hero.pos, e.pos);
          if (d <= TIDEBREAKER_Q_DASH_DISTANCE + safeUnitRadius(e)) {
            if (
              bestDashTarget === null ||
              d < bestDashDist ||
              (d === bestDashDist && e.id < bestDashTarget.id)
            ) {
              bestDashTarget = e;
              bestDashDist = d;
            }
          }
        }
        if (bestDashTarget) {
          q1Target = bestDashTarget;
        } else if (
          dist(hero.pos, primaryTarget.pos) <=
          TIDEBREAKER_Q_DASH_DISTANCE + TIDEBREAKER_Q_END_RADIUS + safeUnitRadius(primaryTarget)
        ) {
          q1Target = primaryTarget;
        }
      }
      if (q1Target) {
        return {
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'Q',
          targetPos: { x: q1Target.pos.x, y: q1Target.pos.y },
        };
      }
    }
  }

  return null;
}

/**
 * 夜燕随从技能决策：E 专断自爆/治疗与残血分裂精英裂解，R/W/Q 优先收割已沉默分裂精英与残血目标。
 */
function hasActiveUnsilencedSplitterForHero(
  hero: UnitState,
  world: SimWorldView,
  lane: LaneId,
): boolean {
  for (let i = 0; i < world.units.length; i += 1) {
    const u = world.units[i]!;
    if (
      u.alive &&
      u.hp > 0 &&
      u.team !== hero.team &&
      u.eliteAffix === 'splitter' &&
      !hasActiveStatus(u, 'silence') &&
      (u.lane === lane || dist(hero.pos, u.pos) <= 650)
    ) {
      return true;
    }
  }
  return false;
}

function decideNightswallowSkill(
  ctx: SimContext,
  hero: UnitState,
  world: SimWorldView,
  lane: LaneId,
  hpRatio: number,
  primaryTarget: UnitState,
  nearbyEnemies: readonly UnitState[],
  activeChannelerIds: ReadonlySet<EntityId>,
): SimCommand | null {
  const silencedSplitters = nearbyEnemies.filter(
    (e) => e.eliteAffix === 'splitter' && hasActiveStatus(e, 'silence'),
  );
  const pickSilencedSplitterInRange = (
    maxRange: number,
    includeUnitRadius = false,
  ): UnitState | undefined => {
    let best: UnitState | undefined;
    let bestRatio = Infinity;
    let bestDist = Infinity;
    for (let i = 0; i < silencedSplitters.length; i += 1) {
      const e = silencedSplitters[i]!;
      const d = dist(hero.pos, e.pos);
      const reach = includeUnitRadius ? maxRange + safeUnitRadius(e) : maxRange;
      if (d > reach) continue;
      const ratio = e.hp / Math.max(1, e.maxHp);
      if (
        best === undefined ||
        ratio < bestRatio - 1e-6 ||
        (Math.abs(ratio - bestRatio) <= 1e-6 && (d < bestDist || (d === bestDist && e.id < best.id)))
      ) {
        best = e;
        bestRatio = ratio;
        bestDist = d;
      }
    }
    return best;
  };
  // 高优打断（分裂精英/自爆兵）不留法力底线，避免 80~105 蓝时被 15% 保留线卡住错过沉默窗口
  const eInterruptReady = getReadySkill(hero, 'E', 0) !== null;
  const eReady = getReadySkill(hero, 'E', 0.15) !== null;

  // 本路或 650 码内是否存在任何未沉默分裂精英（不限血线，避免提前挥霍 E 导致斩杀窗冷却）
  const hasActiveUnsilencedSplitter = hasActiveUnsilencedSplitterForHero(hero, world, lane);

  // 1. E 暗羽幕：180 码内存在 <=34% 血未沉默分裂精英、自爆兵或正在读条的蚀塔使/唤潮者时立刻沉默打断（不留法力底线）；
  // 场上有未沉默分裂精英时常规保命仍严格留手，仅 <18% 濒死交 E 保命
  if (eInterruptReady) {
    const hasLowHpSplitter = nearbyEnemies.some(
      (e) =>
        e.eliteAffix === 'splitter' &&
        !hasActiveStatus(e, 'silence') &&
        e.hp / Math.max(1, e.maxHp) <= 0.34 &&
        dist(hero.pos, e.pos) <= 180 + e.radius,
    );
    // 自爆体阵亡引爆仅沉默可阻断（眩晕无法抑制死亡自爆），故只要未沉默即立刻交 E
    const hasBomberInE = nearbyEnemies.some(
      (e) =>
        e.minionArchetype === 'bomber' &&
        !hasActiveStatus(e, 'silence') &&
        dist(hero.pos, e.pos) <= 180 + e.radius,
    );
    const hasChannelerInE = nearbyEnemies.some(
      (e) =>
        activeChannelerIds.has(e.id) &&
        !isChannelAlreadyInterrupted(ctx, e) &&
        dist(hero.pos, e.pos) <= 180 + safeUnitRadius(e),
    );
    if (hasLowHpSplitter || hasBomberInE || hasChannelerInE) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'E' };
    }
  }
  if (eReady) {
    // 常规幽烛祭司可即时沉默；夜潮蚀塔使/夜隙唤潮者复用 healer 原型但从不回血，留待其读条时再由 hasChannelerInE 精准打断
    const hasHealerInE =
      !hasActiveUnsilencedSplitter &&
      nearbyEnemies.some(
        (e) =>
          e.minionArchetype === 'healer' &&
          !isChannelerSpecialUnit(e) &&
          !hasActiveStatus(e, 'silence') &&
          !isAlreadyControlled(e, ['stun']) &&
          dist(hero.pos, e.pos) <= 180 + e.radius,
      );
    const crowdedThreshold = hasActiveUnsilencedSplitter ? 0.18 : 0.65;
    const crowdedLowHp =
      hpRatio < crowdedThreshold &&
      nearbyEnemies.filter((e) => dist(hero.pos, e.pos) <= 180).length >= 2;
    if (hasHealerInE || crowdedLowHp) {
      return { type: 'cast_skill', heroId: hero.id, slot: 'E' };
    }
  }

  const isUnsilencedBomber = (u: UnitState): boolean =>
    u.minionArchetype === 'bomber' && !hasActiveStatus(u, 'silence');

  // 若 E 就绪且 360 码内有 <=42% 血未沉默分裂精英，或贴近友方防御塔/烽火台/英雄的未沉默自爆体，
  // 暂缓 Q 远距抢杀，避免在沉默触发前直接引爆/裂解伤及核心目标（空旷处孤立自爆体仍允许安全远距 Q 清除）
  const holdBurstForSplitterSilence = (u: UnitState): boolean =>
    eInterruptReady &&
    u.eliteAffix === 'splitter' &&
    !hasActiveStatus(u, 'silence') &&
    u.hp / Math.max(1, u.maxHp) <= 0.42;

  const holdBurstForBomberSilence = (u: UnitState): boolean =>
    eInterruptReady &&
    isUnsilencedBomber(u) &&
    world.units.some(
      (ally) =>
        ally.alive &&
        ally.hp > 0 &&
        ally.team === hero.team &&
        (ally.kind === 'tower' || ally.kind === 'beacon' || ally.kind === 'hero') &&
        dist(u.pos, ally.pos) <= BOMBER_EXPLODE_RADIUS_GUARD + safeUnitRadius(ally),
    );

  const shouldHoldBurstForSilence = (u: UnitState): boolean =>
    holdBurstForSplitterSilence(u) || holdBurstForBomberSilence(u);

  // 2. R 孤燕绝影：锁定 380 码内高价值残血目标（已沉默分裂精英最优先，严禁对未沉默自爆体 R 贴脸斩杀引爆）
  if (getReadySkill(hero, 'R', 0.1)) {
    const rooted = hasActiveStatus(hero, 'root');
    const rCandidates = nearbyEnemies.filter((e) => {
      if (holdBurstForSplitterSilence(e) || isUnsilencedBomber(e)) return false;
      const d = dist(hero.pos, e.pos);
      if (d > 380 + e.radius) return false;
      if (rooted && d > hero.attackRange + e.radius) return false;
      const ratio = e.hp / Math.max(1, e.maxHp);
      const isPriority =
        isEliteOrBoss(e) ||
        e.minionArchetype === 'healer' ||
        e.minionArchetype === 'bomber';
      return activeChannelerIds.has(e.id) || (isPriority && ratio <= 0.72) || ratio <= 0.5;
    });
    if (rCandidates.length > 0) {
      rCandidates.sort((a, b) => {
        const aSilSplit = a.eliteAffix === 'splitter' && hasActiveStatus(a, 'silence') ? 0 : 1;
        const bSilSplit = b.eliteAffix === 'splitter' && hasActiveStatus(b, 'silence') ? 0 : 1;
        if (aSilSplit !== bSilSplit) return aSilSplit - bSilSplit;
        const aChanneler = activeChannelerIds.has(a.id) ? 0 : 1;
        const bChanneler = activeChannelerIds.has(b.id) ? 0 : 1;
        if (aChanneler !== bChanneler) return aChanneler - bChanneler;
        return a.hp / Math.max(1, a.maxHp) - b.hp / Math.max(1, b.maxHp) || a.id - b.id;
      });
      const target = rCandidates[0]!;
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'R',
        targetId: target.id,
        targetPos: { x: target.pos.x, y: target.pos.y },
      };
    }
  }

  // 3. W 掠影步：优先切入打断读条敌人/收割已沉默分裂精英或 <55% 血最低血线目标刷重置，或健康血量切后排祭司/弓手；
  //    严禁在目标为未沉默「黯火自爆体」时主动 W 贴脸引爆自残（已沉默自爆体方可安全切入）
  if (getReadySkill(hero, 'W', 0.2)) {
    let channelerInW: UnitState | undefined;
    let channelerWDist = Infinity;
    let resetTarget: UnitState | undefined;
    let resetRatio = Infinity;
    let resetDist = Infinity;
    let backlineTarget: UnitState | undefined;
    let backlineTier = Infinity;
    let backlineDist = Infinity;

    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const e = nearbyEnemies[i]!;
      const d = dist(hero.pos, e.pos);
      if (d > NIGHTSWALLOW_W_RANGE + safeUnitRadius(e)) continue;

      if (activeChannelerIds.has(e.id)) {
        if (
          channelerInW === undefined ||
          d < channelerWDist ||
          (d === channelerWDist && e.id < channelerInW.id)
        ) {
          channelerInW = e;
          channelerWDist = d;
        }
      }

      const ratio = e.hp / Math.max(1, e.maxHp);
      if (!holdBurstForSplitterSilence(e) && !isUnsilencedBomber(e) && ratio <= 0.55) {
        if (
          resetTarget === undefined ||
          ratio < resetRatio - 1e-6 ||
          (Math.abs(ratio - resetRatio) <= 1e-6 &&
            (d < resetDist || (d === resetDist && e.id < resetTarget.id)))
        ) {
          resetTarget = e;
          resetRatio = ratio;
          resetDist = d;
        }
      }

      if (hpRatio >= 0.55 && !isUnsilencedBomber(e)) {
        const tier =
          e.minionArchetype === 'healer'
            ? 0
            : e.minionArchetype === 'bomber' && hasActiveStatus(e, 'silence')
              ? 1
              : e.minionArchetype === 'ranged'
                ? 2
                : 99;
        if (
          tier < 99 &&
          (backlineTarget === undefined ||
            tier < backlineTier ||
            (tier === backlineTier &&
              (d < backlineDist || (d === backlineDist && e.id < backlineTarget.id))))
        ) {
          backlineTarget = e;
          backlineTier = tier;
          backlineDist = d;
        }
      }
    }

    const silencedSplitterInW = pickSilencedSplitterInRange(NIGHTSWALLOW_W_RANGE, true);
    const wTarget = channelerInW ?? silencedSplitterInW ?? resetTarget ?? backlineTarget;
    if (wTarget) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'W',
        targetId: wTarget.id,
        targetPos: { x: wTarget.pos.x, y: wTarget.pos.y },
      };
    }
  }

  // 4. Q 双燕穿云：优先补刀已沉默分裂精英，其次 360 码内主目标或最近可命中敌军（超 360 码但在交汇外缘内时截断到 360 码落点）
  if (getReadySkill(hero, 'Q', 0.2)) {
    let qTarget: UnitState | undefined = pickSilencedSplitterInRange(NIGHTSWALLOW_Q_RANGE);
    if (
      !qTarget &&
      !shouldHoldBurstForSilence(primaryTarget) &&
      dist(hero.pos, primaryTarget.pos) <= NIGHTSWALLOW_Q_RANGE
    ) {
      qTarget = primaryTarget;
    }
    if (!qTarget) {
      let bestDirect: UnitState | undefined;
      let bestDirectDist = Infinity;
      let bestEdge: UnitState | undefined;
      let bestEdgeDist = Infinity;
      for (let i = 0; i < nearbyEnemies.length; i += 1) {
        const e = nearbyEnemies[i]!;
        if (shouldHoldBurstForSilence(e)) continue;
        const d = dist(hero.pos, e.pos);
        if (d <= NIGHTSWALLOW_Q_RANGE) {
          if (
            bestDirect === undefined ||
            d < bestDirectDist ||
            (d === bestDirectDist && e.id < bestDirect.id)
          ) {
            bestDirect = e;
            bestDirectDist = d;
          }
        } else if (d <= NIGHTSWALLOW_Q_RANGE + NIGHTSWALLOW_Q_CONVERGE_RADIUS + safeUnitRadius(e)) {
          if (
            bestEdge === undefined ||
            d < bestEdgeDist ||
            (d === bestEdgeDist && e.id < bestEdge.id)
          ) {
            bestEdge = e;
            bestEdgeDist = d;
          }
        }
      }
      qTarget = bestDirect ?? bestEdge;
    }
    if (qTarget) {
      return {
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: clampPointToRange(hero.pos, qTarget.pos, NIGHTSWALLOW_Q_RANGE),
      };
    }
  }

  return null;
}

function decideGenericSkill(
  hero: UnitState,
  world: SimWorldView,
  primaryTarget: UnitState,
  nearbyEnemies: readonly UnitState[],
): SimCommand | null {
  if (!isCanonicalHeroId(hero.heroId)) {
    return null;
  }
  const def = getHeroDefinition(hero.heroId);
  const slotOrder: readonly SkillSlot[] =
    def.role === 'support' ? ['R', 'W', 'E', 'Q'] : ['R', 'E', 'Q', 'W'];
  const targetDist = dist(hero.pos, primaryTarget.pos);
  const hasHighThreat = nearbyEnemies.length >= 2 || nearbyEnemies.some(isEliteOrBoss);

  for (let i = 0; i < slotOrder.length; i += 1) {
    const slot = slotOrder[i];
    const skill = getReadySkill(hero, slot, GENERIC_MANA_RESERVE_RATIO);
    if (!skill) {
      continue;
    }

    if (slot === 'R' && !hasHighThreat) {
      continue;
    }

    switch (skill.targetType) {
      case 'ally_or_tower': {
        const ally = findSupportAllyOrTowerTarget(
          hero,
          world,
          skill.range,
          (unit) => unit.hp < unit.maxHp * 0.85,
        );
        if (ally) {
          return {
            type: 'cast_skill',
            heroId: hero.id,
            slot,
            targetId: ally.id,
            targetPos: { x: ally.pos.x, y: ally.pos.y },
          };
        }
        break;
      }

      case 'self': {
        const selfRange = skill.range > 0 ? skill.range : (skill.radius ?? 220);
        if (targetDist <= selfRange || (slot === 'R' && skill.range === 0 && hasHighThreat)) {
          return { type: 'cast_skill', heroId: hero.id, slot };
        }
        break;
      }

      case 'enemy_unit': {
        if (targetDist <= skill.range) {
          return {
            type: 'cast_skill',
            heroId: hero.id,
            slot,
            targetId: primaryTarget.id,
            targetPos: { x: primaryTarget.pos.x, y: primaryTarget.pos.y },
          };
        }
        break;
      }

      case 'point':
      case 'direction': {
        if (targetDist <= skill.range) {
          return {
            type: 'cast_skill',
            heroId: hero.id,
            slot,
            targetPos: { x: primaryTarget.pos.x, y: primaryTarget.pos.y },
          };
        }
        break;
      }
    }
  }

  return null;
}

function getFrontTowerForLane(
  allyTowers: readonly UnitState[],
  lane: LaneId,
): UnitState | null {
  let front: UnitState | null = null;
  for (let i = 0; i < allyTowers.length; i += 1) {
    const t = allyTowers[i]!;
    if (
      t.lane === lane &&
      (front === null || t.pos.y < front.pos.y || (t.pos.y === front.pos.y && t.id < front.id))
    ) {
      front = t;
    }
  }
  return front;
}

function hasLanePushThreat(
  world: SimWorldView,
  heroTeam: Team,
  lane: LaneId,
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): boolean {
  if (world.activeLanes.length <= 1) {
    return false;
  }
  const frontTower = getFrontTowerForLane(allyTowers, lane);
  if (!frontTower) {
    return false;
  }
  const minDefendY = frontTower.pos.y - THREE_LANE_TOWER_ENGAGE_AHEAD;
  const laneStructures = allyStructures.filter((s) => s.kind === 'beacon' || s.lane === lane);
  return world.units.some(
    (enemy) =>
      enemy.alive &&
      enemy.hp > 0 &&
      enemy.team !== heroTeam &&
      !isDormantNeutralBeast(enemy) &&
      enemy.lane === lane &&
      (enemy.pos.y >= minDefendY ||
        isThreateningStructure(enemy, laneStructures) ||
        activeChannelerZones.get(enemy.id)?.label === SPIRE_HEX_CHANNEL_LABEL),
  );
}

function hasTwinAltarWingPushThreat(
  world: SimWorldView,
  heroTeam: Team,
  lane: LaneId,
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  beaconPos: Vec2,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): boolean {
  if (hasLanePushThreat(world, heroTeam, lane, allyTowers, allyStructures, activeChannelerZones)) {
    return true;
  }
  if (getFrontTowerForLane(allyTowers, lane) !== null) {
    return false;
  }
  // 本翼 3 塔尽失时，进入烽火台视野推进带（y >= beaconPos.y - VISION_RADIUS）或攻袭烽火台的本路敌军视为直逼烽火台的高危推进威胁
  const laneStructures = allyStructures.filter((s) => s.kind === 'beacon' || s.lane === lane);
  return world.units.some(
    (enemy) =>
      enemy.alive &&
      enemy.hp > 0 &&
      enemy.team !== heroTeam &&
      !isDormantNeutralBeast(enemy) &&
      enemy.lane === lane &&
      (enemy.pos.y >= beaconPos.y - VISION_RADIUS || isThreateningStructure(enemy, laneStructures)),
  );
}

function isTwinAltarWingStrictlyIdle(
  world: SimWorldView,
  heroTeam: Team,
  lane: LaneId,
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  beacon: UnitState | undefined,
  beaconPos: Vec2,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): boolean {
  if (hasLanePushThreat(world, heroTeam, lane, allyTowers, allyStructures, activeChannelerZones)) {
    return false;
  }
  const frontTower = getFrontTowerForLane(allyTowers, lane);
  const laneAnchor = computeDefenseAnchor(world, lane, allyTowers, beacon);
  const laneStructures = allyStructures.filter((s) => s.kind === 'beacon' || s.lane === lane);
  for (let i = 0; i < world.units.length; i += 1) {
    const enemy = world.units[i]!;
    if (
      !enemy.alive ||
      enemy.hp <= 0 ||
      enemy.team === heroTeam ||
      enemy.lane !== lane ||
      isDormantNeutralBeast(enemy)
    ) {
      continue;
    }
    if (
      isThreateningStructure(enemy, laneStructures) ||
      dist(enemy.pos, laneAnchor) <= TWIN_ALTAR_WING_GUARD_RADIUS ||
      (frontTower !== null && dist(enemy.pos, frontTower.pos) <= TWIN_ALTAR_WING_GUARD_RADIUS) ||
      (frontTower === null && enemy.pos.y >= beaconPos.y - VISION_RADIUS)
    ) {
      return false;
    }
  }
  return true;
}

function isEligibleTwinAltarCompanion(
  ctx: SimContext,
  unit: UnitState,
  heroTeam: Team,
): boolean {
  if (
    !unit.alive ||
    unit.hp <= 0 ||
    unit.team !== heroTeam ||
    unit.kind !== 'hero' ||
    unit.isPlayer
  ) {
    return false;
  }
  if (hasActiveStatus(unit, 'stun') || hasActiveHostileTaunter(ctx, unit)) {
    return false;
  }
  const ratio = unit.maxHp > 0 ? unit.hp / unit.maxHp : 1;
  return ratio >= RETREAT_HP_RATIO;
}

function isDesignatedTwinAltarResponder(
  ctx: SimContext,
  world: SimWorldView,
  hero: UnitState,
  heroLane: LaneId,
  heroStrictlyIdle: boolean,
  targetPos: Vec2,
  requireStrictlyIdle: boolean,
  allyTowers: readonly UnitState[],
  allyStructures: readonly UnitState[],
  beacon: UnitState | undefined,
  beaconPos: Vec2,
  activeChannelerZones: ReadonlyMap<EntityId, ActiveChannelerZoneInfo>,
): boolean {
  if (requireStrictlyIdle && !heroStrictlyIdle) {
    return false;
  }
  const myDist = dist(hero.pos, targetPos);
  for (let i = 0; i < world.units.length; i += 1) {
    const other = world.units[i]!;
    if (other.id === hero.id || !isEligibleTwinAltarCompanion(ctx, other, hero.team)) {
      continue;
    }
    const otherLane = resolveCompanionLane(world, other);
    const otherIdle =
      otherLane === heroLane
        ? heroStrictlyIdle
        : isTwinAltarWingStrictlyIdle(
            world,
            hero.team,
            otherLane,
            allyTowers,
            allyStructures,
            beacon,
            beaconPos,
            activeChannelerZones,
          );
    if (requireStrictlyIdle) {
      if (!otherIdle) {
        continue;
      }
      const otherDist = dist(other.pos, targetPos);
      if (otherDist < myDist - 1e-3 || (Math.abs(otherDist - myDist) <= 1e-3 && other.id < hero.id)) {
        return false;
      }
    } else {
      const otherThreatened =
        otherLane === heroLane
          ? false
          : hasTwinAltarWingPushThreat(
              world,
              hero.team,
              otherLane,
              allyTowers,
              allyStructures,
              beaconPos,
              activeChannelerZones,
            );
      if (otherThreatened) {
        continue;
      }
      if (otherIdle && !heroStrictlyIdle) {
        return false;
      }
      if (!otherIdle && heroStrictlyIdle) {
        continue;
      }
      const otherDist = dist(other.pos, targetPos);
      if (otherDist < myDist - 1e-3 || (Math.abs(otherDist - myDist) <= 1e-3 && other.id < hero.id)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * 第一版确定性随从英雄 AI 决策入口。
 * 仅处理存活非玩家英雄；完全无随机与无可变外部状态，保证同种子回放 100% 一致。
 */
export function decideCompanionCommands(
  ctx: SimContext,
  hero: UnitState,
  options?: CompanionAiOptions,
): SimCommand[] {
  // 1. 早退条件：仅处理存活随从；眩晕或被有效嘲讽时返回空数组，不与 SimWorld 嘲讽位移冲突
  if (hero.kind !== 'hero' || hero.isPlayer || !hero.alive || hero.hp <= 0) {
    return [];
  }
  if (hasActiveStatus(hero, 'stun') || hasActiveHostileTaunter(ctx, hero)) {
    return [];
  }

  const world = ctx.world;
  const lane = resolveCompanionLane(world, hero);
  const isTwinAltar = world.activeLanes.length === 2 && !world.activeLanes.includes('mid');
  const beacon = findAllyBeacon(ctx, world, hero.team);
  const beaconPos: Vec2 = beacon
    ? beacon.pos
    : { x: world.mapWidth * 0.5, y: world.mapHeight - 180 };

  const allyTowers: UnitState[] = [];
  const allyStructures: UnitState[] = [];
  for (let i = 0; i < world.units.length; i += 1) {
    const unit = world.units[i];
    if (!unit.alive || unit.hp <= 0 || unit.team !== hero.team) {
      continue;
    }
    if (unit.kind === 'tower') {
      allyTowers.push(unit);
      allyStructures.push(unit);
    } else if (unit.kind === 'beacon') {
      allyStructures.push(unit);
    }
  }

  // 2.5 灯语者全局救急 R：仅在战斗波次（phase === 'wave'）且全图任一存活友方英雄 <35% 血并正处于真实交战/灼烧/危险区威胁时立即开 R。
  // 注意：不可早退只返回 cast_skill（否则 SimWorld 不会登记 companionHookControlledTick，默认随从 AI 会接管 1 帧移动方向），
  // 改为记录最高优先级全局技能指令并走正常撤退/守锚/风筝走位流程，保证该帧稳定附带 move 指令。
  let urgentGlobalSkillCmd: SimCommand | null = null;
  if (hero.heroId === 'lanternkeeper' && getReadySkill(hero, 'R')) {
    const criticalAllyHero = world.units.some(
      (u) =>
        u.alive &&
        u.team === hero.team &&
        u.kind === 'hero' &&
        u.hp / Math.max(1, u.maxHp) < 0.35 &&
        isAllyHeroInActiveDanger(u, world),
    );
    if (criticalAllyHero) {
      urgentGlobalSkillCmd = { type: 'cast_skill', heroId: hero.id, slot: 'R' };
    }
  }

  const activeChannelerZones = getActiveChannelerZones(world, hero.team);
  const activeChannelerIds: ReadonlySet<EntityId> = new Set(activeChannelerZones.keys());
  const anchorPos = computeDefenseAnchor(world, lane, allyTowers, beacon);
  const rawNearbyEnemies = getLivingHostilesInRadius(ctx, hero.pos, VISION_RADIUS, hero.team);
  // 仅当三路/双翼模式且本路尚有存活防御塔时启用守塔栓绳：
  // 正常迎击外塔前方 THREE_LANE_TOWER_ENGAGE_AHEAD 内的推进敌军；
  // 对正在咏唱「蚀塔咏唱」直袭本路外塔的夜潮蚀塔使立即放行打断（y >= 260），
  // 对正在咏唱「唤潮裂隙」的夜隙唤潮者在踏入 260px 交战区后立即放行打断；
  // 若塔前无推进敌军、但有敌军在友军前哨带 (y >= 260) 滞留拉锯（|vel.y| < 35，如波尾残余攻城车/远程兵），主动前压清剿绝不发呆！
  const frontLaneTower = getFrontTowerForLane(allyTowers, lane);
  const hasLivingLaneTower = frontLaneTower !== null;
  const frontLaneTowerY = frontLaneTower ? frontLaneTower.pos.y : Infinity;
  const applyThreeLaneLeash = world.activeLanes.length > 1 && hasLivingLaneTower;
  const ownLaneStructures = applyThreeLaneLeash
    ? allyStructures.filter((s) => s.kind === 'beacon' || s.lane === lane)
    : allyStructures;
  const minDefendY = applyThreeLaneLeash
    ? frontLaneTowerY - THREE_LANE_TOWER_ENGAGE_AHEAD
    : -Infinity;

  // 三路/双翼守线纪律：本路尚有推进/攻塔/咏唱「蚀塔咏唱」或已逼近外塔 260px 内的来袭兵线时严守本路，绝不抛塔空跑邻路；
  // 仅当本路当前确无临近来敌时，才允许支援距本路锚点 <=460px 静凸区内的邻路攻塔敌军（杜绝边界往返绕圈与左↔右跨翼换路）。
  const hasOwnLanePushThreat =
    applyThreeLaneLeash &&
    hasLanePushThreat(world, hero.team, lane, allyTowers, allyStructures, activeChannelerZones);
  const hasImminentOwnLaneWave =
    applyThreeLaneLeash &&
    world.units.some(
      (enemy) =>
        enemy.alive &&
        enemy.hp > 0 &&
        enemy.team !== hero.team &&
        !isDormantNeutralBeast(enemy) &&
        enemy.lane === lane &&
        enemy.pos.y >= frontLaneTowerY - THREE_LANE_IMMINENT_WAVE_AHEAD,
    );
  const canHelpAdjacentLane =
    applyThreeLaneLeash && !hasOwnLanePushThreat && !hasImminentOwnLaneWave;

  // 双翼星坛（twin_altar）中轴夺坛兵双向协同状态：
  // 1) 外塔期绝不因中轴夺坛兵弃塔；星坛未激活或己方已占坛时不派发常规星坛协防；
  // 2) 中立星坛常规期需本翼严格空闲，失守高危（control <= -25）时放宽为本翼无推塔威胁，仍仅派确定性选出的单侧最近随从驰援；
  // 3) 夺坛兵南冲越过星坛（y >= 960）且本翼无推进威胁时提前拦截（深入内场 y >= 1060 时任意无威胁随从回援）。
  let isOwnWingStrictlyIdle = false;
  let hasOwnTwinAltarWingThreat = hasOwnLanePushThreat;
  let shouldSkipAltarAssist = false;
  let primaryAltarRaider: UnitState | null = null;
  let primarySurgingRaider: UnitState | null = null;
  let isDesignatedAltarResponder = false;
  let isDesignatedSurgeResponder = false;
  if (isTwinAltar) {
    const altar = world.altar;
    const altarPos = altar?.pos ?? TWIN_ALTAR_SPEC.pos;
    shouldSkipAltarAssist =
      altar !== undefined && (!altar.active || altar.owner === 'ally');
    const isAltarUrgent = Boolean(
      altar?.active &&
        altar.owner === 'neutral' &&
        altar.control <= TWIN_ALTAR_URGENT_CONTROL_THRESHOLD,
    );
    hasOwnTwinAltarWingThreat = hasTwinAltarWingPushThreat(
      world,
      hero.team,
      lane,
      allyTowers,
      allyStructures,
      beaconPos,
      activeChannelerZones,
    );
    isOwnWingStrictlyIdle = isTwinAltarWingStrictlyIdle(
      world,
      hero.team,
      lane,
      allyTowers,
      allyStructures,
      beacon,
      beaconPos,
      activeChannelerZones,
    );
    for (let i = 0; i < world.units.length; i += 1) {
      const u = world.units[i]!;
      if (!isTwinAltarRaider(u, hero.team)) {
        continue;
      }
      if (u.pos.y >= TWIN_ALTAR_SURGE_INTERCEPT_Y) {
        if (
          primarySurgingRaider === null ||
          u.pos.y > primarySurgingRaider.pos.y ||
          (u.pos.y === primarySurgingRaider.pos.y && u.id < primarySurgingRaider.id)
        ) {
          primarySurgingRaider = u;
        }
      }
      if (isInTwinAltarAssistZone(u.pos)) {
        if (
          primaryAltarRaider === null ||
          u.pos.y > primaryAltarRaider.pos.y ||
          (u.pos.y === primaryAltarRaider.pos.y &&
            (dist(u.pos, altarPos) < dist(primaryAltarRaider.pos, altarPos) ||
              (dist(u.pos, altarPos) === dist(primaryAltarRaider.pos, altarPos) &&
                u.id < primaryAltarRaider.id)))
        ) {
          primaryAltarRaider = u;
        }
      }
    }
    if (!shouldSkipAltarAssist && primaryAltarRaider !== null) {
      const requireStrictlyIdleForAltar = !isAltarUrgent;
      const canConsiderAltarAssist = requireStrictlyIdleForAltar
        ? isOwnWingStrictlyIdle
        : !hasOwnTwinAltarWingThreat;
      if (canConsiderAltarAssist) {
        isDesignatedAltarResponder = isDesignatedTwinAltarResponder(
          ctx,
          world,
          hero,
          lane,
          isOwnWingStrictlyIdle,
          primaryAltarRaider.pos,
          requireStrictlyIdleForAltar,
          allyTowers,
          allyStructures,
          beacon,
          beaconPos,
          activeChannelerZones,
        );
      }
    }
    if (!hasOwnTwinAltarWingThreat && primarySurgingRaider !== null) {
      isDesignatedSurgeResponder = isDesignatedTwinAltarResponder(
        ctx,
        world,
        hero,
        lane,
        isOwnWingStrictlyIdle,
        primarySurgingRaider.pos,
        false,
        allyTowers,
        allyStructures,
        beacon,
        beaconPos,
        activeChannelerZones,
      );
    }
  }

  const canInterceptSurgingRaider = (enemy: UnitState): boolean =>
    isTwinAltar &&
    !hasOwnTwinAltarWingThreat &&
    isTwinAltarRaider(enemy, hero.team) &&
    (enemy.pos.y >= TWIN_ALTAR_DEEP_SURGE_Y ||
      (enemy.pos.y >= TWIN_ALTAR_SURGE_INTERCEPT_Y && isDesignatedSurgeResponder));

  const canAssistAltarRaider = (enemy: UnitState): boolean =>
    isTwinAltar &&
    isDesignatedAltarResponder &&
    isTwinAltarRaider(enemy, hero.team) &&
    isInTwinAltarAssistZone(enemy.pos);

  const matchesThreeLaneLeash = (enemy: UnitState): boolean => {
    const isCenterRaider = isTwinAltar && isTwinAltarRaider(enemy, hero.team);
    if (
      (beacon !== undefined && dist(enemy.pos, beacon.pos) <= BEACON_EMERGENCY_RADIUS) ||
      isThreateningStructure(enemy, ownLaneStructures)
    ) {
      return true;
    }
    if (
      dist(hero.pos, enemy.pos) <= THREE_LANE_SELF_DEFENSE_RADIUS &&
      !(
        isCenterRaider &&
        (shouldSkipAltarAssist || !isOwnWingStrictlyIdle) &&
        !isDesignatedAltarResponder &&
        !canInterceptSurgingRaider(enemy)
      )
    ) {
      return true;
    }
    if (isCenterRaider) {
      return canInterceptSurgingRaider(enemy) || canAssistAltarRaider(enemy);
    }
    const isOwnLaneEnemy =
      enemy.lane === lane || (enemy.lane == null && enemy.kind === 'beast');
    if (isOwnLaneEnemy && enemy.pos.y >= minDefendY) {
      return true;
    }
    if (
      canHelpAdjacentLane &&
      !(lane === 'left' && enemy.lane === 'right') &&
      !(lane === 'right' && enemy.lane === 'left') &&
      dist(enemy.pos, anchorPos) <= VISION_RADIUS &&
      (isThreateningStructure(enemy, allyStructures) || enemy.pos.y >= minDefendY)
    ) {
      return true;
    }
    const channelInfo = activeChannelerZones.get(enemy.id);
    if (!channelInfo || enemy.pos.y < THREE_LANE_STALLED_MIN_Y) {
      return false;
    }
    // 严守本路职责：仅放行本路读条怪或已贴近 260px 内（如内城合流区）的活跃读条怪，防止边路随从跨林区抛塔追邻路
    const inOwnLaneOrClose =
      enemy.lane === lane || dist(hero.pos, enemy.pos) <= RIFT_CALLER_LEASH_ENGAGE_DIST;
    if (!inOwnLaneOrClose) {
      return false;
    }
    if (channelInfo.label === SPIRE_HEX_CHANNEL_LABEL) {
      return true;
    }
    // 夜隙唤潮者首轮在敌方裂隙边缘 y≈319 读条（距 y=585 随从 265.6px），保留 260px 守塔栓绳避免远程随从越区秒断首波召唤机制（对齐 riftCaller.test.ts）；
    // 一旦推进至随从或外塔 260px 内立即放行打断
    return (
      dist(hero.pos, enemy.pos) <= RIFT_CALLER_LEASH_ENGAGE_DIST ||
      enemy.pos.y >= frontLaneTowerY - RIFT_CALLER_LEASH_ENGAGE_DIST
    );
  };

  let nearbyEnemies = applyThreeLaneLeash
    ? rawNearbyEnemies.filter(matchesThreeLaneLeash)
    : rawNearbyEnemies;

  // 波尾滞留残敌兜底：塔前无敌军且本路全图仅余 <= 2 名滞留残兵（y >= 260 且 |vel.y| < 35）时，主动前压清剿绝不发呆拖波次；
  // 双翼星坛当两翼敌兵均已清空且中轴仅余 <= 2 名星坛区滞留夺坛兵时一并清剿收尾。
  if (applyThreeLaneLeash && nearbyEnemies.length === 0 && rawNearbyEnemies.length > 0) {
    let totalLaneEnemies = 0;
    let totalAllWingEnemies = 0;
    let totalCenterRaiders = 0;
    for (let i = 0; i < world.units.length; i += 1) {
      const u = world.units[i]!;
      if (u.alive && u.hp > 0 && u.team !== hero.team) {
        if (u.lane === lane) {
          totalLaneEnemies += 1;
        }
        if (isTwinAltar) {
          if (u.lane === 'left' || u.lane === 'right') {
            totalAllWingEnemies += 1;
          } else if (isTwinAltarRaider(u, hero.team)) {
            totalCenterRaiders += 1;
          }
        }
      }
    }
    if (totalLaneEnemies <= 2) {
      const hasHigherPriorityAltarDispatch =
        isTwinAltar &&
        ((primarySurgingRaider !== null && canInterceptSurgingRaider(primarySurgingRaider)) ||
          (isDesignatedAltarResponder && primaryAltarRaider !== null));
      const stalledLaneEnemies = hasHigherPriorityAltarDispatch
        ? []
        : rawNearbyEnemies.filter(
            (enemy) =>
              enemy.lane === lane &&
              enemy.pos.y >= THREE_LANE_STALLED_MIN_Y &&
              Math.abs(enemy.vel.y) < THREE_LANE_STALLED_MAX_VEL_Y,
          );
      if (stalledLaneEnemies.length > 0) {
        nearbyEnemies = stalledLaneEnemies;
      } else if (isTwinAltar && totalAllWingEnemies === 0 && totalCenterRaiders <= 2) {
        const stalledCenterRaiders = rawNearbyEnemies.filter(
          (enemy) =>
            isTwinAltarRaider(enemy, hero.team) &&
            isInTwinAltarAssistZone(enemy.pos) &&
            Math.abs(enemy.vel.y) < THREE_LANE_STALLED_MAX_VEL_Y,
        );
        if (stalledCenterRaiders.length > 0) {
          nearbyEnemies = stalledCenterRaiders;
        }
      }
    }
  }

  const getWindplumeRCandidates = (): readonly UnitState[] => {
    if (!getReadySkill(hero, 'R')) {
      return [];
    }
    const rawLongRange = getLivingHostilesInRadius(ctx, hero.pos, WINDPLUME_R_RANGE, hero.team);
    const filtered = applyThreeLaneLeash
      ? rawLongRange.filter(matchesThreeLaneLeash)
      : rawLongRange;
    if (nearbyEnemies.length === 0) {
      return filtered;
    }
    const seen = new Set<EntityId>(filtered.map((u) => u.id));
    const combined: UnitState[] = [...filtered];
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const e = nearbyEnemies[i]!;
      if (!seen.has(e.id)) {
        seen.add(e.id);
        combined.push(e);
      }
    }
    return combined;
  };

  const getTidebreakerRCandidates = (): readonly UnitState[] => {
    if (!getReadySkill(hero, 'R', 0.15)) {
      return [];
    }
    const rawLongRange = getLivingHostilesInRadius(
      ctx,
      hero.pos,
      TIDEBREAKER_R_LINE_RANGE,
      hero.team,
    );
    const filtered = applyThreeLaneLeash
      ? rawLongRange.filter(matchesThreeLaneLeash)
      : rawLongRange;
    if (nearbyEnemies.length === 0) {
      return filtered;
    }
    const seen = new Set<EntityId>(filtered.map((u) => u.id));
    const combined: UnitState[] = [...filtered];
    for (let i = 0; i < nearbyEnemies.length; i += 1) {
      const e = nearbyEnemies[i]!;
      if (!seen.has(e.id)) {
        seen.add(e.id);
        combined.push(e);
      }
    }
    return combined;
  };

  const nearestEnemy = findNearestUnit(hero.pos, nearbyEnemies);
  const nearestRawEnemy = findNearestUnit(hero.pos, rawNearbyEnemies);
  const hpRatio = hero.maxHp > 0 ? hero.hp / hero.maxHp : 1;

  // 3. 残血回撤保护（HP < 28%，以完整视野敌军为准防漏判近身威胁）
  const nightswallowFinishingSilencedSplitter =
    hero.heroId === 'nightswallow' &&
    hpRatio >= 0.16 &&
    hasActiveStatus(hero, 'damage_reduction') &&
    rawNearbyEnemies.some(
      (e) =>
        e.eliteAffix === 'splitter' &&
        hasActiveStatus(e, 'silence') &&
        e.hp / Math.max(1, e.maxHp) <= 0.36 &&
        dist(hero.pos, e.pos) <= 360,
    );
  if (hpRatio < RETREAT_HP_RATIO && !nightswallowFinishingSilencedSplitter) {
    // 夜燕特化反制：若 E 就绪（附 55% 减伤 + 30% 加速）且视野内（<=460 码）有 <=34% 血未沉默分裂精英、自身血量 >=16%，
    // 优先选中已在 180 码 E 范围内（或最近）的残血分裂精英交 E 沉默打断裂解，而非因数组顺序被远处目标卡住
    if (hero.heroId === 'nightswallow' && hpRatio >= 0.16 && getReadySkill(hero, 'E', 0) !== null) {
      const dyingSplitters = rawNearbyEnemies.filter(
        (e) =>
          e.eliteAffix === 'splitter' &&
          !hasActiveStatus(e, 'silence') &&
          e.hp / Math.max(1, e.maxHp) <= 0.34,
      );
      if (dyingSplitters.length > 0) {
        const dyingInERange = dyingSplitters.filter((e) => dist(hero.pos, e.pos) <= 180 + e.radius);
        const dyingSplitter =
          findNearestUnit(hero.pos, dyingInERange) ?? findNearestUnit(hero.pos, dyingSplitters);
        if (dyingSplitter) {
          const dSp = dist(hero.pos, dyingSplitter.pos);
          if (dSp <= 180 + dyingSplitter.radius) {
            const retreatDir = computeRetreatDirection(ctx, hero, beaconPos, nearestRawEnemy, world);
            return [
              { type: 'move', heroId: hero.id, dir: retreatDir },
              { type: 'cast_skill', heroId: hero.id, slot: 'E' },
            ];
          }
          return [
            {
              type: 'move',
              heroId: hero.id,
              dir: computeBeastSafeMoveDir(hero.pos, dyingSplitter.pos, world),
            },
          ];
        }
      }
    }

    const commands: SimCommand[] = [];
    // 滞回区间防 360px 边界往返抖动：<=360px 撤离，(360, 450] 原地安全回血不折返；
    // 仅当距最近敌军 >450px、锚点周围 360px 确无活敌、且回归路径上无敌军挡路时平滑归位至安全防守锚点
    const nearestRawDist = nearestRawEnemy ? dist(hero.pos, nearestRawEnemy.pos) : Infinity;
    const safeFromAllEnemies = nearestRawDist > RETREAT_SAFE_HOLD_RADIUS;
    const anchorSafe =
      nearestRawDist > RETREAT_ANCHOR_RETURN_RADIUS &&
      dist(hero.pos, anchorPos) > 140 &&
      getLivingHostilesInRadius(ctx, anchorPos, RETREAT_SAFE_HOLD_RADIUS, hero.team).length === 0 &&
      !world.units.some(
        (u) =>
          u.alive &&
          u.hp > 0 &&
          u.team !== hero.team &&
          !isDormantNeutralBeast(u) &&
          distancePointToSegment(u.pos, hero.pos, anchorPos) <= RETREAT_SAFE_HOLD_RADIUS,
      );
    const retreatDir = safeFromAllEnemies
      ? anchorSafe
        ? computeBeastSafeMoveDir(hero.pos, anchorPos, world)
        : zeroVec()
      : computeRetreatDirection(ctx, hero, beaconPos, nearestRawEnemy, world);
    commands.push({ type: 'move', heroId: hero.id, dir: retreatDir });

    if (urgentGlobalSkillCmd) {
      commands.push(urgentGlobalSkillCmd);
    } else if (rawNearbyEnemies.length > 0 && !safeFromAllEnemies) {
      if (hero.heroId === 'ironwall' && getReadySkill(hero, 'W')) {
        commands.push({ type: 'cast_skill', heroId: hero.id, slot: 'W' });
      } else if (hero.heroId === 'duskbell' && getReadySkill(hero, 'W')) {
        commands.push({ type: 'cast_skill', heroId: hero.id, slot: 'W' });
      } else if (hero.heroId === 'windplume' && getReadySkill(hero, 'W')) {
        const dashDir =
          retreatDir.x !== 0 || retreatDir.y !== 0
            ? retreatDir
            : nearestRawEnemy
              ? computeWindplumePeelDirection(hero.pos, nearestRawEnemy, beaconPos)
              : { x: 0, y: 1 };
        commands.push({
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'W',
          targetPos: {
            x: hero.pos.x + dashDir.x * WINDPLUME_W_DASH_DISTANCE,
            y: hero.pos.y + dashDir.y * WINDPLUME_W_DASH_DISTANCE,
          },
        });
      } else if (hero.heroId === 'lanternkeeper') {
        if (getReadySkill(hero, 'W')) {
          commands.push({
            type: 'cast_skill',
            heroId: hero.id,
            slot: 'W',
            targetId: hero.id,
            targetPos: { x: hero.pos.x, y: hero.pos.y },
          });
        } else if (getReadySkill(hero, 'Q')) {
          commands.push({
            type: 'cast_skill',
            heroId: hero.id,
            slot: 'Q',
            targetPos: { x: hero.pos.x, y: hero.pos.y },
          });
        }
      } else if (hero.heroId === 'tidebreaker' && getReadySkill(hero, 'W')) {
        commands.push({ type: 'cast_skill', heroId: hero.id, slot: 'W' });
      } else if (hero.heroId === 'wayweaver' && nearestRawEnemy && getReadySkill(hero, 'E')) {
        commands.push({
          type: 'cast_skill',
          heroId: hero.id,
          slot: 'E',
          targetPos: { x: nearestRawEnemy.pos.x, y: nearestRawEnemy.pos.y },
        });
      } else if (hero.heroId === 'nightswallow') {
        const hasActiveSplitter = hasActiveUnsilencedSplitterForHero(hero, world, lane);
        const closePursuer = nearestRawEnemy !== null && dist(hero.pos, nearestRawEnemy.pos) <= 220;
        // 濒死 (<16%) 或场上无未沉默分裂精英时交 E（55% 减伤+加速）保命；
        // 场上有未沉默分裂精英且血量 >=16% 时，优先用 W 瞬步拉扯（仅追兵 <=220px）以保留 E 给分裂打断
        const preferWEscapeToSaveE =
          hasActiveSplitter && hpRatio >= 0.16 && closePursuer && getReadySkill(hero, 'W') !== null;
        if (!preferWEscapeToSaveE && getReadySkill(hero, 'E') && (!hasActiveSplitter || hpRatio < 0.16)) {
          commands.push({ type: 'cast_skill', heroId: hero.id, slot: 'E' });
        } else if (closePursuer && getReadySkill(hero, 'W')) {
          const escapeDir =
            retreatDir.x !== 0 || retreatDir.y !== 0
              ? retreatDir
              : nearestRawEnemy
                ? computeWindplumePeelDirection(hero.pos, nearestRawEnemy, beaconPos)
                : { x: 0, y: 1 };
          commands.push({
            type: 'cast_skill',
            heroId: hero.id,
            slot: 'W',
            targetPos: {
              x: hero.pos.x + escapeDir.x * 320,
              y: hero.pos.y + escapeDir.y * 320,
            },
          });
        }
      }
    } else if (hero.heroId === 'lanternkeeper' && getReadySkill(hero, 'Q', 0)) {
      commands.push({
        type: 'cast_skill',
        heroId: hero.id,
        slot: 'Q',
        targetPos: { x: hero.pos.x, y: hero.pos.y },
      });
    }
    return commands;
  }

  // 4a. 守线范围内无敌军：先检查烽火台 360 码受袭、同路漏兵/双翼星坛中轴突破与空闲协防，再回归防守锚点驻守
  //     同时放行灯语者脱战/备战 Q 治疗、铁壁/暮钟/灯语者塔周视野盲区 W 护塔，及风翎/断潮客/织路师远距 R（始终伴随 move 指令防止默认 AI 接管）
  if (nearbyEnemies.length === 0 || !nearestEnemy) {
    const oocSkillCmd =
      urgentGlobalSkillCmd ??
      (hero.heroId === 'lanternkeeper'
        ? decideLanternkeeperOutOfCombatSkill(ctx, hero, world, activeChannelerZones)
        : world.phase !== 'wave'
          ? null
          : hero.heroId === 'windplume'
            ? decideWindplumeRSkill(hero, getWindplumeRCandidates(), activeChannelerIds)
            : hero.heroId === 'tidebreaker'
              ? decideTidebreakerRSkill(hero, hpRatio, getTidebreakerRCandidates())
              : hero.heroId === 'wayweaver'
                ? decideWayweaverCrossLaneR(
                    ctx,
                    hero,
                    world,
                    allyTowers,
                    allyStructures,
                    activeChannelerIds,
                    activeChannelerZones,
                  )
                : (hero.heroId === 'ironwall' || hero.heroId === 'duskbell') &&
                    getReadySkill(hero, 'W') !== null &&
                    hasThreatenedTowerInShareRadius(
                      ctx,
                      hero,
                      allyTowers,
                      hero.heroId === 'ironwall' ? IRONWALL_W_TOWER_RADIUS : DUSKBELL_W_RADIUS,
                      activeChannelerZones,
                    )
                  ? { type: 'cast_skill', heroId: hero.id, slot: 'W' }
                  : null);
    if (beacon) {
      const beaconThreats = getLivingHostilesInRadius(
        ctx,
        beacon.pos,
        BEACON_EMERGENCY_RADIUS,
        hero.team,
      );
      if (beaconThreats.length > 0) {
        const urgentThreat = findNearestUnit(beacon.pos, beaconThreats)!;
        const moveCmd: SimCommand = {
          type: 'move',
          heroId: hero.id,
          dir: computeBeastSafeMoveDir(hero.pos, urgentThreat.pos, world),
        };
        return oocSkillCmd ? [moveCmd, oocSkillCmd] : [moveCmd];
      }
    }
    // 同路漏兵检测：若有本路敌军已越过己方身位向内城塔/烽火台推进，立即回追拦截
    let leakedBackliner: UnitState | null = null;
    for (let i = 0; i < world.units.length; i += 1) {
      const u = world.units[i]!;
      if (
        u.alive &&
        u.hp > 0 &&
        u.team !== hero.team &&
        u.lane === lane &&
        u.pos.y > hero.pos.y + 80
      ) {
        if (
          !leakedBackliner ||
          u.pos.y > leakedBackliner.pos.y ||
          (u.pos.y === leakedBackliner.pos.y && u.id < leakedBackliner.id)
        ) {
          leakedBackliner = u;
        }
      }
    }
    if (!leakedBackliner && primarySurgingRaider && canInterceptSurgingRaider(primarySurgingRaider)) {
      leakedBackliner = primarySurgingRaider;
    }
    if (!leakedBackliner && isDesignatedAltarResponder && primaryAltarRaider) {
      leakedBackliner = primaryAltarRaider;
    }
    if (leakedBackliner) {
      const moveCmd: SimCommand = {
        type: 'move',
        heroId: hero.id,
        dir: computeBeastSafeMoveDir(hero.pos, leakedBackliner.pos, world),
      };
      return oocSkillCmd ? [moveCmd, oocSkillCmd] : [moveCmd];
    }
    const anchorMoveCmd: SimCommand =
      dist(hero.pos, anchorPos) <= ANCHOR_STOP_RADIUS
        ? { type: 'move', heroId: hero.id, dir: zeroVec() }
        : {
            type: 'move',
            heroId: hero.id,
            dir: computeBeastSafeMoveDir(hero.pos, anchorPos, world),
          };
    return oocSkillCmd ? [anchorMoveCmd, oocSkillCmd] : [anchorMoveCmd];
  }

  // 4b. 视野内有敌军：优先攻击活跃读条敌人与威胁我方防御塔/烽火台的敌兵，其次最近敌军
  const primaryTarget =
    selectPrimaryTarget(hero, nearbyEnemies, ownLaneStructures, activeChannelerIds) ?? nearestEnemy;
  const nearestDist = dist(hero.pos, nearestEnemy.pos);
  const targetDist = dist(hero.pos, primaryTarget.pos);
  const attackReach = effectiveAttackReach(hero, primaryTarget);
  const commands: SimCommand[] = [];

  if (hero.attackRange > RANGED_ATTACK_THRESHOLD) {
    // 远程/射手/法师/辅助风筝走位
    if (nearestDist < hero.attackRange * RANGED_KITE_RATIO) {
      const rawKiteDir = computeWindplumePeelDirection(hero.pos, nearestEnemy, beaconPos);
      const kiteDir = computeBeastSafeMoveDir(
        hero.pos,
        { x: hero.pos.x + rawKiteDir.x * 180, y: hero.pos.y + rawKiteDir.y * 180 },
        world,
      );
      commands.push({ type: 'move', heroId: hero.id, dir: kiteDir });
      const kiteAttackTarget =
        targetDist <= attackReach
          ? primaryTarget
          : nearestDist <= effectiveAttackReach(hero, nearestEnemy)
            ? nearestEnemy
            : null;
      if (kiteAttackTarget) {
        commands.push({
          type: 'basic_attack',
          heroId: hero.id,
          targetId: kiteAttackTarget.id,
          targetPos: { x: kiteAttackTarget.pos.x, y: kiteAttackTarget.pos.y },
        });
      }
    } else if (targetDist > hero.attackRange * RANGED_APPROACH_RATIO) {
      commands.push({
        type: 'move',
        heroId: hero.id,
        dir: computeBeastSafeMoveDir(hero.pos, primaryTarget.pos, world),
      });
      const approachAttackTarget =
        targetDist <= attackReach
          ? primaryTarget
          : nearestDist <= effectiveAttackReach(hero, nearestEnemy)
            ? nearestEnemy
            : null;
      if (approachAttackTarget) {
        commands.push({
          type: 'basic_attack',
          heroId: hero.id,
          targetId: approachAttackTarget.id,
          targetPos: { x: approachAttackTarget.pos.x, y: approachAttackTarget.pos.y },
        });
      }
    } else {
      commands.push({ type: 'move', heroId: hero.id, dir: zeroVec() });
      commands.push({
        type: 'basic_attack',
        heroId: hero.id,
        targetId: primaryTarget.id,
        targetPos: { x: primaryTarget.pos.x, y: primaryTarget.pos.y },
      });
    }
  } else {
    // 近战/坦克/战士/刺客贴身输出（前压远距主目标途中若近敌已进入普攻射程，顺手挥砍绝不空跑）
    const stopDist = Math.max(hero.radius + primaryTarget.radius + 8, hero.attackRange * MELEE_STOP_RATIO);
    if (targetDist > stopDist) {
      commands.push({
        type: 'move',
        heroId: hero.id,
        dir: computeBeastSafeMoveDir(hero.pos, primaryTarget.pos, world),
      });
    } else {
      commands.push({ type: 'move', heroId: hero.id, dir: zeroVec() });
    }
    const meleeAttackTarget =
      targetDist <= attackReach
        ? primaryTarget
        : nearestDist <= effectiveAttackReach(hero, nearestEnemy)
          ? nearestEnemy
          : null;
    if (meleeAttackTarget) {
      commands.push({
        type: 'basic_attack',
        heroId: hero.id,
        targetId: meleeAttackTarget.id,
        targetPos: { x: meleeAttackTarget.pos.x, y: meleeAttackTarget.pos.y },
      });
    }
  }

  // 5. 清晰克制的技能决策（单帧最多释放 1 个最高优先级技能）
  let skillCmd: SimCommand | null = urgentGlobalSkillCmd;
  if (!skillCmd) {
    if (hero.heroId === 'ironwall') {
      skillCmd = decideIronwallSkill(
        ctx,
        hero,
        hpRatio,
        nearbyEnemies,
        allyTowers,
        allyStructures,
        activeChannelerIds,
        activeChannelerZones,
      );
    } else if (hero.heroId === 'duskbell') {
      skillCmd = decideDuskbellSkill(
        ctx,
        hero,
        world,
        hpRatio,
        primaryTarget,
        nearbyEnemies,
        allyTowers,
        allyStructures,
        activeChannelerIds,
        activeChannelerZones,
      );
    } else if (hero.heroId === 'windplume') {
      skillCmd = decideWindplumeSkill(
        hero,
        primaryTarget,
        nearestEnemy,
        nearestDist,
        nearbyEnemies,
        getWindplumeRCandidates(),
        beaconPos,
        activeChannelerIds,
      );
    } else if (hero.heroId === 'starspark') {
      skillCmd = decideStarsparkSkill(ctx, hero, nearbyEnemies, allyStructures, activeChannelerZones);
    } else if (hero.heroId === 'lanternkeeper') {
      skillCmd = decideLanternkeeperSkill(
        ctx,
        hero,
        world,
        nearbyEnemies,
        allyStructures,
        activeChannelerZones,
      );
    } else if (hero.heroId === 'tidebreaker') {
      skillCmd = decideTidebreakerSkill(
        hero,
        hpRatio,
        primaryTarget,
        nearbyEnemies,
        getTidebreakerRCandidates(),
        options?.tidebreakerQ2Ready ?? false,
      );
    } else if (hero.heroId === 'nightswallow') {
      skillCmd = decideNightswallowSkill(
        ctx,
        hero,
        world,
        lane,
        hpRatio,
        primaryTarget,
        nearbyEnemies,
        activeChannelerIds,
      );
    } else if (hero.heroId === 'wayweaver') {
      skillCmd = decideWayweaverSkill(
        ctx,
        hero,
        world,
        nearbyEnemies,
        allyTowers,
        allyStructures,
        activeChannelerIds,
        activeChannelerZones,
      );
    } else {
      skillCmd = decideGenericSkill(hero, world, primaryTarget, nearbyEnemies);
    }
  }

  if (skillCmd) {
    commands.push(skillCmd);
  }

  return commands;
}
