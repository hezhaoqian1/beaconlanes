import { describe, expect, it } from 'vitest';
import { getHeroBuildPaths, HERO_LIST, HERO_MAP } from '../data/heroes.ts';
import { SIM_TICK_RATE, type BattlefieldDoctrineId } from '../sim/contracts.ts';
import {
  DoctrineChooserOverlay,
  findSynergyBuildPathForDoctrine,
  type DoctrineChooserTiming,
} from './doctrineChooserOverlay.ts';

class FakeClassList {
  private readonly set = new Set<string>();
  sync(raw: string): void {
    this.set.clear();
    for (const token of raw.split(/\s+/)) {
      if (token) this.set.add(token);
    }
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
  readonly styleProps: Record<string, string> = {};
  readonly style = {
    setProperty: (k: string, v: string): void => {
      this.styleProps[k] = v;
    },
  };
  readonly classList = new FakeClassList();
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  textContentWrites = 0;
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
    this.textContentWrites += 1;
    this._textContent = val;
    if (val === '') {
      for (const c of this.children) c.parentNode = null;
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

function withFakeDom<T>(fn: (ctx: { head: FakeElement; body: FakeElement }) => T): T {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const origDocument = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) =>
      head.findFirst((el) => el.id === id) ?? body.findFirst((el) => el.id === id),
  };
  try {
    return fn({ head, body });
  } finally {
    if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = origDocument;
  }
}

describe('DoctrineChooserOverlay', () => {
  it('auto-opens once on W6 offer, supports click & 1/2/3 selection, defer/reopen, W11 active footer, and clean destroy', () => {
    withFakeDom(({ head, body }) => {
      const picked: BattlefieldDoctrineId[] = [];
      const openStates: boolean[] = [];
      const overlay = new DoctrineChooserOverlay({
        onSelectDoctrine: (id) => picked.push(id),
        onOpenChange: (open) => openStates.push(open),
      });

      expect(overlay.isOpen()).toBe(false);
      expect(head.findFirst((el) => el.id === 'beaconlanes-doctrine-chooser-style')).not.toBeNull();

      // W6 offer auto-opens once
      const w6State = {
        active: [] as BattlefieldDoctrineId[],
        pendingOffer: {
          wave: 6,
          options: ['rapid_turrets', 'quartermaster_rebate', 'ult_aftershock'] as BattlefieldDoctrineId[],
        },
      };
      overlay.sync(w6State, true);
      expect(overlay.isOpen()).toBe(true);
      expect(overlay.hasPendingOffer()).toBe(true);

      const cards = body.findAll((el) => (el.dataset.testid ?? '').startsWith('doctrine-option-'));
      expect(cards).toHaveLength(3);
      expect(cards[0].dataset.doctrineId).toBe('rapid_turrets');
      expect(cards[1].dataset.doctrineId).toBe('quartermaster_rebate');
      expect(cards[2].dataset.doctrineId).toBe('ult_aftershock');

      // Deferring closes panel without clearing offer; subsequent sync for same wave does NOT re-auto-open
      const deferBtn = body.findFirst((el) => el.dataset.testid === 'doctrine-defer-btn')!;
      deferBtn.dispatch('click');
      expect(overlay.isOpen()).toBe(false);
      overlay.sync(w6State, true);
      expect(overlay.isOpen()).toBe(false);

      // Reopen manually and pick option index 1 via keyboard shortcut
      overlay.setOpen(true);
      expect(overlay.isOpen()).toBe(true);
      expect(overlay.selectByIndex(1)).toBe(true);
      expect(picked).toEqual(['quartermaster_rebate']);
      expect(overlay.isOpen()).toBe(false);

      // Sync cleared pendingOffer -> no pending offer
      overlay.sync({ active: ['quartermaster_rebate'], pendingOffer: null }, true);
      expect(overlay.hasPendingOffer()).toBe(false);

      // W11 offer auto-opens again and renders active W6 doctrine badge in footer
      overlay.sync(
        {
          active: ['quartermaster_rebate'],
          pendingOffer: {
            wave: 11,
            options: ['beacon_resonance', 'bounty_warrant', 'woodland_ambush'],
          },
        },
        true,
      );
      expect(overlay.isOpen()).toBe(true);
      const activePills = body.findAll((el) => el.className === 'bl-doc-active-pill');
      expect(activePills).toHaveLength(1);
      expect(activePills[0].textContent).toContain('军需返利');

      // Click card 2 directly
      const card2 = body.findFirst((el) => el.dataset.testid === 'doctrine-option-2')!;
      card2.dispatch('click');
      expect(picked).toEqual(['quartermaster_rebate', 'woodland_ambush']);
      expect(overlay.isOpen()).toBe(false);
      expect(openStates.length).toBeGreaterThan(0);

      // Clean destroy removes backdrop & style tag
      overlay.destroy();
      expect(body.findFirst((el) => el.dataset.testid === 'doctrine-chooser-backdrop')).toBeNull();
      expect(head.findFirst((el) => el.id === 'beaconlanes-doctrine-chooser-style')).toBeNull();
    });
  });

  it('surfaces hero build-path synergy badges on matching W6/W11 doctrine cards and keeps zero badges when heroId is omitted', () => {
    // Pure helper verifies all 8 canonical heroes' disjoint synergyDoctrines resolve cleanly
    for (const hero of HERO_LIST) {
      const paths = getHeroBuildPaths(hero);
      expect(paths.length).toBeGreaterThanOrEqual(2);
      for (const p of paths) {
        expect(p.synergyDoctrines && p.synergyDoctrines.length > 0).toBe(true);
        for (const docId of p.synergyDoctrines!) {
          const match = findSynergyBuildPathForDoctrine(hero.id, docId);
          expect(match).not.toBeNull();
          expect(match!.pathId).toBe(p.id);
          expect(match!.pathName).toBe(p.name);
        }
      }
    }
    expect(findSynergyBuildPathForDoctrine(null, 'rapid_turrets')).toBeNull();
    expect(findSynergyBuildPathForDoctrine(undefined, 'rapid_turrets')).toBeNull();
    expect(findSynergyBuildPathForDoctrine('unknown_hero', 'rapid_turrets')).toBeNull();
    expect(findSynergyBuildPathForDoctrine('toString', 'rapid_turrets')).toBeNull();

    // DOM rendering: pick a real Route A synergy, Route B synergy, and non-synergy doctrine for Wayweaver
    const wwPaths = getHeroBuildPaths('wayweaver');
    const routeADoc = wwPaths[0].synergyDoctrines![0];
    const routeBDoc = wwPaths[1].synergyDoctrines![0];
    const allDocs: BattlefieldDoctrineId[] = [
      'fortify_craft',
      'rapid_turrets',
      'beacon_resonance',
      'bounty_warrant',
      'grove_hunter',
      'quartermaster_rebate',
      'woodland_ambush',
      'ult_aftershock',
      'companion_protocol',
    ];
    const wwSynSet = new Set([
      ...(wwPaths[0].synergyDoctrines ?? []),
      ...(wwPaths[1].synergyDoctrines ?? []),
    ]);
    const neutralDoc = allDocs.find((d) => !wwSynSet.has(d))!;

    withFakeDom(({ body }) => {
      const overlay = new DoctrineChooserOverlay({ onSelectDoctrine: () => {} });
      const offer = {
        active: [] as BattlefieldDoctrineId[],
        pendingOffer: {
          wave: 6,
          options: [routeADoc, routeBDoc, neutralDoc] as BattlefieldDoctrineId[],
        },
      };

      // Omitting heroId keeps backward-compatible zero synergy badges
      overlay.sync(offer, true);
      expect(
        body.findAll((el) => (el.dataset.testid ?? '').startsWith('doctrine-synergy-')),
      ).toHaveLength(0);

      // Passing 'wayweaver' re-renders matching Route A & Route B badges and leaves neutral card unadorned
      overlay.sync(offer, false, 'wayweaver');
      const syn0 = body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-0');
      const syn1 = body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-1');
      const syn2 = body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-2');
      expect(syn0).not.toBeNull();
      expect(syn0!.dataset.buildPathId).toBe(wwPaths[0].id);
      expect(syn0!.textContent).toContain(`契合「${wwPaths[0].name}」`);
      expect(syn1).not.toBeNull();
      expect(syn1!.dataset.buildPathId).toBe(wwPaths[1].id);
      expect(syn1!.textContent).toContain(`契合「${wwPaths[1].name}」`);
      expect(syn2).toBeNull();

      const card0 = body.findFirst((el) => el.dataset.testid === 'doctrine-option-0')!;
      const card1 = body.findFirst((el) => el.dataset.testid === 'doctrine-option-1')!;
      const card2 = body.findFirst((el) => el.dataset.testid === 'doctrine-option-2')!;
      expect(card0.classList.contains('is-synergy')).toBe(true);
      expect(card1.classList.contains('is-synergy')).toBe(true);
      expect(card2.classList.contains('is-synergy')).toBe(false);
      expect(syn0!.dataset.synergyMatch).toBe('default');
      expect(syn0!.styleProps['--syn-accent']).toBeTruthy();

      // Selecting Route A highlights Route A card as 'active' and Route B card as 'alternate'
      overlay.sync(offer, false, 'wayweaver', wwPaths[0].id);
      const activeSyn0 = body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-0')!;
      const altSyn1 = body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-1')!;
      expect(activeSyn0.dataset.synergyMatch).toBe('active');
      expect(activeSyn0.textContent).toContain(`契合当前「${wwPaths[0].name}」`);
      expect(altSyn1.dataset.synergyMatch).toBe('alternate');
      expect(altSyn1.textContent).toContain(`备选转向「${wwPaths[1].name}」`);
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-option-0')!.classList.contains('is-active-path'),
      ).toBe(true);
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-option-1')!.classList.contains('is-active-path'),
      ).toBe(false);

      // Switching Camp selection to Route B flips active/alternate highlights cleanly in place
      overlay.sync(offer, false, 'wayweaver', wwPaths[1].id);
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-0')!.dataset.synergyMatch,
      ).toBe('alternate');
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-1')!.dataset.synergyMatch,
      ).toBe('active');

      // Stale path ID from another hero falls back safely to 'default' (never mislabels as alternate)
      overlay.sync(offer, false, 'wayweaver', 'tidebreaker_fortress');
      expect(
        body.findFirst((el) => el.dataset.testid === 'doctrine-synergy-0')!.dataset.synergyMatch,
      ).toBe('default');

      overlay.destroy();
    });
  });

  it('updates live prep countdown pill in place at 60Hz without rebuilding cards, toggles urgent/wave/hidden states cleanly, and keeps zero backdrop-filter or danger red', () => {
    withFakeDom(({ head, body }) => {
      const overlay = new DoctrineChooserOverlay({ onSelectDoctrine: () => {} });
      const styleEl = head.findFirst((el) => el.id === 'beaconlanes-doctrine-chooser-style')!;
      expect(styleEl).not.toBeNull();
      expect(styleEl.textContent).not.toMatch(/backdrop-filter/i);
      expect(styleEl.textContent).not.toMatch(/#ff3b5c|255,\s*59,\s*92/i);

      const offer = {
        active: [] as BattlefieldDoctrineId[],
        pendingOffer: {
          wave: 6,
          options: ['rapid_turrets', 'quartermaster_rebate', 'ult_aftershock'] as BattlefieldDoctrineId[],
        },
      };
      const timingPill = body.findFirst((el) => el.dataset.testid === 'doctrine-timing-pill')!;
      expect(timingPill).not.toBeNull();
      expect(timingPill.classList.contains('is-hidden')).toBe(true);

      // Omitting timing keeps pill hidden cleanly (backward compatible)
      overlay.sync(offer, true, 'wayweaver');
      expect(timingPill.classList.contains('is-hidden')).toBe(true);
      expect(timingPill.textContent).toBe('');

      const initialCards = body.findAll((el) => (el.dataset.testid ?? '').startsWith('doctrine-option-'));
      expect(initialCards).toHaveLength(3);

      // Prep 6s (> 5s): visible, not urgent, not wave
      const syncAt = (timing?: DoctrineChooserTiming | null): void => {
        overlay.sync(offer, false, 'wayweaver', undefined, timing);
      };
      syncAt({ phase: 'prep', phaseRemainingTicks: 6 * SIM_TICK_RATE });
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      expect(timingPill.classList.contains('is-urgent')).toBe(false);
      expect(timingPill.classList.contains('is-wave')).toBe(false);
      expect(timingPill.textContent).toBe('备战 6s');
      const writesAt6s = timingPill.textContentWrites;

      // 59 sub-second ticks (359 -> 301) within 6s band perform zero DOM text writes & zero card rebuilds
      for (let ticks = 6 * SIM_TICK_RATE - 1; ticks >= 5 * SIM_TICK_RATE + 1; ticks--) {
        syncAt({ phase: 'prep', phaseRemainingTicks: ticks });
      }
      expect(timingPill.textContent).toBe('备战 6s');
      expect(timingPill.textContentWrites).toBe(writesAt6s);
      expect(timingPill.classList.contains('is-urgent')).toBe(false);

      // Crossing into 5s (300 ticks) flips .is-urgent warm amber reminder with exactly 1 text write
      syncAt({ phase: 'prep', phaseRemainingTicks: 5 * SIM_TICK_RATE });
      expect(timingPill.textContent).toBe('备战 5s');
      expect(timingPill.classList.contains('is-urgent')).toBe(true);
      expect(timingPill.classList.contains('is-wave')).toBe(false);
      expect(timingPill.textContentWrites).toBe(writesAt6s + 1);

      // 59 ticks inside 5s band (299 -> 241) do not rewrite DOM; 240 ticks updates to 4s
      for (let ticks = 5 * SIM_TICK_RATE - 1; ticks >= 4 * SIM_TICK_RATE + 1; ticks--) {
        syncAt({ phase: 'prep', phaseRemainingTicks: ticks });
      }
      expect(timingPill.textContentWrites).toBe(writesAt6s + 1);
      syncAt({ phase: 'prep', phaseRemainingTicks: 4 * SIM_TICK_RATE });
      expect(timingPill.textContent).toBe('备战 4s');
      expect(timingPill.textContentWrites).toBe(writesAt6s + 2);
      expect(timingPill.classList.contains('is-urgent')).toBe(true);

      // 1 tick left is still urgent (1s); 0 / negative / NaN ticks show 0s without urgent pulse
      syncAt({ phase: 'prep', phaseRemainingTicks: 1 });
      expect(timingPill.textContent).toBe('备战 1s');
      expect(timingPill.classList.contains('is-urgent')).toBe(true);

      syncAt({ phase: 'prep', phaseRemainingTicks: 0 });
      expect(timingPill.textContent).toBe('备战 0s');
      expect(timingPill.classList.contains('is-urgent')).toBe(false);

      syncAt({ phase: 'prep', phaseRemainingTicks: -20 });
      expect(timingPill.textContent).toBe('备战 0s');
      expect(timingPill.classList.contains('is-urgent')).toBe(false);

      syncAt({ phase: 'prep', phaseRemainingTicks: Number.NaN });
      expect(timingPill.textContent).toBe('备战 0s');
      expect(timingPill.classList.contains('is-urgent')).toBe(false);

      syncAt({ phase: 'prep', phaseRemainingTicks: Number.POSITIVE_INFINITY });
      expect(timingPill.textContent).toBe('备战 0s');
      expect(timingPill.classList.contains('is-urgent')).toBe(false);

      // 3 doctrine card DOM nodes were NEVER rebuilt across 120+ 60Hz timing ticks
      const cardsAfterPrepTicks = body.findAll((el) =>
        (el.dataset.testid ?? '').startsWith('doctrine-option-'),
      );
      expect(cardsAfterPrepTicks).toHaveLength(3);
      for (let i = 0; i < 3; i++) {
        expect(cardsAfterPrepTicks[i]).toBe(initialCards[i]);
      }

      // Wave phase switches to purple-gold active-wave wording & stays diff-cached across ticks
      syncAt({ phase: 'wave', phaseRemainingTicks: 900 });
      expect(timingPill.textContent).toBe('夜潮激战中 · 选完即生效');
      expect(timingPill.classList.contains('is-wave')).toBe(true);
      expect(timingPill.classList.contains('is-urgent')).toBe(false);
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      const writesAtWave = timingPill.textContentWrites;
      syncAt({ phase: 'wave', phaseRemainingTicks: 840 });
      expect(timingPill.textContentWrites).toBe(writesAtWave);

      const cardsAfterWave = body.findAll((el) =>
        (el.dataset.testid ?? '').startsWith('doctrine-option-'),
      );
      for (let i = 0; i < 3; i++) {
        expect(cardsAfterWave[i]).toBe(initialCards[i]);
      }

      // Terminal phases and missing timing hide the pill cleanly
      syncAt({ phase: 'victory', phaseRemainingTicks: 0 });
      expect(timingPill.classList.contains('is-hidden')).toBe(true);
      expect(timingPill.classList.contains('is-wave')).toBe(false);
      expect(timingPill.classList.contains('is-urgent')).toBe(false);

      syncAt({ phase: 'wave', phaseRemainingTicks: 300 });
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      syncAt({ phase: 'defeat', phaseRemainingTicks: 0 });
      expect(timingPill.classList.contains('is-hidden')).toBe(true);

      syncAt({ phase: 'prep', phaseRemainingTicks: 180 });
      expect(timingPill.textContent).toBe('备战 3s');
      syncAt(undefined);
      expect(timingPill.classList.contains('is-hidden')).toBe(true);

      // reset() hides timing pill and clears diff-cache so a later offer renders cleanly
      syncAt({ phase: 'prep', phaseRemainingTicks: 180 });
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      overlay.reset();
      expect(timingPill.classList.contains('is-hidden')).toBe(true);
      expect(timingPill.classList.contains('is-urgent')).toBe(false);
      overlay.sync(offer, true, 'wayweaver', undefined, {
        phase: 'prep',
        phaseRemainingTicks: 180,
      });
      expect(timingPill.classList.contains('is-hidden')).toBe(false);
      expect(timingPill.textContent).toBe('备战 3s');
      expect(timingPill.classList.contains('is-urgent')).toBe(true);

      overlay.destroy();
    });
  });

  it('renders current main-hero build-path anchor in subtitle row and hides it for omitted or non-canonical heroes', () => {
    const wwPaths = getHeroBuildPaths('wayweaver');
    const wwName = HERO_MAP.wayweaver.name;

    withFakeDom(({ body }) => {
      const overlay = new DoctrineChooserOverlay({ onSelectDoctrine: () => {} });
      const anchor = body.findFirst((el) => el.dataset.testid === 'doctrine-build-anchor')!;
      expect(anchor).not.toBeNull();
      expect(anchor.classList.contains('is-hidden')).toBe(true);

      const offer = {
        active: [] as BattlefieldDoctrineId[],
        pendingOffer: {
          wave: 6,
          options: ['rapid_turrets', 'quartermaster_rebate', 'ult_aftershock'] as BattlefieldDoctrineId[],
        },
      };

      // Omitted / null / M0 / unknown / prototype-key heroId keeps anchor hidden
      for (const invalidHero of [undefined, null, 'temp_vanguard', 'unknown_hero', 'toString']) {
        overlay.sync(offer, false, invalidHero);
        expect(anchor.classList.contains('is-hidden')).toBe(true);
        expect(anchor.textContent).toBe('');
      }

      // Canonical hero without selectedBuildPathId falls back to Path 0
      overlay.sync(offer, true, 'wayweaver');
      expect(anchor.classList.contains('is-hidden')).toBe(false);
      expect(anchor.textContent).toBe(`当前流派：${wwName} · ${wwPaths[0].name}`);
      expect(anchor.dataset.buildPathId).toBe(wwPaths[0].id);

      // Explicit selectedBuildPathId updates anchor to Route B
      overlay.sync(offer, false, 'wayweaver', wwPaths[1].id);
      expect(anchor.classList.contains('is-hidden')).toBe(false);
      expect(anchor.textContent).toBe(`当前流派：${wwName} · ${wwPaths[1].name}`);
      expect(anchor.dataset.buildPathId).toBe(wwPaths[1].id);

      // Cross-hero stale buildPathId falls back safely to Path 0
      overlay.sync(offer, false, 'wayweaver', 'tidebreaker_fortress');
      expect(anchor.classList.contains('is-hidden')).toBe(false);
      expect(anchor.textContent).toBe(`当前流派：${wwName} · ${wwPaths[0].name}`);
      expect(anchor.dataset.buildPathId).toBe(wwPaths[0].id);

      // Clearing offer hides anchor
      overlay.sync({ active: ['rapid_turrets'], pendingOffer: null }, false, 'wayweaver', wwPaths[1].id);
      expect(anchor.classList.contains('is-hidden')).toBe(true);
      expect(anchor.textContent).toBe('');
      expect(anchor.dataset.buildPathId).toBeUndefined();

      // Re-sync then reset hides anchor
      overlay.sync(offer, true, 'wayweaver', wwPaths[1].id);
      expect(anchor.classList.contains('is-hidden')).toBe(false);
      overlay.reset();
      expect(anchor.classList.contains('is-hidden')).toBe(true);
      expect(anchor.textContent).toBe('');

      overlay.destroy();
    });
  });

  it('defers safely on empty backdrop click while preventing card-to-backdrop drag-out, backdrop-to-modal drag-in, non-primary button, and stale close/reset mis-triggers', () => {
    withFakeDom(({ body }) => {
      const picked: BattlefieldDoctrineId[] = [];
      const openStates: boolean[] = [];
      const overlay = new DoctrineChooserOverlay({
        onSelectDoctrine: (id) => picked.push(id),
        onOpenChange: (open) => openStates.push(open),
      });
      const offer = {
        active: [] as BattlefieldDoctrineId[],
        pendingOffer: {
          wave: 6,
          options: ['rapid_turrets', 'quartermaster_rebate', 'ult_aftershock'] as BattlefieldDoctrineId[],
        },
      };
      overlay.sync(offer, true, 'wayweaver');
      expect(overlay.isOpen()).toBe(true);

      const backdrop = body.findFirst((el) => el.dataset.testid === 'doctrine-chooser-backdrop')!;
      const modal = body.findFirst((el) => el.dataset.testid === 'doctrine-chooser-modal')!;
      const card0 = body.findFirst((el) => el.dataset.testid === 'doctrine-option-0')!;

      // 1. Drag from inside a card out onto backdrop must NOT close chooser
      let stoppedCount = 0;
      backdrop.dispatch('pointerdown', {
        target: card0,
        button: 0,
        stopPropagation: () => {
          stoppedCount += 1;
        },
      });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(stoppedCount).toBe(1);
      expect(overlay.isOpen()).toBe(true);

      // 2a. Real-browser backdrop-to-modal drag-in: pointerdown on backdrop, pointerup on modal/card
      //     causes the browser to dispatch click on the nearest common ancestor (backdrop) — must NOT close!
      backdrop.dispatch('pointerdown', {
        target: backdrop,
        button: 0,
        stopPropagation: () => {
          stoppedCount += 1;
        },
      });
      backdrop.dispatch('pointerup', { target: card0, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      // 2b. Click directly targeting modal also does not close and clears pointerDownOnBackdrop
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('click', { target: modal });
      expect(overlay.isOpen()).toBe(true);
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      // 2c. Non-primary mouse buttons (right-click / middle-click) on backdrop must NOT arm defer
      backdrop.dispatch('pointerdown', { target: backdrop, button: 2, stopPropagation: () => {} });
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      backdrop.dispatch('pointerdown', { target: backdrop, button: 1, stopPropagation: () => {} });
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      // 3. pointercancel resets pointerDownOnBackdrop
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      backdrop.dispatch('pointercancel', {});
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      // 4. Closing via setOpen(false) resets stale pointerDownOnBackdrop; stale card click while closed is ignored
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      overlay.setOpen(false);
      expect(overlay.isOpen()).toBe(false);
      card0.dispatch('click');
      expect(picked).toEqual([]);
      overlay.setOpen(true);
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      // 5. Genuine primary-button click directly on empty backdrop defers cleanly without dropping pending offer
      backdrop.dispatch('pointerdown', {
        target: backdrop,
        button: 0,
        stopPropagation: () => {
          stoppedCount += 1;
        },
      });
      backdrop.dispatch('pointerup', { target: backdrop, button: 0 });
      backdrop.dispatch('click', { target: backdrop });
      expect(stoppedCount).toBe(3);
      expect(overlay.isOpen()).toBe(false);
      expect(overlay.hasPendingOffer()).toBe(true);
      expect(openStates[openStates.length - 1]).toBe(false);

      // 6. reset() clears pointerDownOnBackdrop even if pointerdown happened just before reset
      overlay.setOpen(true);
      backdrop.dispatch('pointerdown', { target: backdrop, button: 0, stopPropagation: () => {} });
      overlay.reset();
      overlay.sync(offer, true, 'wayweaver');
      expect(overlay.isOpen()).toBe(true);
      backdrop.dispatch('click', { target: backdrop });
      expect(overlay.isOpen()).toBe(true);

      const liveCard0 = body.findFirst((el) => el.dataset.testid === 'doctrine-option-0')!;
      overlay.destroy();
      liveCard0.dispatch('click');
      expect(picked).toEqual([]);
      expect(backdrop.listeners.get('pointerdown')?.size ?? 0).toBe(0);
      expect(backdrop.listeners.get('pointerup')?.size ?? 0).toBe(0);
      expect(backdrop.listeners.get('pointercancel')?.size ?? 0).toBe(0);
      expect(backdrop.listeners.get('mousedown')?.size ?? 0).toBe(0);
      expect(backdrop.listeners.get('click')?.size ?? 0).toBe(0);
    });
  });
});
