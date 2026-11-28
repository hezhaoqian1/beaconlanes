import {
  SIM_TICK_RATE,
  type SimEvent,
  type SimWorldView,
  type UnitState,
} from '../sim/contracts.ts';

export type OnboardingActionKind =
  | 'moved'
  | 'opened_camp'
  | 'bought_item'
  | 'cast_skill'
  | 'repaired_or_rebuilt'
  | 'focused_lane';

export type OnboardingCtaAction = 'open_camp' | 'start_wave';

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
  readonly tacticalTip: string;
  readonly progressText: string;
  readonly steps: readonly OnboardingStepViewModel[];
  readonly ctaLabel: string | null;
  readonly ctaAction: OnboardingCtaAction | null;
}

export interface OnboardingGuideState {
  dismissed: boolean;
  collapsed: boolean;
  movedHero: boolean;
  openedCamp: boolean;
  boughtItem: boolean;
  castSkillAny: boolean;
  castSkillW1: boolean;
  castSkillW2: boolean;
  castSkillW3: boolean;
  playerCombatW1: boolean;
  playerCombatW2: boolean;
  playerCombatW3: boolean;
  repairedOrRebuilt: boolean;
  focusedOrRoamedLane: boolean;
  spawnPos: { x: number; y: number } | null;
  completedBannerStartTick: number | null;
}

const COMPLETION_BANNER_TICKS = 5 * SIM_TICK_RATE; // 5s farewell once Wave 3 clears
const MOVE_DETECT_DIST_SQ = 45 * 45;
const SIDE_LANE_LEFT_X = 400;
const SIDE_LANE_RIGHT_X = 800;

export function createOnboardingGuideState(): OnboardingGuideState {
  return {
    dismissed: false,
    collapsed: false,
    movedHero: false,
    openedCamp: false,
    boughtItem: false,
    castSkillAny: false,
    castSkillW1: false,
    castSkillW2: false,
    castSkillW3: false,
    playerCombatW1: false,
    playerCombatW2: false,
    playerCombatW3: false,
    repairedOrRebuilt: false,
    focusedOrRoamedLane: false,
    spawnPos: null,
    completedBannerStartTick: null,
  };
}

export function resetOnboardingGuideState(state: OnboardingGuideState): void {
  state.dismissed = false;
  state.collapsed = false;
  state.movedHero = false;
  state.openedCamp = false;
  state.boughtItem = false;
  state.castSkillAny = false;
  state.castSkillW1 = false;
  state.castSkillW2 = false;
  state.castSkillW3 = false;
  state.playerCombatW1 = false;
  state.playerCombatW2 = false;
  state.playerCombatW3 = false;
  state.repairedOrRebuilt = false;
  state.focusedOrRoamedLane = false;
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
    case 'opened_camp':
      state.openedCamp = true;
      break;
    case 'bought_item':
      state.boughtItem = true;
      state.openedCamp = true;
      break;
    case 'cast_skill':
      state.castSkillAny = true;
      if (wave === 1) state.castSkillW1 = true;
      if (wave === 2) state.castSkillW2 = true;
      if (wave === 3) state.castSkillW3 = true;
      break;
    case 'repaired_or_rebuilt':
      state.repairedOrRebuilt = true;
      break;
    case 'focused_lane':
      state.focusedOrRoamedLane = true;
      break;
  }
}

export function updateOnboardingFromWorld(
  state: OnboardingGuideState,
  view: SimWorldView,
  events: readonly SimEvent[],
  playerHero: UnitState | null,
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

    if ((playerHero.items?.length ?? 0) > 0) {
      state.boughtItem = true;
      state.openedCamp = true;
    }

    if (
      view.activeLanes.length > 1 &&
      !state.focusedOrRoamedLane &&
      (playerHero.pos.x < SIDE_LANE_LEFT_X || playerHero.pos.x > SIDE_LANE_RIGHT_X)
    ) {
      state.focusedOrRoamedLane = true;
    }
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'skill_cast' && ev.heroId === playerId) {
      recordOnboardingAction(state, 'cast_skill', wave);
    } else if (ev.type === 'damage' && ev.sourceId === playerId && ev.amount > 0) {
      if (wave === 1) state.playerCombatW1 = true;
      if (wave === 2) state.playerCombatW2 = true;
      if (wave === 3) state.playerCombatW3 = true;
    } else if (ev.type === 'kill' && (ev.killerId === playerId || ev.isLastHitByPlayer)) {
      if (wave === 1) state.playerCombatW1 = true;
      if (wave === 2) state.playerCombatW2 = true;
      if (wave === 3) state.playerCombatW3 = true;
    } else if (ev.type === 'gold_change') {
      if (ev.reason === 'buy_item' || ev.reason.startsWith('buy_item:')) {
        state.boughtItem = true;
        state.openedCamp = true;
      } else if (
        ev.reason === 'repair_tower' ||
        ev.reason === 'upgrade_tower' ||
        ev.reason === 'rebuild_tower'
      ) {
        state.repairedOrRebuilt = true;
      }
    } else if (ev.type === 'tower_rebuild_started' || ev.type === 'tower_rebuilt') {
      state.repairedOrRebuilt = true;
    }
  }

  if (wave >= 4 && state.completedBannerStartTick === null) {
    state.completedBannerStartTick = view.tick;
  }
}

export function evaluateOnboardingCard(
  state: OnboardingGuideState,
  view: SimWorldView,
  canOpenCamp: boolean,
): OnboardingCardViewModel {
  if (state.dismissed || view.phase === 'victory' || view.phase === 'defeat') {
    return {
      visible: false,
      collapsed: state.collapsed,
      completedAll: view.wave >= 4,
      stageWave: view.wave >= 4 ? 4 : (Math.max(1, Math.min(3, view.wave)) as 1 | 2 | 3),
      badge: '',
      title: '',
      tacticalTip: '',
      progressText: '',
      steps: [],
      ctaLabel: null,
      ctaAction: null,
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
        badge: '新兵历练完成',
        title: `迎战 ${view.maxWaves} 波夜潮`,
        tacticalTip: '',
        progressText: '3 / 3',
        steps: [],
        ctaLabel: null,
        ctaAction: null,
      };
    }
    return {
      visible: true,
      collapsed: false,
      completedAll: true,
      stageWave: 4,
      badge: '新兵历练完成 · 3/3',
      title: `防线就绪 · 迎战 ${view.maxWaves} 波夜潮`,
      tacticalTip: '善用备战营市合成成品装与 5% 存金利息（上限 25g），紧盯顶部漏兵红条随时补防。',
      progressText: '完成',
      steps: [],
      ctaLabel: null,
      ctaAction: null,
    };
  }

  if (wave <= 1) {
    const step1Done = state.movedHero;
    const step2Done = state.castSkillW1 || state.castSkillAny || state.playerCombatW1;
    const step3Done = isPrep
      ? false
      : isThreeLane
        ? state.focusedOrRoamedLane || state.playerCombatW1
        : state.playerCombatW1;

    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w1_move',
        text: '按 WASD 移动英雄，灵活拉扯走位',
        keyHint: 'WASD',
        completed: step1Done,
      },
      {
        id: 'w1_combat',
        text: '左键普攻敌兵，按 Q / F 施放技能',
        keyHint: 'Q / F',
        completed: step2Done,
      },
      {
        id: 'w1_engage',
        text: isPrep
          ? '熟悉走位与施法后，按 Space 开启首波夜潮'
          : isThreeLane
            ? '看左上星图：两位随从守边路，可穿林地驰援'
            : '边走边打压低敌兵血线，守住中路前哨塔',
        keyHint: isPrep ? 'Space' : '星图',
        completed: step3Done,
      },
    ];
    const doneCount = steps.filter((s) => s.completed).length;

    const ctaLabel = isPrep ? '立即开波 Space' : null;
    const ctaAction: OnboardingCtaAction | null = isPrep ? 'start_wave' : null;

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 1,
      badge: '新兵指引 · 第 1/3 波',
      title: isPrep ? '熟悉走位与技能施放' : '首波实战：走位施法守线',
      tacticalTip: isPrep
        ? '先用 WASD 走动并朝前试放 Q / F 技能找手感，准备好就按 Space 迎战第一波夜潮。'
        : isThreeLane
          ? '边走边打用 Q / F 清线；左右翼各有随从驻守，留意星图告急随时跨路支援。'
          : '拉开安全距离边走边打，用 Q / F 技能清线，不让敌兵消耗前哨塔。',
      progressText: `${doneCount} / ${steps.length}`,
      steps,
      ctaLabel,
      ctaAction,
    };
  }

  if (wave === 2) {
    const step1Done = state.boughtItem || state.openedCamp;
    const step2Done = state.castSkillW2 || state.playerCombatW2;
    const step3Done = isThreeLane ? state.focusedOrRoamedLane : state.castSkillW2;

    const steps: OnboardingStepViewModel[] = [
      {
        id: 'w2_shop',
        text: '备战按 B 进营市：2 合 1 买装，留金享 5% 利息',
        keyHint: 'B',
        completed: step1Done,
      },
      {
        id: 'w2_shield',
        text: '新敌「盾卫」正面高减伤，用技能或绕侧输出',
        keyHint: 'Q / F / E',
        completed: step2Done,
      },
      {
        id: 'w2_roam',
        text: isThreeLane
          ? '点击左上星图切镜巡查，或穿林地驰援边路'
          : '善用升级解锁的 E 技能配合小兵推线',
        keyHint: isThreeLane ? '切镜/转线' : 'E',
        completed: step3Done,
      },
    ];
    const doneCount = steps.filter((s) => s.completed).length;

    const ctaLabel = isPrep && canOpenCamp && !state.boughtItem ? '打开营市 B' : null;
    const ctaAction: OnboardingCtaAction | null = ctaLabel ? 'open_camp' : null;

    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 2,
      badge: '新兵指引 · 第 2/3 波',
      title: '营市买装与盾卫应对',
      tacticalTip:
        '第 2 波起可按 B 进营市买装合成；备战每存 100g 得 +5g 利息（5%，上限 25g），发育与买装两手抓。',
      progressText: `${doneCount} / ${steps.length}`,
      steps,
      ctaLabel,
      ctaAction,
    };
  }

  // Wave 3
  let allTowersHealthy = true;
  for (let i = 0; i < view.units.length; i++) {
    const u = view.units[i];
    if (u.kind === 'tower' && (!u.alive || u.hp / Math.max(1, u.maxHp) < 0.72)) {
      allTowersHealthy = false;
      break;
    }
  }

  const step1Done = state.castSkillW3 || state.playerCombatW3;
  const step2Done = state.repairedOrRebuilt || allTowersHealthy;

  const steps: OnboardingStepViewModel[] = [
    {
      id: 'w3_threats',
      text: '优先拦截拆塔「攻城车」与无视近战的「夜蝠」',
      keyHint: '集火',
      completed: step1Done,
    },
    {
      id: 'w3_towers',
      text: '塔血告急可修缮（60g）；若塔破，备战 180g 重建',
      keyHint: '修/重建',
      completed: step2Done,
    },
  ];
  const doneCount = steps.filter((s) => s.completed).length;

  return {
    visible: true,
    collapsed: state.collapsed,
    completedAll: false,
    stageWave: 3,
    badge: '新兵指引 · 第 3/3 波',
    title: '攻城破空与破塔告警',
    tacticalTip:
      '任一防御塔倒塌后顶部将亮起红条漏兵告警——点击红条切镜拦截，下个备战期花 180g 重建（2 波完工）。',
    progressText: `${doneCount} / ${steps.length}`,
    steps,
    ctaLabel: isPrep && canOpenCamp && !allTowersHealthy ? '营市修塔 B' : null,
    ctaAction: isPrep && canOpenCamp && !allTowersHealthy ? 'open_camp' : null,
  };
}
