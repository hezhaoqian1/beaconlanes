import {
  getContractHeroDefinition,
  getContractItemDefinition,
} from '../../data/contractsAdapter';
import { getHeroDefinition } from '../../data/heroes';
import type {
  DamageType,
  EntityId,
  HeroModuleHooks,
  ItemId,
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
import {
  grantHeroXp,
  isCanonicalHeroId,
  sanitizeHeroLevel,
  syncHeroUnitStats,
  type GrantXpResult,
} from './leveling';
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
  reset(): void;
}

/**
 * 创建可注入战场模拟器 (SimWorld) 的英雄模块实例。
 * 隔离运行态 Map，兼容 contracts.ts v1.1 的 onHeroDamageDealt / displaceUnit / onHeroKill 生命周期。
 */
export function createHeroSystem(): HeroSystem {
  const windplumeStates = new Map<EntityId, WindplumeRuntimeState>();
  let internalSkillOrProcDepth = 0;

  function getOrCreateWindplumeState(heroId: EntityId): WindplumeRuntimeState {
    let state = windplumeStates.get(heroId);
    if (!state) {
      state = createWindplumeRuntimeState();
      windplumeStates.set(heroId, state);
    }
    return state;
  }

  function getRuntimeStatOptions(hero: UnitState): ComputeHeroStatsOptions | undefined {
    if (hero.heroId === 'windplume') {
      return getWindplumeStatOptions(windplumeStates.get(hero.id));
    }
    return undefined;
  }

  function getHeroComputedCombatCaps(hero: UnitState): {
    cdr: number;
    armorPen: number;
  } {
    if (!isCanonicalHeroId(hero.heroId)) {
      return { cdr: 0, armorPen: 0 };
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
    };
  }

  const hooks: HeroModuleHooks = {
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
      return false;
    },

    onHeroTick(ctx: SimContext, hero: UnitState): void {
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        tickWindplume(ctx, hero, state);
      }
    },

    onHeroDamageDealt(
      ctx: SimContext,
      hero: UnitState,
      target: UnitState,
      amount: number,
      damageType: DamageType,
    ): void {
      // Ignore re-entrant damage originating from hero skills or on-hit procs
      if (internalSkillOrProcDepth > 0 || !Number.isFinite(amount) || amount <= 0) {
        return;
      }
      if (hero.heroId === 'windplume' && damageType === 'physical' && target.team !== hero.team) {
        const state = getOrCreateWindplumeState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero);
        internalSkillOrProcDepth += 1;
        try {
          onWindplumeBasicAttack(ctx, hero, target, state, armorPen);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }
    },

    onHeroKill(
      _ctx: SimContext,
      hero: UnitState,
    ): void {
      // SimWorld already awards XP in handleUnitDeath before calling onHeroKill;
      // re-sync full milestone skillRanks & derived hero stats without double-granting XP.
      if (isCanonicalHeroId(hero.heroId)) {
        syncHeroUnitStats(hero, getRuntimeStatOptions(hero));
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
      return grantHeroXp(hero, xpAmount, ctx, getRuntimeStatOptions(hero));
    },

    getWindplumeSnapshot(heroId) {
      return snapshotWindplumeRuntime(windplumeStates.get(heroId));
    },

    reset() {
      windplumeStates.clear();
      internalSkillOrProcDepth = 0;
    },
  };
}
