import { describe, expect, it } from 'vitest';
import type { BattlefieldMapId, LaneId, Vec2 } from '../contracts.ts';
import { createHeroSystem } from '../heroes/hooks.ts';
import { computeWorldDigest, runReplay } from '../core/replay.ts';
import { createRng } from '../core/rng.ts';
import { SimWorld } from '../core/world.ts';
import {
  TWIN_ALTAR_SPEC,
  TWIN_ALTAR_WOODLAND_LAIRS,
  WOODLAND_LAIRS,
} from './map.ts';
import { isRiftCaller, isSpireHexer } from './units.ts';
import {
  buildUpcomingWaveIntel,
  createStandardWavePlan,
  createTwinAltarWavePlan,
  resolveDeterministicPrimaryLane,
} from './waves.ts';
import { M0Hud } from '../../render/m0Hud.ts';
import { PrepCampOverlay } from '../../render/prepCampOverlay.ts';

interface WaveLiveAuditResult {
  wave: number;
  sawSplitterOnPrimary: boolean;
  sawSpireHexerOnPrimary: boolean;
  sawRiftCallerOnPrimary: boolean;
  sawAltarRaider: boolean;
}

function advanceAllWavesAndAudit(
  mapId: BattlefieldMapId,
  seed: number,
): Map<number, WaveLiveAuditResult> {
  const results = new Map<number, WaveLiveAuditResult>();
  const seenEnemyIds = new Set<number>();
  let wipeNow = false;

  const world = new SimWorld({
    seed,
    mode: 'standard_three_lane',
    mapId,
    heroIds: ['windplume', 'ironwall', 'starspark'],
    companionLanes: ['left', 'right'],
    hooks: {
      onHeroTick(ctx, hero) {
        if (hero.alive) {
          hero.hp = hero.maxHp;
        }
        if (!hero.isPlayer || !wipeNow || ctx.world.phase !== 'wave') {
          return;
        }
        // Keep ally minions back from enemy rifts while fast-forwarding through 20 waves
        for (const u of ctx.world.units) {
          if (u.alive && u.team === 'ally' && u.kind === 'minion') {
            const ally = ctx.getUnit(u.id);
            if (ally) {
              ally.pos = { x: 600, y: 1520 };
            }
          } else if (u.alive && u.team === 'enemy') {
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: u.id,
              amount: 999999,
              damageType: 'true',
            });
          }
        }
      },
    },
  });

  let prevPrimaryLane: LaneId | null = null;

  for (let w = 1; w <= 20; w++) {
    const prepView = world.getReadOnlyWorldView();
    expect(prepView.phase).toBe('prep');
    expect(prepView.wave).toBe(w);

    const intel = world.getUpcomingWaveIntel();
    expect(intel).not.toBeNull();
    expect(intel!.wave).toBe(w);
    expect(intel!.maxWaves).toBe(20);
    expect(intel!.mapId).toBe(mapId);
    expect(intel!.totalSquads).toBe(w <= 5 ? 3 : w <= 12 ? 4 : 5);
    expect(intel!.threats.length).toBeGreaterThanOrEqual(1);
    expect(intel!.threats.length).toBeLessThanOrEqual(5);

    if (mapId === 'twin_altar') {
      expect(['left', 'right']).toContain(intel!.primaryLane);
      expect(['left', 'right']).toContain(intel!.secondaryLane);
      expect(intel!.secondaryLane).not.toBe(intel!.primaryLane);
      if (prevPrimaryLane !== null) {
        expect(intel!.primaryLane).not.toBe(prevPrimaryLane);
      }
      expect(intel!.altarContestActive).toBe(w >= 2);
      expect(intel!.altarDoubleWave).toBe(w >= 8);
    } else {
      expect(['left', 'mid', 'right']).toContain(intel!.primaryLane);
      expect(intel!.secondaryLane).toBeNull();
      expect(intel!.altarContestActive).toBe(false);
      expect(intel!.altarDoubleWave).toBe(false);
    }
    prevPrimaryLane = intel!.primaryLane;

    // Start wave cleanly without wiping on squad 0 spawn tick so we inspect real squad-0 spawns
    wipeNow = false;
    seenEnemyIds.clear();
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();

    const waveStartView = world.getReadOnlyWorldView();
    expect(waveStartView.phase).toBe('wave');
    expect(waveStartView.wave).toBe(w);
    // Once wave starts, getUpcomingWaveIntel() MUST return null
    expect(world.getUpcomingWaveIntel()).toBeNull();

    // Count squad-0 spawned enemy minions per lane & verify boss / beast spawns
    const laneCounts: Record<LaneId, number> = { left: 0, mid: 0, right: 0 };
    let spawnedBoss = null;
    let spawnedBeast = null;
    let sawSplitterOnPrimary = false;
    let sawSpireHexerOnPrimary = false;
    let sawRiftCallerOnPrimary = false;
    let sawAltarRaider = false;

    const recordUnits = () => {
      const v = world.getReadOnlyWorldView();
      for (const u of v.units) {
        if (!u.alive) continue;
        if (u.team === 'enemy' && !seenEnemyIds.has(u.id)) {
          seenEnemyIds.add(u.id);
          if (u.kind === 'minion') {
            if (u.lane === null) {
              sawAltarRaider = true;
            }
            if (u.lane === intel!.primaryLane) {
              if (u.eliteAffix === 'splitter') sawSplitterOnPrimary = true;
              if (isSpireHexer(u)) sawSpireHexerOnPrimary = true;
              if (isRiftCaller(u)) sawRiftCallerOnPrimary = true;
            }
          }
        }
      }
    };

    for (const u of waveStartView.units) {
      if (!u.alive) continue;
      if (u.team === 'enemy' && u.kind === 'minion') {
        if (u.lane !== null) {
          laneCounts[u.lane] += 1;
        }
      } else if (u.team === 'enemy' && u.kind === 'boss') {
        spawnedBoss = u;
      } else if (u.kind === 'beast') {
        spawnedBeast = u;
      }
    }
    recordUnits();

    // Primary lane MUST receive strictly the heaviest squad-0 enemy wave
    if (mapId === 'twin_altar') {
      const opp: LaneId = intel!.primaryLane === 'left' ? 'right' : 'left';
      expect(laneCounts.mid).toBe(0);
      expect(laneCounts[intel!.primaryLane]).toBeGreaterThan(laneCounts[opp]);
    } else {
      for (const other of ['left', 'mid', 'right'] as const) {
        if (other !== intel!.primaryLane) {
          expect(laneCounts[intel!.primaryLane]).toBeGreaterThan(laneCounts[other]);
        }
      }
    }

    // Milestone Boss exact alignment (W5 / W10 / W15 / W20)
    if (w % 5 === 0) {
      expect(intel!.boss).not.toBeNull();
      expect(spawnedBoss).not.toBeNull();
      expect(spawnedBoss!.bossId).toBe(intel!.boss!.id);
      expect(spawnedBoss!.name).toBe(intel!.boss!.name);
      expect(spawnedBoss!.lane).toBe(intel!.boss!.lane);
      expect(intel!.boss!.lane).toBe(intel!.primaryLane);
    } else {
      expect(intel!.boss).toBeNull();
      expect(spawnedBoss).toBeNull();
    }

    // Woodland Beast exact alignment (W6 / W12 / W18)
    if (w === 6 || w === 12 || w === 18) {
      expect(intel!.beast).not.toBeNull();
      expect(spawnedBeast).not.toBeNull();
      expect(spawnedBeast!.name).toBe(intel!.beast!.name);
      expect(spawnedBeast!.pos.x).toBe(intel!.beast!.pos.x);
      expect(spawnedBeast!.pos.y).toBe(intel!.beast!.pos.y);
      const expectedLairs = mapId === 'twin_altar' ? TWIN_ALTAR_WOODLAND_LAIRS : WOODLAND_LAIRS;
      const matchingLair = expectedLairs.find(
        (l) => l.pos.x === intel!.beast!.pos.x && l.pos.y === intel!.beast!.pos.y,
      );
      expect(matchingLair).toBeDefined();
      expect(intel!.beast!.lairName).toBe(
        matchingLair!.id === 'west_grove' ? '西渊林隙' : '东渊林隙',
      );
    } else {
      expect(intel!.beast).toBeNull();
    }

    // Fast-forward through remaining squads of wave w, recording spawned special threats before wiping
    let guard = 0;
    while (world.getReadOnlyWorldView().phase === 'wave' && guard < 4000) {
      wipeNow = true;
      world.step();
      recordUnits();
      guard += 1;
    }
    wipeNow = false;

    const postPhase = world.getReadOnlyWorldView().phase;
    expect(postPhase).toBe(w === 20 ? 'victory' : 'prep');

    results.set(w, {
      wave: w,
      sawSplitterOnPrimary,
      sawSpireHexerOnPrimary,
      sawRiftCallerOnPrimary,
      sawAltarRaider,
    });
  }

  // Victory phase returns null
  expect(world.getReadOnlyWorldView().phase).toBe('victory');
  expect(world.getUpcomingWaveIntel()).toBeNull();

  return results;
}

describe('Upcoming Wave Tactical Intel (zero-RNG prep preview)', () => {
  it('aligns 1:1 with live SimWorld spawns across all 20 waves on three_lane (primaryLane, Boss, Beast, Splitter, Spire-Hexer, Rift-Caller)', () => {
    const audit = advanceAllWavesAndAudit('three_lane', 20261201);

    // W4 Splitting Elite debut, W7 Spire-Hexer debut, W8 Rift-Caller debut
    expect(audit.get(4)!.sawSplitterOnPrimary).toBe(true);
    expect(audit.get(7)!.sawSpireHexerOnPrimary).toBe(true);
    expect(audit.get(8)!.sawRiftCallerOnPrimary).toBe(true);

    // Verify threat tags match exact wave thresholds
    const w1 = buildUpcomingWaveIntel({
      wave: 1,
      maxWaves: 20,
      mapId: 'three_lane',
      mode: 'standard_three_lane',
      seed: 20261201,
    });
    expect(w1.threats.map((t) => t.label)).toEqual(['三路压线']);

    const w4 = buildUpcomingWaveIntel({
      wave: 4,
      maxWaves: 20,
      mapId: 'three_lane',
      mode: 'standard_three_lane',
      seed: 20261201,
    });
    expect(w4.threats[0].label).toBe('分裂精英');

    const w7 = buildUpcomingWaveIntel({
      wave: 7,
      maxWaves: 20,
      mapId: 'three_lane',
      mode: 'standard_three_lane',
      seed: 20261201,
    });
    expect(w7.threats[0].label).toBe('蚀塔使');

    const w8 = buildUpcomingWaveIntel({
      wave: 8,
      maxWaves: 20,
      mapId: 'three_lane',
      mode: 'standard_three_lane',
      seed: 20261201,
    });
    expect(w8.threats.slice(0, 2).map((t) => t.label)).toEqual(['蚀塔使', '唤潮者']);

    // Cross-check resolveDeterministicPrimaryLane matches createStandardWavePlan across all 3 offsets
    for (const offset of [0, 1, 2]) {
      const rng = createRng(9000 + offset);
      for (let w = 1; w <= 20; w++) {
        const plan = createStandardWavePlan(w, rng, offset);
        const intel = buildUpcomingWaveIntel({
          wave: w,
          maxWaves: 20,
          mapId: 'three_lane',
          mode: 'standard_three_lane',
          seed: 9000 + offset,
          laneRotationOffset: offset,
        });
        expect(intel.primaryLane).toBe(plan.primaryLane);
        expect(intel.totalSquads).toBe(plan.totalSquads);
        expect(intel.secondaryLane).toBeNull();
      }
    }
  });

  it('aligns 1:1 across all 20 waves on twin_altar (wing alternation, W2+ Altar contest, W8+ double wave, shifted W6 Beast lairs)', () => {
    const audit = advanceAllWavesAndAudit('twin_altar', 20261201);

    // W1 has no Altar raiders; W2+ activates Altar contest with central raiders
    expect(audit.get(1)!.sawAltarRaider).toBe(false);
    expect(audit.get(2)!.sawAltarRaider).toBe(true);
    expect(audit.get(8)!.sawAltarRaider).toBe(true);
    expect(audit.get(4)!.sawSplitterOnPrimary).toBe(true);
    expect(audit.get(7)!.sawSpireHexerOnPrimary).toBe(true);
    expect(audit.get(8)!.sawRiftCallerOnPrimary).toBe(true);

    // Verify both shifted north lairs (west 390,500 and east 810,500) on W6 across even/odd seeds
    const w6Even = buildUpcomingWaveIntel({
      wave: 6,
      maxWaves: 20,
      mapId: 'twin_altar',
      mode: 'standard_three_lane',
      seed: 20261200,
    });
    const w6Odd = buildUpcomingWaveIntel({
      wave: 6,
      maxWaves: 20,
      mapId: 'twin_altar',
      mode: 'standard_three_lane',
      seed: 20261201,
    });
    expect(w6Even.beast).toEqual({
      id: 'beast_gloom_stag',
      name: '幽林角兽',
      lairName: '西渊林隙',
      pos: { x: 390, y: 500 },
    });
    expect(w6Odd.beast).toEqual({
      id: 'beast_gloom_stag',
      name: '幽林角兽',
      lairName: '东渊林隙',
      pos: { x: 810, y: 500 },
    });

    // Cross-check against createTwinAltarWavePlan across both offsets
    for (const offset of [0, 1]) {
      const rng = createRng(7000 + offset);
      for (let w = 1; w <= 20; w++) {
        const plan = createTwinAltarWavePlan(w, rng, offset);
        const intel = buildUpcomingWaveIntel({
          wave: w,
          maxWaves: 20,
          mapId: 'twin_altar',
          mode: 'standard_three_lane',
          seed: 7000 + offset,
          laneRotationOffset: offset,
        });
        expect(intel.primaryLane).toBe(plan.primaryLane);
        expect(intel.secondaryLane).toBe(plan.secondaryLane);
        expect(intel.totalSquads).toBe(plan.totalSquads);
      }
    }
  });

  it('proves 100% zero RNG side-effect and zero replay drift when spamming getUpcomingWaveIntel() every tick', () => {
    for (const mapId of ['three_lane', 'twin_altar'] as const) {
      const seed = 20261299;
      const heroIds = ['duskbell', 'ironwall', 'starspark'] as const;
      const companionLanes = ['left', 'right'] as const;

      const sysWithIntel = createHeroSystem();
      const sysBaseline = createHeroSystem();
      const worldWithIntel = new SimWorld({
        seed,
        mode: 'standard_three_lane',
        mapId,
        heroIds,
        companionLanes,
        hooks: sysWithIntel.hooks,
      });
      const worldBaseline = new SimWorld({
        seed,
        mode: 'standard_three_lane',
        mapId,
        heroIds,
        companionLanes,
        hooks: sysBaseline.hooks,
      });

      const playerHeroId = worldBaseline.getReadOnlyWorldView().playerHeroId;
      const compHeroId = worldBaseline
        .getReadOnlyWorldView()
        .units.find((u) => u.kind === 'hero' && !u.isPlayer)!.id;

      const totalTicks = 420;
      for (let t = 1; t <= totalTicks; t++) {
        if (t === 5) {
          const cmd = {
            type: 'assign_companion_lane' as const,
            heroId: compHeroId,
            lane: 'right' as const,
          };
          worldWithIntel.enqueueCommand(cmd);
          worldBaseline.enqueueCommand(cmd);
        }
        if (t === 15) {
          const cmd = { type: 'start_wave_early' as const };
          worldWithIntel.enqueueCommand(cmd);
          worldBaseline.enqueueCommand(cmd);
        }
        if (t === 40) {
          const cmd = {
            type: 'move' as const,
            heroId: playerHeroId,
            dir: { x: 0, y: -1 },
          };
          worldWithIntel.enqueueCommand(cmd);
          worldBaseline.enqueueCommand(cmd);
        }
        if (t === 110) {
          const cmd = {
            type: 'cast_skill' as const,
            heroId: playerHeroId,
            slot: 'Q' as const,
            targetPos: { x: 600, y: 620 },
          };
          worldWithIntel.enqueueCommand(cmd);
          worldBaseline.enqueueCommand(cmd);
        }
        if (t === 150) {
          const cmd = {
            type: 'move' as const,
            heroId: playerHeroId,
            dir: { x: 0, y: 0 },
          };
          worldWithIntel.enqueueCommand(cmd);
          worldBaseline.enqueueCommand(cmd);
        }

        // Spam getUpcomingWaveIntel() repeatedly before and after step on worldWithIntel only
        worldWithIntel.getUpcomingWaveIntel();
        worldWithIntel.getUpcomingWaveIntel();
        worldWithIntel.step();
        worldBaseline.step();
        worldWithIntel.getUpcomingWaveIntel();

        if (t === 14 || t === 16 || t === 200 || t === totalTicks) {
          expect(computeWorldDigest(worldWithIntel.getReadOnlyWorldView())).toBe(
            computeWorldDigest(worldBaseline.getReadOnlyWorldView()),
          );
        }
      }

      const replaySys = createHeroSystem();
      const replayed = runReplay(worldWithIntel.getReplayLog(), totalTicks, replaySys.hooks);
      expect(computeWorldDigest(replayed.world.getReadOnlyWorldView())).toBe(
        computeWorldDigest(worldBaseline.getReadOnlyWorldView()),
      );
    }
  });

  it('handles m0_single_lane and edge parameters cleanly without throwing or leaking boss/beast/altar tags', () => {
    const m0 = new SimWorld({ seed: 42, mode: 'm0_single_lane' });
    const intel = m0.getUpcomingWaveIntel();
    expect(intel).not.toBeNull();
    expect(intel!.primaryLane).toBe('mid');
    expect(intel!.secondaryLane).toBeNull();
    expect(intel!.totalSquads).toBe(3);
    expect(intel!.boss).toBeNull();
    expect(intel!.beast).toBeNull();
    expect(intel!.altarContestActive).toBe(false);
    expect(intel!.altarDoubleWave).toBe(false);

    m0.enqueueCommand({ type: 'start_wave_early' });
    m0.step();
    expect(m0.getUpcomingWaveIntel()).toBeNull();

    // Defensive clamping for NaN / out-of-range waves and negative lane offsets
    expect(resolveDeterministicPrimaryLane(Number.NaN, 'three_lane', 'standard_three_lane', -1)).toBe(
      'right',
    );
    const clamped = buildUpcomingWaveIntel({
      wave: 99,
      maxWaves: 20,
      mapId: 'twin_altar',
      mode: 'standard_three_lane',
      seed: Number.NaN,
      laneRotationOffset: -3,
    });
    expect(clamped.wave).toBe(20);
    expect(clamped.boss?.id).toBe('boss_eclipse_sovereign');
    expect(clamped.altarContestActive).toBe(true);
    expect(clamped.altarDoubleWave).toBe(true);
  });

  it('renders M0Hud prep intel strip & PrepCampOverlay intel/primary-lane highlight safely with zero innerHTML writes and auto-hides on wave start', () => {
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
        if (force === true) {
          this.set.add(token);
          return true;
        }
        if (force === false) {
          this.set.delete(token);
          return false;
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
      disabled = false;
      width = 0;
      height = 0;
      parentNode: FakeElement | null = null;
      readonly children: FakeElement[] = [];
      readonly dataset: Record<string, string> = {};
      readonly style: Record<string, string> = {};
      readonly classList = new FakeClassList();
      readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
      innerHTMLWrites = 0;
      private _className = '';
      private _textContent = '';
      private _innerHTML = '';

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
      get innerHTML(): string {
        return this._innerHTML;
      }
      set innerHTML(val: string) {
        this.innerHTMLWrites += 1;
        this._innerHTML = val;
        for (const child of this.children) child.parentNode = null;
        this.children.length = 0;
      }
      get childElementCount(): number {
        return this.children.length;
      }
      append(...nodes: Array<FakeElement | string>): void {
        for (const n of nodes) {
          if (typeof n !== 'string') {
            n.parentNode = this;
            this.children.push(n);
          }
        }
      }
      appendChild(node: FakeElement): FakeElement {
        node.parentNode = this;
        this.children.push(node);
        return node;
      }
      remove(): void {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      setAttribute(): void {}
      getContext(): null {
        return null;
      }
      addEventListener(type: string, fn: (ev: unknown) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: unknown) => void): void {
        const list = this.listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      }
      dispatch(type: string): void {
        const list = this.listeners.get(type) ?? [];
        for (const fn of list) {
          fn({ stopPropagation: () => {}, target: this });
        }
      }
      blur(): void {}
      querySelector(): FakeElement {
        const stub = new FakeElement('div');
        this.appendChild(stub);
        return stub;
      }
      querySelectorAll(): FakeElement[] {
        return [];
      }
      findFirst(predicate: (el: FakeElement) => boolean): FakeElement | null {
        if (predicate(this)) return this;
        for (const c of this.children) {
          const hit = c.findFirst(predicate);
          if (hit) return hit;
        }
        return null;
      }
      findAll(predicate: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
        if (predicate(this)) out.push(this);
        for (const c of this.children) {
          c.findAll(predicate, out);
        }
        return out;
      }
    }

    const rootHead = new FakeElement('head');
    const rootBody = new FakeElement('body');
    const fakeDoc = {
      head: rootHead,
      body: rootBody,
      createElement: (tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => text,
      getElementById: (id: string) =>
        rootHead.findFirst((el) => el.id === id) ?? rootBody.findFirst((el) => el.id === id),
    };

    const g = globalThis as unknown as { document?: unknown; window?: unknown };
    const hadDoc = 'document' in g;
    const prevDoc = g.document;
    const hadWin = 'window' in g;
    const prevWin = g.window;
    g.document = fakeDoc;
    g.window = {
      devicePixelRatio: 1,
      getComputedStyle: () => ({ position: 'relative' }),
      setTimeout: () => 1,
      clearTimeout: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    try {
      const focusedLanes: LaneId[] = [];
      const focusedPoints: Vec2[] = [];
      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleMute: () => {},
          onRestart: () => {},
          onFocusLane: (lane) => focusedLanes.push(lane),
          onFocusPoint: (pos) => focusedPoints.push(pos),
        },
        { container: rootBody as unknown as HTMLElement },
      );

      const twinW6Intel = buildUpcomingWaveIntel({
        wave: 6,
        maxWaves: 20,
        mapId: 'twin_altar',
        mode: 'standard_three_lane',
        seed: 20261200,
      });
      hud.setUpcomingWaveIntel(twinW6Intel);

      const hudRoot = rootBody.findFirst((el) => el.classList.contains('bl-hud-root'))!;
      const prepBar = rootBody.findFirst((el) => el.dataset.testid === 'hud-prep-intel')!;
      const primaryBtn = rootBody.findFirst(
        (el) => el.dataset.testid === 'prep-intel-primary-lane',
      )!;
      const bossBtn = rootBody.findFirst((el) => el.dataset.testid === 'prep-intel-boss')!;
      const beastBtn = rootBody.findFirst((el) => el.dataset.testid === 'prep-intel-beast')!;
      const altarBtn = rootBody.findFirst((el) => el.dataset.testid === 'prep-intel-altar')!;

      expect(hudRoot.classList.contains('has-prep-intel')).toBe(true);
      expect(prepBar.classList.contains('is-visible')).toBe(true);
      expect(prepBar.classList.contains('is-boss-wave')).toBe(false);
      expect(prepBar.innerHTMLWrites).toBe(0);
      expect(primaryBtn.textContent).toContain('主压');
      expect(bossBtn.classList.contains('is-hidden')).toBe(true);
      expect(beastBtn.textContent).toContain('幽林角兽');
      expect(beastBtn.textContent).toContain('西渊林隙');
      expect(altarBtn.textContent).toContain('星渊古坛开争');

      // Clicking pills focuses expected lane / beast lair / altar point
      primaryBtn.dispatch('click');
      beastBtn.dispatch('click');
      altarBtn.dispatch('click');
      expect(focusedLanes).toEqual([twinW6Intel.primaryLane]);
      expect(focusedPoints).toEqual([
        { x: 390, y: 500 },
        { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y },
      ]);

      // Boss wave switches bar into boss-wave styling and Boss pill focuses boss lane
      const threeLaneW5Intel = buildUpcomingWaveIntel({
        wave: 5,
        maxWaves: 20,
        mapId: 'three_lane',
        mode: 'standard_three_lane',
        seed: 20261201,
      });
      hud.setUpcomingWaveIntel(threeLaneW5Intel);
      expect(prepBar.classList.contains('is-boss-wave')).toBe(true);
      expect(primaryBtn.textContent).toContain('主攻');
      expect(bossBtn.classList.contains('is-hidden')).toBe(false);
      expect(bossBtn.textContent).toContain('裂垣铁颚');
      expect(beastBtn.classList.contains('is-hidden')).toBe(true);
      expect(altarBtn.classList.contains('is-hidden')).toBe(true);
      bossBtn.dispatch('click');
      expect(focusedLanes).toEqual([twinW6Intel.primaryLane, threeLaneW5Intel.boss!.lane]);

      // Auto-hide as soon as world enters wave phase
      const world = new SimWorld({
        seed: 20261200,
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        heroIds: ['windplume', 'ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
      });
      const prepView = world.getWorldView();
      const waveView = { ...prepView, phase: 'wave' as const };
      hud.update(waveView, []);
      expect(prepBar.classList.contains('is-visible')).toBe(false);
      expect(hudRoot.classList.contains('has-prep-intel')).toBe(false);

      // Re-showing on next prep & clearing cleanly on reset()
      hud.update(prepView, []);
      expect(prepBar.classList.contains('is-visible')).toBe(true);
      hud.reset();
      expect(prepBar.classList.contains('is-visible')).toBe(false);
      expect(hudRoot.classList.contains('has-prep-intel')).toBe(false);

      // PrepCampOverlay renders camp-wave-intel and marks primaryLane companion buttons in place
      const camp = new PrepCampOverlay(
        {
          onBuyItem: () => {},
          onSellItem: () => {},
          onRepairTower: () => {},
          onUpgradeTower: () => {},
          onRebuildTower: () => {},
          onAssignCompanionLane: () => {},
          onStartWaveEarly: () => {},
        },
        rootBody as unknown as HTMLElement,
      );
      const w5Intel = buildUpcomingWaveIntel({
        wave: 5,
        maxWaves: 20,
        mapId: 'twin_altar',
        mode: 'standard_three_lane',
        seed: 20261200,
      });
      camp.toggle(prepView, true, w5Intel);

      const campIntel = rootBody.findFirst((el) => el.dataset.testid === 'camp-wave-intel')!;
      expect(campIntel.classList.contains('is-hidden')).toBe(false);
      expect(campIntel.classList.contains('is-boss-wave')).toBe(true);
      expect(campIntel.innerHTMLWrites).toBe(0);
      const primaryCompBtns = rootBody.findAll(
        (el) => el.dataset.compLane === w5Intel.primaryLane,
      );
      expect(primaryCompBtns.length).toBe(2);
      for (const btn of primaryCompBtns) {
        expect(btn.classList.contains('is-primary-intel')).toBe(true);
        expect(btn.textContent).toContain('★');
      }

      // Leaving prep hides camp wave intel & clears primary highlight in place (same button refs!)
      camp.update(waveView, true, null);
      expect(campIntel.classList.contains('is-hidden')).toBe(true);
      const primaryCompBtnsAfter = rootBody.findAll(
        (el) => el.dataset.compLane === w5Intel.primaryLane,
      );
      expect(primaryCompBtnsAfter[0]).toBe(primaryCompBtns[0]);
      expect(primaryCompBtnsAfter[0].classList.contains('is-primary-intel')).toBe(false);
      expect(primaryCompBtnsAfter[0].textContent).not.toContain('★');

      camp.destroy();
      hud.destroy();
    } finally {
      if (hadDoc) {
        g.document = prevDoc;
      } else {
        delete g.document;
      }
      if (hadWin) {
        g.window = prevWin;
      } else {
        delete g.window;
      }
    }
  });
});
