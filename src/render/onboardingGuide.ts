import {
  SIM_TICK_RATE,
  type LaneId,
  type SimEvent,
  type SimWorldView,
  type UnitState,
} from '../sim/contracts.ts';
import type { LaneAlertStatus } from './laneAlerts.ts';

export type OnboardingActionKind =
  | 'moved'
  | 'cast_skill'
  | 'repaired_tower'
  | 'focused_lane';

export type OnboardingSpotlightKind = 'skills_qf' | 'repair_btn' | 'lane_pill' | null;

export type OnboardingCtaAction = 'start_wave' | 'repair_tower' | 'focus_lane';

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
  readonly progressText: string;
  readonly steps: readonly OnboardingStepViewModel[];
  readonly ctaLabel: string | null;
  readonly ctaAction: OnboardingCtaAction | null;
  readonly ctaLane: LaneId | null;
  readonly spotlight: OnboardingSpotlightKind;
  readonly spotlightLane: LaneId | null;
}

export interface OnboardingGuideState {
  dismissed: boolean;
  collapsed: boolean;
  movedHero: boolean;
  castSkillW1: boolean;
  repairedTowerW2: boolean;
  supportedLaneW3: boolean;
  spawnPos: { x: number; y: number } | null;
  completedBannerStartTick: number | null;
}

const COMPLETION_BANNER_TICKS = 4 * SIM_TICK_RATE; // 4s farewell once Wave 3 clears
const MOVE_DETECT_DIST_SQ = 45 * 45;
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

export function createOnboardingGuideState(): OnboardingGuideState {
  return {
    dismissed: false,
    collapsed: false,
    movedHero: false,
    castSkillW1: false,
    repairedTowerW2: false,
    supportedLaneW3: false,
    spawnPos: null,
    completedBannerStartTick: null,
  };
}

export function resetOnboardingGuideState(state: OnboardingGuideState): void {
  state.dismissed = false;
  state.collapsed = false;
  state.movedHero = false;
  state.castSkillW1 = false;
  state.repairedTowerW2 = false;
  state.supportedLaneW3 = false;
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
    case 'repaired_tower':
      if (wave >= 2) {
        state.repairedTowerW2 = true;
      }
      break;
    case 'focused_lane':
      if (wave >= 3) {
        state.supportedLaneW3 = true;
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

function isHeroInLane(hero: UnitState, lane: LaneId): boolean {
  if (lane === 'left') {
    return hero.pos.x < 420;
  }
  if (lane === 'right') {
    return hero.pos.x > 780;
  }
  return hero.pos.x >= 420 && hero.pos.x <= 780 && hero.pos.y < 1020;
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

    if (wave === 3 && !state.supportedLaneW3 && view.activeLanes.length > 1) {
      const rec = pickRecommendedSupportLane(view, alerts);
      if (isHeroInLane(playerHero, rec.lane)) {
        state.supportedLaneW3 = true;
      }
    }
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'skill_cast' && ev.heroId === playerId) {
      if (wave <= 1) {
        state.castSkillW1 = true;
      } else if (wave === 3 && view.activeLanes.length <= 1) {
        state.supportedLaneW3 = true;
      }
    } else if (ev.type === 'gold_change') {
      if (
        wave >= 2 &&
        (ev.reason === 'repair_tower' ||
          ev.reason === 'upgrade_tower' ||
          ev.reason === 'rebuild_tower')
      ) {
        state.repairedTowerW2 = true;
      }
    } else if (ev.type === 'tower_rebuild_started' || ev.type === 'tower_rebuilt') {
      if (wave >= 2) {
        state.repairedTowerW2 = true;
      }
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
): OnboardingCardViewModel {
  if (state.dismissed || view.phase === 'victory' || view.phase === 'defeat') {
    return {
      visible: false,
      collapsed: state.collapsed,
      completedAll: view.wave >= 4,
      stageWave: view.wave >= 4 ? 4 : (Math.max(1, Math.min(3, view.wave)) as 1 | 2 | 3),
      badge: '',
      title: '',
      progressText: '',
      steps: [],
      ctaLabel: null,
      ctaAction: null,
      ctaLane: null,
      spotlight: null,
      spotlightLane: null,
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
        progressText: '完成',
        steps: [],
        ctaLabel: null,
        ctaAction: null,
        ctaLane: null,
        spotlight: null,
        spotlightLane: null,
      };
    }
    return {
      visible: true,
      collapsed: false,
      completedAll: true,
      stageWave: 4,
      badge: '上手完成 · 3/3',
      title: `自由迎战 ${view.maxWaves} 波夜潮！`,
      progressText: '✓',
      steps: [],
      ctaLabel: null,
      ctaAction: null,
      ctaLane: null,
      spotlight: null,
      spotlightLane: null,
    };
  }

  // Wave 1: ONLY movement (WASD) + casting skills (Q/F), spotlighting Q/F cards
  if (wave <= 1) {
    const step1Done = state.movedHero;
    const step2Done = state.castSkillW1;
    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w1_move',
        text: 'WASD 移动走位',
        keyHint: 'WASD',
        completed: step1Done,
      },
      {
        id: 'w1_skill',
        text: '左键普攻 · 按 Q / F 放技能',
        keyHint: 'Q / F',
        completed: step2Done,
      },
    ];
    const doneCount = (step1Done ? 1 : 0) + (step2Done ? 1 : 0);

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 1,
      badge: '第 1/3 波 · 操作',
      title: '先走位，再放技能',
      progressText: `${doneCount} / 2`,
      steps,
      ctaLabel: isPrep ? '开波迎敌 Space' : null,
      ctaAction: isPrep ? 'start_wave' : null,
      ctaLane: null,
      spotlight: !step2Done ? 'skills_qf' : null,
      spotlightLane: null,
    };
  }

  // Wave 2: ONLY tower repair, spotlighting the top-right Repair button when a tower is damaged
  if (wave === 2) {
    const done = state.repairedTowerW2;
    const canAfford = view.economy.gold >= repairCost;
    const canRepairNow = !done && hasDamagedTower && canAfford;

    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w2_repair',
        text: done
          ? '修塔学会了！塔掉血随时点右上修缮'
          : hasDamagedTower
            ? '点右上亮框「修塔」给掉血塔回血'
            : '等前哨塔掉血后，点右上「修塔」回血',
        keyHint: done ? '已学会' : `${repairCost}g`,
        completed: done,
      },
    ];

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 2,
      badge: '第 2/3 波 · 修塔',
      title: done ? '防线已修缮！' : hasDamagedTower ? '塔掉血了，点右上修塔' : '留意塔血，准备修塔',
      progressText: done ? '1 / 1' : '0 / 1',
      steps,
      ctaLabel: canRepairNow ? `立即修塔 ${repairCost}g` : null,
      ctaAction: canRepairNow ? 'repair_tower' : null,
      ctaLane: null,
      spotlight: !done && hasDamagedTower ? 'repair_btn' : null,
      spotlightLane: null,
    };
  }

  // Wave 3: ONLY dynamic lane-rotation guidance ("where to go right now"), spotlighting the hottest minimap pill
  const rec = pickRecommendedSupportLane(view, alerts);
  const laneName = LANE_LABELS[rec.lane];
  const arrow = LANE_DIR_ARROWS[rec.lane];
  const done = state.supportedLaneW3;

  const steps: OnboardingStepViewModel[] = [
    {
      id: 'w3_lane',
      text: !isThreeLane
        ? '守住中路前线，用技能拦住攻城兵'
        : done
          ? `已支援${laneName}！以后哪路亮红/黄就去哪路`
          : `${laneName}最吃紧（${rec.reasonTag}），点左上亮框切镜或穿林地赶去`,
      keyHint: isThreeLane ? `${arrow} ${laneName}` : '中路',
      completed: done,
    },
  ];

  return {
    visible: true,
    collapsed: state.collapsed,
    completedAll: false,
    stageWave: 3,
    badge: '第 3/3 波 · 支援',
    title: !isThreeLane
      ? '守住中路前线'
      : done
        ? `已驰援${laneName}！`
        : `${arrow} 去${laneName}支援！`,
    progressText: done ? '1 / 1' : '0 / 1',
    steps,
    ctaLabel: isThreeLane && !done ? `看${laneName}防线 ${arrow}` : null,
    ctaAction: isThreeLane && !done ? 'focus_lane' : null,
    ctaLane: isThreeLane && !done ? rec.lane : null,
    spotlight: isThreeLane && !done ? 'lane_pill' : null,
    spotlightLane: isThreeLane && !done ? rec.lane : null,
  };
}
