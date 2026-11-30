import {
  SIM_TICK_RATE,
  type LaneId,
  type SimEvent,
  type SimWorldView,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import type { StorageLike } from '../sim/core/persistence.ts';
import type { LaneAlertStatus } from './laneAlerts.ts';

export const ONBOARDING_STORAGE_KEY = 'beaconlanes:onboarding:v1';
const CAMP_STARTER_ITEM_MIN_GOLD = 260;

export type OnboardingActionKind =
  | 'moved'
  | 'cast_skill'
  | 'bought_item'
  | 'repaired_tower'
  | 'focused_lane';

export type OnboardingSpotlightKind =
  | 'skills_qf'
  | 'shop_btn'
  | 'repair_btn'
  | 'lane_pill'
  | null;

export type OnboardingCtaAction =
  | 'start_wave'
  | 'open_camp'
  | 'repair_tower'
  | 'focus_lane';

export interface OnboardingWorldCue {
  readonly kind: 'frontline' | 'repair_tower' | 'support_lane';
  readonly targetPos: Readonly<Vec2>;
  readonly lane: LaneId | null;
  readonly color: number;
}

export interface OnboardingStepViewModel {
  readonly id: string;
  readonly text: string;
  readonly keyHint?: string;
  readonly completed: boolean;
}

export interface OnboardingCardViewModel {
  readonly visible: boolean;
  readonly collapsed: boolean;
  readonly completedAll: boolean;
  readonly stageWave: 1 | 2 | 3 | 4;
  readonly badge: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly progressText: string;
  readonly steps: readonly OnboardingStepViewModel[];
  readonly ctaLabel: string | null;
  readonly ctaAction: OnboardingCtaAction | null;
  readonly ctaLane: LaneId | null;
  readonly spotlight: OnboardingSpotlightKind;
  readonly spotlightLane: LaneId | null;
  readonly worldCue: OnboardingWorldCue | null;
}

export interface OnboardingGuideState {
  dismissed: boolean;
  collapsed: boolean;
  movedHero: boolean;
  castSkillW1: boolean;
  boughtItemW2: boolean;
  repairedTowerW2: boolean;
  peekedLaneW3: boolean;
  supportedLaneW3: boolean;
  w3StartLane: LaneId | null;
  spawnPos: { x: number; y: number } | null;
  completedBannerStartTick: number | null;
}

const COMPLETION_BANNER_TICKS = 4 * SIM_TICK_RATE; // 4s farewell once Wave 3 clears
const MOVE_DETECT_DIST_SQ = 45 * 45;
const COLOR_GUIDE_CYAN = 0x5ce6d8;
const COLOR_GUIDE_AMBER = 0xf2b84b;
const LANE_LABELS: Readonly<Record<LaneId, string>> = {
  left: '左翼',
  mid: '中路',
  right: '右翼',
};
const LANE_DIR_ARROWS: Readonly<Record<LaneId, string>> = {
  left: '◀',
  mid: '▲',
  right: '▶',
};
const LANE_FALLBACK_POS: Readonly<Record<LaneId, Readonly<Vec2>>> = {
  left: Object.freeze({ x: 200, y: 740 }),
  mid: Object.freeze({ x: 600, y: 740 }),
  right: Object.freeze({ x: 1000, y: 740 }),
};

function getDefaultOnboardingStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted/private-mode storage access errors.
  }
  return null;
}

export function loadOnboardingCompleted(
  storage: StorageLike | null = getDefaultOnboardingStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    return storage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveOnboardingCompleted(
  completed: boolean,
  storage: StorageLike | null = getDefaultOnboardingStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(ONBOARDING_STORAGE_KEY, completed ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}

export function createOnboardingGuideState(): OnboardingGuideState {
  return {
    dismissed: false,
    collapsed: false,
    movedHero: false,
    castSkillW1: false,
    boughtItemW2: false,
    repairedTowerW2: false,
    peekedLaneW3: false,
    supportedLaneW3: false,
    w3StartLane: null,
    spawnPos: null,
    completedBannerStartTick: null,
  };
}

export function resetOnboardingGuideState(state: OnboardingGuideState): void {
  state.dismissed = false;
  state.collapsed = false;
  state.movedHero = false;
  state.castSkillW1 = false;
  state.boughtItemW2 = false;
  state.repairedTowerW2 = false;
  state.peekedLaneW3 = false;
  state.supportedLaneW3 = false;
  state.w3StartLane = null;
  state.spawnPos = null;
  state.completedBannerStartTick = null;
}

export function setOnboardingCollapsed(
  state: OnboardingGuideState,
  collapsed: boolean,
): void {
  state.collapsed = collapsed;
}

export function dismissOnboardingGuide(state: OnboardingGuideState): void {
  state.dismissed = true;
}

export function recordOnboardingAction(
  state: OnboardingGuideState,
  action: OnboardingActionKind,
  wave = 1,
): void {
  switch (action) {
    case 'moved':
      state.movedHero = true;
      break;
    case 'cast_skill':
      if (wave <= 1) {
        state.castSkillW1 = true;
      }
      break;
    case 'bought_item':
      state.boughtItemW2 = true;
      break;
    case 'repaired_tower':
      // Credit tower repair/upgrade/rebuild even if the player learned it early during Wave 1
      state.repairedTowerW2 = true;
      break;
    case 'focused_lane':
      if (wave >= 3) {
        state.peekedLaneW3 = true;
      }
      break;
  }
}

export interface RecommendedLaneSummary {
  readonly lane: LaneId;
  readonly reasonTag: string;
}

/**
 * Picks the single hottest lane on Wave 3 so players immediately know where to rotate
 * without reading any manual (leaking > critical > pressure > lowest tower HP > Right default).
 */
export function pickRecommendedSupportLane(
  view: SimWorldView,
  alerts?: Readonly<Record<LaneId, LaneAlertStatus>>,
): RecommendedLaneSummary {
  if (view.activeLanes.length <= 1) {
    return { lane: 'mid', reasonTag: '守住中路' };
  }

  const minHpRatioByLane: Record<LaneId, number> = { left: 1, mid: 1, right: 1 };
  const destroyedByLane: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
  for (let i = 0; i < view.units.length; i++) {
    const u = view.units[i];
    if (u.kind !== 'tower' || !u.lane) {
      continue;
    }
    if (!u.alive) {
      destroyedByLane[u.lane] += 1;
      minHpRatioByLane[u.lane] = 0;
    } else if (u.maxHp > 0) {
      const ratio = u.hp / u.maxHp;
      if (ratio < minHpRatioByLane[u.lane]) {
        minHpRatioByLane[u.lane] = ratio;
      }
    }
  }

  let bestLane: LaneId = 'right'; // Empirically heaviest wing when all 3 lanes start equal
  let bestScore = -1;
  let bestReason = '右翼偏紧';

  // Tie-break order: right -> mid -> left (matches empirically heaviest lane order)
  const tieOrder: readonly LaneId[] = ['right', 'mid', 'left'];
  for (let i = 0; i < tieOrder.length; i++) {
    const lane = tieOrder[i];
    if (!view.activeLanes.includes(lane)) {
      continue;
    }
    const st = alerts?.[lane];
    let score = 0;
    let reason = `${LANE_LABELS[lane]}偏紧`;

    if (st?.isLeaking) {
      score += 1000 + st.leakingEnemyCount * 20;
      reason = '正在漏兵';
    } else if (st?.urgency === 'critical') {
      score += 500;
      reason = st.reason || '防线告急';
    } else if (st?.urgency === 'pressure') {
      score += 200;
      reason = st.reason || '兵线承压';
    }

    const destroyed = destroyedByLane[lane];
    const minRatio = minHpRatioByLane[lane];
    score += destroyed * 140 + (1 - minRatio) * 180;

    if (!st?.isLeaking && st?.urgency !== 'critical' && minRatio < 0.99 && minRatio > 0) {
      reason = `塔血 ${Math.round(minRatio * 100)}%`;
    } else if (!st?.isLeaking && destroyed > 0) {
      reason = '外塔已破';
    }

    if (score > bestScore) {
      bestScore = score;
      bestLane = lane;
      bestReason = reason;
    }
  }

  return { lane: bestLane, reasonTag: bestReason };
}

function getHeroLaneZone(hero: UnitState): LaneId | null {
  if (hero.pos.x < 420) {
    return 'left';
  }
  if (hero.pos.x > 780) {
    return 'right';
  }
  if (hero.pos.y < 1020) {
    return 'mid';
  }
  return null;
}

function isHeroInLane(hero: UnitState, lane: LaneId): boolean {
  return getHeroLaneZone(hero) === lane;
}

function pickWave1FrontlineTarget(view: SimWorldView, isThreeLane: boolean): Readonly<Vec2> {
  if (view.phase === 'wave') {
    let best: UnitState | null = null;
    let bestY = -Infinity;
    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (!u.alive || u.team !== 'enemy') {
        continue;
      }
      if (!isThreeLane || u.lane === 'mid') {
        if (u.pos.y > bestY) {
          bestY = u.pos.y;
          best = u;
        }
      }
    }
    if (best) {
      return { x: best.pos.x, y: best.pos.y };
    }
  }
  // Just north of Mid Outer Tower (y=620), 300px ahead of player spawn (600, 860) so both
  // the frontline clash ring and the orbiting directional chevron appear cleanly on Frame 0.
  return isThreeLane ? { x: 600, y: 560 } : { x: 600, y: 980 };
}

export function updateOnboardingFromWorld(
  state: OnboardingGuideState,
  view: SimWorldView,
  events: readonly SimEvent[],
  playerHero: UnitState | null,
  alerts?: Readonly<Record<LaneId, LaneAlertStatus>>,
): void {
  const wave = view.wave;
  const playerId = view.playerHeroId;

  if (playerHero) {
    if (state.spawnPos === null) {
      state.spawnPos = { x: playerHero.pos.x, y: playerHero.pos.y };
    } else if (!state.movedHero) {
      const dx = playerHero.pos.x - state.spawnPos.x;
      const dy = playerHero.pos.y - state.spawnPos.y;
      if (dx * dx + dy * dy >= MOVE_DETECT_DIST_SQ) {
        state.movedHero = true;
      }
    }

    if (!state.boughtItemW2 && playerHero.items && playerHero.items.length > 0) {
      state.boughtItemW2 = true;
    }

    if (wave < 3 || (wave === 3 && view.phase === 'prep')) {
      state.w3StartLane = getHeroLaneZone(playerHero);
    } else if (
      wave === 3 &&
      view.phase === 'wave' &&
      !state.supportedLaneW3 &&
      view.activeLanes.length > 1
    ) {
      const heroZone = getHeroLaneZone(playerHero);
      const rec = pickRecommendedSupportLane(view, alerts);
      // Do not silently auto-complete Wave 3 on tick 0 just because the player stayed in the same
      // lane from Wave 2 / Wave 3 Prep; require rotating into a different hot lane (or casting a skill in it).
      if (heroZone === rec.lane && rec.lane !== state.w3StartLane) {
        state.peekedLaneW3 = true;
        state.supportedLaneW3 = true;
      }
    }
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'skill_cast' && ev.heroId === playerId) {
      if (wave <= 1) {
        state.castSkillW1 = true;
      } else if (wave === 3 && view.phase === 'wave') {
        if (view.activeLanes.length <= 1) {
          state.peekedLaneW3 = true;
          state.supportedLaneW3 = true;
        } else if (playerHero && !state.supportedLaneW3) {
          const rec = pickRecommendedSupportLane(view, alerts);
          if (isHeroInLane(playerHero, rec.lane)) {
            state.peekedLaneW3 = true;
            state.supportedLaneW3 = true;
          }
        }
      }
    } else if (ev.type === 'gold_change') {
      if (ev.reason === 'buy_item' || ev.reason.startsWith('buy_item:')) {
        state.boughtItemW2 = true;
      } else if (
        ev.reason === 'repair_tower' ||
        ev.reason === 'upgrade_tower' ||
        ev.reason === 'rebuild_tower'
      ) {
        state.repairedTowerW2 = true;
      }
    } else if (ev.type === 'tower_rebuild_started' || ev.type === 'tower_rebuilt') {
      state.repairedTowerW2 = true;
    }
  }

  if (wave >= 4 && state.completedBannerStartTick === null) {
    state.completedBannerStartTick = view.tick;
  }
}

export function evaluateOnboardingCard(
  state: OnboardingGuideState,
  view: SimWorldView,
  alerts?: Readonly<Record<LaneId, LaneAlertStatus>>,
  hasDamagedTower = false,
  repairCost = 60,
  hasCampShop = false,
  damagedTowerPos: Readonly<Vec2> | null = null,
): OnboardingCardViewModel {
  if (state.dismissed || view.phase === 'victory' || view.phase === 'defeat') {
    return {
      visible: false,
      collapsed: state.collapsed,
      completedAll: view.wave >= 4,
      stageWave: view.wave >= 4 ? 4 : (Math.max(1, Math.min(3, view.wave)) as 1 | 2 | 3),
      badge: '',
      title: '',
      subtitle: null,
      progressText: '',
      steps: [],
      ctaLabel: null,
      ctaAction: null,
      ctaLane: null,
      spotlight: null,
      spotlightLane: null,
      worldCue: null,
    };
  }

  const isThreeLane = view.activeLanes.length > 1;
  const isPrep = view.phase === 'prep';
  const wave = view.wave;

  if (wave >= 4) {
    const startTick = state.completedBannerStartTick ?? view.tick;
    const elapsed = view.tick - startTick;
    if (elapsed >= COMPLETION_BANNER_TICKS) {
      return {
        visible: false,
        collapsed: false,
        completedAll: true,
        stageWave: 4,
        badge: '上手完成',
        title: `迎战 ${view.maxWaves} 波夜潮`,
        subtitle: null,
        progressText: '完成',
        steps: [],
        ctaLabel: null,
        ctaAction: null,
        ctaLane: null,
        spotlight: null,
        spotlightLane: null,
        worldCue: null,
      };
    }
    return {
      visible: true,
      collapsed: false,
      completedAll: true,
      stageWave: 4,
      badge: '上手完成 · 3/3',
      title: `自由迎战 ${view.maxWaves} 波夜潮！`,
      subtitle: isThreeLane ? '提示：每 5 波首领强攻 · 第 6 / 12 / 18 波林地刷新夜幕巨兽' : null,
      progressText: '✓',
      steps: [],
      ctaLabel: null,
      ctaAction: null,
      ctaLane: null,
      spotlight: null,
      spotlightLane: null,
      worldCue: null,
    };
  }

  // Wave 1: movement (WASD) + casting skills (Q/F), spotlighting Q/F cards + frontline world arrow
  if (wave <= 1) {
    const step1Done = state.movedHero;
    const step2Done = state.castSkillW1;
    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w1_move',
        text: 'WASD 移动走位，前往前哨线迎敌',
        keyHint: 'WASD',
        completed: step1Done,
      },
      {
        id: 'w1_skill',
        text: '左键普攻 · 按 Q / F 施放技能',
        keyHint: 'Q / F',
        completed: step2Done,
      },
    ];
    const doneCount = (step1Done ? 1 : 0) + (step2Done ? 1 : 0);
    const needFrontlineCue = !state.collapsed && (!step1Done || !step2Done);

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 1,
      badge: '第 1/3 波 · 操作',
      title: step1Done && step2Done ? '基础操作已掌握！' : '先走位，再放技能',
      subtitle: null,
      progressText: `${doneCount} / 2`,
      steps,
      ctaLabel: isPrep ? '开波迎敌 Space' : null,
      ctaAction: isPrep ? 'start_wave' : null,
      ctaLane: null,
      spotlight: !step2Done ? 'skills_qf' : null,
      spotlightLane: null,
      worldCue: needFrontlineCue
        ? {
            kind: 'frontline',
            targetPos: pickWave1FrontlineTarget(view, isThreeLane),
            lane: 'mid',
            color: COLOR_GUIDE_CYAN,
          }
        : null,
    };
  }

  // Wave 2: Camp Shop starter purchase (when camp enabled) + Tower Repair
  if (wave === 2) {
    const repairDone = state.repairedTowerW2;
    const shopDone = state.boughtItemW2;
    const canAffordRepair = view.economy.gold >= repairCost;
    const canRepairNow = !repairDone && hasDamagedTower && canAffordRepair;
    const canShopNow =
      hasCampShop && isThreeLane && !shopDone && isPrep && view.economy.gold >= CAMP_STARTER_ITEM_MIN_GOLD;

    if (hasCampShop && isThreeLane) {
      const steps: OnboardingStepViewModel[] = [
        {
          id: 'w2_shop',
          text: shopDone
            ? '首件装备已入手！每波备战期可按 B 补装'
            : isPrep
              ? '按 B 进营市买 1 件基础装提升战力'
              : '下波备战期按 B 进营市买基础装',
          keyHint: shopDone ? '已买装' : 'B 营市',
          completed: shopDone,
        },
        {
          id: 'w2_repair',
          text: repairDone
            ? '修塔学会了！塔掉血随时点右上修缮'
            : hasDamagedTower
              ? '点右上亮框「修塔」给掉血塔回血'
              : '等前哨塔掉血后，点右上「修塔」回血',
          keyHint: repairDone ? '已学会' : `${repairCost}g`,
          completed: repairDone,
        },
      ];
      const doneCount = (shopDone ? 1 : 0) + (repairDone ? 1 : 0);

      // Show only one HUD spotlight at a time so the screen stays calm & readable
      let spotlight: OnboardingSpotlightKind = null;
      let ctaLabel: string | null = null;
      let ctaAction: OnboardingCtaAction | null = null;

      if (canShopNow) {
        spotlight = 'shop_btn';
        ctaLabel = '打开营市买装 B';
        ctaAction = 'open_camp';
      } else if (canRepairNow) {
        spotlight = 'repair_btn';
        ctaLabel = `立即修塔 ${repairCost}g`;
        ctaAction = 'repair_tower';
      } else if (!repairDone && hasDamagedTower) {
        spotlight = 'repair_btn';
      }

      const title =
        doneCount === 2
          ? '补装与修塔都学会了！'
          : canShopNow
            ? '备战期进营市买首件装备'
            : repairDone
              ? isPrep
                ? '攒够金币进营市买首件装备'
                : '下波备战期按 B 买首件装备'
              : hasDamagedTower
                ? '塔掉血了，点右上修塔'
                : '留意塔血，准备修塔';

      const worldCue: OnboardingWorldCue | null =
        !state.collapsed && !repairDone && hasDamagedTower && damagedTowerPos
          ? {
              kind: 'repair_tower',
              targetPos: { x: damagedTowerPos.x, y: damagedTowerPos.y },
              lane: null,
              color: COLOR_GUIDE_AMBER,
            }
          : null;

      return {
        visible: true,
        collapsed: state.collapsed,
        completedAll: false,
        stageWave: 2,
        badge: '第 2/3 波 · 补装修塔',
        title,
        subtitle: null,
        progressText: `${doneCount} / 2`,
        steps,
        ctaLabel,
        ctaAction,
        ctaLane: null,
        spotlight,
        spotlightLane: null,
        worldCue,
      };
    }

    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w2_repair',
        text: repairDone
          ? '修塔学会了！塔掉血随时点右上修缮'
          : hasDamagedTower
            ? '点右上亮框「修塔」给掉血塔回血'
            : '等前哨塔掉血后，点右上「修塔」回血',
        keyHint: repairDone ? '已学会' : `${repairCost}g`,
        completed: repairDone,
      },
    ];

    const worldCue: OnboardingWorldCue | null =
      !state.collapsed && !repairDone && hasDamagedTower && damagedTowerPos
        ? {
            kind: 'repair_tower',
            targetPos: { x: damagedTowerPos.x, y: damagedTowerPos.y },
            lane: null,
            color: COLOR_GUIDE_AMBER,
          }
        : null;

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 2,
      badge: '第 2/3 波 · 修塔',
      title: repairDone ? '防线已修缮！' : hasDamagedTower ? '塔掉血了，点右上修塔' : '留意塔血，准备修塔',
      subtitle: null,
      progressText: repairDone ? '1 / 1' : '0 / 1',
      steps,
      ctaLabel: canRepairNow ? `立即修塔 ${repairCost}g` : null,
      ctaAction: canRepairNow ? 'repair_tower' : null,
      ctaLane: null,
      spotlight: !repairDone && hasDamagedTower ? 'repair_btn' : null,
      spotlightLane: null,
      worldCue,
    };
  }

  // Wave 3: Dynamic 3-lane support guidance with in-world directional chevron + minimap pill spotlight
  if (isThreeLane && isPrep && !state.supportedLaneW3) {
    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w3_lane',
        text: '第 3 波起三路并攻，开波后留意左上亮红/黄分路并穿林支援',
        keyHint: 'Space 开波',
        completed: false,
      },
    ];
    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 3,
      badge: '第 3/3 波 · 支援',
      title: '三路攻势将至，准备随时换路支援',
      subtitle: null,
      progressText: '0 / 1',
      steps,
      ctaLabel: '开波迎敌 Space',
      ctaAction: 'start_wave',
      ctaLane: null,
      spotlight: null,
      spotlightLane: null,
      worldCue: null,
    };
  }

  const rec = pickRecommendedSupportLane(view, alerts);
  const laneName = LANE_LABELS[rec.lane];
  const arrow = LANE_DIR_ARROWS[rec.lane];
  const peeked = state.peekedLaneW3;
  const arrived = state.supportedLaneW3;
  const focusPos = alerts?.[rec.lane]?.focusPos ?? LANE_FALLBACK_POS[rec.lane];
  // Guide the player across the woodland crossing toward the lane's defense front rather than the top rift
  const cuePos: Vec2 = {
    x: focusPos.x,
    y: Math.max(focusPos.y, 680),
  };

  if (isThreeLane) {
    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w3_lane',
        text: arrived
          ? `已驰援${laneName}！以后哪路亮红/黄就去哪路`
          : peeked
            ? `已察看${laneName}！沿金色箭头穿林地赶去支援`
            : `${laneName}最吃紧（${rec.reasonTag}），点左上亮框切镜或直接穿林支援`,
        keyHint: `${arrow} ${laneName}`,
        completed: arrived,
      },
    ];

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 3,
      badge: '第 3/3 波 · 支援',
      title: arrived
        ? `已驰援${laneName}！`
        : peeked
          ? `${arrow} 沿箭头前往${laneName}！`
          : `${arrow} 去${laneName}支援！`,
      subtitle: null,
      progressText: arrived ? '1 / 1' : '0 / 1',
      steps,
      ctaLabel: !arrived ? `看${laneName}防线 ${arrow}` : null,
      ctaAction: !arrived ? 'focus_lane' : null,
      ctaLane: !arrived ? rec.lane : null,
      spotlight: !arrived ? 'lane_pill' : null,
      spotlightLane: !arrived ? rec.lane : null,
      worldCue:
        !state.collapsed && !arrived
          ? {
              kind: 'support_lane',
              targetPos: cuePos,
              lane: rec.lane,
              color: COLOR_GUIDE_AMBER,
            }
          : null,
    };
  }

  const steps: OnboardingStepViewModel[] = [
    {
      id: 'w3_lane',
      text: '守住中路前线，用技能拦住攻城兵',
      keyHint: '中路',
      completed: arrived,
    },
  ];

  return {
    visible: true,
    collapsed: state.collapsed,
    completedAll: false,
    stageWave: 3,
    badge: '第 3/3 波 · 支援',
    title: '守住中路前线',
    subtitle: null,
    progressText: arrived ? '1 / 1' : '0 / 1',
    steps,
    ctaLabel: null,
    ctaAction: null,
    ctaLane: null,
    spotlight: null,
    spotlightLane: null,
    worldCue: null,
  };
}
