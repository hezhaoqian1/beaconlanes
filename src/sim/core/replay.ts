import type {
  HeroModuleHooks,
  ReplayLog,
  SimCommand,
  SimEvent,
  SimWorldView,
  Tick,
} from '../contracts.ts';
import { SimWorld } from './world.ts';

export function runReplay(
  replay: ReplayLog,
  totalTicks: number,
  hooks?: HeroModuleHooks,
): { world: SimWorld; events: SimEvent[] } {
  const world = new SimWorld({
    seed: replay.seed,
    mode: replay.mode,
    heroIds: replay.heroIds,
    ...(replay.companionLanes ? { companionLanes: replay.companionLanes } : {}),
    ...(replay.difficulty ? { difficulty: replay.difficulty } : {}),
    ...(replay.mapId ? { mapId: replay.mapId } : {}),
    ...(replay.mutator ? { mutator: replay.mutator } : {}),
    hooks,
  });

  const commandsByTick = new Map<Tick, SimCommand[]>();
  for (let i = 0; i < replay.frames.length; i++) {
    const frame = replay.frames[i];
    const existing = commandsByTick.get(frame.tick);
    if (existing) {
      for (let j = 0; j < frame.commands.length; j++) {
        existing.push(frame.commands[j]);
      }
    } else {
      commandsByTick.set(frame.tick, [...frame.commands]);
    }
  }

  const ticks = Number.isFinite(totalTicks) ? Math.max(0, Math.floor(totalTicks)) : 0;
  const allEvents: SimEvent[] = [];

  if (ticks > 0) {
    const tickZeroCommands = commandsByTick.get(0);
    if (tickZeroCommands) {
      for (let i = 0; i < tickZeroCommands.length; i++) {
        world.enqueueCommand(tickZeroCommands[i]);
      }
    }
  }

  for (let t = 1; t <= ticks; t++) {
    const cmds = commandsByTick.get(t);
    if (cmds) {
      for (let i = 0; i < cmds.length; i++) {
        world.enqueueCommand(cmds[i]);
      }
    }
    const stepEvents = world.step();
    for (let i = 0; i < stepEvents.length; i++) {
      allEvents.push(stepEvents[i]);
    }
  }

  return { world, events: allEvents };
}

function quantize(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value * 1000);
  return rounded === 0 ? 0 : rounded;
}

function hashCanonical(input: string): string {
  // Dual independent 32-bit FNV-1a hashes for a compact, collision-resistant 64-bit hex digest.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    h2 = ((h2 << 13) | (h2 >>> 19)) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function computeWorldDigest(view: SimWorldView): string {
  const parts: string[] = [
    `s=${view.seed}`,
    `t=${view.tick}`,
    `p=${view.phase}`,
    `w=${view.wave}/${view.maxWaves}`,
    `pr=${view.phaseRemainingTicks}`,
    `al=${view.activeLanes.join(',')}`,
    `e=${quantize(view.economy.gold)},${quantize(view.economy.totalEarned)},${quantize(view.economy.lastWaveInterest)},${view.economy.kills},${view.economy.lastHits}`,
  ];
  if (view.altar) {
    parts.push(
      `alt=${view.altar.active ? 1 : 0},${quantize(view.altar.control)},${view.altar.owner},${view.altar.contested ? 1 : 0}`,
    );
  }
  if (view.doctrines && view.doctrines.active.length > 0) {
    parts.push(`doc=${view.doctrines.active.join(',')}`);
  }

  const sortedUnits = [...view.units].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sortedUnits.length; i++) {
    const u = sortedUnits[i];
    const cd = u.skillCooldownTicks
      ? `${u.skillCooldownTicks.Q}/${u.skillCooldownTicks.W}/${u.skillCooldownTicks.E}/${u.skillCooldownTicks.R}`
      : '';
    const ranks = u.skillRanks
      ? `${u.skillRanks.Q}/${u.skillRanks.W}/${u.skillRanks.E}/${u.skillRanks.R}`
      : '';
    const itemsSig = u.items && u.items.length > 0 ? u.items.join(',') : '';
    const statusSig =
      u.statuses.length > 0
        ? u.statuses
            .map((s) => `${s.kind}:${s.sourceId}:${s.remainingTicks}:${quantize(s.magnitude)}`)
            .join('|')
        : '';
    parts.push(
      `u:${u.id},${u.kind},${u.team},${u.alive ? 1 : 0},${u.flying ? 1 : 0},${quantize(u.pos.x)},${quantize(u.pos.y)},${quantize(u.vel.x)},${quantize(u.vel.y)},${quantize(u.facing)},${quantize(u.hp)},${quantize(u.maxHp)},${quantize(u.shield)},${quantize(u.mana)},${quantize(u.maxMana)},${quantize(u.attackDamage)},${quantize(u.abilityPower)},${quantize(u.armor)},${quantize(u.magicResist)},${quantize(u.attackRange)},${quantize(u.moveSpeed)},${quantize(u.attackSpeed)},${quantize(u.hpRegen ?? 0)},${quantize(u.manaRegen ?? 0)},${quantize(u.cooldownReduction ?? 0)},${quantize(u.lifeSteal ?? 0)},${quantize(u.armorPen ?? 0)},${quantize(u.magicPen ?? 0)},${quantize(u.tenacity ?? 0)},${u.level ?? 0},${quantize(u.xp ?? 0)},${u.attackCooldownTicks},${u.respawnTicks ?? 0},${u.towerLevel ?? 0},${u.towerRebuildWavesLeft ?? 0},${u.lane ?? ''},${u.waypointIndex ?? -1},${u.minionArchetype ?? ''},${u.eliteAffix ?? ''},${u.bossId ?? ''},${u.name},${u.assignedLane ?? ''},${cd},${ranks},(${itemsSig}),[${statusSig}]`,
    );
  }

  const sortedProjectiles = [...view.projectiles].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sortedProjectiles.length; i++) {
    const p = sortedProjectiles[i];
    const hitsSig = p.hitIds && p.hitIds.length > 0 ? p.hitIds.join(',') : '';
    parts.push(
      `p:${p.id},${p.sourceId},${p.team},${p.targetId ?? 0},${quantize(p.pos.x)},${quantize(p.pos.y)},${quantize(p.vel.x)},${quantize(p.vel.y)},${quantize(p.damage)},${quantize(p.aoeRadius ?? 0)},${p.piercing ? 1 : 0},${p.ttlTicks},(${hitsSig})`,
    );
  }

  const sortedZones = [...view.zones].sort((a, b) => a.id - b.id);
  for (let i = 0; i < sortedZones.length; i++) {
    const z = sortedZones[i];
    parts.push(
      `z:${z.id},${z.sourceId},${z.team},${quantize(z.pos.x)},${quantize(z.pos.y)},${quantize(z.radius)},${quantize(z.dps ?? 0)},${quantize(z.detonateDamage ?? 0)},${quantize(z.slowMagnitude ?? 0)},${z.detonateRootTicks ?? 0},${z.isDangerToPlayer ? 1 : 0},${z.label ?? ''},${z.remainingTicks}/${z.totalTicks}`,
    );
  }

  const canonical = parts.join(';');
  const hash = hashCanonical(canonical);
  return `t${view.tick}|${view.phase}:w${view.wave}|g${view.economy.gold}:k${view.economy.kills}:lh${view.economy.lastHits}|u${sortedUnits.length}:p${sortedProjectiles.length}:z${sortedZones.length}|${hash}`;
}
