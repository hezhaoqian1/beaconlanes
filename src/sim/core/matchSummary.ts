import type {
  BattlefieldMapId,
  EntityId,
  HeroId,
  LaneId,
  TowerTier,
} from '../contracts.ts';
import { DEFAULT_DIFFICULTY, type GameDifficulty } from './difficulty.ts';
import { DEFAULT_MAP_ID } from '../lanes/map.ts';

export type MatchSummaryMode = 'm0_single_lane' | 'standard_three_lane';

export const ALL_SUMMARY_LANES: readonly LaneId[] = ['left', 'mid', 'right'];
export const ALL_TOWER_TIERS: readonly TowerTier[] = ['outer', 'wall', 'inner'];

const LANE_LABELS: Record<LaneId, string> = {
  left: '左翼',
  mid: '中路',
  right: '右翼',
};

export interface TowerTierSummary {
  readonly tier: TowerTier;
  readonly alive: boolean;
  readonly hpPct: number;
  readonly towerLevel?: number;
  readonly lostWave: number | null;
  readonly rebuiltCount: number;
}

export interface LaneMatchSummary {
  readonly lane: LaneId;
  readonly defenderHeroName: string | null;
  readonly towersAlive: number;
  readonly towersTotal: number;
  readonly tiers: readonly TowerTierSummary[];
  readonly towerDamageTaken: number;
  readonly towersLost: number;
  readonly towersRebuilt: number;
  readonly beaconDamageTaken: number;
  readonly firstInnerFallWave: number | null;
  readonly minInnerTowerHpPct: number;
  readonly status: 'solid' | 'strained' | 'breached';
}

export interface HeroMatchStats {
  readonly entityId: EntityId;
  readonly heroId: HeroId;
  readonly name: string;
  readonly isPlayer: boolean;
  readonly assignedLane: LaneId;
  readonly level: number;
  readonly kills: number;
  readonly deaths: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly healingDone: number;
  readonly shieldGranted: number;
  readonly isMvp: boolean;
}

export interface WaveMatchSample {
  readonly wave: number;
  readonly isBossWave: boolean;
  readonly bossName: string | null;
  readonly bossSlain: boolean;
  readonly crownShattered: boolean;
  readonly beastSlain: boolean;
  readonly towerDamageByLane: Readonly<Record<LaneId, number>>;
  readonly towersLostByLane: Readonly<Record<LaneId, number>>;
  readonly beaconDamageByLane: Readonly<Record<LaneId, number>>;
  readonly totalBeaconDamage: number;
  readonly minBeaconHpAfterWave: number;
  readonly minInnerHpPctByLane: Readonly<Record<LaneId, number>>;
  readonly heroDeaths: number;
  readonly playerDeaths: number;
}

export type MatchHighlightTone = 'danger' | 'clutch' | 'triumph' | 'hero';

export interface MatchHighlight {
  readonly tone: MatchHighlightTone;
  readonly tag: string;
  readonly title: string;
  readonly detail: string;
}

export type WaveTimelineStatus = 'unreached' | 'clean' | 'tower_loss' | 'beacon_hit' | 'fatal';

export interface WaveTimelineNode {
  readonly wave: number;
  readonly reached: boolean;
  readonly isBossWave: boolean;
  readonly bossName: string | null;
  readonly bossSlain: boolean;
  readonly crownShattered: boolean;
  readonly beastSlain: boolean;
  readonly towersLost: number;
  readonly totalTowerDamage: number;
  readonly totalBeaconDamage: number;
  readonly heroDeaths: number;
  readonly status: WaveTimelineStatus;
  readonly isPeakDanger: boolean;
  readonly tooltip: string;
}

export interface MatchSummaryReport {
  readonly mode: MatchSummaryMode;
  readonly mapId: BattlefieldMapId;
  readonly difficulty: GameDifficulty;
  readonly victory: boolean;
  readonly wave: number;
  readonly maxWaves: number;
  readonly durationSec: number;
  readonly seed: number;
  readonly kills: number;
  readonly lastHits: number;
  readonly totalGold: number;
  readonly beaconHp: number;
  readonly beaconMaxHp: number;
  readonly bossesSlain: number;
  readonly beastsSlain: number;
  readonly fortifiedTowersAlive: number;
  readonly altarAllyCaptures: number;
  readonly altarEnemyCaptures: number;
  readonly fatalWave: number | null;
  readonly fatalLane: LaneId | null;
  readonly fatalAttackerName: string | null;
  readonly verdictLine: string;
  readonly lanes: readonly LaneMatchSummary[];
  readonly heroes: readonly HeroMatchStats[];
  readonly highlights: readonly MatchHighlight[];
  readonly waveTimeline: readonly WaveTimelineNode[];
}

export interface BuildMatchSummaryInput {
  readonly mode: MatchSummaryMode;
  readonly mapId?: BattlefieldMapId;
  readonly difficulty?: GameDifficulty;
  readonly victory: boolean;
  readonly wave: number;
  readonly maxWaves: number;
  readonly durationSec: number;
  readonly seed: number;
  readonly kills: number;
  readonly lastHits: number;
  readonly totalGold: number;
  readonly beaconHp: number;
  readonly beaconMaxHp: number;
  readonly bossesSlain: number;
  readonly beastsSlain: number;
  readonly altarAllyCaptures?: number;
  readonly altarEnemyCaptures?: number;
  readonly fatalWave: number | null;
  readonly fatalLane: LaneId | null;
  readonly fatalAttackerName: string | null;
  readonly lanes: readonly Omit<LaneMatchSummary, 'status'>[];
  readonly heroes: readonly Omit<HeroMatchStats, 'isMvp'>[];
  readonly waves: readonly WaveMatchSample[];
}

export function formatCompactStat(value: number): string {
  const v = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  if (v >= 100000) {
    return `${(v / 1000).toFixed(0)}k`;
  }
  if (v >= 10000) {
    return `${(v / 1000).toFixed(1)}k`;
  }
  return v.toLocaleString('en-US');
}

export function formatMatchDuration(durationSec: number): string {
  const totalSec = Math.max(0, Math.floor(Number.isFinite(durationSec) ? durationSec : 0));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function inferLaneFromWorldX(x: number): LaneId {
  if (x < 420) {
    return 'left';
  }
  if (x > 780) {
    return 'right';
  }
  return 'mid';
}

function classifyLaneStatus(lane: Omit<LaneMatchSummary, 'status'>): LaneMatchSummary['status'] {
  if (lane.towersTotal > 0 && lane.towersAlive === 0) {
    return 'breached';
  }
  if (lane.beaconDamageTaken >= 500) {
    return 'breached';
  }
  if (lane.towersAlive < lane.towersTotal || lane.beaconDamageTaken > 0 || lane.minInnerTowerHpPct < 70) {
    return 'strained';
  }
  return 'solid';
}

function computeMvpScore(h: Omit<HeroMatchStats, 'isMvp'>): number {
  return (
    h.damageDealt +
    h.damageTaken * 0.65 +
    (h.healingDone + h.shieldGranted) * 1.15 +
    h.kills * 120 -
    h.deaths * 900
  );
}

function findPrimaryDefeatLane(
  lanes: readonly LaneMatchSummary[],
  fatalLane: LaneId | null,
): LaneMatchSummary | null {
  if (lanes.length === 0) {
    return null;
  }
  const byBeacon = [...lanes].sort((a, b) => {
    if (b.beaconDamageTaken !== a.beaconDamageTaken) {
      return b.beaconDamageTaken - a.beaconDamageTaken;
    }
    if (a.towersAlive !== b.towersAlive) {
      return a.towersAlive - b.towersAlive;
    }
    return b.towerDamageTaken - a.towerDamageTaken;
  });
  if (byBeacon[0].beaconDamageTaken > 0) {
    // Prefer the fatal lane if it also dealt significant beacon damage (>= 35% of max lane)
    if (fatalLane) {
      const fatalEntry = lanes.find((l) => l.lane === fatalLane);
      if (fatalEntry && fatalEntry.beaconDamageTaken >= byBeacon[0].beaconDamageTaken * 0.35) {
        return fatalEntry;
      }
    }
    return byBeacon[0];
  }
  if (fatalLane) {
    const fatalEntry = lanes.find((l) => l.lane === fatalLane);
    if (fatalEntry) {
      return fatalEntry;
    }
  }
  return byBeacon[0];
}

function getTwinAltarCenterBeaconDamage(
  input: BuildMatchSummaryInput,
  activeLaneIds: readonly LaneId[],
): number {
  if (input.mapId !== 'twin_altar' || activeLaneIds.includes('mid')) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < input.waves.length; i++) {
    total += Math.max(0, input.waves[i].beaconDamageByLane.mid);
  }
  return total;
}

function isTwinAltarCenterPrimaryDefeat(
  input: BuildMatchSummaryInput,
  lanes: readonly LaneMatchSummary[],
  altarMidBeaconDmg: number,
): boolean {
  if (input.mapId !== 'twin_altar' || lanes.some((l) => l.lane === 'mid')) {
    return false;
  }
  let maxWingBeaconDmg = 0;
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i].beaconDamageTaken > maxWingBeaconDmg) {
      maxWingBeaconDmg = lanes[i].beaconDamageTaken;
    }
  }
  if (altarMidBeaconDmg > 0 && altarMidBeaconDmg > maxWingBeaconDmg) {
    return true;
  }
  return (
    input.fatalLane === 'mid' &&
    (maxWingBeaconDmg === 0 || altarMidBeaconDmg >= maxWingBeaconDmg * 0.35)
  );
}

function buildHighlights(
  input: BuildMatchSummaryInput,
  lanes: readonly LaneMatchSummary[],
  heroes: readonly HeroMatchStats[],
): readonly MatchHighlight[] {
  const highlights: MatchHighlight[] = [];
  const activeLaneIds: readonly LaneId[] =
    lanes.length > 0 ? lanes.map((l) => l.lane) : ALL_SUMMARY_LANES;
  const altarMidBeaconDmg = getTwinAltarCenterBeaconDamage(input, activeLaneIds);
  const totalHeroDamage = heroes.reduce((sum, h) => sum + h.damageDealt, 0);
  const mvp = heroes.find((h) => h.isMvp) ?? heroes[0] ?? null;
  const topTank = [...heroes].sort((a, b) => b.damageTaken - a.damageTaken)[0] ?? null;
  const topSupport = [...heroes].sort(
    (a, b) => b.healingDone + b.shieldGranted - (a.healingDone + a.shieldGranted),
  )[0] ?? null;

  if (!input.victory) {
    // Highlight 1: Where & why the player lost
    const centerDefeat = isTwinAltarCenterPrimaryDefeat(input, lanes, altarMidBeaconDmg);
    const breachLane = centerDefeat ? null : findPrimaryDefeatLane(lanes, input.fatalLane);
    const totalBeaconDmg = Math.max(
      1,
      lanes.reduce((sum, l) => sum + l.beaconDamageTaken, 0) + altarMidBeaconDmg,
    );
    const lossWave = input.fatalWave ?? input.wave;
    if (centerDefeat) {
      const sharePct = Math.min(100, Math.round((altarMidBeaconDmg / totalBeaconDmg) * 100));
      const detail =
        altarMidBeaconDmg > 0
          ? `星渊古坛失控导致夜潮突袭队直扑中轴，累计对烽火台造成 ${formatCompactStat(altarMidBeaconDmg)} 伤害（占总失血 ${sharePct}%）。下局可在第 2 波起主控及时控坛、阻断敌军夺坛狂涌。`
          : `第 ${lossWave} 波中央星坛突袭队（${input.fatalAttackerName ?? '夜潮突袭军'}）沿中轴直击烽火台。下局可在第 2 波起主控及时控坛、阻断敌军夺坛狂涌。`;
      highlights.push({
        tone: 'danger',
        tag: '致命崩口',
        title: `第 ${lossWave} 波 · 星坛中轴失守`,
        detail,
      });
    } else if (breachLane) {
      const laneName = LANE_LABELS[breachLane.lane];
      const sharePct = Math.min(
        100,
        Math.round((breachLane.beaconDamageTaken / totalBeaconDmg) * 100),
      );
      const towerDesc =
        breachLane.towersAlive === 0
          ? '三座防线塔全部失守'
          : `仅剩 ${breachLane.towersAlive}/${breachLane.towersTotal} 座防线塔`;
      const innerTier = breachLane.tiers.find((t) => t.tier === 'inner');
      const keyInnerFallWave =
        innerTier && !innerTier.alive && innerTier.lostWave !== null
          ? innerTier.lostWave
          : breachLane.firstInnerFallWave;
      const earlyNote =
        keyInnerFallWave !== null && keyInnerFallWave < lossWave
          ? `内城塔早在第 ${keyInnerFallWave} 波告破，`
          : '';
      const defenderTip = breachLane.defenderHeroName
        ? `下局可提前回防${laneName}、及时修补/重建防塔，或调整随从分路让清线/承伤更稳的英雄镇守${laneName}。`
        : `下局可优先修补${laneName}防塔并在高压波提前补防。`;
      const detail =
        breachLane.beaconDamageTaken > 0
          ? `${laneName}${towerDesc}；${earlyNote}该路敌军累计对烽火台造成 ${formatCompactStat(breachLane.beaconDamageTaken)} 伤害（占总失血 ${sharePct}%）。${defenderTip}`
          : `${laneName}${towerDesc}（累计承塔伤 ${formatCompactStat(breachLane.towerDamageTaken)}），第 ${lossWave} 波被${input.fatalAttackerName ?? '夜潮敌军'}击毁烽火台。${defenderTip}`;
      highlights.push({
        tone: 'danger',
        tag: '致命崩口',
        title: `第 ${lossWave} 波 · ${laneName}防线告破`,
        detail,
      });
    } else {
      highlights.push({
        tone: 'danger',
        tag: '致命崩口',
        title: `第 ${lossWave} 波 · 烽火台失守`,
        detail: `第 ${lossWave} 波防线被${input.fatalAttackerName ?? '夜潮敌军'}突破，烽火台熄灭。`,
      });
    }

    // Highlight 2: Turning point before defeat (inner tower collapse / heaviest wave / hero death spike)
    let addedTurningPoint = false;
    const breachInnerTier = breachLane?.tiers.find((t) => t.tier === 'inner');
    const turnInnerWave =
      breachInnerTier && !breachInnerTier.alive && breachInnerTier.lostWave !== null
        ? breachInnerTier.lostWave
        : (breachLane?.firstInnerFallWave ?? null);
    if (breachLane && turnInnerWave !== null && turnInnerWave < lossWave) {
      const turnWave = turnInnerWave;
      const sample = input.waves.find((w) => w.wave === turnWave);
      const laneName = LANE_LABELS[breachLane.lane];
      const waveTwDmg = sample ? sample.towerDamageByLane[breachLane.lane] : 0;
      const waveLost = sample ? sample.towersLostByLane[breachLane.lane] : 1;
      const bossNote = sample?.bossName ? `（${sample.bossName}）` : '';
      highlights.push({
        tone: 'clutch',
        tag: '防线转折',
        title: `第 ${turnWave} 波 · ${laneName}内城塔告破${bossNote}`,
        detail: `该波${laneName}单波承受 ${formatCompactStat(waveTwDmg)} 塔伤、丢失 ${Math.max(1, waveLost)} 座防塔，失去内城屏障后烽火台直接暴露在夜潮兵线面前。`,
      });
      addedTurningPoint = true;
    }

    if (!addedTurningPoint && input.waves.length > 0) {
      // Check for a heavy non-final wave (or highest death/pressure wave)
      let worstWave: WaveMatchSample | null = null;
      let worstScore = -1;
      for (let i = 0; i < input.waves.length; i++) {
        const w = input.waves[i];
        let totalTwDmg = 0;
        let totalLost = 0;
        for (let l = 0; l < activeLaneIds.length; l++) {
          const lane = activeLaneIds[l];
          totalTwDmg += w.towerDamageByLane[lane];
          totalLost += w.towersLostByLane[lane];
        }
        const score = totalTwDmg + totalLost * 1800 + w.playerDeaths * 2200 + (w.wave < lossWave ? 500 : 0);
        if (score > worstScore) {
          worstScore = score;
          worstWave = w;
        }
      }
      if (worstWave && worstScore > 0) {
        const lanesRanked = [...activeLaneIds].sort(
          (a, b) => worstWave!.towerDamageByLane[b] - worstWave!.towerDamageByLane[a],
        );
        const heaviestLane = lanesRanked[0];
        const heaviestDmg = worstWave.towerDamageByLane[heaviestLane];
        let totalLost = 0;
        for (let l = 0; l < activeLaneIds.length; l++) {
          totalLost += worstWave.towersLostByLane[activeLaneIds[l]];
        }
        const deathNote =
          worstWave.playerDeaths >= 2
            ? `主控单波阵亡 ${worstWave.playerDeaths} 次导致中段守线空窗，`
            : worstWave.heroDeaths >= 2
              ? `全队单波阵亡 ${worstWave.heroDeaths} 次导致防线吃紧，`
              : '';
        highlights.push({
          tone: 'clutch',
          tag: '高压拐点',
          title: worstWave.bossName
            ? `第 ${worstWave.wave} 波 · ${worstWave.bossName}强攻`
            : `第 ${worstWave.wave} 波 · ${LANE_LABELS[heaviestLane]}承压峰值`,
          detail: `${deathNote}${LANE_LABELS[heaviestLane]}单波承受 ${formatCompactStat(heaviestDmg)} 塔伤${totalLost > 0 ? `、全线失塔 ${totalLost} 座` : ''}，成为本局最大消耗波次。`,
        });
        addedTurningPoint = true;
      }
    }

    if (!addedTurningPoint && mvp) {
      const dmgShare = totalHeroDamage > 0 ? Math.round((mvp.damageDealt / totalHeroDamage) * 100) : 0;
      highlights.push({
        tone: 'hero',
        tag: '顽强抵抗',
        title: `${mvp.name} 扛起全队输出`,
        detail: `${mvp.name} 全场打出 ${formatCompactStat(mvp.damageDealt)} 伤害（占全队 ${dmgShare}%）、击杀 ${mvp.kills}，保持此发育节奏并守好弱路即可翻盘。`,
      });
    }

    return highlights.slice(0, 2);
  }

  // === VICTORY HIGHLIGHTS ===
  const beaconPct =
    input.beaconMaxHp > 0 ? Math.round((input.beaconHp / input.beaconMaxHp) * 100) : 100;
  const totalTowersAlive = lanes.reduce((sum, l) => sum + l.towersAlive, 0);
  const totalTowersMax = lanes.reduce((sum, l) => sum + l.towersTotal, 0);

  // Highlight 1: Narrowest clutch ("差点破线") OR Flawless iron defense ("全线铁壁")
  let worstBeaconWave: WaveMatchSample | null = null;
  for (let i = 0; i < input.waves.length; i++) {
    const w = input.waves[i];
    if (
      w.totalBeaconDamage > 0 &&
      (!worstBeaconWave || w.totalBeaconDamage > worstBeaconWave.totalBeaconDamage)
    ) {
      worstBeaconWave = w;
    }
  }

  if (worstBeaconWave && (worstBeaconWave.totalBeaconDamage >= 200 || beaconPct <= 75)) {
    const topLane = [...activeLaneIds].sort(
      (a, b) => worstBeaconWave!.beaconDamageByLane[b] - worstBeaconWave!.beaconDamageByLane[a],
    )[0];
    const isTwinAltarCenterRaid =
      input.mapId === 'twin_altar' &&
      !activeLaneIds.includes('mid') &&
      worstBeaconWave.beaconDamageByLane.mid > worstBeaconWave.beaconDamageByLane[topLane];
    const laneName = isTwinAltarCenterRaid ? '星坛中轴' : LANE_LABELS[topLane];
    const minHp = Math.max(1, Math.round(worstBeaconWave.minBeaconHpAfterWave));
    const minPct =
      input.beaconMaxHp > 0 ? Math.max(1, Math.round((minHp / input.beaconMaxHp) * 100)) : 100;
    highlights.push({
      tone: 'clutch',
      tag: '差点破线',
      title: `第 ${worstBeaconWave.wave} 波 · ${laneName}险些破线`,
      detail: `${isTwinAltarCenterRaid ? '星坛中轴突袭敌军' : `${laneName}夜潮`}冲至烽火台前造成 ${formatCompactStat(worstBeaconWave.totalBeaconDamage)} 伤害，烽火一度跌至 ${formatCompactStat(minHp)}/${formatCompactStat(input.beaconMaxHp)}（${minPct}%），全队极限回防守下胜局！`,
    });
  } else {
    // Find narrowest inner-tower survival or heaviest tower-pressure wave across active lanes only
    let closestWave: WaveMatchSample | null = null;
    let closestLane: LaneId = activeLaneIds[0];
    let closestInnerPct = 101;
    let heaviestTwWave: WaveMatchSample | null = null;
    let heaviestTwLane: LaneId = activeLaneIds[0];
    let heaviestTwDmg = 0;

    for (let i = 0; i < input.waves.length; i++) {
      const w = input.waves[i];
      for (let l = 0; l < activeLaneIds.length; l++) {
        const lane = activeLaneIds[l];
        const innerPct = w.minInnerHpPctByLane[lane];
        if (innerPct < closestInnerPct) {
          closestInnerPct = innerPct;
          closestWave = w;
          closestLane = lane;
        }
        const td = w.towerDamageByLane[lane];
        if (td > heaviestTwDmg) {
          heaviestTwDmg = td;
          heaviestTwWave = w;
          heaviestTwLane = lane;
        }
      }
    }

    if (closestWave && closestInnerPct <= 55) {
      const laneName = LANE_LABELS[closestLane];
      const td = closestWave.towerDamageByLane[closestLane];
      const detail =
        closestInnerPct <= 0
          ? `${laneName}单波承受 ${formatCompactStat(td)} 塔伤、内城塔失守告急，但全队死卡高地缺口未让烽火台陷落！`
          : `${laneName}单波承受 ${formatCompactStat(td)} 塔伤，内城塔血量一度跌至 ${Math.round(closestInnerPct)}%，险险卡线守住未漏烽火！`;
      highlights.push({
        tone: 'clutch',
        tag: '差点破线',
        title: `第 ${closestWave.wave} 波 · ${laneName}绝境稳线`,
        detail,
      });
    } else if (beaconPct >= 100 && totalTowersAlive >= Math.max(1, totalTowersMax - 2)) {
      const flawlessTitle =
        lanes.length === 1
          ? '烽火无伤 · 守垣固若金汤'
          : input.mapId === 'twin_altar' || lanes.length === 2
            ? '烽火无伤 · 双翼固若金汤'
            : '烽火无伤 · 三路固若金汤';
      highlights.push({
        tone: 'triumph',
        tag: '全线铁壁',
        title: flawlessTitle,
        detail: `打满 ${input.maxWaves} 波烽火台 ${formatCompactStat(input.beaconHp)}/${formatCompactStat(input.beaconMaxHp)} 毫发无损，全线共守住 ${totalTowersAlive}/${totalTowersMax} 座防线塔！`,
      });
    } else if (heaviestTwWave && heaviestTwDmg > 0) {
      const laneName = LANE_LABELS[heaviestTwLane];
      highlights.push({
        tone: 'clutch',
        tag: '硬仗时刻',
        title: `第 ${heaviestTwWave.wave} 波 · 顶住${laneName}狂潮`,
        detail: `${laneName}单波吃下全场最高的 ${formatCompactStat(heaviestTwDmg)} 塔伤，全队稳住节奏并将优势保持到第 ${input.maxWaves} 波终局！`,
      });
    } else {
      highlights.push({
        tone: 'triumph',
        tag: '守垣凯旋',
        title: `第 ${input.maxWaves} 波 · 终局稳健收官`,
        detail: `成功抵御全部 ${input.maxWaves} 波夜潮，烽火台稳守 ${formatCompactStat(input.beaconHp)}/${formatCompactStat(input.beaconMaxHp)}（${beaconPct}%）。`,
      });
    }
  }

  // Highlight 2: Accomplishment / Crown Shatter / Hero MVP synergy
  const crownWave = input.waves.find((w) => w.crownShattered);
  if (crownWave && mvp) {
    highlights.push({
      tone: 'triumph',
      tag: '终局高光',
      title: `第 ${crownWave.wave} 波 · 破盾斩首领`,
      detail: `正面击碎黯蚀圣君护盾并全歼 ${input.bossesSlain} 名首领；${mvp.name} 荣膺本局 MVP（输出 ${formatCompactStat(mvp.damageDealt)} · 击杀 ${formatCompactStat(mvp.kills)}）。`,
    });
  } else if (mvp) {
    const dmgShare = totalHeroDamage > 0 ? Math.round((mvp.damageDealt / totalHeroDamage) * 100) : 0;
    const secondaryParts: string[] = [];
    if (topTank && topTank.entityId !== mvp.entityId && topTank.damageTaken > 0) {
      secondaryParts.push(`${topTank.name} 承伤 ${formatCompactStat(topTank.damageTaken)} 稳住前排`);
    }
    const topSupportTotal = topSupport ? topSupport.healingDone + topSupport.shieldGranted : 0;
    if (
      topSupport &&
      topSupport.entityId !== mvp.entityId &&
      topSupport.entityId !== topTank?.entityId &&
      topSupportTotal >= 1500
    ) {
      secondaryParts.push(`${topSupport.name} 治疗护盾 ${formatCompactStat(topSupportTotal)}`);
    } else if (input.bossesSlain >= 4) {
      secondaryParts.push(`全队通杀全部 ${input.bossesSlain} 位里程碑首领`);
    }
    const partnerNote = secondaryParts.length > 0 ? `，${secondaryParts.join('、')}` : '';
    highlights.push({
      tone: 'hero',
      tag: '本局 MVP',
      title: `${mvp.name} 主导胜局（输出占比 ${dmgShare}%）`,
      detail: `${mvp.name} 全场轰出 ${formatCompactStat(mvp.damageDealt)} 伤害、斩获 ${formatCompactStat(mvp.kills)} 击杀${partnerNote}！`,
    });
  }

  return highlights.slice(0, 2);
}

function buildWaveTimeline(
  input: BuildMatchSummaryInput,
  activeLaneIds: readonly LaneId[],
): readonly WaveTimelineNode[] {
  const totalWaves = Math.max(
    1,
    Math.min(30, Math.round(Number.isFinite(input.maxWaves) ? input.maxWaves : 20)),
  );
  const reachedWave = Math.max(0, Math.round(Number.isFinite(input.wave) ? input.wave : 0));
  const matchLost = !input.victory && (input.fatalWave !== null || input.beaconHp <= 0);
  const fatalWaveNum = matchLost ? (input.fatalWave ?? reachedWave) : null;

  const sampleByWave = new Map<number, WaveMatchSample>();
  for (let i = 0; i < input.waves.length; i++) {
    const s = input.waves[i];
    if (Number.isFinite(s.wave) && s.wave >= 1) {
      sampleByWave.set(Math.round(s.wave), s);
    }
  }

  const draftNodes: Array<{
    wave: number;
    reached: boolean;
    isBossWave: boolean;
    bossName: string | null;
    bossSlain: boolean;
    crownShattered: boolean;
    beastSlain: boolean;
    towersLost: number;
    totalTowerDamage: number;
    totalBeaconDamage: number;
    heroDeaths: number;
    status: WaveTimelineStatus;
    baseTooltip: string;
  }> = [];

  let peakDangerWave: number | null = null;
  let peakDangerScore = 0;

  for (let w = 1; w <= totalWaves; w++) {
    const sample = sampleByWave.get(w);
    const reached = w <= reachedWave || sample !== undefined;
    const isBossWave = sample
      ? sample.isBossWave
      : input.mode === 'standard_three_lane' && totalWaves >= 5 && w % 5 === 0;
    const bossName = sample?.bossName ?? null;
    const bossSlain = Boolean(sample?.bossSlain);
    const crownShattered = Boolean(sample?.crownShattered);
    const beastSlain = Boolean(sample?.beastSlain);

    let towersLost = 0;
    let totalTowerDamage = 0;
    if (sample) {
      for (let l = 0; l < activeLaneIds.length; l++) {
        const lane = activeLaneIds[l];
        towersLost += Math.max(0, Math.round(sample.towersLostByLane[lane] ?? 0));
        totalTowerDamage += Math.max(0, Math.round(sample.towerDamageByLane[lane] ?? 0));
      }
    }
    const totalBeaconDamage = sample ? Math.max(0, Math.round(sample.totalBeaconDamage)) : 0;
    const heroDeaths = sample ? Math.max(0, Math.round(sample.heroDeaths)) : 0;

    let status: WaveTimelineStatus;
    if (!reached) {
      status = 'unreached';
    } else if (fatalWaveNum !== null && w === fatalWaveNum) {
      status = 'fatal';
    } else if (totalBeaconDamage > 0) {
      status = 'beacon_hit';
    } else if (towersLost > 0) {
      status = 'tower_loss';
    } else {
      status = 'clean';
    }

    if (reached) {
      if (status === 'fatal') {
        peakDangerWave = w;
        peakDangerScore = Number.MAX_SAFE_INTEGER;
      } else if (
        peakDangerScore < Number.MAX_SAFE_INTEGER &&
        (totalBeaconDamage > 0 || towersLost > 0 || totalTowerDamage >= 2500 || heroDeaths >= 2)
      ) {
        const score =
          totalBeaconDamage * 12 + towersLost * 4000 + totalTowerDamage + heroDeaths * 600;
        if (score >= peakDangerScore && score > 0) {
          peakDangerScore = score;
          peakDangerWave = w;
        }
      }
    }

    let baseTooltip: string;
    if (!reached) {
      baseTooltip = `第 ${w} 波 · 未抵达${isBossWave ? '（首领波）' : ''}`;
    } else {
      const parts: string[] = [];
      if (bossName) {
        const bossTag = crownShattered ? '·破盾斩杀' : bossSlain ? '·已斩杀' : '';
        parts.push(`第 ${w} 波（${bossName}${bossTag}）`);
      } else if (isBossWave) {
        parts.push(`第 ${w} 波（首领波）`);
      } else {
        parts.push(`第 ${w} 波`);
      }

      if (status === 'fatal') {
        parts.push(
          totalBeaconDamage > 0
            ? `烽火熄灭 -${formatCompactStat(totalBeaconDamage)}`
            : '烽火熄灭',
        );
        if (towersLost > 0) {
          parts.push(`失塔 ${towersLost} 座`);
        }
      } else if (totalBeaconDamage > 0) {
        parts.push(`烽火受损 -${formatCompactStat(totalBeaconDamage)}`);
        if (towersLost > 0) {
          parts.push(`失塔 ${towersLost} 座`);
        }
      } else if (towersLost > 0) {
        parts.push(`失塔 ${towersLost} 座`);
      } else {
        parts.push('稳守无失塔');
      }

      if (beastSlain) {
        parts.push('斩夜幕巨兽');
      }
      if (totalTowerDamage > 0) {
        parts.push(`塔承伤 ${formatCompactStat(totalTowerDamage)}`);
      }
      if (heroDeaths > 0) {
        parts.push(`阵亡 ${heroDeaths}`);
      }
      baseTooltip = parts.join(' · ');
    }

    draftNodes.push({
      wave: w,
      reached,
      isBossWave,
      bossName,
      bossSlain,
      crownShattered,
      beastSlain,
      towersLost,
      totalTowerDamage,
      totalBeaconDamage,
      heroDeaths,
      status,
      baseTooltip,
    });
  }

  return draftNodes.map((n) => {
    const isPeakDanger = peakDangerWave !== null && n.wave === peakDangerWave;
    return {
      wave: n.wave,
      reached: n.reached,
      isBossWave: n.isBossWave,
      bossName: n.bossName,
      bossSlain: n.bossSlain,
      crownShattered: n.crownShattered,
      beastSlain: n.beastSlain,
      towersLost: n.towersLost,
      totalTowerDamage: n.totalTowerDamage,
      totalBeaconDamage: n.totalBeaconDamage,
      heroDeaths: n.heroDeaths,
      status: n.status,
      isPeakDanger,
      tooltip: isPeakDanger ? `▲ 最险 · ${n.baseTooltip}` : n.baseTooltip,
    };
  });
}

export function buildMatchSummaryReport(input: BuildMatchSummaryInput): MatchSummaryReport {
  const lanes: LaneMatchSummary[] = input.lanes.map((lane) => ({
    ...lane,
    status: classifyLaneStatus(lane),
  }));

  let fortifiedTowersAlive = 0;
  for (let i = 0; i < lanes.length; i++) {
    const tiers = lanes[i].tiers;
    for (let t = 0; t < tiers.length; t++) {
      const ti = tiers[t];
      if (
        ti.alive &&
        typeof ti.towerLevel === 'number' &&
        Number.isFinite(ti.towerLevel) &&
        Math.floor(ti.towerLevel) >= 2
      ) {
        fortifiedTowersAlive += 1;
      }
    }
  }

  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < input.heroes.length; i++) {
    const score = computeMvpScore(input.heroes[i]);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  const heroes: HeroMatchStats[] = input.heroes.map((h, idx) => ({
    ...h,
    isMvp: idx === bestIdx && input.heroes.length > 0,
  }));

  const activeLaneIds: readonly LaneId[] =
    lanes.length > 0 ? lanes.map((l) => l.lane) : ALL_SUMMARY_LANES;
  const highlights = buildHighlights(input, lanes, heroes);
  const waveTimeline = buildWaveTimeline(input, activeLaneIds);

  const beaconPct =
    input.beaconMaxHp > 0 ? Math.round((input.beaconHp / input.beaconMaxHp) * 100) : 0;
  let verdictLine: string;
  if (input.victory) {
    const aliveTowers = lanes.reduce((s, l) => s + l.towersAlive, 0);
    const totalTowers = lanes.reduce((s, l) => s + l.towersTotal, 0);
    const towerSummary =
      aliveTowers > 0 ? `守住 ${aliveTowers}/${totalTowers} 座防塔` : '背水死守烽火不灭';
    verdictLine = `抵御全部 ${input.maxWaves} 波夜潮 · 烽火余血 ${formatCompactStat(input.beaconHp)}/${formatCompactStat(input.beaconMaxHp)}（${beaconPct}%）· ${towerSummary}`;
  } else {
    const altarMidBeaconDmg = getTwinAltarCenterBeaconDamage(input, activeLaneIds);
    if (isTwinAltarCenterPrimaryDefeat(input, lanes, altarMidBeaconDmg)) {
      verdictLine = `止步第 ${input.wave}/${input.maxWaves} 波 · 星坛中轴遭夜潮突袭致烽火熄灭`;
    } else {
      const breach = findPrimaryDefeatLane(lanes, input.fatalLane);
      const laneText = breach ? `${LANE_LABELS[breach.lane]}防线失守` : '防线未能守住';
      verdictLine = `止步第 ${input.wave}/${input.maxWaves} 波 · ${laneText}致烽火熄灭`;
    }
  }

  return {
    mode: input.mode,
    mapId: input.mapId ?? DEFAULT_MAP_ID,
    difficulty: input.difficulty ?? DEFAULT_DIFFICULTY,
    victory: input.victory,
    wave: input.wave,
    maxWaves: input.maxWaves,
    durationSec: input.durationSec,
    seed: input.seed,
    kills: input.kills,
    lastHits: input.lastHits,
    totalGold: Math.floor(input.totalGold),
    beaconHp: Math.max(0, Math.ceil(input.beaconHp)),
    beaconMaxHp: Math.max(1, Math.ceil(input.beaconMaxHp)),
    bossesSlain: input.bossesSlain,
    beastsSlain: input.beastsSlain,
    fortifiedTowersAlive,
    altarAllyCaptures: Math.max(0, Math.floor(input.altarAllyCaptures ?? 0)),
    altarEnemyCaptures: Math.max(0, Math.floor(input.altarEnemyCaptures ?? 0)),
    fatalWave: input.fatalWave,
    fatalLane: input.fatalLane,
    fatalAttackerName: input.fatalAttackerName,
    verdictLine,
    lanes,
    heroes,
    highlights,
    waveTimeline,
  };
}
