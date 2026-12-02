import { describe, expect, it } from 'vitest';
import { SimWorld } from '../sim/core/world.ts';
import {
  createLaneAlertTracker,
  evaluateLaneAlerts,
  isPointOutsideViewport,
  recordLaneAlertEvents,
  resetLaneAlertTracker,
} from './laneAlerts.ts';

describe('laneAlerts tactical danger evaluation', () => {
  it('starts safe in prep and escalates to critical when a tower takes damage or enemies breach inner lane', () => {
    const tracker = createLaneAlertTracker();
    const world = new SimWorld({ seed: 505, mode: 'standard_three_lane' });

    const prepAlerts = evaluateLaneAlerts(world.getWorldView(), tracker);
    expect(prepAlerts.left.urgency).toBe('safe');
    expect(prepAlerts.mid.urgency).toBe('safe');
    expect(prepAlerts.right.urgency).toBe('safe');
    expect(prepAlerts.left.missingTowers).toBe(0);
    expect(prepAlerts.left.isLeaking).toBe(false);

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
    expect(afterHit.left.isLeaking).toBe(false);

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
    expect(afterBreach.right.isLeaking).toBe(false);
  });

  it('tracks destroyed tower breaches and flags leaking lanes when enemies cross the fallen gap', () => {
    const world = new SimWorld({ seed: 505, mode: 'standard_three_lane' });
    const prepView = world.getWorldView();
    const leftOuter = prepView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    const leftWall = prepView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'wall',
    )!;
    const leftInner = prepView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'inner',
    )!;

    // 1. Quiet breach in prep: outer tower destroyed, no enemies yet -> pressure + breach metadata
    const quietBreachView = {
      ...prepView,
      units: prepView.units.map((u) =>
        u.id === leftOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
      ),
    };
    const quietAlerts = evaluateLaneAlerts(quietBreachView, createLaneAlertTracker());
    expect(quietAlerts.left.urgency).toBe('pressure');
    expect(quietAlerts.left.missingTowers).toBe(1);
    expect(quietAlerts.left.livingTowers).toBe(2);
    expect(quietAlerts.left.breachedTier).toBe('outer');
    expect(quietAlerts.left.isLeaking).toBe(false);
    expect(quietAlerts.left.leakingEnemyCount).toBe(0);
    expect(quietAlerts.left.reason).toBe('前哨塔失守·防线缺口');
    expect(quietAlerts.left.focusPos).toEqual(leftOuter.pos);
    expect(quietAlerts.mid.urgency).toBe('safe');

    // 2. Rebuilding breach (2 waves left, quiet) -> clear construction warning
    const rebuildingView = {
      ...prepView,
      units: prepView.units.map((u) =>
        u.id === leftOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 2 } : u,
      ),
    };
    const rebuildingAlerts = evaluateLaneAlerts(rebuildingView, createLaneAlertTracker());
    expect(rebuildingAlerts.left.urgency).toBe('pressure');
    expect(rebuildingAlerts.left.rebuildingTowers).toBe(1);
    expect(rebuildingAlerts.left.minRebuildWavesLeft).toBe(2);
    expect(rebuildingAlerts.left.isLeaking).toBe(false);
    expect(rebuildingAlerts.left.reason).toBe('缺口施工中·注意协防');

    // 3. Wave active: enemies march past fallen outer tower gap -> critical + isLeaking = true
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const waveView = world.getWorldView();
    const leftEnemies = waveView.units.filter(
      (u) => u.alive && u.team === 'enemy' && u.lane === 'left',
    );
    expect(leftEnemies.length).toBeGreaterThanOrEqual(2);
    const leakingIds = new Set(leftEnemies.slice(0, 2).map((u) => u.id));

    const outerLeakView = {
      ...waveView,
      units: waveView.units.map((u) => {
        if (u.id === leftOuter.id) {
          return { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 };
        }
        if (leakingIds.has(u.id)) {
          return { ...u, pos: { x: leftOuter.pos.x, y: leftOuter.pos.y + 60 } };
        }
        return u;
      }),
    };
    const outerLeakAlerts = evaluateLaneAlerts(outerLeakView, createLaneAlertTracker());
    expect(outerLeakAlerts.left.urgency).toBe('critical');
    expect(outerLeakAlerts.left.isLeaking).toBe(true);
    expect(outerLeakAlerts.left.leakingEnemyCount).toBe(2);
    expect(outerLeakAlerts.left.breachedTier).toBe('outer');
    expect(outerLeakAlerts.left.reason).toBe('前哨缺口·正在漏兵!');

    // 4. Wall tower also falls -> deepest breached tier escalates to 'wall'
    const wallLeakView = {
      ...outerLeakView,
      units: outerLeakView.units.map((u) =>
        u.id === leftWall.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
      ),
    };
    const wallLeakAlerts = evaluateLaneAlerts(wallLeakView, createLaneAlertTracker());
    expect(wallLeakAlerts.left.urgency).toBe('critical');
    expect(wallLeakAlerts.left.missingTowers).toBe(2);
    expect(wallLeakAlerts.left.breachedTier).toBe('wall');
    expect(wallLeakAlerts.left.isLeaking).toBe(true);
    expect(wallLeakAlerts.left.reason).toBe('城墙缺口·正在漏兵!');

    // 5. All 3 towers down in left lane -> full lane collapse alert
    const totalCollapseView = {
      ...wallLeakView,
      units: wallLeakView.units.map((u) =>
        u.id === leftInner.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
      ),
    };
    const collapseAlerts = evaluateLaneAlerts(totalCollapseView, createLaneAlertTracker());
    expect(collapseAlerts.left.urgency).toBe('critical');
    expect(collapseAlerts.left.livingTowers).toBe(0);
    expect(collapseAlerts.left.missingTowers).toBe(3);
    expect(collapseAlerts.left.isLeaking).toBe(true);
    expect(collapseAlerts.left.leakingEnemyCount).toBe(leftEnemies.length);
    expect(collapseAlerts.left.reason).toBe('防线全破·正在漏兵!');

    // 6. When outer tower is just destroyed and enemies have NOT yet crossed the gap,
    // alert must report the fallen outer tower (NOT falsely blame the untouched wall tower!)
    const freshFallTracker = createLaneAlertTracker();
    const justFellView = {
      ...waveView,
      units: waveView.units.map((u) =>
        u.id === leftOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
      ),
    };
    recordLaneAlertEvents(freshFallTracker, justFellView, [
      {
        type: 'damage',
        tick: justFellView.tick,
        sourceId: leftEnemies[0].id,
        targetId: leftOuter.id,
        amount: 999,
        damageType: 'physical',
        blocked: 0,
        pos: leftOuter.pos,
      },
      {
        type: 'tower_destroyed',
        tick: justFellView.tick,
        towerId: leftOuter.id,
        lane: 'left',
        tier: 'outer',
        pos: leftOuter.pos,
      },
    ]);
    const justFellAlerts = evaluateLaneAlerts(justFellView, freshFallTracker);
    expect(justFellAlerts.left.urgency).toBe('critical');
    expect(justFellAlerts.left.reason).toBe('前哨塔刚失守·快补防!');
    expect(justFellAlerts.left.reason).not.toContain('城墙塔');
    expect(justFellAlerts.left.focusPos.y).toBeLessThan(leftWall.pos.y - 100);

    // 7. Post-rebuild recovery & explicit tracker reset clear breach/leak state completely
    resetLaneAlertTracker(freshFallTracker);
    const recoveredAlerts = evaluateLaneAlerts(prepView, freshFallTracker);
    expect(recoveredAlerts.left.urgency).toBe('safe');
    expect(recoveredAlerts.left.missingTowers).toBe(0);
    expect(recoveredAlerts.left.isLeaking).toBe(false);
    expect(recoveredAlerts.left.leakKind).toBe('none');

    // 8. Bypass leak even when all 3 towers are still alive: enemy slips south of Inner Tower toward Beacon
    const bypassEnemy = waveView.units.find(
      (u) => u.alive && u.team === 'enemy' && u.lane === 'right',
    )!;
    const rightInner = waveView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'inner',
    )!;
    const bypassView = {
      ...waveView,
      units: waveView.units.map((u) =>
        u.id === bypassEnemy.id
          ? { ...u, pos: { x: rightInner.pos.x, y: rightInner.pos.y + 60 } }
          : u,
      ),
    };
    const bypassAlerts = evaluateLaneAlerts(bypassView, createLaneAlertTracker());
    expect(bypassAlerts.right.urgency).toBe('critical');
    expect(bypassAlerts.right.missingTowers).toBe(0);
    expect(bypassAlerts.right.isLeaking).toBe(true);
    expect(bypassAlerts.right.leakKind).toBe('bypass');
    expect(bypassAlerts.right.leakingEnemyCount).toBe(1);
    expect(bypassAlerts.right.reason).toBe('防线漏怪·直扑烽火台!');
  });

  it('escalates lane urgency immediately when a living Milestone Boss marches down a lane', () => {
    const world = new SimWorld({ seed: 505, mode: 'standard_three_lane' });
    const baseView = world.getWorldView();
    const bossPos = { x: 1020, y: 260 };
    const bossUnit = {
      ...baseView.units[0],
      id: 98001,
      kind: 'boss' as const,
      team: 'enemy' as const,
      name: '铁颚裂城兽',
      lane: 'right' as const,
      pos: bossPos,
      vel: { x: 0, y: 0 },
      facing: Math.PI / 2,
      radius: 34,
      hp: 4200,
      maxHp: 4200,
      alive: true,
      level: 5,
      statuses: [],
    };
    const alerts = evaluateLaneAlerts(
      { ...baseView, phase: 'wave', units: [...baseView.units, bossUnit] },
      createLaneAlertTracker(),
    );
    expect(alerts.right.urgency).toBe('critical');
    expect(alerts.right.hasBoss).toBe(true);
    expect(alerts.right.bossName).toBe('铁颚裂城兽');
    expect(alerts.right.reason).toBe('★ 铁颚裂城兽压境!');
    expect(alerts.right.focusPos).toEqual(bossPos);
    expect(alerts.left.hasBoss).toBe(false);
    expect(alerts.left.bossName).toBeNull();
  });

  it('detects off-screen alert hotspots cleanly against camera viewport rect', () => {
    const viewport = { x: 100, y: 800, width: 1000, height: 600 };
    expect(isPointOutsideViewport({ x: 600, y: 1100 }, viewport)).toBe(false);
    expect(isPointOutsideViewport({ x: 80, y: 1000 }, viewport)).toBe(true);
    expect(isPointOutsideViewport({ x: 1150, y: 1000 }, viewport)).toBe(true);
    expect(isPointOutsideViewport({ x: 600, y: 300 }, viewport)).toBe(true);
    expect(isPointOutsideViewport({ x: 600, y: 300 }, { x: 0, y: 0, width: 0, height: 0 })).toBe(
      false,
    );
  });
});
