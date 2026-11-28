import { describe, expect, it } from 'vitest';
import { SimWorld } from '../sim/core/world.ts';
import {
  createLaneAlertTracker,
  evaluateLaneAlerts,
  isPointOutsideViewport,
  recordLaneAlertEvents,
} from './laneAlerts.ts';

describe('laneAlerts tactical danger evaluation', () => {
  it('starts safe in prep and escalates to critical when a tower takes damage or enemies breach inner lane', () => {
    const tracker = createLaneAlertTracker();
    const world = new SimWorld({ seed: 505, mode: 'standard_three_lane' });

    const prepAlerts = evaluateLaneAlerts(world.getWorldView(), tracker);
    expect(prepAlerts.left.urgency).toBe('safe');
    expect(prepAlerts.mid.urgency).toBe('safe');
    expect(prepAlerts.right.urgency).toBe('safe');

    // Start wave and simulate left tower taking damage
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const view = world.getWorldView();
    const leftTower = view.units.find((u) => u.kind === 'tower' && u.lane === 'left')!;

    recordLaneAlertEvents(tracker, view, [
      {
        type: 'damage',
        tick: view.tick,
        sourceId: 999,
        targetId: leftTower.id,
        amount: 60,
        damageType: 'physical',
        blocked: 0,
        pos: leftTower.pos,
      },
    ]);

    const afterHit = evaluateLaneAlerts(view, tracker);
    expect(afterHit.left.urgency).toBe('critical');
    expect(afterHit.left.reason).toContain('受袭');

    // Simulate an enemy breaching into inner right lane without hitting any tower
    const rightEnemy = view.units.find((u) => u.alive && u.team === 'enemy' && u.lane === 'right');
    expect(rightEnemy).toBeDefined();
    const breachedView = {
      ...view,
      units: view.units.map((u) =>
        u.id === rightEnemy!.id ? { ...u, pos: { x: u.pos.x, y: 1280 } } : u,
      ),
    };
    const afterBreach = evaluateLaneAlerts(breachedView, createLaneAlertTracker());
    expect(afterBreach.right.urgency).toBe('critical');
    expect(afterBreach.right.reason).toBe('敌军逼近内城');
  });

  it('detects off-screen alert hotspots cleanly against camera viewport rect', () => {
    const viewport = { x: 100, y: 800, width: 1000, height: 600 };
    expect(isPointOutsideViewport({ x: 600, y: 1100 }, viewport)).toBe(false);
    expect(isPointOutsideViewport({ x: 80, y: 1000 }, viewport)).toBe(true);
    expect(isPointOutsideViewport({ x: 1150, y: 1000 }, viewport)).toBe(true);
    expect(isPointOutsideViewport({ x: 600, y: 300 }, viewport)).toBe(true);
    expect(isPointOutsideViewport({ x: 600, y: 300 }, { x: 0, y: 0, width: 0, height: 0 })).toBe(false);
  });
});
