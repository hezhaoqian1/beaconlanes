import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE, type LaneId, type SimEvent, type SimWorldView, type UnitState } from '../sim/contracts.ts';
import type { LaneAlertStatus } from './laneAlerts.ts';
import {
  createOnboardingGuideState,
  dismissOnboardingGuide,
  evaluateOnboardingCard,
  loadOnboardingCompleted,
  ONBOARDING_STORAGE_KEY,
  pickRecommendedSupportLane,
  recordOnboardingAction,
  resetOnboardingGuideState,
  saveOnboardingCompleted,
  setOnboardingCollapsed,
  updateOnboardingFromWorld,
} from './onboardingGuide.ts';

function makeMockHero(overrides: Partial<UnitState> = {}): UnitState {
  return {
    id: 10,
    kind: 'hero',
    team: 'ally',
    lane: 'mid',
    pos: { x: 600, y: 1200 },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 18,
    hp: 510,
    maxHp: 510,
    shield: 0,
    mana: 310,
    maxMana: 310,
    attackDamage: 64,
    abilityPower: 0,
    armor: 20,
    magicResist: 20,
    attackSpeed: 0.9,
    attackRange: 315,
    moveSpeed: 188,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x3de09a,
    name: '风翎',
    isPlayer: true,
    items: [],
    ...overrides,
  };
}

function makeMockTower(id: number, lane: LaneId, hp: number, maxHp = 1350): UnitState {
  const xByLane: Record<LaneId, number> = { left: 200, mid: 600, right: 1000 };
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane,
    towerTier: 'outer',
    pos: { x: xByLane[lane], y: 740 },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 30,
    hp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 62,
    abilityPower: 0,
    armor: 32,
    magicResist: 32,
    attackSpeed: 1.04,
    attackRange: 265,
    moveSpeed: 0,
    attackCooldownTicks: 0,
    alive: hp > 0,
    flying: false,
    statuses: [],
    accentColor: 0xe8a838,
    name: '前哨塔',
  };
}

function makeMockAlerts(
  overrides: Partial<Record<LaneId, Partial<LaneAlertStatus>>> = {},
): Record<LaneId, LaneAlertStatus> {
  const base = (lane: LaneId): LaneAlertStatus => ({
    lane,
    urgency: 'safe',
    reason: '稳固',
    enemyCount: 0,
    allyCount: 0,
    livingTowers: 3,
    missingTowers: 0,
    rebuildingTowers: 0,
    minRebuildWavesLeft: 0,
    breachedTier: null,
    breachTowerPos: null,
    isLeaking: false,
    leakKind: 'none',
    leakingEnemyCount: 0,
    focusPos: { x: lane === 'left' ? 200 : lane === 'right' ? 1000 : 600, y: 740 },
    ...overrides[lane],
  });
  return { left: base('left'), mid: base('mid'), right: base('right') };
}

function makeMockView(overrides: Partial<SimWorldView> = {}): SimWorldView {
  return {
    seed: 20261129,
    tick: 0,
    phase: 'prep',
    wave: 1,
    maxWaves: 20,
    phaseRemainingTicks: 900,
    mapWidth: 1200,
    mapHeight: 1800,
    activeLanes: ['left', 'mid', 'right'],
    laneWaypoints: { left: [], mid: [], right: [] },
    beaconId: 1,
    playerHeroId: 10,
    units: [
      makeMockHero(),
      makeMockTower(2, 'left', 1350),
      makeMockTower(3, 'mid', 1350),
      makeMockTower(4, 'right', 1350),
    ],
    projectiles: [],
    zones: [],
    economy: { gold: 500, totalEarned: 500, lastWaveInterest: 0, kills: 0, lastHits: 0 },
    ...overrides,
  };
}

describe('Progressive just-in-time Wave 1-3 onboarding guide (W1 move->skill, W2 repair only, W3 cross-lane support)', () => {
  it('Wave 1 reveals movement first, then switches to Q/F skill casting, then auto-hides after brief confirmation', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero();
    const w1Prep = makeMockView({ phase: 'prep', wave: 1, tick: 0, units: [hero] });

    // Step 1a: ONLY movement prompt + cyan frontline world cue, NO Q/F spotlight yet
    updateOnboardingFromWorld(state, w1Prep, [], hero);
    const c0 = evaluateOnboardingCard(state, w1Prep);
    expect(c0.visible).toBe(true);
    expect(c0.stageWave).toBe(1);
    expect(c0.steps).toHaveLength(1);
    expect(c0.steps[0].id).toBe('w1_move');
    expect(c0.progressText).toBe('1 / 2');
    expect(c0.spotlight).toBeNull();
    expect(c0.ctaAction).toBeNull();
    expect(c0.worldCue?.kind).toBe('frontline');
    expect(c0.worldCue?.targetPos).toEqual({ x: 600, y: 560 });

    // Moving > 45px immediately transitions to Step 1b: Q/F casting + Q/F HUD spotlight
    const movedHero = makeMockHero({ pos: { x: 600, y: 1120 } });
    updateOnboardingFromWorld(state, w1Prep, [], movedHero);
    const c1 = evaluateOnboardingCard(state, w1Prep);
    expect(c1.visible).toBe(true);
    expect(c1.steps).toHaveLength(1);
    expect(c1.steps[0].id).toBe('w1_skill');
    expect(c1.progressText).toBe('2 / 2');
    expect(c1.spotlight).toBe('skills_qf');
    expect(c1.ctaAction).toBe('start_wave');

    // Casting Q completes Wave 1 -> brief green toast, clears Q/F spotlight, then auto-hides
    const w1Wave = makeMockView({ phase: 'wave', wave: 1, tick: 120, units: [movedHero] });
    const castEv: SimEvent = {
      type: 'skill_cast',
      tick: 120,
      heroId: 10,
      slot: 'Q',
      pos: { x: 600, y: 1120 },
    };
    updateOnboardingFromWorld(state, w1Wave, [castEv], movedHero);
    const c2 = evaluateOnboardingCard(state, w1Wave);
    expect(c2.visible).toBe(true);
    expect(c2.progressText).toBe('✓');
    expect(c2.spotlight).toBeNull();
    expect(c2.ctaAction).toBeNull();
    expect(c2.worldCue).toBeNull();

    const w1Later = makeMockView({ phase: 'wave', wave: 1, tick: 120 + 3 * SIM_TICK_RATE, units: [movedHero] });
    expect(evaluateOnboardingCard(state, w1Later).visible).toBe(false);
  });

  it('Wave 2 stays silent until a tower takes damage, teaches ONLY tower repair, then auto-hides', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero();
    const w2View = makeMockView({
      phase: 'wave',
      wave: 2,
      tick: 2400,
      units: [hero, makeMockTower(3, 'mid', 820, 1350)],
    });

    // When all towers are full HP, stays completely hidden (just-in-time, zero nagging)
    const fullCard = evaluateOnboardingCard(state, w2View, undefined, false, 60);
    expect(fullCard.visible).toBe(false);
    expect(fullCard.spotlight).toBeNull();

    // Once a tower is damaged, immediately pops repair-only prompt + repair spotlight + tower halo
    const dmgCard = evaluateOnboardingCard(
      state,
      w2View,
      undefined,
      true,
      60,
      { x: 600, y: 740 },
    );
    expect(dmgCard.visible).toBe(true);
    expect(dmgCard.stageWave).toBe(2);
    expect(dmgCard.steps).toHaveLength(1);
    expect(dmgCard.steps[0].id).toBe('w2_repair');
    expect(dmgCard.spotlight).toBe('repair_btn');
    expect(dmgCard.ctaAction).toBe('repair_tower');
    expect(dmgCard.worldCue?.kind).toBe('repair_tower');
    expect(dmgCard.worldCue?.targetPos).toEqual({ x: 600, y: 740 });

    // Repair gold_change completes Wave 2 with brief green confirmation, then auto-hides
    updateOnboardingFromWorld(
      state,
      w2View,
      [{ type: 'gold_change', tick: 2410, delta: -60, total: 440, reason: 'repair_tower' }],
      hero,
    );
    const doneCard = evaluateOnboardingCard(state, w2View, undefined, true, 60, { x: 600, y: 740 });
    expect(doneCard.visible).toBe(true);
    expect(doneCard.progressText).toBe('✓');
    expect(doneCard.spotlight).toBeNull();
    expect(doneCard.ctaAction).toBeNull();
    expect(doneCard.worldCue).toBeNull();

    const w2After = makeMockView({ phase: 'wave', wave: 2, tick: 2400 + 3 * SIM_TICK_RATE, units: [hero] });
    expect(evaluateOnboardingCard(state, w2After, undefined, true, 60).visible).toBe(false);

    // Early Wave 1 repair stays silently credited even after updateOnboardingFromWorld runs on Wave 2 tick 0
    const earlyState = createOnboardingGuideState();
    const w1Wave = makeMockView({ phase: 'wave', wave: 1, tick: 300 });
    updateOnboardingFromWorld(
      earlyState,
      w1Wave,
      [{ type: 'gold_change', tick: 300, delta: -60, total: 440, reason: 'repair_tower' }],
      hero,
    );
    updateOnboardingFromWorld(earlyState, w2View, [], hero);
    expect(evaluateOnboardingCard(earlyState, w2View, undefined, true, 60).visible).toBe(false);
  });

  it('Wave 3 stays silent in Prep, triggers cross-lane support on Wave 3 combat, updates on peek, and retires cleanly', () => {
    const state = createOnboardingGuideState();
    const midHero = makeMockHero({ pos: { x: 600, y: 880 } });

    // Wave 3 Prep stays quiet (just-in-time) while recording starting lane ('mid')
    const w3Prep = makeMockView({
      phase: 'prep',
      wave: 3,
      tick: 4600,
      units: [midHero, makeMockTower(3, 'mid', 900, 1350), makeMockTower(4, 'right', 640, 1350)],
    });
    updateOnboardingFromWorld(state, w3Prep, [], midHero);
    expect(evaluateOnboardingCard(state, w3Prep, undefined, true, 60).visible).toBe(false);

    // Wave 3 Wave starts -> recommends another lane ('right') and does NOT auto-complete in Mid
    const w3Wave = makeMockView({
      phase: 'wave',
      wave: 3,
      tick: 4800,
      units: [
        midHero,
        makeMockTower(2, 'left', 1200, 1350),
        makeMockTower(3, 'mid', 1100, 1350),
        makeMockTower(4, 'right', 640, 1350),
      ],
    });
    const alerts = makeMockAlerts({
      right: { urgency: 'critical', reason: '前哨塔受袭', focusPos: { x: 1000, y: 740 } },
    });

    expect(pickRecommendedSupportLane(w3Wave, alerts, 'mid').lane).toBe('right');
    updateOnboardingFromWorld(state, w3Wave, [], midHero, alerts);
    const c3 = evaluateOnboardingCard(state, w3Wave, alerts, true, 60);
    expect(c3.visible).toBe(true);
    expect(c3.stageWave).toBe(3);
    expect(c3.title).toContain('右翼');
    expect(c3.progressText).toBe('1 / 2');
    expect(c3.spotlight).toBe('lane_pill');
    expect(c3.spotlightLane).toBe('right');
    expect(c3.ctaAction).toBe('focus_lane');
    expect(c3.ctaLane).toBe('right');
    expect(c3.worldCue?.kind).toBe('support_lane');

    // Peeking camera at Right Lane flips to step 2/2 and keeps golden arrow until hero arrives
    recordOnboardingAction(state, 'focused_lane', 3);
    const peeked = evaluateOnboardingCard(state, w3Wave, alerts, true, 60);
    expect(peeked.visible).toBe(true);
    expect(peeked.progressText).toBe('2 / 2');
    expect(peeked.ctaAction).toBeNull();
    expect(peeked.worldCue?.kind).toBe('support_lane');
    expect(peeked.worldCue?.lane).toBe('right');

    // Walking into Right Lane completes Wave 3 -> brief 3s celebration, then hides permanently (no W4 duplicate)
    const rotatedHero = makeMockHero({ pos: { x: 860, y: 840 } });
    updateOnboardingFromWorld(state, w3Wave, [], rotatedHero, alerts);
    const c3Done = evaluateOnboardingCard(state, w3Wave, alerts, true, 60);
    expect(c3Done.visible).toBe(true);
    expect(c3Done.completedAll).toBe(true);
    expect(c3Done.progressText).toBe('✓');
    expect(c3Done.spotlight).toBeNull();
    expect(c3Done.worldCue).toBeNull();

    const w3Later = makeMockView({ phase: 'wave', wave: 3, tick: 4800 + 3 * SIM_TICK_RATE, units: [rotatedHero] });
    expect(evaluateOnboardingCard(state, w3Later, alerts).visible).toBe(false);

    const w4AfterW3Done = makeMockView({ phase: 'prep', wave: 4, tick: 7200, units: [rotatedHero] });
    updateOnboardingFromWorld(state, w4AfterW3Done, [], rotatedHero, alerts);
    expect(evaluateOnboardingCard(state, w4AfterW3Done, alerts).visible).toBe(false);

    // If starting lane ('mid') itself is critical on Wave 3 tick 0, must NOT silently auto-complete until hero casts a skill defending it
    const midCritState = createOnboardingGuideState();
    const midCritAlerts = makeMockAlerts({
      mid: { urgency: 'critical', reason: '前哨塔受袭', focusPos: { x: 600, y: 740 } },
    });
    updateOnboardingFromWorld(midCritState, w3Prep, [], midHero, midCritAlerts);
    updateOnboardingFromWorld(midCritState, w3Wave, [], midHero, midCritAlerts);
    const midCritTick0 = evaluateOnboardingCard(midCritState, w3Wave, midCritAlerts, true, 60);
    expect(midCritTick0.visible).toBe(true);
    expect(midCritTick0.completedAll).toBe(false);
    updateOnboardingFromWorld(
      midCritState,
      w3Wave,
      [{ type: 'skill_cast', tick: 4810, heroId: 10, slot: 'Q', pos: { x: 600, y: 880 } }],
      midHero,
      midCritAlerts,
    );
    expect(evaluateOnboardingCard(midCritState, w3Wave, midCritAlerts, true, 60).completedAll).toBe(true);

    // [Audit6 R6-BUG-3] Starting Wave 3 Prep south of y=1020 (Mid Wall/Inner Tower / Respawn) must NOT auto-complete when walking north along Mid Lane
    const southState = createOnboardingGuideState();
    const southHeroPrep = makeMockHero({ pos: { x: 600, y: 1080 } });
    const southW3Prep = makeMockView({ phase: 'prep', wave: 3, tick: 4600, units: [southHeroPrep] });
    updateOnboardingFromWorld(southState, southW3Prep, [], southHeroPrep, alerts);
    const northMidHero = makeMockHero({ pos: { x: 600, y: 980 } });
    const southW3Wave = makeMockView({ phase: 'wave', wave: 3, tick: 4800, units: [northMidHero] });
    updateOnboardingFromWorld(southState, southW3Wave, [], northMidHero, alerts);
    expect(southState.supportedLaneW3).toBe(false);
    expect(evaluateOnboardingCard(southState, southW3Wave, alerts, true, 60).visible).toBe(true);
    // Crossing into Right Lane completes Wave 3 cleanly
    updateOnboardingFromWorld(southState, southW3Wave, [], makeMockHero({ pos: { x: 860, y: 840 } }), alerts);
    expect(southState.supportedLaneW3).toBe(true);

    // If Wave 3 was NOT completed before Wave 4, Wave 4 still shows brief 3s farewell then hides
    const skippedW3State = createOnboardingGuideState();
    const w4Start = makeMockView({ phase: 'prep', wave: 4, tick: 7200, units: [midHero] });
    updateOnboardingFromWorld(skippedW3State, w4Start, [], midHero, alerts);
    const farewell = evaluateOnboardingCard(skippedW3State, w4Start, alerts);
    expect(farewell.visible).toBe(true);
    expect(farewell.completedAll).toBe(true);
    const w4After = makeMockView({ phase: 'wave', wave: 4, tick: 7200 + 3 * SIM_TICK_RATE, units: [midHero] });
    expect(evaluateOnboardingCard(skippedW3State, w4After, alerts).visible).toBe(false);
  });

  it('supports collapse, dismiss, end-of-match hiding, clean reset, and safe storage persistence', () => {
    const state = createOnboardingGuideState();
    const view = makeMockView({ phase: 'prep', wave: 1 });

    setOnboardingCollapsed(state, true);
    expect(evaluateOnboardingCard(state, view).collapsed).toBe(true);
    expect(evaluateOnboardingCard(state, view).visible).toBe(true);
    expect(evaluateOnboardingCard(state, view).worldCue).toBeNull();

    dismissOnboardingGuide(state);
    expect(evaluateOnboardingCard(state, view).visible).toBe(false);
    expect(evaluateOnboardingCard(state, view).spotlight).toBeNull();

    recordOnboardingAction(state, 'focused_lane', 3);
    resetOnboardingGuideState(state);
    const fresh = evaluateOnboardingCard(state, view);
    expect(fresh.visible).toBe(true);
    expect(fresh.collapsed).toBe(false);
    expect(fresh.steps[0].id).toBe('w1_move');

    const defeatView = makeMockView({ phase: 'defeat', wave: 2 });
    expect(evaluateOnboardingCard(state, defeatView).visible).toBe(false);

    const map = new Map<string, string>();
    const memStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(loadOnboardingCompleted(memStorage)).toBe(false);
    expect(saveOnboardingCompleted(true, memStorage)).toBe(true);
    expect(map.get(ONBOARDING_STORAGE_KEY)).toBe('1');
    expect(loadOnboardingCompleted(memStorage)).toBe(true);

    const brokenStorage = {
      getItem: () => {
        throw new Error('quota');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadOnboardingCompleted(brokenStorage)).toBe(false);
    expect(saveOnboardingCompleted(true, brokenStorage)).toBe(false);
  });
});
