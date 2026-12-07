import { describe, expect, it, vi } from 'vitest';
import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type BattlefieldMutatorId,
  type HeroId,
  type HeroModuleHooks,
  type SimCommand,
  type SimWorldView,
  type SkillSlot,
  type StatusEffect,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import { getHeroBuildPaths, HERO_MAP } from '../data/heroes.ts';
import type { AlertAudioCueKind } from '../audio/soundEngine.ts';
import { SimWorld } from '../sim/core/world.ts';
import {
  computeDailyChallengeSeed,
  loadProfile,
  recordAndSaveMatch,
  type MatchRecordOutcome,
  type StorageLike,
} from '../sim/core/persistence.ts';
import { createHeroSystem, type HeroSystem } from '../sim/heroes/hooks.ts';
import {
  computeNightswallowRExecuteThreshold,
  resolveNightswallowRTarget,
} from '../sim/heroes/nightswallow.ts';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {},
    Math: {
      Vector2: class MockVector2 {
        x = 0;
        y = 0;
      },
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { BattleScene, findMostDamagedRepairableTower } from './BattleScene.ts';
import { TWIN_ALTAR_SPEC } from '../sim/lanes/map.ts';
import {
  HeroSelectScene,
  MAX_CUSTOM_SEED,
  parseCustomSeedInput,
  resolveHeroSelectDailyContext,
  rollRandomLaunchConfig,
} from './HeroSelectScene.ts';
import {
  computeMinimapProjection,
  M0Hud,
  minimapCssToWorld,
  type SkillCastRejectReason,
} from '../render/m0Hud.ts';
import { loadOnboardingCompleted, ONBOARDING_STORAGE_KEY } from '../render/onboardingGuide.ts';
import { DoctrineChooserOverlay } from '../render/doctrineChooserOverlay.ts';
import { buildTowerWorksViewModel } from '../render/prepCampOverlay.ts';
import { ACTIVE_MUTATORS, getDailyMutatorForDate } from '../sim/core/mutator.ts';

interface MutableKey {
  isDown: boolean;
}

interface TestBattleSceneHarness {
  scene: BattleScene;
  world: SimWorld;
  keys: Record<'w' | 'a' | 's' | 'd' | 'up' | 'down' | 'left' | 'right', MutableKey>;
  pointerWorld: Vec2;
  enqueuedCommands: SimCommand[];
  setHasPointerMoved(moved: boolean): void;
  updateFrame(deltaMs?: number): void;
  castSkill(slot: SkillSlot, source: 'keyboard' | 'hud'): void;
}

function createSceneHarness(
  heroIds: readonly HeroId[],
  seed: number,
  extraOnHeroTick?: NonNullable<HeroModuleHooks['onHeroTick']>,
  mapId: 'three_lane' | 'twin_altar' = 'three_lane',
  mutator?: BattlefieldMutatorId,
): TestBattleSceneHarness {
  const heroSystem = createHeroSystem();
  const baseHooks = heroSystem.hooks;
  const world = new SimWorld({
    seed,
    mode: 'standard_three_lane',
    mapId,
    ...(mutator ? { mutator } : {}),
    heroIds,
    companionLanes: ['left', 'right'],
    hooks: extraOnHeroTick
      ? {
          ...baseHooks,
          onHeroTick(ctx, hero) {
            extraOnHeroTick(ctx, hero);
            return baseHooks.onHeroTick?.(ctx, hero);
          },
        }
      : baseHooks,
  });

  const enqueuedCommands: SimCommand[] = [];
  const origEnqueue = world.enqueueCommand.bind(world);
  world.enqueueCommand = (cmd: SimCommand) => {
    enqueuedCommands.push(cmd);
    origEnqueue(cmd);
  };

  const keys: Record<'w' | 'a' | 's' | 'd' | 'up' | 'down' | 'left' | 'right', MutableKey> = {
    w: { isDown: false },
    a: { isDown: false },
    s: { isDown: false },
    d: { isDown: false },
    up: { isDown: false },
    down: { isDown: false },
    left: { isDown: false },
    right: { isDown: false },
  };
  const pointerWorld: Vec2 = { x: 600, y: 860 };

  const scene = new BattleScene();
  const internal = scene as unknown as Record<string, unknown>;
  internal.world = world;
  internal.heroSystem = heroSystem;
  internal.latestView = world.getReadOnlyWorldView();
  internal.moveKeys = keys;
  internal.cleanedUp = false;
  internal.accumulator = 0;
  internal.lastMoveX = 0;
  internal.lastMoveY = 0;
  internal.hasPointerMoved = false;
  internal.soundEngine = {
    unlock: () => {},
    processEvents: () => {},
    triggerAlertCue: () => false,
  };
  internal.hud = {
    setHeroSkills: () => {},
    setRunModeBadge: () => {},
    setMatchCounters: () => {},
    setSettlementSummary: () => {},
    notifyOnboardingAction: () => {},
    pingMinimapPoint: () => {},
    reset: () => {},
    update: () => {},
  };
  internal.prepCamp = {
    isOpen: () => false,
    setOpen: () => {},
    reset: () => {},
    update: () => {},
  };
  internal.battlefieldRenderer = {
    reset: () => {},
    render: () => {},
  };
  internal.cameras = {
    main: {
      scrollX: 0,
      scrollY: 0,
      width: 1280,
      height: 720,
      zoom: 0.86,
      worldView: { x: 0, y: 0, width: 1280, height: 720 },
      centerOn: () => {},
      getWorldPoint: (_px: number, _py: number, out: Vec2) => {
        out.x = pointerWorld.x;
        out.y = pointerWorld.y;
        return out;
      },
    },
  };
  internal.input = {
    activePointer: { x: 0, y: 0 },
  };

  (internal.syncHeroSkillMetadata as (heroId: HeroId) => void).call(scene, heroIds[0]);

  return {
    scene,
    world,
    keys,
    pointerWorld,
    enqueuedCommands,
    setHasPointerMoved(moved: boolean) {
      internal.hasPointerMoved = moved;
    },
    updateFrame(deltaMs = 17) {
      scene.update(0, deltaMs);
    },
    castSkill(slot: SkillSlot, source: 'keyboard' | 'hud') {
      (internal.castSkill as (s: SkillSlot, src: 'keyboard' | 'hud') => void).call(
        scene,
        slot,
        source,
      );
    },
  };
}

function getPlayer(view: SimWorldView): UnitState {
  return view.units.find((u) => u.id === view.playerHeroId)!;
}

describe('BattleScene Input & Skill Targeting Regression Suite (Audit Round 3)', () => {
  it('[Audit3 BF-R3-2] resumes movement immediately on respawn when player keeps holding WASD across death/respawn', () => {
    let killScheduled = false;
    const harness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      4302,
      (ctx, hero) => {
        if (hero.isPlayer && killScheduled && hero.alive) {
          killScheduled = false;
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: hero.id,
            amount: hero.maxHp + 9999,
            damageType: 'true',
          });
          // Shorten respawn timer so test completes rapidly while exercising exact death -> respawn path
          hero.respawnTicks = 4;
        }
      },
    );

    // 1. Hold W before death so BattleScene caches lastMoveY = -1
    harness.keys.w.isDown = true;
    for (let i = 0; i < 6; i++) {
      harness.updateFrame(17);
    }
    const yBeforeDeath = getPlayer(harness.world.getReadOnlyWorldView()).pos.y;
    expect(yBeforeDeath).toBeLessThan(855);

    // 2. Kill hero while W stays continuously held down; advance until respawn occurs
    killScheduled = true;
    let sawDead = false;
    let respawnY = 0;
    for (let i = 0; i < 20; i++) {
      harness.updateFrame(17);
      const p = getPlayer(harness.world.getReadOnlyWorldView());
      if (!p.alive) {
        sawDead = true;
      } else if (sawDead) {
        respawnY = p.pos.y;
        break;
      }
    }
    expect(sawDead).toBe(true);
    expect(respawnY).toBeGreaterThan(0);

    // 3. Keep holding W without releasing — hero must immediately move north from respawn point!
    for (let i = 0; i < 20; i++) {
      harness.updateFrame(17);
    }
    const playerAfterRespawn = getPlayer(harness.world.getReadOnlyWorldView());
    expect(playerAfterRespawn.alive).toBe(true);
    expect(playerAfterRespawn.pos.y).toBeLessThan(respawnY - 20);
  });

  it('[Audit3 BF-R3-3] respects SkillTargetType: zero-magnet Nightswallow W blink, smart Lanternkeeper W shield, away Windplume W HUD peel, and unit Nightswallow R snap', () => {
    // --- (A) Nightswallow W(F) (`point`): keyboard blink 45px beside an enemy must NOT magnet-hijack behind enemy ---
    let nsEnemyId = 0;
    let nsPositioned = false;
    const nsHarness = createSceneHarness(
      ['nightswallow', 'ironwall', 'starspark'],
      43031,
      (ctx, hero) => {
        if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
        if (!nsPositioned) {
          const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
          if (enemy) {
            nsPositioned = true;
            nsEnemyId = enemy.id;
            const eRef = ctx.getUnit(enemy.id)!;
            eRef.pos.x = 600;
            eRef.pos.y = 760;
            eRef.facing = Math.PI / 2; // Facing south -> "behind" enemy would be y ~= 720
            eRef.moveSpeed = 0;
            hero.pos.x = 600;
            hero.pos.y = 900;
            hero.mana = hero.maxMana;
          }
        }
      },
    );
    nsHarness.world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 15 && !nsPositioned; i++) {
      nsHarness.updateFrame(17);
    }
    expect(nsPositioned).toBe(true);

    nsHarness.setHasPointerMoved(true);
    nsHarness.pointerWorld.x = 645; // 45px east of enemy (< enemy.radius + 46 click assist!)
    nsHarness.pointerWorld.y = 760;
    nsHarness.enqueuedCommands.length = 0;
    nsHarness.castSkill('W', 'keyboard');

    const nsWCmd = nsHarness.enqueuedCommands.find(
      (c): c is Extract<SimCommand, { type: 'cast_skill' }> => c.type === 'cast_skill' && c.slot === 'W',
    );
    expect(nsWCmd).toBeDefined();
    expect(nsWCmd!.targetId).toBeUndefined();

    nsHarness.updateFrame(17);
    const nsAfterW = getPlayer(nsHarness.world.getReadOnlyWorldView());
    expect(nsAfterW.pos.x).toBeCloseTo(645, 0);
    expect(nsAfterW.pos.y).toBeCloseTo(760, 0);

    // --- (D) Nightswallow R (`unit`): keyboard cast near enemy STILL snaps enemy targetId ---
    nsHarness.enqueuedCommands.length = 0;
    nsHarness.pointerWorld.x = 630;
    nsHarness.pointerWorld.y = 760;
    nsHarness.castSkill('R', 'keyboard');
    const nsRCmd = nsHarness.enqueuedCommands.find(
      (c): c is Extract<SimCommand, { type: 'cast_skill' }> => c.type === 'cast_skill' && c.slot === 'R',
    );
    expect(nsRCmd).toBeDefined();
    expect(nsRCmd!.targetId).toBe(nsEnemyId);

    // --- (B) Lanternkeeper W(F) (`ally_or_tower`): HUD click shields lowest-HP% ally/tower, NOT full-HP ally closest to enemy; keyboard snaps ally/tower ---
    let lkTowerId = 0;
    let lkFullAllyId = 0;
    let lkSetup = false;
    const lkHarness = createSceneHarness(
      ['lanternkeeper', 'ironwall', 'starspark'],
      43032,
      (ctx, hero) => {
        if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
        const midOuter = ctx.world.units.find(
          (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer' && u.alive,
        );
        const ironwall = ctx.world.units.find((u) => u.heroId === 'ironwall' && u.alive);
        const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
        if (!lkSetup && midOuter && ironwall && enemy) {
          lkSetup = true;
          lkTowerId = midOuter.id;
          lkFullAllyId = ironwall.id;
          const tRef = ctx.getUnit(midOuter.id)!;
          tRef.hp = Math.round(tRef.maxHp * 0.3); // 30% HP tower at (600, 620)
          tRef.shield = 0;
          const aRef = ctx.getUnit(ironwall.id)!;
          aRef.pos.x = 600;
          aRef.pos.y = 770; // Full HP ally closer to enemy
          aRef.hp = aRef.maxHp;
          aRef.shield = 0;
          const eRef = ctx.getUnit(enemy.id)!;
          eRef.pos.x = 600;
          eRef.pos.y = 810; // Enemy right next to full-HP Ironwall, far from 30% tower
          eRef.attackDamage = 0;
          hero.pos.x = 600;
          hero.pos.y = 700;
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
        }
      },
    );
    lkHarness.world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 15 && !lkSetup; i++) {
      lkHarness.updateFrame(17);
    }
    expect(lkSetup).toBe(true);

    lkHarness.enqueuedCommands.length = 0;
    lkHarness.castSkill('W', 'hud');
    lkHarness.updateFrame(17);

    const lkViewAfterHud = lkHarness.world.getReadOnlyWorldView();
    const towerAfterHud = lkViewAfterHud.units.find((u) => u.id === lkTowerId)!;
    const fullAllyAfterHud = lkViewAfterHud.units.find((u) => u.id === lkFullAllyId)!;
    expect(towerAfterHud.shield).toBeGreaterThan(50);
    expect(fullAllyAfterHud.shield).toBe(0);

    // Keyboard cast aimed near tower must snap ally tower targetId (even if an enemy stands nearby)
    lkHarness.setHasPointerMoved(true);
    lkHarness.pointerWorld.x = towerAfterHud.pos.x + 15;
    lkHarness.pointerWorld.y = towerAfterHud.pos.y;
    lkHarness.enqueuedCommands.length = 0;
    lkHarness.castSkill('W', 'keyboard');
    const lkKeyCmd = lkHarness.enqueuedCommands.find(
      (c): c is Extract<SimCommand, { type: 'cast_skill' }> => c.type === 'cast_skill' && c.slot === 'W',
    );
    expect(lkKeyCmd).toBeDefined();
    expect(lkKeyCmd!.targetId).toBe(lkTowerId);

    // --- (C) Windplume W(F) (`direction` disengage): HUD click must peel AWAY from nearest enemy ---
    let wpSetup = false;
    const wpHarness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      43033,
      (ctx, hero) => {
        if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
        const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
        if (!wpSetup && enemy) {
          wpSetup = true;
          for (const u of ctx.world.units) {
            if (u.alive && u.team === 'enemy' && u.id !== enemy.id) {
              ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 999999, damageType: 'true' });
            }
          }
          const eRef = ctx.getUnit(enemy.id)!;
          eRef.pos.x = 600;
          eRef.pos.y = 760; // Enemy directly NORTH of Windplume
          hero.pos.x = 600;
          hero.pos.y = 860;
          hero.mana = hero.maxMana;
        }
      },
    );
    wpHarness.world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 15 && !wpSetup; i++) {
      wpHarness.updateFrame(17);
    }
    expect(wpSetup).toBe(true);

    wpHarness.castSkill('W', 'hud');
    wpHarness.updateFrame(17);
    const wpAfterHudW = getPlayer(wpHarness.world.getReadOnlyWorldView());
    // Enemy is NORTH (y=760); Windplume W HUD peel must dash SOUTH (y > 950), NOT NORTH into enemy!
    expect(wpAfterHudW.pos.y).toBeGreaterThan(950);
  });

  it('[M3] locks Daily Challenge seed across init/restart and persists match outcome exactly once on match end', () => {
    const store = new Map<string, string>();
    const memoryStorage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    const dateKey = '2026-11-30';
    const expectedDailySeed = computeDailyChallengeSeed(dateKey);

    let destroyBeacon = false;
    const harness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      expectedDailySeed,
      (ctx, hero) => {
        if (hero.isPlayer && destroyBeacon) {
          destroyBeacon = false;
          const beacon = ctx.world.units.find((u) => u.id === ctx.world.beaconId);
          if (beacon && beacon.alive) {
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: beacon.id,
              amount: beacon.maxHp + 9999,
              damageType: 'true',
            });
          }
        }
      },
    );

    const internal = harness.scene as unknown as Record<string, unknown>;
    const recordedOutcomes: Array<MatchRecordOutcome | null> = [];
    const modeBadges: Array<string | null> = [];
    internal.profileStorage = memoryStorage;
    internal.dailyChallengeDateKey = dateKey;
    internal.currentSeed = expectedDailySeed;
    internal.currentMode = 'standard_three_lane';
    internal.hud = {
      setHeroSkills: () => {},
      setRunModeBadge: (label: string | null) => {
        modeBadges.push(label);
      },
      setMatchCounters: () => {},
      setSettlementSummary: (outcome: MatchRecordOutcome | null) => {
        recordedOutcomes.push(outcome);
      },
      notifyOnboardingAction: () => {},
      reset: () => {},
      update: () => {},
    };
    (internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.zoomX = 0.86;
    (internal.cameras as { main: Record<string, unknown> }).main.zoomY = 0.86;

    // Trigger defeat by destroying beacon and step multiple frames — match must be recorded ONCE
    destroyBeacon = true;
    for (let i = 0; i < 8; i++) {
      harness.updateFrame(17);
    }

    expect(harness.world.getReadOnlyWorldView().phase).toBe('defeat');
    expect(recordedOutcomes).toHaveLength(1);
    expect(recordedOutcomes[0]?.dailyDateKey).toBe(dateKey);
    expect(recordedOutcomes[0]?.newlyUnlockedBadges.map((b) => b.id)).toContain('first_sortie');

    const saved = loadProfile(memoryStorage);
    expect(saved.totalRuns).toBe(1);
    expect(saved.dailyRecords[dateKey]?.attempts).toBe(1);
    expect(saved.dailyRecords[dateKey]?.seed).toBe(expectedDailySeed);

    // Retry inside Daily Challenge must preserve the exact same daily seed (not increment seed)
    (internal.restartBattle as () => void).call(harness.scene);
    expect(internal.currentSeed).toBe(expectedDailySeed);
    expect(modeBadges[modeBadges.length - 1]).toContain(dateKey);

    // init() with dailyChallengeDateKey overrides any arbitrary passed seed with daily seed
    const freshScene = new BattleScene();
    freshScene.init({
      mode: 'standard_three_lane',
      seed: 12345,
      dailyChallengeDateKey: dateKey,
    });
    expect((freshScene as unknown as Record<string, unknown>).currentSeed).toBe(expectedDailySeed);

    // Explicit dailyChallengeDateKey: null (switching back to Standard from ?daily=1 URL) must NOT be hijacked by URL query
    const origWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = { location: { search: '?daily=2026-11-30' } };

      const standardFromDailyUrl = new BattleScene();
      standardFromDailyUrl.init({
        mode: 'standard_three_lane',
        seed: 54321,
        dailyChallengeDateKey: null,
      });
      const stdInternal = standardFromDailyUrl as unknown as Record<string, unknown>;
      expect(stdInternal.dailyChallengeDateKey).toBeNull();
      expect(stdInternal.currentSeed).toBe(54321);

      const directFromDailyUrl = new BattleScene();
      directFromDailyUrl.init({
        mode: 'standard_three_lane',
        seed: 54321,
      });
      const dirInternal = directFromDailyUrl as unknown as Record<string, unknown>;
      expect(dirInternal.dailyChallengeDateKey).toBe('2026-11-30');
      expect(dirInternal.currentSeed).toBe(computeDailyChallengeSeed('2026-11-30'));
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
    }
  });

  it('[Audit4 R4-BUG-2] does not leak Daily Challenge seed into HeroSelectScene standard seed on returnToHeroSelect', () => {
    const dateKey = '2026-11-30';
    const dailySeed = computeDailyChallengeSeed(dateKey);
    const startedScenes: Array<{ key: string; data: Record<string, unknown> }> = [];

    const scene = new BattleScene();
    scene.init({
      mode: 'standard_three_lane',
      seed: 98765,
      dailyChallengeDateKey: dateKey,
    });
    const internal = scene as unknown as Record<string, unknown>;
    internal.cleanedUp = false;
    internal.scene = {
      manager: { keys: { HeroSelectScene: {} } },
      start: (key: string, data: Record<string, unknown>) => {
        startedScenes.push({ key, data });
      },
    };

    (internal.returnToHeroSelect as () => void).call(scene);

    expect(startedScenes).toHaveLength(1);
    expect(startedScenes[0].key).toBe('HeroSelectScene');
    expect(startedScenes[0].data.dailyChallengeDateKey).toBe(dateKey);
    // Standard seed carried back to HeroSelectScene must NEVER be the daily challenge seed!
    expect(startedScenes[0].data.seed).not.toBe(dailySeed);
  });

  it('[Audit4 R4-BUG-4] skips canTradeInCamp unit scan every frame when PrepCampOverlay is closed', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 44041);
    const internal = harness.scene as unknown as Record<string, unknown>;
    let canTradeCalls = 0;
    internal.canTradeInCamp = () => {
      canTradeCalls += 1;
      return true;
    };

    for (let i = 0; i < 10; i++) {
      harness.updateFrame(17);
    }

    expect(canTradeCalls).toBe(0);
  });

  it('[Audit5 R5-BUG-5] preserves explicit dailyChallengeDateKey when returning to HeroSelectScene with forceShow=true', () => {
    const datedCtx = resolveHeroSelectDailyContext(
      { forceShow: true, dailyChallengeDateKey: '2026-11-28' },
      null,
      '2026-11-30',
    );
    expect(datedCtx.runMode).toBe('daily');
    expect(datedCtx.todayDateKey).toBe('2026-11-28');
    expect(datedCtx.todayDailySeed).toBe(computeDailyChallengeSeed('2026-11-28'));
    expect(datedCtx.todayDailySeed).not.toBe(computeDailyChallengeSeed('2026-11-30'));

    const standardCtx = resolveHeroSelectDailyContext(
      { forceShow: true },
      null,
      '2026-11-30',
    );
    expect(standardCtx.runMode).toBe('standard');
    expect(standardCtx.todayDateKey).toBe('2026-11-30');
    expect(standardCtx.todayDailySeed).toBe(computeDailyChallengeSeed('2026-11-30'));
  });

  it('[Audit6 R6-BUG-2 & R6-BUG-4] suppresses fake telegraphs on locked/CD/OOM/CC skills, aims HUD hover via smart auto-target, and steps Lv.6 Lanternkeeper R cleanly', () => {
    // 1) Locked R at Lv.1 must NOT flash a fake ground aim preview
    const ssHarness = createSceneHarness(['starspark', 'ironwall', 'windplume'], 46021);
    const ssInternal = ssHarness.scene as unknown as Record<string, unknown>;
    const buildPreview = ssInternal.buildAimPreview as () => {
      origin: Vec2;
      range: number;
      targetPos: Vec2;
    } | null;

    ssHarness.castSkill('R', 'keyboard');
    expect(buildPreview.call(ssHarness.scene)).toBeNull();

    // 2) Unlocked Q with sufficient mana flashes cast preview, then on cooldown does NOT re-flash
    ssHarness.castSkill('Q', 'keyboard');
    expect(buildPreview.call(ssHarness.scene)).not.toBeNull();
    ssHarness.updateFrame(17); // executes Q and puts it on cooldown
    ssInternal.activeCastPreviewSlot = null;
    ssInternal.activeCastPreviewTimer = 0;
    ssHarness.castSkill('Q', 'keyboard');
    expect(buildPreview.call(ssHarness.scene)).toBeNull();

    // 3) Hovering HUD skill card Q while pointer sits in bottom-right corner must NOT pin preview to bottom-right
    ssHarness.pointerWorld.x = 1190;
    ssHarness.pointerWorld.y = 1780;
    ssInternal.hoveredSkill = 'Q';
    const hoverPreview = buildPreview.call(ssHarness.scene);
    expect(hoverPreview).not.toBeNull();
    // Hero starts facing north (-PI/2) at (600, 860); preview must point north/toward battle, never south-east toward HUD corner!
    expect(hoverPreview!.targetPos.y).toBeLessThan(hoverPreview!.origin.y);
    ssInternal.hoveredSkill = null;

    // 4) Lv.6 Lanternkeeper casting R in BattleScene steps cleanly without throwing on soundEngine.triggerAlertCue
    let leveledLk = false;
    const lkHarness = createSceneHarness(
      ['lanternkeeper', 'ironwall', 'windplume'],
      46022,
      (_ctx, hero) => {
        if (hero.isPlayer && !leveledLk) {
          leveledLk = true;
          hero.level = 6;
          hero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
          hero.mana = hero.maxMana;
        }
      },
    );
    lkHarness.updateFrame(17);
    expect(leveledLk).toBe(true);
    lkHarness.castSkill('R', 'keyboard');
    expect(() => lkHarness.updateFrame(17)).not.toThrow();
    expect(lkHarness.world.getReadOnlyWorldView().zones.some((z) => z.label === '长明庇护')).toBe(
      true,
    );

    // 5) 1-frame W tap must NOT prematurely fire notifyOnboardingAction('moved') (must rely on real 90px displacement)
    const moveActions: string[] = [];
    const mvHarness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 46023);
    const mvInternal = mvHarness.scene as unknown as {
      hud: { notifyOnboardingAction: (action: string) => void };
    };
    mvInternal.hud.notifyOnboardingAction = (action: string) => {
      moveActions.push(action);
    };
    mvHarness.keys.w.isDown = true;
    mvHarness.updateFrame(17);
    expect(moveActions).not.toContain('moved');
  });

  it('[Audit7 R7-BUG-12] suppresses phantom ground cast preview when rooted hero presses a root-blocked dash skill while allowing non-dash skills', () => {
    let appliedRoot = false;
    const iwHarness = createSceneHarness(
      ['ironwall', 'windplume', 'lanternkeeper'],
      47012,
      (ctx, hero) => {
        if (hero.isPlayer && !appliedRoot) {
          appliedRoot = true;
          hero.mana = hero.maxMana;
          ctx.applyStatus(hero.id, {
            kind: 'root',
            sourceId: 9999,
            remainingTicks: 120,
            magnitude: 1,
          });
        }
      },
    );
    iwHarness.updateFrame(17);
    expect(appliedRoot).toBe(true);

    const iwInternal = iwHarness.scene as unknown as Record<string, unknown>;
    const buildPreview = iwInternal.buildAimPreview as () => {
      origin: Vec2;
      range: number;
      targetPos: Vec2;
    } | null;

    // Ironwall Q is a dash blocked by root -> must NOT flash phantom ground cast telegraph!
    iwHarness.castSkill('Q', 'keyboard');
    expect(buildPreview.call(iwHarness.scene)).toBeNull();

    // Non-dash W ('玄甲壁垒') IS castable while rooted -> still flashes ground cast telegraph cleanly!
    iwHarness.castSkill('W', 'keyboard');
    expect(buildPreview.call(iwHarness.scene)).not.toBeNull();
  });

  it('supports interactive minimap projection, click-drag camera hold/release, and C / WASD instant recenter', () => {
    // 1. Exact inverse mapping between world space and minimap CSS space (plus edge clamping)
    const proj = computeMinimapProjection(164, 224, 1200, 1800, 10);
    const centerWorld = minimapCssToWorld(
      proj.offsetX + 600 * proj.scale,
      proj.offsetY + 900 * proj.scale,
      proj,
    );
    expect(centerWorld.x).toBeCloseTo(600, 3);
    expect(centerWorld.y).toBeCloseTo(900, 3);

    const altarWorld = minimapCssToWorld(
      proj.offsetX + 600 * proj.scale,
      proj.offsetY + 820 * proj.scale,
      proj,
    );
    expect(altarWorld.x).toBeCloseTo(600, 3);
    expect(altarWorld.y).toBeCloseTo(820, 3);

    const clampedTopLeft = minimapCssToWorld(-50, -50, proj);
    expect(clampedTopLeft).toEqual({ x: 0, y: 0 });
    const clampedBottomRight = minimapCssToWorld(999, 999, proj);
    expect(clampedBottomRight).toEqual({ x: 1200, y: 1800 });

    // 2. Holding minimap drag keeps camera locked on inspected spot well past 1.65s peek timer
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 48001);
    const internal = harness.scene as unknown as Record<string, unknown>;
    let lastCentered = { x: 0, y: 0 };
    (internal.cameras as { main: { centerOn: (x: number, y: number) => void } }).main.centerOn = (
      x: number,
      y: number,
    ) => {
      lastCentered = { x, y };
    };
    const peekPoint = internal.peekPoint as (pos: Vec2, hold?: boolean) => void;
    const handleKeyDown = internal.handleKeyDown as (ev: KeyboardEvent) => void;

    const northWing = { x: 200, y: 260 };
    peekPoint.call(harness.scene, northWing, true);
    for (let i = 0; i < 150; i++) {
      harness.updateFrame(17); // ~2.55s > 1.65s LANE_PEEK_DURATION
    }
    expect(lastCentered.x).toBeCloseTo(northWing.x, 0);
    expect(lastCentered.y).toBeCloseTo(northWing.y, 0);

    // 3. Dragging updates camera smoothly, and pressing C cancels hold & recenters onto player hero
    const eastWing = { x: 1000, y: 420 };
    peekPoint.call(harness.scene, eastWing, true);
    for (let i = 0; i < 60; i++) {
      harness.updateFrame(17);
    }
    expect(lastCentered.x).toBeGreaterThan(950);
    expect(lastCentered.y).toBeLessThan(480);

    handleKeyDown.call(harness.scene, {
      code: 'KeyC',
      repeat: false,
      preventDefault: () => {},
    } as KeyboardEvent);
    expect(internal.lanePeekHold).toBe(false);
    expect(internal.lanePeekTarget).toBeNull();
    for (let i = 0; i < 60; i++) {
      harness.updateFrame(17);
    }
    const heroPos = getPlayer(harness.world.getReadOnlyWorldView()).pos;
    expect(lastCentered.x).toBeCloseTo(heroPos.x, 0);
    expect(lastCentered.y).toBeCloseTo(heroPos.y, 0);

    // 4. Releasing drag (`hold = false`) lets camera decay back to hero after LANE_PEEK_DURATION
    peekPoint.call(harness.scene, northWing, true);
    harness.updateFrame(17);
    peekPoint.call(harness.scene, northWing, false);
    for (let i = 0; i < 180; i++) {
      harness.updateFrame(17); // ~3.06s -> timer expires and camera eases back to hero
    }
    expect(internal.lanePeekTarget).toBeNull();
    expect(lastCentered.x).toBeCloseTo(heroPos.x, 0);
    expect(lastCentered.y).toBeCloseTo(heroPos.y, 0);

    // 5. Starting WASD movement while peeking/holding immediately cancels hold & returns to hero
    peekPoint.call(harness.scene, eastWing, true);
    harness.updateFrame(17);
    harness.keys.w.isDown = true;
    harness.updateFrame(17);
    expect(internal.lanePeekHold).toBe(false);
    expect(internal.lanePeekTarget).toBeNull();

    // 6. Non-finite pad falls back cleanly without producing NaN projection coordinates
    const safeProj = computeMinimapProjection(164, 224, 1200, 1800, Number.NaN);
    expect(Number.isFinite(safeProj.scale)).toBe(true);
    expect(safeProj.scale).toBeGreaterThan(0);
    expect(Number.isFinite(safeProj.offsetX)).toBe(true);
    expect(Number.isFinite(safeProj.offsetY)).toBe(true);
  });

  it('supports retry-same-seed vs next-seed restart, Shift+Tab passthrough, and match-end camera recenter', () => {
    let destroyBeacon = false;
    const harness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      49001,
      (ctx, hero) => {
        if (hero.isPlayer && destroyBeacon) {
          destroyBeacon = false;
          const beacon = ctx.world.units.find((u) => u.id === ctx.world.beaconId);
          if (beacon && beacon.alive) {
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: beacon.id,
              amount: beacon.maxHp + 9999,
              damageType: 'true',
            });
          }
        }
      },
    );
    const internal = harness.scene as unknown as Record<string, unknown>;
    const retryFlags: boolean[] = [];
    let scoreboardToggles = 0;
    internal.currentMode = 'standard_three_lane';
    internal.currentSeed = 49001;
    internal.dailyChallengeDateKey = null;
    internal.toggleScoreboard = () => {
      scoreboardToggles += 1;
    };
    internal.hud = {
      setHeroSkills: () => {},
      setRunModeBadge: () => {},
      setCanRetrySameSeed: (canRetry: boolean) => {
        retryFlags.push(canRetry);
      },
      setMatchCounters: () => {},
      setSettlementSummary: () => {},
      notifyOnboardingAction: () => {},
      reset: () => {},
      update: () => {},
    };
    (internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.zoomX = 0.86;
    (internal.cameras as { main: Record<string, unknown> }).main.zoomY = 0.86;

    // 1. Shift+Tab passes through (for reverse keyboard focus) while plain Tab toggles live scoreboard
    const handleKeyDown = internal.handleKeyDown as (ev: KeyboardEvent) => void;
    let shiftPrevented = false;
    handleKeyDown.call(harness.scene, {
      code: 'Tab',
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      preventDefault: () => {
        shiftPrevented = true;
      },
    } as KeyboardEvent);
    expect(shiftPrevented).toBe(false);
    expect(scoreboardToggles).toBe(0);

    let plainPrevented = false;
    handleKeyDown.call(harness.scene, {
      code: 'Tab',
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      preventDefault: () => {
        plainPrevented = true;
      },
    } as KeyboardEvent);
    expect(plainPrevented).toBe(true);
    expect(scoreboardToggles).toBe(1);

    // 2. Active minimap drag hold is cleanly recentered when match ends (victory/defeat)
    const peekPoint = internal.peekPoint as (pos: Vec2, hold?: boolean) => void;
    peekPoint.call(harness.scene, { x: 200, y: 260 }, true);
    expect(internal.lanePeekHold).toBe(true);
    destroyBeacon = true;
    for (let i = 0; i < 6; i++) {
      harness.updateFrame(17);
    }
    expect(harness.world.getReadOnlyWorldView().phase).toBe('defeat');
    expect(internal.lanePeekHold).toBe(false);
    expect(internal.lanePeekTarget).toBeNull();

    // 3. restartBattle(true) preserves exact seed; restartBattle(false) advances to next deterministic seed
    const restartBattle = internal.restartBattle as (keepSeed?: boolean) => void;
    restartBattle.call(harness.scene, true);
    expect(internal.currentSeed).toBe(49001);
    expect(retryFlags[retryFlags.length - 1]).toBe(true);

    restartBattle.call(harness.scene, false);
    expect(internal.currentSeed).not.toBe(49001);
    expect(retryFlags[retryFlags.length - 1]).toBe(true);

    // 4. Daily Challenge signals setCanRetrySameSeed(false) so settlement hides redundant same-seed button
    internal.dailyChallengeDateKey = '2026-12-01';
    restartBattle.call(harness.scene, false);
    expect(retryFlags[retryFlags.length - 1]).toBe(false);
    expect(internal.currentSeed).toBe(computeDailyChallengeSeed('2026-12-01'));
  });

  it('parses custom seed inputs safely and preserves strict Daily vs Standard seed isolation in HeroSelectScene', () => {
    // 1. Valid numeric / #-prefixed / boundary inputs
    expect(parseCustomSeedInput('20261201')).toBe(20261201);
    expect(parseCustomSeedInput('  #20261201  ')).toBe(20261201);
    expect(parseCustomSeedInput('1')).toBe(1);
    expect(parseCustomSeedInput(String(MAX_CUSTOM_SEED))).toBe(MAX_CUSTOM_SEED);

    // 2. Rejects empty, zero, negative, non-numeric, decimal, and >uint32 inputs
    expect(parseCustomSeedInput('')).toBeNull();
    expect(parseCustomSeedInput('   ')).toBeNull();
    expect(parseCustomSeedInput('#')).toBeNull();
    expect(parseCustomSeedInput('0')).toBeNull();
    expect(parseCustomSeedInput('-123')).toBeNull();
    expect(parseCustomSeedInput('12.5')).toBeNull();
    expect(parseCustomSeedInput('2026abc')).toBeNull();
    expect(parseCustomSeedInput(String(MAX_CUSTOM_SEED + 1))).toBeNull();

    // 3. HeroSelectScene.launchBattle honors customSeed in standard mode, falls back cleanly when null,
    //    and strictly locks todayDailySeed in daily mode even if customSeed is populated
    const started: Array<{ key: string; data: Record<string, unknown> }> = [];
    const hs = new HeroSelectScene();
    hs.init({ forceShow: true, seed: 77777 });
    const hsInternal = hs as unknown as Record<string, unknown>;
    const dailyKey = '2026-12-01';
    const dailySeed = computeDailyChallengeSeed(dailyKey);
    hsInternal.todayDateKey = dailyKey;
    hsInternal.todayDailySeed = dailySeed;
    hsInternal.difficulty = 'hard';
    hsInternal.mapId = 'twin_altar';
    hsInternal.scene = {
      start: (key: string, data: Record<string, unknown>) => {
        started.push({ key, data });
      },
    };
    const squad = {
      mainHeroId: 'duskbell' as const,
      companionHeroIds: ['ironwall', 'starspark'] as const,
      companionLanes: ['left', 'right'] as const,
    };
    const launchBattle = hsInternal.launchBattle as (
      sel: {
        mainHeroId: HeroId;
        companionHeroIds: readonly [HeroId, HeroId];
        companionLanes: readonly ['left' | 'mid' | 'right', 'left' | 'mid' | 'right'];
      },
      mode: 'standard' | 'daily',
    ) => void;

    // Standard launch with explicit customSeed
    hsInternal.cleanedUp = false;
    hsInternal.customSeed = 20261201;
    launchBattle.call(hs, squad, 'standard');
    expect(started[0].key).toBe('BattleScene');
    expect(started[0].data.seed).toBe(20261201);
    expect(started[0].data.dailyChallengeDateKey).toBeNull();
    expect(started[0].data.mapId).toBe('twin_altar');
    expect(started[0].data.difficulty).toBe('hard');

    // Daily launch ignores customSeed and locks todayDailySeed
    hsInternal.cleanedUp = false;
    hsInternal.customSeed = 20261201;
    launchBattle.call(hs, squad, 'daily');
    expect(started[1].data.seed).toBe(dailySeed);
    expect(started[1].data.dailyChallengeDateKey).toBe(dailyKey);

    // Standard launch with null customSeed falls back to initData.seed
    hsInternal.cleanedUp = false;
    hsInternal.customSeed = null;
    launchBattle.call(hs, squad, 'standard');
    expect(started[2].data.seed).toBe(77777);

    // Twin-Altar launch sanitizes stale 'mid' companion lanes (e.g. from quick daily) into active wings
    hsInternal.cleanedUp = false;
    hsInternal.mapId = 'twin_altar';
    launchBattle.call(
      hs,
      {
        mainHeroId: 'duskbell',
        companionHeroIds: ['ironwall', 'starspark'],
        companionLanes: ['mid', 'left'],
      },
      'daily',
    );
    const twinSquad = started[3].data.squad as { companionLanes: readonly string[] };
    expect(twinSquad.companionLanes).toEqual(['right', 'left']);
    expect(twinSquad.companionLanes).not.toContain('mid');

    // Three-lane launch preserves valid 'mid' companion lane cleanly
    hsInternal.cleanedUp = false;
    hsInternal.mapId = 'three_lane';
    launchBattle.call(
      hs,
      {
        mainHeroId: 'windplume',
        companionHeroIds: ['ironwall', 'starspark'],
        companionLanes: ['mid', 'right'],
      },
      'standard',
    );
    const threeLaneSquad = started[4].data.squad as { companionLanes: readonly string[] };
    expect(threeLaneSquad.companionLanes).toEqual(['mid', 'right']);

    // Leading whitespace + '#' + max uint32 seed parses without truncation
    expect(parseCustomSeedInput(`  #${MAX_CUSTOM_SEED}  `)).toBe(MAX_CUSTOM_SEED);
  });

  it('forwards live UpcomingWaveIntel to BattlefieldRenderer during prep and clears it on wave start & restart', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 49123);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const renderedIntels: Array<unknown> = [];
    internal.battlefieldRenderer = {
      reset: () => {},
      render: (
        _view: SimWorldView,
        _events: unknown,
        _dt: number,
        _aim: unknown,
        _onb: unknown,
        _hints: unknown,
        _altar: unknown,
        upcomingIntel: unknown,
      ) => {
        renderedIntels.push(upcomingIntel);
      },
    };
    internal.currentMode = 'standard_three_lane';
    internal.currentMapId = 'three_lane';
    internal.currentHeroIds = ['windplume', 'ironwall', 'starspark'];
    internal.currentCompanionLanes = ['left', 'right'];
    internal.currentDifficulty = 'normal';
    internal.currentSeed = 49123;
    internal.dailyChallengeDateKey = null;
    (internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.zoomX = 0.86;
    (internal.cameras as { main: Record<string, unknown> }).main.zoomY = 0.86;

    // 1. During prep phase, renderer receives non-null W1 UpcomingWaveIntel matching world
    harness.updateFrame(17);
    const expectedW1 = harness.world.getUpcomingWaveIntel();
    expect(renderedIntels[renderedIntels.length - 1]).toEqual(expectedW1);

    // 2. Starting the wave clears upcomingIntel to null on the next frame
    harness.world.enqueueCommand({ type: 'start_wave_early' });
    harness.updateFrame(17);
    expect(harness.world.getReadOnlyWorldView().phase).toBe('wave');
    expect(renderedIntels[renderedIntels.length - 1]).toBeNull();

    // 3. Restarting same seed immediately restores prep-phase UpcomingWaveIntel on frame 0
    const restartBattle = internal.restartBattle as (keepSeed?: boolean) => void;
    restartBattle.call(harness.scene, true);
    expect(renderedIntels[renderedIntels.length - 1]).toEqual(expectedW1);
  });

  it('draws prep-phase primary-rift, boss, beast, and twin-altar halos on M0Hud minimap only during prep', () => {
    const strokes: string[] = [];
    const fills: string[] = [];
    let currentStroke = '';
    let currentFill = '';
    const fakeCtx = {
      set strokeStyle(v: string) {
        currentStroke = v;
      },
      get strokeStyle() {
        return currentStroke;
      },
      set fillStyle(v: string) {
        currentFill = v;
      },
      get fillStyle() {
        return currentFill;
      },
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      save() {},
      restore() {},
      setTransform() {},
      fillRect() {
        fills.push(currentFill);
      },
      strokeRect() {
        strokes.push(currentStroke);
      },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      stroke() {
        strokes.push(currentStroke);
      },
      fill() {
        fills.push(currentFill);
      },
    };
    const safeAlert = {
      lane: 'mid' as const,
      urgency: 'safe' as const,
      isLeaking: false,
      enemyCount: 0,
      hasBoss: false,
      focusPos: { x: 600, y: 600 },
    };
    const alerts = {
      left: { ...safeAlert, lane: 'left' as const },
      mid: safeAlert,
      right: { ...safeAlert, lane: 'right' as const },
    };

    const twinWorld = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
    });
    const prepView = twinWorld.getWorldView();
    const baseIntel = twinWorld.getUpcomingWaveIntel()!;
    expect(baseIntel).not.toBeNull();
    const richIntel = {
      ...baseIntel,
      wave: 6,
      boss: {
        id: 'ironjaw',
        name: '铁颚裂隙督军',
        title: '破城督军',
        lane: baseIntel.primaryLane,
      },
      beast: {
        id: 'horned_stag',
        name: '幽林角兽',
        lairName: '西林地',
        pos: { x: 400, y: 840 },
      },
      altarContestActive: true,
      altarDoubleWave: false,
    };

    const fakeHud: Record<string, unknown> = {
      minimapCtx: fakeCtx,
      minimapDpr: 1,
      lastMinimapProjection: computeMinimapProjection(168, 224, prepView.mapWidth, prepView.mapHeight),
      upcomingWaveIntel: richIntel,
      currentAltarView: { ...twinWorld.getAltarView()!, active: false },
      minimapSegLensScratch: [],
      minimapTowers: [],
      minimapHeroes: [],
      minimapMajorUnits: [],
      minimapAllyCoords: [],
      minimapEnemyCoords: [],
      minimapPingPos: null,
      minimapPingTick: -1,
      minimapDragging: false,
    };

    const drawMinimap = (M0Hud.prototype as unknown as Record<string, (...args: unknown[]) => void>).drawMinimap;

    // 1. Prep phase draws Boss star-violet + inner gold halo, Jade beast beacon, and Gold altar anticipation ring
    drawMinimap.call(fakeHud, prepView, alerts, null);
    expect(strokes.some((s) => s.startsWith('rgba(224, 150, 255,'))).toBe(true);
    expect(strokes).toContain('#f5c443');
    expect(strokes.some((s) => s.startsWith('rgba(98, 230, 197,'))).toBe(true);
    expect(fills).toContain('#62e6c5');
    expect(strokes.some((s) => s.startsWith('rgba(245, 196, 67,'))).toBe(true);
    // Zero danger red (#ff3b5c) strokes during prep
    expect(strokes.some((s) => s.includes('255, 59, 92') || s === '#ff3b5c')).toBe(false);

    // 2. Non-boss W1 prep draws amber-gold primary rift halo (no violet boss halo)
    strokes.length = 0;
    fills.length = 0;
    fakeHud.upcomingWaveIntel = { ...baseIntel, wave: 1, boss: null, beast: null, altarContestActive: false };
    drawMinimap.call(fakeHud, prepView, alerts, null);
    expect(strokes.some((s) => s.startsWith('rgba(245, 196, 67,'))).toBe(true);
    expect(strokes.some((s) => s.startsWith('rgba(224, 150, 255,'))).toBe(false);
    expect(fills).not.toContain('#62e6c5');

    // 3. Active 'wave' phase draws ZERO prep halos even if upcomingWaveIntel is still cached
    strokes.length = 0;
    fills.length = 0;
    fakeHud.upcomingWaveIntel = richIntel;
    drawMinimap.call(fakeHud, { ...prepView, phase: 'wave' }, alerts, null);
    expect(strokes.some((s) => s.startsWith('rgba(224, 150, 255,'))).toBe(false);
    expect(strokes.some((s) => s.startsWith('rgba(245, 196, 67,'))).toBe(false);
    expect(strokes.some((s) => s.startsWith('rgba(98, 230, 197,'))).toBe(false);
  });

  it('supports F1/F2/F3 quick lane/altar camera peek and H one-key repair of the most-damaged tower', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 49222);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const handleKeyDown = internal.handleKeyDown as (ev: KeyboardEvent) => void;

    // 1. findMostDamagedRepairableTower prioritizes lowest HP ratio, skips full/ruined, and breaks ties inner > wall > outer
    const baseUnits = harness.world.getReadOnlyWorldView().units;
    expect(findMostDamagedRepairableTower(baseUnits)).toBeNull();
    const damagedUnits = baseUnits.map((u) => {
      if (u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer') {
        return { ...u, hp: u.maxHp * 0.5 };
      }
      if (u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'inner') {
        return { ...u, hp: u.maxHp * 0.5 };
      }
      if (u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'wall') {
        return { ...u, alive: false, hp: 0 };
      }
      return u;
    });
    // Left outer has lower absolute maxHp than mid inner so at equal 50% ratio, lower absolute hp wins
    const pickedLowAbs = findMostDamagedRepairableTower(damagedUnits)!;
    expect(pickedLowAbs.lane).toBe('left');
    expect(pickedLowAbs.towerTier).toBe('outer');

    // Equal ratio & equal absolute HP breaks tie by inner > wall > outer
    const equalTieUnits = baseUnits.map((u) => {
      if (u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer') {
        return { ...u, hp: 500, maxHp: 1000 };
      }
      if (u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'inner') {
        return { ...u, hp: 500, maxHp: 1000 };
      }
      return u;
    });
    const pickedInnerTie = findMostDamagedRepairableTower(equalTieUnits)!;
    expect(pickedInnerTie.lane).toBe('mid');
    expect(pickedInnerTie.towerTier).toBe('inner');

    // 2. F1/F2/F3 quick-peek: closes open scoreboard, calls preventDefault, peeks left/mid/right on three_lane
    let sbOpen = true;
    internal.liveScoreboard = {
      isOpen: () => sbOpen,
      setOpen: (v: boolean) => {
        sbOpen = v;
      },
    };
    const peekedLanes: string[] = [];
    const peekedPoints: Vec2[] = [];
    internal.peekLane = (lane: string) => {
      peekedLanes.push(lane);
    };
    internal.peekPoint = (pos: Vec2) => {
      peekedPoints.push(pos);
    };

    const fire = (code: string, extra: Partial<KeyboardEvent> = {}) => {
      let prevented = false;
      handleKeyDown.call(harness.scene, {
        code,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        shiftKey: false,
        repeat: false,
        preventDefault: () => {
          prevented = true;
        },
        ...extra,
      } as KeyboardEvent);
      return prevented;
    };

    expect(fire('F1')).toBe(true);
    expect(sbOpen).toBe(false);
    expect(peekedLanes).toEqual(['left']);
    expect(fire('F2')).toBe(true);
    expect(fire('F3')).toBe(true);
    expect(peekedLanes).toEqual(['left', 'mid', 'right']);

    // Shift+F3 passes through untouched; paused suppresses F1 peek
    expect(fire('F3', { shiftKey: true })).toBe(false);
    expect(peekedLanes).toEqual(['left', 'mid', 'right']);
    internal.paused = true;
    expect(fire('F1')).toBe(true);
    expect(peekedLanes).toEqual(['left', 'mid', 'right']);
    internal.paused = false;

    // On twin_altar (activeLanes = ['left', 'right']), F2 jumps straight to central Astral Altar & credits onboarding
    const onboardingActions: string[] = [];
    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      notifyOnboardingAction: (action: string) => {
        onboardingActions.push(action);
      },
    };
    internal.latestView = {
      ...harness.world.getReadOnlyWorldView(),
      activeLanes: ['left', 'right'],
      units: damagedUnits,
    };
    expect(fire('F2')).toBe(true);
    expect(peekedPoints).toEqual([TWIN_ALTAR_SPEC.pos]);
    expect(onboardingActions).toEqual(['focused_lane']);

    // 3. KeyH enqueues repair_tower for most-damaged living tower when gold >= 60, and skips when gold < 60
    harness.enqueuedCommands.length = 0;
    fire('KeyH');
    expect(harness.enqueuedCommands).toEqual([
      { type: 'repair_tower', towerId: pickedLowAbs.id },
    ]);

    // Modifier chords (Ctrl+H / Ctrl+C) pass through without hijacking browser shortcuts
    harness.enqueuedCommands.length = 0;
    expect(fire('KeyH', { ctrlKey: true })).toBe(false);
    expect(harness.enqueuedCommands).toHaveLength(0);
    internal.lanePeekTarget = { x: 200, y: 740 };
    expect(fire('KeyC', { ctrlKey: true })).toBe(false);
    expect(internal.lanePeekTarget).toEqual({ x: 200, y: 740 });
    fire('KeyC');
    expect(internal.lanePeekTarget).toBeNull();

    harness.enqueuedCommands.length = 0;
    internal.latestView = {
      ...(internal.latestView as SimWorldView),
      economy: { ...(internal.latestView as SimWorldView).economy, gold: 40 },
    };
    fire('KeyH');
    expect(harness.enqueuedCommands).toHaveLength(0);
  });

  it('suppresses onboarding for returning veterans, post-match restarts, Wave 2+ mid-match restarts, and session skip', () => {
    const store = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };

    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261211);
    const internal = harness.scene as unknown as Record<string, unknown>;
    internal.currentMode = 'standard_three_lane';
    internal.currentMapId = 'three_lane';
    internal.currentDifficulty = 'normal';
    internal.currentSeed = 20261211;
    internal.profileStorage = storage;
    internal.forceTutorial = false;

    const shouldSuppress = internal.shouldSuppressOnboarding as () => boolean;
    const recordCompletedMatch = internal.recordCompletedMatch as (view: SimWorldView) => void;
    const restartBattle = internal.restartBattle as (keepSeed?: boolean) => void;
    const returnToHeroSelect = internal.returnToHeroSelect as () => void;

    // 1. Brand-new player with empty storage sees onboarding
    expect(shouldSuppress.call(harness.scene)).toBe(false);
    expect(loadOnboardingCompleted(storage)).toBe(false);

    // 2. Returning veteran with totalRuns >= 1 in CareerProfile skips onboarding & backfills onboarding key
    recordAndSaveMatch(
      {
        mode: 'standard_three_lane',
        mapId: 'three_lane',
        difficulty: 'normal',
        victory: false,
        wave: 2,
        maxWaves: 20,
        kills: 40,
        lastHits: 4,
        totalGold: 1200,
        beaconHp: 0,
        beaconMaxHp: 2500,
        mainHeroId: 'windplume',
        beastsSlain: 0,
        seed: 20261211,
        dailyDateKey: null,
      },
      storage,
    );
    expect(loadProfile(storage).totalRuns).toBe(1);
    expect(store.has(ONBOARDING_STORAGE_KEY)).toBe(false);
    expect(shouldSuppress.call(harness.scene)).toBe(true);
    expect(loadOnboardingCompleted(storage)).toBe(true);

    // Explicit ?tutorial=1 override still allows replaying onboarding
    internal.forceTutorial = true;
    expect(shouldSuppress.call(harness.scene)).toBe(false);
    internal.forceTutorial = false;

    // 3. Finishing a Wave 2 defeat via recordCompletedMatch persists onboarding completion and dismisses HUD
    store.clear();
    const dismissedCalls: boolean[] = [];
    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      setOnboardingInitiallyDismissed: (v: boolean) => {
        dismissedCalls.push(v);
      },
      setAltarView: () => {},
      setUpcomingWaveIntel: () => {},
      getOnboardingWorldCue: () => null,
    };
    const w2DefeatView: SimWorldView = {
      ...harness.world.getReadOnlyWorldView(),
      phase: 'defeat',
      wave: 2,
    };
    recordCompletedMatch.call(harness.scene, w2DefeatView);
    expect(loadOnboardingCompleted(storage)).toBe(true);
    expect(dismissedCalls).toEqual([true]);

    // 4. Mid-match restart on Wave 1 for brand-new player keeps onboarding, while Wave 2+ restart suppresses it
    store.clear();
    dismissedCalls.length = 0;
    internal.startWorld = () => {};
    internal.syncUpcomingWaveIntel = () => null;
    internal.latestView = { ...harness.world.getReadOnlyWorldView(), wave: 1, phase: 'prep' };
    restartBattle.call(harness.scene, false);
    expect(loadOnboardingCompleted(storage)).toBe(false);
    expect(dismissedCalls).toEqual([]);

    internal.latestView = { ...harness.world.getReadOnlyWorldView(), wave: 2, phase: 'prep' };
    restartBattle.call(harness.scene, false);
    expect(loadOnboardingCompleted(storage)).toBe(true);
    expect(dismissedCalls).toEqual([true]);

    // 5. Switching squad via returnToHeroSelect after Wave 2+ also persists onboarding completion
    store.clear();
    const startedScenes: string[] = [];
    internal.scene = {
      manager: { keys: { HeroSelectScene: {} } },
      start: (key: string) => {
        startedScenes.push(key);
      },
    };
    internal.latestView = { ...harness.world.getReadOnlyWorldView(), wave: 2, phase: 'wave' };
    returnToHeroSelect.call(harness.scene);
    expect(startedScenes).toEqual(['HeroSelectScene']);
    expect(loadOnboardingCompleted(storage)).toBe(true);

    // 6. M0Hud.notifyOnboardingCompleteOnce pins initialOnboardingDismissed in memory (even without localStorage)
    let callbackCount = 0;
    const fakeHudState = {
      initialOnboardingDismissed: false,
      onboardingCompletionNotified: false,
      callbacks: {
        onOnboardingComplete: () => {
          callbackCount += 1;
        },
      },
    };
    const notifyOnce = (M0Hud.prototype as unknown as Record<string, () => void>)
      .notifyOnboardingCompleteOnce;
    notifyOnce.call(fakeHudState);
    expect(fakeHudState.initialOnboardingDismissed).toBe(true);
    expect(fakeHudState.onboardingCompletionNotified).toBe(true);
    expect(callbackCount).toBe(1);
    notifyOnce.call(fakeHudState);
    expect(callbackCount).toBe(1);
  });

  it('wires Battlefield Mutators, dynamic 35g fragile_fortress repairs, daily auto-mutator, and deterministic Random Launch rolls', () => {
    // 1. rollRandomLaunchConfig returns 3 distinct canonical heroes, valid map, distinct lanes, active mutator, and avoids previous main hero
    const rollA = rollRandomLaunchConfig(20261202, 'windplume');
    const rollB = rollRandomLaunchConfig(20261203, rollA.squad.mainHeroId);
    expect(rollA.squad.mainHeroId).not.toBe('windplume');
    expect(new Set([rollA.squad.mainHeroId, ...rollA.squad.companionHeroIds]).size).toBe(3);
    expect(new Set(rollA.squad.companionLanes).size).toBe(2);
    expect(['three_lane', 'twin_altar']).toContain(rollA.mapId);
    expect(ACTIVE_MUTATORS).toContain(rollA.mutator);
    expect(rollA.seed).toBeGreaterThan(0);
    expect(rollB.squad.mainHeroId).not.toBe(rollA.squad.mainHeroId);
    const rolledMains = new Set<string>();
    for (let s = 1; s <= 40; s++) {
      rolledMains.add(rollRandomLaunchConfig(20261200 + s).squad.mainHeroId);
    }
    expect(rolledMains.has('wayweaver')).toBe(true);

    // 2. Daily Challenge init auto-locks BattleScene.currentMutator to getDailyMutatorForDate
    const dailyScene = new BattleScene();
    dailyScene.init({
      mode: 'standard_three_lane',
      dailyChallengeDateKey: '2026-12-02',
      mutator: 'blood_moon',
    });
    const dailyInternal = dailyScene as unknown as Record<string, unknown>;
    expect(dailyInternal.currentMutator).toBe(getDailyMutatorForDate('2026-12-02'));

    // 3. KeyH quick repair respects world.getTowerRepairCost() (35g under fragile_fortress works at 40g)
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261212);
    const fragileWorld = new SimWorld({
      seed: 20261212,
      mode: 'standard_three_lane',
      mutator: 'fragile_fortress',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const fragileCmds: SimCommand[] = [];
    const origFragileEnqueue = fragileWorld.enqueueCommand.bind(fragileWorld);
    fragileWorld.enqueueCommand = (cmd: SimCommand) => {
      fragileCmds.push(cmd);
      origFragileEnqueue(cmd);
    };
    const internal = harness.scene as unknown as Record<string, unknown>;
    internal.world = fragileWorld;
    internal.currentMode = 'standard_three_lane';
    internal.currentMapId = 'three_lane';
    internal.currentDifficulty = 'normal';
    internal.currentMutator = 'fragile_fortress';
    const baseView = fragileWorld.getWorldView();
    const damagedUnits = baseView.units.map((u) => {
      if (u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer') {
        return { ...u, hp: u.maxHp - 400 };
      }
      if (u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer') {
        return { ...u, hp: u.maxHp - 250 };
      }
      return u;
    });
    const lowGoldView: SimWorldView = {
      ...baseView,
      economy: { ...baseView.economy, gold: 40 },
      units: damagedUnits,
    };
    internal.latestView = lowGoldView;
    const quickRepair = internal.requestQuickRepairMostDamagedTower as () => void;
    quickRepair.call(harness.scene);
    expect(fragileCmds).toHaveLength(1);
    expect(fragileCmds[0].type).toBe('repair_tower');

    // 4. PrepCampOverlay buildTowerWorksViewModel respects custom 35g repair cost for single & batch repairs
    const worksVm = buildTowerWorksViewModel({ ...lowGoldView, economy: { ...lowGoldView.economy, gold: 80 } }, 35);
    expect(worksVm.repairAllTowerIds).toHaveLength(2);
    expect(worksVm.repairAllTotalCost).toBe(70);
    expect(worksVm.lanes.flatMap((l) => l.towers).every((t) => t.repairCost === 35)).toBe(true);

    // 5. returnToHeroSelect preserves active mutator
    const startedPayloads: Array<Record<string, unknown>> = [];
    internal.scene = {
      manager: { keys: { HeroSelectScene: {} } },
      start: (_key: string, data: Record<string, unknown>) => {
        startedPayloads.push(data);
      },
    };
    const returnToHeroSelect = internal.returnToHeroSelect as () => void;
    returnToHeroSelect.call(harness.scene);
    expect(startedPayloads[0]?.mutator).toBe('fragile_fortress');
  });

  it('wires Wayweaver HeroRenderHints (shuttleReady cadence) and directional corridorWidth AimPreview in BattleScene', () => {
    const harness = createSceneHarness(['wayweaver', 'ironwall', 'windplume'], 20261243);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const view = harness.world.getWorldView();
    internal.latestView = view;

    // 1. Hovering Wayweaver E (`折纬牵引`) produces directional corridor preview with exact width 130 & range 460
    internal.hoveredSkill = 'E';
    const buildAimPreview = internal.buildAimPreview as () => {
      range: number;
      targetType?: string;
      corridorWidth?: number;
    } | null;
    const previewE = buildAimPreview.call(harness.scene);
    expect(previewE).not.toBeNull();
    expect(previewE?.targetType).toBe('direction');
    expect(previewE?.range).toBe(460);
    expect(previewE?.corridorWidth).toBe(130);

    // 2. collectHeroRenderHints captures Wayweaver passive snapshot (unready -> armed after casting Q)
    const collectHints = internal.collectHeroRenderHints as (v: SimWorldView) => {
      wayweaverByUnitId?: ReadonlyMap<
        number,
        { attacksTowardShuttle: number; attacksPerShuttle: number; shuttleReady: boolean }
      >;
    } | null;
    const hintsBefore = collectHints.call(harness.scene, view);
    const playerHintBefore = hintsBefore?.wayweaverByUnitId?.get(view.playerHeroId);
    expect(playerHintBefore).toBeDefined();
    expect(playerHintBefore?.attacksPerShuttle).toBe(4);
    expect(playerHintBefore?.shuttleReady).toBe(false);

    const player = view.units.find((u) => u.id === view.playerHeroId)!;
    harness.world.enqueueCommand({
      type: 'cast_skill',
      heroId: player.id,
      slot: 'Q',
      targetPos: { x: player.pos.x, y: player.pos.y - 180 },
    });
    harness.world.step();
    const afterView = harness.world.getWorldView();
    const hintsAfter = collectHints.call(harness.scene, afterView);
    expect(hintsAfter?.wayweaverByUnitId?.get(afterView.playerHeroId)?.shuttleReady).toBe(true);
  });

  it('collects live Starspark burnStacksByTarget into HeroRenderHints (persisting even if Starspark is downed)', () => {
    const harness = createSceneHarness(['starspark', 'ironwall', 'windplume'], 20261245);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const collectHints = internal.collectHeroRenderHints as (v: SimWorldView) => {
      starsparkBurnStacksByTarget?: ReadonlyMap<number, number>;
    } | null;

    harness.world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 120; i++) {
      harness.world.step();
    }
    const view = harness.world.getWorldView();
    const starspark = view.units.find((u) => u.id === view.playerHeroId)!;
    const midEnemy = view.units.find((u) => u.alive && u.team === 'enemy' && u.lane === 'mid');
    expect(midEnemy).toBeDefined();

    // Move Starspark near midEnemy and cast W (`炽焰星轨`) right over the enemy to apply Starburn immediately
    const liveUnits = (harness.world as unknown as { units: Array<{ id: number; pos: { x: number; y: number }; mana: number; alive: boolean }> }).units;
    const liveStarspark = liveUnits.find((u) => u.id === starspark.id)!;
    liveStarspark.pos.x = midEnemy!.pos.x;
    liveStarspark.pos.y = midEnemy!.pos.y + 120;
    liveStarspark.mana = 300;

    harness.world.enqueueCommand({
      type: 'cast_skill',
      heroId: starspark.id,
      slot: 'W',
      targetPos: { x: midEnemy!.pos.x, y: midEnemy!.pos.y },
    });
    harness.world.step();

    const afterView = harness.world.getWorldView();
    const hints = collectHints.call(harness.scene, afterView);
    expect(hints?.starsparkBurnStacksByTarget?.get(midEnemy!.id)).toBeGreaterThanOrEqual(1);

    // Even if Starspark is temporarily downed while burns tick, enemy burn stacks stay visible for teammates
    const downedView: SimWorldView = {
      ...afterView,
      units: afterView.units.map((u) => (u.id === starspark.id ? { ...u, alive: false } : u)),
    };
    const hintsWhileDowned = collectHints.call(harness.scene, downedView);
    expect(hintsWhileDowned?.starsparkBurnStacksByTarget?.get(midEnemy!.id)).toBeGreaterThanOrEqual(1);
  });

  it('populates HeroCadenceRenderHint for Ironwall, Duskbell, Nightswallow, Lanternkeeper, and Tidebreaker Q2 in BattleScene', () => {
    // 1. Ironwall + Duskbell + Lanternkeeper squad: Ironwall/Duskbell emit 3-pip stack hints; Lanternkeeper arms Afterglow after Q
    const harnessA = createSceneHarness(['lanternkeeper', 'ironwall', 'duskbell'], 20261247);
    const internalA = harnessA.scene as unknown as Record<string, unknown>;
    const collectA = internalA.collectHeroRenderHints as (v: SimWorldView) => {
      cadenceByUnitId?: ReadonlyMap<
        number,
        { stacks?: number; maxStacks?: number; armed?: boolean; windowRatio?: number }
      >;
    } | null;

    const viewA0 = harnessA.world.getWorldView();
    const iw = viewA0.units.find((u) => u.kind === 'hero' && u.heroId === 'ironwall')!;
    const db = viewA0.units.find((u) => u.kind === 'hero' && u.heroId === 'duskbell')!;
    const lk = viewA0.units.find((u) => u.kind === 'hero' && u.heroId === 'lanternkeeper')!;

    const hintsA0 = collectA.call(harnessA.scene, viewA0);
    expect(hintsA0?.cadenceByUnitId?.get(iw.id)?.maxStacks).toBe(10);
    expect(hintsA0?.cadenceByUnitId?.get(db.id)?.maxStacks).toBe(3);
    expect(hintsA0?.cadenceByUnitId?.get(lk.id)).toBeUndefined();

    // Casting Lanternkeeper Q arms `afterglowAttackReady`
    harnessA.world.enqueueCommand({
      type: 'cast_skill',
      heroId: lk.id,
      slot: 'Q',
      targetPos: { x: lk.pos.x, y: lk.pos.y - 160 },
    });
    harnessA.world.step();
    const hintsA1 = collectA.call(harnessA.scene, harnessA.world.getWorldView());
    expect(hintsA1?.cadenceByUnitId?.get(lk.id)?.armed).toBe(true);

    // 2. Tidebreaker Q hit arms Q2 countdown window + Nightswallow arms Night-Feather out of combat
    const harnessB = createSceneHarness(['tidebreaker', 'nightswallow', 'ironwall'], 20261248);
    const internalB = harnessB.scene as unknown as Record<string, unknown>;
    const collectB = internalB.collectHeroRenderHints as (v: SimWorldView) => {
      cadenceByUnitId?: ReadonlyMap<
        number,
        { stacks?: number; maxStacks?: number; armed?: boolean; windowRatio?: number }
      >;
    } | null;

    // Step 5s out of combat during prep so Nightswallow's Night-Feather passive arms cleanly
    for (let i = 0; i < 305; i++) {
      harnessB.world.step();
    }
    const viewBPrep = harnessB.world.getWorldView();
    const ns = viewBPrep.units.find((u) => u.kind === 'hero' && u.heroId === 'nightswallow')!;
    const hintsBPrep = collectB.call(harnessB.scene, viewBPrep);
    expect(hintsBPrep?.cadenceByUnitId?.get(ns.id)?.armed).toBe(true);

    harnessB.world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 120; i++) {
      harnessB.world.step();
    }
    const viewB = harnessB.world.getWorldView();
    const tb = viewB.units.find((u) => u.id === viewB.playerHeroId)!;
    const midEnemy = viewB.units.find((u) => u.alive && u.team === 'enemy' && u.lane === 'mid');
    expect(midEnemy).toBeDefined();

    const liveUnitsB = (harnessB.world as unknown as { units: Array<{ id: number; pos: { x: number; y: number }; mana: number }> }).units;
    const liveTb = liveUnitsB.find((u) => u.id === tb.id)!;
    liveTb.pos.x = midEnemy!.pos.x;
    liveTb.pos.y = midEnemy!.pos.y + 90;
    liveTb.mana = 200;

    harnessB.world.enqueueCommand({
      type: 'cast_skill',
      heroId: tb.id,
      slot: 'Q',
      targetPos: { x: midEnemy!.pos.x, y: midEnemy!.pos.y },
    });
    harnessB.world.step();
    const hintsB = collectB.call(harnessB.scene, harnessB.world.getWorldView());
    const tbHint = hintsB?.cadenceByUnitId?.get(tb.id);
    expect(tbHint?.armed).toBe(true);
    expect(tbHint?.windowRatio).toBeGreaterThan(0.5);
    expect(tbHint?.windowRatio).toBeLessThanOrEqual(1);
  });

  it('pings minimap crosshair on F1/F2/F3 and discrete peekPoint (skipping drag hold) and routes Map-2 peekLane(mid) to Astral Altar', () => {
    // 1. Three-lane F1/F2/F3 + peekPoint(false) ping minimap, while peekPoint(true) drag-hold skips duplicate ping
    const threeHarness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261252);
    const threeInternal = threeHarness.scene as unknown as Record<string, unknown>;
    const pings: Array<{ pos: Vec2; tick: number | undefined }> = [];
    (threeInternal.hud as { pingMinimapPoint: (pos: Vec2, tick?: number) => void }).pingMinimapPoint =
      (pos: Vec2, tick?: number) => {
        pings.push({ pos: { x: pos.x, y: pos.y }, tick });
      };

    const quickPeek = threeInternal.quickPeekByFunctionKey as (code: 'F1' | 'F2' | 'F3') => void;
    const peekPoint = threeInternal.peekPoint as (pos: Vec2, hold?: boolean) => void;

    quickPeek.call(threeHarness.scene, 'F1');
    expect(pings).toHaveLength(1);
    expect(pings[0].pos.x).toBeLessThan(500);
    expect(pings[0].tick).toBe(threeHarness.world.getReadOnlyWorldView().tick);

    // Drag hold (hold = true) must NOT trigger duplicate pingMinimapPoint
    peekPoint.call(threeHarness.scene, { x: 960, y: 420 }, true);
    expect(pings).toHaveLength(1);

    // Discrete point focus (hold = false) clamps into map bounds and pings minimap
    peekPoint.call(threeHarness.scene, { x: 1500, y: -40 }, false);
    expect(pings).toHaveLength(2);
    expect(pings[1].pos).toEqual({
      x: threeHarness.world.getReadOnlyWorldView().mapWidth,
      y: 0,
    });

    // 2. Map-2 twin_altar: both direct peekLane('mid') and F2 focus Astral Altar and ping minimap
    const twinHarness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      20261253,
      undefined,
      'twin_altar',
    );
    const twinInternal = twinHarness.scene as unknown as Record<string, unknown>;
    const twinPings: Vec2[] = [];
    (twinInternal.hud as { pingMinimapPoint: (pos: Vec2) => void }).pingMinimapPoint = (pos: Vec2) => {
      twinPings.push({ x: pos.x, y: pos.y });
    };
    const twinPeekLane = twinInternal.peekLane as (lane: 'left' | 'mid' | 'right') => void;
    const twinQuickPeek = twinInternal.quickPeekByFunctionKey as (code: 'F1' | 'F2' | 'F3') => void;

    twinPeekLane.call(twinHarness.scene, 'mid');
    expect(twinInternal.lanePeekTarget).toEqual({
      x: TWIN_ALTAR_SPEC.pos.x,
      y: TWIN_ALTAR_SPEC.pos.y,
    });
    expect(twinPings).toHaveLength(1);
    expect(twinPings[0]).toEqual({ x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y });

    twinQuickPeek.call(twinHarness.scene, 'F2');
    expect(twinPings).toHaveLength(2);
    expect(twinPings[1]).toEqual({ x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y });
  });

  it('hands over SquadSelection.mainBuildPathId across HeroSelectScene -> BattleScene.init -> returnToHeroSelect and drops invalid cross-hero IDs', () => {
    // 1. HeroSelectScene.launchBattle sanitizes and forwards valid mainBuildPathId into BattleScene launch data
    const started: Array<{ key: string; data: Record<string, unknown> }> = [];
    const hs = new HeroSelectScene();
    const hsInternal = hs as unknown as Record<string, unknown>;
    hsInternal.cleanedUp = false;
    hsInternal.mapId = 'three_lane';
    hsInternal.difficulty = 'normal';
    hsInternal.mutator = 'none';
    hsInternal.customSeed = null;
    hsInternal.todayDateKey = '2026-12-06';
    hsInternal.todayDailySeed = computeDailyChallengeSeed('2026-12-06');
    hsInternal.initData = {};
    hsInternal.cleanup = () => {};
    hsInternal.scene = {
      start: (key: string, data: Record<string, unknown>) => {
        started.push({ key, data });
      },
    };
    const launchBattle = hsInternal.launchBattle as (
      selection: {
        mainHeroId: 'ironwall' | 'windplume';
        companionHeroIds: ['windplume' | 'ironwall', 'starspark'];
        companionLanes: ['left', 'right'];
        mainBuildPathId?: string;
      },
      mode: 'standard' | 'daily',
    ) => void;

    launchBattle.call(
      hs,
      {
        mainHeroId: 'ironwall',
        companionHeroIds: ['windplume', 'starspark'],
        companionLanes: ['left', 'right'],
        mainBuildPathId: 'ironwall_bastion_aura',
      },
      'standard',
    );
    expect(started).toHaveLength(1);
    expect(started[0].key).toBe('BattleScene');
    expect((started[0].data.squad as Record<string, unknown>).mainBuildPathId).toBe(
      'ironwall_bastion_aura',
    );

    // Cross-hero invalid mainBuildPathId is stripped cleanly by sanitizeSquadSelection
    launchBattle.call(
      hs,
      {
        mainHeroId: 'ironwall',
        companionHeroIds: ['windplume', 'starspark'],
        companionLanes: ['left', 'right'],
        mainBuildPathId: 'tidebreaker_fortress',
      },
      'standard',
    );
    expect(
      Object.prototype.hasOwnProperty.call(started[1].data.squad, 'mainBuildPathId'),
    ).toBe(false);

    // 2. BattleScene.init retains mainBuildPathId and returnToHeroSelect prefers live PrepCampOverlay selection
    const battle = new BattleScene();
    battle.init({
      mode: 'standard_three_lane',
      seed: 20261260,
      squad: {
        mainHeroId: 'ironwall',
        companionHeroIds: ['windplume', 'starspark'],
        companionLanes: ['left', 'right'],
        mainBuildPathId: 'ironwall_bastion_aura',
      },
    });
    const battleInternal = battle as unknown as Record<string, unknown>;
    expect((battleInternal.selectedSquad as Record<string, unknown>).mainBuildPathId).toBe(
      'ironwall_bastion_aura',
    );

    const returned: Array<Record<string, unknown>> = [];
    battleInternal.cleanedUp = false;
    battleInternal.scene = {
      manager: { keys: { HeroSelectScene: {} } },
      start: (_key: string, data: Record<string, unknown>) => {
        returned.push(data);
      },
    };
    battleInternal.prepCamp = {
      getSelectedBuildPathId: () => null,
    };
    (battleInternal.returnToHeroSelect as () => void).call(battle);
    expect(
      (returned[0]?.initialSquad as Record<string, unknown>)?.mainBuildPathId,
    ).toBe('ironwall_bastion_aura');

    battleInternal.prepCamp = {
      getSelectedBuildPathId: () => 'ironwall_bulwark',
    };
    (battleInternal.returnToHeroSelect as () => void).call(battle);
    expect(
      (returned[1]?.initialSquad as Record<string, unknown>)?.mainBuildPathId,
    ).toBe('ironwall_bulwark');
  });

  it('closes liveScoreboard when starting wave early via Space or HUD button during prep, without closing it during wave', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261261);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const handleKeyDown = internal.handleKeyDown as (ev: KeyboardEvent) => void;
    const requestStartWaveEarly = internal.requestStartWaveEarly as () => void;

    let sbOpen = true;
    const setOpenCalls: boolean[] = [];
    internal.liveScoreboard = {
      isOpen: () => sbOpen,
      setOpen: (open: boolean) => {
        setOpenCalls.push(open);
        sbOpen = open;
      },
    };

    // 1. Pressing Space during prep closes open liveScoreboard and enqueues start_wave_early
    let prevented = false;
    harness.enqueuedCommands.length = 0;
    handleKeyDown.call(harness.scene, {
      code: 'Space',
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {
        prevented = true;
      },
    } as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(sbOpen).toBe(false);
    expect(setOpenCalls).toEqual([false]);
    expect(harness.enqueuedCommands).toEqual([{ type: 'start_wave_early' }]);

    // 2. Direct requestStartWaveEarly (HUD button path) also closes open liveScoreboard during prep
    sbOpen = true;
    setOpenCalls.length = 0;
    harness.enqueuedCommands.length = 0;
    requestStartWaveEarly.call(harness.scene);
    expect(sbOpen).toBe(false);
    expect(setOpenCalls).toEqual([false]);
    expect(harness.enqueuedCommands).toEqual([{ type: 'start_wave_early' }]);

    // 3. During active wave, Space must NOT close liveScoreboard or enqueue start_wave_early
    sbOpen = true;
    setOpenCalls.length = 0;
    harness.enqueuedCommands.length = 0;
    internal.latestView = {
      ...harness.world.getReadOnlyWorldView(),
      phase: 'wave',
    };
    handleKeyDown.call(harness.scene, {
      code: 'Space',
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: () => {},
    } as KeyboardEvent);
    expect(sbOpen).toBe(true);
    expect(setOpenCalls).toEqual([]);
    expect(harness.enqueuedCommands).toEqual([]);

    // 4. Already-closed or absent liveScoreboard during prep does not redundantly call setOpen or throw
    sbOpen = false;
    setOpenCalls.length = 0;
    harness.enqueuedCommands.length = 0;
    internal.latestView = {
      ...harness.world.getReadOnlyWorldView(),
      phase: 'prep',
    };
    requestStartWaveEarly.call(harness.scene);
    expect(setOpenCalls).toEqual([]);
    expect(harness.enqueuedCommands).toEqual([{ type: 'start_wave_early' }]);

    internal.liveScoreboard = undefined;
    harness.enqueuedCommands.length = 0;
    expect(() => requestStartWaveEarly.call(harness.scene)).not.toThrow();
    expect(harness.enqueuedCommands).toEqual([{ type: 'start_wave_early' }]);
  });

  it('emits exact SkillCastRejectReason to hud.flashSkillCastRejected for fallen/locked/cc/root/cd/oom and respects Tidebreaker Q2 exemption & pause/end guards', () => {
    const harness = createSceneHarness(['ironwall', 'windplume', 'starspark'], 20261262);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const buildPreview = internal.buildAimPreview as () => unknown;

    const rejected: Array<{ slot: SkillSlot; reason: SkillCastRejectReason }> = [];
    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      flashSkillCastRejected: (slot: SkillSlot, reason: SkillCastRejectReason) => {
        rejected.push({ slot, reason });
      },
    };

    const baseView = harness.world.getWorldView();
    const makeStatus = (
      id: string,
      kind: StatusEffect['kind'],
      remainingTicks: number,
    ): StatusEffect => ({
      id,
      kind,
      sourceId: 9999,
      remainingTicks,
      magnitude: 1,
    });
    const setHeroPatch = (
      patch: Partial<UnitState>,
      phase: SimWorldView['phase'] = 'wave',
    ): void => {
      internal.activeCastPreviewSlot = null;
      internal.activeCastPreviewTimer = 0;
      internal.latestView = {
        ...baseView,
        phase,
        units: baseView.units.map((u) =>
          u.id === baseView.playerHeroId ? { ...u, ...patch } : u,
        ),
      };
    };

    // 1. Fallen hero -> 'fallen' and no cast_skill command enqueued
    setHeroPatch({ alive: false, hp: 0 });
    harness.enqueuedCommands.length = 0;
    rejected.length = 0;
    harness.castSkill('Q', 'keyboard');
    expect(rejected).toEqual([{ slot: 'Q', reason: 'fallen' }]);
    expect(harness.enqueuedCommands).toHaveLength(0);
    expect(buildPreview.call(harness.scene)).toBeNull();

    // 2. Locked skill (rank <= 0) -> 'locked', no ground cast telegraph, and world.step() emits no skill_cast
    setHeroPatch({
      alive: true,
      level: 1,
      mana: 300,
      skillRanks: { Q: 1, W: 1, E: 0, R: 0 },
      skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
      statuses: [],
    });
    rejected.length = 0;
    harness.castSkill('R', 'keyboard');
    expect(rejected).toEqual([{ slot: 'R', reason: 'locked' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();
    expect(
      harness.world
        .step()
        .some((ev) => ev.type === 'skill_cast' && ev.heroId === baseView.playerHeroId),
    ).toBe(false);

    // 3. Hard CC (stun / silence / taunt) -> 'cc', taking priority over root even when root appears earlier in statuses
    for (const kind of ['stun', 'silence', 'taunt'] as const) {
      setHeroPatch({
        alive: true,
        mana: 300,
        skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
        skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
        statuses: [makeStatus('root-first', 'root', 90), makeStatus(`cc-${kind}`, kind, 60)],
      });
      rejected.length = 0;
      harness.castSkill('Q', 'keyboard');
      expect(rejected).toEqual([{ slot: 'Q', reason: 'cc' }]);
      expect(buildPreview.call(harness.scene)).toBeNull();
    }

    // 4. Root blocks dash (Ironwall Q -> 'root') while allowing non-dash (Ironwall W -> castable, no reject flash)
    setHeroPatch({
      alive: true,
      mana: 300,
      skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
      skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
      statuses: [makeStatus('only-root', 'root', 90)],
    });
    rejected.length = 0;
    harness.castSkill('Q', 'keyboard');
    expect(rejected).toEqual([{ slot: 'Q', reason: 'root' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();

    rejected.length = 0;
    harness.castSkill('W', 'keyboard');
    expect(rejected).toEqual([]);
    expect(buildPreview.call(harness.scene)).not.toBeNull();

    // 5. Cooldown -> 'cd' (taking priority over OOM when both apply)
    setHeroPatch({
      alive: true,
      mana: 0,
      skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
      skillCooldownTicks: { Q: 120, W: 0, E: 0, R: 0 },
      statuses: [],
    });
    rejected.length = 0;
    harness.castSkill('Q', 'keyboard');
    expect(rejected).toEqual([{ slot: 'Q', reason: 'cd' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();

    // 6. Insufficient mana (and non-finite mana, prep phase, hud click source) -> 'oom'
    setHeroPatch({
      alive: true,
      mana: 10,
      skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
      skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
      statuses: [],
    });
    rejected.length = 0;
    harness.castSkill('Q', 'keyboard');
    expect(rejected).toEqual([{ slot: 'Q', reason: 'oom' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();

    setHeroPatch(
      {
        alive: true,
        mana: Number.NaN,
        skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
        skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
        statuses: [],
      },
      'prep',
    );
    rejected.length = 0;
    harness.castSkill('Q', 'hud');
    expect(rejected).toEqual([{ slot: 'Q', reason: 'oom' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();

    // 7. Paused or victory/defeat phase suppresses reject flashes completely
    rejected.length = 0;
    setHeroPatch({ alive: false, hp: 0 }, 'wave');
    internal.paused = true;
    harness.castSkill('Q', 'keyboard');
    expect(rejected).toEqual([]);
    internal.paused = false;

    for (const endPhase of ['victory', 'defeat'] as const) {
      setHeroPatch({ alive: false, hp: 0 }, endPhase);
      harness.castSkill('Q', 'keyboard');
    }
    expect(rejected).toEqual([]);

    // 8. Tidebreaker Q2 free recast exempts both 0 mana and root, while stun still rejects with 'cc'
    const tbHarness = createSceneHarness(['tidebreaker', 'ironwall', 'starspark'], 20261248);
    const tbInternal = tbHarness.scene as unknown as Record<string, unknown>;
    const tbRejected: Array<{ slot: SkillSlot; reason: SkillCastRejectReason }> = [];
    tbInternal.hud = {
      ...(tbInternal.hud as Record<string, unknown>),
      flashSkillCastRejected: (slot: SkillSlot, reason: SkillCastRejectReason) => {
        tbRejected.push({ slot, reason });
      },
    };
    tbHarness.world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 120; i++) {
      tbHarness.world.step();
    }
    const tbView = tbHarness.world.getWorldView();
    const tb = tbView.units.find((u) => u.id === tbView.playerHeroId)!;
    const midEnemy = tbView.units.find((u) => u.alive && u.team === 'enemy' && u.lane === 'mid')!;
    expect(midEnemy).toBeDefined();
    const liveTbUnits = (
      tbHarness.world as unknown as {
        units: Array<{ id: number; pos: { x: number; y: number }; mana: number }>;
      }
    ).units;
    const liveTb = liveTbUnits.find((u) => u.id === tb.id)!;
    liveTb.pos.x = midEnemy.pos.x;
    liveTb.pos.y = midEnemy.pos.y + 90;
    liveTb.mana = 200;
    tbHarness.world.enqueueCommand({
      type: 'cast_skill',
      heroId: tb.id,
      slot: 'Q',
      targetPos: { x: midEnemy.pos.x, y: midEnemy.pos.y },
    });
    tbHarness.world.step();

    const tbAfterQ1 = tbHarness.world.getWorldView();
    tbInternal.latestView = {
      ...tbAfterQ1,
      units: tbAfterQ1.units.map((u) =>
        u.id === tbAfterQ1.playerHeroId
          ? {
              ...u,
              mana: 0,
              skillCooldownTicks: { Q: 60, W: 0, E: 0, R: 0 },
              statuses: [makeStatus('tb-root', 'root', 60)],
            }
          : u,
      ),
    };
    tbHarness.castSkill('Q', 'keyboard');
    expect(tbRejected).toEqual([]);

    tbInternal.latestView = {
      ...tbAfterQ1,
      units: tbAfterQ1.units.map((u) =>
        u.id === tbAfterQ1.playerHeroId
          ? {
              ...u,
              mana: 0,
              skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
              statuses: [
                makeStatus('tb-root', 'root', 60),
                makeStatus('tb-stun', 'stun', 60),
              ],
            }
          : u,
      ),
    };
    tbHarness.castSkill('Q', 'keyboard');
    expect(tbRejected).toEqual([{ slot: 'Q', reason: 'cc' }]);

    // 9. Real SimWorld rejects OOM/CD/root casts (zero skill_cast emitted), M0 temp_vanguard E honors root, and legacy HUD mocks stay safe
    const simHarness = createSceneHarness(['ironwall', 'windplume', 'starspark'], 20261263);
    const simInternal = simHarness.scene as unknown as Record<string, unknown>;
    const simRejected: Array<{ slot: SkillSlot; reason: SkillCastRejectReason }> = [];
    simInternal.hud = {
      ...(simInternal.hud as Record<string, unknown>),
      flashSkillCastRejected: (slot: SkillSlot, reason: SkillCastRejectReason) => {
        simRejected.push({ slot, reason });
      },
    };
    const liveUnits = (simHarness.world as unknown as { units: UnitState[] }).units;
    const liveHero = liveUnits.find(
      (u) => u.id === simHarness.world.getReadOnlyWorldView().playerHeroId,
    )!;

    liveHero.mana = 0;
    simRejected.length = 0;
    simHarness.castSkill('Q', 'keyboard');
    expect(simRejected).toEqual([{ slot: 'Q', reason: 'oom' }]);
    expect(
      simHarness.world
        .step()
        .some((ev) => ev.type === 'skill_cast' && ev.heroId === liveHero.id),
    ).toBe(false);

    liveHero.mana = liveHero.maxMana;
    liveHero.skillCooldownTicks = { Q: 120, W: 0, E: 0, R: 0 };
    simRejected.length = 0;
    simHarness.castSkill('Q', 'keyboard');
    expect(simRejected).toEqual([{ slot: 'Q', reason: 'cd' }]);
    expect(
      simHarness.world
        .step()
        .some((ev) => ev.type === 'skill_cast' && ev.heroId === liveHero.id),
    ).toBe(false);

    liveHero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    liveHero.statuses = [makeStatus('sim-root', 'root', 60)];
    simRejected.length = 0;
    simHarness.castSkill('Q', 'keyboard');
    expect(simRejected).toEqual([{ slot: 'Q', reason: 'root' }]);
    expect(
      simHarness.world
        .step()
        .some((ev) => ev.type === 'skill_cast' && ev.heroId === liveHero.id),
    ).toBe(false);

    // M0 temp_vanguard E dash is blocked by root while non-dash Q remains castable
    (simInternal.syncHeroSkillMetadata as (heroId: HeroId) => void).call(
      simHarness.scene,
      'temp_vanguard',
    );
    liveHero.heroId = 'temp_vanguard';
    liveHero.skillRanks = { Q: 1, W: 1, E: 1, R: 1 };
    liveHero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    liveHero.mana = 200;
    liveHero.statuses = [makeStatus('m0-root', 'root', 60)];
    simRejected.length = 0;
    simHarness.castSkill('E', 'keyboard');
    expect(simRejected).toEqual([{ slot: 'E', reason: 'root' }]);
    simRejected.length = 0;
    simHarness.castSkill('Q', 'keyboard');
    expect(simRejected).toEqual([]);

    // Optional chaining compatibility: legacy HUD mock without flashSkillCastRejected never throws
    delete (simInternal.hud as Record<string, unknown>).flashSkillCastRejected;
    liveHero.alive = false;
    expect(() => simHarness.castSkill('Q', 'keyboard')).not.toThrow();
  });

  it('triggers ascending 3-2-1 prep_countdown cues (even with PrepCamp open) and suppresses them on early wave start, pause, and restart', () => {
    const createTrackingHarness = (seed: number) => {
      const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], seed);
      const internal = harness.scene as unknown as Record<string, unknown>;
      const alerts: Array<{ kind: AlertAudioCueKind; tick: number; pitch?: number }> = [];
      let campOpen = false;
      internal.soundEngine = {
        unlock: () => {},
        processEvents: () => {},
        triggerAlertCue: (kind: AlertAudioCueKind, tick = 0, pitch?: number) => {
          alerts.push({ kind, tick, pitch });
          return true;
        },
      };
      internal.prepCamp = {
        isOpen: () => campOpen,
        setOpen: (open: boolean) => {
          campOpen = open;
        },
        reset: () => {
          campOpen = false;
        },
        update: () => {},
      };
      const stepOneTick = (): void => {
        internal.accumulator = 0;
        harness.updateFrame(17);
      };
      const fastForwardPrepToTicks = (targetRemainingTicks: number): void => {
        let guard = 0;
        while (
          harness.world.getReadOnlyWorldView().phase === 'prep' &&
          harness.world.getReadOnlyWorldView().phaseRemainingTicks > targetRemainingTicks &&
          guard < 1200
        ) {
          harness.world.step();
          guard += 1;
        }
        internal.latestView = harness.world.getReadOnlyWorldView();
      };
      return {
        harness,
        internal,
        alerts,
        setCampOpen: (open: boolean) => {
          campOpen = open;
        },
        stepOneTick,
        fastForwardPrepToTicks,
      };
    };

    // 1. Full 4s -> 3s -> 2s -> 1s -> wave progression fires exactly once per final second with ascending pitches (0.94 -> 1.02 -> 1.14), including while PrepCamp is open
    const full = createTrackingHarness(20261271);
    full.fastForwardPrepToTicks(4 * SIM_TICK_RATE);
    expect(full.harness.world.getReadOnlyWorldView().phase).toBe('prep');
    expect(full.harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(4 * SIM_TICK_RATE);

    const prepAlerts = () => full.alerts.filter((a) => a.kind === 'prep_countdown');

    // 4s band (240 -> 181 remaining): silent
    for (let i = 0; i < SIM_TICK_RATE - 1; i++) {
      full.stepOneTick();
    }
    expect(full.harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(3 * SIM_TICK_RATE + 1);
    expect(prepAlerts()).toHaveLength(0);

    // Enters 3s (180 remaining): fires 0.94 once, silent through 121 remaining
    full.stepOneTick();
    expect(full.harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(3 * SIM_TICK_RATE);
    expect(prepAlerts()).toHaveLength(1);
    expect(prepAlerts()[0].pitch).toBe(0.94);
    expect(prepAlerts()[0].tick).toBe(full.harness.world.getReadOnlyWorldView().tick);

    for (let i = 0; i < SIM_TICK_RATE - 1; i++) {
      full.stepOneTick();
    }
    expect(prepAlerts()).toHaveLength(1);

    // Enters 2s (120 remaining): fires 1.02 once, silent through 61 remaining
    full.stepOneTick();
    expect(full.harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(2 * SIM_TICK_RATE);
    expect(prepAlerts()).toHaveLength(2);
    expect(prepAlerts()[1].pitch).toBe(1.02);

    // Open PrepCamp before entering final 1s: countdown must still be audible while shopping
    full.setCampOpen(true);
    for (let i = 0; i < SIM_TICK_RATE - 1; i++) {
      full.stepOneTick();
    }
    expect(prepAlerts()).toHaveLength(2);

    // Enters 1s (60 remaining): fires 1.14 once, silent through 1 remaining
    full.stepOneTick();
    expect(full.harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(SIM_TICK_RATE);
    expect(prepAlerts()).toHaveLength(3);
    expect(prepAlerts()[2].pitch).toBe(1.14);

    for (let i = 0; i < SIM_TICK_RATE - 1; i++) {
      full.stepOneTick();
    }
    expect(prepAlerts()).toHaveLength(3);

    // Transition 1 -> wave: no extra prep_countdown and tracker resets cleanly to null
    full.stepOneTick();
    expect(full.harness.world.getReadOnlyWorldView().phase).toBe('wave');
    expect(prepAlerts().map((a) => a.pitch)).toEqual([0.94, 1.02, 1.14]);
    expect(full.internal.lastPrepCountdownSec).toBeNull();

    // 2. Starting wave early from 4s emits zero countdown cues; starting early after 3s suppresses 2s & 1s and resets tracker
    const earlyAt4 = createTrackingHarness(20261272);
    earlyAt4.fastForwardPrepToTicks(4 * SIM_TICK_RATE);
    earlyAt4.harness.world.enqueueCommand({ type: 'start_wave_early' });
    earlyAt4.stepOneTick();
    expect(earlyAt4.harness.world.getReadOnlyWorldView().phase).toBe('wave');
    expect(earlyAt4.alerts.filter((a) => a.kind === 'prep_countdown')).toHaveLength(0);
    expect(earlyAt4.internal.lastPrepCountdownSec).toBeNull();

    const earlyAt3 = createTrackingHarness(20261274);
    earlyAt3.fastForwardPrepToTicks(3 * SIM_TICK_RATE + 1);
    earlyAt3.stepOneTick(); // fires 3s (0.94)
    expect(earlyAt3.alerts.filter((a) => a.kind === 'prep_countdown').map((a) => a.pitch)).toEqual([
      0.94,
    ]);
    earlyAt3.harness.world.enqueueCommand({ type: 'start_wave_early' });
    earlyAt3.stepOneTick();
    expect(earlyAt3.harness.world.getReadOnlyWorldView().phase).toBe('wave');
    expect(earlyAt3.alerts.filter((a) => a.kind === 'prep_countdown')).toHaveLength(1);
    expect(earlyAt3.internal.lastPrepCountdownSec).toBeNull();

    // 3. Initial frame already inside <= 3s window (e.g., 2.5s left) rings once for that second without duplicate spam
    const shortPrep = createTrackingHarness(20261275);
    shortPrep.fastForwardPrepToTicks(150);
    shortPrep.stepOneTick();
    expect(shortPrep.alerts.filter((a) => a.kind === 'prep_countdown').map((a) => a.pitch)).toEqual(
      [0.94],
    );
    for (let i = 0; i < 28; i++) {
      shortPrep.stepOneTick();
    }
    expect(shortPrep.alerts.filter((a) => a.kind === 'prep_countdown')).toHaveLength(1);
    shortPrep.stepOneTick(); // crosses into 2s (120 remaining)
    expect(shortPrep.alerts.filter((a) => a.kind === 'prep_countdown').map((a) => a.pitch)).toEqual(
      [0.94, 1.02],
    );

    // 4. Paused state suppresses syncBattlePacingAudio, and restartBattle / startWorld resets countdown & ult CD state
    shortPrep.alerts.length = 0;
    shortPrep.internal.paused = true;
    const syncPacing = shortPrep.internal.syncBattlePacingAudio as (v: SimWorldView) => void;
    syncPacing.call(shortPrep.harness.scene, {
      ...shortPrep.harness.world.getWorldView(),
      phase: 'prep',
      phaseRemainingTicks: SIM_TICK_RATE,
    });
    expect(shortPrep.alerts).toHaveLength(0);
    shortPrep.internal.paused = false;

    shortPrep.internal.lastPrepCountdownSec = 1;
    shortPrep.internal.prevPlayerUltCdTicks = 180;
    (shortPrep.internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (shortPrep.internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (shortPrep.internal.restartBattle as (keepSeed?: boolean) => void).call(
      shortPrep.harness.scene,
      true,
    );
    expect(shortPrep.internal.lastPrepCountdownSec).toBeNull();
    expect(shortPrep.internal.prevPlayerUltCdTicks).toBe(0);
  });

  it('triggers ult_ready once when unlocked living player R finishes cooldown and never misfires on Lv.1->6 unlock, companion R, death/respawn, or legacy mocks', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261273);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const alerts: Array<{ kind: AlertAudioCueKind; tick: number; pitch?: number }> = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind, tick = 0, pitch?: number) => {
        alerts.push({ kind, tick, pitch });
        return true;
      },
    };
    const stepOneTick = (): void => {
      internal.accumulator = 0;
      harness.updateFrame(17);
    };

    harness.world.enqueueCommand({ type: 'start_wave_early' });
    stepOneTick();
    expect(harness.world.getReadOnlyWorldView().phase).toBe('wave');

    const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
    const livePlayer = liveUnits.find(
      (u) => u.id === harness.world.getReadOnlyWorldView().playerHeroId,
    )!;
    const liveCompanion = liveUnits.find((u) => u.kind === 'hero' && u.id !== livePlayer.id)!;
    expect(livePlayer).toBeDefined();
    expect(liveCompanion).toBeDefined();

    // 1. Lv.1 -> Lv.6 first unlock of R (initial 0 CD) must NOT misfire ult_ready
    alerts.length = 0;
    expect(livePlayer.level).toBe(1);
    expect(livePlayer.skillRanks!.R).toBe(0);
    stepOneTick();
    stepOneTick();
    livePlayer.level = 6;
    livePlayer.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
    livePlayer.skillCooldownTicks!.R = 0;
    for (let i = 0; i < 4; i++) {
      stepOneTick();
    }
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    // 2. Living unlocked player R transitioning >0 -> 0 triggers ult_ready exactly once
    alerts.length = 0;
    livePlayer.skillCooldownTicks!.R = 4;
    stepOneTick(); // R -> 3
    stepOneTick(); // R -> 2
    stepOneTick(); // R -> 1
    expect(livePlayer.skillCooldownTicks!.R).toBe(1);
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    stepOneTick(); // R -> 0 => ult_ready!
    expect(livePlayer.skillCooldownTicks!.R).toBe(0);
    const ultAlerts = alerts.filter((a) => a.kind === 'ult_ready');
    expect(ultAlerts).toHaveLength(1);
    expect(ultAlerts[0].tick).toBe(harness.world.getReadOnlyWorldView().tick);

    for (let i = 0; i < 4; i++) {
      stepOneTick();
    }
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(1);

    // 3. Companion R cooldown expiring to 0 must NOT trigger player ult_ready
    alerts.length = 0;
    liveCompanion.level = 6;
    liveCompanion.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
    liveCompanion.mana = 0;
    liveCompanion.skillCooldownTicks!.R = 3;
    for (let i = 0; i < 5; i++) {
      stepOneTick();
    }
    expect(liveCompanion.skillCooldownTicks!.R).toBe(0);
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    // 4a. Player dies while R is on CD and R finishes during death: silent while dead & silent on respawn (no clash with hero_revived)
    alerts.length = 0;
    livePlayer.skillCooldownTicks!.R = 3;
    stepOneTick(); // alive: R -> 2
    expect(livePlayer.skillCooldownTicks!.R).toBe(2);

    livePlayer.alive = false;
    livePlayer.hp = 0;
    livePlayer.respawnTicks = 5;

    stepOneTick(); // dead: R -> 1, respawnTicks -> 4
    stepOneTick(); // dead: R -> 0, respawnTicks -> 3
    stepOneTick(); // dead: R = 0, respawnTicks -> 2
    expect(livePlayer.alive).toBe(false);
    expect(livePlayer.skillCooldownTicks!.R).toBe(0);
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    stepOneTick(); // dead: respawnTicks -> 1
    stepOneTick(); // respawns alive with R=0 -> hero_revived plays, ult_ready stays silent
    expect(livePlayer.alive).toBe(true);
    expect(alerts.some((a) => a.kind === 'hero_revived')).toBe(true);
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    // 4b. Player dies with longer R CD still remaining after respawn: silent while dead/respawn, then rings once when R finishes alive
    alerts.length = 0;
    livePlayer.skillCooldownTicks!.R = 7;
    stepOneTick(); // alive: R -> 6
    livePlayer.alive = false;
    livePlayer.hp = 0;
    livePlayer.respawnTicks = 3;

    stepOneTick(); // dead: R -> 5, respawnTicks -> 2
    stepOneTick(); // dead: R -> 4, respawnTicks -> 1
    stepOneTick(); // respawn: R -> 3, alive = true
    expect(livePlayer.alive).toBe(true);
    expect(livePlayer.skillCooldownTicks!.R).toBe(3);
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    stepOneTick(); // alive: R -> 2
    stepOneTick(); // alive: R -> 1
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);
    stepOneTick(); // alive: R -> 0 => ult_ready fires once
    expect(livePlayer.skillCooldownTicks!.R).toBe(0);
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(1);

    // 5. Voice-cap dispatch order: processEvents runs strictly before syncBattlePacingAudio on the same stepped tick
    const dispatchOrder: string[] = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: (events: readonly { type: string }[]) => {
        if (events.length > 0) {
          dispatchOrder.push('processEvents');
        }
      },
      triggerAlertCue: (kind: AlertAudioCueKind, tick = 0, pitch?: number) => {
        alerts.push({ kind, tick, pitch });
        dispatchOrder.push(`alert:${kind}`);
        return true;
      },
    };
    livePlayer.mana = livePlayer.maxMana;
    livePlayer.skillCooldownTicks!.Q = 0;
    livePlayer.skillCooldownTicks!.R = 2;
    stepOneTick(); // alive: R -> 1
    dispatchOrder.length = 0;
    harness.world.enqueueCommand({
      type: 'cast_skill',
      heroId: livePlayer.id,
      slot: 'Q',
      targetPos: { x: livePlayer.pos.x, y: livePlayer.pos.y - 160 },
    });
    stepOneTick(); // Q emits skill_cast event AND R decrements 1 -> 0 on the same tick
    const procIdx = dispatchOrder.indexOf('processEvents');
    const ultIdx = dispatchOrder.indexOf('alert:ult_ready');
    expect(procIdx).toBeGreaterThanOrEqual(0);
    expect(ultIdx).toBeGreaterThan(procIdx);

    // 6. Omitted skillRanks fallback honors activeSkillAimMeta.R.unlockLevel (Lv.5 locked -> Lv.6 unlock 0CD silent -> Lv.6 >0->0 rings once)
    alerts.length = 0;
    internal.prevPlayerUltCdTicks = 0;
    const syncPacing = internal.syncBattlePacingAudio as (v: SimWorldView) => void;
    const waveSnap = harness.world.getWorldView();
    const makeNoRanksView = (level: number, rCd: number): SimWorldView => ({
      ...waveSnap,
      phase: 'wave',
      units: waveSnap.units.map((u) => {
        if (u.id !== waveSnap.playerHeroId) {
          return u;
        }
        const copy: UnitState = {
          ...u,
          alive: true,
          level,
          skillCooldownTicks: { Q: 0, W: 0, E: 0, R: rCd },
        };
        delete copy.skillRanks;
        return copy;
      }),
    });
    syncPacing.call(harness.scene, makeNoRanksView(5, 5));
    expect(internal.prevPlayerUltCdTicks).toBe(0);
    syncPacing.call(harness.scene, makeNoRanksView(5, 0));
    syncPacing.call(harness.scene, makeNoRanksView(6, 0));
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);
    syncPacing.call(harness.scene, makeNoRanksView(6, 5));
    expect(internal.prevPlayerUltCdTicks).toBe(5);
    syncPacing.call(harness.scene, makeNoRanksView(6, 0));
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(1);

    // 7. Terminal phase (victory/defeat) suppresses ult_ready and resets tracker; legacy soundEngine mocks without triggerAlertCue never throw; cleanup resets & guards fields
    alerts.length = 0;
    const makeUltView = (phase: SimWorldView['phase'], rCd: number): SimWorldView => ({
      ...waveSnap,
      phase,
      units: waveSnap.units.map((u) =>
        u.id === waveSnap.playerHeroId
          ? {
              ...u,
              alive: true,
              level: 6,
              skillRanks: { Q: 2, W: 2, E: 1, R: 1 },
              skillCooldownTicks: { Q: 0, W: 0, E: 0, R: rCd },
            }
          : u,
      ),
    });
    syncPacing.call(harness.scene, makeUltView('wave', 10));
    expect(internal.prevPlayerUltCdTicks).toBe(10);
    syncPacing.call(harness.scene, makeUltView('victory', 0));
    expect(alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);
    expect(internal.prevPlayerUltCdTicks).toBe(0);

    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      dispose: () => {},
    };
    expect(() => {
      syncPacing.call(harness.scene, {
        ...waveSnap,
        phase: 'prep',
        phaseRemainingTicks: 2 * SIM_TICK_RATE,
      });
      syncPacing.call(harness.scene, makeUltView('wave', 5));
      syncPacing.call(harness.scene, makeUltView('wave', 0));
    }).not.toThrow();

    internal.lastPrepCountdownSec = 1;
    internal.prevPlayerUltCdTicks = 180;
    internal.input = { activePointer: { x: 0, y: 0 }, off: () => {} };
    internal.scale = { off: () => {} };
    internal.battlefieldRenderer = { reset: () => {}, render: () => {}, destroy: () => {} };
    internal.hud = { ...(internal.hud as Record<string, unknown>), destroy: () => {} };
    internal.prepCamp = { ...(internal.prepCamp as Record<string, unknown>), destroy: () => {} };
    (internal.cleanup as () => void).call(harness.scene);
    expect(internal.lastPrepCountdownSec).toBeNull();
    expect(internal.prevPlayerUltCdTicks).toBe(0);

    // Post-cleanup calls to syncBattlePacingAudio remain strict no-ops
    const postCleanupAlerts: AlertAudioCueKind[] = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind) => {
        postCleanupAlerts.push(kind);
        return true;
      },
    };
    syncPacing.call(harness.scene, {
      ...waveSnap,
      phase: 'prep',
      phaseRemainingTicks: 2 * SIM_TICK_RATE,
    });
    syncPacing.call(harness.scene, makeUltView('wave', 10));
    expect(postCleanupAlerts).toHaveLength(0);
    expect(internal.lastPrepCountdownSec).toBeNull();
    expect(internal.prevPlayerUltCdTicks).toBe(0);
  });

  it('drives 4s -> 3-2-1 prep_countdown and Lv.1 temp_vanguard R ready audio cleanly in m0_single_lane mode', () => {
    const m0World = new SimWorld({
      seed: 20261276,
      mode: 'm0_single_lane',
      heroIds: ['temp_vanguard'],
    });
    const m0Scene = new BattleScene();
    const m0Internal = m0Scene as unknown as Record<string, unknown>;
    const m0Alerts: Array<{ kind: AlertAudioCueKind; tick: number; pitch?: number }> = [];
    m0Internal.currentMode = 'm0_single_lane';
    m0Internal.world = m0World;
    m0Internal.heroSystem = null;
    m0Internal.latestView = m0World.getReadOnlyWorldView();
    m0Internal.cleanedUp = false;
    m0Internal.accumulator = 0;
    m0Internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind, tick = 0, pitch?: number) => {
        m0Alerts.push({ kind, tick, pitch });
        return true;
      },
    };
    m0Internal.hud = {
      setHeroSkills: () => {},
      setRunModeBadge: () => {},
      setMatchCounters: () => {},
      setSettlementSummary: () => {},
      reset: () => {},
      update: () => {},
    };
    m0Internal.prepCamp = {
      isOpen: () => false,
      setOpen: () => {},
      reset: () => {},
      update: () => {},
    };
    m0Internal.battlefieldRenderer = {
      reset: () => {},
      render: () => {},
    };
    m0Internal.cameras = {
      main: {
        scrollX: 0,
        scrollY: 0,
        width: 1280,
        height: 720,
        zoom: 1,
        centerOn: () => {},
        getWorldPoint: (_px: number, _py: number, out: Vec2) => out,
      },
    };
    m0Internal.input = { activePointer: { x: 0, y: 0 } };
    (m0Internal.syncHeroSkillMetadata as (heroId: HeroId) => void).call(m0Scene, 'temp_vanguard');

    const stepM0Tick = (): void => {
      m0Internal.accumulator = 0;
      m0Scene.update(0, 17);
    };

    // Full 4s M0 prep (240 ticks) rings 3 -> 2 -> 1 ascending pitches and transitions cleanly to wave
    for (let i = 0; i < 4 * SIM_TICK_RATE; i++) {
      stepM0Tick();
    }
    expect(m0World.getReadOnlyWorldView().phase).toBe('wave');
    expect(m0Alerts.filter((a) => a.kind === 'prep_countdown').map((a) => a.pitch)).toEqual([
      0.94,
      1.02,
      1.14,
    ]);
    expect(m0Alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    // Real temp_vanguard Lv.1 R cast sets CD > 0 and emits ult_ready once upon reaching 0
    m0Alerts.length = 0;
    const liveM0Units = (m0World as unknown as { units: UnitState[] }).units;
    const liveM0Hero = liveM0Units.find(
      (u) => u.id === m0World.getReadOnlyWorldView().playerHeroId,
    )!;
    m0World.enqueueCommand({
      type: 'cast_skill',
      heroId: liveM0Hero.id,
      slot: 'R',
      targetPos: { x: liveM0Hero.pos.x, y: liveM0Hero.pos.y - 180 },
    });
    stepM0Tick();
    expect(liveM0Hero.skillCooldownTicks!.R).toBeGreaterThan(0);
    expect(m0Internal.prevPlayerUltCdTicks).toBe(liveM0Hero.skillCooldownTicks!.R);
    expect(m0Alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);

    liveM0Hero.skillCooldownTicks!.R = 2;
    stepM0Tick(); // R -> 1
    expect(m0Alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(0);
    stepM0Tick(); // R -> 0 => ult_ready once
    expect(liveM0Hero.skillCooldownTicks!.R).toBe(0);
    expect(m0Alerts.filter((a) => a.kind === 'ult_ready')).toHaveLength(1);
  });

  it('syncs W6 DoctrineChooserOverlay live prep countdown and active build-path anchor, auto-closes on wave start, and reopens with wave timing', () => {
    class MiniClassList {
      private readonly tokens = new Set<string>();
      sync(raw: string): void {
        this.tokens.clear();
        for (const token of raw.split(/\s+/)) {
          if (token) this.tokens.add(token);
        }
      }
      toggle(token: string, force?: boolean): boolean {
        if (force !== undefined) {
          if (force) this.tokens.add(token);
          else this.tokens.delete(token);
          return force;
        }
        if (this.tokens.has(token)) {
          this.tokens.delete(token);
          return false;
        }
        this.tokens.add(token);
        return true;
      }
      contains(token: string): boolean {
        return this.tokens.has(token);
      }
    }

    class MiniElement {
      tagName: string;
      id = '';
      type = '';
      title = '';
      parentNode: MiniElement | null = null;
      readonly children: MiniElement[] = [];
      readonly dataset: Record<string, string> = {};
      readonly styleProps: Record<string, string> = {};
      readonly style = {
        setProperty: (k: string, v: string): void => {
          this.styleProps[k] = v;
        },
      };
      readonly classList = new MiniClassList();
      readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
      private _className = '';
      private _textContent = '';

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      get className(): string {
        return this._className;
      }
      set className(val: string) {
        this._className = val;
        this.classList.sync(val);
      }
      get textContent(): string {
        return this._textContent;
      }
      set textContent(val: string) {
        this._textContent = val;
        if (val === '') {
          for (const c of this.children) c.parentNode = null;
          this.children.length = 0;
        }
      }
      append(...nodes: Array<MiniElement | string>): void {
        for (const n of nodes) {
          if (typeof n !== 'string') {
            n.parentNode = this;
            this.children.push(n);
          }
        }
      }
      remove(): void {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      setAttribute(): void {}
      addEventListener(type: string, handler: (ev: unknown) => void): void {
        let bucket = this.listeners.get(type);
        if (!bucket) {
          bucket = new Set();
          this.listeners.set(type, bucket);
        }
        bucket.add(handler);
      }
      removeEventListener(type: string, handler: (ev: unknown) => void): void {
        this.listeners.get(type)?.delete(handler);
      }
      blur(): void {}
      findFirst(predicate: (el: MiniElement) => boolean): MiniElement | null {
        if (predicate(this)) return this;
        for (const c of this.children) {
          const hit = c.findFirst(predicate);
          if (hit) return hit;
        }
        return null;
      }
      findAll(predicate: (el: MiniElement) => boolean, acc: MiniElement[] = []): MiniElement[] {
        if (predicate(this)) acc.push(this);
        for (const c of this.children) c.findAll(predicate, acc);
        return acc;
      }
    }

    const head = new MiniElement('head');
    const body = new MiniElement('body');
    const origDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      head,
      body,
      createElement: (tag: string) => new MiniElement(tag),
      getElementById: (id: string) =>
        head.findFirst((el) => el.id === id) ?? body.findFirst((el) => el.id === id),
    };

    let overlay: DoctrineChooserOverlay | null = null;
    try {
      const wwPaths = getHeroBuildPaths('wayweaver');
      const wwName = HERO_MAP.wayweaver.name;
      const routeADoc = wwPaths[0].synergyDoctrines![0];
      const routeBDoc = wwPaths[1].synergyDoctrines![0];
      const thirdDoc = (
        [
          'rapid_turrets',
          'quartermaster_rebate',
          'bounty_warrant',
          'fortify_craft',
          'beacon_resonance',
        ] as const
      ).find((d) => d !== routeADoc && d !== routeBDoc)!;

      const harness = createSceneHarness(['wayweaver', 'ironwall', 'starspark'], 20261280);
      const internal = harness.scene as unknown as Record<string, unknown>;
      const worldInternal = harness.world as unknown as Record<string, unknown>;

      let campSelectedBuildPathId: string | null = null;
      internal.selectedSquad = {
        mainHeroId: 'wayweaver',
        companionHeroIds: ['ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
        mainBuildPathId: wwPaths[1].id,
      };
      internal.prepCamp = {
        ...(internal.prepCamp as Record<string, unknown>),
        getSelectedBuildPathId: () => campSelectedBuildPathId,
      };

      overlay = new DoctrineChooserOverlay({
        onSelectDoctrine: (doctrineId) => {
          (internal.requestSelectDoctrine as (id: BattlefieldDoctrineId) => void).call(
            harness.scene,
            doctrineId,
          );
        },
      });
      internal.doctrineChooser = overlay;

      // Put SimWorld into W6 prep with 6s + 1 tick remaining and a pending 3-option doctrine offer
      worldInternal.wave = 6;
      worldInternal.phase = 'prep';
      worldInternal.phaseRemainingTicks = 6 * SIM_TICK_RATE + 1;
      worldInternal.pendingDoctrineOffer = {
        wave: 6,
        options: [routeADoc, routeBDoc, thirdDoc] as BattlefieldDoctrineId[],
      };
      internal.latestView = harness.world.getReadOnlyWorldView();

      const stepOneTick = (): void => {
        internal.accumulator = 0;
        harness.updateFrame(17);
      };

      // 1. Frame at exact 6s: auto-opens W6 chooser, shows '备战 6s' (non-urgent) & active Route B anchor
      stepOneTick();
      expect(harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(6 * SIM_TICK_RATE);
      expect(overlay.isOpen()).toBe(true);

      const timingPill = body.findFirst((el) => el.dataset.testid === 'doctrine-timing-pill')!;
      const buildAnchor = body.findFirst((el) => el.dataset.testid === 'doctrine-build-anchor')!;
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      expect(timingPill.textContent).toBe('备战 6s');
      expect(timingPill.classList.contains('is-urgent')).toBe(false);
      expect(timingPill.classList.contains('is-wave')).toBe(false);
      expect(buildAnchor.classList.contains('is-hidden')).toBe(false);
      expect(buildAnchor.textContent).toBe(`当前流派：${wwName} · ${wwPaths[1].name}`);
      expect(buildAnchor.dataset.buildPathId).toBe(wwPaths[1].id);
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-1')!.dataset.synergyMatch,
      ).toBe('active');

      const cardsAt6s = body.findAll((el) =>
        (el.dataset.testid ?? '').startsWith('doctrine-option-'),
      );
      expect(cardsAt6s).toHaveLength(3);

      // 2. Step 60 ticks into 5s (300 ticks): pill flips to '备战 5s' with .is-urgent without rebuilding cards
      for (let i = 0; i < SIM_TICK_RATE; i++) {
        stepOneTick();
      }
      expect(harness.world.getReadOnlyWorldView().phaseRemainingTicks).toBe(5 * SIM_TICK_RATE);
      expect(timingPill.textContent).toBe('备战 5s');
      expect(timingPill.classList.contains('is-urgent')).toBe(true);
      expect(timingPill.classList.contains('is-wave')).toBe(false);
      const cardsAt5s = body.findAll((el) =>
        (el.dataset.testid ?? '').startsWith('doctrine-option-'),
      );
      for (let i = 0; i < 3; i++) {
        expect(cardsAt5s[i]).toBe(cardsAt6s[i]);
      }

      // 3. Countdown finishes -> enters Wave 6: BattleScene auto-closes chooser & switches pill to wave wording
      for (let i = 0; i < 5 * SIM_TICK_RATE - 1; i++) {
        stepOneTick();
      }
      expect(harness.world.getReadOnlyWorldView().phase).toBe('prep');
      expect(timingPill.textContent).toBe('备战 1s');
      expect(timingPill.classList.contains('is-urgent')).toBe(true);
      expect(overlay.isOpen()).toBe(true);

      stepOneTick();
      expect(harness.world.getReadOnlyWorldView().phase).toBe('wave');
      expect(overlay.isOpen()).toBe(false);
      expect(overlay.hasPendingOffer()).toBe(true);
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      expect(timingPill.classList.contains('is-urgent')).toBe(false);
      expect(timingPill.classList.contains('is-wave')).toBe(true);
      expect(timingPill.textContent).toBe('夜潮激战中 · 选完即生效');

      // 4. Reopening via openDoctrineChooser mid-wave reflects switched Camp build path & wave timing pill
      campSelectedBuildPathId = wwPaths[0].id;
      (internal.openDoctrineChooser as () => void).call(harness.scene);
      expect(overlay.isOpen()).toBe(true);
      expect(timingPill.classList.contains('is-wave')).toBe(true);
      expect(timingPill.textContent).toBe('夜潮激战中 · 选完即生效');
      expect(buildAnchor.textContent).toBe(`当前流派：${wwName} · ${wwPaths[0].name}`);
      expect(buildAnchor.dataset.buildPathId).toBe(wwPaths[0].id);
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-0')!.dataset.synergyMatch,
      ).toBe('active');

      // 5. Picking option 0 mid-wave applies doctrine immediately and hides timing pill & build anchor
      expect(overlay.selectByIndex(0)).toBe(true);
      expect(overlay.isOpen()).toBe(false);
      stepOneTick();
      expect(harness.world.getReadOnlyWorldView().doctrines?.active).toContain(routeADoc);
      expect(overlay.hasPendingOffer()).toBe(false);
      expect(timingPill.classList.contains('is-hidden')).toBe(true);
      expect(buildAnchor.classList.contains('is-hidden')).toBe(true);
    } finally {
      overlay?.destroy();
      if (origDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = origDocument;
      }
    }
  });

  it('[Render-Audit #3] reuses zero-alloc read-only altar view and camera viewport scratch across 60Hz BattleScene frames while keeping getAltarView() isolated', () => {
    const harness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      20261297,
      undefined,
      'twin_altar',
    );
    const internal = harness.scene as unknown as Record<string, unknown>;
    const observedAltars: unknown[] = [];
    const observedViewports: unknown[] = [];

    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      setAltarView: (altar: unknown) => {
        observedAltars.push(altar);
      },
      update: (_view: unknown, _events: unknown, viewport: unknown) => {
        observedViewports.push(viewport);
      },
    };
    const altarSnapshotSpy = vi.spyOn(harness.world, 'getAltarView');

    harness.updateFrame(17);
    harness.updateFrame(17);

    // 1. Hot 60Hz update uses zero-alloc read-only altar view (0 calls to snapshot getAltarView, identical reference)
    expect(altarSnapshotSpy).toHaveBeenCalledTimes(0);
    expect(observedAltars).toHaveLength(2);
    expect(observedAltars[0]).not.toBeNull();
    expect(observedAltars[1]).toBe(observedAltars[0]);

    // 2. getCameraViewportRect reuses scratch object reference across consecutive frames
    //    and updates coordinates immediately when camera scroll changes
    expect(observedViewports).toHaveLength(2);
    expect(observedViewports[0]).not.toBeNull();
    expect(observedViewports[1]).toBe(observedViewports[0]);
    const camMain = (
      internal.cameras as { main: { scrollX: number; scrollY: number } }
    ).main;
    const prevViewportX = (observedViewports[1] as { x: number }).x;
    camMain.scrollX = 240;
    harness.updateFrame(17);
    expect(observedViewports).toHaveLength(3);
    expect(observedViewports[2]).toBe(observedViewports[0]);
    expect((observedViewports[2] as { x: number }).x).toBeCloseTo(prevViewportX + 240, 4);

    // 3. Explicit snapshot getAltarView() still returns an isolated copy distinct from the live read-only view
    const snapA = harness.world.getAltarView();
    const snapB = harness.world.getAltarView();
    expect(snapA).not.toBe(snapB);
    expect(snapA).not.toBe(observedAltars[0]);
    expect(snapA).toEqual(observedAltars[0]);

    // 4. three_lane map returns null from getReadOnlyAltarView() without falling back to snapshot getAltarView()
    const threeLaneHarness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      20261298,
      undefined,
      'three_lane',
    );
    const threeLaneAltarSnapshotSpy = vi.spyOn(threeLaneHarness.world, 'getAltarView');
    expect(threeLaneHarness.world.getReadOnlyAltarView()).toBeNull();
    threeLaneHarness.updateFrame(17);
    expect(threeLaneAltarSnapshotSpy).toHaveBeenCalledTimes(0);
    expect(threeLaneHarness.world.getAltarView()).toBeNull();
  });

  it('triggers tower_critical once with >30%->=30% / >40% hysteresis, dedups simultaneous multi-tower drops, clears on prep/terminal/restart/cleanup, and tolerates legacy mocks', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261299);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const alerts: Array<{ kind: AlertAudioCueKind; tick: number }> = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind, tick = 0) => {
        alerts.push({ kind, tick });
        return true;
      },
    };
    const stepOneTick = (): void => {
      internal.accumulator = 0;
      harness.updateFrame(17);
    };
    const criticalAlerts = () => alerts.filter((a) => a.kind === 'tower_critical');
    const alertedIds = internal.criticalAlertedTowerIds as Set<number>;

    harness.world.enqueueCommand({ type: 'start_wave_early' });
    stepOneTick();
    expect(harness.world.getReadOnlyWorldView().phase).toBe('wave');

    const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
    const allyTowers = liveUnits.filter(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.alive && u.maxHp > 0,
    );
    expect(allyTowers.length).toBeGreaterThanOrEqual(2);
    const towerA = allyTowers[0];
    const towerB = allyTowers[1];

    // 1. Above 30% (35% HP) must NOT trigger tower_critical
    alerts.length = 0;
    towerA.hp = Math.ceil(towerA.maxHp * 0.35);
    stepOneTick();
    expect(criticalAlerts()).toHaveLength(0);
    expect(alertedIds.has(towerA.id)).toBe(false);

    // 2. Crossing into <= 30% triggers tower_critical exactly once
    towerA.hp = Math.floor(towerA.maxHp * 0.3);
    stepOneTick();
    expect(criticalAlerts()).toHaveLength(1);
    expect(criticalAlerts()[0].tick).toBe(harness.world.getReadOnlyWorldView().tick);
    expect(alertedIds.has(towerA.id)).toBe(true);

    // 3. Remaining critical (22%) or healing inside hysteresis band (<= 40%) and dropping again must NOT re-trigger
    towerA.hp = Math.floor(towerA.maxHp * 0.22);
    stepOneTick();
    towerA.hp = Math.floor(towerA.maxHp * 0.4);
    stepOneTick();
    expect(alertedIds.has(towerA.id)).toBe(true);
    towerA.hp = Math.floor(towerA.maxHp * 0.25);
    stepOneTick();
    expect(criticalAlerts()).toHaveLength(1);

    // 4. Repairing strictly above 40% clears hysteresis; dropping back <= 30% re-triggers once
    towerA.hp = Math.ceil(towerA.maxHp * 0.45);
    stepOneTick();
    expect(alertedIds.has(towerA.id)).toBe(false);
    expect(criticalAlerts()).toHaveLength(1);

    towerA.hp = Math.floor(towerA.maxHp * 0.28);
    stepOneTick();
    expect(criticalAlerts()).toHaveLength(2);
    expect(alertedIds.has(towerA.id)).toBe(true);

    // 5. Two towers dropping <= 30% on the exact same tick fire only ONE tower_critical cue and track both IDs
    alerts.length = 0;
    towerA.hp = towerA.maxHp;
    towerB.hp = towerB.maxHp;
    stepOneTick();
    expect(alertedIds.size).toBe(0);

    towerA.hp = Math.floor(towerA.maxHp * 0.25);
    towerB.hp = Math.floor(towerB.maxHp * 0.2);
    stepOneTick();
    expect(criticalAlerts()).toHaveLength(1);
    expect(alertedIds.has(towerA.id)).toBe(true);
    expect(alertedIds.has(towerB.id)).toBe(true);

    stepOneTick();
    expect(criticalAlerts()).toHaveLength(1);

    // 6. Tower death removes its ID from criticalAlertedTowerIds without misfiring
    towerB.alive = false;
    towerB.hp = 0;
    stepOneTick();
    expect(alertedIds.has(towerB.id)).toBe(false);
    expect(alertedIds.has(towerA.id)).toBe(true);
    expect(criticalAlerts()).toHaveLength(1);

    // 7. Prep preserves hysteresis for unrepaired critical towers (no Wave N+1 false alarm),
    //    re-arms when repaired >40% in prep, while terminal phases (victory/defeat) clear tracking
    const syncPacing = internal.syncBattlePacingAudio as (
      v: SimWorldView,
      altarView?: null,
    ) => void;
    const waveSnap = harness.world.getWorldView();
    const makeTowerPhaseView = (phase: SimWorldView['phase'], hpRatio: number): SimWorldView => ({
      ...waveSnap,
      phase,
      units: waveSnap.units.map((u) =>
        u.id === towerA.id ? { ...u, alive: true, hp: Math.floor(u.maxHp * hpRatio) } : u,
      ),
    });

    alerts.length = 0;
    // Unrepaired tower entering prep stays tracked silently and does NOT false-alarm at Wave N+1 start
    syncPacing.call(harness.scene, makeTowerPhaseView('prep', 0.2));
    expect(alertedIds.has(towerA.id)).toBe(true);
    expect(criticalAlerts()).toHaveLength(0);

    syncPacing.call(harness.scene, makeTowerPhaseView('wave', 0.2));
    expect(alertedIds.has(towerA.id)).toBe(true);
    expect(criticalAlerts()).toHaveLength(0);

    // Repairing >40% during prep removes tracking so a later <=30% drop in wave re-triggers once
    syncPacing.call(harness.scene, makeTowerPhaseView('prep', 0.5));
    expect(alertedIds.has(towerA.id)).toBe(false);
    expect(criticalAlerts()).toHaveLength(0);

    syncPacing.call(harness.scene, makeTowerPhaseView('wave', 0.2));
    expect(alertedIds.has(towerA.id)).toBe(true);
    expect(criticalAlerts()).toHaveLength(1);

    // Terminal phases clear criticalAlertedTowerIds and suppress cues
    syncPacing.call(harness.scene, makeTowerPhaseView('victory', 0.2));
    expect(alertedIds.size).toBe(0);
    expect(criticalAlerts()).toHaveLength(1);

    syncPacing.call(harness.scene, makeTowerPhaseView('wave', 0.2));
    expect(alertedIds.has(towerA.id)).toBe(true);
    expect(criticalAlerts()).toHaveLength(2);

    syncPacing.call(harness.scene, makeTowerPhaseView('defeat', 0.2));
    expect(alertedIds.size).toBe(0);
    expect(criticalAlerts()).toHaveLength(2);

    // 8. Legacy soundEngine mocks without triggerAlertCue never throw
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      dispose: () => {},
    };
    expect(() => {
      syncPacing.call(harness.scene, makeTowerPhaseView('wave', 0.2));
    }).not.toThrow();
    expect(alertedIds.has(towerA.id)).toBe(true);

    // 9. restartBattle clears criticalAlertedTowerIds cleanly
    (internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (internal.restartBattle as (keepSeed?: boolean) => void).call(harness.scene, true);
    expect(alertedIds.size).toBe(0);

    // 10. cleanup clears criticalAlertedTowerIds and blocks post-cleanup calls
    alertedIds.add(towerA.id);
    internal.input = { activePointer: { x: 0, y: 0 }, off: () => {} };
    internal.scale = { off: () => {} };
    internal.battlefieldRenderer = { reset: () => {}, render: () => {}, destroy: () => {} };
    internal.hud = { ...(internal.hud as Record<string, unknown>), destroy: () => {} };
    internal.prepCamp = { ...(internal.prepCamp as Record<string, unknown>), destroy: () => {} };
    (internal.cleanup as () => void).call(harness.scene);
    expect(alertedIds.size).toBe(0);

    const postCleanupAlerts: AlertAudioCueKind[] = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind) => {
        postCleanupAlerts.push(kind);
        return true;
      },
    };
    syncPacing.call(harness.scene, makeTowerPhaseView('wave', 0.15));
    expect(postCleanupAlerts).toHaveLength(0);
    expect(alertedIds.size).toBe(0);
  });

  it('triggers altar_contested on !contested -> contested edge in twin_altar wave 2+, prevents spam, re-triggers after break, enforces priority order, and resets on restart/cleanup', () => {
    const harness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      20261300,
      undefined,
      'twin_altar',
    );
    const internal = harness.scene as unknown as Record<string, unknown>;
    internal.currentMapId = 'twin_altar';
    const worldInternal = harness.world as unknown as Record<string, unknown>;
    const alerts: Array<{ kind: AlertAudioCueKind; tick: number }> = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind, tick = 0) => {
        alerts.push({ kind, tick });
        return true;
      },
    };
    const altarSnapshotSpy = vi.spyOn(harness.world, 'getAltarView');
    const stepOneTick = (): void => {
      internal.accumulator = 0;
      harness.updateFrame(17);
    };
    const altarAlerts = () => alerts.filter((a) => a.kind === 'altar_contested');

    // Enter Wave 2 so the central Astral Altar is active
    worldInternal.wave = 2;
    harness.world.enqueueCommand({ type: 'start_wave_early' });
    let enemyMinion: UnitState | undefined;
    for (let i = 0; i < 30 && !enemyMinion; i++) {
      stepOneTick();
      const units = (harness.world as unknown as { units: UnitState[] }).units;
      enemyMinion = units.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
    }
    expect(harness.world.getReadOnlyWorldView().phase).toBe('wave');
    expect(harness.world.getReadOnlyAltarView()?.active).toBe(true);
    expect(enemyMinion).toBeDefined();

    const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
    const livePlayer = liveUnits.find(
      (u) => u.id === harness.world.getReadOnlyWorldView().playerHeroId,
    )!;
    livePlayer.attackDamage = 0;
    livePlayer.pos.x = TWIN_ALTAR_SPEC.pos.x;
    livePlayer.pos.y = TWIN_ALTAR_SPEC.pos.y;
    enemyMinion!.moveSpeed = 0;
    enemyMinion!.attackDamage = 0;
    enemyMinion!.hp = 5000;
    enemyMinion!.maxHp = 5000;

    // 1. Only ally hero inside altar (!contested): zero altar_contested cues
    alerts.length = 0;
    enemyMinion!.pos.x = 180;
    enemyMinion!.pos.y = 220;
    stepOneTick();
    expect(harness.world.getReadOnlyAltarView()?.contested).toBe(false);
    expect(internal.prevAltarContested).toBe(false);
    expect(altarAlerts()).toHaveLength(0);

    // 2. Enemy steps into altar (!contested -> contested): triggers altar_contested exactly ONCE
    enemyMinion!.pos.x = TWIN_ALTAR_SPEC.pos.x + 12;
    enemyMinion!.pos.y = TWIN_ALTAR_SPEC.pos.y;
    stepOneTick();
    expect(harness.world.getReadOnlyAltarView()?.contested).toBe(true);
    expect(internal.prevAltarContested).toBe(true);
    expect(altarAlerts()).toHaveLength(1);
    expect(altarAlerts()[0].tick).toBe(harness.world.getReadOnlyWorldView().tick);

    // 3. Sustained contested deadlock over consecutive ticks must NOT spam
    for (let i = 0; i < 6; i++) {
      stepOneTick();
    }
    expect(harness.world.getReadOnlyAltarView()?.contested).toBe(true);
    expect(altarAlerts()).toHaveLength(1);

    // 4. Deadlock breaks (enemy leaves altar) -> resets tracker; re-entering re-triggers once
    enemyMinion!.pos.x = 180;
    enemyMinion!.pos.y = 220;
    stepOneTick();
    expect(harness.world.getReadOnlyAltarView()?.contested).toBe(false);
    expect(internal.prevAltarContested).toBe(false);
    expect(altarAlerts()).toHaveLength(1);

    enemyMinion!.pos.x = TWIN_ALTAR_SPEC.pos.x + 12;
    enemyMinion!.pos.y = TWIN_ALTAR_SPEC.pos.y;
    stepOneTick();
    expect(harness.world.getReadOnlyAltarView()?.contested).toBe(true);
    expect(altarAlerts()).toHaveLength(2);

    // Hot 60Hz loop must never allocate via snapshot getAltarView()
    expect(altarSnapshotSpy).toHaveBeenCalledTimes(0);

    // 5. Non-neutral owner, inactive altar, or non-wave phase suppresses cue & resets prevAltarContested;
    //    single-arg syncBattlePacingAudio(view) remains backwards-compatible and dispatches in priority order
    const syncPacing = internal.syncBattlePacingAudio as (
      v: SimWorldView,
      altarView?: {
        pos: Vec2;
        radius: number;
        active: boolean;
        control: number;
        owner: 'neutral' | 'ally' | 'enemy';
        contested: boolean;
      } | null,
    ) => void;
    const waveSnap = harness.world.getWorldView();
    const baseAltar = {
      pos: { ...TWIN_ALTAR_SPEC.pos },
      radius: TWIN_ALTAR_SPEC.radius,
      active: true,
      control: 0,
      owner: 'neutral' as const,
      contested: true,
    };

    alerts.length = 0;
    syncPacing.call(harness.scene, waveSnap, { ...baseAltar, owner: 'ally' });
    expect(internal.prevAltarContested).toBe(false);
    expect(altarAlerts()).toHaveLength(0);

    syncPacing.call(harness.scene, waveSnap, { ...baseAltar, active: false });
    expect(internal.prevAltarContested).toBe(false);
    expect(altarAlerts()).toHaveLength(0);

    // Single-arg call using view.altar triggers tower_critical (84) -> ult_ready (78) -> altar_contested (76)
    alerts.length = 0;
    (internal.criticalAlertedTowerIds as Set<number>).clear();
    internal.prevAltarContested = false;
    internal.prevPlayerUltCdTicks = 1;
    const firstTowerId = waveSnap.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.alive,
    )!.id;
    const combinedView: SimWorldView = {
      ...waveSnap,
      phase: 'wave',
      altar: baseAltar,
      units: waveSnap.units.map((u) => {
        if (u.id === firstTowerId) {
          return { ...u, alive: true, hp: Math.floor(u.maxHp * 0.25) };
        }
        if (u.id === waveSnap.playerHeroId) {
          return {
            ...u,
            alive: true,
            level: 6,
            skillRanks: { Q: 2, W: 2, E: 1, R: 1 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
          };
        }
        return u;
      }),
    };
    syncPacing.call(harness.scene, combinedView);
    expect(alerts.map((a) => a.kind)).toEqual(['tower_critical', 'ult_ready', 'altar_contested']);

    // Prep phase clears prevAltarContested without firing
    alerts.length = 0;
    syncPacing.call(harness.scene, { ...combinedView, phase: 'prep' }, baseAltar);
    expect(internal.prevAltarContested).toBe(false);
    expect(altarAlerts()).toHaveLength(0);

    // 6. restartBattle & cleanup reset prevAltarContested, and legacy mocks without triggerAlertCue never throw
    internal.prevAltarContested = true;
    (internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (internal.restartBattle as (keepSeed?: boolean) => void).call(harness.scene, true);
    expect(internal.prevAltarContested).toBe(false);

    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      dispose: () => {},
    };
    expect(() => {
      syncPacing.call(harness.scene, combinedView, baseAltar);
    }).not.toThrow();
    expect(internal.prevAltarContested).toBe(true);

    internal.input = { activePointer: { x: 0, y: 0 }, off: () => {} };
    internal.scale = { off: () => {} };
    internal.battlefieldRenderer = { reset: () => {}, render: () => {}, destroy: () => {} };
    internal.hud = { ...(internal.hud as Record<string, unknown>), destroy: () => {} };
    internal.prepCamp = { ...(internal.prepCamp as Record<string, unknown>), destroy: () => {} };
    (internal.cleanup as () => void).call(harness.scene);
    expect(internal.prevAltarContested).toBe(false);

    const postCleanupAlerts: AlertAudioCueKind[] = [];
    internal.soundEngine = {
      unlock: () => {},
      processEvents: () => {},
      triggerAlertCue: (kind: AlertAudioCueKind) => {
        postCleanupAlerts.push(kind);
        return true;
      },
    };
    syncPacing.call(harness.scene, combinedView, baseAltar);
    expect(postCleanupAlerts).toHaveLength(0);
    expect(internal.prevAltarContested).toBe(false);
  });

  it('[R12-P1] enforces rooted Nightswallow R melee-reach reject parity with nightswallow.ts (rejects 250px without preview/enqueue, allows melee reach)', () => {
    const harness = createSceneHarness(['nightswallow', 'ironwall', 'starspark'], 20261312);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const buildPreview = internal.buildAimPreview as () => unknown;
    const getRejectReason = internal.getSkillCastRejectReason as (
      hero: UnitState,
      slot: SkillSlot,
      aimMeta?: unknown,
      view?: SimWorldView,
      targetId?: number,
      targetPos?: Vec2,
    ) => SkillCastRejectReason | null;

    const rejected: Array<{ slot: SkillSlot; reason: SkillCastRejectReason }> = [];
    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      flashSkillCastRejected: (slot: SkillSlot, reason: SkillCastRejectReason) => {
        rejected.push({ slot, reason });
      },
    };

    // Enter Wave 1 and wait until at least 2 living enemy minions have spawned
    harness.world.enqueueCommand({ type: 'start_wave_early' });
    let liveEnemies: UnitState[] = [];
    for (let i = 0; i < 90 && liveEnemies.length < 2; i++) {
      harness.world.step();
      const allUnits = (harness.world as unknown as { units: UnitState[] }).units;
      liveEnemies = allUnits.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
    }
    expect(liveEnemies.length).toBeGreaterThanOrEqual(2);

    const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
    const liveHero = liveUnits.find(
      (u) => u.id === harness.world.getReadOnlyWorldView().playerHeroId,
    )!;
    expect(liveHero.heroId).toBe('nightswallow');

    // Keep test geometry deterministic: disable extra enemies & park companions far away
    const farEnemy = liveEnemies[0];
    const meleeEnemy = liveEnemies[1];
    for (let i = 0; i < liveUnits.length; i++) {
      const u = liveUnits[i];
      if (u.team === 'enemy' && u.id !== farEnemy.id && u.id !== meleeEnemy.id) {
        u.alive = false;
        u.hp = 0;
      } else if (u.kind === 'hero' && u.id !== liveHero.id) {
        u.pos.x = 200;
        u.pos.y = 1650;
        u.attackDamage = 0;
      }
    }

    // Level Nightswallow to Lv.6 with R unlocked, off CD, full mana, and rooted
    liveHero.level = 6;
    liveHero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
    liveHero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    liveHero.mana = liveHero.maxMana;
    liveHero.pos.x = 600;
    liveHero.pos.y = 900;
    liveHero.statuses = [
      {
        id: 'r12-root',
        kind: 'root',
        sourceId: 9999,
        remainingTicks: 180,
        magnitude: 1,
      },
    ];

    // Place farEnemy at 250px (> attackRange + radius, <= 380px) and keep meleeEnemy dead first
    farEnemy.pos.x = 600;
    farEnemy.pos.y = 650;
    farEnemy.moveSpeed = 0;
    farEnemy.attackDamage = 0;
    farEnemy.hp = 5000;
    farEnemy.maxHp = 5000;
    meleeEnemy.alive = false;
    meleeEnemy.hp = 0;

    const farDist = Math.hypot(farEnemy.pos.x - liveHero.pos.x, farEnemy.pos.y - liveHero.pos.y);
    expect(farDist).toBe(250);
    expect(farDist).toBeGreaterThan(liveHero.attackRange + farEnemy.radius);
    expect(farDist).toBeLessThanOrEqual(380);

    internal.latestView = harness.world.getReadOnlyWorldView();

    // 1. Keyboard R targeting 250px enemy while rooted -> flashes 'root', NO ground preview, NO enqueued cast_skill
    harness.setHasPointerMoved(true);
    harness.pointerWorld.x = farEnemy.pos.x;
    harness.pointerWorld.y = farEnemy.pos.y;
    internal.activeCastPreviewSlot = null;
    internal.activeCastPreviewTimer = 0;
    rejected.length = 0;
    harness.enqueuedCommands.length = 0;

    harness.castSkill('R', 'keyboard');
    expect(rejected).toEqual([{ slot: 'R', reason: 'root' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();
    expect(harness.enqueuedCommands).toHaveLength(0);

    // 2. Cursor outside 46px click-assist (so targetId is omitted) but inside 80px R pick radius,
    //    and HUD auto-target click BOTH reject with 'root' without flashing preview or enqueueing
    harness.pointerWorld.x = farEnemy.pos.x + 46 + farEnemy.radius + 10;
    harness.pointerWorld.y = farEnemy.pos.y;
    rejected.length = 0;
    harness.enqueuedCommands.length = 0;
    harness.castSkill('R', 'keyboard');
    expect(rejected).toEqual([{ slot: 'R', reason: 'root' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();
    expect(harness.enqueuedCommands).toHaveLength(0);

    rejected.length = 0;
    harness.enqueuedCommands.length = 0;
    harness.castSkill('R', 'hud');
    expect(rejected).toEqual([{ slot: 'R', reason: 'root' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();
    expect(harness.enqueuedCommands).toHaveLength(0);

    // Backward-compatible 2-arg call with no enemy in melee reach returns 'root'
    expect(getRejectReason.call(harness.scene, liveHero, 'R')).toBe('root');

    // 3. Revive meleeEnemy within melee reach (70px <= attackRange + radius) alongside the 250px farEnemy:
    //    - Targeting the 250px enemy STILL rejects with 'root' and skips enqueue
    //    - Direct 2-arg call now sees a living hostile within melee reach and returns null
    meleeEnemy.alive = true;
    meleeEnemy.hp = 5000;
    meleeEnemy.maxHp = 5000;
    meleeEnemy.moveSpeed = 0;
    meleeEnemy.attackDamage = 0;
    meleeEnemy.pos.x = 600;
    meleeEnemy.pos.y = 830;
    const meleeDist = Math.hypot(
      meleeEnemy.pos.x - liveHero.pos.x,
      meleeEnemy.pos.y - liveHero.pos.y,
    );
    expect(meleeDist).toBe(70);
    expect(meleeDist).toBeLessThanOrEqual(liveHero.attackRange + meleeEnemy.radius);

    harness.pointerWorld.x = farEnemy.pos.x;
    harness.pointerWorld.y = farEnemy.pos.y;
    rejected.length = 0;
    harness.enqueuedCommands.length = 0;
    harness.castSkill('R', 'keyboard');
    expect(rejected).toEqual([{ slot: 'R', reason: 'root' }]);
    expect(buildPreview.call(harness.scene)).toBeNull();
    expect(harness.enqueuedCommands).toHaveLength(0);
    expect(getRejectReason.call(harness.scene, liveHero, 'R')).toBeNull();

    // 4. Targeting the melee-reach enemy while rooted succeeds cleanly (no 'root' reject, enqueues & executes in-place in SimWorld)
    harness.pointerWorld.x = meleeEnemy.pos.x;
    harness.pointerWorld.y = meleeEnemy.pos.y;
    rejected.length = 0;
    harness.enqueuedCommands.length = 0;
    harness.castSkill('R', 'keyboard');
    expect(rejected).toEqual([]);
    expect(buildPreview.call(harness.scene)).not.toBeNull();
    const rCmd = harness.enqueuedCommands.find(
      (c): c is Extract<SimCommand, { type: 'cast_skill' }> =>
        c.type === 'cast_skill' && c.slot === 'R',
    );
    expect(rCmd).toBeDefined();
    expect(rCmd!.targetId).toBe(meleeEnemy.id);

    const meleeHpBefore = meleeEnemy.hp;
    const stepEvents = harness.world.step();
    expect(
      stepEvents.some(
        (ev) => ev.type === 'skill_cast' && ev.heroId === liveHero.id && ev.slot === 'R',
      ),
    ).toBe(true);
    expect(meleeEnemy.hp).toBeLessThan(meleeHpBefore - 100);
    // Rooted R executes in place without dashing behind the target
    expect(liveHero.pos.x).toBeCloseTo(600, 1);
    expect(liveHero.pos.y).toBeCloseTo(900, 1);
  });

  interface NightswallowRParityCase {
    readonly label: string;
    readonly mapId: 'three_lane' | 'twin_altar';
    readonly heroPos: Vec2;
    readonly targetOffset: Vec2;
    readonly targetRadius: number;
    readonly targetFacing?: number;
    readonly ccKind: 'root' | 'stun' | 'silence' | 'slow' | 'none';
    readonly castSource: 'keyboard' | 'hud';
    readonly cursorMode: 'on_target' | 'pick_ring_68px' | 'empty_ground_240px';
    readonly withMeleeDecoy?: boolean;
    readonly expectedReject: SkillCastRejectReason | null;
    readonly expectedSimCast: boolean;
    readonly expectedInPlace: boolean;
  }

  const NS_CANONICAL_RANGE = HERO_MAP.nightswallow.baseStats.attackRange; // 78
  const NIGHTSWALLOW_R_PARITY_CASES: readonly NightswallowRParityCase[] = [
    {
      label: 'three_lane mid · rooted · minion clearly inside melee reach (60px <= 78+12)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -60 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · exact melee boundary (attackRange + radius = 90px)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -(NS_CANONICAL_RANGE + 12) },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · 1px outside melee boundary (91px > 90px)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -(NS_CANONICAL_RANGE + 13) },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: 'root',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · diagonal stance exact 3-4-5 triangle inside reach (dx=54, dy=-72 -> 90px)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 54, y: -72 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · diagonal stance 1.9px over reach (dx=65, dy=-65 -> 91.92px > 90px)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 65, y: -65 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: 'root',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid wall tower plinth (600,1040) · rooted · large boss/beast radius=34 inside edge reach (108px <= 112px)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 1110 },
      targetOffset: { x: 0, y: -(NS_CANONICAL_RANGE + 30) },
      targetRadius: 34,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'three_lane west woodland crossing (398,830) · rooted · large radius=34 outside edge reach (114px > 112px)',
      mapId: 'three_lane',
      heroPos: { x: 398, y: 830 },
      targetOffset: { x: 0, y: -(NS_CANONICAL_RANGE + 36) },
      targetRadius: 34,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: 'root',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · cursor in 80px R pick ring (outside 46px click-assist) on melee target (82px <= 90px)',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -(NS_CANONICAL_RANGE + 4) },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'pick_ring_68px',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · cursor on empty ground 240px away while melee decoy stands 70px away',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -260 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'empty_ground_240px',
      withMeleeDecoy: true,
      expectedReject: 'root',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · target outside 380px R max range (420px) while melee decoy stands 70px away',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -420 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      withMeleeDecoy: true,
      expectedReject: 'root',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · rooted · HUD auto-target picks nearest melee enemy over farther target',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -260 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'hud',
      cursorMode: 'on_target',
      withMeleeDecoy: true,
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · hard CC (stun) blocks even at 60px melee distance',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -60 },
      targetRadius: 12,
      ccKind: 'stun',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: 'cc',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · hard CC (silence) blocks even at 60px melee distance',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -60 },
      targetRadius: 12,
      ccKind: 'silence',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: 'cc',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'three_lane mid · soft CC (slow) allows ranged 260px R and dashes behind target',
      mapId: 'three_lane',
      heroPos: { x: 600, y: 900 },
      targetOffset: { x: 0, y: -260 },
      targetRadius: 12,
      ccKind: 'slow',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: false,
    },
    {
      label: 'twin_altar central Astral Altar (600,820) · rooted · across rim inside melee reach (84px <= 90px)',
      mapId: 'twin_altar',
      heroPos: { x: 600, y: 880 },
      targetOffset: { x: 0, y: -(NS_CANONICAL_RANGE + 6) },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: true,
    },
    {
      label: 'twin_altar central Astral Altar (600,820) · rooted · across rim beyond melee reach (150px > 90px)',
      mapId: 'twin_altar',
      heroPos: { x: 600, y: 880 },
      targetOffset: { x: 0, y: -150 },
      targetRadius: 12,
      ccKind: 'root',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: 'root',
      expectedSimCast: false,
      expectedInPlace: true,
    },
    {
      label: 'twin_altar west boundary wall (65,780) · unrooted · ranged R dashes behind target clamped inside playable bounds',
      mapId: 'twin_altar',
      heroPos: { x: 240, y: 780 },
      targetOffset: { x: -175, y: 0 },
      targetRadius: 12,
      targetFacing: 0,
      ccKind: 'none',
      castSource: 'keyboard',
      cursorMode: 'on_target',
      expectedReject: null,
      expectedSimCast: true,
      expectedInPlace: false,
    },
  ];

  it.each(NIGHTSWALLOW_R_PARITY_CASES)(
    '[Nightswallow-R Parity Table] $label',
    (tc) => {
      const harness = createSceneHarness(
        ['nightswallow', 'ironwall', 'starspark'],
        20261340,
        undefined,
        tc.mapId,
      );
      const internal = harness.scene as unknown as Record<string, unknown>;
      const buildPreview = internal.buildAimPreview as () => unknown;
      const rejected: Array<{ slot: SkillSlot; reason: SkillCastRejectReason }> = [];
      internal.hud = {
        ...(internal.hud as Record<string, unknown>),
        flashSkillCastRejected: (slot: SkillSlot, reason: SkillCastRejectReason) => {
          rejected.push({ slot, reason });
        },
      };

      harness.world.enqueueCommand({ type: 'start_wave_early' });
      let liveEnemies: UnitState[] = [];
      for (let i = 0; i < 90 && liveEnemies.length < 2; i++) {
        harness.world.step();
        const allUnits = (harness.world as unknown as { units: UnitState[] }).units;
        liveEnemies = allUnits.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
      }
      expect(liveEnemies.length).toBeGreaterThanOrEqual(2);

      const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
      const liveHero = liveUnits.find(
        (u) => u.id === harness.world.getReadOnlyWorldView().playerHeroId,
      )!;
      const primaryEnemy = liveEnemies[0];
      const decoyEnemy = liveEnemies[1];

      for (let i = 0; i < liveUnits.length; i++) {
        const u = liveUnits[i];
        if (u.team === 'enemy' && u.id !== primaryEnemy.id && u.id !== decoyEnemy.id) {
          u.alive = false;
          u.hp = 0;
        } else if (u.kind === 'hero' && u.id !== liveHero.id) {
          u.pos.x = 1080;
          u.pos.y = 1650;
          u.attackDamage = 0;
        } else if (u.kind === 'tower') {
          // Keep towers alive as terrain landmarks without interfering with target HP assertions
          u.attackDamage = 0;
        }
      }

      // Deterministic Nightswallow Lv.6 setup using real canonical attackRange (78) from HERO_MAP
      liveHero.level = 6;
      expect(liveHero.attackRange).toBe(NS_CANONICAL_RANGE);
      liveHero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
      liveHero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
      liveHero.attackCooldownTicks = 60; // Isolate R skill damage from basic attacks (e.g., while silenced)
      liveHero.mana = liveHero.maxMana;
      liveHero.pos.x = tc.heroPos.x;
      liveHero.pos.y = tc.heroPos.y;
      liveHero.statuses =
        tc.ccKind === 'none'
          ? []
          : [
              {
                id: `parity-${tc.ccKind}`,
                kind: tc.ccKind,
                sourceId: 9999,
                remainingTicks: 180,
                magnitude: tc.ccKind === 'slow' ? 0.35 : 1,
              },
            ];

      primaryEnemy.alive = true;
      primaryEnemy.hp = 5000;
      primaryEnemy.maxHp = 5000;
      primaryEnemy.moveSpeed = 0;
      primaryEnemy.attackDamage = 0;
      primaryEnemy.radius = tc.targetRadius;
      primaryEnemy.pos.x = tc.heroPos.x + tc.targetOffset.x;
      primaryEnemy.pos.y = tc.heroPos.y + tc.targetOffset.y;
      if (tc.targetFacing !== undefined) {
        primaryEnemy.facing = tc.targetFacing;
      }

      if (tc.withMeleeDecoy) {
        decoyEnemy.alive = true;
        decoyEnemy.hp = 5000;
        decoyEnemy.maxHp = 5000;
        decoyEnemy.moveSpeed = 0;
        decoyEnemy.attackDamage = 0;
        decoyEnemy.radius = 12;
        decoyEnemy.pos.x = tc.heroPos.x;
        decoyEnemy.pos.y = tc.heroPos.y + 70;
      } else {
        decoyEnemy.alive = false;
        decoyEnemy.hp = 0;
      }

      internal.latestView = harness.world.getReadOnlyWorldView();
      harness.setHasPointerMoved(tc.castSource === 'keyboard');
      if (tc.cursorMode === 'on_target') {
        harness.pointerWorld.x = primaryEnemy.pos.x;
        harness.pointerWorld.y = primaryEnemy.pos.y;
      } else if (tc.cursorMode === 'pick_ring_68px') {
        // 68px offset: outside CLICK_ASSIST_PADDING (46 + 12 = 58px) so targetId is omitted,
        // inside NIGHTSWALLOW_R_AIM_PICK_RADIUS (80 + 12 = 92px) so R resolver still snaps target.
        harness.pointerWorld.x = primaryEnemy.pos.x + 68;
        harness.pointerWorld.y = primaryEnemy.pos.y;
      } else {
        // Empty ground 240px east of hero (no living enemy within 80px + radius)
        harness.pointerWorld.x = tc.heroPos.x + 240;
        harness.pointerWorld.y = tc.heroPos.y;
      }

      internal.activeCastPreviewSlot = null;
      internal.activeCastPreviewTimer = 0;
      rejected.length = 0;
      harness.enqueuedCommands.length = 0;

      harness.castSkill('R', tc.castSource);

      // 1. BattleScene rejection + preview + command-enqueue parity
      if (tc.expectedReject !== null) {
        expect(rejected).toEqual([{ slot: 'R', reason: tc.expectedReject }]);
        expect(buildPreview.call(harness.scene)).toBeNull();
        if (tc.expectedReject === 'root') {
          expect(harness.enqueuedCommands).toHaveLength(0);
        }
      } else {
        expect(rejected).toEqual([]);
        expect(buildPreview.call(harness.scene)).not.toBeNull();
        expect(
          harness.enqueuedCommands.some((c) => c.type === 'cast_skill' && c.slot === 'R'),
        ).toBe(true);
      }

      // 2. Cross-check single-source nightswallow.ts preview model when a target resolves
      const expectedTarget =
        tc.castSource === 'hud' && tc.withMeleeDecoy
          ? decoyEnemy
          : resolveNightswallowRTarget(
              liveHero,
              harness.world.getReadOnlyWorldView().units,
              harness.pointerWorld,
              undefined,
            );
      if (expectedTarget) {
        const preview = computeNightswallowRExecuteThreshold(liveHero, expectedTarget);
        expect(preview.canCast).toBe(tc.expectedSimCast);
        expect(preview.blockedByRoot).toBe(tc.expectedReject === 'root');
        expect(preview.blockedByControl).toBe(tc.expectedReject === 'cc');
      }

      // 3. Live SimWorld.step() execution parity (even if we forcibly enqueue when scene blocked)
      const hpTarget = tc.castSource === 'hud' && tc.withMeleeDecoy ? decoyEnemy : primaryEnemy;
      const hpBefore = hpTarget.hp;
      if (!tc.expectedSimCast && harness.enqueuedCommands.length === 0) {
        // Prove SimWorld itself ALSO rejects the exact same cast command!
        harness.world.enqueueCommand({
          type: 'cast_skill',
          heroId: liveHero.id,
          slot: 'R',
          targetPos: { x: harness.pointerWorld.x, y: harness.pointerWorld.y },
        });
      }
      const stepEvents = harness.world.step();
      const didCastR = stepEvents.some(
        (ev) => ev.type === 'skill_cast' && ev.heroId === liveHero.id && ev.slot === 'R',
      );
      expect(didCastR).toBe(tc.expectedSimCast);

      if (tc.expectedSimCast) {
        expect(hpTarget.hp).toBeLessThan(hpBefore - 100);
        if (tc.expectedInPlace) {
          expect(liveHero.pos.x).toBeCloseTo(tc.heroPos.x, 1);
          expect(liveHero.pos.y).toBeCloseTo(tc.heroPos.y, 1);
        } else {
          const movedDist = Math.hypot(
            liveHero.pos.x - tc.heroPos.x,
            liveHero.pos.y - tc.heroPos.y,
          );
          expect(movedDist).toBeGreaterThan(100);
          // Must remain strictly inside playable map bounds even next to west boundary wall
          expect(liveHero.pos.x).toBeGreaterThanOrEqual(40 + liveHero.radius - 1);
          expect(liveHero.pos.x).toBeLessThanOrEqual(1200 - 40 - liveHero.radius + 1);
        }
      } else {
        expect(hpTarget.hp).toBe(hpBefore);
        expect(liveHero.pos.x).toBeCloseTo(tc.heroPos.x, 1);
        expect(liveHero.pos.y).toBeCloseTo(tc.heroPos.y, 1);
      }
    },
  );

  it('[Nightswallow-R Parity] matches nightswallow.ts fallback when explicit targetId is out of 380px range but targetPos covers a melee enemy', () => {
    const harness = createSceneHarness(['nightswallow', 'ironwall', 'starspark'], 20261349);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const getRejectReason = internal.getSkillCastRejectReason as (
      hero: UnitState,
      slot: SkillSlot,
      aimMeta?: unknown,
      view?: SimWorldView,
      targetId?: number,
      targetPos?: Vec2,
    ) => SkillCastRejectReason | null;

    harness.world.enqueueCommand({ type: 'start_wave_early' });
    let liveEnemies: UnitState[] = [];
    for (let i = 0; i < 90 && liveEnemies.length < 2; i++) {
      harness.world.step();
      const allUnits = (harness.world as unknown as { units: UnitState[] }).units;
      liveEnemies = allUnits.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
    }
    const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
    const liveHero = liveUnits.find(
      (u) => u.id === harness.world.getReadOnlyWorldView().playerHeroId,
    )!;
    const outOfRangeEnemy = liveEnemies[0];
    const meleeEnemy = liveEnemies[1];
    for (let i = 0; i < liveUnits.length; i++) {
      const u = liveUnits[i];
      if (u.team === 'enemy' && u.id !== outOfRangeEnemy.id && u.id !== meleeEnemy.id) {
        u.alive = false;
        u.hp = 0;
      } else if (u.kind === 'hero' && u.id !== liveHero.id) {
        u.pos.x = 1080;
        u.pos.y = 1650;
        u.attackDamage = 0;
      } else if (u.kind === 'tower') {
        u.attackDamage = 0;
      }
    }

    liveHero.level = 6;
    liveHero.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
    liveHero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
    liveHero.mana = liveHero.maxMana;
    liveHero.pos.x = 600;
    liveHero.pos.y = 900;
    liveHero.statuses = [
      { id: 'fallback-root', kind: 'root', sourceId: 9999, remainingTicks: 180, magnitude: 1 },
    ];

    outOfRangeEnemy.alive = true;
    outOfRangeEnemy.hp = 5000;
    outOfRangeEnemy.maxHp = 5000;
    outOfRangeEnemy.moveSpeed = 0;
    outOfRangeEnemy.attackDamage = 0;
    outOfRangeEnemy.radius = 12;
    outOfRangeEnemy.pos.x = 600;
    outOfRangeEnemy.pos.y = 450; // 450px > 380 + 12 (out of R range)

    meleeEnemy.alive = true;
    meleeEnemy.hp = 5000;
    meleeEnemy.maxHp = 5000;
    meleeEnemy.moveSpeed = 0;
    meleeEnemy.attackDamage = 0;
    meleeEnemy.radius = 12;
    meleeEnemy.pos.x = 600;
    meleeEnemy.pos.y = 830; // 70px <= 78 + 12 (melee reach)

    const view = harness.world.getReadOnlyWorldView();
    internal.latestView = view;
    const aimMeta = (internal.activeSkillAimMeta as Record<SkillSlot, unknown>).R;
    const meleeAimPos: Vec2 = { x: 600, y: 830 };

    // Out-of-range explicit targetId falls back to targetPos (meleeEnemy) in BOTH BattleScene and SimWorld!
    expect(
      getRejectReason.call(
        harness.scene,
        liveHero,
        'R',
        aimMeta,
        view,
        outOfRangeEnemy.id,
        meleeAimPos,
      ),
    ).toBeNull();

    const meleeHpBefore = meleeEnemy.hp;
    harness.world.enqueueCommand({
      type: 'cast_skill',
      heroId: liveHero.id,
      slot: 'R',
      targetId: outOfRangeEnemy.id,
      targetPos: meleeAimPos,
    });
    const events = harness.world.step();
    expect(
      events.some((ev) => ev.type === 'skill_cast' && ev.heroId === liveHero.id && ev.slot === 'R'),
    ).toBe(true);
    expect(meleeEnemy.hp).toBeLessThan(meleeHpBefore - 100);
    expect(liveHero.pos.x).toBeCloseTo(600, 1);
    expect(liveHero.pos.y).toBeCloseTo(900, 1);
  });

  it('[R12-P2] reuses tickEventsScratch across updates and gates hero render hints & item passives sync on steps > 0 or dirty/restart', () => {
    const harness = createSceneHarness(['starspark', 'ironwall', 'windplume'], 20261313);
    const internal = harness.scene as unknown as Record<string, unknown>;
    internal.currentMode = 'standard_three_lane';
    internal.currentMapId = 'three_lane';
    internal.currentDifficulty = 'normal';
    internal.currentMutator = 'none';
    internal.currentSeed = 20261313;
    internal.dailyChallengeDateKey = null;
    internal.preferredHeroId = 'starspark';
    (internal.cameras as { main: Record<string, unknown> }).main.setZoom = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.setBounds = () => {};
    (internal.cameras as { main: Record<string, unknown> }).main.zoomX = 0.86;
    (internal.cameras as { main: Record<string, unknown> }).main.zoomY = 0.86;

    // Equip an item on player Starspark so syncPlayerItemPassivesHud exercises getItemPassivesSnapshot
    const liveUnits = (harness.world as unknown as { units: UnitState[] }).units;
    const livePlayer = liveUnits.find(
      (u) => u.id === harness.world.getReadOnlyWorldView().playerHeroId,
    )!;
    livePlayer.items = ['ember_heart'];

    const observedHudEvents: unknown[] = [];
    const observedRenderEvents: unknown[] = [];
    const observedRenderHints: unknown[] = [];
    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      setItemPassivesSnapshot: () => {},
      update: (_view: unknown, events: unknown) => {
        observedHudEvents.push(events);
      },
      destroy: () => {},
    };
    internal.battlefieldRenderer = {
      reset: () => {},
      render: (
        _view: unknown,
        events: unknown,
        _dt: number,
        _aim: unknown,
        _onb: unknown,
        hints: unknown,
      ) => {
        observedRenderEvents.push(events);
        observedRenderHints.push(hints);
      },
      destroy: () => {},
    };

    const initialHeroSystem = internal.heroSystem as HeroSystem;
    const collectHintsSpy = vi.spyOn(
      harness.scene as unknown as { collectHeroRenderHints: (v: SimWorldView) => unknown },
      'collectHeroRenderHints',
    );
    const syncItemPassivesSpy = vi.spyOn(
      harness.scene as unknown as { syncPlayerItemPassivesHud: (v: SimWorldView) => void },
      'syncPlayerItemPassivesHud',
    );
    const starsparkSnapSpy = vi.spyOn(initialHeroSystem, 'getStarsparkSnapshot');
    const itemPassivesSnapSpy = vi.spyOn(initialHeroSystem, 'getItemPassivesSnapshot');
    const scratchEventsRef = internal.tickEventsScratch;
    const scratchHintsRef = internal.heroRenderHintsScratch;

    // 1. First frame (even with steps === 0) populates initial hints & item passives because heroHintsDirty starts true
    expect(internal.heroHintsDirty).toBe(true);
    harness.updateFrame(0);
    expect(internal.heroHintsDirty).toBe(false);
    expect(collectHintsSpy).toHaveBeenCalledTimes(1);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(1);
    expect(starsparkSnapSpy).toHaveBeenCalledTimes(1);
    expect(itemPassivesSnapSpy).toHaveBeenCalledTimes(1);
    expect(observedRenderHints[0]).toBe(scratchHintsRef);
    expect(observedHudEvents[0]).toBe(scratchEventsRef);
    expect(observedRenderEvents[0]).toBe(scratchEventsRef);

    // 2. Subsequent steps === 0 render-only frames (3 x 4ms = 12ms < SIM_DT) reuse tickEventsScratch & cached hints with 0 snapshot calls
    for (let i = 0; i < 3; i++) {
      harness.updateFrame(4);
    }
    expect(collectHintsSpy).toHaveBeenCalledTimes(1);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(1);
    expect(starsparkSnapSpy).toHaveBeenCalledTimes(1);
    expect(itemPassivesSnapSpy).toHaveBeenCalledTimes(1);
    expect(observedRenderHints).toHaveLength(4);
    for (let i = 0; i < observedRenderHints.length; i++) {
      expect(observedRenderHints[i]).toBe(scratchHintsRef);
      expect(observedHudEvents[i]).toBe(scratchEventsRef);
      expect(observedRenderEvents[i]).toBe(scratchEventsRef);
    }

    // 3. Stepping frame (steps > 0) refreshes hints, Starspark snapshot, and item passives immediately while still reusing tickEventsScratch
    harness.updateFrame(17);
    expect(collectHintsSpy).toHaveBeenCalledTimes(2);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(2);
    expect(starsparkSnapSpy).toHaveBeenCalledTimes(2);
    expect(itemPassivesSnapSpy).toHaveBeenCalledTimes(2);
    expect(observedHudEvents[observedHudEvents.length - 1]).toBe(scratchEventsRef);
    expect(observedRenderEvents[observedRenderEvents.length - 1]).toBe(scratchEventsRef);
    expect(observedRenderHints[observedRenderHints.length - 1]).toBe(scratchHintsRef);

    // 4. Another render-only frame (steps === 0) skips redundant sync again
    internal.accumulator = 0;
    harness.updateFrame(4);
    expect(collectHintsSpy).toHaveBeenCalledTimes(2);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(2);
    expect(starsparkSnapSpy).toHaveBeenCalledTimes(2);
    expect(itemPassivesSnapSpy).toHaveBeenCalledTimes(2);

    // 5. restartBattle immediately refreshes frame 0 hints & item passives and clears tickEventsScratch
    const restartBattle = internal.restartBattle as (keepSeed?: boolean) => void;
    restartBattle.call(harness.scene, true);
    expect(collectHintsSpy).toHaveBeenCalledTimes(3);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(3);
    expect((internal.tickEventsScratch as unknown[]).length).toBe(0);
    expect(internal.heroHintsDirty).toBe(false);
    expect(observedRenderHints[observedRenderHints.length - 1]).toBe(scratchHintsRef);

    const restartedHeroSystem = internal.heroSystem as HeroSystem;
    const restartedStarsparkSpy = vi.spyOn(restartedHeroSystem, 'getStarsparkSnapshot');

    // Render-only frame right after restart skips redundant sync; next sim tick refreshes immediately
    harness.updateFrame(4);
    expect(collectHintsSpy).toHaveBeenCalledTimes(3);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(3);
    expect(restartedStarsparkSpy).toHaveBeenCalledTimes(0);

    harness.updateFrame(17);
    expect(collectHintsSpy).toHaveBeenCalledTimes(4);
    expect(syncItemPassivesSpy).toHaveBeenCalledTimes(4);
    expect(restartedStarsparkSpy).toHaveBeenCalledTimes(1);

    // 6. cleanup clears tickEventsScratch and resets dirty/cached hint state
    internal.input = { activePointer: { x: 0, y: 0 }, off: () => {} };
    internal.scale = { off: () => {} };
    internal.prepCamp = { ...(internal.prepCamp as Record<string, unknown>), destroy: () => {} };
    internal.soundEngine = {
      ...(internal.soundEngine as Record<string, unknown>),
      dispose: () => {},
    };
    (internal.cleanup as () => void).call(harness.scene);
    expect((internal.tickEventsScratch as unknown[]).length).toBe(0);
    expect(internal.heroHintsDirty).toBe(true);
    expect(internal.cachedHeroRenderHints).toBeNull();
  });

  it('[60Hz Cache 2A] routes steps===0 render-only frames to hud.updateViewportOnly, gates setAltarView/doctrineChooser.sync, and reuses aimPreviewScratch', () => {
    const harness = createSceneHarness(['starspark', 'ironwall', 'windplume'], 20261388);
    const internal = harness.scene as unknown as Record<string, unknown>;
    let fullUpdateCalls = 0;
    let viewportOnlyCalls = 0;
    let setAltarCalls = 0;
    let doctrineSyncCalls = 0;
    let intelCalls = 0;

    internal.hud = {
      ...(internal.hud as Record<string, unknown>),
      setAltarView: () => {
        setAltarCalls += 1;
      },
      setUpcomingWaveIntel: () => {
        intelCalls += 1;
      },
      update: () => {
        fullUpdateCalls += 1;
      },
      updateViewportOnly: () => {
        viewportOnlyCalls += 1;
      },
    };
    internal.doctrineChooser = {
      isOpen: () => false,
      setOpen: () => {},
      sync: () => {
        doctrineSyncCalls += 1;
      },
      reset: () => {},
      destroy: () => {},
    };

    const observedAimPreviews: unknown[] = [];
    internal.battlefieldRenderer = {
      ...(internal.battlefieldRenderer as Record<string, unknown>),
      render: (
        _view: unknown,
        _events: unknown,
        _dt: number,
        aimPreview: unknown,
      ) => {
        observedAimPreviews.push(aimPreview);
      },
    };

    // Frame 1 (dirty on initial frame even when steps === 0) runs full update once
    internal.hoveredSkill = 'Q';
    harness.updateFrame(0);
    expect(fullUpdateCalls).toBe(1);
    expect(viewportOnlyCalls).toBe(0);
    expect(setAltarCalls).toBe(1);
    expect(doctrineSyncCalls).toBe(1);
    expect(intelCalls).toBe(1);

    // Next 3 render-only frames (steps === 0) skip full HUD scan, setAltarView, doctrineChooser.sync & intel notify,
    // routing cleanly through updateViewportOnly while reusing the exact same aimPreviewScratch object!
    internal.accumulator = 0;
    for (let i = 0; i < 3; i++) {
      harness.updateFrame(4);
    }
    expect(fullUpdateCalls).toBe(1);
    expect(viewportOnlyCalls).toBe(3);
    expect(setAltarCalls).toBe(1);
    expect(doctrineSyncCalls).toBe(1);
    expect(intelCalls).toBe(1);
    expect(observedAimPreviews).toHaveLength(4);
    const scratchRef = internal.aimPreviewScratch;
    for (let i = 0; i < observedAimPreviews.length; i++) {
      expect(observedAimPreviews[i]).toBe(scratchRef);
    }

    // Stepping frame (steps > 0) triggers full HUD update, setAltarView, and doctrineChooser.sync immediately
    harness.updateFrame(17);
    expect(fullUpdateCalls).toBe(2);
    expect(viewportOnlyCalls).toBe(3);
    expect(setAltarCalls).toBe(2);
    expect(doctrineSyncCalls).toBe(2);
    expect(intelCalls).toBe(1); // same phase/wave/seed -> zero redundant intel notify

    // UI-dirty transition (e.g. unpause) forces full HUD update even on a steps === 0 frame
    const setPaused = internal.setPaused as (paused: boolean) => void;
    setPaused.call(harness.scene, true);
    setPaused.call(harness.scene, false);
    internal.accumulator = 0;
    harness.updateFrame(4);
    expect(fullUpdateCalls).toBe(3);
    expect(viewportOnlyCalls).toBe(3);

    // Mock HUD without updateViewportOnly falls back seamlessly to hud.update on steps === 0
    delete (internal.hud as Record<string, unknown>).updateViewportOnly;
    internal.accumulator = 0;
    harness.updateFrame(4);
    expect(fullUpdateCalls).toBe(4);

    // cleanup resets scalar intel/hud dirty & aimPreviewScratch fields cleanly
    internal.input = { activePointer: { x: 0, y: 0 }, off: () => {} };
    internal.scale = { off: () => {} };
    internal.prepCamp = { ...(internal.prepCamp as Record<string, unknown>), destroy: () => {} };
    internal.battlefieldRenderer = {
      ...(internal.battlefieldRenderer as Record<string, unknown>),
      destroy: () => {},
    };
    internal.hud = { ...(internal.hud as Record<string, unknown>), destroy: () => {} };
    internal.soundEngine = {
      ...(internal.soundEngine as Record<string, unknown>),
      dispose: () => {},
    };
    (internal.cleanup as () => void).call(harness.scene);
    expect(internal.hudStateDirty).toBe(true);
    expect(internal.lastIntelWave).toBe(-1);
    expect(internal.lastAimPreviewColorHex).toBe('#a3e635');
  });

  it('resolves zero-alloc in-world TowerWorkPreview across standard, fortify_craft, fragile_fortress, rebuild, and modal/phase suppression', () => {
    const harness = createSceneHarness(['windplume', 'ironwall', 'starspark'], 20261522);
    const internal = harness.scene as unknown as Record<string, unknown>;
    const observedPreviews: Array<Record<string, unknown> | null> = [];
    const observedRefs: unknown[] = [];

    internal.battlefieldRenderer = {
      ...(internal.battlefieldRenderer as Record<string, unknown>),
      render: (
        _view: unknown,
        _events: unknown,
        _dt: number,
        _aim: unknown,
        _onboarding: unknown,
        _hints: unknown,
        _altar: unknown,
        _intel: unknown,
        towerWorkPreview: unknown,
      ) => {
        observedRefs.push(towerWorkPreview);
        observedPreviews.push(
          towerWorkPreview ? { ...(towerWorkPreview as Record<string, unknown>) } : null,
        );
      },
    };

    const simInternal = harness.world as unknown as {
      units: UnitState[];
      phase: 'prep' | 'wave' | 'victory' | 'defeat';
      economy: { gold: number };
      activeDoctrines: BattlefieldDoctrineId[];
    };
    const midOuter = simInternal.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    midOuter.hp = Math.round(midOuter.maxHp * 0.45);
    simInternal.economy.gold = 200;
    simInternal.activeDoctrines.push('fortify_craft');

    // Simulate HUD hover callback populating BattleScene hover scratch
    const scratch = internal.hoveredTowerWorkScratch as { towerId: number; kind: string };
    scratch.towerId = midOuter.id;
    scratch.kind = 'repair';
    internal.hasHoveredTowerWork = true;

    harness.updateFrame(17);
    harness.updateFrame(17);
    expect(observedPreviews).toHaveLength(2);
    expect(observedPreviews[0]).toEqual({
      towerId: midOuter.id,
      kind: 'repair',
      healAmount: 350,
      shieldGain: 200,
      cost: 60,
      affordable: true,
    });
    // Reuses exact towerWorkPreviewScratch reference across frames (zero per-frame alloc)
    expect(observedRefs[0]).toBe(internal.towerWorkPreviewScratch);
    expect(observedRefs[1]).toBe(observedRefs[0]);

    // Unaffordable when gold < repairCost
    simInternal.economy.gold = 40;
    harness.updateFrame(17);
    expect(observedPreviews[observedPreviews.length - 1]).toEqual({
      towerId: midOuter.id,
      kind: 'repair',
      healAmount: 350,
      shieldGain: 200,
      cost: 60,
      affordable: false,
    });

    // Suppressed when tower heals to full HP
    simInternal.economy.gold = 200;
    midOuter.hp = midOuter.maxHp;
    harness.updateFrame(17);
    expect(observedPreviews[observedPreviews.length - 1]).toBeNull();

    // Rebuild preview works in prep when ruined & not yet rebuilding; suppressed in wave or while rebuilding
    midOuter.alive = false;
    midOuter.hp = 0;
    midOuter.towerRebuildWavesLeft = 0;
    simInternal.phase = 'prep';
    scratch.kind = 'rebuild';
    harness.updateFrame(17);
    expect(observedPreviews[observedPreviews.length - 1]).toEqual({
      towerId: midOuter.id,
      kind: 'rebuild',
      healAmount: undefined,
      shieldGain: undefined,
      cost: 180,
      affordable: true,
    });

    // Start Wave 1 cleanly -> 'rebuild' preview suppresses during wave phase
    harness.world.enqueueCommand({ type: 'start_wave_early' });
    harness.updateFrame(17);
    expect(harness.world.getReadOnlyWorldView().phase).toBe('wave');
    expect(observedPreviews[observedPreviews.length - 1]).toBeNull();

    // Return to prep while tower is already rebuilding -> 'rebuild' preview stays suppressed
    simInternal.phase = 'prep';
    midOuter.towerRebuildWavesLeft = 2;
    harness.updateFrame(0);
    expect(observedPreviews[observedPreviews.length - 1]).toBeNull();

    // Suppressed when PrepCamp, LiveScoreboard, or DoctrineChooser is open, or phase is victory
    midOuter.alive = true;
    midOuter.hp = Math.round(midOuter.maxHp * 0.5);
    midOuter.towerRebuildWavesLeft = 0;
    scratch.kind = 'repair';
    internal.prepCamp = {
      ...(internal.prepCamp as Record<string, unknown>),
      isOpen: () => true,
      update: () => {},
    };
    harness.updateFrame(17);
    expect(observedPreviews[observedPreviews.length - 1]).toBeNull();

    internal.prepCamp = {
      ...(internal.prepCamp as Record<string, unknown>),
      isOpen: () => false,
      update: () => {},
    };
    internal.liveScoreboard = {
      isOpen: () => true,
      needsRefresh: () => false,
      update: () => {},
      setOpen: () => {},
    };
    harness.updateFrame(17);
    expect(observedPreviews[observedPreviews.length - 1]).toBeNull();

    internal.liveScoreboard = {
      isOpen: () => false,
      needsRefresh: () => false,
      update: () => {},
      setOpen: () => {},
    };
    simInternal.phase = 'victory';
    harness.updateFrame(17);
    expect(observedPreviews[observedPreviews.length - 1]).toBeNull();

    // Fragile fortress mutator yields 35g / +455HP repair preview automatically via world profile
    const fragileHarness = createSceneHarness(
      ['windplume', 'ironwall', 'starspark'],
      20261523,
      undefined,
      'three_lane',
      'fragile_fortress',
    );
    const fInternal = fragileHarness.scene as unknown as Record<string, unknown>;
    const fSim = fragileHarness.world as unknown as {
      units: UnitState[];
      economy: { gold: number };
    };
    const fTower = fSim.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    fTower.hp = Math.round(fTower.maxHp * 0.4);
    fSim.economy.gold = 35;
    let fragilePreview: Record<string, unknown> | null = null;
    fInternal.battlefieldRenderer = {
      ...(fInternal.battlefieldRenderer as Record<string, unknown>),
      render: (
        _v: unknown,
        _e: unknown,
        _dt: number,
        _a: unknown,
        _o: unknown,
        _h: unknown,
        _al: unknown,
        _in: unknown,
        p: unknown,
      ) => {
        fragilePreview = p ? { ...(p as Record<string, unknown>) } : null;
      },
    };
    (fInternal.hoveredTowerWorkScratch as { towerId: number; kind: string }).towerId = fTower.id;
    (fInternal.hoveredTowerWorkScratch as { towerId: number; kind: string }).kind = 'repair';
    fInternal.hasHoveredTowerWork = true;
    fragileHarness.updateFrame(17);
    expect(fragilePreview).toEqual({
      towerId: fTower.id,
      kind: 'repair',
      healAmount: 455,
      shieldGain: 0,
      cost: 35,
      affordable: true,
    });
  });

  it('[Audit12 Bug3.3] HeroSelectScene.drawBackdropAstrolabe renders segmented polygon rings with zero forbidden strokeCircle calls', () => {
    const hs = new HeroSelectScene();
    const internal = hs as unknown as {
      scale: { width: number; height: number };
      add: { graphics: () => unknown };
      drawBackdropAstrolabe: () => void;
    };

    const calls = {
      lineStyle: 0,
      beginPath: 0,
      moveTo: 0,
      lineTo: 0,
      closePath: 0,
      strokePath: 0,
      strokeCircle: 0,
      fillCircle: 0,
      arc: 0,
    };
    const ringRadii: number[] = [];
    const cx = 640;
    const cy = 360;
    const mockGraphics = {
      lineStyle: () => {
        calls.lineStyle += 1;
        return mockGraphics;
      },
      beginPath: () => {
        calls.beginPath += 1;
        return mockGraphics;
      },
      moveTo: (x: number, y: number) => {
        calls.moveTo += 1;
        expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
        ringRadii.push(Math.round(Math.hypot(x - cx, y - cy)));
        return mockGraphics;
      },
      lineTo: (x: number, y: number) => {
        calls.lineTo += 1;
        expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
        return mockGraphics;
      },
      closePath: () => {
        calls.closePath += 1;
        return mockGraphics;
      },
      strokePath: () => {
        calls.strokePath += 1;
        return mockGraphics;
      },
      strokeCircle: () => {
        calls.strokeCircle += 1;
        return mockGraphics;
      },
      fillCircle: () => {
        calls.fillCircle += 1;
        return mockGraphics;
      },
      arc: () => {
        calls.arc += 1;
        return mockGraphics;
      },
    };

    internal.scale = { width: 1280, height: 720 };
    internal.add = { graphics: () => mockGraphics };
    internal.drawBackdropAstrolabe();

    expect(calls.strokeCircle).toBe(0);
    expect(calls.fillCircle).toBe(0);
    expect(calls.arc).toBe(0);
    expect(calls.beginPath).toBe(3);
    expect(calls.closePath).toBe(3);
    expect(calls.strokePath).toBe(3);
    expect(calls.lineTo).toBeGreaterThanOrEqual(3 * 36);
    expect(ringRadii).toEqual([240, 380, 520]);
  });
});
