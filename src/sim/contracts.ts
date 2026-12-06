/**
 * Shared simulation contracts between the battlefield team (src/sim/core, src/sim/lanes)
 * and the heroes/items/UI team (src/sim/heroes, src/sim/items, src/data, src/ui).
 *
 * Pure TypeScript only — ZERO Phaser, DOM, or non-deterministic runtime dependencies.
 * Notify D:\oss-labs\beaconlanes-board\SYNC.md before modifying this file.
 *
 * Unit conventions:
 * - Distances/positions: pixels in world space; speeds: pixels/second.
 * - Skill cooldowns: seconds; runtime countdowns (*Ticks): integer 60Hz ticks.
 * - attackSpeed: attacks/second.
 * - cooldownReduction, lifeSteal, tenacity, damage_reduction, slow, haste: 0..1 fractions.
 * - armorPen, magicPen: flat penetration values.
 */

export const SIM_TICK_RATE = 60;
export const SIM_DT = 1 / SIM_TICK_RATE;
export const MAX_HERO_LEVEL = 15;
export const MAX_ITEM_SLOTS = 6;
export const TOTAL_WAVES = 20;

/** Canonical XP required to advance from level `L` to `L + 1` (index 0 unused; Lv 15 = 0). */
export const CANONICAL_HERO_XP_TO_NEXT: readonly number[] = Object.freeze([
  0,
  140,
  200,
  270,
  350,
  440,
  540,
  650,
  770,
  900,
  1040,
  1190,
  1350,
  1520,
  1700,
  0,
]);

export type EntityId = number;
export type Tick = number;

export type CanonicalHeroId =
  | 'ironwall'
  | 'tidebreaker'
  | 'nightswallow'
  | 'starspark'
  | 'windplume'
  | 'lanternkeeper'
  | 'duskbell'
  | 'wayweaver';

export type HeroId = CanonicalHeroId | (string & {});
export type ItemId = string;

export interface Vec2 {
  x: number;
  y: number;
}

export type Team = 'ally' | 'enemy' | 'neutral';
export type LaneId = 'left' | 'mid' | 'right';
export type BattlefieldMapId = 'three_lane' | 'twin_altar';

export type BattlefieldMutatorId =
  | 'none'
  | 'swift_bounty'
  | 'fragile_fortress'
  | 'sky_siege'
  | 'blood_moon';

export type BattlefieldDoctrineArchetype = 'fortress' | 'hunter' | 'skirmish';

export type BattlefieldDoctrineId =
  | 'rapid_turrets'
  | 'fortify_craft'
  | 'beacon_resonance'
  | 'bounty_warrant'
  | 'grove_hunter'
  | 'quartermaster_rebate'
  | 'companion_protocol'
  | 'ult_aftershock'
  | 'woodland_ambush';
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
  | 'lantern'
  | 'bell'
  | 'compass';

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
  | 'taunt'
  | 'root'
  | 'stun'
  | 'slow'
  | 'silence'
  | 'shield'
  | 'damage_reduction'
  | 'invulnerable'
  | 'haste'
  | 'burn'
  | 'mark'
  | 'armor_shred'
  | 'mr_shred'
  | 'attack_speed_buff'
  | 'beast_buff';

export interface StatusEffect {
  id: string;
  kind: StatusEffectKind;
  sourceId: EntityId;
  remainingTicks: number;
  /** Semantic value: shield HP, slow/haste/DR/AS fraction (0..1), burn DPS, or flat shred. */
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
  radius?: number;
}

export interface HeroGrowthStats {
  hpPerLevel: number;
  manaPerLevel: number;
  attackDamagePerLevel: number;
  abilityPowerPerLevel?: number;
  hpRegenPerLevel?: number;
  manaRegenPerLevel?: number;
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
  /** Cooldown in seconds per skill rank (index 0 = rank 1). */
  cooldowns: readonly number[];
  /** Mana cost per skill rank (index 0 = rank 1). */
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
  // Derived hero combat stats
  hpRegen?: number;
  manaRegen?: number;
  cooldownReduction?: number;
  lifeSteal?: number;
  armorPen?: number;
  magicPen?: number;
  tenacity?: number;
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
  /**
   * When `alive === false`: `0` (or undefined) means destroyed & awaiting a prep-phase
   * `rebuild_tower` commission; `> 0` means under construction and auto-revives after that many waves.
   */
  towerRebuildWavesLeft?: number;
  // Boss / Beast fields
  bossId?: string;
}

export type DamageSourceKind = 'basic_attack' | 'skill' | 'dot' | 'other';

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
  sourceKind?: DamageSourceKind;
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
  /** Optional periodic damage per second applied to opposing units inside the zone. */
  dps?: number;
  /** Optional one-shot burst damage dealt when the zone expires (e.g. meteor strike). */
  detonateDamage?: number;
  detonateRootTicks?: number;
  damageType?: DamageType;
  slowMagnitude?: number;
}

export interface LaneWaypointMap {
  left: readonly Vec2[];
  mid: readonly Vec2[];
  right: readonly Vec2[];
}

export type AltarOwner = 'neutral' | 'ally' | 'enemy';

export interface SimAltarView {
  readonly pos: Readonly<Vec2>;
  readonly radius: number;
  readonly active: boolean;
  readonly control: number;
  readonly owner: AltarOwner;
  readonly contested: boolean;
}

export interface SimDoctrineOfferView {
  readonly wave: number;
  readonly options: readonly BattlefieldDoctrineId[];
}

export interface SimDoctrineStateView {
  readonly active: readonly BattlefieldDoctrineId[];
  readonly pendingOffer: SimDoctrineOfferView | null;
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
  /** Present on maps with a central Astral Altar (e.g. `twin_altar`); omitted on `three_lane` and M0. */
  readonly altar?: SimAltarView;
  /** Present in standard_three_lane once a mid-game doctrine offer or selection exists; omitted on M0 and W1-W5. */
  readonly doctrines?: SimDoctrineStateView;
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
  | { type: 'select_doctrine'; doctrineId: BattlefieldDoctrineId }
  | { type: 'start_wave_early' };

export interface ReplayFrame {
  tick: Tick;
  commands: SimCommand[];
}

export interface ReplayLog {
  seed: number;
  mode: 'm0_single_lane' | 'standard_three_lane';
  heroIds: readonly HeroId[];
  /** Optional initial companion lane assignments (standard_three_lane custom squads). */
  companionLanes?: readonly LaneId[];
  /** Optional match difficulty tier for non-default standard_three_lane runs. */
  difficulty?: 'easy' | 'normal' | 'hard';
  /** Optional battlefield map ID for non-default standard_three_lane runs. */
  mapId?: BattlefieldMapId;
  /** Optional battlefield mutator ID for non-default standard_three_lane runs. */
  mutator?: BattlefieldMutatorId;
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
  | {
      type: 'tower_rebuild_started';
      tick: Tick;
      towerId: EntityId;
      lane: LaneId;
      tier: TowerTier;
      wavesLeft: number;
      cost: number;
      pos: Vec2;
    }
  | {
      type: 'tower_rebuilt';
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
  | { type: 'doctrine_selected'; tick: Tick; wave: number; doctrineId: BattlefieldDoctrineId }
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
  sourceKind?: DamageSourceKind;
  /** Optional world-space origin of the impact (projectile vector, zone center, pre-dash cast point) for directional checks like Shield front DR. */
  originPos?: Vec2;
  /**
   * Optional flag marking a re-entrant `true`/`other` damage proc computed from pre-multiplier
   * base stats (e.g. Windplume E anti-air/siege `penDelta` or `woodland_ambush`), so
   * `SimWorld.applyDamage` still applies outgoing combat multipliers (`blood_moon`
   * `allyDamageMult`, Crown Shatter, `grove_hunter`, `ult_aftershock` shield mult) instead of
   * treating it as already-multiplied proportional bonus damage.
   */
  readonly isIndependentFlatProc?: boolean;
}

export interface SimContext {
  readonly world: SimWorldView;
  readonly rng: SeededRng;
  applyDamage(req: DamageRequest): number;
  applyHeal(sourceId: EntityId, targetId: EntityId, amount: number): number;
  /** Works on any living unit, including towers (e.g. shield, attack_speed_buff). */
  applyStatus(targetId: EntityId, effect: Omit<StatusEffect, 'id'>): void;
  /** Displaces a unit by delta (clamped to valid map bounds) for dashes, knockbacks, and pulls. Always provided by SimWorld. */
  displaceUnit?(unitId: EntityId, delta: Vec2): void;
  spawnProjectile(spec: Omit<ProjectileState, 'id'>): EntityId;
  spawnZone(spec: Omit<ZoneEffectState, 'id'>): EntityId;
  emitEvent(event: SimEvent): void;
  getUnit(id: EntityId): UnitState | undefined;
  getUnitsInRadius(pos: Vec2, radius: number, team?: Team): UnitState[];
  addGold(delta: number, reason: string): void;
}

export interface HeroModuleHooks {
  /** Optional match lifecycle hook called when a new SimWorld constructs, allowing stateful hook instances to reset cleanly before replay. */
  onMatchReset?(): void;
  getHeroDefinition?(heroId: HeroId): HeroDefinition | undefined;
  getItemDefinition?(itemId: ItemId): ItemDefinition | undefined;
  onHeroSkillCast?(
    ctx: SimContext,
    hero: UnitState,
    slot: SkillSlot,
    targetPos?: Vec2,
    targetId?: EntityId,
  ): boolean;
  /** Runs once per 60Hz tick per hero; may return SimCommands (e.g. companion AI decisions). */
  onHeroTick?(ctx: SimContext, hero: UnitState): SimCommand[] | void;
  onHeroKill?(ctx: SimContext, hero: UnitState, victim: UnitState, isLastHit: boolean): void;
  onHeroDamageDealt?(
    ctx: SimContext,
    hero: UnitState,
    target: UnitState,
    amount: number,
    damageType: DamageType,
    sourceKind?: DamageSourceKind,
  ): void;
  onHeroDamageTaken?(
    ctx: SimContext,
    hero: UnitState,
    source: UnitState | undefined,
    amount: number,
    damageType: DamageType,
  ): void;
  onWavePhaseChange?(ctx: SimContext, phase: GamePhase, wave: number): void;
  onBuyItem?(ctx: SimContext, hero: UnitState, itemId: ItemId): boolean;
  onSellItem?(ctx: SimContext, hero: UnitState, slotIndex: number): boolean;
}
