import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type HeroModuleHooks,
  type SimContext,
  type UnitState,
} from '../../contracts';
import { computeWorldDigest, runReplay } from '../../core/replay';
import { SimWorld } from '../../core/world';
import { createHeroSystem } from '../hooks';
import { getXpToNextLevel } from '../leveling';
import { getHeroDefinition } from '../../../data/heroes';
import {
  NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO,
  computeNightswallowEPreview,
  computeNightswallowRExecuteThreshold,
  computeNightswallowRSplashTargets,
  computeNightswallowWBlinkPreview,
} from '../nightswallow';
import { AMBUSH_EDGE_BONUS_DAMAGE_RATIO } from '../../items/passives';

interface NightswallowWorldOptions {
  targetLevel: number;
  convertFirstEnemyToBomber?: boolean;
}

function createSetupHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: NightswallowWorldOptions,
): HeroModuleHooks {
  let leveled = false;
  let convertedBomber = false;

  return {
    ...heroSystem.hooks,
    onHeroTick(ctx: SimContext, hero: UnitState) {
      if (hero.isPlayer && !leveled) {
        leveled = true;
        if (options.targetLevel > 1) {
          let totalXp = 0;
          for (let lv = hero.level ?? 1; lv < options.targetLevel; lv += 1) {
            totalXp += getXpToNextLevel(lv);
          }
          heroSystem.grantXp(hero, totalXp, ctx);
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
        }
      }
      if (options.convertFirstEnemyToBomber && !convertedBomber && hero.isPlayer) {
        const enemies = ctx.world.units.filter(
          (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
        );
        if (enemies.length >= 2) {
          const liveBomber = ctx.getUnit(enemies[0]!.id);
          const liveNeighbor = ctx.getUnit(enemies[1]!.id);
          if (liveBomber && liveNeighbor) {
            // Give bomber 760/1200 HP so E (~130) leaves ~630 HP -> R must go through
            // passive + strikes 1/2/3 execute in real SimWorld and splash real overkill onto neighbor!
            liveBomber.minionArchetype = 'bomber';
            liveBomber.maxHp = 1200;
            liveBomber.hp = 760;
            liveBomber.armor = 0;
            liveBomber.magicResist = 0;

            // Keep neighbor right beside bomber (within 140px splash radius) with sturdy HP
            liveNeighbor.maxHp = 1500;
            liveNeighbor.hp = 1500;
            liveNeighbor.armor = 0;
            liveNeighbor.magicResist = 0;
            liveNeighbor.pos.x = liveBomber.pos.x + 65;
            liveNeighbor.pos.y = liveBomber.pos.y;
            convertedBomber = true;
          }
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

describe('Nightswallow (掠影暗羽·夜燕) real SimWorld M1 integration', () => {
  it('silences an M1 bomber with E to prevent detonation, executes all 3 R strikes with Lv12 overkill splash + W reset, and replays deterministically', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: NightswallowWorldOptions = {
      targetLevel: 12,
      convertFirstEnemyToBomber: true,
    };

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    // Advance until Nightswallow is within 150px of the bomber minion
    let bomberId: number | null = null;
    let neighborId: number | null = null;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const hero = v.units.find((u) => u.id === heroId)!;
      const bomber = v.units.find(
        (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'bomber',
      );
      if (bomber && Math.hypot(bomber.pos.x - hero.pos.x, bomber.pos.y - hero.pos.y) <= 150) {
        bomberId = bomber.id;
        const neighbor = v.units.find(
          (u) =>
            u.alive &&
            u.team === 'enemy' &&
            u.id !== bomber.id &&
            Math.hypot(u.pos.x - bomber.pos.x, u.pos.y - bomber.pos.y) <= 130,
        );
        if (neighbor) {
          neighborId = neighbor.id;
        }
        break;
      }
    }
    expect(bomberId).not.toBeNull();
    expect(neighborId).not.toBeNull();
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    // First cast W to a clear side flank (>100px from enemies) so W is on cooldown while still inside E's 180px radius
    const beforeW = world.getWorldView();
    const heroBeforeW = beforeW.units.find((u) => u.id === heroId)!;
    const bomberBeforeW = beforeW.units.find((u) => u.id === bomberId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'W',
      targetPos: { x: bomberBeforeW.pos.x - 130, y: bomberBeforeW.pos.y + 70 },
    });
    world.step();
    expect(
      world.getWorldView().units.find((u) => u.id === heroId)!.skillCooldownTicks?.W,
    ).toBeGreaterThan(0);

    // Cast E「暗羽幕」-> silences bomber within 180px
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E' });
    world.step();
    const afterEView = world.getWorldView();
    const bomberAfterE = afterEView.units.find((u) => u.id === bomberId)!;
    const neighborBeforeR = afterEView.units.find((u) => u.id === neighborId)!;
    expect(bomberAfterE.alive).toBe(true);
    expect(bomberAfterE.hp).toBeGreaterThan(500);
    expect(bomberAfterE.statuses.some((s) => s.kind === 'silence' && s.remainingTicks > 0)).toBe(
      true,
    );

    // Execute the silenced bomber with R「孤燕绝影」-> goes through passive + 3 physical strikes,
    // kills with zero bomber blast, splashes real Lv12 overkill onto neighbor, and resets W!
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetId: bomberId!,
      targetPos: { ...bomberAfterE.pos },
    });
    const rEvents = world.step();

    // Verify passive magic burst + multiple physical strikes hit the bomber before death
    const bomberPhysicalHits = rEvents.filter(
      (ev) =>
        ev.type === 'damage' &&
        ev.sourceId === heroId &&
        ev.targetId === bomberId &&
        ev.damageType === 'physical',
    );
    expect(bomberPhysicalHits.length).toBeGreaterThanOrEqual(2);

    // Verify bomber died cleanly with ZERO detonation damage and ZERO '黯火自爆' danger zone
    expect(
      rEvents.some((ev) => ev.type === 'kill' && ev.victimId === bomberId && ev.killerId === heroId),
    ).toBe(true);
    const bomberBlastEvents = rEvents.filter(
      (ev) => ev.type === 'damage' && ev.sourceId === bomberId && ev.targetId === heroId,
    );
    expect(bomberBlastEvents).toHaveLength(0);

    const postRView = world.getWorldView();
    expect(postRView.zones.some((z) => z.label === '黯火自爆')).toBe(false);
    const bomberPostR = postRView.units.find((u) => u.id === bomberId);
    expect(!bomberPostR || !bomberPostR.alive).toBe(true);

    // Verify real SimWorld Lv12 140px overkill splash hit the neighboring enemy!
    const neighborAfterR = postRView.units.find((u) => u.id === neighborId)!;
    expect(neighborAfterR.hp).toBeLessThan(neighborBeforeR.hp);
    expect(postRView.zones.some((z) => z.label === '绝影溅射')).toBe(true);

    const heroPostR = postRView.units.find((u) => u.id === heroId)!;
    expect(heroPostR.skillCooldownTicks?.W).toBe(0);
    expect(heroPostR.statuses.some((s) => s.kind === 'haste' && s.magnitude === 0.4)).toBe(true);
    expect(heroSystem.getNightswallowSnapshot(heroId, postRView.tick).wResetCount).toBe(1);

    // Cast Q and advance 1 second to verify full simulation stability & deterministic replay
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: { x: heroBeforeW.pos.x, y: heroBeforeW.pos.y - 260 },
    });
    for (let i = 0; i < SIM_TICK_RATE; i += 1) {
      world.step();
    }

    const finalView = world.getWorldView();
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      world.getReplayLog(),
      finalView.tick,
      createSetupHooks(replaySystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(finalView),
    );
  });

  it('[DiffReviewer Blocking #2] Lv12 R overkill splash with beast_buff does not double-multiply 1.18^2 in real SimWorld', () => {
    const heroSystem = createHeroSystem();
    let tested = false;
    let expectedOverkill = 0;
    let actualSplashDamage = 0;

    const world = new SimWorld({
      seed: 20261129,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !tested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 2) {
              tested = true;
              while ((hero.level ?? 1) < 12) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.hp = hero.maxHp;
              hero.mana = hero.maxMana;
              // Grant M2.2 beast_buff (+18% outgoing damage in SimWorld.applyDamage)
              ctx.applyStatus(hero.id, {
                kind: 'beast_buff',
                sourceId: hero.id,
                remainingTicks: 600,
                magnitude: 1,
              });

              const victim = ctx.getUnit(enemies[0]!.id)!;
              const neighbor = ctx.getUnit(enemies[1]!.id)!;
              // Victim at 700/1200 HP (0 armor/MR): Passive (~223) + S1 (~198) + S2 (~198) = ~619 leaves ~81 HP,
              // then S3 finisher (~527 with 1.18x beast_buff) kills with exact overkill = totalExpectedDamage - 700!
              victim.maxHp = 1200;
              victim.hp = 700;
              victim.shield = 0;
              victim.armor = 0;
              victim.magicResist = 0;

              neighbor.maxHp = 2000;
              neighbor.hp = 2000;
              neighbor.shield = 0;
              neighbor.armor = 0;
              neighbor.magicResist = 0;
              neighbor.pos = { x: victim.pos.x + 60, y: victim.pos.y };

              hero.pos = { x: victim.pos.x, y: victim.pos.y + 100 };
              const preview = computeNightswallowRExecuteThreshold(hero, victim, 0, 0, true);
              expectedOverkill = preview.totalExpectedDamage - 700;

              const preNeighborHp = neighbor.hp;
              const ok = heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', victim.pos, victim.id);
              expect(ok).toBe(true);
              expect(victim.alive).toBe(false);
              actualSplashDamage = preNeighborHp - neighbor.hp;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 200 && !tested; t += 1) {
      world.step();
    }
    expect(tested).toBe(true);
    expect(expectedOverkill).toBeGreaterThan(200);
    // Exact 1x beast_buff overkill splash (if SimWorld double-multiplied by 1.18^2, this would exceed expectedOverkill by +18%!)
    expect(actualSplashDamage).toBeCloseTo(expectedOverkill, 1);
  });

  it('[R4-CROSS-1] blocks Q doubleHits/slow on out-of-leash (>345px) dormant beast, preserves featherReady on invulnerable W, and excludes invulnerables from E silenceCount', () => {
    const heroSystem = createHeroSystem();
    let beastTested = false;
    let beastId = -1;
    let beastMaxHp = 0;
    let qDoubleHits = -1;

    const beastWorld = new SimWorld({
      seed: 6651,
      mode: 'standard_three_lane',
      heroIds: ['nightswallow', 'ironwall', 'windplume'],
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
          if (hero.isPlayer && ctx.world.wave === 6 && ctx.world.phase === 'wave' && !beastTested) {
            const beast = ctx.world.units.find(
              (u) => u.alive && u.kind === 'beast' && u.team === 'neutral',
            );
            if (!beast) return heroSystem.hooks.onHeroTick?.(ctx, hero);
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              } else if (u.alive && u.kind === 'hero' && !u.isPlayer) {
                const liveComp = ctx.getUnit(u.id);
                if (liveComp) liveComp.pos = { x: 100, y: 1200 };
              }
            }
            beastId = beast.id;
            beastMaxHp = beast.maxHp;
            const dirSign = beast.pos.x > ctx.world.mapWidth * 0.5 ? -1 : 1;
            // Stand 370px from dormant beast (> 345px beast leash, inside Q 360+72px convergence!)
            hero.pos = { x: beast.pos.x + dirSign * 370, y: beast.pos.y };
            hero.mana = hero.maxMana;
            heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: beast.pos.x, y: beast.pos.y });
            qDoubleHits = heroSystem.getNightswallowSnapshot(hero.id, ctx.world.tick).lastQDoubleHits;
            beastTested = true;
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let t = 0; t < 35000; t += 1) {
      const v = beastWorld.getReadOnlyWorldView();
      if (v.phase === 'prep') beastWorld.enqueueCommand({ type: 'start_wave_early' });
      beastWorld.step();
      if (beastTested) break;
    }

    expect(beastTested).toBe(true);
    const liveBeast = beastWorld.getWorldView().units.find((u) => u.id === beastId)!;
    expect(liveBeast.hp).toBe(beastMaxHp);
    expect(liveBeast.statuses.filter((s) => s.kind === 'slow')).toHaveLength(0);
    expect(qDoubleHits).toBe(0);

    // W backstab onto invulnerable enemy preserves featherReady & zero mark; E next to 1 normal + 1 invulnerable only silences & counts the normal enemy
    const weSystem = createHeroSystem();
    let weTested = false;
    let featherReadyAfterInvulnW = false;
    let invulnMarksAfterW = -1;
    let eSilenceCount = -1;
    let invulnSilencesAfterE = -1;
    let normalSilencedAfterE = false;

    const weWorld = new SimWorld({
      seed: 6652,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: {
        ...weSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !weTested) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length >= 2) {
              while ((hero.level ?? 1) < 2) {
                weSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              const inv = ctx.getUnit(enemies[0]!.id)!;
              const normal = ctx.getUnit(enemies[1]!.id)!;
              for (const u of enemies.slice(2)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
              const baseX = hero.pos.x;
              const baseY = hero.pos.y - 140;
              inv.pos = { x: baseX, y: baseY };
              inv.facing = Math.PI / 2; // Facing south, so landing north of inv is a backstab!
              ctx.applyStatus(inv.id, {
                kind: 'invulnerable',
                sourceId: inv.id,
                remainingTicks: 180,
                magnitude: 1,
              });
              // Keep normal enemy >200px away during W so W only tries to backstab inv
              normal.pos = { x: baseX + 260, y: baseY };
              normal.maxHp = 2000;
              normal.hp = 2000;

              hero.mana = hero.maxMana;
              weSystem.hooks.onHeroSkillCast?.(ctx, hero, 'W', { x: baseX, y: baseY - 30 });
              featherReadyAfterInvulnW = weSystem.getNightswallowSnapshot(hero.id, ctx.world.tick).featherReady;
              invulnMarksAfterW = inv.statuses.filter((s) => s.kind === 'mark').length;

              // Bring normal enemy into E's 180px radius alongside invulnerable enemy and cast E
              normal.pos = { x: hero.pos.x + 60, y: hero.pos.y };
              hero.mana = hero.maxMana;
              weSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E');
              eSilenceCount = weSystem.getNightswallowSnapshot(hero.id, ctx.world.tick).lastESilenceCount;
              invulnSilencesAfterE = inv.statuses.filter((s) => s.kind === 'silence').length;
              normalSilencedAfterE = normal.statuses.some((s) => s.kind === 'silence' && s.remainingTicks > 0);
              weTested = true;
            }
          }
          return weSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    weWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !weTested; i += 1) {
      weWorld.step();
    }

    expect(weTested).toBe(true);
    expect(featherReadyAfterInvulnW).toBe(true);
    expect(invulnMarksAfterW).toBe(0);
    expect(eSilenceCount).toBe(1);
    expect(invulnSilencesAfterE).toBe(0);
    expect(normalSilencedAfterE).toBe(true);
  });

  it('[Audit-2] prevents W/R feather passive from stealing night_stiletto ambush_edge, blocks Lv12 R overkill splash double-dipping, and keeps Q/rooted-R clean around invulnerables', () => {
    // 1) W with night_stiletto: ambush_edge (+15% true) must fire on W bonusBurst, NOT the smaller feather passive proc
    const wSystem = createHeroSystem();
    let wTested = false;
    let wAmbushTrueDmg = 0;
    let expectedWAmbushTrueDmg = 0;
    const wWorld = new SimWorld({
      seed: 9201,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: {
        ...wSystem.hooks,
        onHeroDamageDealt(ctx, hero, target, amount, damageType, sourceKind) {
          if (hero.isPlayer && damageType === 'true' && sourceKind === 'other') {
            wAmbushTrueDmg += amount;
          }
          wSystem.hooks.onHeroDamageDealt?.(ctx, hero, target, amount, damageType, sourceKind);
        },
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !wTested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 1) {
              while ((hero.level ?? 1) < 12) {
                wSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.items = ['night_stiletto'];
              wSystem.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              const target = ctx.getUnit(enemies[0]!.id)!;
              for (const extra of enemies.slice(1)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: extra.id, amount: 99999, damageType: 'true' });
              }
              target.kind = 'boss';
              target.maxHp = 5000;
              target.hp = 5000;
              target.armor = 0;
              target.magicResist = 0;
              target.pos = { x: hero.pos.x, y: hero.pos.y - 140 };
              target.facing = Math.PI / 2;

              const wDef = getHeroDefinition('nightswallow').skills.W;
              const expectedWBonus =
                (wDef.baseValues[2] ?? 108) +
                (wDef.adRatio ?? 0.36) * hero.attackDamage +
                (wDef.apRatio ?? 0.45) * hero.abilityPower;
              expectedWAmbushTrueDmg = expectedWBonus * AMBUSH_EDGE_BONUS_DAMAGE_RATIO;
              wAmbushTrueDmg = 0;
              const ok = wSystem.hooks.onHeroSkillCast?.(
                ctx,
                hero,
                'W',
                { x: target.pos.x, y: target.pos.y - 30 },
                target.id,
              );
              expect(ok).toBe(true);
              wTested = true;
            }
          }
          return wSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    wWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 200 && !wTested; t += 1) {
      wWorld.step();
    }
    expect(wTested).toBe(true);
    expect(wAmbushTrueDmg).toBeCloseTo(expectedWAmbushTrueDmg, 1);

    // 2) R with night_stiletto: ambush_edge must fire on R Strike 1 physical hit, NOT feather passive
    const rSystem = createHeroSystem();
    let rTested = false;
    let rAmbushTrueDmg = 0;
    let expectedRAmbushTrueDmg = 0;
    const rWorld = new SimWorld({
      seed: 9202,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: {
        ...rSystem.hooks,
        onHeroDamageDealt(ctx, hero, target, amount, damageType, sourceKind) {
          if (hero.isPlayer && damageType === 'true' && sourceKind === 'other') {
            rAmbushTrueDmg += amount;
          }
          rSystem.hooks.onHeroDamageDealt?.(ctx, hero, target, amount, damageType, sourceKind);
        },
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !rTested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 1) {
              while ((hero.level ?? 1) < 12) {
                rSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.items = ['night_stiletto'];
              rSystem.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              const target = ctx.getUnit(enemies[0]!.id)!;
              for (const extra of enemies.slice(1)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: extra.id, amount: 99999, damageType: 'true' });
              }
              target.kind = 'boss';
              target.maxHp = 5000;
              target.hp = 5000;
              target.armor = 0;
              target.magicResist = 0;
              target.pos = { x: hero.pos.x, y: hero.pos.y - 140 };

              const rDef = getHeroDefinition('nightswallow').skills.R;
              const strike1Amt = ((rDef.baseValues[1] ?? 320) + (rDef.adRatio ?? 1.0) * hero.attackDamage) * 0.3;
              expectedRAmbushTrueDmg = strike1Amt * AMBUSH_EDGE_BONUS_DAMAGE_RATIO;
              rAmbushTrueDmg = 0;
              const ok = rSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', target.pos, target.id);
              expect(ok).toBe(true);
              rTested = true;
            }
          }
          return rSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    rWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 200 && !rTested; t += 1) {
      rWorld.step();
    }
    expect(rTested).toBe(true);
    expect(rAmbushTrueDmg).toBeCloseTo(expectedRAmbushTrueDmg, 1);

    // 3) Lv12 R overkill splash with breaker_greatsword + Lanternkeeper「守望余辉」mark on shielded neighbor:
    //    splash must deal strictly overkillDamage (zero secondary siege_breaker +20% or Lanternkeeper +8%!)
    const splashSystem = createHeroSystem();
    let splashTested = false;
    let expectedOverkill = 0;
    let neighborEffectiveLoss = 0;
    const splashWorld = new SimWorld({
      seed: 9203,
      mode: 'standard_three_lane',
      heroIds: ['nightswallow', 'lanternkeeper', 'ironwall'],
      hooks: {
        ...splashSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !splashTested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            const lk = ctx.world.units.find(
              (u) => u.alive && u.kind === 'hero' && u.heroId === 'lanternkeeper',
            );
            if (enemies.length >= 2 && lk) {
              while ((hero.level ?? 1) < 12) {
                splashSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.items = ['breaker_greatsword'];
              splashSystem.hooks.onHeroTick?.(ctx, hero);
              hero.mana = hero.maxMana;
              const victim = ctx.getUnit(enemies[0]!.id)!;
              const neighbor = ctx.getUnit(enemies[1]!.id)!;
              for (const extra of enemies.slice(2)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: extra.id, amount: 99999, damageType: 'true' });
              }
              victim.maxHp = 1200;
              victim.hp = 600;
              victim.shield = 0;
              victim.armor = 0;
              victim.magicResist = 0;
              victim.pos = { x: hero.pos.x, y: hero.pos.y - 120 };

              neighbor.maxHp = 3000;
              neighbor.hp = 3000;
              neighbor.armor = 0;
              neighbor.magicResist = 0;
              neighbor.pos = { x: victim.pos.x + 55, y: victim.pos.y };
              ctx.applyStatus(neighbor.id, {
                kind: 'shield',
                sourceId: neighbor.id,
                remainingTicks: 300,
                magnitude: 800,
              });
              // Mark neighbor via Lanternkeeper W + empowered basic attack so neighbor carries「守望余辉」+8% mark
              const liveLk = ctx.getUnit(lk.id)!;
              liveLk.pos = { x: neighbor.pos.x, y: neighbor.pos.y + 120 };
              liveLk.mana = liveLk.maxMana;
              splashSystem.hooks.onHeroSkillCast?.(ctx, liveLk, 'W', liveLk.pos, liveLk.id);
              ctx.applyDamage({
                sourceId: liveLk.id,
                targetId: neighbor.id,
                amount: 10,
                damageType: 'physical',
                sourceKind: 'basic_attack',
              });

              expect(neighbor.shield).toBeGreaterThan(0);
              expect(
                neighbor.statuses.some((s) => s.kind === 'mark' && s.sourceId === liveLk.id),
              ).toBe(true);
              const preNeighborEffHp = neighbor.hp + neighbor.shield;
              const preview = computeNightswallowRExecuteThreshold(hero, victim, 0, 0, false);
              expectedOverkill = preview.totalExpectedDamage - 600;

              const ok = splashSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', victim.pos, victim.id);
              expect(ok).toBe(true);
              expect(victim.alive).toBe(false);
              neighborEffectiveLoss = preNeighborEffHp - (neighbor.hp + neighbor.shield);
              splashTested = true;
            }
          }
          return splashSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    splashWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 200 && !splashTested; t += 1) {
      splashWorld.step();
    }
    expect(splashTested).toBe(true);
    expect(expectedOverkill).toBeGreaterThan(200);
    expect(neighborEffectiveLoss).toBeCloseTo(expectedOverkill, 1);

    // 4) Q primary convergence skips closer invulnerable enemy so real enemy inside 72px gets full 1.65x;
    //    rooted R with featherReady=false does not apply phantom mark to invulnerable target
    const qrSystem = createHeroSystem();
    let qrTested = false;
    let realQDamageTaken = 0;
    let expectedRealQDoubleDamage = 0;
    let invulnMarksAfterRootedR = -1;
    let featherReadyBeforeRootedR = true;
    let rootedRCasted = false;
    let activeMarkedAfterRootedR = -1;
    const qrWorld = new SimWorld({
      seed: 9204,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: {
        ...qrSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !qrTested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 2) {
              while ((hero.level ?? 1) < 6) {
                qrSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              const inv = ctx.getUnit(enemies[0]!.id)!;
              const real = ctx.getUnit(enemies[1]!.id)!;
              for (const extra of enemies.slice(2)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: extra.id, amount: 99999, damageType: 'true' });
              }
              const aimPoint = { x: hero.pos.x, y: hero.pos.y - 160 };
              inv.pos = { x: aimPoint.x, y: aimPoint.y }; // dist 0 from aimPoint!
              ctx.applyStatus(inv.id, {
                kind: 'invulnerable',
                sourceId: inv.id,
                remainingTicks: 300,
                magnitude: 1,
              });
              real.pos = { x: aimPoint.x + 30, y: aimPoint.y }; // dist 30 <= 72px converge
              real.maxHp = 2000;
              real.hp = 2000;
              real.armor = 0;
              const qDef = getHeroDefinition('nightswallow').skills.Q;
              const qBase = (qDef.baseValues[1] ?? 86) + (qDef.adRatio ?? 0.56) * hero.attackDamage;
              expectedRealQDoubleDamage = qBase * (1 + NIGHTSWALLOW_Q_DOUBLE_BONUS_RATIO);

              hero.mana = hero.maxMana;
              qrSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', aimPoint);
              realQDamageTaken = 2000 - real.hp;

              // Consume initial featherReady on `real` via a basic attack first so rooted R genuinely hits
              // the `else if (!hasInvulnerableStatus(target))` branch (unmasked!)
              ctx.applyDamage({
                sourceId: hero.id,
                targetId: real.id,
                amount: 10,
                damageType: 'physical',
                sourceKind: 'basic_attack',
              });
              featherReadyBeforeRootedR = qrSystem.getNightswallowSnapshot(
                hero.id,
                ctx.world.tick,
              ).featherReady;

              // Root Nightswallow with featherReady=false next to invulnerable enemy and cast R
              inv.pos = { x: hero.pos.x, y: hero.pos.y - 40 };
              ctx.applyStatus(hero.id, {
                kind: 'root',
                sourceId: inv.id,
                remainingTicks: 120,
                magnitude: 1,
              });
              hero.mana = hero.maxMana;
              rootedRCasted = Boolean(
                qrSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', inv.pos, inv.id),
              );
              invulnMarksAfterRootedR = inv.statuses.filter((s) => s.kind === 'mark').length;
              activeMarkedAfterRootedR = qrSystem.getNightswallowSnapshot(
                hero.id,
                ctx.world.tick,
              ).activeMarkedCount;
              qrTested = true;
            }
          }
          return qrSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    qrWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 200 && !qrTested; t += 1) {
      qrWorld.step();
    }
    expect(qrTested).toBe(true);
    expect(realQDamageTaken).toBeCloseTo(expectedRealQDoubleDamage, 1);
    expect(featherReadyBeforeRootedR).toBe(false);
    expect(rootedRCasted).toBe(true);
    expect(invulnMarksAfterRootedR).toBe(0);
    expect(activeMarkedAfterRootedR).toBe(1);
  });

  it('aligns W invulnerable-skip, E silence/interrupt preview, and Lv12 R early-stage overkill splash 1:1 in real SimWorld', () => {
    const heroSystem = createHeroSystem();
    let tested = false;
    let wPreviewTargetId: number | null = null;
    let realTargetId = -1;
    let realWLoss = 0;
    let expectedWLoss = 0;
    let ePreviewAffectedCount = -1;
    let ePreviewPriorityCount = -1;
    let actualESilenceCount = -1;
    let expectedEarlyOverkill = 0;
    let naiveFullComboOverkill = 0;
    let actualEarlySplash = 0;
    let splashPreviewIds: readonly number[] = [];
    let expectedSplashNeighborId = -1;

    const world = new SimWorld({
      seed: 9205,
      mode: 'm0_single_lane',
      heroIds: ['nightswallow'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !tested && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy');
            if (enemies.length >= 3) {
              while ((hero.level ?? 1) < 12) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              hero.mana = hero.maxMana;
              const inv = ctx.getUnit(enemies[0]!.id)!;
              const real = ctx.getUnit(enemies[1]!.id)!;
              const neighbor = ctx.getUnit(enemies[2]!.id)!;
              for (const extra of enemies.slice(3)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: extra.id, amount: 99999, damageType: 'true' });
              }

              // 1) W lands behind closer invulnerable enemy (dist 20) + slightly farther real enemy (dist 50):
              //    both preview & live W must skip inv and strike real!
              const wDest = { x: hero.pos.x, y: hero.pos.y - 160 };
              inv.pos = { x: wDest.x, y: wDest.y + 20 };
              inv.facing = Math.PI / 2;
              inv.minionArchetype = 'bomber';
              ctx.applyStatus(inv.id, {
                kind: 'invulnerable',
                sourceId: inv.id,
                remainingTicks: 300,
                magnitude: 1,
              });
              real.pos = { x: wDest.x, y: wDest.y + 50 };
              real.facing = Math.PI / 2;
              real.minionArchetype = 'healer';
              real.maxHp = 2000;
              real.hp = 2000;
              real.armor = 0;
              real.magicResist = 0;
              realTargetId = real.id;

              neighbor.pos = { x: wDest.x + 280, y: wDest.y };
              neighbor.maxHp = 2000;
              neighbor.hp = 2000;
              neighbor.armor = 0;
              neighbor.magicResist = 0;

              const wPrev = computeNightswallowWBlinkPreview(
                hero,
                wDest,
                ctx.world.units,
                0,
                ctx.world.mapWidth,
                ctx.world.mapHeight,
              );
              wPreviewTargetId = wPrev.strikeTargetId;
              expectedWLoss = wPrev.totalExpectedDamage;
              expect(heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'W', wDest)).toBe(true);
              realWLoss = 2000 - real.hp;

              // 2) E preview matches real SimWorld E silence count & flags healer as priority interrupt
              const ePrev = computeNightswallowEPreview(hero, ctx.world.units);
              ePreviewAffectedCount = ePrev.affectedTargetIds.length;
              ePreviewPriorityCount = ePrev.priorityInterruptTargetIds.length;
              hero.mana = hero.maxMana;
              expect(heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E')).toBe(true);
              actualESilenceCount = heroSystem.getNightswallowSnapshot(hero.id, ctx.world.tick).lastESilenceCount;

              // 3) Lv12 R early-stage kill (Strike 1 kill with hp=240): preview expectedOverkillDamage & splash targets match real SimWorld!
              real.maxHp = 1200;
              real.hp = 240;
              real.shield = 0;
              neighbor.pos = { x: real.pos.x + 60, y: real.pos.y };
              expectedSplashNeighborId = neighbor.id;
              const rPrev = computeNightswallowRExecuteThreshold(hero, real, 0, 0, true);
              expectedEarlyOverkill = rPrev.expectedOverkillDamage;
              naiveFullComboOverkill = rPrev.totalExpectedDamage - 240;
              splashPreviewIds = computeNightswallowRSplashTargets(hero, real, ctx.world.units);
              const preNeighborHp = neighbor.hp;
              hero.mana = hero.maxMana;
              expect(heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', real.pos, real.id)).toBe(true);
              expect(real.alive).toBe(false);
              actualEarlySplash = preNeighborHp - neighbor.hp;
              tested = true;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 200 && !tested; t += 1) {
      world.step();
    }
    expect(tested).toBe(true);
    expect(wPreviewTargetId).toBe(realTargetId);
    expect(expectedWLoss).toBeGreaterThan(200);
    expect(realWLoss).toBeCloseTo(expectedWLoss, 1);
    expect(ePreviewAffectedCount).toBe(1);
    expect(ePreviewPriorityCount).toBe(1);
    expect(actualESilenceCount).toBe(ePreviewAffectedCount);
    expect(splashPreviewIds).toEqual([expectedSplashNeighborId]);
    // Strike-1 early kill yields ~61.4 overkill (NOT naive full-combo total - 240 which is >500!)
    expect(expectedEarlyOverkill).toBeGreaterThan(40);
    expect(expectedEarlyOverkill).toBeLessThan(naiveFullComboOverkill - 200);
    expect(actualEarlySplash).toBeCloseTo(expectedEarlyOverkill, 1);
  });

  it('[Slice F1] Nightswallow R emits skill_cast before strikes so its own combo triggers ult_aftershock +30% shield damage, and Lv12 overkill splash includes grove_hunter', () => {
    const runUltShieldCheck = (withUltAftershock: boolean): { shieldAfterR: number; castIdx: number; firstDmgIdx: number } => {
      const heroSystem = createHeroSystem();
      const world = new SimWorld({
        seed: 20261202,
        mode: 'standard_three_lane',
        heroIds: ['nightswallow', 'ironwall', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
        hooks: createSetupHooks(heroSystem, { targetLevel: 6 }),
      });
      if (withUltAftershock) {
        const internal = world as unknown as {
          pendingDoctrineOffer: { wave: number; options: string[] } | null;
        };
        internal.pendingDoctrineOffer = { wave: 6, options: ['ult_aftershock'] };
        world.enqueueCommand({ type: 'select_doctrine', doctrineId: 'ult_aftershock' });
        world.step();
      }
      world.enqueueCommand({ type: 'start_wave_early' });
      let enemyId: number | null = null;
      const heroId = world.getWorldView().playerHeroId;
      for (let i = 0; i < 400; i += 1) {
        world.step();
        const mutableUnits = (world as unknown as { units: UnitState[] }).units;
        const enemy = mutableUnits.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
        const hero = mutableUnits.find((u) => u.id === heroId)!;
        if (enemy) {
          enemy.pos.x = hero.pos.x;
          enemy.pos.y = hero.pos.y - 120;
          enemy.maxHp = 3000;
          enemy.hp = 3000;
          enemy.armor = 0;
          enemy.magicResist = 0;
          enemy.shield = 2000;
          enemy.statuses = [
            { id: 'test_sh', kind: 'shield', sourceId: enemy.id, remainingTicks: 600, magnitude: 2000 },
          ];
          hero.mana = hero.maxMana;
          enemyId = enemy.id;
          break;
        }
      }
      expect(enemyId).not.toBeNull();
      world.enqueueCommand({
        type: 'cast_skill',
        heroId,
        slot: 'R',
        targetId: enemyId!,
      });
      const events = world.step();
      const castIdx = events.findIndex(
        (ev) => ev.type === 'skill_cast' && ev.heroId === heroId && ev.slot === 'R',
      );
      const firstDmgIdx = events.findIndex(
        (ev) => ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === enemyId,
      );
      const enemyAfter = world.getWorldView().units.find((u) => u.id === enemyId)!;
      return { shieldAfterR: enemyAfter.shield, castIdx, firstDmgIdx };
    };

    const base = runUltShieldCheck(false);
    const boosted = runUltShieldCheck(true);
    expect(boosted.castIdx).toBeGreaterThanOrEqual(0);
    expect(boosted.firstDmgIdx).toBeGreaterThan(boosted.castIdx);
    const baseShieldBroken = 2000 - base.shieldAfterR;
    const boostedShieldBroken = 2000 - boosted.shieldAfterR;
    expect(boostedShieldBroken / baseShieldBroken).toBeCloseTo(1.3, 2);

    // Lv12 R overkill splash against a Boss under grove_hunter (+15% boss dmg)
    const runBossOverkill = (withGroveHunter: boolean): number => {
      const heroSystem = createHeroSystem();
      const world = new SimWorld({
        seed: 20261202,
        mode: 'standard_three_lane',
        heroIds: ['nightswallow', 'ironwall', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
        hooks: createSetupHooks(heroSystem, { targetLevel: 12 }),
      });
      if (withGroveHunter) {
        const internal = world as unknown as {
          pendingDoctrineOffer: { wave: number; options: string[] } | null;
        };
        internal.pendingDoctrineOffer = { wave: 6, options: ['grove_hunter'] };
        world.enqueueCommand({ type: 'select_doctrine', doctrineId: 'grove_hunter' });
        world.step();
      }
      world.enqueueCommand({ type: 'start_wave_early' });
      const heroId = world.getWorldView().playerHeroId;
      let bossId: number | null = null;
      let neighborId: number | null = null;
      for (let i = 0; i < 400; i += 1) {
        world.step();
        const mutableUnits = (world as unknown as { units: UnitState[] }).units;
        const enemies = mutableUnits.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
        const hero = mutableUnits.find((u) => u.id === heroId)!;
        if (enemies.length >= 2) {
          const boss = enemies[0]!;
          const neighbor = enemies[1]!;
          boss.kind = 'boss';
          boss.pos.x = hero.pos.x;
          boss.pos.y = hero.pos.y - 120;
          boss.maxHp = 2000;
          // Leave HP just above base passive+Strike1 (~390) so grove_hunter (+15%) kills on Strike1 with real overkill
          boss.hp = 400;
          boss.armor = 0;
          boss.magicResist = 0;
          boss.shield = 0;
          neighbor.pos.x = boss.pos.x + 60;
          neighbor.pos.y = boss.pos.y;
          neighbor.maxHp = 2000;
          neighbor.hp = 2000;
          neighbor.armor = 0;
          neighbor.magicResist = 0;
          hero.mana = hero.maxMana;
          bossId = boss.id;
          neighborId = neighbor.id;
          break;
        }
      }
      expect(bossId).not.toBeNull();
      expect(neighborId).not.toBeNull();
      world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R', targetId: bossId! });
      world.step();
      const nAfter = world.getWorldView().units.find((u) => u.id === neighborId)!;
      return 2000 - nAfter.hp;
    };

    const splashBase = runBossOverkill(false);
    const splashGrove = runBossOverkill(true);
    expect(splashGrove).toBeGreaterThan(splashBase + 30);

    // Also verify Boss->Boss Lv12 overkill splash under grove_hunter does NOT double-multiply 1.15^2
    const runBossToBossSplash = (neighborKind: 'minion' | 'boss'): number => {
      const heroSystem = createHeroSystem();
      const world = new SimWorld({
        seed: 20261202,
        mode: 'standard_three_lane',
        heroIds: ['nightswallow', 'ironwall', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
        hooks: createSetupHooks(heroSystem, { targetLevel: 12 }),
      });
      const internal = world as unknown as {
        pendingDoctrineOffer: { wave: number; options: string[] } | null;
      };
      internal.pendingDoctrineOffer = { wave: 6, options: ['grove_hunter'] };
      world.enqueueCommand({ type: 'select_doctrine', doctrineId: 'grove_hunter' });
      world.step();
      world.enqueueCommand({ type: 'start_wave_early' });
      const heroId = world.getWorldView().playerHeroId;
      let bossId: number | null = null;
      let neighborId: number | null = null;
      for (let i = 0; i < 400; i += 1) {
        world.step();
        const mutableUnits = (world as unknown as { units: UnitState[] }).units;
        const enemies = mutableUnits.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
        const hero = mutableUnits.find((u) => u.id === heroId)!;
        if (enemies.length >= 2) {
          const boss = enemies[0]!;
          const neighbor = enemies[1]!;
          boss.kind = 'boss';
          boss.pos.x = hero.pos.x;
          boss.pos.y = hero.pos.y - 120;
          boss.maxHp = 2000;
          boss.hp = 400;
          boss.armor = 0;
          boss.magicResist = 0;
          boss.shield = 0;
          neighbor.kind = neighborKind;
          neighbor.pos.x = boss.pos.x + 60;
          neighbor.pos.y = boss.pos.y;
          neighbor.maxHp = 2000;
          neighbor.hp = 2000;
          neighbor.armor = 0;
          neighbor.magicResist = 0;
          hero.mana = hero.maxMana;
          bossId = boss.id;
          neighborId = neighbor.id;
          break;
        }
      }
      world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R', targetId: bossId! });
      const stepEvents = world.step();
      return stepEvents
        .filter(
          (ev) =>
            ev.type === 'damage' &&
            ev.damageType === 'true' &&
            ev.sourceId === heroId &&
            ev.targetId === neighborId,
        )
        .reduce((sum, ev) => sum + (ev.type === 'damage' ? ev.amount : 0), 0);
    };
    const splashToMinion = runBossToBossSplash('minion');
    const splashToBoss = runBossToBossSplash('boss');
    expect(splashToMinion).toBeGreaterThan(40);
    expect(splashToBoss).toBeCloseTo(splashToMinion, 1);
  });
});
