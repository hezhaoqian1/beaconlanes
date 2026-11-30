import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type EntityId,
  type HeroModuleHooks,
  type UnitState,
  type Vec2,
} from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import {
  IRONWALL_ACCENT_COLOR,
  IRONWALL_E_ARMOR_SHRED_RATIOS,
  IRONWALL_PASSIVE_SHOCKWAVE_RADIUS,
  IRONWALL_R_DETONATE_SLOW_MAGNITUDE,
  IRONWALL_SIGNATURE_COLOR,
  IRONWALL_W_TOWER_SHIELD_RATIO,
  computeIronwallEPreview,
  computeIronwallQPreview,
  computeIronwallRPreview,
  computeIronwallWPreview,
  createHeroSystem,
  getXpToNextLevel,
} from '../index';

interface WorldTestHookOptions {
  targetLevel: number;
  /** Optional deterministic late-wave scaling for enemy minions (simulating Wave 12+ HP/armor in M0). */
  scaleEnemies?: { maxHp: number; armor: number };
}

function withTestWorldSetup(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: WorldTestHookOptions,
): HeroModuleHooks {
  let levelApplied = false;
  const scaledEnemyIds = new Set<EntityId>();

  return {
    ...heroSystem.hooks,
    onHeroTick(ctx, hero: UnitState) {
      if (!levelApplied && hero.isPlayer && options.targetLevel > 1) {
        let totalXp = 0;
        for (let lv = hero.level ?? 1; lv < options.targetLevel; lv += 1) {
          totalXp += getXpToNextLevel(lv);
        }
        heroSystem.grantXp(hero, totalXp, ctx);
        hero.hp = hero.maxHp;
        hero.mana = hero.maxMana;
        levelApplied = true;
      }
      if (options.scaleEnemies) {
        for (const u of ctx.world.units) {
          if (u.alive && u.team === 'enemy' && !scaledEnemyIds.has(u.id)) {
            const live = ctx.getUnit(u.id);
            if (live) {
              live.maxHp = options.scaleEnemies.maxHp;
              live.hp = options.scaleEnemies.maxHp;
              live.armor = options.scaleEnemies.armor;
              scaledEnemyIds.add(live.id);
            }
          }
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

function moveHeroTo(
  world: SimWorld,
  heroId: EntityId,
  dest: Vec2,
  stopDist = 14,
  maxTicks = 12 * SIM_TICK_RATE,
): boolean {
  for (let i = 0; i < maxTicks; i += 1) {
    const hero = world.getWorldView().units.find((u) => u.id === heroId);
    if (!hero || !hero.alive) {
      return false;
    }
    const dx = dest.x - hero.pos.x;
    const dy = dest.y - hero.pos.y;
    const d = Math.hypot(dx, dy);
    if (d <= stopDist) {
      world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
      world.step();
      return true;
    }
    world.enqueueCommand({ type: 'move', heroId, dir: { x: dx / d, y: dy / d } });
    world.step();
  }
  world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
  world.step();
  return false;
}

function advanceUntilEnemyHitsTower(
  world: SimWorld,
  towerId: EntityId,
  predicate?: (attacker: UnitState) => boolean,
  maxTicks = 60 * SIM_TICK_RATE,
): EntityId | null {
  for (let i = 0; i < maxTicks; i += 1) {
    const evs = world.step();
    const view = world.getWorldView();
    for (const ev of evs) {
      if (ev.type === 'damage' && ev.targetId === towerId && ev.amount + ev.blocked > 0) {
        const attacker = view.units.find((u) => u.id === ev.sourceId && u.alive);
        if (attacker && (!predicate || predicate(attacker))) {
          return attacker.id;
        }
      }
    }
  }
  return null;
}

function advanceUntilEnemyWithin(
  world: SimWorld,
  heroId: EntityId,
  maxDist: number,
  maxTicks = 20 * SIM_TICK_RATE,
): UnitState | null {
  world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });
  for (let i = 0; i < maxTicks; i += 1) {
    world.step();
    const view = world.getWorldView();
    const hero = view.units.find((u) => u.id === heroId);
    if (!hero || !hero.alive) return null;
    const close = view.units.find(
      (u) =>
        u.alive &&
        u.team === 'enemy' &&
        Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= maxDist,
    );
    if (close) {
      world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
      world.step();
      return close;
    }
  }
  world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
  world.step();
  return null;
}

describe('Ironwall (磐石卫·铁壁) real SimWorld battle integration', () => {
  it('taunts tower-attacking enemy minions with E so they immediately switch aggro from tower onto Ironwall', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: WorldTestHookOptions = {
      targetLevel: 2, // Lv2 unlocks E
      // Give M0 minions armored Wave-4 durability so tower-attacking melee minions survive E and prove taunt aggro-switch + armor_shred
      scaleEnemies: { maxHp: 450, armor: 25 },
    };
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: withTestWorldSetup(heroSystem, setupOpts),
    });

    const initialView = world.getWorldView();
    const heroId = initialView.playerHeroId;
    const hero0 = initialView.units.find((u) => u.id === heroId);
    expect(hero0?.heroId).toBe('ironwall');
    expect(hero0?.silhouette).toBe('shield');
    expect(hero0?.name).toBe('铁壁');

    const tower = initialView.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;
    expect(tower).toBeDefined();

    // Wait 185px south of the tower (> MINION_AGGRO_RANGE from tower's north face) so enemy melee
    // minions march into structure reach and attack the tower first instead of aggroing Ironwall early.
    moveHeroTo(world, heroId, { x: tower.pos.x, y: tower.pos.y + 185 });
    world.enqueueCommand({ type: 'start_wave_early' });

    // Wait until a melee enemy minion actually strikes the tower directly
    const attackerId = advanceUntilEnemyHitsTower(
      world,
      tower.id,
      (u) => u.minionArchetype === 'melee' && u.hp > 150,
    );
    expect(attackerId).not.toBeNull();

    // Step north to tower.y + 115 (~165px from north-side melee attackers: inside E 220px radius,
    // yet much farther than the tower ~55px so without taunt they would keep hitting the tower!)
    moveHeroTo(world, heroId, { x: tower.pos.x, y: tower.pos.y + 115 }, 12, 2 * SIM_TICK_RATE);

    // Immediately cast E (战吼聚潮) on the tower-attacking enemy wave
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E' });
    const eEvents = world.step();
    expect(eEvents.some((e) => e.type === 'skill_cast' && e.slot === 'E')).toBe(true);

    const viewAfterE = world.getWorldView();
    const tauntedEnemies = viewAfterE.units.filter(
      (u) =>
        u.alive &&
        u.team === 'enemy' &&
        u.statuses.some((s) => s.kind === 'taunt' && s.sourceId === heroId),
    );
    expect(tauntedEnemies.length).toBeGreaterThanOrEqual(1);
    expect(tauntedEnemies.some((u) => u.id === attackerId)).toBe(true);
    expect(heroSystem.getIronwallSnapshot(heroId).lastTauntCount).toBe(tauntedEnemies.length);

    // Verify Rank-1 18% flat armor_shred (25 * 0.18 = 4.5) applied on taunted enemies
    for (const enemy of tauntedEnemies) {
      const shred = enemy.statuses.find(
        (s) => s.kind === 'armor_shred' && s.sourceId === heroId,
      );
      expect(shred).toBeDefined();
      expect(shred!.magnitude).toBeCloseTo(25 * IRONWALL_E_ARMOR_SHRED_RATIOS[0]!, 4);
    }

    const tauntedIds = new Set(tauntedEnemies.map((u) => u.id));
    // Track projectiles already in flight toward the tower BEFORE E was cast;
    // taunting stops all NEW attacks on the tower without deleting arrows already mid-air.
    const preTauntTowerProjIds = new Set(
      viewAfterE.projectiles
        .filter((p) => p.targetId === tower.id && tauntedIds.has(p.sourceId))
        .map((p) => p.id),
    );
    let tauntedHitsOnIronwall = 0;
    let newTowerProjectilesWhileTaunted = 0;
    let tauntedMeleeHitsOnTowerWhileTaunted = 0;

    // Step full 2.0s taunt window: taunted enemies must peel off the tower and strike Ironwall,
    // launching ZERO new melee or ranged attacks at the tower while taunted.
    for (let i = 0; i < 2 * SIM_TICK_RATE; i += 1) {
      const evs = world.step();
      const curView = world.getWorldView();
      for (const proj of curView.projectiles) {
        if (
          proj.targetId === tower.id &&
          tauntedIds.has(proj.sourceId) &&
          !preTauntTowerProjIds.has(proj.id)
        ) {
          const srcUnit = curView.units.find((u) => u.id === proj.sourceId);
          const stillTaunted = srcUnit?.statuses.some(
            (s) => s.kind === 'taunt' && s.sourceId === heroId && s.remainingTicks > 0,
          );
          if (stillTaunted) {
            newTowerProjectilesWhileTaunted += 1;
          }
        }
      }
      for (const ev of evs) {
        if (ev.type === 'damage' && tauntedIds.has(ev.sourceId)) {
          const srcUnit = curView.units.find((u) => u.id === ev.sourceId);
          const stillTaunted = srcUnit?.statuses.some(
            (s) => s.kind === 'taunt' && s.sourceId === heroId && s.remainingTicks > 0,
          );
          if (ev.targetId === heroId) {
            tauntedHitsOnIronwall += 1;
          } else if (
            ev.targetId === tower.id &&
            stillTaunted &&
            srcUnit?.minionArchetype === 'melee'
          ) {
            tauntedMeleeHitsOnTowerWhileTaunted += 1;
          }
        }
      }
    }

    expect(tauntedHitsOnIronwall).toBeGreaterThanOrEqual(1);
    expect(tauntedMeleeHitsOnTowerWhileTaunted).toBe(0);
    expect(newTowerProjectilesWhileTaunted).toBe(0);
    expect(heroSystem.getIronwallSnapshot(heroId).rockStacks).toBeGreaterThanOrEqual(1);

    // Deterministic replay parity
    const replayLog = world.getReplayLog();
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      replayLog,
      world.getWorldView().tick,
      withTestWorldSetup(replaySystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(world.getWorldView()),
    );
    expect(replaySystem.getIronwallSnapshot(heroId)).toEqual(
      heroSystem.getIronwallSnapshot(heroId),
    );
  });

  it('shares W shield with nearby friendly tower in SimWorld and absorbs real enemy tower damage', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: withTestWorldSetup(heroSystem, { targetLevel: 1 }),
    });

    const initialView = world.getWorldView();
    const heroId = initialView.playerHeroId;
    const tower = initialView.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;
    expect(tower).toBeDefined();

    // Stand 160px south of the tower (within W 260px share radius, out of enemy melee aggro)
    moveHeroTo(world, heroId, { x: tower.pos.x, y: tower.pos.y + 160 });
    world.enqueueCommand({ type: 'start_wave_early' });

    const attackerId = advanceUntilEnemyHitsTower(world, tower.id);
    expect(attackerId).not.toBeNull();

    const heroBeforeW = world.getWorldView().units.find((u) => u.id === heroId)!;
    const expectedSelfShield = 70 + 0.06 * heroBeforeW.maxHp;
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    const wEvents = world.step();
    expect(wEvents.some((e) => e.type === 'skill_cast' && e.slot === 'W')).toBe(true);

    const viewAfterW = world.getWorldView();
    const heroAfterW = viewAfterW.units.find((u) => u.id === heroId)!;
    const towerAfterW = viewAfterW.units.find((u) => u.id === tower.id)!;
    expect(heroAfterW.shield).toBeCloseTo(expectedSelfShield, 3);
    expect(towerAfterW.shield).toBeCloseTo(expectedSelfShield * IRONWALL_W_TOWER_SHIELD_RATIO, 3);
    expect(heroSystem.getIronwallSnapshot(heroId).towerShieldShareActive).toBe(true);
    expect(heroSystem.getIronwallSnapshot(heroId).lastSharedTowerId).toBe(tower.id);

    let towerShieldBlocked = 0;
    for (let i = 0; i < Math.round(3.0 * SIM_TICK_RATE); i += 1) {
      const evs = world.step();
      for (const ev of evs) {
        if (ev.type === 'damage' && ev.targetId === tower.id && ev.blocked > 0) {
          towerShieldBlocked += ev.blocked;
        }
      }
      if (towerShieldBlocked > 0) {
        break;
      }
    }
    expect(towerShieldBlocked).toBeGreaterThan(0);
  });

  it('triggers passive 10-stack rock shockwave while shielded in real SimWorld with zero recursion', () => {
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: withTestWorldSetup(heroSystem, { targetLevel: 4 }), // Lv4 rank-2 W shield for tanking 10 hits cleanly
    });

    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'start_wave_early' });

    const firstEnemy = advanceUntilEnemyWithin(world, heroId, 95);
    expect(firstEnemy).not.toBeNull();

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();

    let shieldedHitsTaken = 0;
    let maxStacksObserved = 0;
    let shockwaveTriggered = false;
    let shockwaveDamageCount = 0;

    for (let i = 0; i < 20 * SIM_TICK_RATE; i += 1) {
      const viewBefore = world.getWorldView();
      const heroBefore = viewBefore.units.find((u) => u.id === heroId)!;
      if (!heroBefore.alive) break;

      if (
        heroBefore.skillCooldownTicks &&
        heroBefore.skillCooldownTicks.W === 0 &&
        heroBefore.mana >= 60
      ) {
        world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
      }
      const enemies = viewBefore.units.filter((u) => u.alive && u.team === 'enemy');
      if (enemies.length > 0) {
        let nearest = enemies[0]!;
        let bestD = Math.hypot(
          nearest.pos.x - heroBefore.pos.x,
          nearest.pos.y - heroBefore.pos.y,
        );
        for (const e of enemies) {
          const d = Math.hypot(e.pos.x - heroBefore.pos.x, e.pos.y - heroBefore.pos.y);
          if (d < bestD) {
            bestD = d;
            nearest = e;
          }
        }
        if (bestD > 65) {
          const dx = nearest.pos.x - heroBefore.pos.x;
          const dy = nearest.pos.y - heroBefore.pos.y;
          world.enqueueCommand({ type: 'move', heroId, dir: { x: dx / bestD, y: dy / bestD } });
        } else {
          world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
        }
      }

      const evs = world.step();
      const viewAfter = world.getWorldView();
      const snap = heroSystem.getIronwallSnapshot(heroId);

      for (const ev of evs) {
        if (ev.type === 'damage' && ev.targetId === heroId && ev.blocked > 0) {
          shieldedHitsTaken += 1;
        }
      }
      if (snap.rockStacks > maxStacksObserved) {
        maxStacksObserved = snap.rockStacks;
      }

      const shockZone = viewAfter.zones.find(
        (z) =>
          z.label === '磐岩承压' &&
          z.radius === IRONWALL_PASSIVE_SHOCKWAVE_RADIUS &&
          z.color === IRONWALL_SIGNATURE_COLOR,
      );
      if (shockZone) {
        shockwaveTriggered = true;
        shockwaveDamageCount = evs.filter(
          (e) => e.type === 'damage' && e.sourceId === heroId,
        ).length;
        expect(snap.rockStacks).toBe(0);
        expect(snap.passiveDrPercent).toBe(0);
        expect(snap.shockwaveFlashRemainingSeconds).toBeGreaterThan(0);
        const heroAfter = viewAfter.units.find((u) => u.id === heroId)!;
        expect(heroAfter.shield).toBeGreaterThan(0);
        break;
      }
    }

    expect(shieldedHitsTaken).toBeGreaterThanOrEqual(1);
    expect(maxStacksObserved).toBeGreaterThanOrEqual(8);
    expect(shockwaveTriggered).toBe(true);
    expect(shockwaveDamageCount).toBeGreaterThanOrEqual(1);

    // Deterministic replay parity on pure unmodified Wave-1 SimWorld shockwave run
    const replayLog = world.getReplayLog();
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      replayLog,
      world.getWorldView().tick,
      withTestWorldSetup(replaySystem, { targetLevel: 4 }),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(world.getWorldView()),
    );
    expect(replaySystem.getIronwallSnapshot(heroId)).toEqual(
      heroSystem.getIronwallSnapshot(heroId),
    );
  });

  it('executes Lv12 Q, E (28% armor_shred), and R (root, 7 periodic tremors, 50% gold detonation + 35% slow) in SimWorld with exact runReplay + computeWorldDigest parity', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: WorldTestHookOptions = {
      targetLevel: 12,
      // Scale M0 Wave 1 minions to Wave-12-appropriate durability/armor so they survive Q + R's 40% burst & tremors through Lv12 detonation
      scaleEnemies: { maxHp: 2200, armor: 40 },
    };
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: withTestWorldSetup(heroSystem, setupOpts),
    });

    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'start_wave_early' });

    const enemy = advanceUntilEnemyWithin(world, heroId, 240);
    expect(enemy).not.toBeNull();

    // 1) Cast Q (裂垣震步) toward the enemy squad -> dash + gather + visual slam ring
    const heroBeforeQ = world.getWorldView().units.find((u) => u.id === heroId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: enemy!.pos,
    });
    const qEvents = world.step();
    const heroAfterQ = world.getWorldView().units.find((u) => u.id === heroId)!;
    expect(qEvents.some((e) => e.type === 'skill_cast' && e.slot === 'Q')).toBe(true);
    expect(
      Math.hypot(heroAfterQ.pos.x - heroBeforeQ.pos.x, heroAfterQ.pos.y - heroBeforeQ.pos.y),
    ).toBeGreaterThan(150);
    expect(world.getWorldView().zones.some((z) => z.label === '裂垣震步')).toBe(true);

    // 2) Cast E (战吼聚潮) -> verify Rank-2 28% flat armor_shred (40 * 0.28 = 11.2) on armored enemies
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E' });
    const eEvents = world.step();
    expect(eEvents.some((e) => e.type === 'skill_cast' && e.slot === 'E')).toBe(true);
    const viewAfterE = world.getWorldView();
    const shreddedEnemy = viewAfterE.units.find(
      (u) =>
        u.alive &&
        u.team === 'enemy' &&
        u.statuses.some((s) => s.kind === 'armor_shred' && s.sourceId === heroId),
    );
    expect(shreddedEnemy).toBeDefined();
    const shredStatus = shreddedEnemy!.statuses.find(
      (s) => s.kind === 'armor_shred' && s.sourceId === heroId,
    )!;
    expect(shredStatus.magnitude).toBeCloseTo(40 * IRONWALL_E_ARMOR_SHRED_RATIOS[1]!, 5);

    // 3) Cast Lv12 R (千钧封岳) -> immediate 40% damage + root + pure visual ring
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R' });
    const rCastEvents = world.step();
    expect(rCastEvents.some((e) => e.type === 'skill_cast' && e.slot === 'R')).toBe(true);
    expect(rCastEvents.some((e) => e.type === 'damage' && e.sourceId === heroId)).toBe(true);

    const viewAfterR = world.getWorldView();
    const sealZone = viewAfterR.zones.find((z) => z.label === '千钧封岳');
    expect(sealZone).toBeDefined();
    expect(sealZone?.color).toBe(IRONWALL_SIGNATURE_COLOR);
    expect(sealZone?.dps).toBeUndefined();
    expect(sealZone?.detonateDamage).toBeUndefined();
    expect(heroSystem.getIronwallSnapshot(heroId).activeSealRings).toBe(1);

    // Track rooted survivors to prove root freezes their movement in SimWorld
    const rootedSnapshots = viewAfterR.units
      .filter((u) => u.alive && u.team === 'enemy' && u.statuses.some((s) => s.kind === 'root'))
      .map((u) => ({ id: u.id, pos: { ...u.pos } }));
    expect(rootedSnapshots.length).toBeGreaterThanOrEqual(1);

    // Step 25 ticks -> rooted survivors must remain pinned at exact coordinates
    for (let i = 0; i < 25; i += 1) {
      world.step();
    }
    const viewMidRoot = world.getWorldView();
    let checkedStillRooted = 0;
    for (const snap of rootedSnapshots) {
      const u = viewMidRoot.units.find((unit) => unit.id === snap.id);
      if (u && u.alive && u.statuses.some((s) => s.kind === 'root')) {
        expect(u.pos.x).toBeCloseTo(snap.pos.x, 4);
        expect(u.pos.y).toBeCloseTo(snap.pos.y, 4);
        checkedStillRooted += 1;
      }
    }
    expect(checkedStillRooted).toBeGreaterThanOrEqual(1);

    // Step the remaining 203 ticks (total = 228 ticks = 3.8s) -> verify periodic tremors + exact Lv12 detonation + 35% slow + gold ring!
    let detonateZoneTick: number | null = null;
    let detonationDamageSeen = false;
    let detonationSlowSeen = false;
    for (let i = 0; i < 205; i += 1) {
      const evs = world.step();
      const curView = world.getWorldView();
      const detZone = curView.zones.find(
        (z) => z.label === '千钧引爆' && z.color === IRONWALL_ACCENT_COLOR,
      );
      if (detZone && detonateZoneTick === null) {
        detonateZoneTick = curView.tick;
        detonationDamageSeen = evs.some(
          (e) => e.type === 'damage' && e.sourceId === heroId && e.amount > 0,
        );
        detonationSlowSeen = curView.units.some(
          (u) =>
            u.alive &&
            u.team === 'enemy' &&
            u.statuses.some(
              (s) =>
                s.kind === 'slow' &&
                s.sourceId === heroId &&
                Math.abs(s.magnitude - IRONWALL_R_DETONATE_SLOW_MAGNITUDE) < 1e-6,
            ),
        );
      }
    }

    expect(detonateZoneTick).not.toBeNull();
    expect(detonationDamageSeen).toBe(true);
    expect(detonationSlowSeen).toBe(true);
    expect(heroSystem.getIronwallSnapshot(heroId).activeSealRings).toBe(0);

    // 4) Full-world deterministic replay parity check via runReplay + computeWorldDigest
    const replayLog = world.getReplayLog();
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      replayLog,
      world.getWorldView().tick,
      withTestWorldSetup(replaySystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(world.getWorldView()),
    );
    expect(replaySystem.getIronwallSnapshot(heroId)).toEqual(
      heroSystem.getIronwallSnapshot(heroId),
    );
  });

  it('[Audit P0-2 & P2-8] Ironwall E/R and ember_heart aura do not pull dormant neutral Woodland Beasts across lanes, and lastTauntCount expires after taunt ends', () => {
    const heroSystem = createHeroSystem();
    let placedAndTested = false;
    let placedTick = -1;
    let tauntTested = false;
    let peakTauntCount = 0;
    let beastId = -1;
    let beastMaxHp = 0;

    const world = new SimWorld({
      seed: 6606,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'ironwall'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave' && ctx.world.wave < 6) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
            }
            return undefined;
          }
          if (!placeAndTestDormantBeast(ctx)) return heroSystem.hooks.onHeroTick?.(ctx, hero);
          // Hold Ironwall at 155px from beast for 75 ticks (> 1.0s) so ember_heart pulses twice next to the dormant beast before teleporting to test E taunt expiry!
          if (hero.isPlayer && placedAndTested && !tauntTested && ctx.world.tick >= placedTick + 75) {
            const realEnemy = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
            );
            if (realEnemy) {
              tauntTested = true;
              hero.pos = { x: realEnemy.pos.x, y: realEnemy.pos.y + 60 };
              hero.mana = hero.maxMana;
              if (hero.skillCooldownTicks) hero.skillCooldownTicks.E = 0;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E');
              peakTauntCount = heroSystem.getIronwallSnapshot(hero.id).lastTauntCount;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    function placeAndTestDormantBeast(ctx: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[0]): boolean {
      if (placedAndTested) return true;
      if (ctx.world.wave !== 6 || ctx.world.phase !== 'wave') return false;
      const beast = ctx.world.units.find((u) => u.alive && u.kind === 'beast' && u.team === 'neutral');
      if (!beast) return false;
      placedAndTested = true;
      placedTick = ctx.world.tick;
      beastId = beast.id;
      beastMaxHp = beast.maxHp;

      const player = ctx.getUnit(ctx.world.playerHeroId)!;
      while ((player.level ?? 1) < 6) {
        heroSystem.grantXp(player, getXpToNextLevel(player.level ?? 1), ctx);
      }
      player.items = ['ember_heart'];
      player.hp = player.maxHp;
      player.mana = player.maxMana;
      // Stand 155px from beast (> 115px lair proximity, inside 165px ember_heart & 220px E & 300px R!)
      player.pos = { x: beast.pos.x - 155, y: beast.pos.y };

      // Cast player E (220px) & R (300px) -> must skip dormant neutral beast!
      heroSystem.hooks.onHeroSkillCast?.(ctx, player, 'E');
      heroSystem.hooks.onHeroSkillCast?.(ctx, player, 'R');

      // Companion Ironwall standing 200px away on side lane casting R -> must also skip dormant neutral beast!
      const comp = ctx.world.units.find((u) => u.kind === 'hero' && !u.isPlayer && u.heroId === 'ironwall');
      if (comp) {
        const liveComp = ctx.getUnit(comp.id)!;
        while ((liveComp.level ?? 1) < 6) {
          heroSystem.grantXp(liveComp, getXpToNextLevel(liveComp.level ?? 1), ctx);
        }
        liveComp.pos = { x: beast.pos.x + 200, y: beast.pos.y };
        liveComp.mana = liveComp.maxMana;
        heroSystem.hooks.onHeroSkillCast?.(ctx, liveComp, 'R');
      }
      return true;
    }

    for (let t = 0; t < 35000; t += 1) {
      const v = world.getReadOnlyWorldView();
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
      if (placedAndTested) {
        // Step 4 full seconds (240 ticks): 75 ticks next to beast (2 ember_heart pulses) + >120 ticks for Lv6 2.0s E taunt to expire!
        for (let k = 0; k < 4 * SIM_TICK_RATE; k += 1) {
          world.step();
        }
        break;
      }
    }

    expect(placedAndTested).toBe(true);
    expect(tauntTested).toBe(true);
    expect(peakTauntCount).toBeGreaterThanOrEqual(1);
    const beastAfter = world.getWorldView().units.find((u) => u.id === beastId)!;
    expect(beastAfter.alive).toBe(true);
    expect(beastAfter.hp).toBe(beastMaxHp);
    expect(beastAfter.statuses.some((s) => s.kind === 'taunt' || s.kind === 'root')).toBe(false);

    // Verify lastTauntCount actually rose >= 1 on real enemy and expired cleanly to 0 after taunt duration ends
    const iwId = world.getWorldView().playerHeroId;
    const snapExpired = heroSystem.getIronwallSnapshot(iwId);
    expect(snapExpired.lastTauntCount).toBe(0);
  });

  it('[R4-CROSS-1] excludes zero-damage invulnerable/returning targets from Ironwall Q 3-hit CD refund, Q gather pull, and E lastTauntCount/shred', () => {
    const heroSystem = createHeroSystem();
    let tested = false;
    let qHitCount = -1;
    let qRefunded = true;
    let invulnPosBeforeQ: Array<{ x: number; y: number }> = [];
    let invulnPosAfterQ: Array<{ x: number; y: number }> = [];
    let eTauntCount = -1;
    let invulnHostileStatusesAfterE = -1;

    const world = new SimWorld({
      seed: 6631,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !tested) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length >= 3) {
              while ((hero.level ?? 1) < 2) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              const realTarget = ctx.getUnit(enemies[0]!.id)!;
              const invuln1 = ctx.getUnit(enemies[1]!.id)!;
              const invuln2 = ctx.getUnit(enemies[2]!.id)!;
              for (const u of enemies.slice(3)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }

              // Place all 3 tightly along Ironwall's northward Q corridor & E warcry radius
              const baseX = hero.pos.x;
              const baseY = hero.pos.y - 90;
              realTarget.pos = { x: baseX, y: baseY };
              realTarget.maxHp = 2000;
              realTarget.hp = 2000;
              invuln1.pos = { x: baseX - 24, y: baseY - 20 };
              invuln2.pos = { x: baseX + 24, y: baseY - 20 };
              for (const inv of [invuln1, invuln2]) {
                ctx.applyStatus(inv.id, {
                  kind: 'invulnerable',
                  sourceId: inv.id,
                  remainingTicks: 180,
                  magnitude: 1,
                });
              }

              invulnPosBeforeQ = [
                { x: invuln1.pos.x, y: invuln1.pos.y },
                { x: invuln2.pos.x, y: invuln2.pos.y },
              ];
              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: baseX, y: baseY - 120 });
              const snapQ = heroSystem.getIronwallSnapshot(hero.id);
              qHitCount = snapQ.lastQHitCount;
              qRefunded = snapQ.lastQRefunded;
              invulnPosAfterQ = [
                { x: invuln1.pos.x, y: invuln1.pos.y },
                { x: invuln2.pos.x, y: invuln2.pos.y },
              ];

              // Now cast E right next to all 3 -> only the 1 non-invulnerable target should be counted & taunted/shredded!
              hero.pos = { x: baseX, y: baseY };
              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E');
              eTauntCount = heroSystem.getIronwallSnapshot(hero.id).lastTauntCount;
              invulnHostileStatusesAfterE = [invuln1, invuln2].reduce(
                (acc, u) =>
                  acc +
                  u.statuses.filter((s) => s.kind === 'taunt' || s.kind === 'armor_shred').length,
                0,
              );
              tested = true;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      world.step();
      if (tested) break;
    }

    expect(tested).toBe(true);
    expect(qHitCount).toBe(1);
    expect(qRefunded).toBe(false);
    expect(invulnPosAfterQ[0]!.x).toBeCloseTo(invulnPosBeforeQ[0]!.x, 3);
    expect(invulnPosAfterQ[0]!.y).toBeCloseTo(invulnPosBeforeQ[0]!.y, 3);
    expect(invulnPosAfterQ[1]!.x).toBeCloseTo(invulnPosBeforeQ[1]!.x, 3);
    expect(invulnPosAfterQ[1]!.y).toBeCloseTo(invulnPosBeforeQ[1]!.y, 3);
    expect(eTauntCount).toBe(1);
    expect(invulnHostileStatusesAfterE).toBe(0);
  });

  it('matches Q/W/E/R 1:1 tactical previews with live SimWorld execution and drives deterministic 3-beat Lv12 R zones with exact replay parity', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: WorldTestHookOptions = {
      targetLevel: 12,
      scaleEnemies: { maxHp: 2600, armor: 35 },
    };
    const world = new SimWorld({
      seed: 20261130,
      mode: 'm0_single_lane',
      heroIds: ['ironwall'],
      hooks: withTestWorldSetup(heroSystem, setupOpts),
    });

    const initialView = world.getWorldView();
    const heroId = initialView.playerHeroId;
    const tower = initialView.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;
    moveHeroTo(world, heroId, { x: tower.pos.x, y: tower.pos.y - 110 });
    world.enqueueCommand({ type: 'start_wave_early' });

    // Wait until at least 3 enemy minions converge near Ironwall inside Q/R reach
    let converged = false;
    for (let i = 0; i < 30 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const h = v.units.find((u) => u.id === heroId)!;
      const nearby = v.units.filter(
        (u) =>
          u.alive &&
          u.team === 'enemy' &&
          Math.hypot(u.pos.x - h.pos.x, u.pos.y - h.pos.y) <= 210,
      );
      if (nearby.length >= 3) {
        converged = true;
        break;
      }
    }
    expect(converged).toBe(true);

    // 1) W preview vs live W tower-shield share
    const viewBeforeW = world.getWorldView();
    const heroBeforeW = viewBeforeW.units.find((u) => u.id === heroId)!;
    const wPrev = computeIronwallWPreview(heroBeforeW, viewBeforeW.units);
    expect(wPrev.canCast).toBe(true);
    expect(wPrev.sharedTowerId).toBe(tower.id);
    expect(wPrev.sharedTowerShield).toBeCloseTo(
      wPrev.selfShield * IRONWALL_W_TOWER_SHIELD_RATIO,
      4,
    );

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    const snapW = heroSystem.getIronwallSnapshot(heroId);
    expect(snapW.towerShieldShareActive).toBe(true);
    expect(snapW.lastSharedTowerId).toBe(wPrev.sharedTowerId);
    expect(snapW.lastSharedTowerShieldAmount).toBe(Math.round(wPrev.sharedTowerShield));
    expect(snapW.towerShieldShareRemainingSeconds).toBeGreaterThan(3.0);

    // 2) Q preview vs live Q (>=3 hits -> gold '裂垣返冷' zone + qRefundFlashRemainingSeconds)
    const viewBeforeQ = world.getWorldView();
    const heroBeforeQ = viewBeforeQ.units.find((u) => u.id === heroId)!;
    const aimTarget = { x: heroBeforeQ.pos.x, y: heroBeforeQ.pos.y - 240 };
    const qPrev = computeIronwallQPreview(
      heroBeforeQ,
      viewBeforeQ.units,
      aimTarget,
      viewBeforeQ.mapWidth,
      viewBeforeQ.mapHeight,
    );
    expect(qPrev.canCast).toBe(true);
    expect(qPrev.hitTargetIds.length).toBeGreaterThanOrEqual(3);
    expect(qPrev.willRefundCd).toBe(true);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: aimTarget });
    world.step();
    const viewAfterQ = world.getWorldView();
    const snapQ = heroSystem.getIronwallSnapshot(heroId);
    expect(snapQ.lastQHitCount).toBe(qPrev.hitTargetIds.length);
    expect(snapQ.lastQRefunded).toBe(true);
    expect(snapQ.qRefundFlashRemainingSeconds).toBeGreaterThan(2.0);
    expect(viewAfterQ.zones.some((z) => z.label === '裂垣返冷')).toBe(true);

    // 3) E preview vs live E taunt count & countdown
    const viewBeforeE = world.getWorldView();
    const heroBeforeE = viewBeforeE.units.find((u) => u.id === heroId)!;
    const ePrev = computeIronwallEPreview(heroBeforeE, viewBeforeE.units);
    expect(ePrev.canCast).toBe(true);
    expect(ePrev.tauntTargetIds.length).toBeGreaterThanOrEqual(1);
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E' });
    world.step();
    const snapE = heroSystem.getIronwallSnapshot(heroId);
    expect(snapE.lastTauntCount).toBe(ePrev.tauntTargetIds.length);
    expect(snapE.tauntRemainingSeconds).toBeGreaterThan(2.5);

    // 4) R preview vs live 3-beat R lifecycle: '千钧封岳' -> 7x '千钧震波' -> '千钧引爆'
    const viewBeforeR = world.getWorldView();
    const heroBeforeR = viewBeforeR.units.find((u) => u.id === heroId)!;
    const rPrev = computeIronwallRPreview(heroBeforeR, viewBeforeR.units);
    expect(rPrev.canCast).toBe(true);
    expect(rPrev.detonatesOnExpire).toBe(true);
    expect(rPrev.rootTargetIds.length).toBeGreaterThanOrEqual(1);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R' });
    world.step();
    const snapR0 = heroSystem.getIronwallSnapshot(heroId);
    expect(snapR0.activeSealRings).toBe(1);
    expect(snapR0.sealRingRootedCount).toBe(rPrev.rootTargetIds.length);
    expect(snapR0.sealRingDetonatesOnExpire).toBe(true);
    expect(snapR0.sealRingTotalDurationSeconds).toBeCloseTo(3.8, 2);

    const seenTremorZoneIds = new Set<number>();
    let detonateSeen = false;
    let peakDetonateHits = 0;
    for (let t = 0; t < 232; t += 1) {
      world.step();
      const curView = world.getWorldView();
      for (const z of curView.zones) {
        if (z.label === '千钧震波') {
          seenTremorZoneIds.add(z.id);
        }
        if (z.label === '千钧引爆') {
          detonateSeen = true;
          const snapDet = heroSystem.getIronwallSnapshot(heroId);
          peakDetonateHits = Math.max(peakDetonateHits, snapDet.lastRDetonateHitCount ?? 0);
        }
      }
    }

    expect(seenTremorZoneIds.size).toBe(7);
    expect(detonateSeen).toBe(true);
    expect(peakDetonateHits).toBeGreaterThanOrEqual(1);
    expect(heroSystem.getIronwallSnapshot(heroId).rDetonateFlashRemainingSeconds).toBeGreaterThan(2.5);

    // Deterministic replay digest + snapshot parity
    const replayLog = world.getReplayLog();
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      replayLog,
      world.getWorldView().tick,
      withTestWorldSetup(replaySystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(world.getWorldView()),
    );
    expect(replaySystem.getIronwallSnapshot(heroId)).toEqual(
      heroSystem.getIronwallSnapshot(heroId),
    );
  });
});
