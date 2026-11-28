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
  LANTERNKEEPER_R_DURATION_TICKS,
  LANTERNKEEPER_W_TOWER_AS_BUFF,
} from '../lanternkeeper';

interface LanternWorldOptions {
  targetLevel: number;
}

function createSetupHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: LanternWorldOptions,
): HeroModuleHooks {
  let leveled = false;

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
          hero.hp = Math.round(hero.maxHp * 0.5);
          hero.mana = hero.maxMana;
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

describe('Lanternkeeper (灯语者) real SimWorld M1 integration', () => {
  it('shields & boosts outer tower attack speed with W, cleanses/invulns team & fortifies tower with Lv12 R, and replays deterministically with onMatchReset', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: LanternWorldOptions = { targetLevel: 12 };

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['lanternkeeper', 'windplume'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const initView = world.getWorldView();
    const heroId = initView.playerHeroId;
    const tower = initView.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;
    expect(tower).toBeDefined();

    // Move Lanternkeeper within 260px of the watchtower
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });
    for (let i = 0; i < 3 * SIM_TICK_RATE; i += 1) {
      world.step();
      const h = world.getWorldView().units.find((u) => u.id === heroId)!;
      if (Math.hypot(h.pos.x - tower.pos.x, h.pos.y - tower.pos.y) <= 220) {
        break;
      }
    }
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    // 1) Cast W「烽垣星盾」onto the watchtower -> real SimWorld tower gains +35% shield AND +20% attack_speed_buff!
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'W',
      targetId: tower.id,
      targetPos: { ...tower.pos },
    });
    world.step();

    const afterW = world.getWorldView();
    const shieldedTower = afterW.units.find((u) => u.id === tower.id)!;
    expect(shieldedTower.shield).toBeGreaterThan(400);
    expect(
      shieldedTower.statuses.some(
        (s) => s.kind === 'attack_speed_buff' && s.magnitude === LANTERNKEEPER_W_TOWER_AS_BUFF,
      ),
    ).toBe(true);
    expect(heroSystem.getLanternkeeperSnapshot(heroId, afterW.tick).lastWTargetKind).toBe('tower');
    expect(heroSystem.getLanternkeeperSnapshot(heroId, afterW.tick).afterglowAttackReady).toBe(true);

    // 2) Cast E「引路风灯」northward + Q「明灯甘露」at hero's position (self-heal!)
    const heroBeforeQ = afterW.units.find((u) => u.id === heroId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'E',
      targetPos: { x: heroBeforeQ.pos.x, y: heroBeforeQ.pos.y - 300 },
    });
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: { ...heroBeforeQ.pos },
    });
    world.step();
    const heroAfterQ = world.getWorldView().units.find((u) => u.id === heroId)!;
    expect(heroAfterQ.hp).toBeGreaterThan(heroBeforeQ.hp);

    // 3) Cast Lv12 R「不灭长明」-> all ally heroes get invulnerable, nearby tower gets 35% DR + shield, and end heal fires after 2.8s!
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R' });
    world.step();
    const afterR = world.getWorldView();
    const allyHeroesAfterR = afterR.units.filter((u) => u.alive && u.team === 'ally' && u.kind === 'hero');
    expect(allyHeroesAfterR.length).toBeGreaterThanOrEqual(2);
    for (const ah of allyHeroesAfterR) {
      expect(ah.statuses.some((s) => s.kind === 'invulnerable')).toBe(true);
    }
    const towerAfterR = afterR.units.find((u) => u.id === tower.id)!;
    expect(towerAfterR.statuses.some((s) => s.kind === 'damage_reduction' && s.magnitude === 0.35)).toBe(true);

    // Step past 2.8s invulnerability expiry so R end-heal triggers cleanly
    for (let i = 0; i < LANTERNKEEPER_R_DURATION_TICKS[1]! + 10; i += 1) {
      world.step();
    }

    const finalView = world.getWorldView();
    // Replay reusing the SAME heroSystem to prove contracts v1.3 onMatchReset!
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
