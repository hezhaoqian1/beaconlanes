import { describe, expect, it } from 'vitest';
import { HERO_LIST } from '../data/heroes.ts';
import { ALL_MAP_IDS } from '../sim/lanes/map.ts';
import {
  MILESTONE_BADGES,
  computeDailyChallengeSeed,
  createEmptyProfile,
  recordMatchResult,
  type CareerProfile,
} from '../sim/core/persistence.ts';
import {
  CareerArchiveOverlay,
  filterArchivedRuns,
  type LoadArchivedSeedPayload,
} from './careerArchiveOverlay.ts';

class FakeClassList {
  private readonly set = new Set<string>();
  sync(raw: string): void {
    this.set.clear();
    for (const token of raw.split(/\s+/)) {
      if (token) this.set.add(token);
    }
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force !== undefined) {
      if (force) this.set.add(token);
      else this.set.delete(token);
      return force;
    }
    if (this.set.has(token)) {
      this.set.delete(token);
      return false;
    }
    this.set.add(token);
    return true;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement {
  tagName: string;
  id = '';
  type = '';
  title = '';
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly classList = new FakeClassList();
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _className = '';
  private _textContent = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = val;
    this.classList.sync(val);
  }
  get textContent(): string {
    return this._textContent;
  }
  set textContent(val: string) {
    this._textContent = val;
    if (val === '') {
      for (const child of this.children) child.parentNode = null;
      this.children.length = 0;
    }
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') {
        n.parentNode = this;
        this.children.push(n);
      }
    }
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  setAttribute(): void {}
  addEventListener(type: string, handler: (ev: unknown) => void): void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(handler);
  }
  removeEventListener(type: string, handler: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(handler);
  }
  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const bucket = this.listeners.get(type);
    if (!bucket) return;
    for (const fn of [...bucket]) fn(ev);
  }
  blur(): void {}
  findFirst(predicate: (el: FakeElement) => boolean): FakeElement | null {
    if (predicate(this)) return this;
    for (const c of this.children) {
      const hit = c.findFirst(predicate);
      if (hit) return hit;
    }
    return null;
  }
  findAll(predicate: (el: FakeElement) => boolean, acc: FakeElement[] = []): FakeElement[] {
    if (predicate(this)) acc.push(this);
    for (const c of this.children) c.findAll(predicate, acc);
    return acc;
  }
}

function withFakeDom<T>(
  fn: (ctx: {
    head: FakeElement;
    body: FakeElement;
    winListeners: Map<string, Set<(ev: unknown) => void>>;
  }) => T,
): T {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const origDocument = (globalThis as Record<string, unknown>).document;
  const origWindow = (globalThis as Record<string, unknown>).window;

  (globalThis as Record<string, unknown>).document = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) =>
      head.findFirst((el) => el.id === id) ?? body.findFirst((el) => el.id === id),
  };
  (globalThis as Record<string, unknown>).window = {
    addEventListener: (type: string, handler: (ev: unknown) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(handler);
    },
    removeEventListener: (type: string, handler: (ev: unknown) => void) => {
      winListeners.get(type)?.delete(handler);
    },
  };

  try {
    return fn({ head, body, winListeners });
  } finally {
    if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = origDocument;
    if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = origWindow;
  }
}

describe('Career Archive Overlay (careerArchiveOverlay)', () => {
  it('renders empty state gracefully, populates badges/heroes/recent runs, fires 1-click load seed, and cleans up Esc & styles', () => {
    withFakeDom(({ head, body, winListeners }) => {
      const loaded: LoadArchivedSeedPayload[] = [];
      let closeCalls = 0;
      const archive = new CareerArchiveOverlay(
        {
          onLoadRunSeed: (payload) => loaded.push(payload),
          onClose: () => {
            closeCalls += 1;
          },
        },
        { container: body as unknown as HTMLElement },
      );

      // 1. Empty profile renders 8 locked badges and friendly empty states
      archive.openWithProfile(createEmptyProfile());
      expect(archive.isOpen()).toBe(true);
      const badgeCardsEmpty = body.findAll((el) => el.classList.contains('bl-arch-badge-card'));
      expect(badgeCardsEmpty).toHaveLength(MILESTONE_BADGES.length);
      expect(badgeCardsEmpty.every((el) => el.dataset.unlocked === '0')).toBe(true);
      expect(body.findAll((el) => el.classList.contains('bl-arch-empty'))).toHaveLength(2);
      const filtersBarEmpty = body.findFirst(
        (el) => el.dataset.testid === 'archive-runs-filters',
      )!;
      expect(filtersBarEmpty.classList.contains('is-hidden')).toBe(true);
      const emptyMatrixCol = body.findFirst(
        (el) => el.classList.contains('bl-arch-matrix-col') && el.dataset.matrixHeroId === 'windplume',
      )!;
      emptyMatrixCol.dispatch('click');
      expect(emptyMatrixCol.classList.contains('is-selected')).toBe(false);

      // 2. Populated profile with Twin-Altar hard run + Three-Lane victory
      let profile: CareerProfile = createEmptyProfile();
      profile = recordMatchResult(profile, {
        mode: 'standard_three_lane',
        mapId: 'three_lane',
        difficulty: 'normal',
        victory: true,
        wave: 20,
        maxWaves: 20,
        kills: 1240,
        lastHits: 310,
        totalGold: 16200,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        mainHeroId: 'windplume',
        beastsSlain: 1,
        seed: 20261201,
      }).profile;
      profile = recordMatchResult(profile, {
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        difficulty: 'hard',
        victory: false,
        wave: 19,
        maxWaves: 20,
        kills: 1380,
        lastHits: 340,
        totalGold: 17400,
        beaconHp: 0,
        beaconMaxHp: 2500,
        mainHeroId: 'duskbell',
        beastsSlain: 2,
        seed: 20261209,
      }).profile;

      archive.openWithProfile(profile);
      const unlockedCards = body.findAll((el) => el.dataset.unlocked === '1');
      expect(unlockedCards.length).toBeGreaterThanOrEqual(6);

      const heroRows = body.findAll((el) => el.classList.contains('bl-arch-hero-row'));
      expect(heroRows).toHaveLength(2);
      expect(heroRows.map((r) => r.dataset.heroId).sort()).toEqual(['duskbell', 'windplume']);

      // All canonical heroes x all maps matrix cells, dynamically sized to HERO_LIST.length
      const expectedCols = HERO_LIST.length;
      const expectedCells = HERO_LIST.length * ALL_MAP_IDS.length;
      const matrixGrid = body.findFirst((el) => el.classList.contains('bl-arch-matrix-grid'))!;
      expect(matrixGrid.style.gridTemplateColumns).toBe(`repeat(${expectedCols}, minmax(0, 1fr))`);
      const matrixCells = body.findAll((el) => el.classList.contains('bl-arch-matrix-cell'));
      expect(matrixCells).toHaveLength(expectedCells);
      const windThree = body.findFirst((el) => el.dataset.testid === 'matrix-cell-windplume-three_lane')!;
      const duskTwin = body.findFirst((el) => el.dataset.testid === 'matrix-cell-duskbell-twin_altar')!;
      const ironTwin = body.findFirst((el) => el.dataset.testid === 'matrix-cell-ironwall-twin_altar')!;
      expect(windThree.dataset.state).toBe('cleared');
      expect(duskTwin.dataset.state).toBe('attempted');
      expect(ironTwin.dataset.state).toBe('unlit');
      const matrixCount = body.findFirst((el) => el.dataset.testid === 'career-matrix-count')!;
      expect(matrixCount.textContent).toBe(`已点亮 1 / ${expectedCells}`);

      // Hard victory upgrades matrix cell to hard crown state
      const hardProfile = recordMatchResult(profile, {
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        difficulty: 'hard',
        victory: true,
        wave: 20,
        maxWaves: 20,
        kills: 1520,
        lastHits: 380,
        totalGold: 18500,
        beaconHp: 2100,
        beaconMaxHp: 2500,
        mainHeroId: 'duskbell',
        beastsSlain: 2,
        seed: 20261210,
      }).profile;
      archive.openWithProfile(hardProfile);
      const duskTwinHard = body.findFirst((el) => el.dataset.testid === 'matrix-cell-duskbell-twin_altar')!;
      expect(duskTwinHard.dataset.state).toBe('hard');
      expect(body.findFirst((el) => el.dataset.testid === 'career-matrix-count')!.textContent).toBe(
        `已点亮 2 / ${expectedCells} · 困难 ★1`,
      );
      archive.openWithProfile(profile);

      // Clicking newest run's "载入种子" passes exact Twin-Altar hard seed & closes archive
      const loadBtns = body.findAll((el) => el.dataset.testid === 'archive-load-seed');
      expect(loadBtns).toHaveLength(2);
      loadBtns[0].dispatch('click');
      expect(loaded).toEqual([
        {
          seed: 20261209,
          mapId: 'twin_altar',
          difficulty: 'hard',
          dailyDateKey: null,
        },
      ]);
      expect(archive.isOpen()).toBe(false);
      expect(closeCalls).toBe(1);

      // 3. Legacy profile without recentRuns falls back cleanly to dailyRecords
      const legacyDailySeed = computeDailyChallengeSeed('2026-12-01');
      const legacyProfile: CareerProfile = {
        ...createEmptyProfile(),
        totalRuns: 1,
        totalWins: 1,
        bestWave: 20,
        dailyRecords: {
          '2026-12-01': {
            dateKey: '2026-12-01',
            seed: legacyDailySeed,
            attempts: 1,
            cleared: true,
            bestWave: 20,
            bestKills: 1410,
            bestHeroId: 'ironwall',
          },
        },
        recentRuns: [],
      };
      archive.openWithProfile(legacyProfile);
      const legacyLoadBtn = body.findFirst((el) => el.dataset.testid === 'archive-load-seed')!;
      expect(legacyLoadBtn).not.toBeNull();
      legacyLoadBtn.dispatch('click');
      expect(loaded[1]).toMatchObject({
        seed: legacyDailySeed,
        dailyDateKey: '2026-12-01',
      });

      // 4. Esc key closes open archive, and destroy() removes window listener + style tag
      archive.openWithProfile(profile);
      expect(archive.isOpen()).toBe(true);
      let prevented = false;
      for (const fn of winListeners.get('keydown') ?? []) {
        fn({
          code: 'Escape',
          preventDefault: () => {
            prevented = true;
          },
        });
      }
      expect(prevented).toBe(true);
      expect(archive.isOpen()).toBe(false);

      archive.destroy();
      expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
      expect(head.findFirst((el) => el.id === 'beaconlanes-career-archive-style')).toBeNull();
    });
  });

  it('displays mutator and active doctrines on recent run rows and forwards archived mutator on 1-click seed load', () => {
    withFakeDom(({ body }) => {
      const loaded: LoadArchivedSeedPayload[] = [];
      const archive = new CareerArchiveOverlay(
        { onLoadRunSeed: (payload) => loaded.push(payload) },
        { container: body as unknown as HTMLElement },
      );

      const prof = recordMatchResult(createEmptyProfile(), {
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        difficulty: 'hard',
        mutator: 'blood_moon',
        doctrines: ['fortify_craft', 'rapid_turrets'],
        victory: true,
        wave: 20,
        maxWaves: 20,
        kills: 1550,
        lastHits: 360,
        totalGold: 19200,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        mainHeroId: 'windplume',
        beastsSlain: 2,
        seed: 20261277,
      }).profile;

      archive.openWithProfile(prof);
      const infoEl = body.findFirst((el) => el.classList.contains('bl-arch-run-info'))!;
      expect(infoEl.textContent).toContain('血月锋芒');
      expect(infoEl.textContent).toContain('军策:紧急加固/连弩哨塔');

      const loadBtn = body.findFirst((el) => el.dataset.testid === 'archive-load-seed')!;
      loadBtn.dispatch('click');
      expect(loaded).toEqual([
        {
          seed: 20261277,
          mapId: 'twin_altar',
          difficulty: 'hard',
          mutator: 'blood_moon',
          dailyDateKey: null,
        },
      ]);

      archive.destroy();
    });
  });

  it('filters recent runs by map/victory pills and clickable hero mastery rows, and resets filters on reopen', () => {
    withFakeDom(({ body }) => {
      const archive = new CareerArchiveOverlay(
        { onLoadRunSeed: () => {} },
        { container: body as unknown as HTMLElement },
      );

      let prof = createEmptyProfile();
      prof = recordMatchResult(prof, {
        mode: 'standard_three_lane',
        mapId: 'three_lane',
        difficulty: 'normal',
        victory: true,
        wave: 20,
        maxWaves: 20,
        kills: 1100,
        lastHits: 280,
        totalGold: 15000,
        beaconHp: 2500,
        beaconMaxHp: 2500,
        mainHeroId: 'windplume',
        beastsSlain: 1,
        seed: 1001,
      }).profile;
      prof = recordMatchResult(prof, {
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        difficulty: 'hard',
        victory: false,
        wave: 16,
        maxWaves: 20,
        kills: 980,
        lastHits: 240,
        totalGold: 13200,
        beaconHp: 0,
        beaconMaxHp: 2500,
        mainHeroId: 'ironwall',
        beastsSlain: 1,
        seed: 1002,
      }).profile;
      prof = recordMatchResult(prof, {
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        difficulty: 'normal',
        victory: true,
        wave: 20,
        maxWaves: 20,
        kills: 1260,
        lastHits: 310,
        totalGold: 16800,
        beaconHp: 2200,
        beaconMaxHp: 2500,
        mainHeroId: 'wayweaver',
        beastsSlain: 2,
        seed: 1003,
      }).profile;

      // Pure helper check
      expect(filterArchivedRuns(prof.recentRuns, 'all')).toHaveLength(3);
      expect(filterArchivedRuns(prof.recentRuns, 'victory')).toHaveLength(2);
      expect(filterArchivedRuns(prof.recentRuns, 'twin_altar')).toHaveLength(2);
      expect(filterArchivedRuns(prof.recentRuns, 'twin_altar', 'ironwall')).toHaveLength(1);

      archive.openWithProfile(prof);
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(3);

      // Click "仅凯旋" filter -> only 2 victories remain
      body.findFirst((el) => el.dataset.testid === 'archive-filter-victory')!.dispatch('click');
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(2);

      // Click "三路" filter -> only windplume three_lane run remains
      body.findFirst((el) => el.dataset.testid === 'archive-filter-three_lane')!.dispatch('click');
      const threeRows = body.findAll((el) => el.dataset.testid === 'archive-run-row');
      expect(threeRows).toHaveLength(1);
      expect(threeRows[0].findFirst((el) => el.classList.contains('bl-arch-run-seed'))!.textContent).toBe(
        '#1001',
      );

      // Click ironwall hero row while "三路" filter is active -> 0 matches shows friendly empty notice + hero clear chip
      const ironRow = body.findFirst(
        (el) => el.classList.contains('bl-arch-hero-row') && el.dataset.heroId === 'ironwall',
      )!;
      ironRow.dispatch('click');
      expect(ironRow.classList.contains('is-selected')).toBe(true);
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(0);
      expect(body.findFirst((el) => el.classList.contains('bl-arch-empty'))!.textContent).toContain(
        '当前筛选条件下暂无匹配战报',
      );
      const clearHeroBtn = body.findFirst(
        (el) => el.dataset.testid === 'archive-hero-filter-clear',
      )!;
      expect(clearHeroBtn.classList.contains('is-hidden')).toBe(false);
      expect(clearHeroBtn.textContent).toBe('× 铁壁');

      // Switch to "全部" while ironwall stays selected -> shows only ironwall #1002
      body.findFirst((el) => el.dataset.testid === 'archive-filter-all')!.dispatch('click');
      const ironOnlyRows = body.findAll((el) => el.dataset.testid === 'archive-run-row');
      expect(ironOnlyRows).toHaveLength(1);
      expect(
        ironOnlyRows[0].findFirst((el) => el.classList.contains('bl-arch-run-seed'))!.textContent,
      ).toBe('#1002');

      // Clicking clear chip removes hero filter and restores all 3 runs
      clearHeroBtn.dispatch('click');
      expect(clearHeroBtn.classList.contains('is-hidden')).toBe(true);
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(3);

      // Clicking dual-map matrix column toggles hero filter on and second click toggles off
      const wayweaverCol = body.findFirst(
        (el) => el.classList.contains('bl-arch-matrix-col') && el.dataset.matrixHeroId === 'wayweaver',
      )!;
      wayweaverCol.dispatch('click');
      expect(wayweaverCol.classList.contains('is-selected')).toBe(true);
      const wayRows = body.findAll((el) => el.dataset.testid === 'archive-run-row');
      expect(wayRows).toHaveLength(1);
      expect(
        wayRows[0].findFirst((el) => el.classList.contains('bl-arch-run-seed'))!.textContent,
      ).toBe('#1003');
      wayweaverCol.dispatch('click');
      expect(wayweaverCol.classList.contains('is-selected')).toBe(false);
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(3);

      // Reopening resets active filters cleanly
      body.findFirst((el) => el.dataset.testid === 'archive-filter-twin_altar')!.dispatch('click');
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(2);
      archive.openWithProfile(prof);
      expect(body.findAll((el) => el.dataset.testid === 'archive-run-row')).toHaveLength(3);

      archive.destroy();
    });
  });

  it('[Render-Audit #2] requires both primary pointerdown and pointerup on backdrop before closing career archive', () => {
    withFakeDom(({ body }) => {
      const archive = new CareerArchiveOverlay(
        { onLoadRunSeed: () => {} },
        { container: body as unknown as HTMLElement },
      );
      archive.openWithProfile(createEmptyProfile());
      expect(archive.isOpen()).toBe(true);

      const backdrop = body.findFirst((el) => el.dataset.testid === 'career-archive-backdrop')!;
      const card = body.findFirst((el) => el.dataset.testid === 'career-archive-card')!;

      // 1) Drag text inside card out to backdrop -> MUST NOT close!
      backdrop.dispatch('pointerdown', { target: card, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(archive.isOpen()).toBe(true);

      // 2) Drag from backdrop into card -> MUST NOT close!
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: card, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(archive.isOpen()).toBe(true);

      // 3) Right-click or pointercancel -> MUST NOT close!
      backdrop.dispatch('pointerdown', { target: backdrop, button: 2, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 2 });
      backdrop.dispatch('click', { target: backdrop });
      expect(archive.isOpen()).toBe(true);

      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointercancel', { target: backdrop });
      backdrop.dispatch('click', { target: backdrop });
      expect(archive.isOpen()).toBe(true);

      // 4) close()/openWithProfile() clears stale backdrop press before reopen
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      archive.close();
      archive.openWithProfile(createEmptyProfile());
      backdrop.dispatch('click', { target: backdrop });
      expect(archive.isOpen()).toBe(true);

      // 5) Clean primary click on backdrop closes cleanly
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(archive.isOpen()).toBe(false);

      // 6) destroy() removes all backdrop pointer/click listeners cleanly
      archive.destroy();
      for (const evt of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
        expect(backdrop.listeners.get(evt)?.size ?? 0).toBe(0);
      }
    });
  });
});
