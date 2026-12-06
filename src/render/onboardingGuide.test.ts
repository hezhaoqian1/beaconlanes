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
  shouldSkipOnboardingForPlayer,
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
  it('Wave 1 reveals movement first, prompts Space in Prep (no empty-air Q/F), lights Q/F once Wave starts, then auto-hides', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero();
    const w1Prep = makeMockView({ phase: 'prep', wave: 1, tick: 0, units: [hero] });

    // Step 1a: ONLY movement prompt + cyan frontline world cue + concise 3-lane intro subtitle, NO Q/F spotlight yet
    updateOnboardingFromWorld(state, w1Prep, [], hero);
    const c0 = evaluateOnboardingCard(state, w1Prep);
    expect(c0.visible).toBe(true);
    expect(c0.stageWave).toBe(1);
    expect(c0.steps).toHaveLength(1);
    expect(c0.steps[0].id).toBe('w1_move');
    expect(c0.subtitle).toContain('三路');
    expect(c0.progressText).toBe('1 / 2');
    expect(c0.spotlight).toBeNull();
    expect(c0.ctaAction).toBeNull();
    expect(c0.worldCue?.kind).toBe('frontline');
    expect(c0.worldCue?.targetPos).toEqual({ x: 600, y: 560 });

    // On twin_altar (no mid lane), Wave 1 frontline guides to the central Astral Altar crossroads with 2-wing intro
    const twinPrep = makeMockView({
      phase: 'prep',
      wave: 1,
      tick: 0,
      activeLanes: ['left', 'right'],
      altar: {
        pos: { x: 600, y: 740 },
        radius: 150,
        active: false,
        control: 0,
        owner: 'neutral',
        contested: false,
      },
      units: [hero],
    });
    const twinC0 = evaluateOnboardingCard(createOnboardingGuideState(), twinPrep);
    expect(twinC0.subtitle).toContain('双翼');
    expect(twinC0.worldCue?.lane).toBeNull();
    expect(twinC0.worldCue?.targetPos).toEqual({ x: 600, y: 740 });

    // Tiny 47px twitch (< 90px) keeps Step 1a active so player actually walks toward frontline
    const twitchHero = makeMockHero({ pos: { x: 600, y: 1153 } });
    updateOnboardingFromWorld(state, w1Prep, [], twitchHero);
    expect(evaluateOnboardingCard(state, w1Prep).steps[0].id).toBe('w1_move');

    // Purposeful move (>= 90px) during Prep switches to "已就位 · 按 Space 开波" (no premature Q/F glow on 0 enemies!)
    const movedHero = makeMockHero({ pos: { x: 600, y: 1100 } });
    updateOnboardingFromWorld(state, w1Prep, [], movedHero);
    const c1Prep = evaluateOnboardingCard(state, w1Prep);
    expect(c1Prep.visible).toBe(true);
    expect(c1Prep.steps).toHaveLength(1);
    expect(c1Prep.steps[0].id).toBe('w1_start');
    expect(c1Prep.spotlight).toBeNull();
    expect(c1Prep.ctaAction).toBe('start_wave');

    // Air-casting Q during Prep does NOT prematurely complete the combat skill prompt
    const prepCastEv: SimEvent = {
      type: 'skill_cast',
      tick: 60,
      heroId: 10,
      slot: 'Q',
      pos: { x: 600, y: 1100 },
    };
    updateOnboardingFromWorld(state, w1Prep, [prepCastEv], movedHero);
    expect(state.castSkillW1).toBe(false);

    // Once Wave 1 combat begins -> immediately switches to Q/F skill cast + spotlights Q/F cards
    const w1Wave = makeMockView({ phase: 'wave', wave: 1, tick: 120, units: [movedHero] });
    updateOnboardingFromWorld(state, w1Wave, [], movedHero);
    const c1Wave = evaluateOnboardingCard(state, w1Wave);
    expect(c1Wave.visible).toBe(true);
    expect(c1Wave.steps[0].id).toBe('w1_skill');
    expect(c1Wave.progressText).toBe('2 / 2');
    expect(c1Wave.spotlight).toBe('skills_qf');
    expect(c1Wave.ctaAction).toBeNull();

    // Casting Q in real Wave 1 combat completes Wave 1 -> brief green toast, clears Q/F spotlight, then auto-hides
    const castEv: SimEvent = {
      type: 'skill_cast',
      tick: 150,
      heroId: 10,
      slot: 'Q',
      pos: { x: 600, y: 1100 },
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

  it('Wave 2 stays silent until a tower takes damage AND player can afford repair, then auto-hides', () => {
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

    // When tower is damaged but player has < 60g, stays hidden (never spotlight a disabled repair button)
    const brokeW2View = makeMockView({
      ...w2View,
      economy: { ...w2View.economy, gold: 40 },
    });
    expect(evaluateOnboardingCard(state, brokeW2View, undefined, true, 60, { x: 600, y: 740 }).visible).toBe(false);

    // Once a tower is damaged AND affordable, pops repair-only prompt + H hotkey hint + +350 subtitle + repair spotlight + tower halo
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
    expect(dmgCard.title).toBe('塔掉血 · 按 H 或点修塔');
    expect(dmgCard.subtitle).toContain('+350');
    expect(dmgCard.steps).toHaveLength(1);
    expect(dmgCard.steps[0].id).toBe('w2_repair');
    expect(dmgCard.steps[0].keyHint).toBe('H · 60g');
    expect(dmgCard.ctaLabel).toBe('修塔 60g (H)');
    expect(dmgCard.spotlight).toBe('repair_btn');
    expect(dmgCard.ctaAction).toBe('repair_tower');
    expect(dmgCard.worldCue?.kind).toBe('repair_tower');
    expect(dmgCard.worldCue?.targetPos).toEqual({ x: 600, y: 740 });

    // Repair gold_change completes Wave 2 with brief 1.8s green confirmation, then auto-hides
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

    const w2After = makeMockView({ phase: 'wave', wave: 2, tick: 2400 + Math.round(1.9 * SIM_TICK_RATE), units: [hero] });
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

  it('Wave 3 settles after spawn, locks target lane without flip-flop, rejects calm opposite lane, and retires cleanly', () => {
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

    // Wave 3 tick 0 stays quiet briefly (0.8s settle) so tick-0 spawn bursts don't cause immediate flip-flop
    const w3WaveTick0 = makeMockView({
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

    expect(pickRecommendedSupportLane(w3WaveTick0, alerts, 'mid').lane).toBe('right');
    updateOnboardingFromWorld(state, w3WaveTick0, [], midHero, alerts);
    expect(evaluateOnboardingCard(state, w3WaveTick0, alerts, true, 60).visible).toBe(false);

    // After 0.8s settle (tick 4860) with Right critical -> locks 'right' and displays exact '右翼告急' + F3 hotkey + 3-lane minimap hint
    const w3Wave = { ...w3WaveTick0, tick: 4860 };
    updateOnboardingFromWorld(state, w3Wave, [], midHero, alerts);
    const c3 = evaluateOnboardingCard(state, w3Wave, alerts, true, 60);
    expect(c3.visible).toBe(true);
    expect(c3.stageWave).toBe(3);
    expect(c3.badge).toBe('3/3 · 三路支援');
    expect(c3.title).toBe('右翼告急 · 去支援');
    expect(c3.steps[0].keyHint).toBe('F3 右翼');
    expect(c3.subtitle).toContain('F1-F3');
    expect(c3.ctaLabel).toBe('看右翼 (F3)');
    expect(c3.progressText).toBe('1 / 2');
    expect(c3.spotlight).toBe('lane_pill');
    expect(c3.spotlightLane).toBe('right');
    expect(c3.ctaAction).toBe('focus_lane');
    expect(c3.ctaLane).toBe('right');
    expect(c3.worldCue?.kind).toBe('support_lane');

    // Non-leaking pressure shift to Left must NOT flip-flop locked target away from Right,
    // and when the locked lane cools down to 'safe' it stays visible (monotonic) without contradicting '稳固' with '承压'
    const leftPressureAlerts = makeMockAlerts({
      left: { urgency: 'pressure', reason: '兵线承压', focusPos: { x: 200, y: 740 } },
      right: { urgency: 'safe', reason: '稳固', focusPos: { x: 1000, y: 740 } },
    });
    updateOnboardingFromWorld(state, { ...w3Wave, tick: 4890 }, [], midHero, leftPressureAlerts);
    const cooledCard = evaluateOnboardingCard(
      state,
      { ...w3Wave, tick: 4890 },
      leftPressureAlerts,
      true,
      60,
    );
    expect(cooledCard.visible).toBe(true);
    expect(cooledCard.spotlightLane).toBe('right');
    expect(cooledCard.title).toBe('去右翼支援');
    expect(cooledCard.title).not.toContain('承压');

    // Even if ALL lanes cool briefly to 'safe' before 3.0s, locked Wave 3 prompt never flickers off
    const allSafeAlerts = makeMockAlerts();
    const allSafeCard = evaluateOnboardingCard(
      state,
      { ...w3Wave, tick: 4895 },
      allSafeAlerts,
      true,
      60,
    );
    expect(allSafeCard.visible).toBe(true);
    expect(allSafeCard.spotlightLane).toBe('right');
    expect(allSafeCard.title).not.toContain('承压');

    // Wandering into calm Left lane (while Right is critical) must NOT falsely complete the Wave 3 guide
    const wrongCalmHero = makeMockHero({ pos: { x: 260, y: 840 } });
    updateOnboardingFromWorld(state, { ...w3Wave, tick: 4900 }, [], wrongCalmHero, alerts);
    expect(state.supportedLaneW3).toBe(false);

    // Peeking camera at Right Lane flips to step 2/2 and keeps golden arrow + woodland rotation hint until hero arrives
    recordOnboardingAction(state, 'focused_lane', 3);
    const peeked = evaluateOnboardingCard(state, w3Wave, alerts, true, 60);
    expect(peeked.visible).toBe(true);
    expect(peeked.title).toBe('跟箭头去右翼');
    expect(peeked.steps[0].keyHint).toBe('▶ WASD');
    expect(peeked.subtitle).toContain('穿林地');
    expect(peeked.progressText).toBe('2 / 2');
    expect(peeked.ctaAction).toBeNull();
    expect(peeked.worldCue?.kind).toBe('support_lane');
    expect(peeked.worldCue?.lane).toBe('right');

    // Walking into Right Lane completes Wave 3 -> brief 2.2s celebration, then hides permanently (no W4 duplicate)
    const rotatedHero = makeMockHero({ pos: { x: 860, y: 840 } });
    updateOnboardingFromWorld(state, { ...w3Wave, tick: 4920 }, [], rotatedHero, alerts);
    const c3Done = evaluateOnboardingCard(state, { ...w3Wave, tick: 4920 }, alerts, true, 60);
    expect(c3Done.visible).toBe(true);
    expect(c3Done.completedAll).toBe(true);
    expect(c3Done.progressText).toBe('✓');
    expect(c3Done.spotlight).toBeNull();
    expect(c3Done.worldCue).toBeNull();

    const w3Later = makeMockView({ phase: 'wave', wave: 3, tick: 4920 + Math.round(2.3 * SIM_TICK_RATE), units: [rotatedHero] });
    expect(evaluateOnboardingCard(state, w3Later, alerts).visible).toBe(false);

    const w4AfterW3Done = makeMockView({ phase: 'prep', wave: 4, tick: 7200, units: [rotatedHero] });
    updateOnboardingFromWorld(state, w4AfterW3Done, [], rotatedHero, alerts);
    expect(evaluateOnboardingCard(state, w4AfterW3Done, alerts).visible).toBe(false);

    // If starting lane ('mid') itself is critical on Wave 3, must NOT auto-complete until hero casts a skill defending it
    const midCritState = createOnboardingGuideState();
    const midCritAlerts = makeMockAlerts({
      mid: { urgency: 'critical', reason: '前哨塔受袭', focusPos: { x: 600, y: 740 } },
    });
    updateOnboardingFromWorld(midCritState, w3Prep, [], midHero, midCritAlerts);
    updateOnboardingFromWorld(midCritState, w3WaveTick0, [], midHero, midCritAlerts);
    const w3Fallback = { ...w3WaveTick0, tick: 4800 + 3 * SIM_TICK_RATE };
    updateOnboardingFromWorld(midCritState, w3Fallback, [], midHero, midCritAlerts);
    const midCritCard = evaluateOnboardingCard(midCritState, w3Fallback, midCritAlerts, true, 60);
    expect(midCritCard.visible).toBe(true);
    expect(midCritCard.completedAll).toBe(false);
    updateOnboardingFromWorld(
      midCritState,
      w3Fallback,
      [{ type: 'skill_cast', tick: 4990, heroId: 10, slot: 'Q', pos: { x: 600, y: 880 } }],
      midHero,
      midCritAlerts,
    );
    expect(evaluateOnboardingCard(midCritState, w3Fallback, midCritAlerts, true, 60).completedAll).toBe(true);

    // [Audit6 R6-BUG-3] Starting Wave 3 Prep south of y=1020 (Mid Wall/Inner Tower / Respawn) must NOT auto-complete when walking north along Mid Lane
    const southState = createOnboardingGuideState();
    const southHeroPrep = makeMockHero({ pos: { x: 600, y: 1080 } });
    const southW3Prep = makeMockView({ phase: 'prep', wave: 3, tick: 4600, units: [southHeroPrep] });
    updateOnboardingFromWorld(southState, southW3Prep, [], southHeroPrep, alerts);
    const northMidHero = makeMockHero({ pos: { x: 600, y: 980 } });
    const southW3Wave0 = makeMockView({ phase: 'wave', wave: 3, tick: 4800, units: [northMidHero] });
    updateOnboardingFromWorld(southState, southW3Wave0, [], northMidHero, alerts);
    const southW3Wave = { ...southW3Wave0, tick: 4860 };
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
    expect(shouldSkipOnboardingForPlayer(memStorage, false, 0)).toBe(false);
    // Returning veteran with existing career runs skips onboarding even if onboarding key is absent
    expect(shouldSkipOnboardingForPlayer(memStorage, false, 1)).toBe(true);
    // Explicit ?tutorial=1 override forces onboarding even for veterans or completed saves
    expect(shouldSkipOnboardingForPlayer(memStorage, true, 5)).toBe(false);

    expect(saveOnboardingCompleted(true, memStorage)).toBe(true);
    expect(map.get(ONBOARDING_STORAGE_KEY)).toBe('1');
    expect(loadOnboardingCompleted(memStorage)).toBe(true);
    expect(shouldSkipOnboardingForPlayer(memStorage, false, 0)).toBe(true);
    expect(shouldSkipOnboardingForPlayer(memStorage, true, 0)).toBe(false);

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

  it('[Render-Audit #3 & #7] renders custom repairHeal (+455) in Wave 2 repair subtitle and reuses shared hidden card singleton in retired/dismissed state', () => {
    const state = createOnboardingGuideState();
    const w2View = makeMockView({ phase: 'wave', wave: 2, tick: 3600 });
    const card = evaluateOnboardingCard(
      state,
      w2View,
      undefined,
      true,
      35,
      { x: 600, y: 600 },
      455,
    );
    expect(card.visible).toBe(true);
    expect(card.ctaLabel).toBe('修塔 35g (H)');
    expect(card.subtitle).toContain('+455 耐久');
    expect(card.subtitle).not.toContain('+350 耐久');

    // Retired / dismissed hidden view models must reuse a frozen singleton (0 per-frame allocation)
    dismissOnboardingGuide(state);
    const w10View = makeMockView({ phase: 'wave', wave: 10, tick: 18000 });
    const hiddenA = evaluateOnboardingCard(state, w10View);
    const hiddenB = evaluateOnboardingCard(state, w10View);
    expect(hiddenA.visible).toBe(false);
    expect(hiddenA).toBe(hiddenB);
  });
});
