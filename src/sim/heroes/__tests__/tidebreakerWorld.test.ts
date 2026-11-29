import { describe, expect, it } from 'vitest';
import { getHeroDefinition } from '../../../data/heroes';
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
  computeTidebreakerRTargetMultiplier,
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
  outIds?: { trailingId?: number },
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
        const enemies = ctx.world.units.filter(
          (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
        );
        if (enemies.length >= 2 && enemies[0]!.pos.y >= 240) {
          const liveShield = ctx.getUnit(enemies[0]!.id);
          const liveTrailing = ctx.getUnit(enemies[1]!.id);
          if (liveShield && liveTrailing) {
            liveShield.minionArchetype = 'shield';
            liveShield.armor = 0;
            liveShield.maxHp = 2500;
            liveShield.hp = 2500;
            // Face directly south toward Tidebreaker so SimWorld's 45% front-shield check triggers
            liveShield.facing = Math.PI / 2;

            // Place a sturdy trailing enemy 95px behind the shield minion cleanly within m0 playable bounds
            liveTrailing.armor = 0;
            liveTrailing.maxHp = 2500;
            liveTrailing.hp = 2500;
            liveTrailing.pos.x = liveShield.pos.x;
            liveTrailing.pos.y = liveShield.pos.y - 95;
            if (outIds) {
              outIds.trailingId = liveTrailing.id;
            }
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
      lowHpRatio: 0.4, // 60% 已损血 -> 被动 +30% 伤害 +16.8% 攻速
      makeFirstEnemyShieldFront: true,
    };

    const outIds: { trailingId?: number } = {};
    const world = new SimWorld({
      seed: 20261128,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker'],
      hooks: createSetupHooks(heroSystem, setupOpts, outIds),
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

    // 精确计算破盾后应有的全额物理大招伤害（与被动孤舟逆潮加法叠加；若未抵消 45% 正面减伤则只有 55%，必然失败！）
    const { missingHpRatio, damageMult } = getTidebreakerPassiveBonuses(heroPreR);
    const ultExtraMissingBonus =
      (missingHpRatio / TIDEBREAKER_MAX_MISSING_HP_RATIO) * TIDEBREAKER_R_MAX_MISSING_BONUS;
    const expectedFullUlt =
      (315 + 0.92 * heroPreR.attackDamage) * (damageMult + ultExtraMissingBonus);

    // 施放大招「沧海一断」横扫整条兵线（包含正面朝向断潮客的玄冥盾卫）
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: { x: shieldPreR.pos.x, y: shieldPreR.pos.y },
    });
    const rEvents = world.step();
    const rDamageEvents = rEvents.filter(
      (ev): ev is Extract<(typeof rEvents)[number], { type: 'damage' }> =>
        ev.type === 'damage' && ev.sourceId === heroId && ev.damageType === 'physical',
    );
    const shieldDmgEvent = rDamageEvents.find((ev) => ev.targetId === shieldTargetId);
    expect(shieldDmgEvent).toBeDefined();
    if (shieldDmgEvent) {
      // 允许 1 帧回血微差（~0.2%），严格落在全额破盾伤区间而非 55% 减伤区间
      expect(shieldDmgEvent.amount).toBeGreaterThan(expectedFullUlt * 0.98);
      expect(shieldDmgEvent.amount).toBeLessThan(expectedFullUlt * 1.02);
    }
    // 校验真实 SimWorld 纵列多目标伤害衰减：后排 2500 HP 目标按命中顺序准确吃对应衰减档（非满额）
    expect(outIds.trailingId).toBeDefined();
    expect(rDamageEvents.length).toBeGreaterThanOrEqual(2);
    const trailingHitIndex = rDamageEvents.findIndex((ev) => ev.targetId === outIds.trailingId);
    expect(trailingHitIndex).toBeGreaterThanOrEqual(1);
    const trailingDmg = rDamageEvents[trailingHitIndex]!;
    expect(trailingDmg.amount / shieldDmgEvent!.amount).toBeCloseTo(
      computeTidebreakerRTargetMultiplier(trailingHitIndex),
      2,
    );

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

  it('Q1 dashing THROUGH a front-facing shield minion uses startPos as originPos and respects 45% front DR in SimWorld', () => {
    const heroSystem = createHeroSystem();
    const setupOpts: WorldSetupOptions = {
      targetLevel: 6,
      makeFirstEnemyShieldFront: true,
    };

    const world = new SimWorld({
      seed: 20261129,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    // Walk within 130px south of the south-facing shield minion so a 250px northward Q1 dashes cleanly BEHIND it
    let shieldId: number | null = null;
    for (let i = 0; i < 8 * SIM_TICK_RATE; i += 1) {
      world.step();
      const v = world.getWorldView();
      const hero = v.units.find((u) => u.id === heroId)!;
      const shieldEnemy = v.units.find(
        (u) => u.alive && u.team === 'enemy' && u.minionArchetype === 'shield',
      );
      if (shieldEnemy) {
        const dy = hero.pos.y - shieldEnemy.pos.y;
        if (dy > 60 && dy <= 140) {
          shieldId = shieldEnemy.id;
          break;
        }
      }
    }
    expect(shieldId).not.toBeNull();
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    const preQ1View = world.getWorldView();
    const heroPreQ1 = preQ1View.units.find((u) => u.id === heroId)!;
    const shieldPreQ1 = preQ1View.units.find((u) => u.id === shieldId)!;
    expect(heroPreQ1.pos.y).toBeGreaterThan(shieldPreQ1.pos.y + 40);
    expect(shieldPreQ1.armor).toBe(0);

    // Expected raw Q1 Lv6 (rank index 1 from canonical heroes.ts definition) * passive damageMult
    const { damageMult } = getTidebreakerPassiveBonuses(heroPreQ1);
    const qSkill = getHeroDefinition('tidebreaker').skills.Q;
    const rawQ1 =
      ((qSkill.baseValues[1] ?? 90) + (qSkill.adRatio ?? 0.54) * heroPreQ1.attackDamage) *
      damageMult;
    const expectedFrontMitigated = rawQ1 * 0.55;

    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'Q',
      targetPos: { x: shieldPreQ1.pos.x, y: shieldPreQ1.pos.y - 200 },
    });
    const q1Events = world.step();

    const postQ1View = world.getWorldView();
    const heroPostQ1 = postQ1View.units.find((u) => u.id === heroId)!;
    const shieldPostQ1 = postQ1View.units.find((u) => u.id === shieldId)!;
    // Confirm Tidebreaker physically dashed BEHIND (north of) the shield minion
    expect(heroPostQ1.pos.y).toBeLessThan(shieldPostQ1.pos.y - 20);

    const shieldDmg = q1Events.find(
      (ev): ev is Extract<(typeof q1Events)[number], { type: 'damage' }> =>
        ev.type === 'damage' &&
        ev.sourceId === heroId &&
        ev.targetId === shieldId &&
        ev.damageType === 'physical',
    );
    expect(shieldDmg).toBeDefined();
    // Because Q1 passes originPos = startPos (in front of the shield), 45% front DR applies (~55% raw, NOT 100%)
    expect(shieldDmg!.amount).toBeGreaterThan(expectedFrontMitigated * 0.96);
    expect(shieldDmg!.amount).toBeLessThan(expectedFrontMitigated * 1.04);
  });
});
