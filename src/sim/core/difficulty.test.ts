import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_CONFIGS,
  getDifficultyConfig,
  loadSavedDifficulty,
  parseDifficulty,
  saveDifficulty,
  type DifficultyStorageLike,
} from './difficulty.ts';
import { computeWorldDigest } from './replay.ts';
import { SimWorld } from './world.ts';

function makeMemoryStorage(): DifficultyStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
}

describe('Three-tier difficulty system (easy / normal / hard)', () => {
  it('parses, persists, and falls back to normal safely under invalid or throwing storage', () => {
    expect(parseDifficulty('easy')).toBe('easy');
    expect(parseDifficulty(' HARD ')).toBe('hard');
    expect(parseDifficulty('unknown')).toBe(DEFAULT_DIFFICULTY);
    expect(parseDifficulty(null)).toBe(DEFAULT_DIFFICULTY);

    const mem = makeMemoryStorage();
    expect(loadSavedDifficulty(mem)).toBe('normal');
    saveDifficulty('hard', mem);
    expect(loadSavedDifficulty(mem)).toBe('hard');
    saveDifficulty('easy', mem);
    expect(loadSavedDifficulty(mem)).toBe('easy');

    const brokenStorage: DifficultyStorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveDifficulty('hard', brokenStorage)).not.toThrow();
    expect(loadSavedDifficulty(brokenStorage)).toBe('normal');
  });

  it('keeps normal 100% bit-identical to default SimWorld and scales starting gold, W1 enemies, and W5 Boss monotonically', () => {
    const runProbe = (difficulty?: 'easy' | 'normal' | 'hard') => {
      let w1EnemyHp = 0;
      let w5BossHp = 0;
      let w5BossAd = 0;
      const world = new SimWorld({
        seed: 20261201,
        mode: 'standard_three_lane',
        ...(difficulty ? { difficulty } : {}),
        hooks: {
          onHeroTick(ctx, hero) {
            if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
            if (ctx.world.wave === 1 && w1EnemyHp === 0) {
              const e = ctx.world.units.find(
                (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'melee',
              );
              if (e) w1EnemyHp = e.maxHp;
            }
            if (ctx.world.wave === 5 && w5BossHp === 0) {
              const b = ctx.world.units.find((u) => u.alive && u.kind === 'boss');
              if (b) {
                w5BossHp = b.maxHp;
                w5BossAd = b.attackDamage;
              }
            }
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 999999,
                  damageType: 'true',
                });
              }
            }
          },
        },
      });
      const startGold = world.getReadOnlyWorldView().economy.gold;
      for (let guard = 0; guard < 20000; guard++) {
        const v = world.getReadOnlyWorldView();
        if (v.phase === 'prep') {
          world.enqueueCommand({ type: 'start_wave_early' });
        }
        world.step();
        if (w5BossHp > 0) break;
      }
      return {
        startGold,
        w1EnemyHp,
        w5BossHp,
        w5BossAd,
        digest: computeWorldDigest(world.getReadOnlyWorldView()),
        summaryDifficulty: world.getMatchSummary().difficulty,
      };
    };

    const implicitNormal = runProbe(undefined);
    const explicitNormal = runProbe('normal');
    const easy = runProbe('easy');
    const hard = runProbe('hard');

    // Normal is 100% bit-identical to default
    expect(explicitNormal.digest).toBe(implicitNormal.digest);
    expect(explicitNormal.startGold).toBe(500);
    expect(explicitNormal.summaryDifficulty).toBe('normal');

    // Easy grants bonus starting gold and softens enemies + bosses
    expect(easy.startGold).toBe(500 + DIFFICULTY_CONFIGS.easy.startingGoldBonus);
    expect(easy.w1EnemyHp).toBeLessThan(explicitNormal.w1EnemyHp);
    expect(easy.w5BossHp).toBeLessThan(explicitNormal.w5BossHp);
    expect(easy.w5BossAd).toBeLessThan(explicitNormal.w5BossAd);
    expect(easy.summaryDifficulty).toBe('easy');

    // Hard keeps standard starting gold and strengthens enemies + bosses
    expect(hard.startGold).toBe(500);
    expect(hard.w1EnemyHp).toBeGreaterThan(explicitNormal.w1EnemyHp);
    expect(hard.w5BossHp).toBeGreaterThan(explicitNormal.w5BossHp);
    expect(hard.w5BossAd).toBeGreaterThan(explicitNormal.w5BossAd);
    expect(hard.summaryDifficulty).toBe('hard');

    expect(getDifficultyConfig('easy').enemyScaleMult).toBeLessThan(1);
    expect(getDifficultyConfig('normal').enemyScaleMult).toBe(1);
    expect(getDifficultyConfig('hard').enemyScaleMult).toBeGreaterThan(1);
  });
});
