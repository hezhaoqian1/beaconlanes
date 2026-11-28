import Phaser from 'phaser';
import type { HeroId } from '../sim/contracts.ts';
import {
  mountHeroSelect,
  type HeroSelectHandle,
  type HeroSelectInput,
  type SquadSelection,
} from '../ui/heroSelect.ts';

export interface HeroSelectSceneInitData {
  forceShow?: boolean;
  initialSquad?: SquadSelection;
  seed?: number;
}

const STYLE_ELEMENT_ID = 'bl-hero-select-scene-styles';

const OVERLAY_CSS = `
.bl-hs-scene-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 10px;
  overflow-y: auto;
  background:
    radial-gradient(circle at 22% 16%, rgba(77, 224, 208, 0.12), transparent 44%),
    radial-gradient(circle at 82% 84%, rgba(242, 184, 75, 0.14), transparent 48%),
    linear-gradient(180deg, rgba(8, 12, 28, 0.94) 0%, rgba(5, 8, 20, 0.98) 100%);
}
.bl-hs-scene-stage {
  width: min(1248px, 100%);
  max-height: 100%;
  margin: auto;
}
`;

function ensureOverlayStyles(): void {
  if (typeof document === 'undefined') {
    return;
  }
  if (!document.getElementById(STYLE_ELEMENT_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = OVERLAY_CSS;
    document.head.append(style);
  }
}

function shouldSkipHeroSelectByQuery(): {
  skip: boolean;
  mode?: 'm0_single_lane' | 'standard_three_lane';
  heroId?: HeroId;
} {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return { skip: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawMode = params.get('mode');
  if (rawMode === 'm0' || rawMode === 'm0_single_lane') {
    return { skip: true, mode: 'm0_single_lane' };
  }
  const rawHero = params.get('hero')?.trim();
  const autostart = params.get('autostart');
  if (autostart === '1' || autostart === 'true' || (rawHero && rawHero.length > 0)) {
    return {
      skip: true,
      mode: 'standard_three_lane',
      ...(rawHero ? { heroId: rawHero } : {}),
    };
  }
  return { skip: false };
}

/**
 * Opening 1-main + 2-companion Hero Select & lane-deployment scene for 《烽垣三路》.
 * Mounts the shared Heroes-Team `mountHeroSelect` UI in a centered viewport overlay and
 * hands the confirmed `SquadSelection` straight into `BattleScene`.
 * Respects direct-launch query params (`?mode=m0`, `?hero=...`, `?autostart=1`) so
 * automated tests and quick-launch URLs continue jumping directly into battle.
 */
export class HeroSelectScene extends Phaser.Scene {
  private backdropEl: HTMLDivElement | null = null;
  private heroSelectHandle: HeroSelectHandle | null = null;
  private initData: HeroSelectSceneInitData = {};
  private cleanedUp = false;

  constructor() {
    super('HeroSelectScene');
  }

  init(data?: HeroSelectSceneInitData): void {
    this.initData = data ?? {};
  }

  create(): void {
    this.cleanedUp = false;

    if (!this.initData.forceShow) {
      const bypass = shouldSkipHeroSelectByQuery();
      if (bypass.skip) {
        this.scene.start('BattleScene', {
          mode: bypass.mode,
          heroId: bypass.heroId,
          seed: this.initData.seed,
        });
        return;
      }
    }

    this.cameras.main.setBackgroundColor('#090d1f');
    this.drawBackdropAstrolabe();

    ensureOverlayStyles();

    const backdrop = document.createElement('div');
    backdrop.className = 'bl-hs-scene-backdrop';
    backdrop.dataset.testid = 'hero-select-backdrop';

    const stage = document.createElement('div');
    stage.className = 'bl-hs-scene-stage';
    backdrop.append(stage);
    document.body.append(backdrop);
    this.backdropEl = backdrop;

    const initialInput: HeroSelectInput = this.initData.initialSquad
      ? {
          mainHeroId: this.initData.initialSquad.mainHeroId,
          companionHeroIds: this.initData.initialSquad.companionHeroIds,
          companionLanes: this.initData.initialSquad.companionLanes,
          inspectedHeroId: this.initData.initialSquad.mainHeroId,
        }
      : {};

    this.heroSelectHandle = mountHeroSelect(
      stage,
      {
        onConfirm: (selection) => {
          this.launchBattle(selection);
        },
      },
      initialInput,
    );

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanup, this);
  }

  private drawBackdropAstrolabe(): void {
    const g = this.add.graphics();
    const cx = this.scale.width * 0.5;
    const cy = this.scale.height * 0.5;
    g.lineStyle(1, 0x2a3b6e, 0.25);
    g.strokeCircle(cx, cy, 240);
    g.strokeCircle(cx, cy, 380);
    g.strokeCircle(cx, cy, 520);
  }

  private launchBattle(selection: SquadSelection): void {
    if (this.cleanedUp) {
      return;
    }
    const confirmed: SquadSelection = {
      mainHeroId: selection.mainHeroId,
      companionHeroIds: [selection.companionHeroIds[0], selection.companionHeroIds[1]],
      companionLanes: [selection.companionLanes[0], selection.companionLanes[1]],
    };
    this.cleanup();
    this.scene.start('BattleScene', {
      mode: 'standard_three_lane',
      seed: this.initData.seed,
      squad: confirmed,
    });
  }

  private cleanup(): void {
    if (this.cleanedUp) {
      return;
    }
    this.cleanedUp = true;
    this.heroSelectHandle?.destroy();
    this.heroSelectHandle = null;
    this.backdropEl?.remove();
    this.backdropEl = null;
  }
}
