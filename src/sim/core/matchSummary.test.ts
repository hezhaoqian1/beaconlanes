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

  it('adapts flawless defense highlight copy across three_lane, twin_altar, and single-lane maps while ignoring inactive mid lane', () => {
    const base = makeBaseInput();

    // 1. Standard three-lane map keeps original copy unchanged
    const threeLaneFlawless = buildMatchSummaryReport(
      makeBaseInput({
        mapId: 'three_lane',
        victory: true,
        beaconHp: 2500,
        beaconMaxHp: 2500,
      }),
    );
    expect(threeLaneFlawless.highlights[0].tag).toBe('全线铁壁');
    expect(threeLaneFlawless.highlights[0].title).toBe('烽火无伤 · 三路固若金汤');

    // 2. Twin-altar (2 active wings) uses twin-wing copy and ignores inactive mid lane stats
    const twinAltarFlawless = buildMatchSummaryReport(
      makeBaseInput({
        mapId: 'twin_altar',
        victory: true,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        lanes: [base.lanes[0], base.lanes[2]],
        waves: [
          {
            wave: 15,
            isBossWave: true,
            bossName: '灰烬巨傀',
            bossSlain: true,
            crownShattered: false,
            beastSlain: false,
            // Synthetic inactive mid values must NOT pollute twin_altar clutch or heavy-wave lookup
            towerDamageByLane: { left: 1600, mid: 9999, right: 2100 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 90, mid: 0, right: 86 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
        ],
      }),
    );
    expect(twinAltarFlawless.highlights[0].tag).toBe('全线铁壁');
    expect(twinAltarFlawless.highlights[0].title).toBe('烽火无伤 · 双翼固若金汤');

    // Also verify twin_altar heavy-wave fallback ignores inactive mid lane
    const twinAltarHeavy = buildMatchSummaryReport(
      makeBaseInput({
        mapId: 'twin_altar',
        victory: true,
        beaconHp: 2100,
        beaconMaxHp: 2500,
        lanes: [
          { ...base.lanes[0], towersAlive: 1 },
          { ...base.lanes[2], towersAlive: 1 },
        ],
        waves: [
          {
            wave: 16,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 2200, mid: 99999, right: 3400 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 82, mid: 0, right: 75 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
        ],
      }),
    );
    expect(twinAltarHeavy.highlights[0].tag).toBe('硬仗时刻');
    expect(twinAltarHeavy.highlights[0].title).toContain('右翼');
    expect(twinAltarHeavy.highlights[0].title).not.toContain('中路');

    // 3. M0 single-lane flawless defense uses single-lane copy
    const singleLaneFlawless = buildMatchSummaryReport(
      makeBaseInput({
        mode: 'm0_single_lane',
        mapId: 'three_lane',
        victory: true,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        lanes: [
          {
            ...base.lanes[1],
            towersAlive: 1,
            towersTotal: 1,
            tiers: [{ tier: 'outer', alive: true, hpPct: 92, lostWave: null, rebuiltCount: 0 }],
          },
        ],
      }),
    );
    expect(singleLaneFlawless.highlights[0].tag).toBe('全线铁壁');
    expect(singleLaneFlawless.highlights[0].title).toBe('烽火无伤 · 守垣固若金汤');

    // 4. Twin-Altar central Astral Altar raider damage attributes to 星坛中轴 (never 中路 or fake 左翼),
    //    while single-lane inactive lane noise is strictly ignored.
    const twinAltarCenterClutch = buildMatchSummaryReport(
      makeBaseInput({
        mapId: 'twin_altar',
        victory: true,
        beaconHp: 1500,
        beaconMaxHp: 2500,
        lanes: [base.lanes[0], base.lanes[2]],
        waves: [
          {
            wave: 17,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1000, mid: 0, right: 800 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 120, mid: 880, right: 0 },
            totalBeaconDamage: 1000,
            minBeaconHpAfterWave: 1500,
            minInnerHpPctByLane: { left: 60, mid: 0, right: 80 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
        ],
      }),
    );
    expect(twinAltarCenterClutch.highlights[0].tag).toBe('差点破线');
    expect(twinAltarCenterClutch.highlights[0].title).toContain('星坛中轴');
    expect(twinAltarCenterClutch.highlights[0].title).not.toContain('中路');
    expect(twinAltarCenterClutch.highlights[0].title).not.toContain('左翼');

    const twinAltarCenterDefeat = buildMatchSummaryReport(
      makeBaseInput({
        mapId: 'twin_altar',
        victory: false,
        wave: 15,
        beaconHp: 0,
        beaconMaxHp: 2500,
        fatalWave: 15,
        fatalLane: 'mid',
        fatalAttackerName: '星坛夜袭兵',
        lanes: [base.lanes[0], base.lanes[2]],
        waves: [
          {
            wave: 15,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1200, mid: 0, right: 900 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 2500, right: 0 },
            totalBeaconDamage: 2500,
            minBeaconHpAfterWave: 0,
            minInnerHpPctByLane: { left: 95, mid: 100, right: 92 },
            heroDeaths: 1,
            playerDeaths: 1,
          },
        ],
      }),
    );
    expect(twinAltarCenterDefeat.verdictLine).toContain('星坛中轴');
    expect(twinAltarCenterDefeat.verdictLine).not.toContain('左翼');
    expect(twinAltarCenterDefeat.highlights[0].tag).toBe('致命崩口');
    expect(twinAltarCenterDefeat.highlights[0].title).toContain('星坛中轴');
    expect(twinAltarCenterDefeat.highlights[0].detail).toContain('2,500');

    const m0ClutchIgnoresInactiveWings = buildMatchSummaryReport(
      makeBaseInput({
        mode: 'm0_single_lane',
        mapId: 'three_lane',
        victory: true,
        beaconHp: 1700,
        beaconMaxHp: 2500,
        lanes: [
          {
            ...base.lanes[1],
            towersAlive: 1,
            towersTotal: 1,
            tiers: [{ tier: 'outer', alive: true, hpPct: 60, lostWave: null, rebuiltCount: 0 }],
          },
        ],
        waves: [
          {
            wave: 4,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 9999, mid: 1200, right: 9999 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 9999, mid: 800, right: 9999 },
            totalBeaconDamage: 800,
            minBeaconHpAfterWave: 1700,
            minInnerHpPctByLane: { left: 0, mid: 80, right: 0 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
        ],
      }),
    );
    expect(m0ClutchIgnoresInactiveWings.highlights[0].tag).toBe('差点破线');
    expect(m0ClutchIgnoresInactiveWings.highlights[0].title).toContain('中路');
    expect(m0ClutchIgnoresInactiveWings.highlights[0].title).not.toContain('左翼');

    const m0DefeatWorstWave = buildMatchSummaryReport(
      makeBaseInput({
        mode: 'm0_single_lane',
        mapId: 'three_lane',
        victory: false,
        wave: 4,
        maxWaves: 5,
        beaconHp: 0,
        fatalWave: 4,
        fatalLane: 'mid',
        lanes: [
          {
            ...base.lanes[1],
            towersAlive: 1,
            towersTotal: 1,
            tiers: [{ tier: 'outer', alive: true, hpPct: 50, lostWave: null, rebuiltCount: 0 }],
            firstInnerFallWave: null,
          },
        ],
        waves: [
          {
            wave: 3,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 0, mid: 0, right: 0 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 100, mid: 100, right: 100 },
            heroDeaths: 2,
            playerDeaths: 2,
          },
        ],
      }),
    );
    expect(m0DefeatWorstWave.highlights[1].tag).toBe('高压拐点');
    expect(m0DefeatWorstWave.highlights[1].title).toContain('中路');
    expect(m0DefeatWorstWave.highlights[1].title).not.toContain('左翼');
  });

  it('builds a deterministic 20-wave timeline with clean/tower_loss/beacon_hit/fatal/unreached statuses and boss/beast metadata', () => {
    const defeatReport = buildMatchSummaryReport(
      makeBaseInput({
        victory: false,
        wave: 12,
        maxWaves: 20,
        beaconHp: 0,
        fatalWave: 12,
        fatalLane: 'right',
        waves: [
          {
            wave: 5,
            isBossWave: true,
            bossName: '裂垣铁颚',
            bossSlain: true,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 800, mid: 1400, right: 600 },
            towersLostByLane: { left: 0, mid: 1, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 100, mid: 100, right: 100 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
          {
            wave: 6,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: true,
            towerDamageByLane: { left: 400, mid: 500, right: 400 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 100, mid: 100, right: 100 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
          {
            wave: 10,
            isBossWave: true,
            bossName: '幽帷织夜者',
            bossSlain: true,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1200, mid: 1500, right: 2200 },
            towersLostByLane: { left: 0, mid: 0, right: 1 },
            beaconDamageByLane: { left: 0, mid: 0, right: 450 },
            totalBeaconDamage: 450,
            minBeaconHpAfterWave: 2050,
            minInnerHpPctByLane: { left: 100, mid: 95, right: 60 },
            heroDeaths: 1,
            playerDeaths: 0,
          },
          {
            wave: 12,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 600, mid: 900, right: 1800 },
            towersLostByLane: { left: 0, mid: 0, right: 1 },
            beaconDamageByLane: { left: 0, mid: 0, right: 2050 },
            totalBeaconDamage: 2050,
            minBeaconHpAfterWave: 0,
            minInnerHpPctByLane: { left: 100, mid: 92, right: 0 },
            heroDeaths: 2,
            playerDeaths: 1,
          },
        ],
      }),
    );

    const tl = defeatReport.waveTimeline;
    expect(tl).toHaveLength(20);
    // W1 reached & clean
    expect(tl[0].status).toBe('clean');
    expect(tl[0].reached).toBe(true);
    expect(tl[0].tooltip).toContain('稳守无失塔');
    // W5 Boss slain + 1 tower lost
    expect(tl[4].status).toBe('tower_loss');
    expect(tl[4].isBossWave).toBe(true);
    expect(tl[4].bossSlain).toBe(true);
    expect(tl[4].tooltip).toContain('裂垣铁颚·已斩杀');
    expect(tl[4].tooltip).toContain('失塔 1 座');
    // W6 Beast slain & clean
    expect(tl[5].status).toBe('clean');
    expect(tl[5].beastSlain).toBe(true);
    expect(tl[5].tooltip).toContain('斩夜幕巨兽');
    // W10 Boss + beacon hit
    expect(tl[9].status).toBe('beacon_hit');
    expect(tl[9].totalBeaconDamage).toBe(450);
    expect(tl[9].tooltip).toContain('烽火受损 -450');
    // W12 fatal wave is always the single peak danger wave on defeat
    expect(tl[11].status).toBe('fatal');
    expect(tl[11].isPeakDanger).toBe(true);
    expect(tl[11].tooltip).toContain('▲ 最险');
    expect(tl[11].tooltip).toContain('烽火熄灭 -2,050');
    expect(tl.filter((n) => n.isPeakDanger)).toHaveLength(1);
    // W15 & W20 unreached still mark milestone boss waves
    expect(tl[14].status).toBe('unreached');
    expect(tl[14].reached).toBe(false);
    expect(tl[14].isBossWave).toBe(true);
    expect(tl[14].tooltip).toContain('未抵达（首领波）');
    expect(tl[19].status).toBe('unreached');
    expect(tl[19].isBossWave).toBe(true);

    // Victory W20 Crown Shatter marks crownShattered and has 0 unreached / 0 fatal nodes
    const victoryReport = buildMatchSummaryReport(
      makeBaseInput({
        victory: true,
        wave: 20,
        maxWaves: 20,
        waves: [
          {
            wave: 20,
            isBossWave: true,
            bossName: '黯蚀圣君',
            bossSlain: true,
            crownShattered: true,
            beastSlain: false,
            towerDamageByLane: { left: 1000, mid: 1200, right: 1100 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 100, mid: 100, right: 100 },
            heroDeaths: 0,
            playerDeaths: 0,
          },
        ],
      }),
    );
    expect(victoryReport.waveTimeline.every((n) => n.reached && n.status !== 'fatal')).toBe(true);
    expect(victoryReport.waveTimeline[19].crownShattered).toBe(true);
    expect(victoryReport.waveTimeline[19].tooltip).toContain('破盾斩杀');

    // Live in-progress match (victory=false, fatalWave=null, beaconHp>0) must NEVER tag current wave as fatal
    const inProgressReport = buildMatchSummaryReport(
      makeBaseInput({
        victory: false,
        wave: 6,
        maxWaves: 20,
        beaconHp: 2500,
        fatalWave: null,
        waves: [],
      }),
    );
    expect(inProgressReport.waveTimeline[5].reached).toBe(true);
    expect(inProgressReport.waveTimeline[5].status).toBe('clean');
    expect(inProgressReport.waveTimeline[5].tooltip).not.toContain('烽火熄灭');
    expect(inProgressReport.waveTimeline[6].status).toBe('unreached');

    // M0 single-lane 5-wave defeat at W3 must NOT mark unreached W5 as a milestone Boss wave
    const m0DefeatTimeline = buildMatchSummaryReport(
      makeBaseInput({
        mode: 'm0_single_lane',
        victory: false,
        wave: 3,
        maxWaves: 5,
        beaconHp: 0,
        fatalWave: 3,
        fatalLane: 'mid',
        waves: [],
      }),
    ).waveTimeline;
    expect(m0DefeatTimeline).toHaveLength(5);
    expect(m0DefeatTimeline[2].status).toBe('fatal');
    expect(m0DefeatTimeline[4].status).toBe('unreached');
    expect(m0DefeatTimeline[4].isBossWave).toBe(false);
    expect(m0DefeatTimeline[4].tooltip).not.toContain('首领波');

    // Victory with multiple dangerous waves selects the single highest beacon-damage wave as isPeakDanger
    const multiDangerVictory = buildMatchSummaryReport(
      makeBaseInput({
        victory: true,
        wave: 20,
        maxWaves: 20,
        beaconHp: 1840,
        waves: [
          {
            wave: 8,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 800, mid: 1000, right: 3200 },
            towersLostByLane: { left: 0, mid: 0, right: 1 },
            beaconDamageByLane: { left: 0, mid: 0, right: 0 },
            totalBeaconDamage: 0,
            minBeaconHpAfterWave: 2500,
            minInnerHpPctByLane: { left: 100, mid: 100, right: 90 },
            heroDeaths: 1,
            playerDeaths: 0,
          },
          {
            wave: 15,
            isBossWave: true,
            bossName: '烬骸巨像',
            bossSlain: true,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1400, mid: 2100, right: 3900 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 340 },
            totalBeaconDamage: 340,
            minBeaconHpAfterWave: 2160,
            minInnerHpPctByLane: { left: 100, mid: 90, right: 64 },
            heroDeaths: 1,
            playerDeaths: 0,
          },
          {
            wave: 18,
            isBossWave: false,
            bossName: null,
            bossSlain: false,
            crownShattered: false,
            beastSlain: false,
            towerDamageByLane: { left: 1500, mid: 1800, right: 4100 },
            towersLostByLane: { left: 0, mid: 0, right: 0 },
            beaconDamageByLane: { left: 0, mid: 0, right: 320 },
            totalBeaconDamage: 320,
            minBeaconHpAfterWave: 1840,
            minInnerHpPctByLane: { left: 100, mid: 88, right: 54 },
            heroDeaths: 1,
            playerDeaths: 0,
          },
        ],
      }),
    );
    const peakNodes = multiDangerVictory.waveTimeline.filter((n) => n.isPeakDanger);
    expect(peakNodes).toHaveLength(1);
    expect(peakNodes[0].wave).toBe(15);
    expect(peakNodes[0].tooltip).toContain('▲ 最险');

    // Fresh zero-threat match must NOT falsely mark any wave as peak danger
    expect(inProgressReport.waveTimeline.some((n) => n.isPeakDanger)).toBe(false);
  });

  it('tracks live fortified Lv.2/Lv.3 tower ranks in SimWorld.getMatchSummary and counts only surviving fortified towers', () => {
    const world = new SimWorld({
      seed: 20261209,
      mode: 'standard_three_lane',
    });
    const initView = world.getReadOnlyWorldView();
    const leftOuter = initView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    const midOuter = initView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;

    // Starting gold (500g) allows upgrading Left Outer to Lv.2 (120g) and Mid Outer to Lv.2 (120g) + Lv.3 (240g -> 480g total)
    world.enqueueCommand({ type: 'upgrade_tower', towerId: leftOuter.id });
    world.enqueueCommand({ type: 'upgrade_tower', towerId: midOuter.id });
    world.enqueueCommand({ type: 'upgrade_tower', towerId: midOuter.id });
    world.step();

    const summary = world.getMatchSummary();
    const leftSummary = summary.lanes.find((l) => l.lane === 'left')!;
    const midSummary = summary.lanes.find((l) => l.lane === 'mid')!;
    expect(leftSummary.tiers.find((t) => t.tier === 'outer')?.towerLevel).toBe(2);
    expect(midSummary.tiers.find((t) => t.tier === 'outer')?.towerLevel).toBe(3);
    expect(leftSummary.tiers.find((t) => t.tier === 'wall')?.towerLevel).toBe(1);
    expect(summary.fortifiedTowersAlive).toBe(2);

    // Dead fortified tower must NOT be counted in fortifiedTowersAlive
    const mixedReport = buildMatchSummaryReport(
      makeBaseInput({
        lanes: [
          {
            lane: 'left',
            defenderHeroName: '铁壁',
            towersAlive: 2,
            towersTotal: 3,
            tiers: [
              { tier: 'outer', alive: false, hpPct: 0, towerLevel: 3, lostWave: 12, rebuiltCount: 0 },
              { tier: 'wall', alive: true, hpPct: 88, towerLevel: 3, lostWave: null, rebuiltCount: 1 },
              { tier: 'inner', alive: true, hpPct: 100, towerLevel: 2, lostWave: null, rebuiltCount: 0 },
            ],
            towerDamageTaken: 4200,
            towersLost: 1,
            towersRebuilt: 1,
            beaconDamageTaken: 0,
            firstInnerFallWave: null,
            minInnerTowerHpPct: 100,
          },
        ],
      }),
    );
    expect(mixedReport.fortifiedTowersAlive).toBe(2);
  });
});
