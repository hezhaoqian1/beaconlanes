import { describe, expect, it } from 'vitest';
import { createHeroSystem } from '../sim/heroes/hooks.ts';
import { SimWorld } from '../sim/core/world.ts';
import {
  buildCompanionLaneViewModel,
  buildTowerWorksViewModel,
  CAMP_TOWER_REBUILD_COST,
  CAMP_TOWER_REPAIR_COST,
  getTowerUpgradeCost,
  PrepCampOverlay,
} from './prepCampOverlay.ts';

describe('PrepCampOverlay Tower Works & Companion ViewModels', () => {
  it('computes repair, upgrade (120g/240g), and 2-wave rebuild affordances accurately from live SimWorld state', () => {
    let damageTower = false;
    let destroyTower = false;
    let wipeWave = false;
    const heroSys = createHeroSystem();

    const world = new SimWorld({
      seed: 4401,
      mode: 'standard_three_lane',
      heroIds: ['windplume', 'ironwall', 'starspark'],
      hooks: {
        ...heroSys.hooks,
        onHeroTick(ctx, hero) {
          if (damageTower && hero.isPlayer) {
            damageTower = false;
            const leftOuter = ctx.world.units.find(
              (u) => u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer',
            )!;
            ctx.applyDamage({
              sourceId: hero.id,
              targetId: leftOuter.id,
              amount: 400,
              damageType: 'true',
            });
          }
          if (destroyTower && hero.isPlayer) {
            destroyTower = false;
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
          if (wipeWave && hero.isPlayer) {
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

    // Opening prep in standard_three_lane starts with 500g so player can buy items or upgrade towers immediately
    const vm0 = buildTowerWorksViewModel(world.getWorldView());
    expect(vm0.gold).toBe(500);
    expect(vm0.livingCount).toBe(9);
    expect(vm0.totalCount).toBe(9);
    expect(vm0.lanes).toHaveLength(3);
    const leftOuterCard0 = vm0.lanes[0].towers[0];
    expect(leftOuterCard0.canRepair).toBe(false); // full HP
    expect(leftOuterCard0.upgradeCost).toBe(120);
    expect(leftOuterCard0.canUpgrade).toBe(true);

    // Upgrade left outer tower Lv1 -> Lv2 (120g) and verify next upgrade costs 240g
    world.enqueueCommand({ type: 'upgrade_tower', towerId: leftOuterCard0.towerId });
    world.step();
    const vmAfterUp = buildTowerWorksViewModel(world.getWorldView());
    expect(vmAfterUp.gold).toBe(380);
    expect(vmAfterUp.lanes[0].towers[0].level).toBe(2);
    expect(vmAfterUp.lanes[0].towers[0].upgradeCost).toBe(240);
    expect(getTowerUpgradeCost(3)).toBeNull();

    // Damage left outer & destroy mid outer in wave 1, then clear wave 1 into wave 2 prep
    world.enqueueCommand({ type: 'start_wave_early' });
    damageTower = true;
    destroyTower = true;
    world.step();

    const vmWave = buildTowerWorksViewModel(world.getWorldView());
    expect(vmWave.livingCount).toBe(8);
    expect(vmWave.ruinedCount).toBe(1);
    const midOuterWave = vmWave.lanes[1].towers[0];
    expect(midOuterWave.status).toBe('ruined');
    expect(midOuterWave.canRebuild).toBe(false); // cannot start rebuild during wave phase

    for (let i = 0; i < 1600; i++) world.step();
    wipeWave = true;
    for (let i = 0; i < 10 && world.getWorldView().phase !== 'prep'; i++) world.step();
    wipeWave = false;

    // Wave 2 prep: left outer is repairable (60g) and mid outer is rebuildable (180g)
    const vmPrep2 = buildTowerWorksViewModel(world.getWorldView());
    expect(vmPrep2.phase).toBe('prep');
    const leftCardPrep2 = vmPrep2.lanes[0].towers[0];
    const midCardPrep2 = vmPrep2.lanes[1].towers[0];
    expect(leftCardPrep2.repairCost).toBe(CAMP_TOWER_REPAIR_COST);
    expect(leftCardPrep2.canRepair).toBe(true);
    expect(midCardPrep2.rebuildCost).toBe(CAMP_TOWER_REBUILD_COST);
    expect(midCardPrep2.canRebuild).toBe(true);

    // Commission mid outer rebuild -> switches cleanly to 'rebuilding' with 2 waves left
    world.enqueueCommand({ type: 'rebuild_tower', towerId: midCardPrep2.towerId });
    world.step();
    const vmBuilding = buildTowerWorksViewModel(world.getWorldView());
    expect(vmBuilding.rebuildingCount).toBe(1);
    expect(vmBuilding.ruinedCount).toBe(0);
    expect(vmBuilding.lanes[1].towers[0].status).toBe('rebuilding');
    expect(vmBuilding.lanes[1].towers[0].wavesLeft).toBe(2);
    expect(vmBuilding.lanes[1].towers[0].buildPct).toBe(28);

    // Companion lane assignment view model lists the 2 companion heroes cleanly
    const companions = buildCompanionLaneViewModel(world.getWorldView());
    expect(companions).toHaveLength(2);
    expect(companions.map((c) => c.assignedLane).sort()).toEqual(['left', 'right']);

    // Fractional HP within [maxHp - 1, maxHp - 0.5) displays as full HP and must NOT enable repair
    const baseView = new SimWorld({ seed: 4402, mode: 'standard_three_lane' }).getWorldView();
    const fractionalView = {
      ...baseView,
      units: baseView.units.map((u) =>
        u.kind === 'tower' && u.lane === 'left' && u.towerTier === 'outer'
          ? { ...u, hp: u.maxHp - 0.7 }
          : u,
      ),
    };
    const vmFrac = buildTowerWorksViewModel(fractionalView);
    expect(vmFrac.damagedCount).toBe(0);
    expect(vmFrac.lanes[0].towers[0].hp).toBe(vmFrac.lanes[0].towers[0].maxHp);
    expect(vmFrac.lanes[0].towers[0].canRepair).toBe(false);
  });

  it('[Audit6 R6-BUG-1] updates Tower Works buttons in place across mid-wave gold & HP ticks without detaching pressed buttons', () => {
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
      disabled = false;
      parentNode: FakeElement | null = null;
      readonly children: FakeElement[] = [];
      readonly dataset: Record<string, string> = {};
      readonly style: Record<string, string> = {};
      readonly classList = new FakeClassList();
      innerHTMLWrites = 0;
      private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
      private _className = '';
      private _textContent = '';
      private _innerHTML = '';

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
        return this._innerHTML;
      }
      set innerHTML(val: string) {
        this.innerHTMLWrites += 1;
        this._innerHTML = val;
        for (const child of this.children) child.parentNode = null;
        this.children.length = 0;
      }
      get isConnected(): boolean {
        let cur: FakeElement | null = this;
        while (cur) {
          if (cur === rootBody) return true;
          cur = cur.parentNode;
        }
        return false;
      }
      append(...nodes: Array<FakeElement | string>): void {
        for (const n of nodes) {
          if (typeof n !== 'string') {
            n.parentNode = this;
            this.children.push(n);
          }
        }
      }
      appendChild(node: FakeElement): FakeElement {
        node.parentNode = this;
        this.children.push(node);
        return node;
      }
      remove(): void {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      setAttribute(): void {}
      addEventListener(type: string, fn: (ev: unknown) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: unknown) => void): void {
        const list = this.listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      }
      click(): void {
        const list = this.listeners.get('click') ?? [];
        for (const fn of [...list]) fn({ target: this });
      }
      blur(): void {}
      querySelector(): FakeElement {
        const stub = new FakeElement('div');
        this.appendChild(stub);
        return stub;
      }
      querySelectorAll(): FakeElement[] {
        return [];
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

    const rootHead = new FakeElement('head');
    const rootBody = new FakeElement('body');
    const fakeDocument = {
      head: rootHead,
      body: rootBody,
      createElement: (tag: string) => new FakeElement(tag),
      getElementById: (id: string) => rootHead.findFirst((el) => el.id === id),
    };

    const g = globalThis as unknown as { document?: unknown };
    const hadDoc = 'document' in g;
    const prevDoc = g.document;
    g.document = fakeDocument;

    try {
      const repairedCalls: number[] = [];
      const overlay = new PrepCampOverlay(
        {
          onBuyItem: () => {},
          onSellItem: () => {},
          onRepairTower: (towerId) => {
            repairedCalls.push(towerId);
          },
          onUpgradeTower: () => {},
          onRebuildTower: () => {},
          onAssignCompanionLane: () => {},
          onStartWaveEarly: () => {},
        },
        rootBody as unknown as HTMLElement,
      );

      const world = new SimWorld({
        seed: 46011,
        mode: 'standard_three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
      });
      const baseView = world.getWorldView();
      const targetTower = baseView.units.find(
        (u) => u.kind === 'tower' && u.lane === 'mid' && u.towerTier === 'outer',
      )!;
      const waveView1 = {
        ...baseView,
        phase: 'wave' as const,
        economy: { ...baseView.economy, gold: 420 },
        units: baseView.units.map((u) => (u.id === targetTower.id ? { ...u, hp: 820 } : u)),
      };

      overlay.setOpen(true, waveView1, true);
      const repairBtn = rootBody.findFirst(
        (el) => el.dataset.worksAction === 'repair' && el.dataset.towerId === String(targetTower.id),
      );
      expect(repairBtn).not.toBeNull();
      expect(repairBtn!.isConnected).toBe(true);
      expect(repairBtn!.disabled).toBe(false);

      // Simulate mid-wave gold kill bounty + tower taking siege hits between mousedown and mouseup
      const waveView2 = {
        ...waveView1,
        economy: { ...waveView1.economy, gold: 444 },
        units: waveView1.units.map((u) => (u.id === targetTower.id ? { ...u, hp: 760 } : u)),
      };
      overlay.update(waveView2, true);

      const repairBtnAfter = rootBody.findFirst(
        (el) => el.dataset.worksAction === 'repair' && el.dataset.towerId === String(targetTower.id),
      );
      // Exact same button instance stays connected so click events are never dropped mid-wave
      expect(repairBtnAfter).toBe(repairBtn);
      expect(repairBtn!.isConnected).toBe(true);
      expect(repairBtn!.disabled).toBe(false);

      // [Audit7 R7-BUG-13] Companion death/respawn must update companion rows in place without detaching lane buttons
      const compHero = waveView1.units.find(
        (u) => u.kind === 'hero' && u.team === 'ally' && !u.isPlayer && u.id !== waveView1.playerHeroId,
      )!;
      const compBtnBefore = rootBody.findFirst(
        (el) => el.dataset.compHero === String(compHero.id) && el.dataset.compLane === 'mid',
      );
      expect(compBtnBefore).not.toBeNull();
      expect(compBtnBefore!.isConnected).toBe(true);

      const waveViewCompDead = {
        ...waveView2,
        units: waveView2.units.map((u) => (u.id === compHero.id ? { ...u, alive: false, hp: 0 } : u)),
      };
      overlay.update(waveViewCompDead, true);
      const compBtnAfter = rootBody.findFirst(
        (el) => el.dataset.compHero === String(compHero.id) && el.dataset.compLane === 'mid',
      );
      expect(compBtnAfter).toBe(compBtnBefore);
      expect(compBtnBefore!.isConnected).toBe(true);

      // [Audit7 R7-BUG-8] Shielded tower exposes shield in Works VM & updates hp text in place
      const waveViewShielded = {
        ...waveViewCompDead,
        units: waveViewCompDead.units.map((u) => (u.id === targetTower.id ? { ...u, shield: 185.2 } : u)),
      };
      const vmShielded = buildTowerWorksViewModel(waveViewShielded);
      expect(vmShielded.lanes[1].towers[0].shield).toBe(186);
      overlay.update(waveViewShielded, true);
      const hpLabel = rootBody.findFirst(
        (el) => el.className === 'bl-camp-tower-hp-text' && el.textContent.includes('+186'),
      );
      expect(hpLabel).not.toBeNull();

      // [Audit7 R7-BUG-8] SimWorld rejects repair_tower on sub-1 HP fractional scratch so 60g is never wasted
      const fracWorld = new SimWorld({ seed: 46012, mode: 'standard_three_lane' });
      const rawFrac = fracWorld as unknown as { units: Array<{ id: number; kind: string; hp: number; maxHp: number }> };
      const fracTower = rawFrac.units.find((u) => u.kind === 'tower')!;
      fracTower.hp = fracTower.maxHp - 0.6;
      const goldBefore = fracWorld.getReadOnlyWorldView().economy.gold;
      fracWorld.enqueueCommand({ type: 'repair_tower', towerId: fracTower.id });
      fracWorld.step();
      expect(fracWorld.getReadOnlyWorldView().economy.gold).toBe(goldBefore);

      // Smart batch repair ("一键全修残塔"): worst-first priority (ratio -> abs HP -> inner > wall > outer -> id) & gold capping
      const leftOuter = baseView.units.find(
        (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'left' && u.towerTier === 'outer',
      )!;
      const rightWall = baseView.units.find(
        (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'right' && u.towerTier === 'wall',
      )!;
      const midInner = baseView.units.find(
        (u) => u.kind === 'tower' && u.team === 'ally' && u.lane === 'mid' && u.towerTier === 'inner',
      )!;

      // Healthy towers hide batch row
      overlay.update(baseView, true);
      const batchRow = rootBody.findFirst((el) => el.dataset.testid === 'camp-repair-batch-row')!;
      const batchBtn = rootBody.findFirst((el) => el.dataset.testid === 'camp-repair-all-btn')!;
      expect(batchRow.classList.contains('is-hidden')).toBe(true);

      // 3 damaged towers: midInner & rightWall both at 40% ratio (rightWall lower abs HP? set exact same abs HP to test inner > wall tie-break!)
      const threeDamagedView = {
        ...baseView,
        economy: { ...baseView.economy, gold: 500 },
        units: baseView.units.map((u) => {
          if (u.id === leftOuter.id) return { ...u, hp: Math.round(u.maxHp * 0.6) };
          if (u.id === rightWall.id) return { ...u, maxHp: 2000, hp: 800 };
          if (u.id === midInner.id) return { ...u, maxHp: 2000, hp: 800 };
          return u;
        }),
      };
      const vmAll3 = buildTowerWorksViewModel(threeDamagedView);
      expect(vmAll3.damagedCount).toBe(3);
      expect(vmAll3.repairAllTowerIds).toEqual([midInner.id, rightWall.id, leftOuter.id]);
      expect(vmAll3.repairAllTotalCost).toBe(180);

      overlay.update(threeDamagedView, true);
      expect(batchRow.classList.contains('is-hidden')).toBe(false);
      expect(batchBtn.disabled).toBe(false);
      expect(batchBtn.textContent).toBe('一键全修 3 塔 (180g)');
      repairedCalls.length = 0;
      batchBtn.click();
      expect(repairedCalls).toEqual([midInner.id, rightWall.id, leftOuter.id]);

      // Partial gold (120g for 3 damaged towers) repairs top 2 worst towers
      const partialGoldView = {
        ...threeDamagedView,
        economy: { ...threeDamagedView.economy, gold: 120 },
      };
      const vmPartial = buildTowerWorksViewModel(partialGoldView);
      expect(vmPartial.repairAllTowerIds).toEqual([midInner.id, rightWall.id]);
      expect(vmPartial.repairAllTotalCost).toBe(120);
      overlay.update(partialGoldView, true);
      expect(batchBtn.disabled).toBe(false);
      expect(batchBtn.textContent).toBe('先修最残 2/3 塔 (120g)');
      repairedCalls.length = 0;
      batchBtn.click();
      expect(repairedCalls).toEqual([midInner.id, rightWall.id]);

      // Insufficient gold (< 60g) disables button and fires zero callbacks
      const lowGoldView = {
        ...threeDamagedView,
        economy: { ...threeDamagedView.economy, gold: 40 },
      };
      overlay.update(lowGoldView, true);
      expect(batchBtn.disabled).toBe(true);
      expect(batchBtn.textContent).toBe('金币不足 (需 60g)');
      repairedCalls.length = 0;
      batchBtn.click();
      expect(repairedCalls).toEqual([]);

      // Live SimWorld end-to-end batch repair: enqueuing all 3 IDs in one tick repairs all 3 & spends 180g
      const liveBatchWorld = new SimWorld({
        seed: 46013,
        mode: 'standard_three_lane',
        heroIds: ['windplume', 'ironwall', 'starspark'],
      });
      const rawBatch = liveBatchWorld as unknown as {
        units: Array<{ id: number; kind: string; team: string; hp: number; maxHp: number }>;
      };
      const allyTowers = rawBatch.units.filter((u) => u.kind === 'tower' && u.team === 'ally').slice(0, 3);
      for (const tw of allyTowers) tw.hp = Math.max(100, tw.maxHp - 400);
      const liveVm = buildTowerWorksViewModel(liveBatchWorld.getWorldView());
      expect(liveVm.repairAllTowerIds).toHaveLength(3);
      const goldStart = liveBatchWorld.getReadOnlyWorldView().economy.gold;
      for (const id of liveVm.repairAllTowerIds) {
        liveBatchWorld.enqueueCommand({ type: 'repair_tower', towerId: id });
      }
      liveBatchWorld.step();
      expect(liveBatchWorld.getReadOnlyWorldView().economy.gold).toBe(goldStart - 180);
      for (const tw of allyTowers) {
        expect(tw.hp).toBeGreaterThan(tw.maxHp - 100);
      }

      // reset() hides batch repair row cleanly without cross-match leakage
      overlay.update(threeDamagedView, true);
      expect(batchRow.classList.contains('is-hidden')).toBe(false);
      overlay.reset();
      expect(batchRow.classList.contains('is-hidden')).toBe(true);
      repairedCalls.length = 0;
      batchBtn.click();
      expect(repairedCalls).toEqual([]);

      // Forward activeDoctrines (bounty_warrant + quartermaster_rebate) and waveInterestMult into ShopPanel
      const collectHtml = (node: FakeElement): string =>
        node.innerHTML + node.children.map((c) => collectHtml(c)).join('');
      const shopCol = rootBody.findFirst((el) => el.classList.contains('bl-camp-shop-col'))!;
      const richBaseView = {
        ...threeDamagedView,
        economy: { ...threeDamagedView.economy, gold: 900 },
      };
      overlay.setOpen(true, richBaseView, true);
      const baseHtml = collectHtml(shopCol);
      expect(baseHtml).toContain('+25g / +25g');
      expect(baseHtml).not.toContain('shop-rebate-badge');

      const doctrineView = {
        ...richBaseView,
        doctrines: {
          active: ['bounty_warrant', 'quartermaster_rebate'] as const,
          pendingOffer: null,
        },
      };
      overlay.update(doctrineView, true);
      const docHtml = collectHtml(shopCol);
      expect(docHtml).toContain('+50g / +50g');
      expect(docHtml).toContain('军需返现 +85g');

      overlay.setWaveInterestMult(1.3);
      overlay.update(doctrineView, true);
      const swiftDocHtml = collectHtml(shopCol);
      expect(swiftDocHtml).toContain('+65g / +65g');

      overlay.reset();
      overlay.setOpen(true, richBaseView, true);
      const resetHtml = collectHtml(shopCol);
      expect(resetHtml).toContain('+25g / +25g');
      expect(resetHtml).not.toContain('shop-rebate-badge');

      // Camp modal CSS must keep zero backdrop-filter for live-gameplay GPU headroom
      const campStyleEl = rootHead.findFirst((el) => el.id === 'beaconlanes-prep-camp-style');
      expect(campStyleEl).not.toBeNull();
      expect(campStyleEl!.textContent).not.toContain('backdrop-filter');

      // Build-path sync: stays sticky across gold/inventory ticks & camp close/reopen,
      // passes explicit buildPathId (avoiding double VM rebuilds), and resets cleanly on match restart
      overlay.reset();
      const tideWorld = new SimWorld({
        seed: 46021,
        mode: 'standard_three_lane',
        heroIds: ['tidebreaker', 'ironwall', 'lanternkeeper'],
      });
      const tideBaseView = tideWorld.getWorldView();
      const overlayPriv = overlay as unknown as {
        selectedBuildPathId: string | null;
        selectedItemId: string | null;
        shopHandle: {
          setBuildPath: (id: string) => void;
          update: (vm: { activeBuildPathId: string | null; buildPathExplicit: boolean; selectedItemId: string }) => void;
        };
      };
      const origShopUpdate = overlayPriv.shopHandle.update.bind(overlayPriv.shopHandle);
      const observedUpdates: Array<{
        activeBuildPathId: string | null;
        buildPathExplicit: boolean;
        selectedItemId: string;
      }> = [];
      overlayPriv.shopHandle.update = (vm) => {
        observedUpdates.push({
          activeBuildPathId: vm.activeBuildPathId,
          buildPathExplicit: vm.buildPathExplicit,
          selectedItemId: vm.selectedItemId,
        });
        origShopUpdate(vm);
      };

      overlay.setOpen(true, tideBaseView, true);
      expect(overlayPriv.selectedBuildPathId).toBe('tidebreaker_push');
      expect(overlayPriv.selectedItemId).toBe('strider_greaves');
      expect(observedUpdates[observedUpdates.length - 1]).toEqual({
        activeBuildPathId: 'tidebreaker_push',
        buildPathExplicit: true,
        selectedItemId: 'strider_greaves',
      });

      // Switch to Route B ("铁潮镇垣") and verify subsequent gold ticks preserve Route B + beacon_horn
      overlayPriv.shopHandle.setBuildPath('tidebreaker_fortress');
      expect(overlayPriv.selectedBuildPathId).toBe('tidebreaker_fortress');
      expect(overlayPriv.selectedItemId).toBe('beacon_horn');

      const tideGoldTick = {
        ...tideBaseView,
        economy: { ...tideBaseView.economy, gold: 640 },
      };
      overlay.update(tideGoldTick, true);
      expect(overlayPriv.selectedBuildPathId).toBe('tidebreaker_fortress');
      expect(overlayPriv.selectedItemId).toBe('beacon_horn');
      expect(observedUpdates[observedUpdates.length - 1]).toEqual({
        activeBuildPathId: 'tidebreaker_fortress',
        buildPathExplicit: true,
        selectedItemId: 'beacon_horn',
      });
      const routeBHtml = collectHtml(shopCol);
      expect(routeBHtml).toContain('烽火传令号');

      // Close and reopen within the same match -> Route B stays sticky
      overlay.setOpen(false);
      overlay.setOpen(true, tideGoldTick, true);
      expect(overlayPriv.selectedBuildPathId).toBe('tidebreaker_fortress');
      expect(overlayPriv.selectedItemId).toBe('beacon_horn');

      // New match reset() clears Route B cleanly back to Path 0 without cross-match leakage
      overlay.reset();
      overlay.setOpen(true, tideBaseView, true);
      expect(overlayPriv.selectedBuildPathId).toBe('tidebreaker_push');
      expect(overlayPriv.selectedItemId).toBe('strider_greaves');
      expect(observedUpdates[observedUpdates.length - 1]).toEqual({
        activeBuildPathId: 'tidebreaker_push',
        buildPathExplicit: true,
        selectedItemId: 'strider_greaves',
      });
      const afterResetHtml = collectHtml(shopCol);
      expect(afterResetHtml).toContain('奔雷行军靴');

      // Preferred build path from Hero Select footer opens Wave 1 directly on Route B and survives same-squad reset()
      overlay.reset();
      overlay.setPreferredBuildPathId('tidebreaker_fortress');
      overlay.setOpen(true, tideBaseView, true);
      expect(overlay.getSelectedBuildPathId()).toBe('tidebreaker_fortress');
      expect(overlayPriv.selectedItemId).toBe('beacon_horn');
      expect(collectHtml(shopCol)).toContain('烽火传令号');

      overlay.reset();
      overlay.setOpen(true, tideBaseView, true);
      expect(overlay.getSelectedBuildPathId()).toBe('tidebreaker_fortress');

      // Cross-hero or invalid preferredBuildPathId safely falls back to hero Path 0
      overlay.reset();
      overlay.setPreferredBuildPathId('ironwall_bastion_aura');
      overlay.setOpen(true, tideBaseView, true);
      expect(overlay.getSelectedBuildPathId()).toBe('tidebreaker_push');
      expect(overlayPriv.selectedItemId).toBe('strider_greaves');

      overlay.setPreferredBuildPathId(null);
      overlay.destroy();
    } finally {
      if (hadDoc) {
        g.document = prevDoc;
      } else {
        delete g.document;
      }
    }
  });
});
