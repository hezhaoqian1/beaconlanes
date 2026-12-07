import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { UnitState } from '../sim/contracts';
import {
  computeLanternkeeperEPreview,
  LANTERNKEEPER_E_HALF_WIDTH,
} from '../sim/heroes/lanternkeeper';
import { computeClampedCorridorGeom } from './windplumeSandboxGeom';

function makeUnit(overrides: Partial<UnitState>): UnitState {
  return {
    id: 1,
    team: 'ally',
    kind: 'hero',
    lane: 'mid',
    name: '灯语者',
    pos: { x: 600, y: 900 },
    vel: { x: 0, y: 0 },
    facing: -Math.PI / 2,
    radius: 17,
    hp: 600,
    maxHp: 600,
    shield: 0,
    mana: 300,
    maxMana: 300,
    hpRegen: 5,
    manaRegen: 6,
    attackDamage: 50,
    abilityPower: 100,
    armor: 20,
    magicResist: 24,
    attackSpeed: 0.85,
    attackRange: 255,
    moveSpeed: 186,
    attackCooldownTicks: 0,
    alive: true,
    flying: false,
    respawnTicks: 0,
    level: 6,
    xp: 0,
    accentColor: 0xfdba74,
    skillRanks: { Q: 2, W: 2, E: 1, R: 1 },
    skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
    statuses: [],
    items: [],
    ...overrides,
  };
}

describe('R8-UI-1: Lanternkeeper E clamped corridor preview geometry parity', () => {
  it('matches clamped simulation segment length/deflection near map edge and uses clamped capsule in windplumeSandbox.ts', () => {
    const hero = makeUnit({ id: 1, heroId: 'lanternkeeper', pos: { x: 100, y: 900 } });
    const enemy = makeUnit({
      id: 9,
      team: 'enemy',
      kind: 'minion',
      name: '夜潮步卒',
      pos: { x: 30, y: 620 },
      radius: 14,
    });
    const ePrev = computeLanternkeeperEPreview(
      hero,
      [hero, enemy],
      { x: 0, y: 800 },
      1200,
      1800,
    );

    expect(ePrev.end.x).toBe(16);
    expect(ePrev.enemyTargetIds).toContain(9);

    const geom = computeClampedCorridorGeom(ePrev.start, ePrev.end, {
      x: -Math.SQRT1_2,
      y: -Math.SQRT1_2,
    });
    expect(geom.origin).toEqual(ePrev.start);
    expect(geom.length).toBeCloseTo(322.27, 1);
    expect((geom.angle * 180) / Math.PI).toBeCloseTo(-105.11, 1);

    const ux = Math.cos(geom.angle);
    const uy = Math.sin(geom.angle);
    const perp = Math.abs(
      (enemy.pos.x - geom.origin.x) * -uy + (enemy.pos.y - geom.origin.y) * ux,
    );
    expect(perp).toBeLessThan(LANTERNKEEPER_E_HALF_WIDTH);

    const src = readFileSync(new URL('./windplumeSandbox.ts', import.meta.url), 'utf8');
    const lkEBlock = src.slice(
      src.indexOf('function drawLanternkeeperShapePreview'),
      src.indexOf('function drawNightswallowExecuteOverlay'),
    );
    expect(lkEBlock).toContain('computeClampedCorridorGeom');
    expect(lkEBlock).toContain('ePrev.end');
    expect(lkEBlock).not.toContain('fillRect(0, -LANTERNKEEPER_E_HALF_WIDTH, LANTERNKEEPER_E_RANGE');
    expect(src).not.toContain('Ironwall W 50% tower shield');
  });
});
