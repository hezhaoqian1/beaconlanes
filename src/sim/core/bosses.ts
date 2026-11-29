import {
  SIM_DT,
  SIM_TICK_RATE,
  type DamageRequest,
  type EliteAffix,
  type EntityId,
  type LaneId,
  type MinionArchetype,
  type SeededRng,
  type StatusEffect,
  type Tick,
  type UnitState,
  type Vec2,
  type ZoneEffectState,
} from '../contracts.ts';
import { getActiveTauntSourceId, getEffectiveAttackSpeed, getEffectiveMoveSpeed, hasActiveStatus } from './combat.ts';

export interface BossPendingTelegraph {
  readonly kind: 'ironmaw_slam' | 'cinderhusk_nova' | 'cinderhusk_ember' | 'eclipse_moonfall';
  readonly triggerTick: Tick;
  readonly pos: Vec2;
  readonly radius: number;
  readonly lane: LaneId;
}

export interface BossRuntimeState {
  readonly bossId: string;
  cooldown1Ticks: number;
  cooldown2Ticks: number;
  cooldown3Ticks: number;
  carapaceActive: boolean;
  carapaceEndTick: Tick;
  frenzyEndTick: Tick;
  nextScorchTick: Tick;
  aegisTriggered70: boolean;
  aegisTriggered35: boolean;
  aegisActive: boolean;
  aegisEndTick: Tick;
  vulnerableUntilTick: Tick;
  readonly pendingTelegraphs: BossPendingTelegraph[];
}

export interface BossHostContext {
  readonly tick: Tick;
  readonly rng: SeededRng;
  readonly units: readonly UnitState[];
  readonly laneWaypoints: Readonly<Record<LaneId, readonly Vec2[]>>;
  getUnit(id: EntityId): UnitState | undefined;
  getHostileUnitsInRadius(pos: Vec2, radius: number, team: 'enemy'): UnitState[];
  applyDamage(req: DamageRequest): number;
  applyStatus(targetId: EntityId, effect: Omit<StatusEffect, 'id'>): void;
  displaceUnit(unitId: EntityId, delta: Vec2): void;
  spawnZone(spec: Omit<ZoneEffectState, 'id'>): EntityId;
  spawnBossProjectile(boss: UnitState, target: UnitState, speed: number, color: number): void;
  spawnLaneMinion(lane: LaneId, archetype: MinionArchetype, pos: Vec2, affix?: EliteAffix): void;
  clampPos(pos: Vec2, radius: number): Vec2;
}

const DANGER_RED = 0xff3b5c;
const ALL_ELITE_AFFIXES: readonly EliteAffix[] = ['frenzy', 'fortified', 'swift', 'splitter'];
const BOSS_ENGAGE_MIN_Y = 290;
const BOSS_AGGRO_RANGE = 320;
const BOSS_WAYPOINT_EPS = 26;
const BOSS_PROJ_SPEED = 540;

export function createBossRuntimeState(bossId: string): BossRuntimeState {
  return {
    bossId,
    // Staggered initial cooldowns so the boss steps out of the rift before unleashing abilities
    cooldown1Ticks: Math.round(3.5 * SIM_TICK_RATE),
    cooldown2Ticks: Math.round(7.0 * SIM_TICK_RATE),
    cooldown3Ticks: Math.round(5.0 * SIM_TICK_RATE),
    carapaceActive: false,
    carapaceEndTick: 0,
    frenzyEndTick: 0,
    nextScorchTick: 0,
    aegisTriggered70: false,
    aegisTriggered35: false,
    aegisActive: false,
    aegisEndTick: 0,
    vulnerableUntilTick: 0,
    pendingTelegraphs: [],
  };
}

function distSq(a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

function acquireBossTarget(boss: UnitState, host: BossHostContext): UnitState | null {
  const tauntSourceId = getActiveTauntSourceId(boss);
  if (tauntSourceId !== null) {
    const taunter = host.getUnit(tauntSourceId);
    if (taunter && taunter.alive && taunter.team !== boss.team) {
      return taunter;
    }
  }

  let bestStructure: UnitState | null = null;
  let bestStructureDist = Infinity;
  let bestUnit: UnitState | null = null;
  let bestUnitDist = Infinity;
  const reachPad = Math.max(BOSS_AGGRO_RANGE, boss.attackRange + 90);

  for (let i = 0; i < host.units.length; i++) {
    const u = host.units[i];
    if (!u.alive || u.team === boss.team || u.team === 'neutral') {
      continue;
    }
    const d = Math.hypot(u.pos.x - boss.pos.x, u.pos.y - boss.pos.y);
    const maxDist = Math.max(reachPad, getBossEffectiveReach(boss, u) + 20);
    if (d > maxDist) {
      continue;
    }
    if (u.kind === 'tower' || u.kind === 'beacon') {
      if (d < bestStructureDist || (d === bestStructureDist && u.id < (bestStructure?.id ?? Infinity))) {
        bestStructure = u;
        bestStructureDist = d;
      }
    } else if (d < bestUnitDist || (d === bestUnitDist && u.id < (bestUnit?.id ?? Infinity))) {
      bestUnit = u;
      bestUnitDist = d;
    }
  }

  // Ironmaw (W5 siege boss) prioritizes towers within reach; other bosses prioritize nearest unit/hero then tower
  if (
    boss.bossId === 'boss_ironmaw' &&
    bestStructure &&
    bestStructureDist <= getBossEffectiveReach(boss, bestStructure) + 95
  ) {
    return bestStructure;
  }
  if (bestUnit && bestUnitDist <= getBossEffectiveReach(boss, bestUnit) + 70) {
    return bestUnit;
  }
  return bestStructure ?? bestUnit;
}

function getBossEffectiveReach(boss: UnitState, target: UnitState): number {
  return Math.max(boss.attackRange, boss.radius + target.radius + 12);
}

function advanceBossWaypointIndex(boss: UnitState, wps: readonly Vec2[]): number {
  let idx = Math.max(0, Math.min(wps.length - 1, boss.waypointIndex ?? 1));
  while (idx < wps.length - 1) {
    const curWp = wps[idx];
    if (distSq(boss.pos, curWp) <= BOSS_WAYPOINT_EPS * BOSS_WAYPOINT_EPS) {
      idx += 1;
      continue;
    }
    const refPrev = idx > 0 ? wps[idx - 1] : curWp;
    const refNext = idx > 0 ? curWp : wps[idx + 1];
    const segDx = refNext.x - refPrev.x;
    const segDy = refNext.y - refPrev.y;
    const passedPlane = (boss.pos.x - curWp.x) * segDx + (boss.pos.y - curWp.y) * segDy >= 0;
    if (passedPlane) {
      idx += 1;
    } else {
      break;
    }
  }
  boss.waypointIndex = idx;
  return idx;
}

function advanceBossMovement(
  boss: UnitState,
  target: UnitState | null,
  host: BossHostContext,
): void {
  const lane: LaneId = boss.lane ?? 'mid';
  const wps = host.laneWaypoints[lane];
  const wpIdx = wps && wps.length > 0 ? advanceBossWaypointIndex(boss, wps) : 0;

  const canMove = !hasActiveStatus(boss, 'stun') && !hasActiveStatus(boss, 'root');
  if (!canMove) {
    boss.vel.x = 0;
    boss.vel.y = 0;
    return;
  }

  const moveSpeed = getEffectiveMoveSpeed(boss);
  if (moveSpeed <= 0) {
    boss.vel.x = 0;
    boss.vel.y = 0;
    return;
  }

  let dest: Vec2 | null = null;
  if (target) {
    const d = Math.hypot(target.pos.x - boss.pos.x, target.pos.y - boss.pos.y);
    const reach = getBossEffectiveReach(boss, target);
    if (d <= reach) {
      boss.vel.x = 0;
      boss.vel.y = 0;
      boss.facing = Math.atan2(target.pos.y - boss.pos.y, target.pos.x - boss.pos.x);
      return;
    }
    dest = target.pos;
  } else if (wps && wps.length > 0) {
    dest = wps[wpIdx];
  }

  if (!dest) {
    boss.vel.x = 0;
    boss.vel.y = 0;
    return;
  }

  const dx = dest.x - boss.pos.x;
  const dy = dest.y - boss.pos.y;
  const d = Math.hypot(dx, dy);
  if (d <= 1e-6) {
    boss.vel.x = 0;
    boss.vel.y = 0;
    return;
  }

  const step = Math.min(d, moveSpeed * SIM_DT);
  const nx = dx / d;
  const ny = dy / d;
  const nextPos = host.clampPos({ x: boss.pos.x + nx * step, y: boss.pos.y + ny * step }, boss.radius);
  boss.pos.x = nextPos.x;
  boss.pos.y = nextPos.y;
  boss.vel.x = nx * moveSpeed;
  boss.vel.y = ny * moveSpeed;
  boss.facing = Math.atan2(ny, nx);
}

function resolvePendingTelegraphs(
  boss: UnitState,
  state: BossRuntimeState,
  host: BossHostContext,
): void {
  if (state.pendingTelegraphs.length === 0) {
    return;
  }
  let writeIdx = 0;
  for (let i = 0; i < state.pendingTelegraphs.length; i++) {
    const tele = state.pendingTelegraphs[i];
    if (host.tick < tele.triggerTick) {
      state.pendingTelegraphs[writeIdx++] = tele;
      continue;
    }
    if (!boss.alive) {
      continue;
    }

    switch (tele.kind) {
      case 'ironmaw_slam': {
        const victims = host.getHostileUnitsInRadius(tele.pos, tele.radius, 'enemy');
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          const dmg = victim.kind === 'tower' || victim.kind === 'beacon' ? 270 : 180;
          host.applyDamage({
            sourceId: boss.id,
            targetId: victim.id,
            amount: dmg,
            damageType: 'physical',
            sourceKind: 'skill',
            originPos: boss.pos,
          });
          if (victim.alive && victim.kind === 'hero') {
            const dx = victim.pos.x - boss.pos.x;
            const dy = victim.pos.y - boss.pos.y;
            const d = Math.hypot(dx, dy);
            const nx = d > 1e-4 ? dx / d : 0;
            const ny = d > 1e-4 ? dy / d : 1;
            host.displaceUnit(victim.id, { x: nx * 105, y: ny * 105 });
          }
        }
        break;
      }

      case 'cinderhusk_nova': {
        const victims = host.getHostileUnitsInRadius(tele.pos, tele.radius, 'enemy');
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          host.applyDamage({
            sourceId: boss.id,
            targetId: victim.id,
            amount: 260,
            damageType: 'magic',
            sourceKind: 'skill',
            originPos: tele.pos,
          });
          if (victim.alive && victim.kind !== 'tower' && victim.kind !== 'beacon') {
            host.applyStatus(victim.id, {
              kind: 'burn',
              sourceId: boss.id,
              remainingTicks: 4 * SIM_TICK_RATE,
              magnitude: 45,
            });
          }
        }
        break;
      }

      case 'cinderhusk_ember': {
        host.spawnLaneMinion(tele.lane, 'bomber', tele.pos);
        break;
      }

      case 'eclipse_moonfall': {
        const victims = host.getHostileUnitsInRadius(tele.pos, tele.radius, 'enemy');
        for (let v = 0; v < victims.length; v++) {
          const victim = victims[v];
          host.applyDamage({
            sourceId: boss.id,
            targetId: victim.id,
            amount: 340,
            damageType: 'magic',
            sourceKind: 'skill',
            originPos: tele.pos,
          });
          if (victim.alive && victim.kind !== 'tower' && victim.kind !== 'beacon') {
            host.applyStatus(victim.id, {
              kind: 'stun',
              sourceId: boss.id,
              remainingTicks: SIM_TICK_RATE,
              magnitude: 1,
            });
          }
        }
        break;
      }
    }
  }
  state.pendingTelegraphs.length = writeIdx;
}

function updateBossPassivePhaseStates(
  boss: UnitState,
  state: BossRuntimeState,
  host: BossHostContext,
): void {
  // 1. Ironmaw Carapace shield expiration check: if shield survives full 4s, burst shockwave!
  if (state.carapaceActive) {
    if (boss.shield <= 0.5) {
      // Players shattered the carapace cleanly — reward with zero recoil!
      state.carapaceActive = false;
    } else if (host.tick >= state.carapaceEndTick) {
      state.carapaceActive = false;
      host.spawnZone({
        team: 'enemy',
        sourceId: boss.id,
        pos: { x: boss.pos.x, y: boss.pos.y },
        radius: 180,
        remainingTicks: 18,
        totalTicks: 18,
        color: DANGER_RED,
        isDangerToPlayer: true,
        label: '甲壳反震',
      });
      const victims = host.getHostileUnitsInRadius(boss.pos, 180, 'enemy');
      for (let i = 0; i < victims.length; i++) {
        const victim = victims[i];
        host.applyDamage({
          sourceId: boss.id,
          targetId: victim.id,
          amount: 110,
          damageType: 'physical',
          sourceKind: 'skill',
          originPos: boss.pos,
        });
        if (victim.alive && victim.kind === 'hero') {
          const dx = victim.pos.x - boss.pos.x;
          const dy = victim.pos.y - boss.pos.y;
          const d = Math.hypot(dx, dy);
          const nx = d > 1e-4 ? dx / d : 0;
          const ny = d > 1e-4 ? dy / d : 1;
          host.displaceUnit(victim.id, { x: nx * 95, y: ny * 95 });
        }
      }
    }
  }

  // 2. Cinderhusk Pyre Frenzy scorch trail while enraged
  if (boss.bossId === 'boss_cinderhusk' && host.tick < state.frenzyEndTick && host.tick >= state.nextScorchTick) {
    state.nextScorchTick = host.tick + Math.round(1.2 * SIM_TICK_RATE);
    host.spawnZone({
      team: 'enemy',
      sourceId: boss.id,
      pos: { x: boss.pos.x, y: boss.pos.y },
      radius: 95,
      remainingTicks: 3 * SIM_TICK_RATE,
      totalTicks: 3 * SIM_TICK_RATE,
      dps: 45,
      damageType: 'magic',
      color: DANGER_RED,
      isDangerToPlayer: true,
      label: '焚骸焦土',
    });
  }

  // 3. Eclipse Sovereign Umbral Aegis (70% & 35% HP phases) + Shatter vulnerability (+25% dmg taken for 2s)
  if (boss.bossId === 'boss_eclipse_sovereign') {
    if (state.aegisActive) {
      if (boss.shield <= 0.5) {
        // Crown Shattered! Sovereign takes exact +25% bonus damage for 2s (no duplicate armor/mr shred)
        state.aegisActive = false;
        state.vulnerableUntilTick = host.tick + 2 * SIM_TICK_RATE;
        host.spawnZone({
          team: 'enemy',
          sourceId: boss.id,
          pos: { x: boss.pos.x, y: boss.pos.y },
          radius: 78,
          remainingTicks: 24,
          totalTicks: 24,
          color: 0xffd966,
          isDangerToPlayer: false,
          label: '冠冕碎裂',
        });
      } else if (host.tick >= state.aegisEndTick) {
        state.aegisActive = false;
      }
    }

    const hpRatio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 0;
    if (!state.aegisActive && boss.pos.y >= BOSS_ENGAGE_MIN_Y) {
      if (!state.aegisTriggered70 && hpRatio <= 0.7) {
        state.aegisTriggered70 = true;
        activateEclipseAegis(boss, state, host);
      } else if (!state.aegisTriggered35 && hpRatio <= 0.35) {
        state.aegisTriggered35 = true;
        activateEclipseAegis(boss, state, host);
      }
    }
  }
}

function activateEclipseAegis(
  boss: UnitState,
  state: BossRuntimeState,
  host: BossHostContext,
): void {
  const durTicks = 5 * SIM_TICK_RATE;
  state.aegisActive = true;
  // Step 1 tickUnitStatuses runs before Step 5 updateBosses: check expiration 1 tick before shield expires naturally.
  state.aegisEndTick = host.tick + durTicks - 1;
  host.applyStatus(boss.id, {
    kind: 'shield',
    sourceId: boss.id,
    remainingTicks: durTicks,
    magnitude: 1600,
  });
}

function updateBossAbilities(
  boss: UnitState,
  state: BossRuntimeState,
  target: UnitState | null,
  host: BossHostContext,
): void {
  if (state.cooldown1Ticks > 0) state.cooldown1Ticks -= 1;
  if (state.cooldown2Ticks > 0) state.cooldown2Ticks -= 1;
  if (state.cooldown3Ticks > 0) state.cooldown3Ticks -= 1;

  // Wait until Boss exits spawn rift and is not stunned/silenced
  if (
    boss.pos.y < BOSS_ENGAGE_MIN_Y ||
    hasActiveStatus(boss, 'stun') ||
    hasActiveStatus(boss, 'silence')
  ) {
    return;
  }

  const lane: LaneId = boss.lane ?? 'mid';
  const hpRatio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 1;

  switch (boss.bossId) {
    case 'boss_ironmaw': {
      // Ability 1: 破垣重捶 (10s CD, 1.1s danger-red slam telegraph ahead)
      if (state.cooldown1Ticks <= 0 && target) {
        const d = Math.hypot(target.pos.x - boss.pos.x, target.pos.y - boss.pos.y);
        if (d <= 240) {
          state.cooldown1Ticks = 10 * SIM_TICK_RATE;
          const angle = Math.atan2(target.pos.y - boss.pos.y, target.pos.x - boss.pos.x);
          boss.facing = angle;
          const slamPos = host.clampPos(
            { x: boss.pos.x + Math.cos(angle) * 105, y: boss.pos.y + Math.sin(angle) * 105 },
            20,
          );
          const windup = Math.round(1.1 * SIM_TICK_RATE); // 66 ticks
          host.spawnZone({
            team: 'enemy',
            sourceId: boss.id,
            pos: slamPos,
            radius: 145,
            remainingTicks: windup,
            totalTicks: windup,
            color: DANGER_RED,
            isDangerToPlayer: true,
            label: '破垣重捶',
          });
          state.pendingTelegraphs.push({
            kind: 'ironmaw_slam',
            triggerTick: host.tick + windup,
            pos: slamPos,
            radius: 145,
            lane,
          });
          return;
        }
      }
      // Ability 2: 玄铁甲壳 (16s CD, 4s 520 shield + 25% DR)
      if (state.cooldown2Ticks <= 0 && hpRatio < 0.92) {
        state.cooldown2Ticks = 16 * SIM_TICK_RATE;
        const dur = 4 * SIM_TICK_RATE;
        state.carapaceActive = true;
        // Step 1 tickUnitStatuses runs before Step 5 updateBosses: check expiration 1 tick before shield expires naturally.
        state.carapaceEndTick = host.tick + dur - 1;
        host.applyStatus(boss.id, {
          kind: 'shield',
          sourceId: boss.id,
          remainingTicks: dur,
          magnitude: 520,
        });
        host.applyStatus(boss.id, {
          kind: 'damage_reduction',
          sourceId: boss.id,
          remainingTicks: dur,
          magnitude: 0.25,
        });
      }
      break;
    }

    case 'boss_duskweaver': {
      // Ability 3: 影幕折跃 (18s CD, <60% HP teleport back + 160 magic blast; blocked while rooted)
      if (state.cooldown3Ticks <= 0 && hpRatio < 0.6 && target && !hasActiveStatus(boss, 'root')) {
        const d = Math.hypot(target.pos.x - boss.pos.x, target.pos.y - boss.pos.y);
        if (d <= 220) {
          state.cooldown3Ticks = 18 * SIM_TICK_RATE;
          const origin = { x: boss.pos.x, y: boss.pos.y };
          host.spawnZone({
            team: 'enemy',
            sourceId: boss.id,
            pos: origin,
            radius: 150,
            remainingTicks: 18,
            totalTicks: 18,
            color: DANGER_RED,
            isDangerToPlayer: true,
            label: '影幕折跃',
          });
          const victims = host.getHostileUnitsInRadius(origin, 150, 'enemy');
          for (let i = 0; i < victims.length; i++) {
            host.applyDamage({
              sourceId: boss.id,
              targetId: victims[i].id,
              amount: 160,
              damageType: 'magic',
              sourceKind: 'skill',
              originPos: origin,
            });
          }
          const retreatY = Math.max(BOSS_ENGAGE_MIN_Y, boss.pos.y - 220);
          const nextPos = host.clampPos({ x: boss.pos.x, y: retreatY }, boss.radius);
          boss.pos.x = nextPos.x;
          boss.pos.y = nextPos.y;
          return;
        }
      }
      // Ability 2: 暮影织网 (11s CD, 190px 4s 65 DPS + 35% slow)
      if (state.cooldown2Ticks <= 0 && target) {
        const d = Math.hypot(target.pos.x - boss.pos.x, target.pos.y - boss.pos.y);
        if (d <= 360) {
          state.cooldown2Ticks = 11 * SIM_TICK_RATE;
          const webPos = host.clampPos({ x: target.pos.x, y: target.pos.y }, 16);
          host.spawnZone({
            team: 'enemy',
            sourceId: boss.id,
            pos: webPos,
            radius: 190,
            remainingTicks: 4 * SIM_TICK_RATE,
            totalTicks: 4 * SIM_TICK_RATE,
            dps: 65,
            slowMagnitude: 0.35,
            damageType: 'magic',
            color: DANGER_RED,
            isDangerToPlayer: true,
            label: '暮影织网',
          });
          return;
        }
      }
      // Ability 1: 次级裂隙 (14s CD, summons 2 melee + 1 flying bat)
      if (state.cooldown1Ticks <= 0) {
        state.cooldown1Ticks = 14 * SIM_TICK_RATE;
        const riftPos = host.clampPos({ x: boss.pos.x, y: boss.pos.y + 24 }, 20);
        host.spawnZone({
          team: 'enemy',
          sourceId: boss.id,
          pos: riftPos,
          radius: 76,
          remainingTicks: 24,
          totalTicks: 24,
          color: DANGER_RED,
          isDangerToPlayer: true,
          label: '次级裂隙',
        });
        host.spawnLaneMinion(lane, 'melee', host.clampPos({ x: riftPos.x - 28, y: riftPos.y + 12 }, 14));
        host.spawnLaneMinion(lane, 'melee', host.clampPos({ x: riftPos.x + 28, y: riftPos.y + 12 }, 14));
        host.spawnLaneMinion(lane, 'flying', host.clampPos({ x: riftPos.x, y: riftPos.y - 16 }, 14));
      }
      break;
    }

    case 'boss_cinderhusk': {
      // Ability 3: 焚骸狂潮 (20s CD, <50% HP 6s +30% AS +20% MS + scorch trail)
      if (state.cooldown3Ticks <= 0 && hpRatio < 0.5) {
        state.cooldown3Ticks = 20 * SIM_TICK_RATE;
        const dur = 6 * SIM_TICK_RATE;
        state.frenzyEndTick = host.tick + dur;
        state.nextScorchTick = host.tick;
        host.applyStatus(boss.id, {
          kind: 'attack_speed_buff',
          sourceId: boss.id,
          remainingTicks: dur,
          magnitude: 0.3,
        });
        host.applyStatus(boss.id, {
          kind: 'haste',
          sourceId: boss.id,
          remainingTicks: dur,
          magnitude: 0.2,
        });
        return;
      }
      // Ability 1: 黯烬爆发 (12s CD, 1.0s danger-red 240px nova -> 260 magic + 4s burn)
      if (state.cooldown1Ticks <= 0 && target) {
        const d = Math.hypot(target.pos.x - boss.pos.x, target.pos.y - boss.pos.y);
        if (d <= 250) {
          state.cooldown1Ticks = 12 * SIM_TICK_RATE;
          const windup = SIM_TICK_RATE;
          const center = { x: boss.pos.x, y: boss.pos.y };
          host.spawnZone({
            team: 'enemy',
            sourceId: boss.id,
            pos: center,
            radius: 240,
            remainingTicks: windup,
            totalTicks: windup,
            color: DANGER_RED,
            isDangerToPlayer: true,
            label: '黯烬爆发',
          });
          state.pendingTelegraphs.push({
            kind: 'cinderhusk_nova',
            triggerTick: host.tick + windup,
            pos: center,
            radius: 240,
            lane,
          });
          return;
        }
      }
      // Ability 2: 余烬裂体 (15s CD, hurl 2 ember cores -> 1.2s landing telegraphs -> hatch 2 bombers)
      if (state.cooldown2Ticks <= 0) {
        state.cooldown2Ticks = 15 * SIM_TICK_RATE;
        const windup = Math.round(1.2 * SIM_TICK_RATE);
        const offsets = [-85, 85];
        for (let k = 0; k < offsets.length; k++) {
          const dropPos = host.clampPos({ x: boss.pos.x + offsets[k], y: boss.pos.y + 95 }, 20);
          host.spawnZone({
            team: 'enemy',
            sourceId: boss.id,
            pos: dropPos,
            radius: 68,
            remainingTicks: windup,
            totalTicks: windup,
            color: DANGER_RED,
            isDangerToPlayer: true,
            label: '余烬裂体',
          });
          state.pendingTelegraphs.push({
            kind: 'cinderhusk_ember',
            triggerTick: host.tick + windup,
            pos: dropPos,
            radius: 68,
            lane,
          });
        }
      }
      break;
    }

    case 'boss_eclipse_sovereign': {
      // Ability 1: 蚀月天陨 (11s CD, 3 x 150px danger-red beams with 1.2s windup -> 340 magic + 1s stun)
      if (state.cooldown1Ticks <= 0) {
        const candidates: UnitState[] = [];
        for (let i = 0; i < host.units.length; i++) {
          const u = host.units[i];
          if (!u.alive || u.team !== 'ally') continue;
          if (u.kind === 'hero' || u.kind === 'tower') {
            const d = Math.hypot(u.pos.x - boss.pos.x, u.pos.y - boss.pos.y);
            if (d <= 540) {
              candidates.push(u);
            }
          }
        }
        if (candidates.length > 0) {
          // Prioritize ally heroes first, then nearest towers (deterministic id tie-break)
          candidates.sort((a, b) => {
            const pa = a.kind === 'hero' ? 0 : 1;
            const pb = b.kind === 'hero' ? 0 : 1;
            if (pa !== pb) return pa - pb;
            const da = distSq(boss.pos, a.pos);
            const db = distSq(boss.pos, b.pos);
            if (da !== db) return da - db;
            return a.id - b.id;
          });
          state.cooldown1Ticks = 11 * SIM_TICK_RATE;
          const windup = Math.round(1.2 * SIM_TICK_RATE);
          const count = Math.min(3, candidates.length);
          for (let c = 0; c < count; c++) {
            const p = host.clampPos({ x: candidates[c].pos.x, y: candidates[c].pos.y }, 20);
            host.spawnZone({
              team: 'enemy',
              sourceId: boss.id,
              pos: p,
              radius: 150,
              remainingTicks: windup,
              totalTicks: windup,
              color: DANGER_RED,
              isDangerToPlayer: true,
              label: '蚀月天陨',
            });
            state.pendingTelegraphs.push({
              kind: 'eclipse_moonfall',
              triggerTick: host.tick + windup,
              pos: p,
              radius: 150,
              lane,
            });
          }
          return;
        }
      }
      // Ability 2: 永夜敕令 (16s CD, teamwide 5s +25% MS & +20% AS + summon 1 affixed elite)
      if (state.cooldown2Ticks <= 0) {
        state.cooldown2Ticks = 16 * SIM_TICK_RATE;
        const dur = 5 * SIM_TICK_RATE;
        for (let i = 0; i < host.units.length; i++) {
          const ally = host.units[i];
          if (!ally.alive || ally.team !== 'enemy') continue;
          host.applyStatus(ally.id, {
            kind: 'haste',
            sourceId: boss.id,
            remainingTicks: dur,
            magnitude: 0.25,
          });
          host.applyStatus(ally.id, {
            kind: 'attack_speed_buff',
            sourceId: boss.id,
            remainingTicks: dur,
            magnitude: 0.2,
          });
        }
        const affix = host.rng.pick(ALL_ELITE_AFFIXES);
        host.spawnLaneMinion(
          lane,
          'elite',
          host.clampPos({ x: boss.pos.x + (host.rng.int(0, 1) === 0 ? -42 : 42), y: boss.pos.y + 36 }, 18),
          affix,
        );
      }
      break;
    }
  }
}

export function tickSingleBoss(
  boss: UnitState,
  state: BossRuntimeState,
  host: BossHostContext,
): void {
  resolvePendingTelegraphs(boss, state, host);
  if (!boss.alive) {
    return;
  }

  updateBossPassivePhaseStates(boss, state, host);

  const target = acquireBossTarget(boss, host);
  advanceBossMovement(boss, target, host);

  // Basic attack if target in range & not stunned
  if (
    target &&
    target.alive &&
    !hasActiveStatus(boss, 'stun') &&
    boss.attackCooldownTicks <= 0
  ) {
    const d = Math.hypot(target.pos.x - boss.pos.x, target.pos.y - boss.pos.y);
    const reach = getBossEffectiveReach(boss, target);
    if (d <= reach) {
      boss.facing = Math.atan2(target.pos.y - boss.pos.y, target.pos.x - boss.pos.x);
      if (boss.attackRange >= 150) {
        host.spawnBossProjectile(boss, target, BOSS_PROJ_SPEED, 0xd966ff);
      } else {
        host.applyDamage({
          sourceId: boss.id,
          targetId: target.id,
          amount: boss.attackDamage,
          damageType: 'physical',
          sourceKind: 'basic_attack',
          originPos: boss.pos,
        });
      }
      const effAs = Math.max(0.15, getEffectiveAttackSpeed(boss));
      boss.attackCooldownTicks = Math.max(1, Math.round(SIM_TICK_RATE / effAs));
    }
  }

  updateBossAbilities(boss, state, target, host);
}
