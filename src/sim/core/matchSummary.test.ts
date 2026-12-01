import { describe, expect, it } from 'vitest';
import { createHeroSystem } from '../heroes/hooks.ts';
import {
  buildMatchSummaryReport,
  formatCompactStat,
  formatMatchDuration,
  inferLaneFromWorldX,
  type BuildMatchSummaryInput,
} from './matchSummary.ts';
import { computeWorldDigest } from './replay.ts';
import { SimWorld } from './world.ts';

function makeBaseInput(overrides: Partial<BuildMatchSummaryInput> = {}): BuildMatchSummaryInput {
  return {
    mode: 'standard_three_lane',
    victory: true,
    wave: 20,
    maxWaves: 20,
    durationSec: 912,
    seed: 20261201,
    kills: 1420,
    lastHits: 380,
    totalGold: 18500,
    beaconHp: 2500,
    beaconMaxHp: 2500,
    bossesSlain: 4,
    beastsSlain: 2,
    fatalWave: null,
    fatalLane: null,
    fatalAttackerName: null,
    lanes: [
      {
        lane: 'left',
        defenderHeroName: '铁壁',
        towersAlive: 3,
        towersTotal: 3,
        tiers: [
          { tier: 'outer', alive: true, hpPct: 68, lostWave: null, rebuiltCount: 0 },
          { tier: 'wall', alive: true, hpPct: 100, lostWave: null, rebuiltCount: 0 },
          { tier: 'inner', alive: true, hpPct: 100, lostWave: null, rebuiltCount: 0 },
        ],
        towerDamageTaken: 9800,
        towersLost: 0,
        towersRebuilt: 0,
        beaconDamageTaken: 0,
        firstInnerFallWave: null,
        minInnerTowerHpPct: 100,
      },
      {
        lane: 'mid',
        defenderHeroName: '风翎',
        towersAlive: 2,
        towersTotal: 3,
        tiers: [
          { tier: 'outer', alive: false, hpPct: 0, lostWave: 11, rebuiltCount: 0 },
          { tier: 'wall', alive: true, hpPct: 72, lostWave: null, rebuiltCount: 0 },
          { tier: 'inner', alive: true, hpPct: 92, lostWave: null, rebuiltCount: 0 },
        ],
        towerDamageTaken: 14200,
        towersLost: 1,
        towersRebuilt: 0,
        beaconDamageTaken: 0,
        firstInnerFallWave: null,
        minInnerTowerHpPct: 92,
      },
      {
        lane: 'right',
        defenderHeroName: '星火术士',
        towersAlive: 2,
        towersTotal: 3,
        tiers: [
          { tier: 'outer', alive: false, hpPct: 0, lostWave: 9, rebuiltCount: 0 },
          { tier: 'wall', alive: true, hpPct: 54, lostWave: null, rebuiltCount: 0 },
          { tier: 'inner', alive: true, hpPct: 86, lostWave: null, rebuiltCount: 0 },
        ],
        towerDamageTaken: 16400,
        towersLost: 1,
        towersRebuilt: 0,
        beaconDamageTaken: 0,
        firstInnerFallWave: null,
        minInnerTowerHpPct: 86,
      },
    ],
    heroes: [
      {
        entityId: 10,
        heroId: 'windplume',
        name: '风翎',
        isPlayer: true,
        assignedLane: 'mid',
        level: 15,
        kills: 610,
        deaths: 2,
        damageDealt: 132000,
        damageTaken: 19400,
        healingDone: 5200,
        shieldGranted: 0,
      },
      {
        entityId: 11,
        heroId: 'ironwall',
        name: '铁壁',
        isPlayer: false,
        assignedLane: 'left',
        level: 15,
        kills: 340,
        deaths: 1,
        damageDealt: 62000,
        damageTaken: 58400,
        healingDone: 6100,
        shieldGranted: 22400,
      },
      {
        entityId: 12,
        heroId: 'starspark',
        name: '星火术士',
        isPlayer: false,
        assignedLane: 'right',
        level: 15,
        kills: 470,
        deaths: 2,
        damageDealt: 118000,
        damageTaken: 21200,
        healingDone: 3100,
        shieldGranted: 0,
      },
    ],
    waves: [],
    ...overrides,
  };
}

describe('Post-match settlement summary & telemetry (matchSummary)', () => {
  it('formats compact stats, durations, and world X lane inference cleanly', () => {
    expect(formatCompactStat(0)).toBe('0');
    expect(formatCompactStat(9850)).toBe('9,850');
    expect(formatCompactStat(14820)).toBe('14.8k');
    expect(formatCompactStat(132400)).toBe('132k');
    expect(formatMatchDuration(0)).toBe('00:00');
    expect(formatMatchDuration(912)).toBe('15:12');
    expect(inferLaneFromWorldX(220)).toBe('left');
    expect(inferLaneFromWorldX(600)).toBe('mid');
    expect(inferLaneFromWorldX(960)).toBe('right');
  });

  it('diagnoses breach lane and earlier inner-tower turning point clearly on defeat', () => {
    const base = makeBaseInput();
    const defeatReport = buildMatchSummaryReport(
      makeBaseInput({
        victory: false,
        wave: 17,
        beaconHp: 0,
        fatalWave: 17,
        fatalLane: 'right',
        fatalAttackerName: '裂隙攻城车',
        lanes: [
          base.lanes[0],
          base.lanes[1],
          {
            ...base.lanes[2],
            towersAlive: 0,
            tiers: [
              { tier: 'outer', alive: false, hpPct: 0, lostWave: 8, rebuiltCount: 0 },
              { tier: 'wall', alive: false, hpPct: 0, lostWave: 12, rebuiltCount: 0 },
              { tier: 'inner', alive: false, hpPct: 0, lostWave: 14, rebuiltCount: 0 },
            ],
            towersLost: 3,
            beaconDamageTaken: 1920,
            firstInnerFallWave: 14,
            minInnerTowerHpPct: 0,
          },
        ],
        waves: [
          {
            wave: 14,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 900, mid: 1400, right: 4820 },
            towersLostByLane: { left: 0, mid: 0, right: 1 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 100, mid: 92, right: 0 },
            heroDeaths: 1,
            playerDeaths: 0,
          },
          {
            wave: 17,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1200, mid: 1800, right: 2400 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 580, right: 1920 },
            totalBeaconDamage: 2500,
            minBeaconHpAfterWave: 0,
            minInnerHpPctByLane: { left: 100, mid: 88, right: 0 },
            heroDeaths: 2,
            playerDeaths: 1,
          },
        ],
      }),
    );

    expect(defeatReport.victory).toBe(false);
    expect(defeatReport.lanes.find((l) => l.lane === 'right')?.status).toBe('breached');
    expect(defeatReport.verdictLine).toContain('右翼防线失守');
    expect(defeatReport.highlights).toHaveLength(2);
    expect(defeatReport.highlights[0].tag).toBe('致命崩口');
    expect(defeatReport.highlights[0].title).toContain('第 17 波');
    expect(defeatReport.highlights[0].title).toContain('右翼');
    expect(defeatReport.highlights[0].detail).toContain('1,920');
    expect(defeatReport.highlights[1].tag).toBe('防线转折');
    expect(defeatReport.highlights[1].title).toContain('第 14 波');
    expect(defeatReport.highlights[1].title).toContain('右翼内城塔');
  });

  it('surfaces narrow clutch wave and Crown Shatter accomplishment on victory', () => {
    const victoryReport = buildMatchSummaryReport(
      makeBaseInput({
        victory: true,
        beaconHp: 620,
        waves: [
          {
            wave: 18,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1800, mid: 2100, right: 5400 },
            towersLostByLane: { left: 0, mid: 0, right: 1 },
            beaconDamageByLane: { left: 0, mid: 0, right: 1180 },
            totalBeaconDamage: 1180,
            minBeaconHpAfterWave: 1320,
            minInnerHpPctByLane: { left: 95, mid: 80, right: 0 },
            heroDeaths: 1,
            playerDeaths: 0,
          },
          {
            wave: 20,
            isBossWave: true,
            bossName: '黯蚀圣君',
            bossSlain: true,
            crownShattered: true,
            beastSlain: false,
            towerDamageByLane: { left: 2600, mid: 3400, right: 3200 },
            towersLostByLane: { left: 1, mid: 1, right: 0 },
            beaconDamageByLane: { left: 0, mid: 700, right: 0 },
            totalBeaconDamage: 700,
            minBeaconHpAfterWave: 620,
            minInnerHpPctByLane: { left: 82, mid: 28, right: 0 },
            heroDeaths: 1,
            playerDeaths: 1,
          },
        ],
      }),
    );

    expect(victoryReport.heroes.some((h) => h.isMvp)).toBe(true);
    expect(victoryReport.highlights).toHaveLength(2);
    expect(victoryReport.highlights[0].tag).toBe('差点破线');
    expect(victoryReport.highlights[0].title).toContain('第 18 波');
    expect(victoryReport.highlights[1].tag).toBe('终局高光');
    expect(victoryReport.highlights[1].title).toContain('破盾斩首领');
  });

  it('captures live hero damage/taken/heal/shield and lane telemetry in SimWorld without affecting replay determinism', () => {
    const runShortBattle = () => {
      const heroSys = createHeroSystem();
      const world = new SimWorld({
        seed: 20261201,
        mode: 'standard_three_lane',
        heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
        companionLanes: ['left', 'right'],
        hooks: heroSys.hooks,
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let tick = 0; tick < 1800; tick++) {
        const v = world.getReadOnlyWorldView();
        if (v.phase === 'prep' && v.wave <= 2) {
          world.enqueueCommand({ type: 'start_wave_early' });
        }
        world.step();
      }
      return {
        digest: computeWorldDigest(world.getReadOnlyWorldView()),
        summary: world.getMatchSummary(),
      };
    };

    const runA = runShortBattle();
    const runB = runShortBattle();
    expect(runA.digest).toBe(runB.digest);
    expect(runA.summary).toEqual(runB.summary);

    expect(runA.summary.lanes).toHaveLength(3);
    expect(runA.summary.heroes).toHaveLength(3);
    expect(runA.summary.heroes[0].isPlayer).toBe(true);
    expect(runA.summary.heroes[0].heroId).toBe('tidebreaker');
    // Companion heroes actively fight, take damage, and Ironwall/Lanternkeeper heal or shield allies
    const totalDealt = runA.summary.heroes.reduce((s, h) => s + h.damageDealt, 0);
    const totalTaken = runA.summary.heroes.reduce((s, h) => s + h.damageTaken, 0);
    const totalSupport = runA.summary.heroes.reduce((s, h) => s + h.healingDone + h.shieldGranted, 0);
    expect(totalDealt).toBeGreaterThan(1000);
    expect(totalTaken).toBeGreaterThan(200);
    expect(totalSupport).toBeGreaterThan(100);
    expect(runA.summary.lanes.some((l) => l.towerDamageTaken > 0)).toBe(true);
    expect(runA.summary.highlights.length).toBeGreaterThanOrEqual(1);
    expect(runA.summary.highlights.length).toBeLessThanOrEqual(2);
  });
});
