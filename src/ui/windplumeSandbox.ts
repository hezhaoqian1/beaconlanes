import { getHeroDefinition } from '../data/heroes';
import {
  SIM_DT,
  type EntityId,
  type ProjectileState,
  type SimEvent,
  type SimWorldView,
  type SkillSlot,
  type UnitState,
  type Vec2,
} from '../sim/contracts';
import { SimWorld } from '../sim/core/world';
import {
  WINDPLUME_Q_SPREAD_ANGLES_RAD,
  WINDPLUME_R_LONG_RANGE_THRESHOLD,
  WINDPLUME_W_DASH_DISTANCE,
  createHeroSystem,
  getXpToNextLevel,
} from '../sim/heroes';
import {
  SKILL_KEY_LABEL,
  buildPlayerSkillBarFromWorld,
  mountSkillBar,
} from './skillBar';

/**
 * 与战场组 src/render/battlefieldRenderer.ts 完全对齐的「烽火与星图」色彩与剪影规范。
 */
const COLOR_SKY = '#0b1024';
const COLOR_CAUSEWAY = '#17203d';
const COLOR_CAUSEWAY_INNER = '#1c284b';
const COLOR_CAUSEWAY_TRENCH = '#0d1328';
const COLOR_BRASS_DARK = '#80622d';
const COLOR_BRASS_BRIGHT = '#c89a45';
const COLOR_AMBER_GOLD = '#f2b84b';
const COLOR_WARM_IVORY = '#fff3d1';
const COLOR_DANGER_RED = '#ff3b5c';

const VIEW_W = 1140;
const VIEW_H = 560;
const MERGE_WINDOW_SEC = 0.28;

interface MergedFloatingNumber {
  targetId: EntityId | null;
  kind: 'damage' | 'heal' | 'gold' | 'level';
  x: number;
  y: number;
  amount: number;
  label: string;
  color: string;
  age: number;
  duration: number;
  scale: number;
}

interface SkillCastVfx {
  slot: SkillSlot;
  origin: Vec2;
  aimDir: Vec2;
  age: number;
  duration: number;
}

const canvas = document.getElementById('arena') as HTMLCanvasElement;
const ctx2d = canvas.getContext('2d')!;
const skillbarMount = document.getElementById('skillbar-mount')!;
const waveReadout = document.getElementById('wave-readout')!;
const goldReadout = document.getElementById('gold-readout')!;
const beaconReadout = document.getElementById('beacon-readout')!;
const logBanner = document.getElementById('combat-banner')!;

canvas.width = VIEW_W;
canvas.height = VIEW_H;

const heroSystem = createHeroSystem();
let simWorld!: SimWorld;
let latestView!: SimWorldView;
let camX = 600;
let camY = 1280;
let elapsedTime = 0;

const keysHeld = new Set<string>();
const mouseScreen: Vec2 = { x: VIEW_W * 0.5, y: VIEW_H * 0.28 };
let mouseDown = false;
let hoveredSkill: SkillSlot | null = null;
let lastMoveX = 0;
let lastMoveY = 0;

const floaters: MergedFloatingNumber[] = [];
const castVfxList: SkillCastVfx[] = [];

// Deterministic background starfield matching Core's hashStep layout
const stars: Array<{ x: number; y: number; size: number; gold: boolean }> = [];
{
  let s = 20261128 ^ 0x4b1c9d;
  const nextH = () => {
    s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ (s >>> 15), s | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 160; i += 1) {
    stars.push({
      x: nextH() * 1400 - 100,
      y: nextH() * 1900 - 50,
      size: nextH() > 0.85 ? 2.6 : 1.5,
      gold: nextH() > 0.82,
    });
  }
}

function showBanner(text: string): void {
  logBanner.textContent = text;
}

function screenToWorld(screen: Vec2): Vec2 {
  return {
    x: camX - VIEW_W * 0.5 + screen.x,
    y: camY - VIEW_H * 0.5 + screen.y,
  };
}

function getHeroUnit(view: SimWorldView): UnitState | undefined {
  return view.units.find((u) => u.id === view.playerHeroId);
}

function resolveAimDir(hero: UnitState, worldTarget: Vec2): Vec2 {
  const dx = worldTarget.x - hero.pos.x;
  const dy = worldTarget.y - hero.pos.y;
  const len = Math.hypot(dx, dy);
  if (len > 1e-4) {
    return { x: dx / len, y: dy / len };
  }
  return { x: Math.cos(hero.facing), y: Math.sin(hero.facing) };
}

function resetBattle(level: number): void {
  heroSystem.reset();
  floaters.length = 0;
  castVfxList.length = 0;
  lastMoveX = 0;
  lastMoveY = 0;

  let pendingStartLevel = level;
  const sandboxHooks = {
    ...heroSystem.hooks,
    onHeroTick(
      ctx: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[0],
      hero: UnitState,
    ) {
      if (pendingStartLevel > 1 && hero.isPlayer) {
        let totalXp = 0;
        for (let lv = hero.level ?? 1; lv < pendingStartLevel; lv += 1) {
          totalXp += getXpToNextLevel(lv);
        }
        if (totalXp > 0) {
          heroSystem.grantXp(hero, totalXp, ctx);
        }
        hero.hp = hero.maxHp;
        hero.mana = hero.maxMana;
        pendingStartLevel = 1;
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };

  simWorld = new SimWorld({
    seed: 20261128,
    mode: 'm0_single_lane',
    heroIds: ['windplume'],
    hooks: sandboxHooks,
  });

  // Start Wave 1 and advance SimWorld cleanly via public SimCommands until mid-lane clash (<=275px)
  simWorld.enqueueCommand({ type: 'start_wave_early' });
  latestView = simWorld.getWorldView();
  const heroId = latestView.playerHeroId;
  simWorld.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: -1 } });
  for (let i = 0; i < 420; i += 1) {
    simWorld.step();
    const view = simWorld.getWorldView();
    const h = view.units.find((u) => u.id === heroId);
    const enemies = view.units.filter((u) => u.alive && u.team === 'enemy');
    if (
      h &&
      enemies.some((e) => Math.hypot(e.pos.x - h.pos.x, e.pos.y - h.pos.y) <= 275)
    ) {
      break;
    }
  }
  simWorld.enqueueCommand({ type: 'move', heroId, dir: { x: 0, y: 0 } });
  simWorld.step();
  latestView = simWorld.getWorldView();

  const hero = getHeroUnit(latestView);
  if (hero) {
    camX = hero.pos.x;
    camY = Math.max(VIEW_H * 0.5, hero.pos.y - 125);
  }
  showBanner(`风翎 Lv.${level} 已接入真实 SimWorld 战斗 · WASD 走A · Q/F/E/R 施法`);
}

function pushMergedDamageNumber(
  targetId: EntityId,
  pos: Vec2,
  amount: number,
  color: string,
): void {
  const existing = floaters.find(
    (f) =>
      f.kind === 'damage' &&
      f.targetId === targetId &&
      f.age <= MERGE_WINDOW_SEC,
  );
  if (existing) {
    existing.amount += amount;
    existing.label = `-${Math.round(existing.amount)}`;
    existing.x = pos.x;
    existing.y = pos.y - 22;
    existing.age = 0;
    existing.scale = Math.min(1.42, existing.scale + 0.08);
    return;
  }
  floaters.push({
    targetId,
    kind: 'damage',
    x: pos.x,
    y: pos.y - 22,
    amount,
    label: `-${Math.round(amount)}`,
    color,
    age: 0,
    duration: 0.78,
    scale: amount >= 75 ? 1.18 : 0.98,
  });
}

function ingestEvents(events: readonly SimEvent[]): void {
  const hero = getHeroUnit(latestView);
  const playerId = latestView.playerHeroId;

  for (const ev of events) {
    switch (ev.type) {
      case 'skill_cast': {
        const key = SKILL_KEY_LABEL[ev.slot];
        const def = getHeroDefinition('windplume').skills[ev.slot];
        showBanner(`风翎施放 [${key}] ${def.name}`);
        const target = ev.targetPos ?? screenToWorld(mouseScreen);
        const dir = hero
          ? resolveAimDir({ ...hero, pos: ev.pos }, target)
          : { x: 0, y: -1 };
        castVfxList.push({
          slot: ev.slot,
          origin: { x: ev.pos.x, y: ev.pos.y },
          aimDir: dir,
          age: 0,
          duration: ev.slot === 'R' ? 0.65 : ev.slot === 'Q' ? 0.45 : 0.42,
        });
        break;
      }
      case 'damage': {
        if (ev.amount < 1) break;
        const involvesPlayer = ev.sourceId === playerId || ev.targetId === playerId;
        if (!involvesPlayer && ev.amount < 50) break;
        const color =
          ev.targetId === playerId
            ? '#ffaa5c'
            : ev.damageType === 'magic'
              ? '#93d8ff'
              : ev.damageType === 'true'
                ? '#ffffff'
                : '#ffe7bd';
        pushMergedDamageNumber(ev.targetId, ev.pos, ev.amount, color);
        break;
      }
      case 'kill': {
        if (ev.goldAwarded > 0) {
          floaters.push({
            targetId: null,
            kind: 'gold',
            x: ev.pos.x,
            y: ev.pos.y - 30,
            amount: ev.goldAwarded,
            label: `+${ev.goldAwarded}g`,
            color: ev.isLastHitByPlayer ? '#ffd966' : '#d6c18b',
            age: 0,
            duration: 0.95,
            scale: ev.isLastHitByPlayer ? 1.12 : 0.9,
          });
        }
        break;
      }
      case 'level_up': {
        if (hero) {
          showBanner(`风翎升至 Lv.${ev.newLevel}！`);
          floaters.push({
            targetId: null,
            kind: 'level',
            x: hero.pos.x,
            y: hero.pos.y - 42,
            amount: ev.newLevel,
            label: `升级 Lv.${ev.newLevel}`,
            color: '#fff0a8',
            age: 0,
            duration: 1.2,
            scale: 1.25,
          });
        }
        break;
      }
      default:
        break;
    }
  }
}

function findNearestEnemyPos(hero: UnitState): Vec2 | null {
  let best: UnitState | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const u of latestView.units) {
    if (!u.alive || u.team !== 'enemy') continue;
    const d = Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y);
    if (d < bestDist) {
      bestDist = d;
      best = u;
    }
  }
  return best ? { x: best.pos.x, y: best.pos.y } : null;
}

function castSlot(slot: SkillSlot, source: 'keyboard' | 'hud' = 'keyboard'): void {
  const hero = getHeroUnit(latestView);
  if (!hero) return;
  const worldTarget =
    source === 'hud'
      ? (findNearestEnemyPos(hero) ?? { x: hero.pos.x, y: hero.pos.y - 240 })
      : screenToWorld(mouseScreen);
  simWorld.enqueueCommand({
    type: 'cast_skill',
    heroId: hero.id,
    slot,
    targetPos: worldTarget,
  });
}

const skillBar = mountSkillBar(skillbarMount, {
  onCastSkill: (slot) => castSlot(slot, 'hud'),
  onHoverSkill: (slot) => {
    hoveredSkill = slot;
  },
});

function stepSimulation(): void {
  elapsedTime += SIM_DT;

  // Sync WASD movement to SimWorld
  let mx = 0;
  let my = 0;
  if (keysHeld.has('KeyW') || keysHeld.has('ArrowUp')) my -= 1;
  if (keysHeld.has('KeyS') || keysHeld.has('ArrowDown')) my += 1;
  if (keysHeld.has('KeyA') || keysHeld.has('ArrowLeft')) mx -= 1;
  if (keysHeld.has('KeyD') || keysHeld.has('ArrowRight')) mx += 1;

  if (mx !== lastMoveX || my !== lastMoveY) {
    lastMoveX = mx;
    lastMoveY = my;
    simWorld.enqueueCommand({
      type: 'move',
      heroId: latestView.playerHeroId,
      dir: { x: mx, y: my },
    });
  }

  // Basic attack while mouse held
  if (mouseDown) {
    simWorld.enqueueCommand({
      type: 'basic_attack',
      heroId: latestView.playerHeroId,
      targetPos: screenToWorld(mouseScreen),
    });
  }

  const events = simWorld.step();
  latestView = simWorld.getWorldView();
  ingestEvents(events);

  // Smooth camera tracking Windplume with slight northward lookahead
  const hero = getHeroUnit(latestView);
  if (hero) {
    const targetCamX = hero.pos.x;
    const targetCamY = Math.max(
      VIEW_H * 0.5,
      Math.min(latestView.mapHeight - VIEW_H * 0.5, hero.pos.y - 105),
    );
    camX += (targetCamX - camX) * 0.14;
    camY += (targetCamY - camY) * 0.14;
  }

  for (let i = floaters.length - 1; i >= 0; i -= 1) {
    const f = floaters[i];
    if (!f) continue;
    f.age += SIM_DT;
    if (f.age >= f.duration) floaters.splice(i, 1);
  }
  for (let i = castVfxList.length - 1; i >= 0; i -= 1) {
    const v = castVfxList[i];
    if (!v) continue;
    v.age += SIM_DT;
    if (v.age >= v.duration) castVfxList.splice(i, 1);
  }
}

function drawRegularPoly(
  x: number,
  y: number,
  r: number,
  sides: number,
  rot: number,
): void {
  ctx2d.beginPath();
  for (let i = 0; i < sides; i += 1) {
    const a = rot + (Math.PI * 2 * i) / sides;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx2d.moveTo(px, py);
    else ctx2d.lineTo(px, py);
  }
  ctx2d.closePath();
}

function drawFourPointStar(x: number, y: number, outerR: number, innerR: number, rot: number): void {
  ctx2d.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = rot + (Math.PI * i) / 4;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx2d.moveTo(px, py);
    else ctx2d.lineTo(px, py);
  }
  ctx2d.closePath();
}

function drawSkillShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  aimDir: Vec2,
  alphaScale: number,
): void {
  const angle = Math.atan2(aimDir.y, aimDir.x);
  const def = getHeroDefinition('windplume').skills[slot];

  ctx2d.save();
  switch (slot) {
    case 'Q': {
      // 疾羽齐射：5 箭扇形范围（±24°, 380 码）
      const range = def.range;
      const spread = (24 * Math.PI) / 180;
      ctx2d.fillStyle = `rgba(74, 222, 128, ${(0.11 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.moveTo(hero.pos.x, hero.pos.y);
      ctx2d.arc(hero.pos.x, hero.pos.y, range, angle - spread, angle + spread);
      ctx2d.closePath();
      ctx2d.fill();

      // Dashed outer arc + 5 tapered aiming rays
      ctx2d.strokeStyle = `rgba(74, 222, 128, ${(0.78 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, range, angle - spread, angle + spread);
      ctx2d.stroke();

      ctx2d.setLineDash([]);
      for (const offset of WINDPLUME_Q_SPREAD_ANGLES_RAD) {
        const a = angle + offset;
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.42 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = offset === 0 ? 1.8 : 1.2;
        ctx2d.beginPath();
        ctx2d.moveTo(hero.pos.x + Math.cos(a) * 24, hero.pos.y + Math.sin(a) * 24);
        ctx2d.lineTo(hero.pos.x + Math.cos(a) * range, hero.pos.y + Math.sin(a) * range);
        ctx2d.stroke();
      }
      break;
    }

    case 'W': {
      // 回风踏步（F 键）：240 码位移箭头 + 起点 125 码气旋环 + 射程扩展提示
      const dashX = hero.pos.x + aimDir.x * WINDPLUME_W_DASH_DISTANCE;
      const dashY = hero.pos.y + aimDir.y * WINDPLUME_W_DASH_DISTANCE;
      const r = def.radius ?? 125;

      // Origin cyclone preview ring
      ctx2d.fillStyle = `rgba(74, 222, 128, ${(0.09 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, r, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = `rgba(74, 222, 128, ${(0.72 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([10, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, r, 0, Math.PI * 2);
      ctx2d.stroke();

      // Dash vector + landing chevron
      ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.85 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2.4;
      ctx2d.setLineDash([7, 5]);
      ctx2d.beginPath();
      ctx2d.moveTo(hero.pos.x, hero.pos.y);
      ctx2d.lineTo(dashX, dashY);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.fillStyle = `rgba(74, 222, 128, ${(0.9 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(dashX, dashY, 7, 0, Math.PI * 2);
      ctx2d.fill();
      break;
    }

    case 'E': {
      // 猎风印羽：旋转星仪瞄准光环 + 射程内目标锁定菱形
      ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.78 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([6, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, hero.attackRange, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      drawFourPointStar(hero.pos.x, hero.pos.y, hero.radius + 22, hero.radius + 10, elapsedTime * 1.8);
      ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.75 * alphaScale).toFixed(3)})`;
      ctx2d.stroke();

      for (const u of latestView.units) {
        if (!u.alive || u.team !== 'enemy') continue;
        const d = Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y);
        if (d > hero.attackRange + 80) continue;
        const special = u.flying || u.minionArchetype === 'siege' || u.kind === 'boss';
        ctx2d.strokeStyle = special
          ? `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`
          : `rgba(74, 222, 128, ${(0.65 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = special ? 2.4 : 1.5;
        drawRegularPoly(u.pos.x, u.pos.y, u.radius + 9, 4, elapsedTime * 1.4);
        ctx2d.stroke();
      }
      break;
    }

    case 'R': {
      // 长风贯岳：860×115 全路穿透通道 + 450 码远距 +20% 增伤界线
      const range = def.range;
      const halfW = (def.width ?? 115) * 0.5;
      ctx2d.translate(hero.pos.x, hero.pos.y);
      ctx2d.rotate(angle);

      // Base corridor (0..450)
      ctx2d.fillStyle = `rgba(74, 222, 128, ${(0.1 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(0, -halfW, WINDPLUME_R_LONG_RANGE_THRESHOLD, halfW * 2);
      // Long-range bonus zone (450..860: +20% dmg)
      ctx2d.fillStyle = `rgba(242, 184, 75, ${(0.14 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(
        WINDPLUME_R_LONG_RANGE_THRESHOLD,
        -halfW,
        range - WINDPLUME_R_LONG_RANGE_THRESHOLD,
        halfW * 2,
      );

      // Parallel astrolabe rails
      ctx2d.strokeStyle = `rgba(74, 222, 128, ${(0.85 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.strokeRect(0, -halfW, range, halfW * 2);

      // 450px threshold tick line
      ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([6, 4]);
      ctx2d.beginPath();
      ctx2d.moveTo(WINDPLUME_R_LONG_RANGE_THRESHOLD, -halfW);
      ctx2d.lineTo(WINDPLUME_R_LONG_RANGE_THRESHOLD, halfW);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      // Center ivory lance guide line + chevrons
      ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.65 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.moveTo(20, 0);
      ctx2d.lineTo(range, 0);
      ctx2d.stroke();
      for (let d = 140; d < range - 40; d += 140) {
        ctx2d.beginPath();
        ctx2d.moveTo(d - 14, -14);
        ctx2d.lineTo(d + 4, 0);
        ctx2d.lineTo(d - 14, 14);
        ctx2d.stroke();
      }
      break;
    }
  }
  ctx2d.restore();
}

function drawWorld(): void {
  const view = latestView;
  const hero = getHeroUnit(view);
  const wpSnap = hero ? heroSystem.getWindplumeSnapshot(hero.id) : undefined;

  ctx2d.fillStyle = COLOR_SKY;
  ctx2d.fillRect(0, 0, VIEW_W, VIEW_H);

  ctx2d.save();
  ctx2d.translate(VIEW_W * 0.5 - camX, VIEW_H * 0.5 - camY);

  // 1. Starfield & Astrolabe background rings (Core palette)
  for (const st of stars) {
    ctx2d.fillStyle = st.gold ? 'rgba(245, 207, 130, 0.72)' : 'rgba(198, 216, 255, 0.42)';
    ctx2d.fillRect(st.x - st.size * 0.5, st.y - st.size * 0.5, st.size, st.size);
  }
  ctx2d.strokeStyle = 'rgba(56, 80, 138, 0.22)';
  ctx2d.lineWidth = 1;
  for (const r of [210, 390, 610]) {
    ctx2d.beginPath();
    ctx2d.arc(600, 900, r, 0, Math.PI * 2);
    ctx2d.stroke();
  }

  // 2. Vertical inlaid-brass stone causeway (matching Core's M0 single lane at x=600, halfWidth=155)
  const laneX = 600;
  const halfW = 155;
  ctx2d.fillStyle = COLOR_CAUSEWAY_TRENCH;
  ctx2d.fillRect(laneX - halfW - 11, 60, (halfW + 11) * 2, 1710);
  ctx2d.fillStyle = COLOR_CAUSEWAY;
  ctx2d.fillRect(laneX - halfW, 68, halfW * 2, 1694);
  ctx2d.fillStyle = COLOR_CAUSEWAY_INNER;
  ctx2d.fillRect(laneX - (halfW - 26), 68, (halfW - 26) * 2, 1694);

  // Slab seams, center brass meridian, and brass curbs
  ctx2d.strokeStyle = 'rgba(36, 52, 94, 0.45)';
  ctx2d.lineWidth = 1;
  for (let y = 120; y < 1740; y += 56) {
    ctx2d.beginPath();
    ctx2d.moveTo(laneX - halfW + 6, y);
    ctx2d.lineTo(laneX + halfW - 6, y);
    ctx2d.stroke();
  }
  ctx2d.strokeStyle = 'rgba(128, 98, 45, 0.35)';
  ctx2d.beginPath();
  ctx2d.moveTo(laneX, 80);
  ctx2d.lineTo(laneX, 1740);
  ctx2d.stroke();

  ctx2d.strokeStyle = COLOR_BRASS_DARK;
  ctx2d.lineWidth = 3;
  ctx2d.beginPath();
  ctx2d.moveTo(laneX - halfW, 68);
  ctx2d.lineTo(laneX - halfW, 1762);
  ctx2d.moveTo(laneX + halfW, 68);
  ctx2d.lineTo(laneX + halfW, 1762);
  ctx2d.stroke();

  // Enemy Night-Tide rift at top
  const riftGrad = ctx2d.createRadialGradient(laneX, 104, 10, laneX, 104, 92);
  riftGrad.addColorStop(0, 'rgba(140, 82, 255, 0.6)');
  riftGrad.addColorStop(1, 'rgba(140, 82, 255, 0)');
  ctx2d.fillStyle = riftGrad;
  ctx2d.beginPath();
  ctx2d.arc(laneX, 104, 92, 0, Math.PI * 2);
  ctx2d.fill();

  // 3. Persistent translucent ground zones (danger red ONLY when isDangerToPlayer === true)
  for (const z of view.zones) {
    const ratio = z.remainingTicks / Math.max(1, z.totalTicks);
    const hex = z.isDangerToPlayer
      ? COLOR_DANGER_RED
      : `#${z.color.toString(16).padStart(6, '0')}`;
    ctx2d.save();
    ctx2d.globalAlpha = Math.max(0.08, ratio * 0.18);
    ctx2d.fillStyle = hex;
    ctx2d.beginPath();
    ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
    ctx2d.fill();

    // Translucent astrolabe rings (never obscures units inside!)
    ctx2d.globalAlpha = Math.max(0.28, ratio * 0.82);
    ctx2d.strokeStyle = hex;
    ctx2d.lineWidth = 2.2;
    ctx2d.setLineDash([12, 7]);
    ctx2d.beginPath();
    ctx2d.arc(z.pos.x, z.pos.y, z.radius, elapsedTime * 1.4, elapsedTime * 1.4 + Math.PI * 2);
    ctx2d.stroke();

    ctx2d.globalAlpha = Math.max(0.2, ratio * 0.55);
    ctx2d.strokeStyle = COLOR_WARM_IVORY;
    ctx2d.lineWidth = 1.2;
    ctx2d.setLineDash([]);
    ctx2d.beginPath();
    ctx2d.arc(z.pos.x, z.pos.y, z.radius * 0.68, -elapsedTime * 2, -elapsedTime * 2 + Math.PI * 1.25);
    ctx2d.stroke();
    ctx2d.restore();
  }

  // 4. Skill aiming telegraph (on hover) + active cast shape flash + active E hunter overlay
  if (hero && hero.alive) {
    // Base / W-expanded attack range dashed ring
    const wBoosted = (wpSnap?.wRangeBuffRemainingSeconds ?? 0) > 0;
    ctx2d.save();
    ctx2d.strokeStyle = wBoosted ? 'rgba(74, 222, 128, 0.52)' : 'rgba(74, 222, 128, 0.18)';
    ctx2d.lineWidth = wBoosted ? 2.2 : 1.2;
    ctx2d.setLineDash([7, 7]);
    ctx2d.beginPath();
    ctx2d.arc(hero.pos.x, hero.pos.y, hero.attackRange, 0, Math.PI * 2);
    ctx2d.stroke();
    ctx2d.restore();

    const aimDir = resolveAimDir(hero, screenToWorld(mouseScreen));
    if (hoveredSkill) {
      drawSkillShapePreview(hero, hoveredSkill, aimDir, 1.0);
    }
    if ((wpSnap?.eBuffRemainingSeconds ?? 0) > 0) {
      drawSkillShapePreview(hero, 'E', aimDir, 0.85);
    }
  }

  for (const fx of castVfxList) {
    const fade = 1 - fx.age / fx.duration;
    const ghostHero = hero ? { ...hero, pos: fx.origin } : undefined;
    if (ghostHero) {
      drawSkillShapePreview(ghostHero, fx.slot, fx.aimDir, fade);
      if (fx.slot === 'R') {
        const ultRange = getHeroDefinition('windplume').skills.R.range;
        const ang = Math.atan2(fx.aimDir.y, fx.aimDir.x);
        ctx2d.save();
        ctx2d.translate(fx.origin.x, fx.origin.y);
        ctx2d.rotate(ang);
        ctx2d.strokeStyle = `rgba(74, 222, 128, ${(fade * 0.85).toFixed(3)})`;
        ctx2d.lineWidth = 22 * fade;
        ctx2d.beginPath();
        ctx2d.moveTo(0, 0);
        ctx2d.lineTo(ultRange, 0);
        ctx2d.stroke();
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(fade * 0.95).toFixed(3)})`;
        ctx2d.lineWidth = 6 * fade;
        ctx2d.beginPath();
        ctx2d.moveTo(0, 0);
        ctx2d.lineTo(ultRange, 0);
        ctx2d.stroke();
        ctx2d.restore();
      }
    }
  }

  // 5. Units (aligned with Core's battlefieldRenderer.ts silhouettes)
  for (const u of view.units) {
    if (!u.alive) continue;
    drawUnit(u);
  }

  // 6. Luminous projectiles with warm ivory cores
  for (const p of view.projectiles) {
    drawProjectile(p);
  }

  // 7. Merged floating damage/gold numbers (Core palette + crisp outline)
  ctx2d.textAlign = 'center';
  for (const f of floaters) {
    const p = f.age / f.duration;
    const easeOut = 1 - (1 - p) * (1 - p);
    const alpha = p < 0.62 ? 1 : Math.max(0, 1 - (p - 0.62) / 0.38);
    const fontSize = Math.round(14 * f.scale);
    ctx2d.save();
    ctx2d.globalAlpha = alpha;
    ctx2d.font = `800 ${fontSize}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    const fy = f.y - easeOut * 36;
    ctx2d.lineWidth = 3.5;
    ctx2d.strokeStyle = 'rgba(6, 10, 22, 0.92)';
    ctx2d.strokeText(f.label, f.x, fy);
    ctx2d.fillStyle = f.color;
    ctx2d.fillText(f.label, f.x, fy);
    ctx2d.restore();
  }

  // Aim reticle in world space
  const aimWorld = screenToWorld(mouseScreen);
  ctx2d.strokeStyle = 'rgba(242, 184, 75, 0.78)';
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.arc(aimWorld.x, aimWorld.y, 9, 0, Math.PI * 2);
  ctx2d.stroke();

  ctx2d.restore();
}

function drawUnit(u: UnitState): void {
  const { x, y } = u.pos;
  const r = u.radius;
  ctx2d.save();
  ctx2d.translate(x, y);

  if (u.kind === 'tower' || u.kind === 'beacon') {
    const isBeacon = u.kind === 'beacon';
    ctx2d.fillStyle = '#282119';
    ctx2d.strokeStyle = isBeacon ? COLOR_AMBER_GOLD : COLOR_BRASS_BRIGHT;
    ctx2d.lineWidth = 2.6;
    drawRegularPoly(0, 0, r, 8, Math.PI / 8);
    ctx2d.fill();
    ctx2d.stroke();

    ctx2d.strokeStyle = COLOR_AMBER_GOLD;
    ctx2d.lineWidth = 1.4;
    drawFourPointStar(0, 0, r * 0.56, r * 0.24, elapsedTime * 0.5);
    ctx2d.stroke();

    ctx2d.fillStyle = COLOR_AMBER_GOLD;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r * 0.26, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.fillStyle = COLOR_WARM_IVORY;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r * 0.12, 0, Math.PI * 2);
    ctx2d.fill();
  } else if (u.kind === 'hero') {
    // Exact Core Windplume 'bow' silhouette + dashed ivory player ring + facing chevron
    const accent = `#${u.accentColor.toString(16).padStart(6, '0')}`;
    ctx2d.fillStyle = 'rgba(74, 222, 128, 0.16)';
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r + 11, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.strokeStyle = accent;
    ctx2d.lineWidth = 2;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r + 8, 0, Math.PI * 2);
    ctx2d.stroke();

    // Dashed ivory outer ring
    ctx2d.strokeStyle = 'rgba(255, 243, 209, 0.72)';
    ctx2d.lineWidth = 1.4;
    ctx2d.setLineDash([5, 5]);
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r + 13, elapsedTime * 0.6, elapsedTime * 0.6 + Math.PI * 2);
    ctx2d.stroke();
    ctx2d.setLineDash([]);

    ctx2d.rotate(u.facing);
    // Directional facing chevron
    ctx2d.fillStyle = COLOR_WARM_IVORY;
    ctx2d.beginPath();
    ctx2d.moveTo(r + 22, 0);
    ctx2d.lineTo(r + 14, -6);
    ctx2d.lineTo(r + 14, 6);
    ctx2d.closePath();
    ctx2d.fill();

    // Dark indigo medallion + taut recurve bow arc + gleaming ivory arrow shaft
    ctx2d.fillStyle = '#162040';
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r * 0.78, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.strokeStyle = accent;
    ctx2d.lineWidth = 3.2;
    ctx2d.beginPath();
    ctx2d.arc(-r * 0.2, 0, r * 1.05, -1.1, 1.1);
    ctx2d.stroke();
    ctx2d.strokeStyle = COLOR_WARM_IVORY;
    ctx2d.lineWidth = 2.2;
    ctx2d.beginPath();
    ctx2d.moveTo(-r * 0.85, 0);
    ctx2d.lineTo(r * 1.28, 0);
    ctx2d.stroke();
    ctx2d.fillStyle = COLOR_WARM_IVORY;
    drawFourPointStar(0, 0, r * 0.34, r * 0.14, 0);
    ctx2d.fill();
  } else {
    // Minion silhouettes aligned with Core
    ctx2d.rotate(u.facing);
    const isAlly = u.team === 'ally';
    const isSlowed = u.statuses.some((s) => s.kind === 'slow');
    if (u.minionArchetype === 'ranged') {
      ctx2d.fillStyle = isAlly ? '#f0c975' : '#8e247c';
      ctx2d.strokeStyle = isSlowed ? '#7dd3fc' : isAlly ? COLOR_WARM_IVORY : '#e873ff';
      ctx2d.lineWidth = 1.7;
      ctx2d.beginPath();
      ctx2d.moveTo(r * 1.35, 0);
      ctx2d.lineTo(-r * 0.85, r * 0.9);
      ctx2d.lineTo(-r * 0.25, 0);
      ctx2d.lineTo(-r * 0.85, -r * 0.9);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.stroke();
    } else if (u.minionArchetype === 'bomber') {
      // Aligned with battlefieldRenderer.ts: violet-amber pulsing star, never red outline
      ctx2d.fillStyle = '#6e1f94';
      ctx2d.strokeStyle = '#ffb35c';
      ctx2d.lineWidth = 1.8;
      drawFourPointStar(0, 0, r * 1.25, r * 0.55, elapsedTime * 2);
      ctx2d.fill();
      ctx2d.stroke();
    } else {
      // Melee: ally teal-brass chevron / enemy sharp dark-violet diamond
      ctx2d.fillStyle = isAlly ? '#28b5a2' : '#4b1d82';
      ctx2d.strokeStyle = isSlowed ? '#7dd3fc' : isAlly ? '#f2c86b' : '#a864ff';
      ctx2d.lineWidth = 1.8;
      ctx2d.beginPath();
      ctx2d.moveTo(r * 1.22, 0);
      ctx2d.lineTo(0, r * 0.88);
      ctx2d.lineTo(-r * 1.05, 0);
      ctx2d.lineTo(0, -r * 0.88);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.stroke();
    }
  }
  ctx2d.restore();

  // Overhead HP bar (matching Core colors)
  const barW = u.kind === 'beacon' ? 92 : u.kind === 'tower' ? 68 : u.kind === 'hero' ? 54 : 28;
  const barH = u.kind === 'hero' || u.kind === 'tower' || u.kind === 'beacon' ? 6 : 4;
  const bx = x - barW * 0.5;
  const by = y - r - (u.kind === 'hero' ? 22 : 12);
  ctx2d.fillStyle = 'rgba(9, 13, 31, 0.92)';
  ctx2d.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
  ctx2d.fillStyle =
    u.kind === 'beacon'
      ? COLOR_AMBER_GOLD
      : u.team === 'ally'
        ? '#3de09a'
        : '#b85cff';
  ctx2d.fillRect(bx, by, barW * Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp))), barH);
}

function drawProjectile(p: ProjectileState): void {
  const color = `#${p.color.toString(16).padStart(6, '0')}`;
  const vLen = Math.hypot(p.vel.x, p.vel.y);
  const nx = vLen > 1e-4 ? p.vel.x / vLen : 1;
  const ny = vLen > 1e-4 ? p.vel.y / vLen : 0;
  const trailLen = p.piercing ? 46 : 28;

  ctx2d.save();
  ctx2d.strokeStyle = color;
  ctx2d.lineWidth = Math.max(2.5, p.radius * 0.9);
  ctx2d.globalAlpha = 0.65;
  ctx2d.beginPath();
  ctx2d.moveTo(p.pos.x - nx * trailLen, p.pos.y - ny * trailLen);
  ctx2d.lineTo(p.pos.x, p.pos.y);
  ctx2d.stroke();

  ctx2d.strokeStyle = COLOR_WARM_IVORY;
  ctx2d.lineWidth = Math.max(1.4, p.radius * 0.4);
  ctx2d.globalAlpha = 0.92;
  ctx2d.beginPath();
  ctx2d.moveTo(p.pos.x - nx * (trailLen * 0.55), p.pos.y - ny * (trailLen * 0.55));
  ctx2d.lineTo(p.pos.x, p.pos.y);
  ctx2d.stroke();

  ctx2d.fillStyle = color;
  ctx2d.beginPath();
  ctx2d.arc(p.pos.x, p.pos.y, Math.max(3, p.radius * 0.65), 0, Math.PI * 2);
  ctx2d.fill();
  ctx2d.restore();
}

function syncHud(): void {
  const hero = getHeroUnit(latestView);
  const beacon = latestView.units.find((u) => u.id === latestView.beaconId);
  const wpSnap = hero ? heroSystem.getWindplumeSnapshot(hero.id) : undefined;
  const vm = buildPlayerSkillBarFromWorld(latestView, wpSnap);
  if (vm) {
    skillBar.update(vm);
  }
  waveReadout.textContent = `第 ${latestView.wave} / ${latestView.maxWaves} 波`;
  goldReadout.textContent = `金币 ${latestView.economy.gold} · 击杀 ${latestView.economy.kills}`;
  beaconReadout.textContent = `烽火台 ${Math.round(beacon?.hp ?? 0)} / ${beacon?.maxHp ?? 2500}`;
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  keysHeld.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyQ' || e.code === 'Digit1') castSlot('Q');
  if (e.code === 'KeyF' || e.code === 'Digit2') castSlot('W');
  if (e.code === 'KeyE' || e.code === 'Digit3') castSlot('E');
  if (e.code === 'KeyR' || e.code === 'Digit4') castSlot('R');
});

window.addEventListener('keyup', (e) => {
  keysHeld.delete(e.code);
});

window.addEventListener('blur', () => {
  keysHeld.clear();
  mouseDown = false;
});

canvas.addEventListener('mousemove', (e) => {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  mouseScreen.x = ((e.clientX - rect.left) / rect.width) * VIEW_W;
  mouseScreen.y = ((e.clientY - rect.top) / rect.height) * VIEW_H;
});

canvas.addEventListener('mousedown', (e) => {
  if (e.button === 0) {
    mouseDown = true;
    simWorld.enqueueCommand({
      type: 'basic_attack',
      heroId: latestView.playerHeroId,
      targetPos: screenToWorld(mouseScreen),
    });
  }
});
window.addEventListener('mouseup', () => {
  mouseDown = false;
});

document.getElementById('btn-lv1')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(1);
});
document.getElementById('btn-lv6')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(6);
});
document.getElementById('btn-lv12')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(12);
});

// Deterministic sandbox inspection bridge for browser playtesting
(window as unknown as Record<string, unknown>).__WINDPLUME_SANDBOX__ = {
  castSlot,
  resetBattle,
  setHoveredSkill: (slot: SkillSlot | null) => {
    hoveredSkill = slot;
    skillBar.setTooltipSlot(slot);
  },
  aimAtNearestEnemy: () => {
    const hero = getHeroUnit(latestView);
    if (!hero) return null;
    const enemies = latestView.units.filter((u) => u.alive && u.team === 'enemy');
    enemies.sort(
      (a, b) =>
        Math.hypot(a.pos.x - hero.pos.x, a.pos.y - hero.pos.y) -
        Math.hypot(b.pos.x - hero.pos.x, b.pos.y - hero.pos.y),
    );
    const target = enemies[0];
    if (!target) return null;
    mouseScreen.x = target.pos.x - (camX - VIEW_W * 0.5);
    mouseScreen.y = target.pos.y - (camY - VIEW_H * 0.5);
    return { x: target.pos.x, y: target.pos.y };
  },
  getState: () => {
    const hero = getHeroUnit(latestView);
    return {
      tick: latestView.tick,
      wave: latestView.wave,
      gold: latestView.economy.gold,
      kills: latestView.economy.kills,
      heroLevel: hero?.level ?? 1,
      heroHp: hero?.hp ?? 0,
      heroMana: hero?.mana ?? 0,
      heroPos: hero ? { ...hero.pos } : null,
      cooldowns: hero?.skillCooldownTicks ? { ...hero.skillCooldownTicks } : null,
      windplume: hero ? heroSystem.getWindplumeSnapshot(hero.id) : null,
      enemyCount: latestView.units.filter((u) => u.alive && u.team === 'enemy').length,
      zoneCount: latestView.zones.length,
    };
  },
};

resetBattle(6);

const MAX_STEPS_PER_FRAME = 6;
let lastTime = performance.now();
let accumulator = 0;

function frame(now: number): void {
  const dt = Math.max(0, Math.min(0.1, (now - lastTime) / 1000));
  lastTime = now;
  accumulator += dt;
  let steps = 0;
  while (accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
    stepSimulation();
    accumulator -= SIM_DT;
    steps += 1;
  }
  drawWorld();
  syncHud();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
