import { describe, expect, it, vi } from 'vitest';
import { SIM_TICK_RATE, type LaneId, type Vec2 } from '../sim/contracts.ts';
import { createHeroSystem } from '../sim/heroes/hooks.ts';
import { SimWorld } from '../sim/core/world.ts';
import { TWIN_ALTAR_SPEC } from '../sim/lanes/map.ts';
import { HERO_LIST } from '../data/heroes.ts';
import {
  buildLiveScoreboardViewModel,
  formatItemTooltip,
  getFallbackHeroAccentHex,
  LIVE_SCOREBOARD_REFRESH_TICKS,
  LiveScoreboardOverlay,
} from './liveScoreboardOverlay.ts';
import { formatHeroItemTooltip, formatItemPassiveValuation } from './itemTooltip.ts';
import {
  CINDER_AURA_BASE_DPS,
  CINDER_AURA_MAX_HP_RATIO,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  IRON_THORNS_BASE_DAMAGE,
  IRON_THORNS_MAX_HP_RATIO,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  TRIPLE_VOLLEY_BOSS_DAMAGE_CAP,
  UNYIELDING_MEND_HEAL_HP_RATIO,
} from '../sim/items/passives.ts';
import {
  ASTRAL_AMPLIFY_MULTIPLIER,
  BLOOD_TIDE_BONUS_AD,
  BLOOD_TIDE_HP_THRESHOLD,
} from '../sim/items/stats.ts';
import {
  createMinion,
  createRiftCallerMinion,
  createSpireHexerMinion,
} from '../sim/lanes/units.ts';
import { classifyMinimapTacticalZone, M0Hud } from './m0Hud.ts';
import { PauseOverlay } from './pauseOverlay.ts';
import { CareerArchiveOverlay, getCareerHeroMeta } from './careerArchiveOverlay.ts';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {},
    Math: {
      Vector2: class MockVector2 {
        x = 0;
        y = 0;
      },
    },
    Input: {
      Keyboard: {
        KeyCodes: {
          TAB: 9,
          W: 87,
          A: 65,
          S: 83,
          D: 68,
          UP: 38,
          DOWN: 40,
          LEFT: 37,
          RIGHT: 39,
        },
      },
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { BattleScene } from '../scenes/BattleScene.ts';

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
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> & { setProperty: (name: string, value: string) => void } =
    Object.assign(Object.create(null) as Record<string, string>, {
      setProperty(this: Record<string, string>, name: string, value: string): void {
        this[name] = value;
      },
    });
  readonly classList = new FakeClassList();
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  innerHTMLWrites = 0;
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
  get innerHTML(): string {
    return '';
  }
  set innerHTML(_val: string) {
    this.innerHTMLWrites += 1;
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
    for (const fn of [...bucket]) {
      fn(ev);
    }
  }
  blur(): void {}
  select(): void {}
  getContext(): null {
    return null;
  }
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
    for (const c of this.children) {
      c.findAll(predicate, acc);
    }
    return acc;
  }
}

function withFakeDom<T>(fn: (dom: { head: FakeElement; body: FakeElement }) => T): T {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const fakeDocument = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => {
      const node = new FakeElement('#text');
      node.textContent = text;
      return node;
    },
    getElementById: (id: string) =>
      head.findFirst((el) => el.id === id) ?? body.findFirst((el) => el.id === id),
  };

  const g = globalThis as unknown as { document?: unknown };
  const hadDoc = 'document' in g;
  const prevDoc = g.document;
  g.document = fakeDocument;
  try {
    return fn({ head, body });
  } finally {
    if (hadDoc) {
      g.document = prevDoc;
    } else {
      delete g.document;
    }
  }
}

describe('In-Match Live Tactical Scoreboard (liveScoreboardOverlay)', () => {
  it('suppresses opening 0-damage MVP, reflects live 3-hero combat stats, 6-slot items, lane towers, and throttles needsRefresh on three_lane', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261211,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      difficulty: 'normal',
      heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
      hooks: heroSys.hooks,
    });

    // 1. Opening prep (0 damage): isMvp must be false for all heroes
    const openView = world.getReadOnlyWorldView();
    const openReport = world.getMatchSummary();
    const openVm = buildLiveScoreboardViewModel(openView, openReport, world.getAltarView());

    expect(openVm.header.mapId).toBe('three_lane');
    expect(openVm.header.mapName).toBe('烽垣三路');
    expect(openVm.header.phase).toBe('prep');
    expect(openVm.header.phaseLabel).toBe('备战');
    expect(openVm.header.gold).toBe(500);
    expect(openVm.altar).toBeNull();
    expect(openVm.lanes).toHaveLength(3);
    expect(openVm.lanes.map((l) => l.lane)).toEqual(['left', 'mid', 'right']);
    expect(openVm.heroes).toHaveLength(3);
    expect(openVm.heroes.every((h) => h.isMvp === false)).toBe(true);
    expect(openVm.heroes.every((h) => h.items.length === 6)).toBe(true);
    expect(openVm.heroes[0].items.every((slot) => slot.empty)).toBe(true);
    expect(openVm.heroes[0].roleLaneLabel).toBe('中路');

    // 2. Buy basic item during prep, then advance into active Wave 1 combat
    world.enqueueCommand({
      type: 'buy_item',
      heroId: openView.playerHeroId,
      itemId: 'iron_blade',
    });
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let tick = 0; tick < 1500; tick++) {
      world.step();
    }

    const battleView = world.getReadOnlyWorldView();
    const battleReport = world.getMatchSummary();
    const battleVm = buildLiveScoreboardViewModel(battleView, battleReport, world.getAltarView());

    expect(battleVm.header.phase).toBe('wave');
    expect(battleVm.header.phaseLabel).toBe('夜潮来袭');
    expect(battleVm.header.durationText).toBe('00:25');
    expect(battleVm.heroes[0].isPlayer).toBe(true);
    expect(battleVm.heroes[0].items).toHaveLength(6);
    expect(battleVm.heroes[0].items[0]).toMatchObject({
      empty: false,
      itemId: 'iron_blade',
      name: '精铁短刃',
      tier: 1,
      category: 'attack',
      cost: 300,
    });
    expect(battleVm.heroes[0].items[1]).toEqual({ empty: true });
    expect(battleVm.heroes[0].attackDamage).toBeGreaterThan(0);
    expect(battleVm.heroes[0].armor).toBeGreaterThan(0);

    // Real battle produces hero damage/taken/support and assigns exactly one live MVP
    const totalDealt = battleVm.heroes.reduce((sum, h) => sum + h.damageDealt, 0);
    const totalTaken = battleVm.heroes.reduce((sum, h) => sum + h.damageTaken, 0);
    const totalSupport = battleVm.heroes.reduce(
      (sum, h) => sum + h.healingDone + h.shieldGranted,
      0,
    );
    expect(totalDealt).toBeGreaterThan(500);
    expect(totalTaken).toBeGreaterThan(100);
    expect(totalSupport).toBeGreaterThan(50);
    expect(battleVm.heroes.filter((h) => h.isMvp)).toHaveLength(1);
    expect(battleVm.lanes.some((l) => l.towerDamageTaken > 0)).toBe(true);
    expect(battleVm.lanes.every((l) => l.tiers.length === 3)).toBe(true);

    // 3. Overlay DOM, click focus callbacks, zero innerHTML, and needsRefresh 12-tick throttle
    withFakeDom(({ head, body }) => {
      const focusedLanes: LaneId[] = [];
      const openEvents: boolean[] = [];
      const overlay = new LiveScoreboardOverlay(
        {
          onFocusLane: (lane) => focusedLanes.push(lane),
          onOpenChange: (open) => openEvents.push(open),
        },
        { container: body as unknown as HTMLElement },
      );

      expect(overlay.isOpen()).toBe(false);
      expect(overlay.needsRefresh(battleView)).toBe(false);

      // Opening via toggle renders immediately and resets throttle window
      expect(overlay.toggle(battleView, battleReport, null)).toBe(true);
      expect(overlay.isOpen()).toBe(true);
      expect(openEvents).toEqual([true]);
      expect(overlay.needsRefresh(battleView)).toBe(false);

      // Advancing < 12 ticks in same wave & phase stays throttled
      for (let i = 0; i < LIVE_SCOREBOARD_REFRESH_TICKS - 1; i++) {
        world.step();
      }
      expect(overlay.needsRefresh(world.getReadOnlyWorldView())).toBe(false);

      // Reaching exactly 12 ticks unlocks refresh
      world.step();
      const viewAt12 = world.getReadOnlyWorldView();
      expect(overlay.needsRefresh(viewAt12)).toBe(true);
      overlay.update(viewAt12, world.getMatchSummary(), null);
      expect(overlay.needsRefresh(viewAt12)).toBe(false);

      // Phase change bypasses tick throttle immediately
      expect(
        overlay.needsRefresh({
          ...viewAt12,
          phase: 'prep',
        }),
      ).toBe(true);

      // Wave change bypasses tick throttle immediately
      expect(
        overlay.needsRefresh({
          ...viewAt12,
          wave: viewAt12.wave + 1,
        }),
      ).toBe(true);

      // Click lane card triggers onFocusLane, close button closes overlay
      const leftCard = body.findFirst(
        (el) => el.dataset.testid === 'live-scoreboard-lane-left',
      );
      expect(leftCard).not.toBeNull();
      leftCard!.dispatch('click');
      expect(focusedLanes).toEqual(['left']);

      const heroRows = body.findAll(
        (el) => el.dataset.testid === 'live-scoreboard-hero-row',
      );
      expect(heroRows).toHaveLength(3);

      const closeBtn = body.findFirst(
        (el) => el.dataset.testid === 'live-scoreboard-close',
      );
      expect(closeBtn).not.toBeNull();
      closeBtn!.dispatch('click');
      expect(overlay.isOpen()).toBe(false);
      expect(openEvents).toEqual([true, false]);

      // Verify zero innerHTML usage anywhere in created DOM tree
      const allEls = body.findAll(() => true);
      expect(allEls.every((el) => el.innerHTMLWrites === 0)).toBe(true);

      // Style tag exists while mounted and cleans up when last instance destroys
      expect(head.findFirst((el) => el.id === 'beaconlanes-live-scoreboard-style')).not.toBeNull();
      overlay.destroy();
      expect(head.findFirst((el) => el.id === 'beaconlanes-live-scoreboard-style')).toBeNull();
    });
  });

  it('surfaces twin_altar 2 active wings, live central Astral Altar capture telemetry, and player roam label', () => {
    let wipeWave = false;
    let parkPlayerAtAltar = false;
    const heroSys = createHeroSystem();

    const world = new SimWorld({
      seed: 20261212,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      difficulty: 'hard',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && wipeWave) {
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
          if (hero.isPlayer && parkPlayerAtAltar) {
            hero.pos.x = TWIN_ALTAR_SPEC.pos.x;
            hero.pos.y = TWIN_ALTAR_SPEC.pos.y;
            // Clear nearby altar enemies so player cleanly captures the Astral Altar
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                const d = Math.hypot(u.pos.x - TWIN_ALTAR_SPEC.pos.x, u.pos.y - TWIN_ALTAR_SPEC.pos.y);
                if (d <= TWIN_ALTAR_SPEC.radius + 40) {
                  ctx.applyDamage({
                    sourceId: hero.id,
                    targetId: u.id,
                    amount: 99999,
                    damageType: 'true',
                  });
                }
              }
            }
          }
          return heroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });

    // Clear Wave 1 into Wave 2 (Altar activates in Wave 2+)
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 1600; i++) {
      world.step();
    }
    wipeWave = true;
    for (let i = 0; i < 30 && world.getReadOnlyWorldView().phase !== 'prep'; i++) {
      world.step();
    }
    wipeWave = false;

    // Start Wave 2 and stand player hero inside Astral Altar until captured by ally
    world.enqueueCommand({ type: 'start_wave_early' });
    parkPlayerAtAltar = true;
    let sawCapturingProgress = false;
    for (let i = 0; i < 700; i++) {
      world.step();
      const av = world.getAltarView();
      if (av && av.owner === 'neutral' && av.control > 10) {
        sawCapturingProgress = true;
      }
      if (av && av.owner === 'ally') {
        break;
      }
    }
    parkPlayerAtAltar = false;

    const view = world.getReadOnlyWorldView();
    const report = world.getMatchSummary();
    const altarView = world.getAltarView();
    const vm = buildLiveScoreboardViewModel(view, report, altarView);

    expect(sawCapturingProgress).toBe(true);
    expect(vm.header.mapId).toBe('twin_altar');
    expect(vm.header.mapName).toBe('双翼星坛');
    expect(vm.header.difficulty).toBe('hard');
    expect(vm.lanes).toHaveLength(2);
    expect(vm.lanes.map((l) => l.lane)).toEqual(['left', 'right']);

    // Main hero gets roam/altar label; companions keep left/right wing labels
    const playerRow = vm.heroes.find((h) => h.isPlayer)!;
    const companionRows = vm.heroes.filter((h) => !h.isPlayer);
    expect(playerRow.roleLaneLabel).toBe('星坛游走');
    expect(companionRows.map((h) => h.roleLaneLabel).sort()).toEqual(['右翼', '左翼']);

    // Live Astral Altar capture telemetry
    expect(vm.altar).not.toBeNull();
    expect(vm.altar!.active).toBe(true);
    expect(vm.altar!.owner).toBe('ally');
    expect(vm.altar!.control).toBe(100);
    expect(vm.altar!.allyCaptures).toBe(1);
    expect(vm.altar!.enemyCaptures).toBe(0);
    expect(vm.altar!.buffRemainingSec).toBeGreaterThan(0);
    expect(vm.altar!.pos).toEqual({
      x: TWIN_ALTAR_SPEC.pos.x,
      y: TWIN_ALTAR_SPEC.pos.y,
    });

    // DOM mounts Left | Altar | Right in 3 columns and fires onFocusPoint on Altar click
    withFakeDom(({ body }) => {
      const focusedPoints: Vec2[] = [];
      const overlay = new LiveScoreboardOverlay(
        {
          onFocusPoint: (pos) => focusedPoints.push(pos),
        },
        { container: body as unknown as HTMLElement },
      );

      overlay.toggle(view, report, altarView);
      const grid = body.findFirst((el) => el.classList.contains('bl-sb-lanes-grid'));
      expect(grid).not.toBeNull();
      expect(grid!.children.map((c) => c.dataset.testid)).toEqual([
        'live-scoreboard-lane-left',
        'live-scoreboard-altar',
        'live-scoreboard-lane-right',
      ]);

      const altarCard = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-altar');
      expect(altarCard).not.toBeNull();
      altarCard!.dispatch('click');
      expect(focusedPoints).toEqual([
        { x: TWIN_ALTAR_SPEC.pos.x, y: TWIN_ALTAR_SPEC.pos.y },
      ]);

      overlay.destroy();
    });
  });

  it('handles M0 single-lane mode, tower rebuilding state (2 waves left), dead hero respawn timer, beast status, and unknown item fallback', () => {
    // 1. M0 single-lane mode: 1 lane, altar === null
    const m0World = new SimWorld({
      seed: 20261213,
      mode: 'm0_single_lane',
    });
    const m0View = m0World.getReadOnlyWorldView();
    const m0Report = m0World.getMatchSummary();
    const m0Vm = buildLiveScoreboardViewModel(m0View, m0Report, m0World.getAltarView());

    expect(m0Vm.lanes).toHaveLength(1);
    expect(m0Vm.lanes[0].lane).toBe('mid');
    expect(m0Vm.altar).toBeNull();
    expect(m0Vm.heroes).toHaveLength(1);
    expect(m0Vm.heroes[0].roleLaneLabel).toBe('中路');

    // 2. Tower rebuilding state (state === 'rebuilding', rebuildWavesLeft === 2) in live SimWorld
    let destroyMidOuter = false;
    let wipeWave = false;
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261214,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && destroyMidOuter) {
            destroyMidOuter = false;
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
          if (hero.isPlayer && wipeWave) {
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

    world.enqueueCommand({ type: 'start_wave_early' });
    destroyMidOuter = true;
    world.step();

    for (let i = 0; i < 1600; i++) {
      world.step();
    }
    wipeWave = true;
    for (let i = 0; i < 30 && world.getReadOnlyWorldView().phase !== 'prep'; i++) {
      world.step();
    }
    wipeWave = false;

    const prep2View = world.getReadOnlyWorldView();
    const ruinedMidOuter = prep2View.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    expect(ruinedMidOuter.alive).toBe(false);

    // Commission rebuild in Wave 2 prep
    world.enqueueCommand({ type: 'rebuild_tower', towerId: ruinedMidOuter.id });
    world.step();

    const rebuildingView = world.getReadOnlyWorldView();
    const rebuildingReport = world.getMatchSummary();
    const rebuildingVm = buildLiveScoreboardViewModel(
      rebuildingView,
      rebuildingReport,
      world.getAltarView(),
    );

    expect(rebuildingVm.altar).toBeNull();
    const midLane = rebuildingVm.lanes.find((l) => l.lane === 'mid')!;
    const midOuterTier = midLane.tiers.find((t) => t.tier === 'outer')!;
    expect(midOuterTier.state).toBe('rebuilding');
    expect(midOuterTier.rebuildWavesLeft).toBe(2);
    expect(midOuterTier.shortLabel).toBe('前哨');
    expect(midOuterTier.hpPct).toBe(0);

    // 3. Edge cases: dead hero respawnSec, unknown item fallback, beast_buff status
    const edgeView = {
      ...rebuildingView,
      units: rebuildingView.units.map((u) => {
        if (u.id === rebuildingView.playerHeroId) {
          return {
            ...u,
            alive: false,
            hp: 0,
            respawnTicks: SIM_TICK_RATE * 4 + 5,
            items: ['unknown_relic_xyz'],
            statuses: [
              ...u.statuses,
              {
                id: 'test-beast-buff',
                kind: 'beast_buff' as const,
                sourceId: 1,
                remainingTicks: SIM_TICK_RATE * 18,
                magnitude: 0.18,
              },
            ],
          };
        }
        return u;
      }),
    };

    const edgeVm = buildLiveScoreboardViewModel(edgeView, rebuildingReport, null);
    const edgePlayer = edgeVm.heroes.find((h) => h.isPlayer)!;
    expect(edgePlayer.alive).toBe(false);
    expect(edgePlayer.respawnSec).toBe(5);
    expect(edgePlayer.items[0]).toMatchObject({
      empty: false,
      itemId: 'unknown_relic_xyz',
      name: 'unknown_relic_xyz',
    });
    expect(edgeVm.beastStatus).not.toBeNull();
    expect(edgeVm.beastStatus!.state).toBe('buff');
    expect(edgeVm.beastStatus!.detail).toContain('18s');
    expect(edgeVm.beastStatus!.focusPos).toBeNull();

    // 4. Alive beast focus click, pointerdown stopPropagation on card, and reset()
    const aliveBeastPos = { x: 398, y: 830 };
    const aliveBeastView = {
      ...rebuildingView,
      units: [
        ...rebuildingView.units,
        {
          ...rebuildingView.units[0],
          id: 99999,
          kind: 'beast' as const,
          team: 'neutral' as const,
          lane: null,
          name: '幽林夜兽',
          pos: aliveBeastPos,
          hp: 900,
          maxHp: 1200,
          alive: true,
        },
      ],
    };
    const aliveBeastVm = buildLiveScoreboardViewModel(aliveBeastView, rebuildingReport, null);
    expect(aliveBeastVm.beastStatus).toMatchObject({
      state: 'alive',
      focusPos: aliveBeastPos,
    });

    withFakeDom(({ body }) => {
      const focusedPoints: Vec2[] = [];
      const overlay = new LiveScoreboardOverlay(
        { onFocusPoint: (pos) => focusedPoints.push(pos) },
        { container: body as unknown as HTMLElement },
      );

      overlay.toggle(aliveBeastView, rebuildingReport, null);
      const card = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-card')!;
      let stopped = 0;
      card.dispatch('pointerdown', {
        stopPropagation: () => {
          stopped += 1;
        },
      });
      expect(stopped).toBe(1);

      const beastBar = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-beast')!;
      beastBar.dispatch('click');
      expect(focusedPoints).toEqual([aliveBeastPos]);

      // Reset closes overlay and clears throttle timestamps
      overlay.reset();
      expect(overlay.isOpen()).toBe(false);
      overlay.setOpen(true);
      expect(overlay.needsRefresh(aliveBeastView)).toBe(true);
      overlay.destroy();
    });
  });

  it('wires M0Hud scoreboard button, keyHint suffix, and twin_altar no-report end-modal lane hiding', () => {
    const twinWorld = new SimWorld({
      seed: 20261215,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });

    withFakeDom(({ body }) => {
      let toggleCalls = 0;
      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleCamp: () => {},
          onToggleScoreboard: () => {
            toggleCalls += 1;
          },
          onToggleMute: () => {},
          onRestart: () => {},
        },
        { container: body as unknown as HTMLElement },
      );

      const sbBtn = body.findFirst((el) => el.dataset.testid === 'hud-scoreboard-btn');
      expect(sbBtn).not.toBeNull();
      expect(sbBtn!.textContent).toBe('战况 Tab');
      sbBtn!.dispatch('click');
      expect(toggleCalls).toBe(1);

      hud.setScoreboardOpen(true);
      expect(sbBtn!.textContent).toBe('收起 Tab');
      expect(sbBtn!.classList.contains('is-primary')).toBe(true);

      hud.setScoreboardOpen(false);
      expect(sbBtn!.textContent).toBe('战况 Tab');
      expect(sbBtn!.classList.contains('is-primary')).toBe(false);

      const keyHint = body.findFirst((el) => el.classList.contains('bl-hud-keyhint'));
      expect(keyHint).not.toBeNull();
      expect(keyHint!.textContent).toContain('· Tab 战况');

      // Fallback end-modal (report === null) on twin_altar must hide inactive mid chip & use 2 columns
      const defeatView = {
        ...twinWorld.getReadOnlyWorldView(),
        phase: 'defeat' as const,
      };
      hud.update(defeatView, []);

      const lanesWrap = body.findFirst((el) => el.classList.contains('bl-hud-modal-lanes'));
      expect(lanesWrap).not.toBeNull();
      expect(lanesWrap!.style.gridTemplateColumns).toBe('repeat(2, 1fr)');

      const leftChip = lanesWrap!.findFirst((el) => el.dataset.lane === 'left')!;
      const midChip = lanesWrap!.findFirst((el) => el.dataset.lane === 'mid')!;
      const rightChip = lanesWrap!.findFirst((el) => el.dataset.lane === 'right')!;
      expect(leftChip.style.display).toBe('');
      expect(midChip.style.display).toBe('none');
      expect(rightChip.style.display).toBe('');

      hud.destroy();
    });
  });

  it('guards critical low-HP rounding (1% floor), Wave 2+ prep altar labels, tower beast_buff fallback, and non-clickable buff bar', () => {
    const twinWorld = new SimWorld({
      seed: 20261216,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });

    const baseView = twinWorld.getReadOnlyWorldView();
    const baseReport = twinWorld.getMatchSummary();
    const baseAltar = twinWorld.getAltarView()!;

    // 1. Wave 1 prep shows "第 2 波开启争夺", while Wave 5 prep neutral shows "备战休整 · 开波争夺"
    const w1Vm = buildLiveScoreboardViewModel(baseView, baseReport, baseAltar);
    expect(w1Vm.altar!.statusLabel).toBe('第 2 波开启争夺');

    const w5PrepView = {
      ...baseView,
      wave: 5,
      phase: 'prep' as const,
      units: baseView.units.map((u) => {
        if (u.id === baseView.beaconId) {
          return { ...u, hp: 5, maxHp: 2500 }; // 0.2% -> must round to 1%, not 0%
        }
        if (u.id === baseView.playerHeroId) {
          return { ...u, alive: true, hp: 3, maxHp: 1200 }; // 0.25% -> must round to 1%, not 0%
        }
        if (u.kind === 'tower' && u.team === 'ally' && u.lane === 'left' && u.towerTier === 'outer') {
          return {
            ...u,
            statuses: [
              ...u.statuses,
              {
                id: 'tower-beast-buff',
                kind: 'beast_buff' as const,
                sourceId: u.id,
                remainingTicks: SIM_TICK_RATE * 12,
                magnitude: 0.18,
              },
            ],
          };
        }
        return u;
      }),
    };
    const w5Vm = buildLiveScoreboardViewModel(
      w5PrepView,
      baseReport,
      { ...baseAltar, active: false, owner: 'neutral', control: 0 },
    );

    expect(w5Vm.altar!.statusLabel).toBe('备战休整 · 开波争夺');
    expect(w5Vm.header.beaconPct).toBe(1);
    expect(w5Vm.heroes.find((h) => h.isPlayer)!.hpPct).toBe(1);
    expect(w5Vm.beastStatus).not.toBeNull();
    expect(w5Vm.beastStatus!.state).toBe('buff');
    expect(w5Vm.beastStatus!.detail).toContain('12s');

    // Buff bar is disabled and does not invoke onFocusPoint
    withFakeDom(({ body }) => {
      const focusedPoints: Vec2[] = [];
      const overlay = new LiveScoreboardOverlay(
        { onFocusPoint: (pos) => focusedPoints.push(pos) },
        { container: body as unknown as HTMLElement },
      );
      overlay.toggle(w5PrepView, baseReport, { ...baseAltar, active: false, owner: 'neutral', control: 0 });
      const beastBar = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-beast')!;
      expect(beastBar.disabled).toBe(true);
      beastBar.dispatch('click');
      expect(focusedPoints).toEqual([]);
      overlay.destroy();
    });
  });

  it('wires BattleScene Tab/Escape/B lifecycle, modifier guard, zero-pause WASD, summary throttle, peek dismiss, and cleanup', () => {
    withFakeDom(({ head, body }) => {
      const heroSystem = createHeroSystem();
      const world = new SimWorld({
        seed: 20261217,
        mode: 'standard_three_lane',
        mapId: 'three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
        hooks: heroSystem.hooks,
      });

      let summaryCalls = 0;
      const origSummary = world.getMatchSummary.bind(world);
      world.getMatchSummary = () => {
        summaryCalls += 1;
        return origSummary();
      };

      const capturedKeys: number[] = [];
      const removedCaptures: number[] = [];
      const kbListeners = new Map<string, Array<(ev: unknown) => void>>();
      const keyState = new Map<number, { isDown: boolean }>();
      const getKey = (code: number) => {
        let entry = keyState.get(code);
        if (!entry) {
          entry = { isDown: false };
          keyState.set(code, entry);
        }
        return entry;
      };

      const scene = new BattleScene();
      const internal = scene as unknown as Record<string, unknown>;
      internal.world = world;
      internal.heroSystem = heroSystem;
      internal.latestView = world.getReadOnlyWorldView();
      internal.cleanedUp = false;
      internal.accumulator = 0;
      internal.lastMoveX = 0;
      internal.lastMoveY = 0;
      internal.hasPointerMoved = false;
      internal.matchRecorded = false;
      internal.currentMode = 'standard_three_lane';
      internal.currentMapId = 'three_lane';
      internal.currentDifficulty = 'normal';
      internal.currentSeed = 20261217;
      internal.soundEngine = {
        unlock: () => {},
        processEvents: () => {},
        triggerAlertCue: () => false,
        dispose: () => {},
      };
      const hudOpenStates: boolean[] = [];
      let campOpen = false;
      internal.hud = {
        setHeroSkills: () => {},
        setRunModeBadge: () => {},
        setMatchDifficulty: () => {},
        setAltarView: () => {},
        setMatchCounters: () => {},
        setSettlementSummary: () => {},
        setCampOpen: () => {},
        setScoreboardOpen: (open: boolean) => hudOpenStates.push(open),
        notifyOnboardingAction: () => {},
        getOnboardingWorldCue: () => null,
        reset: () => {},
        update: () => {},
        destroy: () => {},
      };
      internal.prepCamp = {
        isOpen: () => campOpen,
        setOpen: (open: boolean) => {
          if (campOpen === open) return;
          campOpen = open;
          if (open) {
            (internal.liveScoreboard as LiveScoreboardOverlay | undefined)?.setOpen(false);
          }
        },
        toggle: () => {
          (internal.prepCamp as { setOpen: (o: boolean) => void }).setOpen(!campOpen);
        },
        reset: () => {
          campOpen = false;
        },
        update: () => {},
        destroy: () => {},
      };
      internal.battlefieldRenderer = {
        reset: () => {},
        render: () => {},
        destroy: () => {},
      };
      internal.cameras = {
        main: {
          scrollX: 0,
          scrollY: 0,
          width: 1280,
          height: 720,
          zoom: 0.86,
          zoomX: 0.86,
          zoomY: 0.86,
          setZoom: () => {},
          setBounds: () => {},
          centerOn: () => {},
          getWorldPoint: (_px: number, _py: number, out: Vec2) => out,
        },
      };
      internal.scale = { off: () => {} };
      internal.input = {
        mouse: { disableContextMenu: () => {} },
        activePointer: { x: 0, y: 0 },
        on: () => {},
        off: () => {},
        keyboard: {
          addCapture: (code: number) => capturedKeys.push(code),
          removeCapture: (code: number) => removedCaptures.push(code),
          addKey: (code: number) => getKey(code),
          on: (event: string, fn: (ev: unknown) => void, ctx: unknown) => {
            const list = kbListeners.get(event) ?? [];
            list.push((ev) => fn.call(ctx, ev));
            kbListeners.set(event, list);
          },
          off: () => {},
        },
      };

      const overlay = new LiveScoreboardOverlay(
        {
          onFocusLane: (lane) => {
            overlay.setOpen(false);
            (internal.peekLane as (l: LaneId) => void).call(scene, lane);
          },
          onFocusPoint: (pos) => {
            overlay.setOpen(false);
            (internal.peekPoint as (p: Vec2) => void).call(scene, pos);
          },
          onOpenChange: (open) => {
            if (open && campOpen) {
              (internal.prepCamp as { setOpen: (o: boolean) => void }).setOpen(false);
            }
            (internal.hud as { setScoreboardOpen: (o: boolean) => void }).setScoreboardOpen(open);
          },
        },
        { container: body as unknown as HTMLElement },
      );
      internal.liveScoreboard = overlay;

      // Bind real BattleScene keyboard listeners and verify TAB capture registration
      (internal.bindInputs as () => void).call(scene);
      expect(capturedKeys).toEqual([9]);

      const fireKey = (
        code: string,
        opts: { repeat?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {},
      ) => {
        let prevented = 0;
        const ev = {
          code,
          repeat: opts.repeat ?? false,
          altKey: opts.altKey ?? false,
          ctrlKey: opts.ctrlKey ?? false,
          metaKey: opts.metaKey ?? false,
          preventDefault: () => {
            prevented += 1;
          },
        };
        for (const fn of kbListeners.get('keydown') ?? []) {
          fn(ev);
        }
        return prevented;
      };

      // 1. Alt+Tab / Ctrl+Tab must NOT hijack OS/browser shortcuts or open scoreboard
      expect(fireKey('Tab', { altKey: true })).toBe(0);
      expect(fireKey('Tab', { ctrlKey: true })).toBe(0);
      expect(overlay.isOpen()).toBe(false);
      expect(summaryCalls).toBe(0);

      // 2. Pressing Tab opens scoreboard, prevents default, and syncs HUD button
      expect(fireKey('Tab')).toBe(1);
      expect(overlay.isOpen()).toBe(true);
      expect(hudOpenStates).toEqual([true]);
      expect(summaryCalls).toBe(1);

      // Held Tab (repeat: true) still calls preventDefault but does NOT flicker/close
      expect(fireKey('Tab', { repeat: true })).toBe(1);
      expect(overlay.isOpen()).toBe(true);

      // 3. Zero-pause: holding W while scoreboard is open moves player hero & steps simulation
      const startY = world
        .getReadOnlyWorldView()
        .units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!.pos.y;
      getKey(87).isDown = true; // W held down
      for (let i = 0; i < LIVE_SCOREBOARD_REFRESH_TICKS - 1; i++) {
        scene.update(0, 1000 / SIM_TICK_RATE + 0.1);
      }
      const midY = world
        .getReadOnlyWorldView()
        .units.find((u) => u.id === world.getReadOnlyWorldView().playerHeroId)!.pos.y;
      expect(midY).toBeLessThan(startY - 15);
      // Summary call stays throttled during the 11 intermediate ticks
      expect(summaryCalls).toBe(1);

      // 12th tick unlocks throttled refresh
      scene.update(0, 1000 / SIM_TICK_RATE + 0.1);
      expect(summaryCalls).toBe(2);
      getKey(87).isDown = false;

      // 4. Clicking lane card closes scoreboard and starts BattleScene camera peek
      const leftCard = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-lane-left')!;
      leftCard.dispatch('click');
      expect(overlay.isOpen()).toBe(false);
      expect(internal.lanePeekTarget).not.toBeNull();
      expect(internal.lanePeekTimer as number).toBeGreaterThan(0);

      // 5. Mutual exclusion between PrepCamp (B) and LiveScoreboard (Tab), plus Esc precedence
      fireKey('Tab');
      expect(overlay.isOpen()).toBe(true);
      expect(campOpen).toBe(false);

      fireKey('KeyB');
      expect(campOpen).toBe(true);
      expect(overlay.isOpen()).toBe(false);

      // Escape closes prepCamp first
      fireKey('Escape');
      expect(campOpen).toBe(false);

      // Tab opens scoreboard, Escape closes scoreboard
      fireKey('Tab');
      expect(overlay.isOpen()).toBe(true);
      fireKey('Escape');
      expect(overlay.isOpen()).toBe(false);

      // Opening Tab while PrepCamp is open auto-closes PrepCamp
      fireKey('KeyB');
      expect(campOpen).toBe(true);
      fireKey('Tab');
      expect(campOpen).toBe(false);
      expect(overlay.isOpen()).toBe(true);

      // 6. Match end auto-closes scoreboard and refuses reopening via Tab
      internal.latestView = {
        ...world.getReadOnlyWorldView(),
        phase: 'defeat' as const,
      };
      scene.update(0, 0);
      expect(overlay.isOpen()).toBe(false);
      fireKey('Tab');
      expect(overlay.isOpen()).toBe(false);

      // 7. Cleanup removes TAB capture and destroys scoreboard + style tag
      (internal.cleanup as () => void).call(scene);
      expect(removedCaptures).toEqual([9]);
      expect(head.findFirst((el) => el.id === 'beaconlanes-live-scoreboard-style')).toBeNull();
    });
  });

  it('renders Twin-Altar settlement title & roam tag, guards fallback copy-seed DOM cleanup, and clears copy timer on destroy', () => {
    const twinWorld = new SimWorld({
      seed: 20261219,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const baseView = twinWorld.getReadOnlyWorldView();
    const report = twinWorld.getMatchSummary();

    withFakeDom(({ body }) => {
      const fakeDoc = (globalThis as Record<string, unknown>).document as Record<string, unknown>;
      const origWindow = (globalThis as Record<string, unknown>).window;
      const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const clearedTimers: number[] = [];
      let nextTimerId = 41;
      let retrySameCalls = 0;
      try {
        (globalThis as Record<string, unknown>).window = {
          devicePixelRatio: 1,
          getComputedStyle: () => ({ position: 'relative' }),
          addEventListener: () => {},
          removeEventListener: () => {},
          setTimeout: () => nextTimerId++,
          clearTimeout: (id: number) => {
            clearedTimers.push(id);
          },
        };
        // Force fallback copy path (no navigator.clipboard)
        Object.defineProperty(globalThis, 'navigator', {
          value: {},
          configurable: true,
          writable: true,
        });

        const hud = new M0Hud(
          {
            onCastSkill: () => {},
            onStartWaveEarly: () => {},
            onRepairTower: () => {},
            onToggleMute: () => {},
            onRestart: () => {},
            onRetrySameSeed: () => {
              retrySameCalls += 1;
            },
          },
          { container: body as unknown as HTMLElement },
        );

        hud.setSettlementSummary(null, report);
        hud.update({ ...baseView, phase: 'defeat' as const }, []);

        // Twin-Altar modal heading & player hero badge stay aligned with LiveScoreboardOverlay
        const defenseHead = body.findFirst((el) => el.dataset.testid === 'modal-defense')!;
        expect(defenseHead.children[0].children[0].textContent).toBe('双翼防线守御');
        const heroTags = body
          .findAll((el) => el.classList.contains('bl-hud-hero-tag'))
          .map((el) => el.textContent);
        expect(heroTags).toContain('星坛游走');

        // 20-wave timeline strip renders all 20 pips with live hover/focus readout & clean reset
        const timelineWrap = body.findFirst((el) => el.dataset.testid === 'modal-wave-timeline')!;
        expect(timelineWrap.classList.contains('is-hidden')).toBe(false);
        const timelinePips = body.findAll((el) => el.dataset.testid === 'wave-timeline-pip');
        expect(timelinePips).toHaveLength(report.maxWaves);
        expect(timelinePips[4].classList.contains('is-boss')).toBe(true);
        const timelineGrid = body.findFirst((el) => el.dataset.testid === 'modal-wave-timeline-grid')!;
        const timelineReadout = body.findFirst((el) => el.dataset.testid === 'modal-wave-timeline-readout')!;
        timelineGrid.dispatch('mouseover', { target: timelinePips[4] });
        expect(timelineReadout.classList.contains('is-visible')).toBe(true);
        expect(timelineReadout.textContent).toContain('第 5 波');
        timelineGrid.dispatch('mouseleave');
        expect(timelineReadout.classList.contains('is-visible')).toBe(false);
        expect(timelineReadout.textContent).toBe('');

        const copyBtn = body.findFirst((el) => el.dataset.testid === 'settlement-copy-seed')!;
        const retryBtn = body.findFirst((el) => el.dataset.testid === 'settlement-retry-same-seed')!;

        // 1. Failed execCommand returns false -> must NOT show false "已复制 ✓" and must remove temporary textarea
        fakeDoc.execCommand = () => false;
        copyBtn.dispatch('click');
        expect(copyBtn.textContent).toBe('复制种子');
        expect(copyBtn.classList.contains('is-copied')).toBe(false);
        expect(body.findFirst((el) => el.tagName === 'TEXTAREA')).toBeNull();

        // 2. Successful execCommand returns true -> shows "已复制 ✓", removes textarea, and tracks timer
        fakeDoc.execCommand = () => true;
        copyBtn.dispatch('click');
        expect(copyBtn.textContent).toBe('已复制 ✓');
        expect(copyBtn.classList.contains('is-copied')).toBe(true);
        expect(body.findFirst((el) => el.tagName === 'TEXTAREA')).toBeNull();

        // 3. Leaving ended phase resets copy feedback cleanly without waiting for timer
        hud.update({ ...baseView, phase: 'prep' as const }, []);
        expect(copyBtn.textContent).toBe('复制种子');
        expect(copyBtn.classList.contains('is-copied')).toBe(false);
        expect(clearedTimers).toContain(41);

        // 4. Re-entering defeat, copying again, clicking retry-same-seed, and verifying destroy() clears active timer
        hud.update({ ...baseView, phase: 'defeat' as const }, []);
        copyBtn.dispatch('click');
        expect(copyBtn.textContent).toBe('已复制 ✓');
        retryBtn.dispatch('click');
        expect(retrySameCalls).toBe(1);

        hud.destroy();
        expect(clearedTimers).toContain(42);
      } finally {
        if (origWindow === undefined) {
          delete (globalThis as Record<string, unknown>).window;
        } else {
          (globalThis as Record<string, unknown>).window = origWindow;
        }
        if (origNavigatorDesc) {
          Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
        } else {
          delete (globalThis as Record<string, unknown>).navigator;
        }
      }
    });
  });

  it('renders live in-match 20-wave progress strip in Tab scoreboard with in-place pip reuse and hover readout', () => {
    const world = new SimWorld({
      seed: 20261221,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const prepView = world.getWorldView();
    const prepReport = world.getMatchSummary();
    const prepVm = buildLiveScoreboardViewModel(prepView, prepReport, null);

    // 1. W1 prep view-model marks W1 current (prep), never fatal, and marks W5/10/15/20 boss milestones
    expect(prepVm.waveTimeline).toHaveLength(20);
    expect(prepVm.waveTimeline[0].isCurrent).toBe(true);
    expect(prepVm.waveTimeline[0].currentPhase).toBe('prep');
    expect(prepVm.waveTimeline[0].status).toBe('clean');
    expect(prepVm.waveTimeline[0].tooltip).toContain('备战中');
    expect(prepVm.waveTimeline[4].isBossWave).toBe(true);
    expect(prepVm.waveTimeline[4].tooltip).toContain('尚未开波（首领波）');

    // 2. DOM mounts 20 pips, reuses exact same button elements across prep -> wave live update, and updates hover readout
    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      overlay.toggle(prepView, prepReport, null);

      const timelineWrap = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-timeline')!;
      expect(timelineWrap.classList.contains('is-hidden')).toBe(false);
      const pipsBefore = body.findAll((el) => el.dataset.testid === 'live-scoreboard-wave-pip');
      expect(pipsBefore).toHaveLength(20);
      expect(pipsBefore[0].classList.contains('is-current-prep')).toBe(true);

      const grid = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-timeline-grid')!;
      const readout = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-timeline-readout')!;
      grid.dispatch('mouseover', { target: pipsBefore[0] });
      expect(readout.classList.contains('is-visible')).toBe(true);
      expect(readout.textContent).toContain('备战中');

      // Advance into active Wave 1 and update while pip 1 remains hovered -> live readout refreshes in-place!
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 15; i++) {
        world.step();
      }
      const waveView = world.getReadOnlyWorldView();
      const waveReport = world.getMatchSummary();
      overlay.update(waveView, waveReport, null);

      const pipsAfter = body.findAll((el) => el.dataset.testid === 'live-scoreboard-wave-pip');
      expect(pipsAfter[0]).toBe(pipsBefore[0]);
      expect(pipsAfter[0].classList.contains('is-current-wave')).toBe(true);
      expect(readout.textContent).toContain('激战中');

      // Closing scoreboard clears hover readout cleanly
      overlay.setOpen(false);
      expect(readout.classList.contains('is-visible')).toBe(false);
      expect(readout.textContent).toBe('');

      // Twin-Altar scoreboard applies .is-roam brass highlight on '星坛游走' and renders peak-danger badge
      const twinWorld = new SimWorld({
        seed: 20261222,
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        heroIds: ['duskbell', 'ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
      });
      const twinView = twinWorld.getReadOnlyWorldView();
      const baseReport = twinWorld.getMatchSummary();
      const peakReport = {
        ...baseReport,
        waveTimeline: baseReport.waveTimeline.map((n) =>
          n.wave === 15
            ? {
                ...n,
                reached: true,
                status: 'beacon_hit' as const,
                totalBeaconDamage: 340,
                isPeakDanger: true,
                tooltip: '▲ 最险 · 第 15 波（烬骸巨像） · 烽火受损 -340',
              }
            : n,
        ),
      };
      overlay.toggle(twinView, peakReport, twinWorld.getAltarView());
      const roamTags = body.findAll(
        (el) => el.classList.contains('bl-sb-hero-tag') && el.classList.contains('is-roam'),
      );
      expect(roamTags).toHaveLength(1);
      expect(roamTags[0].textContent).toBe('星坛游走');

      const peakPill = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-timeline-peak')!;
      expect(peakPill.classList.contains('is-hidden')).toBe(false);
      expect(peakPill.textContent).toBe('▲ 最险 W15');
      const w15Pip = body.findFirst(
        (el) => el.dataset.testid === 'live-scoreboard-wave-pip' && el.dataset.wave === '15',
      )!;
      expect(w15Pip.dataset.peakDanger).toBe('true');
      expect(w15Pip.classList.contains('is-peak-danger')).toBe(true);

      // Rebuilding timeline with different wave count clears any active hover readout cleanly
      grid.dispatch('mouseover', { target: w15Pip });
      expect(readout.classList.contains('is-visible')).toBe(true);
      const m0Report = { ...peakReport, waveTimeline: peakReport.waveTimeline.slice(0, 3) };
      overlay.update({ ...twinView, maxWaves: 3 }, m0Report, twinWorld.getAltarView());
      expect(readout.classList.contains('is-visible')).toBe(false);
      expect(readout.textContent).toBe('');

      overlay.destroy();
    });
  });

  it('displays active Battlefield Doctrines and dynamic mutator x grove_hunter beast buff seconds in scoreboard & settlement modal', () => {
    const world = new SimWorld({
      seed: 20261230,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const baseView = world.getReadOnlyWorldView();
    const report = world.getMatchSummary();
    const dummyBeast = {
      ...baseView.units[0],
      id: 99881,
      kind: 'beast' as const,
      team: 'neutral' as const,
      name: '苍林夜枭',
      hp: 800,
      maxHp: 1000,
      alive: true,
      pos: { x: 250, y: 780 },
    };
    const viewWithBeast = {
      ...baseView,
      units: [...baseView.units, dummyBeast],
    };

    // 1. Dynamic beast buff seconds: none=60s, blood_moon=78s, grove_hunter=87s, blood_moon+grove_hunter=113s
    const vmBase = buildLiveScoreboardViewModel(viewWithBeast, report, null, 'none');
    expect(vmBase.activeDoctrines).toEqual([]);
    expect(vmBase.beastStatus?.detail).toContain('60s 星林夜佑');

    const vmBlood = buildLiveScoreboardViewModel(viewWithBeast, report, null, 'blood_moon');
    expect(vmBlood.beastStatus?.detail).toContain('78s 星林夜佑');

    const viewWithGrove = {
      ...viewWithBeast,
      doctrines: { active: ['grove_hunter'] as const, pendingOffer: null },
    };
    const vmGrove = buildLiveScoreboardViewModel(viewWithGrove, report, null, 'none');
    expect(vmGrove.activeDoctrines).toEqual(['grove_hunter']);
    expect(vmGrove.beastStatus?.detail).toContain('87s 星林夜佑');

    const vmBoth = buildLiveScoreboardViewModel(viewWithGrove, report, null, 'blood_moon');
    expect(vmBoth.beastStatus?.detail).toContain('113s 星林夜佑');

    // 2. Scoreboard DOM pill & mutator update + M0Hud settlement modal seed strip
    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay();
      overlay.toggle(viewWithBeast, report, null);
      const docPill = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-doctrines')!;
      expect(docPill).toBeTruthy();
      expect(docPill.classList.contains('is-hidden')).toBe(true);

      overlay.setMatchMutator('blood_moon');
      overlay.update(viewWithGrove, report, null);
      expect(docPill.classList.contains('is-hidden')).toBe(false);
      expect(docPill.textContent).toBe('✦ 军策：星林猎手');
      expect(docPill.title).toContain('星林猎手');
      const beastBtn = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-beast')!;
      expect(beastBtn.children[1]?.textContent).toContain('113s 星林夜佑');

      const viewWithTwo = {
        ...viewWithGrove,
        doctrines: { active: ['grove_hunter', 'rapid_turrets'] as const, pendingOffer: null },
      };
      overlay.update(viewWithTwo, report, null);
      expect(docPill.textContent).toBe('✦ 军策：星林猎手 · 连弩哨塔');
      expect(docPill.title).toContain('连弩哨塔');

      overlay.reset();
      expect(docPill.classList.contains('is-hidden')).toBe(true);
      expect(docPill.textContent).toBe('');
      overlay.destroy();

      // 3. M0Hud settlement modal reflects active doctrines in seed line without altering modal height
      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleMute: () => {},
          onRestart: () => {},
        },
        { container: body as unknown as HTMLElement },
      );
      hud.setMatchDifficulty('normal');
      hud.setMatchMutator('blood_moon');
      hud.update({ ...viewWithTwo, phase: 'victory' as const }, []);
      const seedEl = body.findFirst((el) => el.classList.contains('bl-hud-modal-seed'))!;
      expect(seedEl.textContent).toContain('血月锋芒');
      expect(seedEl.textContent).toContain('军策·星林猎手/连弩哨塔');
      expect(seedEl.textContent).toContain(`#${baseView.seed}`);
      const getAccent = (hud as unknown as { getHeroAccentHex(id: string): string }).getHeroAccentHex;
      for (const hero of HERO_LIST) {
        const expectedHex = hero.signatureColor.toLowerCase();
        expect(getAccent(hero.id)).toBe(expectedHex);
        expect(getFallbackHeroAccentHex(hero.id)).toBe(expectedHex);
        expect(getCareerHeroMeta(hero.id)).toEqual({
          name: hero.name,
          accentHex: expectedHex,
        });
      }
      // Explicitly verify Nightswallow (ice-cyan, never enemy violet) & Tidebreaker (blaze-amber) + prototype fallback
      expect(getAccent('nightswallow')).toBe('#38bdf8');
      expect(getAccent('tidebreaker')).toBe('#e67e22');
      expect(getAccent('unknown_hero')).toBe('#8bb4ff');
      expect(getFallbackHeroAccentHex('toString')).toBe('#8bb4ff');
      expect(getCareerHeroMeta('constructor')).toEqual({ name: 'constructor', accentHex: '#8bb4ff' });
      hud.destroy();
    });
  });

  it('keeps zero backdrop-filter across all live gameplay HUD and modal overlay stylesheets', () => {
    withFakeDom(({ head, body }) => {
      const sb = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleMute: () => {},
          onRestart: () => {},
        },
        { container: body as unknown as HTMLElement },
      );
      const pause = new PauseOverlay(
        {
          onResume: () => {},
          onRestart: () => {},
          onToggleMute: () => {},
        },
        { container: body as unknown as HTMLElement },
      );
      const archive = new CareerArchiveOverlay(
        { onLoadRunSeed: () => {}, onClose: () => {} },
        { container: body as unknown as HTMLElement },
      );
      try {
        expect(head.children.length).toBeGreaterThanOrEqual(4);
        for (const styleEl of head.children) {
          expect(styleEl.textContent).not.toContain('backdrop-filter');
        }
      } finally {
        archive.destroy();
        pause.destroy();
        hud.destroy();
        sb.destroy();
      }
    });
  });

  it('classifies and renders allied tactical sanctuaries and Wayweaver rally flags on the minimap canvas', () => {
    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 180,
        radius: 240,
        label: '天枢驰援阵',
      }),
    ).toMatchObject({ kind: 'wayweaver_sanctuary', ringHex: '#bef264', isUltimate: true });

    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 60,
        radius: 190,
        label: '巡路策旗',
      }),
    ).toMatchObject({ kind: 'wayweaver_flag', ringHex: '#a3e635', isUltimate: false });

    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 120,
        radius: 220,
        label: '镇垣结界',
      }),
    ).toMatchObject({ kind: 'duskbell_sanctuary', ringHex: '#2dd4bf', isUltimate: true });

    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 120,
        radius: 240,
        label: '不灭长明',
      }),
    ).toMatchObject({ kind: 'lanternkeeper_sanctuary', ringHex: '#ffd966', isUltimate: true });

    // Reject enemy, expired, tiny/NaN, transient, missing-label, and prototype keys
    expect(
      classifyMinimapTacticalZone({
        team: 'enemy',
        remainingTicks: 180,
        radius: 240,
        label: '天枢驰援阵',
      }),
    ).toBeNull();
    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 0,
        radius: 240,
        label: '天枢驰援阵',
      }),
    ).toBeNull();
    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 60,
        radius: 40,
        label: '巡路策旗',
      }),
    ).toBeNull();
    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 60,
        radius: Number.NaN,
        label: '巡路策旗',
      }),
    ).toBeNull();
    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 30,
        radius: 200,
        label: '织星梭',
      }),
    ).toBeNull();
    expect(
      classifyMinimapTacticalZone({
        team: 'ally',
        remainingTicks: 30,
        radius: 200,
        label: 'toString',
      }),
    ).toBeNull();

    // Live minimap canvas stroke/fill verification with all 4 allied tactical sanctuaries/flags active
    withFakeDom(({ body }) => {
      const world = new SimWorld({
        seed: 20261241,
        mode: 'standard_three_lane',
        heroIds: ['wayweaver', 'ironwall', 'windplume'],
      });
      const baseView = world.getReadOnlyWorldView();
      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleMute: () => {},
          onRestart: () => {},
        },
        { container: body as unknown as HTMLElement },
      );

      const strokes: string[] = [];
      const fills: string[] = [];
      let strokeStyle = '';
      let fillStyle = '';
      const mockCtx = {
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = v;
        },
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = v;
        },
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        save: () => {},
        restore: () => {},
        setTransform: () => {},
        clearRect: () => {},
        fillRect: () => {
          fills.push(fillStyle);
        },
        strokeRect: () => {
          strokes.push(strokeStyle);
        },
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        fill: () => {
          fills.push(fillStyle);
        },
        stroke: () => {
          strokes.push(strokeStyle);
        },
        setLineDash: () => {},
      };
      (hud as unknown as { minimapCtx: unknown }).minimapCtx = mockCtx;

      const gWin = globalThis as unknown as { window?: unknown };
      const hadWin = 'window' in gWin;
      const prevWin = gWin.window;
      gWin.window = {
        setTimeout: () => 1,
        clearTimeout: () => {},
        devicePixelRatio: 1,
      };
      try {
        // Baseline without zones or upgraded towers must NOT draw tactical zone or Lv.2/Lv.3 tower ring colors
        hud.update({ ...baseView, zones: [] }, []);
        expect(strokes).not.toContain('#bef264');
        expect(strokes).not.toContain('#a3e635');
        expect(strokes).not.toContain('#2dd4bf');
        expect(strokes).not.toContain('#ffd966');
        expect(strokes).not.toContain('#ffe494');
        expect(strokes).not.toContain('#fff3c4');
        expect(fills).not.toContain('#fffbe6');

        // With Wayweaver R + W + Duskbell R + Lanternkeeper R active (advance 2 frames across 30Hz minimap cadence)
        strokes.length = 0;
        fills.length = 0;
        const viewWithTacticalZones = {
          ...baseView,
          tick: baseView.tick + 2,
          zones: [
            {
              id: 901,
              team: 'ally' as const,
              sourceId: 1,
              pos: { x: 260, y: 740 },
              radius: 240,
              remainingTicks: 180,
              totalTicks: 240,
              color: 0xa3e635,
              isDangerToPlayer: false,
              label: '天枢驰援阵',
            },
            {
              id: 902,
              team: 'ally' as const,
              sourceId: 1,
              pos: { x: 600, y: 900 },
              radius: 190,
              remainingTicks: 45,
              totalTicks: 60,
              color: 0xa3e635,
              isDangerToPlayer: false,
              label: '巡路策旗',
            },
            {
              id: 903,
              team: 'ally' as const,
              sourceId: 2,
              pos: { x: 940, y: 780 },
              radius: 220,
              remainingTicks: 150,
              totalTicks: 240,
              color: 0x2dd4bf,
              isDangerToPlayer: false,
              label: '镇垣结界',
            },
            {
              id: 904,
              team: 'ally' as const,
              sourceId: 3,
              pos: { x: 600, y: 1120 },
              radius: 240,
              remainingTicks: 90,
              totalTicks: 150,
              color: 0xffd966,
              isDangerToPlayer: false,
              label: '不灭长明',
            },
            {
              id: 905,
              team: 'ally' as const,
              sourceId: 1,
              pos: { x: 600, y: 700 },
              radius: 220,
              remainingTicks: 12,
              totalTicks: 12,
              color: 0xa3e635,
              isDangerToPlayer: false,
              label: '织星梭',
            },
          ],
        };
        hud.update({ ...viewWithTacticalZones, tick: baseView.tick + 1 }, []);
        hud.update(viewWithTacticalZones, []);

        expect(strokes).toContain('#bef264');
        expect(strokes).toContain('#fde047');
        expect(strokes).toContain('#a3e635');
        expect(fills).toContain('#d9f99d');
        expect(strokes).toContain('#2dd4bf');
        expect(strokes).toContain('#99f6e4');
        expect(strokes).toContain('#ffd966');
        expect(fills).toContain('#fff3c4');

        // Top-right 3-lane tower grid reflects Lv.2 / Lv.3 superscript badges, fortified classes, and cleans up on ruin
        const midOuterTower = baseView.units.find(
          (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
        )!;
        const leftWallTower = baseView.units.find(
          (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'wall',
        )!;
        const findTowerCell = (titleSubstr: string) =>
          body.findFirst(
            (el) => el.classList.contains('bl-hud-tower-cell') && el.title.includes(titleSubstr),
          );

        strokes.length = 0;
        fills.length = 0;
        hud.update(
          {
            ...baseView,
            tick: baseView.tick + 4,
            units: baseView.units.map((u) => {
              if (u.id === midOuterTower.id) {
                return { ...u, towerLevel: 2, hp: Math.round(u.maxHp * 0.8) };
              }
              if (u.id === leftWallTower.id) {
                return { ...u, towerLevel: 3, hp: u.maxHp };
              }
              return u;
            }),
          },
          [],
        );

        // Advance one extra frame across 30Hz minimap cadence so drawMinimap captures Lv.2/Lv.3 tower halos
        hud.update(
          {
            ...baseView,
            tick: baseView.tick + 5,
            units: baseView.units.map((u) => {
              if (u.id === midOuterTower.id) {
                return { ...u, towerLevel: 2, hp: Math.round(u.maxHp * 0.8) };
              }
              if (u.id === leftWallTower.id) {
                return { ...u, towerLevel: 3, hp: u.maxHp };
              }
              return u;
            }),
          },
          [],
        );
        expect(strokes).toContain('#ffe494');
        expect(strokes).toContain('#fff3c4');
        expect(fills).toContain('#fffbe6');

        const midCell = findTowerCell('中路前哨塔')!;
        expect(midCell).not.toBeNull();
        expect(midCell.classList.contains('is-lv2')).toBe(true);
        expect(midCell.classList.contains('is-lv3')).toBe(false);
        expect(midCell.children[1]?.textContent).toBe('前² 80%');
        expect(midCell.title).toContain('Lv.2');

        const leftWallCell = findTowerCell('左翼城墙塔')!;
        expect(leftWallCell).not.toBeNull();
        expect(leftWallCell.classList.contains('is-lv3')).toBe(true);
        expect(leftWallCell.classList.contains('is-lv2')).toBe(false);
        expect(leftWallCell.children[1]?.textContent).toBe('墙³');
        expect(leftWallCell.title).toContain('Lv.3');

        // When upgraded tower is destroyed, rank classes are cleared cleanly
        hud.update(
          {
            ...baseView,
            tick: baseView.tick + 6,
            units: baseView.units.map((u) =>
              u.id === leftWallTower.id ? { ...u, towerLevel: 3, alive: false, hp: 0 } : u,
            ),
          },
          [],
        );
        expect(leftWallCell.classList.contains('is-lv3')).toBe(false);
        expect(leftWallCell.classList.contains('is-ruined')).toBe(true);

        // Beacon under-attack urgent crimson ring on minimap & live flash on Beacon bar
        const beaconBlock = body.findFirst((el) => el.classList.contains('bl-hud-beacon-block'))!;
        expect(beaconBlock).not.toBeNull();
        expect(beaconBlock.classList.contains('is-under-attack')).toBe(false);

        const waveTick = baseView.tick + 10;
        const beaconWaveView = { ...baseView, phase: 'wave' as const, tick: waveTick };
        strokes.length = 0;
        hud.update(beaconWaveView, [
          {
            type: 'damage',
            tick: waveTick,
            sourceId: 999,
            targetId: baseView.beaconId,
            amount: 55,
            blocked: 0,
            damageType: 'physical',
            pos: { x: 600, y: 1500 },
          },
        ]);
        // Advance 1 tick across 30Hz minimap throttle so drawMinimap renders the crimson Beacon ring
        hud.update({ ...beaconWaveView, tick: waveTick + 1 }, []);
        expect(beaconBlock.classList.contains('is-under-attack')).toBe(true);
        expect(strokes).toContain('#ff3b5c');

        // After >180 ticks without further hits, both HUD flash and minimap crimson ring expire cleanly
        strokes.length = 0;
        hud.update({ ...beaconWaveView, tick: waveTick + 200 }, []);
        hud.update({ ...beaconWaveView, tick: waveTick + 201 }, []);
        expect(beaconBlock.classList.contains('is-under-attack')).toBe(false);
        expect(strokes).not.toContain('#ff3b5c');

        // reset() clears active under-attack state immediately with zero cross-match leak
        hud.update({ ...beaconWaveView, tick: waveTick + 202 }, [
          {
            type: 'damage',
            tick: waveTick + 202,
            sourceId: 999,
            targetId: baseView.beaconId,
            amount: 40,
            blocked: 0,
            damageType: 'physical',
            pos: { x: 600, y: 1500 },
          },
        ]);
        expect(beaconBlock.classList.contains('is-under-attack')).toBe(true);
        hud.reset();
        expect(beaconBlock.classList.contains('is-under-attack')).toBe(false);
      } finally {
        hud.destroy();
        if (hadWin) {
          gWin.window = prevWin;
        } else {
          delete gWin.window;
        }
      }
    });
  });

  it('surfaces offscreen Milestone Boss edge/pill/minimap alerts and Map-2 Astral Altar & Beacon top-edge alerts', () => {
      withFakeDom(({ body }) => {
        const world = new SimWorld({
          seed: 707,
          mode: 'standard_three_lane',
          mapId: 'twin_altar',
          heroIds: ['windplume', 'ironwall', 'starspark'],
        });
        const baseView = world.getWorldView();
        const baseAltar = world.getAltarView()!;
        const focusedPoints: Array<{ x: number; y: number }> = [];
        const strokes: string[] = [];
        const fills: string[] = [];
        let strokeStyle = '';
        let fillStyle = '';
        const mockCtx = {
          get strokeStyle() {
            return strokeStyle;
          },
          set strokeStyle(v: string) {
            strokeStyle = v;
          },
          get fillStyle() {
            return fillStyle;
          },
          set fillStyle(v: string) {
            fillStyle = v;
          },
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          setTransform: () => {},
          save: () => {},
          restore: () => {},
          clearRect: () => {},
          fillRect: () => {},
          strokeRect: () => {},
          beginPath: () => {},
          closePath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          arc: () => {},
          fill: () => {
            fills.push(fillStyle);
          },
          stroke: () => {
            strokes.push(strokeStyle);
          },
          setLineDash: () => {},
        };
        const gWin = globalThis as unknown as { window?: unknown };
        const hadWin = 'window' in gWin;
        const prevWin = gWin.window;
        gWin.window = {
          setTimeout: () => 0,
          clearTimeout: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          devicePixelRatio: 1,
        };

        const hud = new M0Hud(
          {
            onCastSkill: () => {},
            onStartWaveEarly: () => {},
            onRepairTower: () => {},
            onRebuildTower: () => {},
            onToggleMute: () => {},
            onRestart: () => {},
            onFocusPoint: (pos) => focusedPoints.push({ x: pos.x, y: pos.y }),
          },
          { container: body as unknown as HTMLElement },
        );
        (hud as unknown as { minimapCtx: unknown }).minimapCtx = mockCtx;

        try {
          const altarPos = { x: baseAltar.pos.x, y: baseAltar.pos.y };
          const beacon = baseView.units.find((u) => u.id === baseView.beaconId)!;
          const leftViewport = { x: 0, y: 0, width: 420, height: 600 };

          // 1. Offscreen Milestone Boss on Right lane triggers right edge alert, lane pill, and Boss minimap diamond crown
          const rightBoss = {
            ...baseView.units[0],
            id: 99101,
            kind: 'boss' as const,
            team: 'enemy' as const,
            name: '铁颚裂城兽',
            lane: 'right' as const,
            pos: { x: 1020, y: 260 },
            vel: { x: 0, y: 0 },
            facing: Math.PI / 2,
            radius: 34,
            hp: 4000,
            maxHp: 4000,
            alive: true,
            level: 5,
            statuses: [],
          };
          hud.setAltarView({
            ...baseAltar,
            active: true,
            owner: 'enemy',
            control: -100,
            contested: false,
            buffRemainingTicks: 600,
            enemiesInside: 2,
            enemyCaptures: 1,
          });

          const waveView = {
            ...baseView,
            phase: 'wave' as const,
            tick: baseView.tick + 10,
            units: [...baseView.units, rightBoss],
          };
          strokes.length = 0;
          fills.length = 0;
          hud.update(waveView, [], leftViewport);
          hud.update({ ...waveView, tick: waveView.tick + 1 }, [], leftViewport);

          const rightEdge = body.findFirst(
            (el) => el.classList.contains('bl-hud-edge-alert') && el.classList.contains('is-right'),
          )!;
          expect(rightEdge.classList.contains('is-visible')).toBe(true);
          expect(rightEdge.classList.contains('is-critical')).toBe(true);
          expect(rightEdge.children[0]?.textContent).toBe('► 右翼首领！');
          expect(rightEdge.children[1]?.textContent).toBe('★ 铁颚裂城兽压境!');
          expect(fills).toContain('#ff4f86');
          expect(strokes).toContain('#ffd1e0');
          expect(fills).toContain('#fff5f8');

          const rightPill = body.findFirst(
            (el) => el.classList.contains('bl-hud-lane-pill') && el.textContent.includes('右翼'),
          )!;
          expect(rightPill.textContent).toBe('右翼 ★首领!');

          // 2. Map-2 offscreen enemy-held Astral Altar surge triggers top-edge alert & pans to Altar on click
          const topEdge = body.findFirst(
            (el) => el.classList.contains('bl-hud-edge-alert') && el.classList.contains('is-top'),
          )!;
          expect(topEdge.classList.contains('is-visible')).toBe(true);
          expect(topEdge.classList.contains('is-critical')).toBe(true);
          expect(topEdge.children[0]?.textContent).toBe('▲ 星坛失守！');
          expect(topEdge.children[1]?.textContent).toBe('夜潮蚀坛·敌军狂涌!');
          topEdge.dispatch('click');
          expect(focusedPoints[focusedPoints.length - 1]).toEqual(altarPos);

          // 2b. Neutral Altar with enemies pushing past -35% control triggers critical capture alert
          hud.setAltarView({
            ...baseAltar,
            active: true,
            owner: 'neutral',
            control: -45,
            contested: false,
            buffRemainingTicks: 0,
            enemiesInside: 2,
            allyHeroesInside: 0,
          });
          hud.update({ ...waveView, tick: waveView.tick + 2 }, [], leftViewport);
          expect(topEdge.classList.contains('is-visible')).toBe(true);
          expect(topEdge.classList.contains('is-critical')).toBe(true);
          expect(topEdge.children[0]?.textContent).toBe('▲ 星坛遭夺！');

          // 2c. Contested Altar prioritizes non-critical contested alert even when control <= -35
          hud.setAltarView({
            ...baseAltar,
            active: true,
            owner: 'neutral',
            control: -45,
            contested: true,
            buffRemainingTicks: 0,
            enemiesInside: 2,
            allyHeroesInside: 1,
          });
          hud.update({ ...waveView, tick: waveView.tick + 3 }, [], leftViewport);
          expect(topEdge.classList.contains('is-visible')).toBe(true);
          expect(topEdge.classList.contains('is-critical')).toBe(false);
          expect(topEdge.children[0]?.textContent).toBe('▲ 星坛争夺');

          // 2d. Once raiders are cleared (enemiesInside === 0, neutral), residual negative control does NOT leave false red alarm
          hud.setAltarView({
            ...baseAltar,
            active: true,
            owner: 'neutral',
            control: -45,
            contested: false,
            buffRemainingTicks: 0,
            enemiesInside: 0,
            allyHeroesInside: 0,
          });
          hud.update({ ...waveView, tick: waveView.tick + 4 }, [], leftViewport);
          expect(topEdge.classList.contains('is-visible')).toBe(false);

          // 3. Map-2 offscreen Beacon under attack escalates top-edge alert & pans to Beacon on click
          hud.update(
            { ...waveView, tick: waveView.tick + 5 },
            [
              {
                type: 'damage',
                tick: waveView.tick + 5,
                sourceId: 999,
                targetId: beacon.id,
                amount: 45,
                blocked: 0,
                damageType: 'physical',
                pos: beacon.pos,
              },
            ],
            leftViewport,
          );
          expect(topEdge.classList.contains('is-visible')).toBe(true);
          expect(topEdge.children[0]?.textContent).toBe('▲ 烽火台受袭！');
          topEdge.dispatch('click');
          expect(focusedPoints[focusedPoints.length - 1]).toEqual({ x: beacon.pos.x, y: beacon.pos.y });

          // 4. Transitioning to prep clears Beacon & Altar combat edge alerts immediately (even within 3s of hit)
          hud.setAltarView({
            ...baseAltar,
            active: true,
            owner: 'enemy',
            control: -100,
            contested: false,
            buffRemainingTicks: 600,
          });
          hud.update(
            { ...baseView, phase: 'prep', tick: waveView.tick + 6 },
            [],
            leftViewport,
          );
          expect(topEdge.classList.contains('is-visible')).toBe(false);

          // 5. Settlement modal displays Lv.2/Lv.3 superscript tower ranks, gilded classes, combined tooltip, and fortified count
          const baseSummary = world.getMatchSummary();
          const fortifiedSummary = {
            ...baseSummary,
            fortifiedTowersAlive: 2,
            lanes: baseSummary.lanes.map((laneData, idx) =>
              idx === 0
                ? {
                    ...laneData,
                    tiers: laneData.tiers.map((ti) =>
                      ti.tier === 'outer'
                        ? { ...ti, alive: true, hpPct: 92, towerLevel: 2 }
                        : ti.tier === 'wall'
                          ? { ...ti, alive: true, hpPct: 100, towerLevel: 3, rebuiltCount: 1 }
                          : ti,
                    ),
                  }
                : laneData,
            ),
          };
          hud.setSettlementSummary(null, fortifiedSummary);
          hud.update({ ...baseView, phase: 'victory', tick: waveView.tick + 10 }, []);

          const lv2Tile = body.findFirst(
            (el) => el.classList.contains('bl-hud-lane-tier') && el.classList.contains('is-lv2'),
          )!;
          expect(lv2Tile).not.toBeNull();
          expect(lv2Tile.children[0]?.children[0]?.textContent).toBe('前哨²');
          expect(lv2Tile.title).toBe('Lv.2 加固防塔');

          const lv3Tile = body.findFirst(
            (el) => el.classList.contains('bl-hud-lane-tier') && el.classList.contains('is-lv3'),
          )!;
          expect(lv3Tile).not.toBeNull();
          expect(lv3Tile.children[0]?.children[0]?.textContent).toBe('城墙³');
          expect(lv3Tile.title).toBe('Lv.3 加固防塔 · 曾重建 1 次');

          const modalMeta = body.findFirst((el) => el.classList.contains('bl-hud-modal-meta'))!;
          expect(modalMeta.textContent).toContain('加固 2座');

          // 6. Long-range ultimate (>= 550) projects tactical dashed reach & AoE impact ring on minimap,
          //    short-range skills (< 550) are ignored, and reset() clears preview cleanly
          hud.reset();
          strokes.length = 0;
          fills.length = 0;
          hud.setMinimapSkillRangePreview({
            range: 400,
            colorHex: '#123456',
            aoeRadius: 120,
            targetPos: { x: 400, y: 600 },
          });
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 20 }, []);
          expect(strokes).not.toContain('#123456');

          strokes.length = 0;
          fills.length = 0;
          hud.setMinimapSkillRangePreview({
            range: 920,
            colorHex: '#a3e635',
            aoeRadius: 240,
            targetPos: { x: 260, y: 740 },
          });
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 21 }, []);
          expect(strokes).toContain('#a3e635');
          expect(fills).toContain('#a3e635');

          // Clearing preview stops rendering immediately on next frame
          strokes.length = 0;
          fills.length = 0;
          hud.setMinimapSkillRangePreview(null);
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 22 }, []);
          expect(strokes).not.toContain('#a3e635');

          // Calling reset() while preview is active clears it cleanly with zero cross-match leak
          hud.setMinimapSkillRangePreview({
            range: 860,
            colorHex: '#59d6d0',
            aoeRadius: 0,
            targetPos: { x: 600, y: 200 },
          });
          hud.reset();
          strokes.length = 0;
          fills.length = 0;
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 23 }, []);
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 24 }, []);
          expect(strokes).not.toContain('#59d6d0');

          // 7. Companion hero minimap readability: low-HP amber caution halo (<=35%) & fallen hollow cross (#9aa8cc)
          const companionHero = baseView.units.find(
            (u) => u.kind === 'hero' && u.id !== baseView.playerHeroId,
          )!;
          strokes.length = 0;
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 25 }, []);
          hud.update({ ...baseView, phase: 'wave', tick: waveView.tick + 26 }, []);
          expect(strokes).not.toContain('#ffb84d');
          expect(strokes).not.toContain('#9aa8cc');

          strokes.length = 0;
          const lowHpView = {
            ...baseView,
            phase: 'wave' as const,
            tick: waveView.tick + 27,
            units: baseView.units.map((u) =>
              u.id === companionHero.id ? { ...u, hp: Math.floor(u.maxHp * 0.25) } : u,
            ),
          };
          hud.update(lowHpView, []);
          hud.update({ ...lowHpView, tick: waveView.tick + 28 }, []);
          expect(strokes).toContain('#ffb84d');

          strokes.length = 0;
          const fallenView = {
            ...baseView,
            phase: 'wave' as const,
            tick: waveView.tick + 29,
            units: baseView.units.map((u) =>
              u.id === companionHero.id ? { ...u, alive: false, hp: 0, respawnTicks: 300 } : u,
            ),
          };
          hud.update(fallenView, []);
          hud.update({ ...fallenView, tick: waveView.tick + 30 }, []);
          expect(strokes).toContain('#9aa8cc');
          expect(strokes).not.toContain('#ffb84d');

          // 8. Tactical HUD banners announce Milestone Boss kill and wing companion death with priority hygiene
          const bannerEl = body.findFirst((el) => el.classList.contains('bl-hud-banner'))!;
          expect(bannerEl).not.toBeNull();

          hud.update({ ...fallenView, tick: waveView.tick + 31 }, [
            {
              type: 'kill',
              tick: waveView.tick + 31,
              killerId: 9001,
              victimId: companionHero.id,
              victimKind: 'hero',
              isLastHitByPlayer: false,
              goldAwarded: 0,
              xpAwarded: 0,
              pos: companionHero.pos,
            },
          ]);
          expect(bannerEl.classList.contains('is-visible')).toBe(true);
          expect(bannerEl.classList.contains('is-danger')).toBe(true);
          expect(bannerEl.children[0]?.textContent).toBe(`${companionHero.name} 阵亡！`);
          expect(bannerEl.children[1]?.textContent).toContain('重聚 5s');

          hud.update({ ...waveView, wave: 5, tick: waveView.tick + 32 }, [
            {
              type: 'kill',
              tick: waveView.tick + 32,
              killerId: baseView.playerHeroId,
              victimId: rightBoss.id,
              victimKind: 'boss',
              isLastHitByPlayer: true,
              goldAwarded: 220,
              xpAwarded: 160,
              pos: rightBoss.pos,
            },
            {
              type: 'phase_change',
              tick: waveView.tick + 32,
              phase: 'prep',
              wave: 6,
            },
          ]);
          expect(bannerEl.classList.contains('is-visible')).toBe(true);
          expect(bannerEl.classList.contains('is-danger')).toBe(false);
          expect(bannerEl.children[0]?.textContent).toBe('★ 里程碑首领已斩杀！');
          expect(bannerEl.children[1]?.textContent).toContain('第 5 波首领伏诛');
          expect(bannerEl.children[1]?.textContent).toContain('第 6 波备战整备');

          // 9. Live equipped item-passive telemetry strip renders all 5 Block-F passives and hides cleanly on reset/null
          const passivesBar = body.findFirst(
            (el) => el.dataset.testid === 'hud-item-passives',
          )!;
          expect(passivesBar).not.toBeNull();
          expect(passivesBar.classList.contains('is-visible')).toBe(false);

          hud.setItemPassivesSnapshot({
            hasLifelineBastion: true,
            lifelineReady: false,
            lifelineCooldownRemainingSeconds: 18.2,
            hasUnyieldingMend: true,
            unyieldingReady: true,
            unyieldingCooldownRemainingSeconds: 0,
            hasSpellbladeVerse: true,
            spellbladeReady: true,
            spellbladeCooldownRemainingSeconds: 0,
            hasTripleVolley: true,
            tripleVolleyHits: 2,
            tripleVolleyInterval: 3,
            hasAmbushEdge: true,
            ambushReady: false,
            ambushCooldownRemainingSeconds: 4.1,
          });
          expect(passivesBar.classList.contains('is-visible')).toBe(true);
          expect(passivesBar.children[0]?.textContent).toBe('镇岳 19s');
          expect(passivesBar.children[0]?.classList.contains('is-cd')).toBe(true);
          expect(passivesBar.children[1]?.textContent).toBe('不屈 就绪');
          expect(passivesBar.children[1]?.classList.contains('is-ready')).toBe(true);
          expect(passivesBar.children[2]?.textContent).toBe('✦连章 强化');
          expect(passivesBar.children[2]?.classList.contains('is-armed')).toBe(true);
          expect(passivesBar.children[3]?.textContent).toBe('✦连矢 下击');
          expect(passivesBar.children[3]?.classList.contains('is-armed')).toBe(true);
          expect(passivesBar.children[4]?.textContent).toBe('绝影 5s');
          expect(passivesBar.children[4]?.classList.contains('is-cd')).toBe(true);

          hud.reset();
          expect(passivesBar.classList.contains('is-visible')).toBe(false);
          expect(passivesBar.children[0]?.classList.contains('is-hidden')).toBe(true);
        } finally {
          hud.destroy();
          if (hadWin) {
            gWin.window = prevWin;
          } else {
            delete gWin.window;
          }
        }
      });
    });

  it('highlights Lv.2/Lv.3 fortified towers and fortified count in LiveScoreboardOverlay and clears rank classes on ruin', () => {
    withFakeDom(({ body }) => {
      const world = new SimWorld({
        seed: 20261266,
        mode: 'standard_three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
      });
      const baseView = world.getReadOnlyWorldView();
      const leftOuter = baseView.units.find(
        (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
      )!;
      const midOuter = baseView.units.find(
        (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
      )!;

      // Upgrade Left Outer -> Lv.2 (120g) and Mid Outer -> Lv.3 (120g + 240g)
      world.enqueueCommand({ type: 'upgrade_tower', towerId: leftOuter.id });
      world.enqueueCommand({ type: 'upgrade_tower', towerId: midOuter.id });
      world.enqueueCommand({ type: 'upgrade_tower', towerId: midOuter.id });
      world.step();

      const view = world.getReadOnlyWorldView();
      const report = world.getMatchSummary();
      const vm = buildLiveScoreboardViewModel(view, report, null);
      expect(vm.header.fortifiedTowersAlive).toBe(2);

      const overlay = new LiveScoreboardOverlay(
        { onFocusLane: () => {} },
        { container: body as unknown as HTMLElement },
      );
      try {
        overlay.setOpen(true);
        overlay.update(view, report, null);
        const lv2Tier = body.findFirst(
          (el) => el.classList.contains('bl-sb-tier') && el.classList.contains('is-lv2'),
        )!;
        expect(lv2Tier).not.toBeNull();
        expect(lv2Tier.children[0]?.children[0]?.textContent).toBe('前哨L2');

        const lv3Tier = body.findFirst(
          (el) => el.classList.contains('bl-sb-tier') && el.classList.contains('is-lv3'),
        )!;
        expect(lv3Tier).not.toBeNull();
        expect(lv3Tier.children[0]?.children[0]?.textContent).toBe('前哨L3');

        const kpiWithFortified = body.findFirst(
          (el) => el.classList.contains('bl-sb-kpi') && el.textContent.includes('加固 2座'),
        );
        expect(kpiWithFortified).not.toBeNull();

        // When Mid Outer Lv.3 is destroyed, .is-lv3 is cleared and fortified count drops to 1
        const ruinedView = {
          ...view,
          tick: view.tick + 10,
          units: view.units.map((u) =>
            u.id === midOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
          ),
        };
        overlay.update(ruinedView, report, null);
        expect(
          body.findFirst(
            (el) => el.classList.contains('bl-sb-tier') && el.classList.contains('is-lv3'),
          ),
        ).toBeNull();
        expect(
          body.findFirst(
            (el) => el.classList.contains('bl-sb-kpi') && el.textContent.includes('加固 1座'),
          ),
        ).not.toBeNull();

        // Prep-phase gold spend/sell (even on frozen/same tick) and wave-phase gold spend (e.g. H repair) bypass 12-tick throttle immediately
        const prepSnapshot = { ...view, phase: 'prep' as const, economy: { ...view.economy, gold: 260 } };
        overlay.update(prepSnapshot, report, null);
        expect(overlay.needsRefresh(prepSnapshot)).toBe(false);
        expect(
          overlay.needsRefresh({
            ...prepSnapshot,
            economy: { ...prepSnapshot.economy, gold: 140 },
          }),
        ).toBe(true);
        expect(
          overlay.needsRefresh({
            ...prepSnapshot,
            economy: { ...prepSnapshot.economy, gold: 360 },
          }),
        ).toBe(true);
        // Passive gold income during wave still respects the 12-tick throttle
        const waveSnapshot = { ...prepSnapshot, phase: 'wave' as const };
        overlay.update(waveSnapshot, report, null);
        expect(
          overlay.needsRefresh({
            ...waveSnapshot,
            tick: waveSnapshot.tick + 1,
            economy: { ...waveSnapshot.economy, gold: 275 },
          }),
        ).toBe(false);
        // Explicit gold spend during wave (e.g. H quick-repair) refreshes immediately
        expect(
          overlay.needsRefresh({
            ...waveSnapshot,
            tick: waveSnapshot.tick + 1,
            economy: { ...waveSnapshot.economy, gold: 200 },
          }),
        ).toBe(true);
      } finally {
        overlay.destroy();
      }
    });
  });

  it('draws and expires M0Hud pingMinimapPoint crosshairs immediately and enforces [-100,+100] scale on Map-2 altar lane pill', () => {
    withFakeDom(({ body }) => {
      const twinWorld = new SimWorld({
        seed: 20261251,
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        heroIds: ['windplume', 'ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
      });
      const baseView = twinWorld.getReadOnlyWorldView();
      const baseAltar = twinWorld.getAltarView()!;

      const gWin = globalThis as unknown as { window?: unknown };
      const hadWin = 'window' in gWin;
      const prevWin = gWin.window;
      gWin.window = {
        setTimeout: () => 1,
        clearTimeout: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        devicePixelRatio: 1,
      };

      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleMute: () => {},
          onRestart: () => {},
        },
        { container: body as unknown as HTMLElement },
      );

      const strokes: string[] = [];
      let strokeStyle = '';
      let fillStyle = '';
      const mockCtx = {
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = v;
        },
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = v;
        },
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        save: () => {},
        restore: () => {},
        setTransform: () => {},
        clearRect: () => {},
        fillRect: () => {},
        strokeRect: () => {
          strokes.push(strokeStyle);
        },
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        fill: () => {},
        stroke: () => {
          strokes.push(strokeStyle);
        },
        setLineDash: () => {},
      };
      (hud as unknown as { minimapCtx: unknown }).minimapCtx = mockCtx;

      try {
        // 1. Baseline has no reconnaissance crosshair ping (minimapFrameSkip 0 -> drawn -> 1)
        hud.update({ ...baseView, tick: 10 }, []);
        expect(strokes.length).toBeGreaterThan(0);
        expect(strokes.some((s) => s.startsWith('rgba(255, 227, 153,'))).toBe(false);

        // NaN coordinates are ignored even across an actual drawn minimap frame (skip 1 skipped -> 2 drawn -> 3)
        hud.pingMinimapPoint({ x: Number.NaN, y: 820 }, 11);
        strokes.length = 0;
        hud.update({ ...baseView, tick: 11 }, []);
        hud.update({ ...baseView, tick: 12 }, []);
        expect(strokes.length).toBeGreaterThan(0);
        expect(strokes.some((s) => s.startsWith('rgba(255, 227, 153,'))).toBe(false);

        // minimapFrameSkip is now odd (3, which would skip under 30Hz cadence);
        // valid pingMinimapPoint resets frameSkip to 0 so the very next single update draws immediately
        hud.pingMinimapPoint({ x: 600, y: 820 }, 13);
        strokes.length = 0;
        hud.update({ ...baseView, tick: 13 }, []);
        expect(strokes.some((s) => s.startsWith('rgba(255, 227, 153,'))).toBe(true);

        // After MINIMAP_PING_TICKS (72), ping expires and clears cleanly
        strokes.length = 0;
        hud.update({ ...baseView, tick: 100 }, []);
        hud.update({ ...baseView, tick: 101 }, []);
        expect(strokes.some((s) => s.startsWith('rgba(255, 227, 153,'))).toBe(false);

        // reset() clears an active ping before expiration
        hud.pingMinimapPoint({ x: 240, y: 500 }, 105);
        hud.reset();
        strokes.length = 0;
        hud.update({ ...baseView, tick: 106 }, []);
        expect(strokes.some((s) => s.startsWith('rgba(255, 227, 153,'))).toBe(false);

        // 2. Map-2 top-right altar lane pill respects [-100, +100] scale and enemiesInside/allyHeroesInside guards
        const midPill = body.findFirst(
          (el) => el.classList.contains('bl-hud-lane-pill') && el.dataset.lane === 'mid',
        )!;
        expect(midPill).not.toBeNull();

        // Mild -10 drift or stale -60 decay with 0 enemies inside must NOT scream danger crimson
        hud.setAltarView({
          ...baseAltar,
          active: true,
          owner: 'neutral',
          contested: false,
          control: -10,
          enemiesInside: 1,
          allyHeroesInside: 0,
        });
        hud.update({ ...baseView, tick: 120 }, []);
        expect(midPill.textContent).toBe('星坛 中立');
        expect(midPill.classList.contains('is-critical')).toBe(false);

        hud.setAltarView({
          ...baseAltar,
          active: true,
          owner: 'neutral',
          contested: false,
          control: -60,
          enemiesInside: 0,
          allyHeroesInside: 0,
        });
        hud.update({ ...baseView, tick: 122 }, []);
        expect(midPill.textContent).toBe('星坛 中立');
        expect(midPill.classList.contains('is-critical')).toBe(false);

        // Active enemy capture <= -35 with enemies inside turns pill critical "星坛 敌袭!"
        hud.setAltarView({
          ...baseAltar,
          active: true,
          owner: 'neutral',
          contested: false,
          control: -40,
          enemiesInside: 2,
          allyHeroesInside: 0,
        });
        hud.update({ ...baseView, tick: 124 }, []);
        expect(midPill.textContent).toBe('星坛 敌袭!');
        expect(midPill.classList.contains('is-critical')).toBe(true);
        expect(midPill.classList.contains('is-pressure')).toBe(false);

        // When ally contests an altar already at control <= -35, contested state takes priority:
        // pill shows amber "星坛 争夺" with is-pressure=true and is-critical=false (strictly mutually exclusive)
        hud.setAltarView({
          ...baseAltar,
          active: true,
          owner: 'neutral',
          contested: true,
          control: -40,
          enemiesInside: 2,
          allyHeroesInside: 1,
        });
        hud.update({ ...baseView, tick: 125 }, []);
        expect(midPill.textContent).toBe('星坛 争夺');
        expect(midPill.classList.contains('is-pressure')).toBe(true);
        expect(midPill.classList.contains('is-critical')).toBe(false);

        // Ally-owned altar shows "星坛 共鸣" with neither pressure nor critical flag even while hero stands inside
        hud.setAltarView({
          ...baseAltar,
          active: true,
          owner: 'ally',
          contested: false,
          control: 100,
          enemiesInside: 0,
          allyHeroesInside: 1,
        });
        hud.update({ ...baseView, tick: 126 }, []);
        expect(midPill.textContent).toBe('星坛 共鸣');
        expect(midPill.classList.contains('is-pressure')).toBe(false);
        expect(midPill.classList.contains('is-critical')).toBe(false);
      } finally {
        hud.destroy();
        if (hadWin) gWin.window = prevWin;
        else delete gWin.window;
      }
    });
  });

  it('tracks live 3-lane enemy/ally minion pressure, Boss & 6 priority enemy classes, excludes beasts/corpses, and updates DOM in place', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261271,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
      hooks: heroSys.hooks,
    });
    const baseView = world.getReadOnlyWorldView();
    const report = world.getMatchSummary();
    const baseUnits = baseView.units.filter(
      (u) => u.kind !== 'minion' && u.kind !== 'boss' && u.kind !== 'beast',
    );
    const sampleUnit = baseUnits[0];

    const leftMelee1 = createMinion(91001, 'enemy', 'left', 'melee', { x: 240, y: 500 }, 1, undefined, 'standard_three_lane');
    const leftMelee2 = createMinion(91002, 'enemy', 'left', 'ranged', { x: 250, y: 480 }, 1, undefined, 'standard_three_lane');
    const leftHexer = createSpireHexerMinion(91003, 'left', { x: 245, y: 460 }, 1, 'standard_three_lane');
    const leftCaller = createRiftCallerMinion(91004, 'left', { x: 235, y: 440 }, 1, 'standard_three_lane');
    const leftElite = createMinion(91005, 'enemy', 'left', 'elite', { x: 240, y: 520 }, 1, 'frenzy', 'standard_three_lane');
    const leftDeadSiege = {
      ...createMinion(91006, 'enemy', 'left', 'siege', { x: 240, y: 430 }, 1, undefined, 'standard_three_lane'),
      alive: false,
      hp: 0,
    };
    const leftAlly1 = createMinion(91007, 'ally', 'left', 'melee', { x: 240, y: 760 }, 1, undefined, 'standard_three_lane');
    const leftAlly2 = createMinion(91008, 'ally', 'left', 'ranged', { x: 240, y: 800 }, 1, undefined, 'standard_three_lane');
    const leftDeadAlly = {
      ...createMinion(91009, 'ally', 'left', 'melee', { x: 240, y: 790 }, 1, undefined, 'standard_three_lane'),
      alive: false,
      hp: 0,
    };

    const midBoss = {
      ...sampleUnit,
      id: 91010,
      kind: 'boss' as const,
      team: 'enemy' as const,
      lane: 'mid' as const,
      name: '铁颚裂城兽',
      pos: { x: 600, y: 420 },
      hp: 3600,
      maxHp: 3600,
      alive: true,
      statuses: [],
    };
    const midSiege = createMinion(91011, 'enemy', 'mid', 'siege', { x: 610, y: 450 }, 1, undefined, 'standard_three_lane');
    const midBomber = createMinion(91012, 'enemy', 'mid', 'bomber', { x: 590, y: 460 }, 1, undefined, 'standard_three_lane');
    const midRegularHealer = createMinion(91013, 'enemy', 'mid', 'healer', { x: 605, y: 430 }, 1, undefined, 'standard_three_lane');
    const midAlly1 = createMinion(91014, 'ally', 'mid', 'melee', { x: 600, y: 780 }, 1, undefined, 'standard_three_lane');

    const rightAlly1 = createMinion(91015, 'ally', 'right', 'melee', { x: 960, y: 760 }, 1, undefined, 'standard_three_lane');
    const rightAlly2 = createMinion(91016, 'ally', 'right', 'melee', { x: 950, y: 770 }, 1, undefined, 'standard_three_lane');
    const rightAlly3 = createMinion(91017, 'ally', 'right', 'ranged', { x: 960, y: 800 }, 1, undefined, 'standard_three_lane');

    const neutralBeast = {
      ...sampleUnit,
      id: 91018,
      kind: 'beast' as const,
      team: 'neutral' as const,
      lane: null,
      name: '幽林夜兽',
      pos: { x: 380, y: 820 },
      hp: 1200,
      maxHp: 1200,
      alive: true,
      statuses: [],
    };
    const hostileTagBeast = {
      ...neutralBeast,
      id: 91019,
      team: 'enemy' as const,
      lane: 'right' as const,
    };
    const altarRaider = {
      ...createMinion(91020, 'enemy', 'mid', 'melee', { x: 600, y: 820 }, 1, undefined, 'standard_three_lane'),
      lane: null,
    };

    const waveView = {
      ...baseView,
      phase: 'wave' as const,
      phaseRemainingTicks: SIM_TICK_RATE * 10,
      units: [
        ...baseUnits,
        leftMelee1,
        leftMelee2,
        leftHexer,
        leftCaller,
        leftElite,
        leftDeadSiege,
        leftAlly1,
        leftAlly2,
        leftDeadAlly,
        midBoss,
        midSiege,
        midBomber,
        midRegularHealer,
        midAlly1,
        rightAlly1,
        rightAlly2,
        rightAlly3,
        neutralBeast,
        hostileTagBeast,
        altarRaider,
      ],
    };

    const vm = buildLiveScoreboardViewModel(waveView, report, null);
    // 5 left + 4 mid + 0 right + 1 lane-null raider = 10 living enemies (beasts & dead siege excluded)
    expect(vm.header.aliveEnemies).toBe(10);

    const leftLane = vm.lanes.find((l) => l.lane === 'left')!;
    expect(leftLane.enemyCount).toBe(5);
    expect(leftLane.allyMinionCount).toBe(2);
    expect(leftLane.hasBoss).toBe(false);
    expect(leftLane.priorityEnemyCount).toBe(3);

    const midLane = vm.lanes.find((l) => l.lane === 'mid')!;
    expect(midLane.enemyCount).toBe(4);
    expect(midLane.allyMinionCount).toBe(1);
    expect(midLane.hasBoss).toBe(true);
    expect(midLane.priorityEnemyCount).toBe(3);

    const rightLane = vm.lanes.find((l) => l.lane === 'right')!;
    expect(rightLane.enemyCount).toBe(0);
    expect(rightLane.allyMinionCount).toBe(3);
    expect(rightLane.hasBoss).toBe(false);
    expect(rightLane.priorityEnemyCount).toBe(0);

    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.toggle(waveView, report, null);

        const leftCard = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-lane-left')!;
        const midCard = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-lane-mid')!;
        const rightCard = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-lane-right')!;

        // Existing .bl-sb-tier tower DOM indexing remains completely intact
        const midTiers = midCard.findAll((el) => el.classList.contains('bl-sb-tier'));
        expect(midTiers).toHaveLength(3);
        expect(midTiers[0].children[0]?.children[0]?.textContent).toBe('前哨');

        const leftCounts = leftCard.findFirst((el) => el.dataset.testid === 'sb-lane-counts')!;
        const leftBoss = leftCard.findFirst((el) => el.dataset.testid === 'sb-lane-boss')!;
        const leftPrio = leftCard.findFirst((el) => el.dataset.testid === 'sb-lane-priority')!;
        expect(leftCounts.textContent).toBe('敌 5 · 友 2');
        expect(leftCounts.classList.contains('is-hot')).toBe(true);
        expect(leftBoss.classList.contains('is-hidden')).toBe(true);
        expect(leftPrio.classList.contains('is-hidden')).toBe(false);
        expect(leftPrio.textContent).toBe('高危 3');

        const midCounts = midCard.findFirst((el) => el.dataset.testid === 'sb-lane-counts')!;
        const midBossEl = midCard.findFirst((el) => el.dataset.testid === 'sb-lane-boss')!;
        const midPrio = midCard.findFirst((el) => el.dataset.testid === 'sb-lane-priority')!;
        expect(midCounts.textContent).toBe('敌 4 · 友 1');
        expect(midCounts.classList.contains('is-hot')).toBe(true);
        expect(midBossEl.classList.contains('is-hidden')).toBe(false);
        expect(midBossEl.textContent).toBe('★首领');
        expect(midPrio.classList.contains('is-hidden')).toBe(false);
        expect(midPrio.textContent).toBe('高危 3');

        const rightCounts = rightCard.findFirst((el) => el.dataset.testid === 'sb-lane-counts')!;
        const rightBossEl = rightCard.findFirst((el) => el.dataset.testid === 'sb-lane-boss')!;
        const rightPrio = rightCard.findFirst((el) => el.dataset.testid === 'sb-lane-priority')!;
        expect(rightCounts.textContent).toBe('敌 0 · 友 3');
        expect(rightCounts.classList.contains('is-hot')).toBe(false);
        expect(rightBossEl.classList.contains('is-hidden')).toBe(true);
        expect(rightPrio.classList.contains('is-hidden')).toBe(true);

        // Slaying the mid Boss updates Mid counts & hides ★首领 in place (same DOM elements reused)
        const afterBossSlainView = {
          ...waveView,
          tick: waveView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: waveView.units.map((u) =>
            u.id === midBoss.id ? { ...u, alive: false, hp: 0 } : u,
          ),
        };
        overlay.update(afterBossSlainView, report, null);
        expect(midCard.findFirst((el) => el.dataset.testid === 'sb-lane-counts')).toBe(midCounts);
        expect(midCounts.textContent).toBe('敌 3 · 友 1');
        expect(midBossEl.classList.contains('is-hidden')).toBe(true);
        expect(midPrio.textContent).toBe('高危 2');

        // A lone priority enemy facing >= ally minions still highlights lane pressure as hot
        const rightPriorityThreat = createMinion(
          91021,
          'enemy',
          'right',
          'siege',
          { x: 960, y: 460 },
          1,
          undefined,
          'standard_three_lane',
        );
        const rightHotView = {
          ...afterBossSlainView,
          tick: afterBossSlainView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: [...afterBossSlainView.units, rightPriorityThreat],
        };
        overlay.update(rightHotView, report, null);
        expect(rightCounts.textContent).toBe('敌 1 · 友 3');
        expect(rightCounts.classList.contains('is-hot')).toBe(true);
        expect(rightPrio.classList.contains('is-hidden')).toBe(false);
        expect(rightPrio.textContent).toBe('高危 1');

        expect(body.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);
      } finally {
        overlay.destroy();
      }
    });

    // Twin-Altar Map 2: central Altar Raiders (lane: null) contribute to header.aliveEnemies without inflating wings
    const twinWorld = new SimWorld({
      seed: 20261276,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const twinBase = twinWorld.getReadOnlyWorldView();
    const twinReport = twinWorld.getMatchSummary();
    const twinUnits = twinBase.units.filter(
      (u) => u.kind !== 'minion' && u.kind !== 'boss' && u.kind !== 'beast',
    );
    const twinView = {
      ...twinBase,
      phase: 'wave' as const,
      units: [
        ...twinUnits,
        createMinion(91101, 'enemy', 'left', 'melee', { x: 240, y: 500 }, 1, undefined, 'standard_three_lane'),
        createMinion(91102, 'enemy', 'right', 'elite', { x: 960, y: 500 }, 1, 'fortified', 'standard_three_lane'),
        {
          ...createMinion(91103, 'enemy', 'mid', 'melee', { x: 600, y: 820 }, 1, undefined, 'standard_three_lane'),
          lane: null,
        },
      ],
    };
    const twinVm = buildLiveScoreboardViewModel(twinView, twinReport, twinWorld.getAltarView());
    expect(twinVm.header.aliveEnemies).toBe(3);
    expect(twinVm.lanes).toHaveLength(2);
    expect(twinVm.lanes.find((l) => l.lane === 'left')?.enemyCount).toBe(1);
    expect(twinVm.lanes.find((l) => l.lane === 'right')).toMatchObject({
      enemyCount: 1,
      priorityEnemyCount: 1,
    });
  });

  it('renders squad-wide R ultimate capsules (R 就绪 / R Xs / R Lv.6) with live in-place countdowns and M0 no-skillRanks fallback', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261272,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: heroSys.hooks,
    });
    const baseView = world.getReadOnlyWorldView();
    const report = world.getMatchSummary();
    const [h0Id, h1Id, h2Id] = report.heroes.map((h) => h.entityId);

    // 1. Opening Lv.1 canonical squad: all 3 heroes locked (skillRanks.R === 0)
    const openVm = buildLiveScoreboardViewModel(baseView, report, null);
    expect(openVm.heroes.map((h) => h.ultStatus)).toEqual(['locked', 'locked', 'locked']);
    expect(openVm.heroes.map((h) => h.ultCdSec)).toEqual([0, 0, 0]);

    // 2. Mixed squad: player R ready, companion 1 R on 15s CD, companion 2 R still locked at Lv.5
    const mixedView = {
      ...baseView,
      tick: baseView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
      units: baseView.units.map((u) => {
        if (u.id === h0Id) {
          return {
            ...u,
            level: 6,
            skillRanks: { Q: 2, W: 2, E: 2, R: 1 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
          };
        }
        if (u.id === h1Id) {
          return {
            ...u,
            level: 8,
            skillRanks: { Q: 3, W: 2, E: 2, R: 1 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: SIM_TICK_RATE * 14 + 12 },
          };
        }
        if (u.id === h2Id) {
          return {
            ...u,
            level: 5,
            skillRanks: { Q: 2, W: 2, E: 1, R: 0 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
          };
        }
        return u;
      }),
    };
    const mixedVm = buildLiveScoreboardViewModel(mixedView, report, null);
    expect(mixedVm.heroes.map((h) => [h.ultStatus, h.ultCdSec])).toEqual([
      ['ready', 0],
      ['cd', 15],
      ['locked', 0],
    ]);

    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.toggle(mixedView, report, null);
        const ultPills = body.findAll((el) => el.dataset.testid === 'sb-hero-ult');
        expect(ultPills).toHaveLength(3);

        expect(ultPills[0].textContent).toBe('R 就绪');
        expect(ultPills[0].classList.contains('is-ready')).toBe(true);
        expect(ultPills[0].dataset.ultStatus).toBe('ready');

        expect(ultPills[1].textContent).toBe('R 15s');
        expect(ultPills[1].classList.contains('is-cd')).toBe(true);
        expect(ultPills[1].dataset.ultStatus).toBe('cd');

        expect(ultPills[2].textContent).toBe('R Lv.6');
        expect(ultPills[2].classList.contains('is-locked')).toBe(true);
        expect(ultPills[2].dataset.ultStatus).toBe('locked');

        // Sub-second remaining CD (1 tick) floors to R 1s (never R 0s) and reuses exact DOM nodes
        const subSecondView = {
          ...mixedView,
          tick: mixedView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: mixedView.units.map((u) =>
            u.id === h1Id
              ? { ...u, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 1 } }
              : u,
          ),
        };
        overlay.update(subSecondView, report, null);
        const ultPillsAfter = body.findAll((el) => el.dataset.testid === 'sb-hero-ult');
        expect(ultPillsAfter[1]).toBe(ultPills[1]);
        expect(ultPillsAfter[1].textContent).toBe('R 1s');
        expect(ultPillsAfter[1].classList.contains('is-cd')).toBe(true);

        // Cooldown completes -> R 就绪; companion 2 unlocks R at Lv.6 -> R 就绪
        const allReadyView = {
          ...subSecondView,
          tick: subSecondView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: subSecondView.units.map((u) => {
            if (u.id === h1Id) {
              return { ...u, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } };
            }
            if (u.id === h2Id) {
              return {
                ...u,
                level: 6,
                skillRanks: { Q: 2, W: 2, E: 2, R: 1 },
                skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
              };
            }
            return u;
          }),
        };
        overlay.update(allReadyView, report, null);
        expect(ultPills[1].textContent).toBe('R 就绪');
        expect(ultPills[1].classList.contains('is-ready')).toBe(true);
        expect(ultPills[2].textContent).toBe('R 就绪');
        expect(ultPills[2].classList.contains('is-ready')).toBe(true);

        expect(body.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);
      } finally {
        overlay.destroy();
      }
    });

    // 3. M0 compatibility when hero lacks skillRanks: falls back cleanly to level >= 6
    const m0World = new SimWorld({
      seed: 20261273,
      mode: 'm0_single_lane',
    });
    const m0Base = m0World.getReadOnlyWorldView();
    const m0Report = m0World.getMatchSummary();

    const m0Lv5NoRanks = {
      ...m0Base,
      units: m0Base.units.map((u) =>
        u.id === m0Base.playerHeroId
          ? { ...u, level: 5, skillRanks: undefined, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } }
          : u,
      ),
    };
    expect(buildLiveScoreboardViewModel(m0Lv5NoRanks, m0Report, null).heroes[0]).toMatchObject({
      ultStatus: 'locked',
      ultCdSec: 0,
    });

    const m0Lv6Ready = {
      ...m0Base,
      units: m0Base.units.map((u) =>
        u.id === m0Base.playerHeroId
          ? { ...u, level: 6, skillRanks: undefined, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } }
          : u,
      ),
    };
    expect(buildLiveScoreboardViewModel(m0Lv6Ready, m0Report, null).heroes[0]).toMatchObject({
      ultStatus: 'ready',
      ultCdSec: 0,
    });

    const m0Lv6Cd = {
      ...m0Base,
      units: m0Base.units.map((u) =>
        u.id === m0Base.playerHeroId
          ? {
              ...u,
              level: 6,
              skillRanks: undefined,
              skillCooldownTicks: { Q: 0, W: 0, E: 0, R: SIM_TICK_RATE * 9 },
            }
          : u,
      ),
    };
    expect(buildLiveScoreboardViewModel(m0Lv6Cd, m0Report, null).heroes[0]).toMatchObject({
      ultStatus: 'cd',
      ultCdSec: 9,
    });

    // Dead hero keeps live R countdown/readiness visible alongside respawn timer; NaN CD sanitizes cleanly to ready
    const deadAndNanView = {
      ...mixedView,
      units: mixedView.units.map((u) => {
        if (u.id === h1Id) {
          return {
            ...u,
            alive: false,
            hp: 0,
            respawnTicks: SIM_TICK_RATE * 3,
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: SIM_TICK_RATE * 11 },
          };
        }
        if (u.id === h0Id) {
          return {
            ...u,
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: Number.NaN },
          };
        }
        return u;
      }),
    };
    const deadAndNanVm = buildLiveScoreboardViewModel(deadAndNanView, report, null);
    expect(deadAndNanVm.heroes[0]).toMatchObject({ ultStatus: 'ready', ultCdSec: 0 });
    expect(deadAndNanVm.heroes[1]).toMatchObject({
      alive: false,
      respawnSec: 3,
      ultStatus: 'cd',
      ultCdSec: 11,
    });

    // 4. Live SimWorld + HeroSystem progression: Lv.1 locked -> grantXp Lv.6 ready -> cast_skill R enters 50s CD
    const liveHeroSys = createHeroSystem();
    let grantPlayerLv6 = false;
    const liveWorld = new SimWorld({
      seed: 20261277,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: {
        ...liveHeroSys.hooks,
        onHeroTick(ctx, hero) {
          if (hero.isPlayer && grantPlayerLv6) {
            grantPlayerLv6 = false;
            liveHeroSys.grantXp(hero, 1400, ctx);
          }
          return liveHeroSys.hooks.onHeroTick?.(ctx, hero);
        },
      },
    });
    expect(
      buildLiveScoreboardViewModel(liveWorld.getReadOnlyWorldView(), liveWorld.getMatchSummary(), null)
        .heroes[0],
    ).toMatchObject({ level: 1, ultStatus: 'locked', ultCdSec: 0 });

    grantPlayerLv6 = true;
    liveWorld.step();
    const lv6View = liveWorld.getReadOnlyWorldView();
    expect(
      buildLiveScoreboardViewModel(lv6View, liveWorld.getMatchSummary(), null).heroes[0],
    ).toMatchObject({ level: 6, ultStatus: 'ready', ultCdSec: 0 });

    liveWorld.enqueueCommand({ type: 'cast_skill', heroId: lv6View.playerHeroId, slot: 'R' });
    liveWorld.step();
    expect(
      buildLiveScoreboardViewModel(liveWorld.getReadOnlyWorldView(), liveWorld.getMatchSummary(), null)
        .heroes[0],
    ).toMatchObject({ level: 6, ultStatus: 'cd', ultCdSec: 50 });
  });

  it('displays live wave pacing header (余 N 敌 · 下批 Xs / 清缴 · 余 N 敌) while preserving phaseLabel and hiding in non-wave phases', () => {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261274,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
      hooks: heroSys.hooks,
    });

    const prepView = world.getWorldView();
    const prepReport = world.getMatchSummary();
    const prepVm = buildLiveScoreboardViewModel(prepView, prepReport, null);
    expect(prepVm.header.phaseLabel).toBe('备战');
    expect(prepVm.header.aliveEnemies).toBe(0);
    expect(prepVm.header.nextSquadSec).toBe(0);
    expect(prepVm.header.pacingDetail).toBe('');

    // Start wave 1 and step a few frames into active spawning
    world.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 30; i++) {
      world.step();
    }
    const waveView = world.getWorldView();
    const waveReport = world.getMatchSummary();
    const waveVm = buildLiveScoreboardViewModel(waveView, waveReport, null);
    expect(waveVm.header.phase).toBe('wave');
    expect(waveVm.header.phaseLabel).toBe('夜潮来袭');
    expect(waveVm.header.aliveEnemies).toBeGreaterThan(0);
    expect(waveVm.header.nextSquadSec).toBeGreaterThan(0);
    expect(waveVm.header.pacingDetail).toBe(
      `余 ${waveVm.header.aliveEnemies} 敌 · 下批 ${waveVm.header.nextSquadSec}s`,
    );

    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.toggle(prepView, prepReport, null);
        const pacingPill = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-pacing')!;
        expect(pacingPill).not.toBeNull();
        expect(pacingPill.classList.contains('is-hidden')).toBe(true);

        // Transition into active wave with next squad countdown
        overlay.update(waveView, waveReport, null);
        expect(pacingPill.classList.contains('is-hidden')).toBe(false);
        expect(pacingPill.classList.contains('is-cleanup')).toBe(false);
        expect(pacingPill.textContent).toBe(waveVm.header.pacingDetail);

        // Next squad timer drops by 1s -> computeRenderKey updates pacing pill in place
        const tickDownView = {
          ...waveView,
          tick: waveView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          phaseRemainingTicks: Math.max(1, (waveVm.header.nextSquadSec - 1) * SIM_TICK_RATE),
        };
        overlay.update(tickDownView, waveReport, null);
        expect(pacingPill.textContent).toBe(
          `余 ${waveVm.header.aliveEnemies} 敌 · 下批 ${Math.max(1, waveVm.header.nextSquadSec - 1)}s`,
        );

        // Cleanup phase (all squads spawned, phaseRemainingTicks === 0, 2 enemies + 1 beast left)
        const baseNonEnemyUnits = waveView.units.filter(
          (u) => u.team !== 'enemy' && u.kind !== 'beast',
        );
        const twoEnemies = waveView.units
          .filter((u) => u.alive && u.team === 'enemy' && u.kind !== 'beast')
          .slice(0, 2);
        const beastUnit = {
          ...waveView.units[0],
          id: 92099,
          kind: 'beast' as const,
          team: 'neutral' as const,
          lane: null,
          name: '幽林夜兽',
          pos: { x: 380, y: 820 },
          hp: 1000,
          maxHp: 1000,
          alive: true,
          statuses: [],
        };
        const cleanupView = {
          ...waveView,
          tick: tickDownView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          phaseRemainingTicks: 0,
          units: [...baseNonEnemyUnits, ...twoEnemies, beastUnit],
        };
        const cleanupVm = buildLiveScoreboardViewModel(cleanupView, waveReport, null);
        expect(cleanupVm.header.aliveEnemies).toBe(2);
        expect(cleanupVm.header.nextSquadSec).toBe(0);
        expect(cleanupVm.header.pacingDetail).toBe('清缴 · 余 2 敌');

        overlay.update(cleanupView, waveReport, null);
        expect(pacingPill.classList.contains('is-hidden')).toBe(false);
        expect(pacingPill.classList.contains('is-cleanup')).toBe(true);
        expect(pacingPill.textContent).toBe('清缴 · 余 2 敌');

        // Non-finite or negative phaseRemainingTicks during wave falls back cleanly to cleanup (never NaN)
        const nanRemainVm = buildLiveScoreboardViewModel(
          { ...cleanupView, phaseRemainingTicks: Number.NaN },
          waveReport,
          null,
        );
        expect(nanRemainVm.header.nextSquadSec).toBe(0);
        expect(nanRemainVm.header.pacingDetail).toBe('清缴 · 余 2 敌');

        // Returning to prep, victory, or defeat hides pacing pill cleanly and reports nextSquadSec === 0
        const victoryView = {
          ...cleanupView,
          phase: 'victory' as const,
          phaseRemainingTicks: SIM_TICK_RATE * 5,
        };
        const victoryVm = buildLiveScoreboardViewModel(victoryView, waveReport, null);
        expect(victoryVm.header.nextSquadSec).toBe(0);
        expect(victoryVm.header.pacingDetail).toBe('');
        overlay.update(victoryView, waveReport, null);
        expect(pacingPill.classList.contains('is-hidden')).toBe(true);
        expect(pacingPill.classList.contains('is-cleanup')).toBe(false);
        expect(pacingPill.title).toBe('');

        const defeatVm = buildLiveScoreboardViewModel(
          { ...cleanupView, phase: 'defeat' as const, phaseRemainingTicks: SIM_TICK_RATE * 4 },
          waveReport,
          null,
        );
        expect(defeatVm.header.nextSquadSec).toBe(0);
        expect(defeatVm.header.pacingDetail).toBe('');

        // Re-enter cleanup and verify reset() clears pacing pill & tooltip
        overlay.update(cleanupView, waveReport, null);
        expect(pacingPill.classList.contains('is-hidden')).toBe(false);
        expect(pacingPill.title).not.toBe('');
        overlay.reset();
        expect(pacingPill.classList.contains('is-hidden')).toBe(true);
        expect(pacingPill.classList.contains('is-cleanup')).toBe(false);
        expect(pacingPill.textContent).toBe('');
        expect(pacingPill.title).toBe('');
      } finally {
        overlay.destroy();
      }
    });
  });

  it('appends live AP / maxHp / Ember Blessing (+22%) item passive valuations in formatItemTooltip and 6-slot scoreboard DOM', () => {
    // 1. Backwards-compatible single-arg formatItemTooltip omits live estimate
    const legacyAegisTip = formatItemTooltip('bastion_aegis');
    expect(legacyAegisTip).toContain('星磐卫盾');
    expect(legacyAegisTip).toContain('镇岳');
    expect(legacyAegisTip).not.toContain('当前估值');

    // 2. Live maxHp / AP / Ember Blessing (+22%) single-source valuations
    const expectedAegisBase = Math.round(
      LIFELINE_BASTION_SHIELD_BASE + 2000 * LIFELINE_BASTION_SHIELD_HP_RATIO,
    );
    const expectedAegisEmber = Math.round(
      (LIFELINE_BASTION_SHIELD_BASE + 2000 * LIFELINE_BASTION_SHIELD_HP_RATIO) *
        (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS),
    );
    const aegisBaseTip = formatItemTooltip('bastion_aegis', {
      maxHp: 2000,
      abilityPower: 0,
      hasEmberBlessing: false,
    });
    expect(aegisBaseTip).toContain(`当前估值：护盾约 ${expectedAegisBase}`);
    expect(aegisBaseTip).not.toContain('含祝祷');

    const aegisEmberTip = formatItemTooltip('bastion_aegis', {
      maxHp: 2000,
      abilityPower: 0,
      hasEmberBlessing: true,
    });
    expect(aegisEmberTip).toContain(`当前估值：护盾约 ${expectedAegisEmber}`);
    expect(aegisEmberTip).toContain('含祝祷+22%');

    const expectedMendBase = Math.round(2000 * UNYIELDING_MEND_HEAL_HP_RATIO);
    const expectedMendEmber = Math.round(
      2000 * UNYIELDING_MEND_HEAL_HP_RATIO * (1 + EMBER_BLESSING_HEAL_SHIELD_BONUS),
    );
    const mendBaseTip = formatItemTooltip('warden_mantle', {
      maxHp: 2000,
      hasEmberBlessing: false,
    });
    expect(mendBaseTip).toContain(`当前估值：回复约 ${expectedMendBase}`);
    const mendEmberTip = formatItemTooltip('warden_mantle', {
      maxHp: 2000,
      hasEmberBlessing: true,
    });
    expect(mendEmberTip).toContain(`当前估值：回复约 ${expectedMendEmber}`);
    expect(mendEmberTip).toContain('含祝祷+22%');

    const expectedSpellblade = Math.round(
      SPELLBLADE_VERSE_BASE_DAMAGE + 180 * SPELLBLADE_VERSE_AP_RATIO,
    );
    const codexTip = formatItemTooltip('chronicle_codex', {
      maxHp: 1200,
      abilityPower: 180,
      hasEmberBlessing: false,
    });
    expect(codexTip).toContain(`当前估值：附加魔伤约 ${expectedSpellblade}`);

    const expectedThorns = Math.round(IRON_THORNS_BASE_DAMAGE + 2000 * IRON_THORNS_MAX_HP_RATIO);
    expect(formatItemTooltip('fortress_cuirass', { maxHp: 2000 })).toContain(
      `当前估值：反震魔伤约 ${expectedThorns}`,
    );

    const expectedCinder = Math.round(CINDER_AURA_BASE_DPS + 2000 * CINDER_AURA_MAX_HP_RATIO);
    expect(formatItemTooltip('ember_heart', { maxHp: 2000 })).toContain(
      `当前估值：每秒灼烧魔伤约 ${expectedCinder}`,
    );

    expect(formatItemTooltip('gale_recurve', { maxHp: 1200 })).toContain(
      `单次上限 ${TRIPLE_VOLLEY_BOSS_DAMAGE_CAP}`,
    );
    expect(formatItemTooltip('night_stiletto', { maxHp: 1200 })).toContain('额外真伤');

    const expectedBloodTideHp = Math.round(2000 * BLOOD_TIDE_HP_THRESHOLD);
    const cleaverTip = formatItemTooltip('crimson_cleaver', { maxHp: 2000 });
    expect(cleaverTip).toContain(`血量 <${expectedBloodTideHp}`);
    expect(cleaverTip).toContain(`攻击 +${BLOOD_TIDE_BONUS_AD}`);

    const expectedAstralBonus = Math.round(236 * (1 - 1 / ASTRAL_AMPLIFY_MULTIPLIER));
    expect(formatItemTooltip('astral_scepter', { abilityPower: 236 })).toContain(
      `+${expectedAstralBonus} 法强`,
    );
    expect(formatItemTooltip('astral_scepter', { abilityPower: 0 })).not.toContain('当前估值');

    // Edge cases: unknown item, basic item, and NaN/invalid stats never emit NaN
    expect(formatItemTooltip('unknown_item_xyz', { maxHp: 2000 })).toBe('unknown_item_xyz');
    expect(formatItemTooltip('iron_blade', { maxHp: 2000, abilityPower: 100 })).not.toContain(
      '当前估值',
    );
    const nanTip = formatItemTooltip('bastion_aegis', {
      maxHp: Number.NaN,
      abilityPower: Number.NaN,
      hasEmberBlessing: true,
    });
    expect(nanTip).not.toContain('当前估值');
    expect(nanTip).not.toContain('NaN');

    // 3. Live DOM 6-slot hover tooltips reflect per-hero maxHp, AP, and Ember Blessing isolation + refresh on maxHp change
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261275,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['lanternkeeper', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: heroSys.hooks,
    });
    const baseView = world.getReadOnlyWorldView();
    const report = world.getMatchSummary();
    const [h0Id, h1Id] = report.heroes.map((h) => h.entityId);

    const equippedView = {
      ...baseView,
      units: baseView.units.map((u) => {
        if (u.id === h0Id) {
          return {
            ...u,
            hp: 2000,
            maxHp: 2000,
            abilityPower: 160,
            items: ['bastion_aegis', 'warden_mantle', 'chronicle_codex', 'beacon_censer'],
          };
        }
        if (u.id === h1Id) {
          return {
            ...u,
            hp: 2000,
            maxHp: 2000,
            abilityPower: 0,
            items: ['bastion_aegis'],
          };
        }
        return u;
      }),
    };

    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.toggle(equippedView, report, null);
        const heroRows = body.findAll((el) => el.dataset.testid === 'live-scoreboard-hero-row');
        expect(heroRows).toHaveLength(3);

        const h0Slots = heroRows[0].findAll((el) => el.classList.contains('bl-sb-item-slot'));
        expect(h0Slots).toHaveLength(6);
        expect(h0Slots[0].title).toContain(`护盾约 ${expectedAegisEmber}`);
        expect(h0Slots[0].title).toContain('含祝祷+22%');
        expect(h0Slots[1].title).toContain(`回复约 ${expectedMendEmber}`);
        expect(h0Slots[1].title).toContain('含祝祷+22%');
        const expectedCodex160 = Math.round(
          SPELLBLADE_VERSE_BASE_DAMAGE + 160 * SPELLBLADE_VERSE_AP_RATIO,
        );
        expect(h0Slots[2].title).toContain(`附加魔伤约 ${expectedCodex160}`);
        expect(h0Slots[3].title).toContain('当前估值');
        expect(h0Slots[4].title).toBe('空装备槽');

        // Companion hero without beacon_censer does NOT receive Ember Blessing +22%
        const h1Slots = heroRows[1].findAll((el) => el.classList.contains('bl-sb-item-slot'));
        expect(h1Slots[0].title).toContain(`护盾约 ${expectedAegisBase}`);
        expect(h1Slots[0].title).not.toContain('含祝祷');

        // Raising companion maxHp from 2000 -> 3000 at identical 100% HP triggers computeRenderKey & refreshes tooltip in place
        const scaledHpView = {
          ...equippedView,
          tick: equippedView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: equippedView.units.map((u) =>
            u.id === h1Id ? { ...u, hp: 3000, maxHp: 3000 } : u,
          ),
        };
        overlay.update(scaledHpView, report, null);
        const expectedAegis3000 = Math.round(
          LIFELINE_BASTION_SHIELD_BASE + 3000 * LIFELINE_BASTION_SHIELD_HP_RATIO,
        );
        expect(h1Slots[0].title).toContain(`护盾约 ${expectedAegis3000}`);

        // Fractional AP (93.5, real Lv.2 Starspark + chronicle_codex) & fractional maxHp (1230.2) must match
        // Slice I6 exact unrounded math (48 not 49; 441 not 442), and crossing the threshold refreshes in place
        const fractionalView = {
          ...scaledHpView,
          tick: scaledHpView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: scaledHpView.units.map((u) => {
            if (u.id === h0Id) {
              return { ...u, abilityPower: 93.5 };
            }
            if (u.id === h1Id) {
              return { ...u, hp: 1230.2, maxHp: 1230.2 };
            }
            return u;
          }),
        };
        overlay.update(fractionalView, report, null);
        const expectedCodex93_5 = Math.round(
          SPELLBLADE_VERSE_BASE_DAMAGE + 93.5 * SPELLBLADE_VERSE_AP_RATIO,
        );
        const expectedAegis1230_2 = Math.round(
          LIFELINE_BASTION_SHIELD_BASE + 1230.2 * LIFELINE_BASTION_SHIELD_HP_RATIO,
        );
        expect(expectedCodex93_5).toBe(48);
        expect(expectedAegis1230_2).toBe(441);
        expect(h0Slots[2].title).toContain(`附加魔伤约 ${expectedCodex93_5}`);
        expect(h1Slots[0].title).toContain(`护盾约 ${expectedAegis1230_2}`);

        // Raising raw AP from 93.5 -> 94.1 (both display as rounded 94!) crosses 48.5 -> 49 and refreshes tooltip
        const crossedThresholdView = {
          ...fractionalView,
          tick: fractionalView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: fractionalView.units.map((u) =>
            u.id === h0Id ? { ...u, abilityPower: 94.1 } : u,
          ),
        };
        overlay.update(crossedThresholdView, report, null);
        expect(h0Slots[2].title).toContain('附加魔伤约 49');

        // Corrupted NaN unit stats never leak NaN into hero row stats text or item tooltips
        const corruptedUnitView = {
          ...crossedThresholdView,
          tick: crossedThresholdView.tick + LIVE_SCOREBOARD_REFRESH_TICKS,
          units: crossedThresholdView.units.map((u) =>
            u.id === h1Id
              ? { ...u, maxHp: Number.NaN, hp: Number.NaN, abilityPower: Number.NaN, level: Number.NaN }
              : u,
          ),
        };
        overlay.update(corruptedUnitView, report, null);
        expect(h1Slots[0].title).not.toContain('当前估值');
        expect(h1Slots[0].title).not.toContain('NaN');
        const h1StatsText = heroRows[1].findFirst((el) => el.classList.contains('bl-sb-hero-stats'))!;
        expect(h1StatsText.textContent).not.toContain('NaN');

        expect(body.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);
      } finally {
        overlay.destroy();
      }
    });
  });

  it('[Render-Audit #6] aligns tower low-HP red threshold to <=30% (28% renders is-low, not is-mid)', () => {
    const world = new SimWorld({
      seed: 20261299,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    const baseView = world.getWorldView();
    const report = world.getMatchSummary();
    const view28Pct = {
      ...baseView,
      units: baseView.units.map((u) =>
        u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer'
          ? { ...u, hp: 280, maxHp: 1000 }
          : u,
      ),
    };

    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.setOpen(true);
        overlay.update(view28Pct, report, null);
        const midOuterNode = body
          .findAll((el) => el.classList.contains('bl-sb-tier'))
          .find((el) => el.findFirst((c) => c.classList.contains('bl-sb-tier-val'))?.textContent === '28%')!;
        expect(midOuterNode).not.toBeNull();
        expect(midOuterNode.classList.contains('is-low')).toBe(true);
        expect(midOuterNode.classList.contains('is-mid')).toBe(false);
      } finally {
        overlay.destroy();
      }
    });
  });

  it('[Batch M2] shares single-source itemTooltip 10/10 passive valuations with zero innerHTML and zero backdrop-filter', () => {
    const heroStats = { maxHp: 2000, abilityPower: 236, hasEmberBlessing: true } as const;
    const allTenPassiveItems: ReadonlyArray<{ readonly itemId: string; readonly passiveId: string }> = [
      { itemId: 'bastion_aegis', passiveId: 'lifeline_bastion' },
      { itemId: 'warden_mantle', passiveId: 'unyielding_mend' },
      { itemId: 'chronicle_codex', passiveId: 'spellblade_verse' },
      { itemId: 'fortress_cuirass', passiveId: 'iron_thorns' },
      { itemId: 'ember_heart', passiveId: 'cinder_aura' },
      { itemId: 'crimson_cleaver', passiveId: 'blood_tide' },
      { itemId: 'astral_scepter', passiveId: 'astral_amplify' },
      { itemId: 'gale_recurve', passiveId: 'triple_volley' },
      { itemId: 'night_stiletto', passiveId: 'ambush_edge' },
      { itemId: 'beacon_censer', passiveId: 'ember_blessing' },
    ];

    for (const entry of allTenPassiveItems) {
      const liveTip = formatItemTooltip(entry.itemId, heroStats);
      const sharedLiveTip = formatHeroItemTooltip(entry.itemId, heroStats, '当前估值');
      const sharedEndTip = formatHeroItemTooltip(entry.itemId, heroStats, '终局估值');
      const liveVal = formatItemPassiveValuation(entry.passiveId, heroStats, '当前估值');
      const endVal = formatItemPassiveValuation(entry.passiveId, heroStats, '终局估值');

      expect(liveTip).toBe(sharedLiveTip);
      expect(liveVal).not.toBeNull();
      expect(endVal).not.toBeNull();
      expect(liveTip).toContain(liveVal!);
      expect(sharedEndTip).toContain(endVal!);
      expect(sharedEndTip).toBe(liveTip.replace('当前估值：', '终局估值：'));
      expect(formatItemTooltip(entry.itemId)).toBe(formatHeroItemTooltip(entry.itemId));
      expect(liveTip).not.toContain('NaN');
      expect(sharedEndTip).not.toContain('NaN');
    }

    expect(formatItemPassiveValuation(undefined, heroStats)).toBeNull();
    expect(formatItemPassiveValuation('unknown_passive_id', heroStats)).toBeNull();
    expect(formatItemPassiveValuation('lifeline_bastion', undefined)).toBeNull();

    // Verify scoreboard stylesheet has zero backdrop-filter and rendered DOM has zero innerHTML writes
    const world = new SimWorld({
      seed: 20261288,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['lanternkeeper', 'ironwall', 'starspark'],
    });
    const view = world.getReadOnlyWorldView();
    const report = world.getMatchSummary();
    withFakeDom(({ head, body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.toggle(view, report, null);
        const styleEl = head.findFirst((el) => el.id === 'beaconlanes-live-scoreboard-style');
        expect(styleEl).not.toBeNull();
        expect(styleEl!.textContent).not.toMatch(/backdrop-filter/i);
        expect(body.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);
      } finally {
        overlay.destroy();
      }
    });
  });

  it('[R12-P1 & P2] gates dormant prep/victory Altar status on altar.active and sanitizes NaN liveTower.hp to finite hpPct=0 with zero NaN text', () => {
    const twinWorld = new SimWorld({
      seed: 20261292,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const baseView = twinWorld.getReadOnlyWorldView();
    const report = twinWorld.getMatchSummary();
    const baseAltar = twinWorld.getAltarView()!;

    // 1. Dormant Wave 3 prep with stale ally/enemy capture & frozen 600t buff shows dormant copy (never '星坛共鸣 · 余 10s' / '夜潮蚀坛 · 余 10s')
    const prepW3View = { ...baseView, wave: 3, phase: 'prep' as const };
    const dormantAllyAltar = {
      ...baseAltar,
      active: false,
      owner: 'ally' as const,
      control: 100,
      contested: false,
      buffRemainingTicks: 600,
      buffTotalTicks: 1320,
      allyCaptures: 1,
      enemyCaptures: 0,
    };
    const dormantEnemyAltar = {
      ...baseAltar,
      active: false,
      owner: 'enemy' as const,
      control: -100,
      contested: false,
      buffRemainingTicks: 600,
      buffTotalTicks: 1320,
      allyCaptures: 0,
      enemyCaptures: 1,
    };

    const prepAllyVm = buildLiveScoreboardViewModel(prepW3View, report, dormantAllyAltar);
    expect(prepAllyVm.altar!.statusLabel).toBe('备战休整 · 开波争夺');
    expect(prepAllyVm.altar!.buffRemainingSec).toBe(0);
    expect(prepAllyVm.altar!.control).toBe(0);
    expect(prepAllyVm.altar!.allyCaptures).toBe(1);

    const prepEnemyVm = buildLiveScoreboardViewModel(prepW3View, report, dormantEnemyAltar);
    expect(prepEnemyVm.altar!.statusLabel).toBe('备战休整 · 开波争夺');
    expect(prepEnemyVm.altar!.buffRemainingSec).toBe(0);
    expect(prepEnemyVm.altar!.control).toBe(0);
    expect(prepEnemyVm.altar!.enemyCaptures).toBe(1);

    // 2. Dormant victory / defeat with stale capture shows '战局已结', while W1 prep shows '第 2 波开启争夺'
    const victoryVm = buildLiveScoreboardViewModel(
      { ...baseView, wave: 5, phase: 'victory' as const },
      report,
      dormantAllyAltar,
    );
    expect(victoryVm.altar!.statusLabel).toBe('战局已结');
    expect(victoryVm.altar!.buffRemainingSec).toBe(0);

    const defeatVm = buildLiveScoreboardViewModel(
      { ...baseView, wave: 5, phase: 'defeat' as const },
      report,
      dormantEnemyAltar,
    );
    expect(defeatVm.altar!.statusLabel).toBe('战局已结');

    const w1DormantVm = buildLiveScoreboardViewModel(
      { ...baseView, wave: 1, phase: 'prep' as const },
      report,
      dormantAllyAltar,
    );
    expect(w1DormantVm.altar!.statusLabel).toBe('第 2 波开启争夺');

    // 3. Active Wave 3 wave restores owned buff countdowns cleanly
    const activeWaveView = { ...baseView, wave: 3, phase: 'wave' as const };
    const activeAllyVm = buildLiveScoreboardViewModel(activeWaveView, report, {
      ...dormantAllyAltar,
      active: true,
    });
    expect(activeAllyVm.altar!.statusLabel).toBe('星坛共鸣 · 余 10s');
    expect(activeAllyVm.altar!.buffRemainingSec).toBe(10);

    const activeEnemyVm = buildLiveScoreboardViewModel(activeWaveView, report, {
      ...dormantEnemyAltar,
      active: true,
    });
    expect(activeEnemyVm.altar!.statusLabel).toBe('夜潮蚀坛 · 余 10s');
    expect(activeEnemyVm.altar!.buffRemainingSec).toBe(10);

    // 4. Non-finite liveTower.hp = NaN (and NaN maxHp / Beacon HP) yields finite hpPct === 0 with zero 'NaN' in DOM
    const nanTowerView = {
      ...prepW3View,
      units: prepW3View.units.map((u) => {
        if (u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer') {
          return { ...u, alive: true, hp: Number.NaN };
        }
        if (u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer') {
          return { ...u, alive: true, hp: Number.NaN, maxHp: Number.NaN };
        }
        if (u.id === prepW3View.beaconId) {
          return { ...u, hp: Number.NaN, maxHp: Number.NaN };
        }
        return u;
      }),
    };
    const nanVm = buildLiveScoreboardViewModel(nanTowerView, report, dormantEnemyAltar);
    const leftOuter = nanVm.lanes.find((l) => l.lane === 'left')!.tiers.find((t) => t.tier === 'outer')!;
    const rightOuter = nanVm.lanes.find((l) => l.lane === 'right')!.tiers.find((t) => t.tier === 'outer')!;
    expect(leftOuter.state).toBe('alive');
    expect(leftOuter.hpPct).toBe(0);
    expect(Number.isFinite(leftOuter.hpPct)).toBe(true);
    expect(rightOuter.hpPct).toBe(0);
    expect(nanVm.header.beaconHp).toBe(0);
    expect(nanVm.header.beaconMaxHp).toBe(1);
    expect(nanVm.header.beaconPct).toBe(0);

    withFakeDom(({ body }) => {
      const overlay = new LiveScoreboardOverlay({}, { container: body as unknown as HTMLElement });
      try {
        overlay.toggle(nanTowerView, report, dormantEnemyAltar);
        const altarCard = body.findFirst((el) => el.dataset.testid === 'live-scoreboard-altar')!;
        expect(altarCard).not.toBeNull();
        expect(altarCard.classList.contains('is-enemy')).toBe(false);
        expect(altarCard.classList.contains('is-ally')).toBe(false);
        expect(altarCard.classList.contains('is-contested')).toBe(false);
        const altarBadge = altarCard.findFirst((el) => el.classList.contains('bl-sb-altar-badge'))!;
        expect(altarBadge.textContent).toBe('备战休整 · 开波争夺');

        const allNodes = body.findAll(() => true);
        expect(allNodes.every((el) => !el.textContent.includes('NaN'))).toBe(true);
        expect(allNodes.every((el) => el.innerHTMLWrites === 0)).toBe(true);

        // Switching to active wave lights ally styling & countdown in place
        overlay.update(
          { ...activeWaveView, tick: nanTowerView.tick + LIVE_SCOREBOARD_REFRESH_TICKS },
          report,
          { ...dormantAllyAltar, active: true },
        );
        expect(altarCard.classList.contains('is-ally')).toBe(true);
        expect(altarBadge.textContent).toBe('星坛共鸣 · 余 10s');
      } finally {
        overlay.destroy();
      }
    });
  });
});
