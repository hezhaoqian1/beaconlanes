import {
  getContractHeroDefinition,
  getContractItemDefinition,
} from '../../data/contractsAdapter';
import { getHeroDefinition } from '../../data/heroes';
import {
  SIM_TICK_RATE,
  type DamageSourceKind,
  type DamageType,
  type EntityId,
  type HeroModuleHooks,
  type ItemId,
  type SimCommand,
  type SimContext,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../contracts';
import { buyItem, sellItem } from '../items/shop';
import {
  computeHeroStats,
  type ComputeHeroStatsOptions,
} from '../items/stats';
import { decideCompanionCommands } from './companionAi';
import {
  grantHeroXp,
  isCanonicalHeroId,
  sanitizeHeroLevel,
  syncHeroUnitStats,
  type GrantXpResult,
} from './leveling';
import {
  castIronwallSkill,
  createIronwallRuntimeState,
  onIronwallDamageTaken,
  snapshotIronwallRuntime,
  tickIronwall,
  type IronwallHudSnapshot,
  type IronwallRuntimeState,
} from './ironwall';
import {
  LANTERNKEEPER_MARK_ALLY_DMG_AMP,
  castLanternkeeperSkill,
  createLanternkeeperRuntimeState,
  isMarkedByLanternkeeper,
  onLanternkeeperBasicAttack,
  recordEternalBlockedDamage,
  snapshotLanternkeeperRuntime,
  tickLanternkeeper,
  type LanternkeeperHudSnapshot,
  type LanternkeeperRuntimeState,
} from './lanternkeeper';
import {
  castNightswallowSkill,
  createNightswallowRuntimeState,
  onNightswallowBasicAttack,
  onNightswallowDamageTaken,
  onNightswallowKill,
  snapshotNightswallowRuntime,
  tickNightswallow,
  type NightswallowHudSnapshot,
  type NightswallowRuntimeState,
} from './nightswallow';
import {
  castStarsparkSkill,
  createStarsparkRuntimeState,
  onStarsparkVictimDied,
  snapshotStarsparkRuntime,
  tickStarspark,
  type StarsparkHudSnapshot,
  type StarsparkRuntimeState,
} from './starspark';
import {
  castTidebreakerSkill,
  createTidebreakerRuntimeState,
  getTidebreakerStatOptions,
  onTidebreakerBasicAttack,
  onTidebreakerDamageTaken,
  snapshotTidebreakerRuntime,
  tickTidebreaker,
  type TidebreakerHudSnapshot,
  type TidebreakerRuntimeState,
} from './tidebreaker';
import {
  castWindplumeSkill,
  createWindplumeRuntimeState,
  getWindplumeStatOptions,
  onWindplumeBasicAttack,
  snapshotWindplumeRuntime,
  tickWindplume,
  type WindplumeBasicAttackOutcome,
  type WindplumeHudSnapshot,
  type WindplumeRuntimeState,
} from './windplume';

export interface HeroSystem {
  readonly hooks: HeroModuleHooks;
  onHeroBasicAttack(
    ctx: SimContext,
    hero: UnitState,
    target: UnitState,
  ): WindplumeBasicAttackOutcome | undefined;
  grantXp(
    hero: UnitState,
    xpAmount: number,
    ctx?: Pick<SimContext, 'world' | 'emitEvent'>,
  ): GrantXpResult;
  getWindplumeSnapshot(heroId: EntityId): WindplumeHudSnapshot;
  getIronwallSnapshot(heroId: EntityId): IronwallHudSnapshot;
  getTidebreakerSnapshot(heroId: EntityId, hero?: UnitState): TidebreakerHudSnapshot;
  getNightswallowSnapshot(heroId: EntityId, currentTick?: number): NightswallowHudSnapshot;
  getStarsparkSnapshot(heroId: EntityId, currentTick?: number): StarsparkHudSnapshot;
  getLanternkeeperSnapshot(heroId: EntityId, currentTick?: number): LanternkeeperHudSnapshot;
  reset(): void;
}

/**
 * 创建可注入战场模拟器 (SimWorld) 的英雄模块实例。
 * 隔离运行态 Map，兼容 contracts.ts v1.3 的 onMatchReset / sourceKind / originPos / onHeroDamageDealt / onHeroDamageTaken / displaceUnit / onHeroKill 生命周期。
 */
export function createHeroSystem(): HeroSystem {
  const windplumeStates = new Map<EntityId, WindplumeRuntimeState>();
  const ironwallStates = new Map<EntityId, IronwallRuntimeState>();
  const tidebreakerStates = new Map<EntityId, TidebreakerRuntimeState>();
  const nightswallowStates = new Map<EntityId, NightswallowRuntimeState>();
  const starsparkStates = new Map<EntityId, StarsparkRuntimeState>();
  const lanternkeeperStates = new Map<EntityId, LanternkeeperRuntimeState>();
  const syncedHeroLevels = new Map<EntityId, number>();
  const heroLastCombatTick = new Map<EntityId, number>();
  const heroLastOocTier = new Map<EntityId, number>();
  const heroLastBelowHalfHp = new Map<EntityId, boolean>();
  let internalSkillOrProcDepth = 0;
  let lanternAmpDepth = 0;

  function resetAll(): void {
    windplumeStates.clear();
    ironwallStates.clear();
    tidebreakerStates.clear();
    nightswallowStates.clear();
    starsparkStates.clear();
    lanternkeeperStates.clear();
    syncedHeroLevels.clear();
    heroLastCombatTick.clear();
    heroLastOocTier.clear();
    heroLastBelowHalfHp.clear();
    internalSkillOrProcDepth = 0;
    lanternAmpDepth = 0;
  }

  function getOrCreateWindplumeState(heroId: EntityId): WindplumeRuntimeState {
    let state = windplumeStates.get(heroId);
    if (!state) {
      state = createWindplumeRuntimeState();
      windplumeStates.set(heroId, state);
    }
    return state;
  }

  function getOrCreateIronwallState(heroId: EntityId): IronwallRuntimeState {
    let state = ironwallStates.get(heroId);
    if (!state) {
      state = createIronwallRuntimeState();
      ironwallStates.set(heroId, state);
    }
    return state;
  }

  function getOrCreateTidebreakerState(heroId: EntityId): TidebreakerRuntimeState {
    let state = tidebreakerStates.get(heroId);
    if (!state) {
      state = createTidebreakerRuntimeState();
      tidebreakerStates.set(heroId, state);
    }
    return state;
  }

  function getOrCreateNightswallowState(heroId: EntityId): NightswallowRuntimeState {
    let state = nightswallowStates.get(heroId);
    if (!state) {
      state = createNightswallowRuntimeState();
      nightswallowStates.set(heroId, state);
    }
    return state;
  }

  function getOrCreateStarsparkState(heroId: EntityId): StarsparkRuntimeState {
    let state = starsparkStates.get(heroId);
    if (!state) {
      state = createStarsparkRuntimeState();
      starsparkStates.set(heroId, state);
    }
    return state;
  }

  function getOrCreateLanternkeeperState(heroId: EntityId): LanternkeeperRuntimeState {
    let state = lanternkeeperStates.get(heroId);
    if (!state) {
      state = createLanternkeeperRuntimeState();
      lanternkeeperStates.set(heroId, state);
    }
    return state;
  }

  function hasAlliedLanternMark(ctx: SimContext, allyTeam: UnitState['team'], targetId: EntityId): boolean {
    for (const [lkId, lkState] of lanternkeeperStates) {
      if (!isMarkedByLanternkeeper(lkState, targetId, ctx.world.tick)) {
        continue;
      }
      const lkUnit = ctx.getUnit(lkId);
      if (!lkUnit || lkUnit.team === allyTeam) {
        return true;
      }
    }
    return false;
  }

  const OUT_OF_COMBAT_GRACE_SECONDS = 2;

  function getBaseReactiveStatOptions(
    hero: UnitState,
    currentTick?: number,
  ): ComputeHeroStatsOptions {
    const maxHp = Number.isFinite(hero.maxHp) && hero.maxHp > 0 ? hero.maxHp : 1;
    const hp = Number.isFinite(hero.hp) ? Math.max(0, Math.min(maxHp, hero.hp)) : maxHp;
    const currentHpRatio = hero.alive ? hp / maxHp : 1;
    if (typeof currentTick !== 'number' || !Number.isFinite(currentTick)) {
      return {
        currentHpRatio,
        outOfCombat: false,
        outOfCombatSeconds: 0,
      };
    }
    const lastCombat = heroLastCombatTick.get(hero.id);
    const rawOocSeconds =
      lastCombat === undefined ? 10 : Math.max(0, (currentTick - lastCombat) / SIM_TICK_RATE);
    if (!hero.alive || rawOocSeconds < OUT_OF_COMBAT_GRACE_SECONDS) {
      return {
        currentHpRatio,
        outOfCombat: false,
        outOfCombatSeconds: 0,
      };
    }
    return {
      currentHpRatio,
      outOfCombatSeconds: rawOocSeconds,
    };
  }

  function getRuntimeStatOptions(
    hero: UnitState,
    currentTick?: number,
  ): ComputeHeroStatsOptions {
    let baseOpts: ComputeHeroStatsOptions = getBaseReactiveStatOptions(hero, currentTick);
    if (hero.heroId === 'windplume') {
      baseOpts = {
        ...baseOpts,
        ...getWindplumeStatOptions(windplumeStates.get(hero.id)),
      };
    } else if (hero.heroId === 'tidebreaker') {
      baseOpts = {
        ...baseOpts,
        ...getTidebreakerStatOptions(hero),
      };
    }
    return baseOpts;
  }

  function getHeroComputedCombatCaps(
    hero: UnitState,
    currentTick?: number,
  ): {
    cdr: number;
    armorPen: number;
    magicPen: number;
  } {
    if (!isCanonicalHeroId(hero.heroId)) {
      return { cdr: 0, armorPen: 0, magicPen: 0 };
    }
    const def = getHeroDefinition(hero.heroId);
    const stats = computeHeroStats(
      def,
      sanitizeHeroLevel(hero.level),
      hero.items ?? [],
      getRuntimeStatOptions(hero, currentTick),
    );
    return {
      cdr: stats.cdr,
      armorPen: stats.armorPen,
      magicPen: stats.magicPen,
    };
  }

  const hooks: HeroModuleHooks = {
    onMatchReset() {
      resetAll();
    },

    getHeroDefinition(heroId) {
      return getContractHeroDefinition(heroId);
    },

    getItemDefinition(itemId) {
      return getContractItemDefinition(itemId);
    },

    onHeroSkillCast(
      ctx: SimContext,
      hero: UnitState,
      slot: SkillSlot,
      targetPos?: Vec2,
      targetId?: EntityId,
    ): boolean {
      const nowTick = ctx.world.tick;
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero, nowTick);
        const reactiveOpts = getBaseReactiveStatOptions(hero, nowTick);
        internalSkillOrProcDepth += 1;
        try {
          return castWindplumeSkill(ctx, hero, slot, state, cdr, armorPen, targetPos, reactiveOpts);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        try {
          return castIronwallSkill(ctx, hero, slot, state, cdr, armorPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        try {
          return castTidebreakerSkill(ctx, hero, slot, state, cdr, armorPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        const { cdr, armorPen, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        try {
          return castNightswallowSkill(
            ctx,
            hero,
            slot,
            state,
            cdr,
            armorPen,
            magicPen,
            targetPos,
            targetId,
          );
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'starspark') {
        const state = getOrCreateStarsparkState(hero.id);
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        try {
          return castStarsparkSkill(ctx, hero, slot, state, cdr, magicPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'lanternkeeper') {
        const state = getOrCreateLanternkeeperState(hero.id);
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        try {
          return castLanternkeeperSkill(
            ctx,
            hero,
            slot,
            state,
            cdr,
            magicPen,
            targetPos,
            targetId,
          );
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      return false;
    },

    onHeroTick(ctx: SimContext, hero: UnitState): SimCommand[] | void {
      const nowTick = ctx.world.tick;
      const runtimeOpts = isCanonicalHeroId(hero.heroId)
        ? getRuntimeStatOptions(hero, nowTick)
        : undefined;
      if (isCanonicalHeroId(hero.heroId)) {
        const curLevel = sanitizeHeroLevel(hero.level);
        const lastCombat = heroLastCombatTick.get(hero.id);
        const oocSeconds =
          lastCombat === undefined ? 10 : Math.max(0, (nowTick - lastCombat) / SIM_TICK_RATE);
        const oocTier =
          !hero.alive || oocSeconds < OUT_OF_COMBAT_GRACE_SECONDS
            ? 0
            : oocSeconds >= 3
              ? 2
              : 1;
        const isBelowHalf =
          hero.alive && hero.maxHp > 0 && hero.hp / hero.maxHp < 0.5;
        const hasReactiveItem = Boolean(
          hero.items &&
            hero.items.some(
              (id) =>
                id === 'crimson_cleaver' ||
                id === 'strider_greaves' ||
                id === 'starstep_boots' ||
                id === 'steadfast_treads',
            ),
        );
        const needsSync =
          syncedHeroLevels.get(hero.id) !== curLevel ||
          (hasReactiveItem &&
            (heroLastOocTier.get(hero.id) !== oocTier ||
              heroLastBelowHalfHp.get(hero.id) !== isBelowHalf));
        if (needsSync) {
          syncHeroUnitStats(hero, runtimeOpts);
          syncedHeroLevels.set(hero.id, curLevel);
          heroLastOocTier.set(hero.id, oocTier);
          heroLastBelowHalfHp.set(hero.id, isBelowHalf);
        }
      }
      const baseReactiveOpts = isCanonicalHeroId(hero.heroId)
        ? getBaseReactiveStatOptions(hero, nowTick)
        : undefined;
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        tickWindplume(ctx, hero, state, baseReactiveOpts);
      } else if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickIronwall(ctx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickTidebreaker(ctx, hero, state, baseReactiveOpts);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        tickNightswallow(ctx, hero, state);
      } else if (hero.heroId === 'starspark') {
        const state = getOrCreateStarsparkState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickStarspark(ctx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'lanternkeeper') {
        const state = getOrCreateLanternkeeperState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickLanternkeeper(ctx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (!hero.isPlayer && hero.alive) {
        return decideCompanionCommands(ctx, hero);
      }
      return undefined;
    },

    onHeroDamageDealt(
      ctx: SimContext,
      hero: UnitState,
      target: UnitState,
      amount: number,
      damageType: DamageType,
      sourceKind?: DamageSourceKind,
    ): void {
      if (!Number.isFinite(amount) || amount <= 0) {
        return;
      }
      heroLastCombatTick.set(hero.id, ctx.world.tick);

      // Team-wide +8% damage amplification on enemies carrying Lanternkeeper's「守望余辉」mark.
      // Because `amount` is already post-mitigation `totalDealt`, emit the 8% amp as true damage
      // so it is never double-mitigated by target MR or Shield-minion front reduction!
      const targetAlreadyLanternMarked =
        lanternAmpDepth === 0 &&
        target.team !== hero.team &&
        target.alive &&
        target.hp > 0 &&
        hasAlliedLanternMark(ctx, hero.team, target.id);
      if (targetAlreadyLanternMarked) {
        lanternAmpDepth += 1;
        internalSkillOrProcDepth += 1;
        try {
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: amount * LANTERNKEEPER_MARK_ALLY_DMG_AMP,
            damageType: 'true',
            sourceKind: 'other',
            originPos: { x: hero.pos.x, y: hero.pos.y },
          });
        } finally {
          internalSkillOrProcDepth -= 1;
          lanternAmpDepth -= 1;
        }
      }

      // Ignore re-entrant damage originating from hero skills or on-hit procs
      if (internalSkillOrProcDepth > 0) {
        return;
      }
      const isBasicAttack = sourceKind === undefined || sourceKind === 'basic_attack';
      if (
        isBasicAttack &&
        hero.heroId === 'windplume' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateWindplumeState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        const reactiveOpts = getBaseReactiveStatOptions(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onWindplumeBasicAttack(ctx, hero, target, state, armorPen, reactiveOpts);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isBasicAttack &&
        hero.heroId === 'tidebreaker' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateTidebreakerState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onTidebreakerBasicAttack(ctx, hero, target, state, armorPen);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isBasicAttack &&
        hero.heroId === 'nightswallow' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateNightswallowState(hero.id);
        const { magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onNightswallowBasicAttack(ctx, hero, target, state, magicPen);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isBasicAttack &&
        hero.heroId === 'lanternkeeper' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateLanternkeeperState(hero.id);
        const { magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        lanternAmpDepth += 1;
        try {
          onLanternkeeperBasicAttack(ctx, hero, target, state, magicPen);
        } finally {
          lanternAmpDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      }
    },

    onHeroDamageTaken(
      ctx: SimContext,
      hero: UnitState,
      source: UnitState | undefined,
      amount: number,
    ): void {
      if (!Number.isFinite(amount) || amount <= 0) {
        return;
      }
      heroLastCombatTick.set(hero.id, ctx.world.tick);

      // Record blocked damage for any active Lanternkeeper R「不灭长明」invulnerability on this ally hero,
      // and return early so invulnerable heroes do not double-dip on rock stacks or stance damage storage.
      if (hero.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
        for (const lkState of lanternkeeperStates.values()) {
          recordEternalBlockedDamage(lkState, hero.id, amount);
        }
        return;
      }

      if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onIronwallDamageTaken(ctx, hero, source, amount, state, armorPen);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        onTidebreakerDamageTaken(ctx, hero, source, amount, state);
      } else if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        onNightswallowDamageTaken(ctx, hero, amount, state);
      }
    },

    onHeroKill(
      ctx: SimContext,
      hero: UnitState,
      victim: UnitState,
      isLastHit: boolean,
    ): void {
      // SimWorld already awards XP in handleUnitDeath before calling onHeroKill;
      // only the killing blow (isLastHit) triggers Nightswallow's marked-kill W reset + mana refund.
      if (hero.heroId === 'nightswallow' && isLastHit) {
        const state = getOrCreateNightswallowState(hero.id);
        onNightswallowKill(ctx, hero, victim, state);
      } else if (hero.heroId === 'starspark') {
        const state = getOrCreateStarsparkState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          onStarsparkVictimDied(ctx, hero, victim, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (isCanonicalHeroId(hero.heroId)) {
        syncHeroUnitStats(hero, getRuntimeStatOptions(hero, ctx.world.tick));
        syncedHeroLevels.set(hero.id, sanitizeHeroLevel(hero.level));
      }
    },

    onBuyItem(ctx: SimContext, hero: UnitState, itemId: ItemId): boolean {
      const currentItems = hero.items ?? [];
      const { economy } = ctx.world;
      const res = buyItem(
        {
          gold: economy.gold,
          totalEarned: economy.totalEarned,
          totalSpent: 0,
          lastInterest: economy.lastWaveInterest,
          inventory: [...currentItems],
        },
        itemId,
      );
      if (!res.ok) {
        return false;
      }
      if (res.netCost > 0) {
        ctx.addGold(-res.netCost, `buy_item:${itemId}`);
      }
      hero.items = [...res.economy.inventory];
      syncHeroUnitStats(hero, getRuntimeStatOptions(hero, ctx.world.tick));
      heroLastOocTier.delete(hero.id);
      heroLastBelowHalfHp.delete(hero.id);
      return true;
    },

    onSellItem(ctx: SimContext, hero: UnitState, slotIndex: number): boolean {
      const currentItems = hero.items ?? [];
      const { economy } = ctx.world;
      const res = sellItem(
        {
          gold: economy.gold,
          totalEarned: economy.totalEarned,
          totalSpent: 0,
          lastInterest: economy.lastWaveInterest,
          inventory: [...currentItems],
        },
        slotIndex,
      );
      if (!res.ok) {
        return false;
      }
      if (res.refund > 0) {
        ctx.addGold(res.refund, `sell_item:${res.soldItemId ?? slotIndex}`);
      }
      hero.items = [...res.economy.inventory];
      syncHeroUnitStats(hero, getRuntimeStatOptions(hero, ctx.world.tick));
      heroLastOocTier.delete(hero.id);
      heroLastBelowHalfHp.delete(hero.id);
      return true;
    },
  };

  return {
    hooks,

    onHeroBasicAttack(ctx, hero, target) {
      if (hero.heroId !== 'windplume') {
        return undefined;
      }
      const state = getOrCreateWindplumeState(hero.id);
      const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
      const reactiveOpts = getBaseReactiveStatOptions(hero, ctx.world.tick);
      internalSkillOrProcDepth += 1;
      try {
        return onWindplumeBasicAttack(ctx, hero, target, state, armorPen, reactiveOpts);
      } finally {
        internalSkillOrProcDepth -= 1;
      }
    },

    grantXp(hero, xpAmount, ctx) {
      const result = grantHeroXp(hero, xpAmount, ctx, getRuntimeStatOptions(hero, ctx?.world.tick));
      if (result.leveledUp && isCanonicalHeroId(hero.heroId)) {
        syncedHeroLevels.set(hero.id, sanitizeHeroLevel(hero.level));
      }
      return result;
    },

    getWindplumeSnapshot(heroId) {
      return snapshotWindplumeRuntime(windplumeStates.get(heroId));
    },

    getIronwallSnapshot(heroId) {
      return snapshotIronwallRuntime(ironwallStates.get(heroId));
    },

    getTidebreakerSnapshot(heroId, hero) {
      return snapshotTidebreakerRuntime(hero, tidebreakerStates.get(heroId));
    },

    getNightswallowSnapshot(heroId, currentTick) {
      return snapshotNightswallowRuntime(nightswallowStates.get(heroId), currentTick);
    },

    getStarsparkSnapshot(heroId, currentTick) {
      return snapshotStarsparkRuntime(starsparkStates.get(heroId), currentTick);
    },

    getLanternkeeperSnapshot(heroId, currentTick) {
      return snapshotLanternkeeperRuntime(heroId, lanternkeeperStates.get(heroId), currentTick);
    },

    reset() {
      resetAll();
    },
  };
}
