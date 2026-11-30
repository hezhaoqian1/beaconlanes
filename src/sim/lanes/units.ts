import { parseHexColor } from '../../data/contractsAdapter.ts';
import { getEliteAffixDefinition, getMinionDefinition } from '../../data/enemies.ts';
import type { BossDefinition } from '../../data/types.ts';
import type { BeastDefinition } from '../core/beasts.ts';
import {
  CANONICAL_HERO_XP_TO_NEXT,
  type EliteAffix,
  type EntityId,
  type HeroDefinition,
  type HeroId,
  type LaneId,
  type MinionArchetype,
  type SkillSlot,
  type TowerTier,
  type UnitState,
  type Vec2,
} from '../contracts.ts';
import { BEACON_POS, findInitialWaypointIndex, getLaneWaypointsForTeam } from './map.ts';

interface TowerConfig {
  readonly maxHp: number;
  readonly attackDamage: number;
  readonly attackSpeed: number;
  readonly attackRange: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly radius: number;
  readonly accentColor: number;
  readonly name: string;
}

const TOWER_CONFIGS: Readonly<Record<TowerTier, TowerConfig>> = Object.freeze({
  outer: Object.freeze({
    maxHp: 1200,
    attackDamage: 54,
    attackSpeed: 1.0,
    attackRange: 260,
    armor: 30,
    magicResist: 30,
    radius: 30,
    accentColor: 0xe8a838,
    name: '前哨塔',
  }),
  wall: Object.freeze({
    maxHp: 1650,
    attackDamage: 66,
    attackSpeed: 1.05,
    attackRange: 275,
    armor: 40,
    magicResist: 40,
    radius: 32,
    accentColor: 0xd9962b,
    name: '城墙塔',
  }),
  inner: Object.freeze({
    maxHp: 2150,
    attackDamage: 80,
    attackSpeed: 1.12,
    attackRange: 290,
    armor: 50,
    magicResist: 50,
    radius: 34,
    accentColor: 0xf0b840,
    name: '内城塔',
  }),
});

const STANDARD_TOWER_CONFIGS: Readonly<Record<TowerTier, TowerConfig>> = Object.freeze({
  outer: Object.freeze({
    maxHp: 1350,
    attackDamage: 62,
    attackSpeed: 1.04,
    attackRange: 265,
    armor: 32,
    magicResist: 32,
    radius: 30,
    accentColor: 0xe8a838,
    name: '前哨塔',
  }),
  wall: Object.freeze({
    maxHp: 2100,
    attackDamage: 94,
    attackSpeed: 1.1,
    attackRange: 280,
    armor: 42,
    magicResist: 42,
    radius: 32,
    accentColor: 0xd9962b,
    name: '城墙塔',
  }),
  inner: Object.freeze({
    maxHp: 2800,
    attackDamage: 122,
    attackSpeed: 1.16,
    attackRange: 295,
    armor: 52,
    magicResist: 52,
    radius: 34,
    accentColor: 0xf0b840,
    name: '内城塔',
  }),
});

/**
 * Single-lane tower balance modifiers for standard three-lane mode:
 * - Right Wing: fortified for ranged mage/support companion leak resistance (aeae9f6; reinforced after Round 16 Lanternkeeper trim).
 * - Left Wing: modest fortification to curb repeated late-game tower losses (bc6e7b9).
 * - Mid Lane: calibrated slightly below Left Wing after hero Rounds 13-15 trims to cut Mid direct Beacon leaks and stabilize player roam (6529c31).
 * - M0 single-lane remains strictly unmodified at TOWER_CONFIGS baseline (1200 HP / 54 AD).
 */
const STANDARD_TOWER_LANE_MODIFIERS: Readonly<
  Record<LaneId, { readonly hpMult: number; readonly damageMult: number; readonly attackSpeedMult: number }>
> = Object.freeze({
  left: Object.freeze({ hpMult: 1.14, damageMult: 1.18, attackSpeedMult: 1.08 }),
  mid: Object.freeze({ hpMult: 1.12, damageMult: 1.16, attackSpeedMult: 1.06 }),
  right: Object.freeze({ hpMult: 1.3, damageMult: 1.44, attackSpeedMult: 1.22 }),
});

/** Scales src/data/enemies.ts speed values cleanly into battlefield world speed space. */
const DATA_ENEMY_SPEED_SCALE = 0.78;

export function createBeacon(id: EntityId): UnitState {
  return {
    id,
    kind: 'beacon',
    team: 'ally',
    lane: null,
    pos: { x: BEACON_POS.x, y: BEACON_POS.y },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 46,
    hp: 2500,
    maxHp: 2500,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 0,
    abilityPower: 0,
    armor: 20,
    magicResist: 20,
    attackSpeed: 0,
    attackRange: 0,
    moveSpeed: 0,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xf5b041,
    name: '烽火台',
  };
}

export function createTower(
  id: EntityId,
  lane: LaneId,
  tier: TowerTier,
  pos: Vec2,
  mode: 'm0_single_lane' | 'standard_three_lane' = 'm0_single_lane',
): UnitState {
  const isThreeLane = mode === 'standard_three_lane';
  const cfg = isThreeLane ? STANDARD_TOWER_CONFIGS[tier] : TOWER_CONFIGS[tier];
  const laneMod = isThreeLane ? STANDARD_TOWER_LANE_MODIFIERS[lane] : null;
  const maxHp = laneMod ? Math.round(cfg.maxHp * laneMod.hpMult) : cfg.maxHp;
  const attackDamage = laneMod ? Math.round(cfg.attackDamage * laneMod.damageMult) : cfg.attackDamage;
  const attackSpeed = laneMod
    ? Number((cfg.attackSpeed * laneMod.attackSpeedMult).toFixed(3))
    : cfg.attackSpeed;
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: cfg.radius,
    hp: maxHp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage,
    abilityPower: 0,
    armor: cfg.armor,
    magicResist: cfg.magicResist,
    attackSpeed,
    attackRange: cfg.attackRange,
    moveSpeed: 0,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: cfg.accentColor,
    name: cfg.name,
    towerTier: tier,
    towerLevel: 1,
    towerRebuildWavesLeft: 0,
  };
}

export function createMinion(
  id: EntityId,
  team: 'ally' | 'enemy',
  lane: LaneId,
  archetype: MinionArchetype,
  pos: Vec2,
  waveScale: number,
  eliteAffix?: EliteAffix,
  mode: 'm0_single_lane' | 'standard_three_lane' = 'm0_single_lane',
): UnitState {
  const scale = Number.isFinite(waveScale) && waveScale > 0 ? waveScale : 1;
  const initialWaypointIndex = findInitialWaypointIndex(
    pos,
    getLaneWaypointsForTeam(lane, team),
  );
  const isThreeLane = mode === 'standard_three_lane';

  if (team === 'ally') {
    if (archetype === 'ranged') {
      const maxHp = (isThreeLane ? 88 : 105) * scale;
      const attackDamage = (isThreeLane ? 13 : 15) * scale;
      return {
        id,
        kind: 'minion',
        team: 'ally',
        lane,
        pos: { x: pos.x, y: pos.y },
        vel: { x: 0, y: 0 },
        facing: -Math.PI / 2,
        radius: 11,
        hp: maxHp,
        maxHp,
        shield: 0,
        mana: 0,
        maxMana: 0,
        attackDamage,
        abilityPower: 0,
        armor: 0,
        magicResist: 0,
        attackSpeed: 0.85,
        attackRange: 200,
        moveSpeed: 82,
        attackCooldownTicks: 0,
        alive: true,
        flying: false,
        statuses: [],
        accentColor: 0xf2cf7e,
        name: '烽垣弩手',
        minionArchetype: 'ranged',
        waypointIndex: initialWaypointIndex,
        bountyGold: 0,
        bountyXp: 0,
      };
    }

    const meleeMaxHp = (isThreeLane ? 148 : 165) * scale;
    const meleeDamage = (isThreeLane ? 11 : 13) * scale;
    return {
      id,
      kind: 'minion',
      team: 'ally',
      lane,
      pos: { x: pos.x, y: pos.y },
      vel: { x: 0, y: 0 },
      facing: -Math.PI / 2,
      radius: 13,
      hp: meleeMaxHp,
      maxHp: meleeMaxHp,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: meleeDamage,
      abilityPower: 0,
      armor: isThreeLane ? 2 : 0,
      magicResist: isThreeLane ? 2 : 0,
      attackSpeed: isThreeLane ? 0.86 : 0.9,
      attackRange: 38,
      moveSpeed: 84,
      attackCooldownTicks: 0,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0x59c3c3,
      name: '烽垣卫卒',
      minionArchetype: 'melee',
      waypointIndex: initialWaypointIndex,
      bountyGold: 0,
      bountyXp: 0,
    };
  }

  // Keep baseline M0 enemy melee & ranged stats exact for existing unit-test invariants;
  // in standard_three_lane, read all 8 archetypes cleanly from canonical src/data/enemies.ts.
  if (!isThreeLane && archetype === 'melee') {
    const maxHp = 145 * scale;
    const attackDamage = 14 * scale;
    return {
      id,
      kind: 'minion',
      team: 'enemy',
      lane,
      pos: { x: pos.x, y: pos.y },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 13,
      hp: maxHp,
      maxHp,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.9,
      attackRange: 38,
      moveSpeed: 82,
      attackCooldownTicks: 0,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0x8c52ff,
      name: '夜潮步卒',
      minionArchetype: 'melee',
      waypointIndex: initialWaypointIndex,
      bountyGold: 14,
      bountyXp: 22,
    };
  }

  if (!isThreeLane && archetype === 'ranged') {
    const maxHp = 92 * scale;
    const attackDamage = 18 * scale;
    return {
      id,
      kind: 'minion',
      team: 'enemy',
      lane,
      pos: { x: pos.x, y: pos.y },
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 11,
      hp: maxHp,
      maxHp,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage,
      abilityPower: 0,
      armor: 0,
      magicResist: 0,
      attackSpeed: 0.85,
      attackRange: 205,
      moveSpeed: 80,
      attackCooldownTicks: 0,
      alive: true,
      flying: false,
      statuses: [],
      accentColor: 0xb968ff,
      name: '夜潮矢手',
      minionArchetype: 'ranged',
      waypointIndex: initialWaypointIndex,
      bountyGold: 18,
      bountyXp: 28,
    };
  }

  // Canonical M1 enemy archetypes read stats directly from src/data/enemies.ts
  const def = getMinionDefinition(archetype);
  const affixDef =
    archetype === 'elite' && eliteAffix !== undefined
      ? getEliteAffixDefinition(eliteAffix)
      : undefined;

  const maxHp = Math.round(def.maxHp * scale * (affixDef?.hpMultiplier ?? 1));
  const attackDamage = def.attackDamage * scale * (affixDef?.damageMultiplier ?? 1);
  const armor = def.armor + (affixDef?.armorBonus ?? 0);
  const moveSpeed = def.moveSpeed * DATA_ENEMY_SPEED_SCALE * (affixDef?.speedMultiplier ?? 1);
  const accentColor = parseHexColor(affixDef?.color ?? def.primaryColor);
  const name = affixDef ? `${def.name}·${affixDef.name}` : def.name;
  // In 3-lane mode all 3 lanes feed global kill XP & gold to the squad; normalize per-minion
  // rewards so hero leveling hits canonical milestones (Lv.2 W1 -> Lv.4 W3 -> Lv.6 W5 Boss).
  const bountyGold = isThreeLane ? Math.max(1, Math.round(def.goldReward * 0.85)) : def.goldReward;
  const bountyXp = isThreeLane ? Math.max(1, Math.round(def.xpReward / 3)) : def.xpReward;

  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: def.radius,
    hp: maxHp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage,
    abilityPower: 0,
    armor,
    magicResist: def.magicResist,
    attackSpeed: def.attackSpeed,
    attackRange: def.attackRange,
    moveSpeed,
    attackCooldownTicks: 0,
    alive: true,
    flying: def.isFlying,
    statuses: [],
    accentColor,
    name,
    minionArchetype: archetype,
    ...(archetype === 'elite' && eliteAffix !== undefined ? { eliteAffix } : {}),
    waypointIndex: initialWaypointIndex,
    bountyGold,
    bountyXp,
  };
}

/** Canonical name for Phase-3 Spire-Hexer tactical enemy (zero contracts churn). */
export const SPIRE_HEXER_NAME = '夜潮蚀塔使';
/** Canonical names for Phase-3b Summoner tactical enemy & summoned wisp (zero contracts churn). */
export const RIFT_CALLER_NAME = '夜隙唤潮者';
export const RIFT_WISP_NAME = '夜隙幼影';

export function isSpireHexer(unit: UnitState): boolean {
  return unit.kind === 'minion' && unit.team === 'enemy' && unit.name === SPIRE_HEXER_NAME;
}

export function isRiftCaller(unit: UnitState): boolean {
  return unit.kind === 'minion' && unit.team === 'enemy' && unit.name === RIFT_CALLER_NAME;
}

export function isRiftWisp(unit: UnitState): boolean {
  return unit.kind === 'minion' && unit.team === 'enemy' && unit.name === RIFT_WISP_NAME;
}

/** Spawns fast smaller melee splitlings when a `splitter` elite dies. */
export function createSplitlingMinion(
  id: EntityId,
  lane: LaneId,
  pos: Vec2,
  waveScale: number,
  waypointIndex: number,
): UnitState {
  const scale = Number.isFinite(waveScale) && waveScale > 0 ? waveScale : 1;
  const maxHp = Math.round(95 * scale);
  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 10,
    hp: maxHp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 12 * scale,
    abilityPower: 0,
    armor: 4,
    magicResist: 4,
    attackSpeed: 1.15,
    attackRange: 36,
    moveSpeed: 108,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xe680ff,
    name: '夜潮分裂体',
    minionArchetype: 'melee',
    waypointIndex,
    bountyGold: 7,
    bountyXp: 4,
  };
}

/**
 * Spawns a Phase-3 tactical Rift Spire-Hexer (`夜潮蚀塔使`).
 * Backline caster that channels a 1.5s danger-red siphon beam onto nearby towers
 * to inflict Tower Hex (-35% AS, +25% incoming enemy damage for 4s) unless interrupted.
 */
export function createSpireHexerMinion(
  id: EntityId,
  lane: LaneId,
  pos: Vec2,
  waveScale: number,
  mode: 'm0_single_lane' | 'standard_three_lane' = 'standard_three_lane',
): UnitState {
  const scale = Number.isFinite(waveScale) && waveScale > 0 ? waveScale : 1;
  const isThreeLane = mode === 'standard_three_lane';
  const waypoints = getLaneWaypointsForTeam(lane, 'enemy');
  const initialWaypointIndex = findInitialWaypointIndex(pos, waypoints);
  const maxHp = Math.round(235 * scale);
  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 15,
    hp: maxHp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 20 * scale,
    abilityPower: 0,
    armor: 10,
    magicResist: 22,
    attackSpeed: 0.85,
    attackRange: 230,
    moveSpeed: 98 * DATA_ENEMY_SPEED_SCALE,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x9b4dff,
    name: SPIRE_HEXER_NAME,
    minionArchetype: 'healer',
    waypointIndex: initialWaypointIndex,
    bountyGold: isThreeLane ? 31 : 36,
    bountyXp: isThreeLane ? 13 : 40,
  };
}

/**
 * Spawns a Phase-3b tactical Rift Caller (`夜隙唤潮者`).
 * Backline summoner that periodically channels a 1.2s danger-red rift portal
 * to summon 2 agile Rift Wisps (capped at 2 live wisps per caller) unless interrupted.
 */
export function createRiftCallerMinion(
  id: EntityId,
  lane: LaneId,
  pos: Vec2,
  waveScale: number,
  mode: 'm0_single_lane' | 'standard_three_lane' = 'standard_three_lane',
): UnitState {
  const scale = Number.isFinite(waveScale) && waveScale > 0 ? waveScale : 1;
  const isThreeLane = mode === 'standard_three_lane';
  const waypoints = getLaneWaypointsForTeam(lane, 'enemy');
  const initialWaypointIndex = findInitialWaypointIndex(pos, waypoints);
  const maxHp = Math.round(285 * scale);
  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 16,
    hp: maxHp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 18 * scale,
    abilityPower: 0,
    armor: 12,
    magicResist: 24,
    attackSpeed: 0.8,
    attackRange: 235,
    moveSpeed: 92 * DATA_ENEMY_SPEED_SCALE,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x7c4dff,
    name: RIFT_CALLER_NAME,
    minionArchetype: 'healer',
    waypointIndex: initialWaypointIndex,
    bountyGold: isThreeLane ? 38 : 44,
    bountyXp: isThreeLane ? 16 : 48,
  };
}

/**
 * Spawns a summoned Rift Wisp (`夜隙幼影`).
 * Grants 0 gold / 0 XP to prevent infinite farming exploits and never recursively summons.
 */
export function createRiftWispMinion(
  id: EntityId,
  lane: LaneId,
  pos: Vec2,
  waveScale: number,
  waypointIndex: number,
): UnitState {
  const scale = Number.isFinite(waveScale) && waveScale > 0 ? waveScale : 1;
  const maxHp = Math.round(78 * scale);
  return {
    id,
    kind: 'minion',
    team: 'enemy',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: 9,
    hp: maxHp,
    maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: 11 * scale,
    abilityPower: 0,
    armor: 2,
    magicResist: 4,
    attackSpeed: 1.2,
    attackRange: 34,
    moveSpeed: 112,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0xb388ff,
    name: RIFT_WISP_NAME,
    minionArchetype: 'melee',
    waypointIndex,
    bountyGold: 0,
    bountyXp: 0,
  };
}

export function createBoss(
  id: EntityId,
  def: BossDefinition,
  lane: LaneId,
  pos: Vec2,
): UnitState {
  const waypoints = getLaneWaypointsForTeam(lane, 'enemy');
  const waypointIndex = findInitialWaypointIndex(pos, waypoints);
  return {
    id,
    kind: 'boss',
    team: 'enemy',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: def.radius,
    hp: def.maxHp,
    maxHp: def.maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: def.attackDamage,
    abilityPower: 0,
    armor: def.armor,
    magicResist: def.magicResist,
    attackSpeed: def.attackSpeed,
    attackRange: def.attackRange,
    moveSpeed: def.moveSpeed * DATA_ENEMY_SPEED_SCALE,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: parseHexColor(def.primaryColor),
    name: def.name,
    bossId: def.id,
    waypointIndex,
    bountyGold: def.goldReward,
    bountyXp: def.xpReward,
  };
}

export function createBeast(
  id: EntityId,
  def: BeastDefinition,
  pos: Vec2,
): UnitState {
  return {
    id,
    kind: 'beast',
    team: 'neutral',
    lane: null,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: Math.PI / 2,
    radius: def.radius,
    hp: def.maxHp,
    maxHp: def.maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: def.attackDamage,
    abilityPower: 0,
    armor: def.armor,
    magicResist: def.magicResist,
    attackSpeed: def.attackSpeed,
    attackRange: def.attackRange,
    moveSpeed: def.moveSpeed * DATA_ENEMY_SPEED_SCALE,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: def.accentColor,
    name: def.name,
    bossId: def.id,
    bountyGold: def.bountyGold,
    bountyXp: def.bountyXp,
  };
}

export function createTempVanguardHero(
  id: EntityId,
  pos: Vec2,
  heroId?: HeroId,
): UnitState {
  return {
    id,
    kind: 'hero',
    team: 'ally',
    lane: 'mid',
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 18,
    hp: 680,
    maxHp: 680,
    shield: 0,
    mana: 300,
    maxMana: 300,
    hpRegen: 4,
    manaRegen: 7,
    attackDamage: 48,
    abilityPower: 35,
    armor: 22,
    magicResist: 16,
    attackSpeed: 1.05,
    attackRange: 155,
    moveSpeed: 240,
    cooldownReduction: 0,
    lifeSteal: 0,
    armorPen: 0,
    magicPen: 0,
    tenacity: 0,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: 0x4de0d0,
    name: '巡垣先锋',
    heroId: heroId ?? 'temp_vanguard',
    silhouette: 'blade',
    isPlayer: true,
    level: 1,
    xp: 0,
    xpToNext: CANONICAL_HERO_XP_TO_NEXT[1],
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
    items: [],
    respawnTicks: 0,
    assignedLane: 'mid',
  };
}

export function createHeroFromDefinition(
  id: EntityId,
  def: HeroDefinition,
  pos: Vec2,
  isPlayer: boolean,
  assignedLane: LaneId,
): UnitState {
  const stats = def.baseStats;
  const slots: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];
  const skillRanks: Record<SkillSlot, number> = { Q: 0, W: 0, E: 0, R: 0 };
  for (const slot of slots) {
    skillRanks[slot] = def.skills[slot].unlockLevel <= 1 ? 1 : 0;
  }

  const radius =
    typeof stats.radius === 'number' && Number.isFinite(stats.radius) && stats.radius > 0
      ? stats.radius
      : 18;

  return {
    id,
    kind: 'hero',
    team: 'ally',
    lane: assignedLane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius,
    hp: stats.maxHp,
    maxHp: stats.maxHp,
    shield: 0,
    mana: stats.maxMana,
    maxMana: stats.maxMana,
    hpRegen: stats.hpRegen,
    manaRegen: stats.manaRegen,
    attackDamage: stats.attackDamage,
    abilityPower: stats.abilityPower,
    armor: stats.armor,
    magicResist: stats.magicResist,
    attackSpeed: stats.attackSpeed,
    attackRange: stats.attackRange,
    moveSpeed: stats.moveSpeed,
    cooldownReduction: stats.cooldownReduction,
    lifeSteal: stats.lifeSteal,
    armorPen: stats.armorPen,
    magicPen: stats.magicPen,
    tenacity: stats.tenacity,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    statuses: [],
    accentColor: def.accentColor,
    name: def.name,
    heroId: def.id,
    silhouette: def.silhouette,
    isPlayer,
    level: 1,
    xp: 0,
    xpToNext: CANONICAL_HERO_XP_TO_NEXT[1],
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks,
    items: [],
    respawnTicks: 0,
    assignedLane,
  };
}
