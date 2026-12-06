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

export type OnboardingActionKind =
  | 'moved'
  | 'cast_skill'
  | 'repaired_tower'
  | 'focused_lane';

export type OnboardingSpotlightKind =
  | 'skills_qf'
  | 'repair_btn'
  | 'lane_pill'
  | null;

export type OnboardingCtaAction =
  | 'start_wave'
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
  w1DoneTick: number | null;
  repairedTowerW2: boolean;
  w2DoneTick: number | null;
  peekedLaneW3: boolean;
  supportedLaneW3: boolean;
  w3DoneTick: number | null;
  w3StartLane: LaneId | null;
  w3WaveStartTick: number | null;
  w3TargetLane: LaneId | null;
  spawnPos: { x: number; y: number } | null;
  completedBannerStartTick: number | null;
}

const STEP_TOAST_TICKS = Math.round(1.8 * SIM_TICK_RATE); // 1.8s green confirmation then auto-hide
const COMPLETION_BANNER_TICKS = Math.round(2.2 * SIM_TICK_RATE); // 2.2s brief graduation pill
const MOVE_DETECT_DIST_SQ = 90 * 90; // purposeful ~0.5s move toward frontline (not a 0.25s twitch)
const W3_PRESSURE_SETTLE_TICKS = Math.round(0.8 * SIM_TICK_RATE); // 0.8s settle after W3 wave spawn
const W3_FALLBACK_SHOW_TICKS = 3 * SIM_TICK_RATE; // 3.0s fallback if all wings start calm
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
const LANE_HOTKEYS: Readonly<Record<LaneId, string>> = {
  left: 'F1',
  mid: 'F2',
  right: 'F3',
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

/**
 * Determines whether the Wave 1-3 onboarding guide should start suppressed for a returning player.
 * Honors explicit `?tutorial=1` overrides, existing career runs (`totalRuns > 0`), and persisted
 * completion/skip state so veterans never see the tutorial pop back up on restarts.
 */
export function shouldSkipOnboardingForPlayer(
  storage: StorageLike | null = getDefaultOnboardingStorage(),
  forceTutorial = false,
  existingTotalRuns = 0,
): boolean {
  if (forceTutorial) {
    return false;
  }
  if (existingTotalRuns > 0) {
    return true;
  }
  return loadOnboardingCompleted(storage);
}

export function createOnboardingGuideState(): OnboardingGuideState {
  return {
    dismissed: false,
    collapsed: false,
    movedHero: false,
    castSkillW1: false,
    w1DoneTick: null,
    repairedTowerW2: false,
    w2DoneTick: null,
    peekedLaneW3: false,
    supportedLaneW3: false,
    w3DoneTick: null,
    w3StartLane: null,
    w3WaveStartTick: null,
    w3TargetLane: null,
    spawnPos: null,
    completedBannerStartTick: null,
  };
}

export function resetOnboardingGuideState(state: OnboardingGuideState): void {
  state.dismissed = false;
  state.collapsed = false;
  state.movedHero = false;
  state.castSkillW1 = false;
  state.w1DoneTick = null;
  state.repairedTowerW2 = false;
  state.w2DoneTick = null;
  state.peekedLaneW3 = false;
  state.supportedLaneW3 = false;
  state.w3DoneTick = null;
  state.w3StartLane = null;
  state.w3WaveStartTick = null;
  state.w3TargetLane = null;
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
      // Credit tower repair/upgrade/rebuild even if the player learned it early during Wave 1
      state.repairedTowerW2 = true;
      if (wave < 2 && state.w2DoneTick === null) {
        state.w2DoneTick = -STEP_TOAST_TICKS;
      }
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
 * Optionally prefers a lane other than `excludeLane` when not actively leaking so Wave 3
 * consistently teaches genuine cross-lane rotation.
 */
export function pickRecommendedSupportLane(
  view: SimWorldView,
  alerts?: Readonly<Record<LaneId, LaneAlertStatus>>,
  excludeLane: LaneId | null = null,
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

  let bestLane: LaneId = excludeLane === 'right' ? 'left' : 'right';
  let bestScore = -Infinity;
  let bestReason = `${LANE_LABELS[bestLane]}偏紧`;

  // Tie-break order: right -> left -> mid (wings first when teaching cross-lane support)
  const tieOrder: readonly LaneId[] = ['right', 'left', 'mid'];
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

    if (excludeLane === lane && !st?.isLeaking) {
      // Gently steer player toward another lane so Wave 3 teaches real cross-lane rotation
      score -= 220;
    }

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

function pickWave1FrontlineTarget(view: SimWorldView, isMultiLane: boolean): Readonly<Vec2> {
  const hasMidLane = view.activeLanes.includes('mid');
  if (view.phase === 'wave') {
    let best: UnitState | null = null;
    let bestY = -Infinity;
    for (let i = 0; i < view.units.length; i++) {
      const u = view.units[i];
      if (!u.alive || u.team !== 'enemy') {
        continue;
      }
      if (!isMultiLane || !hasMidLane || u.lane === 'mid') {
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
  if (!isMultiLane) {
    return { x: 600, y: 980 };
  }
  // On twin_altar (no mid lane), guide north to the central Astral Altar crossroads between both wings;
  // on three_lane, guide just north of Mid Outer Tower (y=620), 300px ahead of player spawn (600, 860).
  return hasMidLane ? { x: 600, y: 560 } : (view.altar?.pos ?? { x: 600, y: 740 });
}

function isLaneHotForSupport(status: LaneAlertStatus | undefined): boolean {
  if (!status) {
    return false;
  }
  return (
    status.isLeaking ||
    status.urgency === 'critical' ||
    status.urgency === 'pressure' ||
    status.missingTowers > 0
  );
}

function isWave3PromptReady(
  state: OnboardingGuideState,
  view: SimWorldView,
  originLane: LaneId,
  alerts?: Readonly<Record<LaneId, LaneAlertStatus>>,
): boolean {
  if (state.w3TargetLane !== null) {
    // Strictly monotonic reveal: once locked & shown, never flicker hidden if a lane cools briefly
    return true;
  }
  if (state.w3WaveStartTick === null) {
    return true;
  }
  const elapsed = Math.max(0, view.tick - state.w3WaveStartTick);
  if (elapsed >= W3_FALLBACK_SHOW_TICKS) {
    return true;
  }
  if (elapsed < W3_PRESSURE_SETTLE_TICKS) {
    return false;
  }
  for (let i = 0; i < view.activeLanes.length; i++) {
    const lane = view.activeLanes[i];
    if (lane !== originLane && isLaneHotForSupport(alerts?.[lane])) {
      return true;
    }
  }
  return false;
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
  const originLane = state.w3StartLane ?? 'mid';

  if (wave === 3 && view.phase === 'wave' && state.w3WaveStartTick === null) {
    state.w3WaveStartTick = view.tick;
  }

  // Lock the Wave 3 recommended support lane once prompt timing settles (only overriding on a true
  // emergency leak on another lane) so the arrow & CTA never flip-flop mid-wave.
  if (
    wave === 3 &&
    view.phase === 'wave' &&
    !state.supportedLaneW3 &&
    view.activeLanes.length > 1 &&
    isWave3PromptReady(state, view, originLane, alerts)
  ) {
    if (state.w3TargetLane === null) {
      state.w3TargetLane = pickRecommendedSupportLane(view, alerts, originLane).lane;
    } else if (alerts && !alerts[state.w3TargetLane]?.isLeaking) {
      for (let i = 0; i < view.activeLanes.length; i++) {
        const lane = view.activeLanes[i];
        if (lane !== originLane && alerts[lane]?.isLeaking) {
          state.w3TargetLane = lane;
          break;
        }
      }
    }
  }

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

    if (wave < 3 || (wave === 3 && view.phase === 'prep')) {
      // Southern central corridor (Mid Wall/Inner Tower, Respawn, Beacon) belongs to Mid so walking
      // north up Mid Lane after respawning never prematurely completes Wave 3 cross-lane support.
      state.w3StartLane = getHeroLaneZone(playerHero) ?? 'mid';
    } else if (
      wave === 3 &&
      view.phase === 'wave' &&
      !state.supportedLaneW3 &&
      view.activeLanes.length > 1
    ) {
      const heroZone = getHeroLaneZone(playerHero);
      const targetLane = state.w3TargetLane ?? pickRecommendedSupportLane(view, alerts, originLane).lane;
      // Complete when arriving at the guided target lane (or another actively pressured/leaking wing),
      // never when staying in the starting lane or wandering into a calm opposite lane while a wing leaks.
      if (
        heroZone !== null &&
        heroZone !== originLane &&
        (heroZone === targetLane || isLaneHotForSupport(alerts?.[heroZone]))
      ) {
        state.peekedLaneW3 = true;
        state.supportedLaneW3 = true;
      }
    }
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'skill_cast' && ev.heroId === playerId) {
      if (wave <= 1 && view.phase === 'wave') {
        // Credit Wave 1 skill cast in real combat (never on empty air during Prep)
        state.castSkillW1 = true;
      } else if (wave === 3 && view.phase === 'wave') {
        if (view.activeLanes.length <= 1) {
          state.peekedLaneW3 = true;
          state.supportedLaneW3 = true;
        } else if (playerHero && !state.supportedLaneW3) {
          const targetLane =
            state.w3TargetLane ?? pickRecommendedSupportLane(view, alerts, originLane).lane;
          if (isHeroInLane(playerHero, targetLane)) {
            state.peekedLaneW3 = true;
            state.supportedLaneW3 = true;
          }
        }
      }
    } else if (ev.type === 'gold_change') {
      if (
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

  if (wave <= 1 && state.movedHero && state.castSkillW1 && state.w1DoneTick === null) {
    state.w1DoneTick = view.tick;
  }
  if (state.repairedTowerW2 && state.w2DoneTick === null) {
    // Only flash the Wave 2 repair toast if repaired during Wave 2; pre-W2 repairs stay silently credited
    state.w2DoneTick = wave === 2 ? view.tick : -STEP_TOAST_TICKS;
  }
  if (wave === 3 && state.supportedLaneW3 && state.w3DoneTick === null) {
    state.w3DoneTick = view.tick;
  }

  if (wave >= 4 && state.completedBannerStartTick === null) {
    state.completedBannerStartTick = view.tick;
  }
}

const EMPTY_STEPS: readonly OnboardingStepViewModel[] = Object.freeze([]);
const HIDDEN_CARD_SINGLETONS: readonly OnboardingCardViewModel[] = (() => {
  const out: OnboardingCardViewModel[] = [];
  for (let stage = 1; stage <= 4; stage++) {
    for (let collapsed = 0; collapsed <= 1; collapsed++) {
      for (let completedAll = 0; completedAll <= 1; completedAll++) {
        out.push(
          Object.freeze({
            visible: false,
            collapsed: collapsed === 1,
            completedAll: completedAll === 1,
            stageWave: stage as 1 | 2 | 3 | 4,
            badge: '',
            title: '',
            subtitle: null,
            progressText: '',
            steps: EMPTY_STEPS,
            ctaLabel: null,
            ctaAction: null,
            ctaLane: null,
            spotlight: null,
            spotlightLane: null,
            worldCue: null,
          }),
        );
      }
    }
  }
  return Object.freeze(out);
})();

function makeHiddenCard(
  state: OnboardingGuideState,
  stageWave: 1 | 2 | 3 | 4,
  completedAll: boolean,
): OnboardingCardViewModel {
  const idx =
    (stageWave - 1) * 4 + (state.collapsed ? 2 : 0) + (completedAll ? 1 : 0);
  return HIDDEN_CARD_SINGLETONS[idx];
}

export function evaluateOnboardingCard(
  state: OnboardingGuideState,
  view: SimWorldView,
  alerts?: Readonly<Record<LaneId, LaneAlertStatus>>,
  hasDamagedTower = false,
  repairCost = 60,
  damagedTowerPos: Readonly<Vec2> | null = null,
  repairHeal = 350,
): OnboardingCardViewModel {
  const clampedStage = (view.wave >= 4 ? 4 : Math.max(1, Math.min(3, view.wave))) as 1 | 2 | 3 | 4;
  if (state.dismissed || view.phase === 'victory' || view.phase === 'defeat') {
    return makeHiddenCard(state, clampedStage, view.wave >= 4 || state.supportedLaneW3);
  }

  const isThreeLane = view.activeLanes.length > 1;
  const isPrep = view.phase === 'prep';
  const wave = view.wave;

  // Wave 4+: auto-retire permanently (skip duplicate toast if Wave 3 already celebrated)
  if (wave >= 4) {
    if (state.w3DoneTick !== null) {
      return makeHiddenCard(state, 4, true);
    }
    const startTick = state.completedBannerStartTick ?? view.tick;
    if (view.tick - startTick >= COMPLETION_BANNER_TICKS) {
      return makeHiddenCard(state, 4, true);
    }
    return {
      visible: true,
      collapsed: false,
      completedAll: true,
      stageWave: 4,
      badge: '引导完成',
      title: `迎战 ${view.maxWaves} 波夜潮`,
      subtitle: null,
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

  // Wave 1: ONLY movement -> then skill casting (progressive step-by-step, zero text walls)
  if (wave <= 1) {
    const moved = state.movedHero;
    const cast = state.castSkillW1;

    if (moved && cast) {
      const doneTick = state.w1DoneTick ?? view.tick;
      if (view.tick - doneTick >= STEP_TOAST_TICKS) {
        return makeHiddenCard(state, 1, false);
      }
      return {
        visible: true,
        collapsed: false,
        completedAll: true,
        stageWave: 1,
        badge: '1/3 · 操作',
        title: '走位与技能已掌握',
        subtitle: null,
        progressText: '✓',
        steps: [
          {
            id: 'w1_done',
            text: '走位与技能已掌握',
            completed: true,
          },
        ],
        ctaLabel: null,
        ctaAction: null,
        ctaLane: null,
        spotlight: null,
        spotlightLane: null,
        worldCue: null,
      };
    }

    // Step 1a: haven't moved yet -> ONLY teach movement + cyan frontline world arrow (no Q/F yet!)
    if (!moved) {
      const hasMidLane = view.activeLanes.includes('mid');
      const laneIntroSub = !isThreeLane
        ? null
        : hasMidLane
          ? '三路开战：你守中路，两位随从各守左右翼'
          : '双翼开战：随从分守双翼，你居中机动支援';
      return {
        visible: true,
        collapsed: state.collapsed,
        completedAll: false,
        stageWave: 1,
        badge: '1/3 · 走位',
        title: 'WASD 移至前哨线',
        subtitle: laneIntroSub,
        progressText: '1 / 2',
        steps: [
          {
            id: 'w1_move',
            text: 'WASD 移至前哨线',
            keyHint: 'WASD',
            completed: false,
          },
        ],
        ctaLabel: null,
        ctaAction: null,
        ctaLane: null,
        spotlight: null,
        spotlightLane: null,
        worldCue: !state.collapsed
          ? {
              kind: 'frontline',
              targetPos: pickWave1FrontlineTarget(view, isThreeLane),
              lane: hasMidLane ? 'mid' : null,
              color: COLOR_GUIDE_CYAN,
            }
          : null,
      };
    }

    // Step 1b-prep: hero reached position during Prep -> prompt starting Wave 1 first (never waste Q/F on empty air!)
    if (isPrep) {
      return {
        visible: true,
        collapsed: state.collapsed,
        completedAll: false,
        stageWave: 1,
        badge: '1/3 · 开波',
        title: '已就位 · 按 Space 开波',
        subtitle: null,
        progressText: '1 / 2',
        steps: [
          {
            id: 'w1_start',
            text: '已就位 · 按 Space 开波',
            keyHint: 'Space',
            completed: false,
          },
        ],
        ctaLabel: '开波 Space',
        ctaAction: 'start_wave',
        ctaLane: null,
        spotlight: null,
        spotlightLane: null,
        worldCue: null,
      };
    }

    // Step 1b-wave: enemies are live -> spotlight Q/F skill cards for real combat cast
    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 1,
      badge: '1/3 · 技能',
      title: '按 Q / F 施放技能',
      subtitle: null,
      progressText: '2 / 2',
      steps: [
        {
          id: 'w1_skill',
          text: '按 Q / F 施放技能',
          keyHint: 'Q / F',
          completed: false,
        },
      ],
      ctaLabel: null,
      ctaAction: null,
      ctaLane: null,
      spotlight: 'skills_qf',
      spotlightLane: null,
      worldCue: !state.collapsed
        ? {
            kind: 'frontline',
            targetPos: pickWave1FrontlineTarget(view, isThreeLane),
            lane: view.activeLanes.includes('mid') ? 'mid' : null,
            color: COLOR_GUIDE_CYAN,
          }
        : null,
    };
  }

  // Wave 2: ONLY Tower Repair — stay completely quiet until a tower is meaningfully hurt AND repair is affordable!
  if (wave === 2) {
    if (state.repairedTowerW2) {
      if (state.w2DoneTick === null || view.tick - state.w2DoneTick >= STEP_TOAST_TICKS) {
        return makeHiddenCard(state, 2, false);
      }
      return {
        visible: true,
        collapsed: false,
        completedAll: true,
        stageWave: 2,
        badge: '2/3 · 修塔',
        title: '防御塔已修缮',
        subtitle: null,
        progressText: '✓',
        steps: [
          {
            id: 'w2_repair',
            text: '防御塔已修缮',
            completed: true,
          },
        ],
        ctaLabel: null,
        ctaAction: null,
        ctaLane: null,
        spotlight: null,
        spotlightLane: null,
        worldCue: null,
      };
    }

    // Just-in-time: do NOT nag if every tower is healthy OR the player cannot afford repair yet
    const canRepairNow = view.economy.gold >= repairCost;
    if (!hasDamagedTower || !canRepairNow) {
      return makeHiddenCard(state, 2, false);
    }

    const worldCue: OnboardingWorldCue | null =
      !state.collapsed && damagedTowerPos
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
      badge: '2/3 · 修塔',
      title: '塔掉血 · 按 H 或点修塔',
      subtitle: `每次 +${Math.max(1, Math.round(Number.isFinite(repairHeal) ? repairHeal : 350))} 耐久 · 按 H / 点右上修塔 / B 营市`,
      progressText: '1 / 1',
      steps: [
        {
          id: 'w2_repair',
          text: '塔掉血 · 按 H 或点修塔',
          keyHint: `H · ${repairCost}g`,
          completed: false,
        },
      ],
      ctaLabel: `修塔 ${repairCost}g (H)`,
      ctaAction: 'repair_tower',
      ctaLane: null,
      spotlight: 'repair_btn',
      spotlightLane: null,
      worldCue,
    };
  }

  // Wave 3: ONLY Cross-Lane Support — stay quiet in Prep, appear once real lane pressure settles!
  if (isThreeLane && isPrep && !state.supportedLaneW3) {
    return makeHiddenCard(state, 3, false);
  }

  if (state.supportedLaneW3) {
    const doneTick = state.w3DoneTick ?? view.tick;
    if (view.tick - doneTick >= COMPLETION_BANNER_TICKS) {
      return makeHiddenCard(state, 3, true);
    }
    return {
      visible: true,
      collapsed: false,
      completedAll: true,
      stageWave: 3,
      badge: '3/3 · 完成',
      title: '新手引导完成',
      subtitle: null,
      progressText: '✓',
      steps: [
        {
          id: 'w3_lane',
          text: '新手引导完成',
          completed: true,
        },
      ],
      ctaLabel: null,
      ctaAction: null,
      ctaLane: null,
      spotlight: null,
      spotlightLane: null,
      worldCue: null,
    };
  }

  const originLane = state.w3StartLane ?? 'mid';
  if (isThreeLane && !isWave3PromptReady(state, view, originLane, alerts)) {
    return makeHiddenCard(state, 3, false);
  }

  const targetLane =
    state.w3TargetLane ?? pickRecommendedSupportLane(view, alerts, originLane).lane;
  const laneName = LANE_LABELS[targetLane];
  const arrow = LANE_DIR_ARROWS[targetLane];
  const peeked = state.peekedLaneW3;
  const targetAlert = alerts?.[targetLane];
  const focusPos = targetAlert?.focusPos ?? LANE_FALLBACK_POS[targetLane];
  // Guide across the woodland crossing toward the lane's defense front rather than the top rift
  const cuePos: Vec2 = {
    x: focusPos.x,
    y: Math.max(focusPos.y, 680),
  };

  if (isThreeLane) {
    const hasMidLane = view.activeLanes.includes('mid');
    const laneHotkey = LANE_HOTKEYS[targetLane];
    const statusWord = targetAlert?.isLeaking
      ? '漏兵'
      : targetAlert?.urgency === 'critical'
        ? '告急'
        : (targetAlert?.missingTowers ?? 0) > 0
          ? '缺口'
          : targetAlert?.urgency === 'pressure'
            ? '承压'
            : null;
    const prompt = peeked
      ? `跟箭头去${laneName}`
      : statusWord !== null
        ? `${laneName}${statusWord} · 去支援`
        : `去${laneName}支援`;
    const subTip = peeked
      ? '穿林地跨路支援随从 · 按 C / WASD 回位镜头'
      : hasMidLane
        ? '点左上分路 / 小地图或按 F1-F3 切镜查看三路'
        : '点左上双翼 / 小地图或按 F1-F3 切镜查看';
    return {
      visible: true,
      collapsed: state.collapsed,
      completedAll: false,
      stageWave: 3,
      badge: hasMidLane ? '3/3 · 三路支援' : '3/3 · 双翼支援',
      title: prompt,
      subtitle: subTip,
      progressText: peeked ? '2 / 2' : '1 / 2',
      steps: [
        {
          id: 'w3_lane',
          text: prompt,
          keyHint: peeked ? `${arrow} WASD` : `${laneHotkey} ${laneName}`,
          completed: false,
        },
      ],
      ctaLabel: !peeked ? `看${laneName} (${laneHotkey})` : null,
      ctaAction: !peeked ? 'focus_lane' : null,
      ctaLane: !peeked ? targetLane : null,
      spotlight: 'lane_pill',
      spotlightLane: targetLane,
      worldCue: !state.collapsed
        ? {
            kind: 'support_lane',
            targetPos: cuePos,
            lane: targetLane,
            color: COLOR_GUIDE_AMBER,
          }
        : null,
    };
  }

  return {
    visible: true,
    collapsed: state.collapsed,
    completedAll: false,
    stageWave: 3,
    badge: '3/3 · 防守',
    title: '守住中路前线',
    subtitle: null,
    progressText: '1 / 1',
    steps: [
      {
        id: 'w3_lane',
        text: '守住中路前线',
        keyHint: '中路',
        completed: false,
      },
    ],
    ctaLabel: null,
    ctaAction: null,
    ctaLane: null,
    spotlight: null,
    spotlightLane: null,
    worldCue: null,
  };
}
