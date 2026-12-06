import { describe, expect, it, vi } from 'vitest';
import { SIM_TICK_RATE } from '../sim/contracts.ts';
import { computeWorldDigest } from '../sim/core/replay.ts';
import { SimWorld } from '../sim/core/world.ts';
import { createHeroSystem } from '../sim/heroes/hooks.ts';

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

import { PauseOverlay } from './pauseOverlay.ts';
import { M0Hud } from './m0Hud.ts';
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
  disabled = false;
  value = '';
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
}

function withFakeDom<T>(
  fn: (ctx: {
    head: FakeElement;
    body: FakeElement;
    doc: Record<string, unknown>;
    clearedTimers: number[];
  }) => T,
): T {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const clearedTimers: number[] = [];
  let nextTimerId = 101;
  const origDocument = (globalThis as Record<string, unknown>).document;
  const origWindow = (globalThis as Record<string, unknown>).window;
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const doc: Record<string, unknown> = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => text,
    getElementById: (id: string) =>
      head.findFirst((el) => el.id === id) ?? body.findFirst((el) => el.id === id),
    execCommand: () => true,
  };
  (globalThis as Record<string, unknown>).document = doc;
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
  Object.defineProperty(globalThis, 'navigator', {
    value: {},
    configurable: true,
    writable: true,
  });

  try {
    return fn({ head, body, doc, clearedTimers });
  } finally {
    if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = origDocument;
    if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = origWindow;
    if (origNavigatorDesc) Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
    else delete (globalThis as Record<string, unknown>).navigator;
  }
}

describe('In-Match Tactical Pause Overlay (pauseOverlay)', () => {
  it('renders match meta, toggles Daily Challenge same-seed hiding, copies seed safely, and cleans timers/styles on destroy', () => {
    withFakeDom(({ head, body, doc, clearedTimers }) => {
      const events: string[] = [];
      const volumeUpdates: number[] = [];
      const overlay = new PauseOverlay(
        {
          onResume: () => events.push('resume'),
          onRestart: () => events.push('restart'),
          onRetrySameSeed: () => events.push('retrySame'),
          onChangeSquad: () => events.push('changeSquad'),
          onToggleMute: () => events.push('mute'),
          onVolumeChange: (pct) => volumeUpdates.push(pct),
        },
        { container: body as unknown as HTMLElement },
      );

      expect(overlay.isOpen()).toBe(false);
      overlay.setOpen(true, {
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        difficulty: 'hard',
        phase: 'wave',
        wave: 8,
        maxWaves: 20,
        durationSec: 312,
        seed: 20261209,
        dailyChallengeDateKey: null,
      });
      expect(overlay.isOpen()).toBe(true);

      const meta = body.findFirst((el) => el.dataset.testid === 'pause-meta-text')!;
      expect(meta.textContent).toContain('双翼星坛');
      expect(meta.textContent).toContain('困难难度');
      expect(meta.textContent).toContain('第 8/20 波');
      expect(meta.textContent).toContain('05:12');
      expect(meta.textContent).toContain('#20261209');

      const retrySameBtn = body.findFirst((el) => el.dataset.testid === 'pause-retry-same-seed')!;
      expect(retrySameBtn.classList.contains('is-hidden')).toBe(false);

      // Copy seed respects execCommand false vs true and removes temporary textarea cleanly
      const copyBtn = body.findFirst((el) => el.dataset.testid === 'pause-copy-seed')!;
      doc.execCommand = () => false;
      copyBtn.dispatch('click');
      expect(copyBtn.textContent).toBe('复制种子');
      expect(body.findFirst((el) => el.tagName === 'TEXTAREA')).toBeNull();

      doc.execCommand = () => true;
      copyBtn.dispatch('click');
      expect(copyBtn.textContent).toBe('已复制 ✓');
      expect(copyBtn.classList.contains('is-copied')).toBe(true);
      expect(body.findFirst((el) => el.tagName === 'TEXTAREA')).toBeNull();

      // Action buttons & backdrop click
      body.findFirst((el) => el.dataset.testid === 'pause-resume')!.dispatch('click');
      retrySameBtn.dispatch('click');
      body.findFirst((el) => el.dataset.testid === 'pause-restart')!.dispatch('click');
      body.findFirst((el) => el.dataset.testid === 'pause-change-squad')!.dispatch('click');
      body.findFirst((el) => el.dataset.testid === 'pause-toggle-mute')!.dispatch('click');
      const backdrop = body.findFirst((el) => el.dataset.testid === 'pause-overlay-backdrop')!;
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(events).toEqual(['resume', 'retrySame', 'restart', 'changeSquad', 'mute', 'resume']);

      // Daily challenge snapshot hides redundant same-seed button
      overlay.setOpen(true, {
        mode: 'standard_three_lane',
        mapId: 'three_lane',
        difficulty: 'normal',
        phase: 'prep',
        wave: 2,
        maxWaves: 20,
        durationSec: 45,
        seed: 544969054,
        dailyChallengeDateKey: '2026-12-01',
      });
      expect(retrySameBtn.classList.contains('is-hidden')).toBe(true);
      expect(meta.textContent).toContain('每日 2026-12-01');

      // Copy again, adjust volume slider, mute readout, then destroy -> clears active timer & style
      copyBtn.dispatch('click');
      const slider = body.findFirst((el) => el.dataset.testid === 'pause-volume-slider')!;
      const volVal = body.findFirst((el) => el.dataset.testid === 'pause-volume-value')!;
      slider.value = '65';
      slider.dispatch('input');
      expect(volumeUpdates).toEqual([65]);
      expect(volVal.textContent).toBe('65%');
      expect(volVal.classList.contains('is-muted')).toBe(false);

      overlay.setMuted(true);
      expect(body.findFirst((el) => el.dataset.testid === 'pause-toggle-mute')!.textContent).toBe(
        '音效关 M',
      );
      expect(volVal.textContent).toBe('已静音');
      expect(volVal.classList.contains('is-muted')).toBe(true);
      const keybindsSec = body.findFirst((el) => el.dataset.testid === 'pause-keybinds')!;
      const keybindsGrid = keybindsSec.children[1]!;
      expect(keybindsGrid.children).toHaveLength(10);
      const keyLabels = keybindsGrid.children.map((row) => row.children[0]?.textContent ?? '');
      expect(keyLabels).toContain('F1 / F2 / F3');
      expect(keyLabels).toContain('H');
      overlay.destroy();
      expect(clearedTimers.length).toBeGreaterThan(0);
      expect(head.findFirst((el) => el.id === 'beaconlanes-pause-overlay-style')).toBeNull();
    });
  });

  it('freezes SimWorld with zero replay drift while paused, enforces Esc precedence (Camp -> Scoreboard -> Pause -> Resume), and syncs HUD button', () => {
    const buildBattle = () => {
      const heroSys = createHeroSystem();
      return new SimWorld({
        seed: 20261221,
        mode: 'standard_three_lane',
        mapId: 'twin_altar',
        heroIds: ['duskbell', 'ironwall', 'starspark'],
        companionLanes: ['left', 'right'],
        hooks: heroSys.hooks,
      });
    };

    // Baseline unpaused reference run: 30 ticks of wave 1
    const baselineWorld = buildBattle();
    baselineWorld.enqueueCommand({ type: 'start_wave_early' });
    for (let i = 0; i < 30; i++) {
      baselineWorld.step();
    }
    const expectedDigest = computeWorldDigest(baselineWorld.getReadOnlyWorldView());

    // Live BattleScene run that pauses mid-wave for 60 frames, tries WASD/Q/Space/Tab, then resumes
    withFakeDom(({ body }) => {
      const world = buildBattle();
      world.enqueueCommand({ type: 'start_wave_early' });

      const scene = new BattleScene();
      const internal = scene as unknown as Record<string, unknown>;
      const kbListeners = new Map<string, Array<(ev: unknown) => void>>();
      const keyMap = new Map<number, { isDown: boolean }>();
      const getKey = (code: number) => {
        let entry = keyMap.get(code);
        if (!entry) {
          entry = { isDown: false };
          keyMap.set(code, entry);
        }
        return entry;
      };

      let campOpen = false;
      let sbOpen = false;
      let muted = false;
      const hud = new M0Hud(
        {
          onCastSkill: () => {},
          onStartWaveEarly: () => {},
          onRepairTower: () => {},
          onToggleCamp: () => {},
          onToggleScoreboard: () => {},
          onTogglePause: () => {
            (internal.togglePause as () => void).call(scene);
          },
          onToggleMute: () => {
            (internal.toggleMute as () => void).call(scene);
          },
          onRestart: () => {},
        },
        { container: body as unknown as HTMLElement },
      );
      const pauseOverlay = new PauseOverlay(
        {
          onResume: () => {
            (internal.setPaused as (p: boolean) => void).call(scene, false);
          },
          onRestart: () => {},
          onToggleMute: () => {
            (internal.toggleMute as () => void).call(scene);
          },
        },
        { container: body as unknown as HTMLElement },
      );

      internal.cleanedUp = false;
      internal.paused = false;
      internal.currentMode = 'standard_three_lane';
      internal.currentMapId = 'twin_altar';
      internal.currentDifficulty = 'normal';
      internal.dailyChallengeDateKey = null;
      internal.world = world;
      internal.latestView = world.getReadOnlyWorldView();
      internal.accumulator = 0;
      internal.hud = hud;
      internal.pauseOverlay = pauseOverlay;
      internal.soundEngine = {
        unlock: () => {},
        isMuted: () => muted,
        setMuted: (m: boolean) => {
          muted = m;
        },
        processEvents: () => {},
        dispose: () => {},
      };
      internal.battlefieldRenderer = { render: () => {}, reset: () => {}, destroy: () => {} };
      internal.prepCamp = {
        isOpen: () => campOpen,
        setOpen: (v: boolean) => {
          campOpen = v;
        },
        toggle: () => {
          campOpen = !campOpen;
        },
        update: () => {},
        reset: () => {
          campOpen = false;
        },
        destroy: () => {},
      };
      internal.liveScoreboard = {
        isOpen: () => sbOpen,
        setOpen: (v: boolean) => {
          sbOpen = v;
        },
        toggle: () => {
          sbOpen = !sbOpen;
        },
        needsRefresh: () => false,
        update: () => {},
        reset: () => {
          sbOpen = false;
        },
        destroy: () => {},
      };
      internal.cameras = {
        main: { width: 1280, height: 720, scrollX: 0, scrollY: 0, zoomX: 1, zoomY: 1, centerOn: () => {} },
      };
      internal.input = {
        activePointer: { x: 640, y: 360 },
        mouse: { disableContextMenu: () => {} },
        on: () => {},
        off: () => {},
        keyboard: {
          addCapture: () => {},
          removeCapture: () => {},
          addKey: (code: number) => getKey(code),
          on: (ev: string, fn: (e: unknown) => void) => {
            const list = kbListeners.get(ev) ?? [];
            list.push(fn.bind(scene));
            kbListeners.set(ev, list);
          },
          off: () => {},
        },
      };
      internal.scale = { off: () => {} };

      (internal.bindInputs as () => void).call(scene);

      const fireKey = (code: string) => {
        const ev = {
          code,
          repeat: false,
          ctrlKey: false,
          altKey: false,
          metaKey: false,
          shiftKey: false,
          preventDefault: () => {},
        };
        for (const fn of kbListeners.get('keydown') ?? []) fn(ev);
      };

      // Step first 15 ticks unpaused
      for (let i = 0; i < 15; i++) {
        scene.update(0, 1000 / SIM_TICK_RATE + 0.05);
      }
      expect(world.getReadOnlyWorldView().tick).toBe(15);

      // Esc precedence: Camp -> Scoreboard -> Pause -> Resume
      campOpen = true;
      fireKey('Escape');
      expect(campOpen).toBe(false);
      expect(pauseOverlay.isOpen()).toBe(false);

      sbOpen = true;
      fireKey('Escape');
      expect(sbOpen).toBe(false);
      expect(pauseOverlay.isOpen()).toBe(false);

      // Pressing Esc with neither overlay open pauses cleanly
      fireKey('Escape');
      expect(pauseOverlay.isOpen()).toBe(true);
      const pauseBtn = body.findFirst((el) => el.dataset.testid === 'hud-pause-btn')!;
      expect(pauseBtn.textContent).toBe('继续 Esc');

      // While paused: 60 frames + WASD + Tab + Q + Space advance ZERO sim ticks and open NO overlays
      getKey(87).isDown = true;
      fireKey('Tab');
      fireKey('KeyQ');
      fireKey('Space');
      for (let i = 0; i < 60; i++) {
        scene.update(0, 16.7);
      }
      expect(world.getReadOnlyWorldView().tick).toBe(15);
      expect(sbOpen).toBe(false);
      getKey(87).isDown = false;

      // M key still toggles mute cleanly while paused, and dragging volume slider >0 auto-unmutes & previews loudness
      const alertCues: string[] = [];
      let volumePct = 100;
      (internal.soundEngine as Record<string, unknown>).setVolumePct = (pct: number) => {
        volumePct = Math.round(Math.max(0, Math.min(100, pct)));
      };
      (internal.soundEngine as Record<string, unknown>).getVolumePct = () => volumePct;
      (internal.soundEngine as Record<string, unknown>).triggerAlertCue = (kind: string) => {
        alertCues.push(kind);
        return true;
      };

      fireKey('KeyM');
      expect(muted).toBe(true);
      expect(alertCues).toEqual([]);

      (internal.setAudioVolumePct as (pct: number) => void).call(scene, 70);
      expect(volumePct).toBe(70);
      expect(muted).toBe(false);
      expect(alertCues).toEqual(['ui_volume_preview']);

      // Repeated unchanged volumePct while unmuted skips duplicate preview; dragging to 0% stays silent
      (internal.setAudioVolumePct as (pct: number) => void).call(scene, 70);
      expect(alertCues).toEqual(['ui_volume_preview']);
      (internal.setAudioVolumePct as (pct: number) => void).call(scene, 0);
      expect(volumePct).toBe(0);
      expect(alertCues).toEqual(['ui_volume_preview']);

      // Unmuting at 0% emits no preview, while unmuting at >0% confirms sound restoration with one preview chime
      fireKey('KeyM');
      expect(muted).toBe(true);
      fireKey('KeyM');
      expect(muted).toBe(false);
      expect(alertCues).toEqual(['ui_volume_preview']);

      (internal.setAudioVolumePct as (pct: number) => void).call(scene, 65);
      expect(alertCues).toEqual(['ui_volume_preview', 'ui_volume_preview']);
      fireKey('KeyM');
      expect(muted).toBe(true);
      fireKey('KeyM');
      expect(muted).toBe(false);
      expect(alertCues).toEqual(['ui_volume_preview', 'ui_volume_preview', 'ui_volume_preview']);

      // P key resumes cleanly and remaining 15 ticks match unpaused baseline digest bit-for-bit!
      fireKey('KeyP');
      expect(pauseOverlay.isOpen()).toBe(false);
      expect(pauseBtn.textContent).toBe('暂停 Esc');

      for (let i = 0; i < 15; i++) {
        scene.update(0, 1000 / SIM_TICK_RATE + 0.05);
      }
      expect(world.getReadOnlyWorldView().tick).toBe(30);
      expect(computeWorldDigest(world.getReadOnlyWorldView())).toBe(expectedDigest);

      (internal.cleanup as () => void).call(scene);
    });
  });

  it('[Render-Audit #2] prevents dragging volume slider/card out to backdrop or dragging backdrop into card from accidentally resuming match', () => {
    withFakeDom(({ body }) => {
      let resumeCalls = 0;
      const overlay = new PauseOverlay(
        {
          onResume: () => {
            resumeCalls += 1;
          },
          onRestart: () => {},
          onToggleMute: () => {},
          onVolumeChange: () => {},
        },
        { container: body as unknown as HTMLElement },
      );
      const snap = {
        mode: 'standard_three_lane' as const,
        mapId: 'three_lane' as const,
        difficulty: 'normal' as const,
        phase: 'wave' as const,
        wave: 4,
        maxWaves: 20,
        durationSec: 120,
        seed: 20261298,
        dailyChallengeDateKey: null,
      };
      overlay.setOpen(true, snap);
      const backdrop = body.findFirst((el) => el.dataset.testid === 'pause-overlay-backdrop')!;
      const card = body.findFirst((el) => el.dataset.testid === 'pause-overlay-card')!;
      const slider = body.findFirst((el) => el.dataset.testid === 'pause-volume-slider')!;
      expect(slider).not.toBeNull();

      // 1) Even after a stale backdrop pointerdown (e.g., dragged outside viewport), pressing slider/card clears it -> drag-out MUST NOT resume!
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      card.dispatch('pointerdown', { target: slider, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(resumeCalls).toBe(0);

      // 2) Drag from backdrop into card -> synthesized click on backdrop MUST NOT resume!
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: card, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(resumeCalls).toBe(0);

      // 3) Secondary (right-click) button on backdrop MUST NOT resume!
      backdrop.dispatch('pointerdown', { target: backdrop, button: 2, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 2 });
      backdrop.dispatch('click', { target: backdrop });
      expect(resumeCalls).toBe(0);

      // 4) pointercancel and lifecycle reset()/setOpen(false) clear pending backdrop press
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointercancel', { target: backdrop });
      backdrop.dispatch('click', { target: backdrop });
      expect(resumeCalls).toBe(0);

      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      overlay.reset();
      overlay.setOpen(true, snap);
      backdrop.dispatch('click', { target: backdrop });
      expect(resumeCalls).toBe(0);

      // 5) Clean primary click starting AND ending on backdrop resumes once
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(resumeCalls).toBe(1);

      // 6) destroy() removes all backdrop pointer/click listeners cleanly
      overlay.destroy();
      for (const evt of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
        expect(backdrop.listeners.get(evt)?.size ?? 0).toBe(0);
      }
    });
  });
});
