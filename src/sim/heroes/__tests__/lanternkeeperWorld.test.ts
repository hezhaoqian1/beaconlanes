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
import { getXpToNextLevel, syncHeroUnitStats } from '../leveling';
import { HERO_LIST, getHeroDefinition } from '../../../data/heroes';
import { toContractHeroDefinition } from '../../../data/contractsAdapter';
import {
  LANTERNKEEPER_R_BLOCKED_HEAL_RATIO,
  LANTERNKEEPER_R_DURATION_TICKS,
  LANTERNKEEPER_R_LV12_TOWER_DR,
  LANTERNKEEPER_W_TOWER_AS_BUFF,
  LANTERNKEEPER_W_TOWER_SHIELD_MULT,
} from '../lanternkeeper';

interface LanternWorldOptions {
  targetLevel: number;
  injectInvulnBurstOnAlly?: {
    trueDamage: number;
  };
}

function createSetupHooks(
  heroSystem: ReturnType<typeof createHeroSystem>,
  options: LanternWorldOptions,
): HeroModuleHooks {
  let leveled = false;
  let burstInjected = false;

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
      if (
        options.injectInvulnBurstOnAlly &&
        !burstInjected &&
        !hero.isPlayer &&
        hero.team === 'ally' &&
        hero.statuses.some((s) => s.kind === 'invulnerable')
      ) {
        const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
        if (enemy) {
          burstInjected = true;
          hero.hp = 1;
          ctx.applyDamage({
            sourceId: enemy.id,
            targetId: hero.id,
            amount: options.injectInvulnBurstOnAlly.trueDamage,
            damageType: 'true',
            sourceKind: 'skill',
          });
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

    // 1) Cast W「烽垣星盾」onto the watchtower -> real SimWorld tower gains +25% shield AND +20% attack_speed_buff!
    const heroPreW = world.getWorldView().units.find((u) => u.id === heroId)!;
    const wSkill = getHeroDefinition('lanternkeeper').skills.W;
    const expectedWTowerShield =
      ((wSkill.baseValues[2] ?? 220) + (wSkill.apRatio ?? 0.48) * heroPreW.abilityPower) *
      LANTERNKEEPER_W_TOWER_SHIELD_MULT;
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
    expect(shieldedTower.shield).toBeCloseTo(expectedWTowerShield, 2);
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

    // 3) Cast Lv12 R「不灭长明」-> all ally heroes get invulnerable, nearby tower gets 25% DR + shield, and end heal fires after 2.4s!
    world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'R' });
    world.step();
    const afterR = world.getWorldView();
    const allyHeroesAfterR = afterR.units.filter((u) => u.alive && u.team === 'ally' && u.kind === 'hero');
    expect(allyHeroesAfterR.length).toBeGreaterThanOrEqual(2);
    for (const ah of allyHeroesAfterR) {
      expect(ah.statuses.some((s) => s.kind === 'invulnerable')).toBe(true);
    }
    const towerAfterR = afterR.units.find((u) => u.id === tower.id)!;
    expect(
      towerAfterR.statuses.some(
        (s) => s.kind === 'damage_reduction' && s.magnitude === LANTERNKEEPER_R_LV12_TOWER_DR,
      ),
    ).toBe(true);

    // Step past 2.4s invulnerability expiry so R end-heal triggers cleanly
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

  it('converts invulnerable blocked damage into 35% end-of-R heal through real SimWorld callback without leaking HP', () => {
    const heroSystem = createHeroSystem();
    const blockedBurst = 400;
    const setupOpts: LanternWorldOptions = {
      targetLevel: 12,
      injectInvulnBurstOnAlly: { trueDamage: blockedBurst },
    };

    const world = new SimWorld({
      seed: 20261129,
      mode: 'm0_single_lane',
      heroIds: ['lanternkeeper', 'windplume'],
      hooks: createSetupHooks(heroSystem, setupOpts),
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    const initView = world.getWorldView();
    const lanternId = initView.playerHeroId;
    const allyHeroId = initView.units.find(
      (u) => u.kind === 'hero' && u.team === 'ally' && u.id !== lanternId,
    )!.id;

    // Advance until Wave 1 spawns at least one enemy unit
    for (let i = 0; i < 3 * SIM_TICK_RATE; i += 1) {
      world.step();
      if (world.getWorldView().units.some((u) => u.alive && u.team === 'enemy')) {
        break;
      }
    }

    const preRHero = world.getWorldView().units.find((u) => u.id === lanternId)!;
    const rSkill = getHeroDefinition('lanternkeeper').skills.R;
    const expectedBaseHeal =
      (rSkill.baseValues[1] ?? 165) + (rSkill.apRatio ?? 0.55) * preRHero.abilityPower;
    const expectedEndHeal = expectedBaseHeal + blockedBurst * LANTERNKEEPER_R_BLOCKED_HEAL_RATIO;

    // Cast Lv12 R: grants 2.4s invulnerability; next tick injects 400 true damage from a real enemy
    world.enqueueCommand({ type: 'cast_skill', heroId: lanternId, slot: 'R' });
    world.step();
    world.step();

    // Ally hero must suffer 0 HP loss from the 400 true damage burst while invulnerable,
    // and Lanternkeeper rescue telemetry must immediately mark 1 lethal save ('绝境救下')!
    const duringRView = world.getWorldView();
    const duringRAlly = duringRView.units.find((u) => u.id === allyHeroId)!;
    expect(duringRAlly.alive).toBe(true);
    expect(duringRAlly.hp).toBeGreaterThanOrEqual(1);
    expect(duringRAlly.statuses.some((s) => s.kind === 'invulnerable')).toBe(true);
    expect(duringRView.zones.some((z) => z.label === '长明庇护')).toBe(true);
    expect(duringRView.zones.some((z) => z.label === '绝境救下')).toBe(true);
    const midSnap = heroSystem.getLanternkeeperSnapshot(lanternId, duringRView.tick);
    expect(midSnap.eternalLethalSaveCount).toBe(1);
    expect(midSnap.eternalBlockedDamage).toBeGreaterThanOrEqual(blockedBurst);

    // Step through R expiry and capture the end-of-R heal event +「长明绽放」bloom zone + rescue summary
    let rEndHealEvent: { amount: number } | undefined;
    for (let i = 0; i < LANTERNKEEPER_R_DURATION_TICKS[1]! + 10; i += 1) {
      const evs = world.step();
      const found = evs.find(
        (ev): ev is Extract<(typeof evs)[number], { type: 'heal' }> =>
          ev.type === 'heal' && ev.sourceId === lanternId && ev.targetId === allyHeroId,
      );
      if (found) {
        rEndHealEvent = found;
        break;
      }
    }

    expect(rEndHealEvent).toBeDefined();
    expect(rEndHealEvent!.amount).toBeCloseTo(expectedEndHeal, 1);

    const finalView = world.getWorldView();
    expect(finalView.zones.some((z) => z.label === '长明绽放')).toBe(true);
    const postSnap = heroSystem.getLanternkeeperSnapshot(lanternId, finalView.tick);
    expect(postSnap.lastRLethalSaveCount).toBe(1);
    expect(postSnap.lastRTotalBlocked).toBeGreaterThanOrEqual(blockedBurst);
    expect(postSnap.lastRTotalHeal).toBeGreaterThanOrEqual(Math.floor(expectedEndHeal));
    expect(postSnap.lastRSummaryFlashSeconds).toBeGreaterThan(3);
    const replayed = runReplay(
      world.getReplayLog(),
      finalView.tick,
      createSetupHooks(heroSystem, setupOpts),
    );
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(finalView),
    );
  });

  it('[R4-CROSS-1] skips Q slow and E interrupt root on zero-damage invulnerable enemy while still applying them to normal enemies', () => {
    const heroSystem = createHeroSystem();
    let tested = false;
    let normalSlowAfterQ = false;
    let invulnSlowAfterQ = true;
    let normalRootAfterE = false;
    let invulnRootAfterE = true;

    const world = new SimWorld({
      seed: 6661,
      mode: 'm0_single_lane',
      heroIds: ['lanternkeeper'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && !tested) {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            if (enemies.length >= 2) {
              while ((hero.level ?? 1) < 2) {
                heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
              }
              const normal = ctx.getUnit(enemies[0]!.id)!;
              const inv = ctx.getUnit(enemies[1]!.id)!;
              for (const u of enemies.slice(2)) {
                ctx.applyDamage({ sourceId: hero.id, targetId: u.id, amount: 99999, damageType: 'true' });
              }

              const baseX = hero.pos.x;
              const baseY = hero.pos.y - 160;
              normal.pos = { x: baseX - 24, y: baseY };
              normal.maxHp = 2000;
              normal.hp = 2000;
              normal.moveSpeed = 240; // >= 95px/s so Lanternkeeper E interrupts with root
              inv.pos = { x: baseX + 24, y: baseY };
              inv.maxHp = 2000;
              inv.hp = 2000;
              inv.moveSpeed = 240;
              ctx.applyStatus(inv.id, {
                kind: 'invulnerable',
                sourceId: inv.id,
                remainingTicks: 180,
                magnitude: 1,
              });

              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'Q', { x: baseX, y: baseY });
              normalSlowAfterQ = normal.statuses.some((s) => s.kind === 'slow' && s.remainingTicks > 0);
              invulnSlowAfterQ = inv.statuses.some((s) => s.kind === 'slow' && s.remainingTicks > 0);

              hero.mana = hero.maxMana;
              heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'E', { x: baseX, y: baseY });
              normalRootAfterE = normal.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);
              invulnRootAfterE = inv.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);
              tested = true;
            }
          }
          return heroSystem.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !tested; i += 1) {
      world.step();
    }

    expect(tested).toBe(true);
    expect(normalSlowAfterQ).toBe(true);
    expect(invulnSlowAfterQ).toBe(false);
    expect(normalRootAfterE).toBe(true);
    expect(invulnRootAfterE).toBe(false);
  });

  it('[Audit-1] blocks expiry-tick burn DoT before R end-heal so a 10 HP ally survives and gets full heal with zero extra combat invuln ticks', () => {
    const heroSystem = createHeroSystem();
    const invulnTicks = LANTERNKEEPER_R_DURATION_TICKS[0]!; // 120 ticks at Lv6
    let rCastTick = -1;
    let allyId = -1;
    let enemyId = -1;
    let burnApplied = false;
    let checkedAtExpiry = false;
    let aliveAfterExpiryStep3 = false;
    let hpAfterExpiryHeal = 0;
    let hasInvulnAfterExpiryStep3 = true;
    let postExpiryDamageDealt = 0;
    let expectedMinEndHeal = 0;

    const world = new SimWorld({
      seed: 9101,
      mode: 'standard_three_lane',
      heroIds: ['lanternkeeper', 'windplume', 'ironwall'],
      hooks: {
        ...heroSystem.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && ctx.world.phase === 'wave') {
            if (rCastTick < 0) {
              const enemies = ctx.world.units.filter(
                (u) => u.alive && u.team === 'enemy' && u.kind === 'minion',
              );
              const ally = ctx.world.units.find(
                (u) => u.alive && u.kind === 'hero' && u.heroId === 'windplume',
              );
              if (enemies.length > 0 && ally) {
                while ((hero.level ?? 1) < 6) {
                  heroSystem.grantXp(hero, getXpToNextLevel(hero.level ?? 1), ctx);
                }
                // Keep a single far-away enemy as burn source so stray attacks cannot interfere
                const sourceEnemy = ctx.getUnit(enemies[0]!.id)!;
                sourceEnemy.pos = { x: 80, y: 80 };
                for (const extra of enemies.slice(1)) {
                  ctx.applyDamage({
                    sourceId: hero.id,
                    targetId: extra.id,
                    amount: 99999,
                    damageType: 'true',
                  });
                }
                enemyId = sourceEnemy.id;
                allyId = ally.id;
                const liveAlly = ctx.getUnit(allyId)!;
                liveAlly.hp = 10;
                liveAlly.hpRegen = 0;
                liveAlly.pos = { x: 600, y: 1200 };
                hero.pos = { x: 640, y: 1200 };
                hero.mana = hero.maxMana;
                rCastTick = ctx.world.tick;
                const rDef = getHeroDefinition('lanternkeeper').skills.R;
                const baseHeal =
                  (rDef.baseValues[0] ?? 120) + (rDef.apRatio ?? 0.55) * hero.abilityPower;
                // 3 ticks of 45 DPS burn (t+60, t+90, t+120) at 22.5 raw magic each
                expectedMinEndHeal = baseHeal + 20 * LANTERNKEEPER_R_BLOCKED_HEAL_RATIO;
                heroSystem.hooks.onHeroSkillCast?.(ctx, hero, 'R');
              }
            } else {
              const liveAlly = ctx.getUnit(allyId);
              if (
                liveAlly &&
                liveAlly.alive &&
                ctx.world.tick === rCastTick + invulnTicks - 1
              ) {
                // Pin ally at 10 HP right before the R expiry tick so any Step 1 burn leak is guaranteed lethal
                liveAlly.hp = 10;
              }
              if (!burnApplied && ctx.world.tick === rCastTick + 30 && liveAlly && liveAlly.alive) {
                // 30-tick burn intervals fire at rCastTick+60, +90, and +120 (exact R expiry tick!)
                ctx.applyStatus(allyId, {
                  kind: 'burn',
                  sourceId: enemyId,
                  remainingTicks: 100,
                  magnitude: 45,
                });
                burnApplied = true;
              }
            }
          }

          const cmds = heroSystem.hooks.onHeroTick?.(ctx, hero);

          if (
            hero.isPlayer &&
            rCastTick >= 0 &&
            !checkedAtExpiry &&
            ctx.world.tick === rCastTick + invulnTicks
          ) {
            const liveAlly = ctx.getUnit(allyId);
            aliveAfterExpiryStep3 = Boolean(liveAlly && liveAlly.alive);
            hpAfterExpiryHeal = liveAlly?.hp ?? 0;
            hasInvulnAfterExpiryStep3 = Boolean(
              liveAlly?.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0),
            );
            if (liveAlly && liveAlly.alive) {
              // Immediately after Step 3 expiry, combat damage on the same tick must land normally
              postExpiryDamageDealt = ctx.applyDamage({
                sourceId: enemyId,
                targetId: allyId,
                amount: 30,
                damageType: 'true',
                sourceKind: 'basic_attack',
              });
            }
            checkedAtExpiry = true;
          }

          return cmds;
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 8 * SIM_TICK_RATE && !checkedAtExpiry; i += 1) {
      world.step();
    }

    expect(burnApplied).toBe(true);
    expect(checkedAtExpiry).toBe(true);
    expect(aliveAfterExpiryStep3).toBe(true);
    expect(hpAfterExpiryHeal).toBeGreaterThanOrEqual(10 + expectedMinEndHeal);
    expect(hasInvulnAfterExpiryStep3).toBe(false);
    expect(postExpiryDamageDealt).toBeCloseTo(30, 3);
  });

  it('[Audit-5] propagates distinct hero collision radius through contractsAdapter and syncHeroUnitStats in SimWorld', () => {
    for (const heroDef of HERO_LIST) {
      const contractDef = toContractHeroDefinition(heroDef);
      expect(contractDef.baseStats.radius).toBe(heroDef.baseStats.radius);
    }

    const trios: Array<[typeof HERO_LIST[number]['id'], typeof HERO_LIST[number]['id'], typeof HERO_LIST[number]['id']]> = [
      ['ironwall', 'tidebreaker', 'nightswallow'],
      ['starspark', 'windplume', 'lanternkeeper'],
    ];
    for (const trio of trios) {
      const sys = createHeroSystem();
      const world = new SimWorld({
        seed: 9105,
        mode: 'standard_three_lane',
        heroIds: trio,
        hooks: sys.hooks,
      });
      world.step();
      const view = world.getWorldView();
      for (const hid of trio) {
        const unit = view.units.find((u) => u.kind === 'hero' && u.heroId === hid);
        expect(unit).toBeDefined();
        expect(unit!.radius).toBe(getHeroDefinition(hid).baseStats.radius);
      }
    }
  });

  it('Audit R2-P1-1: Lanternkeeper passive light-mote (sourceKind=skill) triggers void_prism MR shred while +8% mark amp remains guarded from item passives', () => {
    const sys = createHeroSystem();
    let tested = false;
    let mrShredAfterLkBasic: { magnitude: number; remainingTicks: number; sourceId: number } | undefined;
    let damageEventsOnFirstHit: Array<{ damageType: string; amount: number }> = [];
    let allyMrShredAfterMarkedBasic: { magnitude: number; remainingTicks: number } | undefined;

    const world = new SimWorld({
      seed: 20261271,
      mode: 'standard_three_lane',
      heroIds: ['lanternkeeper', 'ironwall', 'windplume'],
      hooks: {
        ...sys.hooks,
        onHeroTick(ctx, hero) {
          if (!tested && hero.isPlayer && hero.heroId === 'lanternkeeper' && ctx.world.phase === 'wave') {
            const enemies = ctx.world.units.filter((u) => u.alive && u.team === 'enemy' && u.kind === 'minion');
            const allySnap = ctx.world.units.find((u) => u.alive && u.heroId === 'ironwall');
            if (enemies.length >= 2 && allySnap) {
              const e1 = ctx.getUnit(enemies[0]!.id);
              const e2 = ctx.getUnit(enemies[1]!.id);
              const ally = ctx.getUnit(allySnap.id);
              if (e1 && e2 && ally) {
                tested = true;
                hero.level = 12;
                hero.items = ['void_prism'];
                syncHeroUnitStats(hero);
                hero.mana = hero.maxMana;
                hero.skillCooldownTicks = { Q: 0, W: 0, E: 0, R: 0 };
                // Shield self with W to arm「守望余辉」enhanced light-mote attack
                sys.hooks.onHeroSkillCast?.(ctx, hero, 'W', hero.pos, hero.id);
                e1.statuses = [];
                e1.magicResist = 60;
                e1.maxHp = 2000;
                e1.hp = 2000;

                // 1) Lanternkeeper basic attack -> triggers light-mote (sourceKind='skill') -> MUST trigger void_prism 15% (9) MR shred, WITHOUT self-triggering +8% true mark amp on first hit!
                const hpBefore = e1.hp;
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: e1.id,
                  amount: 40,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                const mrShred = e1.statuses.find((s) => s.kind === 'mr_shred' && s.sourceId === hero.id);
                mrShredAfterLkBasic = mrShred
                  ? { magnitude: mrShred.magnitude, remainingTicks: mrShred.remainingTicks, sourceId: mrShred.sourceId }
                  : undefined;
                damageEventsOnFirstHit = [{ damageType: 'total', amount: hpBefore - e1.hp }];

                // 2) Ally wearing void_prism basic-attacks a pre-marked enemy -> +8% mark amp (sourceKind='other') MUST NOT trigger void_prism!
                ally.items = ['void_prism'];
                syncHeroUnitStats(ally);
                e2.statuses = [
                  { id: 'lk_mark', kind: 'mark', sourceId: hero.id, remainingTicks: 240, magnitude: 1 },
                ];
                e2.magicResist = 60;
                e2.maxHp = 2000;
                e2.hp = 2000;
                ctx.applyDamage({
                  sourceId: ally.id,
                  targetId: e2.id,
                  amount: 50,
                  damageType: 'physical',
                  sourceKind: 'basic_attack',
                });
                const allyShred = e2.statuses.find((s) => s.kind === 'mr_shred');
                allyMrShredAfterMarkedBasic = allyShred
                  ? { magnitude: allyShred.magnitude, remainingTicks: allyShred.remainingTicks }
                  : undefined;
              }
            }
          }
          return sys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 6 * SIM_TICK_RATE && !tested; i += 1) {
      world.step();
    }

    expect(tested).toBe(true);
    expect(damageEventsOnFirstHit[0]!.amount).toBeGreaterThan(40);
    expect(mrShredAfterLkBasic).toBeDefined();
    expect(mrShredAfterLkBasic!.magnitude).toBeCloseTo(9, 4);
    expect(mrShredAfterLkBasic!.remainingTicks).toBe(180);
    expect(allyMrShredAfterMarkedBasic).toBeUndefined();
  });
});
