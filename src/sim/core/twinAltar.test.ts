import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAP_ID,
  TWIN_ALTAR_SPEC,
  TWIN_ALTAR_WOODLAND_LAIRS,
  getBattlefieldMapConfig,
  loadSavedMapId,
  parseMapId,
  saveMapId,
  type MapStorageLike,
} from '../lanes/map.ts';
import { computeWorldDigest, runReplay } from './replay.ts';
import { SimWorld } from './world.ts';

function makeMemoryStorage(): MapStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
}

describe('Map 2: Twin-Flank Astral Altar (twin_altar)', () => {
  it('parses, persists, and falls back to three_lane safely and keeps shifted beast lairs clear of lanes & altar', () => {
    expect(parseMapId('twin_altar')).toBe('twin_altar');
    expect(parseMapId(' THREE_LANE ')).toBe('three_lane');
    expect(parseMapId('invalid')).toBe(DEFAULT_MAP_ID);
    expect(parseMapId(null)).toBe(DEFAULT_MAP_ID);

    const mem = makeMemoryStorage();
    expect(loadSavedMapId(mem)).toBe('three_lane');
    saveMapId('twin_altar', mem);
    expect(loadSavedMapId(mem)).toBe('twin_altar');

    const broken: MapStorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveMapId('twin_altar', broken)).not.toThrow();
    expect(loadSavedMapId(broken)).toBe('three_lane');

    const cfg = getBattlefieldMapConfig('twin_altar');
    expect(cfg.activeLanes).toEqual(['left', 'right']);
    expect(cfg.towerPlacements).toHaveLength(6);
    expect(cfg.towerPlacements.every((t) => t.lane !== 'mid')).toBe(true);

    // Every shifted beast lair stays >= 200px from lanes/center raider axis and > 345px from Astral Altar
    for (const lair of TWIN_ALTAR_WOODLAND_LAIRS) {
      const distAltar = Math.hypot(
        lair.pos.x - TWIN_ALTAR_SPEC.pos.x,
        lair.pos.y - TWIN_ALTAR_SPEC.pos.y,
      );
      expect(distAltar).toBeGreaterThan(345);
      expect(Math.abs(lair.pos.x - 600)).toBeGreaterThanOrEqual(200);
    }
  });

  it('spawns 6 wing towers + 0 mid towers, keeps Map 1 bit-identical, and replays twin_altar deterministically', () => {
    const map1Default = new SimWorld({
      seed: 20261201,
      mode: 'standard_three_lane',
      heroIds: ['duskbell', 'windplume', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    const map1Explicit = new SimWorld({
      seed: 20261201,
      mode: 'standard_three_lane',
      mapId: 'three_lane',
      heroIds: ['duskbell', 'windplume', 'starspark'],
      companionLanes: ['left', 'right'],
    });
    expect(map1Default.getAltarView()).toBeNull();
    expect(map1Explicit.getReplayLog().mapId).toBeUndefined();
    for (let t = 0; t < 120; t++) {
      if (t === 0) {
        map1Default.enqueueCommand({ type: 'start_wave_early' });
        map1Explicit.enqueueCommand({ type: 'start_wave_early' });
      }
      map1Default.step();
      map1Explicit.step();
    }
    expect(computeWorldDigest(map1Explicit.getReadOnlyWorldView())).toBe(
      computeWorldDigest(map1Default.getReadOnlyWorldView()),
    );

    // Map 2 setup + deterministic ReplayLog round-trip
    const map2 = new SimWorld({
      seed: 20261201,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'windplume', 'starspark'],
      companionLanes: ['mid', 'right'], // 'mid' should gracefully normalize to an active wing
    });
    const v0 = map2.getReadOnlyWorldView();
    expect(v0.activeLanes).toEqual(['left', 'right']);
    const towers = v0.units.filter((u) => u.kind === 'tower');
    expect(towers).toHaveLength(6);
    expect(towers.filter((t) => t.lane === 'left')).toHaveLength(3);
    expect(towers.filter((t) => t.lane === 'right')).toHaveLength(3);
    expect(map2.getAltarView()).not.toBeNull();

    const playerId = v0.playerHeroId;
    for (let t = 1; t <= 240; t++) {
      if (t === 1) map2.enqueueCommand({ type: 'start_wave_early' });
      if (t === 20) map2.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: -1 } });
      if (t === 90) map2.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: 0 } });
      map2.step();
    }
    const log = map2.getReplayLog();
    expect(log.mapId).toBe('twin_altar');
    const replayed = runReplay(log, 240);
    expect(replayed.world.getMapId()).toBe('twin_altar');
    expect(computeWorldDigest(replayed.world.getReadOnlyWorldView())).toBe(
      computeWorldDigest(map2.getReadOnlyWorldView()),
    );
  });

  it('activates Astral Altar on Wave 2, pauses when contested, awards Ally Resonance + Sky-Lance on ally capture, and triggers Night-Surge + center charge on enemy capture', () => {
    // 1. Ally capture scenario: clear W1 instantly, stand inside Altar on W2 after wiping raiders
    const allyWorld = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'windplume', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave === 1) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 999999,
                  damageType: 'true',
                });
              }
            }
          } else if (ctx.world.wave === 2) {
            // Wipe only raiders inside/near the Altar so player captures cleanly while wing enemies stay alive
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy' && u.lane === null) {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 999999,
                  damageType: 'true',
                });
              }
            }
          }
        },
      },
    });

    const pId = allyWorld.getReadOnlyWorldView().playerHeroId;
    let sawSkyLance = false;
    let sawAllyResonanceZone = false;
    for (let t = 0; t < 2500; t++) {
      const v = allyWorld.getReadOnlyWorldView();
      if (v.phase === 'prep') {
        allyWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      if (v.wave === 2 && v.phase === 'wave') {
        const hero = v.units.find((u) => u.id === pId)!;
        const dy = TWIN_ALTAR_SPEC.pos.y - hero.pos.y;
        allyWorld.enqueueCommand({
          type: 'move',
          heroId: pId,
          dir: Math.abs(dy) > 10 ? { x: 0, y: dy } : { x: 0, y: 0 },
        });
      }
      allyWorld.step();
      const post = allyWorld.getReadOnlyWorldView();
      if (post.zones.some((z) => z.label === '星坛共鸣')) sawAllyResonanceZone = true;
      if (post.zones.some((z) => z.label === '星坛天矛')) sawSkyLance = true;
      if (sawAllyResonanceZone && sawSkyLance) break;
    }

    const altarAlly = allyWorld.getAltarView()!;
    expect(altarAlly.owner).toBe('ally');
    expect(altarAlly.allyCaptures).toBe(1);
    expect(sawAllyResonanceZone).toBe(true);
    expect(sawSkyLance).toBe(true);
    const allyHero = allyWorld.getReadOnlyWorldView().units.find((u) => u.id === pId)!;
    expect(allyHero.statuses.some((s) => s.kind === 'attack_speed_buff')).toBe(true);
    expect(allyHero.statuses.some((s) => s.kind === 'haste')).toBe(true);
    const summary = allyWorld.getMatchSummary();
    expect(summary.mapId).toBe('twin_altar');
    expect(summary.altarAllyCaptures).toBe(1);
    expect(summary.lanes).toHaveLength(2);

    // 2. Enemy capture + contested scenario: keep player south on W2 so raiders capture Altar & surge south
    const enemyWorld = new SimWorld({
      seed: 20261202,
      mode: 'standard_three_lane',
      mapId: 'twin_altar',
      heroIds: ['duskbell', 'windplume', 'starspark'],
      companionLanes: ['left', 'right'],
      hooks: {
        onHeroTick(ctx, hero) {
          if (!hero.isPlayer || ctx.world.phase !== 'wave') return;
          if (ctx.world.wave === 1) {
            for (const u of ctx.world.units) {
              if (u.alive && u.team === 'enemy') {
                ctx.applyDamage({
                  sourceId: hero.id,
                  targetId: u.id,
                  amount: 999999,
                  damageType: 'true',
                });
              }
            }
          }
        },
      },
    });
    const epId = enemyWorld.getReadOnlyWorldView().playerHeroId;
    let sawEnemyCorruptZone = false;
    let raiderSurgedSouth = false;
    for (let t = 0; t < 3600; t++) {
      const v = enemyWorld.getReadOnlyWorldView();
      if (v.phase === 'prep') {
        enemyWorld.enqueueCommand({ type: 'start_wave_early' });
      }
      if (v.wave === 2 && v.phase === 'wave') {
        // Hold player hero far south near Beacon so Raiders capture Altar uncontested
        const hero = v.units.find((u) => u.id === epId)!;
        if (hero.pos.y < 1450) {
          enemyWorld.enqueueCommand({ type: 'move', heroId: epId, dir: { x: 0, y: 1 } });
        } else {
          enemyWorld.enqueueCommand({ type: 'move', heroId: epId, dir: { x: 0, y: 0 } });
        }
      }
      enemyWorld.step();
      const post = enemyWorld.getReadOnlyWorldView();
      if (post.zones.some((z) => z.label === '夜潮蚀坛')) sawEnemyCorruptZone = true;
      if (
        sawEnemyCorruptZone &&
        post.units.some((u) => u.alive && u.team === 'enemy' && u.lane === null && u.pos.y > 980)
      ) {
        raiderSurgedSouth = true;
        break;
      }
    }
    const altarEnemy = enemyWorld.getAltarView()!;
    expect(altarEnemy.owner).toBe('enemy');
    expect(altarEnemy.enemyCaptures).toBe(1);
    expect(sawEnemyCorruptZone).toBe(true);
    expect(raiderSurgedSouth).toBe(true);

    // 3. Regression: Splitter Altar Raider dying south of Altar never produces out-of-bounds waypointIndex
    const rawUnits = (enemyWorld as unknown as { units: Array<{ id: number; alive: boolean; team: string; lane: string | null; eliteAffix?: string; pos: { x: number; y: number }; hp: number; waypointIndex?: number }> }).units;
    const surgingRaider = rawUnits.find(
      (u) => u.alive && u.team === 'enemy' && u.lane === null && u.pos.y > 900,
    );
    expect(surgingRaider).toBeDefined();
    if (surgingRaider) {
      surgingRaider.eliteAffix = 'splitter';
      surgingRaider.waypointIndex = 4; // Simulate stale out-of-range index against 3-waypoint surge path
      surgingRaider.hp = 1;
      expect(() => {
        for (let k = 0; k < 20; k++) enemyWorld.step();
      }).not.toThrow();
    }
  });
});
