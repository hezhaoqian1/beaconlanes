import { describe, expect, it } from 'vitest';
import { createHeroSystem } from '../sim/heroes/hooks.ts';
import { SimWorld } from '../sim/core/world.ts';
import {
  buildCompanionLaneViewModel,
  buildTowerWorksViewModel,
  CAMP_TOWER_REBUILD_COST,
  CAMP_TOWER_REPAIR_COST,
  getTowerUpgradeCost,
} from './prepCampOverlay.ts';

describe('PrepCampOverlay Tower Works & Companion ViewModels', () => {
  it('computes repair, upgrade (120g/240g), and 2-wave rebuild affordances accurately from live SimWorld state', () => {
    let damageTower = false;
    let destroyTower = false;
    let wipeWave = false;
    const heroSys = createHeroSystem();

    const world = new SimWorld({
      seed: 4401,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (damageTower && hero.isPlayer) {
            damageTower = false;
            const leftOuter = ctx.world.units.find(
              (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
            )!;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: leftOuter.id,
              amount: 400,
              damageType: 'true',
            });
          }
          if (destroyTower && hero.isPlayer) {
            destroyTower = false;
            const midOuter = ctx.world.units.find(
              (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
            )!;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: midOuter.id,
              amount: 99999,
              damageType: 'true',
            });
          }
          if (wipeWave && hero.isPlayer) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 99999,
                  damageType: 'true',
                });
              }
            }
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    // Opening prep in standard_three_lane starts with 500g so player can buy items or upgrade towers immediately
    const vm0 = buildTowerWorksViewModel(world.getWorldView());
    expect(vm0.gold).toBe(500);
    expect(vm0.livingCount).toBe(9);
    expect(vm0.totalCount).toBe(9);
    expect(vm0.lanes).toHaveLength(3);
    const leftOuterCard0 = vm0.lanes[0].towers[0];
    expect(leftOuterCard0.canRepair).toBe(false); // full HP
    expect(leftOuterCard0.upgradeCost).toBe(120);
    expect(leftOuterCard0.canUpgrade).toBe(true);

    // Upgrade left outer tower Lv1 -> Lv2 (120g) and verify next upgrade costs 240g
    world.enqueueCommand({ type: 'upgrade_tower', towerId: leftOuterCard0.towerId });
    world.step();
    const vmAfterUp = buildTowerWorksViewModel(world.getWorldView());
    expect(vmAfterUp.gold).toBe(380);
    expect(vmAfterUp.lanes[0].towers[0].level).toBe(2);
    expect(vmAfterUp.lanes[0].towers[0].upgradeCost).toBe(240);
    expect(getTowerUpgradeCost(3)).toBeNull();

    // Damage left outer & destroy mid outer in wave 1, then clear wave 1 into wave 2 prep
    world.enqueueCommand({ type: 'start_wave_early' });
    damageTower = true;
    destroyTower = true;
    world.step();

    const vmWave = buildTowerWorksViewModel(world.getWorldView());
    expect(vmWave.livingCount).toBe(8);
    expect(vmWave.ruinedCount).toBe(1);
    const midOuterWave = vmWave.lanes[1].towers[0];
    expect(midOuterWave.status).toBe('ruined');
    expect(midOuterWave.canRebuild).toBe(false); // cannot start rebuild during wave phase

    for (let i = 0; i < 1600; i++) world.step();
    wipeWave = true;
    for (let i = 0; i < 10 && world.getWorldView().phase !== 'prep'; i++) world.step();
    wipeWave = false;

    // Wave 2 prep: left outer is repairable (60g) and mid outer is rebuildable (180g)
    const vmPrep2 = buildTowerWorksViewModel(world.getWorldView());
    expect(vmPrep2.phase).toBe('prep');
    const leftCardPrep2 = vmPrep2.lanes[0].towers[0];
    const midCardPrep2 = vmPrep2.lanes[1].towers[0];
    expect(leftCardPrep2.repairCost).toBe(CAMP_TOWER_REPAIR_COST);
    expect(leftCardPrep2.canRepair).toBe(true);
    expect(midCardPrep2.rebuildCost).toBe(CAMP_TOWER_REBUILD_COST);
    expect(midCardPrep2.canRebuild).toBe(true);

    // Commission mid outer rebuild -> switches cleanly to 'rebuilding' with 2 waves left
    world.enqueueCommand({ type: 'rebuild_tower', towerId: midCardPrep2.towerId });
    world.step();
    const vmBuilding = buildTowerWorksViewModel(world.getWorldView());
    expect(vmBuilding.rebuildingCount).toBe(1);
    expect(vmBuilding.ruinedCount).toBe(0);
    expect(vmBuilding.lanes[1].towers[0].status).toBe('rebuilding');
    expect(vmBuilding.lanes[1].towers[0].wavesLeft).toBe(2);
    expect(vmBuilding.lanes[1].towers[0].buildPct).toBe(28);

    // Companion lane assignment view model lists the 2 companion heroes cleanly
    const companions = buildCompanionLaneViewModel(world.getWorldView());
    expect(companions).toHaveLength(2);
    expect(companions.map((c) => c.assignedLane).sort()).toEqual(['left', 'right']);

    // Fractional HP within [maxHp - 1, maxHp - 0.5) displays as full HP and must NOT enable repair
    const baseView = new SimWorld({ seed: 4402, mode: 'standard_three_lane' }).getWorldView();
    const fractionalView = {
      ...baseView,
      units: baseView.units.map((u) =>
        u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer'
          ? { ...u, hp: u.maxHp - 0.7 }
          : u,
      ),
    };
    const vmFrac = buildTowerWorksViewModel(fractionalView);
    expect(vmFrac.damagedCount).toBe(0);
    expect(vmFrac.lanes[0].towers[0].hp).toBe(vmFrac.lanes[0].towers[0].maxHp);
    expect(vmFrac.lanes[0].towers[0].canRepair).toBe(false);
  });
});
