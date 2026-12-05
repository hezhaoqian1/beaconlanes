import { describe, expect, it, vi } from 'vitest';
import {
  SIM_TICK_RATE,
  type CanonicalHeroId,
  type SimWorldView,
  type SkillSlot,
  type StatusEffect,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import { SimWorld } from '../sim/core/world.ts';
import { createHeroSystem, type ItemPassivesHudSnapshot } from '../sim/heroes/hooks.ts';
import {
  isSkillBlockedByRoot,
  M0Hud,
  type M0HudCallbacks,
  type SkillCardSpec,
} from './m0Hud.ts';

class FakeClassList {
  private readonly set = new Set<string>();
  writes = 0;

  sync(raw: string): void {
    this.set.clear();
    for (const token of raw.split(/\s+/)) {
      if (token) this.set.add(token);
    }
  }
  add(...tokens: string[]): void {
    this.writes += 1;
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    this.writes += 1;
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    this.writes += 1;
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
  disabled = false;
  width = 0;
  height = 0;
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
  classNameWrites = 0;
  textContentWrites = 0;
  titleWrites = 0;
  private _className = '';
  private _textContent = '';
  private _title = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get title(): string {
    return this._title;
  }
  set title(val: string) {
    this.titleWrites += 1;
    this._title = val;
  }
  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this.classNameWrites += 1;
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

const SLOTS: readonly SkillSlot[] = ['Q', 'W', 'E', 'R'];

function createTestHud(
  body: FakeElement,
  skills?: readonly SkillCardSpec[],
  callbackOverrides?: Partial<M0HudCallbacks>,
): M0Hud {
  return new M0Hud(
    {
      onCastSkill: () => {},
      onStartWaveEarly: () => {},
      onRepairTower: () => {},
      onToggleMute: () => {},
      onRestart: () => {},
      ...callbackOverrides,
    },
    {
      container: body as unknown as HTMLElement,
      ...(skills ? { skills } : {}),
    },
  );
}

function dispatchClick(el: FakeElement): void {
  const handlers = el.listeners.get('click');
  expect(handlers).toBeDefined();
  for (const h of [...handlers!]) {
    h({ stopPropagation() {}, preventDefault() {} });
  }
}

function buildHeroSkillSpecs(heroId: CanonicalHeroId): SkillCardSpec[] {
  const heroSys = createHeroSystem();
  const def = heroSys.hooks.getHeroDefinition!(heroId)!;
  return SLOTS.map((slot) => {
    const sk = def.skills[slot];
    return {
      slot,
      name: sk.name,
      manaCost: sk.manaCosts[0] ?? 0,
      manaCosts: sk.manaCosts,
      fallbackCooldownSec: sk.cooldowns[0] ?? 6,
      unlockLevel: sk.unlockLevel,
    };
  });
}

function createWaveWorldView(heroId: CanonicalHeroId): SimWorldView {
  const heroSys = createHeroSystem();
  const companions: readonly CanonicalHeroId[] = (
    ['ironwall', 'windplume', 'starspark'] as const
  )
    .filter((id) => id !== heroId)
    .slice(0, 2);
  const world = new SimWorld({
    seed: 20261221,
    mode: 'standard_three_lane',
    mapId: 'three_lane',
    difficulty: 'normal',
    heroIds: [heroId, ...companions],
    hooks: heroSys.hooks,
  });
  const base = world.getWorldView();
  return {
    ...base,
    phase: 'wave',
    tick: 120,
    units: base.units.map((u) =>
      u.id === base.playerHeroId
        ? {
            ...u,
            alive: true,
            hp: u.maxHp,
            mana: u.maxMana,
            level: 6,
            skillRanks: { Q: 2, W: 2, E: 1, R: 1 },
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
            statuses: [],
          }
        : u,
    ),
  };
}

function withPlayerHeroPatch(
  view: SimWorldView,
  patch: Partial<UnitState>,
  viewPatch?: Partial<Pick<SimWorldView, 'phase' | 'tick'>>,
): SimWorldView {
  return {
    ...view,
    ...viewPatch,
    units: view.units.map((u) => (u.id === view.playerHeroId ? { ...u, ...patch } : u)),
  };
}

function makeStatus(
  id: string,
  kind: StatusEffect['kind'],
  remainingTicks: number,
  magnitude = 1,
): StatusEffect {
  return {
    id,
    kind,
    sourceId: 9001,
    remainingTicks,
    magnitude,
  };
}

function getSkillCard(body: FakeElement, slot: SkillSlot): {
  button: FakeElement;
  manaBadge: FakeElement;
  cdMask: FakeElement;
  cdText: FakeElement;
} {
  const button = body.findFirst((el) => el.dataset.testid === `hud-skill-${slot.toLowerCase()}`);
  expect(button).not.toBeNull();
  const manaBadge = button!.findFirst((el) => el.classList.contains('bl-hud-skill-mana'));
  const cdMask = button!.findFirst((el) => el.classList.contains('bl-hud-skill-cd-mask'));
  const cdText = button!.findFirst((el) => el.classList.contains('bl-hud-skill-cd-text'));
  expect(manaBadge).not.toBeNull();
  expect(cdMask).not.toBeNull();
  expect(cdText).not.toBeNull();
  return { button: button!, manaBadge: manaBadge!, cdMask: cdMask!, cdText: cdText! };
}

function makeActiveItemPassivesSnapshot(): ItemPassivesHudSnapshot {
  return {
    hasLifelineBastion: true,
    lifelineReady: true,
    lifelineCooldownRemainingSeconds: 0,
    hasUnyieldingMend: false,
    unyieldingReady: false,
    unyieldingCooldownRemainingSeconds: 0,
    hasSpellbladeVerse: true,
    spellbladeReady: true,
    spellbladeCooldownRemainingSeconds: 0,
    hasTripleVolley: false,
    tripleVolleyHits: 0,
    tripleVolleyInterval: 3,
    hasAmbushEdge: false,
    ambushReady: false,
    ambushCooldownRemainingSeconds: 0,
  };
}

describe('M0Hud Skill Bar CC/Fallen Fix & Player Status Capsule Strip', () => {
  it('clears .is-ready and mounts .is-cc-locked with accurate labels on stun, silence, and taunt while preserving longer CD / unlock masks', () => {
    const baseView = createWaveWorldView('ironwall');
    const skills = buildHeroSkillSpecs('ironwall');

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, skills);

      // Baseline: all 4 skills unlocked, off CD, full mana -> ready
      hud.update(baseView, []);
      for (const slot of SLOTS) {
        const { button, cdText } = getSkillCard(body, slot);
        expect(button.classList.contains('is-ready')).toBe(true);
        expect(button.classList.contains('is-cc-locked')).toBe(false);
        expect(button.classList.contains('is-fallen')).toBe(false);
        expect(cdText.textContent).toBe('');
      }

      // 1) Stun / Silence / Taunt lock all 4 slots and show exact hard-CC labels
      const hardCases: ReadonlyArray<{ kind: 'stun' | 'silence' | 'taunt'; label: string }> = [
        { kind: 'stun', label: '眩晕' },
        { kind: 'silence', label: '沉默' },
        { kind: 'taunt', label: '嘲讽' },
      ];
      for (let idx = 0; idx < hardCases.length; idx++) {
        const tc = hardCases[idx];
        const ccView = withPlayerHeroPatch(
          baseView,
          { statuses: [makeStatus(`cc-${tc.kind}`, tc.kind, 90)] },
          { tick: 130 + idx },
        );
        hud.update(ccView, []);
        for (const slot of SLOTS) {
          const { button, cdMask, cdText } = getSkillCard(body, slot);
          expect(button.classList.contains('is-ready')).toBe(false);
          expect(button.classList.contains('is-cc-locked')).toBe(true);
          expect(button.classList.contains('is-cc-overlay')).toBe(true);
          expect(button.classList.contains('is-cc-root')).toBe(false);
          expect(cdText.textContent).toBe(tc.label);
          expect(cdMask.style.transform).toBe('scaleY(1)');
        }
      }

      // 2) Longer cooldown & locked-level masks are NOT overwritten by a shorter stun; shorter CD IS overlaid
      const mixedView = withPlayerHeroPatch(
        baseView,
        {
          skillRanks: { Q: 2, W: 2, E: 1, R: 0 },
          skillCooldownTicks: { Q: 360, W: 20, E: 0, R: 0 },
          statuses: [makeStatus('short-stun', 'stun', 60)],
        },
        { tick: 140 },
      );
      hud.update(mixedView, []);

      const qCard = getSkillCard(body, 'Q');
      expect(qCard.button.classList.contains('is-ready')).toBe(false);
      expect(qCard.button.classList.contains('is-cc-locked')).toBe(true);
      expect(qCard.button.classList.contains('is-cc-overlay')).toBe(false);
      expect(qCard.cdText.textContent).toBe('6');

      const wCard = getSkillCard(body, 'W');
      expect(wCard.button.classList.contains('is-ready')).toBe(false);
      expect(wCard.button.classList.contains('is-cc-locked')).toBe(true);
      expect(wCard.button.classList.contains('is-cc-overlay')).toBe(true);
      expect(wCard.cdText.textContent).toBe('眩晕');

      const eCard = getSkillCard(body, 'E');
      expect(eCard.button.classList.contains('is-ready')).toBe(false);
      expect(eCard.button.classList.contains('is-cc-locked')).toBe(true);
      expect(eCard.button.classList.contains('is-cc-overlay')).toBe(true);
      expect(eCard.cdText.textContent).toBe('眩晕');

      const rCard = getSkillCard(body, 'R');
      expect(rCard.button.classList.contains('is-ready')).toBe(false);
      expect(rCard.button.classList.contains('is-cc-locked')).toBe(true);
      expect(rCard.button.classList.contains('is-cc-overlay')).toBe(false);
      expect(rCard.cdText.textContent).toBe('Lv.6');

      // 2b) Compound CC duration: short stun (20t) + longer silence (120t) vs 60t CD must STILL show CC overlay
      hud.update(
        withPlayerHeroPatch(
          baseView,
          {
            skillCooldownTicks: { Q: 60, W: 60, E: 0, R: 0 },
            statuses: [
              makeStatus('short-stun-2', 'stun', 20),
              makeStatus('long-silence', 'silence', 120),
            ],
          },
          { tick: 142 },
        ),
        [],
      );
      expect(qCard.button.classList.contains('is-cc-overlay')).toBe(true);
      expect(qCard.button.classList.contains('is-cc-root')).toBe(false);
      expect(qCard.cdText.textContent).toBe('眩晕');
      expect(wCard.button.classList.contains('is-cc-overlay')).toBe(true);
      expect(wCard.cdText.textContent).toBe('眩晕');

      // 2c) Short stun (20t) + longer root (120t) vs 60t CD: root-blocked Q gets overlay (120>=60), non-dash W shows CD (20<60)
      hud.update(
        withPlayerHeroPatch(
          baseView,
          {
            skillCooldownTicks: { Q: 60, W: 60, E: 0, R: 0 },
            statuses: [
              makeStatus('short-stun-3', 'stun', 20),
              makeStatus('long-root', 'root', 120),
            ],
          },
          { tick: 144 },
        ),
        [],
      );
      expect(qCard.button.classList.contains('is-cc-locked')).toBe(true);
      expect(qCard.button.classList.contains('is-cc-overlay')).toBe(true);
      expect(qCard.button.classList.contains('is-cc-root')).toBe(false);
      expect(qCard.cdText.textContent).toBe('眩晕');
      expect(wCard.button.classList.contains('is-cc-locked')).toBe(true);
      expect(wCard.button.classList.contains('is-cc-overlay')).toBe(false);
      expect(wCard.button.classList.contains('is-cc-root')).toBe(false);
      expect(wCard.cdText.textContent).toBe('1');

      // 2d) Simultaneous root + silence / taunt on displacement slot: hard CC label wins & .is-cc-root stays false
      for (const combo of [
        { kind: 'silence' as const, label: '沉默', tick: 146 },
        { kind: 'taunt' as const, label: '嘲讽', tick: 147 },
      ]) {
        hud.update(
          withPlayerHeroPatch(
            baseView,
            {
              statuses: [
                makeStatus('root-combo', 'root', 120),
                makeStatus(`hard-${combo.kind}`, combo.kind, 60),
              ],
            },
            { tick: combo.tick },
          ),
          [],
        );
        expect(qCard.button.classList.contains('is-cc-locked')).toBe(true);
        expect(qCard.button.classList.contains('is-cc-overlay')).toBe(true);
        expect(qCard.button.classList.contains('is-cc-root')).toBe(false);
        expect(qCard.cdText.textContent).toBe(combo.label);
      }

      // 3) Expired CC (remainingTicks === 0) immediately restores .is-ready and clears CC masks
      const recoveredView = withPlayerHeroPatch(
        baseView,
        { statuses: [makeStatus('expired-stun', 'stun', 0)] },
        { tick: 150 },
      );
      hud.update(recoveredView, []);
      for (const slot of SLOTS) {
        const { button, cdMask, cdText } = getSkillCard(body, slot);
        expect(button.classList.contains('is-ready')).toBe(true);
        expect(button.classList.contains('is-cc-locked')).toBe(false);
        expect(button.classList.contains('is-cc-overlay')).toBe(false);
        expect(cdText.textContent).toBe('');
        expect(cdMask.style.transform).toBe('scaleY(0)');
      }

      hud.destroy();
    });
  });

  it('locks only root-blocked displacement skills (aligning with BattleScene & Tidebreaker Q2 exemption) without false-locking non-dash skills', () => {
    // Verify canonical root-block table exhaustively
    expect(isSkillBlockedByRoot('ironwall', 'Q')).toBe(true);
    expect(isSkillBlockedByRoot('ironwall', 'W')).toBe(false);
    expect(isSkillBlockedByRoot('windplume', 'W')).toBe(true);
    expect(isSkillBlockedByRoot('windplume', 'Q')).toBe(false);
    expect(isSkillBlockedByRoot('nightswallow', 'W')).toBe(true);
    expect(isSkillBlockedByRoot('nightswallow', 'R')).toBe(false);
    expect(isSkillBlockedByRoot('tidebreaker', 'Q', false)).toBe(true);
    expect(isSkillBlockedByRoot('tidebreaker', 'Q', true)).toBe(false);
    expect(isSkillBlockedByRoot('temp_vanguard', 'E')).toBe(true);
    for (const nonDashHero of ['starspark', 'lanternkeeper', 'duskbell', 'wayweaver'] as const) {
      for (const slot of SLOTS) {
        expect(isSkillBlockedByRoot(nonDashHero, slot)).toBe(false);
      }
    }

    const cases: ReadonlyArray<{ heroId: CanonicalHeroId; lockedSlot: SkillSlot }> = [
      { heroId: 'ironwall', lockedSlot: 'Q' },
      { heroId: 'windplume', lockedSlot: 'W' },
      { heroId: 'nightswallow', lockedSlot: 'W' },
      { heroId: 'tidebreaker', lockedSlot: 'Q' },
    ];

    for (const tc of cases) {
      const view = withPlayerHeroPatch(createWaveWorldView(tc.heroId), {
        statuses: [makeStatus('root-1', 'root', 90)],
      });
      withFakeDom(({ body }) => {
        const hud = createTestHud(body, buildHeroSkillSpecs(tc.heroId));
        hud.update(view, []);

        for (const slot of SLOTS) {
          const { button, cdText } = getSkillCard(body, slot);
          if (slot === tc.lockedSlot) {
            expect(button.classList.contains('is-ready')).toBe(false);
            expect(button.classList.contains('is-cc-locked')).toBe(true);
            expect(button.classList.contains('is-cc-overlay')).toBe(true);
            expect(button.classList.contains('is-cc-root')).toBe(true);
            expect(cdText.textContent).toBe('禁锢');
          } else {
            expect(button.classList.contains('is-ready')).toBe(true);
            expect(button.classList.contains('is-cc-locked')).toBe(false);
            expect(button.classList.contains('is-cc-root')).toBe(false);
            expect(cdText.textContent).toBe('');
          }
        }

        // Tidebreaker Q2 free recast has no dash: root must NOT lock Q2, while stun STILL locks Q2
        if (tc.heroId === 'tidebreaker') {
          hud.setSkillSlotOverride('Q', true, '回潮斩');
          hud.update({ ...view, tick: view.tick + 1 }, []);
          const q2Card = getSkillCard(body, 'Q');
          expect(q2Card.button.classList.contains('is-ready')).toBe(true);
          expect(q2Card.button.classList.contains('is-free-recast')).toBe(true);
          expect(q2Card.button.classList.contains('is-cc-locked')).toBe(false);
          expect(q2Card.cdText.textContent).toBe('');

          const stunnedQ2View = withPlayerHeroPatch(
            view,
            {
              statuses: [
                makeStatus('root-1', 'root', 90),
                makeStatus('stun-q2', 'stun', 60),
              ],
            },
            { tick: view.tick + 2 },
          );
          hud.update(stunnedQ2View, []);
          expect(q2Card.button.classList.contains('is-ready')).toBe(false);
          expect(q2Card.button.classList.contains('is-cc-locked')).toBe(true);
          expect(q2Card.cdText.textContent).toBe('眩晕');
        }

        hud.destroy();
      });
    }

    // M0 temp_vanguard: root locks ONLY E (dash), leaving Q/W/R ready
    const m0World = new SimWorld({ seed: 20261222, mode: 'm0_single_lane' });
    const m0Base = m0World.getWorldView();
    const m0RootedView = withPlayerHeroPatch(
      { ...m0Base, phase: 'wave', tick: 120 },
      {
        alive: true,
        mana: 400,
        skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
        skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
        statuses: [makeStatus('m0-root', 'root', 90)],
      },
    );
    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      hud.update(m0RootedView, []);
      for (const slot of SLOTS) {
        const { button, cdText } = getSkillCard(body, slot);
        if (slot === 'E') {
          expect(button.classList.contains('is-ready')).toBe(false);
          expect(button.classList.contains('is-cc-locked')).toBe(true);
          expect(button.classList.contains('is-cc-root')).toBe(true);
          expect(cdText.textContent).toBe('禁锢');
        } else {
          expect(button.classList.contains('is-ready')).toBe(true);
          expect(button.classList.contains('is-cc-locked')).toBe(false);
        }
      }
      hud.destroy();
    });

    // Non-dash hero (starspark): root never locks any skill card, while status strip still shows 禁锢
    const starsparkRooted = withPlayerHeroPatch(createWaveWorldView('starspark'), {
      statuses: [makeStatus('star-root', 'root', 90)],
    });
    withFakeDom(({ body }) => {
      const hud = createTestHud(body, buildHeroSkillSpecs('starspark'));
      hud.update(starsparkRooted, []);
      for (const slot of SLOTS) {
        const { button, cdText } = getSkillCard(body, slot);
        expect(button.classList.contains('is-ready')).toBe(true);
        expect(button.classList.contains('is-cc-locked')).toBe(false);
        expect(cdText.textContent).toBe('');
      }
      const strip = body.findFirst((el) => el.dataset.testid === 'hud-player-statuses')!;
      expect(strip.classList.contains('is-visible')).toBe(true);
      expect(strip.children[0].textContent).toBe('禁锢 2s');
      hud.destroy();
    });
  });

  it('mounts .is-fallen and cancels .is-ready on dead hero, hides status strip, and recovers on respawn', () => {
    const baseView = createWaveWorldView('windplume');
    const skills = buildHeroSkillSpecs('windplume');

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, skills);

      // Start alive with an active buff so we verify death clears both skill readiness and status strip
      hud.update(
        withPlayerHeroPatch(baseView, {
          statuses: [makeStatus('haste-live', 'haste', 180, 0.25)],
        }),
        [],
      );
      const statusStrip = body.findFirst((el) => el.dataset.testid === 'hud-player-statuses')!;
      expect(statusStrip.classList.contains('is-visible')).toBe(true);

      // Hero falls (even with mana: 0 and pending freeCastOverride, dead cards must NOT show .is-oom or .is-free-recast)
      hud.setSkillSlotOverride('Q', true, '回潮斩');
      hud.update(
        withPlayerHeroPatch(
          baseView,
          {
            alive: false,
            hp: 0,
            mana: 0,
            respawnTicks: SIM_TICK_RATE * 5,
            statuses: [makeStatus('stale-stun', 'stun', 60)],
          },
          { tick: 180 },
        ),
        [],
      );

      for (const slot of SLOTS) {
        const { button } = getSkillCard(body, slot);
        expect(button.classList.contains('is-fallen')).toBe(true);
        expect(button.classList.contains('is-ready')).toBe(false);
        expect(button.classList.contains('is-cc-locked')).toBe(false);
        expect(button.classList.contains('is-oom')).toBe(false);
        expect(button.classList.contains('is-free-recast')).toBe(false);
      }
      expect(statusStrip.classList.contains('is-visible')).toBe(false);
      hud.setSkillSlotOverride('Q', false);

      // Hero respawns
      const playerMaxHp = baseView.units.find((u) => u.id === baseView.playerHeroId)!.maxHp;
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: playerMaxHp, respawnTicks: 0, statuses: [] },
          { tick: 480 },
        ),
        [],
      );
      for (const slot of SLOTS) {
        const { button } = getSkillCard(body, slot);
        expect(button.classList.contains('is-fallen')).toBe(false);
        expect(button.classList.contains('is-ready')).toBe(true);
      }

      // Direct wave (active stun + buff) -> victory / defeat transition clears CC locks and hides status strip
      for (const endPhase of ['victory', 'defeat'] as const) {
        hud.update(
          withPlayerHeroPatch(
            baseView,
            {
              alive: true,
              hp: playerMaxHp,
              mana: 0,
              statuses: [
                makeStatus('end-stun', 'stun', 90),
                makeStatus('end-haste', 'haste', 180, 0.2),
              ],
            },
            { phase: 'wave', tick: 500 },
          ),
          [],
        );
        expect(statusStrip.classList.contains('is-visible')).toBe(true);
        expect(getSkillCard(body, 'Q').button.classList.contains('is-cc-locked')).toBe(true);

        hud.update(
          withPlayerHeroPatch(
            baseView,
            {
              alive: true,
              hp: playerMaxHp,
              mana: 0,
              statuses: [
                makeStatus('end-stun', 'stun', 90),
                makeStatus('end-haste', 'haste', 180, 0.2),
              ],
            },
            { phase: endPhase, tick: 501 },
          ),
          [],
        );
        expect(statusStrip.classList.contains('is-visible')).toBe(false);
        expect(statusStrip.children.every((p) => p.classList.contains('is-hidden'))).toBe(true);
        for (const slot of SLOTS) {
          const { button, cdText } = getSkillCard(body, slot);
          expect(button.classList.contains('is-ready')).toBe(false);
          expect(button.classList.contains('is-cc-locked')).toBe(false);
          expect(button.classList.contains('is-cc-overlay')).toBe(false);
          expect(button.classList.contains('is-oom')).toBe(false);
          expect(cdText.textContent).toBe('');
        }
      }

      hud.destroy();
    });
  });

  it('renders pre-allocated 5-pill player status strip in priority order, deduplicates same-kind by max duration, auto-hides, avoids innerHTML, and skips redundant 60Hz DOM writes', () => {
    const baseView = createWaveWorldView('lanternkeeper');
    const skills = buildHeroSkillSpecs('lanternkeeper');

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, skills);
      const strip = body.findFirst((el) => el.dataset.testid === 'hud-player-statuses');
      expect(strip).not.toBeNull();
      expect(strip!.children).toHaveLength(5);
      expect(strip!.children.every((c) => c.tagName === 'SPAN')).toBe(true);

      // 1) Empty / expired / depleted-shield / malformed statuses keep strip hidden
      hud.update(
        withPlayerHeroPatch(baseView, {
          statuses: [
            makeStatus('zero-slow', 'slow', 0, 0.3),
            makeStatus('neg-stun', 'stun', -5, 1),
            makeStatus('nan-burn', 'burn', Number.NaN, 20),
            makeStatus('empty-shield', 'shield', 180, 0),
            makeStatus('nan-shield', 'shield', 180, Number.NaN),
            makeStatus('proto-key', 'toString' as StatusEffect['kind'], 120, 1),
          ],
        }),
        [],
      );
      expect(strip!.classList.contains('is-visible')).toBe(false);
      expect(strip!.children.every((p) => p.classList.contains('is-hidden'))).toBe(true);

      // 2) Mixed negative CC/debuffs + positive buffs (>5 total, unsorted, duplicate kinds):
      // Must prioritize negative CC/debuffs first, deduplicate by max remainingTicks, cap at 5 pills
      const mixedStatuses: StatusEffect[] = [
        makeStatus('haste-short', 'haste', 60, 0.2),
        makeStatus('haste-long', 'haste', 240, 0.3),
        makeStatus('beast', 'beast_buff', SIM_TICK_RATE * 18, 0.18),
        makeStatus('invuln', 'invulnerable', 95, 1), // ceil(95/60) = 2s
        makeStatus('slow-short', 'slow', 20, 0.25),
        makeStatus('slow-long', 'slow', 130, 0.35), // ceil(130/60) = 3s
        makeStatus('stun-tiny', 'stun', 1, 1), // 1s floor
        makeStatus('root-1', 'root', 75, 1), // ceil(75/60) = 2s
        makeStatus('dr-1', 'damage_reduction', 180, 0.2), // 3s
      ];
      hud.update(
        withPlayerHeroPatch(baseView, { statuses: mixedStatuses }, { tick: 130 }),
        [],
      );

      expect(strip!.classList.contains('is-visible')).toBe(true);
      expect(strip!.children).toHaveLength(5);
      expect(strip!.children.map((p) => p.dataset.kind)).toEqual([
        'stun',
        'root',
        'slow',
        'invulnerable',
        'damage_reduction',
      ]);
      expect(strip!.children.map((p) => p.textContent)).toEqual([
        '眩晕 1s',
        '禁锢 2s',
        '减速 3s',
        '无敌 2s',
        '减伤 3s',
      ]);
      expect(strip!.children[0].classList.contains('is-debuff-cc')).toBe(true);
      expect(strip!.children[1].classList.contains('is-debuff-cc')).toBe(true);
      expect(strip!.children[2].classList.contains('is-debuff')).toBe(true);
      expect(strip!.children[3].classList.contains('is-buff-gold')).toBe(true);
      expect(strip!.children[4].classList.contains('is-buff-cyan')).toBe(true);
      expect(strip!.children.every((p) => p.title.length > 0)).toBe(true);

      // 3) 60Hz steady-state key diff: same rounded seconds => zero DOM writes on strip & pills
      const baselineStripClassWrites = strip!.classList.writes;
      const baselinePillTextWrites = strip!.children.map((p) => p.textContentWrites);
      const baselinePillClassWrites = strip!.children.map((p) => p.classNameWrites);

      const steadyStatuses: StatusEffect[] = [
        makeStatus('haste-long', 'haste', 239, 0.3),
        makeStatus('beast', 'beast_buff', SIM_TICK_RATE * 18 - 1, 0.18),
        makeStatus('invuln', 'invulnerable', 94, 1), // still 2s
        makeStatus('slow-long', 'slow', 129, 0.35), // still 3s
        makeStatus('stun-tiny', 'stun', 1, 1), // still 1s
        makeStatus('root-1', 'root', 74, 1), // still 2s
        makeStatus('dr-1', 'damage_reduction', 179, 0.2), // still 3s
      ];
      hud.update(
        withPlayerHeroPatch(baseView, { statuses: steadyStatuses }, { tick: 131 }),
        [],
      );
      expect(strip!.classList.writes).toBe(baselineStripClassWrites);
      expect(strip!.children.map((p) => p.textContentWrites)).toEqual(baselinePillTextWrites);
      expect(strip!.children.map((p) => p.classNameWrites)).toEqual(baselinePillClassWrites);

      // 4) Positive buffs only (deduped + active shield)
      hud.update(
        withPlayerHeroPatch(
          baseView,
          {
            statuses: [
              makeStatus('shield-live', 'shield', 240, 160),
              makeStatus('haste-1', 'haste', SIM_TICK_RATE * 28, 0.14),
              makeStatus('as-1', 'attack_speed_buff', SIM_TICK_RATE * 28, 0.18),
              makeStatus('beast-1', 'beast_buff', SIM_TICK_RATE * 18, 0.18),
            ],
          },
          { tick: 140 },
        ),
        [],
      );
      expect(strip!.children.slice(0, 4).map((p) => p.textContent)).toEqual([
        '夜佑 18s',
        '攻速 28s',
        '疾行 28s',
        '护盾 4s',
      ]);
      expect(strip!.children[4].classList.contains('is-hidden')).toBe(true);

      // 5) Clearing statuses hides strip automatically
      hud.update(withPlayerHeroPatch(baseView, { statuses: [] }, { tick: 150 }), []);
      expect(strip!.classList.contains('is-visible')).toBe(false);
      expect(strip!.children.every((p) => p.classList.contains('is-hidden'))).toBe(true);

      // 6) Zero innerHTML writes anywhere in player status strip or skill cards
      const stripTree = strip!.findAll(() => true);
      expect(stripTree.every((el) => el.innerHTMLWrites === 0)).toBe(true);
      for (const slot of SLOTS) {
        const { button } = getSkillCard(body, slot);
        expect(button.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);
      }

      hud.destroy();
    });
  });

  it('lifts status strip with .has-item-passives when item passives are visible and cleans everything on reset()', () => {
    const baseView = createWaveWorldView('ironwall');
    const skills = buildHeroSkillSpecs('ironwall');

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, skills);
      const strip = body.findFirst((el) => el.dataset.testid === 'hud-player-statuses')!;
      const itemPassives = body.findFirst((el) => el.dataset.testid === 'hud-item-passives')!;

      expect(strip.classList.contains('has-item-passives')).toBe(false);
      expect(itemPassives.classList.contains('is-visible')).toBe(false);

      // Equip active passive items -> item passives visible & status strip lifts
      const activeSnap = makeActiveItemPassivesSnapshot();
      hud.setItemPassivesSnapshot(activeSnap);
      expect(itemPassives.classList.contains('is-visible')).toBe(true);
      expect(strip.classList.contains('has-item-passives')).toBe(true);

      // Show active CC status + free-recast override simultaneously
      hud.setSkillSlotOverride('Q', true, '回潮斩');
      const ccLiftView = withPlayerHeroPatch(baseView, {
        statuses: [makeStatus('stun-lift', 'stun', 90)],
      });
      hud.update(ccLiftView, []);
      expect(strip.classList.contains('is-visible')).toBe(true);
      expect(strip.classList.contains('has-item-passives')).toBe(true);
      expect(getSkillCard(body, 'Q').manaBadge.textContent).toBe('0');

      // Clear item passives -> .has-item-passives removed while status strip stays visible
      hud.setItemPassivesSnapshot(null);
      expect(itemPassives.classList.contains('is-visible')).toBe(false);
      expect(strip.classList.contains('has-item-passives')).toBe(false);
      expect(strip.classList.contains('is-visible')).toBe(true);

      // Re-enable item passives, then call reset() -> everything must be completely cleared
      hud.setItemPassivesSnapshot(activeSnap);
      expect(strip.classList.contains('has-item-passives')).toBe(true);
      hud.reset();

      expect(itemPassives.classList.contains('is-visible')).toBe(false);
      expect(strip.classList.contains('is-visible')).toBe(false);
      expect(strip.classList.contains('has-item-passives')).toBe(false);
      expect(strip.children.every((p) => p.classList.contains('is-hidden'))).toBe(true);
      expect(strip.children.every((p) => p.textContent === '' && p.title === '')).toBe(true);
      expect(getSkillCard(body, 'Q').manaBadge.textContent).toBe(`${skills[0].manaCost}`);
      for (const slot of SLOTS) {
        const { button, cdText } = getSkillCard(body, slot);
        expect(button.classList.contains('is-cc-locked')).toBe(false);
        expect(button.classList.contains('is-cc-overlay')).toBe(false);
        expect(button.classList.contains('is-cc-root')).toBe(false);
        expect(button.classList.contains('is-fallen')).toBe(false);
        expect(cdText.textContent).toBe('');
      }

      // After reset(), re-applying the exact same passive snapshot & status cleanly re-renders both
      hud.setItemPassivesSnapshot(activeSnap);
      expect(itemPassives.classList.contains('is-visible')).toBe(true);
      expect(strip.classList.contains('has-item-passives')).toBe(true);
      hud.update(ccLiftView, []);
      expect(strip.classList.contains('is-visible')).toBe(true);
      expect(strip.children[0].textContent).toBe('眩晕 2s');

      hud.destroy();
    });
  });

  it('injects zero backdrop-filter CSS, reserves #ff3b5c for negative debuffs, and positions status strip cleanly above item passives', () => {
    withFakeDom(({ head, body }) => {
      const hud = createTestHud(body);
      const styleEl = head.findFirst((el) => el.id === 'bl-m0-hud-styles');
      expect(styleEl).not.toBeNull();

      const css = styleEl!.textContent;
      expect(css).not.toMatch(/backdrop-filter/i);
      expect(css).toContain('.bl-hud-player-statuses');
      expect(css).toMatch(/\.bl-hud-player-statuses\s*\{[^}]*bottom:\s*108px/);
      expect(css).toMatch(/\.bl-hud-player-statuses\.has-item-passives\s*\{[^}]*bottom:\s*134px/);
      expect(css).toContain('.is-guide-pulse:not(.is-cc-locked):not(.is-fallen)');

      // Positive buff capsule classes must never use danger red (#ff3b5c / 255, 59, 92)
      for (const cls of ['is-buff-gold', 'is-buff-emerald', 'is-buff-cyan']) {
        const blockMatch = css.match(
          new RegExp(`\\.bl-hud-status-pill\\.${cls}\\s*\\{[^}]*\\}`),
        );
        expect(blockMatch).not.toBeNull();
        expect(blockMatch![0]).not.toMatch(/#ff3b5c|255,\s*59,\s*92/i);
      }

      hud.destroy();
      expect(head.findFirst((el) => el.id === 'bl-m0-hud-styles')).toBeNull();
    });
  });

  it('aligns HUD quick-repair tower selection with H hotkey (ratio -> hp -> inner > wall > outer -> id) and shows fortify_craft shield tooltip with 60Hz cache', () => {
    const baseView = createWaveWorldView('ironwall');
    const leftOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
    )!;
    const rightOuter = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'outer',
    )!;
    const midWall = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'wall',
    )!;
    const rightInner = baseView.units.find(
      (u) => u.kind === 'tower' && u.lane === 'right' && u.towerTier === 'inner',
    )!;
    expect(leftOuter).toBeDefined();
    expect(rightOuter).toBeDefined();
    expect(midWall).toBeDefined();
    expect(rightInner).toBeDefined();

    withFakeDom(({ body }) => {
      const repairedIds: number[] = [];
      const hud = createTestHud(body, buildHeroSkillSpecs('ironwall'), {
        onRepairTower: (towerId) => {
          repairedIds.push(towerId);
        },
      });
      const repairBtn = body.findFirst((el) => el.dataset.testid === 'hud-repair-btn')!;
      expect(repairBtn).not.toBeNull();

      // 1. Equal HP ratio & equal absolute HP across outer/wall/inner -> inner wins
      const tieAllTiersView: SimWorldView = {
        ...baseView,
        economy: { ...baseView.economy, gold: 500 },
        doctrines: { active: ['rapid_turrets'], pendingOffer: null },
        units: baseView.units.map((u) => {
          if (u.id === leftOuter.id || u.id === midWall.id || u.id === rightInner.id) {
            return { ...u, hp: 500, maxHp: 1000 };
          }
          return u;
        }),
      };
      hud.update(tieAllTiersView, []);
      expect(repairBtn.classList.contains('is-hidden')).toBe(false);
      expect(repairBtn.title).not.toContain('筑城+200盾');
      dispatchClick(repairBtn);
      expect(repairedIds).toEqual([rightInner.id]);

      // 2. Equal HP ratio & equal absolute HP across outer/wall -> wall beats outer
      const tieWallOuterView: SimWorldView = {
        ...tieAllTiersView,
        tick: tieAllTiersView.tick + 1,
        units: baseView.units.map((u) => {
          if (u.id === leftOuter.id || u.id === midWall.id) {
            return { ...u, hp: 500, maxHp: 1000 };
          }
          return u;
        }),
      };
      hud.update(tieWallOuterView, []);
      dispatchClick(repairBtn);
      expect(repairedIds).toEqual([rightInner.id, midWall.id]);

      // 3. Equal ratio with lower absolute HP -> lower absolute HP wins (matches H hotkey)
      const lowerAbsHpView: SimWorldView = {
        ...tieAllTiersView,
        tick: tieAllTiersView.tick + 2,
        units: baseView.units.map((u) => {
          if (u.id === leftOuter.id) {
            return { ...u, hp: 500, maxHp: 1000 };
          }
          if (u.id === rightInner.id) {
            return { ...u, hp: 1000, maxHp: 2000 };
          }
          return u;
        }),
      };
      hud.update(lowerAbsHpView, []);
      dispatchClick(repairBtn);
      expect(repairedIds).toEqual([rightInner.id, midWall.id, leftOuter.id]);

      // 4. Equal ratio, equal HP, equal tier -> lower EntityId wins even when unit order is reversed
      const [lowOuter, highOuter] =
        leftOuter.id < rightOuter.id ? [leftOuter, rightOuter] : [rightOuter, leftOuter];
      const reversedOuterTieUnits = [...baseView.units].reverse().map((u) => {
        if (u.id === lowOuter.id || u.id === highOuter.id) {
          return { ...u, hp: 500, maxHp: 1000 };
        }
        return u;
      });
      hud.update(
        { ...tieAllTiersView, tick: tieAllTiersView.tick + 3, units: reversedOuterTieUnits },
        [],
      );
      dispatchClick(repairBtn);
      expect(repairedIds).toEqual([rightInner.id, midWall.id, leftOuter.id, lowOuter.id]);

      // 5. Active fortify_craft doctrine appends ' · 筑城+200盾' to repairBtn.title and caches at 60Hz
      const fortifyView: SimWorldView = {
        ...tieAllTiersView,
        tick: tieAllTiersView.tick + 4,
        doctrines: { active: ['fortify_craft'], pendingOffer: null },
      };
      hud.update(fortifyView, []);
      expect(repairBtn.title).toContain(' · 筑城+200盾');

      const baselineTitleWrites = repairBtn.titleWrites;
      hud.update({ ...fortifyView, tick: fortifyView.tick + 1 }, []);
      expect(repairBtn.titleWrites).toBe(baselineTitleWrites);

      // reset() clears cached repair title so a fresh match without fortify_craft drops the shield hint
      hud.reset();
      hud.update({ ...tieAllTiersView, tick: fortifyView.tick + 2 }, []);
      expect(repairBtn.title).not.toContain('筑城+200盾');

      hud.destroy();
    });
  });

  it('focuses beacon position and records focused_lane onboarding on beacon HP bar click, and clears cache on reset()', () => {
    const baseView = createWaveWorldView('windplume');
    const beacon = baseView.units.find((u) => u.id === baseView.beaconId)!;
    expect(beacon).toBeDefined();

    withFakeDom(({ head, body }) => {
      const focusedPoints: Vec2[] = [];
      const hud = createTestHud(body, buildHeroSkillSpecs('windplume'), {
        onFocusPoint: (pos) => {
          focusedPoints.push(pos);
        },
      });
      const onbSpy = vi.spyOn(hud, 'notifyOnboardingAction');
      const beaconBlock = body.findFirst((el) => el.dataset.testid === 'hud-beacon-block')!;
      expect(beaconBlock).not.toBeNull();
      expect(beaconBlock.classList.contains('is-interactive')).toBe(true);
      expect(beaconBlock.title).toBe('点击切镜回看烽火台');

      // Preserves swallowPointerDown so pointerdown never leaks into Phaser canvas
      let stopped = false;
      for (const h of beaconBlock.listeners.get('pointerdown') ?? []) {
        h({
          stopPropagation() {
            stopped = true;
          },
        });
      }
      expect(stopped).toBe(true);

      // Clicking before any update has no cached beacon position
      dispatchClick(beaconBlock);
      expect(focusedPoints).toEqual([]);
      expect(onbSpy).not.toHaveBeenCalled();

      // After update, clicking focuses beacon.pos and notifies onboarding
      hud.update(baseView, []);
      dispatchClick(beaconBlock);
      expect(focusedPoints).toEqual([{ x: beacon.pos.x, y: beacon.pos.y }]);
      expect(onbSpy).toHaveBeenCalledWith('focused_lane');

      // reset() clears currentBeaconPos so stale clicks do not fire before next update
      hud.reset();
      dispatchClick(beaconBlock);
      expect(focusedPoints).toHaveLength(1);

      const styleEl = head.findFirst((el) => el.id === 'bl-m0-hud-styles')!;
      expect(styleEl.textContent).toContain('.bl-hud-beacon-block.is-interactive');
      expect(styleEl.textContent).toMatch(/\.bl-hud-beacon-block\.is-interactive\s*\{[^}]*cursor:\s*pointer/);
      expect(styleEl.textContent).toContain(
        '.bl-hud-beacon-block.is-interactive:not(.is-under-attack):hover .bl-hud-bar-track',
      );

      hud.destroy();

      // Without onFocusPoint callback, beacon block stays non-interactive with no click listener
      const nonInteractiveHud = createTestHud(body, buildHeroSkillSpecs('windplume'));
      const plainBeaconBlock = body.findFirst((el) => el.dataset.testid === 'hud-beacon-block')!;
      expect(plainBeaconBlock.classList.contains('is-interactive')).toBe(false);
      expect(plainBeaconBlock.title).toBe('');
      expect(plainBeaconBlock.listeners.get('click')).toBeUndefined();
      nonInteractiveHud.destroy();
    });
  });

  it('mounts skill reject feedback classes for 220ms, resets slot timer on repeat trigger, and cleans timers/classes on reset() and destroy()', () => {
    const baseView = createWaveWorldView('ironwall');
    const skills = buildHeroSkillSpecs('ironwall');

    vi.useFakeTimers();
    try {
      withFakeDom(({ head, body }) => {
        const hud = createTestHud(body, skills);
        const qBtn = getSkillCard(body, 'Q').button;
        const wBtn = getSkillCard(body, 'W').button;
        const eBtn = getSkillCard(body, 'E').button;
        const rBtn = getSkillCard(body, 'R').button;

        // 1. Class mapping for all 6 reject reasons
        hud.flashSkillCastRejected('Q', 'oom');
        hud.flashSkillCastRejected('W', 'cc');
        hud.flashSkillCastRejected('E', 'root');
        hud.flashSkillCastRejected('R', 'fallen');
        expect(qBtn.classList.contains('is-reject-oom')).toBe(true);
        expect(wBtn.classList.contains('is-reject-cc')).toBe(true);
        expect(eBtn.classList.contains('is-reject-cc')).toBe(true);
        expect(rBtn.classList.contains('is-reject-cc')).toBe(true);

        // 60Hz HUD update must NOT wipe active reject classes
        hud.update(baseView, []);
        expect(qBtn.classList.contains('is-reject-oom')).toBe(true);
        expect(wBtn.classList.contains('is-reject-cc')).toBe(true);

        // Switching reason on same slot replaces previous reject class cleanly
        hud.flashSkillCastRejected('Q', 'cd');
        hud.flashSkillCastRejected('W', 'locked');
        expect(qBtn.classList.contains('is-reject-oom')).toBe(false);
        expect(qBtn.classList.contains('is-reject-cd')).toBe(true);
        expect(wBtn.classList.contains('is-reject-cc')).toBe(false);
        expect(wBtn.classList.contains('is-reject-cd')).toBe(true);

        // 2. Repeat trigger resets timer for that slot while other slots expire at 220ms
        vi.advanceTimersByTime(150);
        expect(qBtn.classList.contains('is-reject-cd')).toBe(true);
        hud.flashSkillCastRejected('Q', 'oom');
        expect(qBtn.classList.contains('is-reject-oom')).toBe(true);
        expect(qBtn.classList.contains('is-reject-cd')).toBe(false);

        vi.advanceTimersByTime(100); // t=250ms: W/E/R past 220ms, Q only 100ms into fresh timer
        expect(wBtn.classList.contains('is-reject-cd')).toBe(false);
        expect(eBtn.classList.contains('is-reject-cc')).toBe(false);
        expect(rBtn.classList.contains('is-reject-cc')).toBe(false);
        expect(qBtn.classList.contains('is-reject-oom')).toBe(true);

        vi.advanceTimersByTime(120); // t=370ms: Q hits 220ms and clears
        expect(qBtn.classList.contains('is-reject-oom')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);

        // 3. reset() clears all 4 slot timers and removes all reject classes immediately
        hud.flashSkillCastRejected('Q', 'oom');
        hud.flashSkillCastRejected('W', 'cc');
        hud.flashSkillCastRejected('E', 'root');
        hud.flashSkillCastRejected('R', 'cd');
        expect(vi.getTimerCount()).toBe(4);
        hud.reset();
        expect(vi.getTimerCount()).toBe(0);
        for (const slot of SLOTS) {
          const btn = getSkillCard(body, slot).button;
          expect(btn.classList.contains('is-reject-oom')).toBe(false);
          expect(btn.classList.contains('is-reject-cc')).toBe(false);
          expect(btn.classList.contains('is-reject-cd')).toBe(false);
        }

        // Verify reject CSS rules are injected without backdrop-filter and beat onboarding spotlight / fallen dimness
        const css = head.findFirst((el) => el.id === 'bl-m0-hud-styles')!.textContent;
        expect(css).not.toMatch(/backdrop-filter/i);
        expect(css).toContain('@keyframes bl-skill-reject-shake');
        expect(css).toContain('.bl-hud-skill-card.is-reject-oom');
        expect(css).toContain('.bl-hud-skill-card.is-reject-cc');
        expect(css).toContain('.bl-hud-skill-card.is-fallen.is-reject-cc');
        expect(css).toContain('.bl-hud-skill-card.is-reject-cd');
        expect(css).toContain('.bl-hud-skill-card.is-cc-locked.is-cc-root.is-reject-cd');
        expect(css).toContain(
          '.is-guide-pulse:not(.is-cc-locked):not(.is-fallen):not(.is-reject-oom):not(.is-reject-cc):not(.is-reject-cd)',
        );

        // 4. destroy() clears all 4 slot timers & reject classes and ignores subsequent calls
        hud.flashSkillCastRejected('Q', 'oom');
        hud.flashSkillCastRejected('W', 'fallen');
        hud.flashSkillCastRejected('E', 'locked');
        hud.flashSkillCastRejected('R', 'cd');
        expect(vi.getTimerCount()).toBe(4);
        hud.destroy();
        expect(vi.getTimerCount()).toBe(0);
        for (const btn of [qBtn, wBtn, eBtn, rBtn]) {
          expect(btn.classList.contains('is-reject-oom')).toBe(false);
          expect(btn.classList.contains('is-reject-cc')).toBe(false);
          expect(btn.classList.contains('is-reject-cd')).toBe(false);
        }
        hud.flashSkillCastRejected('Q', 'oom');
        expect(vi.getTimerCount()).toBe(0);
        expect(qBtn.classList.contains('is-reject-oom')).toBe(false);
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
