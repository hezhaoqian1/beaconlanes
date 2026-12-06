import type {
  DamageType,
  EntityId,
  StatusEffect,
  StatusEffectKind,
  UnitState,
} from '../contracts.ts';

const MAX_DAMAGE_REDUCTION = 0.8;
const MAX_SLOW_FRACTION = 0.9;
const MAX_HASTE_FRACTION = 1.5;
const MIN_MOVE_SPEED_MULT = 0.1;
export const MAX_MOVE_SPEED_MULT = 2.5;
const MAX_ATTACK_SPEED_MULT = 3.0;
const MAX_EFFECTIVE_ATTACK_SPEED = 3.0;
const BURN_TICK_INTERVAL = 30;
const SHIELD_EPSILON = 1e-9;

/**
 * Tracks elapsed ticks per burn status instance so DoT procs occur strictly every
 * BURN_TICK_INTERVAL (30) elapsed ticks regardless of initial duration.
 */
const burnElapsedTicks = new WeakMap<StatusEffect, number>();

export function hasActiveStatus(unit: UnitState, kind: StatusEffectKind): boolean {
  for (let i = 0; i < unit.statuses.length; i++) {
    const status = unit.statuses[i];
    if (status.kind === kind && status.remainingTicks > 0) {
      return true;
    }
  }
  return false;
}

export function getActiveTauntSourceId(unit: UnitState): EntityId | null {
  for (let i = 0; i < unit.statuses.length; i++) {
    const status = unit.statuses[i];
    if (status.kind === 'taunt' && status.remainingTicks > 0) {
      return status.sourceId;
    }
  }
  return null;
}

export function recomputeUnitShield(unit: UnitState): number {
  let total = 0;
  for (let i = 0; i < unit.statuses.length; i++) {
    const status = unit.statuses[i];
    if (
      status.kind === 'shield' &&
      status.remainingTicks > 0 &&
      Number.isFinite(status.magnitude) &&
      status.magnitude > SHIELD_EPSILON
    ) {
      total += status.magnitude;
    }
  }
  unit.shield = total;
  return total;
}

export function calculateMitigatedDamage(
  amount: number,
  damageType: DamageType,
  defender: UnitState,
  armorPen = 0,
  magicPen = 0,
  ignoreInvulnerable = false,
  bonusDefense = 0,
): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0;
  }

  if (!ignoreInvulnerable && hasActiveStatus(defender, 'invulnerable')) {
    return 0;
  }

  if (damageType === 'true') {
    return amount;
  }

  const shredKind: StatusEffectKind = damageType === 'physical' ? 'armor_shred' : 'mr_shred';
  let totalShred = 0;
  let totalDr = 0;

  for (let i = 0; i < defender.statuses.length; i++) {
    const status = defender.statuses[i];
    if (status.remainingTicks <= 0 || !Number.isFinite(status.magnitude) || status.magnitude <= 0) {
      continue;
    }
    if (status.kind === shredKind) {
      totalShred += status.magnitude;
    } else if (status.kind === 'damage_reduction') {
      totalDr += status.magnitude;
    }
  }

  const rawPen = damageType === 'physical' ? armorPen : magicPen;
  const flatPen = Number.isFinite(rawPen) ? Math.max(0, rawPen) : 0;
  const rawBaseDef = damageType === 'physical' ? defender.armor : defender.magicResist;
  const baseDef = Number.isFinite(rawBaseDef) ? rawBaseDef : 0;
  const extraDef = Number.isFinite(bonusDefense) && bonusDefense > 0 ? bonusDefense : 0;
  const effDef = Math.max(0, baseDef + extraDef - totalShred - flatPen);

  const defMultiplier = 100 / (100 + effDef);
  const clampedDr = Math.min(MAX_DAMAGE_REDUCTION, totalDr);
  const mitigated = amount * defMultiplier * (1 - clampedDr);

  return mitigated > 0 ? mitigated : 0;
}

export function applyShieldAndHpDamage(
  defender: UnitState,
  mitigatedDamage: number,
  shieldDamageMult = 1,
): { hpDamage: number; shieldAbsorbed: number } {
  if (!Number.isFinite(mitigatedDamage) || mitigatedDamage <= 0) {
    return { hpDamage: 0, shieldAbsorbed: 0 };
  }

  const mult =
    Number.isFinite(shieldDamageMult) && shieldDamageMult > 1 ? shieldDamageMult : 1;
  let remaining = mitigatedDamage;
  let shieldAbsorbed = 0;
  let depletedAny = false;

  for (let i = 0; i < defender.statuses.length; i++) {
    const status = defender.statuses[i];
    if (
      status.kind !== 'shield' ||
      status.remainingTicks <= 0 ||
      !Number.isFinite(status.magnitude) ||
      status.magnitude <= SHIELD_EPSILON
    ) {
      if (
        status.kind === 'shield' &&
        (!Number.isFinite(status.magnitude) || status.magnitude <= SHIELD_EPSILON)
      ) {
        status.magnitude = 0;
        depletedAny = true;
      }
      continue;
    }
    if (remaining <= 0) {
      break;
    }
    if (mult === 1) {
      const absorbed = Math.min(status.magnitude, remaining);
      status.magnitude -= absorbed;
      remaining -= absorbed;
      shieldAbsorbed += absorbed;
    } else {
      const effectivePool = remaining * mult;
      if (status.magnitude >= effectivePool) {
        status.magnitude -= effectivePool;
        shieldAbsorbed += effectivePool;
        remaining = 0;
      } else {
        const absorbed = status.magnitude;
        status.magnitude = 0;
        remaining = Math.max(0, remaining - absorbed / mult);
        shieldAbsorbed += absorbed;
      }
    }
    if (status.magnitude <= SHIELD_EPSILON) {
      status.magnitude = 0;
      depletedAny = true;
    }
  }

  if (depletedAny) {
    defender.statuses = defender.statuses.filter(
      (s) => !(s.kind === 'shield' && (!Number.isFinite(s.magnitude) || s.magnitude <= SHIELD_EPSILON)),
    );
  }

  recomputeUnitShield(defender);

  const hpBefore = Math.max(0, defender.hp);
  defender.hp = Math.max(0, hpBefore - remaining);
  const hpDamage = hpBefore - defender.hp;

  return { hpDamage, shieldAbsorbed };
}

export function getEffectiveMoveSpeed(unit: UnitState): number {
  if (!Number.isFinite(unit.moveSpeed) || unit.moveSpeed <= 0) {
    return 0;
  }

  let maxSlow = 0;
  let totalHaste = 0;

  for (let i = 0; i < unit.statuses.length; i++) {
    const status = unit.statuses[i];
    if (status.remainingTicks <= 0) {
      continue;
    }
    if (status.kind === 'stun' || status.kind === 'root') {
      return 0;
    }
    if (!Number.isFinite(status.magnitude) || status.magnitude <= 0) {
      continue;
    }
    if (status.kind === 'slow') {
      if (status.magnitude > maxSlow) {
        maxSlow = status.magnitude;
      }
    } else if (status.kind === 'haste' || status.kind === 'beast_buff') {
      totalHaste += status.magnitude;
    }
  }

  const clampedSlow = Math.min(MAX_SLOW_FRACTION, maxSlow);
  const clampedHaste = Math.min(MAX_HASTE_FRACTION, totalHaste);
  const rawMult = (1 - clampedSlow) * (1 + clampedHaste);
  const clampedMult = Math.max(MIN_MOVE_SPEED_MULT, Math.min(MAX_MOVE_SPEED_MULT, rawMult));

  return unit.moveSpeed * clampedMult;
}

export function getEffectiveAttackSpeed(unit: UnitState): number {
  if (!Number.isFinite(unit.attackSpeed) || unit.attackSpeed <= 0) {
    return 0;
  }

  let bonus = 0;
  for (let i = 0; i < unit.statuses.length; i++) {
    const status = unit.statuses[i];
    if (status.remainingTicks <= 0 || !Number.isFinite(status.magnitude) || status.magnitude <= 0) {
      continue;
    }
    if (status.kind === 'attack_speed_buff' || status.kind === 'beast_buff') {
      bonus += status.magnitude;
    }
  }

  const mult = Math.min(MAX_ATTACK_SPEED_MULT, 1 + bonus);
  return Math.min(MAX_EFFECTIVE_ATTACK_SPEED, unit.attackSpeed * mult);
}

export function tickUnitStatuses(
  unit: UnitState,
  onBurnTick?: (sourceId: EntityId, damage: number, status?: StatusEffect) => void,
): void {
  const statuses = unit.statuses;
  const len = statuses.length;
  if (len === 0) {
    if (unit.shield !== 0) {
      unit.shield = 0;
    }
    return;
  }

  let burnTicks: Array<{ sourceId: EntityId; damage: number; status: StatusEffect }> | null = null;
  let needsCompact = false;

  for (let i = 0; i < len; i++) {
    const status = statuses[i];
    if (status.remainingTicks <= 0) {
      needsCompact = true;
      continue;
    }
    status.remainingTicks -= 1;
    if (status.kind === 'burn') {
      const elapsed = (burnElapsedTicks.get(status) ?? 0) + 1;
      burnElapsedTicks.set(status, elapsed);
      if (
        elapsed % BURN_TICK_INTERVAL === 0 &&
        Number.isFinite(status.magnitude) &&
        status.magnitude > 0
      ) {
        if (!burnTicks) {
          burnTicks = [];
        }
        burnTicks.push({
          sourceId: status.sourceId,
          damage: status.magnitude * 0.5,
          status,
        });
      }
      if (status.remainingTicks <= 0) {
        burnElapsedTicks.delete(status);
      }
    }
    if (
      status.remainingTicks <= 0 ||
      (status.kind === 'shield' &&
        (!Number.isFinite(status.magnitude) || status.magnitude <= SHIELD_EPSILON))
    ) {
      needsCompact = true;
    }
  }

  if (needsCompact) {
    let writeIdx = 0;
    for (let i = 0; i < statuses.length; i++) {
      const s = statuses[i];
      if (
        s.remainingTicks > 0 &&
        !(s.kind === 'shield' && (!Number.isFinite(s.magnitude) || s.magnitude <= SHIELD_EPSILON))
      ) {
        statuses[writeIdx++] = s;
      }
    }
    statuses.length = writeIdx;
  }

  recomputeUnitShield(unit);

  if (onBurnTick && burnTicks !== null) {
    for (let i = 0; i < burnTicks.length; i++) {
      if (!unit.alive) {
        break;
      }
      const burn = burnTicks[i];
      onBurnTick(burn.sourceId, burn.damage, burn.status);
    }
  }
}
