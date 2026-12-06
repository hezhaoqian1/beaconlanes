import { describe, expect, it, vi } from 'vitest';
import type { ProjectileState, SimEvent, SimWorldView, UnitState } from '../sim/contracts.ts';
import { SimWorld } from '../sim/core/world.ts';

vi.mock('phaser', () => ({ default: {} }));

import {
  BattlefieldRenderer,
  drawDashedCircle,
  type TowerWorkPreview,
} from './battlefieldRenderer.ts';

interface MockTextStats {
  text: string;
  style: { color: string };
  x: number;
  y: number;
  visible: boolean;
  setTextCalls: number;
  setColorCalls: number;
  destroyed: boolean;
  setText(next: string): MockTextStats;
  setColor(next: string): MockTextStats;
  setOrigin(): MockTextStats;
  setDepth(): MockTextStats;
  setVisible(v?: boolean): MockTextStats;
  setPosition(x?: number, y?: number): MockTextStats;
  setScale(): MockTextStats;
  setAlpha(): MockTextStats;
  destroy(): void;
}

function createNoopGraphics() {
  const counts = { fillPath: 0, fillTriangle: 0, strokePath: 0, lineBetween: 0, earcutCalls: 0 };
  const target: Record<string, unknown> = { __counts: counts };
  const proxy: Record<string, unknown> = new Proxy(target, {
    get(t, prop) {
      if (prop === '__counts') {
        return t.__counts;
      }
      if (prop === 'destroy') {
        return () => {};
      }
      if (prop === 'fillPath') {
        return () => {
          counts.fillPath += 1;
          counts.earcutCalls += 1;
          return proxy;
        };
      }
      if (prop === 'fillTriangle') {
        return () => {
          counts.fillTriangle += 1;
          return proxy;
        };
      }
      if (prop === 'strokePath') {
        return () => {
          counts.strokePath += 1;
          return proxy;
        };
      }
      if (prop === 'lineBetween') {
        return () => {
          counts.lineBetween += 1;
          return proxy;
        };
      }
      if (
        prop === 'fillCircle' ||
        prop === 'strokeCircle' ||
        prop === 'fillEllipse' ||
        prop === 'strokeEllipse' ||
        prop === 'arc'
      ) {
        return () => {
          counts.earcutCalls += 1;
          return proxy;
        };
      }
      return () => proxy;
    },
  });
  return proxy;
}

function createMockScene() {
  const createdTexts: MockTextStats[] = [];
  const createdGraphics: Array<Record<string, unknown>> = [];
  const scene = {
    cameras: {
      main: {
        scrollX: 0,
        scrollY: 300,
        width: 1280,
        height: 720,
        zoomX: 0.86,
        zoomY: 0.86,
      },
    },
    add: {
      graphics: () => {
        const g = createNoopGraphics();
        createdGraphics.push(g);
        return g;
      },
      text: (_x: number, _y: number, initialText: string, style?: { color?: string }) => {
        const obj: MockTextStats = {
          text: initialText,
          style: { color: style?.color ?? '#ffd966' },
          x: _x,
          y: _y,
          visible: false,
          setTextCalls: 0,
          setColorCalls: 0,
          destroyed: false,
          setText(next: string) {
            this.text = next;
            this.setTextCalls += 1;
            return this;
          },
          setColor(next: string) {
            this.style.color = next;
            this.setColorCalls += 1;
            return this;
          },
          setOrigin() {
            return this;
          },
          setDepth() {
            return this;
          },
          setVisible(v = true) {
            this.visible = v;
            return this;
          },
          setPosition(nx?: number, ny?: number) {
            if (typeof nx === 'number') this.x = nx;
            if (typeof ny === 'number') this.y = ny;
            return this;
          },
          setScale() {
            return this;
          },
          setAlpha() {
            return this;
          },
          destroy() {
            this.destroyed = true;
          },
        };
        createdTexts.push(obj);
        return obj;
      },
    },
  };
  return { scene, createdTexts, createdGraphics };
}

describe('BattlefieldRenderer floating text pool performance [Audit BUG-5]', () => {
  it('bounds single-frame Canvas/WebGL setText rasterizations, prevents slot-0 overwrite storm, and coalesces same-target hits', () => {
    const { scene, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);

    // First 28 texts created in constructor are the floating-text pool slots
    const poolTexts = createdTexts.slice(0, 28);
    expect(poolTexts).toHaveLength(28);

    const world = new SimWorld({
      seed: 4105,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const view: SimWorldView = world.getWorldView();
    const playerId = view.playerHeroId;

    // Synthesize a 300-unit teamfight catchup frame:
    // - 40 enemy-minion Candle Acolyte heal events
    // - 60 distinct-target heavy damage events (>= 65)
    // - 10 rapid hits on the SAME enemy target (id 9001) by the player
    // - 10 visible kill bounty events
    const events: SimEvent[] = [];
    for (let i = 0; i < 40; i++) {
      events.push({
        type: 'heal',
        tick: 100,
        sourceId: 8000,
        targetId: 8100 + i, // enemy minion (not in allyUnitIds)
        amount: 95,
        pos: { x: 560 + (i % 8) * 12, y: 600 + Math.floor(i / 8) * 14 },
      });
    }
    for (let i = 0; i < 10; i++) {
      events.push({
        type: 'damage',
        tick: 100,
        sourceId: playerId,
        targetId: 9001,
        amount: 40,
        damageType: 'physical',
        blocked: 0,
        pos: { x: 600, y: 640 },
      });
    }
    for (let i = 0; i < 60; i++) {
      events.push({
        type: 'damage',
        tick: 100,
        sourceId: 7000,
        targetId: 9100 + i,
        amount: 120,
        damageType: 'magic',
        blocked: 0,
        pos: { x: 480 + (i % 10) * 24, y: 620 + Math.floor(i / 10) * 16 },
      });
    }
    for (let i = 0; i < 10; i++) {
      events.push({
        type: 'kill',
        tick: 100,
        killerId: 7000,
        victimId: 9200 + i,
        victimKind: 'minion',
        isLastHitByPlayer: false,
        goldAwarded: 12,
        xpAwarded: 14,
        pos: { x: 580 + i * 8, y: 650 },
      });
    }

    renderer.render(view, events, 1 / 60, null);

    const totalPoolSetTextCalls = poolTexts.reduce((acc, t) => acc + t.setTextCalls, 0);
    const maxSingleSlotSetTextCalls = Math.max(...poolTexts.map((t) => t.setTextCalls));
    const coalescedSlot = poolTexts.find((t) => t.text === '-400');

    // Every pool slot must rasterize AT MOST ONCE per frame (zero slot-0 overwrite storm!)
    expect(maxSingleSlotSetTextCalls).toBeLessThanOrEqual(1);
    // Single-frame floating text rasterizations stay tightly budgeted (<= 14 instead of 120!)
    expect(totalPoolSetTextCalls).toBeLessThanOrEqual(14);
    // All 10 rapid player hits on target 9001 coalesced cleanly into '-400' with 1 rasterization
    expect(coalescedSlot).toBeDefined();
    expect(coalescedSlot!.setTextCalls).toBe(1);

    renderer.destroy();
  });

  it('[Audit5 R5-BUG-4] budgets outgoing player AoE damage & multi-kill text while keeping incoming player hits and boss kills urgent', () => {
    const { scene, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice(0, 28);

    const world = new SimWorld({
      seed: 45041,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'lanternkeeper'],
    });
    const view: SimWorldView = world.getWorldView();
    const playerId = view.playerHeroId;

    const events: SimEvent[] = [];
    // 40 distinct enemies hit simultaneously by player AoE (previously bypassed cap & burst all 28 Text slots!)
    for (let i = 0; i < 40; i++) {
      events.push({
        type: 'damage',
        tick: 200,
        sourceId: playerId,
        targetId: 9500 + i,
        amount: 95,
        damageType: 'magic',
        blocked: 0,
        pos: { x: 520 + (i % 8) * 18, y: 640 + Math.floor(i / 8) * 14 },
      });
    }
    // 20 simultaneous player minion last-hits
    for (let i = 0; i < 20; i++) {
      events.push({
        type: 'kill',
        tick: 200,
        killerId: playerId,
        victimId: 9600 + i,
        victimKind: 'minion',
        isLastHitByPlayer: true,
        goldAwarded: 16,
        xpAwarded: 18,
        pos: { x: 540 + (i % 5) * 16, y: 660 + Math.floor(i / 5) * 14 },
      });
    }
    // 1 urgent incoming hit on the player hero & 1 urgent boss kill bounty
    events.push({
      type: 'damage',
      tick: 200,
      sourceId: 8800,
      targetId: playerId,
      amount: 135,
      damageType: 'physical',
      blocked: 0,
      pos: { x: 600, y: 760 },
    });
    events.push({
      type: 'kill',
      tick: 200,
      killerId: playerId,
      victimId: 8801,
      victimKind: 'boss',
      isLastHitByPlayer: true,
      goldAwarded: 320,
      xpAwarded: 360,
      pos: { x: 600, y: 700 },
    });

    renderer.render(view, events, 1 / 60, null);

    const totalPoolSetTextCalls = poolTexts.reduce((acc, t) => acc + t.setTextCalls, 0);
    const maxSingleSlotSetTextCalls = Math.max(...poolTexts.map((t) => t.setTextCalls));

    expect(maxSingleSlotSetTextCalls).toBeLessThanOrEqual(1);
    // Capped to 10 budgeted outgoing AoE texts + 2 urgent (incoming player hit + boss bounty) = 12 (never 28!)
    expect(totalPoolSetTextCalls).toBeLessThanOrEqual(12);
    expect(poolTexts.some((t) => t.text === '-135')).toBe(true);
    expect(poolTexts.some((t) => t.text === '+320g')).toBe(true);

    renderer.destroy();
  });

  it('renders Wave 1-3 in-world onboarding guidance cues cleanly with zero extra Phaser Text allocations and omits hero chevron on repair_tower', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    // 4th graphics layer in BattlefieldRenderer constructor is fxGraphics
    const fxCounts = createdGraphics[3].__counts as {
      fillPath: number;
      fillTriangle: number;
      strokePath: number;
    };

    const world = new SimWorld({
      seed: 45101,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const view: SimWorldView = world.getWorldView();
    // Prime unit labels once with no onboarding cue to establish baseline text count
    renderer.render(view, [], 1 / 60, null, null);
    const baselineTexts = createdTexts.length;

    // 1. repair_tower renders ONLY the tower halo ring (no filled hero chevron -> 0 fx fillTriangle/fillPath calls)
    fxCounts.fillPath = 0;
    fxCounts.fillTriangle = 0;
    fxCounts.strokePath = 0;
    renderer.render(view, [], 1 / 60, null, {
      kind: 'repair_tower',
      targetPos: { x: 600, y: 620 },
      lane: null,
      color: 0xf2b84b,
    });
    expect(fxCounts.strokePath).toBeGreaterThan(0);
    expect(fxCounts.fillTriangle).toBe(0);
    expect(fxCounts.fillPath).toBe(0);
    expect(createdTexts.length).toBe(baselineTexts);

    // 2. frontline (300px from spawn at (600, 860)) and support_lane draw both halo and hero chevron via fillTriangle
    fxCounts.fillPath = 0;
    fxCounts.fillTriangle = 0;
    renderer.render(view, [], 1 / 60, null, {
      kind: 'frontline',
      targetPos: { x: 600, y: 560 },
      lane: 'mid',
      color: 0x5ce6d8,
    });
    expect(fxCounts.fillTriangle).toBeGreaterThan(0);
    expect(fxCounts.fillPath).toBe(0);

    fxCounts.fillPath = 0;
    fxCounts.fillTriangle = 0;
    renderer.render(view, [], 1 / 60, null, {
      kind: 'support_lane',
      targetPos: { x: 1000, y: 740 },
      lane: 'right',
      color: 0xf2b84b,
    });
    expect(fxCounts.fillTriangle).toBeGreaterThan(0);
    expect(fxCounts.fillPath).toBe(0);
    expect(createdTexts.length).toBe(baselineTexts);

    renderer.destroy();
  });

  it('renders Lanternkeeper 3-beat R rescue VFX (sanctuary dome + arc, deflect/bloom ripples, and one-shot clutch-save callout)', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();
    const groundCounts = createdGraphics[1].__counts as { fillPath: number; strokePath: number };
    const unitCounts = createdGraphics[2].__counts as { fillPath: number; strokePath: number };

    const world = new SimWorld({
      seed: 45209,
      mode: 'standard_three_lane',
      heroIds: ['lanternkeeper', 'tidebreaker', 'windplume'],
    });
    const baseView: SimWorldView = world.getWorldView();
    const playerHero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Baseline render without invulnerable status
    unitCounts.strokePath = 0;
    renderer.render(baseView, [], 1 / 60, null);
    const baselineUnitStrokes = unitCounts.strokePath;
    const baselineTextCount = createdTexts.length;

    // Beat 1: hero has invulnerable status + '长明庇护' zone -> sanctuary dome, countdown arc & ground ripple
    const invulnHero = {
      ...playerHero,
      statuses: [
        ...playerHero.statuses,
        { id: 'lantern_r_invuln_1', kind: 'invulnerable' as const, remainingTicks: 120, magnitude: 1, sourceId: playerHero.id },
      ],
    };
    const beat1View: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => (u.id === playerHero.id ? invulnHero : u)),
      zones: [
        {
          id: 8101,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 50,
          remainingTicks: 24,
          totalTicks: 24,
          color: 0xfff3b0,
          isDangerToPlayer: false,
          label: '长明庇护',
        },
      ],
    };
    unitCounts.strokePath = 0;
    groundCounts.strokePath = 0;
    renderer.render(beat1View, [], 1 / 60, null);
    expect(unitCounts.strokePath).toBeGreaterThan(baselineUnitStrokes + 3);
    expect(groundCounts.strokePath).toBeGreaterThan(0);
    expect(createdTexts.length).toBe(baselineTextCount);

    // Beat 2: '长明抵挡' + '绝境救下' -> spawns bold '★ 绝境救下!' exactly ONCE per zone id
    const beat2View: SimWorldView = {
      ...beat1View,
      zones: [
        {
          id: 8102,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 44,
          remainingTicks: 14,
          totalTicks: 14,
          color: 0xfdba74,
          isDangerToPlayer: false,
          label: '长明抵挡',
        },
        {
          id: 8103,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 60,
          remainingTicks: 26,
          totalTicks: 26,
          color: 0xfff3b0,
          isDangerToPlayer: false,
          label: '绝境救下',
        },
      ],
    };
    for (const t of poolTexts) {
      t.setTextCalls = 0;
    }
    renderer.render(beat2View, [], 1 / 60, null);
    const clutchSlotsAfterFirst = poolTexts.filter((t) => t.text === '★ 绝境救下!');
    expect(clutchSlotsAfterFirst.length).toBe(1);
    const clutchSetCallsFirst = clutchSlotsAfterFirst[0].setTextCalls;

    // Next frame with same '绝境救下' zone id still active -> must NOT respawn duplicate callout
    renderer.render(beat2View, [], 1 / 60, null);
    expect(poolTexts.filter((t) => t.text === '★ 绝境救下!').length).toBe(1);
    expect(clutchSlotsAfterFirst[0].setTextCalls).toBe(clutchSetCallsFirst);

    // Beat 3: '长明绽放' + major ally heal (+240) -> renders bloom ripple and urgent '+240' emerald heal text
    const beat3View: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 8104,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 64,
          remainingTicks: 28,
          totalTicks: 28,
          color: 0xfff3b0,
          isDangerToPlayer: false,
          label: '长明绽放',
        },
      ],
    };
    const bloomHealEvent: SimEvent = {
      type: 'heal',
      tick: 320,
      sourceId: playerHero.id,
      targetId: playerHero.id,
      amount: 240,
      pos: { x: playerHero.pos.x, y: playerHero.pos.y },
    };
    renderer.render(beat3View, [bloomHealEvent], 1 / 60, null);
    expect(poolTexts.some((t) => t.text === '+240')).toBe(true);
    expect(createdTexts.length).toBe(baselineTextCount);

    renderer.destroy();
  });

  it('[Audit6 R6-BUG-5] does NOT fire stale onset callout text when panning onto an off-screen zone seconds after spawn', () => {
    const { scene, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();

    const world = new SimWorld({
      seed: 46051,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView: SimWorldView = world.getWorldView();

    // Camera looks far south (scrollY = 1200) while a 4s '塔基蚀弱' zone spawns far north at (200, 120)
    scene.cameras.main.scrollY = 1200;
    const offscreenHexView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9201,
          team: 'enemy',
          sourceId: 5001,
          pos: { x: 200, y: 120 },
          radius: 48,
          remainingTicks: 240,
          totalTicks: 240,
          color: 0xb970ff,
          isDangerToPlayer: false,
          label: '塔基蚀弱',
        },
      ],
    };
    renderer.render(offscreenHexView, [], 1 / 60, null);
    expect(poolTexts.some((t) => t.text === '塔基蚀弱!')).toBe(false);

    // 3.3 seconds later (remainingTicks = 40), camera pans directly onto (200, 120) -> must NOT trigger late onset text
    scene.cameras.main.scrollY = 0;
    const pannedHexView: SimWorldView = {
      ...baseView,
      zones: [{ ...offscreenHexView.zones[0], remainingTicks: 40 }],
    };
    renderer.render(pannedHexView, [], 1 / 60, null);
    expect(poolTexts.some((t) => t.text === '塔基蚀弱!')).toBe(false);

    renderer.destroy();
  });

  it('renders Ironwall 5-zone heavy-tank VFX (Q refund callout, passive rock wave, octagonal R wall + Lv12 molten charge, tremor, and detonation callout)', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();
    const groundCounts = createdGraphics[1].__counts as { fillPath: number; strokePath: number };

    const world = new SimWorld({
      seed: 46101,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'lanternkeeper'],
    });
    const baseView: SimWorldView = world.getWorldView();
    const playerHero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Prime unit labels
    renderer.render(baseView, [], 1 / 60, null);
    const baselineTexts = createdTexts.length;

    // Q refund ('裂垣返冷') + Passive ('磐岩承压') -> spawns '★ 聚敌返35%CD!' once per zone id
    const qPassView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9301,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 138,
          remainingTicks: 18,
          totalTicks: 18,
          color: 0xf3d08a,
          isDangerToPlayer: false,
          label: '裂垣返冷',
        },
        {
          id: 9302,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 190,
          remainingTicks: 20,
          totalTicks: 20,
          color: 0xd9a05b,
          isDangerToPlayer: false,
          label: '磐岩承压',
        },
      ],
    };
    groundCounts.strokePath = 0;
    renderer.render(qPassView, [], 1 / 60, null);
    expect(groundCounts.strokePath).toBeGreaterThan(2);
    expect(poolTexts.filter((t) => t.text === '★ 聚敌返35%CD!').length).toBe(1);

    // Next frame with same zone id -> no duplicate callout
    renderer.render(qPassView, [], 1 / 60, null);
    expect(poolTexts.filter((t) => t.text === '★ 聚敌返35%CD!').length).toBe(1);

    // R Beat 1 & Beat 2: Lv12 '千钧封岳' (totalTicks=228, final 0.85s molten charge) + '千钧震波'
    const rActiveView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9303,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 300,
          remainingTicks: 36,
          totalTicks: 228,
          color: 0xd9a05b,
          isDangerToPlayer: false,
          label: '千钧封岳',
        },
        {
          id: 9304,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 300,
          remainingTicks: 10,
          totalTicks: 12,
          color: 0xd9a05b,
          isDangerToPlayer: false,
          label: '千钧震波',
        },
      ],
    };
    groundCounts.strokePath = 0;
    renderer.render(rActiveView, [], 1 / 60, null);
    // Octagon + bevel + 8 corner pillars + countdown arc + tremor rings
    expect(groundCounts.strokePath).toBeGreaterThanOrEqual(12);

    // R Beat 3: '千钧引爆' -> spawns '★ 千钧引爆!' once per zone id with zero extra Text allocations
    const rDetonateView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9305,
          team: 'ally',
          sourceId: playerHero.id,
          pos: { x: playerHero.pos.x, y: playerHero.pos.y },
          radius: 300,
          remainingTicks: 22,
          totalTicks: 22,
          color: 0xf3d08a,
          isDangerToPlayer: false,
          label: '千钧引爆',
        },
      ],
    };
    renderer.render(rDetonateView, [], 1 / 60, null);
    expect(poolTexts.filter((t) => t.text === '★ 千钧引爆!').length).toBe(1);
    expect(createdTexts.length).toBe(baselineTexts);

    renderer.destroy();
  });

  it('[Audit7 R7-BUG-5] eliminates per-frame Earcut circle/ellipse/arc calls on structures/heroes/compass and destroys removed Boss/Beast unitLabels', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    // Zoom camera to cover the whole battlefield so Beacon, all 9 towers, all 3 heroes, Boss, Beast & compass draw
    scene.cameras.main.scrollY = 0;
    scene.cameras.main.width = 1600;
    scene.cameras.main.height = 1900;
    const renderer = new BattlefieldRenderer(scene as never);

    const world = new SimWorld({
      seed: 7205,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'lanternkeeper'],
    });
    const baseView = world.getWorldView();
    const playerHero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Add a live Boss (id 9501), live Beast (id 9502), and a leaking enemy near Left lane to trigger crisis compass
    const bossUnit = {
      ...playerHero,
      id: 9501,
      kind: 'boss' as const,
      team: 'enemy' as const,
      isPlayer: false,
      bossId: 'boss_ironmaw',
      lane: 'mid' as const,
      pos: { x: 600, y: 480 },
      radius: 34,
      name: '噬垒铁颚',
      statuses: [],
    };
    const beastUnit = {
      ...playerHero,
      id: 9502,
      kind: 'beast' as const,
      team: 'neutral' as const,
      isPlayer: false,
      bossId: 'beast_star_stag',
      lane: null,
      pos: { x: 400, y: 830 },
      radius: 26,
      name: '星角夜鹿',
      statuses: [],
    };
    const leakingEnemy = {
      ...playerHero,
      id: 9503,
      kind: 'minion' as const,
      team: 'enemy' as const,
      isPlayer: false,
      lane: 'left' as const,
      pos: { x: 200, y: 1200 },
      radius: 13,
      name: '夜潮兵',
      statuses: [],
    };

    const viewWithBossAndBeast: SimWorldView = {
      ...baseView,
      phase: 'wave',
      units: [
        ...baseView.units.map((u) =>
          u.id === playerHero.id
            ? {
                ...u,
                shield: 120,
                statuses: [
                  { id: 'haste1', kind: 'haste' as const, sourceId: u.id, remainingTicks: 60, magnitude: 0.25 },
                ],
              }
            : u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer'
              ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 2 }
              : u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer'
                ? { ...u, shield: 200 }
                : u,
        ),
        bossUnit,
        beastUnit,
        leakingEnemy,
      ],
    };

    // Reset per-frame graphics Earcut counters AFTER constructor static terrain draw
    const getTotalEarcutCalls = () =>
      createdGraphics.reduce(
        (sum, g) => sum + ((g.__counts as { earcutCalls: number }).earcutCalls ?? 0),
        0,
      );
    for (const g of createdGraphics) {
      (g.__counts as { earcutCalls: number }).earcutCalls = 0;
    }

    renderer.render(viewWithBossAndBeast, [], 1 / 60, null);
    expect(getTotalEarcutCalls()).toBe(0);

    // Boss & Beast labels were created; once Boss & Beast are removed from view.units, their Phaser.Text labels MUST be destroyed!
    const bossLabel = createdTexts.find((t) => t.text.includes('噬垒铁颚'));
    const beastLabel = createdTexts.find((t) => t.text.includes('星角夜鹿'));
    expect(bossLabel).toBeDefined();
    expect(beastLabel).toBeDefined();
    expect(bossLabel!.destroyed).toBe(false);
    expect(beastLabel!.destroyed).toBe(false);

    const viewAfterRemoval: SimWorldView = {
      ...baseView,
      phase: 'wave',
    };
    renderer.render(viewAfterRemoval, [], 1 / 60, null);
    expect(bossLabel!.destroyed).toBe(true);
    expect(beastLabel!.destroyed).toBe(true);

    renderer.destroy();
  });

  it('renders Windplume restrained 4th-arrow micro-strip/bow-tip broadhead and 3 zones with zero Earcut calls and zero ready-state text spam', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();
    const groundCounts = createdGraphics[1].__counts as {
      fillPath: number;
      strokePath: number;
      lineBetween: number;
      earcutCalls: number;
    };
    const unitCounts = createdGraphics[2].__counts as {
      fillPath: number;
      fillTriangle: number;
      strokePath: number;
      earcutCalls: number;
    };
    const fxCounts = createdGraphics[3].__counts as { fillPath: number; strokePath: number; earcutCalls: number };

    const world = new SimWorld({
      seed: 7301,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'starspark', 'tidebreaker'],
    });
    const baseView = world.getWorldView();
    const windplume = baseView.units.find((u) => u.heroId === 'windplume')!;
    scene.cameras.main.scrollX = Math.max(0, windplume.pos.x - 640);
    scene.cameras.main.scrollY = Math.max(0, windplume.pos.y - 360);

    // Baseline render without Windplume hints
    renderer.render(baseView, [], 1 / 60, null);
    const baselineTexts = createdTexts.length;
    const resetEarcut = () => {
      for (const g of createdGraphics) {
        (g.__counts as { earcutCalls: number }).earcutCalls = 0;
      }
    };
    const totalEarcut = () =>
      createdGraphics.reduce((sum, g) => sum + ((g.__counts as { earcutCalls: number }).earcutCalls ?? 0), 0);

    // Ready state: micro 4-pip strip + bow-tip emerald broadhead -> ZERO floating text, ZERO Earcut
    resetEarcut();
    unitCounts.fillPath = 0;
    unitCounts.fillTriangle = 0;
    for (const t of poolTexts) {
      t.setTextCalls = 0;
    }
    const readyHints = {
      windplumeByUnitId: new Map([[windplume.id, { shotsUntilPiercing: 1, nextShotIsPiercing: true }]]),
    };
    renderer.render(baseView, [], 1 / 60, null, null, readyHints);
    expect(totalEarcut()).toBe(0);
    expect(unitCounts.fillTriangle).toBeGreaterThan(0);
    expect(unitCounts.fillPath).toBe(0);
    expect(poolTexts.every((t) => t.setTextCalls === 0)).toBe(true);

    // '贯风穿刺' + '长风远狙' + '顺风加速带' zones -> zero Earcut, one-shot '★ 远狙+20%!', NO callout on '贯风穿刺'
    const zonesView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9601,
          team: 'ally',
          sourceId: windplume.id,
          pos: { x: windplume.pos.x, y: windplume.pos.y - 40 },
          radius: 56,
          remainingTicks: 14,
          totalTicks: 14,
          color: 0x6ee7b7,
          isDangerToPlayer: false,
          label: '贯风穿刺',
        },
        {
          id: 9602,
          team: 'ally',
          sourceId: windplume.id,
          pos: { x: windplume.pos.x + 80, y: windplume.pos.y - 120 },
          radius: 42,
          remainingTicks: 18,
          totalTicks: 18,
          color: 0xbbf7d0,
          isDangerToPlayer: false,
          label: '长风远狙',
        },
        {
          id: 9603,
          team: 'ally',
          sourceId: windplume.id,
          pos: { x: windplume.pos.x, y: windplume.pos.y },
          radius: 150,
          remainingTicks: 240,
          totalTicks: 240,
          color: 0x86efac,
          isDangerToPlayer: false,
          label: '顺风加速带',
        },
      ],
    };
    resetEarcut();
    groundCounts.strokePath = 0;
    groundCounts.lineBetween = 0;
    fxCounts.strokePath = 0;
    renderer.render(zonesView, [], 1 / 60, null, null, readyHints);
    expect(totalEarcut()).toBe(0);
    expect(groundCounts.strokePath + groundCounts.lineBetween).toBeGreaterThan(0);
    expect(fxCounts.strokePath).toBeGreaterThan(0);
    const snipeTexts = poolTexts.filter((t) => t.text === '★ 远狙+20%!');
    expect(snipeTexts.length).toBe(1);
    const firstSnipeSetCalls = snipeTexts[0].setTextCalls;

    // Second frame with same zone ids -> no duplicate callout and no extra Phaser.Text allocations
    renderer.render(zonesView, [], 1 / 60, null, null, readyHints);
    expect(snipeTexts[0].setTextCalls).toBe(firstSnipeSetCalls);
    expect(createdTexts.length).toBe(baselineTexts);

    renderer.destroy();
  });

  it('renders Starspark meteor telegraph, scorched crater, and ember-chain VFX with zero Earcut calls and one-shot chain callout', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();
    const groundCounts = createdGraphics[1].__counts as {
      strokePath: number;
      lineBetween: number;
      fillTriangle: number;
      earcutCalls: number;
    };
    const fxCounts = createdGraphics[3].__counts as { strokePath: number; earcutCalls: number };

    const world = new SimWorld({
      seed: 7302,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'windplume', 'tidebreaker'],
    });
    const baseView = world.getWorldView();
    const starspark = baseView.units.find((u) => u.heroId === 'starspark')!;
    scene.cameras.main.scrollX = Math.max(0, starspark.pos.x - 640);
    scene.cameras.main.scrollY = Math.max(0, starspark.pos.y - 360);

    renderer.render(baseView, [], 1 / 60, null);
    const baselineTexts = createdTexts.length;
    const resetEarcut = () => {
      for (const g of createdGraphics) {
        (g.__counts as { earcutCalls: number }).earcutCalls = 0;
      }
    };
    const totalEarcut = () =>
      createdGraphics.reduce((sum, g) => sum + ((g.__counts as { earcutCalls: number }).earcutCalls ?? 0), 0);

    const starsparkZonesView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9701,
          team: 'ally',
          sourceId: starspark.id,
          pos: { x: starspark.pos.x, y: starspark.pos.y - 100 },
          radius: 195,
          remainingTicks: 30,
          totalTicks: 60,
          color: 0xf5c443,
          isDangerToPlayer: false,
          label: '陨星预警',
        },
        {
          id: 9702,
          team: 'ally',
          sourceId: starspark.id,
          pos: { x: starspark.pos.x + 120, y: starspark.pos.y - 80 },
          radius: 110,
          remainingTicks: 15,
          totalTicks: 30,
          color: 0xfef08a,
          isDangerToPlayer: false,
          label: '小星陨预警',
        },
        {
          id: 9703,
          team: 'ally',
          sourceId: starspark.id,
          pos: { x: starspark.pos.x - 100, y: starspark.pos.y - 60 },
          radius: 195,
          remainingTicks: 120,
          totalTicks: 180,
          color: 0xf5c443,
          isDangerToPlayer: false,
          dps: 32,
          label: '陨星焦坑',
        },
        {
          id: 9704,
          team: 'ally',
          sourceId: starspark.id,
          pos: { x: starspark.pos.x + 40, y: starspark.pos.y - 40 },
          radius: 140,
          remainingTicks: 14,
          totalTicks: 16,
          color: 0xfef08a,
          isDangerToPlayer: false,
          label: '余烬星链',
        },
      ],
    };

    resetEarcut();
    groundCounts.strokePath = 0;
    fxCounts.strokePath = 0;
    renderer.render(starsparkZonesView, [], 1 / 60, null);
    expect(totalEarcut()).toBe(0);
    expect(groundCounts.strokePath).toBeGreaterThanOrEqual(8);
    expect(fxCounts.strokePath).toBeGreaterThan(0);

    const chainTexts = poolTexts.filter((t) => t.text === '★ 余烬连锁!');
    expect(chainTexts.length).toBe(1);
    const firstCalls = chainTexts[0].setTextCalls;

    // Second frame with same zone ids -> no duplicate callout, zero extra Text objects
    renderer.render(starsparkZonesView, [], 1 / 60, null);
    expect(chainTexts[0].setTextCalls).toBe(firstCalls);
    expect(createdTexts.length).toBe(baselineTexts);

    renderer.destroy();
  });

  it('renders Tidebreaker execute, recoil, shield-shatter, and lane cleave VFX with zero Earcut calls and one-shot callouts', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();
    const groundCounts = createdGraphics[1].__counts as {
      strokePath: number;
      lineBetween: number;
      fillTriangle: number;
      earcutCalls: number;
    };
    const fxCounts = createdGraphics[3].__counts as { strokePath: number; earcutCalls: number };

    const world = new SimWorld({
      seed: 7303,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'windplume', 'starspark'],
    });
    const baseView = world.getWorldView();
    const tidebreaker = baseView.units.find((u) => u.heroId === 'tidebreaker')!;
    scene.cameras.main.scrollX = Math.max(0, tidebreaker.pos.x - 640);
    scene.cameras.main.scrollY = Math.max(0, tidebreaker.pos.y - 360);

    renderer.render(baseView, [], 1 / 60, null);
    const baselineTexts = createdTexts.length;
    const resetEarcut = () => {
      for (const g of createdGraphics) {
        (g.__counts as { earcutCalls: number }).earcutCalls = 0;
      }
    };
    const totalEarcut = () =>
      createdGraphics.reduce((sum, g) => sum + ((g.__counts as { earcutCalls: number }).earcutCalls ?? 0), 0);

    const tideZonesView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9801,
          team: 'ally',
          sourceId: tidebreaker.id,
          pos: { x: tidebreaker.pos.x, y: tidebreaker.pos.y - 30 },
          radius: 145,
          remainingTicks: 14,
          totalTicks: 14,
          color: 0xf2b84b,
          isDangerToPlayer: false,
          label: '破浪斩杀',
        },
        {
          id: 9802,
          team: 'ally',
          sourceId: tidebreaker.id,
          pos: { x: tidebreaker.pos.x, y: tidebreaker.pos.y },
          radius: 190,
          remainingTicks: 18,
          totalTicks: 18,
          color: 0xe67e22,
          isDangerToPlayer: false,
          label: '饮潮反震',
        },
        {
          id: 9803,
          team: 'ally',
          sourceId: tidebreaker.id,
          pos: { x: tidebreaker.pos.x + 60, y: tidebreaker.pos.y - 110 },
          radius: 64,
          remainingTicks: 16,
          totalTicks: 16,
          color: 0xffba7a,
          isDangerToPlayer: false,
          label: '断潮破盾',
        },
        {
          id: 9804,
          team: 'ally',
          sourceId: tidebreaker.id,
          pos: { x: tidebreaker.pos.x, y: tidebreaker.pos.y - 180 },
          radius: 84,
          remainingTicks: 18,
          totalTicks: 20,
          color: 0xe67e22,
          isDangerToPlayer: false,
          label: '沧海一断',
        },
      ],
    };

    resetEarcut();
    groundCounts.strokePath = 0;
    groundCounts.lineBetween = 0;
    groundCounts.fillTriangle = 0;
    fxCounts.strokePath = 0;
    renderer.render(tideZonesView, [], 1 / 60, null);
    expect(totalEarcut()).toBe(0);
    expect(groundCounts.strokePath + groundCounts.lineBetween).toBeGreaterThanOrEqual(2);
    expect(groundCounts.fillTriangle).toBeGreaterThanOrEqual(24);
    expect(fxCounts.strokePath).toBeGreaterThanOrEqual(4);

    const execTexts = poolTexts.filter((t) => t.text === '★ 破浪斩杀!');
    const recoilTexts = poolTexts.filter((t) => t.text === '★ 饮潮反震!');
    const shatterTexts = poolTexts.filter((t) => t.text === '★ 断潮破盾!');
    expect(execTexts.length).toBe(1);
    expect(recoilTexts.length).toBe(1);
    expect(shatterTexts.length).toBe(1);
    const execCalls = execTexts[0].setTextCalls;
    const recoilCalls = recoilTexts[0].setTextCalls;
    const shatterCalls = shatterTexts[0].setTextCalls;

    // Second frame with same zone ids -> no duplicate callouts and zero extra Phaser.Text allocations
    renderer.render(tideZonesView, [], 1 / 60, null);
    expect(execTexts[0].setTextCalls).toBe(execCalls);
    expect(recoilTexts[0].setTextCalls).toBe(recoilCalls);
    expect(shatterTexts[0].setTextCalls).toBe(shatterCalls);
    expect(createdTexts.length).toBe(baselineTexts);

    renderer.destroy();
  });

  it('merges same-target damage within 0.30s, fans clustered AoE damage outward with zero overlap, and deduplicates nearby ember-chain callouts', () => {
    const { scene, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice(0, 28);

    const world = new SimWorld({
      seed: 7309,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'starspark', 'tidebreaker'],
    });
    const baseView = world.getWorldView();
    const playerId = baseView.playerHeroId;
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;

    // 1. Same-target hits within 0.30s merge into one number while preserving fanned flank position
    const hit1: SimEvent = {
      type: 'damage',
      tick: 10,
      sourceId: playerId,
      targetId: 9901,
      amount: 140,
      damageType: 'physical',
      blocked: 0,
      pos: { x: 600, y: 420 },
    };
    renderer.render(baseView, [hit1], 1 / 60, null);
    const firstSlot = poolTexts.find((t) => t.visible && t.text === '-140')!;
    expect(firstSlot).toBeDefined();
    // Flanked laterally off the target center so enemy silhouette remains unobstructed
    expect(Math.abs(firstSlot.x - 600)).toBeGreaterThanOrEqual(34);

    // Advance 0.20s (< 0.30s) and land a second hit on the SAME target -> merges into '-320'
    for (let f = 0; f < 12; f++) {
      renderer.render(baseView, [], 1 / 60, null);
    }
    const hit2: SimEvent = { ...hit1, tick: 22, amount: 180 };
    renderer.render(baseView, [hit2], 1 / 60, null);
    const mergedSlots = poolTexts.filter((t) => t.visible && t.text === '-320');
    expect(mergedSlots).toHaveLength(1);
    expect(Math.abs(mergedSlots[0].x - 600)).toBeGreaterThanOrEqual(34);

    // Advance 0.35s (> 0.30s) and land another hit -> spawns a fresh separate slot instead of merging
    for (let f = 0; f < 22; f++) {
      renderer.render(baseView, [], 1 / 60, null);
    }
    const hit3: SimEvent = { ...hit1, tick: 44, amount: 95 };
    renderer.render(baseView, [hit3], 1 / 60, null);
    expect(poolTexts.some((t) => t.visible && t.text === '-95')).toBe(true);

    // Let previous texts expire cleanly
    for (let f = 0; f < 60; f++) {
      renderer.render(baseView, [], 1 / 60, null);
    }

    // 2. Simultaneous AoE on 6 tightly clustered enemies fans outward to BOTH sides with zero bounding-box overlap
    const aoeEvents: SimEvent[] = [0, 1, 2, 3, 4, 5].map((i) => ({
      type: 'damage',
      tick: 120,
      sourceId: playerId,
      targetId: 9950 + i,
      amount: 150 + i * 40,
      damageType: 'physical',
      blocked: 0,
      pos: { x: 590 + (i % 3) * 14, y: 410 + Math.floor(i / 3) * 12 },
    }));
    renderer.render(baseView, aoeEvents, 1 / 60, null);
    expect(poolTexts.filter((t) => t.visible && t.text.startsWith('-'))).toHaveLength(3);
    renderer.render(baseView, [], 1 / 60, null);
    const activeDamage = poolTexts.filter((t) => t.visible && t.text.startsWith('-'));
    expect(activeDamage.length).toBe(6);
    expect(activeDamage.some((t) => t.x < 575)).toBe(true);
    expect(activeDamage.some((t) => t.x > 625)).toBe(true);
    for (let i = 0; i < activeDamage.length; i++) {
      for (let j = i + 1; j < activeDamage.length; j++) {
        const dx = Math.abs(activeDamage[i].x - activeDamage[j].x);
        const dy = Math.abs(activeDamage[i].y - activeDamage[j].y);
        expect(dx >= 50 || dy >= 20).toBe(true);
      }
    }

    // 3. Simultaneous nearby '余烬星链' zones dedup to ONE '★ 余烬连锁!' callout within 0.25s / 140px
    const multiChainView: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9971,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 590, y: 410 },
          radius: 140,
          remainingTicks: 16,
          totalTicks: 16,
          color: 0xfef08a,
          isDangerToPlayer: false,
          label: '余烬星链',
        },
        {
          id: 9972,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 615, y: 420 },
          radius: 140,
          remainingTicks: 16,
          totalTicks: 16,
          color: 0xfef08a,
          isDangerToPlayer: false,
          label: '余烬星链',
        },
      ],
    };
    renderer.render(multiChainView, [], 1 / 60, null);
    expect(poolTexts.filter((t) => t.visible && t.text === '★ 余烬连锁!')).toHaveLength(1);

    // 4. Real clustered enemy units in view.units keep ALL AoE damage numbers strictly outside [packMinX, packMaxX]
    for (let f = 0; f < 90; f++) {
      renderer.render(baseView, [], 1 / 60, null);
    }
    const heroProto = baseView.units.find((u) => u.kind === 'hero')!;
    const packEnemies = [560, 585, 610, 640].map((ex, idx) => ({
      ...heroProto,
      id: 9980 + idx,
      kind: 'minion' as const,
      team: 'enemy' as const,
      isPlayer: false,
      lane: 'mid' as const,
      pos: { x: ex, y: 420 + (idx % 2) * 18 },
      radius: 14,
      statuses: [],
    }));
    const packView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, ...packEnemies],
    };
    const packEvents: SimEvent[] = packEnemies.map((e, idx) => ({
      type: 'damage',
      tick: 240,
      sourceId: playerId,
      targetId: e.id,
      amount: 210 + idx * 35,
      damageType: 'physical',
      blocked: 0,
      pos: { x: e.pos.x, y: e.pos.y },
    }));
    renderer.render(packView, packEvents, 1 / 60, null);
    expect(poolTexts.filter((t) => t.visible && t.text.startsWith('-'))).toHaveLength(3);
    renderer.render(packView, [], 1 / 60, null);
    const packDamageTexts = poolTexts.filter((t) => t.visible && t.text.startsWith('-'));
    expect(packDamageTexts).toHaveLength(4);
    for (const dt of packDamageTexts) {
      // Must flank strictly outside the enemy pack [560..640], never inward across neighboring enemies!
      expect(dt.x <= 540 || dt.x >= 660).toBe(true);
    }

    renderer.destroy();
  });

  it('renders Duskbell ancient bell silhouette and all 6 bronze-jade skill zones with zero earcut calls and deduplicated callouts', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as unknown as Phaser.Scene);
    const world = new SimWorld({
      seed: 20261201,
      mode: 'standard_three_lane',
      heroIds: ['duskbell', 'windplume', 'starspark'],
    });
    const baseView = world.getWorldView();
    const playerId = baseView.playerHeroId;
    const duskbellUnits = baseView.units.map((u) =>
      u.id === playerId
        ? {
            ...u,
            heroId: 'duskbell' as const,
            silhouette: 'bell' as const,
            accentColor: 0x2dd4bf,
            pos: { x: 600, y: 480 },
          }
        : u,
    );

    const viewWithDuskbellZones: SimWorldView = {
      ...baseView,
      units: duskbellUnits,
      zones: [
        {
          id: 9801,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 600, y: 450 },
          radius: 175,
          remainingTicks: 18,
          totalTicks: 20,
          color: 0x99f6e4,
          isDangerToPlayer: false,
          label: '余韵镇魂',
        },
        {
          id: 9802,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 600, y: 400 },
          radius: 135,
          remainingTicks: 16,
          totalTicks: 20,
          color: 0x2dd4bf,
          isDangerToPlayer: false,
          label: '鸣铎震波',
        },
        {
          id: 9803,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 600, y: 480 },
          radius: 260,
          remainingTicks: 20,
          totalTicks: 24,
          color: 0x99f6e4,
          isDangerToPlayer: false,
          label: '青钟护垣',
        },
        {
          id: 9804,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 600, y: 380 },
          radius: 150,
          remainingTicks: 18,
          totalTicks: 22,
          color: 0x2dd4bf,
          isDangerToPlayer: false,
          label: '定音镇魂',
        },
        {
          id: 9805,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 600, y: 420 },
          radius: 230,
          remainingTicks: 225,
          totalTicks: 240,
          color: 0x2dd4bf,
          isDangerToPlayer: false,
          label: '镇垣结界',
        },
        {
          id: 9806,
          team: 'ally',
          sourceId: playerId,
          pos: { x: 600, y: 420 },
          radius: 230,
          remainingTicks: 20,
          totalTicks: 22,
          color: 0x99f6e4,
          isDangerToPlayer: false,
          label: '巨钟镇岳',
        },
      ],
    };

    renderer.render(viewWithDuskbellZones, [], 1 / 60, null);
    renderer.render(viewWithDuskbellZones, [], 1 / 60, null);

    let totalEarcut = 0;
    let totalFill = 0;
    let totalStroke = 0;
    for (const g of createdGraphics) {
      const counts = g.__counts as {
        fillPath: number;
        fillTriangle: number;
        strokePath: number;
        earcutCalls: number;
      };
      totalEarcut += counts.earcutCalls;
      totalFill += counts.fillTriangle;
      totalStroke += counts.strokePath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFill).toBeGreaterThan(20);
    expect(totalStroke).toBeGreaterThan(20);

    const visibleCallouts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(visibleCallouts.filter((txt) => txt === '★ 定音沉默!')).toHaveLength(1);
    expect(visibleCallouts.filter((txt) => txt === '★ 巨钟镇岳!')).toHaveLength(1);

    renderer.destroy();
  });

  it('renders Twin-Flank Astral Altar (twin_altar) stone dais, live control rings, and altar capture zones with zero earcut calls', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as unknown as Phaser.Scene);
    const world = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'windplume', 'starspark'],
    });
    const baseView = world.getWorldView();
    const altar = world.getAltarView()!;
    const withAltarZones: SimWorldView = {
      ...baseView,
      zones: [
        {
          id: 9851,
          team: 'ally',
          sourceId: baseView.beaconId,
          pos: { x: 600, y: 820 },
          radius: 148,
          remainingTicks: 30,
          totalTicks: 36,
          color: 0x3de09a,
          isDangerToPlayer: false,
          label: '星坛共鸣',
        },
        {
          id: 9852,
          team: 'ally',
          sourceId: baseView.beaconId,
          pos: { x: 200, y: 740 },
          radius: 54,
          remainingTicks: 15,
          totalTicks: 18,
          color: 0x6ee7b7,
          isDangerToPlayer: false,
          label: '星坛天矛',
        },
        {
          id: 9853,
          team: 'enemy',
          sourceId: baseView.beaconId,
          pos: { x: 600, y: 820 },
          radius: 148,
          remainingTicks: 30,
          totalTicks: 36,
          color: 0xff3b5c,
          isDangerToPlayer: true,
          label: '夜潮蚀坛',
        },
      ],
    };

    renderer.render(withAltarZones, [], 1 / 60, null, null, null, {
      ...altar,
      active: true,
      control: 65,
      contested: false,
    });
    renderer.render(withAltarZones, [], 1 / 60, null, null, null, {
      ...altar,
      active: true,
      owner: 'ally',
      control: 100,
      buffRemainingTicks: 900,
      buffTotalTicks: 1680,
    });

    let totalEarcut = 0;
    for (const g of createdGraphics) {
      const counts = g.__counts as { earcutCalls: number };
      totalEarcut += counts.earcutCalls;
    }
    expect(totalEarcut).toBe(0);
    const visibleCallouts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(visibleCallouts).toContain('★ 星坛共鸣!');
    expect(visibleCallouts).toContain('⚠ 星坛失守!');

    renderer.destroy();
  });

  it('renders prep-phase primary-assault rift, boss, beast, and twin-altar world beacons with zero earcut and hides/cleans them outside prep', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as unknown as Phaser.Scene);

    // 1. Standard three-lane W1 prep -> amber-gold primary rift beacon
    const world = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const prepView = world.getWorldView();
    const w1Intel = world.getUpcomingWaveIntel()!;
    expect(prepView.phase).toBe('prep');
    expect(w1Intel).not.toBeNull();

    renderer.render(prepView, [], 1 / 60, null, null, null, null, w1Intel);
    let visible = createdTexts.filter((t) => t.visible);
    const riftLabel = visible.find((t) => t.text === '✦ 第1波 主攻裂隙');
    expect(riftLabel).toBeDefined();
    expect(riftLabel?.style.color).toBe('#ffe29a');

    // 2. Boss wave (W5) + Beast wave (W6) + Twin-Altar W2 prep beacons
    const bossIntel = {
      ...w1Intel,
      wave: 5,
      boss: {
        id: 'ironjaw',
        name: '铁颚裂隙督军',
        title: '破城督军',
        lane: w1Intel.primaryLane,
      },
      beast: {
        id: 'horned_stag',
        name: '幽林角兽',
        lairName: '西林地',
        pos: { x: 400, y: 840 },
      },
    };
    renderer.render(prepView, [], 1 / 60, null, null, null, null, bossIntel);
    visible = createdTexts.filter((t) => t.visible);
    const bossLabel = visible.find((t) => t.text === '✦ 第5波 首领将临 · 铁颚裂隙督军');
    expect(bossLabel).toBeDefined();
    expect(bossLabel?.style.color).toBe('#f0cbff');
    const beastLabel = visible.find((t) => t.text === '✦ 夜幕巨兽将醒 · 幽林角兽');
    expect(beastLabel).toBeDefined();
    expect(beastLabel?.style.color).toBe('#8ff5db');

    // 3. Twin-Altar W2 prep -> central altar contest anticipation beacon (when altar not yet active)
    const twinWorld = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
    });
    const twinView = twinWorld.getWorldView();
    const twinAltar = twinWorld.getAltarView()!;
    const twinBaseIntel = twinWorld.getUpcomingWaveIntel()!;
    expect(twinBaseIntel).not.toBeNull();
    const twinW2Intel = {
      ...twinBaseIntel,
      wave: 2,
      altarContestActive: true,
      altarDoubleWave: false,
    };
    renderer.render(twinView, [], 1 / 60, null, null, null, { ...twinAltar, active: false }, twinW2Intel);
    visible = createdTexts.filter((t) => t.visible);
    expect(visible.some((t) => t.text === '✦ 第2波 主攻裂隙')).toBe(true);
    expect(visible.some((t) => t.text === '✦ 第2波 星坛开争')).toBe(true);

    // 4. Stale inactive primaryLane ('mid' on twin_altar) must not light up a phantom rift label
    renderer.render(
      twinView,
      [],
      1 / 60,
      null,
      null,
      null,
      { ...twinAltar, active: false },
      { ...twinW2Intel, primaryLane: 'mid' },
    );
    expect(createdTexts.filter((t) => t.visible && t.text.includes('主攻裂隙'))).toHaveLength(0);

    // 5. Phase transition to 'wave' hides all prep labels cleanly
    renderer.render({ ...twinView, phase: 'wave' }, [], 1 / 60, null, null, null, twinAltar, twinW2Intel);
    expect(createdTexts.filter((t) => t.visible && t.text.startsWith('✦'))).toHaveLength(0);

    // 6. Zero earcut calls across all graphics layers
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      const counts = g.__counts as { earcutCalls: number };
      totalEarcut += counts.earcutCalls;
    }
    expect(totalEarcut).toBe(0);

    // 7. reset() & destroy() destroy all prep labels cleanly
    const prepTexts = createdTexts.filter((t) => t.text.startsWith('✦'));
    expect(prepTexts.length).toBeGreaterThanOrEqual(3);
    renderer.reset();
    for (const t of prepTexts) {
      expect(t.destroyed).toBe(true);
    }

    renderer.render(prepView, [], 1 / 60, null, null, null, null, w1Intel);
    const rebuiltPrepText = createdTexts.find((t) => !t.destroyed && t.text === '✦ 第1波 主攻裂隙');
    expect(rebuiltPrepText).toBeDefined();
    renderer.destroy();
    expect(rebuiltPrepText?.destroyed).toBe(true);
  });

  it('spawns zero-earcut masonry rings and floating callouts on confirmed tower repair (single & batch) and upgrade without false positives', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as unknown as Phaser.Scene);
    const world = new SimWorld({
      seed: 20261206,
      mode: 'standard_three_lane',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const leftOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    const rightOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'right' && u.towerTier === 'outer',
    )!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;

    // 1. Frame 0 primes previous tower snapshots with damaged left & right outer towers — zero repair/upgrade callouts
    const damagedView: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => {
        if (u.id === leftOuter.id) return { ...u, hp: u.maxHp - 500 };
        if (u.id === rightOuter.id) return { ...u, hp: u.maxHp - 180 };
        if (u.id === midOuter.id) return { ...u, alive: false, hp: 0 };
        return u;
      }),
    };
    renderer.render(damagedView, [], 1 / 60);
    expect(
      createdTexts.filter((t) => t.visible && (t.text.includes('修补') || t.text.includes('加固'))),
    ).toHaveLength(0);

    // 2. Non-tower gold_change & rebuild completion (prev.alive === false -> true) must NOT trigger repair/upgrade callouts
    const rebuiltMidView: SimWorldView = {
      ...damagedView,
      units: damagedView.units.map((u) =>
        u.id === midOuter.id ? { ...u, alive: true, hp: u.maxHp } : u,
      ),
    };
    const nonTowerEvents: SimEvent[] = [
      { type: 'gold_change', tick: 2, delta: -200, total: 300, reason: 'buy_item' },
      { type: 'gold_change', tick: 2, delta: 60, total: 360, reason: 'repair_tower' },
    ];
    renderer.render(rebuiltMidView, nonTowerEvents, 1 / 60);
    expect(
      createdTexts.filter((t) => t.visible && (t.text.includes('修补') || t.text.includes('加固'))),
    ).toHaveLength(0);

    // 3. Batch repair of 2 damaged towers in the same tick emits exact clamped heal callouts on both
    const batchRepairedView: SimWorldView = {
      ...rebuiltMidView,
      units: rebuiltMidView.units.map((u) => {
        if (u.id === leftOuter.id) return { ...u, hp: u.hp + 350 };
        if (u.id === rightOuter.id) return { ...u, hp: u.maxHp };
        return u;
      }),
    };
    const repairEvents: SimEvent[] = [
      { type: 'gold_change', tick: 3, delta: -60, total: 300, reason: 'repair_tower' },
      { type: 'gold_change', tick: 3, delta: -60, total: 240, reason: 'repair_tower' },
    ];
    renderer.render(batchRepairedView, repairEvents, 1 / 60);
    let visibleTexts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(visibleTexts).toContain('+350 修补');
    expect(visibleTexts).toContain('+180 修补');

    // 4. Tower upgrade emits ★ 加固 Lv.2 without duplicate +修补 text on the same upgraded tower
    const upgradedView: SimWorldView = {
      ...batchRepairedView,
      units: batchRepairedView.units.map((u) =>
        u.id === midOuter.id
          ? { ...u, towerLevel: 2, maxHp: u.maxHp + 450, hp: u.hp + 450 }
          : u,
      ),
    };
    const upgradeEvents: SimEvent[] = [
      { type: 'gold_change', tick: 4, delta: -120, total: 120, reason: 'upgrade_tower' },
      { type: 'gold_change', tick: 4, delta: -60, total: 60, reason: 'repair_tower' },
    ];
    renderer.render(upgradedView, upgradeEvents, 1 / 60);
    visibleTexts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(visibleTexts).toContain('★ 加固 Lv.2');
    expect(visibleTexts.filter((txt) => txt === '+450 修补')).toHaveLength(0);
    // Plinth-anchored living tower nameplates stay below tower base (avoiding hero nameplate collisions) & show Lv.2+
    const upgradedMidLabel = createdTexts.find(
      (t) => t.visible && t.text === `${midOuter.name} Lv.2`,
    );
    expect(upgradedMidLabel).toBeDefined();
    expect(upgradedMidLabel!.y).toBeGreaterThan(midOuter.pos.y + midOuter.radius);

    // 5. Real SimWorld.step() repair regression: suppresses duplicate generic '+350' heal text,
    //    preserves exact '+350 修补' even under same-tick tower damage, and never false-triggers on another tower's external heal
    renderer.reset();
    const liveWorld = new SimWorld({
      seed: 20261207,
      mode: 'standard_three_lane',
      heroIds: ['duskbell', 'ironwall', 'starspark'],
    });
    const rawUnits = (liveWorld as unknown as {
      units: Array<{ id: number; kind: string; team: string; lane: string | null; towerTier?: string; hp: number; maxHp: number; pos: { x: number; y: number } }>;
    }).units;
    const liveMidOuter = rawUnits.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const liveLeftOuter = rawUnits.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    liveMidOuter.hp = liveMidOuter.maxHp - 600;
    liveLeftOuter.hp = liveLeftOuter.maxHp - 400;

    // Position camera directly over mid outer tower so normal heal text WOULD render if not suppressed
    scene.cameras.main.scrollX = liveMidOuter.pos.x - scene.cameras.main.width * 0.5;
    scene.cameras.main.scrollY = liveMidOuter.pos.y - scene.cameras.main.height * 0.5;

    // Prime frame 0
    renderer.render(liveWorld.getWorldView(), [], 1 / 60);

    // Execute real SimWorld repair_tower command -> emits both gold_change(-60, 'repair_tower') and heal(sourceId === targetId)
    liveWorld.enqueueCommand({ type: 'repair_tower', towerId: liveMidOuter.id });
    const liveRepairEvents = liveWorld.step();
    const livePostView = liveWorld.getWorldView();
    // Simulate same-tick heavy enemy hit on liveMidOuter (so net HP < prev HP) + external heal on liveLeftOuter
    const sameTickChaosView: SimWorldView = {
      ...livePostView,
      units: livePostView.units.map((u) => {
        if (u.id === liveMidOuter.id) return { ...u, hp: liveMidOuter.maxHp - 680 };
        if (u.id === liveLeftOuter.id) return { ...u, hp: liveLeftOuter.maxHp - 200 };
        return u;
      }),
    };
    const combinedEvents: SimEvent[] = [
      ...liveRepairEvents,
      {
        type: 'heal',
        tick: livePostView.tick,
        sourceId: livePostView.playerHeroId,
        targetId: liveLeftOuter.id,
        amount: 200,
        pos: liveLeftOuter.pos,
      },
    ];
    renderer.render(sameTickChaosView, combinedEvents, 1 / 60);
    const liveVisibleTexts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(liveVisibleTexts.filter((txt) => txt === '+350 修补')).toHaveLength(1);
    expect(liveVisibleTexts.filter((txt) => txt === '+350')).toHaveLength(0);
    expect(liveVisibleTexts.filter((txt) => txt === '+200 修补')).toHaveLength(0);

    // 6. Zero earcut calls across all graphics layers
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      const counts = g.__counts as { earcutCalls: number };
      totalEarcut += counts.earcutCalls;
    }
    expect(totalEarcut).toBe(0);

    renderer.reset();
    renderer.destroy();
  });

  it('celebrates player hero skill unlocks at Lv.2 ([E]) and Lv.6 ([R]) with zero-earcut rings and zero frame-0 false positives', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as unknown as Phaser.Scene);
    const world = new SimWorld({
      seed: 20261210,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();

    // Frame 0 at Lv.1 (or even if joining directly at Lv.6): never fires a phantom unlock callout
    renderer.render(baseView, [], 1 / 60);
    expect(createdTexts.filter((t) => t.visible && t.text.includes('解锁'))).toHaveLength(0);

    // Lv.1 -> Lv.2 paired with real level_up event emits both without vertical text overlap (>= 28px apart)
    const playerHero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const lv2View: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => (u.id === baseView.playerHeroId ? { ...u, level: 2 } : u)),
    };
    const lv2Events: SimEvent[] = [
      { type: 'level_up', tick: 2, heroId: baseView.playerHeroId, newLevel: 2 },
    ];
    renderer.render(lv2View, lv2Events, 1 / 60);
    const lv2Callout = createdTexts.find((t) => t.visible && t.text === '升级! Lv.2');
    const eUnlockCallout = createdTexts.find((t) => t.visible && t.text === '★ 解锁 [E] 技能!');
    expect(lv2Callout).toBeDefined();
    expect(eUnlockCallout).toBeDefined();
    expect(lv2Callout!.y - eUnlockCallout!.y).toBeGreaterThanOrEqual(28);
    expect(eUnlockCallout!.y).toBeLessThan(playerHero.pos.y - 60);

    // Lv.2 -> Lv.5 emits no duplicate E/R unlock callout
    const lv5View: SimWorldView = {
      ...lv2View,
      units: lv2View.units.map((u) => (u.id === baseView.playerHeroId ? { ...u, level: 5 } : u)),
    };
    renderer.render(lv5View, [], 1 / 60);
    expect(createdTexts.filter((t) => t.visible && t.text === '★ 解锁大招 [R]!')).toHaveLength(0);

    // Lv.5 -> Lv.6 paired with real level_up event emits both without vertical text overlap (>= 30px apart)
    const lv6View: SimWorldView = {
      ...lv5View,
      units: lv5View.units.map((u) => (u.id === baseView.playerHeroId ? { ...u, level: 6 } : u)),
    };
    const lv6Events: SimEvent[] = [
      { type: 'level_up', tick: 6, heroId: baseView.playerHeroId, newLevel: 6 },
    ];
    renderer.render(lv6View, lv6Events, 1 / 60);
    const lv6Callout = createdTexts.find((t) => t.visible && t.text === '升级! Lv.6');
    const rUnlockCallout = createdTexts.find((t) => t.visible && t.text === '★ 解锁大招 [R]!');
    expect(lv6Callout).toBeDefined();
    expect(rUnlockCallout).toBeDefined();
    expect(lv6Callout!.y - rUnlockCallout!.y).toBeGreaterThanOrEqual(30);

    let totalEarcut = 0;
    for (const g of createdGraphics) {
      const counts = g.__counts as { earcutCalls: number };
      totalEarcut += counts.earcutCalls;
    }
    expect(totalEarcut).toBe(0);

    renderer.reset();
    // After reset, priming at Lv.6 must NOT re-fire unlock text
    renderer.render(lv6View, [], 1 / 60);
    expect(createdTexts.filter((t) => t.visible && t.text.includes('解锁'))).toHaveLength(0);
    renderer.destroy();
  });

  it('bakes static background once into a RenderTexture, uses zero fillPath/earcut on both maps, and throttles rapid merged-damage texImage2D uploads', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const createdRTs: Array<{
      x: number;
      y: number;
      w: number;
      h: number;
      draws: number;
      destroyed: boolean;
    }> = [];
    (scene.add as Record<string, unknown>).renderTexture = (
      x: number,
      y: number,
      w: number,
      h: number,
    ) => {
      const rt = {
        x,
        y,
        w,
        h,
        draws: 0,
        destroyed: false,
        setOrigin() {
          return this;
        },
        setDepth() {
          return this;
        },
        draw() {
          this.draws += 1;
          return this;
        },
        destroy() {
          this.destroyed = true;
        },
      };
      createdRTs.push(rt);
      return rt;
    };

    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice();

    for (const mapId of ['three_lane', 'twin_altar'] as const) {
      const world = new SimWorld({
        seed: 51201,
        mode: 'standard_three_lane',
        mapId,
        heroIds: ['starspark', 'ironwall', 'windplume'],
      });
      const view = world.getWorldView();
      renderer.render(view, [], 1 / 60, null, null, null, world.getAltarView());
      renderer.render(view, [], 1 / 60, null, null, null, world.getAltarView());
    }

    // One RenderTexture per distinct map layout (first destroyed when second map bakes)
    expect(createdRTs).toHaveLength(2);
    expect(createdRTs[0].draws).toBe(1);
    expect(createdRTs[0].destroyed).toBe(true);
    expect(createdRTs[1].draws).toBe(1);
    expect(createdRTs[1].destroyed).toBe(false);

    // Zero fillPath / earcut calls across ALL 4 Graphics layers (including static background bake!)
    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { fillPath: number; earcutCalls: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);

    // Rapid merged damage on same target: Frame 0 renders immediately, sub-80ms follow-up defers tex upload until >=80ms
    const w3 = new SimWorld({
      seed: 51209,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = w3.getWorldView();
    const hero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const dummyEnemy = {
      ...hero,
      id: 99001,
      team: 'enemy' as const,
      kind: 'minion' as const,
      pos: { x: 600, y: 620 },
    };
    const fightView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, dummyEnemy],
    };
    for (const t of poolTexts) t.setTextCalls = 0;
    renderer.render(
      fightView,
      [
        {
          type: 'damage',
          tick: 1,
          sourceId: hero.id,
          targetId: 99001,
          amount: 100,
          blocked: 0,
          damageType: 'magic',
          pos: { x: 600, y: 620 },
        },
      ],
      1 / 60,
    );
    const slot = poolTexts.find((t) => t.visible && t.text === '-100');
    expect(slot).toBeDefined();
    expect(slot!.setTextCalls).toBe(1);

    // 1 frame later (16.7ms < 80ms cooldown): accumulates without immediate redundant texImage2D upload
    renderer.render(
      fightView,
      [
        {
          type: 'damage',
          tick: 2,
          sourceId: hero.id,
          targetId: 99001,
          amount: 50,
          blocked: 0,
          damageType: 'magic',
          pos: { x: 600, y: 620 },
        },
      ],
      1 / 60,
    );
    expect(slot!.setTextCalls).toBe(1);

    // After cooldown expires (0.16s >= 0.14s across 2 clamped frames), merged total '-150' flushes in a single upload
    renderer.render(fightView, [], 0.08);
    expect(slot!.setTextCalls).toBe(1);
    renderer.render(fightView, [], 0.08);
    expect(slot!.text).toBe('-150');
    expect(slot!.setTextCalls).toBe(2);

    renderer.destroy();
    expect(createdRTs[1].destroyed).toBe(true);
  });

  it('renders zero-earcut Battlefield Doctrine in-arena VFX & callouts across all 8 doctrine cues and resets cleanly', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);

    const world = new SimWorld({
      seed: 51299,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    // Frame camera centered on mid lane so all doctrine callouts are in-viewport
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = midOuter.pos.y - 360;

    const visibleTexts = () => createdTexts.filter((t) => t.visible).map((t) => t.text);

    // Warm up frame 0 so prevTowerStates & unitPositions are seeded
    const seededView: SimWorldView = {
      ...baseView,
      doctrines: {
        active: ['fortify_craft', 'ult_aftershock', 'grove_hunter', 'rapid_turrets'],
        pendingOffer: null,
      },
      units: baseView.units.map((u) =>
        u.id === player.id
          ? { ...u, pos: { x: midOuter.pos.x, y: midOuter.pos.y + 40 } }
          : u.id === midOuter.id
            ? { ...u, hp: u.maxHp - 400 }
            : u,
      ),
    };
    renderer.render(seededView, [], 1 / 60);

    // 1. doctrine_selected + quartermaster_rebate + fortify_craft salvage + grove_hunter tower heal + ult_aftershock R + rapid_turrets splash zone
    const splashView: SimWorldView = {
      ...seededView,
      zones: [
        ...seededView.zones,
        {
          id: 88001,
          sourceId: midOuter.id,
          team: 'ally',
          pos: { x: midOuter.pos.x, y: midOuter.pos.y - 60 },
          radius: 66,
          remainingTicks: 8,
          totalTicks: 10,
          color: 0xf2b84b,
          isDangerToPlayer: false,
          label: '连弩溅射',
        },
      ],
    };
    const doctrineEvents: SimEvent[] = [
      { type: 'doctrine_selected', tick: 10, wave: 6, doctrineId: 'fortify_craft' },
      { type: 'gold_change', tick: 10, delta: 85, total: 585, reason: 'doctrine_rebate' },
      { type: 'tower_destroyed', tick: 10, towerId: midOuter.id, lane: 'mid', tier: 'outer', pos: midOuter.pos },
      { type: 'gold_change', tick: 10, delta: 75, total: 660, reason: 'doctrine_salvage' },
      {
        type: 'heal',
        tick: 10,
        sourceId: -9107,
        targetId: midOuter.id,
        amount: 150,
        pos: midOuter.pos,
      },
      {
        type: 'skill_cast',
        tick: 10,
        heroId: player.id,
        slot: 'R',
        pos: { x: midOuter.pos.x, y: midOuter.pos.y + 40 },
        targetPos: { x: midOuter.pos.x, y: midOuter.pos.y - 80 },
      },
    ];
    renderer.render(splashView, doctrineEvents, 1 / 60);

    const labels1 = visibleTexts();
    expect(labels1).toContain('✦ 军策·紧急加固');
    expect(labels1).toContain('✦ 军需返现 +85g');
    expect(labels1).toContain('✦ 战损回收 +75g');
    expect(labels1).toContain('+150 猎手修塔');
    expect(labels1).toContain('✦ 破阵余波 +18%攻速');

    // 2. fortify_craft repair callout includes +200 shield suffix
    const repairedView: SimWorldView = {
      ...seededView,
      units: seededView.units.map((u) =>
        u.id === midOuter.id ? { ...u, hp: u.hp + 350, shield: 200 } : u,
      ),
    };
    renderer.render(
      repairedView,
      [
        { type: 'gold_change', tick: 12, delta: -60, total: 600, reason: 'repair_tower' },
        {
          type: 'heal',
          tick: 12,
          sourceId: midOuter.id,
          targetId: midOuter.id,
          amount: 350,
          pos: midOuter.pos,
        },
      ],
      1 / 60,
    );
    expect(visibleTexts()).toContain('+350 修补 · +200盾');

    // 3. woodland_ambush haste (-9105) triggers on rising edge ONLY, no re-spam while active, and re-arms after reset()
    const ambushView: SimWorldView = {
      ...seededView,
      units: seededView.units.map((u) =>
        u.id === player.id
          ? {
              ...u,
              statuses: [
                ...u.statuses,
                {
                  id: 'doc-ambush-haste',
                  kind: 'haste' as const,
                  sourceId: -9105,
                  magnitude: 0.35,
                  remainingTicks: 150,
                },
              ],
            }
          : u,
      ),
    };
    renderer.render(ambushView, [], 1 / 60);
    expect(visibleTexts().filter((t) => t === '✦ 踏林奔袭!')).toHaveLength(1);
    // Still active next frame -> must NOT duplicate
    renderer.render(ambushView, [], 1 / 60);
    expect(visibleTexts().filter((t) => t === '✦ 踏林奔袭!')).toHaveLength(1);

    // reset() clears prevAmbushHasteIds so next match re-triggers cleanly
    renderer.reset();
    renderer.render(ambushView, [], 1 / 60);
    expect(visibleTexts().filter((t) => t === '✦ 踏林奔袭!')).toHaveLength(1);

    // Strict zero-earcut / zero-fillPath invariant across all doctrine VFX & rapid_turrets starburst
    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);

    renderer.destroy();
  });

  it('draws zero-earcut beacon_resonance positional tower/altar tether ONLY when player stands inside resonance range', () => {
    const { scene, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);

    const world = new SimWorld({
      seed: 51301,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = midOuter.pos.y - 360;

    const resetCounts = () => {
      for (const g of createdGraphics) {
        const c = g.__counts as {
          lineBetween: number;
          fillTriangle: number;
          earcutCalls: number;
          fillPath: number;
        };
        c.lineBetween = 0;
        c.fillTriangle = 0;
        c.earcutCalls = 0;
        c.fillPath = 0;
      }
    };
    const sumCounts = () => {
      let lineBetween = 0;
      let fillTriangle = 0;
      let earcutCalls = 0;
      let fillPath = 0;
      for (const g of createdGraphics) {
        const c = g.__counts as {
          lineBetween: number;
          fillTriangle: number;
          earcutCalls: number;
          fillPath: number;
        };
        lineBetween += c.lineBetween;
        fillTriangle += c.fillTriangle;
        earcutCalls += c.earcutCalls;
        fillPath += c.fillPath;
      }
      return { lineBetween, fillTriangle, earcutCalls, fillPath };
    };

    const nearPos = { x: midOuter.pos.x + 120, y: midOuter.pos.y };
    const farPos = { x: 600, y: 120 }; // far from all ally towers (> 280px resonanceTowerRadius)

    // 1. Near tower WITHOUT beacon_resonance -> baseline lineBetween/fillTriangle count
    const nearBaseView: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => (u.id === player.id ? { ...u, pos: nearPos } : u)),
    };
    renderer.render(nearBaseView, [], 1 / 60);
    resetCounts();
    renderer.render(nearBaseView, [], 1 / 60);
    const baseline = sumCounts();

    // 2. Near tower WITH beacon_resonance -> draws 28-segment dashed ribbon (+56 fillTriangle) + 1 tether line + hex ring (0 earcut)
    const nearResView: SimWorldView = {
      ...nearBaseView,
      doctrines: { active: ['beacon_resonance'], pendingOffer: null },
    };
    resetCounts();
    renderer.render(nearResView, [], 1 / 60);
    const inRange = sumCounts();
    expect(inRange.lineBetween).toBe(baseline.lineBetween + 1);
    expect(inRange.fillTriangle).toBe(baseline.fillTriangle + 56);
    expect(inRange.earcutCalls).toBe(0);
    expect(inRange.fillPath).toBe(0);

    // 3. Far from towers WITH beacon_resonance -> NO resonance tether (matches far baseline)
    const farBaseView: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => (u.id === player.id ? { ...u, pos: farPos } : u)),
    };
    resetCounts();
    renderer.render(farBaseView, [], 1 / 60);
    const farBaseline = sumCounts();

    const farResView: SimWorldView = {
      ...farBaseView,
      doctrines: { active: ['beacon_resonance'], pendingOffer: null },
    };
    resetCounts();
    renderer.render(farResView, [], 1 / 60);
    const outRange = sumCounts();
    expect(outRange.lineBetween).toBe(farBaseline.lineBetween);
    expect(outRange.fillTriangle).toBe(farBaseline.fillTriangle);
    expect(outRange.earcutCalls).toBe(0);
    expect(outRange.fillPath).toBe(0);

    // 4. Ally-captured Astral Altar triggers beacon_resonance tether even far from towers
    const allyAltar = {
      pos: { x: 600, y: 200 },
      radius: 148,
      owner: 'ally' as const,
      control: 100,
      contested: false,
      active: true,
      buffRemainingTicks: 600,
      buffTotalTicks: 1680,
      allyHeroesInside: 1,
      enemiesInside: 0,
      allyCaptures: 1,
      enemyCaptures: 0,
    };
    resetCounts();
    renderer.render(farBaseView, [], 1 / 60, null, null, null, allyAltar);
    const altarBaseline = sumCounts();
    resetCounts();
    renderer.render(farResView, [], 1 / 60, null, null, null, allyAltar);
    const altarRes = sumCounts();
    expect(altarRes.lineBetween).toBe(altarBaseline.lineBetween + 1);
    expect(altarRes.fillTriangle).toBe(altarBaseline.fillTriangle + 56);
    expect(altarRes.earcutCalls).toBe(0);
    expect(altarRes.fillPath).toBe(0);

    renderer.destroy();
  });

  it('renders Wayweaver astrolabe compass silhouette with strictly zero earcut/fillPath calls', () => {
    const { scene, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);

    const world = new SimWorld({
      seed: 51302,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const wayweaverView: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) =>
        u.id === player.id
          ? {
              ...u,
              heroId: 'wayweaver',
              name: '织路师',
              accentColor: 0xa3e635,
            }
          : u,
      ),
    };
    renderer.render(wayweaverView, [], 1 / 60);

    let totalEarcut = 0;
    let totalFillPath = 0;
    let totalLineBetween = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number; lineBetween: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
      totalLineBetween += c.lineBetween;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);
    expect(totalLineBetween).toBeGreaterThan(0);

    renderer.destroy();
  });

  it('renders all 10 Wayweaver celadon-jade astrolabe zones with deduplicated callouts and strictly zero earcut/fillPath', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);

    const world = new SimWorld({
      seed: 51303,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 120;

    const labels = [
      '织星梭',
      '经纬破防',
      '经纬缚阵·蓄纹',
      '经纬缚阵',
      '缚阵驰援',
      '巡路策旗',
      '折纬牵引',
      '天枢驰援阵',
      '天枢落阵',
      '归枢余震',
    ];
    const wayweaverZones = labels.map((label, idx) => ({
      id: 92000 + idx,
      sourceId: player.id,
      team: 'ally' as const,
      pos: { x: 460 + (idx % 3) * 140, y: 360 + Math.floor(idx / 3) * 80 },
      radius: label === '天枢驰援阵' || label === '天枢落阵' ? 240 : label === '巡路策旗' ? 185 : 135,
      remainingTicks: 18,
      totalTicks: 30,
      color: 0xa3e635,
      isDangerToPlayer: false,
      label,
    }));

    const viewWithZones: SimWorldView = {
      ...baseView,
      zones: [...baseView.zones, ...wayweaverZones],
    };
    renderer.render(viewWithZones, [], 1 / 60);
    // Second frame with same zone IDs must NOT re-spawn duplicate callouts
    renderer.render(viewWithZones, [], 1 / 60);

    const visibleTexts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(visibleTexts.filter((t) => t === '★ 经纬破防!')).toHaveLength(1);
    expect(visibleTexts.filter((t) => t === '★ 缚阵驰援!')).toHaveLength(1);
    expect(visibleTexts.filter((t) => t === '★ 天枢驰援阵!')).toHaveLength(1);
    expect(visibleTexts.filter((t) => t === '★ 归枢余震!')).toHaveLength(1);

    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);

    renderer.destroy();
  });

  it('renders zero-earcut attack_speed_buff overdrive rings and chevrons on allied towers, heroes, and minions', () => {
    const { scene, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261241,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const sumStrokes = () =>
      createdGraphics.reduce((acc, g) => {
        const c = g.__counts as { strokePath: number; lineBetween: number; fillTriangle: number };
        return acc + c.strokePath + c.lineBetween + c.fillTriangle;
      }, 0);

    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const unbuffedAllyMinion = {
      ...player,
      id: 999401,
      kind: 'minion' as const,
      heroId: undefined,
      minionArchetype: 'melee' as const,
      pos: { x: midOuter.pos.x + 25, y: midOuter.pos.y - 30 },
      radius: 13,
      statuses: [],
    };
    const unbuffedView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, unbuffedAllyMinion],
    };

    // 1. Warmup render (bakes static background once), then measure pure per-frame unbuffed strokes
    renderer.render(unbuffedView, [], 1 / 60);
    const beforeBaseline = sumStrokes();
    renderer.render(unbuffedView, [], 1 / 60);
    const baselineDelta = sumStrokes() - beforeBaseline;

    // 2. Apply W-tier (+15%) attack_speed_buff to mid outer tower, player hero, and allied minion
    const wBuffedView: SimWorldView = {
      ...baseView,
      units: [
        ...baseView.units.map((u) => {
          if (u.id === midOuter.id) {
            return {
              ...u,
              statuses: [
                ...u.statuses,
                {
                  id: 'ww-tower-w-as',
                  kind: 'attack_speed_buff' as const,
                  sourceId: player.id,
                  remainingTicks: 30,
                  magnitude: 0.15,
                },
              ],
            };
          }
          if (u.id === player.id) {
            return {
              ...u,
              statuses: [
                ...u.statuses,
                {
                  id: 'ww-hero-w-as',
                  kind: 'attack_speed_buff' as const,
                  sourceId: player.id,
                  remainingTicks: 30,
                  magnitude: 0.2,
                },
              ],
            };
          }
          return u;
        }),
        {
          ...unbuffedAllyMinion,
          statuses: [
            {
              id: 'ww-minion-as',
              kind: 'attack_speed_buff' as const,
              sourceId: player.id,
              remainingTicks: 40,
              magnitude: 0.2,
            },
          ],
        },
      ],
    };
    const beforeW = sumStrokes();
    renderer.render(wBuffedView, [], 1 / 60);
    const wDelta = sumStrokes() - beforeW;
    // Expect strictly more strokes than unbuffed frame (tower dashed ring + 8 chevron lines + hero 2 arcs + minion arc)
    expect(wDelta).toBeGreaterThan(baselineDelta + 15);

    // 3. Upgrade tower buff to R-tier (+32% heavy overdrive >= 0.24) -> adds inner halo ring too
    const beforeR = sumStrokes();
    const rBuffedView: SimWorldView = {
      ...wBuffedView,
      units: wBuffedView.units.map((u) =>
        u.id === midOuter.id
          ? {
              ...u,
              statuses: [
                {
                  id: 'ww-tower-r-as',
                  kind: 'attack_speed_buff' as const,
                  sourceId: player.id,
                  remainingTicks: 40,
                  magnitude: 0.32,
                },
              ],
            }
          : u,
      ),
    };
    renderer.render(rBuffedView, [], 1 / 60);
    const rDelta = sumStrokes() - beforeR;
    expect(rDelta).toBeGreaterThan(wDelta);

    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);

    renderer.destroy();
  });

  it('renders directional corridor aim preview and Wayweaver restrained 4-pip cadence / star-shuttle glint with zero earcut and zero text spam', () => {
    const { scene, createdGraphics, createdTexts } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261242,
      mode: 'standard_three_lane',
      heroIds: ['wayweaver', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    const sumGeometry = () => {
      const acc = { fillTriangle: 0, lineBetween: 0, earcutCalls: 0, fillPath: 0 };
      for (const g of createdGraphics) {
        const c = g.__counts as {
          fillTriangle: number;
          lineBetween: number;
          earcutCalls: number;
          fillPath: number;
        };
        acc.fillTriangle += c.fillTriangle;
        acc.lineBetween += c.lineBetween;
        acc.earcutCalls += c.earcutCalls;
        acc.fillPath += c.fillPath;
      }
      return acc;
    };

    // Warmup frame (bakes static background once)
    renderer.render(baseView, [], 1 / 60);

    // 1. Baseline frame with point preview (no aoeRadius, no corridor) and unready Wayweaver hint (2/4 pips)
    const beforeBase = sumGeometry();
    renderer.render(
      baseView,
      [],
      1 / 60,
      {
        origin: player.pos,
        range: 460,
        targetPos: { x: player.pos.x + 120, y: player.pos.y - 320 },
        targetType: 'point',
        color: 0xecfccb,
        alpha: 0.42,
      },
      null,
      {
        wayweaverByUnitId: new Map([
          [player.id, { attacksTowardShuttle: 2, attacksPerShuttle: 4, shuttleReady: false }],
        ]),
      },
    );
    const baseDelta = sumGeometry();
    const baseLines = baseDelta.lineBetween - beforeBase.lineBetween;
    const baseTris = baseDelta.fillTriangle - beforeBase.fillTriangle;

    // 2. Directional corridor preview (Wayweaver E 460x130) + armed star-shuttle (`shuttleReady: true`)
    const beforeDir = sumGeometry();
    renderer.render(
      baseView,
      [],
      1 / 60,
      {
        origin: player.pos,
        range: 460,
        targetPos: { x: player.pos.x + 120, y: player.pos.y - 320 },
        targetType: 'direction',
        corridorWidth: 130,
        color: 0xecfccb,
        alpha: 0.42,
      },
      null,
      {
        wayweaverByUnitId: new Map([
          [player.id, { attacksTowardShuttle: 4, attacksPerShuttle: 4, shuttleReady: true }],
        ]),
      },
    );
    const afterDir = sumGeometry();
    const dirLines = afterDir.lineBetween - beforeDir.lineBetween;
    const dirTris = afterDir.fillTriangle - beforeDir.fillTriangle;

    // Directional corridor adds 4 border rails + center axis + 2 tip chevron lines (+1 shuttle spine) = +8 lines,
    // and fills corridor body + shuttle diamond with fillTriangle only (strictly zero earcut / fillPath!)
    expect(dirLines).toBeGreaterThanOrEqual(baseLines + 7);
    expect(dirTris).toBeGreaterThan(baseTris);
    expect(afterDir.earcutCalls).toBe(0);
    expect(afterDir.fillPath).toBe(0);

    // Strictly zero ready-state floating text spam
    const shuttleSpam = createdTexts.filter(
      (t) => t.visible && (t.text.includes('织星梭') || t.text.includes('就绪')),
    );
    expect(shuttleSpam).toHaveLength(0);

    renderer.destroy();
  });

  it('renders Starspark 1/2/3-stack Starburn pips and capped 140px detonation rings on enemies with zero earcut', () => {
    const { scene, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261244,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Spawn 8 visible enemy minions clustered near camera center so we can test 1-stack, 3-stack, and cap=6
    const syntheticEnemies = Array.from({ length: 8 }, (_, idx) => ({
      ...player,
      id: 880100 + idx,
      team: 'enemy' as const,
      kind: 'minion' as const,
      heroId: undefined,
      isPlayer: false,
      minionArchetype: 'melee' as const,
      pos: { x: 460 + (idx % 4) * 75, y: 520 + Math.floor(idx / 4) * 75 },
      radius: 13,
      statuses: [],
    }));
    const enemyView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, ...syntheticEnemies],
    };

    const sumCounts = () => {
      const acc = { strokePath: 0, lineBetween: 0, fillTriangle: 0, earcutCalls: 0, fillPath: 0 };
      for (const g of createdGraphics) {
        const c = g.__counts as {
          strokePath: number;
          lineBetween: number;
          fillTriangle: number;
          earcutCalls: number;
          fillPath: number;
        };
        acc.strokePath += c.strokePath;
        acc.lineBetween += c.lineBetween;
        acc.fillTriangle += c.fillTriangle;
        acc.earcutCalls += c.earcutCalls;
        acc.fillPath += c.fillPath;
      }
      return acc;
    };

    // Warmup frame
    renderer.render(enemyView, [], 1 / 60);

    // 1. Baseline: no burn stacks
    const beforeNone = sumCounts();
    renderer.render(enemyView, [], 1 / 60);
    const afterNone = sumCounts();
    const noneTris = afterNone.fillTriangle - beforeNone.fillTriangle;
    const noneStrokes = afterNone.strokePath - beforeNone.strokePath;
    const noneLines = afterNone.lineBetween - beforeNone.lineBetween;

    // 2. 6 enemies at 3-stack Starburn -> draws 6 primed hex halos + 6 ground 140px disks (18 tris) & 24-dash ribbon rings (48 tris) = 66 tris each, 0 extra lineBetween
    const sixMaxMap = new Map<number, number>();
    for (let i = 0; i < 6; i++) {
      sixMaxMap.set(syntheticEnemies[i].id, 3);
    }
    const beforeSix = sumCounts();
    renderer.render(enemyView, [], 1 / 60, null, null, {
      starsparkBurnStacksByTarget: sixMaxMap,
    });
    const afterSix = sumCounts();
    const sixTris = afterSix.fillTriangle - beforeSix.fillTriangle;
    const sixStrokes = afterSix.strokePath - beforeSix.strokePath;
    const sixLines = afterSix.lineBetween - beforeSix.lineBetween;
    expect(sixTris).toBe(noneTris + 6 * 66);
    expect(sixStrokes).toBe(noneStrokes + 6);
    expect(sixLines).toBe(noneLines);

    // 3. 8 enemies at 3-stack Starburn -> ground 140px ring count stays capped at 6 (so fillTriangle delta stays flat!)
    const eightMaxMap = new Map<number, number>();
    for (let i = 0; i < 8; i++) {
      eightMaxMap.set(syntheticEnemies[i].id, 3);
    }
    const beforeEight = sumCounts();
    renderer.render(enemyView, [], 1 / 60, null, null, {
      starsparkBurnStacksByTarget: eightMaxMap,
    });
    const afterEight = sumCounts();
    const eightTris = afterEight.fillTriangle - beforeEight.fillTriangle;
    // Cap = 6 rings -> 8 max-stack enemies MUST NOT add 2 more 66-triangle ground blast disks/rings!
    expect(eightTris).toBe(sixTris);

    // 4. Neutral Woodland Night Beast (`kind: 'beast', team: 'neutral'`) ALSO receives Starburn pips & 3-stack ring!
    const neutralBeast = {
      ...player,
      id: 880900,
      team: 'neutral' as const,
      kind: 'beast' as const,
      bossId: 'beast_gloom_stag' as const,
      name: '幽林角兽',
      heroId: undefined,
      isPlayer: false,
      pos: { x: 560, y: 620 },
      radius: 28,
      statuses: [],
    };
    const beastView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, neutralBeast],
    };
    const beforeBeastPlain = sumCounts();
    renderer.render(beastView, [], 1 / 60);
    const beastPlainTris = sumCounts().fillTriangle - beforeBeastPlain.fillTriangle;

    const beforeBeastBurn = sumCounts();
    renderer.render(beastView, [], 1 / 60, null, null, {
      starsparkBurnStacksByTarget: new Map([[neutralBeast.id, 3]]),
    });
    const afterBeastBurn = sumCounts();
    expect(afterBeastBurn.fillTriangle - beforeBeastBurn.fillTriangle).toBe(beastPlainTris + 66);
    expect(afterBeastBurn.earcutCalls).toBe(0);
    expect(afterBeastBurn.fillPath).toBe(0);

    renderer.destroy();
  });

  it('renders restrained zero-earcut cadence cues for Ironwall, Duskbell, Tidebreaker Q2 arc, Nightswallow, and Lanternkeeper', () => {
    const { scene, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261246,
      mode: 'standard_three_lane',
      heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
    });
    const baseView = world.getWorldView();
    const heroes = baseView.units.filter((u) => u.kind === 'hero');
    const tb = heroes.find((h) => h.heroId === 'tidebreaker')!;
    const iw = heroes.find((h) => h.heroId === 'ironwall')!;
    const lk = heroes.find((h) => h.heroId === 'lanternkeeper')!;

    // Add Duskbell and Nightswallow alongside Tidebreaker/Ironwall/Lanternkeeper to test all 5 in one pass
    const extraHeroes = [
      { ...iw, id: 770201, heroId: 'duskbell' as const, name: '暮钟', silhouette: 'bell' as const, pos: { x: 520, y: 680 } },
      { ...tb, id: 770202, heroId: 'nightswallow' as const, name: '夜燕', silhouette: 'wing' as const, pos: { x: 680, y: 680 } },
    ];
    const fiveHeroView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, ...extraHeroes],
    };

    const sumCounts = () => {
      const acc = { strokePath: 0, fillTriangle: 0, lineBetween: 0, earcutCalls: 0, fillPath: 0 };
      for (const g of createdGraphics) {
        const c = g.__counts as {
          strokePath: number;
          fillTriangle: number;
          lineBetween: number;
          earcutCalls: number;
          fillPath: number;
        };
        acc.strokePath += c.strokePath;
        acc.fillTriangle += c.fillTriangle;
        acc.lineBetween += c.lineBetween;
        acc.earcutCalls += c.earcutCalls;
        acc.fillPath += c.fillPath;
      }
      return acc;
    };

    // Warmup + unbuffed baseline
    renderer.render(fiveHeroView, [], 1 / 60);
    const beforeBase = sumCounts();
    renderer.render(fiveHeroView, [], 1 / 60);
    const afterBase = sumCounts();
    const baseTris = afterBase.fillTriangle - beforeBase.fillTriangle;
    const baseStrokes = afterBase.strokePath - beforeBase.strokePath;

    // Render all 5 hero cadence hints simultaneously (Ironwall 10-stack bar, Duskbell 3-pip, Tidebreaker Q2 arc, Nightswallow/Lanternkeeper armed)
    const cadenceMap = new Map([
      [iw.id, { stacks: 10, maxStacks: 10, color: 0xf59e0b, peakColor: 0xfef3c7 }],
      [770201, { stacks: 2, maxStacks: 3, color: 0x5eead4, peakColor: 0xfef3c7 }],
      [tb.id, { armed: true, windowRatio: 0.75, color: 0xff9f43, peakColor: 0xffe08a }],
      [770202, { armed: true, color: 0x38bdf8, peakColor: 0xe0f2fe }],
      [lk.id, { armed: true, color: 0xfde68a, peakColor: 0xfffbeb }],
    ]);
    const beforeCadence = sumCounts();
    renderer.render(fiveHeroView, [], 1 / 60, null, null, { cadenceByUnitId: cadenceMap });
    const afterCadence = sumCounts();

    expect(afterCadence.fillTriangle - beforeCadence.fillTriangle).toBeGreaterThan(baseTris + 8);
    expect(afterCadence.strokePath - beforeCadence.strokePath).toBeGreaterThan(baseStrokes + 4);
    expect(afterCadence.earcutCalls).toBe(0);
    expect(afterCadence.fillPath).toBe(0);

    renderer.destroy();
  });

  it('renders all 6 Nightswallow ice-cyan shadow-assassin zones with deduplicated callouts and strictly zero earcut/fillPath', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261249,
      mode: 'standard_three_lane',
      heroIds: ['nightswallow', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const labels = [
      '衔羽刷新',
      '双燕穿云',
      '掠影步',
      '暗羽幕',
      '绝影溅射',
      '孤燕绝影',
    ];
    const nsZones = labels.map((label, idx) => ({
      id: 9400 + idx,
      team: 'ally' as const,
      sourceId: baseView.playerHeroId,
      pos: { x: 460 + (idx % 3) * 140, y: 420 + Math.floor(idx / 3) * 90 },
      radius: label === '暗羽幕' ? 145 : label === '孤燕绝影' ? 92 : 68,
      remainingTicks: 18,
      totalTicks: 24,
      color: 0x38bdf8,
      isDangerToPlayer: false,
      label,
    }));

    const viewWithZones: SimWorldView = {
      ...baseView,
      zones: [...baseView.zones, ...nsZones],
    };
    renderer.render(viewWithZones, [], 1 / 60);
    // Second frame with identical zone IDs must NOT spawn duplicate floating callouts
    renderer.render(viewWithZones, [], 1 / 60);

    const visibleTexts = createdTexts.filter((t) => t.visible).map((t) => t.text);
    expect(visibleTexts.filter((t) => t === '★ 衔羽刷新!')).toHaveLength(1);
    expect(visibleTexts.filter((t) => t === '★ 孤燕绝影!')).toHaveLength(1);
    expect(visibleTexts.filter((t) => t === '★ 绝影溅射!')).toHaveLength(1);

    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);

    renderer.destroy();
  });

  it('[Audit8 P2-1] exits spawnAggregatedDamageText immediately after frame spawn cap without running O(N+448) flank scans, while still merging existing targets', () => {
    const { scene } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261284,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Create 60 clustered visible enemy minions to simulate a heavy late-wave AoE burst
    const packedEnemies = Array.from({ length: 60 }, (_, idx) => ({
      ...player,
      id: 960000 + idx,
      team: 'enemy' as const,
      kind: 'minion' as const,
      heroId: undefined,
      isPlayer: false,
      minionArchetype: 'melee' as const,
      pos: { x: 520 + (idx % 10) * 18, y: 500 + Math.floor(idx / 10) * 18 },
      radius: 13,
      statuses: [],
    }));
    const denseView: SimWorldView = {
      ...baseView,
      units: [...baseView.units, ...packedEnemies],
    };

    // Warmup frame so aliveEnemyPositionsScratch is populated
    renderer.render(denseView, [], 1 / 60);

    const internal = renderer as unknown as {
      isFloatingTextSpotFree: (x: number, y: number) => boolean;
      floatingTexts: Array<{ active: boolean; mergeTargetId: number; accumulatedAmount: number }>;
    };
    const spotSpy = vi.spyOn(internal, 'isFloatingTextSpotFree');

    // Emit 60 distinct non-urgent player AoE damage hits + 1 follow-up hit on target #0 (must still merge!) in one frame
    const aoeEvents: SimEvent[] = [
      ...packedEnemies.map((e) => ({
        type: 'damage' as const,
        tick: denseView.tick,
        sourceId: player.id,
        targetId: e.id,
        amount: 45,
        blocked: 0,
        damageType: 'magic' as const,
        pos: e.pos,
      })),
      {
        type: 'damage' as const,
        tick: denseView.tick,
        sourceId: player.id,
        targetId: packedEnemies[0].id,
        amount: 30,
        blocked: 0,
        damageType: 'magic' as const,
        pos: packedEnemies[0].pos,
      },
    ];
    renderer.render(denseView, aoeEvents, 1 / 60);

    // With MAX_FLOAT_TEXT_SPAWNS_PER_FRAME = 10, early exit caps flank spot checks strictly to <= 10 * 16 = 160
    // (without the early guard, 60 hits perform > 600 spot checks after the 10-spawn budget is already exhausted!)
    expect(spotSpy.mock.calls.length).toBeLessThanOrEqual(160);

    // Step-1 same-target merge MUST still work even after the 10-spawn frame budget is exhausted (45 + 30 = 75)
    const mergedFirst = internal.floatingTexts.find(
      (f) => f.active && f.mergeTargetId === packedEnemies[0].id,
    );
    expect(mergedFirst).toBeDefined();
    expect(mergedFirst!.accumulatedAmount).toBe(75);

    spotSpy.mockRestore();
    renderer.destroy();
  });

  it('renders progressive zero-earcut architectural fortifications and rank pips for Lv.2 and Lv.3 upgraded towers', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261291,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;

    const sumCounts = () => {
      let fillTriangle = 0;
      let strokePath = 0;
      let lineBetween = 0;
      let earcutCalls = 0;
      let fillPath = 0;
      for (const g of createdGraphics) {
        const c = g.__counts as {
          fillTriangle: number;
          strokePath: number;
          lineBetween: number;
          earcutCalls: number;
          fillPath: number;
        };
        fillTriangle += c.fillTriangle;
        strokePath += c.strokePath;
        lineBetween += c.lineBetween;
        earcutCalls += c.earcutCalls;
        fillPath += c.fillPath;
      }
      return { fillTriangle, strokePath, lineBetween, earcutCalls, fillPath };
    };

    // Warmup frame to bake static background
    renderer.render(baseView, [], 1 / 60);

    const beforeLv1 = sumCounts();
    renderer.render(baseView, [], 1 / 60);
    const afterLv1 = sumCounts();
    const lv1Tris = afterLv1.fillTriangle - beforeLv1.fillTriangle;
    const lv1Strokes = afterLv1.strokePath - beforeLv1.strokePath;
    const lv1Lines = afterLv1.lineBetween - beforeLv1.lineBetween;

    // Upgrade mid outer tower to Lv.2 -> adds outer bastion rim, 4 cardinal chevron spurs (+8 lines), and 2 rank pips
    const lv2View: SimWorldView = {
      ...baseView,
      tick: baseView.tick + 1,
      units: baseView.units.map((u) => (u.id === midOuter.id ? { ...u, towerLevel: 2 } : u)),
    };
    const beforeLv2 = sumCounts();
    renderer.render(lv2View, [], 1 / 60);
    const afterLv2 = sumCounts();
    const lv2Tris = afterLv2.fillTriangle - beforeLv2.fillTriangle;
    const lv2Strokes = afterLv2.strokePath - beforeLv2.strokePath;
    const lv2Lines = afterLv2.lineBetween - beforeLv2.lineBetween;

    expect(lv2Tris).toBeGreaterThan(lv1Tris);
    expect(lv2Strokes).toBeGreaterThan(lv1Strokes);
    expect(lv2Lines).toBe(lv1Lines + 8);
    expect(createdTexts.some((t) => t.visible && t.text.includes('Lv.2'))).toBe(true);

    // Upgrade mid outer tower to Lv.3 -> adds rotating imperial crown octagon, second summit star, and 3rd rank pip
    const lv3View: SimWorldView = {
      ...baseView,
      tick: baseView.tick + 2,
      units: baseView.units.map((u) => (u.id === midOuter.id ? { ...u, towerLevel: 3 } : u)),
    };
    const beforeLv3 = sumCounts();
    renderer.render(lv3View, [], 1 / 60);
    const afterLv3 = sumCounts();
    const lv3Tris = afterLv3.fillTriangle - beforeLv3.fillTriangle;
    const lv3Strokes = afterLv3.strokePath - beforeLv3.strokePath;

    expect(lv3Tris).toBeGreaterThan(lv2Tris);
    expect(lv3Strokes).toBeGreaterThan(lv2Strokes);
    expect(afterLv3.earcutCalls).toBe(0);
    expect(afterLv3.fillPath).toBe(0);
    const lv3Label = createdTexts.find((t) => t.visible && t.text.includes('Lv.3'));
    expect(lv3Label).toBeDefined();
    expect(lv3Label!.style.color).toBe('#fff0b3');

    // Fortified tower projectiles: Lv.2 adds gilded fletching (+2 lines) & ring, Lv.3 adds rotating starlight flare
    const makeTowerShot = (id: number) => ({
      id,
      team: 'ally' as const,
      sourceId: midOuter.id,
      targetId: null,
      pos: { x: midOuter.pos.x, y: midOuter.pos.y - 40 },
      vel: { x: 0, y: -520 },
      speed: 520,
      radius: 5,
      damage: 110,
      damageType: 'physical' as const,
      ttlTicks: 30,
      piercing: false,
      color: 0xf2b84b,
      hitIds: [],
    });

    const beforeShotLv1 = sumCounts();
    renderer.render(
      { ...baseView, tick: baseView.tick + 3, projectiles: [makeTowerShot(7001)] },
      [],
      1 / 60,
    );
    const afterShotLv1 = sumCounts();
    const shotLv1Lines = afterShotLv1.lineBetween - beforeShotLv1.lineBetween;
    const shotLv1Tris = afterShotLv1.fillTriangle - beforeShotLv1.fillTriangle;

    const beforeShotLv2 = sumCounts();
    renderer.render(
      { ...lv2View, tick: baseView.tick + 4, projectiles: [makeTowerShot(7002)] },
      [],
      1 / 60,
    );
    const afterShotLv2 = sumCounts();
    const shotLv2Lines = afterShotLv2.lineBetween - beforeShotLv2.lineBetween;
    // Lv.2 tower itself adds +8 lines, and Lv.2 projectile adds +2 fletching lines = +10 over Lv.1
    expect(shotLv2Lines).toBe(shotLv1Lines + 10);

    const beforeShotLv3 = sumCounts();
    renderer.render(
      { ...lv3View, tick: baseView.tick + 5, projectiles: [makeTowerShot(7003)] },
      [],
      1 / 60,
    );
    const afterShotLv3 = sumCounts();
    const shotLv3Tris = afterShotLv3.fillTriangle - beforeShotLv3.fillTriangle;
    // Lv.3 adds tower rank star + Lv.3 projectile 4-point star flare with strictly zero earcut/fillPath
    expect(shotLv3Tris).toBeGreaterThan(shotLv1Tris + 16);
    expect(afterShotLv3.earcutCalls).toBe(0);
    expect(afterShotLv3.fillPath).toBe(0);

    renderer.destroy();
  });

  it('spawns rate-limited danger-red Beacon under-attack shockwave rings and alert callouts even for small minion hits', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261299,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const beacon = baseView.units.find((u) => u.id === baseView.beaconId)!;
    // Frame camera on the Beacon so isVisiblePos(beacon.pos) is true
    scene.cameras.main.scrollX = beacon.pos.x - 640;
    scene.cameras.main.scrollY = beacon.pos.y - 360;

    const internal = renderer as unknown as {
      effects: Array<{ active: boolean; kind: string; color: number }>;
    };
    const countDangerRings = () =>
      internal.effects.filter((e) => e.active && e.kind === 'ring' && e.color === 0xff3b5c).length;

    const waveView: SimWorldView = { ...baseView, phase: 'wave', tick: 200 };
    const hitEvent = (tick: number): SimEvent => ({
      type: 'damage',
      tick,
      sourceId: 888,
      targetId: baseView.beaconId,
      amount: 18, // strictly < bigHit (65)
      blocked: 0,
      damageType: 'physical',
      pos: beacon.pos,
    });

    // First small minion hit spawns 1 crimson shockwave ring + 1 urgent callout + damage text
    renderer.render(waveView, [hitEvent(200)], 1 / 60);
    expect(countDangerRings()).toBe(1);
    expect(createdTexts.filter((t) => t.visible && t.text === '★ 烽火台受袭!')).toHaveLength(1);

    // Rapid follow-up hit 10 ticks later is throttled (no duplicate ring or callout)
    renderer.render({ ...waveView, tick: 210 }, [hitEvent(210)], 1 / 60);
    expect(countDangerRings()).toBe(1);
    expect(createdTexts.filter((t) => t.visible && t.text === '★ 烽火台受袭!')).toHaveLength(1);

    // After 30+ ticks a second crimson shockwave ring spawns, while callout stays throttled (<180 ticks)
    renderer.render({ ...waveView, tick: 235 }, [hitEvent(235)], 1 / 60);
    expect(countDangerRings()).toBe(2);
    expect(createdTexts.filter((t) => t.visible && t.text === '★ 烽火台受袭!')).toHaveLength(1);

    // Zero earcut / fillPath across all frames
    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);

    // reset() clears Beacon hit throttle timers so even a monotonically higher tick (240 - 235 = 5 < 30) alerts immediately
    renderer.reset();
    renderer.render({ ...waveView, tick: 240 }, [hitEvent(240)], 1 / 60);
    expect(countDangerRings()).toBe(1);
    expect(createdTexts.filter((t) => t.visible && t.text === '★ 烽火台受袭!')).toHaveLength(1);

    renderer.destroy();
  });

  it('displays overhead respawn countdown nameplate on fallen heroes and restores level nameplate on revive', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261214,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getReadOnlyWorldView();
    const companion = baseView.units.find(
      (u) => u.kind === 'hero' && u.id !== baseView.playerHeroId,
    )!;
    // Center camera around companion so world label is visible
    scene.cameras.main.scrollX = companion.pos.x - 640;
    scene.cameras.main.scrollY = companion.pos.y - 360;

    // Render initial alive frame first so the companion has an active Lv.N nameplate (zero frame-0 rebirth spam)
    renderer.render(baseView, [], 1 / 60);
    expect(createdTexts.some((t) => t.visible && t.text.includes('重返战场'))).toBe(false);

    // 1. Fallen companion with 290 ticks (~5s) remaining switches nameplate to crisp respawn countdown
    const downedView: SimWorldView = {
      ...baseView,
      tick: 300,
      units: baseView.units.map((u) =>
        u.id === companion.id ? { ...u, alive: false, hp: 0, respawnTicks: 290 } : u,
      ),
    };
    renderer.render(downedView, [], 1 / 60);
    const respawnLabel = createdTexts.find(
      (t) => t.visible && t.text === `${companion.name} · 重聚 5s`,
    );
    expect(respawnLabel).toBeDefined();
    expect(respawnLabel!.style.color).toBe('#c9d8f5');

    // 2. Once revived, label switches back to Lv.N nameplate AND spawns rebirth pillar+ring VFX & callout
    const revivedView: SimWorldView = {
      ...baseView,
      tick: 360,
      units: baseView.units.map((u) =>
        u.id === companion.id ? { ...u, alive: true, hp: u.maxHp, respawnTicks: 0 } : u,
      ),
    };
    renderer.render(revivedView, [], 1 / 60);
    expect(createdTexts.some((t) => t.visible && t.text.includes('重聚'))).toBe(false);
    expect(
      createdTexts.some((t) => t.visible && t.text === `${companion.name} Lv.${companion.level}`),
    ).toBe(true);
    expect(
      createdTexts.some((t) => t.visible && t.text === `${companion.name} 重返战场!`),
    ).toBe(true);
    const activeEffects = (
      renderer as unknown as { effects: Array<{ active: boolean; kind: string }> }
    ).effects;
    expect(activeEffects.some((e) => e.active && e.kind === 'pillar')).toBe(true);
    expect(activeEffects.some((e) => e.active && e.kind === 'ring')).toBe(true);

    // 3. Calling reset() while downed prevents stale cross-match rebirth callouts on fresh alive frame
    renderer.render(downedView, [], 1 / 60);
    renderer.reset();
    renderer.render(revivedView, [], 1 / 60);
    expect(createdTexts.some((t) => t.visible && t.text.includes('重返战场'))).toBe(false);

    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);
    renderer.destroy();
  });

  it('spawns zero-earcut Bastion Lifeline and Unyielding Mend item-proc VFX and callouts and ignores calls after destroy', () => {
    const { scene, createdTexts, createdGraphics } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const world = new SimWorld({
      seed: 20261215,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    const baseView = world.getReadOnlyWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    scene.cameras.main.scrollX = player.pos.x - 640;
    scene.cameras.main.scrollY = player.pos.y - 360;

    renderer.showItemPassiveProc(player.pos, 'lifeline');
    renderer.showItemPassiveProc(player.pos, 'unyielding');
    renderer.render(baseView, [], 1 / 60);

    expect(createdTexts.some((t) => t.visible && t.text === '★ 镇岳护盾!')).toBe(true);
    expect(createdTexts.some((t) => t.visible && t.text === '✦ 不屈回春!')).toBe(true);
    const activeEffects = (
      renderer as unknown as { effects: Array<{ active: boolean; kind: string; color: number }> }
    ).effects;
    expect(activeEffects.some((e) => e.active && e.kind === 'pillar')).toBe(true);
    expect(activeEffects.some((e) => e.active && e.kind === 'ring' && e.color === 0x3de09a)).toBe(
      true,
    );

    let totalEarcut = 0;
    let totalFillPath = 0;
    for (const g of createdGraphics) {
      const c = g.__counts as { earcutCalls: number; fillPath: number };
      totalEarcut += c.earcutCalls;
      totalFillPath += c.fillPath;
    }
    expect(totalEarcut).toBe(0);
    expect(totalFillPath).toBe(0);

    renderer.destroy();
    // Safe no-op after destroy() and with non-finite coordinates
    expect(() => renderer.showItemPassiveProc({ x: Number.NaN, y: 0 }, 'lifeline')).not.toThrow();
  });

  const createFocusRecordingScene = () => {
    interface RecordedLine {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      width: number;
      color: number;
      alpha: number;
    }
    interface RecordedStroke {
      width: number;
      color: number;
      alpha: number;
    }
    interface RecordedTriangle {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      x3: number;
      y3: number;
      color: number;
      alpha: number;
    }
    interface FocusGraphicMock {
      __counts: {
        fillPath: number;
        fillTriangle: number;
        strokePath: number;
        lineBetween: number;
        earcutCalls: number;
      };
      __lines: RecordedLine[];
      __strokes: RecordedStroke[];
      __triangles: RecordedTriangle[];
    }

    const createdGraphics: FocusGraphicMock[] = [];
    const makeGraphic = (): FocusGraphicMock => {
      const counts = { fillPath: 0, fillTriangle: 0, strokePath: 0, lineBetween: 0, earcutCalls: 0 };
      const lines: RecordedLine[] = [];
      const strokes: RecordedStroke[] = [];
      const triangles: RecordedTriangle[] = [];
      const activeStyle = { width: 1, color: 0, alpha: 1 };
      const activeFill = { color: 0, alpha: 1 };
      const target: Record<string, unknown> = {
        __counts: counts,
        __lines: lines,
        __strokes: strokes,
        __triangles: triangles,
      };
      const proxy: Record<string, unknown> = new Proxy(target, {
        get(t, prop) {
          if (
            prop === '__counts' ||
            prop === '__lines' ||
            prop === '__strokes' ||
            prop === '__triangles'
          ) {
            return t[prop];
          }
          if (prop === 'destroy') {
            return () => {};
          }
          if (prop === 'clear') {
            return () => {
              lines.length = 0;
              strokes.length = 0;
              triangles.length = 0;
              return proxy;
            };
          }
          if (prop === 'lineStyle') {
            return (width = 1, color = 0, alpha = 1) => {
              activeStyle.width = width;
              activeStyle.color = color;
              activeStyle.alpha = alpha;
              return proxy;
            };
          }
          if (prop === 'fillStyle') {
            return (color = 0, alpha = 1) => {
              activeFill.color = color;
              activeFill.alpha = alpha;
              return proxy;
            };
          }
          if (prop === 'fillPath') {
            return () => {
              counts.fillPath += 1;
              counts.earcutCalls += 1;
              return proxy;
            };
          }
          if (prop === 'fillTriangle') {
            return (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
              counts.fillTriangle += 1;
              triangles.push({
                x1,
                y1,
                x2,
                y2,
                x3,
                y3,
                color: activeFill.color,
                alpha: activeFill.alpha,
              });
              return proxy;
            };
          }
          if (prop === 'strokePath') {
            return () => {
              counts.strokePath += 1;
              strokes.push({
                width: activeStyle.width,
                color: activeStyle.color,
                alpha: activeStyle.alpha,
              });
              return proxy;
            };
          }
          if (prop === 'lineBetween') {
            return (x1: number, y1: number, x2: number, y2: number) => {
              counts.lineBetween += 1;
              lines.push({
                x1,
                y1,
                x2,
                y2,
                width: activeStyle.width,
                color: activeStyle.color,
                alpha: activeStyle.alpha,
              });
              return proxy;
            };
          }
          if (
            prop === 'fillCircle' ||
            prop === 'strokeCircle' ||
            prop === 'fillEllipse' ||
            prop === 'strokeEllipse' ||
            prop === 'arc'
          ) {
            return () => {
              counts.earcutCalls += 1;
              return proxy;
            };
          }
          return () => proxy;
        },
      });
      return proxy as unknown as FocusGraphicMock;
    };

    const base = createMockScene();
    base.scene.cameras.main.scrollX = 0;
    base.scene.cameras.main.scrollY = 250;
    base.scene.cameras.main.width = 1400;
    base.scene.cameras.main.height = 900;
    base.scene.add.graphics = () => {
      const g = makeGraphic();
      createdGraphics.push(g);
      return g as unknown as Record<string, unknown>;
    };
    return { scene: base.scene, createdGraphics };
  };

  it('renders amber-gold 0xf5c451 corner brackets for in-range focus targets and omits out-of-range rings with zero fillPath/Earcut', () => {
    const { scene, createdGraphics } = createFocusRecordingScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];
    const fxG = createdGraphics[3];

    const world = new SimWorld({
      seed: 20261296,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    const inRangeDist = Math.max(24, Math.round(player.attackRange * 0.6));
    const inRangeEnemy: UnitState = {
      ...player,
      id: 970001,
      team: 'enemy',
      kind: 'minion',
      heroId: undefined,
      isPlayer: false,
      minionArchetype: 'melee',
      pos: { x: player.pos.x, y: player.pos.y - inRangeDist },
      radius: 13,
      alive: true,
      statuses: [],
    };
    const viewInRange: SimWorldView = {
      ...baseView,
      phase: 'wave',
      units: [...baseView.units, inRangeEnemy],
    };

    // Baseline frame without focus lock
    renderer.render(viewInRange, [], 1 / 60, null, null, null);
    const baselineGroundLines = groundG.__lines.length;
    const baselineGroundTris = groundG.__triangles.length;
    expect(fxG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);
    expect(fxG.__lines.filter((l) => l.color === 0x93c5fd)).toHaveLength(0);
    expect(fxG.__triangles.filter((tr) => tr.color === 0x93c5fd)).toHaveLength(0);

    // 1. In-range focus lock (dist <= reach): 4 pairs of amber-gold 0xf5c451 L-brackets + faint inner ring
    renderer.render(viewInRange, [], 1 / 60, null, null, {
      playerFocusTargetId: inRangeEnemy.id,
    });
    const amberLines = fxG.__lines.filter((l) => l.color === 0xf5c451);
    expect(amberLines).toHaveLength(8);
    for (const seg of amberLines) {
      const cornerDist = Math.hypot(seg.x1 - inRangeEnemy.pos.x, seg.y1 - inRangeEnemy.pos.y);
      expect(cornerDist).toBeGreaterThanOrEqual((inRangeEnemy.radius + 9) * Math.SQRT2 - 0.5);
      expect(cornerDist).toBeLessThanOrEqual((inRangeEnemy.radius + 11) * Math.SQRT2 + 0.5);
    }
    expect(fxG.__strokes.filter((s) => s.color === 0xf5c451 && s.alpha < 0.5)).toHaveLength(1);
    // Must NOT draw out-of-range ice-blue circle, hero attack-range circle, or danger red
    expect(fxG.__lines.filter((l) => l.color === 0x93c5fd)).toHaveLength(0);
    expect(fxG.__triangles.filter((tr) => tr.color === 0x93c5fd)).toHaveLength(0);
    expect(fxG.__lines.filter((l) => l.color === 0xff3b5c)).toHaveLength(0);
    expect(groundG.__lines).toHaveLength(baselineGroundLines);
    expect(groundG.__triangles).toHaveLength(baselineGroundTris);

    // 2. Exact melee reach boundary: reach = Math.max(attackRange, hero.radius + target.radius + 12)
    //    attackRange=50, hero.radius=20, target.radius=34 -> reach = 66; dist = 66 is IN RANGE!
    const meleeBoundaryEnemy: UnitState = {
      ...inRangeEnemy,
      id: 970002,
      pos: { x: player.pos.x, y: player.pos.y - 66 },
      radius: 34,
    };
    const meleeBoundaryView: SimWorldView = {
      ...baseView,
      phase: 'wave',
      units: [
        ...baseView.units.map((u) =>
          u.id === player.id ? { ...u, attackRange: 50, radius: 20 } : u,
        ),
        meleeBoundaryEnemy,
      ],
    };
    renderer.render(meleeBoundaryView, [], 1 / 60, null, null, {
      playerFocusTargetId: meleeBoundaryEnemy.id,
    });
    expect(fxG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(8);
    expect(fxG.__lines.filter((l) => l.color === 0x93c5fd)).toHaveLength(0);
    expect(fxG.__triangles.filter((tr) => tr.color === 0x93c5fd)).toHaveLength(0);
    expect(
      groundG.__triangles.filter((tr) => tr.color === 0xfff3d1 && Math.abs(tr.alpha - 0.24) < 1e-6),
    ).toHaveLength(0);

    // 3. Just outside melee reach boundary (dist = 67 > reach = 66): flips to out-of-range ice-blue + attackRange(50) ring
    const meleeJustOutEnemy: UnitState = {
      ...meleeBoundaryEnemy,
      id: 970003,
      pos: { x: player.pos.x, y: player.pos.y - 67 },
    };
    const meleeJustOutView: SimWorldView = {
      ...meleeBoundaryView,
      units: [...meleeBoundaryView.units.slice(0, -1), meleeJustOutEnemy],
    };
    renderer.render(meleeJustOutView, [], 1 / 60, null, null, {
      playerFocusTargetId: meleeJustOutEnemy.id,
    });
    expect(fxG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);
    // 4 centripetal tick lines + 12 dashed ribbon quads (24 fillTriangles)
    expect(fxG.__lines.filter((l) => l.color === 0x93c5fd)).toHaveLength(4);
    expect(fxG.__triangles.filter((tr) => tr.color === 0x93c5fd)).toHaveLength(24);
    const meleeHeroRangeTris = groundG.__triangles.filter(
      (tr) => tr.color === 0xfff3d1 && Math.abs(tr.alpha - 0.24) < 1e-6,
    );
    expect(meleeHeroRangeTris.length).toBeGreaterThanOrEqual(36);
    for (const tr of meleeHeroRangeTris) {
      const rMid =
        (Math.hypot(tr.x1 - player.pos.x, tr.y1 - player.pos.y) +
          Math.hypot(tr.x2 - player.pos.x, tr.y2 - player.pos.y)) *
        0.5;
      expect(rMid).toBeCloseTo(50, 1);
    }

    // Strictly zero fillPath and zero Earcut calls across all 4 Graphics layers
    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('renders ice-blue 0x93c5fd dashed lock ring + ticks and player attack-range ring when out of range, skips dead/null/invalid targets, and keeps getHeroBasicTargetId read-only', () => {
    const { scene, createdGraphics } = createFocusRecordingScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];
    const fxG = createdGraphics[3];

    const world = new SimWorld({
      seed: 20261297,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const allyTower = baseView.units.find((u) => u.kind === 'tower' && u.team === 'ally')!;

    // 1. Out-of-range focus lock (dist = attackRange + 95 > reach):
    //    draws ice-blue 0x93c5fd dashed ring (12) + 4 centripetal ticks = 16 lines on fxGraphics
    //    AND faint 0.24-alpha player attackRange dashed ring on groundGraphics
    const farEnemy: UnitState = {
      ...player,
      id: 970101,
      team: 'enemy',
      kind: 'minion',
      heroId: undefined,
      isPlayer: false,
      minionArchetype: 'melee',
      pos: { x: player.pos.x, y: player.pos.y - (player.attackRange + 95) },
      radius: 13,
      alive: true,
      statuses: [],
    };
    const farView: SimWorldView = {
      ...baseView,
      phase: 'wave',
      units: [...baseView.units, farEnemy],
    };
    renderer.render(farView, [], 1 / 60, null, null, {
      playerFocusTargetId: farEnemy.id,
    });

    expect(fxG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);
    expect(fxG.__strokes.filter((s) => s.color === 0xf5c451)).toHaveLength(0);
    expect(fxG.__lines.filter((l) => l.color === 0xff3b5c)).toHaveLength(0);
    const iceTickLines = fxG.__lines.filter((l) => l.color === 0x93c5fd);
    const iceRingTris = fxG.__triangles.filter((tr) => tr.color === 0x93c5fd);
    expect(iceTickLines).toHaveLength(4);
    expect(iceRingTris).toHaveLength(24);
    for (const seg of iceTickLines) {
      const d = Math.hypot(seg.x1 - farEnemy.pos.x, seg.y1 - farEnemy.pos.y);
      expect(d).toBeGreaterThanOrEqual(farEnemy.radius + 5);
      expect(d).toBeLessThanOrEqual(farEnemy.radius + 14.5);
    }
    for (const tr of iceRingTris) {
      const dMid =
        (Math.hypot(tr.x1 - farEnemy.pos.x, tr.y1 - farEnemy.pos.y) +
          Math.hypot(tr.x2 - farEnemy.pos.x, tr.y2 - farEnemy.pos.y)) *
        0.5;
      expect(dMid).toBeGreaterThanOrEqual(farEnemy.radius + 5);
      expect(dMid).toBeLessThanOrEqual(farEnemy.radius + 14.5);
    }

    const heroRangeTris = groundG.__triangles.filter(
      (tr) => tr.color === 0xfff3d1 && Math.abs(tr.alpha - 0.24) < 1e-6,
    );
    expect(heroRangeTris.length).toBeGreaterThanOrEqual(36);
    for (const tr of heroRangeTris) {
      const rFromHero =
        (Math.hypot(tr.x1 - player.pos.x, tr.y1 - player.pos.y) +
          Math.hypot(tr.x2 - player.pos.x, tr.y2 - player.pos.y)) *
        0.5;
      expect(rFromHero).toBeCloseTo(player.attackRange, 1);
    }

    // 2. Dead target, absent/null lock, dead player, self-lock, and allied target draw NOTHING
    const assertNoFocusVisuals = () => {
      expect(fxG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);
      expect(fxG.__strokes.filter((s) => s.color === 0xf5c451)).toHaveLength(0);
      expect(fxG.__lines.filter((l) => l.color === 0x93c5fd)).toHaveLength(0);
      expect(fxG.__triangles.filter((tr) => tr.color === 0x93c5fd)).toHaveLength(0);
      expect(
        groundG.__triangles.filter((tr) => tr.color === 0xfff3d1 && Math.abs(tr.alpha - 0.24) < 1e-6),
      ).toHaveLength(0);
    };

    // Dead target
    renderer.render(
      { ...farView, units: [...baseView.units, { ...farEnemy, alive: false, hp: 0 }] },
      [],
      1 / 60,
      null,
      null,
      { playerFocusTargetId: farEnemy.id },
    );
    assertNoFocusVisuals();

    // Null lock
    renderer.render(farView, [], 1 / 60, null, null, { playerFocusTargetId: null });
    assertNoFocusVisuals();

    // Dead player hero
    renderer.render(
      {
        ...farView,
        units: farView.units.map((u) => (u.id === player.id ? { ...u, alive: false, hp: 0 } : u)),
      },
      [],
      1 / 60,
      null,
      null,
      { playerFocusTargetId: farEnemy.id },
    );
    assertNoFocusVisuals();

    // Self-lock & ally-unit lock
    renderer.render(farView, [], 1 / 60, null, null, { playerFocusTargetId: player.id });
    assertNoFocusVisuals();
    renderer.render(farView, [], 1 / 60, null, null, { playerFocusTargetId: allyTower.id });
    assertNoFocusVisuals();

    // Victory / defeat phases suppress stale combat focus reticles
    renderer.render({ ...farView, phase: 'victory' }, [], 1 / 60, null, null, {
      playerFocusTargetId: farEnemy.id,
    });
    assertNoFocusVisuals();
    renderer.render({ ...farView, phase: 'defeat' }, [], 1 / 60, null, null, {
      playerFocusTargetId: farEnemy.id,
    });
    assertNoFocusVisuals();

    // Non-finite radius / coordinates never throw or emit NaN line endpoints
    const nanRadiusEnemy: UnitState = {
      ...farEnemy,
      id: 970102,
      pos: { x: player.pos.x, y: player.pos.y - 40 },
      radius: Number.NaN,
    };
    renderer.render(
      { ...farView, units: [...baseView.units, nanRadiusEnemy] },
      [],
      1 / 60,
      null,
      null,
      { playerFocusTargetId: nanRadiusEnemy.id },
    );
    const nanRadiusAmber = fxG.__lines.filter((l) => l.color === 0xf5c451);
    expect(nanRadiusAmber).toHaveLength(8);
    for (const seg of nanRadiusAmber) {
      expect(Number.isFinite(seg.x1)).toBe(true);
      expect(Number.isFinite(seg.y1)).toBe(true);
      expect(Number.isFinite(seg.x2)).toBe(true);
      expect(Number.isFinite(seg.y2)).toBe(true);
    }
    const nanPosEnemy: UnitState = {
      ...farEnemy,
      id: 970103,
      pos: { x: Number.NaN, y: player.pos.y - 40 },
    };
    renderer.render(
      { ...farView, units: [...baseView.units, nanPosEnemy] },
      [],
      1 / 60,
      null,
      null,
      { playerFocusTargetId: nanPosEnemy.id },
    );
    assertNoFocusVisuals();

    // 3. SimWorld.getHeroBasicTargetId read-only query alignment (hostile, dead, invalid hero, beast leash & returning)
    const pid = world.getReadOnlyWorldView().playerHeroId;
    expect(world.getHeroBasicTargetId(pid)).toBeNull();
    expect(world.getHeroBasicTargetId(-999)).toBeNull();
    expect(world.getHeroBasicTargetId(allyTower.id)).toBeNull();
    world.enqueueCommand({ type: 'start_wave_early' });
    world.step();
    const spawnedEnemy = world.getReadOnlyWorldView().units.find((u) => u.alive && u.team === 'enemy');
    expect(spawnedEnemy).toBeDefined();
    world.enqueueCommand({ type: 'basic_attack', heroId: pid, targetId: spawnedEnemy!.id });
    world.step();
    expect(world.getHeroBasicTargetId(pid)).toBe(spawnedEnemy!.id);

    const simInternal = world as unknown as {
      heroBasicTargets: Map<number, number>;
      unitById: Map<number, UnitState>;
      beastStates: Map<number, { returning: boolean; engaged: boolean; lairPos: { x: number; y: number } }>;
    };
    const liveEnemy = simInternal.unitById.get(spawnedEnemy!.id)!;
    liveEnemy.alive = false;
    expect(world.getHeroBasicTargetId(pid)).toBeNull();
    expect(simInternal.heroBasicTargets.get(pid)).toBe(spawnedEnemy!.id);

    // Woodland beast: dormant out-of-leash -> null; inside leash -> locked; returning -> null (all read-only!)
    const beastId = 980001;
    const livePlayer = simInternal.unitById.get(pid)!;
    const lairPos = { x: livePlayer.pos.x, y: livePlayer.pos.y - 420 };
    const syntheticBeast: UnitState = {
      ...player,
      id: beastId,
      kind: 'beast',
      team: 'neutral',
      isPlayer: false,
      alive: true,
      pos: { x: lairPos.x, y: lairPos.y },
      radius: 28,
      statuses: [],
    };
    simInternal.unitById.set(beastId, syntheticBeast);
    simInternal.beastStates.set(beastId, { returning: false, engaged: false, lairPos });
    simInternal.heroBasicTargets.set(pid, beastId);

    expect(world.getHeroBasicTargetId(pid)).toBeNull();
    expect(simInternal.heroBasicTargets.get(pid)).toBe(beastId);

    livePlayer.pos.y = lairPos.y + 200;
    expect(world.getHeroBasicTargetId(pid)).toBe(beastId);

    simInternal.beastStates.get(beastId)!.returning = true;
    expect(world.getHeroBasicTargetId(pid)).toBeNull();
    expect(simInternal.heroBasicTargets.get(pid)).toBe(beastId);

    // Dead player hero returns null without mutating heroBasicTargets
    simInternal.beastStates.get(beastId)!.returning = false;
    livePlayer.alive = false;
    expect(world.getHeroBasicTargetId(pid)).toBeNull();
    expect(simInternal.heroBasicTargets.get(pid)).toBe(beastId);

    // Strictly zero fillPath and zero Earcut calls across all 4 Graphics layers
    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  const createFullRecordingScene = () => {
    interface RecordedLine {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      width: number;
      color: number;
      alpha: number;
    }
    interface RecordedStroke {
      width: number;
      color: number;
      alpha: number;
    }
    interface RecordedTriangle {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      x3: number;
      y3: number;
      color: number;
      alpha: number;
    }
    interface FullGraphicMock {
      __counts: {
        fillPath: number;
        fillTriangle: number;
        strokePath: number;
        lineBetween: number;
        earcutCalls: number;
      };
      __lines: RecordedLine[];
      __strokes: RecordedStroke[];
      __triangles: RecordedTriangle[];
    }

    const createdGraphics: FullGraphicMock[] = [];
    const makeGraphic = (): FullGraphicMock => {
      const counts = { fillPath: 0, fillTriangle: 0, strokePath: 0, lineBetween: 0, earcutCalls: 0 };
      const lines: RecordedLine[] = [];
      const strokes: RecordedStroke[] = [];
      const triangles: RecordedTriangle[] = [];
      const activeLine = { width: 1, color: 0, alpha: 1 };
      const activeFill = { color: 0, alpha: 1 };
      const target: Record<string, unknown> = {
        __counts: counts,
        __lines: lines,
        __strokes: strokes,
        __triangles: triangles,
      };
      const proxy: Record<string, unknown> = new Proxy(target, {
        get(t, prop) {
          if (
            prop === '__counts' ||
            prop === '__lines' ||
            prop === '__strokes' ||
            prop === '__triangles'
          ) {
            return t[prop];
          }
          if (prop === 'destroy') {
            return () => {};
          }
          if (prop === 'clear') {
            return () => {
              lines.length = 0;
              strokes.length = 0;
              triangles.length = 0;
              return proxy;
            };
          }
          if (prop === 'lineStyle') {
            return (width = 1, color = 0, alpha = 1) => {
              activeLine.width = width;
              activeLine.color = color;
              activeLine.alpha = alpha;
              return proxy;
            };
          }
          if (prop === 'fillStyle') {
            return (color = 0, alpha = 1) => {
              activeFill.color = color;
              activeFill.alpha = alpha;
              return proxy;
            };
          }
          if (prop === 'fillPath') {
            return () => {
              counts.fillPath += 1;
              counts.earcutCalls += 1;
              return proxy;
            };
          }
          if (prop === 'fillTriangle') {
            return (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
              counts.fillTriangle += 1;
              triangles.push({
                x1,
                y1,
                x2,
                y2,
                x3,
                y3,
                color: activeFill.color,
                alpha: activeFill.alpha,
              });
              return proxy;
            };
          }
          if (prop === 'strokePath') {
            return () => {
              counts.strokePath += 1;
              strokes.push({
                width: activeLine.width,
                color: activeLine.color,
                alpha: activeLine.alpha,
              });
              return proxy;
            };
          }
          if (prop === 'lineBetween') {
            return (x1: number, y1: number, x2: number, y2: number) => {
              counts.lineBetween += 1;
              lines.push({
                x1,
                y1,
                x2,
                y2,
                width: activeLine.width,
                color: activeLine.color,
                alpha: activeLine.alpha,
              });
              return proxy;
            };
          }
          if (
            prop === 'fillCircle' ||
            prop === 'strokeCircle' ||
            prop === 'fillEllipse' ||
            prop === 'strokeEllipse' ||
            prop === 'arc'
          ) {
            return () => {
              counts.earcutCalls += 1;
              return proxy;
            };
          }
          return () => proxy;
        },
      });
      return proxy as unknown as FullGraphicMock;
    };

    const base = createMockScene();
    base.scene.cameras.main.scrollX = 0;
    base.scene.cameras.main.scrollY = 0;
    base.scene.cameras.main.width = 1280;
    base.scene.cameras.main.height = 720;
    base.scene.cameras.main.zoomX = 1;
    base.scene.cameras.main.zoomY = 1;
    base.scene.add.graphics = () => {
      const g = makeGraphic();
      createdGraphics.push(g);
      return g as unknown as Record<string, unknown>;
    };
    return { scene: base.scene, createdTexts: base.createdTexts, createdGraphics };
  };

  it('fixes Map 2 Twin-Altar blind spots: off-screen Beacon hits, lane-null past-Altar leak markers & compass, enemy-seizing/held Altar compass, and 5-tier priority order with zero Earcut', () => {
    const { scene, createdTexts, createdGraphics } = createFullRecordingScene();
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];
    const fxG = createdGraphics[3];

    const world = new SimWorld({
      seed: 20261298,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const baseAltar = world.getAltarView()!;
    const beacon = baseView.units.find((u) => u.id === baseView.beaconId)!;
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const rightOuterTower = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
    )!;

    // Position player on Left wing (180, 600) so Beacon, past-Altar raider, Boss, Altar, and Right tower all sit at distinct angles (>260px away)
    const playerPos = { x: 180, y: 600 };
    const repositionedUnits = baseView.units.map((u) =>
      u.id === player.id ? { ...u, pos: { ...playerPos } } : u,
    );
    const leakThresholdY = baseAltar.pos.y + baseAltar.radius + 40; // 820 + 148 + 40 = 1008

    const readCompass = () => {
      const needles = fxG.__lines.filter(
        (l) => l.color === 0xfff3d1 && Math.hypot(l.x1 - playerPos.x, l.y1 - playerPos.y) < 95,
      );
      const tris = fxG.__triangles.filter(
        (tr) => tr.color !== 0x0b1024 && Math.hypot(tr.x1 - playerPos.x, tr.y1 - playerPos.y) < 95,
      );
      if (needles.length === 0) {
        return null;
      }
      expect(needles).toHaveLength(1);
      expect(tris).toHaveLength(2);
      const n = needles[0];
      return {
        angle: Math.atan2(n.y2 - n.y1, n.x2 - n.x1),
        color: tris[0].color,
      };
    };

    const angleTo = (target: { x: number; y: number }) =>
      Math.atan2(target.y - playerPos.y, target.x - playerPos.x);

    // 1. Center-axis lane === null enemy below threshold (y = leakThresholdY - 1) & neutral Beast past threshold must NOT light leak marker or compass
    scene.cameras.main.scrollY = 420; // Viewport covers y = 260..1300 so (600, 1080) is on-screen while Beacon (1620) stays off-screen
    const preThresholdRaider: UnitState = {
      ...player,
      id: 971001,
      kind: 'minion',
      team: 'enemy',
      lane: null,
      isPlayer: false,
      heroId: undefined,
      minionArchetype: 'melee',
      pos: { x: 600, y: leakThresholdY - 1 },
      radius: 13,
      alive: true,
      statuses: [],
    };
    const southNeutralBeast: UnitState = {
      ...player,
      id: 971002,
      kind: 'beast',
      team: 'neutral',
      lane: null,
      isPlayer: false,
      heroId: undefined,
      bossId: 'beast_gloom_stag',
      pos: { x: 600, y: leakThresholdY + 120 },
      radius: 26,
      alive: true,
      statuses: [],
    };
    const neutralAltar = { ...baseAltar, active: true, owner: 'neutral' as const, control: 0, contested: false, enemiesInside: 0 };

    renderer.render(
      { ...baseView, phase: 'wave', tick: 100, units: [...repositionedUnits, preThresholdRaider, southNeutralBeast] },
      [],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(groundG.__strokes.filter((s) => s.color === 0xff3b5c)).toHaveLength(0);
    expect(fxG.__strokes.filter((s) => s.color === 0xff3b5c)).toHaveLength(0);
    expect(readCompass()).toBeNull();

    // 2. Center-axis lane === null raider at exact threshold (y = 1008) & past threshold (y = 1080) lights danger-red leak marker AND crisis compass
    const exactThresholdRaider: UnitState = {
      ...preThresholdRaider,
      id: 971006,
      pos: { x: 600, y: leakThresholdY },
    };
    renderer.render(
      { ...baseView, phase: 'wave', tick: 104, units: [...repositionedUnits, exactThresholdRaider] },
      [],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(groundG.__strokes.filter((s) => s.color === 0xff3b5c).length).toBeGreaterThan(0);
    const exactThresholdCompass = readCompass();
    expect(exactThresholdCompass).not.toBeNull();
    expect(exactThresholdCompass!.color).toBe(0xff3b5c);
    expect(exactThresholdCompass!.angle).toBeCloseTo(angleTo(exactThresholdRaider.pos), 3);

    const leakingRaider: UnitState = {
      ...preThresholdRaider,
      id: 971003,
      pos: { x: 600, y: leakThresholdY + 72 },
    };
    renderer.render(
      { ...baseView, phase: 'wave', tick: 105, units: [...repositionedUnits, leakingRaider] },
      [],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(groundG.__strokes.filter((s) => s.color === 0xff3b5c).length).toBeGreaterThan(0);
    expect(fxG.__strokes.filter((s) => s.color === 0xff3b5c).length).toBeGreaterThan(0);
    expect(
      fxG.__lines.some(
        (l) =>
          l.color === 0xfff3d1 &&
          Math.hypot(l.x1 - leakingRaider.pos.x, l.y1 - leakingRaider.pos.y) < 80,
      ),
    ).toBe(true);
    const raiderCompass = readCompass();
    expect(raiderCompass).not.toBeNull();
    expect(raiderCompass!.color).toBe(0xff3b5c);
    expect(raiderCompass!.angle).toBeCloseTo(angleTo(leakingRaider.pos), 3);

    // 3. Map 2 Altar compass boundary checks (control <= -35 uncontested with enemiesInside > 0, or owner === 'enemy')
    renderer.render(
      { ...baseView, phase: 'wave', tick: 120, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...neutralAltar, enemiesInside: 1, control: -34 },
    );
    expect(readCompass()).toBeNull();

    renderer.render(
      { ...baseView, phase: 'wave', tick: 121, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...neutralAltar, contested: true, enemiesInside: 2, control: -60 },
    );
    expect(readCompass()).toBeNull();

    renderer.render(
      { ...baseView, phase: 'wave', tick: 122, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...neutralAltar, enemiesInside: 0, control: -60 },
    );
    expect(readCompass()).toBeNull();

    // Inactive Altar (e.g., Wave 1 before Altar activates) must NOT fire P4 compass even if owner === 'enemy'
    renderer.render(
      { ...baseView, phase: 'wave', tick: 122, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...baseAltar, active: false, owner: 'enemy', control: -100, contested: false, enemiesInside: 2 },
    );
    expect(readCompass()).toBeNull();

    renderer.render(
      { ...baseView, phase: 'wave', tick: 123, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...neutralAltar, enemiesInside: 2, control: -35 },
    );
    const seizingAltarCompass = readCompass();
    expect(seizingAltarCompass).not.toBeNull();
    expect(seizingAltarCompass!.color).toBe(0xff3b5c);
    expect(seizingAltarCompass!.angle).toBeCloseTo(angleTo(baseAltar.pos), 3);

    renderer.render(
      { ...baseView, phase: 'wave', tick: 124, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...baseAltar, active: true, owner: 'enemy', control: -100, contested: false, enemiesInside: 0 },
    );
    const enemyOwnedAltarCompass = readCompass();
    expect(enemyOwnedAltarCompass).not.toBeNull();
    expect(enemyOwnedAltarCompass!.color).toBe(0xff3b5c);
    expect(enemyOwnedAltarCompass!.angle).toBeCloseTo(angleTo(baseAltar.pos), 3);

    // 4. Full 5-tier priority ladder: Off-screen Beacon hit (P1) > Leaking center raider (P2) > Boss (P3) > Enemy Altar (P4) > Sieged damaged tower (P5)
    scene.cameras.main.scrollY = 0; // maxY = 880 -> Beacon at y = 1620 is STRICTLY OFF-SCREEN
    const bossUnit: UnitState = {
      ...player,
      id: 971004,
      kind: 'boss',
      team: 'enemy',
      lane: 'right',
      isPlayer: false,
      heroId: undefined,
      bossId: 'boss_ironmaw',
      pos: { x: 1020, y: 420 },
      radius: 34,
      alive: true,
      name: '裂垣铁颚',
      statuses: [],
    };
    const siegerEnemy: UnitState = {
      ...preThresholdRaider,
      id: 971005,
      lane: 'right',
      pos: { x: rightOuterTower.pos.x, y: rightOuterTower.pos.y - 60 },
    };
    const damagedTowerUnits = repositionedUnits.map((u) =>
      u.id === rightOuterTower.id ? { ...u, hp: Math.round(u.maxHp * 0.45) } : u,
    );
    const enemyAltar = {
      ...baseAltar,
      active: true,
      owner: 'enemy' as const,
      control: -100,
      contested: false,
      enemiesInside: 0,
    };
    const offscreenBeaconHit: SimEvent = {
      type: 'damage',
      tick: 400,
      sourceId: leakingRaider.id,
      targetId: baseView.beaconId,
      amount: 24,
      damageType: 'physical',
      blocked: 0,
      pos: { ...beacon.pos },
    };

    // P1: Off-screen Beacon hit recorded BEFORE isVisiblePos check -> compass points at Beacon in 0xff3b5c
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 400,
        units: [...damagedTowerUnits, leakingRaider, bossUnit, siegerEnemy],
      },
      [offscreenBeaconHit],
      1 / 60,
      null,
      null,
      null,
      enemyAltar,
    );
    expect(createdTexts.some((t) => t.visible && t.text === '★ 烽火台受袭!')).toBe(false);
    const p1Compass = readCompass();
    expect(p1Compass).not.toBeNull();
    expect(p1Compass!.color).toBe(0xff3b5c);
    expect(p1Compass!.angle).toBeCloseTo(angleTo(beacon.pos), 3);

    // Exact 180-tick persistence boundary (tick = 580 -> age = 180) still points at Beacon
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 580,
        units: [...damagedTowerUnits, leakingRaider, bossUnit, siegerEnemy],
      },
      [],
      1 / 60,
      null,
      null,
      null,
      enemyAltar,
    );
    const p1EdgeCompass = readCompass();
    expect(p1EdgeCompass).not.toBeNull();
    expect(p1EdgeCompass!.color).toBe(0xff3b5c);
    expect(p1EdgeCompass!.angle).toBeCloseTo(angleTo(beacon.pos), 3);

    // Tick = 581 (age = 181 > 180): Beacon hit expires -> falls through to P2 (leaking lane === null raider)
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 581,
        units: [...damagedTowerUnits, leakingRaider, bossUnit, siegerEnemy],
      },
      [],
      1 / 60,
      null,
      null,
      null,
      enemyAltar,
    );
    const p2Compass = readCompass();
    expect(p2Compass).not.toBeNull();
    expect(p2Compass!.color).toBe(0xff3b5c);
    expect(p2Compass!.angle).toBeCloseTo(angleTo(leakingRaider.pos), 3);

    // Remove leaking raider -> falls through to P3 (live Milestone Boss, violet-pink 0xf2a8ff)
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 582,
        units: [...damagedTowerUnits, bossUnit, siegerEnemy],
      },
      [],
      1 / 60,
      null,
      null,
      null,
      enemyAltar,
    );
    const p3Compass = readCompass();
    expect(p3Compass).not.toBeNull();
    expect(p3Compass!.color).toBe(0xf2a8ff);
    expect(p3Compass!.angle).toBeCloseTo(angleTo(bossUnit.pos), 3);

    // Remove Boss -> falls through to P4 (enemy-held Astral Altar, danger red 0xff3b5c)
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 583,
        units: [...damagedTowerUnits, siegerEnemy],
      },
      [],
      1 / 60,
      null,
      null,
      null,
      enemyAltar,
    );
    const p4Compass = readCompass();
    expect(p4Compass).not.toBeNull();
    expect(p4Compass!.color).toBe(0xff3b5c);
    expect(p4Compass!.angle).toBeCloseTo(angleTo(baseAltar.pos), 3);

    // Flip Altar to ally -> falls through to P5 (damaged sieged Right outer tower, amber-gold 0xffe07d)
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 584,
        units: [...damagedTowerUnits, siegerEnemy],
      },
      [],
      1 / 60,
      null,
      null,
      null,
      { ...enemyAltar, owner: 'ally', control: 100 },
    );
    const p5Compass = readCompass();
    expect(p5Compass).not.toBeNull();
    expect(p5Compass!.color).toBe(0xffe07d);
    expect(p5Compass!.angle).toBeCloseTo(angleTo(rightOuterTower.pos), 3);

    // Cross-wave transition (wave -> prep -> next wave within < 180 ticks, e.g. start_wave_early) clears stale Beacon hit
    renderer.render(
      { ...baseView, phase: 'wave', tick: 650, units: repositionedUnits },
      [{ ...offscreenBeaconHit, tick: 650 }],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(readCompass()).not.toBeNull();
    renderer.render(
      { ...baseView, phase: 'prep', tick: 660, units: repositionedUnits },
      [{ type: 'phase_change', tick: 660, phase: 'prep', wave: 2 }],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    renderer.render(
      { ...baseView, phase: 'wave', tick: 700, units: repositionedUnits },
      [{ type: 'phase_change', tick: 700, phase: 'wave', wave: 2 }],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(readCompass()).toBeNull();

    // reset() clears lastBeaconHitTick (-99999) so stale off-screen hits never bleed into a fresh run
    renderer.render(
      { ...baseView, phase: 'wave', tick: 700, units: repositionedUnits },
      [{ ...offscreenBeaconHit, tick: 700 }],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(readCompass()).not.toBeNull();
    renderer.reset();
    renderer.render(
      { ...baseView, phase: 'wave', tick: 710, units: repositionedUnits },
      [],
      1 / 60,
      null,
      null,
      null,
      neutralAltar,
    );
    expect(readCompass()).toBeNull();

    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('renders W20 Eclipse Sovereign 「冠冕碎裂」 golden starburst, one-shot callout, and 2s golden Boss vulnerability ring with strictly zero danger red and zero Earcut', () => {
    const { scene, createdTexts, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice(0, 28);
    const unitG = createdGraphics[2];
    const fxG = createdGraphics[3];

    const world = new SimWorld({
      seed: 20261299,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Place Eclipse Sovereign within 140px of player hero (<=260px so compass stays quiet) and north of leak threshold
    const bossPos = { x: 600, y: 540 };
    const eclipseBoss: UnitState = {
      ...player,
      id: 96001,
      kind: 'boss',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      bossId: 'boss_eclipse_sovereign',
      pos: { ...bossPos },
      radius: 42,
      hp: 5200,
      maxHp: 10000,
      shield: 0,
      alive: true,
      name: '永夜蚀主',
      statuses: [],
    };
    const unitsWithBoss = [
      ...baseView.units.map((u) => (u.id === player.id ? { ...u, pos: { x: 600, y: 680 } } : u)),
      eclipseBoss,
    ];

    const assertZeroDangerRed = () => {
      for (const g of createdGraphics) {
        expect(g.__lines.filter((l) => l.color === 0xff3b5c)).toHaveLength(0);
        expect(g.__strokes.filter((s) => s.color === 0xff3b5c)).toHaveLength(0);
        expect(g.__triangles.filter((tr) => tr.color === 0xff3b5c)).toHaveLength(0);
      }
      const effects = (
        renderer as unknown as { effects: Array<{ active: boolean; kind: string; color: number }> }
      ).effects;
      expect(effects.some((e) => e.active && e.color === 0xff3b5c)).toBe(false);
    };

    // Baseline before Crown Shatter: no golden vulnerability ring on Boss
    renderer.render({ ...baseView, phase: 'wave', tick: 499, units: unitsWithBoss }, [], 1 / 60);
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xfff8dc)).toHaveLength(0);
    assertZeroDangerRed();

    // Frame 1 (tick 500): canonical 24-tick 「冠冕碎裂」 burst zone spawns -> golden burst VFX, one-shot callout & 2s vulnerability ring
    const shatterZone = {
      id: 96501,
      team: 'enemy' as const,
      sourceId: eclipseBoss.id,
      pos: { ...bossPos },
      radius: 78,
      remainingTicks: 24,
      totalTicks: 24,
      color: 0xffd966,
      isDangerToPlayer: false,
      label: '冠冕碎裂',
    };
    renderer.render(
      { ...baseView, phase: 'wave', tick: 500, units: unitsWithBoss, zones: [shatterZone] },
      [],
      1 / 60,
    );

    const calloutSlots = poolTexts.filter(
      (t) => t.visible && t.text === '★ 冠冕碎裂 · +25%易伤!',
    );
    expect(calloutSlots).toHaveLength(1);
    expect(calloutSlots[0].style.color).toBe('#ffe58f');
    const firstCalloutSetCalls = calloutSlots[0].setTextCalls;

    const activeEffects = (
      renderer as unknown as { effects: Array<{ active: boolean; kind: string; color: number }> }
    ).effects.filter((e) => e.active);
    expect(activeEffects.some((e) => e.kind === 'pillar' && e.color === 0xffd966)).toBe(true);
    expect(activeEffects.some((e) => e.kind === 'ring' && e.color === 0xf5c451)).toBe(true);
    expect(activeEffects.some((e) => e.kind === 'spark' && e.color === 0xffd966)).toBe(true);
    expect(activeEffects.some((e) => e.kind === 'spark' && e.color === 0xfff8dc)).toBe(true);

    // Ongoing crown-shatter fracture lines + crystal shards on fxGraphics
    expect(fxG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(6);
    expect(fxG.__lines.filter((l) => l.color === 0xfff8dc).length).toBeGreaterThanOrEqual(6);
    expect(
      fxG.__triangles.filter((tr) => tr.color === 0xffd966 || tr.color === 0xfff8dc),
    ).toHaveLength(12);

    // Boss 2s vulnerability ring: 16 dashed ribbon quads (32 fillTriangles in 0xffd966) + 4 golden notches (0xf5c451) + 4 star-white highlights (0xfff8dc)
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(32);
    expect(unitG.__lines.filter((l) => l.color === 0xffd966)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(4);
    expect(unitG.__lines.filter((l) => l.color === 0xfff8dc)).toHaveLength(4);
    assertZeroDangerRed();

    // Frame 2 (tick 501): same zone id still active -> NO duplicate callout
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 501,
        units: unitsWithBoss,
        zones: [{ ...shatterZone, remainingTicks: 23 }],
      },
      [],
      1 / 60,
    );
    expect(calloutSlots[0].setTextCalls).toBe(firstCalloutSetCalls);

    // Frame 3 (tick 560, 1.0s elapsed): 24-tick burst zone is gone, yet Boss 2s vulnerability ring persists!
    renderer.render(
      { ...baseView, phase: 'wave', tick: 560, units: unitsWithBoss, zones: [] },
      [],
      1 / 60,
    );
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(32);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(4);
    expect(unitG.__lines.filter((l) => l.color === 0xfff8dc)).toHaveLength(4);
    assertZeroDangerRed();

    // Frame 4 (tick 620, exact 2.0s = 120 ticks elapsed): vulnerability ring expires cleanly
    renderer.render(
      { ...baseView, phase: 'wave', tick: 620, units: unitsWithBoss, zones: [] },
      [],
      1 / 60,
    );
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xfff8dc)).toHaveLength(0);

    // Off-screen crown shatter still records 2s vulnerability ring when camera pans back, and reset() clears it cleanly
    scene.cameras.main.scrollY = 1200; // Boss at y = 540 is off-screen
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 700,
        units: unitsWithBoss,
        zones: [{ ...shatterZone, id: 96502 }],
      },
      [],
      1 / 60,
    );
    scene.cameras.main.scrollY = 200;
    renderer.render(
      { ...baseView, phase: 'wave', tick: 750, units: unitsWithBoss, zones: [] },
      [],
      1 / 60,
    );
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(32);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(4);
    assertZeroDangerRed();

    // Tick rewind before shatter onset (650 < 700) purges stale window instead of drawing a phantom vulnerability ring
    renderer.render(
      { ...baseView, phase: 'wave', tick: 650, units: unitsWithBoss, zones: [] },
      [],
      1 / 60,
    );
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);

    // Re-trigger at tick 700, then verify reset() clears cleanly
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 700,
        units: unitsWithBoss,
        zones: [{ ...shatterZone, id: 96503 }],
      },
      [],
      1 / 60,
    );
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(32);

    renderer.reset();
    renderer.render(
      { ...baseView, phase: 'wave', tick: 760, units: unitsWithBoss, zones: [] },
      [],
      1 / 60,
    );
    expect(unitG.__triangles.filter((tr) => tr.color === 0xffd966)).toHaveLength(0);
    expect(unitG.__lines.filter((l) => l.color === 0xf5c451)).toHaveLength(0);

    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('renders distinct zero-Earcut hero hard-CC branches for stun, root, silence, and taunt (tracking taunt source direction) without danger red', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 500;
    const renderer = new BattlefieldRenderer(scene as never);
    const unitG = createdGraphics[2];

    const world = new SimWorld({
      seed: 20261300,
      mode: 'standard_three_lane',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Place enemy taunter directly WEST of player (angle = PI) while player faces EAST (facing = 0)
    const taunter: UnitState = {
      ...player,
      id: 97701,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      minionArchetype: 'melee',
      pos: { x: player.pos.x - 200, y: player.pos.y },
      radius: 14,
      alive: true,
      statuses: [],
    };

    const renderWithStatuses = (statuses: UnitState['statuses']) => {
      const units = [
        ...baseView.units.map((u) =>
          u.id === player.id ? { ...u, facing: 0, statuses } : u,
        ),
        taunter,
      ];
      renderer.render({ ...baseView, phase: 'prep', tick: 80, units }, [], 1 / 60);
    };

    const heroRenderR = Math.max(player.radius * 1.65, 31);
    const countCcMarkers = () => {
      const allTauntTris = unitG.__triangles.filter((tr) => tr.color === 0xe85d3f);
      const tauntPointerTris = allTauntTris.filter(
        (tr) => Math.hypot(tr.x1 - player.pos.x, tr.y1 - player.pos.y) > heroRenderR + 16,
      );
      return {
        stunRingTris: unitG.__triangles.filter(
          (tr) => tr.color === 0xffc83d && Math.abs(tr.alpha - 0.94) < 1e-6,
        ).length,
        stunStarStrokes: unitG.__strokes.filter((s) => s.color === 0xfff5c0).length,
        stunStarTris: unitG.__triangles.filter(
          (tr) => tr.color === 0xffc83d && Math.abs(tr.alpha - 0.96) < 1e-6,
        ).length,
        rootOuterStrokes: unitG.__strokes.filter((s) => s.color === 0xb87cff).length,
        rootInnerStrokes: unitG.__strokes.filter((s) => s.color === 0x4fd1c5).length,
        rootPinLines: unitG.__lines.filter((l) => l.color === 0x4fd1c5).length,
        silenceHexStrokes: unitG.__strokes.filter((s) => s.color === 0x7c8cf8).length,
        silenceBarLines: unitG.__lines.filter((l) => l.color === 0x7c8cf8),
        silenceCrossLines: unitG.__lines.filter((l) => l.color === 0x67e8f9),
        tauntRingTris: allTauntTris.length - tauntPointerTris.length,
        tauntChevronLines: unitG.__lines.filter((l) => l.color === 0xffa97a).length,
        tauntTris: tauntPointerTris,
        dangerRedUnitPrimitives:
          unitG.__lines.filter((l) => l.color === 0xff3b5c).length +
          unitG.__strokes.filter((s) => s.color === 0xff3b5c).length +
          unitG.__triangles.filter((tr) => tr.color === 0xff3b5c).length,
      };
    };

    // Baseline & expired statuses (remainingTicks === 0) emit ZERO CC primitives
    renderWithStatuses([]);
    const baseCounts = countCcMarkers();
    expect(baseCounts.stunRingTris).toBe(0);
    expect(baseCounts.rootOuterStrokes).toBe(0);
    expect(baseCounts.silenceHexStrokes).toBe(0);
    expect(baseCounts.tauntRingTris).toBe(0);
    expect(baseCounts.dangerRedUnitPrimitives).toBe(0);

    renderWithStatuses([
      { id: 'exp_stun', kind: 'stun', sourceId: taunter.id, remainingTicks: 0, magnitude: 1 },
      { id: 'exp_root', kind: 'root', sourceId: taunter.id, remainingTicks: 0, magnitude: 1 },
      { id: 'exp_sil', kind: 'silence', sourceId: taunter.id, remainingTicks: 0, magnitude: 1 },
      { id: 'exp_tnt', kind: 'taunt', sourceId: taunter.id, remainingTicks: 0, magnitude: 1 },
    ]);
    const expiredCounts = countCcMarkers();
    expect(expiredCounts.stunRingTris).toBe(0);
    expect(expiredCounts.rootOuterStrokes).toBe(0);
    expect(expiredCounts.silenceHexStrokes).toBe(0);
    expect(expiredCounts.tauntRingTris).toBe(0);

    // 1. Stun branch: bright amber-gold dizzy dashed ribbon ring (10 quads = 20 tris) + twin orbiting 4-point stun stars
    renderWithStatuses([
      { id: 'cc_stun', kind: 'stun', sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
    ]);
    const stun = countCcMarkers();
    expect(stun.stunRingTris).toBe(20);
    expect(stun.stunStarStrokes).toBe(2);
    expect(stun.stunStarTris).toBe(16);
    expect(stun.rootOuterStrokes).toBe(0);
    expect(stun.silenceHexStrokes).toBe(0);
    expect(stun.tauntRingTris).toBe(0);
    expect(stun.dangerRedUnitPrimitives).toBe(0);

    // 2. Root branch: ice-violet outer diamond + dark-cyan inner diamond + 4 corner shackle pins
    renderWithStatuses([
      { id: 'cc_root', kind: 'root', sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
    ]);
    const root = countCcMarkers();
    expect(root.rootOuterStrokes).toBe(1);
    expect(root.rootInnerStrokes).toBe(1);
    expect(root.rootPinLines).toBe(4);
    expect(root.stunRingTris).toBe(0);
    expect(root.silenceHexStrokes).toBe(0);
    expect(root.tauntRingTris).toBe(0);
    expect(root.dangerRedUnitPrimitives).toBe(0);

    // 3. Silence branch: indigo-violet hex seal ring + 3 vertical seal bars + 2 diagonal ice-cyan cross-slash bars
    //    drawn cleanly below the Mana bar bottom (`barY + 11.3 = player.pos.y - r - 12.7`) with zero overlap
    renderWithStatuses([
      { id: 'cc_sil', kind: 'silence', sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
    ]);
    const silence = countCcMarkers();
    const heroR = Math.max(player.radius * 1.65, 31);
    const manaBarBottomY = player.pos.y - heroR - 24 + 11.3;
    expect(silence.silenceHexStrokes).toBe(1);
    expect(silence.silenceBarLines).toHaveLength(3);
    for (const bar of silence.silenceBarLines) {
      expect(bar.x1).toBeCloseTo(bar.x2, 4);
      expect(Math.abs(bar.y2 - bar.y1)).toBeGreaterThanOrEqual(8);
      expect(Math.min(bar.y1, bar.y2)).toBeGreaterThan(manaBarBottomY);
    }
    expect(silence.silenceCrossLines).toHaveLength(2);
    for (const slash of silence.silenceCrossLines) {
      expect(Math.abs(slash.x2 - slash.x1)).toBeGreaterThanOrEqual(12);
      expect(Math.abs(slash.y2 - slash.y1)).toBeGreaterThanOrEqual(8);
      expect(Math.min(slash.y1, slash.y2)).toBeGreaterThan(manaBarBottomY);
    }
    expect(silence.stunRingTris).toBe(0);
    expect(silence.rootOuterStrokes).toBe(0);
    expect(silence.tauntRingTris).toBe(0);
    expect(silence.dangerRedUnitPrimitives).toBe(0);

    // 4. Taunt branch: copper-crimson aggro dashed ribbon ring (12 quads = 24 tris) + directional chevron aimed WEST toward taunter (despite facing EAST)
    renderWithStatuses([
      { id: 'cc_tnt', kind: 'taunt', sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
    ]);
    const taunt = countCcMarkers();
    expect(taunt.tauntRingTris).toBe(24);
    expect(taunt.tauntChevronLines).toBe(3);
    expect(taunt.tauntTris).toHaveLength(1);
    expect(taunt.tauntTris[0].x1).toBeLessThan(player.pos.x - 45);
    expect(taunt.tauntTris[0].y1).toBeCloseTo(player.pos.y, 2);
    expect(taunt.stunRingTris).toBe(0);
    expect(taunt.rootOuterStrokes).toBe(0);
    expect(taunt.silenceHexStrokes).toBe(0);
    expect(taunt.dangerRedUnitPrimitives).toBe(0);

    // Taunt with missing sourceId falls back cleanly to unit.facing (EAST -> x1 > player.pos.x + 45)
    renderWithStatuses([
      { id: 'cc_tnt_fallback', kind: 'taunt', sourceId: 999999, remainingTicks: 60, magnitude: 1 },
    ]);
    const tauntFallback = countCcMarkers();
    expect(tauntFallback.tauntTris).toHaveLength(1);
    expect(tauntFallback.tauntTris[0].x1).toBeGreaterThan(player.pos.x + 45);

    // Multi-taunt parity with combat.ts getActiveTauntSourceId: FIRST active taunt wins (WEST taunter beats EAST taunter),
    // and a dead taunt source falls back cleanly to unit.facing (EAST)
    const eastTaunter: UnitState = {
      ...taunter,
      id: 97702,
      pos: { x: player.pos.x + 200, y: player.pos.y },
    };
    renderer.render(
      {
        ...baseView,
        phase: 'prep',
        tick: 81,
        units: [
          ...baseView.units.map((u) =>
            u.id === player.id
              ? {
                  ...u,
                  facing: 0,
                  statuses: [
                    { id: 'cc_tnt_first', kind: 'taunt' as const, sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
                    { id: 'cc_tnt_second', kind: 'taunt' as const, sourceId: eastTaunter.id, remainingTicks: 60, magnitude: 1 },
                  ],
                }
              : u,
          ),
          taunter,
          eastTaunter,
        ],
      },
      [],
      1 / 60,
    );
    const multiTaunt = countCcMarkers();
    expect(multiTaunt.tauntTris).toHaveLength(1);
    expect(multiTaunt.tauntTris[0].x1).toBeLessThan(player.pos.x - 45);

    renderer.render(
      {
        ...baseView,
        phase: 'prep',
        tick: 82,
        units: [
          ...baseView.units.map((u) =>
            u.id === player.id
              ? {
                  ...u,
                  facing: 0,
                  statuses: [
                    { id: 'cc_tnt_dead', kind: 'taunt' as const, sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
                  ],
                }
              : u,
          ),
          { ...taunter, alive: false },
        ],
      },
      [],
      1 / 60,
    );
    const deadTaunterFallback = countCcMarkers();
    expect(deadTaunterFallback.tauntTris).toHaveLength(1);
    expect(deadTaunterFallback.tauntTris[0].x1).toBeGreaterThan(player.pos.x + 45);

    // 5. Simultaneous multi-CC (root + silence) renders both distinct motifs concurrently
    renderWithStatuses([
      { id: 'cc_root2', kind: 'root', sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
      { id: 'cc_sil2', kind: 'silence', sourceId: taunter.id, remainingTicks: 60, magnitude: 1 },
    ]);
    const combo = countCcMarkers();
    expect(combo.rootOuterStrokes).toBe(1);
    expect(combo.rootPinLines).toBe(4);
    expect(combo.silenceHexStrokes).toBe(1);
    expect(combo.silenceBarLines).toHaveLength(3);
    expect(combo.silenceCrossLines).toHaveLength(2);
    expect(combo.dangerRedUnitPrimitives).toBe(0);

    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('renders 3s in-wave rift pre-spawn charge rings and 4 centripetal rays with contraction/culling and suppresses them in prep, clear, >3s, and endgame states', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 0; // Covers y = -160..880 -> all 3 northern rifts (y = 140) visible
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];

    const world = new SimWorld({
      seed: 20261311,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();

    const getChargePrimitives = () => ({
      purpleTris: groundG.__triangles.filter((tr) => tr.color === 0xc084fc),
      goldRingTris: groundG.__triangles.filter((tr) => tr.color === 0xffd27a),
      goldRayLines: groundG.__lines.filter((l) => l.color === 0xffd27a),
      dangerRedTotal: createdGraphics.reduce(
        (sum, g) =>
          sum +
          g.__lines.filter((l) => l.color === 0xff3b5c).length +
          g.__strokes.filter((s) => s.color === 0xff3b5c).length +
          g.__triangles.filter((tr) => tr.color === 0xff3b5c).length,
        0,
      ),
    });

    // 1. Must NOT draw in prep (even when <= 180 ticks), wave > 180 (240), clear (<= 0), NaN, or victory/defeat
    const suppressedCases: Array<Partial<SimWorldView>> = [
      { phase: 'prep', phaseRemainingTicks: 120 },
      { phase: 'wave', phaseRemainingTicks: 240 },
      { phase: 'wave', phaseRemainingTicks: 0 },
      { phase: 'wave', phaseRemainingTicks: -15 },
      { phase: 'wave', phaseRemainingTicks: Number.NaN },
      { phase: 'victory', phaseRemainingTicks: 120 },
      { phase: 'defeat', phaseRemainingTicks: 120 },
    ];
    for (const overrides of suppressedCases) {
      renderer.render({ ...baseView, ...overrides }, [], 1 / 60);
      const res = getChargePrimitives();
      expect(res.purpleTris).toHaveLength(0);
      expect(res.goldRingTris).toHaveLength(0);
      expect(res.goldRayLines).toHaveLength(0);
      expect(res.dangerRedTotal).toBe(0);
    }

    // 2. Active wave at phaseRemainingTicks = 120 (chargeProgress = 1/3):
    //    3 visible rifts * (16 violet outer ribbon quads [32 tris] + 12 amber-gold inner ribbon quads [24 tris] + 4 centripetal rays)
    renderer.render({ ...baseView, phase: 'wave', phaseRemainingTicks: 120 }, [], 1 / 60);
    const charge120 = getChargePrimitives();
    expect(charge120.purpleTris).toHaveLength(96);
    expect(charge120.goldRingTris).toHaveLength(72);
    expect(charge120.goldRayLines).toHaveLength(12);
    expect(charge120.dangerRedTotal).toBe(0);

    const midPurple120 = charge120.purpleTris.filter((tr) => Math.abs(tr.x1 - 600) < 120);
    const midGoldRing120 = charge120.goldRingTris.filter((tr) => Math.abs(tr.x1 - 600) < 120);
    const midRays120 = charge120.goldRayLines.filter((l) => Math.abs(l.x1 - 600) < 120);
    expect(midPurple120).toHaveLength(32);
    expect(midGoldRing120).toHaveLength(24);
    expect(midRays120).toHaveLength(4);

    const midOuterRadius120 =
      (Math.hypot(midPurple120[0].x1 - 600, midPurple120[0].y1 - 140) +
        Math.hypot(midPurple120[0].x2 - 600, midPurple120[0].y2 - 140)) *
      0.5;
    expect(midOuterRadius120).toBeCloseTo(82, 1);
    expect(midPurple120[0].alpha).toBeCloseTo(0.28 + 0.62 / 3, 3);

    // 3. Advancing into final 1s (phaseRemainingTicks = 30, chargeProgress = 5/6):
    //    ring contracts strictly inward and alpha intensifies monotonically
    renderer.render({ ...baseView, phase: 'wave', phaseRemainingTicks: 30 }, [], 1 / 60);
    const charge30 = getChargePrimitives();
    const midPurple30 = charge30.purpleTris.filter((tr) => Math.abs(tr.x1 - 600) < 120);
    const midRays30 = charge30.goldRayLines.filter((l) => Math.abs(l.x1 - 600) < 120);
    expect(midPurple30).toHaveLength(32);
    expect(midRays30).toHaveLength(4);
    const midOuterRadius30 =
      (Math.hypot(midPurple30[0].x1 - 600, midPurple30[0].y1 - 140) +
        Math.hypot(midPurple30[0].x2 - 600, midPurple30[0].y2 - 140)) *
      0.5;
    expect(midOuterRadius30).toBeCloseTo(64, 1);
    expect(midOuterRadius30).toBeLessThan(midOuterRadius120);
    expect(midPurple30[0].alpha).toBeGreaterThan(midPurple120[0].alpha);
    expect(charge30.dangerRedTotal).toBe(0);

    // 4. Off-screen viewport culling suppresses charge primitives cleanly
    scene.cameras.main.scrollY = 900; // minY = 740 -> northern rifts at y = 140 are off-screen
    renderer.render({ ...baseView, phase: 'wave', phaseRemainingTicks: 60 }, [], 1 / 60);
    const culled = getChargePrimitives();
    expect(culled.purpleTris).toHaveLength(0);
    expect(culled.goldRingTris).toHaveLength(0);
    expect(culled.goldRayLines).toHaveLength(0);

    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('renders zero-Earcut plinth cracks and under-siege (0xff3b5c) vs safe-repair (0xffb84d) durability rings ONLY on living ally towers at <=30% HP', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200; // Mid outer tower at (600, 620) centered on-screen
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];
    const unitG = createdGraphics[2];

    const world = new SimWorld({
      seed: 20261312,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const towerRenderR = Math.max(midOuter.radius * 1.32, 40);
    const plinthInradius = towerRenderR * 0.92 * Math.cos(Math.PI / 8);

    const readTowerDamageCues = () => ({
      darkCracks: unitG.__lines.filter((l) => l.color === 0x120e16),
      emberCracks: unitG.__lines.filter((l) => l.color === 0xff9436),
      dangerRingTris: groundG.__triangles.filter((tr) => tr.color === 0xff3b5c && tr.alpha >= 0.5),
      amberRingTris: groundG.__triangles.filter((tr) => tr.color === 0xffb84d && tr.alpha >= 0.4),
    });

    const unitsWithMidTower = (patch: Partial<UnitState>, extraUnits: UnitState[] = []): UnitState[] => [
      ...baseView.units.map((u) => (u.id === midOuter.id ? { ...u, ...patch } : u)),
      ...extraUnits,
    ];

    // 1. 50% HP and 31% HP living towers, plus destroyed ruins -> ZERO cracks & ZERO low-HP rings
    for (const patch of [
      { hp: Math.round(midOuter.maxHp * 0.5) },
      { hp: Math.ceil(midOuter.maxHp * 0.31) },
      { alive: false, hp: 0 },
    ]) {
      renderer.render(
        { ...baseView, phase: 'wave', tick: 100, units: unitsWithMidTower(patch) },
        [],
        1 / 60,
      );
      const cues = readTowerDamageCues();
      expect(cues.darkCracks).toHaveLength(0);
      expect(cues.emberCracks).toHaveLength(0);
      expect(cues.dangerRingTris).toHaveLength(0);
      expect(cues.amberRingTris).toHaveLength(0);
    }

    // 2. 25% HP living tower out of siege (no nearby enemy, no recent hit):
    //    3 sharp 2-segment rock+ember cracks strictly inside plinth octagon + slow amber 0xffb84d dashed ribbon ring (14 quads = 28 tris), ZERO danger red
    const criticalPatch = { hp: Math.round(midOuter.maxHp * 0.25) };
    renderer.render(
      { ...baseView, phase: 'wave', tick: 110, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    const safeCues = readTowerDamageCues();
    expect(safeCues.darkCracks).toHaveLength(6);
    expect(safeCues.emberCracks).toHaveLength(6);
    for (const seg of safeCues.darkCracks) {
      expect(Math.hypot(seg.x1 - midOuter.pos.x, seg.y1 - midOuter.pos.y)).toBeLessThan(plinthInradius);
      expect(Math.hypot(seg.x2 - midOuter.pos.x, seg.y2 - midOuter.pos.y)).toBeLessThan(plinthInradius);
    }
    expect(safeCues.amberRingTris).toHaveLength(28);
    expect(safeCues.dangerRingTris).toHaveLength(0);

    // Exact 30% HP boundary also renders cracks + warning ring
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 111,
        units: unitsWithMidTower({ hp: midOuter.maxHp * 0.3 }),
      },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().darkCracks).toHaveLength(6);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    // 3. 25% HP living tower with enemy actively besieging within 280px (north of leak line):
    //    switches to pulsing danger red 0xff3b5c dashed ribbon ring (16 quads = 32 tris) while keeping plinth cracks
    const besieger: UnitState = {
      ...player,
      id: 981001,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      minionArchetype: 'melee',
      pos: { x: midOuter.pos.x, y: midOuter.pos.y - 120 },
      radius: 13,
      alive: true,
      statuses: [],
    };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 120,
        units: unitsWithMidTower(criticalPatch, [besieger]),
      },
      [],
      1 / 60,
    );
    const siegeCues = readTowerDamageCues();
    expect(siegeCues.darkCracks).toHaveLength(6);
    expect(siegeCues.emberCracks).toHaveLength(6);
    expect(siegeCues.dangerRingTris).toHaveLength(32);
    expect(siegeCues.amberRingTris).toHaveLength(0);

    // Neutral woodland beast within 280px must NOT falsely flag danger-red siege
    const nearbyBeast: UnitState = {
      ...besieger,
      id: 981002,
      kind: 'beast',
      team: 'neutral',
      lane: null,
      minionArchetype: undefined,
      bossId: 'beast_gloom_stag',
    };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 125,
        units: unitsWithMidTower(criticalPatch, [nearbyBeast]),
      },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    // 4. 25% HP living tower with NO enemy within 280px, struck by recent enemy damage event:
    //    triggers danger-red under-siege warning for 180 ticks, then reverts to warm amber 0xffb84d
    const towerHitEvent: SimEvent = {
      type: 'damage',
      tick: 300,
      sourceId: 981099,
      targetId: midOuter.id,
      amount: 45,
      damageType: 'magic',
      blocked: 0,
      pos: { ...midOuter.pos },
    };
    renderer.render(
      { ...baseView, phase: 'wave', tick: 300, units: unitsWithMidTower(criticalPatch) },
      [towerHitEvent],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(32);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(0);

    // Exact 180-tick persistence boundary still warns in danger red
    renderer.render(
      { ...baseView, phase: 'wave', tick: 480, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(32);

    // Tick 481 (age 181 > 180): reverts cleanly to warm amber repair prompt
    renderer.render(
      { ...baseView, phase: 'wave', tick: 481, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    // Transitioning to prep clears recent hit memory immediately
    renderer.render(
      { ...baseView, phase: 'wave', tick: 500, units: unitsWithMidTower(criticalPatch) },
      [{ ...towerHitEvent, tick: 500 }],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(32);
    renderer.render(
      { ...baseView, phase: 'prep', tick: 510, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    // 5. Shield full-absorb hit (amount === 0, blocked > 0) still triggers danger-red under-siege ring
    const shieldAbsorbHit: SimEvent = {
      ...towerHitEvent,
      tick: 550,
      amount: 0,
      blocked: 60,
    };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 550,
        units: unitsWithMidTower({ ...criticalPatch, shield: 200 }),
      },
      [shieldAbsorbHit],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(32);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(0);

    // 6. tower_destroyed clears lastTowerHitTickById even before the 180-tick window expires
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 555,
        units: unitsWithMidTower({ alive: false, hp: 0 }),
      },
      [
        {
          type: 'tower_destroyed',
          tick: 555,
          towerId: midOuter.id,
          lane: 'mid',
          tier: 'outer',
          pos: { ...midOuter.pos },
        },
      ],
      1 / 60,
    );
    renderer.render(
      { ...baseView, phase: 'wave', tick: 560, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    // 7. reset() clears lastTowerHitTickById immediately
    renderer.render(
      { ...baseView, phase: 'wave', tick: 600, units: unitsWithMidTower(criticalPatch) },
      [{ ...towerHitEvent, tick: 600 }],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(32);
    renderer.reset();
    renderer.render(
      { ...baseView, phase: 'wave', tick: 610, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    // 8. Time rewind (currentTick < lastHitTick) automatically purges stale hit record
    renderer.render(
      { ...baseView, phase: 'wave', tick: 700, units: unitsWithMidTower(criticalPatch) },
      [{ ...towerHitEvent, tick: 700 }],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(32);
    renderer.render(
      { ...baseView, phase: 'wave', tick: 650, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);
    renderer.render(
      { ...baseView, phase: 'wave', tick: 720, units: unitsWithMidTower(criticalPatch) },
      [],
      1 / 60,
    );
    expect(readTowerDamageCues().dangerRingTris).toHaveLength(0);
    expect(readTowerDamageCues().amberRingTris).toHaveLength(28);

    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('renders zero-Earcut stun/root/silence rings on Bosses, Beasts, and high-threat enemy minions (clear of HP bars) without cluttering regular fodder minions', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200; // Covers y = 40..1080
    const renderer = new BattlefieldRenderer(scene as never);
    const unitG = createdGraphics[2];

    const world = new SimWorld({
      seed: 20261313,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    const targetPos = { x: 600, y: 460 }; // Well north of mid outer tower (620) -> never triggers leak red
    const readEnemyCc = () => ({
      stunRingTris: unitG.__triangles.filter(
        (tr) => tr.color === 0xffd966 && Math.abs(tr.alpha - 0.94) < 1e-6,
      ),
      stunStarTris: unitG.__triangles.filter(
        (tr) => tr.color === 0xffd966 && Math.abs(tr.alpha - 0.96) < 1e-6,
      ),
      stunStarStrokes: unitG.__strokes.filter((s) => s.color === 0xfff8dc),
      rootOuterStrokes: unitG.__strokes.filter((s) => s.color === 0x9b8cff),
      rootInnerStrokes: unitG.__strokes.filter((s) => s.color === 0x5eead4),
      rootPinLines: unitG.__lines.filter((l) => l.color === 0x5eead4),
      silenceHexStrokes: unitG.__strokes.filter((s) => s.color === 0x7dd3fc),
      silenceLines: unitG.__lines.filter((l) => l.color === 0x7dd3fc),
      dangerRedUnitPrimitives:
        unitG.__lines.filter((l) => l.color === 0xff3b5c).length +
        unitG.__strokes.filter((s) => s.color === 0xff3b5c).length +
        unitG.__triangles.filter((tr) => tr.color === 0xff3b5c).length,
    });

    const makeBoss = (statuses: UnitState['statuses']): UnitState => ({
      ...player,
      id: 982001,
      kind: 'boss',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      bossId: 'boss_ironmaw',
      pos: { ...targetPos },
      radius: 34,
      hp: 4500,
      maxHp: 6000,
      shield: 0,
      alive: true,
      name: '裂垣铁颚',
      statuses,
    });

    const renderTarget = (extraUnits: UnitState[]) => {
      renderer.render(
        { ...baseView, phase: 'wave', tick: 200, units: [...baseView.units, ...extraUnits] },
        [],
        1 / 60,
      );
    };

    // 1. Boss baseline & expired/non-finite statuses emit ZERO CC primitives
    renderTarget([makeBoss([])]);
    let cc = readEnemyCc();
    expect(cc.stunRingTris).toHaveLength(0);
    expect(cc.rootOuterStrokes).toHaveLength(0);
    expect(cc.silenceLines).toHaveLength(0);
    expect(cc.dangerRedUnitPrimitives).toBe(0);

    renderTarget([
      makeBoss([
        { id: 'exp_s', kind: 'stun', sourceId: player.id, remainingTicks: 0, magnitude: 1 },
        { id: 'neg_r', kind: 'root', sourceId: player.id, remainingTicks: -4, magnitude: 1 },
        { id: 'nan_i', kind: 'silence', sourceId: player.id, remainingTicks: Number.NaN, magnitude: 1 },
      ]),
    ]);
    cc = readEnemyCc();
    expect(cc.stunRingTris).toHaveLength(0);
    expect(cc.rootOuterStrokes).toHaveLength(0);
    expect(cc.silenceLines).toHaveLength(0);

    // 2. Boss individual stun / root / silence branches + silence HP-bar anti-overlap check
    renderTarget([
      makeBoss([{ id: 'b_stun', kind: 'stun', sourceId: player.id, remainingTicks: 45, magnitude: 1 }]),
    ]);
    cc = readEnemyCc();
    expect(cc.stunRingTris).toHaveLength(24);
    expect(cc.stunStarTris).toHaveLength(16);
    expect(cc.stunStarStrokes).toHaveLength(2);
    expect(cc.rootOuterStrokes).toHaveLength(0);
    expect(cc.silenceLines).toHaveLength(0);
    expect(cc.dangerRedUnitPrimitives).toBe(0);

    renderTarget([
      makeBoss([{ id: 'b_root', kind: 'root', sourceId: player.id, remainingTicks: 60, magnitude: 1 }]),
    ]);
    cc = readEnemyCc();
    expect(cc.rootOuterStrokes).toHaveLength(1);
    expect(cc.rootInnerStrokes).toHaveLength(1);
    expect(cc.rootPinLines).toHaveLength(4);
    expect(cc.stunRingTris).toHaveLength(0);
    expect(cc.silenceLines).toHaveLength(0);
    expect(cc.dangerRedUnitPrimitives).toBe(0);

    renderTarget([
      makeBoss([{ id: 'b_sil', kind: 'silence', sourceId: player.id, remainingTicks: 60, magnitude: 1 }]),
    ]);
    cc = readEnemyCc();
    const bossRenderR = Math.max(34 * 1.18, 34);
    const bossHpBarBottomY = targetPos.y - bossRenderR - 18 + 8.5 + 1;
    expect(cc.silenceHexStrokes).toHaveLength(1);
    expect(cc.silenceLines).toHaveLength(5);
    const verticalBars = cc.silenceLines.filter((l) => Math.abs(l.x1 - l.x2) < 1e-4);
    const crossSlashes = cc.silenceLines.filter(
      (l) => Math.abs(l.x2 - l.x1) >= 12 && Math.abs(l.y2 - l.y1) >= 6,
    );
    expect(verticalBars).toHaveLength(3);
    expect(crossSlashes).toHaveLength(2);
    for (const seg of cc.silenceLines) {
      expect(Math.min(seg.y1, seg.y2)).toBeGreaterThan(targetPos.y + bossRenderR);
      expect(Math.min(seg.y1, seg.y2)).toBeGreaterThan(bossHpBarBottomY + 40);
    }
    expect(cc.dangerRedUnitPrimitives).toBe(0);

    // 3. Awakened Woodland Beast (kind: 'beast', team: 'neutral') renders all 3 CC rings concurrently
    const allThreeCc: UnitState['statuses'] = [
      { id: 'c1', kind: 'stun', sourceId: player.id, remainingTicks: 50, magnitude: 1 },
      { id: 'c2', kind: 'root', sourceId: player.id, remainingTicks: 50, magnitude: 1 },
      { id: 'c3', kind: 'silence', sourceId: player.id, remainingTicks: 50, magnitude: 1 },
    ];
    const beast: UnitState = {
      ...makeBoss(allThreeCc),
      id: 982002,
      kind: 'beast',
      team: 'neutral',
      lane: null,
      bossId: 'beast_gloom_stag',
      radius: 28,
      name: '幽林角兽',
    };
    renderTarget([beast]);
    cc = readEnemyCc();
    expect(cc.stunRingTris).toHaveLength(24);
    expect(cc.stunStarTris).toHaveLength(16);
    expect(cc.rootOuterStrokes).toHaveLength(1);
    expect(cc.rootPinLines).toHaveLength(4);
    expect(cc.silenceHexStrokes).toHaveLength(1);
    expect(cc.silenceLines).toHaveLength(5);
    expect(cc.dangerRedUnitPrimitives).toBe(0);

    // 4. All 6 high-threat enemy minion categories render CC cleanly & strictly below their HP bar
    const makeEnemyMinion = (id: number, overrides: Partial<UnitState>): UnitState => ({
      ...player,
      id,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      pos: { ...targetPos },
      radius: 15,
      hp: 300,
      maxHp: 400,
      shield: 0,
      alive: true,
      name: '夜潮兵',
      minionArchetype: 'melee',
      statuses: allThreeCc,
      ...overrides,
    });

    const highThreatCases: UnitState[] = [
      makeEnemyMinion(982010, { name: '夜潮蚀塔使', minionArchetype: 'healer' }),
      makeEnemyMinion(982011, { name: '夜隙唤潮者', minionArchetype: 'healer' }),
      makeEnemyMinion(982012, { name: '夜潮精英', minionArchetype: 'elite' }),
      makeEnemyMinion(982013, { name: '狂怒步卒', minionArchetype: 'melee', eliteAffix: 'frenzy' }),
      makeEnemyMinion(982014, { name: '攻城车', minionArchetype: 'siege' }),
      makeEnemyMinion(982015, { name: '夜爆体', minionArchetype: 'bomber' }),
    ];
    for (const unit of highThreatCases) {
      renderTarget([unit]);
      cc = readEnemyCc();
      expect(cc.stunRingTris).toHaveLength(24);
      expect(cc.stunStarTris).toHaveLength(16);
      expect(cc.rootOuterStrokes).toHaveLength(1);
      expect(cc.rootPinLines).toHaveLength(4);
      expect(cc.silenceHexStrokes).toHaveLength(1);
      expect(cc.silenceLines).toHaveLength(5);
      for (const seg of cc.silenceLines) {
        // Minion HP bar sits at y - r - 9 (bottom y - r - 3.5); silence badge sits strictly below body (y + r + ...)
        expect(Math.min(seg.y1, seg.y2)).toBeGreaterThan(targetPos.y + 24);
      }
      expect(cc.dangerRedUnitPrimitives).toBe(0);
    }

    // 5. Regular fodder enemy minions & allied minions MUST NOT emit CC rings (zero screen clutter)
    const fodderAndAllyUnits: UnitState[] = [
      makeEnemyMinion(982020, { name: '夜潮步卒', minionArchetype: 'melee', pos: { x: 500, y: 450 } }),
      makeEnemyMinion(982021, { name: '夜潮矢手', minionArchetype: 'ranged', pos: { x: 540, y: 450 } }),
      makeEnemyMinion(982022, { name: '夜翼蝠', minionArchetype: 'flying', flying: true, pos: { x: 580, y: 450 } }),
      makeEnemyMinion(982023, { name: '夜盾卫', minionArchetype: 'shield', pos: { x: 620, y: 450 } }),
      makeEnemyMinion(982024, { name: '烛侍', minionArchetype: 'healer', pos: { x: 660, y: 450 } }),
      makeEnemyMinion(982025, { name: '夜潮分裂体', minionArchetype: 'melee', pos: { x: 700, y: 450 } }),
      makeEnemyMinion(982026, { name: '夜隙幼影', minionArchetype: 'melee', pos: { x: 740, y: 450 } }),
      makeEnemyMinion(982027, {
        team: 'ally',
        name: '友军攻城车',
        minionArchetype: 'siege',
        pos: { x: 600, y: 500 },
      }),
    ];
    renderTarget(fodderAndAllyUnits);
    cc = readEnemyCc();
    expect(cc.stunRingTris).toHaveLength(0);
    expect(cc.stunStarTris).toHaveLength(0);
    expect(cc.rootOuterStrokes).toHaveLength(0);
    expect(cc.rootPinLines).toHaveLength(0);
    expect(cc.silenceHexStrokes).toHaveLength(0);
    expect(cc.silenceLines).toHaveLength(0);
    expect(cc.dangerRedUnitPrimitives).toBe(0);

    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('[Render-Audit #3] reuses zero-alloc riftPositionsScratch across frames in getLaneRiftPositions', () => {
    const { scene } = createMockScene();
    const renderer = new BattlefieldRenderer(scene as unknown as import('phaser').Scene);
    const world = new SimWorld({
      seed: 20261298,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const view = world.getReadOnlyWorldView();
    const getRifts = (
      renderer as unknown as {
        getLaneRiftPositions: (v: SimWorldView) => Array<{ x: number; y: number }>;
      }
    ).getLaneRiftPositions.bind(renderer);

    const first = getRifts(view);
    const second = getRifts(view);
    expect(first).toHaveLength(3); // left, right + twin_altar center raider spawn
    expect(second).toBe(first);

    renderer.destroy();
    expect(first).toHaveLength(0);
  });

  it('renders zero-Earcut in-world ally tower target sightlines and 4 right-angle lock brackets (0xffe08a normal vs 0xfff0b3 high-threat/Boss) with 18-tick hold and auto-cleanup', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200; // Mid outer tower at (600, 620) centered on-screen
    const renderer = new BattlefieldRenderer(scene as never);
    const unitG = createdGraphics[2];

    const world = new SimWorld({
      seed: 20261321,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const brazierX = midOuter.pos.x;
    const brazierY = midOuter.pos.y - 9;

    const makeEnemy = (id: number, overrides: Partial<UnitState> = {}): UnitState => ({
      ...player,
      id,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      minionArchetype: 'melee',
      pos: { x: midOuter.pos.x, y: midOuter.pos.y - 140 },
      radius: 13,
      hp: 300,
      maxHp: 400,
      shield: 0,
      alive: true,
      name: '夜潮步卒',
      statuses: [],
      ...overrides,
    });

    const makeShot = (
      id: number,
      sourceId: number,
      targetId: number | null,
      team: ProjectileState['team'] = 'ally',
    ): ProjectileState => ({
      id,
      team,
      sourceId,
      targetId,
      pos: { x: brazierX, y: brazierY - 30 },
      vel: { x: 0, y: -520 },
      speed: 520,
      radius: 5,
      damage: 70,
      damageType: 'physical',
      ttlTicks: 24,
      color: 0xf2b84b,
    });

    const readSightlines = () => ({
      normalLines: unitG.__lines.filter((l) => l.color === 0xffe08a),
      highThreatLines: unitG.__lines.filter((l) => l.color === 0xfff0b3),
      dangerRedTotal: createdGraphics.reduce(
        (sum, g) =>
          sum +
          g.__lines.filter((l) => l.color === 0xff3b5c).length +
          g.__strokes.filter((s) => s.color === 0xff3b5c).length +
          g.__triangles.filter((tr) => tr.color === 0xff3b5c).length,
        0,
      ),
    });

    const assertSightlineGeometry = (
      lines: typeof unitG.__lines,
      target: UnitState,
      expectedWidth: number,
      expectedAlpha: number,
    ) => {
      expect(lines).toHaveLength(9);
      const beam = lines.find(
        (l) =>
          Math.abs(l.x1 - brazierX) < 1e-4 &&
          Math.abs(l.y1 - brazierY) < 1e-4 &&
          Math.abs(l.x2 - target.pos.x) < 1e-4 &&
          Math.abs(l.y2 - target.pos.y) < 1e-4,
      );
      expect(beam).toBeDefined();
      expect(beam!.width).toBeCloseTo(expectedWidth, 4);
      expect(beam!.alpha).toBeCloseTo(expectedAlpha, 4);

      const brackets = lines.filter((l) => l !== beam);
      expect(brackets).toHaveLength(8);
      const expectedLockR = target.radius + 4;
      let horizCount = 0;
      let vertCount = 0;
      for (const seg of brackets) {
        expect(Math.abs(seg.x1 - target.pos.x)).toBeCloseTo(expectedLockR, 4);
        expect(Math.abs(seg.y1 - target.pos.y)).toBeCloseTo(expectedLockR, 4);
        expect(Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1)).toBeCloseTo(5, 4);
        if (Math.abs(seg.y2 - seg.y1) < 1e-4) horizCount += 1;
        if (Math.abs(seg.x2 - seg.x1) < 1e-4) vertCount += 1;
      }
      expect(horizCount).toBe(4);
      expect(vertCount).toBe(4);
    };

    const normalEnemy = makeEnemy(985001);
    const deadEnemy = makeEnemy(985002, { alive: false, hp: 0 });

    // 1. Baseline & non-qualifying projectiles (no shots, targetId: null, hero shot, dead target, ally target) emit ZERO sightlines
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 90,
        units: [...baseView.units, normalEnemy, deadEnemy],
        projectiles: [
          makeShot(71001, midOuter.id, null),
          makeShot(71002, player.id, normalEnemy.id),
          makeShot(71003, midOuter.id, deadEnemy.id),
          makeShot(71004, midOuter.id, player.id),
        ],
      },
      [],
      1 / 60,
    );
    let sight = readSightlines();
    expect(sight.normalLines).toHaveLength(0);
    expect(sight.highThreatLines).toHaveLength(0);
    expect(sight.dangerRedTotal).toBe(0);

    // 2. Normal enemy targeted by living ally tower -> warm amber-gold 0xffe08a sightline (1.3 / 0.34) + 4 lock corners
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 100,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71010, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    sight = readSightlines();
    expect(sight.highThreatLines).toHaveLength(0);
    expect(sight.dangerRedTotal).toBe(0);
    assertSightlineGeometry(sight.normalLines, normalEnemy, 1.3, 0.34);

    // 3. 18-tick visual hold with projectiles cleared: tracks moving target up to tick 118, auto-expires at tick 119
    const movedNormal: UnitState = { ...normalEnemy, pos: { x: midOuter.pos.x + 18, y: midOuter.pos.y - 120 } };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 118,
        units: [...baseView.units, movedNormal],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    sight = readSightlines();
    assertSightlineGeometry(sight.normalLines, movedNormal, 1.3, 0.34);

    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 119,
        units: [...baseView.units, movedNormal],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    sight = readSightlines();
    expect(sight.normalLines).toHaveLength(0);
    expect(sight.highThreatLines).toHaveLength(0);

    // 4. All high-threat enemies & Boss -> bright star-gold 0xfff0b3 sightline (1.8 / 0.56) + 4 lock corners, 0 danger red
    const highThreatTargets: UnitState[] = [
      makeEnemy(985010, { name: '攻城车', minionArchetype: 'siege', radius: 17 }),
      makeEnemy(985011, { name: '夜爆体', minionArchetype: 'bomber', radius: 14 }),
      makeEnemy(985012, { name: '夜潮蚀塔使', minionArchetype: 'healer', radius: 15 }),
      makeEnemy(985013, { name: '夜隙唤潮者', minionArchetype: 'healer', radius: 16 }),
      makeEnemy(985014, { name: '夜潮精英', minionArchetype: 'elite', radius: 18 }),
      makeEnemy(985015, { name: '狂怒步卒', minionArchetype: 'melee', eliteAffix: 'frenzy', radius: 14 }),
      makeEnemy(985016, {
        kind: 'boss',
        name: '裂垣铁颚',
        bossId: 'boss_ironmaw',
        minionArchetype: undefined,
        radius: 34,
      }),
    ];
    for (let idx = 0; idx < highThreatTargets.length; idx++) {
      const target = highThreatTargets[idx];
      renderer.render(
        {
          ...baseView,
          phase: 'wave',
          tick: 150 + idx,
          units: [...baseView.units, target],
          projectiles: [makeShot(71020 + idx, midOuter.id, target.id)],
        },
        [],
        1 / 60,
      );
      sight = readSightlines();
      expect(sight.normalLines).toHaveLength(0);
      expect(sight.dangerRedTotal).toBe(0);
      assertSightlineGeometry(sight.highThreatLines, target, 1.8, 0.56);
    }

    // 5. Overlapping target within <= 4px of tower brazier skips zero-length beam cleanly (no NaN), keeping 8 finite brackets
    const overlappingEnemy = makeEnemy(985020, { pos: { x: brazierX + 2, y: brazierY - 1 } });
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 190,
        units: [...baseView.units, overlappingEnemy],
        projectiles: [makeShot(71030, midOuter.id, overlappingEnemy.id)],
      },
      [],
      1 / 60,
    );
    sight = readSightlines();
    expect(sight.normalLines).toHaveLength(8);
    for (const seg of sight.normalLines) {
      expect(Number.isFinite(seg.x1)).toBe(true);
      expect(Number.isFinite(seg.y1)).toBe(true);
      expect(Number.isFinite(seg.x2)).toBe(true);
      expect(Number.isFinite(seg.y2)).toBe(true);
      expect(Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1)).toBeCloseTo(5, 4);
    }

    // 6. Target death auto-clears sightline immediately (does not resurrect if id reappears without a new shot)
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 200,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71040, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 205,
        units: [...baseView.units, { ...normalEnemy, alive: false, hp: 0 }],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 206,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // 7. Switching phase to 'prep' auto-clears sightline immediately even if returning to 'wave' within 18 ticks
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 250,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71050, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.render(
      {
        ...baseView,
        phase: 'prep',
        tick: 255,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 260,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // 8. tower_destroyed auto-clears sightline cache immediately
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 300,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71060, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 305,
        units: [
          ...baseView.units.map((u) => (u.id === midOuter.id ? { ...u, alive: false, hp: 0 } : u)),
          normalEnemy,
        ],
        projectiles: [],
      },
      [
        {
          type: 'tower_destroyed',
          tick: 305,
          towerId: midOuter.id,
          lane: 'mid',
          tier: 'outer',
          pos: { ...midOuter.pos },
        },
      ],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 310,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // 9. Time rewind (currentTick < untilTick - 18) auto-clears and never resurrects on subsequent forward ticks
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 400,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71070, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 399,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 405,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // 10. reset() clears cached tower sightlines and scratch arrays cleanly
    const sightlineInternals = renderer as unknown as {
      towerTargetIdByTowerId: Map<number, number>;
      towerTargetUntilTickByTowerId: Map<number, number>;
      lastSightlineTick: number;
      riftPositionsScratch: Array<{ x: number; y: number }>;
      unitByIdScratch: Map<number, UnitState>;
      scratchEnemies: UnitState[];
      towerSiegeFlagsScratch: number[];
    };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 500,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71080, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.reset();
    expect(sightlineInternals.lastSightlineTick).toBe(-Infinity);
    expect(sightlineInternals.riftPositionsScratch).toHaveLength(0);
    expect(sightlineInternals.unitByIdScratch.size).toBe(0);
    expect(sightlineInternals.scratchEnemies).toHaveLength(0);
    expect(sightlineInternals.towerSiegeFlagsScratch).toHaveLength(0);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 505,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(readSightlines().highThreatLines).toHaveLength(0);
    expect(readSightlines().dangerRedTotal).toBe(0);

    // 11. Target out of range (> tower.attackRange + 40) drops sightline and clears cache
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 520,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71090, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(true);

    const outOfRangeEnemy: UnitState = {
      ...normalEnemy,
      pos: { x: midOuter.pos.x, y: midOuter.pos.y - (midOuter.attackRange + 45) },
    };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 525,
        units: [...baseView.units, outOfRangeEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(readSightlines().highThreatLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    expect(sightlineInternals.towerTargetUntilTickByTowerId.has(midOuter.id)).toBe(false);

    // Returning inside range without a new shot must not resurrect cleared lock
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 526,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // In-flight projectile whose target is already past attackRange + 40 neither draws nor caches
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 530,
        units: [...baseView.units, outOfRangeEnemy],
        projectiles: [makeShot(71091, midOuter.id, outOfRangeEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);

    // 12. Viewport culling + off-screen time rewind (400 -> off-screen 399) + within-window rewind (400 -> 410 -> 405)
    renderer.reset();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 400,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71095, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);

    // Pan camera far south so midOuter (y=620) is strictly culled (minY - pad = 1540 > 620)
    scene.cameras.main.scrollY = 2000;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 401,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(readSightlines().highThreatLines).toHaveLength(0);

    // Panning back within the 18-tick hold window still renders the valid lock
    scene.cameras.main.scrollY = 200;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 402,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);

    // Off-screen time rewind: 400 -> off-screen 399 invalidates cache so panning back at 405 never resurrects
    renderer.reset();
    scene.cameras.main.scrollY = 200;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 400,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71096, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    scene.cameras.main.scrollY = 2000;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 399,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    expect(sightlineInternals.towerTargetUntilTickByTowerId.has(midOuter.id)).toBe(false);
    scene.cameras.main.scrollY = 200;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 405,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // Within-window rewind: 400 -> 410 -> 405 clears cache immediately and never resurrects at 412
    renderer.reset();
    scene.cameras.main.scrollY = 200;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 400,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71097, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 410,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 405,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 412,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // Off-screen target death prunes cached lock immediately before camera pans back
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 420,
        units: [...baseView.units, normalEnemy],
        projectiles: [makeShot(71098, midOuter.id, normalEnemy.id)],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(9);
    scene.cameras.main.scrollY = 2000;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 425,
        units: [...baseView.units, { ...normalEnemy, alive: false, hp: 0 }],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    scene.cameras.main.scrollY = 200;
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 426,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // 13. Enemy tower & dead ally tower firing never record or draw ally sightlines
    renderer.reset();
    scene.cameras.main.scrollY = 200;
    const enemyTower: UnitState = {
      ...midOuter,
      id: 985050,
      team: 'enemy',
      pos: { x: midOuter.pos.x + 120, y: midOuter.pos.y - 60 },
      alive: true,
      name: '夜潮魔塔',
    };
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 600,
        units: [...baseView.units, enemyTower, normalEnemy],
        projectiles: [
          makeShot(71100, enemyTower.id, player.id, 'enemy'),
          makeShot(71101, enemyTower.id, normalEnemy.id, 'ally'),
          makeShot(71102, midOuter.id, normalEnemy.id, 'enemy'),
        ],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(readSightlines().highThreatLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(enemyTower.id)).toBe(false);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);

    // Dead ally tower with an in-flight ally projectile neither records nor draws a sightline
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 610,
        units: [
          ...baseView.units.map((u) => (u.id === midOuter.id ? { ...u, alive: false, hp: 0 } : u)),
          normalEnemy,
        ],
        projectiles: [makeShot(71103, midOuter.id, normalEnemy.id, 'ally')],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(readSightlines().highThreatLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    expect(sightlineInternals.towerTargetUntilTickByTowerId.has(midOuter.id)).toBe(false);
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        tick: 611,
        units: [...baseView.units, normalEnemy],
        projectiles: [],
      },
      [],
      1 / 60,
    );
    expect(readSightlines().normalLines).toHaveLength(0);

    // 14. Non-finite coordinates / radius / tick and exact zero-distance emit zero NaN segments and do not throw
    const assertAllSegmentsFinite = () => {
      for (const g of createdGraphics) {
        for (const seg of g.__lines) {
          expect(Number.isFinite(seg.x1)).toBe(true);
          expect(Number.isFinite(seg.y1)).toBe(true);
          expect(Number.isFinite(seg.x2)).toBe(true);
          expect(Number.isFinite(seg.y2)).toBe(true);
        }
      }
    };

    const nanPosTarget = makeEnemy(985060, { pos: { x: Number.NaN, y: midOuter.pos.y - 120 } });
    expect(() =>
      renderer.render(
        {
          ...baseView,
          phase: 'wave',
          tick: 650,
          units: [...baseView.units, nanPosTarget],
          projectiles: [makeShot(71110, midOuter.id, nanPosTarget.id)],
        },
        [],
        1 / 60,
      ),
    ).not.toThrow();
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    assertAllSegmentsFinite();

    expect(() =>
      renderer.render(
        {
          ...baseView,
          phase: 'wave',
          tick: 651,
          units: [
            ...baseView.units.map((u) =>
              u.id === midOuter.id ? { ...u, pos: { x: Number.NaN, y: u.pos.y } } : u,
            ),
            normalEnemy,
          ],
          projectiles: [makeShot(71111, midOuter.id, normalEnemy.id)],
        },
        [],
        1 / 60,
      ),
    ).not.toThrow();
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    assertAllSegmentsFinite();

    const nanRadiusTarget = makeEnemy(985061, { radius: Number.NaN });
    expect(() =>
      renderer.render(
        {
          ...baseView,
          phase: 'wave',
          tick: 652,
          units: [...baseView.units, nanRadiusTarget],
          projectiles: [makeShot(71112, midOuter.id, nanRadiusTarget.id)],
        },
        [],
        1 / 60,
      ),
    ).not.toThrow();
    const nanRadiusLines = readSightlines().normalLines;
    expect(nanRadiusLines).toHaveLength(9);
    // Fallback sanitized radius (12) -> lockR = 16
    const nanRadiusBrackets = nanRadiusLines.filter(
      (l) => !(Math.abs(l.x1 - brazierX) < 1e-4 && Math.abs(l.y1 - brazierY) < 1e-4),
    );
    expect(nanRadiusBrackets).toHaveLength(8);
    for (const seg of nanRadiusBrackets) {
      expect(Math.abs(seg.x1 - nanRadiusTarget.pos.x)).toBeCloseTo(16, 4);
      expect(Math.abs(seg.y1 - nanRadiusTarget.pos.y)).toBeCloseTo(16, 4);
      expect(Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1)).toBeCloseTo(5, 4);
    }
    assertAllSegmentsFinite();

    expect(() =>
      renderer.render(
        {
          ...baseView,
          phase: 'wave',
          tick: Number.NaN,
          units: [...baseView.units, normalEnemy],
          projectiles: [makeShot(71113, midOuter.id, normalEnemy.id)],
        },
        [],
        1 / 60,
      ),
    ).not.toThrow();
    expect(readSightlines().normalLines).toHaveLength(0);
    expect(sightlineInternals.towerTargetIdByTowerId.has(midOuter.id)).toBe(false);
    assertAllSegmentsFinite();

    const zeroDistTarget = makeEnemy(985062, { pos: { x: brazierX, y: brazierY } });
    expect(() =>
      renderer.render(
        {
          ...baseView,
          phase: 'wave',
          tick: 660,
          units: [...baseView.units, zeroDistTarget],
          projectiles: [makeShot(71114, midOuter.id, zeroDistTarget.id)],
        },
        [],
        1 / 60,
      ),
    ).not.toThrow();
    expect(readSightlines().normalLines).toHaveLength(8);
    assertAllSegmentsFinite();

    // 15. Real SimWorld end-to-end integration: step genuine wave until an ally tower fires and verify sightline + 4 brackets
    const liveScenePack = createFullRecordingScene();
    const liveRenderer = new BattlefieldRenderer(liveScenePack.scene as never);
    const liveUnitG = liveScenePack.createdGraphics[2];
    const liveWorld = new SimWorld({
      seed: 20261322,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    liveWorld.enqueueCommand({ type: 'start_wave_early' });

    let liveSnapshot: SimWorldView | null = null;
    let liveEvents: SimEvent[] = [];
    let firingTower: UnitState | null = null;
    let firingTarget: UnitState | null = null;

    for (let step = 0; step < 600; step++) {
      const evs = liveWorld.step();
      const ro = liveWorld.getReadOnlyWorldView();
      if (ro.phase !== 'wave' || ro.projectiles.length === 0) {
        continue;
      }
      for (let i = 0; i < ro.projectiles.length; i++) {
        const p = ro.projectiles[i];
        if (p.team !== 'ally' || p.targetId === null || p.targetId === undefined) {
          continue;
        }
        const src = ro.units.find(
          (u) => u.id === p.sourceId && u.kind === 'tower' && u.team === 'ally' && u.alive,
        );
        const tgt = ro.units.find((u) => u.id === p.targetId && u.alive && u.team !== 'ally');
        if (src && tgt) {
          liveSnapshot = liveWorld.getWorldView();
          liveEvents = evs;
          firingTower = liveSnapshot.units.find((u) => u.id === src.id) ?? null;
          firingTarget = liveSnapshot.units.find((u) => u.id === tgt.id) ?? null;
          break;
        }
      }
      if (liveSnapshot !== null && firingTower !== null && firingTarget !== null) {
        break;
      }
    }

    expect(liveSnapshot).not.toBeNull();
    expect(firingTower).not.toBeNull();
    expect(firingTarget).not.toBeNull();

    liveScenePack.scene.cameras.main.scrollX = firingTower!.pos.x - 640;
    liveScenePack.scene.cameras.main.scrollY = firingTower!.pos.y - 360;
    liveRenderer.render(liveSnapshot!, liveEvents, 1 / 60);

    const liveSightLines = liveUnitG.__lines.filter(
      (l) => l.color === 0xffe08a || l.color === 0xfff0b3,
    );
    const liveBrazierX = firingTower!.pos.x;
    const liveBrazierY = firingTower!.pos.y - 9;
    const liveBeam = liveSightLines.find(
      (l) =>
        Math.abs(l.x1 - liveBrazierX) < 1e-4 &&
        Math.abs(l.y1 - liveBrazierY) < 1e-4 &&
        Math.abs(l.x2 - firingTarget!.pos.x) < 1e-4 &&
        Math.abs(l.y2 - firingTarget!.pos.y) < 1e-4,
    );
    expect(liveBeam).toBeDefined();

    const expectedLiveRadius =
      Number.isFinite(firingTarget!.radius) && firingTarget!.radius > 0
        ? firingTarget!.radius
        : 12;
    const liveLockR = expectedLiveRadius + 4;
    const liveBrackets = liveSightLines.filter(
      (l) =>
        l !== liveBeam &&
        l.color === liveBeam!.color &&
        Math.abs(Math.abs(l.x1 - firingTarget!.pos.x) - liveLockR) < 1e-4 &&
        Math.abs(Math.abs(l.y1 - firingTarget!.pos.y) - liveLockR) < 1e-4 &&
        Math.abs(Math.hypot(l.x2 - l.x1, l.y2 - l.y1) - 5) < 1e-4,
    );
    expect(liveBrackets).toHaveLength(8);
    let liveHoriz = 0;
    let liveVert = 0;
    for (const seg of liveBrackets) {
      if (Math.abs(seg.y2 - seg.y1) < 1e-4) liveHoriz += 1;
      if (Math.abs(seg.x2 - seg.x1) < 1e-4) liveVert += 1;
    }
    expect(liveHoriz).toBe(4);
    expect(liveVert).toBe(4);

    for (const g of liveScenePack.createdGraphics) {
      expect(g.__counts.fillPath).toBe(0);
      expect(g.__counts.earcutCalls).toBe(0);
      for (const seg of g.__lines) {
        expect(Number.isFinite(seg.x1)).toBe(true);
        expect(Number.isFinite(seg.y1)).toBe(true);
        expect(Number.isFinite(seg.x2)).toBe(true);
        expect(Number.isFinite(seg.y2)).toBe(true);
      }
    }
    liveRenderer.destroy();

    // 16. Strictly zero fillPath and zero Earcut across all 4 Graphics layers
    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);
    renderer.destroy();
  });

  it('[Render-FPS P0-1] drawOverheadBar uses zero strokeRect calls (pure fillRect borders) while rendering HP + shield bars cleanly across 150 minions', () => {
    interface RectRecord {
      x: number;
      y: number;
      w: number;
      h: number;
      color: number;
      alpha: number;
    }
    interface RectTrackingGraphics {
      __counts: {
        fillPath: number;
        fillRect: number;
        strokeRect: number;
        earcutCalls: number;
      };
      __rects: RectRecord[];
    }

    const createdGraphics: RectTrackingGraphics[] = [];
    const makeRectGraphics = (): RectTrackingGraphics => {
      const counts = { fillPath: 0, fillRect: 0, strokeRect: 0, earcutCalls: 0 };
      const rects: RectRecord[] = [];
      const activeFill = { color: 0, alpha: 1 };
      const target: Record<string, unknown> = { __counts: counts, __rects: rects };
      const proxy: Record<string, unknown> = new Proxy(target, {
        get(t, prop) {
          if (prop === '__counts' || prop === '__rects') return t[prop];
          if (prop === 'destroy') return () => {};
          if (prop === 'clear') {
            return () => {
              rects.length = 0;
              return proxy;
            };
          }
          if (prop === 'fillStyle') {
            return (color = 0, alpha = 1) => {
              activeFill.color = color;
              activeFill.alpha = alpha;
              return proxy;
            };
          }
          if (prop === 'fillRect') {
            return (x: number, y: number, w: number, h: number) => {
              counts.fillRect += 1;
              rects.push({ x, y, w, h, color: activeFill.color, alpha: activeFill.alpha });
              return proxy;
            };
          }
          if (prop === 'strokeRect') {
            return () => {
              counts.strokeRect += 1;
              return proxy;
            };
          }
          if (
            prop === 'fillPath' ||
            prop === 'fillCircle' ||
            prop === 'strokeCircle' ||
            prop === 'fillEllipse' ||
            prop === 'strokeEllipse' ||
            prop === 'arc'
          ) {
            return () => {
              if (prop === 'fillPath') counts.fillPath += 1;
              counts.earcutCalls += 1;
              return proxy;
            };
          }
          return () => proxy;
        },
      });
      return proxy as unknown as RectTrackingGraphics;
    };

    const base = createMockScene();
    base.scene.cameras.main.scrollX = 0;
    base.scene.cameras.main.scrollY = 200;
    base.scene.cameras.main.width = 1400;
    base.scene.cameras.main.height = 900;
    base.scene.add.graphics = () => {
      const g = makeRectGraphics();
      createdGraphics.push(g);
      return g as unknown as Record<string, unknown>;
    };

    const renderer = new BattlefieldRenderer(base.scene as never);
    const unitG = createdGraphics[2];
    const world = new SimWorld({
      seed: 20261401,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const proto = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // 150 visible damaged + shielded minions across all archetypes (forces 150 overhead bars)
    const crowdMinions: UnitState[] = Array.from({ length: 150 }, (_, idx) => ({
      ...proto,
      id: 991000 + idx,
      kind: 'minion',
      team: idx % 2 === 0 ? 'enemy' : 'ally',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      minionArchetype: idx % 3 === 0 ? 'ranged' : idx % 3 === 1 ? 'siege' : 'melee',
      pos: { x: 220 + (idx % 15) * 60, y: 300 + Math.floor(idx / 15) * 40 },
      radius: 13,
      hp: 180,
      maxHp: 300,
      shield: 80,
      alive: true,
      statuses: [],
    }));

    renderer.render(
      { ...baseView, phase: 'wave', units: [...baseView.units, ...crowdMinions] },
      [],
      1 / 60,
    );

    let totalStrokeRect = 0;
    let totalFillPath = 0;
    let totalEarcut = 0;
    for (const g of createdGraphics) {
      totalStrokeRect += g.__counts.strokeRect;
      totalFillPath += g.__counts.fillPath;
      totalEarcut += g.__counts.earcutCalls;
    }
    expect(totalStrokeRect).toBe(0);
    expect(totalFillPath).toBe(0);
    expect(totalEarcut).toBe(0);

    // Every minion draws outer brass border (0x80622d) + dark trough (0x090d1f) + HP fill + shield fill (0xffe596)
    const brassBorders = unitG.__rects.filter((r) => r.color === 0x80622d);
    const darkTroughs = unitG.__rects.filter((r) => r.color === 0x090d1f);
    const shieldFills = unitG.__rects.filter((r) => r.color === 0xffe596);
    expect(brassBorders.length).toBeGreaterThanOrEqual(150);
    expect(darkTroughs.length).toBeGreaterThanOrEqual(150);
    expect(shieldFills.length).toBeGreaterThanOrEqual(150);

    renderer.destroy();
  });

  it('[Render-FPS P0-2] drawDashedCircle renders zero-alloc fillTriangle ribbons with 0 lineBetween/Earcut, accurate radii, and zero NaN segments', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];

    const world = new SimWorld({
      seed: 20261402,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const player = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;

    // Include a 3-stack Starburn enemy far outside midOuter's attackRange+140 detect radius (140px dashed ring, 24 segments)
    // + valid idle tower attackRange ring (32 segments) + degenerate NaN attackRange tower (must skip cleanly with zero NaN vertices)
    const burnedEnemy: UnitState = {
      ...player,
      id: 992001,
      kind: 'minion',
      team: 'enemy',
      lane: 'mid',
      isPlayer: false,
      heroId: undefined,
      minionArchetype: 'melee',
      pos: { x: 100, y: 200 },
      radius: 13,
      alive: true,
      statuses: [],
    };
    const nanRangeTower: UnitState = {
      ...midOuter,
      id: 992002,
      pos: { x: 420, y: 520 },
      attackRange: Number.NaN,
    };

    renderer.render(
      {
        ...baseView,
        phase: 'prep',
        units: [
          ...baseView.units.filter((u) => u.team === 'ally' && (u.kind !== 'tower' || u.id === midOuter.id)),
          burnedEnemy,
          nanRangeTower,
        ],
      },
      [],
      1 / 60,
      null,
      null,
      { starsparkBurnStacksByTarget: new Map([[burnedEnemy.id, 3]]) },
    );

    // Idle tower attackRange dashed ring (32 segments -> 64 fillTriangles in 0x80622d at alpha 0.18, 0 lineBetween)
    const towerRangeTris = groundG.__triangles.filter(
      (tr) => tr.color === 0x80622d && Math.abs(tr.alpha - 0.18) < 1e-6,
    );
    expect(towerRangeTris).toHaveLength(64);
    expect(
      groundG.__lines.filter((l) => l.color === 0x80622d && Math.abs(l.alpha - 0.18) < 1e-6),
    ).toHaveLength(0);
    for (const tr of towerRangeTris) {
      const rMid =
        (Math.hypot(tr.x1 - midOuter.pos.x, tr.y1 - midOuter.pos.y) +
          Math.hypot(tr.x2 - midOuter.pos.x, tr.y2 - midOuter.pos.y)) *
        0.5;
      expect(rMid).toBeCloseTo(midOuter.attackRange, 1);
    }

    // Starburn 140px dashed ring (24 segments -> 48 fillTriangles in 0xffb347, 0 lineBetween)
    const starburnRingTris = groundG.__triangles.filter((tr) => tr.color === 0xffb347);
    expect(starburnRingTris).toHaveLength(48);
    expect(groundG.__lines.filter((l) => l.color === 0xffb347)).toHaveLength(0);
    for (const tr of starburnRingTris) {
      const rMid =
        (Math.hypot(tr.x1 - burnedEnemy.pos.x, tr.y1 - burnedEnemy.pos.y) +
          Math.hypot(tr.x2 - burnedEnemy.pos.x, tr.y2 - burnedEnemy.pos.y)) *
        0.5;
      expect(rMid).toBeCloseTo(140, 1);
    }

    // Zero Earcut / fillPath and 100% finite triangle vertices across all 4 Graphics layers
    for (const g of createdGraphics) {
      expect(g.__counts.fillPath).toBe(0);
      expect(g.__counts.earcutCalls).toBe(0);
      for (const tr of g.__triangles) {
        expect(Number.isFinite(tr.x1)).toBe(true);
        expect(Number.isFinite(tr.y1)).toBe(true);
        expect(Number.isFinite(tr.x2)).toBe(true);
        expect(Number.isFinite(tr.y2)).toBe(true);
        expect(Number.isFinite(tr.x3)).toBe(true);
        expect(Number.isFinite(tr.y3)).toBe(true);
      }
    }

    renderer.destroy();
  });

  it('[Render-FPS P0-3] drawProjectiles uses pooled GPU Image sprites (0 fxGraphics lineBetween), reuses pool without growth, hides excess sprites, and cleans up on destroy', () => {
    interface MockImageSprite {
      texture: { key: string };
      x: number;
      y: number;
      rotation: number;
      scaleX: number;
      scaleY: number;
      tint: number;
      alpha: number;
      originX: number;
      originY: number;
      depth: number;
      visible: boolean;
      destroyed: boolean;
      setOrigin(ox: number, oy?: number): MockImageSprite;
      setDepth(d: number): MockImageSprite;
      setTexture(key: string): MockImageSprite;
      setVisible(v: boolean): MockImageSprite;
      setPosition(x: number, y: number): MockImageSprite;
      setRotation(r: number): MockImageSprite;
      setScale(sx: number, sy?: number): MockImageSprite;
      setTint(c: number): MockImageSprite;
      setAlpha(a: number): MockImageSprite;
      destroy(): void;
    }

    const bakedTextures = new Set<string>();
    const createdImages: MockImageSprite[] = [];
    let bakeEarcutCalls = 0;

    const base = createMockScene();
    base.scene.cameras.main.scrollX = 0;
    base.scene.cameras.main.scrollY = 200;
    base.scene.cameras.main.width = 1280;
    base.scene.cameras.main.height = 720;

    const makeBakeGraphics = () => {
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'generateTexture') {
              return (key: string) => {
                bakedTextures.add(key);
                return proxy;
              };
            }
            if (
              prop === 'fillPath' ||
              prop === 'fillCircle' ||
              prop === 'strokeCircle' ||
              prop === 'arc'
            ) {
              return () => {
                bakeEarcutCalls += 1;
                return proxy;
              };
            }
            return () => proxy;
          },
        },
      );
      return proxy;
    };

    const sceneWithSprites = {
      ...base.scene,
      textures: {
        exists: (key: string) => bakedTextures.has(key),
      },
      make: {
        graphics: () => makeBakeGraphics(),
      },
      add: {
        ...base.scene.add,
        image: (x: number, y: number, texKey: string) => {
          const sprite: MockImageSprite = {
            texture: { key: texKey },
            x,
            y,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            tint: 0xffffff,
            alpha: 1,
            originX: 0.5,
            originY: 0.5,
            depth: 0,
            visible: true,
            destroyed: false,
            setOrigin(ox: number, oy = ox) {
              this.originX = ox;
              this.originY = oy;
              return this;
            },
            setDepth(d: number) {
              this.depth = d;
              return this;
            },
            setTexture(key: string) {
              this.texture.key = key;
              return this;
            },
            setVisible(v: boolean) {
              this.visible = v;
              return this;
            },
            setPosition(nx: number, ny: number) {
              this.x = nx;
              this.y = ny;
              return this;
            },
            setRotation(r: number) {
              this.rotation = r;
              return this;
            },
            setScale(sx: number, sy = sx) {
              this.scaleX = sx;
              this.scaleY = sy;
              return this;
            },
            setTint(c: number) {
              this.tint = c;
              return this;
            },
            setAlpha(a: number) {
              this.alpha = a;
              return this;
            },
            destroy() {
              this.destroyed = true;
            },
          };
          createdImages.push(sprite);
          return sprite;
        },
      },
    };

    const renderer = new BattlefieldRenderer(sceneWithSprites as never);
    const fxCounts = base.createdGraphics[3].__counts as {
      lineBetween: number;
      fillTriangle: number;
      fillPath: number;
      earcutCalls: number;
    };

    const world = new SimWorld({
      seed: 20261403,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const leftOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const unitsWithTowerLevels = baseView.units.map((u) =>
      u.id === midOuter.id ? { ...u, towerLevel: 3 } : u.id === leftOuter.id ? { ...u, towerLevel: 1 } : u,
    );

    const makeProj = (
      id: number,
      x: number,
      y: number,
      vx: number,
      vy: number,
      color: number,
      sourceId = leftOuter.id,
      radius = 5,
    ): ProjectileState => ({
      id,
      team: 'ally',
      sourceId,
      targetId: null,
      pos: { x, y },
      vel: { x: vx, y: vy },
      speed: Math.hypot(vx, vy),
      radius,
      damage: 80,
      damageType: 'physical',
      ttlTicks: 30,
      color,
    });

    // Frame 1: 12 visible projectiles (including Lv.1 & Lv.3 tower shots) + 2 off-screen culled + 1 NaN pos
    const frame1Projs: ProjectileState[] = [
      makeProj(8001, 560, 480, 0, -520, 0xf2b84b, leftOuter.id, 5), // Lv.1 tower shot
      makeProj(8002, 600, 480, 300, -400, 0xffe494, midOuter.id, 5), // Lv.3 tower shot
      ...Array.from({ length: 10 }, (_, idx) =>
        makeProj(8010 + idx, 360 + idx * 48, 520, 420, -180, 0x5ce6d8, baseView.playerHeroId, 4),
      ),
      makeProj(8098, 600, 2600, 0, -500, 0xf2b84b), // off-screen culled
      makeProj(8099, Number.NaN, 500, 0, -500, 0xf2b84b), // non-finite skipped
    ];

    fxCounts.lineBetween = 0;
    fxCounts.fillTriangle = 0;
    renderer.render(
      { ...baseView, phase: 'wave', units: unitsWithTowerLevels, projectiles: frame1Projs },
      [],
      1 / 60,
    );

    expect(bakedTextures.has('bl_ms_proj_orb')).toBe(true);
    expect(bakedTextures.has('bl_ms_proj_trail')).toBe(true);
    expect(bakeEarcutCalls).toBe(0);
    expect(fxCounts.lineBetween).toBe(0);
    expect(fxCounts.fillTriangle).toBe(0);
    expect(fxCounts.fillPath).toBe(0);
    expect(fxCounts.earcutCalls).toBe(0);

    const orbSprites = () => createdImages.filter((img) => img.texture.key === 'bl_ms_proj_orb');
    const trailSprites = () => createdImages.filter((img) => img.texture.key === 'bl_ms_proj_trail');
    expect(orbSprites()).toHaveLength(12);
    expect(trailSprites()).toHaveLength(12);
    expect(orbSprites().filter((s) => s.visible)).toHaveLength(12);
    expect(trailSprites().filter((s) => s.visible)).toHaveLength(12);

    // Verify exact position, tint, rotation, origin, and Lv.3 tower glow boost
    const lv1Orb = orbSprites()[0];
    const lv3Orb = orbSprites()[1];
    const lv3Trail = trailSprites()[1];
    expect(lv1Orb.x).toBe(560);
    expect(lv1Orb.y).toBe(480);
    expect(lv1Orb.tint).toBe(0xf2b84b);
    expect(lv3Orb.x).toBe(600);
    expect(lv3Orb.y).toBe(480);
    expect(lv3Orb.tint).toBe(0xffe494);
    expect(lv3Orb.scaleX).toBeGreaterThan(lv1Orb.scaleX);
    expect(lv3Trail.originX).toBe(1);
    expect(lv3Trail.originY).toBe(0.5);
    expect(lv3Trail.tint).toBe(0xffe494);
    expect(lv3Trail.rotation).toBeCloseTo(Math.atan2(-400, 300), 6);

    // Frame 2: 12 projectiles at moved positions -> zero new sprites allocated (exact pool reuse)
    const frame2Projs = frame1Projs.slice(0, 12).map((p) => ({
      ...p,
      pos: { x: p.pos.x + 15, y: p.pos.y - 20 },
    }));
    renderer.render(
      { ...baseView, phase: 'wave', units: unitsWithTowerLevels, projectiles: frame2Projs },
      [],
      1 / 60,
    );
    expect(orbSprites()).toHaveLength(12);
    expect(trailSprites()).toHaveLength(12);
    expect(orbSprites()[0].x).toBe(575);
    expect(orbSprites()[0].y).toBe(460);

    // Frame 3: drop to 3 projectiles -> excess 9 orbs & 9 trails hidden, pool size stays 12
    renderer.render(
      {
        ...baseView,
        phase: 'wave',
        units: unitsWithTowerLevels,
        projectiles: frame2Projs.slice(0, 3),
      },
      [],
      1 / 60,
    );
    expect(orbSprites()).toHaveLength(12);
    expect(trailSprites()).toHaveLength(12);
    expect(orbSprites().filter((s) => s.visible)).toHaveLength(3);
    expect(trailSprites().filter((s) => s.visible)).toHaveLength(3);

    // reset() hides all pooled projectile sprites
    renderer.reset();
    expect(orbSprites().every((s) => !s.visible)).toBe(true);
    expect(trailSprites().every((s) => !s.visible)).toBe(true);

    // destroy() destroys every pooled projectile sprite and empties pool arrays
    const pools = renderer as unknown as {
      projOrbPool: MockImageSprite[];
      projTrailPool: MockImageSprite[];
    };
    const allProjSprites = [...orbSprites(), ...trailSprites()];
    renderer.destroy();
    expect(allProjSprites.every((s) => s.destroyed)).toBe(true);
    expect(pools.projOrbPool).toHaveLength(0);
    expect(pools.projTrailPool).toHaveLength(0);
  });

  it('[Render-FPS P1-6] updateFloatingTexts caps urgent uploads to 6 and non-urgent uploads to 3 per frame, prioritizes urgent hits, hides unflushed stale pooled text, and flushes deferred slots next frames', () => {
    const { scene, createdTexts } = createMockScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice(0, 28);

    const world = new SimWorld({
      seed: 20261404,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const playerId = baseView.playerHeroId;

    // 1. Pre-seed 10 pool slots with old damage strings ('-111'..'-120'), flush all (3+3+3+1), then expire cleanly
    const seedEvents: SimEvent[] = Array.from({ length: 10 }, (_, idx) => ({
      type: 'damage',
      tick: 10,
      sourceId: playerId,
      targetId: 993000 + idx,
      amount: 111 + idx,
      damageType: 'magic',
      blocked: 0,
      pos: { x: 220 + (idx % 5) * 180, y: 420 + Math.floor(idx / 5) * 120 },
    }));
    renderer.render(baseView, seedEvents, 1 / 60);
    renderer.render(baseView, [], 1 / 60);
    renderer.render(baseView, [], 1 / 60);
    renderer.render(baseView, [], 1 / 60);
    for (let f = 0; f < 10; f++) {
      renderer.render(baseView, [], 0.1);
    }
    expect(poolTexts.every((t) => !t.visible)).toBe(true);
    const staleLabels = new Set(Array.from({ length: 10 }, (_, i) => `-${111 + i}`));

    // Reset upload counters
    const resetUploads = () => {
      for (const t of poolTexts) {
        t.setTextCalls = 0;
        t.setColorCalls = 0;
      }
    };
    const countUploads = () =>
      poolTexts.reduce((sum, t) => sum + t.setTextCalls + t.setColorCalls, 0);

    // 2. Emit 20-target AoE burst (capped to 10 spawns) + 1 urgent incoming hit on player hero (-185)
    resetUploads();
    const aoeBurst: SimEvent[] = [
      ...Array.from({ length: 20 }, (_, idx) => ({
        type: 'damage' as const,
        tick: 120,
        sourceId: playerId,
        targetId: 993100 + idx,
        amount: 201 + idx,
        damageType: 'magic' as const,
        blocked: 0,
        pos: { x: 180 + (idx % 5) * 200, y: 400 + Math.floor(idx / 5) * 100 },
      })),
      {
        type: 'damage',
        tick: 120,
        sourceId: 8888,
        targetId: playerId,
        amount: 185,
        damageType: 'physical',
        blocked: 0,
        pos: { x: 600, y: 780 },
      },
    ];
    renderer.render(baseView, aoeBurst, 1 / 60);

    // Frame 1: 1 urgent + 3 non-urgent = 4 uploads, urgent incoming hit flushes immediately, ZERO stale pooled text visible
    expect(countUploads()).toBe(4);
    const visibleFrame1 = poolTexts.filter((t) => t.visible);
    expect(visibleFrame1).toHaveLength(4);
    expect(visibleFrame1.some((t) => t.text === '-185')).toBe(true);
    expect(visibleFrame1.some((t) => staleLabels.has(t.text))).toBe(false);

    // Frames 2..4: remaining 7 deferred non-urgent newly-spawned slots flush 3 + 3 + 1 without exceeding non-urgent cap
    resetUploads();
    renderer.render(baseView, [], 1 / 60);
    expect(countUploads()).toBe(3);
    expect(poolTexts.filter((t) => t.visible)).toHaveLength(7);
    expect(poolTexts.filter((t) => t.visible).some((t) => staleLabels.has(t.text))).toBe(false);

    resetUploads();
    renderer.render(baseView, [], 1 / 60);
    expect(countUploads()).toBe(3);
    expect(poolTexts.filter((t) => t.visible)).toHaveLength(10);

    resetUploads();
    renderer.render(baseView, [], 1 / 60);
    expect(countUploads()).toBe(1);
    expect(poolTexts.filter((t) => t.visible)).toHaveLength(11);

    // 3. Already-visible merged-damage refresh defers cleanly when 3+ fresh non-urgent spawns saturate the 3/frame non-urgent budget
    renderer.render(baseView, [], 0.08);
    renderer.render(baseView, [], 0.08); // expire 0.14s texCooldown while inside 0.30s merge window
    resetUploads();
    const mergePlusFresh: SimEvent[] = [
      {
        type: 'damage',
        tick: 130,
        sourceId: playerId,
        targetId: 993100, // already visible at '-201'
        amount: 50,
        damageType: 'magic',
        blocked: 0,
        pos: { x: 180, y: 400 },
      },
      ...Array.from({ length: 3 }, (_, idx) => ({
        type: 'damage' as const,
        tick: 130,
        sourceId: playerId,
        targetId: 993200 + idx,
        amount: 301 + idx,
        damageType: 'magic' as const,
        blocked: 0,
        pos: { x: 160 + idx * 170, y: 240 },
      })),
    ];
    renderer.render(baseView, mergePlusFresh, 1 / 60);
    expect(countUploads()).toBe(3);
    expect(poolTexts.some((t) => t.visible && t.text === '-201')).toBe(true);
    expect(poolTexts.some((t) => t.visible && t.text === '-251')).toBe(false);

    // Next frame flushes deferred merged total '-251'
    resetUploads();
    renderer.render(baseView, [], 1 / 60);
    expect(countUploads()).toBe(1);
    expect(poolTexts.some((t) => t.visible && t.text === '-251')).toBe(true);

    // 4. Urgent burst still honors the full MAX_TEXT_UPLOADS_PER_FRAME=6 global cap in a single frame
    for (let f = 0; f < 10; f++) {
      renderer.render(baseView, [], 0.1);
    }
    resetUploads();
    const urgentBurst: SimEvent[] = Array.from({ length: 7 }, (_, idx) => ({
      type: 'tower_rebuilt',
      tick: 200 + idx,
      towerId: 994000 + idx,
      lane: 'mid',
      tier: 'outer',
      pos: { x: 200 + idx * 120, y: 460 },
    }));
    renderer.render(baseView, urgentBurst, 1 / 60);
    expect(countUploads()).toBe(6);

    renderer.destroy();
  });

  it('[Render-FPS P2-7] drawZones prunes seenCalloutZoneIds in O(Z) via activeZoneIdsScratch across 60 concurrent zones with staggered expiry', () => {
    const { scene } = createMockScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;
    const renderer = new BattlefieldRenderer(scene as never);
    const internals = renderer as unknown as {
      seenCalloutZoneIds: Set<number>;
      activeZoneIdsScratch: Set<number>;
    };

    const world = new SimWorld({
      seed: 20261405,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();

    const makeCalloutZone = (id: number, remainingTicks: number, offscreen = false) => ({
      id,
      team: 'ally' as const,
      sourceId: baseView.playerHeroId,
      pos: { x: 300 + (id % 10) * 60, y: offscreen ? 2400 : 380 + ((id % 6) * 50) },
      radius: 90,
      remainingTicks,
      totalTicks: 30,
      color: 0xf5c443,
      isDangerToPlayer: false,
      label: '余烬星链',
    });

    // Frame 1: 60 concurrent callout zones (mix of on-screen & off-screen) -> all 60 tracked, scratch cleared
    const sixtyZones = Array.from({ length: 60 }, (_, idx) =>
      makeCalloutZone(994001 + idx, 30, idx >= 45),
    );
    renderer.render({ ...baseView, zones: sixtyZones }, [], 1 / 60);
    expect(internals.seenCalloutZoneIds.size).toBe(60);
    expect(internals.activeZoneIdsScratch.size).toBe(0);

    // Frame 2: first 20 expire (remainingTicks: 0), next 15 removed completely, last 25 stay active
    const staggeredZones = [
      ...sixtyZones.slice(0, 20).map((z) => ({ ...z, remainingTicks: 0 })),
      ...sixtyZones.slice(35).map((z) => ({ ...z, remainingTicks: 15 })),
    ];
    renderer.render({ ...baseView, zones: staggeredZones }, [], 1 / 60);
    expect(internals.seenCalloutZoneIds.size).toBe(25);
    expect(internals.activeZoneIdsScratch.size).toBe(0);
    for (let idx = 0; idx < 35; idx++) {
      expect(internals.seenCalloutZoneIds.has(994001 + idx)).toBe(false);
    }
    for (let idx = 35; idx < 60; idx++) {
      expect(internals.seenCalloutZoneIds.has(994001 + idx)).toBe(true);
    }

    // Frame 3: all previous 25 expire while 5 brand-new callout zones spawn -> only the 5 new zones survive
    const freshFive = Array.from({ length: 5 }, (_, idx) => makeCalloutZone(994100 + idx, 24));
    renderer.render({ ...baseView, zones: freshFive }, [], 1 / 60);
    expect(internals.seenCalloutZoneIds.size).toBe(5);
    expect(internals.activeZoneIdsScratch.size).toBe(0);
    for (let idx = 0; idx < 5; idx++) {
      expect(internals.seenCalloutZoneIds.has(994100 + idx)).toBe(true);
    }

    // reset() and destroy() leave both sets empty
    renderer.reset();
    expect(internals.seenCalloutZoneIds.size).toBe(0);
    expect(internals.activeZoneIdsScratch.size).toBe(0);
    renderer.destroy();
    expect(internals.seenCalloutZoneIds.size).toBe(0);
    expect(internals.activeZoneIdsScratch.size).toBe(0);
  });

  it('[R12-P0/P1] updateAndDrawEffects uses GPU sprite pools (fxRingPool/fxSparkPool, 0 fxGraphics commands), caps ambient sparks to 6/frame, preserves ability VFX during eviction, syncs pooled origins, and guards drawDashedCircle(..., Infinity)', () => {
    interface MockFxSprite {
      texture: { key: string };
      x: number;
      y: number;
      rotation: number;
      scaleX: number;
      scaleY: number;
      tint: number;
      alpha: number;
      originX: number;
      originY: number;
      depth: number;
      visible: boolean;
      destroyed: boolean;
      setOrigin(ox: number, oy?: number): MockFxSprite;
      setDepth(d: number): MockFxSprite;
      setTexture(key: string): MockFxSprite;
      setVisible(v: boolean): MockFxSprite;
      setPosition(x: number, y: number): MockFxSprite;
      setRotation(r: number): MockFxSprite;
      setScale(sx: number, sy?: number): MockFxSprite;
      setTint(c: number): MockFxSprite;
      setAlpha(a: number): MockFxSprite;
      destroy(): void;
    }

    const bakedTextures = new Set<string>();
    const createdImages: MockFxSprite[] = [];
    let bakeEarcutCalls = 0;

    const base = createMockScene();
    base.scene.cameras.main.scrollX = 0;
    base.scene.cameras.main.scrollY = 200;
    base.scene.cameras.main.width = 1280;
    base.scene.cameras.main.height = 720;

    const makeBakeGraphics = () => {
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'generateTexture') {
              return (key: string) => {
                bakedTextures.add(key);
                return proxy;
              };
            }
            if (
              prop === 'fillPath' ||
              prop === 'fillCircle' ||
              prop === 'strokeCircle' ||
              prop === 'fillEllipse' ||
              prop === 'strokeEllipse' ||
              prop === 'arc'
            ) {
              return () => {
                bakeEarcutCalls += 1;
                return proxy;
              };
            }
            return () => proxy;
          },
        },
      );
      return proxy;
    };

    const sceneWithSprites = {
      ...base.scene,
      textures: {
        exists: (key: string) => bakedTextures.has(key),
      },
      make: {
        graphics: () => makeBakeGraphics(),
      },
      add: {
        ...base.scene.add,
        image: (x: number, y: number, texKey: string) => {
          const sprite: MockFxSprite = {
            texture: { key: texKey },
            x,
            y,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            tint: 0xffffff,
            alpha: 1,
            originX: 0.5,
            originY: 0.5,
            depth: 0,
            visible: true,
            destroyed: false,
            setOrigin(ox: number, oy = ox) {
              this.originX = ox;
              this.originY = oy;
              return this;
            },
            setDepth(d: number) {
              this.depth = d;
              return this;
            },
            setTexture(key: string) {
              this.texture.key = key;
              return this;
            },
            setVisible(v: boolean) {
              this.visible = v;
              return this;
            },
            setPosition(nx: number, ny: number) {
              this.x = nx;
              this.y = ny;
              return this;
            },
            setRotation(r: number) {
              this.rotation = r;
              return this;
            },
            setScale(sx: number, sy = sx) {
              this.scaleX = sx;
              this.scaleY = sy;
              return this;
            },
            setTint(c: number) {
              this.tint = c;
              return this;
            },
            setAlpha(a: number) {
              this.alpha = a;
              return this;
            },
            destroy() {
              this.destroyed = true;
            },
          };
          createdImages.push(sprite);
          return sprite;
        },
      },
    };

    const renderer = new BattlefieldRenderer(sceneWithSprites as never);
    const fxCounts = base.createdGraphics[3].__counts as {
      lineBetween: number;
      strokePath: number;
      fillTriangle: number;
      fillPath: number;
      earcutCalls: number;
    };
    const internals = renderer as unknown as {
      effects: Array<{ active: boolean; kind: string; color: number; age: number }>;
      fxRingPool: MockFxSprite[];
      fxSparkPool: MockFxSprite[];
      acquirePooledSprite: (
        pool: MockFxSprite[],
        usedIdx: number,
        depth: number,
        texKey: string,
        originX?: number,
        originY?: number,
      ) => MockFxSprite;
    };

    const world = new SimWorld({
      seed: 20261501,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const waveView: SimWorldView = { ...baseView, phase: 'wave', projectiles: [], zones: [] };
    const playerId = baseView.playerHeroId;

    const fxRingSprites = () => createdImages.filter((img) => img.texture.key === 'bl_ms_fx_ring');
    const fxSparkSprites = () => createdImages.filter((img) => img.texture.key === 'bl_ms_fx_spark');

    // 1. GPU sprite pool fast path for 'ring' & 'spark': 0 fxGraphics commands, reuse without growth, hide on expiry
    renderer.showTargetPulse({ x: 520, y: 500 }, true);
    renderer.showTargetPulse({ x: 640, y: 520 }, false);
    const playerSparkEvents: SimEvent[] = [
      {
        type: 'damage',
        tick: 10,
        sourceId: playerId,
        targetId: 995001,
        amount: 45,
        damageType: 'magic',
        blocked: 0,
        pos: { x: 540, y: 500 },
      },
      {
        type: 'damage',
        tick: 10,
        sourceId: playerId,
        targetId: 995002,
        amount: 50,
        damageType: 'physical',
        blocked: 0,
        pos: { x: 620, y: 520 },
      },
    ];
    fxCounts.lineBetween = 0;
    fxCounts.strokePath = 0;
    fxCounts.fillTriangle = 0;
    fxCounts.fillPath = 0;
    fxCounts.earcutCalls = 0;
    renderer.render(waveView, playerSparkEvents, 1 / 60);

    expect(bakedTextures.has('bl_ms_fx_ring')).toBe(true);
    expect(bakedTextures.has('bl_ms_fx_spark')).toBe(true);
    expect(bakeEarcutCalls).toBe(0);
    expect(fxCounts.lineBetween).toBe(0);
    expect(fxCounts.strokePath).toBe(0);
    expect(fxCounts.fillTriangle).toBe(0);
    expect(fxCounts.fillPath).toBe(0);
    expect(fxCounts.earcutCalls).toBe(0);

    expect(fxRingSprites()).toHaveLength(2);
    expect(fxSparkSprites()).toHaveLength(2);
    expect(fxRingSprites().filter((s) => s.visible)).toHaveLength(2);
    expect(fxSparkSprites().filter((s) => s.visible)).toHaveLength(2);
    for (const s of [...fxRingSprites(), ...fxSparkSprites()]) {
      expect(s.depth).toBe(29);
      expect(Number.isFinite(s.scaleX) && s.scaleX > 0).toBe(true);
      expect(Number.isFinite(s.alpha) && s.alpha > 0).toBe(true);
    }
    expect(fxRingSprites()[0].tint).toBe(0xf2b84b);
    expect(fxRingSprites()[1].tint).toBe(0x5ce6d8);
    expect(fxSparkSprites()[0].tint).toBe(0x8fd3ff);
    expect(fxSparkSprites()[1].tint).toBe(0xf2b84b);

    // Frame 2: reused without growing pools
    renderer.render(waveView, [], 0.05);
    expect(fxRingSprites()).toHaveLength(2);
    expect(fxSparkSprites()).toHaveLength(2);
    expect(fxRingSprites().filter((s) => s.visible)).toHaveLength(2);
    expect(fxSparkSprites().filter((s) => s.visible)).toHaveLength(2);

    // Advance past spark duration (0.20s) -> sparks hide while rings (0.24s) stay visible
    renderer.render(waveView, [], 0.08);
    renderer.render(waveView, [], 0.08);
    expect(fxSparkSprites().filter((s) => s.visible)).toHaveLength(0);
    expect(fxRingSprites().filter((s) => s.visible)).toHaveLength(2);
    // Advance past ring duration (0.24s) -> rings hide too, pool sizes stay unchanged
    renderer.render(waveView, [], 0.08);
    expect(fxRingSprites().filter((s) => s.visible)).toHaveLength(0);
    expect(fxRingSprites()).toHaveLength(2);
    expect(fxSparkSprites()).toHaveLength(2);

    // 2. MAX_AMBIENT_SPARKS_PER_FRAME = 6 caps non-priority bigHit sparks while NEVER capping player or Beacon hits
    renderer.reset();
    const ambientBurst: SimEvent[] = [
      ...Array.from({ length: 15 }, (_, idx) => ({
        type: 'damage' as const,
        tick: 50,
        sourceId: 7701,
        targetId: 996000 + idx,
        amount: 120,
        damageType: 'physical' as const,
        blocked: 0,
        pos: { x: 220 + (idx % 5) * 160, y: 360 + Math.floor(idx / 5) * 120 },
      })),
      {
        type: 'damage',
        tick: 50,
        sourceId: playerId,
        targetId: 996100,
        amount: 40,
        damageType: 'magic',
        blocked: 0,
        pos: { x: 560, y: 500 },
      },
      {
        type: 'damage',
        tick: 50,
        sourceId: 7702,
        targetId: baseView.beaconId,
        amount: 35,
        damageType: 'physical',
        blocked: 0,
        pos: { x: 600, y: 500 },
      },
    ];
    renderer.render(waveView, ambientBurst, 1 / 60);
    // 6 capped ambient bigHits + 1 player spark + 1 Beacon spark = 8 total sparks (+ 1 Beacon danger ring)
    expect(fxSparkSprites().filter((s) => s.visible)).toHaveLength(8);
    expect(fxRingSprites().filter((s) => s.visible)).toHaveLength(1);

    // 3. Priority-preserving eviction in spawnEffect():
    //    (a) 64 active skill rings must NOT be overwritten by sparks
    renderer.reset();
    for (let i = 0; i < 64; i++) {
      renderer.showTargetPulse({ x: 460 + (i % 8) * 32, y: 360 + Math.floor(i / 8) * 32 }, true);
    }
    renderer.render(waveView, [], 1 / 60);
    expect(internals.effects.filter((e) => e.active && e.kind === 'ring')).toHaveLength(64);

    const fiveSparks: SimEvent[] = Array.from({ length: 5 }, (_, idx) => ({
      type: 'damage' as const,
      tick: 80,
      sourceId: idx === 0 ? playerId : 7701,
      targetId: 996200 + idx,
      amount: 110,
      damageType: 'physical' as const,
      blocked: 0,
      pos: { x: 500 + idx * 40, y: 480 },
    }));
    renderer.render(waveView, fiveSparks, 1 / 60);
    expect(internals.effects.filter((e) => e.active && e.kind === 'ring')).toHaveLength(64);
    expect(internals.effects.filter((e) => e.active && e.kind === 'spark')).toHaveLength(0);

    //    (b) Younger sparks ARE evicted BEFORE older skill rings when a new skill ring spawns
    renderer.reset();
    for (let i = 0; i < 62; i++) {
      renderer.showTargetPulse({ x: 460 + (i % 8) * 32, y: 360 + Math.floor(i / 8) * 32 }, true);
    }
    renderer.render(waveView, [], 0.05);
    renderer.render(waveView, [], 0.05); // 62 rings at age 0.10
    renderer.render(
      waveView,
      [
        {
          type: 'damage',
          tick: 90,
          sourceId: playerId,
          targetId: 996301,
          amount: 55,
          damageType: 'magic',
          blocked: 0,
          pos: { x: 520, y: 500 },
        },
        {
          type: 'damage',
          tick: 90,
          sourceId: playerId,
          targetId: 996302,
          amount: 55,
          damageType: 'magic',
          blocked: 0,
          pos: { x: 560, y: 500 },
        },
      ],
      0.01,
    ); // 62 rings at age 0.11, 2 sparks at age 0.01
    expect(internals.effects.filter((e) => e.active && e.kind === 'ring')).toHaveLength(62);
    expect(internals.effects.filter((e) => e.active && e.kind === 'spark')).toHaveLength(2);

    // Spawning a new cyan ring (0x5ce6d8) evicts one of the younger sparks rather than any older gold ring
    renderer.showTargetPulse({ x: 610, y: 480 }, false);
    expect(internals.effects.filter((e) => e.active && e.kind === 'ring')).toHaveLength(63);
    expect(internals.effects.filter((e) => e.active && e.kind === 'spark')).toHaveLength(1);
    expect(internals.effects.some((e) => e.active && e.kind === 'ring' && e.color === 0x5ce6d8)).toBe(
      true,
    );

    // 4. acquirePooledSprite syncs origin when reusing an existing pooled sprite
    const reusedRing = internals.acquirePooledSprite(
      internals.fxRingPool,
      0,
      29,
      'bl_ms_fx_ring',
      1,
      0.25,
    );
    expect(reusedRing.originX).toBe(1);
    expect(reusedRing.originY).toBe(0.25);

    // 5. reset() hides all pooled FX sprites; destroy() destroys them and clears pool arrays
    renderer.reset();
    expect(fxRingSprites().every((s) => !s.visible)).toBe(true);
    expect(fxSparkSprites().every((s) => !s.visible)).toBe(true);
    const allFxSprites = [...fxRingSprites(), ...fxSparkSprites()];
    renderer.destroy();
    expect(allFxSprites.every((s) => s.destroyed)).toBe(true);
    expect(internals.fxRingPool).toHaveLength(0);
    expect(internals.fxSparkPool).toHaveLength(0);

    // 6. drawDashedCircle guards non-finite segments (Infinity / -Infinity / NaN) with 0 triangles
    const { scene: recScene, createdGraphics: recGraphics } = createFullRecordingScene();
    recScene.add.graphics();
    const recG = recGraphics[0];
    drawDashedCircle(recG as never, 100, 100, 50, Number.POSITIVE_INFINITY);
    drawDashedCircle(recG as never, 100, 100, 50, Number.NEGATIVE_INFINITY);
    drawDashedCircle(recG as never, 100, 100, 50, Number.NaN);
    expect(recG.__counts.fillTriangle).toBe(0);
    expect(recG.__triangles).toHaveLength(0);
  });

  it('[R12-P1] floating-text deferred slots pause age until flushed via rolling floatFlushCursor (no high-index starvation) and non-urgent bursts NEVER evict urgent callouts', () => {
    const { scene, createdTexts } = createMockScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 200;
    const renderer = new BattlefieldRenderer(scene as never);
    const poolTexts = createdTexts.slice(0, 28);
    expect(poolTexts).toHaveLength(28);

    const internal = renderer as unknown as {
      floatingTexts: Array<{
        active: boolean;
        age: number;
        duration: number;
        pendingText: string;
        urgent: boolean;
        needsInitialFlush: boolean;
        text: MockTextStats;
      }>;
      floatFlushCursor: number;
    };

    const world = new SimWorld({
      seed: 20261502,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const baseView = world.getWorldView();
    const playerId = baseView.playerHeroId;

    // 6x8 disjoint grid inside camera bounds so every target passes flank separation checks cleanly
    const gridPos = (idx: number) => ({
      x: 100 + (idx % 6) * 200,
      y: 200 + Math.floor(idx / 6) * 90,
    });
    const makePlayerDmg = (
      targetId: number,
      amount: number,
      gridIdx: number,
      tick: number,
    ): SimEvent => ({
      type: 'damage',
      tick,
      sourceId: playerId,
      targetId,
      amount,
      damageType: 'magic',
      blocked: 0,
      pos: gridPos(gridIdx),
    });

    // 1. High-index starvation & invisible aging regression (with MAX_NON_URGENT_TEXT_UPLOADS_PER_FRAME = 3):
    //    Frame 1 spawns 3 targets into slots 0..2 (flushed immediately, cursor -> 3)
    renderer.render(
      baseView,
      Array.from({ length: 3 }, (_, i) => makePlayerDmg(998100 + i, 401 + i, i, 10)),
      0.1,
    );
    expect(internal.floatFlushCursor).toBe(3);

    // Advance 7 frames of 0.1s -> slots 0..2 are at age ~0.70 (< 0.72)
    for (let f = 0; f < 7; f++) {
      renderer.render(baseView, [], 0.1);
    }

    // Frame 9: spawn 6 new targets into free slots 3..8 while slots 0..2 expire in Pass 0.
    //          Slots 3..5 flush (cursor -> 6); high-index slots 6..8 stay deferred with age === 0.
    renderer.render(
      baseView,
      Array.from({ length: 6 }, (_, i) => makePlayerDmg(998200 + i, 501 + i, 6 + i, 20)),
      0.1,
    );
    expect(internal.floatFlushCursor).toBe(6);
    for (let i = 0; i < 3; i++) {
      expect(internal.floatingTexts[i].active).toBe(false);
    }
    for (let i = 6; i <= 8; i++) {
      expect(internal.floatingTexts[i].active).toBe(true);
      expect(internal.floatingTexts[i].needsInitialFlush).toBe(true);
      expect(internal.floatingTexts[i].age).toBe(0);
      expect(internal.floatingTexts[i].text.visible).toBe(false);
    }

    // Frame 10: 3 brand-new targets refill low-index slots 0..2.
    //           Rolling floatFlushCursor (starting at 6) MUST flush deferred high-index slots 6..8 FIRST
    //           with age === 0 (zero invisible aging, zero starvation!), advancing cursor -> 9.
    renderer.render(
      baseView,
      Array.from({ length: 3 }, (_, i) => makePlayerDmg(998300 + i, 601 + i, 16 + i, 30)),
      0.1,
    );
    expect(internal.floatFlushCursor).toBe(9);
    for (let i = 6; i <= 8; i++) {
      expect(internal.floatingTexts[i].needsInitialFlush).toBe(false);
      expect(internal.floatingTexts[i].age).toBe(0);
      expect(internal.floatingTexts[i].text.visible).toBe(true);
      expect(internal.floatingTexts[i].text.text).toBe(`-${501 + (i - 3)}`);
    }
    // Deferred low-index slots 0..2 stay paused at age === 0 and flush cleanly next frame
    for (let i = 0; i <= 2; i++) {
      expect(internal.floatingTexts[i].needsInitialFlush).toBe(true);
      expect(internal.floatingTexts[i].age).toBe(0);
      expect(internal.floatingTexts[i].text.visible).toBe(false);
    }
    renderer.render(baseView, [], 0.1);
    for (let i = 0; i <= 2; i++) {
      expect(internal.floatingTexts[i].needsInitialFlush).toBe(false);
      expect(internal.floatingTexts[i].age).toBe(0);
      expect(internal.floatingTexts[i].text.visible).toBe(true);
    }

    // 2. Non-urgent bursts NEVER evict an older urgent milestone callout ('★ 解锁大招 [R]!')
    renderer.reset();
    expect(internal.floatFlushCursor).toBe(0);
    const lv5View: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => (u.id === playerId ? { ...u, level: 5 } : u)),
    };
    const lv6View: SimWorldView = {
      ...baseView,
      units: baseView.units.map((u) => (u.id === playerId ? { ...u, level: 6 } : u)),
    };
    renderer.render(lv5View, [], 1 / 60);
    renderer.render(lv6View, [], 1 / 60);
    expect(internal.floatingTexts[0].urgent).toBe(true);
    expect(internal.floatingTexts[0].text.text).toBe('★ 解锁大招 [R]!');
    expect(internal.floatingTexts[0].text.visible).toBe(true);

    // Age slot 0 to 0.24s so it is strictly the OLDEST active slot in the entire 28-slot pool
    renderer.render(lv6View, [], 0.08);
    renderer.render(lv6View, [], 0.08);
    renderer.render(lv6View, [], 0.08);
    expect(internal.floatingTexts[0].age).toBeCloseTo(0.24, 4);

    // Saturate all remaining 27 slots and overflow with 40 non-urgent damage numbers across 4 frames
    for (let wave = 0; wave < 4; wave++) {
      const burst = Array.from({ length: 10 }, (_, i) =>
        makePlayerDmg(998500 + wave * 10 + i, 700 + wave * 10 + i, wave * 10 + i, 50 + wave),
      );
      renderer.render(lv6View, burst, 0.02);
    }
    expect(internal.floatingTexts[0].active).toBe(true);
    expect(internal.floatingTexts[0].urgent).toBe(true);
    expect(internal.floatingTexts[0].pendingText).toBe('★ 解锁大招 [R]!');
    expect(internal.floatingTexts[0].text.visible).toBe(true);
    expect(internal.floatingTexts[0].text.text).toBe('★ 解锁大招 [R]!');

    // 3. When ALL 28 slots are urgent, non-urgent damage returns null (evicts 0 urgent slots),
    //    while a new urgent callout can still break through
    renderer.reset();
    for (let i = 0; i < 28; i++) {
      renderer.showItemPassiveProc({ x: 300 + i * 20, y: 500 }, 'lifeline');
    }
    for (let f = 0; f < 6; f++) {
      renderer.render(baseView, [], 0.05);
    }
    expect(
      internal.floatingTexts.every(
        (item) => item.active && item.urgent && item.age > 0 && item.pendingText === '★ 镇岳护盾!',
      ),
    ).toBe(true);

    // Emit 10 spaced non-urgent hits far from y=436 (y=200 & y=740) -> all 28 urgent slots survive intact
    const nonUrgentWhileAllUrgent: SimEvent[] = Array.from({ length: 10 }, (_, i) => ({
      type: 'damage',
      tick: 120,
      sourceId: playerId,
      targetId: 999000 + i,
      amount: 88 + i,
      damageType: 'magic',
      blocked: 0,
      pos: { x: 100 + (i % 5) * 200, y: i < 5 ? 200 : 740 },
    }));
    renderer.render(baseView, nonUrgentWhileAllUrgent, 1 / 60);
    expect(
      internal.floatingTexts.every(
        (item) => item.active && item.urgent && item.pendingText === '★ 镇岳护盾!',
      ),
    ).toBe(true);

    // Urgent callout CAN still supersede when all 28 slots are urgent
    renderer.showItemPassiveProc({ x: 600, y: 500 }, 'unyielding');
    renderer.render(baseView, [], 1 / 60);
    expect(
      internal.floatingTexts.some(
        (item) => item.active && item.urgent && item.pendingText === '✦ 不屈回春!',
      ),
    ).toBe(true);

    renderer.reset();
    expect(internal.floatFlushCursor).toBe(0);
    renderer.destroy();
    expect(internal.floatFlushCursor).toBe(0);
  });

  it('[R12-P1] dormant prep Astral Altar (active=false) suppresses beacon_resonance tether/ring and uses neutral dormant altar visuals while active=true renders owned glow, buff arc & tether', () => {
    const { scene, createdGraphics } = createFullRecordingScene();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = 400;
    const renderer = new BattlefieldRenderer(scene as never);
    const groundG = createdGraphics[1];

    const world = new SimWorld({
      seed: 20261503,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['ironwall', 'windplume', 'starspark'],
    });
    const baseView = world.getWorldView();
    const baseAltar = world.getAltarView()!;
    const playerId = baseView.playerHeroId;

    // Stand right beside the central Astral Altar (600, 860) — inside Altar resonance (288px) and >420px from all wing towers
    const viewWithResonance: SimWorldView = {
      ...baseView,
      phase: 'prep',
      doctrines: {
        active: ['beacon_resonance'],
        pendingOffer: null,
      },
      units: baseView.units.map((u) =>
        u.id === playerId ? { ...u, pos: { x: baseAltar.pos.x, y: baseAltar.pos.y + 40 } } : u,
      ),
    };

    // 1. Dormant prep Altar carrying stale ally ownership & frozen buff timer -> 0 resonance tether/ring & neutral dormant visuals
    const dormantAllyAltar = {
      ...baseAltar,
      active: false,
      owner: 'ally' as const,
      control: 100,
      contested: false,
      buffRemainingTicks: 900,
      buffTotalTicks: 1680,
    };
    renderer.render(viewWithResonance, [], 1 / 60, null, null, null, dormantAllyAltar);

    // Zero beacon_resonance golden tether, dashed radius ring, or hex foot ring
    expect(
      groundG.__lines.filter(
        (l) => l.color === 0xf2b84b && l.x1 === baseAltar.pos.x && l.y1 === baseAltar.pos.y,
      ),
    ).toHaveLength(0);
    expect(
      groundG.__triangles.filter((tr) => tr.color === 0xf2b84b && tr.alpha >= 0.15),
    ).toHaveLength(0);
    expect(
      groundG.__strokes.filter((s) => s.color === 0xffe494 && Math.abs(s.width - 1.8) < 1e-6),
    ).toHaveLength(0);

    // Zero stale emerald owned glow / buff countdown arc; neutral dormant navy interior (34 tris) + dim brass inner ring (40 tris)
    expect(groundG.__triangles.filter((tr) => tr.color === 0x3de09a)).toHaveLength(0);
    expect(groundG.__strokes.filter((s) => s.color === 0x3de09a)).toHaveLength(0);
    expect(
      groundG.__triangles.filter((tr) => tr.color === 0x2b4570 && Math.abs(tr.alpha - 0.025) < 1e-6),
    ).toHaveLength(34);
    expect(
      groundG.__triangles.filter((tr) => tr.color === 0xc89a45 && Math.abs(tr.alpha - 0.22) < 1e-6),
    ).toHaveLength(40);

    // 2. Dormant enemy-owned Altar must also stay neutral (zero danger-red 0xff3b5c glow/arc)
    renderer.render(viewWithResonance, [], 1 / 60, null, null, null, {
      ...dormantAllyAltar,
      owner: 'enemy' as const,
      control: -100,
    });
    expect(groundG.__triangles.filter((tr) => tr.color === 0xff3b5c)).toHaveLength(0);
    expect(groundG.__strokes.filter((s) => s.color === 0xff3b5c)).toHaveLength(0);

    // 3. Active ally-owned Altar (active=true) renders golden beacon_resonance tether/ring + emerald owned glow & buff countdown arc
    const activeAllyAltar = { ...dormantAllyAltar, active: true };
    renderer.render(
      { ...viewWithResonance, phase: 'wave' },
      [],
      1 / 60,
      null,
      null,
      null,
      activeAllyAltar,
    );
    expect(
      groundG.__lines.filter(
        (l) => l.color === 0xf2b84b && l.x1 === baseAltar.pos.x && l.y1 === baseAltar.pos.y,
      ),
    ).toHaveLength(1);
    expect(
      groundG.__triangles.filter((tr) => tr.color === 0xf2b84b && tr.alpha >= 0.15),
    ).toHaveLength(56);
    expect(
      groundG.__strokes.filter((s) => s.color === 0xffe494 && Math.abs(s.width - 1.8) < 1e-6),
    ).toHaveLength(1);
    // Emerald interior (34 tris) + emerald inner dashed circle (40 tris) = 74 tris, plus emerald countdown arc (width 3.4)
    expect(groundG.__triangles.filter((tr) => tr.color === 0x3de09a)).toHaveLength(74);
    expect(
      groundG.__strokes.filter((s) => s.color === 0x3de09a && Math.abs(s.width - 3.4) < 1e-6),
    ).toHaveLength(1);

    for (const g of createdGraphics) {
      expect(g.__counts.fillPath).toBe(0);
      expect(g.__counts.earcutCalls).toBe(0);
    }

    renderer.destroy();
  });

  it('[R13 BUG-3/BUG-4] bakes zero-earcut Lv.1/2/3 tower chassis sprites into towerBodyPool, caches shared tower siege flags, and partitions view.units in a single unitByIdScratch pass', () => {
    interface MockTowerSprite {
      x: number;
      y: number;
      depth: number;
      visible: boolean;
      destroyed: boolean;
      scale: number;
      rotation: number;
      alpha: number;
      originX: number;
      originY: number;
      texture: { key: string };
      setOrigin(ox: number, oy?: number): MockTowerSprite;
      setDepth(d: number): MockTowerSprite;
      setTexture(k: string): MockTowerSprite;
      setVisible(v: boolean): MockTowerSprite;
      setPosition(x: number, y: number): MockTowerSprite;
      setRotation(r: number): MockTowerSprite;
      setScale(s: number): MockTowerSprite;
      setTint(c: number): MockTowerSprite;
      clearTint(): MockTowerSprite;
      setAlpha(a: number): MockTowerSprite;
      destroy(): void;
    }

    const bakedTextures = new Map<string, { w: number; h: number }>();
    const createdImages: MockTowerSprite[] = [];
    let forbiddenBakeCalls = 0;

    const base = createMockScene();
    base.scene.cameras.main.scrollX = 0;
    base.scene.cameras.main.scrollY = 0;
    base.scene.cameras.main.width = 1280;
    base.scene.cameras.main.height = 2000;

    const makeBakeGraphics = () => {
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'generateTexture') {
              return (key: string, w: number, h: number) => {
                bakedTextures.set(key, { w, h });
                return proxy;
              };
            }
            if (
              prop === 'fillPath' ||
              prop === 'fillCircle' ||
              prop === 'strokeCircle' ||
              prop === 'fillEllipse' ||
              prop === 'strokeEllipse' ||
              prop === 'arc' ||
              prop === 'strokeRect'
            ) {
              return () => {
                forbiddenBakeCalls += 1;
                return proxy;
              };
            }
            return () => proxy;
          },
        },
      );
      return proxy;
    };

    const sceneWithSprites = {
      ...base.scene,
      textures: {
        exists: (key: string) => bakedTextures.has(key),
      },
      make: {
        graphics: () => makeBakeGraphics(),
      },
      add: {
        ...base.scene.add,
        image: (x: number, y: number, key: string): MockTowerSprite => {
          const sprite: MockTowerSprite = {
            x,
            y,
            depth: 0,
            visible: true,
            destroyed: false,
            scale: 1,
            rotation: 0,
            alpha: 1,
            originX: 0.5,
            originY: 0.5,
            texture: { key },
            setOrigin(ox, oy = ox) {
              this.originX = ox;
              this.originY = oy;
              return this;
            },
            setDepth(d) {
              this.depth = d;
              return this;
            },
            setTexture(k) {
              this.texture.key = k;
              return this;
            },
            setVisible(v) {
              this.visible = v;
              return this;
            },
            setPosition(nx, ny) {
              this.x = nx;
              this.y = ny;
              return this;
            },
            setRotation(r) {
              this.rotation = r;
              return this;
            },
            setScale(s) {
              this.scale = s;
              return this;
            },
            setTint() {
              return this;
            },
            clearTint() {
              return this;
            },
            setAlpha(a) {
              this.alpha = a;
              return this;
            },
            destroy() {
              this.destroyed = true;
            },
          };
          createdImages.push(sprite);
          return sprite;
        },
      },
    };

    const renderer = new BattlefieldRenderer(sceneWithSprites as never);
    // [Slice 2C] Sprite atlas pre-warms eagerly during construction (before first combat render) with 0 forbidden Earcut calls
    expect(forbiddenBakeCalls).toBe(0);
    expect(bakedTextures.get('bl_ms_tower_lv1')).toEqual({ w: 160, h: 160 });
    expect(bakedTextures.get('bl_ms_tower_lv2')).toEqual({ w: 160, h: 160 });
    expect(bakedTextures.get('bl_ms_tower_lv3')).toEqual({ w: 160, h: 160 });
    expect(bakedTextures.has('bl_ms_fx_ring')).toBe(true);
    const internals = renderer as unknown as Record<string, unknown> & {
      unitByIdScratch: Map<number, UnitState>;
      towerBodyPool: MockTowerSprite[];
      towerSiegeFlagsScratch: number[];
      scratchTowers: UnitState[];
      scratchEnemies: UnitState[];
      scratchHeroes: UnitState[];
    };

    // Removed 7 redundant per-frame Map/Set rebuild fields stay gone
    for (const removedKey of [
      'unitPositions',
      'aliveUnitIds',
      'allyUnitIds',
      'allyTowerIdsScratch',
      'heroFacings',
      'presentUnitIdsScratch',
      'aliveEnemyPositionsScratch',
    ]) {
      expect(removedKey in internals).toBe(false);
    }

    const world = new SimWorld({
      seed: 20261513,
      mode: 'standard_three_lane',
      heroIds: ['starspark', 'ironwall', 'windplume'],
    });
    const view = world.getWorldView();
    const towers = view.units.filter((u) => u.kind === 'tower');
    expect(towers).toHaveLength(9);

    // Set distinct tower ranks (Lv.1, Lv.2, Lv.3) and put 1 injured tower (<78% HP) under active enemy siege
    towers[0].towerLevel = 1;
    towers[1].towerLevel = 2;
    towers[2].towerLevel = 3;
    towers[1].hp = Math.round(towers[1].maxHp * 0.5); // injured & besieged
    towers[2].hp = Math.round(towers[2].maxHp * 0.5); // injured & safe
    const siegeEnemy: UnitState = {
      ...view.units[0],
      id: 999501,
      kind: 'minion',
      team: 'enemy',
      lane: towers[1].lane,
      alive: true,
      pos: { x: towers[1].pos.x + 120, y: towers[1].pos.y },
      hp: 200,
      maxHp: 200,
      radius: 14,
      statuses: [],
    };
    const viewWithSiege = { ...view, units: [...view.units, siegeEnemy] };

    // Frame 1: bakes all 3 static tower textures (160x160, strictly 0 forbidden Earcut/fillPath calls)
    renderer.render(viewWithSiege, [], 1 / 60);
    expect(forbiddenBakeCalls).toBe(0);
    expect(bakedTextures.get('bl_ms_tower_lv1')).toEqual({ w: 160, h: 160 });
    expect(bakedTextures.get('bl_ms_tower_lv2')).toEqual({ w: 160, h: 160 });
    expect(bakedTextures.get('bl_ms_tower_lv3')).toEqual({ w: 160, h: 160 });

    expect(internals.towerBodyPool).toHaveLength(9);
    expect(internals.towerBodyPool.every((s) => s.visible && s.depth === 17)).toBe(true);
    expect(internals.towerBodyPool[0].texture.key).toBe('bl_ms_tower_lv1');
    expect(internals.towerBodyPool[1].texture.key).toBe('bl_ms_tower_lv2');
    expect(internals.towerBodyPool[2].texture.key).toBe('bl_ms_tower_lv3');

    // Single-pass partition & unitByIdScratch parity
    expect(internals.unitByIdScratch.size).toBe(viewWithSiege.units.length);
    expect(internals.scratchTowers).toHaveLength(9);
    expect(internals.scratchEnemies).toHaveLength(1);
    expect(internals.scratchHeroes).toHaveLength(3);

    // Shared siege cache records 2 (besieged) for towers[1], 1 (checked safe) for towers[2], 0 (full HP) for towers[0]
    expect(internals.towerSiegeFlagsScratch[0]).toBe(0);
    expect(internals.towerSiegeFlagsScratch[1]).toBe(2);
    expect(internals.towerSiegeFlagsScratch[2]).toBe(1);

    // Frame 2: destroying one tower hides unused 9th sprite and upgrading towers[0] swaps texture in-place (zero pool growth)
    towers[0].towerLevel = 3;
    towers[8].alive = false;
    towers[8].hp = 0;
    renderer.render(viewWithSiege, [], 1 / 60);
    expect(internals.towerBodyPool).toHaveLength(9);
    expect(internals.towerBodyPool.filter((s) => s.visible)).toHaveLength(8);
    expect(internals.towerBodyPool[8].visible).toBe(false);
    expect(internals.towerBodyPool[0].texture.key).toBe('bl_ms_tower_lv3');

    // reset() hides all pooled tower sprites & clears scratch; destroy() destroys and empties pool
    const allTowerSprites = [...internals.towerBodyPool];
    renderer.reset();
    expect(allTowerSprites.every((s) => !s.visible)).toBe(true);
    expect(internals.unitByIdScratch.size).toBe(0);
    expect(internals.towerSiegeFlagsScratch).toHaveLength(0);
    renderer.destroy();
    expect(allTowerSprites.every((s) => s.destroyed)).toBe(true);
    expect(internals.towerBodyPool).toHaveLength(0);
  });

  it('renders in-world tower repair/rebuild/inspect hover preview with projected overhead bar, shield cap, off-screen arrow, and zero Earcut/strokeRect/danger red', () => {
    interface RectRec {
      x: number;
      y: number;
      w: number;
      h: number;
      color: number;
      alpha: number;
    }
    interface LineRec {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: number;
      alpha: number;
    }
    interface TriRec {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      x3: number;
      y3: number;
      color: number;
      alpha: number;
    }
    interface RecordingG {
      __counts: {
        fillPath: number;
        strokeRect: number;
        earcutCalls: number;
        dangerRed: number;
      };
      __rects: RectRec[];
      __lines: LineRec[];
      __tris: TriRec[];
    }

    const createdGraphics: RecordingG[] = [];
    const makeRecGraphics = (): RecordingG => {
      const counts = { fillPath: 0, strokeRect: 0, earcutCalls: 0, dangerRed: 0 };
      const rects: RectRec[] = [];
      const lines: LineRec[] = [];
      const tris: TriRec[] = [];
      const fillState = { color: 0, alpha: 1 };
      const lineState = { color: 0, alpha: 1 };
      const target: Record<string, unknown> = {
        __counts: counts,
        __rects: rects,
        __lines: lines,
        __tris: tris,
      };
      const proxy: Record<string, unknown> = new Proxy(target, {
        get(t, prop) {
          if (
            prop === '__counts' ||
            prop === '__rects' ||
            prop === '__lines' ||
            prop === '__tris'
          ) {
            return t[prop];
          }
          if (prop === 'destroy') return () => {};
          if (prop === 'clear') {
            return () => {
              rects.length = 0;
              lines.length = 0;
              tris.length = 0;
              return proxy;
            };
          }
          if (prop === 'fillStyle') {
            return (color = 0, alpha = 1) => {
              fillState.color = color;
              fillState.alpha = alpha;
              if (color === 0xff3b5c) counts.dangerRed += 1;
              return proxy;
            };
          }
          if (prop === 'lineStyle') {
            return (_w = 1, color = 0, alpha = 1) => {
              lineState.color = color;
              lineState.alpha = alpha;
              if (color === 0xff3b5c) counts.dangerRed += 1;
              return proxy;
            };
          }
          if (prop === 'fillRect') {
            return (x: number, y: number, w: number, h: number) => {
              rects.push({ x, y, w, h, color: fillState.color, alpha: fillState.alpha });
              return proxy;
            };
          }
          if (prop === 'lineBetween') {
            return (x1: number, y1: number, x2: number, y2: number) => {
              lines.push({ x1, y1, x2, y2, color: lineState.color, alpha: lineState.alpha });
              return proxy;
            };
          }
          if (prop === 'fillTriangle') {
            return (
              x1: number,
              y1: number,
              x2: number,
              y2: number,
              x3: number,
              y3: number,
            ) => {
              tris.push({
                x1,
                y1,
                x2,
                y2,
                x3,
                y3,
                color: fillState.color,
                alpha: fillState.alpha,
              });
              return proxy;
            };
          }
          if (prop === 'strokeRect') {
            return () => {
              counts.strokeRect += 1;
              return proxy;
            };
          }
          if (
            prop === 'fillPath' ||
            prop === 'fillCircle' ||
            prop === 'strokeCircle' ||
            prop === 'fillEllipse' ||
            prop === 'strokeEllipse' ||
            prop === 'arc'
          ) {
            return () => {
              if (prop === 'fillPath') counts.fillPath += 1;
              counts.earcutCalls += 1;
              return proxy;
            };
          }
          return () => proxy;
        },
      });
      return proxy as unknown as RecordingG;
    };

    const { scene, createdTexts } = createMockScene();
    scene.add.graphics = () => {
      const g = makeRecGraphics();
      createdGraphics.push(g);
      return g as unknown as Record<string, unknown>;
    };

    const world = new SimWorld({
      seed: 20261520,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
    });
    const baseView = world.getWorldView();
    const midOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const leftOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    const playerHero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;

    // Center camera on midOuter so it is clearly on-screen
    scene.cameras.main.width = 1280;
    scene.cameras.main.height = 720;
    scene.cameras.main.zoomX = 1;
    scene.cameras.main.zoomY = 1;
    scene.cameras.main.scrollX = midOuter.pos.x - 640;
    scene.cameras.main.scrollY = midOuter.pos.y - 360;

    const renderer = new BattlefieldRenderer(scene as never);
    const fxG = createdGraphics[3]; // 0: bg, 1: ground, 2: unit, 3: fx
    const getPreviewLabel = () =>
      (renderer as unknown as { towerPreviewLabel: MockTextStats | null }).towerPreviewLabel;

    // 1. Affordable repair preview with heal + fortify_craft shield on damaged tower
    const damagedView: SimWorldView = {
      ...baseView,
      phase: 'wave',
      units: baseView.units.map((u) =>
        u.id === midOuter.id ? { ...u, hp: Math.max(100, u.maxHp - 600), shield: 0 } : u,
      ),
    };
    const repairPreview: TowerWorkPreview = {
      towerId: midOuter.id,
      kind: 'repair',
      healAmount: 350,
      shieldGain: 200,
      cost: 60,
      affordable: true,
    };
    renderer.render(damagedView, [], 1 / 60, null, null, null, null, null, repairPreview);

    expect(fxG.__rects.some((r) => r.color === 0x6ef2b8 && r.h === 8 && r.w > 10)).toBe(true);
    expect(fxG.__rects.some((r) => r.color === 0x7ceeff && r.h === 8 && r.w >= 6)).toBe(true);
    expect(fxG.__lines.filter((l) => l.color === 0xffe08a).length).toBeGreaterThanOrEqual(8);
    expect(fxG.__tris.some((tr) => tr.color === 0xffe08a)).toBe(true);
    const label1 = getPreviewLabel();
    expect(label1).not.toBeNull();
    expect(label1!.visible).toBe(true);
    expect(label1!.text).toBe('修缮 +350HP · +200盾');
    expect(label1!.style.color).toBe('#b9fce0');

    // 2. Near-full repair uses 3px top-edge cyan shield cap & clamps displayed heal to missing HP
    const nearFullView: SimWorldView = {
      ...damagedView,
      units: baseView.units.map((u) =>
        u.id === midOuter.id ? { ...u, hp: u.maxHp - 50, shield: 0 } : u,
      ),
    };
    renderer.render(nearFullView, [], 1 / 60, null, null, null, null, null, repairPreview);
    expect(fxG.__rects.some((r) => r.color === 0x7ceeff && r.h === 3 && r.w >= 14)).toBe(true);
    expect(getPreviewLabel()!.text).toBe('修缮 +50HP · +200盾');

    // 3. Unaffordable repair uses slate-blue tint (0x93c5fd), zero danger red, cost hint
    renderer.render(damagedView, [], 1 / 60, null, null, null, null, null, {
      ...repairPreview,
      affordable: false,
    });
    expect(fxG.__rects.some((r) => r.color === 0x93c5fd && r.h === 8)).toBe(true);
    expect(fxG.__lines.filter((l) => l.color === 0x93c5fd).length).toBeGreaterThanOrEqual(8);
    expect(getPreviewLabel()!.text).toBe('修缮需 60g');
    expect(getPreviewLabel()!.style.color).toBe('#cbd5f5');

    // 4. Rebuild preview on ruined plinth renders sky-cyan ring, brackets & rebuild tag
    const ruinedView: SimWorldView = {
      ...baseView,
      phase: 'prep',
      units: baseView.units.map((u) =>
        u.id === midOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
      ),
    };
    renderer.render(ruinedView, [], 1 / 60, null, null, null, null, null, {
      towerId: midOuter.id,
      kind: 'rebuild',
      cost: 180,
      affordable: true,
    });
    expect(fxG.__lines.filter((l) => l.color === 0x7ceeff).length).toBeGreaterThanOrEqual(8);
    expect(getPreviewLabel()!.visible).toBe(true);
    expect(getPreviewLabel()!.text).toBe('重建 180g · 2波完工');

    // 5. Inspect preview draws brackets/ring without duplicate floating tag
    renderer.render(damagedView, [], 1 / 60, null, null, null, null, null, {
      towerId: midOuter.id,
      kind: 'inspect',
    });
    expect(fxG.__lines.filter((l) => l.color === 0xffe08a).length).toBeGreaterThanOrEqual(8);
    expect(getPreviewLabel()!.visible).toBe(false);

    // 6. Off-screen hovered tower draws orbiting directional chevron around living player hero & hides tower label
    const offscreenView: SimWorldView = {
      ...damagedView,
      units: damagedView.units.map((u) => {
        if (u.id === leftOuter.id) {
          return { ...u, pos: { x: 200, y: 200 }, hp: Math.max(100, u.maxHp - 500) };
        }
        if (u.id === playerHero.id) {
          return { ...u, alive: true, pos: { x: 1800, y: 1800 } };
        }
        return u;
      }),
    };
    scene.cameras.main.scrollX = 1800 - 640;
    scene.cameras.main.scrollY = 1800 - 360;
    renderer.render(offscreenView, [], 1 / 60, null, null, null, null, null, {
      towerId: leftOuter.id,
      kind: 'repair',
      healAmount: 350,
      cost: 60,
      affordable: true,
    });
    expect(getPreviewLabel()!.visible).toBe(false);
    // Orbiting chevron near playerHero (1800, 1800) drawn via fillTriangle in accent color
    const chevronTris = fxG.__tris.filter(
      (tr) =>
        tr.color === 0xffe08a &&
        Math.hypot(tr.x1 - 1800, tr.y1 - 1800) < 140,
    );
    expect(chevronTris.length).toBeGreaterThanOrEqual(2);

    // 7. Victory/defeat/null hides preview cleanly
    scene.cameras.main.scrollX = midOuter.pos.x - 640;
    scene.cameras.main.scrollY = midOuter.pos.y - 360;
    renderer.render(
      { ...damagedView, phase: 'victory' },
      [],
      1 / 60,
      null,
      null,
      null,
      null,
      null,
      repairPreview,
    );
    expect(getPreviewLabel()!.visible).toBe(false);
    expect(fxG.__rects.length).toBe(0);

    // 8. Strictly zero fillPath, zero Earcut, zero strokeRect, and zero danger red across fxGraphics
    expect(fxG.__counts.fillPath).toBe(0);
    expect(fxG.__counts.earcutCalls).toBe(0);
    expect(fxG.__counts.strokeRect).toBe(0);
    expect(fxG.__counts.dangerRed).toBe(0);
    expect(createdTexts.length).toBeGreaterThan(0);

    // 9. reset() and destroy() destroy and null towerPreviewLabel
    renderer.render(damagedView, [], 1 / 60, null, null, null, null, null, repairPreview);
    const liveLabel = getPreviewLabel()!;
    expect(liveLabel.destroyed).toBe(false);
    renderer.reset();
    expect(liveLabel.destroyed).toBe(true);
    expect(getPreviewLabel()).toBeNull();
    renderer.render(damagedView, [], 1 / 60, null, null, null, null, null, repairPreview);
    const secondLabel = getPreviewLabel()!;
    renderer.destroy();
    expect(secondLabel.destroyed).toBe(true);
    expect(getPreviewLabel()).toBeNull();
  });
});
