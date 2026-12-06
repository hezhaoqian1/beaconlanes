import { describe, expect, it } from 'vitest';
import type { SimEvent, SkillSlot, ZoneEffectState } from '../sim/contracts.ts';
import {
  AUDIO_PREFS_STORAGE_KEY,
  getAlertCuePriority,
  loadAudioPrefs,
  planAudioCues,
  saveAudioPrefs,
  SoundEngine,
  syncBattleMilestoneAudio,
  syncHeroZoneAudio,
  syncSanctuaryZoneAudio,
  type AlertAudioCueKind,
  type AudioCueKind,
  type AudioStorageLike,
} from './soundEngine.ts';

const PLAYER_ID = 101;
const COMPANION_ID = 102;

function makeDamageEvent(
  overrides: Partial<Extract<SimEvent, { type: 'damage' }>> = {},
): Extract<SimEvent, { type: 'damage' }> {
  return {
    type: 'damage',
    tick: 10,
    sourceId: 201,
    targetId: 301,
    amount: 45,
    damageType: 'physical',
    blocked: 0,
    pos: { x: 400, y: 300 },
    ...overrides,
  };
}

function makeSkillEvent(
  slot: SkillSlot,
  heroId = PLAYER_ID,
  tick = 20,
): Extract<SimEvent, { type: 'skill_cast' }> {
  return {
    type: 'skill_cast',
    tick,
    heroId,
    slot,
    pos: { x: 400, y: 300 },
  };
}

interface FakeAudioParamRecord {
  op: 'set' | 'linear' | 'exp' | 'cancel' | 'hold';
  value: number;
  time: number;
}

class FakeAudioParam {
  private intrinsicValue: number;
  private readonly getCurrentTime: () => number;
  private readonly maxAllowedValue: number | null;
  private events: Array<{ op: 'set' | 'linear' | 'exp'; value: number; time: number }> = [];
  readonly history: FakeAudioParamRecord[] = [];

  constructor(
    initial = 0,
    getCurrentTime: () => number = () => 0,
    maxAllowedValue: number | null = null,
  ) {
    this.intrinsicValue = initial;
    this.getCurrentTime = getCurrentTime;
    this.maxAllowedValue = maxAllowedValue;
  }

  get value(): number {
    return this.getValueAt(this.getCurrentTime());
  }

  set value(v: number) {
    if (!Number.isFinite(v)) {
      throw new RangeError(`Non-finite AudioParam value: ${v}`);
    }
    this.validateBound(v);
    this.intrinsicValue = v;
  }

  getValueAt(t: number): number {
    let curVal = this.intrinsicValue;
    let curTime = 0;
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.time <= t) {
        curVal = ev.value;
        curTime = ev.time;
      } else {
        if (ev.op === 'linear' && ev.time > curTime) {
          const frac = (t - curTime) / (ev.time - curTime);
          return curVal + (ev.value - curVal) * frac;
        }
        if (ev.op === 'exp' && ev.time > curTime && curVal > 0 && ev.value > 0) {
          const frac = (t - curTime) / (ev.time - curTime);
          return curVal * Math.pow(ev.value / curVal, frac);
        }
        break;
      }
    }
    return curVal;
  }

  private validateBound(value: number): void {
    if (this.maxAllowedValue !== null && value > this.maxAllowedValue) {
      throw new RangeError(
        `AudioParam value ${value} exceeds maximum ${this.maxAllowedValue}`,
      );
    }
  }

  setValueAtTime(value: number, startTime: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(startTime)) {
      throw new RangeError('Non-finite setValueAtTime argument');
    }
    this.validateBound(value);
    this.events.push({ op: 'set', value, time: startTime });
    this.events.sort((a, b) => a.time - b.time);
    this.history.push({ op: 'set', value, time: startTime });
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(endTime)) {
      throw new RangeError('Non-finite linearRampToValueAtTime argument');
    }
    this.validateBound(value);
    this.events.push({ op: 'linear', value, time: endTime });
    this.events.sort((a, b) => a.time - b.time);
    this.history.push({ op: 'linear', value, time: endTime });
    return this;
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime)) {
      throw new RangeError(
        `Invalid exponentialRampToValueAtTime(${value}, ${endTime})`,
      );
    }
    this.validateBound(value);
    this.events.push({ op: 'exp', value, time: endTime });
    this.events.sort((a, b) => a.time - b.time);
    this.history.push({ op: 'exp', value, time: endTime });
    return this;
  }

  cancelScheduledValues(cancelTime: number): this {
    if (!Number.isFinite(cancelTime)) {
      throw new RangeError('Non-finite cancelScheduledValues argument');
    }
    this.events = this.events.filter((e) => e.time < cancelTime);
    this.history.push({ op: 'cancel', value: this.value, time: cancelTime });
    return this;
  }

  enableCancelAndHold(): void {
    (
      this as FakeAudioParam & {
        cancelAndHoldAtTime?: (cancelTime: number) => FakeAudioParam;
      }
    ).cancelAndHoldAtTime = (cancelTime: number): FakeAudioParam => {
      if (!Number.isFinite(cancelTime)) {
        throw new RangeError('Non-finite cancelAndHoldAtTime argument');
      }
      const held = this.getValueAt(cancelTime);
      this.events = this.events.filter((e) => e.time < cancelTime);
      this.events.push({ op: 'set', value: held, time: cancelTime });
      this.events.sort((a, b) => a.time - b.time);
      this.history.push({ op: 'hold', value: held, time: cancelTime });
      return this;
    };
  }
}

class FakeAudioNode {
  connections: FakeAudioNode[] = [];
  disconnected = false;

  connect(dest: FakeAudioNode): FakeAudioNode {
    this.connections.push(dest);
    return dest;
  }

  disconnect(): void {
    this.disconnected = true;
    this.connections = [];
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain: FakeAudioParam;

  constructor(getCurrentTime: () => number, withCancelAndHold = false) {
    super();
    this.gain = new FakeAudioParam(1, getCurrentTime);
    if (withCancelAndHold) {
      this.gain.enableCancelAndHold();
    }
  }
}

class FakeCompressorNode extends FakeAudioNode {
  readonly threshold: FakeAudioParam;
  readonly knee: FakeAudioParam;
  readonly ratio: FakeAudioParam;
  readonly attack: FakeAudioParam;
  readonly release: FakeAudioParam;

  constructor(getCurrentTime: () => number) {
    super();
    this.threshold = new FakeAudioParam(-24, getCurrentTime);
    this.knee = new FakeAudioParam(30, getCurrentTime);
    this.ratio = new FakeAudioParam(12, getCurrentTime);
    this.attack = new FakeAudioParam(0.003, getCurrentTime);
    this.release = new FakeAudioParam(0.25, getCurrentTime);
  }
}

class FakeBiquadFilterNode extends FakeAudioNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency: FakeAudioParam;
  readonly Q: FakeAudioParam;

  constructor(getCurrentTime: () => number, nyquist: number) {
    super();
    this.frequency = new FakeAudioParam(350, getCurrentTime, nyquist);
    this.Q = new FakeAudioParam(1, getCurrentTime);
  }
}

class FakeOscillatorNode extends FakeAudioNode {
  type: OscillatorType = 'sine';
  readonly frequency: FakeAudioParam;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  constructor(getCurrentTime: () => number, nyquist: number) {
    super();
    this.frequency = new FakeAudioParam(440, getCurrentTime, nyquist);
  }

  start(when = 0): void {
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid start(${when})`);
    }
    this.startedAt = when;
  }

  stop(when = 0): void {
    if (!Number.isFinite(when) || (this.startedAt !== null && when < this.startedAt)) {
      throw new RangeError(`Invalid stop(${when}) after start(${this.startedAt})`);
    }
    this.stoppedAt = when;
  }
}

class FakeBufferSourceNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
  loop = false;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  startOffset: number | null = null;
  stoppedAt: number | null = null;

  start(when = 0, offset = 0): void {
    if (!Number.isFinite(when) || when < 0 || !Number.isFinite(offset) || offset < 0) {
      throw new RangeError(`Invalid start(${when}, ${offset})`);
    }
    this.startedAt = when;
    this.startOffset = offset;
  }

  stop(when = 0): void {
    if (!Number.isFinite(when) || (this.startedAt !== null && when < this.startedAt)) {
      throw new RangeError(`Invalid stop(${when}) after start(${this.startedAt})`);
    }
    this.stoppedAt = when;
  }
}

class FakeAudioContext {
  state: AudioContextState | 'interrupted' = 'suspended';
  currentTime = 0;
  readonly sampleRate: number;
  readonly destination = new FakeAudioNode();

  readonly gains: FakeGainNode[] = [];
  readonly compressors: FakeCompressorNode[] = [];
  readonly filters: FakeBiquadFilterNode[] = [];
  readonly oscillators: FakeOscillatorNode[] = [];
  readonly bufferSources: FakeBufferSourceNode[] = [];
  resumeCalls = 0;
  closeCalls = 0;
  autoRunOnResume = true;
  rejectResume = false;
  rejectClose = false;
  throwOnCompressor = false;
  withCancelAndHold = false;

  constructor(sampleRate = 44100) {
    this.sampleRate = sampleRate;
  }

  resume(): Promise<void> {
    this.resumeCalls++;
    if (this.rejectResume) {
      return Promise.reject(new Error('Autoplay policy blocked resume'));
    }
    if (
      this.autoRunOnResume &&
      (this.state === 'suspended' || this.state === 'interrupted')
    ) {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls++;
    this.state = 'closed';
    if (this.rejectClose) {
      return Promise.reject(new Error('AudioContext close failed'));
    }
    return Promise.resolve();
  }

  createGain(): FakeGainNode {
    const node = new FakeGainNode(() => this.currentTime, this.withCancelAndHold);
    this.gains.push(node);
    return node;
  }

  createDynamicsCompressor(): FakeCompressorNode {
    if (this.throwOnCompressor) {
      throw new Error('DynamicsCompressor unavailable');
    }
    const node = new FakeCompressorNode(() => this.currentTime);
    this.compressors.push(node);
    return node;
  }

  createBiquadFilter(): FakeBiquadFilterNode {
    const node = new FakeBiquadFilterNode(
      () => this.currentTime,
      this.sampleRate * 0.5,
    );
    this.filters.push(node);
    return node;
  }

  createOscillator(): FakeOscillatorNode {
    const node = new FakeOscillatorNode(
      () => this.currentTime,
      this.sampleRate * 0.5,
    );
    this.oscillators.push(node);
    return node;
  }

  createBufferSource(): FakeBufferSourceNode {
    const node = new FakeBufferSourceNode();
    this.bufferSources.push(node);
    return node;
  }

  createBuffer(
    _channels: number,
    length: number,
    sampleRate: number,
  ): AudioBuffer {
    const channelData = new Float32Array(length);
    return {
      length,
      duration: length / sampleRate,
      getChannelData: () => channelData,
    } as unknown as AudioBuffer;
  }
}

describe('planAudioCues (pure planner)', () => {
  it('returns empty array for empty or non-audible event batches', () => {
    expect(planAudioCues([], PLAYER_ID)).toEqual([]);
    expect(
      planAudioCues(
        [
          { type: 'heal', tick: 1, sourceId: PLAYER_ID, targetId: PLAYER_ID, amount: 30, pos: { x: 0, y: 0 } },
          { type: 'gold_change', tick: 1, delta: 20, total: 120, reason: 'wave' },
          { type: 'status_applied', tick: 1, targetId: PLAYER_ID, kind: 'shield', durationTicks: 120 },
          { type: 'phase_change', tick: 1, phase: 'prep', wave: 1 },
          makeDamageEvent({ amount: 0, blocked: 0 }),
        ],
        PLAYER_ID,
      ),
    ).toEqual([]);
  });

  it('emits last_hit for player last-hits and kill for non-player kills', () => {
    const playerLastHit: SimEvent = {
      type: 'kill',
      tick: 50,
      killerId: PLAYER_ID,
      victimId: 501,
      victimKind: 'minion',
      isLastHitByPlayer: true,
      goldAwarded: 24,
      xpAwarded: 35,
      pos: { x: 300, y: 300 },
    };
    const otherKill: SimEvent = {
      type: 'kill',
      tick: 50,
      killerId: COMPANION_ID,
      victimId: 502,
      victimKind: 'minion',
      isLastHitByPlayer: false,
      goldAwarded: 0,
      xpAwarded: 20,
      pos: { x: 320, y: 300 },
    };

    const cues = planAudioCues([otherKill, playerLastHit], PLAYER_ID);
    expect(cues.map((c) => c.kind)).toEqual(['last_hit', 'kill']);
    expect(cues[0].priority).toBeGreaterThan(cues[1].priority);
    expect(cues[0].gain).toBeGreaterThan(cues[1].gain);
  });

  it('maps Q, W, E, R skill_cast events to skill_q, skill_w, skill_e, skill_r', () => {
    const events: SimEvent[] = [
      makeSkillEvent('Q'),
      makeSkillEvent('W'),
      makeSkillEvent('E'),
      makeSkillEvent('R'),
    ];
    const cues = planAudioCues(events, PLAYER_ID);
    const kinds = cues.map((c) => c.kind);
    expect(kinds).toHaveLength(4);
    expect(new Set(kinds)).toEqual(
      new Set<AudioCueKind>(['skill_q', 'skill_w', 'skill_e', 'skill_r']),
    );
    // Ultimate (R) should outrank basic skills.
    expect(cues[0].kind).toBe('skill_r');
  });

  it('prioritizes player skills over companion skills of the same slot', () => {
    const cues = planAudioCues(
      [makeSkillEvent('Q', COMPANION_ID, 25), makeSkillEvent('Q', PLAYER_ID, 25)],
      PLAYER_ID,
    );
    expect(cues).toHaveLength(1);
    expect(cues[0].kind).toBe('skill_q');
    expect(cues[0].gain).toBe(1.0);
  });

  it('emits wave_start on wave phase_change and ignores prep/end phase_change', () => {
    const waveCues = planAudioCues(
      [{ type: 'phase_change', tick: 120, phase: 'wave', wave: 3 }],
      PLAYER_ID,
    );
    expect(waveCues.map((c) => c.kind)).toEqual(['wave_start']);

    const nonWaveCues = planAudioCues(
      [
        { type: 'phase_change', tick: 120, phase: 'prep', wave: 4 },
        { type: 'phase_change', tick: 121, phase: 'victory', wave: 20 },
        { type: 'phase_change', tick: 122, phase: 'defeat', wave: 12 },
      ],
      PLAYER_ID,
    );
    expect(nonWaveCues).toEqual([]);
  });

  it('emits victory and defeat on game_over', () => {
    const victoryCues = planAudioCues(
      [{ type: 'game_over', tick: 5000, result: 'victory', wave: 20 }],
      PLAYER_ID,
    );
    expect(victoryCues.map((c) => c.kind)).toEqual(['victory']);

    const defeatCues = planAudioCues(
      [{ type: 'game_over', tick: 2500, result: 'defeat', wave: 9 }],
      PLAYER_ID,
    );
    expect(defeatCues.map((c) => c.kind)).toEqual(['defeat']);
  });

  it('emits level_up only for the player hero and emits tower_destroyed cleanly', () => {
    const cues = planAudioCues(
      [
        { type: 'level_up', tick: 80, heroId: COMPANION_ID, newLevel: 3 },
        { type: 'level_up', tick: 80, heroId: PLAYER_ID, newLevel: 4 },
        {
          type: 'tower_destroyed',
          tick: 80,
          towerId: 900,
          lane: 'mid',
          tier: 'outer',
          pos: { x: 600, y: 400 },
        },
        {
          type: 'kill',
          tick: 80,
          killerId: 999,
          victimId: 900,
          victimKind: 'tower',
          isLastHitByPlayer: false,
          goldAwarded: 0,
          xpAwarded: 0,
          pos: { x: 600, y: 400 },
        },
      ],
      PLAYER_ID,
    );

    expect(cues.map((c) => c.kind)).toEqual(['tower_destroyed', 'level_up']);
  });

  it('bounds and prioritizes heavy spam of 50+ damage events', () => {
    const spam: SimEvent[] = [];
    for (let i = 0; i < 45; i++) {
      spam.push(
        makeDamageEvent({
          tick: 300,
          sourceId: 1000 + i,
          targetId: 2000 + i,
          amount: 15 + i,
        }),
      );
    }
    for (let i = 0; i < 5; i++) {
      spam.push(
        makeDamageEvent({
          tick: 300,
          sourceId: PLAYER_ID,
          targetId: 2500 + i,
          amount: 80 + i * 10,
        }),
      );
    }

    const cues = planAudioCues(spam, PLAYER_ID);
    expect(cues.length).toBeGreaterThanOrEqual(1);
    expect(cues.length).toBeLessThanOrEqual(5);
    expect(cues.map((c) => c.kind)).toEqual(['player_hit', 'unit_hit']);
    expect(cues[0].gain).toBeGreaterThan(cues[1].gain);
  });

  it('caps simultaneous distinct cue kinds per frame while preserving top priorities', () => {
    const busyFrame: SimEvent[] = [
      makeDamageEvent(),
      makeDamageEvent({ sourceId: PLAYER_ID }),
      {
        type: 'kill',
        tick: 400,
        killerId: COMPANION_ID,
        victimId: 510,
        victimKind: 'minion',
        isLastHitByPlayer: false,
        goldAwarded: 0,
        xpAwarded: 10,
        pos: { x: 0, y: 0 },
      },
      makeSkillEvent('Q', PLAYER_ID, 400),
      makeSkillEvent('W', PLAYER_ID, 400),
      makeSkillEvent('E', PLAYER_ID, 400),
      makeSkillEvent('R', PLAYER_ID, 400),
      { type: 'level_up', tick: 400, heroId: PLAYER_ID, newLevel: 6 },
      { type: 'phase_change', tick: 400, phase: 'wave', wave: 5 },
      {
        type: 'tower_destroyed',
        tick: 400,
        towerId: 88,
        lane: 'left',
        tier: 'wall',
        pos: { x: 100, y: 200 },
      },
      { type: 'game_over', tick: 400, result: 'victory', wave: 20 },
    ];

    const cues = planAudioCues(busyFrame, PLAYER_ID);
    expect(cues).toHaveLength(5);
    expect(cues.map((c) => c.kind)).toEqual([
      'victory',
      'tower_destroyed',
      'wave_start',
      'level_up',
      'skill_r',
    ]);
  });

  it('is pure and deterministic for identical inputs', () => {
    const events: SimEvent[] = [
      makeDamageEvent({ sourceId: PLAYER_ID, tick: 77, targetId: 444 }),
      makeSkillEvent('E', PLAYER_ID, 77),
    ];
    expect(planAudioCues(events, PLAYER_ID)).toEqual(
      planAudioCues(events, PLAYER_ID),
    );
  });
});

describe('SoundEngine', () => {
  it('gracefully handles mute toggle and Node environment (no window) without throwing', () => {
    expect(typeof window).toBe('undefined');

    const engine = new SoundEngine();
    expect(engine.isMuted()).toBe(false);

    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);

    engine.setMuted(false);
    expect(engine.isMuted()).toBe(false);

    expect(() => engine.unlock()).not.toThrow();
    expect(() =>
      engine.processEvents(
        [
          makeSkillEvent('R'),
          { type: 'phase_change', tick: 10, phase: 'wave', wave: 1 },
          { type: 'game_over', tick: 20, result: 'victory', wave: 20 },
        ],
        PLAYER_ID,
      ),
    ).not.toThrow();
    expect(() => engine.dispose()).not.toThrow();
    expect(() => engine.dispose()).not.toThrow();
  });

  it('wires master compressor + 0.25 master gain and synthesizes all core cue kinds cleanly', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });

    engine.unlock();
    expect(fakeCtx.resumeCalls).toBe(1);
    expect(fakeCtx.state).toBe('running');
    expect(fakeCtx.compressors).toHaveLength(1);
    // masterInput (gain 1) -> compressor -> masterGain (gain 0.25) -> destination
    expect(fakeCtx.gains[0].gain.value).toBe(1);
    expect(fakeCtx.gains[1].gain.value).toBe(0.25);

    const allCueEvents: SimEvent[] = [
      makeDamageEvent({ sourceId: PLAYER_ID }),
      makeDamageEvent({ sourceId: 500, targetId: 600 }),
      makeSkillEvent('Q'),
      makeSkillEvent('W'),
      makeSkillEvent('E'),
      makeSkillEvent('R'),
      {
        type: 'kill',
        tick: 1,
        killerId: PLAYER_ID,
        victimId: 700,
        victimKind: 'minion',
        isLastHitByPlayer: true,
        goldAwarded: 20,
        xpAwarded: 20,
        pos: { x: 0, y: 0 },
      },
      {
        type: 'kill',
        tick: 2,
        killerId: COMPANION_ID,
        victimId: 701,
        victimKind: 'minion',
        isLastHitByPlayer: false,
        goldAwarded: 0,
        xpAwarded: 15,
        pos: { x: 0, y: 0 },
      },
      { type: 'level_up', tick: 3, heroId: PLAYER_ID, newLevel: 2 },
      {
        type: 'tower_destroyed',
        tick: 4,
        towerId: 800,
        lane: 'mid',
        tier: 'outer',
        pos: { x: 0, y: 0 },
      },
      { type: 'phase_change', tick: 5, phase: 'wave', wave: 1 },
      { type: 'game_over', tick: 6, result: 'victory', wave: 20 },
      { type: 'game_over', tick: 7, result: 'defeat', wave: 10 },
    ];

    for (let i = 0; i < allCueEvents.length; i++) {
      fakeCtx.currentTime = i * 2.0; // advance well past all cooldowns and durations
      const oscBefore = fakeCtx.oscillators.length;
      const noiseBefore = fakeCtx.bufferSources.length;

      engine.processEvents([allCueEvents[i]], PLAYER_ID);

      const createdCount =
        (fakeCtx.oscillators.length - oscBefore) +
        (fakeCtx.bufferSources.length - noiseBefore);
      expect(createdCount).toBeGreaterThan(0);
    }

    engine.dispose();
    expect(fakeCtx.closeCalls).toBe(1);
    expect(fakeCtx.state).toBe('closed');
  });

  it('does not queue bursts when AudioContext is suspended or muted', () => {
    const fakeCtx = new FakeAudioContext();
    fakeCtx.autoRunOnResume = false; // remains suspended
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });

    engine.unlock();
    expect(fakeCtx.state).toBe('suspended');
    engine.processEvents([makeSkillEvent('R')], PLAYER_ID);
    expect(fakeCtx.oscillators).toHaveLength(0);

    // Transition to running, then mute: muted engine ramps cleanly to 0 and skips synthesis.
    fakeCtx.state = 'running';
    fakeCtx.currentTime = 1.0;
    engine.setMuted(true);
    expect(fakeCtx.gains[1].gain.getValueAt(1.02)).toBe(0);
    engine.processEvents([makeSkillEvent('R')], PLAYER_ID);
    expect(fakeCtx.oscillators).toHaveLength(0);

    // Unmute restores master volume to 0.25 over the anti-click ramp and allows synthesis.
    fakeCtx.currentTime = 1.05;
    engine.setMuted(false);
    expect(fakeCtx.gains[1].gain.getValueAt(1.07)).toBe(0.25);
    engine.processEvents([makeSkillEvent('Q')], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBeGreaterThan(0);

    engine.dispose();
  });

  it('enforces per-cue cooldowns and voice polyphony caps across rapid 60Hz frames', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // First frame at t=0 triggers immediately (no false lockout at currentTime === 0).
    fakeCtx.currentTime = 0;
    engine.processEvents([makeDamageEvent()], PLAYER_ID);
    const afterFirst = fakeCtx.oscillators.length;
    expect(afterFirst).toBeGreaterThan(0);

    // Next 5 frames within unit_hit cooldown (0.11s) should be throttled.
    for (let f = 1; f <= 5; f++) {
      fakeCtx.currentTime = f * (1 / 60);
      engine.processEvents([makeDamageEvent({ tick: f })], PLAYER_ID);
    }
    expect(fakeCtx.oscillators.length).toBe(afterFirst);

    // Once cooldown elapses, another hit is allowed.
    fakeCtx.currentTime = 0.12;
    engine.processEvents([makeDamageEvent({ tick: 20 })], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBeGreaterThan(afterFirst);

    // After dispose, further calls are safe no-ops.
    const countBeforeDispose = fakeCtx.oscillators.length;
    engine.dispose();
    fakeCtx.currentTime = 5.0;
    engine.processEvents([makeSkillEvent('R')], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(countBeforeDispose);
  });

  it('caps polyphony under 300-unit sustained combat and honors mute-before-unlock', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });

    // Mute before unlock must initialize masterGain at 0 when unlock runs.
    engine.setMuted(true);
    engine.unlock();
    expect(fakeCtx.gains[1].gain.value).toBe(0);
    engine.setMuted(false);
    expect(fakeCtx.gains[1].gain.getValueAt(0.02)).toBe(0.25);

    // Simulate 10 consecutive 60Hz frames of 300-unit combat spam.
    const megaWave: SimEvent[] = [];
    for (let i = 0; i < 300; i++) {
      megaWave.push(
        makeDamageEvent({
          tick: i,
          sourceId: i % 30 === 0 ? PLAYER_ID : 1000 + i,
          targetId: 2000 + i,
          amount: 25 + (i % 60),
        }),
      );
    }

    for (let frame = 0; frame < 10; frame++) {
      fakeCtx.currentTime = frame * (1 / 60);
      engine.processEvents(megaWave, PLAYER_ID);
    }

    // Over 10 frames (~0.16s) with 3000 raw damage events, node creation stays strictly small.
    expect(fakeCtx.oscillators.length).toBeLessThan(15);
    expect(fakeCtx.bufferSources.length).toBeLessThan(10);

    // Degraded environments (throwing constructor, NaN damage, blocked-only hit) never throw.
    const brokenEngine = new SoundEngine({
      createAudioContext: () => {
        throw new Error('Audio hardware unavailable');
      },
    });
    expect(() => brokenEngine.unlock()).not.toThrow();
    expect(() =>
      brokenEngine.processEvents(
        [
          makeDamageEvent({ amount: Number.NaN, blocked: Number.POSITIVE_INFINITY }),
          makeDamageEvent({ amount: 0, blocked: 40, sourceId: PLAYER_ID }),
        ],
        PLAYER_ID,
      ),
    ).not.toThrow();
    expect(() => brokenEngine.dispose()).not.toThrow();

    // Verify voice cleanup callbacks disconnect safely.
    for (const osc of fakeCtx.oscillators) {
      expect(() => osc.onended?.()).not.toThrow();
      expect(osc.disconnected).toBe(true);
    }

    engine.dispose();
  });

  it('enforces soft cap (10), hard cap (14), and critical game_over breakthrough', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // Saturate soft voice cap (10 active overlapping long cues, min end = 0.85).
    const fillerFrames: Array<{ t: number; events: SimEvent[] }> = [
      {
        t: 0.0,
        events: [
          { type: 'phase_change', tick: 1, phase: 'wave', wave: 1 },
          { type: 'tower_destroyed', tick: 1, towerId: 1, lane: 'left', tier: 'outer', pos: { x: 0, y: 0 } },
          { type: 'level_up', tick: 1, heroId: PLAYER_ID, newLevel: 2 },
          makeSkillEvent('R', PLAYER_ID, 1),
        ],
      },
      {
        t: 0.2,
        events: [makeSkillEvent('R', PLAYER_ID, 12)],
      },
      {
        t: 0.36,
        events: [
          { type: 'tower_destroyed', tick: 21, towerId: 2, lane: 'mid', tier: 'outer', pos: { x: 0, y: 0 } },
          makeSkillEvent('R', PLAYER_ID, 21),
        ],
      },
      {
        t: 0.55,
        events: [
          { type: 'phase_change', tick: 33, phase: 'wave', wave: 2 },
          { type: 'level_up', tick: 33, heroId: PLAYER_ID, newLevel: 3 },
          makeSkillEvent('R', PLAYER_ID, 33),
        ],
      },
    ];

    for (const frame of fillerFrames) {
      fakeCtx.currentTime = frame.t;
      engine.processEvents(frame.events, PLAYER_ID);
    }

    // At t = 0.60, 10 voices are active -> low-priority unit_hit must be skipped at soft cap.
    fakeCtx.currentTime = 0.6;
    const oscBeforeLow = fakeCtx.oscillators.length;
    engine.processEvents([makeDamageEvent({ tick: 40 })], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeLow);

    // High-priority tower_destroyed (90) and skill_r (75) break through soft cap (10 -> 12 active).
    fakeCtx.currentTime = 0.71;
    engine.processEvents(
      [
        { type: 'tower_destroyed', tick: 42, towerId: 3, lane: 'right', tier: 'outer', pos: { x: 0, y: 0 } },
        makeSkillEvent('R', PLAYER_ID, 42),
      ],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscBeforeLow);

    // Push active voices up to HARD_VOICE_CAP = 14 (all 14 still active at t = 1.04, min end = 1.05).
    fakeCtx.currentTime = 0.8;
    engine.processEvents([{ type: 'game_over', tick: 48, result: 'defeat', wave: 10 }], PLAYER_ID);
    fakeCtx.currentTime = 0.87;
    engine.processEvents([makeSkillEvent('R', PLAYER_ID, 52)], PLAYER_ID);
    fakeCtx.currentTime = 0.97;
    engine.processEvents([{ type: 'level_up', tick: 58, heroId: PLAYER_ID, newLevel: 4 }], PLAYER_ID);
    fakeCtx.currentTime = 1.03;
    engine.processEvents(
      [{ type: 'tower_destroyed', tick: 62, towerId: 4, lane: 'mid', tier: 'wall', pos: { x: 0, y: 0 } }],
      PLAYER_ID,
    );

    // At t = 1.04, all 14 slots are occupied -> even skill_r (prio 75, off cooldown) is blocked.
    fakeCtx.currentTime = 1.04;
    const oscAtHardCap = fakeCtx.oscillators.length;
    engine.processEvents([makeSkillEvent('R', PLAYER_ID, 63)], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(oscAtHardCap);

    // Critical victory chord (prio 100) still breaks through so match-end audio is never dropped.
    engine.processEvents(
      [{ type: 'game_over', tick: 64, result: 'victory', wave: 20 }],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscAtHardCap);

    engine.dispose();
  });

  it('suppresses beacon kill pop alongside defeat and ignores malformed runtime skill slots', () => {
    const defeatCues = planAudioCues(
      [
        {
          type: 'kill',
          tick: 900,
          killerId: 999,
          victimId: 1,
          victimKind: 'beacon',
          isLastHitByPlayer: false,
          goldAwarded: 0,
          xpAwarded: 0,
          pos: { x: 640, y: 650 },
        },
        { type: 'phase_change', tick: 900, phase: 'defeat', wave: 8 },
        { type: 'game_over', tick: 900, result: 'defeat', wave: 8 },
      ],
      PLAYER_ID,
    );
    expect(defeatCues.map((c) => c.kind)).toEqual(['defeat']);

    const badSlotEvent: SimEvent = {
      type: 'skill_cast',
      tick: 12,
      heroId: PLAYER_ID,
      slot: 'INVALID' as unknown as SkillSlot,
      pos: { x: 0, y: 0 },
    };
    expect(planAudioCues([badSlotEvent], PLAYER_ID)).toEqual([]);
  });

  it('handles repeated mute sync calls, rapid mid-ramp toggles, and suspend-unmute-resume cleanly', () => {
    for (const withCancelAndHold of [false, true]) {
      const fakeCtx = new FakeAudioContext();
      fakeCtx.withCancelAndHold = withCancelAndHold;
      const engine = new SoundEngine({
        createAudioContext: () => fakeCtx as unknown as AudioContext,
      });
      engine.unlock();

      // 1) Repeated setMuted(true) calls every 16ms frame must not restart/prevent fade-out.
      for (let f = 0; f < 8; f++) {
        fakeCtx.currentTime = 1.0 + f * 0.016;
        engine.setMuted(true);
      }
      expect(fakeCtx.gains[1].gain.getValueAt(1.03)).toBe(0);

      // 2) Unmute back to 0.25, then rapid mute -> 5ms -> unmute preserves continuous mid-ramp gain.
      fakeCtx.currentTime = 2.0;
      engine.setMuted(false);
      expect(fakeCtx.gains[1].gain.getValueAt(2.02)).toBe(0.25);

      fakeCtx.currentTime = 3.0;
      engine.setMuted(true);
      fakeCtx.currentTime = 3.005;
      const midRampGain = fakeCtx.gains[1].gain.getValueAt(3.005); // 0.1875
      expect(Math.abs(midRampGain - 0.1875)).toBeLessThan(1e-6);
      engine.setMuted(false);
      const gainRightAfterToggle = fakeCtx.gains[1].gain.getValueAt(3.005);
      expect(Math.abs(gainRightAfterToggle - midRampGain)).toBeLessThan(1e-6);
      expect(fakeCtx.gains[1].gain.getValueAt(3.025)).toBe(0.25);

      // 3) Mute while running -> suspend mid-ramp -> unmute while suspended -> resume:
      // stale fade-to-0 must be cancelled so gain remains 0.25 after resume.
      fakeCtx.currentTime = 4.0;
      engine.setMuted(true);
      fakeCtx.currentTime = 4.005;
      fakeCtx.state = 'suspended';
      engine.setMuted(false);
      fakeCtx.state = 'running';
      expect(fakeCtx.gains[1].gain.getValueAt(4.05)).toBe(0.25);

      engine.dispose();
    }
  });

  it('does not starve eligible cues when top 5 higher-priority cues are on cooldown', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    const fiveHighCues: SimEvent[] = [
      makeSkillEvent('R', PLAYER_ID, 1),
      {
        type: 'kill',
        tick: 1,
        killerId: PLAYER_ID,
        victimId: 700,
        victimKind: 'minion',
        isLastHitByPlayer: true,
        goldAwarded: 20,
        xpAwarded: 20,
        pos: { x: 0, y: 0 },
      },
      makeSkillEvent('Q', PLAYER_ID, 1),
      makeSkillEvent('W', PLAYER_ID, 1),
      makeSkillEvent('E', PLAYER_ID, 1),
    ];

    fakeCtx.currentTime = 0.0;
    engine.processEvents(fiveHighCues, PLAYER_ID);
    const oscAfterFrame1 = fakeCtx.oscillators.length;
    expect(oscAfterFrame1).toBeGreaterThan(0);

    // 16ms later: same 5 high-priority cues are all on cooldown, but player_hit is fresh.
    fakeCtx.currentTime = 0.016;
    engine.processEvents(
      [...fiveHighCues, makeDamageEvent({ tick: 2, sourceId: PLAYER_ID })],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscAfterFrame1);

    engine.dispose();
  });

  it('respects Nyquist frequency limits on low sampleRate hardware and decorrelates noise bursts', () => {
    const lowRateCtx = new FakeAudioContext(8000);
    const engine = new SoundEngine({
      createAudioContext: () => lowRateCtx as unknown as AudioContext,
    });
    engine.unlock();

    const events: SimEvent[] = [
      makeSkillEvent('Q'),
      makeSkillEvent('E'),
      makeSkillEvent('R'),
      makeDamageEvent({ sourceId: PLAYER_ID }),
      {
        type: 'kill',
        tick: 10,
        killerId: PLAYER_ID,
        victimId: 500,
        victimKind: 'minion',
        isLastHitByPlayer: true,
        goldAwarded: 25,
        xpAwarded: 30,
        pos: { x: 0, y: 0 },
      },
      {
        type: 'tower_destroyed',
        tick: 11,
        towerId: 80,
        lane: 'mid',
        tier: 'outer',
        pos: { x: 0, y: 0 },
      },
    ];

    for (let i = 0; i < events.length; i++) {
      lowRateCtx.currentTime = i * 1.5;
      const oscBefore = lowRateCtx.oscillators.length;
      engine.processEvents([events[i]], PLAYER_ID);
      expect(lowRateCtx.oscillators.length).toBeGreaterThan(oscBefore);
    }

    // All scheduled buffer sources must have started cleanly with distinct offsets (no comb-filtering).
    expect(lowRateCtx.bufferSources.length).toBeGreaterThanOrEqual(4);
    for (const src of lowRateCtx.bufferSources) {
      expect(src.startedAt).not.toBe(null);
      expect(src.stoppedAt).not.toBe(null);
    }
    const offsets = new Set(lowRateCtx.bufferSources.map((s) => s.startOffset));
    expect(offsets.size).toBe(lowRateCtx.bufferSources.length);

    engine.dispose();
  });

  it('recovers from interrupted state, throwing compressor, NaN options/time, rejected promises, and webkitAudioContext', () => {
    // 1) iOS 'interrupted' state resumed by unlock(); NaN masterVolume falls back to 0.25;
    //    throwing compressor falls back to direct masterInput -> masterGain.
    const resilientCtx = new FakeAudioContext();
    resilientCtx.throwOnCompressor = true;
    const engine = new SoundEngine({
      masterVolume: Number.NaN,
      createAudioContext: () => resilientCtx as unknown as AudioContext,
    });
    engine.unlock();
    expect(resilientCtx.compressors).toHaveLength(0);
    expect(resilientCtx.gains[1].gain.value).toBe(0.25);

    resilientCtx.state = 'interrupted';
    const resumesBefore = resilientCtx.resumeCalls;
    engine.unlock();
    expect(resilientCtx.resumeCalls).toBe(resumesBefore + 1);
    expect(resilientCtx.state).toBe('running');

    // NaN or negative currentTime must be safely ignored (no cooldown bypass).
    resilientCtx.currentTime = Number.NaN;
    engine.processEvents([makeSkillEvent('Q')], PLAYER_ID);
    resilientCtx.currentTime = -1;
    engine.processEvents([makeSkillEvent('Q')], PLAYER_ID);
    expect(resilientCtx.oscillators).toHaveLength(0);

    // Valid currentTime plays cleanly even without compressor.
    resilientCtx.currentTime = 0.5;
    engine.processEvents([makeSkillEvent('Q')], PLAYER_ID);
    expect(resilientCtx.oscillators.length).toBeGreaterThan(0);

    // Rejected resume/close promises never cause unhandled rejections.
    resilientCtx.rejectResume = true;
    resilientCtx.rejectClose = true;
    resilientCtx.state = 'suspended';
    expect(() => engine.unlock()).not.toThrow();
    expect(() => engine.dispose()).not.toThrow();

    // 2) window.webkitAudioContext fallback when standard AudioContext is absent.
    const webkitCtx = new FakeAudioContext();
    const globalRef = globalThis as unknown as { window?: unknown };
    const hadWindow = 'window' in globalRef;
    const prevWindow = globalRef.window;
    try {
      globalRef.window = {
        webkitAudioContext: function WebkitAudioCtx() {
          return webkitCtx;
        },
      };
      const webkitEngine = new SoundEngine();
      webkitEngine.unlock();
      expect(webkitCtx.state).toBe('running');
      webkitEngine.processEvents([makeSkillEvent('W')], PLAYER_ID);
      expect(webkitCtx.oscillators.length).toBeGreaterThan(0);
      webkitEngine.dispose();
    } finally {
      if (hadWindow) {
        globalRef.window = prevWindow;
      } else {
        delete globalRef.window;
      }
    }
  });

  it('plans and synthesizes distinct audio cues for tower_rebuild_started and tower_rebuilt events', () => {
    const startEvent: SimEvent = {
      type: 'tower_rebuild_started',
      tick: 600,
      towerId: 2,
      lane: 'left',
      tier: 'outer',
      wavesLeft: 2,
      cost: 180,
      pos: { x: 200, y: 660 },
    };
    const rebuiltEvent: SimEvent = {
      type: 'tower_rebuilt',
      tick: 1800,
      towerId: 2,
      lane: 'left',
      tier: 'outer',
      pos: { x: 200, y: 660 },
    };
    expect(planAudioCues([startEvent], PLAYER_ID).map((c) => c.kind)).toEqual([
      'tower_rebuild_started',
    ]);
    expect(planAudioCues([rebuiltEvent], PLAYER_ID).map((c) => c.kind)).toEqual(['tower_rebuilt']);

    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    fakeCtx.currentTime = 1.0;
    engine.processEvents([startEvent], PLAYER_ID);
    const oscAfterStart = fakeCtx.oscillators.length;
    expect(oscAfterStart).toBeGreaterThanOrEqual(4);

    fakeCtx.currentTime = 2.0;
    engine.processEvents([rebuiltEvent], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscAfterStart + 4);
    engine.dispose();
  });

  it('triggers rate-limited lane_leak bronze watch-bell cue while honoring cooldown and mute', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    fakeCtx.currentTime = 1.0;
    expect(engine.triggerAlertCue('lane_leak', 60)).toBe(true);
    const oscAfterFirst = fakeCtx.oscillators.length;
    expect(oscAfterFirst).toBeGreaterThanOrEqual(4);

    // Within 5.5s cooldown -> must be suppressed (no alarm spam)
    fakeCtx.currentTime = 3.2;
    expect(engine.triggerAlertCue('lane_leak', 192)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterFirst);

    // After 5.5s cooldown -> plays again
    fakeCtx.currentTime = 7.0;
    expect(engine.triggerAlertCue('lane_leak', 420)).toBe(true);
    const oscAfterSecond = fakeCtx.oscillators.length;
    expect(oscAfterSecond).toBeGreaterThan(oscAfterFirst);

    // Muted -> suppressed
    engine.setMuted(true);
    fakeCtx.currentTime = 15.0;
    expect(engine.triggerAlertCue('lane_leak', 900)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterSecond);

    engine.dispose();
    expect(engine.triggerAlertCue('lane_leak', 960)).toBe(false);
  });

  it('plans and synthesizes a celebratory chord on beast_slain', () => {
    const slainEvent: SimEvent = {
      type: 'beast_slain',
      tick: 3600,
      buffDurationTicks: 3600,
      pos: { x: 398, y: 830 },
    };
    const cues = planAudioCues([slainEvent], PLAYER_ID);
    expect(cues.map((c) => c.kind)).toEqual(['beast_slain']);
    expect(cues[0].priority).toBeGreaterThanOrEqual(90);

    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    fakeCtx.currentTime = 2.0;
    engine.processEvents([slainEvent], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBeGreaterThanOrEqual(8);
    engine.dispose();
  });

  it('synthesizes Lanternkeeper 3-beat sanctuary cues (cast, deflect, clutch_save, bloom) with cooldown and mute guards', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // Beat 1: sanctuary_cast (C5 + G5 + D6 + chime)
    fakeCtx.currentTime = 1.0;
    expect(engine.triggerAlertCue('sanctuary_cast', 60)).toBe(true);
    const oscAfterCast = fakeCtx.oscillators.length;
    expect(oscAfterCast).toBeGreaterThanOrEqual(5);
    // Within 0.25s cooldown -> suppressed
    fakeCtx.currentTime = 1.1;
    expect(engine.triggerAlertCue('sanctuary_cast', 66)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterCast);

    // Beat 2a: sanctuary_deflect (880 -> 1319Hz ping, 0.18s cooldown)
    fakeCtx.currentTime = 1.3;
    expect(engine.triggerAlertCue('sanctuary_deflect', 78)).toBe(true);
    const oscAfterDeflect = fakeCtx.oscillators.length;
    expect(oscAfterDeflect).toBeGreaterThan(oscAfterCast);
    fakeCtx.currentTime = 1.4;
    expect(engine.triggerAlertCue('sanctuary_deflect', 84)).toBe(false);
    fakeCtx.currentTime = 1.52;
    expect(engine.triggerAlertCue('sanctuary_deflect', 91)).toBe(true);
    const oscAfterDeflect2 = fakeCtx.oscillators.length;
    expect(oscAfterDeflect2).toBeGreaterThan(oscAfterDeflect);

    // Beat 2b: sanctuary_clutch_save (ascending C6 -> E6 -> G6 triad arpeggio)
    fakeCtx.currentTime = 1.7;
    expect(engine.triggerAlertCue('sanctuary_clutch_save', 102)).toBe(true);
    const oscAfterSave = fakeCtx.oscillators.length;
    expect(oscAfterSave).toBeGreaterThanOrEqual(oscAfterDeflect2 + 6);

    // Beat 3: sanctuary_bloom (resolving Fmaj9 chord)
    fakeCtx.currentTime = 3.0;
    expect(engine.triggerAlertCue('sanctuary_bloom', 180)).toBe(true);
    const oscAfterBloom = fakeCtx.oscillators.length;
    expect(oscAfterBloom).toBeGreaterThanOrEqual(oscAfterSave + 5);

    // Muted suppresses all sanctuary cues
    engine.setMuted(true);
    fakeCtx.currentTime = 5.0;
    expect(engine.triggerAlertCue('sanctuary_cast', 300)).toBe(false);
    expect(engine.triggerAlertCue('sanctuary_clutch_save', 300)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterBloom);

    engine.dispose();
    expect(engine.triggerAlertCue('sanctuary_bloom', 360)).toBe(false);
  });

  it('syncSanctuaryZoneAudio deduplicates per-zone IDs, suppresses generic R cast overlap, and prunes expired zones', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, sourceId: number, label: string, remainingTicks = 20): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId,
      pos: { x: 600, y: 760 },
      radius: 50,
      remainingTicks,
      totalTicks: 24,
      color: 0xfff3b0,
      isDangerToPlayer: false,
      label,
    });

    // Beat 1: 3 ally halos from Lanternkeeper (sourceId=101) fire sanctuary_cast ONCE and return caster ID
    fakeCtx.currentTime = 1.0;
    const castZones = [
      makeZone(901, PLAYER_ID, '长明庇护'),
      makeZone(902, PLAYER_ID, '长明庇护'),
      makeZone(903, PLAYER_ID, '长明庇护'),
    ];
    expect(syncSanctuaryZoneAudio(castZones, 60, seen, engine)).toBe(PLAYER_ID);
    expect(seen.size).toBe(3);
    const oscAfterCast = fakeCtx.oscillators.length;

    // Next frame with same active zone IDs -> no duplicate trigger
    fakeCtx.currentTime = 1.5;
    expect(syncSanctuaryZoneAudio(castZones, 90, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterCast);

    // Beat 2: deflect + clutch save arrive while Beat 1 zones have expired -> old IDs pruned
    fakeCtx.currentTime = 2.0;
    const beat2Zones = [
      makeZone(904, COMPANION_ID, '长明抵挡', 12),
      makeZone(905, COMPANION_ID, '绝境救下', 24),
    ];
    expect(syncSanctuaryZoneAudio(beat2Zones, 120, seen, engine)).toBeNull();
    expect(seen.has(901)).toBe(false);
    expect(seen.has(904)).toBe(true);
    expect(seen.has(905)).toBe(true);
    const oscAfterBeat2 = fakeCtx.oscillators.length;
    expect(oscAfterBeat2).toBeGreaterThan(oscAfterCast + 6);

    // Beat 3: bloom arrives -> plays once, then clears when zones empty
    fakeCtx.currentTime = 3.2;
    const beat3Zones = [
      makeZone(906, PLAYER_ID, '长明绽放', 26),
      makeZone(907, PLAYER_ID, '长明绽放', 26),
    ];
    expect(syncSanctuaryZoneAudio(beat3Zones, 192, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscAfterBeat2 + 4);
    expect(seen.size).toBe(2);

    fakeCtx.currentTime = 4.0;
    expect(syncSanctuaryZoneAudio([], 240, seen, engine)).toBeNull();
    expect(seen.size).toBe(0);

    // [Audit6 R6-BUG-4] Partial or null engine stubs without triggerAlertCue never throw and still track/prune seenZoneIds
    expect(syncSanctuaryZoneAudio(castZones, 260, seen, {})).toBeNull();
    expect(seen.size).toBe(3);
    expect(syncSanctuaryZoneAudio([], 280, seen, null)).toBeNull();
    expect(seen.size).toBe(0);

    engine.dispose();
  });

  it('synthesizes and dispatches Ironwall 5-zone heavy-tank audio cues (Q refund, rock wave, R 3-beat) with cooldown & dedup', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, label: string, remainingTicks = 20): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId: PLAYER_ID,
      pos: { x: 600, y: 740 },
      radius: 300,
      remainingTicks,
      totalTicks: 228,
      color: 0xd9a05b,
      isDangerToPlayer: false,
      label,
    });

    // Q refund + passive rock wave
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    expect(
      syncHeroZoneAudio(
        [makeZone(951, '裂垣返冷', 18), makeZone(952, '磐岩承压', 20)],
        60,
        seen,
        engine,
      ),
    ).toBeNull();
    const oscAfterQPass = fakeCtx.oscillators.length;
    expect(oscAfterQPass).toBeGreaterThanOrEqual(osc0 + 4);
    expect(seen.size).toBe(2);

    // Beat 1: R cast ('千钧封岳') returns caster ID so generic D-major skill_r is suppressed
    fakeCtx.currentTime = 2.0;
    const rCastZone = makeZone(953, '千钧封岳', 228);
    expect(syncHeroZoneAudio([rCastZone], 120, seen, engine)).toBe(PLAYER_ID);
    const oscAfterRCast = fakeCtx.oscillators.length;
    expect(oscAfterRCast).toBeGreaterThanOrEqual(oscAfterQPass + 4);

    // Same active R zone on next frame must NOT replay
    fakeCtx.currentTime = 2.5;
    expect(syncHeroZoneAudio([rCastZone], 150, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterRCast);

    // Beat 2: tremor pulse ('千钧震波')
    fakeCtx.currentTime = 3.0;
    expect(syncHeroZoneAudio([rCastZone, makeZone(954, '千钧震波', 12)], 180, seen, engine)).toBeNull();
    const oscAfterTremor = fakeCtx.oscillators.length;
    expect(oscAfterTremor).toBeGreaterThan(oscAfterRCast);

    // Beat 3: Lv12 detonation ('千钧引爆')
    fakeCtx.currentTime = 4.0;
    expect(syncHeroZoneAudio([makeZone(955, '千钧引爆', 22)], 240, seen, engine)).toBeNull();
    const oscAfterDetonate = fakeCtx.oscillators.length;
    expect(oscAfterDetonate).toBeGreaterThanOrEqual(oscAfterTremor + 4);

    // Expired zones pruned cleanly
    expect(syncHeroZoneAudio([], 300, seen, engine)).toBeNull();
    expect(seen.size).toBe(0);

    // Muted suppresses all Ironwall cues
    engine.setMuted(true);
    fakeCtx.currentTime = 6.0;
    expect(engine.triggerAlertCue('ironwall_r_cast', 360)).toBe(false);
    expect(engine.triggerAlertCue('ironwall_r_detonate', 360)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterDetonate);

    // [Audit7 R7-BUG-11] Simultaneous Lanternkeeper R + Ironwall R in one frame populates suppressedUltHeroIds for BOTH casters
    engine.setMuted(false);
    fakeCtx.currentTime = 8.0;
    const bothSuppressed = new Set<number>();
    const lkZone: ZoneEffectState = {
      ...makeZone(961, '长明庇护', 150),
      sourceId: 101,
    };
    const iwZone: ZoneEffectState = {
      ...makeZone(962, '千钧封岳', 228),
      sourceId: 202,
    };
    const firstId = syncHeroZoneAudio([lkZone, iwZone], 480, seen, engine, bothSuppressed);
    expect(firstId).toBe(101);
    expect(bothSuppressed.has(101)).toBe(true);
    expect(bothSuppressed.has(202)).toBe(true);

    engine.dispose();
  });

  it('synthesizes and dispatches Windplume restrained audio cues (4th-arrow pierce & R snipe) with cooldown, mute & dedup', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, label: string, remainingTicks = 14): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId: PLAYER_ID,
      pos: { x: 600, y: 740 },
      radius: 48,
      remainingTicks,
      totalTicks: remainingTicks,
      color: 0x6ee7b7,
      isDangerToPlayer: false,
      label,
    });

    // 4th-arrow pierce shot ('贯风穿刺') plays crisp emerald wind twang without suppressing R
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const suppressed = new Set<number>();
    expect(syncHeroZoneAudio([makeZone(971, '贯风穿刺', 14)], 60, seen, engine, suppressed)).toBeNull();
    expect(suppressed.size).toBe(0);
    const oscAfterPierce = fakeCtx.oscillators.length;
    expect(oscAfterPierce).toBeGreaterThanOrEqual(osc0 + 2);
    expect(seen.has(971)).toBe(true);

    // Same active zone on next tick does NOT replay
    fakeCtx.currentTime = 1.5;
    expect(syncHeroZoneAudio([makeZone(971, '贯风穿刺', 10)], 90, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterPierce);

    // R sniper bonus ('长风远狙') plays crystalline chime
    fakeCtx.currentTime = 2.2;
    expect(syncHeroZoneAudio([makeZone(972, '长风远狙', 18)], 132, seen, engine)).toBeNull();
    const oscAfterSnipe = fakeCtx.oscillators.length;
    expect(oscAfterSnipe).toBeGreaterThanOrEqual(oscAfterPierce + 3);
    expect(seen.has(971)).toBe(false);
    expect(seen.has(972)).toBe(true);

    // Prunes when empty & respects mute
    expect(syncHeroZoneAudio([], 180, seen, engine)).toBeNull();
    expect(seen.size).toBe(0);
    engine.setMuted(true);
    fakeCtx.currentTime = 4.0;
    expect(engine.triggerAlertCue('windplume_pierce_shot', 240)).toBe(false);
    expect(engine.triggerAlertCue('windplume_r_snipe', 240)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterSnipe);

    engine.dispose();
  });

  it('synthesizes and dispatches Starspark astrolabe-ember cues (R telegraph with R suppression, minor telegraph, impact & chain) with dedup & mute', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, label: string, remainingTicks = 60): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId: PLAYER_ID,
      pos: { x: 600, y: 680 },
      radius: 195,
      remainingTicks,
      totalTicks: remainingTicks,
      color: 0xf5c443,
      isDangerToPlayer: false,
      label,
    });

    // Primary R telegraph ('陨星预警') returns caster ID & populates suppressedUltHeroIds
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const suppressed = new Set<number>();
    expect(syncHeroZoneAudio([makeZone(981, '陨星预警', 60)], 60, seen, engine, suppressed)).toBe(PLAYER_ID);
    expect(suppressed.has(PLAYER_ID)).toBe(true);
    const oscAfterTelegraph = fakeCtx.oscillators.length;
    expect(oscAfterTelegraph).toBeGreaterThanOrEqual(osc0 + 3);

    // Active telegraph next tick does NOT replay
    fakeCtx.currentTime = 1.4;
    expect(syncHeroZoneAudio([makeZone(981, '陨星预警', 36)], 84, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterTelegraph);

    // Impact crater ('陨星焦坑') + chain detonation ('余烬星链') + Lv12 minor telegraph ('小星陨预警')
    fakeCtx.currentTime = 2.0;
    const suppressed2 = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [makeZone(982, '陨星焦坑', 180), makeZone(983, '余烬星链', 16), makeZone(984, '小星陨预警', 30)],
        120,
        seen,
        engine,
        suppressed2,
      ),
    ).toBeNull();
    expect(suppressed2.size).toBe(0);
    const oscAfterCombo = fakeCtx.oscillators.length;
    expect(oscAfterCombo).toBeGreaterThanOrEqual(oscAfterTelegraph + 8);
    expect(seen.has(981)).toBe(false);
    expect(seen.size).toBe(3);

    // Prune & mute
    expect(syncHeroZoneAudio([], 240, seen, engine)).toBeNull();
    expect(seen.size).toBe(0);
    engine.setMuted(true);
    fakeCtx.currentTime = 5.0;
    expect(engine.triggerAlertCue('starspark_r_telegraph', 300)).toBe(false);
    expect(engine.triggerAlertCue('starspark_r_impact', 300)).toBe(false);
    expect(engine.triggerAlertCue('starspark_chain_detonate', 300)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterCombo);

    engine.dispose();
  });

  it('synthesizes and dispatches Tidebreaker battle cues (Q2 execute, W recoil, R cleave with R suppression & R shatter) with dedup & mute', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, label: string, remainingTicks = 16): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId: PLAYER_ID,
      pos: { x: 600, y: 700 },
      radius: 145,
      remainingTicks,
      totalTicks: remainingTicks,
      color: 0xe67e22,
      isDangerToPlayer: false,
      label,
    });

    // Q2 execute ('破浪斩杀') + W recoil ('饮潮反震')
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const suppressed0 = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [makeZone(991, '破浪斩杀', 14), makeZone(992, '饮潮反震', 18)],
        60,
        seen,
        engine,
        suppressed0,
      ),
    ).toBeNull();
    expect(suppressed0.size).toBe(0);
    const oscAfterQW = fakeCtx.oscillators.length;
    expect(oscAfterQW).toBeGreaterThanOrEqual(osc0 + 4);

    // R cleave (multiple simultaneous '沧海一断' markers deduped to 1 cue + suppresses generic skill_r) + '断潮破盾'
    fakeCtx.currentTime = 2.0;
    const suppressedR = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [
          makeZone(993, '沧海一断', 20),
          makeZone(994, '沧海一断', 20),
          makeZone(995, '断潮破盾', 16),
        ],
        120,
        seen,
        engine,
        suppressedR,
      ),
    ).toBe(PLAYER_ID);
    expect(suppressedR.has(PLAYER_ID)).toBe(true);
    const oscAfterR = fakeCtx.oscillators.length;
    expect(oscAfterR).toBeGreaterThanOrEqual(oscAfterQW + 5);
    expect(seen.has(991)).toBe(false);
    expect(seen.size).toBe(3);

    // Same active R zones on next frame do NOT replay
    fakeCtx.currentTime = 2.4;
    expect(
      syncHeroZoneAudio(
        [makeZone(993, '沧海一断', 10), makeZone(994, '沧海一断', 10), makeZone(995, '断潮破盾', 8)],
        144,
        seen,
        engine,
      ),
    ).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterR);

    // Prune & mute
    expect(syncHeroZoneAudio([], 240, seen, engine)).toBeNull();
    expect(seen.size).toBe(0);
    engine.setMuted(true);
    fakeCtx.currentTime = 5.0;
    expect(engine.triggerAlertCue('tidebreaker_q2_execute', 300)).toBe(false);
    expect(engine.triggerAlertCue('tidebreaker_w_burst', 300)).toBe(false);
    expect(engine.triggerAlertCue('tidebreaker_r_cleave', 300)).toBe(false);
    expect(engine.triggerAlertCue('tidebreaker_r_shatter', 300)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterR);

    engine.dispose();
  });

  it('synthesizes and dispatches Duskbell bronze-bell audio cues (Passive chime, Q wave, E silence & R sanctuary toll with R suppression)', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, label: string, remainingTicks = 20): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId: PLAYER_ID,
      pos: { x: 600, y: 700 },
      radius: 175,
      remainingTicks,
      totalTicks: remainingTicks,
      color: 0x2dd4bf,
      isDangerToPlayer: false,
      label,
    });

    // Passive ('余韵镇魂') + Q ('鸣铎震波') + E ('定音镇魂')
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const suppressed0 = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [
          makeZone(1001, '余韵镇魂', 20),
          makeZone(1002, '鸣铎震波', 20),
          makeZone(1003, '定音镇魂', 22),
        ],
        60,
        seen,
        engine,
        suppressed0,
      ),
    ).toBeNull();
    expect(suppressed0.size).toBe(0);
    const oscAfterBasic = fakeCtx.oscillators.length;
    expect(oscAfterBasic).toBeGreaterThanOrEqual(osc0 + 9);

    // R ('巨钟镇岳') tolls monumental bronze bell & suppresses generic skill_r
    fakeCtx.currentTime = 2.0;
    const suppressedR = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [makeZone(1004, '镇垣结界', 240), makeZone(1005, '巨钟镇岳', 22)],
        120,
        seen,
        engine,
        suppressedR,
      ),
    ).toBe(PLAYER_ID);
    expect(suppressedR.has(PLAYER_ID)).toBe(true);
    const oscAfterR = fakeCtx.oscillators.length;
    expect(oscAfterR).toBeGreaterThanOrEqual(oscAfterBasic + 4);

    // Same active R zone on next frame does NOT replay
    fakeCtx.currentTime = 2.4;
    expect(
      syncHeroZoneAudio(
        [makeZone(1004, '镇垣结界', 216), makeZone(1005, '巨钟镇岳', 10)],
        144,
        seen,
        engine,
      ),
    ).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterR);

    // Prune & mute enforcement
    expect(syncHeroZoneAudio([], 240, seen, engine)).toBeNull();
    expect(seen.size).toBe(0);
    engine.setMuted(true);
    fakeCtx.currentTime = 5.0;
    expect(engine.triggerAlertCue('duskbell_chime_burst', 300)).toBe(false);
    expect(engine.triggerAlertCue('duskbell_q_wave', 300)).toBe(false);
    expect(engine.triggerAlertCue('duskbell_e_silence', 300)).toBe(false);
    expect(engine.triggerAlertCue('duskbell_r_sanctuary', 300)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterR);

    engine.dispose();
  });

  it('synthesizes and dispatches Astral Altar ally & enemy capture audio cues cleanly', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    const makeZone = (id: number, label: string, isDangerToPlayer: boolean): ZoneEffectState => ({
      id,
      team: isDangerToPlayer ? 'enemy' : 'ally',
      sourceId: 1,
      pos: { x: 600, y: 820 },
      radius: 148,
      remainingTicks: 30,
      totalTicks: 36,
      color: isDangerToPlayer ? 0xff3b5c : 0x3de09a,
      isDangerToPlayer,
      label,
    });

    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    expect(syncHeroZoneAudio([makeZone(1101, '星坛共鸣', false)], 60, seen, engine)).toBeNull();
    const oscAfterAlly = fakeCtx.oscillators.length;
    expect(oscAfterAlly).toBeGreaterThanOrEqual(osc0 + 4);

    fakeCtx.currentTime = 2.0;
    expect(syncHeroZoneAudio([makeZone(1102, '夜潮蚀坛', true)], 120, seen, engine)).toBeNull();
    const oscAfterEnemy = fakeCtx.oscillators.length;
    expect(oscAfterEnemy).toBeGreaterThanOrEqual(oscAfterAlly + 2);

    engine.setMuted(true);
    fakeCtx.currentTime = 4.0;
    expect(engine.triggerAlertCue('altar_ally_captured', 240)).toBe(false);
    expect(engine.triggerAlertCue('altar_enemy_captured', 240)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterEnemy);

    engine.dispose();
  });

  it('persists volumePct & muted cleanly, scales masterGain smoothly, and silences synthesis at 0%', () => {
    const store = new Map<string, string>();
    const memStorage: AudioStorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };

    // Corrupted / missing storage falls back to defaults safely
    expect(loadAudioPrefs(memStorage)).toEqual({ volumePct: 100, muted: false });
    store.set(AUDIO_PREFS_STORAGE_KEY, '{bad json');
    expect(loadAudioPrefs(memStorage)).toEqual({ volumePct: 100, muted: false });
    expect(saveAudioPrefs({ volumePct: 180, muted: true }, memStorage)).toBe(true);
    expect(loadAudioPrefs(memStorage)).toEqual({ volumePct: 100, muted: true });

    // Persisted SoundEngine restores saved prefs and writes updates back to storage
    saveAudioPrefs({ volumePct: 60, muted: false }, memStorage);
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      masterVolume: 0.25,
      persist: true,
      storage: memStorage,
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    expect(engine.getVolumePct()).toBe(60);
    expect(engine.isMuted()).toBe(false);

    engine.unlock();
    const masterGain = fakeCtx.gains[1];
    expect(masterGain.gain.value).toBeCloseTo(0.15, 5);

    // Dragging volume to 0% silences both triggerAlertCue and processEvents without leaking voices
    engine.setVolumePct(0);
    expect(engine.getVolumePct()).toBe(0);
    expect(loadAudioPrefs(memStorage)).toEqual({ volumePct: 0, muted: false });
    fakeCtx.currentTime = 1.0;
    const oscBeforeZero = fakeCtx.oscillators.length;
    expect(engine.triggerAlertCue('lane_leak', 60)).toBe(false);
    engine.processEvents([makeSkillEvent('Q', PLAYER_ID)], PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeZero);

    // Restoring to 80% + toggling mute persists cleanly; disposed instances must not overwrite storage
    engine.setVolumePct(80);
    expect(engine.getVolumePct()).toBe(80);
    engine.setMuted(true);
    expect(loadAudioPrefs(memStorage)).toEqual({ volumePct: 80, muted: true });
    engine.dispose();
    engine.setVolumePct(25);
    engine.setMuted(false);
    expect(loadAudioPrefs(memStorage)).toEqual({ volumePct: 80, muted: true });

    // New SoundEngine instance picks up persisted 80% + muted=true
    const reloaded = new SoundEngine({
      persist: true,
      storage: memStorage,
      createAudioContext: () => new FakeAudioContext() as unknown as AudioContext,
    });
    expect(reloaded.getVolumePct()).toBe(80);
    expect(reloaded.isMuted()).toBe(true);
    reloaded.dispose();
  });

  it('synthesizes distinct brass chimes for confirmed tower repair & upgrade gold_change events only', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // Non-tower / positive gold_change events must NOT emit tower chimes
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    engine.processEvents(
      [
        { type: 'gold_change', tick: 60, delta: 25, total: 525, reason: 'last_hit' },
        { type: 'gold_change', tick: 60, delta: -300, total: 225, reason: 'buy_item' },
        { type: 'gold_change', tick: 60, delta: 60, total: 285, reason: 'repair_tower' },
      ],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBe(osc0);

    // Confirmed repair_tower (-60g) emits 2-strike brass fifth (4 oscillators)
    fakeCtx.currentTime = 2.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 120, delta: -60, total: 440, reason: 'repair_tower' }],
      PLAYER_ID,
    );
    const oscAfterRepair = fakeCtx.oscillators.length;
    expect(oscAfterRepair).toBe(osc0 + 4);

    // Cooldown suppresses duplicate repair_tower chime on same timestamp
    engine.processEvents(
      [{ type: 'gold_change', tick: 121, delta: -60, total: 380, reason: 'repair_tower' }],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBe(oscAfterRepair);

    // Confirmed upgrade_tower (-120g) emits 3-note celestial brass triad (6 oscillators)
    fakeCtx.currentTime = 3.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 180, delta: -120, total: 260, reason: 'upgrade_tower' }],
      PLAYER_ID,
    );
    const oscAfterUpgrade = fakeCtx.oscillators.length;
    expect(oscAfterUpgrade).toBe(oscAfterRepair + 6);

    // Muted engine stays silent
    engine.setMuted(true);
    fakeCtx.currentTime = 4.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 240, delta: -240, total: 20, reason: 'upgrade_tower' }],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBe(oscAfterUpgrade);
    engine.dispose();
  });

  it('plays celebratory chime on doctrine_selected and bright coin chimes on doctrine_rebate / doctrine_salvage', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    engine.processEvents(
      [{ type: 'doctrine_selected', tick: 60, wave: 6, doctrineId: 'fortify_craft' }],
      PLAYER_ID,
    );
    const oscAfterSelect = fakeCtx.oscillators.length;
    expect(oscAfterSelect).toBeGreaterThan(osc0);

    fakeCtx.currentTime = 2.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 120, delta: 85, total: 585, reason: 'doctrine_rebate' }],
      PLAYER_ID,
    );
    const oscAfterRebate = fakeCtx.oscillators.length;
    expect(oscAfterRebate).toBeGreaterThan(oscAfterSelect);

    fakeCtx.currentTime = 3.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 180, delta: 75, total: 660, reason: 'doctrine_salvage' }],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscAfterRebate);

    // Non-positive delta must not fire false coin chime
    const oscBeforeZero = fakeCtx.oscillators.length;
    fakeCtx.currentTime = 4.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 240, delta: 0, total: 660, reason: 'doctrine_rebate' }],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBe(oscBeforeZero);

    engine.dispose();
  });

  it('triggers bespoke Wayweaver astrolabe audio cues, suppresses duplicate R cue, and throttles W banner pulses', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    const seen = new Set<number>();
    const suppressed = new Set<number>();
    const makeZone = (id: number, label: string) => ({
      id,
      sourceId: PLAYER_ID,
      team: 'ally' as const,
      pos: { x: 600, y: 600 },
      radius: 180,
      remainingTicks: 20,
      totalTicks: 30,
      color: 0xa3e635,
      isDangerToPlayer: false,
      label,
    });

    // Q bind, E pull, W banner plant, and R array drop all synthesize cleanly; R records suppressed ultimate heroId
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const ultHero = syncHeroZoneAudio(
      [
        makeZone(9101, '经纬缚阵'),
        makeZone(9102, '巡路策旗'),
        makeZone(9103, '折纬牵引'),
        makeZone(9104, '天枢落阵'),
      ],
      60,
      seen,
      engine,
      suppressed,
    );
    expect(ultHero).toBe(PLAYER_ID);
    expect(suppressed.has(PLAYER_ID)).toBe(true);
    const oscAfterAll = fakeCtx.oscillators.length;
    expect(oscAfterAll).toBeGreaterThan(osc0 + 6);

    // Follow-up W banner pulse 1s later (< 4.9s cooldown) must NOT spam sound
    fakeCtx.currentTime = 2.0;
    syncHeroZoneAudio([makeZone(9105, '巡路策旗')], 120, seen, engine, suppressed);
    expect(fakeCtx.oscillators.length).toBe(oscAfterAll);

    // Lv12 R closing shockwave '归枢余震' triggers cleanly after cooldown
    fakeCtx.currentTime = 3.0;
    syncHeroZoneAudio([makeZone(9106, '归枢余震')], 180, seen, engine, suppressed);
    expect(fakeCtx.oscillators.length).toBeGreaterThan(oscAfterAll);

    engine.dispose();
  });

  it('triggers bespoke Nightswallow shadow-assassin audio cues, suppresses duplicate R cue, and respects mute/dedup', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    const seen = new Set<number>();
    const suppressed = new Set<number>();
    const makeZone = (id: number, label: string) => ({
      id,
      sourceId: PLAYER_ID,
      team: 'ally' as const,
      pos: { x: 600, y: 620 },
      radius: 120,
      remainingTicks: 18,
      totalTicks: 24,
      color: 0x38bdf8,
      isDangerToPlayer: false,
      label,
    });

    // Q twin-slice, W kill-reset, E veil, and R execute all synthesize cleanly; R populates suppressedUltimateHeroIds
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const ultHero = syncHeroZoneAudio(
      [
        makeZone(9201, '双燕穿云'),
        makeZone(9202, '衔羽刷新'),
        makeZone(9203, '暗羽幕'),
        makeZone(9204, '孤燕绝影'),
      ],
      60,
      seen,
      engine,
      suppressed,
    );
    expect(ultHero).toBe(PLAYER_ID);
    expect(suppressed.has(PLAYER_ID)).toBe(true);
    const oscAfterAll = fakeCtx.oscillators.length;
    expect(oscAfterAll).toBeGreaterThanOrEqual(osc0 + 10);

    // Same active zone IDs on next tick must NOT replay
    fakeCtx.currentTime = 1.5;
    expect(
      syncHeroZoneAudio(
        [makeZone(9201, '双燕穿云'), makeZone(9204, '孤燕绝影')],
        90,
        seen,
        engine,
      ),
    ).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(oscAfterAll);

    // Lv12 R kill splash '绝影溅射' triggers after cooldown & prunes expired IDs
    fakeCtx.currentTime = 2.5;
    const suppressedSplash = new Set<number>();
    expect(
      syncHeroZoneAudio([makeZone(9205, '绝影溅射')], 150, seen, engine, suppressedSplash),
    ).toBe(PLAYER_ID);
    expect(suppressedSplash.has(PLAYER_ID)).toBe(true);
    const oscAfterSplash = fakeCtx.oscillators.length;
    expect(oscAfterSplash).toBeGreaterThan(oscAfterAll);
    expect(seen.has(9201)).toBe(false);

    // Mute suppresses all 4 Nightswallow cues
    engine.setMuted(true);
    fakeCtx.currentTime = 4.0;
    expect(engine.triggerAlertCue('nightswallow_q_double', 240)).toBe(false);
    expect(engine.triggerAlertCue('nightswallow_w_reset', 240)).toBe(false);
    expect(engine.triggerAlertCue('nightswallow_e_veil', 240)).toBe(false);
    expect(engine.triggerAlertCue('nightswallow_r_execute', 240)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscAfterSplash);

    engine.dispose();
  });

  it('plans and synthesizes distinct shop buy/craft/sell cues and a dedicated doctrine_selected chord', () => {
    const basicPlan = planAudioCues(
      [{ type: 'gold_change', tick: 60, delta: -300, total: 200, reason: 'buy_item:iron_blade' }],
      PLAYER_ID,
    );
    expect(basicPlan.map((c) => c.kind)).toEqual(['item_bought']);

    const craftPlan = planAudioCues(
      [{ type: 'gold_change', tick: 60, delta: -490, total: 10, reason: 'buy_item:beacon_horn' }],
      PLAYER_ID,
    );
    expect(craftPlan.map((c) => c.kind)).toEqual(['item_crafted']);

    const sellPlan = planAudioCues(
      [{ type: 'gold_change', tick: 60, delta: 210, total: 220, reason: 'sell_item:iron_blade' }],
      PLAYER_ID,
    );
    expect(sellPlan.map((c) => c.kind)).toEqual(['item_sold']);

    const doctrinePlan = planAudioCues(
      [{ type: 'doctrine_selected', tick: 60, wave: 6, doctrineId: 'fortify_craft' }],
      PLAYER_ID,
    );
    expect(doctrinePlan.map((c) => c.kind)).toEqual(['doctrine_selected']);

    // Guard against inverted signs
    expect(
      planAudioCues(
        [
          { type: 'gold_change', tick: 60, delta: 300, total: 800, reason: 'buy_item:iron_blade' },
          { type: 'gold_change', tick: 60, delta: -210, total: 590, reason: 'sell_item:iron_blade' },
        ],
        PLAYER_ID,
      ),
    ).toEqual([]);

    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    engine.processEvents(
      [{ type: 'gold_change', tick: 60, delta: -300, total: 200, reason: 'buy_item:iron_blade' }],
      PLAYER_ID,
    );
    const oscAfterBuy = fakeCtx.oscillators.length;
    expect(oscAfterBuy).toBe(osc0 + 2);

    fakeCtx.currentTime = 2.0;
    const buf0 = fakeCtx.bufferSources.length;
    engine.processEvents(
      [{ type: 'gold_change', tick: 120, delta: -490, total: 10, reason: 'buy_item:beacon_horn' }],
      PLAYER_ID,
    );
    const oscAfterCraft = fakeCtx.oscillators.length;
    expect(oscAfterCraft).toBe(oscAfterBuy + 6);
    expect(fakeCtx.bufferSources.length).toBeGreaterThan(buf0);

    fakeCtx.currentTime = 3.0;
    engine.processEvents(
      [{ type: 'gold_change', tick: 180, delta: 210, total: 220, reason: 'sell_item:iron_blade' }],
      PLAYER_ID,
    );
    const oscAfterSell = fakeCtx.oscillators.length;
    expect(oscAfterSell).toBe(oscAfterCraft + 3);

    fakeCtx.currentTime = 4.0;
    engine.processEvents(
      [{ type: 'doctrine_selected', tick: 240, wave: 6, doctrineId: 'quartermaster_rebate' }],
      PLAYER_ID,
    );
    const oscAfterDoc = fakeCtx.oscillators.length;
    expect(oscAfterDoc).toBe(oscAfterSell + 8);

    // Muted stays silent for all 4 cues
    engine.setMuted(true);
    fakeCtx.currentTime = 6.0;
    engine.processEvents(
      [
        { type: 'gold_change', tick: 360, delta: -300, total: 200, reason: 'buy_item:iron_blade' },
        { type: 'gold_change', tick: 360, delta: -490, total: 10, reason: 'buy_item:beacon_horn' },
        { type: 'gold_change', tick: 360, delta: 210, total: 220, reason: 'sell_item:iron_blade' },
        { type: 'doctrine_selected', tick: 360, wave: 11, doctrineId: 'bounty_warrant' },
      ],
      PLAYER_ID,
    );
    expect(fakeCtx.oscillators.length).toBe(oscAfterDoc);

    engine.dispose();
  });

  it('plans boss_slain fanfare and triggers truth-driven boss_spawned, beast_awakened, and rate-limited beacon_under_attack cues', () => {
    const bossKillPlan = planAudioCues(
      [
        {
          type: 'kill',
          tick: 600,
          killerId: PLAYER_ID,
          victimId: 777,
          victimKind: 'boss',
          isLastHitByPlayer: true,
          goldAwarded: 220,
          xpAwarded: 160,
          pos: { x: 600, y: 700 },
        },
      ],
      PLAYER_ID,
    );
    expect(bossKillPlan.map((c) => c.kind)).toEqual(['boss_slain']);

    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // Synthesize boss_slain fanfare
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    engine.processEvents(
      [
        {
          type: 'kill',
          tick: 600,
          killerId: 99,
          victimId: 777,
          victimKind: 'boss',
          isLastHitByPlayer: false,
          goldAwarded: 220,
          xpAwarded: 160,
          pos: { x: 600, y: 700 },
        },
      ],
      PLAYER_ID,
    );
    const oscAfterBossSlain = fakeCtx.oscillators.length;
    expect(oscAfterBossSlain).toBe(osc0 + 10);

    // Truth-driven boss_spawned, beast_awakened, and beacon_under_attack cues
    const announcedBosses = new Set<number>();
    const announcedBeasts = new Set<number>();
    const makeUnit = (id: number, kind: 'boss' | 'beast', alive = true) =>
      ({ id, kind, alive }) as never;

    fakeCtx.currentTime = 2.0;
    syncBattleMilestoneAudio(
      {
        units: [makeUnit(5001, 'boss'), makeUnit(6001, 'beast')],
        beaconId: 1,
        phase: 'wave',
        tick: 120,
      },
      [
        {
          type: 'damage',
          tick: 120,
          sourceId: 5001,
          targetId: 1,
          amount: 45,
          blocked: 0,
          damageType: 'physical',
          pos: { x: 600, y: 1500 },
        },
      ],
      announcedBosses,
      announcedBeasts,
      engine,
    );
    const oscAfterMilestones = fakeCtx.oscillators.length;
    // boss_spawned (5 osc) + beast_awakened (8 osc) + beacon_under_attack (4 osc) = +17 osc
    expect(oscAfterMilestones).toBe(oscAfterBossSlain + 17);
    expect(announcedBosses.has(5001)).toBe(true);
    expect(announcedBeasts.has(6001)).toBe(true);

    // Same boss/beast IDs & rapid follow-up Beacon hit within 3.8s cooldown stay silent
    fakeCtx.currentTime = 3.0;
    syncBattleMilestoneAudio(
      {
        units: [makeUnit(5001, 'boss'), makeUnit(6001, 'beast')],
        beaconId: 1,
        phase: 'wave',
        tick: 180,
      },
      [
        {
          type: 'damage',
          tick: 180,
          sourceId: 5001,
          targetId: 1,
          amount: 45,
          blocked: 0,
          damageType: 'physical',
          pos: { x: 600, y: 1500 },
        },
      ],
      announcedBosses,
      announcedBeasts,
      engine,
    );
    expect(fakeCtx.oscillators.length).toBe(oscAfterMilestones);

    // After 3.8s cooldown expires, Beacon alarm rings again cleanly
    fakeCtx.currentTime = 6.2;
    syncBattleMilestoneAudio(
      { units: [], beaconId: 1, phase: 'wave', tick: 372 },
      [
        {
          type: 'damage',
          tick: 372,
          sourceId: 5001,
          targetId: 1,
          amount: 30,
          blocked: 0,
          damageType: 'physical',
          pos: { x: 600, y: 1500 },
        },
      ],
      announcedBosses,
      announcedBeasts,
      engine,
    );
    expect(fakeCtx.oscillators.length).toBe(oscAfterMilestones + 4);

    engine.dispose();
  });

  it('plans distinct hero_downed toll for player/companion deaths and synthesizes hero_revived starlight chime', () => {
    const playerDowned = planAudioCues(
      [
        {
          type: 'kill',
          tick: 400,
          killerId: 9001,
          victimId: 10,
          victimKind: 'hero',
          isLastHitByPlayer: false,
          goldAwarded: 0,
          xpAwarded: 0,
          pos: { x: 600, y: 1200 },
        },
      ],
      10,
    );
    expect(playerDowned).toHaveLength(1);
    expect(playerDowned[0].kind).toBe('hero_downed');
    expect(playerDowned[0].priority).toBe(84);

    const companionDowned = planAudioCues(
      [
        {
          type: 'kill',
          tick: 410,
          killerId: 9002,
          victimId: 11,
          victimKind: 'hero',
          isLastHitByPlayer: false,
          goldAwarded: 0,
          xpAwarded: 0,
          pos: { x: 240, y: 800 },
        },
      ],
      10,
    );
    expect(companionDowned).toHaveLength(1);
    expect(companionDowned[0].kind).toBe('hero_downed');
    expect(companionDowned[0].priority).toBe(76);

    const fakeCtx = new FakeAudioContext();
    fakeCtx.currentTime = 1.0;
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    const osc0 = fakeCtx.oscillators.length;
    engine.processEvents(
      [
        {
          type: 'kill',
          tick: 420,
          killerId: 9002,
          victimId: 11,
          victimKind: 'hero',
          isLastHitByPlayer: false,
          goldAwarded: 0,
          xpAwarded: 0,
          pos: { x: 240, y: 800 },
        },
      ],
      10,
    );
    // hero_downed: 3 descending bronze notes + 1 low sub-drum = 4 oscillators
    expect(fakeCtx.oscillators.length).toBe(osc0 + 4);

    fakeCtx.currentTime = 2.0;
    const triggered = engine.triggerAlertCue('hero_revived', 480);
    expect(triggered).toBe(true);
    // hero_revived: 3 crystalline starlight notes
    expect(fakeCtx.oscillators.length).toBe(osc0 + 7);

    // Defensive item passive procs: item_lifeline_proc (5 osc) & item_unyielding_proc (3 osc), rate-limited 1.0s
    fakeCtx.currentTime = 3.0;
    expect(engine.triggerAlertCue('item_lifeline_proc', 540)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 12);
    expect(engine.triggerAlertCue('item_lifeline_proc', 545)).toBe(false);

    fakeCtx.currentTime = 3.2;
    expect(engine.triggerAlertCue('item_unyielding_proc', 552)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 15);
    expect(engine.triggerAlertCue('item_unyielding_proc', 560)).toBe(false);

    // Pause volume preview chime: 2 oscillators, 0.14s cooldown, silent when muted or volumePct === 0
    fakeCtx.currentTime = 4.0;
    expect(engine.triggerAlertCue('ui_volume_preview', 600)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 17);
    fakeCtx.currentTime = 4.05;
    expect(engine.triggerAlertCue('ui_volume_preview', 603)).toBe(false);
    fakeCtx.currentTime = 4.16;
    expect(engine.triggerAlertCue('ui_volume_preview', 610)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 19);

    engine.setMuted(true);
    fakeCtx.currentTime = 4.5;
    expect(engine.triggerAlertCue('ui_volume_preview', 630)).toBe(false);
    engine.setMuted(false);
    engine.setVolumePct(0);
    fakeCtx.currentTime = 4.8;
    expect(engine.triggerAlertCue('ui_volume_preview', 648)).toBe(false);

    engine.dispose();
  });

  it('synthesizes enemy channel alert/interrupt, boss danger telegraph, boss crown shatter & altar skylance with cooldown, mute & 8kHz guards', () => {
    const cueCases: ReadonlyArray<{
      kind: AlertAudioCueKind;
      expectedOsc: number;
      expectedNoise: number;
      cooldown: number;
    }> = [
      { kind: 'enemy_channel_alert', expectedOsc: 3, expectedNoise: 1, cooldown: 1.2 },
      { kind: 'enemy_channel_interrupt', expectedOsc: 3, expectedNoise: 1, cooldown: 0.3 },
      { kind: 'boss_danger_telegraph', expectedOsc: 3, expectedNoise: 1, cooldown: 0.48 },
      { kind: 'boss_crown_shatter', expectedOsc: 4, expectedNoise: 1, cooldown: 0.8 },
      { kind: 'altar_skylance', expectedOsc: 3, expectedNoise: 1, cooldown: 1.5 },
    ];

    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    let now = 1.0;
    for (let i = 0; i < cueCases.length; i++) {
      const c = cueCases[i];
      fakeCtx.currentTime = now;
      const oscBefore = fakeCtx.oscillators.length;
      const noiseBefore = fakeCtx.bufferSources.length;

      expect(engine.triggerAlertCue(c.kind, 60 * (i + 1))).toBe(true);
      expect(fakeCtx.oscillators.length - oscBefore).toBe(c.expectedOsc);
      expect(fakeCtx.bufferSources.length - noiseBefore).toBe(c.expectedNoise);
      expect(c.expectedOsc + c.expectedNoise).toBeGreaterThanOrEqual(2);
      expect(c.expectedOsc + c.expectedNoise).toBeLessThanOrEqual(5);

      // Within per-cue cooldown -> must be throttled with zero new nodes
      const oscAfterFirst = fakeCtx.oscillators.length;
      const noiseAfterFirst = fakeCtx.bufferSources.length;
      fakeCtx.currentTime = now + c.cooldown * 0.5;
      expect(engine.triggerAlertCue(c.kind, 60 * (i + 1) + 5)).toBe(false);
      expect(fakeCtx.oscillators.length).toBe(oscAfterFirst);
      expect(fakeCtx.bufferSources.length).toBe(noiseAfterFirst);

      // Once cooldown elapses -> triggers cleanly again
      fakeCtx.currentTime = now + c.cooldown + 0.05;
      expect(engine.triggerAlertCue(c.kind, 60 * (i + 1) + 90)).toBe(true);
      expect(fakeCtx.oscillators.length - oscAfterFirst).toBe(c.expectedOsc);
      expect(fakeCtx.bufferSources.length - noiseAfterFirst).toBe(c.expectedNoise);

      now = fakeCtx.currentTime + 2.0;
    }

    // Mute and 0% volume must suppress all 5 cues with zero leaked nodes
    const oscBeforeSilence = fakeCtx.oscillators.length;
    const noiseBeforeSilence = fakeCtx.bufferSources.length;
    engine.setMuted(true);
    fakeCtx.currentTime = now + 2.0;
    for (let i = 0; i < cueCases.length; i++) {
      expect(engine.triggerAlertCue(cueCases[i].kind, 1000 + i)).toBe(false);
    }
    expect(fakeCtx.oscillators.length).toBe(oscBeforeSilence);
    expect(fakeCtx.bufferSources.length).toBe(noiseBeforeSilence);

    engine.setMuted(false);
    engine.setVolumePct(0);
    fakeCtx.currentTime = now + 4.0;
    for (let i = 0; i < cueCases.length; i++) {
      expect(engine.triggerAlertCue(cueCases[i].kind, 1100 + i)).toBe(false);
    }
    expect(fakeCtx.oscillators.length).toBe(oscBeforeSilence);
    expect(fakeCtx.bufferSources.length).toBe(noiseBeforeSilence);

    // Master volume scaling: 50% scales masterGain linearly (0.25 * 0.5 = 0.125) and still synthesizes cues
    fakeCtx.currentTime = now + 6.0;
    engine.setVolumePct(50);
    expect(fakeCtx.gains[1].gain.getValueAt(fakeCtx.currentTime + 0.03)).toBeCloseTo(0.125, 6);
    const oscAtHalfVol = fakeCtx.oscillators.length;
    expect(engine.triggerAlertCue('boss_crown_shatter', 1150)).toBe(true);
    expect(fakeCtx.oscillators.length - oscAtHalfVol).toBe(4);

    engine.setVolumePct(100);
    engine.dispose();
    expect(engine.triggerAlertCue('boss_crown_shatter', 1200)).toBe(false);

    // 8kHz low-sample-rate safety: all 5 cues synthesize cleanly without exceeding Nyquist or throwing
    const lowRateCtx = new FakeAudioContext(8000);
    const lowRateEngine = new SoundEngine({
      createAudioContext: () => lowRateCtx as unknown as AudioContext,
    });
    lowRateEngine.unlock();

    for (let i = 0; i < cueCases.length; i++) {
      const c = cueCases[i];
      lowRateCtx.currentTime = i * 2.0;
      const oscBefore = lowRateCtx.oscillators.length;
      const noiseBefore = lowRateCtx.bufferSources.length;
      expect(lowRateEngine.triggerAlertCue(c.kind, 60 * (i + 1))).toBe(true);
      expect(lowRateCtx.oscillators.length - oscBefore).toBe(c.expectedOsc);
      expect(lowRateCtx.bufferSources.length - noiseBefore).toBe(c.expectedNoise);
    }

    // Regression guard: boss_danger_telegraph's metallic bandpass voice uses sawtooth (not odd-only triangle)
    expect(lowRateCtx.oscillators[6].type).toBe('sine');
    expect(lowRateCtx.oscillators[7].type).toBe('sawtooth');
    expect(lowRateCtx.oscillators[8].type).toBe('sawtooth');

    for (const osc of lowRateCtx.oscillators) {
      expect(osc.startedAt).not.toBeNull();
      expect(osc.stoppedAt).not.toBeNull();
      expect(osc.stoppedAt!).toBeGreaterThan(osc.startedAt!);
      expect(osc.frequency.history.length).toBeGreaterThan(0);
      for (const rec of osc.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(20);
        expect(rec.value).toBeLessThanOrEqual(3800);
      }
      expect(() => osc.onended?.()).not.toThrow();
      expect(osc.disconnected).toBe(true);
    }
    expect(lowRateCtx.filters.length).toBeGreaterThan(0);
    for (const filter of lowRateCtx.filters) {
      expect(filter.frequency.history.length).toBeGreaterThan(0);
      for (const rec of filter.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(40);
        expect(rec.value).toBeLessThanOrEqual(3600);
      }
    }
    for (const src of lowRateCtx.bufferSources) {
      expect(src.startedAt).not.toBeNull();
      expect(src.stoppedAt).not.toBeNull();
      expect(src.stoppedAt!).toBeGreaterThan(src.startedAt!);
      expect(() => src.onended?.()).not.toThrow();
      expect(src.disconnected).toBe(true);
    }
    const noiseOffsets = new Set(lowRateCtx.bufferSources.map((s) => s.startOffset));
    expect(noiseOffsets.size).toBe(lowRateCtx.bufferSources.length);

    lowRateEngine.dispose();
  });

  it('syncHeroZoneAudio dispatches all enemy channel, boss/beast telegraph, crown shatter & altar skylance labels with dedup, reset & priority order', () => {
    const makeZone = (
      id: number,
      label: string,
      remainingTicks = 24,
      team: ZoneEffectState['team'] = 'enemy',
      sourceId = 9001,
    ): ZoneEffectState => ({
      id,
      team,
      sourceId,
      pos: { x: 600, y: 720 },
      radius: 140,
      remainingTicks,
      totalTicks: Math.max(remainingTicks, 24),
      color: team === 'ally' ? 0x6ee7b7 : 0xff3b5c,
      isDangerToPlayer: team !== 'ally',
      label,
    });

    const labelExpectations: ReadonlyArray<{
      label: string;
      expectedCue: AlertAudioCueKind;
      team: ZoneEffectState['team'];
    }> = [
      { label: '蚀塔咏唱', expectedCue: 'enemy_channel_alert', team: 'enemy' },
      { label: '唤潮裂隙', expectedCue: 'enemy_channel_alert', team: 'enemy' },
      { label: '蚀塔打断', expectedCue: 'enemy_channel_interrupt', team: 'enemy' },
      { label: '唤潮打断', expectedCue: 'enemy_channel_interrupt', team: 'enemy' },
      { label: '破垣重捶', expectedCue: 'boss_danger_telegraph', team: 'enemy' },
      { label: '甲壳反震', expectedCue: 'boss_danger_telegraph', team: 'enemy' },
      { label: '黯烬爆发', expectedCue: 'boss_danger_telegraph', team: 'enemy' },
      { label: '蚀月天陨', expectedCue: 'boss_danger_telegraph', team: 'enemy' },
      { label: '星角裂震', expectedCue: 'boss_danger_telegraph', team: 'neutral' },
      { label: '古苔重拍', expectedCue: 'boss_danger_telegraph', team: 'neutral' },
      { label: '夜星震翼', expectedCue: 'boss_danger_telegraph', team: 'neutral' },
      { label: '星渊吐息', expectedCue: 'boss_danger_telegraph', team: 'neutral' },
      { label: '冠冕碎裂', expectedCue: 'boss_crown_shatter', team: 'enemy' },
      { label: '星坛天矛', expectedCue: 'altar_skylance', team: 'ally' },
    ];

    for (let i = 0; i < labelExpectations.length; i++) {
      const item = labelExpectations[i];
      const zoneId = 7000 + i;
      const seen = new Set<number>();
      const suppressed = new Set<number>();
      const triggered: AlertAudioCueKind[] = [];
      const recorder = {
        triggerAlertCue: (kind: AlertAudioCueKind): boolean => {
          triggered.push(kind);
          return true;
        },
      };

      // First appearance triggers exact cue without suppressing hero R
      expect(
        syncHeroZoneAudio([makeZone(zoneId, item.label, 30, item.team)], 60, seen, recorder, suppressed),
      ).toBeNull();
      expect(suppressed.size).toBe(0);
      expect(triggered).toEqual([item.expectedCue]);
      expect(seen.has(zoneId)).toBe(true);

      // Same zone ID remaining active across subsequent frames must NOT re-trigger
      triggered.length = 0;
      expect(
        syncHeroZoneAudio([makeZone(zoneId, item.label, 20, item.team)], 70, seen, recorder, suppressed),
      ).toBeNull();
      expect(
        syncHeroZoneAudio([makeZone(zoneId, item.label, 1, item.team)], 89, seen, recorder, suppressed),
      ).toBeNull();
      expect(triggered).toEqual([]);

      // Expired zone (remainingTicks <= 0) prunes seenZoneIds without firing
      expect(
        syncHeroZoneAudio([makeZone(zoneId, item.label, 0, item.team)], 90, seen, recorder, suppressed),
      ).toBeNull();
      expect(triggered).toEqual([]);
      expect(seen.has(zoneId)).toBe(false);

      // Re-triggers cleanly after expiry/prune and after explicit tracker reset
      expect(
        syncHeroZoneAudio([makeZone(zoneId, item.label, 24, item.team)], 120, seen, recorder, suppressed),
      ).toBeNull();
      expect(triggered).toEqual([item.expectedCue]);

      triggered.length = 0;
      seen.clear();
      expect(
        syncHeroZoneAudio([makeZone(zoneId, item.label, 18, item.team)], 130, seen, recorder, suppressed),
      ).toBeNull();
      expect(triggered).toEqual([item.expectedCue]);
    }

    // Unrelated enemy zones must not trigger any tactical alert cue
    const unrelatedSeen = new Set<number>();
    const unrelatedTriggered: AlertAudioCueKind[] = [];
    const unrelatedRecorder = {
      triggerAlertCue: (kind: AlertAudioCueKind): boolean => {
        unrelatedTriggered.push(kind);
        return true;
      },
    };
    expect(
      syncHeroZoneAudio(
        [makeZone(7501, '焚骸焦土', 60, 'enemy'), makeZone(7502, '夜隙唤潮', 24, 'enemy')],
        100,
        unrelatedSeen,
        unrelatedRecorder,
      ),
    ).toBeNull();
    expect(unrelatedTriggered).toEqual([]);
    expect(unrelatedSeen.size).toBe(0);

    // NaN remainingTicks is ignored without firing or leaking into seenZoneIds; null/{} engine still tracks & prunes safely
    const guardSeen = new Set<number>();
    const guardTriggered: AlertAudioCueKind[] = [];
    const guardRecorder = {
      triggerAlertCue: (kind: AlertAudioCueKind): boolean => {
        guardTriggered.push(kind);
        return true;
      },
    };
    expect(
      syncHeroZoneAudio(
        [makeZone(7550, '冠冕碎裂', Number.NaN, 'enemy')],
        110,
        guardSeen,
        guardRecorder,
      ),
    ).toBeNull();
    expect(guardTriggered).toEqual([]);
    expect(guardSeen.size).toBe(0);
    expect(
      syncHeroZoneAudio([makeZone(7551, '蚀塔咏唱', 30, 'enemy')], 111, guardSeen, {}),
    ).toBeNull();
    expect(guardSeen.has(7551)).toBe(true);
    expect(syncHeroZoneAudio([], 112, guardSeen, null)).toBeNull();
    expect(guardSeen.size).toBe(0);

    // Simultaneous trigger priority order across new & existing cues:
    // boss_crown_shatter (94) > altar_ally_captured (92) > enemy_channel_interrupt (88) >
    // boss_danger_telegraph (88) > enemy_channel_alert (82) > altar_skylance (76) > sanctuary_deflect (74)
    const prioSeen = new Set<number>();
    const prioOrder: AlertAudioCueKind[] = [];
    const prioRecorder = {
      triggerAlertCue: (kind: AlertAudioCueKind): boolean => {
        prioOrder.push(kind);
        return true;
      },
    };
    expect(
      syncHeroZoneAudio(
        [
          makeZone(7600, '长明抵挡', 16, 'ally'),
          makeZone(7601, '星坛天矛', 18, 'ally'),
          makeZone(7602, '蚀塔咏唱', 90, 'enemy'),
          makeZone(7603, '破垣重捶', 66, 'enemy'),
          makeZone(7604, '蚀塔打断', 24, 'enemy'),
          makeZone(7605, '星坛共鸣', 36, 'ally'),
          makeZone(7606, '冠冕碎裂', 24, 'enemy'),
        ],
        200,
        prioSeen,
        prioRecorder,
      ),
    ).toBeNull();
    expect(prioOrder).toEqual([
      'boss_crown_shatter',
      'altar_ally_captured',
      'enemy_channel_interrupt',
      'boss_danger_telegraph',
      'enemy_channel_alert',
      'altar_skylance',
      'sanctuary_deflect',
    ]);

    // End-to-end SoundEngine test: 3 simultaneous '蚀月天陨' zones emit once, dedup across frames, throttle within 0.48s, and re-trigger after reset
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const seen = new Set<number>();

    fakeCtx.currentTime = 1.0;
    expect(
      syncHeroZoneAudio(
        [
          makeZone(8101, '蚀月天陨', 72),
          makeZone(8102, '蚀月天陨', 72),
          makeZone(8103, '蚀月天陨', 72),
        ],
        60,
        seen,
        engine,
      ),
    ).toBeNull();
    expect(seen.size).toBe(3);
    expect(fakeCtx.oscillators.length).toBe(3);
    expect(fakeCtx.bufferSources.length).toBe(1);

    // Same 3 Moonfall zones still active past 0.48s cooldown -> zero replay
    fakeCtx.currentTime = 1.6;
    expect(
      syncHeroZoneAudio(
        [
          makeZone(8101, '蚀月天陨', 36),
          makeZone(8102, '蚀月天陨', 36),
          makeZone(8103, '蚀月天陨', 36),
        ],
        96,
        seen,
        engine,
      ),
    ).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(3);
    expect(fakeCtx.bufferSources.length).toBe(1);

    // New telegraph after 0.48s triggers; rapid follow-up within 0.48s is throttled and still marked seen
    fakeCtx.currentTime = 1.7;
    expect(syncHeroZoneAudio([makeZone(8104, '破垣重捶', 66)], 102, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(6);
    expect(fakeCtx.bufferSources.length).toBe(2);
    expect(seen.has(8101)).toBe(false);
    expect(seen.has(8104)).toBe(true);

    fakeCtx.currentTime = 1.9;
    expect(
      syncHeroZoneAudio([makeZone(8105, '星角裂震', 57, 'neutral')], 114, seen, engine),
    ).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(6);
    expect(fakeCtx.bufferSources.length).toBe(2);
    expect(seen.has(8105)).toBe(true);

    // Even after 0.48s passes, already-seen 8105 does not belatedly fire
    fakeCtx.currentTime = 2.4;
    expect(
      syncHeroZoneAudio([makeZone(8105, '星角裂震', 27, 'neutral')], 144, seen, engine),
    ).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(6);
    expect(fakeCtx.bufferSources.length).toBe(2);

    // Multi-cue combat frame: crown shatter + interrupt + channel alert + altar skylance all synthesize cleanly
    fakeCtx.currentTime = 3.0;
    const suppressed = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [
          makeZone(8106, '冠冕碎裂', 24, 'enemy'),
          makeZone(8107, '唤潮打断', 24, 'enemy'),
          makeZone(8108, '唤潮裂隙', 72, 'enemy'),
          makeZone(8109, '星坛天矛', 18, 'ally'),
        ],
        180,
        seen,
        engine,
        suppressed,
      ),
    ).toBeNull();
    expect(suppressed.size).toBe(0);
    expect(fakeCtx.oscillators.length).toBe(19);
    expect(fakeCtx.bufferSources.length).toBe(6);

    // Clearing seenZoneIds (reset) allows re-triggering once cooldown has elapsed
    seen.clear();
    fakeCtx.currentTime = 4.2;
    expect(syncHeroZoneAudio([makeZone(8106, '冠冕碎裂', 24, 'enemy')], 252, seen, engine)).toBeNull();
    expect(fakeCtx.oscillators.length).toBe(23);
    expect(fakeCtx.bufferSources.length).toBe(7);

    engine.dispose();
  });

  it('enforces HARD_VOICE_CAP (14) and preserves top-priority tactical & altar cues under saturation', () => {
    const makeZone = (
      id: number,
      label: string,
      remainingTicks = 24,
      team: ZoneEffectState['team'] = 'enemy',
      sourceId = 9001,
    ): ZoneEffectState => ({
      id,
      team,
      sourceId,
      pos: { x: 600, y: 720 },
      radius: 140,
      remainingTicks,
      totalTicks: Math.max(remainingTicks, 24),
      color: team === 'ally' ? 0x6ee7b7 : 0xff3b5c,
      isDangerToPlayer: team !== 'ally',
      label,
    });

    // 1) 11 active voices (min end = 1.54s) -> 3 slots free: only top 3 of 5 new cues play (crown shatter + interrupt + danger telegraph)
    const capCtx = new FakeAudioContext();
    const capEngine = new SoundEngine({
      createAudioContext: () => capCtx as unknown as AudioContext,
    });
    capEngine.unlock();
    capCtx.currentTime = 1.0;
    const elevenFillers: readonly AlertAudioCueKind[] = [
      'boss_spawned',
      'beast_awakened',
      'beacon_under_attack',
      'hero_revived',
      'item_lifeline_proc',
      'item_unyielding_proc',
      'lane_leak',
      'sanctuary_cast',
      'sanctuary_clutch_save',
      'altar_ally_captured',
      'altar_enemy_captured',
    ];
    for (let i = 0; i < elevenFillers.length; i++) {
      expect(capEngine.triggerAlertCue(elevenFillers[i], 60 + i)).toBe(true);
    }

    capCtx.currentTime = 1.1;
    const oscBeforeFive = capCtx.oscillators.length;
    const noiseBeforeFive = capCtx.bufferSources.length;
    const capSeen = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [
          makeZone(9101, '星坛天矛', 18, 'ally'),
          makeZone(9102, '蚀塔咏唱', 90, 'enemy'),
          makeZone(9103, '破垣重捶', 66, 'enemy'),
          makeZone(9104, '蚀塔打断', 24, 'enemy'),
          makeZone(9105, '冠冕碎裂', 24, 'enemy'),
        ],
        66,
        capSeen,
        capEngine,
      ),
    ).toBeNull();
    expect(capSeen.size).toBe(5);
    // boss_crown_shatter (4 osc, 1 noise) + enemy_channel_interrupt (3 osc, 1 noise) + boss_danger_telegraph (3 osc, 1 noise) = +10 osc, +3 noise
    expect(capCtx.oscillators.length - oscBeforeFive).toBe(10);
    expect(capCtx.bufferSources.length - noiseBeforeFive).toBe(3);

    // At cap 14 (min end = 1.42s), lower-priority alerts remain blocked
    capCtx.currentTime = 1.15;
    expect(capEngine.triggerAlertCue('enemy_channel_alert', 69)).toBe(false);
    expect(capEngine.triggerAlertCue('altar_skylance', 69)).toBe(false);
    capEngine.dispose();

    // 2) 12 active voices (min end = 1.48s) -> 2 slots free: boss_crown_shatter (94) & altar_ally_captured (92) beat enemy_channel_interrupt (88)
    const altarCtx = new FakeAudioContext();
    const altarEngine = new SoundEngine({
      createAudioContext: () => altarCtx as unknown as AudioContext,
    });
    altarEngine.unlock();
    altarCtx.currentTime = 1.0;
    const twelveFillers: readonly AlertAudioCueKind[] = [
      'boss_spawned',
      'beast_awakened',
      'beacon_under_attack',
      'hero_revived',
      'item_lifeline_proc',
      'item_unyielding_proc',
      'lane_leak',
      'sanctuary_cast',
      'sanctuary_clutch_save',
      'ironwall_r_cast',
      'ironwall_r_detonate',
      'nightswallow_r_execute',
    ];
    for (let i = 0; i < twelveFillers.length; i++) {
      expect(altarEngine.triggerAlertCue(twelveFillers[i], 60 + i)).toBe(true);
    }

    altarCtx.currentTime = 1.1;
    const oscBeforeAltar = altarCtx.oscillators.length;
    const noiseBeforeAltar = altarCtx.bufferSources.length;
    expect(
      syncHeroZoneAudio(
        [
          makeZone(9301, '蚀塔打断', 24, 'enemy'),
          makeZone(9302, '星坛共鸣', 36, 'ally'),
          makeZone(9303, '冠冕碎裂', 24, 'enemy'),
        ],
        66,
        new Set<number>(),
        altarEngine,
      ),
    ).toBeNull();
    // boss_crown_shatter (4 osc, 1 noise) + altar_ally_captured (4 osc, 0 noise) = +8 osc, +1 noise
    expect(altarCtx.oscillators.length - oscBeforeAltar).toBe(8);
    expect(altarCtx.bufferSources.length - noiseBeforeAltar).toBe(1);
    altarEngine.dispose();

    // 3) 13 active voices (min end = 1.48s) -> 1 slot free: boss_crown_shatter (94) wins slot 14 over sanctuary_cast (86),
    //    and subsequent generic skill_r (75) is also blocked at HARD_VOICE_CAP (no duplicate R leak)
    const ultCtx = new FakeAudioContext();
    const ultEngine = new SoundEngine({
      createAudioContext: () => ultCtx as unknown as AudioContext,
    });
    ultEngine.unlock();
    ultCtx.currentTime = 1.0;
    const thirteenFillers: readonly AlertAudioCueKind[] = [
      'boss_spawned',
      'beast_awakened',
      'beacon_under_attack',
      'hero_revived',
      'item_lifeline_proc',
      'item_unyielding_proc',
      'lane_leak',
      'sanctuary_clutch_save',
      'ironwall_r_cast',
      'ironwall_r_detonate',
      'altar_ally_captured',
      'altar_enemy_captured',
      'nightswallow_r_execute',
    ];
    for (let i = 0; i < thirteenFillers.length; i++) {
      expect(ultEngine.triggerAlertCue(thirteenFillers[i], 60 + i)).toBe(true);
    }

    ultCtx.currentTime = 1.1;
    const oscBeforeUlt = ultCtx.oscillators.length;
    const noiseBeforeUlt = ultCtx.bufferSources.length;
    const suppressed = new Set<number>();
    expect(
      syncHeroZoneAudio(
        [
          makeZone(9201, '长明庇护', 120, 'ally', PLAYER_ID),
          makeZone(9202, '冠冕碎裂', 24, 'enemy', 9001),
        ],
        66,
        new Set<number>(),
        ultEngine,
        suppressed,
      ),
    ).toBeNull();
    expect(suppressed.size).toBe(0);
    // Only boss_crown_shatter played (+4 osc, +1 noise)
    expect(ultCtx.oscillators.length - oscBeforeUlt).toBe(4);
    expect(ultCtx.bufferSources.length - noiseBeforeUlt).toBe(1);

    const oscAfterShatter = ultCtx.oscillators.length;
    ultEngine.processEvents([makeSkillEvent('R', PLAYER_ID, 66)], PLAYER_ID);
    expect(ultCtx.oscillators.length).toBe(oscAfterShatter);
    ultEngine.dispose();
  });

  it('synthesizes prep_countdown (with pitch scaling & invalid pitch fallback) and ult_ready with cooldown, voice-cap, mute/0% & 8kHz guards', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // 1. prep_countdown: 2-voice triangle + octave sine, ascending pitch scaling (0.94 -> 1.02 -> 1.14), 0.35s cooldown
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const noise0 = fakeCtx.bufferSources.length;
    expect(engine.triggerAlertCue('prep_countdown', 60, 0.94)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 2);
    expect(fakeCtx.bufferSources.length).toBe(noise0);

    const tick3Body = fakeCtx.oscillators[osc0];
    const tick3Overtone = fakeCtx.oscillators[osc0 + 1];
    expect(tick3Body.type).toBe('triangle');
    expect(tick3Overtone.type).toBe('sine');
    expect(tick3Body.frequency.history[0].value).toBeCloseTo(880 * 0.94, 4);
    expect(tick3Body.frequency.history[1].value).toBeCloseTo(792 * 0.94, 4);
    expect(tick3Overtone.frequency.history[0].value).toBeCloseTo(1760 * 0.94, 4);
    expect(tick3Body.stoppedAt!).toBeLessThanOrEqual(1.0 + 0.13 + 1e-6);
    expect(tick3Overtone.stoppedAt!).toBeLessThanOrEqual(1.0 + 0.13 + 1e-6);

    // Within 0.35s cooldown -> throttled with zero leaked oscillators
    fakeCtx.currentTime = 1.2;
    expect(engine.triggerAlertCue('prep_countdown', 72, 1.02)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 2);

    // Past 0.35s cooldown -> pitch 1.02 and 1.14 scale strictly upward
    fakeCtx.currentTime = 1.4;
    expect(engine.triggerAlertCue('prep_countdown', 84, 1.02)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 4);
    const tick2Body = fakeCtx.oscillators[osc0 + 2];
    const tick2Overtone = fakeCtx.oscillators[osc0 + 3];
    expect(tick2Body.frequency.history[0].value).toBeCloseTo(880 * 1.02, 4);
    expect(tick2Overtone.frequency.history[0].value).toBeCloseTo(1760 * 1.02, 4);
    expect(tick2Body.frequency.history[0].value).toBeGreaterThan(
      tick3Body.frequency.history[0].value,
    );

    fakeCtx.currentTime = 1.8;
    expect(engine.triggerAlertCue('prep_countdown', 108, 1.14)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 6);
    const tick1Body = fakeCtx.oscillators[osc0 + 4];
    const tick1Overtone = fakeCtx.oscillators[osc0 + 5];
    expect(tick1Body.frequency.history[0].value).toBeCloseTo(880 * 1.14, 4);
    expect(tick1Overtone.frequency.history[0].value).toBeCloseTo(1760 * 1.14, 4);
    expect(tick1Body.frequency.history[0].value).toBeGreaterThan(
      tick2Body.frequency.history[0].value,
    );

    // Omitted / invalid pitch values (undefined, NaN, 0, negative, +/-Infinity) safely fall back to 1.0; out-of-range positive pitches clamp to [0.5, 2.0]
    const invalidPitches: ReadonlyArray<number | undefined> = [
      undefined,
      Number.NaN,
      0,
      -1.5,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (let i = 0; i < invalidPitches.length; i++) {
      fakeCtx.currentTime = 2.2 + i * 0.4;
      const before = fakeCtx.oscillators.length;
      expect(engine.triggerAlertCue('prep_countdown', 132 + i * 24, invalidPitches[i])).toBe(true);
      expect(fakeCtx.oscillators.length).toBe(before + 2);
      expect(fakeCtx.oscillators[before].frequency.history[0].value).toBeCloseTo(880, 4);
      expect(fakeCtx.oscillators[before + 1].frequency.history[0].value).toBeCloseTo(1760, 4);
    }

    fakeCtx.currentTime = 4.6;
    const beforeLowClamp = fakeCtx.oscillators.length;
    expect(engine.triggerAlertCue('prep_countdown', 276, 0.1)).toBe(true);
    expect(fakeCtx.oscillators[beforeLowClamp].frequency.history[0].value).toBeCloseTo(440, 4);
    expect(fakeCtx.oscillators[beforeLowClamp + 1].frequency.history[0].value).toBeCloseTo(880, 4);

    fakeCtx.currentTime = 5.1;
    const beforeHighClamp = fakeCtx.oscillators.length;
    expect(engine.triggerAlertCue('prep_countdown', 306, 5.0)).toBe(true);
    expect(fakeCtx.oscillators[beforeHighClamp].frequency.history[0].value).toBeCloseTo(1760, 4);
    expect(fakeCtx.oscillators[beforeHighClamp + 1].frequency.history[0].value).toBeCloseTo(
      3520,
      4,
    );

    // 2. ult_ready: 3-voice warm E4 + ascending E5 -> B5 star-chime, 0.36s duration, 0.6s cooldown
    fakeCtx.currentTime = 5.6;
    const oscBeforeUlt = fakeCtx.oscillators.length;
    const noiseBeforeUlt = fakeCtx.bufferSources.length;
    expect(engine.triggerAlertCue('ult_ready', 336)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeUlt + 3);
    expect(fakeCtx.bufferSources.length).toBe(noiseBeforeUlt);

    const ultBed = fakeCtx.oscillators[oscBeforeUlt];
    const ultRoot = fakeCtx.oscillators[oscBeforeUlt + 1];
    const ultFifth = fakeCtx.oscillators[oscBeforeUlt + 2];
    expect(ultBed.type).toBe('triangle');
    expect(ultRoot.type).toBe('sine');
    expect(ultFifth.type).toBe('sine');
    expect(ultBed.frequency.history[0].value).toBeCloseTo(329.63, 2);
    expect(ultRoot.frequency.history[0].value).toBeCloseTo(659.25, 2);
    expect(ultFifth.frequency.history[0].value).toBeCloseTo(987.77, 2);
    expect(ultRoot.startedAt!).toBeGreaterThan(ultBed.startedAt!);
    expect(ultFifth.startedAt!).toBeGreaterThan(ultRoot.startedAt!);
    expect(ultFifth.stoppedAt!).toBeLessThanOrEqual(5.6 + 0.36 + 1e-6);

    // Within 0.6s cooldown -> throttled; past 0.6s -> fires again
    fakeCtx.currentTime = 5.9;
    expect(engine.triggerAlertCue('ult_ready', 354)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeUlt + 3);

    fakeCtx.currentTime = 6.25;
    expect(engine.triggerAlertCue('ult_ready', 375)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeUlt + 6);

    // 3. Mute, 0% volume, dispose & suspended AudioContext guards silence both cues without polluting cooldown
    const oscBeforeSilence = fakeCtx.oscillators.length;
    engine.setMuted(true);
    fakeCtx.currentTime = 7.5;
    expect(engine.triggerAlertCue('prep_countdown', 450, 1.02)).toBe(false);
    expect(engine.triggerAlertCue('ult_ready', 450)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeSilence);

    engine.setMuted(false);
    engine.setVolumePct(0);
    fakeCtx.currentTime = 8.5;
    expect(engine.triggerAlertCue('prep_countdown', 510, 1.14)).toBe(false);
    expect(engine.triggerAlertCue('ult_ready', 510)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeSilence);

    engine.setVolumePct(100);
    engine.dispose();
    fakeCtx.currentTime = 9.5;
    expect(engine.triggerAlertCue('prep_countdown', 570, 1.0)).toBe(false);
    expect(engine.triggerAlertCue('ult_ready', 570)).toBe(false);

    const suspendedCtx = new FakeAudioContext();
    suspendedCtx.autoRunOnResume = false;
    const suspendedEngine = new SoundEngine({
      createAudioContext: () => suspendedCtx as unknown as AudioContext,
    });
    suspendedEngine.unlock();
    suspendedCtx.currentTime = 1.0;
    expect(suspendedEngine.triggerAlertCue('prep_countdown', 60, 0.94)).toBe(false);
    expect(suspendedEngine.triggerAlertCue('ult_ready', 60)).toBe(false);
    expect(suspendedCtx.oscillators).toHaveLength(0);
    suspendedCtx.state = 'running';
    expect(suspendedEngine.triggerAlertCue('prep_countdown', 61, 0.94)).toBe(true);
    expect(suspendedEngine.triggerAlertCue('ult_ready', 61)).toBe(true);
    expect(suspendedCtx.oscillators).toHaveLength(5);
    suspendedEngine.dispose();

    // 4. HARD_VOICE_CAP (14) blocks both cues while saturated, then permits them once voices finish
    const capCtx = new FakeAudioContext();
    const capEngine = new SoundEngine({
      createAudioContext: () => capCtx as unknown as AudioContext,
    });
    capEngine.unlock();
    capCtx.currentTime = 1.0;
    const fourteenFillers: readonly AlertAudioCueKind[] = [
      'boss_spawned',
      'beast_awakened',
      'beacon_under_attack',
      'hero_revived',
      'item_lifeline_proc',
      'item_unyielding_proc',
      'lane_leak',
      'sanctuary_clutch_save',
      'ironwall_r_cast',
      'ironwall_r_detonate',
      'altar_ally_captured',
      'altar_enemy_captured',
      'nightswallow_r_execute',
      'boss_crown_shatter',
    ];
    for (let i = 0; i < fourteenFillers.length; i++) {
      expect(capEngine.triggerAlertCue(fourteenFillers[i], 60 + i)).toBe(true);
    }
    capCtx.currentTime = 1.1;
    const oscAtCap = capCtx.oscillators.length;
    expect(capEngine.triggerAlertCue('prep_countdown', 66, 1.02)).toBe(false);
    expect(capEngine.triggerAlertCue('ult_ready', 66)).toBe(false);
    expect(capCtx.oscillators.length).toBe(oscAtCap);

    capCtx.currentTime = 3.0;
    expect(capEngine.triggerAlertCue('prep_countdown', 180, 1.14)).toBe(true);
    expect(capEngine.triggerAlertCue('ult_ready', 180)).toBe(true);
    expect(capCtx.oscillators.length).toBe(oscAtCap + 5);
    capEngine.dispose();

    // 5. 8kHz low-sample-rate safety across countdown pitches (including max clamped 2.0) and ult_ready
    const lowRateCtx = new FakeAudioContext(8000);
    const lowRateEngine = new SoundEngine({
      createAudioContext: () => lowRateCtx as unknown as AudioContext,
    });
    lowRateEngine.unlock();

    const lowRatePitches = [0.94, 1.02, 1.14, 2.0];
    for (let i = 0; i < lowRatePitches.length; i++) {
      lowRateCtx.currentTime = 1.0 + i * 0.5;
      expect(lowRateEngine.triggerAlertCue('prep_countdown', 60 + i * 30, lowRatePitches[i])).toBe(
        true,
      );
    }
    lowRateCtx.currentTime = 4.0;
    expect(lowRateEngine.triggerAlertCue('ult_ready', 240)).toBe(true);
    expect(lowRateCtx.oscillators).toHaveLength(lowRatePitches.length * 2 + 3);
    expect(lowRateCtx.bufferSources).toHaveLength(0);

    for (const osc of lowRateCtx.oscillators) {
      expect(osc.startedAt).not.toBeNull();
      expect(osc.stoppedAt).not.toBeNull();
      expect(osc.stoppedAt!).toBeGreaterThan(osc.startedAt!);
      expect(osc.frequency.history.length).toBeGreaterThan(0);
      for (const rec of osc.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(20);
        expect(rec.value).toBeLessThanOrEqual(3800);
      }
      expect(() => osc.onended?.()).not.toThrow();
      expect(osc.disconnected).toBe(true);
    }
    expect(lowRateCtx.filters.length).toBeGreaterThan(0);
    for (const filter of lowRateCtx.filters) {
      expect(filter.frequency.history.length).toBeGreaterThan(0);
      for (const rec of filter.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(40);
        expect(rec.value).toBeLessThanOrEqual(3600);
      }
    }

    lowRateEngine.dispose();
  });

  it('synthesizes tower_critical (3-voice fifth bronze bell, 3.2s CD) and altar_contested (2-voice jade-bronze clash, 3.5s CD) with < 8kHz freqs, monotonic priority, HARD_VOICE_CAP & mute guards', () => {
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // 1. tower_critical: 3-voice ascending fifth double-strike (C5 ~523Hz -> G5 ~784Hz + G6 overtone), 3.2s cooldown
    fakeCtx.currentTime = 1.0;
    const osc0 = fakeCtx.oscillators.length;
    const noise0 = fakeCtx.bufferSources.length;
    expect(engine.triggerAlertCue('tower_critical', 60)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 3);
    expect(fakeCtx.bufferSources.length).toBe(noise0);

    const strike1 = fakeCtx.oscillators[osc0];
    const strike2 = fakeCtx.oscillators[osc0 + 1];
    const shimmer = fakeCtx.oscillators[osc0 + 2];
    expect(strike1.type).toBe('triangle');
    expect(strike2.type).toBe('triangle');
    expect(shimmer.type).toBe('sine');
    expect(strike1.frequency.history[0].value).toBeCloseTo(523.25, 2);
    expect(strike1.frequency.history[1].value).toBeCloseTo(516.0, 2);
    expect(strike2.frequency.history[0].value).toBeCloseTo(783.99, 2);
    expect(strike2.frequency.history[1].value).toBeCloseTo(772.0, 2);
    expect(shimmer.frequency.history[0].value).toBeCloseTo(1567.98, 2);
    expect(strike2.startedAt!).toBeGreaterThan(strike1.startedAt!);
    expect(strike1.stoppedAt!).toBeLessThanOrEqual(1.0 + 0.35 + 1e-6);
    expect(strike2.stoppedAt!).toBeLessThanOrEqual(1.0 + 0.35 + 1e-6);
    expect(shimmer.stoppedAt!).toBeLessThanOrEqual(1.0 + 0.35 + 1e-6);

    // Within 3.2s cooldown -> throttled with zero leaked nodes
    fakeCtx.currentTime = 2.5;
    expect(engine.triggerAlertCue('tower_critical', 150)).toBe(false);
    fakeCtx.currentTime = 4.15;
    expect(engine.triggerAlertCue('tower_critical', 249)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 3);

    // Past 3.2s cooldown -> rings cleanly again
    fakeCtx.currentTime = 4.25;
    expect(engine.triggerAlertCue('tower_critical', 255)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(osc0 + 6);

    // 2. altar_contested: crisp 2-voice jade-bronze blade-clash fifth (F5->E5 + C6->B5), 3.5s cooldown
    fakeCtx.currentTime = 5.0;
    const oscBeforeAltar = fakeCtx.oscillators.length;
    const noiseBeforeAltar = fakeCtx.bufferSources.length;
    expect(engine.triggerAlertCue('altar_contested', 300)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeAltar + 2);
    expect(fakeCtx.bufferSources.length).toBe(noiseBeforeAltar);

    const bladeBody = fakeCtx.oscillators[oscBeforeAltar];
    const jadeTop = fakeCtx.oscillators[oscBeforeAltar + 1];
    expect(bladeBody.type).toBe('triangle');
    expect(jadeTop.type).toBe('sine');
    expect(bladeBody.frequency.history[0].value).toBeCloseTo(698.46, 2);
    expect(bladeBody.frequency.history[1].value).toBeCloseTo(659.25, 2);
    expect(jadeTop.frequency.history[0].value).toBeCloseTo(1046.5, 2);
    expect(jadeTop.frequency.history[1].value).toBeCloseTo(987.77, 2);
    expect(jadeTop.startedAt!).toBeGreaterThan(bladeBody.startedAt!);
    expect(bladeBody.stoppedAt!).toBeLessThanOrEqual(5.0 + 0.26 + 1e-6);
    expect(jadeTop.stoppedAt!).toBeLessThanOrEqual(5.0 + 0.26 + 1e-6);

    // Every oscillator & filter frequency stays strictly below 8kHz
    for (const osc of fakeCtx.oscillators) {
      for (const rec of osc.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(20);
        expect(rec.value).toBeLessThan(8000);
      }
    }
    for (const filter of fakeCtx.filters) {
      for (const rec of filter.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(40);
        expect(rec.value).toBeLessThan(8000);
      }
    }

    // Within 3.5s cooldown -> throttled; past 3.5s -> plays again
    fakeCtx.currentTime = 7.0;
    expect(engine.triggerAlertCue('altar_contested', 420)).toBe(false);
    fakeCtx.currentTime = 8.45;
    expect(engine.triggerAlertCue('altar_contested', 507)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeAltar + 2);

    fakeCtx.currentTime = 8.55;
    expect(engine.triggerAlertCue('altar_contested', 513)).toBe(true);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeAltar + 4);

    // 3. Priority monotonicity: game_over / boss_spawned / tower_destroyed > tower_critical (84) > altar_contested (76) > UI / kill
    const gameOverPrio = planAudioCues(
      [{ type: 'game_over', tick: 10, result: 'victory', wave: 20 }],
      PLAYER_ID,
    )[0].priority;
    const bossSpawnedPrio = getAlertCuePriority('boss_spawned');
    const beaconUnderAttackPrio = getAlertCuePriority('beacon_under_attack');
    const altarCapturedPrio = getAlertCuePriority('altar_ally_captured');
    const towerDestroyedPrio = planAudioCues(
      [
        {
          type: 'tower_destroyed',
          tick: 10,
          towerId: 2,
          lane: 'mid',
          tier: 'outer',
          pos: { x: 600, y: 600 },
        },
      ],
      PLAYER_ID,
    )[0].priority;
    const towerCriticalPrio = getAlertCuePriority('tower_critical');
    const altarContestedPrio = getAlertCuePriority('altar_contested');
    const uiPreviewPrio = getAlertCuePriority('ui_volume_preview');
    const normalKillPrio = planAudioCues(
      [
        {
          type: 'kill',
          tick: 10,
          killerId: COMPANION_ID,
          victimId: 500,
          victimKind: 'minion',
          isLastHitByPlayer: false,
          goldAwarded: 0,
          xpAwarded: 15,
          pos: { x: 0, y: 0 },
        },
      ],
      PLAYER_ID,
    )[0].priority;

    expect(towerCriticalPrio).toBe(84);
    expect(altarContestedPrio).toBe(76);
    expect(gameOverPrio).toBeGreaterThan(bossSpawnedPrio);
    expect(bossSpawnedPrio).toBeGreaterThan(towerDestroyedPrio);
    expect(beaconUnderAttackPrio).toBeGreaterThan(towerCriticalPrio);
    expect(towerDestroyedPrio).toBeGreaterThan(towerCriticalPrio);
    expect(altarCapturedPrio).toBeGreaterThan(altarContestedPrio);
    expect(towerCriticalPrio).toBeGreaterThan(altarContestedPrio);
    expect(altarContestedPrio).toBeGreaterThan(uiPreviewPrio);
    expect(uiPreviewPrio).toBeGreaterThan(normalKillPrio);

    // 4. Mute, 0% volume, dispose & suspended AudioContext guards silence both cues without polluting cooldown
    const oscBeforeSilence = fakeCtx.oscillators.length;
    engine.setMuted(true);
    fakeCtx.currentTime = 13.0;
    expect(engine.triggerAlertCue('tower_critical', 780)).toBe(false);
    expect(engine.triggerAlertCue('altar_contested', 780)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeSilence);

    engine.setMuted(false);
    engine.setVolumePct(0);
    fakeCtx.currentTime = 17.0;
    expect(engine.triggerAlertCue('tower_critical', 1020)).toBe(false);
    expect(engine.triggerAlertCue('altar_contested', 1020)).toBe(false);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeSilence);

    engine.setVolumePct(100);
    engine.dispose();
    fakeCtx.currentTime = 21.0;
    expect(engine.triggerAlertCue('tower_critical', 1260)).toBe(false);
    expect(engine.triggerAlertCue('altar_contested', 1260)).toBe(false);

    const suspendedCtx = new FakeAudioContext();
    suspendedCtx.autoRunOnResume = false;
    const suspendedEngine = new SoundEngine({
      createAudioContext: () => suspendedCtx as unknown as AudioContext,
    });
    suspendedEngine.unlock();
    suspendedCtx.currentTime = 1.0;
    expect(suspendedEngine.triggerAlertCue('tower_critical', 60)).toBe(false);
    expect(suspendedEngine.triggerAlertCue('altar_contested', 60)).toBe(false);
    expect(suspendedCtx.oscillators).toHaveLength(0);
    suspendedCtx.state = 'running';
    expect(suspendedEngine.triggerAlertCue('tower_critical', 61)).toBe(true);
    expect(suspendedEngine.triggerAlertCue('altar_contested', 61)).toBe(true);
    expect(suspendedCtx.oscillators).toHaveLength(5);
    suspendedEngine.dispose();

    // 5. HARD_VOICE_CAP (14) blocks both cues under saturation while preserving critical game_over breakthrough
    const capCtx = new FakeAudioContext();
    const capEngine = new SoundEngine({
      createAudioContext: () => capCtx as unknown as AudioContext,
    });
    capEngine.unlock();
    capCtx.currentTime = 1.0;
    const fourteenFillers: readonly AlertAudioCueKind[] = [
      'boss_spawned',
      'beast_awakened',
      'beacon_under_attack',
      'hero_revived',
      'item_lifeline_proc',
      'item_unyielding_proc',
      'lane_leak',
      'sanctuary_clutch_save',
      'ironwall_r_cast',
      'ironwall_r_detonate',
      'altar_ally_captured',
      'altar_enemy_captured',
      'nightswallow_r_execute',
      'boss_crown_shatter',
    ];
    for (let i = 0; i < fourteenFillers.length; i++) {
      expect(capEngine.triggerAlertCue(fourteenFillers[i], 60 + i)).toBe(true);
    }
    capCtx.currentTime = 1.1;
    const oscAtCap = capCtx.oscillators.length;
    expect(capEngine.triggerAlertCue('tower_critical', 66)).toBe(false);
    expect(capEngine.triggerAlertCue('altar_contested', 66)).toBe(false);
    expect(capCtx.oscillators.length).toBe(oscAtCap);

    // Critical game_over still breaks through HARD_VOICE_CAP cleanly
    capEngine.processEvents([{ type: 'game_over', tick: 67, result: 'victory', wave: 20 }], PLAYER_ID);
    expect(capCtx.oscillators.length).toBeGreaterThan(oscAtCap);

    // Once active voices finish, both cues play cleanly (prior blocked calls did not pollute cooldown)
    capCtx.currentTime = 3.5;
    const oscAfterDrain = capCtx.oscillators.length;
    expect(capEngine.triggerAlertCue('tower_critical', 210)).toBe(true);
    expect(capEngine.triggerAlertCue('altar_contested', 210)).toBe(true);
    expect(capCtx.oscillators.length).toBe(oscAfterDrain + 5);
    capEngine.dispose();

    // 6. 8kHz low-sample-rate safety: zero Nyquist violations, clean node disconnect on ended
    const lowRateCtx = new FakeAudioContext(8000);
    const lowRateEngine = new SoundEngine({
      createAudioContext: () => lowRateCtx as unknown as AudioContext,
    });
    lowRateEngine.unlock();

    lowRateCtx.currentTime = 1.0;
    expect(lowRateEngine.triggerAlertCue('tower_critical', 60)).toBe(true);
    lowRateCtx.currentTime = 2.0;
    expect(lowRateEngine.triggerAlertCue('altar_contested', 120)).toBe(true);
    expect(lowRateCtx.oscillators).toHaveLength(5);
    expect(lowRateCtx.bufferSources).toHaveLength(0);

    for (const osc of lowRateCtx.oscillators) {
      expect(osc.startedAt).not.toBeNull();
      expect(osc.stoppedAt).not.toBeNull();
      expect(osc.stoppedAt!).toBeGreaterThan(osc.startedAt!);
      expect(osc.frequency.history.length).toBeGreaterThan(0);
      for (const rec of osc.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(20);
        expect(rec.value).toBeLessThanOrEqual(3800);
      }
      expect(() => osc.onended?.()).not.toThrow();
      expect(osc.disconnected).toBe(true);
    }
    expect(lowRateCtx.filters).toHaveLength(3);
    for (const filter of lowRateCtx.filters) {
      expect(filter.frequency.history.length).toBeGreaterThan(0);
      for (const rec of filter.frequency.history) {
        expect(rec.value).toBeGreaterThanOrEqual(40);
        expect(rec.value).toBeLessThanOrEqual(3600);
      }
    }

    lowRateEngine.dispose();
  });

  it('handles heavy 150-event 60Hz combat bursts with zero-alloc planner parity, non-starvation, deterministic pitch, voice cap, and clean dispose', () => {
    const burstTick = 360;
    const burst150: SimEvent[] = [];

    // 120 minion-vs-minion damage events with a unique highest-impact winner at i = 77
    for (let i = 0; i < 120; i++) {
      burst150.push(
        makeDamageEvent({
          tick: burstTick,
          sourceId: 1000 + i,
          targetId: 2000 + i,
          amount: i === 77 ? 90 : 10 + (i % 35),
        }),
      );
    }

    // 20 player damage events: 10 player-taken (prio 50) + 10 player-dealt (prio 52, max at i = 9)
    for (let i = 0; i < 10; i++) {
      burst150.push(
        makeDamageEvent({
          tick: burstTick,
          sourceId: 3000 + i,
          targetId: PLAYER_ID,
          amount: 20 + i * 5,
        }),
      );
    }
    for (let i = 0; i < 10; i++) {
      burst150.push(
        makeDamageEvent({
          tick: burstTick,
          sourceId: PLAYER_ID,
          targetId: 4000 + i,
          amount: 30 + i * 6,
        }),
      );
    }

    // 5 kills (3 non-player minion kills + 2 player last-hits)
    for (let i = 0; i < 3; i++) {
      burst150.push({
        type: 'kill',
        tick: burstTick,
        killerId: COMPANION_ID,
        victimId: 5000 + i,
        victimKind: 'minion',
        isLastHitByPlayer: false,
        goldAwarded: 0,
        xpAwarded: 15,
        pos: { x: 420, y: 320 },
      });
    }
    for (let i = 0; i < 2; i++) {
      burst150.push({
        type: 'kill',
        tick: burstTick,
        killerId: PLAYER_ID,
        victimId: 5100 + i,
        victimKind: 'minion',
        isLastHitByPlayer: true,
        goldAwarded: 24,
        xpAwarded: 30,
        pos: { x: 430, y: 320 },
      });
    }

    // 3 skill_casts (companion Q < player Q < player R) + 1 player level_up + 1 tower_destroyed
    burst150.push(
      makeSkillEvent('Q', COMPANION_ID, burstTick),
      makeSkillEvent('Q', PLAYER_ID, burstTick),
      makeSkillEvent('R', PLAYER_ID, burstTick),
      { type: 'level_up', tick: burstTick, heroId: PLAYER_ID, newLevel: 7 },
      {
        type: 'tower_destroyed',
        tick: burstTick,
        towerId: 888,
        lane: 'mid',
        tier: 'outer',
        pos: { x: 640, y: 400 },
      },
    );
    expect(burst150).toHaveLength(150);

    // 1. Pure planner top-5 parity check
    const plannedTop5 = planAudioCues(burst150, PLAYER_ID);
    expect(plannedTop5.map((c) => c.kind)).toEqual([
      'tower_destroyed',
      'level_up',
      'skill_r',
      'last_hit',
      'skill_q',
    ]);

    // 2. Damage-only 140-event subset: verify exact winner selection, deterministic pitch,
    //    and cooldown fast-skip across two independent engines
    const damageOnly = burst150.filter((e) => e.type === 'damage');
    expect(damageOnly).toHaveLength(140);
    const plannedDamage = planAudioCues(damageOnly, PLAYER_ID);
    expect(plannedDamage.map((c) => c.kind)).toEqual(['player_hit', 'unit_hit']);

    const ctxA = new FakeAudioContext();
    const engineA = new SoundEngine({
      createAudioContext: () => ctxA as unknown as AudioContext,
    });
    const ctxB = new FakeAudioContext();
    const engineB = new SoundEngine({
      createAudioContext: () => ctxB as unknown as AudioContext,
    });
    engineA.unlock();
    engineB.unlock();

    ctxA.currentTime = 1.0;
    ctxB.currentTime = 1.0;
    engineA.processEvents(damageOnly, PLAYER_ID);
    engineB.processEvents(damageOnly, PLAYER_ID);

    expect(ctxA.oscillators).toHaveLength(2);
    expect(ctxB.oscillators).toHaveLength(2);
    expect(ctxA.oscillators[0].type).toBe('triangle');
    expect(ctxA.oscillators[1].type).toBe('sine');
    expect(ctxA.oscillators[0].frequency.history[0].value).toBeCloseTo(
      190 * plannedDamage[0].pitch,
      6,
    );
    expect(ctxA.oscillators[1].frequency.history[0].value).toBeCloseTo(
      145 * plannedDamage[1].pitch,
      6,
    );
    expect(ctxB.oscillators[0].frequency.history[0].value).toBe(
      ctxA.oscillators[0].frequency.history[0].value,
    );
    expect(ctxB.oscillators[1].frequency.history[0].value).toBe(
      ctxA.oscillators[1].frequency.history[0].value,
    );

    // 16.67ms later: both player_hit (0.065s) and unit_hit (0.11s) are on cooldown -> zero synthesis
    ctxA.currentTime = 1.0 + 1 / 60;
    engineA.processEvents(damageOnly, PLAYER_ID);
    expect(ctxA.oscillators).toHaveLength(2);

    // 70ms later: player_hit off cooldown, unit_hit still on cooldown -> only player_hit plays
    ctxA.currentTime = 1.07;
    engineA.processEvents(damageOnly, PLAYER_ID);
    expect(ctxA.oscillators).toHaveLength(3);
    expect(ctxA.oscillators[2].type).toBe('triangle');
    expect(ctxA.oscillators[2].frequency.history[0].value).toBeCloseTo(
      190 * plannedDamage[0].pitch,
      6,
    );

    // 120ms later: unit_hit off cooldown (0.12 >= 0.11), player_hit on cooldown (0.05 < 0.065)
    ctxA.currentTime = 1.12;
    engineA.processEvents(damageOnly, PLAYER_ID);
    expect(ctxA.oscillators).toHaveLength(4);
    expect(ctxA.oscillators[3].type).toBe('sine');
    expect(ctxA.oscillators[3].frequency.history[0].value).toBeCloseTo(
      145 * plannedDamage[1].pitch,
      6,
    );

    engineA.dispose();
    engineB.dispose();

    // 3. Full 150-event mixed combat burst repeated across consecutive 60Hz ticks:
    //    verifies MAX_CUES_PER_FRAME (5), non-starvation when top-5 are on cooldown,
    //    SOFT_VOICE_CAP (10) compliance without cooldown pollution, and clean dispose()
    const fakeCtx = new FakeAudioContext();
    const engine = new SoundEngine({
      createAudioContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    // Frame 0 (t = 1.0): top-5 play (tower_destroyed, level_up, skill_r, last_hit, skill_q)
    fakeCtx.currentTime = 1.0;
    engine.processEvents(burst150, PLAYER_ID);
    const oscAfterFrame0 = fakeCtx.oscillators.length;
    const noiseAfterFrame0 = fakeCtx.bufferSources.length;
    expect(oscAfterFrame0).toBe(29);
    expect(noiseAfterFrame0).toBe(3);

    // Frame 1 (t = 1.0 + 1/60): top-5 are on cooldown; eligible player_hit, kill, unit_hit must NOT starve
    fakeCtx.currentTime = 1.0 + 1 / 60;
    engine.processEvents(burst150, PLAYER_ID);
    const oscAfterFrame1 = fakeCtx.oscillators.length;
    const noiseAfterFrame1 = fakeCtx.bufferSources.length;
    expect(oscAfterFrame1).toBe(oscAfterFrame0 + 3);
    expect(noiseAfterFrame1).toBe(noiseAfterFrame0 + 2);
    expect(fakeCtx.oscillators[oscAfterFrame0].type).toBe('triangle');
    expect(fakeCtx.oscillators[oscAfterFrame0].frequency.history[0].value).toBeCloseTo(
      190 * plannedDamage[0].pitch,
      6,
    );
    expect(fakeCtx.oscillators[oscAfterFrame0 + 1].type).toBe('triangle');
    expect(fakeCtx.oscillators[oscAfterFrame0 + 2].type).toBe('sine');
    expect(fakeCtx.oscillators[oscAfterFrame0 + 2].frequency.history[0].value).toBeCloseTo(
      145 * plannedDamage[1].pitch,
      6,
    );

    // Frames 2..4: all 8 distinct cue kinds (including unit_hit) are on cooldown -> zero new nodes
    for (let f = 2; f <= 4; f++) {
      fakeCtx.currentTime = 1.0 + f / 60;
      engine.processEvents(burst150, PLAYER_ID);
    }
    expect(fakeCtx.oscillators.length).toBe(oscAfterFrame1);
    expect(fakeCtx.bufferSources.length).toBe(noiseAfterFrame1);

    // Frame 5 (t = 1.0 + 5/60): last_hit (prio 70) and skill_q (prio 65) take voices 9 & 10;
    // player_hit (prio 52) is off cooldown but blocked by SOFT_VOICE_CAP (10); unit_hit is on cooldown
    fakeCtx.currentTime = 1.0 + 5 / 60;
    engine.processEvents(burst150, PLAYER_ID);
    const oscAfterFrame5 = fakeCtx.oscillators.length;
    const noiseAfterFrame5 = fakeCtx.bufferSources.length;
    expect(oscAfterFrame5).toBe(oscAfterFrame1 + 6);
    expect(noiseAfterFrame5).toBe(noiseAfterFrame1 + 1);

    // Frame 6 (t = 1.0 + 6/60): all 10 voices still active -> player_hit still capped, unit_hit on cooldown
    fakeCtx.currentTime = 1.0 + 6 / 60;
    engine.processEvents(burst150, PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(oscAfterFrame5);
    expect(fakeCtx.bufferSources.length).toBe(noiseAfterFrame5);

    // Frame 7 (t = 1.0 + 7/60): Frame 1's unit_hit & player_hit end -> 2 voice slots free;
    // unpolluted player_hit + off-cooldown kill play while unit_hit (0.10s < 0.11s) remains throttled
    fakeCtx.currentTime = 1.0 + 7 / 60;
    engine.processEvents(burst150, PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(oscAfterFrame5 + 2);
    expect(fakeCtx.bufferSources.length).toBe(noiseAfterFrame5 + 2);
    expect(fakeCtx.oscillators[oscAfterFrame5].frequency.history[0].value).toBeCloseTo(
      190 * plannedDamage[0].pitch,
      6,
    );

    // Continue sustained 60Hz burst through Frame 14 (2,250 raw events total) -> stays bounded
    for (let f = 8; f <= 14; f++) {
      fakeCtx.currentTime = 1.0 + f / 60;
      engine.processEvents(burst150, PLAYER_ID);
    }
    expect(fakeCtx.oscillators.length).toBeLessThan(80);

    // Clean teardown: dispose clears scratch/state and subsequent processEvents are safe no-ops
    const oscBeforeDispose = fakeCtx.oscillators.length;
    const noiseBeforeDispose = fakeCtx.bufferSources.length;
    engine.dispose();
    expect(() => engine.dispose()).not.toThrow();

    fakeCtx.currentTime = 10.0;
    engine.processEvents(burst150, PLAYER_ID);
    expect(fakeCtx.oscillators.length).toBe(oscBeforeDispose);
    expect(fakeCtx.bufferSources.length).toBe(noiseBeforeDispose);
  });

  it('syncHeroZoneAudio handles 60 concurrent zones with O(Z) staggered expiry pruning and ID reuse re-triggering', () => {
    const seen = new Set<number>();
    const dispatched: Array<{ kind: AlertAudioCueKind; tick: number }> = [];
    const stubEngine: Pick<SoundEngine, 'triggerAlertCue'> = {
      triggerAlertCue(kind: AlertAudioCueKind, tick = 0): boolean {
        dispatched.push({ kind, tick });
        return true;
      },
    };

    const makeZone = (
      id: number,
      label: string,
      remainingTicks: number,
      sourceId = PLAYER_ID,
    ): ZoneEffectState => ({
      id,
      team: 'ally',
      sourceId,
      pos: { x: 500 + (id % 10) * 12, y: 620 },
      radius: 64,
      remainingTicks,
      totalTicks: 20,
      color: 0xfde68a,
      isDangerToPlayer: false,
      label,
    });

    // 60 concurrent recognized zones across 3 staggered lifetime cohorts + 2 non-audio zones
    const zones: ZoneEffectState[] = [];
    for (let id = 1; id <= 20; id++) {
      zones.push(makeZone(id, '长明抵挡', 2));
    }
    for (let id = 21; id <= 40; id++) {
      zones.push(makeZone(id, '贯风穿刺', 4));
    }
    for (let id = 41; id <= 60; id++) {
      zones.push(makeZone(id, '千钧震波', 6));
    }
    zones.push(makeZone(901, '普通结界', 10), makeZone(902, '未知光环', 10));

    // Tick 100: all 60 recognized zones registered once; each distinct cue fires exactly once
    expect(syncHeroZoneAudio(zones, 100, seen, stubEngine)).toBeNull();
    expect(seen.size).toBe(60);
    expect(seen.has(901)).toBe(false);
    expect(seen.has(902)).toBe(false);
    expect(dispatched).toEqual([
      { kind: 'windplume_pierce_shot', tick: 100 },
      { kind: 'sanctuary_deflect', tick: 100 },
      { kind: 'ironwall_r_tremor', tick: 100 },
    ]);

    // Tick 101: all 60 still active (remainingTicks > 0) -> zero duplicate dispatches, all 60 retained
    for (let i = 0; i < zones.length; i++) {
      zones[i].remainingTicks -= 1;
    }
    expect(syncHeroZoneAudio(zones, 101, seen, stubEngine)).toBeNull();
    expect(dispatched).toHaveLength(3);
    expect(seen.size).toBe(60);

    // Tick 102: cohort 1 (IDs 1..20) reaches remainingTicks = 0 in-place -> pruned cleanly
    for (let i = 0; i < zones.length; i++) {
      zones[i].remainingTicks -= 1;
    }
    expect(syncHeroZoneAudio(zones, 102, seen, stubEngine)).toBeNull();
    expect(dispatched).toHaveLength(3);
    expect(seen.size).toBe(40);
    for (let id = 1; id <= 20; id++) {
      expect(seen.has(id)).toBe(false);
    }
    for (let id = 21; id <= 60; id++) {
      expect(seen.has(id)).toBe(true);
    }

    // Tick 103: cohort 2 (IDs 21..40) removed while cohort 3 (41..60) persists, and expired
    // IDs 1 & 5 are reused for fresh active zones -> pruned IDs re-trigger cleanly!
    const nextZones: ZoneEffectState[] = [];
    for (let id = 41; id <= 60; id++) {
      nextZones.push(makeZone(id, '千钧震波', 3));
    }
    nextZones.push(
      makeZone(1, '长明抵挡', 10),
      makeZone(5, '长明绽放', 10),
    );
    expect(syncHeroZoneAudio(nextZones, 103, seen, stubEngine)).toBeNull();
    expect(seen.size).toBe(22);
    for (let id = 21; id <= 40; id++) {
      expect(seen.has(id)).toBe(false);
    }
    expect(seen.has(1)).toBe(true);
    expect(seen.has(5)).toBe(true);
    expect(dispatched.slice(3)).toEqual([
      { kind: 'sanctuary_bloom', tick: 103 },
      { kind: 'sanctuary_deflect', tick: 103 },
    ]);

    // Tick 104: reused IDs 1 & 5 still active -> must NOT re-trigger
    expect(syncHeroZoneAudio(nextZones, 104, seen, stubEngine)).toBeNull();
    expect(dispatched).toHaveLength(5);
    expect(seen.size).toBe(22);

    // Tick 105: all remaining zones expire -> seenZoneIds fully emptied
    expect(syncHeroZoneAudio([], 105, seen, stubEngine)).toBeNull();
    expect(seen.size).toBe(0);
    expect(dispatched).toHaveLength(5);

    // Tick 106: reusing previously expired ID 41 via syncSanctuaryZoneAudio alias re-triggers cleanly
    expect(
      syncSanctuaryZoneAudio([makeZone(41, '千钧震波', 8)], 106, seen, stubEngine),
    ).toBeNull();
    expect(seen.size).toBe(1);
    expect(seen.has(41)).toBe(true);
    expect(dispatched).toHaveLength(6);
    expect(dispatched[5]).toEqual({ kind: 'ironwall_r_tremor', tick: 106 });

    // Tick 107: expiry via remainingTicks = 0 clears final ID
    expect(
      syncSanctuaryZoneAudio([makeZone(41, '千钧震波', 0)], 107, seen, stubEngine),
    ).toBeNull();
    expect(seen.size).toBe(0);
  });
});
