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
import {
  STARSPARK_Q_DELAY_TICKS,
  STARSPARK_R_DELAY_TICKS,
  STARSPARK_R_MINI_METEOR_DELAY_TICKS,
} from '../starspark';

interface StarsparkWorldOptions {
  targetLevel: number;
}

function createSetupHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: StarsparkWorldOptions,
): HeroModuleHooks {
  let leveled = false;
  let buffedEnemies = false;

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
      if (!buffedEnemies && hero.isPlayer) {
        const enemies = ctx.world.units.filter(
          (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
        );
        if (enemies.length >= 3) {
          for (let i = 0; i < 3; i += 1) {
            const live = ctx.getUnit(enemies[i]!.id);
            if (live) {
              live.maxHp = 850;
              live.hp = 850;
              live.magicResist = 0;
            }
          }
          buffedEnemies = true;
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

describe('Starspark (观星焚烬·星火术士) real SimWorld M1 integration', () => {
  it('gathers enemies with E for mana refund, lands delayed R meteor + Lv12 mini-meteors + 3-stack chain detonation, and replays deterministically', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: StarsparkWorldOptions = { targetLevel: 12 };

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['starspark'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    // Advance until Starspark is within 320px of a cluster of >= 3 enemy minions
    let clusterCenter: { x: number; y: number } | null = null;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const hero = v.units.find((u) => u.id === heroId)!;
      const nearEnemies = v.units.filter(
        (u) =>
          u.alive &&
          u.team === 'enemy' &&
          Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= 320,
      );
      if (nearEnemies.length >= 3) {
        clusterCenter = {
          x: nearEnemies.reduce((s, u) => s + u.pos.x, 0) / nearEnemies.length,
          y: nearEnemies.reduce((s, u) => s + u.pos.y, 0) / nearEnemies.length,
        };
        break;
      }
    }
    expect(clusterCenter).not.toBeNull();
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    // 1) Cast E「聚星折跃」to gather enemies & refund mana + apply 1st 星灼 stack
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'E',
      targetPos: clusterCenter!,
    });
    world.step();
    const snapAfterE = heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick);
    expect(snapAfterE.burningEnemyCount).toBeGreaterThanOrEqual(2);
    expect(snapAfterE.lastEManaRestored).toBeGreaterThan(0);

    // 2) Cast W「炽焰星轨」+ Q「星弧爆裂」onto burning enemies -> Q expands to 155px!
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'W',
      targetPos: clusterCenter!,
    });
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: clusterCenter!,
    });
    for (let i = 0; i < STARSPARK_Q_DELAY_TICKS + 2; i += 1) {
      world.step();
    }
    expect(heroSystem.getStarsparkSnapshot(heroId, world.getWorldView().tick).lastQExpanded).toBe(
      true,
    );

    // 3) Cast R「陨星天坠」slightly ahead of current enemy pack -> 0.85s meteor + stun + 3 stacks + Lv12 mini-meteors + chain detonations!
    const preRView = world.getWorldView();
    const livingEnemies = preRView.units.filter((u) => u.alive && u.team === 'enemy');
    const rTarget = livingEnemies[0]
      ? { x: livingEnemies[0].pos.x, y: livingEnemies[0].pos.y + 45 }
      : clusterCenter!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: rTarget,
    });
    const rTotalSteps = STARSPARK_R_DELAY_TICKS + STARSPARK_R_MINI_METEOR_DELAY_TICKS + 40;
    let sawChainZone = false;
    let sawMiniMeteorZone = false;
    for (let i = 0; i < rTotalSteps; i += 1) {
      world.step();
      const v = world.getWorldView();
      if (v.zones.some((z) => z.label === '余烬星链')) sawChainZone = true;
      if (v.zones.some((z) => z.label === '小星陨')) sawMiniMeteorZone = true;
    }

    const finalView = world.getWorldView();
    const finalSnap = heroSystem.getStarsparkSnapshot(heroId, finalView.tick);
    expect(sawMiniMeteorZone).toBe(true);
    expect(sawChainZone || finalSnap.chainDetonationCount > 0).toBe(true);

    // Verify 100% deterministic replay digest parity when REUSING the same heroSystem (exercises contracts v1.3 onMatchReset!)
    const replayed = runReplay(
      world.getReplayLog(),
      finalView.tick,
      createSetupHooks(heroSystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(finalView),
    );
  });
});
