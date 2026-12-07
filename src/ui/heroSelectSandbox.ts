import { getHeroBuildPaths, getHeroDefinition } from '../data/heroes';
import type { HeroId, LaneId } from '../data/types';
import {
  DEFAULT_COMPANION_HERO_IDS,
  DEFAULT_COMPANION_LANES,
  DEFAULT_MAIN_HERO_ID,
  LANE_LABELS,
  buildHeroSelectViewModel,
  escapeHtml,
  mountHeroSelect,
  type CompanionIndex,
  type CoverageGrade,
  type HeroSelectViewModel,
  type InspectedSkillSlot,
  type SquadPresetId,
  type SquadSelection,
  type SquadSlot,
} from './heroSelect';

export interface HeroSelectSandboxState {
  readonly mainHeroId: HeroId;
  readonly companionHeroIds: readonly [HeroId, HeroId];
  readonly companionLanes: readonly [LaneId, LaneId];
  readonly hasDuplicateCompanionLane: boolean;
  readonly inspectedHeroId: HeroId;
  readonly inspectedSkillSlot: InspectedSkillSlot;
  readonly activePresetId: SquadPresetId | null;
  readonly coverageGrade: CoverageGrade;
  readonly coverageScorePercent: number;
  readonly coverageCount: number;
  readonly coverageTotal: number;
  readonly coverageWarnings: readonly string[];
  readonly confirmCount: number;
  readonly lastConfirmed: SquadSelection | null;
}

export interface HeroSelectSandboxBridge {
  inspectHero(heroId: HeroId): HeroSelectSandboxState;
  inspectSkill(slot: InspectedSkillSlot): HeroSelectSandboxState;
  assignHero(heroId: HeroId, slot: SquadSlot): HeroSelectSandboxState;
  applyPreset(presetId: SquadPresetId): HeroSelectSandboxState;
  setCompanionLane(
    companionIndex: CompanionIndex,
    lane: LaneId,
  ): HeroSelectSandboxState;
  confirm(): HeroSelectSandboxState;
  reset(): HeroSelectSandboxState;
  getState(): HeroSelectSandboxState;
  getViewModel(): HeroSelectViewModel;
}

declare global {
  interface Window {
    __HERO_SELECT_SANDBOX__?: HeroSelectSandboxBridge;
  }
}

const mountEl = document.getElementById('hero-select-mount');
const confirmToastEl = document.getElementById('confirm-toast');

if (!mountEl) {
  throw new Error('Missing #hero-select-mount container');
}

let confirmCount = 0;
let lastConfirmed: SquadSelection | null = null;

function cloneConfirmedSelection(selection: SquadSelection): SquadSelection {
  return {
    mainHeroId: selection.mainHeroId,
    companionHeroIds: [
      selection.companionHeroIds[0],
      selection.companionHeroIds[1],
    ],
    companionLanes: [selection.companionLanes[0], selection.companionLanes[1]],
    ...(selection.mainBuildPathId !== undefined
      ? { mainBuildPathId: selection.mainBuildPathId }
      : {}),
  };
}

function formatConfirmedText(selection: SquadSelection): string {
  const mainDef = getHeroDefinition(selection.mainHeroId);
  const comp1Def = getHeroDefinition(selection.companionHeroIds[0]);
  const comp2Def = getHeroDefinition(selection.companionHeroIds[1]);
  const lane1 = LANE_LABELS[selection.companionLanes[0]];
  const lane2 = LANE_LABELS[selection.companionLanes[1]];
  const buildPath =
    selection.mainBuildPathId !== undefined
      ? getHeroBuildPaths(mainDef).find(
          (path) => path.id === selection.mainBuildPathId,
        )
      : undefined;
  const mainLabel = buildPath
    ? `${mainDef.name}（${buildPath.name}）`
    : mainDef.name;
  return `主控 ${mainLabel} · 随从1 ${comp1Def.name}（${lane1}） · 随从2 ${comp2Def.name}（${lane2}）`;
}

function renderConfirmToast(): void {
  if (!confirmToastEl) {
    return;
  }
  if (!lastConfirmed) {
    confirmToastEl.classList.remove('confirm-toast--visible');
    confirmToastEl.innerHTML = '';
    return;
  }
  const summary = formatConfirmedText(lastConfirmed);
  confirmToastEl.innerHTML = `
    <span class="confirm-toast-badge">已锁定编队 #${confirmCount}</span>
    <span class="confirm-toast-text">${escapeHtml(summary)}</span>
    <button type="button" class="confirm-toast-close" data-toast-close aria-label="收起确认提示">收起</button>
  `;
  confirmToastEl.classList.add('confirm-toast--visible');
}

confirmToastEl?.addEventListener('click', (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest('[data-toast-close]')) {
    confirmToastEl.classList.remove('confirm-toast--visible');
    confirmToastEl.innerHTML = '';
  }
});

const handle = mountHeroSelect(
  mountEl,
  {
    onConfirm(selection) {
      confirmCount += 1;
      lastConfirmed = cloneConfirmedSelection(selection);
      renderConfirmToast();
    },
  },
  {
    mainHeroId: DEFAULT_MAIN_HERO_ID,
    companionHeroIds: DEFAULT_COMPANION_HERO_IDS,
    companionLanes: DEFAULT_COMPANION_LANES,
    inspectedHeroId: DEFAULT_MAIN_HERO_ID,
  },
);

function snapshotState(): HeroSelectSandboxState {
  const vm = handle.getViewModel();
  return {
    mainHeroId: vm.mainHeroId,
    companionHeroIds: [vm.companionHeroIds[0], vm.companionHeroIds[1]],
    companionLanes: [vm.companionLanes[0], vm.companionLanes[1]],
    hasDuplicateCompanionLane: vm.hasDuplicateCompanionLane,
    inspectedHeroId: vm.inspectedHeroId,
    inspectedSkillSlot: handle.getInspectedSkillSlot(),
    activePresetId: vm.activePresetId,
    coverageGrade: vm.coverage.grade,
    coverageScorePercent: vm.coverage.scorePercent,
    coverageCount: vm.coverage.coveredCount,
    coverageTotal: vm.coverage.totalCount,
    coverageWarnings: [...vm.coverage.warnings],
    confirmCount,
    lastConfirmed: lastConfirmed ? cloneConfirmedSelection(lastConfirmed) : null,
  };
}

const bridge: HeroSelectSandboxBridge = {
  inspectHero(heroId: HeroId): HeroSelectSandboxState {
    handle.inspectHero(heroId);
    return snapshotState();
  },
  inspectSkill(slot: InspectedSkillSlot): HeroSelectSandboxState {
    handle.inspectSkill(slot);
    return snapshotState();
  },
  assignHero(heroId: HeroId, slot: SquadSlot): HeroSelectSandboxState {
    handle.assignHero(heroId, slot);
    return snapshotState();
  },
  applyPreset(presetId: SquadPresetId): HeroSelectSandboxState {
    handle.applyPreset(presetId);
    return snapshotState();
  },
  setCompanionLane(
    companionIndex: CompanionIndex,
    lane: LaneId,
  ): HeroSelectSandboxState {
    handle.setCompanionLane(companionIndex, lane);
    return snapshotState();
  },
  confirm(): HeroSelectSandboxState {
    handle.confirm();
    return snapshotState();
  },
  reset(): HeroSelectSandboxState {
    confirmCount = 0;
    lastConfirmed = null;
    renderConfirmToast();
    handle.update(
      buildHeroSelectViewModel({
        mainHeroId: DEFAULT_MAIN_HERO_ID,
        companionHeroIds: DEFAULT_COMPANION_HERO_IDS,
        companionLanes: DEFAULT_COMPANION_LANES,
        inspectedHeroId: DEFAULT_MAIN_HERO_ID,
      }),
    );
    handle.inspectSkill('Q');
    return snapshotState();
  },
  getState(): HeroSelectSandboxState {
    return snapshotState();
  },
  getViewModel(): HeroSelectViewModel {
    return handle.getViewModel();
  },
};

window.__HERO_SELECT_SANDBOX__ = bridge;
