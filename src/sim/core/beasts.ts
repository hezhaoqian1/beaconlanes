import {
  SIM_DT,
  SIM_TICK_RATE,
  type DamageRequest,
  type EntityId,
  type StatusEffect,
  type Tick,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../contracts.ts';
import { WOODLAND_LAIRS, type WoodlandLair } from '../lanes/map.ts';
import {
  getActiveTauntSourceId,
  getEffectiveAttackSpeed,
  getEffectiveMoveSpeed,
  hasActiveStatus,
} from './combat.ts';

export type BeastId = 'beast_gloom_stag' | 'beast_moss_ursine' | 'beast_astral_wyrm';

export interface BeastDefinition {
  readonly id: BeastId;
  readonly name: string;
  readonly title: string;
  readonly waveNumber: 6 | 12 | 18;
  readonly maxHp: number;
  readonly attackDamage: number;
  readonly armor: number;
  readonly magicResist: number;
  readonly attackSpeed: number;
  readonly attackRange: number;
  readonly moveSpeed: number;
  readonly radius: number;
  readonly bountyGold: number;
  readonly bountyXp: number;
  readonly accentColor: number;
}

export const BEAST_BUFF_DURATION_TICKS = 60 * SIM_TICK_RATE; // 60s teamwide「星林夜佑」
export const BEAST_BUFF_MAGNITUDE = 0.22; // +22% AS & +22% MS (combat.ts)
export const BEAST_BUFF_DAMAGE_MULT = 1.18; // +18% outgoing damage (world.ts)
export const BEAST_BUFF_HP_REGEN_PER_SEC = 10;
export const BEAST_BUFF_MANA_REGEN_PER_SEC = 6;

const DANGER_RED = 0xff3b5c;
const BEAST_LAIR_PROVOKE_RADIUS = 100; // Strictly inside woodland clearing (lanes are ~198px away)
export const BEAST_LEASH_PROXIMITY_RADIUS = 200; // Passive proximity leash strictly inside the woodland clearing
export const BEAST_LEASH_ATTACKER_RADIUS = 315; // Extended leash <= maxSelf(235) + melee reach(88) so melee Beasts never stall on leash wall
const BEAST_LEASH_CREDIT_WINDOW_TICKS = 4 * SIM_TICK_RATE;
export const BEAST_LEASH_SELF_RADIUS = 245;
const BEAST_LEASH_HOME_EPS = 8;
const BEAST_IDLE_REGEN_FRACTION_PER_SEC = 0.06;
const BEAST_PROJ_SPEED = 520;

export const BEAST_LIST: readonly BeastDefinition[] = Object.freeze([
  Object.freeze({
    id: 'beast_gloom_stag',
    name: '幽林角兽',
    title: '初林夜兽',
    waveNumber: 6,
    maxHp: 2200,
    attackDamage: 72,
    armor: 18,
    magicResist: 16,
    attackSpeed: 0.78,
    attackRange: 88,
    moveSpeed: 122,
    radius: 28,
    bountyGold: 180,
    bountyXp: 220,
    accentColor: 0x62e6c5,
  }),
  Object.freeze({
    id: 'beast_moss_ursine',
    name: '苍苔夜熊',
    title: '古林镇兽',
    waveNumber: 12,
    maxHp: 3800,
    attackDamage: 108,
    armor: 26,
    magicResist: 24,
    attackSpeed: 0.82,
    attackRange: 94,
    moveSpeed: 126,
    radius: 31,
    bountyGold: 280,
    bountyXp: 340,
    accentColor: 0x4fd9a8,
  }),
  Object.freeze({
    id: 'beast_astral_wyrm',
    name: '蚀星古龙',
    title: '深林星主',
    waveNumber: 18,
    maxHp: 5800,
    attackDamage: 148,
    armor: 34,
    magicResist: 34,
    attackSpeed: 0.88,
    attackRange: 145,
    moveSpeed: 130,
    radius: 34,
    bountyGold: 400,
    bountyXp: 480,
    accentColor: 0x7ef5dc,
  }),
]);

export function getBeastForWave(wave: number): BeastDefinition | undefined {
  if (!Number.isInteger(wave)) {
    return undefined;
  }
  for (let i = 0; i < BEAST_LIST.length; i++) {
    if (BEAST_LIST[i].waveNumber === wave) {
      return BEAST_LIST[i];
    }
  }
  return undefined;
}

export function pickBeastLair(
  seed: number,
  wave: number,
  lairs: readonly WoodlandLair[] = WOODLAND_LAIRS,
): WoodlandLair {
  const pool = lairs.length > 0 ? lairs : WOODLAND_LAIRS;
  const tierIdx = wave === 6 ? 0 : wave === 12 ? 1 : 2;
  const idx = ((seed >>> 0) + tierIdx) % pool.length;
  return pool[idx] ?? pool[0];
}

export interface BeastPendingTelegraph {
  readonly kind:
    | 'stag_antler_slam'
    | 'ursine_moss_crush'
    | 'wyrm_astral_breath'
    | 'wyrm_wing_quake';
  readonly triggerTick: Tick;
  readonly pos: Vec2;
  readonly radius: number;
}

export interface BeastRuntimeState {
  readonly beastId: BeastId;
  readonly lairId: 'west_grove' | 'east_grove';
  readonly lairPos: Vec2;
  engaged: boolean;
  /** True after breaking leash or being forced outside lair; blocks re-aggro until back home. */
  returning: boolean;
  lastTargetId: EntityId | null;
  cooldown1Ticks: number;
  cooldown2Ticks: number;
  readonly pendingTelegraphs: BeastPendingTelegraph[];
}

export interface BeastHostContext {
  readonly tick: Tick;
  readonly units: readonly UnitState[];
  getUnit(id: EntityId): UnitState | undefined;
  getAllyHeroesInRadius(pos: Vec2, radius: number): UnitState[];
  hasRecentHeroDamageCredit(beastId: EntityId, heroId: EntityId, windowTicks: number): boolean;
  applyDamage(req: DamageRequest): number;
  applyStatus(targetId: EntityId, effect: Omit<StatusEffect, 'id'>): void;
  displaceUnit(unitId: EntityId, delta: Vec2): void;
  spawnZone(spec: Omit<ZoneEffectState, 'id'>): EntityId;
  cancelWindupZones(sourceId: EntityId): void;
  spawnBeastProjectile(beast: UnitState, target: UnitState, speed: number, color: number): void;
  clampPos(pos: Vec2, radius: number): Vec2;
}

export function createBeastRuntimeState(
  beastId: BeastId,
  lair: WoodlandLair,
): BeastRuntimeState {
  return {
    beastId,
    lairId: lair.id,
    lairPos: { x: lair.pos.x, y: lair.pos.y },
    engaged: false,
    returning: false,
    lastTargetId: null,
    cooldown1Ticks: Math.round(2.5 * SIM_TICK_RATE),
    cooldown2Ticks: Math.round(5.0 * SIM_TICK_RATE),
    pendingTelegraphs: [],
  };
}

function distSq(a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

function resolvePendingTelegraphs(
  beast: UnitState,
  state: BeastRuntimeState,
  host: BeastHostContext,
): void {
  let write = 0;
  for (let i = 0; i < state.pendingTelegraphs.length; i++) {
    const t = state.pendingTelegraphs[i];
    if (host.tick < t.triggerTick) {
      state.pendingTelegraphs[write++] = t;
      continue;
    }

    const victims = host.getAllyHeroesInRadius(t.pos, t.radius);
    switch (t.kind) {
      case 'stag_antler_slam': {
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          host.applyDamage({
            sourceId: beast.id,
            targetId: victim.id,
            amount: 145,
            damageType: 'physical',
            sourceKind: 'skill',
            originPos: beast.pos,
          });
          if (victim.alive) {
            const dx = victim.pos.x - beast.pos.x;
            const dy = victim.pos.y - beast.pos.y;
            const d = Math.hypot(dx, dy);
            const nx = d > 1e-4 ? dx / d : 0;
            const ny = d > 1e-4 ? dy / d : 1;
            host.displaceUnit(victim.id, { x: nx * 75, y: ny * 75 });
          }
        }
        break;
      }

      case 'ursine_moss_crush': {
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          host.applyDamage({
            sourceId: beast.id,
            targetId: victim.id,
            amount: 205,
            damageType: 'physical',
            sourceKind: 'skill',
            originPos: beast.pos,
          });
          if (victim.alive) {
            host.applyStatus(victim.id, {
              kind: 'stun',
              sourceId: beast.id,
              remainingTicks: Math.round(0.7 * SIM_TICK_RATE),
              magnitude: 1,
            });
          }
        }
        break;
      }

      case 'wyrm_astral_breath': {
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          host.applyDamage({
            sourceId: beast.id,
            targetId: victim.id,
            amount: 265,
            damageType: 'magic',
            sourceKind: 'skill',
            originPos: t.pos,
          });
          if (victim.alive) {
            host.applyStatus(victim.id, {
              kind: 'burn',
              sourceId: beast.id,
              remainingTicks: 3 * SIM_TICK_RATE,
              magnitude: 50,
            });
          }
        }
        break;
      }

      case 'wyrm_wing_quake': {
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          host.applyDamage({
            sourceId: beast.id,
            targetId: victim.id,
            amount: 210,
            damageType: 'magic',
            sourceKind: 'skill',
            originPos: beast.pos,
          });
          if (victim.alive) {
            const dx = victim.pos.x - beast.pos.x;
            const dy = victim.pos.y - beast.pos.y;
            const d = Math.hypot(dx, dy);
            const nx = d > 1e-4 ? dx / d : 0;
            const ny = d > 1e-4 ? dy / d : 1;
            host.displaceUnit(victim.id, { x: nx * 95, y: ny * 95 });
          }
        }
        break;
      }
    }
  }
  state.pendingTelegraphs.length = write;
}

function isHeroWithinBeastLeash(
  beast: UnitState,
  state: BeastRuntimeState,
  hero: UnitState,
  host: BeastHostContext,
): boolean {
  const dLairSq = distSq(state.lairPos, hero.pos);
  if (dLairSq <= BEAST_LEASH_PROXIMITY_RADIUS * BEAST_LEASH_PROXIMITY_RADIUS) {
    return true;
  }
  return (
    dLairSq <= BEAST_LEASH_ATTACKER_RADIUS * BEAST_LEASH_ATTACKER_RADIUS &&
    host.hasRecentHeroDamageCredit(beast.id, hero.id, BEAST_LEASH_CREDIT_WINDOW_TICKS)
  );
}

function findBeastTarget(
  beast: UnitState,
  state: BeastRuntimeState,
  host: BeastHostContext,
): UnitState | null {
  const tauntId = getActiveTauntSourceId(beast);
  if (tauntId !== null) {
    const taunter = host.getUnit(tauntId);
    if (
      taunter &&
      taunter.alive &&
      taunter.team === 'ally' &&
      taunter.kind === 'hero' &&
      distSq(state.lairPos, taunter.pos) <=
        BEAST_LEASH_ATTACKER_RADIUS * BEAST_LEASH_ATTACKER_RADIUS
    ) {
      return taunter;
    }
  }

  let best: UnitState | null = null;
  let bestDistSq = Infinity;
  for (let i = 0; i < host.units.length; i++) {
    const u = host.units[i];
    if (!u.alive || u.team !== 'ally' || u.kind !== 'hero') {
      continue;
    }
    if (!isHeroWithinBeastLeash(beast, state, u, host)) {
      continue;
    }
    const dSq = distSq(beast.pos, u.pos);
    if (dSq < bestDistSq || (dSq === bestDistSq && (best === null || u.id < best.id))) {
      bestDistSq = dSq;
      best = u;
    }
  }
  return best;
}

function updateBeastAbilities(
  beast: UnitState,
  state: BeastRuntimeState,
  target: UnitState,
  host: BeastHostContext,
): void {
  if (state.cooldown1Ticks > 0) state.cooldown1Ticks -= 1;
  if (state.cooldown2Ticks > 0) state.cooldown2Ticks -= 1;

  if (hasActiveStatus(beast, 'stun') || hasActiveStatus(beast, 'silence')) {
    return;
  }

  const d = Math.hypot(target.pos.x - beast.pos.x, target.pos.y - beast.pos.y);
  const hpRatio = beast.maxHp > 0 ? beast.hp / beast.maxHp : 1;

  switch (state.beastId) {
    case 'beast_gloom_stag': {
      if (state.cooldown1Ticks <= 0 && d <= 185) {
        state.cooldown1Ticks = 8 * SIM_TICK_RATE;
        const angle = Math.atan2(target.pos.y - beast.pos.y, target.pos.x - beast.pos.x);
        beast.facing = angle;
        const slamPos = host.clampPos(
          { x: beast.pos.x + Math.cos(angle) * 76, y: beast.pos.y + Math.sin(angle) * 76 },
          20,
        );
        const windup = Math.round(0.95 * SIM_TICK_RATE);
        host.spawnZone({
          team: 'neutral',
          sourceId: beast.id,
          pos: slamPos,
          radius: 130,
          remainingTicks: windup,
          totalTicks: windup,
          color: DANGER_RED,
          isDangerToPlayer: true,
          label: '星角裂震',
        });
        state.pendingTelegraphs.push({
          kind: 'stag_antler_slam',
          triggerTick: host.tick + windup,
          pos: slamPos,
          radius: 130,
        });
      }
      break;
    }

    case 'beast_moss_ursine': {
      // Ability 2: 夜皮护甲 (14s CD when < 75% HP, 3.5s 420 shield)
      if (state.cooldown2Ticks <= 0 && hpRatio < 0.75) {
        state.cooldown2Ticks = 14 * SIM_TICK_RATE;
        host.applyStatus(beast.id, {
          kind: 'shield',
          sourceId: beast.id,
          remainingTicks: Math.round(3.5 * SIM_TICK_RATE),
          magnitude: 420,
        });
      }
      // Ability 1: 古苔重拍 (7.5s CD, 1.0s 150px danger-red slam + 0.7s stun)
      if (state.cooldown1Ticks <= 0 && d <= 200) {
        state.cooldown1Ticks = Math.round(7.5 * SIM_TICK_RATE);
        const angle = Math.atan2(target.pos.y - beast.pos.y, target.pos.x - beast.pos.x);
        beast.facing = angle;
        const crushPos = host.clampPos(
          { x: beast.pos.x + Math.cos(angle) * 84, y: beast.pos.y + Math.sin(angle) * 84 },
          20,
        );
        const windup = 1 * SIM_TICK_RATE;
        host.spawnZone({
          team: 'neutral',
          sourceId: beast.id,
          pos: crushPos,
          radius: 150,
          remainingTicks: windup,
          totalTicks: windup,
          color: DANGER_RED,
          isDangerToPlayer: true,
          label: '古苔重拍',
        });
        state.pendingTelegraphs.push({
          kind: 'ursine_moss_crush',
          triggerTick: host.tick + windup,
          pos: crushPos,
          radius: 150,
        });
      }
      break;
    }

    case 'beast_astral_wyrm': {
      // Ability 2: 夜星震翼 (12s CD, 0.95s 195px ring around wyrm)
      if (state.cooldown2Ticks <= 0 && d <= 185) {
        state.cooldown2Ticks = 12 * SIM_TICK_RATE;
        const center = { x: beast.pos.x, y: beast.pos.y };
        const windup = Math.round(0.95 * SIM_TICK_RATE);
        host.spawnZone({
          team: 'neutral',
          sourceId: beast.id,
          pos: center,
          radius: 195,
          remainingTicks: windup,
          totalTicks: windup,
          color: DANGER_RED,
          isDangerToPlayer: true,
          label: '夜星震翼',
        });
        state.pendingTelegraphs.push({
          kind: 'wyrm_wing_quake',
          triggerTick: host.tick + windup,
          pos: center,
          radius: 195,
        });
        return;
      }
      // Ability 1: 星渊吐息 (7s CD, 1.05s 175px targeted blast + 3s burn)
      if (state.cooldown1Ticks <= 0 && d <= 265) {
        state.cooldown1Ticks = 7 * SIM_TICK_RATE;
        const blastPos = host.clampPos({ x: target.pos.x, y: target.pos.y }, 20);
        const windup = Math.round(1.05 * SIM_TICK_RATE);
        host.spawnZone({
          team: 'neutral',
          sourceId: beast.id,
          pos: blastPos,
          radius: 175,
          remainingTicks: windup,
          totalTicks: windup,
          color: DANGER_RED,
          isDangerToPlayer: true,
          label: '星渊吐息',
        });
        state.pendingTelegraphs.push({
          kind: 'wyrm_astral_breath',
          triggerTick: host.tick + windup,
          pos: blastPos,
          radius: 175,
        });
      }
      break;
    }
  }
}

function moveBeastToward(
  beast: UnitState,
  dest: Vec2,
  lairPos: Vec2,
  clampToLeash: boolean,
  host: BeastHostContext,
): void {
  const speed = getEffectiveMoveSpeed(beast);
  if (speed <= 0) {
    beast.vel = { x: 0, y: 0 };
    return;
  }
  const dx = dest.x - beast.pos.x;
  const dy = dest.y - beast.pos.y;
  const d = Math.hypot(dx, dy);
  if (d <= 1e-4) {
    beast.vel = { x: 0, y: 0 };
    return;
  }
  const nx = dx / d;
  const ny = dy / d;
  const step = Math.min(d, speed * SIM_DT);
  let nextX = beast.pos.x + nx * step;
  let nextY = beast.pos.y + ny * step;

  if (clampToLeash) {
    const ldx = nextX - lairPos.x;
    const ldy = nextY - lairPos.y;
    const ld = Math.hypot(ldx, ldy);
    const maxSelf = BEAST_LEASH_SELF_RADIUS - 10;
    if (ld > maxSelf && ld > 1e-4) {
      nextX = lairPos.x + (ldx / ld) * maxSelf;
      nextY = lairPos.y + (ldy / ld) * maxSelf;
    }
  }

  const prevX = beast.pos.x;
  const prevY = beast.pos.y;
  const clamped = host.clampPos({ x: nextX, y: nextY }, beast.radius);
  const movedX = clamped.x - prevX;
  const movedY = clamped.y - prevY;
  beast.facing = Math.atan2(ny, nx);
  beast.pos.x = clamped.x;
  beast.pos.y = clamped.y;
  if (movedX * movedX + movedY * movedY <= 1e-8) {
    beast.vel = { x: 0, y: 0 };
  } else {
    beast.vel = { x: nx * speed, y: ny * speed };
  }
}

export function tickSingleBeast(
  beast: UnitState,
  state: BeastRuntimeState,
  host: BeastHostContext,
): void {
  if (!beast.alive) {
    state.lastTargetId = null;
    return;
  }

  const selfLeashDistSq = distSq(beast.pos, state.lairPos);
  const maxSelfSq = BEAST_LEASH_SELF_RADIUS * BEAST_LEASH_SELF_RADIUS;
  if (selfLeashDistSq > maxSelfSq) {
    if (state.engaged) {
      state.engaged = false;
      state.pendingTelegraphs.length = 0;
      host.cancelWindupZones(beast.id);
    }
    state.returning = true;
    state.lastTargetId = null;
    clearReturningBeastCc(beast);
  }

  // 1. Check proximity provocation if dormant and NOT returning home from a leash break
  if (!state.engaged && !state.returning) {
    const provokeSq = BEAST_LAIR_PROVOKE_RADIUS * BEAST_LAIR_PROVOKE_RADIUS;
    const maxAttackerSq = BEAST_LEASH_ATTACKER_RADIUS * BEAST_LEASH_ATTACKER_RADIUS;
    const tauntId = getActiveTauntSourceId(beast);
    if (tauntId !== null) {
      const taunter = host.getUnit(tauntId);
      if (
        taunter &&
        taunter.alive &&
        taunter.team === 'ally' &&
        taunter.kind === 'hero' &&
        distSq(state.lairPos, taunter.pos) <= maxAttackerSq
      ) {
        state.engaged = true;
      }
    }
    if (!state.engaged) {
      for (let i = 0; i < host.units.length; i++) {
        const u = host.units[i];
        if (!u.alive || u.team !== 'ally' || u.kind !== 'hero') {
          continue;
        }
        if (distSq(state.lairPos, u.pos) <= provokeSq) {
          state.engaged = true;
          break;
        }
      }
    }
  }

  // 2. Dormant / leash return behavior
  if (!state.engaged) {
    state.lastTargetId = null;
    const homeDist = Math.hypot(state.lairPos.x - beast.pos.x, state.lairPos.y - beast.pos.y);
    if (homeDist <= BEAST_LEASH_HOME_EPS) {
      state.returning = false;
    }
    if (homeDist > BEAST_LEASH_HOME_EPS && !hasActiveStatus(beast, 'stun') && !hasActiveStatus(beast, 'root')) {
      moveBeastToward(beast, state.lairPos, state.lairPos, false, host);
      if (state.returning && beast.hp < beast.maxHp) {
        beast.hp = Math.min(
          beast.maxHp,
          beast.hp + beast.maxHp * BEAST_IDLE_REGEN_FRACTION_PER_SEC * SIM_DT,
        );
      }
    } else {
      beast.vel = { x: 0, y: 0 };
      if (beast.hp < beast.maxHp) {
        beast.hp = Math.min(
          beast.maxHp,
          beast.hp + beast.maxHp * BEAST_IDLE_REGEN_FRACTION_PER_SEC * SIM_DT,
        );
      }
    }
    return;
  }

  // 3. Engaged leash validation
  const target = findBeastTarget(beast, state, host);
  if (!target || selfLeashDistSq > maxSelfSq) {
    state.engaged = false;
    state.lastTargetId = null;
    const homeDist = Math.hypot(state.lairPos.x - beast.pos.x, state.lairPos.y - beast.pos.y);
    state.returning = homeDist > BEAST_LEASH_HOME_EPS;
    if (state.returning) {
      clearReturningBeastCc(beast);
    }
    state.pendingTelegraphs.length = 0;
    host.cancelWindupZones(beast.id);
    if (homeDist > BEAST_LEASH_HOME_EPS && !hasActiveStatus(beast, 'stun') && !hasActiveStatus(beast, 'root')) {
      moveBeastToward(beast, state.lairPos, state.lairPos, false, host);
    } else {
      beast.vel = { x: 0, y: 0 };
    }
    if (beast.hp < beast.maxHp) {
      beast.hp = Math.min(
        beast.maxHp,
        beast.hp + beast.maxHp * BEAST_IDLE_REGEN_FRACTION_PER_SEC * SIM_DT,
      );
    }
    return;
  }
  state.lastTargetId = target.id;

  // 4. Resolve due telegraphs & evaluate signature abilities
  resolvePendingTelegraphs(beast, state, host);
  if (!beast.alive) {
    state.lastTargetId = null;
    return;
  }
  updateBeastAbilities(beast, state, target, host);

  // 5. Move & attack engaged hero
  if (hasActiveStatus(beast, 'stun')) {
    beast.vel = { x: 0, y: 0 };
    return;
  }

  const reach = Math.max(beast.attackRange, beast.radius + target.radius + 12);
  const d = Math.hypot(target.pos.x - beast.pos.x, target.pos.y - beast.pos.y);
  if (d <= reach) {
    beast.vel = { x: 0, y: 0 };
    beast.facing = Math.atan2(target.pos.y - beast.pos.y, target.pos.x - beast.pos.x);
    if (beast.attackCooldownTicks <= 0) {
      const effAs = getEffectiveAttackSpeed(beast);
      if (effAs > 0) {
        if (beast.attackRange > 110) {
          host.spawnBeastProjectile(beast, target, BEAST_PROJ_SPEED, beast.accentColor);
        } else {
          host.applyDamage({
            sourceId: beast.id,
            targetId: target.id,
            amount: beast.attackDamage,
            damageType: 'physical',
            sourceKind: 'basic_attack',
            originPos: beast.pos,
          });
        }
        beast.attackCooldownTicks = Math.max(1, Math.round(SIM_TICK_RATE / effAs));
      }
    }
  } else if (!hasActiveStatus(beast, 'root')) {
    moveBeastToward(beast, target.pos, state.lairPos, true, host);
  } else {
    beast.vel = { x: 0, y: 0 };
  }
}

function clearReturningBeastCc(beast: UnitState): void {
  let writeIdx = 0;
  for (let i = 0; i < beast.statuses.length; i++) {
    const st = beast.statuses[i];
    if (
      st.kind === 'stun' ||
      st.kind === 'root' ||
      st.kind === 'slow' ||
      st.kind === 'taunt' ||
      st.kind === 'silence'
    ) {
      continue;
    }
    beast.statuses[writeIdx++] = st;
  }
  beast.statuses.length = writeIdx;
}
