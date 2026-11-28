import Phaser from 'phaser';
import {
  SIM_DT,
  type EntityId,
  type SimEvent,
  type SimWorldView,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../sim/contracts.ts';
import { SimWorld } from '../sim/core/world.ts';
import { SoundEngine } from '../audio/soundEngine.ts';
import { BattlefieldRenderer, type AimPreviewState } from '../render/battlefieldRenderer.ts';
import { M0Hud } from '../render/m0Hud.ts';

interface BattleSceneInitData {
  seed?: number;
}

interface MovementKeys {
  w: Phaser.Input.Keyboard.Key;
  a: Phaser.Input.Keyboard.Key;
  s: Phaser.Input.Keyboard.Key;
  d: Phaser.Input.Keyboard.Key;
  up: Phaser.Input.Keyboard.Key;
  down: Phaser.Input.Keyboard.Key;
  left: Phaser.Input.Keyboard.Key;
  right: Phaser.Input.Keyboard.Key;
}

interface SkillAimMeta {
  range: number;
  aoeRadius?: number;
  color: number;
  selfCast?: boolean;
}

const DEFAULT_SEED = 20261128;
const DIAG_COMPONENT = 0.7071;
const MAX_FRAME_DT = 0.1;
const MAX_STEPS_PER_FRAME = 6;
const CLICK_ASSIST_PADDING = 46;
const CAMERA_LERP_RATE = 8.5;
const LOOKAHEAD_X = 48;
const LOOKAHEAD_Y = 72;
const CAST_PREVIEW_DURATION = 0.36;

const M0_SKILL_AIM_META: Readonly<Record<SkillSlot, SkillAimMeta>> = {
  Q: { range: 320, aoeRadius: 95, color: 0x4de0d0 },
  W: { range: 96, color: 0xf2b84b, selfCast: true },
  E: { range: 220, aoeRadius: 90, color: 0xf2b84b },
  R: { range: 420, aoeRadius: 165, color: 0xffa630 },
};

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function parseInitialSeed(initSeed?: number): number {
  if (typeof initSeed === 'number' && Number.isFinite(initSeed)) {
    const normalized = Math.trunc(initSeed) >>> 0;
    return normalized > 0 ? normalized : DEFAULT_SEED;
  }

  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const raw = new URLSearchParams(window.location.search).get('seed');
    if (raw !== null && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && Number.isInteger(parsed)) {
        const normalized = parsed >>> 0;
        return normalized > 0 ? normalized : DEFAULT_SEED;
      }
    }
  }

  return DEFAULT_SEED;
}

function nextDeterministicSeed(seed: number): number {
  const next = ((seed >>> 0) + 1) >>> 0;
  return next > 0 ? next : 1;
}

/**
 * Playable M0 single-lane BattleScene for 《烽垣三路》 (Beacon Lanes).
 * Drives SimWorld strictly with a fixed 60Hz SIM_DT accumulator, renders via
 * BattlefieldRenderer + M0Hud, and synthesizes audio cues via SoundEngine.
 */
export class BattleScene extends Phaser.Scene {
  private world!: SimWorld;
  private battlefieldRenderer!: BattlefieldRenderer;
  private hud!: M0Hud;
  private soundEngine!: SoundEngine;

  private currentSeed = DEFAULT_SEED;
  private latestView!: SimWorldView;
  private accumulator = 0;

  private moveKeys: MovementKeys | null = null;
  private lastMoveX = 0;
  private lastMoveY = 0;

  private camFocusX = 600;
  private camFocusY = 1360;
  private readonly tempWorldPoint = new Phaser.Math.Vector2();

  private hoveredSkill: SkillSlot | null = null;
  private activeCastPreviewSlot: SkillSlot | null = null;
  private activeCastPreviewTimer = 0;
  private activeCastPreviewTarget: Vec2 | null = null;
  private hasPointerMoved = false;

  private cleanedUp = false;

  constructor() {
    super('BattleScene');
  }

  init(data?: BattleSceneInitData): void {
    this.currentSeed = parseInitialSeed(data?.seed);
  }

  create(): void {
    this.cleanedUp = false;
    this.accumulator = 0;
    this.lastMoveX = 0;
    this.lastMoveY = 0;
    this.hoveredSkill = null;
    this.activeCastPreviewSlot = null;
    this.activeCastPreviewTimer = 0;
    this.activeCastPreviewTarget = null;
    this.hasPointerMoved = false;

    this.soundEngine = new SoundEngine();
    this.battlefieldRenderer = new BattlefieldRenderer(this);
    this.hud = new M0Hud({
      onCastSkill: (slot) => {
        this.castSkill(slot, 'hud');
      },
      onStartWaveEarly: () => {
        this.requestStartWaveEarly();
      },
      onRepairTower: (towerId) => {
        this.requestRepairTower(towerId);
      },
      onToggleMute: () => {
        this.toggleMute();
      },
      onRestart: () => {
        this.restartBattle();
      },
      onSkillHover: (slot) => {
        this.hoveredSkill = slot;
      },
    });
    this.hud.setMuted(this.soundEngine.isMuted());

    this.startWorld(this.currentSeed);
    this.bindInputs();

    this.scale.on('resize', this.handleScaleResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanup, this);

    // Render opening snapshot immediately on frame 0
    this.battlefieldRenderer.render(this.latestView, [], 0, null);
    this.hud.update(this.latestView, []);
  }

  update(_time: number, delta: number): void {
    if (this.cleanedUp) {
      return;
    }

    const frameDt = Math.min(Math.max(delta, 0) / 1000, MAX_FRAME_DT);
    this.accumulator += frameDt;

    this.syncMovementInput();

    const tickEvents: SimEvent[] = [];
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
      this.accumulator -= SIM_DT;
      const stepEvents = this.world.step();
      for (let i = 0; i < stepEvents.length; i++) {
        tickEvents.push(stepEvents[i]);
      }
      steps += 1;
    }

    if (steps > 0) {
      this.latestView = this.world.getWorldView();
    }

    if (tickEvents.length > 0) {
      this.soundEngine.processEvents(tickEvents, this.latestView.playerHeroId);
    }

    if (this.activeCastPreviewTimer > 0) {
      this.activeCastPreviewTimer = Math.max(0, this.activeCastPreviewTimer - frameDt);
      if (this.activeCastPreviewTimer === 0) {
        this.activeCastPreviewSlot = null;
        this.activeCastPreviewTarget = null;
      }
    }

    this.updateCamera(frameDt);

    const aimPreview = this.buildAimPreview();
    this.battlefieldRenderer.render(this.latestView, tickEvents, frameDt, aimPreview);
    this.hud.update(this.latestView, tickEvents);
  }

  private startWorld(seed: number): void {
    this.currentSeed = seed;
    this.world = new SimWorld({
      seed,
      mode: 'm0_single_lane',
    });
    this.accumulator = 0;
    this.lastMoveX = 0;
    this.lastMoveY = 0;
    this.hoveredSkill = null;
    this.activeCastPreviewSlot = null;
    this.activeCastPreviewTimer = 0;
    this.activeCastPreviewTarget = null;
    this.hasPointerMoved = false;

    this.latestView = this.world.getWorldView();
    this.configureCameraBounds();
    this.snapCameraToPlayerHero();
  }

  private restartBattle(): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    this.battlefieldRenderer.reset();
    this.hud.reset();
    this.startWorld(nextDeterministicSeed(this.currentSeed));
    this.battlefieldRenderer.render(this.latestView, [], 0, null);
    this.hud.update(this.latestView, []);
  }

  private configureCameraBounds(): void {
    const cam = this.cameras.main;
    const view = this.latestView;
    cam.setZoom(1.0);

    // If map is narrower than viewport (e.g. 1200 < 1280), center horizontally so lane aligns cleanly
    const boundsX = view.mapWidth < cam.width ? (view.mapWidth - cam.width) / 2 : 0;
    const boundsW = Math.max(view.mapWidth, cam.width);
    const boundsY = view.mapHeight < cam.height ? (view.mapHeight - cam.height) / 2 : 0;
    const boundsH = Math.max(view.mapHeight, cam.height);
    cam.setBounds(boundsX, boundsY, boundsW, boundsH);
  }

  private snapCameraToPlayerHero(): void {
    const hero = this.findPlayerHero(this.latestView);
    if (hero) {
      this.camFocusX = hero.pos.x;
      this.camFocusY = hero.pos.y;
    } else {
      this.camFocusX = this.latestView.mapWidth * 0.5;
      this.camFocusY = this.latestView.mapHeight * 0.72;
    }
    this.cameras.main.centerOn(this.camFocusX, this.camFocusY);
  }

  private updateCamera(frameDt: number): void {
    const hero = this.findPlayerHero(this.latestView);
    if (!hero) {
      return;
    }

    const cam = this.cameras.main;
    let lookX = 0;
    let lookY = 0;

    const pointer = this.input.activePointer;
    if (
      this.hasPointerMoved &&
      pointer &&
      pointer.x >= 0 &&
      pointer.x <= cam.width &&
      pointer.y >= 0 &&
      pointer.y <= cam.height
    ) {
      const normX = clamp((pointer.x / Math.max(1, cam.width) - 0.5) * 2, -1, 1);
      const normY = clamp((pointer.y / Math.max(1, cam.height) - 0.5) * 2, -1, 1);
      lookX = normX * LOOKAHEAD_X;
      lookY = normY * LOOKAHEAD_Y;
    }

    const targetX = hero.pos.x + lookX;
    const targetY = hero.pos.y + lookY;
    const alpha = 1 - Math.exp(-CAMERA_LERP_RATE * frameDt);

    this.camFocusX += (targetX - this.camFocusX) * alpha;
    this.camFocusY += (targetY - this.camFocusY) * alpha;
    cam.centerOn(this.camFocusX, this.camFocusY);
  }

  private bindInputs(): void {
    this.input.mouse?.disableContextMenu();
    this.input.on('pointerdown', this.handlePointerDown, this);
    this.input.on('pointermove', this.handlePointerMove, this);

    const kb = this.input.keyboard;
    if (kb) {
      this.moveKeys = {
        w: kb.addKey(Phaser.Input.Keyboard.KeyCodes.W, false),
        a: kb.addKey(Phaser.Input.Keyboard.KeyCodes.A, false),
        s: kb.addKey(Phaser.Input.Keyboard.KeyCodes.S, false),
        d: kb.addKey(Phaser.Input.Keyboard.KeyCodes.D, false),
        up: kb.addKey(Phaser.Input.Keyboard.KeyCodes.UP, false),
        down: kb.addKey(Phaser.Input.Keyboard.KeyCodes.DOWN, false),
        left: kb.addKey(Phaser.Input.Keyboard.KeyCodes.LEFT, false),
        right: kb.addKey(Phaser.Input.Keyboard.KeyCodes.RIGHT, false),
      };
      kb.on('keydown', this.handleKeyDown, this);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this.handleWindowBlur);
    }
  }

  private readonly handleWindowBlur = (): void => {
    if (this.cleanedUp) {
      return;
    }
    this.pushQuantizedMove(0, 0);
  };

  private handleScaleResize(): void {
    if (this.cleanedUp) {
      return;
    }
    this.configureCameraBounds();
  }

  private syncMovementInput(): void {
    if (!this.moveKeys) {
      return;
    }

    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      this.pushQuantizedMove(0, 0);
      return;
    }

    const left = this.moveKeys.a.isDown || this.moveKeys.left.isDown;
    const right = this.moveKeys.d.isDown || this.moveKeys.right.isDown;
    const up = this.moveKeys.w.isDown || this.moveKeys.up.isDown;
    const down = this.moveKeys.s.isDown || this.moveKeys.down.isDown;

    const rawX = (right ? 1 : 0) - (left ? 1 : 0);
    const rawY = (down ? 1 : 0) - (up ? 1 : 0);

    let qx = 0;
    let qy = 0;
    if (rawX !== 0 && rawY !== 0) {
      qx = rawX * DIAG_COMPONENT;
      qy = rawY * DIAG_COMPONENT;
    } else {
      qx = rawX;
      qy = rawY;
    }

    this.pushQuantizedMove(qx, qy);
  }

  private pushQuantizedMove(qx: number, qy: number): void {
    if (qx === this.lastMoveX && qy === this.lastMoveY) {
      return;
    }
    this.lastMoveX = qx;
    this.lastMoveY = qy;
    this.world.enqueueCommand({
      type: 'move',
      heroId: this.latestView.playerHeroId,
      dir: { x: qx, y: qy },
    });
  }

  private handlePointerMove(): void {
    this.hasPointerMoved = true;
  }

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    if (this.cleanedUp || pointer.button !== 0) {
      return;
    }

    // Ignore clicks on DOM HUD overlays if an event ever bubbles into Phaser
    if (pointer.event && pointer.event.target !== this.game.canvas) {
      return;
    }

    this.hasPointerMoved = true;
    this.soundEngine.unlock();

    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      return;
    }

    const worldPos = this.getPointerWorldPos(pointer);
    const enemy = this.findNearestEnemyNearPoint(worldPos, CLICK_ASSIST_PADDING);
    this.battlefieldRenderer.showTargetPulse(worldPos, enemy !== null);

    if (enemy) {
      this.world.enqueueCommand({
        type: 'basic_attack',
        heroId: this.latestView.playerHeroId,
        targetId: enemy.id,
        targetPos: worldPos,
      });
    } else {
      this.world.enqueueCommand({
        type: 'basic_attack',
        heroId: this.latestView.playerHeroId,
        targetPos: worldPos,
      });
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.cleanedUp || event.repeat) {
      return;
    }

    switch (event.code) {
      case 'KeyQ':
      case 'Digit1':
        this.castSkill('Q', 'keyboard');
        break;
      case 'Digit2':
      case 'KeyF':
        this.castSkill('W', 'keyboard');
        break;
      case 'KeyW':
        // Plain W is reserved for WASD upward movement to avoid burning W shield/mana on every step;
        // Shift+W (along with 2, F, and HUD click) triggers W skill cleanly.
        if (event.shiftKey) {
          this.castSkill('W', 'keyboard');
        }
        break;
      case 'KeyE':
      case 'Digit3':
        this.castSkill('E', 'keyboard');
        break;
      case 'KeyR':
      case 'Digit4':
        this.castSkill('R', 'keyboard');
        break;
      case 'Space':
        event.preventDefault();
        this.requestStartWaveEarly();
        break;
      case 'KeyM':
        this.toggleMute();
        break;
      default:
        break;
    }
  }

  private castSkill(slot: SkillSlot, source: 'keyboard' | 'hud'): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();

    if (this.latestView.phase === 'victory' || this.latestView.phase === 'defeat') {
      return;
    }

    const hero = this.findPlayerHero(this.latestView);
    if (!hero || !hero.alive) {
      return;
    }

    const aimMeta = M0_SKILL_AIM_META[slot];
    let targetPos: Vec2;
    let targetId: EntityId | undefined;

    if (aimMeta.selfCast) {
      targetPos = { x: hero.pos.x, y: hero.pos.y };
    } else if (source === 'hud' || !this.hasPointerMoved) {
      // Smart targeting when clicking a bottom-right HUD button so pointer location doesn't misfire
      const nearestEnemy = this.findNearestEnemyToHero(hero, aimMeta.range + 220);
      if (nearestEnemy) {
        targetPos = { x: nearestEnemy.pos.x, y: nearestEnemy.pos.y };
        targetId = nearestEnemy.id;
      } else {
        targetPos = {
          x: clamp(hero.pos.x + Math.cos(hero.facing) * Math.min(aimMeta.range, 220), 0, this.latestView.mapWidth),
          y: clamp(hero.pos.y + Math.sin(hero.facing) * Math.min(aimMeta.range, 220), 0, this.latestView.mapHeight),
        };
      }
    } else {
      targetPos = this.getPointerWorldPos(this.input.activePointer);
      const enemyUnderCursor = this.findNearestEnemyNearPoint(targetPos, CLICK_ASSIST_PADDING);
      if (enemyUnderCursor) {
        targetId = enemyUnderCursor.id;
      }
    }

    this.world.enqueueCommand({
      type: 'cast_skill',
      heroId: hero.id,
      slot,
      targetPos,
      ...(targetId !== undefined ? { targetId } : {}),
    });

    this.activeCastPreviewSlot = slot;
    this.activeCastPreviewTimer = CAST_PREVIEW_DURATION;
    this.activeCastPreviewTarget = this.clampToSkillRange(hero.pos, targetPos, aimMeta.range);
  }

  private requestStartWaveEarly(): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep') {
      this.world.enqueueCommand({ type: 'start_wave_early' });
    }
  }

  private requestRepairTower(towerId: EntityId): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    if (this.latestView.phase === 'prep' || this.latestView.phase === 'wave') {
      this.world.enqueueCommand({ type: 'repair_tower', towerId });
    }
  }

  private toggleMute(): void {
    if (this.cleanedUp) {
      return;
    }
    this.soundEngine.unlock();
    const nextMuted = !this.soundEngine.isMuted();
    this.soundEngine.setMuted(nextMuted);
    this.hud.setMuted(nextMuted);
  }

  private buildAimPreview(): AimPreviewState | null {
    const hero = this.findPlayerHero(this.latestView);
    if (!hero || !hero.alive) {
      return null;
    }

    if (this.hoveredSkill !== null) {
      const meta = M0_SKILL_AIM_META[this.hoveredSkill];
      const pointerPos = this.getPointerWorldPos(this.input.activePointer);
      const clampedTarget = meta.selfCast
        ? { x: hero.pos.x, y: hero.pos.y }
        : this.clampToSkillRange(hero.pos, pointerPos, meta.range);
      return {
        origin: hero.pos,
        range: meta.range,
        targetPos: clampedTarget,
        aoeRadius: meta.aoeRadius,
        color: meta.color,
        alpha: 0.42,
      };
    }

    if (this.activeCastPreviewSlot !== null && this.activeCastPreviewTimer > 0) {
      const meta = M0_SKILL_AIM_META[this.activeCastPreviewSlot];
      const fade = clamp(this.activeCastPreviewTimer / CAST_PREVIEW_DURATION, 0, 1);
      return {
        origin: hero.pos,
        range: meta.range,
        targetPos: this.activeCastPreviewTarget ?? hero.pos,
        aoeRadius: meta.aoeRadius,
        color: meta.color,
        alpha: 0.38 * fade,
      };
    }

    return null;
  }

  private getPointerWorldPos(pointer: Phaser.Input.Pointer): Vec2 {
    const worldPt = this.cameras.main.getWorldPoint(pointer.x, pointer.y, this.tempWorldPoint);
    return {
      x: clamp(worldPt.x, 0, this.latestView.mapWidth),
      y: clamp(worldPt.y, 0, this.latestView.mapHeight),
    };
  }

  private clampToSkillRange(origin: Vec2, target: Vec2, maxRange: number): Vec2 {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const d = Math.hypot(dx, dy);
    if (d <= maxRange || d <= 1e-6) {
      return { x: target.x, y: target.y };
    }
    const scale = maxRange / d;
    return {
      x: origin.x + dx * scale,
      y: origin.y + dy * scale,
    };
  }

  private findPlayerHero(view: SimWorldView): UnitState | null {
    for (let i = 0; i < view.units.length; i++) {
      if (view.units[i].id === view.playerHeroId) {
        return view.units[i];
      }
    }
    return null;
  }

  private findNearestEnemyNearPoint(point: Vec2, padding: number): UnitState | null {
    let best: UnitState | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;

    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (!u.alive || u.team !== 'enemy') {
        continue;
      }
      const dx = u.pos.x - point.x;
      const dy = u.pos.y - point.y;
      const distSq = dx * dx + dy * dy;
      const maxR = u.radius + padding;
      if (distSq <= maxR * maxR && distSq < bestDistSq) {
        bestDistSq = distSq;
        best = u;
      }
    }
    return best;
  }

  private findNearestEnemyToHero(hero: UnitState, maxDist: number): UnitState | null {
    let best: UnitState | null = null;
    let bestDistSq = maxDist * maxDist;

    for (let i = 0; i < this.latestView.units.length; i++) {
      const u = this.latestView.units[i];
      if (!u.alive || u.team !== 'enemy') {
        continue;
      }
      const dx = u.pos.x - hero.pos.x;
      const dy = u.pos.y - hero.pos.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = u;
      }
    }
    return best;
  }

  private cleanup(): void {
    if (this.cleanedUp) {
      return;
    }
    this.cleanedUp = true;

    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this.handleWindowBlur);
    }

    this.input.off('pointerdown', this.handlePointerDown, this);
    this.input.off('pointermove', this.handlePointerMove, this);
    this.input.keyboard?.off('keydown', this.handleKeyDown, this);
    this.scale.off('resize', this.handleScaleResize, this);

    this.moveKeys = null;
    this.battlefieldRenderer?.destroy();
    this.hud?.destroy();
    this.soundEngine?.dispose();
  }
}
