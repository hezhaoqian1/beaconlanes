import {
  getContractHeroDefinition,
  getContractItemDefinition,
} from '../../data/contractsAdapter';
import { getHeroDefinition } from '../../data/heroes';
import type {
  DamageSourceKind,
  DamageType,
  EntityId,
  HeroModuleHooks,
  ItemId,
  SimCommand,
  SimContext,
  SkillSlot,
  UnitState,
  Vec2,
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
  const syncedHeroLevels = new Map<EntityId, number>();
  let internalSkillOrProcDepth = 0;

  function resetAll(): void {
    windplumeStates.clear();
    ironwallStates.clear();
    tidebreakerStates.clear();
    nightswallowStates.clear();
    starsparkStates.clear();
    syncedHeroLevels.clear();
    internalSkillOrProcDepth = 0;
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

  function getRuntimeStatOptions(hero: UnitState): ComputeHeroStatsOptions | undefined {
    if (hero.heroId === 'windplume') {
      return getWindplumeStatOptions(windplumeStates.get(hero.id));
    }
    if (hero.heroId === 'tidebreaker') {
      return getTidebreakerStatOptions(hero);
    }
    return undefined;
  }

  function getHeroComputedCombatCaps(hero: UnitState): {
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
      getRuntimeStatOptions(hero),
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
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          return castWindplumeSkill(ctx, hero, slot, state, cdr, armorPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          return castIronwallSkill(ctx, hero, slot, state, cdr, armorPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          return castTidebreakerSkill(ctx, hero, slot, state, cdr, armorPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        const { cdr, armorPen, magicPen } = getHeroComputedCombatCaps(hero);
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
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          return castStarsparkSkill(ctx, hero, slot, state, cdr, magicPen, targetPos);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
      return false;
    },

    onHeroTick(ctx: SimContext, hero: UnitState): SimCommand[] | void {
      if (isCanonicalHeroId(hero.heroId)) {
        const curLevel = sanitizeHeroLevel(hero.level);
        if (syncedHeroLevels.get(hero.id) !== curLevel) {
          syncHeroUnitStats(hero, getRuntimeStatOptions(hero));
          syncedHeroLevels.set(hero.id, curLevel);
        }
      }
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        tickWindplume(ctx, hero, state);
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
          tickTidebreaker(ctx, hero, state);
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
      // Ignore re-entrant damage originating from hero skills or on-hit procs
      if (internalSkillOrProcDepth > 0 || !Number.isFinite(amount) || amount <= 0) {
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
        const { armorPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          onWindplumeBasicAttack(ctx, hero, target, state, armorPen);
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
        const { armorPen } = getHeroComputedCombatCaps(hero);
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
        const { magicPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          onNightswallowBasicAttack(ctx, hero, target, state, magicPen);
        } finally {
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
      if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero);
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
        syncHeroUnitStats(hero, getRuntimeStatOptions(hero));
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
      syncHeroUnitStats(hero, getRuntimeStatOptions(hero));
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
      syncHeroUnitStats(hero, getRuntimeStatOptions(hero));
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
      const { armorPen } = getHeroComputedCombatCaps(hero);
      internalSkillOrProcDepth += 1;
      try {
        return onWindplumeBasicAttack(ctx, hero, target, state, armorPen);
      } finally {
        internalSkillOrProcDepth -= 1;
      }
    },

    grantXp(hero, xpAmount, ctx) {
      const result = grantHeroXp(hero, xpAmount, ctx, getRuntimeStatOptions(hero));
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

    reset() {
      resetAll();
    },
  };
}
