import { describe, expect, it } from 'vitest';
import { SIM_TICK_RATE, type SimEvent, type SimWorldView, type UnitState } from '../sim/contracts.ts';
import {
  createOnboardingGuideState,
  dismissOnboardingGuide,
  evaluateOnboardingCard,
  recordOnboardingAction,
  resetOnboardingGuideState,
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

function makeMockTower(id: number, hp: number, maxHp = 1350): UnitState {
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane: 'mid',
    towerTier: 'outer',
    pos: { x: 600, y: 740 },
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
    units: [makeMockHero(), makeMockTower(2, 1350)],
    projectiles: [],
    zones: [],
    economy: { gold: 500, totalEarned: 500, lastWaveInterest: 0, kills: 0, lastHits: 0 },
    ...overrides,
  };
}

describe('Wave 1-3 unobtrusive onboarding guide state machine', () => {
  it('teaches movement and skill casting cleanly on Wave 1 without economy numbers, and auto-completes from live events', () => {
    const state = createOnboardingGuideState();
    const hero = makeMockHero();
    const view1 = makeMockView({ phase: 'prep', wave: 1, units: [hero, makeMockTower(2, 1350)] });

    updateOnboardingFromWorld(state, view1, [], hero);
    const card0 = evaluateOnboardingCard(state, view1, true);
    expect(card0.visible).toBe(true);
    expect(card0.stageWave).toBe(1);
    expect(card0.progressText).toBe('0 / 3');
    expect(card0.ctaAction).toBe('start_wave');
    // Wave 1 focuses on movement & skill feel — no economy/stat jargon numbers
    expect(card0.tacticalTip).not.toMatch(/500g|10%|5%|减伤/);

    // Moving > 45px auto-completes step 1
    const movedHero = makeMockHero({ pos: { x: 600, y: 1120 } });
    updateOnboardingFromWorld(state, view1, [], movedHero);
    const card1 = evaluateOnboardingCard(state, view1, true);
    expect(card1.steps[0].completed).toBe(true);

    // Entering Wave 1 + casting Q + focusing lane completes all 3 Wave 1 steps
    const wave1View = makeMockView({ phase: 'wave', wave: 1, tick: 120, units: [movedHero] });
    recordOnboardingAction(state, 'focused_lane', 1);
    const castEv: SimEvent = {
      type: 'skill_cast',
      tick: 120,
      heroId: 10,
      slot: 'Q',
      pos: { x: 600, y: 1120 },
    };
    updateOnboardingFromWorld(state, wave1View, [castEv], movedHero);
    const card2 = evaluateOnboardingCard(state, wave1View, true);
    expect(card2.steps[1].completed).toBe(true);
    expect(card2.steps[2].completed).toBe(true);
    expect(card2.progressText).toBe('3 / 3');
    expect(card2.ctaAction).toBeNull();
  });

  it('tracks Wave 2 buy_item: prefix + 5% interest copy + single-lane E check, Wave 3 tower repair, and Wave 4 auto-retire', () => {
    const state = createOnboardingGuideState();
    // Test real hooks.ts gold_change format (`buy_item:long_blade`) even when hero.items is empty (e.g. bought then sold)
    const bareHero = makeMockHero({ pos: { x: 260, y: 900 }, items: [] });
    const w2View = makeMockView({ phase: 'wave', wave: 2, tick: 2400, units: [bareHero] });
    const buyEv: SimEvent = {
      type: 'gold_change',
      tick: 2390,
      delta: -300,
      total: 200,
      reason: 'buy_item:long_blade',
    };
    const dmgEv: SimEvent = {
      type: 'damage',
      tick: 2400,
      sourceId: 10,
      targetId: 99,
      amount: 85,
      damageType: 'physical',
      blocked: 0,
      pos: { x: 260, y: 800 },
    };

    updateOnboardingFromWorld(state, w2View, [buyEv, dmgEv], bareHero);
    const w2Card = evaluateOnboardingCard(state, w2View, true);
    expect(w2Card.stageWave).toBe(2);
    expect(w2Card.tacticalTip).toContain('5%');
    expect(w2Card.tacticalTip).toContain('25g');
    expect(w2Card.progressText).toBe('3 / 3');
    expect(w2Card.steps.every((s) => s.completed)).toBe(true);

    // Single-lane W2 step 3 should require W2 skill cast (not auto-complete before casting)
    const m0State = createOnboardingGuideState();
    const m0W2 = makeMockView({ phase: 'wave', wave: 2, maxWaves: 5, activeLanes: ['mid'] });
    expect(evaluateOnboardingCard(m0State, m0W2, false).steps[2].completed).toBe(false);
    recordOnboardingAction(m0State, 'cast_skill', 2);
    expect(evaluateOnboardingCard(m0State, m0W2, false).steps[2].completed).toBe(true);

    // Wave 3 with damaged tower (< 72%) offers repair CTA during prep until repaired
    const w3Prep = makeMockView({
      phase: 'prep',
      wave: 3,
      tick: 4800,
      units: [bareHero, makeMockTower(2, 600, 1350)],
    });
    updateOnboardingFromWorld(state, w3Prep, [], bareHero);
    const w3CardDamaged = evaluateOnboardingCard(state, w3Prep, true);
    expect(w3CardDamaged.stageWave).toBe(3);
    expect(w3CardDamaged.steps[1].completed).toBe(false);
    expect(w3CardDamaged.ctaAction).toBe('open_camp');

    // Repair gold_change event marks W3 tower maintenance complete
    updateOnboardingFromWorld(
      state,
      w3Prep,
      [{ type: 'gold_change', tick: 4810, delta: -60, total: 440, reason: 'repair_tower' }],
      bareHero,
    );
    expect(evaluateOnboardingCard(state, w3Prep, true).steps[1].completed).toBe(true);

    // Wave 4 displays dynamic maxWaves completion farewell for 5s (300 ticks), then auto-hides permanently
    const w4Start = makeMockView({ phase: 'prep', wave: 4, maxWaves: 20, tick: 7200, units: [bareHero] });
    updateOnboardingFromWorld(state, w4Start, [], bareHero);
    const farewell = evaluateOnboardingCard(state, w4Start, true);
    expect(farewell.visible).toBe(true);
    expect(farewell.completedAll).toBe(true);
    expect(farewell.title).toContain('20 波');
    expect(farewell.tacticalTip).toContain('5%');

    const w4Expired = makeMockView({
      phase: 'wave',
      wave: 4,
      tick: 7200 + 5 * SIM_TICK_RATE,
      units: [bareHero],
    });
    updateOnboardingFromWorld(state, w4Expired, [], bareHero);
    expect(evaluateOnboardingCard(state, w4Expired, true).visible).toBe(false);
  });

  it('supports collapse, permanent dismiss, end-of-match hiding, and full reset on restart', () => {
    const state = createOnboardingGuideState();
    const view = makeMockView({ phase: 'prep', wave: 1 });

    setOnboardingCollapsed(state, true);
    expect(evaluateOnboardingCard(state, view, true).collapsed).toBe(true);
    expect(evaluateOnboardingCard(state, view, true).visible).toBe(true);

    dismissOnboardingGuide(state);
    expect(evaluateOnboardingCard(state, view, true).visible).toBe(false);

    resetOnboardingGuideState(state);
    const afterReset = evaluateOnboardingCard(state, view, true);
    expect(afterReset.visible).toBe(true);
    expect(afterReset.collapsed).toBe(false);

    const defeatView = makeMockView({ phase: 'defeat', wave: 2 });
    expect(evaluateOnboardingCard(state, defeatView, true).visible).toBe(false);
  });
});
