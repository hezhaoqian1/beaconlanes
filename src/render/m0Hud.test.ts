import { describe, expect, it, vi } from 'vitest';
import {
  SIM_TICK_RATE,
  type BattlefieldDoctrineId,
  type CanonicalHeroId,
  type SimWorldView,
  type SkillSlot,
  type StatusEffect,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../sim/contracts.ts';
import { SimWorld } from '../sim/core/world.ts';
import { getDoctrineConfig } from '../sim/core/doctrine.ts';
import {
  CINDER_AURA_BASE_DPS,
  CINDER_AURA_MAX_HP_RATIO,
  EMBER_BLESSING_HEAL_SHIELD_BONUS,
  IRON_THORNS_BASE_DAMAGE,
  IRON_THORNS_MAX_HP_RATIO,
  LIFELINE_BASTION_HP_THRESHOLD,
  LIFELINE_BASTION_SHIELD_BASE,
  LIFELINE_BASTION_SHIELD_HP_RATIO,
  SPELLBLADE_VERSE_AP_RATIO,
  SPELLBLADE_VERSE_BASE_DAMAGE,
  UNYIELDING_MEND_HEAL_HP_RATIO,
} from '../sim/items/passives.ts';
import {
  ASTRAL_AMPLIFY_MULTIPLIER,
  BLOOD_TIDE_BONUS_AD,
  BLOOD_TIDE_HP_THRESHOLD,
} from '../sim/items/stats.ts';
import { createHeroSystem, type ItemPassivesHudSnapshot } from '../sim/heroes/hooks.ts';
import {
  createMinion,
  createRiftCallerMinion,
  createSpireHexerMinion,
} from '../sim/lanes/units.ts';
import {
  createLaneAlertTracker,
  evaluateLaneAlerts,
  evaluateLaneAlertsScratch,
} from './laneAlerts.ts';
import {
  computeMinimapProjection,
  drawMinimapStaticBackdrop,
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
  readonly style: Record<string, string> & { setProperty: (name: string, value: string) => void };
  readonly classList = new FakeClassList();
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  innerHTMLWrites = 0;
  classNameWrites = 0;
  textContentWrites = 0;
  titleWrites = 0;
  styleWrites = 0;
  readonly stylePropWrites: Record<string, number> = Object.create(null) as Record<string, number>;
  private _className = '';
  private _textContent = '';
  private _title = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    const store = Object.create(null) as Record<string, string>;
    const propWrites = this.stylePropWrites;
    const setProperty = (name: string, value: string): void => {
      this.styleWrites += 1;
      propWrites[name] = (propWrites[name] ?? 0) + 1;
      store[name] = value;
    };
    const self = this;
    this.style = new Proxy(
      store as Record<string, string> & { setProperty: (name: string, value: string) => void },
      {
        get(target, prop): unknown {
          if (prop === 'setProperty') {
            return setProperty;
          }
          if (typeof prop === 'string') {
            return store[prop];
          }
          return Reflect.get(target, prop);
        },
        set(target, prop, value: unknown): boolean {
          if (typeof prop === 'string' && prop !== 'setProperty') {
            self.styleWrites += 1;
            propWrites[prop] = (propWrites[prop] ?? 0) + 1;
            store[prop] = String(value);
            return true;
          }
          return Reflect.set(target, prop, value);
        },
      },
    );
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
      expect(css).toMatch(
        /\.bl-hud-player-statuses\.has-item-passives\s*\{[^}]*transform:\s*translateX\(-50%\)\s*translateY\(-26px\)/,
      );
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

  it('syncs all 5 item passive pill hover titles with live AP/maxHp and beacon_censer (+22%) estimates while keeping zero 60Hz DOM writes', () => {
    const baseView = createWaveWorldView('starspark');
    const skills = buildHeroSkillSpecs('starspark');
    const allReadySnap: ItemPassivesHudSnapshot = {
      hasLifelineBastion: true,
      lifelineReady: true,
      lifelineCooldownRemainingSeconds: 0,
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
      ambushReady: true,
      ambushCooldownRemainingSeconds: 0,
    };

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, skills);
      const passivesBar = body.findFirst((el) => el.dataset.testid === 'hud-item-passives')!;
      expect(passivesBar).not.toBeNull();
      const [lifelinePill, unyieldingPill, spellbladePill, volleyPill, ambushPill] =
        passivesBar.children;

      // 1. Single-arg call before any update() -> clean static fallback matching Slice I6 constants
      hud.setItemPassivesSnapshot(allReadySnap);
      expect(passivesBar.classList.contains('is-visible')).toBe(true);
      expect(lifelinePill.title).toBe('星磐卫盾「镇岳」：血量跌破 35% 自动触发护盾');
      expect(unyieldingPill.title).toBe('坚韧战袍「不屈」：受控或吃重击自动回复 6% 最大生命');
      expect(spellbladePill.title).toBe('编年星典「连章」：下次普攻附带额外魔法爆发');
      expect(volleyPill.title).toContain('4% 当前生命物理附伤');
      expect(volleyPill.title).toContain('单次上限 85');
      expect(ambushPill.title).toContain('>70%');
      expect(ambushPill.title).toContain('+15%');
      expect(lifelinePill.title).not.toContain('当前约');

      // 2. Explicit 2-arg liveStats (no beacon_censer): AP=200 -> 75; maxHp=2000 -> lifeline 580, mend 120
      hud.setItemPassivesSnapshot(allReadySnap, {
        abilityPower: 200,
        maxHp: 2000,
        hasEmberBlessing: false,
      });
      expect(lifelinePill.title).toContain('当前约 580');
      expect(lifelinePill.title).not.toContain('含祝祷');
      expect(unyieldingPill.title).toContain('当前约 120');
      expect(unyieldingPill.title).not.toContain('含祝祷');
      expect(spellbladePill.title).toContain('当前约 75 税前魔伤');

      // 3. Non-finite / zero guard on explicit liveStats must never emit NaN or stale estimates
      hud.setItemPassivesSnapshot(allReadySnap, {
        abilityPower: Number.NaN,
        maxHp: 0,
        hasEmberBlessing: true,
      });
      for (const pill of passivesBar.children) {
        expect(pill.title).not.toContain('NaN');
        expect(pill.title).not.toContain('当前约');
      }

      // 4. Single-arg BattleScene flow: update() caches playerHero stats and refreshes titles when equipping beacon_censer
      hud.setItemPassivesSnapshot(allReadySnap);
      const baseHeroView = withPlayerHeroPatch(
        baseView,
        {
          maxHp: 2000,
          hp: 2000,
          abilityPower: 200,
          items: ['bastion_aegis', 'warden_mantle', 'chronicle_codex'],
        },
        { tick: 130 },
      );
      hud.update(baseHeroView, []);
      expect(lifelinePill.title).toContain('当前约 580');
      expect(lifelinePill.title).not.toContain('含祝祷');
      expect(unyieldingPill.title).toContain('当前约 120');
      expect(spellbladePill.title).toContain('当前约 75 税前魔伤');

      // Equip beacon_censer (+22%): lifeline 580*1.22=707.6->708; mend 120*1.22=146.4->146; spellblade unaffected (75)
      const censerHeroView = withPlayerHeroPatch(
        baseView,
        {
          maxHp: 2000,
          hp: 2000,
          abilityPower: 200,
          items: ['bastion_aegis', 'warden_mantle', 'chronicle_codex', 'beacon_censer'],
        },
        { tick: 131 },
      );
      hud.update(censerHeroView, []);
      expect(lifelinePill.title).toContain('当前约 708，含祝祷+22%');
      expect(unyieldingPill.title).toContain('当前约 146，含祝祷+22%');
      expect(spellbladePill.title).toContain('当前约 75 税前魔伤');

      // 5. 60Hz steady-state: repeated setItemPassivesSnapshot + update with unchanged stats => ZERO extra DOM writes
      const baselineTitleWrites = passivesBar.children.map((p) => p.titleWrites);
      const baselineTextWrites = passivesBar.children.map((p) => p.textContentWrites);
      const baselineClassWrites = passivesBar.children.map((p) => p.classNameWrites);
      const baselineBarClassWrites = passivesBar.classList.writes;

      hud.setItemPassivesSnapshot(allReadySnap);
      hud.update({ ...censerHeroView, tick: 132 }, []);
      hud.setItemPassivesSnapshot(allReadySnap);
      hud.update({ ...censerHeroView, tick: 133 }, []);

      expect(passivesBar.children.map((p) => p.titleWrites)).toEqual(baselineTitleWrites);
      expect(passivesBar.children.map((p) => p.textContentWrites)).toEqual(baselineTextWrites);
      expect(passivesBar.children.map((p) => p.classNameWrites)).toEqual(baselineClassWrites);
      expect(passivesBar.classList.writes).toBe(baselineBarClassWrites);

      // 5b. Selling beacon_censer + stat growth via update() drops +22% suffix and recalculates estimates immediately
      const soldCenserView = withPlayerHeroPatch(
        baseView,
        {
          maxHp: 2400,
          hp: 2400,
          abilityPower: 280,
          items: ['bastion_aegis', 'warden_mantle', 'chronicle_codex'],
        },
        { tick: 134 },
      );
      hud.update(soldCenserView, []);
      expect(lifelinePill.title).toContain('当前约 652');
      expect(lifelinePill.title).not.toContain('含祝祷');
      expect(unyieldingPill.title).toContain('当前约 144');
      expect(unyieldingPill.title).not.toContain('含祝祷');
      expect(spellbladePill.title).toContain('当前约 95 税前魔伤');

      // 6. Cooldown state + malformed ready-with-cd alignment + counting volley + reset() clearing cached player stats
      hud.setItemPassivesSnapshot(
        {
          ...allReadySnap,
          lifelineReady: true,
          lifelineCooldownRemainingSeconds: 9.2,
        },
        { abilityPower: 160, maxHp: 1500, hasEmberBlessing: false },
      );
      expect(lifelinePill.textContent).toBe('镇岳 10s');
      expect(lifelinePill.classList.contains('is-cd')).toBe(true);
      expect(lifelinePill.title).toContain('剩余 10s');

      const coolingSnap: ItemPassivesHudSnapshot = {
        ...allReadySnap,
        lifelineReady: false,
        lifelineCooldownRemainingSeconds: 21.4,
        unyieldingReady: false,
        unyieldingCooldownRemainingSeconds: 5.2,
        spellbladeReady: false,
        spellbladeCooldownRemainingSeconds: 1.5,
        tripleVolleyHits: 1,
        ambushReady: false,
        ambushCooldownRemainingSeconds: 3.3,
      };
      hud.setItemPassivesSnapshot(coolingSnap, {
        abilityPower: 160,
        maxHp: 1500,
        hasEmberBlessing: false,
      });
      expect(lifelinePill.title).toContain('剩余 22s');
      expect(lifelinePill.title).toContain('就绪护盾约 490');
      expect(unyieldingPill.title).toContain('剩余 6s');
      expect(unyieldingPill.title).toContain('就绪回血约 90');
      expect(spellbladePill.title).toContain('剩余 2s');
      expect(spellbladePill.title).toContain('下次触发约 65 税前魔伤');
      expect(volleyPill.title).toContain('1/3');
      expect(volleyPill.title).toContain('单次上限 85');
      expect(ambushPill.title).toContain('剩余 4s');
      expect(ambushPill.title).toContain('>70%');

      hud.reset();
      hud.setItemPassivesSnapshot(allReadySnap);
      expect(lifelinePill.title).toBe('星磐卫盾「镇岳」：血量跌破 35% 自动触发护盾');
      expect(lifelinePill.title).not.toContain('当前约');

      hud.destroy();
    });
  });

  it('mounts .is-just-ready shimmer on cooldown >0 -> 0 (0.48s normal / 0.72s R) and clears cleanly on expiry, CC, death, and reset()', () => {
    const baseView = createWaveWorldView('ironwall');
    const skills = buildHeroSkillSpecs('ironwall');

    withFakeDom(({ head, body }) => {
      const hud = createTestHud(body, skills);
      const qBtn = getSkillCard(body, 'Q').button;
      const wBtn = getSkillCard(body, 'W').button;
      const rBtn = getSkillCard(body, 'R').button;

      // 1. Put Q and R on cooldown (tick 100); W stays at 0
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 30, W: 0, E: 0, R: 60 } },
          { tick: 100 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      expect(wBtn.classList.contains('is-just-ready')).toBe(false);
      expect(rBtn.classList.contains('is-just-ready')).toBe(false);

      // 2. Both Q and R transition >0 -> 0 at tick 160 -> both mount .is-just-ready; W stays false
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } },
          { tick: 160 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(true);
      expect(rBtn.classList.contains('is-just-ready')).toBe(true);
      expect(wBtn.classList.contains('is-just-ready')).toBe(false);

      // 3. Exact duration bounds: 0.48s = 29t (tick 188 active, tick 189 expired) vs R 0.72s = 43t (tick 202 active, tick 203 expired)
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } },
          { tick: 188 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(true);
      expect(rBtn.classList.contains('is-just-ready')).toBe(true);

      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } },
          { tick: 189 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      expect(rBtn.classList.contains('is-just-ready')).toBe(true);

      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } },
          { tick: 202 },
        ),
        [],
      );
      expect(rBtn.classList.contains('is-just-ready')).toBe(true);

      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 } },
          { tick: 203 },
        ),
        [],
      );
      expect(rBtn.classList.contains('is-just-ready')).toBe(false);

      // 4. Stun during >0 -> 0 MUST NOT false-flash; stun arriving mid-shimmer clears immediately
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 12, W: 12, E: 0, R: 0 }, statuses: [] },
          { tick: 210 },
        ),
        [],
      );
      hud.update(
        withPlayerHeroPatch(
          baseView,
          {
            skillCooldownTicks: { Q: 0, W: 12, E: 0, R: 0 },
            statuses: [makeStatus('stun-cd-end', 'stun', 60)],
          },
          { tick: 220 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);

      // Clear stun and let W finish CD -> W flashes; stun mid-flash clears W immediately
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 230 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      expect(wBtn.classList.contains('is-just-ready')).toBe(true);

      hud.update(
        withPlayerHeroPatch(
          baseView,
          {
            skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
            statuses: [makeStatus('stun-mid-flash', 'stun', 60)],
          },
          { tick: 235 },
        ),
        [],
      );
      expect(wBtn.classList.contains('is-just-ready')).toBe(false);

      // 5. Death during >0 -> 0 MUST NOT flash; death mid-shimmer clears immediately
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, skillCooldownTicks: { Q: 15, W: 15, E: 0, R: 0 }, statuses: [] },
          { tick: 250 },
        ),
        [],
      );
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: false, hp: 0, skillCooldownTicks: { Q: 0, W: 15, E: 0, R: 0 }, statuses: [] },
          { tick: 260 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);

      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 270 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      expect(wBtn.classList.contains('is-just-ready')).toBe(true);

      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: false, hp: 0, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 275 },
        ),
        [],
      );
      expect(wBtn.classList.contains('is-just-ready')).toBe(false);

      // 5b. OOM during >0 -> 0 MUST NOT false-flash; free-recast override keeps cyan .is-free-recast unclobbered
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, mana: 0, skillCooldownTicks: { Q: 10, W: 10, E: 0, R: 0 }, statuses: [] },
          { tick: 280 },
        ),
        [],
      );
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, mana: 0, skillCooldownTicks: { Q: 0, W: 10, E: 0, R: 0 }, statuses: [] },
          { tick: 285 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-oom')).toBe(true);
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);

      hud.setSkillSlotOverride('Q', true, '回潮斩');
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, mana: 400, skillCooldownTicks: { Q: 8, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 288 },
        ),
        [],
      );
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, mana: 400, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 290 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-free-recast')).toBe(true);
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      hud.setSkillSlotOverride('Q', false);

      // 5c. setHeroSkills() clears prevCooldownTicks so hero swap never falsely flashes off-CD skills
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, mana: 400, skillCooldownTicks: { Q: 120, W: 0, E: 0, R: 180 }, statuses: [] },
          { tick: 292 },
        ),
        [],
      );
      hud.setHeroSkills(buildHeroSkillSpecs('windplume'));
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, mana: 400, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 294 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      expect(rBtn.classList.contains('is-just-ready')).toBe(false);
      hud.setHeroSkills(skills);

      // 6. reset() clears active .is-just-ready immediately
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, skillCooldownTicks: { Q: 20, W: 0, E: 0, R: 20 }, statuses: [] },
          { tick: 300 },
        ),
        [],
      );
      hud.update(
        withPlayerHeroPatch(
          baseView,
          { alive: true, hp: 1000, skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 }, statuses: [] },
          { tick: 320 },
        ),
        [],
      );
      expect(qBtn.classList.contains('is-just-ready')).toBe(true);
      expect(rBtn.classList.contains('is-just-ready')).toBe(true);

      hud.reset();
      expect(qBtn.classList.contains('is-just-ready')).toBe(false);
      expect(rBtn.classList.contains('is-just-ready')).toBe(false);

      // 7. CSS audit: excludes CC/fallen/reject, uses forwards fill-mode, and uses zero backdrop-filter or danger red
      const css = head.findFirst((el) => el.id === 'bl-m0-hud-styles')!.textContent;
      expect(css).not.toMatch(/backdrop-filter/i);
      expect(css).toContain(
        '.bl-hud-skill-card.is-just-ready:not(.is-cc-locked):not(.is-fallen):not(.is-reject-oom):not(.is-reject-cc):not(.is-reject-cd)',
      );
      expect(css).toContain(
        '.bl-hud-skill-card.is-ult.is-just-ready:not(.is-cc-locked):not(.is-fallen):not(.is-reject-oom):not(.is-reject-cc):not(.is-reject-cd)',
      );
      expect(css).toContain('animation: bl-skill-ready-shimmer 480ms ease-out forwards;');
      expect(css).toContain('animation: bl-skill-ult-ready-shimmer 720ms ease-out forwards;');
      const readyRuleMatch = css.match(/\.bl-hud-skill-card\.is-just-ready[^}]*\}/);
      expect(readyRuleMatch).not.toBeNull();
      expect(readyRuleMatch![0]).not.toMatch(/#ff3b5c|255,\s*59,\s*92/i);

      hud.destroy();
    });
  });

  it('distinguishes ordinary minions, priority enemy threats, channeling #ff3b5c rings, and topmost Boss crown on the minimap', () => {
    const baseView = createWaveWorldView('windplume');
    const skills = buildHeroSkillSpecs('windplume');

    const meleeMinion = createMinion(
      91001,
      'enemy',
      'mid',
      'melee',
      { x: 600, y: 400 },
      1,
      undefined,
      'standard_three_lane',
    );
    const siegeMinion = createMinion(
      91002,
      'enemy',
      'left',
      'siege',
      { x: 220, y: 420 },
      1,
      undefined,
      'standard_three_lane',
    );
    const bomberMinion = createMinion(
      91003,
      'enemy',
      'right',
      'bomber',
      { x: 980, y: 420 },
      1,
      undefined,
      'standard_three_lane',
    );
    const splitterElite = createMinion(
      91004,
      'enemy',
      'mid',
      'elite',
      { x: 600, y: 500 },
      1,
      'splitter',
      'standard_three_lane',
    );
    const frenzyElite = createMinion(
      91008,
      'enemy',
      'left',
      'elite',
      { x: 240, y: 480 },
      1,
      'frenzy',
      'standard_three_lane',
    );
    const spireHexer = createSpireHexerMinion(
      91005,
      'left',
      { x: 220, y: 520 },
      1,
      'standard_three_lane',
    );
    const riftCaller = createRiftCallerMinion(
      91006,
      'right',
      { x: 980, y: 520 },
      1,
      'standard_three_lane',
    );
    const bossUnit: UnitState = {
      ...meleeMinion,
      id: 91007,
      kind: 'boss',
      name: '裂垣铁颚',
      pos: { x: 600, y: 320 },
      hp: 3200,
      maxHp: 3200,
    };

    const hexChannelZone: ZoneEffectState = {
      id: 88001,
      team: 'enemy',
      sourceId: spireHexer.id,
      pos: { x: 220, y: 600 },
      radius: 54,
      remainingTicks: 60,
      totalTicks: 90,
      color: 0xff3b5c,
      isDangerToPlayer: true,
      label: '蚀塔咏唱',
    };
    const callerChannelZone: ZoneEffectState = {
      id: 88002,
      team: 'enemy',
      sourceId: riftCaller.id,
      pos: { x: 980, y: 580 },
      radius: 48,
      remainingTicks: 50,
      totalTicks: 72,
      color: 0xff3b5c,
      isDangerToPlayer: true,
      label: '唤潮裂隙',
    };

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, skills);

      const fillRectStyles: string[] = [];
      const fills: string[] = [];
      const strokes: string[] = [];
      const drawEvents: string[] = [];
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
          fillRectStyles.push(fillStyle);
          drawEvents.push(`rect:${fillStyle}`);
        },
        strokeRect: () => {
          strokes.push(strokeStyle);
          drawEvents.push(`strokeRect:${strokeStyle}`);
        },
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        fill: () => {
          fills.push(fillStyle);
          drawEvents.push(`fill:${fillStyle}`);
        },
        stroke: () => {
          strokes.push(strokeStyle);
          drawEvents.push(`stroke:${strokeStyle}`);
        },
        setLineDash: () => {},
      };
      (hud as unknown as { minimapCtx: unknown }).minimapCtx = mockCtx;

      const clearLog = (): void => {
        fillRectStyles.length = 0;
        fills.length = 0;
        strokes.length = 0;
        drawEvents.length = 0;
      };

      // 1. Ordinary melee minion only -> batched purple #c763ff square, no priority/channel markers
      clearLog();
      hud.update(
        { ...baseView, tick: 120, units: [...baseView.units, meleeMinion], zones: [] },
        [],
      );
      expect(fillRectStyles.filter((s) => s === '#c763ff')).toHaveLength(1);
      expect(fills).not.toContain('#ffaa3b');
      expect(fills).not.toContain('#f45bff');
      expect(fills).not.toContain('#c084fc');
      expect(fills).not.toContain('#ffffff');
      expect(strokes).not.toContain('#ff3b5c');

      // 2. Mixed ordinary + priority enemies WITHOUT active channeling zones
      hud.reset();
      clearLog();
      hud.update(
        {
          ...baseView,
          tick: 124,
          units: [
            ...baseView.units,
            meleeMinion,
            siegeMinion,
            bomberMinion,
            splitterElite,
            frenzyElite,
            spireHexer,
            riftCaller,
          ],
          zones: [],
        },
        [],
      );
      expect(fillRectStyles.filter((s) => s === '#c763ff')).toHaveLength(1);
      expect(fills.filter((c) => c === '#ffaa3b')).toHaveLength(2);
      expect(fills.filter((c) => c === '#f45bff')).toHaveLength(2);
      expect(fills.filter((c) => c === '#c084fc')).toHaveLength(2);
      expect(strokes).toContain('#f8f0ff');
      expect(strokes).not.toContain('#ff3b5c');
      expect(drawEvents.indexOf('fill:#ffaa3b')).toBeGreaterThan(
        drawEvents.lastIndexOf('rect:#c763ff'),
      );
      expect(drawEvents.indexOf('fill:#c084fc')).toBeGreaterThan(
        drawEvents.lastIndexOf('fill:#f45bff'),
      );

      // 3. Active channeling zones ("蚀塔咏唱" / "唤潮裂隙") + Boss crown:
      // Channeling casters get pulsing #ff3b5c ring + #ffffff core diamond; Boss #ff4f86 renders on top
      hud.reset();
      clearLog();
      hud.update(
        {
          ...baseView,
          tick: 128,
          units: [
            ...baseView.units,
            meleeMinion,
            siegeMinion,
            bomberMinion,
            splitterElite,
            frenzyElite,
            spireHexer,
            riftCaller,
            bossUnit,
          ],
          zones: [hexChannelZone, callerChannelZone],
        },
        [],
      );
      expect(strokes).toContain('#ff3b5c');
      expect(fills).toContain('#ffffff');
      expect(fills).not.toContain('#c084fc');
      expect(drawEvents.indexOf('stroke:#ff3b5c')).toBeGreaterThan(
        drawEvents.lastIndexOf('fill:#f45bff'),
      );
      expect(drawEvents.lastIndexOf('fill:#ff4f86')).toBeGreaterThan(
        drawEvents.lastIndexOf('stroke:#ff3b5c'),
      );

      // 4. Expired channeling zones (remainingTicks === 0) must NOT draw #ff3b5c danger rings
      hud.reset();
      clearLog();
      hud.update(
        {
          ...baseView,
          tick: 132,
          units: [...baseView.units, spireHexer, riftCaller],
          zones: [
            { ...hexChannelZone, remainingTicks: 0 },
            { ...callerChannelZone, remainingTicks: 0 },
          ],
        },
        [],
      );
      expect(strokes).not.toContain('#ff3b5c');
      expect(fills).toContain('#c084fc');

      // 5. reset() and destroy() clear pre-allocated minimap scratch buffers
      const internal = hud as unknown as {
        minimapPriorityEnemies: UnitState[];
        minimapChannelingIds: Set<number>;
      };
      expect(internal.minimapPriorityEnemies.length).toBeGreaterThan(0);
      hud.reset();
      expect(internal.minimapPriorityEnemies).toHaveLength(0);
      expect(internal.minimapChannelingIds.size).toBe(0);

      hud.update(
        {
          ...baseView,
          tick: 136,
          units: [...baseView.units, spireHexer],
          zones: [hexChannelZone],
        },
        [],
      );
      expect(internal.minimapPriorityEnemies).toHaveLength(1);
      expect(internal.minimapChannelingIds.has(spireHexer.id)).toBe(true);
      hud.destroy();
      expect(internal.minimapPriorityEnemies).toHaveLength(0);
      expect(internal.minimapChannelingIds.size).toBe(0);
    });
  });

  it('displays wave remaining-enemy/next-squad cadence -> cleanup .is-cleanup (excluding neutral beasts) and prep final 3s .is-prep-urgent', () => {
    const baseView = createWaveWorldView('windplume');
    const skills = buildHeroSkillSpecs('windplume');
    const enemy1 = createMinion(
      92001,
      'enemy',
      'left',
      'melee',
      { x: 220, y: 400 },
      1,
      undefined,
      'standard_three_lane',
    );
    const enemy2 = createMinion(
      92002,
      'enemy',
      'mid',
      'ranged',
      { x: 600, y: 420 },
      1,
      undefined,
      'standard_three_lane',
    );
    const deadEnemy: UnitState = {
      ...createMinion(
        92003,
        'enemy',
        'right',
        'melee',
        { x: 980, y: 400 },
        1,
        undefined,
        'standard_three_lane',
      ),
      alive: false,
      hp: 0,
    };
    const neutralBeast: UnitState = {
      ...enemy1,
      id: 92004,
      kind: 'beast',
      team: 'neutral',
      lane: null,
      name: '星林夜兽',
      alive: true,
    };
    const enemyKindBeast: UnitState = {
      ...neutralBeast,
      id: 92005,
      team: 'enemy',
    };

    withFakeDom(({ head, body }) => {
      const hud = createTestHud(body, skills);
      const phasePill = body.findFirst((el) => el.dataset.testid === 'hud-phase-pill')!;
      expect(phasePill).not.toBeNull();

      // 1. Wave phase with pending next squad: counts ONLY living non-beast enemies (2)
      hud.update(
        {
          ...baseView,
          phase: 'wave',
          tick: 120,
          phaseRemainingTicks: Math.round(7.2 * SIM_TICK_RATE),
          units: [...baseView.units, enemy1, enemy2, deadEnemy, neutralBeast, enemyKindBeast],
        },
        [],
      );
      expect(phasePill.textContent).toBe('余 2 敌 · 下批 8s');
      expect(phasePill.classList.contains('is-wave')).toBe(true);
      expect(phasePill.classList.contains('is-cleanup')).toBe(false);
      expect(phasePill.classList.contains('is-prep-urgent')).toBe(false);

      // 1b. 60Hz steady-state within the same rounded second => ZERO redundant DOM writes on phasePill
      const baselinePhaseTextWrites = phasePill.textContentWrites;
      const baselinePhaseClassWrites = phasePill.classList.writes;
      hud.update(
        {
          ...baseView,
          phase: 'wave',
          tick: 121,
          phaseRemainingTicks: Math.round(7.2 * SIM_TICK_RATE) - 1,
          units: [...baseView.units, enemy1, enemy2, deadEnemy, neutralBeast, enemyKindBeast],
        },
        [],
      );
      expect(phasePill.textContentWrites).toBe(baselinePhaseTextWrites);
      expect(phasePill.classList.writes).toBe(baselinePhaseClassWrites);

      // 2. Wave phase with phaseRemainingTicks === 0 -> cleanup text + .is-cleanup (excludes beasts)
      hud.update(
        {
          ...baseView,
          phase: 'wave',
          tick: 122,
          phaseRemainingTicks: 0,
          units: [...baseView.units, enemy1, deadEnemy, neutralBeast, enemyKindBeast],
        },
        [],
      );
      expect(phasePill.textContent).toBe('清缴 · 余 1 敌');
      expect(phasePill.classList.contains('is-wave')).toBe(true);
      expect(phasePill.classList.contains('is-cleanup')).toBe(true);
      expect(phasePill.classList.contains('is-prep-urgent')).toBe(false);

      // 3. Prep > 3s (4s): clears .is-wave, .is-cleanup, .is-prep-urgent
      hud.update(
        {
          ...baseView,
          phase: 'prep',
          tick: 123,
          phaseRemainingTicks: 4 * SIM_TICK_RATE,
          units: baseView.units,
        },
        [],
      );
      expect(phasePill.textContent).toBe('备战 4s');
      expect(phasePill.classList.contains('is-wave')).toBe(false);
      expect(phasePill.classList.contains('is-cleanup')).toBe(false);
      expect(phasePill.classList.contains('is-prep-urgent')).toBe(false);

      // 4. Prep final 3s..1s -> mounts .is-prep-urgent
      for (const ticks of [3 * SIM_TICK_RATE, 2 * SIM_TICK_RATE, 1]) {
        const expectedSec = Math.ceil(ticks / SIM_TICK_RATE);
        hud.update(
          {
            ...baseView,
            phase: 'prep',
            tick: 130 + expectedSec,
            phaseRemainingTicks: ticks,
            units: baseView.units,
          },
          [],
        );
        expect(phasePill.textContent).toBe(`备战 ${expectedSec}s`);
        expect(phasePill.classList.contains('is-prep-urgent')).toBe(true);
        expect(phasePill.classList.contains('is-cleanup')).toBe(false);
      }

      // 5. Leaving 1..3s (prep 0s) strips .is-prep-urgent immediately; reset() also clears it
      hud.update(
        {
          ...baseView,
          phase: 'prep',
          tick: 140,
          phaseRemainingTicks: 0,
          units: baseView.units,
        },
        [],
      );
      expect(phasePill.textContent).toBe('备战 0s');
      expect(phasePill.classList.contains('is-prep-urgent')).toBe(false);

      hud.update(
        {
          ...baseView,
          phase: 'prep',
          tick: 141,
          phaseRemainingTicks: 2 * SIM_TICK_RATE,
          units: baseView.units,
        },
        [],
      );
      expect(phasePill.classList.contains('is-prep-urgent')).toBe(true);
      hud.reset();
      expect(phasePill.textContent).toBe('备战');
      expect(phasePill.classList.contains('is-prep-urgent')).toBe(false);
      expect(phasePill.classList.contains('is-cleanup')).toBe(false);
      expect(phasePill.classList.contains('is-wave')).toBe(false);

      // CSS audit: .is-cleanup and .is-prep-urgent use zero danger red and zero backdrop-filter; wave label stays single-line
      const css = head.findFirst((el) => el.id === 'bl-m0-hud-styles')!.textContent;
      expect(css).not.toMatch(/backdrop-filter/i);
      const waveLabelBlock = css.match(/\.bl-hud-wave-label\s*\{[^}]*\}/);
      expect(waveLabelBlock).not.toBeNull();
      expect(waveLabelBlock![0]).toContain('white-space: nowrap');
      const cleanupBlock = css.match(/\.bl-hud-phase-pill\.is-wave\.is-cleanup\s*\{[^}]*\}/);
      const urgentBlock = css.match(/\.bl-hud-phase-pill\.is-prep-urgent\s*\{[^}]*\}/);
      expect(cleanupBlock).not.toBeNull();
      expect(urgentBlock).not.toBeNull();
      expect(cleanupBlock![0]).not.toMatch(/#ff3b5c|255,\s*59,\s*92/i);
      expect(urgentBlock![0]).not.toMatch(/#ff3b5c|255,\s*59,\s*92/i);

      hud.destroy();
    });
  });
});

describe('M0Hud Settlement Modal: 6-Slot Hero Items, Damage Share & Active Doctrine Pills', () => {
  function createThreeLaneSettlementFixture() {
    const heroSys = createHeroSystem();
    const world = new SimWorld({
      seed: 20261241,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      difficulty: 'normal',
      heroIds: ['starspark', 'ironwall', 'windplume'],
      companionLanes: ['left', 'right'],
      hooks: heroSys.hooks,
    });
    const baseView = world.getReadOnlyWorldView();
    const baseReport = world.getMatchSummary();
    return { baseView, baseReport };
  }

  it('renders 6-slot T2/T1 hero item chips with live AP/maxHp/ember +22% hover valuations, omits zero-item heroes, and handles both call orders', () => {
    const { baseView, baseReport } = createThreeLaneSettlementFixture();
    expect(baseReport.heroes).toHaveLength(3);
    const [hero0, hero1, hero2] = baseReport.heroes;

    const endView: SimWorldView = {
      ...baseView,
      phase: 'victory',
      wave: 20,
      tick: 24000,
      units: baseView.units.map((u) => {
        if (u.id === hero0.entityId) {
          return {
            ...u,
            maxHp: 1400,
            abilityPower: 180,
            items: [
              'chronicle_codex',
              'gale_recurve',
              'night_stiletto',
              'astral_scepter',
              'iron_blade',
              'strider_greaves',
              'oak_buckler', // 7th entry must be clipped at MAX_ITEM_SLOTS (6)
            ],
          };
        }
        if (u.id === hero1.entityId) {
          return {
            ...u,
            maxHp: 2000,
            abilityPower: 40,
            items: [
              'bastion_aegis',
              'warden_mantle',
              'beacon_censer',
              'fortress_cuirass',
              'ember_heart',
              'crimson_cleaver',
            ],
          };
        }
        if (u.id === hero2.entityId) {
          return {
            ...u,
            maxHp: 1300,
            abilityPower: 0,
            items: [],
          };
        }
        return u;
      }),
    };

    const assertEquippedSettlementDom = (body: FakeElement): void => {
      const heroRows = body.findAll((el) => el.classList.contains('bl-hud-hero-row'));
      expect(heroRows).toHaveLength(3);

      // Only heroes with items mount a settlement-hero-items strip; hero2 (empty bag) takes 0 DOM nodes
      const allItemStrips = body.findAll((el) => el.dataset.testid === 'settlement-hero-items');
      expect(allItemStrips).toHaveLength(2);
      expect(
        heroRows[2].findFirst((el) => el.dataset.testid === 'settlement-hero-items'),
      ).toBeNull();

      // Hero 0: 6 clipped slots mixing T2 (.is-t2 + ✦) and T1 (no .is-t2, no ✦) + AP spellblade valuation
      const h0Strip = heroRows[0].findFirst((el) => el.dataset.testid === 'settlement-hero-items')!;
      expect(h0Strip).not.toBeNull();
      const h0Chips = h0Strip.findAll((el) => el.dataset.testid === 'settlement-hero-item');
      expect(h0Chips).toHaveLength(6);

      expect(h0Chips[0].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[0].textContent).toBe('✦ 编年星典');
      const expectedSpellblade = Math.round(
        SPELLBLADE_VERSE_BASE_DAMAGE + 180 * SPELLBLADE_VERSE_AP_RATIO,
      );
      expect(h0Chips[0].title).toContain('编年星典（成装 · 1100g）');
      expect(h0Chips[0].title).toContain('法强 +45');
      expect(h0Chips[0].title).toContain('连章：');
      expect(h0Chips[0].title).toContain(`附加魔伤约 ${expectedSpellblade}`);

      expect(h0Chips[1].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[1].textContent).toBe('✦ 追风反曲弓');
      expect(h0Chips[1].title).toContain('单次上限 85');

      expect(h0Chips[2].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[2].textContent).toBe('✦ 暗夜穿云刺');
      expect(h0Chips[2].title).toContain('70%');

      expect(h0Chips[3].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[3].textContent).toBe('✦ 星图权杖');
      const expectedAstralBonusAp = Math.round(180 * (1 - 1 / ASTRAL_AMPLIFY_MULTIPLIER));
      expect(h0Chips[3].title).toContain(`增幅已提供约 +${expectedAstralBonusAp} 法强`);

      expect(h0Chips[4].classList.contains('is-t2')).toBe(false);
      expect(h0Chips[4].textContent).toBe('精铁短刃');
      expect(h0Chips[4].title).toContain('精铁短刃（基础装 · 300g）');
      expect(h0Chips[4].title).toContain('攻击 +14');

      expect(h0Chips[5].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[5].textContent).toBe('✦ 奔雷行军靴');

      // Hero 1: maxHp + ember_blessing (+22%) live valuations on all maxHp passives including blood_tide
      const h1Strip = heroRows[1].findFirst((el) => el.dataset.testid === 'settlement-hero-items')!;
      const h1Chips = h1Strip.findAll((el) => el.dataset.testid === 'settlement-hero-item');
      expect(h1Chips).toHaveLength(6);

      const emberMult = 1 + EMBER_BLESSING_HEAL_SHIELD_BONUS;
      const expectedLifelineShield = Math.round(
        (LIFELINE_BASTION_SHIELD_BASE + 2000 * LIFELINE_BASTION_SHIELD_HP_RATIO) * emberMult,
      );
      const expectedLifelineTriggerHp = Math.round(2000 * LIFELINE_BASTION_HP_THRESHOLD);
      expect(h1Chips[0].textContent).toBe('✦ 星磐卫盾');
      expect(h1Chips[0].title).toContain(`护盾约 ${expectedLifelineShield}`);
      expect(h1Chips[0].title).toContain(`血量 <${expectedLifelineTriggerHp}`);
      expect(h1Chips[0].title).toContain('含祝祷+22%');

      const expectedMendHeal = Math.round(2000 * UNYIELDING_MEND_HEAL_HP_RATIO * emberMult);
      expect(h1Chips[1].textContent).toBe('✦ 坚韧战袍');
      expect(h1Chips[1].title).toContain(`回复约 ${expectedMendHeal}`);
      expect(h1Chips[1].title).toContain('含祝祷+22%');

      expect(h1Chips[2].textContent).toBe('✦ 烽火祝祷炉');
      expect(h1Chips[2].title).toContain('+22%');

      const expectedThorns = Math.round(IRON_THORNS_BASE_DAMAGE + 2000 * IRON_THORNS_MAX_HP_RATIO);
      expect(h1Chips[3].textContent).toBe('✦ 烽垣重铠');
      expect(h1Chips[3].title).toContain(`反震魔伤约 ${expectedThorns}`);

      const expectedCinder = Math.round(CINDER_AURA_BASE_DPS + 2000 * CINDER_AURA_MAX_HP_RATIO);
      expect(h1Chips[4].textContent).toBe('✦ 余烬暖心甲');
      expect(h1Chips[4].title).toContain(`每秒灼烧魔伤约 ${expectedCinder}`);

      const expectedBloodTideHp = Math.round(2000 * BLOOD_TIDE_HP_THRESHOLD);
      expect(h1Chips[5].textContent).toBe('✦ 赤潮饮血刃');
      expect(h1Chips[5].title).toContain(`血量 <${expectedBloodTideHp} 触发`);
      expect(h1Chips[5].title).toContain(`攻击 +${BLOOD_TIDE_BONUS_AD}`);
    };

    withFakeDom(({ head, body }) => {
      // Order A: setSettlementSummary BEFORE update(victoryView)
      const hudA = createTestHud(body);
      hudA.setSettlementSummary(null, baseReport);
      // Before view arrives, no item strips are rendered (0px)
      expect(body.findAll((el) => el.dataset.testid === 'settlement-hero-items')).toHaveLength(0);
      hudA.update(endView, []);
      assertEquippedSettlementDom(body);

      // Removing beacon_censer on subsequent update refreshes cached modal key and drops +22% bonus
      const endViewNoCenser: SimWorldView = {
        ...endView,
        units: endView.units.map((u) =>
          u.id === hero1.entityId ? { ...u, items: ['bastion_aegis'] } : u,
        ),
      };
      hudA.update(endViewNoCenser, []);
      const updatedRows = body.findAll((el) => el.classList.contains('bl-hud-hero-row'));
      const aegisNoCenser = updatedRows[1].findFirst(
        (el) => el.dataset.testid === 'settlement-hero-item',
      )!;
      const baseShield = Math.round(
        LIFELINE_BASTION_SHIELD_BASE + 2000 * LIFELINE_BASTION_SHIELD_HP_RATIO,
      );
      expect(aegisNoCenser.title).toContain(`护盾约 ${baseShield}`);
      expect(aegisNoCenser.title).not.toContain('含祝祷');

      // Zero dynamic innerHTML inside settlement modal & zero backdrop-filter in HUD stylesheet
      const modalEl = body.findFirst((el) => el.dataset.testid === 'settlement-modal')!;
      expect(modalEl).not.toBeNull();
      expect(modalEl.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);
      const css = head.findFirst((el) => el.id === 'bl-m0-hud-styles')!.textContent;
      expect(css).not.toMatch(/backdrop-filter/i);
      expect(css).toContain('.bl-hud-hero-items');
      expect(css).toContain('.bl-hud-hero-item.is-t2');
      expect(css).toContain('.bl-hud-modal-doctrines.is-hidden');

      hudA.destroy();
    });

    withFakeDom(({ body }) => {
      // Order B: update(victoryView) BEFORE setSettlementSummary
      const hudB = createTestHud(body);
      hudB.update(endView, []);
      hudB.setSettlementSummary(null, baseReport);
      assertEquippedSettlementDom(body);
      hudB.destroy();
    });
  });

  it('displays compact damage share percentages summing to ~100% and guards zero-damage heroes and zero team total', () => {
    const { baseView, baseReport } = createThreeLaneSettlementFixture();
    const endView: SimWorldView = {
      ...baseView,
      phase: 'victory',
      wave: 20,
      tick: 24000,
    };

    const getDamageValueTexts = (body: FakeElement): string[] => {
      const heroRows = body.findAll((el) => el.classList.contains('bl-hud-hero-row'));
      return heroRows.map((row) => {
        const metrics = row.findFirst((el) => el.classList.contains('bl-hud-hero-metrics'))!;
        const dmgMetric = metrics.children[0];
        return dmgMetric.findFirst((el) => el.classList.contains('bl-hud-hero-metric-val'))!
          .textContent;
      });
    };

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);

      // 1. Standard 3-hero damage distribution: 12400 / 8200 / 5200 (total 25800 -> 48% + 32% + 20% = 100%)
      const normalReport = {
        ...baseReport,
        heroes: [
          { ...baseReport.heroes[0], damageDealt: 12400 },
          { ...baseReport.heroes[1], damageDealt: 8200 },
          { ...baseReport.heroes[2], damageDealt: 5200 },
        ],
      };
      hud.setSettlementSummary(null, normalReport);
      hud.update(endView, []);
      const normalTexts = getDamageValueTexts(body);
      expect(normalTexts).toEqual(['12.4k (48%)', '8,200 (32%)', '5,200 (20%)']);
      const pctSum = normalTexts.reduce((sum, txt) => {
        const match = txt.match(/\((\d+)%\)/);
        return sum + (match ? Number(match[1]) : 0);
      }, 0);
      expect(pctSum).toBe(100);

      // 2. One zero-damage hero alongside non-zero teammates keeps plain '0' (no NaN% / 0%)
      const partialZeroReport = {
        ...baseReport,
        heroes: [
          { ...baseReport.heroes[0], damageDealt: 6000 },
          { ...baseReport.heroes[1], damageDealt: 4000 },
          { ...baseReport.heroes[2], damageDealt: 0 },
        ],
      };
      hud.setSettlementSummary(null, partialZeroReport);
      hud.update(endView, []);
      expect(getDamageValueTexts(body)).toEqual(['6,000 (60%)', '4,000 (40%)', '0']);

      // 3. All heroes zero damage (teamTotalDamage === 0) renders plain '0' with zero NaN
      const allZeroReport = {
        ...baseReport,
        heroes: baseReport.heroes.map((h) => ({ ...h, damageDealt: 0 })),
      };
      hud.setSettlementSummary(null, allZeroReport);
      hud.update(endView, []);
      const zeroTexts = getDamageValueTexts(body);
      expect(zeroTexts).toEqual(['0', '0', '0']);
      expect(zeroTexts.every((t) => !t.includes('NaN') && !t.includes('%'))).toBe(true);

      // 4. Tiny positive damage (<0.5% share, e.g. 100 / 100,000) renders '100 (<1%)', never '(0%)',
      // while exact 0.5% rounds to '(1%)' and zero/sub-0.5 damage stays plain '0'
      const tinyShareReport = {
        ...baseReport,
        heroes: [
          { ...baseReport.heroes[0], damageDealt: 99900 },
          { ...baseReport.heroes[1], damageDealt: 100 },
          { ...baseReport.heroes[2], damageDealt: 0 },
        ],
      };
      hud.setSettlementSummary(null, tinyShareReport);
      hud.update(endView, []);
      expect(getDamageValueTexts(body)).toEqual(['99.9k (100%)', '100 (<1%)', '0']);

      const boundaryOnePctReport = {
        ...baseReport,
        heroes: [
          { ...baseReport.heroes[0], damageDealt: 99500 },
          { ...baseReport.heroes[1], damageDealt: 500 },
          { ...baseReport.heroes[2], damageDealt: 0 },
        ],
      };
      hud.setSettlementSummary(null, boundaryOnePctReport);
      hud.update(endView, []);
      expect(getDamageValueTexts(body)).toEqual(['99.5k (100%)', '500 (1%)', '0']);

      const subHalfDamageReport = {
        ...baseReport,
        heroes: [
          { ...baseReport.heroes[0], damageDealt: 99900 },
          { ...baseReport.heroes[1], damageDealt: 100 },
          { ...baseReport.heroes[2], damageDealt: 0.2 },
        ],
      };
      hud.setSettlementSummary(null, subHalfDamageReport);
      hud.update(endView, []);
      expect(getDamageValueTexts(body)).toEqual(['99.9k (100%)', '100 (<1%)', '0']);

      hud.destroy();
    });
  });

  it('guards NaN hero stats/metrics, unknown itemId, duplicate/illegal doctrine IDs, and keeps settlement hero row DOM references stable across identical end-phase frames', () => {
    const { baseView, baseReport } = createThreeLaneSettlementFixture();
    const rapidCfg = getDoctrineConfig('rapid_turrets');
    const groveCfg = getDoctrineConfig('grove_hunter');
    const [hero0, hero1] = baseReport.heroes;

    const malformedReport = {
      ...baseReport,
      heroes: [
        {
          ...baseReport.heroes[0],
          damageDealt: Number.NaN,
          damageTaken: Number.NaN,
          healingDone: Number.NaN,
          shieldGranted: Number.NaN,
        },
        {
          ...baseReport.heroes[1],
          damageDealt: 1000,
          damageTaken: 500,
          healingDone: 200,
          shieldGranted: 100,
        },
        {
          ...baseReport.heroes[2],
          damageDealt: 0,
          damageTaken: 0,
          healingDone: 0,
          shieldGranted: 0,
        },
      ],
    };

    const malformedEndView: SimWorldView = {
      ...baseView,
      phase: 'victory',
      wave: 20,
      tick: 24000,
      doctrines: {
        active: [
          'rapid_turrets',
          'rapid_turrets',
          'illegal_doctrine_xyz' as unknown as BattlefieldDoctrineId,
          'grove_hunter',
          '' as unknown as BattlefieldDoctrineId,
        ],
        pendingOffer: null,
      },
      units: baseView.units.map((u) => {
        if (u.id === hero0.entityId) {
          return {
            ...u,
            maxHp: Number.NaN,
            abilityPower: Number.NaN,
            items: ['bastion_aegis', 'chronicle_codex', 'unknown_relic_m2', ''],
          };
        }
        if (u.id === hero1.entityId) {
          return {
            ...u,
            maxHp: 2000,
            abilityPower: 120,
            items: ['iron_blade'],
          };
        }
        return u;
      }),
    };

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      hud.setSettlementSummary(null, malformedReport);
      hud.update(malformedEndView, []);

      // 1. NaN hero metrics never leak NaN into text or bar width styles
      const metricVals = body.findAll((el) => el.classList.contains('bl-hud-hero-metric-val'));
      const metricFills = body.findAll((el) => el.classList.contains('bl-hud-hero-metric-fill'));
      expect(metricVals.length).toBeGreaterThan(0);
      expect(metricVals.every((el) => !el.textContent.includes('NaN'))).toBe(true);
      expect(metricFills.every((el) => !el.style.width.includes('NaN'))).toBe(true);

      const heroRows = body.findAll((el) => el.classList.contains('bl-hud-hero-row'));
      expect(heroRows).toHaveLength(3);
      const h0DmgVal = heroRows[0]
        .findFirst((el) => el.classList.contains('bl-hud-hero-metrics'))!
        .children[0].findFirst((el) => el.classList.contains('bl-hud-hero-metric-val'))!;
      const h1DmgVal = heroRows[1]
        .findFirst((el) => el.classList.contains('bl-hud-hero-metrics'))!
        .children[0].findFirst((el) => el.classList.contains('bl-hud-hero-metric-val'))!;
      expect(h0DmgVal.textContent).toBe('0');
      expect(h1DmgVal.textContent).toBe('1,000 (100%)');

      // 2. NaN hero stats omit passive valuation safely (zero NaN) & unknown itemId falls back cleanly
      const h0Chips = heroRows[0].findAll((el) => el.dataset.testid === 'settlement-hero-item');
      expect(h0Chips).toHaveLength(3);
      expect(h0Chips[0].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[0].textContent).toBe('✦ 星磐卫盾');
      expect(h0Chips[0].title).toContain('星磐卫盾（成装 · 1200g）');
      expect(h0Chips[0].title).not.toContain('终局估值');
      expect(h0Chips[0].title).not.toContain('NaN');

      expect(h0Chips[1].classList.contains('is-t2')).toBe(true);
      expect(h0Chips[1].textContent).toBe('✦ 编年星典');
      expect(h0Chips[1].title).toContain('编年星典（成装 · 1100g）');
      expect(h0Chips[1].title).not.toContain('终局估值');
      expect(h0Chips[1].title).not.toContain('NaN');

      expect(h0Chips[2].classList.contains('is-t2')).toBe(false);
      expect(h0Chips[2].dataset.itemId).toBe('unknown_relic_m2');
      expect(h0Chips[2].textContent).toBe('unknown_relic_m2');
      expect(h0Chips[2].title).toBe('unknown_relic_m2');

      // 3. Duplicate & illegal doctrine IDs are deduplicated and sanitized in both pills and seed badge
      const doctrinesEl = body.findFirst((el) => el.dataset.testid === 'settlement-doctrines')!;
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(false);
      const doctrinePills = doctrinesEl.findAll(
        (el) => el.dataset.testid === 'settlement-doctrine-pill',
      );
      expect(doctrinePills).toHaveLength(2);
      expect(doctrinePills.map((p) => p.dataset.doctrineId)).toEqual([
        'rapid_turrets',
        'grove_hunter',
      ]);
      expect(doctrinePills[0].textContent).toBe(`✦ ${rapidCfg.label}`);
      expect(doctrinePills[1].textContent).toBe(`✦ ${groveCfg.label}`);
      const seedEl = body.findFirst((el) => el.classList.contains('bl-hud-modal-seed'))!;
      expect(seedEl.textContent).toContain(`军策·${rapidCfg.label}/${groveCfg.label}`);
      expect(seedEl.textContent).not.toContain('illegal_doctrine_xyz');

      // 4. Two consecutive identical end-phase SimWorldView frames reuse exact hero row DOM nodes (0 rebuilds)
      const modalHeroRowsEl = body.findFirst((el) => el.classList.contains('bl-hud-hero-rows'))!;
      const firstFrameRows = body.findAll((el) => el.classList.contains('bl-hud-hero-row'));
      const firstFrameItems = body.findAll((el) => el.dataset.testid === 'settlement-hero-item');
      const firstFramePills = body.findAll((el) => el.dataset.testid === 'settlement-doctrine-pill');
      const baselineRowClears = modalHeroRowsEl.textContentWrites;

      hud.update(malformedEndView, []);
      hud.update({ ...malformedEndView }, []);

      expect(modalHeroRowsEl.textContentWrites).toBe(baselineRowClears);
      const nextFrameRows = body.findAll((el) => el.classList.contains('bl-hud-hero-row'));
      const nextFrameItems = body.findAll((el) => el.dataset.testid === 'settlement-hero-item');
      const nextFramePills = body.findAll((el) => el.dataset.testid === 'settlement-doctrine-pill');
      expect(nextFrameRows).toHaveLength(firstFrameRows.length);
      for (let i = 0; i < firstFrameRows.length; i++) {
        expect(nextFrameRows[i]).toBe(firstFrameRows[i]);
      }
      expect(nextFrameItems).toHaveLength(firstFrameItems.length);
      for (let i = 0; i < firstFrameItems.length; i++) {
        expect(nextFrameItems[i]).toBe(firstFrameItems[i]);
      }
      expect(nextFramePills).toHaveLength(firstFramePills.length);
      for (let i = 0; i < firstFramePills.length; i++) {
        expect(nextFramePills[i]).toBe(firstFramePills[i]);
      }

      // 5. Illegal-only doctrines hide container cleanly without throwing
      hud.update(
        {
          ...malformedEndView,
          doctrines: {
            active: ['not_a_real_doctrine' as unknown as BattlefieldDoctrineId],
            pendingOffer: null,
          },
        },
        [],
      );
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(true);
      expect(doctrinesEl.children).toHaveLength(0);

      // Zero innerHTML writes anywhere inside settlement modal
      const modalEl = body.findFirst((el) => el.dataset.testid === 'settlement-modal')!;
      expect(modalEl.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);

      hud.destroy();
    });
  });

  it('renders active doctrine pills with full detail tooltips, hides when empty, preserves modalSeedEl, and cleans up on setSettlementSummary(null, null) and reset()', () => {
    const { baseView, baseReport } = createThreeLaneSettlementFixture();
    const rapidCfg = getDoctrineConfig('rapid_turrets');
    const groveCfg = getDoctrineConfig('grove_hunter');
    const ultCfg = getDoctrineConfig('ult_aftershock');

    const endViewWithDoctrines: SimWorldView = {
      ...baseView,
      phase: 'victory',
      wave: 20,
      tick: 24000,
      doctrines: {
        active: ['rapid_turrets', 'grove_hunter'],
        pendingOffer: null,
      },
      units: baseView.units.map((u) =>
        u.id === baseReport.heroes[0].entityId ? { ...u, items: ['iron_blade'] } : u,
      ),
    };
    const endViewNoDoctrines: SimWorldView = {
      ...endViewWithDoctrines,
      doctrines: undefined,
    };

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      const doctrinesEl = body.findFirst((el) => el.dataset.testid === 'settlement-doctrines')!;
      expect(doctrinesEl).not.toBeNull();
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(true);

      // 1. Active doctrines from view.doctrines.active render compact pills with detail tooltips while preserving modalSeedEl
      hud.setSettlementSummary(null, baseReport);
      hud.update(endViewWithDoctrines, []);

      expect(doctrinesEl.classList.contains('is-hidden')).toBe(false);
      const pills = doctrinesEl.findAll((el) => el.dataset.testid === 'settlement-doctrine-pill');
      expect(pills).toHaveLength(2);
      expect(pills[0].textContent).toBe(`✦ ${rapidCfg.label}`);
      expect(pills[0].title).toBe(`${rapidCfg.label}：${rapidCfg.detail}`);
      expect(pills[1].textContent).toBe(`✦ ${groveCfg.label}`);
      expect(pills[1].title).toBe(`${groveCfg.label}：${groveCfg.detail}`);

      const seedEl = body.findFirst((el) => el.classList.contains('bl-hud-modal-seed'))!;
      expect(seedEl.textContent).toContain(`军策·${rapidCfg.label}/${groveCfg.label}`);
      expect(seedEl.textContent).toContain(`#${baseView.seed}`);

      // 2. Empty/absent doctrines hides container cleanly
      hud.update(endViewNoDoctrines, []);
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(true);
      expect(doctrinesEl.children).toHaveLength(0);

      // 3. Optional activeDoctrines carried on report also renders pills when view.doctrines is absent
      const reportWithDoctrines = {
        ...baseReport,
        activeDoctrines: ['ult_aftershock'] as const,
      };
      hud.setSettlementSummary(null, reportWithDoctrines);
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(false);
      const reportPills = doctrinesEl.findAll(
        (el) => el.dataset.testid === 'settlement-doctrine-pill',
      );
      expect(reportPills).toHaveLength(1);
      expect(reportPills[0].textContent).toBe(`✦ ${ultCfg.label}`);
      expect(reportPills[0].title).toBe(`${ultCfg.label}：${ultCfg.detail}`);

      // 4. setSettlementSummary(null, null) clears doctrine pills and hero item containers completely
      hud.setSettlementSummary(null, null);
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(true);
      expect(doctrinesEl.children).toHaveLength(0);
      expect(body.findAll((el) => el.dataset.testid === 'settlement-hero-items')).toHaveLength(0);

      // 5. reset() clears doctrine pills and hero item containers completely
      hud.setSettlementSummary(null, baseReport);
      hud.update(endViewWithDoctrines, []);
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(false);
      expect(body.findAll((el) => el.dataset.testid === 'settlement-hero-items')).toHaveLength(1);

      hud.reset();
      expect(doctrinesEl.classList.contains('is-hidden')).toBe(true);
      expect(doctrinesEl.children).toHaveLength(0);
      expect(body.findAll((el) => el.dataset.testid === 'settlement-hero-items')).toHaveLength(0);

      // Zero innerHTML writes anywhere in settlement modal subtree
      const modalEl = body.findFirst((el) => el.dataset.testid === 'settlement-modal')!;
      expect(modalEl.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);

      hud.destroy();
    });
  });
});

describe('M0Hud Quality Audit Regressions (repro-first)', () => {
  it('[Render-Audit #1] reflects non-zero Altar progress on empty ring & pushback and drops W2-start copy after Wave 1', () => {
    const baseView = createWaveWorldView('ironwall');
    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      const altarChip = body.findFirst((el) => el.classList.contains('bl-hud-altar-chip'))!;
      const altarLabel = altarChip.children[0];
      const altarMeta = body.findFirst((el) => el.classList.contains('bl-hud-altar-meta'))!;
      expect(altarMeta).not.toBeNull();

      // W1 prep: inactive altar genuinely announces W2 activation
      hud.update({ ...baseView, wave: 1, phase: 'prep' }, []);
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: false,
        control: 0,
        owner: 'neutral',
        contested: false,
        buffRemainingTicks: 0,
        buffTotalTicks: 0,
        allyHeroesInside: 0,
        enemiesInside: 0,
        allyCaptures: 0,
        enemyCaptures: 0,
      });
      expect(altarMeta.textContent).toBe('W2 开启争夺');

      // Path A: Empty ring holding -90% enemy progress must NOT falsely show '中立 0%'
      hud.update({ ...baseView, wave: 3, phase: 'wave' }, []);
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: true,
        control: -90,
        owner: 'neutral',
        contested: false,
        buffRemainingTicks: 0,
        buffTotalTicks: 0,
        allyHeroesInside: 0,
        enemiesInside: 0,
        allyCaptures: 0,
        enemyCaptures: 0,
      });
      expect(altarMeta.textContent).toContain('90%');
      expect(altarMeta.textContent).not.toBe('中立 0%');

      // Path B: Ally hero pushing back enemy -80% progress must NOT falsely show '中立 0%'
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: true,
        control: -80,
        owner: 'neutral',
        contested: false,
        buffRemainingTicks: 0,
        buffTotalTicks: 0,
        allyHeroesInside: 1,
        enemiesInside: 0,
        allyCaptures: 0,
        enemyCaptures: 0,
      });
      expect(altarMeta.textContent).toContain('80%');
      expect(altarMeta.textContent).not.toBe('中立 0%');
      expect(altarLabel.textContent).not.toBe('');

      // Path C: Wave 10 prep with inactive neutral altar must NOT show stale 'W2 开启争夺'
      hud.update({ ...baseView, wave: 10, phase: 'prep' }, []);
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: false,
        control: 0,
        owner: 'neutral',
        contested: false,
        buffRemainingTicks: 0,
        buffTotalTicks: 0,
        allyHeroesInside: 0,
        enemiesInside: 0,
        allyCaptures: 0,
        enemyCaptures: 0,
      });
      expect(altarMeta.textContent).not.toBe('W2 开启争夺');

      hud.destroy();
    });
  });

  it('[Render-Audit #3 & #4] skips steady-state lane-pill/edge-alert classList.toggle writes and reuses cached minimap projection', () => {
    const baseView = createWaveWorldView('ironwall');
    const viewport = { x: 0, y: 0, width: 1280, height: 720 };
    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      // Warmup frame
      hud.update(baseView, [], viewport);

      const projBefore = (hud as unknown as { lastMinimapProjection: unknown })
        .lastMinimapProjection;
      const lanePills = body.findAll((el) => el.classList.contains('bl-hud-lane-pill'));
      const edgeAlerts = body.findAll((el) => el.classList.contains('bl-hud-edge-alert'));
      expect(lanePills).toHaveLength(3);
      expect(edgeAlerts).toHaveLength(3);

      const baselineWrites = [
        ...lanePills.map((el) => el.classList.writes),
        ...edgeAlerts.map((el) => el.classList.writes),
      ];

      // Steady-state frame with identical view & map dimensions
      hud.update(baseView, [], viewport);

      const afterWrites = [
        ...lanePills.map((el) => el.classList.writes),
        ...edgeAlerts.map((el) => el.classList.writes),
      ];
      expect(afterWrites).toEqual(baselineWrites);

      const projAfter = (hud as unknown as { lastMinimapProjection: unknown })
        .lastMinimapProjection;
      expect(projAfter).toBe(projBefore);

      hud.destroy();
    });
  });

  it('[Render-Audit #5 & #7] shows +22% move speed in beast_buff status tooltip and propagates fragile_fortress +455 repairHeal into W2 onboarding card', () => {
    const baseView = createWaveWorldView('ironwall');
    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      hud.setTowerRepairProfile(35, 455);

      const damagedTowerView: SimWorldView = {
        ...withPlayerHeroPatch(baseView, {
          statuses: [makeStatus('beast-live', 'beast_buff', SIM_TICK_RATE * 30, 0.22)],
        }),
        wave: 2,
        phase: 'wave',
        units: baseView.units.map((u) => {
          if (u.id === baseView.playerHeroId) {
            return {
              ...u,
              statuses: [makeStatus('beast-live', 'beast_buff', SIM_TICK_RATE * 30, 0.22)],
            };
          }
          if (u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer') {
            return { ...u, hp: Math.max(100, u.maxHp - 240) };
          }
          return u;
        }),
      };

      hud.update(damagedTowerView, []);

      // #5: beast_buff tooltip matches BEAST_BUFF_MAGNITUDE (+22% AS & +22% MS, never stale +10%)
      const beastPill = body.findFirst(
        (el) => el.classList.contains('bl-hud-status-pill') && el.dataset.kind === 'beast_buff',
      )!;
      expect(beastPill).not.toBeNull();
      expect(beastPill.title).toContain('移速 +22%');
      expect(beastPill.title).not.toContain('移速 +10%');

      // #7: W2 repair onboarding card reflects fragile_fortress +455 durability instead of hardcoded +350
      const onboardSub = body.findFirst((el) => el.classList.contains('bl-hud-onboarding-sub'))!;
      expect(onboardSub).not.toBeNull();
      expect(onboardSub.textContent).toContain('+455 耐久');
      expect(onboardSub.textContent).not.toContain('+350 耐久');

      hud.destroy();
    });
  });

  it('[Batch M2] guards setAltarView against NaN control (contested & neutral) with 0% fallback and zero NaN', () => {
    const baseView = createWaveWorldView('ironwall');
    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      const altarChip = body.findFirst((el) => el.classList.contains('bl-hud-altar-chip'))!;
      const altarLabel = altarChip.children[0];
      const altarMeta = body.findFirst((el) => el.classList.contains('bl-hud-altar-meta'))!;
      expect(altarChip).not.toBeNull();
      expect(altarMeta).not.toBeNull();

      hud.update({ ...baseView, wave: 3, phase: 'wave' }, []);

      // 1. Contested altar with NaN control safely falls back to 0% without leaking 'NaN'
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: true,
        control: Number.NaN,
        owner: 'neutral',
        contested: true,
        buffRemainingTicks: Number.NaN,
        buffTotalTicks: 0,
        allyHeroesInside: 1,
        enemiesInside: 1,
        allyCaptures: 0,
        enemyCaptures: 0,
      });
      expect(altarChip.classList.contains('is-visible')).toBe(true);
      expect(altarChip.classList.contains('is-contested')).toBe(true);
      expect(altarLabel.textContent).toBe('⚔ 星坛争夺中');
      expect(altarMeta.textContent).toBe('友 0%');
      expect(altarMeta.textContent).not.toContain('NaN');

      // 2. Uncontested active neutral altar with NaN control stays at '中立 0%'
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: true,
        control: Number.NaN,
        owner: 'neutral',
        contested: false,
        buffRemainingTicks: 0,
        buffTotalTicks: 0,
        allyHeroesInside: 0,
        enemiesInside: 0,
        allyCaptures: 0,
        enemyCaptures: 0,
      });
      expect(altarLabel.textContent).toBe('✦ 星渊古坛');
      expect(altarMeta.textContent).toBe('中立 0%');
      expect(altarMeta.textContent).not.toContain('NaN');

      // 3. Owned altar with NaN buffRemainingTicks avoids leaking 'NaNs'
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 135,
        active: true,
        control: Number.NaN,
        owner: 'ally',
        contested: false,
        buffRemainingTicks: Number.NaN,
        buffTotalTicks: 0,
        allyHeroesInside: 1,
        enemiesInside: 0,
        allyCaptures: 1,
        enemyCaptures: 0,
      });
      expect(altarLabel.textContent).toBe('✦ 星坛共鸣');
      expect(altarMeta.textContent).toBe('已占领');
      expect(altarMeta.textContent).not.toContain('NaN');

      hud.destroy();
    });
  });

  it('[P2-8 Perf] eliminates 60Hz tower matrix classList/title churn during chip damage while preserving threshold/upgrade/rebuild/throttled tooltip accuracy and clean reset', () => {
    const baseView = createWaveWorldView('ironwall');
    const makeTowerView = (
      tick: number,
      towerPatch: Partial<UnitState>,
      phase: SimWorldView['phase'] = 'wave',
    ): SimWorldView => ({
      ...baseView,
      phase,
      tick,
      units: baseView.units.map((u) =>
        u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer'
          ? { ...u, maxHp: 2000, ...towerPatch }
          : u,
      ),
    });

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      const towerRows = body.findAll((el) => el.classList.contains('bl-hud-tower-row'));
      expect(towerRows).toHaveLength(3);
      const midOuterCell = towerRows[1].findAll((el) => el.classList.contains('bl-hud-tower-cell'))[0];
      const midOuterFill = midOuterCell.findFirst((el) => el.classList.contains('bl-hud-tower-fill'))!;
      const midOuterText = midOuterCell.findFirst((el) =>
        el.classList.contains('bl-hud-tower-cell-text'),
      )!;
      expect(midOuterCell).toBeDefined();
      expect(midOuterFill).not.toBeNull();
      expect(midOuterText).not.toBeNull();

      // 1. Warmup frame at 90% HP (1800/2000)
      hud.update(makeTowerView(120, { hp: 1800, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterFill.style.width).toBe('90%');
      expect(midOuterText.textContent).toBe('前 90%');
      expect(midOuterCell.title).toContain('生命 1800/2000');

      const cellClassWrites0 = midOuterCell.classList.writes;
      const fillClassWrites0 = midOuterFill.classList.writes;
      const fillWidthWrites0 = midOuterFill.stylePropWrites.width ?? 0;
      const textWrites0 = midOuterText.textContentWrites;
      const titleWrites0 = midOuterCell.titleWrites;

      // 2. Continuous 60Hz chip damage within same 90% bucket across ticks 121..129 (< 15 ticks)
      for (let step = 1; step <= 9; step++) {
        hud.update(
          makeTowerView(120 + step, { hp: 1800 - step, shield: 0, towerLevel: 1, alive: true }),
          [],
        );
      }
      expect(midOuterCell.classList.writes).toBe(cellClassWrites0);
      expect(midOuterFill.classList.writes).toBe(fillClassWrites0);
      expect(midOuterFill.stylePropWrites.width ?? 0).toBe(fillWidthWrites0);
      expect(midOuterText.textContentWrites).toBe(textWrites0);
      expect(midOuterCell.titleWrites).toBe(titleWrites0);

      // 3. After >= 15 ticks with chip HP change (still 90%), title refreshes once while visuals stay untouched
      hud.update(makeTowerView(135, { hp: 1791, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterCell.classList.writes).toBe(cellClassWrites0);
      expect(midOuterFill.classList.writes).toBe(fillClassWrites0);
      expect(midOuterFill.stylePropWrites.width ?? 0).toBe(fillWidthWrites0);
      expect(midOuterText.textContentWrites).toBe(textWrites0);
      expect(midOuterCell.titleWrites).toBe(titleWrites0 + 1);
      expect(midOuterCell.title).toContain('生命 1791/2000');

      // 4. Dropping pct% (90% -> 89%) immediately updates fill/text/title even 1 tick later, without redundant classList churn
      hud.update(makeTowerView(136, { hp: 1780, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterFill.style.width).toBe('89%');
      expect(midOuterFill.stylePropWrites.width).toBe(fillWidthWrites0 + 1);
      expect(midOuterText.textContent).toBe('前 89%');
      expect(midOuterText.textContentWrites).toBe(textWrites0 + 1);
      expect(midOuterCell.titleWrites).toBe(titleWrites0 + 2);
      expect(midOuterCell.title).toContain('生命 1780/2000');
      expect(midOuterCell.classList.writes).toBe(cellClassWrites0);
      expect(midOuterFill.classList.writes).toBe(fillClassWrites0);

      // Steady-state >= 15 ticks later with NO HP change must keep titleWrites strictly at 0 delta
      hud.update(makeTowerView(151, { hp: 1780, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterCell.titleWrites).toBe(titleWrites0 + 2);

      // 5. Crossing <= 30% threshold within the same 30% pct bucket (602/2000 -> 600/2000) toggles is-warn -> is-low
      hud.update(makeTowerView(152, { hp: 602, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterFill.classList.contains('is-warn')).toBe(true);
      expect(midOuterFill.classList.contains('is-low')).toBe(false);
      const fillWritesBeforeLow = midOuterFill.classList.writes;

      hud.update(makeTowerView(153, { hp: 600, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterFill.classList.writes).toBeGreaterThan(fillWritesBeforeLow);
      expect(midOuterFill.classList.contains('is-warn')).toBe(false);
      expect(midOuterFill.classList.contains('is-low')).toBe(true);

      // 6. Tower upgrade updates level class, text superscript, and title immediately
      hud.update(makeTowerView(154, { hp: 600, shield: 0, towerLevel: 2, alive: true }), []);
      expect(midOuterCell.classList.contains('is-lv2')).toBe(true);
      expect(midOuterText.textContent).toBe('前² 30%');
      expect(midOuterCell.title).toContain('Lv.2');

      // 7. Tower ruined -> rebuilding -> rebuilt alive transitions update classes/fill/text/title cleanly
      hud.update(
        makeTowerView(155, { hp: 0, alive: false, towerRebuildWavesLeft: 0 }, 'wave'),
        [],
      );
      expect(midOuterCell.classList.contains('is-ruined')).toBe(true);
      expect(midOuterCell.classList.contains('is-lv2')).toBe(false);
      expect(midOuterFill.style.width).toBe('0%');
      expect(midOuterText.textContent).toBe('缺口');

      hud.update(
        makeTowerView(156, { hp: 0, alive: false, towerRebuildWavesLeft: 2 }, 'wave'),
        [],
      );
      expect(midOuterCell.classList.contains('is-building')).toBe(true);
      expect(midOuterCell.classList.contains('is-ruined')).toBe(false);
      expect(midOuterFill.classList.contains('is-building')).toBe(true);
      expect(midOuterFill.style.width).toBe('28%');
      expect(midOuterText.textContent).toBe('工·余2波');
      expect(midOuterCell.title).toContain('再过 2 波自动完工');

      const rebuildClassWrites = midOuterCell.classList.writes;
      const rebuildTitleWrites = midOuterCell.titleWrites;
      hud.update(
        makeTowerView(157, { hp: 0, alive: false, towerRebuildWavesLeft: 2 }, 'wave'),
        [],
      );
      expect(midOuterCell.classList.writes).toBe(rebuildClassWrites);
      expect(midOuterCell.titleWrites).toBe(rebuildTitleWrites);

      hud.update(
        makeTowerView(158, { hp: 2000, alive: true, towerLevel: 1, towerRebuildWavesLeft: 0 }),
        [],
      );
      expect(midOuterCell.classList.contains('is-building')).toBe(false);
      expect(midOuterFill.classList.contains('is-building')).toBe(false);
      expect(midOuterFill.style.width).toBe('100%');
      expect(midOuterText.textContent).toBe('前');
      expect(midOuterCell.title).toContain('生命 2000/2000');

      // 8. reset() clears towerMatrixUnitsScratch and per-cell caches cleanly (including title throttle tick)
      hud.reset();
      const scratchAfterReset = (
        hud as unknown as { towerMatrixUnitsScratch: Array<UnitState | null> }
      ).towerMatrixUnitsScratch;
      expect(scratchAfterReset).toHaveLength(9);
      expect(scratchAfterReset.every((slot) => slot === null)).toBe(true);
      expect(midOuterCell.title).toBe('');

      hud.update(makeTowerView(1, { hp: 1800, shield: 0, towerLevel: 1, alive: true }), []);
      expect(midOuterFill.style.width).toBe('90%');
      expect(midOuterText.textContent).toBe('前 90%');
      expect(midOuterCell.title).toContain('生命 1800/2000');
      expect(midOuterCell.innerHTMLWrites).toBe(0);

      hud.destroy();
      expect(scratchAfterReset.every((slot) => slot === null)).toBe(true);
    });
  });

  it('[P2-8 Perf] quantizes Boss bar widths to 0.5% and skips redundant name/classList/style writes during 60Hz chip damage while clearing all caches and activeDoctrinesScratch on reset', () => {
    const baseView = createWaveWorldView('ironwall');
    const bossTemplate = createMinion(
      92001,
      'enemy',
      'mid',
      'melee',
      { x: 600, y: 320 },
      5,
      undefined,
      'standard_three_lane',
    );
    const makeBossView = (
      tick: number,
      bossPatch: Partial<UnitState> | null,
      activeDoctrines: readonly BattlefieldDoctrineId[] = ['grove_hunter'],
    ): SimWorldView => ({
      ...baseView,
      phase: 'wave',
      wave: 5,
      tick,
      doctrines: { active: [...activeDoctrines], pendingOffer: null },
      units:
        bossPatch === null
          ? baseView.units
          : [
              ...baseView.units,
              {
                ...bossTemplate,
                id: 92001,
                kind: 'boss',
                team: 'enemy',
                lane: 'mid',
                name: '裂垣铁颚',
                alive: true,
                hp: 4000,
                maxHp: 4000,
                shield: 0,
                ...bossPatch,
              },
            ],
    });

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      const rootEl = body.findFirst((el) => el.classList.contains('bl-hud-root'))!;
      const bossBarEl = body.findFirst((el) => el.dataset.testid === 'boss-hp-bar')!;
      const bossNameEl = bossBarEl.findFirst((el) => el.classList.contains('bl-hud-bossbar-name'))!;
      const bossMetaEl = bossBarEl.findFirst((el) => el.classList.contains('bl-hud-bossbar-meta'))!;
      const bossHpFillEl = bossBarEl.findFirst((el) => el.classList.contains('bl-hud-bossbar-hp'))!;
      const bossShieldFillEl = bossBarEl.findFirst((el) =>
        el.classList.contains('bl-hud-bossbar-shield'),
      )!;

      // 1. Initial Boss frame (4000/4000 -> 100.0%)
      hud.update(makeBossView(120, { hp: 4000, shield: 0 }), []);
      expect(bossBarEl.classList.contains('is-visible')).toBe(true);
      expect(rootEl.classList.contains('has-boss-bar')).toBe(true);
      expect(bossNameEl.textContent).toBe('首领 · 裂垣铁颚（中路）');
      expect(bossMetaEl.textContent).toBe('4000 / 4000');
      expect(bossHpFillEl.style.width).toBe('100.0%');
      expect(bossShieldFillEl.style.left).toBe('100.0%');
      expect(bossShieldFillEl.style.width).toBe('0.0%');

      const barClassWrites0 = bossBarEl.classList.writes;
      const rootClassWrites0 = rootEl.classList.writes;
      const nameWrites0 = bossNameEl.textContentWrites;
      const metaWrites0 = bossMetaEl.textContentWrites;
      const hpWidthWrites0 = bossHpFillEl.stylePropWrites.width ?? 0;
      const shieldLeftWrites0 = bossShieldFillEl.stylePropWrites.left ?? 0;
      const shieldWidthWrites0 = bossShieldFillEl.stylePropWrites.width ?? 0;

      // 2. Continuous 60Hz chip damage within same 0.5% bucket (3998 -> 3995 -> 3992 still round to 100.0%)
      hud.update(makeBossView(121, { hp: 3998, shield: 0 }), []);
      hud.update(makeBossView(122, { hp: 3995, shield: 0 }), []);
      hud.update(makeBossView(123, { hp: 3992, shield: 0 }), []);

      expect(bossMetaEl.textContent).toBe('3992 / 4000');
      expect(bossMetaEl.textContentWrites).toBe(metaWrites0 + 3);
      expect(bossNameEl.textContentWrites).toBe(nameWrites0);
      expect(bossBarEl.classList.writes).toBe(barClassWrites0);
      expect(rootEl.classList.writes).toBe(rootClassWrites0);
      expect(bossHpFillEl.stylePropWrites.width ?? 0).toBe(hpWidthWrites0);
      expect(bossShieldFillEl.stylePropWrites.left ?? 0).toBe(shieldLeftWrites0);
      expect(bossShieldFillEl.stylePropWrites.width ?? 0).toBe(shieldWidthWrites0);

      // 3. Crossing into 99.5% bucket (3980/4000 = 99.5%) updates HP width & shield left, still skipping name/classList/shield width
      hud.update(makeBossView(124, { hp: 3980, shield: 0 }), []);
      expect(bossMetaEl.textContent).toBe('3980 / 4000');
      expect(bossHpFillEl.style.width).toBe('99.5%');
      expect(bossShieldFillEl.style.left).toBe('99.5%');
      expect(bossHpFillEl.stylePropWrites.width).toBe(hpWidthWrites0 + 1);
      expect(bossShieldFillEl.stylePropWrites.left).toBe(shieldLeftWrites0 + 1);
      expect(bossShieldFillEl.stylePropWrites.width ?? 0).toBe(shieldWidthWrites0);
      expect(bossNameEl.textContentWrites).toBe(nameWrites0);
      expect(bossBarEl.classList.writes).toBe(barClassWrites0);

      // 4. Boss gains shield (3980 HP + 1020 shield -> 79.5% HP / 20.5% shield)
      hud.update(makeBossView(125, { hp: 3980, shield: 1020 }), []);
      expect(bossBarEl.classList.contains('is-shielded')).toBe(true);
      expect(bossNameEl.textContent).toBe('首领 · 裂垣铁颚（中路 · 集火破盾!）');
      expect(bossMetaEl.textContent).toBe('3980 (+1020) / 4000');
      expect(bossHpFillEl.style.width).toBe('79.5%');
      expect(bossShieldFillEl.style.left).toBe('79.5%');
      expect(bossShieldFillEl.style.width).toBe('20.5%');

      const shieldedNameWrites = bossNameEl.textContentWrites;
      const shieldedBarClassWrites = bossBarEl.classList.writes;
      const shieldedHpWidthWrites = bossHpFillEl.stylePropWrites.width ?? 0;
      const shieldedLeftWrites = bossShieldFillEl.stylePropWrites.left ?? 0;
      const shieldedWidthWrites = bossShieldFillEl.stylePropWrites.width ?? 0;

      // Tiny shield chip within same 0.5% bucket only updates bossMetaEl
      hud.update(makeBossView(126, { hp: 3980, shield: 1018 }), []);
      expect(bossMetaEl.textContent).toBe('3980 (+1018) / 4000');
      expect(bossNameEl.textContentWrites).toBe(shieldedNameWrites);
      expect(bossBarEl.classList.writes).toBe(shieldedBarClassWrites);
      expect(bossHpFillEl.stylePropWrites.width ?? 0).toBe(shieldedHpWidthWrites);
      expect(bossShieldFillEl.stylePropWrites.left ?? 0).toBe(shieldedLeftWrites);
      expect(bossShieldFillEl.stylePropWrites.width ?? 0).toBe(shieldedWidthWrites);

      // 5. Boss disappears while shielded, then unshielded same-name boss reappears -> name must drop '集火破盾!'
      hud.update(makeBossView(127, null), []);
      expect(bossBarEl.classList.contains('is-visible')).toBe(false);
      expect(bossBarEl.classList.contains('is-shielded')).toBe(false);
      hud.update(makeBossView(128, { hp: 4000, shield: 0 }), []);
      expect(bossBarEl.classList.contains('is-visible')).toBe(true);
      expect(bossBarEl.classList.contains('is-shielded')).toBe(false);
      expect(bossNameEl.textContent).toBe('首领 · 裂垣铁颚（中路）');

      // 6. reset() clears all Boss caches and activeDoctrinesScratch cleanly
      const hudInternals = hud as unknown as {
        activeDoctrinesScratch: BattlefieldDoctrineId[];
        lastBossVisible: boolean | null;
        lastBossShielded: boolean | null;
        lastBossName: string;
        lastBossMeta: string;
        lastBossHpWidth: string;
        lastBossShieldLeft: string;
        lastBossShieldWidth: string;
      };
      expect(hudInternals.activeDoctrinesScratch).toEqual(['grove_hunter']);

      hud.reset();
      expect(hudInternals.activeDoctrinesScratch).toHaveLength(0);
      expect(hudInternals.lastBossVisible).toBeNull();
      expect(hudInternals.lastBossShielded).toBeNull();
      expect(hudInternals.lastBossName).toBe('');
      expect(hudInternals.lastBossMeta).toBe('');
      expect(hudInternals.lastBossHpWidth).toBe('');
      expect(hudInternals.lastBossShieldLeft).toBe('');
      expect(hudInternals.lastBossShieldWidth).toBe('');

      const postResetNameWrites = bossNameEl.textContentWrites;
      const postResetMetaWrites = bossMetaEl.textContentWrites;
      const postResetHpWidthWrites = bossHpFillEl.stylePropWrites.width ?? 0;
      const postResetShieldLeftWrites = bossShieldFillEl.stylePropWrites.left ?? 0;
      const postResetShieldWidthWrites = bossShieldFillEl.stylePropWrites.width ?? 0;

      // Re-rendering the exact same Boss after reset() freshly syncs every Boss DOM property
      hud.update(makeBossView(129, { hp: 4000, shield: 0 }), []);
      expect(bossBarEl.classList.contains('is-visible')).toBe(true);
      expect(bossNameEl.textContentWrites).toBe(postResetNameWrites + 1);
      expect(bossMetaEl.textContentWrites).toBe(postResetMetaWrites + 1);
      expect(bossHpFillEl.stylePropWrites.width).toBe(postResetHpWidthWrites + 1);
      expect(bossShieldFillEl.stylePropWrites.left).toBe(postResetShieldLeftWrites + 1);
      expect(bossShieldFillEl.stylePropWrites.width).toBe(postResetShieldWidthWrites + 1);
      expect(bossBarEl.findAll(() => true).every((el) => el.innerHTMLWrites === 0)).toBe(true);

      hud.destroy();
    });
  });

  it('[Audit11 Bug#2] sanitizes non-finite (NaN) tower & Boss HP/maxHp/shield and preserves 60Hz steady-state caches', () => {
    const baseView = createWaveWorldView('ironwall');
    const midOuterTower = baseView.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;
    const makeNanView = (tick: number): SimWorldView => ({
      ...baseView,
      tick,
      units: [
        ...baseView.units.map((u) =>
          u.id === midOuterTower.id
            ? { ...u, alive: true, hp: Number.NaN, maxHp: Number.NaN, shield: Number.NaN }
            : u,
        ),
        {
          ...midOuterTower,
          id: 9901,
          kind: 'boss',
          team: 'enemy',
          name: '熔甲巨像',
          lane: 'mid',
          alive: true,
          hp: Number.NaN,
          maxHp: Number.NaN,
          shield: Number.NaN,
        },
      ],
    });

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
      const towerRows = body.findAll((el) => el.classList.contains('bl-hud-tower-row'));
      expect(towerRows).toHaveLength(3);
      const cell = towerRows[1].findAll((el) => el.classList.contains('bl-hud-tower-cell'))[0];
      const fill = cell.findFirst((el) => el.classList.contains('bl-hud-tower-fill'))!;
      const bossBarEl = body.findFirst((el) => el.dataset.testid === 'boss-hp-bar')!;
      const bossMetaEl = bossBarEl.findFirst((el) => el.classList.contains('bl-hud-bossbar-meta'))!;
      const bossHpFillEl = bossBarEl.findFirst((el) => el.classList.contains('bl-hud-bossbar-hp'))!;
      const bossShieldFillEl = bossBarEl.findFirst((el) =>
        el.classList.contains('bl-hud-bossbar-shield'),
      )!;

      // Frame 1: NaN stats sanitize cleanly with zero 'NaN' leaking into text, title, or styles
      hud.update(makeNanView(120), []);
      expect(cell.title).not.toContain('NaN');
      expect(fill.style.width).toBe('0%');
      expect(bossMetaEl.textContent).toBe('0 / 1');
      expect(bossHpFillEl.style.width).toBe('0.0%');
      expect(bossShieldFillEl.style.width).toBe('0.0%');

      const baseCellTitleWrites = cell.titleWrites;
      const baseCellClassWrites = cell.classList.writes;
      const baseBossMetaWrites = bossMetaEl.textContentWrites;
      const baseBossHpWidthWrites = bossHpFillEl.stylePropWrites.width ?? 0;

      // Frames 2..20: identical NaN snapshot must hit numeric caches with strictly 0 DOM mutations
      for (let t = 121; t <= 140; t++) {
        hud.update(makeNanView(t), []);
      }
      expect(cell.titleWrites).toBe(baseCellTitleWrites);
      expect(cell.classList.writes).toBe(baseCellClassWrites);
      expect(bossMetaEl.textContentWrites).toBe(baseBossMetaWrites);
      expect(bossHpFillEl.stylePropWrites.width ?? 0).toBe(baseBossHpWidthWrites);

      hud.destroy();
    });
  });

  it('[R12-P1] gates Altar chip, top-left F2 pill, and minimap styling on altar.active during dormant prep/endgame and restores active display when active=true', () => {
    const twinWorld = new SimWorld({
      seed: 20261291,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const baseView = twinWorld.getWorldView();
    const baseAltar = twinWorld.getAltarView()!;

    withFakeDom(({ body }) => {
      const hud = createTestHud(body);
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
      (hud as unknown as { minimapCtx: unknown }).minimapCtx = mockCtx;

      const altarChip = body.findFirst((el) => el.classList.contains('bl-hud-altar-chip'))!;
      const altarLabel = altarChip.children[0];
      const altarMeta = body.findFirst((el) => el.classList.contains('bl-hud-altar-meta'))!;
      const midPill = body.findFirst(
        (el) => el.classList.contains('bl-hud-lane-pill') && el.dataset.lane === 'mid',
      )!;
      expect(altarChip).not.toBeNull();
      expect(altarMeta).not.toBeNull();
      expect(midPill).not.toBeNull();

      const drawTwoFrames = (view: SimWorldView): void => {
        strokes.length = 0;
        fills.length = 0;
        hud.update(view, []);
        hud.update({ ...view, tick: view.tick + 1 }, []);
      };

      // 1. Wave 3 calm prep with stale enemy capture & frozen 900t buff -> strictly dormant across chip, F2 pill & minimap
      const prepW3View: SimWorldView = { ...baseView, wave: 3, phase: 'prep', tick: 200 };
      hud.setAltarView({
        ...baseAltar,
        active: false,
        owner: 'enemy',
        control: -100,
        contested: false,
        buffRemainingTicks: 900,
        buffTotalTicks: 1320,
        enemiesInside: 2,
        enemyCaptures: 1,
      });
      drawTwoFrames(prepW3View);

      expect(altarChip.classList.contains('is-visible')).toBe(true);
      expect(altarChip.classList.contains('is-enemy')).toBe(false);
      expect(altarChip.classList.contains('is-ally')).toBe(false);
      expect(altarChip.classList.contains('is-contested')).toBe(false);
      expect(altarLabel.textContent).toBe('✦ 星渊古坛');
      expect(altarMeta.textContent).toBe('备战休眠');
      expect(midPill.textContent).toBe('星坛 休眠');
      expect(midPill.classList.contains('is-critical')).toBe(false);
      expect(midPill.classList.contains('is-pressure')).toBe(false);
      expect(strokes).toContain('#d6b36a');
      expect(fills).toContain('#d6b36a');
      expect(strokes).not.toContain('#ff3b5c');
      expect(fills).not.toContain('#ff3b5c');

      // 2. Wave 3 calm prep with stale ally capture & frozen 900t buff -> still strictly dormant
      hud.setAltarView({
        ...baseAltar,
        active: false,
        owner: 'ally',
        control: 100,
        contested: false,
        buffRemainingTicks: 900,
        buffTotalTicks: 1320,
        allyHeroesInside: 1,
        allyCaptures: 1,
      });
      drawTwoFrames({ ...prepW3View, tick: 210 });

      expect(altarChip.classList.contains('is-ally')).toBe(false);
      expect(altarLabel.textContent).toBe('✦ 星渊古坛');
      expect(altarMeta.textContent).toBe('备战休眠');
      expect(midPill.textContent).toBe('星坛 休眠');
      expect(midPill.classList.contains('is-critical')).toBe(false);
      expect(midPill.classList.contains('is-pressure')).toBe(false);
      expect(strokes).toContain('#d6b36a');
      expect(strokes).not.toContain('#3de09a');
      expect(fills).not.toContain('#3de09a');

      // 3. Wave 1 prep with inactive altar shows W1 dormant labels ('W2 开启争夺' / '星坛 待启')
      drawTwoFrames({ ...baseView, wave: 1, phase: 'prep', tick: 220 });
      expect(altarMeta.textContent).toBe('W2 开启争夺');
      expect(midPill.textContent).toBe('星坛 待启');
      expect(midPill.classList.contains('is-critical')).toBe(false);
      expect(midPill.classList.contains('is-pressure')).toBe(false);

      // 4. Active Wave 3 enemy capture restores owned/buff chip, critical F2 pill, and crimson minimap styling
      const waveW3View: SimWorldView = { ...baseView, wave: 3, phase: 'wave', tick: 230 };
      hud.setAltarView({
        ...baseAltar,
        active: true,
        owner: 'enemy',
        control: -100,
        contested: false,
        buffRemainingTicks: 900,
        buffTotalTicks: 1320,
        enemiesInside: 2,
        enemyCaptures: 1,
      });
      drawTwoFrames(waveW3View);

      expect(altarChip.classList.contains('is-enemy')).toBe(true);
      expect(altarLabel.textContent).toBe('⚠ 夜潮蚀坛');
      expect(altarMeta.textContent).toBe('敌潮狂涌 15s');
      expect(midPill.textContent).toBe('星坛 失守!');
      expect(midPill.classList.contains('is-critical')).toBe(true);
      expect(midPill.classList.contains('is-pressure')).toBe(false);
      expect(strokes).toContain('#ff3b5c');
      expect(fills).toContain('#ff3b5c');

      // 5. Active Wave 3 ally capture restores resonance chip, calm F2 pill, and emerald minimap styling
      hud.setAltarView({
        ...baseAltar,
        active: true,
        owner: 'ally',
        control: 100,
        contested: false,
        buffRemainingTicks: 900,
        buffTotalTicks: 1320,
        allyHeroesInside: 1,
        allyCaptures: 1,
      });
      drawTwoFrames({ ...waveW3View, tick: 240 });

      expect(altarChip.classList.contains('is-ally')).toBe(true);
      expect(altarLabel.textContent).toBe('✦ 星坛共鸣');
      expect(altarMeta.textContent).toBe('友军增益 15s');
      expect(midPill.textContent).toBe('星坛 共鸣');
      expect(midPill.classList.contains('is-critical')).toBe(false);
      expect(midPill.classList.contains('is-pressure')).toBe(false);
      expect(strokes).toContain('#3de09a');
      expect(fills).toContain('#3de09a');

      hud.destroy();
    });
  });

  it('[R12-P2] hardens NaN Beacon/Hero/Skill-OOM/EndModal displays, skips mid-wave Mode-3 ruined tower classList churn, and short-circuits dismissed onboarding/empty announcements', () => {
    const baseView = createWaveWorldView('ironwall');
    const midOuterTower = baseView.units.find(
      (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'outer',
    )!;

    withFakeDom(({ body }) => {
      const hud = createTestHud(body, undefined, { onRebuildTower: () => {} });
      const beaconBlock = body.findFirst((el) => el.classList.contains('bl-hud-beacon-block'))!;
      const beaconHpText = beaconBlock.children[0].children[1];
      const beaconHpFill = beaconBlock.findFirst((el) =>
        el.classList.contains('bl-hud-beacon-fill'),
      )!;
      const heroMeterTexts = body.findAll((el) => el.classList.contains('bl-hud-meter-text'));
      const heroHpText = heroMeterTexts[0];
      const heroManaText = heroMeterTexts[1];
      const heroHpFill = body.findFirst((el) => el.classList.contains('bl-hud-meter-hp'))!;
      const heroShieldFill = body.findFirst((el) => el.classList.contains('bl-hud-meter-shield'))!;
      const heroManaFill = body.findFirst((el) => el.classList.contains('bl-hud-meter-mana'))!;
      const heroLvEl = body.findFirst((el) => el.classList.contains('bl-hud-hero-lv'))!;
      const heroRespawnEl = body.findFirst((el) => el.classList.contains('bl-hud-hero-respawn'))!;
      const skillQ = body.findFirst((el) => el.dataset.testid === 'hud-skill-q')!;
      const skillW = body.findFirst((el) => el.dataset.testid === 'hud-skill-w')!;
      const modalMetaEl = body.findFirst((el) => el.classList.contains('bl-hud-modal-meta'))!;
      const towerRows = body.findAll((el) => el.classList.contains('bl-hud-tower-row'));
      const midOuterCell = towerRows[1].findAll((el) => el.classList.contains('bl-hud-tower-cell'))[0];
      const midOuterFill = midOuterCell.findFirst((el) => el.classList.contains('bl-hud-tower-fill'))!;
      const midOuterText = midOuterCell.findFirst((el) =>
        el.classList.contains('bl-hud-tower-cell-text'),
      )!;
      const bannerEl = body.findFirst((el) => el.classList.contains('bl-hud-banner'))!;
      const onboardingEl = body.findFirst((el) => el.dataset.testid === 'onboarding-card')!;

      // 1. Non-finite (NaN) Beacon & Hero stats emit zero 'NaN' and mark mana-cost skills OOM (NOT is-ready)
      const nanCombatView: SimWorldView = {
        ...baseView,
        phase: 'wave',
        wave: 2,
        tick: 120,
        units: baseView.units.map((u) => {
          if (u.id === baseView.beaconId) {
            return { ...u, hp: Number.NaN, maxHp: Number.NaN };
          }
          if (u.id === baseView.playerHeroId) {
            return {
              ...u,
              alive: true,
              level: Number.NaN,
              respawnTicks: Number.NaN,
              hp: Number.NaN,
              maxHp: Number.NaN,
              shield: Number.NaN,
              mana: Number.NaN,
              maxMana: Number.NaN,
              skillRanks: { Q: 1, W: 1, E: 1, R: 1 },
              skillCooldownTicks: { Q: 0, W: 0, E: 0, R: 0 },
              statuses: [],
            };
          }
          return u;
        }),
      };
      hud.update(nanCombatView, []);

      expect(beaconHpText.textContent).toBe('0 / 1');
      expect(beaconHpText.textContent).not.toContain('NaN');
      expect(beaconHpFill.style.width).toBe('0.0%');

      expect(heroLvEl.textContent).toBe('1');
      expect(heroRespawnEl.textContent).toBe('Lv.1');
      expect(heroHpText.textContent).toBe('0 / 1');
      expect(heroHpText.textContent).not.toContain('NaN');
      expect(heroHpFill.style.width).toBe('0.0%');
      expect(heroShieldFill.style.width).toBe('0.0%');
      expect(heroManaText.textContent).toBe('0 / 1');
      expect(heroManaText.textContent).not.toContain('NaN');
      expect(heroManaFill.style.width).toBe('0.0%');

      // Parity with BattleScene.ts:2141 -> NaN mana marks mana-cost skills OOM and NOT ready
      expect(skillQ.classList.contains('is-oom')).toBe(true);
      expect(skillQ.classList.contains('is-ready')).toBe(false);
      expect(skillW.classList.contains('is-oom')).toBe(true);
      expect(skillW.classList.contains('is-ready')).toBe(false);

      // Zero-cost free recast remains ready even when hero.mana is NaN
      hud.setSkillSlotOverride('Q', true, '免费二段');
      hud.update({ ...nanCombatView, tick: 121 }, []);
      expect(skillQ.classList.contains('is-oom')).toBe(false);
      expect(skillQ.classList.contains('is-ready')).toBe(true);
      hud.setSkillSlotOverride('Q', false);

      // Opening banner still fired on empty events[] frame 1
      expect(bannerEl.classList.contains('is-visible')).toBe(true);

      // 2. End Modal Beacon HP with NaN emits zero 'NaN'
      hud.update({ ...nanCombatView, phase: 'defeat', tick: 122 }, []);
      expect(modalMetaEl.textContent).toContain('烽火台 0/1');
      expect(modalMetaEl.textContent).not.toContain('NaN');

      // 3. Mode 3 ruined tower crossing rebuildCost (180g) mid-wave performs 0 redundant classList/title writes
      const makeRuinedWaveView = (tick: number, gold: number, phase: SimWorldView['phase']): SimWorldView => ({
        ...baseView,
        phase,
        wave: 3,
        tick,
        economy: { ...baseView.economy, gold },
        units: baseView.units.map((u) =>
          u.id === midOuterTower.id
            ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 }
            : u,
        ),
      });

      hud.update(makeRuinedWaveView(200, 120, 'wave'), []);
      expect(midOuterCell.classList.contains('is-ruined')).toBe(true);
      expect(midOuterCell.classList.contains('is-rebuildable')).toBe(false);
      expect(midOuterCell.classList.contains('is-affordable')).toBe(false);
      expect(midOuterText.textContent).toBe('缺口');

      const ruinedCellClassWrites = midOuterCell.classList.writes;
      const ruinedFillClassWrites = midOuterFill.classList.writes;
      const ruinedTitleWrites = midOuterCell.titleWrites;
      const ruinedTextWrites = midOuterText.textContentWrites;

      // Cross 180g threshold up and down repeatedly during active wave -> strictly 0 DOM churn
      hud.update(makeRuinedWaveView(201, 220, 'wave'), []);
      hud.update(makeRuinedWaveView(202, 150, 'wave'), []);
      hud.update(makeRuinedWaveView(203, 360, 'wave'), []);
      expect(midOuterCell.classList.writes).toBe(ruinedCellClassWrites);
      expect(midOuterFill.classList.writes).toBe(ruinedFillClassWrites);
      expect(midOuterCell.titleWrites).toBe(ruinedTitleWrites);
      expect(midOuterText.textContentWrites).toBe(ruinedTextWrites);

      // Entering prep with gold >= 180g immediately lights rebuildable + affordable
      hud.update(makeRuinedWaveView(204, 220, 'prep'), []);
      expect(midOuterCell.classList.contains('is-rebuildable')).toBe(true);
      expect(midOuterCell.classList.contains('is-affordable')).toBe(true);
      expect(midOuterText.textContent).toBe('建180g');

      // 4. Dismissed onboarding fast-path keeps lastOnboardingKey === 'hidden' with 0 writes across ticks
      hud.setOnboardingInitiallyDismissed(true);
      const onboardClassWrites0 = onboardingEl.classList.writes;
      hud.update(makeRuinedWaveView(205, 220, 'wave'), []);
      hud.update(makeRuinedWaveView(206, 220, 'wave'), []);
      expect((hud as unknown as { lastOnboardingKey: string }).lastOnboardingKey).toBe('hidden');
      expect(onboardingEl.classList.writes).toBe(onboardClassWrites0);

      // 5. Tower announcement banners use hoisted tier labels and clear scratch arrays cleanly
      hud.update(makeRuinedWaveView(207, 220, 'wave'), [
        {
          type: 'tower_destroyed',
          tick: 207,
          towerId: midOuterTower.id,
          lane: 'mid',
          tier: 'outer',
          pos: midOuterTower.pos,
        },
      ]);
      expect(bannerEl.children[0].textContent).toBe('中路前哨塔失守！防线缺口');
      hud.update(makeRuinedWaveView(208, 220, 'prep'), [
        {
          type: 'tower_rebuilt',
          tick: 208,
          towerId: midOuterTower.id,
          lane: 'mid',
          tier: 'outer',
          pos: midOuterTower.pos,
        },
      ]);
      expect(bannerEl.children[0].textContent).toBe('中路前哨塔重建完成！');
      const hudScratch = hud as unknown as {
        rebuiltTowerLabelsScratch: string[];
        destroyedTowerLabelsScratch: string[];
      };
      expect(hudScratch.destroyedTowerLabelsScratch).toHaveLength(0);
      expect(hudScratch.rebuiltTowerLabelsScratch).toHaveLength(0);

      hud.destroy();
    });
  });

  it('[60Hz Cache 2A] reuses evaluateLaneAlertsScratch with full 17-field parity (zero stale carryover), clears sub-second 0.0 CD text, handles updateViewportOnly edge alerts & minimap dirty redraws, avoids bit-mask collisions, and applies CSS containment', () => {
    withFakeDom(({ body, head }) => {
      const world = new SimWorld({
        seed: 20261399,
        mode: 'standard_three_lane',
        heroIds: ['starspark', 'ironwall', 'windplume'],
      });
      world.enqueueCommand({ type: 'start_wave_early' });
      for (let i = 0; i < 60; i++) {
        world.step();
      }
      const baseView = world.getReadOnlyWorldView();
      const leftOuter = baseView.units.find(
        (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
      )!;
      const bossTemplate = baseView.units.find((u) => u.alive && u.team === 'enemy')!;
      const breachBossView: SimWorldView = {
        ...baseView,
        units: [
          ...baseView.units.map((u) =>
            u.id === leftOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 2 } : u,
          ),
          {
            ...bossTemplate,
            id: 999001,
            kind: 'boss',
            lane: 'left',
            name: '焚夜巨骸',
            pos: { x: leftOuter.pos.x, y: leftOuter.pos.y + 120 },
          },
        ],
      };

      // 1. evaluateLaneAlertsScratch full 17-field structural parity across breach+Boss -> safe transition (zero stale carryover)
      const t1 = createLaneAlertTracker();
      const t2 = createLaneAlertTracker();
      const freshBreach = evaluateLaneAlerts(breachBossView, t1);
      const scratchBreach = evaluateLaneAlertsScratch(breachBossView, t2);
      expect(scratchBreach).toEqual(freshBreach);
      expect(scratchBreach.left.breachTowerPos).toEqual(leftOuter.pos);
      expect(scratchBreach.left.hasBoss).toBe(true);
      expect(scratchBreach.left.bossName).toBe('焚夜巨骸');
      expect(scratchBreach.left.rebuildingTowers).toBe(1);

      const safePrepView: SimWorldView = {
        ...baseView,
        phase: 'prep',
        units: baseView.units.filter((u) => u.team === 'ally'),
      };
      const freshSafe = evaluateLaneAlerts(safePrepView, t1);
      const scratchSafe = evaluateLaneAlertsScratch(safePrepView, t2);
      expect(scratchSafe).toBe(scratchBreach);
      expect(scratchSafe.left).toBe(scratchBreach.left);
      expect(scratchSafe.mid.focusPos).toBe(scratchBreach.mid.focusPos);
      expect(scratchSafe).toEqual(freshSafe);
      expect(scratchSafe.left.breachTowerPos).toBeNull();
      expect(scratchSafe.left.hasBoss).toBe(false);
      expect(scratchSafe.left.bossName).toBeNull();
      expect(scratchSafe.left.rebuildingTowers).toBe(0);

      // 2. M0Hud injects contain: layout style on fixed HUD panels and avoids layout-thrashing width/left/top transitions & box-shadow keyframes
      const hud = createTestHud(body);
      const styleEl = head.children.find((el) => el.id === 'bl-m0-hud-styles');
      expect(styleEl).toBeDefined();
      const hudCss = styleEl!.textContent ?? '';
      expect(hudCss).toContain('contain: layout style;');
      expect(hudCss).not.toMatch(/transition:[^;]*\b(width|left|top)\b/);
      for (const kfName of [
        'bl-prep-urgent-pulse',
        'bl-skill-ready-shimmer',
        'bl-skill-ult-ready-shimmer',
      ]) {
        const kfStart = hudCss.indexOf(`@keyframes ${kfName}`);
        expect(kfStart).toBeGreaterThan(-1);
        const kfSlice = hudCss.slice(kfStart, hudCss.indexOf('\n}', kfStart) + 2);
        expect(kfSlice).not.toContain('box-shadow');
      }

      // 3. Sub-second skill CD (cdTicks = 2 -> 1 -> 0) transitions '0.0' -> '' cleanly without colliding with ready sentinel 0
      const playerHero = baseView.units.find((u) => u.id === baseView.playerHeroId)!;
      const skillQ = body.findFirst((el) => el.dataset.testid === 'hud-skill-q')!;
      const qCdText = skillQ.findFirst((el) => el.classList.contains('bl-hud-skill-cd-text'))!;
      const makeCdView = (cdTicks: number, tick: number): SimWorldView => ({
        ...baseView,
        tick,
        units: baseView.units.map((u) =>
          u.id === playerHero.id
            ? {
                ...u,
                mana: u.maxMana,
                skillRanks: { Q: 2, W: 1, E: 1, R: 1 },
                skillCooldownTicks: { Q: cdTicks, W: 0, E: 0, R: 0 },
              }
            : u,
        ),
      });
      hud.update(makeCdView(2, 100), []);
      expect(qCdText.textContent).toBe('0.0');
      hud.update(makeCdView(1, 101), []);
      expect(qCdText.textContent).toBe('0.0');
      hud.update(makeCdView(0, 102), []);
      expect(qCdText.textContent).toBe('');
      // Re-entering a 1-tick CD from ready also renders '0.0' instead of colliding with 0
      hud.update(makeCdView(1, 103), []);
      expect(qCdText.textContent).toBe('0.0');
      hud.update(makeCdView(0, 104), []);
      expect(qCdText.textContent).toBe('');

      // 4. updateViewportOnly genuinely toggles offscreen edge alerts on viewport pan, handles NaN y transitions,
      //    honors pingMinimapPoint / setMinimapSkillRangePreview redraws, and falls back to full update() after reset()
      const leftEdgeBtn = body.findFirst(
        (el) => el.classList.contains('bl-hud-edge-alert') && el.classList.contains('is-left'),
      )!;
      const phasePillEl = body.findFirst((e) => e.dataset.testid === 'hud-phase-pill')!;
      const heroHpTextEl = body.findFirst((e) => e.classList.contains('bl-hud-meter-text'))!;
      const viewportCoveringLeft = { x: 0, y: 400, width: 1280, height: 720 };
      const viewportFarRightSouth = { x: 600, y: 1200, width: 600, height: 500 };

      hud.update(breachBossView, [], viewportCoveringLeft);
      expect(leftEdgeBtn.classList.contains('is-visible')).toBe(false);
      const phaseWrites0 = phasePillEl.textContentWrites;
      const heroHpWrites0 = heroHpTextEl.textContentWrites;

      // Pan away via updateViewportOnly -> left edge alert becomes visible while header/hero writes stay 0
      hud.updateViewportOnly(breachBossView, viewportFarRightSouth);
      expect(leftEdgeBtn.classList.contains('is-visible')).toBe(true);
      expect(phasePillEl.textContentWrites).toBe(phaseWrites0);
      expect(heroHpTextEl.textContentWrites).toBe(heroHpWrites0);

      // NaN viewport.y transition is NOT silently ignored
      hud.updateViewportOnly(breachBossView, { x: 600, y: Number.NaN, width: 600, height: 500 });
      expect(Number.isNaN((hud as unknown as { lastViewportY: number }).lastViewportY)).toBe(true);
      hud.updateViewportOnly(breachBossView, viewportCoveringLeft);
      expect(leftEdgeBtn.classList.contains('is-visible')).toBe(false);

      // pingMinimapPoint & setMinimapSkillRangePreview trigger drawMinimap on stationary updateViewportOnly
      const drawMinimapSpy = vi.spyOn(
        hud as unknown as { drawMinimap: (...args: unknown[]) => void },
        'drawMinimap',
      );
      hud.pingMinimapPoint({ x: 300, y: 700 }, breachBossView.tick);
      hud.updateViewportOnly(breachBossView, viewportCoveringLeft);
      expect(drawMinimapSpy).toHaveBeenCalledTimes(1);
      hud.setMinimapSkillRangePreview({
        range: 920,
        colorHex: '#a3e635',
        aoeRadius: 240,
        targetPos: { x: 600, y: 700 },
      });
      hud.updateViewportOnly(breachBossView, viewportCoveringLeft);
      expect(drawMinimapSpy).toHaveBeenCalledTimes(2);
      drawMinimapSpy.mockRestore();

      // After reset(), lastCachedAlerts is null so updateViewportOnly falls back cleanly to full update()
      hud.reset();
      const fullUpdateSpy = vi.spyOn(hud, 'update');
      hud.updateViewportOnly(breachBossView, viewportFarRightSouth);
      expect(fullUpdateSpy).toHaveBeenCalledTimes(1);
      expect(leftEdgeBtn.classList.contains('is-visible')).toBe(true);
      fullUpdateSpy.mockRestore();

      // 5. No 14-bit wrap collision on setAltarView (sec = 0 vs sec = 16384) and no negative hero.level respawn collision
      const altarMetaEl = body.findFirst((el) => el.classList.contains('bl-hud-altar-meta'))!;
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 132,
        active: true,
        control: 100,
        owner: 'ally',
        contested: false,
        allyHeroesInside: 1,
        enemiesInside: 0,
        buffRemainingTicks: 0,
        buffTotalTicks: 1680,
        allyCaptures: 1,
        enemyCaptures: 0,
      });
      expect(altarMetaEl.textContent).toBe('已占领');
      hud.setAltarView({
        pos: { x: 600, y: 820 },
        radius: 132,
        active: true,
        control: 100,
        owner: 'ally',
        contested: false,
        allyHeroesInside: 1,
        enemiesInside: 0,
        buffRemainingTicks: 16384 * SIM_TICK_RATE,
        buffTotalTicks: 16384 * SIM_TICK_RATE,
        allyCaptures: 1,
        enemyCaptures: 0,
      });
      expect(altarMetaEl.textContent).toBe('友军增益 16384s');

      const heroRespawnEl = body.findFirst((el) => el.classList.contains('bl-hud-hero-respawn'))!;
      hud.update(
        {
          ...baseView,
          units: baseView.units.map((u) =>
            u.id === playerHero.id ? { ...u, alive: true, level: -2, respawnTicks: 0 } : u,
          ),
        },
        [],
      );
      expect(heroRespawnEl.textContent).toBe('Lv.-2');
      hud.update(
        {
          ...baseView,
          units: baseView.units.map((u) =>
            u.id === playerHero.id ? { ...u, alive: false, level: -2, respawnTicks: SIM_TICK_RATE } : u,
          ),
        },
        [],
      );
      expect(heroRespawnEl.textContent).toBe('重聚 1s');

      hud.destroy();
    });
  });

  it('emits zero-redundant onHoverTowerWork intents for repair button, rebuild button, and tower matrix cells', () => {
    withFakeDom(({ body }) => {
      const world = new SimWorld({
        seed: 20261521,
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

      const emitted: Array<{ towerId: number; kind: string } | null> = [];
      const hud = new M0Hud({
        onCastSkill: () => {},
        onStartWaveEarly: () => {},
        onRepairTower: () => {},
        onRebuildTower: () => {},
        onToggleMute: () => {},
        onRestart: () => {},
        onHoverTowerWork: (intent) => {
          emitted.push(intent ? { towerId: intent.towerId, kind: intent.kind } : null);
        },
      });

      const fire = (el: FakeElement, eventType: string) => {
        const handlers = el.listeners.get(eventType);
        if (handlers) {
          for (const fn of handlers) fn({});
        }
      };

      const damagedMidView: SimWorldView = {
        ...baseView,
        phase: 'wave',
        economy: { ...baseView.economy, gold: 240 },
        units: baseView.units.map((u) =>
          u.id === midOuter.id ? { ...u, hp: Math.round(u.maxHp * 0.5) } : u,
        ),
      };
      hud.update(damagedMidView, []);

      const repairBtn = body.findFirst((el) => el.dataset.testid === 'hud-repair-btn')!;
      expect(repairBtn).not.toBeNull();

      // 1. Hovering repairBtn emits midOuter repair intent; steady update frames emit 0 duplicates
      fire(repairBtn, 'mouseenter');
      expect(emitted).toEqual([{ towerId: midOuter.id, kind: 'repair' }]);
      hud.update(damagedMidView, []);
      expect(emitted).toHaveLength(1);

      // 2. While repairBtn remains hovered, switching most-damaged tower re-emits seamlessly
      const damagedLeftMoreView: SimWorldView = {
        ...damagedMidView,
        units: baseView.units.map((u) => {
          if (u.id === midOuter.id) return { ...u, hp: Math.round(u.maxHp * 0.6) };
          if (u.id === leftOuter.id) return { ...u, hp: Math.round(u.maxHp * 0.25) };
          return u;
        }),
      };
      hud.update(damagedLeftMoreView, []);
      expect(emitted).toEqual([
        { towerId: midOuter.id, kind: 'repair' },
        { towerId: leftOuter.id, kind: 'repair' },
      ]);

      // 3. When all towers heal to full while hovered, emits null
      hud.update(baseView, []);
      expect(emitted[emitted.length - 1]).toBeNull();

      // 4. Focus/blur on repairBtn works identically to mouseenter/mouseleave
      hud.update(damagedMidView, []);
      fire(repairBtn, 'mouseleave');
      emitted.length = 0;
      fire(repairBtn, 'focus');
      expect(emitted).toEqual([{ towerId: midOuter.id, kind: 'repair' }]);
      fire(repairBtn, 'blur');
      expect(emitted).toEqual([{ towerId: midOuter.id, kind: 'repair' }, null]);

      // 5. Rebuild button emits 'rebuild' in prep_ready and 'inspect' when building
      const ruinedPrepView: SimWorldView = {
        ...baseView,
        phase: 'prep',
        economy: { ...baseView.economy, gold: 300 },
        units: baseView.units.map((u) =>
          u.id === midOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 0 } : u,
        ),
      };
      hud.update(ruinedPrepView, []);
      const rebuildBtn = body.findFirst(
        (el) => el.tagName === 'BUTTON' && el.textContent.includes('重建'),
      )!;
      expect(rebuildBtn).not.toBeNull();
      emitted.length = 0;
      fire(rebuildBtn, 'mouseenter');
      expect(emitted).toEqual([{ towerId: midOuter.id, kind: 'rebuild' }]);

      const buildingView: SimWorldView = {
        ...ruinedPrepView,
        units: baseView.units.map((u) =>
          u.id === midOuter.id ? { ...u, alive: false, hp: 0, towerRebuildWavesLeft: 2 } : u,
        ),
      };
      hud.update(buildingView, []);
      expect(emitted).toEqual([
        { towerId: midOuter.id, kind: 'rebuild' },
        { towerId: midOuter.id, kind: 'inspect' },
      ]);
      fire(rebuildBtn, 'mouseleave');
      expect(emitted[emitted.length - 1]).toBeNull();

      // 6. Tower matrix cells emit 'rebuild' when canRebuildNow, otherwise 'inspect'
      hud.update(ruinedPrepView, []);
      const towerCells = body.findAll((el) => el.classList.contains('bl-hud-tower-cell'));
      expect(towerCells).toHaveLength(9);
      // Row order: left (0..2), mid (3..5), right (6..8); Tier order: outer (0), wall (1), inner (2)
      const leftOuterCell = towerCells[0];
      const midOuterCell = towerCells[3];
      emitted.length = 0;
      fire(leftOuterCell, 'mouseenter');
      expect(emitted).toEqual([{ towerId: leftOuter.id, kind: 'inspect' }]);
      fire(midOuterCell, 'mouseenter');
      expect(emitted).toEqual([
        { towerId: leftOuter.id, kind: 'inspect' },
        { towerId: midOuter.id, kind: 'rebuild' },
      ]);

      // 7. reset() and destroy() clear active hover cleanly
      hud.reset();
      expect(emitted[emitted.length - 1]).toBeNull();
      hud.update(damagedMidView, []);
      emitted.length = 0;
      fire(leftOuterCell, 'mouseenter');
      expect(emitted).toEqual([{ towerId: leftOuter.id, kind: 'inspect' }]);
      hud.destroy();
      expect(emitted).toEqual([{ towerId: leftOuter.id, kind: 'inspect' }, null]);
    });
  });

  it('[Audit12 Bug3.2 & Bug3.3] lifts player status strip via compositor-only transform (no transition: bottom) and hoists minimap static backdrop helper off drawMinimap', () => {
    const skills = buildHeroSkillSpecs('windplume');
    withFakeDom(({ head, body }) => {
      const hud = createTestHud(body, skills);

      // 1. Bug 3.2: .bl-hud-player-statuses uses compositor-only transform lift instead of layout-reflow transition: bottom
      const css = head.findFirst((el) => el.id === 'bl-m0-hud-styles')!.textContent;
      const baseRule = css.match(/\.bl-hud-player-statuses\s*\{[^}]*\}/)?.[0] ?? '';
      const liftRule = css.match(/\.bl-hud-player-statuses\.has-item-passives\s*\{[^}]*\}/)?.[0] ?? '';
      expect(baseRule).not.toMatch(/transition\s*:[^;]*bottom/i);
      expect(baseRule).toMatch(/transition\s*:\s*transform\s+120ms\s+ease/i);
      expect(liftRule).not.toMatch(/\bbottom\s*:/i);
      expect(liftRule).toMatch(/transform\s*:\s*translateX\(-50%\)\s*translateY\(-26px\)/i);

      // 2. Bug 3.3: drawMinimap delegates static backdrop drawing to hoisted module helper (no per-redraw closures)
      const proj = computeMinimapProjection(164, 224, 1200, 1800);
      const strokes: string[] = [];
      const fills: string[] = [];
      let fillStyle = '';
      let strokeStyle = '';
      const mockCtx = {
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = v;
        },
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = v;
        },
        lineWidth: 1,
        fillRect: () => fills.push(fillStyle),
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        stroke: () => strokes.push(strokeStyle),
        fill: () => fills.push(fillStyle),
      } as unknown as CanvasRenderingContext2D;
      drawMinimapStaticBackdrop(mockCtx, 164, 224, ['left', 'right'], true, proj.scale, proj.offsetX, proj.offsetY);
      expect(fills).toContain('#090e20');
      expect(fills).toContain('#9c5cff');
      expect(strokes).toContain('rgba(54, 94, 112, 0.42)');
      expect(strokes).toContain('rgba(130, 96, 198, 0.35)');
      const drawMinimapSource = String(
        (M0Hud.prototype as unknown as Record<string, unknown>).drawMinimap,
      );
      expect(drawMinimapSource).not.toMatch(/\bdrawStaticBackdrop\s*=/);
      expect(drawMinimapSource).not.toMatch(/\bmapX\s*=/);

      hud.destroy();
    });
  });
});
