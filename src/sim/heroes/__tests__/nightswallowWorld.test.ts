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
import { computeNightswallowRExecuteThreshold } from '../nightswallow';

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
});
