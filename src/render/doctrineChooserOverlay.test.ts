import { describe, expect, it } from 'vitest';
import { getHeroBuildPaths, HERO_LIST } from '../data/heroes.ts';
import type { BattlefieldDoctrineId } from '../sim/contracts.ts';
import {
  DoctrineChooserOverlay,
  findSynergyBuildPathForDoctrine,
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
});
