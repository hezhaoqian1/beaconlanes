import { describe, expect, it } from 'vitest';
import { createHeroSystem } from '../heroes/hooks.ts';
import {
  ACTIVE_MUTATORS,
  ALL_MUTATORS,
  DEFAULT_MUTATOR,
  getDailyMutatorForDate,
  getMutatorConfig,
  loadSavedMutator,
  parseMutator,
  saveMutator,
} from './mutator.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

describe('Optional Battlefield Mutators (mutator.ts & SimWorld integration)', () => {
  it('parses, persists safely, and deterministically rotates daily mutators across all 4 active twists', () => {
    expect(ALL_MUTATORS).toHaveLength(5);
    expect(ACTIVE_MUTATORS).toHaveLength(4);
    expect(parseMutator('swift_bounty')).toBe('swift_bounty');
    expect(parseMutator('STANDARD')).toBe('none');
    expect(parseMutator('unknown_xyz')).toBe('none');

    // Every mutator has a concise Chinese 1-sentence description for the pre-match screen
    for (const id of ALL_MUTATORS) {
      const cfg = getMutatorConfig(id);
      expect(cfg.label.length).toBeGreaterThanOrEqual(2);
      expect(cfg.description.length).toBeGreaterThanOrEqual(14);
      if (id !== 'none') {
        expect(cfg.badgeLabel.length).toBeGreaterThan(0);
      }
    }

    // Daily rotation is deterministic and covers all 4 active mutators across a month
    const seenDaily = new Set<string>();
    for (let day = 1; day <= 28; day++) {
      const key = `2026-12-${String(day).padStart(2, '0')}`;
      const picked = getDailyMutatorForDate(key);
      expect(picked).toBe(getDailyMutatorForDate(key));
      expect(ACTIVE_MUTATORS).toContain(picked);
      seenDaily.add(picked);
    }
    expect(seenDaily.size).toBe(ACTIVE_MUTATORS.length);

    // Safe storage round-trip & quota-error resilience
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    expect(loadSavedMutator(storage)).toBe(DEFAULT_MUTATOR);
    saveMutator('fragile_fortress', storage);
    expect(loadSavedMutator(storage)).toBe('fragile_fortress');
    expect(
      loadSavedMutator({
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe(DEFAULT_MUTATOR);
  });

  it('keeps default mutator=none 100% bit-identical to omitted mutator and omits mutator from ReplayLog', () => {
    const heroA = createHeroSystem();
    const heroB = createHeroSystem();
    const wDefault = new SimWorld({
      seed: 20261220,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroA.hooks,
    });
    const wExplicitNone = new SimWorld({
      seed: 20261220,
      mode: 'standard_three_lane',
      mutator: 'none',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: heroB.hooks,
    });

    wDefault.enqueueCommand({ type: 'start_wave_early' });
    wExplicitNone.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 240; t++) {
      wDefault.step();
      wExplicitNone.step();
    }

    expect(computeWorldDigest(wDefault.getWorldView())).toBe(
      computeWorldDigest(wExplicitNone.getWorldView()),
    );
    expect(wExplicitNone.getReplayLog().mutator).toBeUndefined();
    expect(wExplicitNone.getTowerRepairCost()).toBe(60);
    expect(wExplicitNone.getTowerRepairHeal()).toBe(350);
  });

  it('applies each active mutator cleanly in SimWorld and reproduces bit-identical replays', () => {
    // 1. fragile_fortress: -10% tower maxHp, +180 starting gold, 35g repair healing +30% (455)
    const baseWorld = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const fragileWorld = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      mutator: 'fragile_fortress',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    expect(fragileWorld.getWorldView().economy.gold).toBe(
      baseWorld.getWorldView().economy.gold + 180,
    );
    expect(fragileWorld.getTowerRepairCost()).toBe(35);
    expect(fragileWorld.getTowerRepairHeal()).toBe(455);
    const baseOuter = baseWorld
      .getWorldView()
      .units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    const fragileOuter = fragileWorld
      .getWorldView()
      .units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    expect(fragileOuter.maxHp).toBe(Math.round(baseOuter.maxHp * 0.9));

    // 2. sky_siege: calibrated (+15% air/siege HP, +10% AD; ally towers +5% AS & +35% vs air/siege)
    const skyCfg = getMutatorConfig('sky_siege');
    expect(skyCfg.airSiegeHpMult).toBe(1.15);
    expect(skyCfg.airSiegeDamageMult).toBe(1.1);
    expect(skyCfg.towerAttackSpeedMult).toBe(1.05);
    expect(skyCfg.towerAntiAirSiegeDamageMult).toBe(1.35);
    const skyWorld = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      mutator: 'sky_siege',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const skyOuter = skyWorld
      .getWorldView()
      .units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    expect(skyOuter.attackSpeed).toBeGreaterThan(baseOuter.attackSpeed);

    // 2b. M0 single-lane strictly ignores mutator overrides and stays locked to 'none'
    const m0World = new SimWorld({
      seed: 20261221,
      mode: 'm0_single_lane',
      mutator: 'blood_moon',
    });
    expect(m0World.getMutator()).toBe('none');
    expect(m0World.getReplayLog().mutator).toBeUndefined();

    // 2c. blood_moon amplifies ally (+10%) & enemy (+14%) combat damage cleanly
    const bloodCfg = getMutatorConfig('blood_moon');
    expect(bloodCfg.allyDamageMult).toBe(1.1);
    expect(bloodCfg.enemyDamageMult).toBe(1.14);
    const bloodWorld = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      mutator: 'blood_moon',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    expect(bloodWorld.getMutator()).toBe('blood_moon');
    const bloodHero = bloodWorld
      .getWorldView()
      .units.find((u) => u.id === bloodWorld.getWorldView().playerHeroId)!;
    const baseHero = baseWorld
      .getWorldView()
      .units.find((u) => u.id === baseWorld.getWorldView().playerHeroId)!;
    const bloodCtx = (bloodWorld as unknown as {
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'true';
        sourceKind: 'skill';
      }) => number;
    }).applyDamage;
    const baseCtx = (baseWorld as unknown as {
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'true';
        sourceKind: 'skill';
      }) => number;
    }).applyDamage;
    const bloodAllyDealt = bloodCtx.call(bloodWorld, {
      sourceId: bloodHero.id,
      targetId: bloodHero.id,
      amount: 100,
      damageType: 'true',
      sourceKind: 'skill',
    });
    const baseAllyDealt = baseCtx.call(baseWorld, {
      sourceId: baseHero.id,
      targetId: baseHero.id,
      amount: 100,
      damageType: 'true',
      sourceKind: 'skill',
    });
    expect(bloodAllyDealt).toBeCloseTo(baseAllyDealt * 1.1, 3);

    // 3. swift_bounty: enemy minions spawn with +6% moveSpeed and +100 starting gold
    const swiftCfg = getMutatorConfig('swift_bounty');
    expect(swiftCfg.enemyMoveSpeedMult).toBe(1.06);
    const swiftWorld = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      mutator: 'swift_bounty',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    expect(swiftWorld.getWorldView().economy.gold).toBe(
      baseWorld.getWorldView().economy.gold + 100,
    );
    baseWorld.enqueueCommand({ type: 'start_wave_early' });
    swiftWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 20; t++) {
      baseWorld.step();
      swiftWorld.step();
    }
    const baseMelee = baseWorld
      .getWorldView()
      .units.find((u) => u.team === 'enemy' && u.minionArchetype === 'melee')!;
    const swiftMelee = swiftWorld
      .getWorldView()
      .units.find((u) => u.team === 'enemy' && u.minionArchetype === 'melee')!;
    expect(swiftMelee.moveSpeed).toBe(Math.round(baseMelee.moveSpeed * 1.06));

    // 4. Deterministic replay bit-identity across all 4 active mutators
    for (const mutator of ACTIVE_MUTATORS) {
      const hs1 = createHeroSystem();
      const live = new SimWorld({
        seed: 20261222,
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        mutator,
        heroIds: ['windplume', 'ironwall', 'starspark'],
        hooks: hs1.hooks,
      });
      live.enqueueCommand({ type: 'start_wave_early' });
      for (let t = 0; t < 300; t++) {
        live.step();
      }
      const log = live.getReplayLog();
      expect(log.mutator).toBe(mutator);
      const hs2 = createHeroSystem();
      const replayed = runReplay(log, 300, hs2.hooks);
      expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
        computeWorldDigest(live.getWorldView()),
      );
    }
  });

  it('scales tower upgrade maxHp & heal gain by towerMaxHpMult under fragile_fortress across Lv.1→Lv.2→Lv.3', () => {
    const baseWorld = new SimWorld({
      seed: 20261225,
      mode: 'standard_three_lane',
      mutator: 'none',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const fragileWorld = new SimWorld({
      seed: 20261225,
      mode: 'standard_three_lane',
      mutator: 'fragile_fortress',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });

    const baseInternal = baseWorld as unknown as {
      economy: { gold: number };
      units: Array<{ id: number; kind: string; lane: string | null; towerTier?: string; hp: number; maxHp: number; towerLevel?: number }>;
    };
    const fragileInternal = fragileWorld as unknown as {
      economy: { gold: number };
      units: Array<{ id: number; kind: string; lane: string | null; towerTier?: string; hp: number; maxHp: number; towerLevel?: number }>;
    };
    baseInternal.economy.gold = 2000;
    fragileInternal.economy.gold = 2000;

    const baseMid = baseInternal.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const fragileMid = fragileInternal.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const fragileLeft = fragileInternal.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
    )!;

    // Damage left tower before upgrading so we also verify the hp heal gain is scaled (+270, not +300)
    fragileLeft.hp = 500;
    const baseLv1Max = baseMid.maxHp;
    const fragileLv1Max = fragileMid.maxHp;
    const fragileLeftLv1Max = fragileLeft.maxHp;
    expect(fragileLv1Max).toBe(Math.round(baseLv1Max * 0.9));

    // Upgrade Lv.1 -> Lv.2
    baseWorld.enqueueCommand({ type: 'upgrade_tower', towerId: baseMid.id });
    fragileWorld.enqueueCommand({ type: 'upgrade_tower', towerId: fragileMid.id });
    fragileWorld.enqueueCommand({ type: 'upgrade_tower', towerId: fragileLeft.id });
    baseWorld.step();
    fragileWorld.step();

    expect(baseMid.towerLevel).toBe(2);
    expect(baseMid.maxHp).toBe(baseLv1Max + 300);
    expect(fragileMid.towerLevel).toBe(2);
    expect(fragileMid.maxHp).toBe(fragileLv1Max + 270);
    expect(fragileMid.hp).toBe(fragileMid.maxHp);
    expect(fragileMid.maxHp).toBe(Math.round(baseMid.maxHp * 0.9));
    expect(fragileLeft.maxHp).toBe(fragileLeftLv1Max + 270);
    expect(fragileLeft.hp).toBe(500 + 270);

    // Upgrade Lv.2 -> Lv.3
    baseWorld.enqueueCommand({ type: 'upgrade_tower', towerId: baseMid.id });
    fragileWorld.enqueueCommand({ type: 'upgrade_tower', towerId: fragileMid.id });
    baseWorld.step();
    fragileWorld.step();

    expect(baseMid.towerLevel).toBe(3);
    expect(baseMid.maxHp).toBe(baseLv1Max + 600);
    expect(fragileMid.towerLevel).toBe(3);
    expect(fragileMid.maxHp).toBe(fragileLv1Max + 540);
    expect(fragileMid.maxHp).toBe(Math.round(baseMid.maxHp * 0.9));
  });
});
