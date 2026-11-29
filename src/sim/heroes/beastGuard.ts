import type { UnitState, Vec2 } from '../contracts';

/** 休眠巨兽在林间兽巢的近身激怒判定距离（略高于 beasts.ts 的 100px，确保踏入兽巢的近战技能可命中）。 */
export const DORMANT_BEAST_LAIR_PROXIMITY = 115;

const HOSTILE_COMBAT_STATUS_KINDS: ReadonlySet<string> = new Set([
  'slow',
  'stun',
  'root',
  'silence',
  'taunt',
  'burn',
  'mark',
  'armor_shred',
  'mr_shred',
  'vulnerability',
]);

/**
 * 判断目标是否为尚未激怒的 M2.2 林地休眠夜幕巨兽：
 * 满足 kind === 'beast'、team === 'neutral'、满血、静止（|vel| < 1）且无任何敌对负面状态。
 */
export function isDormantNeutralBeast(unit: UnitState): boolean {
  if (unit.kind !== 'beast' || unit.team !== 'neutral') {
    return false;
  }
  if (unit.maxHp > 0 && unit.hp < unit.maxHp - 1e-3) {
    return false;
  }
  if (Math.hypot(unit.vel.x, unit.vel.y) >= 1) {
    return false;
  }
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const st = unit.statuses[i];
    if (st && st.remainingTicks > 0 && HOSTILE_COMBAT_STATUS_KINDS.has(st.kind)) {
      return false;
    }
  }
  return true;
}

/**
 * 技能/光环是否应跳过休眠夜幕巨兽，防止正常兵线交战隔林误拉：
 * - 装备/被动光环（`isPassiveAura = true`）：始终跳过休眠巨兽；
 * - 随从英雄（`!caster.isPlayer`）：始终跳过休眠巨兽；
 * - 玩家自我中心无指向 AoE（`isSelfCenteredAoe = true`）：仅当玩家站在兽巢外（距离 > 115px）时跳过，
 *   走进兽巢开打或主动普攻/指向性技能瞄准巨兽后立即正常命中。
 */
export function shouldSkipDormantNeutralBeast(
  caster: Pick<UnitState, 'isPlayer' | 'pos'>,
  target: UnitState,
  options?: {
    readonly isPassiveAura?: boolean;
    readonly isSelfCenteredAoe?: boolean;
    readonly originPos?: Vec2;
  },
): boolean {
  if (!isDormantNeutralBeast(target)) {
    return false;
  }
  if (options?.isPassiveAura || !caster.isPlayer) {
    return true;
  }
  if (options?.isSelfCenteredAoe) {
    const refPos = options.originPos ?? caster.pos;
    return (
      Math.hypot(target.pos.x - refPos.x, target.pos.y - refPos.y) > DORMANT_BEAST_LAIR_PROXIMITY
    );
  }
  return false;
}
