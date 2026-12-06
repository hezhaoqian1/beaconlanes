import type Phaser from 'phaser';
import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type EntityId,
  type GamePhase,
  type HeroSilhouette,
  type LaneId,
  type MinionArchetype,
  type ProjectileState,
  type SimEvent,
  type SimWorldView,
  type SkillTargetType,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../sim/contracts.ts';
import {
  getBattlefieldMapConfig,
  TWIN_ALTAR_SPEC,
} from '../sim/lanes/map.ts';
import type { AstralAltarView } from '../sim/core/world.ts';
import { DOCTRINE_PARAMS, getDoctrineConfig } from '../sim/core/doctrine.ts';
import { isRiftCaller, isRiftWisp, isSpireHexer } from '../sim/lanes/units.ts';
import type { UpcomingWaveIntel } from '../sim/lanes/waves.ts';
import type { OnboardingWorldCue } from './onboardingGuide.ts';

const DOCTRINE_SOURCE_AMBUSH_HASTE: EntityId = -9105;
const DOCTRINE_SOURCE_GROVE_TOWER_HEAL: EntityId = -9107;
const STARSPARK_CHAIN_DETONATE_RADIUS = 140;
const MAX_STARBURN_CHAIN_RINGS_PER_FRAME = 6;
const CROWN_SHATTER_VULN_TICKS = 2 * SIM_TICK_RATE;
const RIFT_SPAWN_CHARGE_WINDOW_TICKS = 3 * SIM_TICK_RATE;
const TOWER_CRITICAL_HP_RATIO = 0.3;
const TOWER_SIEGE_RADIUS_SQ = 280 * 280;
const TOWER_SIEGE_HIT_WINDOW_TICKS = 3 * SIM_TICK_RATE;
const TOWER_SIGHTLINE_HOLD_TICKS = 18;
/**
 * 3 asymmetric fracture polylines `[outerAngle, midAngleOffset, innerAngleOffset]` kept strictly
 * inside the octagonal stone plinth inradius (`0.92 * cos(PI/8) ~= 0.85 * r`).
 */
const TOWER_CRACK_SPECS: ReadonlyArray<readonly [number, number, number]> = [
  [2.38, -0.18, 0.08],
  [0.68, 0.19, -0.09],
  [-0.58, -0.17, 0.09],
];

function isHighThreatHostile(unit: UnitState): boolean {
  if (unit.team === 'ally') {
    return false;
  }
  if (unit.kind === 'boss' || unit.kind === 'beast') {
    return true;
  }
  if (unit.kind !== 'minion') {
    return false;
  }
  return (
    isSpireHexer(unit) ||
    isRiftCaller(unit) ||
    unit.minionArchetype === 'siege' ||
    unit.minionArchetype === 'bomber' ||
    unit.minionArchetype === 'elite' ||
    unit.eliteAffix !== undefined
  );
}

function parseHexColor(hex: string, fallback: number): number {
  if (!/^#?[0-9a-fA-F]{6}$/.test(hex)) {
    return fallback;
  }
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  return Number.parseInt(clean, 16);
}

function hasActiveDoctrine(view: SimWorldView, id: BattlefieldDoctrineId): boolean {
  const active = view.doctrines?.active;
  if (!active || active.length === 0) {
    return false;
  }
  for (let i = 0; i < active.length; i++) {
    if (active[i] === id) {
      return true;
    }
  }
  return false;
}

export interface AimPreviewState {
  origin: Vec2;
  range: number;
  targetPos: Vec2;
  aoeRadius?: number;
  targetType?: SkillTargetType;
  corridorWidth?: number;
  color?: number;
  alpha?: number;
}

export type TowerWorkPreviewKind = 'repair' | 'rebuild' | 'inspect';

export interface TowerWorkPreview {
  readonly towerId: EntityId;
  readonly kind: TowerWorkPreviewKind;
  readonly healAmount?: number;
  readonly shieldGain?: number;
  readonly cost?: number;
  readonly affordable?: boolean;
}

export interface WindplumeRenderHint {
  readonly shotsUntilPiercing: number;
  readonly nextShotIsPiercing: boolean;
}

export interface WayweaverRenderHint {
  readonly attacksTowardShuttle: number;
  readonly attacksPerShuttle: number;
  readonly shuttleReady: boolean;
}

export interface HeroCadenceRenderHint {
  readonly stacks?: number;
  readonly maxStacks?: number;
  readonly armed?: boolean;
  readonly windowRatio?: number;
  readonly color?: number;
  readonly peakColor?: number;
}

export interface HeroRenderHints {
  readonly windplumeByUnitId?: ReadonlyMap<EntityId, WindplumeRenderHint>;
  readonly wayweaverByUnitId?: ReadonlyMap<EntityId, WayweaverRenderHint>;
  readonly starsparkBurnStacksByTarget?: ReadonlyMap<EntityId, number>;
  readonly cadenceByUnitId?: ReadonlyMap<EntityId, HeroCadenceRenderHint>;
  readonly playerFocusTargetId?: EntityId | null;
}

type TransientEffectKind = 'ring' | 'slash' | 'dash' | 'spark' | 'pillar';

interface TransientEffect {
  active: boolean;
  kind: TransientEffectKind;
  x: number;
  y: number;
  endX: number;
  endY: number;
  angle: number;
  startRadius: number;
  endRadius: number;
  color: number;
  age: number;
  duration: number;
}

interface FloatingTextItem {
  text: Phaser.GameObjects.Text;
  active: boolean;
  age: number;
  duration: number;
  startX: number;
  startY: number;
  driftX: number;
  riseY: number;
  baseScale: number;
  mergeTargetId: EntityId | null;
  mergeKind: 'damage' | null;
  accumulatedAmount: number;
  pendingText: string;
  pendingColor: string;
  dirty: boolean;
  urgent: boolean;
  needsInitialFlush: boolean;
  texCooldown: number;
}

interface TrackedDetonationZone {
  x: number;
  y: number;
  radius: number;
  color: number;
  isDangerToPlayer: boolean;
}

const TAU = Math.PI * 2;
const COLOR_NIGHT_SKY = 0x0b1024;
const COLOR_CAUSEWAY = 0x17203d;
const COLOR_CAUSEWAY_INNER = 0x1c284b;
const COLOR_CAUSEWAY_TRENCH = 0x0d1328;
const COLOR_BRASS_DARK = 0x80622d;
const COLOR_BRASS_BRIGHT = 0xc89a45;
const COLOR_AMBER_GOLD = 0xf2b84b;
const COLOR_WARM_IVORY = 0xfff3d1;
const COLOR_DANGER_RED = 0xff3b5c;
const COLOR_FOCUS_LOCK_IN_RANGE = 0xf5c451;
const COLOR_FOCUS_LOCK_OUT_OF_RANGE = 0x93c5fd;

const MAX_TRANSIENT_EFFECTS = 64;
const MAX_AMBIENT_SPARKS_PER_FRAME = 6;
const FLOATING_TEXT_POOL_SIZE = 28;
const MAX_FLOAT_TEXT_SPAWNS_PER_FRAME = 10;
const MAX_TEXT_UPLOADS_PER_FRAME = 6;
const MAX_NON_URGENT_TEXT_UPLOADS_PER_FRAME = 3;
const DAMAGE_MERGE_TEX_COOLDOWN_SEC = 0.14;
const ALL_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
const BREACH_LABEL_COUNT_REFRESH_SEC = 0.45;
const MINION_TEX_SIZE = 96;
const TOWER_TEX_SIZE = 160;
const TOWER_TEX_BASE_R = 46;
const TOWER_BODY_TEX_KEYS: readonly [string, string, string] = [
  'bl_ms_tower_lv1',
  'bl_ms_tower_lv2',
  'bl_ms_tower_lv3',
];
const DAMAGE_MERGE_WINDOW_SEC = 0.3;
const DAMAGE_MIN_SEP_X = 56;
const DAMAGE_MIN_SEP_Y = 22;
const CHAIN_CALLOUT_DEDUP_SEC = 0.25;
const CHAIN_CALLOUT_DEDUP_RADIUS_SQ = 140 * 140;
/**
 * Outward flank offsets `[lateralDist, verticalOffset]` anchored outside the local enemy pack's
 * left/right edge so AoE damage numbers form two crisp flanking columns with zero silhouette occlusion.
 */
const DAMAGE_FLANK_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [34, -2],
  [34, -24],
  [34, 20],
  [76, -12],
  [76, -34],
  [76, 10],
  [34, -46],
  [76, -56],
];
const CULL_PADDING = 160;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function sanitizeNonDangerColor(color: number): number {
  if (!Number.isFinite(color) || color < 0) {
    return COLOR_AMBER_GOLD;
  }
  const c = Math.floor(color) & 0xffffff;
  if (c === COLOR_DANGER_RED) {
    return COLOR_AMBER_GOLD;
  }
  const r = (c >> 16) & 0xff;
  const g = (c >> 8) & 0xff;
  const b = c & 0xff;
  if (r >= 180 && g <= 105 && b <= 115 && r - g >= 95 && r - b >= 85) {
    return COLOR_AMBER_GOLD;
  }
  return c;
}

function hashStep(state: number): number {
  let x = (state + 0x6d2b79f5) | 0;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}

const UNIT_CIRCLE_LUT = new Map<number, Float64Array>();
let POLY_VERTS_SCRATCH = new Float64Array(128);

function getUnitCircleLut(sides: number): Float64Array {
  let lut = UNIT_CIRCLE_LUT.get(sides);
  if (!lut) {
    lut = new Float64Array(sides * 2);
    for (let i = 0; i < sides; i++) {
      const a = (TAU * i) / sides;
      lut[i * 2] = Math.cos(a);
      lut[i * 2 + 1] = Math.sin(a);
    }
    UNIT_CIRCLE_LUT.set(sides, lut);
  }
  return lut;
}

function ensurePolyScratch(count: number): Float64Array {
  const needed = count * 2;
  if (POLY_VERTS_SCRATCH.length < needed) {
    POLY_VERTS_SCRATCH = new Float64Array(Math.max(needed, POLY_VERTS_SCRATCH.length * 2));
  }
  return POLY_VERTS_SCRATCH;
}

function drawRegularPolygon(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotation: number,
  fill: boolean,
  stroke: boolean,
): void {
  if (sides < 3 || (!fill && !stroke)) {
    return;
  }
  const lut = getUnitCircleLut(sides);
  const verts = ensurePolyScratch(sides);
  if (rotation === 0) {
    for (let i = 0; i < sides; i++) {
      const idx = i * 2;
      verts[idx] = cx + lut[idx] * radius;
      verts[idx + 1] = cy + lut[idx + 1] * radius;
    }
  } else {
    const rc = Math.cos(rotation);
    const rs = Math.sin(rotation);
    for (let i = 0; i < sides; i++) {
      const idx = i * 2;
      const ux = lut[idx];
      const uy = lut[idx + 1];
      verts[idx] = cx + (ux * rc - uy * rs) * radius;
      verts[idx + 1] = cy + (ux * rs + uy * rc) * radius;
    }
  }

  if (fill) {
    const x0 = verts[0];
    const y0 = verts[1];
    for (let i = 1; i < sides - 1; i++) {
      const idx = i * 2;
      g.fillTriangle(x0, y0, verts[idx], verts[idx + 1], verts[idx + 2], verts[idx + 3]);
    }
  }
  if (stroke) {
    g.beginPath();
    g.moveTo(verts[0], verts[1]);
    for (let i = 1; i < sides; i++) {
      const idx = i * 2;
      g.lineTo(verts[idx], verts[idx + 1]);
    }
    g.closePath();
    g.strokePath();
  }
}

function drawPolyEllipse(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  width: number,
  height: number,
  sides = 12,
  fill = true,
  stroke = false,
): void {
  if (sides < 3 || (!fill && !stroke)) {
    return;
  }
  const rx = width * 0.5;
  const ry = height * 0.5;
  const lut = getUnitCircleLut(sides);
  const verts = ensurePolyScratch(sides);
  for (let i = 0; i < sides; i++) {
    const idx = i * 2;
    verts[idx] = cx + lut[idx] * rx;
    verts[idx + 1] = cy + lut[idx + 1] * ry;
  }
  if (fill) {
    const x0 = verts[0];
    const y0 = verts[1];
    for (let i = 1; i < sides - 1; i++) {
      const idx = i * 2;
      g.fillTriangle(x0, y0, verts[idx], verts[idx + 1], verts[idx + 2], verts[idx + 3]);
    }
  }
  if (stroke) {
    g.beginPath();
    g.moveTo(verts[0], verts[1]);
    for (let i = 1; i < sides; i++) {
      const idx = i * 2;
      g.lineTo(verts[idx], verts[idx + 1]);
    }
    g.closePath();
    g.strokePath();
  }
}

function updateTextContentAndColor(
  textObj: Phaser.GameObjects.Text,
  nextText: string,
  nextColor: string,
): boolean {
  const colorChanged = textObj.style.color !== nextColor;
  const textChanged = textObj.text !== nextText;
  if (colorChanged && textChanged) {
    // Mutate style color directly before setText so Phaser rasterizes the offscreen canvas ONCE.
    textObj.style.color = nextColor;
    textObj.setText(nextText);
    return true;
  }
  if (colorChanged) {
    textObj.setColor(nextColor);
    return true;
  }
  if (textChanged) {
    textObj.setText(nextText);
    return true;
  }
  return false;
}

function drawArcPoly(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  sweepAngle: number,
  fullCircleSegments = 36,
): void {
  const absSweep = Math.abs(sweepAngle);
  if (absSweep < 0.008 || radius <= 0.1) {
    return;
  }
  const steps = Math.max(2, Math.ceil((absSweep / TAU) * fullCircleSegments));
  const stepAngle = sweepAngle / steps;
  const dc = Math.cos(stepAngle);
  const ds = Math.sin(stepAngle);
  let c = Math.cos(startAngle);
  let s = Math.sin(startAngle);
  g.beginPath();
  g.moveTo(cx + c * radius, cy + s * radius);
  for (let i = 1; i <= steps; i++) {
    const nc = c * dc - s * ds;
    const ns = s * dc + c * ds;
    c = nc;
    s = ns;
    g.lineTo(cx + c * radius, cy + s * radius);
  }
  g.strokePath();
}

export function drawDashedCircle(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  radius: number,
  segments: number,
  phaseOffset = 0,
  lineWidth = 1.6,
  color = COLOR_AMBER_GOLD,
  alpha = 1,
): void {
  if (
    !Number.isFinite(segments) ||
    segments <= 0 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(radius) ||
    radius <= 0.1 ||
    !Number.isFinite(phaseOffset) ||
    !Number.isFinite(lineWidth) ||
    !Number.isFinite(alpha) ||
    alpha <= 0
  ) {
    return;
  }
  const hw = Math.max(0.6, lineWidth * 0.5);
  const rIn = Math.max(0, radius - hw);
  const rOut = radius + hw;
  const step = TAU / segments;
  const dashAngle = step * 0.56;
  const stepCos = Math.cos(step);
  const stepSin = Math.sin(step);
  const dashCos = Math.cos(dashAngle);
  const dashSin = Math.sin(dashAngle);
  let c = Math.cos(phaseOffset);
  let s = Math.sin(phaseOffset);
  g.fillStyle(color, alpha);
  for (let i = 0; i < segments; i++) {
    const cEnd = c * dashCos - s * dashSin;
    const sEnd = s * dashCos + c * dashSin;
    const ix0 = cx + c * rIn;
    const iy0 = cy + s * rIn;
    const ox0 = cx + c * rOut;
    const oy0 = cy + s * rOut;
    const ox1 = cx + cEnd * rOut;
    const oy1 = cy + sEnd * rOut;
    const ix1 = cx + cEnd * rIn;
    const iy1 = cy + sEnd * rIn;
    g.fillTriangle(ix0, iy0, ox0, oy0, ox1, oy1);
    g.fillTriangle(ix0, iy0, ox1, oy1, ix1, iy1);
    const nc = c * stepCos - s * stepSin;
    const ns = s * stepCos + c * stepSin;
    c = nc;
    s = ns;
  }
}

function drawFourPointStar(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  rotation: number,
  fill: boolean,
  stroke: boolean,
): void {
  if (!fill && !stroke) {
    return;
  }
  const lut = getUnitCircleLut(8);
  const verts = ensurePolyScratch(8);
  const rc = Math.cos(rotation);
  const rs = Math.sin(rotation);
  for (let i = 0; i < 8; i++) {
    const r = (i & 1) === 0 ? outerR : innerR;
    const idx = i * 2;
    const ux = lut[idx];
    const uy = lut[idx + 1];
    verts[idx] = cx + (ux * rc - uy * rs) * r;
    verts[idx + 1] = cy + (ux * rs + uy * rc) * r;
  }
  if (fill) {
    for (let i = 0; i < 8; i++) {
      const idx = i * 2;
      const nextIdx = ((i + 1) & 7) * 2;
      g.fillTriangle(cx, cy, verts[idx], verts[idx + 1], verts[nextIdx], verts[nextIdx + 1]);
    }
  }
  if (stroke) {
    g.beginPath();
    g.moveTo(verts[0], verts[1]);
    for (let i = 1; i < 8; i++) {
      const idx = i * 2;
      g.lineTo(verts[idx], verts[idx + 1]);
    }
    g.closePath();
    g.strokePath();
  }
}

function drawRotatedQuad(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  cos: number,
  sin: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  fill: boolean,
  stroke: boolean,
): void {
  if (!fill && !stroke) {
    return;
  }
  const p0x = cx + x0 * cos - y0 * sin;
  const p0y = cy + x0 * sin + y0 * cos;
  const p1x = cx + x1 * cos - y1 * sin;
  const p1y = cy + x1 * sin + y1 * cos;
  const p2x = cx + x2 * cos - y2 * sin;
  const p2y = cy + x2 * sin + y2 * cos;
  const p3x = cx + x3 * cos - y3 * sin;
  const p3y = cy + x3 * sin + y3 * cos;
  if (fill) {
    g.fillTriangle(p0x, p0y, p1x, p1y, p2x, p2y);
    g.fillTriangle(p0x, p0y, p2x, p2y, p3x, p3y);
  }
  if (stroke) {
    g.beginPath();
    g.moveTo(p0x, p0y);
    g.lineTo(p1x, p1y);
    g.lineTo(p2x, p2y);
    g.lineTo(p3x, p3y);
    g.closePath();
    g.strokePath();
  }
}

/**
 * 100% procedural Phaser 3 renderer for Beacon Lanes ("烽火与星图" theme).
 * Renders strictly from read-only SimWorldView snapshots and per-tick SimEvents.
 * Uses batched Graphics layers and a reusable floating-text pool to maintain 60fps at 300 units.
 */
export class BattlefieldRenderer {
  private readonly scene: Phaser.Scene;
  private readonly bgGraphics: Phaser.GameObjects.Graphics;
  private bgRenderTexture: Phaser.GameObjects.RenderTexture | null = null;
  private readonly groundGraphics: Phaser.GameObjects.Graphics;
  private readonly unitGraphics: Phaser.GameObjects.Graphics;
  private readonly fxGraphics: Phaser.GameObjects.Graphics;

  private minionSpritesReady = false;
  private minionSpritesSupported: boolean | null = null;
  private readonly towerBodyPool: Phaser.GameObjects.Image[] = [];
  private readonly minionShadowPool: Phaser.GameObjects.Image[] = [];
  private readonly minionBodyPool: Phaser.GameObjects.Image[] = [];
  private readonly leakBadgePool: Phaser.GameObjects.Image[] = [];
  private readonly projOrbPool: Phaser.GameObjects.Image[] = [];
  private readonly projTrailPool: Phaser.GameObjects.Image[] = [];
  private readonly fxRingPool: Phaser.GameObjects.Image[] = [];
  private readonly fxSparkPool: Phaser.GameObjects.Image[] = [];
  private towerBodyUsed = 0;
  private minionShadowUsed = 0;
  private minionBodyUsed = 0;
  private leakBadgeUsed = 0;
  private projOrbUsed = 0;
  private projTrailUsed = 0;
  private fxRingUsed = 0;
  private fxSparkUsed = 0;
  private ambientSparksThisFrame = 0;
  private starburnChainRingsUsed = 0;
  private readonly breachLabelThrottle = new Map<EntityId, { count: number; updatedAt: number }>();

  private readonly floatingTexts: FloatingTextItem[] = [];
  private readonly unitLabels = new Map<EntityId, Phaser.GameObjects.Text>();
  private prepRiftLabel: Phaser.GameObjects.Text | null = null;
  private prepBeastLabel: Phaser.GameObjects.Text | null = null;
  private prepAltarLabel: Phaser.GameObjects.Text | null = null;
  private towerPreviewLabel: Phaser.GameObjects.Text | null = null;
  private readonly seenLabelIdsScratch = new Set<EntityId>();
  private readonly effects: TransientEffect[] = [];
  private readonly unitByIdScratch = new Map<EntityId, UnitState>();
  private readonly towerSiegeFlagsScratch: number[] = [];
  private readonly riftPositionsScratch: Vec2[] = [];
  private readonly fallbackRiftPosScratch: { x: number; y: number } = { x: 0, y: 140 };
  private readonly lastTowerHitTickById = new Map<EntityId, number>();
  private readonly towerTargetIdByTowerId = new Map<EntityId, EntityId>();
  private readonly towerTargetUntilTickByTowerId = new Map<EntityId, number>();
  private lastSightlineTick = -Infinity;
  private readonly prevHeroPositions = new Map<EntityId, Vec2>();
  private readonly prevTowerStates = new Map<EntityId, { alive: boolean; hp: number; level: number }>();
  private readonly repairedTowerHealsScratch = new Map<EntityId, number>();
  private readonly heroMaxRespawnTicks = new Map<EntityId, number>();
  private readonly heroMaxInvulnTicks = new Map<EntityId, number>();
  private readonly prevAmbushHasteIds = new Set<EntityId>();
  private readonly trackedDetonationZones = new Map<EntityId, TrackedDetonationZone>();
  private readonly activeZoneIdsScratch = new Set<EntityId>();
  private readonly seenCalloutZoneIds = new Set<EntityId>();
  private readonly crownShatterStartByBossId = new Map<EntityId, number>();
  private readonly crownShatterUntilByBossId = new Map<EntityId, number>();
  private readonly laneLeakThresholdY: Record<LaneId, number> = {
    left: Infinity,
    mid: Infinity,
    right: Infinity,
  };

  private readonly scratchEnemies: UnitState[] = [];
  private readonly scratchTowers: UnitState[] = [];
  private readonly scratchMinions: UnitState[] = [];
  private readonly scratchBosses: UnitState[] = [];
  private readonly scratchHeroes: UnitState[] = [];

  private lastLayoutSeed = 0;
  private lastLayoutWidth = -1;
  private lastLayoutHeight = -1;
  private lastLayoutLaneMask = -1;
  private prevPlayerLevel: number | null = null;
  private lastBeaconHitTick = -99999;
  private lastBeaconHitRingTick = -999999;
  private lastBeaconAlertTextTick = -999999;
  private elapsedTime = 0;
  private floatSpawnCounter = 0;
  private floatSpawnsThisFrame = 0;
  private urgentOverwriteCursor = 0;
  private floatFlushCursor = 0;
  private destroyed = false;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;

    this.bgGraphics = scene.add.graphics().setDepth(0);
    this.groundGraphics = scene.add.graphics().setDepth(10);
    this.unitGraphics = scene.add.graphics().setDepth(20);
    this.fxGraphics = scene.add.graphics().setDepth(30);

    for (let i = 0; i < MAX_TRANSIENT_EFFECTS; i++) {
      this.effects.push({
        active: false,
        kind: 'ring',
        x: 0,
        y: 0,
        endX: 0,
        endY: 0,
        angle: 0,
        startRadius: 0,
        endRadius: 0,
        color: COLOR_AMBER_GOLD,
        age: 0,
        duration: 0.3,
      });
    }

    for (let i = 0; i < FLOATING_TEXT_POOL_SIZE; i++) {
      const text = scene.add
        .text(0, 0, '', {
          fontFamily: "'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
          fontSize: '15px',
          fontStyle: 'bold',
          color: '#ffd966',
          stroke: '#090d1f',
          strokeThickness: 3,
        })
        .setOrigin(0.5, 0.5)
        .setDepth(40)
        .setVisible(false);

      this.floatingTexts.push({
        text,
        active: false,
        age: 0,
        duration: 0.85,
        startX: 0,
        startY: 0,
        driftX: 0,
        riseY: 36,
        baseScale: 1,
        mergeTargetId: null,
        mergeKind: null,
        accumulatedAmount: 0,
        pendingText: '',
        pendingColor: '#ffd966',
        dirty: false,
        urgent: false,
        needsInitialFlush: false,
        texCooldown: 0,
      });
    }

    // [Slice 2C] Pre-warm procedural GPU sprite atlas during scene creation so the first live
    // combat frame never stalls on synchronous generateTexture / FBO readbacks.
    this.ensureMinionSpriteTextures();
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }
    this.lastLayoutSeed = 0;
    this.lastLayoutWidth = -1;
    this.lastLayoutHeight = -1;
    this.lastLayoutLaneMask = -1;
    this.elapsedTime = 0;
    this.floatSpawnsThisFrame = 0;
    this.urgentOverwriteCursor = 0;
    this.floatFlushCursor = 0;
    this.ambientSparksThisFrame = 0;
    this.unitByIdScratch.clear();
    this.towerSiegeFlagsScratch.length = 0;
    this.scratchEnemies.length = 0;
    this.scratchTowers.length = 0;
    this.scratchMinions.length = 0;
    this.scratchBosses.length = 0;
    this.scratchHeroes.length = 0;
    this.riftPositionsScratch.length = 0;
    this.lastTowerHitTickById.clear();
    this.towerTargetIdByTowerId.clear();
    this.towerTargetUntilTickByTowerId.clear();
    this.lastSightlineTick = -Infinity;
    this.prevHeroPositions.clear();
    this.prevTowerStates.clear();
    this.repairedTowerHealsScratch.clear();
    this.prevPlayerLevel = null;
    this.lastBeaconHitTick = -99999;
    this.lastBeaconHitRingTick = -999999;
    this.lastBeaconAlertTextTick = -999999;
    this.heroMaxRespawnTicks.clear();
    this.heroMaxInvulnTicks.clear();
    this.prevAmbushHasteIds.clear();
    this.trackedDetonationZones.clear();
    this.activeZoneIdsScratch.clear();
    this.crownShatterStartByBossId.clear();
    this.crownShatterUntilByBossId.clear();

    for (let i = 0; i < this.effects.length; i++) {
      this.effects[i].active = false;
    }
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      item.active = false;
      item.mergeTargetId = null;
      item.mergeKind = null;
      item.accumulatedAmount = 0;
      item.pendingText = '';
      item.dirty = false;
      item.urgent = false;
      item.needsInitialFlush = false;
      item.texCooldown = 0;
      item.text.setVisible(false);
    }
    for (const label of this.unitLabels.values()) {
      label.destroy();
    }
    this.unitLabels.clear();
    this.destroyPrepLabels();
    this.seenLabelIdsScratch.clear();
    this.seenCalloutZoneIds.clear();
    this.breachLabelThrottle.clear();

    for (let i = 0; i < this.towerBodyPool.length; i++) {
      this.towerBodyPool[i].setVisible(false);
    }
    this.towerBodyUsed = 0;
    for (let i = 0; i < this.minionShadowPool.length; i++) {
      this.minionShadowPool[i].setVisible(false);
    }
    for (let i = 0; i < this.minionBodyPool.length; i++) {
      this.minionBodyPool[i].setVisible(false);
    }
    for (let i = 0; i < this.leakBadgePool.length; i++) {
      this.leakBadgePool[i].setVisible(false);
    }
    for (let i = 0; i < this.projOrbPool.length; i++) {
      this.projOrbPool[i].setVisible(false);
    }
    for (let i = 0; i < this.projTrailPool.length; i++) {
      this.projTrailPool[i].setVisible(false);
    }
    for (let i = 0; i < this.fxRingPool.length; i++) {
      this.fxRingPool[i].setVisible(false);
    }
    for (let i = 0; i < this.fxSparkPool.length; i++) {
      this.fxSparkPool[i].setVisible(false);
    }
    this.minionShadowUsed = 0;
    this.minionBodyUsed = 0;
    this.leakBadgeUsed = 0;
    this.projOrbUsed = 0;
    this.projTrailUsed = 0;
    this.fxRingUsed = 0;
    this.fxSparkUsed = 0;

    if (this.bgRenderTexture) {
      this.bgRenderTexture.destroy();
      this.bgRenderTexture = null;
    }
    this.bgGraphics.setVisible(true);
    this.bgGraphics.clear();
    this.groundGraphics.clear();
    this.unitGraphics.clear();
    this.fxGraphics.clear();
  }

  showTargetPulse(pos: Vec2, lockedUnit: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.spawnEffect({
      kind: 'ring',
      x: pos.x,
      y: pos.y,
      endX: pos.x,
      endY: pos.y,
      angle: 0,
      startRadius: lockedUnit ? 26 : 16,
      endRadius: lockedUnit ? 12 : 4,
      color: lockedUnit ? COLOR_AMBER_GOLD : 0x5ce6d8,
      duration: 0.24,
    });
  }

  showItemPassiveProc(pos: Vec2, kind: 'lifeline' | 'unyielding'): void {
    if (this.destroyed || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      return;
    }
    if (kind === 'lifeline') {
      this.spawnEffect({
        kind: 'pillar',
        x: pos.x,
        y: pos.y,
        endX: pos.x,
        endY: pos.y,
        angle: 0,
        startRadius: 20,
        endRadius: 96,
        color: COLOR_AMBER_GOLD,
        duration: 0.52,
      });
      this.spawnEffect({
        kind: 'ring',
        x: pos.x,
        y: pos.y,
        endX: pos.x,
        endY: pos.y,
        angle: 0,
        startRadius: 18,
        endRadius: 122,
        color: 0xffe494,
        duration: 0.62,
      });
      this.spawnFloatingText(pos.x, pos.y - 64, '★ 镇岳护盾!', '#ffe896', 1.22, 1.25, true);
      return;
    }
    this.spawnEffect({
      kind: 'ring',
      x: pos.x,
      y: pos.y,
      endX: pos.x,
      endY: pos.y,
      angle: 0,
      startRadius: 14,
      endRadius: 92,
      color: 0x3de09a,
      duration: 0.54,
    });
    this.spawnEffect({
      kind: 'ring',
      x: pos.x,
      y: pos.y,
      endX: pos.x,
      endY: pos.y,
      angle: 0,
      startRadius: 8,
      endRadius: 62,
      color: 0xaef7d5,
      duration: 0.42,
    });
    this.spawnFloatingText(pos.x, pos.y - 60, '✦ 不屈回春!', '#8bf7c7', 1.16, 1.15, true);
  }

  render(
    view: SimWorldView,
    events: readonly SimEvent[],
    frameDt = 1 / 60,
    aimPreview: AimPreviewState | null = null,
    onboardingCue: OnboardingWorldCue | null = null,
    heroHints: HeroRenderHints | null = null,
    altarView: AstralAltarView | null = null,
    upcomingIntel: UpcomingWaveIntel | null = null,
    towerWorkPreview: TowerWorkPreview | null = null,
  ): void {
    if (this.destroyed) {
      return;
    }

    const dt = clamp(Number.isFinite(frameDt) ? frameDt : 1 / 60, 0, 0.1);
    this.elapsedTime += dt;
    this.floatSpawnsThisFrame = 0;
    this.ambientSparksThisFrame = 0;

    // [R13 BUG-4] Single-pass partition & unitByIdScratch lookup (zero redundant Map/Set rebuilds or extra view.units scans)
    this.unitByIdScratch.clear();
    const aliveEnemies = this.scratchEnemies;
    const towers = this.scratchTowers;
    const minions = this.scratchMinions;
    const elitesOrBosses = this.scratchBosses;
    const heroes = this.scratchHeroes;
    aliveEnemies.length = 0;
    towers.length = 0;
    minions.length = 0;
    elitesOrBosses.length = 0;
    heroes.length = 0;
    let beaconUnit: UnitState | null = null;
    const focusTargetId =
      view.phase === 'victory' || view.phase === 'defeat'
        ? null
        : (heroHints?.playerFocusTargetId ?? null);
    let focusTargetUnit: UnitState | null = null;

    for (let i = 0; i < view.units.length; i++) {
      const unit = view.units[i];
      this.unitByIdScratch.set(unit.id, unit);
      if (focusTargetId !== null && unit.id === focusTargetId) {
        focusTargetUnit = unit;
      }
      if (unit.alive && unit.team !== 'ally') {
        aliveEnemies.push(unit);
      }
      if (unit.id === view.beaconId) {
        beaconUnit = unit;
      }
      switch (unit.kind) {
        case 'beacon':
          if (beaconUnit === null) {
            beaconUnit = unit;
          }
          break;
        case 'tower':
          towers.push(unit);
          break;
        case 'minion':
          if (unit.alive) {
            minions.push(unit);
          }
          break;
        case 'boss':
        case 'beast':
          if (unit.alive) {
            elitesOrBosses.push(unit);
          }
          break;
        case 'hero':
          heroes.push(unit);
          break;
      }
    }
    const hasFiniteTick = Number.isFinite(view.tick);
    if (view.phase !== 'wave') {
      this.lastBeaconHitTick = -99999;
      this.lastTowerHitTickById.clear();
      this.towerTargetIdByTowerId.clear();
      this.towerTargetUntilTickByTowerId.clear();
    } else if (!hasFiniteTick || view.tick < this.lastSightlineTick) {
      this.towerTargetIdByTowerId.clear();
      this.towerTargetUntilTickByTowerId.clear();
    } else if (this.towerTargetIdByTowerId.size > 0) {
      for (const towerId of this.towerTargetIdByTowerId.keys()) {
        const cachedTower = this.unitByIdScratch.get(towerId);
        const cachedTargetId = this.towerTargetIdByTowerId.get(towerId);
        const cachedTarget =
          cachedTargetId !== undefined ? this.unitByIdScratch.get(cachedTargetId) : undefined;
        const cachedUntil = this.towerTargetUntilTickByTowerId.get(towerId);
        let inRange = false;
        if (
          cachedTower !== undefined &&
          cachedTarget !== undefined &&
          Number.isFinite(cachedTower.pos.x) &&
          Number.isFinite(cachedTower.pos.y) &&
          Number.isFinite(cachedTower.attackRange) &&
          cachedTower.attackRange > 0 &&
          Number.isFinite(cachedTarget.pos.x) &&
          Number.isFinite(cachedTarget.pos.y)
        ) {
          const maxRange = cachedTower.attackRange + 40;
          const rdx = cachedTarget.pos.x - cachedTower.pos.x;
          const rdy = cachedTarget.pos.y - cachedTower.pos.y;
          inRange = rdx * rdx + rdy * rdy <= maxRange * maxRange;
        }
        if (
          cachedTower === undefined ||
          cachedTower.team !== 'ally' ||
          cachedTower.kind !== 'tower' ||
          !cachedTower.alive ||
          cachedTarget === undefined ||
          !cachedTarget.alive ||
          cachedTarget.team === 'ally' ||
          cachedUntil === undefined ||
          !Number.isFinite(cachedUntil) ||
          cachedUntil < view.tick ||
          !inRange
        ) {
          this.towerTargetIdByTowerId.delete(towerId);
          this.towerTargetUntilTickByTowerId.delete(towerId);
        }
      }
    }
    if (view.phase === 'wave' && hasFiniteTick) {
      const untilTick = view.tick + TOWER_SIGHTLINE_HOLD_TICKS;
      for (let i = 0; i < view.projectiles.length; i++) {
        const p = view.projectiles[i];
        const targetId = p.targetId;
        if (
          p.team === 'ally' &&
          targetId !== null &&
          targetId !== undefined &&
          this.isAliveAllyTower(p.sourceId)
        ) {
          const towerUnit = this.unitByIdScratch.get(p.sourceId);
          const targetUnit = this.unitByIdScratch.get(targetId);
          if (
            towerUnit !== undefined &&
            targetUnit !== undefined &&
            targetUnit.alive &&
            targetUnit.team !== 'ally' &&
            Number.isFinite(towerUnit.pos.x) &&
            Number.isFinite(towerUnit.pos.y) &&
            Number.isFinite(towerUnit.attackRange) &&
            towerUnit.attackRange > 0 &&
            Number.isFinite(targetUnit.pos.x) &&
            Number.isFinite(targetUnit.pos.y)
          ) {
            const maxRange = towerUnit.attackRange + 40;
            const rdx = targetUnit.pos.x - towerUnit.pos.x;
            const rdy = targetUnit.pos.y - towerUnit.pos.y;
            if (rdx * rdx + rdy * rdy <= maxRange * maxRange) {
              this.towerTargetIdByTowerId.set(p.sourceId, targetId);
              this.towerTargetUntilTickByTowerId.set(p.sourceId, untilTick);
            }
          }
        }
      }
    }
    this.lastSightlineTick = hasFiniteTick ? view.tick : -Infinity;

    // Build static background once per layout/seed using zero-alloc scalar comparison
    const layoutSeed = Number.isFinite(view.seed) ? view.seed : 0;
    let laneMask = 0;
    for (let i = 0; i < view.activeLanes.length; i++) {
      const lane = view.activeLanes[i];
      laneMask = (laneMask << 2) | (lane === 'left' ? 1 : lane === 'mid' ? 2 : 3);
    }
    if (
      this.lastLayoutLaneMask < 0 ||
      layoutSeed !== this.lastLayoutSeed ||
      view.mapWidth !== this.lastLayoutWidth ||
      view.mapHeight !== this.lastLayoutHeight ||
      laneMask !== this.lastLayoutLaneMask
    ) {
      this.lastLayoutSeed = layoutSeed;
      this.lastLayoutWidth = view.mapWidth;
      this.lastLayoutHeight = view.mapHeight;
      this.lastLayoutLaneMask = laneMask;
      this.drawStaticBackground(view);
    }

    // Detect delayed-detonation zones (e.g., R meteor) that expired since last frame and trigger impact burst
    this.trackDetonatingZones(view.zones);

    // Compute cull bounds directly from live camera scroll/size/zoom (never stale cam.worldView on frame 0/restart)
    const cam = this.scene.cameras.main;
    const zoomX = cam.zoomX > 0 ? cam.zoomX : 1;
    const zoomY = cam.zoomY > 0 ? cam.zoomY : 1;
    const displayW = cam.width / zoomX;
    const displayH = cam.height / zoomY;
    const camMidX = cam.scrollX + cam.width * 0.5;
    const camMidY = cam.scrollY + cam.height * 0.5;
    const viewMinX = camMidX - displayW * 0.5;
    const viewMaxX = camMidX + displayW * 0.5;
    const viewMinY = camMidY - displayH * 0.5;
    const viewMaxY = camMidY + displayH * 0.5;
    const minX = viewMinX - CULL_PADDING;
    const maxX = viewMaxX + CULL_PADDING;
    const minY = viewMinY - CULL_PADDING;
    const maxY = viewMaxY + CULL_PADDING;

    // Ingest per-tick events into pooled VFX and floating combat text (culling off-screen damage chatter)
    if (events.length > 0) {
      this.ingestEvents(view, events, minX, maxX, minY, maxY);
    }

    // Update previous hero & ally-tower snapshots AFTER ingestEvents so E dash and tower repair/upgrade VFX see clean deltas
    for (let i = 0; i < heroes.length; i++) {
      const u = heroes[i];
      const prev = this.prevHeroPositions.get(u.id);
      if (prev) {
        prev.x = u.pos.x;
        prev.y = u.pos.y;
      } else {
        this.prevHeroPositions.set(u.id, { x: u.pos.x, y: u.pos.y });
      }
      if (u.team === 'ally') {
        let hasAmbushHaste = false;
        if (u.alive) {
          for (let s = 0; s < u.statuses.length; s++) {
            const st = u.statuses[s];
            if (
              st.kind === 'haste' &&
              st.sourceId === DOCTRINE_SOURCE_AMBUSH_HASTE &&
              st.remainingTicks > 0
            ) {
              hasAmbushHaste = true;
              break;
            }
          }
        }
        const hadAmbushHaste = this.prevAmbushHasteIds.has(u.id);
        if (hasAmbushHaste && !hadAmbushHaste) {
          this.prevAmbushHasteIds.add(u.id);
          const isHeroVisible =
            u.id === view.playerHeroId ||
            (u.pos.x >= minX && u.pos.x <= maxX && u.pos.y >= minY && u.pos.y <= maxY);
          if (isHeroVisible) {
            this.spawnEffect({
              kind: 'ring',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 16,
              endRadius: 84,
              color: 0x63dcf2,
              duration: 0.48,
            });
            if (!this.hasRecentNearbyFloatingLabel('✦ 踏林奔袭!', u.pos.x, u.pos.y - 52)) {
              this.spawnFloatingText(
                u.pos.x,
                u.pos.y - 52,
                '✦ 踏林奔袭!',
                '#8cf7dc',
                1.12,
                1.1,
                u.id === view.playerHeroId,
              );
            }
          }
        } else if (!hasAmbushHaste && hadAmbushHaste) {
          this.prevAmbushHasteIds.delete(u.id);
        }
      }
      if (u.id === view.playerHeroId) {
        const lv = u.level ?? 1;
        if (this.prevPlayerLevel !== null && u.alive && lv > this.prevPlayerLevel) {
          if (this.prevPlayerLevel < 6 && lv >= 6) {
            this.spawnEffect({
              kind: 'pillar',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 20,
              endRadius: 112,
              color: COLOR_AMBER_GOLD,
              duration: 0.65,
            });
            this.spawnEffect({
              kind: 'ring',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 24,
              endRadius: 118,
              color: 0x7ef5cf,
              duration: 0.7,
            });
            this.spawnFloatingText(
              u.pos.x,
              u.pos.y - 70,
              '★ 解锁大招 [R]!',
              '#ffe58f',
              1.28,
              1.5,
              true,
            );
          } else if (this.prevPlayerLevel < 2 && lv >= 2) {
            this.spawnEffect({
              kind: 'ring',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 18,
              endRadius: 88,
              color: 0x5be3b8,
              duration: 0.56,
            });
            this.spawnEffect({
              kind: 'ring',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 12,
              endRadius: 60,
              color: COLOR_AMBER_GOLD,
              duration: 0.44,
            });
            this.spawnFloatingText(
              u.pos.x,
              u.pos.y - 68,
              '★ 解锁 [E] 技能!',
              '#8cf7dc',
              1.22,
              1.35,
              true,
            );
          }
        }
        this.prevPlayerLevel = lv;
      }
    }
    for (let i = 0; i < towers.length; i++) {
      const u = towers[i];
      if (u.team !== 'ally') {
        continue;
      }
      const level = u.towerLevel ?? 1;
      const prev = this.prevTowerStates.get(u.id);
      if (prev) {
        prev.alive = u.alive;
        prev.hp = u.hp;
        prev.level = level;
      } else {
        this.prevTowerStates.set(u.id, { alive: u.alive, hp: u.hp, level });
      }
    }

    this.groundGraphics.clear();
    this.unitGraphics.clear();
    this.fxGraphics.clear();

    // 1. Dynamic ground layer: rifts, beacon aura, astral altar, prep-phase beacons, zones, aim preview
    this.drawRiftVortices(view, minX, maxX, minY, maxY);
    this.drawBeaconGroundAura(view, minX, maxX, minY, maxY);
    if (altarView !== null) {
      this.drawAstralAltar(altarView, minX, maxX, minY, maxY);
    }
    this.drawPrepRiftBeacon(view, upcomingIntel, altarView);
    this.drawZones(view.zones, view.tick, minX, maxX, minY, maxY);
    if (aimPreview !== null) {
      this.drawAimPreview(aimPreview);
    }

    // 2. Dynamic units layer (grouped by semantic z-order from single-pass partition above)
    const showAllMinionBars = view.units.length <= 80;

    this.computeLaneLeakThresholds(view.activeLanes, towers);
    if (this.crownShatterUntilByBossId.size > 0) {
      for (const bossId of this.crownShatterUntilByBossId.keys()) {
        let bossAlive = false;
        for (let i = 0; i < elitesOrBosses.length; i++) {
          if (elitesOrBosses[i].id === bossId && elitesOrBosses[i].kind === 'boss') {
            bossAlive = true;
            break;
          }
        }
        if (!bossAlive) {
          this.crownShatterStartByBossId.delete(bossId);
          this.crownShatterUntilByBossId.delete(bossId);
        }
      }
    }

    this.seenLabelIdsScratch.clear();
    this.towerBodyUsed = 0;
    this.minionShadowUsed = 0;
    this.minionBodyUsed = 0;
    this.leakBadgeUsed = 0;
    this.starburnChainRingsUsed = 0;
    this.towerSiegeFlagsScratch.length = towers.length;
    for (let i = 0; i < towers.length; i++) {
      this.towerSiegeFlagsScratch[i] = 0;
    }
    const starburnStacks = heroHints?.starsparkBurnStacksByTarget;
    if (beaconUnit !== null) {
      this.drawBeaconUnit(beaconUnit);
    }
    for (let i = 0; i < towers.length; i++) {
      const tw = towers[i];
      const safeRange =
        Number.isFinite(tw.attackRange) && tw.attackRange > 0 ? tw.attackRange : 0;
      const pad = Math.max(220, safeRange + 40);
      if (
        !Number.isFinite(tw.pos.x) ||
        !Number.isFinite(tw.pos.y) ||
        tw.pos.x < minX - pad ||
        tw.pos.x > maxX + pad ||
        tw.pos.y < minY - pad ||
        tw.pos.y > maxY + pad
      ) {
        continue;
      }
      this.drawTower(tw, i, aliveEnemies, view.phase, view.tick);
    }
    for (let i = 0; i < minions.length; i++) {
      const m = minions[i];
      if (
        !Number.isFinite(m.pos.x) ||
        !Number.isFinite(m.pos.y) ||
        m.pos.x < minX ||
        m.pos.x > maxX ||
        m.pos.y < minY ||
        m.pos.y > maxY
      ) {
        continue;
      }
      this.drawMinion(m, showAllMinionBars);
      if (m.team !== 'ally' && starburnStacks && starburnStacks.size > 0) {
        const stacks = starburnStacks.get(m.id) ?? 0;
        if (stacks > 0) {
          this.drawStarburnOverlay(m, stacks, m.pos.y - Math.max(m.radius * 1.72, 24) - 18);
        }
      }
      if (this.isLeakingEnemy(m, altarView)) {
        this.drawLeakingEnemyMarker(m);
      }
    }
    for (let i = 0; i < elitesOrBosses.length; i++) {
      const b = elitesOrBosses[i];
      if (
        !Number.isFinite(b.pos.x) ||
        !Number.isFinite(b.pos.y) ||
        b.pos.x < minX ||
        b.pos.x > maxX ||
        b.pos.y < minY ||
        b.pos.y > maxY
      ) {
        continue;
      }
      this.drawBossOrBeast(b, view.tick);
      if (b.team !== 'ally' && starburnStacks && starburnStacks.size > 0) {
        const stacks = starburnStacks.get(b.id) ?? 0;
        if (stacks > 0) {
          this.drawStarburnOverlay(b, stacks, b.pos.y - Math.max(b.radius * 1.18, 34) - 44);
        }
      }
      if (this.isLeakingEnemy(b, altarView)) {
        this.drawLeakingEnemyMarker(b);
      }
    }
    this.hideUnusedPooledSprites();
    let playerHero: UnitState | null = null;
    for (let i = 0; i < heroes.length; i++) {
      const h = heroes[i];
      if (h.isPlayer || h.id === view.playerHeroId) {
        playerHero = h;
      }
      this.drawHero(h, heroHints);
    }
    if (playerHero !== null) {
      this.drawBeaconResonanceLink(view, playerHero, towers, altarView);
      if (focusTargetUnit !== null) {
        this.drawPlayerFocusTargetReticle(
          playerHero,
          focusTargetUnit,
          minX,
          maxX,
          minY,
          maxY,
        );
      }
      if (onboardingCue?.kind !== 'support_lane') {
        this.drawPlayerCrisisCompass(
          view,
          playerHero,
          towers,
          aliveEnemies,
          elitesOrBosses,
          altarView,
          beaconUnit,
        );
      }
    }
    this.hideUnseenUnitLabels();

    // 3. Projectiles + transient effects + Wave 1-3 in-world onboarding guidance + floating numbers
    this.drawProjectiles(view.projectiles, minX, maxX, minY, maxY);
    this.updateAndDrawEffects(dt, minX, maxX, minY, maxY);
    if (onboardingCue !== null) {
      this.drawOnboardingWorldCue(playerHero, onboardingCue, minX, maxX, minY, maxY);
    }
    if (towerWorkPreview !== null) {
      this.drawTowerWorkPreview(
        view,
        playerHero,
        towerWorkPreview,
        viewMinX,
        viewMaxX,
        viewMinY,
        viewMaxY,
      );
    } else {
      this.towerPreviewLabel?.setVisible(false);
    }
    this.updateFloatingTexts(dt);
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    if (this.bgRenderTexture) {
      this.bgRenderTexture.destroy();
      this.bgRenderTexture = null;
    }
    this.bgGraphics.destroy();
    this.groundGraphics.destroy();
    this.unitGraphics.destroy();
    this.fxGraphics.destroy();

    for (let i = 0; i < this.towerBodyPool.length; i++) {
      this.towerBodyPool[i].destroy();
    }
    this.towerBodyPool.length = 0;
    this.towerBodyUsed = 0;
    for (let i = 0; i < this.minionShadowPool.length; i++) {
      this.minionShadowPool[i].destroy();
    }
    this.minionShadowPool.length = 0;
    for (let i = 0; i < this.minionBodyPool.length; i++) {
      this.minionBodyPool[i].destroy();
    }
    this.minionBodyPool.length = 0;
    for (let i = 0; i < this.leakBadgePool.length; i++) {
      this.leakBadgePool[i].destroy();
    }
    this.leakBadgePool.length = 0;
    for (let i = 0; i < this.projOrbPool.length; i++) {
      this.projOrbPool[i].destroy();
    }
    this.projOrbPool.length = 0;
    for (let i = 0; i < this.projTrailPool.length; i++) {
      this.projTrailPool[i].destroy();
    }
    this.projTrailPool.length = 0;
    for (let i = 0; i < this.fxRingPool.length; i++) {
      this.fxRingPool[i].destroy();
    }
    this.fxRingPool.length = 0;
    for (let i = 0; i < this.fxSparkPool.length; i++) {
      this.fxSparkPool[i].destroy();
    }
    this.fxSparkPool.length = 0;
    this.projOrbUsed = 0;
    this.projTrailUsed = 0;
    this.fxRingUsed = 0;
    this.fxSparkUsed = 0;
    this.ambientSparksThisFrame = 0;
    this.floatFlushCursor = 0;
    this.lastLayoutSeed = 0;
    this.lastLayoutWidth = -1;
    this.lastLayoutHeight = -1;
    this.lastLayoutLaneMask = -1;
    this.breachLabelThrottle.clear();

    for (let i = 0; i < this.floatingTexts.length; i++) {
      this.floatingTexts[i].text.destroy();
    }
    this.floatingTexts.length = 0;
    for (const label of this.unitLabels.values()) {
      label.destroy();
    }
    this.unitLabels.clear();
    this.destroyPrepLabels();
    this.seenLabelIdsScratch.clear();
    this.seenCalloutZoneIds.clear();
    this.effects.length = 0;
    this.unitByIdScratch.clear();
    this.towerSiegeFlagsScratch.length = 0;
    this.lastTowerHitTickById.clear();
    this.towerTargetIdByTowerId.clear();
    this.towerTargetUntilTickByTowerId.clear();
    this.lastSightlineTick = -Infinity;
    this.prevHeroPositions.clear();
    this.prevTowerStates.clear();
    this.repairedTowerHealsScratch.clear();
    this.prevPlayerLevel = null;
    this.lastBeaconHitTick = -99999;
    this.lastBeaconHitRingTick = -999999;
    this.lastBeaconAlertTextTick = -999999;
    this.heroMaxRespawnTicks.clear();
    this.heroMaxInvulnTicks.clear();
    this.prevAmbushHasteIds.clear();
    this.trackedDetonationZones.clear();
    this.activeZoneIdsScratch.clear();
    this.crownShatterStartByBossId.clear();
    this.crownShatterUntilByBossId.clear();
    this.riftPositionsScratch.length = 0;
    this.scratchEnemies.length = 0;
    this.scratchTowers.length = 0;
    this.scratchMinions.length = 0;
    this.scratchBosses.length = 0;
    this.scratchHeroes.length = 0;
  }

  private trackDetonatingZones(zones: readonly ZoneEffectState[]): void {
    this.activeZoneIdsScratch.clear();
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const isDelayed =
        (z.detonateDamage !== undefined && z.detonateDamage > 0) ||
        (z.detonateRootTicks !== undefined && z.detonateRootTicks > 0);
      if (!isDelayed) {
        continue;
      }
      this.activeZoneIdsScratch.add(z.id);
      const existing = this.trackedDetonationZones.get(z.id);
      if (existing) {
        existing.x = z.pos.x;
        existing.y = z.pos.y;
        existing.radius = z.radius;
      } else {
        this.trackedDetonationZones.set(z.id, {
          x: z.pos.x,
          y: z.pos.y,
          radius: z.radius,
          color: z.isDangerToPlayer ? COLOR_DANGER_RED : sanitizeNonDangerColor(z.color),
          isDangerToPlayer: z.isDangerToPlayer,
        });
      }
    }

    for (const [id, info] of this.trackedDetonationZones.entries()) {
      if (!this.activeZoneIdsScratch.has(id)) {
        this.trackedDetonationZones.delete(id);
        this.spawnEffect({
          kind: 'pillar',
          x: info.x,
          y: info.y,
          endX: info.x,
          endY: info.y,
          angle: 0,
          startRadius: Math.max(24, info.radius * 0.25),
          endRadius: info.radius * 1.06,
          color: info.isDangerToPlayer ? COLOR_DANGER_RED : info.color,
          duration: 0.42,
        });
        this.spawnEffect({
          kind: 'ring',
          x: info.x,
          y: info.y,
          endX: info.x,
          endY: info.y,
          angle: 0,
          startRadius: info.radius * 0.5,
          endRadius: info.radius * 1.15,
          color: info.isDangerToPlayer ? COLOR_DANGER_RED : COLOR_WARM_IVORY,
          duration: 0.34,
        });
      }
    }
  }

  private getHeroFacing(id: EntityId, fallback: number): number {
    const u = this.unitByIdScratch.get(id);
    return u !== undefined && u.kind === 'hero' ? (u.facing ?? fallback) : fallback;
  }

  private isAliveAllyTower(id: EntityId): boolean {
    const u = this.unitByIdScratch.get(id);
    return u !== undefined && u.team === 'ally' && u.kind === 'tower' && u.alive;
  }

  private isAllyUnit(id: EntityId): boolean {
    const u = this.unitByIdScratch.get(id);
    return u !== undefined && u.team === 'ally';
  }

  private getBeaconPosition(view: SimWorldView): Vec2 {
    const unitPos = this.unitByIdScratch.get(view.beaconId)?.pos;
    if (unitPos) {
      return unitPos;
    }
    const mid = view.laneWaypoints.mid;
    if (mid.length > 0) {
      return mid[mid.length - 1];
    }
    return { x: view.mapWidth * 0.5, y: Math.min(1620, view.mapHeight - 180) };
  }

  private getLaneRiftPositions(view: SimWorldView): Vec2[] {
    const result = this.riftPositionsScratch;
    result.length = 0;
    const lanes: readonly LaneId[] = view.activeLanes.length > 0 ? view.activeLanes : ['mid'];
    for (let i = 0; i < lanes.length; i++) {
      const pts = view.laneWaypoints[lanes[i]];
      if (pts && pts.length > 0) {
        result.push(pts[0]);
      } else {
        this.fallbackRiftPosScratch.x = view.mapWidth * 0.5;
        this.fallbackRiftPosScratch.y = 140;
        result.push(this.fallbackRiftPosScratch);
      }
    }
    if (lanes.length === 2 && !lanes.includes('mid')) {
      result.push(TWIN_ALTAR_SPEC.raiderSpawnPos);
    }
    return result;
  }

  private drawStaticBackground(view: SimWorldView): void {
    const g = this.bgGraphics;
    g.setVisible(true);
    g.clear();

    const w = view.mapWidth;
    const h = view.mapHeight;
    const padX = 720;
    const padY = 420;
    const midX = w * 0.5;
    const midY = h * 0.5;
    const beaconPos = this.getBeaconPosition(view);
    const riftPositions = this.getLaneRiftPositions(view);

    // Deep indigo night sky backdrop (padded so narrow M0 maps centered on wide screens have no seam)
    g.fillStyle(COLOR_NIGHT_SKY, 1);
    g.fillRect(-padX, -padY, w + padX * 2, h + padY * 2);

    // Subtle deep-indigo twilight radial glow bands behind the star chart
    g.fillStyle(0x101938, 0.42);
    drawRegularPolygon(g, midX, midY, Math.max(w, h) * 0.42, 32, 0, true, false);
    g.fillStyle(0x1a1333, 0.34);
    for (let i = 0; i < riftPositions.length; i++) {
      drawRegularPolygon(g, riftPositions[i].x, riftPositions[i].y, 240, 28, 0, true, false);
    }
    g.fillStyle(0x241d18, 0.3);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 260, 28, 0, true, false);

    // Faint constellation star-chart grid
    const gridSpacing = 160;
    g.lineStyle(1, 0x223363, 0.16);
    const startGridX = Math.floor(-padX / gridSpacing) * gridSpacing;
    const endGridX = Math.ceil((w + padX) / gridSpacing) * gridSpacing;
    for (let x = startGridX; x <= endGridX; x += gridSpacing) {
      g.lineBetween(x, -padY, x, h + padY);
    }
    const startGridY = Math.floor(-padY / gridSpacing) * gridSpacing;
    const endGridY = Math.ceil((h + padY) / gridSpacing) * gridSpacing;
    for (let y = startGridY; y <= endGridY; y += gridSpacing) {
      g.lineBetween(-padX, y, w + padX, y);
    }

    // Astrolabe rings and degree ticks across the sky
    const astrolabeRadii = [210, 390, 610];
    for (let i = 0; i < astrolabeRadii.length; i++) {
      const r = astrolabeRadii[i];
      g.lineStyle(1, 0x38508a, i === 1 ? 0.24 : 0.16);
      drawRegularPolygon(g, midX, midY, r, 48, 0, false, true);
      const tickCount = 24;
      g.lineStyle(1, COLOR_BRASS_DARK, 0.18);
      for (let t = 0; t < tickCount; t++) {
        const a = (TAU * t) / tickCount;
        const inner = r - (t % 3 === 0 ? 10 : 5);
        g.lineBetween(
          midX + Math.cos(a) * inner,
          midY + Math.sin(a) * inner,
          midX + Math.cos(a) * (r + 4),
          midY + Math.sin(a) * (r + 4),
        );
      }
    }

    // Secondary astrolabe arcs framing the Beacon Citadel and Rift(s)
    g.lineStyle(1.2, COLOR_BRASS_DARK, 0.28);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 138, 36, 0, false, true);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 206, 40, 0, false, true);
    g.lineStyle(1, 0x5c3699, 0.25);
    for (let i = 0; i < riftPositions.length; i++) {
      drawRegularPolygon(g, riftPositions[i].x, riftPositions[i].y, 120, 32, 0, false, true);
      drawRegularPolygon(g, riftPositions[i].x, riftPositions[i].y, 178, 36, 0, false, true);
    }

    // Deterministic procedural starfield + subtle flanking constellations (rect/diamond stars avoid 101-vert arcs)
    const stars: Vec2[] = [];
    const starCount = 220;
    const baseSeed = (view.seed | 0) ^ 0x4b1c9d;
    for (let i = 0; i < starCount; i++) {
      const sx = -padX * 0.8 + hashStep(baseSeed + i * 3) * (w + padX * 1.6);
      const sy = -padY * 0.6 + hashStep(baseSeed + i * 3 + 1) * (h + padY * 1.2);
      const tier = hashStep(baseSeed + i * 3 + 2);
      if (tier > 0.88) {
        // Golden compass star with tiny 4-point sparkle
        g.fillStyle(0xf5cf82, 0.78);
        drawRegularPolygon(g, sx, sy, 2.6, 4, 0, true, false);
        g.lineStyle(1, 0xf5cf82, 0.35);
        g.lineBetween(sx - 6, sy, sx + 6, sy);
        g.lineBetween(sx, sy - 6, sx, sy + 6);
        stars.push({ x: sx, y: sy });
      } else if (tier > 0.52) {
        g.fillStyle(0xc6d8ff, 0.48);
        g.fillRect(sx - 1.4, sy - 1.4, 2.8, 2.8);
        stars.push({ x: sx, y: sy });
      } else {
        g.fillStyle(0x7e96cc, 0.3);
        g.fillRect(sx - 1, sy - 1, 2, 2);
      }
    }

    // Subtle constellation lines between moderately close major stars
    g.lineStyle(1, 0x45609e, 0.18);
    for (let i = 0; i < stars.length; i++) {
      let links = 0;
      for (let j = i + 1; j < stars.length && links < 2; j++) {
        const dx = stars[j].x - stars[i].x;
        const dy = stars[j].y - stars[i].y;
        const distSq = dx * dx + dy * dy;
        if (distSq > 4900 && distSq < 28900) {
          g.lineBetween(stars[i].x, stars[i].y, stars[j].x, stars[j].y);
          links++;
        }
      }
    }

    // Active lane causeway stone deck(s) with inlaid brass borders
    const lanes: readonly LaneId[] = view.activeLanes.length > 0 ? view.activeLanes : ['mid'];
    const isSingleLane = lanes.length === 1;
    const halfWidth = isSingleLane ? 155 : 92;

    // In multi-lane mode, draw atmospheric woodland clearings & cross-lane footpaths BEFORE causeways
    const isTwinAltar = lanes.length === 2 && !lanes.includes('mid');
    if (!isSingleLane) {
      this.drawStaticWoodlands(g, isTwinAltar);
    }

    for (let l = 0; l < lanes.length; l++) {
      const rawPts = view.laneWaypoints[lanes[l]];
      if (!rawPts || rawPts.length < 2) {
        continue;
      }
      // For M0 single-lane, extend deck smoothly past Rift (y=104) and Beacon (y=1696) to cover full playable bounds
      const pts: Vec2[] = rawPts.map((pt) => ({ x: pt.x, y: pt.y }));
      if (isSingleLane) {
        const first = pts[0];
        const second = pts[1];
        const dTop = Math.hypot(second.x - first.x, second.y - first.y);
        if (dTop > 1) {
          pts[0] = {
            x: first.x - ((second.x - first.x) / dTop) * 36,
            y: first.y - ((second.y - first.y) / dTop) * 36,
          };
        }
        const last = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        const dBot = Math.hypot(last.x - prev.x, last.y - prev.y);
        if (dBot > 1) {
          pts[pts.length - 1] = {
            x: last.x + ((last.x - prev.x) / dBot) * 76,
            y: last.y + ((last.y - prev.y) / dBot) * 76,
          };
        }
      }
      this.drawStaticCauseway(g, pts, halfWidth, isSingleLane);
    }

    // Rift stone plinths
    for (let i = 0; i < riftPositions.length; i++) {
      const rp = riftPositions[i];
      g.fillStyle(0x130b24, 0.95);
      drawRegularPolygon(g, rp.x, rp.y, 82, 8, Math.PI / 8, true, false);
      g.lineStyle(2, 0x5c3496, 0.7);
      drawRegularPolygon(g, rp.x, rp.y, 82, 8, Math.PI / 8, false, true);
    }

    // Grand Beacon Citadel octagonal brass-stone terrace
    g.fillStyle(0x181c33, 0.96);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 114, 8, Math.PI / 8, true, false);
    g.lineStyle(2.5, COLOR_BRASS_DARK, 0.85);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 114, 8, Math.PI / 8, false, true);
    g.fillStyle(0x21243c, 0.96);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 84, 8, Math.PI / 8, true, false);
    g.lineStyle(1.5, COLOR_BRASS_BRIGHT, 0.65);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 84, 8, Math.PI / 8, false, true);

    // Bake static background geometry once into a single GPU RenderTexture so Phaser never replays
    // ~1,500 static Graphics commands on every frame. Falls back gracefully if renderTexture is absent.
    const texW = Math.ceil(w + padX * 2);
    const texH = Math.ceil(h + padY * 2);
    const renderer = (this.scene.game?.renderer as { gl?: WebGLRenderingContext } | undefined);
    const maxTexSize = renderer?.gl ? Number(renderer.gl.getParameter(0x0d33) || 4096) : 4096;
    if (
      typeof this.scene.add.renderTexture === 'function' &&
      texW <= maxTexSize &&
      texH <= maxTexSize
    ) {
      if (this.bgRenderTexture) {
        this.bgRenderTexture.destroy();
        this.bgRenderTexture = null;
      }
      const rt = this.scene.add.renderTexture(-padX, -padY, texW, texH).setOrigin(0, 0).setDepth(0);
      rt.draw(g, padX, padY);
      this.bgRenderTexture = rt;
      g.clear();
      g.setVisible(false);
    } else if (this.bgRenderTexture) {
      this.bgRenderTexture.destroy();
      this.bgRenderTexture = null;
    }
  }

  private drawStaticWoodlands(g: Phaser.GameObjects.Graphics, isTwinAltar: boolean): void {
    const mapCfg = getBattlefieldMapConfig(isTwinAltar ? 'twin_altar' : 'three_lane');
    const crossings = mapCfg.woodlandCrossings;
    const lairs = mapCfg.woodlandLairs;

    // Cross-lane stone footpaths connecting wings <-> center for fast hero rotation
    for (let c = 0; c < crossings.length; c++) {
      const path = crossings[c];
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i];
        const b = path[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) continue;
        const nx = -dy / len;
        const ny = dx / len;
        g.fillStyle(isTwinAltar ? 0x16233f : 0x131d36, isTwinAltar ? 0.82 : 0.72);
        this.fillRibbonQuad(g, a, b, nx, ny, isTwinAltar ? 28 : 24);
        g.lineStyle(1.4, COLOR_BRASS_DARK, isTwinAltar ? 0.44 : 0.28);
        g.lineBetween(a.x - nx * (isTwinAltar ? 28 : 24), a.y - ny * (isTwinAltar ? 28 : 24), b.x - nx * (isTwinAltar ? 28 : 24), b.y - ny * (isTwinAltar ? 28 : 24));
        g.lineBetween(a.x + nx * (isTwinAltar ? 28 : 24), a.y + ny * (isTwinAltar ? 28 : 24), b.x + nx * (isTwinAltar ? 28 : 24), b.y + ny * (isTwinAltar ? 28 : 24));
      }
    }

    // Map 2 (twin_altar): central northern raider approach trail, naked south breach axis, and monumental Astral Altar stone dais
    if (isTwinAltar && mapCfg.altar) {
      const altar = mapCfg.altar;
      // Subtle north raider corridor (600, 140) -> (600, 820)
      g.fillStyle(0x17112b, 0.52);
      this.fillRibbonQuad(g, { x: 600, y: 140 }, { x: 600, y: 820 }, 1, 0, 22);
      g.lineStyle(1.2, 0x6f43b8, 0.34);
      g.lineBetween(578, 180, 578, 672);
      g.lineBetween(622, 180, 622, 672);

      // Subtle naked southern breach avenue (600, 820) -> (600, 1620) warning players of zero mid towers
      g.fillStyle(0x141a34, 0.44);
      this.fillRibbonQuad(g, { x: 600, y: 968 }, { x: 600, y: 1510 }, 1, 0, 18);
      g.lineStyle(1.1, COLOR_BRASS_DARK, 0.26);
      g.lineBetween(582, 976, 582, 1506);
      g.lineBetween(618, 976, 618, 1506);

      // Carved Astrolabe Stone Dais for Central Astral Altar at (600, 820)
      const ax = altar.pos.x;
      const ay = altar.pos.y;
      const ar = altar.radius;
      g.fillStyle(0x111a34, 0.94);
      drawRegularPolygon(g, ax, ay, ar + 16, 12, Math.PI / 12, true, false);
      g.lineStyle(2.2, COLOR_BRASS_DARK, 0.72);
      drawRegularPolygon(g, ax, ay, ar + 16, 12, Math.PI / 12, false, true);
      g.fillStyle(0x182546, 0.92);
      drawRegularPolygon(g, ax, ay, ar, 12, Math.PI / 12, true, false);
      g.lineStyle(1.8, COLOR_BRASS_BRIGHT, 0.52);
      drawRegularPolygon(g, ax, ay, ar, 12, Math.PI / 12, false, true);
      g.fillStyle(0x1e2e52, 0.88);
      drawRegularPolygon(g, ax, ay, ar * 0.56, 8, Math.PI / 8, true, false);
      g.lineStyle(1.4, COLOR_BRASS_DARK, 0.48);
      drawRegularPolygon(g, ax, ay, ar * 0.56, 8, Math.PI / 8, false, true);
      g.lineStyle(1.3, COLOR_BRASS_BRIGHT, 0.42);
      drawFourPointStar(g, ax, ay, ar * 0.44, ar * 0.14, 0, false, true);
      for (let k = 0; k < 8; k++) {
        const ang = (TAU * k) / 8 + Math.PI / 8;
        const px = ax + Math.cos(ang) * (ar + 8);
        const py = ay + Math.sin(ang) * (ar + 8);
        g.fillStyle(0x202b4b, 0.95);
        g.lineStyle(1.4, COLOR_BRASS_BRIGHT, 0.65);
        drawRegularPolygon(g, px, py, 6.5, 4, ang + Math.PI / 4, true, true);
      }
    }

    // Woodland beast clearings + stylized dark star-pine groves flanking each clearing
    for (let i = 0; i < lairs.length; i++) {
      const lair = lairs[i];
      const { x, y } = lair.pos;
      const r = lair.radius;

      // Recessed emerald-indigo woodland floor
      g.fillStyle(0x102232, 0.88);
      drawRegularPolygon(g, x, y, r + 18, 12, 0, true, false);
      g.fillStyle(0x142c3b, 0.85);
      drawRegularPolygon(g, x, y, r, 12, 0, true, false);
      g.lineStyle(1.4, 0x3b7a78, 0.42);
      drawRegularPolygon(g, x, y, r, 12, 0, false, true);
      g.lineStyle(1, COLOR_BRASS_DARK, 0.35);
      drawFourPointStar(g, x, y, r * 0.45, r * 0.14, 0, false, true);

      // Stylized geometric star-pine silhouettes framing north & south edges of the grove
      const groveOffsets: readonly [number, number, number][] = [
        [-52, -92, 22],
        [44, -98, 24],
        [0, -118, 26],
        [-58, 96, 23],
        [52, 92, 21],
        [2, 114, 25],
      ];
      for (let t = 0; t < groveOffsets.length; t++) {
        const [ox, oy, tr] = groveOffsets[t];
        const tx = x + ox;
        const ty = y + oy;
        g.fillStyle(0x07111e, 0.55);
        drawPolyEllipse(g, tx, ty + 7, tr * 1.9, tr * 1.1, 10, true, false);
        g.fillStyle(0x142c3b, 0.94);
        g.lineStyle(1.2, 0x2c5c63, 0.65);
        drawRegularPolygon(g, tx, ty, tr, 6, 0.25, true, true);
        g.fillStyle(0x1d404f, 0.9);
        drawRegularPolygon(g, tx, ty - 3, tr * 0.56, 6, 0.5, true, false);
      }
    }
  }

  private drawStaticCauseway(
    g: Phaser.GameObjects.Graphics,
    waypoints: readonly Vec2[],
    halfWidth: number,
    drawEndCaps: boolean,
  ): void {
    const outerHalf = halfWidth + 11;
    const innerHalf = halfWidth - 26;

    interface CausewaySeg {
      a: Vec2;
      b: Vec2;
      dx: number;
      dy: number;
      len: number;
      nx: number;
      ny: number;
    }

    const segments: CausewaySeg[] = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) {
        continue;
      }
      segments.push({ a, b, dx, dy, len, nx: -dy / len, ny: dx / len });
    }
    if (segments.length === 0) {
      return;
    }

    // Collect only genuine non-collinear interior bends so straight lanes stay seamless
    const bends: Vec2[] = [];
    for (let i = 0; i < segments.length - 1; i++) {
      const s0 = segments[i];
      const s1 = segments[i + 1];
      const dot = (s0.dx / s0.len) * (s1.dx / s1.len) + (s0.dy / s0.len) * (s1.dy / s1.len);
      if (dot < 0.998) {
        bends.push(s0.b);
      }
    }

    // Pass 1A: Dark trench border + bend fillets
    g.fillStyle(COLOR_CAUSEWAY_TRENCH, 0.95);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      this.fillRibbonQuad(g, seg.a, seg.b, seg.nx, seg.ny, outerHalf);
    }
    for (let i = 0; i < bends.length; i++) {
      drawRegularPolygon(g, bends[i].x, bends[i].y, outerHalf, 20, 0, true, false);
    }

    // Pass 1B: Main stone deck + bend fillets
    g.fillStyle(COLOR_CAUSEWAY, 1);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      this.fillRibbonQuad(g, seg.a, seg.b, seg.nx, seg.ny, halfWidth);
    }
    for (let i = 0; i < bends.length; i++) {
      drawRegularPolygon(g, bends[i].x, bends[i].y, halfWidth, 20, 0, true, false);
    }

    // Pass 1C: Lighter inner stone runner + bend fillets
    g.fillStyle(COLOR_CAUSEWAY_INNER, 0.72);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      this.fillRibbonQuad(g, seg.a, seg.b, seg.nx, seg.ny, innerHalf);
    }
    for (let i = 0; i < bends.length; i++) {
      drawRegularPolygon(g, bends[i].x, bends[i].y, innerHalf, 20, 0, true, false);
    }

    // Pass 2: Stone slab seams, brass rivets, compass medallions, meridian, and inlaid brass curbs
    for (let i = 0; i < segments.length; i++) {
      const { a, b, dx, dy, len, nx, ny } = segments[i];

      const slabStep = 56;
      const count = Math.floor(len / slabStep);
      for (let s = 1; s < count; s++) {
        const t = (s * slabStep) / len;
        const cx = a.x + dx * t;
        const cy = a.y + dy * t;
        g.lineStyle(1, 0x24345e, 0.45);
        g.lineBetween(
          cx - nx * (halfWidth - 6),
          cy - ny * (halfWidth - 6),
          cx + nx * (halfWidth - 6),
          cy + ny * (halfWidth - 6),
        );

        if (s % 2 === 0) {
          // Brass inlay rivets along both curbs
          g.fillStyle(COLOR_BRASS_BRIGHT, 0.72);
          const lx = cx - nx * (halfWidth - 4);
          const ly = cy - ny * (halfWidth - 4);
          const rx = cx + nx * (halfWidth - 4);
          const ry = cy + ny * (halfWidth - 4);
          g.fillRect(lx - 2, ly - 2, 4, 4);
          g.fillRect(rx - 2, ry - 2, 4, 4);
        }

        if (s % 4 === 0) {
          // Subtle compass diamond medallion on the stone centerline
          g.lineStyle(1, COLOR_BRASS_DARK, 0.35);
          drawRegularPolygon(g, cx, cy, 14, 4, 0, false, true);
        }
      }

      // Center brass meridian line
      g.lineStyle(1.2, COLOR_BRASS_DARK, 0.34);
      g.lineBetween(a.x, a.y, b.x, b.y);

      // Inlaid brass lane borders (#80622d)
      g.lineStyle(3, COLOR_BRASS_DARK, 0.92);
      g.lineBetween(a.x - nx * halfWidth, a.y - ny * halfWidth, b.x - nx * halfWidth, b.y - ny * halfWidth);
      g.lineBetween(a.x + nx * halfWidth, a.y + ny * halfWidth, b.x + nx * halfWidth, b.y + ny * halfWidth);

      // Delicate inner hairline brass trim
      g.lineStyle(1, COLOR_BRASS_BRIGHT, 0.38);
      g.lineBetween(
        a.x - nx * (halfWidth - 8),
        a.y - ny * (halfWidth - 8),
        b.x - nx * (halfWidth - 8),
        b.y - ny * (halfWidth - 8),
      );
      g.lineBetween(
        a.x + nx * (halfWidth - 8),
        a.y + ny * (halfWidth - 8),
        b.x + nx * (halfWidth - 8),
        b.y + ny * (halfWidth - 8),
      );
    }

    // Brass end-cap sills on single-lane causeway so top and bottom edges feel framed
    if (drawEndCaps) {
      const first = segments[0];
      const last = segments[segments.length - 1];
      g.lineStyle(3, COLOR_BRASS_DARK, 0.92);
      g.lineBetween(
        first.a.x - first.nx * halfWidth,
        first.a.y - first.ny * halfWidth,
        first.a.x + first.nx * halfWidth,
        first.a.y + first.ny * halfWidth,
      );
      g.lineBetween(
        last.b.x - last.nx * halfWidth,
        last.b.y - last.ny * halfWidth,
        last.b.x + last.nx * halfWidth,
        last.b.y + last.ny * halfWidth,
      );
    }
  }

  private fillRibbonQuad(
    g: Phaser.GameObjects.Graphics,
    a: Vec2,
    b: Vec2,
    nx: number,
    ny: number,
    halfW: number,
  ): void {
    const p0x = a.x - nx * halfW;
    const p0y = a.y - ny * halfW;
    const p1x = a.x + nx * halfW;
    const p1y = a.y + ny * halfW;
    const p2x = b.x + nx * halfW;
    const p2y = b.y + ny * halfW;
    const p3x = b.x - nx * halfW;
    const p3y = b.y - ny * halfW;
    g.fillTriangle(p0x, p0y, p1x, p1y, p2x, p2y);
    g.fillTriangle(p0x, p0y, p2x, p2y, p3x, p3y);
  }

  private drawRiftVortices(
    view: SimWorldView,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const g = this.groundGraphics;
    const t = this.elapsedTime;
    const rifts = this.getLaneRiftPositions(view);
    const waveIntensity = view.phase === 'wave' ? 1 : 0.65;
    const showSpawnCharge =
      view.phase === 'wave' &&
      Number.isFinite(view.phaseRemainingTicks) &&
      view.phaseRemainingTicks > 0 &&
      view.phaseRemainingTicks <= RIFT_SPAWN_CHARGE_WINDOW_TICKS;
    const chargeProgress = showSpawnCharge
      ? clamp(1 - view.phaseRemainingTicks / RIFT_SPAWN_CHARGE_WINDOW_TICKS, 0, 1)
      : 0;
    const finalSecBoost =
      showSpawnCharge && view.phaseRemainingTicks <= SIM_TICK_RATE
        ? clamp(1 - view.phaseRemainingTicks / SIM_TICK_RATE, 0, 1)
        : 0;
    const cullPad = showSpawnCharge ? 116 : 96;

    for (let i = 0; i < rifts.length; i++) {
      const p = rifts[i];
      if (
        p.x < minX - cullPad ||
        p.x > maxX + cullPad ||
        p.y < minY - cullPad ||
        p.y > maxY + cullPad
      ) {
        continue;
      }
      const pulse = Math.sin(t * 3.1 + i) * 0.5 + 0.5;

      // Outer pulsing violet rings
      g.fillStyle(0x280f4a, 0.32 * waveIntensity);
      drawRegularPolygon(g, p.x, p.y, 64 + pulse * 10, 24, 0, true, false);

      g.lineStyle(2, 0x8d42ff, (0.35 + pulse * 0.35) * waveIntensity);
      drawRegularPolygon(g, p.x, p.y, 56 + pulse * 8, 28, 0, false, true);

      // Counter-rotating arcane arcs
      g.lineStyle(2.4, 0xb873ff, 0.72 * waveIntensity);
      for (let arc = 0; arc < 3; arc++) {
        const start = t * 1.35 + (TAU * arc) / 3;
        drawArcPoly(g, p.x, p.y, 42, start, 1.15, 28);
      }

      g.lineStyle(1.8, 0x7c2fe0, 0.85);
      for (let arc = 0; arc < 2; arc++) {
        const start = -t * 1.9 + Math.PI * arc;
        drawArcPoly(g, p.x, p.y, 28, start, 1.4, 24);
      }

      // Obsidian abyss center
      g.fillStyle(0x110521, 0.98);
      drawRegularPolygon(g, p.x, p.y, 24, 16, 0, true, false);
      g.fillStyle(0xd8a3ff, 0.65 + pulse * 0.3);
      drawFourPointStar(g, p.x, p.y, 14 + pulse * 3, 4, t * 0.9, true, false);

      // Orbiting void shards
      g.fillStyle(0xc880ff, 0.85);
      for (let s = 0; s < 4; s++) {
        const a = t * 1.6 + (TAU * s) / 4;
        const sx = p.x + Math.cos(a) * 50;
        const sy = p.y + Math.sin(a) * 50;
        drawRegularPolygon(g, sx, sy, 4.2, 4, a, true, false);
      }

      // In-wave 3s pre-spawn charge telegraph: converging night-tide violet & warning amber-gold
      // dashed rings + 4 centripetal flux rays with smooth final-1s spin acceleration (zero Earcut).
      if (showSpawnCharge) {
        const spinAngle = t * 1.35 + finalSecBoost * finalSecBoost * 1.8 + i * 0.7;
        const outerChargeR = 94 - chargeProgress * 36;
        const innerChargeR = 80 - chargeProgress * 34;
        const purpleAlpha = 0.28 + chargeProgress * 0.62;
        const goldAlpha = 0.24 + chargeProgress * 0.68;

        drawDashedCircle(
          g,
          p.x,
          p.y,
          outerChargeR,
          16,
          spinAngle,
          1.8 + chargeProgress * 1.2,
          0xc084fc,
          purpleAlpha,
        );

        drawDashedCircle(
          g,
          p.x,
          p.y,
          innerChargeR,
          12,
          -spinAngle * 0.85,
          1.4 + chargeProgress * 1.0,
          0xffd27a,
          goldAlpha,
        );

        const rayOuterR = outerChargeR + 14 - chargeProgress * 4;
        const rayInnerR = Math.max(26, innerChargeR - 10);
        g.lineStyle(2.0 + chargeProgress * 0.8, 0xffd27a, 0.36 + chargeProgress * 0.58);
        const rayBaseAngle = spinAngle * 0.6 + Math.PI / 4;
        for (let k = 0; k < 4; k++) {
          const ra = rayBaseAngle + (TAU * k) / 4;
          const ca = Math.cos(ra);
          const sa = Math.sin(ra);
          g.lineBetween(
            p.x + ca * rayOuterR,
            p.y + sa * rayOuterR,
            p.x + ca * rayInnerR,
            p.y + sa * rayInnerR,
          );
        }
      }
    }
  }

  private drawBeaconGroundAura(
    view: SimWorldView,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const beaconPos = this.getBeaconPosition(view);
    if (
      beaconPos.x < minX - 130 ||
      beaconPos.x > maxX + 130 ||
      beaconPos.y < minY - 130 ||
      beaconPos.y > maxY + 130
    ) {
      return;
    }
    const g = this.groundGraphics;
    let hpRatio = 1;
    const beacon = this.unitByIdScratch.get(view.beaconId);
    if (beacon) {
      hpRatio = beacon.maxHp > 0 ? clamp(beacon.hp / beacon.maxHp, 0, 1) : 0;
    }

    const t = this.elapsedTime;
    const pulse = Math.sin(t * 2.4) * 0.5 + 0.5;
    const glowColor = hpRatio > 0.35 ? COLOR_AMBER_GOLD : 0xff9b42;

    g.fillStyle(glowColor, (0.08 + pulse * 0.05) * (0.4 + hpRatio * 0.6));
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 102 + pulse * 8, 28, 0, true, false);

    g.lineStyle(1.6, glowColor, 0.34 + pulse * 0.22);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 76 + pulse * 4, 28, 0, false, true);

    // Slowly rotating outer brass rune diamond
    g.lineStyle(1.5, COLOR_BRASS_BRIGHT, 0.52);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 68, 4, t * 0.35, false, true);
    drawRegularPolygon(g, beaconPos.x, beaconPos.y, 68, 4, t * 0.35 + Math.PI / 4, false, true);
  }

  /**
   * Positional visual cue for Battlefield Doctrine「烽垣共鸣」: draws a subtle brass-gold tether
   * & ground resonance hex under the player hero when standing inside living ally tower
   * (`DOCTRINE_PARAMS.resonanceTowerRadius`, 280px) or captured ally Astral Altar resonance radius
   * (1:1 parity with world.ts).
   */
  private drawBeaconResonanceLink(
    view: SimWorldView,
    playerHero: UnitState,
    towers: readonly UnitState[],
    altarView: AstralAltarView | null,
  ): void {
    if (!playerHero.alive || !hasActiveDoctrine(view, 'beacon_resonance')) {
      return;
    }
    const px = playerHero.pos.x;
    const py = playerHero.pos.y;
    const towerRadius = DOCTRINE_PARAMS.resonanceTowerRadius;
    const towerRadiusSq = towerRadius * towerRadius;

    let bestDistSq = Infinity;
    let anchorX = 0;
    let anchorY = 0;
    let anchorR = 0;

    for (let i = 0; i < towers.length; i++) {
      const tw = towers[i];
      if (!tw.alive || tw.kind !== 'tower' || tw.team !== 'ally') {
        continue;
      }
      const dx = px - tw.pos.x;
      const dy = py - tw.pos.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= towerRadiusSq && dSq < bestDistSq) {
        bestDistSq = dSq;
        anchorX = tw.pos.x;
        anchorY = tw.pos.y;
        anchorR = towerRadius;
      }
    }

    if (altarView !== null && altarView.active && altarView.owner === 'ally') {
      const altarR = altarView.radius + DOCTRINE_PARAMS.resonanceAltarExtraRadius;
      const dx = px - altarView.pos.x;
      const dy = py - altarView.pos.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= altarR * altarR && dSq < bestDistSq) {
        bestDistSq = dSq;
        anchorX = altarView.pos.x;
        anchorY = altarView.pos.y;
        anchorR = altarR;
      }
    }

    if (bestDistSq === Infinity) {
      return;
    }

    const g = this.groundGraphics;
    const t = this.elapsedTime;
    const pulse = Math.sin(t * 3.8) * 0.5 + 0.5;

    // Subtle resonance radius boundary around the active anchor tower/altar
    drawDashedCircle(g, anchorX, anchorY, anchorR, 28, t * 0.25, 1.4, COLOR_AMBER_GOLD, 0.16 + pulse * 0.06);

    // Delicate golden tether linking anchor to hero
    g.lineStyle(2.0, COLOR_AMBER_GOLD, 0.34 + pulse * 0.12);
    g.lineBetween(anchorX, anchorY, px, py);

    // Rotating brass hexagonal resonance ring under hero feet
    g.lineStyle(1.8, 0xffe494, 0.48 + pulse * 0.16);
    drawRegularPolygon(g, px, py, playerHero.radius + 14, 6, t * 0.9, false, true);
  }

  private drawAstralAltar(
    altar: AstralAltarView,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const { x, y } = altar.pos;
    const r = altar.radius;
    const cullPad = r + 32;
    if (x < minX - cullPad || x > maxX + cullPad || y < minY - cullPad || y > maxY + cullPad) {
      return;
    }
    const g = this.groundGraphics;
    const t = this.elapsedTime;
    const pulse = Math.sin(t * 3.2) * 0.5 + 0.5;

    let ringColor = COLOR_BRASS_BRIGHT;
    let fillColor = 0x2b4570;
    let fillAlpha = altar.active ? 0.05 : 0.025;
    if (altar.active) {
      if (altar.owner === 'ally') {
        ringColor = 0x3de09a;
        fillColor = 0x3de09a;
        fillAlpha = 0.065 + pulse * 0.025;
      } else if (altar.owner === 'enemy') {
        ringColor = COLOR_DANGER_RED;
        fillColor = COLOR_DANGER_RED;
        fillAlpha = 0.075 + pulse * 0.03;
      } else if (altar.contested) {
        ringColor = COLOR_AMBER_GOLD;
        fillColor = COLOR_AMBER_GOLD;
        fillAlpha = 0.06 + pulse * 0.035;
      } else if (altar.control > 0) {
        ringColor = 0x6ee7b7;
        fillColor = 0x3de09a;
        fillAlpha = 0.045 + (altar.control / 100) * 0.035;
      } else if (altar.control < 0) {
        ringColor = COLOR_DANGER_RED;
        fillColor = COLOR_DANGER_RED;
        fillAlpha = 0.045 + (Math.abs(altar.control) / 100) * 0.04;
      }
    }

    // Translucent interior tint so heroes & raiders contesting inside remain 100% readable
    g.fillStyle(fillColor, fillAlpha);
    drawRegularPolygon(g, x, y, r, 36, 0, true, false);

    // Base perimeter ring + rotating inner astrolabe ring
    g.lineStyle(altar.active ? 2.4 : 1.5, ringColor, altar.active ? 0.72 : 0.35);
    drawRegularPolygon(g, x, y, r, 36, 0, false, true);
    drawDashedCircle(
      g,
      x,
      y,
      r * 0.72,
      20,
      t * (altar.active && altar.owner === 'enemy' ? -0.9 : 0.55),
      1.4,
      ringColor,
      altar.active ? 0.48 : 0.22,
    );

    // Rotating central astral sigil
    g.lineStyle(1.8, ringColor, altar.active ? 0.65 + pulse * 0.2 : 0.3);
    drawFourPointStar(g, x, y, 24 + pulse * 3, 9, t * 0.7, false, true);

    // Outer clockwise progress or active buff countdown arc (strictly gated on altar.active)
    if (altar.active) {
      const arcR = r + 7;
      if (altar.owner === 'neutral' && Math.abs(altar.control) > 0.5) {
        const frac = clamp(Math.abs(altar.control) / 100, 0, 1);
        const progCol = altar.control > 0 ? 0x3de09a : COLOR_DANGER_RED;
        g.lineStyle(4.0, progCol, 0.94);
        drawArcPoly(g, x, y, arcR, -Math.PI / 2, TAU * frac, 44);
      } else if (altar.owner !== 'neutral' && altar.buffTotalTicks > 0 && altar.buffRemainingTicks > 0) {
        const frac = clamp(altar.buffRemainingTicks / altar.buffTotalTicks, 0, 1);
        g.lineStyle(3.4, ringColor, 0.9);
        drawArcPoly(g, x, y, arcR, -Math.PI / 2, TAU * frac, 44);
      } else if (altar.contested) {
        drawDashedCircle(g, x, y, arcR, 18, t * 1.8, 3.2, COLOR_AMBER_GOLD, 0.65 + pulse * 0.3);
      }
    }
  }

  private drawPrepRiftBeacon(
    view: SimWorldView,
    intel: UpcomingWaveIntel | null,
    altarView: AstralAltarView | null,
  ): void {
    if (view.phase !== 'prep' || intel === null) {
      this.prepRiftLabel?.setVisible(false);
      this.prepBeastLabel?.setVisible(false);
      this.prepAltarLabel?.setVisible(false);
      return;
    }

    const g = this.groundGraphics;
    const t = this.elapsedTime;
    const pulse = Math.sin(t * 3.4) * 0.5 + 0.5;

    // 1. Primary-assault northern rift astrolabe beacon + southward vanguard chevrons
    const showRiftBeacon =
      (view.activeLanes.length > 1 || intel.boss !== null) &&
      (view.activeLanes.length === 0 || view.activeLanes.includes(intel.primaryLane));
    const primaryPts = view.laneWaypoints[intel.primaryLane];
    if (showRiftBeacon && primaryPts && primaryPts.length > 0) {
      const riftPos = primaryPts[0];
      const isBossPrimary = intel.boss !== null && intel.boss.lane === intel.primaryLane;
      const ringColor = isBossPrimary ? 0xd896ff : COLOR_AMBER_GOLD;
      const labelColor = isBossPrimary ? '#f0cbff' : '#ffe29a';

      // Soft celestial ground halo (zero earcut)
      g.fillStyle(ringColor, 0.08 + pulse * 0.05);
      drawRegularPolygon(g, riftPos.x, riftPos.y, 88 + pulse * 8, 28, 0, true, false);

      // Rotating dashed astrolabe ring + counter-rotating inner brass polygon
      drawDashedCircle(
        g,
        riftPos.x,
        riftPos.y,
        76 + pulse * 4,
        isBossPrimary ? 16 : 12,
        t * 0.85,
        isBossPrimary ? 2.8 : 2.2,
        ringColor,
        0.72 + pulse * 0.24,
      );
      g.lineStyle(1.6, COLOR_AMBER_GOLD, 0.56 + pulse * 0.24);
      drawRegularPolygon(
        g,
        riftPos.x,
        riftPos.y,
        64,
        isBossPrimary ? 8 : 6,
        -t * 0.55,
        false,
        true,
      );

      // Animated southward vanguard chevrons from rift toward outer tower (readable even from Frame 0)
      if (primaryPts.length >= 2) {
        const p0 = primaryPts[0];
        const p1 = primaryPts[1];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen > 120) {
          const ang = Math.atan2(dy, dx);
          const flowOffset = (t * 0.42) % 1;
          const wing = isBossPrimary ? 20 : 17;
          const spread = 2.38;
          for (let c = 0; c < 3; c++) {
            const prog = (c / 3 + flowOffset) % 1;
            const frac = 0.22 + prog * 0.72;
            const cx = p0.x + dx * frac;
            const cy = p0.y + dy * frac;
            const edgeFade = Math.sin(prog * Math.PI);
            const alpha = (0.24 + 0.54 * edgeFade) * (0.82 + pulse * 0.18);
            g.lineStyle(isBossPrimary ? 3.0 : 2.4, ringColor, alpha);
            g.beginPath();
            g.moveTo(cx + Math.cos(ang + spread) * wing, cy + Math.sin(ang + spread) * wing);
            g.lineTo(cx, cy);
            g.lineTo(cx + Math.cos(ang - spread) * wing, cy + Math.sin(ang - spread) * wing);
            g.strokePath();
          }
        }
      }

      const riftText = isBossPrimary && intel.boss
        ? `✦ 第${intel.wave}波 首领将临 · ${intel.boss.name}`
        : `✦ 第${intel.wave}波 主攻裂隙`;
      this.prepRiftLabel = this.syncPrepWorldLabel(
        this.prepRiftLabel,
        riftPos.x,
        riftPos.y + 92,
        riftText,
        labelColor,
      );
    } else {
      this.prepRiftLabel?.setVisible(false);
    }

    // 2. Woodland Night-Beast awakening ring (W6 / W12 / W18 prep)
    if (intel.beast !== null) {
      const bx = intel.beast.pos.x;
      const by = intel.beast.pos.y;
      g.fillStyle(0x62e6c5, 0.06 + pulse * 0.04);
      drawRegularPolygon(g, bx, by, 62 + pulse * 6, 24, 0, true, false);
      drawDashedCircle(g, bx, by, 56 + pulse * 4, 12, t * 0.65, 2.0, 0x62e6c5, 0.62 + pulse * 0.28);
      g.lineStyle(1.4, COLOR_AMBER_GOLD, 0.45 + pulse * 0.2);
      drawFourPointStar(g, bx, by, 14 + pulse * 3, 5, t * 0.75, false, true);

      this.prepBeastLabel = this.syncPrepWorldLabel(
        this.prepBeastLabel,
        bx,
        by - 68,
        `✦ 夜幕巨兽将醒 · ${intel.beast.name}`,
        '#8ff5db',
      );
    } else {
      this.prepBeastLabel?.setVisible(false);
    }

    // 3. Twin-Altar contest anticipation ring (W2+ prep before altar activates)
    if (altarView !== null && intel.altarContestActive && !altarView.active) {
      const ax = altarView.pos.x;
      const ay = altarView.pos.y;
      const ar = altarView.radius + 14 + pulse * 4;
      drawDashedCircle(g, ax, ay, ar, 20, -t * 0.65, 2.2, COLOR_AMBER_GOLD, 0.52 + pulse * 0.26);

      const altarText = intel.altarDoubleWave
        ? `✦ 第${intel.wave}波 星坛双路夺坛`
        : `✦ 第${intel.wave}波 星坛开争`;
      this.prepAltarLabel = this.syncPrepWorldLabel(
        this.prepAltarLabel,
        ax,
        ay - altarView.radius - 24,
        altarText,
        '#ffe29a',
      );
    } else {
      this.prepAltarLabel?.setVisible(false);
    }
  }

  private syncPrepWorldLabel(
    existing: Phaser.GameObjects.Text | null,
    x: number,
    y: number,
    textValue: string,
    color: string,
  ): Phaser.GameObjects.Text {
    if (!existing) {
      return this.scene.add
        .text(x, y, textValue, {
          fontFamily: "'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
          fontSize: '13px',
          fontStyle: 'bold',
          color,
          stroke: '#090d1f',
          strokeThickness: 3,
        })
        .setOrigin(0.5, 0.5)
        .setDepth(35)
        .setVisible(true);
    }
    updateTextContentAndColor(existing, textValue, color);
    existing.setPosition(x, y);
    existing.setVisible(true);
    return existing;
  }

  private destroyPrepLabels(): void {
    this.prepRiftLabel?.destroy();
    this.prepRiftLabel = null;
    this.prepBeastLabel?.destroy();
    this.prepBeastLabel = null;
    this.prepAltarLabel?.destroy();
    this.prepAltarLabel = null;
    this.towerPreviewLabel?.destroy();
    this.towerPreviewLabel = null;
  }

  private drawZones(
    zones: readonly ZoneEffectState[],
    currentTick: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const g = this.groundGraphics;
    const t = this.elapsedTime;
    this.activeZoneIdsScratch.clear();

    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      if (zone.remainingTicks <= 0) {
        continue;
      }
      this.activeZoneIdsScratch.add(zone.id);
      if (zone.label === '冠冕碎裂' && Number.isFinite(currentTick)) {
        const safeRem =
          Number.isFinite(zone.remainingTicks) && zone.remainingTicks > 0 ? zone.remainingTicks : 0;
        const safeTotal =
          Number.isFinite(zone.totalTicks) && zone.totalTicks > 0 ? zone.totalTicks : safeRem;
        const elapsedTicks = Math.max(0, safeTotal - safeRem);
        const startTick = currentTick - elapsedTicks;
        const vulnTicks = Math.max(safeTotal, safeRem, CROWN_SHATTER_VULN_TICKS);
        const untilTick = startTick + vulnTicks;
        const prevStart = this.crownShatterStartByBossId.get(zone.sourceId);
        const prevUntil = this.crownShatterUntilByBossId.get(zone.sourceId);
        if (
          prevUntil === undefined ||
          prevStart === undefined ||
          currentTick < prevStart ||
          untilTick > prevUntil
        ) {
          this.crownShatterStartByBossId.set(zone.sourceId, startTick);
          this.crownShatterUntilByBossId.set(zone.sourceId, untilTick);
        }
      }
      const isHexChannelZone = zone.label === '蚀塔咏唱';
      const isCallerPortalZone = zone.label === '唤潮裂隙';
      const pad = isHexChannelZone
        ? Math.max(zone.radius + 16, 420)
        : isCallerPortalZone
          ? Math.max(zone.radius + 16, 260)
          : zone.radius + 16;
      const isVisible =
        zone.pos.x >= minX - pad &&
        zone.pos.x <= maxX + pad &&
        zone.pos.y >= minY - pad &&
        zone.pos.y <= maxY + pad;

      // Mark callout zones as seen BEFORE viewport culling so off-screen zones never fire
      // stale onset bursts / floating callouts seconds later when panned into view.
      const isSanctuaryZone =
        zone.label === '长明庇护' ||
        zone.label === '长明抵挡' ||
        zone.label === '绝境救下' ||
        zone.label === '长明绽放';
      const isIronwallZone =
        zone.label === '裂垣返冷' ||
        zone.label === '磐岩承压' ||
        zone.label === '千钧封岳' ||
        zone.label === '千钧震波' ||
        zone.label === '千钧引爆';
      const isWindplumeZone =
        zone.label === '贯风穿刺' ||
        zone.label === '长风远狙' ||
        zone.label === '顺风加速带';
      const isStarsparkZone =
        zone.label === '陨星预警' ||
        zone.label === '小星陨预警' ||
        zone.label === '陨星焦坑' ||
        zone.label === '小星陨' ||
        zone.label === '余烬星链';
      const isTidebreakerZone =
        zone.label === '破浪斩杀' ||
        zone.label === '饮潮反震' ||
        zone.label === '断潮破盾' ||
        zone.label === '沧海一断';
      const isDuskbellZone =
        zone.label === '余韵镇魂' ||
        zone.label === '鸣铎震波' ||
        zone.label === '青钟护垣' ||
        zone.label === '定音镇魂' ||
        zone.label === '镇垣结界' ||
        zone.label === '巨钟镇岳';
      const isWayweaverZone =
        zone.label === '织星梭' ||
        zone.label === '经纬破防' ||
        zone.label === '经纬缚阵·蓄纹' ||
        zone.label === '经纬缚阵' ||
        zone.label === '缚阵驰援' ||
        zone.label === '巡路策旗' ||
        zone.label === '折纬牵引' ||
        zone.label === '天枢驰援阵' ||
        zone.label === '天枢落阵' ||
        zone.label === '归枢余震';
      const isNightswallowZone =
        zone.label === '衔羽刷新' ||
        zone.label === '双燕穿云' ||
        zone.label === '掠影步' ||
        zone.label === '暗羽幕' ||
        zone.label === '绝影溅射' ||
        zone.label === '孤燕绝影';
      const isAltarZone =
        zone.label === '星坛共鸣' ||
        zone.label === '星坛天矛' ||
        zone.label === '夜潮蚀坛';
      const isCalloutZone =
        isSanctuaryZone ||
        isAltarZone ||
        zone.label === '裂垣返冷' ||
        zone.label === '磐岩承压' ||
        zone.label === '千钧封岳' ||
        zone.label === '千钧引爆' ||
        zone.label === '长风远狙' ||
        zone.label === '陨星焦坑' ||
        zone.label === '余烬星链' ||
        zone.label === '破浪斩杀' ||
        zone.label === '饮潮反震' ||
        zone.label === '断潮破盾' ||
        zone.label === '余韵镇魂' ||
        zone.label === '鸣铎震波' ||
        zone.label === '青钟护垣' ||
        zone.label === '定音镇魂' ||
        zone.label === '巨钟镇岳' ||
        zone.label === '经纬破防' ||
        zone.label === '缚阵驰援' ||
        zone.label === '天枢落阵' ||
        zone.label === '归枢余震' ||
        zone.label === '衔羽刷新' ||
        zone.label === '孤燕绝影' ||
        zone.label === '绝影溅射' ||
        zone.label === '夜隙裂解' ||
        zone.label === '裂解打断' ||
        zone.label === '蚀塔打断' ||
        zone.label === '塔基蚀弱' ||
        zone.label === '夜隙唤潮' ||
        zone.label === '唤潮打断' ||
        zone.label === '冠冕碎裂';
      if (isCalloutZone && !this.seenCalloutZoneIds.has(zone.id)) {
        this.seenCalloutZoneIds.add(zone.id);
        if (!isVisible) {
          continue;
        }
        if (zone.label === '裂垣返冷') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 18,
            endRadius: zone.radius + 24,
            color: 0xf3d08a,
            duration: 0.38,
          });
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0.4,
            startRadius: 14,
            endRadius: 42,
            color: 0xffe8a6,
            duration: 0.28,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 78,
            '★ 聚敌返35%CD!',
            '#ffe082',
            1.22,
            1.22,
            true,
          );
        } else if (zone.label === '磐岩承压') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 24,
            endRadius: zone.radius + 14,
            color: 0xd9a05b,
            duration: 0.36,
          });
        } else if (zone.label === '千钧封岳') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 28,
            endRadius: zone.radius * 0.55,
            color: 0xd9a05b,
            duration: 0.52,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 40,
            endRadius: zone.radius + 18,
            color: 0xf3d08a,
            duration: 0.44,
          });
        } else if (zone.label === '千钧引爆') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 34,
            endRadius: zone.radius * 0.88,
            color: 0xffd166,
            duration: 0.58,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 36,
            endRadius: zone.radius + 32,
            color: 0xfff2b2,
            duration: 0.48,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 84,
            '★ 千钧引爆!',
            '#ffe47a',
            1.34,
            1.4,
            true,
          );
        } else if (zone.label === '长风远狙') {
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: Math.PI / 4,
            startRadius: 12,
            endRadius: Math.max(34, zone.radius * 0.9),
            color: 0xfef08a,
            duration: 0.28,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 54,
            '★ 远狙+20%!',
            '#fef08a',
            1.16,
            1.15,
            true,
          );
        } else if (zone.label === '陨星焦坑') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 28,
            endRadius: zone.radius * 0.72,
            color: 0xf5c443,
            duration: 0.52,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 32,
            endRadius: zone.radius + 28,
            color: 0xfff3b0,
            duration: 0.44,
          });
        } else if (zone.label === '余烬星链') {
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 16,
            endRadius: Math.min(72, zone.radius * 0.52),
            color: 0xfff3b0,
            duration: 0.3,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 余烬连锁!', zone.pos.x, zone.pos.y - 52)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 52,
              '★ 余烬连锁!',
              '#fef08a',
              1.18,
              1.12,
              true,
            );
          }
        } else if (zone.label === '破浪斩杀') {
          this.spawnEffect({
            kind: 'slash',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: this.getHeroFacing(zone.sourceId, -Math.PI / 2),
            startRadius: 24,
            endRadius: Math.max(64, zone.radius * 0.72),
            color: 0xfff3b0,
            duration: 0.3,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 56,
            '★ 破浪斩杀!',
            '#fef08a',
            1.26,
            1.2,
            true,
          );
        } else if (zone.label === '饮潮反震') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 26,
            endRadius: zone.radius + 18,
            color: 0xffba7a,
            duration: 0.38,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 62,
            '★ 饮潮反震!',
            '#ffba7a',
            1.24,
            1.22,
            true,
          );
        } else if (zone.label === '断潮破盾') {
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: Math.PI / 6,
            startRadius: 14,
            endRadius: Math.max(46, zone.radius * 0.85),
            color: 0x7dd3fc,
            duration: 0.32,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 58,
            '★ 断潮破盾!',
            '#7dd3fc',
            1.24,
            1.2,
            true,
          );
        } else if (zone.label === '余韵镇魂') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: zone.radius + 10,
            color: 0x99f6e4,
            duration: 0.3,
          });
        } else if (zone.label === '鸣铎震波') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 18,
            endRadius: Math.max(54, zone.radius * 0.85),
            color: 0x2dd4bf,
            duration: 0.3,
          });
        } else if (zone.label === '青钟护垣') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 28,
            endRadius: zone.radius + 8,
            color: 0x99f6e4,
            duration: 0.34,
          });
        } else if (zone.label === '定音镇魂') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 22,
            endRadius: zone.radius + 14,
            color: 0x2dd4bf,
            duration: 0.34,
          });
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: Math.PI / 4,
            startRadius: 12,
            endRadius: 44,
            color: 0x99f6e4,
            duration: 0.28,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 定音沉默!', zone.pos.x, zone.pos.y - 58)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 58,
              '★ 定音沉默!',
              '#99f6e4',
              1.18,
              1.12,
              true,
            );
          }
        } else if (zone.label === '巨钟镇岳') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 28,
            endRadius: zone.radius * 0.56,
            color: 0x2dd4bf,
            duration: 0.48,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 34,
            endRadius: zone.radius + 22,
            color: 0x99f6e4,
            duration: 0.44,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 巨钟镇岳!', zone.pos.x, zone.pos.y - 76)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 76,
              '★ 巨钟镇岳!',
              '#99f6e4',
              1.26,
              1.24,
              true,
            );
          }
        } else if (zone.label === '经纬破防') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 16,
            endRadius: zone.radius + 8,
            color: 0xa3e635,
            duration: 0.3,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 经纬破防!', zone.pos.x, zone.pos.y - 52)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 52,
              '★ 经纬破防!',
              '#ecfccb',
              1.08,
              0.96,
              false,
            );
          }
        } else if (zone.label === '缚阵驰援') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 24,
            endRadius: zone.radius + 18,
            color: 0xa3e635,
            duration: 0.42,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 缚阵驰援!', zone.pos.x, zone.pos.y - 62)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 62,
              '★ 缚阵驰援!',
              '#ecfccb',
              1.18,
              1.14,
              true,
            );
          }
        } else if (zone.label === '天枢落阵') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 30,
            endRadius: zone.radius * 0.54,
            color: 0xa3e635,
            duration: 0.52,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 36,
            endRadius: zone.radius + 20,
            color: 0xecfccb,
            duration: 0.48,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 天枢驰援阵!', zone.pos.x, zone.pos.y - 76)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 76,
              '★ 天枢驰援阵!',
              '#ecfccb',
              1.26,
              1.26,
              true,
            );
          }
        } else if (zone.label === '归枢余震') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 24,
            endRadius: zone.radius + 16,
            color: COLOR_AMBER_GOLD,
            duration: 0.44,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 归枢余震!', zone.pos.x, zone.pos.y - 70)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 70,
              '★ 归枢余震!',
              '#ecfccb',
              1.2,
              1.16,
              true,
            );
          }
        } else if (zone.label === '衔羽刷新') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 16,
            endRadius: Math.max(48, zone.radius + 14),
            color: 0x38bdf8,
            duration: 0.34,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 衔羽刷新!', zone.pos.x, zone.pos.y - 60)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 60,
              '★ 衔羽刷新!',
              '#a5f3fc',
              1.12,
              0.98,
              true,
            );
          }
        } else if (zone.label === '孤燕绝影') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 22,
            endRadius: Math.max(84, zone.radius + 22),
            color: 0xe0f2fe,
            duration: 0.44,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 孤燕绝影!', zone.pos.x, zone.pos.y - 74)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 74,
              '★ 孤燕绝影!',
              '#e0f2fe',
              1.26,
              1.22,
              true,
            );
          }
        } else if (zone.label === '绝影溅射') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: Math.max(76, zone.radius + 16),
            color: 0xa5f3fc,
            duration: 0.4,
          });
          if (!this.hasRecentNearbyFloatingLabel('★ 绝影溅射!', zone.pos.x, zone.pos.y - 66)) {
            this.spawnFloatingText(
              zone.pos.x,
              zone.pos.y - 66,
              '★ 绝影溅射!',
              '#a5f3fc',
              1.16,
              1.06,
              true,
            );
          }
        } else if (zone.label === '星坛共鸣') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 34,
            endRadius: zone.radius * 0.72,
            color: 0x3de09a,
            duration: 0.6,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 36,
            endRadius: zone.radius + 36,
            color: 0xffe494,
            duration: 0.56,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 78,
            '★ 星坛共鸣!',
            '#8bf7c7',
            1.32,
            1.35,
            true,
          );
        } else if (zone.label === '星坛天矛') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 14,
            endRadius: 34,
            color: 0x6ee7b7,
            duration: 0.28,
          });
        } else if (zone.label === '夜潮蚀坛') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 34,
            endRadius: zone.radius + 34,
            color: COLOR_DANGER_RED,
            duration: 0.56,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 78,
            '⚠ 星坛失守!',
            '#ff7b93',
            1.32,
            1.35,
            true,
          );
        } else if (zone.label === '长明庇护') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 18,
            endRadius: zone.radius + 26,
            color: 0xffe27a,
            duration: 0.56,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 14,
            endRadius: zone.radius + 40,
            color: COLOR_WARM_IVORY,
            duration: 0.44,
          });
        } else if (zone.label === '长明抵挡') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 14,
            endRadius: zone.radius + 20,
            color: 0xffd166,
            duration: 0.28,
          });
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: (zone.id * 0.9) % TAU,
            startRadius: 10,
            endRadius: 34,
            color: 0xfff4c2,
            duration: 0.22,
          });
        } else if (zone.label === '绝境救下') {
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: zone.radius + 34,
            color: 0xffe47a,
            duration: 0.62,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 16,
            endRadius: zone.radius + 48,
            color: 0xfff6d1,
            duration: 0.48,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 84,
            '★ 绝境救下!',
            '#ffe885',
            1.34,
            1.45,
            true,
          );
        } else if (zone.label === '长明绽放') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 16,
            endRadius: zone.radius + 44,
            color: 0x69f0ae,
            duration: 0.54,
          });
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: zone.radius + 26,
            color: 0xffdf7a,
            duration: 0.48,
          });
        } else if (zone.label === '夜隙裂解') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x - 16,
            y: zone.pos.y,
            endX: zone.pos.x - 28,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 10,
            endRadius: 52,
            color: 0xe680ff,
            duration: 0.36,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x + 16,
            y: zone.pos.y,
            endX: zone.pos.x + 28,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 10,
            endRadius: 52,
            color: 0xf4a6ff,
            duration: 0.36,
          });
          this.spawnFloatingText(zone.pos.x, zone.pos.y - 34, '裂解 ×2!', '#f4a8ff', 1.12, 1.05, true);
        } else if (zone.label === '裂解打断') {
          this.spawnFloatingText(zone.pos.x, zone.pos.y - 34, '裂解打断!', '#c7d2ff', 1.05, 0.95, true);
        } else if (zone.label === '蚀塔打断' || zone.label === '唤潮打断') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 12,
            endRadius: 62,
            color: 0x70e4ff,
            duration: 0.34,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 36,
            zone.label === '蚀塔打断' ? '蚀塔打断!' : '唤潮打断!',
            '#8ef2ff',
            1.08,
            0.95,
            true,
          );
        } else if (zone.label === '夜隙唤潮') {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 14,
            endRadius: 68,
            color: 0xa480ff,
            duration: 0.4,
          });
          this.spawnFloatingText(zone.pos.x, zone.pos.y - 42, '唤潮 ×2!', '#ceb8ff', 1.12, 1.05, true);
        } else if (zone.label === '冠冕碎裂') {
          // W20 Eclipse Sovereign crown-shatter burst: golden starburst + crystal shatter sparks (zero danger red)
          this.spawnEffect({
            kind: 'pillar',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 22,
            endRadius: zone.radius + 42,
            color: 0xffd966,
            duration: 0.48,
          });
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 16,
            endRadius: zone.radius + 20,
            color: 0xf5c451,
            duration: 0.42,
          });
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0.2,
            startRadius: 18,
            endRadius: zone.radius * 0.96,
            color: 0xffd966,
            duration: 0.36,
          });
          this.spawnEffect({
            kind: 'spark',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0.2 + Math.PI / 4,
            startRadius: 14,
            endRadius: zone.radius * 0.82,
            color: 0xfff8dc,
            duration: 0.32,
          });
          this.spawnFloatingText(
            zone.pos.x,
            zone.pos.y - 68,
            '★ 冠冕碎裂 · +25%易伤!',
            '#ffe58f',
            1.28,
            1.45,
            true,
          );
        } else {
          this.spawnEffect({
            kind: 'ring',
            x: zone.pos.x,
            y: zone.pos.y,
            endX: zone.pos.x,
            endY: zone.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: zone.radius + 26,
            color: 0xb970ff,
            duration: 0.42,
          });
          this.spawnFloatingText(zone.pos.x, zone.pos.y - 54, '塔基蚀弱!', '#dfb0ff', 1.1, 1.05, true);
        }
      }

      if (!isVisible) {
        continue;
      }

      const total = Math.max(1, zone.totalTicks);
      const remainingRatio = clamp(zone.remainingTicks / total, 0, 1);
      const progress = 1 - remainingRatio;

      // Bespoke translucent expanding ground ripples for Lanternkeeper 3-beat R rescue zones (never red)
      if (isSanctuaryZone || zone.label === '不灭长明') {
        if (zone.label === '不灭长明') {
          const waveR = zone.radius * (0.38 + progress * 0.68);
          g.fillStyle(0xffdf7a, 0.045 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, waveR, 36, 0, true, false);
          g.lineStyle(2.4, 0xffe494, 0.72 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, waveR, 36, 0, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, waveR * 0.88, 24, t * 0.65, 1.3, COLOR_WARM_IVORY, 0.55 * remainingRatio);
          continue;
        }
        const expandR = zone.radius * (0.68 + progress * 0.42);
        if (zone.label === '长明绽放') {
          g.fillStyle(0x69f0ae, 0.12 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 28, 0, true, false);
          g.lineStyle(3.2, 0x69f0ae, 0.92 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 28, 0, false, true);
          g.lineStyle(2.0, 0xffe47a, 0.88 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR * 0.74, 24, t * 0.9, false, true);
        } else if (zone.label === '绝境救下') {
          g.fillStyle(0xffe885, 0.14 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 28, 0, true, false);
          g.lineStyle(3.4, 0xffe47a, 0.96 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 28, 0, false, true);
          g.lineStyle(1.8, COLOR_WARM_IVORY, 0.9 * remainingRatio);
          drawFourPointStar(g, zone.pos.x, zone.pos.y, expandR * 0.56, expandR * 0.2, t * 2.1, false, true);
        } else if (zone.label === '长明抵挡') {
          g.lineStyle(2.8, 0xffd166, 0.92 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 20, 0, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, expandR * 0.82, 8, t * 2.4, 1.6, 0xfff4c2, 0.78 * remainingRatio);
        } else {
          // '长明庇护' cast ground sigil
          g.fillStyle(0xffdf7a, 0.11 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 24, 0, true, false);
          g.lineStyle(2.8, 0xffe694, 0.9 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR, 24, 0, false, true);
          g.lineStyle(1.4, COLOR_WARM_IVORY, 0.72 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, expandR * 0.72, 6, t * 1.1, false, true);
        }
        continue;
      }

      // Bespoke bronze-stone visuals for Ironwall heavy-tank Q / Passive / 3-beat R zones (strictly non-red)
      if (isIronwallZone) {
        const octRot = Math.PI / 8;
        if (zone.label === '千钧封岳') {
          // Beat 1: 300px octagonal stone fortress wall + 8 corner monolith pillars + outer countdown arc
          // Lv12 (totalTicks > 200, i.e. 3.8s = 228 ticks) pulses molten gold during final 0.85s (51 ticks)
          const isLv12Detonating = zone.totalTicks > 200;
          const isMoltenCharge = isLv12Detonating && zone.remainingTicks <= 51;
          const chargePulse = isMoltenCharge ? Math.sin(t * 22) * 0.5 + 0.5 : 0;
          const wallColor = isMoltenCharge
            ? chargePulse > 0.5
              ? 0xffdf7a
              : 0xf7b74c
            : 0xd9a05b;

          g.fillStyle(wallColor, isMoltenCharge ? 0.08 + chargePulse * 0.05 : 0.055);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 8, octRot, true, false);

          // Heavy bronze-stone outer octagonal perimeter + warm ivory inner bevel
          g.lineStyle(isMoltenCharge ? 4.8 : 4.0, wallColor, 0.94);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 8, octRot, false, true);
          g.lineStyle(1.4, 0xfff0c8, isMoltenCharge ? 0.9 : 0.68);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, Math.max(8, zone.radius - 4), 8, octRot, false, true);

          // 8 corner stone monolith pillars with glowing gold capstones
          for (let k = 0; k < 8; k++) {
            const a = octRot + (TAU * k) / 8;
            const px = zone.pos.x + Math.cos(a) * zone.radius;
            const py = zone.pos.y + Math.sin(a) * zone.radius;
            g.fillStyle(0x2a241b, 0.95);
            g.lineStyle(2.0, wallColor, 0.95);
            drawRegularPolygon(g, px, py, 8.5, 4, a + Math.PI / 4, true, true);
            g.fillStyle(isMoltenCharge ? 0xfff3b0 : 0xf3d08a, 0.92);
            drawRegularPolygon(g, px, py, 3.4, 4, a + Math.PI / 4, true, false);
          }

          // Molten pre-detonation converging radial fissures in the last 0.85s of Lv12 R
          if (isMoltenCharge) {
            const innerCrackR = zone.radius * (0.22 + (1 - zone.remainingTicks / 51) * 0.68);
            g.lineStyle(1.8, 0xffe47a, 0.45 + chargePulse * 0.4);
            for (let k = 0; k < 8; k++) {
              const a = octRot + (TAU * k) / 8;
              g.lineBetween(
                zone.pos.x + Math.cos(a) * 26,
                zone.pos.y + Math.sin(a) * 26,
                zone.pos.x + Math.cos(a) * innerCrackR,
                zone.pos.y + Math.sin(a) * innerCrackR,
              );
            }
          }

          // Outer clockwise live countdown arc
          const arcR = zone.radius + 10;
          g.lineStyle(2.2, 0x5c4624, 0.4);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, arcR, 36, 0, false, true);
          g.lineStyle(3.4, isMoltenCharge ? 0xffe885 : 0xf3d08a, 0.96);
          drawArcPoly(g, zone.pos.x, zone.pos.y, arcR, -Math.PI / 2, TAU * remainingRatio, 40);
        } else if (zone.label === '千钧震波') {
          // Beat 2: 0.50s rhythmic concentric stone-wave tremor
          const waveR = zone.radius * (0.28 + progress * 0.72);
          g.lineStyle(3.0, 0xf3d08a, 0.88 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, waveR, 8, octRot, false, true);
          g.lineStyle(1.5, 0xfff0c8, 0.62 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, waveR * 0.82, 8, octRot, false, true);
        } else if (zone.label === '千钧引爆') {
          // Beat 3: Lv12 expiry 8-ray molten-gold tectonic shatter ring
          const burstR = zone.radius * (0.76 + progress * 0.28);
          g.fillStyle(0xffd166, 0.14 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, burstR, 8, octRot, true, false);
          g.lineStyle(4.2, 0xffe47a, 0.96 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, burstR, 8, octRot, false, true);
          g.lineStyle(2.2, 0xfff5cc, 0.9 * remainingRatio);
          for (let k = 0; k < 8; k++) {
            const a = octRot + (TAU * k) / 8;
            g.lineBetween(
              zone.pos.x + Math.cos(a) * 18,
              zone.pos.y + Math.sin(a) * 18,
              zone.pos.x + Math.cos(a) * burstR,
              zone.pos.y + Math.sin(a) * burstR,
            );
          }
        } else if (zone.label === '裂垣返冷') {
          // Q 3+ enemy CD refund: expanding bronze-gold hexagonal flash ring
          const hexR = zone.radius * (0.62 + progress * 0.42);
          g.fillStyle(0xf3d08a, 0.1 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, hexR, 6, t * 1.4, true, false);
          g.lineStyle(3.0, 0xffe082, 0.94 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, hexR, 6, t * 1.4, false, true);
        } else {
          // Passive 10-stack '磐岩承压': 190px stone shockwave ring
          const rockR = zone.radius * (0.42 + progress * 0.6);
          g.fillStyle(0xd9a05b, 0.1 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, rockR, 8, octRot, true, false);
          g.lineStyle(3.2, 0xe8b468, 0.92 * remainingRatio);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, rockR, 8, octRot, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, rockR * 0.78, 12, -t * 1.2, 1.5, 0xfff0c8, 0.72 * remainingRatio);
        }
        continue;
      }

      // Restrained emerald-ivory visuals for Windplume ('贯风穿刺' / '长风远狙' / '顺风加速带')
      if (isWindplumeZone) {
        if (zone.label === '贯风穿刺') {
          // Razor-clean piercing double-chevron wind streak ONLY on actual 4th-shot fire (zero circular bloom!)
          const fg = this.fxGraphics;
          const ang = this.getHeroFacing(zone.sourceId, -Math.PI / 2);
          const cosA = Math.cos(ang);
          const sinA = Math.sin(ang);
          const perpX = -sinA;
          const perpY = cosA;
          const halfLen = 54 + progress * 26;
          const alpha = Math.max(0.2, remainingRatio * 0.92);

          fg.lineStyle(2.4 * remainingRatio + 0.8, 0x6ee7b7, alpha);
          fg.lineBetween(
            zone.pos.x - cosA * halfLen,
            zone.pos.y - sinA * halfLen,
            zone.pos.x + cosA * halfLen,
            zone.pos.y + sinA * halfLen,
          );
          fg.lineStyle(1.4 * remainingRatio + 0.4, 0xfff3d1, alpha);
          fg.lineBetween(
            zone.pos.x - cosA * (halfLen * 0.76),
            zone.pos.y - sinA * (halfLen * 0.76),
            zone.pos.x + cosA * (halfLen * 0.92),
            zone.pos.y + sinA * (halfLen * 0.92),
          );
          // Twin slender forward wind chevrons along the piercing vector
          for (let c = 0; c < 2; c++) {
            const tipDist = halfLen * (0.28 + c * 0.44);
            const wingBack = 12;
            const wingSpread = 7.5 - c * 1.6;
            const tx = zone.pos.x + cosA * tipDist;
            const ty = zone.pos.y + sinA * tipDist;
            const bx = tx - cosA * wingBack;
            const by = ty - sinA * wingBack;
            fg.lineStyle(1.8 * remainingRatio + 0.5, c === 1 ? 0xecfdf5 : 0x86efac, alpha);
            fg.lineBetween(bx + perpX * wingSpread, by + perpY * wingSpread, tx, ty);
            fg.lineBetween(bx - perpX * wingSpread, by - perpY * wingSpread, tx, ty);
          }
        } else if (zone.label === '长风远狙') {
          // Crisp emerald-gold sniper reticle burst on flying / >=450px +20% bonus hit
          const fg = this.fxGraphics;
          const curR = Math.max(18, zone.radius * (0.48 + progress * 0.62));
          const alpha = Math.max(0.24, remainingRatio * 0.95);
          fg.lineStyle(2.6 * remainingRatio + 0.9, 0xfef08a, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 24, 0, false, true);
          fg.lineStyle(1.9 * remainingRatio + 0.7, 0x86efac, alpha);
          drawFourPointStar(fg, zone.pos.x, zone.pos.y, curR * 0.86, curR * 0.24, Math.PI / 4, false, true);
          // Subtle cardinal sniper cross-ticks
          const tickIn = curR * 0.66;
          const tickOut = curR * 1.12;
          fg.lineStyle(1.4, 0xfff3d1, alpha * 0.85);
          fg.lineBetween(zone.pos.x - tickOut, zone.pos.y, zone.pos.x - tickIn, zone.pos.y);
          fg.lineBetween(zone.pos.x + tickIn, zone.pos.y, zone.pos.x + tickOut, zone.pos.y);
          fg.lineBetween(zone.pos.x, zone.pos.y - tickOut, zone.pos.x, zone.pos.y - tickIn);
          fg.lineBetween(zone.pos.x, zone.pos.y + tickIn, zone.pos.x, zone.pos.y + tickOut);
        } else {
          // '顺风加速带' (Lv12 R 4s): ultra-airy non-obstructive emerald dashed ring + light tailwind chevrons
          const tailwindR = Math.max(24, zone.radius * 0.84);
          g.fillStyle(0x86efac, Math.max(0.03, remainingRatio * 0.055));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, tailwindR, 24, 0, true, false);
          drawDashedCircle(
            g,
            zone.pos.x,
            zone.pos.y,
            tailwindR,
            16,
            t * 1.1,
            1.8,
            0x86efac,
            Math.max(0.22, remainingRatio * 0.58),
          );
          const drift = ((t * 28) % 24) - 12;
          g.lineStyle(1.4, 0xdcfce7, Math.max(0.18, remainingRatio * 0.44));
          for (let k = -1; k <= 1; k += 2) {
            const cy = zone.pos.y + k * 14 - drift * 0.45;
            g.lineBetween(zone.pos.x - 10, cy + 5, zone.pos.x, cy - 3);
            g.lineBetween(zone.pos.x + 10, cy + 5, zone.pos.x, cy - 3);
          }
        }
        continue;
      }

      // Bespoke celestial-astrolabe amber visuals for Starspark ('陨星预警' / '小星陨预警' / '陨星焦坑' / '小星陨' / '余烬星链')
      if (isStarsparkZone) {
        if (zone.label === '陨星预警' || zone.label === '小星陨预警') {
          // Converging astrolabe countdown ring + rotating 4-point star + clockwise countdown arc
          // Kept low-alpha & refined so heroes and enemies inside stay unmistakably clear in teamfights
          const isPrimary = zone.label === '陨星预警';
          const outerCol = isPrimary ? 0xf5c443 : 0xfef08a;
          const innerR = Math.max(10, zone.radius * remainingRatio);
          g.fillStyle(outerCol, (isPrimary ? 0.025 : 0.018) + progress * (isPrimary ? 0.022 : 0.016));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 28, 0, true, false);
          g.lineStyle(isPrimary ? 1.6 : 1.3, 0xfff3b0, isPrimary ? 0.42 : 0.34);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 28, 0, false, true);
          // Converging inner impact ring
          g.lineStyle(isPrimary ? 1.6 : 1.2, outerCol, isPrimary ? 0.5 : 0.4);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, innerR, 24, t * 0.8, false, true);
          // Rotating 4-point celestial star in the center
          const starR = Math.max(12, innerR * 0.66);
          g.lineStyle(isPrimary ? 1.3 : 1.1, 0xfff7cc, isPrimary ? 0.4 : 0.32);
          drawFourPointStar(g, zone.pos.x, zone.pos.y, starR, starR * 0.28, t * 2.1, false, true);
          // Outer clockwise live countdown arc
          g.lineStyle(isPrimary ? 2.0 : 1.5, 0xfff3b0, isPrimary ? 0.62 : 0.48);
          drawArcPoly(g, zone.pos.x, zone.pos.y, zone.radius + 4, -Math.PI / 2, TAU * remainingRatio, 36);
        } else if (zone.label === '陨星焦坑' || zone.label === '小星陨') {
          // 3s translucent amber scorched crater + rotating dashed ember ring + rising ember diamonds
          const isPrimary = zone.label === '陨星焦坑';
          const craterR = isPrimary ? zone.radius : zone.radius * (0.7 + progress * 0.34);
          g.fillStyle(0xf5c443, Math.max(0.018, remainingRatio * (isPrimary ? 0.045 : 0.055)));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, craterR, 28, 0, true, false);
          g.fillStyle(0xfff3b0, Math.max(0.012, remainingRatio * 0.032));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, craterR * 0.56, 20, 0, true, false);
          drawDashedCircle(
            g,
            zone.pos.x,
            zone.pos.y,
            craterR,
            18,
            -t * 0.9,
            isPrimary ? 1.8 : 1.5,
            0xf5c443,
            Math.max(0.18, remainingRatio * 0.5),
          );
          g.lineStyle(1.3, 0xfff3b0, Math.max(0.14, remainingRatio * 0.34));
          drawFourPointStar(g, zone.pos.x, zone.pos.y, craterR * 0.44, craterR * 0.15, Math.PI / 4 + t * 0.35, false, true);
          if (isPrimary) {
            for (let e = 0; e < 4; e++) {
              const ea = (TAU * e) / 4 + t * 0.9;
              const dist = craterR * (0.32 + ((e * 0.23 + t * 0.35) % 0.52));
              const ex = zone.pos.x + Math.cos(ea) * dist;
              const ey = zone.pos.y + Math.sin(ea) * dist - ((t * 22 + e * 9) % 14);
              g.fillStyle(0xfff3b0, Math.max(0.16, remainingRatio * 0.58));
              drawRegularPolygon(g, ex, ey, 2.8, 4, t * 3 + e, true, false);
            }
          }
        } else {
          // '余烬星链': 140px gold-ivory 4-point star chain detonation wave on fxGraphics
          const fg = this.fxGraphics;
          const curR = Math.max(22, zone.radius * (0.45 + progress * 0.65));
          const alpha = Math.max(0.18, remainingRatio * 0.64);
          fg.fillStyle(0xfef08a, Math.max(0.02, remainingRatio * 0.055));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 24, 0, true, false);
          fg.lineStyle(2.2 * remainingRatio + 0.8, 0xfff3b0, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 24, 0, false, true);
          fg.lineStyle(1.6 * remainingRatio + 0.6, 0xf5c443, alpha * 0.9);
          drawFourPointStar(fg, zone.pos.x, zone.pos.y, curR * 0.88, curR * 0.24, t * 2.4, false, true);
          fg.lineStyle(1.2, 0xfffbeb, alpha * 0.78);
          drawFourPointStar(fg, zone.pos.x, zone.pos.y, curR * 0.52, curR * 0.16, Math.PI / 4 - t * 2.0, false, true);
        }
        continue;
      }

      // Bespoke bronze-amber & cyan-hex visuals for Tidebreaker ('破浪斩杀' / '饮潮反震' / '断潮破盾' / '沧海一断')
      if (isTidebreakerZone) {
        if (zone.label === '破浪斩杀') {
          // Q2 <35% execute: molten gold-amber expanding wave-slash ring + twin crescent blade arcs
          const fg = this.fxGraphics;
          const curR = Math.max(24, zone.radius * (0.4 + progress * 0.65));
          const alpha = Math.max(0.24, remainingRatio * 0.95);
          fg.fillStyle(0xf2b84b, Math.max(0.04, remainingRatio * 0.13));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 24, 0, true, false);
          fg.lineStyle(3.4 * remainingRatio + 1.0, 0xfff3b0, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 24, 0, false, true);
          const ang = this.getHeroFacing(zone.sourceId, -Math.PI / 2);
          fg.lineStyle(2.8 * remainingRatio + 0.8, 0xffba7a, alpha);
          drawArcPoly(fg, zone.pos.x, zone.pos.y, curR * 0.84, ang - 1.15, 2.3, 24);
          fg.lineStyle(1.8 * remainingRatio + 0.5, 0xfffbeb, alpha * 0.92);
          drawArcPoly(fg, zone.pos.x, zone.pos.y, curR * 0.66, ang - 0.85, 1.7, 20);
        } else if (zone.label === '饮潮反震') {
          // W expiry 190px absorbed-damage recoil burst: bronze-amber expanding surge + counter-rotating dashed ring
          const curR = Math.max(28, zone.radius * (0.38 + progress * 0.66));
          const alpha = Math.max(0.24, remainingRatio * 0.94);
          g.fillStyle(0xe67e22, Math.max(0.04, remainingRatio * 0.11));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 24, 0, true, false);
          g.lineStyle(3.4 * remainingRatio + 1.0, 0xffba7a, alpha);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 24, 0, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, curR * 0.78, 16, -t * 1.8, 2.0, 0xfff3d1, alpha * 0.82);
        } else if (zone.label === '断潮破盾') {
          // R actual shield/shieldbearer break: expanding cyan-white hexagonal shatter ring + 6 fracture rays
          const fg = this.fxGraphics;
          const curR = Math.max(20, zone.radius * (0.42 + progress * 0.68));
          const alpha = Math.max(0.24, remainingRatio * 0.96);
          const hexRot = t * 1.6;
          fg.fillStyle(0x7dd3fc, Math.max(0.05, remainingRatio * 0.14));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 6, hexRot, true, false);
          fg.lineStyle(3.4 * remainingRatio + 1.0, 0x7dd3fc, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 6, hexRot, false, true);
          fg.lineStyle(1.8, 0xe0f2fe, alpha * 0.94);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.66, 6, hexRot + Math.PI / 6, false, true);
          // 6 radial shield-shatter rays bursting outward from the broken hex perimeter
          for (let k = 0; k < 6; k++) {
            const a = hexRot + (TAU * k) / 6;
            fg.lineBetween(
              zone.pos.x + Math.cos(a) * (curR * 0.62),
              zone.pos.y + Math.sin(a) * (curR * 0.62),
              zone.pos.x + Math.cos(a) * (curR * 1.14),
              zone.pos.y + Math.sin(a) * (curR * 1.14),
            );
          }
        } else {
          // '沧海一断' R lane-wide cleave corridor marker: translucent bronze-amber wave surge
          const curR = Math.max(24, zone.radius * (0.72 + progress * 0.28));
          const alpha = Math.max(0.22, remainingRatio * 0.88);
          g.fillStyle(0xe67e22, Math.max(0.03, remainingRatio * 0.085));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 20, 0, true, false);
          g.lineStyle(2.8 * remainingRatio + 0.8, 0xffba7a, alpha);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 20, 0, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, curR * 0.72, 12, t * 1.4, 1.5, 0xfff3d1, alpha * 0.72);
        }
        continue;
      }

      // Restrained bronze-jade (#2DD4BF / #99F6E4) visuals for Duskbell ('镇垣结界' / '巨钟镇岳' / '鸣铎震波' / '青钟护垣' / '定音镇魂' / '余韵镇魂')
      if (isDuskbellZone) {
        if (zone.label === '镇垣结界') {
          // 4.0s Sanctuary: translucent jade-bronze field + rotating dashed rune ring + 6 bronze studs + 0.5s chime pulse + countdown arc
          g.fillStyle(0x2dd4bf, 0.042);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 36, 0, true, false);

          g.lineStyle(2.6, 0x2dd4bf, 0.78);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 36, 0, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, Math.max(12, zone.radius - 10), 24, -t * 0.55, 1.4, 0x99f6e4, 0.52);

          // 6 bronze bell-knot perimeter studs
          for (let k = 0; k < 6; k++) {
            const a = (TAU * k) / 6 + t * 0.12;
            const kx = zone.pos.x + Math.cos(a) * zone.radius;
            const ky = zone.pos.y + Math.sin(a) * zone.radius;
            g.fillStyle(0x13383a, 0.92);
            g.lineStyle(1.6, 0x99f6e4, 0.86);
            drawRegularPolygon(g, kx, ky, 5.5, 4, a + Math.PI / 4, true, true);
          }

          // Subtle 0.5s (30-tick) acoustic resonance ripple synced to sanctuary pulses
          const pulseFrac = (30 - (zone.remainingTicks % 30)) / 30;
          const pulseR = zone.radius * (0.18 + pulseFrac * 0.8);
          g.lineStyle(1.6, 0x99f6e4, 0.42 * (1 - pulseFrac));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, pulseR, 28, 0, false, true);

          // Outer clockwise live countdown arc
          const arcR = zone.radius + 7;
          g.lineStyle(1.6, 0x164e52, 0.36);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, arcR, 36, 0, false, true);
          g.lineStyle(2.6, 0x99f6e4, 0.86);
          drawArcPoly(g, zone.pos.x, zone.pos.y, arcR, -Math.PI / 2, TAU * remainingRatio, 40);
        } else if (zone.label === '巨钟镇岳') {
          // R drop & Lv12 expiry double-toll shockwave on fxGraphics
          const fg = this.fxGraphics;
          const curR = Math.max(28, zone.radius * (0.42 + progress * 0.62));
          const alpha = Math.max(0.22, remainingRatio * 0.88);
          fg.fillStyle(0x2dd4bf, Math.max(0.02, remainingRatio * 0.08));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 28, 0, true, false);
          fg.lineStyle(3.2 * remainingRatio + 0.9, 0x99f6e4, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 28, 0, false, true);
          fg.lineStyle(1.8, COLOR_AMBER_GOLD, alpha * 0.78);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.68, 8, Math.PI / 8, false, true);
          for (let k = 0; k < 6; k++) {
            const a = (TAU * k) / 6 + Math.PI / 6;
            fg.lineStyle(1.4, 0x99f6e4, alpha * 0.66);
            fg.lineBetween(
              zone.pos.x + Math.cos(a) * (curR * 0.56),
              zone.pos.y + Math.sin(a) * (curR * 0.56),
              zone.pos.x + Math.cos(a) * (curR * 1.06),
              zone.pos.y + Math.sin(a) * (curR * 1.06),
            );
          }
        } else if (zone.label === '鸣铎震波') {
          // Q directional acoustic fan wave: twin expanding bronze-jade wave arcs oriented along caster facing
          const fg = this.fxGraphics;
          const ang = this.getHeroFacing(zone.sourceId, -Math.PI / 2);
          const originX = zone.pos.x - Math.cos(ang) * (zone.radius * 0.62);
          const originY = zone.pos.y - Math.sin(ang) * (zone.radius * 0.62);
          const outerR = Math.max(36, zone.radius * (0.72 + progress * 0.96));
          const innerR = outerR * 0.72;
          const alpha = Math.max(0.2, remainingRatio * 0.86);
          fg.lineStyle(3.0 * remainingRatio + 0.8, 0x2dd4bf, alpha);
          drawArcPoly(fg, originX, originY, outerR, ang - 0.62, 1.24, 18);
          fg.lineStyle(1.8 * remainingRatio + 0.5, 0x99f6e4, alpha * 0.9);
          drawArcPoly(fg, originX, originY, innerR, ang - 0.54, 1.08, 14);
        } else if (zone.label === '青钟护垣') {
          // W 260px ally & tower shared shield chime pulse
          const curR = Math.max(32, zone.radius * (0.66 + progress * 0.36));
          const alpha = Math.max(0.18, remainingRatio * 0.76);
          g.fillStyle(0x99f6e4, Math.max(0.015, remainingRatio * 0.045));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 28, 0, true, false);
          g.lineStyle(2.4 * remainingRatio + 0.7, 0x99f6e4, alpha);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 28, 0, false, true);
          g.lineStyle(1.6, 0x2dd4bf, alpha * 0.78);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR * 0.74, 6, t * 0.9, false, true);
        } else if (zone.label === '定音镇魂') {
          // E 150px silence & inward pull chime seal
          const fg = this.fxGraphics;
          const outerR = zone.radius;
          const pullR = Math.max(20, zone.radius * (1 - progress * 0.52));
          const alpha = Math.max(0.22, remainingRatio * 0.88);
          fg.fillStyle(0x2dd4bf, Math.max(0.02, remainingRatio * 0.06));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, outerR, 24, 0, true, false);
          fg.lineStyle(2.4 * remainingRatio + 0.7, 0x2dd4bf, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, outerR, 24, 0, false, true);
          fg.lineStyle(2.0 * remainingRatio + 0.6, 0x99f6e4, alpha * 0.92);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, pullR, 20, -t * 1.4, false, true);
          const tickIn = 14;
          const tickOut = 32;
          fg.lineStyle(1.5, 0x99f6e4, alpha * 0.84);
          fg.lineBetween(zone.pos.x - tickOut, zone.pos.y, zone.pos.x - tickIn, zone.pos.y);
          fg.lineBetween(zone.pos.x + tickIn, zone.pos.y, zone.pos.x + tickOut, zone.pos.y);
          fg.lineBetween(zone.pos.x, zone.pos.y - tickOut, zone.pos.x, zone.pos.y - tickIn);
          fg.lineBetween(zone.pos.x, zone.pos.y + tickIn, zone.pos.x, zone.pos.y + tickOut);
        } else {
          // '余韵镇魂' Passive 175px chime wave
          const curR = Math.max(24, zone.radius * (0.38 + progress * 0.64));
          const alpha = Math.max(0.2, remainingRatio * 0.82);
          g.fillStyle(0x2dd4bf, Math.max(0.015, remainingRatio * 0.05));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 24, 0, true, false);
          g.lineStyle(2.6 * remainingRatio + 0.8, 0x99f6e4, alpha);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 24, 0, false, true);
          g.lineStyle(1.4, 0x2dd4bf, alpha * 0.72);
          drawFourPointStar(g, zone.pos.x, zone.pos.y, curR * 0.44, curR * 0.14, t * 1.8, false, true);
        }
        continue;
      }

      // Restrained celadon-jade (#A3E635 / #ECFCCB) astrolabe visuals for Wayweaver
      if (isWayweaverZone) {
        if (zone.label === '天枢驰援阵') {
          // 4.5s Cross-lane Celestial Astrolabe Array (240px): translucent jade dial + meridian rays + countdown arc
          g.fillStyle(0xa3e635, 0.044);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 36, 0, true, false);
          g.lineStyle(2.6, 0xa3e635, 0.8);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 36, 0, false, true);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, Math.max(18, zone.radius - 12), 24, t * 0.5, 1.4, 0xecfccb, 0.54);
          // Counter-rotating inner compass octagon + 4 cardinal meridian rays
          g.lineStyle(1.5, COLOR_AMBER_GOLD, 0.52);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * 0.56, 8, -t * 0.4, false, true);
          for (let k = 0; k < 4; k++) {
            const a = (TAU * k) / 4;
            g.lineStyle(1.4, 0xecfccb, 0.46);
            g.lineBetween(
              zone.pos.x + Math.cos(a) * (zone.radius * 0.56),
              zone.pos.y + Math.sin(a) * (zone.radius * 0.56),
              zone.pos.x + Math.cos(a) * zone.radius,
              zone.pos.y + Math.sin(a) * zone.radius,
            );
          }
          // 1s pulse ripple + outer clockwise live countdown arc
          const pulseFrac = (60 - (zone.remainingTicks % 60)) / 60;
          g.lineStyle(1.5, 0xecfccb, 0.36 * (1 - pulseFrac));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * (0.2 + pulseFrac * 0.78), 24, 0, false, true);
          const arcR = zone.radius + 7;
          g.lineStyle(2.6, 0xecfccb, 0.86);
          drawArcPoly(g, zone.pos.x, zone.pos.y, arcR, -Math.PI / 2, TAU * remainingRatio, 40);
        } else if (zone.label === '天枢落阵' || zone.label === '归枢余震') {
          // R drop & Lv12 closing convergence shockwave on fxGraphics
          const fg = this.fxGraphics;
          const isClosing = zone.label === '归枢余震';
          const curR = Math.max(28, zone.radius * (0.44 + progress * 0.58));
          const alpha = Math.max(0.22, remainingRatio * 0.9);
          fg.fillStyle(0xa3e635, Math.max(0.02, remainingRatio * 0.08));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 28, 0, true, false);
          fg.lineStyle(3.2 * remainingRatio + 0.8, isClosing ? COLOR_AMBER_GOLD : 0xecfccb, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 28, 0, false, true);
          fg.lineStyle(1.8, 0xa3e635, alpha * 0.84);
          drawFourPointStar(fg, zone.pos.x, zone.pos.y, curR * 0.62, curR * 0.16, t * 1.4, false, true);
        } else if (zone.label === '巡路策旗') {
          // W 5.0s Tactical Star-Banner Field (185px): soft celadon field + dashed border + central banner mast & pennant
          g.fillStyle(0xa3e635, 0.036);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 30, 0, true, false);
          drawDashedCircle(g, zone.pos.x, zone.pos.y, zone.radius, 22, t * 0.42, 2.2, 0xa3e635, 0.72);
          const pulseFrac = (30 - (zone.remainingTicks % 30)) / 30;
          g.lineStyle(1.4, 0xecfccb, 0.34 * (1 - pulseFrac));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * (0.16 + pulseFrac * 0.82), 20, 0, false, true);
          // Central star-banner mast & celadon pennant on fxGraphics (zero earcut: lineBetween + fillTriangle)
          const fg = this.fxGraphics;
          const bx = zone.pos.x;
          const by = zone.pos.y;
          fg.lineStyle(2.4, COLOR_AMBER_GOLD, 0.95);
          fg.lineBetween(bx, by + 6, bx, by - 34);
          const waveX = Math.sin(t * 7.5) * 3.5;
          fg.fillStyle(0xa3e635, 0.9);
          fg.fillTriangle(bx + 1, by - 33, bx + 22 + waveX, by - 25, bx + 1, by - 16);
          fg.lineStyle(1.4, 0xecfccb, 0.92);
          fg.lineBetween(bx + 1, by - 33, bx + 22 + waveX, by - 25);
          fg.lineBetween(bx + 22 + waveX, by - 25, bx + 1, by - 16);
          fg.fillStyle(0xecfccb, 0.98);
          drawFourPointStar(fg, bx, by - 37, 6.5, 2.2, t * 1.2, true, false);
        } else if (zone.label === '经纬缚阵·蓄纹') {
          // Q 0.35s converging astrolabe bind telegraph
          const innerR = Math.max(12, zone.radius * remainingRatio);
          g.fillStyle(0xa3e635, 0.04 + progress * 0.05);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 24, 0, true, false);
          g.lineStyle(2.0, 0xa3e635, 0.72);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, innerR, 20, progress * 0.9, false, true);
          g.lineStyle(2.8, 0xecfccb, 0.9);
          drawArcPoly(g, zone.pos.x, zone.pos.y, zone.radius + 2, -Math.PI / 2, TAU * progress, 32);
          g.lineStyle(1.2, 0xecfccb, 0.55);
          g.lineBetween(zone.pos.x - 16, zone.pos.y, zone.pos.x + 16, zone.pos.y);
          g.lineBetween(zone.pos.x, zone.pos.y - 16, zone.pos.x, zone.pos.y + 16);
        } else if (zone.label === '经纬缚阵' || zone.label === '缚阵驰援') {
          // Q root lock & >=2-target rally burst
          const fg = this.fxGraphics;
          const isRally = zone.label === '缚阵驰援';
          const curR = Math.max(24, zone.radius * (0.52 + progress * 0.52));
          const alpha = Math.max(0.22, remainingRatio * 0.88);
          fg.fillStyle(0xa3e635, Math.max(0.02, remainingRatio * 0.06));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 8, Math.PI / 8, true, false);
          fg.lineStyle(2.8 * remainingRatio + 0.8, isRally ? 0xecfccb : 0xa3e635, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 8, Math.PI / 8, false, true);
          if (isRally) {
            drawDashedCircle(fg, zone.pos.x, zone.pos.y, curR * 1.12, 16, t * 1.6, 1.8, COLOR_AMBER_GOLD, alpha * 0.85);
          }
        } else if (zone.label === '折纬牵引') {
          // E 3-node corridor inward meridian pull rings
          const fg = this.fxGraphics;
          const pullR = Math.max(14, zone.radius * (1 - progress * 0.55));
          const alpha = Math.max(0.2, remainingRatio * 0.84);
          fg.lineStyle(2.2 * remainingRatio + 0.6, 0xa3e635, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, zone.radius, 16, 0, false, true);
          fg.lineStyle(1.8 * remainingRatio + 0.4, 0xecfccb, alpha * 0.9);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, pullR, 12, -t * 1.5, false, true);
        } else {
          // Passive '织星梭' / '经纬破防' star-shuttle ripple
          const curR = Math.max(20, zone.radius * (0.4 + progress * 0.62));
          const alpha = Math.max(0.2, remainingRatio * 0.84);
          g.fillStyle(0xa3e635, Math.max(0.015, remainingRatio * 0.05));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 20, 0, true, false);
          g.lineStyle(2.4 * remainingRatio + 0.6, 0xecfccb, alpha);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR, 20, 0, false, true);
          g.lineStyle(1.4, 0xa3e635, alpha * 0.8);
          drawFourPointStar(g, zone.pos.x, zone.pos.y, curR * 0.48, curR * 0.14, t * 2.0, false, true);
        }
        continue;
      }

      // Ice-cyan (#38BDF8 / #A5F3FC / #E0F2FE) shadow-assassin zero-earcut visuals for Nightswallow
      if (isNightswallowZone) {
        const fg = this.fxGraphics;
        const alpha = Math.max(0.2, remainingRatio * 0.92);
        if (zone.label === '孤燕绝影') {
          // R assassination climax: razor-sharp intersecting X-slash + cold-steel diamond burst
          const curR = Math.max(28, zone.radius * (0.55 + progress * 0.55));
          const slashSpan = curR * 0.92;
          fg.fillStyle(0x38bdf8, Math.max(0.03, remainingRatio * 0.1));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.78, 4, progress * 0.5, true, false);
          fg.lineStyle(3.2 * remainingRatio + 0.8, 0x38bdf8, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 18, 0, false, true);
          fg.lineStyle(3.4 * remainingRatio + 0.9, 0xe0f2fe, alpha);
          fg.lineBetween(
            zone.pos.x - slashSpan,
            zone.pos.y - slashSpan * 0.72,
            zone.pos.x + slashSpan,
            zone.pos.y + slashSpan * 0.72,
          );
          fg.lineBetween(
            zone.pos.x + slashSpan,
            zone.pos.y - slashSpan * 0.72,
            zone.pos.x - slashSpan,
            zone.pos.y + slashSpan * 0.72,
          );
          fg.lineStyle(1.8, 0xa5f3fc, alpha * 0.9);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.58, 4, Math.PI / 4, false, true);
        } else if (zone.label === '绝影溅射') {
          // R Lv.12 kill AoE splash: silver-cyan starburst + 6 radial feather rays
          const curR = Math.max(24, zone.radius * (0.48 + progress * 0.58));
          fg.fillStyle(0xa5f3fc, Math.max(0.02, remainingRatio * 0.08));
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.75, 16, 0, true, false);
          fg.lineStyle(2.8 * remainingRatio + 0.7, 0x38bdf8, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 20, 0, false, true);
          fg.lineStyle(1.6, 0xe0f2fe, alpha * 0.92);
          for (let k = 0; k < 6; k++) {
            const a = progress * 0.7 + (TAU * k) / 6;
            fg.lineBetween(
              zone.pos.x + Math.cos(a) * curR * 0.34,
              zone.pos.y + Math.sin(a) * curR * 0.34,
              zone.pos.x + Math.cos(a) * curR * 1.04,
              zone.pos.y + Math.sin(a) * curR * 1.04,
            );
          }
        } else if (zone.label === '暗羽幕') {
          // E silence smoke-feather veil: midnight-cyan hex field + orbiting feather shards
          const pulse = Math.sin(t * 7.2 + zone.id) * 0.5 + 0.5;
          g.fillStyle(0x0c2438, Math.max(0.08, remainingRatio * 0.22));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 18, 0, true, false);
          drawDashedCircle(
            g,
            zone.pos.x,
            zone.pos.y,
            zone.radius,
            20,
            -t * 1.15,
            2.2,
            0x38bdf8,
            Math.max(0.28, remainingRatio * (0.72 + pulse * 0.2)),
          );
          g.lineStyle(1.4, 0xa5f3fc, Math.max(0.22, remainingRatio * 0.68));
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * 0.54, 6, t * 0.9, false, true);
          for (let k = 0; k < 4; k++) {
            const a = t * 1.65 + (TAU * k) / 4;
            const fx = zone.pos.x + Math.cos(a) * (zone.radius * 0.78);
            const fy = zone.pos.y + Math.sin(a) * (zone.radius * 0.78);
            fg.fillStyle(0xa5f3fc, Math.max(0.24, remainingRatio * 0.85));
            drawRegularPolygon(fg, fx, fy, 4.5, 4, a, true, false);
          }
        } else if (zone.label === '双燕穿云') {
          // Q twin-feather cross-hit: crisp twin diagonal slash + core star glint
          const curR = Math.max(20, zone.radius * (0.5 + progress * 0.55));
          const span = curR * 0.85;
          fg.lineStyle(2.6 * remainingRatio + 0.6, 0x38bdf8, alpha);
          fg.lineBetween(zone.pos.x - span, zone.pos.y - span * 0.55, zone.pos.x + span, zone.pos.y + span * 0.55);
          fg.lineBetween(zone.pos.x + span, zone.pos.y - span * 0.55, zone.pos.x - span, zone.pos.y + span * 0.55);
          fg.lineStyle(1.5, 0xe0f2fe, alpha);
          drawFourPointStar(fg, zone.pos.x, zone.pos.y, curR * 0.46, curR * 0.14, t * 2.4, false, true);
        } else if (zone.label === '衔羽刷新') {
          // W kill-reset swallowtail burst: expanding double cyan ring + 4 wing sparks
          const curR = Math.max(22, zone.radius * (0.45 + progress * 0.68));
          fg.lineStyle(2.8 * remainingRatio + 0.6, 0xa5f3fc, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 16, 0, false, true);
          fg.lineStyle(1.6, 0x38bdf8, alpha * 0.85);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.66, 4, Math.PI / 4 + progress * 0.8, false, true);
          for (let k = 0; k < 4; k++) {
            const a = Math.PI / 4 + (TAU * k) / 4;
            fg.lineBetween(
              zone.pos.x + Math.cos(a) * curR * 0.52,
              zone.pos.y + Math.sin(a) * curR * 0.52,
              zone.pos.x + Math.cos(a) * curR * 1.12,
              zone.pos.y + Math.sin(a) * curR * 1.12,
            );
          }
        } else {
          // W '掠影步' shadowstep afterimage diamond
          const curR = Math.max(18, zone.radius * (0.42 + progress * 0.6));
          fg.lineStyle(2.2 * remainingRatio + 0.5, 0x38bdf8, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 4, progress * 0.5, false, true);
          fg.lineStyle(1.3, 0xe0f2fe, alpha * 0.78);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.62, 12, 0, false, true);
        }
        continue;
      }

      // Astral Altar capture & Sky-Lance burst visuals
      if (isAltarZone) {
        const fg = this.fxGraphics;
        const curR = Math.max(22, zone.radius * (0.48 + progress * 0.58));
        const alpha = Math.max(0.22, remainingRatio * 0.9);
        if (zone.label === '星坛共鸣') {
          fg.lineStyle(3.2 * remainingRatio + 0.8, 0x3de09a, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 28, 0, false, true);
          fg.lineStyle(1.8, COLOR_AMBER_GOLD, alpha * 0.85);
          drawFourPointStar(fg, zone.pos.x, zone.pos.y, curR * 0.58, curR * 0.18, t * 1.5, false, true);
        } else if (zone.label === '星坛天矛') {
          fg.lineStyle(2.4 * remainingRatio + 0.6, 0x6ee7b7, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.8, 16, 0, false, true);
          fg.lineStyle(1.8, 0xffe494, alpha);
          fg.lineBetween(zone.pos.x, zone.pos.y - 120, zone.pos.x, zone.pos.y);
        } else {
          // '夜潮蚀坛' danger-red corruption burst
          fg.lineStyle(3.4 * remainingRatio + 0.8, COLOR_DANGER_RED, alpha);
          drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 28, 0, false, true);
          drawDashedCircle(fg, zone.pos.x, zone.pos.y, curR * 0.76, 16, -t * 1.8, 1.8, 0xff9eb0, alpha * 0.8);
        }
        continue;
      }

      // Battlefield Doctrine:「连弩哨塔」every-4th-shot golden crossbow shockwave splash
      if (zone.label === '连弩溅射') {
        const fg = this.fxGraphics;
        const curR = Math.max(16, zone.radius * (0.46 + progress * 0.58));
        const alpha = Math.max(0.2, remainingRatio * 0.92);
        fg.fillStyle(COLOR_AMBER_GOLD, Math.max(0.03, remainingRatio * 0.1));
        drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR * 0.72, 12, progress * 0.6, true, false);
        fg.lineStyle(2.6 * remainingRatio + 0.6, COLOR_AMBER_GOLD, alpha);
        drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 16, 0, false, true);
        fg.lineStyle(1.6, 0xfff0b3, alpha * 0.9);
        drawFourPointStar(
          fg,
          zone.pos.x,
          zone.pos.y,
          curR * 0.64,
          curR * 0.16,
          Math.PI / 4 + progress * 0.8,
          false,
          true,
        );
        continue;
      }

      // W20 Eclipse Sovereign 「冠冕碎裂」 golden crown-shatter ripple & fracture shards (ally burst window, zero danger red)
      if (zone.label === '冠冕碎裂') {
        const fg = this.fxGraphics;
        const curR = Math.max(24, zone.radius * (0.46 + progress * 0.68));
        const alpha = Math.max(0.22, remainingRatio * 0.95);
        g.fillStyle(0xffd966, Math.max(0.03, remainingRatio * 0.13));
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, curR * 0.86, 20, 0, true, false);
        fg.lineStyle(3.2 * remainingRatio + 0.8, 0xffd966, alpha);
        drawRegularPolygon(fg, zone.pos.x, zone.pos.y, curR, 20, progress * 0.35, false, true);
        fg.lineStyle(1.8, 0xfff8dc, alpha * 0.92);
        drawFourPointStar(
          fg,
          zone.pos.x,
          zone.pos.y,
          curR * 0.72,
          curR * 0.22,
          Math.PI / 4 + progress * 0.9,
          false,
          true,
        );
        for (let k = 0; k < 6; k++) {
          const a = (TAU * k) / 6 + progress * 0.25;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const pa = -sa;
          const pb = ca;
          const r0 = curR * 0.34;
          const rMid = curR * 0.68;
          const r1 = curR * 1.06;
          const jag = (k % 2 === 0 ? 1 : -1) * 5.5;
          const mx = zone.pos.x + ca * rMid + pa * jag;
          const my = zone.pos.y + sa * rMid + pb * jag;
          fg.lineStyle(2.0 * remainingRatio + 0.5, k % 2 === 0 ? 0xf5c451 : 0xfff8dc, alpha);
          fg.lineBetween(zone.pos.x + ca * r0, zone.pos.y + sa * r0, mx, my);
          fg.lineBetween(mx, my, zone.pos.x + ca * r1, zone.pos.y + sa * r1);
          const shardX = zone.pos.x + ca * (curR * (0.76 + progress * 0.34));
          const shardY = zone.pos.y + sa * (curR * (0.76 + progress * 0.34));
          fg.fillStyle(k % 2 === 0 ? 0xffd966 : 0xfff8dc, alpha * 0.92);
          drawRegularPolygon(
            fg,
            shardX,
            shardY,
            4.4 * remainingRatio + 1.4,
            4,
            a + progress * 2.2,
            true,
            false,
          );
        }
        continue;
      }

      const isDelayedDetonation =
        (zone.detonateDamage !== undefined && zone.detonateDamage > 0) ||
        (zone.detonateRootTicks !== undefined && zone.detonateRootTicks > 0) ||
        (zone.isDangerToPlayer && !zone.dps && !zone.slowMagnitude && total >= 30);

      // STRICT ART RULE: Red outline (0xff3b5c) ONLY when zone.isDangerToPlayer === true!
      const safeColor = zone.isDangerToPlayer
        ? COLOR_DANGER_RED
        : sanitizeNonDangerColor(zone.color);
      // Keep interior translucent so units inside stay completely readable; brighten edges only for danger zones
      if (zone.isDangerToPlayer) {
        const fillAlpha = isDelayedDetonation ? 0.05 + progress * 0.06 : 0.06;
        g.fillStyle(safeColor, fillAlpha);
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 36, 0, true, false);
        g.lineStyle(3.5, safeColor, 0.96);
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 36, 0, false, true);
        g.lineStyle(1.3, 0xff9bb0, 0.72);
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, Math.max(4, zone.radius - 2.5), 36, 0, false, true);
      } else {
        // Restrained single-ring fading contour for auxiliary friendly skill/trail zones so multi-hero teamfights stay crisp
        const isPersistentTrail = total >= 60;
        const friendlyFillAlpha = Math.max(0.02, remainingRatio * (isPersistentTrail ? 0.04 : 0.055));
        const friendlyEdgeAlpha = clamp(0.24 + remainingRatio * 0.38, 0.2, 0.62);
        g.fillStyle(safeColor, friendlyFillAlpha);
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 28, 0, true, false);
        if (isPersistentTrail) {
          drawDashedCircle(g, zone.pos.x, zone.pos.y, zone.radius, 18, t * 0.7, 1.7, safeColor, friendlyEdgeAlpha);
        } else {
          g.lineStyle(2.0, safeColor, friendlyEdgeAlpha);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius, 28, 0, false, true);
        }
      }

      if (zone.isDangerToPlayer) {
        // Inner warning tick ring for dangerous enemy zones
        drawDashedCircle(g, zone.pos.x, zone.pos.y, Math.max(8, zone.radius - 8), 16, t * 1.4, 1.5, COLOR_DANGER_RED, 0.72);

        // Phase-3 Spire-Hexer danger-red siphon tether beam connecting caster -> targeted tower
        if (isHexChannelZone) {
          const casterPos = this.unitByIdScratch.get(zone.sourceId)?.pos;
          if (casterPos) {
            const fg = this.fxGraphics;
            const beamPulse = Math.sin(t * 14 + zone.id) * 0.5 + 0.5;
            const tx = zone.pos.x;
            const ty = zone.pos.y - 9;
            // Pulsing danger-red focus ring around channeling Hexer so player spots who to interrupt
            drawDashedCircle(fg, casterPos.x, casterPos.y, 28, 12, -t * 2.2, 2.6, COLOR_DANGER_RED, 0.75 + beamPulse * 0.25);
            // Outer glow beam + luminous inner danger-red tether
            fg.lineStyle(6.5, COLOR_DANGER_RED, 0.34 + beamPulse * 0.22);
            fg.lineBetween(casterPos.x, casterPos.y, tx, ty);
            fg.lineStyle(2.4, 0xffc2ce, 0.94);
            fg.lineBetween(casterPos.x, casterPos.y, tx, ty);
            // 3 animated energy beads flowing from Hexer toward the targeted tower
            for (let b = 0; b < 3; b++) {
              const frac = (t * 1.35 + b / 3) % 1;
              const bx = casterPos.x + (tx - casterPos.x) * frac;
              const by = casterPos.y + (ty - casterPos.y) * frac;
              fg.fillStyle(COLOR_DANGER_RED, 0.95);
              drawRegularPolygon(fg, bx, by, 5.2, 4, t * 4, true, false);
              fg.fillStyle(0xffe0e6, 0.96);
              drawRegularPolygon(fg, bx, by, 2.3, 4, t * 4, true, false);
            }
          }
        } else if (isCallerPortalZone) {
          // Phase-3b Summoner danger-red summoning portal vortex + caster channel thread
          const casterPos = this.unitByIdScratch.get(zone.sourceId)?.pos;
          const vortexPulse = Math.sin(t * 12 + zone.id) * 0.5 + 0.5;
          g.fillStyle(0x210828, 0.65);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * (0.48 + progress * 0.2), 6, -t * 1.8, true, false);
          g.lineStyle(2.2, COLOR_DANGER_RED, 0.85 + vortexPulse * 0.15);
          drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * 0.62, 6, t * 2.1, false, true);
          if (casterPos) {
            const fg = this.fxGraphics;
            drawDashedCircle(fg, casterPos.x, casterPos.y, 28, 12, t * 2.0, 2.4, COLOR_DANGER_RED, 0.72 + vortexPulse * 0.25);
            fg.lineStyle(4.2, COLOR_DANGER_RED, 0.4 + vortexPulse * 0.2);
            fg.lineBetween(casterPos.x, casterPos.y, zone.pos.x, zone.pos.y);
            fg.lineStyle(1.8, 0xffccd6, 0.92);
            fg.lineBetween(casterPos.x, casterPos.y, zone.pos.x, zone.pos.y);
          }
        }
      } else if (zone.label === '塔基蚀弱') {
        // Rotating dark-violet 6-point fracture sigil on hexed tower (-35% AS / +25% dmg taken)
        g.lineStyle(2.2, 0xd49eff, 0.86);
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, zone.radius * 0.86, 6, t * 0.85, false, true);
        drawDashedCircle(g, zone.pos.x, zone.pos.y, zone.radius + 7, 14, -t * 1.15, 1.6, 0x9b4dff, 0.78);
      }

      if (isDelayedDetonation) {
        // Converging telegraph ring + sweeping progress arc for delayed impacts (e.g., R meteor)
        const innerR = Math.max(8, zone.radius * remainingRatio);
        g.lineStyle(2.2, safeColor, 0.75);
        drawRegularPolygon(g, zone.pos.x, zone.pos.y, innerR, 28, 0, false, true);

        g.lineStyle(3.8, zone.isDangerToPlayer ? COLOR_DANGER_RED : COLOR_WARM_IVORY, 0.95);
        drawArcPoly(g, zone.pos.x, zone.pos.y, zone.radius + 3.5, -Math.PI / 2, TAU * progress, 44);

        // Subtle center star reticle
        g.lineStyle(1.4, zone.isDangerToPlayer ? COLOR_DANGER_RED : COLOR_WARM_IVORY, 0.62);
        drawFourPointStar(g, zone.pos.x, zone.pos.y, 12, 4, t * 2.2, false, true);
      } else {
        // Persistent zone: remaining duration arc + subtle inner ring (restrained alpha for friendly zones)
        g.lineStyle(zone.isDangerToPlayer ? 2.5 : 1.5, safeColor, zone.isDangerToPlayer ? 0.9 : 0.42);
        drawArcPoly(
          g,
          zone.pos.x,
          zone.pos.y,
          zone.radius + 2,
          -Math.PI / 2,
          TAU * remainingRatio,
          36,
        );

        drawDashedCircle(g, zone.pos.x, zone.pos.y, zone.radius * 0.62, 12, -t * 0.8, 1, safeColor, zone.isDangerToPlayer ? 0.4 : 0.24);
      }
    }

    if (this.seenCalloutZoneIds.size > 0) {
      for (const id of this.seenCalloutZoneIds) {
        if (!this.activeZoneIdsScratch.has(id)) {
          this.seenCalloutZoneIds.delete(id);
        }
      }
    }
    this.activeZoneIdsScratch.clear();

    if (this.crownShatterUntilByBossId.size > 0) {
      for (const [bossId, untilTick] of this.crownShatterUntilByBossId.entries()) {
        const startTick = this.crownShatterStartByBossId.get(bossId) ?? -Infinity;
        if (!Number.isFinite(currentTick) || untilTick <= currentTick || currentTick < startTick) {
          this.crownShatterStartByBossId.delete(bossId);
          this.crownShatterUntilByBossId.delete(bossId);
        }
      }
    }
  }

  private drawAimPreview(preview: AimPreviewState): void {
    const g = this.groundGraphics;
    const color = sanitizeNonDangerColor(preview.color ?? COLOR_AMBER_GOLD);
    const alpha = clamp(preview.alpha ?? 0.36, 0.08, 0.85);

    if (preview.range > 0) {
      g.fillStyle(color, alpha * 0.14);
      drawRegularPolygon(g, preview.origin.x, preview.origin.y, preview.range, 36, 0, true, false);
      drawDashedCircle(g, preview.origin.x, preview.origin.y, preview.range, 36, this.elapsedTime * 0.4, 1.5, color, alpha);
    }

    const tx = preview.targetPos.x;
    const ty = preview.targetPos.y;
    if (preview.targetType === 'direction' && preview.range > 0) {
      // Pure zero-earcut directional corridor footprint (2 fillTriangles + crisp side rails + forward tip chevron)
      const ox = preview.origin.x;
      const oy = preview.origin.y;
      const rawDx = tx - ox;
      const rawDy = ty - oy;
      const rawLen = Math.hypot(rawDx, rawDy);
      const dirX = rawLen > 1e-4 ? rawDx / rawLen : 0;
      const dirY = rawLen > 1e-4 ? rawDy / rawLen : -1;
      const perpX = -dirY;
      const perpY = dirX;
      const len = preview.range;
      const rawWidth =
        preview.corridorWidth !== undefined && Number.isFinite(preview.corridorWidth)
          ? preview.corridorWidth
          : 56;
      const halfW = Math.max(18, rawWidth * 0.5);
      const ex = ox + dirX * len;
      const ey = oy + dirY * len;

      const x0L = ox + perpX * halfW;
      const y0L = oy + perpY * halfW;
      const x0R = ox - perpX * halfW;
      const y0R = oy - perpY * halfW;
      const x1L = ex + perpX * halfW;
      const y1L = ey + perpY * halfW;
      const x1R = ex - perpX * halfW;
      const y1R = ey - perpY * halfW;

      g.fillStyle(color, alpha * 0.24);
      g.fillTriangle(x0L, y0L, x0R, y0R, x1L, y1L);
      g.fillTriangle(x0R, y0R, x1R, y1R, x1L, y1L);

      g.lineStyle(1.8, color, Math.min(0.92, alpha * 1.45));
      g.lineBetween(x0L, y0L, x1L, y1L);
      g.lineBetween(x0R, y0R, x1R, y1R);
      g.lineBetween(x0L, y0L, x0R, y0R);
      g.lineBetween(x1L, y1L, x1R, y1R);

      // Subtle center guide axis & forward directional tip chevron
      if (len > 32) {
        g.lineStyle(1.2, COLOR_WARM_IVORY, Math.min(0.75, alpha * 1.15));
        g.lineBetween(ox + dirX * 16, oy + dirY * 16, ex - dirX * 12, ey - dirY * 12);
      }
      const chevBackX = ex - dirX * 18;
      const chevBackY = ey - dirY * 18;
      const chevWing = Math.min(halfW * 0.65, 28);
      g.lineStyle(2.0, COLOR_WARM_IVORY, Math.min(0.9, alpha * 1.55));
      g.lineBetween(chevBackX + perpX * chevWing, chevBackY + perpY * chevWing, ex, ey);
      g.lineBetween(chevBackX - perpX * chevWing, chevBackY - perpY * chevWing, ex, ey);
    }

    if (preview.aoeRadius !== undefined && preview.aoeRadius > 0) {
      g.fillStyle(color, alpha * 0.28);
      drawRegularPolygon(g, tx, ty, preview.aoeRadius, 28, 0, true, false);
      g.lineStyle(1.8, color, alpha * 1.4);
      drawRegularPolygon(g, tx, ty, preview.aoeRadius, 28, 0, false, true);
    }

    // Clean brass cursor reticle
    g.lineStyle(1.4, COLOR_WARM_IVORY, Math.min(0.85, alpha * 1.6));
    drawRegularPolygon(g, tx, ty, 10, 16, 0, false, true);
    g.lineBetween(tx - 15, ty, tx - 6, ty);
    g.lineBetween(tx + 6, ty, tx + 15, ty);
    g.lineBetween(tx, ty - 15, tx, ty - 6);
    g.lineBetween(tx, ty + 6, tx, ty + 15);
  }

  private drawBeaconUnit(unit: UnitState): void {
    const g = this.unitGraphics;
    const x = unit.pos.x;
    const y = unit.pos.y;
    const r = Math.max(unit.radius, 42);
    const t = this.elapsedTime;
    const pulse = Math.sin(t * 3.4) * 0.5 + 0.5;
    const hpRatio = unit.maxHp > 0 ? clamp(unit.hp / unit.maxHp, 0, 1) : 0;

    // Ground shadow
    g.fillStyle(0x050814, 0.55);
    drawPolyEllipse(g, x, y + r * 0.32, r * 2.25, r * 1.35, 14, true, false);

    // Outer brass citadel octagon
    g.fillStyle(0x2c2218, 1);
    drawRegularPolygon(g, x, y, r, 8, Math.PI / 8, true, false);
    g.lineStyle(3, COLOR_BRASS_BRIGHT, 0.95);
    drawRegularPolygon(g, x, y, r, 8, Math.PI / 8, false, true);

    // Warm concentric fire rings
    g.lineStyle(2.5, COLOR_AMBER_GOLD, 0.72 + pulse * 0.25);
    drawRegularPolygon(g, x, y, r * 0.74, 18, 0, false, true);
    g.lineStyle(1.8, 0xffe08a, 0.65);
    drawRegularPolygon(g, x, y, r * 0.52, 16, 0, false, true);

    // 4 corner brass pylons
    g.fillStyle(COLOR_BRASS_BRIGHT, 0.95);
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + (Math.PI * i) / 2;
      drawRegularPolygon(g, x + Math.cos(a) * (r * 0.84), y + Math.sin(a) * (r * 0.84), 5, 8, 0, true, false);
    }

    // Rotating inner rune diamond & glowing beacon flame core
    const flameColor = unit.alive ? (hpRatio > 0.3 ? COLOR_AMBER_GOLD : 0xff9b42) : 0x454e6b;
    g.fillStyle(flameColor, unit.alive ? 0.92 : 0.45);
    drawRegularPolygon(g, x, y, r * 0.42, 4, t * 0.75, true, false);
    g.lineStyle(2, COLOR_WARM_IVORY, unit.alive ? 0.9 : 0.3);
    drawRegularPolygon(g, x, y, r * 0.42, 4, t * 0.75, false, true);

    if (unit.alive) {
      g.fillStyle(COLOR_WARM_IVORY, 0.88 + pulse * 0.12);
      drawFourPointStar(g, x, y, r * (0.28 + pulse * 0.04), r * 0.11, -t * 0.6, true, false);
    }

    // Overhead Beacon HP + Shield bar + crisp structure label
    this.drawOverheadBar(x, y - r - 18, 100, 8, unit.hp, unit.maxHp, unit.shield, 0xf2b84b);
    this.syncUnitLabel(unit.id, x, y - r - 31, unit.name || '烽火台', '#ffe296');
  }

  private drawTowerStaticChassis(
    g: Phaser.GameObjects.Graphics,
    x: number,
    y: number,
    ty: number,
    r: number,
    towerLv: 1 | 2 | 3,
  ): void {
    // Architectural drop shadow
    g.fillStyle(0x040712, 0.62);
    drawPolyEllipse(g, x, y + r * 0.34, r * 2.45, r * 1.42, 12, true, false);

    // 4 heavy diagonal corner buttress pillars (makes it unmistakably read as a fortress watchtower)
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + (Math.PI * i) / 2;
      const bx = x + Math.cos(a) * (r * 0.9);
      const by = y + Math.sin(a) * (r * 0.9);
      g.fillStyle(0x2a2420, 1);
      g.lineStyle(2, COLOR_BRASS_BRIGHT, 0.95);
      drawRegularPolygon(g, bx, by, r * 0.34, 4, a, true, true);
      g.fillStyle(COLOR_AMBER_GOLD, 0.78);
      drawRegularPolygon(g, bx, by, 3.2, 6, 0, true, false);
    }

    // Base stone-and-brass fortress plinth
    g.fillStyle(0x232028, 1);
    drawRegularPolygon(g, x, y, r * 0.92, 8, Math.PI / 8, true, false);
    g.lineStyle(3, towerLv >= 2 ? 0xffe494 : COLOR_BRASS_BRIGHT, 0.98);
    drawRegularPolygon(g, x, y, r * 0.92, 8, Math.PI / 8, false, true);

    // Lv.2 / Lv.3 fortified bastion outer bezel & 4 cardinal brass buttress chevrons (zero earcut)
    if (towerLv >= 2) {
      g.lineStyle(towerLv >= 3 ? 2.2 : 1.7, towerLv >= 3 ? 0xfff3c4 : 0xffe494, 0.88);
      drawRegularPolygon(g, x, y, r * 1.03, 8, Math.PI / 8, false, true);
      const spurInner = r * 0.92;
      const spurTip = r * (towerLv >= 3 ? 1.18 : 1.12);
      const wingSpread = 0.2;
      g.lineStyle(2.0, towerLv >= 3 ? 0xfff3c4 : 0xffdc7a, 0.92);
      for (let i = 0; i < 4; i++) {
        const a = (Math.PI * i) / 2;
        const tipX = x + Math.cos(a) * spurTip;
        const tipY = y + Math.sin(a) * spurTip;
        g.lineBetween(
          x + Math.cos(a - wingSpread) * spurInner,
          y + Math.sin(a - wingSpread) * spurInner,
          tipX,
          tipY,
        );
        g.lineBetween(
          x + Math.cos(a + wingSpread) * spurInner,
          y + Math.sin(a + wingSpread) * spurInner,
          tipX,
          tipY,
        );
      }
    }

    // Elevated central turret spire shadow & cylinder (brightens with fortification rank)
    g.fillStyle(0x0a0d1c, 0.72);
    drawRegularPolygon(g, x, y + 1, r * 0.68, 14, 0, true, false);
    g.fillStyle(0x3a3228, 1);
    g.lineStyle(2.6, towerLv >= 3 ? 0xfff0b3 : towerLv === 2 ? 0xffdb70 : COLOR_AMBER_GOLD, 0.96);
    drawRegularPolygon(g, x, ty, r * 0.66, 16, 0, true, true);

    // 8 crenellated brass battlements around the watchtower crown
    g.fillStyle(COLOR_BRASS_BRIGHT, 0.98);
    for (let i = 0; i < 8; i++) {
      const a = (TAU * i) / 8 + Math.PI / 8;
      const mx = x + Math.cos(a) * (r * 0.64);
      const my = ty + Math.sin(a) * (r * 0.64);
      drawRegularPolygon(g, mx, my, 4.6, 4, a, true, false);
    }

    // Inner recessed fire-brazier deck
    g.fillStyle(0x1b1620, 1);
    g.lineStyle(1.4, 0xffe296, 0.75);
    drawRegularPolygon(g, x, ty, r * 0.44, 14, 0, true, true);

    // In-world gilded diamond rank pips on south plinth rim for upgraded Lv.2 / Lv.3 towers
    if (towerLv >= 2) {
      const pipSpacing = 9;
      const startX = x - ((towerLv - 1) * pipSpacing) * 0.5;
      const pipY = y + r * 0.84;
      for (let p = 0; p < towerLv; p++) {
        const px = startX + p * pipSpacing;
        g.fillStyle(0x14182a, 0.92);
        drawRegularPolygon(g, px, pipY, 4.4, 4, 0, true, false);
        g.fillStyle(towerLv >= 3 ? 0xfff3c4 : 0xffdc7a, 0.98);
        drawRegularPolygon(g, px, pipY, 3.0, 4, 0, true, false);
      }
    }
  }

  private drawTower(
    tower: UnitState,
    towerIdx: number,
    aliveEnemies: readonly UnitState[],
    phase: GamePhase,
    currentTick: number,
  ): void {
    const g = this.unitGraphics;
    const x = tower.pos.x;
    const y = tower.pos.y;
    const tierScale = tower.towerTier === 'inner' ? 1.16 : tower.towerTier === 'wall' ? 1.08 : 1.0;
    const safeTowerRadius =
      Number.isFinite(tower.radius) && tower.radius > 0 ? tower.radius : 28;
    const r = Math.max(safeTowerRadius * 1.32, 40) * tierScale;
    const t = this.elapsedTime;
    const towerName = tower.name || '防御塔';

    if (!tower.alive) {
      if (this.towerTargetIdByTowerId.has(tower.id)) {
        this.towerTargetIdByTowerId.delete(tower.id);
        this.towerTargetUntilTickByTowerId.delete(tower.id);
      }
      const wavesLeft = tower.towerRebuildWavesLeft ?? 0;
      const pulse = Math.sin(t * 4.2) * 0.5 + 0.5;
      const leakPulse = Math.sin(t * 7.2) * 0.5 + 0.5;

      // Detect enemies actively leaking past this destroyed tower site
      let leakingCount = 0;
      if (tower.lane !== null) {
        const leakLineY = y - 80;
        for (let i = 0; i < aliveEnemies.length; i++) {
          const e = aliveEnemies[i];
          if (e.team === 'enemy' && e.lane === tower.lane && e.pos.y >= leakLineY) {
            leakingCount += 1;
          }
        }
      }
      const isLeakingPast = leakingCount > 0;
      let displayLeakCount = leakingCount;
      if (isLeakingPast) {
        const cached = this.breachLabelThrottle.get(tower.id);
        if (!cached) {
          this.breachLabelThrottle.set(tower.id, { count: leakingCount, updatedAt: t });
        } else if (t - cached.updatedAt >= BREACH_LABEL_COUNT_REFRESH_SEC) {
          cached.count = leakingCount;
          cached.updatedAt = t;
        } else {
          displayLeakCount = cached.count;
        }
      } else if (this.breachLabelThrottle.has(tower.id)) {
        this.breachLabelThrottle.delete(tower.id);
      }

      // Ground shadow & octagonal ruined stone foundation on groundGraphics so minion sprites walk over rubble
      const rg = this.groundGraphics;
      rg.fillStyle(0x040712, 0.5);
      drawPolyEllipse(rg, x, y + r * 0.28, r * 2.2, r * 1.28, 12, true, false);
      rg.fillStyle(isLeakingPast ? 0x26111c : 0x13192e, 0.96);
      drawRegularPolygon(rg, x, y, r * 0.95, 8, Math.PI / 8, true, false);
      const rimColor = isLeakingPast ? COLOR_DANGER_RED : wavesLeft > 0 ? 0x5cd8f5 : 0x6b532e;
      rg.lineStyle(isLeakingPast ? 2.8 : 2, rimColor, isLeakingPast ? 0.8 + leakPulse * 0.2 : wavesLeft > 0 ? 0.9 : 0.78);
      drawRegularPolygon(rg, x, y, r * 0.95, 8, Math.PI / 8, false, true);

      // Active breach-leak hazard ring + animated southward warning chevrons
      if (isLeakingPast) {
        const gg = this.groundGraphics;
        gg.fillStyle(COLOR_DANGER_RED, 0.1 + leakPulse * 0.08);
        drawRegularPolygon(gg, x, y, r * 1.75, 16, 0, true, false);
        drawDashedCircle(gg, x, y, r + 16, 16, -t * 1.15, 2.6, COLOR_DANGER_RED, 0.72 + leakPulse * 0.26);

        // Two southward-flowing crimson leak chevrons directly below the breached plinth
        const chevronFlow = (t * 28) % 20;
        for (let c = 0; c < 2; c++) {
          const cy = y + r + 14 + c * 20 + chevronFlow;
          const halfW = 16 - c * 2;
          const depth = 10;
          const alpha = (0.9 - c * 0.22) * (0.75 + leakPulse * 0.25);
          gg.lineStyle(3.2, COLOR_DANGER_RED, alpha);
          gg.beginPath();
          gg.moveTo(x - halfW, cy - depth);
          gg.lineTo(x, cy);
          gg.lineTo(x + halfW, cy - depth);
          gg.strokePath();
          gg.lineStyle(1.4, 0xffb3c1, alpha * 0.9);
          gg.beginPath();
          gg.moveTo(x - halfW * 0.62, cy - depth * 0.62);
          gg.lineTo(x, cy - 2);
          gg.lineTo(x + halfW * 0.62, cy - depth * 0.62);
          gg.strokePath();
        }
      }

      if (wavesLeft > 0) {
        // Paid & actively under construction (2 waves -> 1 wave -> complete)
        const stageProgress = wavesLeft >= 2 ? 0.28 : 0.68;
        const gg = this.groundGraphics;
        gg.fillStyle(0x3ad5f5, 0.08 + pulse * 0.05);
        drawRegularPolygon(gg, x, y, r * 1.45, 16, 0, true, false);
        drawDashedCircle(gg, x, y, r + 10, 16, t * 0.75, 2.2, 0x70eeff, 0.78);

        // 4 glowing brass-cyan construction scaffold posts at corners
        for (let i = 0; i < 4; i++) {
          const a = Math.PI / 4 + (Math.PI * i) / 2;
          const sx = x + Math.cos(a) * (r * 0.86);
          const sy = y + Math.sin(a) * (r * 0.86);
          g.fillStyle(0x1c3d54, 0.98);
          g.lineStyle(2, 0x70eeff, 0.95);
          drawRegularPolygon(g, sx, sy, r * 0.26, 4, a, true, true);
          g.fillStyle(COLOR_AMBER_GOLD, 0.88);
          drawRegularPolygon(g, sx, sy, 3.2, 6, 0, true, false);
        }

        // Progress arc around the site (28% on 2 waves left, 68% on 1 wave left)
        g.lineStyle(4, 0x70eeff, 0.95);
        drawArcPoly(g, x, y, r * 0.74, -Math.PI / 2, TAU * stageProgress, 28);

        // Rising masonry core (higher & warmer when only 1 wave remains!)
        const coreR = wavesLeft >= 2 ? r * 0.34 : r * 0.56;
        g.fillStyle(wavesLeft >= 2 ? 0x20324a : 0x3a3228, 0.95);
        drawRegularPolygon(g, x, y - (wavesLeft >= 2 ? 2 : 6), coreR, 8, Math.PI / 8, true, false);
        g.lineStyle(2, COLOR_AMBER_GOLD, wavesLeft >= 2 ? 0.65 : 0.95);
        drawRegularPolygon(g, x, y - (wavesLeft >= 2 ? 2 : 6), coreR, 8, Math.PI / 8, false, true);

        // Overhead construction progress bar + crisp wave countdown / leak alert label
        const barY = y - r - 16;
        this.drawOverheadBar(x, barY, 84, 7, stageProgress * 100, 100, 0, 0x62e8ff);
        this.syncUnitLabel(
          tower.id,
          x,
          barY - 12,
          isLeakingPast
            ? `⚠ ${towerName}施工中 · 正在漏兵(${displayLeakCount}敌)!`
            : `${towerName}施工中 · 余${wavesLeft}波`,
          isLeakingPast ? '#ff99ac' : '#94f4ff',
        );
      } else {
        // Destroyed rubble awaiting prep-phase 180g rebuild commission (drawn on groundGraphics under minion sprites)
        rg.lineStyle(1.8, isLeakingPast ? 0xff5e7a : 0x394466, isLeakingPast ? 0.85 : 0.72);
        rg.lineBetween(x - r * 0.48, y - r * 0.36, x + r * 0.38, y + r * 0.42);
        rg.lineBetween(x + r * 0.34, y - r * 0.42, x - r * 0.38, y + r * 0.28);

        if (isLeakingPast) {
          this.syncUnitLabel(
            tower.id,
            x,
            y - r - 16,
            `⚠ ${towerName}失守 · 正在漏兵(${displayLeakCount}敌)!`,
            '#ff99ac',
          );
        } else if (phase === 'prep') {
          const gg = this.groundGraphics;
          drawDashedCircle(gg, x, y, r + 9, 14, t * 0.55, 2.2, COLOR_AMBER_GOLD, 0.48 + pulse * 0.38);
          this.syncUnitLabel(
            tower.id,
            x,
            y - r - 16,
            `${towerName}废墟 · 备战180g重建`,
            '#ffe08a',
          );
        } else {
          const gg = this.groundGraphics;
          drawDashedCircle(gg, x, y, r + 8, 12, t * 0.35, 1.6, COLOR_AMBER_GOLD, 0.34 + pulse * 0.16);
          this.syncUnitLabel(
            tower.id,
            x,
            y - r - 16,
            `△ ${towerName}已毁 · 防线缺口`,
            '#ffd782',
          );
        }
      }
      return;
    }

    const hasValidHpRatio =
      tower.team === 'ally' &&
      tower.maxHp > 0 &&
      Number.isFinite(tower.hp) &&
      Number.isFinite(tower.maxHp);
    const towerHpRatio = hasValidHpRatio ? tower.hp / tower.maxHp : 1;
    const isCriticalAllyTower = hasValidHpRatio && towerHpRatio <= TOWER_CRITICAL_HP_RATIO;
    const trackSiege = isCriticalAllyTower || (hasValidHpRatio && towerHpRatio < 0.78);

    // Check if active enemies are within range (+ buffer) to highlight attack range ring,
    // and (for injured <78% / critical <=30% ally towers) cache active siege status (280px)
    // so drawPlayerCrisisCompass reuses it in O(1) without a second O(T × E) hostile scan.
    const detectRange = tower.attackRange + 140;
    const detectRangeSq = detectRange * detectRange;
    let enemyNearby = false;
    let enemyBesieging = false;
    for (let i = 0; i < aliveEnemies.length; i++) {
      const e = aliveEnemies[i];
      const dx = e.pos.x - x;
      const dy = e.pos.y - y;
      const dSq = dx * dx + dy * dy;
      if (!enemyNearby && dSq <= detectRangeSq) {
        enemyNearby = true;
      }
      if (
        trackSiege &&
        !enemyBesieging &&
        e.alive &&
        e.team === 'enemy' &&
        dSq <= TOWER_SIEGE_RADIUS_SQ
      ) {
        enemyBesieging = true;
      }
      if (enemyNearby && (!trackSiege || enemyBesieging)) {
        break;
      }
    }
    if (trackSiege && towerIdx >= 0 && towerIdx < this.towerSiegeFlagsScratch.length) {
      this.towerSiegeFlagsScratch[towerIdx] = enemyBesieging ? 2 : 1;
    }
    let recentlyHit = false;
    if (isCriticalAllyTower && phase === 'wave') {
      const lastHitTick = this.lastTowerHitTickById.get(tower.id);
      if (lastHitTick !== undefined) {
        const hitAge = currentTick - lastHitTick;
        if (hitAge >= 0 && hitAge <= TOWER_SIEGE_HIT_WINDOW_TICKS) {
          recentlyHit = true;
        } else {
          this.lastTowerHitTickById.delete(tower.id);
        }
      }
    }
    const underSiege = isCriticalAllyTower && (enemyBesieging || recentlyHit);

    // Ground warm lantern pool + dashed attack-range ring so the tower clearly anchors the lane
    const gg = this.groundGraphics;
    gg.fillStyle(COLOR_AMBER_GOLD, enemyNearby ? 0.11 : 0.07);
    drawRegularPolygon(gg, x, y, r * 1.65, 16, 0, true, false);
    if (tower.attackRange > 0) {
      if (enemyNearby) {
        drawDashedCircle(gg, x, y, tower.attackRange, 36, t * 0.18, 1.8, COLOR_AMBER_GOLD, 0.42);
      } else {
        drawDashedCircle(gg, x, y, tower.attackRange, 32, 0, 1.1, COLOR_BRASS_DARK, 0.18);
      }
    }

    // Critical living ally tower (<=30% HP) ground durability warning ring:
    // - Actively besieged / recently struck -> pulsing danger red (0xff3b5c)
    // - Safe / out of siege -> slow warm-amber (0xffb84d) pulse cueing "[H] Repair"
    if (isCriticalAllyTower) {
      if (underSiege) {
        const dangerPulse = Math.sin(t * 7.8) * 0.5 + 0.5;
        gg.fillStyle(COLOR_DANGER_RED, 0.06 + dangerPulse * 0.06);
        drawRegularPolygon(gg, x, y, r * 1.26, 16, 0, true, false);
        drawDashedCircle(
          gg,
          x,
          y,
          r * 1.26 + dangerPulse * 4,
          16,
          -t * 1.35,
          2.6,
          COLOR_DANGER_RED,
          0.62 + dangerPulse * 0.34,
        );
      } else {
        const repairPulse = Math.sin(t * 2.8) * 0.5 + 0.5;
        gg.fillStyle(0xffb84d, 0.04 + repairPulse * 0.04);
        drawRegularPolygon(gg, x, y, r * 1.22, 16, 0, true, false);
        drawDashedCircle(
          gg,
          x,
          y,
          r * 1.24 + repairPulse * 2.5,
          14,
          t * 0.42,
          2.2,
          0xffb84d,
          0.42 + repairPulse * 0.38,
        );
      }
    }

    const rawLv = tower.towerLevel;
    const towerLv = (
      typeof rawLv === 'number' && Number.isFinite(rawLv)
        ? Math.max(1, Math.min(3, Math.floor(rawLv)))
        : 1
    ) as 1 | 2 | 3;

    // [R13 BUG-3] Static fortress chassis rendered via baked GPU texture quad when supported
    // (1 quad vs ~160 triangles + ~80 stroked paths per tower per frame); headless tests fall back cleanly.
    const useSprites = this.ensureMinionSpriteTextures();
    const towerScale = r / TOWER_TEX_BASE_R;
    const ty = useSprites ? y - 9 * towerScale : y - 9;
    if (useSprites) {
      const bodyImg = this.acquirePooledSprite(
        this.towerBodyPool,
        this.towerBodyUsed++,
        17,
        TOWER_BODY_TEX_KEYS[towerLv - 1],
      );
      bodyImg.setPosition(x, y).setRotation(0).setScale(towerScale).setAlpha(1);
    } else {
      this.drawTowerStaticChassis(g, x, y, ty, r, towerLv);
    }

    // 3 sharp rock-fissure polylines inside the stone plinth for critical (<=30% HP) living ally towers
    if (isCriticalAllyTower) {
      const emberPulse = Math.sin(t * (underSiege ? 8.2 : 3.2)) * 0.5 + 0.5;
      const outerCrackR = r * 0.82;
      const midCrackR = r * 0.65;
      const innerCrackR = r * 0.48;
      for (let c = 0; c < TOWER_CRACK_SPECS.length; c++) {
        const spec = TOWER_CRACK_SPECS[c];
        const a0 = spec[0];
        const a1 = a0 + spec[1];
        const a2 = a0 + spec[2];
        const x0 = x + Math.cos(a0) * outerCrackR;
        const y0 = y + Math.sin(a0) * outerCrackR;
        const x1 = x + Math.cos(a1) * midCrackR;
        const y1 = y + Math.sin(a1) * midCrackR;
        const x2 = x + Math.cos(a2) * innerCrackR;
        const y2 = y + Math.sin(a2) * innerCrackR;
        g.lineStyle(3.2, 0x120e16, 0.94);
        g.lineBetween(x0, y0, x1, y1);
        g.lineBetween(x1, y1, x2, y2);
        g.lineStyle(1.2, 0xff9436, 0.56 + emberPulse * 0.3);
        g.lineBetween(x0, y0, x1, y1);
        g.lineBetween(x1, y1, x2, y2);
      }
    }

    // Lv.3 imperial astrolabe crown octagon rotating gently around the turret summit
    if (towerLv >= 3) {
      g.lineStyle(1.6, 0xfff3c4, 0.86);
      drawRegularPolygon(g, x, ty, r * 0.78, 8, Math.PI / 8 + t * 0.14, false, true);
    }

    // Blazing amber beacon flame core at the turret summit
    const pulse = Math.sin(t * (enemyNearby ? 6.5 : 3.0)) * 0.5 + 0.5;
    g.fillStyle(COLOR_AMBER_GOLD, 0.35 + pulse * 0.2);
    drawRegularPolygon(g, x, ty, r * (0.42 + pulse * 0.06), 12, 0, true, false);
    g.fillStyle(0xffbe42, 0.96);
    drawFourPointStar(g, x, ty, r * (0.38 + pulse * 0.05), r * 0.16, t * 0.7, true, false);
    if (towerLv >= 3) {
      g.fillStyle(0xfff7df, 0.78);
      drawFourPointStar(g, x, ty, r * (0.31 + pulse * 0.04), r * 0.11, Math.PI / 4 - t * 0.55, true, false);
    }
    g.fillStyle(COLOR_WARM_IVORY, 0.98);
    drawRegularPolygon(g, x, ty, r * 0.16, 8, 0, true, false);

    // Shield aura if shielded
    if (tower.shield > 0) {
      g.lineStyle(2.8, 0x8ef2ff, 0.9);
      drawRegularPolygon(g, x, ty, r * 0.96 + 6, 18, 0, false, true);
    }
    // Teamwide Woodland Night Beast blessing halo & attack-speed overdrive rings on buffed ally towers
    let hasTowerBeastBuff = false;
    let maxTowerAsBuff = 0;
    for (let s = 0; s < tower.statuses.length; s++) {
      const st = tower.statuses[s];
      if (st.remainingTicks <= 0) continue;
      if (st.kind === 'beast_buff') {
        hasTowerBeastBuff = true;
      } else if (st.kind === 'attack_speed_buff' && (st.magnitude ?? 0) > maxTowerAsBuff) {
        maxTowerAsBuff = st.magnitude ?? 0;
      }
    }
    if (hasTowerBeastBuff) {
      drawDashedCircle(g, x, ty, r * 0.96 + 11, 16, -t * 0.85, 2.2, 0x62e6c5, 0.78 + pulse * 0.18);
    }
    if (maxTowerAsBuff > 0) {
      const isHeavyOverdrive = maxTowerAsBuff >= 0.24;
      const overdriveColor = maxTowerAsBuff >= 0.145 ? 0xbef264 : 0xffe066;
      const outerR = r * 0.96 + 15;
      drawDashedCircle(
        g,
        x,
        ty,
        outerR,
        12,
        t * (isHeavyOverdrive ? 1.85 : 1.35),
        isHeavyOverdrive ? 2.4 : 1.9,
        overdriveColor,
        0.76 + pulse * 0.2,
      );
      if (isHeavyOverdrive) {
        g.lineStyle(1.5, 0xecfccb, 0.62 + pulse * 0.2);
        drawRegularPolygon(g, x, ty, r * 0.96 + 10, 18, -t * 0.9, false, true);
      }
      // 4 crisp orbiting overdrive chevrons (pure stroke geometry, zero earcut)
      g.lineStyle(2.0, 0xecfccb, 0.86);
      for (let k = 0; k < 4; k++) {
        const a = t * (isHeavyOverdrive ? 1.6 : 1.1) + (TAU * k) / 4;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const tipR = outerR + 6;
        const baseR = outerR + 1;
        const spread = 0.11;
        const tipX = x + ca * tipR;
        const tipY = ty + sa * tipR;
        g.lineBetween(x + Math.cos(a - spread) * baseR, ty + Math.sin(a - spread) * baseR, tipX, tipY);
        g.lineBetween(x + Math.cos(a + spread) * baseR, ty + Math.sin(a + spread) * baseR, tipX, tipY);
      }
    }

    if (tower.team === 'ally') {
      this.drawTowerTargetSightline(tower, x, ty, phase, currentTick);
    }

    // Prominent overhead HP bar + plinth-anchored tower nameplate (below base so nearby heroes never collide with tower labels)
    const barY = ty - r * 0.85 - 14;
    this.drawOverheadBar(x, barY, 84, 8, tower.hp, tower.maxHp, tower.shield, 0x45e0a8);
    const towerLabel = towerLv > 1 ? `${tower.name || '防御塔'} Lv.${towerLv}` : tower.name || '防御塔';
    this.syncUnitLabel(tower.id, x, y + r + 14, towerLabel, towerLv >= 3 ? '#fff0b3' : '#ffe399');
  }

  /**
   * Renders a restrained zero-Earcut sightline from a living ally tower's top brazier `(x, ty)`
   * to its active hostile target plus 4 compact 5px right-angle corner lock brackets (`radius + 4`).
   * Uses warm amber-gold (`0xffe08a`) for normal enemies and bright star-gold (`0xfff0b3`) for
   * high-threat enemies/Bosses; strictly zero `fillPath`, zero Earcut, zero danger red (`0xff3b5c`).
   */
  private drawTowerTargetSightline(
    tower: UnitState,
    x: number,
    ty: number,
    phase: GamePhase,
    currentTick: number,
  ): void {
    const targetId = this.towerTargetIdByTowerId.get(tower.id);
    if (targetId === undefined) {
      return;
    }
    if (phase !== 'wave') {
      this.towerTargetIdByTowerId.delete(tower.id);
      this.towerTargetUntilTickByTowerId.delete(tower.id);
      return;
    }
    const untilTick = this.towerTargetUntilTickByTowerId.get(tower.id);
    const expired =
      untilTick === undefined ||
      !Number.isFinite(currentTick) ||
      !Number.isFinite(untilTick) ||
      currentTick > untilTick ||
      currentTick < untilTick - TOWER_SIGHTLINE_HOLD_TICKS;
    const targetUnit = this.unitByIdScratch.get(targetId);
    if (expired || targetUnit === undefined || !targetUnit.alive) {
      this.towerTargetIdByTowerId.delete(tower.id);
      this.towerTargetUntilTickByTowerId.delete(tower.id);
      return;
    }
    if (
      targetUnit.team === 'ally' ||
      !Number.isFinite(targetUnit.pos.x) ||
      !Number.isFinite(targetUnit.pos.y) ||
      !Number.isFinite(x) ||
      !Number.isFinite(ty) ||
      !Number.isFinite(tower.pos.x) ||
      !Number.isFinite(tower.pos.y) ||
      !Number.isFinite(tower.attackRange) ||
      tower.attackRange <= 0
    ) {
      this.towerTargetIdByTowerId.delete(tower.id);
      this.towerTargetUntilTickByTowerId.delete(tower.id);
      return;
    }

    const tx = targetUnit.pos.x;
    const tyTarget = targetUnit.pos.y;
    const maxRange = tower.attackRange + 40;
    const rangeDx = tx - tower.pos.x;
    const rangeDy = tyTarget - tower.pos.y;
    if (rangeDx * rangeDx + rangeDy * rangeDy > maxRange * maxRange) {
      this.towerTargetIdByTowerId.delete(tower.id);
      this.towerTargetUntilTickByTowerId.delete(tower.id);
      return;
    }

    const g = this.unitGraphics;
    const isHighThreat = isHighThreatHostile(targetUnit);
    const sightColor = isHighThreat ? 0xfff0b3 : 0xffe08a;
    const sightWidth = isHighThreat ? 1.8 : 1.3;
    const sightAlpha = isHighThreat ? 0.56 : 0.34;

    const dx = tx - x;
    const dy = tyTarget - ty;
    const dist = Math.hypot(dx, dy);
    if (Number.isFinite(dist) && dist >= 1e-3 && dx * dx + dy * dy > 16) {
      g.lineStyle(sightWidth, sightColor, sightAlpha);
      g.lineBetween(x, ty, tx, tyTarget);
    }

    const targetRadius =
      Number.isFinite(targetUnit.radius) && targetUnit.radius > 0 ? targetUnit.radius : 12;
    const lockR = targetRadius + 4;
    const armLen = 5;
    const leftX = tx - lockR;
    const rightX = tx + lockR;
    const topY = tyTarget - lockR;
    const botY = tyTarget + lockR;

    g.lineStyle(isHighThreat ? 1.8 : 1.4, sightColor, isHighThreat ? 0.84 : 0.62);
    g.lineBetween(leftX, topY, leftX + armLen, topY);
    g.lineBetween(leftX, topY, leftX, topY + armLen);
    g.lineBetween(rightX, topY, rightX - armLen, topY);
    g.lineBetween(rightX, topY, rightX, topY + armLen);
    g.lineBetween(rightX, botY, rightX - armLen, botY);
    g.lineBetween(rightX, botY, rightX, botY - armLen);
    g.lineBetween(leftX, botY, leftX + armLen, botY);
    g.lineBetween(leftX, botY, leftX, botY - armLen);
  }

  private computeLaneLeakThresholds(
    activeLanes: readonly LaneId[],
    towers: readonly UnitState[],
  ): void {
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      if (!activeLanes.includes(lane)) {
        this.laneLeakThresholdY[lane] = Infinity;
        continue;
      }
      let living = 0;
      let missing = 0;
      let shallowestDestroyedY = Infinity;
      let deepestLivingY = -Infinity;
      for (let t = 0; t < towers.length; t++) {
        const tw = towers[t];
        if (tw.lane !== lane) continue;
        if (tw.alive) {
          living += 1;
          if (tw.pos.y > deepestLivingY) {
            deepestLivingY = tw.pos.y;
          }
        } else {
          missing += 1;
          if (tw.pos.y < shallowestDestroyedY) {
            shallowestDestroyedY = tw.pos.y;
          }
        }
      }
      if (missing > 0) {
        this.laneLeakThresholdY[lane] =
          living === 0
            ? -Infinity
            : deepestLivingY > -Infinity
              ? Math.min(shallowestDestroyedY - 80, deepestLivingY + 40)
              : shallowestDestroyedY - 80;
      } else if (living > 0 && deepestLivingY > -Infinity) {
        this.laneLeakThresholdY[lane] = deepestLivingY + 40;
      } else {
        this.laneLeakThresholdY[lane] = Infinity;
      }
    }
  }

  private isLeakingEnemy(unit: UnitState, altarView: AstralAltarView | null): boolean {
    if (!unit.alive || unit.team !== 'enemy' || unit.kind === 'beast') {
      return false;
    }
    if (unit.lane !== null) {
      return unit.pos.y >= this.laneLeakThresholdY[unit.lane];
    }
    if (altarView !== null) {
      return unit.pos.y >= altarView.pos.y + altarView.radius + 40;
    }
    return false;
  }

  private ensureMinionSpriteTextures(): boolean {
    if (this.minionSpritesSupported === false) {
      return false;
    }
    if (this.minionSpritesReady) {
      return true;
    }
    const supported =
      typeof this.scene.make?.graphics === 'function' &&
      typeof this.scene.add?.image === 'function' &&
      typeof this.scene.textures?.exists === 'function';
    this.minionSpritesSupported = supported;
    if (!supported) {
      return false;
    }

    const textures = this.scene.textures;
    let tmp: Phaser.GameObjects.Graphics | null = null;
    const ensureTmp = (): Phaser.GameObjects.Graphics => {
      if (!tmp) {
        tmp = this.scene.make.graphics({ x: 0, y: 0 }, false);
      }
      tmp.clear();
      return tmp;
    };

    const bake = (
      key: string,
      w: number,
      h: number,
      drawFn: (g: Phaser.GameObjects.Graphics, cx: number, cy: number) => void,
    ): void => {
      if (textures.exists(key)) {
        return;
      }
      const g = ensureTmp();
      drawFn(g, w * 0.5, h * 0.5);
      g.generateTexture(key, w, h);
    };

    const destroyTmp = (): void => {
      if (tmp !== null) {
        tmp.destroy();
        tmp = null;
      }
    };

    try {
      // 1. Shared ground shadow ellipse & leaking-enemy ring/badge
      bake('bl_ms_shadow', 64, 36, (g, cx, cy) => {
        g.fillStyle(0x050814, 1);
        drawPolyEllipse(g, cx, cy, 56, 28, 12, true, false);
      });
    bake('bl_ms_leak_ring', 64, 64, (g, cx, cy) => {
      g.lineStyle(2.2, COLOR_DANGER_RED, 1);
      drawRegularPolygon(g, cx, cy, 26, 12, 0, false, true);
    });
    bake('bl_ms_leak_badge', 28, 28, (g, cx, cy) => {
      g.fillStyle(0x3a0918, 0.92);
      drawRegularPolygon(g, cx, cy, 9.5, 4, 0, true, false);
      g.lineStyle(1.8, COLOR_DANGER_RED, 0.95);
      drawRegularPolygon(g, cx, cy, 9.5, 4, 0, false, true);
      g.lineStyle(2.2, COLOR_WARM_IVORY, 0.98);
      g.lineBetween(cx, cy - 4.4, cx, cy + 0.8);
      g.fillStyle(COLOR_WARM_IVORY, 0.98);
      g.fillRect(cx - 1.1, cy + 2.8, 2.2, 2.2);
    });

    // 2. Standard minion bodies (facing = 0 -> cos=1, sin=0, px=0, py=1), identical procedural art
    for (const isAlly of [true, false]) {
      const teamTag = isAlly ? 'ally' : 'enemy';
      bake(`bl_ms_${teamTag}_melee`, MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 24;
        const bodyFill = isAlly ? 0x1e8f82 : 0x461c78;
        const trimColor = isAlly ? 0xf2c86b : 0xb36bff;
        const bladeColor = isAlly ? COLOR_WARM_IVORY : 0xe3b0ff;
        g.fillStyle(bodyFill, 1);
        g.lineStyle(1.8, trimColor, 0.95);
        drawRegularPolygon(g, x, y + r * 0.48, r * 0.42, 10, 0, true, true);
        drawRegularPolygon(g, x, y - r * 0.48, r * 0.42, 10, 0, true, true);
        const handRx = x + r * 0.18;
        const handRy = y - r * 0.52;
        g.lineStyle(3.2, bladeColor, 0.96);
        g.lineBetween(handRx, handRy, handRx + r * 1.12, handRy);
        g.lineStyle(2, trimColor, 0.95);
        g.lineBetween(handRx + r * 0.24, handRy - 4.5, handRx + r * 0.24, handRy + 4.5);
        g.lineStyle(4.2, isAlly ? COLOR_AMBER_GOLD : 0xc280ff, 0.98);
        drawArcPoly(g, x + r * 0.14, y + r * 0.36, r * 0.78, -0.62, 1.47, 18);
        g.fillStyle(isAlly ? 0x2fc2ad : 0x6229a8, 1);
        g.lineStyle(2, trimColor, 0.98);
        drawRegularPolygon(g, x, y, r * 0.52, 10, 0, true, true);
        g.fillStyle(bladeColor, 0.92);
        drawRegularPolygon(g, x + r * 0.22, y, r * 0.18, 6, 0, true, false);
      });

      bake(`bl_ms_${teamTag}_ranged`, MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 22;
        if (isAlly) {
          g.fillStyle(0x2c4b6e, 1);
          g.lineStyle(1.8, 0xf2cf7e, 0.95);
          drawRotatedQuad(g, x, y, 1, 0, r * 0.55, 0, -r * 0.2, r * 0.62, -r * 0.95, 0, -r * 0.2, -r * 0.62, true, true);
          const bowX = x + r * 0.72;
          g.lineStyle(3.2, 0xf2c968, 0.98);
          g.beginPath();
          g.moveTo(bowX - r * 0.25, y + r * 0.78);
          g.lineTo(bowX + r * 0.12, y);
          g.lineTo(bowX - r * 0.25, y - r * 0.78);
          g.strokePath();
          g.lineStyle(2.4, COLOR_WARM_IVORY, 0.98);
          g.lineBetween(x + r * 0.1, y, x + r * 1.25, y);
          g.fillStyle(0xffe07d, 1);
          drawRegularPolygon(g, x + r * 1.22, y, 3.2, 6, 0, true, false);
          g.fillStyle(0xf0c975, 1);
          g.lineStyle(1.6, COLOR_WARM_IVORY, 0.92);
          drawRegularPolygon(g, x - r * 0.08, y, r * 0.42, 10, 0, true, true);
        } else {
          g.fillStyle(0x6e1b6e, 1);
          g.lineStyle(1.8, 0xf085ff, 0.96);
          drawRotatedQuad(g, x, y, 1, 0, r * 0.62, 0, -r * 0.25, r * 0.58, -r * 1.05, 0, -r * 0.25, -r * 0.58, true, true);
          const orbX = x + r * 1.08;
          g.lineStyle(2.4, 0xc77dff, 0.92);
          g.lineBetween(x, y - r * 0.32, orbX, y);
          g.fillStyle(0xe86bff, 0.38);
          drawRegularPolygon(g, orbX, y, r * 0.46, 10, 0, true, false);
          g.fillStyle(0xffa8ff, 0.98);
          drawRegularPolygon(g, orbX, y, r * 0.26, 8, 0, true, false);
          g.fillStyle(0xffffff, 0.96);
          drawRegularPolygon(g, orbX, y, r * 0.12, 6, 0, true, false);
          g.fillStyle(0x9a2992, 1);
          g.lineStyle(1.6, 0xf7b8ff, 0.95);
          drawRegularPolygon(g, x - r * 0.08, y, r * 0.4, 10, 0, true, true);
        }
      });

      bake(`bl_ms_${teamTag}_siege`, MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 24;
        g.fillStyle(isAlly ? 0x2f7d76 : 0x3b1866, 1);
        g.lineStyle(2.4, isAlly ? COLOR_AMBER_GOLD : 0xc16eff, 0.96);
        drawRegularPolygon(g, x, y, r * 1.15, 6, 0, true, true);
        g.lineStyle(4.5, isAlly ? COLOR_WARM_IVORY : 0xe8a8ff, 0.95);
        g.lineBetween(x, y, x + r * 1.42, y);
        g.fillStyle(COLOR_AMBER_GOLD, 0.9);
        drawRegularPolygon(g, x, y, r * 0.35, 8, 0, true, false);
      });

      bake(`bl_ms_${teamTag}_flying`, MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 24;
        g.fillStyle(isAlly ? 0x58d4c8 : 0x7a2ca8, 1);
        g.lineStyle(1.9, isAlly ? COLOR_WARM_IVORY : 0xe399ff, 0.95);
        drawRotatedQuad(g, x, y, 1, 0, r * 1.32, 0, -r * 0.45, r * 1.35, -r * 0.32, 0, -r * 0.45, -r * 1.35, true, true);
      });

      bake(`bl_ms_${teamTag}_shield`, MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 24;
        g.fillStyle(isAlly ? 0x26998a : 0x451c78, 1);
        g.lineStyle(2, isAlly ? COLOR_AMBER_GOLD : 0xb170ff, 0.95);
        drawRegularPolygon(g, x, y, r * 0.9, 12, 0, true, true);
        g.lineStyle(5, isAlly ? COLOR_WARM_IVORY : 0xdca8ff, 0.98);
        drawArcPoly(g, x, y, r * 1.16, -1.05, 2.1, 20);
      });

      bake(`bl_ms_${teamTag}_healer`, MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 24;
        g.fillStyle(isAlly ? 0x28997d : 0x5c238f, 1);
        g.lineStyle(2, 0x8ef5c8, 0.95);
        drawRegularPolygon(g, x, y, r * 0.95, 12, 0, true, true);
        g.lineStyle(3, 0xd8fff0, 0.98);
        g.lineBetween(x - r * 0.48, y, x + r * 0.48, y);
        g.lineBetween(x, y - r * 0.48, x, y + r * 0.48);
      });
    }

    bake('bl_ms_enemy_splitling', MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
      const r = 17;
      g.fillStyle(0x7c22ad, 1);
      g.lineStyle(2, 0xf29eff, 0.98);
      drawRotatedQuad(g, x, y, 1, 0, r * 1.45, 0, -r * 0.45, r * 0.88, -r * 0.92, 0, -r * 0.45, -r * 0.88, true, true);
      g.fillStyle(0xffe8ff, 0.96);
      drawRegularPolygon(g, x + r * 0.16, y, r * 0.34, 4, 0, true, false);
    });

    bake('bl_ms_enemy_wisp', MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
      const r = 15;
      g.fillStyle(0x4c1d95, 1);
      g.lineStyle(1.9, 0xb794ff, 0.98);
      drawRegularPolygon(g, x, y, r * 1.22, 3, 0, true, true);
      g.fillStyle(0xf3e8ff, 0.96);
      drawRegularPolygon(g, x + r * 0.18, y, r * 0.3, 6, 0, true, false);
    });

      bake('bl_ms_enemy_bomber', MINION_TEX_SIZE, MINION_TEX_SIZE, (g, x, y) => {
        const r = 24;
        g.fillStyle(0x7c1f94, 1);
        g.lineStyle(2, 0xffb35c, 0.98);
        drawFourPointStar(g, x, y, r * 1.28, r * 0.58, 0, true, true);
        g.fillStyle(0xffe19c, 0.96);
        drawRegularPolygon(g, x, y, r * 0.36, 8, 0, true, false);
      });

      // 3. White procedural projectile orb & tapered trail textures (tinted via WebGL setTint at draw time)
      bake('bl_ms_proj_orb', 32, 32, (g, cx, cy) => {
        g.fillStyle(0xffffff, 0.14);
        drawRegularPolygon(g, cx, cy, 15, 16, 0, true, false);
        g.fillStyle(0xffffff, 0.28);
        drawRegularPolygon(g, cx, cy, 12, 16, 0, true, false);
        g.fillStyle(0xffffff, 0.55);
        drawRegularPolygon(g, cx, cy, 9, 14, 0, true, false);
        g.fillStyle(0xffffff, 0.96);
        drawRegularPolygon(g, cx, cy, 6.2, 12, 0, true, false);
        g.fillStyle(0xffffff, 1);
        drawRegularPolygon(g, cx, cy, 3.0, 8, 0, true, false);
      });

      bake('bl_ms_proj_trail', 48, 12, (g, _cx, cy) => {
        // Tapered horizontal energy streak pointing +X (head at x = 48, origin (1, 0.5))
        g.fillStyle(0xffffff, 0.28);
        g.fillTriangle(1, cy - 0.8, 48, cy - 5.2, 48, cy + 5.2);
        g.fillTriangle(1, cy - 0.8, 48, cy + 5.2, 1, cy + 0.8);
        g.fillStyle(0xffffff, 0.58);
        g.fillTriangle(10, cy - 0.5, 48, cy - 3.2, 48, cy + 3.2);
        g.fillTriangle(10, cy - 0.5, 48, cy + 3.2, 10, cy + 0.5);
        g.fillStyle(0xffffff, 0.92);
        g.fillTriangle(20, cy - 0.3, 48, cy - 1.5, 48, cy + 1.5);
        g.fillTriangle(20, cy - 0.3, 48, cy + 1.5, 20, cy + 0.3);
      });

      // 4. White procedural transient FX ring & spark textures (tinted via WebGL setTint at draw time)
      bake('bl_ms_fx_ring', 64, 64, (g, cx, cy) => {
        const lut = getUnitCircleLut(24);
        const fillRingStrip = (rIn: number, rOut: number, alpha: number): void => {
          g.fillStyle(0xffffff, alpha);
          for (let i = 0; i < 24; i++) {
            const i0 = i * 2;
            const i1 = ((i + 1) % 24) * 2;
            const c0 = lut[i0];
            const s0 = lut[i0 + 1];
            const c1 = lut[i1];
            const s1 = lut[i1 + 1];
            const ix0 = cx + c0 * rIn;
            const iy0 = cy + s0 * rIn;
            const ox0 = cx + c0 * rOut;
            const oy0 = cy + s0 * rOut;
            const ox1 = cx + c1 * rOut;
            const oy1 = cy + s1 * rOut;
            const ix1 = cx + c1 * rIn;
            const iy1 = cy + s1 * rIn;
            g.fillTriangle(ix0, iy0, ox0, oy0, ox1, oy1);
            g.fillTriangle(ix0, iy0, ox1, oy1, ix1, iy1);
          }
        };
        // Subtle glow band + crisp white annular ring at radius ~27px (inner 24.5, outer 29.5) + inner harmonic echo
        fillRingStrip(22.0, 31.2, 0.28);
        fillRingStrip(24.5, 29.5, 0.96);
        fillRingStrip(18.6, 20.2, 0.45);
      });

      bake('bl_ms_fx_spark', 24, 24, (g, cx, cy) => {
        g.fillStyle(0xffffff, 0.32);
        drawFourPointStar(g, cx, cy, 11.2, 3.2, 0, true, false);
        g.fillStyle(0xffffff, 0.96);
        drawFourPointStar(g, cx, cy, 10.0, 1.9, 0, true, false);
        g.fillStyle(0xffffff, 1);
        drawRegularPolygon(g, cx, cy, 2.4, 8, 0, true, false);
      });

      // 5. [R13 BUG-3] Static Lv.1/2/3 ally fortress tower chassis textures (zero Earcut; shared drawTowerStaticChassis)
      for (const lv of [1, 2, 3] as const) {
        bake(TOWER_BODY_TEX_KEYS[lv - 1], TOWER_TEX_SIZE, TOWER_TEX_SIZE, (g, cx, cy) => {
          this.drawTowerStaticChassis(g, cx, cy, cy - 9, TOWER_TEX_BASE_R, lv);
        });
      }
    } finally {
      destroyTmp();
    }
    this.minionSpritesReady = true;
    return true;
  }

  private acquirePooledSprite(
    pool: Phaser.GameObjects.Image[],
    usedIdx: number,
    depth: number,
    texKey: string,
    originX = 0.5,
    originY = 0.5,
  ): Phaser.GameObjects.Image {
    let img = pool[usedIdx];
    if (!img) {
      img = this.scene.add.image(0, 0, texKey).setOrigin(originX, originY).setDepth(depth);
      pool.push(img);
    } else {
      if (img.texture.key !== texKey) {
        img.setTexture(texKey);
      }
      if (
        typeof img.setOrigin === 'function' &&
        (img.originX !== originX || img.originY !== originY)
      ) {
        img.setOrigin(originX, originY);
      }
    }
    if (!img.visible) {
      img.setVisible(true);
    }
    return img;
  }

  private hideUnusedPooledSprites(): void {
    for (let i = this.towerBodyUsed; i < this.towerBodyPool.length; i++) {
      const img = this.towerBodyPool[i];
      if (img.visible) {
        img.setVisible(false);
      }
    }
    for (let i = this.minionShadowUsed; i < this.minionShadowPool.length; i++) {
      const img = this.minionShadowPool[i];
      if (img.visible) {
        img.setVisible(false);
      }
    }
    for (let i = this.minionBodyUsed; i < this.minionBodyPool.length; i++) {
      const img = this.minionBodyPool[i];
      if (img.visible) {
        img.setVisible(false);
      }
    }
    for (let i = this.leakBadgeUsed; i < this.leakBadgePool.length; i++) {
      const img = this.leakBadgePool[i];
      if (img.visible) {
        img.setVisible(false);
      }
    }
  }

  private drawLeakingEnemyMarker(unit: UnitState): void {
    const x = unit.pos.x;
    const y = unit.pos.y;
    const r = Math.max(unit.radius * 1.55, 22);
    const pulse = Math.sin(this.elapsedTime * 8.0 + unit.id * 0.7) * 0.5 + 0.5;
    const bob = Math.sin(this.elapsedTime * 6.0 + unit.id) * 2.5;
    const badgeY = y - r - 24 + bob;

    if (this.ensureMinionSpriteTextures()) {
      const ringImg = this.acquirePooledSprite(
        this.minionShadowPool,
        this.minionShadowUsed++,
        18,
        'bl_ms_leak_ring',
      );
      ringImg
        .setPosition(x, y + 3)
        .setRotation(this.elapsedTime * 0.8)
        .setScale((r + 4 + pulse * 2.5) / 26)
        .setAlpha(0.62 + pulse * 0.32);

      const badgeImg = this.acquirePooledSprite(
        this.leakBadgePool,
        this.leakBadgeUsed++,
        31,
        'bl_ms_leak_badge',
      );
      badgeImg.setPosition(x, badgeY).setRotation(0).setScale(1).setAlpha(1);
      return;
    }

    // Fallback Graphics path for headless unit-test mocks without Texture/Image API
    const gg = this.groundGraphics;
    gg.lineStyle(2.0, COLOR_DANGER_RED, 0.62 + pulse * 0.32);
    drawRegularPolygon(gg, x, y + 3, r + 4 + pulse * 2.5, 12, this.elapsedTime * 0.8, false, true);

    const fx = this.fxGraphics;
    fx.fillStyle(0x3a0918, 0.92);
    drawRegularPolygon(fx, x, badgeY, 9.5, 4, 0, true, false);
    fx.lineStyle(1.8, COLOR_DANGER_RED, 0.95);
    drawRegularPolygon(fx, x, badgeY, 9.5, 4, 0, false, true);
    fx.lineStyle(2.2, COLOR_WARM_IVORY, 0.98);
    fx.lineBetween(x, badgeY - 4.4, x, badgeY + 0.8);
    fx.fillStyle(COLOR_WARM_IVORY, 0.98);
    fx.fillRect(x - 1.1, badgeY + 2.8, 2.2, 2.2);
  }

  /**
   * Persistent focus-lock reticle for the player's explicit left-click basic-attack target:
   * - In range (`dist <= reach`): slowly pulsing/rotating amber-gold (`0xf5c451`) 4-corner L-brackets + faint inner ring.
   * - Out of range (`dist > reach`): low-saturation ice-blue (`0x93c5fd`) dashed ring + 4 centripetal ticks on target,
   *   plus a subtle (`0.24` alpha) basic-attack range dashed ring under the player hero's feet.
   * Uses strictly `lineBetween` / `drawDashedCircle` / polygonal `strokePath` (zero `fillPath`, zero Earcut, zero danger red).
   */
  private drawPlayerFocusTargetReticle(
    playerHero: UnitState,
    target: UnitState,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    if (
      !playerHero.alive ||
      !target.alive ||
      target.id === playerHero.id ||
      target.team === playerHero.team ||
      (playerHero.team === 'enemy' && target.team === 'neutral')
    ) {
      return;
    }

    const hx = playerHero.pos.x;
    const hy = playerHero.pos.y;
    const tx = target.pos.x;
    const ty = target.pos.y;
    if (
      !Number.isFinite(hx) ||
      !Number.isFinite(hy) ||
      !Number.isFinite(tx) ||
      !Number.isFinite(ty)
    ) {
      return;
    }

    const attackRange = Number.isFinite(playerHero.attackRange)
      ? Math.max(0, playerHero.attackRange)
      : 0;
    const heroRadius = Number.isFinite(playerHero.radius) ? Math.max(0, playerHero.radius) : 0;
    const targetRadius = Number.isFinite(target.radius) ? Math.max(0, target.radius) : 0;
    const reach = Math.max(attackRange, heroRadius + targetRadius + 12);
    const dist = Math.hypot(tx - hx, ty - hy);
    const inRange = dist <= reach;

    const t = this.elapsedTime;
    const pulse = Math.sin(t * 4.4) * 0.5 + 0.5;
    const baseR = targetRadius + 9;
    const targetPad = baseR + 28;
    const targetVisible =
      tx >= minX - targetPad &&
      tx <= maxX + targetPad &&
      ty >= minY - targetPad &&
      ty <= maxY + targetPad;

    if (inRange) {
      if (!targetVisible) {
        return;
      }
      const fx = this.fxGraphics;
      const rot = t * 0.45;
      const r = baseR + pulse * 2.0;
      const innerR = Math.max(8, targetRadius + 5);

      // Subtle amber-gold inner ring (polygonal strokePath -> strictly zero Earcut / fillPath)
      fx.lineStyle(1.2, COLOR_FOCUS_LOCK_IN_RANGE, 0.24 + pulse * 0.1);
      drawRegularPolygon(fx, tx, ty, innerR, 20, -rot * 0.5, false, true);

      // 4 slowly rotating amber-gold L-shaped corner brackets (4 pairs of pure lineBetween segments)
      const cornerR = r * Math.SQRT2;
      const armLen = clamp(r * 0.36, 7, 15);
      fx.lineStyle(2.4, COLOR_FOCUS_LOCK_IN_RANGE, 0.82 + pulse * 0.16);
      for (let k = 0; k < 4; k++) {
        const a = rot + Math.PI / 4 + (Math.PI * k) / 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const cx = tx + ca * cornerR;
        const cy = ty + sa * cornerR;
        const a1x = (-ca - sa) * Math.SQRT1_2;
        const a1y = (ca - sa) * Math.SQRT1_2;
        const a2x = (-ca + sa) * Math.SQRT1_2;
        const a2y = (-ca - sa) * Math.SQRT1_2;
        fx.lineBetween(cx, cy, cx + a1x * armLen, cy + a1y * armLen);
        fx.lineBetween(cx, cy, cx + a2x * armLen, cy + a2y * armLen);
      }
      return;
    }

    // Out of range: soft ice-blue dashed ring + 4 short centripetal tick marks on target
    if (targetVisible) {
      const fx = this.fxGraphics;
      drawDashedCircle(
        fx,
        tx,
        ty,
        baseR,
        12,
        -t * 0.6,
        1.8,
        COLOR_FOCUS_LOCK_OUT_OF_RANGE,
        0.68 + pulse * 0.14,
      );

      const tickIn = Math.max(4, baseR - 3.5);
      const tickOut = baseR + 4.5;
      fx.lineStyle(1.8, COLOR_FOCUS_LOCK_OUT_OF_RANGE, 0.78 + pulse * 0.14);
      for (let k = 0; k < 4; k++) {
        const a = (Math.PI * k) / 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        fx.lineBetween(tx + c * tickOut, ty + s * tickOut, tx + c * tickIn, ty + s * tickIn);
      }
    }

    // Faint warm-ivory basic-attack range dashed ring under the player hero's feet
    if (attackRange > 0) {
      const heroPad = attackRange + 16;
      if (
        hx >= minX - heroPad &&
        hx <= maxX + heroPad &&
        hy >= minY - heroPad &&
        hy <= maxY + heroPad
      ) {
        const gg = this.groundGraphics;
        const segs = clamp(Math.round(attackRange / 9), 18, 40);
        drawDashedCircle(gg, hx, hy, attackRange, segs, t * 0.18, 1.4, COLOR_WARM_IVORY, 0.24);
      }
    }
  }

  /**
   * Diegetic Star-Compass chevron orbiting the player hero in multi-lane wave combat,
   * pointing toward the highest-priority distant (>260px) threat:
   * 1) Recently struck Beacon (danger red #ff3b5c),
   * 2) Active leaking enemy incl. Map 2 center-axis raiders south of the Altar (danger red #ff3b5c),
   * 3) Live Milestone Boss (violet-pink 0xf2a8ff),
   * 4) Map 2 enemy-owned or enemy-seizing Astral Altar (danger red #ff3b5c),
   * 5) Damaged ally tower (<78% HP) actively under enemy siege (amber-gold 0xffe07d).
   */
  private drawPlayerCrisisCompass(
    view: SimWorldView,
    playerHero: UnitState,
    towers: readonly UnitState[],
    aliveHostiles: readonly UnitState[],
    elitesOrBosses: readonly UnitState[],
    altarView: AstralAltarView | null = null,
    beaconUnit: UnitState | null = null,
  ): void {
    if (!playerHero.alive || view.phase !== 'wave' || view.activeLanes.length <= 1) {
      return;
    }

    const hx = playerHero.pos.x;
    const hy = playerHero.pos.y;
    const minDistSq = 260 * 260;

    let targetX = 0;
    let targetY = 0;
    let found = false;
    let accentColor = COLOR_AMBER_GOLD;

    // Priority 1: recently struck distant Beacon (even if the strike occurred off-screen)
    const beacon =
      beaconUnit ??
      view.units.find((u) => u.id === view.beaconId || u.kind === 'beacon') ??
      null;
    const beaconHitAge = view.tick - this.lastBeaconHitTick;
    if (
      beacon !== null &&
      beacon.alive &&
      beaconHitAge >= 0 &&
      beaconHitAge <= 180
    ) {
      const dx = beacon.pos.x - hx;
      const dy = beacon.pos.y - hy;
      if (dx * dx + dy * dy > minDistSq) {
        targetX = beacon.pos.x;
        targetY = beacon.pos.y;
        found = true;
        accentColor = COLOR_DANGER_RED;
      }
    }

    // Priority 2: nearest distant actively leaking enemy (including Map 2 center-axis raiders past Altar)
    if (!found) {
      let bestLeakDistSq = Infinity;
      for (let i = 0; i < aliveHostiles.length; i++) {
        const e = aliveHostiles[i];
        if (!this.isLeakingEnemy(e, altarView)) {
          continue;
        }
        const dx = e.pos.x - hx;
        const dy = e.pos.y - hy;
        const dSq = dx * dx + dy * dy;
        if (dSq > minDistSq && dSq < bestLeakDistSq) {
          bestLeakDistSq = dSq;
          targetX = e.pos.x;
          targetY = e.pos.y;
          found = true;
          accentColor = COLOR_DANGER_RED;
        }
      }
    }

    // Priority 3: nearest distant live Milestone Boss
    if (!found) {
      let bestBossDistSq = Infinity;
      for (let i = 0; i < elitesOrBosses.length; i++) {
        const b = elitesOrBosses[i];
        if (!b.alive || b.kind !== 'boss' || b.team !== 'enemy') {
          continue;
        }
        const dx = b.pos.x - hx;
        const dy = b.pos.y - hy;
        const dSq = dx * dx + dy * dy;
        if (dSq > minDistSq && dSq < bestBossDistSq) {
          bestBossDistSq = dSq;
          targetX = b.pos.x;
          targetY = b.pos.y;
          found = true;
          accentColor = 0xf2a8ff;
        }
      }
    }

    // Priority 4: Map 2 distant enemy-held or uncontested enemy-seizing Astral Altar
    if (
      !found &&
      altarView !== null &&
      altarView.active &&
      (altarView.owner === 'enemy' ||
        (altarView.owner === 'neutral' &&
          !altarView.contested &&
          altarView.enemiesInside > 0 &&
          altarView.control <= -35))
    ) {
      const dx = altarView.pos.x - hx;
      const dy = altarView.pos.y - hy;
      if (dx * dx + dy * dy > minDistSq) {
        targetX = altarView.pos.x;
        targetY = altarView.pos.y;
        found = true;
        accentColor = COLOR_DANGER_RED;
      }
    }

    // Priority 5: most injured distant living ally tower (<78% HP) actively under enemy siege
    if (!found) {
      let worstTowerRatio = 0.78;
      for (let i = 0; i < towers.length; i++) {
        const tw = towers[i];
        if (!tw.alive || tw.team !== 'ally' || tw.maxHp <= 0) {
          continue;
        }
        const ratio = tw.hp / tw.maxHp;
        if (ratio >= worstTowerRatio) {
          continue;
        }
        const dx = tw.pos.x - hx;
        const dy = tw.pos.y - hy;
        if (dx * dx + dy * dy <= minDistSq) {
          continue;
        }
        const cachedSiege = i < this.towerSiegeFlagsScratch.length ? this.towerSiegeFlagsScratch[i] : 0;
        let underFire = cachedSiege === 2;
        if (cachedSiege === 0) {
          for (let j = 0; j < aliveHostiles.length; j++) {
            const e = aliveHostiles[j];
            if (!e.alive || e.team !== 'enemy') {
              continue;
            }
            const edx = e.pos.x - tw.pos.x;
            const edy = e.pos.y - tw.pos.y;
            if (edx * edx + edy * edy <= TOWER_SIEGE_RADIUS_SQ) {
              underFire = true;
              break;
            }
          }
          if (i < this.towerSiegeFlagsScratch.length) {
            this.towerSiegeFlagsScratch[i] = underFire ? 2 : 1;
          }
        }
        if (underFire) {
          worstTowerRatio = ratio;
          targetX = tw.pos.x;
          targetY = tw.pos.y;
          found = true;
          accentColor = 0xffe07d;
        }
      }
    }

    if (!found) {
      return;
    }

    const angle = Math.atan2(targetY - hy, targetX - hx);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const px = -sin;
    const py = cos;
    const pulse = Math.sin(this.elapsedTime * 7.2) * 0.5 + 0.5;
    const orbitR = Math.max(playerHero.radius * 1.45, 24) + 32 + pulse * 4.5;

    const tipX = hx + cos * (orbitR + 13);
    const tipY = hy + sin * (orbitR + 13);
    const baseX = hx + cos * (orbitR - 4);
    const baseY = hy + sin * (orbitR - 4);
    const notchX = hx + cos * (orbitR + 1);
    const notchY = hy + sin * (orbitR + 1);
    const wing = 10.5;

    const fx = this.fxGraphics;
    // Crisp subtle star-arc segment anchoring the chevron on the hero's compass ring
    fx.lineStyle(2.0, accentColor, 0.44 + pulse * 0.26);
    drawArcPoly(fx, hx, hy, orbitR - 4.5, angle - 0.45, 0.9, 10);

    // Deep night backing + glowing compass arrowhead pointing directly toward the crisis (2 triangles, zero earcut)
    const bgTipX = tipX + cos * 2;
    const bgTipY = tipY + sin * 2;
    const bgRightX = baseX + px * (wing + 2);
    const bgRightY = baseY + py * (wing + 2);
    const bgNotchX = notchX - cos * 1.5;
    const bgNotchY = notchY - sin * 1.5;
    const bgLeftX = baseX - px * (wing + 2);
    const bgLeftY = baseY - py * (wing + 2);
    fx.fillStyle(0x0b1024, 0.88);
    fx.fillTriangle(bgTipX, bgTipY, bgRightX, bgRightY, bgNotchX, bgNotchY);
    fx.fillTriangle(bgTipX, bgTipY, bgNotchX, bgNotchY, bgLeftX, bgLeftY);

    const fgRightX = baseX + px * wing;
    const fgRightY = baseY + py * wing;
    const fgLeftX = baseX - px * wing;
    const fgLeftY = baseY - py * wing;
    fx.fillStyle(accentColor, 0.86 + pulse * 0.14);
    fx.fillTriangle(tipX, tipY, fgRightX, fgRightY, notchX, notchY);
    fx.fillTriangle(tipX, tipY, notchX, notchY, fgLeftX, fgLeftY);

    // Warm ivory needle highlight along arrow spine for instant contrast over any terrain
    fx.lineStyle(1.8, COLOR_WARM_IVORY, 0.92);
    fx.lineBetween(notchX + cos * 1.2, notchY + sin * 1.2, tipX - cos * 2.0, tipY - sin * 2.0);
  }

  /**
   * Renders unobtrusive Wave 1-3 in-world astrolabe guidance cues (target beacon halo +
   * orbiting directional chevron around the player hero) using zero-allocation primitives.
   */
  private drawOnboardingWorldCue(
    playerHero: UnitState | null,
    cue: OnboardingWorldCue,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const tx = cue.targetPos.x;
    const ty = cue.targetPos.y;
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
      return;
    }

    const fx = this.fxGraphics;
    const pulse = Math.sin(this.elapsedTime * 5.4) * 0.5 + 0.5;
    const accent = sanitizeNonDangerColor(cue.color);

    // 1. Target beacon astrolabe halo (frontline clash / damaged tower / hottest lane defense point)
    if (tx >= minX - 64 && tx <= maxX + 64 && ty >= minY - 64 && ty <= maxY + 64) {
      const outerR = (cue.kind === 'repair_tower' ? 42 : 36) + pulse * 9;
      const innerR = cue.kind === 'repair_tower' ? 30 : 22;
      fx.lineStyle(2.4, accent, 0.44 + pulse * 0.34);
      drawRegularPolygon(fx, tx, ty, outerR, 20, this.elapsedTime * 0.45, false, true);
      fx.lineStyle(1.4, COLOR_WARM_IVORY, 0.42 + pulse * 0.28);
      drawRegularPolygon(fx, tx, ty, innerR, 16, -this.elapsedTime * 0.6, false, true);

      const rot = this.elapsedTime * 0.9;
      fx.lineStyle(2.0, accent, 0.65 + pulse * 0.25);
      for (let k = 0; k < 4; k++) {
        const a = rot + (Math.PI * k) / 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        fx.lineBetween(
          tx + c * (outerR - 5),
          ty + s * (outerR - 5),
          tx + c * (outerR + 6),
          ty + s * (outerR + 6),
        );
      }
    }

    // 2. Orbiting astrolabe directional chevron around living player hero for movement cues only
    //    (repair_tower teaches clicking the top-right HUD repair button, so it shows only the tower halo)
    if (cue.kind === 'repair_tower' || !playerHero || !playerHero.alive) {
      return;
    }
    const hx = playerHero.pos.x;
    const hy = playerHero.pos.y;
    const dx = tx - hx;
    const dy = ty - hy;
    const distSq = dx * dx + dy * dy;
    if (distSq <= 145 * 145) {
      return;
    }

    const angle = Math.atan2(dy, dx);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const px = -sin;
    const py = cos;
    const orbitR = Math.max(playerHero.radius * 1.45, 24) + 40 + pulse * 5;
    const tipX = hx + cos * (orbitR + 16);
    const tipY = hy + sin * (orbitR + 16);
    const baseX = hx + cos * (orbitR - 3);
    const baseY = hy + sin * (orbitR - 3);
    const notchX = hx + cos * (orbitR + 2.5);
    const notchY = hy + sin * (orbitR + 2.5);
    const wing = 12;

    fx.lineStyle(2.0, accent, 0.48 + pulse * 0.28);
    drawArcPoly(fx, hx, hy, orbitR - 4, angle - 0.5, 1.0, 12);

    // Night-sky backing + luminous amber/cyan chevron (2 triangles each, zero earcut)
    const bgTipX = tipX + cos * 2;
    const bgTipY = tipY + sin * 2;
    const bgRightX = baseX + px * (wing + 2);
    const bgRightY = baseY + py * (wing + 2);
    const bgNotchX = notchX - cos * 1.5;
    const bgNotchY = notchY - sin * 1.5;
    const bgLeftX = baseX - px * (wing + 2);
    const bgLeftY = baseY - py * (wing + 2);
    fx.fillStyle(0x0b1024, 0.86);
    fx.fillTriangle(bgTipX, bgTipY, bgRightX, bgRightY, bgNotchX, bgNotchY);
    fx.fillTriangle(bgTipX, bgTipY, bgNotchX, bgNotchY, bgLeftX, bgLeftY);

    const fgRightX = baseX + px * wing;
    const fgRightY = baseY + py * wing;
    const fgLeftX = baseX - px * wing;
    const fgLeftY = baseY - py * wing;
    fx.fillStyle(accent, 0.86 + pulse * 0.14);
    fx.fillTriangle(tipX, tipY, fgRightX, fgRightY, notchX, notchY);
    fx.fillTriangle(tipX, tipY, notchX, notchY, fgLeftX, fgLeftY);

    fx.lineStyle(1.6, COLOR_WARM_IVORY, 0.9);
    fx.lineBetween(notchX + cos * 1.2, notchY + sin * 1.2, tipX - cos * 2.0, tipY - sin * 2.0);

    // Two subtle stepping guide pips ahead of the chevron to pull the eye naturally toward the goal
    for (let step = 1; step <= 2; step++) {
      const pipDist = orbitR + 20 + step * 12 + pulse * 3;
      const pipR = step === 1 ? 3.2 : 2.3;
      fx.fillStyle(accent, step === 1 ? 0.62 : 0.36);
      drawRegularPolygon(fx, hx + cos * pipDist, hy + sin * pipDist, pipR, 4, angle, true, false);
    }
  }

  /**
   * Renders an interactive in-world preview when hovering/focusing top-right HUD tower controls
   * (`[H] 修塔`, `[重建塔]`, or any of the 9 `防线塔血` cells):
   * - On-screen: pulsing astrolabe dashed ring, 4 crisp right-angle corner brackets, projected
   *   overhead HP & `fortify_craft` shield overlay (`fillRect` only), and a single-line tag.
   * - Off-screen: orbiting astrolabe directional chevron around the living player hero.
   * Strictly zero Earcut, zero `strokeRect`, and zero danger red (`0xff3b5c`).
   */
  private drawTowerWorkPreview(
    view: SimWorldView,
    playerHero: UnitState | null,
    preview: TowerWorkPreview,
    viewMinX: number,
    viewMaxX: number,
    viewMinY: number,
    viewMaxY: number,
  ): void {
    if (view.phase === 'victory' || view.phase === 'defeat') {
      this.towerPreviewLabel?.setVisible(false);
      return;
    }
    const tower = this.unitByIdScratch.get(preview.towerId);
    if (
      tower === undefined ||
      tower.kind !== 'tower' ||
      tower.team !== 'ally' ||
      !Number.isFinite(tower.pos.x) ||
      !Number.isFinite(tower.pos.y)
    ) {
      this.towerPreviewLabel?.setVisible(false);
      return;
    }
    if (preview.kind === 'repair') {
      if (!tower.alive || Math.ceil(tower.hp) >= Math.ceil(tower.maxHp)) {
        this.towerPreviewLabel?.setVisible(false);
        return;
      }
    } else if (preview.kind === 'rebuild') {
      if (
        tower.alive ||
        (tower.towerRebuildWavesLeft !== undefined && tower.towerRebuildWavesLeft > 0)
      ) {
        this.towerPreviewLabel?.setVisible(false);
        return;
      }
    }

    const fx = this.fxGraphics;
    const x = tower.pos.x;
    const y = tower.pos.y;
    const tierScale = tower.towerTier === 'inner' ? 1.16 : tower.towerTier === 'wall' ? 1.08 : 1.0;
    const safeTowerRadius =
      Number.isFinite(tower.radius) && tower.radius > 0 ? tower.radius : 28;
    const r = Math.max(safeTowerRadius * 1.32, 40) * tierScale;
    const useSprites = this.ensureMinionSpriteTextures();
    const towerScale = r / TOWER_TEX_BASE_R;
    const ty = useSprites ? y - 9 * towerScale : y - 9;
    const t = this.elapsedTime;
    const pulse = Math.sin(t * 5.8) * 0.5 + 0.5;
    const affordable = preview.affordable !== false;

    const accent =
      preview.kind === 'repair'
        ? affordable
          ? 0xffe08a
          : 0x93c5fd
        : preview.kind === 'rebuild'
          ? affordable
            ? 0x7ceeff
            : 0x93c5fd
          : tower.alive
            ? 0xffe08a
            : 0x7ceeff;
    const healColor = affordable ? 0x6ef2b8 : 0x93c5fd;
    const shieldColor = 0x7ceeff;

    const inDrawRange =
      x >= viewMinX - CULL_PADDING &&
      x <= viewMaxX + CULL_PADDING &&
      y >= viewMinY - CULL_PADDING &&
      y <= viewMaxY + CULL_PADDING;
    const onScreen =
      x >= viewMinX + 16 &&
      x <= viewMaxX - 16 &&
      y >= viewMinY + 16 &&
      y <= viewMaxY - 16;

    if (inDrawRange) {
      const ringR = r + 13 + pulse * 3;
      drawDashedCircle(
        fx,
        x,
        y,
        ringR,
        16,
        (preview.kind === 'rebuild' ? -1 : 1) * t * 1.25,
        2.4,
        accent,
        0.72 + pulse * 0.24,
      );

      if (preview.kind === 'rebuild') {
        fx.lineStyle(1.6, accent, 0.45 + pulse * 0.25);
        drawRegularPolygon(fx, x, y, r * 0.92, 8, Math.PI / 8, false, true);
      }

      // 4 crisp right-angle corner brackets (pure lineBetween, zero strokeRect)
      const halfSpan = r + 17 + pulse * 2;
      const arm = 12;
      const bx0 = x - halfSpan;
      const bx1 = x + halfSpan;
      const by0 = y - halfSpan;
      const by1 = y + halfSpan;
      for (let pass = 0; pass < 2; pass++) {
        if (pass === 0) {
          fx.lineStyle(4.2, 0x090d1f, 0.78);
        } else {
          fx.lineStyle(2.2, accent, 0.94);
        }
        // Top-left
        fx.lineBetween(bx0, by0, bx0 + arm, by0);
        fx.lineBetween(bx0, by0, bx0, by0 + arm);
        // Top-right
        fx.lineBetween(bx1, by0, bx1 - arm, by0);
        fx.lineBetween(bx1, by0, bx1, by0 + arm);
        // Bottom-left
        fx.lineBetween(bx0, by1, bx0 + arm, by1);
        fx.lineBetween(bx0, by1, bx0, by1 - arm);
        // Bottom-right
        fx.lineBetween(bx1, by1, bx1 - arm, by1);
        fx.lineBetween(bx1, by1, bx1, by1 - arm);
      }

      if (preview.kind === 'repair') {
        const barW = 84;
        const barH = 8;
        const left = x - barW * 0.5;
        const barY = ty - r * 0.85 - 14;
        const safeMax = Math.max(1, Number.isFinite(tower.maxHp) ? tower.maxHp : 1);
        const curHp = clamp(Number.isFinite(tower.hp) ? tower.hp : 0, 0, safeMax);
        const curShield = Math.max(0, Number.isFinite(tower.shield) ? tower.shield : 0);
        const totalPool = Math.max(safeMax, curHp + curShield);
        const rawHeal =
          Number.isFinite(preview.healAmount) && (preview.healAmount ?? 0) > 0
            ? (preview.healAmount as number)
            : 0;
        const actualHeal = Math.max(0, Math.min(safeMax - curHp, rawHeal));
        const rawShieldGain =
          Number.isFinite(preview.shieldGain) && (preview.shieldGain ?? 0) > 0
            ? (preview.shieldGain as number)
            : 0;
        const curHpW = barW * clamp(curHp / totalPool, 0, 1);
        const projHpW = barW * clamp((curHp + actualHeal) / totalPool, 0, 1);
        const healSegW = Math.max(0, projHpW - curHpW);

        // Outer bar highlight frame via 4 fillRect strips (zero strokeRect)
        fx.fillStyle(accent, 0.65 + pulse * 0.28);
        fx.fillRect(left - 2, barY - 2, barW + 4, 1.5);
        fx.fillRect(left - 2, barY + barH + 0.5, barW + 4, 1.5);
        fx.fillRect(left - 2, barY - 2, 1.5, barH + 4);
        fx.fillRect(left + barW + 0.5, barY - 2, 1.5, barH + 4);

        if (healSegW > 0.5) {
          fx.fillStyle(healColor, 0.62 + pulse * 0.3);
          fx.fillRect(left + curHpW, barY, healSegW, barH);
          fx.fillStyle(0xffffff, 0.88);
          fx.fillRect(left + projHpW - 1, barY - 1, 1.5, barH + 2);
        }

        let hasTopShieldCap = false;
        if (rawShieldGain > 0 && affordable) {
          const remainingW = Math.max(0, barW - projHpW);
          if (remainingW >= 6) {
            const shieldSegW = Math.min(
              remainingW,
              Math.max(6, barW * clamp(rawShieldGain / totalPool, 0, 1)),
            );
            fx.fillStyle(shieldColor, 0.68 + pulse * 0.26);
            fx.fillRect(left + projHpW, barY, shieldSegW, barH);
          } else {
            const capW = Math.max(14, barW * clamp(rawShieldGain / safeMax, 0.16, 1));
            fx.fillStyle(shieldColor, 0.78 + pulse * 0.2);
            fx.fillRect(left, barY - 4, capW, 3);
            hasTopShieldCap = true;
          }
        }

        if (onScreen) {
          const displayHeal = Math.round(actualHeal);
          const displayShield = Math.round(rawShieldGain);
          const displayCost =
            Number.isFinite(preview.cost) && (preview.cost ?? 0) > 0
              ? Math.round(preview.cost as number)
              : 0;
          const labelText = affordable
            ? displayHeal > 0
              ? displayShield > 0
                ? `修缮 +${displayHeal}HP · +${displayShield}盾`
                : `修缮 +${displayHeal}HP`
              : '修缮目标'
            : displayCost > 0
              ? `修缮需 ${displayCost}g`
              : '金币不足';
          const labelColor = affordable ? '#b9fce0' : '#cbd5f5';
          const labelY = hasTopShieldCap ? barY - 19 : barY - 16;
          this.towerPreviewLabel = this.syncPrepWorldLabel(
            this.towerPreviewLabel,
            x,
            labelY,
            labelText,
            labelColor,
          );
        }
      } else if (preview.kind === 'rebuild') {
        if (onScreen) {
          const displayCost =
            Number.isFinite(preview.cost) && (preview.cost ?? 0) > 0
              ? Math.round(preview.cost as number)
              : 0;
          const labelText = affordable
            ? displayCost > 0
              ? `重建 ${displayCost}g · 2波完工`
              : '启动重建 · 2波完工'
            : displayCost > 0
              ? `重建需 ${displayCost}g`
              : '金币不足';
          const labelColor = affordable ? '#9cf6ff' : '#cbd5f5';
          this.towerPreviewLabel = this.syncPrepWorldLabel(
            this.towerPreviewLabel,
            x,
            y - r - 36,
            labelText,
            labelColor,
          );
        }
      } else {
        this.towerPreviewLabel?.setVisible(false);
      }
    }

    if (!onScreen) {
      this.towerPreviewLabel?.setVisible(false);
      if (
        playerHero !== null &&
        playerHero.alive &&
        Number.isFinite(playerHero.pos.x) &&
        Number.isFinite(playerHero.pos.y)
      ) {
        const hx = playerHero.pos.x;
        const hy = playerHero.pos.y;
        const dx = x - hx;
        const dy = y - hy;
        const distSq = dx * dx + dy * dy;
        if (distSq > 64 * 64) {
          const angle = Math.atan2(dy, dx);
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const px = -sin;
          const py = cos;
          const orbitR = Math.max(playerHero.radius * 1.45, 24) + 42 + pulse * 5;
          const tipX = hx + cos * (orbitR + 16);
          const tipY = hy + sin * (orbitR + 16);
          const baseX = hx + cos * (orbitR - 3);
          const baseY = hy + sin * (orbitR - 3);
          const notchX = hx + cos * (orbitR + 2.5);
          const notchY = hy + sin * (orbitR + 2.5);
          const wing = 12;

          fx.lineStyle(2.2, accent, 0.56 + pulse * 0.28);
          drawArcPoly(fx, hx, hy, orbitR - 4, angle - 0.48, 0.96, 12);

          fx.fillStyle(0x0b1024, 0.86);
          fx.fillTriangle(
            tipX + cos * 2,
            tipY + sin * 2,
            baseX + px * (wing + 2),
            baseY + py * (wing + 2),
            notchX - cos * 1.5,
            notchY - sin * 1.5,
          );
          fx.fillTriangle(
            tipX + cos * 2,
            tipY + sin * 2,
            notchX - cos * 1.5,
            notchY - sin * 1.5,
            baseX - px * (wing + 2),
            baseY - py * (wing + 2),
          );

          fx.fillStyle(accent, 0.88 + pulse * 0.12);
          fx.fillTriangle(tipX, tipY, baseX + px * wing, baseY + py * wing, notchX, notchY);
          fx.fillTriangle(tipX, tipY, notchX, notchY, baseX - px * wing, baseY - py * wing);

          fx.lineStyle(1.6, COLOR_WARM_IVORY, 0.9);
          fx.lineBetween(notchX + cos * 1.2, notchY + sin * 1.2, tipX - cos * 2.0, tipY - sin * 2.0);
        }
      }
    }
  }

  private drawMinion(unit: UnitState, showBarAlways: boolean): void {
    const g = this.unitGraphics;
    const x = unit.pos.x;
    const y = unit.pos.y;
    const cos = Math.cos(unit.facing);
    const sin = Math.sin(unit.facing);
    const px = -sin;
    const py = cos;
    const isAlly = unit.team === 'ally';
    const archetype: MinionArchetype = unit.minionArchetype ?? 'melee';
    const isSplitling = archetype === 'melee' && !isAlly && unit.name === '夜潮分裂体';
    const isWisp = isRiftWisp(unit);
    const isHexer = isSpireHexer(unit);
    const isCaller = isRiftCaller(unit);
    const safeRadius = Number.isFinite(unit.radius) && unit.radius > 0 ? unit.radius : 12;
    const r = isWisp
      ? Math.max(safeRadius * 1.62, 15)
      : isSplitling
        ? Math.max(safeRadius * 1.65, 17)
        : isCaller
          ? Math.max(safeRadius * 1.68, 26)
          : isHexer
            ? Math.max(safeRadius * 1.62, 24)
            : archetype === 'melee'
              ? Math.max(safeRadius * 1.72, 24)
              : archetype === 'ranged'
                ? Math.max(safeRadius * 1.68, 22)
                : Math.max(safeRadius * 1.54, 24);

    // Ground shadow + pre-baked GPU sprite fast path (1 MultiPipeline quad instead of ~75 Graphics cmds/minion)
    const shadowOffsetY = unit.flying ? r * 0.95 : r * 0.34;
    const useSprites = this.ensureMinionSpriteTextures();
    let drewBodySprite = false;

    if (useSprites) {
      const shImg = this.acquirePooledSprite(
        this.minionShadowPool,
        this.minionShadowUsed++,
        18,
        'bl_ms_shadow',
      );
      shImg
        .setPosition(x, y + shadowOffsetY)
        .setRotation(0)
        .setScale((r * 1.85) / 56, (r * 0.95) / 28)
        .setAlpha(unit.flying ? 0.34 : 0.48);

      let texKey: string | null = null;
      let baseR = 24;
      let drawY = y;
      let rot = unit.facing;
      let scaleX = 1;
      let scaleY = 1;

      if (isWisp) {
        texKey = 'bl_ms_enemy_wisp';
        baseR = 15;
        const pulse = 1 + Math.sin(this.elapsedTime * 11 + unit.id) * 0.08;
        scaleX = (r / baseR) * pulse;
        scaleY = scaleX;
      } else if (isSplitling) {
        texKey = 'bl_ms_enemy_splitling';
        baseR = 17;
        scaleX = r / baseR;
        scaleY = scaleX;
      } else if (!isCaller && !isHexer && archetype !== 'elite') {
        if (archetype === 'melee') {
          texKey = isAlly ? 'bl_ms_ally_melee' : 'bl_ms_enemy_melee';
          baseR = 24;
          scaleX = r / baseR;
          scaleY = scaleX;
        } else if (archetype === 'ranged') {
          texKey = isAlly ? 'bl_ms_ally_ranged' : 'bl_ms_enemy_ranged';
          baseR = 22;
          scaleX = r / baseR;
          scaleY = scaleX;
        } else if (archetype === 'siege') {
          texKey = isAlly ? 'bl_ms_ally_siege' : 'bl_ms_enemy_siege';
          baseR = 24;
          scaleX = r / baseR;
          scaleY = scaleX;
        } else if (archetype === 'flying') {
          texKey = isAlly ? 'bl_ms_ally_flying' : 'bl_ms_enemy_flying';
          baseR = 24;
          drawY = y - 5;
          const flap = Math.sin(this.elapsedTime * 12 + unit.id) * 0.11;
          scaleX = r / baseR;
          scaleY = scaleX * (1 + flap);
        } else if (archetype === 'shield') {
          texKey = isAlly ? 'bl_ms_ally_shield' : 'bl_ms_enemy_shield';
          baseR = 24;
          scaleX = r / baseR;
          scaleY = scaleX;
        } else if (archetype === 'bomber') {
          texKey = 'bl_ms_enemy_bomber';
          baseR = 24;
          rot = this.elapsedTime * 2.2;
          const pulse = Math.sin(this.elapsedTime * 9 + unit.id) * 0.055;
          scaleX = (r / baseR) * (1 + pulse);
          scaleY = scaleX;
        } else if (archetype === 'healer') {
          texKey = isAlly ? 'bl_ms_ally_healer' : 'bl_ms_enemy_healer';
          baseR = 24;
          rot = 0;
          scaleX = r / baseR;
          scaleY = scaleX;
        }
      }

      if (texKey !== null) {
        const bodyImg = this.acquirePooledSprite(
          this.minionBodyPool,
          this.minionBodyUsed++,
          19,
          texKey,
        );
        bodyImg.setPosition(x, drawY).setRotation(rot).setScale(scaleX, scaleY).setAlpha(1);
        drewBodySprite = true;
      }
    } else {
      g.fillStyle(0x050814, unit.flying ? 0.34 : 0.48);
      drawPolyEllipse(g, x, y + shadowOffsetY, r * 1.85, r * 0.95, 10, true, false);
    }

    if (drewBodySprite) {
      // Body rendered via GPU sprite pool; fall through directly to shield & overhead HP bar
    } else if (isWisp) {
      // Phase-3b summoned Rift Wisp (`夜隙幼影`): sleek indigo-violet 3-point shadow wisp with pale core
      const pulse = Math.sin(this.elapsedTime * 11 + unit.id) * 0.1;
      g.fillStyle(0x4c1d95, 1);
      g.lineStyle(1.9, 0xb794ff, 0.98);
      drawRegularPolygon(g, x, y, r * (1.22 + pulse), 3, unit.facing, true, true);
      g.fillStyle(0xf3e8ff, 0.96);
      drawRegularPolygon(g, x + cos * r * 0.18, y + sin * r * 0.18, r * 0.3, 6, 0, true, false);
    } else if (isSplitling) {
      // Agile violet-magenta twin-prong splitling dart (distinct from bulky armored melee infantry)
      g.fillStyle(0x7c22ad, 1);
      g.lineStyle(2, 0xf29eff, 0.98);
      drawRotatedQuad(
        g,
        x,
        y,
        cos,
        sin,
        r * 1.45,
        0,
        -r * 0.45,
        r * 0.88,
        -r * 0.92,
        0,
        -r * 0.45,
        -r * 0.88,
        true,
        true,
      );
      g.fillStyle(0xffe8ff, 0.96);
      drawRegularPolygon(g, x + cos * r * 0.16, y + sin * r * 0.16, r * 0.34, 4, unit.facing, true, false);
    } else if (archetype === 'melee') {
      // Unmistakable armored frontline infantry: broad pauldrons + helmet + left heater shield + right blade
      const bodyFill = isAlly ? 0x1e8f82 : 0x461c78;
      const trimColor = isAlly ? 0xf2c86b : 0xb36bff;
      const bladeColor = isAlly ? COLOR_WARM_IVORY : 0xe3b0ff;

      // Broad armored shoulders (perpendicular to facing)
      g.fillStyle(bodyFill, 1);
      g.lineStyle(1.8, trimColor, 0.95);
      drawRegularPolygon(g, x + px * r * 0.48, y + py * r * 0.48, r * 0.42, 10, 0, true, true);
      drawRegularPolygon(g, x - px * r * 0.48, y - py * r * 0.48, r * 0.42, 10, 0, true, true);

      // Right-hand protruding melee sword / halberd blade
      const handRx = x - px * r * 0.52 + cos * r * 0.18;
      const handRy = y - py * r * 0.52 + sin * r * 0.18;
      const tipRx = handRx + cos * r * 1.12;
      const tipRy = handRy + sin * r * 1.12;
      g.lineStyle(3.2, bladeColor, 0.96);
      g.lineBetween(handRx, handRy, tipRx, tipRy);
      g.lineStyle(2, trimColor, 0.95);
      g.lineBetween(
        handRx + cos * r * 0.24 - px * 4.5,
        handRy + sin * r * 0.24 - py * 4.5,
        handRx + cos * r * 0.24 + px * 4.5,
        handRy + sin * r * 0.24 + py * 4.5,
      );

      // Left-front heavy curved heater shield (instant melee read)
      const shX = x + px * r * 0.36 + cos * r * 0.52;
      const shY = y + py * r * 0.36 + sin * r * 0.52;
      g.lineStyle(4.2, isAlly ? COLOR_AMBER_GOLD : 0xc280ff, 0.98);
      drawArcPoly(g, shX - cos * r * 0.38, shY - sin * r * 0.38, r * 0.78, unit.facing - 0.62, 1.47, 18);

      // Central armored helmet + visor crest
      g.fillStyle(isAlly ? 0x2fc2ad : 0x6229a8, 1);
      g.lineStyle(2, trimColor, 0.98);
      drawRegularPolygon(g, x, y, r * 0.52, 10, 0, true, true);
      g.fillStyle(bladeColor, 0.92);
      drawRegularPolygon(g, x + cos * r * 0.22, y + sin * r * 0.22, r * 0.18, 6, 0, true, false);
    } else if (archetype === 'ranged') {
      // Unmistakable ranged silhouette: slim hooded cloak + wide forward crossbow (ally) or orb-staff (enemy)
      if (isAlly) {
        // Slim golden-teal hooded cloak body
        g.fillStyle(0x2c4b6e, 1);
        g.lineStyle(1.8, 0xf2cf7e, 0.95);
        drawRotatedQuad(
          g,
          x,
          y,
          cos,
          sin,
          r * 0.55,
          0,
          -r * 0.2,
          r * 0.62,
          -r * 0.95,
          0,
          -r * 0.2,
          -r * 0.62,
          true,
          true,
        );

        // Prominent forward crossbow bow-arms (wide T-arc clearly distinct from melee shield!)
        const bowX = x + cos * r * 0.72;
        const bowY = y + sin * r * 0.72;
        g.lineStyle(3.2, 0xf2c968, 0.98);
        g.beginPath();
        g.moveTo(bowX + px * r * 0.78 - cos * r * 0.25, bowY + py * r * 0.78 - sin * r * 0.25);
        g.lineTo(bowX + cos * r * 0.12, bowY + sin * r * 0.12);
        g.lineTo(bowX - px * r * 0.78 - cos * r * 0.25, bowY - py * r * 0.78 - sin * r * 0.25);
        g.strokePath();

        // Glowing loaded amber bolt shaft + arrowhead
        g.lineStyle(2.4, COLOR_WARM_IVORY, 0.98);
        g.lineBetween(x + cos * r * 0.1, y + sin * r * 0.1, x + cos * r * 1.25, y + sin * r * 1.25);
        g.fillStyle(0xffe07d, 1);
        drawRegularPolygon(g, x + cos * r * 1.22, y + sin * r * 1.22, 3.2, 6, 0, true, false);

        // Hooded archer head
        g.fillStyle(0xf0c975, 1);
        g.lineStyle(1.6, COLOR_WARM_IVORY, 0.92);
        drawRegularPolygon(g, x - cos * r * 0.08, y - sin * r * 0.08, r * 0.42, 10, 0, true, true);
      } else {
        // Enemy ranged caster/archer: slender dark-magenta hooded mantle + forward floating arcane orb staff
        g.fillStyle(0x6e1b6e, 1);
        g.lineStyle(1.8, 0xf085ff, 0.96);
        drawRotatedQuad(
          g,
          x,
          y,
          cos,
          sin,
          r * 0.62,
          0,
          -r * 0.25,
          r * 0.58,
          -r * 1.05,
          0,
          -r * 0.25,
          -r * 0.58,
          true,
          true,
        );

        // Long forward caster staff + bright glowing magenta focus orb
        const staffBaseX = x - px * r * 0.32;
        const staffBaseY = y - py * r * 0.32;
        const orbX = x + cos * r * 1.08;
        const orbY = y + sin * r * 1.08;
        g.lineStyle(2.4, 0xc77dff, 0.92);
        g.lineBetween(staffBaseX, staffBaseY, orbX, orbY);
        g.fillStyle(0xe86bff, 0.38);
        drawRegularPolygon(g, orbX, orbY, r * 0.46, 10, 0, true, false);
        g.fillStyle(0xffa8ff, 0.98);
        drawRegularPolygon(g, orbX, orbY, r * 0.26, 8, 0, true, false);
        g.fillStyle(0xffffff, 0.96);
        drawRegularPolygon(g, orbX, orbY, r * 0.12, 6, 0, true, false);

        // Hooded head
        g.fillStyle(0x9a2992, 1);
        g.lineStyle(1.6, 0xf7b8ff, 0.95);
        drawRegularPolygon(g, x - cos * r * 0.08, y - sin * r * 0.08, r * 0.4, 10, 0, true, true);
      }
    } else if (archetype === 'siege') {
      // Heavy wheeled siege battering carriage with cannon barrel
      g.fillStyle(isAlly ? 0x2f7d76 : 0x3b1866, 1);
      g.lineStyle(2.4, isAlly ? COLOR_AMBER_GOLD : 0xc16eff, 0.96);
      drawRegularPolygon(g, x, y, r * 1.15, 6, unit.facing, true, true);
      g.lineStyle(4.5, isAlly ? COLOR_WARM_IVORY : 0xe8a8ff, 0.95);
      g.lineBetween(x, y, x + cos * r * 1.42, y + sin * r * 1.42);
      g.fillStyle(COLOR_AMBER_GOLD, 0.9);
      drawRegularPolygon(g, x, y, r * 0.35, 8, 0, true, false);
    } else if (archetype === 'flying') {
      // Elevated twin-wing sky bat/dart
      const flap = Math.sin(this.elapsedTime * 12 + unit.id) * 0.15;
      g.fillStyle(isAlly ? 0x58d4c8 : 0x7a2ca8, 1);
      g.lineStyle(1.9, isAlly ? COLOR_WARM_IVORY : 0xe399ff, 0.95);
      drawRotatedQuad(
        g,
        x,
        y - 5,
        cos,
        sin,
        r * 1.32,
        0,
        -r * 0.45,
        r * (1.35 + flap),
        -r * 0.32,
        0,
        -r * 0.45,
        -r * (1.35 + flap),
        true,
        true,
      );
    } else if (archetype === 'shield') {
      // Heavy front-shield bulwark unit
      g.fillStyle(isAlly ? 0x26998a : 0x451c78, 1);
      g.lineStyle(2, isAlly ? COLOR_AMBER_GOLD : 0xb170ff, 0.95);
      drawRegularPolygon(g, x, y, r * 0.9, 12, 0, true, true);
      g.lineStyle(5, isAlly ? COLOR_WARM_IVORY : 0xdca8ff, 0.98);
      drawArcPoly(g, x, y, r * 1.16, unit.facing - 1.05, 2.1, 20);
    } else if (archetype === 'bomber') {
      // Spiky volatile star orb (violet-amber, never red outline)
      const pulse = Math.sin(this.elapsedTime * 9 + unit.id) * 0.5 + 0.5;
      g.fillStyle(0x7c1f94, 1);
      g.lineStyle(2, 0xffb35c, 0.98);
      drawFourPointStar(g, x, y, r * (1.25 + pulse * 0.14), r * 0.58, this.elapsedTime * 2.2, true, true);
      g.fillStyle(0xffe19c, 0.96);
      drawRegularPolygon(g, x, y, r * 0.36, 8, 0, true, false);
    } else if (isCaller) {
      // Phase-3b Summoner (`夜隙唤潮者`): twin-horned indigo altar-mage + rotating rift crescent halo + flanking runes
      const spin = this.elapsedTime * 1.9 + unit.id * 0.5;
      drawDashedCircle(g, x, y, r * 1.32, 12, spin, 2.1, 0x9b7aff, 0.88);
      g.fillStyle(0x2a1463, 1);
      g.lineStyle(2.4, 0xb99aff, 0.98);
      drawRegularPolygon(g, x, y, r * 0.96, 8, Math.PI / 8, true, true);
      // Twin summoning horns arching forward along facing
      g.lineStyle(2.8, 0xd8c4ff, 0.96);
      drawArcPoly(g, x + cos * r * 0.25, y + sin * r * 0.25, r * 0.82, unit.facing - 1.1, 2.2, 14);
      // Central void rift eye core
      g.fillStyle(0xe8dcff, 0.98);
      drawFourPointStar(g, x, y, r * 0.54, r * 0.22, -spin, true, false);
      // Twin flanking arcane sigil diamonds
      for (let side = -1; side <= 1; side += 2) {
        const rx = x + px * side * (r * 1.18);
        const ry = y + py * side * (r * 1.18);
        g.fillStyle(0x7c4dff, 0.95);
        g.lineStyle(1.4, 0xe8dcff, 0.92);
        drawRegularPolygon(g, rx, ry, 4.8, 4, spin * side, true, true);
      }
    } else if (isHexer) {
      // Phase-3 Rift Spire-Hexer (`夜潮蚀塔使`): obsidian crystal prism + 3 orbiting amethyst shards + glowing core
      const orbitT = this.elapsedTime * 2.4 + unit.id * 0.7;
      g.lineStyle(1.8, 0xb870ff, 0.78);
      drawRegularPolygon(g, x, y, r * 1.24, 6, -this.elapsedTime * 0.9, false, true);
      g.fillStyle(0x3b136e, 1);
      g.lineStyle(2.3, 0xd48cff, 0.98);
      drawRegularPolygon(g, x, y, r * 0.98, 4, unit.facing + Math.PI / 4, true, true);
      g.fillStyle(0xf2d4ff, 0.96);
      drawRegularPolygon(g, x, y, r * 0.34, 4, orbitT, true, false);
      // 3 orbiting dark-violet hex shards
      for (let s = 0; s < 3; s++) {
        const a = orbitT + (TAU * s) / 3;
        const sx = x + Math.cos(a) * (r * 1.32);
        const sy = y + Math.sin(a) * (r * 1.32);
        g.fillStyle(0x9b4dff, 0.95);
        g.lineStyle(1.4, 0xf2d4ff, 0.92);
        drawRegularPolygon(g, sx, sy, 4.4, 4, a, true, true);
      }
    } else if (archetype === 'healer') {
      // Robed priest with bright mint-green healing cross
      g.fillStyle(isAlly ? 0x28997d : 0x5c238f, 1);
      g.lineStyle(2, 0x8ef5c8, 0.95);
      drawRegularPolygon(g, x, y, r * 0.95, 12, 0, true, true);
      g.lineStyle(3, 0xd8fff0, 0.98);
      g.lineBetween(x - r * 0.48, y, x + r * 0.48, y);
      g.lineBetween(x, y - r * 0.48, x, y + r * 0.48);
    } else if (unit.eliteAffix === 'splitter') {
      // Phase-2 Splitting Elite: cracked dual-lobe shell + pulsing center cleavage seam + twin glowing nuclei
      const pulse = Math.sin(this.elapsedTime * 7.5 + unit.id) * 0.5 + 0.5;
      const spread = r * (0.42 + pulse * 0.1);
      g.lineStyle(2.4, 0xeb80ff, 0.92);
      drawRegularPolygon(g, x, y, r * 1.48, 6, this.elapsedTime * 0.95, false, true);
      // Dual flanking lobes ready to cleave apart
      for (let side = -1; side <= 1; side += 2) {
        const lx = x + px * side * spread;
        const ly = y + py * side * spread;
        g.fillStyle(0x5b1d96, 1);
        g.lineStyle(2.2, 0xf29eff, 0.98);
        drawRegularPolygon(g, lx, ly, r * 0.72, 4, unit.facing, true, true);
        g.fillStyle(0xffdeff, 0.96);
        drawRegularPolygon(g, lx, ly, r * 0.24, 6, 0, true, false);
      }
      // Luminous center cleavage seam line
      g.lineStyle(2.4, 0xffe494, 0.88 + pulse * 0.12);
      g.lineBetween(
        x - cos * r * 0.95,
        y - sin * r * 0.95,
        x + cos * r * 0.95,
        y + sin * r * 0.95,
      );
    } else {
      // Elite: larger crowned faceted commander + spinning affix hex
      const affixColor =
        unit.eliteAffix === 'frenzy'
          ? 0xffa64d
          : unit.eliteAffix === 'fortified'
            ? 0x70d6ff
            : unit.eliteAffix === 'swift'
              ? 0x7effb2
              : 0xe37aff;
      g.lineStyle(2.4, affixColor, 0.9);
      drawRegularPolygon(g, x, y, r * 1.45, 6, this.elapsedTime * 0.8, false, true);
      g.fillStyle(0x521d8c, 1);
      g.lineStyle(2.4, affixColor, 0.98);
      drawRegularPolygon(g, x, y, r * 1.12, 4, unit.facing, true, true);
      g.fillStyle(COLOR_WARM_IVORY, 0.95);
      drawRegularPolygon(g, x, y, r * 0.32, 8, 0, true, false);
    }

    if (unit.shield > 0) {
      g.lineStyle(1.8, 0xffe494, 0.88);
      drawRegularPolygon(g, x, y, r + 4, 14, 0, false, true);
    }
    if (isAlly) {
      let hasAllyAsBuff = false;
      for (let s = 0; s < unit.statuses.length; s++) {
        const st = unit.statuses[s];
        if (st.kind === 'attack_speed_buff' && st.remainingTicks > 0 && (st.magnitude ?? 0) > 0) {
          hasAllyAsBuff = true;
          break;
        }
      }
      if (hasAllyAsBuff) {
        g.lineStyle(1.6, 0xbef264, 0.82);
        drawArcPoly(g, x, y, r + 3.5, unit.facing - 0.85, 1.7, 6);
      }
    } else {
      this.drawEnemyHardCcIndicators(unit, r, this.elapsedTime);
    }

    const isDamaged = unit.hp < unit.maxHp - 0.5 || unit.shield > 0;
    const isPriority = archetype === 'elite' || archetype === 'siege' || isHexer || isCaller;
    if (showBarAlways || isDamaged || isPriority) {
      const barColor = isAlly ? 0x3ed9b8 : isCaller ? 0xa480ff : isHexer ? 0xd48cff : 0xb85cff;
      const barWidth = isPriority ? 40 : 30;
      this.drawOverheadBar(x, y - r - 9, barWidth, 4.5, unit.hp, unit.maxHp, unit.shield, barColor);
    }
  }

  private drawBossOrBeast(unit: UnitState, currentTick: number): void {
    const g = this.unitGraphics;
    const x = unit.pos.x;
    const y = unit.pos.y;
    const r = Math.max(unit.radius * 1.18, 34);
    const t = this.elapsedTime;
    const cos = Math.cos(unit.facing);
    const sin = Math.sin(unit.facing);
    const px = -sin;
    const py = cos;
    const pulse = Math.sin(t * 4.2) * 0.5 + 0.5;
    const isBeast = unit.kind === 'beast';
    const accent = isBeast ? 0x62e6c5 : unit.accentColor || 0xc85eff;

    // Commanding drop shadow + threat aura pedestal
    g.fillStyle(0x050814, 0.64);
    drawPolyEllipse(g, x, y + r * 0.36, r * 2.48, r * 1.36, 16);

    g.fillStyle(isBeast ? 0x26b89e : 0x6b1d8c, 0.16 + pulse * 0.08);
    drawRegularPolygon(g, x, y, r + 14 + pulse * 3, 18, 0, true, false);
    drawDashedCircle(g, x, y, r + 12, 18, t * 0.65, 2.2, isBeast ? 0x62e6c5 : 0xd67aff, 0.72);

    if (isBeast) {
      if (unit.bossId === 'beast_gloom_stag') {
        // W6 幽林角兽: Sleek obsidian-emerald diamond body + twin branching crystal antlers + turquoise star core
        g.fillStyle(0x12303a, 1);
        g.lineStyle(2.8, 0x62e6c5, 0.96);
        drawRegularPolygon(g, x, y, r * 0.92, 4, unit.facing, true, true);
        // Twin branching crystal antlers sweeping forward-outward
        g.lineStyle(3.2, 0x9cf7e1, 0.95);
        for (let side = -1; side <= 1; side += 2) {
          const ax0 = x + cos * r * 0.25 + px * side * r * 0.36;
          const ay0 = y + sin * r * 0.25 + py * side * r * 0.36;
          const ax1 = x + cos * r * 0.85 + px * side * r * 0.86;
          const ay1 = y + sin * r * 0.85 + py * side * r * 0.86;
          const ax2 = x + cos * r * 1.32 + px * side * r * 0.56;
          const ay2 = y + sin * r * 1.32 + py * side * r * 0.56;
          const ax3 = x + cos * r * 0.96 + px * side * r * 1.16;
          const ay3 = y + sin * r * 0.96 + py * side * r * 1.16;
          g.lineBetween(ax0, ay0, ax1, ay1);
          g.lineBetween(ax1, ay1, ax2, ay2);
          g.lineBetween(ax1, ay1, ax3, ay3);
        }
        g.fillStyle(0x52e0ba, 0.9);
        drawFourPointStar(g, x, y, r * 0.62, r * 0.24, -t * 0.9, true, false);
        g.fillStyle(COLOR_WARM_IVORY, 0.98);
        drawRegularPolygon(g, x, y, r * 0.2, 8, 0, true, false);
      } else if (unit.bossId === 'beast_moss_ursine') {
        // W12 苍苔夜熊: Heavy hexagonal moss-stone hulk + twin shoulder boulders + glowing jade claw crest
        g.fillStyle(0x163830, 1);
        g.lineStyle(3.2, 0x4fd9a8, 0.96);
        drawRegularPolygon(g, x, y, r, 6, unit.facing + Math.PI / 6, true, true);
        for (let side = -1; side <= 1; side += 2) {
          const sx = x + px * side * r * 0.72 + cos * r * 0.08;
          const sy = y + py * side * r * 0.72 + sin * r * 0.08;
          g.fillStyle(0x225245, 1);
          g.lineStyle(2.2, 0x9cf7d8, 0.92);
          drawRegularPolygon(g, sx, sy, r * 0.4, 5, unit.facing + side * 0.35, true, true);
        }
        g.fillStyle(0x7ff5cc, 0.9);
        drawFourPointStar(g, x, y, r * 0.58, r * 0.26, t * 0.75, true, false);
        g.fillStyle(COLOR_AMBER_GOLD, 0.96);
        drawRegularPolygon(g, x, y, r * 0.2, 8, 0, true, false);
      } else if (unit.bossId === 'beast_astral_wyrm') {
        // W18 蚀星古龙: Sweeping dual crescent astral wings + horned drake crest + 3 orbiting emerald star orbs
        g.fillStyle(0x102b38, 1);
        g.lineStyle(3.2, 0x7ef5dc, 0.98);
        drawFourPointStar(g, x, y, r * 1.24, r * 0.62, unit.facing + Math.PI / 4, true, true);
        g.fillStyle(0x1b4754, 1);
        g.lineStyle(2.4, COLOR_AMBER_GOLD, 0.94);
        drawRegularPolygon(g, x, y, r * 0.76, 8, -t * 0.5, true, true);
        g.fillStyle(0x98ffe8, 0.94);
        drawFourPointStar(g, x, y, r * 0.52, r * 0.2, t * 1.0, true, false);
        for (let i = 0; i < 3; i++) {
          const a = t * 1.45 + (TAU * i) / 3;
          const ox = x + Math.cos(a) * (r * 1.18);
          const oy = y + Math.sin(a) * (r * 1.18);
          g.fillStyle(0x7ef5dc, 0.96);
          g.lineStyle(1.4, COLOR_WARM_IVORY, 0.9);
          drawRegularPolygon(g, ox, oy, 6.2, 4, a, true, true);
        }
      } else {
        g.fillStyle(0x16333d, 1);
        g.lineStyle(2.8, accent, 0.96);
        drawRegularPolygon(g, x, y, r, 6, unit.facing, true, true);
        g.fillStyle(accent, 0.85);
        drawFourPointStar(g, x, y, r * 0.72, r * 0.28, -t * 0.8, true, false);
        g.fillStyle(COLOR_WARM_IVORY, 0.95);
        drawRegularPolygon(g, x, y, r * 0.24, 10, 0, true, false);
      }
    } else if (unit.bossId === 'boss_ironmaw') {
      // W5 裂垣铁颚: Heavy octagonal armored juggernaut + twin front siege mandibles + shoulder spikes
      g.fillStyle(0x2d174a, 1);
      g.lineStyle(3.2, 0xe08cff, 0.96);
      drawRegularPolygon(g, x, y, r, 8, unit.facing + Math.PI / 8, true, true);

      // Twin armored shoulder plates
      for (let side = -1; side <= 1; side += 2) {
        const sx = x + px * side * r * 0.78 - cos * r * 0.14;
        const sy = y + py * side * r * 0.78 - sin * r * 0.14;
        g.fillStyle(0x46226e, 1);
        g.lineStyle(2.2, COLOR_BRASS_BRIGHT, 0.94);
        drawRegularPolygon(g, sx, sy, r * 0.36, 4, unit.facing + side * 0.4, true, true);
      }

      // Twin jagged forward siege mandibles
      g.fillStyle(0xffe094, 0.96);
      g.lineStyle(2, 0x3b175c, 0.95);
      for (let side = -1; side <= 1; side += 2) {
        const bx = x + cos * r * 0.62 + px * side * r * 0.42;
        const by = y + sin * r * 0.62 + py * side * r * 0.42;
        const tx = x + cos * r * 1.38 + px * side * r * 0.16;
        const ty = y + sin * r * 1.38 + py * side * r * 0.16;
        const ix = x + cos * r * 0.88 + px * side * r * 0.12;
        const iy = y + sin * r * 0.88 + py * side * r * 0.12;
        g.fillTriangle(bx, by, tx, ty, ix, iy);
        g.beginPath();
        g.moveTo(bx, by);
        g.lineTo(tx, ty);
        g.lineTo(ix, iy);
        g.closePath();
        g.strokePath();
      }

      // Glowing violet-amber furnace core
      g.fillStyle(0xd966ff, 0.9);
      drawFourPointStar(g, x, y, r * 0.56, r * 0.24, t * 0.6, true, false);
      g.fillStyle(COLOR_WARM_IVORY, 0.98);
      drawRegularPolygon(g, x, y, r * 0.18, 8, 0, true, false);
    } else if (unit.bossId === 'boss_duskweaver') {
      // W10 暮影织潮者: Floating double astrolabe rings + hooded void weaver + 4 orbiting rift shards
      g.lineStyle(2.2, 0xc77dff, 0.86);
      drawRegularPolygon(g, x, y, r * 1.06, 20, t * 0.9, false, true);
      g.fillStyle(0x28114d, 1);
      g.lineStyle(2.8, 0xe899ff, 0.96);
      drawRegularPolygon(g, x, y, r * 0.82, 6, -t * 0.5, true, true);
      for (let i = 0; i < 4; i++) {
        const a = t * 1.3 + (TAU * i) / 4;
        const ox = x + Math.cos(a) * (r * 1.08);
        const oy = y + Math.sin(a) * (r * 1.08);
        g.fillStyle(0xf09cff, 0.95);
        drawRegularPolygon(g, ox, oy, 6.5, 4, a, true, false);
      }
      g.fillStyle(0xb968ff, 0.92);
      drawFourPointStar(g, x, y, r * 0.62, r * 0.2, t * 1.1, true, false);
      g.fillStyle(COLOR_WARM_IVORY, 0.98);
      drawRegularPolygon(g, x, y, r * 0.2, 8, 0, true, false);
    } else if (unit.bossId === 'boss_cinderhusk') {
      // W15 焚夜巨骸: Jagged volcanic obsidian titan + molten ember furnace + orbiting cinders
      g.fillStyle(0x3a1238, 1);
      g.lineStyle(3.2, 0xff7b9c, 0.95);
      drawFourPointStar(g, x, y, r * 1.14, r * 0.74, unit.facing + Math.PI / 8, true, true);
      g.fillStyle(0xff8c42, 0.92);
      drawFourPointStar(g, x, y, r * 0.66, r * 0.3, -t * 1.1, true, false);
      g.fillStyle(0xfff0c2, 0.98);
      drawRegularPolygon(g, x, y, r * 0.24, 8, 0, true, false);
      for (let i = 0; i < 5; i++) {
        const a = -t * 1.6 + (TAU * i) / 5;
        g.fillStyle(0xffa94d, 0.88);
        drawRegularPolygon(g, x + Math.cos(a) * (r * 1.12), y + Math.sin(a) * (r * 1.12), 4.5, 4, a, true, false);
      }
    } else if (unit.bossId === 'boss_eclipse_sovereign') {
      // W20 永夜蚀主: Towering crowned eclipse monarch + 3 orbiting dark-moon crescents + royal brass-violet halo
      g.lineStyle(3, COLOR_AMBER_GOLD, 0.92);
      drawRegularPolygon(g, x, y, r * 1.16, 24, t * 0.45, false, true);
      g.fillStyle(0x1f0d45, 1);
      g.lineStyle(3.2, 0xd88cff, 0.98);
      drawRegularPolygon(g, x, y, r, 8, t * 0.3, true, true);
      g.fillStyle(0x471a85, 0.96);
      drawFourPointStar(g, x, y, r * 0.86, r * 0.36, -t * 0.6, true, false);
      g.fillStyle(0xffe08a, 0.96);
      drawFourPointStar(g, x, y, r * 0.46, r * 0.18, t * 0.9, true, false);
      for (let i = 0; i < 3; i++) {
        const a = t * 1.25 + (TAU * i) / 3;
        const mx = x + Math.cos(a) * (r * 1.22);
        const my = y + Math.sin(a) * (r * 1.22);
        g.fillStyle(0xffd26a, 0.96);
        g.lineStyle(1.6, 0x2d1058, 0.95);
        drawRegularPolygon(g, mx, my, 8, 6, a, true, true);
      }
    } else {
      g.fillStyle(0x2d104f, 1);
      g.lineStyle(2.8, accent, 0.96);
      drawRegularPolygon(g, x, y, r, 6, unit.facing, true, true);
      g.fillStyle(accent, 0.85);
      drawFourPointStar(g, x, y, r * 0.72, r * 0.28, -t * 0.8, true, false);
      g.fillStyle(COLOR_WARM_IVORY, 0.95);
      drawRegularPolygon(g, x, y, r * 0.24, 10, 0, true, false);
    }

    // Active boss shield barrier (Carapace / Umbral Aegis)
    if (unit.shield > 0) {
      g.lineStyle(3.2, 0xffe07d, 0.94);
      drawRegularPolygon(g, x, y, r + 7, 20, -t * 0.8, false, true);
      g.lineStyle(1.8, 0x8ef2ff, 0.75);
      drawRegularPolygon(g, x, y, r + 11, 20, t * 0.6, false, true);
    }

    // Crown-Shattered 2s vulnerability ring (+25% damage taken; bright gold + star white, zero danger red)
    const crownShatterUntil = !isBeast ? this.crownShatterUntilByBossId.get(unit.id) : undefined;
    const crownShatterStart = !isBeast ? this.crownShatterStartByBossId.get(unit.id) : undefined;
    if (
      crownShatterUntil !== undefined &&
      crownShatterStart !== undefined &&
      currentTick >= crownShatterStart &&
      currentTick < crownShatterUntil
    ) {
      const vulnPulse = Math.sin(t * 10.5) * 0.5 + 0.5;
      const vulnR = r + 15 + vulnPulse * 2.5;
      drawDashedCircle(g, x, y, vulnR, 16, -t * 1.9, 2.8, 0xffd966, 0.8 + vulnPulse * 0.2);
      const notchIn = vulnR - 6;
      const notchOut = vulnR + 6;
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + (TAU * k) / 4 + t * 0.45;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        g.lineStyle(2.6, 0xf5c451, 0.88 + vulnPulse * 0.12);
        g.lineBetween(x + ca * notchIn, y + sa * notchIn, x + ca * notchOut, y + sa * notchOut);
        g.lineStyle(1.3, 0xfff8dc, 0.95);
        g.lineBetween(
          x + ca * (notchIn + 1.5),
          y + sa * (notchIn + 1.5),
          x + ca * (notchOut - 1.5),
          y + sa * (notchOut - 1.5),
        );
      }
    }

    this.drawEnemyHardCcIndicators(unit, r, t);

    // Overhead HP + Shield bar + crisp Boss nameplate
    const barY = y - r - 18;
    this.drawOverheadBar(
      x,
      barY,
      isBeast ? 82 : 98,
      isBeast ? 7 : 8.5,
      unit.hp,
      unit.maxHp,
      unit.shield,
      isBeast ? 0x5be3c1 : 0xd95eff,
    );
    this.syncUnitLabel(
      unit.id,
      x,
      barY - 12,
      unit.name || (isBeast ? '夜幕巨兽' : '夜潮首领'),
      isBeast ? '#9bf5dd' : '#ffd8f0',
    );
  }

  /**
   * Renders concise zero-Earcut hard-CC indicators (stun / root / silence) on enemy Bosses,
   * awakened Woodland Beasts, and high-threat enemy minions (Spire-Hexer, Rift Caller, Elite,
   * affixed, Siege, Bomber) while skipping regular fodder minions to keep waves clutter-free.
   */
  private drawEnemyHardCcIndicators(unit: UnitState, r: number, timeSec: number): void {
    if (!unit.alive || unit.team === 'ally' || unit.statuses.length === 0) {
      return;
    }
    const x = unit.pos.x;
    const y = unit.pos.y;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r) || r <= 0) {
      return;
    }
    if (!isHighThreatHostile(unit)) {
      return;
    }

    let hasStun = false;
    let hasRoot = false;
    let hasSilence = false;
    for (let i = 0; i < unit.statuses.length; i++) {
      const st = unit.statuses[i];
      if (!Number.isFinite(st.remainingTicks) || st.remainingTicks <= 0) {
        continue;
      }
      if (st.kind === 'stun') {
        hasStun = true;
      } else if (st.kind === 'root') {
        hasRoot = true;
      } else if (st.kind === 'silence') {
        hasSilence = true;
      }
    }
    if (!hasStun && !hasRoot && !hasSilence) {
      return;
    }

    const g = this.unitGraphics;

    if (hasStun) {
      // Stun: bright gold 0xffd966 dashed dizzy ring + twin orbiting 4-point stars
      const stunRingR = r + 6.5;
      drawDashedCircle(g, x, y, stunRingR, 12, timeSec * 3.2, 2.2, 0xffd966, 0.94);

      const starOrbitR = r + 9;
      const starOuter = clamp(r * 0.22, 4.4, 7.2);
      const starInner = starOuter * 0.38;
      for (let k = 0; k < 2; k++) {
        const sa = timeSec * 3.8 + k * Math.PI;
        const sx = x + Math.cos(sa) * starOrbitR;
        const sy = y + Math.sin(sa) * starOrbitR;
        g.fillStyle(0xffd966, 0.96);
        g.lineStyle(1.3, 0xfff8dc, 0.94);
        drawFourPointStar(g, sx, sy, starOuter, starInner, sa, true, true);
      }
    }

    if (hasRoot) {
      // Root: ice-violet 0x9b8cff outer diamond lock frame + star-cyan inner frame & 4 lock pins
      const rootR = r + 8;
      g.lineStyle(2.4, 0x9b8cff, 0.94);
      drawRegularPolygon(g, x, y, rootR, 4, Math.PI / 4, false, true);
      g.lineStyle(1.6, 0x5eead4, 0.88);
      drawRegularPolygon(g, x, y, r + 4.5, 4, 0, false, true);
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + (TAU * k) / 4;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        g.lineBetween(
          x + ca * (rootR - 3),
          y + sa * (rootR - 3),
          x + ca * (rootR + 4),
          y + sa * (rootR + 4),
        );
      }
    }

    if (hasSilence) {
      // Silence: ice-blue 0x7dd3fc 3 vertical seal bars + diagonal cross-slash anchored cleanly
      // BELOW the unit body (never overlapping overhead HP bar / Boss nameplate / Starburn pips).
      const sealY = y + r + 14;
      g.fillStyle(0x091326, 0.78);
      drawRegularPolygon(g, x, sealY, 10.5, 6, 0, true, false);
      g.lineStyle(1.4, 0x7dd3fc, 0.82);
      drawRegularPolygon(g, x, sealY, 10.5, 6, 0, false, true);
      g.lineStyle(2.0, 0x7dd3fc, 0.96);
      g.lineBetween(x - 5, sealY - 4.0, x - 5, sealY + 4.0);
      g.lineBetween(x, sealY - 4.8, x, sealY + 4.8);
      g.lineBetween(x + 5, sealY - 4.0, x + 5, sealY + 4.0);
      g.lineStyle(2.2, 0x7dd3fc, 0.98);
      g.lineBetween(x - 7.5, sealY - 4.2, x + 7.5, sealY + 4.2);
      g.lineBetween(x - 7.5, sealY + 4.2, x + 7.5, sealY - 4.2);
    }
  }

  /**
   * Renders Starspark's 1/2/3-stack 「星灼」 ember pips on burning enemy units and a restrained
   * 140px dashed solar-amber detonation preview ring when a unit hits 3 stacks (capped per frame
   * so dense AoE waves remain crisp and clutter-free; strictly zero earcut / fillPath).
   */
  private drawStarburnOverlay(unit: UnitState, rawStacks: number, pipAnchorY: number): void {
    const stacks = clamp(Math.floor(rawStacks), 1, 3);
    const g = this.unitGraphics;
    const x = unit.pos.x;
    const y = unit.pos.y;
    const t = this.elapsedTime;
    const pulse = Math.sin(t * 7.5 + unit.id) * 0.5 + 0.5;
    const isPrimed = stacks >= 3;

    // 3-slot compact ember pip strip tucked cleanly above HP bar / boss nameplate
    const pipW = 5.5;
    const pipGap = 2.5;
    const stripW = 3 * pipW + 2 * pipGap;
    const stripX = x - stripW * 0.5;
    g.fillStyle(0x140b06, 0.88);
    g.fillRect(stripX - 1.5, pipAnchorY - 1, stripW + 3, 5.2);
    for (let p = 0; p < 3; p++) {
      const px = stripX + p * (pipW + pipGap);
      if (p < stacks) {
        g.fillStyle(isPrimed ? 0xfff0b3 : stacks === 2 ? 0xff8c2b : 0xffb347, 0.98);
      } else {
        g.fillStyle(0x94a3b8, 0.28);
      }
      g.fillRect(px, pipAnchorY, pipW, 3.2);
    }

    if (isPrimed) {
      // Crisp solar-amber primed ring directly on the 3-stack enemy (strictly non-danger solar hue)
      const bodyR = Math.max(unit.radius * 1.45, 20);
      g.lineStyle(2.0, 0xffb347, 0.78 + pulse * 0.2);
      drawRegularPolygon(g, x, y, bodyR + 5, 6, t * 1.25, false, true);

      // Restrained 140px 「余烬星链」 detonation preview ring on ground layer (capped per frame)
      if (this.starburnChainRingsUsed < MAX_STARBURN_CHAIN_RINGS_PER_FRAME) {
        this.starburnChainRingsUsed += 1;
        const gg = this.groundGraphics;
        gg.fillStyle(0xff922b, 0.04 + pulse * 0.02);
        drawRegularPolygon(gg, x, y, STARSPARK_CHAIN_DETONATE_RADIUS, 20, 0, true, false);
        drawDashedCircle(
          gg,
          x,
          y,
          STARSPARK_CHAIN_DETONATE_RADIUS,
          24,
          t * 0.55,
          1.4,
          0xffb347,
          0.34 + pulse * 0.16,
        );
      }
    }
  }

  private drawHero(unit: UnitState, heroHints: HeroRenderHints | null = null): void {
    const g = this.unitGraphics;
    const x = unit.pos.x;
    const y = unit.pos.y;
    const r = Math.max(unit.radius * 1.65, 31);
    const t = this.elapsedTime;
    const accent = unit.accentColor || COLOR_AMBER_GOLD;

    if (!unit.alive) {
      if (this.heroMaxInvulnTicks.has(unit.id)) {
        this.heroMaxInvulnTicks.delete(unit.id);
      }
      // Downed hero: ghostly translucent ring + respawn countdown arc
      const respawnTicks = unit.respawnTicks ?? 0;
      const prevPeak = this.heroMaxRespawnTicks.get(unit.id) ?? 0;
      const maxRespawn = Math.max(prevPeak, respawnTicks, 360);
      if (respawnTicks > prevPeak) {
        this.heroMaxRespawnTicks.set(unit.id, respawnTicks);
      }
      const progress = respawnTicks > 0 ? clamp(1 - respawnTicks / maxRespawn, 0, 1) : 1;

      g.fillStyle(accent, 0.12);
      g.lineStyle(2, accent, 0.4);
      drawRegularPolygon(g, x, y, r + 6, 16, 0, true, true);
      g.lineStyle(3, COLOR_WARM_IVORY, 0.88);
      drawArcPoly(g, x, y, r + 6, -Math.PI / 2, TAU * progress, 20);
      const respawnSec =
        respawnTicks > 0 ? Math.max(1, Math.ceil(respawnTicks / SIM_TICK_RATE)) : 0;
      const respawnLabel =
        respawnSec > 0 ? `${unit.name} · 重聚 ${respawnSec}s` : `${unit.name} · 重聚中`;
      this.syncUnitLabel(unit.id, x, y - r - 18, respawnLabel, '#c9d8f5');
      return;
    }

    if (this.heroMaxRespawnTicks.has(unit.id)) {
      this.heroMaxRespawnTicks.delete(unit.id);
      const rebirthColor = sanitizeNonDangerColor(unit.isPlayer ? COLOR_AMBER_GOLD : accent);
      this.spawnEffect({
        kind: 'pillar',
        x,
        y,
        endX: x,
        endY: y,
        angle: 0,
        startRadius: 20,
        endRadius: 96,
        color: rebirthColor,
        duration: 0.55,
      });
      this.spawnEffect({
        kind: 'ring',
        x,
        y,
        endX: x,
        endY: y,
        angle: 0,
        startRadius: 16,
        endRadius: 118,
        color: COLOR_WARM_IVORY,
        duration: 0.65,
      });
      this.spawnFloatingText(
        x,
        y - r - 38,
        `${unit.name} 重返战场!`,
        unit.isPlayer ? '#ffe896' : '#aef2ff',
        1.18,
        1.25,
        true,
      );
    }

    const pulse = Math.sin(t * 3.6) * 0.5 + 0.5;
    const cos = Math.cos(unit.facing);
    const sin = Math.sin(unit.facing);

    // Shadow
    g.fillStyle(0x050814, 0.58);
    drawPolyEllipse(g, x, y + r * 0.42, r * 2.2, r * 1.25, 12, true, false);

    // Commanding hero ground pedestal aura (instantly separates hero from all minions)
    g.fillStyle(accent, 0.14 + pulse * 0.06);
    drawRegularPolygon(g, x, y, r + 10 + pulse * 2, 16, 0, true, false);
    g.lineStyle(unit.isPlayer ? 2.4 : 1.6, unit.isPlayer ? COLOR_AMBER_GOLD : accent, 0.9);
    drawRegularPolygon(g, x, y, r + 7, 16, 0, false, true);

    if (unit.isPlayer) {
      drawDashedCircle(g, x, y, r + 13, 14, t * 0.55, 1.5, COLOR_WARM_IVORY, 0.68 + pulse * 0.2);
    }

    // Status rings (stun/root/silence/taunt/invulnerable/haste/attack_speed_buff/beast_buff/woodland_ambush)
    let hasStun = false;
    let hasRoot = false;
    let hasSilence = false;
    let hasTaunt = false;
    let tauntSourceId: EntityId | null = null;
    let invulnRemainingTicks = 0;
    let hasHaste = false;
    let hasAmbushHaste = false;
    let hasBeastBuff = false;
    let maxHeroAsBuff = 0;
    for (let i = 0; i < unit.statuses.length; i++) {
      const st = unit.statuses[i];
      if (st.remainingTicks <= 0) continue;
      const k = st.kind;
      if (k === 'stun') hasStun = true;
      else if (k === 'root') hasRoot = true;
      else if (k === 'silence') hasSilence = true;
      else if (k === 'taunt') {
        hasTaunt = true;
        if (tauntSourceId === null) {
          tauntSourceId = st.sourceId;
        }
      }
      if (k === 'invulnerable') {
        invulnRemainingTicks = Math.max(invulnRemainingTicks, st.remainingTicks);
      }
      if (k === 'haste') {
        hasHaste = true;
        if (st.sourceId === DOCTRINE_SOURCE_AMBUSH_HASTE) {
          hasAmbushHaste = true;
        }
      }
      if (k === 'attack_speed_buff' && (st.magnitude ?? 0) > maxHeroAsBuff) {
        maxHeroAsBuff = st.magnitude ?? 0;
      }
      if (k === 'beast_buff') hasBeastBuff = true;
    }
    const hasInvuln = invulnRemainingTicks > 0;
    let invulnRatio = 0;
    if (hasInvuln) {
      const prevMaxInvuln = this.heroMaxInvulnTicks.get(unit.id) ?? 0;
      const maxInvuln = Math.max(prevMaxInvuln, invulnRemainingTicks, 1);
      if (maxInvuln !== prevMaxInvuln) {
        this.heroMaxInvulnTicks.set(unit.id, maxInvuln);
      }
      invulnRatio = clamp(invulnRemainingTicks / maxInvuln, 0, 1);
    } else if (this.heroMaxInvulnTicks.has(unit.id)) {
      this.heroMaxInvulnTicks.delete(unit.id);
    }
    if (hasBeastBuff) {
      drawDashedCircle(g, x, y, r + 15, 16, -t * 1.1, 2.4, 0x62e6c5, 0.82 + pulse * 0.16);
    }
    if (hasHaste) {
      g.lineStyle(2.4, 0x7ef2ff, 0.78);
      drawArcPoly(g, x, y, r + 11, unit.facing + Math.PI - 0.85, 1.7, 10);
    }
    if (maxHeroAsBuff > 0) {
      const asArcColor = maxHeroAsBuff >= 0.145 ? 0xbef264 : 0xffe066;
      const asRot = t * (maxHeroAsBuff >= 0.24 ? 2.4 : 1.7);
      g.lineStyle(2.0, asArcColor, 0.78 + pulse * 0.16);
      drawArcPoly(g, x, y, r + 13.5, asRot, 0.95, 8);
      drawArcPoly(g, x, y, r + 13.5, asRot + Math.PI, 0.95, 8);
    }
    if (hasAmbushHaste) {
      drawDashedCircle(g, x, y, r + 18, 12, t * 1.8, 2.0, 0x4ce8a9, 0.72 + pulse * 0.2);
    }
    if (hasStun) {
      // Stun: bright amber-gold dizzy dashed ring (twin orbiting stun stars render over silhouette below)
      drawDashedCircle(g, x, y, r + 9, 10, t * 3.4, 2.4, 0xffc83d, 0.94);
    }
    if (hasRoot) {
      // Root: locked ice-violet binding diamond + inner dark-cyan shackle frame + 4 corner pins
      const rootR = r + 9;
      g.lineStyle(2.6, 0xb87cff, 0.94);
      drawRegularPolygon(g, x, y, rootR, 4, Math.PI / 4, false, true);
      g.lineStyle(1.8, 0x4fd1c5, 0.88);
      drawRegularPolygon(g, x, y, r + 5.5, 4, 0, false, true);
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + (TAU * k) / 4;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        g.lineBetween(
          x + ca * (rootR - 3.5),
          y + sa * (rootR - 3.5),
          x + ca * (rootR + 4.5),
          y + sa * (rootR + 4.5),
        );
      }
    }
    if (hasSilence) {
      // Silence: cool cyan-violet hex seal ground ring (overhead seal bars & cross-slash render over silhouette below)
      g.lineStyle(2.2, 0x7c8cf8, 0.9);
      drawRegularPolygon(g, x, y, r + 10.5, 6, Math.PI / 6, false, true);
    }
    if (hasTaunt) {
      // Taunt: copper-crimson aggro dashed ring + directional provocation chevron aimed at live taunt source
      drawDashedCircle(g, x, y, r + 11.5, 12, -t * 2.2, 2.4, 0xe85d3f, 0.94);
      const tauntSrc =
        tauntSourceId !== null ? this.unitByIdScratch.get(tauntSourceId) : undefined;
      const srcPos = tauntSrc !== undefined && tauntSrc.alive ? tauntSrc.pos : undefined;
      let tauntAngle = unit.facing;
      if (srcPos && Number.isFinite(srcPos.x) && Number.isFinite(srcPos.y)) {
        const tdx = srcPos.x - x;
        const tdy = srcPos.y - y;
        if (tdx * tdx + tdy * tdy > 1) {
          tauntAngle = Math.atan2(tdy, tdx);
        }
      }
      const tc = Math.cos(tauntAngle);
      const ts = Math.sin(tauntAngle);
      const tpx = -ts;
      const tpy = tc;
      const ptrBaseR = r + 9.5;
      const ptrTipR = r + 20.5;
      const ptrWing = 6.2;
      const tipX = x + tc * ptrTipR;
      const tipY = y + ts * ptrTipR;
      const baseX = x + tc * ptrBaseR;
      const baseY = y + ts * ptrBaseR;
      const rightX = baseX + tpx * ptrWing;
      const rightY = baseY + tpy * ptrWing;
      const leftX = baseX - tpx * ptrWing;
      const leftY = baseY - tpy * ptrWing;
      g.fillStyle(0xe85d3f, 0.94);
      g.fillTriangle(tipX, tipY, rightX, rightY, leftX, leftY);
      g.lineStyle(1.8, 0xffa97a, 0.96);
      g.lineBetween(baseX, baseY, tipX, tipY);
      g.lineBetween(rightX, rightY, tipX, tipY);
      g.lineBetween(leftX, leftY, tipX, tipY);
    }
    if (hasInvuln) {
      // Backlit feathered vertical celestial light pillar + sanctuary ground flare behind hero silhouette
      g.fillStyle(0xffe694, 0.18 + pulse * 0.06);
      drawPolyEllipse(g, x, y + r * 0.25, (r + 18) * 2, (r + 10) * 1.2, 16, true, false);

      // 4 softly feathered tapered vertical light tiers (smooth gradient fade upward, zero boxy cutoff)
      const beamHalfBase = r + 7;
      for (let tier = 0; tier < 4; tier++) {
        const yBot = y + 4 - tier * 24;
        const yTop = yBot - 28;
        const wBot = beamHalfBase * (1 - tier * 0.13);
        const wTop = beamHalfBase * (1 - (tier + 1) * 0.15);
        const tierAlpha = (0.14 - tier * 0.032) + pulse * 0.025;
        g.fillStyle(tier < 2 ? 0xffe27a : 0xfff3c4, Math.max(0.02, tierAlpha));
        g.fillTriangle(x - wBot, yBot, x + wBot, yBot, x + wTop, yTop);
        g.fillTriangle(x - wBot, yBot, x + wTop, yTop, x - wTop, yTop);
      }
      // Warm-ivory tapered core beam
      g.fillStyle(0xfff8dc, 0.15 + pulse * 0.05);
      g.fillTriangle(x - r * 0.38, y + 2, x + r * 0.38, y + 2, x + r * 0.16, y - 92);
      g.fillTriangle(x - r * 0.38, y + 2, x + r * 0.16, y - 92, x - r * 0.16, y - 92);
    }

    // Distinct heroic silhouette (cape, shoulders, helm, oversized weapon)
    const silhouette: HeroSilhouette =
      unit.heroId === 'duskbell'
        ? 'bell'
        : unit.heroId === 'wayweaver'
          ? 'compass'
          : (unit.silhouette ?? 'blade');
    this.drawHeroSilhouette(g, silhouette, x, y, r, cos, sin, accent);

    // Windplume restrained 4th-arrow ready cue: ONLY a crisp dark-outlined emerald-ivory broadhead
    // on her bow tip (strictly zero outer halo, zero bloom, zero floating text!)
    const windplumeHint =
      unit.heroId === 'windplume' ? heroHints?.windplumeByUnitId?.get(unit.id) : undefined;
    if (windplumeHint?.nextShotIsPiercing) {
      const tipStart = r * 1.12;
      const tipEnd = r * 1.62;
      const notchX = r * 1.24;
      const halfWing = 5.4;
      g.fillStyle(0x6ee7b7, 0.98);
      g.lineStyle(2.0, 0x060d18, 0.96);
      drawRotatedQuad(
        g,
        x,
        y,
        cos,
        sin,
        tipEnd,
        0,
        tipStart,
        -halfWing,
        notchX,
        0,
        tipStart,
        halfWing,
        true,
        true,
      );
      // Thin warm-ivory arrowhead spine + crisp nocked diamond on the bow tip
      g.lineStyle(1.4, 0xecfdf5, 0.96);
      g.lineBetween(
        x + cos * notchX,
        y + sin * notchX,
        x + cos * (tipEnd - 1.5),
        y + sin * (tipEnd - 1.5),
      );
      g.fillStyle(0xecfdf5, 0.96);
      drawRegularPolygon(g, x + cos * (r * 0.94), y + sin * (r * 0.94), 2.4, 4, unit.facing, true, false);
    }

    // Wayweaver restrained star-shuttle (`织星梭`) armed cue: crisp celadon-ivory shuttle diamond on
    // forward compass needle tip (strictly zero outer bloom, zero floating text spam!)
    const wayweaverHint =
      unit.heroId === 'wayweaver' ? heroHints?.wayweaverByUnitId?.get(unit.id) : undefined;
    if (wayweaverHint?.shuttleReady) {
      const tipStart = r * 1.06;
      const tipMid = r * 1.28;
      const tipEnd = r * 1.6;
      const halfWing = 4.8;
      g.fillStyle(0xa3e635, 0.98);
      g.lineStyle(1.9, 0x060d18, 0.96);
      drawRotatedQuad(
        g,
        x,
        y,
        cos,
        sin,
        tipEnd,
        0,
        tipMid,
        -halfWing,
        tipStart,
        0,
        tipMid,
        halfWing,
        true,
        true,
      );
      g.lineStyle(1.4, 0xecfccb, 0.98);
      g.lineBetween(
        x + cos * (tipStart + 1.5),
        y + sin * (tipStart + 1.5),
        x + cos * (tipEnd - 1.5),
        y + sin * (tipEnd - 1.5),
      );
      g.fillStyle(0xecfccb, 0.98);
      drawRegularPolygon(g, x + cos * tipMid, y + sin * tipMid, 2.1, 4, unit.facing, true, false);
    }

    // Restrained armed-strike & timed-window cadence cues for remaining heroes (Tidebreaker Q2
    // countdown arc, Nightswallow Night-Feather blade glint, Lanternkeeper Afterglow spark; 0 earcut)
    const cadenceHint = heroHints?.cadenceByUnitId?.get(unit.id);
    if (cadenceHint) {
      const hue = sanitizeNonDangerColor(cadenceHint.color ?? accent);
      const peakHue = sanitizeNonDangerColor(cadenceHint.peakColor ?? COLOR_WARM_IVORY);
      const windowRatio =
        cadenceHint.windowRatio !== undefined && Number.isFinite(cadenceHint.windowRatio)
          ? clamp(cadenceHint.windowRatio, 0, 1)
          : 0;
      if (windowRatio > 0) {
        const arcR = r + 9.5;
        g.lineStyle(2.0, 0x0a1326, 0.62);
        drawRegularPolygon(g, x, y, arcR, 24, 0, false, true);
        g.lineStyle(3.0, hue, 0.94);
        drawArcPoly(g, x, y, arcR, -Math.PI / 2, TAU * windowRatio, 24);
        const endA = -Math.PI / 2 + TAU * windowRatio;
        g.fillStyle(peakHue, 0.98);
        drawRegularPolygon(
          g,
          x + Math.cos(endA) * arcR,
          y + Math.sin(endA) * arcR,
          3.1,
          4,
          t * 3.2,
          true,
          false,
        );
      }
      if (cadenceHint.armed) {
        if (unit.heroId === 'lanternkeeper') {
          const sx = x + cos * (r * 1.24);
          const sy = y + sin * (r * 1.24);
          g.fillStyle(hue, 0.96);
          g.lineStyle(1.6, 0x060d18, 0.92);
          drawFourPointStar(g, sx, sy, 6.2, 2.4, unit.facing + t * 1.5, true, true);
          g.fillStyle(peakHue, 0.98);
          drawRegularPolygon(g, sx, sy, 2.0, 4, unit.facing, true, false);
        } else if (unit.heroId === 'nightswallow' || unit.heroId === 'tidebreaker') {
          const tipStart = r * 1.08;
          const tipMid = r * 1.28;
          const tipEnd = r * 1.58;
          const halfWing = 4.6;
          g.fillStyle(hue, 0.96);
          g.lineStyle(1.8, 0x060d18, 0.94);
          drawRotatedQuad(
            g,
            x,
            y,
            cos,
            sin,
            tipEnd,
            0,
            tipMid,
            -halfWing,
            tipStart,
            0,
            tipMid,
            halfWing,
            true,
            true,
          );
          g.lineStyle(1.3, peakHue, 0.98);
          g.lineBetween(
            x + cos * (tipStart + 1.5),
            y + sin * (tipStart + 1.5),
            x + cos * (tipEnd - 1.5),
            y + sin * (tipEnd - 1.5),
          );
        }
      }
    }

    // Active shield barrier ring
    if (unit.shield > 0) {
      g.lineStyle(2.8, 0xffe494, 0.94);
      drawRegularPolygon(g, x, y, r + 5, 6, t * 0.9, false, true);
    }

    // Luminous golden sanctuary dome + clockwise live countdown arc (drawn over hero, cleanly below HP bar)
    if (hasInvuln) {
      g.fillStyle(0xfff1a8, 0.11 + pulse * 0.04);
      drawRegularPolygon(g, x, y, r + 12, 24, 0, true, false);
      g.lineStyle(1.8, 0xfff7d6, 0.9);
      drawRegularPolygon(g, x, y, r + 11, 24, 0, false, true);
      g.lineStyle(1.3, 0xfdba74, 0.56);
      drawRegularPolygon(g, x, y, r + 12, 6, t * 1.1, false, true);

      const arcR = r + 16;
      g.lineStyle(2.4, 0x6b5322, 0.42);
      drawRegularPolygon(g, x, y, arcR, 24, 0, false, true);
      g.lineStyle(3.4, 0xffe27a, 0.98);
      drawArcPoly(g, x, y, arcR, -Math.PI / 2, TAU * invulnRatio, 32);

      const endAngle = -Math.PI / 2 + TAU * invulnRatio;
      g.fillStyle(COLOR_WARM_IVORY, 0.98);
      drawRegularPolygon(
        g,
        x + Math.cos(endAngle) * arcR,
        y + Math.sin(endAngle) * arcR,
        3.5,
        4,
        t * 3,
        true,
        false,
      );
    }

    // Post-silhouette hard-CC emblems so stun stars & silence seal stay unobstructed by weapons/invuln dome
    // and cleanly separated below the Mana bar bottom (`barY + 11.3 = y - r - 12.7`).
    if (hasStun) {
      const starOrbitR = r + 11.5;
      for (let k = 0; k < 2; k++) {
        const sa = t * 3.8 + k * Math.PI;
        const sx = x + Math.cos(sa) * starOrbitR;
        const sy = y + Math.sin(sa) * starOrbitR;
        g.fillStyle(0xffc83d, 0.96);
        g.lineStyle(1.4, 0xfff5c0, 0.96);
        drawFourPointStar(g, sx, sy, 5.4, 2.0, sa, true, true);
      }
    }
    if (hasSilence) {
      const sealY = y - r - 7.0;
      g.lineStyle(2.0, 0x7c8cf8, 0.94);
      g.lineBetween(x - 5, sealY - 4.0, x - 5, sealY + 4.0);
      g.lineBetween(x, sealY - 4.5, x, sealY + 4.5);
      g.lineBetween(x + 5, sealY - 4.0, x + 5, sealY + 4.0);
      g.lineStyle(2.2, 0x67e8f9, 0.96);
      g.lineBetween(x - 7.5, sealY - 4.0, x + 7.5, sealY + 4.0);
      g.lineBetween(x - 7.5, sealY + 4.0, x + 7.5, sealY - 4.0);
    }

    // Wide overhead HP (+Shield), Mana bar, and crisp hero name label
    const barW = 66;
    const hpBarColor = unit.isPlayer ? 0x3de09a : unit.team === 'ally' ? 0x4cc9b0 : 0xb85cff;
    const barY = y - r - 24;
    this.drawOverheadBar(x, barY, barW, 6.5, unit.hp, unit.maxHp, unit.shield, hpBarColor);

    // Windplume restrained 32x3px 4-pip cadence strip tucked tightly above her HP bar
    if (windplumeHint) {
      const totalPips = 4;
      const shotsUntil = clamp(Math.floor(windplumeHint.shotsUntilPiercing), 0, totalPips);
      const filledPips = clamp(totalPips - shotsUntil, 0, totalPips);
      const ready = windplumeHint.nextShotIsPiercing;
      const pipW = 6;
      const pipGap = 2.5;
      const stripW = totalPips * pipW + (totalPips - 1) * pipGap;
      const stripX = x - stripW * 0.5;
      const stripY = barY - 5.5;
      g.fillStyle(0x060a16, 0.9);
      g.fillRect(stripX - 1.5, stripY - 1, stripW + 3, 5);
      for (let p = 0; p < totalPips; p++) {
        const px = stripX + p * (pipW + pipGap);
        if (p < filledPips) {
          g.fillStyle(ready ? 0x86efac : 0x4ade80, 0.98);
        } else if (p === totalPips - 1 && ready) {
          g.fillStyle(0xfff3d1, 0.98);
        } else {
          g.fillStyle(0x94a3b8, 0.3);
        }
        g.fillRect(px, stripY, pipW, 3);
      }
    } else if (wayweaverHint) {
      // Wayweaver restrained 32x3px 4-pip Star-Shuttle (`织星梭`) cadence strip above HP bar
      const totalPips = clamp(Math.floor(wayweaverHint.attacksPerShuttle || 4), 1, 6);
      const ready = wayweaverHint.shuttleReady;
      const filledPips = ready
        ? totalPips
        : clamp(Math.floor(wayweaverHint.attacksTowardShuttle), 0, totalPips);
      const pipW = 6;
      const pipGap = 2.5;
      const stripW = totalPips * pipW + (totalPips - 1) * pipGap;
      const stripX = x - stripW * 0.5;
      const stripY = barY - 5.5;
      g.fillStyle(0x060a16, 0.9);
      g.fillRect(stripX - 1.5, stripY - 1, stripW + 3, 5);
      for (let p = 0; p < totalPips; p++) {
        const px = stripX + p * (pipW + pipGap);
        if (ready) {
          g.fillStyle(p === totalPips - 1 ? 0xecfccb : 0xbef264, 0.98);
        } else if (p < filledPips) {
          g.fillStyle(0xa3e635, 0.95);
        } else {
          g.fillStyle(0x94a3b8, 0.3);
        }
        g.fillRect(px, stripY, pipW, 3);
      }
    }
    const hasCadenceStrip =
      !windplumeHint &&
      !wayweaverHint &&
      Boolean(cadenceHint && (cadenceHint.maxStacks ?? 0) > 0);
    if (hasCadenceStrip && cadenceHint) {
      // Restrained stack cadence micro-strip above HP bar:
      // - Discrete pips for small stack caps <= 6 (e.g. Duskbell 3-pip 余韵)
      // - Smooth proportional 36x3px bastion bar for high stack caps > 6 (e.g. Ironwall 10-stack 岩契)
      const rawMax = Math.max(1, Math.floor(cadenceHint.maxStacks ?? 3));
      const clampedStacks = clamp(Math.floor(cadenceHint.stacks ?? 0), 0, rawMax);
      const isFull = clampedStacks >= rawMax;
      const hue = sanitizeNonDangerColor(cadenceHint.color ?? COLOR_AMBER_GOLD);
      const peakHue = sanitizeNonDangerColor(cadenceHint.peakColor ?? COLOR_WARM_IVORY);
      const stripY = barY - 5.5;
      if (rawMax > 6) {
        const stripW = 36;
        const stripX = x - stripW * 0.5;
        g.fillStyle(0x060a16, 0.9);
        g.fillRect(stripX - 1.5, stripY - 1, stripW + 3, 5);
        g.fillStyle(0x94a3b8, 0.25);
        g.fillRect(stripX, stripY, stripW, 3);
        if (clampedStacks > 0) {
          g.fillStyle(isFull ? peakHue : hue, 0.98);
          g.fillRect(stripX, stripY, stripW * (clampedStacks / rawMax), 3);
        }
        // Subtle 50% midpoint notch so 5/10 vs 10/10 reads at a glance
        g.fillStyle(0x060a16, 0.75);
        g.fillRect(x - 0.5, stripY, 1, 3);
      } else {
        const totalPips = clamp(rawMax, 1, 6);
        const pipW = 6.5;
        const pipGap = 2.5;
        const stripW = totalPips * pipW + (totalPips - 1) * pipGap;
        const stripX = x - stripW * 0.5;
        g.fillStyle(0x060a16, 0.9);
        g.fillRect(stripX - 1.5, stripY - 1, stripW + 3, 5);
        for (let p = 0; p < totalPips; p++) {
          const px = stripX + p * (pipW + pipGap);
          if (p < clampedStacks) {
            g.fillStyle(isFull ? peakHue : hue, 0.98);
          } else {
            g.fillStyle(0x94a3b8, 0.3);
          }
          g.fillRect(px, stripY, pipW, 3);
        }
      }
    }

    if (unit.maxMana > 0) {
      const manaRatio = clamp(unit.mana / unit.maxMana, 0, 1);
      const left = x - barW * 0.5;
      g.fillStyle(0x090f24, 0.92);
      g.fillRect(left, barY + 7.5, barW, 3.8);
      g.fillStyle(0x4ea8ff, 0.96);
      g.fillRect(left + 0.5, barY + 8, Math.max(0, (barW - 1) * manaRatio), 2.8);
    }

    const labelText = unit.level !== undefined ? `${unit.name} Lv.${unit.level}` : unit.name;
    const labelY = windplumeHint || wayweaverHint || hasCadenceStrip ? barY - 17 : barY - 11;
    this.syncUnitLabel(unit.id, x, labelY, labelText, unit.isPlayer ? '#fff4cf' : '#cde4ff');
  }

  private drawHeroSilhouette(
    g: Phaser.GameObjects.Graphics,
    silhouette: HeroSilhouette,
    x: number,
    y: number,
    r: number,
    cos: number,
    sin: number,
    accent: number,
  ): void {
    const px = -sin;
    const py = cos;
    const facing = Math.atan2(sin, cos);

    // Sweeping heroic rear cloak/cape (distinctly separates hero silhouettes from round/blocky minions)
    g.fillStyle(0x162344, 0.96);
    g.lineStyle(1.8, COLOR_AMBER_GOLD, 0.78);
    drawRotatedQuad(
      g,
      x,
      y,
      cos,
      sin,
      -r * 0.1,
      0,
      -r * 0.45,
      r * 0.85,
      -r * 1.12,
      0,
      -r * 0.45,
      -r * 0.85,
      true,
      true,
    );

    // Broad armored heroic shoulders (pauldrons)
    g.fillStyle(accent, 0.95);
    g.lineStyle(2, COLOR_WARM_IVORY, 0.92);
    drawRegularPolygon(g, x + px * r * 0.55, y + py * r * 0.55, r * 0.38, 10, 0, true, true);
    drawRegularPolygon(g, x - px * r * 0.55, y - py * r * 0.55, r * 0.38, 10, 0, true, true);

    // Oversized class-defining weapon / emblem held forward
    switch (silhouette) {
      case 'shield': {
        // Massive hexagonal bastion tower shield held in front
        const sx = x + cos * r * 0.65;
        const sy = y + sin * r * 0.65;
        g.fillStyle(accent, 1);
        g.lineStyle(2.8, COLOR_AMBER_GOLD, 0.98);
        drawRegularPolygon(g, sx, sy, r * 0.62, 6, facing, true, true);
        g.lineStyle(2, COLOR_WARM_IVORY, 0.9);
        drawRegularPolygon(g, sx, sy, r * 0.34, 6, facing, false, true);
        break;
      }

      case 'wing': {
        // Twin swept assassin blades + swallowtail blades
        g.lineStyle(3, accent, 0.98);
        g.lineBetween(
          x + px * r * 0.52,
          y + py * r * 0.52,
          x + px * r * 0.28 + cos * r * 1.38,
          y + py * r * 0.28 + sin * r * 1.38,
        );
        g.lineBetween(
          x - px * r * 0.52,
          y - py * r * 0.52,
          x - px * r * 0.28 + cos * r * 1.38,
          y - py * r * 0.28 + sin * r * 1.38,
        );
        break;
      }

      case 'star': {
        // Floating astral scepter + glowing star orb ahead
        const ox = x + cos * r * 1.15;
        const oy = y + sin * r * 1.15;
        g.lineStyle(2.4, COLOR_AMBER_GOLD, 0.9);
        g.lineBetween(x, y, ox, oy);
        g.fillStyle(accent, 0.45);
        drawRegularPolygon(g, ox, oy, r * 0.44, 10, 0, true, false);
        g.fillStyle(COLOR_WARM_IVORY, 0.98);
        drawFourPointStar(g, ox, oy, r * 0.36, r * 0.14, this.elapsedTime * 2, true, false);
        break;
      }

      case 'bow': {
        // Drawn heroic recurve longbow + luminous arrow ahead
        g.lineStyle(3.8, accent, 1);
        drawArcPoly(g, x + cos * r * 0.18, y + sin * r * 0.18, r * 0.96, facing - 1.05, 2.1, 12);
        g.lineStyle(2.6, COLOR_WARM_IVORY, 0.98);
        g.lineBetween(x - cos * r * 0.35, y - sin * r * 0.35, x + cos * r * 1.42, y + sin * r * 1.42);
        break;
      }

      case 'lantern': {
        // Curved shepherd crook + hanging glowing amber lantern
        const lx = x + cos * r * 1.08 + px * r * 0.24;
        const ly = y + sin * r * 1.08 + py * r * 0.24;
        g.lineStyle(2.6, COLOR_AMBER_GOLD, 0.95);
        g.lineBetween(x + px * r * 0.36, y + py * r * 0.36, lx, ly);
        g.fillStyle(COLOR_AMBER_GOLD, 0.95);
        drawRegularPolygon(g, lx, ly, r * 0.36, 6, facing, true, false);
        g.lineStyle(1.8, COLOR_WARM_IVORY, 0.95);
        drawRegularPolygon(g, lx, ly, r * 0.36, 6, facing, false, true);
        break;
      }

      case 'bell': {
        // Ancient ceremonial bronze-jade bell suspended ahead on a bronze yoke (zero earcut)
        const bx = x + cos * r * 0.88;
        const by = y + sin * r * 0.88;
        const crownY = by - r * 0.48;
        const topY = by - r * 0.34;
        const rimY = by + r * 0.34;
        const topW = r * 0.3;
        const rimW = r * 0.56;

        // Bronze yoke arm linking right shoulder to bell crown
        g.lineStyle(2.4, COLOR_AMBER_GOLD, 0.95);
        g.lineBetween(x + px * r * 0.38, y + py * r * 0.38, bx, crownY);
        // Crown suspension ring
        g.lineStyle(2.0, COLOR_AMBER_GOLD, 0.98);
        drawRegularPolygon(g, bx, crownY - r * 0.08, r * 0.16, 6, 0, false, true);
        // Flared bronze-jade ancient bell dome
        g.fillStyle(accent, 0.96);
        g.lineStyle(2.2, COLOR_AMBER_GOLD, 0.98);
        g.fillTriangle(bx - topW, topY, bx + topW, topY, bx + rimW, rimY);
        g.fillTriangle(bx - topW, topY, bx + rimW, rimY, bx - rimW, rimY);
        g.beginPath();
        g.moveTo(bx - topW, topY);
        g.lineTo(bx + topW, topY);
        g.lineTo(bx + rimW, rimY);
        g.lineTo(bx - rimW, rimY);
        g.closePath();
        g.strokePath();
        // Horizontal flared bell lip + vertical frost-jade ridge
        g.lineStyle(2.4, 0x99f6e4, 0.96);
        g.lineBetween(bx - rimW * 1.12, rimY + 1, bx + rimW * 1.12, rimY + 1);
        g.lineStyle(1.5, 0x99f6e4, 0.85);
        g.lineBetween(bx, topY + 2, bx, rimY - 1);
        // Hanging warm-ivory clapper below the lip
        g.fillStyle(COLOR_WARM_IVORY, 0.98);
        drawRegularPolygon(g, bx, rimY + r * 0.18, r * 0.16, 6, 0, true, false);
        break;
      }

      case 'compass': {
        // Floating celestial astrolabe compass disc + 4 cardinal ticks + star needle (zero earcut)
        const cx = x + cos * r * 1.02;
        const cy = y + sin * r * 1.02;
        const discR = r * 0.56;
        // Brass guide arm from shoulder to astrolabe rim
        g.lineStyle(2.2, COLOR_AMBER_GOLD, 0.9);
        g.lineBetween(x + px * r * 0.34, y + py * r * 0.34, cx - cos * discR * 0.65, cy - sin * discR * 0.65);
        // Celadon-jade astrolabe dial & outer compass ring
        g.fillStyle(accent, 0.28);
        drawRegularPolygon(g, cx, cy, discR, 14, 0, true, false);
        g.lineStyle(2.2, accent, 0.98);
        drawRegularPolygon(g, cx, cy, discR, 14, 0, false, true);
        // 4 cardinal astrolabe ticks (aligned to hero facing)
        g.lineStyle(2.0, COLOR_AMBER_GOLD, 0.96);
        const tickIn = discR * 0.68;
        const tickOut = discR * 1.24;
        g.lineBetween(cx + cos * tickIn, cy + sin * tickIn, cx + cos * tickOut, cy + sin * tickOut);
        g.lineBetween(cx - cos * tickIn, cy - sin * tickIn, cx - cos * tickOut, cy - sin * tickOut);
        g.lineBetween(cx + px * tickIn, cy + py * tickIn, cx + px * tickOut, cy + py * tickOut);
        g.lineBetween(cx - px * tickIn, cy - py * tickIn, cx - px * tickOut, cy - py * tickOut);
        // Luminous warm-ivory compass needle & star pivot
        g.lineStyle(2.2, COLOR_WARM_IVORY, 0.98);
        g.lineBetween(cx - cos * discR * 0.52, cy - sin * discR * 0.52, cx + cos * discR * 1.05, cy + sin * discR * 1.05);
        g.fillStyle(COLOR_WARM_IVORY, 0.98);
        drawFourPointStar(g, cx, cy, discR * 0.42, discR * 0.14, facing, true, false);
        break;
      }

      case 'blade':
      default: {
        // Gleaming double-edged vanguard astral halberd / greatsword projecting forward
        const hiltX = x - px * r * 0.38 + cos * r * 0.18;
        const hiltY = y - py * r * 0.38 + sin * r * 0.18;
        const tipX = hiltX + cos * r * 1.42;
        const tipY = hiltY + sin * r * 1.42;
        g.lineStyle(5, accent, 0.95);
        g.lineBetween(hiltX, hiltY, tipX, tipY);
        g.lineStyle(2.2, COLOR_WARM_IVORY, 0.98);
        g.lineBetween(hiltX + cos * r * 0.15, hiltY + sin * r * 0.15, tipX, tipY);
        // Brass crossguard
        g.lineStyle(3.2, COLOR_AMBER_GOLD, 0.98);
        g.lineBetween(
          hiltX + cos * r * 0.22 - px * 7,
          hiltY + sin * r * 0.22 - py * 7,
          hiltX + cos * r * 0.22 + px * 7,
          hiltY + sin * r * 0.22 + py * 7,
        );
        break;
      }
    }

    // Armored hero torso & glowing astral helm crown
    g.fillStyle(0x13203d, 1);
    g.lineStyle(2.6, COLOR_AMBER_GOLD, 0.98);
    drawRegularPolygon(g, x, y, r * 0.56, 14, 0, true, true);
    g.fillStyle(accent, 1);
    drawRegularPolygon(g, x, y, r * 0.38, 12, 0, true, false);
    g.fillStyle(COLOR_WARM_IVORY, 0.98);
    drawFourPointStar(g, x, y, r * 0.32, r * 0.13, facing, true, false);
  }

  private drawOverheadBar(
    cx: number,
    topY: number,
    width: number,
    height: number,
    hp: number,
    maxHp: number,
    shield: number,
    fillColor: number,
  ): void {
    const g = this.unitGraphics;
    const left = cx - width * 0.5;
    const safeMax = Math.max(1, maxHp);
    const totalPool = Math.max(safeMax, hp + shield);
    const hpRatio = clamp(hp / totalPool, 0, 1);
    const shieldRatio = clamp(shield / totalPool, 0, 1);

    // Zero-alloc outer brass border + dark recessed frame (eliminates Phaser 3.88 strokeRect ~16-obj/bar GC)
    g.fillStyle(COLOR_BRASS_DARK, 0.72);
    g.fillRect(left - 2, topY - 2, width + 4, height + 4);
    g.fillStyle(0x090d1f, 0.94);
    g.fillRect(left - 1, topY - 1, width + 2, height + 2);

    // HP segment
    const hpWidth = width * hpRatio;
    if (hpWidth > 0.5) {
      g.fillStyle(fillColor, 0.96);
      g.fillRect(left, topY, hpWidth, height);
    }

    // Shield segment appended immediately after HP (clamped cleanly within bar width)
    if (shieldRatio > 0.005) {
      const remainingW = Math.max(0, width - hpWidth);
      const shieldWidth = Math.min(remainingW, Math.max(2, width * shieldRatio));
      if (shieldWidth > 0.5) {
        g.fillStyle(0xffe596, 0.96);
        g.fillRect(left + hpWidth, topY, shieldWidth, height);
      }
    }
  }

  private drawProjectiles(
    projectiles: readonly ProjectileState[],
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    this.projOrbUsed = 0;
    this.projTrailUsed = 0;
    const useSprites = this.ensureMinionSpriteTextures();

    if (useSprites) {
      for (let i = 0; i < projectiles.length; i++) {
        const p = projectiles[i];
        const x = p.pos.x;
        const y = p.pos.y;
        if (
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < minX ||
          x > maxX ||
          y < minY ||
          y > maxY
        ) {
          continue;
        }

        const vx = p.vel.x;
        const vy = p.vel.y;
        const vLen = Math.hypot(vx, vy);
        const r = Math.max(3, Number.isFinite(p.radius) ? p.radius : 3);
        const rawTowerLv = p.team === 'ally' ? this.prevTowerStates.get(p.sourceId)?.level : undefined;
        const towerLv =
          typeof rawTowerLv === 'number' && Number.isFinite(rawTowerLv)
            ? Math.max(1, Math.min(3, Math.floor(rawTowerLv)))
            : 1;

        if (vLen > 0.01) {
          const maxTrail = p.piercing ? 42 : towerLv >= 3 ? 40 : towerLv === 2 ? 35 : 30;
          const trailLen = clamp(vLen * 0.045, 14, maxTrail);
          const trailThickness = Math.max(2, r * (towerLv >= 2 ? 1.35 : 1.15));
          const trailImg = this.acquirePooledSprite(
            this.projTrailPool,
            this.projTrailUsed++,
            28,
            'bl_ms_proj_trail',
            1,
            0.5,
          );
          trailImg
            .setPosition(x, y)
            .setRotation(Math.atan2(vy, vx))
            .setScale(trailLen / 48, trailThickness / 10)
            .setTint(p.color)
            .setAlpha(towerLv >= 2 ? 0.88 : 0.78);
        }

        const orbScale = (r * (towerLv >= 3 ? 1.28 : towerLv === 2 ? 1.14 : 1.0)) / 6.2;
        const orbImg = this.acquirePooledSprite(
          this.projOrbPool,
          this.projOrbUsed++,
          29,
          'bl_ms_proj_orb',
        );
        orbImg
          .setPosition(x, y)
          .setRotation(0)
          .setScale(orbScale)
          .setTint(p.color)
          .setAlpha(towerLv >= 2 ? 1 : 0.96);
      }

      for (let i = this.projOrbUsed; i < this.projOrbPool.length; i++) {
        const img = this.projOrbPool[i];
        if (img.visible) {
          img.setVisible(false);
        }
      }
      for (let i = this.projTrailUsed; i < this.projTrailPool.length; i++) {
        const img = this.projTrailPool[i];
        if (img.visible) {
          img.setVisible(false);
        }
      }
      return;
    }

    // Headless unit-test Graphics fallback path (no scene.textures/add.image)
    const g = this.fxGraphics;

    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      const x = p.pos.x;
      const y = p.pos.y;
      if (x < minX || x > maxX || y < minY || y > maxY) {
        continue;
      }

      const vx = p.vel.x;
      const vy = p.vel.y;
      const vLen = Math.hypot(vx, vy);
      const r = Math.max(3, p.radius);
      const rawTowerLv = p.team === 'ally' ? this.prevTowerStates.get(p.sourceId)?.level : undefined;
      const towerLv =
        typeof rawTowerLv === 'number' && Number.isFinite(rawTowerLv)
          ? Math.max(1, Math.min(3, Math.floor(rawTowerLv)))
          : 1;

      // Velocity trail line behind projectile (+ gilded arrowhead fletching for Lv.2/Lv.3 fortified tower shots)
      if (vLen > 0.01) {
        const nx = vx / vLen;
        const ny = vy / vLen;
        const maxTrail = p.piercing ? 42 : towerLv >= 3 ? 40 : towerLv === 2 ? 35 : 30;
        const trailLen = clamp(vLen * 0.045, 14, maxTrail);
        g.lineStyle(Math.max(2, r * (towerLv >= 2 ? 1.25 : 1.1)), p.color, 0.44);
        g.lineBetween(x - nx * trailLen, y - ny * trailLen, x, y);
        g.lineStyle(Math.max(1.2, r * (towerLv >= 3 ? 0.65 : 0.5)), COLOR_WARM_IVORY, towerLv >= 2 ? 0.85 : 0.72);
        g.lineBetween(x - nx * (trailLen * (towerLv >= 2 ? 0.68 : 0.55)), y - ny * (trailLen * (towerLv >= 2 ? 0.68 : 0.55)), x, y);
        if (towerLv >= 2) {
          const px = -ny;
          const py = nx;
          const backDist = r * 1.85;
          const wingHalf = r * 1.45;
          g.lineStyle(towerLv >= 3 ? 2.1 : 1.7, towerLv >= 3 ? 0xfff3c4 : 0xffe494, 0.92);
          g.lineBetween(
            x - nx * backDist + px * wingHalf,
            y - ny * backDist + py * wingHalf,
            x,
            y,
          );
          g.lineBetween(
            x - nx * backDist - px * wingHalf,
            y - ny * backDist - py * wingHalf,
            x,
            y,
          );
        }
      }

      // Soft glow halo + core orb + pinpoint center (low-poly polygons instead of 101-vert Earcut circles)
      g.fillStyle(p.color, towerLv >= 2 ? 0.34 : 0.28);
      drawRegularPolygon(g, x, y, r * (towerLv >= 3 ? 2.45 : 2.1), 10, 0, true, false);

      if (towerLv >= 2) {
        g.lineStyle(towerLv >= 3 ? 1.8 : 1.4, towerLv >= 3 ? 0xfff3c4 : 0xffe494, 0.82);
        drawRegularPolygon(g, x, y, r * (towerLv >= 3 ? 2.55 : 2.35), 10, 0, false, true);
      }

      g.fillStyle(p.color, 0.98);
      drawRegularPolygon(g, x, y, r, 8, 0, true, false);

      if (towerLv >= 3) {
        g.fillStyle(0xfff7df, 0.9);
        drawFourPointStar(g, x, y, r * 2.05, r * 0.68, this.elapsedTime * 5.2 + p.id, true, false);
      }

      g.fillStyle(0xffffff, 0.94);
      drawRegularPolygon(g, x, y, Math.max(1.5, r * 0.45), 6, 0, true, false);
    }
  }

  private ingestEvents(
    view: SimWorldView,
    events: readonly SimEvent[],
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    const playerId = view.playerHeroId;
    let sawTowerRepair = false;
    let sawTowerUpgrade = false;
    let lastDestroyedTowerPos: Vec2 | null = null;
    this.repairedTowerHealsScratch.clear();
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'gold_change' && ev.delta < 0) {
        if (ev.reason === 'repair_tower') {
          sawTowerRepair = true;
        } else if (ev.reason === 'upgrade_tower') {
          sawTowerUpgrade = true;
        }
      } else if (ev.type === 'tower_destroyed') {
        lastDestroyedTowerPos = ev.pos;
      }
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      switch (ev.type) {
        case 'skill_cast': {
          const target = ev.targetPos ?? ev.pos;
          const distToTarget = Math.hypot(target.x - ev.pos.x, target.y - ev.pos.y);
          const angle =
            distToTarget > 1e-3
              ? Math.atan2(target.y - ev.pos.y, target.x - ev.pos.x)
              : this.getHeroFacing(ev.heroId, 0);
          if (ev.slot === 'Q') {
            this.spawnEffect({
              kind: 'slash',
              x: target.x,
              y: target.y,
              endX: target.x,
              endY: target.y,
              angle,
              startRadius: 28,
              endRadius: 98,
              color: 0x4de0d0,
              duration: 0.28,
            });
          } else if (ev.slot === 'W') {
            this.spawnEffect({
              kind: 'ring',
              x: ev.pos.x,
              y: ev.pos.y,
              endX: ev.pos.x,
              endY: ev.pos.y,
              angle: 0,
              startRadius: 20,
              endRadius: 96,
              color: COLOR_AMBER_GOLD,
              duration: 0.42,
            });
          } else if (ev.slot === 'E') {
            const from = this.prevHeroPositions.get(ev.heroId) ?? ev.pos;
            this.spawnEffect({
              kind: 'dash',
              x: from.x,
              y: from.y,
              endX: ev.pos.x,
              endY: ev.pos.y,
              angle: Math.atan2(ev.pos.y - from.y, ev.pos.x - from.x),
              startRadius: 14,
              endRadius: 24,
              color: COLOR_AMBER_GOLD,
              duration: 0.28,
            });
            this.spawnEffect({
              kind: 'ring',
              x: ev.pos.x,
              y: ev.pos.y,
              endX: ev.pos.x,
              endY: ev.pos.y,
              angle: 0,
              startRadius: 18,
              endRadius: 92,
              color: COLOR_AMBER_GOLD,
              duration: 0.32,
            });
          } else {
            this.spawnEffect({
              kind: 'pillar',
              x: target.x,
              y: target.y,
              endX: target.x,
              endY: target.y,
              angle: 0,
              startRadius: 28,
              endRadius: 165,
              color: 0xffa630,
              duration: 0.48,
            });
            if (this.isAllyUnit(ev.heroId) && hasActiveDoctrine(view, 'ult_aftershock')) {
              this.spawnEffect({
                kind: 'ring',
                x: ev.pos.x,
                y: ev.pos.y,
                endX: ev.pos.x,
                endY: ev.pos.y,
                angle: 0,
                startRadius: 24,
                endRadius: 140,
                color: 0x63dcf2,
                duration: 0.56,
              });
              const aftershockLabel = `✦ ${getDoctrineConfig('ult_aftershock').label} +${Math.round(DOCTRINE_PARAMS.ultAftershockAsBonus * 100)}%攻速`;
              if (
                (ev.heroId === playerId ||
                  (ev.pos.x >= minX && ev.pos.x <= maxX && ev.pos.y >= minY && ev.pos.y <= maxY)) &&
                !this.hasRecentNearbyFloatingLabel(aftershockLabel, ev.pos.x, ev.pos.y - 60)
              ) {
                this.spawnFloatingText(
                  ev.pos.x,
                  ev.pos.y - 60,
                  aftershockLabel,
                  '#aef2ff',
                  1.16,
                  1.25,
                  ev.heroId === playerId,
                );
              }
            }
          }
          break;
        }

        case 'damage': {
          const isPlayerTarget = ev.targetId === playerId;
          const isBeaconTarget =
            ev.targetId === view.beaconId && ev.amount > 0 && view.phase === 'wave';
          const involvesPlayer = ev.sourceId === playerId || isPlayerTarget;
          const bigHit = ev.amount >= 65;

          if (isBeaconTarget && Number.isFinite(ev.tick)) {
            this.lastBeaconHitTick = ev.tick;
          }
          if (
            (ev.amount > 0 || ev.blocked > 0) &&
            view.phase === 'wave' &&
            Number.isFinite(ev.tick) &&
            !this.isAllyUnit(ev.sourceId) &&
            this.isAliveAllyTower(ev.targetId)
          ) {
            this.lastTowerHitTickById.set(ev.targetId, ev.tick);
          }

          const isPosVisible =
            ev.pos.x >= minX && ev.pos.x <= maxX && ev.pos.y >= minY && ev.pos.y <= maxY;

          if (isBeaconTarget && isPosVisible) {
            if (
              ev.tick < this.lastBeaconHitRingTick ||
              ev.tick - this.lastBeaconHitRingTick >= 30
            ) {
              this.lastBeaconHitRingTick = ev.tick;
              this.spawnEffect({
                kind: 'ring',
                x: ev.pos.x,
                y: ev.pos.y,
                endX: ev.pos.x,
                endY: ev.pos.y,
                angle: 0,
                startRadius: 34,
                endRadius: 96,
                color: COLOR_DANGER_RED,
                duration: 0.45,
              });
            }
            if (
              ev.tick < this.lastBeaconAlertTextTick ||
              ev.tick - this.lastBeaconAlertTextTick >= 180
            ) {
              this.lastBeaconAlertTextTick = ev.tick;
              this.spawnFloatingText(
                ev.pos.x,
                ev.pos.y - 68,
                '★ 烽火台受袭!',
                '#ff6b86',
                1.18,
                1.25,
                true,
              );
            }
          }

          if (
            (involvesPlayer || bigHit || isBeaconTarget) &&
            (involvesPlayer || isPosVisible)
          ) {
            const isPrioritySpark = involvesPlayer || isBeaconTarget;
            if (isPrioritySpark || this.ambientSparksThisFrame < MAX_AMBIENT_SPARKS_PER_FRAME) {
              if (!isPrioritySpark) {
                this.ambientSparksThisFrame += 1;
              }
              this.spawnEffect({
                kind: 'spark',
                x: ev.pos.x,
                y: ev.pos.y,
                endX: ev.pos.x,
                endY: ev.pos.y,
                angle: (ev.tick * 0.7 + ev.targetId) % TAU,
                startRadius: 6,
                endRadius: bigHit || isBeaconTarget ? 32 : 20,
                color:
                  isBeaconTarget
                    ? COLOR_DANGER_RED
                    : ev.damageType === 'magic'
                      ? 0x8fd3ff
                      : ev.damageType === 'true'
                        ? 0xffffff
                        : COLOR_AMBER_GOLD,
                duration: 0.2,
              });
            }

            if (ev.amount >= 1) {
              const color =
                isBeaconTarget
                  ? '#ff7590'
                  : isPlayerTarget
                    ? '#ffaa5c'
                    : ev.damageType === 'magic'
                      ? '#93d8ff'
                      : ev.damageType === 'true'
                        ? '#ffffff'
                        : '#ffe7bd';
              // Only incoming damage on the player hero or Beacon bypasses the per-frame float cap;
              // outgoing player AoE hits stay budgeted so dense waves never burst all 28 Text textures.
              this.spawnAggregatedDamageText(
                ev.targetId,
                ev.pos.x,
                ev.pos.y - 24,
                ev.amount,
                color,
                bigHit || isBeaconTarget,
                isPlayerTarget || isBeaconTarget,
              );
            } else if (ev.blocked >= 1) {
              this.spawnFloatingText(
                ev.pos.x,
                ev.pos.y - 22,
                '吸收',
                '#ffe594',
                0.9,
                0.65,
                isPlayerTarget,
              );
            }
          }
          break;
        }

        case 'heal': {
          if (
            sawTowerRepair &&
            ev.sourceId === ev.targetId &&
            ev.amount > 0 &&
            this.prevTowerStates.get(ev.targetId)?.alive
          ) {
            this.repairedTowerHealsScratch.set(
              ev.targetId,
              (this.repairedTowerHealsScratch.get(ev.targetId) ?? 0) + ev.amount,
            );
            break;
          }
          if (ev.sourceId === DOCTRINE_SOURCE_GROVE_TOWER_HEAL && ev.amount > 0) {
            if (ev.pos.x >= minX && ev.pos.x <= maxX && ev.pos.y >= minY && ev.pos.y <= maxY) {
              this.spawnEffect({
                kind: 'ring',
                x: ev.pos.x,
                y: ev.pos.y,
                endX: ev.pos.x,
                endY: ev.pos.y,
                angle: 0,
                startRadius: 18,
                endRadius: 72,
                color: 0x4ce8a9,
                duration: 0.52,
              });
              this.spawnFloatingText(
                ev.pos.x,
                ev.pos.y - 42,
                `+${Math.round(ev.amount)} 猎手修塔`,
                '#7ef5cf',
                1.08,
                1.1,
                false,
              );
            }
            break;
          }
          const isPlayerHeal = ev.targetId === playerId;
          const isAllyHeal = isPlayerHeal || this.isAllyUnit(ev.targetId);
          if (
            isAllyHeal &&
            (isPlayerHeal ||
              (ev.amount >= 10 &&
                ev.pos.x >= minX &&
                ev.pos.x <= maxX &&
                ev.pos.y >= minY &&
                ev.pos.y <= maxY))
          ) {
            const isMajorHeal = ev.amount >= 120;
            this.spawnFloatingText(
              ev.pos.x,
              ev.pos.y - (isMajorHeal ? 32 : 20),
              `+${Math.round(ev.amount)}`,
              '#69f0ae',
              isMajorHeal ? 1.14 : 0.94,
              isMajorHeal ? 0.98 : 0.78,
              isPlayerHeal || isMajorHeal,
            );
          }
          break;
        }

        case 'kill': {
          if (
            ev.isLastHitByPlayer ||
            (ev.pos.x >= minX && ev.pos.x <= maxX && ev.pos.y >= minY && ev.pos.y <= maxY)
          ) {
            this.spawnEffect({
              kind: 'ring',
              x: ev.pos.x,
              y: ev.pos.y,
              endX: ev.pos.x,
              endY: ev.pos.y,
              angle: 0,
              startRadius: 8,
              endRadius: ev.victimKind === 'boss' || ev.victimKind === 'hero' ? 68 : 34,
              color: ev.isLastHitByPlayer ? COLOR_AMBER_GOLD : 0xb36bff,
              duration: 0.34,
            });

            if (ev.goldAwarded > 0) {
              this.spawnFloatingText(
                ev.pos.x,
                ev.pos.y - 24,
                `+${ev.goldAwarded}g`,
                ev.isLastHitByPlayer ? '#ffd966' : '#d6c18b',
                ev.isLastHitByPlayer ? 1.14 : 0.88,
                0.98,
                ev.victimKind === 'boss' || ev.victimKind === 'beast',
              );
            }
          }
          break;
        }

        case 'level_up': {
          const heroPos = this.unitByIdScratch.get(ev.heroId)?.pos;
          if (heroPos) {
            this.spawnEffect({
              kind: 'ring',
              x: heroPos.x,
              y: heroPos.y,
              endX: heroPos.x,
              endY: heroPos.y,
              angle: 0,
              startRadius: 16,
              endRadius: 96,
              color: 0xffe494,
              duration: 0.65,
            });
            this.spawnFloatingText(
              heroPos.x,
              heroPos.y - 38,
              `升级! Lv.${ev.newLevel}`,
              '#fff0a8',
              1.32,
              1.25,
              true,
            );
          }
          break;
        }

        case 'tower_destroyed': {
          this.lastTowerHitTickById.delete(ev.towerId);
          this.towerTargetIdByTowerId.delete(ev.towerId);
          this.towerTargetUntilTickByTowerId.delete(ev.towerId);
          lastDestroyedTowerPos = ev.pos;
          this.spawnEffect({
            kind: 'ring',
            x: ev.pos.x,
            y: ev.pos.y,
            endX: ev.pos.x,
            endY: ev.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: 135,
            color: COLOR_AMBER_GOLD,
            duration: 0.7,
          });
          this.spawnFloatingText(ev.pos.x, ev.pos.y - 34, '防御塔失守!', '#ffb35c', 1.24, 1.3, true);
          break;
        }

        case 'tower_rebuild_started': {
          this.spawnEffect({
            kind: 'ring',
            x: ev.pos.x,
            y: ev.pos.y,
            endX: ev.pos.x,
            endY: ev.pos.y,
            angle: 0,
            startRadius: 18,
            endRadius: 112,
            color: 0x62e8ff,
            duration: 0.65,
          });
          this.spawnFloatingText(
            ev.pos.x,
            ev.pos.y - 84,
            `开工重建 · ${ev.wavesLeft}波后完工`,
            '#8cf4ff',
            1.16,
            1.35,
            true,
          );
          break;
        }

        case 'tower_rebuilt': {
          this.spawnEffect({
            kind: 'pillar',
            x: ev.pos.x,
            y: ev.pos.y,
            endX: ev.pos.x,
            endY: ev.pos.y,
            angle: 0,
            startRadius: 26,
            endRadius: 120,
            color: COLOR_AMBER_GOLD,
            duration: 0.6,
          });
          this.spawnEffect({
            kind: 'ring',
            x: ev.pos.x,
            y: ev.pos.y,
            endX: ev.pos.x,
            endY: ev.pos.y,
            angle: 0,
            startRadius: 20,
            endRadius: 145,
            color: COLOR_WARM_IVORY,
            duration: 0.72,
          });
          this.spawnFloatingText(ev.pos.x, ev.pos.y - 88, '防御塔重建完成!', '#ffe896', 1.28, 1.45, true);
          break;
        }

        case 'beast_slain': {
          this.spawnEffect({
            kind: 'pillar',
            x: ev.pos.x,
            y: ev.pos.y,
            endX: ev.pos.x,
            endY: ev.pos.y,
            angle: 0,
            startRadius: 30,
            endRadius: 155,
            color: 0x62e6c5,
            duration: 0.72,
          });
          this.spawnEffect({
            kind: 'ring',
            x: ev.pos.x,
            y: ev.pos.y,
            endX: ev.pos.x,
            endY: ev.pos.y,
            angle: 0,
            startRadius: 24,
            endRadius: 185,
            color: COLOR_AMBER_GOLD,
            duration: 0.85,
          });
          const sec = Math.max(1, Math.round(ev.buffDurationTicks / SIM_TICK_RATE));
          this.spawnFloatingText(
            ev.pos.x,
            ev.pos.y - 68,
            `星林夜佑 · 全队增益 ${sec}s!`,
            '#8cf7dc',
            1.32,
            1.65,
            true,
          );
          break;
        }

        case 'doctrine_selected': {
          const heroPos = this.unitByIdScratch.get(playerId)?.pos;
          if (heroPos) {
            const cfg = getDoctrineConfig(ev.doctrineId);
            const accent = parseHexColor(cfg.accentHex, COLOR_AMBER_GOLD);
            this.spawnEffect({
              kind: 'pillar',
              x: heroPos.x,
              y: heroPos.y,
              endX: heroPos.x,
              endY: heroPos.y,
              angle: 0,
              startRadius: 22,
              endRadius: 118,
              color: accent,
              duration: 0.66,
            });
            this.spawnEffect({
              kind: 'ring',
              x: heroPos.x,
              y: heroPos.y,
              endX: heroPos.x,
              endY: heroPos.y,
              angle: 0,
              startRadius: 20,
              endRadius: 126,
              color: COLOR_WARM_IVORY,
              duration: 0.72,
            });
            this.spawnFloatingText(
              heroPos.x,
              heroPos.y - 68,
              `✦ 军策·${cfg.label}`,
              cfg.accentHex,
              1.26,
              1.45,
              true,
            );
          }
          break;
        }

        case 'gold_change': {
          if (ev.delta > 0 && ev.reason === 'doctrine_rebate') {
            const heroPos = this.unitByIdScratch.get(playerId)?.pos;
            if (heroPos) {
              this.spawnEffect({
                kind: 'ring',
                x: heroPos.x,
                y: heroPos.y,
                endX: heroPos.x,
                endY: heroPos.y,
                angle: 0,
                startRadius: 16,
                endRadius: 76,
                color: 0x4ce8a9,
                duration: 0.5,
              });
              this.spawnFloatingText(
                heroPos.x,
                heroPos.y - 46,
                `✦ 军需返现 +${Math.round(ev.delta)}g`,
                '#6ef2b8',
                1.14,
                1.2,
                true,
              );
            }
          } else if (ev.delta > 0 && ev.reason === 'doctrine_salvage') {
            const pos = lastDestroyedTowerPos ?? this.unitByIdScratch.get(playerId)?.pos;
            if (pos) {
              this.spawnEffect({
                kind: 'ring',
                x: pos.x,
                y: pos.y,
                endX: pos.x,
                endY: pos.y,
                angle: 0,
                startRadius: 18,
                endRadius: 96,
                color: COLOR_AMBER_GOLD,
                duration: 0.58,
              });
              this.spawnFloatingText(
                pos.x,
                pos.y - 62,
                `✦ 战损回收 +${Math.round(ev.delta)}g`,
                '#ffd966',
                1.16,
                1.3,
                true,
              );
            }
          }
          break;
        }

        case 'phase_change': {
          if (ev.phase !== 'wave') {
            this.lastBeaconHitTick = -99999;
            this.lastTowerHitTickById.clear();
            this.towerTargetIdByTowerId.clear();
            this.towerTargetUntilTickByTowerId.clear();
          }
          break;
        }
        case 'status_applied':
        case 'game_over':
          break;
      }
    }

    if (sawTowerRepair || sawTowerUpgrade) {
      const hasFortifyCraft = hasActiveDoctrine(view, 'fortify_craft');
      const hasAuthoritativeRepairHeals = this.repairedTowerHealsScratch.size > 0;
      for (let i = 0; i < this.scratchTowers.length; i++) {
        const u = this.scratchTowers[i];
        if (u.team !== 'ally' || !u.alive) {
          continue;
        }
        const prev = this.prevTowerStates.get(u.id);
        if (!prev || !prev.alive) {
          continue;
        }
        const level = u.towerLevel ?? 1;
        if (sawTowerUpgrade && level > prev.level) {
          this.spawnEffect({
            kind: 'pillar',
            x: u.pos.x,
            y: u.pos.y,
            endX: u.pos.x,
            endY: u.pos.y,
            angle: 0,
            startRadius: 22,
            endRadius: 112,
            color: COLOR_AMBER_GOLD,
            duration: 0.65,
          });
          this.spawnEffect({
            kind: 'ring',
            x: u.pos.x,
            y: u.pos.y,
            endX: u.pos.x,
            endY: u.pos.y,
            angle: 0,
            startRadius: 26,
            endRadius: 120,
            color: 0xffe48c,
            duration: 0.68,
          });
          this.spawnFloatingText(
            u.pos.x,
            u.pos.y - 54,
            `★ 加固 Lv.${level}`,
            '#ffe58f',
            1.24,
            1.35,
            true,
          );
        } else if (sawTowerRepair) {
          const repairAmount = hasAuthoritativeRepairHeals
            ? (this.repairedTowerHealsScratch.get(u.id) ?? 0)
            : u.hp > prev.hp + 0.5
              ? u.hp - prev.hp
              : 0;
          if (repairAmount > 0.5) {
            const healed = Math.max(1, Math.round(repairAmount));
            this.spawnEffect({
              kind: 'ring',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 22,
              endRadius: 92,
              color: 0x5be3b8,
              duration: 0.54,
            });
            this.spawnEffect({
              kind: 'ring',
              x: u.pos.x,
              y: u.pos.y,
              endX: u.pos.x,
              endY: u.pos.y,
              angle: 0,
              startRadius: 14,
              endRadius: 62,
              color: hasFortifyCraft ? 0x7dd3fc : COLOR_AMBER_GOLD,
              duration: 0.42,
            });
            this.spawnFloatingText(
              u.pos.x,
              u.pos.y - 46,
              hasFortifyCraft
                ? `+${healed} 修补 · +${DOCTRINE_PARAMS.fortifyRepairShield}盾`
                : `+${healed} 修补`,
              '#7ef5cf',
              1.16,
              1.15,
              true,
            );
          }
        }
      }
    }
  }

  private spawnEffect(spec: Omit<TransientEffect, 'active' | 'age'>): void {
    if (this.effects.length === 0) {
      return;
    }
    let slot: TransientEffect | null = null;
    let oldestSparkSlot: TransientEffect | null = null;
    let oldestSparkAge = -1;
    let oldestAnySlot: TransientEffect | null = null;
    let oldestAnyAge = -1;

    for (let i = 0; i < this.effects.length; i++) {
      const candidate = this.effects[i];
      if (!candidate.active) {
        slot = candidate;
        break;
      }
      if (candidate.kind === 'spark' && candidate.age > oldestSparkAge) {
        oldestSparkAge = candidate.age;
        oldestSparkSlot = candidate;
      }
      if (candidate.age > oldestAnyAge) {
        oldestAnyAge = candidate.age;
        oldestAnySlot = candidate;
      }
    }

    if (slot === null) {
      if (oldestSparkSlot !== null) {
        slot = oldestSparkSlot;
      } else if (spec.kind === 'spark') {
        // All 64 slots hold non-spark ability VFX; skip routine spark instead of cutting off a skill ring/pillar
        return;
      } else {
        slot = oldestAnySlot;
      }
    }
    if (slot === null) {
      return;
    }

    slot.active = true;
    slot.kind = spec.kind;
    slot.x = spec.x;
    slot.y = spec.y;
    slot.endX = spec.endX;
    slot.endY = spec.endY;
    slot.angle = spec.angle;
    slot.startRadius = spec.startRadius;
    slot.endRadius = spec.endRadius;
    slot.color = spec.color;
    slot.age = 0;
    slot.duration = Math.max(0.08, spec.duration);
  }

  private updateAndDrawEffects(
    dt: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): void {
    this.fxRingUsed = 0;
    this.fxSparkUsed = 0;
    const useSprites = this.ensureMinionSpriteTextures();
    const g = this.fxGraphics;

    for (let i = 0; i < this.effects.length; i++) {
      const fx = this.effects[i];
      if (!fx.active) {
        continue;
      }

      fx.age += dt;
      if (fx.age >= fx.duration) {
        fx.active = false;
        continue;
      }

      const pad = Math.max(fx.startRadius, fx.endRadius) + 20;
      if (
        fx.kind !== 'dash' &&
        (fx.x < minX - pad || fx.x > maxX + pad || fx.y < minY - pad || fx.y > maxY + pad)
      ) {
        continue;
      }

      const p = clamp(fx.age / fx.duration, 0, 1);
      const easeOut = 1 - (1 - p) * (1 - p);
      const alpha = (1 - p) * 0.92;
      const r = fx.startRadius + (fx.endRadius - fx.startRadius) * easeOut;

      switch (fx.kind) {
        case 'ring': {
          if (useSprites) {
            if (Number.isFinite(fx.x) && Number.isFinite(fx.y) && Number.isFinite(r) && r > 0.1) {
              const ringImg = this.acquirePooledSprite(
                this.fxRingPool,
                this.fxRingUsed++,
                29,
                'bl_ms_fx_ring',
              );
              const scale = Math.max(0.02, r / 27);
              ringImg
                .setPosition(fx.x, fx.y)
                .setRotation(0)
                .setScale(scale)
                .setTint(fx.color)
                .setAlpha(alpha);
            }
          } else {
            g.lineStyle(3 * (1 - p * 0.5), fx.color, alpha);
            drawRegularPolygon(g, fx.x, fx.y, r, 20, 0, false, true);
            g.lineStyle(1.4, COLOR_WARM_IVORY, alpha * 0.65);
            drawRegularPolygon(g, fx.x, fx.y, r * 0.72, 16, 0, false, true);
          }
          break;
        }

        case 'slash': {
          // Wide glowing astral arc slash (Q skill)
          const halfSpread = 0.85;
          g.lineStyle(6 * (1 - p * 0.45), fx.color, alpha);
          drawArcPoly(g, fx.x, fx.y, r, fx.angle - halfSpread, halfSpread * 2, 24);

          g.lineStyle(2.5, COLOR_WARM_IVORY, alpha * 0.9);
          drawArcPoly(g, fx.x, fx.y, r * 0.92, fx.angle - halfSpread * 0.75, halfSpread * 1.5, 20);
          break;
        }

        case 'dash': {
          // Star-step blink line + departure ring (E skill)
          g.lineStyle(4 * (1 - p * 0.5), fx.color, alpha * 0.85);
          g.lineBetween(fx.x, fx.y, fx.endX, fx.endY);
          g.lineStyle(2, COLOR_WARM_IVORY, alpha);
          drawRegularPolygon(g, fx.x, fx.y, r, 16, 0, false, true);
          break;
        }

        case 'pillar': {
          // Celestial meteor summon beacon ring (R cast)
          g.lineStyle(3, fx.color, alpha);
          drawRegularPolygon(g, fx.x, fx.y, r, 24, 0, false, true);
          g.lineStyle(2, COLOR_WARM_IVORY, alpha * 0.85);
          drawFourPointStar(g, fx.x, fx.y, r * 0.5, r * 0.16, p * 2.4, false, true);
          break;
        }

        case 'spark': {
          if (useSprites) {
            if (Number.isFinite(fx.x) && Number.isFinite(fx.y) && Number.isFinite(r) && r > 0.1) {
              const sparkImg = this.acquirePooledSprite(
                this.fxSparkPool,
                this.fxSparkUsed++,
                29,
                'bl_ms_fx_spark',
              );
              const scale = Math.max(0.05, r / 10);
              const rot = Number.isFinite(fx.angle) ? fx.angle : 0;
              sparkImg
                .setPosition(fx.x, fx.y)
                .setRotation(rot)
                .setScale(scale)
                .setTint(fx.color)
                .setAlpha(alpha);
            }
          } else {
            g.lineStyle(2, fx.color, alpha);
            for (let k = 0; k < 4; k++) {
              const a = fx.angle + (Math.PI * k) / 2;
              const inner = r * 0.35;
              g.lineBetween(
                fx.x + Math.cos(a) * inner,
                fx.y + Math.sin(a) * inner,
                fx.x + Math.cos(a) * r,
                fx.y + Math.sin(a) * r,
              );
            }
          }
          break;
        }
      }
    }

    if (useSprites) {
      for (let i = this.fxRingUsed; i < this.fxRingPool.length; i++) {
        const img = this.fxRingPool[i];
        if (img.visible) {
          img.setVisible(false);
        }
      }
      for (let i = this.fxSparkUsed; i < this.fxSparkPool.length; i++) {
        const img = this.fxSparkPool[i];
        if (img.visible) {
          img.setVisible(false);
        }
      }
    }
  }

  private syncUnitLabel(
    unitId: EntityId,
    x: number,
    y: number,
    textValue: string,
    color: string,
  ): void {
    this.seenLabelIdsScratch.add(unitId);
    let label = this.unitLabels.get(unitId);
    if (!label) {
      label = this.scene.add
        .text(x, y, textValue, {
          fontFamily: "'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
          fontSize: '12px',
          fontStyle: 'bold',
          color,
          stroke: '#090d1f',
          strokeThickness: 3,
        })
        .setOrigin(0.5, 0.5)
        .setDepth(35);
      this.unitLabels.set(unitId, label);
    } else {
      updateTextContentAndColor(label, textValue, color);
      label.setPosition(x, y);
      label.setVisible(true);
    }
  }

  private hideUnseenUnitLabels(): void {
    for (const [unitId, label] of this.unitLabels) {
      if (!this.unitByIdScratch.has(unitId)) {
        // [R7-BUG-5] Destroy & prune Phaser.Text backing textures for removed entities (slain Bosses/Beasts)
        label.destroy();
        this.unitLabels.delete(unitId);
      } else if (!this.seenLabelIdsScratch.has(unitId)) {
        label.setVisible(false);
      }
    }
  }

  private hasRecentNearbyFloatingLabel(label: string, x: number, y: number): boolean {
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      if (!item.active || item.pendingText !== label || item.age > CHAIN_CALLOUT_DEDUP_SEC) {
        continue;
      }
      const dx = item.startX - x;
      const dy = item.startY - y;
      if (dx * dx + dy * dy <= CHAIN_CALLOUT_DEDUP_RADIUS_SQ) {
        return true;
      }
    }
    return false;
  }

  private isFloatingTextSpotFree(candX: number, candY: number): boolean {
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      if (!item.active) {
        continue;
      }
      const p = item.duration > 0 ? clamp(item.age / item.duration, 0, 1) : 0;
      const easeOut = 1 - (1 - p) * (1 - p);
      const curX = item.startX + item.driftX * easeOut;
      const curY = item.startY - item.riseY * easeOut;
      if (Math.abs(candX - curX) < DAMAGE_MIN_SEP_X && Math.abs(candY - curY) < DAMAGE_MIN_SEP_Y) {
        return false;
      }
    }
    return true;
  }

  private spawnAggregatedDamageText(
    targetId: EntityId,
    x: number,
    y: number,
    amount: number,
    color: string,
    bigHit: boolean,
    urgent = false,
  ): void {
    // 1. Merge rapid hits on the SAME target within 0.30s into one clean number (preserving its fanned flank position)
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      if (
        item.active &&
        item.mergeKind === 'damage' &&
        item.mergeTargetId === targetId &&
        item.age <= DAMAGE_MERGE_WINDOW_SEC
      ) {
        item.accumulatedAmount += amount;
        const totalRounded = Math.round(item.accumulatedAmount);
        const mergedScale = clamp(0.86 + item.accumulatedAmount / 440, 0.86, 1.12);
        item.age = Math.min(item.age, 0.08);
        item.duration = 0.74;
        item.baseScale = Math.max(item.baseScale, mergedScale);
        item.pendingText = `-${totalRounded}`;
        item.pendingColor = color;
        if (urgent) {
          item.urgent = true;
        }
        item.dirty = true;
        return;
      }
    }

    // [Audit8 P2-1] Exit BEFORE the O(N_enemies + 448) flank search when the per-frame non-urgent
    // float spawn cap is already exhausted (same-target merges above still succeed!).
    if (
      this.floatingTexts.length === 0 ||
      (!urgent && this.floatSpawnsThisFrame >= MAX_FLOAT_TEXT_SPAWNS_PER_FRAME)
    ) {
      return;
    }

    // 2. Anchor outgoing AoE damage outside the local enemy pack's left/right boundary so numbers
    //    NEVER drift inward over neighbouring enemy silhouettes in dense teamfights.
    let packMinX = x;
    let packMaxX = x;
    let packCount = 0;
    if (!urgent) {
      const targetBodyY = y + 24;
      for (let i = 0; i < this.scratchEnemies.length; i++) {
        const ep = this.scratchEnemies[i].pos;
        if (Math.abs(ep.x - x) <= 105 && Math.abs(ep.y - targetBodyY) <= 85) {
          if (ep.x < packMinX) packMinX = ep.x;
          if (ep.x > packMaxX) packMaxX = ep.x;
          packCount += 1;
        }
      }
      if (packCount >= 2) {
        packMinX = Math.max(packMinX, x - 90);
        packMaxX = Math.min(packMaxX, x + 90);
      }
    }
    const packCenterX = (packMinX + packMaxX) * 0.5;

    let leftNearby = 0;
    let rightNearby = 0;
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      if (!item.active || item.mergeKind !== 'damage') {
        continue;
      }
      const p = item.duration > 0 ? clamp(item.age / item.duration, 0, 1) : 0;
      const easeOut = 1 - (1 - p) * (1 - p);
      const curX = item.startX + item.driftX * easeOut;
      const curY = item.startY - item.riseY * easeOut;
      if (Math.abs(curX - packCenterX) < 200 && Math.abs(curY - y) < 110) {
        if (curX <= packCenterX) {
          leftNearby += 1;
        } else {
          rightNearby += 1;
        }
      }
    }
    const primarySign =
      packCount >= 2 && Math.abs(x - packCenterX) > 6
        ? x < packCenterX
          ? -1
          : 1
        : leftNearby <= rightNearby
          ? -1
          : 1;

    const leftAnchorX = packCount >= 2 ? packMinX : x;
    const rightAnchorX = packCount >= 2 ? packMaxX : x;

    let chosenX = (primarySign < 0 ? leftAnchorX : rightAnchorX) + primarySign * DAMAGE_FLANK_OFFSETS[0][0];
    let chosenY = y + DAMAGE_FLANK_OFFSETS[0][1];
    let chosenSign = primarySign;
    let foundFreeSpot = false;
    for (let i = 0; i < DAMAGE_FLANK_OFFSETS.length; i++) {
      const [latMag, dy] = DAMAGE_FLANK_OFFSETS[i];
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const sign = sideIdx === 0 ? primarySign : -primarySign;
        const candX = (sign < 0 ? leftAnchorX : rightAnchorX) + sign * latMag;
        const candY = y + dy;
        if (this.isFloatingTextSpotFree(candX, candY)) {
          chosenX = candX;
          chosenY = candY;
          chosenSign = sign;
          foundFreeSpot = true;
          break;
        }
      }
      if (foundFreeSpot) {
        break;
      }
    }

    // If all 16 non-overlapping flank slots around a packed AoE cluster are already full, skip redundant non-urgent clutter
    if (!foundFreeSpot && !urgent) {
      return;
    }

    const scale = bigHit ? 0.94 : 0.82;
    const slot = this.spawnFloatingText(chosenX, chosenY, `-${Math.round(amount)}`, color, scale, 0.72, urgent);
    if (slot) {
      slot.mergeTargetId = targetId;
      slot.mergeKind = 'damage';
      slot.accumulatedAmount = amount;
      slot.startX = chosenX;
      slot.startY = chosenY;
      slot.driftX = chosenSign * 26;
      slot.riseY = 30 + scale * 5;
    }
  }

  private spawnFloatingText(
    x: number,
    y: number,
    label: string,
    color: string,
    scale: number,
    duration: number,
    urgent = false,
  ): FloatingTextItem | null {
    if (this.floatingTexts.length === 0) {
      return null;
    }
    if (!urgent && this.floatSpawnsThisFrame >= MAX_FLOAT_TEXT_SPAWNS_PER_FRAME) {
      return null;
    }

    let slot: FloatingTextItem | null = null;
    let oldestNonUrgentSlot: FloatingTextItem | null = null;
    let oldestNonUrgentAge = 0;
    let anyNonUrgentSlot: FloatingTextItem | null = null;
    let oldestUrgentSlot: FloatingTextItem | null = null;
    let oldestUrgentAge = 0;

    for (let i = 0; i < this.floatingTexts.length; i++) {
      const candidate = this.floatingTexts[i];
      if (!candidate.active) {
        slot = candidate;
        break;
      }
      // Strictly > 0 so fresh slots created in this same frame are never overwritten in a slot-0 storm
      if (!candidate.urgent) {
        if (anyNonUrgentSlot === null) {
          anyNonUrgentSlot = candidate;
        }
        if (candidate.age > oldestNonUrgentAge) {
          oldestNonUrgentAge = candidate.age;
          oldestNonUrgentSlot = candidate;
        }
      } else if (urgent && candidate.age > oldestUrgentAge) {
        oldestUrgentAge = candidate.age;
        oldestUrgentSlot = candidate;
      }
    }

    if (slot === null) {
      if (!urgent) {
        // Non-urgent text must NEVER evict an active urgent milestone callout
        slot = oldestNonUrgentSlot;
        if (slot === null) {
          return null;
        }
      } else {
        slot = oldestNonUrgentSlot ?? anyNonUrgentSlot ?? oldestUrgentSlot;
        if (slot === null) {
          slot = this.floatingTexts[this.urgentOverwriteCursor];
          this.urgentOverwriteCursor = (this.urgentOverwriteCursor + 1) % this.floatingTexts.length;
        }
      }
    }

    this.floatSpawnsThisFrame += 1;
    this.floatSpawnCounter = (this.floatSpawnCounter + 1) % 7;
    const jitter = (this.floatSpawnCounter - 3) * 5.5;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.startX = x + jitter;
    slot.startY = y;
    slot.driftX = jitter * 0.45;
    slot.riseY = 38 + scale * 8;
    slot.baseScale = scale;
    slot.mergeTargetId = null;
    slot.mergeKind = null;
    slot.accumulatedAmount = 0;
    slot.pendingText = label;
    slot.pendingColor = color;
    slot.dirty = true;
    slot.urgent = urgent;
    slot.needsInitialFlush = true;
    slot.texCooldown = 0;
    if (slot.text.visible) {
      slot.text.setVisible(false);
    }

    return slot;
  }

  private updateFloatingTexts(dt: number): void {
    // Pass 0: advance ages, expire finished slots, and tick per-slot merged-damage cooldowns.
    // Deferred newly-spawned slots (needsInitialFlush === true) stay paused until their first flush
    // so they never age invisibly or expire without displaying on screen.
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      if (!item.active) {
        continue;
      }
      if (!item.needsInitialFlush) {
        item.age += dt;
        if (item.age >= item.duration) {
          item.active = false;
          item.mergeTargetId = null;
          item.mergeKind = null;
          item.accumulatedAmount = 0;
          item.pendingText = '';
          item.dirty = false;
          item.urgent = false;
          item.needsInitialFlush = false;
          item.texCooldown = 0;
          item.text.setVisible(false);
          continue;
        }
      }
      if (item.texCooldown > 0) {
        item.texCooldown = Math.max(0, item.texCooldown - dt);
      }
    }

    // Pass 1-3: Global per-frame texImage2D upload budget (MAX_TEXT_UPLOADS_PER_FRAME = 6 total,
    // MAX_NON_URGENT_TEXT_UPLOADS_PER_FRAME = 3 for non-urgent hits/refreshes to halve AoE texImage2D spikes).
    // Priority: (1) urgent newly spawned slots, (2) other newly spawned slots, (3) already-visible merged refreshes.
    // Round-robin via floatFlushCursor guarantees high-index deferred slots never starve under continuous bursts.
    const len = this.floatingTexts.length;
    if (len > 0) {
      let uploadsThisFrame = 0;
      let nonUrgentUploadsThisFrame = 0;
      for (let pass = 0; pass < 3 && uploadsThisFrame < MAX_TEXT_UPLOADS_PER_FRAME; pass++) {
        const start = this.floatFlushCursor % len;
        for (let k = 0; k < len; k++) {
          const idx = (start + k) % len;
          const item = this.floatingTexts[idx];
          if (!item.active || !item.dirty || item.texCooldown > 0) {
            continue;
          }
          if (pass === 0 && (!item.urgent || !item.needsInitialFlush)) {
            continue;
          }
          if (pass === 1 && !item.needsInitialFlush) {
            continue;
          }
          if (!item.urgent && nonUrgentUploadsThisFrame >= MAX_NON_URGENT_TEXT_UPLOADS_PER_FRAME) {
            continue;
          }
          const didUpload = updateTextContentAndColor(item.text, item.pendingText, item.pendingColor);
          item.dirty = false;
          item.needsInitialFlush = false;
          item.texCooldown = item.mergeKind === 'damage' ? DAMAGE_MERGE_TEX_COOLDOWN_SEC : 0;
          if (didUpload) {
            this.floatFlushCursor = (idx + 1) % len;
            uploadsThisFrame += 1;
            if (!item.urgent) {
              nonUrgentUploadsThisFrame += 1;
            }
            if (
              uploadsThisFrame >= MAX_TEXT_UPLOADS_PER_FRAME ||
              (pass === 1 && nonUrgentUploadsThisFrame >= MAX_NON_URGENT_TEXT_UPLOADS_PER_FRAME)
            ) {
              break;
            }
          }
        }
      }
    }

    // Final pass: update transforms & visibility; unflushed newly-spawned slots stay hidden so stale text never flashes
    for (let i = 0; i < this.floatingTexts.length; i++) {
      const item = this.floatingTexts[i];
      if (!item.active) {
        continue;
      }
      if (item.needsInitialFlush) {
        if (item.text.visible) {
          item.text.setVisible(false);
        }
        continue;
      }

      const p = clamp(item.age / item.duration, 0, 1);
      const easeOut = 1 - (1 - p) * (1 - p);
      const popPeak = item.mergeKind === 'damage' ? 0.12 : 0.2;
      const popScale =
        p < 0.16 ? item.baseScale * (1 + popPeak - (p / 0.16) * popPeak) : item.baseScale;
      const alpha = p < 0.62 ? 1 : clamp(1 - (p - 0.62) / 0.38, 0, 1);

      item.text
        .setPosition(item.startX + item.driftX * easeOut, item.startY - item.riseY * easeOut)
        .setScale(popScale)
        .setAlpha(alpha)
        .setVisible(true);
    }
  }
}
