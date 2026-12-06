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
  applySiegeBreakerBonusForAttackDelta,
  createItemPassivesRuntimeState,
  estimatePreHitTargetHpRatio,
  getTotalShieldAmount,
  flushShatterResistFallbacks,
  hasAnyRuntimeItemPassive,
  heroHasItemPassive,
  onItemPassiveDamageDealt,
  onItemPassiveDamageTaken,
  onItemPassiveInventoryChanged,
  onItemPassiveSkillCast,
  onItemPassiveTick,
  resetItemPassivesRuntimeState,
  snapshotHeroItemPassives,
  syncItemPassivesBeforeHeroTick,
  syncItemPassivesBeforeSkillCast,
  syncTargetShieldCache,
  wrapContextWithItemPassives,
  type ItemPassivesHudSnapshot,
} from '../items/passives';

export type { ItemPassivesHudSnapshot };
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
  castDuskbellSkill,
  createDuskbellRuntimeState,
  onDuskbellBasicAttack,
  onDuskbellDamageTaken,
  snapshotDuskbellRuntime,
  tickDuskbell,
  type DuskbellHudSnapshot,
  type DuskbellRuntimeState,
} from './duskbell';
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
  castWayweaverSkill,
  createWayweaverRuntimeState,
  flushWayweaverPendingFallbacks,
  getWayweaverStatOptions,
  onWayweaverBasicAttack,
  snapshotWayweaverRuntime,
  tickWayweaver,
  type WayweaverHudSnapshot,
  type WayweaverRuntimeState,
} from './wayweaver';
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
  getDuskbellSnapshot(heroId: EntityId): DuskbellHudSnapshot;
  getWayweaverSnapshot(heroId: EntityId, heroAlive?: boolean): WayweaverHudSnapshot;
  getItemPassivesSnapshot(
    hero: Pick<UnitState, 'id' | 'items' | 'alive'> | undefined,
    currentTick: number,
  ): ItemPassivesHudSnapshot;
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
  const duskbellStates = new Map<EntityId, DuskbellRuntimeState>();
  const wayweaverStates = new Map<EntityId, WayweaverRuntimeState>();
  const syncedHeroLevels = new Map<EntityId, number>();
  const heroLastCombatTick = new Map<EntityId, number>();
  const heroLastOocTier = new Map<EntityId, number>();
  const heroLastBelowHalfHp = new Map<EntityId, boolean>();
  const itemPassivesState = createItemPassivesRuntimeState();
  let internalSkillOrProcDepth = 0;
  let skillCastDepth = 0;
  let itemProcDepth = 0;
  let lanternAmpDepth = 0;

  function resetAll(): void {
    windplumeStates.clear();
    ironwallStates.clear();
    tidebreakerStates.clear();
    nightswallowStates.clear();
    starsparkStates.clear();
    lanternkeeperStates.clear();
    duskbellStates.clear();
    wayweaverStates.clear();
    syncedHeroLevels.clear();
    heroLastCombatTick.clear();
    heroLastOocTier.clear();
    heroLastBelowHalfHp.clear();
    resetItemPassivesRuntimeState(itemPassivesState);
    internalSkillOrProcDepth = 0;
    skillCastDepth = 0;
    itemProcDepth = 0;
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

  function getOrCreateDuskbellState(heroId: EntityId): DuskbellRuntimeState {
    let state = duskbellStates.get(heroId);
    if (!state) {
      state = createDuskbellRuntimeState();
      duskbellStates.set(heroId, state);
    }
    return state;
  }

  function getOrCreateWayweaverState(heroId: EntityId): WayweaverRuntimeState {
    let state = wayweaverStates.get(heroId);
    if (!state) {
      state = createWayweaverRuntimeState();
      wayweaverStates.set(heroId, state);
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
    } else if (hero.heroId === 'wayweaver') {
      baseOpts = {
        ...baseOpts,
        ...getWayweaverStatOptions(wayweaverStates.get(hero.id)),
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
      return {
        cdr: Number.isFinite(hero.cooldownReduction) ? Math.max(0, hero.cooldownReduction!) : 0,
        armorPen: Number.isFinite(hero.armorPen) ? Math.max(0, hero.armorPen!) : 0,
        magicPen: Number.isFinite(hero.magicPen) ? Math.max(0, hero.magicPen!) : 0,
      };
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

  function triggerSiegeBreakerForBasicAttackDelta(
    ctx: SimContext,
    hero: UnitState,
    deltaTargetId: EntityId,
    fallbackTarget: UnitState,
    dealt: number,
    targetHadShield: boolean,
  ): void {
    if (
      itemProcDepth > 0 ||
      lanternAmpDepth > 0 ||
      !Number.isFinite(dealt) ||
      dealt <= 0 ||
      !heroHasItemPassive(hero, 'siege_breaker')
    ) {
      return;
    }
    const liveHero = ctx.getUnit(hero.id) ?? hero;
    const liveTarget = ctx.getUnit(deltaTargetId) ?? fallbackTarget;
    itemProcDepth += 1;
    internalSkillOrProcDepth += 1;
    lanternAmpDepth += 1;
    try {
      applySiegeBreakerBonusForAttackDelta(
        ctx,
        liveHero,
        liveTarget,
        dealt,
        itemPassivesState,
        { targetHadShield },
      );
    } finally {
      lanternAmpDepth -= 1;
      internalSkillOrProcDepth -= 1;
      itemProcDepth -= 1;
    }
  }

  function syncHeroStatsIfNeeded(hero: UnitState, nowTick: number, onlyIfTracked = false): void {
    if (!isCanonicalHeroId(hero.heroId)) {
      return;
    }
    const trackedLevel = syncedHeroLevels.get(hero.id);
    if (onlyIfTracked && trackedLevel === undefined) {
      return;
    }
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
    const isBelowHalf = hero.alive && hero.maxHp > 0 && hero.hp / hero.maxHp < 0.5;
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
      trackedLevel !== curLevel ||
      (hasReactiveItem &&
        (heroLastOocTier.get(hero.id) !== oocTier ||
          heroLastBelowHalfHp.get(hero.id) !== isBelowHalf));
    if (needsSync) {
      const runtimeOpts = getRuntimeStatOptions(hero, nowTick);
      syncHeroUnitStats(hero, runtimeOpts);
      syncedHeroLevels.set(hero.id, curLevel);
      heroLastOocTier.set(hero.id, oocTier);
      heroLastBelowHalfHp.set(hero.id, isBelowHalf);
    }
  }

  function flushPendingFallbacks(ctx: SimContext): void {
    if (itemPassivesState.shatterResistFallbackByTarget.size > 0) {
      flushShatterResistFallbacks(ctx, itemPassivesState);
    }
    for (const [wwHeroId, wwState] of wayweaverStates) {
      if (wwState.pendingFallbacks.size > 0) {
        flushWayweaverPendingFallbacks(ctx, wwHeroId, wwState);
      }
    }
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
      syncHeroStatsIfNeeded(hero, nowTick, true);
      flushPendingFallbacks(ctx);
      if (heroHasItemPassive(hero, 'siege_breaker') || heroHasItemPassive(hero, 'ambush_edge')) {
        syncItemPassivesBeforeSkillCast(ctx, hero, itemPassivesState);
      }
      const skillCtx = wrapContextWithItemPassives(ctx, hero, itemPassivesState);
      let casted = false;
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero, nowTick);
        const reactiveOpts = getBaseReactiveStatOptions(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castWindplumeSkill(
            skillCtx,
            hero,
            slot,
            state,
            cdr,
            armorPen,
            targetPos,
            reactiveOpts,
          );
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castIronwallSkill(skillCtx, hero, slot, state, cdr, armorPen, targetPos);
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        const { cdr, armorPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castTidebreakerSkill(
            skillCtx,
            hero,
            slot,
            state,
            cdr,
            armorPen,
            targetPos,
            (mutatedTarget) => {
              syncTargetShieldCache(itemPassivesState, mutatedTarget);
            },
          );
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        const { cdr, armorPen, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castNightswallowSkill(
            skillCtx,
            hero,
            slot,
            state,
            cdr,
            armorPen,
            magicPen,
            targetPos,
            targetId,
            {
              runWithoutItemProcs: (fn) => {
                itemProcDepth += 1;
                try {
                  return fn();
                } finally {
                  itemProcDepth -= 1;
                }
              },
              runWithoutAmplifiers: (fn) => {
                itemProcDepth += 1;
                lanternAmpDepth += 1;
                try {
                  return fn();
                } finally {
                  lanternAmpDepth -= 1;
                  itemProcDepth -= 1;
                }
              },
            },
          );
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'starspark') {
        const state = getOrCreateStarsparkState(hero.id);
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castStarsparkSkill(skillCtx, hero, slot, state, cdr, magicPen, targetPos);
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'lanternkeeper') {
        const state = getOrCreateLanternkeeperState(hero.id);
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castLanternkeeperSkill(
            skillCtx,
            hero,
            slot,
            state,
            cdr,
            magicPen,
            targetPos,
            targetId,
          );
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'duskbell') {
        const state = getOrCreateDuskbellState(hero.id);
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castDuskbellSkill(skillCtx, hero, slot, state, cdr, magicPen, targetPos);
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'wayweaver') {
        const state = getOrCreateWayweaverState(hero.id);
        const { cdr, magicPen } = getHeroComputedCombatCaps(hero, nowTick);
        const reactiveOpts = getBaseReactiveStatOptions(hero, nowTick);
        internalSkillOrProcDepth += 1;
        skillCastDepth += 1;
        try {
          casted = castWayweaverSkill(
            skillCtx,
            hero,
            slot,
            state,
            targetPos,
            cdr,
            magicPen,
            reactiveOpts,
          );
        } finally {
          skillCastDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      }
      if (casted) {
        onItemPassiveSkillCast(skillCtx, hero, itemPassivesState);
      }
      return casted;
    },

    onHeroTick(ctx: SimContext, hero: UnitState): SimCommand[] | void {
      const nowTick = ctx.world.tick;
      syncHeroStatsIfNeeded(hero, nowTick, false);
      flushPendingFallbacks(ctx);
      const baseReactiveOpts = isCanonicalHeroId(hero.heroId)
        ? getBaseReactiveStatOptions(hero, nowTick)
        : undefined;
      const tickCtx = wrapContextWithItemPassives(ctx, hero, itemPassivesState);
      if (heroHasItemPassive(hero, 'siege_breaker') || heroHasItemPassive(hero, 'ambush_edge')) {
        syncItemPassivesBeforeHeroTick(ctx, hero, itemPassivesState);
      }
      if (hero.heroId === 'windplume') {
        const state = getOrCreateWindplumeState(hero.id);
        tickWindplume(tickCtx, hero, state, baseReactiveOpts);
      } else if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickIronwall(tickCtx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickTidebreaker(tickCtx, hero, state, baseReactiveOpts);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        tickNightswallow(tickCtx, hero, state);
      } else if (hero.heroId === 'starspark') {
        const state = getOrCreateStarsparkState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickStarspark(tickCtx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'lanternkeeper') {
        const state = getOrCreateLanternkeeperState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickLanternkeeper(tickCtx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'duskbell') {
        const state = getOrCreateDuskbellState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickDuskbell(tickCtx, hero, state);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'wayweaver') {
        const state = getOrCreateWayweaverState(hero.id);
        internalSkillOrProcDepth += 1;
        try {
          tickWayweaver(tickCtx, hero, state, baseReactiveOpts);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      }

      if (
        hasAnyRuntimeItemPassive(hero) ||
        itemPassivesState.attackSpeedSlows.size > 0 ||
        itemPassivesState.shatterResistFallbackByTarget.size > 0 ||
        itemPassivesState.perHero.has(hero.id)
      ) {
        const magicPen = heroHasItemPassive(hero, 'cinder_aura')
          ? getHeroComputedCombatCaps(hero, nowTick).magicPen
          : 0;
        itemProcDepth += 1;
        internalSkillOrProcDepth += 1;
        lanternAmpDepth += 1;
        try {
          onItemPassiveTick(tickCtx, hero, itemPassivesState, magicPen);
        } finally {
          lanternAmpDepth -= 1;
          internalSkillOrProcDepth -= 1;
          itemProcDepth -= 1;
        }
      }

      if (!hero.isPlayer && hero.alive) {
        const tidebreakerQ2Ready =
          hero.heroId === 'tidebreaker'
            ? (tidebreakerStates.get(hero.id)?.q2WindowTicks ?? 0) > 0
            : false;
        return decideCompanionCommands(ctx, hero, { tidebreakerQ2Ready });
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

      // Snapshot target shield & pre-hit HP ratio before Lanternkeeper mark amp or hero procs alter target.
      // Using tracked pre-hit shield amount reconstructs exact HP damage (`max(0, amount - prevShield)` when broken,
      // `0` when shield still remains), fixing both thin-shield burst misfires and low-HP shield-break inflation.
      const prevTrackedShield = itemPassivesState.knownShieldAmounts.get(target.id) ?? 0;
      const curTargetShield = getTotalShieldAmount(target);
      const targetHadShield = curTargetShield > 0 || prevTrackedShield > 0;
      const targetHpRatio = estimatePreHitTargetHpRatio(target, amount, prevTrackedShield);
      if (target.team !== hero.team) {
        if (curTargetShield > 0) {
          itemPassivesState.knownShieldAmounts.set(target.id, curTargetShield);
        } else {
          itemPassivesState.knownShieldAmounts.delete(target.id);
        }
      }

      const effectiveSourceKind: DamageSourceKind =
        sourceKind !== undefined
          ? sourceKind
          : skillCastDepth > 0
            ? 'skill'
            : internalSkillOrProcDepth > 0
              ? 'other'
              : 'basic_attack';

      const heroCtx = wrapContextWithItemPassives(ctx, hero, itemPassivesState);

      // Hero basic-attack passives run only on non-reentrant basic attacks
      const isTopLevelBasicAttack =
        internalSkillOrProcDepth === 0 &&
        (sourceKind === undefined || sourceKind === 'basic_attack');

      // Snapshot Tidebreaker's「裂浪」mark & Wayweaver's target CC/slow BEFORE Lanternkeeper +8% mark true amp
      // or item passives can finish off the target and clear target.statuses on death.
      const hadTidebreakerMarkBeforeItems =
        isTopLevelBasicAttack &&
        hero.heroId === 'tidebreaker' &&
        damageType === 'physical' &&
        target.team !== hero.team &&
        target.statuses.some(
          (s) => s.kind === 'mark' && s.sourceId === hero.id && s.remainingTicks > 0,
        );

      const hadWayweaverControlBeforeItems =
        isTopLevelBasicAttack &&
        hero.heroId === 'wayweaver' &&
        damageType === 'physical' &&
        target.team !== hero.team &&
        target.statuses.some(
          (s) =>
            s.remainingTicks > 0 &&
            (s.kind === 'root' ||
              s.kind === 'stun' ||
              s.kind === 'slow' ||
              s.kind === 'silence' ||
              s.kind === 'taunt'),
        );

      // Snapshot Lanternkeeper's「守望余辉」+8% mark eligibility BEFORE Nightswallow's feather passive runs.
      const targetAlreadyLanternMarked =
        lanternAmpDepth === 0 &&
        itemProcDepth === 0 &&
        target.team !== hero.team &&
        target.alive &&
        target.hp > 0 &&
        hasAlliedLanternMark(ctx, hero.team, target.id);

      // For Nightswallow basic attacks, apply feather mark BEFORE Lanternkeeper +8% amp & item procs so a lethal
      // mark amp / triple_volley / spellblade cannot kill the target before the feather mark lands (which would skip
      // the mark-on-kill W reset); wrap in itemProcDepth so Nightswallow's passive sub-hit never steals ambush_edge CD.
      if (
        isTopLevelBasicAttack &&
        hero.heroId === 'nightswallow' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateNightswallowState(hero.id);
        const { magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        itemProcDepth += 1;
        try {
          onNightswallowBasicAttack(heroCtx, hero, target, state, magicPen);
        } finally {
          itemProcDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      }

      // Team-wide +8% damage amplification on enemies carrying Lanternkeeper's「守望余辉」mark.
      // Because `amount` is already post-mitigation `totalDealt` (already including `beast_buff` 1.18x),
      // emit the 8% amp as true damage divided by active beastBuffDivisor so SimWorld.applyDamage
      // never double-multiplies `beast_buff` (1.18^2) or double-mitigates by target MR/front DR.
      if (targetAlreadyLanternMarked && target.alive && target.hp > 0) {
        const beastBuffDivisor = hero.statuses.some(
          (s) => s.kind === 'beast_buff' && s.remainingTicks > 0,
        )
          ? 1.18
          : 1;
        lanternAmpDepth += 1;
        internalSkillOrProcDepth += 1;
        itemProcDepth += 1;
        try {
          ctx.applyDamage({
            sourceId: hero.id,
            targetId: target.id,
            amount: (amount * LANTERNKEEPER_MARK_ALLY_DMG_AMP) / beastBuffDivisor,
            damageType: 'true',
            sourceKind: 'other',
            originPos: { x: hero.pos.x, y: hero.pos.y },
          });
        } finally {
          itemProcDepth -= 1;
          internalSkillOrProcDepth -= 1;
          lanternAmpDepth -= 1;
        }
      }

      // Item passives on damage dealt run BEFORE Windplume/Tidebreaker/Lanternkeeper sub-procs so the primary hit
      // claims ambush_edge (6s CD) rather than a micro armor-pen delta or sub-proc, while guarded against recursion.
      if (
        itemProcDepth === 0 &&
        target.team !== hero.team &&
        hasAnyRuntimeItemPassive(hero)
      ) {
        const { armorPen, magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        itemProcDepth += 1;
        internalSkillOrProcDepth += 1;
        lanternAmpDepth += 1;
        try {
          onItemPassiveDamageDealt(
            heroCtx,
            hero,
            target,
            amount,
            effectiveSourceKind,
            itemPassivesState,
            {
              armorPen,
              magicPen,
              targetHadShield,
              targetHpRatio,
            },
          );
        } finally {
          lanternAmpDepth -= 1;
          internalSkillOrProcDepth -= 1;
          itemProcDepth -= 1;
        }
      }

      if (
        isTopLevelBasicAttack &&
        hero.heroId === 'windplume' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateWindplumeState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        const reactiveOpts = getBaseReactiveStatOptions(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onWindplumeBasicAttack(
            heroCtx,
            hero,
            target,
            state,
            armorPen,
            reactiveOpts,
            (deltaTargetId, dealt) => {
              triggerSiegeBreakerForBasicAttackDelta(
                heroCtx,
                hero,
                deltaTargetId,
                target,
                dealt,
                targetHadShield,
              );
            },
          );
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isTopLevelBasicAttack &&
        hero.heroId === 'tidebreaker' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateTidebreakerState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onTidebreakerBasicAttack(
            heroCtx,
            hero,
            target,
            state,
            armorPen,
            hadTidebreakerMarkBeforeItems,
            (deltaTargetId, dealt) => {
              triggerSiegeBreakerForBasicAttackDelta(
                heroCtx,
                hero,
                deltaTargetId,
                target,
                dealt,
                targetHadShield,
              );
            },
          );
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isTopLevelBasicAttack &&
        hero.heroId === 'lanternkeeper' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateLanternkeeperState(hero.id);
        const { magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        lanternAmpDepth += 1;
        try {
          onLanternkeeperBasicAttack(heroCtx, hero, target, state, magicPen);
        } finally {
          lanternAmpDepth -= 1;
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isTopLevelBasicAttack &&
        hero.heroId === 'duskbell' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateDuskbellState(hero.id);
        const { magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onDuskbellBasicAttack(heroCtx, hero, target, state, magicPen);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (
        isTopLevelBasicAttack &&
        hero.heroId === 'wayweaver' &&
        damageType === 'physical' &&
        target.team !== hero.team
      ) {
        const state = getOrCreateWayweaverState(hero.id);
        const { magicPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        const reactiveOpts = getBaseReactiveStatOptions(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onWayweaverBasicAttack(
            heroCtx,
            hero,
            target,
            state,
            magicPen,
            reactiveOpts,
            hadWayweaverControlBeforeItems,
            true,
          );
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
      damageType: DamageType,
    ): void {
      if (!Number.isFinite(amount) || amount <= 0) {
        return;
      }
      heroLastCombatTick.set(hero.id, ctx.world.tick);

      // Record blocked damage for any active Lanternkeeper R「不灭长明」invulnerability on this ally hero,
      // and return early so invulnerable heroes do not double-dip on rock stacks or stance damage storage.
      if (hero.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
        const effHp = Math.max(0, hero.hp) + Math.max(0, Number.isFinite(hero.shield) ? hero.shield : 0);
        for (const lkState of lanternkeeperStates.values()) {
          recordEternalBlockedDamage(lkState, hero.id, amount, effHp, ctx, hero);
        }
        return;
      }

      const takenCtx = wrapContextWithItemPassives(ctx, hero, itemPassivesState);

      if (hero.heroId === 'ironwall') {
        const state = getOrCreateIronwallState(hero.id);
        const { armorPen } = getHeroComputedCombatCaps(hero, ctx.world.tick);
        internalSkillOrProcDepth += 1;
        try {
          onIronwallDamageTaken(takenCtx, hero, source, amount, state, armorPen);
        } finally {
          internalSkillOrProcDepth -= 1;
        }
      } else if (hero.heroId === 'tidebreaker') {
        const state = getOrCreateTidebreakerState(hero.id);
        onTidebreakerDamageTaken(takenCtx, hero, source, amount, state);
      } else if (hero.heroId === 'nightswallow') {
        const state = getOrCreateNightswallowState(hero.id);
        onNightswallowDamageTaken(takenCtx, hero, amount, state);
      } else if (hero.heroId === 'duskbell') {
        const state = getOrCreateDuskbellState(hero.id);
        onDuskbellDamageTaken(takenCtx, hero, source, amount, state);
      }

      if (hero.alive && hero.hp > 0 && hasAnyRuntimeItemPassive(hero)) {
        const allowThornsReflect = itemProcDepth === 0;
        const magicPen =
          allowThornsReflect &&
          damageType === 'physical' &&
          heroHasItemPassive(hero, 'iron_thorns')
            ? getHeroComputedCombatCaps(hero, ctx.world.tick).magicPen
            : 0;
        itemProcDepth += 1;
        internalSkillOrProcDepth += 1;
        lanternAmpDepth += 1;
        try {
          onItemPassiveDamageTaken(takenCtx, hero, source, amount, itemPassivesState, {
            magicPen,
            allowThornsReflect,
            damageType,
          });
        } finally {
          lanternAmpDepth -= 1;
          internalSkillOrProcDepth -= 1;
          itemProcDepth -= 1;
        }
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
      if (isCanonicalHeroId(hero.heroId)) {
        syncedHeroLevels.set(hero.id, sanitizeHeroLevel(hero.level));
      }
      onItemPassiveInventoryChanged(hero, itemPassivesState);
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
      if (isCanonicalHeroId(hero.heroId)) {
        syncedHeroLevels.set(hero.id, sanitizeHeroLevel(hero.level));
      }
      onItemPassiveInventoryChanged(hero, itemPassivesState);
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
      const targetHadShield =
        getTotalShieldAmount(target) > 0 ||
        (itemPassivesState.knownShieldAmounts.get(target.id) ?? 0) > 0;
      internalSkillOrProcDepth += 1;
      try {
        return onWindplumeBasicAttack(
          ctx,
          hero,
          target,
          state,
          armorPen,
          reactiveOpts,
          (deltaTargetId, dealt) => {
            triggerSiegeBreakerForBasicAttackDelta(
              ctx,
              hero,
              deltaTargetId,
              target,
              dealt,
              targetHadShield,
            );
          },
        );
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

    getDuskbellSnapshot(heroId) {
      return snapshotDuskbellRuntime(duskbellStates.get(heroId));
    },

    getWayweaverSnapshot(heroId, heroAlive = true) {
      return snapshotWayweaverRuntime(wayweaverStates.get(heroId), heroAlive);
    },

    getItemPassivesSnapshot(hero, currentTick) {
      return snapshotHeroItemPassives(hero, itemPassivesState, currentTick);
    },

    reset() {
      resetAll();
    },
  };
}
