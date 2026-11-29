import { describe, expect, it, vi } from 'vitest';
import type { SimEvent, SimWorldView } from '../sim/contracts.ts';
import { SimWorld } from '../sim/core/world.ts';

vi.mock('phaser', () => ({ default: {} }));

import { BattlefieldRenderer } from './battlefieldRenderer.ts';

interface MockTextStats {
  text: string;
  style: { color: string };
  setTextCalls: number;
  setColorCalls: number;
  setText(next: string): MockTextStats;
  setColor(next: string): MockTextStats;
  setOrigin(): MockTextStats;
  setDepth(): MockTextStats;
  setVisible(): MockTextStats;
  setPosition(): MockTextStats;
  setScale(): MockTextStats;
  setAlpha(): MockTextStats;
  destroy(): void;
}

function createNoopGraphics() {
  const target: Record<string, unknown> = {};
  const proxy: Record<string, unknown> = new Proxy(target, {
    get(_t, prop) {
      if (prop === 'destroy') {
        return () => {};
      }
      return () => proxy;
    },
  });
  return proxy;
}

function createMockScene() {
  const createdTexts: MockTextStats[] = [];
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
      graphics: () => createNoopGraphics(),
      text: (_x: number, _y: number, initialText: string, style?: { color?: string }) => {
        const obj: MockTextStats = {
          text: initialText,
          style: { color: style?.color ?? '#ffd966' },
          setTextCalls: 0,
          setColorCalls: 0,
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
          setVisible() {
            return this;
          },
          setPosition() {
            return this;
          },
          setScale() {
            return this;
          },
          setAlpha() {
            return this;
          },
          destroy() {},
        };
        createdTexts.push(obj);
        return obj;
      },
    },
  };
  return { scene, createdTexts };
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
});
