import {
  MAX_ITEM_SLOTS,
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type BattlefieldMutatorId,
  type CanonicalHeroId,
  type EntityId,
  type GamePhase,
  type HeroSilhouette,
  type LaneId,
  type SimEvent,
  type SimWorldView,
  type SkillSlot,
  type StatusEffectKind,
  type TowerTier,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../sim/contracts.ts';
import { HERO_MAP } from '../data/heroes.ts';
import { getItemDefinition } from '../data/items.ts';
import {
  getBattlefieldMapConfig,
  TWIN_ALTAR_SPEC,
} from '../sim/lanes/map.ts';
import {
  isRiftCaller,
  isSpireHexer,
} from '../sim/lanes/units.ts';
import type { UpcomingWaveIntel } from '../sim/lanes/waves.ts';
import {
  AMBUSH_EDGE_BONUS_DAMAGE_RATIO,
  AMBUSH_EDGE_HP_THRESHOLD,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  LIFELINE_BASTION_HP_THRESHOLD,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
  TRIPLE_VOLLEY_CURRENT_HP_RATIO,
  TRIPLE_VOLLEY_HIT_INTERVAL,
  UNYIELDING_MEND_HEAL_HP_RATIO,
  heroHasItemPassive,
  type ItemPassivesHudSnapshot,
} from '../sim/items/passives.ts';
import type { AstralAltarView } from '../sim/core/world.ts';
import type { TowerWorkPreviewKind } from './battlefieldRenderer.ts';
import {
  BEAST_BUFF_DAMAGE_MULT,
  BEAST_BUFF_MAGNITUDE,
} from '../sim/core/beasts.ts';
import { MILESTONE_BADGES, type MatchRecordOutcome } from '../sim/core/persistence.ts';
import {
  DEFAULT_DIFFICULTY,
  getDifficultyConfig,
  parseDifficulty,
  type GameDifficulty,
} from '../sim/core/difficulty.ts';
import {
  DEFAULT_MUTATOR,
  getMutatorConfig,
  parseMutator,
} from '../sim/core/mutator.ts';
import {
  DOCTRINE_PARAMS,
  getDoctrineConfig,
  isBattlefieldDoctrineId,
} from '../sim/core/doctrine.ts';
import {
  formatCompactStat,
  formatMatchDuration,
  type MatchSummaryReport,
} from '../sim/core/matchSummary.ts';
import {
  createLaneAlertTracker,
  evaluateLaneAlertsScratch,
  isPointOutsideViewport,
  recordLaneAlertEvents,
  resetLaneAlertTracker,
  type LaneAlertStatus,
  type LaneAlertTracker,
  type ViewportRect,
} from './laneAlerts.ts';
import {
  createOnboardingGuideState,
  dismissOnboardingGuide,
  evaluateOnboardingCard,
  recordOnboardingAction,
  resetOnboardingGuideState,
  setOnboardingCollapsed,
  updateOnboardingFromWorld,
  type OnboardingActionKind,
  type OnboardingCtaAction,
  type OnboardingGuideState,
  type OnboardingSpotlightKind,
  type OnboardingWorldCue,
} from './onboardingGuide.ts';
import {
  formatHeroItemTooltip,
  formatPercentRatio,
  type ItemTooltipHeroStats,
} from './itemTooltip.ts';

export interface SkillCardSpec {
  slot: SkillSlot;
  name: string;
  manaCost: number;
  manaCosts?: readonly number[];
  fallbackCooldownSec: number;
  unlockLevel?: number;
}

export type SkillCastRejectReason = 'fallen' | 'locked' | 'cc' | 'root' | 'cd' | 'oom';

export interface M0HudCallbacks {
  onCastSkill: (slot: SkillSlot) => void;
  onStartWaveEarly: () => void;
  onRepairTower: (towerId: EntityId) => void;
  onRebuildTower?: (towerId: EntityId) => void;
  onToggleCamp?: () => void;
  onToggleScoreboard?: () => void;
  onTogglePause?: () => void;
  onOpenDoctrineChooser?: () => void;
  onFocusLane?: (lane: LaneId) => void;
  onFocusPoint?: (pos: Vec2, hold?: boolean) => void;
  onLaneLeak?: (lane: LaneId, status: LaneAlertStatus) => void;
  onToggleMute: () => void;
  onRestart: () => void;
  onRetrySameSeed?: () => void;
  onChangeSquad?: () => void;
  onSkillHover?: (slot: SkillSlot | null) => void;
  onHoverTowerWork?: (intent: { readonly towerId: EntityId; readonly kind: TowerWorkPreviewKind } | null) => void;
  onOnboardingComplete?: () => void;
}

export interface M0HudOptions {
  container?: HTMLElement | null;
  skills?: readonly SkillCardSpec[];
  repairCost?: number;
  rebuildCost?: number;
}

const DEFAULT_REPAIR_COST = 60;
const DEFAULT_REBUILD_COST = 180;
const MINIMAP_CSS_W = 164;
const MINIMAP_CSS_H = 224;
const MINIMAP_PAD = 10;
const MINIMAP_PING_TICKS = 72;
export const MINIMAP_LONG_RANGE_THRESHOLD = 550;

export interface MinimapSkillRangePreview {
  readonly range: number;
  readonly colorHex: string;
  readonly aoeRadius?: number;
  readonly targetPos?: Vec2 | null;
}

export interface ItemPassivesLiveStats {
  readonly maxHp?: number;
  readonly abilityPower?: number;
  readonly hasEmberBlessing?: boolean;
}

export interface MinimapProjection {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly mapWidth: number;
  readonly mapHeight: number;
}

export function computeMinimapProjection(
  cssWidth: number,
  cssHeight: number,
  mapWidth: number,
  mapHeight: number,
  pad = MINIMAP_PAD,
): MinimapProjection {
  const safeW = Math.max(1, Number.isFinite(cssWidth) ? cssWidth : MINIMAP_CSS_W);
  const safeH = Math.max(1, Number.isFinite(cssHeight) ? cssHeight : MINIMAP_CSS_H);
  const safeMapW = Math.max(1, Number.isFinite(mapWidth) ? mapWidth : 1200);
  const safeMapH = Math.max(1, Number.isFinite(mapHeight) ? mapHeight : 1800);
  const finitePad = Number.isFinite(pad) ? pad : MINIMAP_PAD;
  const safePad = Math.max(0, Math.min(finitePad, Math.min(safeW, safeH) * 0.4));
  const scale = Math.min((safeW - safePad * 2) / safeMapW, (safeH - safePad * 2) / safeMapH);
  return {
    scale,
    offsetX: (safeW - safeMapW * scale) * 0.5,
    offsetY: (safeH - safeMapH * scale) * 0.5,
    mapWidth: safeMapW,
    mapHeight: safeMapH,
  };
}

export function drawMinimapStaticBackdrop(
  targetCtx: CanvasRenderingContext2D,
  w: number,
  h: number,
  lanes: readonly LaneId[],
  isTwinAltar: boolean,
  scale: number,
  offsetX: number,
  offsetY: number,
): void {
  targetCtx.fillStyle = '#090e20';
  targetCtx.fillRect(0, 0, w, h);

  targetCtx.strokeStyle = 'rgba(56, 80, 138, 0.28)';
  targetCtx.lineWidth = 1;
  targetCtx.beginPath();
  targetCtx.moveTo(w * 0.5, 6);
  targetCtx.lineTo(w * 0.5, h - 6);
  targetCtx.moveTo(6, h * 0.5);
  targetCtx.lineTo(w - 6, h * 0.5);
  targetCtx.stroke();

  if (lanes.length > 1) {
    const mapCfg = getBattlefieldMapConfig(isTwinAltar ? 'twin_altar' : 'three_lane');
    targetCtx.strokeStyle = 'rgba(54, 94, 112, 0.42)';
    targetCtx.lineWidth = 2;
    for (let c = 0; c < mapCfg.woodlandCrossings.length; c++) {
      const path = mapCfg.woodlandCrossings[c];
      targetCtx.beginPath();
      for (let p = 0; p < path.length; p++) {
        const px = offsetX + path[p].x * scale;
        const py = offsetY + path[p].y * scale;
        if (p === 0) targetCtx.moveTo(px, py);
        else targetCtx.lineTo(px, py);
      }
      targetCtx.stroke();
    }
    if (isTwinAltar) {
      const ax = offsetX + TWIN_ALTAR_SPEC.pos.x * scale;
      const ay = offsetY + TWIN_ALTAR_SPEC.pos.y * scale;
      const rx = offsetX + TWIN_ALTAR_SPEC.raiderSpawnPos.x * scale;
      const ry = offsetY + TWIN_ALTAR_SPEC.raiderSpawnPos.y * scale;
      targetCtx.strokeStyle = 'rgba(130, 96, 198, 0.35)';
      targetCtx.lineWidth = 1.5;
      targetCtx.beginPath();
      targetCtx.moveTo(rx, ry);
      targetCtx.lineTo(ax, ay);
      targetCtx.stroke();

      targetCtx.fillStyle = '#9c5cff';
      targetCtx.beginPath();
      targetCtx.arc(rx, ry, 3.6, 0, Math.PI * 2);
      targetCtx.fill();
    }
  }
}

export function minimapCssToWorld(cssX: number, cssY: number, proj: MinimapProjection): Vec2 {
  const safeScale = proj.scale > 1e-6 ? proj.scale : 1;
  const rawX = (cssX - proj.offsetX) / safeScale;
  const rawY = (cssY - proj.offsetY) / safeScale;
  return {
    x: clamp(Number.isFinite(rawX) ? rawX : proj.mapWidth * 0.5, 0, proj.mapWidth),
    y: clamp(Number.isFinite(rawY) ? rawY : proj.mapHeight * 0.5, 0, proj.mapHeight),
  };
}

export type MinimapTacticalZoneKind =
  | 'wayweaver_sanctuary'
  | 'wayweaver_flag'
  | 'duskbell_sanctuary'
  | 'lanternkeeper_sanctuary';

export interface MinimapTacticalZoneStyle {
  readonly kind: MinimapTacticalZoneKind;
  readonly fillRgba: string;
  readonly baseRingRgba: string;
  readonly ringHex: string;
  readonly accentHex: string;
  readonly isUltimate: boolean;
}

const MINIMAP_TACTICAL_ZONE_STYLES: Readonly<Record<string, MinimapTacticalZoneStyle>> = Object.freeze({
  天枢驰援阵: Object.freeze({
    kind: 'wayweaver_sanctuary',
    fillRgba: 'rgba(163, 230, 53, 0.2)',
    baseRingRgba: 'rgba(163, 230, 53, 0.42)',
    ringHex: '#bef264',
    accentHex: '#fde047',
    isUltimate: true,
  }),
  巡路策旗: Object.freeze({
    kind: 'wayweaver_flag',
    fillRgba: 'rgba(163, 230, 53, 0.13)',
    baseRingRgba: 'rgba(163, 230, 53, 0.36)',
    ringHex: '#a3e635',
    accentHex: '#d9f99d',
    isUltimate: false,
  }),
  镇垣结界: Object.freeze({
    kind: 'duskbell_sanctuary',
    fillRgba: 'rgba(45, 212, 191, 0.16)',
    baseRingRgba: 'rgba(45, 212, 191, 0.38)',
    ringHex: '#2dd4bf',
    accentHex: '#99f6e4',
    isUltimate: true,
  }),
  不灭长明: Object.freeze({
    kind: 'lanternkeeper_sanctuary',
    fillRgba: 'rgba(255, 224, 130, 0.18)',
    baseRingRgba: 'rgba(255, 224, 130, 0.4)',
    ringHex: '#ffd966',
    accentHex: '#fff3c4',
    isUltimate: true,
  }),
});

/**
 * Classifies persistent allied tactical sanctuaries & Wayweaver rally flags for minimap projection.
 * Filters out enemy zones, expired zones, and transient hit flashes to keep minimap clutter-free.
 */
export function classifyMinimapTacticalZone(
  zone: Pick<ZoneEffectState, 'team' | 'remainingTicks' | 'radius' | 'label'>,
): MinimapTacticalZoneStyle | null {
  if (
    zone.team !== 'ally' ||
    !Number.isFinite(zone.remainingTicks) ||
    zone.remainingTicks <= 0 ||
    !Number.isFinite(zone.radius) ||
    zone.radius < 80 ||
    !zone.label
  ) {
    return null;
  }
  return Object.prototype.hasOwnProperty.call(MINIMAP_TACTICAL_ZONE_STYLES, zone.label)
    ? MINIMAP_TACTICAL_ZONE_STYLES[zone.label]
    : null;
}
const ALL_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
const LANE_LABELS: Readonly<Record<LaneId, string>> = {
  left: '左翼',
  mid: '中路',
  right: '右翼',
};
const TOWER_TIERS: readonly TowerTier[] = ['outer', 'wall', 'inner'];
const TOWER_TIER_REPAIR_PRIORITY: Readonly<Record<TowerTier, number>> = {
  inner: 3,
  wall: 2,
  outer: 1,
};
const TIER_SHORT_LABELS: Readonly<Record<TowerTier, string>> = {
  outer: '前',
  wall: '墙',
  inner: '内',
};
const TOWER_TIER_ANNOUNCEMENT_NAMES: Readonly<Record<TowerTier, string>> = Object.freeze({
  outer: '前哨塔',
  wall: '城墙塔',
  inner: '内城塔',
});
const TOWER_TITLE_THROTTLE_TICKS = 15;

function formatTowerAnnouncementLabel(
  isMultiLane: boolean,
  lane: LaneId,
  tier: TowerTier,
): string {
  const tierName = TOWER_TIER_ANNOUNCEMENT_NAMES[tier];
  return isMultiLane ? `${LANE_LABELS[lane]}${tierName}` : tierName;
}

const DEFAULT_SKILLS: readonly SkillCardSpec[] = [
  { slot: 'Q', name: '星弧斩', manaCost: 35, fallbackCooldownSec: 4.5 },
  { slot: 'W', name: '烽火护壁', manaCost: 40, fallbackCooldownSec: 8 },
  { slot: 'E', name: '踏星步', manaCost: 35, fallbackCooldownSec: 7 },
  { slot: 'R', name: '炽垣星落', manaCost: 80, fallbackCooldownSec: 18 },
];

const SKILL_SLOTS: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];
const SKILL_REJECT_FLASH_MS = 220;
const SKILL_READY_FLASH_TICKS = Math.round(0.48 * SIM_TICK_RATE);
const SKILL_ULT_READY_FLASH_TICKS = Math.round(0.72 * SIM_TICK_RATE);
const PLAYER_STATUS_MAX_PILLS = 5;
const SHIELD_ACTIVE_EPSILON = 1e-9;

const LIFELINE_HP_THRESHOLD_PCT = formatPercentRatio(LIFELINE_BASTION_HP_THRESHOLD);
const UNYIELDING_HEAL_PCT = formatPercentRatio(UNYIELDING_MEND_HEAL_HP_RATIO);
const EMBER_BLESSING_BONUS_PCT = formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS);
const TRIPLE_VOLLEY_HP_PCT = formatPercentRatio(TRIPLE_VOLLEY_CURRENT_HP_RATIO);
const AMBUSH_HP_THRESHOLD_PCT = formatPercentRatio(AMBUSH_EDGE_HP_THRESHOLD);
const AMBUSH_BONUS_PCT = formatPercentRatio(AMBUSH_EDGE_BONUS_DAMAGE_RATIO);

function isMinimapPriorityEnemy(u: UnitState): boolean {
  if (u.kind !== 'minion' || u.team !== 'enemy') {
    return false;
  }
  return (
    isSpireHexer(u) ||
    isRiftCaller(u) ||
    u.minionArchetype === 'elite' ||
    u.eliteAffix !== undefined ||
    u.minionArchetype === 'siege' ||
    u.minionArchetype === 'bomber'
  );
}

interface PlayerStatusMeta {
  readonly kind: StatusEffectKind;
  readonly label: string;
  readonly title: string;
  readonly toneClass: 'is-debuff-cc' | 'is-debuff' | 'is-buff-gold' | 'is-buff-emerald' | 'is-buff-cyan';
}

const BEAST_BUFF_DMG_PCT = Math.round((BEAST_BUFF_DAMAGE_MULT - 1) * 100);
const BEAST_BUFF_STAT_PCT = Math.round(BEAST_BUFF_MAGNITUDE * 100);

const PLAYER_STATUS_SPECS: readonly PlayerStatusMeta[] = Object.freeze([
  Object.freeze({
    kind: 'stun',
    label: '眩晕',
    title: '眩晕：无法移动、普攻或施放技能',
    toneClass: 'is-debuff-cc',
  }),
  Object.freeze({
    kind: 'silence',
    label: '沉默',
    title: '沉默：无法施放任何技能',
    toneClass: 'is-debuff-cc',
  }),
  Object.freeze({
    kind: 'taunt',
    label: '嘲讽',
    title: '嘲讽：被强制攻击嘲讽源，无法施放技能',
    toneClass: 'is-debuff-cc',
  }),
  Object.freeze({
    kind: 'root',
    label: '禁锢',
    title: '禁锢：无法移动或施放位移技能',
    toneClass: 'is-debuff-cc',
  }),
  Object.freeze({
    kind: 'slow',
    label: '减速',
    title: '减速：移动速度降低',
    toneClass: 'is-debuff',
  }),
  Object.freeze({
    kind: 'burn',
    label: '灼烧',
    title: '灼烧：持续承受魔法灼烧伤害',
    toneClass: 'is-debuff',
  }),
  Object.freeze({
    kind: 'armor_shred',
    label: '破甲',
    title: '破甲：护甲降低，承受更高物理伤害',
    toneClass: 'is-debuff',
  }),
  Object.freeze({
    kind: 'mr_shred',
    label: '蚀抗',
    title: '蚀抗：魔抗降低，承受更高魔法伤害',
    toneClass: 'is-debuff',
  }),
  Object.freeze({
    kind: 'mark',
    label: '印记',
    title: '印记：已被目标锁定标记',
    toneClass: 'is-debuff',
  }),
  Object.freeze({
    kind: 'invulnerable',
    label: '无敌',
    title: '长明无敌：免疫一切伤害',
    toneClass: 'is-buff-gold',
  }),
  Object.freeze({
    kind: 'damage_reduction',
    label: '减伤',
    title: '伤害减免：承受伤害降低',
    toneClass: 'is-buff-cyan',
  }),
  Object.freeze({
    kind: 'beast_buff',
    label: '夜佑',
    title: `星林夜佑：全伤害 +${BEAST_BUFF_DMG_PCT}%、攻速 +${BEAST_BUFF_STAT_PCT}%、移速 +${BEAST_BUFF_STAT_PCT}% 与双回复`,
    toneClass: 'is-buff-emerald',
  }),
  Object.freeze({
    kind: 'attack_speed_buff',
    label: '攻速',
    title: '攻速提升：攻击速度提高',
    toneClass: 'is-buff-gold',
  }),
  Object.freeze({
    kind: 'haste',
    label: '疾行',
    title: '疾行：移动速度提高',
    toneClass: 'is-buff-cyan',
  }),
  Object.freeze({
    kind: 'shield',
    label: '护盾',
    title: '护盾：吸收来袭伤害',
    toneClass: 'is-buff-emerald',
  }),
]);

const PLAYER_STATUS_INDEX_BY_KIND: Readonly<Record<StatusEffectKind, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<StatusEffectKind, number>, {
    stun: 0,
    silence: 1,
    taunt: 2,
    root: 3,
    slow: 4,
    burn: 5,
    armor_shred: 6,
    mr_shred: 7,
    mark: 8,
    invulnerable: 9,
    damage_reduction: 10,
    beast_buff: 11,
    attack_speed_buff: 12,
    haste: 13,
    shield: 14,
  } satisfies Record<StatusEffectKind, number>),
);

/**
 * Aligns 1:1 with `BattleScene.ts` (`blockedByRoot` + Tidebreaker Q2 exemption) and `SimWorld` (`temp_vanguard` E dash).
 */
export function isSkillBlockedByRoot(
  heroId: string | undefined,
  slot: SkillSlot,
  isFreeRecast = false,
): boolean {
  if (heroId === 'ironwall') return slot === 'Q';
  if (heroId === 'windplume') return slot === 'W';
  if (heroId === 'nightswallow') return slot === 'W';
  if (heroId === 'tidebreaker') return slot === 'Q' && !isFreeRecast;
  if (heroId === 'temp_vanguard') return slot === 'E';
  return false;
}

const STYLE_ELEMENT_ID = 'bl-m0-hud-styles';
let activeHudCount = 0;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function toHexColor(colorNum: number, fallback = '#f2b84b'): string {
  if (!Number.isFinite(colorNum) || colorNum < 0) {
    return fallback;
  }
  const hex = Math.floor(colorNum & 0xffffff)
    .toString(16)
    .padStart(6, '0');
  return `#${hex}`;
}

function createHeroSilhouetteSvg(silhouette: HeroSilhouette, accentHex: string): string {
  let shape = '';
  switch (silhouette) {
    case 'shield':
      shape = `<polygon points="24,4 40,12 37,33 24,44 11,33 8,12" fill="${accentHex}" stroke="#fff3d1" stroke-width="2.2"/>`;
      break;
    case 'wing':
      shape = `<polygon points="24,4 44,24 38,40 24,30 10,40 4,24" fill="${accentHex}" stroke="#fff3d1" stroke-width="2.2"/>`;
      break;
    case 'star':
      shape = `<polygon points="24,3 30,18 45,24 30,30 24,45 18,30 3,24 18,18" fill="${accentHex}" stroke="#fff3d1" stroke-width="2"/>`;
      break;
    case 'bow':
      shape = `<path d="M13,8 Q38,24 13,40" fill="none" stroke="${accentHex}" stroke-width="4" stroke-linecap="round"/><line x1="12" y1="24" x2="41" y2="24" stroke="#fff3d1" stroke-width="2.4"/><polygon points="43,24 34,19 36,24 34,29" fill="#fff3d1"/>`;
      break;
    case 'lantern':
      shape = `<polygon points="24,4 39,13 39,35 24,44 9,35 9,13" fill="${accentHex}" stroke="#fff3d1" stroke-width="2.2"/>`;
      break;
    case 'bell':
      shape = `<circle cx="24" cy="9.5" r="2.8" fill="none" stroke="#fff3d1" stroke-width="2"/><path d="M16,16 C16,12 32,12 32,16 L36,33 L12,33 Z" fill="${accentHex}" stroke="#fff3d1" stroke-width="2.2" stroke-linejoin="round"/><line x1="10" y1="35" x2="38" y2="35" stroke="#fff3d1" stroke-width="2.4" stroke-linecap="round"/><circle cx="24" cy="39.5" r="3" fill="#fff3d1"/>`;
      break;
    case 'compass':
      shape = `<circle cx="24" cy="24" r="15.5" fill="none" stroke="${accentHex}" stroke-width="2.4"/><line x1="24" y1="4.5" x2="24" y2="11" stroke="#fff3d1" stroke-width="2.2" stroke-linecap="round"/><line x1="24" y1="37" x2="24" y2="43.5" stroke="#fff3d1" stroke-width="2.2" stroke-linecap="round"/><line x1="4.5" y1="24" x2="11" y2="24" stroke="#fff3d1" stroke-width="2.2" stroke-linecap="round"/><line x1="37" y1="24" x2="43.5" y2="24" stroke="#fff3d1" stroke-width="2.2" stroke-linecap="round"/><polygon points="24,9.5 28.5,24 24,38.5 19.5,24" fill="${accentHex}" stroke="#fff3d1" stroke-width="1.6"/>`;
      break;
    case 'blade':
    default:
      shape = `<polygon points="24,3 39,22 24,45 9,22" fill="${accentHex}" stroke="#fff3d1" stroke-width="2.2"/>`;
      break;
  }
  return `<svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">
    <circle cx="24" cy="24" r="22" fill="rgba(16,24,52,0.9)" stroke="rgba(242,184,75,0.55)" stroke-width="1.4"/>
    ${shape}
    <polygon points="24,15 28,24 24,33 20,24" fill="#fff5d9"/>
  </svg>`;
}

const HUD_CSS = `
.bl-hud-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 20;
  overflow: hidden;
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  color: #f5e8cc;
  user-select: none;
}
.bl-hud-panel {
  pointer-events: auto;
  background: rgba(11, 16, 36, 0.92);
  border: 1px solid rgba(242, 184, 75, 0.45);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(4, 7, 18, 0.62), inset 0 1px 0 rgba(255, 240, 200, 0.1);
}

/* Top-left minimap */
.bl-hud-minimap-wrap {
  position: absolute;
  top: 14px;
  left: 14px;
  padding: 7px 8px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  contain: layout style;
}
.bl-hud-minimap-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  letter-spacing: 0.12em;
  color: #d8be84;
}
.bl-hud-minimap-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f2b84b;
  box-shadow: 0 0 8px rgba(242, 184, 75, 0.85);
}
.bl-hud-minimap-canvas {
  display: block;
  width: ${MINIMAP_CSS_W}px;
  height: ${MINIMAP_CSS_H}px;
  border-radius: 5px;
  border: 1px solid rgba(242, 184, 75, 0.3);
  background: #090e20;
  touch-action: none;
}
.bl-hud-minimap-canvas.is-interactive {
  cursor: crosshair;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.bl-hud-minimap-canvas.is-interactive:hover {
  border-color: rgba(242, 184, 75, 0.68);
}
.bl-hud-minimap-canvas.is-dragging {
  cursor: grabbing;
  border-color: #ffe399;
  box-shadow: 0 0 12px rgba(242, 184, 75, 0.34);
}

/* Top-right status & action bar */
.bl-hud-topright {
  position: absolute;
  top: 14px;
  right: 14px;
  min-width: 274px;
  max-width: 326px;
  padding: 8px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  contain: layout style;
}
.bl-hud-wave-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-hud-wave-label {
  font-size: 15px;
  font-weight: 700;
  color: #f8e9c4;
  letter-spacing: 0.04em;
  white-space: nowrap;
  flex-shrink: 0;
}
.bl-hud-phase-pill {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.55);
  background: rgba(242, 184, 75, 0.14);
  color: #ffd87d;
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.bl-hud-phase-pill.is-wave {
  border-color: rgba(182, 114, 255, 0.65);
  background: rgba(124, 52, 206, 0.28);
  color: #e4c2ff;
}
.bl-hud-phase-pill.is-wave.is-cleanup {
  border-color: rgba(94, 234, 180, 0.72);
  background: linear-gradient(90deg, rgba(18, 72, 62, 0.48), rgba(66, 56, 20, 0.44));
  color: #d8ffea;
  box-shadow: 0 0 10px rgba(84, 224, 172, 0.22);
}
@keyframes bl-prep-urgent-pulse {
  0%, 100% {
    opacity: 0.88;
    transform: scale(1);
  }
  50% {
    opacity: 1;
    transform: scale(1.02);
  }
}
.bl-hud-phase-pill.is-prep-urgent {
  border-color: #ffd479;
  background: rgba(196, 114, 20, 0.3);
  color: #ffe8ad;
  box-shadow: 0 0 0 1px rgba(255, 206, 102, 0.56), 0 0 12px rgba(245, 166, 35, 0.42);
  will-change: opacity, transform;
  animation: bl-prep-urgent-pulse 0.85s ease-in-out infinite;
}
.bl-hud-stats-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(20, 29, 60, 0.65);
  border: 1px solid rgba(130, 154, 214, 0.18);
}
.bl-hud-stat-gold {
  font-weight: 700;
  color: #ffd56b;
}
.bl-hud-stat-kda {
  color: #c2d4f8;
}
.bl-hud-beacon-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bl-hud-beacon-block.is-interactive {
  cursor: pointer;
  padding: 3px 5px;
  margin: -3px -5px;
  border-radius: 6px;
  transition: background 120ms ease, filter 120ms ease;
}
.bl-hud-beacon-block.is-interactive:hover {
  background: rgba(242, 184, 75, 0.12);
  filter: brightness(1.08);
}
.bl-hud-beacon-block.is-interactive:not(.is-under-attack):hover .bl-hud-bar-track {
  border-color: rgba(255, 224, 138, 0.68);
}
.bl-hud-beacon-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: #e4cfa0;
}
.bl-hud-bar-track {
  position: relative;
  width: 100%;
  height: 9px;
  border-radius: 5px;
  background: rgba(7, 11, 26, 0.92);
  border: 1px solid rgba(242, 184, 75, 0.28);
  overflow: hidden;
}
.bl-hud-bar-fill {
  height: 100%;
}
.bl-hud-beacon-fill {
  background: linear-gradient(90deg, #cf8f2a 0%, #f5c356 65%, #fff0b8 100%);
}
.bl-hud-beacon-fill.is-low {
  background: linear-gradient(90deg, #b8681f 0%, #ff9f43 100%);
}
.bl-hud-beacon-block.is-under-attack .bl-hud-beacon-head {
  color: #ff8ea2;
}
.bl-hud-beacon-block.is-under-attack .bl-hud-bar-track {
  border-color: #ff3b5c;
  box-shadow: 0 0 8px rgba(255, 59, 92, 0.56);
}
.bl-hud-beacon-block.is-under-attack .bl-hud-beacon-fill {
  background: linear-gradient(90deg, #ff3b5c 0%, #ff7a59 70%, #ffd29d 100%);
}
.bl-hud-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bl-hud-btn {
  pointer-events: auto;
  cursor: pointer;
  border-radius: 6px;
  border: 1px solid rgba(242, 184, 75, 0.5);
  background: linear-gradient(180deg, rgba(35, 48, 86, 0.92), rgba(18, 26, 52, 0.94));
  color: #f6e4bc;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 9px;
  transition: transform 90ms ease, border-color 120ms ease, background 120ms ease, opacity 120ms ease;
}
.bl-hud-btn:hover:not(:disabled) {
  border-color: #ffd778;
  background: linear-gradient(180deg, rgba(58, 72, 118, 0.95), rgba(28, 38, 74, 0.96));
  transform: translateY(-1px);
}
.bl-hud-btn:active:not(:disabled) {
  transform: translateY(0);
}
.bl-hud-btn:disabled {
  cursor: not-allowed;
  opacity: 0.44;
  border-color: rgba(145, 160, 198, 0.28);
}
.bl-hud-btn.is-primary {
  border-color: rgba(242, 184, 75, 0.82);
  background: linear-gradient(180deg, rgba(168, 118, 36, 0.45), rgba(102, 70, 22, 0.55));
  color: #fff2cc;
}
.bl-hud-btn.is-building {
  border-color: rgba(110, 232, 255, 0.78);
  background: linear-gradient(180deg, rgba(22, 66, 90, 0.88), rgba(13, 38, 56, 0.94));
  color: #c2f7ff;
}
.bl-hud-btn.is-hidden,
.bl-hud-root .is-hidden {
  display: none;
}
.bl-hud-doctrine-row {
  display: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.bl-hud-doctrine-row.is-visible {
  display: flex;
}
.bl-hud-doctrine-pending-btn {
  appearance: none;
  font-family: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(246, 200, 92, 0.9);
  background: linear-gradient(180deg, rgba(176, 122, 34, 0.72), rgba(112, 74, 18, 0.84));
  color: #fff6dc;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
  will-change: opacity, transform;
  animation: bl-breach-glow 1.2s ease-in-out infinite;
}
.bl-hud-doctrine-pending-btn:hover {
  border-color: #ffe8a6;
  filter: brightness(1.12);
}
.bl-hud-doctrine-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--doc-accent, rgba(242, 184, 75, 0.6));
  background: rgba(14, 22, 48, 0.9);
  color: var(--doc-accent, #ffe399);
  font-size: 10.5px;
  font-weight: 800;
  white-space: nowrap;
  cursor: help;
}

/* Bottom-center live equipped item-passive telemetry strip (above hero status plate) */
.bl-hud-item-passives {
  position: absolute;
  left: 50%;
  bottom: 108px;
  transform: translateX(-50%);
  display: none;
  align-items: center;
  justify-content: center;
  gap: 5px;
  max-width: 520px;
  pointer-events: auto;
  z-index: 6;
}
.bl-hud-item-passives.is-visible {
  display: flex;
}
.bl-hud-item-passive-pill {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(154, 182, 232, 0.36);
  background: rgba(11, 18, 40, 0.92);
  color: #c8daf8;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.35;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.42);
  cursor: help;
}
.bl-hud-item-passive-pill.is-hidden {
  display: none;
}
.bl-hud-item-passive-pill.is-ready {
  border-color: rgba(61, 224, 154, 0.72);
  background: rgba(13, 38, 36, 0.94);
  color: #8bf7c7;
}
.bl-hud-item-passive-pill.is-armed {
  border-color: rgba(255, 213, 107, 0.88);
  background: rgba(46, 36, 16, 0.95);
  color: #fff0b3;
  box-shadow: 0 0 10px rgba(255, 213, 107, 0.28);
}
.bl-hud-item-passive-pill.is-cd {
  border-color: rgba(134, 158, 206, 0.32);
  background: rgba(12, 18, 36, 0.88);
  color: #8ea5cf;
}

/* Bottom-center live player buff/debuff status capsule strip (auto-lifts when item-passive strip is visible) */
.bl-hud-player-statuses {
  position: absolute;
  left: 50%;
  bottom: 108px;
  transform: translateX(-50%);
  display: none;
  align-items: center;
  justify-content: center;
  gap: 5px;
  max-width: 520px;
  pointer-events: auto;
  z-index: 7;
  transition: transform 120ms ease;
}
.bl-hud-player-statuses.is-visible {
  display: flex;
}
.bl-hud-player-statuses.has-item-passives {
  transform: translateX(-50%) translateY(-26px);
}
.bl-hud-status-pill {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(154, 182, 232, 0.36);
  background: rgba(11, 18, 40, 0.92);
  color: #dbe8ff;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.35;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.44);
  cursor: help;
}
.bl-hud-status-pill.is-hidden {
  display: none;
}
.bl-hud-status-pill.is-debuff-cc {
  border-color: #ff3b5c;
  background: rgba(68, 12, 28, 0.95);
  color: #ffd8e0;
  box-shadow: 0 0 10px rgba(255, 59, 92, 0.36), 0 3px 10px rgba(0, 0, 0, 0.48);
}
.bl-hud-status-pill.is-debuff {
  border-color: rgba(255, 59, 92, 0.72);
  background: rgba(48, 14, 28, 0.94);
  color: #ffb8c6;
}
.bl-hud-status-pill.is-buff-gold {
  border-color: rgba(242, 184, 75, 0.85);
  background: rgba(48, 36, 14, 0.94);
  color: #ffe8a3;
}
.bl-hud-status-pill.is-buff-emerald {
  border-color: rgba(61, 224, 154, 0.8);
  background: rgba(12, 42, 36, 0.94);
  color: #8bf7c7;
}
.bl-hud-status-pill.is-buff-cyan {
  border-color: rgba(94, 234, 212, 0.8);
  background: rgba(12, 36, 48, 0.94);
  color: #9bf7ee;
}

/* Bottom-center hero status plate */
.bl-hud-hero {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  width: 344px;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  gap: 12px;
  contain: layout style;
}
.bl-hud-hero-badge {
  position: relative;
  width: 52px;
  height: 52px;
  flex: 0 0 52px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.bl-hud-hero-lv {
  position: absolute;
  right: -3px;
  bottom: -3px;
  min-width: 22px;
  height: 20px;
  padding: 0 5px;
  border-radius: 10px;
  background: #141c38;
  border: 1px solid #f2b84b;
  color: #ffe399;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}
.bl-hud-hero-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.bl-hud-hero-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.bl-hud-hero-name {
  font-size: 15px;
  font-weight: 700;
  color: #fff0cc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-hud-hero-respawn {
  font-size: 11px;
  font-weight: 600;
  color: #ffd37a;
}
.bl-hud-xp-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(8, 12, 28, 0.9);
  overflow: hidden;
}
.bl-hud-xp-fill {
  height: 100%;
  background: linear-gradient(90deg, #b88732, #ffe08a);
}
.bl-hud-meter {
  position: relative;
  width: 100%;
  height: 16px;
  border-radius: 5px;
  background: rgba(7, 11, 26, 0.92);
  border: 1px solid rgba(242, 184, 75, 0.25);
  overflow: hidden;
}
.bl-hud-meter-hp {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  background: linear-gradient(90deg, #1f9d78 0%, #3de09a 100%);
}
.bl-hud-meter-shield {
  position: absolute;
  top: 0;
  bottom: 0;
  background: linear-gradient(90deg, #f3cd6d 0%, #fff4cc 100%);
}
.bl-hud-meter-mana {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  background: linear-gradient(90deg, #2768c7 0%, #58b4ff 100%);
}
.bl-hud-meter-text {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  color: #f9f6ee;
  text-shadow: 0 1px 2px rgba(4, 7, 18, 0.95);
}

/* Bottom-right skill cards + key hint */
.bl-hud-skills-wrap {
  position: absolute;
  right: 14px;
  bottom: 14px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  contain: layout style;
}
.bl-hud-skills-row {
  display: flex;
  gap: 8px;
}
.bl-hud-skill-card {
  position: relative;
  pointer-events: auto;
  cursor: pointer;
  width: 78px;
  height: 82px;
  padding: 7px 6px 6px;
  border-radius: 8px;
  background: rgba(11, 16, 36, 0.88);
  border: 1px solid rgba(242, 184, 75, 0.45);
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.58);
  color: #f6e7c4;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: center;
  overflow: hidden;
  transition: transform 90ms ease, border-color 120ms ease, box-shadow 120ms ease;
}
.bl-hud-skill-card.is-ready {
  border-color: rgba(242, 184, 75, 0.82);
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.6), 0 0 12px rgba(242, 184, 75, 0.22);
}
.bl-hud-skill-card.is-ready:hover {
  transform: translateY(-2px);
  border-color: #ffe399;
}
.bl-hud-btn.is-shop-ready {
  border-color: rgba(114, 240, 198, 0.92);
  background: linear-gradient(180deg, rgba(24, 72, 66, 0.96), rgba(16, 46, 52, 0.96));
  color: #dcfff3;
  box-shadow: 0 0 12px rgba(91, 227, 184, 0.32);
}
.bl-hud-skill-card.is-oom {
  border-color: rgba(88, 166, 255, 0.45);
}
.bl-hud-skill-card.is-oom .bl-hud-skill-mana {
  color: #82c6ff;
}
.bl-hud-skill-card.is-cd {
  border-color: rgba(120, 138, 184, 0.35);
}
.bl-hud-skill-card.is-ult {
  border-color: rgba(242, 184, 75, 0.92);
}
@keyframes bl-skill-ready-shimmer {
  0% {
    transform: scale(1.04);
    opacity: 1;
  }
  45% {
    transform: scale(1.015);
    opacity: 0.96;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}
@keyframes bl-skill-ult-ready-shimmer {
  0% {
    transform: scale(1.055);
    opacity: 1;
  }
  45% {
    transform: scale(1.02);
    opacity: 0.97;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}
.bl-hud-skill-card.is-just-ready:not(.is-cc-locked):not(.is-fallen):not(.is-reject-oom):not(.is-reject-cc):not(.is-reject-cd) {
  border-color: #ffe8a3;
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.6), 0 0 0 1.5px rgba(255, 228, 138, 0.85), 0 0 18px rgba(242, 184, 75, 0.66);
  animation: bl-skill-ready-shimmer 480ms ease-out forwards;
}
.bl-hud-skill-card.is-ult.is-just-ready:not(.is-cc-locked):not(.is-fallen):not(.is-reject-oom):not(.is-reject-cc):not(.is-reject-cd) {
  border-color: #fff3c4;
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.62), 0 0 0 2px rgba(255, 232, 148, 0.92), 0 0 24px rgba(242, 184, 75, 0.82), 0 0 10px rgba(126, 252, 232, 0.32);
  animation: bl-skill-ult-ready-shimmer 720ms ease-out forwards;
}
.bl-hud-skill-card.is-just-unlocked {
  border-color: #8bf7d0;
  box-shadow: 0 0 0 2px rgba(91, 227, 184, 0.85), 0 0 22px rgba(242, 184, 75, 0.72);
}
.bl-hud-skill-card.is-free-recast {
  border-color: #5eead4;
  box-shadow: 0 0 0 1.5px rgba(94, 234, 212, 0.72), 0 0 16px rgba(62, 209, 214, 0.42);
}
.bl-hud-skill-card.is-free-recast .bl-hud-skill-mana {
  color: #7efce8;
  font-weight: 800;
}
.bl-hud-skill-card.is-cc-locked {
  border-color: rgba(255, 59, 92, 0.84);
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.62), 0 0 10px rgba(255, 59, 92, 0.24);
  cursor: not-allowed;
}
.bl-hud-skill-card.is-cc-locked.is-cc-root {
  border-color: rgba(245, 166, 35, 0.84);
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.62), 0 0 10px rgba(245, 166, 35, 0.22);
}
.bl-hud-skill-card.is-fallen {
  border-color: rgba(114, 126, 156, 0.34);
  background: rgba(10, 14, 26, 0.78);
  box-shadow: none;
  filter: saturate(0.22) brightness(0.72);
  opacity: 0.76;
  cursor: not-allowed;
}
@keyframes bl-skill-reject-shake {
  0%, 100% {
    transform: translateX(0);
  }
  22% {
    transform: translateX(-3px);
  }
  50% {
    transform: translateX(3px);
  }
  76% {
    transform: translateX(-2px);
  }
}
.bl-hud-skill-card.is-reject-oom {
  border-color: #6ecbff;
  box-shadow: 0 0 0 1.5px rgba(96, 198, 255, 0.82), 0 0 14px rgba(88, 180, 255, 0.48);
  animation: bl-skill-reject-shake 220ms ease-out;
}
.bl-hud-skill-card.is-reject-cc {
  border-color: #ff5b73;
  box-shadow: 0 0 0 1.5px rgba(255, 89, 114, 0.82), 0 0 14px rgba(255, 128, 72, 0.44);
  animation: bl-skill-reject-shake 220ms ease-out;
}
.bl-hud-skill-card.is-cc-root.is-reject-cc {
  border-color: #ffba49;
  box-shadow: 0 0 0 1.5px rgba(245, 166, 35, 0.86), 0 0 14px rgba(245, 166, 35, 0.42);
}
.bl-hud-skill-card.is-fallen.is-reject-cc {
  filter: saturate(0.72) brightness(0.9);
  opacity: 0.92;
}
.bl-hud-skill-card.is-reject-cd,
.bl-hud-skill-card.is-cc-locked.is-cc-root.is-reject-cd {
  border-color: rgba(178, 194, 224, 0.78);
  box-shadow: 0 0 0 1px rgba(178, 194, 224, 0.54), 0 0 10px rgba(146, 164, 202, 0.28);
  animation: bl-skill-reject-shake 220ms ease-out;
}
.bl-hud-skill-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  z-index: 2;
}
.bl-hud-skill-key {
  font-size: 12px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(242, 184, 75, 0.2);
  border: 1px solid rgba(242, 184, 75, 0.52);
  color: #ffe299;
}
.bl-hud-skill-mana {
  font-size: 11px;
  font-weight: 600;
  color: #7cc0ff;
}
.bl-hud-skill-name {
  z-index: 2;
  font-size: 12px;
  font-weight: 700;
  text-align: center;
  color: #f9edd0;
  line-height: 1.2;
}
.bl-hud-skill-cd-mask {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 100%;
  transform-origin: bottom center;
  transform: scaleY(0);
  will-change: transform;
  background: rgba(6, 10, 24, 0.78);
  border-top: 1px solid rgba(242, 184, 75, 0.5);
  z-index: 3;
  pointer-events: none;
}
.bl-hud-skill-cd-text {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: none;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  font-weight: 800;
  color: #fff3d1;
  text-shadow: 0 2px 6px rgba(4, 7, 18, 0.95);
  pointer-events: none;
}
.bl-hud-skill-card.is-cd .bl-hud-skill-cd-text {
  display: flex;
}
.bl-hud-skill-card.is-cc-overlay .bl-hud-skill-cd-mask {
  background: linear-gradient(180deg, rgba(84, 14, 34, 0.84), rgba(44, 10, 22, 0.88));
  border-top-color: rgba(255, 59, 92, 0.84);
}
.bl-hud-skill-card.is-cc-overlay.is-cc-root .bl-hud-skill-cd-mask {
  background: linear-gradient(180deg, rgba(76, 38, 10, 0.84), rgba(42, 20, 8, 0.88));
  border-top-color: rgba(245, 166, 35, 0.84);
}
.bl-hud-skill-card.is-cc-overlay .bl-hud-skill-cd-text {
  display: flex;
  font-size: 15px;
  letter-spacing: 0.04em;
  color: #ffd6de;
  text-shadow: 0 2px 8px rgba(32, 4, 12, 0.96);
}
.bl-hud-skill-card.is-cc-overlay.is-cc-root .bl-hud-skill-cd-text {
  color: #ffe3a8;
  text-shadow: 0 2px 8px rgba(32, 14, 4, 0.96);
}
.bl-hud-keyhint {
  pointer-events: none;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(11, 16, 36, 0.74);
  border: 1px solid rgba(242, 184, 75, 0.26);
  font-size: 10.5px;
  color: #b7c8eb;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

/* Center phase announcement banner */
.bl-hud-banner {
  position: absolute;
  top: 14px;
  left: 50%;
  transform: translate(-50%, -10px);
  pointer-events: none;
  z-index: 27;
  padding: 7px 22px;
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(11, 16, 36, 0.2), rgba(14, 22, 50, 0.92) 20%, rgba(14, 22, 50, 0.92) 80%, rgba(11, 16, 36, 0.2));
  border: 1px solid rgba(242, 184, 75, 0.55);
  box-shadow: 0 10px 30px rgba(4, 7, 18, 0.65);
  text-align: center;
  opacity: 0;
  contain: layout style;
  will-change: opacity, transform;
  transition: opacity 260ms ease, transform 260ms ease;
}
.bl-hud-root.has-breach-strip .bl-hud-banner {
  top: 56px;
}
.bl-hud-root.has-top-edge-alert .bl-hud-banner {
  top: 62px;
}
.bl-hud-root.has-boss-bar .bl-hud-banner {
  top: 74px;
}
.bl-hud-root.has-breach-strip.has-top-edge-alert .bl-hud-banner {
  top: 102px;
}
.bl-hud-root.has-breach-strip.has-boss-bar .bl-hud-banner {
  top: 116px;
}
.bl-hud-root.has-boss-bar.has-top-edge-alert .bl-hud-banner {
  top: 122px;
}
.bl-hud-root.has-breach-strip.has-boss-bar.has-top-edge-alert .bl-hud-banner {
  top: 162px;
}
.bl-hud-root.has-prep-intel .bl-hud-banner {
  top: 48px;
  padding: 4px 18px;
}
.bl-hud-root.has-prep-intel .bl-hud-banner-title {
  font-size: 16px;
}
.bl-hud-root.has-prep-intel .bl-hud-banner-sub {
  margin-top: 1px;
  font-size: 11px;
}
.bl-hud-root.has-breach-strip.has-prep-intel .bl-hud-banner {
  top: 90px;
}
.bl-hud-root.has-prep-intel.has-top-edge-alert .bl-hud-banner {
  top: 104px;
}
.bl-hud-root.has-breach-strip.has-prep-intel.has-top-edge-alert .bl-hud-banner {
  top: 146px;
}

/* Top-center compact upcoming-wave tactical intel strip (prep phase only, auto-hides on wave start) */
.bl-hud-prep-intel {
  position: absolute;
  top: 14px;
  left: 206px;
  right: 340px;
  width: fit-content;
  max-width: calc(100% - 546px);
  margin: 0 auto;
  z-index: 24;
  pointer-events: auto;
  display: none;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.56);
  background: linear-gradient(180deg, rgba(14, 22, 50, 0.95), rgba(9, 14, 34, 0.96));
  box-shadow: 0 8px 24px rgba(4, 7, 18, 0.68), inset 0 1px 0 rgba(255, 238, 196, 0.14);
  white-space: nowrap;
  overflow: hidden;
  contain: layout style;
  transition: border-color 140ms ease;
}
.bl-hud-prep-intel.is-visible {
  display: flex;
}
.bl-hud-prep-intel.is-boss-wave {
  border-color: rgba(255, 59, 92, 0.74);
  box-shadow: 0 0 18px rgba(255, 59, 92, 0.24), 0 8px 24px rgba(4, 7, 18, 0.72), inset 0 1px 0 rgba(255, 224, 232, 0.14);
}
.bl-hud-root.has-breach-strip .bl-hud-prep-intel {
  top: 56px;
}
.bl-hud-prep-title {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: #e9d198;
  flex: 0 0 auto;
}
.bl-hud-prep-lane-btn,
.bl-hud-prep-pill {
  appearance: none;
  font-family: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.35;
  white-space: nowrap;
  flex: 0 0 auto;
  transition: transform 90ms ease, filter 120ms ease, border-color 120ms ease;
}
.bl-hud-prep-lane-btn:hover,
.bl-hud-prep-pill:hover {
  transform: translateY(-1px);
  filter: brightness(1.12);
}
.bl-hud-prep-lane-btn {
  border: 1px solid rgba(242, 184, 75, 0.78);
  background: linear-gradient(180deg, rgba(168, 118, 36, 0.42), rgba(96, 66, 20, 0.5));
  color: #fff2cc;
}
.bl-hud-prep-pill.is-boss {
  border: 1px solid rgba(224, 134, 255, 0.8);
  background: linear-gradient(90deg, rgba(114, 34, 170, 0.64), rgba(168, 112, 34, 0.5));
  color: #ffe8ff;
}
.bl-hud-prep-pill.is-beast {
  border: 1px solid rgba(98, 230, 197, 0.76);
  background: rgba(18, 74, 70, 0.74);
  color: #befff1;
}
.bl-hud-prep-pill.is-altar {
  border: 1px solid rgba(118, 224, 238, 0.76);
  background: linear-gradient(90deg, rgba(74, 56, 20, 0.78), rgba(20, 68, 86, 0.78));
  color: #dcf9ff;
}
.bl-hud-prep-sep {
  width: 1px;
  height: 13px;
  background: rgba(242, 184, 75, 0.28);
  flex: 0 0 auto;
}
.bl-hud-prep-threats {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
}
.bl-hud-prep-threat {
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.35;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid rgba(138, 164, 224, 0.36);
  background: rgba(20, 31, 66, 0.85);
  color: #cde0ff;
  flex: 0 0 auto;
  cursor: help;
}
.bl-hud-prep-threat.is-warn {
  border-color: rgba(246, 190, 82, 0.62);
  background: rgba(132, 82, 18, 0.36);
  color: #ffdf94;
}
.bl-hud-prep-pill.is-hidden,
.bl-hud-prep-threat.is-hidden,
.bl-hud-prep-sep.is-hidden {
  display: none;
}
@media (max-width: 1180px) {
  .bl-hud-prep-intel {
    gap: 4px;
    padding: 4px 8px;
  }
  .bl-hud-prep-title,
  .bl-hud-prep-lane-btn,
  .bl-hud-prep-pill {
    font-size: 10.5px;
    padding: 2px 6px;
  }
  .bl-hud-prep-title {
    padding: 0;
  }
}

/* Top-center milestone Boss HP bar (clickable to focus Boss lane) */
.bl-hud-bossbar {
  position: absolute;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  width: 392px;
  max-width: calc(100vw - 570px);
  z-index: 24;
  padding: 7px 12px 8px;
  display: none;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  border-color: rgba(214, 114, 255, 0.72);
  background: linear-gradient(180deg, rgba(28, 12, 48, 0.92), rgba(14, 10, 32, 0.94));
  box-shadow: 0 0 18px rgba(186, 72, 255, 0.34), 0 8px 24px rgba(4, 7, 18, 0.72);
  transition: border-color 140ms ease;
  contain: layout style;
}
.bl-hud-bossbar.is-visible {
  display: flex;
}
.bl-hud-bossbar:hover {
  border-color: #f4a4ff;
}
.bl-hud-bossbar.is-shielded {
  border-color: rgba(255, 224, 125, 0.94);
  box-shadow: 0 0 18px rgba(242, 184, 75, 0.34), 0 8px 24px rgba(4, 7, 18, 0.72);
}
.bl-hud-root.has-breach-strip .bl-hud-bossbar {
  top: 54px;
}
.bl-hud-bossbar-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.bl-hud-bossbar-name {
  font-size: 13px;
  font-weight: 800;
  color: #ffe2f8;
  letter-spacing: 0.04em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-hud-bossbar-meta {
  font-size: 11px;
  font-weight: 700;
  color: #f3c66c;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bl-hud-bossbar-track {
  position: relative;
  width: 100%;
  height: 12px;
  border-radius: 6px;
  background: rgba(8, 6, 20, 0.94);
  border: 1px solid rgba(220, 128, 255, 0.45);
  overflow: hidden;
}
.bl-hud-bossbar-hp {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  background: linear-gradient(90deg, #9824c8 0%, #df4fff 58%, #ff6b9f 100%);
}
.bl-hud-bossbar-shield {
  position: absolute;
  top: 0;
  bottom: 0;
  background: linear-gradient(90deg, #f3cd6d 0%, #fff4cc 100%);
}
.bl-hud-banner.is-visible {
  opacity: 1;
  transform: translate(-50%, 0);
}
.bl-hud-banner.is-danger {
  background: linear-gradient(90deg, rgba(42, 8, 20, 0.25), rgba(58, 12, 28, 0.95) 18%, rgba(58, 12, 28, 0.95) 82%, rgba(42, 8, 20, 0.25));
  border-color: rgba(255, 59, 92, 0.92);
  box-shadow: 0 0 22px rgba(255, 59, 92, 0.42), 0 10px 30px rgba(4, 7, 18, 0.72);
}
.bl-hud-banner-title {
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0.1em;
  color: #ffe399;
  text-shadow: 0 2px 10px rgba(242, 184, 75, 0.32);
}
.bl-hud-banner.is-danger .bl-hud-banner-title {
  color: #ffd6de;
  text-shadow: 0 2px 12px rgba(255, 59, 92, 0.58);
}
.bl-hud-banner-sub {
  margin-top: 2px;
  font-size: 12px;
  color: #c2d4f8;
  letter-spacing: 0.06em;
}
.bl-hud-banner.is-danger .bl-hud-banner-sub {
  color: #ffbecb;
}

/* Persistent top-center tower breach & lane leak alert strip (always 1 row so Boss HP bar never overlaps) */
.bl-hud-breach-strip {
  position: absolute;
  top: 14px;
  left: 212px;
  right: 344px;
  z-index: 23;
  display: none;
  flex-wrap: nowrap;
  justify-content: center;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  contain: layout style;
}
.bl-hud-breach-strip.is-compact {
  gap: 5px;
}
.bl-hud-breach-strip.is-visible {
  display: flex;
}
.bl-hud-breach-chip {
  pointer-events: auto;
  cursor: pointer;
  display: none;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(34, 24, 12, 0.92);
  border: 1.5px solid rgba(246, 194, 78, 0.88);
  color: #ffe08a;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  white-space: nowrap;
  flex: 0 1 auto;
  min-width: 0;
  box-shadow: 0 6px 18px rgba(4, 7, 18, 0.68);
  transition: transform 90ms ease;
}
.bl-hud-breach-strip.is-compact .bl-hud-breach-chip {
  padding: 5px 8px;
  gap: 5px;
  font-size: 11px;
  letter-spacing: 0.01em;
}
.bl-hud-breach-strip.is-compact .bl-hud-breach-sub {
  font-size: 10px;
}
.bl-hud-breach-chip:hover {
  transform: translateY(-1px);
  filter: brightness(1.12);
}
.bl-hud-breach-chip.is-visible {
  display: inline-flex;
}
.bl-hud-breach-chip.is-rebuilding {
  background: rgba(12, 34, 52, 0.92);
  border-color: rgba(110, 234, 255, 0.86);
  color: #b8f5ff;
  box-shadow: 0 0 12px rgba(90, 224, 255, 0.28), 0 6px 18px rgba(4, 7, 18, 0.68);
}
.bl-hud-breach-chip.is-leaking {
  background: linear-gradient(180deg, rgba(78, 12, 30, 0.96), rgba(46, 8, 20, 0.96));
  border-color: #ff3b5c;
  color: #ffe2e8;
  box-shadow: 0 0 18px rgba(255, 59, 92, 0.62), 0 6px 20px rgba(4, 7, 18, 0.78);
  will-change: opacity, transform;
  animation: bl-breach-glow 0.92s ease-in-out infinite;
}
@keyframes bl-breach-glow {
  0%, 100% {
    opacity: 0.92;
    transform: scale(1);
  }
  50% {
    opacity: 1;
    transform: scale(1.025);
  }
}
.bl-hud-breach-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 7px;
  background: #f6c24e;
  box-shadow: 0 0 8px rgba(246, 194, 78, 0.85);
}
.bl-hud-breach-chip.is-rebuilding .bl-hud-breach-dot {
  background: #70eeff;
  box-shadow: 0 0 8px rgba(112, 238, 255, 0.85);
}
.bl-hud-breach-chip.is-leaking .bl-hud-breach-dot {
  background: #ff3b5c;
  box-shadow: 0 0 10px rgba(255, 59, 92, 0.98);
}
.bl-hud-breach-main {
  font-weight: 800;
  white-space: nowrap;
}
.bl-hud-breach-sub {
  font-size: 11px;
  font-weight: 600;
  opacity: 0.92;
  white-space: nowrap;
  padding-left: 6px;
  border-left: 1px solid rgba(255, 232, 188, 0.28);
}
.bl-hud-breach-chip.is-leaking .bl-hud-breach-sub {
  color: #ffb8c6;
  border-left-color: rgba(255, 118, 144, 0.48);
}

/* Victory / Defeat post-match settlement modal (720p zero-overflow command report) */
.bl-hud-modal-backdrop {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: rgba(5, 9, 22, 0.86);
  pointer-events: auto;
  z-index: 30;
}
.bl-hud-modal-backdrop.is-open {
  display: flex;
}
.bl-hud-modal {
  width: 880px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 28px);
  overflow-y: auto;
  padding: 12px 18px 11px;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-color: rgba(246, 200, 92, 0.65);
  background:
    radial-gradient(ellipse at 50% 0%, rgba(246, 198, 92, 0.14) 0%, rgba(12, 18, 40, 0) 54%),
    linear-gradient(180deg, rgba(16, 23, 49, 0.97), rgba(9, 14, 32, 0.98));
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 236, 178, 0.22);
}
.bl-hud-modal.is-defeat {
  border-color: rgba(240, 96, 122, 0.65);
  background:
    radial-gradient(ellipse at 50% 0%, rgba(235, 86, 114, 0.15) 0%, rgba(12, 18, 40, 0) 54%),
    linear-gradient(180deg, rgba(19, 20, 44, 0.97), rgba(10, 13, 30, 0.98));
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 168, 186, 0.18);
}
.bl-hud-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 5px;
  border-bottom: 1px solid rgba(132, 158, 214, 0.22);
}
.bl-hud-modal-head-left {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bl-hud-modal-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.bl-hud-modal-diff-badge {
  font-size: 11.5px;
  font-weight: 800;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(246, 200, 92, 0.65);
  background: rgba(242, 184, 75, 0.16);
  color: #ffe399;
  letter-spacing: 0.03em;
  white-space: nowrap;
}
.bl-hud-modal-diff-badge.is-easy {
  border-color: rgba(61, 224, 154, 0.72);
  background: rgba(61, 224, 154, 0.18);
  color: #8bf7c7;
}
.bl-hud-modal-diff-badge.is-hard {
  border-color: rgba(255, 92, 120, 0.78);
  background: rgba(255, 88, 118, 0.22);
  color: #ff9eb0;
}
.bl-hud-modal-title {
  font-size: 24px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #ffe28a;
  line-height: 1.15;
}
.bl-hud-modal-title.is-defeat {
  color: #ff98ab;
}
.bl-hud-modal-sub {
  font-size: 12.5px;
  color: #c5d6f4;
  line-height: 1.35;
}
.bl-hud-modal-doctrines {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 0;
}
.bl-hud-modal-doctrines.is-hidden {
  display: none;
}
.bl-hud-modal-doctrine-pill {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 17px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--doc-accent, rgba(242, 184, 75, 0.62));
  background: rgba(14, 22, 48, 0.9);
  color: var(--doc-accent, #ffe399);
  font-size: 10px;
  font-weight: 800;
  line-height: 1;
  white-space: nowrap;
  cursor: help;
}
.bl-hud-modal-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(76px, auto));
  gap: 7px;
  flex-shrink: 0;
}
.bl-hud-modal-cell {
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(19, 28, 58, 0.84);
  border: 1px solid rgba(242, 184, 75, 0.24);
  display: flex;
  flex-direction: column;
  gap: 1px;
  text-align: center;
}
.bl-hud-modal-cell-label {
  font-size: 11px;
  color: #9cb2df;
}
.bl-hud-modal-cell-val {
  font-size: 14px;
  font-weight: 800;
  color: #fff0c7;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-hud-modal-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 800;
  color: #e4eeff;
  letter-spacing: 0.03em;
}
.bl-hud-modal-defense {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(14, 21, 46, 0.88);
  border: 1px solid rgba(132, 158, 214, 0.26);
}
.bl-hud-modal-lanes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.bl-hud-modal-lane-chip {
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid rgba(61, 224, 154, 0.42);
  background: rgba(16, 44, 42, 0.45);
  color: #d6f7e8;
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
.bl-hud-modal-lane-chip.is-warn {
  border-color: rgba(242, 184, 75, 0.56);
  background: rgba(58, 42, 16, 0.48);
  color: #ffefc4;
}
.bl-hud-modal-lane-chip.is-breached {
  border-color: rgba(255, 88, 118, 0.68);
  background: rgba(66, 18, 32, 0.56);
  color: #ffd0d9;
}
.bl-hud-lane-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.bl-hud-lane-card-name {
  font-size: 12.5px;
  font-weight: 800;
  color: #eef5ff;
}
.bl-hud-lane-card-defender {
  font-size: 11px;
  font-weight: 600;
  color: #a9c0e8;
  margin-left: 4px;
}
.bl-hud-lane-card-badge {
  font-size: 11px;
  font-weight: 800;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(61, 224, 154, 0.18);
  border: 1px solid rgba(61, 224, 154, 0.5);
  color: #8bf7c7;
  white-space: nowrap;
}
.bl-hud-modal-lane-chip.is-warn .bl-hud-lane-card-badge {
  background: rgba(242, 184, 75, 0.18);
  border-color: rgba(242, 184, 75, 0.58);
  color: #ffe299;
}
.bl-hud-modal-lane-chip.is-breached .bl-hud-lane-card-badge {
  background: rgba(255, 84, 112, 0.22);
  border-color: rgba(255, 88, 118, 0.65);
  color: #ff9eb0;
}
.bl-hud-lane-tiers {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.bl-hud-wave-timeline {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 5px;
  border-top: 1px solid rgba(132, 158, 214, 0.22);
}
.bl-hud-wave-timeline.is-hidden {
  display: none;
}
.bl-hud-wave-timeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 16px;
}
.bl-hud-wave-timeline-title {
  font-size: 11px;
  font-weight: 800;
  color: #d6e4ff;
  letter-spacing: 0.03em;
  white-space: nowrap;
  flex-shrink: 0;
}
.bl-hud-wave-timeline-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.bl-hud-wave-timeline-peak {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  height: 15px;
  border-radius: 999px;
  border: 1px solid rgba(255, 84, 114, 0.72);
  background: rgba(132, 20, 44, 0.65);
  color: #ffb8c6;
  font-size: 10px;
  font-weight: 800;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bl-hud-wave-timeline-peak.is-amber {
  border-color: rgba(242, 184, 75, 0.72);
  background: rgba(96, 66, 16, 0.65);
  color: #ffe59e;
}
.bl-hud-wave-timeline-peak.is-hidden {
  display: none;
}
.bl-hud-wave-timeline-legend {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 10.5px;
  color: #9cb4e0;
  white-space: nowrap;
}
.bl-hud-wave-timeline-legend.is-hidden {
  display: none;
}
.bl-hud-wave-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.bl-hud-wave-legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
}
.bl-hud-wave-legend-dot.is-clean {
  background: #3de09a;
}
.bl-hud-wave-legend-dot.is-tower-loss {
  background: #f2b84b;
}
.bl-hud-wave-legend-dot.is-beacon-hit {
  background: #ff4b6e;
}
.bl-hud-wave-legend-mark {
  font-size: 10px;
  line-height: 1;
}
.bl-hud-wave-legend-mark.is-boss {
  color: #e4b4ff;
}
.bl-hud-wave-legend-mark.is-beast {
  color: #62e6c5;
}
.bl-hud-wave-timeline-readout {
  display: none;
  font-size: 11px;
  font-weight: 700;
  color: #ffe7a8;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.bl-hud-wave-timeline-readout.is-visible {
  display: block;
}
.bl-hud-wave-timeline-grid {
  display: grid;
  grid-template-columns: repeat(20, minmax(0, 1fr));
  gap: 3px;
}
.bl-hud-wave-pip {
  position: relative;
  appearance: none;
  pointer-events: auto;
  cursor: default;
  height: 20px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid rgba(110, 132, 184, 0.24);
  background: rgba(20, 28, 54, 0.62);
  color: #6c80ab;
  font-family: inherit;
  font-size: 10px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  transition: transform 110ms ease, border-color 110ms ease, box-shadow 110ms ease;
}
.bl-hud-wave-pip:hover,
.bl-hud-wave-pip:focus-visible {
  transform: translateY(-1px);
  outline: none;
  border-color: #ffe394;
  box-shadow: 0 0 0 1px rgba(255, 227, 148, 0.45);
  z-index: 1;
}
.bl-hud-wave-pip.is-clean {
  background: rgba(20, 68, 56, 0.68);
  border-color: rgba(61, 224, 154, 0.54);
  color: #a6f8d4;
}
.bl-hud-wave-pip.is-tower_loss {
  background: rgba(84, 58, 16, 0.72);
  border-color: rgba(242, 184, 75, 0.72);
  color: #ffe5a3;
}
.bl-hud-wave-pip.is-beacon_hit {
  background: rgba(110, 22, 44, 0.76);
  border-color: rgba(255, 84, 114, 0.78);
  color: #ffc4d0;
}
.bl-hud-wave-pip.is-fatal {
  background: rgba(164, 22, 50, 0.92);
  border-color: #ff3b5c;
  color: #fff2f5;
  box-shadow: 0 0 0 1px rgba(255, 59, 92, 0.5);
}
.bl-hud-wave-pip.is-boss {
  border-top-width: 2px;
  border-top-color: #d896ff;
}
.bl-hud-wave-pip.is-boss.is-crown {
  border-top-color: #ffe28a;
}
.bl-hud-wave-pip.is-beast {
  border-bottom-width: 2px;
  border-bottom-color: #62e6c5;
}
.bl-hud-wave-pip-mark {
  position: absolute;
  top: 1px;
  right: 2px;
  font-size: 7px;
  line-height: 1;
  pointer-events: none;
}
.bl-hud-wave-pip-mark.is-boss {
  color: #e9c2ff;
}
.bl-hud-wave-pip.is-crown .bl-hud-wave-pip-mark.is-boss {
  color: #ffe58f;
}
.bl-hud-wave-pip-mark.is-beast {
  top: auto;
  bottom: 1px;
  color: #7bf0d3;
}
.bl-hud-wave-pip.is-peak-danger {
  box-shadow: 0 0 0 1.5px rgba(242, 184, 75, 0.88), 0 0 7px rgba(242, 184, 75, 0.3);
  z-index: 1;
}
.bl-hud-wave-pip.is-peak-danger.is-beacon_hit,
.bl-hud-wave-pip.is-peak-danger.is-fatal {
  box-shadow: 0 0 0 1.5px rgba(255, 75, 108, 0.92), 0 0 8px rgba(255, 59, 92, 0.42);
}
.bl-hud-wave-pip-mark.is-peak {
  left: 2px;
  right: auto;
  top: 1px;
  font-size: 6.5px;
  color: #ffe08a;
}
.bl-hud-wave-pip.is-beacon_hit .bl-hud-wave-pip-mark.is-peak,
.bl-hud-wave-pip.is-fatal .bl-hud-wave-pip-mark.is-peak {
  color: #ff859d;
}
.bl-hud-lane-tier {
  padding: 3px 5px;
  border-radius: 4px;
  background: rgba(11, 17, 36, 0.72);
  border: 1px solid rgba(132, 158, 214, 0.22);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bl-hud-lane-tier.is-lost {
  border-color: rgba(255, 92, 120, 0.42);
  background: rgba(54, 15, 28, 0.62);
}
.bl-hud-lane-tier.is-lv2 {
  border-color: rgba(242, 198, 102, 0.52);
  background: rgba(28, 30, 52, 0.78);
}
.bl-hud-lane-tier.is-lv2 .bl-hud-lane-tier-lbl {
  color: #ffe399;
  font-weight: 700;
}
.bl-hud-lane-tier.is-lv3 {
  border-color: rgba(255, 232, 163, 0.72);
  background: rgba(40, 36, 56, 0.84);
}
.bl-hud-lane-tier.is-lv3 .bl-hud-lane-tier-lbl {
  color: #fff3c4;
  font-weight: 800;
}
.bl-hud-lane-tier-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  line-height: 1.2;
}
.bl-hud-lane-tier-lbl {
  color: #9cb4e0;
}
.bl-hud-lane-tier-val {
  font-weight: 800;
  color: #9bf6cc;
}
.bl-hud-lane-tier.is-mid .bl-hud-lane-tier-val {
  color: #ffe08a;
}
.bl-hud-lane-tier.is-lost .bl-hud-lane-tier-val {
  color: #ff99ac;
}
.bl-hud-lane-tier-bar {
  height: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
}
.bl-hud-lane-tier-fill {
  height: 100%;
  background: #42e39c;
  border-radius: 999px;
}
.bl-hud-lane-tier.is-mid .bl-hud-lane-tier-fill {
  background: #f4be55;
}
.bl-hud-lane-tier.is-lost .bl-hud-lane-tier-fill {
  background: #ff5874;
}
.bl-hud-lane-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #adc2e6;
}
.bl-hud-lane-card-beacon.is-hit {
  color: #ff8ea2;
  font-weight: 800;
}
.bl-hud-modal-meta {
  font-size: 11.5px;
  font-weight: 600;
  color: #bdd0f2;
  font-variant-numeric: tabular-nums;
}
.bl-hud-modal-body {
  display: grid;
  grid-template-columns: 1.32fr 1fr;
  gap: 10px;
  align-items: stretch;
}
.bl-hud-modal-panel-box {
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(14, 21, 46, 0.88);
  border: 1px solid rgba(132, 158, 214, 0.26);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.bl-hud-hero-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  font-weight: 600;
  color: #a9c0e8;
}
.bl-hud-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.bl-hud-legend-swatch {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}
.bl-hud-legend-swatch.is-dmg { background: #f6c453; }
.bl-hud-legend-swatch.is-taken { background: #64b8ff; }
.bl-hud-legend-swatch.is-heal { background: #4be6a1; }
.bl-hud-hero-rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bl-hud-hero-row {
  padding: 4px 8px;
  border-radius: 7px;
  background: rgba(20, 30, 62, 0.78);
  border: 1px solid rgba(132, 158, 214, 0.22);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bl-hud-hero-row.is-mvp {
  border-color: rgba(246, 200, 92, 0.56);
  background: linear-gradient(90deg, rgba(58, 44, 18, 0.42), rgba(20, 30, 62, 0.84));
}
.bl-hud-hero-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-hud-hero-ident {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bl-hud-hero-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.bl-hud-hero-name {
  font-size: 13px;
  font-weight: 800;
  color: #f0f5ff;
}
.bl-hud-hero-tag {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(114, 146, 214, 0.18);
  border: 1px solid rgba(132, 158, 214, 0.32);
  color: #b8ccf0;
}
.bl-hud-hero-tag.is-player {
  background: rgba(94, 212, 232, 0.16);
  border-color: rgba(94, 212, 232, 0.45);
  color: #8eeeff;
}
.bl-hud-hero-tag.is-mvp {
  background: rgba(246, 200, 92, 0.22);
  border-color: rgba(246, 200, 92, 0.68);
  color: #ffe394;
}
.bl-hud-hero-kda {
  font-size: 11.5px;
  font-weight: 700;
  color: #b4c8ea;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-hud-hero-metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.bl-hud-hero-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bl-hud-hero-metric-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.bl-hud-hero-metric-lbl {
  color: #9bb2dc;
}
.bl-hud-hero-metric-val {
  font-weight: 800;
  color: #eef4ff;
  white-space: nowrap;
}
.bl-hud-hero-metric-bar {
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}
.bl-hud-hero-metric-fill {
  height: 100%;
  border-radius: 999px;
}
.bl-hud-hero-metric-fill.is-dmg { background: linear-gradient(90deg, #d89b32, #ffd976); }
.bl-hud-hero-metric-fill.is-taken { background: linear-gradient(90deg, #3c86d8, #7ad0ff); }
.bl-hud-hero-metric-fill.is-heal { background: linear-gradient(90deg, #2cb67d, #74f5be); }
.bl-hud-hero-items {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 3px;
  min-width: 0;
}
.bl-hud-hero-item {
  box-sizing: border-box;
  flex: 0 1 auto;
  min-width: 0;
  height: 17px;
  line-height: 15px;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid rgba(132, 162, 220, 0.34);
  background: rgba(24, 36, 70, 0.84);
  color: #c2d4f4;
  font-size: 9.5px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: help;
}
.bl-hud-hero-item.is-t2 {
  border-color: rgba(246, 200, 92, 0.62);
  background: linear-gradient(90deg, rgba(64, 48, 18, 0.72), rgba(26, 36, 70, 0.9));
  color: #ffe9ad;
}
.bl-hud-moment-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
}
.bl-hud-moment-card {
  padding: 9px 11px;
  border-radius: 7px;
  background: rgba(20, 29, 60, 0.82);
  border: 1px solid rgba(132, 158, 214, 0.24);
  border-left: 3.5px solid #f6c453;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.bl-hud-moment-card.is-danger {
  border-left-color: #ff5c78;
  background: linear-gradient(90deg, rgba(72, 18, 34, 0.48), rgba(20, 28, 56, 0.84));
}
.bl-hud-moment-card.is-clutch {
  border-left-color: #f6b94c;
  background: linear-gradient(90deg, rgba(66, 46, 16, 0.45), rgba(20, 28, 56, 0.84));
}
.bl-hud-moment-card.is-triumph {
  border-left-color: #4be6a1;
  background: linear-gradient(90deg, rgba(16, 56, 46, 0.45), rgba(20, 28, 56, 0.84));
}
.bl-hud-moment-card.is-hero {
  border-left-color: #6ad6ff;
  background: linear-gradient(90deg, rgba(18, 46, 68, 0.45), rgba(20, 28, 56, 0.84));
}
.bl-hud-moment-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.bl-hud-moment-tag {
  font-size: 10.5px;
  font-weight: 800;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(246, 196, 83, 0.18);
  color: #ffe394;
  white-space: nowrap;
}
.bl-hud-moment-card.is-danger .bl-hud-moment-tag {
  background: rgba(255, 92, 120, 0.24);
  color: #ffa3b5;
}
.bl-hud-moment-card.is-clutch .bl-hud-moment-tag {
  background: rgba(246, 185, 76, 0.22);
  color: #ffe094;
}
.bl-hud-moment-card.is-triumph .bl-hud-moment-tag {
  background: rgba(75, 230, 161, 0.2);
  color: #93f8cc;
}
.bl-hud-moment-card.is-hero .bl-hud-moment-tag {
  background: rgba(106, 214, 255, 0.2);
  color: #9be4ff;
}
.bl-hud-moment-title {
  font-size: 13px;
  font-weight: 800;
  color: #f2f6ff;
}
.bl-hud-moment-detail {
  font-size: 12px;
  line-height: 1.46;
  color: #cddcf6;
}
.bl-hud-modal-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.bl-hud-modal-seed-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.bl-hud-modal-seed {
  font-size: 11px;
  color: #8aa0cf;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bl-hud-modal-copy-seed {
  pointer-events: auto;
  cursor: pointer;
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid rgba(154, 178, 232, 0.36);
  background: rgba(20, 30, 62, 0.86);
  color: #bfd4f8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
  white-space: nowrap;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.bl-hud-modal-copy-seed:hover {
  border-color: rgba(242, 184, 75, 0.78);
  background: rgba(42, 54, 96, 0.92);
  color: #ffe8ad;
}
.bl-hud-modal-copy-seed.is-copied {
  border-color: rgba(61, 224, 154, 0.85);
  background: rgba(18, 62, 48, 0.82);
  color: #8bf7c7;
}
.bl-hud-mode-badge {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 5px;
  border: 1px solid rgba(246, 200, 92, 0.72);
  background: linear-gradient(90deg, rgba(64, 45, 14, 0.88), rgba(28, 34, 68, 0.9));
  color: #ffe399;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  box-shadow: inset 0 1px 0 rgba(255, 236, 178, 0.16);
}
.bl-hud-mode-badge.is-visible {
  display: flex;
}
.bl-hud-modal-progress {
  display: none;
  flex-direction: column;
  gap: 3px;
  padding: 5px 10px;
  border-radius: 7px;
  background: rgba(14, 21, 46, 0.84);
  border: 1px solid rgba(242, 184, 75, 0.28);
  text-align: left;
}
.bl-hud-modal-progress.is-visible {
  display: flex;
}
.bl-hud-modal-highlights {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bl-hud-modal-pill {
  font-size: 11px;
  font-weight: 800;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(246, 200, 92, 0.65);
  background: rgba(242, 184, 75, 0.16);
  color: #ffe59e;
}
.bl-hud-modal-pill.is-emerald {
  border-color: rgba(61, 224, 154, 0.72);
  background: rgba(61, 224, 154, 0.16);
  color: #8bf7c7;
}
.bl-hud-modal-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.bl-hud-modal-badge-chip {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid rgba(242, 184, 75, 0.6);
  background: linear-gradient(135deg, rgba(66, 48, 16, 0.82), rgba(26, 36, 70, 0.9));
  color: #ffeaad;
}
.bl-hud-modal-career {
  font-size: 11.5px;
  color: #aac0ea;
  font-variant-numeric: tabular-nums;
}
.bl-hud-modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.bl-hud-modal-restart {
  padding: 7px 16px;
  font-size: 13.5px;
  letter-spacing: 0.05em;
}
.bl-hud-squad-chip {
  pointer-events: auto;
  cursor: pointer;
  border: 1px solid rgba(242, 184, 75, 0.45);
  border-radius: 5px;
  background: rgba(24, 34, 68, 0.9);
  color: #ffe39b;
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  line-height: 1.4;
  transition: border-color 120ms ease, background 120ms ease;
}
.bl-hud-squad-chip:hover {
  border-color: #ffd778;
  background: rgba(46, 62, 108, 0.95);
}

/* Minimap 3-lane urgency status pills */
.bl-hud-lane-pills {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
}
.bl-hud-lane-pill {
  pointer-events: auto;
  cursor: pointer;
  padding: 3px 4px;
  border-radius: 5px;
  border: 1px solid rgba(130, 154, 214, 0.25);
  background: rgba(16, 24, 50, 0.82);
  color: #a9c2e8;
  font-size: 10px;
  font-weight: 700;
  text-align: center;
  line-height: 1.25;
  transition: border-color 150ms ease, background 150ms ease;
}
.bl-hud-lane-pill.is-pressure {
  border-color: rgba(255, 190, 66, 0.8);
  background: rgba(120, 78, 16, 0.42);
  color: #ffe08a;
}
.bl-hud-lane-pill.is-critical {
  border-color: rgba(255, 59, 92, 0.95);
  background: rgba(145, 22, 46, 0.56);
  color: #ffd3dc;
  animation: bl-danger-pulse 1.05s ease-in-out infinite;
}

/* Live 3-lane tower health matrix inside top-right panel */
.bl-hud-tower-matrix {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(15, 22, 48, 0.72);
  border: 1px solid rgba(242, 184, 75, 0.22);
}
.bl-hud-tower-matrix-head {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: #d8be84;
}
.bl-hud-tower-row {
  display: grid;
  grid-template-columns: 30px repeat(3, 1fr);
  align-items: center;
  gap: 5px;
  font-size: 10px;
}
.bl-hud-tower-lane-tag {
  color: #b5c8eb;
  font-weight: 600;
}
.bl-hud-tower-lane-tag.is-leaking {
  color: #ff6b85;
  font-weight: 800;
}
.bl-hud-tower-cell {
  position: relative;
  appearance: none;
  padding: 0;
  font: inherit;
  width: 100%;
  height: 17px;
  border-radius: 4px;
  overflow: hidden;
  pointer-events: auto;
  cursor: pointer;
  background: rgba(8, 12, 28, 0.9);
  border: 1px solid rgba(125, 148, 206, 0.25);
  transition: transform 90ms ease, border-color 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.bl-hud-tower-cell:hover {
  transform: translateY(-1px);
  border-color: rgba(242, 184, 75, 0.72);
}
.bl-hud-tower-cell.is-lv2 {
  border-color: rgba(246, 200, 92, 0.78);
}
.bl-hud-tower-cell.is-lv3 {
  border-color: #fff0b3;
  box-shadow: 0 0 6px rgba(255, 224, 130, 0.42);
}
.bl-hud-tower-cell.is-ruined {
  border-color: rgba(185, 146, 86, 0.5);
  background: rgba(28, 20, 26, 0.88);
}
.bl-hud-tower-cell.is-rebuildable {
  border-style: dashed;
  border-color: rgba(246, 200, 92, 0.88);
  background: rgba(66, 46, 15, 0.88);
}
.bl-hud-tower-cell.is-rebuildable.is-affordable {
  border-color: #ffe08a;
  box-shadow: 0 0 8px rgba(255, 204, 86, 0.52);
}
.bl-hud-tower-cell.is-building {
  border-color: rgba(110, 234, 255, 0.9);
  background: rgba(12, 34, 52, 0.92);
  box-shadow: 0 0 7px rgba(84, 224, 255, 0.34);
}
.bl-hud-tower-cell.is-danger {
  border-color: rgba(255, 59, 92, 0.95);
  box-shadow: 0 0 8px rgba(255, 59, 92, 0.45);
}
.bl-hud-tower-cell.is-leaking {
  border-color: #ff3b5c;
  background: rgba(94, 16, 36, 0.92);
  box-shadow: 0 0 9px rgba(255, 59, 92, 0.65);
  animation: bl-danger-pulse 0.95s ease-in-out infinite;
}
.bl-hud-tower-fill {
  height: 100%;
  background: linear-gradient(90deg, #2ec995, #56ebb5);
}
.bl-hud-tower-fill.is-warn {
  background: linear-gradient(90deg, #d98e2b, #ffd066);
}
.bl-hud-tower-fill.is-low {
  background: linear-gradient(90deg, #d92b4c, #ff5e78);
}
.bl-hud-tower-fill.is-building {
  background: linear-gradient(90deg, #249fc4, #70eeff 72%, #ffe28c);
}
.bl-hud-tower-cell-text {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  font-weight: 700;
  color: #fff6df;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
}

/* Woodland Night Beast live indicator & 60s teamwide buff countdown chip */
.bl-hud-beast-chip {
  pointer-events: auto;
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 9px;
  border-radius: 6px;
  border: 1px solid rgba(98, 230, 197, 0.72);
  background: linear-gradient(90deg, rgba(12, 46, 54, 0.92), rgba(14, 34, 52, 0.92));
  color: #a6fae4;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  box-shadow: 0 0 12px rgba(98, 230, 197, 0.25);
  transition: border-color 140ms ease, filter 120ms ease;
}
.bl-hud-beast-chip:hover {
  border-color: #aefce8;
  filter: brightness(1.1);
}
.bl-hud-beast-chip.is-visible {
  display: flex;
}
.bl-hud-beast-chip.is-buff {
  cursor: default;
  border-color: rgba(242, 206, 98, 0.88);
  background: linear-gradient(90deg, rgba(16, 56, 52, 0.94), rgba(52, 42, 16, 0.94));
  color: #ffe99e;
  box-shadow: 0 0 14px rgba(98, 230, 197, 0.34), inset 0 1px 0 rgba(255, 240, 190, 0.16);
}
.bl-hud-beast-meta {
  font-size: 10px;
  font-weight: 800;
  color: #ffe494;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-hud-altar-chip {
  pointer-events: auto;
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 9px;
  border-radius: 6px;
  border: 1px solid rgba(242, 184, 75, 0.52);
  background: linear-gradient(90deg, rgba(20, 32, 62, 0.92), rgba(26, 36, 68, 0.92));
  color: #f3dc9e;
  font-size: 11px;
  font-weight: 700;
  transition: border-color 140ms ease, filter 120ms ease;
}
.bl-hud-altar-chip:hover {
  filter: brightness(1.1);
}
.bl-hud-altar-chip.is-visible {
  display: flex;
}
.bl-hud-altar-chip.is-ally {
  border-color: rgba(61, 224, 154, 0.8);
  background: linear-gradient(90deg, rgba(14, 52, 48, 0.94), rgba(20, 44, 52, 0.94));
  color: #8bf7c7;
}
.bl-hud-altar-chip.is-enemy {
  border-color: rgba(255, 59, 92, 0.85);
  background: linear-gradient(90deg, rgba(64, 16, 32, 0.94), rgba(44, 14, 30, 0.94));
  color: #ff9eb0;
}
.bl-hud-altar-chip.is-contested {
  border-color: rgba(246, 200, 92, 0.88);
  background: linear-gradient(90deg, rgba(56, 42, 16, 0.94), rgba(40, 32, 20, 0.94));
  color: #ffe399;
}
.bl-hud-altar-meta {
  font-size: 10px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* Screen-edge offscreen lane danger warnings */
.bl-hud-edge-alert {
  position: absolute;
  pointer-events: auto;
  cursor: pointer;
  display: none;
  align-items: center;
  gap: 7px;
  padding: 8px 13px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.04em;
  background: rgba(14, 18, 40, 0.92);
  border: 2px solid rgba(255, 190, 66, 0.9);
  color: #ffe399;
  box-shadow: 0 8px 24px rgba(4, 7, 18, 0.72);
  contain: layout style;
  z-index: 25;
}
.bl-hud-edge-alert.is-visible {
  display: flex;
}
.bl-hud-edge-alert.is-critical {
  border-color: #ff3b5c;
  background: rgba(44, 10, 24, 0.94);
  color: #ffe0e7;
  box-shadow: 0 0 18px rgba(255, 59, 92, 0.55), 0 8px 24px rgba(4, 7, 18, 0.78);
  animation: bl-danger-pulse 0.95s ease-in-out infinite;
}
.bl-hud-edge-alert.is-left {
  left: 14px;
  top: 52%;
  transform: translateY(-50%);
}
.bl-hud-edge-alert.is-right {
  right: 14px;
  top: 52%;
  transform: translateY(-50%);
}
.bl-hud-edge-alert.is-top {
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
}
.bl-hud-root.has-breach-strip .bl-hud-edge-alert.is-top {
  top: 54px;
}
.bl-hud-root.has-boss-bar .bl-hud-edge-alert.is-top {
  top: 74px;
}
.bl-hud-root.has-breach-strip.has-boss-bar .bl-hud-edge-alert.is-top {
  top: 114px;
}
.bl-hud-root.has-prep-intel .bl-hud-edge-alert.is-top {
  top: 58px;
}
.bl-hud-root.has-breach-strip.has-prep-intel .bl-hud-edge-alert.is-top {
  top: 100px;
}
.bl-hud-edge-sub {
  font-size: 11px;
  font-weight: 600;
  opacity: 0.9;
}

@keyframes bl-danger-pulse {
  0%, 100% {
    transform: scale(1);
    opacity: 0.92;
  }
  50% {
    transform: scale(1.03);
    opacity: 1;
  }
}
.bl-hud-edge-alert.is-left.is-critical,
.bl-hud-edge-alert.is-right.is-critical {
  animation: bl-danger-pulse-y 0.95s ease-in-out infinite;
}
.bl-hud-edge-alert.is-top.is-critical {
  animation: bl-danger-pulse-x 0.95s ease-in-out infinite;
}
@keyframes bl-danger-pulse-y {
  0%, 100% { transform: translateY(-50%) scale(1); }
  50% { transform: translateY(-50%) scale(1.04); }
}
@keyframes bl-danger-pulse-x {
  0%, 100% { transform: translateX(-50%) scale(1); }
  50% { transform: translateX(-50%) scale(1.04); }
}

/* Bottom-left ultra-slim contextual Wave 1-3 micro-prompt strip (just-in-time, zero text walls) */
.bl-hud-onboarding {
  position: absolute;
  left: 14px;
  bottom: 14px;
  min-width: 232px;
  max-width: 320px;
  z-index: 22;
  padding: 7px 10px 8px;
  display: none;
  flex-direction: column;
  gap: 5px;
  border-left: 3px solid #f2b84b;
  background: linear-gradient(160deg, rgba(14, 20, 44, 0.92), rgba(9, 13, 30, 0.9));
  transition: border-color 160ms ease, opacity 160ms ease;
}
/* Non-wobbling golden spotlight pulse on real HUD targets (Q/F, Repair, hottest Lane pill) */
.is-guide-pulse:not(.is-cc-locked):not(.is-fallen):not(.is-reject-oom):not(.is-reject-cc):not(.is-reject-cd) {
  border-color: #ffe07d !important;
  box-shadow: 0 0 0 1.5px rgba(255, 224, 125, 0.88), 0 0 18px rgba(242, 184, 75, 0.75) !important;
  animation: bl-guide-glow 1.15s ease-in-out infinite !important;
}
@keyframes bl-guide-glow {
  0%, 100% {
    opacity: 0.88;
  }
  50% {
    opacity: 1;
  }
}
.bl-hud-onboarding.is-visible {
  display: flex;
}
.bl-hud-onboarding.is-complete {
  border-left-color: #3de09a;
  border-color: rgba(61, 224, 154, 0.65);
  box-shadow: 0 0 18px rgba(61, 224, 154, 0.24), 0 8px 24px rgba(4, 7, 18, 0.66);
}
.bl-hud-onboarding.is-collapsed {
  width: auto;
  padding: 6px 10px;
  gap: 0;
}
.bl-hud-onboarding-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-hud-onboarding-badge-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bl-hud-onboarding-badge {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.05em;
  color: #f6c963;
  white-space: nowrap;
}
.bl-hud-onboarding.is-complete .bl-hud-onboarding-badge {
  color: #6df0b5;
}
.bl-hud-onboarding-prog {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(242, 184, 75, 0.16);
  border: 1px solid rgba(242, 184, 75, 0.42);
  color: #ffe39b;
  font-variant-numeric: tabular-nums;
}
.bl-hud-onboarding.is-complete .bl-hud-onboarding-prog {
  background: rgba(61, 224, 154, 0.18);
  border-color: rgba(61, 224, 154, 0.55);
  color: #8af7c4;
}
.bl-hud-onboarding-ctrls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.bl-hud-onboarding-ctrl {
  pointer-events: auto;
  cursor: pointer;
  border: 1px solid rgba(242, 184, 75, 0.32);
  border-radius: 5px;
  background: rgba(20, 29, 60, 0.86);
  color: #cdd8f2;
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  line-height: 1.3;
}
.bl-hud-onboarding-ctrl:hover {
  border-color: #ffd778;
  color: #fff3d1;
}
.bl-hud-onboarding-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.bl-hud-onboarding.is-collapsed .bl-hud-onboarding-body {
  display: none;
}
.bl-hud-onboarding-title {
  font-size: 13px;
  font-weight: 800;
  color: #fff2cf;
  letter-spacing: 0.02em;
}
.bl-hud-onboarding-sub {
  display: none;
  font-size: 10.5px;
  line-height: 1.35;
  color: #9be8c6;
}
.bl-hud-onboarding-sub.is-visible {
  display: block;
}
.bl-hud-onboarding-steps {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 1px;
}
.bl-hud-onboarding-step {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 6px;
  background: rgba(18, 26, 54, 0.78);
  border: 1px solid rgba(242, 184, 75, 0.24);
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.25;
  color: #fff3d6;
  white-space: nowrap;
}
.bl-hud-onboarding-step.is-done {
  background: rgba(15, 42, 38, 0.68);
  border-color: rgba(61, 224, 154, 0.45);
  color: #9be8c6;
}
.bl-hud-onboarding-check {
  width: 16px;
  height: 16px;
  flex: 0 0 16px;
  border-radius: 50%;
  border: 1.5px solid rgba(242, 184, 75, 0.78);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 800;
  color: #f6c963;
}
.bl-hud-onboarding-step.is-done .bl-hud-onboarding-check {
  background: rgba(61, 224, 154, 0.26);
  border-color: #3de09a;
  color: #6df0b5;
}
.bl-hud-onboarding-step-text {
  flex: 1;
  min-width: 0;
}
.bl-hud-onboarding-key {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(242, 184, 75, 0.18);
  border: 1px solid rgba(242, 184, 75, 0.45);
  color: #ffe08a;
}
.bl-hud-onboarding-foot {
  display: none;
  justify-content: flex-end;
  margin-top: 2px;
}
.bl-hud-onboarding-foot.is-visible {
  display: flex;
}
`;

interface SkillCardRefs {
  spec: SkillCardSpec;
  button: HTMLButtonElement;
  manaBadge: HTMLSpanElement;
  nameEl: HTMLDivElement;
  cdMask: HTMLDivElement;
  cdText: HTMLDivElement;
  freeCastOverride: boolean;
  nameOverride: string | null;
  lastDisplayName: string;
  lastManaCost: number;
  lastReady: boolean | null;
  lastOnCdOrLocked: boolean | null;
  lastOom: boolean | null;
  lastJustUnlocked: boolean | null;
  lastJustReady: boolean | null;
  lastFreeRecast: boolean | null;
  lastCcLocked: boolean | null;
  lastCcOverlay: boolean | null;
  lastCcRoot: boolean | null;
  lastFallen: boolean | null;
  lastCdMaskTransform: string;
  lastCdText: string;
  lastCdMaskStep: number;
  lastCdTextCode: number;
}

interface TowerCellRefs {
  cell: HTMLButtonElement;
  fill: HTMLDivElement;
  text: HTMLDivElement;
  towerId: EntityId | null;
  towerPos: Vec2 | null;
  canRebuildNow: boolean;
  lastVisualCode: number;
  lastClassCode: number;
  lastText: string;
  lastTitle: string;
  lastTitleMode: number;
  lastTitleTowerId: EntityId | null;
  lastTitleName: string;
  lastTitleLv: number;
  lastTitlePct: number;
  lastTitleHp: number;
  lastTitleMaxHp: number;
  lastTitleShield: number;
  lastTitleShieldVisible: boolean;
  lastTitleTick: number;
  lastTitleWavesLeft: number;
  lastTitleRuinedFlags: number;
  lastTitleLeakCount: number;
  lastPct: number;
}

interface EdgeAlertRefs {
  button: HTMLButtonElement;
  titleEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
  lastKey: string;
  lastVisible: boolean;
  lastCritical: boolean;
  focusPos: Vec2 | null;
}

interface BreachChipRefs {
  button: HTMLButtonElement;
  mainEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
  lastKey: string;
}

interface OnboardingStepRowRefs {
  row: HTMLDivElement;
  check: HTMLSpanElement;
  text: HTMLSpanElement;
  keyEl: HTMLSpanElement;
}

interface MutableItemPassivesSnapshot {
  hasLifelineBastion: boolean;
  lifelineReady: boolean;
  lifelineCooldownRemainingSeconds: number;
  hasUnyieldingMend: boolean;
  unyieldingReady: boolean;
  unyieldingCooldownRemainingSeconds: number;
  hasSpellbladeVerse: boolean;
  spellbladeReady: boolean;
  spellbladeCooldownRemainingSeconds: number;
  hasTripleVolley: boolean;
  tripleVolleyHits: number;
  tripleVolleyInterval: number;
  hasAmbushEdge: boolean;
  ambushReady: boolean;
  ambushCooldownRemainingSeconds: number;
}

const TIER_FULL_NAMES: Readonly<Record<TowerTier, string>> = {
  outer: '前哨塔',
  wall: '城墙塔',
  inner: '内城塔',
};

const TIER_BREACH_SHORT: Readonly<Record<TowerTier, string>> = {
  outer: '前哨缺口',
  wall: '城墙缺口',
  inner: '内城缺口',
};

const LANE_ARROW_BY_LANE: Readonly<Record<LaneId, string>> = Object.freeze({
  left: '◄',
  mid: '▲',
  right: '►',
});

function formatHudTowerTag(tw: UnitState, multiLane: boolean): string {
  const laneTag = tw.lane && multiLane ? LANE_LABELS[tw.lane] : '';
  return `${laneTag}${tw.name}`;
}

/**
 * Clean DOM HUD overlay ("烽火与星图" original visual style).
 * Renders 3-lane minimap + lane urgency alerts, screen-edge offscreen warnings,
 * live tower health & rebuild UI, hero status plate, and Q/F/E/R skill bar.
 */
export class M0Hud {
  private readonly callbacks: M0HudCallbacks;
  private repairCost: number;
  private repairHeal = 350;
  private readonly rebuildCost: number;
  private readonly root: HTMLDivElement;
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;
  private readonly minimapDpr: number;
  private readonly lanePillWrap: HTMLDivElement;
  private readonly lanePills: Record<LaneId, HTMLButtonElement>;
  private readonly edgeAlerts: Record<LaneId, EdgeAlertRefs>;
  private readonly breachStripEl: HTMLDivElement;
  private readonly breachChips: Record<LaneId, BreachChipRefs>;
  private readonly laneAlertTracker: LaneAlertTracker = createLaneAlertTracker();

  private readonly waveLabelEl: HTMLSpanElement;
  private readonly phasePillEl: HTMLSpanElement;
  private readonly goldEl: HTMLSpanElement;
  private readonly kdaEl: HTMLSpanElement;
  private readonly beaconBlockEl: HTMLDivElement;
  private readonly beaconHpTextEl: HTMLSpanElement;
  private readonly beaconHpFillEl: HTMLDivElement;
  private readonly towerSummaryEl: HTMLSpanElement;
  private readonly towerRows: Record<LaneId, HTMLDivElement>;
  private readonly towerLaneTags: Record<LaneId, HTMLSpanElement>;
  private readonly towerCells: Record<LaneId, Record<TowerTier, TowerCellRefs>>;
  private readonly towerMatrixUnitsScratch: (UnitState | null)[] = new Array(9).fill(null);
  private readonly lastLanePillText: Record<LaneId, string> = { left: '', mid: '', right: '' };
  private readonly lastLanePillPressure: Record<LaneId, boolean> = {
    left: false,
    mid: false,
    right: false,
  };
  private readonly lastLanePillCritical: Record<LaneId, boolean> = {
    left: false,
    mid: false,
    right: false,
  };
  private readonly lastTowerRowHidden: Record<LaneId, boolean | null> = {
    left: null,
    mid: null,
    right: null,
  };
  private readonly lastTowerLaneLeaking: Record<LaneId, boolean | null> = {
    left: null,
    mid: null,
    right: null,
  };
  private readonly prevLeakingByLane: Record<LaneId, boolean> = { left: false, mid: false, right: false };
  private readonly lastLeakAlertTickByLane: Record<LaneId, number> = {
    left: -99999,
    mid: -99999,
    right: -99999,
  };
  private readonly hudTowersScratch: UnitState[] = [];
  private readonly minimapTowers: UnitState[] = [];
  private readonly minimapHeroes: UnitState[] = [];
  private readonly minimapMajorUnits: UnitState[] = [];
  private readonly minimapPriorityEnemies: UnitState[] = [];
  private readonly minimapChannelingIds = new Set<EntityId>();
  private readonly minimapAllyCoords: number[] = [];
  private readonly minimapEnemyCoords: number[] = [];
  private minimapStaticCanvas: HTMLCanvasElement | null = null;
  private minimapStaticW = -1;
  private minimapStaticH = -1;
  private minimapStaticDpr = -1;
  private minimapStaticMapW = -1;
  private minimapStaticMapH = -1;
  private minimapStaticLaneMask = -1;
  private minimapDirty = false;
  private lastTowerSummaryText = '';
  private lastTowerSummaryLiving = -1;
  private lastTowerSummaryTotal = -1;
  private lastTowerSummaryRebuilding = -1;
  private lastTowerSummaryRuined = -1;
  private readonly campBtn: HTMLButtonElement;
  private readonly scoreboardBtn: HTMLButtonElement;
  private readonly startWaveBtn: HTMLButtonElement;
  private readonly repairBtn: HTMLButtonElement;
  private readonly rebuildBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private campOpen = false;

  private readonly heroSvgHost: HTMLDivElement;
  private readonly heroLvEl: HTMLDivElement;
  private readonly heroNameEl: HTMLSpanElement;
  private readonly heroRespawnEl: HTMLSpanElement;
  private readonly heroXpFillEl: HTMLDivElement;
  private readonly heroHpFillEl: HTMLDivElement;
  private readonly heroShieldFillEl: HTMLDivElement;
  private readonly heroHpTextEl: HTMLDivElement;
  private readonly heroManaFillEl: HTMLDivElement;
  private readonly heroManaTextEl: HTMLDivElement;
  private readonly itemPassivesEl: HTMLDivElement;
  private readonly itemPassivePills: readonly HTMLSpanElement[];
  private readonly lastItemPassivesScratch: MutableItemPassivesSnapshot = {
    hasLifelineBastion: false,
    lifelineReady: false,
    lifelineCooldownRemainingSeconds: 0,
    hasUnyieldingMend: false,
    unyieldingReady: false,
    unyieldingCooldownRemainingSeconds: 0,
    hasSpellbladeVerse: false,
    spellbladeReady: false,
    spellbladeCooldownRemainingSeconds: 0,
    hasTripleVolley: false,
    tripleVolleyHits: 0,
    tripleVolleyInterval: TRIPLE_VOLLEY_HIT_INTERVAL,
    hasAmbushEdge: false,
    ambushReady: false,
    ambushCooldownRemainingSeconds: 0,
  };
  private readonly lastItemPassivesNums = new Float64Array(11);
  private hasLastItemPassivesSnapshot = false;
  private lastItemPassivesUsedExplicitStats = false;
  private playerMaxHp = Number.NaN;
  private playerAbilityPower = Number.NaN;
  private playerHasEmberBlessing = false;
  private lastItemPassivesKey = '';
  private itemPassivesVisible = false;
  private readonly playerStatusesEl: HTMLDivElement;
  private readonly playerStatusPills: readonly HTMLSpanElement[];
  private readonly playerStatusMaxTicksScratch = new Float64Array(PLAYER_STATUS_SPECS.length);
  private readonly playerStatusSelectedIdx = new Int32Array(PLAYER_STATUS_MAX_PILLS);
  private readonly playerStatusSelectedSec = new Int32Array(PLAYER_STATUS_MAX_PILLS);
  private readonly lastPlayerStatusIdx = new Int32Array(PLAYER_STATUS_MAX_PILLS);
  private readonly lastPlayerStatusSec = new Int32Array(PLAYER_STATUS_MAX_PILLS);
  private lastPlayerStatusCount = 0;
  private lastPlayerStatusesKey = '';

  private readonly skillCards: Record<SkillSlot, SkillCardRefs>;

  private readonly bannerEl: HTMLDivElement;
  private readonly bannerTitleEl: HTMLDivElement;
  private readonly bannerSubEl: HTMLDivElement;

  private readonly bossBarEl: HTMLButtonElement;
  private readonly bossNameEl: HTMLSpanElement;
  private readonly bossMetaEl: HTMLSpanElement;
  private readonly bossHpFillEl: HTMLDivElement;
  private readonly bossShieldFillEl: HTMLDivElement;
  private currentBossLane: LaneId | null = null;
  private lastBossVisible: boolean | null = null;
  private lastBossShielded: boolean | null = null;
  private lastBossNameShielded: boolean | null = null;
  private lastBossId: EntityId | null = null;
  private lastBossRawName = '';
  private lastBossLaneTag = '';
  private lastBossHp = -1;
  private lastBossMaxHp = -1;
  private lastBossShield = -1;
  private lastBossHpPctQ = -1;
  private lastBossShieldPctQ = -1;
  private lastBossName = '';
  private lastBossMeta = '';
  private lastBossHpWidth = '';
  private lastBossShieldLeft = '';
  private lastBossShieldWidth = '';

  private readonly prepIntelEl: HTMLDivElement;
  private readonly prepIntelTitleEl: HTMLSpanElement;
  private readonly prepIntelPrimaryBtn: HTMLButtonElement;
  private readonly prepIntelBossBtn: HTMLButtonElement;
  private readonly prepIntelBeastBtn: HTMLButtonElement;
  private readonly prepIntelAltarBtn: HTMLButtonElement;
  private readonly prepIntelSepEl: HTMLSpanElement;
  private readonly prepIntelThreatEls: readonly HTMLSpanElement[];
  private upcomingWaveIntel: UpcomingWaveIntel | null = null;
  private lastPrepIntelKey = '';

  private readonly beastChipEl: HTMLButtonElement;
  private readonly beastChipLabelEl: HTMLSpanElement;
  private readonly beastChipMetaEl: HTMLSpanElement;
  private currentBeastPos: Vec2 | null = null;
  private lastBeastChipKey = '';
  private readonly altarChipEl: HTMLButtonElement;
  private readonly altarChipLabelEl: HTMLSpanElement;
  private readonly altarChipMetaEl: HTMLSpanElement;
  private currentAltarView: AstralAltarView | null = null;
  private lastAltarChipKey = '';
  private lastAltarModeCode = -1;
  private lastAltarDisplayNum = Number.NaN;
  private readonly doctrineRowEl: HTMLDivElement;
  private lastDoctrineRowKey = '';
  private hasGroveHunterDoctrine = false;
  private readonly activeDoctrinesScratch: BattlefieldDoctrineId[] = [];

  private readonly onboardingEl: HTMLElement;
  private readonly onboardingBadgeEl: HTMLSpanElement;
  private readonly onboardingProgEl: HTMLSpanElement;
  private readonly onboardingCollapseBtn: HTMLButtonElement;
  private readonly onboardingDismissBtn: HTMLButtonElement;
  private readonly onboardingTitleEl: HTMLDivElement;
  private readonly onboardingSubEl: HTMLDivElement;
  private readonly onboardingStepsEl: HTMLDivElement;
  private readonly onboardingStepRows: OnboardingStepRowRefs[] = [];
  private readonly onboardingFootEl: HTMLDivElement;
  private readonly onboardingCtaBtn: HTMLButtonElement;
  private readonly onboardingState: OnboardingGuideState = createOnboardingGuideState();
  private currentOnboardingCta: OnboardingCtaAction | null = null;
  private currentOnboardingCtaLane: LaneId | null = null;
  private currentOnboardingWorldCue: OnboardingWorldCue | null = null;
  private onboardingCompletionNotified = false;
  private initialOnboardingDismissed = false;
  private lastOnboardingSpotlightKey = '';
  private lastOnboardingKey = '';
  private lastObservedWave = 1;

  private readonly modalBackdropEl: HTMLDivElement;
  private readonly modalPanelEl: HTMLDivElement;
  private readonly modalTitleEl: HTMLDivElement;
  private readonly modalDifficultyEl: HTMLSpanElement;
  private readonly modalSubEl: HTMLDivElement;
  private readonly modalDoctrinesEl: HTMLDivElement;
  private readonly modalWaveEl: HTMLDivElement;
  private readonly modalDurationEl: HTMLDivElement;
  private readonly modalKillsEl: HTMLDivElement;
  private readonly modalGoldEl: HTMLDivElement;
  private readonly modalDefenseEl: HTMLDivElement;
  private readonly modalDefenseTitleEl: HTMLSpanElement;
  private readonly modalLanesEl: HTMLDivElement;
  private readonly modalLaneChips: Record<LaneId, HTMLDivElement>;
  private readonly modalTimelineWrapEl: HTMLDivElement;
  private readonly modalTimelineTitleEl: HTMLSpanElement;
  private readonly modalTimelinePeakEl: HTMLSpanElement;
  private readonly modalTimelineLegendEl: HTMLDivElement;
  private readonly modalTimelineReadoutEl: HTMLSpanElement;
  private readonly modalTimelineGridEl: HTMLDivElement;
  private readonly modalMetaEl: HTMLSpanElement;
  private readonly modalHeroesEl: HTMLDivElement;
  private readonly modalHeroRowsEl: HTMLDivElement;
  private readonly modalMomentsTitleEl: HTMLSpanElement;
  private readonly modalMomentsEl: HTMLDivElement;
  private readonly modalProgressEl: HTMLDivElement;
  private readonly modalHighlightsEl: HTMLDivElement;
  private readonly modalBadgesEl: HTMLDivElement;
  private readonly modalCareerEl: HTMLDivElement;
  private readonly modalSeedEl: HTMLDivElement;
  private readonly modalCopySeedBtn: HTMLButtonElement;
  private readonly modalRetrySameSeedBtn: HTMLButtonElement | null;
  private readonly modeBadgeEl: HTMLDivElement;
  private currentModalSeed: number | null = null;
  private canRetrySameSeed = true;
  private copySeedTimer: number | null = null;
  private matchBossesSlain = 0;
  private matchBeastsSlain = 0;
  private matchDifficulty: GameDifficulty = DEFAULT_DIFFICULTY;
  private matchMutator: BattlefieldMutatorId = DEFAULT_MUTATOR;
  private settlementReport: MatchSummaryReport | null = null;
  private lastEndModalView: SimWorldView | null = null;

  private readonly cleanupListeners: Array<() => void> = [];
  private readonly prevCooldownTicks: Record<SkillSlot, number> = { Q: 0, W: 0, E: 0, R: 0 };
  private readonly prevSkillLocked: Record<SkillSlot, boolean | null> = {
    Q: null,
    W: null,
    E: null,
    R: null,
  };
  private readonly skillUnlockFlashUntilTick: Record<SkillSlot, number> = {
    Q: -1,
    W: -1,
    E: -1,
    R: -1,
  };
  private readonly skillReadyFlashUntilTick: Record<SkillSlot, number> = {
    Q: -1,
    W: -1,
    E: -1,
    R: -1,
  };
  private readonly skillRejectTimers: Record<
    SkillSlot,
    ReturnType<typeof setTimeout> | number | null
  > = {
    Q: null,
    W: null,
    E: null,
    R: null,
  };
  private readonly observedMaxCdTicks: Record<SkillSlot, number>;
  private lastCampBtnText = '营市·修塔 B';
  private lastShopReady = false;

  private currentRepairTowerId: EntityId | null = null;
  private hoveredTowerWorkSource: 'none' | 'repair' | 'rebuild' | 'cell' = 'none';
  private hoveredTowerCellRef: TowerCellRefs | null = null;
  private lastEmittedTowerHoverId: EntityId | null = null;
  private lastEmittedTowerHoverKind: TowerWorkPreviewKind | null = null;
  private lastRepairBtnText = '';
  private lastRepairBtnTitle = '';
  private currentRebuildTowerId: EntityId | null = null;
  private currentRebuildPreviewTowerId: EntityId | null = null;
  private currentRebuildPreviewKind: TowerWorkPreviewKind | null = null;
  private currentRebuildFocusLane: LaneId | null = null;
  private lastRebuildBtnText = '';
  private lastRebuildBtnTitle = '';
  private lastHeroBadgeKey = '';
  private lastHeroBadgeSilhouette: HeroSilhouette | '' = '';
  private lastHeroBadgeAccent = Number.NaN;
  private lastWaveLabel = '';
  private lastWaveNum = Number.NaN;
  private lastMaxWavesNum = Number.NaN;
  private lastPhaseText = '';
  private lastPhaseCode = -1;
  private lastPhaseSecLeft = -1;
  private lastPhaseEnemyCount = -1;
  private lastPhaseIsWave: boolean | null = null;
  private lastPhaseIsCleanup: boolean | null = null;
  private lastPhaseIsPrepUrgent: boolean | null = null;
  private lastGoldText = '';
  private lastGoldFloor = Number.NaN;
  private lastKdaText = '';
  private lastKillsCount = Number.NaN;
  private lastLastHitsCount = Number.NaN;
  private currentBeaconPos: Vec2 | null = null;
  private lastBeaconHpText = '';
  private lastBeaconHpCeil = -1;
  private lastBeaconMaxHpCeil = -1;
  private lastBeaconHpWidth = '';
  private lastBeaconHalfPct = -1;
  private lastBeaconLow: boolean | null = null;
  private lastBeaconHitTick = -999999;
  private lastBeaconUnderAttack = false;
  private lastHeroName = '';
  private lastHeroLv = '';
  private lastHeroLvNum = Number.NaN;
  private lastHeroRespawn = '';
  private lastHeroRespawning: boolean | null = null;
  private lastHeroRespawnVal = Number.NaN;
  private lastHeroXpWidth = '';
  private lastHeroXpHalfPct = -1;
  private lastHeroHpWidth = '';
  private lastHeroHpHalfPct = -1;
  private lastHeroShieldWidth = '';
  private lastHeroShieldHalfPct = -1;
  private lastHeroHpText = '';
  private lastHeroHpCeil = -1;
  private lastHeroShieldCeil = -1;
  private lastHeroMaxHpCeil = -1;
  private lastHeroManaWidth = '';
  private lastHeroManaHalfPct = -1;
  private lastHeroManaText = '';
  private lastHeroManaFloor = -1;
  private lastHeroMaxManaFloor = -1;
  private lastCachedAlerts: Readonly<Record<LaneId, LaneAlertStatus>> | null = null;
  private lastViewportPresent = false;
  private lastViewportX = Number.NaN;
  private lastViewportY = Number.NaN;
  private lastViewportW = Number.NaN;
  private lastViewportH = Number.NaN;
  private lastAnnouncedPhaseKey = '';
  private readonly rebuiltTowerLabelsScratch: string[] = [];
  private readonly destroyedTowerLabelsScratch: string[] = [];
  private lastEndModalKey = '';
  private bannerHideTimer: number | null = null;
  private minimapFrameSkip = 0;
  private minimapSkillRangeActive = false;
  private minimapSkillRangeVal = 0;
  private minimapSkillRangeColor = '#a3e635';
  private minimapSkillRangeAoe = 0;
  private minimapSkillRangeHasTarget = false;
  private minimapSkillRangeTargetX = 0;
  private minimapSkillRangeTargetY = 0;
  private readonly minimapSegLensScratch: number[] = [];
  private lastMinimapProjection: MinimapProjection = computeMinimapProjection(
    MINIMAP_CSS_W,
    MINIMAP_CSS_H,
    1200,
    1800,
  );
  private minimapDragging = false;
  private minimapActivePointerId: number | null = null;
  private minimapPingPos: Vec2 | null = null;
  private minimapPingTick = -99999;
  private lastObservedTick = 0;
  private lastObservedPhase: GamePhase = 'prep';
  private lastTopRightActionMask = -1;
  private lastLaneChromeMask = -1;
  private destroyed = false;

  constructor(callbacks: M0HudCallbacks, options: M0HudOptions = {}) {
    this.callbacks = callbacks;
    this.repairCost = options.repairCost ?? DEFAULT_REPAIR_COST;
    this.rebuildCost = options.rebuildCost ?? DEFAULT_REBUILD_COST;

    const skillsBySlot = new Map<SkillSlot, SkillCardSpec>();
    for (let i = 0; i < DEFAULT_SKILLS.length; i++) {
      skillsBySlot.set(DEFAULT_SKILLS[i].slot, DEFAULT_SKILLS[i]);
    }
    if (options.skills) {
      for (let i = 0; i < options.skills.length; i++) {
        skillsBySlot.set(options.skills[i].slot, options.skills[i]);
      }
    }
    const skills: SkillCardSpec[] = SKILL_SLOTS.map(
      (slot) => skillsBySlot.get(slot) ?? DEFAULT_SKILLS[0],
    );
    this.observedMaxCdTicks = {
      Q: Math.round(skills[0].fallbackCooldownSec * SIM_TICK_RATE),
      W: Math.round(skills[1].fallbackCooldownSec * SIM_TICK_RATE),
      E: Math.round(skills[2].fallbackCooldownSec * SIM_TICK_RATE),
      R: Math.round(skills[3].fallbackCooldownSec * SIM_TICK_RATE),
    };

    this.ensureStylesInjected();

    const host = options.container ?? document.getElementById('app') ?? document.body;
    if (host !== document.body && typeof window !== 'undefined') {
      const computedPos = window.getComputedStyle(host).position;
      if (computedPos === 'static') {
        host.style.position = 'relative';
      }
    }

    this.root = document.createElement('div');
    this.root.className = 'bl-hud-root';

    // --- Top-left minimap ---
    const minimapWrap = document.createElement('div');
    minimapWrap.className = 'bl-hud-panel bl-hud-minimap-wrap';
    this.swallowPointerDown(minimapWrap);

    const minimapTitle = document.createElement('div');
    minimapTitle.className = 'bl-hud-minimap-title';
    const minimapTitleLabel = document.createElement('span');
    minimapTitleLabel.textContent = '星图总览';
    minimapTitle.append(minimapTitleLabel);
    if (this.callbacks.onChangeSquad) {
      const changeSquadChip = document.createElement('button');
      changeSquadChip.type = 'button';
      changeSquadChip.className = 'bl-hud-squad-chip';
      changeSquadChip.dataset.testid = 'hud-change-squad';
      changeSquadChip.title = '返回出征编队重新选择 1 主控 + 2 随从';
      changeSquadChip.textContent = '换阵容';
      this.bindListener(changeSquadChip, 'click', () => {
        changeSquadChip.blur();
        this.callbacks.onChangeSquad?.();
      });
      minimapTitle.append(changeSquadChip);
    } else {
      const dot = document.createElement('span');
      dot.className = 'bl-hud-minimap-dot';
      minimapTitle.append(dot);
    }

    this.minimapCanvas = document.createElement('canvas');
    this.minimapCanvas.className = this.callbacks.onFocusPoint
      ? 'bl-hud-minimap-canvas is-interactive'
      : 'bl-hud-minimap-canvas';
    this.minimapCanvas.dataset.testid = 'hud-minimap-canvas';
    if (this.callbacks.onFocusPoint) {
      this.minimapCanvas.title = '左键点击或拖拽星图自由侦察全图 · WASD 或 C 键回位';
    }
    this.minimapDpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.minimapCanvas.width = Math.round(MINIMAP_CSS_W * this.minimapDpr);
    this.minimapCanvas.height = Math.round(MINIMAP_CSS_H * this.minimapDpr);
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    if (this.callbacks.onFocusPoint) {
      this.bindMinimapPointerNavigation();
    }

    this.lanePillWrap = document.createElement('div');
    this.lanePillWrap.className = 'bl-hud-lane-pills';
    const pillsPartial: Partial<Record<LaneId, HTMLButtonElement>> = {};
    const lanePillHotkeys: Readonly<Record<LaneId, string>> = {
      left: 'F1',
      mid: 'F2',
      right: 'F3',
    };
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'bl-hud-lane-pill';
      pill.dataset.lane = lane;
      pill.textContent = `${LANE_LABELS[lane]}\n稳固`;
      pill.title = `点击或按 ${lanePillHotkeys[lane]} 切镜查看${LANE_LABELS[lane]}防线`;
      this.bindListener(pill, 'click', () => {
        pill.blur();
        if (lane === 'mid' && this.currentAltarView) {
          this.notifyOnboardingAction('focused_lane');
          this.callbacks.onFocusPoint?.(this.currentAltarView.pos);
          return;
        }
        this.callbacks.onFocusLane?.(lane);
      });
      this.lanePillWrap.append(pill);
      pillsPartial[lane] = pill;
    }
    this.lanePills = pillsPartial as Record<LaneId, HTMLButtonElement>;

    minimapWrap.append(minimapTitle, this.minimapCanvas, this.lanePillWrap);

    // --- Screen-edge offscreen lane danger warnings ---
    const edgePartial: Partial<Record<LaneId, EdgeAlertRefs>> = {};
    const edgeClass: Record<LaneId, string> = {
      left: 'is-left',
      mid: 'is-top',
      right: 'is-right',
    };
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const alertBtn = document.createElement('button');
      alertBtn.type = 'button';
      alertBtn.className = `bl-hud-edge-alert ${edgeClass[lane]}`;
      const titleEl = document.createElement('span');
      const subEl = document.createElement('span');
      subEl.className = 'bl-hud-edge-sub';
      alertBtn.append(titleEl, subEl);
      this.swallowPointerDown(alertBtn);
      this.bindListener(alertBtn, 'click', () => {
        alertBtn.blur();
        const ref = this.edgeAlerts[lane];
        if (ref.focusPos && this.callbacks.onFocusPoint) {
          this.notifyOnboardingAction('focused_lane');
          this.callbacks.onFocusPoint(ref.focusPos);
          return;
        }
        this.callbacks.onFocusLane?.(lane);
      });
      edgePartial[lane] = {
        button: alertBtn,
        titleEl,
        subEl,
        lastKey: '',
        lastVisible: false,
        lastCritical: false,
        focusPos: null,
      };
    }
    this.edgeAlerts = edgePartial as Record<LaneId, EdgeAlertRefs>;

    // --- Top-center persistent tower breach & lane leak alert strip ---
    this.breachStripEl = document.createElement('div');
    this.breachStripEl.className = 'bl-hud-breach-strip';
    this.breachStripEl.dataset.testid = 'breach-strip';
    const breachPartial: Partial<Record<LaneId, BreachChipRefs>> = {};
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'bl-hud-breach-chip';
      chip.dataset.lane = lane;
      chip.dataset.state = 'hidden';
      const dot = document.createElement('span');
      dot.className = 'bl-hud-breach-dot';
      const mainEl = document.createElement('span');
      mainEl.className = 'bl-hud-breach-main';
      const subEl = document.createElement('span');
      subEl.className = 'bl-hud-breach-sub';
      chip.append(dot, mainEl, subEl);
      this.swallowPointerDown(chip);
      this.bindListener(chip, 'click', () => {
        chip.blur();
        this.callbacks.onFocusLane?.(lane);
      });
      this.breachStripEl.append(chip);
      breachPartial[lane] = { button: chip, mainEl, subEl, lastKey: '' };
    }
    this.breachChips = breachPartial as Record<LaneId, BreachChipRefs>;

    // --- Top-right status & quick actions ---
    const topRight = document.createElement('div');
    topRight.className = 'bl-hud-panel bl-hud-topright';
    this.swallowPointerDown(topRight);

    this.modeBadgeEl = document.createElement('div');
    this.modeBadgeEl.className = 'bl-hud-mode-badge';
    this.modeBadgeEl.dataset.testid = 'hud-mode-badge';

    const waveRow = document.createElement('div');
    waveRow.className = 'bl-hud-wave-row';
    this.waveLabelEl = document.createElement('span');
    this.waveLabelEl.className = 'bl-hud-wave-label';
    this.waveLabelEl.textContent = '第 1 / 5 波';
    this.phasePillEl = document.createElement('span');
    this.phasePillEl.className = 'bl-hud-phase-pill';
    this.phasePillEl.dataset.testid = 'hud-phase-pill';
    this.phasePillEl.textContent = '备战';
    waveRow.append(this.waveLabelEl, this.phasePillEl);

    const statsRow = document.createElement('div');
    statsRow.className = 'bl-hud-stats-row';
    this.goldEl = document.createElement('span');
    this.goldEl.className = 'bl-hud-stat-gold';
    this.goldEl.textContent = '金币 0';
    this.kdaEl = document.createElement('span');
    this.kdaEl.className = 'bl-hud-stat-kda';
    this.kdaEl.textContent = '击杀 0 / 补刀 0';
    statsRow.append(this.goldEl, this.kdaEl);

    this.beaconBlockEl = document.createElement('div');
    this.beaconBlockEl.className = this.callbacks.onFocusPoint
      ? 'bl-hud-beacon-block is-interactive'
      : 'bl-hud-beacon-block';
    this.beaconBlockEl.dataset.testid = 'hud-beacon-block';
    if (this.callbacks.onFocusPoint) {
      this.beaconBlockEl.title = '点击切镜回看烽火台';
      this.beaconBlockEl.setAttribute('role', 'button');
      this.swallowPointerDown(this.beaconBlockEl);
      this.bindListener(this.beaconBlockEl, 'click', () => {
        this.beaconBlockEl.blur();
        if (this.currentBeaconPos !== null) {
          this.notifyOnboardingAction('focused_lane');
          this.callbacks.onFocusPoint?.({
            x: this.currentBeaconPos.x,
            y: this.currentBeaconPos.y,
          });
        }
      });
    }
    const beaconHead = document.createElement('div');
    beaconHead.className = 'bl-hud-beacon-head';
    const beaconTitle = document.createElement('span');
    beaconTitle.textContent = '烽火台';
    this.beaconHpTextEl = document.createElement('span');
    this.beaconHpTextEl.textContent = '2500 / 2500';
    beaconHead.append(beaconTitle, this.beaconHpTextEl);

    const beaconTrack = document.createElement('div');
    beaconTrack.className = 'bl-hud-bar-track';
    this.beaconHpFillEl = document.createElement('div');
    this.beaconHpFillEl.className = 'bl-hud-bar-fill bl-hud-beacon-fill';
    this.beaconHpFillEl.style.width = '100%';
    beaconTrack.append(this.beaconHpFillEl);
    this.beaconBlockEl.append(beaconHead, beaconTrack);

    // --- Live 3-lane Tower HP & Rebuild status matrix ---
    const towerMatrixEl = document.createElement('div');
    towerMatrixEl.className = 'bl-hud-tower-matrix';
    const matrixHead = document.createElement('div');
    matrixHead.className = 'bl-hud-tower-matrix-head';
    const matrixTitle = document.createElement('span');
    matrixTitle.textContent = '防线塔血';
    this.towerSummaryEl = document.createElement('span');
    this.towerSummaryEl.textContent = '9 / 9';
    matrixHead.append(matrixTitle, this.towerSummaryEl);
    towerMatrixEl.append(matrixHead);

    const towerRowsPartial: Partial<Record<LaneId, HTMLDivElement>> = {};
    const towerLaneTagsPartial: Partial<Record<LaneId, HTMLSpanElement>> = {};
    const towerCellsPartial: Partial<Record<LaneId, Record<TowerTier, TowerCellRefs>>> = {};
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const row = document.createElement('div');
      row.className = 'bl-hud-tower-row';
      const laneTag = document.createElement('span');
      laneTag.className = 'bl-hud-tower-lane-tag';
      laneTag.textContent = LANE_LABELS[lane];
      row.append(laneTag);
      towerLaneTagsPartial[lane] = laneTag;

      const tierCells: Partial<Record<TowerTier, TowerCellRefs>> = {};
      for (let t = 0; t < TOWER_TIERS.length; t++) {
        const tier = TOWER_TIERS[t];
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'bl-hud-tower-cell';
        const fill = document.createElement('div');
        fill.className = 'bl-hud-tower-fill';
        fill.style.width = '100%';
        const text = document.createElement('div');
        text.className = 'bl-hud-tower-cell-text';
        text.textContent = TIER_SHORT_LABELS[tier];
        cell.append(fill, text);
        row.append(cell);
        const cellRef: TowerCellRefs = {
          cell,
          fill,
          text,
          towerId: null,
          towerPos: null,
          canRebuildNow: false,
          lastVisualCode: -1,
          lastClassCode: -1,
          lastText: TIER_SHORT_LABELS[tier],
          lastTitle: '',
          lastTitleMode: -1,
          lastTitleTowerId: null,
          lastTitleName: '',
          lastTitleLv: 0,
          lastTitlePct: -1,
          lastTitleHp: -1,
          lastTitleMaxHp: -1,
          lastTitleShield: -1,
          lastTitleShieldVisible: false,
          lastTitleTick: -99999,
          lastTitleWavesLeft: -1,
          lastTitleRuinedFlags: -1,
          lastTitleLeakCount: -1,
          lastPct: 100,
        };
        this.bindListener(cell, 'click', () => {
          cell.blur();
          if (cellRef.canRebuildNow && cellRef.towerId !== null) {
            this.callbacks.onRebuildTower?.(cellRef.towerId);
          } else if (cellRef.towerPos !== null && this.callbacks.onFocusPoint) {
            this.notifyOnboardingAction('focused_lane');
            this.callbacks.onFocusPoint(cellRef.towerPos);
          } else {
            this.callbacks.onFocusLane?.(lane);
          }
        });
        this.bindListener(cell, 'mouseenter', () => {
          this.setTowerWorkHoverSource('cell', cellRef);
        });
        this.bindListener(cell, 'mouseleave', () => {
          if (this.hoveredTowerWorkSource === 'cell' && this.hoveredTowerCellRef === cellRef) {
            this.setTowerWorkHoverSource('none', null);
          }
        });
        this.bindListener(cell, 'focus', () => {
          this.setTowerWorkHoverSource('cell', cellRef);
        });
        this.bindListener(cell, 'blur', () => {
          if (this.hoveredTowerWorkSource === 'cell' && this.hoveredTowerCellRef === cellRef) {
            this.setTowerWorkHoverSource('none', null);
          }
        });
        tierCells[tier] = cellRef;
      }

      towerMatrixEl.append(row);
      towerRowsPartial[lane] = row;
      towerCellsPartial[lane] = tierCells as Record<TowerTier, TowerCellRefs>;
    }
    this.towerRows = towerRowsPartial as Record<LaneId, HTMLDivElement>;
    this.towerLaneTags = towerLaneTagsPartial as Record<LaneId, HTMLSpanElement>;
    this.towerCells = towerCellsPartial as Record<LaneId, Record<TowerTier, TowerCellRefs>>;

    const actionsRow = document.createElement('div');
    actionsRow.className = 'bl-hud-actions-row';

    this.campBtn = document.createElement('button');
    this.campBtn.type = 'button';
    this.campBtn.className = this.callbacks.onToggleCamp
      ? 'bl-hud-btn is-primary'
      : 'bl-hud-btn is-hidden';
    this.campBtn.textContent = '营市·修塔 B';
    this.campBtn.title = '打开备战营市（买装备 / 修塔 / 升塔 / 重建）';
    this.bindListener(this.campBtn, 'click', () => {
      this.campBtn.blur();
      this.callbacks.onToggleCamp?.();
    });

    this.scoreboardBtn = document.createElement('button');
    this.scoreboardBtn.type = 'button';
    this.scoreboardBtn.className = this.callbacks.onToggleScoreboard
      ? 'bl-hud-btn'
      : 'bl-hud-btn is-hidden';
    this.scoreboardBtn.dataset.testid = 'hud-scoreboard-btn';
    this.scoreboardBtn.textContent = '战况 Tab';
    this.scoreboardBtn.title = '打开战内实时战况总览（不暂停战场，按 Tab 开关）';
    this.bindListener(this.scoreboardBtn, 'click', () => {
      this.scoreboardBtn.blur();
      this.callbacks.onToggleScoreboard?.();
    });

    this.startWaveBtn = document.createElement('button');
    this.startWaveBtn.type = 'button';
    this.startWaveBtn.className = 'bl-hud-btn is-primary';
    this.startWaveBtn.textContent = '提前开波 Space';
    this.bindListener(this.startWaveBtn, 'click', () => {
      this.startWaveBtn.blur();
      this.callbacks.onStartWaveEarly();
    });

    this.repairBtn = document.createElement('button');
    this.repairBtn.type = 'button';
    this.repairBtn.className = 'bl-hud-btn is-hidden';
    this.repairBtn.dataset.testid = 'hud-repair-btn';
    this.repairBtn.textContent = `修塔 ${this.repairCost}g H`;
    this.bindListener(this.repairBtn, 'click', () => {
      this.repairBtn.blur();
      if (this.currentRepairTowerId !== null) {
        this.callbacks.onRepairTower(this.currentRepairTowerId);
      }
    });
    this.bindListener(this.repairBtn, 'mouseenter', () => {
      this.setTowerWorkHoverSource('repair', null);
    });
    this.bindListener(this.repairBtn, 'mouseleave', () => {
      if (this.hoveredTowerWorkSource === 'repair') {
        this.setTowerWorkHoverSource('none', null);
      }
    });
    this.bindListener(this.repairBtn, 'focus', () => {
      this.setTowerWorkHoverSource('repair', null);
    });
    this.bindListener(this.repairBtn, 'blur', () => {
      if (this.hoveredTowerWorkSource === 'repair') {
        this.setTowerWorkHoverSource('none', null);
      }
    });

    this.rebuildBtn = document.createElement('button');
    this.rebuildBtn.type = 'button';
    this.rebuildBtn.className = 'bl-hud-btn is-hidden';
    this.rebuildBtn.textContent = `重建塔 ${this.rebuildCost}g`;
    this.bindListener(this.rebuildBtn, 'click', () => {
      this.rebuildBtn.blur();
      if (this.currentRebuildTowerId !== null) {
        this.callbacks.onRebuildTower?.(this.currentRebuildTowerId);
      } else if (this.currentRebuildFocusLane !== null) {
        this.callbacks.onFocusLane?.(this.currentRebuildFocusLane);
      }
    });
    this.bindListener(this.rebuildBtn, 'mouseenter', () => {
      this.setTowerWorkHoverSource('rebuild', null);
    });
    this.bindListener(this.rebuildBtn, 'mouseleave', () => {
      if (this.hoveredTowerWorkSource === 'rebuild') {
        this.setTowerWorkHoverSource('none', null);
      }
    });
    this.bindListener(this.rebuildBtn, 'focus', () => {
      this.setTowerWorkHoverSource('rebuild', null);
    });
    this.bindListener(this.rebuildBtn, 'blur', () => {
      if (this.hoveredTowerWorkSource === 'rebuild') {
        this.setTowerWorkHoverSource('none', null);
      }
    });

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'bl-hud-btn';
    this.muteBtn.textContent = '音效开 M';
    this.bindListener(this.muteBtn, 'click', () => {
      this.muteBtn.blur();
      this.callbacks.onToggleMute();
    });

    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = this.callbacks.onTogglePause
      ? 'bl-hud-btn'
      : 'bl-hud-btn is-hidden';
    this.pauseBtn.dataset.testid = 'hud-pause-btn';
    this.pauseBtn.textContent = '暂停 Esc';
    this.pauseBtn.title = '暂停战局并查看快捷键一览（Esc 或 P）';
    this.bindListener(this.pauseBtn, 'click', () => {
      this.pauseBtn.blur();
      this.callbacks.onTogglePause?.();
    });

    this.beastChipEl = document.createElement('button');
    this.beastChipEl.type = 'button';
    this.beastChipEl.className = 'bl-hud-beast-chip';
    this.beastChipEl.dataset.testid = 'beast-status-chip';
    this.beastChipLabelEl = document.createElement('span');
    this.beastChipMetaEl = document.createElement('span');
    this.beastChipMetaEl.className = 'bl-hud-beast-meta';
    this.beastChipEl.append(this.beastChipLabelEl, this.beastChipMetaEl);
    this.bindListener(this.beastChipEl, 'click', () => {
      this.beastChipEl.blur();
      if (this.currentBeastPos) {
        this.callbacks.onFocusPoint?.(this.currentBeastPos);
      }
    });

    this.altarChipEl = document.createElement('button');
    this.altarChipEl.type = 'button';
    this.altarChipEl.className = 'bl-hud-altar-chip';
    this.altarChipEl.dataset.testid = 'hud-altar-pill';
    this.altarChipLabelEl = document.createElement('span');
    this.altarChipMetaEl = document.createElement('span');
    this.altarChipMetaEl.className = 'bl-hud-altar-meta';
    this.altarChipEl.append(this.altarChipLabelEl, this.altarChipMetaEl);
    this.bindListener(this.altarChipEl, 'click', () => {
      this.altarChipEl.blur();
      if (this.currentAltarView) {
        this.callbacks.onFocusPoint?.(this.currentAltarView.pos);
      }
    });

    this.doctrineRowEl = document.createElement('div');
    this.doctrineRowEl.className = 'bl-hud-doctrine-row';
    this.doctrineRowEl.dataset.testid = 'hud-doctrine-row';

    actionsRow.append(
      this.campBtn,
      this.scoreboardBtn,
      this.startWaveBtn,
      this.repairBtn,
      this.rebuildBtn,
      this.muteBtn,
      this.pauseBtn,
    );
    topRight.append(
      this.modeBadgeEl,
      this.doctrineRowEl,
      waveRow,
      statsRow,
      this.beaconBlockEl,
      towerMatrixEl,
      this.altarChipEl,
      this.beastChipEl,
      actionsRow,
    );

    // --- Bottom-center hero status plate ---
    const heroPanel = document.createElement('div');
    heroPanel.className = 'bl-hud-panel bl-hud-hero';
    this.swallowPointerDown(heroPanel);

    const heroBadge = document.createElement('div');
    heroBadge.className = 'bl-hud-hero-badge';
    this.heroSvgHost = document.createElement('div');
    this.heroLvEl = document.createElement('div');
    this.heroLvEl.className = 'bl-hud-hero-lv';
    this.heroLvEl.textContent = '1';
    heroBadge.append(this.heroSvgHost, this.heroLvEl);

    const heroBody = document.createElement('div');
    heroBody.className = 'bl-hud-hero-body';

    const heroTop = document.createElement('div');
    heroTop.className = 'bl-hud-hero-top';
    this.heroNameEl = document.createElement('span');
    this.heroNameEl.className = 'bl-hud-hero-name';
    this.heroNameEl.textContent = '巡垣先锋';
    this.heroRespawnEl = document.createElement('span');
    this.heroRespawnEl.className = 'bl-hud-hero-respawn';
    heroTop.append(this.heroNameEl, this.heroRespawnEl);

    const xpTrack = document.createElement('div');
    xpTrack.className = 'bl-hud-xp-track';
    this.heroXpFillEl = document.createElement('div');
    this.heroXpFillEl.className = 'bl-hud-xp-fill';
    this.heroXpFillEl.style.width = '0%';
    xpTrack.append(this.heroXpFillEl);

    const hpMeter = document.createElement('div');
    hpMeter.className = 'bl-hud-meter';
    this.heroHpFillEl = document.createElement('div');
    this.heroHpFillEl.className = 'bl-hud-meter-hp';
    this.heroShieldFillEl = document.createElement('div');
    this.heroShieldFillEl.className = 'bl-hud-meter-shield';
    this.heroHpTextEl = document.createElement('div');
    this.heroHpTextEl.className = 'bl-hud-meter-text';
    hpMeter.append(this.heroHpFillEl, this.heroShieldFillEl, this.heroHpTextEl);

    const manaMeter = document.createElement('div');
    manaMeter.className = 'bl-hud-meter';
    this.heroManaFillEl = document.createElement('div');
    this.heroManaFillEl.className = 'bl-hud-meter-mana';
    this.heroManaTextEl = document.createElement('div');
    this.heroManaTextEl.className = 'bl-hud-meter-text';
    manaMeter.append(this.heroManaFillEl, this.heroManaTextEl);

    heroBody.append(heroTop, xpTrack, hpMeter, manaMeter);
    heroPanel.append(heroBadge, heroBody);

    // --- Live equipped finished-item passive telemetry capsules (5 pre-allocated pills) ---
    this.itemPassivesEl = document.createElement('div');
    this.itemPassivesEl.className = 'bl-hud-item-passives';
    this.itemPassivesEl.dataset.testid = 'hud-item-passives';
    this.swallowPointerDown(this.itemPassivesEl);
    const passivePillKeys = ['lifeline', 'unyielding', 'spellblade', 'volley', 'ambush'] as const;
    const passivePills: HTMLSpanElement[] = [];
    for (let i = 0; i < passivePillKeys.length; i++) {
      const pill = document.createElement('span');
      pill.className = 'bl-hud-item-passive-pill is-hidden';
      pill.dataset.passive = passivePillKeys[i];
      this.itemPassivesEl.append(pill);
      passivePills.push(pill);
    }
    this.itemPassivePills = passivePills;

    // --- Live player hero buff/debuff status capsules (5 pre-allocated pills, zero 60Hz GC) ---
    this.playerStatusesEl = document.createElement('div');
    this.playerStatusesEl.className = 'bl-hud-player-statuses';
    this.playerStatusesEl.dataset.testid = 'hud-player-statuses';
    this.swallowPointerDown(this.playerStatusesEl);
    const statusPills: HTMLSpanElement[] = [];
    for (let i = 0; i < PLAYER_STATUS_MAX_PILLS; i++) {
      const pill = document.createElement('span');
      pill.className = 'bl-hud-status-pill is-hidden';
      pill.dataset.kind = '';
      this.playerStatusesEl.append(pill);
      statusPills.push(pill);
    }
    this.playerStatusPills = statusPills;

    // --- Bottom-right skill cards + key hint ---
    const skillsWrap = document.createElement('div');
    skillsWrap.className = 'bl-hud-skills-wrap';

    const skillsRow = document.createElement('div');
    skillsRow.className = 'bl-hud-skills-row';

    const cardsBySlot: Partial<Record<SkillSlot, SkillCardRefs>> = {};
    for (let i = 0; i < skills.length; i++) {
      const spec = skills[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bl-hud-skill-card is-ready${spec.slot === 'R' ? ' is-ult' : ''}`;
      btn.dataset.slot = spec.slot;
      btn.dataset.testid = `hud-skill-${spec.slot.toLowerCase()}`;
      this.swallowPointerDown(btn);

      const topBar = document.createElement('div');
      topBar.className = 'bl-hud-skill-top';
      const keyBadge = document.createElement('span');
      keyBadge.className = 'bl-hud-skill-key';
      keyBadge.textContent = spec.slot === 'W' ? 'F' : spec.slot;
      const manaBadge = document.createElement('span');
      manaBadge.className = 'bl-hud-skill-mana';
      manaBadge.textContent = `${spec.manaCost}`;
      topBar.append(keyBadge, manaBadge);

      const nameEl = document.createElement('div');
      nameEl.className = 'bl-hud-skill-name';
      nameEl.textContent = spec.name;

      const cdMask = document.createElement('div');
      cdMask.className = 'bl-hud-skill-cd-mask';

      const cdText = document.createElement('div');
      cdText.className = 'bl-hud-skill-cd-text';

      btn.append(topBar, nameEl, cdMask, cdText);

      this.bindListener(btn, 'click', () => {
        btn.blur();
        this.callbacks.onCastSkill(spec.slot);
      });
      this.bindListener(btn, 'mouseenter', () => {
        this.callbacks.onSkillHover?.(spec.slot);
      });
      this.bindListener(btn, 'mouseleave', () => {
        this.callbacks.onSkillHover?.(null);
      });

      skillsRow.append(btn);
      cardsBySlot[spec.slot] = {
        spec,
        button: btn,
        manaBadge,
        nameEl,
        cdMask,
        cdText,
        freeCastOverride: false,
        nameOverride: null,
        lastDisplayName: spec.name,
        lastManaCost: spec.manaCost,
        lastReady: null,
        lastOnCdOrLocked: null,
        lastOom: null,
        lastJustUnlocked: null,
        lastJustReady: null,
        lastFreeRecast: null,
        lastCcLocked: null,
        lastCcOverlay: null,
        lastCcRoot: null,
        lastFallen: null,
        lastCdMaskTransform: '',
        lastCdText: '',
        lastCdMaskStep: -999,
        lastCdTextCode: -999,
      };
    }
    this.skillCards = cardsBySlot as Record<SkillSlot, SkillCardRefs>;

    const keyHint = document.createElement('div');
    keyHint.className = 'bl-hud-keyhint';
    const baseKeyHint = this.callbacks.onToggleCamp
      ? 'WASD 移动 · Q/F/E/R 技能 · H 修塔 · F1-F3 切镜 · B 营市'
      : 'WASD 移动 · 左键普攻 · Q / F / E / R 施法';
    keyHint.textContent = this.callbacks.onToggleScoreboard
      ? `${baseKeyHint} · Tab 战况`
      : baseKeyHint;
    skillsWrap.append(skillsRow, keyHint);

    // --- Center phase announcement banner ---
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'bl-hud-banner';
    this.bannerTitleEl = document.createElement('div');
    this.bannerTitleEl.className = 'bl-hud-banner-title';
    this.bannerSubEl = document.createElement('div');
    this.bannerSubEl.className = 'bl-hud-banner-sub';
    this.bannerEl.append(this.bannerTitleEl, this.bannerSubEl);

    // --- Victory / Defeat post-match settlement modal ---
    this.modalBackdropEl = document.createElement('div');
    this.modalBackdropEl.className = 'bl-hud-modal-backdrop';
    this.swallowPointerDown(this.modalBackdropEl);

    this.modalPanelEl = document.createElement('div');
    this.modalPanelEl.className = 'bl-hud-panel bl-hud-modal';
    this.modalPanelEl.dataset.testid = 'settlement-modal';

    const modalHead = document.createElement('div');
    modalHead.className = 'bl-hud-modal-head';
    const modalHeadLeft = document.createElement('div');
    modalHeadLeft.className = 'bl-hud-modal-head-left';
    const modalTitleRow = document.createElement('div');
    modalTitleRow.className = 'bl-hud-modal-title-row';
    this.modalTitleEl = document.createElement('div');
    this.modalTitleEl.className = 'bl-hud-modal-title';
    this.modalDifficultyEl = document.createElement('span');
    this.modalDifficultyEl.className = 'bl-hud-modal-diff-badge';
    this.modalDifficultyEl.dataset.testid = 'modal-difficulty-badge';
    this.modalDifficultyEl.textContent = '普通难度 · 标准守垣';
    modalTitleRow.append(this.modalTitleEl, this.modalDifficultyEl);
    this.modalSubEl = document.createElement('div');
    this.modalSubEl.className = 'bl-hud-modal-sub';
    this.modalDoctrinesEl = document.createElement('div');
    this.modalDoctrinesEl.className = 'bl-hud-modal-doctrines is-hidden';
    this.modalDoctrinesEl.dataset.testid = 'settlement-doctrines';
    this.modalDoctrinesEl.setAttribute('aria-label', '本局激活军策');
    modalHeadLeft.append(modalTitleRow, this.modalSubEl, this.modalDoctrinesEl);

    const grid = document.createElement('div');
    grid.className = 'bl-hud-modal-grid';
    this.modalWaveEl = this.createModalStatCell(grid, '波次');
    this.modalDurationEl = this.createModalStatCell(grid, '时长');
    this.modalKillsEl = this.createModalStatCell(grid, '击杀 / 补刀');
    this.modalGoldEl = this.createModalStatCell(grid, '总金币');
    modalHead.append(modalHeadLeft, grid);

    // Row 1: Per-lane defense cards
    this.modalDefenseEl = document.createElement('div');
    this.modalDefenseEl.className = 'bl-hud-modal-defense';
    this.modalDefenseEl.dataset.testid = 'modal-defense';
    const defenseHead = document.createElement('div');
    defenseHead.className = 'bl-hud-modal-section-head';
    this.modalDefenseTitleEl = document.createElement('span');
    this.modalDefenseTitleEl.textContent = '三路防线守御';
    this.modalMetaEl = document.createElement('span');
    this.modalMetaEl.className = 'bl-hud-modal-meta';
    defenseHead.append(this.modalDefenseTitleEl, this.modalMetaEl);

    this.modalLanesEl = document.createElement('div');
    this.modalLanesEl.className = 'bl-hud-modal-lanes';
    const modalLaneChipsPartial: Partial<Record<LaneId, HTMLDivElement>> = {};
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const chip = document.createElement('div');
      chip.className = 'bl-hud-modal-lane-chip';
      chip.dataset.lane = lane;
      chip.textContent = `${LANE_LABELS[lane]} 3/3`;
      this.modalLanesEl.append(chip);
      modalLaneChipsPartial[lane] = chip;
    }
    this.modalLaneChips = modalLaneChipsPartial as Record<LaneId, HTMLDivElement>;

    // Compact single-row wave-by-wave defense timeline strip inside the defense panel
    this.modalTimelineWrapEl = document.createElement('div');
    this.modalTimelineWrapEl.className = 'bl-hud-wave-timeline is-hidden';
    this.modalTimelineWrapEl.dataset.testid = 'modal-wave-timeline';

    const timelineHead = document.createElement('div');
    timelineHead.className = 'bl-hud-wave-timeline-head';
    const timelineTitleWrap = document.createElement('div');
    timelineTitleWrap.className = 'bl-hud-wave-timeline-title-wrap';
    this.modalTimelineTitleEl = document.createElement('span');
    this.modalTimelineTitleEl.className = 'bl-hud-wave-timeline-title';
    this.modalTimelineTitleEl.textContent = '20 波战况时间轴';
    this.modalTimelinePeakEl = document.createElement('span');
    this.modalTimelinePeakEl.className = 'bl-hud-wave-timeline-peak is-hidden';
    this.modalTimelinePeakEl.dataset.testid = 'modal-wave-timeline-peak';
    timelineTitleWrap.append(this.modalTimelineTitleEl, this.modalTimelinePeakEl);

    this.modalTimelineLegendEl = document.createElement('div');
    this.modalTimelineLegendEl.className = 'bl-hud-wave-timeline-legend';
    for (const [cls, txt] of [
      ['is-clean', '稳守'],
      ['is-tower-loss', '失塔'],
      ['is-beacon-hit', '伤烽火'],
    ] as const) {
      const item = document.createElement('span');
      item.className = 'bl-hud-wave-legend-item';
      const dot = document.createElement('span');
      dot.className = `bl-hud-wave-legend-dot ${cls}`;
      item.append(dot, document.createTextNode(txt));
      this.modalTimelineLegendEl.append(item);
    }
    for (const [cls, sym, txt] of [
      ['is-boss', '★', '首领'],
      ['is-beast', '◆', '巨兽'],
    ] as const) {
      const item = document.createElement('span');
      item.className = 'bl-hud-wave-legend-item';
      const mk = document.createElement('span');
      mk.className = `bl-hud-wave-legend-mark ${cls}`;
      mk.textContent = sym;
      item.append(mk, document.createTextNode(txt));
      this.modalTimelineLegendEl.append(item);
    }

    this.modalTimelineReadoutEl = document.createElement('span');
    this.modalTimelineReadoutEl.className = 'bl-hud-wave-timeline-readout';
    this.modalTimelineReadoutEl.dataset.testid = 'modal-wave-timeline-readout';
    timelineHead.append(
      timelineTitleWrap,
      this.modalTimelineLegendEl,
      this.modalTimelineReadoutEl,
    );

    this.modalTimelineGridEl = document.createElement('div');
    this.modalTimelineGridEl.className = 'bl-hud-wave-timeline-grid';
    this.modalTimelineGridEl.dataset.testid = 'modal-wave-timeline-grid';
    const showPipReadout = (ev: Event) => {
      let cur = ev.target as HTMLElement | null;
      let pip: HTMLElement | null =
        typeof cur?.closest === 'function'
          ? (cur.closest('[data-testid="wave-timeline-pip"]') as HTMLElement | null)
          : null;
      while (!pip && cur && cur !== this.modalTimelineGridEl) {
        if (cur.dataset?.testid === 'wave-timeline-pip') {
          pip = cur;
          break;
        }
        cur = cur.parentElement;
      }
      const tip = pip?.dataset?.tooltip;
      if (tip) {
        this.modalTimelineReadoutEl.textContent = tip;
        this.modalTimelineReadoutEl.classList.add('is-visible');
        this.modalTimelineLegendEl.classList.add('is-hidden');
      }
    };
    const clearPipReadout = () => {
      this.modalTimelineReadoutEl.textContent = '';
      this.modalTimelineReadoutEl.classList.remove('is-visible');
      this.modalTimelineLegendEl.classList.remove('is-hidden');
    };
    this.bindListener(this.modalTimelineGridEl, 'mouseover', showPipReadout);
    this.bindListener(this.modalTimelineGridEl, 'focusin', showPipReadout);
    this.bindListener(this.modalTimelineGridEl, 'mouseleave', clearPipReadout);
    this.bindListener(this.modalTimelineGridEl, 'focusout', clearPipReadout);

    this.modalTimelineWrapEl.append(timelineHead, this.modalTimelineGridEl);
    this.modalDefenseEl.append(defenseHead, this.modalLanesEl, this.modalTimelineWrapEl);

    // Row 2: Two-column core split (Heroes stats | Key moments & defeat diagnosis)
    const modalBody = document.createElement('div');
    modalBody.className = 'bl-hud-modal-body';

    this.modalHeroesEl = document.createElement('div');
    this.modalHeroesEl.className = 'bl-hud-modal-panel-box';
    this.modalHeroesEl.dataset.testid = 'modal-heroes';
    const heroesHead = document.createElement('div');
    heroesHead.className = 'bl-hud-modal-section-head';
    const heroesTitle = document.createElement('span');
    heroesTitle.textContent = '英雄战绩';
    const heroesLegend = document.createElement('div');
    heroesLegend.className = 'bl-hud-hero-legend';
    for (const [cls, txt] of [
      ['is-dmg', '输出'],
      ['is-taken', '承伤'],
      ['is-heal', '治疗/护盾'],
    ] as const) {
      const item = document.createElement('span');
      item.className = 'bl-hud-legend-item';
      const sw = document.createElement('span');
      sw.className = `bl-hud-legend-swatch ${cls}`;
      item.append(sw, document.createTextNode(txt));
      heroesLegend.append(item);
    }
    heroesHead.append(heroesTitle, heroesLegend);
    this.modalHeroRowsEl = document.createElement('div');
    this.modalHeroRowsEl.className = 'bl-hud-hero-rows';
    this.modalHeroesEl.append(heroesHead, this.modalHeroRowsEl);

    const momentsPanel = document.createElement('div');
    momentsPanel.className = 'bl-hud-modal-panel-box';
    momentsPanel.dataset.testid = 'modal-highlights';
    const momentsHead = document.createElement('div');
    momentsHead.className = 'bl-hud-modal-section-head';
    this.modalMomentsTitleEl = document.createElement('span');
    this.modalMomentsTitleEl.textContent = '本局关键时刻';
    momentsHead.append(this.modalMomentsTitleEl);
    this.modalMomentsEl = document.createElement('div');
    this.modalMomentsEl.className = 'bl-hud-moment-list';
    momentsPanel.append(momentsHead, this.modalMomentsEl);

    modalBody.append(this.modalHeroesEl, momentsPanel);

    // Row 3: Archive & badges progress strip
    this.modalProgressEl = document.createElement('div');
    this.modalProgressEl.className = 'bl-hud-modal-progress';
    this.modalProgressEl.dataset.testid = 'modal-progress';
    this.modalHighlightsEl = document.createElement('div');
    this.modalHighlightsEl.className = 'bl-hud-modal-highlights';
    this.modalBadgesEl = document.createElement('div');
    this.modalBadgesEl.className = 'bl-hud-modal-badges';
    this.modalCareerEl = document.createElement('div');
    this.modalCareerEl.className = 'bl-hud-modal-career';
    this.modalProgressEl.append(this.modalHighlightsEl, this.modalBadgesEl, this.modalCareerEl);

    // Footer: Seed + Copy + Actions
    const modalFooter = document.createElement('div');
    modalFooter.className = 'bl-hud-modal-footer';

    const seedWrap = document.createElement('div');
    seedWrap.className = 'bl-hud-modal-seed-wrap';
    this.modalSeedEl = document.createElement('div');
    this.modalSeedEl.className = 'bl-hud-modal-seed';
    this.modalCopySeedBtn = document.createElement('button');
    this.modalCopySeedBtn.type = 'button';
    this.modalCopySeedBtn.className = 'bl-hud-modal-copy-seed';
    this.modalCopySeedBtn.dataset.testid = 'settlement-copy-seed';
    this.modalCopySeedBtn.textContent = '复制种子';
    this.modalCopySeedBtn.title = '复制本局确定性种子号';
    this.bindListener(this.modalCopySeedBtn, 'click', () => {
      this.modalCopySeedBtn.blur();
      this.copyCurrentModalSeed();
    });
    seedWrap.append(this.modalSeedEl, this.modalCopySeedBtn);

    const modalActions = document.createElement('div');
    modalActions.className = 'bl-hud-modal-actions';

    if (this.callbacks.onRetrySameSeed) {
      const retrySameBtn = document.createElement('button');
      retrySameBtn.type = 'button';
      retrySameBtn.className = 'bl-hud-btn bl-hud-modal-restart';
      retrySameBtn.dataset.testid = 'settlement-retry-same-seed';
      retrySameBtn.title = '使用相同确定性种子与敌潮配置立刻重开本局';
      retrySameBtn.textContent = '同种子再战';
      this.bindListener(retrySameBtn, 'click', () => {
        retrySameBtn.blur();
        this.callbacks.onRetrySameSeed?.();
      });
      modalActions.append(retrySameBtn);
      this.modalRetrySameSeedBtn = retrySameBtn;
    } else {
      this.modalRetrySameSeedBtn = null;
    }

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'bl-hud-btn is-primary bl-hud-modal-restart';
    restartBtn.dataset.testid = 'settlement-restart';
    restartBtn.textContent = '再来一局';
    this.bindListener(restartBtn, 'click', () => {
      restartBtn.blur();
      this.callbacks.onRestart();
    });
    modalActions.append(restartBtn);

    if (this.callbacks.onChangeSquad) {
      const modalSquadBtn = document.createElement('button');
      modalSquadBtn.type = 'button';
      modalSquadBtn.className = 'bl-hud-btn bl-hud-modal-restart';
      modalSquadBtn.dataset.testid = 'modal-change-squad';
      modalSquadBtn.textContent = '更换阵容';
      this.bindListener(modalSquadBtn, 'click', () => {
        modalSquadBtn.blur();
        this.callbacks.onChangeSquad?.();
      });
      modalActions.append(modalSquadBtn);
    }

    modalFooter.append(seedWrap, modalActions);

    this.modalPanelEl.append(
      modalHead,
      this.modalDefenseEl,
      modalBody,
      this.modalProgressEl,
      modalFooter,
    );
    this.modalBackdropEl.append(this.modalPanelEl);

    // --- Bottom-left unobtrusive Wave 1-3 onboarding card ---
    this.onboardingEl = document.createElement('aside');
    this.onboardingEl.className = 'bl-hud-panel bl-hud-onboarding';
    this.onboardingEl.dataset.testid = 'onboarding-card';
    this.onboardingEl.setAttribute('aria-label', '新兵前三波指引');
    this.swallowPointerDown(this.onboardingEl);

    const obHead = document.createElement('div');
    obHead.className = 'bl-hud-onboarding-head';

    const obBadgeWrap = document.createElement('div');
    obBadgeWrap.className = 'bl-hud-onboarding-badge-wrap';
    this.onboardingBadgeEl = document.createElement('span');
    this.onboardingBadgeEl.className = 'bl-hud-onboarding-badge';
    this.onboardingProgEl = document.createElement('span');
    this.onboardingProgEl.className = 'bl-hud-onboarding-prog';
    obBadgeWrap.append(this.onboardingBadgeEl, this.onboardingProgEl);

    const obCtrls = document.createElement('div');
    obCtrls.className = 'bl-hud-onboarding-ctrls';
    this.onboardingCollapseBtn = document.createElement('button');
    this.onboardingCollapseBtn.type = 'button';
    this.onboardingCollapseBtn.className = 'bl-hud-onboarding-ctrl';
    this.onboardingCollapseBtn.dataset.testid = 'onboarding-collapse';
    this.onboardingCollapseBtn.textContent = '收起';
    this.bindListener(this.onboardingCollapseBtn, 'click', () => {
      this.onboardingCollapseBtn.blur();
      const nextCollapsed = !this.onboardingState.collapsed;
      setOnboardingCollapsed(this.onboardingState, nextCollapsed);
      this.onboardingEl.classList.toggle('is-collapsed', nextCollapsed);
      this.onboardingCollapseBtn.textContent = nextCollapsed ? '展开' : '收起';
      this.lastOnboardingKey = '';
    });

    this.onboardingDismissBtn = document.createElement('button');
    this.onboardingDismissBtn.type = 'button';
    this.onboardingDismissBtn.className = 'bl-hud-onboarding-ctrl';
    this.onboardingDismissBtn.dataset.testid = 'onboarding-dismiss';
    this.onboardingDismissBtn.title = '跳过新兵指引（后续对局不再弹出）';
    this.onboardingDismissBtn.textContent = '跳过';
    this.bindListener(this.onboardingDismissBtn, 'click', () => {
      this.onboardingDismissBtn.blur();
      this.initialOnboardingDismissed = true;
      dismissOnboardingGuide(this.onboardingState);
      this.currentOnboardingWorldCue = null;
      this.currentOnboardingCta = null;
      this.currentOnboardingCtaLane = null;
      this.lastOnboardingKey = 'hidden';
      this.onboardingEl.classList.remove('is-visible');
      this.applyOnboardingSpotlight(null, null);
      this.notifyOnboardingCompleteOnce();
    });
    obCtrls.append(this.onboardingCollapseBtn, this.onboardingDismissBtn);
    obHead.append(obBadgeWrap, obCtrls);

    const obBody = document.createElement('div');
    obBody.className = 'bl-hud-onboarding-body';
    this.onboardingTitleEl = document.createElement('div');
    this.onboardingTitleEl.className = 'bl-hud-onboarding-title';
    this.onboardingSubEl = document.createElement('div');
    this.onboardingSubEl.className = 'bl-hud-onboarding-sub';
    this.onboardingSubEl.dataset.testid = 'onboarding-subtitle';

    this.onboardingStepsEl = document.createElement('div');
    this.onboardingStepsEl.className = 'bl-hud-onboarding-steps';
    for (let i = 0; i < 2; i++) {
      const row = document.createElement('div');
      row.className = 'bl-hud-onboarding-step';
      const check = document.createElement('span');
      check.className = 'bl-hud-onboarding-check';
      const text = document.createElement('span');
      text.className = 'bl-hud-onboarding-step-text';
      const keyEl = document.createElement('span');
      keyEl.className = 'bl-hud-onboarding-key';
      row.append(check, text, keyEl);
      this.onboardingStepsEl.append(row);
      this.onboardingStepRows.push({ row, check, text, keyEl });
    }

    this.onboardingFootEl = document.createElement('div');
    this.onboardingFootEl.className = 'bl-hud-onboarding-foot';
    this.onboardingCtaBtn = document.createElement('button');
    this.onboardingCtaBtn.type = 'button';
    this.onboardingCtaBtn.className = 'bl-hud-btn is-primary';
    this.onboardingCtaBtn.dataset.testid = 'onboarding-cta';
    this.bindListener(this.onboardingCtaBtn, 'click', () => {
      this.onboardingCtaBtn.blur();
      if (this.currentOnboardingCta === 'start_wave') {
        this.callbacks.onStartWaveEarly();
      } else if (
        this.currentOnboardingCta === 'repair_tower' &&
        this.currentRepairTowerId !== null
      ) {
        this.callbacks.onRepairTower(this.currentRepairTowerId);
      } else if (
        this.currentOnboardingCta === 'focus_lane' &&
        this.currentOnboardingCtaLane !== null
      ) {
        this.callbacks.onFocusLane?.(this.currentOnboardingCtaLane);
      }
    });
    this.onboardingFootEl.append(this.onboardingCtaBtn);
    obBody.append(
      this.onboardingTitleEl,
      this.onboardingStepsEl,
      this.onboardingSubEl,
      this.onboardingFootEl,
    );
    this.onboardingEl.append(obHead, obBody);

    // --- Top-center milestone Boss HP bar ---
    this.bossBarEl = document.createElement('button');
    this.bossBarEl.type = 'button';
    this.bossBarEl.className = 'bl-hud-panel bl-hud-bossbar';
    this.bossBarEl.dataset.testid = 'boss-hp-bar';
    this.bossBarEl.title = '点击切镜聚焦首领所在分路';
    this.swallowPointerDown(this.bossBarEl);

    const bossHead = document.createElement('div');
    bossHead.className = 'bl-hud-bossbar-head';
    this.bossNameEl = document.createElement('span');
    this.bossNameEl.className = 'bl-hud-bossbar-name';
    this.bossMetaEl = document.createElement('span');
    this.bossMetaEl.className = 'bl-hud-bossbar-meta';
    bossHead.append(this.bossNameEl, this.bossMetaEl);

    const bossTrack = document.createElement('div');
    bossTrack.className = 'bl-hud-bossbar-track';
    this.bossHpFillEl = document.createElement('div');
    this.bossHpFillEl.className = 'bl-hud-bossbar-hp';
    this.bossShieldFillEl = document.createElement('div');
    this.bossShieldFillEl.className = 'bl-hud-bossbar-shield';
    bossTrack.append(this.bossHpFillEl, this.bossShieldFillEl);
    this.bossBarEl.append(bossHead, bossTrack);

    this.bindListener(this.bossBarEl, 'click', () => {
      this.bossBarEl.blur();
      if (this.currentBossLane) {
        this.callbacks.onFocusLane?.(this.currentBossLane);
      }
    });

    // --- Top-center compact upcoming-wave tactical intel strip (prep phase only) ---
    this.prepIntelEl = document.createElement('div');
    this.prepIntelEl.className = 'bl-hud-prep-intel';
    this.prepIntelEl.dataset.testid = 'hud-prep-intel';
    this.swallowPointerDown(this.prepIntelEl);

    this.prepIntelTitleEl = document.createElement('span');
    this.prepIntelTitleEl.className = 'bl-hud-prep-title';

    this.prepIntelPrimaryBtn = document.createElement('button');
    this.prepIntelPrimaryBtn.type = 'button';
    this.prepIntelPrimaryBtn.className = 'bl-hud-prep-lane-btn';
    this.prepIntelPrimaryBtn.dataset.testid = 'prep-intel-primary-lane';
    this.bindListener(this.prepIntelPrimaryBtn, 'click', () => {
      this.prepIntelPrimaryBtn.blur();
      if (this.upcomingWaveIntel) {
        this.callbacks.onFocusLane?.(this.upcomingWaveIntel.primaryLane);
      }
    });

    this.prepIntelBossBtn = document.createElement('button');
    this.prepIntelBossBtn.type = 'button';
    this.prepIntelBossBtn.className = 'bl-hud-prep-pill is-boss is-hidden';
    this.prepIntelBossBtn.dataset.testid = 'prep-intel-boss';
    this.bindListener(this.prepIntelBossBtn, 'click', () => {
      this.prepIntelBossBtn.blur();
      if (this.upcomingWaveIntel?.boss) {
        this.callbacks.onFocusLane?.(this.upcomingWaveIntel.boss.lane);
      }
    });

    this.prepIntelBeastBtn = document.createElement('button');
    this.prepIntelBeastBtn.type = 'button';
    this.prepIntelBeastBtn.className = 'bl-hud-prep-pill is-beast is-hidden';
    this.prepIntelBeastBtn.dataset.testid = 'prep-intel-beast';
    this.bindListener(this.prepIntelBeastBtn, 'click', () => {
      this.prepIntelBeastBtn.blur();
      if (this.upcomingWaveIntel?.beast) {
        this.callbacks.onFocusPoint?.(this.upcomingWaveIntel.beast.pos);
      }
    });

    this.prepIntelAltarBtn = document.createElement('button');
    this.prepIntelAltarBtn.type = 'button';
    this.prepIntelAltarBtn.className = 'bl-hud-prep-pill is-altar is-hidden';
    this.prepIntelAltarBtn.dataset.testid = 'prep-intel-altar';
    this.bindListener(this.prepIntelAltarBtn, 'click', () => {
      this.prepIntelAltarBtn.blur();
      this.callbacks.onFocusPoint?.(TWIN_ALTAR_SPEC.pos);
    });

    this.prepIntelSepEl = document.createElement('span');
    this.prepIntelSepEl.className = 'bl-hud-prep-sep';

    const threatsWrap = document.createElement('div');
    threatsWrap.className = 'bl-hud-prep-threats';
    const threatEls: HTMLSpanElement[] = [];
    for (let i = 0; i < 3; i++) {
      const chip = document.createElement('span');
      chip.className = 'bl-hud-prep-threat is-hidden';
      threatsWrap.append(chip);
      threatEls.push(chip);
    }
    this.prepIntelThreatEls = threatEls;

    this.prepIntelEl.append(
      this.prepIntelTitleEl,
      this.prepIntelPrimaryBtn,
      this.prepIntelBossBtn,
      this.prepIntelBeastBtn,
      this.prepIntelAltarBtn,
      this.prepIntelSepEl,
      threatsWrap,
    );

    this.root.append(
      minimapWrap,
      this.breachStripEl,
      this.prepIntelEl,
      this.bossBarEl,
      topRight,
      this.edgeAlerts.left.button,
      this.edgeAlerts.mid.button,
      this.edgeAlerts.right.button,
      this.onboardingEl,
      this.playerStatusesEl,
      this.itemPassivesEl,
      heroPanel,
      skillsWrap,
      this.bannerEl,
      this.modalBackdropEl,
    );
    host.append(this.root);
  }

  setHeroSkills(skills: readonly SkillCardSpec[]): void {
    if (this.destroyed) {
      return;
    }
    for (let i = 0; i < skills.length; i++) {
      const spec = skills[i];
      const refs = this.skillCards[spec.slot];
      if (!refs) continue;
      refs.spec = spec;
      refs.freeCastOverride = false;
      refs.nameOverride = null;
      refs.lastDisplayName = spec.name;
      refs.nameEl.textContent = spec.name;
      refs.lastManaCost = spec.manaCost;
      refs.manaBadge.textContent = `${spec.manaCost}`;
      refs.lastFreeRecast = false;
      refs.button.classList.remove('is-free-recast');
      this.prevCooldownTicks[spec.slot] = 0;
      this.skillReadyFlashUntilTick[spec.slot] = -1;
      refs.lastJustReady = false;
      refs.button.classList.remove('is-just-ready');
      refs.lastCdMaskStep = -999;
      refs.lastCdTextCode = -999;
      this.observedMaxCdTicks[spec.slot] = Math.round(spec.fallbackCooldownSec * SIM_TICK_RATE);
    }
  }

  setSkillSlotOverride(slot: SkillSlot, freeCast: boolean, nameOverride?: string): void {
    if (this.destroyed) {
      return;
    }
    const refs = this.skillCards[slot];
    if (!refs) {
      return;
    }
    refs.freeCastOverride = freeCast;
    refs.nameOverride = nameOverride && nameOverride.trim() !== '' ? nameOverride : null;
  }

  flashSkillCastRejected(slot: SkillSlot, reason: SkillCastRejectReason): void {
    if (this.destroyed) {
      return;
    }
    const refs = this.skillCards[slot];
    if (!refs) {
      return;
    }
    let rejectClass: 'is-reject-oom' | 'is-reject-cc' | 'is-reject-cd';
    switch (reason) {
      case 'oom':
        rejectClass = 'is-reject-oom';
        break;
      case 'cc':
      case 'root':
      case 'fallen':
        rejectClass = 'is-reject-cc';
        break;
      case 'cd':
      case 'locked':
        rejectClass = 'is-reject-cd';
        break;
    }
    const prevTimer = this.skillRejectTimers[slot];
    if (prevTimer !== null) {
      clearTimeout(prevTimer);
      this.skillRejectTimers[slot] = null;
    }
    this.skillReadyFlashUntilTick[slot] = -1;
    refs.lastJustReady = false;
    refs.button.classList.remove('is-just-ready', 'is-reject-oom', 'is-reject-cc', 'is-reject-cd');
    refs.button.classList.add(rejectClass);
    this.skillRejectTimers[slot] = setTimeout(() => {
      this.skillRejectTimers[slot] = null;
      if (!this.destroyed) {
        refs.button.classList.remove('is-reject-oom', 'is-reject-cc', 'is-reject-cd');
      }
    }, SKILL_REJECT_FLASH_MS);
  }

  private clearAllSkillRejectFeedback(): void {
    for (let i = 0; i < SKILL_SLOTS.length; i++) {
      const slot = SKILL_SLOTS[i];
      const timer = this.skillRejectTimers[slot];
      if (timer !== null) {
        clearTimeout(timer);
        this.skillRejectTimers[slot] = null;
      }
      this.skillCards[slot]?.button.classList.remove(
        'is-reject-oom',
        'is-reject-cc',
        'is-reject-cd',
      );
    }
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }
    this.lastAnnouncedPhaseKey = '';
    this.campOpen = false;
    this.lastCampBtnText = '营市·修塔 B';
    this.lastShopReady = false;
    this.campBtn.textContent = '营市·修塔 B';
    this.campBtn.classList.remove('is-shop-ready');
    this.scoreboardBtn.textContent = '战况 Tab';
    this.scoreboardBtn.classList.remove('is-primary');
    this.pauseBtn.textContent = '暂停 Esc';
    this.pauseBtn.classList.remove('is-primary');
    this.currentRepairTowerId = null;
    this.currentRebuildTowerId = null;
    this.currentRebuildPreviewTowerId = null;
    this.currentRebuildPreviewKind = null;
    this.setTowerWorkHoverSource('none', null);
    this.lastRepairBtnText = '';
    this.matchDifficulty = DEFAULT_DIFFICULTY;
    this.currentAltarView = null;
    this.lastAltarChipKey = '';
    this.lastAltarModeCode = -1;
    this.lastAltarDisplayNum = Number.NaN;
    this.altarChipEl.className = 'bl-hud-altar-chip';
    this.lastRepairBtnTitle = '';
    this.currentRebuildTowerId = null;
    this.currentRebuildFocusLane = null;
    this.lastRebuildBtnText = '';
    this.lastRebuildBtnTitle = '';
    this.minimapFrameSkip = 0;
    this.minimapPriorityEnemies.length = 0;
    this.minimapChannelingIds.clear();
    this.minimapSkillRangeActive = false;
    this.minimapSkillRangeHasTarget = false;
    this.endMinimapDrag(false);
    this.minimapPingPos = null;
    this.minimapPingTick = -99999;
    this.currentBeaconPos = null;
    this.lastBeaconHitTick = -999999;
    this.lastBeaconUnderAttack = false;
    this.beaconBlockEl.classList.remove('is-under-attack');
    this.lastObservedTick = 0;
    this.lastObservedPhase = 'prep';
    this.lastWaveNum = Number.NaN;
    this.lastMaxWavesNum = Number.NaN;
    this.lastPhaseCode = -1;
    this.lastPhaseSecLeft = -1;
    this.lastPhaseEnemyCount = -1;
    this.lastGoldFloor = Number.NaN;
    this.lastKillsCount = Number.NaN;
    this.lastLastHitsCount = Number.NaN;
    this.lastBeaconHpCeil = -1;
    this.lastBeaconMaxHpCeil = -1;
    this.lastBeaconHalfPct = -1;
    this.lastTowerSummaryLiving = -1;
    this.lastTowerSummaryTotal = -1;
    this.lastTowerSummaryRebuilding = -1;
    this.lastTowerSummaryRuined = -1;
    this.lastHeroBadgeSilhouette = '';
    this.lastHeroBadgeAccent = Number.NaN;
    this.lastHeroLvNum = Number.NaN;
    this.lastHeroRespawning = null;
    this.lastHeroRespawnVal = Number.NaN;
    this.lastHeroXpHalfPct = -1;
    this.lastHeroHpHalfPct = -1;
    this.lastHeroShieldHalfPct = -1;
    this.lastHeroHpCeil = -1;
    this.lastHeroShieldCeil = -1;
    this.lastHeroMaxHpCeil = -1;
    this.lastHeroManaHalfPct = -1;
    this.lastHeroManaFloor = -1;
    this.lastHeroMaxManaFloor = -1;
    this.lastCachedAlerts = null;
    this.minimapDirty = false;
    this.lastViewportPresent = false;
    this.lastViewportX = Number.NaN;
    this.lastViewportY = Number.NaN;
    this.lastViewportW = Number.NaN;
    this.lastViewportH = Number.NaN;
    this.lastPhaseText = '';
    this.lastPhaseIsWave = null;
    this.lastPhaseIsCleanup = null;
    this.lastPhaseIsPrepUrgent = null;
    this.phasePillEl.textContent = '备战';
    this.phasePillEl.classList.remove('is-wave', 'is-cleanup', 'is-prep-urgent');
    this.lastTopRightActionMask = -1;
    this.lastLaneChromeMask = -1;
    this.hasLastItemPassivesSnapshot = false;
    this.lastItemPassivesUsedExplicitStats = false;
    this.playerMaxHp = Number.NaN;
    this.playerAbilityPower = Number.NaN;
    this.playerHasEmberBlessing = false;
    this.lastItemPassivesKey = '';
    this.lastItemPassivesNums.fill(-999);
    this.itemPassivesVisible = false;
    this.itemPassivesEl.classList.remove('is-visible');
    for (let i = 0; i < this.itemPassivePills.length; i++) {
      this.itemPassivePills[i].className = 'bl-hud-item-passive-pill is-hidden';
      this.itemPassivePills[i].textContent = '';
      this.itemPassivePills[i].title = '';
    }
    this.lastPlayerStatusCount = 0;
    this.lastPlayerStatusesKey = '';
    this.playerStatusesEl.classList.remove('is-visible', 'has-item-passives');
    for (let i = 0; i < this.playerStatusPills.length; i++) {
      this.playerStatusPills[i].className = 'bl-hud-status-pill is-hidden';
      this.playerStatusPills[i].dataset.kind = '';
      this.playerStatusPills[i].textContent = '';
      this.playerStatusPills[i].title = '';
    }
    resetLaneAlertTracker(this.laneAlertTracker);
    this.towerMatrixUnitsScratch.fill(null);
    this.lastTowerSummaryText = '';
    for (let l = 0; l < ALL_LANES.length; l++) {
      const lane = ALL_LANES[l];
      this.towerLaneTags[lane].classList.remove('is-leaking');
      this.lanePills[lane].classList.remove('is-pressure', 'is-critical');
      this.lastLanePillText[lane] = '';
      this.lastLanePillPressure[lane] = false;
      this.lastLanePillCritical[lane] = false;
      this.lastTowerRowHidden[lane] = null;
      this.lastTowerLaneLeaking[lane] = null;
      this.prevLeakingByLane[lane] = false;
      this.lastLeakAlertTickByLane[lane] = -99999;
      for (let t = 0; t < TOWER_TIERS.length; t++) {
        const tier = TOWER_TIERS[t];
        const cellRef = this.towerCells[lane][tier];
        cellRef.towerId = null;
        cellRef.towerPos = null;
        cellRef.canRebuildNow = false;
        cellRef.lastVisualCode = -1;
        cellRef.lastClassCode = -1;
        cellRef.lastTitleMode = -1;
        cellRef.lastTitleTowerId = null;
        cellRef.lastTitleName = '';
        cellRef.lastTitleLv = 0;
        cellRef.lastTitlePct = -1;
        cellRef.lastTitleHp = -1;
        cellRef.lastTitleMaxHp = -1;
        cellRef.lastTitleShield = -1;
        cellRef.lastTitleShieldVisible = false;
        cellRef.lastTitleTick = -99999;
        cellRef.lastTitleWavesLeft = -1;
        cellRef.lastTitleRuinedFlags = -1;
        cellRef.lastTitleLeakCount = -1;
        cellRef.lastTitle = '';
        cellRef.cell.title = '';
        cellRef.lastPct = 100;
        cellRef.fill.style.width = '100%';
        cellRef.fill.classList.remove('is-warn', 'is-low', 'is-building');
        cellRef.lastText = TIER_SHORT_LABELS[tier];
        cellRef.text.textContent = TIER_SHORT_LABELS[tier];
        cellRef.cell.classList.remove(
          'is-hidden',
          'is-ruined',
          'is-rebuildable',
          'is-affordable',
          'is-building',
          'is-danger',
          'is-leaking',
          'is-lv2',
          'is-lv3',
        );
      }
    }
    this.clearAllSkillRejectFeedback();
    for (let i = 0; i < SKILL_SLOTS.length; i++) {
      const slot = SKILL_SLOTS[i];
      this.prevCooldownTicks[slot] = 0;
      this.prevSkillLocked[slot] = null;
      this.skillUnlockFlashUntilTick[slot] = -1;
      this.skillReadyFlashUntilTick[slot] = -1;
      const cardRef = this.skillCards[slot];
      cardRef.freeCastOverride = false;
      cardRef.nameOverride = null;
      if (cardRef.lastDisplayName !== cardRef.spec.name) {
        cardRef.lastDisplayName = cardRef.spec.name;
        cardRef.nameEl.textContent = cardRef.spec.name;
      }
      if (cardRef.lastManaCost !== cardRef.spec.manaCost) {
        cardRef.lastManaCost = cardRef.spec.manaCost;
        cardRef.manaBadge.textContent = `${cardRef.spec.manaCost}`;
      }
      cardRef.lastFreeRecast = null;
      cardRef.button.classList.remove('is-free-recast');
      cardRef.lastJustUnlocked = null;
      cardRef.button.classList.remove('is-just-unlocked');
      cardRef.lastJustReady = null;
      cardRef.button.classList.remove('is-just-ready');
      cardRef.lastReady = null;
      cardRef.lastOnCdOrLocked = null;
      cardRef.lastOom = null;
      cardRef.lastCcLocked = null;
      cardRef.lastCcOverlay = null;
      cardRef.lastCcRoot = null;
      cardRef.lastFallen = null;
      cardRef.lastCdMaskTransform = '';
      cardRef.lastCdText = '';
      cardRef.lastCdMaskStep = -999;
      cardRef.lastCdTextCode = -999;
      cardRef.button.classList.remove(
        'is-cd',
        'is-oom',
        'is-cc-locked',
        'is-cc-overlay',
        'is-cc-root',
        'is-fallen',
      );
      cardRef.cdMask.style.transform = 'scaleY(0)';
      cardRef.cdText.textContent = '';
      this.observedMaxCdTicks[slot] = Math.round(
        this.skillCards[slot].spec.fallbackCooldownSec * SIM_TICK_RATE,
      );
    }
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const edgeRef = this.edgeAlerts[lane];
      edgeRef.button.classList.remove('is-visible', 'is-critical');
      edgeRef.lastKey = '';
      edgeRef.lastVisible = false;
      edgeRef.lastCritical = false;
      edgeRef.focusPos = null;
      const chipRef = this.breachChips[lane];
      chipRef.button.classList.remove('is-visible', 'is-leaking', 'is-rebuilding');
      chipRef.button.dataset.state = 'hidden';
      chipRef.lastKey = '';
    }
    this.breachStripEl.classList.remove('is-visible', 'is-compact');
    this.root.classList.remove(
      'has-breach-strip',
      'has-boss-bar',
      'has-top-edge-alert',
      'has-prep-intel',
    );
    this.bossBarEl.classList.remove('is-visible', 'is-shielded');
    this.currentBossLane = null;
    this.lastBossVisible = null;
    this.lastBossShielded = null;
    this.lastBossNameShielded = null;
    this.lastBossId = null;
    this.lastBossRawName = '';
    this.lastBossLaneTag = '';
    this.lastBossHp = -1;
    this.lastBossMaxHp = -1;
    this.lastBossShield = -1;
    this.lastBossHpPctQ = -1;
    this.lastBossShieldPctQ = -1;
    this.lastBossName = '';
    this.lastBossMeta = '';
    this.lastBossHpWidth = '';
    this.lastBossShieldLeft = '';
    this.lastBossShieldWidth = '';
    this.upcomingWaveIntel = null;
    this.lastPrepIntelKey = '';
    this.prepIntelEl.classList.remove('is-visible', 'is-boss-wave');
    this.beastChipEl.classList.remove('is-visible', 'is-buff');
    this.currentBeastPos = null;
    this.lastBeastChipKey = '';
    this.doctrineRowEl.classList.remove('is-visible');
    this.doctrineRowEl.textContent = '';
    this.lastDoctrineRowKey = '';
    this.hasGroveHunterDoctrine = false;
    this.activeDoctrinesScratch.length = 0;
    this.rebuiltTowerLabelsScratch.length = 0;
    this.destroyedTowerLabelsScratch.length = 0;
    resetOnboardingGuideState(this.onboardingState);
    if (this.initialOnboardingDismissed) {
      dismissOnboardingGuide(this.onboardingState);
    }
    this.currentOnboardingCta = null;
    this.currentOnboardingCtaLane = null;
    this.currentOnboardingWorldCue = null;
    this.onboardingCompletionNotified = this.initialOnboardingDismissed;
    this.lastOnboardingKey = this.initialOnboardingDismissed ? 'hidden' : '';
    this.lastObservedWave = 1;
    this.onboardingEl.classList.remove('is-visible', 'is-collapsed', 'is-complete');
    this.onboardingSubEl.classList.remove('is-visible');
    this.onboardingSubEl.textContent = '';
    this.applyOnboardingSpotlight(null, null);
    this.setRunModeBadge(null);
    this.lastEndModalView = null;
    this.setSettlementSummary(null);
    this.matchBossesSlain = 0;
    this.matchBeastsSlain = 0;
    this.matchMutator = DEFAULT_MUTATOR;
    this.currentModalSeed = null;
    this.clearCopySeedFeedback();
    this.lastEndModalKey = '';
    this.modalBackdropEl.classList.remove('is-open');
    this.hideBanner();
  }

  setCanRetrySameSeed(canRetry: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.canRetrySameSeed = canRetry;
    this.modalRetrySameSeedBtn?.classList.toggle('is-hidden', !canRetry);
  }

  private clearCopySeedFeedback(): void {
    if (this.copySeedTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.copySeedTimer);
    }
    this.copySeedTimer = null;
    this.modalCopySeedBtn.textContent = '复制种子';
    this.modalCopySeedBtn.classList.remove('is-copied');
  }

  private copyCurrentModalSeed(): void {
    if (this.destroyed || this.currentModalSeed === null) {
      return;
    }
    const seedText = String(this.currentModalSeed);
    const showCopied = (): void => {
      if (this.destroyed) {
        return;
      }
      if (this.copySeedTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(this.copySeedTimer);
      }
      this.modalCopySeedBtn.textContent = '已复制 ✓';
      this.modalCopySeedBtn.classList.add('is-copied');
      if (typeof window !== 'undefined') {
        this.copySeedTimer = window.setTimeout(() => {
          this.copySeedTimer = null;
          if (!this.destroyed) {
            this.modalCopySeedBtn.textContent = '复制种子';
            this.modalCopySeedBtn.classList.remove('is-copied');
          }
        }, 1800);
      }
    };
    const fallbackCopy = (): void => {
      if (typeof document === 'undefined' || !document.body) {
        return;
      }
      const ta = document.createElement('textarea');
      ta.value = seedText;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.append(ta);
      let copied = false;
      try {
        ta.select();
        copied = document.execCommand?.('copy') === true;
      } catch {
        copied = false;
      } finally {
        ta.remove();
      }
      if (copied) {
        showCopied();
      }
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(seedText).then(showCopied, fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  setMatchCounters(counters: { readonly bossesSlain: number; readonly beastsSlain: number }): void {
    if (this.destroyed) {
      return;
    }
    const nextBosses = Math.max(0, Math.trunc(counters.bossesSlain));
    const nextBeasts = Math.max(0, Math.trunc(counters.beastsSlain));
    if (nextBosses !== this.matchBossesSlain || nextBeasts !== this.matchBeastsSlain) {
      this.matchBossesSlain = nextBosses;
      this.matchBeastsSlain = nextBeasts;
      this.lastEndModalKey = '';
    }
  }

  setRunModeBadge(label: string | null): void {
    if (this.destroyed) {
      return;
    }
    if (!label) {
      this.modeBadgeEl.textContent = '';
      this.modeBadgeEl.classList.remove('is-visible');
      return;
    }
    this.modeBadgeEl.textContent = label;
    this.modeBadgeEl.classList.add('is-visible');
  }

  setMatchDifficulty(difficulty: GameDifficulty): void {
    if (this.destroyed) {
      return;
    }
    this.matchDifficulty = parseDifficulty(difficulty);
    this.lastEndModalKey = '';
  }

  setMatchMutator(mutator: BattlefieldMutatorId): void {
    if (this.destroyed) {
      return;
    }
    this.matchMutator = parseMutator(mutator);
    this.lastEndModalKey = '';
    this.lastBeastChipKey = '';
    this.lastPrepIntelKey = '';
  }

  private getEffectiveBeastBuffSeconds(): number {
    const mutMult = getMutatorConfig(this.matchMutator).beastBuffDurationMult;
    const docMult = this.hasGroveHunterDoctrine
      ? DOCTRINE_PARAMS.groveBeastBuffDurationMult
      : 1;
    return Math.round(60 * mutMult * docMult);
  }

  setTowerRepairProfile(cost: number, heal: number): void {
    if (this.destroyed) {
      return;
    }
    const nextCost = Number.isFinite(cost) && cost > 0 ? Math.round(cost) : DEFAULT_REPAIR_COST;
    const nextHeal = Number.isFinite(heal) && heal > 0 ? Math.round(heal) : 350;
    if (nextCost === this.repairCost && nextHeal === this.repairHeal) {
      return;
    }
    this.repairCost = nextCost;
    this.repairHeal = nextHeal;
    this.lastRepairBtnText = '';
    this.lastRepairBtnTitle = '';
    this.lastOnboardingKey = '';
  }

  setUpcomingWaveIntel(intel: UpcomingWaveIntel | null): void {
    if (this.destroyed) {
      return;
    }
    this.upcomingWaveIntel = intel;
    this.syncPrepIntelBar(this.lastObservedPhase);
  }

  private syncPrepIntelBar(phase: GamePhase): void {
    const activeIntel = phase === 'prep' ? this.upcomingWaveIntel : null;
    if (!activeIntel) {
      if (this.lastPrepIntelKey !== 'hidden') {
        this.lastPrepIntelKey = 'hidden';
        this.prepIntelEl.classList.remove('is-visible', 'is-boss-wave');
        this.root.classList.remove('has-prep-intel');
      }
      return;
    }

    const visibleThreats = activeIntel.threats.slice(0, 3);
    const threatSig = visibleThreats.map((t) => `${t.id}:${t.label}:${t.tone}`).join(',');
    const beastBuffSec = this.getEffectiveBeastBuffSeconds();
    const key = `${activeIntel.wave}/${activeIntel.maxWaves}|${activeIntel.mapId}|${activeIntel.primaryLane}|${activeIntel.totalSquads}|${activeIntel.boss ? `${activeIntel.boss.id}:${activeIntel.boss.lane}` : ''}|${activeIntel.beast ? `${activeIntel.beast.id}:${activeIntel.beast.lairName}:${activeIntel.beast.pos.x},${activeIntel.beast.pos.y}:${beastBuffSec}` : ''}|${activeIntel.altarContestActive ? 1 : 0}|${activeIntel.altarDoubleWave ? 1 : 0}|${threatSig}`;
    if (key === this.lastPrepIntelKey) {
      return;
    }
    this.lastPrepIntelKey = key;

    this.prepIntelEl.classList.add('is-visible');
    this.prepIntelEl.classList.toggle('is-boss-wave', activeIntel.boss !== null);
    this.root.classList.add('has-prep-intel');

    this.prepIntelTitleEl.textContent = `第 ${activeIntel.wave} 波敌情`;
    this.prepIntelTitleEl.title = `共 ${activeIntel.totalSquads} 组夜潮梯队`;

    const primaryVerb = activeIntel.mapId === 'twin_altar' ? '主压' : '主攻';
    const primaryLabel = LANE_LABELS[activeIntel.primaryLane];
    this.prepIntelPrimaryBtn.textContent = `${primaryVerb} · ${primaryLabel} ▸`;
    this.prepIntelPrimaryBtn.title = `点击切镜巡视第 ${activeIntel.wave} 波${primaryVerb}分路（${primaryLabel}）`;

    if (activeIntel.boss) {
      this.prepIntelBossBtn.classList.remove('is-hidden');
      this.prepIntelBossBtn.textContent = `首领 · ${activeIntel.boss.name}`;
      this.prepIntelBossBtn.title = `${activeIntel.boss.name}（${activeIntel.boss.title}）将沿${LANE_LABELS[activeIntel.boss.lane]}强推 · 点击切镜`;
    } else {
      this.prepIntelBossBtn.classList.add('is-hidden');
    }

    if (activeIntel.beast) {
      this.prepIntelBeastBtn.classList.remove('is-hidden');
      this.prepIntelBeastBtn.textContent = `巨兽 · ${activeIntel.beast.name}（${activeIntel.beast.lairName}）▸`;
      this.prepIntelBeastBtn.title = `${activeIntel.beast.name}将在${activeIntel.beast.lairName}苏醒（击杀获全队 ${beastBuffSec} 秒星林夜佑）· 点击切镜`;
    } else {
      this.prepIntelBeastBtn.classList.add('is-hidden');
    }

    if (activeIntel.altarContestActive) {
      this.prepIntelAltarBtn.classList.remove('is-hidden');
      this.prepIntelAltarBtn.textContent = '星渊古坛开争 ▸';
      this.prepIntelAltarBtn.title = activeIntel.altarDoubleWave
        ? '中央「星渊古坛」本波将迎来双轮突袭争夺 · 点击切镜'
        : '中央「星渊古坛」本波开启争夺 · 点击切镜';
    } else {
      this.prepIntelAltarBtn.classList.add('is-hidden');
    }

    this.prepIntelSepEl.classList.toggle('is-hidden', visibleThreats.length === 0);
    for (let i = 0; i < this.prepIntelThreatEls.length; i++) {
      const chip = this.prepIntelThreatEls[i];
      const tag = visibleThreats[i];
      if (!tag) {
        chip.className = 'bl-hud-prep-threat is-hidden';
        chip.textContent = '';
        chip.title = '';
      } else {
        chip.className =
          tag.tone === 'warn' ? 'bl-hud-prep-threat is-warn' : 'bl-hud-prep-threat';
        chip.textContent = tag.label;
        chip.title = tag.hint;
      }
    }
  }

  setMinimapSkillRangePreview(preview: MinimapSkillRangePreview | null): void {
    if (this.destroyed) {
      return;
    }
    if (
      !preview ||
      !Number.isFinite(preview.range) ||
      preview.range < MINIMAP_LONG_RANGE_THRESHOLD
    ) {
      if (this.minimapSkillRangeActive) {
        this.minimapSkillRangeActive = false;
        this.minimapSkillRangeHasTarget = false;
        this.minimapFrameSkip = 0;
        this.minimapDirty = true;
      }
      return;
    }
    const nextColor =
      typeof preview.colorHex === 'string' && preview.colorHex.length > 0
        ? preview.colorHex
        : '#a3e635';
    const nextAoe =
      typeof preview.aoeRadius === 'number' && Number.isFinite(preview.aoeRadius) && preview.aoeRadius > 0
        ? preview.aoeRadius
        : 0;
    const hasTarget =
      preview.targetPos !== null &&
      preview.targetPos !== undefined &&
      Number.isFinite(preview.targetPos.x) &&
      Number.isFinite(preview.targetPos.y);
    const nextTx = hasTarget ? preview.targetPos!.x : 0;
    const nextTy = hasTarget ? preview.targetPos!.y : 0;
    const changed =
      !this.minimapSkillRangeActive ||
      this.minimapSkillRangeVal !== preview.range ||
      this.minimapSkillRangeColor !== nextColor ||
      this.minimapSkillRangeAoe !== nextAoe ||
      this.minimapSkillRangeHasTarget !== hasTarget ||
      (hasTarget &&
        (Math.abs(this.minimapSkillRangeTargetX - nextTx) > 4 ||
          Math.abs(this.minimapSkillRangeTargetY - nextTy) > 4));
    this.minimapSkillRangeActive = true;
    this.minimapSkillRangeVal = preview.range;
    this.minimapSkillRangeColor = nextColor;
    this.minimapSkillRangeAoe = nextAoe;
    this.minimapSkillRangeHasTarget = hasTarget;
    this.minimapSkillRangeTargetX = nextTx;
    this.minimapSkillRangeTargetY = nextTy;
    if (changed) {
      this.minimapFrameSkip = 0;
      this.minimapDirty = true;
    }
  }

  pingMinimapPoint(pos: Vec2, tick?: number): void {
    if (this.destroyed || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      return;
    }
    this.minimapPingPos = { x: pos.x, y: pos.y };
    this.minimapPingTick =
      typeof tick === 'number' && Number.isFinite(tick) ? tick : this.lastObservedTick;
    this.minimapFrameSkip = 0;
    this.minimapDirty = true;
  }

  setItemPassivesSnapshot(
    snapshot: ItemPassivesHudSnapshot | null,
    liveStats?: ItemPassivesLiveStats,
  ): void {
    if (this.destroyed) {
      return;
    }
    if (
      !snapshot ||
      (!snapshot.hasLifelineBastion &&
        !snapshot.hasUnyieldingMend &&
        !snapshot.hasSpellbladeVerse &&
        !snapshot.hasTripleVolley &&
        !snapshot.hasAmbushEdge)
    ) {
      this.hasLastItemPassivesSnapshot = false;
      this.lastItemPassivesUsedExplicitStats = false;
      if (this.lastItemPassivesKey !== 'hidden' || this.itemPassivesVisible) {
        this.lastItemPassivesKey = 'hidden';
        this.itemPassivesVisible = false;
        this.itemPassivesEl.classList.remove('is-visible');
        this.playerStatusesEl.classList.remove('has-item-passives');
        for (let i = 0; i < this.itemPassivePills.length; i++) {
          this.itemPassivePills[i].className = 'bl-hud-item-passive-pill is-hidden';
          this.itemPassivePills[i].textContent = '';
          this.itemPassivePills[i].title = '';
        }
      }
      return;
    }

    const scratch = this.lastItemPassivesScratch;
    scratch.hasLifelineBastion = snapshot.hasLifelineBastion;
    scratch.lifelineReady = snapshot.lifelineReady;
    scratch.lifelineCooldownRemainingSeconds = snapshot.lifelineCooldownRemainingSeconds;
    scratch.hasUnyieldingMend = snapshot.hasUnyieldingMend;
    scratch.unyieldingReady = snapshot.unyieldingReady;
    scratch.unyieldingCooldownRemainingSeconds = snapshot.unyieldingCooldownRemainingSeconds;
    scratch.hasSpellbladeVerse = snapshot.hasSpellbladeVerse;
    scratch.spellbladeReady = snapshot.spellbladeReady;
    scratch.spellbladeCooldownRemainingSeconds = snapshot.spellbladeCooldownRemainingSeconds;
    scratch.hasTripleVolley = snapshot.hasTripleVolley;
    scratch.tripleVolleyHits = snapshot.tripleVolleyHits;
    scratch.tripleVolleyInterval = snapshot.tripleVolleyInterval;
    scratch.hasAmbushEdge = snapshot.hasAmbushEdge;
    scratch.ambushReady = snapshot.ambushReady;
    scratch.ambushCooldownRemainingSeconds = snapshot.ambushCooldownRemainingSeconds;
    this.hasLastItemPassivesSnapshot = true;
    this.lastItemPassivesUsedExplicitStats = liveStats !== undefined;

    this.renderItemPassives(scratch, liveStats);
  }

  private updateItemPassivePill(
    idx: number,
    active: boolean,
    stateClass: 'is-ready' | 'is-armed' | 'is-cd',
    text: string,
    title: string,
  ): void {
    const pill = this.itemPassivePills[idx];
    if (!active) {
      pill.className = 'bl-hud-item-passive-pill is-hidden';
      pill.textContent = '';
      pill.title = '';
      return;
    }
    pill.className = `bl-hud-item-passive-pill ${stateClass}`;
    pill.textContent = text;
    pill.title = title;
  }

  private renderItemPassives(
    snapshot: ItemPassivesHudSnapshot,
    explicitLiveStats?: ItemPassivesLiveStats,
  ): void {
    const safeLifeCdRaw = Number.isFinite(snapshot.lifelineCooldownRemainingSeconds)
      ? snapshot.lifelineCooldownRemainingSeconds
      : 0;
    const lifeCd = Math.max(0, Math.ceil(safeLifeCdRaw));
    const safeUnyieldCdRaw = Number.isFinite(snapshot.unyieldingCooldownRemainingSeconds)
      ? snapshot.unyieldingCooldownRemainingSeconds
      : 0;
    const unyieldCd = Math.max(0, Math.ceil(safeUnyieldCdRaw));
    const safeSpellCdRaw = Number.isFinite(snapshot.spellbladeCooldownRemainingSeconds)
      ? snapshot.spellbladeCooldownRemainingSeconds
      : 0;
    const spellCdTenths =
      safeSpellCdRaw > 0 ? Math.max(1, Math.ceil(safeSpellCdRaw * 10)) : 0;
    const spellCdBucket =
      spellCdTenths >= 10 ? Math.ceil(spellCdTenths / 10) * 10 : spellCdTenths;
    const safeAmbushCdRaw = Number.isFinite(snapshot.ambushCooldownRemainingSeconds)
      ? snapshot.ambushCooldownRemainingSeconds
      : 0;
    const ambushCd = Math.max(0, Math.ceil(safeAmbushCdRaw));
    const safeIntervalRaw = Number.isFinite(snapshot.tripleVolleyInterval)
      ? snapshot.tripleVolleyInterval
      : TRIPLE_VOLLEY_HIT_INTERVAL;
    const interval = Math.max(2, Math.floor(safeIntervalRaw));
    const safeHitsRaw = Number.isFinite(snapshot.tripleVolleyHits)
      ? snapshot.tripleVolleyHits
      : 0;
    const hits = Math.max(0, Math.min(interval - 1, Math.floor(safeHitsRaw)));

    let rawMaxHp: number | undefined;
    let rawAp: number | undefined;
    let hasEmberBlessing: boolean;
    if (explicitLiveStats !== undefined) {
      const safeStats =
        typeof explicitLiveStats === 'object' && explicitLiveStats !== null
          ? explicitLiveStats
          : undefined;
      rawMaxHp = safeStats?.maxHp;
      rawAp = safeStats?.abilityPower;
      hasEmberBlessing = Boolean(safeStats?.hasEmberBlessing);
    } else {
      rawMaxHp = this.playerMaxHp;
      rawAp = this.playerAbilityPower;
      hasEmberBlessing = this.playerHasEmberBlessing;
    }

    const hasValidAp =
      typeof rawAp === 'number' && Number.isFinite(rawAp) && rawAp >= 0;
    const hasValidMaxHp =
      typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) && rawMaxHp > 0;
    const emberMult = hasEmberBlessing ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS : 1;

    const lifelineEst =
      snapshot.hasLifelineBastion && hasValidMaxHp
        ? Math.round(
            (LIFELINE_BASTION_SHIELD_BASE + rawMaxHp! * LIFELINE_BASTION_SHIELD_HP_RATIO) *
              emberMult,
          )
        : null;
    const mendEst =
      snapshot.hasUnyieldingMend && hasValidMaxHp
        ? Math.round(rawMaxHp! * UNYIELDING_MEND_HEAL_HP_RATIO * emberMult)
        : null;
    const spellbladeEst =
      snapshot.hasSpellbladeVerse && hasValidAp
        ? Math.round(SPELLBLADE_VERSE_BASE_DAMAGE + rawAp! * SPELLBLADE_VERSE_AP_RATIO)
        : null;

    const lifelineIsReady = snapshot.lifelineReady && lifeCd <= 0;
    const unyieldingIsReady = snapshot.unyieldingReady && unyieldCd <= 0;
    const ambushIsReady = snapshot.ambushReady && ambushCd <= 0;

    // Zero-allocation 60Hz fast-path diff before constructing string signature or touching DOM
    const k0 = !snapshot.hasLifelineBastion ? -2 : lifelineIsReady ? -1 : lifeCd;
    const k1 = lifelineEst ?? -1;
    const k2 = lifelineEst !== null && hasEmberBlessing ? 1 : 0;
    const k3 = !snapshot.hasUnyieldingMend ? -2 : unyieldingIsReady ? -1 : unyieldCd;
    const k4 = mendEst ?? -1;
    const k5 = mendEst !== null && hasEmberBlessing ? 1 : 0;
    const k6 = !snapshot.hasSpellbladeVerse
      ? -2
      : snapshot.spellbladeReady
        ? -1
        : spellCdBucket;
    const k7 = spellbladeEst ?? -1;
    const k8 = snapshot.hasTripleVolley ? hits : -2;
    const k9 = snapshot.hasTripleVolley ? interval : -2;
    const k10 = !snapshot.hasAmbushEdge ? -2 : ambushIsReady ? -1 : ambushCd;

    const nums = this.lastItemPassivesNums;
    if (
      this.lastItemPassivesKey !== '' &&
      this.lastItemPassivesKey !== 'hidden' &&
      nums[0] === k0 &&
      nums[1] === k1 &&
      nums[2] === k2 &&
      nums[3] === k3 &&
      nums[4] === k4 &&
      nums[5] === k5 &&
      nums[6] === k6 &&
      nums[7] === k7 &&
      nums[8] === k8 &&
      nums[9] === k9 &&
      nums[10] === k10
    ) {
      return;
    }
    nums[0] = k0;
    nums[1] = k1;
    nums[2] = k2;
    nums[3] = k3;
    nums[4] = k4;
    nums[5] = k5;
    nums[6] = k6;
    nums[7] = k7;
    nums[8] = k8;
    nums[9] = k9;
    nums[10] = k10;

    const spellCdText =
      spellCdTenths >= 10
        ? `${Math.ceil(spellCdTenths / 10)}s`
        : spellCdTenths > 0
          ? `${(spellCdTenths / 10).toFixed(1)}s`
          : '';
    const lifeEstKey =
      lifelineEst !== null ? `${lifelineEst}${hasEmberBlessing ? 'e' : ''}` : '-';
    const mendEstKey =
      mendEst !== null ? `${mendEst}${hasEmberBlessing ? 'e' : ''}` : '-';
    const spellEstKey = spellbladeEst !== null ? `${spellbladeEst}` : '-';
    const nextKey = `${snapshot.hasLifelineBastion ? `${lifelineIsReady ? 'R' : lifeCd}:${lifeEstKey}` : '-'}|${snapshot.hasUnyieldingMend ? `${unyieldingIsReady ? 'R' : unyieldCd}:${mendEstKey}` : '-'}|${snapshot.hasSpellbladeVerse ? `${snapshot.spellbladeReady ? 'A' : spellCdText || 'R'}:${spellEstKey}` : '-'}|${snapshot.hasTripleVolley ? `${hits}/${interval}` : '-'}|${snapshot.hasAmbushEdge ? (ambushIsReady ? 'R' : ambushCd) : '-'}`;
    if (nextKey === this.lastItemPassivesKey) {
      return;
    }
    this.lastItemPassivesKey = nextKey;
    this.itemPassivesEl.classList.add('is-visible');
    if (!this.itemPassivesVisible) {
      this.itemPassivesVisible = true;
      this.playerStatusesEl.classList.add('has-item-passives');
    }

    const emberSuffix = hasEmberBlessing ? `，含祝祷+${EMBER_BLESSING_BONUS_PCT}` : '';
    const lifelineTitle = lifelineIsReady
      ? lifelineEst !== null
        ? `星磐卫盾「镇岳」：血量跌破 ${LIFELINE_HP_THRESHOLD_PCT} 自动触发护盾（当前约 ${lifelineEst}${emberSuffix}）`
        : `星磐卫盾「镇岳」：血量跌破 ${LIFELINE_HP_THRESHOLD_PCT} 自动触发护盾`
      : lifelineEst !== null
        ? `星磐卫盾「镇岳」冷却中（剩余 ${lifeCd}s · 就绪护盾约 ${lifelineEst}${emberSuffix}）`
        : `星磐卫盾「镇岳」冷却中（剩余 ${lifeCd}s）`;

    const unyieldingTitle = unyieldingIsReady
      ? mendEst !== null
        ? `坚韧战袍「不屈」：受控或吃重击自动回复 ${UNYIELDING_HEAL_PCT} 最大生命（当前约 ${mendEst}${emberSuffix}）`
        : `坚韧战袍「不屈」：受控或吃重击自动回复 ${UNYIELDING_HEAL_PCT} 最大生命`
      : mendEst !== null
        ? `坚韧战袍「不屈」冷却中（剩余 ${unyieldCd}s · 就绪回血约 ${mendEst}${emberSuffix}）`
        : `坚韧战袍「不屈」冷却中（剩余 ${unyieldCd}s）`;

    const spellbladeTitle = snapshot.spellbladeReady
      ? spellbladeEst !== null
        ? `编年星典「连章」：下次普攻附带额外魔法爆发（当前约 ${spellbladeEst} 税前魔伤）`
        : '编年星典「连章」：下次普攻附带额外魔法爆发'
      : spellCdText
        ? spellbladeEst !== null
          ? `编年星典「连章」冷却中（剩余 ${spellCdText} · 下次触发约 ${spellbladeEst} 税前魔伤）`
          : `编年星典「连章」冷却中（剩余 ${spellCdText}）`
        : spellbladeEst !== null
          ? `编年星典「连章」：施放技能后强化下次普攻（当前约 ${spellbladeEst} 税前魔伤）`
          : '编年星典「连章」：施放技能后强化下次普攻';

    const volleyArmed = hits >= interval - 1;
    const volleyTitle = volleyArmed
      ? `追风反曲弓「连矢」：下一箭触发 ${TRIPLE_VOLLEY_HP_PCT} 当前生命物理附伤（单次上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}）`
      : `追风反曲弓「连矢」普攻计数：${hits}/${interval}（满 ${interval} 箭触发 ${TRIPLE_VOLLEY_HP_PCT} 当前生命物理附伤，单次上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}）`;

    const ambushTitle = ambushIsReady
      ? `暗夜穿云刺「绝影」：对 >${AMBUSH_HP_THRESHOLD_PCT} 血精英/首领/巨兽首击 +${AMBUSH_BONUS_PCT} 爆发`
      : `暗夜穿云刺「绝影」冷却中（剩余 ${ambushCd}s · 对 >${AMBUSH_HP_THRESHOLD_PCT} 血精英/首领/巨兽首击 +${AMBUSH_BONUS_PCT} 爆发）`;

    this.updateItemPassivePill(
      0,
      snapshot.hasLifelineBastion,
      lifelineIsReady ? 'is-ready' : 'is-cd',
      lifelineIsReady ? '镇岳 就绪' : `镇岳 ${lifeCd}s`,
      lifelineTitle,
    );
    this.updateItemPassivePill(
      1,
      snapshot.hasUnyieldingMend,
      unyieldingIsReady ? 'is-ready' : 'is-cd',
      unyieldingIsReady ? '不屈 就绪' : `不屈 ${unyieldCd}s`,
      unyieldingTitle,
    );
    this.updateItemPassivePill(
      2,
      snapshot.hasSpellbladeVerse,
      snapshot.spellbladeReady ? 'is-armed' : spellCdText ? 'is-cd' : 'is-ready',
      snapshot.spellbladeReady
        ? '✦连章 强化'
        : spellCdText
          ? `连章 ${spellCdText}`
          : '连章 待发',
      spellbladeTitle,
    );
    this.updateItemPassivePill(
      3,
      snapshot.hasTripleVolley,
      volleyArmed ? 'is-armed' : 'is-ready',
      volleyArmed ? '✦连矢 下击' : `连矢 ${hits}/${interval}`,
      volleyTitle,
    );
    this.updateItemPassivePill(
      4,
      snapshot.hasAmbushEdge,
      ambushIsReady ? 'is-armed' : 'is-cd',
      ambushIsReady ? '绝影 就绪' : `绝影 ${ambushCd}s`,
      ambushTitle,
    );
  }

  setAltarView(altar: AstralAltarView | null): void {
    if (this.destroyed) {
      return;
    }
    this.currentAltarView = altar;
    if (!altar) {
      if (this.lastAltarModeCode !== 0 || this.lastAltarChipKey !== 'hidden') {
        this.lastAltarModeCode = 0;
        this.lastAltarDisplayNum = Number.NaN;
        this.lastAltarChipKey = 'hidden';
        this.altarChipEl.className = 'bl-hud-altar-chip';
      }
      return;
    }
    const safeControl = Number.isFinite(altar.control) ? altar.control : 0;
    const pct = Math.round(Math.abs(safeControl));
    const safeBuffTicks = Number.isFinite(altar.buffRemainingTicks)
      ? altar.buffRemainingTicks
      : 0;
    const sec = Math.max(0, Math.ceil(safeBuffTicks / SIM_TICK_RATE));
    // Zero-alloc scalar state check (separate mode + value avoids any bit-width wrap collision)
    let modeCode = 1;
    let displayNum = 0;
    if (!altar.active) {
      modeCode =
        this.lastObservedWave < 2
          ? 1
          : this.lastObservedPhase === 'prep'
            ? 2
            : this.lastObservedPhase === 'victory' || this.lastObservedPhase === 'defeat'
              ? 3
              : 4;
    } else if (altar.owner === 'ally') {
      modeCode = 5;
      displayNum = sec;
    } else if (altar.owner === 'enemy') {
      modeCode = 6;
      displayNum = sec;
    } else if (altar.contested) {
      modeCode = safeControl >= 0 ? 7 : 8;
      displayNum = pct;
    } else if (safeControl >= 1) {
      modeCode = altar.allyHeroesInside > 0 ? 9 : altar.enemiesInside > 0 ? 10 : 11;
      displayNum = pct;
    } else if (safeControl <= -1) {
      modeCode =
        altar.allyHeroesInside > 0
          ? 12
          : safeControl <= -35
            ? altar.enemiesInside > 0
              ? 13
              : 14
            : 15;
      displayNum = pct;
    } else {
      modeCode = 16;
    }
    if (modeCode === this.lastAltarModeCode && displayNum === this.lastAltarDisplayNum) {
      return;
    }
    this.lastAltarModeCode = modeCode;
    this.lastAltarDisplayNum = displayNum;

    let stateClass = 'is-visible';
    let label = '✦ 星渊古坛';
    let meta = altar.active
      ? '中立 0%'
      : this.lastObservedWave < 2
        ? 'W2 开启争夺'
        : this.lastObservedPhase === 'prep'
          ? '备战休眠'
          : this.lastObservedPhase === 'victory' || this.lastObservedPhase === 'defeat'
            ? '战局已结'
            : '待启';
    if (altar.active) {
      if (altar.owner === 'ally') {
        stateClass = 'is-visible is-ally';
        label = '✦ 星坛共鸣';
        meta = sec > 0 ? `友军增益 ${sec}s` : '已占领';
      } else if (altar.owner === 'enemy') {
        stateClass = 'is-visible is-enemy';
        label = '⚠ 夜潮蚀坛';
        meta = sec > 0 ? `敌潮狂涌 ${sec}s` : '已失守';
      } else if (altar.contested) {
        stateClass = 'is-visible is-contested';
        label = '⚔ 星坛争夺中';
        meta = `${safeControl >= 0 ? '友' : '敌'} ${pct}%`;
      } else if (safeControl >= 1) {
        if (altar.allyHeroesInside > 0) {
          stateClass = 'is-visible is-ally';
          label = '✦ 占领星坛中';
        } else if (altar.enemiesInside > 0) {
          stateClass = 'is-visible';
          label = '⚠ 敌逼星坛';
        } else {
          stateClass = 'is-visible is-ally';
          label = '✦ 星渊古坛';
        }
        meta = `友方 ${pct}%`;
      } else if (safeControl <= -1) {
        if (altar.allyHeroesInside > 0) {
          stateClass = 'is-visible';
          label = '✦ 反推星坛';
        } else if (safeControl <= -35) {
          stateClass = 'is-visible is-enemy';
          label = altar.enemiesInside > 0 ? '⚠ 敌袭星坛' : '⚠ 夜潮临坛';
        } else {
          stateClass = 'is-visible';
          label = '✦ 星渊古坛';
        }
        meta = `夜潮 ${pct}%`;
      }
    }
    const key = `${stateClass}|${label}|${meta}`;
    if (key !== this.lastAltarChipKey) {
      this.lastAltarChipKey = key;
      this.altarChipEl.className = `bl-hud-altar-chip ${stateClass}`;
      this.altarChipLabelEl.textContent = label;
      this.altarChipMetaEl.textContent = meta;
      this.altarChipEl.title = '点击切镜至中央「星渊古坛」(600, 820) — 占领获全队攻速/移速与天矛支援';
    }
  }

  setSettlementSummary(
    outcome: MatchRecordOutcome | null,
    report: MatchSummaryReport | null = null,
  ): void {
    if (this.destroyed) {
      return;
    }
    this.settlementReport = report;
    this.lastEndModalKey = '';
    this.modalHighlightsEl.textContent = '';
    this.modalBadgesEl.textContent = '';
    this.modalCareerEl.textContent = '';

    if (report) {
      if (this.lastEndModalView) {
        this.updateEndModal(this.lastEndModalView);
      } else {
        this.renderSettlementReportDetails(report);
      }
    } else {
      this.lastEndModalView = null;
      this.modalHeroRowsEl.textContent = '';
      this.modalMomentsEl.textContent = '';
      this.modalTimelineGridEl.textContent = '';
      this.modalTimelineWrapEl.classList.add('is-hidden');
      this.modalTimelinePeakEl.textContent = '';
      this.modalTimelinePeakEl.classList.add('is-hidden');
      this.modalTimelineReadoutEl.textContent = '';
      this.modalTimelineReadoutEl.classList.remove('is-visible');
      this.modalTimelineLegendEl.classList.remove('is-hidden');
      this.renderSettlementDoctrines([]);
    }

    if (!outcome) {
      this.modalProgressEl.classList.remove('is-visible');
      return;
    }

    const addPill = (text: string, emerald = false): void => {
      const pill = document.createElement('span');
      pill.className = emerald ? 'bl-hud-modal-pill is-emerald' : 'bl-hud-modal-pill';
      pill.textContent = text;
      this.modalHighlightsEl.append(pill);
    };

    if (outcome.dailyDateKey) {
      if (outcome.dailyJustCleared) {
        addPill(`☀ 每日挑战 ${outcome.dailyDateKey} 首通！`, true);
      } else if (outcome.dailyCleared) {
        addPill(`☀ 每日挑战 ${outcome.dailyDateKey} 已通关`, true);
      } else {
        addPill(`☀ 每日挑战 ${outcome.dailyDateKey} · 最高第 ${outcome.dailyBestWave} 波`);
      }
    }
    if (outcome.isNewBestWave) {
      addPill(`✦ 生涯新纪录 · 第 ${outcome.profile.bestWave} 波`);
    }
    this.modalHighlightsEl.style.display =
      this.modalHighlightsEl.childElementCount > 0 ? 'flex' : 'none';

    if (outcome.newlyUnlockedBadges.length > 0) {
      const prefix = document.createElement('span');
      prefix.className = 'bl-hud-modal-career';
      prefix.textContent = '新解锁勋章：';
      this.modalBadgesEl.append(prefix);
      for (let i = 0; i < outcome.newlyUnlockedBadges.length; i++) {
        const badge = outcome.newlyUnlockedBadges[i];
        const chip = document.createElement('span');
        chip.className = 'bl-hud-modal-badge-chip';
        chip.title = badge.desc;
        chip.textContent = `${badge.symbol} ${badge.name}`;
        this.modalBadgesEl.append(chip);
      }
      this.modalBadgesEl.style.display = 'flex';
    } else {
      this.modalBadgesEl.style.display = 'none';
    }

    const bestWaveText =
      outcome.profile.bestWave > 0 ? `最高第 ${outcome.profile.bestWave} 波` : '待创纪录';
    this.modalCareerEl.textContent = `守垣档案已保存 · 出征 ${outcome.profile.totalRuns} 局 · 胜 ${outcome.profile.totalWins} 场 · ${bestWaveText} · 勋章 ${outcome.profile.unlockedBadges.length}/${MILESTONE_BADGES.length}`;
    this.modalProgressEl.classList.add('is-visible');
  }

  notifyOnboardingAction(action: OnboardingActionKind): void {
    if (this.destroyed) {
      return;
    }
    recordOnboardingAction(this.onboardingState, action, this.lastObservedWave);
  }

  setOnboardingInitiallyDismissed(dismissed: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.initialOnboardingDismissed = dismissed;
    if (dismissed) {
      dismissOnboardingGuide(this.onboardingState);
      this.onboardingCompletionNotified = true;
      this.currentOnboardingWorldCue = null;
      this.currentOnboardingCta = null;
      this.currentOnboardingCtaLane = null;
      this.lastOnboardingKey = 'hidden';
      this.onboardingEl.classList.remove('is-visible');
      this.applyOnboardingSpotlight(null, null);
    }
  }

  getOnboardingWorldCue(): OnboardingWorldCue | null {
    return this.destroyed ? null : this.currentOnboardingWorldCue;
  }

  private notifyOnboardingCompleteOnce(): void {
    this.initialOnboardingDismissed = true;
    if (this.onboardingCompletionNotified) {
      return;
    }
    this.onboardingCompletionNotified = true;
    this.callbacks.onOnboardingComplete?.();
  }

  setMuted(muted: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.muteBtn.textContent = muted ? '音效关 M' : '音效开 M';
  }

  setCampOpen(open: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.campOpen = open;
    if (open) {
      this.endMinimapDrag(false);
    }
    const nextText = open ? '关闭营市 B' : this.lastShopReady ? '营市·可买装 B' : '营市·修塔 B';
    this.lastCampBtnText = nextText;
    this.campBtn.textContent = nextText;
    this.campBtn.classList.toggle('is-shop-ready', !open && this.lastShopReady);
  }

  setScoreboardOpen(open: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.scoreboardBtn.textContent = open ? '收起 Tab' : '战况 Tab';
    this.scoreboardBtn.classList.toggle('is-primary', open);
  }

  setPaused(paused: boolean): void {
    if (this.destroyed) {
      return;
    }
    if (paused) {
      this.endMinimapDrag(false);
    }
    this.pauseBtn.textContent = paused ? '继续 Esc' : '暂停 Esc';
    this.pauseBtn.classList.toggle('is-primary', paused);
  }

  update(
    view: SimWorldView,
    events: readonly SimEvent[],
    viewport: ViewportRect | null = null,
  ): void {
    if (this.destroyed) {
      return;
    }

    const prevObservedWave = this.lastObservedWave;
    const prevObservedPhase = this.lastObservedPhase;
    this.lastObservedWave = view.wave;
    this.lastObservedPhase = view.phase;
    if (
      this.currentAltarView !== null &&
      (prevObservedWave !== view.wave || prevObservedPhase !== view.phase)
    ) {
      this.setAltarView(this.currentAltarView);
    }

    recordLaneAlertEvents(this.laneAlertTracker, view, events);
    const alerts = evaluateLaneAlertsScratch(view, this.laneAlertTracker);
    this.lastCachedAlerts = alerts;

    let playerHero: UnitState | null = null;
    let beaconUnit: UnitState | null = null;
    let activeBoss: UnitState | null = null;
    let activeBeast: UnitState | null = null;
    let aliveEnemyCount = 0;
    let maxBeastBuffTicks = 0;
    let damagedTower: UnitState | null = null;
    let worstTowerRatio = Infinity;
    let worstTowerHp = Infinity;
    let worstTowerPriority = -1;
    let rebuildReadyTower: UnitState | null = null;
    let rebuildWaitingTower: UnitState | null = null;
    const towers = this.hudTowersScratch;
    towers.length = 0;

    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (u.id === view.playerHeroId) {
        playerHero = u;
      } else if (u.id === view.beaconId) {
        beaconUnit = u;
      } else if (u.kind === 'boss' && u.alive && u.team === 'enemy' && activeBoss === null) {
        activeBoss = u;
      } else if (u.kind === 'beast' && u.alive && activeBeast === null) {
        activeBeast = u;
      }
      if (u.alive && u.team === 'enemy' && u.kind !== 'beast') {
        aliveEnemyCount += 1;
      }
      if (u.alive && u.team === 'ally' && (u.kind === 'hero' || u.kind === 'tower')) {
        for (let s = 0; s < u.statuses.length; s++) {
          const st = u.statuses[s];
          if (st.kind === 'beast_buff' && st.remainingTicks > maxBeastBuffTicks) {
            maxBeastBuffTicks = st.remainingTicks;
          }
        }
      }
      if (u.kind === 'tower') {
        towers.push(u);
        if (
          u.team === 'ally' &&
          u.alive &&
          u.maxHp > 0 &&
          Math.ceil(u.hp) < Math.ceil(u.maxHp)
        ) {
          const ratio = u.hp / Math.max(1, u.maxHp);
          const prio = u.towerTier ? (TOWER_TIER_REPAIR_PRIORITY[u.towerTier] ?? 0) : 0;
          const isMoreUrgent =
            damagedTower === null ||
            ratio < worstTowerRatio - 1e-4 ||
            (Math.abs(ratio - worstTowerRatio) <= 1e-4 &&
              (u.hp < worstTowerHp - 1e-4 ||
                (Math.abs(u.hp - worstTowerHp) <= 1e-4 &&
                  (prio > worstTowerPriority ||
                    (prio === worstTowerPriority && u.id < damagedTower.id)))));
          if (isMoreUrgent) {
            damagedTower = u;
            worstTowerRatio = ratio;
            worstTowerHp = u.hp;
            worstTowerPriority = prio;
          }
        } else if (!u.alive) {
          const wavesLeft = u.towerRebuildWavesLeft ?? 0;
          if (wavesLeft <= 0 && rebuildReadyTower === null) {
            rebuildReadyTower = u;
          } else if (
            wavesLeft > 0 &&
            (rebuildWaitingTower === null ||
              wavesLeft < (rebuildWaitingTower.towerRebuildWavesLeft ?? 99))
          ) {
            rebuildWaitingTower = u;
          }
        }
      }
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (
        ev.type === 'damage' &&
        ev.targetId === view.beaconId &&
        ev.amount > 0 &&
        view.phase === 'wave'
      ) {
        this.lastBeaconHitTick = view.tick;
        break;
      }
    }

    if (playerHero !== null) {
      const nextMaxHp =
        typeof playerHero.maxHp === 'number' &&
        Number.isFinite(playerHero.maxHp) &&
        playerHero.maxHp > 0
          ? playerHero.maxHp
          : Number.NaN;
      const nextAp =
        typeof playerHero.abilityPower === 'number' &&
        Number.isFinite(playerHero.abilityPower) &&
        playerHero.abilityPower >= 0
          ? playerHero.abilityPower
          : Number.NaN;
      const nextEmber = heroHasItemPassive(playerHero, 'ember_blessing');
      const maxHpChanged =
        nextMaxHp !== this.playerMaxHp &&
        !(Number.isNaN(nextMaxHp) && Number.isNaN(this.playerMaxHp));
      const apChanged =
        nextAp !== this.playerAbilityPower &&
        !(Number.isNaN(nextAp) && Number.isNaN(this.playerAbilityPower));
      if (maxHpChanged || apChanged || nextEmber !== this.playerHasEmberBlessing) {
        this.playerMaxHp = nextMaxHp;
        this.playerAbilityPower = nextAp;
        this.playerHasEmberBlessing = nextEmber;
        if (this.hasLastItemPassivesSnapshot && !this.lastItemPassivesUsedExplicitStats) {
          this.renderItemPassives(this.lastItemPassivesScratch, undefined);
        }
      }
    } else if (
      !Number.isNaN(this.playerMaxHp) ||
      !Number.isNaN(this.playerAbilityPower) ||
      this.playerHasEmberBlessing
    ) {
      this.playerMaxHp = Number.NaN;
      this.playerAbilityPower = Number.NaN;
      this.playerHasEmberBlessing = false;
      if (this.hasLastItemPassivesSnapshot && !this.lastItemPassivesUsedExplicitStats) {
        this.renderItemPassives(this.lastItemPassivesScratch, undefined);
      }
    }

    this.updateTopRight(
      view,
      beaconUnit,
      playerHero,
      damagedTower,
      rebuildReadyTower,
      rebuildWaitingTower,
      towers,
      alerts,
      aliveEnemyCount,
    );
    this.updateDoctrineRow(view);
    this.updateLanePillsAndEdgeAlerts(view, alerts, viewport);
    this.updateBossBar(activeBoss);
    this.updateBeastChip(activeBeast, maxBeastBuffTicks, view.phase);
    this.syncPrepIntelBar(view.phase);
    this.updateHeroPanel(playerHero);
    this.updatePlayerStatusStrip(playerHero, view.phase);
    this.updateSkillCards(playerHero, view.phase, view.tick);
    this.updateOnboardingCard(view, events, playerHero, alerts, damagedTower);
    this.updatePhaseAnnouncements(view, events);
    this.updateEndModal(view);

    this.lastObservedTick = view.tick;
    if (
      this.lastMinimapProjection.mapWidth !== view.mapWidth ||
      this.lastMinimapProjection.mapHeight !== view.mapHeight
    ) {
      this.lastMinimapProjection = computeMinimapProjection(
        MINIMAP_CSS_W,
        MINIMAP_CSS_H,
        view.mapWidth,
        view.mapHeight,
      );
    }
    if (this.minimapDragging && (view.phase === 'victory' || view.phase === 'defeat')) {
      this.endMinimapDrag(false);
    }

    // [R7-BUG-6] Throttle 2x-DPR Canvas2D minimap to 30Hz normally (15Hz at 45+ active units);
    // keep 60Hz while player actively drags across the minimap for crisp viewport tracking.
    const minimapInterval = this.minimapDragging ? 1 : view.units.length >= 45 ? 4 : 2;
    if (this.minimapFrameSkip % minimapInterval === 0) {
      this.drawMinimap(view, alerts, viewport);
      this.minimapDirty = false;
    }
    this.minimapFrameSkip = (this.minimapFrameSkip + 1) % 4;
    this.recordLastViewport(viewport);
  }

  private recordLastViewport(viewport: ViewportRect | null): void {
    if (viewport !== null) {
      this.lastViewportPresent = true;
      this.lastViewportX = viewport.x;
      this.lastViewportY = viewport.y;
      this.lastViewportW = viewport.width;
      this.lastViewportH = viewport.height;
    } else {
      this.lastViewportPresent = false;
      this.lastViewportX = Number.NaN;
      this.lastViewportY = Number.NaN;
      this.lastViewportW = Number.NaN;
      this.lastViewportH = Number.NaN;
    }
  }

  private hasViewportChanged(viewport: ViewportRect | null): boolean {
    if (viewport === null) {
      return this.lastViewportPresent;
    }
    if (!this.lastViewportPresent) {
      return true;
    }
    const coordChanged = (cur: number, prev: number): boolean => {
      const curFin = Number.isFinite(cur);
      const prevFin = Number.isFinite(prev);
      if (curFin !== prevFin) {
        return true;
      }
      return curFin && Math.abs(cur - prev) > 1;
    };
    return (
      coordChanged(viewport.x, this.lastViewportX) ||
      coordChanged(viewport.y, this.lastViewportY) ||
      coordChanged(viewport.width, this.lastViewportW) ||
      coordChanged(viewport.height, this.lastViewportH)
    );
  }

  /**
   * Lightweight render-only frame fast path (`steps === 0` with no sim events):
   * skips full unit scanning and DOM header/hero/skill/tower updates, refreshing ONLY
   * viewport-dependent edge alerts and minimap when camera moved, preview/ping changed, or dragging.
   */
  updateViewportOnly(view: SimWorldView, viewport: ViewportRect | null = null): void {
    if (this.destroyed) {
      return;
    }
    const alerts = this.lastCachedAlerts;
    if (alerts === null) {
      this.update(view, [], viewport);
      return;
    }
    const viewportChanged = this.hasViewportChanged(viewport);
    if (viewportChanged) {
      this.updateLanePillsAndEdgeAlerts(view, alerts, viewport);
      this.recordLastViewport(viewport);
      this.minimapDirty = true;
    }
    if (this.minimapDragging || this.minimapDirty) {
      const minimapInterval = this.minimapDragging ? 1 : view.units.length >= 45 ? 4 : 2;
      if (this.minimapFrameSkip % minimapInterval === 0) {
        this.drawMinimap(view, alerts, viewport);
        this.minimapDirty = false;
      }
      this.minimapFrameSkip = (this.minimapFrameSkip + 1) % 4;
    }
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.endMinimapDrag(false);
    this.clearCopySeedFeedback();
    this.clearAllSkillRejectFeedback();
    this.currentRepairTowerId = null;
    this.currentRebuildTowerId = null;
    this.currentRebuildPreviewTowerId = null;
    this.currentRebuildPreviewKind = null;
    this.setTowerWorkHoverSource('none', null);
    this.currentBeaconPos = null;
    this.settlementReport = null;
    this.lastEndModalView = null;
    this.destroyed = true;

    if (this.bannerHideTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.bannerHideTimer);
      this.bannerHideTimer = null;
    }

    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners.length = 0;

    this.root.remove();
    this.towerMatrixUnitsScratch.fill(null);
    this.hudTowersScratch.length = 0;
    this.activeDoctrinesScratch.length = 0;
    this.rebuiltTowerLabelsScratch.length = 0;
    this.destroyedTowerLabelsScratch.length = 0;
    this.minimapTowers.length = 0;
    this.minimapHeroes.length = 0;
    this.minimapMajorUnits.length = 0;
    this.minimapPriorityEnemies.length = 0;
    this.minimapChannelingIds.clear();
    this.minimapAllyCoords.length = 0;
    this.minimapEnemyCoords.length = 0;
    this.minimapStaticCanvas = null;
    this.minimapStaticW = -1;
    this.minimapStaticH = -1;
    this.minimapStaticDpr = -1;
    this.minimapStaticMapW = -1;
    this.minimapStaticMapH = -1;
    this.minimapStaticLaneMask = -1;
    this.lastCachedAlerts = null;

    activeHudCount = Math.max(0, activeHudCount - 1);
    if (activeHudCount === 0 && typeof document !== 'undefined') {
      const styleEl = document.getElementById(STYLE_ELEMENT_ID);
      if (styleEl) {
        styleEl.remove();
      }
    }
  }

  private ensureStylesInjected(): void {
    activeHudCount += 1;
    if (typeof document === 'undefined') {
      return;
    }
    if (!document.getElementById(STYLE_ELEMENT_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ELEMENT_ID;
      style.textContent = HUD_CSS;
      document.head.append(style);
    }
  }

  private bindListener<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void {
    el.addEventListener(type, handler);
    this.cleanupListeners.push(() => {
      el.removeEventListener(type, handler);
    });
  }

  private swallowPointerDown(el: HTMLElement): void {
    const stop = (ev: Event) => {
      ev.stopPropagation();
    };
    this.bindListener(el, 'pointerdown', stop);
    this.bindListener(el, 'mousedown', stop);
  }

  private createModalStatCell(parent: HTMLElement, label: string): HTMLDivElement {
    const cell = document.createElement('div');
    cell.className = 'bl-hud-modal-cell';
    const labelEl = document.createElement('div');
    labelEl.className = 'bl-hud-modal-cell-label';
    labelEl.textContent = label;
    const valEl = document.createElement('div');
    valEl.className = 'bl-hud-modal-cell-val';
    valEl.textContent = '0';
    cell.append(labelEl, valEl);
    parent.append(cell);
    return valEl;
  }

  private updateTopRight(
    view: SimWorldView,
    beacon: UnitState | null,
    playerHero: UnitState | null,
    damagedTower: UnitState | null,
    rebuildReadyTower: UnitState | null,
    rebuildWaitingTower: UnitState | null,
    towers: readonly UnitState[],
    alerts: Readonly<Record<LaneId, LaneAlertStatus>>,
    aliveEnemyCount: number,
  ): void {
    if (view.wave !== this.lastWaveNum || view.maxWaves !== this.lastMaxWavesNum) {
      this.lastWaveNum = view.wave;
      this.lastMaxWavesNum = view.maxWaves;
      const waveLabel = `第 ${view.wave} / ${view.maxWaves} 波`;
      if (waveLabel !== this.lastWaveLabel) {
        this.lastWaveLabel = waveLabel;
        this.waveLabelEl.textContent = waveLabel;
      }
    }

    const rawRemainingTicks = Number.isFinite(view.phaseRemainingTicks)
      ? view.phaseRemainingTicks
      : 0;
    const secLeft = Math.max(0, Math.ceil(rawRemainingTicks / SIM_TICK_RATE));
    const phaseCode =
      view.phase === 'prep'
        ? 0
        : view.phase === 'wave'
          ? secLeft > 0
            ? 1
            : 2
          : view.phase === 'victory'
            ? 3
            : 4;
    const phaseEnemyKey = phaseCode === 1 || phaseCode === 2 ? aliveEnemyCount : -1;
    const phaseSecKey = phaseCode === 0 || phaseCode === 1 ? secLeft : -1;
    if (
      phaseCode !== this.lastPhaseCode ||
      phaseSecKey !== this.lastPhaseSecLeft ||
      phaseEnemyKey !== this.lastPhaseEnemyCount
    ) {
      this.lastPhaseCode = phaseCode;
      this.lastPhaseSecLeft = phaseSecKey;
      this.lastPhaseEnemyCount = phaseEnemyKey;
      let phaseText: string;
      let phaseIsWave: boolean;
      let phaseIsCleanup = false;
      let phaseIsPrepUrgent = false;
      if (phaseCode === 0) {
        phaseText = `备战 ${secLeft}s`;
        phaseIsWave = false;
        phaseIsPrepUrgent = secLeft >= 1 && secLeft <= 3;
      } else if (phaseCode === 1) {
        phaseIsWave = true;
        phaseText = `余 ${aliveEnemyCount} 敌 · 下批 ${secLeft}s`;
      } else if (phaseCode === 2) {
        phaseIsWave = true;
        phaseText = `清缴 · 余 ${aliveEnemyCount} 敌`;
        phaseIsCleanup = true;
      } else if (phaseCode === 3) {
        phaseText = '守垣凯旋';
        phaseIsWave = false;
      } else {
        phaseText = '烽火熄灭';
        phaseIsWave = true;
      }
      if (phaseText !== this.lastPhaseText) {
        this.lastPhaseText = phaseText;
        this.phasePillEl.textContent = phaseText;
      }
      if (phaseIsWave !== this.lastPhaseIsWave) {
        this.lastPhaseIsWave = phaseIsWave;
        this.phasePillEl.classList.toggle('is-wave', phaseIsWave);
      }
      if (phaseIsCleanup !== this.lastPhaseIsCleanup) {
        this.lastPhaseIsCleanup = phaseIsCleanup;
        this.phasePillEl.classList.toggle('is-cleanup', phaseIsCleanup);
      }
      if (phaseIsPrepUrgent !== this.lastPhaseIsPrepUrgent) {
        this.lastPhaseIsPrepUrgent = phaseIsPrepUrgent;
        this.phasePillEl.classList.toggle('is-prep-urgent', phaseIsPrepUrgent);
      }
    }

    const goldFloor = Math.floor(view.economy.gold);
    if (goldFloor !== this.lastGoldFloor) {
      this.lastGoldFloor = goldFloor;
      const goldText = `金币 ${goldFloor}`;
      if (goldText !== this.lastGoldText) {
        this.lastGoldText = goldText;
        this.goldEl.textContent = goldText;
      }
    }
    if (view.economy.kills !== this.lastKillsCount || view.economy.lastHits !== this.lastLastHitsCount) {
      this.lastKillsCount = view.economy.kills;
      this.lastLastHitsCount = view.economy.lastHits;
      const kdaText = `击杀 ${view.economy.kills} / 补刀 ${view.economy.lastHits}`;
      if (kdaText !== this.lastKdaText) {
        this.lastKdaText = kdaText;
        this.kdaEl.textContent = kdaText;
      }
    }

    if (beacon) {
      if (Number.isFinite(beacon.pos.x) && Number.isFinite(beacon.pos.y)) {
        if (
          this.currentBeaconPos === null ||
          this.currentBeaconPos.x !== beacon.pos.x ||
          this.currentBeaconPos.y !== beacon.pos.y
        ) {
          this.currentBeaconPos = { x: beacon.pos.x, y: beacon.pos.y };
        }
      } else {
        this.currentBeaconPos = null;
      }
      const rawBeaconHp = Number.isFinite(beacon.hp) ? beacon.hp : 0;
      const rawBeaconMaxHp = Number.isFinite(beacon.maxHp) ? beacon.maxHp : 1;
      const hp = Math.max(0, Math.ceil(rawBeaconHp));
      const maxHp = Math.max(1, Math.ceil(rawBeaconMaxHp));
      const pct = clamp((Math.max(0, rawBeaconHp) / maxHp) * 100, 0, 100);
      if (hp !== this.lastBeaconHpCeil || maxHp !== this.lastBeaconMaxHpCeil) {
        this.lastBeaconHpCeil = hp;
        this.lastBeaconMaxHpCeil = maxHp;
        const hpText = `${hp} / ${maxHp}`;
        if (hpText !== this.lastBeaconHpText) {
          this.lastBeaconHpText = hpText;
          this.beaconHpTextEl.textContent = hpText;
        }
      }
      const beaconHalfPct = Math.round(pct * 2);
      if (beaconHalfPct !== this.lastBeaconHalfPct) {
        this.lastBeaconHalfPct = beaconHalfPct;
        const hpWidth = `${(beaconHalfPct * 0.5).toFixed(1)}%`;
        if (hpWidth !== this.lastBeaconHpWidth) {
          this.lastBeaconHpWidth = hpWidth;
          this.beaconHpFillEl.style.width = hpWidth;
        }
      }
      const isLow = pct <= 35;
      if (isLow !== this.lastBeaconLow) {
        this.lastBeaconLow = isLow;
        this.beaconHpFillEl.classList.toggle('is-low', isLow);
      }
      const underAttack =
        beacon.alive &&
        view.phase === 'wave' &&
        view.tick >= this.lastBeaconHitTick &&
        view.tick - this.lastBeaconHitTick <= 90;
      if (underAttack !== this.lastBeaconUnderAttack) {
        this.lastBeaconUnderAttack = underAttack;
        this.beaconBlockEl.classList.toggle('is-under-attack', underAttack);
      }
    } else {
      this.currentBeaconPos = null;
      if (this.lastBeaconUnderAttack) {
        this.lastBeaconUnderAttack = false;
        this.beaconBlockEl.classList.remove('is-under-attack');
      }
    }

    // Update live tower HP & rebuild matrix grouped by lane & tier
    let livingTowers = 0;
    let ruinedAwaitingCount = 0;
    let rebuildingCount = 0;
    this.towerMatrixUnitsScratch.fill(null);
    for (let i = 0; i < towers.length; i++) {
      const tw = towers[i];
      if (tw.alive) {
        livingTowers += 1;
      } else if ((tw.towerRebuildWavesLeft ?? 0) > 0) {
        rebuildingCount += 1;
      } else {
        ruinedAwaitingCount += 1;
      }
      const laneIdx =
        tw.lane === 'left' ? 0 : tw.lane === 'mid' ? 1 : tw.lane === 'right' ? 2 : -1;
      const tierIdx =
        tw.towerTier === 'outer' ? 0 : tw.towerTier === 'wall' ? 1 : tw.towerTier === 'inner' ? 2 : -1;
      if (laneIdx >= 0 && tierIdx >= 0) {
        this.towerMatrixUnitsScratch[laneIdx * 3 + tierIdx] = tw;
      }
    }
    if (
      livingTowers !== this.lastTowerSummaryLiving ||
      towers.length !== this.lastTowerSummaryTotal ||
      rebuildingCount !== this.lastTowerSummaryRebuilding ||
      ruinedAwaitingCount !== this.lastTowerSummaryRuined
    ) {
      this.lastTowerSummaryLiving = livingTowers;
      this.lastTowerSummaryTotal = towers.length;
      this.lastTowerSummaryRebuilding = rebuildingCount;
      this.lastTowerSummaryRuined = ruinedAwaitingCount;
      let summaryText = `${livingTowers}/${towers.length}`;
      if (rebuildingCount > 0) summaryText += ` · 施工${rebuildingCount}`;
      if (ruinedAwaitingCount > 0) summaryText += ` · 待建${ruinedAwaitingCount}`;
      if (summaryText !== this.lastTowerSummaryText) {
        this.lastTowerSummaryText = summaryText;
        this.towerSummaryEl.textContent = summaryText;
      }
    }

    const canAffordRebuild = view.economy.gold >= this.rebuildCost;
    const hasRebuildHandler = Boolean(this.callbacks.onRebuildTower);
    for (let l = 0; l < ALL_LANES.length; l++) {
      const lane = ALL_LANES[l];
      const active = view.activeLanes.includes(lane);
      const hidden = !active;
      if (this.lastTowerRowHidden[lane] !== hidden) {
        this.lastTowerRowHidden[lane] = hidden;
        this.towerRows[lane].classList.toggle('is-hidden', hidden);
      }
      if (!active) continue;

      const laneStatus = alerts[lane];
      const laneDanger = laneStatus.urgency === 'critical';
      const laneLeaking = laneStatus.isLeaking;
      if (this.lastTowerLaneLeaking[lane] !== laneLeaking) {
        this.lastTowerLaneLeaking[lane] = laneLeaking;
        this.towerLaneTags[lane].classList.toggle('is-leaking', laneLeaking);
      }
      for (let t = 0; t < TOWER_TIERS.length; t++) {
        const tier = TOWER_TIERS[t];
        const refs = this.towerCells[lane][tier];
        const tw = this.towerMatrixUnitsScratch[l * 3 + t];
        if (!tw) {
          if (refs.lastVisualCode !== 0) {
            refs.lastVisualCode = 0;
            refs.lastClassCode = 0;
            refs.lastTitleMode = 0;
            refs.lastTitleTowerId = null;
            refs.towerId = null;
            refs.towerPos = null;
            refs.canRebuildNow = false;
            refs.cell.classList.add('is-hidden');
            refs.cell.classList.remove('is-leaking', 'is-lv2', 'is-lv3');
          }
          continue;
        }
        refs.towerId = tw.id;
        refs.towerPos = tw.pos;
        if (tw.alive) {
          const rawLv = tw.towerLevel;
          const towerLv =
            typeof rawLv === 'number' && Number.isFinite(rawLv)
              ? Math.max(1, Math.min(3, Math.floor(rawLv)))
              : 1;
          const safeHp = Number.isFinite(tw.hp) ? Math.max(0, tw.hp) : 0;
          const safeMaxHp = Number.isFinite(tw.maxHp) && tw.maxHp > 0 ? tw.maxHp : 0;
          const safeShield = Number.isFinite(tw.shield) ? Math.max(0, tw.shield) : 0;
          const hpCeil = Math.ceil(safeHp);
          const maxHpCeil = Math.ceil(safeMaxHp);
          const shieldCeil = Math.ceil(safeShield);
          const shieldVisible = shieldCeil > 0;
          const ratio = safeMaxHp > 0 ? clamp(safeHp / safeMaxHp, 0, 1) : 0;
          const pct = Math.round(ratio * 100);
          const isDanger = laneDanger && ratio < 0.99;
          const isWarn = ratio <= 0.6 && ratio > 0.3;
          const isLow = ratio <= 0.3;
          const visualCode =
            (1 << 16) |
            (towerLv << 10) |
            (pct << 3) |
            (isDanger ? 4 : 0) |
            (isWarn ? 2 : 0) |
            (isLow ? 1 : 0);
          if (visualCode !== refs.lastVisualCode) {
            refs.lastVisualCode = visualCode;
            refs.canRebuildNow = false;
            const classCode =
              (1 << 8) | (towerLv << 3) | (isDanger ? 4 : 0) | (isWarn ? 2 : 0) | (isLow ? 1 : 0);
            if (classCode !== refs.lastClassCode) {
              refs.lastClassCode = classCode;
              refs.cell.classList.remove(
                'is-hidden',
                'is-ruined',
                'is-rebuildable',
                'is-affordable',
                'is-building',
                'is-leaking',
              );
              refs.cell.classList.toggle('is-lv2', towerLv === 2);
              refs.cell.classList.toggle('is-lv3', towerLv >= 3);
              refs.cell.classList.toggle('is-danger', isDanger);
              refs.fill.classList.remove('is-building');
              refs.fill.classList.toggle('is-warn', isWarn);
              refs.fill.classList.toggle('is-low', isLow);
            }
            if (pct !== refs.lastPct) {
              refs.lastPct = pct;
              refs.fill.style.width = `${pct}%`;
            }
            const rankSup = towerLv === 2 ? '²' : towerLv >= 3 ? '³' : '';
            const tierLabel = `${TIER_SHORT_LABELS[tier]}${rankSup}`;
            const nextText = pct < 100 ? `${tierLabel} ${pct}%` : tierLabel;
            if (nextText !== refs.lastText) {
              refs.lastText = nextText;
              refs.text.textContent = nextText;
            }
          }
          const titleStructureChanged =
            refs.lastTitleMode !== 1 ||
            refs.lastTitleTowerId !== tw.id ||
            refs.lastTitleName !== tw.name ||
            refs.lastTitleLv !== towerLv ||
            refs.lastTitlePct !== pct ||
            refs.lastTitleMaxHp !== maxHpCeil ||
            refs.lastTitleShieldVisible !== shieldVisible;
          const titleHpOrShieldChanged =
            hpCeil !== refs.lastTitleHp || shieldCeil !== refs.lastTitleShield;
          const titleTickDue =
            view.tick - refs.lastTitleTick >= TOWER_TITLE_THROTTLE_TICKS ||
            view.tick < refs.lastTitleTick;
          if (titleStructureChanged || (titleHpOrShieldChanged && titleTickDue)) {
            refs.lastTitleMode = 1;
            refs.lastTitleTowerId = tw.id;
            refs.lastTitleName = tw.name;
            refs.lastTitleLv = towerLv;
            refs.lastTitlePct = pct;
            refs.lastTitleHp = hpCeil;
            refs.lastTitleMaxHp = maxHpCeil;
            refs.lastTitleShield = shieldCeil;
            refs.lastTitleShieldVisible = shieldVisible;
            refs.lastTitleTick = view.tick;
            const lvTag = towerLv > 1 ? ` Lv.${towerLv}` : '';
            const shieldTag = shieldCeil > 0 ? ` · 护盾 +${shieldCeil}` : '';
            const nextTitle = `${LANE_LABELS[lane]}${tw.name}${lvTag} · 生命 ${hpCeil}/${maxHpCeil}${shieldTag}（点击定位该塔）`;
            if (nextTitle !== refs.lastTitle) {
              refs.lastTitle = nextTitle;
              refs.cell.title = nextTitle;
            }
          }
        } else {
          const wavesLeft = tw.towerRebuildWavesLeft ?? 0;
          if (wavesLeft > 0) {
            // Paid and actively rebuilding — 2 waves to complete
            const isWaveLeaking = laneLeaking && view.phase === 'wave';
            const clampedWavesLeft = Math.max(1, Math.min(255, Math.floor(wavesLeft)));
            const visualCode = (2 << 16) | (clampedWavesLeft << 1) | (isWaveLeaking ? 1 : 0);
            if (visualCode !== refs.lastVisualCode) {
              refs.lastVisualCode = visualCode;
              const buildPct = wavesLeft >= 2 ? 28 : 68;
              refs.canRebuildNow = false;
              const classCode = (2 << 8) | (isWaveLeaking ? 1 : 0);
              if (classCode !== refs.lastClassCode) {
                refs.lastClassCode = classCode;
                refs.cell.classList.remove(
                  'is-hidden',
                  'is-danger',
                  'is-ruined',
                  'is-rebuildable',
                  'is-affordable',
                  'is-lv2',
                  'is-lv3',
                );
                refs.cell.classList.add('is-building');
                refs.cell.classList.toggle('is-leaking', isWaveLeaking);
                refs.fill.classList.remove('is-warn', 'is-low');
                refs.fill.classList.add('is-building');
              }
              if (refs.lastPct !== buildPct) {
                refs.lastPct = buildPct;
                refs.fill.style.width = `${buildPct}%`;
              }
              const nextText = `工·余${wavesLeft}波`;
              if (nextText !== refs.lastText) {
                refs.lastText = nextText;
                refs.text.textContent = nextText;
              }
            }
            const leakCount = laneLeaking ? laneStatus.leakingEnemyCount : -1;
            if (
              refs.lastTitleMode !== 2 ||
              refs.lastTitleTowerId !== tw.id ||
              refs.lastTitleName !== tw.name ||
              refs.lastTitleWavesLeft !== wavesLeft ||
              refs.lastTitleLeakCount !== leakCount
            ) {
              refs.lastTitleMode = 2;
              refs.lastTitleTowerId = tw.id;
              refs.lastTitleName = tw.name;
              refs.lastTitleWavesLeft = wavesLeft;
              refs.lastTitleLeakCount = leakCount;
              const nextTitle = laneLeaking
                ? `${LANE_LABELS[lane]}${tw.name}施工中且正在漏兵（${laneStatus.leakingEnemyCount}敌突破）！点击查看`
                : `${LANE_LABELS[lane]}${tw.name}重建施工中 · 再过 ${wavesLeft} 波自动完工（点击查看）`;
              if (nextTitle !== refs.lastTitle) {
                refs.lastTitle = nextTitle;
                refs.cell.title = nextTitle;
              }
            }
          } else {
            // Destroyed and awaiting player commission in prep
            const isPrep = view.phase === 'prep';
            const isPrepAffordable = isPrep && canAffordRebuild;
            const isWaveLeaking = !isPrep && laneLeaking;
            const visualCode =
              (3 << 16) |
              (isPrep ? 8 : 0) |
              (isPrepAffordable ? 4 : 0) |
              (hasRebuildHandler ? 2 : 0) |
              (isWaveLeaking ? 1 : 0);
            if (visualCode !== refs.lastVisualCode) {
              refs.lastVisualCode = visualCode;
              refs.canRebuildNow = isPrepAffordable && hasRebuildHandler;
              const classCode =
                (3 << 8) | (isPrep ? 4 : 0) | (isPrepAffordable ? 2 : 0) | (isWaveLeaking ? 1 : 0);
              if (classCode !== refs.lastClassCode) {
                refs.lastClassCode = classCode;
                refs.cell.classList.add('is-ruined');
                refs.cell.classList.remove(
                  'is-hidden',
                  'is-danger',
                  'is-building',
                  'is-lv2',
                  'is-lv3',
                );
                refs.cell.classList.toggle('is-rebuildable', isPrep);
                refs.cell.classList.toggle('is-affordable', isPrepAffordable);
                refs.cell.classList.toggle('is-leaking', isWaveLeaking);
                refs.fill.classList.remove('is-warn', 'is-low', 'is-building');
              }
              if (refs.lastPct !== 0) {
                refs.lastPct = 0;
                refs.fill.style.width = '0%';
              }
              const nextText = isPrep
                ? canAffordRebuild
                  ? `建${this.rebuildCost}g`
                  : `${this.rebuildCost}g`
                : isWaveLeaking
                  ? '漏兵!'
                  : '缺口';
              if (nextText !== refs.lastText) {
                refs.lastText = nextText;
                refs.text.textContent = nextText;
              }
            }
            const ruinedTitleFlags =
              (isPrep ? 4 : 0) | (isPrepAffordable ? 2 : 0) | (isWaveLeaking ? 1 : 0);
            const leakCount = isWaveLeaking ? laneStatus.leakingEnemyCount : -1;
            if (
              refs.lastTitleMode !== 3 ||
              refs.lastTitleTowerId !== tw.id ||
              refs.lastTitleName !== tw.name ||
              refs.lastTitleRuinedFlags !== ruinedTitleFlags ||
              refs.lastTitleLeakCount !== leakCount
            ) {
              refs.lastTitleMode = 3;
              refs.lastTitleTowerId = tw.id;
              refs.lastTitleName = tw.name;
              refs.lastTitleRuinedFlags = ruinedTitleFlags;
              refs.lastTitleLeakCount = leakCount;
              const nextTitle = isPrep
                ? canAffordRebuild
                  ? `点击花费 ${this.rebuildCost}g 启动${LANE_LABELS[lane]}${tw.name}重建（2 波后完工）`
                  : `需要 ${this.rebuildCost}g 在备战期启动${LANE_LABELS[lane]}${tw.name}重建（2 波后完工）`
                : isWaveLeaking
                  ? `${LANE_LABELS[lane]}${tw.name}失守且正在漏兵（${laneStatus.leakingEnemyCount}敌突破）！点击查看该路`
                  : `${LANE_LABELS[lane]}${tw.name}已摧毁 · 防线出现缺口，备战期可花费 ${this.rebuildCost}g 重建`;
              if (nextTitle !== refs.lastTitle) {
                refs.lastTitle = nextTitle;
                refs.cell.title = nextTitle;
              }
            }
          }
        }
      }
    }

    // Quick [营市·修塔 B], [战况 Tab] & [提前开波 Space]
    const showCampBtn =
      Boolean(this.callbacks.onToggleCamp) && (view.phase === 'prep' || view.phase === 'wave');
    const showScoreboardBtn =
      Boolean(this.callbacks.onToggleScoreboard) &&
      (view.phase === 'prep' || view.phase === 'wave');
    const showPauseBtn =
      Boolean(this.callbacks.onTogglePause) && (view.phase === 'prep' || view.phase === 'wave');
    const campPrimary = view.phase === 'prep' && !this.campOpen;
    const itemCount = playerHero?.items?.length ?? 0;
    const shopReadyNudge =
      showCampBtn &&
      view.activeLanes.length > 1 &&
      view.phase === 'prep' &&
      !this.campOpen &&
      itemCount < 6 &&
      (view.economy.gold >= 1000 || (view.wave >= 2 && itemCount === 0 && view.economy.gold >= 450));
    const desiredCampText = this.campOpen
      ? '关闭营市 B'
      : shopReadyNudge
        ? '营市·可买装 B'
        : '营市·修塔 B';
    if (desiredCampText !== this.lastCampBtnText) {
      this.lastCampBtnText = desiredCampText;
      this.campBtn.textContent = desiredCampText;
    }
    if (shopReadyNudge !== this.lastShopReady) {
      this.lastShopReady = shopReadyNudge;
      this.campBtn.classList.toggle('is-shop-ready', shopReadyNudge);
    }
    const showStartWaveBtn = view.phase === 'prep';
    const repairVisible = damagedTower !== null && (view.phase === 'prep' || view.phase === 'wave');
    const repairDisabled = view.economy.gold < this.repairCost;
    const rebuildMode =
      rebuildReadyTower !== null && view.phase === 'prep'
        ? 'prep_ready'
        : rebuildWaitingTower !== null && (view.phase === 'prep' || view.phase === 'wave')
          ? 'building'
          : rebuildReadyTower !== null && view.phase === 'wave'
            ? 'wave_locked'
            : 'hidden';
    const rebuildDisabled =
      rebuildMode === 'prep_ready'
        ? !canAffordRebuild || !hasRebuildHandler
        : rebuildMode === 'wave_locked';
    const rebuildModeCode =
      rebuildMode === 'hidden'
        ? 0
        : rebuildMode === 'prep_ready'
          ? 1
          : rebuildMode === 'building'
            ? 2
            : 3;
    const actionStateMask =
      (showCampBtn ? 1 : 0) |
      (showScoreboardBtn ? 2 : 0) |
      (showPauseBtn ? 4 : 0) |
      (campPrimary ? 8 : 0) |
      (showStartWaveBtn ? 16 : 0) |
      (repairVisible ? 32 : 0) |
      (repairDisabled ? 64 : 0) |
      (rebuildDisabled ? 128 : 0) |
      (rebuildModeCode << 8);
    if (actionStateMask !== this.lastTopRightActionMask) {
      this.lastTopRightActionMask = actionStateMask;
      this.campBtn.classList.toggle('is-hidden', !showCampBtn);
      this.campBtn.classList.toggle('is-primary', campPrimary);
      this.scoreboardBtn.classList.toggle('is-hidden', !showScoreboardBtn);
      this.pauseBtn.classList.toggle('is-hidden', !showPauseBtn);
      this.startWaveBtn.classList.toggle('is-hidden', !showStartWaveBtn);
      this.repairBtn.classList.toggle('is-hidden', !repairVisible);
      this.repairBtn.disabled = repairDisabled;
      this.rebuildBtn.classList.toggle('is-hidden', rebuildMode === 'hidden');
      this.rebuildBtn.classList.toggle('is-primary', rebuildMode === 'prep_ready');
      this.rebuildBtn.classList.toggle('is-building', rebuildMode === 'building');
      this.rebuildBtn.disabled = rebuildDisabled;
    }

    const isMultiLane = view.activeLanes.length > 1;

    // Quick [修XX塔 60g H] visible when a living tower is damaged
    if (repairVisible && damagedTower !== null) {
      this.currentRepairTowerId = damagedTower.id;
      const tag = formatHudTowerTag(damagedTower, isMultiLane);
      const hpPct = Math.max(1, Math.round((damagedTower.hp / Math.max(1, damagedTower.maxHp)) * 100));
      const hasFortifyCraft = Boolean(view.doctrines?.active?.includes('fortify_craft'));
      const fortifyHint = hasFortifyCraft
        ? ` · 筑城+${DOCTRINE_PARAMS.fortifyRepairShield}盾`
        : '';
      const nextText = `修${tag} ${this.repairCost}g H`;
      const nextTitle = `按 H 或点击花费 ${this.repairCost}g 紧急修缮${tag}（+${this.repairHeal} 耐久，当前 ${hpPct}%）${fortifyHint}`;
      if (nextText !== this.lastRepairBtnText) {
        this.lastRepairBtnText = nextText;
        this.repairBtn.textContent = nextText;
      }
      if (nextTitle !== this.lastRepairBtnTitle) {
        this.lastRepairBtnTitle = nextTitle;
        this.repairBtn.title = nextTitle;
      }
    } else {
      this.currentRepairTowerId = null;
    }

    // Destroyed tower rebuild action button / active 2-wave construction tracker
    let rebuildText = '';
    let rebuildTitle = '';
    if (rebuildMode === 'prep_ready' && rebuildReadyTower !== null) {
      this.currentRebuildTowerId = hasRebuildHandler ? rebuildReadyTower.id : null;
      this.currentRebuildPreviewTowerId = rebuildReadyTower.id;
      this.currentRebuildPreviewKind = 'rebuild';
      this.currentRebuildFocusLane = rebuildReadyTower.lane;
      rebuildText = `重建${formatHudTowerTag(rebuildReadyTower, isMultiLane)} ${this.rebuildCost}g`;
      rebuildTitle = `备战期花费 ${this.rebuildCost}g 启动重建，2 波后自动完工`;
    } else if (rebuildMode === 'building' && rebuildWaitingTower !== null) {
      this.currentRebuildTowerId = null;
      this.currentRebuildPreviewTowerId = rebuildWaitingTower.id;
      this.currentRebuildPreviewKind = 'inspect';
      this.currentRebuildFocusLane = rebuildWaitingTower.lane;
      const wavesLeft = rebuildWaitingTower.towerRebuildWavesLeft ?? 1;
      rebuildText = `${formatHudTowerTag(rebuildWaitingTower, isMultiLane)}施工中 · 余${wavesLeft}波`;
      rebuildTitle = `已付费施工中，再过 ${wavesLeft} 波自动完工（点击查看）`;
    } else if (rebuildMode === 'wave_locked' && rebuildReadyTower !== null) {
      this.currentRebuildTowerId = null;
      this.currentRebuildPreviewTowerId = rebuildReadyTower.id;
      this.currentRebuildPreviewKind = 'inspect';
      this.currentRebuildFocusLane = rebuildReadyTower.lane;
      rebuildText = `${formatHudTowerTag(rebuildReadyTower, isMultiLane)}已毁 · 备战${this.rebuildCost}g重建`;
      rebuildTitle = `等待备战期花费 ${this.rebuildCost}g 启动重建（2 波后完工）`;
    } else {
      this.currentRebuildTowerId = null;
      this.currentRebuildPreviewTowerId = null;
      this.currentRebuildPreviewKind = null;
      this.currentRebuildFocusLane = null;
    }
    if (rebuildText !== this.lastRebuildBtnText) {
      this.lastRebuildBtnText = rebuildText;
      this.rebuildBtn.textContent = rebuildText;
    }
    if (rebuildTitle !== this.lastRebuildBtnTitle) {
      this.lastRebuildBtnTitle = rebuildTitle;
      this.rebuildBtn.title = rebuildTitle;
    }
    if (this.hoveredTowerWorkSource !== 'none') {
      this.syncHoveredTowerWork();
    }
  }

  private setTowerWorkHoverSource(
    source: 'none' | 'repair' | 'rebuild' | 'cell',
    cellRef: TowerCellRefs | null,
  ): void {
    this.hoveredTowerWorkSource = source;
    this.hoveredTowerCellRef = source === 'cell' ? cellRef : null;
    this.syncHoveredTowerWork();
  }

  private syncHoveredTowerWork(): void {
    let nextId: EntityId | null = null;
    let nextKind: TowerWorkPreviewKind | null = null;
    if (this.hoveredTowerWorkSource === 'repair') {
      if (this.currentRepairTowerId !== null) {
        nextId = this.currentRepairTowerId;
        nextKind = 'repair';
      }
    } else if (this.hoveredTowerWorkSource === 'rebuild') {
      if (this.currentRebuildPreviewTowerId !== null && this.currentRebuildPreviewKind !== null) {
        nextId = this.currentRebuildPreviewTowerId;
        nextKind = this.currentRebuildPreviewKind;
      }
    } else if (this.hoveredTowerWorkSource === 'cell' && this.hoveredTowerCellRef !== null) {
      const ref = this.hoveredTowerCellRef;
      if (ref.towerId !== null) {
        nextId = ref.towerId;
        nextKind = ref.canRebuildNow ? 'rebuild' : 'inspect';
      }
    }
    if (
      nextId === this.lastEmittedTowerHoverId &&
      nextKind === this.lastEmittedTowerHoverKind
    ) {
      return;
    }
    this.lastEmittedTowerHoverId = nextId;
    this.lastEmittedTowerHoverKind = nextKind;
    if (nextId !== null && nextKind !== null) {
      this.callbacks.onHoverTowerWork?.({ towerId: nextId, kind: nextKind });
    } else {
      this.callbacks.onHoverTowerWork?.(null);
    }
  }

  private updateLanePillsAndEdgeAlerts(
    view: SimWorldView,
    alerts: Readonly<Record<LaneId, LaneAlertStatus>>,
    viewport: ViewportRect | null,
  ): void {
    const isMultiLane = view.activeLanes.length > 1;
    const isPlaying = view.phase === 'wave' || view.phase === 'prep';

    let visibleBreachCount = 0;
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const status = alerts[lane];
      if (isPlaying && view.activeLanes.includes(lane) && (status.missingTowers > 0 || status.isLeaking)) {
        visibleBreachCount += 1;
      }
    }
    const useCompactBreach = visibleBreachCount >= 3;

    let anyBreachVisible = false;
    let topEdgeAlertVisible = false;

    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      const status = alerts[lane];
      const pill = this.lanePills[lane];
      const active = view.activeLanes.includes(lane);

      // 1. Top-center persistent breach & leak strip (visible on lost tower OR inner-bypass leak)
      const chipRef = this.breachChips[lane];
      const showBreachChip = isPlaying && active && (status.missingTowers > 0 || status.isLeaking);
      if (showBreachChip) {
        anyBreachVisible = true;
        const allRebuilding =
          status.missingTowers > 0 && status.rebuildingTowers === status.missingTowers;
        const tierKey = status.breachedTier ?? 'outer';
        const stateTag = status.isLeaking
          ? 'leaking'
          : allRebuilding
            ? 'rebuilding'
            : 'breach';
        let mainText = '';
        let subText = '';
        if (status.isLeaking) {
          if (status.leakKind === 'bypass') {
            mainText = `⚠ ${LANE_LABELS[lane]}漏怪`;
            subText = useCompactBreach
              ? `内城·${status.leakingEnemyCount}敌`
              : `突破内城 · ${status.leakingEnemyCount}敌直扑烽火台`;
          } else {
            mainText = `⚠ ${LANE_LABELS[lane]}漏兵`;
            const breachLabel =
              status.livingTowers === 0 ? (useCompactBreach ? '全破' : '防线全破') : TIER_BREACH_SHORT[tierKey];
            subText = useCompactBreach
              ? `${breachLabel}·${status.leakingEnemyCount}敌`
              : `${breachLabel} · ${status.leakingEnemyCount}敌突破`;
          }
        } else if (allRebuilding) {
          mainText = useCompactBreach
            ? `⚒ ${LANE_LABELS[lane]}施工`
            : `⚒ ${LANE_LABELS[lane]}缺口施工`;
          subText = useCompactBreach
            ? `余${status.minRebuildWavesLeft}波`
            : `余${status.minRebuildWavesLeft}波 · 仍需协防`;
        } else {
          mainText = useCompactBreach
            ? `△ ${LANE_LABELS[lane]}缺口`
            : `△ ${LANE_LABELS[lane]}防线缺口`;
          const lostSummary =
            status.missingTowers >= 2
              ? `失${status.missingTowers}塔`
              : `${TIER_FULL_NAMES[tierKey]}已毁`;
          subText = useCompactBreach
            ? lostSummary
            : view.phase === 'prep'
              ? `${lostSummary} · 备战可重建`
              : `${lostSummary} · 严防漏兵`;
        }
        const chipKey = `${stateTag}|${mainText}|${subText}`;
        if (chipKey !== chipRef.lastKey) {
          chipRef.lastKey = chipKey;
          chipRef.button.dataset.state = stateTag;
          chipRef.button.classList.add('is-visible');
          chipRef.button.classList.toggle('is-leaking', stateTag === 'leaking');
          chipRef.button.classList.toggle('is-rebuilding', stateTag === 'rebuilding');
          chipRef.mainEl.textContent = mainText;
          chipRef.subEl.textContent = subText;
          chipRef.button.title = `点击立刻切镜查看${LANE_LABELS[lane]}漏怪/缺口`;
        }
      } else if (chipRef.lastKey !== '') {
        chipRef.lastKey = '';
        chipRef.button.dataset.state = 'hidden';
        chipRef.button.classList.remove('is-visible', 'is-leaking', 'is-rebuilding');
      }

      // 1b. Notify audio cue when a lane starts leaking (or keeps leaking after 6s) during wave
      if (active && view.phase === 'wave' && status.isLeaking) {
        const wasLeaking = this.prevLeakingByLane[lane];
        const ticksSinceAlert = view.tick - this.lastLeakAlertTickByLane[lane];
        if (!wasLeaking || ticksSinceAlert < 0 || ticksSinceAlert >= 6 * SIM_TICK_RATE) {
          this.lastLeakAlertTickByLane[lane] = view.tick;
          this.callbacks.onLaneLeak?.(lane, status);
        }
        this.prevLeakingByLane[lane] = true;
      } else {
        this.prevLeakingByLane[lane] = false;
      }

      // 2. Top-left minimap 3-lane urgency pills (middle pill dynamically tracks Central Astral Altar on Map 2)
      if (isMultiLane && active) {
        const tag = status.isLeaking
          ? status.leakKind === 'bypass'
            ? '漏怪!'
            : '漏兵!'
          : status.hasBoss && status.reason !== '烽火台受袭'
            ? '★首领!'
            : status.urgency === 'critical'
              ? '告急!'
              : status.missingTowers > 0
                ? '缺口'
                : status.urgency === 'pressure'
                  ? '承压'
                  : '稳固';
        const pillText = `${LANE_LABELS[lane]} ${tag}`;
        if (pillText !== this.lastLanePillText[lane]) {
          this.lastLanePillText[lane] = pillText;
          pill.textContent = pillText;
          const hotkey = lane === 'left' ? 'F1' : lane === 'mid' ? 'F2' : 'F3';
          pill.title = `点击或按 ${hotkey} 切镜查看${LANE_LABELS[lane]}防线`;
        }
        const nextPressure = status.urgency === 'pressure';
        const nextCritical = status.urgency === 'critical';
        if (nextPressure !== this.lastLanePillPressure[lane]) {
          this.lastLanePillPressure[lane] = nextPressure;
          pill.classList.toggle('is-pressure', nextPressure);
        }
        if (nextCritical !== this.lastLanePillCritical[lane]) {
          this.lastLanePillCritical[lane] = nextCritical;
          pill.classList.toggle('is-critical', nextCritical);
        }
      } else if (isMultiLane && lane === 'mid' && this.currentAltarView) {
        const av = this.currentAltarView;
        const enemyCapturing =
          av.active &&
          av.owner === 'neutral' &&
          !av.contested &&
          av.enemiesInside > 0 &&
          av.control <= -35;
        const allyCapturing =
          av.active &&
          av.owner === 'neutral' &&
          !av.contested &&
          av.allyHeroesInside > 0 &&
          av.control >= 35;
        const altarTag = !av.active
          ? view.wave < 2
            ? '待启'
            : '休眠'
          : av.owner === 'ally'
            ? '共鸣'
            : av.owner === 'enemy'
              ? '失守!'
              : av.contested
                ? '争夺'
                : enemyCapturing
                  ? '敌袭!'
                  : '中立';
        const pillText = `星坛 ${altarTag}`;
        if (pillText !== this.lastLanePillText[lane]) {
          this.lastLanePillText[lane] = pillText;
          pill.textContent = pillText;
          pill.title = '点击或按 F2 切镜查看中轴星坛';
        }
        const isCritical = av.active && (av.owner === 'enemy' || enemyCapturing);
        const isPressure =
          av.active && !isCritical && av.owner === 'neutral' && (av.contested || allyCapturing);
        if (isPressure !== this.lastLanePillPressure[lane]) {
          this.lastLanePillPressure[lane] = isPressure;
          pill.classList.toggle('is-pressure', isPressure);
        }
        if (isCritical !== this.lastLanePillCritical[lane]) {
          this.lastLanePillCritical[lane] = isCritical;
          pill.classList.toggle('is-critical', isCritical);
        }
      }

      // 3. Screen-edge offscreen lane / Boss / Map-2 Astral Altar & Beacon danger warnings
      // Suppress redundant top-center mid edge alert when top-center breach chip already announces mid lane.
      const edgeRef = this.edgeAlerts[lane];
      let showEdge = false;
      let edgeCritical = false;
      let edgeTitle = '';
      let edgeSub = '';
      let edgeFocusPos: Vec2 | null = null;

      if (isMultiLane && active && isPlaying) {
        const hasActionableOffscreenThreat =
          status.isLeaking ||
          status.hasBoss ||
          status.urgency === 'critical' ||
          (view.phase === 'wave' && status.urgency === 'pressure' && status.enemyCount > 0);
        const duplicateTopBreach = lane === 'mid' && showBreachChip;
        showEdge =
          !duplicateTopBreach &&
          hasActionableOffscreenThreat &&
          isPointOutsideViewport(status.focusPos, viewport);
        if (showEdge) {
          edgeCritical = status.urgency === 'critical';
          edgeTitle = status.isLeaking
            ? `${LANE_ARROW_BY_LANE[lane]} ${LANE_LABELS[lane]}${status.leakKind === 'bypass' ? '漏怪！' : '漏兵！'}`
            : status.hasBoss && status.reason !== '烽火台受袭'
              ? `${LANE_ARROW_BY_LANE[lane]} ${LANE_LABELS[lane]}首领！`
              : status.urgency === 'critical'
                ? `${LANE_ARROW_BY_LANE[lane]} ${LANE_LABELS[lane]}告急！`
                : `${LANE_ARROW_BY_LANE[lane]} ${LANE_LABELS[lane]}承压`;
          edgeSub = status.isLeaking
            ? `${status.reason} (${status.leakingEnemyCount}敌)`
            : status.reason;
        }
      } else if (isMultiLane && !active && lane === 'mid' && isPlaying && this.currentAltarView) {
        const av = this.currentAltarView;
        if (
          view.phase === 'wave' &&
          status.urgency === 'critical' &&
          status.reason === '烽火台受袭' &&
          isPointOutsideViewport(status.focusPos, viewport)
        ) {
          showEdge = true;
          edgeCritical = true;
          edgeTitle = '▲ 烽火台受袭！';
          edgeSub = '敌军攻打烽火台·速回援';
          edgeFocusPos = status.focusPos;
        } else if (status.hasBoss && isPointOutsideViewport(status.focusPos, viewport)) {
          showEdge = true;
          edgeCritical = true;
          edgeTitle = '▲ 中轴首领！';
          edgeSub = status.reason;
          edgeFocusPos = status.focusPos;
        } else if (
          view.phase === 'wave' &&
          av.active &&
          isPointOutsideViewport(av.pos, viewport)
        ) {
          if (av.owner === 'enemy' && av.buffRemainingTicks > 0) {
            showEdge = true;
            edgeCritical = true;
            edgeTitle = '▲ 星坛失守！';
            edgeSub = '夜潮蚀坛·敌军狂涌!';
            edgeFocusPos = av.pos;
          } else if (av.contested) {
            showEdge = true;
            edgeCritical = false;
            edgeTitle = '▲ 星坛争夺';
            edgeSub = '中轴星坛激战中';
            edgeFocusPos = av.pos;
          } else if (av.owner === 'neutral' && av.enemiesInside > 0 && av.control <= -35) {
            showEdge = true;
            edgeCritical = true;
            edgeTitle = '▲ 星坛遭夺！';
            edgeSub = '敌军正在夺取星渊古坛';
            edgeFocusPos = av.pos;
          }
        }
      }

      if (lane === 'mid' && showEdge) {
        topEdgeAlertVisible = true;
      }

      edgeRef.focusPos = showEdge ? edgeFocusPos : null;
      const nextEdgeCritical = showEdge && edgeCritical;
      if (showEdge !== edgeRef.lastVisible) {
        edgeRef.lastVisible = showEdge;
        edgeRef.button.classList.toggle('is-visible', showEdge);
      }
      if (nextEdgeCritical !== edgeRef.lastCritical) {
        edgeRef.lastCritical = nextEdgeCritical;
        edgeRef.button.classList.toggle('is-critical', nextEdgeCritical);
      }
      if (showEdge) {
        const nextKey = `${edgeTitle}|${edgeSub}`;
        if (nextKey !== edgeRef.lastKey) {
          edgeRef.lastKey = nextKey;
          edgeRef.titleEl.textContent = edgeTitle;
          edgeRef.subEl.textContent = edgeSub;
        }
      }
    }

    const laneChromeMask =
      (isMultiLane ? 1 : 0) |
      (useCompactBreach ? 2 : 0) |
      (anyBreachVisible ? 4 : 0) |
      (topEdgeAlertVisible ? 8 : 0);
    if (laneChromeMask !== this.lastLaneChromeMask) {
      this.lastLaneChromeMask = laneChromeMask;
      this.breachStripEl.classList.toggle('is-visible', anyBreachVisible);
      this.lanePillWrap.classList.toggle('is-hidden', !isMultiLane);
      this.breachStripEl.classList.toggle('is-compact', useCompactBreach);
      this.root.classList.toggle('has-breach-strip', anyBreachVisible);
      this.root.classList.toggle('has-top-edge-alert', topEdgeAlertVisible);
    }
  }

  private updateHeroPanel(hero: UnitState | null): void {
    if (!hero) {
      return;
    }

    const silhouette: HeroSilhouette =
      hero.heroId === 'duskbell'
        ? 'bell'
        : hero.heroId === 'wayweaver'
          ? 'compass'
          : (hero.silhouette ?? 'blade');
    const safeAccentNum =
      typeof hero.accentColor === 'number' && Number.isFinite(hero.accentColor) && hero.accentColor >= 0
        ? Math.floor(hero.accentColor) & 0xffffff
        : -1;
    if (silhouette !== this.lastHeroBadgeSilhouette || safeAccentNum !== this.lastHeroBadgeAccent) {
      this.lastHeroBadgeSilhouette = silhouette;
      this.lastHeroBadgeAccent = safeAccentNum;
      const accentHex = toHexColor(hero.accentColor, '#f2b84b');
      const badgeKey = `${silhouette}:${accentHex}`;
      if (badgeKey !== this.lastHeroBadgeKey) {
        this.lastHeroBadgeKey = badgeKey;
        this.heroSvgHost.innerHTML = createHeroSilhouetteSvg(silhouette, accentHex);
      }
    }

    const heroName = hero.name || '巡垣先锋';
    if (heroName !== this.lastHeroName) {
      this.lastHeroName = heroName;
      this.heroNameEl.textContent = heroName;
    }
    const safeHeroLevel =
      typeof hero.level === 'number' && Number.isFinite(hero.level) ? hero.level : 1;
    if (safeHeroLevel !== this.lastHeroLvNum) {
      this.lastHeroLvNum = safeHeroLevel;
      const heroLv = `${safeHeroLevel}`;
      if (heroLv !== this.lastHeroLv) {
        this.lastHeroLv = heroLv;
        this.heroLvEl.textContent = heroLv;
      }
    }

    const safeRespawnTicks =
      typeof hero.respawnTicks === 'number' && Number.isFinite(hero.respawnTicks)
        ? hero.respawnTicks
        : 0;
    const isRespawning = !hero.alive && safeRespawnTicks > 0;
    const respawnSec = isRespawning ? Math.ceil(safeRespawnTicks / SIM_TICK_RATE) : 0;
    const respawnVal = isRespawning ? respawnSec : safeHeroLevel;
    if (isRespawning !== this.lastHeroRespawning || respawnVal !== this.lastHeroRespawnVal) {
      this.lastHeroRespawning = isRespawning;
      this.lastHeroRespawnVal = respawnVal;
      const respawnText = isRespawning ? `重聚 ${respawnSec}s` : `Lv.${safeHeroLevel}`;
      if (respawnText !== this.lastHeroRespawn) {
        this.lastHeroRespawn = respawnText;
        this.heroRespawnEl.textContent = respawnText;
      }
    }

    const xp = hero.xp ?? 0;
    const xpToNext = hero.xpToNext ?? 100;
    const xpPct = xpToNext > 0 ? clamp((xp / xpToNext) * 100, 0, 100) : 100;
    const xpHalfPct = Math.round(xpPct * 2);
    if (xpHalfPct !== this.lastHeroXpHalfPct) {
      this.lastHeroXpHalfPct = xpHalfPct;
      const xpWidth = `${(xpHalfPct * 0.5).toFixed(1)}%`;
      if (xpWidth !== this.lastHeroXpWidth) {
        this.lastHeroXpWidth = xpWidth;
        this.heroXpFillEl.style.width = xpWidth;
      }
    }

    const rawMaxHp = Number.isFinite(hero.maxHp) ? hero.maxHp : 1;
    const rawHp = Number.isFinite(hero.hp) ? hero.hp : 0;
    const rawShield = Number.isFinite(hero.shield) ? hero.shield : 0;
    const maxHp = Math.max(1, rawMaxHp);
    const hp = Math.max(0, rawHp);
    const shield = Math.max(0, rawShield);
    const totalPool = Math.max(maxHp, hp + shield);
    const hpPct = clamp((hp / totalPool) * 100, 0, 100);
    const shieldPct = clamp((shield / totalPool) * 100, 0, 100 - hpPct);

    const hpHalfPct = Math.round(hpPct * 2);
    if (hpHalfPct !== this.lastHeroHpHalfPct) {
      this.lastHeroHpHalfPct = hpHalfPct;
      const hpWidth = `${(hpHalfPct * 0.5).toFixed(1)}%`;
      if (hpWidth !== this.lastHeroHpWidth) {
        this.lastHeroHpWidth = hpWidth;
        this.heroHpFillEl.style.width = hpWidth;
        this.heroShieldFillEl.style.left = hpWidth;
      }
    }
    const shieldHalfPct = Math.round(shieldPct * 2);
    if (shieldHalfPct !== this.lastHeroShieldHalfPct) {
      this.lastHeroShieldHalfPct = shieldHalfPct;
      const shieldWidth = `${(shieldHalfPct * 0.5).toFixed(1)}%`;
      if (shieldWidth !== this.lastHeroShieldWidth) {
        this.lastHeroShieldWidth = shieldWidth;
        this.heroShieldFillEl.style.width = shieldWidth;
      }
    }
    const hpCeil = Math.ceil(hp);
    const shieldCeil = shield >= 1 ? Math.ceil(shield) : 0;
    const maxHpCeil = Math.ceil(maxHp);
    if (
      hpCeil !== this.lastHeroHpCeil ||
      shieldCeil !== this.lastHeroShieldCeil ||
      maxHpCeil !== this.lastHeroMaxHpCeil
    ) {
      this.lastHeroHpCeil = hpCeil;
      this.lastHeroShieldCeil = shieldCeil;
      this.lastHeroMaxHpCeil = maxHpCeil;
      const hpText =
        shieldCeil > 0 ? `${hpCeil} (+${shieldCeil}) / ${maxHpCeil}` : `${hpCeil} / ${maxHpCeil}`;
      if (hpText !== this.lastHeroHpText) {
        this.lastHeroHpText = hpText;
        this.heroHpTextEl.textContent = hpText;
      }
    }

    const rawMaxMana = Number.isFinite(hero.maxMana) ? hero.maxMana : 1;
    const rawMana = Number.isFinite(hero.mana) ? hero.mana : 0;
    const maxMana = Math.max(1, rawMaxMana);
    const mana = Math.max(0, rawMana);
    const manaPct = clamp((mana / maxMana) * 100, 0, 100);
    const manaHalfPct = Math.round(manaPct * 2);
    if (manaHalfPct !== this.lastHeroManaHalfPct) {
      this.lastHeroManaHalfPct = manaHalfPct;
      const manaWidth = `${(manaHalfPct * 0.5).toFixed(1)}%`;
      if (manaWidth !== this.lastHeroManaWidth) {
        this.lastHeroManaWidth = manaWidth;
        this.heroManaFillEl.style.width = manaWidth;
      }
    }
    const manaFloor = Math.floor(mana);
    const maxManaFloor = Math.floor(maxMana);
    if (manaFloor !== this.lastHeroManaFloor || maxManaFloor !== this.lastHeroMaxManaFloor) {
      this.lastHeroManaFloor = manaFloor;
      this.lastHeroMaxManaFloor = maxManaFloor;
      const manaText = `${manaFloor} / ${maxManaFloor}`;
      if (manaText !== this.lastHeroManaText) {
        this.lastHeroManaText = manaText;
        this.heroManaTextEl.textContent = manaText;
      }
    }
  }

  private updatePlayerStatusStrip(hero: UnitState | null, phase: GamePhase): void {
    const isPlaying = phase === 'prep' || phase === 'wave';
    const statuses = hero !== null && hero.alive && isPlaying ? hero.statuses : null;
    if (!statuses || statuses.length === 0) {
      if (this.lastPlayerStatusesKey !== 'hidden') {
        this.lastPlayerStatusesKey = 'hidden';
        this.lastPlayerStatusCount = 0;
        this.playerStatusesEl.classList.remove('is-visible');
        for (let i = 0; i < this.playerStatusPills.length; i++) {
          const pill = this.playerStatusPills[i];
          pill.className = 'bl-hud-status-pill is-hidden';
          pill.dataset.kind = '';
          pill.textContent = '';
          pill.title = '';
        }
      }
      return;
    }

    const maxTicks = this.playerStatusMaxTicksScratch;
    maxTicks.fill(0);
    let anyActive = false;

    for (let i = 0; i < statuses.length; i++) {
      const st = statuses[i];
      if (!st || !Number.isFinite(st.remainingTicks) || st.remainingTicks <= 0) {
        continue;
      }
      if (
        st.kind === 'shield' &&
        (!Number.isFinite(st.magnitude) || st.magnitude <= SHIELD_ACTIVE_EPSILON)
      ) {
        continue;
      }
      const idx: number | undefined = PLAYER_STATUS_INDEX_BY_KIND[st.kind];
      if (typeof idx !== 'number') {
        continue;
      }
      if (st.remainingTicks > maxTicks[idx]) {
        maxTicks[idx] = st.remainingTicks;
        anyActive = true;
      }
    }

    if (!anyActive) {
      if (this.lastPlayerStatusesKey !== 'hidden') {
        this.lastPlayerStatusesKey = 'hidden';
        this.lastPlayerStatusCount = 0;
        this.playerStatusesEl.classList.remove('is-visible');
        for (let i = 0; i < this.playerStatusPills.length; i++) {
          const pill = this.playerStatusPills[i];
          pill.className = 'bl-hud-status-pill is-hidden';
          pill.dataset.kind = '';
          pill.textContent = '';
          pill.title = '';
        }
      }
      return;
    }

    let count = 0;
    const selectedIdx = this.playerStatusSelectedIdx;
    const selectedSec = this.playerStatusSelectedSec;
    for (let p = 0; p < PLAYER_STATUS_SPECS.length && count < PLAYER_STATUS_MAX_PILLS; p++) {
      const ticks = maxTicks[p];
      if (ticks <= 0) {
        continue;
      }
      const sec = Math.max(1, Math.ceil(ticks / SIM_TICK_RATE));
      selectedIdx[count] = p;
      selectedSec[count] = sec;
      count += 1;
    }

    // Zero-allocation 60Hz fast-path diff before constructing string signature or touching DOM
    const lastIdx = this.lastPlayerStatusIdx;
    const lastSec = this.lastPlayerStatusSec;
    let unchanged =
      this.lastPlayerStatusesKey !== '' &&
      this.lastPlayerStatusesKey !== 'hidden' &&
      count === this.lastPlayerStatusCount;
    if (unchanged) {
      for (let i = 0; i < count; i++) {
        if (selectedIdx[i] !== lastIdx[i] || selectedSec[i] !== lastSec[i]) {
          unchanged = false;
          break;
        }
      }
    }
    if (unchanged) {
      return;
    }

    let sig = '';
    for (let i = 0; i < count; i++) {
      const p = selectedIdx[i];
      const sec = selectedSec[i];
      lastIdx[i] = p;
      lastSec[i] = sec;
      sig += i === 0 ? `${p}:${sec}` : `|${p}:${sec}`;
    }
    this.lastPlayerStatusCount = count;
    this.lastPlayerStatusesKey = sig;
    this.playerStatusesEl.classList.add('is-visible');

    for (let i = 0; i < this.playerStatusPills.length; i++) {
      const pill = this.playerStatusPills[i];
      if (i < count) {
        const spec = PLAYER_STATUS_SPECS[selectedIdx[i]];
        const sec = selectedSec[i];
        pill.className = `bl-hud-status-pill ${spec.toneClass}`;
        pill.dataset.kind = spec.kind;
        pill.textContent = `${spec.label} ${sec}s`;
        pill.title = `${spec.title}（剩余 ${sec}s）`;
      } else {
        pill.className = 'bl-hud-status-pill is-hidden';
        pill.dataset.kind = '';
        pill.textContent = '';
        pill.title = '';
      }
    }
  }

  private updateSkillCards(hero: UnitState | null, phase: GamePhase, tick: number): void {
    const isPlaying = phase === 'prep' || phase === 'wave';
    const isFallen = hero !== null && !hero.alive;
    const canAct = hero !== null && hero.alive && isPlaying;

    let stunTicks = 0;
    let silenceTicks = 0;
    let tauntTicks = 0;
    let rootTicks = 0;
    if (hero !== null && canAct && hero.statuses && hero.statuses.length > 0) {
      for (let s = 0; s < hero.statuses.length; s++) {
        const st = hero.statuses[s];
        if (!st || !Number.isFinite(st.remainingTicks) || st.remainingTicks <= 0) {
          continue;
        }
        if (st.kind === 'stun') {
          if (st.remainingTicks > stunTicks) stunTicks = st.remainingTicks;
        } else if (st.kind === 'silence') {
          if (st.remainingTicks > silenceTicks) silenceTicks = st.remainingTicks;
        } else if (st.kind === 'taunt') {
          if (st.remainingTicks > tauntTicks) tauntTicks = st.remainingTicks;
        } else if (st.kind === 'root') {
          if (st.remainingTicks > rootTicks) rootTicks = st.remainingTicks;
        }
      }
    }

    const maxHardCcTicks = Math.max(stunTicks, silenceTicks, tauntTicks);
    let hardCcLabel = '';
    if (stunTicks > 0) {
      hardCcLabel = '眩晕';
    } else if (silenceTicks > 0) {
      hardCcLabel = '沉默';
    } else if (tauntTicks > 0) {
      hardCcLabel = '嘲讽';
    }

    for (let i = 0; i < SKILL_SLOTS.length; i++) {
      const slot = SKILL_SLOTS[i];
      const refs = this.skillCards[slot];
      const rawCdTicks = hero?.skillCooldownTicks?.[slot] ?? 0;
      const cdTicks = Number.isFinite(rawCdTicks) && rawCdTicks > 0 ? rawCdTicks : 0;
      const prevTicks = this.prevCooldownTicks[slot];

      if (cdTicks > prevTicks) {
        this.observedMaxCdTicks[slot] = Math.max(cdTicks, 1);
      }
      this.prevCooldownTicks[slot] = cdTicks;

      const rank = hero?.skillRanks?.[slot] ?? 1;
      const isLocked = rank <= 0;
      if (hero !== null) {
        if (this.prevSkillLocked[slot] === true && !isLocked) {
          this.skillUnlockFlashUntilTick[slot] = tick + Math.round(3.25 * SIM_TICK_RATE);
        }
        this.prevSkillLocked[slot] = isLocked;
      }
      const justUnlocked =
        canAct &&
        !isLocked &&
        this.skillUnlockFlashUntilTick[slot] >= 0 &&
        tick <= this.skillUnlockFlashUntilTick[slot];
      if (justUnlocked !== refs.lastJustUnlocked) {
        refs.lastJustUnlocked = justUnlocked;
        refs.button.classList.toggle('is-just-unlocked', justUnlocked);
      }
      const onCd = cdTicks > 0;
      const costs = refs.spec.manaCosts;
      const baseManaCost =
        costs && costs.length > 0
          ? costs[clamp(Math.max(1, rank) - 1, 0, costs.length - 1)]
          : refs.spec.manaCost;
      const isFreeRecast = canAct && !isLocked && !onCd && refs.freeCastOverride;
      const effectiveManaCost = isFreeRecast ? 0 : baseManaCost;
      if (effectiveManaCost !== refs.lastManaCost) {
        refs.lastManaCost = effectiveManaCost;
        refs.manaBadge.textContent = `${effectiveManaCost}`;
      }
      const displayName = isFreeRecast && refs.nameOverride ? refs.nameOverride : refs.spec.name;
      if (displayName !== refs.lastDisplayName) {
        refs.lastDisplayName = displayName;
        refs.nameEl.textContent = displayName;
      }
      if (isFreeRecast !== refs.lastFreeRecast) {
        refs.lastFreeRecast = isFreeRecast;
        refs.button.classList.toggle('is-free-recast', isFreeRecast);
      }

      const rootBlocked =
        hero !== null &&
        canAct &&
        rootTicks > 0 &&
        isSkillBlockedByRoot(hero.heroId, slot, isFreeRecast);
      let slotCcLabel = '';
      let slotCcTicks = 0;
      let isRootLock = false;
      if (maxHardCcTicks > 0) {
        slotCcLabel = hardCcLabel;
        slotCcTicks = rootBlocked ? Math.max(maxHardCcTicks, rootTicks) : maxHardCcTicks;
      } else if (rootBlocked) {
        slotCcLabel = '禁锢';
        slotCcTicks = rootTicks;
        isRootLock = true;
      }
      const isCcLocked = slotCcTicks > 0;
      const showCcOverlay = isCcLocked && !isLocked && (!onCd || slotCcTicks >= cdTicks);

      const insufficientMana =
        hero !== null &&
        effectiveManaCost > 0 &&
        (!Number.isFinite(hero.mana) || hero.mana + 1e-6 < effectiveManaCost);
      const isReady = canAct && !isLocked && !onCd && !insufficientMana && !isCcLocked;
      const onCdOrLocked = onCd || isLocked;
      const isOom = canAct && !isLocked && !onCd && insufficientMana;

      const readyFlashDurationTicks =
        slot === 'R' ? SKILL_ULT_READY_FLASH_TICKS : SKILL_READY_FLASH_TICKS;
      const canShimmerReady = isReady && !justUnlocked && !isFreeRecast;
      if (canShimmerReady && prevTicks > 0 && cdTicks === 0 && Number.isFinite(tick)) {
        this.skillReadyFlashUntilTick[slot] = tick + readyFlashDurationTicks;
      } else if (!canShimmerReady) {
        this.skillReadyFlashUntilTick[slot] = -1;
      }
      const flashUntil = this.skillReadyFlashUntilTick[slot];
      const justReady =
        canShimmerReady &&
        Number.isFinite(tick) &&
        flashUntil >= 0 &&
        tick < flashUntil &&
        flashUntil - tick <= readyFlashDurationTicks;
      if (!justReady && flashUntil >= 0) {
        this.skillReadyFlashUntilTick[slot] = -1;
      }

      if (isReady !== refs.lastReady) {
        refs.lastReady = isReady;
        refs.button.classList.toggle('is-ready', isReady);
      }
      if (justReady !== refs.lastJustReady) {
        refs.lastJustReady = justReady;
        refs.button.classList.toggle('is-just-ready', justReady);
      }
      if (onCdOrLocked !== refs.lastOnCdOrLocked) {
        refs.lastOnCdOrLocked = onCdOrLocked;
        refs.button.classList.toggle('is-cd', onCdOrLocked);
      }
      if (isOom !== refs.lastOom) {
        refs.lastOom = isOom;
        refs.button.classList.toggle('is-oom', isOom);
      }
      if (isCcLocked !== refs.lastCcLocked) {
        refs.lastCcLocked = isCcLocked;
        refs.button.classList.toggle('is-cc-locked', isCcLocked);
      }
      if (showCcOverlay !== refs.lastCcOverlay) {
        refs.lastCcOverlay = showCcOverlay;
        refs.button.classList.toggle('is-cc-overlay', showCcOverlay);
      }
      if (isRootLock !== refs.lastCcRoot) {
        refs.lastCcRoot = isRootLock;
        refs.button.classList.toggle('is-cc-root', isRootLock);
      }
      if (isFallen !== refs.lastFallen) {
        refs.lastFallen = isFallen;
        refs.button.classList.toggle('is-fallen', isFallen);
      }

      if (isLocked) {
        if (refs.lastCdMaskStep !== 50) {
          refs.lastCdMaskStep = 50;
          refs.lastCdMaskTransform = 'scaleY(1)';
          refs.cdMask.style.transform = 'scaleY(1)';
        }
        const rawUnlock = refs.spec.unlockLevel;
        const unlockLv =
          typeof rawUnlock === 'number' && Number.isFinite(rawUnlock) && rawUnlock > 0
            ? Math.floor(rawUnlock)
            : 0;
        const textCode = -(100 + unlockLv);
        if (textCode !== refs.lastCdTextCode) {
          refs.lastCdTextCode = textCode;
          const nextCdText = unlockLv > 0 ? `Lv.${unlockLv}` : '未解锁';
          if (nextCdText !== refs.lastCdText) {
            refs.lastCdText = nextCdText;
            refs.cdText.textContent = nextCdText;
          }
        }
      } else if (showCcOverlay) {
        if (refs.lastCdMaskStep !== 50) {
          refs.lastCdMaskStep = 50;
          refs.lastCdMaskTransform = 'scaleY(1)';
          refs.cdMask.style.transform = 'scaleY(1)';
        }
        refs.lastCdTextCode = -2;
        if (slotCcLabel !== refs.lastCdText) {
          refs.lastCdText = slotCcLabel;
          refs.cdText.textContent = slotCcLabel;
        }
      } else if (onCd) {
        const cdSec = cdTicks / SIM_TICK_RATE;
        const ratio = clamp(cdTicks / Math.max(1, this.observedMaxCdTicks[slot]), 0, 1);
        // Quantize to 2% steps (~1.2px on 64px card) using GPU-composited scaleY (zero layout recalc)
        const step = Math.round(ratio * 50);
        if (step !== refs.lastCdMaskStep) {
          refs.lastCdMaskStep = step;
          const nextMaskTransform = `scaleY(${(step / 50).toFixed(2)})`;
          if (nextMaskTransform !== refs.lastCdMaskTransform) {
            refs.lastCdMaskTransform = nextMaskTransform;
            refs.cdMask.style.transform = nextMaskTransform;
          }
        }
        // Offset sub-second codes by +1 so `0` is exclusively reserved for the ready/empty state
        const textCode = cdSec >= 1 ? 1000 + Math.ceil(cdSec) : 1 + Math.round(cdSec * 10);
        if (textCode !== refs.lastCdTextCode) {
          refs.lastCdTextCode = textCode;
          const nextCdText = cdSec >= 1 ? `${Math.ceil(cdSec)}` : cdSec.toFixed(1);
          if (nextCdText !== refs.lastCdText) {
            refs.lastCdText = nextCdText;
            refs.cdText.textContent = nextCdText;
          }
        }
      } else {
        if (refs.lastCdMaskStep !== 0) {
          refs.lastCdMaskStep = 0;
          refs.lastCdMaskTransform = 'scaleY(0)';
          refs.cdMask.style.transform = 'scaleY(0)';
        }
        if (refs.lastCdTextCode !== 0) {
          refs.lastCdTextCode = 0;
          if (refs.lastCdText !== '') {
            refs.lastCdText = '';
            refs.cdText.textContent = '';
          }
        }
      }
    }
  }

  private updatePhaseAnnouncements(view: SimWorldView, events: readonly SimEvent[]): void {
    if (events.length === 0) {
      // Show opening banner once on battle start
      if (this.lastAnnouncedPhaseKey === '' && (view.phase === 'prep' || view.phase === 'wave')) {
        this.announcePhase(view.phase, view.wave, view.activeLanes.length > 1);
      }
      return;
    }

    const isMultiLane = view.activeLanes.length > 1;
    // Prioritize banners within a single tick: victory/defeat hides banner; else beast_slain > boss_slain > doctrine > rebuilt > destroyed > started > phase_change > companion_fallen
    let phaseEventPhase: GamePhase | null = null;
    let phaseEventWave = 0;
    let beastSlainSec = 0;
    let bossSlain = false;
    let fallenCompanionId: EntityId | null = null;
    let selectedDoctrineId: BattlefieldDoctrineId | null = null;
    let rebuiltLabels: string[] | null = null;
    let destroyedLabels: string[] | null = null;
    let hasStartedEvent = false;
    let startedLabel = '';
    let startedCost = 0;
    let startedWavesLeft = 0;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'phase_change') {
        phaseEventPhase = ev.phase;
        phaseEventWave = ev.wave;
      } else if (ev.type === 'beast_slain') {
        beastSlainSec = Math.max(1, Math.round(ev.buffDurationTicks / SIM_TICK_RATE));
      } else if (ev.type === 'kill') {
        if (ev.victimKind === 'boss') {
          bossSlain = true;
        } else if (
          ev.victimKind === 'hero' &&
          ev.victimId !== view.playerHeroId &&
          fallenCompanionId === null
        ) {
          fallenCompanionId = ev.victimId;
        }
      } else if (ev.type === 'doctrine_selected') {
        selectedDoctrineId = ev.doctrineId;
      } else if (ev.type === 'tower_rebuilt') {
        if (rebuiltLabels === null) {
          rebuiltLabels = this.rebuiltTowerLabelsScratch;
          rebuiltLabels.length = 0;
        }
        rebuiltLabels.push(formatTowerAnnouncementLabel(isMultiLane, ev.lane, ev.tier));
      } else if (ev.type === 'tower_destroyed') {
        if (destroyedLabels === null) {
          destroyedLabels = this.destroyedTowerLabelsScratch;
          destroyedLabels.length = 0;
        }
        destroyedLabels.push(formatTowerAnnouncementLabel(isMultiLane, ev.lane, ev.tier));
      } else if (ev.type === 'tower_rebuild_started') {
        hasStartedEvent = true;
        startedLabel = formatTowerAnnouncementLabel(isMultiLane, ev.lane, ev.tier);
        startedCost = ev.cost;
        startedWavesLeft = ev.wavesLeft;
      }
    }

    if (phaseEventPhase !== null) {
      if (phaseEventPhase === 'victory' || phaseEventPhase === 'defeat') {
        this.lastAnnouncedPhaseKey = `${phaseEventPhase}:${phaseEventWave}`;
        if (rebuiltLabels !== null) rebuiltLabels.length = 0;
        if (destroyedLabels !== null) destroyedLabels.length = 0;
        this.hideBanner();
        return;
      }
      this.lastAnnouncedPhaseKey = `${phaseEventPhase}:${phaseEventWave}`;
    }

    if (beastSlainSec > 0) {
      this.lastAnnouncedPhaseKey = `${view.phase}:${view.wave}`;
      this.showBanner(
        '夜幕巨兽已斩杀！',
        `全队获得「星林夜佑」${beastSlainSec} 秒 · +18% 伤害 / +22% 攻速与移速`,
        3400,
      );
    } else if (bossSlain && (view.phase === 'wave' || view.phase === 'prep')) {
      const clearedWave =
        phaseEventPhase === 'prep' ? Math.max(1, phaseEventWave - 1) : view.wave;
      const bossSub =
        phaseEventPhase === 'prep'
          ? `第 ${clearedWave} 波首领伏诛 · 转入第 ${phaseEventWave} 波备战整备`
          : `第 ${clearedWave} 波首领伏诛 · 继续清缴残余夜潮`;
      this.showBanner('★ 里程碑首领已斩杀！', bossSub, 3200);
    } else if (selectedDoctrineId !== null) {
      const docCfg = getDoctrineConfig(selectedDoctrineId);
      this.showBanner(`✦ 军策激活 · ${docCfg.label}`, docCfg.summary, 3000);
    } else if (rebuiltLabels !== null && rebuiltLabels.length > 0) {
      this.showBanner(
        `${rebuiltLabels.join('、')}重建完成！`,
        `第 ${view.wave} 波防线重燃 · 满血恢复运转`,
        3000,
      );
    } else if (destroyedLabels !== null && destroyedLabels.length > 0) {
      this.showBanner(
        `${destroyedLabels.join('、')}失守！防线缺口`,
        `注意该路漏兵！备战期可花费 ${this.rebuildCost}g 启动重建（2 波后完工）`,
        3400,
        true,
      );
    } else if (hasStartedEvent) {
      this.showBanner(
        `${startedLabel}开工重建`,
        `已投入 ${startedCost}g · 再过 ${startedWavesLeft} 波自动完工`,
        2800,
      );
    } else if (phaseEventPhase !== null) {
      if (phaseEventPhase === 'wave') {
        this.showBanner(`第 ${phaseEventWave} 波 · 夜潮来袭`, '守住防御塔与烽火台', 2600);
      } else if (phaseEventPhase === 'prep') {
        this.showBanner(
          `第 ${phaseEventWave} 波 · 备战阶段`,
          this.getPrepBannerSubtitle(phaseEventWave, isMultiLane),
          2600,
        );
      }
    } else if (fallenCompanionId !== null && view.phase === 'wave') {
      const fallenHero = view.units.find((u) => u.id === fallenCompanionId) ?? null;
      const heroName = fallenHero?.name || '协防英雄';
      const heroLane = fallenHero?.assignedLane ?? fallenHero?.lane ?? null;
      const laneLabel = heroLane ? LANE_LABELS[heroLane] : '边路';
      const respawnSec =
        fallenHero?.respawnTicks && fallenHero.respawnTicks > 0
          ? Math.max(1, Math.ceil(fallenHero.respawnTicks / SIM_TICK_RATE))
          : 0;
      const respawnSuffix = respawnSec > 0 ? `（重聚 ${respawnSec}s）` : '';
      this.showBanner(
        `${heroName} 阵亡！`,
        `${laneLabel}暂缺协防${respawnSuffix} · 注意切镜支援`,
        2800,
        true,
      );
    }

    if (rebuiltLabels !== null) {
      rebuiltLabels.length = 0;
    }
    if (destroyedLabels !== null) {
      destroyedLabels.length = 0;
    }

    // Show opening banner once on battle start
    if (this.lastAnnouncedPhaseKey === '' && (view.phase === 'prep' || view.phase === 'wave')) {
      this.announcePhase(view.phase, view.wave, isMultiLane);
    }
  }

  private getPrepBannerSubtitle(wave: number, isMultiLane: boolean): string {
    if (!this.onboardingState.dismissed) {
      if (wave <= 1) {
        return 'WASD 移至前哨 · 按 Space 提前开波';
      }
      if (wave === 2) {
        return this.callbacks.onToggleCamp
          ? '塔掉血按 H / 点右上修塔 · B 营市买装 · Space 开波'
          : '塔掉血按 H / 点右上修塔 · 按 Space 提前开波';
      }
      if (wave === 3 && isMultiLane) {
        const laneHint = this.currentAltarView ? 'F1-F3 速览双翼与星坛' : 'F1-F3 速览三路';
        return this.callbacks.onToggleCamp
          ? `${laneHint} · B 营市整备 · Space 开波`
          : `${laneHint} · 按 Space 提前开波`;
      }
    }
    return this.callbacks.onToggleCamp
      ? '按 B 打开营市买装备/修塔 · 按 Space 提前开波'
      : '按 Space 可提前开启夜潮';
  }

  private announcePhase(phase: GamePhase, wave: number, isMultiLane: boolean): void {
    const key = `${phase}:${wave}`;
    if (key === this.lastAnnouncedPhaseKey) {
      return;
    }
    this.lastAnnouncedPhaseKey = key;

    if (phase === 'wave') {
      this.showBanner(`第 ${wave} 波 · 夜潮来袭`, '守住防御塔与烽火台', 2600);
    } else if (phase === 'prep') {
      this.showBanner(
        `第 ${wave} 波 · 备战阶段`,
        this.getPrepBannerSubtitle(wave, isMultiLane),
        2600,
      );
    }
  }

  private showBanner(title: string, subtitle: string, durationMs: number, danger = false): void {
    this.bannerTitleEl.textContent = title;
    this.bannerSubEl.textContent = subtitle;
    this.bannerEl.classList.toggle('is-danger', danger);
    this.bannerEl.classList.add('is-visible');

    if (typeof window !== 'undefined') {
      if (this.bannerHideTimer !== null) {
        window.clearTimeout(this.bannerHideTimer);
      }
      this.bannerHideTimer = window.setTimeout(() => {
        this.bannerHideTimer = null;
        this.hideBanner();
      }, durationMs);
    }
  }

  private hideBanner(): void {
    if (this.bannerHideTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.bannerHideTimer);
      this.bannerHideTimer = null;
    }
    this.bannerEl.classList.remove('is-visible', 'is-danger');
  }

  private updateBossBar(boss: UnitState | null): void {
    const visible = boss !== null && boss.alive;
    if (!visible || !boss) {
      if (this.lastBossVisible !== false) {
        this.lastBossVisible = false;
        this.lastBossShielded = false;
        this.lastBossId = null;
        this.lastBossHp = -1;
        this.lastBossMaxHp = -1;
        this.lastBossShield = -1;
        this.currentBossLane = null;
        this.bossBarEl.classList.remove('is-visible', 'is-shielded');
        this.root.classList.remove('has-boss-bar');
      }
      return;
    }

    const hp = Number.isFinite(boss.hp) ? Math.max(0, Math.ceil(boss.hp)) : 0;
    const maxHp = Number.isFinite(boss.maxHp) ? Math.max(1, Math.ceil(boss.maxHp)) : 1;
    const shield = Number.isFinite(boss.shield) ? Math.max(0, Math.ceil(boss.shield)) : 0;
    const isShielded = shield >= 1;
    const laneTag = boss.lane ? LANE_LABELS[boss.lane] : '全线';
    this.currentBossLane = boss.lane ?? 'mid';

    if (
      this.lastBossVisible === true &&
      this.lastBossId === boss.id &&
      this.lastBossHp === hp &&
      this.lastBossMaxHp === maxHp &&
      this.lastBossShield === shield &&
      this.lastBossRawName === boss.name &&
      this.lastBossLaneTag === laneTag
    ) {
      return;
    }

    if (this.lastBossVisible !== true) {
      this.lastBossVisible = true;
      this.bossBarEl.classList.add('is-visible');
      this.root.classList.add('has-boss-bar');
    }
    if (this.lastBossShielded !== isShielded) {
      this.lastBossShielded = isShielded;
      this.bossBarEl.classList.toggle('is-shielded', isShielded);
    }

    if (
      this.lastBossNameShielded !== isShielded ||
      this.lastBossRawName !== boss.name ||
      this.lastBossLaneTag !== laneTag ||
      this.lastBossName === ''
    ) {
      this.lastBossNameShielded = isShielded;
      this.lastBossRawName = boss.name;
      this.lastBossLaneTag = laneTag;
      const nextBossName = isShielded
        ? `首领 · ${boss.name}（${laneTag} · 集火破盾!）`
        : `首领 · ${boss.name}（${laneTag}）`;
      if (nextBossName !== this.lastBossName) {
        this.lastBossName = nextBossName;
        this.bossNameEl.textContent = nextBossName;
      }
    }

    if (
      this.lastBossHp !== hp ||
      this.lastBossMaxHp !== maxHp ||
      this.lastBossShield !== shield ||
      this.lastBossMeta === ''
    ) {
      const nextBossMeta = isShielded ? `${hp} (+${shield}) / ${maxHp}` : `${hp} / ${maxHp}`;
      if (nextBossMeta !== this.lastBossMeta) {
        this.lastBossMeta = nextBossMeta;
        this.bossMetaEl.textContent = nextBossMeta;
      }
    }

    const totalPool = Math.max(maxHp, hp + shield);
    const hpPct = clamp((hp / totalPool) * 100, 0, 100);
    const shieldPct = clamp((shield / totalPool) * 100, 0, 100 - hpPct);
    const hpPctQ = Math.round(hpPct * 2) / 2;
    const shieldPctQ = Math.min(100 - hpPctQ, Math.round(shieldPct * 2) / 2);

    if (
      hpPctQ !== this.lastBossHpPctQ ||
      this.lastBossHpWidth === '' ||
      this.lastBossShieldLeft === ''
    ) {
      this.lastBossHpPctQ = hpPctQ;
      const nextHpWidth = `${hpPctQ.toFixed(1)}%`;
      if (nextHpWidth !== this.lastBossHpWidth) {
        this.lastBossHpWidth = nextHpWidth;
        this.bossHpFillEl.style.width = nextHpWidth;
      }
      if (nextHpWidth !== this.lastBossShieldLeft) {
        this.lastBossShieldLeft = nextHpWidth;
        this.bossShieldFillEl.style.left = nextHpWidth;
      }
    }
    if (shieldPctQ !== this.lastBossShieldPctQ || this.lastBossShieldWidth === '') {
      this.lastBossShieldPctQ = shieldPctQ;
      const nextShieldWidth = `${shieldPctQ.toFixed(1)}%`;
      if (nextShieldWidth !== this.lastBossShieldWidth) {
        this.lastBossShieldWidth = nextShieldWidth;
        this.bossShieldFillEl.style.width = nextShieldWidth;
      }
    }

    this.lastBossId = boss.id;
    this.lastBossHp = hp;
    this.lastBossMaxHp = maxHp;
    this.lastBossShield = shield;
  }

  private updateDoctrineRow(view: SimWorldView): void {
    const rawActive = view.doctrines?.active;
    const active = this.activeDoctrinesScratch;
    active.length = 0;
    let hasGrove = false;
    if (Array.isArray(rawActive) && rawActive.length > 0) {
      for (let i = 0; i < rawActive.length; i++) {
        const id = rawActive[i];
        if (isBattlefieldDoctrineId(id) && !active.includes(id)) {
          active.push(id);
          if (id === 'grove_hunter') {
            hasGrove = true;
          }
        }
      }
    }
    const pending =
      view.phase === 'prep' || view.phase === 'wave' ? (view.doctrines?.pendingOffer ?? null) : null;
    if (hasGrove !== this.hasGroveHunterDoctrine) {
      this.hasGroveHunterDoctrine = hasGrove;
      this.lastBeastChipKey = '';
      this.lastPrepIntelKey = '';
    }

    const key = `${pending ? pending.wave : 0}|${active.join(',')}`;
    if (key === this.lastDoctrineRowKey) {
      return;
    }
    this.lastDoctrineRowKey = key;
    this.doctrineRowEl.textContent = '';

    const visible = pending !== null || active.length > 0;
    this.doctrineRowEl.classList.toggle('is-visible', visible);
    if (!visible) {
      return;
    }

    if (pending !== null) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bl-hud-doctrine-pending-btn';
      btn.dataset.testid = 'hud-doctrine-pending-btn';
      btn.textContent = `✦ W${pending.wave} 军策待选 · 展开`;
      btn.title = '点击展开战地军策三选一面板（支持按 1 / 2 / 3 秒选）';
      btn.addEventListener('click', () => {
        btn.blur();
        this.callbacks.onOpenDoctrineChooser?.();
      });
      this.doctrineRowEl.append(btn);
    }

    for (let i = 0; i < active.length; i++) {
      const cfg = getDoctrineConfig(active[i]);
      const chip = document.createElement('span');
      chip.className = 'bl-hud-doctrine-chip';
      chip.dataset.testid = `hud-doctrine-chip-${i}`;
      chip.style.setProperty('--doc-accent', cfg.accentHex);
      chip.textContent = `✦ ${cfg.label}`;
      chip.title = `${cfg.label}：${cfg.detail}`;
      this.doctrineRowEl.append(chip);
    }
  }

  private updateBeastChip(
    beast: UnitState | null,
    buffRemainingTicks: number,
    phase: GamePhase,
  ): void {
    const isPlaying = phase === 'prep' || phase === 'wave';

    if (!isPlaying || (buffRemainingTicks <= 0 && (!beast || !beast.alive))) {
      if (this.lastBeastChipKey !== 'hidden') {
        this.lastBeastChipKey = 'hidden';
        this.currentBeastPos = null;
        this.beastChipEl.classList.remove('is-visible', 'is-buff');
      }
      return;
    }

    const beastBuffSec = this.getEffectiveBeastBuffSeconds();
    if (buffRemainingTicks > 0) {
      const sec = Math.max(1, Math.ceil(buffRemainingTicks / SIM_TICK_RATE));
      const hasBeast = beast !== null && beast.alive;
      const nextKey = `buff|${sec}|${hasBeast ? beast.id : 0}|${beastBuffSec}`;
      if (nextKey !== this.lastBeastChipKey) {
        this.lastBeastChipKey = nextKey;
        this.currentBeastPos = hasBeast ? { x: beast.pos.x, y: beast.pos.y } : null;
        this.beastChipEl.classList.add('is-visible', 'is-buff');
        this.beastChipLabelEl.textContent = '✦ 星林夜佑 +18%伤/+22%攻速';
        this.beastChipMetaEl.textContent = `${sec}s`;
        this.beastChipEl.title = `击杀林地夜幕巨兽获得的全队 ${beastBuffSec} 秒增益（英雄与防御塔同时生效）`;
      }
      return;
    }

    // Alive neutral Woodland Night Beast waiting to be hunted
    const liveBeast = beast!;
    const hpPct =
      liveBeast.maxHp > 0 ? Math.max(1, Math.round((liveBeast.hp / liveBeast.maxHp) * 100)) : 100;
    const groveLabel = liveBeast.pos.x < 600 ? '西林' : '东林';
    const nextKey = `beast|${liveBeast.id}|${hpPct}|${groveLabel}|${beastBuffSec}`;
    this.currentBeastPos = { x: liveBeast.pos.x, y: liveBeast.pos.y };
    if (nextKey !== this.lastBeastChipKey) {
      this.lastBeastChipKey = nextKey;
      this.beastChipEl.classList.add('is-visible');
      this.beastChipEl.classList.remove('is-buff');
      this.beastChipLabelEl.textContent = `✦ ${liveBeast.name}（${groveLabel}）`;
      this.beastChipMetaEl.textContent = `HP ${hpPct}% · 切镜`;
      this.beastChipEl.title = `点击切镜查看${groveLabel}中立夜幕巨兽（击杀给全队 ${beastBuffSec}s 星林夜佑）`;
    }
  }

  private getHeroAccentHex(heroId: string): string {
    if (Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
      return HERO_MAP[heroId as CanonicalHeroId].signatureColor.toLowerCase();
    }
    return '#8bb4ff';
  }

  private resolveSettlementDoctrines(
    report: MatchSummaryReport | null,
    view?: SimWorldView | null,
  ): readonly BattlefieldDoctrineId[] {
    const collectValid = (raw: unknown): BattlefieldDoctrineId[] => {
      if (!Array.isArray(raw) || raw.length === 0) {
        return [];
      }
      const seen = new Set<BattlefieldDoctrineId>();
      const valid: BattlefieldDoctrineId[] = [];
      for (let i = 0; i < raw.length; i++) {
        const id = raw[i];
        if (isBattlefieldDoctrineId(id) && !seen.has(id)) {
          seen.add(id);
          valid.push(id);
        }
      }
      return valid;
    };

    const reportDoctrines = collectValid(
      (
        report as
          | (MatchSummaryReport & { readonly activeDoctrines?: readonly BattlefieldDoctrineId[] })
          | null
      )?.activeDoctrines,
    );
    if (reportDoctrines.length > 0) {
      return reportDoctrines;
    }
    return collectValid(view?.doctrines?.active);
  }

  private renderSettlementDoctrines(doctrines: readonly BattlefieldDoctrineId[]): void {
    this.modalDoctrinesEl.textContent = '';
    if (doctrines.length === 0) {
      this.modalDoctrinesEl.classList.add('is-hidden');
      return;
    }
    const seen = new Set<BattlefieldDoctrineId>();
    let rendered = 0;
    for (let i = 0; i < doctrines.length; i++) {
      const id = doctrines[i];
      if (!isBattlefieldDoctrineId(id) || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const cfg = getDoctrineConfig(id);
      const pill = document.createElement('span');
      pill.className = 'bl-hud-modal-doctrine-pill';
      pill.dataset.testid = 'settlement-doctrine-pill';
      pill.dataset.doctrineId = cfg.id;
      pill.style.setProperty('--doc-accent', cfg.accentHex);
      pill.textContent = `✦ ${cfg.label}`;
      pill.title = `${cfg.label}：${cfg.detail}`;
      this.modalDoctrinesEl.append(pill);
      rendered += 1;
    }
    this.modalDoctrinesEl.classList.toggle('is-hidden', rendered === 0);
  }

  private renderSettlementReportDetails(report: MatchSummaryReport, view?: SimWorldView): void {
    this.renderSettlementDoctrines(this.resolveSettlementDoctrines(report, view));
    const TIER_SHORT: Record<TowerTier, string> = {
      outer: '前哨',
      wall: '城墙',
      inner: '内城',
    };
    const STATUS_LABEL: Record<'solid' | 'strained' | 'breached', string> = {
      solid: '稳守',
      strained: '险守',
      breached: '破线',
    };

    // 1. Per-lane detailed defense cards
    const multiLane = report.lanes.length > 1;
    this.modalLanesEl.style.display = multiLane ? 'grid' : 'none';
    if (multiLane) {
      this.modalLanesEl.style.gridTemplateColumns = `repeat(${Math.max(2, Math.min(3, report.lanes.length))}, 1fr)`;
      const activeLaneSet = new Set(report.lanes.map((l) => l.lane));
      for (let i = 0; i < ALL_LANES.length; i++) {
        const lane = ALL_LANES[i];
        const chip = this.modalLaneChips[lane];
        if (chip) {
          chip.style.display = activeLaneSet.has(lane) ? '' : 'none';
        }
      }
      for (let i = 0; i < report.lanes.length; i++) {
        const laneData = report.lanes[i];
        const chip = this.modalLaneChips[laneData.lane];
        if (!chip) {
          continue;
        }
        chip.textContent = '';
        chip.classList.toggle('is-warn', laneData.status === 'strained');
        chip.classList.toggle('is-breached', laneData.status === 'breached');

        const top = document.createElement('div');
        top.className = 'bl-hud-lane-card-top';
        const leftWrap = document.createElement('div');
        const nameSpan = document.createElement('span');
        nameSpan.className = 'bl-hud-lane-card-name';
        nameSpan.textContent = LANE_LABELS[laneData.lane];
        leftWrap.append(nameSpan);
        if (laneData.defenderHeroName) {
          const defSpan = document.createElement('span');
          defSpan.className = 'bl-hud-lane-card-defender';
          defSpan.textContent = `· ${laneData.defenderHeroName}`;
          leftWrap.append(defSpan);
        }
        const badge = document.createElement('span');
        badge.className = 'bl-hud-lane-card-badge';
        badge.textContent = `${STATUS_LABEL[laneData.status]} ${laneData.towersAlive}/${laneData.towersTotal}塔`;
        top.append(leftWrap, badge);

        const tiersWrap = document.createElement('div');
        tiersWrap.className = 'bl-hud-lane-tiers';
        for (let t = 0; t < laneData.tiers.length; t++) {
          const tierInfo = laneData.tiers[t];
          const tierEl = document.createElement('div');
          tierEl.className = 'bl-hud-lane-tier';
          const rawLv = tierInfo.towerLevel;
          const towerLv =
            tierInfo.alive && typeof rawLv === 'number' && Number.isFinite(rawLv)
              ? Math.max(1, Math.min(3, Math.floor(rawLv)))
              : 1;
          if (!tierInfo.alive) {
            tierEl.classList.add('is-lost');
          } else {
            if (tierInfo.hpPct < 60) {
              tierEl.classList.add('is-mid');
            }
            if (towerLv >= 3) {
              tierEl.classList.add('is-lv3');
            } else if (towerLv === 2) {
              tierEl.classList.add('is-lv2');
            }
          }
          const row = document.createElement('div');
          row.className = 'bl-hud-lane-tier-row';
          const lbl = document.createElement('span');
          lbl.className = 'bl-hud-lane-tier-lbl';
          lbl.textContent =
            towerLv >= 3
              ? `${TIER_SHORT[tierInfo.tier]}³`
              : towerLv === 2
                ? `${TIER_SHORT[tierInfo.tier]}²`
                : TIER_SHORT[tierInfo.tier];
          const val = document.createElement('span');
          val.className = 'bl-hud-lane-tier-val';
          if (tierInfo.alive) {
            val.textContent = `${tierInfo.hpPct}%`;
            const tips: string[] = [];
            if (towerLv >= 2) {
              tips.push(`Lv.${towerLv} 加固防塔`);
            }
            if (tierInfo.rebuiltCount > 0) {
              tips.push(`曾重建 ${tierInfo.rebuiltCount} 次`);
            }
            if (tips.length > 0) {
              tierEl.title = tips.join(' · ');
            }
          } else {
            val.textContent = tierInfo.lostWave !== null ? `W${tierInfo.lostWave}破` : '已毁';
          }
          row.append(lbl, val);

          const bar = document.createElement('div');
          bar.className = 'bl-hud-lane-tier-bar';
          const fill = document.createElement('div');
          fill.className = 'bl-hud-lane-tier-fill';
          fill.style.width = `${tierInfo.alive ? tierInfo.hpPct : 0}%`;
          bar.append(fill);

          tierEl.append(row, bar);
          tiersWrap.append(tierEl);
        }

        const foot = document.createElement('div');
        foot.className = 'bl-hud-lane-card-foot';
        const tdSpan = document.createElement('span');
        tdSpan.textContent = `承塔伤 ${formatCompactStat(laneData.towerDamageTaken)}`;
        const bdSpan = document.createElement('span');
        bdSpan.className =
          laneData.beaconDamageTaken > 0
            ? 'bl-hud-lane-card-beacon is-hit'
            : 'bl-hud-lane-card-beacon';
        bdSpan.textContent =
          laneData.beaconDamageTaken > 0
            ? `伤烽火 ${formatCompactStat(laneData.beaconDamageTaken)}`
            : '烽火无损';
        foot.append(tdSpan, bdSpan);

        chip.append(top, tiersWrap, foot);
      }
    }

    // 1b. Compact wave-by-wave defense timeline strip
    this.modalTimelineGridEl.textContent = '';
    this.modalTimelineReadoutEl.textContent = '';
    this.modalTimelineReadoutEl.classList.remove('is-visible');
    this.modalTimelineLegendEl.classList.remove('is-hidden');
    const timeline = report.waveTimeline ?? [];
    if (timeline.length > 0) {
      this.modalTimelineWrapEl.classList.remove('is-hidden');
      this.modalTimelineTitleEl.textContent = `${timeline.length} 波战况时间轴`;
      this.modalTimelineGridEl.style.gridTemplateColumns = `repeat(${timeline.length}, minmax(0, 1fr))`;
      const peakNode = timeline.find((n) => n.isPeakDanger) ?? null;
      if (peakNode) {
        const isDangerRed = peakNode.status === 'fatal' || peakNode.status === 'beacon_hit';
        this.modalTimelinePeakEl.textContent =
          peakNode.status === 'fatal'
            ? `▲ 致命第 ${peakNode.wave} 波`
            : `▲ 最险第 ${peakNode.wave} 波`;
        this.modalTimelinePeakEl.className = isDangerRed
          ? 'bl-hud-wave-timeline-peak'
          : 'bl-hud-wave-timeline-peak is-amber';
      } else {
        this.modalTimelinePeakEl.textContent = '';
        this.modalTimelinePeakEl.className = 'bl-hud-wave-timeline-peak is-hidden';
      }
      for (let i = 0; i < timeline.length; i++) {
        const node = timeline[i];
        const pip = document.createElement('button');
        pip.type = 'button';
        let cls = `bl-hud-wave-pip is-${node.status}`;
        if (node.isPeakDanger) {
          cls += ' is-peak-danger';
        }
        if (node.isBossWave) {
          cls += ' is-boss';
        }
        if (node.crownShattered) {
          cls += ' is-crown';
        }
        if (node.beastSlain) {
          cls += ' is-beast';
        }
        pip.className = cls;
        pip.title = node.tooltip;
        pip.setAttribute('aria-label', node.tooltip);
        pip.dataset.testid = 'wave-timeline-pip';
        pip.dataset.wave = String(node.wave);
        pip.dataset.status = node.status;
        pip.dataset.tooltip = node.tooltip;
        if (node.isPeakDanger) {
          pip.dataset.peakDanger = 'true';
        }

        const numSpan = document.createElement('span');
        numSpan.textContent = String(node.wave);
        pip.append(numSpan);

        if (node.isPeakDanger) {
          const peakMark = document.createElement('span');
          peakMark.className = 'bl-hud-wave-pip-mark is-peak';
          peakMark.textContent = '▲';
          pip.append(peakMark);
        }
        if (node.isBossWave) {
          const bossMark = document.createElement('span');
          bossMark.className = 'bl-hud-wave-pip-mark is-boss';
          bossMark.textContent = '★';
          pip.append(bossMark);
        }
        if (node.beastSlain) {
          const beastMark = document.createElement('span');
          beastMark.className = 'bl-hud-wave-pip-mark is-beast';
          beastMark.textContent = '◆';
          pip.append(beastMark);
        }
        this.modalTimelineGridEl.append(pip);
      }
    } else {
      this.modalTimelineWrapEl.classList.add('is-hidden');
      this.modalTimelinePeakEl.textContent = '';
      this.modalTimelinePeakEl.className = 'bl-hud-wave-timeline-peak is-hidden';
    }

    // 2. Hero performance breakdown (Damage Dealt / Damage Taken / Healing + Shield + 6-slot items)
    this.modalHeroRowsEl.textContent = '';
    const heroUnitsById = new Map<EntityId, UnitState>();
    if (view) {
      for (let i = 0; i < view.units.length; i++) {
        const u = view.units[i];
        if (u.kind === 'hero' && u.team === 'ally') {
          heroUnitsById.set(u.id, u);
        }
      }
    }
    const finitePos = (n: number): number =>
      typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
    let teamTotalDamage = 0;
    for (let i = 0; i < report.heroes.length; i++) {
      teamTotalDamage += finitePos(report.heroes[i].damageDealt);
    }
    const maxDmg = Math.max(1, ...report.heroes.map((h) => finitePos(h.damageDealt)));
    const maxTaken = Math.max(1, ...report.heroes.map((h) => finitePos(h.damageTaken)));
    const maxSupport = Math.max(
      1,
      ...report.heroes.map((h) => finitePos(h.healingDone) + finitePos(h.shieldGranted)),
    );

    const addMetric = (
      container: HTMLElement,
      label: string,
      valueText: string,
      ratio: number,
      fillClass: string,
    ): void => {
      const m = document.createElement('div');
      m.className = 'bl-hud-hero-metric';
      const top = document.createElement('div');
      top.className = 'bl-hud-hero-metric-top';
      const lbl = document.createElement('span');
      lbl.className = 'bl-hud-hero-metric-lbl';
      lbl.textContent = label;
      const val = document.createElement('span');
      val.className = 'bl-hud-hero-metric-val';
      val.textContent = valueText;
      top.append(lbl, val);

      const bar = document.createElement('div');
      bar.className = 'bl-hud-hero-metric-bar';
      const fill = document.createElement('div');
      fill.className = `bl-hud-hero-metric-fill ${fillClass}`;
      const pct =
        !Number.isFinite(ratio) || ratio <= 0
          ? 0
          : Math.max(4, Math.min(100, Math.round(ratio * 100)));
      fill.style.width = `${pct}%`;
      bar.append(fill);

      m.append(top, bar);
      container.append(m);
    };

    for (let i = 0; i < report.heroes.length; i++) {
      const hero = report.heroes[i];
      const row = document.createElement('div');
      row.className = hero.isMvp ? 'bl-hud-hero-row is-mvp' : 'bl-hud-hero-row';

      const head = document.createElement('div');
      head.className = 'bl-hud-hero-row-head';
      const ident = document.createElement('div');
      ident.className = 'bl-hud-hero-ident';
      const dot = document.createElement('span');
      dot.className = 'bl-hud-hero-dot';
      dot.style.background = this.getHeroAccentHex(hero.heroId);
      const nameEl = document.createElement('span');
      nameEl.className = 'bl-hud-hero-name';
      nameEl.textContent = hero.name;
      ident.append(dot, nameEl);

      if (hero.isPlayer) {
        const pTag = document.createElement('span');
        pTag.className = 'bl-hud-hero-tag is-player';
        pTag.textContent = '主控';
        ident.append(pTag);
      }
      const laneTag = document.createElement('span');
      laneTag.className = 'bl-hud-hero-tag';
      laneTag.textContent =
        report.mapId === 'twin_altar' && (hero.isPlayer || hero.assignedLane === 'mid')
          ? '星坛游走'
          : LANE_LABELS[hero.assignedLane];
      ident.append(laneTag);

      if (hero.isMvp) {
        const mvpTag = document.createElement('span');
        mvpTag.className = 'bl-hud-hero-tag is-mvp';
        mvpTag.textContent = '★ MVP';
        ident.append(mvpTag);
      }

      const kda = document.createElement('span');
      kda.className = 'bl-hud-hero-kda';
      kda.textContent = `Lv.${hero.level} · ${hero.kills}杀 / ${hero.deaths}死`;
      head.append(ident, kda);

      const metrics = document.createElement('div');
      metrics.className = 'bl-hud-hero-metrics';
      const safeDmg = finitePos(hero.damageDealt);
      let dmgValText: string;
      if (teamTotalDamage > 0 && Math.round(safeDmg) > 0) {
        const sharePct = Math.round((safeDmg / teamTotalDamage) * 100);
        const shareLabel = sharePct === 0 ? '<1%' : `${sharePct}%`;
        dmgValText = `${formatCompactStat(safeDmg)} (${shareLabel})`;
      } else {
        dmgValText = formatCompactStat(safeDmg);
      }
      addMetric(metrics, '输出', dmgValText, safeDmg / maxDmg, 'is-dmg');
      const safeTaken = finitePos(hero.damageTaken);
      addMetric(metrics, '承伤', formatCompactStat(safeTaken), safeTaken / maxTaken, 'is-taken');
      const safeHeal = finitePos(hero.healingDone);
      const safeShield = finitePos(hero.shieldGranted);
      const supportTotal = safeHeal + safeShield;
      const healLabel = safeShield > 0 ? '治 / 盾' : '治疗';
      const healVal =
        safeShield > 0
          ? `${formatCompactStat(safeHeal)} +${formatCompactStat(safeShield)}`
          : formatCompactStat(safeHeal);
      addMetric(metrics, healLabel, healVal, supportTotal / maxSupport, 'is-heal');

      row.append(head, metrics);

      const unit = heroUnitsById.get(hero.entityId);
      const rawItems = unit?.items;
      if (unit && Array.isArray(rawItems) && rawItems.length > 0) {
        const equippedItems: string[] = [];
        for (let s = 0; s < rawItems.length && equippedItems.length < MAX_ITEM_SLOTS; s++) {
          const itemId = rawItems[s];
          if (typeof itemId === 'string' && itemId.length > 0) {
            equippedItems.push(itemId);
          }
        }
        if (equippedItems.length > 0) {
          const heroCtx: ItemTooltipHeroStats = {
            maxHp: unit.maxHp,
            abilityPower: unit.abilityPower,
            hasEmberBlessing: heroHasItemPassive({ items: equippedItems }, 'ember_blessing'),
          };
          const itemsEl = document.createElement('div');
          itemsEl.className = 'bl-hud-hero-items';
          itemsEl.dataset.testid = 'settlement-hero-items';
          for (let s = 0; s < equippedItems.length; s++) {
            const itemId = equippedItems[s];
            const def = getItemDefinition(itemId);
            const isTier2 = def !== undefined && def.tier === 2;
            const itemName = def ? def.name : itemId;
            const chip = document.createElement('span');
            chip.className = isTier2 ? 'bl-hud-hero-item is-t2' : 'bl-hud-hero-item';
            chip.dataset.testid = 'settlement-hero-item';
            chip.dataset.itemId = itemId;
            chip.textContent = isTier2 ? `✦ ${itemName}` : itemName;
            chip.title = formatHeroItemTooltip(itemId, heroCtx, '终局估值');
            itemsEl.append(chip);
          }
          row.append(itemsEl);
        }
      }

      this.modalHeroRowsEl.append(row);
    }

    // 3. Key moments & defeat diagnosis (1-2 curated highlights)
    this.modalMomentsTitleEl.textContent = report.victory ? '本局关键时刻' : '败因诊断 · 关键转折';
    this.modalMomentsEl.textContent = '';
    for (let i = 0; i < report.highlights.length; i++) {
      const hl = report.highlights[i];
      const card = document.createElement('div');
      card.className = `bl-hud-moment-card is-${hl.tone}`;

      const top = document.createElement('div');
      top.className = 'bl-hud-moment-top';
      const tag = document.createElement('span');
      tag.className = 'bl-hud-moment-tag';
      tag.textContent = hl.tag;
      const title = document.createElement('span');
      title.className = 'bl-hud-moment-title';
      title.textContent = hl.title;
      top.append(tag, title);

      const detail = document.createElement('div');
      detail.className = 'bl-hud-moment-detail';
      detail.textContent = hl.detail;

      card.append(top, detail);
      this.modalMomentsEl.append(card);
    }
  }

  private updateEndModal(view: SimWorldView): void {
    const isEnded = view.phase === 'victory' || view.phase === 'defeat';
    if (!isEnded) {
      if (this.lastEndModalKey !== 'closed') {
        this.lastEndModalKey = 'closed';
        this.lastEndModalView = null;
        this.currentModalSeed = null;
        this.clearCopySeedFeedback();
        this.renderSettlementDoctrines([]);
        this.modalBackdropEl.classList.remove('is-open');
      }
      return;
    }

    this.lastEndModalView = view;

    let beaconHp = 0;
    let beaconMaxHp = 2500;
    const laneAlive: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
    const laneTotal: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
    let heroEquipSig = '';
    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (u.id === view.beaconId) {
        beaconHp = Math.max(0, Math.ceil(Number.isFinite(u.hp) ? u.hp : 0));
        beaconMaxHp = Math.max(1, Math.ceil(Number.isFinite(u.maxHp) ? u.maxHp : 1));
      } else if (u.kind === 'tower' && u.lane) {
        laneTotal[u.lane] += 1;
        if (u.alive) {
          laneAlive[u.lane] += 1;
        }
      } else if (u.kind === 'hero' && u.team === 'ally') {
        const itemsStr = Array.isArray(u.items) && u.items.length > 0 ? u.items.join(',') : '';
        const hpKey =
          typeof u.maxHp === 'number' && Number.isFinite(u.maxHp) ? Math.round(u.maxHp * 100) : -1;
        const apKey =
          typeof u.abilityPower === 'number' && Number.isFinite(u.abilityPower)
            ? Math.round(u.abilityPower * 100)
            : -1;
        heroEquipSig += `${heroEquipSig ? ';' : ''}${u.id}:${itemsStr}:${hpKey}:${apKey}`;
      }
    }

    const report = this.settlementReport;
    const activeDifficulty: GameDifficulty = report?.difficulty ?? this.matchDifficulty;
    const diffCfg = getDifficultyConfig(activeDifficulty);
    const activeDoctrines = this.resolveSettlementDoctrines(report, view);
    const nextKey = `${view.phase}|${activeDifficulty}|${this.matchMutator}|D:${activeDoctrines.join(',')}|E:${heroEquipSig}|${view.activeLanes.join(',')}|${view.wave}/${view.maxWaves}|${view.economy.kills}|${view.economy.lastHits}|${Math.floor(view.economy.totalEarned)}|${view.seed}|${beaconHp}/${beaconMaxHp}|${laneAlive.left}/${laneTotal.left},${laneAlive.mid}/${laneTotal.mid},${laneAlive.right}/${laneTotal.right}|${this.matchBossesSlain}|${this.matchBeastsSlain}|${report ? `r1:f${report.fortifiedTowersAlive}` : 'r0'}`;
    if (nextKey === this.lastEndModalKey) {
      return;
    }
    this.lastEndModalKey = nextKey;

    this.modalBackdropEl.classList.add('is-open');

    const isVictory = view.phase === 'victory';
    this.modalPanelEl.classList.toggle('is-defeat', !isVictory);
    this.modalTitleEl.textContent = isVictory ? '守垣凯旋 · 胜利' : '烽火熄灭 · 败北';
    this.modalTitleEl.classList.toggle('is-defeat', !isVictory);
    this.modalDifficultyEl.textContent = `${diffCfg.badgeLabel} · ${diffCfg.shortTag}`;
    this.modalDifficultyEl.dataset.difficulty = activeDifficulty;
    this.modalDifficultyEl.className = `bl-hud-modal-diff-badge is-${activeDifficulty}`;
    this.modalDifficultyEl.style.display = view.activeLanes.length > 1 ? '' : 'none';
    this.modalSubEl.textContent = report
      ? report.verdictLine
      : isVictory
        ? `成功抵御全部 ${view.maxWaves} 波夜潮`
        : `第 ${view.wave} 波防线未能守住`;

    this.modalWaveEl.textContent = `${view.wave} / ${view.maxWaves}`;
    this.modalDurationEl.textContent = formatMatchDuration(
      report ? report.durationSec : view.tick / SIM_TICK_RATE,
    );
    this.modalKillsEl.textContent = `${formatCompactStat(view.economy.kills)} / ${formatCompactStat(view.economy.lastHits)}`;
    this.modalGoldEl.textContent = Math.floor(view.economy.totalEarned).toLocaleString('en-US');

    const isTwinAltarModal =
      report?.mapId === 'twin_altar' ||
      (view.activeLanes.length === 2 && !view.activeLanes.includes('mid'));
    this.modalDefenseTitleEl.textContent =
      view.activeLanes.length <= 1
        ? '单路防线守御'
        : isTwinAltarModal
          ? '双翼防线守御'
          : '三路防线守御';
    if (report) {
      this.renderSettlementReportDetails(report, view);
    } else {
      this.renderSettlementDoctrines(activeDoctrines);
      const multiLane = view.activeLanes.length > 1;
      this.modalLanesEl.style.display = multiLane ? 'grid' : 'none';
      if (multiLane) {
        this.modalLanesEl.style.gridTemplateColumns = `repeat(${Math.max(2, Math.min(3, view.activeLanes.length))}, 1fr)`;
        for (let i = 0; i < ALL_LANES.length; i++) {
          const lane = ALL_LANES[i];
          const chip = this.modalLaneChips[lane];
          const isActive = view.activeLanes.includes(lane);
          chip.style.display = isActive ? '' : 'none';
          if (!isActive) {
            continue;
          }
          const alive = laneAlive[lane];
          const total = laneTotal[lane];
          chip.textContent = `${LANE_LABELS[lane]} ${alive}/${total}塔`;
          chip.classList.toggle('is-warn', alive > 0 && alive < total);
          chip.classList.toggle('is-breached', total > 0 && alive === 0);
        }
      }
    }

    const bosses = report ? report.bossesSlain : this.matchBossesSlain;
    const beasts = report ? report.beastsSlain : this.matchBeastsSlain;
    const altarSuffix =
      report && report.mapId === 'twin_altar'
        ? ` · 星坛 ${report.altarAllyCaptures}胜/${report.altarEnemyCaptures}失`
        : '';
    const fortifiedSuffix =
      report && report.fortifiedTowersAlive > 0 ? ` · 加固 ${report.fortifiedTowersAlive}座` : '';
    this.modalMetaEl.textContent = `烽火台 ${formatCompactStat(beaconHp)}/${formatCompactStat(beaconMaxHp)} · 斩首领 ${bosses} · 猎巨兽 ${beasts}${altarSuffix}${fortifiedSuffix}`;
    const mapCfg = getBattlefieldMapConfig(report?.mapId);
    const mapPrefix = report && report.mapId !== 'three_lane' ? `${mapCfg.name} · ` : '';
    if (this.currentModalSeed !== view.seed) {
      this.currentModalSeed = view.seed;
      this.clearCopySeedFeedback();
    }
    this.modalCopySeedBtn.title = `复制本局种子号 #${view.seed}`;
    this.modalRetrySameSeedBtn?.classList.toggle('is-hidden', !this.canRetrySameSeed);
    const mutatorBadge =
      this.matchMutator !== DEFAULT_MUTATOR
        ? `${getMutatorConfig(this.matchMutator).badgeLabel} · `
        : '';
    const doctrineBadge =
      activeDoctrines.length > 0
        ? `军策·${activeDoctrines.map((id) => getDoctrineConfig(id).label).join('/')} · `
        : '';
    this.modalSeedEl.textContent =
      view.activeLanes.length > 1
        ? `${mapPrefix}${diffCfg.badgeLabel} · ${mutatorBadge}${doctrineBadge}确定性种子 #${view.seed}`
        : `确定性种子 #${view.seed}`;
  }

  private applyOnboardingSpotlight(
    spotlight: OnboardingSpotlightKind,
    lane: LaneId | null,
  ): void {
    const key = spotlight === null ? 'none:' : `${spotlight}:${lane ?? ''}`;
    if (key === this.lastOnboardingSpotlightKey) {
      return;
    }
    this.lastOnboardingSpotlightKey = key;

    const pulseQf = spotlight === 'skills_qf';
    this.skillCards.Q.button.classList.toggle('is-guide-pulse', pulseQf);
    this.skillCards.W.button.classList.toggle('is-guide-pulse', pulseQf);
    this.repairBtn.classList.toggle('is-guide-pulse', spotlight === 'repair_btn');
    for (let i = 0; i < ALL_LANES.length; i++) {
      const l = ALL_LANES[i];
      this.lanePills[l].classList.toggle(
        'is-guide-pulse',
        spotlight === 'lane_pill' && lane === l,
      );
    }
  }

  private updateOnboardingCard(
    view: SimWorldView,
    events: readonly SimEvent[],
    playerHero: UnitState | null,
    alerts: Readonly<Record<LaneId, LaneAlertStatus>>,
    damagedTower: UnitState | null,
  ): void {
    this.lastObservedWave = view.wave;
    if (this.onboardingState.dismissed) {
      if (this.lastOnboardingKey === 'hidden') {
        return;
      }
      this.lastOnboardingKey = 'hidden';
      this.currentOnboardingWorldCue = null;
      this.currentOnboardingCta = null;
      this.currentOnboardingCtaLane = null;
      this.onboardingEl.classList.remove('is-visible');
      this.applyOnboardingSpotlight(null, null);
      return;
    }

    updateOnboardingFromWorld(this.onboardingState, view, events, playerHero, alerts);
    // Only trigger the Wave 2 repair tutorial when a tower has meaningful damage (>=100 HP or <=92%),
    // so a tiny stray-shot scratch never baits a new player into spending 60g prematurely.
    const meaningfulTowerDamage =
      damagedTower !== null &&
      (damagedTower.maxHp - damagedTower.hp >= 100 ||
        (damagedTower.maxHp > 0 && damagedTower.hp <= damagedTower.maxHp * 0.92));
    const vm = evaluateOnboardingCard(
      this.onboardingState,
      view,
      alerts,
      meaningfulTowerDamage,
      this.repairCost,
      meaningfulTowerDamage && damagedTower ? damagedTower.pos : null,
      this.repairHeal,
    );

    this.currentOnboardingWorldCue = vm.visible ? vm.worldCue : null;
    if (vm.completedAll && view.wave >= 3) {
      this.notifyOnboardingCompleteOnce();
    }

    this.applyOnboardingSpotlight(vm.visible ? vm.spotlight : null, vm.spotlightLane);

    if (!vm.visible) {
      if (this.lastOnboardingKey !== 'hidden') {
        this.lastOnboardingKey = 'hidden';
        this.onboardingEl.classList.remove('is-visible');
        this.currentOnboardingCta = null;
        this.currentOnboardingCtaLane = null;
      }
      return;
    }

    let stepKey = '';
    for (let i = 0; i < vm.steps.length; i++) {
      const s = vm.steps[i];
      stepKey += `|${s.id}:${s.completed ? '1' : '0'}:${s.text}:${s.keyHint ?? ''}`;
    }
    const nextKey = `1|${vm.collapsed ? '1' : '0'}|${vm.completedAll ? '1' : '0'}|${vm.stageWave}|${vm.badge}|${vm.title}|${vm.subtitle ?? ''}|${vm.progressText}|${vm.ctaLabel ?? ''}|${vm.ctaLane ?? ''}${stepKey}`;
    if (nextKey === this.lastOnboardingKey) {
      return;
    }
    this.lastOnboardingKey = nextKey;

    this.onboardingEl.classList.add('is-visible');

    this.onboardingEl.dataset.stageWave = String(vm.stageWave);
    this.onboardingEl.classList.toggle('is-collapsed', vm.collapsed);
    this.onboardingEl.classList.toggle('is-complete', vm.completedAll);
    this.onboardingBadgeEl.textContent = vm.badge;
    this.onboardingProgEl.textContent = vm.progressText;
    this.onboardingCollapseBtn.textContent = vm.collapsed ? '展开' : '收起';
    this.onboardingCollapseBtn.classList.toggle('is-hidden', vm.completedAll);
    this.onboardingDismissBtn.classList.toggle('is-hidden', vm.completedAll);
    // Avoid duplicate copy: only display standalone title when no single-row step pill is shown
    const showStandaloneTitle = vm.steps.length === 0;
    this.onboardingTitleEl.classList.toggle('is-hidden', !showStandaloneTitle);
    this.onboardingTitleEl.textContent = vm.title;
    const hasSub = Boolean(vm.subtitle);
    this.onboardingSubEl.classList.toggle('is-visible', hasSub);
    this.onboardingSubEl.textContent = vm.subtitle ?? '';

    this.onboardingStepsEl.classList.toggle('is-hidden', vm.steps.length === 0);
    for (let i = 0; i < this.onboardingStepRows.length; i++) {
      const rowRef = this.onboardingStepRows[i];
      const step = vm.steps[i];
      if (!step) {
        rowRef.row.classList.add('is-hidden');
        continue;
      }
      rowRef.row.classList.remove('is-hidden');
      rowRef.row.classList.toggle('is-done', step.completed);
      rowRef.row.dataset.testid = `onboarding-step-${step.id}`;
      rowRef.check.textContent = step.completed ? '✓' : '▸';
      rowRef.text.textContent = step.text;
      if (step.keyHint) {
        rowRef.keyEl.textContent = step.keyHint;
        rowRef.keyEl.classList.remove('is-hidden');
      } else {
        rowRef.keyEl.classList.add('is-hidden');
      }
    }

    this.currentOnboardingCta = vm.ctaAction;
    this.currentOnboardingCtaLane = vm.ctaLane;
    const hasCta = Boolean(vm.ctaLabel && vm.ctaAction);
    this.onboardingFootEl.classList.toggle('is-visible', hasCta);
    this.onboardingCtaBtn.textContent = hasCta && vm.ctaLabel ? vm.ctaLabel : '';
  }

  private bindMinimapPointerNavigation(): void {
    const canvas = this.minimapCanvas;

    this.bindListener(canvas, 'pointerdown', (ev) => {
      if (this.destroyed || ev.button !== 0) {
        return;
      }
      if (this.lastObservedPhase === 'victory' || this.lastObservedPhase === 'defeat') {
        return;
      }
      ev.stopPropagation();
      ev.preventDefault();
      this.minimapDragging = true;
      this.minimapActivePointerId = ev.pointerId;
      canvas.classList.add('is-dragging');
      try {
        canvas.setPointerCapture?.(ev.pointerId);
      } catch {
        // Synthetic or non-capturing environments may omit pointer capture
      }
      const worldPos = this.resolveMinimapPointerWorldPos(ev);
      this.minimapPingPos = worldPos;
      this.minimapPingTick = this.lastObservedTick;
      this.notifyOnboardingAction('focused_lane');
      this.callbacks.onFocusPoint?.(worldPos, true);
    });

    this.bindListener(canvas, 'pointermove', (ev) => {
      if (this.destroyed || !this.minimapDragging) {
        return;
      }
      if (this.minimapActivePointerId !== null && ev.pointerId !== this.minimapActivePointerId) {
        return;
      }
      ev.stopPropagation();
      const worldPos = this.resolveMinimapPointerWorldPos(ev);
      this.minimapPingPos = worldPos;
      this.minimapPingTick = this.lastObservedTick;
      this.callbacks.onFocusPoint?.(worldPos, true);
    });

    const handleRelease = (ev: PointerEvent) => {
      if (!this.minimapDragging) {
        return;
      }
      if (this.minimapActivePointerId !== null && ev.pointerId !== this.minimapActivePointerId) {
        return;
      }
      ev.stopPropagation();
      const worldPos = this.resolveMinimapPointerWorldPos(ev);
      this.minimapPingPos = worldPos;
      this.minimapPingTick = this.lastObservedTick;
      this.endMinimapDrag(true, worldPos);
    };

    this.bindListener(canvas, 'pointerup', handleRelease);
    this.bindListener(canvas, 'pointercancel', () => {
      this.endMinimapDrag(true);
    });
    this.bindListener(canvas, 'lostpointercapture', () => {
      this.endMinimapDrag(true);
    });

    if (typeof window !== 'undefined') {
      const handleBlur = () => {
        this.endMinimapDrag(true);
      };
      window.addEventListener('blur', handleBlur);
      this.cleanupListeners.push(() => {
        window.removeEventListener('blur', handleBlur);
      });
    }
  }

  private resolveMinimapPointerWorldPos(ev: PointerEvent): Vec2 {
    const rect = this.minimapCanvas.getBoundingClientRect?.();
    const rectW = rect && rect.width > 0 ? rect.width : MINIMAP_CSS_W;
    const rectH = rect && rect.height > 0 ? rect.height : MINIMAP_CSS_H;
    const rawLocalX = rect ? ev.clientX - rect.left : ev.offsetX;
    const rawLocalY = rect ? ev.clientY - rect.top : ev.offsetY;
    const cssX = (rawLocalX / rectW) * MINIMAP_CSS_W;
    const cssY = (rawLocalY / rectH) * MINIMAP_CSS_H;
    return minimapCssToWorld(cssX, cssY, this.lastMinimapProjection);
  }

  private endMinimapDrag(releaseHold: boolean, releasePos?: Vec2): void {
    if (!this.minimapDragging) {
      return;
    }
    const pointerId = this.minimapActivePointerId;
    this.minimapDragging = false;
    this.minimapActivePointerId = null;
    this.minimapCanvas.classList.remove('is-dragging');
    if (pointerId !== null) {
      try {
        if (this.minimapCanvas.hasPointerCapture?.(pointerId)) {
          this.minimapCanvas.releasePointerCapture?.(pointerId);
        }
      } catch {
        // Ignore release errors when pointer already disconnected
      }
    }
    if (releaseHold && !this.destroyed) {
      const pos = releasePos ?? this.minimapPingPos;
      if (pos) {
        this.callbacks.onFocusPoint?.(pos, false);
      }
    }
  }

  private drawMinimap(
    view: SimWorldView,
    alerts: Readonly<Record<LaneId, LaneAlertStatus>>,
    viewport: ViewportRect | null,
  ): void {
    const ctx = this.minimapCtx;
    if (!ctx) {
      return;
    }

    const dpr = this.minimapDpr;
    const w = MINIMAP_CSS_W;
    const h = MINIMAP_CSS_H;
    const pulse = Math.sin(view.tick * 0.16) * 0.5 + 0.5;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Aspect-preserving map transform with padding (shared single source of truth with pointer-to-world)
    const proj =
      this.lastMinimapProjection.mapWidth === view.mapWidth &&
      this.lastMinimapProjection.mapHeight === view.mapHeight
        ? this.lastMinimapProjection
        : computeMinimapProjection(w, h, view.mapWidth, view.mapHeight);
    this.lastMinimapProjection = proj;
    const { scale, offsetX, offsetY } = proj;

    // Cross-lane woodland footpaths on multi-lane minimap
    const lanes: readonly LaneId[] = view.activeLanes.length > 0 ? view.activeLanes : ['mid'];
    const isTwinAltar = lanes.length === 2 && !lanes.includes('mid');
    const activePrepIntel = view.phase === 'prep' ? this.upcomingWaveIntel : null;

    // Cache static minimap backdrop (sky, crosshairs, woodland crossings, Twin-Altar axis) once per layout
    const canUseStaticCache =
      typeof document !== 'undefined' && typeof ctx.drawImage === 'function';
    if (canUseStaticCache) {
      let laneMask = 0;
      for (let i = 0; i < lanes.length; i++) {
        const ln = lanes[i];
        laneMask = (laneMask << 2) | (ln === 'left' ? 1 : ln === 'mid' ? 2 : 3);
      }
      const staticMismatch =
        !this.minimapStaticCanvas ||
        this.minimapStaticW !== w ||
        this.minimapStaticH !== h ||
        this.minimapStaticDpr !== dpr ||
        this.minimapStaticMapW !== proj.mapWidth ||
        this.minimapStaticMapH !== proj.mapHeight ||
        this.minimapStaticLaneMask !== laneMask;
      let staticReady = !staticMismatch;
      if (staticMismatch) {
        const off = this.minimapStaticCanvas ?? document.createElement('canvas');
        off.width = Math.round(w * dpr);
        off.height = Math.round(h * dpr);
        const offCtx = off.getContext('2d');
        if (offCtx) {
          offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawMinimapStaticBackdrop(offCtx, w, h, lanes, isTwinAltar, scale, offsetX, offsetY);
          this.minimapStaticCanvas = off;
          this.minimapStaticW = w;
          this.minimapStaticH = h;
          this.minimapStaticDpr = dpr;
          this.minimapStaticMapW = proj.mapWidth;
          this.minimapStaticMapH = proj.mapHeight;
          this.minimapStaticLaneMask = laneMask;
          staticReady = true;
        } else {
          this.minimapStaticCanvas = null;
          this.minimapStaticW = -1;
          this.minimapStaticH = -1;
          this.minimapStaticDpr = -1;
          this.minimapStaticMapW = -1;
          this.minimapStaticMapH = -1;
          this.minimapStaticLaneMask = -1;
        }
      }
      if (staticReady && this.minimapStaticCanvas) {
        ctx.drawImage(this.minimapStaticCanvas, 0, 0, w, h);
      } else {
        drawMinimapStaticBackdrop(ctx, w, h, lanes, isTwinAltar, scale, offsetX, offsetY);
      }
    } else {
      drawMinimapStaticBackdrop(ctx, w, h, lanes, isTwinAltar, scale, offsetX, offsetY);
    }

    if (lanes.length > 1 && isTwinAltar) {
      // Live Central Astral Altar ring/diamond
      const ax = offsetX + TWIN_ALTAR_SPEC.pos.x * scale;
      const ay = offsetY + TWIN_ALTAR_SPEC.pos.y * scale;
      const av = this.currentAltarView;
      const altarColor = !av?.active
        ? '#d6b36a'
        : av.owner === 'ally'
          ? '#3de09a'
          : av.owner === 'enemy'
            ? '#ff3b5c'
            : av.contested
              ? '#f5c443'
              : av.control > 0
                ? '#6ee7b7'
                : av.control < 0
                  ? '#ff6b86'
                  : '#d6b36a';
      ctx.strokeStyle = altarColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(ax, ay, Math.max(6, TWIN_ALTAR_SPEC.radius * scale), 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = altarColor;
      ctx.beginPath();
      ctx.moveTo(ax, ay - 4.2);
      ctx.lineTo(ax + 4.2, ay);
      ctx.lineTo(ax, ay + 4.2);
      ctx.lineTo(ax - 4.2, ay);
      ctx.closePath();
      ctx.fill();

      if (activePrepIntel?.altarContestActive && !(av?.active)) {
        ctx.strokeStyle = `rgba(245, 196, 67, ${(0.48 + pulse * 0.36).toFixed(2)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(ax, ay, Math.max(8.5, TWIN_ALTAR_SPEC.radius * scale + 2.5 + pulse * 2.2), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Active lanes + danger highlight + rifts
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[i];
      const pts: readonly Vec2[] | undefined = view.laneWaypoints[lane];
      if (!pts || pts.length < 2) {
        continue;
      }
      const laneStatus = alerts[lane];

      // Underlay danger/pressure highlight glow along threatened lane
      if (laneStatus.urgency !== 'safe') {
        ctx.strokeStyle =
          laneStatus.urgency === 'critical'
            ? `rgba(255, 59, 92, ${(0.35 + pulse * 0.35).toFixed(2)})`
            : `rgba(255, 190, 66, ${(0.24 + pulse * 0.24).toFixed(2)})`;
        ctx.lineWidth = lanes.length > 1 ? 13 : 18;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let p = 0; p < pts.length; p++) {
          const px = offsetX + pts[p].x * scale;
          const py = offsetY + pts[p].y * scale;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // Stone causeway strip
      ctx.strokeStyle = '#24345c';
      ctx.lineWidth = lanes.length > 1 ? 7 : 12;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let p = 0; p < pts.length; p++) {
        const px = offsetX + pts[p].x * scale;
        const py = offsetY + pts[p].y * scale;
        if (p === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // Hairline brass lane center (or crimson if critical)
      ctx.strokeStyle =
        laneStatus.urgency === 'critical'
          ? 'rgba(255, 110, 134, 0.85)'
          : 'rgba(200, 154, 69, 0.45)';
      ctx.lineWidth = laneStatus.urgency === 'critical' ? 1.4 : 1;
      ctx.stroke();

      // Animated southward crimson chevrons along an actively leaking breached lane
      if (laneStatus.isLeaking) {
        let totalLen = 0;
        const segLens = this.minimapSegLensScratch;
        segLens.length = 0;
        for (let p = 0; p < pts.length - 1; p++) {
          const d = Math.hypot(pts[p + 1].x - pts[p].x, pts[p + 1].y - pts[p].y);
          segLens.push(d);
          totalLen += d;
        }
        if (totalLen > 1) {
          ctx.strokeStyle = `rgba(255, 86, 118, ${(0.72 + pulse * 0.28).toFixed(2)})`;
          ctx.lineWidth = 1.8;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          const flowOffset = (view.tick * 0.014) % 1;
          for (let c = 0; c < 3; c++) {
            const norm = 0.22 + ((c / 3 + flowOffset) % 1) * 0.7;
            let dist = norm * totalLen;
            let segIdx = 0;
            while (segIdx < segLens.length - 1 && dist > segLens[segIdx]) {
              dist -= segLens[segIdx];
              segIdx += 1;
            }
            const segL = Math.max(1e-4, segLens[segIdx]);
            const t = clamp(dist / segL, 0, 1);
            const p0 = pts[segIdx];
            const p1 = pts[segIdx + 1];
            const wx = p0.x + (p1.x - p0.x) * t;
            const wy = p0.y + (p1.y - p0.y) * t;
            const cx = offsetX + wx * scale;
            const cy = offsetY + wy * scale;
            const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
            const wing = 4.2;
            const spread = 2.38; // ~136 deg back-wings for crisp chevron pointing along ang
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(ang + spread) * wing, cy + Math.sin(ang + spread) * wing);
            ctx.lineTo(cx, cy);
            ctx.lineTo(cx + Math.cos(ang - spread) * wing, cy + Math.sin(ang - spread) * wing);
            ctx.stroke();
          }
        }
      }

      // Rift vortex marker at top waypoint (violet) + prep-phase primary-assault halo
      const rx = offsetX + pts[0].x * scale;
      const ry = offsetY + pts[0].y * scale;
      if (
        activePrepIntel &&
        lane === activePrepIntel.primaryLane &&
        (lanes.length > 1 || activePrepIntel.boss !== null)
      ) {
        const isBossPrimary =
          activePrepIntel.boss !== null && activePrepIntel.boss.lane === lane;
        ctx.strokeStyle = isBossPrimary
          ? `rgba(224, 150, 255, ${(0.58 + pulse * 0.38).toFixed(2)})`
          : `rgba(245, 196, 67, ${(0.58 + pulse * 0.38).toFixed(2)})`;
        ctx.lineWidth = isBossPrimary ? 1.8 : 1.6;
        ctx.beginPath();
        ctx.arc(rx, ry, 7.2 + pulse * 3.2, 0, Math.PI * 2);
        ctx.stroke();
        if (isBossPrimary) {
          ctx.strokeStyle = '#f5c443';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.arc(rx, ry, 6.2, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.fillStyle = '#9d4dff';
      ctx.beginPath();
      ctx.arc(rx, ry, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#dfc2ff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Prep-phase Night-Beast lair awakening beacon on minimap (W6 / W12 / W18)
    if (activePrepIntel?.beast) {
      const bx = offsetX + activePrepIntel.beast.pos.x * scale;
      const by = offsetY + activePrepIntel.beast.pos.y * scale;
      ctx.strokeStyle = `rgba(98, 230, 197, ${(0.52 + pulse * 0.38).toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(bx, by, 4.6 + pulse * 3.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#62e6c5';
      ctx.beginPath();
      ctx.moveTo(bx, by - 3.2);
      ctx.lineTo(bx + 3.2, by);
      ctx.lineTo(bx, by + 3.2);
      ctx.lineTo(bx - 3.2, by);
      ctx.closePath();
      ctx.fill();
    }

    // Active allied tactical sanctuaries & Wayweaver rally flags (underneath units/towers for clarity),
    // and collect actively channeling high-threat enemy caster IDs ("蚀塔咏唱" / "唤潮裂隙") in the same pass.
    const channelingIds = this.minimapChannelingIds ?? new Set<EntityId>();
    channelingIds.clear();
    for (let i = 0; i < view.zones.length; i++) {
      const z = view.zones[i];
      if (
        Number.isFinite(z.remainingTicks) &&
        z.remainingTicks > 0 &&
        z.team === 'enemy' &&
        (z.label === '蚀塔咏唱' || z.label === '唤潮裂隙')
      ) {
        channelingIds.add(z.sourceId);
      }
      const style = classifyMinimapTacticalZone(z);
      if (!style || !Number.isFinite(z.pos.x) || !Number.isFinite(z.pos.y)) {
        continue;
      }
      const zx = offsetX + z.pos.x * scale;
      const zy = offsetY + z.pos.y * scale;
      const zr = clamp(z.radius * scale, 7, 34);
      const frac = z.totalTicks > 0 ? clamp(z.remainingTicks / z.totalTicks, 0, 1) : 1;

      ctx.fillStyle = style.fillRgba;
      ctx.beginPath();
      ctx.arc(zx, zy, zr, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = style.baseRingRgba;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(zx, zy, zr, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = style.ringHex;
      ctx.lineWidth = style.isUltimate ? 1.8 : 1.4;
      ctx.beginPath();
      ctx.arc(zx, zy, zr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      ctx.stroke();

      if (style.kind === 'wayweaver_sanctuary') {
        const tickIn = Math.max(2, zr - 2.6);
        const tickOut = zr + 2.4 + pulse * 1.1;
        ctx.strokeStyle = style.accentHex;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(zx, zy - tickOut);
        ctx.lineTo(zx, zy - tickIn);
        ctx.moveTo(zx, zy + tickIn);
        ctx.lineTo(zx, zy + tickOut);
        ctx.moveTo(zx - tickOut, zy);
        ctx.lineTo(zx - tickIn, zy);
        ctx.moveTo(zx + tickIn, zy);
        ctx.lineTo(zx + tickOut, zy);
        ctx.stroke();
        ctx.fillStyle = style.accentHex;
        ctx.beginPath();
        ctx.arc(zx, zy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (style.kind === 'wayweaver_flag') {
        ctx.fillStyle = style.accentHex;
        ctx.beginPath();
        ctx.moveTo(zx, zy - 3.2);
        ctx.lineTo(zx + 3.2, zy);
        ctx.lineTo(zx, zy + 3.2);
        ctx.lineTo(zx - 3.2, zy);
        ctx.closePath();
        ctx.fill();
      } else if (style.kind === 'duskbell_sanctuary') {
        ctx.strokeStyle = style.accentHex;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(zx, zy, zr * (0.48 + pulse * 0.14), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = style.accentHex;
        ctx.beginPath();
        ctx.arc(zx, zy, 2.2 + pulse * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Draw units in clear visual priority: batched minions -> priority enemy threats -> boss/beast -> towers -> beacon -> heroes
    const towers = this.minimapTowers;
    const heroes = this.minimapHeroes;
    const majorUnits = this.minimapMajorUnits;
    const priorityEnemies = this.minimapPriorityEnemies ?? [];
    const allyMinionCoords = this.minimapAllyCoords;
    const enemyMinionCoords = this.minimapEnemyCoords;
    towers.length = 0;
    heroes.length = 0;
    majorUnits.length = 0;
    priorityEnemies.length = 0;
    allyMinionCoords.length = 0;
    enemyMinionCoords.length = 0;
    let beacon: UnitState | null = null;

    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (u.kind === 'beacon') {
        beacon = u;
        continue;
      }
      if (u.kind === 'tower') {
        towers.push(u);
        continue;
      }
      if (u.kind === 'hero') {
        heroes.push(u);
        continue;
      }
      if (!u.alive) {
        continue;
      }
      if (u.kind === 'boss' || u.kind === 'beast') {
        majorUnits.push(u);
      } else if (u.team === 'ally') {
        allyMinionCoords.push(offsetX + u.pos.x * scale, offsetY + u.pos.y * scale);
      } else if (isMinimapPriorityEnemy(u)) {
        priorityEnemies.push(u);
      } else {
        enemyMinionCoords.push(offsetX + u.pos.x * scale, offsetY + u.pos.y * scale);
      }
    }

    // Two batched fillRect passes for ordinary minions (fast even at 300+ units)
    if (allyMinionCoords.length > 0) {
      ctx.fillStyle = '#39d5bd';
      for (let i = 0; i < allyMinionCoords.length; i += 2) {
        ctx.fillRect(allyMinionCoords[i] - 1.8, allyMinionCoords[i + 1] - 1.8, 3.6, 3.6);
      }
    }
    if (enemyMinionCoords.length > 0) {
      ctx.fillStyle = '#c763ff';
      for (let i = 0; i < enemyMinionCoords.length; i += 2) {
        ctx.fillRect(enemyMinionCoords[i] - 1.8, enemyMinionCoords[i + 1] - 1.8, 3.6, 3.6);
      }
    }
    // Layered high-threat enemy minions above ordinary purple dots (below Boss crown):
    // 1) Elite / Splitter Elite / Siege / Bomber: 5px amber/magenta diamond
    // 2) Idle Spire-Hexer / Rift-Caller: luminous violet-white diamond
    // 3) Actively channeling Spire-Hexer / Rift-Caller: pulsing #ff3b5c danger ring + bright white core diamond
    if (priorityEnemies.length > 0) {
      for (let i = 0; i < priorityEnemies.length; i++) {
        const u = priorityEnemies[i];
        if (isSpireHexer(u) || isRiftCaller(u)) {
          continue;
        }
        if (!Number.isFinite(u.pos.x) || !Number.isFinite(u.pos.y)) {
          continue;
        }
        const mx = offsetX + u.pos.x * scale;
        const my = offsetY + u.pos.y * scale;
        const isMagentaThreat = u.minionArchetype === 'bomber' || u.eliteAffix === 'splitter';
        ctx.fillStyle = isMagentaThreat ? '#f45bff' : '#ffaa3b';
        ctx.strokeStyle = isMagentaThreat ? '#ffe0f7' : '#fff0c2';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(mx, my - 2.5);
        ctx.lineTo(mx + 2.5, my);
        ctx.lineTo(mx, my + 2.5);
        ctx.lineTo(mx - 2.5, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      for (let i = 0; i < priorityEnemies.length; i++) {
        const u = priorityEnemies[i];
        if ((!isSpireHexer(u) && !isRiftCaller(u)) || channelingIds.has(u.id)) {
          continue;
        }
        if (!Number.isFinite(u.pos.x) || !Number.isFinite(u.pos.y)) {
          continue;
        }
        const mx = offsetX + u.pos.x * scale;
        const my = offsetY + u.pos.y * scale;
        ctx.fillStyle = '#c084fc';
        ctx.strokeStyle = '#f8f0ff';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(mx, my - 3.2);
        ctx.lineTo(mx + 3.2, my);
        ctx.lineTo(mx, my + 3.2);
        ctx.lineTo(mx - 3.2, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(mx, my, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = 0; i < priorityEnemies.length; i++) {
        const u = priorityEnemies[i];
        if ((!isSpireHexer(u) && !isRiftCaller(u)) || !channelingIds.has(u.id)) {
          continue;
        }
        if (!Number.isFinite(u.pos.x) || !Number.isFinite(u.pos.y)) {
          continue;
        }
        const mx = offsetX + u.pos.x * scale;
        const my = offsetY + u.pos.y * scale;
        ctx.fillStyle = `rgba(255, 59, 92, ${(0.22 + pulse * 0.24).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(mx, my, 4.8 + pulse * 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ff3b5c';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(mx, my, 5.4 + pulse * 3.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#ff3b5c';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(mx, my - 3.5);
        ctx.lineTo(mx + 3.5, my);
        ctx.lineTo(mx, my + 3.5);
        ctx.lineTo(mx - 3.5, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    for (let i = 0; i < majorUnits.length; i++) {
      const u = majorUnits[i];
      const mx = offsetX + u.pos.x * scale;
      const my = offsetY + u.pos.y * scale;
      if (u.kind === 'beast') {
        ctx.strokeStyle = `rgba(98, 230, 197, ${(0.85 - pulse * 0.4).toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(mx, my, 5.5 + pulse * 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#62e6c5';
        ctx.beginPath();
        ctx.arc(mx, my, 4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Milestone Boss: pulsing danger-red threat ring + bold magenta-crimson diamond crown
        ctx.strokeStyle = `rgba(255, 59, 92, ${(0.88 - pulse * 0.38).toFixed(2)})`;
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.arc(mx, my, 6.2 + pulse * 4.8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#ff4f86';
        ctx.strokeStyle = '#ffd1e0';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(mx, my - 5.0);
        ctx.lineTo(mx + 5.0, my);
        ctx.lineTo(mx, my + 5.0);
        ctx.lineTo(mx - 5.0, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fff5f8';
        ctx.beginPath();
        ctx.arc(mx, my, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Towers (amber dot scaled by HP ratio; crimson breach pulse when lane is leaking)
    for (let i = 0; i < towers.length; i++) {
      const tw = towers[i];
      const tx = offsetX + tw.pos.x * scale;
      const ty = offsetY + tw.pos.y * scale;
      if (tw.alive) {
        const hpRatio = tw.maxHp > 0 ? clamp(tw.hp / tw.maxHp, 0, 1) : 0;
        const rad = 3.2 + hpRatio * 2.6;
        const rawLv = tw.towerLevel;
        const towerLv =
          typeof rawLv === 'number' && Number.isFinite(rawLv)
            ? Math.max(1, Math.min(3, Math.floor(rawLv)))
            : 1;
        if (towerLv >= 2) {
          ctx.strokeStyle = towerLv >= 3 ? '#fff3c4' : '#ffe494';
          ctx.lineWidth = towerLv >= 3 ? 1.5 : 1.1;
          ctx.beginPath();
          ctx.arc(tx, ty, rad + (towerLv >= 3 ? 2.3 : 1.8), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = '#f2b84b';
        ctx.beginPath();
        ctx.arc(tx, ty, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff1c9';
        ctx.lineWidth = 1;
        ctx.stroke();
        if (towerLv >= 3) {
          ctx.fillStyle = '#fffbe6';
          ctx.beginPath();
          ctx.arc(tx, ty, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const laneLeaking = tw.lane !== null && alerts[tw.lane].isLeaking;
        if (laneLeaking) {
          ctx.fillStyle = `rgba(255, 59, 92, ${(0.24 + pulse * 0.24).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(tx, ty, 6.4 + pulse * 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
        if ((tw.towerRebuildWavesLeft ?? 0) > 0) {
          // Under construction: bright cyan-gold pulsing ring + progress arc
          const wavesLeft = tw.towerRebuildWavesLeft ?? 1;
          const progressArc = wavesLeft >= 2 ? Math.PI * 0.65 : Math.PI * 1.4;
          ctx.fillStyle = `rgba(92, 228, 255, ${(0.22 + pulse * 0.2).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(tx, ty, 5.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = laneLeaking ? '#ff5e7a' : '#70eeff';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(tx, ty, 4.4, -Math.PI / 2, -Math.PI / 2 + progressArc);
          ctx.stroke();
          ctx.fillStyle = '#ffe08a';
          ctx.beginPath();
          ctx.arc(tx, ty, 1.8, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Ruined & awaiting prep commission (crimson X when leaking, warm gold X otherwise)
          ctx.strokeStyle = laneLeaking
            ? `rgba(255, 76, 108, ${(0.78 + pulse * 0.22).toFixed(2)})`
            : view.phase === 'prep'
              ? `rgba(255, 212, 110, ${(0.58 + pulse * 0.35).toFixed(2)})`
              : 'rgba(218, 168, 86, 0.85)';
          ctx.lineWidth = laneLeaking ? 1.8 : view.phase === 'prep' ? 1.5 : 1.3;
          ctx.beginPath();
          ctx.arc(tx, ty, 4.3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(tx - 2.3, ty - 2.3);
          ctx.lineTo(tx + 2.3, ty + 2.3);
          ctx.moveTo(tx + 2.3, ty - 2.3);
          ctx.lineTo(tx - 2.3, ty + 2.3);
          ctx.stroke();
        }
      }
    }

    // Beacon (gold square + urgent danger-red expanding pulse ring when struck or <=35% HP)
    if (beacon) {
      const bx = offsetX + beacon.pos.x * scale;
      const by = offsetY + beacon.pos.y * scale;
      const beaconRecentHit =
        beacon.alive &&
        view.phase === 'wave' &&
        view.tick >= this.lastBeaconHitTick &&
        view.tick - this.lastBeaconHitTick <= 180;
      const beaconCritical =
        beacon.alive && beacon.maxHp > 0 && beacon.hp / beacon.maxHp <= 0.35;
      if (beaconRecentHit || beaconCritical) {
        ctx.fillStyle = `rgba(255, 59, 92, ${(0.22 + pulse * 0.24).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(bx, by, 8.8 + pulse * 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ff3b5c';
        ctx.lineWidth = beaconRecentHit ? 1.8 : 1.4;
        ctx.beginPath();
        ctx.arc(bx, by, 9.5 + pulse * 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = beacon.alive ? '#ffd56b' : '#525b78';
      ctx.fillRect(bx - 5.5, by - 5.5, 11, 11);
      ctx.strokeStyle = beaconRecentHit ? '#ff3b5c' : '#fff5d9';
      ctx.lineWidth = beaconRecentHit ? 1.6 : 1.2;
      ctx.strokeRect(bx - 5.5, by - 5.5, 11, 11);
    }

    // Heroes (player hero = bright cyan-white marker with halo; companions show low-HP amber halo & fallen cross)
    for (let i = 0; i < heroes.length; i++) {
      const hr = heroes[i];
      const hx = offsetX + hr.pos.x * scale;
      const hy = offsetY + hr.pos.y * scale;
      const isPlayerHero = Boolean(hr.isPlayer || hr.id === view.playerHeroId);
      if (!hr.alive) {
        ctx.strokeStyle = isPlayerHero ? '#8cecff' : '#9aa8cc';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(hx, hy, 4.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(hx - 2.2, hy - 2.2);
        ctx.lineTo(hx + 2.2, hy + 2.2);
        ctx.moveTo(hx + 2.2, hy - 2.2);
        ctx.lineTo(hx - 2.2, hy + 2.2);
        ctx.stroke();
        continue;
      }
      if (isPlayerHero) {
        if (
          this.minimapSkillRangeActive &&
          (view.phase === 'prep' || view.phase === 'wave')
        ) {
          const reachR = this.minimapSkillRangeVal * scale;
          if (reachR >= 12) {
            ctx.save();
            ctx.globalAlpha = 0.08;
            ctx.fillStyle = this.minimapSkillRangeColor;
            ctx.beginPath();
            ctx.arc(hx, hy, reachR, 0, Math.PI * 2);
            ctx.fill();

            ctx.globalAlpha = 0.86;
            ctx.strokeStyle = this.minimapSkillRangeColor;
            ctx.lineWidth = 1.4;
            ctx.setLineDash?.([4, 3]);
            ctx.beginPath();
            ctx.arc(hx, hy, reachR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash?.([]);

            if (this.minimapSkillRangeHasTarget) {
              const tx = offsetX + this.minimapSkillRangeTargetX * scale;
              const ty = offsetY + this.minimapSkillRangeTargetY * scale;
              ctx.globalAlpha = 0.36;
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(hx, hy);
              ctx.lineTo(tx, ty);
              ctx.stroke();

              if (this.minimapSkillRangeAoe > 0) {
                const aoeR = clamp(this.minimapSkillRangeAoe * scale, 4, 30);
                ctx.globalAlpha = 0.22;
                ctx.fillStyle = this.minimapSkillRangeColor;
                ctx.beginPath();
                ctx.arc(tx, ty, aoeR, 0, Math.PI * 2);
                ctx.fill();
                ctx.globalAlpha = 0.9;
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.arc(tx, ty, aoeR, 0, Math.PI * 2);
                ctx.stroke();
              }
            }
            ctx.restore();
          }
        }
        ctx.fillStyle = 'rgba(130, 245, 255, 0.28)';
        ctx.beginPath();
        ctx.arc(hx, hy, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e6ffff';
        ctx.beginPath();
        ctx.arc(hx, hy, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#38e8ff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else {
        if (hr.maxHp > 0 && hr.hp / hr.maxHp <= 0.35) {
          ctx.strokeStyle = '#ffb84d';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(hx, hy, 5.2 + pulse * 1.4, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = toHexColor(hr.accentColor, '#7fe0c8');
        ctx.beginPath();
        ctx.arc(hx, hy, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Pulsing danger ripple markers on critical/pressure lane hotspots
    for (let i = 0; i < lanes.length; i++) {
      const status = alerts[lanes[i]];
      if (status.urgency === 'safe') continue;
      const fx = offsetX + status.focusPos.x * scale;
      const fy = offsetY + status.focusPos.y * scale;
      const ringR = 5 + pulse * 7;
      ctx.strokeStyle =
        status.urgency === 'critical'
          ? `rgba(255, 59, 92, ${(0.95 - pulse * 0.45).toFixed(2)})`
          : `rgba(255, 190, 66, ${(0.85 - pulse * 0.4).toFixed(2)})`;
      ctx.lineWidth = status.urgency === 'critical' ? 2 : 1.5;
      ctx.beginPath();
      ctx.arc(fx, fy, ringR, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Active minimap reconnaissance crosshair ping
    if (this.minimapPingPos !== null) {
      const pingAge = view.tick - this.minimapPingTick;
      if (this.minimapDragging || (pingAge >= 0 && pingAge <= MINIMAP_PING_TICKS)) {
        const px = offsetX + this.minimapPingPos.x * scale;
        const py = offsetY + this.minimapPingPos.y * scale;
        const alpha = this.minimapDragging ? 0.92 : clamp(1 - pingAge / MINIMAP_PING_TICKS, 0, 1);
        const ringR = this.minimapDragging ? 6.5 : 5 + (pingAge / MINIMAP_PING_TICKS) * 7;
        ctx.strokeStyle = `rgba(255, 227, 153, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(px, py, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px - 3.5, py);
        ctx.lineTo(px + 3.5, py);
        ctx.moveTo(px, py - 3.5);
        ctx.lineTo(px, py + 3.5);
        ctx.stroke();
      } else if (!this.minimapDragging && (pingAge < 0 || pingAge > MINIMAP_PING_TICKS)) {
        this.minimapPingPos = null;
      }
    }

    // Current camera viewport box so player always knows where their screen sits on the 3-lane map
    if (viewport && viewport.width > 0 && viewport.height > 0 && lanes.length > 1) {
      const left = clamp(viewport.x, 0, view.mapWidth);
      const right = clamp(viewport.x + viewport.width, 0, view.mapWidth);
      const top = clamp(viewport.y, 0, view.mapHeight);
      const bottom = clamp(viewport.y + viewport.height, 0, view.mapHeight);
      const vx = offsetX + left * scale;
      const vy = offsetY + top * scale;
      const vw = Math.max(8, offsetX + right * scale - vx);
      const vh = Math.max(8, offsetY + bottom * scale - vy);
      ctx.strokeStyle = this.minimapDragging ? '#ffe399' : 'rgba(255, 243, 209, 0.58)';
      ctx.lineWidth = this.minimapDragging ? 1.6 : 1.1;
      ctx.strokeRect(vx, vy, vw, vh);
    }

    ctx.restore();
  }
}
