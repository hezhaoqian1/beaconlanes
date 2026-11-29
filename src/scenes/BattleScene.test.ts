import { describe, expect, it, vi } from 'vitest';
import {
  type HeroId,
  type HeroModuleHooks,
  type SimCommand,
  type SimWorldView,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import { SimWorld } from '../sim/core/world.ts';
import { createHeroSystem } from '../sim/heroes/hooks.ts';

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

import { BattleScene } from './BattleScene.ts';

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
): TestBattleSceneHarness {
  const heroSystem = createHeroSystem();
  const baseHooks = heroSystem.hooks;
  const world = new SimWorld({
    seed,
    mode: 'standard_three_lane',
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
  };
  internal.hud = {
    setHeroSkills: () => {},
    notifyOnboardingAction: () => {},
    update: () => {},
  };
  internal.prepCamp = {
    isOpen: () => false,
    setOpen: () => {},
    update: () => {},
  };
  internal.battlefieldRenderer = {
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
});
