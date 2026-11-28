/**
 * Shared simulation contracts between the battlefield team (src/sim/core, src/sim/lanes)
 * and the heroes/items/UI team (src/sim/heroes, src/sim/items, src/data, src/ui).
 *
 * Pure TypeScript only — ZERO Phaser, DOM, or non-deterministic runtime dependencies.
 * Notify D:\oss-labs\beaconlanes-board\SYNC.md before modifying this file.
 */

export const SIM_TICK_RATE = 60;
export const SIM_DT = 1 / SIM_TICK_RATE;
export const MAX_HERO_LEVEL = 15;
export const MAX_ITEM_SLOTS = 6;
export const TOTAL_WAVES = 20;

export type EntityId = number;
export type Tick = number;
export type HeroId = string;
export type ItemId = string;

export interface Vec2 {
  x: number;
  y: number;
}

export type Team = 'ally' | 'enemy' | 'neutral';
export type LaneId = 'left' | 'mid' | 'right';
export type TowerTier = 'outer' | 'wall' | 'inner';
export type GamePhase = 'prep' | 'wave' | 'victory' | 'defeat';

export type HeroRole =
  | 'tank'
  | 'fighter'
  | 'assassin'
  | 'mage'
  | 'marksman'
  | 'support';

export type HeroSilhouette =
  | 'shield'
  | 'blade'
  | 'wing'
  | 'star'
  | 'bow'
  | 'lantern';

export type SkillSlot = 'Q' | 'W' | 'E' | 'R';

export type SkillTargetType =
  | 'self'
  | 'point'
  | 'direction'
  | 'unit'
  | 'ally_or_tower';

export type UnitKind = 'hero' | 'minion' | 'tower' | 'beacon' | 'boss' | 'beast';

export type MinionArchetype =
  | 'melee'
  | 'ranged'
  | 'siege'
  | 'flying'
  | 'shield'
  | 'bomber'
  | 'healer'
  | 'elite';

export type EliteAffix = 'frenzy' | 'fortified' | 'swift' | 'splitter';

export type DamageType = 'physical' | 'magic' | 'true';

export type StatusEffectKind =
  | 'stun'
  | 'root'
  | 'slow'
  | 'taunt'
  | 'shield'
  | 'burn'
  | 'haste'
  | 'invulnerable'
  | 'beast_buff';

export interface StatusEffect {
  id: string;
  kind: StatusEffectKind;
  sourceId: EntityId;
  remainingTicks: number;
  magnitude: number;
}

export interface HeroBaseStats {
  maxHp: number;
  hpRegen: number;
  maxMana: number;
  manaRegen: number;
  attackDamage: number;
  abilityPower: number;
  armor: number;
  magicResist: number;
  attackSpeed: number;
  attackRange: number;
  moveSpeed: number;
  cooldownReduction: number;
  lifeSteal: number;
  armorPen: number;
  magicPen: number;
  tenacity: number;
}

export interface HeroGrowthStats {
  hpPerLevel: number;
  manaPerLevel: number;
  attackDamagePerLevel: number;
  armorPerLevel: number;
  magicResistPerLevel: number;
  attackSpeedPerLevel: number;
}

export interface SkillDefinition {
  slot: SkillSlot;
  id: string;
  name: string;
  description: string;
  targetType: SkillTargetType;
  range: number;
  radius?: number;
  cooldowns: readonly number[];
  manaCosts: readonly number[];
  unlockLevel: number;
}

export interface HeroDefinition {
  id: HeroId;
  name: string;
  title: string;
  role: HeroRole;
  accentColor: number;
  silhouette: HeroSilhouette;
  baseStats: HeroBaseStats;
  growth: HeroGrowthStats;
  passive: {
    id: string;
    name: string;
    description: string;
  };
  skills: Record<SkillSlot, SkillDefinition>;
}

export type ItemCategory = 'attack' | 'magic' | 'defense' | 'mobility' | 'utility';

export type ItemStatBonus = Partial<HeroBaseStats>;

export interface ItemDefinition {
  id: ItemId;
  name: string;
  category: ItemCategory;
  tier: 'basic' | 'completed';
  cost: number;
  recipe?: readonly ItemId[];
  stats: ItemStatBonus;
  passiveDesc?: string;
}

export interface EconomyState {
  gold: number;
  totalEarned: number;
  lastWaveInterest: number;
  kills: number;
  lastHits: number;
}

export interface UnitState {
  id: EntityId;
  kind: UnitKind;
  team: Team;
  lane: LaneId | null;
  pos: Vec2;
  vel: Vec2;
  facing: number;
  radius: number;
  hp: number;
  maxHp: number;
  shield: number;
  mana: number;
  maxMana: number;
  attackDamage: number;
  abilityPower: number;
  armor: number;
  magicResist: number;
  attackSpeed: number;
  attackRange: number;
  moveSpeed: number;
  attackCooldownTicks: number;
  alive: boolean;
  flying: boolean;
  statuses: StatusEffect[];
  accentColor: number;
  name: string;
  // Hero fields
  heroId?: HeroId;
  silhouette?: HeroSilhouette;
  isPlayer?: boolean;
  level?: number;
  xp?: number;
  xpToNext?: number;
  skillCooldownTicks?: Record<SkillSlot, number>;
  skillRanks?: Record<SkillSlot, number>;
  items?: ItemId[];
  respawnTicks?: number;
  assignedLane?: LaneId;
  // Minion fields
  minionArchetype?: MinionArchetype;
  eliteAffix?: EliteAffix;
  waypointIndex?: number;
  bountyGold?: number;
  bountyXp?: number;
  // Tower fields
  towerTier?: TowerTier;
  towerLevel?: number;
  towerRebuildWavesLeft?: number;
  // Boss / Beast fields
  bossId?: string;
}

export interface ProjectileState {
  id: EntityId;
  team: Team;
  sourceId: EntityId;
  targetId: EntityId | null;
  pos: Vec2;
  vel: Vec2;
  speed: number;
  radius: number;
  damage: number;
  damageType: DamageType;
  ttlTicks: number;
  color: number;
  piercing?: boolean;
  aoeRadius?: number;
  hitIds?: EntityId[];
}

export interface ZoneEffectState {
  id: EntityId;
  team: Team;
  sourceId: EntityId;
  pos: Vec2;
  radius: number;
  remainingTicks: number;
  totalTicks: number;
  color: number;
  isDangerToPlayer: boolean;
  label?: string;
}

export interface LaneWaypointMap {
  left: readonly Vec2[];
  mid: readonly Vec2[];
  right: readonly Vec2[];
}

export interface SimWorldView {
  readonly seed: number;
  readonly tick: Tick;
  readonly phase: GamePhase;
  readonly wave: number;
  readonly maxWaves: number;
  readonly phaseRemainingTicks: number;
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly activeLanes: readonly LaneId[];
  readonly laneWaypoints: LaneWaypointMap;
  readonly beaconId: EntityId;
  readonly playerHeroId: EntityId;
  readonly units: readonly UnitState[];
  readonly projectiles: readonly ProjectileState[];
  readonly zones: readonly ZoneEffectState[];
  readonly economy: Readonly<EconomyState>;
}

export type SimCommand =
  | { type: 'move'; heroId: EntityId; dir: Vec2 }
  | {
      type: 'cast_skill';
      heroId: EntityId;
      slot: SkillSlot;
      targetPos?: Vec2;
      targetId?: EntityId;
    }
  | { type: 'basic_attack'; heroId: EntityId; targetId?: EntityId; targetPos?: Vec2 }
  | { type: 'assign_companion_lane'; heroId: EntityId; lane: LaneId }
  | { type: 'buy_item'; heroId: EntityId; itemId: ItemId }
  | { type: 'sell_item'; heroId: EntityId; slotIndex: number }
  | { type: 'repair_tower'; towerId: EntityId }
  | { type: 'upgrade_tower'; towerId: EntityId }
  | { type: 'rebuild_tower'; towerId: EntityId }
  | { type: 'start_wave_early' };

export interface ReplayFrame {
  tick: Tick;
  commands: SimCommand[];
}

export interface ReplayLog {
  seed: number;
  mode: 'm0_single_lane' | 'standard_three_lane';
  heroIds: readonly HeroId[];
  frames: ReplayFrame[];
}

export type SimEvent =
  | {
      type: 'damage';
      tick: Tick;
      sourceId: EntityId;
      targetId: EntityId;
      amount: number;
      damageType: DamageType;
      blocked: number;
      pos: Vec2;
    }
  | {
      type: 'heal';
      tick: Tick;
      sourceId: EntityId;
      targetId: EntityId;
      amount: number;
      pos: Vec2;
    }
  | {
      type: 'kill';
      tick: Tick;
      killerId: EntityId;
      victimId: EntityId;
      victimKind: UnitKind;
      isLastHitByPlayer: boolean;
      goldAwarded: number;
      xpAwarded: number;
      pos: Vec2;
    }
  | {
      type: 'skill_cast';
      tick: Tick;
      heroId: EntityId;
      slot: SkillSlot;
      pos: Vec2;
      targetPos?: Vec2;
    }
  | { type: 'level_up'; tick: Tick; heroId: EntityId; newLevel: number }
  | {
      type: 'tower_destroyed';
      tick: Tick;
      towerId: EntityId;
      lane: LaneId;
      tier: TowerTier;
      pos: Vec2;
    }
  | { type: 'phase_change'; tick: Tick; phase: GamePhase; wave: number }
  | { type: 'gold_change'; tick: Tick; delta: number; total: number; reason: string }
  | {
      type: 'status_applied';
      tick: Tick;
      targetId: EntityId;
      kind: StatusEffectKind;
      durationTicks: number;
    }
  | { type: 'beast_slain'; tick: Tick; buffDurationTicks: number; pos: Vec2 }
  | { type: 'game_over'; tick: Tick; result: 'victory' | 'defeat'; wave: number };

export interface SeededRng {
  readonly seed: number;
  next(): number;
  int(minInclusive: number, maxInclusive: number): number;
  pick<T>(items: readonly T[]): T;
  getState(): number;
}

export interface DamageRequest {
  sourceId: EntityId;
  targetId: EntityId;
  amount: number;
  damageType: DamageType;
  armorPen?: number;
  magicPen?: number;
}

export interface SimContext {
  readonly world: SimWorldView;
  readonly rng: SeededRng;
  applyDamage(req: DamageRequest): number;
  applyHeal(sourceId: EntityId, targetId: EntityId, amount: number): number;
  applyStatus(targetId: EntityId, effect: Omit<StatusEffect, 'id'>): void;
  spawnProjectile(spec: Omit<ProjectileState, 'id'>): EntityId;
  spawnZone(spec: Omit<ZoneEffectState, 'id'>): EntityId;
  emitEvent(event: SimEvent): void;
  getUnit(id: EntityId): UnitState | undefined;
  getUnitsInRadius(pos: Vec2, radius: number, team?: Team): UnitState[];
  addGold(delta: number, reason: string): void;
}

export interface HeroModuleHooks {
  getHeroDefinition?(heroId: HeroId): HeroDefinition | undefined;
  getItemDefinition?(itemId: ItemId): ItemDefinition | undefined;
  onHeroSkillCast?(
    ctx: SimContext,
    hero: UnitState,
    slot: SkillSlot,
    targetPos?: Vec2,
    targetId?: EntityId,
  ): boolean;
  onHeroTick?(ctx: SimContext, hero: UnitState): void;
  onHeroKill?(ctx: SimContext, hero: UnitState, victim: UnitState, isLastHit: boolean): void;
  onBuyItem?(ctx: SimContext, hero: UnitState, itemId: ItemId): boolean;
  onSellItem?(ctx: SimContext, hero: UnitState, slotIndex: number): boolean;
}
