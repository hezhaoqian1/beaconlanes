import { describe, expect, it } from 'vitest';
import type { UnitState } from '../contracts.ts';
import { createTempVanguardHero, createTower } from '../lanes/units.ts';
import {
  applyShieldAndHpDamage,
  calculateMitigatedDamage,
  getEffectiveAttackSpeed,
  getEffectiveMoveSpeed,
  recomputeUnitShield,
  tickUnitStatuses,
} from './combat.ts';

function makeTestUnit(overrides: Partial<UnitState> = {}): UnitState {
  return {
    ...createTempVanguardHero(1, { x: 600, y: 1200 }),
    armor: 0,
    magicResist: 0,
    hp: 500,
    maxHp: 500,
    moveSpeed: 200,
    attackSpeed: 1.0,
    statuses: [],
    shield: 0,
    ...overrides,
  };
}

describe('combat utilities', () => {
  describe('calculateMitigatedDamage', () => {
    it('applies smooth 100 / (100 + effDef) mitigation for physical and magic damage', () => {
      const defender = makeTestUnit({ armor: 100, magicResist: 25 });

      expect(calculateMitigatedDamage(100, 'physical', defender)).toBeCloseTo(50, 6);
      expect(calculateMitigatedDamage(100, 'magic', defender)).toBeCloseTo(80, 6);
    });

    it('applies armorPen, magicPen, armor_shred, and mr_shred without letting effDef drop below 0', () => {
      const defender = makeTestUnit({
        armor: 60,
        magicResist: 50,
        statuses: [
          { id: 's1', kind: 'armor_shred', sourceId: 2, remainingTicks: 60, magnitude: 20 },
          { id: 's2', kind: 'mr_shred', sourceId: 2, remainingTicks: 60, magnitude: 30 },
        ],
      });

      // Physical: effDef = 60 - 20 - 15 = 25 -> 100 / 125 = 0.8
      expect(calculateMitigatedDamage(100, 'physical', defender, 15, 0)).toBeCloseTo(80, 6);
      // Magic: effDef = max(0, 50 - 30 - 40) = 0 -> 100 / 100 = 1.0
      expect(calculateMitigatedDamage(100, 'magic', defender, 0, 40)).toBeCloseTo(100, 6);
    });

    it('caps additive damage_reduction at 0.8', () => {
      const defender = makeTestUnit({
        armor: 0,
        statuses: [
          { id: 'dr1', kind: 'damage_reduction', sourceId: 1, remainingTicks: 60, magnitude: 0.5 },
          { id: 'dr2', kind: 'damage_reduction', sourceId: 1, remainingTicks: 60, magnitude: 0.6 },
        ],
      });

      // Capped at 80% reduction => 20% damage taken
      expect(calculateMitigatedDamage(100, 'physical', defender)).toBeCloseTo(20, 6);
      expect(calculateMitigatedDamage(100, 'magic', defender)).toBeCloseTo(20, 6);
    });

    it('keeps true damage unmitigated by armor, MR, and damage_reduction', () => {
      const defender = makeTestUnit({
        armor: 200,
        magicResist: 200,
        statuses: [
          { id: 'dr1', kind: 'damage_reduction', sourceId: 1, remainingTicks: 60, magnitude: 0.5 },
        ],
      });

      expect(calculateMitigatedDamage(123, 'true', defender)).toBe(123);
    });

    it('returns 0 against invulnerable targets for all damage types including true damage', () => {
      const defender = makeTestUnit({
        statuses: [
          { id: 'inv', kind: 'invulnerable', sourceId: 1, remainingTicks: 30, magnitude: 1 },
        ],
      });

      expect(calculateMitigatedDamage(200, 'physical', defender)).toBe(0);
      expect(calculateMitigatedDamage(200, 'magic', defender)).toBe(0);
      expect(calculateMitigatedDamage(200, 'true', defender)).toBe(0);
    });

    it('ignores expired statuses and non-positive or non-finite damage amounts', () => {
      const defender = makeTestUnit({
        armor: 0,
        statuses: [
          { id: 'expired_inv', kind: 'invulnerable', sourceId: 1, remainingTicks: 0, magnitude: 1 },
          { id: 'expired_dr', kind: 'damage_reduction', sourceId: 1, remainingTicks: 0, magnitude: 0.5 },
        ],
      });

      expect(calculateMitigatedDamage(100, 'physical', defender)).toBe(100);
      expect(calculateMitigatedDamage(0, 'physical', defender)).toBe(0);
      expect(calculateMitigatedDamage(-50, 'magic', defender)).toBe(0);
      expect(calculateMitigatedDamage(Number.NaN, 'true', defender)).toBe(0);
    });
  });

  describe('applyShieldAndHpDamage', () => {
    it('drains multiple shields in FIFO order before subtracting from HP', () => {
      const defender = makeTestUnit({
        hp: 200,
        statuses: [
          { id: 'sh1', kind: 'shield', sourceId: 1, remainingTicks: 120, magnitude: 40 },
          { id: 'sh2', kind: 'shield', sourceId: 2, remainingTicks: 180, magnitude: 60 },
        ],
      });
      recomputeUnitShield(defender);
      expect(defender.shield).toBe(100);

      // Hit 1: drains all of sh1 (40) and 30 of sh2 (leaving 30), HP untouched
      const r1 = applyShieldAndHpDamage(defender, 70);
      expect(r1.shieldAbsorbed).toBeCloseTo(70, 6);
      expect(r1.hpDamage).toBe(0);
      expect(defender.hp).toBe(200);
      expect(defender.shield).toBeCloseTo(30, 6);
      expect(defender.statuses.map((s) => s.id)).toEqual(['sh2']);

      // Hit 2: drains remaining 30 of sh2 and 50 from HP
      const r2 = applyShieldAndHpDamage(defender, 80);
      expect(r2.shieldAbsorbed).toBeCloseTo(30, 6);
      expect(r2.hpDamage).toBeCloseTo(50, 6);
      expect(defender.hp).toBeCloseTo(150, 6);
      expect(defender.shield).toBe(0);
      expect(defender.statuses).toHaveLength(0);
    });

    it('clamps HP at 0 on lethal overkill and returns actual HP lost', () => {
      const defender = makeTestUnit({
        hp: 50,
        statuses: [{ id: 'sh1', kind: 'shield', sourceId: 1, remainingTicks: 60, magnitude: 25 }],
      });
      recomputeUnitShield(defender);

      const res = applyShieldAndHpDamage(defender, 300);
      expect(res.shieldAbsorbed).toBe(25);
      expect(res.hpDamage).toBe(50);
      expect(defender.hp).toBe(0);
      expect(defender.shield).toBe(0);
    });

    it('handles zero and negative damage safely', () => {
      const defender = makeTestUnit({ hp: 100 });
      expect(applyShieldAndHpDamage(defender, 0)).toEqual({ hpDamage: 0, shieldAbsorbed: 0 });
      expect(applyShieldAndHpDamage(defender, -25)).toEqual({ hpDamage: 0, shieldAbsorbed: 0 });
      expect(defender.hp).toBe(100);
    });
  });

  describe('getEffectiveMoveSpeed & getEffectiveAttackSpeed', () => {
    it('returns 0 when stunned or rooted even when hasted', () => {
      const stunned = makeTestUnit({
        moveSpeed: 240,
        statuses: [
          { id: 'h', kind: 'haste', sourceId: 1, remainingTicks: 60, magnitude: 0.5 },
          { id: 'st', kind: 'stun', sourceId: 2, remainingTicks: 30, magnitude: 1 },
        ],
      });
      expect(getEffectiveMoveSpeed(stunned)).toBe(0);

      const rooted = makeTestUnit({
        moveSpeed: 240,
        statuses: [
          { id: 'h', kind: 'haste', sourceId: 1, remainingTicks: 60, magnitude: 0.5 },
          { id: 'rt', kind: 'root', sourceId: 2, remainingTicks: 30, magnitude: 1 },
        ],
      });
      expect(getEffectiveMoveSpeed(rooted)).toBe(0);
    });

    it('uses strongest slow and summed haste/beast_buff with sensible clamps', () => {
      const unit = makeTestUnit({
        moveSpeed: 200,
        statuses: [
          { id: 'sl1', kind: 'slow', sourceId: 2, remainingTicks: 60, magnitude: 0.2 },
          { id: 'sl2', kind: 'slow', sourceId: 3, remainingTicks: 60, magnitude: 0.5 },
        ],
      });
      // Strongest slow = 0.5 => 200 * 0.5 = 100
      expect(getEffectiveMoveSpeed(unit)).toBeCloseTo(100, 6);

      // Add haste (0.25) + beast_buff (0.15) => (1 - 0.5) * (1 + 0.4) = 0.7 => 140
      unit.statuses.push(
        { id: 'ha', kind: 'haste', sourceId: 1, remainingTicks: 60, magnitude: 0.25 },
        { id: 'bb', kind: 'beast_buff', sourceId: 1, remainingTicks: 60, magnitude: 0.15 },
      );
      expect(getEffectiveMoveSpeed(unit)).toBeCloseTo(140, 6);

      // Extreme haste clamps at 2.5x
      const hyper = makeTestUnit({
        moveSpeed: 200,
        statuses: [{ id: 'ha', kind: 'haste', sourceId: 1, remainingTicks: 60, magnitude: 10 }],
      });
      expect(getEffectiveMoveSpeed(hyper)).toBeCloseTo(500, 6);

      // Extreme slow clamps above 0 (0.1x)
      const crawled = makeTestUnit({
        moveSpeed: 200,
        statuses: [{ id: 'sl', kind: 'slow', sourceId: 2, remainingTicks: 60, magnitude: 1.5 }],
      });
      expect(getEffectiveMoveSpeed(crawled)).toBeCloseTo(20, 6);

      // Stationary structures stay at 0
      const tower = createTower(10, 'mid', 'outer', { x: 600, y: 1140 });
      expect(getEffectiveMoveSpeed(tower)).toBe(0);
    });

    it('applies attack_speed_buff and beast_buff to effective attack speed', () => {
      const unit = makeTestUnit({
        attackSpeed: 1.2,
        statuses: [
          { id: 'as1', kind: 'attack_speed_buff', sourceId: 1, remainingTicks: 60, magnitude: 0.3 },
          { id: 'bb1', kind: 'beast_buff', sourceId: 1, remainingTicks: 60, magnitude: 0.2 },
        ],
      });
      expect(getEffectiveAttackSpeed(unit)).toBeCloseTo(1.8, 6);
    });
  });

  describe('tickUnitStatuses', () => {
    it('ticks burn DoT every 30 ticks, removes expired statuses, and recomputes shield', () => {
      const unit = makeTestUnit({
        statuses: [
          { id: 'b1', kind: 'burn', sourceId: 9, remainingTicks: 90, magnitude: 40 },
          { id: 'sh1', kind: 'shield', sourceId: 1, remainingTicks: 45, magnitude: 120 },
        ],
      });
      recomputeUnitShield(unit);
      expect(unit.shield).toBe(120);

      const ticksFired: Array<{ tick: number; sourceId: number; damage: number }> = [];

      for (let t = 1; t <= 90; t++) {
        tickUnitStatuses(unit, (sourceId, damage) => {
          ticksFired.push({ tick: t, sourceId, damage });
        });
        if (t === 44) {
          expect(unit.shield).toBe(120);
        }
        if (t === 45) {
          expect(unit.shield).toBe(0);
        }
      }

      expect(ticksFired).toEqual([
        { tick: 30, sourceId: 9, damage: 20 },
        { tick: 60, sourceId: 9, damage: 20 },
        { tick: 90, sourceId: 9, damage: 20 },
      ]);
      expect(unit.statuses).toHaveLength(0);
      expect(unit.shield).toBe(0);
    });

    it('ticks burn DoT strictly every 30 elapsed ticks for non-multiple-of-30 durations', () => {
      // 31 ticks: should burn ONCE at tick 30, NOT on tick 1 and tick 31
      const unit31 = makeTestUnit({
        statuses: [{ id: 'b31', kind: 'burn', sourceId: 5, remainingTicks: 31, magnitude: 40 }],
      });
      const fired31: number[] = [];
      for (let t = 1; t <= 35; t++) {
        tickUnitStatuses(unit31, () => fired31.push(t));
      }
      expect(fired31).toEqual([30]);
      expect(unit31.statuses).toHaveLength(0);

      // 1-tick burn: expires without firing a full 30-tick chunk
      const unit1 = makeTestUnit({
        statuses: [{ id: 'b1', kind: 'burn', sourceId: 5, remainingTicks: 1, magnitude: 40 }],
      });
      const fired1: number[] = [];
      tickUnitStatuses(unit1, () => fired1.push(1));
      expect(fired1).toEqual([]);
      expect(unit1.statuses).toHaveLength(0);

      // 65 ticks: burns at tick 30 and tick 60 only
      const unit65 = makeTestUnit({
        statuses: [{ id: 'b65', kind: 'burn', sourceId: 5, remainingTicks: 65, magnitude: 20 }],
      });
      const fired65: number[] = [];
      for (let t = 1; t <= 70; t++) {
        tickUnitStatuses(unit65, () => fired65.push(t));
      }
      expect(fired65).toEqual([30, 60]);
    });

    it('handles NaN shield magnitudes and NaN armor/MR without corrupting HP', () => {
      const defender = makeTestUnit({
        hp: 200,
        armor: Number.NaN,
        magicResist: Number.NaN,
        statuses: [
          { id: 'bad_sh', kind: 'shield', sourceId: 1, remainingTicks: 60, magnitude: Number.NaN },
          { id: 'good_sh', kind: 'shield', sourceId: 1, remainingTicks: 60, magnitude: 30 },
        ],
      });

      expect(calculateMitigatedDamage(100, 'physical', defender)).toBeCloseTo(100, 6);
      expect(calculateMitigatedDamage(100, 'magic', defender)).toBeCloseTo(100, 6);

      recomputeUnitShield(defender);
      expect(defender.shield).toBe(30);

      const res = applyShieldAndHpDamage(defender, 80);
      expect(res.shieldAbsorbed).toBeCloseTo(30, 6);
      expect(res.hpDamage).toBeCloseTo(50, 6);
      expect(defender.hp).toBeCloseTo(150, 6);
      expect(defender.statuses).toHaveLength(0);
    });
  });
});
