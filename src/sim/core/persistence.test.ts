import { describe, expect, it } from 'vitest';
import {
  DAILY_FEATURED_SQUADS,
  MAX_DAILY_RECORDS,
  MAX_RECENT_RUNS,
  MILESTONE_BADGES,
  PROFILE_STORAGE_KEY,
  computeDailyChallengeSeed,
  createEmptyProfile,
  formatDailyDateKey,
  getDailyFeaturedSquad,
  isValidDailyDateKey,
  loadProfile,
  makeHeroMapKey,
  recordAndSaveMatch,
  recordMatchResult,
  saveProfile,
  type MatchRecordInput,
  type StorageLike,
} from './persistence.ts';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function makeMatchInput(overrides: Partial<MatchRecordInput> = {}): MatchRecordInput {
  return {
    mode: 'standard_three_lane',
    victory: false,
    wave: 4,
    maxWaves: 20,
    kills: 42,
    lastHits: 18,
    totalGold: 950,
    beaconHp: 0,
    beaconMaxHp: 2500,
    mainHeroId: 'windplume',
    beastsSlain: 0,
    seed: 20261130,
    nowIso: '2026-11-30T06:30:00.000Z',
    ...overrides,
  };
}

describe('M3 Persistence, Milestone Badges & Daily Challenge Core', () => {
  it('computes deterministic non-zero daily seeds that differ across consecutive calendar days', () => {
    const s1 = computeDailyChallengeSeed('2026-11-30');
    const s1Again = computeDailyChallengeSeed('2026-11-30');
    const s2 = computeDailyChallengeSeed('2026-12-01');
    const s3 = computeDailyChallengeSeed('2026-12-02');

    expect(s1).toBe(s1Again);
    expect(s1).toBeGreaterThan(0);
    expect(Number.isInteger(s1)).toBe(true);
    expect(s1).not.toBe(s2);
    expect(s2).not.toBe(s3);
    expect(s1).not.toBe(s3);

    const featured = getDailyFeaturedSquad('2026-11-30');
    expect(DAILY_FEATURED_SQUADS).toContainEqual(featured);
    expect(getDailyFeaturedSquad('2026-11-30')).toEqual(featured);

    // All 8 canonical heroes (including wayweaver) are represented in the daily rotation
    const mainHeroIds = DAILY_FEATURED_SQUADS.map((squad) => squad.mainHeroId);
    expect(new Set(mainHeroIds).size).toBe(DAILY_FEATURED_SQUADS.length);
    expect(mainHeroIds).toContain('wayweaver');
    const seenIds = new Set<string>();
    for (let day = 1; day <= 31; day++) {
      const dateKey = `2026-12-${String(day).padStart(2, '0')}`;
      seenIds.add(getDailyFeaturedSquad(dateKey).id);
    }
    expect(seenIds.has('daily_wayweaver')).toBe(true);
  });

  it('formats and validates calendar YYYY-MM-DD daily keys strictly', () => {
    const localDate = new Date(2026, 10, 30, 6, 45, 0); // 2026-11-30 local
    expect(formatDailyDateKey(localDate)).toBe('2026-11-30');
    expect(isValidDailyDateKey('2026-11-30')).toBe(true);
    expect(isValidDailyDateKey('2026-02-29')).toBe(false);
    expect(isValidDailyDateKey('2024-02-29')).toBe(true);
    expect(isValidDailyDateKey('2026-13-01')).toBe(false);
    expect(isValidDailyDateKey('not-a-date')).toBe(false);
  });

  it('safely recovers from missing, corrupted, wrong-version, or throwing storage', () => {
    const mem = createMemoryStorage();
    expect(loadProfile(mem)).toEqual(createEmptyProfile());

    mem.setItem(PROFILE_STORAGE_KEY, '{corrupted json');
    expect(loadProfile(mem)).toEqual(createEmptyProfile());

    mem.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ version: 99, totalRuns: 10 }));
    expect(loadProfile(mem)).toEqual(createEmptyProfile());

    mem.setItem(
      PROFILE_STORAGE_KEY,
      '{"version":1,"totalRuns":3,"totalWins":99,"bestWave":-5,"totalKills":null,"unlockedBadges":["first_sortie","nonexistent_badge","first_sortie"],"heroStats":{"__proto__":{"runs":9,"wins":9,"bestWave":20,"totalKills":999},"constructor":{"runs":2},"prototype":{"runs":2},"windplume":{"runs":2,"wins":1,"bestWave":12,"totalKills":88}}}',
    );
    const sanitized = loadProfile(mem);
    expect(sanitized.totalRuns).toBe(3);
    expect(sanitized.totalWins).toBe(3);
    expect(sanitized.bestWave).toBe(0);
    expect(sanitized.totalKills).toBe(0);
    expect(sanitized.unlockedBadges).toEqual(['first_sortie']);
    expect(Object.prototype.hasOwnProperty.call(sanitized.heroStats, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized.heroStats, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized.heroStats, 'prototype')).toBe(false);
    expect(Object.getPrototypeOf(sanitized.heroStats)).toBe(Object.prototype);
    expect(sanitized.heroStats.windplume).toEqual({
      runs: 2,
      wins: 1,
      bestWave: 12,
      totalKills: 88,
    });

    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadProfile(throwingStorage)).toEqual(createEmptyProfile());
    expect(saveProfile(createEmptyProfile(), throwingStorage)).toBe(false);
  });

  it('unlocks milestone badges progressively without duplicates and enforces boss wave thresholds', () => {
    // 1. Defeat on Wave 5 (Ironmaw not yet defeated -> only first_sortie)
    const r1 = recordMatchResult(createEmptyProfile(), makeMatchInput({ wave: 5, victory: false }));
    expect(r1.newlyUnlockedBadges.map((b) => b.id)).toEqual(['first_sortie']);
    expect(r1.isNewBestWave).toBe(true);
    expect(r1.profile.bestWave).toBe(5);

    // 2. Reach Wave 11 & slay a Woodland Night Beast -> ironmaw_slayer + duskweaver_slayer + beast_hunter
    const r2 = recordMatchResult(
      r1.profile,
      makeMatchInput({ wave: 11, victory: false, beastsSlain: 1, kills: 120 }),
    );
    expect(r2.newlyUnlockedBadges.map((b) => b.id)).toEqual([
      'ironmaw_slayer',
      'duskweaver_slayer',
      'beast_hunter',
    ]);
    expect(r2.profile.totalBeastsSlain).toBe(1);
    expect(r2.profile.heroStats.windplume).toEqual({
      runs: 2,
      wins: 0,
      bestWave: 11,
      totalKills: 162,
    });

    // 3. Full flawless 20-wave Daily Challenge victory -> remaining 4 badges, total 8/8!
    const r3 = recordMatchResult(
      r2.profile,
      makeMatchInput({
        wave: 20,
        maxWaves: 20,
        victory: true,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        mainHeroId: 'ironwall',
        dailyDateKey: '2026-11-30',
        seed: computeDailyChallengeSeed('2026-11-30'),
        kills: 380,
      }),
    );
    expect(r3.newlyUnlockedBadges.map((b) => b.id)).toEqual([
      'cinderhusk_slayer',
      'beacon_victor',
      'flawless_beacon',
      'daily_victor',
    ]);
    expect(r3.profile.unlockedBadges).toHaveLength(MILESTONE_BADGES.length);
    expect(r3.dailyJustCleared).toBe(true);
    expect(r3.dailyCleared).toBe(true);

    // 4. Repeat daily clear -> no duplicate newly unlocked badges and dailyJustCleared is false
    const r4 = recordMatchResult(
      r3.profile,
      makeMatchInput({
        wave: 20,
        maxWaves: 20,
        victory: true,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        mainHeroId: 'ironwall',
        dailyDateKey: '2026-11-30',
        seed: computeDailyChallengeSeed('2026-11-30'),
        kills: 410,
      }),
    );
    expect(r4.newlyUnlockedBadges).toEqual([]);
    expect(r4.dailyJustCleared).toBe(false);
    expect(r4.dailyCleared).toBe(true);
    expect(r4.profile.dailyRecords['2026-11-30'].attempts).toBe(2);
    expect(r4.profile.dailyRecords['2026-11-30'].bestKills).toBe(410);
    expect(r4.profile.dailyRecords['2026-11-30'].bestHeroId).toBe('ironwall');

    // 5. Subsequent W20 defeat with even higher kills must NOT overwrite cleared winning bestHeroId
    const r5 = recordMatchResult(
      r4.profile,
      makeMatchInput({
        wave: 20,
        maxWaves: 20,
        victory: false,
        beaconHp: 0,
        beaconMaxHp: 2500,
        mainHeroId: 'starspark',
        dailyDateKey: '2026-11-30',
        seed: computeDailyChallengeSeed('2026-11-30'),
        kills: 550,
      }),
    );
    expect(r5.profile.dailyRecords['2026-11-30'].cleared).toBe(true);
    expect(r5.profile.dailyRecords['2026-11-30'].bestKills).toBe(550);
    expect(r5.profile.dailyRecords['2026-11-30'].bestHeroId).toBe('ironwall');
  });

  it('[Audit4 R4-BUG-3] keeps M0 debug runs completely isolated from 3-lane career stats and uses canonical boss names', () => {
    const res = recordMatchResult(
      createEmptyProfile(),
      makeMatchInput({
        mode: 'm0_single_lane',
        victory: true,
        wave: 5,
        maxWaves: 5,
        kills: 40,
        beastsSlain: 1,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        dailyDateKey: '2026-11-30',
      }),
    );
    expect(res.newlyUnlockedBadges).toEqual([]);
    expect(res.dailyDateKey).toBeNull();
    expect(res.dailyCleared).toBe(false);
    expect(res.profile.totalRuns).toBe(0);
    expect(res.profile.totalWins).toBe(0);
    expect(res.profile.totalKills).toBe(0);
    expect(res.profile.totalBeastsSlain).toBe(0);
    expect(res.profile.bestWave).toBe(0);
    expect(res.profile.unlockedBadges).toEqual([]);
    expect(res.profile.dailyRecords['2026-11-30']).toBeUndefined();

    // recordAndSaveMatch on M0 debug must NOT trigger any storage writes
    let setCalls = 0;
    const spyStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        setCalls += 1;
      },
    };
    recordAndSaveMatch(
      makeMatchInput({ mode: 'm0_single_lane', victory: true, wave: 5, maxWaves: 5 }),
      spyStorage,
    );
    expect(setCalls).toBe(0);

    // Canonical boss names in milestone badge descriptions match src/data/enemies.ts
    const badgeDescById = new Map(MILESTONE_BADGES.map((b) => [b.id, b.desc]));
    expect(badgeDescById.get('ironmaw_slayer')).toContain('裂垣铁颚');
    expect(badgeDescById.get('duskweaver_slayer')).toContain('暮影织潮者');
    expect(badgeDescById.get('cinderhusk_slayer')).toContain('焚夜巨骸');
  });

  it('persists profile across reload and trims daily records to MAX_DAILY_RECORDS', () => {
    const mem = createMemoryStorage();
    for (let day = 1; day <= MAX_DAILY_RECORDS + 5; day++) {
      const month = day <= 30 ? '11' : '12';
      const dom = String(day <= 30 ? day : day - 30).padStart(2, '0');
      const dateKey = `2026-${month}-${dom}`;
      recordAndSaveMatch(
        makeMatchInput({
          wave: Math.min(20, day),
          dailyDateKey: dateKey,
          seed: computeDailyChallengeSeed(dateKey),
        }),
        mem,
      );
    }

    const reloaded = loadProfile(mem);
    const savedKeys = Object.keys(reloaded.dailyRecords);
    expect(savedKeys).toHaveLength(MAX_DAILY_RECORDS);
    expect(reloaded.dailyRecords['2026-12-05']).toBeDefined();
    expect(reloaded.dailyRecords['2026-11-01']).toBeUndefined();
    expect(reloaded.totalRuns).toBe(MAX_DAILY_RECORDS + 5);
    expect(reloaded.bestWave).toBe(20);
    expect(reloaded.recentRuns).toHaveLength(MAX_RECENT_RUNS);
    expect(reloaded.recentRuns[0].dailyDateKey).toBe('2026-12-05');
  });

  it('records recentRuns newest-first with mapId/difficulty, caps at MAX_RECENT_RUNS, and loads legacy profiles safely', () => {
    const mem = createMemoryStorage();
    // Legacy v1 stored JSON without recentRuns loads cleanly with recentRuns: []
    mem.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        totalRuns: 2,
        totalWins: 1,
        bestWave: 20,
        totalKills: 900,
        totalBeastsSlain: 1,
        unlockedBadges: ['first_sortie'],
        heroStats: { duskbell: { runs: 2, wins: 1, bestWave: 20, totalKills: 900 } },
        dailyRecords: {},
        updatedAtIso: '2026-12-01T10:00:00.000Z',
      }),
    );
    const legacy = loadProfile(mem);
    expect(legacy.recentRuns).toEqual([]);

    // Recording new matches prepends newest-first with mapId & difficulty and trims at MAX_RECENT_RUNS
    let cur = legacy;
    for (let i = 0; i < MAX_RECENT_RUNS + 3; i++) {
      cur = recordMatchResult(
        cur,
        makeMatchInput({
          mapId: i % 2 === 0 ? 'twin_altar' : 'three_lane',
          difficulty: i % 3 === 0 ? 'hard' : 'normal',
          victory: i === MAX_RECENT_RUNS + 2,
          wave: 10 + i,
          maxWaves: 20,
          mainHeroId: i % 2 === 0 ? 'duskbell' : 'windplume',
          seed: 20261200 + i,
          kills: 500 + i * 10,
        }),
      ).profile;
    }
    expect(cur.recentRuns).toHaveLength(MAX_RECENT_RUNS);
    expect(cur.recentRuns[0]).toMatchObject({
      victory: true,
      wave: 20,
      mapId: 'twin_altar',
      difficulty: 'normal',
      mainHeroId: 'duskbell',
      seed: 20261200 + MAX_RECENT_RUNS + 2,
    });

    // Malformed recentRuns entries (seed=0, unsafe heroId) are dropped during sanitization
    mem.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({
        ...cur,
        recentRuns: [
          { mainHeroId: '__proto__', seed: 12345, wave: 5, maxWaves: 20, kills: 10, victory: false },
          { mainHeroId: 'duskbell', seed: 0, wave: 5, maxWaves: 20, kills: 10, victory: false },
          { mainHeroId: 'duskbell', seed: -1, wave: 5, maxWaves: 20, kills: 10, victory: false },
          { mainHeroId: 'duskbell', seed: 0x1_0000_0000, wave: 5, maxWaves: 20, kills: 10, victory: false },
          {
            mainHeroId: 'duskbell',
            seed: 20261299,
            mapId: 'twin_altar',
            difficulty: 'hard',
            wave: 18,
            maxWaves: 20,
            kills: 1120,
            victory: false,
          },
        ],
      }),
    );
    const cleaned = loadProfile(mem);
    expect(cleaned.recentRuns).toHaveLength(1);
    expect(cleaned.recentRuns[0]).toMatchObject({
      mainHeroId: 'duskbell',
      seed: 20261299,
      mapId: 'twin_altar',
      difficulty: 'hard',
      wave: 18,
    });
  });

  it('tracks Hero x Map completion progress (including Hard wins) and backfills legacy profiles from recentRuns', () => {
    const mem = createMemoryStorage();
    let prof = createEmptyProfile();
    prof = recordMatchResult(
      prof,
      makeMatchInput({
        mainHeroId: 'windplume',
        mapId: 'three_lane',
        difficulty: 'normal',
        victory: true,
        wave: 20,
      }),
    ).profile;
    prof = recordMatchResult(
      prof,
      makeMatchInput({
        mainHeroId: 'windplume',
        mapId: 'twin_altar',
        difficulty: 'hard',
        victory: true,
        wave: 20,
      }),
    ).profile;
    prof = recordMatchResult(
      prof,
      makeMatchInput({
        mainHeroId: 'duskbell',
        mapId: 'twin_altar',
        difficulty: 'normal',
        victory: false,
        wave: 17,
      }),
    ).profile;

    expect(prof.heroMapStats[makeHeroMapKey('windplume', 'three_lane')]).toEqual({
      runs: 1,
      wins: 1,
      hardWins: 0,
      bestWave: 20,
    });
    expect(prof.heroMapStats[makeHeroMapKey('windplume', 'twin_altar')]).toEqual({
      runs: 1,
      wins: 1,
      hardWins: 1,
      bestWave: 20,
    });
    expect(prof.heroMapStats[makeHeroMapKey('duskbell', 'twin_altar')]).toEqual({
      runs: 1,
      wins: 0,
      hardWins: 0,
      bestWave: 17,
    });

    // Legacy v1 save without heroMapStats backfills cleanly from recentRuns
    const legacyRaw: Record<string, unknown> = { ...prof };
    delete legacyRaw.heroMapStats;
    mem.setItem(PROFILE_STORAGE_KEY, JSON.stringify(legacyRaw));
    const backfilled = loadProfile(mem);
    expect(backfilled.heroMapStats[makeHeroMapKey('windplume', 'twin_altar')]).toEqual({
      runs: 1,
      wins: 1,
      hardWins: 1,
      bestWave: 20,
    });
    expect(backfilled.heroMapStats[makeHeroMapKey('duskbell', 'twin_altar')]).toEqual({
      runs: 1,
      wins: 0,
      hardWins: 0,
      bestWave: 17,
    });

    // Prototype pollution keys and invalid maps are rejected during heroMapStats sanitization
    mem.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({
        ...prof,
        heroMapStats: {
          '__proto__:three_lane': { runs: 5, wins: 5, hardWins: 5, bestWave: 20 },
          'windplume:unknown_map': { runs: 2, wins: 2, hardWins: 0, bestWave: 20 },
          'duskbell:three_lane': { runs: 0, wins: 0, hardWins: 0, bestWave: 20 },
          'ironwall:three_lane': { runs: 2, wins: 9, hardWins: 9, bestWave: 20 },
        },
      }),
    );
    const sanitized = loadProfile(mem);
    expect(Object.keys(sanitized.heroMapStats)).toEqual(['ironwall:three_lane']);
    expect(sanitized.heroMapStats['ironwall:three_lane']).toEqual({
      runs: 2,
      wins: 2,
      hardWins: 2,
      bestWave: 20,
    });
  });

  it('persists and sanitizes optional mutator and doctrines on recentRuns while staying v1 backwards-compatible', () => {
    const mem = createMemoryStorage();
    let prof = createEmptyProfile();
    prof = recordMatchResult(
      prof,
      makeMatchInput({
        mapId: 'twin_altar',
        difficulty: 'hard',
        mutator: 'blood_moon',
        doctrines: ['fortify_craft', 'rapid_turrets'],
        victory: true,
        wave: 20,
        seed: 20261255,
      }),
    ).profile;
    // Vanilla run without mutator/doctrines omits both optional fields
    prof = recordMatchResult(
      prof,
      makeMatchInput({
        mapId: 'three_lane',
        difficulty: 'normal',
        mutator: 'none',
        doctrines: [],
        victory: false,
        wave: 8,
        seed: 20261256,
      }),
    ).profile;

    expect(prof.recentRuns[0].mutator).toBeUndefined();
    expect(prof.recentRuns[0].doctrines).toBeUndefined();
    expect(prof.recentRuns[1].mutator).toBe('blood_moon');
    expect(prof.recentRuns[1].doctrines).toEqual(['fortify_craft', 'rapid_turrets']);

    // Tampered storage drops invalid mutator, deduplicates & caps doctrines to 2 valid IDs
    mem.setItem(
      PROFILE_STORAGE_KEY,
      JSON.stringify({
        ...prof,
        recentRuns: [
          {
            mainHeroId: 'windplume',
            seed: 20261288,
            mapId: 'three_lane',
            difficulty: 'normal',
            mutator: 'fake_mutator',
            doctrines: ['invalid_doc', 'grove_hunter', 'grove_hunter', 'rapid_turrets', 'bounty_warrant'],
            wave: 16,
            maxWaves: 20,
            kills: 800,
            victory: false,
          },
          {
            mainHeroId: 'ironwall',
            seed: 20261289,
            mapId: 'twin_altar',
            difficulty: 'hard',
            mutator: 'swift_bounty',
            doctrines: ['bounty_warrant'],
            wave: 20,
            maxWaves: 20,
            kills: 1100,
            victory: true,
          },
        ],
      }),
    );
    const reloaded = loadProfile(mem);
    expect(reloaded.recentRuns).toHaveLength(2);
    expect(reloaded.recentRuns[0].mutator).toBeUndefined();
    expect(reloaded.recentRuns[0].doctrines).toEqual(['grove_hunter', 'rapid_turrets']);
    expect(reloaded.recentRuns[1].mutator).toBe('swift_bounty');
    expect(reloaded.recentRuns[1].doctrines).toEqual(['bounty_warrant']);
  });
});
