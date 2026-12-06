import { describe, expect, it } from 'vitest';
import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type HeroModuleHooks,
  type ItemDefinition,
  type SimEvent,
  type UnitState,
} from '../contracts.ts';
import {
  ALL_DOCTRINE_IDS,
  DOCTRINE_CONFIGS,
  DOCTRINE_PARAMS,
  getDoctrineConfig,
  isBattlefieldDoctrineId,
  rollDoctrineOffer,
} from './doctrine.ts';
import {
  calculateMitigatedDamage,
  getEffectiveAttackSpeed,
  hasActiveStatus,
  MAX_MOVE_SPEED_MULT,
} from './combat.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

/**
 * Helper: cleanly fast-forwards a SimWorld to W6 prep (or W11 prep) by killing
 * spawned enemies each wave so we exercise real wave-transition code paths!
 */
function advanceToPrepWave(world: SimWorld, targetWave: number): SimEvent[] {
  const events: SimEvent[] = [];
  for (let guard = 0; guard < 12000; guard++) {
    const view = world.getReadOnlyWorldView();
    if (view.phase === 'prep' && view.wave === targetWave) {
      return events;
    }
    if (view.phase === 'prep') {
      world.enqueueCommand({ type: 'start_wave_early' });
    } else if (view.phase === 'wave') {
      const mutableUnits = (world as unknown as { units: UnitState[] }).units;
      for (let i = 0; i < mutableUnits.length; i++) {
        const u = mutableUnits[i];
        if (u.alive && u.team === 'enemy') {
          u.hp = 0;
          u.alive = false;
        }
      }
    } else {
      break;
    }
    events.push(...world.step());
  }
  throw new Error(`Failed to reach prep wave ${targetWave}`);
}

/** Test-only helper to force a specific pending offer & select it via real SimCommand. */
function forceSelectDoctrine(world: SimWorld, doctrineId: BattlefieldDoctrineId, wave = 6): SimEvent[] {
  const internal = world as unknown as {
    pendingDoctrineOffer: { wave: number; options: BattlefieldDoctrineId[] } | null;
  };
  internal.pendingDoctrineOffer = { wave, options: [doctrineId] };
  world.enqueueCommand({ type: 'select_doctrine', doctrineId });
  return world.step();
}

describe('Battlefield Doctrines (Option A mid-game playstyle choices)', () => {
  it('rolls 3 distinct archetypes deterministically for W6 & W11, excludes prior pick, and stays absent on M0', () => {
    expect(ALL_DOCTRINE_IDS).toHaveLength(9);
    for (const id of ALL_DOCTRINE_IDS) {
      expect(isBattlefieldDoctrineId(id)).toBe(true);
      const cfg = getDoctrineConfig(id);
      expect(cfg.label.length).toBeGreaterThan(0);
      expect(cfg.summary.length).toBeGreaterThan(0);
      expect(cfg.detail.length).toBeGreaterThan(0);
    }
    expect(isBattlefieldDoctrineId('invalid_doctrine')).toBe(false);

    // Deterministic Daily / seed roll with 1-per-archetype guarantee
    const w6a = rollDoctrineOffer(20261202, 6, 'three_lane', []);
    const w6b = rollDoctrineOffer(20261202, 6, 'three_lane', []);
    expect(w6a).toEqual(w6b);
    expect(w6a).toHaveLength(3);
    expect(new Set(w6a.map((id) => DOCTRINE_CONFIGS[id].archetype))).toEqual(
      new Set(['fortress', 'hunter', 'skirmish']),
    );

    // W11 excludes already picked W6 doctrine while keeping 3 archetypes
    const pickedW6 = w6a[0];
    const w11 = rollDoctrineOffer(20261202, 11, 'three_lane', [pickedW6]);
    expect(w11).toHaveLength(3);
    expect(w11).not.toContain(pickedW6);
    expect(new Set(w11.map((id) => DOCTRINE_CONFIGS[id].archetype))).toEqual(
      new Set(['fortress', 'hunter', 'skirmish']),
    );

    // Real SimWorld reaches W6 & W11 prep and populates pendingOffer without touching M0
    const world = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    expect(world.getWorldView().doctrines).toBeUndefined();

    advanceToPrepWave(world, 6);
    const w6View = world.getWorldView();
    expect(w6View.doctrines?.pendingOffer?.wave).toBe(6);
    expect(w6View.doctrines?.pendingOffer?.options).toEqual(w6a);
    expect(w6View.doctrines?.active).toEqual([]);

    // Invalid option is ignored cleanly
    const notInOffer = ALL_DOCTRINE_IDS.find((id) => !w6a.includes(id))!;
    world.enqueueCommand({ type: 'select_doctrine', doctrineId: notInOffer });
    world.step();
    expect(world.getDoctrineView().active).toEqual([]);

    // Valid pick activates doctrine and emits doctrine_selected
    world.enqueueCommand({ type: 'select_doctrine', doctrineId: w6a[1] });
    const pickEvents = world.step();
    expect(pickEvents).toContainEqual(
      expect.objectContaining({ type: 'doctrine_selected', wave: 6, doctrineId: w6a[1] }),
    );
    expect(world.getDoctrineView().active).toEqual([w6a[1]]);
    expect(world.getDoctrineView().pendingOffer).toBeNull();

    // W11 produces second offer excluding w6a[1]
    advanceToPrepWave(world, 11);
    const w11Offer = world.getDoctrineView().pendingOffer;
    expect(w11Offer?.wave).toBe(11);
    expect(w11Offer?.options).toHaveLength(3);
    expect(w11Offer?.options).not.toContain(w6a[1]);

    // M0 mode never offers doctrines
    const m0 = new SimWorld({ seed: 20261202, mode: 'm0_single_lane', heroIds: ['windplume'] });
    expect(m0.getWorldView().doctrines).toBeUndefined();
    expect(m0.getDoctrineView().pendingOffer).toBeNull();
  });

  it('rapid_turrets boosts tower attack speed and triggers 4th-shot splash damage', () => {
    const world = new SimWorld({
      seed: 7101,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'rapid_turrets');
    const internal = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      phase: string;
    };
    internal.phase = 'wave';

    const tower = internal.units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    // Move heroes away so only tower shoots
    for (const u of internal.units) {
      if (u.kind === 'hero') {
        u.pos = { x: 600, y: 1620 };
      }
    }

    const mkEnemy = (id: number, x: number, y: number): UnitState => ({
      id,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      pos: { x, y },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 14,
      hp: 5000,
      maxHp: 5000,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 1,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.1,
      attackRange: 10,
      moveSpeed: 0,
      attackCooldownTicks: 9999,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xff0000,
      name: 'Target',
      minionArchetype: 'melee',
    });
    const primary = mkEnemy(99001, tower.pos.x, tower.pos.y - 110);
    const neighbor = mkEnemy(99002, tower.pos.x + 40, tower.pos.y - 110);
    internal.units.push(primary, neighbor);
    internal.unitById.set(primary.id, primary);
    internal.unitById.set(neighbor.id, neighbor);

    const expectedCd = Math.max(
      1,
      Math.round(SIM_TICK_RATE / (tower.attackSpeed * DOCTRINE_PARAMS.rapidTurretsAsMult)),
    );
    world.step();
    expect(tower.attackCooldownTicks).toBe(expectedCd);

    // Run enough ticks for 4 tower shots to fire and impact
    let splashZoneSeen = false;
    for (let t = 0; t < expectedCd * 4 + 35; t++) {
      world.step();
      if (world.getReadOnlyWorldView().zones.some((z) => z.label === '连弩溅射')) {
        splashZoneSeen = true;
      }
    }
    expect(splashZoneSeen).toBe(true);
    expect(neighbor.hp).toBeLessThan(5000);
    expect(5000 - neighbor.hp).toBeCloseTo(
      tower.attackDamage * DOCTRINE_PARAMS.rapidTurretsSplashRatio,
      1,
    );
  });

  it('fortify_craft grants 200 shield on repair and refunds +75g on tower destruction', () => {
    const world = new SimWorld({
      seed: 7102,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'fortify_craft');
    const internal = world as unknown as {
      units: UnitState[];
      applyDamage: (req: { sourceId: number; targetId: number; amount: number; damageType: 'true' }) => number;
    };
    const tower = internal.units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    tower.hp = tower.maxHp - 400;
    world.enqueueCommand({ type: 'repair_tower', towerId: tower.id });
    world.step();
    expect(tower.shield).toBeCloseTo(DOCTRINE_PARAMS.fortifyRepairShield, 1);

    const goldBeforeFall = world.getReadOnlyWorldView().economy.gold;
    internal.applyDamage({
      sourceId: 99999,
      targetId: tower.id,
      amount: tower.maxHp + tower.shield + 100,
      damageType: 'true',
    });
    expect(tower.alive).toBe(false);
    expect(world.getReadOnlyWorldView().economy.gold).toBe(
      goldBeforeFall + DOCTRINE_PARAMS.fortifyTowerSalvageGold,
    );
  });

  it('beacon_resonance grants flat +10 armor/MR, mana regen, periodic 75 shield, and ZERO linear damage_reduction', () => {
    const world = new SimWorld({
      seed: 7103,
      mode: 'standard_three_lane',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
    });
    const internal = world as unknown as {
      units: UnitState[];
      applyDamage: (req: { sourceId: number; targetId: number; amount: number; damageType: 'physical' | 'magic' }) => number;
    };
    const hero = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    const tower = internal.units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    hero.pos = { x: tower.pos.x + 60, y: tower.pos.y };
    hero.mana = 50;
    hero.maxMana = 300;
    hero.manaRegen = 0;

    forceSelectDoctrine(world, 'beacon_resonance');
    // Immediately grants periodic 75 shield and ZERO damage_reduction status (Hero Group #1)
    expect(hero.shield).toBeCloseTo(DOCTRINE_PARAMS.resonanceShieldAmount, 1);
    expect(hasActiveStatus(hero, 'damage_reduction')).toBe(false);

    // Step 1 second -> gains +2.5 mana from resonance
    const manaBefore = hero.mana;
    for (let i = 0; i < SIM_TICK_RATE; i++) {
      world.step();
    }
    expect(hero.mana - manaBefore).toBeCloseTo(DOCTRINE_PARAMS.resonanceManaRegenPerSec, 1);

    // Verify flat +10 armor mitigation (not linear DR)
    const rawDmg = 200;
    const expectedMitigated = calculateMitigatedDamage(
      rawDmg,
      'physical',
      hero,
      0,
      0,
      false,
      DOCTRINE_PARAMS.resonanceBonusArmor,
    );
    const dealt = internal.applyDamage({
      sourceId: 99999,
      targetId: hero.id,
      amount: rawDmg,
      damageType: 'physical',
    });
    expect(dealt).toBeCloseTo(expectedMitigated, 2);
  });

  it('bounty_warrant boosts elite/boss kill gold +45% and raises wave interest cap from 25g to 50g', () => {
    const world = new SimWorld({
      seed: 7104,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'bounty_warrant');
    const internal = world as unknown as {
      economy: { gold: number };
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyDamage: (req: { sourceId: number; targetId: number; amount: number; damageType: 'true' }) => number;
    };
    const elite: UnitState = {
      id: 99010,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      pos: { x: 600, y: 600 },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 16,
      hp: 10,
      maxHp: 100,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 1,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.5,
      attackRange: 50,
      moveSpeed: 0,
      attackCooldownTicks: 99,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xffaa00,
      name: 'Elite',
      minionArchetype: 'melee',
      eliteAffix: 'fortified',
      bountyGold: 100,
    };
    internal.units.push(elite);
    internal.unitById.set(elite.id, elite);

    const goldBefore = internal.economy.gold;
    internal.applyDamage({ sourceId: 99999, targetId: elite.id, amount: 500, damageType: 'true' });
    expect(internal.economy.gold - goldBefore).toBe(
      Math.round(100 * DOCTRINE_PARAMS.bountyEliteBossMult),
    );

    // Bank 2000g -> wave clear grants 50g interest (capped at 50g instead of base 25g)
    internal.economy.gold = 2000;
    advanceToPrepWave(world, 2);
    expect(world.getReadOnlyWorldView().economy.lastWaveInterest).toBe(
      DOCTRINE_PARAMS.bountyMaxWaveInterest,
    );
  });

  it('grove_hunter amplifies damage vs beasts, extends beast buff +45%, and heals towers +150 on slay', () => {
    const world = new SimWorld({
      seed: 7105,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'grove_hunter');
    const internal = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyDamage: (req: { sourceId: number; targetId: number; amount: number; damageType: 'true' }) => number;
    };
    const hero = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    const tower = internal.units.find((u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer')!;
    tower.hp = tower.maxHp - 300;
    const beast: UnitState = {
      id: 99020,
      kind: 'beast',
      team: 'neutral',
      lane: null,
      pos: { x: hero.pos.x + 40, y: hero.pos.y },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 26,
      hp: 1000,
      maxHp: 1000,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 10,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.5,
      attackRange: 60,
      moveSpeed: 0,
      attackCooldownTicks: 99,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0x4ce8a9,
      name: 'Beast',
      bountyGold: 120,
    };
    internal.units.push(beast);
    internal.unitById.set(beast.id, beast);

    const dealt = internal.applyDamage({
      sourceId: hero.id,
      targetId: beast.id,
      amount: 100,
      damageType: 'true',
    });
    expect(dealt).toBeCloseTo(100 * DOCTRINE_PARAMS.groveBeastDamageMult, 1);

    // Boss target also receives +15% big-game hunter amplification
    const dummyBoss: UnitState = {
      ...beast,
      id: 99021,
      kind: 'boss',
      team: 'enemy',
      hp: 1000,
      maxHp: 1000,
    };
    internal.units.push(dummyBoss);
    internal.unitById.set(dummyBoss.id, dummyBoss);
    const bossDealt = internal.applyDamage({
      sourceId: hero.id,
      targetId: dummyBoss.id,
      amount: 100,
      damageType: 'true',
    });
    expect(bossDealt).toBeCloseTo(100 * DOCTRINE_PARAMS.groveBossDamageMult, 1);

    // Finish beast -> tower healed by +150 (under sentinel doctrine sourceId, NOT inflating hero healingDone)
    // and beast_slain duration extended +45%
    const towerHpBefore = tower.hp;
    const evs: SimEvent[] = [];
    internal.applyDamage({ sourceId: hero.id, targetId: beast.id, amount: 5000, damageType: 'true' });
    evs.push(...((world as unknown as { tickEvents: SimEvent[] }).tickEvents));
    expect(tower.hp).toBeCloseTo(towerHpBefore + DOCTRINE_PARAMS.groveBeastSlainTowerHeal, 1);
    const killerSummary = world.getMatchSummary().heroes.find((h) => h.entityId === hero.id);
    expect(killerSummary?.healingDone).toBe(0);
    const beastEvent = evs.find((e) => e.type === 'beast_slain');
    expect(beastEvent && beastEvent.type === 'beast_slain' ? beastEvent.buffDurationTicks : 0).toBe(
      Math.round(60 * SIM_TICK_RATE * DOCTRINE_PARAMS.groveBeastBuffDurationMult),
    );
  });

  it('quartermaster_rebate refunds +85g on completed item only and shields all ally heroes on wave start', () => {
    const items: Record<string, ItemDefinition> = {
      basic_blade: { id: 'basic_blade', name: '短刃', category: 'attack', tier: 'basic', cost: 200, stats: {} },
      epic_edge: { id: 'epic_edge', name: '星陨刃', category: 'attack', tier: 'completed', cost: 400, stats: {} },
    };
    const hooks: HeroModuleHooks = {
      getItemDefinition: (id) => items[id],
      onBuyItem: (ctx, _hero, itemId) => {
        const def = items[itemId];
        if (!def || ctx.world.economy.gold < def.cost) return false;
        ctx.addGold(-def.cost, 'buy_item');
        return true;
      },
    };
    const world = new SimWorld({
      seed: 7106,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks,
    });
    forceSelectDoctrine(world, 'quartermaster_rebate');
    const heroId = world.getReadOnlyWorldView().playerHeroId;
    (world as unknown as { economy: { gold: number } }).economy.gold = 1000;

    // Basic item -> NO rebate
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'basic_blade' });
    world.step();
    expect(world.getReadOnlyWorldView().economy.gold).toBe(800);

    // Completed item -> +85g rebate without altering shop price
    world.enqueueCommand({ type: 'buy_item', heroId, itemId: 'epic_edge' });
    world.step();
    expect(world.getReadOnlyWorldView().economy.gold).toBe(
      800 - 400 + DOCTRINE_PARAMS.quartermasterRebateGold,
    );

    // Starting wave grants 16% maxHp shield to all living ally heroes
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const allyHeroes = world
      .getReadOnlyWorldView()
      .units.filter((u) => u.kind === 'hero' && u.team === 'ally');
    expect(allyHeroes).toHaveLength(3);
    for (const h of allyHeroes) {
      expect(h.shield).toBeCloseTo(
        Math.round(h.maxHp * DOCTRINE_PARAMS.quartermasterWaveShieldRatio),
        1,
      );
    }
  });

  it('companion_protocol boosts companion MS/AS (+12%, clamped to global caps) and flat +10 armor/MR with ZERO CDR', () => {
    const world = new SimWorld({
      seed: 7107,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'companion_protocol');
    const internal = world as unknown as {
      units: UnitState[];
      applyStatus: (
        id: number,
        st: { kind: 'haste'; sourceId: number; magnitude: number; remainingTicks: number },
      ) => void;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'physical' | 'magic';
      }) => number;
    };
    const player = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    const companion = internal.units.find((u) => u.kind === 'hero' && !u.isPlayer)!;
    const baseSpeed = companion.moveSpeed;
    const baseCdr = companion.cooldownReduction ?? 0;

    // Companion moves under default AI toward post -> verify boosted movement speed is 1.12x baseSpeed
    companion.pos = { x: 420, y: 1120 };
    world.step();
    expect(Math.hypot(companion.vel.x, companion.vel.y)).toBeCloseTo(
      baseSpeed * DOCTRINE_PARAMS.companionMoveSpeedMult,
      1,
    );
    expect(companion.cooldownReduction ?? 0).toBe(baseCdr);

    // Even under maximum haste (+150%), companion effective move speed respects MAX_MOVE_SPEED_MULT (2.5x)
    internal.applyStatus(companion.id, {
      kind: 'haste',
      sourceId: companion.id,
      magnitude: 2.0,
      remainingTicks: 120,
    });
    companion.pos = { x: 420, y: 1120 };
    world.step();
    expect(Math.hypot(companion.vel.x, companion.vel.y)).toBeLessThanOrEqual(
      baseSpeed * MAX_MOVE_SPEED_MULT + 1e-6,
    );

    // Companion (NOT player) receives flat +10 armor & +10 MR mitigation
    const compRaw = 200;
    const expectedCompPhys = calculateMitigatedDamage(
      compRaw,
      'physical',
      companion,
      0,
      0,
      false,
      DOCTRINE_PARAMS.companionBonusArmor,
    );
    expect(
      internal.applyDamage({
        sourceId: 99999,
        targetId: companion.id,
        amount: compRaw,
        damageType: 'physical',
      }),
    ).toBeCloseTo(expectedCompPhys, 2);

    const expectedPlayerPhys = calculateMitigatedDamage(compRaw, 'physical', player);
    expect(
      internal.applyDamage({
        sourceId: 99999,
        targetId: player.id,
        amount: compRaw,
        damageType: 'physical',
      }),
    ).toBeCloseTo(expectedPlayerPhys, 2);

    // Even with extreme attack speed (2.9), companion basic attack cooldown respects 3.0 cap
    companion.attackSpeed = 2.9;
    companion.attackCooldownTicks = 0;
    const dummyEnemy: UnitState = {
      id: 99030,
      kind: 'minion',
      team: 'enemy',
      lane: 'left',
      pos: { x: companion.pos.x + 30, y: companion.pos.y },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 14,
      hp: 5000,
      maxHp: 5000,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 1,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.1,
      attackRange: 10,
      moveSpeed: 0,
      attackCooldownTicks: 9999,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xff0000,
      name: 'Dummy',
    };
    internal.units.push(dummyEnemy);
    (world as unknown as { unitById: Map<number, UnitState> }).unitById.set(dummyEnemy.id, dummyEnemy);
    world.step();
    // 60 / 3.0 = 20 ticks minimum (never faster than 3.0 AS cap)
    expect(companion.attackCooldownTicks).toBeGreaterThanOrEqual(Math.round(SIM_TICK_RATE / 3.0));
  });

  it('ult_aftershock grants teamwide +18% AS (3.0 cap) and +30% shield shred without HP overflow', () => {
    const world = new SimWorld({
      seed: 7108,
      mode: 'standard_three_lane',
      heroIds: ['temp_vanguard', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'ult_aftershock');
    const internal = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyStatus: (id: number, st: { kind: 'shield'; sourceId: number; magnitude: number; remainingTicks: number }) => void;
      applyDamage: (req: { sourceId: number; targetId: number; amount: number; damageType: 'true' }) => number;
    };
    const player = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.level = 6;
    player.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
    player.mana = 200;
    const highAsAlly = internal.units.find((u) => u.kind === 'hero' && !u.isPlayer)!;
    highAsAlly.attackSpeed = 2.85;

    world.enqueueCommand({
      type: 'cast_skill',
      heroId: player.id,
      slot: 'R',
      targetPos: { x: player.pos.x, y: player.pos.y - 120 },
    });
    world.step();

    // Global 3.0 cap strictly respected (Hero Group #4)
    expect(getEffectiveAttackSpeed(highAsAlly)).toBeLessThanOrEqual(3.0);
    expect(hasActiveStatus(player, 'attack_speed_buff')).toBe(true);

    // Shielded enemy: 100 mitigated damage removes 130 shield (1.3x), and excess hits HP at 1.0x
    const shieldedBoss: UnitState = {
      id: 99040,
      kind: 'boss',
      team: 'enemy',
      lane: 'mid',
      pos: { x: player.pos.x, y: player.pos.y - 100 },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 28,
      hp: 1000,
      maxHp: 1000,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 1,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.1,
      attackRange: 10,
      moveSpeed: 0,
      attackCooldownTicks: 9999,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xff0000,
      name: 'ShieldBoss',
    };
    internal.units.push(shieldedBoss);
    internal.unitById.set(shieldedBoss.id, shieldedBoss);
    internal.applyStatus(shieldedBoss.id, {
      kind: 'shield',
      sourceId: shieldedBoss.id,
      magnitude: 130,
      remainingTicks: 300,
    });

    // Deal 150 true damage: 100 breaks all 130 shield (100 * 1.3), remaining 50 hits HP -> HP = 950 (zero HP inflation!)
    internal.applyDamage({
      sourceId: player.id,
      targetId: shieldedBoss.id,
      amount: 150,
      damageType: 'true',
    });
    expect(shieldedBoss.shield).toBe(0);
    expect(shieldedBoss.hp).toBeCloseTo(950, 1);

    // IEEE-754 floating-point boundary check: 7 * 1.3 = 9.1, 9.1 / 1.3 = 6.999999999999999 must NOT leak HP through full shield
    shieldedBoss.hp = 1000;
    internal.applyStatus(shieldedBoss.id, {
      kind: 'shield',
      sourceId: shieldedBoss.id,
      magnitude: 500,
      remainingTicks: 300,
    });
    internal.applyDamage({
      sourceId: player.id,
      targetId: shieldedBoss.id,
      amount: 7,
      damageType: 'true',
    });
    expect(shieldedBoss.hp).toBe(1000);
    expect(shieldedBoss.shield).toBeCloseTo(500 - 7 * DOCTRINE_PARAMS.ultAftershockShieldDamageMult, 6);
  });

  it('ult_aftershock restores remaining attack_speed_buff onto heroes respawning mid-window and omits it after expiry', () => {
    const world = new SimWorld({
      seed: 7119,
      mode: 'standard_three_lane',
      heroIds: ['temp_vanguard', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'ult_aftershock');
    const internal = world as unknown as { units: UnitState[] };
    const player = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    const companion = internal.units.find((u) => u.kind === 'hero' && !u.isPlayer)!;
    player.level = 6;
    player.skillRanks = { Q: 2, W: 2, E: 1, R: 1 };
    player.mana = 200;

    // Companion is dead when player casts R to activate ult_aftershock
    companion.alive = false;
    companion.hp = 0;
    companion.statuses = [];
    companion.respawnTicks = 25;

    world.enqueueCommand({
      type: 'cast_skill',
      heroId: player.id,
      slot: 'R',
      targetPos: { x: player.pos.x, y: player.pos.y - 120 },
    });
    for (let t = 0; t < 25; t++) {
      world.step();
    }

    expect(companion.alive).toBe(true);
    const playerAftershock = player.statuses.find(
      (s) => s.kind === 'attack_speed_buff' && Math.abs(s.magnitude - DOCTRINE_PARAMS.ultAftershockAsBonus) < 1e-6,
    )!;
    const compAftershock = companion.statuses.find(
      (s) => s.kind === 'attack_speed_buff' && s.sourceId === playerAftershock.sourceId,
    );
    expect(playerAftershock).toBeDefined();
    expect(compAftershock).toBeDefined();
    expect(compAftershock!.magnitude).toBeCloseTo(DOCTRINE_PARAMS.ultAftershockAsBonus, 6);
    expect(compAftershock!.remainingTicks).toBe(playerAftershock.remainingTicks);

    // Negative case: hero respawning AFTER ult_aftershock expires must NOT receive attack_speed_buff
    const ticksPastExpiry = playerAftershock.remainingTicks + 5;
    companion.alive = false;
    companion.hp = 0;
    companion.statuses = [];
    companion.respawnTicks = ticksPastExpiry;
    for (let t = 0; t < ticksPastExpiry; t++) {
      world.step();
    }
    expect(companion.alive).toBe(true);
    expect(
      companion.statuses.some((s) => s.kind === 'attack_speed_buff' && s.sourceId === playerAftershock.sourceId),
    ).toBe(false);
  });

  it('woodland_ambush triggers haste + bonus true damage on wave lane-crossing with 10s ICD', () => {
    const world = new SimWorld({
      seed: 7109,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    forceSelectDoctrine(world, 'woodland_ambush');
    const internal = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'physical';
        sourceKind: 'basic_attack';
      }) => number;
    };
    // Start a real active wave so phase stays 'wave'
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const player = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.level = 5;
    // Start in mid lane
    player.pos = { x: 600, y: 800 };
    world.step();
    expect(hasActiveStatus(player, 'haste')).toBe(false);

    // Cross into woodland band -> triggers haste + 85 shield + empower!
    player.pos = { x: 400, y: 800 };
    world.step();
    expect(hasActiveStatus(player, 'haste')).toBe(true);
    expect(player.shield).toBeCloseTo(DOCTRINE_PARAMS.ambushShieldAmount, 1);

    const enemy: UnitState = {
      id: 99050,
      kind: 'minion',
      team: 'enemy',
      lane: 'left',
      pos: { x: 420, y: 800 },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 14,
      hp: 1000,
      maxHp: 1000,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 1,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.1,
      attackRange: 10,
      moveSpeed: 0,
      attackCooldownTicks: 9999,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xff0000,
      name: 'AmbushTarget',
    };
    internal.units.push(enemy);
    internal.unitById.set(enemy.id, enemy);

    internal.applyDamage({
      sourceId: player.id,
      targetId: enemy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const expectedBonus =
      DOCTRINE_PARAMS.ambushBaseTrueDamage + DOCTRINE_PARAMS.ambushPerLevelTrueDamage * 5;
    expect(1000 - enemy.hp).toBeCloseTo(100 + expectedBonus, 1);

    // Second hit immediately does NOT re-proc (consumed & on 10s ICD)
    const hpAfterFirst = enemy.hp;
    internal.applyDamage({
      sourceId: player.id,
      targetId: enemy.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(hpAfterFirst - enemy.hp).toBeCloseTo(100, 1);
  });

  it('woodland_ambush fires strictly AFTER hooks.onHeroDamageDealt and preserves empower if hook already killed target', () => {
    interface ObservedHit {
      targetId: number;
      sourceKind: string | undefined;
      damageType: string;
      aliveDuringHook: boolean;
      hpDuringHook: number;
      statusCountDuringHook: number;
    }
    const observed: ObservedHit[] = [];
    let procFinishTargetId: number | null = null;

    const hooks: HeroModuleHooks = {
      onHeroDamageDealt(ctx, hero, target, _amount, damageType, sourceKind) {
        observed.push({
          targetId: target.id,
          sourceKind,
          damageType,
          aliveDuringHook: target.alive,
          hpDuringHook: target.hp,
          statusCountDuringHook: target.statuses.length,
        });
        if (procFinishTargetId === target.id && sourceKind === 'basic_attack') {
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: 50,
            damageType: 'true',
            sourceKind: 'other',
          });
        }
      },
    };

    const world = new SimWorld({
      seed: 7110,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks,
    });
    forceSelectDoctrine(world, 'woodland_ambush');
    const internal = world as unknown as {
      units: UnitState[];
      unitById: Map<number, UnitState>;
      doctrineAmbushEmpoweredUntil: Map<number, number>;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'physical';
        sourceKind: 'basic_attack';
      }) => number;
    };
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const player = internal.units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!;
    player.level = 5;

    const makeEnemy = (id: number, hp: number): UnitState => ({
      id,
      kind: 'minion',
      team: 'enemy',
      lane: 'left',
      pos: { x: 420, y: 800 },
      vel: { x: 0, y: 0 },
      facing: 0,
      radius: 14,
      hp,
      maxHp: hp,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 1,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.1,
      attackRange: 10,
      moveSpeed: 0,
      attackCooldownTicks: 9999,
      alive: true,
      flying: false,
      statuses: [{ id: `mark-${id}`, kind: 'slow', sourceId: player.id, magnitude: 0.2, remainingTicks: 60 }],
      accentColor: 0xff0000,
      name: `AmbushOrder-${id}`,
    });

    // Scenario 1: outer hit leaves target at 40 HP; ambush true damage (65 + 4*5 = 85) deals the killing blow.
    // Outer onHeroDamageDealt MUST run first with target.alive===true, hp===40, and intact status!
    const target1 = makeEnemy(99061, 140);
    internal.units.push(target1);
    internal.unitById.set(target1.id, target1);
    internal.doctrineAmbushEmpoweredUntil.set(player.id, world.getReadOnlyWorldView().tick + 120);

    internal.applyDamage({
      sourceId: player.id,
      targetId: target1.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });

    expect(target1.alive).toBe(false);
    expect(observed.length).toBe(2);
    expect(observed[0]).toEqual({
      targetId: target1.id,
      sourceKind: 'basic_attack',
      damageType: 'physical',
      aliveDuringHook: true,
      hpDuringHook: 40,
      statusCountDuringHook: 1,
    });
    expect(observed[1]?.targetId).toBe(target1.id);
    expect(observed[1]?.sourceKind).toBe('other');
    expect(observed[1]?.damageType).toBe('true');

    // Scenario 2: onHeroDamageDealt proc kills target2 before ambush runs -> ambush MUST NOT consume empower!
    observed.length = 0;
    const target2 = makeEnemy(99062, 120);
    const target3 = makeEnemy(99063, 1000);
    internal.units.push(target2, target3);
    internal.unitById.set(target2.id, target2);
    internal.unitById.set(target3.id, target3);
    internal.doctrineAmbushEmpoweredUntil.set(player.id, world.getReadOnlyWorldView().tick + 120);
    procFinishTargetId = target2.id;

    internal.applyDamage({
      sourceId: player.id,
      targetId: target2.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    expect(target2.alive).toBe(false);
    // Empower charge must still be preserved for target3!
    expect(internal.doctrineAmbushEmpoweredUntil.has(player.id)).toBe(true);

    procFinishTargetId = null;
    internal.applyDamage({
      sourceId: player.id,
      targetId: target3.id,
      amount: 100,
      damageType: 'physical',
      sourceKind: 'basic_attack',
    });
    const expectedBonus =
      DOCTRINE_PARAMS.ambushBaseTrueDamage + DOCTRINE_PARAMS.ambushPerLevelTrueDamage * 5;
    expect(1000 - target3.hp).toBeCloseTo(100 + expectedBonus, 1);
    expect(internal.doctrineAmbushEmpoweredUntil.has(player.id)).toBe(false);
  });

  it('replays select_doctrine deterministically across identical ReplayLogs', () => {
    const worldA = new SimWorld({
      seed: 88221,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      mapId: 'twin_altar',
    });
    const w6Opts = rollDoctrineOffer(88221, 6, 'twin_altar', []);
    // Force W6 offer on tick 10 in both runs via replay log? Better: drive real W1->W6 with identical start_wave_early?
    // Verify ReplayLog records select_doctrine and runReplay produces bit-identical digest
    const internal = worldA as unknown as {
      pendingDoctrineOffer: { wave: number; options: BattlefieldDoctrineId[] } | null;
    };
    worldA.step();
    internal.pendingDoctrineOffer = { wave: 6, options: w6Opts };
    worldA.enqueueCommand({ type: 'select_doctrine', doctrineId: w6Opts[0] });
    for (let i = 0; i < 60; i++) {
      worldA.step();
    }
    const log = worldA.getReplayLog();
    expect(
      log.frames.some((f) =>
        f.commands.some((c) => c.type === 'select_doctrine' && c.doctrineId === w6Opts[0]),
      ),
    ).toBe(true);

    // Pure runReplay determinism check on two twin runs (same ReplayLog -> identical digest)
    const r1 = runReplay(log, 61);
    const r2 = runReplay(log, 61);
    expect(computeWorldDigest(r1.world.getWorldView())).toBe(
      computeWorldDigest(r2.world.getWorldView()),
    );
  });

  it('[Audit10 Bug4] beacon_resonance ignores twin_altar inactive Altar during prep after Wave 6 ally capture and resumes cleanly on Wave 7 recapture', () => {
    const world = new SimWorld({
      seed: 7120,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
    });
    const internal = world as unknown as {
      units: UnitState[];
      doctrineResonanceShieldNextTick: Map<number, number>;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'physical' | 'magic';
      }) => number;
    };

    // Reach Wave 6 prep, select beacon_resonance, and launch Wave 6
    advanceToPrepWave(world, 6);
    forceSelectDoctrine(world, 'beacon_resonance', 6);
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    const playerId = world.getReadOnlyWorldView().playerHeroId;
    const hero = internal.units.find((u) => u.id === playerId)!;
    const altarPos = { x: 600, y: 820 };

    // Capture the central Altar for allies during Wave 6 while keeping enemies out of the Altar circle
    for (let guard = 0; guard < 600; guard++) {
      hero.pos = { x: altarPos.x, y: altarPos.y };
      hero.vel = { x: 0, y: 0 };
      for (const u of internal.units) {
        if (u.alive && u.team === 'enemy') {
          u.pos = { x: 180, y: 220 };
          u.hp = u.maxHp;
          u.attackCooldownTicks = 999;
        } else if (u.kind === 'hero' && !u.isPlayer) {
          u.pos = { x: 600, y: 1620 };
        }
      }
      world.step();
      const after = world.getReadOnlyWorldView();
      if (after.altar?.active && after.altar.owner === 'ally') {
        break;
      }
    }
    const w6CapturedView = world.getReadOnlyWorldView();
    expect(w6CapturedView.phase).toBe('wave');
    expect(w6CapturedView.wave).toBe(6);
    expect(w6CapturedView.altar?.active).toBe(true);
    expect(w6CapturedView.altar?.owner).toBe('ally');

    // Clear Wave 6 into Wave 7 prep — Altar is now inactive (active === false) even though
    // prior-wave owner still holds 'ally' until Wave 7 starts
    advanceToPrepWave(world, 7);
    const prepView = world.getReadOnlyWorldView();
    expect(prepView.phase).toBe('prep');
    expect(prepView.wave).toBe(7);
    expect(prepView.altar?.active).toBe(false);

    // Strip prior Wave-6 shield/status and reset resonance shield timer so any buggy prep activation
    // would immediately grant the 75 shield, +2.5/s mana regen, and +10 Armor/MR at (600, 820)
    hero.pos = { x: altarPos.x, y: altarPos.y };
    hero.vel = { x: 0, y: 0 };
    hero.statuses = [];
    hero.shield = 0;
    hero.hp = hero.maxHp;
    hero.mana = 50;
    hero.maxMana = 300;
    hero.manaRegen = 0;
    internal.doctrineResonanceShieldNextTick.delete(hero.id);

    for (let t = 0; t < SIM_TICK_RATE; t++) {
      hero.pos = { x: altarPos.x, y: altarPos.y };
      world.step();
    }
    expect(world.getReadOnlyWorldView().phase).toBe('prep');
    expect(hero.shield).toBe(0);
    expect(hero.mana).toBeCloseTo(50, 4);

    const expectedNoBonusPhys = calculateMitigatedDamage(200, 'physical', hero, 0, 0, false, 0);
    const expectedNoBonusMagic = calculateMitigatedDamage(200, 'magic', hero, 0, 0, false, 0);
    expect(
      internal.applyDamage({ sourceId: 99999, targetId: hero.id, amount: 200, damageType: 'physical' }),
    ).toBeCloseTo(expectedNoBonusPhys, 2);
    hero.hp = hero.maxHp;
    expect(
      internal.applyDamage({ sourceId: 99999, targetId: hero.id, amount: 200, damageType: 'magic' }),
    ).toBeCloseTo(expectedNoBonusMagic, 2);
    hero.hp = hero.maxHp;

    // Launch Wave 7: Altar becomes active & neutral; still NO resonance before recapture
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const w7StartView = world.getReadOnlyWorldView();
    expect(w7StartView.phase).toBe('wave');
    expect(w7StartView.wave).toBe(7);
    expect(w7StartView.altar?.active).toBe(true);
    expect(w7StartView.altar?.owner).toBe('neutral');
    expect(hero.shield).toBe(0);

    // Hold central Altar (600, 820) until allies recapture it in Wave 7, then step 1 tick for Step 5 aura
    for (let guard = 0; guard < 600; guard++) {
      hero.pos = { x: altarPos.x, y: altarPos.y };
      hero.vel = { x: 0, y: 0 };
      for (const u of internal.units) {
        if (u.alive && u.team === 'enemy') {
          u.pos = { x: 180, y: 220 };
          u.hp = u.maxHp;
          u.attackCooldownTicks = 999;
        } else if (u.kind === 'hero' && !u.isPlayer) {
          u.pos = { x: 600, y: 1620 };
        }
      }
      world.step();
      const after = world.getReadOnlyWorldView();
      if (after.altar?.active && after.altar.owner === 'ally') {
        hero.pos = { x: altarPos.x, y: altarPos.y };
        world.step();
        break;
      }
    }
    const w7CapturedView = world.getReadOnlyWorldView();
    expect(w7CapturedView.phase).toBe('wave');
    expect(w7CapturedView.wave).toBe(7);
    expect(w7CapturedView.altar?.active).toBe(true);
    expect(w7CapturedView.altar?.owner).toBe('ally');

    // Recaptured Wave-7 Altar cleanly restores resonance shield (75), manaRegen (+2.5/s), and +10 Armor/MR
    expect(hero.shield).toBeCloseTo(DOCTRINE_PARAMS.resonanceShieldAmount, 1);

    hero.mana = 50;
    for (let t = 0; t < SIM_TICK_RATE; t++) {
      hero.pos = { x: altarPos.x, y: altarPos.y };
      for (const u of internal.units) {
        if (u.alive && u.team === 'enemy') {
          u.pos = { x: 180, y: 220 };
          u.hp = u.maxHp;
          u.attackCooldownTicks = 999;
        }
      }
      world.step();
    }
    expect(hero.mana - 50).toBeCloseTo(DOCTRINE_PARAMS.resonanceManaRegenPerSec, 1);

    const expectedWithBonusPhys = calculateMitigatedDamage(
      200,
      'physical',
      hero,
      0,
      0,
      false,
      DOCTRINE_PARAMS.resonanceBonusArmor,
    );
    const expectedWithBonusMagic = calculateMitigatedDamage(
      200,
      'magic',
      hero,
      0,
      0,
      false,
      DOCTRINE_PARAMS.resonanceBonusMr,
    );
    hero.hp = hero.maxHp;
    expect(
      internal.applyDamage({ sourceId: 99999, targetId: hero.id, amount: 200, damageType: 'physical' }),
    ).toBeCloseTo(expectedWithBonusPhys, 2);
    hero.hp = hero.maxHp;
    expect(
      internal.applyDamage({ sourceId: 99999, targetId: hero.id, amount: 200, damageType: 'magic' }),
    ).toBeCloseTo(expectedWithBonusMagic, 2);
  });

  it('[R12 Sim Bug#2] rapid_turrets 4th-shot splash snapshots targets pre-impact (sparing newborn splitlings, ally units, and neutral/engaged beasts while splashing pre-existing enemies)', () => {
    const world = new SimWorld({
      seed: 20261302,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    forceSelectDoctrine(world, 'rapid_turrets');
    const internal = world as unknown as {
      phase: string;
      wave: number;
      units: UnitState[];
      unitById: Map<number, UnitState>;
      doctrineTowerShotCount: Map<number, number>;
      allocateId: () => number;
      addUnit: (u: UnitState) => void;
    };

    internal.phase = 'wave';
    internal.wave = 7;

    const midOuter = internal.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    expect(midOuter).toBeDefined();

    // Clear extraneous units and park heroes far away so only Mid Outer shoots our controlled cluster
    for (const u of internal.units) {
      if (u.kind === 'hero') {
        u.pos = { x: 600, y: 1620 };
        u.attackCooldownTicks = 99999;
      } else if (u.kind === 'minion' && u.alive) {
        u.hp = 0;
        u.alive = false;
      } else if (u.kind === 'tower' && u.id !== midOuter.id) {
        u.attackCooldownTicks = 99999;
      }
    }

    const splitterPos = { x: 600, y: 500 };
    const splitter: UnitState = {
      id: internal.allocateId(),
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      name: '裂潮精英',
      pos: { ...splitterPos },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 16,
      hp: 1,
      maxHp: 600,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 10,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.5,
      attackRange: 40,
      moveSpeed: 0,
      attackCooldownTicks: 99999,
      alive: true,
      respawnTicks: 0,
      level: 1,
      xp: 0,
      bountyGold: 30,
      bountyXp: 30,
      statuses: [],
      flying: false,
      accentColor: 0xff88aa,
      minionArchetype: 'elite',
      eliteAffix: 'splitter',
    };

    const preExistingEnemy: UnitState = {
      ...splitter,
      id: internal.allocateId(),
      name: '近战小兵',
      pos: { x: splitterPos.x + 35, y: splitterPos.y },
      hp: 400,
      maxHp: 400,
      minionArchetype: 'melee',
      eliteAffix: undefined,
    };

    // Counter-examples right inside the 66px splash radius: an ally minion AND an engaged/friendly-side Woodland Beast
    const nearbyAllyMinion: UnitState = {
      ...preExistingEnemy,
      id: internal.allocateId(),
      team: 'ally',
      name: '友方先锋兵',
      pos: { x: splitterPos.x - 30, y: splitterPos.y },
      hp: 500,
      maxHp: 500,
    };
    const nearbyNeutralBeast: UnitState = {
      ...preExistingEnemy,
      id: internal.allocateId(),
      kind: 'beast',
      team: 'neutral',
      name: '幽林角兽',
      pos: { x: splitterPos.x, y: splitterPos.y - 35 },
      radius: 28,
      hp: 2200,
      maxHp: 2200,
      minionArchetype: undefined,
    };
    const nearbyAllyBeast: UnitState = {
      ...nearbyNeutralBeast,
      id: internal.allocateId(),
      team: 'ally',
      name: '友方野怪',
      pos: { x: splitterPos.x, y: splitterPos.y + 35 },
      hp: 2200,
      maxHp: 2200,
    };

    internal.addUnit(splitter);
    internal.addUnit(preExistingEnemy);
    internal.addUnit(nearbyAllyMinion);
    internal.addUnit(nearbyNeutralBeast);
    internal.addUnit(nearbyAllyBeast);

    // Prime Mid Outer Tower so its very next shot is shot #4 (rapid_turrets splash)
    internal.doctrineTowerShotCount.set(midOuter.id, DOCTRINE_PARAMS.rapidTurretsSplashEveryN - 1);
    midOuter.attackCooldownTicks = 0;

    let sawSplashZone = false;
    for (let t = 0; t < 45; t++) {
      for (const u of internal.units) {
        if (u.kind === 'tower' && u.id !== midOuter.id) {
          u.attackCooldownTicks = 99999;
        }
        if (u.kind === 'minion' && u.id !== splitter.id && u.id !== preExistingEnemy.id && u.id !== nearbyAllyMinion.id) {
          u.attackCooldownTicks = 99999;
          u.moveSpeed = 0;
        }
      }
      world.step();
      if (world.getReadOnlyWorldView().zones.some((z) => z.label === '连弩溅射')) {
        sawSplashZone = true;
        break;
      }
    }

    expect(sawSplashZone).toBe(true);
    expect(splitter.alive).toBe(false);

    // 1. Newborn splitlings spawned by splitter death take ZERO splash damage on their birth tick
    const splitlings = internal.units.filter((u) => u.alive && u.name === '夜潮分裂体');
    expect(splitlings).toHaveLength(2);
    for (const s of splitlings) {
      expect(s.hp).toBe(s.maxHp);
    }

    // 2. Pre-existing enemy within 66px DOES receive 45% splash damage
    expect(preExistingEnemy.hp).toBeCloseTo(
      400 - midOuter.attackDamage * DOCTRINE_PARAMS.rapidTurretsSplashRatio,
      2,
    );

    // 3. Counter-example: ally minion, neutral beast, and ally-team beast inside 66px take ZERO splash damage
    expect(nearbyAllyMinion.hp).toBe(500);
    expect(nearbyNeutralBeast.hp).toBe(2200);
    expect(nearbyAllyBeast.hp).toBe(2200);
  });

  it('[R12 Sim Bug#3] beacon_resonance immediately prunes hero membership when their only nearby ally tower is destroyed', () => {
    const world = new SimWorld({
      seed: 20261303,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    forceSelectDoctrine(world, 'beacon_resonance');
    const internal = world as unknown as {
      phase: string;
      wave: number;
      units: UnitState[];
      doctrineResonanceActiveHeroes: Set<number>;
      getDoctrineBonusDefense: (u: UnitState, type: 'physical' | 'magic' | 'true') => number;
      applyDamage: (req: {
        sourceId: number;
        targetId: number;
        amount: number;
        damageType: 'physical' | 'magic' | 'true';
      }) => number;
    };

    internal.phase = 'wave';
    internal.wave = 6;

    const midOuter = internal.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const midWall = internal.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'wall',
    )!;
    const player = internal.units.find((u) => u.kind === 'hero' && u.isPlayer)!;
    const allyHero = internal.units.find((u) => u.kind === 'hero' && !u.isPlayer)!;

    // Player stands 100px from Mid Outer (320px > 280px from Mid Wall); allyHero stands near Mid Wall
    player.pos = { x: midOuter.pos.x, y: midOuter.pos.y + 100 };
    allyHero.pos = { x: midWall.pos.x, y: midWall.pos.y + 60 };
    player.manaRegen = 7;
    player.mana = 100;
    player.maxMana = 500;

    world.step();
    expect(internal.doctrineResonanceActiveHeroes.has(player.id)).toBe(true);
    expect(internal.doctrineResonanceActiveHeroes.has(allyHero.id)).toBe(true);
    expect(internal.getDoctrineBonusDefense(player, 'physical')).toBe(
      DOCTRINE_PARAMS.resonanceBonusArmor,
    );

    // Destroy Mid Outer Tower; player's resonance must clear immediately (same tick) while allyHero near Mid Wall keeps it
    internal.applyDamage({
      sourceId: 99999,
      targetId: midOuter.id,
      amount: midOuter.maxHp + 1000,
      damageType: 'true',
    });
    expect(midOuter.alive).toBe(false);
    expect(internal.doctrineResonanceActiveHeroes.has(player.id)).toBe(false);
    expect(internal.getDoctrineBonusDefense(player, 'physical')).toBe(0);
    expect(internal.getDoctrineBonusDefense(player, 'magic')).toBe(0);
    expect(internal.doctrineResonanceActiveHeroes.has(allyHero.id)).toBe(true);

    // Next tick Step 1 manaRegen must equal base 7/60 with zero +2.5/60 stale leak
    player.pos = { x: midOuter.pos.x, y: midOuter.pos.y + 100 };
    const manaBefore = 100;
    player.mana = manaBefore;
    world.step();
    expect(player.mana - manaBefore).toBeCloseTo(7 / SIM_TICK_RATE, 5);
  });
});
