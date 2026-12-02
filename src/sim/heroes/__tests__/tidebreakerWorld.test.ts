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
  TIDEBREAKER_Q2_EXECUTE_VFX_TICKS,
  TIDEBREAKER_R_MAX_MISSING_BONUS,
  TIDEBREAKER_R_SHATTER_VFX_TICKS,
  TIDEBREAKER_W_COUNTER_FLASH_TICKS,
  computeTidebreakerEPreview,
  computeTidebreakerQPreview,
  computeTidebreakerRPreview,
  computeTidebreakerRTargetMultiplier,
  computeTidebreakerWPreview,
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
      (270 + 0.8 * heroPreR.attackDamage) * (damageMult + ultExtraMissingBonus);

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

  it('[R4-CROSS-1] blocks E mark/slow/pull and R falloff theft on out-of-leash (>345px) dormant beast, and blocks Q2 unlock on zero-damage invulnerable target', () => {
    const heroSystem = createHeroSystem();
    let beastTested = false;
    let beastId = -1;
    let beastMaxHp = 0;
    let beastInitialPos = { x: 0, y: 0 };
    let trailingEnemyId = -1;
    let trailingExpectedFullR = 0;
    let trailingActualRDamage = 0;

    const world = new SimWorld({
      seed: 6621,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'ironwall', 'windplume'],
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
            const enemyMinion = ctx.world.units.find(
              (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
            );
            if (!beast || !enemyMinion) {
              return heroSystem.hooks.onHeroTick?.(ctx, hero);
            }
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy' && u.id !== enemyMinion.id) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              } else if (u.alive && u.kind === 'hero' && !u.isPlayer) {
                const liveComp = ctx.getUnit(u.id);
                if (liveComp) liveComp.pos = { x: 100, y: 1200 };
              }
            }
            while ((hero.level ?? 1) < 6) {
              heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
            }
            beastId = beast.id;
            beastMaxHp = beast.maxHp;
            beastInitialPos = { x: beast.pos.x, y: beast.pos.y };

            // Stand 355px horizontally from lair (> 345px beast leash, cleanly inside E 380px & R 620px!)
            const dirSign = beast.pos.x > ctx.world.mapWidth * 0.5 ? -1 : 1;
            hero.pos = { x: beast.pos.x + dirSign * 355, y: beast.pos.y };
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;

            // Place trailing minion 90px BEHIND the dormant beast along the same R line (445px from Tidebreaker)
            const liveTrailing = ctx.getUnit(enemyMinion.id)!;
            liveTrailing.pos = { x: beast.pos.x - dirSign * 90, y: beast.pos.y };
            liveTrailing.armor = 0;
            liveTrailing.maxHp = 3000;
            liveTrailing.hp = 3000;
            trailingEnemyId = liveTrailing.id;

            // 1) Cast E directly onto the dormant beast at 355px -> must NOT damage, slow, pull, or mark!
            heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E', { x: beast.pos.x, y: beast.pos.y });

            // 2) Cast R right through the dormant beast into the trailing minion -> beast untouched AND minion takes full 100% hitOrder=0 damage!
            const { missingHpRatio, damageMult } = getTidebreakerPassiveBonuses(hero);
            const ultExtra =
              (missingHpRatio / TIDEBREAKER_MAX_MISSING_HP_RATIO) * TIDEBREAKER_R_MAX_MISSING_BONUS;
            const rDef = getHeroDefinition('tidebreaker').skills.R;
            trailingExpectedFullR =
              ((rDef.baseValues[0] ?? 195) + (rDef.adRatio ?? 0.92) * hero.attackDamage) *
              (damageMult + ultExtra);

            hero.mana = hero.maxMana;
            const hpBeforeR = liveTrailing.hp;
            heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R', { x: liveTrailing.pos.x, y: liveTrailing.pos.y });
            trailingActualRDamage = hpBeforeR - liveTrailing.hp;
            beastTested = true;
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    for (let t = 0; t < 35000; t += 1) {
      const v = world.getReadOnlyWorldView();
      if (v.phase === 'prep') world.enqueueCommand({ type: 'start_wave_early' });
      world.step();
      if (beastTested) break;
    }

    expect(beastTested).toBe(true);
    const liveBeast = world.getWorldView().units.find((u) => u.id === beastId)!;
    expect(liveBeast.alive).toBe(true);
    expect(liveBeast.hp).toBe(beastMaxHp);
    expect(liveBeast.pos.x).toBeCloseTo(beastInitialPos.x, 3);
    expect(liveBeast.pos.y).toBeCloseTo(beastInitialPos.y, 3);
    expect(liveBeast.statuses.filter((s) => s.kind === 'slow' || s.kind === 'mark')).toHaveLength(0);
    // Trailing enemy took 100% hitOrder=0 R damage (NOT 88% hitOrder=1 falloff!)
    expect(trailingEnemyId).toBeGreaterThan(0);
    expect(trailingActualRDamage).toBeGreaterThan(trailingExpectedFullR * 0.98);
    expect(trailingActualRDamage).toBeLessThan(trailingExpectedFullR * 1.02);

    // 3) Q1 hitting ONLY a zero-damage invulnerable target (same dealt === 0 path as returning beast) must NOT unlock Q2!
    const q1System = createHeroSystem();
    let q1Checked = false;
    let q2ReadyAfterZeroHit = true;
    let qCdAfterZeroHit = 0;

    const q1World = new SimWorld({
      seed: 6622,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker'],
      hooks: {
        ...q1System.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !q1Checked) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length >= 1) {
              const target = ctx.getUnit(enemies[0]!.id)!;
              for (const u of enemies.slice(1)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }
              hero.pos = { x: target.pos.x, y: target.pos.y + 80 };
              hero.mana = hero.maxMana;
              ctx.applyStatus(target.id, {
                kind: 'invulnerable',
                sourceId: target.id,
                remainingTicks: 120,
                magnitude: 1,
              });
              q1System.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: target.pos.x, y: target.pos.y });
              q2ReadyAfterZeroHit = q1System.getTidebreakerSnapshot(hero.id, hero).q2Ready;
              qCdAfterZeroHit = hero.skillCooldownTicks?.Q ?? 0;
              q1Checked = true;
            }
          }
          return q1System.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    q1World.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE; i += 1) {
      q1World.step();
      if (q1Checked) break;
    }

    expect(q1Checked).toBe(true);
    expect(q2ReadyAfterZeroHit).toBe(false);
    expect(qCdAfterZeroHit).toBeGreaterThan(0);
  });

  it('matches 1:1 Q1/Q2/W/E/R previews against live SimWorld casts, emits 破浪斩杀 & 断潮破盾 zones, and preserves deterministic replay parity', () => {
    const createPreviewWorldHooks = (
      heroSystem: ReturnType<typeof createHeroSystem>,
      idsOut?: { shieldId?: number; eliteId?: number; lowExecId?: number },
    ): HeroModuleHooks => {
      let leveled = false;
      let formedPack = false;
      return {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !leveled) {
            leveled = true;
            for (let lv = hero.level ?? 1; lv < 12; lv += 1) {
              heroSystem.grantXp(hero, getXpToNextLevel(lv), ctx);
            }
            hero.hp = hero.maxHp * 0.55;
            hero.mana = hero.maxMana;
          }
          if (hero.isPlayer && !formedPack) {
            const enemies = ctx.world.units.filter(
              (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
            );
            if (enemies.length >= 3 && enemies[0]!.pos.y >= 260) {
              const liveShield = ctx.getUnit(enemies[0]!.id);
              const liveElite = ctx.getUnit(enemies[1]!.id);
              const liveLowExec = ctx.getUnit(enemies[2]!.id);
              if (liveShield && liveElite && liveLowExec) {
                liveShield.minionArchetype = 'shield';
                liveShield.armor = 0;
                liveShield.maxHp = 2600;
                liveShield.hp = 2600;
                liveShield.facing = Math.PI / 2;

                liveElite.minionArchetype = 'elite';
                liveElite.armor = 0;
                liveElite.maxHp = 2800;
                liveElite.hp = 2800;
                liveElite.pos.x = liveShield.pos.x;
                liveElite.pos.y = liveShield.pos.y - 80;

                liveLowExec.armor = 0;
                liveLowExec.maxHp = 4000;
                liveLowExec.hp = 1200; // 30% HP < 35% execute threshold (survives E + Q1 so Q2 executes it)
                liveLowExec.pos.x = liveShield.pos.x + 28;
                liveLowExec.pos.y = liveShield.pos.y + 18;

                if (idsOut) {
                  idsOut.shieldId = liveShield.id;
                  idsOut.eliteId = liveElite.id;
                  idsOut.lowExecId = liveLowExec.id;
                }
                formedPack = true;
              }
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      };
    };

    const ids: { shieldId?: number; eliteId?: number; lowExecId?: number } = {};
    const heroSystem = createHeroSystem();
    const world = new SimWorld({
      seed: 20261130,
      mode: 'm0_single_lane',
      heroIds: ['tidebreaker'],
      hooks: createPreviewWorldHooks(heroSystem, ids),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });

    let inEngagementRange = false;
    for (let i = 0; i < 8 * SIM_TICK_RATE; i += 1) {
      world.step();
      if (ids.shieldId !== undefined && ids.eliteId !== undefined && ids.lowExecId !== undefined) {
        const v = world.getWorldView();
        const hero = v.units.find((u) => u.id === heroId)!;
        const elite = v.units.find((u) => u.id === ids.eliteId);
        if (elite && Math.hypot(elite.pos.x - hero.pos.x, elite.pos.y - hero.pos.y) <= 300) {
          inEngagementRange = true;
          break;
        }
      }
    }
    expect(inEngagementRange).toBe(true);
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
    world.step();

    // 1) E preview vs live E cast (elite pull & mark 1:1 parity)
    const viewBeforeE = world.getWorldView();
    const heroBeforeE = viewBeforeE.units.find((u) => u.id === heroId)!;
    const eliteBeforeE = viewBeforeE.units.find((u) => u.id === ids.eliteId)!;
    const ePrev = computeTidebreakerEPreview(
      heroBeforeE,
      viewBeforeE.units,
      eliteBeforeE.pos,
      viewBeforeE.mapWidth,
      viewBeforeE.mapHeight,
    );
    expect(ePrev.canCast).toBe(true);
    expect(ePrev.pullAndMarkTargetIds).toContain(ids.eliteId);
    const elitePullPrev = ePrev.pullPreviews.find((p) => p.targetId === ids.eliteId);
    expect(elitePullPrev).toBeDefined();

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'E', targetPos: eliteBeforeE.pos });
    world.step();
    const viewAfterE = world.getWorldView();
    const eliteAfterE = viewAfterE.units.find((u) => u.id === ids.eliteId)!;
    // Allow 1-tick post-pull lane step (~0.8px) while confirming exact pull parity
    expect(Math.abs(eliteAfterE.pos.y - elitePullPrev!.toPos.y)).toBeLessThanOrEqual(2);
    expect(eliteAfterE.statuses.some((s) => s.kind === 'mark' && s.sourceId === heroId)).toBe(true);

    // 2) Q1 preview vs live Q1 dash + Q2 unlock
    const heroBeforeQ1 = viewAfterE.units.find((u) => u.id === heroId)!;
    const lowExecBeforeQ1 = viewAfterE.units.find((u) => u.id === ids.lowExecId)!;
    const q1Prev = computeTidebreakerQPreview(
      heroBeforeQ1,
      viewAfterE.units,
      false,
      lowExecBeforeQ1.pos,
      viewAfterE.mapWidth,
      viewAfterE.mapHeight,
    );
    expect(q1Prev.canCast).toBe(true);
    expect(q1Prev.isQ2).toBe(false);
    expect(q1Prev.hitTargetIds.length).toBeGreaterThanOrEqual(1);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q', targetPos: lowExecBeforeQ1.pos });
    world.step();
    const viewAfterQ1 = world.getWorldView();
    const heroAfterQ1 = viewAfterQ1.units.find((u) => u.id === heroId)!;
    expect(heroAfterQ1.pos.x).toBeCloseTo(q1Prev.endPos.x, 0);
    expect(heroAfterQ1.pos.y).toBeCloseTo(q1Prev.endPos.y, 0);
    expect(heroSystem.getTidebreakerSnapshot(heroId, heroAfterQ1).q2Ready).toBe(true);

    // 3) Q2 preview vs live Q2 + pure-visual '破浪斩杀' zone & telemetry
    const q2Prev = computeTidebreakerQPreview(
      heroAfterQ1,
      viewAfterQ1.units,
      true,
      undefined,
      viewAfterQ1.mapWidth,
      viewAfterQ1.mapHeight,
    );
    expect(q2Prev.isQ2).toBe(true);
    expect(q2Prev.canCast).toBe(true);
    expect(q2Prev.executeTargetIds).toContain(ids.lowExecId);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'Q' });
    world.step();
    const viewAfterQ2 = world.getWorldView();
    const heroAfterQ2 = viewAfterQ2.units.find((u) => u.id === heroId)!;
    const execZone = viewAfterQ2.zones.find((z) => z.label === '破浪斩杀');
    expect(execZone).toBeDefined();
    expect(execZone?.totalTicks).toBe(TIDEBREAKER_Q2_EXECUTE_VFX_TICKS);
    expect(execZone?.color).toBe(0xf2b84b);
    expect(execZone?.dps).toBeUndefined();
    expect(execZone?.slowMagnitude).toBeUndefined();
    const snapQ2 = heroSystem.getTidebreakerSnapshot(heroId, heroAfterQ2);
    expect(snapQ2.lastQ2ExecuteCount).toBe(q2Prev.executeTargetIds.length);
    expect(snapQ2.q2ExecuteFlashRemainingSeconds).toBeGreaterThan(2.0);

    // 4) R preview vs live R + pure-visual '断潮破盾' zone & telemetry
    const shieldBeforeR = viewAfterQ2.units.find((u) => u.id === ids.shieldId)!;
    const rPrev = computeTidebreakerRPreview(heroAfterQ2, viewAfterQ2.units, shieldBeforeR.pos);
    expect(rPrev.canCast).toBe(true);
    const predictedShatterCount = rPrev.targets.filter((t) => t.shattersShieldOrDr).length;
    expect(predictedShatterCount).toBeGreaterThanOrEqual(1);

    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R', targetPos: shieldBeforeR.pos });
    world.step();
    const viewAfterR = world.getWorldView();
    const heroAfterR = viewAfterR.units.find((u) => u.id === heroId)!;
    const shatterZone = viewAfterR.zones.find((z) => z.label === '断潮破盾');
    expect(shatterZone).toBeDefined();
    expect(shatterZone?.totalTicks).toBe(TIDEBREAKER_R_SHATTER_VFX_TICKS);
    expect(shatterZone?.color).toBe(0xffba7a);
    expect(shatterZone?.dps).toBeUndefined();
    expect(shatterZone?.slowMagnitude).toBeUndefined();
    const snapR = heroSystem.getTidebreakerSnapshot(heroId, heroAfterR);
    expect(snapR.lastRShieldShatterCount).toBe(predictedShatterCount);
    expect(snapR.rSummaryFlashRemainingSeconds).toBeGreaterThan(3.5);

    // 5) W stance preview vs live counter burst expiry (full flash duration on trigger tick!)
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    let wBurstVerified = false;
    let lastWPreviewHitCount = 0;
    for (let t = 0; t < 2 * SIM_TICK_RATE; t += 1) {
      const preStepView = world.getWorldView();
      const preStepHero = preStepView.units.find((u) => u.id === heroId)!;
      const preStepSnap = heroSystem.getTidebreakerSnapshot(heroId, preStepHero);
      const wPrev = computeTidebreakerWPreview(
        preStepHero,
        preStepView.units,
        preStepSnap.stanceStoredDamage,
      );
      lastWPreviewHitCount = wPrev.hitTargetIds.length;
      world.step();
      const postStepView = world.getWorldView();
      if (postStepView.zones.some((z) => z.label === '饮潮反震')) {
        const postStepHero = postStepView.units.find((u) => u.id === heroId)!;
        const postStepSnap = heroSystem.getTidebreakerSnapshot(heroId, postStepHero);
        expect(lastWPreviewHitCount).toBeGreaterThanOrEqual(1);
        expect(postStepSnap.lastWCounterHitCount).toBe(lastWPreviewHitCount);
        expect(postStepSnap.wCounterFlashRemainingSeconds).toBeCloseTo(
          TIDEBREAKER_W_COUNTER_FLASH_TICKS / SIM_TICK_RATE,
          2,
        );
        wBurstVerified = true;
        break;
      }
    }
    expect(wBurstVerified).toBe(true);

    // 6) Deterministic replay digest + Tidebreaker HUD snapshot parity
    const finalView = world.getWorldView();
    const finalHero = finalView.units.find((u) => u.id === heroId)!;
    const replaySystem = createHeroSystem();
    const replayed = runReplay(
      world.getReplayLog(),
      finalView.tick,
      createPreviewWorldHooks(replaySystem),
    );
    const replayedView = replayed.world.getWorldView();
    const replayedHero = replayedView.units.find((u) => u.id === heroId)!;
    expect(computeWorldDigest(replayedView)).toBe(computeWorldDigest(finalView));
    expect(replaySystem.getTidebreakerSnapshot(heroId, replayedHero)).toEqual(
      heroSystem.getTidebreakerSnapshot(heroId, finalHero),
    );
  });

  it('[Slice F3] syncs knownShieldAmounts after Tidebreaker R Boss shield shatter so night_stiletto ambush_edge (+15%) triggers accurately under ult_aftershock, and zeroes stance telemetry on death tick', () => {
    const heroSystem = createHeroSystem();
    let leveled = false;
    const world = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !leveled) {
            leveled = true;
            while ((hero.level ?? 1) < 6) {
              heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
            }
            hero.items = ['night_stiletto'];
            hero.hp = hero.maxHp;
            hero.mana = hero.maxMana;
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    // Activate ult_aftershock (+30% damage to enemy shields on R)
    const internal = world as unknown as {
      pendingDoctrineOffer: { wave: number; options: string[] } | null;
    };
    internal.pendingDoctrineOffer = { wave: 6, options: ['ult_aftershock'] };
    world.enqueueCommand({ type: 'select_doctrine', doctrineId: 'ult_aftershock' });
    world.step();

    world.enqueueCommand({ type: 'start_wave_early' });
    const heroId = world.getWorldView().playerHeroId;
    let bossId: number | null = null;
    for (let i = 0; i < 400; i += 1) {
      world.step();
      const mutableUnits = (world as unknown as { units: UnitState[] }).units;
      const hero = mutableUnits.find((u) => u.id === heroId)!;
      const enemy = mutableUnits.find((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
      if (enemy) {
        // Boss at 73% HP (730/1000, cleanly >70% ambush_edge threshold) with 400 shield:
        // shatterTargetDefenses strips 35% (140) -> 260 shield left.
        // R (~260 raw physical) breaks 260 shield via ult_aftershock (1.3x -> costs 200) and deals ~60 HP dmg (leaving 670/1000 = 67% HP).
        // Without knownShieldAmounts sync: prevTrackedShield=400 >= totalDealt(~320) -> estimates pre-hit HP=67% <=70% -> DROPS ambush_edge!
        // With sync: prevTrackedShield=260 -> reconstructs (670 + 320 - 260)/1000 = 73% >70% -> triggers ambush_edge (+15% true dmg)!
        enemy.kind = 'boss';
        enemy.pos.x = hero.pos.x;
        enemy.pos.y = hero.pos.y - 160;
        enemy.maxHp = 1000;
        enemy.hp = 730;
        enemy.armor = 0;
        enemy.magicResist = 0;
        enemy.shield = 400;
        enemy.statuses = [
          { id: 'boss_sh', kind: 'shield', sourceId: enemy.id, remainingTicks: 600, magnitude: 400 },
        ];
        hero.mana = hero.maxMana;
        bossId = enemy.id;
        break;
      }
    }
    expect(bossId).not.toBeNull();

    // First verify W stance death-tick telemetry zeroing on a separate snapshot check
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
    world.step();
    const liveHeroRef = (world as unknown as { units: UnitState[] }).units.find((u) => u.id === heroId)!;
    expect(heroSystem.getTidebreakerSnapshot(heroId, liveHeroRef).stanceRemainingSeconds).toBeGreaterThan(0);
    liveHeroRef.alive = false;
    liveHeroRef.hp = 0;
    const deadSnap = heroSystem.getTidebreakerSnapshot(heroId, liveHeroRef);
    expect(deadSnap.stanceRemainingSeconds).toBe(0);
    expect(deadSnap.stanceStoredDamage).toBe(0);
    liveHeroRef.alive = true;
    liveHeroRef.hp = liveHeroRef.maxHp;

    // Now cast R onto the 73% HP shielded Boss -> ambush_edge (+15% true damage) MUST fire!
    const bossRef = (world as unknown as { units: UnitState[] }).units.find((u) => u.id === bossId)!;
    world.enqueueCommand({
      type: 'cast_skill',
      heroId,
      slot: 'R',
      targetPos: { x: bossRef.pos.x, y: bossRef.pos.y },
    });
    const rEvents = world.step();
    const ambushTrueHits = rEvents.filter(
      (ev): ev is Extract<(typeof rEvents)[number], { type: 'damage' }> =>
        ev.type === 'damage' &&
        ev.sourceId === heroId &&
        ev.targetId === bossId &&
        ev.damageType === 'true',
    );
    expect(ambushTrueHits.length).toBeGreaterThanOrEqual(1);
    expect(ambushTrueHits[0]!.amount).toBeGreaterThan(30);
  });
});
