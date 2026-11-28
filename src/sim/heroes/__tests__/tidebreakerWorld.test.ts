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
  TIDEBREAKER_MAX_MISSING_HP_RATIO,
  TIDEBREAKER_R_MAX_MISSING_BONUS,
  getTidebreakerPassiveBonuses,
} from '../tidebreaker';

interface WorldSetupOptions {
  targetLevel: number;
  lowHpRatio?: number;
  makeFirstEnemyShieldFront?: boolean;
}

function createSetupHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: WorldSetupOptions,
): HeroModuleHooks {
  let leveled = false;
  let tweakedShield = false;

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
        if (options.lowHpRatio !== undefined) {
          hero.hp = Math.max(1, hero.maxHp * options.lowHpRatio);
        }
      }
      if (options.makeFirstEnemyShieldFront && !tweakedShield && hero.isPlayer) {
        const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
        if (enemy) {
          const live = ctx.getUnit(enemy.id);
          if (live) {
            live.minionArchetype = 'shield';
            live.armor = 0;
            live.maxHp = 2500;
            live.hp = 2500;
            // Face directly south toward Tidebreaker so SimWorld's 45% front-shield check triggers
            live.facing = Math.PI / 2;
            tweakedShield = true;
          }
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };
}

describe('Tidebreaker (断潮客) real SimWorld M1 integration', () => {
  it('breaks front-facing M1 shield minion 45% reduction with R, executes Q1->Q2 combo, and matches deterministic replay', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: WorldSetupOptions = {
      targetLevel: 12,
      lowHpRatio: 0.4, // 60% 已损血 -> 被动 +36% 伤害 +21% 攻速
      makeFirstEnemyShieldFront: true,
    };

    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    // Advance until Tidebreaker is within 420px south of the front-facing shield minion
    let shieldTargetId: number | null = null;
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const hero = v.units.find((u) => u.id === heroId)!;
      const shieldEnemy = v.units.find(
        (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'shield',
      );
      if (shieldEnemy && Math.hypot(shieldEnemy.pos.x - hero.pos.x, shieldEnemy.pos.y - hero.pos.y) <= 400) {
        shieldTargetId = shieldEnemy.id;
        break;
      }
    }
    expect(shieldTargetId).not.toBeNull();
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    const preRView = world.getWorldView();
    const heroPreR = preRView.units.find((u) => u.id === heroId)!;
    const shieldPreR = preRView.units.find((u) => u.id === shieldTargetId)!;

    // 明确验证施放 R 瞬间玄冥盾卫确实正面朝向断潮客（dot >= 0.342，触发 SimWorld 正面 45% 减伤分支）
    const toHeroX = heroPreR.pos.x - shieldPreR.pos.x;
    const toHeroY = heroPreR.pos.y - shieldPreR.pos.y;
    const toHeroLen = Math.hypot(toHeroX, toHeroY);
    const frontDot =
      (toHeroX / toHeroLen) * Math.cos(shieldPreR.facing) +
      (toHeroY / toHeroLen) * Math.sin(shieldPreR.facing);
    expect(frontDot).toBeGreaterThanOrEqual(0.342);
    expect(shieldPreR.armor).toBe(0);

    // 精确计算破盾后应有的全额物理大招伤害（若未抵消 45% 正面减伤则只有 55% ≈ 530，必然失败！）
    const { missingHpRatio, damageMult } = getTidebreakerPassiveBonuses(heroPreR);
    const ultMissingMult =
      1 + (missingHpRatio / TIDEBREAKER_MAX_MISSING_HP_RATIO) * TIDEBREAKER_R_MAX_MISSING_BONUS;
    const expectedFullUlt = (390 + 1.15 * heroPreR.attackDamage) * damageMult * ultMissingMult;

    // 施放大招「沧海一断」横扫整条兵线（包含正面朝向断潮客的玄冥盾卫）
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: { x: shieldPreR.pos.x, y: shieldPreR.pos.y },
    });
    const rEvents = world.step();
    const shieldDmgEvent = rEvents.find(
      (ev) => ev.type === 'damage' && ev.sourceId === heroId && ev.targetId === shieldTargetId,
    );
    expect(shieldDmgEvent).toBeDefined();
    if (shieldDmgEvent && shieldDmgEvent.type === 'damage') {
      // 允许 1 帧回血微差（~0.2%），严格落在全额破盾伤区间而非 55% 减伤区间
      expect(shieldDmgEvent.amount).toBeGreaterThan(expectedFullUlt * 0.98);
      expect(shieldDmgEvent.amount).toBeLessThan(expectedFullUlt * 1.02);
    }

    // 接着施放 Q1 突进斩击该盾卫，验证实时解锁零蓝耗 Q2 并完成二段回潮斩
    const midView = world.getWorldView();
    const shieldMid = midView.units.find((u) => u.id === shieldTargetId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: { x: shieldMid.pos.x, y: shieldMid.pos.y },
    });
    world.step();
    expect(heroSystem.getTidebreakerSnapshot(heroId, world.getWorldView().units.find((u) => u.id === heroId)).q2Ready).toBe(true);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q' });
    world.step();
    const postQ2Hero = world.getWorldView().units.find((u) => u.id === heroId)!;
    expect(heroSystem.getTidebreakerSnapshot(heroId, postQ2Hero).q2Ready).toBe(false);
    expect(postQ2Hero.skillCooldownTicks?.Q).toBeGreaterThan(0);

    // 开启 W 饮潮架势并推进 2 秒，验证正常结算且整场确定性重放摘要完全一致
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    for (let i = 0; i < 2 * SIM_TICK_RATE; i += 1) {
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
});
