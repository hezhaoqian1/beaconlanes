import {
  MAX_ITEM_SLOTS,
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type BattlefieldMapId,
  type BattlefieldMutatorId,
  type CanonicalHeroId,
  type EntityId,
  type GamePhase,
  type HeroId,
  type ItemCategory,
  type LaneId,
  type SimWorldView,
  type TowerTier,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import { HERO_MAP } from '../data/heroes.ts';
import { getItemDefinition } from '../data/items.ts';
import { getDifficultyConfig, type GameDifficulty } from '../sim/core/difficulty.ts';
import { DOCTRINE_PARAMS, getDoctrineConfig } from '../sim/core/doctrine.ts';
import { DEFAULT_MUTATOR, getMutatorConfig } from '../sim/core/mutator.ts';
import {
  formatCompactStat,
  formatMatchDuration,
  type MatchSummaryReport,
  type WaveTimelineStatus,
} from '../sim/core/matchSummary.ts';
import type { AltarOwner, AstralAltarView } from '../sim/core/world.ts';
import { getBattlefieldMapConfig } from '../sim/lanes/map.ts';
import {
  AMBUSH_EDGE_BONUS_DAMAGE_RATIO,
  AMBUSH_EDGE_COOLDOWN_SECONDS,
  AMBUSH_EDGE_HP_THRESHOLD,
  CINDER_AURA_BASE_DPS,
  CINDER_AURA_MAX_HP_RATIO,
  CINDER_AURA_RADIUS,
  EMBER_BLESSING_ATTACK_SPEED_BUFF,
  EMBER_BLESSING_DURATION_SECONDS,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  EMBER_BLESSING_TOWER_SHIELD_BONUS,
  IRON_THORNS_AS_SLOW_DURATION_SECONDS,
  IRON_THORNS_AS_SLOW_RATIO,
  IRON_THORNS_BASE_DAMAGE,
  IRON_THORNS_MAX_HP_RATIO,
  LIFELINE_BASTION_HP_THRESHOLD,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  SPELLBLADE_VERSE_COOLDOWN_SECONDS,
  TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
  TRIPLE_VOLLEY_CURRENT_HP_RATIO,
  TRIPLE_VOLLEY_HIT_INTERVAL,
  UNYIELDING_MEND_HEAL_HP_RATIO,
  UNYIELDING_MEND_HEAVY_HIT_HP_RATIO,
  heroHasItemPassive,
} from '../sim/items/passives.ts';
import {
  ASTRAL_AMPLIFY_MULTIPLIER,
  BLOOD_TIDE_BONUS_AD,
  BLOOD_TIDE_BONUS_OMNIVAMP,
  BLOOD_TIDE_HP_THRESHOLD,
} from '../sim/items/stats.ts';
import { isRiftCaller, isSpireHexer } from '../sim/lanes/units.ts';

export const LIVE_SCOREBOARD_REFRESH_TICKS = 12;

export interface LiveScoreboardHeaderViewModel {
  readonly mapId: BattlefieldMapId;
  readonly mapName: string;
  readonly difficulty: GameDifficulty;
  readonly difficultyBadge: string;
  readonly difficultyShortTag: string;
  readonly wave: number;
  readonly maxWaves: number;
  readonly phase: GamePhase;
  readonly phaseLabel: string;
  readonly aliveEnemies: number;
  readonly nextSquadSec: number;
  readonly pacingDetail: string;
  readonly durationText: string;
  readonly gold: number;
  readonly kills: number;
  readonly lastHits: number;
  readonly beaconHp: number;
  readonly beaconMaxHp: number;
  readonly beaconPct: number;
  readonly bossesSlain: number;
  readonly beastsSlain: number;
  readonly fortifiedTowersAlive: number;
}

export interface LiveScoreboardBeastStatus {
  readonly state: 'alive' | 'buff';
  readonly label: string;
  readonly detail: string;
  readonly focusPos: Vec2 | null;
}

export interface LiveScoreboardTowerTier {
  readonly tier: TowerTier;
  readonly shortLabel: string;
  readonly state: 'alive' | 'rebuilding' | 'ruined';
  readonly hpPct: number;
  readonly level: number;
  readonly rebuildWavesLeft: number;
  readonly lostWave: number | null;
}

export interface LiveScoreboardLaneViewModel {
  readonly lane: LaneId;
  readonly label: string;
  readonly defenderHeroName: string | null;
  readonly status: 'solid' | 'strained' | 'breached';
  readonly towersAlive: number;
  readonly towersTotal: number;
  readonly towerDamageTaken: number;
  readonly beaconDamageTaken: number;
  readonly enemyCount: number;
  readonly allyMinionCount: number;
  readonly hasBoss: boolean;
  readonly priorityEnemyCount: number;
  readonly tiers: readonly LiveScoreboardTowerTier[];
}

export interface LiveScoreboardAltarViewModel {
  readonly owner: AltarOwner;
  readonly contested: boolean;
  readonly active: boolean;
  readonly control: number;
  readonly statusLabel: string;
  readonly buffRemainingSec: number;
  readonly allyHeroesInside: number;
  readonly enemiesInside: number;
  readonly allyCaptures: number;
  readonly enemyCaptures: number;
  readonly pos: Vec2;
}

export type LiveScoreboardItemSlot =
  | { readonly empty: true }
  | {
      readonly empty: false;
      readonly itemId: string;
      readonly name: string;
      readonly tier: 1 | 2;
      readonly category: ItemCategory;
      readonly accentColor: string;
      readonly cost: number;
    };

export interface LiveScoreboardHeroViewModel {
  readonly entityId: EntityId;
  readonly heroId: HeroId;
  readonly name: string;
  readonly accentHex: string;
  readonly isPlayer: boolean;
  readonly roleLaneLabel: string;
  readonly level: number;
  readonly alive: boolean;
  readonly hp: number;
  readonly maxHp: number;
  readonly hpPct: number;
  readonly respawnSec: number;
  readonly kills: number;
  readonly deaths: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly healingDone: number;
  readonly shieldGranted: number;
  readonly isMvp: boolean;
  readonly damageSharePct: number;
  readonly dmgBarPct: number;
  readonly takenBarPct: number;
  readonly supportBarPct: number;
  readonly attackDamage: number;
  readonly abilityPower: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly ultStatus: 'locked' | 'ready' | 'cd';
  readonly ultCdSec: number;
  readonly hasEmberBlessing: boolean;
  /** Unrounded live hero stats for exact Slice I6 item-passive tooltip valuation parity. */
  readonly tooltipStats?: LiveScoreboardItemTooltipHeroStats;
  readonly items: readonly LiveScoreboardItemSlot[];
}

export interface LiveScoreboardItemTooltipHeroStats {
  readonly maxHp?: number;
  readonly abilityPower?: number;
  readonly hasEmberBlessing?: boolean;
}

export interface LiveScoreboardWaveNode {
  readonly wave: number;
  readonly status: WaveTimelineStatus;
  readonly isCurrent: boolean;
  readonly currentPhase: 'prep' | 'wave' | null;
  readonly isBossWave: boolean;
  readonly crownShattered: boolean;
  readonly beastSlain: boolean;
  readonly isPeakDanger: boolean;
  readonly tooltip: string;
}

export interface LiveScoreboardViewModel {
  readonly header: LiveScoreboardHeaderViewModel;
  readonly activeDoctrines: readonly BattlefieldDoctrineId[];
  readonly beastStatus: LiveScoreboardBeastStatus | null;
  readonly lanes: readonly LiveScoreboardLaneViewModel[];
  readonly altar: LiveScoreboardAltarViewModel | null;
  readonly waveTimeline: readonly LiveScoreboardWaveNode[];
  readonly heroes: readonly LiveScoreboardHeroViewModel[];
}

export interface LiveScoreboardCallbacks {
  readonly onFocusLane?: (lane: LaneId) => void;
  readonly onFocusPoint?: (pos: Vec2) => void;
  readonly onOpenChange?: (open: boolean) => void;
}

export interface LiveScoreboardOptions {
  readonly container?: HTMLElement | null;
}

const LANE_LABELS: Readonly<Record<LaneId, string>> = {
  left: '左翼',
  mid: '中路',
  right: '右翼',
};

const TIER_SHORT_LABELS: Readonly<Record<TowerTier, string>> = {
  outer: '前哨',
  wall: '城墙',
  inner: '内城',
};

const LANE_STATUS_LABELS: Readonly<Record<'solid' | 'strained' | 'breached', string>> = {
  solid: '稳守',
  strained: '险守',
  breached: '破线',
};

const PHASE_LABELS: Readonly<Record<GamePhase, string>> = {
  prep: '备战',
  wave: '夜潮来袭',
  victory: '守垣凯旋',
  defeat: '烽火熄灭',
};

const SCOREBOARD_STYLE_ID = 'beaconlanes-live-scoreboard-style';
let activeScoreboardCount = 0;

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

function finiteNonNegative(val: number | undefined, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.max(0, val) : fallback;
}

function toHexColor(color: number | undefined, fallback: string): string {
  if (color === undefined || !Number.isFinite(color) || color < 0) {
    return fallback;
  }
  return `#${Math.max(0, Math.min(0xffffff, Math.floor(color)))
    .toString(16)
    .padStart(6, '0')}`;
}

export function getFallbackHeroAccentHex(heroId: string): string {
  if (Object.prototype.hasOwnProperty.call(HERO_MAP, heroId)) {
    return HERO_MAP[heroId as CanonicalHeroId].signatureColor.toLowerCase();
  }
  return '#8bb4ff';
}

function computeBarPct(value: number, maxValue: number): number {
  if (value <= 0 || maxValue <= 0) {
    return 0;
  }
  return Math.max(4, Math.min(100, Math.round((value / maxValue) * 100)));
}

function formatPercentRatio(ratio: number): string {
  const pct = Math.round(ratio * 10000) / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(2))}%`;
}

function isPriorityEnemyUnit(unit: UnitState): boolean {
  return (
    unit.kind === 'boss' ||
    unit.minionArchetype === 'elite' ||
    unit.minionArchetype === 'siege' ||
    unit.minionArchetype === 'bomber' ||
    isSpireHexer(unit) ||
    isRiftCaller(unit)
  );
}

function formatItemPassiveLiveEstimate(
  passiveId: string | undefined,
  heroStats: LiveScoreboardItemTooltipHeroStats,
): string | null {
  if (!passiveId) {
    return null;
  }
  const hasValidMaxHp =
    typeof heroStats.maxHp === 'number' &&
    Number.isFinite(heroStats.maxHp) &&
    heroStats.maxHp > 0;
  const hasValidAp =
    typeof heroStats.abilityPower === 'number' &&
    Number.isFinite(heroStats.abilityPower) &&
    heroStats.abilityPower >= 0;
  const hasEmberBlessing = Boolean(heroStats.hasEmberBlessing);
  const emberMult = hasEmberBlessing ? 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS : 1;
  const emberSuffix = hasEmberBlessing
    ? `，含祝祷+${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)}`
    : '';

  switch (passiveId) {
    case 'lifeline_bastion': {
      if (!hasValidMaxHp) return null;
      const shield = Math.round(
        (LIFELINE_BASTION_SHIELD_BASE + heroStats.maxHp! * LIFELINE_BASTION_SHIELD_HP_RATIO) *
          emberMult,
      );
      const triggerHp = Math.round(heroStats.maxHp! * LIFELINE_BASTION_HP_THRESHOLD);
      return `当前估值：护盾约 ${shield}（血量 <${triggerHp} 触发${emberSuffix}）`;
    }
    case 'unyielding_mend': {
      if (!hasValidMaxHp) return null;
      const heal = Math.round(heroStats.maxHp! * UNYIELDING_MEND_HEAL_HP_RATIO * emberMult);
      const heavyHitHp = Math.round(heroStats.maxHp! * UNYIELDING_MEND_HEAVY_HIT_HP_RATIO);
      return `当前估值：回复约 ${heal}（受控或单次伤 ≥${heavyHitHp} 触发${emberSuffix}）`;
    }
    case 'spellblade_verse': {
      if (!hasValidAp) return null;
      const bonusMagic = Math.round(
        SPELLBLADE_VERSE_BASE_DAMAGE + heroStats.abilityPower! * SPELLBLADE_VERSE_AP_RATIO,
      );
      return `当前估值：附加魔伤约 ${bonusMagic}（税前，冷却 ${SPELLBLADE_VERSE_COOLDOWN_SECONDS}s）`;
    }
    case 'iron_thorns': {
      if (!hasValidMaxHp) return null;
      const reflect = Math.round(
        IRON_THORNS_BASE_DAMAGE + heroStats.maxHp! * IRON_THORNS_MAX_HP_RATIO,
      );
      return `当前估值：反震魔伤约 ${reflect}（税前，降攻速 ${formatPercentRatio(IRON_THORNS_AS_SLOW_RATIO)} 持续 ${IRON_THORNS_AS_SLOW_DURATION_SECONDS}s）`;
    }
    case 'cinder_aura': {
      if (!hasValidMaxHp) return null;
      const burnDps = Math.round(
        CINDER_AURA_BASE_DPS + heroStats.maxHp! * CINDER_AURA_MAX_HP_RATIO,
      );
      return `当前估值：每秒灼烧魔伤约 ${burnDps}（税前，${CINDER_AURA_RADIUS}码内）`;
    }
    case 'blood_tide': {
      if (!hasValidMaxHp) return null;
      const triggerHp = Math.round(heroStats.maxHp! * BLOOD_TIDE_HP_THRESHOLD);
      return `当前估值：血量 <${triggerHp} 触发（攻击 +${BLOOD_TIDE_BONUS_AD} · 全能吸血 +${formatPercentRatio(BLOOD_TIDE_BONUS_OMNIVAMP)}）`;
    }
    case 'astral_amplify': {
      if (!hasValidAp || heroStats.abilityPower! <= 0) return null;
      const bonusAp = Math.round(
        heroStats.abilityPower! * (1 - 1 / ASTRAL_AMPLIFY_MULTIPLIER),
      );
      return `当前估值：增幅已提供约 +${bonusAp} 法强（总法强 +${formatPercentRatio(ASTRAL_AMPLIFY_MULTIPLIER - 1)}）`;
    }
    case 'triple_volley':
      return `当前估值：每 ${TRIPLE_VOLLEY_HIT_INTERVAL} 击附带 ${formatPercentRatio(TRIPLE_VOLLEY_CURRENT_HP_RATIO)} 目标当前生命物伤（单次上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}）`;
    case 'ambush_edge':
      return `当前估值：对 >${formatPercentRatio(AMBUSH_EDGE_HP_THRESHOLD)} 血精英/首领/巨兽首击 +${formatPercentRatio(AMBUSH_EDGE_BONUS_DAMAGE_RATIO)} 额外真伤（冷却 ${AMBUSH_EDGE_COOLDOWN_SECONDS}s）`;
    case 'ember_blessing':
      return `当前估值：治/盾效果 +${formatPercentRatio(EMBER_BLESSING_HEAL_SHIELD_BONUS)}（护塔盾 +${formatPercentRatio(EMBER_BLESSING_TOWER_SHIELD_BONUS)}）· 受助攻速 +${formatPercentRatio(EMBER_BLESSING_ATTACK_SPEED_BUFF)}（${EMBER_BLESSING_DURATION_SECONDS}s）`;
    default:
      return null;
  }
}

export function formatItemTooltip(
  itemId: string,
  heroStats?: LiveScoreboardItemTooltipHeroStats,
): string {
  const def = getItemDefinition(itemId);
  if (!def) {
    return itemId;
  }
  const tierLabel = def.tier === 2 ? '成装' : '基础装';
  const statParts: string[] = [];
  const s = def.stats;
  if (s.attackDamage) statParts.push(`攻击 +${s.attackDamage}`);
  if (s.abilityPower) statParts.push(`法强 +${s.abilityPower}`);
  if (s.maxHp) statParts.push(`生命 +${s.maxHp}`);
  if (s.armor) statParts.push(`护甲 +${s.armor}`);
  if (s.magicResist) statParts.push(`魔抗 +${s.magicResist}`);
  if (s.attackSpeedPct) statParts.push(`攻速 +${Math.round(s.attackSpeedPct * 100)}%`);
  if (s.moveSpeed) statParts.push(`移速 +${s.moveSpeed}`);
  if (s.maxMana) statParts.push(`法力 +${s.maxMana}`);
  if (s.hpRegen) statParts.push(`回血 +${s.hpRegen}/s`);
  if (s.manaRegen) statParts.push(`回蓝 +${s.manaRegen}/s`);
  if (s.cdr) statParts.push(`冷却 +${Math.round(s.cdr * 100)}%`);
  if (s.omnivamp) statParts.push(`全能吸血 +${Math.round(s.omnivamp * 100)}%`);
  if (s.armorPen) statParts.push(`物穿 +${s.armorPen}`);
  if (s.magicPen) statParts.push(`法穿 +${s.magicPen}`);
  if (s.tenacity) statParts.push(`韧性 +${Math.round(s.tenacity * 100)}%`);

  const lines: string[] = [`${def.name}（${tierLabel} · ${def.cost}g）`];
  if (statParts.length > 0) {
    lines.push(statParts.join(' · '));
  }
  if (def.passiveDesc) {
    lines.push(def.passiveName ? `${def.passiveName}：${def.passiveDesc}` : def.passiveDesc);
  }
  if (heroStats && typeof heroStats === 'object') {
    const liveEstimate = formatItemPassiveLiveEstimate(def.passiveId, heroStats);
    if (liveEstimate) {
      lines.push(liveEstimate);
    }
  }
  return lines.join('\n');
}

function buildAltarViewModel(
  altarView: AstralAltarView,
  wave: number,
  phase: GamePhase,
): LiveScoreboardAltarViewModel {
  const control = clamp(altarView.control, -100, 100);
  const absPct = Math.round(Math.abs(control));
  const buffRemainingSec =
    altarView.buffRemainingTicks > 0
      ? Math.max(1, Math.ceil(altarView.buffRemainingTicks / SIM_TICK_RATE))
      : 0;

  let statusLabel: string;
  if (!altarView.active && altarView.owner === 'neutral') {
    if (wave < 2) {
      statusLabel = '第 2 波开启争夺';
    } else if (phase === 'prep') {
      statusLabel = '备战休整 · 开波争夺';
    } else {
      statusLabel = '战局已结';
    }
  } else if (altarView.owner === 'ally') {
    statusLabel = buffRemainingSec > 0 ? `星坛共鸣 · 余 ${buffRemainingSec}s` : '友方已占领';
  } else if (altarView.owner === 'enemy') {
    statusLabel = buffRemainingSec > 0 ? `夜潮蚀坛 · 余 ${buffRemainingSec}s` : '敌方已占领';
  } else if (altarView.contested) {
    statusLabel = '争夺拉锯中';
  } else if (control > 0.5) {
    statusLabel = `友方占领中 ${absPct}%`;
  } else if (control < -0.5) {
    statusLabel = `夜潮推进 ${absPct}%`;
  } else {
    statusLabel = '中立待争';
  }

  return {
    owner: altarView.owner,
    contested: altarView.contested,
    active: altarView.active,
    control,
    statusLabel,
    buffRemainingSec,
    allyHeroesInside: altarView.allyHeroesInside,
    enemiesInside: altarView.enemiesInside,
    allyCaptures: altarView.allyCaptures,
    enemyCaptures: altarView.enemyCaptures,
    pos: { x: altarView.pos.x, y: altarView.pos.y },
  };
}

/**
 * Pure view-model builder for the In-Match Live Tactical Scoreboard.
 * Combines real-time SimWorldView unit/economy state with MatchSummaryReport telemetry
 * and optional Twin-Altar AstralAltarView so both UI and behavior tests share one source of truth.
 */
export function buildLiveScoreboardViewModel(
  view: SimWorldView,
  report: MatchSummaryReport,
  altarView: AstralAltarView | null,
  mutator: BattlefieldMutatorId = DEFAULT_MUTATOR,
): LiveScoreboardViewModel {
  let beaconUnit: UnitState | null = null;
  let activeBeast: UnitState | null = null;
  let maxHeroBeastBuffTicks = 0;
  let maxDeadHeroBeastBuffTicks = 0;
  let maxTowerBeastBuffTicks = 0;
  let aliveEnemies = 0;
  const heroById = new Map<EntityId, UnitState>();
  const towerByKey = new Map<string, UnitState>();
  const laneCounts: Record<
    LaneId,
    {
      enemyCount: number;
      allyMinionCount: number;
      hasBoss: boolean;
      priorityEnemyCount: number;
    }
  > = {
    left: { enemyCount: 0, allyMinionCount: 0, hasBoss: false, priorityEnemyCount: 0 },
    mid: { enemyCount: 0, allyMinionCount: 0, hasBoss: false, priorityEnemyCount: 0 },
    right: { enemyCount: 0, allyMinionCount: 0, hasBoss: false, priorityEnemyCount: 0 },
  };

  for (let i = 0; i < view.units.length; i++) {
    const u = view.units[i];
    if (u.id === view.beaconId) {
      beaconUnit = u;
    } else if (u.kind === 'tower' && u.team === 'ally' && u.lane && u.towerTier) {
      towerByKey.set(`${u.lane}:${u.towerTier}`, u);
      if (u.alive) {
        for (let s = 0; s < u.statuses.length; s++) {
          const st = u.statuses[s];
          if (st.kind === 'beast_buff' && st.remainingTicks > maxTowerBeastBuffTicks) {
            maxTowerBeastBuffTicks = st.remainingTicks;
          }
        }
      }
    } else if (u.kind === 'hero' && u.team === 'ally') {
      heroById.set(u.id, u);
      for (let s = 0; s < u.statuses.length; s++) {
        const st = u.statuses[s];
        if (st.kind === 'beast_buff') {
          if (u.alive && st.remainingTicks > maxHeroBeastBuffTicks) {
            maxHeroBeastBuffTicks = st.remainingTicks;
          } else if (!u.alive && st.remainingTicks > maxDeadHeroBeastBuffTicks) {
            maxDeadHeroBeastBuffTicks = st.remainingTicks;
          }
        }
      }
    } else if (u.kind === 'beast') {
      if (u.alive && !activeBeast) {
        activeBeast = u;
      }
    } else if (u.alive) {
      if (u.team === 'enemy') {
        aliveEnemies += 1;
        if (u.lane && Object.prototype.hasOwnProperty.call(laneCounts, u.lane)) {
          const lc = laneCounts[u.lane];
          lc.enemyCount += 1;
          if (u.kind === 'boss') {
            lc.hasBoss = true;
          }
          if (isPriorityEnemyUnit(u)) {
            lc.priorityEnemyCount += 1;
          }
        }
      } else if (
        u.team === 'ally' &&
        u.kind === 'minion' &&
        u.lane &&
        Object.prototype.hasOwnProperty.call(laneCounts, u.lane)
      ) {
        laneCounts[u.lane].allyMinionCount += 1;
      }
    }
  }
  const maxBeastBuffTicks =
    maxHeroBeastBuffTicks > 0
      ? maxHeroBeastBuffTicks
      : maxTowerBeastBuffTicks > 0
        ? maxTowerBeastBuffTicks
        : maxDeadHeroBeastBuffTicks;

  const diffCfg = getDifficultyConfig(report.difficulty);
  const mapCfg = getBattlefieldMapConfig(report.mapId);
  const mapName = report.mode === 'm0_single_lane' ? '单路演武' : mapCfg.name;
  const beaconHp = beaconUnit ? Math.max(0, Math.ceil(beaconUnit.hp)) : report.beaconHp;
  const beaconMaxHp = beaconUnit ? Math.max(1, Math.ceil(beaconUnit.maxHp)) : Math.max(1, report.beaconMaxHp);
  const beaconPct =
    beaconHp > 0
      ? Math.max(1, Math.min(100, Math.round((beaconHp / Math.max(1, beaconMaxHp)) * 100)))
      : 0;
  const nextSquadSec =
    view.phase === 'wave' &&
    Number.isFinite(view.phaseRemainingTicks) &&
    view.phaseRemainingTicks > 0
      ? Math.max(0, Math.ceil(view.phaseRemainingTicks / SIM_TICK_RATE))
      : 0;
  const pacingDetail =
    view.phase === 'wave'
      ? nextSquadSec > 0
        ? `余 ${aliveEnemies} 敌 · 下批 ${nextSquadSec}s`
        : `清缴 · 余 ${aliveEnemies} 敌`
      : '';

  const header: LiveScoreboardHeaderViewModel = {
    mapId: report.mapId,
    mapName,
    difficulty: report.difficulty,
    difficultyBadge: diffCfg.badgeLabel,
    difficultyShortTag: diffCfg.shortTag,
    wave: view.wave,
    maxWaves: view.maxWaves,
    phase: view.phase,
    phaseLabel: PHASE_LABELS[view.phase],
    aliveEnemies,
    nextSquadSec,
    pacingDetail,
    durationText: formatMatchDuration(view.tick / SIM_TICK_RATE),
    gold: Math.max(0, Math.floor(view.economy.gold)),
    kills: view.economy.kills,
    lastHits: view.economy.lastHits,
    beaconHp,
    beaconMaxHp,
    beaconPct,
    bossesSlain: report.bossesSlain,
    beastsSlain: report.beastsSlain,
    fortifiedTowersAlive: 0,
  };

  const activeDoctrines: readonly BattlefieldDoctrineId[] = view.doctrines?.active
    ? [...view.doctrines.active]
    : [];
  const beastBuffSec = Math.round(
    60 *
      getMutatorConfig(mutator).beastBuffDurationMult *
      (activeDoctrines.includes('grove_hunter') ? DOCTRINE_PARAMS.groveBeastBuffDurationMult : 1),
  );

  let beastStatus: LiveScoreboardBeastStatus | null = null;
  if (activeBeast) {
    const groveLabel = activeBeast.pos.x < view.mapWidth * 0.5 ? '西林' : '东林';
    const hpPct =
      activeBeast.maxHp > 0
        ? Math.max(1, Math.min(100, Math.round((activeBeast.hp / activeBeast.maxHp) * 100)))
        : 100;
    beastStatus = {
      state: 'alive',
      label: `${activeBeast.name}（${groveLabel}）`,
      detail: `HP ${hpPct}% · 击杀获全队 ${beastBuffSec}s 星林夜佑 · 点击定位`,
      focusPos: { x: activeBeast.pos.x, y: activeBeast.pos.y },
    };
  } else if (maxBeastBuffTicks > 0) {
    const sec = Math.max(1, Math.ceil(maxBeastBuffTicks / SIM_TICK_RATE));
    beastStatus = {
      state: 'buff',
      label: '星林夜佑生效中',
      detail: `剩余 ${sec}s · 全队 +18% 伤害 / +22% 攻速与移速`,
      focusPos: null,
    };
  }

  let fortifiedTowersAlive = 0;
  const lanes: LiveScoreboardLaneViewModel[] = report.lanes.map((laneSummary) => {
    let liveAliveCount = 0;
    const tiers: LiveScoreboardTowerTier[] = laneSummary.tiers.map((tierSummary) => {
      const liveTower = towerByKey.get(`${laneSummary.lane}:${tierSummary.tier}`);
      let state: 'alive' | 'rebuilding' | 'ruined';
      let hpPct: number;
      let level = 1;
      let rebuildWavesLeft = 0;

      if (liveTower) {
        const rawLv = liveTower.towerLevel;
        level =
          liveTower.alive && typeof rawLv === 'number' && Number.isFinite(rawLv)
            ? Math.max(1, Math.min(3, Math.floor(rawLv)))
            : 1;
        if (liveTower.alive) {
          state = 'alive';
          hpPct =
            liveTower.maxHp > 0
              ? Math.max(1, Math.min(100, Math.round((liveTower.hp / liveTower.maxHp) * 100)))
              : 100;
          liveAliveCount += 1;
          if (level >= 2) {
            fortifiedTowersAlive += 1;
          }
        } else if ((liveTower.towerRebuildWavesLeft ?? 0) > 0) {
          state = 'rebuilding';
          hpPct = 0;
          rebuildWavesLeft = liveTower.towerRebuildWavesLeft ?? 0;
        } else {
          state = 'ruined';
          hpPct = 0;
        }
      } else {
        const rawFallbackLv = tierSummary.towerLevel;
        level =
          tierSummary.alive && typeof rawFallbackLv === 'number' && Number.isFinite(rawFallbackLv)
            ? Math.max(1, Math.min(3, Math.floor(rawFallbackLv)))
            : 1;
        state = tierSummary.alive ? 'alive' : 'ruined';
        hpPct = tierSummary.alive ? tierSummary.hpPct : 0;
        if (tierSummary.alive) {
          liveAliveCount += 1;
          if (level >= 2) {
            fortifiedTowersAlive += 1;
          }
        }
      }

      return {
        tier: tierSummary.tier,
        shortLabel: TIER_SHORT_LABELS[tierSummary.tier],
        state,
        hpPct,
        level,
        rebuildWavesLeft,
        lostWave: tierSummary.lostWave,
      };
    });

    const towersTotal = tiers.length > 0 ? tiers.length : laneSummary.towersTotal;
    const towersAlive = tiers.length > 0 ? liveAliveCount : laneSummary.towersAlive;
    const liveLaneCounts = laneCounts[laneSummary.lane];

    return {
      lane: laneSummary.lane,
      label: LANE_LABELS[laneSummary.lane],
      defenderHeroName: laneSummary.defenderHeroName,
      status: laneSummary.status,
      towersAlive,
      towersTotal,
      towerDamageTaken: laneSummary.towerDamageTaken,
      beaconDamageTaken: laneSummary.beaconDamageTaken,
      enemyCount: liveLaneCounts.enemyCount,
      allyMinionCount: liveLaneCounts.allyMinionCount,
      hasBoss: liveLaneCounts.hasBoss,
      priorityEnemyCount: liveLaneCounts.priorityEnemyCount,
      tiers,
    };
  });

  const altar = altarView !== null ? buildAltarViewModel(altarView, view.wave, view.phase) : null;

  let totalDamageDealt = 0;
  let maxDmg = 0;
  let maxTaken = 0;
  let maxSupport = 0;
  for (let i = 0; i < report.heroes.length; i++) {
    const h = report.heroes[i];
    totalDamageDealt += h.damageDealt;
    if (h.damageDealt > maxDmg) maxDmg = h.damageDealt;
    if (h.damageTaken > maxTaken) maxTaken = h.damageTaken;
    const sup = h.healingDone + h.shieldGranted;
    if (sup > maxSupport) maxSupport = sup;
  }

  const heroes: LiveScoreboardHeroViewModel[] = report.heroes.map((h) => {
    const live = heroById.get(h.entityId) ?? null;
    const alive = live ? live.alive : true;
    const rawLiveMaxHp =
      live && typeof live.maxHp === 'number' && Number.isFinite(live.maxHp) && live.maxHp > 0
        ? live.maxHp
        : undefined;
    const rawLiveHp = live ? finiteNonNegative(live.hp, 0) : undefined;
    const maxHp = rawLiveMaxHp !== undefined ? Math.max(1, Math.ceil(rawLiveMaxHp)) : 1;
    const hp = live ? (live.alive ? Math.max(0, Math.ceil(rawLiveHp ?? 0)) : 0) : maxHp;
    const hpPct = live
      ? live.alive && (rawLiveHp ?? 0) > 0
        ? Math.max(
            1,
            Math.min(100, Math.round(((rawLiveHp ?? 0) / Math.max(1, rawLiveMaxHp ?? 1)) * 100)),
          )
        : 0
      : 100;
    const respawnSec =
      live && !live.alive
        ? Math.max(0, Math.ceil(finiteNonNegative(live.respawnTicks, 0) / SIM_TICK_RATE))
        : 0;
    const supportTotal = h.healingDone + h.shieldGranted;
    const hasContribution = h.damageDealt + h.damageTaken + supportTotal > 0;

    const heroLevel =
      live && typeof live.level === 'number' && Number.isFinite(live.level) ? live.level : h.level;
    const rawUltRank = live?.skillRanks?.R;
    const hasUltRank = typeof rawUltRank === 'number' && Number.isFinite(rawUltRank);
    const ultUnlocked = hasUltRank ? rawUltRank > 0 : heroLevel >= 6;
    const rawUltCdTicks = live?.skillCooldownTicks?.R;
    const ultCdTicks =
      typeof rawUltCdTicks === 'number' && Number.isFinite(rawUltCdTicks) && rawUltCdTicks > 0
        ? rawUltCdTicks
        : 0;
    let ultStatus: 'locked' | 'ready' | 'cd';
    let ultCdSec: number;
    if (!ultUnlocked) {
      ultStatus = 'locked';
      ultCdSec = 0;
    } else if (ultCdTicks > 0) {
      ultStatus = 'cd';
      ultCdSec = Math.max(1, Math.ceil(ultCdTicks / SIM_TICK_RATE));
    } else {
      ultStatus = 'ready';
      ultCdSec = 0;
    }

    const rawItems = live?.items ?? [];
    const hasEmberBlessing = heroHasItemPassive({ items: rawItems }, 'ember_blessing');
    const rawLiveAp =
      live &&
      typeof live.abilityPower === 'number' &&
      Number.isFinite(live.abilityPower) &&
      live.abilityPower >= 0
        ? live.abilityPower
        : undefined;
    const tooltipStats: LiveScoreboardItemTooltipHeroStats | undefined = live
      ? {
          ...(rawLiveMaxHp !== undefined ? { maxHp: rawLiveMaxHp } : {}),
          ...(rawLiveAp !== undefined ? { abilityPower: rawLiveAp } : {}),
          hasEmberBlessing,
        }
      : undefined;
    const items: LiveScoreboardItemSlot[] = [];
    for (let slotIdx = 0; slotIdx < MAX_ITEM_SLOTS; slotIdx++) {
      const itemId = rawItems[slotIdx];
      if (!itemId) {
        items.push({ empty: true });
        continue;
      }
      const def = getItemDefinition(itemId);
      items.push({
        empty: false,
        itemId,
        name: def?.name ?? itemId,
        tier: def?.tier ?? 1,
        category: def?.category ?? 'utility',
        accentColor: def?.accentColor ?? '#8ea8d8',
        cost: def?.cost ?? 0,
      });
    }

    return {
      entityId: h.entityId,
      heroId: h.heroId,
      name: live?.name || h.name,
      accentHex: live
        ? toHexColor(live.accentColor, getFallbackHeroAccentHex(h.heroId))
        : getFallbackHeroAccentHex(h.heroId),
      isPlayer: h.isPlayer,
      roleLaneLabel:
        report.mapId === 'twin_altar' && h.isPlayer ? '星坛游走' : LANE_LABELS[h.assignedLane],
      level: heroLevel,
      alive,
      hp,
      maxHp,
      hpPct,
      respawnSec,
      kills: h.kills,
      deaths: h.deaths,
      damageDealt: h.damageDealt,
      damageTaken: h.damageTaken,
      healingDone: h.healingDone,
      shieldGranted: h.shieldGranted,
      isMvp: Boolean(h.isMvp && hasContribution),
      damageSharePct:
        totalDamageDealt > 0 ? Math.round((h.damageDealt / totalDamageDealt) * 100) : 0,
      dmgBarPct: computeBarPct(h.damageDealt, maxDmg),
      takenBarPct: computeBarPct(h.damageTaken, maxTaken),
      supportBarPct: computeBarPct(supportTotal, maxSupport),
      attackDamage: Math.round(finiteNonNegative(live?.attackDamage, 0)),
      abilityPower: Math.round(finiteNonNegative(live?.abilityPower, 0)),
      armor: Math.round(
        live && typeof live.armor === 'number' && Number.isFinite(live.armor) ? live.armor : 0,
      ),
      magicResist: Math.round(
        live && typeof live.magicResist === 'number' && Number.isFinite(live.magicResist)
          ? live.magicResist
          : 0,
      ),
      ultStatus,
      ultCdSec,
      hasEmberBlessing,
      ...(tooltipStats ? { tooltipStats } : {}),
      items,
    };
  });

  const isLiveMatch = view.phase === 'prep' || view.phase === 'wave';
  const waveTimeline: LiveScoreboardWaveNode[] = (report.waveTimeline ?? []).map((n) => {
    const isCurrent = isLiveMatch && n.wave === view.wave;
    const currentPhase: 'prep' | 'wave' | null = isCurrent
      ? view.phase === 'prep'
        ? 'prep'
        : 'wave'
      : null;
    let tooltip: string;
    if (isCurrent && view.phase === 'prep') {
      tooltip = `第 ${n.wave} 波（备战中${n.isBossWave ? '·首领波' : ''}）`;
    } else if (isCurrent && view.phase === 'wave') {
      const liveParts: string[] = [
        `第 ${n.wave} 波（激战中${n.bossName ? `·${n.bossName}` : n.isBossWave ? '·首领波' : ''}）`,
      ];
      if (n.totalBeaconDamage > 0) {
        liveParts.push(`烽火受损 -${formatCompactStat(n.totalBeaconDamage)}`);
      }
      if (n.towersLost > 0) {
        liveParts.push(`失塔 ${n.towersLost} 座`);
      }
      if (n.beastSlain) {
        liveParts.push('斩夜幕巨兽');
      }
      if (n.totalTowerDamage > 0) {
        liveParts.push(`塔承伤 ${formatCompactStat(n.totalTowerDamage)}`);
      }
      tooltip = n.isPeakDanger ? `▲ 最险 · ${liveParts.join(' · ')}` : liveParts.join(' · ');
    } else if (!n.reached) {
      tooltip = `第 ${n.wave} 波 · 尚未开波${n.isBossWave ? '（首领波）' : ''}`;
    } else {
      tooltip = n.tooltip;
    }
    return {
      wave: n.wave,
      status: n.status,
      isCurrent,
      currentPhase,
      isBossWave: n.isBossWave,
      crownShattered: n.crownShattered,
      beastSlain: n.beastSlain,
      isPeakDanger: n.isPeakDanger,
      tooltip,
    };
  });

  return {
    header: {
      ...header,
      fortifiedTowersAlive,
    },
    activeDoctrines,
    beastStatus,
    lanes,
    altar,
    waveTimeline,
    heroes,
  };
}

const SCOREBOARD_CSS = `
.bl-scoreboard-backdrop {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 28;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 12px 16px;
  background: rgba(5, 9, 22, 0.36);
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  color: #f4ead2;
  user-select: none;
  box-sizing: border-box;
}
.bl-scoreboard-backdrop.is-open {
  display: flex;
}
.bl-scoreboard-backdrop *,
.bl-scoreboard-backdrop *::before,
.bl-scoreboard-backdrop *::after {
  box-sizing: border-box;
}
.bl-scoreboard-card {
  pointer-events: auto;
  width: 840px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 96px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 14px 7px;
  border-radius: 11px;
  border: 1.5px solid rgba(242, 184, 75, 0.6);
  background: linear-gradient(180deg, rgba(12, 18, 40, 0.96), rgba(8, 13, 30, 0.97));
  box-shadow: 0 18px 48px rgba(2, 5, 16, 0.82), inset 0 1px 0 rgba(255, 232, 174, 0.16);
}
.bl-sb-header {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(242, 184, 75, 0.26);
}
.bl-sb-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-sb-head-left {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1 1 auto;
  min-width: 0;
  flex-wrap: nowrap;
}
.bl-sb-title {
  flex: 0 0 auto;
  font-size: 14.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: #ffe39a;
  white-space: nowrap;
}
.bl-sb-pill {
  flex: 0 0 auto;
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.48);
  background: rgba(242, 184, 75, 0.14);
  color: #ffe094;
  white-space: nowrap;
}
.bl-sb-pill.is-wave {
  border-color: rgba(182, 114, 255, 0.62);
  background: rgba(124, 52, 206, 0.26);
  color: #e6c6ff;
}
.bl-sb-pill.is-victory {
  border-color: rgba(61, 224, 154, 0.65);
  background: rgba(20, 88, 66, 0.34);
  color: #8df8c8;
}
.bl-sb-pill.is-defeat {
  border-color: rgba(255, 59, 92, 0.72);
  background: rgba(96, 18, 38, 0.42);
  color: #ff9cb0;
}
.bl-sb-pill.is-hard {
  border-color: rgba(246, 174, 72, 0.72);
  background: rgba(132, 72, 18, 0.32);
  color: #ffd388;
}
.bl-sb-pill.is-easy {
  border-color: rgba(61, 224, 154, 0.56);
  background: rgba(18, 72, 58, 0.28);
  color: #8bf7c7;
}
.bl-sb-pill.is-pacing {
  border-color: rgba(255, 168, 92, 0.62);
  background: rgba(112, 46, 18, 0.36);
  color: #ffd59e;
  font-variant-numeric: tabular-nums;
}
.bl-sb-pill.is-pacing.is-cleanup {
  border-color: rgba(94, 226, 178, 0.58);
  background: rgba(18, 74, 58, 0.36);
  color: #9bf7d2;
}
.bl-sb-pill.is-pacing.is-hidden {
  display: none;
}
.bl-sb-pill.is-doctrine {
  flex: 0 1 175px;
  min-width: 0;
  border-color: rgba(99, 220, 242, 0.56);
  background: rgba(18, 62, 82, 0.34);
  color: #aef2ff;
  max-width: 175px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-sb-pill.is-doctrine.is-hidden {
  display: none;
}
.bl-sb-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #c5d7f7;
}
.bl-sb-kpi {
  padding: 3px 8px;
  border-radius: 5px;
  background: rgba(20, 30, 62, 0.76);
  border: 1px solid rgba(132, 158, 214, 0.22);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-sb-kpi.is-gold {
  color: #ffd56b;
  border-color: rgba(242, 184, 75, 0.34);
}
.bl-sb-kpi.is-danger {
  color: #ff8ea2;
  border-color: rgba(255, 59, 92, 0.68);
  background: rgba(74, 14, 32, 0.68);
}
.bl-sb-close-btn {
  appearance: none;
  flex-shrink: 0;
  cursor: pointer;
  border-radius: 6px;
  border: 1px solid rgba(242, 184, 75, 0.52);
  background: linear-gradient(180deg, rgba(35, 48, 86, 0.92), rgba(18, 26, 52, 0.94));
  color: #f6e4bc;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 9px;
  white-space: nowrap;
  transition: border-color 120ms ease, background 120ms ease;
}
.bl-sb-close-btn:hover {
  border-color: #ffe08a;
  background: linear-gradient(180deg, rgba(56, 72, 116, 0.96), rgba(28, 38, 72, 0.96));
}

.bl-sb-sec {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.bl-sb-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  color: #d8be84;
}
.bl-sb-sec-hint {
  font-size: 10.5px;
  font-weight: 600;
  color: #9bb2dc;
}
.bl-sb-lanes-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.bl-sb-lanes-grid.is-single {
  grid-template-columns: 1fr;
}
.bl-sb-lane-card,
.bl-sb-altar-card {
  appearance: none;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid rgba(132, 158, 214, 0.28);
  background: rgba(16, 25, 54, 0.84);
  color: #f0f5ff;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: border-color 120ms ease, transform 90ms ease, background 120ms ease;
}
.bl-sb-lane-card:hover,
.bl-sb-altar-card:hover {
  border-color: rgba(242, 184, 75, 0.78);
  transform: translateY(-1px);
}
.bl-sb-lane-card.is-strained {
  border-color: rgba(246, 196, 86, 0.58);
  background: linear-gradient(180deg, rgba(44, 34, 16, 0.62), rgba(16, 25, 54, 0.88));
}
.bl-sb-lane-card.is-breached {
  border-color: rgba(255, 59, 92, 0.78);
  background: linear-gradient(180deg, rgba(66, 14, 30, 0.72), rgba(18, 22, 46, 0.9));
}
.bl-sb-lane-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.bl-sb-lane-name-wrap {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}
.bl-sb-lane-name {
  font-size: 12px;
  font-weight: 800;
  color: #f7ebd0;
  white-space: nowrap;
}
.bl-sb-lane-def {
  font-size: 10.5px;
  color: #9fb7e2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bl-sb-lane-badge {
  font-size: 10px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid rgba(61, 224, 154, 0.48);
  background: rgba(20, 74, 58, 0.42);
  color: #8bf7c7;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bl-sb-lane-card.is-strained .bl-sb-lane-badge {
  border-color: rgba(246, 196, 86, 0.65);
  background: rgba(124, 82, 16, 0.36);
  color: #ffe190;
}
.bl-sb-lane-card.is-breached .bl-sb-lane-badge {
  border-color: rgba(255, 59, 92, 0.82);
  background: rgba(145, 20, 46, 0.44);
  color: #ff9eb0;
}
.bl-sb-tiers {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.bl-sb-tier {
  padding: 2px 4px 3px;
  border-radius: 4px;
  background: rgba(9, 14, 32, 0.8);
  border: 1px solid rgba(132, 158, 214, 0.2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bl-sb-tier.is-lv2 {
  border-color: rgba(242, 198, 102, 0.54);
  background: rgba(26, 28, 50, 0.84);
}
.bl-sb-tier.is-lv2 .bl-sb-tier-lbl {
  color: #ffe399;
  font-weight: 700;
}
.bl-sb-tier.is-lv3 {
  border-color: rgba(255, 232, 163, 0.76);
  background: rgba(38, 34, 54, 0.88);
}
.bl-sb-tier.is-lv3 .bl-sb-tier-lbl {
  color: #fff3c4;
  font-weight: 800;
}
.bl-sb-tier.is-rebuilding {
  border-color: rgba(110, 234, 255, 0.65);
  background: rgba(12, 36, 54, 0.78);
}
.bl-sb-tier.is-ruined {
  border-color: rgba(255, 59, 92, 0.56);
  background: rgba(54, 14, 28, 0.66);
}
.bl-sb-tier-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
  font-size: 9.5px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.bl-sb-tier-lbl {
  color: #9cb4e0;
  white-space: nowrap;
}
.bl-sb-tier-val {
  font-weight: 800;
  color: #8ff5c6;
  white-space: nowrap;
}
.bl-sb-tier.is-mid .bl-sb-tier-val {
  color: #ffe08a;
}
.bl-sb-tier.is-low .bl-sb-tier-val,
.bl-sb-tier.is-ruined .bl-sb-tier-val {
  color: #ff8ea2;
}
.bl-sb-tier.is-rebuilding .bl-sb-tier-val {
  color: #8cf2ff;
}
.bl-sb-tier-bar {
  height: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
}
.bl-sb-tier-fill {
  height: 100%;
  border-radius: 999px;
  background: #42e39c;
}
.bl-sb-tier.is-mid .bl-sb-tier-fill {
  background: #f4be55;
}
.bl-sb-tier.is-low .bl-sb-tier-fill,
.bl-sb-tier.is-ruined .bl-sb-tier-fill {
  background: #ff3b5c;
}
.bl-sb-tier.is-rebuilding .bl-sb-tier-fill {
  background: linear-gradient(90deg, #249fc4, #70eeff);
}
.bl-sb-lane-pressure {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 9.5px;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  min-height: 13px;
}
.bl-sb-lane-counts {
  font-weight: 700;
  color: #9cb5e2;
  white-space: nowrap;
}
.bl-sb-lane-counts.is-hot {
  color: #ffc58f;
}
.bl-sb-lane-threats {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}
.bl-sb-lane-threat-tag {
  font-size: 9px;
  font-weight: 800;
  padding: 0 4px;
  border-radius: 999px;
  white-space: nowrap;
  line-height: 1.35;
}
.bl-sb-lane-threat-tag.is-boss {
  border: 1px solid rgba(224, 134, 255, 0.78);
  background: rgba(114, 30, 166, 0.46);
  color: #f5ccff;
}
.bl-sb-lane-threat-tag.is-priority {
  border: 1px solid rgba(255, 132, 92, 0.68);
  background: rgba(128, 36, 22, 0.44);
  color: #ffc3a8;
}
.bl-sb-lane-threat-tag.is-hidden {
  display: none;
}
.bl-sb-lane-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  color: #a6bce4;
  font-variant-numeric: tabular-nums;
}
.bl-sb-lane-beacon.is-hit {
  color: #ff6e89;
  font-weight: 800;
}

/* Central Astral Altar Card (Map 2) */
.bl-sb-altar-card {
  border-color: rgba(242, 184, 75, 0.56);
  background: linear-gradient(180deg, rgba(24, 34, 68, 0.9), rgba(14, 20, 44, 0.92));
}
.bl-sb-altar-card.is-ally {
  border-color: rgba(61, 224, 154, 0.76);
  background: linear-gradient(180deg, rgba(14, 52, 48, 0.88), rgba(14, 28, 44, 0.92));
}
.bl-sb-altar-card.is-enemy {
  border-color: rgba(255, 59, 92, 0.84);
  background: linear-gradient(180deg, rgba(64, 14, 32, 0.9), rgba(24, 16, 36, 0.94));
}
.bl-sb-altar-card.is-contested {
  border-color: rgba(246, 200, 92, 0.86);
  background: linear-gradient(180deg, rgba(58, 42, 16, 0.88), rgba(22, 24, 48, 0.92));
}
.bl-sb-altar-badge {
  font-size: 10px;
  font-weight: 800;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid rgba(242, 184, 75, 0.5);
  background: rgba(242, 184, 75, 0.16);
  color: #ffe094;
  white-space: nowrap;
}
.bl-sb-altar-card.is-ally .bl-sb-altar-badge {
  border-color: rgba(61, 224, 154, 0.72);
  background: rgba(20, 86, 66, 0.44);
  color: #8bf7c7;
}
.bl-sb-altar-card.is-enemy .bl-sb-altar-badge {
  border-color: rgba(255, 59, 92, 0.85);
  background: rgba(140, 18, 42, 0.46);
  color: #ff9eb0;
}
.bl-sb-altar-meter-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bl-sb-altar-inside {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  color: #c2d4f4;
  font-variant-numeric: tabular-nums;
}
.bl-sb-altar-track {
  position: relative;
  height: 7px;
  border-radius: 999px;
  background: rgba(7, 11, 26, 0.9);
  border: 1px solid rgba(132, 158, 214, 0.26);
  overflow: hidden;
}
.bl-sb-altar-midline {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: rgba(255, 240, 200, 0.35);
}
.bl-sb-altar-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 999px;
}
.bl-sb-altar-fill.is-ally {
  left: 50%;
  background: linear-gradient(90deg, #27b885, #56f0b2);
}
.bl-sb-altar-fill.is-enemy {
  right: 50%;
  background: linear-gradient(270deg, #d8294a, #ff3b5c);
}

/* Optional Woodland Beast status strip */
.bl-sb-beast-bar {
  appearance: none;
  font-family: inherit;
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid rgba(98, 230, 197, 0.65);
  background: linear-gradient(90deg, rgba(12, 46, 54, 0.88), rgba(14, 30, 52, 0.9));
  color: #a6fae4;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  transition: border-color 120ms ease, filter 120ms ease;
}
.bl-sb-beast-bar:not(.is-buff):hover {
  border-color: #c2ffef;
  filter: brightness(1.08);
}
.bl-sb-beast-bar.is-visible {
  display: flex;
}
.bl-sb-beast-bar.is-buff {
  cursor: default;
  border-color: rgba(242, 206, 98, 0.78);
  background: linear-gradient(90deg, rgba(16, 54, 48, 0.9), rgba(50, 40, 16, 0.9));
  color: #ffe99e;
}
.bl-sb-beast-detail {
  font-size: 10.5px;
  font-weight: 600;
  color: #d7f5ec;
  font-variant-numeric: tabular-nums;
}
.bl-sb-beast-bar.is-buff .bl-sb-beast-detail {
  color: #ffe49c;
}

/* Compact In-Match 20-Wave Progress Strip */
.bl-sb-timeline {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 8px 6px;
  border-radius: 7px;
  border: 1px solid rgba(132, 158, 214, 0.24);
  background: rgba(14, 21, 46, 0.84);
}
.bl-sb-timeline.is-hidden {
  display: none;
}
.bl-sb-timeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 15px;
}
.bl-sb-timeline-title {
  font-size: 10.5px;
  font-weight: 800;
  color: #d6e4ff;
  letter-spacing: 0.03em;
  white-space: nowrap;
  flex-shrink: 0;
}
.bl-sb-timeline-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.bl-sb-timeline-peak {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  height: 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 84, 114, 0.72);
  background: rgba(132, 20, 44, 0.65);
  color: #ffb8c6;
  font-size: 9.5px;
  font-weight: 800;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.bl-sb-timeline-peak.is-amber {
  border-color: rgba(242, 184, 75, 0.72);
  background: rgba(96, 66, 16, 0.65);
  color: #ffe59e;
}
.bl-sb-timeline-peak.is-hidden {
  display: none;
}
.bl-sb-timeline-legend {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  color: #9cb4e0;
  white-space: nowrap;
}
.bl-sb-timeline-legend.is-hidden {
  display: none;
}
.bl-sb-tl-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.bl-sb-tl-dot {
  width: 6px;
  height: 6px;
  border-radius: 2px;
  display: inline-block;
}
.bl-sb-tl-dot.is-clean {
  background: #3de09a;
}
.bl-sb-tl-dot.is-tower-loss {
  background: #f2b84b;
}
.bl-sb-tl-dot.is-beacon-hit {
  background: #ff4b6e;
}
.bl-sb-tl-dot.is-current {
  background: #7cd8ff;
}
.bl-sb-tl-mark {
  font-size: 9.5px;
  line-height: 1;
}
.bl-sb-tl-mark.is-boss {
  color: #e4b4ff;
}
.bl-sb-tl-mark.is-beast {
  color: #62e6c5;
}
.bl-sb-timeline-readout {
  display: none;
  font-size: 10.5px;
  font-weight: 700;
  color: #ffe7a8;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.bl-sb-timeline-readout.is-visible {
  display: block;
}
.bl-sb-timeline-grid {
  display: grid;
  grid-template-columns: repeat(20, minmax(0, 1fr));
  gap: 3px;
}
.bl-sb-wave-pip {
  position: relative;
  appearance: none;
  cursor: default;
  height: 20px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid rgba(110, 132, 184, 0.24);
  background: rgba(20, 28, 54, 0.6);
  color: #6c80ab;
  font-family: inherit;
  font-size: 9.5px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  transition: transform 110ms ease, border-color 110ms ease, box-shadow 110ms ease;
}
.bl-sb-wave-pip:hover,
.bl-sb-wave-pip:focus-visible {
  transform: translateY(-1px);
  outline: none;
  border-color: #ffe394;
  box-shadow: 0 0 0 1px rgba(255, 227, 148, 0.45);
  z-index: 1;
}
.bl-sb-wave-pip.is-clean {
  background: rgba(20, 68, 56, 0.66);
  border-color: rgba(61, 224, 154, 0.52);
  color: #a6f8d4;
}
.bl-sb-wave-pip.is-tower_loss {
  background: rgba(84, 58, 16, 0.72);
  border-color: rgba(242, 184, 75, 0.72);
  color: #ffe5a3;
}
.bl-sb-wave-pip.is-beacon_hit {
  background: rgba(110, 22, 44, 0.76);
  border-color: rgba(255, 84, 114, 0.78);
  color: #ffc4d0;
}
.bl-sb-wave-pip.is-fatal {
  background: rgba(164, 22, 50, 0.92);
  border-color: #ff3b5c;
  color: #fff2f5;
  box-shadow: 0 0 0 1px rgba(255, 59, 92, 0.5);
}
.bl-sb-wave-pip.is-current-prep {
  background: rgba(20, 56, 92, 0.84);
  border-color: #7cd8ff;
  color: #e6f8ff;
  box-shadow: 0 0 0 1px rgba(124, 216, 255, 0.42);
}
.bl-sb-wave-pip.is-current-wave {
  border-color: #ffe28a;
  box-shadow: 0 0 0 1.5px rgba(242, 184, 75, 0.58);
  color: #fff6dc;
}
.bl-sb-wave-pip.is-boss {
  border-top-width: 2px;
  border-top-color: #d896ff;
}
.bl-sb-wave-pip.is-boss.is-crown {
  border-top-color: #ffe28a;
}
.bl-sb-wave-pip.is-beast {
  border-bottom-width: 2px;
  border-bottom-color: #62e6c5;
}
.bl-sb-wave-pip-mark {
  position: absolute;
  top: 1px;
  right: 2px;
  font-size: 6.5px;
  line-height: 1;
  pointer-events: none;
}
.bl-sb-wave-pip-mark.is-hidden {
  display: none;
}
.bl-sb-wave-pip-mark.is-boss {
  color: #e9c2ff;
}
.bl-sb-wave-pip.is-crown .bl-sb-wave-pip-mark.is-boss {
  color: #ffe58f;
}
.bl-sb-wave-pip-mark.is-beast {
  top: auto;
  bottom: 1px;
  color: #7bf0d3;
}
.bl-sb-wave-pip.is-peak-danger {
  box-shadow: 0 0 0 1.5px rgba(242, 184, 75, 0.88), 0 0 7px rgba(242, 184, 75, 0.3);
  z-index: 1;
}
.bl-sb-wave-pip.is-peak-danger.is-beacon_hit,
.bl-sb-wave-pip.is-peak-danger.is-fatal {
  box-shadow: 0 0 0 1.5px rgba(255, 75, 108, 0.92), 0 0 8px rgba(255, 59, 92, 0.42);
}
.bl-sb-wave-pip-mark.is-peak {
  left: 2px;
  right: auto;
  top: 1px;
  font-size: 6px;
  color: #ffe08a;
}
.bl-sb-wave-pip.is-beacon_hit .bl-sb-wave-pip-mark.is-peak,
.bl-sb-wave-pip.is-fatal .bl-sb-wave-pip-mark.is-peak {
  color: #ff859d;
}

/* Heroes Section */
.bl-sb-legend {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 10.5px;
  font-weight: 600;
  color: #a8bee6;
}
.bl-sb-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.bl-sb-swatch {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
}
.bl-sb-swatch.is-dmg { background: #f6c453; }
.bl-sb-swatch.is-taken { background: #64b8ff; }
.bl-sb-swatch.is-heal { background: #4be6a1; }

.bl-sb-heroes-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bl-sb-hero-row {
  padding: 4px 10px;
  border-radius: 7px;
  background: rgba(17, 26, 56, 0.84);
  border: 1px solid rgba(132, 158, 214, 0.24);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.bl-sb-hero-row.is-mvp {
  border-color: rgba(246, 200, 92, 0.62);
  background: linear-gradient(90deg, rgba(58, 44, 18, 0.42), rgba(17, 26, 56, 0.88));
}
.bl-sb-hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bl-sb-hero-ident {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.bl-sb-hero-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: 0 0 8px;
}
.bl-sb-hero-name {
  font-size: 12.5px;
  font-weight: 800;
  color: #f3f7ff;
  white-space: nowrap;
}
.bl-sb-hero-ult {
  font-size: 9.5px;
  font-weight: 800;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid rgba(132, 150, 186, 0.3);
  background: rgba(24, 32, 56, 0.72);
  color: #8294b8;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}
.bl-sb-hero-ult.is-ready {
  border-color: rgba(246, 206, 94, 0.82);
  background: linear-gradient(90deg, rgba(168, 122, 26, 0.36), rgba(22, 102, 78, 0.44));
  color: #b7ffda;
  box-shadow: 0 0 6px rgba(96, 232, 174, 0.22);
}
.bl-sb-hero-ult.is-cd {
  border-color: rgba(146, 166, 206, 0.46);
  background: rgba(34, 44, 72, 0.78);
  color: #bac9e6;
}
.bl-sb-hero-ult.is-locked {
  border-color: rgba(102, 118, 152, 0.28);
  background: rgba(16, 22, 42, 0.68);
  color: #6f80a3;
}
.bl-sb-hero-tag {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(114, 146, 214, 0.16);
  border: 1px solid rgba(132, 158, 214, 0.3);
  color: #b8ccf0;
  white-space: nowrap;
}
.bl-sb-hero-tag.is-player {
  background: rgba(94, 212, 232, 0.16);
  border-color: rgba(94, 212, 232, 0.48);
  color: #8eeeff;
}
.bl-sb-hero-tag.is-roam {
  background: rgba(242, 184, 75, 0.16);
  border-color: rgba(242, 184, 75, 0.52);
  color: #ffe094;
}
.bl-sb-hero-tag.is-mvp {
  background: rgba(246, 200, 92, 0.24);
  border-color: rgba(246, 200, 92, 0.72);
  color: #ffe394;
}
.bl-sb-hero-tag.is-hidden {
  display: none;
}
.bl-sb-hero-vital {
  font-size: 10.5px;
  font-weight: 700;
  color: #7df2bd;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-sb-hero-vital.is-low {
  color: #ff6e89;
}
.bl-sb-hero-vital.is-dead {
  color: #ffd37a;
}
.bl-sb-hero-right {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bl-sb-hero-kd {
  font-weight: 800;
  color: #e4eeff;
}
.bl-sb-hero-stats {
  color: #a6bee6;
  font-weight: 600;
}

.bl-sb-hero-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.bl-sb-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bl-sb-metric-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}
.bl-sb-metric-lbl {
  color: #9bb2dc;
}
.bl-sb-metric-val {
  font-weight: 800;
  color: #eef4ff;
  white-space: nowrap;
}
.bl-sb-metric-bar {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}
.bl-sb-metric-fill {
  height: 100%;
  border-radius: 999px;
}
.bl-sb-metric-fill.is-dmg { background: linear-gradient(90deg, #d89b32, #ffd976); }
.bl-sb-metric-fill.is-taken { background: linear-gradient(90deg, #3c86d8, #7ad0ff); }
.bl-sb-metric-fill.is-heal { background: linear-gradient(90deg, #2cb67d, #74f5be); }

.bl-sb-items-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 5px;
}
.bl-sb-item-slot {
  height: 24px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px dashed rgba(132, 158, 214, 0.24);
  background: rgba(9, 14, 30, 0.56);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
  font-size: 10.5px;
  color: #697fa9;
}
.bl-sb-item-slot.is-filled {
  border-style: solid;
  border-width: 1px 1px 1px 3px;
  background: rgba(22, 33, 66, 0.88);
  color: #f3e8cf;
  font-weight: 700;
}
.bl-sb-item-slot.is-t2 {
  background: linear-gradient(90deg, rgba(48, 38, 20, 0.72), rgba(22, 33, 66, 0.92));
  color: #ffefc4;
}
.bl-sb-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bl-sb-item-tier {
  flex: 0 0 auto;
  font-size: 9px;
  font-weight: 800;
  color: #f5c65b;
}

.bl-sb-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 5px;
  border-top: 1px solid rgba(132, 158, 214, 0.2);
  font-size: 10.5px;
  color: #96aed8;
}
.bl-sb-footer-key {
  font-weight: 700;
  color: #d9c28a;
  white-space: nowrap;
}
`;

interface TierDomRefs {
  rootEl: HTMLDivElement;
  lblEl: HTMLSpanElement;
  valEl: HTMLSpanElement;
  fillEl: HTMLDivElement;
}

interface LaneCardDomRefs {
  buttonEl: HTMLButtonElement;
  nameEl: HTMLSpanElement;
  defEl: HTMLSpanElement;
  badgeEl: HTMLSpanElement;
  tiersWrapEl: HTMLDivElement;
  tierRefs: TierDomRefs[];
  pressureCountsEl: HTMLSpanElement;
  bossTagEl: HTMLSpanElement;
  priorityTagEl: HTMLSpanElement;
  towerDmgEl: HTMLSpanElement;
  beaconDmgEl: HTMLSpanElement;
}

interface AltarCardDomRefs {
  buttonEl: HTMLButtonElement;
  badgeEl: HTMLSpanElement;
  insideEl: HTMLSpanElement;
  pctEl: HTMLSpanElement;
  fillEl: HTMLDivElement;
  capturesEl: HTMLSpanElement;
}

interface ItemSlotDomRefs {
  slotEl: HTMLDivElement;
  nameEl: HTMLSpanElement;
  tierEl: HTMLSpanElement;
}

interface HeroRowDomRefs {
  rowEl: HTMLDivElement;
  dotEl: HTMLSpanElement;
  nameEl: HTMLSpanElement;
  ultTagEl: HTMLSpanElement;
  roleTagEl: HTMLSpanElement;
  laneTagEl: HTMLSpanElement;
  mvpTagEl: HTMLSpanElement;
  vitalEl: HTMLSpanElement;
  kdEl: HTMLSpanElement;
  statsEl: HTMLSpanElement;
  dmgValEl: HTMLSpanElement;
  dmgFillEl: HTMLDivElement;
  takenValEl: HTMLSpanElement;
  takenFillEl: HTMLDivElement;
  supLblEl: HTMLSpanElement;
  supValEl: HTMLSpanElement;
  supFillEl: HTMLDivElement;
  itemSlots: ItemSlotDomRefs[];
}

interface TimelinePipDomRefs {
  buttonEl: HTMLButtonElement;
  numEl: HTMLSpanElement;
  peakMarkEl: HTMLSpanElement;
  bossMarkEl: HTMLSpanElement;
  beastMarkEl: HTMLSpanElement;
}

/**
 * Non-blocking In-Match Live Tactical Scoreboard ("烽火与星图" original visual style).
 * Toggled with Tab (zero pause, WASD remains active) to inspect live lane tower health/rebuild,
 * Twin-Altar control, woodland beast buff, three-hero combat breakdown, and 6-slot item builds.
 */
export class LiveScoreboardOverlay {
  private readonly callbacks: LiveScoreboardCallbacks;
  private readonly backdrop: HTMLDivElement;
  private readonly card: HTMLDivElement;
  private readonly mapDiffPillEl: HTMLSpanElement;
  private readonly phasePillEl: HTMLSpanElement;
  private readonly pacingPillEl: HTMLSpanElement;
  private readonly doctrinesPillEl: HTMLSpanElement;
  private readonly beaconKpiEl: HTMLSpanElement;
  private readonly goldKpiEl: HTMLSpanElement;
  private readonly killsKpiEl: HTMLSpanElement;
  private readonly objKpiEl: HTMLSpanElement;
  private readonly lanesGridEl: HTMLDivElement;
  private readonly beastBarEl: HTMLButtonElement;
  private readonly beastLabelEl: HTMLSpanElement;
  private readonly beastDetailEl: HTMLSpanElement;
  private readonly timelineWrapEl: HTMLDivElement;
  private readonly timelineTitleEl: HTMLSpanElement;
  private readonly timelinePeakEl: HTMLSpanElement;
  private readonly timelineLegendEl: HTMLDivElement;
  private readonly timelineReadoutEl: HTMLSpanElement;
  private readonly timelineGridEl: HTMLDivElement;
  private readonly heroesListEl: HTMLDivElement;
  private readonly cleanupListeners: Array<() => void> = [];
  private readonly defenseCleanupListeners: Array<() => void> = [];

  private readonly laneCardRefs = new Map<LaneId, LaneCardDomRefs>();
  private altarCardRef: AltarCardDomRefs | null = null;
  private readonly timelinePipRefs: TimelinePipDomRefs[] = [];
  private readonly heroRowRefs = new Map<EntityId, HeroRowDomRefs>();
  private hoveredTimelineWave: number | null = null;

  private open = false;
  private destroyed = false;
  private forceRefresh = false;
  private lastRefreshTick = -1;
  private lastRefreshPhase: GamePhase | null = null;
  private lastRefreshWave = -1;
  private lastRefreshGold = -1;
  private lastRenderKey = '';
  private lastDefenseStructureKey = '';
  private lastHeroStructureKey = '';
  private currentAltarPos: Vec2 | null = null;
  private currentBeastFocusPos: Vec2 | null = null;
  private matchMutator: BattlefieldMutatorId = DEFAULT_MUTATOR;

  constructor(callbacks: LiveScoreboardCallbacks = {}, options: LiveScoreboardOptions = {}) {
    this.callbacks = callbacks;
    this.ensureStylesInjected();

    const host = options.container ?? document.getElementById('app') ?? document.body;
    if (
      host !== document.body &&
      typeof window !== 'undefined' &&
      typeof window.getComputedStyle === 'function'
    ) {
      const computedPos = window.getComputedStyle(host).position;
      if (computedPos === 'static') {
        host.style.position = 'relative';
      }
    }

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'bl-scoreboard-backdrop';
    this.backdrop.dataset.testid = 'live-scoreboard-backdrop';
    this.backdrop.setAttribute('role', 'region');
    this.backdrop.setAttribute('aria-label', '实时战况总览');

    this.card = document.createElement('div');
    this.card.className = 'bl-scoreboard-card';
    this.card.dataset.testid = 'live-scoreboard-card';
    this.swallowCardPointerEvents(this.card);

    // --- Header Bar ---
    const headerEl = document.createElement('header');
    headerEl.className = 'bl-sb-header';

    const headRow = document.createElement('div');
    headRow.className = 'bl-sb-head-row';

    const headLeft = document.createElement('div');
    headLeft.className = 'bl-sb-head-left';
    const titleEl = document.createElement('span');
    titleEl.className = 'bl-sb-title';
    titleEl.textContent = '实时战况总览';
    this.mapDiffPillEl = document.createElement('span');
    this.mapDiffPillEl.className = 'bl-sb-pill';
    this.mapDiffPillEl.textContent = '烽垣三路 · 普通难度';
    this.phasePillEl = document.createElement('span');
    this.phasePillEl.className = 'bl-sb-pill';
    this.phasePillEl.textContent = '第 1/20 波 · 备战 · 00:00';
    this.pacingPillEl = document.createElement('span');
    this.pacingPillEl.className = 'bl-sb-pill is-pacing is-hidden';
    this.pacingPillEl.dataset.testid = 'live-scoreboard-pacing';
    this.doctrinesPillEl = document.createElement('span');
    this.doctrinesPillEl.className = 'bl-sb-pill is-doctrine is-hidden';
    this.doctrinesPillEl.dataset.testid = 'live-scoreboard-doctrines';
    headLeft.append(titleEl, this.mapDiffPillEl, this.phasePillEl, this.pacingPillEl, this.doctrinesPillEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'bl-sb-close-btn';
    closeBtn.dataset.testid = 'live-scoreboard-close';
    closeBtn.textContent = '关闭 Tab';
    this.bindListener(closeBtn, 'click', () => {
      closeBtn.blur();
      this.setOpen(false);
    });
    headRow.append(headLeft, closeBtn);

    const kpisEl = document.createElement('div');
    kpisEl.className = 'bl-sb-kpis';
    this.beaconKpiEl = document.createElement('span');
    this.beaconKpiEl.className = 'bl-sb-kpi';
    this.goldKpiEl = document.createElement('span');
    this.goldKpiEl.className = 'bl-sb-kpi is-gold';
    this.killsKpiEl = document.createElement('span');
    this.killsKpiEl.className = 'bl-sb-kpi';
    this.objKpiEl = document.createElement('span');
    this.objKpiEl.className = 'bl-sb-kpi';
    kpisEl.append(this.beaconKpiEl, this.goldKpiEl, this.killsKpiEl, this.objKpiEl);

    headerEl.append(headRow, kpisEl);

    // --- Defense & Objectives Section ---
    const defenseSec = document.createElement('section');
    defenseSec.className = 'bl-sb-sec';
    const defenseHead = document.createElement('div');
    defenseHead.className = 'bl-sb-sec-head';
    const defenseTitle = document.createElement('span');
    defenseTitle.textContent = '防线与据点实况';
    const defenseHint = document.createElement('span');
    defenseHint.className = 'bl-sb-sec-hint';
    defenseHint.textContent = '点击分路或星坛可切镜速览';
    defenseHead.append(defenseTitle, defenseHint);

    this.lanesGridEl = document.createElement('div');
    this.lanesGridEl.className = 'bl-sb-lanes-grid';

    this.beastBarEl = document.createElement('button');
    this.beastBarEl.type = 'button';
    this.beastBarEl.className = 'bl-sb-beast-bar';
    this.beastBarEl.dataset.testid = 'live-scoreboard-beast';
    this.beastLabelEl = document.createElement('span');
    this.beastDetailEl = document.createElement('span');
    this.beastDetailEl.className = 'bl-sb-beast-detail';
    this.beastBarEl.append(this.beastLabelEl, this.beastDetailEl);
    this.bindListener(this.beastBarEl, 'click', () => {
      this.beastBarEl.blur();
      if (this.currentBeastFocusPos) {
        this.callbacks.onFocusPoint?.({
          x: this.currentBeastFocusPos.x,
          y: this.currentBeastFocusPos.y,
        });
      }
    });

    this.timelineWrapEl = document.createElement('div');
    this.timelineWrapEl.className = 'bl-sb-timeline is-hidden';
    this.timelineWrapEl.dataset.testid = 'live-scoreboard-timeline';

    const timelineHead = document.createElement('div');
    timelineHead.className = 'bl-sb-timeline-head';
    const timelineTitleWrap = document.createElement('div');
    timelineTitleWrap.className = 'bl-sb-timeline-title-wrap';
    this.timelineTitleEl = document.createElement('span');
    this.timelineTitleEl.className = 'bl-sb-timeline-title';
    this.timelineTitleEl.textContent = '20 波战况时间轴';
    this.timelinePeakEl = document.createElement('span');
    this.timelinePeakEl.className = 'bl-sb-timeline-peak is-hidden';
    this.timelinePeakEl.dataset.testid = 'live-scoreboard-timeline-peak';
    timelineTitleWrap.append(this.timelineTitleEl, this.timelinePeakEl);

    this.timelineLegendEl = document.createElement('div');
    this.timelineLegendEl.className = 'bl-sb-timeline-legend';
    for (const [cls, txt] of [
      ['is-clean', '稳守'],
      ['is-tower-loss', '失塔'],
      ['is-beacon-hit', '伤烽火'],
      ['is-current', '当前波'],
    ] as const) {
      const item = document.createElement('span');
      item.className = 'bl-sb-tl-legend-item';
      const dot = document.createElement('span');
      dot.className = `bl-sb-tl-dot ${cls}`;
      item.append(dot, document.createTextNode(txt));
      this.timelineLegendEl.append(item);
    }
    for (const [cls, sym, txt] of [
      ['is-boss', '★', '首领'],
      ['is-beast', '◆', '巨兽'],
    ] as const) {
      const item = document.createElement('span');
      item.className = 'bl-sb-tl-legend-item';
      const mk = document.createElement('span');
      mk.className = `bl-sb-tl-mark ${cls}`;
      mk.textContent = sym;
      item.append(mk, document.createTextNode(txt));
      this.timelineLegendEl.append(item);
    }

    this.timelineReadoutEl = document.createElement('span');
    this.timelineReadoutEl.className = 'bl-sb-timeline-readout';
    this.timelineReadoutEl.dataset.testid = 'live-scoreboard-timeline-readout';
    timelineHead.append(timelineTitleWrap, this.timelineLegendEl, this.timelineReadoutEl);

    this.timelineGridEl = document.createElement('div');
    this.timelineGridEl.className = 'bl-sb-timeline-grid';
    this.timelineGridEl.dataset.testid = 'live-scoreboard-timeline-grid';

    const showTimelineReadout = (ev: Event) => {
      let cur = ev.target as HTMLElement | null;
      let pip: HTMLElement | null =
        typeof cur?.closest === 'function'
          ? (cur.closest('[data-testid="live-scoreboard-wave-pip"]') as HTMLElement | null)
          : null;
      while (!pip && cur && cur !== this.timelineGridEl) {
        if (cur.dataset?.testid === 'live-scoreboard-wave-pip') {
          pip = cur;
          break;
        }
        cur = cur.parentElement;
      }
      const tip = pip?.dataset?.tooltip;
      const waveNum = pip?.dataset?.wave ? Number(pip.dataset.wave) : NaN;
      if (tip) {
        this.hoveredTimelineWave = Number.isFinite(waveNum) ? waveNum : null;
        this.timelineReadoutEl.textContent = tip;
        this.timelineReadoutEl.classList.add('is-visible');
        this.timelineLegendEl.classList.add('is-hidden');
      }
    };
    const clearTimelineReadout = () => {
      this.clearTimelineReadout();
    };
    this.bindListener(this.timelineGridEl, 'mouseover', showTimelineReadout);
    this.bindListener(this.timelineGridEl, 'focusin', showTimelineReadout);
    this.bindListener(this.timelineGridEl, 'mouseleave', clearTimelineReadout);
    this.bindListener(this.timelineGridEl, 'focusout', clearTimelineReadout);

    this.timelineWrapEl.append(timelineHead, this.timelineGridEl);
    defenseSec.append(defenseHead, this.lanesGridEl, this.beastBarEl, this.timelineWrapEl);

    // --- Three Heroes Live Stats & 6-Slot Builds ---
    const heroesSec = document.createElement('section');
    heroesSec.className = 'bl-sb-sec';
    const heroesHead = document.createElement('div');
    heroesHead.className = 'bl-sb-sec-head';
    const heroesTitle = document.createElement('span');
    heroesTitle.textContent = '英雄实时战绩与六格出装';
    const legendEl = document.createElement('div');
    legendEl.className = 'bl-sb-legend';
    for (const [cls, txt] of [
      ['is-dmg', '输出'],
      ['is-taken', '承伤'],
      ['is-heal', '治·盾'],
    ] as const) {
      const item = document.createElement('span');
      item.className = 'bl-sb-legend-item';
      const sw = document.createElement('span');
      sw.className = `bl-sb-swatch ${cls}`;
      const lbl = document.createElement('span');
      lbl.textContent = txt;
      item.append(sw, lbl);
      legendEl.append(item);
    }
    heroesHead.append(heroesTitle, legendEl);

    this.heroesListEl = document.createElement('div');
    this.heroesListEl.className = 'bl-sb-heroes-list';
    heroesSec.append(heroesHead, this.heroesListEl);

    // --- Footer Hint Bar ---
    const footerEl = document.createElement('footer');
    footerEl.className = 'bl-sb-footer';
    const footLeft = document.createElement('span');
    footLeft.textContent = '不暂停战场 · WASD 仍可走位 · 点击分路或古坛可速览战线';
    const footRight = document.createElement('span');
    footRight.className = 'bl-sb-footer-key';
    footRight.textContent = 'Tab / Esc 关闭';
    footerEl.append(footLeft, footRight);

    this.card.append(headerEl, defenseSec, heroesSec, footerEl);
    this.backdrop.append(this.card);
    host.append(this.backdrop);
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    if (this.destroyed || this.open === open) {
      return;
    }
    this.open = open;
    this.backdrop.classList.toggle('is-open', open);
    if (open) {
      this.forceRefresh = true;
    } else {
      this.clearTimelineReadout();
    }
    this.callbacks.onOpenChange?.(open);
  }

  toggle(
    view: SimWorldView,
    report: MatchSummaryReport,
    altarView: AstralAltarView | null,
  ): boolean {
    if (this.destroyed) {
      return false;
    }
    if (this.open) {
      this.setOpen(false);
      return false;
    }
    this.setOpen(true);
    this.update(view, report, altarView);
    return true;
  }

  needsRefresh(view: SimWorldView): boolean {
    if (this.destroyed || !this.open) {
      return false;
    }
    if (
      this.forceRefresh ||
      this.lastRefreshTick < 0 ||
      this.lastRefreshPhase !== view.phase ||
      this.lastRefreshWave !== view.wave
    ) {
      return true;
    }
    const curGold = Math.max(0, Math.floor(view.economy.gold));
    if (
      (view.phase === 'prep' && curGold !== this.lastRefreshGold) ||
      curGold < this.lastRefreshGold
    ) {
      return true;
    }
    return (
      view.tick < this.lastRefreshTick ||
      view.tick - this.lastRefreshTick >= LIVE_SCOREBOARD_REFRESH_TICKS
    );
  }

  setMatchMutator(mutator: BattlefieldMutatorId): void {
    if (this.destroyed || this.matchMutator === mutator) {
      return;
    }
    this.matchMutator = mutator;
    this.lastRenderKey = '';
    this.forceRefresh = true;
  }

  update(
    view: SimWorldView,
    report: MatchSummaryReport,
    altarView: AstralAltarView | null,
  ): void {
    if (this.destroyed || !this.open) {
      return;
    }
    this.forceRefresh = false;
    this.lastRefreshTick = view.tick;
    this.lastRefreshPhase = view.phase;
    this.lastRefreshWave = view.wave;
    this.lastRefreshGold = Math.max(0, Math.floor(view.economy.gold));

    const vm = buildLiveScoreboardViewModel(view, report, altarView, this.matchMutator);
    this.currentBeastFocusPos = vm.beastStatus?.focusPos
      ? { x: vm.beastStatus.focusPos.x, y: vm.beastStatus.focusPos.y }
      : null;
    this.currentAltarPos = vm.altar ? { x: vm.altar.pos.x, y: vm.altar.pos.y } : null;

    const renderKey = this.computeRenderKey(vm);
    if (renderKey === this.lastRenderKey) {
      return;
    }
    this.lastRenderKey = renderKey;
    this.render(vm);
  }

  reset(): void {
    if (this.destroyed) {
      return;
    }
    this.forceRefresh = false;
    this.lastRefreshTick = -1;
    this.lastRefreshPhase = null;
    this.lastRefreshWave = -1;
    this.lastRefreshGold = -1;
    this.lastRenderKey = '';
    this.lastDefenseStructureKey = '';
    this.lastHeroStructureKey = '';
    this.currentAltarPos = null;
    this.currentBeastFocusPos = null;
    this.matchMutator = DEFAULT_MUTATOR;
    this.clearDefenseListeners();
    this.laneCardRefs.clear();
    this.altarCardRef = null;
    this.timelinePipRefs.length = 0;
    this.heroRowRefs.clear();
    this.pacingPillEl.textContent = '';
    this.pacingPillEl.title = '';
    this.pacingPillEl.classList.add('is-hidden');
    this.pacingPillEl.classList.remove('is-cleanup');
    this.doctrinesPillEl.textContent = '';
    this.doctrinesPillEl.title = '';
    this.doctrinesPillEl.classList.add('is-hidden');
    this.lanesGridEl.textContent = '';
    this.timelineGridEl.textContent = '';
    this.timelineWrapEl.classList.add('is-hidden');
    this.timelinePeakEl.textContent = '';
    this.timelinePeakEl.className = 'bl-sb-timeline-peak is-hidden';
    this.clearTimelineReadout();
    this.heroesListEl.textContent = '';
    this.beastBarEl.disabled = false;
    this.beastBarEl.classList.remove('is-visible', 'is-buff');
    this.setOpen(false);
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.open = false;

    this.clearDefenseListeners();
    for (let i = 0; i < this.cleanupListeners.length; i++) {
      this.cleanupListeners[i]();
    }
    this.cleanupListeners.length = 0;
    this.laneCardRefs.clear();
    this.altarCardRef = null;
    this.timelinePipRefs.length = 0;
    this.heroRowRefs.clear();
    this.hoveredTimelineWave = null;
    this.backdrop.remove();

    activeScoreboardCount = Math.max(0, activeScoreboardCount - 1);
    if (activeScoreboardCount === 0 && typeof document !== 'undefined') {
      const styleEl = document.getElementById(SCOREBOARD_STYLE_ID);
      if (styleEl) {
        styleEl.remove();
      }
    }
  }

  private computeRenderKey(vm: LiveScoreboardViewModel): string {
    const h = vm.header;
    const parts: string[] = [
      `H:${h.mapId}|${h.mapName}|${h.difficulty}|${h.wave}/${h.maxWaves}|${h.phase}|${h.aliveEnemies}/${h.nextSquadSec}|${h.pacingDetail}|${h.durationText}|${h.gold}|${h.kills}/${h.lastHits}|${h.beaconHp}/${h.beaconMaxHp}|${h.bossesSlain}|${h.beastsSlain}|${h.fortifiedTowersAlive}`,
      `D:${vm.activeDoctrines.join(',')}`,
    ];
    if (vm.beastStatus) {
      parts.push(
        `B:${vm.beastStatus.state}|${vm.beastStatus.label}|${vm.beastStatus.detail}|${vm.beastStatus.focusPos ? 1 : 0}`,
      );
    } else {
      parts.push('B:0');
    }
    for (let i = 0; i < vm.lanes.length; i++) {
      const l = vm.lanes[i];
      const tiersStr = l.tiers
        .map((t) => `${t.tier}:${t.state}:${t.hpPct}:L${t.level}:W${t.rebuildWavesLeft}:X${t.lostWave ?? ''}`)
        .join(',');
      parts.push(
        `L:${l.lane}|${l.defenderHeroName ?? ''}|${l.status}|${l.towersAlive}/${l.towersTotal}|${l.enemyCount}/${l.allyMinionCount}/${l.hasBoss ? 1 : 0}/${l.priorityEnemyCount}|${l.towerDamageTaken}|${l.beaconDamageTaken}|${tiersStr}`,
      );
    }
    if (vm.altar) {
      const a = vm.altar;
      parts.push(
        `A:${a.owner}|${a.contested ? 1 : 0}|${a.active ? 1 : 0}|${Math.round(a.control * 10)}|${a.statusLabel}|${a.allyHeroesInside}/${a.enemiesInside}|${a.allyCaptures}/${a.enemyCaptures}`,
      );
    }
    for (let i = 0; i < vm.waveTimeline.length; i++) {
      const n = vm.waveTimeline[i];
      parts.push(
        `T:${n.wave}|${n.status}|${n.currentPhase ?? ''}|${n.isPeakDanger ? 1 : 0}|${n.isBossWave ? 1 : 0}|${n.crownShattered ? 1 : 0}|${n.beastSlain ? 1 : 0}|${n.tooltip}`,
      );
    }
    for (let i = 0; i < vm.heroes.length; i++) {
      const hero = vm.heroes[i];
      const itemsStr = hero.items
        .map((s) => (s.empty ? '_' : s.itemId))
        .join(',');
      const tipMaxHpKey =
        hero.tooltipStats?.maxHp !== undefined ? Math.round(hero.tooltipStats.maxHp * 100) : -1;
      const tipApKey =
        hero.tooltipStats?.abilityPower !== undefined
          ? Math.round(hero.tooltipStats.abilityPower * 100)
          : -1;
      parts.push(
        `U:${hero.entityId}|${hero.name}|${hero.accentHex}|${hero.isPlayer ? 1 : 0}|${hero.roleLaneLabel}|${hero.level}|${hero.ultStatus}:${hero.ultCdSec}|${hero.alive ? hero.hpPct : `D${hero.respawnSec}`}|${hero.maxHp}|${tipMaxHpKey}/${tipApKey}|${hero.hasEmberBlessing ? 1 : 0}|${hero.kills}/${hero.deaths}|${hero.damageDealt}/${hero.damageTaken}/${hero.healingDone}/${hero.shieldGranted}|${hero.isMvp ? 1 : 0}|${hero.attackDamage}/${hero.abilityPower}/${hero.armor}/${hero.magicResist}|${itemsStr}`,
      );
    }
    return parts.join(';');
  }

  private render(vm: LiveScoreboardViewModel): void {
    // 1. Header
    const h = vm.header;
    this.mapDiffPillEl.textContent =
      vm.lanes.length > 1 ? `${h.mapName} · ${h.difficultyBadge}` : h.mapName;
    this.mapDiffPillEl.className =
      vm.lanes.length > 1 ? `bl-sb-pill is-${h.difficulty}` : 'bl-sb-pill';
    this.phasePillEl.textContent = `第 ${h.wave}/${h.maxWaves} 波 · ${h.phaseLabel} · ${h.durationText}`;
    this.phasePillEl.className =
      h.phase === 'wave'
        ? 'bl-sb-pill is-wave'
        : h.phase === 'victory'
          ? 'bl-sb-pill is-victory'
          : h.phase === 'defeat'
            ? 'bl-sb-pill is-defeat'
            : 'bl-sb-pill';

    if (h.pacingDetail) {
      this.pacingPillEl.textContent = h.pacingDetail;
      this.pacingPillEl.title =
        h.nextSquadSec > 0
          ? '当前波次存活敌军数与下批增援倒计时（不含林地巨兽）'
          : '本波敌军已全部出动，清缴残敌即可进入备战';
      this.pacingPillEl.classList.remove('is-hidden');
      this.pacingPillEl.classList.toggle('is-cleanup', h.nextSquadSec === 0);
    } else {
      this.pacingPillEl.textContent = '';
      this.pacingPillEl.title = '';
      this.pacingPillEl.classList.add('is-hidden');
      this.pacingPillEl.classList.remove('is-cleanup');
    }

    if (vm.activeDoctrines.length > 0) {
      const names = vm.activeDoctrines.map((id) => getDoctrineConfig(id).label).join(' · ');
      const tooltipLines = vm.activeDoctrines.map((id) => {
        const cfg = getDoctrineConfig(id);
        return `✦ ${cfg.label}：${cfg.summary}`;
      });
      this.doctrinesPillEl.textContent = `✦ 军策：${names}`;
      this.doctrinesPillEl.title = tooltipLines.join('\n');
      this.doctrinesPillEl.classList.remove('is-hidden');
    } else {
      this.doctrinesPillEl.textContent = '';
      this.doctrinesPillEl.title = '';
      this.doctrinesPillEl.classList.add('is-hidden');
    }

    this.beaconKpiEl.textContent = `烽火 ${formatCompactStat(h.beaconHp)}/${formatCompactStat(h.beaconMaxHp)} (${h.beaconPct}%)`;
    this.beaconKpiEl.classList.toggle('is-danger', h.beaconPct <= 35);
    this.goldKpiEl.textContent = `金币 ${h.gold.toLocaleString('en-US')}`;
    this.killsKpiEl.textContent = `击杀 ${formatCompactStat(h.kills)} · 补刀 ${formatCompactStat(h.lastHits)}`;
    this.objKpiEl.textContent =
      h.fortifiedTowersAlive > 0
        ? `首领 ${h.bossesSlain} · 巨兽 ${h.beastsSlain} · 加固 ${h.fortifiedTowersAlive}座`
        : `首领 ${h.bossesSlain} · 巨兽 ${h.beastsSlain}`;

    // 2. Defense & Objectives Grid (in-place updates when structure unchanged)
    const defStructureKey = `${vm.lanes.map((l) => `${l.lane}:${l.tiers.length}`).join(',')}|${vm.altar ? 'A1' : 'A0'}`;
    if (defStructureKey !== this.lastDefenseStructureKey) {
      this.lastDefenseStructureKey = defStructureKey;
      this.rebuildDefenseDom(vm);
    }
    this.updateDefenseDom(vm);

    // 3. Woodland Beast Strip
    if (vm.beastStatus) {
      this.currentBeastFocusPos = vm.beastStatus.focusPos
        ? { x: vm.beastStatus.focusPos.x, y: vm.beastStatus.focusPos.y }
        : null;
      this.beastBarEl.disabled = vm.beastStatus.focusPos === null;
      this.beastBarEl.classList.add('is-visible');
      this.beastBarEl.classList.toggle('is-buff', vm.beastStatus.state === 'buff');
      this.beastLabelEl.textContent = `✦ ${vm.beastStatus.label}`;
      this.beastDetailEl.textContent = vm.beastStatus.detail;
      this.beastBarEl.title =
        vm.beastStatus.focusPos !== null ? '点击切镜定位林地巨兽' : '全队星林夜佑增益生效中';
    } else {
      this.currentBeastFocusPos = null;
      this.beastBarEl.disabled = false;
      this.beastBarEl.classList.remove('is-visible', 'is-buff');
    }

    // 3b. In-Match 20-Wave Progress Strip (in-place updates when wave count unchanged)
    this.updateTimelineDom(vm.waveTimeline);

    // 4. Heroes Live Rows (in-place updates when hero list unchanged)
    const heroStructureKey = vm.heroes.map((hero) => String(hero.entityId)).join(',');
    if (heroStructureKey !== this.lastHeroStructureKey) {
      this.lastHeroStructureKey = heroStructureKey;
      this.rebuildHeroesDom(vm.heroes);
    }
    this.updateHeroesDom(vm.heroes);
  }

  private clearTimelineReadout(): void {
    this.hoveredTimelineWave = null;
    this.timelineReadoutEl.textContent = '';
    this.timelineReadoutEl.classList.remove('is-visible');
    this.timelineLegendEl.classList.remove('is-hidden');
  }

  private updateTimelineDom(nodes: readonly LiveScoreboardWaveNode[]): void {
    if (nodes.length === 0) {
      this.timelineWrapEl.classList.add('is-hidden');
      this.timelinePeakEl.textContent = '';
      this.timelinePeakEl.className = 'bl-sb-timeline-peak is-hidden';
      this.clearTimelineReadout();
      return;
    }
    this.timelineWrapEl.classList.remove('is-hidden');
    this.timelineTitleEl.textContent = `${nodes.length} 波战况时间轴`;
    this.timelineGridEl.style.gridTemplateColumns = `repeat(${nodes.length}, minmax(0, 1fr))`;

    const peakNode = nodes.find((n) => n.isPeakDanger) ?? null;
    if (peakNode) {
      const isDangerRed = peakNode.status === 'fatal' || peakNode.status === 'beacon_hit';
      this.timelinePeakEl.textContent =
        peakNode.status === 'fatal' ? `▲ 致命 W${peakNode.wave}` : `▲ 最险 W${peakNode.wave}`;
      this.timelinePeakEl.className = isDangerRed
        ? 'bl-sb-timeline-peak'
        : 'bl-sb-timeline-peak is-amber';
    } else {
      this.timelinePeakEl.textContent = '';
      this.timelinePeakEl.className = 'bl-sb-timeline-peak is-hidden';
    }

    if (this.timelinePipRefs.length !== nodes.length) {
      this.clearTimelineReadout();
      this.timelinePipRefs.length = 0;
      this.timelineGridEl.textContent = '';
      for (let i = 0; i < nodes.length; i++) {
        const buttonEl = document.createElement('button');
        buttonEl.type = 'button';
        buttonEl.className = 'bl-sb-wave-pip';
        buttonEl.dataset.testid = 'live-scoreboard-wave-pip';

        const numEl = document.createElement('span');
        const peakMarkEl = document.createElement('span');
        peakMarkEl.className = 'bl-sb-wave-pip-mark is-peak is-hidden';
        peakMarkEl.textContent = '▲';
        const bossMarkEl = document.createElement('span');
        bossMarkEl.className = 'bl-sb-wave-pip-mark is-boss is-hidden';
        bossMarkEl.textContent = '★';
        const beastMarkEl = document.createElement('span');
        beastMarkEl.className = 'bl-sb-wave-pip-mark is-beast is-hidden';
        beastMarkEl.textContent = '◆';

        buttonEl.append(numEl, peakMarkEl, bossMarkEl, beastMarkEl);
        this.timelineGridEl.append(buttonEl);
        this.timelinePipRefs.push({ buttonEl, numEl, peakMarkEl, bossMarkEl, beastMarkEl });
      }
    }

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const ref = this.timelinePipRefs[i];
      let cls = `bl-sb-wave-pip is-${node.status}`;
      if (node.isPeakDanger) {
        cls += ' is-peak-danger';
      }
      if (node.currentPhase === 'prep') {
        cls += ' is-current-prep';
      } else if (node.currentPhase === 'wave') {
        cls += ' is-current-wave';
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
      ref.buttonEl.className = cls;
      ref.buttonEl.title = node.tooltip;
      ref.buttonEl.setAttribute('aria-label', node.tooltip);
      ref.buttonEl.dataset.wave = String(node.wave);
      ref.buttonEl.dataset.status = node.status;
      ref.buttonEl.dataset.tooltip = node.tooltip;
      if (node.isPeakDanger) {
        ref.buttonEl.dataset.peakDanger = 'true';
      } else {
        delete ref.buttonEl.dataset.peakDanger;
      }
      ref.numEl.textContent = String(node.wave);
      ref.peakMarkEl.classList.toggle('is-hidden', !node.isPeakDanger);
      ref.bossMarkEl.classList.toggle('is-hidden', !node.isBossWave);
      ref.beastMarkEl.classList.toggle('is-hidden', !node.beastSlain);

      if (this.hoveredTimelineWave === node.wave) {
        this.timelineReadoutEl.textContent = node.tooltip;
      }
    }
  }

  private createLaneCardDom(laneVm: LiveScoreboardLaneViewModel): LaneCardDomRefs {
    const buttonEl = document.createElement('button');
    buttonEl.type = 'button';
    buttonEl.className = 'bl-sb-lane-card';
    buttonEl.dataset.testid = `live-scoreboard-lane-${laneVm.lane}`;
    buttonEl.title = `点击切镜速览${laneVm.label}战线`;

    const laneId = laneVm.lane;
    this.bindDefenseListener(buttonEl, 'click', () => {
      buttonEl.blur();
      this.callbacks.onFocusLane?.(laneId);
    });

    const top = document.createElement('div');
    top.className = 'bl-sb-lane-top';
    const nameWrap = document.createElement('div');
    nameWrap.className = 'bl-sb-lane-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'bl-sb-lane-name';
    const defEl = document.createElement('span');
    defEl.className = 'bl-sb-lane-def';
    nameWrap.append(nameEl, defEl);
    const badgeEl = document.createElement('span');
    badgeEl.className = 'bl-sb-lane-badge';
    top.append(nameWrap, badgeEl);

    const tiersWrapEl = document.createElement('div');
    tiersWrapEl.className = 'bl-sb-tiers';
    const tierCount = Math.max(1, laneVm.tiers.length);
    tiersWrapEl.style.gridTemplateColumns = `repeat(${tierCount}, minmax(0, 1fr))`;

    const tierRefs: TierDomRefs[] = [];
    for (let t = 0; t < laneVm.tiers.length; t++) {
      const rootEl = document.createElement('div');
      rootEl.className = 'bl-sb-tier';
      const row = document.createElement('div');
      row.className = 'bl-sb-tier-row';
      const lblEl = document.createElement('span');
      lblEl.className = 'bl-sb-tier-lbl';
      const valEl = document.createElement('span');
      valEl.className = 'bl-sb-tier-val';
      row.append(lblEl, valEl);
      const bar = document.createElement('div');
      bar.className = 'bl-sb-tier-bar';
      const fillEl = document.createElement('div');
      fillEl.className = 'bl-sb-tier-fill';
      bar.append(fillEl);
      rootEl.append(row, bar);
      tiersWrapEl.append(rootEl);
      tierRefs.push({ rootEl, lblEl, valEl, fillEl });
    }

    const pressureRow = document.createElement('div');
    pressureRow.className = 'bl-sb-lane-pressure';
    pressureRow.dataset.testid = 'sb-lane-pressure';
    pressureRow.dataset.lane = laneVm.lane;
    const pressureCountsEl = document.createElement('span');
    pressureCountsEl.className = 'bl-sb-lane-counts';
    pressureCountsEl.dataset.testid = 'sb-lane-counts';
    const threatsWrap = document.createElement('span');
    threatsWrap.className = 'bl-sb-lane-threats';
    const bossTagEl = document.createElement('span');
    bossTagEl.className = 'bl-sb-lane-threat-tag is-boss is-hidden';
    bossTagEl.dataset.testid = 'sb-lane-boss';
    bossTagEl.textContent = '★首领';
    const priorityTagEl = document.createElement('span');
    priorityTagEl.className = 'bl-sb-lane-threat-tag is-priority is-hidden';
    priorityTagEl.dataset.testid = 'sb-lane-priority';
    threatsWrap.append(bossTagEl, priorityTagEl);
    pressureRow.append(pressureCountsEl, threatsWrap);

    const foot = document.createElement('div');
    foot.className = 'bl-sb-lane-foot';
    const towerDmgEl = document.createElement('span');
    const beaconDmgEl = document.createElement('span');
    beaconDmgEl.className = 'bl-sb-lane-beacon';
    foot.append(towerDmgEl, beaconDmgEl);

    buttonEl.append(top, tiersWrapEl, pressureRow, foot);
    return {
      buttonEl,
      nameEl,
      defEl,
      badgeEl,
      tiersWrapEl,
      tierRefs,
      pressureCountsEl,
      bossTagEl,
      priorityTagEl,
      towerDmgEl,
      beaconDmgEl,
    };
  }

  private createAltarCardDom(): AltarCardDomRefs {
    const buttonEl = document.createElement('button');
    buttonEl.type = 'button';
    buttonEl.className = 'bl-sb-altar-card';
    buttonEl.dataset.testid = 'live-scoreboard-altar';
    buttonEl.title = '点击切镜速览中央「星渊古坛」';
    this.bindDefenseListener(buttonEl, 'click', () => {
      buttonEl.blur();
      if (this.currentAltarPos) {
        this.callbacks.onFocusPoint?.({
          x: this.currentAltarPos.x,
          y: this.currentAltarPos.y,
        });
      }
    });

    const top = document.createElement('div');
    top.className = 'bl-sb-lane-top';
    const nameEl = document.createElement('span');
    nameEl.className = 'bl-sb-lane-name';
    nameEl.textContent = '✦ 星渊古坛';
    const badgeEl = document.createElement('span');
    badgeEl.className = 'bl-sb-altar-badge';
    top.append(nameEl, badgeEl);

    const meterWrap = document.createElement('div');
    meterWrap.className = 'bl-sb-altar-meter-wrap';
    const insideRow = document.createElement('div');
    insideRow.className = 'bl-sb-altar-inside';
    const insideEl = document.createElement('span');
    const pctEl = document.createElement('span');
    insideRow.append(insideEl, pctEl);

    const track = document.createElement('div');
    track.className = 'bl-sb-altar-track';
    const midline = document.createElement('div');
    midline.className = 'bl-sb-altar-midline';
    const fillEl = document.createElement('div');
    fillEl.className = 'bl-sb-altar-fill';
    track.append(midline, fillEl);
    meterWrap.append(insideRow, track);

    const foot = document.createElement('div');
    foot.className = 'bl-sb-lane-foot';
    const capturesEl = document.createElement('span');
    const peekTag = document.createElement('span');
    peekTag.textContent = '点击速览';
    foot.append(capturesEl, peekTag);

    buttonEl.append(top, meterWrap, foot);
    return {
      buttonEl,
      badgeEl,
      insideEl,
      pctEl,
      fillEl,
      capturesEl,
    };
  }

  private rebuildDefenseDom(vm: LiveScoreboardViewModel): void {
    this.clearDefenseListeners();
    this.laneCardRefs.clear();
    this.altarCardRef = null;
    this.lanesGridEl.textContent = '';

    const totalCards = vm.lanes.length + (vm.altar ? 1 : 0);
    this.lanesGridEl.classList.toggle('is-single', totalCards <= 1);
    this.lanesGridEl.style.gridTemplateColumns =
      totalCards <= 1 ? '1fr' : `repeat(${Math.min(3, totalCards)}, minmax(0, 1fr))`;

    if (vm.altar && vm.lanes.length === 2) {
      // Twin-Altar 3-column order: Left Wing | Central Astral Altar | Right Wing
      const leftRef = this.createLaneCardDom(vm.lanes[0]);
      const altarRef = this.createAltarCardDom();
      const rightRef = this.createLaneCardDom(vm.lanes[1]);
      this.laneCardRefs.set(vm.lanes[0].lane, leftRef);
      this.altarCardRef = altarRef;
      this.laneCardRefs.set(vm.lanes[1].lane, rightRef);
      this.lanesGridEl.append(leftRef.buttonEl, altarRef.buttonEl, rightRef.buttonEl);
      return;
    }

    for (let i = 0; i < vm.lanes.length; i++) {
      const ref = this.createLaneCardDom(vm.lanes[i]);
      this.laneCardRefs.set(vm.lanes[i].lane, ref);
      this.lanesGridEl.append(ref.buttonEl);
    }
    if (vm.altar) {
      const altarRef = this.createAltarCardDom();
      this.altarCardRef = altarRef;
      this.lanesGridEl.append(altarRef.buttonEl);
    }
  }

  private updateDefenseDom(vm: LiveScoreboardViewModel): void {
    for (let i = 0; i < vm.lanes.length; i++) {
      const l = vm.lanes[i];
      const ref = this.laneCardRefs.get(l.lane);
      if (!ref) continue;

      ref.buttonEl.classList.toggle('is-strained', l.status === 'strained');
      ref.buttonEl.classList.toggle('is-breached', l.status === 'breached');
      ref.nameEl.textContent = l.label;
      ref.defEl.textContent = l.defenderHeroName ? `· ${l.defenderHeroName}` : '';
      ref.badgeEl.textContent = `${LANE_STATUS_LABELS[l.status]} ${l.towersAlive}/${l.towersTotal}塔`;

      for (let t = 0; t < l.tiers.length && t < ref.tierRefs.length; t++) {
        const tier = l.tiers[t];
        const tRef = ref.tierRefs[t];
        tRef.lblEl.textContent =
          tier.state === 'alive' && tier.level > 1
            ? `${tier.shortLabel}L${tier.level}`
            : tier.shortLabel;

        tRef.rootEl.classList.toggle('is-lv2', tier.state === 'alive' && tier.level === 2);
        tRef.rootEl.classList.toggle('is-lv3', tier.state === 'alive' && tier.level >= 3);
        tRef.rootEl.classList.toggle('is-rebuilding', tier.state === 'rebuilding');
        tRef.rootEl.classList.toggle('is-ruined', tier.state === 'ruined');
        tRef.rootEl.classList.toggle(
          'is-mid',
          tier.state === 'alive' && tier.hpPct > 25 && tier.hpPct <= 60,
        );
        tRef.rootEl.classList.toggle('is-low', tier.state === 'alive' && tier.hpPct <= 25);

        if (tier.state === 'alive') {
          tRef.valEl.textContent = `${tier.hpPct}%`;
          tRef.fillEl.style.width = `${tier.hpPct}%`;
        } else if (tier.state === 'rebuilding') {
          tRef.valEl.textContent = `余${tier.rebuildWavesLeft}波`;
          tRef.fillEl.style.width = tier.rebuildWavesLeft >= 2 ? '28%' : '68%';
        } else {
          tRef.valEl.textContent = tier.lostWave !== null ? `W${tier.lostWave}破` : '已毁';
          tRef.fillEl.style.width = '0%';
        }
      }

      ref.pressureCountsEl.textContent = `敌 ${l.enemyCount} · 友 ${l.allyMinionCount}`;
      ref.pressureCountsEl.classList.toggle(
        'is-hot',
        l.enemyCount > 0 && (l.enemyCount > l.allyMinionCount || l.hasBoss || l.priorityEnemyCount > 0),
      );
      ref.bossTagEl.classList.toggle('is-hidden', !l.hasBoss);
      if (l.priorityEnemyCount > 0) {
        ref.priorityTagEl.textContent = `高危 ${l.priorityEnemyCount}`;
        ref.priorityTagEl.classList.remove('is-hidden');
      } else {
        ref.priorityTagEl.textContent = '';
        ref.priorityTagEl.classList.add('is-hidden');
      }

      ref.towerDmgEl.textContent = `承塔伤 ${formatCompactStat(l.towerDamageTaken)}`;
      ref.beaconDmgEl.classList.toggle('is-hit', l.beaconDamageTaken > 0);
      ref.beaconDmgEl.textContent =
        l.beaconDamageTaken > 0
          ? `伤烽火 ${formatCompactStat(l.beaconDamageTaken)}`
          : '烽火无损';
    }

    if (vm.altar && this.altarCardRef) {
      const a = vm.altar;
      const ref = this.altarCardRef;
      this.currentAltarPos = { x: a.pos.x, y: a.pos.y };

      const isAllyTone = a.owner === 'ally' || (a.owner === 'neutral' && !a.contested && a.control > 0.5);
      const isEnemyTone = a.owner === 'enemy' || (a.owner === 'neutral' && !a.contested && a.control < -0.5);
      ref.buttonEl.classList.toggle('is-ally', isAllyTone);
      ref.buttonEl.classList.toggle('is-enemy', isEnemyTone);
      ref.buttonEl.classList.toggle('is-contested', a.owner === 'neutral' && a.contested);

      ref.badgeEl.textContent = a.statusLabel;
      ref.insideEl.textContent = `圈内 友 ${a.allyHeroesInside} · 敌 ${a.enemiesInside}`;
      const absPct = Math.round(Math.abs(a.control));
      ref.pctEl.textContent =
        a.control > 0.5
          ? `友 +${absPct}%`
          : a.control < -0.5
            ? `敌 -${absPct}%`
            : '中立 0%';

      const halfWidthPct = Math.min(50, Math.round(Math.abs(a.control) * 0.5));
      if (a.control >= 0) {
        ref.fillEl.className = 'bl-sb-altar-fill is-ally';
        ref.fillEl.style.width = `${halfWidthPct}%`;
      } else {
        ref.fillEl.className = 'bl-sb-altar-fill is-enemy';
        ref.fillEl.style.width = `${halfWidthPct}%`;
      }

      ref.capturesEl.textContent = `占领 友 ${a.allyCaptures} · 敌 ${a.enemyCaptures}`;
    } else {
      this.currentAltarPos = null;
    }
  }

  private rebuildHeroesDom(heroes: readonly LiveScoreboardHeroViewModel[]): void {
    this.heroRowRefs.clear();
    this.heroesListEl.textContent = '';

    for (let i = 0; i < heroes.length; i++) {
      const hero = heroes[i];
      const rowEl = document.createElement('div');
      rowEl.className = 'bl-sb-hero-row';
      rowEl.dataset.testid = 'live-scoreboard-hero-row';

      // Row Top
      const topEl = document.createElement('div');
      topEl.className = 'bl-sb-hero-top';

      const identEl = document.createElement('div');
      identEl.className = 'bl-sb-hero-ident';
      const dotEl = document.createElement('span');
      dotEl.className = 'bl-sb-hero-dot';
      const nameEl = document.createElement('span');
      nameEl.className = 'bl-sb-hero-name';
      const ultTagEl = document.createElement('span');
      ultTagEl.className = 'bl-sb-hero-ult is-locked';
      ultTagEl.dataset.testid = 'sb-hero-ult';
      const roleTagEl = document.createElement('span');
      roleTagEl.className = 'bl-sb-hero-tag';
      const laneTagEl = document.createElement('span');
      laneTagEl.className = 'bl-sb-hero-tag';
      const mvpTagEl = document.createElement('span');
      mvpTagEl.className = 'bl-sb-hero-tag is-mvp is-hidden';
      mvpTagEl.textContent = '★ MVP';
      const vitalEl = document.createElement('span');
      vitalEl.className = 'bl-sb-hero-vital';
      identEl.append(dotEl, nameEl, ultTagEl, roleTagEl, laneTagEl, mvpTagEl, vitalEl);

      const rightEl = document.createElement('div');
      rightEl.className = 'bl-sb-hero-right';
      const kdEl = document.createElement('span');
      kdEl.className = 'bl-sb-hero-kd';
      const statsEl = document.createElement('span');
      statsEl.className = 'bl-sb-hero-stats';
      rightEl.append(kdEl, statsEl);

      topEl.append(identEl, rightEl);

      // Row Middle: 3 Metric Bars
      const metricsEl = document.createElement('div');
      metricsEl.className = 'bl-sb-hero-metrics';

      const createMetric = (
        label: string,
        fillClass: string,
      ): { lblEl: HTMLSpanElement; valEl: HTMLSpanElement; fillEl: HTMLDivElement } => {
        const wrap = document.createElement('div');
        wrap.className = 'bl-sb-metric';
        const mTop = document.createElement('div');
        mTop.className = 'bl-sb-metric-top';
        const lblEl = document.createElement('span');
        lblEl.className = 'bl-sb-metric-lbl';
        lblEl.textContent = label;
        const valEl = document.createElement('span');
        valEl.className = 'bl-sb-metric-val';
        mTop.append(lblEl, valEl);
        const bar = document.createElement('div');
        bar.className = 'bl-sb-metric-bar';
        const fillEl = document.createElement('div');
        fillEl.className = `bl-sb-metric-fill ${fillClass}`;
        bar.append(fillEl);
        wrap.append(mTop, bar);
        metricsEl.append(wrap);
        return { lblEl, valEl, fillEl };
      };

      const dmgRef = createMetric('输出', 'is-dmg');
      const takenRef = createMetric('承伤', 'is-taken');
      const supRef = createMetric('治疗', 'is-heal');

      // Row Bottom: 6 Fixed Item Slots
      const itemsGridEl = document.createElement('div');
      itemsGridEl.className = 'bl-sb-items-grid';
      const itemSlots: ItemSlotDomRefs[] = [];
      for (let s = 0; s < MAX_ITEM_SLOTS; s++) {
        const slotEl = document.createElement('div');
        slotEl.className = 'bl-sb-item-slot';
        const itemNameEl = document.createElement('span');
        itemNameEl.className = 'bl-sb-item-name';
        const itemTierEl = document.createElement('span');
        itemTierEl.className = 'bl-sb-item-tier';
        slotEl.append(itemNameEl, itemTierEl);
        itemsGridEl.append(slotEl);
        itemSlots.push({ slotEl, nameEl: itemNameEl, tierEl: itemTierEl });
      }

      rowEl.append(topEl, metricsEl, itemsGridEl);
      this.heroesListEl.append(rowEl);
      this.heroRowRefs.set(hero.entityId, {
        rowEl,
        dotEl,
        nameEl,
        ultTagEl,
        roleTagEl,
        laneTagEl,
        mvpTagEl,
        vitalEl,
        kdEl,
        statsEl,
        dmgValEl: dmgRef.valEl,
        dmgFillEl: dmgRef.fillEl,
        takenValEl: takenRef.valEl,
        takenFillEl: takenRef.fillEl,
        supLblEl: supRef.lblEl,
        supValEl: supRef.valEl,
        supFillEl: supRef.fillEl,
        itemSlots,
      });
    }
  }

  private updateHeroesDom(heroes: readonly LiveScoreboardHeroViewModel[]): void {
    for (let i = 0; i < heroes.length; i++) {
      const hero = heroes[i];
      const ref = this.heroRowRefs.get(hero.entityId);
      if (!ref) continue;

      ref.rowEl.classList.toggle('is-mvp', hero.isMvp);
      ref.dotEl.style.background = hero.accentHex;
      ref.nameEl.textContent = hero.name;

      if (hero.ultStatus === 'ready') {
        ref.ultTagEl.textContent = 'R 就绪';
        ref.ultTagEl.className = 'bl-sb-hero-ult is-ready';
        ref.ultTagEl.dataset.ultStatus = 'ready';
        ref.ultTagEl.title = '大招 R 已就绪';
      } else if (hero.ultStatus === 'cd') {
        ref.ultTagEl.textContent = `R ${hero.ultCdSec}s`;
        ref.ultTagEl.className = 'bl-sb-hero-ult is-cd';
        ref.ultTagEl.dataset.ultStatus = 'cd';
        ref.ultTagEl.title = `大招 R 冷却中（剩余 ${hero.ultCdSec}s）`;
      } else {
        ref.ultTagEl.textContent = 'R Lv.6';
        ref.ultTagEl.className = 'bl-sb-hero-ult is-locked';
        ref.ultTagEl.dataset.ultStatus = 'locked';
        ref.ultTagEl.title = '大招 R 将于 6 级解锁';
      }

      ref.roleTagEl.textContent = hero.isPlayer ? '主控' : '随从';
      ref.roleTagEl.classList.toggle('is-player', hero.isPlayer);

      ref.laneTagEl.textContent = hero.roleLaneLabel;
      ref.laneTagEl.classList.toggle('is-roam', hero.roleLaneLabel === '星坛游走');

      ref.mvpTagEl.classList.toggle('is-hidden', !hero.isMvp);

      if (hero.alive) {
        ref.vitalEl.textContent = `HP ${hero.hpPct}%`;
        ref.vitalEl.classList.toggle('is-low', hero.hpPct <= 25);
        ref.vitalEl.classList.remove('is-dead');
      } else {
        ref.vitalEl.textContent = `重聚 ${hero.respawnSec}s`;
        ref.vitalEl.classList.remove('is-low');
        ref.vitalEl.classList.add('is-dead');
      }

      ref.kdEl.textContent = `Lv.${hero.level} · ${hero.kills}杀/${hero.deaths}死`;
      ref.statsEl.textContent = `攻 ${hero.attackDamage} · 法 ${hero.abilityPower} · 甲 ${hero.armor} · 魔 ${hero.magicResist}`;

      ref.dmgValEl.textContent =
        hero.damageDealt > 0
          ? `${formatCompactStat(hero.damageDealt)} (${hero.damageSharePct}%)`
          : '0';
      ref.dmgFillEl.style.width = `${hero.dmgBarPct}%`;

      ref.takenValEl.textContent = formatCompactStat(hero.damageTaken);
      ref.takenFillEl.style.width = `${hero.takenBarPct}%`;

      ref.supLblEl.textContent = hero.shieldGranted > 0 ? '治·盾' : '治疗';
      ref.supValEl.textContent =
        hero.shieldGranted > 0
          ? `${formatCompactStat(hero.healingDone)} +${formatCompactStat(hero.shieldGranted)}`
          : formatCompactStat(hero.healingDone);
      ref.supFillEl.style.width = `${hero.supportBarPct}%`;

      const heroTooltipStats = hero.tooltipStats;
      for (let s = 0; s < ref.itemSlots.length; s++) {
        const slotVm = hero.items[s];
        const sRef = ref.itemSlots[s];
        if (!slotVm || slotVm.empty) {
          sRef.slotEl.className = 'bl-sb-item-slot';
          sRef.slotEl.style.borderLeftColor = '';
          sRef.slotEl.title = '空装备槽';
          sRef.nameEl.textContent = '—';
          sRef.tierEl.textContent = '';
        } else {
          sRef.slotEl.className =
            slotVm.tier === 2
              ? 'bl-sb-item-slot is-filled is-t2'
              : 'bl-sb-item-slot is-filled';
          sRef.slotEl.style.borderLeftColor = slotVm.accentColor;
          sRef.slotEl.title = formatItemTooltip(slotVm.itemId, heroTooltipStats);
          sRef.nameEl.textContent = slotVm.name;
          sRef.tierEl.textContent = slotVm.tier === 2 ? '✦' : '';
        }
      }
    }
  }

  private ensureStylesInjected(): void {
    activeScoreboardCount += 1;
    if (typeof document === 'undefined') {
      return;
    }
    if (!document.getElementById(SCOREBOARD_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = SCOREBOARD_STYLE_ID;
      style.textContent = SCOREBOARD_CSS;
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

  private bindDefenseListener<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void {
    el.addEventListener(type, handler);
    this.defenseCleanupListeners.push(() => {
      el.removeEventListener(type, handler);
    });
  }

  private clearDefenseListeners(): void {
    for (let i = 0; i < this.defenseCleanupListeners.length; i++) {
      this.defenseCleanupListeners[i]();
    }
    this.defenseCleanupListeners.length = 0;
  }

  private swallowCardPointerEvents(el: HTMLElement): void {
    const stop = (ev: Event) => {
      ev.stopPropagation();
    };
    this.bindListener(el, 'pointerdown', stop);
    this.bindListener(el, 'mousedown', stop);
    this.bindListener(el, 'wheel', stop);
  }
}
