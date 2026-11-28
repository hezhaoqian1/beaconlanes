import type {
  EntityId,
  HeroDefinition,
  HeroId,
  LaneId,
  SkillSlot,
  TowerTier,
  UnitState,
  Vec2,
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
    maxHp: 1600,
    attackDamage: 64,
    attackSpeed: 1.05,
    attackRange: 275,
    armor: 40,
    magicResist: 40,
    radius: 32,
    accentColor: 0xd9962b,
    name: '烽墙塔',
  }),
  inner: Object.freeze({
    maxHp: 2000,
    attackDamage: 76,
    attackSpeed: 1.1,
    attackRange: 290,
    armor: 50,
    magicResist: 50,
    radius: 34,
    accentColor: 0xf0b840,
    name: '内垣塔',
  }),
});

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
): UnitState {
  const cfg = TOWER_CONFIGS[tier];
  return {
    id,
    kind: 'tower',
    team: 'ally',
    lane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: cfg.radius,
    hp: cfg.maxHp,
    maxHp: cfg.maxHp,
    shield: 0,
    mana: 0,
    maxMana: 0,
    attackDamage: cfg.attackDamage,
    abilityPower: 0,
    armor: cfg.armor,
    magicResist: cfg.magicResist,
    attackSpeed: cfg.attackSpeed,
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
  archetype: 'melee' | 'ranged',
  pos: Vec2,
  waveScale: number,
): UnitState {
  const scale = Number.isFinite(waveScale) && waveScale > 0 ? waveScale : 1;
  const initialWaypointIndex = findInitialWaypointIndex(
    pos,
    getLaneWaypointsForTeam(lane, team),
  );

  if (team === 'ally') {
    if (archetype === 'melee') {
      return {
        id,
        kind: 'minion',
        team: 'ally',
        lane,
        pos: { x: pos.x, y: pos.y },
        vel: { x: 0, y: 0 },
        facing: -Math.PI / 2,
        radius: 13,
        hp: 165,
        maxHp: 165,
        shield: 0,
        mana: 0,
        maxMana: 0,
        attackDamage: 13,
        abilityPower: 0,
        armor: 0,
        magicResist: 0,
        attackSpeed: 0.9,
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

    return {
      id,
      kind: 'minion',
      team: 'ally',
      lane,
      pos: { x: pos.x, y: pos.y },
      vel: { x: 0, y: 0 },
      facing: -Math.PI / 2,
      radius: 11,
      hp: 105,
      maxHp: 105,
      shield: 0,
      mana: 0,
      maxMana: 0,
      attackDamage: 15,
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

  if (archetype === 'melee') {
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
    xpToNext: 100,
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

  return {
    id,
    kind: 'hero',
    team: 'ally',
    lane: assignedLane,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 18,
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
    xpToNext: 100,
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    skillRanks,
    items: [],
    respawnTicks: 0,
    assignedLane,
  };
}
