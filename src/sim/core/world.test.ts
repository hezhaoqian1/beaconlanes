import { describe, expect, it } from 'vitest';
import type { HeroDefinition, HeroModuleHooks, SimEvent, UnitState } from '../contracts.ts';
import {
  BEACON_POS,
  clampToPlayableBounds,
  getLaneWaypointsForTeam,
  HERO_SPAWN_POS,
  LANE_HALF_WIDTH,
  M0_TOWER_POS,
} from '../lanes/map.ts';
import { createBeacon, createMinion, createTempVanguardHero, createTower } from '../lanes/units.ts';
import { SimWorld } from './world.ts';

function stepMany(world: SimWorld, ticks: number): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    all.push(...world.step());
  }
  return all;
}

function getHero(world: SimWorld): UnitState {
  const view = world.getWorldView();
  const hero = view.units.find((u) => u.id === view.playerHeroId);
  if (!hero) throw new Error('Player hero not found');
  return hero;
}

function getTower(world: SimWorld): UnitState {
  const view = world.getWorldView();
  const tower = view.units.find((u) => u.kind === 'tower');
  if (!tower) throw new Error('Tower not found');
  return tower;
}

describe('map & unit factories', () => {
  it('clamps coordinates cleanly for m0_single_lane and standard_three_lane and reverses ally waypoints', () => {
    const clampedM0 = clampToPlayableBounds({ x: 0, y: 2000 }, 18, 'm0_single_lane');
    expect(clampedM0.x).toBe(600 - LANE_HALF_WIDTH + 18);
    expect(clampedM0.y).toBe(1680 - 18);

    const clamped3 = clampToPlayableBounds({ x: -100, y: 9999 }, 20, 'standard_three_lane');
    expect(clamped3.x).toBe(60);
    expect(clamped3.y).toBe(1800 - 60);

    const enemyMid = getLaneWaypointsForTeam('mid', 'enemy');
    const allyMid = getLaneWaypointsForTeam('mid', 'ally');
    expect(enemyMid[0]).toEqual({ x: 600, y: 140 });
    expect(allyMid[0]).toEqual({ x: 600, y: 1620 });
    expect(allyMid[allyMid.length - 1]).toEqual({ x: 600, y: 140 });
  });

  it('creates beacon, towers across tiers, scaled minions, and temp vanguard hero with expected stats', () => {
    const beacon = createBeacon(1);
    expect(beacon.maxHp).toBe(2500);
    expect(beacon.pos).toEqual(BEACON_POS);

    const outer = createTower(2, 'mid', 'outer', M0_TOWER_POS);
    const wall = createTower(3, 'left', 'wall', { x: 200, y: 900 });
    const inner = createTower(4, 'right', 'inner', { x: 1000, y: 1300 });
    expect(outer.maxHp).toBe(1200);
    expect(outer.attackRange).toBe(260);
    expect(wall.maxHp).toBeGreaterThan(outer.maxHp);
    expect(inner.maxHp).toBeGreaterThan(wall.maxHp);

    const scaledEnemy = createMinion(5, 'enemy', 'mid', 'ranged', { x: 600, y: 140 }, 1.5);
    expect(scaledEnemy.maxHp).toBeCloseTo(92 * 1.5, 6);
    expect(scaledEnemy.attackDamage).toBeCloseTo(18 * 1.5, 6);
    expect(scaledEnemy.bountyGold).toBe(18);
    expect(scaledEnemy.bountyXp).toBe(28);

    const hero = createTempVanguardHero(6, HERO_SPAWN_POS);
    expect(hero.skillRanks).toEqual({ Q: 1, W: 1, E: 1, R: 1 });
    expect(hero.isPlayer).toBe(true);
    expect(hero.maxHp).toBe(680);
    expect(hero.maxMana).toBe(300);
  });
});

describe('SimWorld M0 single-lane simulation', () => {
  it('starts in 4s prep, transitions to wave 1 automatically or via start_wave_early, and minions clash & die', () => {
    const autoWorld = new SimWorld({ seed: 1001, mode: 'm0_single_lane' });
    expect(autoWorld.getWorldView().phase).toBe('prep');
    expect(autoWorld.getWorldView().phaseRemainingTicks).toBe(240);
    expect(autoWorld.getWorldView().maxWaves).toBe(5);

    stepMany(autoWorld, 239);
    expect(autoWorld.getWorldView().phase).toBe('prep');
    const transitionEvents = autoWorld.step();
    expect(autoWorld.getWorldView().phase).toBe('wave');
    expect(transitionEvents.some((e) => e.type === 'phase_change' && e.phase === 'wave')).toBe(true);

    // Early start test + full mid-lane minion clash
    const world = new SimWorld({ seed: 1001, mode: 'm0_single_lane' });
    world.enqueueCommand({ type: 'start_wave_early' });
    const startEvents = world.step();
    expect(startEvents.some((e) => e.type === 'phase_change' && e.phase === 'wave')).toBe(true);

    const initialUnits = world.getWorldView().units;
    expect(initialUnits.filter((u) => u.kind === 'minion' && u.team === 'ally')).toHaveLength(3);
    const enemyMinions = initialUnits.filter((u) => u.kind === 'minion' && u.team === 'enemy');
    expect(enemyMinions.length).toBeGreaterThanOrEqual(4);
    expect(enemyMinions.length).toBeLessThanOrEqual(5);

    // Run 16 seconds so minions march from y=140 and y=1510, clash, deal damage, and kill each other
    const events = stepMany(world, 960);
    const damageEvents = events.filter((e) => e.type === 'damage');
    const killEvents = events.filter((e) => e.type === 'kill');

    expect(damageEvents.length).toBeGreaterThan(20);
    expect(killEvents.length).toBeGreaterThan(0);
    expect(world.getWorldView().economy.kills).toBeGreaterThan(0);
  });

  it('awards +50% bonus gold and increments lastHits on player last-hit vs base gold on non-player kill', () => {
    let executedLastHit = false;
    let executedNonPlayerKill = false;

    const hooks: HeroModuleHooks = {
      onHeroTick(ctx, hero) {
        const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
        if (!executedLastHit && enemies.length >= 2) {
          executedLastHit = true;
          const target = enemies[0];
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: 5000,
            damageType: 'true',
          });
        } else if (executedLastHit && !executedNonPlayerKill && enemies.length >= 1) {
          executedNonPlayerKill = true;
          const tower = ctx.world.units.find((u) => u.kind === 'tower')!;
          const target = enemies[0];
          ctx.applyDamage({
            sourceId: tower.id,
            targetId: target.id,
            amount: 5000,
            damageType: 'true',
          });
        }
      },
    };

    const world = new SimWorld({ seed: 42, mode: 'm0_single_lane', hooks });
    world.enqueueCommand({ type: 'start_wave_early' });
    const events = stepMany(world, 3);

    const kills = events.filter((e) => e.type === 'kill');
    expect(kills).toHaveLength(2);

    const playerKill = kills[0];
    const towerKill = kills[1];
    expect(playerKill.isLastHitByPlayer).toBe(true);
    // Melee bounty 14 -> +50% = 21; Ranged bounty 18 -> +50% = 27
    expect([21, 27]).toContain(playerKill.goldAwarded);

    expect(towerKill.isLastHitByPlayer).toBe(false);
    expect([14, 18]).toContain(towerKill.goldAwarded);

    expect(world.getWorldView().economy.lastHits).toBe(1);
    expect(world.getWorldView().economy.kills).toBe(2);
  });

  it('acquires and shoots incoming enemy minions within outer tower range and supports repair_tower', () => {
    const world = new SimWorld({ seed: 77, mode: 'm0_single_lane' });
    const tower = getTower(world);
    const hero = getHero(world);

    // Move hero back near beacon so tower handles incoming minions cleanly
    world.enqueueCommand({ type: 'start_wave_early' });
    world.enqueueCommand({ type: 'move', heroId: hero.id, dir: { x: 0, y: 1 } });

    let towerFired = false;
    let towerHitEnemy = false;

    for (let t = 0; t < 1200; t++) {
      const events = world.step();
      const view = world.getWorldView();
      if (view.projectiles.some((p) => p.sourceId === tower.id && p.speed === 680)) {
        towerFired = true;
      }
      if (events.some((e) => e.type === 'damage' && e.sourceId === tower.id)) {
        towerHitEnemy = true;
        break;
      }
    }

    expect(towerFired).toBe(true);
    expect(towerHitEnemy).toBe(true);

    // Test repair_tower via hook damaging the tower
    let damagedOnce = false;
    const repairWorld = new SimWorld({
      seed: 78,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx) {
          if (!damagedOnce) {
            damagedOnce = true;
            const tw = ctx.world.units.find((u) => u.kind === 'tower')!;
            ctx.applyDamage({
              sourceId: tw.id,
              targetId: tw.id,
              amount: 500,
              damageType: 'true',
            });
          }
        },
      },
    });
    repairWorld.step();
    const damagedTower = getTower(repairWorld);
    expect(damagedTower.hp).toBe(700);
    const goldBefore = repairWorld.getWorldView().economy.gold;

    repairWorld.enqueueCommand({ type: 'repair_tower', towerId: damagedTower.id });
    const healEvents = repairWorld.step();
    expect(getTower(repairWorld).hp).toBe(1050);
    expect(repairWorld.getWorldView().economy.gold).toBe(goldBefore - 60);
    expect(healEvents.some((e) => e.type === 'heal' && e.targetId === damagedTower.id)).toBe(true);
  });

  it('enforces M0 lane bounds for hero WASD movement and stops cleanly on zero direction', () => {
    const world = new SimWorld({ seed: 55, mode: 'm0_single_lane' });
    const hero0 = getHero(world);

    // Move right for 2 seconds (480px > half lane width 155px)
    world.enqueueCommand({ type: 'move', heroId: hero0.id, dir: { x: 1, y: 0 } });
    stepMany(world, 120);

    const atRightWall = getHero(world);
    const expectedMaxX = 600 + LANE_HALF_WIDTH - atRightWall.radius;
    expect(atRightWall.pos.x).toBeCloseTo(expectedMaxX, 4);
    expect(atRightWall.pos.y).toBeCloseTo(hero0.pos.y, 4);

    // Snapshot isolation check: hero0 was NOT mutated in-place
    expect(hero0.pos.x).toBe(HERO_SPAWN_POS.x);

    // Stop moving with {0, 0}
    world.enqueueCommand({ type: 'move', heroId: hero0.id, dir: { x: 0, y: 0 } });
    stepMany(world, 10);
    const stopped = getHero(world);
    expect(stopped.pos.x).toBeCloseTo(expectedMaxX, 4);
    expect(stopped.vel).toEqual({ x: 0, y: 0 });

    // Diagonal movement normalizes vector length (speed 240/60 = 4px/tick)
    world.enqueueCommand({ type: 'move', heroId: hero0.id, dir: { x: -1, y: -1 } });
    world.step();
    const afterDiag = getHero(world);
    const movedDist = Math.hypot(afterDiag.pos.x - stopped.pos.x, afterDiag.pos.y - stopped.pos.y);
    expect(movedDist).toBeCloseTo(240 / 60, 4);
  });

  it('casts Q, W, E, R with mana/cooldown enforcement and delayed R meteor detonation + root', () => {
    const world = new SimWorld({ seed: 99, mode: 'm0_single_lane' });
    const hero = getHero(world);

    // Cast Q: 35 mana, 4.5s (270 tick) CD, spawns 0x4de0d0 zone
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'Q',
      targetPos: { x: 600, y: 1200 },
    });
    const qEvents = world.step();
    const afterQ = getHero(world);
    expect(qEvents.some((e) => e.type === 'skill_cast' && e.slot === 'Q')).toBe(true);
    expect(afterQ.mana).toBeCloseTo(300 - 35, 3);
    expect(afterQ.skillCooldownTicks?.Q).toBe(270);
    expect(world.getWorldView().zones.some((z) => z.color === 0x4de0d0)).toBe(true);

    // Immediate re-cast of Q during cooldown must be rejected
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'Q',
      targetPos: { x: 600, y: 1200 },
    });
    const rejectedQ = world.step();
    expect(rejectedQ.some((e) => e.type === 'skill_cast' && e.slot === 'Q')).toBe(false);

    // Cast W: 40 mana, 140 shield + 0.25 haste for 180 ticks
    world.enqueueCommand({ type: 'cast_skill', heroId: hero.id, slot: 'W' });
    const wEvents = world.step();
    const afterW = getHero(world);
    expect(wEvents.some((e) => e.type === 'skill_cast' && e.slot === 'W')).toBe(true);
    expect(afterW.shield).toBe(140);
    expect(afterW.statuses.some((s) => s.kind === 'haste' && s.magnitude === 0.25)).toBe(true);
    expect(afterW.skillCooldownTicks?.W).toBe(480);

    // Cast E: dashes up to 220px toward target and stays within lane bounds
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'E',
      targetPos: { x: 600, y: 900 },
    });
    const eEvents = world.step();
    const afterE = getHero(world);
    expect(eEvents.some((e) => e.type === 'skill_cast' && e.slot === 'E')).toBe(true);
    expect(afterW.pos.y - afterE.pos.y).toBeCloseTo(220, 4);
    expect(world.getWorldView().zones.some((z) => z.color === 0xf2b84b)).toBe(true);

    // Test R meteor delayed detonation and root on a high-HP surviving enemy!
    let buffedEnemy = false;
    const rWorld = new SimWorld({
      seed: 101,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, h) {
          if (!buffedEnemy && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.maxHp = 2000;
              liveEnemy.hp = 2000;
              liveEnemy.pos = { x: h.pos.x, y: h.pos.y - 220 };
              liveEnemy.moveSpeed = 0; // Keep inside meteor zone for deterministic verification
              buffedEnemy = true;
            }
          }
        },
      },
    });
    rWorld.enqueueCommand({ type: 'start_wave_early' });
    rWorld.step(); // tick 1: wave starts & hook positions buffed enemy at hero.y - 220

    const rHero = getHero(rWorld);
    const meteorPos = { x: rHero.pos.x, y: rHero.pos.y - 220 };
    rWorld.enqueueCommand({
      type: 'cast_skill',
      heroId: rHero.id,
      slot: 'R',
      targetPos: meteorPos,
    });
    const castREvents = rWorld.step();
    expect(castREvents.some((e) => e.type === 'skill_cast' && e.slot === 'R')).toBe(true);
    expect(
      rWorld
        .getWorldView()
        .zones.some((z) => z.color === 0xffa630 && z.remainingTicks === 28 && z.detonateRootTicks === 72),
    ).toBe(true);

    // 27 ticks later: meteor has NOT detonated yet
    const preEvents = stepMany(rWorld, 27);
    expect(preEvents.some((e) => e.type === 'status_applied' && e.kind === 'root')).toBe(false);

    // 28th tick after cast: meteor detonates!
    const detonateEvents = rWorld.step();
    const meteorDmg = detonateEvents.find(
      (e) => e.type === 'damage' && e.sourceId === rHero.id && e.damageType === 'magic',
    );
    const rootEvent = detonateEvents.find((e) => e.type === 'status_applied' && e.kind === 'root');
    expect(meteorDmg).toBeDefined();
    expect(meteorDmg!.type === 'damage' && meteorDmg!.amount).toBeCloseTo(240 + 1.1 * 35, 4);
    expect(rootEvent).toBeDefined();
    expect(rootEvent!.type === 'status_applied' && rootEvent!.durationTicks).toBe(72);

    // Mana enforcement: drain hero mana and confirm Q cannot be cast
    const lowManaWorld = new SimWorld({
      seed: 102,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, h) {
          h.mana = 10;
          void ctx;
        },
      },
    });
    lowManaWorld.step();
    lowManaWorld.enqueueCommand({
      type: 'cast_skill',
      heroId: getHero(lowManaWorld).id,
      slot: 'Q',
      targetPos: { x: 600, y: 1200 },
    });
    const noManaEvents = lowManaWorld.step();
    expect(noManaEvents.some((e) => e.type === 'skill_cast')).toBe(false);
  });

  it('respawns the player hero at HERO_SPAWN_POS with full HP/Mana after 360 ticks', () => {
    let killedHero = false;
    const world = new SimWorld({
      seed: 111,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!killedHero) {
            killedHero = true;
            hero.pos = { x: 650, y: 900 };
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: hero.id,
              amount: 9999,
              damageType: 'true',
            });
          }
        },
      },
    });

    const deathEvents = world.step();
    expect(deathEvents.some((e) => e.type === 'kill' && e.victimKind === 'hero')).toBe(true);
    expect(getHero(world).alive).toBe(false);
    expect(getHero(world).respawnTicks).toBe(360);

    stepMany(world, 359);
    expect(getHero(world).alive).toBe(false);

    world.step();
    const respawned = getHero(world);
    expect(respawned.alive).toBe(true);
    expect(respawned.hp).toBe(respawned.maxHp);
    expect(respawned.mana).toBe(respawned.maxMana);
    expect(respawned.pos).toEqual(HERO_SPAWN_POS);
  });

  it('triggers defeat and game_over when Beacon HP reaches 0 and stays frozen afterwards', () => {
    let nukedBeacon = false;
    const world = new SimWorld({
      seed: 202,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!nukedBeacon) {
            nukedBeacon = true;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: ctx.world.beaconId,
              amount: 5000,
              damageType: 'true',
            });
          }
        },
      },
    });

    const events = world.step();
    expect(world.getWorldView().phase).toBe('defeat');
    expect(events.some((e) => e.type === 'game_over' && e.result === 'defeat')).toBe(true);
    expect(events.some((e) => e.type === 'phase_change' && e.phase === 'defeat')).toBe(true);

    // Subsequent steps must not emit duplicate game_over events
    const afterEvents = stepMany(world, 20);
    expect(afterEvents).toHaveLength(0);
    expect(world.getWorldView().phase).toBe('defeat');
  });

  it('awards prep interest + tower survival bonus between waves and triggers victory after clearing wave 5', () => {
    const phaseTransitions: Array<{ phase: string; wave: number }> = [];
    const hooks: HeroModuleHooks = {
      onHeroTick(ctx, hero) {
        if (ctx.world.phase === 'prep') {
          return [{ type: 'start_wave_early' }];
        }
        // Swiftly eliminate spawned enemies so all 5 waves resolve cleanly
        for (const u of ctx.world.units) {
          if (u.alive && u.team === 'enemy') {
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: u.id,
              amount: 9999,
              damageType: 'true',
            });
          }
        }
        return undefined;
      },
      onWavePhaseChange(_ctx, phase, wave) {
        phaseTransitions.push({ phase, wave });
      },
    };

    const world = new SimWorld({ seed: 303, mode: 'm0_single_lane', hooks });
    const allEvents: SimEvent[] = [];

    for (let t = 0; t < 15000; t++) {
      allEvents.push(...world.step());
      if (world.getWorldView().phase === 'victory') {
        break;
      }
    }

    const finalView = world.getWorldView();
    expect(finalView.phase).toBe('victory');
    expect(finalView.wave).toBe(5);
    expect(allEvents.some((e) => e.type === 'game_over' && e.result === 'victory' && e.wave === 5)).toBe(
      true,
    );
    expect(allEvents.some((e) => e.type === 'gold_change' && e.reason === 'wave_interest')).toBe(
      true,
    );
    expect(
      allEvents.some(
        (e) => e.type === 'gold_change' && e.reason === 'tower_survival_bonus' && e.delta === 25,
      ),
    ).toBe(true);
    expect(allEvents.some((e) => e.type === 'level_up')).toBe(true);
    expect(getHero(world).level).toBeGreaterThan(1);
    expect(phaseTransitions[phaseTransitions.length - 1]).toEqual({ phase: 'victory', wave: 5 });
  });

  it('invokes all HeroModuleHooks callbacks accurately when attached', () => {
    const calls = {
      getHeroDef: 0,
      onHeroTick: 0,
      onHeroSkillCast: 0,
      onHeroDamageDealt: 0,
      onHeroDamageTaken: 0,
      onHeroKillLastHit: 0,
      onHeroKillAssist: 0,
      onWavePhaseChange: 0,
      onBuyItem: 0,
      onSellItem: 0,
    };

    const customHeroDef: HeroDefinition = {
      id: 'starspark',
      name: '星荧',
      title: '观星术士',
      role: 'mage',
      accentColor: 0x7d8aff,
      silhouette: 'star',
      baseStats: {
        maxHp: 560,
        hpRegen: 3,
        maxMana: 420,
        manaRegen: 9,
        attackDamage: 40,
        abilityPower: 65,
        armor: 18,
        magicResist: 24,
        attackSpeed: 0.95,
        attackRange: 210,
        moveSpeed: 235,
        cooldownReduction: 0.1,
        lifeSteal: 0,
        armorPen: 0,
        magicPen: 10,
        tenacity: 0,
      },
      growth: {
        hpPerLevel: 60,
        manaPerLevel: 40,
        attackDamagePerLevel: 3,
        armorPerLevel: 2.5,
        magicResistPerLevel: 2,
        attackSpeedPerLevel: 0.02,
      },
      passive: { id: 'p', name: '星芒', description: 'test' },
      skills: {
        Q: { slot: 'Q', id: 'q', name: 'Q', description: '', targetType: 'point', range: 300, cooldowns: [4], manaCosts: [30], unlockLevel: 1 },
        W: { slot: 'W', id: 'w', name: 'W', description: '', targetType: 'self', range: 0, cooldowns: [8], manaCosts: [40], unlockLevel: 1 },
        E: { slot: 'E', id: 'e', name: 'E', description: '', targetType: 'point', range: 200, cooldowns: [7], manaCosts: [35], unlockLevel: 1 },
        R: { slot: 'R', id: 'r', name: 'R', description: '', targetType: 'point', range: 400, cooldowns: [20], manaCosts: [80], unlockLevel: 6 },
      },
    };

    let ranCombatProbe = false;

    const hooks: HeroModuleHooks = {
      getHeroDefinition(id) {
        calls.getHeroDef += 1;
        return id === 'starspark' ? customHeroDef : undefined;
      },
      onHeroTick(ctx, hero) {
        calls.onHeroTick += 1;
        if (!ranCombatProbe && ctx.world.phase === 'wave') {
          const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
          if (enemies.length >= 2) {
            ranCombatProbe = true;
            // Direct kill by hero => onHeroDamageDealt + onHeroKill(isLastHit=true)
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: enemies[0].id,
              amount: 9999,
              damageType: 'magic',
            });
            // Assist: hero chips enemy[1], tower finishes it => onHeroKill(isLastHit=false)
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: enemies[1].id,
              amount: 10,
              damageType: 'magic',
            });
            const tower = ctx.world.units.find((u) => u.kind === 'tower')!;
            ctx.applyDamage({
              sourceId: tower.id,
              targetId: enemies[1].id,
              amount: 9999,
              damageType: 'true',
            });
            // Enemy damages hero => onHeroDamageTaken
            if (enemies[2]) {
              ctx.applyDamage({
                sourceId: enemies[2].id,
                targetId: hero.id,
                amount: 25,
                damageType: 'physical',
              });
            }
          }
        }
      },
      onHeroSkillCast(_ctx, hero, slot) {
        calls.onHeroSkillCast += 1;
        expect(hero.heroId).toBe('starspark');
        expect(slot).toBe('Q');
        return true;
      },
      onHeroDamageDealt() {
        calls.onHeroDamageDealt += 1;
      },
      onHeroDamageTaken() {
        calls.onHeroDamageTaken += 1;
      },
      onHeroKill(_ctx, _hero, _victim, isLastHit) {
        if (isLastHit) calls.onHeroKillLastHit += 1;
        else calls.onHeroKillAssist += 1;
      },
      onWavePhaseChange() {
        calls.onWavePhaseChange += 1;
      },
      onBuyItem() {
        calls.onBuyItem += 1;
        return true;
      },
      onSellItem() {
        calls.onSellItem += 1;
        return true;
      },
    };

    const world = new SimWorld({
      seed: 505,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks,
    });

    const hero = getHero(world);
    expect(hero.name).toBe('星荧');
    expect(hero.maxHp).toBe(560);
    expect(hero.skillRanks).toEqual({ Q: 1, W: 1, E: 1, R: 0 });

    world.enqueueCommand({ type: 'start_wave_early' });
    world.enqueueCommand({ type: 'cast_skill', heroId: hero.id, slot: 'Q', targetPos: { x: 600, y: 1200 } });
    world.enqueueCommand({ type: 'buy_item', heroId: hero.id, itemId: 'star_shard' });
    world.enqueueCommand({ type: 'sell_item', heroId: hero.id, slotIndex: 0 });
    stepMany(world, 3);

    expect(calls.getHeroDef).toBeGreaterThanOrEqual(1);
    expect(calls.onHeroTick).toBe(3);
    expect(calls.onHeroSkillCast).toBe(1);
    expect(calls.onHeroDamageDealt).toBeGreaterThanOrEqual(2);
    expect(calls.onHeroDamageTaken).toBe(1);
    expect(calls.onHeroKillLastHit).toBe(1);
    expect(calls.onHeroKillAssist).toBe(1);
    expect(calls.onWavePhaseChange).toBe(1);
    expect(calls.onBuyItem).toBe(1);
    expect(calls.onSellItem).toBe(1);
  });

  it('supports skillshots (closest-first, piercing, AoE), zone DPS/slow, CC skill lockout, and displaceUnit bounds', () => {
    let setupDone = false;
    let enemyNearId = 0;
    let enemyFarId = 0;
    let towerIdBefore = 0;
    let towerPosBefore = { x: 0, y: 0 };

    const world = new SimWorld({
      seed: 606,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!setupDone && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 2) {
              setupDone = true;
              const e1 = ctx.getUnit(enemies[0].id)!;
              const e2 = ctx.getUnit(enemies[1].id)!;
              // Put e2 CLOSER to hero than e1 even though e1 has lower id/index
              e1.pos = { x: 600, y: 1220 };
              e1.maxHp = 1000;
              e1.hp = 1000;
              e1.moveSpeed = 0;
              e2.pos = { x: 600, y: 1250 };
              e2.maxHp = 1000;
              e2.hp = 1000;
              e2.moveSpeed = 80;
              enemyFarId = e1.id;
              enemyNearId = e2.id;

              // Move all other enemies far away so they don't interfere
              for (let i = 2; i < enemies.length; i++) {
                const other = ctx.getUnit(enemies[i].id)!;
                other.pos = { x: 600, y: 200 };
                other.moveSpeed = 0;
              }

              // Non-piercing skillshot fired upward from (600, 1300) should hit e2 (closer) first, not e1
              ctx.spawnProjectile({
                team: 'ally',
                sourceId: hero.id,
                targetId: null,
                pos: { x: 600, y: 1300 },
                vel: { x: 0, y: -3600 }, // 60px/tick covers both 1250 and 1220 on tick 1
                speed: 3600,
                radius: 8,
                damage: 50,
                damageType: 'true',
                ttlTicks: 5,
                color: 0xffffff,
                piercing: false,
              });

              // Piercing skillshot hits BOTH e2 and e1
              ctx.spawnProjectile({
                team: 'ally',
                sourceId: hero.id,
                targetId: null,
                pos: { x: 600, y: 1300 },
                vel: { x: 0, y: -3600 },
                speed: 3600,
                radius: 8,
                damage: 25,
                damageType: 'true',
                ttlTicks: 5,
                color: 0x00ffff,
                piercing: true,
              });

              // Spawn a DoT + slow zone covering both enemies for 30 ticks (2 DPS ticks of 10 dmg each)
              ctx.spawnZone({
                team: 'ally',
                sourceId: hero.id,
                pos: { x: 600, y: 1235 },
                radius: 60,
                remainingTicks: 30,
                totalTicks: 30,
                color: 0x33aaff,
                isDangerToPlayer: false,
                dps: 40,
                damageType: 'true',
                slowMagnitude: 0.4,
              });

              // displaceUnit must NOT move towers
              const tw = ctx.world.units.find((u) => u.kind === 'tower')!;
              towerIdBefore = tw.id;
              towerPosBefore = { ...tw.pos };
              expect(ctx.displaceUnit).toBeDefined();
              ctx.displaceUnit!(tw.id, { x: 100, y: 100 });

              // Silence hero for 5 ticks to verify cast_skill lockout
              ctx.applyStatus(hero.id, {
                kind: 'silence',
                sourceId: e1.id,
                remainingTicks: 5,
                magnitude: 1,
              });
            }
          }
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    // Prevent hero auto-attack interference by placing hero slightly south
    world.step(); // tick 1: skillshots fire & hit immediately; zone created

    const v1 = world.getWorldView();
    const eNear1 = v1.units.find((u) => u.id === enemyNearId)!;
    const eFar1 = v1.units.find((u) => u.id === enemyFarId)!;
    // Near enemy took 50 (non-piercing) + 25 (piercing) = 75
    expect(eNear1.hp).toBe(925);
    // Far enemy took ONLY 25 (piercing)
    expect(eFar1.hp).toBe(975);

    // Tower was NOT displaced
    const twAfter = v1.units.find((u) => u.id === towerIdBefore)!;
    expect(twAfter.pos).toEqual(towerPosBefore);

    // Cast skill while silenced must fail
    world.enqueueCommand({ type: 'cast_skill', heroId: v1.playerHeroId, slot: 'W' });
    const silencedEvents = world.step();
    expect(silencedEvents.some((e) => e.type === 'skill_cast')).toBe(false);
    // Zone runs its first tick on tick 2 (silencedEvents) and applies slow immediately
    expect(
      silencedEvents.some(
        (e) => e.type === 'status_applied' && e.targetId === enemyFarId && e.kind === 'slow',
      ),
    ).toBe(true);
    const eFarSlowed = world.getWorldView().units.find((u) => u.id === enemyFarId)!;
    expect(eFarSlowed.statuses.some((s) => s.kind === 'slow' && s.magnitude === 0.4)).toBe(true);

    // Run remaining 29 ticks so the 30-tick DPS zone ticks twice (at elapsed 15 & 30) and expires
    const zoneEvents = stepMany(world, 29);
    const dpsHitsOnFar = zoneEvents.filter(
      (e) => e.type === 'damage' && e.targetId === enemyFarId && e.damageType === 'true',
    );
    expect(dpsHitsOnFar).toHaveLength(2);
    expect(dpsHitsOnFar[0].type === 'damage' && dpsHitsOnFar[0].amount).toBe(10);

    // After the zone expires, its slow must end promptly (not linger 10 ticks)
    stepMany(world, 2);
    const eFarAfter = world.getWorldView().units.find((u) => u.id === enemyFarId)!;
    expect(eFarAfter.statuses.some((s) => s.kind === 'slow')).toBe(false);
  });

  it('prioritizes enemies within 180px of an ally hero for tower targeting and supports standard_three_lane', () => {
    let arranged = false;
    let nearHeroEnemyId = 0;
    let towerId = 0;

    const world = new SimWorld({
      seed: 707,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!arranged && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 2) {
              arranged = true;
              const tw = ctx.world.units.find((u) => u.kind === 'tower')!;
              towerId = tw.id;
              // Hero is at (600, 1360); Tower is at (600, 1140), range 260
              // Enemy A is 100px north of tower (600, 1040) -> 320px from hero (NOT near hero)
              const eA = ctx.getUnit(enemies[0].id)!;
              eA.pos = { x: 600, y: 1040 };
              eA.moveSpeed = 0;
              // Enemy B is 160px south of tower (600, 1300) -> 60px from hero (<= 180px, PRIORITY!)
              const eB = ctx.getUnit(enemies[1].id)!;
              eB.pos = { x: 600, y: 1300 };
              eB.moveSpeed = 0;
              nearHeroEnemyId = eB.id;
              // Move hero just outside auto-attack range (155) but within 180px of eB: (600, 1465) -> 165px!
              hero.pos = { x: 600, y: 1465 };
              for (let i = 2; i < enemies.length; i++) {
                const other = ctx.getUnit(enemies[i].id)!;
                other.pos = { x: 600, y: 200 };
                other.moveSpeed = 0;
              }
            }
          }
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    const towerProj = world.getWorldView().projectiles.find((p) => p.sourceId === towerId);
    expect(towerProj).toBeDefined();
    expect(towerProj!.targetId).toBe(nearHeroEnemyId);

    // Also verify standard_three_lane setup and 3-lane spawning
    const threeLane = new SimWorld({
      seed: 808,
      mode: 'standard_three_lane',
      heroIds: ['temp_vanguard', 'ironwall', 'windplume'],
    });
    const v0 = threeLane.getWorldView();
    expect(v0.activeLanes).toEqual(['left', 'mid', 'right']);
    expect(v0.maxWaves).toBe(20);
    expect(v0.units.filter((u) => u.kind === 'tower')).toHaveLength(9);
    expect(v0.units.filter((u) => u.kind === 'hero')).toHaveLength(3);

    threeLane.enqueueCommand({ type: 'start_wave_early' });
    threeLane.step();
    const v1 = threeLane.getWorldView();
    const enemyLanes = new Set(
      v1.units.filter((u) => u.kind === 'minion' && u.team === 'enemy').map((u) => u.lane),
    );
    expect(enemyLanes).toEqual(new Set(['left', 'mid', 'right']));
  });

  it('allows melee enemy minions to naturally reach and destroy the Beacon and hero basic_attack to override auto-target with a 620px/s bolt', () => {
    let placedMelee = false;
    const world = new SimWorld({
      seed: 909,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!placedMelee && ctx.world.phase === 'wave') {
            const melee = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
            );
            if (melee) {
              placedMelee = true;
              // Move hero and ally minions away so the melee minion focuses the Beacon unobstructed
              hero.pos = { x: 600, y: 200 };
              for (const u of ctx.world.units) {
                if (u.kind === 'minion' && u.team === 'ally') {
                  ctx.getUnit(u.id)!.pos = { x: 600, y: 500 };
                }
              }
              const beacon = ctx.getUnit(ctx.world.beaconId)!;
              beacon.hp = 20;
              const liveMelee = ctx.getUnit(melee.id)!;
              liveMelee.pos = { x: BEACON_POS.x, y: BEACON_POS.y - 90 };
              liveMelee.attackDamage = 50;
            }
          }
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const events = stepMany(world, 60);
    expect(world.getWorldView().phase).toBe('defeat');
    expect(events.some((e) => e.type === 'game_over' && e.result === 'defeat')).toBe(true);

    // Explicit basic_attack overrides closer auto-target and fires hero bolt (speed 620)
    let positioned = false;
    let fartherEnemyId = 0;
    const attackWorld = new SimWorld({
      seed: 910,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!positioned && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 2) {
              positioned = true;
              const closer = ctx.getUnit(enemies[0].id)!;
              const farther = ctx.getUnit(enemies[1].id)!;
              closer.pos = { x: hero.pos.x, y: hero.pos.y - 80 };
              closer.moveSpeed = 0;
              farther.pos = { x: hero.pos.x, y: hero.pos.y - 140 };
              farther.moveSpeed = 0;
              fartherEnemyId = farther.id;
              return [{ type: 'basic_attack', heroId: hero.id, targetId: fartherEnemyId }];
            }
          }
          return undefined;
        },
      },
    });
    attackWorld.enqueueCommand({ type: 'start_wave_early' });
    attackWorld.step();
    const heroId = attackWorld.getWorldView().playerHeroId;
    const proj = attackWorld
      .getWorldView()
      .projectiles.find((p) => p.sourceId === heroId && p.targetId === fartherEnemyId);
    expect(proj).toBeDefined();
    expect(proj!.speed).toBe(620);
  });

  it('does not fall back to temp_vanguard skills when onHeroSkillCast rejects a canonical hero cast', () => {
    let hookCalls = 0;
    const world = new SimWorld({
      seed: 911,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: {
        onHeroSkillCast() {
          hookCalls += 1;
          return false;
        },
      },
    });

    const beforeView = world.getWorldView();
    const heroBefore = beforeView.units.find((u) => u.id === beforeView.playerHeroId)!;
    const manaBefore = heroBefore.mana;

    world.enqueueCommand({
      type: 'cast_skill',
      heroId: beforeView.playerHeroId,
      slot: 'Q',
      targetPos: { x: heroBefore.pos.x, y: heroBefore.pos.y - 120 },
    });
    const events = world.step();
    const afterView = world.getWorldView();
    const heroAfter = afterView.units.find((u) => u.id === afterView.playerHeroId)!;

    expect(hookCalls).toBe(1);
    expect(events.some((e) => e.type === 'skill_cast')).toBe(false);
    expect(afterView.zones.length).toBe(0);
    expect(heroAfter.mana).toBeGreaterThanOrEqual(manaBefore);
  });

  it('runs the pay-in-prep 2-wave tower rebuild lifecycle and frees skills when a taunter dies', () => {
    let setupDone = false;
    let taunterId = 0;
    let killTaunterOnTick = -1;
    let wipeWaveOnTick = -1;
    let drainGoldOnTick = -1;
    let grantGoldOnTick = -1;

    const world = new SimWorld({
      seed: 912,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!setupDone && ctx.world.phase === 'wave') {
            const tower = ctx.world.units.find((u) => u.kind === 'tower' && u.alive);
            const enemy = ctx.world.units.find((u) => u.team === 'enemy' && u.alive);
            if (tower && enemy) {
              setupDone = true;
              taunterId = enemy.id;
              // Destroy tower via enemy damage
              ctx.applyDamage({
                sourceId: enemy.id,
                targetId: tower.id,
                amount: 99999,
                damageType: 'true',
              });
              // Taunt hero from enemy, then kill taunter on next tick
              ctx.applyStatus(hero.id, {
                kind: 'taunt',
                sourceId: enemy.id,
                remainingTicks: 180,
                magnitude: 1,
              });
              killTaunterOnTick = ctx.world.tick + 1;
            }
          } else if (killTaunterOnTick === ctx.world.tick && taunterId > 0) {
            killTaunterOnTick = -1;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: taunterId,
              amount: 99999,
              damageType: 'true',
            });
          } else if (drainGoldOnTick === ctx.world.tick) {
            drainGoldOnTick = -1;
            const excess = ctx.world.economy.gold - 100;
            if (excess > 0) {
              ctx.addGold(-excess, 'test_drain');
            }
          } else if (grantGoldOnTick === ctx.world.tick) {
            grantGoldOnTick = -1;
            ctx.addGold(300, 'test_grant');
          } else if (wipeWaveOnTick === ctx.world.tick) {
            for (const u of ctx.world.units) {
              if (u.team === 'enemy' && u.alive) {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 99999,
                  damageType: 'true',
                });
              }
            }
          }
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    world.step(); // tick 1: destroys tower & applies taunt

    // 1) Destroyed tower awaits prep-phase payment (alive=false, towerRebuildWavesLeft=0)
    const towerAfterDestroy = world.getWorldView().units.find((u) => u.kind === 'tower')!;
    expect(towerAfterDestroy.alive).toBe(false);
    expect(towerAfterDestroy.towerRebuildWavesLeft).toBe(0);

    // 2) Next tick kills taunter; immediately after, skill cast succeeds despite taunt remainingTicks
    world.step();
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    const castEvents = world.step();
    expect(castEvents.some((e) => e.type === 'skill_cast' && e.slot === 'W')).toBe(true);

    // 3) Attempting rebuild_tower during wave phase must be rejected cleanly
    const goldBeforeWaveAttempt = world.getWorldView().economy.gold;
    world.enqueueCommand({ type: 'rebuild_tower', towerId: towerAfterDestroy.id });
    world.step();
    expect(world.getWorldView().economy.gold).toBe(goldBeforeWaveAttempt);
    expect(world.getWorldView().units.find((u) => u.kind === 'tower')!.towerRebuildWavesLeft).toBe(0);

    // 4) Clear wave 1 -> enters wave 2 prep; tower remains ruined (NOT auto-counting down before payment)
    stepMany(world, 1500);
    wipeWaveOnTick = world.getWorldView().tick + 1;
    stepMany(world, 3);
    expect(world.getWorldView().phase).toBe('prep');
    const towerWave2Prep = world.getWorldView().units.find((u) => u.kind === 'tower')!;
    expect(towerWave2Prep.alive).toBe(false);
    expect(towerWave2Prep.towerRebuildWavesLeft).toBe(0);

    // Commissioning with insufficient gold (< 180g) must be rejected cleanly
    drainGoldOnTick = world.getWorldView().tick + 1;
    world.step();
    const goldLow = world.getWorldView().economy.gold;
    expect(goldLow).toBeLessThan(180);
    world.enqueueCommand({ type: 'rebuild_tower', towerId: towerWave2Prep.id });
    const lowGoldEvents = world.step();
    expect(world.getWorldView().economy.gold).toBe(goldLow);
    expect(lowGoldEvents.some((e) => e.type === 'tower_rebuild_started')).toBe(false);
    expect(world.getWorldView().units.find((u) => u.kind === 'tower')!.towerRebuildWavesLeft).toBe(0);

    // Grant gold and commission rebuild in wave 2 prep -> pays 180g, sets wavesLeft=2, emits tower_rebuild_started
    grantGoldOnTick = world.getWorldView().tick + 1;
    world.step();
    const goldBeforeCommission = world.getWorldView().economy.gold;
    world.enqueueCommand({ type: 'rebuild_tower', towerId: towerWave2Prep.id });
    const commissionEvents = world.step();
    expect(world.getWorldView().economy.gold).toBe(goldBeforeCommission - 180);
    expect(
      commissionEvents.some(
        (e) => e.type === 'tower_rebuild_started' && e.towerId === towerWave2Prep.id && e.wavesLeft === 2 && e.cost === 180,
      ),
    ).toBe(true);
    const towerBuilding2 = world.getWorldView().units.find((u) => u.kind === 'tower')!;
    expect(towerBuilding2.alive).toBe(false);
    expect(towerBuilding2.towerRebuildWavesLeft).toBe(2);

    // 5) Re-issuing rebuild_tower while already under construction must NOT double-charge
    const goldAfterCommission = world.getWorldView().economy.gold;
    world.enqueueCommand({ type: 'rebuild_tower', towerId: towerWave2Prep.id });
    world.step();
    expect(world.getWorldView().economy.gold).toBe(goldAfterCommission);
    expect(world.getWorldView().units.find((u) => u.kind === 'tower')!.towerRebuildWavesLeft).toBe(2);

    // 6) Start & clear wave 2 (1 wave elapsed) -> wavesLeft decrements 2 -> 1, still under construction
    world.enqueueCommand({ type: 'start_wave_early' });
    stepMany(world, 1500);
    wipeWaveOnTick = world.getWorldView().tick + 1;
    stepMany(world, 3);
    expect(world.getWorldView().phase).toBe('prep');
    const towerBuilding1 = world.getWorldView().units.find((u) => u.kind === 'tower')!;
    expect(towerBuilding1.alive).toBe(false);
    expect(towerBuilding1.towerRebuildWavesLeft).toBe(1);

    // 7) Start & clear wave 3 (2 waves elapsed!) -> wavesLeft 1 -> 0, auto-revives at full HP + emits tower_rebuilt
    world.enqueueCommand({ type: 'start_wave_early' });
    stepMany(world, 1500);
    wipeWaveOnTick = world.getWorldView().tick + 1;
    const clearWave3Events = stepMany(world, 3);
    expect(world.getWorldView().phase).toBe('prep');
    // Tower was still dead during wave 3, so it must NOT award tower_survival_bonus on wave 3 clear
    expect(
      clearWave3Events.some(
        (e) => e.type === 'gold_change' && e.reason === 'tower_survival_bonus',
      ),
    ).toBe(false);
    expect(
      clearWave3Events.some(
        (e) => e.type === 'tower_rebuilt' && e.towerId === towerWave2Prep.id,
      ),
    ).toBe(true);
    const rebuiltTower = world.getWorldView().units.find((u) => u.kind === 'tower')!;
    expect(rebuiltTower.alive).toBe(true);
    expect(rebuiltTower.hp).toBe(rebuiltTower.maxHp);
    expect(rebuiltTower.towerRebuildWavesLeft).toBe(0);
  });

  it('forwards DamageSourceKind basic_attack on hero basic attacks and omits it on skill damage', () => {
    const observed: Array<{ damageType: string; sourceKind: string | undefined }> = [];
    let arranged = false;

    const world = new SimWorld({
      seed: 913,
      mode: 'm0_single_lane',
      hooks: {
        onHeroTick(ctx, hero) {
          if (!arranged && ctx.world.phase === 'wave') {
            const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
            if (enemy) {
              arranged = true;
              const liveEnemy = ctx.getUnit(enemy.id)!;
              liveEnemy.pos = { x: hero.pos.x, y: hero.pos.y - 70 };
              liveEnemy.hp = 5000;
              liveEnemy.maxHp = 5000;
              liveEnemy.moveSpeed = 0;
              return [{ type: 'basic_attack', heroId: hero.id, targetId: liveEnemy.id }];
            }
          }
          return undefined;
        },
        onHeroDamageDealt(_ctx, _hero, _target, _amount, damageType, sourceKind) {
          observed.push({ damageType, sourceKind });
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    stepMany(world, 20);
    expect(observed.some((entry) => entry.sourceKind === 'basic_attack')).toBe(true);

    const beforeSkillCount = observed.length;
    const view = world.getWorldView();
    const hero = view.units.find((u) => u.id === view.playerHeroId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot: 'Q',
      targetPos: { x: hero.pos.x, y: hero.pos.y - 70 },
    });
    world.step();
    const skillEntries = observed.slice(beforeSkillCount);
    expect(skillEntries.length).toBeGreaterThan(0);
    expect(skillEntries.every((entry) => entry.sourceKind !== 'basic_attack')).toBe(true);
  });
});
