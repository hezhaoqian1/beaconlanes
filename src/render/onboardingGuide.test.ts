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

describe('Visual-first Wave 1-3 onboarding guide (W1 move+skill, W2 repair, W3 dynamic lane)', () => {
  it('Wave 1 teaches ONLY movement and skill casting with Q/F HUD spotlight', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero();
    const w1Prep = makeMockView({ phase: 'prep', wave: 1, units: [hero] });

    updateOnboardingFromWorld(state, w1Prep, [], hero);
    const c0 = evaluateOnboardingCard(state, w1Prep);
    expect(c0.visible).toBe(true);
    expect(c0.stageWave).toBe(1);
    expect(c0.steps).toHaveLength(2);
    expect(c0.progressText).toBe('0 / 2');
    expect(c0.spotlight).toBe('skills_qf');
    expect(c0.ctaAction).toBe('start_wave');

    // Moving > 45px completes step 1 while Q/F spotlight remains active until a skill is cast
    const movedHero = makeMockHero({ pos: { x: 600, y: 1120 } });
    updateOnboardingFromWorld(state, w1Prep, [], movedHero);
    const c1 = evaluateOnboardingCard(state, w1Prep);
    expect(c1.steps[0].completed).toBe(true);
    expect(c1.steps[1].completed).toBe(false);
    expect(c1.spotlight).toBe('skills_qf');

    // Casting Q completes step 2 and clears the Q/F spotlight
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
    expect(c2.progressText).toBe('2 / 2');
    expect(c2.spotlight).toBeNull();
    expect(c2.ctaAction).toBeNull();
  });

  it('Wave 2 teaches ONLY tower repair with repair-button spotlight & 1-click repair CTA', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero();
    const w2View = makeMockView({
      phase: 'wave',
      wave: 2,
      tick: 2400,
      units: [hero, makeMockTower(3, 'mid', 820, 1350)],
    });

    // When all towers are still full HP, no repair spotlight yet
    const fullCard = evaluateOnboardingCard(state, w2View, undefined, false, 60);
    expect(fullCard.stageWave).toBe(2);
    expect(fullCard.steps).toHaveLength(1);
    expect(fullCard.spotlight).toBeNull();
    expect(fullCard.ctaAction).toBeNull();

    // Once a tower is damaged, spotlight lights up top-right repair button + offers 1-click CTA
    const dmgCard = evaluateOnboardingCard(state, w2View, undefined, true, 60);
    expect(dmgCard.spotlight).toBe('repair_btn');
    expect(dmgCard.ctaAction).toBe('repair_tower');
    expect(dmgCard.steps[0].completed).toBe(false);

    // Repair gold_change event completes Wave 2 and clears spotlight
    updateOnboardingFromWorld(
      state,
      w2View,
      [{ type: 'gold_change', tick: 2410, delta: -60, total: 440, reason: 'repair_tower' }],
      hero,
    );
    const doneCard = evaluateOnboardingCard(state, w2View, undefined, true, 60);
    expect(doneCard.steps[0].completed).toBe(true);
    expect(doneCard.progressText).toBe('1 / 1');
    expect(doneCard.spotlight).toBeNull();
    expect(doneCard.ctaAction).toBeNull();
  });

  it('Wave 3 dynamically points to the hottest lane with minimap-pill spotlight, and auto-retires at Wave 4', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero({ pos: { x: 600, y: 1200 } });
    const w3View = makeMockView({
      phase: 'wave',
      wave: 3,
      tick: 4800,
      units: [
        hero,
        makeMockTower(2, 'left', 1200, 1350),
        makeMockTower(3, 'mid', 1100, 1350),
        makeMockTower(4, 'right', 640, 1350),
      ],
    });
    const alerts = makeMockAlerts({
      right: { urgency: 'critical', reason: '前哨塔受袭' },
    });

    expect(pickRecommendedSupportLane(w3View, alerts).lane).toBe('right');
    const c3 = evaluateOnboardingCard(state, w3View, alerts, true, 60);
    expect(c3.stageWave).toBe(3);
    expect(c3.title).toContain('右翼');
    expect(c3.spotlight).toBe('lane_pill');
    expect(c3.spotlightLane).toBe('right');
    expect(c3.ctaAction).toBe('focus_lane');
    expect(c3.ctaLane).toBe('right');

    // Walking into the recommended right lane (x > 780) auto-completes Wave 3 and clears spotlight
    const rotatedHero = makeMockHero({ pos: { x: 860, y: 920 } });
    updateOnboardingFromWorld(state, w3View, [], rotatedHero, alerts);
    const c3Done = evaluateOnboardingCard(state, w3View, alerts, true, 60);
    expect(c3Done.steps[0].completed).toBe(true);
    expect(c3Done.spotlight).toBeNull();
    expect(c3Done.ctaAction).toBeNull();

    // Wave 4 shows brief 4s farewell, then hides permanently
    const w4Start = makeMockView({ phase: 'prep', wave: 4, tick: 7200, units: [rotatedHero] });
    updateOnboardingFromWorld(state, w4Start, [], rotatedHero, alerts);
    const farewell = evaluateOnboardingCard(state, w4Start, alerts);
    expect(farewell.visible).toBe(true);
    expect(farewell.completedAll).toBe(true);
    expect(farewell.spotlight).toBeNull();

    const w4After = makeMockView({
      phase: 'wave',
      wave: 4,
      tick: 7200 + 4 * SIM_TICK_RATE,
      units: [rotatedHero],
    });
    updateOnboardingFromWorld(state, w4After, [], rotatedHero, alerts);
    expect(evaluateOnboardingCard(state, w4After, alerts).visible).toBe(false);
  });

  it('supports collapse, dismiss, end-of-match hiding, and clean reset', () => {
    const state = createOnboardingGuideState();
    const view = makeMockView({ phase: 'prep', wave: 1 });

    setOnboardingCollapsed(state, true);
    expect(evaluateOnboardingCard(state, view).collapsed).toBe(true);
    expect(evaluateOnboardingCard(state, view).visible).toBe(true);

    dismissOnboardingGuide(state);
    expect(evaluateOnboardingCard(state, view).visible).toBe(false);
    expect(evaluateOnboardingCard(state, view).spotlight).toBeNull();

    recordOnboardingAction(state, 'focused_lane', 3);
    resetOnboardingGuideState(state);
    const fresh = evaluateOnboardingCard(state, view);
    expect(fresh.visible).toBe(true);
    expect(fresh.collapsed).toBe(false);
    expect(fresh.spotlight).toBe('skills_qf');

    const defeatView = makeMockView({ phase: 'defeat', wave: 2 });
    expect(evaluateOnboardingCard(state, defeatView).visible).toBe(false);
  });

  it('Wave 2 with Camp Shop guides starter item purchase in Prep, credits early W1 actions, and emits damaged-tower worldCue', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero({ items: [] });
    const w2Prep = makeMockView({
      phase: 'prep',
      wave: 2,
      tick: 1800,
      units: [hero, makeMockTower(3, 'mid', 900, 1350)],
      economy: { gold: 420, totalEarned: 620, lastWaveInterest: 15, kills: 12, lastHits: 6 },
    });

    // In Wave 2 Prep with >= 260g and 0 items: spotlights Camp Shop first (single calm HUD spotlight)
    const prepShopCard = evaluateOnboardingCard(
      state,
      w2Prep,
      undefined,
      true,
      60,
      true,
      { x: 600, y: 740 },
    );
    expect(prepShopCard.steps).toHaveLength(2);
    expect(prepShopCard.progressText).toBe('0 / 2');
    expect(prepShopCard.spotlight).toBe('shop_btn');
    expect(prepShopCard.ctaAction).toBe('open_camp');
    expect(prepShopCard.worldCue?.kind).toBe('repair_tower');
    expect(prepShopCard.worldCue?.targetPos).toEqual({ x: 600, y: 740 });

    // Buying an item via real HeroSystem prefixed reason ('buy_item:iron_blade') credits step 1
    // even if hero.items snapshot is still empty, transitioning spotlight + CTA to Tower Repair
    updateOnboardingFromWorld(
      state,
      w2Prep,
      [{ type: 'gold_change', tick: 1810, delta: -300, total: 120, reason: 'buy_item:iron_blade' }],
      makeMockHero({ items: [] }),
    );
    const afterBuyCard = evaluateOnboardingCard(
      state,
      w2Prep,
      undefined,
      true,
      60,
      true,
      { x: 600, y: 740 },
    );
    expect(afterBuyCard.steps[0].completed).toBe(true);
    expect(afterBuyCard.steps[1].completed).toBe(false);
    expect(afterBuyCard.progressText).toBe('1 / 2');
    expect(afterBuyCard.spotlight).toBe('repair_btn');
    expect(afterBuyCard.ctaAction).toBe('repair_tower');

    // When repair is already done in Wave 2 combat while shop is still undone, title guides next-prep shop (never contradicts completed repair)
    const repairFirstState = createOnboardingGuideState();
    const w2Combat = makeMockView({
      phase: 'wave',
      wave: 2,
      tick: 2400,
      units: [makeMockHero({ items: [] }), makeMockTower(3, 'mid', 900, 1350)],
    });
    updateOnboardingFromWorld(
      repairFirstState,
      w2Combat,
      [{ type: 'gold_change', tick: 2400, delta: -60, total: 360, reason: 'repair_tower' }],
      makeMockHero({ items: [] }),
    );
    const repairFirstCard = evaluateOnboardingCard(
      repairFirstState,
      w2Combat,
      undefined,
      true,
      60,
      true,
      { x: 600, y: 740 },
    );
    expect(repairFirstCard.steps[0].completed).toBe(false);
    expect(repairFirstCard.steps[1].completed).toBe(true);
    expect(repairFirstCard.title).toBe('下波备战期按 B 买首件装备');
    expect(repairFirstCard.worldCue).toBeNull();

    // Early Wave 1 item purchase & Wave 1 tower repair also carry credit into Wave 2 cleanly
    const earlyState = createOnboardingGuideState();
    const w1Wave = makeMockView({ phase: 'wave', wave: 1, tick: 300 });
    updateOnboardingFromWorld(
      earlyState,
      w1Wave,
      [
        { type: 'gold_change', tick: 300, delta: -300, total: 200, reason: 'buy_item:steel_blade' },
        { type: 'gold_change', tick: 300, delta: -60, total: 140, reason: 'repair_tower' },
      ],
      makeMockHero({ items: ['steel_blade'] }),
    );
    const w2Credited = evaluateOnboardingCard(earlyState, w2Prep, undefined, true, 60, true, { x: 600, y: 740 });
    expect(w2Credited.progressText).toBe('2 / 2');
    expect(w2Credited.spotlight).toBeNull();
    expect(w2Credited.worldCue).toBeNull();

    // Wave 1 Prep frontline cue points ahead of Mid Outer Tower (300px from spawn) so orbiting chevron renders on Frame 0
    const freshW1 = createOnboardingGuideState();
    const w1PrepView = makeMockView({ phase: 'prep', wave: 1, tick: 0 });
    const w1PrepCard = evaluateOnboardingCard(freshW1, w1PrepView, undefined, false, 60, true);
    expect(w1PrepCard.worldCue?.kind).toBe('frontline');
    expect(w1PrepCard.worldCue?.targetPos).toEqual({ x: 600, y: 560 });
  });

  it('Wave 3 keeps in-world directional arrow active after camera peek until hero arrives, and persists completion safely', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero({ pos: { x: 600, y: 1200 } });
    const w3View = makeMockView({
      phase: 'wave',
      wave: 3,
      tick: 5000,
      units: [hero, makeMockTower(4, 'right', 640, 1350)],
    });
    const alerts = makeMockAlerts({
      right: { urgency: 'critical', reason: '前哨塔受袭', focusPos: { x: 1000, y: 740 } },
    });

    // Standing in Mid during Wave 3 Prep OR on tick 0 of Wave 3 (same lane as W2) must NOT prematurely auto-complete Wave 3
    const w3Prep = makeMockView({
      phase: 'prep',
      wave: 3,
      tick: 4600,
      units: [makeMockHero({ pos: { x: 600, y: 880 } }), makeMockTower(3, 'mid', 900, 1350)],
    });
    updateOnboardingFromWorld(state, w3Prep, [], makeMockHero({ pos: { x: 600, y: 880 } }));
    const prepCard = evaluateOnboardingCard(state, w3Prep, undefined, true, 60, true);
    expect(prepCard.steps[0].completed).toBe(false);
    expect(prepCard.ctaAction).toBe('start_wave');
    expect(prepCard.worldCue).toBeNull();

    const w3MidStart = makeMockView({
      phase: 'wave',
      wave: 3,
      tick: 4900,
      units: [makeMockHero({ pos: { x: 600, y: 880 } }), makeMockTower(3, 'mid', 900, 1350)],
    });
    updateOnboardingFromWorld(state, w3MidStart, [], makeMockHero({ pos: { x: 600, y: 880 } }));
    expect(evaluateOnboardingCard(state, w3MidStart, undefined, true, 60, true).steps[0].completed).toBe(false);

    // Peeking camera at Right Lane updates instruction text but keeps worldCue arrow guiding hero there
    recordOnboardingAction(state, 'focused_lane', 3);
    const peekedCard = evaluateOnboardingCard(state, w3View, alerts, true, 60, true);
    expect(peekedCard.steps[0].completed).toBe(false);
    expect(peekedCard.title).toContain('右翼');
    expect(peekedCard.worldCue?.kind).toBe('support_lane');
    expect(peekedCard.worldCue?.lane).toBe('right');
    expect(peekedCard.worldCue?.targetPos).toEqual({ x: 1000, y: 740 });

    // Physically arriving in Right Lane completes Wave 3 and clears worldCue
    const arrivedHero = makeMockHero({ pos: { x: 860, y: 840 } });
    updateOnboardingFromWorld(state, w3View, [], arrivedHero, alerts);
    const arrivedCard = evaluateOnboardingCard(state, w3View, alerts, true, 60, true);
    expect(arrivedCard.steps[0].completed).toBe(true);
    expect(arrivedCard.worldCue).toBeNull();

    // Wave 4 graduation includes Boss/Beast milestone subtitle
    const w4View = makeMockView({ phase: 'prep', wave: 4, tick: 7200, units: [arrivedHero] });
    updateOnboardingFromWorld(state, w4View, [], arrivedHero, alerts);
    const w4Card = evaluateOnboardingCard(state, w4View, alerts);
    expect(w4Card.completedAll).toBe(true);
    expect(w4Card.subtitle).toContain('首领');
    expect(w4Card.subtitle).toContain('夜幕巨兽');

    // Persistence helpers handle normal storage and throwing storage cleanly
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
