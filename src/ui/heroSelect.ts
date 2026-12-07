import { HERO_LIST, HERO_MAP, getHeroBuildPaths } from '../data/heroes';
import { getItemDefinition, type ItemId } from '../data/items';
import type { BattlefieldDoctrineId } from '../sim/contracts';
import { DOCTRINE_CONFIGS } from '../sim/core/doctrine';
import type {
  HeroDefinition,
  HeroDifficulty,
  HeroId,
  HeroRole,
  ItemDefinition,
  ItemStats,
  LaneId,
  PassiveDefinition,
  SkillDefinition,
  SkillSlot,
  SkillTargetType,
} from '../data/types';
import { renderHeroSilhouetteSvg, renderSkillGlyphSvg } from './icons';
import {
  escapeHtml,
  formatBuildPathStatHighlights,
  formatItemStats,
  renderItemIconSvg,
  sanitizeHexColor,
} from './shopPanel';
import {
  SKILL_KEY_LABEL,
  formatPassiveFormula,
  formatSkillFormula,
  type SkillFormulaTone,
} from './skillBar';
import './heroSelect.css';

export { escapeHtml, sanitizeHexColor };

export type SquadSlot = 'main' | 'companion1' | 'companion2';
export type CompanionIndex = 0 | 1;
export type InspectedSkillSlot = 'P' | SkillSlot;
export type DossierViewMode = 'overview' | 'details';
export type HeroDossierMode = DossierViewMode;
export type SquadPresetId =
  | 'balanced_lanes'
  | 'fortress_sustain'
  | 'dual_carry_roam';

export type CoverageDimensionId =
  | 'frontline'
  | 'dps'
  | 'waveclear'
  | 'control'
  | 'sustain';

export type CoverageGrade = 'complete' | 'balanced' | 'warning';

export interface SquadSelection {
  readonly mainHeroId: HeroId;
  readonly companionHeroIds: readonly [HeroId, HeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
  /** 主控英雄开局预设出装路线 ID（仅当显式指定或玩家主动选定有效路线时写入，缺省回落路线 A） */
  readonly mainBuildPathId?: string;
}

export interface HeroSelectInput {
  readonly mainHeroId?: HeroId | (string & {}) | null;
  readonly companionHeroIds?: readonly (HeroId | (string & {}) | null | undefined)[] | null;
  readonly companionLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null;
  readonly inspectedHeroId?: HeroId | (string & {}) | null;
  readonly activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null;
  readonly mainBuildPathId?: string | null;
}

export interface SquadPreset {
  readonly id: SquadPresetId;
  readonly name: string;
  readonly tagline: string;
  readonly mainHeroId: HeroId;
  readonly companionHeroIds: readonly [HeroId, HeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
}

export interface LaneOption {
  readonly id: LaneId;
  readonly label: string;
}

export interface CoverageDimensionMeta {
  readonly id: CoverageDimensionId;
  readonly label: string;
  readonly shortLabel: string;
  readonly roles: readonly HeroRole[];
  readonly missingHint: string;
}

export interface CoverageDimensionViewModel {
  readonly id: CoverageDimensionId;
  readonly label: string;
  readonly shortLabel: string;
  readonly roles: readonly HeroRole[];
  readonly covered: boolean;
  readonly coveredByHeroIds: readonly HeroId[];
  readonly coveredByHeroNames: readonly string[];
  readonly missingHint: string | null;
}

export interface SquadCoverageViewModel {
  readonly dimensions: readonly CoverageDimensionViewModel[];
  readonly coveredCount: number;
  readonly totalCount: number;
  readonly scorePercent: number;
  readonly grade: CoverageGrade;
  readonly summaryText: string;
  readonly missingDimensions: readonly CoverageDimensionViewModel[];
  readonly warnings: readonly string[];
}

export interface HeroDifficultyViewModel {
  readonly level: HeroDifficulty;
  readonly filled: number;
  readonly empty: number;
  readonly starsText: string;
  readonly label: string;
}

export interface HeroRecommendedCompanionViewModel {
  readonly heroId: HeroId;
  readonly name: string;
  readonly roleLabel: string;
  readonly lane: LaneId;
  readonly laneLabel: string;
  readonly signatureColor: string;
  readonly accentColor: string;
}

export interface HeroRecommendedPairingViewModel {
  readonly mainHeroId: HeroId;
  readonly companions: readonly [
    HeroRecommendedCompanionViewModel,
    HeroRecommendedCompanionViewModel,
  ];
  readonly synergyReason: string;
  readonly summaryNames: string;
  readonly isActiveInSquad: boolean;
}

export interface HeroRosterCardViewModel {
  readonly hero: HeroDefinition;
  readonly heroId: HeroId;
  readonly roleLabel: string;
  readonly archetypeTag: string;
  readonly oneLineRole: string;
  readonly difficulty: HeroDifficulty;
  readonly difficultyStars: string;
  readonly difficultyLabel: string;
  readonly isBeginnerRecommended: boolean;
  readonly recommendedPairingNames: string;
  readonly signatureColor: string;
  readonly accentColor: string;
  readonly assignedSlot: SquadSlot | null;
  readonly assignedLane: LaneId | null;
  readonly slotBadgeText: string | null;
  readonly isInspected: boolean;
}

export interface HeroSkillViewModel {
  readonly slot: SkillSlot;
  readonly keyLabel: 'Q' | 'F' | 'E' | 'R';
  readonly def: SkillDefinition;
  readonly manaCostShort: string;
  readonly manaCostFull: string;
  readonly cooldownShort: string;
  readonly cooldownFull: string;
  readonly castFeelLabel: string;
  readonly rangeShort: string;
  readonly rangeLabel: string;
  readonly unlockLabel: string;
  readonly formulaText: string;
  readonly formulaTone: SkillFormulaTone;
}

export interface RecommendedRecipeComponent {
  readonly itemId: ItemId;
  readonly name: string;
  readonly cost: number;
}

export interface HeroRecommendedItemViewModel {
  readonly itemId: ItemId;
  readonly item: ItemDefinition;
  readonly accentColor: string;
  readonly components: readonly RecommendedRecipeComponent[];
  readonly combineCost: number;
  readonly totalCost: number;
  readonly routeText: string;
  readonly statLabels: readonly string[];
  readonly statSummary: string;
}

export interface HeroBuildPathPreviewViewModel {
  readonly id: string;
  readonly name: string;
  readonly playstyleTag: string;
  readonly accentColor: string;
  readonly summary: string;
  readonly statHighlights: readonly string[];
  readonly synergyDoctrineLabels: readonly string[];
  readonly items: readonly HeroRecommendedItemViewModel[];
}

export interface InspectedHeroViewModel {
  readonly hero: HeroDefinition;
  readonly heroId: HeroId;
  readonly roleLabel: string;
  readonly archetypeTag: string;
  readonly oneLineRole: string;
  readonly difficulty: HeroDifficulty;
  readonly difficultyStars: string;
  readonly difficultyLabel: string;
  readonly isBeginnerRecommended: boolean;
  readonly recommendedPairing: HeroRecommendedPairingViewModel;
  readonly signatureColor: string;
  readonly accentColor: string;
  readonly assignedSlot: SquadSlot | null;
  readonly assignedLane: LaneId | null;
  readonly slotLabel: string;
  readonly passive: PassiveDefinition;
  readonly skills: readonly HeroSkillViewModel[];
  readonly recommendedItems: readonly HeroRecommendedItemViewModel[];
  readonly buildPaths: readonly HeroBuildPathPreviewViewModel[];
}

export interface SquadMemberViewModel {
  readonly slot: SquadSlot;
  readonly slotTitle: string;
  readonly companionIndex: CompanionIndex | null;
  readonly lane: LaneId | null;
  readonly laneLabel: string;
  readonly hero: HeroDefinition;
  readonly heroId: HeroId;
  readonly roleLabel: string;
  readonly signatureColor: string;
  readonly accentColor: string;
  readonly isInspected: boolean;
}

export interface HeroSelectViewModel {
  readonly mainHeroId: HeroId;
  readonly companionHeroIds: readonly [HeroId, HeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
  readonly activeLanes: readonly LaneId[];
  readonly inspectedHeroId: HeroId;
  readonly selection: SquadSelection;
  readonly activePresetId: SquadPresetId | null;
  readonly mainBuildPaths: readonly HeroBuildPathPreviewViewModel[];
  readonly mainBuildPathId: string | null;
  readonly mainBuildPathName: string | null;
  readonly roster: readonly HeroRosterCardViewModel[];
  readonly inspectedHero: InspectedHeroViewModel;
  readonly squadMembers: readonly [
    SquadMemberViewModel,
    SquadMemberViewModel,
    SquadMemberViewModel,
  ];
  readonly hasDuplicateCompanionLane: boolean;
  readonly laneDeployNote: string;
  readonly coverage: SquadCoverageViewModel;
  readonly presets: readonly SquadPreset[];
}

export interface HeroSelectActions {
  readonly onConfirm: (selection: SquadSelection) => void;
  readonly onSelectionChange?: (
    selection: SquadSelection,
    vm: HeroSelectViewModel,
  ) => void;
  readonly onInspectHero?: (heroId: HeroId) => void;
  readonly onApplyPreset?: (
    presetId: SquadPresetId,
    selection: SquadSelection,
  ) => void;
  readonly onDossierModeChange?: (mode: DossierViewMode) => void;
}

export interface HeroSelectHandle {
  update(vm: HeroSelectViewModel): void;
  getViewModel(): HeroSelectViewModel;
  getSelection(): SquadSelection;
  getInspectedSkillSlot(): InspectedSkillSlot;
  getDossierMode(): DossierViewMode;
  inspectHero(heroId: HeroId): void;
  inspectSkill(slot: InspectedSkillSlot): void;
  setDossierMode(mode: DossierViewMode): void;
  assignHero(heroId: HeroId, slot: SquadSlot): void;
  setMainBuildPath(buildPathId: string): void;
  setCompanionLane(companionIndex: CompanionIndex, lane: LaneId): void;
  setActiveLanes(lanes: readonly LaneId[]): void;
  applyPreset(presetId: SquadPresetId): void;
  applyRecommendedPairing(heroId?: HeroId): void;
  confirm(): SquadSelection;
  destroy(): void;
}

const DEFAULT_BRASS_COLOR = '#d8a24a';
const DEFAULT_IVORY_COLOR = '#fff3d1';

export const BEGINNER_RECOMMENDED_HERO_ID: HeroId = 'ironwall';
export const BEGINNER_RECOMMENDED_HERO_IDS: readonly HeroId[] = Object.freeze([
  'ironwall',
  'duskbell',
] as const);
export const DEFAULT_MAIN_HERO_ID: HeroId = 'ironwall';
export const DEFAULT_COMPANION_HERO_IDS: readonly [HeroId, HeroId] =
  Object.freeze(['windplume', 'starspark'] as const);
export const DEFAULT_COMPANION_LANES: readonly [LaneId, LaneId] =
  Object.freeze(['left', 'right'] as const);

const FALLBACK_HERO_ORDER: readonly HeroId[] = Object.freeze([
  'ironwall',
  'duskbell',
  'windplume',
  'starspark',
  'tidebreaker',
  'nightswallow',
  'lanternkeeper',
  'wayweaver',
]);

const COMPANION_FALLBACK_ORDER: readonly HeroId[] = Object.freeze([
  'windplume',
  'starspark',
  'ironwall',
  'duskbell',
  'tidebreaker',
  'nightswallow',
  'lanternkeeper',
  'wayweaver',
]);

const ACTIVE_SKILL_SLOTS: readonly SkillSlot[] = Object.freeze([
  'Q',
  'W',
  'E',
  'R',
]);

const SKILL_TAB_ORDER: readonly InspectedSkillSlot[] = Object.freeze([
  'P',
  'Q',
  'W',
  'E',
  'R',
]);

const VALID_SKILL_TAB_SET: ReadonlySet<string> = new Set<InspectedSkillSlot>(
  SKILL_TAB_ORDER,
);

export const LANE_OPTIONS: readonly LaneOption[] = Object.freeze([
  Object.freeze({ id: 'left', label: '左路' }),
  Object.freeze({ id: 'mid', label: '中路' }),
  Object.freeze({ id: 'right', label: '右路' }),
]);

export const DEFAULT_ACTIVE_LANES: readonly LaneId[] = Object.freeze([
  'left',
  'mid',
  'right',
] as const);

const SLOT0_LANE_FALLBACK_ORDER: readonly LaneId[] = Object.freeze([
  'left',
  'right',
  'mid',
] as const);

const SLOT1_LANE_FALLBACK_ORDER: readonly LaneId[] = Object.freeze([
  'right',
  'left',
  'mid',
] as const);

export const LANE_LABELS: Readonly<Record<LaneId, string>> = Object.freeze({
  left: '左路',
  mid: '中路',
  right: '右路',
});

const VALID_LANE_SET: ReadonlySet<string> = new Set<LaneId>([
  'left',
  'mid',
  'right',
]);

export const ROLE_LABELS: Readonly<Record<HeroRole, string>> = Object.freeze({
  tank: '坦克',
  fighter: '战士',
  assassin: '刺客',
  mage: '法师',
  marksman: '射手',
  support: '辅助',
});

export const HERO_ARCHETYPE_TAGS: Readonly<Record<HeroId, string>> =
  Object.freeze({
    ironwall: '重盾强控',
    duskbell: '阵地反制',
    tidebreaker: '残血反打',
    nightswallow: '切后斩首',
    starspark: '爆破清潮',
    wayweaver: '跨路控阵',
    windplume: '走A速射',
    lanternkeeper: '护塔无敌',
  });

/**
 * 返回指定英雄的 4 字原创细分定位标签，用于在名册与档案头一眼区分同职业双英雄（如双坦 / 双法）。
 */
export function getHeroArchetypeTag(heroId: HeroId | (string & {})): string {
  if (
    typeof heroId === 'string' &&
    Object.prototype.hasOwnProperty.call(HERO_ARCHETYPE_TAGS, heroId)
  ) {
    return HERO_ARCHETYPE_TAGS[heroId as HeroId];
  }
  return '';
}

export const SKILL_TARGET_FEEL_LABELS: Readonly<Record<SkillTargetType, string>> =
  Object.freeze({
    direction: '方向',
    point: '落点',
    self: '自身',
    enemy_unit: '锁敌',
    ally_or_tower: '友/塔',
  });

const VALID_FORMULA_TONES: ReadonlySet<SkillFormulaTone> = new Set<SkillFormulaTone>([
  'physical',
  'magic',
  'true',
  'shield',
  'heal',
  'utility',
]);

function safeRoleClass(role: unknown): HeroRole | null {
  if (
    typeof role === 'string' &&
    Object.prototype.hasOwnProperty.call(ROLE_LABELS, role)
  ) {
    return role as HeroRole;
  }
  return null;
}

function safeFormulaTone(tone: unknown): SkillFormulaTone {
  if (typeof tone === 'string' && VALID_FORMULA_TONES.has(tone as SkillFormulaTone)) {
    return tone as SkillFormulaTone;
  }
  return 'utility';
}

function resolveSkillCastFeelLabel(def: Pick<SkillDefinition, 'targetType'>): string {
  if (
    typeof def.targetType === 'string' &&
    Object.prototype.hasOwnProperty.call(SKILL_TARGET_FEEL_LABELS, def.targetType)
  ) {
    return SKILL_TARGET_FEEL_LABELS[def.targetType];
  }
  return '指向';
}

function resolveSkillRangeShort(
  def: Pick<SkillDefinition, 'targetType' | 'range' | 'radius'>,
): string {
  if (def.range <= 0) {
    return '全图';
  }
  if (def.targetType === 'self') {
    return def.radius && def.radius > 0
      ? `${formatCompactNumber(def.radius)}码`
      : '强化';
  }
  return `${formatCompactNumber(def.range)}码`;
}

function resolveHeroPrimaryScaling(hero: HeroDefinition): {
  readonly label: '物理' | '法术' | '生命护盾';
  readonly tone: 'physical' | 'magic' | 'shield';
} {
  const skills = Object.values(hero.skills);
  const hasHpRatio = skills.some((sk) => (sk.hpRatio ?? 0) > 0);
  if (hero.role === 'tank' || hasHpRatio) {
    return { label: '生命护盾', tone: 'shield' };
  }
  let adTotal = 0;
  let apTotal = 0;
  for (const sk of skills) {
    adTotal += sk.adRatio ?? 0;
    apTotal += sk.apRatio ?? 0;
  }
  if (
    apTotal > adTotal ||
    (apTotal === 0 && adTotal === 0 && hero.baseStats.abilityPower > 0)
  ) {
    return { label: '法术', tone: 'magic' };
  }
  return { label: '物理', tone: 'physical' };
}

function extractConciseTacticalTakeaway(hero: HeroDefinition): {
  readonly shortText: string;
  readonly fullText: string;
} {
  const rawPrimary =
    (Array.isArray(hero.strengths) && typeof hero.strengths[0] === 'string'
      ? hero.strengths[0].trim()
      : '') || (hero.tradeoff ?? '').trim();
  if (!rawPrimary) {
    return { shortText: '', fullText: '' };
  }
  const firstClause = rawPrimary.split(/[，。；]/)[0]?.trim() || rawPrimary;
  let shortText = firstClause;
  if (shortText.length > 16) {
    const beforeOr = shortText.split('或')[0]?.trim();
    if (beforeOr && beforeOr.length >= 6) {
      shortText = beforeOr;
    }
  }
  const fullText = hero.tradeoff
    ? `优势：${rawPrimary} | 短板：${hero.tradeoff}`
    : rawPrimary;
  return { shortText, fullText };
}

type CompactStatKey = keyof ItemStats;

const COMPACT_STAT_ORDER_BY_CATEGORY: Readonly<
  Record<ItemDefinition['category'], readonly CompactStatKey[]>
> = Object.freeze({
  mobility: Object.freeze([
    'moveSpeed',
    'attackSpeedPct',
    'tenacity',
    'cdr',
    'armor',
    'magicResist',
    'abilityPower',
    'attackDamage',
    'maxHp',
    'maxMana',
    'manaRegen',
  ] as const),
  magic: Object.freeze([
    'abilityPower',
    'magicPen',
    'cdr',
    'maxMana',
    'omnivamp',
    'manaRegen',
    'maxHp',
    'attackDamage',
  ] as const),
  attack: Object.freeze([
    'attackDamage',
    'attackSpeedPct',
    'armorPen',
    'omnivamp',
    'cdr',
    'moveSpeed',
    'maxHp',
  ] as const),
  defense: Object.freeze([
    'maxHp',
    'armor',
    'magicResist',
    'cdr',
    'tenacity',
    'attackDamage',
    'omnivamp',
    'maxMana',
    'moveSpeed',
    'hpRegen',
    'manaRegen',
  ] as const),
  utility: Object.freeze([
    'maxHp',
    'cdr',
    'moveSpeed',
    'maxMana',
    'manaRegen',
    'abilityPower',
    'attackDamage',
    'omnivamp',
    'armor',
    'magicResist',
  ] as const),
});

function formatSingleCompactStatToken(
  key: CompactStatKey,
  val: number,
): string | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  switch (key) {
    case 'attackDamage':
      return `攻击+${formatCompactNumber(val)}`;
    case 'abilityPower':
      return `法强+${formatCompactNumber(val)}`;
    case 'attackSpeedPct':
      return `攻速+${Math.round(val * 100)}%`;
    case 'maxHp':
      return `生命+${formatCompactNumber(val)}`;
    case 'hpRegen':
      return `回血+${formatCompactNumber(val)}`;
    case 'armor':
      return `护甲+${formatCompactNumber(val)}`;
    case 'magicResist':
      return `魔抗+${formatCompactNumber(val)}`;
    case 'maxMana':
      return `法力+${formatCompactNumber(val)}`;
    case 'manaRegen':
      return `回蓝+${formatCompactNumber(val)}`;
    case 'cdr':
      return `冷却+${Math.round(val * 100)}%`;
    case 'moveSpeed':
      return `移速+${formatCompactNumber(val)}`;
    case 'omnivamp':
      return `吸血+${Math.round(val * 100)}%`;
    case 'armorPen':
      return `物穿+${formatCompactNumber(val)}`;
    case 'magicPen':
      return `法穿+${formatCompactNumber(val)}`;
    case 'tenacity':
      return `韧性+${Math.round(val * 100)}%`;
    default:
      return null;
  }
}

/**
 * 为详情出装卡片生成紧凑双核心属性速览（如「生命+280 冷却+10%」），确保 720p 下与「变阵·被动」徽章同行零截断。
 */
export function formatCompactItemStats(
  item: Pick<ItemDefinition, 'category' | 'stats'>,
  maxTokens = 2,
): string {
  const stats = item?.stats;
  if (!stats || typeof stats !== 'object') {
    return '';
  }
  const order =
    COMPACT_STAT_ORDER_BY_CATEGORY[item.category] ??
    COMPACT_STAT_ORDER_BY_CATEGORY.utility;
  const tokens: string[] = [];
  const limit = Math.max(1, Math.floor(maxTokens));
  for (const key of order) {
    const rawVal = stats[key];
    if (rawVal === undefined) {
      continue;
    }
    const token = formatSingleCompactStatToken(key, rawVal);
    if (token) {
      tokens.push(token);
      if (tokens.length >= limit) {
        break;
      }
    }
  }
  return tokens.join(' ');
}

function formatOverviewBuildHint(
  path: HeroBuildPathPreviewViewModel,
  allPaths: readonly HeroBuildPathPreviewViewModel[],
): string {
  if (Array.isArray(path.statHighlights) && path.statHighlights.length > 0) {
    return path.statHighlights
      .slice(0, 2)
      .map((entry) => entry.replace(/\s+\+/g, '+'))
      .join(' ');
  }
  const otherIds = new Set<string>();
  for (const other of allPaths) {
    if (other.id === path.id) {
      continue;
    }
    for (const it of other.items) {
      otherIds.add(it.itemId);
    }
  }
  const exclusive = path.items.find((it) => !otherIds.has(it.itemId));
  if (exclusive) {
    return (exclusive.item.passiveName ?? '').trim() || exclusive.item.name;
  }
  return (path.summary ?? '').trim();
}

export const HERO_DIFFICULTY_LABELS: Readonly<Record<HeroDifficulty, string>> =
  Object.freeze({
    1: '上手极易',
    2: '容易上手',
    3: '中等进阶',
    4: '较高技巧',
    5: '高手专精',
  });

const MAX_DIFFICULTY_STARS = 5;

/**
 * 将英雄上手难度（1~5 星）规整为安全星级视图模型与文案（防御非法/越界输入）。
 */
export function formatDifficultyStars(
  difficulty: number,
): HeroDifficultyViewModel {
  const clamped = Number.isFinite(difficulty)
    ? Math.max(1, Math.min(MAX_DIFFICULTY_STARS, Math.round(difficulty)))
    : 3;
  const level = clamped as HeroDifficulty;
  const empty = MAX_DIFFICULTY_STARS - level;
  return {
    level,
    filled: level,
    empty,
    starsText: `${'★'.repeat(level)}${'☆'.repeat(empty)}`,
    label: HERO_DIFFICULTY_LABELS[level],
  };
}

export const COVERAGE_DIMENSIONS: readonly CoverageDimensionMeta[] =
  Object.freeze([
    Object.freeze({
      id: 'frontline',
      label: '前排承伤',
      shortLabel: '前排',
      roles: Object.freeze(['tank', 'fighter'] as const),
      missingHint: '缺少前排承伤：建议随从编入铁壁、暮钟或断潮客',
    }),
    Object.freeze({
      id: 'dps',
      label: '持续/爆发输出',
      shortLabel: '输出',
      roles: Object.freeze(['marksman', 'assassin', 'mage'] as const),
      missingHint: '缺少持续/爆发输出：建议编入风翎、夜燕、星火术士或织路师',
    }),
    Object.freeze({
      id: 'waveclear',
      label: '群体清潮',
      shortLabel: '清潮',
      roles: Object.freeze(['mage', 'fighter', 'marksman'] as const),
      missingHint: '缺少群体清潮：建议随从编入星火术士、织路师、断潮客或风翎',
    }),
    Object.freeze({
      id: 'control',
      label: '打断控制',
      shortLabel: '控制',
      roles: Object.freeze(['tank', 'assassin', 'mage', 'support'] as const),
      missingHint: '缺少打断控制：建议随从编入铁壁、暮钟、夜燕、星火术士、织路师或灯语者',
    }),
    Object.freeze({
      id: 'sustain',
      label: '保塔续航',
      shortLabel: '续航',
      roles: Object.freeze(['support', 'tank'] as const),
      missingHint: '缺少保塔续航：建议随从编入灯语者、铁壁或暮钟',
    }),
  ]);

export const SQUAD_PRESETS: readonly SquadPreset[] = Object.freeze([
  Object.freeze({
    id: 'balanced_lanes',
    name: '稳健三路守线',
    tagline: '五维完备 · 远程主控配前排清潮',
    mainHeroId: 'windplume',
    companionHeroIds: Object.freeze(['ironwall', 'starspark'] as const),
    companionLanes: Object.freeze(['left', 'right'] as const),
  }),
  Object.freeze({
    id: 'fortress_sustain',
    name: '高压护塔持久',
    tagline: '双前排抗压 · 守火护塔硬吃首领波',
    mainHeroId: 'tidebreaker',
    companionHeroIds: Object.freeze(['ironwall', 'lanternkeeper'] as const),
    companionLanes: Object.freeze(['left', 'right'] as const),
  }),
  Object.freeze({
    id: 'dual_carry_roam',
    name: '双核游走斩首',
    tagline: '高机动定点斩杀 · 星火清潮保续航',
    mainHeroId: 'nightswallow',
    companionHeroIds: Object.freeze(['starspark', 'lanternkeeper'] as const),
    companionLanes: Object.freeze(['left', 'right'] as const),
  }),
]);

function isCanonicalHero(raw: unknown): raw is HeroId {
  return (
    typeof raw === 'string' && Object.prototype.hasOwnProperty.call(HERO_MAP, raw)
  );
}

function isValidLane(raw: unknown): raw is LaneId {
  return typeof raw === 'string' && VALID_LANE_SET.has(raw);
}

/**
 * 清洗并去重地图生效分路，按 ['left', 'mid', 'right'] 规范顺序输出；未传、为空或全非法时回退三路。
 */
export function normalizeActiveLanes(
  lanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): readonly LaneId[] {
  if (!Array.isArray(lanes) || lanes.length === 0) {
    return [...DEFAULT_ACTIVE_LANES];
  }
  const seen = new Set<LaneId>();
  for (const raw of lanes) {
    if (isValidLane(raw)) {
      seen.add(raw);
    }
  }
  if (seen.size === 0) {
    return [...DEFAULT_ACTIVE_LANES];
  }
  return DEFAULT_ACTIVE_LANES.filter((lane) => seen.has(lane));
}

function isTwinWingLanes(
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): boolean {
  const normalized = normalizeActiveLanes(activeLanes);
  return (
    normalized.length === 2 &&
    normalized[0] === 'left' &&
    normalized[1] === 'right'
  );
}

/**
 * 按当前地图生效分路解析预设的展示名称（双翼模式下将 balanced_lanes 显示为「稳健双翼守线」，
 * 不修改 SQUAD_PRESETS 原对象与 preset.id，严守引用相等契约）。
 */
export function resolvePresetDisplayName(
  preset: Pick<SquadPreset, 'id' | 'name'>,
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): string {
  if (preset.id === 'balanced_lanes' && isTwinWingLanes(activeLanes)) {
    return '稳健双翼守线';
  }
  return preset.name;
}

function areLaneListsEqual(
  a: readonly LaneId[],
  b: readonly LaneId[],
): boolean {
  return a.length === b.length && a.every((lane, idx) => lane === b[idx]);
}

function pickFallbackLane(
  activeLanes: readonly LaneId[],
  preferenceOrder: readonly LaneId[],
  avoid?: LaneId,
): LaneId {
  const activeSet = new Set<LaneId>(activeLanes);
  for (const candidate of preferenceOrder) {
    if (activeSet.has(candidate) && candidate !== avoid) {
      return candidate;
    }
  }
  for (const candidate of preferenceOrder) {
    if (activeSet.has(candidate)) {
      return candidate;
    }
  }
  return activeLanes[0]!;
}

function sanitizeSkillTab(raw: unknown): InspectedSkillSlot {
  if (raw === 'F') {
    return 'W';
  }
  if (typeof raw === 'string' && VALID_SKILL_TAB_SET.has(raw)) {
    return raw as InspectedSkillSlot;
  }
  return 'Q';
}

function safeSlotClass(slot: SquadSlot | null | undefined): SquadSlot | null {
  if (slot === 'main' || slot === 'companion1' || slot === 'companion2') {
    return slot;
  }
  return null;
}

function cloneSelection(selection: SquadSelection): SquadSelection {
  return {
    mainHeroId: selection.mainHeroId,
    companionHeroIds: [
      selection.companionHeroIds[0],
      selection.companionHeroIds[1],
    ],
    companionLanes: [selection.companionLanes[0], selection.companionLanes[1]],
    ...(selection.mainBuildPathId !== undefined
      ? { mainBuildPathId: selection.mainBuildPathId }
      : {}),
  };
}

function areSquadCompositionsEqual(
  a: SquadSelection,
  b: SquadSelection,
): boolean {
  return (
    a.mainHeroId === b.mainHeroId &&
    a.companionHeroIds[0] === b.companionHeroIds[0] &&
    a.companionHeroIds[1] === b.companionHeroIds[1] &&
    a.companionLanes[0] === b.companionLanes[0] &&
    a.companionLanes[1] === b.companionLanes[1]
  );
}

function areSelectionsEqual(a: SquadSelection, b: SquadSelection): boolean {
  return (
    areSquadCompositionsEqual(a, b) &&
    (a.mainBuildPathId ?? undefined) === (b.mainBuildPathId ?? undefined)
  );
}

function resolveValidBuildPathIdForHero(
  heroId: HeroId,
  rawBuildPathId?: string | null,
): string | undefined {
  if (typeof rawBuildPathId !== 'string') {
    return undefined;
  }
  const trimmed = rawBuildPathId.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const paths = getHeroBuildPaths(HERO_MAP[heroId]);
  return paths.some((p) => p.id === trimmed) ? trimmed : undefined;
}

function buildHeroBuildPathPreviews(
  heroDef: HeroDefinition,
): readonly HeroBuildPathPreviewViewModel[] {
  return getHeroBuildPaths(heroDef).map((path) => {
    const synergyDoctrineLabels: string[] = [];
    const rawDoctrines: readonly BattlefieldDoctrineId[] = Array.isArray(
      path.synergyDoctrines,
    )
      ? path.synergyDoctrines
      : [];
    for (const docId of rawDoctrines) {
      if (Object.prototype.hasOwnProperty.call(DOCTRINE_CONFIGS, docId)) {
        const label = DOCTRINE_CONFIGS[docId].label;
        if (label && !synergyDoctrineLabels.includes(label)) {
          synergyDoctrineLabels.push(label);
        }
      }
    }
    return {
      id: path.id,
      name: path.name,
      playstyleTag: path.playstyleTag,
      accentColor: sanitizeHexColor(
        path.accentColor ?? heroDef.signatureColor,
        DEFAULT_BRASS_COLOR,
      ),
      summary: path.summary,
      statHighlights: formatBuildPathStatHighlights(heroDef, path.items, 4),
      synergyDoctrineLabels,
      items: buildHeroRecommendedItems(heroDef, path.items),
    };
  });
}

function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) {
    return '0';
  }
  return Number.isInteger(val)
    ? String(val)
    : val.toFixed(1).replace(/\.0$/, '');
}

function formatSeries(values: readonly number[], suffix = ''): string {
  if (values.length === 0) {
    return `0${suffix}`;
  }
  const allEqual = values.every((v) => v === values[0]);
  if (allEqual) {
    return `${formatCompactNumber(values[0]!)}${suffix}`;
  }
  return `${values.map(formatCompactNumber).join('/')}${suffix}`;
}

/**
 * 清洗并去重任意合法/脏编队入参，始终保证输出 3 名互不重复的规范英雄与 2 条合法随从分路。
 */
export function sanitizeSquadSelection(
  input?: Pick<
    HeroSelectInput,
    'mainHeroId' | 'companionHeroIds' | 'companionLanes' | 'activeLanes' | 'mainBuildPathId'
  >,
): SquadSelection {
  const mainHeroId: HeroId = isCanonicalHero(input?.mainHeroId)
    ? input.mainHeroId
    : DEFAULT_MAIN_HERO_ID;

  const used = new Set<HeroId>([mainHeroId]);
  const rawCompanions = Array.isArray(input?.companionHeroIds)
    ? input.companionHeroIds
    : [];

  // 第一轮：优先保留各随从槽位中本身合法且不重复的英雄，避免误移动另一槽位的合法配置
  const resolved: [HeroId | null, HeroId | null] = [null, null];
  for (let i = 0; i < 2; i += 1) {
    const candidate = rawCompanions[i];
    if (isCanonicalHero(candidate) && !used.has(candidate)) {
      resolved[i] = candidate;
      used.add(candidate);
    }
  }

  // 第二轮：按默认推荐池顺序为缺失或重复槽位补齐互不重复的规范英雄
  for (let i = 0; i < 2; i += 1) {
    if (resolved[i] !== null) {
      continue;
    }
    const nextHero =
      COMPANION_FALLBACK_ORDER.find((id) => !used.has(id)) ??
      FALLBACK_HERO_ORDER.find((id) => !used.has(id)) ??
      HERO_LIST[0]!.id;
    resolved[i] = nextHero;
    used.add(nextHero);
  }

  const activeLanes = normalizeActiveLanes(input?.activeLanes);
  const activeLaneSet = new Set<LaneId>(activeLanes);
  const rawLanes = Array.isArray(input?.companionLanes)
    ? input.companionLanes
    : [];
  const rawLane0 = rawLanes[0];
  const rawLane1 = rawLanes[1];
  const valid0 = isValidLane(rawLane0) && activeLaneSet.has(rawLane0);
  const valid1 = isValidLane(rawLane1) && activeLaneSet.has(rawLane1);
  let lane0: LaneId;
  let lane1: LaneId;
  if (valid0 && valid1) {
    lane0 = rawLane0;
    lane1 = rawLane1;
  } else if (valid0) {
    lane0 = rawLane0;
    lane1 = pickFallbackLane(activeLanes, SLOT1_LANE_FALLBACK_ORDER, lane0);
  } else if (valid1) {
    lane1 = rawLane1;
    lane0 = pickFallbackLane(activeLanes, SLOT0_LANE_FALLBACK_ORDER, lane1);
  } else {
    lane0 = activeLanes[0]!;
    lane1 = activeLanes[activeLanes.length - 1]!;
  }

  const validMainBuildPathId = resolveValidBuildPathIdForHero(
    mainHeroId,
    input?.mainBuildPathId,
  );

  return {
    mainHeroId,
    companionHeroIds: [resolved[0]!, resolved[1]!],
    companionLanes: [lane0, lane1],
    ...(validMainBuildPathId !== undefined
      ? { mainBuildPathId: validMainBuildPathId }
      : {}),
  };
}

/**
 * 将指定英雄编入主控 / 随从1 / 随从2；若该英雄已在另一槽位则自动互换位置，绝不重复。
 */
export function assignHeroToSlot(
  selection: SquadSelection,
  heroId: HeroId | (string & {}),
  targetSlot: SquadSlot,
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): SquadSelection {
  const clean = sanitizeSquadSelection({
    ...selection,
    activeLanes,
  });
  if (!isCanonicalHero(heroId)) {
    return clean;
  }

  const main = clean.mainHeroId;
  const [comp1, comp2] = clean.companionHeroIds;
  const lanes: readonly [LaneId, LaneId] = [
    clean.companionLanes[0],
    clean.companionLanes[1],
  ];

  const keepMainBuildPath =
    clean.mainBuildPathId !== undefined
      ? { mainBuildPathId: clean.mainBuildPathId }
      : {};

  switch (targetSlot) {
    case 'main': {
      if (heroId === main) {
        return clean;
      }
      if (heroId === comp1) {
        return {
          mainHeroId: comp1,
          companionHeroIds: [main, comp2],
          companionLanes: lanes,
        };
      }
      if (heroId === comp2) {
        return {
          mainHeroId: comp2,
          companionHeroIds: [comp1, main],
          companionLanes: lanes,
        };
      }
      return {
        mainHeroId: heroId,
        companionHeroIds: [comp1, comp2],
        companionLanes: lanes,
      };
    }
    case 'companion1': {
      if (heroId === comp1) {
        return clean;
      }
      if (heroId === main) {
        return {
          mainHeroId: comp1,
          companionHeroIds: [main, comp2],
          companionLanes: lanes,
        };
      }
      if (heroId === comp2) {
        return {
          mainHeroId: main,
          companionHeroIds: [comp2, comp1],
          companionLanes: lanes,
          ...keepMainBuildPath,
        };
      }
      return {
        mainHeroId: main,
        companionHeroIds: [heroId, comp2],
        companionLanes: lanes,
        ...keepMainBuildPath,
      };
    }
    case 'companion2': {
      if (heroId === comp2) {
        return clean;
      }
      if (heroId === main) {
        return {
          mainHeroId: comp2,
          companionHeroIds: [comp1, main],
          companionLanes: lanes,
        };
      }
      if (heroId === comp1) {
        return {
          mainHeroId: main,
          companionHeroIds: [comp2, comp1],
          companionLanes: lanes,
          ...keepMainBuildPath,
        };
      }
      return {
        mainHeroId: main,
        companionHeroIds: [comp1, heroId],
        companionLanes: lanes,
        ...keepMainBuildPath,
      };
    }
    default:
      return clean;
  }
}

/**
 * 为当前主控英雄设置开局预设出装路线 ID；若 ID 不属于当前主控英雄的合法路线则保持不变。
 */
export function setMainBuildPath(
  selection: SquadSelection,
  buildPathId: string,
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): SquadSelection {
  const clean = sanitizeSquadSelection({
    ...selection,
    activeLanes,
  });
  const validId = resolveValidBuildPathIdForHero(clean.mainHeroId, buildPathId);
  if (validId === undefined) {
    return clean;
  }
  return {
    mainHeroId: clean.mainHeroId,
    companionHeroIds: [clean.companionHeroIds[0], clean.companionHeroIds[1]],
    companionLanes: [clean.companionLanes[0], clean.companionLanes[1]],
    mainBuildPathId: validId,
  };
}

/**
 * 调整指定随从（0 = 随从1，1 = 随从2）的开局防守分路（受 activeLanes 约束，默认左/中/右路）。
 */
export function setCompanionLane(
  selection: SquadSelection,
  companionIndex: CompanionIndex,
  lane: LaneId | (string & {}),
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): SquadSelection {
  const normalizedActiveLanes = normalizeActiveLanes(activeLanes);
  const clean = sanitizeSquadSelection({
    ...selection,
    activeLanes: normalizedActiveLanes,
  });
  if (
    (companionIndex !== 0 && companionIndex !== 1) ||
    !isValidLane(lane) ||
    !normalizedActiveLanes.includes(lane)
  ) {
    return clean;
  }
  const nextLanes: [LaneId, LaneId] = [
    clean.companionLanes[0],
    clean.companionLanes[1],
  ];
  if (companionIndex === 0) {
    nextLanes[0] = lane;
  } else {
    nextLanes[1] = lane;
  }
  return {
    mainHeroId: clean.mainHeroId,
    companionHeroIds: [clean.companionHeroIds[0], clean.companionHeroIds[1]],
    companionLanes: nextLanes,
    ...(clean.mainBuildPathId !== undefined
      ? { mainBuildPathId: clean.mainBuildPathId }
      : {}),
  };
}

/**
 * 根据预设 ID 生成对应的推荐 3 人编队配置；未知 ID 返回 null。
 */
export function applySquadPreset(
  presetId: SquadPresetId | (string & {}),
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): SquadSelection | null {
  const preset = SQUAD_PRESETS.find((entry) => entry.id === presetId);
  if (!preset) {
    return null;
  }
  return sanitizeSquadSelection({
    mainHeroId: preset.mainHeroId,
    companionHeroIds: preset.companionHeroIds,
    companionLanes: preset.companionLanes,
    activeLanes,
  });
}

/**
 * 以指定英雄为主控，一键生成其「推荐搭配」对应的 3 人编队与分路配置；未知 ID 返回 null。
 */
export function applyHeroRecommendedPairing(
  heroId: HeroId | (string & {}),
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): SquadSelection | null {
  if (!isCanonicalHero(heroId)) {
    return null;
  }
  const hero = HERO_MAP[heroId];
  return sanitizeSquadSelection({
    mainHeroId: hero.id,
    companionHeroIds: hero.recommendedPairing.companionHeroIds,
    companionLanes: hero.recommendedPairing.companionLanes,
    activeLanes,
  });
}

function isPairingActiveInSquad(
  selection: SquadSelection,
  mainHeroId: HeroId,
  companions: readonly [HeroId, HeroId],
  lanes: readonly [LaneId, LaneId],
): boolean {
  if (selection.mainHeroId !== mainHeroId) {
    return false;
  }
  const [c0, c1] = selection.companionHeroIds;
  const [l0, l1] = selection.companionLanes;
  const exactOrder =
    c0 === companions[0] &&
    l0 === lanes[0] &&
    c1 === companions[1] &&
    l1 === lanes[1];
  const swappedOrder =
    c0 === companions[1] &&
    l0 === lanes[1] &&
    c1 === companions[0] &&
    l1 === lanes[0];
  return exactOrder || swappedOrder;
}

function buildHeroRecommendedPairingViewModel(
  heroDef: HeroDefinition,
  selection: SquadSelection,
  activeLanes: readonly LaneId[],
): HeroRecommendedPairingViewModel {
  const resolved = sanitizeSquadSelection({
    mainHeroId: heroDef.id,
    companionHeroIds: heroDef.recommendedPairing.companionHeroIds,
    companionLanes: heroDef.recommendedPairing.companionLanes,
    activeLanes,
  });
  const comp0Def = HERO_MAP[resolved.companionHeroIds[0]];
  const comp1Def = HERO_MAP[resolved.companionHeroIds[1]];
  const lane0 = resolved.companionLanes[0];
  const lane1 = resolved.companionLanes[1];

  const companions: readonly [
    HeroRecommendedCompanionViewModel,
    HeroRecommendedCompanionViewModel,
  ] = [
    {
      heroId: comp0Def.id,
      name: comp0Def.name,
      roleLabel: ROLE_LABELS[comp0Def.role],
      lane: lane0,
      laneLabel: LANE_LABELS[lane0],
      signatureColor: sanitizeHexColor(
        comp0Def.signatureColor,
        DEFAULT_BRASS_COLOR,
      ),
      accentColor: sanitizeHexColor(comp0Def.accentColor, DEFAULT_IVORY_COLOR),
    },
    {
      heroId: comp1Def.id,
      name: comp1Def.name,
      roleLabel: ROLE_LABELS[comp1Def.role],
      lane: lane1,
      laneLabel: LANE_LABELS[lane1],
      signatureColor: sanitizeHexColor(
        comp1Def.signatureColor,
        DEFAULT_BRASS_COLOR,
      ),
      accentColor: sanitizeHexColor(comp1Def.accentColor, DEFAULT_IVORY_COLOR),
    },
  ];

  return {
    mainHeroId: heroDef.id,
    companions,
    synergyReason: heroDef.recommendedPairing.synergyReason,
    summaryNames: `${comp0Def.name} + ${comp1Def.name}`,
    isActiveInSquad: isPairingActiveInSquad(
      selection,
      heroDef.id,
      resolved.companionHeroIds,
      resolved.companionLanes,
    ),
  };
}

/**
 * 评估当前 3 人编队对 5 大职责维度的覆盖情况，输出覆率评分与缺失告警提示。
 */
export function analyzeSquadCoverage(
  heroIds: readonly (HeroId | (string & {}))[],
  activeLanes?: readonly (LaneId | (string & {}) | null | undefined)[] | null,
): SquadCoverageViewModel {
  const safeIds = Array.isArray(heroIds) ? heroIds : [];
  const uniqueHeroes: HeroDefinition[] = [];
  const seen = new Set<HeroId>();
  for (const rawId of safeIds) {
    if (isCanonicalHero(rawId) && !seen.has(rawId)) {
      seen.add(rawId);
      uniqueHeroes.push(HERO_MAP[rawId]);
    }
  }

  const dimensions: CoverageDimensionViewModel[] = COVERAGE_DIMENSIONS.map(
    (meta) => {
      const roleSet = new Set<HeroRole>(meta.roles);
      const matched = uniqueHeroes.filter((hero) => roleSet.has(hero.role));
      const covered = matched.length > 0;
      return {
        id: meta.id,
        label: meta.label,
        shortLabel: meta.shortLabel,
        roles: meta.roles,
        covered,
        coveredByHeroIds: matched.map((h) => h.id),
        coveredByHeroNames: matched.map((h) => h.name),
        missingHint: covered ? null : meta.missingHint,
      };
    },
  );

  const missingDimensions = dimensions.filter((d) => !d.covered);
  const warnings = missingDimensions
    .map((d) => d.missingHint)
    .filter((hint): hint is string => hint !== null);
  const totalCount = dimensions.length;
  const coveredCount = totalCount - missingDimensions.length;
  const scorePercent =
    totalCount > 0 ? Math.round((coveredCount / totalCount) * 100) : 0;

  let grade: CoverageGrade;
  let summaryText: string;
  if (coveredCount === totalCount) {
    grade = 'complete';
    summaryText = isTwinWingLanes(activeLanes)
      ? '五维职责完备 · 双翼争坛攻守均衡'
      : '五维职责完备 · 三路守垣攻守均衡';
  } else if (coveredCount === totalCount - 1) {
    grade = 'balanced';
    summaryText = warnings[0] ?? '阵容存在单项职责空缺';
  } else {
    grade = 'warning';
    summaryText = warnings.join('；');
  }

  return {
    dimensions,
    coveredCount,
    totalCount,
    scorePercent,
    grade,
    summaryText,
    missingDimensions,
    warnings,
  };
}

/**
 * 构建单个英雄的 4 件核心推荐成品出装及一行「基础件A + 基础件B + 合成费」路线。
 */
export function buildHeroRecommendedItems(
  heroDef: HeroDefinition,
  itemIds: readonly string[] = heroDef.recommendedItems,
): readonly HeroRecommendedItemViewModel[] {
  const results: HeroRecommendedItemViewModel[] = [];
  for (const rawId of itemIds) {
    const item = getItemDefinition(rawId);
    if (!item) {
      continue;
    }
    const components: RecommendedRecipeComponent[] = [];
    for (const compId of item.recipe) {
      const compDef = getItemDefinition(compId);
      if (compDef) {
        components.push({
          itemId: compDef.id as ItemId,
          name: compDef.name,
          cost: compDef.cost,
        });
      }
    }

    const routeParts = components.map(
      (comp) => `${comp.name}(${comp.cost})`,
    );
    if (item.combineCost > 0) {
      routeParts.push(`合成费 ${item.combineCost}g`);
    }
    const routeText =
      routeParts.length > 0 ? routeParts.join(' + ') : `直购 ${item.cost}g`;

    const statLabels = formatItemStats(item.stats);
    const statSummary =
      formatCompactItemStats(item, 2) ||
      statLabels
        .slice(0, 2)
        .map((s) => s.replace(/\s+\+/g, '+'))
        .join(' ');

    results.push({
      itemId: item.id as ItemId,
      item,
      accentColor: sanitizeHexColor(item.accentColor, DEFAULT_BRASS_COLOR),
      components,
      combineCost: item.combineCost,
      totalCost: item.cost,
      routeText,
      statLabels,
      statSummary,
    });
  }
  return results;
}

function buildHeroSkills(heroDef: HeroDefinition): readonly HeroSkillViewModel[] {
  return ACTIVE_SKILL_SLOTS.map((slot) => {
    const def = heroDef.skills[slot];
    const keyLabel = SKILL_KEY_LABEL[slot];
    const firstMana = def.manaCost[0] ?? 0;
    const firstCd = def.cooldown[0] ?? 0;
    const rangeLabel =
      def.range <= 0
        ? def.radius && def.radius > 0
          ? `全图友军 · 塔圈 ${def.radius}`
          : '全图生效'
        : def.targetType === 'self'
          ? def.radius && def.radius > 0
            ? `自身范围 ${def.radius}`
            : '自身强化'
          : `射程 ${def.range}`;
    const unlockLabel =
      slot === 'R'
        ? `Lv.${def.unlockLevel} 大招`
        : def.unlockLevel > 1
          ? `Lv.${def.unlockLevel} 解锁`
          : '开局可用';

    const formula = formatSkillFormula(def);
    const castFeelLabel = resolveSkillCastFeelLabel(def);
    const rangeShort = resolveSkillRangeShort(def);

    return {
      slot,
      keyLabel,
      def,
      manaCostShort: `${formatCompactNumber(firstMana)}蓝`,
      manaCostFull: formatSeries(def.manaCost),
      cooldownShort: `${formatCompactNumber(firstCd)}s`,
      cooldownFull: formatSeries(def.cooldown, 's'),
      castFeelLabel,
      rangeShort,
      rangeLabel,
      unlockLabel,
      formulaText: formula.formulaText,
      formulaTone: formula.tone,
    };
  });
}

function resolveMatchingPresetId(
  selection: SquadSelection,
  activeLanes: readonly LaneId[],
): SquadPresetId | null {
  for (const preset of SQUAD_PRESETS) {
    const normalized = sanitizeSquadSelection({
      mainHeroId: preset.mainHeroId,
      companionHeroIds: preset.companionHeroIds,
      companionLanes: preset.companionLanes,
      activeLanes,
    });
    if (areSquadCompositionsEqual(normalized, selection)) {
      return preset.id;
    }
  }
  return null;
}

function describeSlotAssignment(
  slot: SquadSlot | null,
  lane: LaneId | null,
): string | null {
  if (slot === 'main') {
    return '主控';
  }
  if (slot === 'companion1') {
    return `随从1·${LANE_LABELS[lane ?? 'left']}`;
  }
  if (slot === 'companion2') {
    return `随从2·${LANE_LABELS[lane ?? 'right']}`;
  }
  return null;
}

/**
 * 构建「1 主控 + 2 随从」英雄选择与开局编队完整 ViewModel（纯函数，无 DOM 依赖）。
 */
export function buildHeroSelectViewModel(
  input: HeroSelectInput = {},
): HeroSelectViewModel {
  const activeLanes = normalizeActiveLanes(input?.activeLanes);
  const selection = sanitizeSquadSelection(input);
  const { mainHeroId, companionHeroIds, companionLanes } = selection;
  const inspectedHeroId: HeroId = isCanonicalHero(input?.inspectedHeroId)
    ? input.inspectedHeroId
    : mainHeroId;

  function findSlotForHero(heroId: HeroId): {
    slot: SquadSlot | null;
    lane: LaneId | null;
  } {
    if (heroId === mainHeroId) {
      return { slot: 'main', lane: null };
    }
    if (heroId === companionHeroIds[0]) {
      return { slot: 'companion1', lane: companionLanes[0] };
    }
    if (heroId === companionHeroIds[1]) {
      return { slot: 'companion2', lane: companionLanes[1] };
    }
    return { slot: null, lane: null };
  }

  const roster: HeroRosterCardViewModel[] = HERO_LIST.map((hero) => {
    const { slot, lane } = findSlotForHero(hero.id);
    const diff = formatDifficultyStars(hero.difficulty);
    const pairing = buildHeroRecommendedPairingViewModel(
      hero,
      selection,
      activeLanes,
    );
    return {
      hero,
      heroId: hero.id,
      roleLabel: ROLE_LABELS[hero.role],
      archetypeTag: getHeroArchetypeTag(hero.id),
      oneLineRole: hero.oneLineRole,
      difficulty: diff.level,
      difficultyStars: diff.starsText,
      difficultyLabel: diff.label,
      isBeginnerRecommended:
        BEGINNER_RECOMMENDED_HERO_IDS.includes(hero.id) || diff.level === 1,
      recommendedPairingNames: pairing.summaryNames,
      signatureColor: sanitizeHexColor(hero.signatureColor, DEFAULT_BRASS_COLOR),
      accentColor: sanitizeHexColor(hero.accentColor, DEFAULT_IVORY_COLOR),
      assignedSlot: slot,
      assignedLane: lane,
      slotBadgeText: describeSlotAssignment(slot, lane),
      isInspected: hero.id === inspectedHeroId,
    };
  });

  const inspectedDef = HERO_MAP[inspectedHeroId];
  const inspectedAssignment = findSlotForHero(inspectedHeroId);
  const inspectedDiff = formatDifficultyStars(inspectedDef.difficulty);
  const inspectedPairing = buildHeroRecommendedPairingViewModel(
    inspectedDef,
    selection,
    activeLanes,
  );
  const inspectedHero: InspectedHeroViewModel = {
    hero: inspectedDef,
    heroId: inspectedDef.id,
    roleLabel: ROLE_LABELS[inspectedDef.role],
    archetypeTag: getHeroArchetypeTag(inspectedDef.id),
    oneLineRole: inspectedDef.oneLineRole,
    difficulty: inspectedDiff.level,
    difficultyStars: inspectedDiff.starsText,
    difficultyLabel: inspectedDiff.label,
    isBeginnerRecommended:
      BEGINNER_RECOMMENDED_HERO_IDS.includes(inspectedDef.id) ||
      inspectedDiff.level === 1,
    recommendedPairing: inspectedPairing,
    signatureColor: sanitizeHexColor(
      inspectedDef.signatureColor,
      DEFAULT_BRASS_COLOR,
    ),
    accentColor: sanitizeHexColor(inspectedDef.accentColor, DEFAULT_IVORY_COLOR),
    assignedSlot: inspectedAssignment.slot,
    assignedLane: inspectedAssignment.lane,
    slotLabel:
      describeSlotAssignment(
        inspectedAssignment.slot,
        inspectedAssignment.lane,
      ) ?? '未编入阵容',
    passive: inspectedDef.passive,
    skills: buildHeroSkills(inspectedDef),
    recommendedItems: buildHeroRecommendedItems(inspectedDef),
    buildPaths: buildHeroBuildPathPreviews(inspectedDef),
  };

  const mainDef = HERO_MAP[mainHeroId];
  const comp1Def = HERO_MAP[companionHeroIds[0]];
  const comp2Def = HERO_MAP[companionHeroIds[1]];
  const mainBuildPaths =
    mainHeroId === inspectedHeroId
      ? inspectedHero.buildPaths
      : buildHeroBuildPathPreviews(mainDef);
  const resolvedMainBuildPath =
    (selection.mainBuildPathId !== undefined
      ? mainBuildPaths.find((p) => p.id === selection.mainBuildPathId)
      : undefined) ??
    mainBuildPaths[0] ??
    null;
  const mainBuildPathId = resolvedMainBuildPath?.id ?? null;
  const mainBuildPathName = resolvedMainBuildPath?.name ?? null;

  const squadMembers: readonly [
    SquadMemberViewModel,
    SquadMemberViewModel,
    SquadMemberViewModel,
  ] = [
    {
      slot: 'main',
      slotTitle: '主控英雄',
      companionIndex: null,
      lane: null,
      laneLabel: '全路游走',
      hero: mainDef,
      heroId: mainDef.id,
      roleLabel: ROLE_LABELS[mainDef.role],
      signatureColor: sanitizeHexColor(
        mainDef.signatureColor,
        DEFAULT_BRASS_COLOR,
      ),
      accentColor: sanitizeHexColor(mainDef.accentColor, DEFAULT_IVORY_COLOR),
      isInspected: mainDef.id === inspectedHeroId,
    },
    {
      slot: 'companion1',
      slotTitle: '随从 1',
      companionIndex: 0,
      lane: companionLanes[0],
      laneLabel: LANE_LABELS[companionLanes[0]],
      hero: comp1Def,
      heroId: comp1Def.id,
      roleLabel: ROLE_LABELS[comp1Def.role],
      signatureColor: sanitizeHexColor(
        comp1Def.signatureColor,
        DEFAULT_BRASS_COLOR,
      ),
      accentColor: sanitizeHexColor(comp1Def.accentColor, DEFAULT_IVORY_COLOR),
      isInspected: comp1Def.id === inspectedHeroId,
    },
    {
      slot: 'companion2',
      slotTitle: '随从 2',
      companionIndex: 1,
      lane: companionLanes[1],
      laneLabel: LANE_LABELS[companionLanes[1]],
      hero: comp2Def,
      heroId: comp2Def.id,
      roleLabel: ROLE_LABELS[comp2Def.role],
      signatureColor: sanitizeHexColor(
        comp2Def.signatureColor,
        DEFAULT_BRASS_COLOR,
      ),
      accentColor: sanitizeHexColor(comp2Def.accentColor, DEFAULT_IVORY_COLOR),
      isInspected: comp2Def.id === inspectedHeroId,
    },
  ];

  const hasDuplicateCompanionLane =
    activeLanes.length > 1 && companionLanes[0] === companionLanes[1];
  let laneDeployNote: string;
  if (hasDuplicateCompanionLane) {
    const sharedLabel = LANE_LABELS[companionLanes[0]];
    const uncoveredLanes = activeLanes.filter(
      (lane) => lane !== companionLanes[0],
    );
    laneDeployNote =
      uncoveredLanes.length === 1
        ? `双随从同守${sharedLabel} · ${LANE_LABELS[uncoveredLanes[0]!]}需主控留意`
        : `双随从同守${sharedLabel} · 其余两路需主控留意`;
  } else {
    const mainTag = mainBuildPathName
      ? `${mainDef.name}主控(${mainBuildPathName})`
      : `${mainDef.name}主控`;
    laneDeployNote = `${mainTag} · ${comp1Def.name}(${LANE_LABELS[companionLanes[0]]}) · ${comp2Def.name}(${LANE_LABELS[companionLanes[1]]})`;
  }

  const coverage = analyzeSquadCoverage(
    [mainHeroId, companionHeroIds[0], companionHeroIds[1]],
    activeLanes,
  );

  const activeLaneSet = new Set<LaneId>(activeLanes);
  const presets: readonly SquadPreset[] = SQUAD_PRESETS.every(
    (preset) =>
      activeLaneSet.has(preset.companionLanes[0]) &&
      activeLaneSet.has(preset.companionLanes[1]),
  )
    ? SQUAD_PRESETS
    : SQUAD_PRESETS.map((preset) => {
        const normalized = sanitizeSquadSelection({
          mainHeroId: preset.mainHeroId,
          companionHeroIds: preset.companionHeroIds,
          companionLanes: preset.companionLanes,
          activeLanes,
        });
        return {
          ...preset,
          companionLanes: normalized.companionLanes,
        };
      });

  return {
    mainHeroId,
    companionHeroIds,
    companionLanes,
    activeLanes,
    inspectedHeroId,
    selection,
    activePresetId: resolveMatchingPresetId(selection, activeLanes),
    mainBuildPaths,
    mainBuildPathId,
    mainBuildPathName,
    roster,
    inspectedHero,
    squadMembers,
    hasDuplicateCompanionLane,
    laneDeployNote,
    coverage,
    presets,
  };
}

function renderAstrolabeEmblemSvg(): string {
  return `<svg viewBox="0 0 36 36" aria-hidden="true">
    <circle cx="18" cy="18" r="14" fill="none" stroke="#d8a24a" stroke-width="1.4" stroke-dasharray="4 3"/>
    <polygon points="18,4 21.5,14.5 32,18 21.5,21.5 18,32 14.5,21.5 4,18 14.5,14.5" fill="#d8a24a" fill-opacity="0.26" stroke="#fff3d1" stroke-width="1.3"/>
    <circle cx="18" cy="18" r="3" fill="#f2b84b"/>
  </svg>`;
}

function renderDifficultyStarsHtml(difficulty: number): string {
  const diff = formatDifficultyStars(difficulty);
  const onStars = '★'.repeat(diff.filled);
  const offStars = diff.empty > 0 ? '☆'.repeat(diff.empty) : '';
  return `<span class="bl-hs-stars" aria-hidden="true"><span class="bl-hs-stars-on">${onStars}</span>${offStars ? `<span class="bl-hs-stars-off">${offStars}</span>` : ''}</span>`;
}

export function renderHeroSelectHeaderHtml(vm: HeroSelectViewModel): string {
  const activePreset = vm.presets.find((p) => p.id === vm.activePresetId);
  let isBeginnerDefaultSquad = false;
  if (
    BEGINNER_RECOMMENDED_HERO_IDS.includes(vm.mainHeroId) &&
    isCanonicalHero(vm.mainHeroId)
  ) {
    const beginnerPairing = sanitizeSquadSelection({
      mainHeroId: vm.mainHeroId,
      companionHeroIds: HERO_MAP[vm.mainHeroId].recommendedPairing.companionHeroIds,
      companionLanes: HERO_MAP[vm.mainHeroId].recommendedPairing.companionLanes,
      activeLanes: vm.activeLanes,
    });
    isBeginnerDefaultSquad = isPairingActiveInSquad(
      vm.selection,
      vm.mainHeroId,
      beginnerPairing.companionHeroIds,
      beginnerPairing.companionLanes,
    );
  }
  const presetTag = activePreset
    ? `<span class="bl-hs-header-pill bl-hs-header-pill--gold">预设：${escapeHtml(resolvePresetDisplayName(activePreset, vm.activeLanes))}</span>`
    : isBeginnerDefaultSquad
      ? '<span class="bl-hs-header-pill bl-hs-header-pill--beginner">新手推荐编队</span>'
      : '<span class="bl-hs-header-pill">自定义编队</span>';

  return `
    <div class="bl-hs-brand">
      <div class="bl-hs-brand-emblem">${renderAstrolabeEmblemSvg()}</div>
      <div class="bl-hs-brand-copy">
        <div class="bl-hs-brand-row">
          <h1 class="bl-hs-title">烽垣三路 · 出征编队</h1>
          ${presetTag}
        </div>
        <span class="bl-hs-subtitle bl-hs-pick-steps" data-testid="pick-flow-steps"><strong>①</strong> 选主控看定位与星级 <span class="bl-hs-step-arrow" aria-hidden="true">→</span> <strong>②</strong> 配 2 随从与分路（可一键套用搭配） <span class="bl-hs-step-arrow" aria-hidden="true">→</span> <strong>③</strong> 登垣出战</span>
      </div>
    </div>
    <div class="bl-hs-header-meta">
      <span class="bl-hs-key-hint">键位 <strong>Q / F / E / R</strong></span>
      <span class="bl-hs-squad-pill">${escapeHtml(vm.laneDeployNote)}</span>
    </div>
  `;
}

export function renderRosterPaneHtml(vm: HeroSelectViewModel): string {
  const cardsHtml = vm.roster
    .map((entry) => {
      const sig = sanitizeHexColor(entry.signatureColor, DEFAULT_BRASS_COLOR);
      const acc = sanitizeHexColor(entry.accentColor, DEFAULT_IVORY_COLOR);
      const slotClass = safeSlotClass(entry.assignedSlot);
      const cardClasses = [
        'bl-hs-card',
        entry.isInspected ? 'bl-hs-card--inspected' : '',
        entry.isBeginnerRecommended ? 'bl-hs-card--beginner' : '',
        slotClass ? `bl-hs-card--${slotClass}` : '',
      ]
        .filter(Boolean)
        .join(' ');

      const slotBadgeClass = slotClass
        ? `bl-hs-slot-badge bl-hs-slot-badge--${slotClass}`
        : 'bl-hs-slot-badge bl-hs-slot-badge--bench';
      const slotBadgeText = entry.slotBadgeText ?? '待命';

      const mainActive = slotClass === 'main';
      const c1Active = slotClass === 'companion1';
      const c2Active = slotClass === 'companion2';

      const diff = formatDifficultyStars(entry.difficulty);
      const oneLiner =
        (entry.oneLineRole ?? '').trim() ||
        (entry.hero.oneLineRole ?? '').trim() ||
        entry.hero.summary;
      const beginnerTagHtml = entry.isBeginnerRecommended
        ? `<span class="bl-hs-beginner-badge" data-testid="beginner-recommended-badge-${escapeHtml(entry.heroId)}">新手推荐</span>`
        : '';
      const roleClass = safeRoleClass(entry.hero.role);
      const roleTagClass = roleClass
        ? `bl-hs-role-tag bl-hs-role-tag--${roleClass}`
        : 'bl-hs-role-tag';
      const roleDataAttr = roleClass ? ` data-role="${roleClass}"` : '';
      const archetypeTag =
        (entry.archetypeTag ?? '').trim() || getHeroArchetypeTag(entry.heroId);
      const archetypeInlineHtml = archetypeTag
        ? `<span class="bl-hs-archetype-sep" aria-hidden="true">·</span><span class="bl-hs-archetype-tag" data-testid="hero-archetype-tag-${escapeHtml(entry.heroId)}">${escapeHtml(archetypeTag)}</span>`
        : '';

      return `<article class="${cardClasses}" style="--bl-hs-sig:${sig};--bl-hs-acc:${acc}" data-hero-id="${escapeHtml(entry.heroId)}" data-testid="hero-card-${escapeHtml(entry.heroId)}">
        <button type="button" class="bl-hs-card-inspect" data-action="inspect-hero" data-hero-id="${escapeHtml(entry.heroId)}" data-testid="inspect-hero-${escapeHtml(entry.heroId)}" aria-pressed="${entry.isInspected ? 'true' : 'false'}">
          <div class="bl-hs-card-top">
            <div class="bl-hs-card-top-left">
              <span class="${roleTagClass}"${roleDataAttr}>${escapeHtml(entry.roleLabel)}${archetypeInlineHtml}</span>
              <span class="bl-hs-card-diff" role="img" data-testid="hero-difficulty-${escapeHtml(entry.heroId)}" title="操作难度：${diff.level}/5 星（${escapeHtml(diff.label)}）" aria-label="难度 ${diff.level}/5 星，${escapeHtml(diff.label)}">${renderDifficultyStarsHtml(diff.level)}</span>
            </div>
            <span class="${slotBadgeClass}" data-testid="hero-slot-badge-${escapeHtml(entry.heroId)}">${escapeHtml(slotBadgeText)}</span>
          </div>
          <div class="bl-hs-card-mid">
            <div class="bl-hs-card-emblem">${renderHeroSilhouetteSvg(entry.hero.silhouette, sig, acc)}</div>
            <div class="bl-hs-card-id">
              <div class="bl-hs-card-name-row">
                <span class="bl-hs-card-name">${escapeHtml(entry.hero.name)}</span>
                <span class="bl-hs-card-title">${escapeHtml(entry.hero.title)}</span>
                ${beginnerTagHtml}
              </div>
            </div>
          </div>
          <p class="bl-hs-card-summary" data-testid="hero-oneliner-${escapeHtml(entry.heroId)}" title="${escapeHtml(entry.hero.summary)}">${escapeHtml(oneLiner)}</p>
          <div class="bl-hs-card-pairing" data-testid="hero-card-pairing-${escapeHtml(entry.heroId)}">
            <span class="bl-hs-card-pairing-tag">搭档</span>
            <span class="bl-hs-card-pairing-names">${escapeHtml(entry.recommendedPairingNames)}</span>
          </div>
        </button>
        <div class="bl-hs-card-actions" role="group" aria-label="${escapeHtml(entry.hero.name)}编队槽位">
          <button type="button" class="bl-hs-assign-btn${mainActive ? ' bl-hs-assign-btn--active-main' : ''}" data-action="assign-hero" data-hero-id="${escapeHtml(entry.heroId)}" data-slot="main" data-testid="assign-${escapeHtml(entry.heroId)}-main" aria-pressed="${mainActive ? 'true' : 'false'}">主控</button>
          <button type="button" class="bl-hs-assign-btn${c1Active ? ' bl-hs-assign-btn--active-comp' : ''}" data-action="assign-hero" data-hero-id="${escapeHtml(entry.heroId)}" data-slot="companion1" data-testid="assign-${escapeHtml(entry.heroId)}-companion1" aria-pressed="${c1Active ? 'true' : 'false'}">随从1</button>
          <button type="button" class="bl-hs-assign-btn${c2Active ? ' bl-hs-assign-btn--active-comp' : ''}" data-action="assign-hero" data-hero-id="${escapeHtml(entry.heroId)}" data-slot="companion2" data-testid="assign-${escapeHtml(entry.heroId)}-companion2" aria-pressed="${c2Active ? 'true' : 'false'}">随从2</button>
        </div>
      </article>`;
    })
    .join('');

  const tipSlotHtml =
    vm.roster.length % 2 === 1
      ? `<aside class="bl-hs-roster-tip-card" data-testid="roster-beginner-tip" aria-label="新手选将指引">
          <div class="bl-hs-tip-head">
            <span class="bl-hs-tip-badge">新手选将指引</span>
            <span class="bl-hs-tip-sub">双前排易上手</span>
          </div>
          <p class="bl-hs-tip-line"><strong>1★ 铁壁</strong>：冲锋聚怪 · 群嘲破甲</p>
          <p class="bl-hs-tip-line"><strong>2★ 暮钟</strong>：震退护塔 · 沉默断读条</p>
          <p class="bl-hs-tip-line bl-hs-tip-line--muted">点任意英雄右侧可一键套用推荐搭档</p>
        </aside>`
      : '';

  return `
    <div class="bl-hs-section-head">
      <span class="bl-hs-section-title">烽垣英雄名册（${vm.roster.length} 位）</span>
      <span class="bl-hs-section-note">★越低越好上手 · 槽位重复自动互换</span>
    </div>
    <div class="bl-hs-roster-grid" data-testid="hero-roster-grid">${cardsHtml}${tipSlotHtml}</div>
  `;
}

/**
 * 渲染聚焦技能（被动 P 或 Q / F / E / R）的数值公式、详述、阶位强化与「何时施放 / 何时留手」面板 HTML。
 */
export function renderSkillDetailHtml(
  detail: InspectedHeroViewModel,
  inspectedSkillSlot: InspectedSkillSlot = 'Q',
): string {
  const hero = detail.hero;
  const activeTab = sanitizeSkillTab(inspectedSkillSlot);

  if (activeTab === 'P') {
    const passiveDetailText =
      (detail.passive.detail ?? '').trim() || detail.passive.summary;
    const passiveFormula = formatPassiveFormula(hero);
    const passiveFormulaHtml = passiveFormula.formulaText
      ? `<div class="bl-hs-skill-formula bl-hs-skill-formula--${passiveFormula.tone}" data-role="passive-formula" data-testid="skill-detail-formula">
          <span class="bl-hs-skill-formula-tag">数值公式</span>
          <span class="bl-hs-skill-formula-text">${escapeHtml(passiveFormula.formulaText)}</span>
        </div>`
      : '';
    return `
      <div id="bl-hs-skill-tabpanel" class="bl-hs-skill-detail" role="tabpanel" aria-labelledby="bl-hs-tab-P" data-testid="skill-detail-panel">
        <div class="bl-hs-skill-detail-head">
          <span class="bl-hs-skill-detail-title">[被动] ${escapeHtml(detail.passive.name)}</span>
          <span class="bl-hs-skill-detail-meta">英雄专属被动 · 无需法力与冷却</span>
        </div>
        ${passiveFormulaHtml}
        <p class="bl-hs-skill-detail-summary">${escapeHtml(detail.passive.summary)}</p>
        <div class="bl-hs-tactics-grid">
          <div class="bl-hs-tactic-box bl-hs-tactic-box--do">
            <p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">机制详述</span>${escapeHtml(passiveDetailText)}</p>
          </div>
          <div class="bl-hs-tactic-box bl-hs-tactic-box--dont">
            <p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">编队配合注意</span>${escapeHtml(hero.tradeoff)}</p>
          </div>
        </div>
      </div>
    `;
  }

  const focusedSkill =
    detail.skills.find((sk) => sk.slot === activeTab) ?? detail.skills[0]!;
  const safeFocusedSlot = escapeHtml(focusedSkill.slot);
  const safeFocusedKey = escapeHtml(
    SKILL_KEY_LABEL[focusedSkill.slot] ?? focusedSkill.keyLabel,
  );
  const detailText =
    (focusedSkill.def.detail ?? '').trim() || focusedSkill.def.summary;
  const upgradeNoteText = (focusedSkill.def.upgradeNote ?? '').trim();
  const isUlt = focusedSkill.slot === 'R';
  const formula = formatSkillFormula(focusedSkill.def);
  const formulaHtml = formula.formulaText
    ? `<div class="bl-hs-skill-formula bl-hs-skill-formula--${formula.tone}" data-role="skill-formula" data-testid="skill-detail-formula">
        <span class="bl-hs-skill-formula-tag">数值公式</span>
        <span class="bl-hs-skill-formula-text">${escapeHtml(formula.formulaText)}</span>
      </div>`
    : '';
  const upgradeHtml = upgradeNoteText
    ? `<div class="bl-hs-skill-upgrade${isUlt ? ' bl-hs-skill-upgrade--ult' : ''}" data-testid="skill-detail-upgrade">
        <span class="bl-hs-skill-upgrade-tag">${isUlt ? '阶位亮点' : '阶位强化'}</span>
        <span class="bl-hs-skill-upgrade-text">${escapeHtml(upgradeNoteText)}</span>
      </div>`
    : '';
  const focusedCastFeel =
    (focusedSkill.castFeelLabel ?? '').trim() ||
    resolveSkillCastFeelLabel(focusedSkill.def);
  const focusedTone = safeFormulaTone(formula.tone);
  return `
    <div id="bl-hs-skill-tabpanel" class="bl-hs-skill-detail" role="tabpanel" aria-labelledby="bl-hs-tab-${safeFocusedSlot}" data-testid="skill-detail-panel">
      <div class="bl-hs-skill-detail-head">
        <span class="bl-hs-skill-detail-title">[${safeFocusedKey}] ${escapeHtml(focusedSkill.def.name)}</span>
        <span class="bl-hs-skill-detail-meta"><span class="bl-hs-detail-feel-chip bl-hs-detail-feel-chip--${focusedTone}" data-testid="detail-skill-feel">${escapeHtml(focusedCastFeel)}</span>法力 ${escapeHtml(focusedSkill.manaCostFull)} · 冷却 ${escapeHtml(focusedSkill.cooldownFull)} · ${escapeHtml(focusedSkill.rangeLabel)}</span>
      </div>
      ${formulaHtml}
      <p class="bl-hs-skill-detail-summary" data-testid="skill-detail-text">${escapeHtml(detailText)}</p>
      ${upgradeHtml}
      <div class="bl-hs-tactics-grid">
        <div class="bl-hs-tactic-box bl-hs-tactic-box--do">
          <p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">何时施放</span>${escapeHtml(focusedSkill.def.whenToCast)}</p>
        </div>
        <div class="bl-hs-tactic-box bl-hs-tactic-box--dont">
          <p class="bl-hs-tactic-text"><span class="bl-hs-tactic-label">何时留手</span>${escapeHtml(focusedSkill.def.whenNotToCast)}</p>
        </div>
      </div>
    </div>
  `;
}

export function renderInspectedDossierHtml(
  vm: HeroSelectViewModel,
  inspectedSkillSlot: InspectedSkillSlot = 'Q',
  dossierMode: DossierViewMode = 'overview',
  activeBuildPathId?: string | null,
): string {
  const detail = vm.inspectedHero;
  const hero = detail.hero;
  const sig = sanitizeHexColor(detail.signatureColor, DEFAULT_BRASS_COLOR);
  const acc = sanitizeHexColor(detail.accentColor, DEFAULT_IVORY_COLOR);
  const activeTab = sanitizeSkillTab(inspectedSkillSlot);
  const isDetails = dossierMode === 'details';
  const assignedSlotClass = safeSlotClass(detail.assignedSlot);

  const mainActive = assignedSlotClass === 'main';
  const c1Active = assignedSlotClass === 'companion1';
  const c2Active = assignedSlotClass === 'companion2';

  const diff = formatDifficultyStars(detail.difficulty);
  const oneLiner =
    (detail.oneLineRole ?? '').trim() ||
    (hero.oneLineRole ?? '').trim() ||
    hero.summary;
  const beginnerDossierBadgeHtml = detail.isBeginnerRecommended
    ? '<span class="bl-hs-beginner-badge bl-hs-beginner-badge--dossier" data-testid="dossier-beginner-badge">新手推荐</span>'
    : '';
  const pairing = detail.recommendedPairing;
  const pairingChipsHtml = pairing.companions
    .map((comp) => {
      const compSig = sanitizeHexColor(comp.signatureColor, DEFAULT_BRASS_COLOR);
      return `<button type="button" class="bl-hs-pairing-chip" style="--bl-hs-comp-sig:${compSig}" data-action="inspect-hero" data-hero-id="${escapeHtml(comp.heroId)}" data-testid="pairing-chip-${escapeHtml(comp.heroId)}" title="点击检视 ${escapeHtml(comp.name)}（${escapeHtml(comp.roleLabel)}）"><i class="bl-hs-pairing-dot" aria-hidden="true"></i>${escapeHtml(comp.laneLabel)}·<strong>${escapeHtml(comp.name)}</strong></button>`;
    })
    .join('<span class="bl-hs-pairing-plus" aria-hidden="true">+</span>');

  const effectiveBuildPathId =
    activeBuildPathId ??
    (vm.inspectedHeroId === vm.mainHeroId ? vm.mainBuildPathId : null);

  let bodyHtml: string;
  let detailsStatsStripHtml = '';
  if (!isDetails) {
    const briefRowsHtml = detail.skills
      .map((sk) => {
        const isUlt = sk.slot === 'R';
        const iconColor = isUlt ? '#f2b84b' : sig;
        const safeSlot = escapeHtml(sk.slot);
        const safeKey = escapeHtml(SKILL_KEY_LABEL[sk.slot] ?? sk.keyLabel);
        const safeTone = safeFormulaTone(sk.formulaTone);
        const castFeel =
          (sk.castFeelLabel ?? '').trim() || resolveSkillCastFeelLabel(sk.def);
        const rangeShort =
          (sk.rangeShort ?? '').trim() || resolveSkillRangeShort(sk.def);
        const briefMetaText = `${castFeel} · ${rangeShort} · ${sk.cooldownShort}`;
        return `<button type="button" class="bl-hs-brief-row bl-hs-brief-row--${safeTone}${isUlt ? ' bl-hs-brief-row--ult' : ''}" data-action="open-skill-details" data-skill-slot="${safeSlot}" data-key-label="${safeKey}" data-formula-tone="${safeTone}" data-testid="skill-brief-${safeSlot}" title="点击查看 [${safeKey}] ${escapeHtml(sk.def.name)} 详细数据">
          <div class="bl-hs-brief-left">
            <span class="bl-hs-keycap${isUlt ? ' bl-hs-keycap--ult' : ''}">${safeKey}</span>
            <span class="bl-hs-brief-svg">${renderSkillGlyphSvg(hero.id, sk.slot, iconColor)}</span>
          </div>
          <div class="bl-hs-brief-main">
            <div class="bl-hs-brief-head">
              <div class="bl-hs-brief-title-group">
                <span class="bl-hs-brief-name">${escapeHtml(sk.def.name)}</span>
                <span class="bl-hs-brief-unlock">${escapeHtml(sk.unlockLabel)}</span>
              </div>
              <span class="bl-hs-brief-skill-meta bl-hs-brief-skill-meta--${safeTone}" data-testid="brief-skill-meta-${safeSlot}">${escapeHtml(briefMetaText)}</span>
            </div>
            <span class="bl-hs-brief-text">${escapeHtml(sk.def.summary)}</span>
          </div>
        </button>`;
      })
      .join('');

    const overviewBuildPaths: readonly HeroBuildPathPreviewViewModel[] =
      Array.isArray(detail.buildPaths) ? detail.buildPaths : [];
    const activeOverviewBuildPathId =
      overviewBuildPaths.length > 0
        ? (overviewBuildPaths.find((p) => p.id === effectiveBuildPathId)?.id ??
          overviewBuildPaths[0]!.id)
        : null;
    const overviewBuildsHtml =
      overviewBuildPaths.length >= 2
        ? `<div class="bl-hs-build-brief" data-testid="overview-build-paths">
          <span class="bl-hs-keycap bl-hs-keycap--build">出装</span>
          <div class="bl-hs-build-brief-pills" role="group" aria-label="双流派推荐出装快捷预览">${overviewBuildPaths
            .map((path) => {
              const isSelected = path.id === activeOverviewBuildPathId;
              const pathAcc = sanitizeHexColor(path.accentColor, DEFAULT_BRASS_COLOR);
              const statNote =
                Array.isArray(path.statHighlights) && path.statHighlights.length > 0
                  ? ` | 满装加成：${path.statHighlights.join(' · ')}`
                  : '';
              const docNote =
                Array.isArray(path.synergyDoctrineLabels) &&
                path.synergyDoctrineLabels.length > 0
                  ? ` | 契合军策：${path.synergyDoctrineLabels.join('、')}`
                  : '';
              const btnTitle = `${path.name}（${path.playstyleTag}）：${path.summary}${statNote}${docNote}（点击展开该路线 4 件装与合成）`;
              const hintText = formatOverviewBuildHint(path, overviewBuildPaths);
              const hintHtml = hintText
                ? `<span class="bl-hs-build-brief-hint" data-testid="overview-build-hint-${escapeHtml(path.id)}">${escapeHtml(hintText)}</span>`
                : '';
              return `<button type="button" class="bl-hs-build-brief-btn${isSelected ? ' bl-hs-build-brief-btn--active' : ''}" style="--bl-hs-build-acc:${pathAcc}" data-action="open-build-path-details" data-build-path-id="${escapeHtml(path.id)}" data-testid="overview-build-path-${escapeHtml(path.id)}" aria-pressed="${isSelected ? 'true' : 'false'}" title="${escapeHtml(btnTitle)}"><i class="bl-hs-build-brief-dot" aria-hidden="true"></i><strong>${escapeHtml(path.name)}</strong><em>${escapeHtml(path.playstyleTag)}</em>${hintHtml}</button>`;
            })
            .join('')}</div>
          <span class="bl-hs-passive-brief-more">双路线 ›</span>
        </div>`
        : '';

    bodyHtml = `
      <div class="bl-hs-overview-panel" data-testid="dossier-overview-panel">
        <div class="bl-hs-brief-list" role="group" aria-label="四个核心技能简介">
          ${briefRowsHtml}
        </div>
        <button type="button" class="bl-hs-passive-brief" data-action="open-skill-details" data-skill-slot="P" data-testid="skill-brief-P" title="点击展开被动详细机制与短板注意">
          <span class="bl-hs-keycap bl-hs-keycap--passive">被动</span>
          <span class="bl-hs-passive-brief-name">${escapeHtml(detail.passive.name)}</span>
          <span class="bl-hs-passive-brief-text">${escapeHtml(detail.passive.summary)}</span>
          <span class="bl-hs-passive-brief-more">详情 ›</span>
        </button>
        ${overviewBuildsHtml}
      </div>
    `;
  } else {
    const statItems: readonly { readonly label: string; readonly value: string }[] = [
      { label: '生命', value: String(hero.baseStats.maxHp) },
      { label: '法力', value: String(hero.baseStats.maxMana) },
      {
        label: hero.baseStats.abilityPower > 0 ? '攻/法' : '攻击',
        value:
          hero.baseStats.abilityPower > 0
            ? `${hero.baseStats.attackDamage}/${hero.baseStats.abilityPower}`
            : String(hero.baseStats.attackDamage),
      },
      { label: '双抗', value: `${hero.baseStats.armor}/${hero.baseStats.magicResist}` },
      { label: '射程', value: String(hero.baseStats.attackRange) },
      { label: '移速', value: String(hero.baseStats.moveSpeed) },
    ];

    detailsStatsStripHtml = statItems
      .map(
        (s) =>
          `<span class="bl-hs-stat-pill"><em>${escapeHtml(s.label)}</em> ${escapeHtml(s.value)}</span>`,
      )
      .join('');

    // 被动 + Q / F / E / R 全部 5 枚独立 SVG 技能卡（WAI-ARIA roving tabindex）
    const passiveTabSelected = activeTab === 'P';
    const passiveTabFormula = formatPassiveFormula(hero);
    const passiveTitleAttr = passiveTabFormula.formulaText
      ? ` title="${escapeHtml(passiveTabFormula.formulaText)}"`
      : '';
    const passiveTabHtml = `<button type="button" role="tab" id="bl-hs-tab-P" class="bl-hs-skill-tab${passiveTabSelected ? ' bl-hs-skill-tab--active' : ''}" data-action="inspect-skill" data-skill-slot="P" data-testid="skill-tab-P" aria-selected="${passiveTabSelected ? 'true' : 'false'}" tabindex="${passiveTabSelected ? '0' : '-1'}" aria-controls="bl-hs-skill-tabpanel"${passiveTitleAttr}>
      <div class="bl-hs-skill-tab-top">
        <span class="bl-hs-keycap bl-hs-keycap--passive">被动</span>
        <span class="bl-hs-skill-cost">常驻</span>
      </div>
      <div class="bl-hs-skill-tab-body">
        <span class="bl-hs-skill-svg">${renderSkillGlyphSvg(hero.id, 'P', sig)}</span>
        <div class="bl-hs-skill-tab-meta">
          <span class="bl-hs-skill-tab-name">${escapeHtml(detail.passive.name)}</span>
          <span class="bl-hs-skill-tab-sub">天生被动</span>
        </div>
      </div>
    </button>`;

    const activeTabsHtml = detail.skills
      .map((sk) => {
        const selected = activeTab === sk.slot;
        const isUlt = sk.slot === 'R';
        const iconColor = isUlt ? '#f2b84b' : sig;
        const safeSlot = escapeHtml(sk.slot);
        const safeKey = escapeHtml(SKILL_KEY_LABEL[sk.slot] ?? sk.keyLabel);
        const tabFormula = formatSkillFormula(sk.def);
        const titleAttr = tabFormula.formulaText
          ? ` title="${escapeHtml(tabFormula.formulaText)}"`
          : '';
        return `<button type="button" role="tab" id="bl-hs-tab-${safeSlot}" class="bl-hs-skill-tab${isUlt ? ' bl-hs-skill-tab--ult' : ''}${selected ? ' bl-hs-skill-tab--active' : ''}" data-action="inspect-skill" data-skill-slot="${safeSlot}" data-key-label="${safeKey}" data-testid="skill-tab-${safeSlot}" aria-selected="${selected ? 'true' : 'false'}" tabindex="${selected ? '0' : '-1'}" aria-controls="bl-hs-skill-tabpanel"${titleAttr}>
          <div class="bl-hs-skill-tab-top">
            <span class="bl-hs-keycap${isUlt ? ' bl-hs-keycap--ult' : ''}">${safeKey}</span>
            <span class="bl-hs-skill-cost">${escapeHtml(sk.manaCostShort)}·${escapeHtml(sk.cooldownShort)}</span>
          </div>
          <div class="bl-hs-skill-tab-body">
            <span class="bl-hs-skill-svg">${renderSkillGlyphSvg(hero.id, sk.slot, iconColor)}</span>
            <div class="bl-hs-skill-tab-meta">
              <span class="bl-hs-skill-tab-name">${escapeHtml(sk.def.name)}</span>
              <span class="bl-hs-skill-tab-sub">${escapeHtml(sk.unlockLabel)}</span>
            </div>
          </div>
        </button>`;
      })
      .join('');

    const skillDetailHtml = renderSkillDetailHtml(detail, activeTab);

    const buildPaths: readonly HeroBuildPathPreviewViewModel[] = Array.isArray(
      detail.buildPaths,
    )
      ? detail.buildPaths
      : [];
    const activeBuildPath: HeroBuildPathPreviewViewModel | null =
      buildPaths.length > 0
        ? buildPaths.find((p) => p.id === effectiveBuildPathId) ?? buildPaths[0]!
        : null;
    const displayItems: readonly HeroRecommendedItemViewModel[] =
      activeBuildPath && activeBuildPath.items.length > 0
        ? activeBuildPath.items
        : detail.recommendedItems;

    const activeItemIdSet = new Set<string>(
      activeBuildPath ? activeBuildPath.items.map((it) => it.itemId) : [],
    );
    const otherPathItemIdSet = new Set<string>();
    if (buildPaths.length >= 2 && activeBuildPath) {
      for (const path of buildPaths) {
        if (path.id === activeBuildPath.id) {
          continue;
        }
        for (const it of path.items) {
          otherPathItemIdSet.add(it.itemId);
        }
      }
    }

    const buildPillsHtml =
      buildPaths.length >= 2 && activeBuildPath
        ? `<div class="bl-hs-build-pills" role="group" aria-label="推荐出装路线切换">${buildPaths
            .map((path) => {
              const isActive = path.id === activeBuildPath.id;
              const pathAcc = sanitizeHexColor(path.accentColor, DEFAULT_BRASS_COLOR);
              const statNote =
                Array.isArray(path.statHighlights) && path.statHighlights.length > 0
                  ? ` | 满装加成：${path.statHighlights.join(' · ')}`
                  : '';
              let swapNote = '';
              if (!isActive) {
                const pathItemIdSet = new Set<string>(path.items.map((it) => it.itemId));
                const swapInNames: string[] = [];
                let sharedCount = 0;
                for (const it of path.items) {
                  if (activeItemIdSet.has(it.itemId)) {
                    sharedCount += 1;
                  } else {
                    swapInNames.push(it.item.name);
                  }
                }
                const swapOutNames = activeBuildPath.items
                  .filter((it) => !pathItemIdSet.has(it.itemId))
                  .map((it) => it.item.name);
                if (swapInNames.length > 0) {
                  swapNote = ` | 换装差异：换入 ${swapInNames.join('、')}${swapOutNames.length > 0 ? `（替换 ${swapOutNames.join('、')}）` : ''}${sharedCount > 0 ? ` · 共用 ${sharedCount} 件` : ''}`;
                }
              }
              const docNote =
                Array.isArray(path.synergyDoctrineLabels) &&
                path.synergyDoctrineLabels.length > 0
                  ? ` | 契合军策：${path.synergyDoctrineLabels.join('、')}`
                  : '';
              return `<button type="button" class="bl-hs-build-pill${isActive ? ' bl-hs-build-pill--active' : ''}" style="--bl-hs-build-acc:${pathAcc}" data-action="select-build-path" data-dossier-build-btn="1" data-build-path-id="${escapeHtml(path.id)}" data-testid="dossier-build-path-${escapeHtml(path.id)}" aria-pressed="${isActive ? 'true' : 'false'}" title="${escapeHtml(`${path.name}（${path.playstyleTag}）：${path.summary}${statNote}${swapNote}${docNote}`)}"><span>${escapeHtml(path.name)}</span><em>${escapeHtml(path.playstyleTag)}</em></button>`;
            })
            .join('')}</div>`
        : '<span class="bl-hs-section-note">基础件 A + 基础件 B + 合成费（悬停看被动）</span>';

    const activeStatStrip =
      activeBuildPath &&
      Array.isArray(activeBuildPath.statHighlights) &&
      activeBuildPath.statHighlights.length > 0
        ? `<span class="bl-hs-build-stats" data-testid="dossier-build-stats" title="${escapeHtml(`满装核心加成：${activeBuildPath.statHighlights.join(' · ')}`)}">${escapeHtml(activeBuildPath.statHighlights.slice(0, 3).join(' · '))}</span>`
        : '';

    const activeDoctrineStrip =
      activeBuildPath &&
      Array.isArray(activeBuildPath.synergyDoctrineLabels) &&
      activeBuildPath.synergyDoctrineLabels.length > 0
        ? `<span class="bl-hs-build-doctrines" data-testid="dossier-build-doctrines" title="${escapeHtml(`契合 W6/W11 军策：${activeBuildPath.synergyDoctrineLabels.join('、')}`)}">✦ ${escapeHtml(activeBuildPath.synergyDoctrineLabels[0]!)}${activeBuildPath.synergyDoctrineLabels.length > 1 ? `等${activeBuildPath.synergyDoctrineLabels.length}策` : ''}</span>`
        : '';

    const buildSummaryHtml =
      buildPaths.length >= 2 && activeBuildPath
        ? `<div class="bl-hs-build-summary" style="--bl-hs-build-acc:${sanitizeHexColor(activeBuildPath.accentColor, DEFAULT_BRASS_COLOR)}" data-testid="dossier-build-summary">${activeStatStrip}${activeDoctrineStrip}<span class="bl-hs-build-summary-text" title="${escapeHtml(activeBuildPath.summary)}">${escapeHtml(activeBuildPath.summary)}</span></div>`
        : '';

    const activeBuildAcc = activeBuildPath
      ? sanitizeHexColor(activeBuildPath.accentColor, DEFAULT_BRASS_COLOR)
      : DEFAULT_BRASS_COLOR;

    const itemsHtml = displayItems
      .map((rec, idx) => {
        const order = idx + 1;
        const hasMultiPaths = buildPaths.length >= 2 && activeBuildPath !== null;
        const isPathExclusive = hasMultiPaths && !otherPathItemIdSet.has(rec.itemId);
        const routeRoleNote = hasMultiPaths
          ? isPathExclusive
            ? `本路线「${activeBuildPath.name}」专属变阵件（#${order}）`
            : `双路线共用核心件（#${order}）`
          : '';
        const passiveTooltip =
          rec.item.passiveName && rec.item.passiveDesc
            ? `【${rec.item.passiveName}】${rec.item.passiveDesc}`
            : '';
        const fullTitle = [
          rec.item.name,
          routeRoleNote,
          rec.statLabels.join(' · '),
          passiveTooltip,
        ]
          .filter(Boolean)
          .join(' | ');

        const routeParts = [
          ...rec.components.map(
            (comp) =>
              `<span class="bl-hs-route-comp">${escapeHtml(comp.name)}<em>${formatCompactNumber(comp.cost)}</em></span>`,
          ),
          ...(rec.combineCost > 0
            ? [
                `<span class="bl-hs-route-fee">合成费 ${formatCompactNumber(rec.combineCost)}g</span>`,
              ]
            : []),
        ];
        const routeChipsHtml =
          routeParts.length > 0
            ? routeParts.join('<span class="bl-hs-route-plus">+</span>')
            : `<span class="bl-hs-route-fee">直购 ${formatCompactNumber(rec.totalCost)}g</span>`;

        const cardClass = isPathExclusive
          ? 'bl-hs-item-card bl-hs-item-card--exclusive'
          : 'bl-hs-item-card';
        const cardStyleAttr = isPathExclusive
          ? ` style="--bl-hs-build-acc:${activeBuildAcc}"`
          : '';
        const orderBadgeHtml = `<span class="bl-hs-item-order${isPathExclusive ? ' bl-hs-item-order--exclusive' : ''}" data-testid="rec-item-order-${escapeHtml(rec.itemId)}">#${order}</span>`;
        const passiveName = (rec.item.passiveName ?? '').trim();
        const passiveTagHtml = passiveName
          ? `<span class="bl-hs-item-passive${isPathExclusive ? ' bl-hs-item-passive--exclusive' : ''}" data-testid="rec-item-passive-${escapeHtml(rec.itemId)}" title="${escapeHtml(passiveTooltip || passiveName)}">${isPathExclusive ? '变阵·' : ''}${escapeHtml(passiveName)}</span>`
          : isPathExclusive
            ? `<span class="bl-hs-item-passive bl-hs-item-passive--exclusive" data-testid="rec-item-passive-${escapeHtml(rec.itemId)}">变阵件</span>`
            : '';

        return `<div class="${cardClass}"${cardStyleAttr} title="${escapeHtml(fullTitle)}" data-testid="rec-item-${escapeHtml(rec.itemId)}"${isPathExclusive ? ' data-route-exclusive="1"' : ''}>
          <div class="bl-hs-item-icon">${renderItemIconSvg(rec.item.iconShape, rec.accentColor, rec.item.tier)}</div>
          <div class="bl-hs-item-body">
            <div class="bl-hs-item-top">
              ${orderBadgeHtml}
              <span class="bl-hs-item-name">${escapeHtml(rec.item.name)}</span>
              ${passiveTagHtml}
              <span class="bl-hs-item-stats" data-testid="rec-item-stats-${escapeHtml(rec.itemId)}">${escapeHtml(rec.statSummary)}</span>
              <span class="bl-hs-item-cost">${formatCompactNumber(rec.totalCost)}g</span>
            </div>
            <div class="bl-hs-item-route" data-testid="rec-item-route-${escapeHtml(rec.itemId)}">${routeChipsHtml}</div>
          </div>
        </div>`;
      })
      .join('');

    bodyHtml = `
      <div class="bl-hs-details-panel" data-testid="dossier-details-panel">
        <div class="bl-hs-skills-block">
          <div class="bl-hs-skill-tabs" role="tablist" aria-label="英雄技能详情">
            ${passiveTabHtml}
            ${activeTabsHtml}
          </div>
          <div class="bl-hs-skill-detail-host" data-role="skill-detail-host">${skillDetailHtml}</div>
        </div>

        <div class="bl-hs-items-block">
          <div class="bl-hs-section-head">
            <span class="bl-hs-section-title">${buildPaths.length >= 2 ? `推荐出装路线（${buildPaths.length} 套）` : '推荐 4 件核心成品出装'}</span>
            ${buildPillsHtml}
          </div>
          ${buildSummaryHtml}
          <div class="bl-hs-items-grid" data-testid="recommended-items-grid">${itemsHtml}</div>
        </div>
      </div>
    `;
  }

  const modeBarLeftHtml = isDetails
    ? `<div class="bl-hs-stats-strip" data-testid="dossier-stats-strip" aria-label="基础面板属性">${detailsStatsStripHtml}</div>`
    : '<span class="bl-hs-section-title">核心技能简介（点击任意技能可展开公式）</span>';

  const dossierRoleClass = safeRoleClass(hero.role);
  const dossierRoleTagClass = dossierRoleClass
    ? `bl-hs-role-tag bl-hs-role-tag--dossier bl-hs-role-tag--${dossierRoleClass}`
    : 'bl-hs-role-tag bl-hs-role-tag--dossier';
  const dossierRoleDataAttr = dossierRoleClass
    ? ` data-role="${dossierRoleClass}"`
    : '';
  const dossierArchetypeTag =
    (detail.archetypeTag ?? '').trim() || getHeroArchetypeTag(detail.heroId);
  const dossierArchetypeInlineHtml = dossierArchetypeTag
    ? `<span class="bl-hs-archetype-sep" aria-hidden="true">·</span><span class="bl-hs-archetype-tag" data-testid="hero-archetype-tag">${escapeHtml(dossierArchetypeTag)}</span>`
    : '';

  let dossierIdentityPillsHtml = '';
  if (isDetails) {
    const rangeKind = hero.baseStats.attackRange > 150 ? '远程' : '近战';
    const scaling = resolveHeroPrimaryScaling(hero);
    const takeaway = extractConciseTacticalTakeaway(hero);
    const takeawayPillHtml = takeaway.shortText
      ? `<span class="bl-hs-identity-pill bl-hs-identity-pill--takeaway" data-testid="dossier-takeaway-pill" title="${escapeHtml(takeaway.fullText)}">✦ ${escapeHtml(takeaway.shortText)}</span>`
      : '';
    dossierIdentityPillsHtml = `<span class="bl-hs-dossier-identity-pills" data-testid="dossier-identity-pills"><span class="bl-hs-identity-pill bl-hs-identity-pill--range" data-testid="dossier-range-pill">${rangeKind}</span><span class="bl-hs-identity-pill bl-hs-identity-pill--${scaling.tone}" data-testid="dossier-scaling-pill">${scaling.label}</span>${takeawayPillHtml}</span>`;
  }

  return `
    <div class="bl-hs-dossier-head" style="--bl-hs-sig:${sig};--bl-hs-acc:${acc}">
      <div class="bl-hs-dossier-emblem">${renderHeroSilhouetteSvg(hero.silhouette, sig, acc)}</div>
      <div class="bl-hs-dossier-meta">
        <div class="bl-hs-dossier-top-row">
          <div class="bl-hs-dossier-title-row">
            <h2 class="bl-hs-dossier-name">${escapeHtml(hero.name)}</h2>
            <span class="bl-hs-dossier-title">${escapeHtml(hero.title)}</span>
            <span class="${dossierRoleTagClass}"${dossierRoleDataAttr}>${escapeHtml(detail.roleLabel)}${dossierArchetypeInlineHtml}</span>
            <span class="bl-hs-diff-pill" role="img" data-testid="dossier-difficulty" title="操作难度：${diff.level}/5 星（${escapeHtml(diff.label)}）" aria-label="难度 ${diff.level}/5 星，${escapeHtml(diff.label)}">${renderDifficultyStarsHtml(diff.level)}<em>${escapeHtml(diff.label)}</em></span>
            ${beginnerDossierBadgeHtml}
            <span class="bl-hs-slot-badge ${assignedSlotClass ? `bl-hs-slot-badge--${assignedSlotClass}` : 'bl-hs-slot-badge--bench'}">${escapeHtml(detail.slotLabel)}</span>
          </div>
          <div class="bl-hs-dossier-actions" role="group" aria-label="快速编入当前检视英雄">
            <button type="button" class="bl-hs-dossier-btn${mainActive ? ' bl-hs-dossier-btn--active-main' : ''}" data-action="assign-hero" data-hero-id="${escapeHtml(detail.heroId)}" data-slot="main" data-testid="dossier-assign-main" aria-pressed="${mainActive ? 'true' : 'false'}">${mainActive ? '已为主控' : '设为主控'}</button>
            <button type="button" class="bl-hs-dossier-btn${c1Active ? ' bl-hs-dossier-btn--active-comp' : ''}" data-action="assign-hero" data-hero-id="${escapeHtml(detail.heroId)}" data-slot="companion1" data-testid="dossier-assign-companion1" aria-pressed="${c1Active ? 'true' : 'false'}">${c1Active ? '已在随从1' : '编入随从1'}</button>
            <button type="button" class="bl-hs-dossier-btn${c2Active ? ' bl-hs-dossier-btn--active-comp' : ''}" data-action="assign-hero" data-hero-id="${escapeHtml(detail.heroId)}" data-slot="companion2" data-testid="dossier-assign-companion2" aria-pressed="${c2Active ? 'true' : 'false'}">${c2Active ? '已在随从2' : '编入随从2'}</button>
          </div>
        </div>
        <p class="bl-hs-dossier-summary" data-testid="dossier-oneliner" title="${escapeHtml(hero.summary)}"><span class="bl-hs-oneliner-tag">定位</span><span class="bl-hs-dossier-oneliner-text">${escapeHtml(oneLiner)}</span>${dossierIdentityPillsHtml}</p>
      </div>
    </div>

    <div class="bl-hs-pairing-bar${pairing.isActiveInSquad ? ' bl-hs-pairing-bar--active' : ''}" data-testid="dossier-recommended-pairing">
      <div class="bl-hs-pairing-info">
        <span class="bl-hs-pairing-tag">推荐搭配</span>
        <div class="bl-hs-pairing-chips">${pairingChipsHtml}</div>
        <span class="bl-hs-pairing-reason" data-testid="pairing-synergy-reason" title="${escapeHtml(pairing.synergyReason)}">${escapeHtml(pairing.synergyReason)}</span>
      </div>
      <button type="button" class="bl-hs-pairing-apply${pairing.isActiveInSquad ? ' bl-hs-pairing-apply--active' : ''}" data-action="apply-hero-pairing" data-hero-id="${escapeHtml(detail.heroId)}" data-testid="apply-hero-pairing" aria-pressed="${pairing.isActiveInSquad ? 'true' : 'false'}">${pairing.isActiveInSquad ? '已套用搭配' : '一键套用搭配'}</button>
    </div>

    <div class="bl-hs-mode-bar${isDetails ? ' bl-hs-mode-bar--details' : ''}">
      ${modeBarLeftHtml}
      <button type="button" class="bl-hs-mode-toggle${isDetails ? ' bl-hs-mode-toggle--open' : ''}" data-action="toggle-dossier-mode" data-testid="toggle-detailed-data" aria-expanded="${isDetails ? 'true' : 'false'}">${isDetails ? '收起详细数据 ▴' : '详细数据（公式 · 出装） ▾'}</button>
    </div>

    ${bodyHtml}
  `;
}

export function renderSquadFooterHtml(vm: HeroSelectViewModel): string {
  const presetsHtml = vm.presets
    .map((preset) => {
      const active = vm.activePresetId === preset.id;
      return `<button type="button" class="bl-hs-preset-btn${active ? ' bl-hs-preset-btn--active' : ''}" data-action="apply-preset" data-preset-id="${escapeHtml(preset.id)}" data-testid="preset-${escapeHtml(preset.id)}" title="${escapeHtml(preset.tagline)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(resolvePresetDisplayName(preset, vm.activeLanes))}</button>`;
    })
    .join('');

  const coverageLightsHtml = vm.coverage.dimensions
    .map((dim) => {
      const tooltip = dim.covered
        ? `${dim.label}：已由 ${dim.coveredByHeroNames.join('、')} 覆盖`
        : (dim.missingHint ?? `${dim.label}：未覆盖`);
      return `<span class="bl-hs-cov-chip${dim.covered ? ' bl-hs-cov-chip--ok' : ' bl-hs-cov-chip--miss'}" title="${escapeHtml(tooltip)}" data-testid="coverage-dim-${escapeHtml(dim.id)}">
        <i class="bl-hs-cov-pip" aria-hidden="true"></i>${escapeHtml(dim.shortLabel)}
      </span>`;
    })
    .join('');

  const covScoreClass =
    vm.coverage.grade === 'complete'
      ? 'bl-hs-cov-score bl-hs-cov-score--ok'
      : 'bl-hs-cov-score bl-hs-cov-score--warn';
  const covHintClass =
    vm.coverage.grade === 'complete'
      ? 'bl-hs-cov-hint bl-hs-cov-hint--ok'
      : 'bl-hs-cov-hint bl-hs-cov-hint--warn';

  const [mainMember, comp1Member, comp2Member] = vm.squadMembers;
  const activeLaneSet = new Set<LaneId>(normalizeActiveLanes(vm.activeLanes));
  const visibleLaneOptions = LANE_OPTIONS.filter((opt) =>
    activeLaneSet.has(opt.id),
  );

  const mainBuildPaths: readonly HeroBuildPathPreviewViewModel[] = Array.isArray(
    vm.mainBuildPaths,
  )
    ? vm.mainBuildPaths
    : [];
  const activeMainBuildPath =
    mainBuildPaths.find((p) => p.id === vm.mainBuildPathId) ??
    mainBuildPaths[0] ??
    null;

  function renderMainBuildPathToggleHtml(): string {
    if (mainBuildPaths.length < 2 || !activeMainBuildPath) {
      return '<span class="bl-hs-main-lane-tag">全路游走</span>';
    }
    const activeIds = new Set<string>(
      activeMainBuildPath.items.map((it) => it.itemId),
    );
    const btnsHtml = mainBuildPaths
      .map((path) => {
        const isActive = path.id === activeMainBuildPath.id;
        const pathAcc = sanitizeHexColor(path.accentColor, DEFAULT_BRASS_COLOR);
        const statNote =
          Array.isArray(path.statHighlights) && path.statHighlights.length > 0
            ? ` | 满装加成：${path.statHighlights.join(' · ')}`
            : '';
        let swapNote = '';
        if (!isActive) {
          const swapInNames = path.items
            .filter((it) => !activeIds.has(it.itemId))
            .map((it) => it.item.name);
          if (swapInNames.length > 0) {
            swapNote = ` | 切换换入：${swapInNames.join('、')}`;
          }
        }
        const tip = `开局出装路线 · ${path.name}（${path.playstyleTag}）：${path.summary}${statNote}${swapNote}`;
        return `<button type="button" class="bl-hs-main-build-btn${isActive ? ' bl-hs-main-build-btn--active' : ''}" style="--bl-hs-build-acc:${pathAcc}" data-action="select-main-build-path" data-main-build-btn="1" data-build-path-id="${escapeHtml(path.id)}" data-testid="footer-main-build-path-${escapeHtml(path.id)}" aria-pressed="${isActive ? 'true' : 'false'}" title="${escapeHtml(tip)}">${escapeHtml(path.name)}</button>`;
      })
      .join('');
    return `<div class="bl-hs-main-build-group" role="group" aria-label="主控开局出装路线" data-testid="footer-main-build-paths">${btnsHtml}</div>`;
  }

  function renderMemberCard(member: SquadMemberViewModel): string {
    const sig = sanitizeHexColor(member.signatureColor, DEFAULT_BRASS_COLOR);
    const acc = sanitizeHexColor(member.accentColor, DEFAULT_IVORY_COLOR);
    const slotClass = safeSlotClass(member.slot) ?? 'main';
    const compIdx =
      member.companionIndex === 0 || member.companionIndex === 1
        ? member.companionIndex
        : null;
    const laneBtnsHtml =
      compIdx !== null
        ? `<div class="bl-hs-lane-group" role="group" aria-label="${escapeHtml(member.slotTitle)}分路选择">
          ${visibleLaneOptions.map((opt) => {
            const selected = member.lane === opt.id;
            const safeOptId = escapeHtml(opt.id);
            return `<button type="button" class="bl-hs-lane-btn${selected ? ' bl-hs-lane-btn--active' : ''}" data-action="set-lane" data-companion-index="${compIdx}" data-lane="${safeOptId}" data-testid="lane-comp${compIdx + 1}-${safeOptId}" aria-pressed="${selected ? 'true' : 'false'}">${escapeHtml(opt.label)}</button>`;
          }).join('')}
        </div>`
        : renderMainBuildPathToggleHtml();

    const slotMetaLabel =
      member.slot === 'main' && mainBuildPaths.length >= 2
        ? `主控 · ${member.laneLabel}`
        : `${member.slotTitle} · ${member.roleLabel}`;

    return `<div class="bl-hs-member-card bl-hs-member-card--${slotClass}${member.isInspected ? ' bl-hs-member-card--inspected' : ''}" style="--bl-hs-sig:${sig};--bl-hs-acc:${acc}" data-hero-id="${escapeHtml(member.heroId)}" data-testid="squad-slot-${slotClass}">
      <button type="button" class="bl-hs-member-inspect" data-action="inspect-hero" data-hero-id="${escapeHtml(member.heroId)}" data-testid="squad-inspect-${slotClass}" title="检视 ${escapeHtml(member.hero.name)} 战术档案">
        <div class="bl-hs-member-emblem">${renderHeroSilhouetteSvg(member.hero.silhouette, sig, acc)}</div>
        <div class="bl-hs-member-info">
          <span class="bl-hs-member-slot">${escapeHtml(slotMetaLabel)}</span>
          <span class="bl-hs-member-name">${escapeHtml(member.hero.name)}</span>
        </div>
      </button>
      ${laneBtnsHtml}
    </div>`;
  }

  return `
    <div class="bl-hs-footer-top">
      <div class="bl-hs-presets-bar" role="group" aria-label="一键推荐编队预设">
        <span class="bl-hs-footer-label">一键预设</span>
        ${presetsHtml}
      </div>
      <div class="bl-hs-coverage-bar" data-testid="squad-coverage">
        <span class="${covScoreClass}" data-testid="coverage-score">职责覆率 ${vm.coverage.coveredCount}/${vm.coverage.totalCount}</span>
        <div class="bl-hs-cov-lights">${coverageLightsHtml}</div>
        <span class="${covHintClass}" title="${escapeHtml(vm.coverage.summaryText)}" data-testid="coverage-hint">${escapeHtml(vm.coverage.summaryText)}</span>
      </div>
    </div>

    <div class="bl-hs-footer-main">
      ${renderMemberCard(mainMember)}
      ${renderMemberCard(comp1Member)}
      ${renderMemberCard(comp2Member)}
      <div class="bl-hs-confirm-wrap">
        <button type="button" class="bl-hs-confirm-btn" data-action="confirm-squad" data-testid="hero-select-confirm">
          <span class="bl-hs-confirm-label">确认编队 · 登垣出战</span>
          <span class="bl-hs-confirm-sub${vm.hasDuplicateCompanionLane ? ' bl-hs-confirm-sub--warn' : ''}">${escapeHtml(vm.laneDeployNote)}</span>
        </button>
      </div>
    </div>
  `;
}

/**
 * 渲染完整英雄选择界面 HTML（供挂载器与纯 Node 单元测试验证转义/色值/键帽安全）。
 */
export function renderHeroSelectHtml(
  vm: HeroSelectViewModel,
  inspectedSkillSlot: InspectedSkillSlot = 'Q',
  dossierMode: DossierViewMode = 'overview',
  activeBuildPathId?: string | null,
): string {
  return `
    <section class="bl-hs-shell" data-testid="hero-select-shell" aria-label="烽垣三路英雄选择与开局编队">
      <header class="bl-hs-header" data-role="header">${renderHeroSelectHeaderHtml(vm)}</header>
      <div class="bl-hs-body">
        <section class="bl-hs-roster-pane" data-role="roster" aria-label="${vm.roster.length} 名英雄名册">${renderRosterPaneHtml(vm)}</section>
        <aside class="bl-hs-dossier-pane" data-role="dossier" aria-label="聚焦英雄战术档案">${renderInspectedDossierHtml(vm, inspectedSkillSlot, dossierMode, activeBuildPathId)}</aside>
      </div>
      <footer class="bl-hs-footer" data-role="footer" aria-label="出征编队与分路配置">${renderSquadFooterHtml(vm)}</footer>
    </section>
  `;
}

/**
 * 挂载「烽火与星图」1 主控 + 2 随从英雄选择与开局编队组件（零第三方依赖，纯 TypeScript + DOM + 程序化 SVG）。
 */
export function mountHeroSelect(
  container: HTMLElement,
  actions: HeroSelectActions,
  initialInput: HeroSelectInput = {},
): HeroSelectHandle {
  const root = document.createElement('div');
  root.className = 'bl-hs-root';
  root.innerHTML = `
    <section class="bl-hs-shell" data-testid="hero-select-shell" aria-label="烽垣三路英雄选择与开局编队">
      <header class="bl-hs-header" data-role="header"></header>
      <div class="bl-hs-body">
        <section class="bl-hs-roster-pane" data-role="roster" aria-label="${HERO_LIST.length} 名英雄名册"></section>
        <aside class="bl-hs-dossier-pane" data-role="dossier" aria-label="聚焦英雄战术档案"></aside>
      </div>
      <footer class="bl-hs-footer" data-role="footer" aria-label="出征编队与分路配置"></footer>
    </section>
  `;
  container.appendChild(root);

  const headerEl = root.querySelector<HTMLElement>('[data-role="header"]')!;
  const rosterEl = root.querySelector<HTMLElement>('[data-role="roster"]')!;
  const dossierEl = root.querySelector<HTMLElement>('[data-role="dossier"]')!;
  const footerEl = root.querySelector<HTMLElement>('[data-role="footer"]')!;

  let destroyed = false;
  let currentVm: HeroSelectViewModel = buildHeroSelectViewModel(initialInput);
  let currentActiveLanes: readonly LaneId[] = [...currentVm.activeLanes];
  let inspectedSkillSlot: InspectedSkillSlot = 'Q';
  let dossierMode: DossierViewMode = 'overview';
  const selectedBuildPathByHero = new Map<HeroId, string>();
  if (currentVm.selection.mainBuildPathId !== undefined) {
    selectedBuildPathByHero.set(
      currentVm.mainHeroId,
      currentVm.selection.mainBuildPathId,
    );
  }
  let isKeyboardMode = false;
  let pendingFocusTestId: string | null = null;

  function withRememberedMainBuildPath(
    selection: SquadSelection,
  ): SquadSelection {
    if (selection.mainBuildPathId !== undefined) {
      return selection;
    }
    const remembered = selectedBuildPathByHero.get(selection.mainHeroId);
    const valid = resolveValidBuildPathIdForHero(selection.mainHeroId, remembered);
    if (valid === undefined) {
      return selection;
    }
    return {
      ...selection,
      mainBuildPathId: valid,
    };
  }

  function resolveActiveBuildPathId(vm: HeroSelectViewModel): string | null {
    const paths = vm.inspectedHero.buildPaths;
    if (!paths || paths.length === 0) {
      return null;
    }
    const remembered = selectedBuildPathByHero.get(vm.inspectedHeroId);
    if (remembered && paths.some((p) => p.id === remembered)) {
      return remembered;
    }
    return paths[0]!.id;
  }

  let lastHeaderKey = '';
  let lastRosterContentKey = '';
  let lastRosterInspectedId: HeroId | null = null;
  let lastDossierContentKey = '';
  let lastDossierSkillSlot: InspectedSkillSlot | null = null;
  let lastFooterContentKey = '';
  let lastFooterInspectedId: HeroId | null = null;

  function syncRosterInspectedInPlace(heroId: HeroId): void {
    const cards = rosterEl.querySelectorAll<HTMLElement>('.bl-hs-card');
    for (const card of cards) {
      card.classList.toggle(
        'bl-hs-card--inspected',
        card.dataset.heroId === heroId,
      );
    }
    const inspectBtns = rosterEl.querySelectorAll<HTMLElement>(
      '[data-action="inspect-hero"]',
    );
    for (const btn of inspectBtns) {
      btn.setAttribute(
        'aria-pressed',
        btn.dataset.heroId === heroId ? 'true' : 'false',
      );
    }
  }

  function syncDossierSkillInPlace(
    vm: HeroSelectViewModel,
    slot: InspectedSkillSlot,
  ): void {
    const detailHost = dossierEl.querySelector<HTMLElement>(
      '[data-role="skill-detail-host"]',
    );
    if (!detailHost) {
      dossierEl.innerHTML = renderInspectedDossierHtml(
        vm,
        slot,
        dossierMode,
        resolveActiveBuildPathId(vm),
      );
      return;
    }
    const tabs = dossierEl.querySelectorAll<HTMLElement>(
      '[role="tab"][data-action="inspect-skill"]',
    );
    for (const tab of tabs) {
      const isSelected = sanitizeSkillTab(tab.dataset.skillSlot) === slot;
      tab.classList.toggle('bl-hs-skill-tab--active', isSelected);
      tab.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      tab.setAttribute('tabindex', isSelected ? '0' : '-1');
    }
    detailHost.innerHTML = renderSkillDetailHtml(vm.inspectedHero, slot);
    const panel = detailHost.querySelector<HTMLElement>(
      '[data-testid="skill-detail-panel"]',
    );
    if (panel) {
      panel.scrollTop = 0;
    }
  }

  function syncFooterInspectedInPlace(heroId: HeroId): void {
    const cards = footerEl.querySelectorAll<HTMLElement>('.bl-hs-member-card');
    for (const card of cards) {
      card.classList.toggle(
        'bl-hs-member-card--inspected',
        card.dataset.heroId === heroId,
      );
    }
  }

  function matchesFocusVisible(el: HTMLElement): boolean {
    try {
      return typeof el.matches === 'function' && el.matches(':focus-visible');
    } catch {
      return false;
    }
  }

  function captureKeyboardFocusTestId(): string | null {
    if (pendingFocusTestId !== null) {
      const targetId = pendingFocusTestId;
      pendingFocusTestId = null;
      return targetId;
    }
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !root.contains(active)) {
      return null;
    }
    if (!isKeyboardMode && !matchesFocusVisible(active)) {
      return null;
    }
    return active.dataset.testid ?? null;
  }

  function restoreKeyboardFocus(
    testId: string | null,
    vm: HeroSelectViewModel = currentVm,
  ): void {
    if (!testId) {
      return;
    }
    const candidates = root.querySelectorAll<HTMLElement>('[data-testid]');
    for (const candidate of candidates) {
      if (candidate.dataset.testid === testId) {
        if (document.activeElement !== candidate) {
          candidate.focus({ preventScroll: true });
        }
        return;
      }
    }
    // 若先前聚焦的分路按钮因 activeLanes 切换被移除，平滑回落至该随从当前激活的分路按钮
    const removedLaneMatch = /^lane-comp([12])-(?:left|mid|right)$/.exec(testId);
    if (removedLaneMatch) {
      const compNum = removedLaneMatch[1]!;
      const compIdx = compNum === '1' ? 0 : 1;
      const preferredTestId = `lane-comp${compNum}-${vm.companionLanes[compIdx]}`;
      const secondaryTestId = `lane-comp${compNum}-${normalizeActiveLanes(vm.activeLanes)[0]!}`;
      let fallbackEl: HTMLElement | null = null;
      for (const candidate of candidates) {
        if (candidate.dataset.testid === preferredTestId) {
          fallbackEl = candidate;
          break;
        }
        if (fallbackEl === null && candidate.dataset.testid === secondaryTestId) {
          fallbackEl = candidate;
        }
      }
      if (fallbackEl && document.activeElement !== fallbackEl) {
        fallbackEl.focus({ preventScroll: true });
      }
      return;
    }
    if (testId.startsWith('pairing-chip-')) {
      const fallbackInspectId = `inspect-hero-${vm.inspectedHeroId}`;
      for (const candidate of candidates) {
        if (candidate.dataset.testid === fallbackInspectId) {
          if (document.activeElement !== candidate) {
            candidate.focus({ preventScroll: true });
          }
          return;
        }
      }
    }
  }

  function render(vm: HeroSelectViewModel): void {
    const focusTestId = captureKeyboardFocusTestId();
    const rosterSquadKey = `${vm.mainHeroId}|${vm.companionHeroIds[0]}:${vm.companionLanes[0]}|${vm.companionHeroIds[1]}:${vm.companionLanes[1]}`;
    const squadKey = `${vm.mainHeroId}:${vm.mainBuildPathId ?? ''}|${vm.companionHeroIds[0]}:${vm.companionLanes[0]}|${vm.companionHeroIds[1]}:${vm.companionLanes[1]}`;
    const activeLanesKey = normalizeActiveLanes(vm.activeLanes).join(',');

    const headerKey = `${squadKey}|${vm.activePresetId ?? ''}|${activeLanesKey}`;
    if (headerKey !== lastHeaderKey) {
      lastHeaderKey = headerKey;
      headerEl.innerHTML = renderHeroSelectHeaderHtml(vm);
    }

    const rosterContentKey = `${rosterSquadKey}|${activeLanesKey}`;
    if (rosterContentKey !== lastRosterContentKey) {
      lastRosterContentKey = rosterContentKey;
      lastRosterInspectedId = vm.inspectedHeroId;
      rosterEl.setAttribute('aria-label', `${vm.roster.length} 名英雄名册`);
      rosterEl.innerHTML = renderRosterPaneHtml(vm);
    } else if (vm.inspectedHeroId !== lastRosterInspectedId) {
      lastRosterInspectedId = vm.inspectedHeroId;
      syncRosterInspectedInPlace(vm.inspectedHeroId);
    }

    const activeBuildPathId = resolveActiveBuildPathId(vm);
    const dossierContentKey = `${squadKey}|${vm.inspectedHeroId}|${dossierMode}|${activeBuildPathId ?? ''}|${activeLanesKey}`;
    if (dossierContentKey !== lastDossierContentKey) {
      lastDossierContentKey = dossierContentKey;
      lastDossierSkillSlot = inspectedSkillSlot;
      dossierEl.innerHTML = renderInspectedDossierHtml(
        vm,
        inspectedSkillSlot,
        dossierMode,
        activeBuildPathId,
      );
    } else if (
      dossierMode === 'details' &&
      inspectedSkillSlot !== lastDossierSkillSlot
    ) {
      lastDossierSkillSlot = inspectedSkillSlot;
      syncDossierSkillInPlace(vm, inspectedSkillSlot);
    }

    const footerContentKey = `${squadKey}|${vm.activePresetId ?? ''}|${activeLanesKey}`;
    if (footerContentKey !== lastFooterContentKey) {
      lastFooterContentKey = footerContentKey;
      lastFooterInspectedId = vm.inspectedHeroId;
      footerEl.innerHTML = renderSquadFooterHtml(vm);
    } else if (vm.inspectedHeroId !== lastFooterInspectedId) {
      lastFooterInspectedId = vm.inspectedHeroId;
      syncFooterInspectedInPlace(vm.inspectedHeroId);
    }

    restoreKeyboardFocus(focusTestId, vm);
  }

  function inspectHero(heroId: HeroId): void {
    if (destroyed || !isCanonicalHero(heroId)) {
      return;
    }
    if (currentVm.inspectedHeroId === heroId) {
      return;
    }
    inspectedSkillSlot = 'Q';
    currentVm = buildHeroSelectViewModel({
      ...currentVm.selection,
      inspectedHeroId: heroId,
      activeLanes: currentActiveLanes,
    });
    render(currentVm);
    actions.onInspectHero?.(heroId);
  }

  function inspectSkill(slot: InspectedSkillSlot): void {
    if (destroyed) {
      return;
    }
    const nextSlot = sanitizeSkillTab(slot);
    if (nextSlot === inspectedSkillSlot) {
      if (pendingFocusTestId !== null) {
        const targetId = pendingFocusTestId;
        pendingFocusTestId = null;
        restoreKeyboardFocus(targetId);
      }
      return;
    }
    inspectedSkillSlot = nextSlot;
    render(currentVm);
  }

  function setDossierMode(mode: DossierViewMode): void {
    if (destroyed || (mode !== 'overview' && mode !== 'details')) {
      return;
    }
    if (mode === dossierMode) {
      return;
    }
    dossierMode = mode;
    render(currentVm);
    actions.onDossierModeChange?.(mode);
  }

  function assignHero(heroId: HeroId, slot: SquadSlot): void {
    if (
      destroyed ||
      !isCanonicalHero(heroId) ||
      safeSlotClass(slot) === null
    ) {
      return;
    }
    const nextSelection = withRememberedMainBuildPath(
      assignHeroToSlot(
        currentVm.selection,
        heroId,
        slot,
        currentActiveLanes,
      ),
    );
    const selectionChanged = !areSelectionsEqual(
      currentVm.selection,
      nextSelection,
    );
    const heroChanged = currentVm.inspectedHeroId !== heroId;
    if (!selectionChanged && !heroChanged) {
      return;
    }
    if (heroChanged) {
      inspectedSkillSlot = 'Q';
    }
    currentVm = buildHeroSelectViewModel({
      ...nextSelection,
      inspectedHeroId: heroId,
      activeLanes: currentActiveLanes,
    });
    render(currentVm);
    if (heroChanged) {
      actions.onInspectHero?.(heroId);
    }
    if (selectionChanged) {
      actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
    }
  }

  function selectMainBuildPath(buildPathId: string): void {
    if (destroyed) {
      return;
    }
    const validId = resolveValidBuildPathIdForHero(
      currentVm.mainHeroId,
      buildPathId,
    );
    if (validId === undefined) {
      return;
    }
    selectedBuildPathByHero.set(currentVm.mainHeroId, validId);
    const nextSelection = setMainBuildPath(
      currentVm.selection,
      validId,
      currentActiveLanes,
    );
    if (areSelectionsEqual(currentVm.selection, nextSelection)) {
      render(currentVm);
      return;
    }
    currentVm = buildHeroSelectViewModel({
      ...nextSelection,
      inspectedHeroId: currentVm.inspectedHeroId,
      activeLanes: currentActiveLanes,
    });
    render(currentVm);
    actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
  }

  function selectInspectedBuildPath(buildPathId: string): void {
    if (
      destroyed ||
      !currentVm.inspectedHero.buildPaths.some((p) => p.id === buildPathId)
    ) {
      return;
    }
    selectedBuildPathByHero.set(currentVm.inspectedHeroId, buildPathId);
    if (currentVm.inspectedHeroId === currentVm.mainHeroId) {
      selectMainBuildPath(buildPathId);
      return;
    }
    render(currentVm);
  }

  function updateCompanionLane(
    companionIndex: CompanionIndex,
    lane: LaneId,
  ): void {
    if (
      destroyed ||
      (companionIndex !== 0 && companionIndex !== 1) ||
      !isValidLane(lane) ||
      !currentActiveLanes.includes(lane)
    ) {
      return;
    }
    const nextSelection = setCompanionLane(
      currentVm.selection,
      companionIndex,
      lane,
      currentActiveLanes,
    );
    if (areSelectionsEqual(currentVm.selection, nextSelection)) {
      return;
    }
    currentVm = buildHeroSelectViewModel({
      ...nextSelection,
      inspectedHeroId: currentVm.inspectedHeroId,
      activeLanes: currentActiveLanes,
    });
    render(currentVm);
    actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
  }

  function setActiveLanes(lanes: readonly LaneId[]): void {
    if (destroyed) {
      return;
    }
    const nextActiveLanes = normalizeActiveLanes(lanes);
    const lanesAlreadyValid =
      nextActiveLanes.includes(currentVm.companionLanes[0]) &&
      nextActiveLanes.includes(currentVm.companionLanes[1]);
    if (
      areLaneListsEqual(currentActiveLanes, nextActiveLanes) &&
      lanesAlreadyValid
    ) {
      return;
    }
    const prevSelection = currentVm.selection;
    currentActiveLanes = [...nextActiveLanes];
    currentVm = buildHeroSelectViewModel({
      ...currentVm.selection,
      inspectedHeroId: currentVm.inspectedHeroId,
      activeLanes: currentActiveLanes,
    });
    render(currentVm);
    if (!areSelectionsEqual(prevSelection, currentVm.selection)) {
      actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
    }
  }

  function applyPreset(presetId: SquadPresetId): void {
    if (destroyed) {
      return;
    }
    const rawNextSelection = applySquadPreset(presetId, currentActiveLanes);
    if (!rawNextSelection) {
      return;
    }
    const nextSelection = withRememberedMainBuildPath(rawNextSelection);
    const selectionChanged = !areSelectionsEqual(
      currentVm.selection,
      nextSelection,
    );
    const heroChanged = currentVm.inspectedHeroId !== nextSelection.mainHeroId;
    const skillChanged = inspectedSkillSlot !== 'Q';
    inspectedSkillSlot = 'Q';
    if (selectionChanged || heroChanged || skillChanged) {
      currentVm = buildHeroSelectViewModel({
        ...nextSelection,
        inspectedHeroId: nextSelection.mainHeroId,
        activeLanes: currentActiveLanes,
      });
      render(currentVm);
    }
    actions.onApplyPreset?.(presetId, cloneSelection(currentVm.selection));
    if (heroChanged) {
      actions.onInspectHero?.(currentVm.inspectedHeroId);
    }
    if (selectionChanged) {
      actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
    }
  }

  function applyRecommendedPairing(heroId?: HeroId): void {
    if (destroyed) {
      return;
    }
    if (heroId !== undefined && !isCanonicalHero(heroId)) {
      return;
    }
    const targetHeroId = heroId ?? currentVm.inspectedHeroId;
    const rawNextSelection = applyHeroRecommendedPairing(
      targetHeroId,
      currentActiveLanes,
    );
    if (!rawNextSelection) {
      return;
    }
    const nextSelection = withRememberedMainBuildPath(rawNextSelection);
    const selectionChanged = !areSelectionsEqual(
      currentVm.selection,
      nextSelection,
    );
    const heroChanged = currentVm.inspectedHeroId !== targetHeroId;
    if (!selectionChanged && !heroChanged) {
      return;
    }
    if (heroChanged) {
      inspectedSkillSlot = 'Q';
    }
    currentVm = buildHeroSelectViewModel({
      ...nextSelection,
      inspectedHeroId: targetHeroId,
      activeLanes: currentActiveLanes,
    });
    render(currentVm);
    if (heroChanged) {
      actions.onInspectHero?.(targetHeroId);
    }
    if (selectionChanged) {
      actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
    }
  }

  function confirm(): SquadSelection {
    const confirmed = cloneSelection(currentVm.selection);
    if (!destroyed) {
      actions.onConfirm(confirmed);
    }
    return confirmed;
  }

  function handlePointerDown(): void {
    isKeyboardMode = false;
  }

  function handleKeyDown(event: Event): void {
    if (destroyed) {
      return;
    }
    const keyEvent = event as KeyboardEvent;
    const key = keyEvent.key;
    if (
      key === 'Tab' ||
      key === 'Enter' ||
      key === ' ' ||
      key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === 'ArrowUp' ||
      key === 'ArrowDown' ||
      key === 'Home' ||
      key === 'End'
    ) {
      isKeyboardMode = true;
    }

    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const mainBuildBtnEl = target.closest<HTMLElement>(
      '[data-action="select-main-build-path"]',
    );
    if (
      mainBuildBtnEl &&
      mainBuildBtnEl.dataset.mainBuildBtn === '1' &&
      currentVm.mainBuildPaths.length >= 2
    ) {
      const paths = currentVm.mainBuildPaths;
      const curIdx = paths.findIndex(
        (p) => p.id === mainBuildBtnEl.dataset.buildPathId,
      );
      if (curIdx >= 0) {
        let nextIdx = -1;
        if (key === 'ArrowRight') {
          nextIdx = (curIdx + 1) % paths.length;
        } else if (key === 'ArrowLeft') {
          nextIdx = (curIdx - 1 + paths.length) % paths.length;
        } else if (key === 'Home') {
          nextIdx = 0;
        } else if (key === 'End') {
          nextIdx = paths.length - 1;
        }
        if (nextIdx >= 0) {
          keyEvent.preventDefault();
          const nextPathId = paths[nextIdx]!.id;
          pendingFocusTestId = `footer-main-build-path-${nextPathId}`;
          selectMainBuildPath(nextPathId);
        }
      }
      return;
    }

    const buildBtnEl = target.closest<HTMLElement>(
      '[data-action="select-build-path"]',
    );
    if (
      buildBtnEl &&
      buildBtnEl.dataset.dossierBuildBtn === '1' &&
      currentVm.inspectedHero.buildPaths.length >= 2
    ) {
      const paths = currentVm.inspectedHero.buildPaths;
      const curIdx = paths.findIndex(
        (p) => p.id === buildBtnEl.dataset.buildPathId,
      );
      if (curIdx >= 0) {
        let nextIdx = -1;
        if (key === 'ArrowRight') {
          nextIdx = (curIdx + 1) % paths.length;
        } else if (key === 'ArrowLeft') {
          nextIdx = (curIdx - 1 + paths.length) % paths.length;
        } else if (key === 'Home') {
          nextIdx = 0;
        } else if (key === 'End') {
          nextIdx = paths.length - 1;
        }
        if (nextIdx >= 0) {
          keyEvent.preventDefault();
          const nextPathId = paths[nextIdx]!.id;
          pendingFocusTestId = `dossier-build-path-${nextPathId}`;
          selectInspectedBuildPath(nextPathId);
        }
      }
      return;
    }

    const tabEl = target.closest<HTMLElement>(
      '[role="tab"][data-action="inspect-skill"]',
    );
    if (!tabEl) {
      return;
    }
    const currentTabSlot = sanitizeSkillTab(tabEl.dataset.skillSlot);
    const currentIdx = SKILL_TAB_ORDER.indexOf(currentTabSlot);
    if (currentIdx < 0) {
      return;
    }

    let nextIdx = -1;
    if (key === 'ArrowRight') {
      nextIdx = (currentIdx + 1) % SKILL_TAB_ORDER.length;
    } else if (key === 'ArrowLeft') {
      nextIdx =
        (currentIdx - 1 + SKILL_TAB_ORDER.length) % SKILL_TAB_ORDER.length;
    } else if (key === 'Home') {
      nextIdx = 0;
    } else if (key === 'End') {
      nextIdx = SKILL_TAB_ORDER.length - 1;
    }

    if (nextIdx >= 0) {
      keyEvent.preventDefault();
      const nextSlot = SKILL_TAB_ORDER[nextIdx]!;
      pendingFocusTestId = `skill-tab-${nextSlot}`;
      inspectSkill(nextSlot);
    }
  }

  function handleClick(event: Event): void {
    if (destroyed) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const actionEl = target.closest<HTMLElement>('[data-action]');
    if (!actionEl) {
      return;
    }

    const action = actionEl.dataset.action;
    switch (action) {
      case 'inspect-hero': {
        const heroId = actionEl.dataset.heroId;
        if (heroId && isCanonicalHero(heroId)) {
          if (
            heroId !== currentVm.inspectedHeroId &&
            actionEl.dataset.testid?.startsWith('pairing-chip-') &&
            (isKeyboardMode || matchesFocusVisible(actionEl))
          ) {
            pendingFocusTestId = `inspect-hero-${heroId}`;
          }
          inspectHero(heroId);
        }
        break;
      }
      case 'inspect-skill': {
        const slot = actionEl.dataset.skillSlot;
        if (slot) {
          inspectSkill(sanitizeSkillTab(slot));
        }
        break;
      }
      case 'select-main-build-path': {
        const pathId = actionEl.dataset.buildPathId;
        if (pathId) {
          selectMainBuildPath(pathId);
        }
        break;
      }
      case 'select-build-path': {
        const pathId = actionEl.dataset.buildPathId;
        if (pathId) {
          selectInspectedBuildPath(pathId);
        }
        break;
      }
      case 'open-build-path-details': {
        const pathId = actionEl.dataset.buildPathId;
        if (
          pathId &&
          currentVm.inspectedHero.buildPaths.some((p) => p.id === pathId)
        ) {
          selectedBuildPathByHero.set(currentVm.inspectedHeroId, pathId);
          if (isKeyboardMode || matchesFocusVisible(actionEl)) {
            pendingFocusTestId = `dossier-build-path-${pathId}`;
          }
          if (currentVm.inspectedHeroId === currentVm.mainHeroId) {
            const nextSel = setMainBuildPath(
              currentVm.selection,
              pathId,
              currentActiveLanes,
            );
            const selChanged = !areSelectionsEqual(currentVm.selection, nextSel);
            if (selChanged) {
              currentVm = buildHeroSelectViewModel({
                ...nextSel,
                inspectedHeroId: currentVm.inspectedHeroId,
                activeLanes: currentActiveLanes,
              });
            }
            if (dossierMode !== 'details') {
              setDossierMode('details');
            } else {
              render(currentVm);
            }
            if (selChanged) {
              actions.onSelectionChange?.(cloneSelection(currentVm.selection), currentVm);
            }
          } else if (dossierMode !== 'details') {
            setDossierMode('details');
          } else {
            render(currentVm);
          }
        }
        break;
      }
      case 'toggle-dossier-mode': {
        setDossierMode(dossierMode === 'overview' ? 'details' : 'overview');
        break;
      }
      case 'open-skill-details': {
        const slot = actionEl.dataset.skillSlot;
        const nextSlot = slot ? sanitizeSkillTab(slot) : inspectedSkillSlot;
        if (isKeyboardMode || matchesFocusVisible(actionEl)) {
          pendingFocusTestId = `skill-tab-${nextSlot}`;
        }
        if (dossierMode !== 'details') {
          inspectedSkillSlot = nextSlot;
          setDossierMode('details');
        } else {
          inspectSkill(nextSlot);
        }
        break;
      }
      case 'assign-hero': {
        const heroId = actionEl.dataset.heroId;
        const slot = actionEl.dataset.slot;
        if (
          heroId &&
          isCanonicalHero(heroId) &&
          (slot === 'main' || slot === 'companion1' || slot === 'companion2')
        ) {
          assignHero(heroId, slot);
        }
        break;
      }
      case 'set-lane': {
        const idxRaw = Number(actionEl.dataset.companionIndex);
        const lane = actionEl.dataset.lane;
        if ((idxRaw === 0 || idxRaw === 1) && isValidLane(lane)) {
          updateCompanionLane(idxRaw, lane);
        }
        break;
      }
      case 'apply-preset': {
        const presetId = actionEl.dataset.presetId;
        if (presetId && SQUAD_PRESETS.some((p) => p.id === presetId)) {
          applyPreset(presetId as SquadPresetId);
        }
        break;
      }
      case 'apply-hero-pairing': {
        const heroId = actionEl.dataset.heroId;
        if (heroId && isCanonicalHero(heroId)) {
          applyRecommendedPairing(heroId);
        }
        break;
      }
      case 'confirm-squad': {
        confirm();
        break;
      }
    }
  }

  root.addEventListener('pointerdown', handlePointerDown);
  root.addEventListener('keydown', handleKeyDown);
  root.addEventListener('click', handleClick);
  render(currentVm);

  return {
    update(vm: HeroSelectViewModel): void {
      if (destroyed) {
        return;
      }
      if (vm.inspectedHeroId !== currentVm.inspectedHeroId) {
        inspectedSkillSlot = 'Q';
      }
      if (vm.selection.mainBuildPathId !== undefined) {
        selectedBuildPathByHero.set(vm.mainHeroId, vm.selection.mainBuildPathId);
      } else {
        selectedBuildPathByHero.delete(vm.mainHeroId);
      }
      currentActiveLanes = [...normalizeActiveLanes(vm.activeLanes)];
      currentVm = vm;
      render(currentVm);
    },
    getViewModel(): HeroSelectViewModel {
      return currentVm;
    },
    getSelection(): SquadSelection {
      return cloneSelection(currentVm.selection);
    },
    getInspectedSkillSlot(): InspectedSkillSlot {
      return inspectedSkillSlot;
    },
    getDossierMode(): DossierViewMode {
      return dossierMode;
    },
    inspectHero,
    inspectSkill,
    setDossierMode,
    assignHero,
    setMainBuildPath: selectMainBuildPath,
    setCompanionLane: updateCompanionLane,
    setActiveLanes,
    applyPreset,
    applyRecommendedPairing,
    confirm,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      selectedBuildPathByHero.clear();
      root.removeEventListener('pointerdown', handlePointerDown);
      root.removeEventListener('keydown', handleKeyDown);
      root.removeEventListener('click', handleClick);
      root.remove();
    },
  };
}
