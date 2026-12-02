import { describe, expect, it } from 'vitest';
import type { HeroModuleHooks, SimEvent } from '../contracts.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

describe('deterministic replay and world digest', () => {
  it('reproduces bit-for-bit identical digest and event stream across a full multi-second battle', () => {
    const TOTAL_TICKS = 900; // 15 seconds at 60Hz
    const world = new SimWorld({ seed: 20261128, mode: 'm0_single_lane' });
    const heroId = world.getWorldView().playerHeroId;

    const recordedEvents: SimEvent[] = [];
    const checkpoints = new Map<number, string>();

    for (let t = 1; t <= TOTAL_TICKS; t++) {
      if (t === 1) {
        world.enqueueCommand({ type: 'start_wave_early' });
      }
      if (t === 15) {
        world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });
      }
      if (t === 110) {
        world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
      }
      if (t === 220) {
        world.enqueueCommand({ type: 'cast_skill', heroId, slot: 'W' });
      }
      if (t === 360) {
        world.enqueueCommand({
          type: 'basic_attack',
          heroId,
          targetPos: { x: 600, y: 800 },
        });
      }
      if (t === 420) {
        world.enqueueCommand({
          type: 'cast_skill',
          heroId,
          slot: 'Q',
          targetPos: { x: 600, y: 820 },
        });
      }
      if (t === 500) {
        world.enqueueCommand({
          type: 'cast_skill',
          heroId,
          slot: 'E',
          targetPos: { x: 600, y: 780 },
        });
      }
      if (t === 560) {
        world.enqueueCommand({
          type: 'cast_skill',
          heroId,
          slot: 'R',
          targetPos: { x: 600, y: 720 },
        });
      }
      if (t === 700) {
        world.enqueueCommand({ type: 'move', heroId, dir: { x: 0.4, y: 0.9 } });
      }
      if (t === 780) {
        world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
      }

      recordedEvents.push(...world.step());

      if (t === 300 || t === 600 || t === TOTAL_TICKS) {
        checkpoints.set(t, computeWorldDigest(world.getWorldView()));
      }
    }

    // Ensure meaningful battle actually happened
    expect(recordedEvents.some((e) => e.type === 'damage')).toBe(true);
    expect(recordedEvents.some((e) => e.type === 'skill_cast' && e.slot === 'Q')).toBe(true);
    expect(recordedEvents.some((e) => e.type === 'skill_cast' && e.slot === 'W')).toBe(true);
    expect(recordedEvents.some((e) => e.type === 'skill_cast' && e.slot === 'E')).toBe(true);
    expect(recordedEvents.some((e) => e.type === 'skill_cast' && e.slot === 'R')).toBe(true);

    const replayLog = world.getReplayLog();
    expect(replayLog.frames.length).toBeGreaterThan(0);

    // Verify replayLog isolation: mutating returned log doesn't affect internal log
    replayLog.frames.push({ tick: 9999, commands: [{ type: 'start_wave_early' }] });
    expect(world.getReplayLog().frames.length).toBe(replayLog.frames.length - 1);

    const cleanLog = world.getReplayLog();
    const mid300 = runReplay(cleanLog, 300);
    expect(computeWorldDigest(mid300.world.getWorldView())).toBe(checkpoints.get(300));

    const mid600 = runReplay(cleanLog, 600);
    expect(computeWorldDigest(mid600.world.getWorldView())).toBe(checkpoints.get(600));

    const fullReplay = runReplay(cleanLog, TOTAL_TICKS);
    expect(computeWorldDigest(fullReplay.world.getWorldView())).toBe(checkpoints.get(TOTAL_TICKS));
    expect(fullReplay.events).toEqual(recordedEvents);
    expect(fullReplay.world.getReplayLog()).toEqual(cleanLog);
  });

  it('replays deterministically with HeroModuleHooks that emit per-tick commands', () => {
    const createHooks = (): HeroModuleHooks => ({
      onHeroTick(ctx, hero) {
        if (ctx.world.tick === 30) {
          return [{ type: 'cast_skill', heroId: hero.id, slot: 'W' }];
        }
        return undefined;
      },
    });

    const original = new SimWorld({
      seed: 777,
      mode: 'm0_single_lane',
      hooks: createHooks(),
    });
    const events: SimEvent[] = [];
    original.enqueueCommand({ type: 'start_wave_early' });
    for (let t = 0; t < 240; t++) {
      events.push(...original.step());
    }

    const log = original.getReplayLog();
    // Hook-emitted commands must NOT be stored in replay log
    expect(log.frames).toHaveLength(1);

    const replayed = runReplay(log, 240, createHooks());
    expect(computeWorldDigest(replayed.world.getWorldView())).toBe(
      computeWorldDigest(original.getWorldView()),
    );
    expect(replayed.events).toEqual(events);
  });

  it('diverges deterministically across different seeds', () => {
    const runWithSeed = (seed: number): string => {
      const world = new SimWorld({ seed, mode: 'm0_single_lane' });
      const heroId = world.getWorldView().playerHeroId;
      world.enqueueCommand({ type: 'start_wave_early' });
      world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });
      for (let t = 0; t < 360; t++) {
        if (t === 60) {
          world.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
        }
        world.step();
      }
      return computeWorldDigest(world.getWorldView());
    };

    const d1a = runWithSeed(101);
    const d1b = runWithSeed(101);
    const d2a = runWithSeed(202);
    const d2b = runWithSeed(202);

    expect(d1a).toBe(d1b);
    expect(d2a).toBe(d2b);
    expect(d1a).not.toBe(d2a);
  });

  it('handles zero-tick replay and detects single-unit state changes in computeWorldDigest', () => {
    const world = new SimWorld({ seed: 1, mode: 'm0_single_lane' });
    const d0 = computeWorldDigest(world.getWorldView());

    const emptyReplay = runReplay(world.getReplayLog(), 0);
    expect(emptyReplay.events).toEqual([]);
    expect(computeWorldDigest(emptyReplay.world.getWorldView())).toBe(d0);

    const heroId = world.getWorldView().playerHeroId;
    world.enqueueCommand({ type: 'move', heroId, dir: { x: 1, y: 0 } });
    world.step();
    const d1 = computeWorldDigest(world.getWorldView());
    expect(d1).not.toBe(d0);

    // Unpicked pendingOffer must NOT alter digest; active doctrines MUST alter digest
    const baseView = world.getWorldView();
    expect(
      computeWorldDigest({
        ...baseView,
        doctrines: { active: [], pendingOffer: { wave: 6, options: ['rapid_turrets'] } },
      }),
    ).toBe(d1);
    expect(
      computeWorldDigest({
        ...baseView,
        doctrines: { active: ['rapid_turrets'], pendingOffer: null },
      }),
    ).not.toBe(d1);
  });
});
